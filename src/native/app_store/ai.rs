//! AI data shares app.sqlite3 and app.lock with the Connection Hub. Only
//! provider metadata crosses the native read boundary. History is plaintext.
use super::{
    CredentialRef, Vault, collect_garbage, data_lock, failure, id_valid, open_metadata,
    store_error, task, verify_credential,
};
use crate::native::{
    ai::{engine::invalidate_provider, transport::validate_provider, types::*},
    connection_credentials, credential_backends,
};
use nsh_core::prelude::*;
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use std::{
    collections::{HashMap, HashSet},
    path::Path,
};
use zeroize::Zeroizing;

mod providers;
mod stats;
#[cfg(test)]
mod tests;

pub(super) use providers::verify_material;
pub(crate) use providers::{cache_models, resolve_input, resolve_provider};
pub(crate) use stats::record_usage;

pub(super) const SCHEMA: &str = "
    CREATE TABLE IF NOT EXISTS ai_providers (
        id TEXT PRIMARY KEY, config TEXT NOT NULL, credential_ref TEXT UNIQUE
    );
    CREATE TABLE IF NOT EXISTS ai_model_catalogs (
        provider_id TEXT PRIMARY KEY REFERENCES ai_providers(id) ON DELETE CASCADE,
        models TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS ai_preferences (
        id INTEGER PRIMARY KEY CHECK(id=1), config TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS ai_sessions (
        id TEXT PRIMARY KEY, updated_at INTEGER NOT NULL, session TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS ai_sessions_recent ON ai_sessions(updated_at DESC,id);
    CREATE TABLE IF NOT EXISTS ai_stats (
        provider_id TEXT NOT NULL, model TEXT NOT NULL, period TEXT NOT NULL,
        bucket TEXT NOT NULL, stats TEXT NOT NULL, PRIMARY KEY(period,bucket,provider_id,model)
    );
    CREATE TABLE IF NOT EXISTS ai_usage_trend (
        period TEXT NOT NULL, bucket TEXT NOT NULL, stats TEXT NOT NULL,
        PRIMARY KEY(period,bucket)
    );";

const MIB: usize = 1024 * 1024;

fn invalid() -> JsError {
    failure("AI_STORE_INVALID", "Invalid AI data")
}

fn parse<T: DeserializeOwned>(json: &str) -> Result<T, JsError> {
    serde_json::from_str(json).map_err(|_| invalid())
}

fn encode(value: &impl Serialize) -> Result<String, JsError> {
    serde_json::to_string(value).map_err(store_error)
}

fn list<T: DeserializeOwned>(db: &Connection, sql: &str) -> Result<Vec<T>, JsError> {
    db.prepare(sql)
        .map_err(store_error)?
        .query_map([], |row| row.get::<_, String>(0))
        .map_err(store_error)?
        .map(|row| parse(&row.map_err(store_error)?))
        .collect()
}

fn preferences(db: &Connection) -> Result<AiPreferences, JsError> {
    db.query_row("SELECT config FROM ai_preferences WHERE id=1", [], |r| {
        r.get::<_, String>(0)
    })
    .optional()
    .map_err(store_error)?
    .map(|s| parse(&s))
    .transpose()
    .map(Option::unwrap_or_default)
}

pub(crate) fn load_preferences(path: &Path) -> Result<AiPreferences, JsError> {
    let _lock = data_lock(path)?;
    preferences(&open_metadata(path)?)
}

fn write_preferences(db: &Connection, prefs: &AiPreferences) -> Result<(), JsError> {
    let text = encode(prefs)?;
    if text.len() > MIB || prefs.history_days > 36500 {
        return Err(invalid());
    }
    db.execute("INSERT OR REPLACE INTO ai_preferences VALUES(1,?1)", [text])
        .map_err(store_error)?;
    Ok(())
}

fn snapshot(db: &Connection) -> Result<String, JsError> {
    let preferences = preferences(db)?;
    if preferences.history_days != 0 {
        db.execute(
            "DELETE FROM ai_sessions WHERE updated_at < unixepoch()*1000 - ?1*86400000",
            [preferences.history_days],
        )
        .map_err(store_error)?;
    }
    let today: String = db
        .query_row("SELECT date('now','localtime')", [], |r| r.get(0))
        .map_err(store_error)?;
    encode(&AiSnapshot {
        providers: providers::list_providers(db)?,
        preferences,
        sessions: list(
            db,
            "SELECT session FROM ai_sessions ORDER BY updated_at DESC,id",
        )?,
        stats: stats::read(db, &today)?,
        usage_trend: stats::trend(db, &today)?,
    })
}

fn save_session(db: &Connection, session: AiSession) -> Result<(), JsError> {
    // A temporary conversation must never become an SQL parameter, even if
    // a stale client submits it over an existing saved conversation's ID.
    if session.temporary {
        return Err(failure("AI_TEMPORARY", "Temporary chats cannot be saved"));
    }
    if !id_valid(&session.id) || !matches!(session.mode.as_str(), "ask" | "agent") {
        return Err(invalid());
    }
    // Draft attachments, messages, context and compaction state have the same
    // lifetime. Replacing or deleting one row retires the whole previous copy.
    let text = encode(&session)?;
    db.execute(
        "INSERT INTO ai_sessions VALUES(?1,?2,?3)
        ON CONFLICT(id) DO UPDATE SET updated_at=excluded.updated_at,session=excluded.session",
        params![
            session.id,
            i64::try_from(session.updated_at).map_err(|_| invalid())?,
            text
        ],
    )
    .map_err(store_error)?;
    Ok(())
}

// History is plaintext and independent of the credential backend and counters.
fn delete_history(db: &Connection, id: Option<&str>) -> Result<(), JsError> {
    match id {
        Some(id) => db.execute("DELETE FROM ai_sessions WHERE id=?1", [id]),
        None => db.execute("DELETE FROM ai_sessions", []),
    }
    .map(|_| ())
    .map_err(store_error)
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Export {
    version: u32,
    providers: Vec<AiProvider>,
    preferences: AiPreferences,
}

fn strip_credentials(provider: &mut AiProvider) {
    provider.has_api_key = false;
    provider.proxy.has_password = false;
    provider.headers.clear();
}

fn export(db: &Connection) -> Result<String, JsError> {
    let mut providers = providers::list_providers(db)?;
    providers.iter_mut().for_each(strip_credentials);
    encode(&Export {
        version: 1,
        providers,
        preferences: preferences(db)?,
    })
}

fn import(db: &mut Connection, input: &str) -> Result<(), JsError> {
    let mut data: Export = parse(input)?;
    if data.version != 1 {
        return Err(invalid());
    }
    let tx = db.transaction().map_err(store_error)?;
    let mut ids = HashMap::new();
    for provider in &mut data.providers {
        let id = uuid::Uuid::new_v4().to_string();
        if ids.insert(provider.id.clone(), id.clone()).is_some() {
            return Err(invalid());
        }
        provider.id = id;
        provider.enabled = false;
        strip_credentials(provider);
        providers::validate(provider)?;
        tx.execute(
            "INSERT INTO ai_providers(id,config) VALUES(?1,?2)",
            params![provider.id, encode(provider)?],
        )
        .map_err(store_error)?;
    }
    let prefs = &mut data.preferences;
    // Imported defaults may only select newly imported providers. Never
    // let a configuration file silently shorten local history retention.
    prefs.history_days = preferences(&tx)?.history_days;
    prefs.provider_id = ids.remove(&prefs.provider_id).unwrap_or_default();
    if prefs.provider_id.is_empty() {
        prefs.model.clear();
    }
    write_preferences(&tx, prefs)?;
    tx.commit().map_err(store_error)
}

fn update(
    sys: System,
    work: impl FnOnce(&Path, &mut Connection) -> Result<(), JsError> + Send + 'static,
) -> Result<Later<String>, JsError> {
    task(sys, move |path| {
        let mut db = open_metadata(path)?;
        work(path, &mut db)?;
        snapshot(&db)
    })
}

/// AI settings, usage and saved conversations in the application data directory.
#[module]
pub struct AiStore;

#[module]
impl AiStore {
    /// Read metadata and saved chats without opening the credential vault.
    pub fn load(sys: System) -> Result<Later<String>, JsError> {
        update(sys, |_, _| Ok(()))
    }

    /// Read the last successful discovery without contacting the provider or opening the vault.
    pub fn cached_models(id: String, sys: System) -> Result<Later<String>, JsError> {
        task(sys, move |path| {
            providers::cached_models(&open_metadata(path)?, &id)
        })
    }

    /// Save one provider, its selected models and any catalog fetched with unsaved settings.
    pub fn save_provider(
        input: String,
        catalog: Option<String>,
        sys: System,
    ) -> Result<Later<String>, JsError> {
        let input = Zeroizing::new(input);
        if input.len() > 4 * MIB || catalog.as_ref().is_some_and(|json| json.len() > 64 * MIB) {
            return Err(invalid());
        }
        update(sys, move |path, db| {
            providers::save(path, db, parse(&input)?, catalog.as_deref())
        })
    }

    /// Retire the provider and its credentials without removing chat history.
    pub fn delete_provider(id: String, sys: System) -> Result<Later<String>, JsError> {
        update(sys, move |path, db| providers::delete(path, db, &id))
    }

    /// Replace the assistant preferences, prompts, templates and retention policy.
    pub fn save_preferences(input: String, sys: System) -> Result<Later<String>, JsError> {
        if input.len() > MIB {
            return Err(invalid());
        }
        update(sys, move |_, db| write_preferences(db, &parse(&input)?))
    }

    /// Save a persistent conversation, including draft, attachments and summary.
    pub fn save_session(input: String, sys: System) -> Result<Later<String>, JsError> {
        if input.len() > 64 * MIB {
            return Err(invalid());
        }
        update(sys, move |_, db| save_session(db, parse(&input)?))
    }

    /// Delete a conversation and its associated plaintext data.
    pub fn delete_session(id: String, sys: System) -> Result<Later<String>, JsError> {
        update(sys, move |_, db| delete_history(db, Some(&id)))
    }

    /// Delete all saved conversations, including pinned chats.
    pub fn clear_history(sys: System) -> Result<Later<String>, JsError> {
        update(sys, |_, db| delete_history(db, None))
    }

    /// Reset usage counters without deleting chats.
    pub fn reset_stats(sys: System) -> Result<Later<String>, JsError> {
        update(sys, |_, db| stats::reset(db))
    }

    /// Export provider metadata and preferences only.
    pub fn export_data(sys: System) -> Result<Later<String>, JsError> {
        task(sys, |path| export(&open_metadata(path)?))
    }

    /// Import providers as disabled copies, without credentials or history.
    pub fn import_data(input: String, sys: System) -> Result<Later<String>, JsError> {
        if input.len() > 32 * MIB {
            return Err(invalid());
        }
        update(sys, move |_, db| import(db, &input))
    }
}

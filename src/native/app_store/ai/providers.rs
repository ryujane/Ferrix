//! A provider owns one immutable vault generation. The envelope binds its
//! secrets to the approved destination independently of editable SQLite data.
use super::*;
use crate::native::ai::transport::{DiscoveredModel, validate_credentials};

#[derive(Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
struct Destination {
    id: String,
    protocol: String,
    base_url: String,
    full_url: bool,
    auth: String,
    proxy_kind: String,
    proxy_host: String,
    proxy_port: u16,
    proxy_username: String,
}

impl From<&AiProvider> for Destination {
    fn from(p: &AiProvider) -> Self {
        Self {
            id: p.id.clone(),
            protocol: p.protocol.clone(),
            base_url: p.base_url.clone(),
            full_url: p.full_url,
            auth: p.auth.clone(),
            proxy_kind: p.proxy.kind.clone(),
            proxy_host: p.proxy.host.clone(),
            proxy_port: p.proxy.port,
            proxy_username: p.proxy.username.clone(),
        }
    }
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Material {
    destination: Destination,
    secret: AiSecret,
}

impl Material {
    fn decode(provider: &AiProvider, bytes: &[u8]) -> Result<AiSecret, JsError> {
        let data: Self =
            serde_json::from_slice(bytes).map_err(|_| connection_credentials::invalid())?;
        let secret = data.secret;
        let headers = secret.headers.as_ref();
        if data.destination != Destination::from(provider)
            || provider.has_api_key != secret.api_key.is_some()
            || provider.proxy.has_password != secret.proxy_password.is_some()
            || provider.headers.len() != headers.map_or(0, HashMap::len)
            || provider
                .headers
                .iter()
                .any(|key| !headers.is_some_and(|h| h.contains_key(key)))
        {
            return Err(connection_credentials::invalid());
        }
        Ok(secret)
    }
}

#[derive(PartialEq)]
pub(crate) struct Saved {
    provider: AiProvider,
    reference: Option<String>,
}

pub(super) fn get(db: &Connection, id: &str) -> Result<Option<Saved>, JsError> {
    let row = db
        .query_row(
            "SELECT config,credential_ref FROM ai_providers WHERE id=?1",
            [id],
            |r| Ok((r.get::<_, String>(0)?, r.get::<_, Option<String>>(1)?)),
        )
        .optional()
        .map_err(store_error)?;
    let Some((config, reference)) = row else {
        return Ok(None);
    };
    let provider: AiProvider = parse(&config)?;
    if provider.id != id
        || reference.is_some()
            != (provider.has_api_key || provider.proxy.has_password || !provider.headers.is_empty())
    {
        return Err(connection_credentials::invalid());
    }
    Ok(Some(Saved {
        provider,
        reference,
    }))
}

pub(in crate::native::app_store) fn verify_material(
    db: &Connection,
    id: &str,
    bytes: &[u8],
) -> Result<(), JsError> {
    let saved = get(db, id)?.ok_or_else(invalid)?;
    Material::decode(&saved.provider, bytes)?;
    Ok(())
}

pub(super) fn list_providers(db: &Connection) -> Result<Vec<AiProvider>, JsError> {
    list(db, "SELECT config FROM ai_providers ORDER BY rowid")
}

pub(super) fn validate(provider: &AiProvider) -> Result<(), JsError> {
    validate_provider(provider)?;
    let mut models = HashSet::new();
    let mut headers = HashSet::new();
    if !id_valid(&provider.id)
        || provider.name.trim().is_empty()
        // An inactive proxy can still be saved or exported. Never treat a
        // proxy URL with embedded credentials as a host field.
        || provider.proxy.host.contains(['@', '/', '\\', '?', '#'])
        || provider
            .headers
            .iter()
            .any(|key| !headers.insert(key.to_ascii_lowercase()))
        || provider.models.iter().any(|m| {
            m.id.trim().is_empty()
                || !models.insert(&m.id)
                || [&m.tools, &m.vision, &m.reasoning]
                    .iter()
                    .any(|cap| !matches!(cap.as_str(), "auto" | "yes" | "no"))
                || m.supported_efforts.iter().any(|level| {
                    !matches!(level.as_str(), "minimal" | "low" | "medium" | "high" | "xhigh" | "max")
                })
                || [m.input_price, m.output_price, m.cached_price, m.cache_write_price]
                    .into_iter()
                    .flatten()
                    .any(|price| !price.is_finite() || price < 0.0)
        })
    {
        return Err(invalid());
    }
    Ok(())
}

fn needs_vault(saved: Option<&Saved>, input: &AiProviderInput) -> bool {
    saved.is_some_and(|s| s.reference.is_some())
        || input.secret.as_ref().is_some_and(|s| {
            s.api_key
                .iter()
                .chain(s.proxy_password.iter())
                .chain(s.headers.iter().flat_map(HashMap::values))
                .any(|v| !v.is_empty())
        })
}

fn edited_value(
    old: Option<&String>,
    edit: Option<&String>,
    changed: bool,
) -> Result<Option<String>, JsError> {
    if changed && old.is_some() && edit.is_none() {
        return Err(failure(
            "AI_CREDENTIAL_CONFIRM",
            "Re-enter or clear credentials for the new destination",
        ));
    }
    let value = edit.or(old).filter(|s| !s.is_empty());
    if value.is_some_and(|s| s.len() > 64 * 1024 || s.chars().any(char::is_control)) {
        return Err(invalid());
    }
    Ok(value.cloned())
}

// Shared by save, model discovery and test requests. A new ID can never
// inherit a credential, even when the client copies all presence flags.
pub(super) fn resolve(
    saved: Option<&Saved>,
    input: AiProviderInput,
    vault: Option<&dyn Vault>,
) -> Result<(AiResolvedProvider, bool), JsError> {
    let mut provider = input.provider;
    validate(&provider)?;
    let edits = input.secret.unwrap_or_default();
    let mut prior = AiSecret::default();
    let mut changed = false;
    if let Some(saved) = saved
        && let Some(reference) = &saved.reference
    {
        changed = Destination::from(&saved.provider) != Destination::from(&provider);
        let bytes = vault
            .ok_or_else(invalid)?
            .get(&CredentialRef::parse(reference)?)?;
        prior = Material::decode(&saved.provider, &bytes)?;
    }
    let mut secret = AiSecret::default();
    secret.api_key = edited_value(prior.api_key.as_ref(), edits.api_key.as_ref(), changed)?;
    secret.proxy_password = edited_value(
        prior.proxy_password.as_ref(),
        edits.proxy_password.as_ref(),
        changed,
    )?;
    if edits
        .headers
        .iter()
        .flat_map(HashMap::iter)
        .any(|(key, value)| !value.is_empty() && !provider.headers.contains(key))
    {
        return Err(invalid());
    }
    for name in &provider.headers {
        let old = prior.headers.as_ref().and_then(|h| h.get(name));
        let edit = edits.headers.as_ref().and_then(|h| h.get(name));
        if let Some(value) = edited_value(old, edit, changed)? {
            secret
                .headers
                .get_or_insert_with(HashMap::new)
                .insert(name.clone(), value);
        }
    }
    provider
        .headers
        .retain(|key| secret.headers.as_ref().is_some_and(|h| h.contains_key(key)));
    provider.has_api_key = secret.api_key.is_some();
    provider.proxy.has_password = secret.proxy_password.is_some();
    validate_credentials(&provider, &secret)?;
    if changed {
        // A replacement or explicit clear must not let the previous value
        // escape the vault as part of the new endpoint.
        validate_credentials(&provider, &prior)?;
    }
    let unchanged = !changed && secret == prior;
    Ok((AiResolvedProvider { provider, secret }, unchanged))
}

pub(crate) fn resolve_provider(path: &Path, id: &str) -> Result<AiResolvedProvider, JsError> {
    let _lock = data_lock(path)?;
    let db = open_metadata(path)?;
    let saved = get(&db, id)?
        .filter(|s| s.provider.enabled)
        .ok_or_else(|| {
            failure(
                "AI_PROVIDER_UNAVAILABLE",
                "AI provider is missing or disabled",
            )
        })?;
    let input = AiProviderInput {
        provider: saved.provider.clone(),
        secret: None,
    };
    Ok(resolve_saved(path, Some(&saved), input)?.0)
}

pub(crate) fn resolve_input(
    path: &Path,
    input: AiProviderInput,
) -> Result<(AiResolvedProvider, Option<Saved>), JsError> {
    let _lock = data_lock(path)?;
    let db = open_metadata(path)?;
    let saved = get(&db, &input.provider.id)?;
    let (resolved, unchanged) = resolve_saved(path, saved.as_ref(), input)?;
    // A preview using pending credentials or a new endpoint belongs to the draft.
    let owner = saved.filter(|old| unchanged && same_catalog(&old.provider, &resolved.provider));
    Ok((resolved, owner))
}

fn same_catalog(a: &AiProvider, b: &AiProvider) -> bool {
    a.headers == b.headers && Destination::from(a) == Destination::from(b)
}

pub(super) fn cached_models(db: &Connection, id: &str) -> Result<String, JsError> {
    db.query_row(
        "SELECT models FROM ai_model_catalogs WHERE provider_id=?1",
        [id],
        |row| row.get(0),
    )
    .optional()
    .map(|value| value.unwrap_or_else(|| "[]".into()))
    .map_err(store_error)
}

fn write_catalog(db: &Connection, id: &str, models: &str) -> Result<(), JsError> {
    db.execute(
        "INSERT OR REPLACE INTO ai_model_catalogs(provider_id,models) VALUES(?1,?2)",
        params![id, models],
    )
    .map(|_| ())
    .map_err(store_error)
}

pub(crate) fn cache_models(path: &Path, owner: Saved, models: &str) -> Result<(), JsError> {
    let _lock = data_lock(path)?;
    let db = open_metadata(path)?;
    let id = &owner.provider.id;
    // The request ran outside the database lock. Do not repopulate a replaced account.
    if get(&db, id)?.as_ref() == Some(&owner) {
        write_catalog(&db, id, models)?;
    }
    Ok(())
}

fn resolve_saved(
    path: &Path,
    saved: Option<&Saved>,
    input: AiProviderInput,
) -> Result<(AiResolvedProvider, bool), JsError> {
    let vault = needs_vault(saved, &input)
        .then(|| credential_backends::selected(path))
        .transpose()?;
    resolve(saved, input, vault.as_deref())
}

pub(super) fn save(
    path: &Path,
    db: &mut Connection,
    input: AiProviderInput,
    catalog: Option<&str>,
) -> Result<(), JsError> {
    let saved = get(db, &input.provider.id)?;
    let vault = needs_vault(saved.as_ref(), &input)
        .then(|| credential_backends::selected(path))
        .transpose()?;
    persist(db, saved, input, vault.as_deref(), catalog)
}

fn retire(db: &Connection, reference: &str, backend: &str) -> Result<(), JsError> {
    db.execute(
        "INSERT INTO credential_gc(reference,not_before,provider) VALUES(?1,0,?2)
        ON CONFLICT(reference,provider) DO UPDATE SET not_before=0",
        params![reference, backend],
    )
    .map_err(store_error)?;
    Ok(())
}

pub(super) fn persist(
    db: &mut Connection,
    saved: Option<Saved>,
    input: AiProviderInput,
    vault: Option<&dyn Vault>,
    catalog: Option<&str>,
) -> Result<(), JsError> {
    let (AiResolvedProvider { provider, secret }, unchanged) =
        resolve(saved.as_ref(), input, vault)?;
    if let Some(json) = catalog {
        let models: Vec<DiscoveredModel> = serde_json::from_str(json).map_err(|_| invalid())?;
        for model in models {
            if !model.valid() {
                return Err(invalid());
            }
            crate::native::ai::engine::check_id(&model.id, &secret)?;
        }
    }
    let backend = credential_backends::provider(db)?;
    if vault.is_some_and(|v| v.provider() != backend) {
        return Err(invalid());
    }
    let old = saved.as_ref().and_then(|s| s.reference.as_deref());
    let mut reference = None;
    let mut prepared = None;
    if secret != AiSecret::default() {
        let vault = vault.ok_or_else(invalid)?;
        if let Some(old) = old
            && unchanged
            && !vault.should_upgrade(&CredentialRef::parse(old)?)
        {
            reference = Some(old.to_owned());
        } else {
            let data = Material {
                destination: Destination::from(&provider),
                secret,
            };
            let bytes = Zeroizing::new(serde_json::to_vec(&data).map_err(|_| invalid())?);
            let new = vault.new_reference(&bytes)?;
            reference = Some(new.encode());
            // Durable intent before external I/O, just as for Redis credentials.
            db.execute("INSERT INTO credential_gc(reference,not_before,provider) VALUES(?1,unixepoch()+86400,?2)",
                params![reference,backend]).map_err(store_error)?;
            prepared = Some((new, bytes));
        }
    }
    let result = (|| {
        if let (Some(vault), Some((new, bytes))) = (vault, &prepared) {
            vault.put(new, bytes)?;
            vault.flush()?;
        }
        let tx = db
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
            .map_err(store_error)?;
        if get(&tx, &provider.id)? != saved || credential_backends::provider(&tx)? != backend {
            return Err(failure("STORE_CONFLICT", "AI provider changed"));
        }
        if let (Some(vault), Some((new, bytes))) = (vault, &prepared) {
            verify_credential(vault, new, bytes)?;
            tx.execute(
                "DELETE FROM credential_gc WHERE reference=?1 AND provider=?2",
                params![reference, backend],
            )
            .map_err(store_error)?;
        }
        tx.execute("INSERT INTO ai_providers VALUES(?1,?2,?3)
            ON CONFLICT(id) DO UPDATE SET config=excluded.config,credential_ref=excluded.credential_ref",
            params![provider.id,encode(&provider)?,reference]).map_err(store_error)?;
        if let Some(models) = catalog {
            write_catalog(&tx, &provider.id, models)?;
        } else if saved
            .as_ref()
            .is_some_and(|old| !unchanged || !same_catalog(&old.provider, &provider))
        {
            tx.execute(
                "DELETE FROM ai_model_catalogs WHERE provider_id=?1",
                [&provider.id],
            )
            .map_err(store_error)?;
        }
        if let Some(old) = old
            && Some(old) != reference.as_deref()
        {
            retire(&tx, old, &backend)?;
        }
        tx.commit().map_err(store_error)
    })();
    if result.is_ok() {
        invalidate_provider(Some(&provider.id));
    } else if let Some((new, _)) = prepared {
        let _ = retire(db, &new.encode(), &backend);
    }
    if let Some(vault) = vault {
        let _ = collect_garbage(db, vault);
    }
    result
}

pub(super) fn delete(path: &Path, db: &mut Connection, id: &str) -> Result<(), JsError> {
    let tx = db.transaction().map_err(store_error)?;
    let saved = get(&tx, id)?.ok_or_else(invalid)?;
    let mut prefs = preferences(&tx)?;
    if prefs.provider_id == id {
        prefs.provider_id.clear();
        prefs.model.clear();
        write_preferences(&tx, &prefs)?;
    }
    tx.execute("DELETE FROM ai_providers WHERE id=?1", [id])
        .map_err(store_error)?;
    if let Some(reference) = &saved.reference {
        retire(&tx, reference, &credential_backends::provider(&tx)?)?;
    }
    tx.commit().map_err(store_error)?;
    invalidate_provider(Some(id));
    // A locked KeePass vault defers retirement until the next unlock.
    if saved.reference.is_some()
        && let Ok(vault) = credential_backends::selected(path)
    {
        let _ = collect_garbage(db, vault.as_ref());
    }
    Ok(())
}

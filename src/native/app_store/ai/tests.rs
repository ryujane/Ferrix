use super::*;
use crate::native::{
    app_store::{
        self,
        tests::{TestVault, document},
    },
    keepass_vault::{self, KeePassVault},
};

fn sample() -> AiProviderInput {
    AiProviderInput {
        provider: AiProvider {
            id: "provider-a".into(),
            name: "Local".into(),
            enabled: true,
            protocol: "openai".into(),
            base_url: "https://example.invalid/v1".into(),
            auth: "bearer".into(),
            timeout_ms: 30000,
            headers: vec!["X-Project".into()],
            proxy: AiProxy {
                kind: "http".into(),
                host: "127.0.0.1".into(),
                port: 8080,
                username: "user".into(),
                has_password: false,
            },
            models: vec![AiModel {
                id: "model".into(),
                name: "Model".into(),
                enabled: true,
                vision: "auto".into(),
                tools: "yes".into(),
                reasoning: "no".into(),
                context_window: 8192,
                max_tokens: 256,
                ..Default::default()
            }],
            ..Default::default()
        },
        secret: Some(AiSecret {
            api_key: Some("synthetic-api-key".into()),
            headers: Some(HashMap::from([(
                "X-Project".into(),
                "synthetic-header-value".into(),
            )])),
            proxy_password: Some("synthetic-proxy-password".into()),
        }),
    }
}

fn conversation() -> AiSession {
    let attachment = AiAttachment {
        id: "file".into(),
        kind: "text".into(),
        data: "saved-attachment".into(),
        ..Default::default()
    };
    AiSession {
        id: "chat".into(),
        mode: "ask".into(),
        provider_id: "provider-a".into(),
        summary: "saved-summary".into(),
        summary_through: 1,
        summary_providers: vec!["provider-a".into()],
        draft_attachments: vec![attachment.clone()],
        messages: vec![AiMessage {
            id: "msg".into(),
            role: "user".into(),
            provider_name: Some("Local".into()),
            attachments: Some(vec![attachment]),
            ..Default::default()
        }],
        ..Default::default()
    }
}

fn save(db: &mut Connection, input: AiProviderInput, vault: &dyn Vault) -> Result<(), JsError> {
    let saved = providers::get(db, &input.provider.id)?;
    providers::persist(db, saved, input, Some(vault))
}

fn read(db: &Connection) -> AiSnapshot {
    parse(&snapshot(db).unwrap()).unwrap()
}

fn reference(db: &Connection) -> String {
    db.query_row(
        "SELECT credential_ref FROM ai_providers WHERE id='provider-a'",
        [],
        |r| r.get(0),
    )
    .unwrap()
}

fn no_marker(path: &Path, marker: &str) {
    for file in std::fs::read_dir(path.parent().unwrap()).unwrap().flatten() {
        let bytes = std::fs::read(file.path()).unwrap();
        assert!(!bytes.windows(marker.len()).any(|w| w == marker.as_bytes()));
    }
}

#[test]
fn v3_upgrades_without_touching_connection_credentials_or_revision() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("app.sqlite3");
    let native = TestVault::default();
    let mut db = open_metadata(&path).unwrap();
    app_store::save(&mut db, document(), &native).unwrap();
    db.execute_batch("DROP TABLE ai_providers; DROP TABLE ai_sessions; DROP TABLE ai_stats; DROP TABLE ai_preferences; PRAGMA user_version=3;").unwrap();
    drop(db);
    let mut db = open_metadata(&path).unwrap();
    assert_eq!(read(&db), AiSnapshot::default());
    save(&mut db, sample(), &native).unwrap();
    assert_eq!(
        app_store::read_connection(&mut db, "c", 1, &native)
            .unwrap()
            .config,
        document().connections[0].config
    );
    assert_eq!(
        db.pragma_query_value(None, "user_version", |r| r.get::<_, u32>(0))
            .unwrap(),
        4
    );
}

#[test]
fn only_vault_has_secrets_and_edit_copy_and_target_rules_apply_to_test_and_save() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("app.sqlite3");
    let native = TestVault::default();
    let mut db = open_metadata(&path).unwrap();
    save(&mut db, sample(), &native).unwrap();
    let mut input = AiProviderInput {
        provider: read(&db).providers.remove(0),
        secret: None,
    };
    assert!(input.provider.has_api_key && input.provider.proxy.has_password);
    let original = reference(&db);
    let mut malformed = sample();
    malformed.provider.proxy.kind = "direct".into();
    malformed.provider.proxy.host = "user:synthetic-password@localhost".into();
    assert!(save(&mut db, malformed, &native).is_err());
    for text in [snapshot(&db).unwrap(), export(&db).unwrap()] {
        assert!(!text.contains("synthetic-") && !text.contains(&original));
    }
    input.provider.models[0].name = "Renamed".into();
    save(&mut db, input.clone(), &native).unwrap();
    assert_eq!(reference(&db), original);
    let mut copy = input.clone();
    copy.provider.id = "copy".into();
    providers::save(&path, &mut db, copy).unwrap();
    let copied = resolve_provider(&path, "copy").unwrap();
    assert!(copied.secret == AiSecret::default());
    assert!(
        copied.provider.headers.is_empty()
            && !copied.provider.has_api_key
            && !copied.provider.proxy.has_password
    );
    for change in 0..4 {
        let mut changed = input.clone();
        match change {
            0 => changed.provider.base_url = "https://another.invalid/v1".into(),
            1 => changed.provider.proxy.host = "localhost".into(),
            2 => changed.provider.proxy.username = "other".into(),
            _ => changed.provider.auth = "x-api-key".into(),
        }
        let saved = providers::get(&db, "provider-a").unwrap();
        assert!(providers::resolve(saved.as_ref(), changed.clone(), Some(&native)).is_err());
        assert!(save(&mut db, changed, &native).is_err());
        assert_eq!(reference(&db), original);
    }
    input.provider.proxy.port = 8081;
    input.secret = Some(AiSecret {
        api_key: Some("synthetic-replacement".into()),
        headers: None,
        proxy_password: Some(String::new()),
    });
    assert!(save(&mut db, input.clone(), &native).is_err()); // Header still retained.
    input.provider.headers.clear();
    save(&mut db, input.clone(), &native).unwrap();
    assert!(!native.values.borrow().contains_key(&original));
    assert_eq!(native.values.borrow().len(), 1);
    let saved = providers::get(&db, "provider-a").unwrap();
    input.secret = None;
    let (resolved, _) = providers::resolve(saved.as_ref(), input.clone(), Some(&native)).unwrap();
    assert_eq!(
        resolved.secret.api_key.as_deref(),
        Some("synthetic-replacement")
    );
    assert!(resolved.secret.proxy_password.is_none() && resolved.secret.headers.is_none());
    input.secret = Some(AiSecret {
        api_key: Some(String::new()),
        headers: None,
        proxy_password: None,
    });
    save(&mut db, input, &native).unwrap();
    assert!(native.values.borrow().is_empty());
    no_marker(&path, "synthetic-");
}

#[test]
fn migration_verifies_both_kinds_rolls_back_and_protects_live_refs_from_gc() {
    struct Corrupt(TestVault);
    impl Vault for Corrupt {
        fn provider(&self) -> &'static str {
            "keepass"
        }
        fn get(&self, r: &CredentialRef) -> Result<Zeroizing<Vec<u8>>, JsError> {
            let mut bytes = self.0.get(r)?;
            if serde_json::from_slice::<serde_json::Value>(&bytes)
                .unwrap()
                .get("destination")
                .is_some()
            {
                bytes.clear();
            }
            Ok(bytes)
        }
        fn put(&self, r: &CredentialRef, b: &[u8]) -> Result<(), JsError> {
            self.0.put(r, b)
        }
        fn delete(&self, r: &CredentialRef) -> Result<(), JsError> {
            self.0.delete(r)
        }
    }
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("app.sqlite3");
    let native = TestVault::default();
    let mut db = open_metadata(&path).unwrap();
    app_store::save(&mut db, document(), &native).unwrap();
    save(&mut db, sample(), &native).unwrap();
    let live = reference(&db);
    db.execute("INSERT INTO credential_gc VALUES(?1,0,'native')", [&live])
        .unwrap();
    collect_garbage(&mut db, &native).unwrap();
    let bad = Corrupt(TestVault::default());
    assert!(app_store::migrate_provider(&mut db, &native, &bad).is_err());
    assert!(bad.0.values.borrow().is_empty());
    assert_eq!(native.values.borrow().len(), 2);
    assert_eq!(credential_backends::provider(&db).unwrap(), "native");
    assert_eq!(reference(&db), live);
    // Simulate an interrupted cleanup with a corrupt active KeePass copy.
    *bad.0.values.borrow_mut() = native.values.borrow().clone();
    db.execute("UPDATE credential_settings SET provider='keepass'", [])
        .unwrap();
    assert!(app_store::cleanup_native_after_keepass(&mut db, &bad, &native).is_err());
    assert!(native.values.borrow().contains_key(&live));
}

#[test]
fn keepass_roundtrip_locked_reads_keyless_resolution_and_history_survive_delete() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("app.sqlite3");
    let native = TestVault::default();
    let mut db = open_metadata(&path).unwrap();
    save(&mut db, sample(), &native).unwrap();
    save_session(&db, conversation()).unwrap();
    let password = "synthetic-master";
    let keepass =
        KeePassVault::create_or_unlock(dir.path(), password.into(), Some(password.into())).unwrap();
    app_store::migrate_provider(&mut db, &native, &keepass).unwrap();
    assert!(native.values.borrow().is_empty());
    let resolved = resolve_provider(&path, "provider-a").unwrap();
    assert!(resolved.secret == sample().secret.unwrap());
    keepass_vault::lock(dir.path());
    assert!(resolve_provider(&path, "provider-a").is_err());
    let mut local = sample();
    local.provider.id = "local".into();
    local.provider.auth = "none".into();
    local.provider.proxy = AiProxy {
        kind: "direct".into(),
        ..Default::default()
    };
    local.provider.headers.clear();
    local.secret = None;
    providers::save(&path, &mut db, local.clone()).unwrap();
    assert!(resolve_input(&path, local).is_ok());
    assert!(resolve_provider(&path, "local").is_ok());
    assert_eq!(read(&db).sessions, vec![conversation()]);
    assert_eq!(read(&db).providers.len(), 2);
    let keepass = KeePassVault::unlock(dir.path(), password.into()).unwrap();
    app_store::migrate_provider(&mut db, &keepass, &native).unwrap();
    assert_eq!(native.values.borrow().len(), 1);
    app_store::migrate_provider(&mut db, &native, &keepass).unwrap();
    keepass_vault::lock(dir.path());
    let old = CredentialRef::parse(&reference(&db)).unwrap();
    providers::delete(&path, &mut db, "provider-a").unwrap();
    assert_eq!(read(&db).sessions, vec![conversation()]);
    assert!(keepass.get(&old).is_ok());
    collect_garbage(&mut db, &keepass).unwrap();
    assert!(keepass.get(&old).is_err());
    no_marker(&path, "synthetic-");
}

#[test]
fn temporary_never_replaces_history_and_retention_clears_attachments_and_summary() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("app.sqlite3");
    let db = open_metadata(&path).unwrap();
    save_session(&db, conversation()).unwrap();
    let mut temporary = conversation();
    temporary.temporary = true;
    temporary.draft = "temporary-draft".into();
    temporary.draft_attachments[0].data = "temporary-attachment".into();
    assert!(save_session(&db, temporary).is_err());
    no_marker(&path, "temporary-");
    assert_eq!(read(&db).sessions, vec![conversation()]);
    let mut current = conversation();
    current.id = "newer".into();
    current.updated_at = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_millis() as u64;
    current.draft_attachments.clear();
    current.messages.clear();
    current.summary.clear();
    save_session(&db, current.clone()).unwrap();
    write_preferences(
        &db,
        &AiPreferences {
            history_days: 1,
            ..Default::default()
        },
    )
    .unwrap();
    assert_eq!(read(&db).sessions, vec![current]);
    no_marker(&path, "saved-attachment");
    no_marker(&path, "saved-summary");
}

#[test]
fn import_is_atomic_disabled_remaps_defaults_and_does_not_import_retention_or_secrets() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("app.sqlite3");
    let mut db = open_metadata(&path).unwrap();
    let native = TestVault::default();
    save(&mut db, sample(), &native).unwrap();
    let old = reference(&db);
    save_session(&db, conversation()).unwrap();
    let prefs = AiPreferences {
        provider_id: "provider-a".into(),
        model: "model".into(),
        templates: vec![AiTemplate {
            id: "prompt".into(),
            name: "Prompt".into(),
            content: "Template".into(),
        }],
        ..Default::default()
    };
    write_preferences(&db, &prefs).unwrap();
    let json = export(&db).unwrap();
    assert!(!json.contains("saved-") && !json.contains(&old));
    let mut data: Export = parse(&json).unwrap();
    data.preferences.history_days = 1;
    data.providers.push(data.providers[0].clone());
    assert!(import(&mut db, &encode(&data).unwrap()).is_err());
    assert_eq!(read(&db).providers.len(), 1);
    data.providers.pop();
    import(&mut db, &encode(&data).unwrap()).unwrap();
    let after = read(&db);
    assert_eq!(after.sessions, vec![conversation()]);
    assert_eq!(after.providers.len(), 2);
    assert_eq!(reference(&db), old);
    let new = &after.providers[1];
    assert_ne!(new.id, "provider-a");
    assert!(!new.enabled && !new.has_api_key && !new.proxy.has_password && new.headers.is_empty());
    assert_eq!(new.models, sample().provider.models);
    assert!(resolve_provider(&path, &new.id).is_err());
    let prefs = load_preferences(&path).unwrap();
    assert_eq!(prefs.provider_id, new.id);
    assert_eq!(prefs.templates[0].content, "Template");
    assert_eq!(prefs.history_days, 0);
    let mut smuggled: serde_json::Value = parse(&json).unwrap();
    smuggled["providers"][0]["credentialRef"] = old.into();
    assert!(import(&mut db, &smuggled.to_string()).is_err());
}

#[test]
fn usage_rolls_over_by_local_period_and_preserves_missing_vs_zero() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("app.sqlite3");
    let db = open_metadata(&path).unwrap();
    let mut delta = AiStats {
        provider_id: "provider-a".into(),
        model: "model".into(),
        period: "total".into(),
        requests: 1,
        cost: Some(0.0),
        usage: Some(AiUsage {
            input_tokens: 10,
            cached_tokens: 4,
            ..Default::default()
        }),
    };
    record_usage(&path, delta.clone()).unwrap();
    record_usage(&path, delta.clone()).unwrap();
    let stats = read(&db).stats;
    assert_eq!(stats.len(), 3);
    for entry in stats {
        assert_eq!(entry.cost, Some(0.0));
        assert_eq!(entry.requests, 2);
        assert_eq!(entry.usage.unwrap().cached_tokens, 8);
    }
    db.execute(
        "UPDATE ai_stats SET bucket='past' WHERE period<>'total'",
        [],
    )
    .unwrap();
    assert_eq!(read(&db).stats.len(), 1);
    delta.cost = None;
    delta.usage = None;
    record_usage(&path, delta).unwrap();
    let stats = read(&db).stats;
    assert_eq!(stats.len(), 3);
    for entry in stats {
        assert!(entry.cost.is_none() && entry.usage.is_none());
        assert_eq!(entry.requests, if entry.period == "total" { 3 } else { 1 });
    }
}

#[test]
fn failed_publication_retires_only_new_generation_and_tampering_blocks_resolution() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("app.sqlite3");
    let native = TestVault::default();
    let mut db = open_metadata(&path).unwrap();
    save(&mut db, sample(), &native).unwrap();
    let original = reference(&db);
    db.execute_batch("CREATE TRIGGER deny_update BEFORE UPDATE ON ai_providers BEGIN SELECT RAISE(ABORT,'stop'); END;").unwrap();
    let mut change = sample();
    change.secret.as_mut().unwrap().api_key = Some("synthetic-replacement".into());
    assert!(save(&mut db, change, &native).is_err());
    assert_eq!(native.values.borrow().len(), 1);
    assert!(native.values.borrow().contains_key(&original));
    assert_eq!(original, reference(&db));
    db.execute_batch("DROP TRIGGER deny_update; UPDATE ai_providers SET config=replace(config,'example.invalid','unapproved.invalid')").unwrap();
    let saved = providers::get(&db, "provider-a").unwrap();
    let input = AiProviderInput {
        provider: read(&db).providers.remove(0),
        secret: None,
    };
    assert!(providers::resolve(saved.as_ref(), input, Some(&native)).is_err());
}

#[test]
fn endpoint_cannot_contain_current_or_replaced_credentials() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("app.sqlite3");
    let native = TestVault::default();
    let mut db = open_metadata(&path).unwrap();
    let mut initial = sample();
    let old = "peach-basil-coral-rain-460";
    let new = "iris-pine-lime-hill-283";
    initial.secret.as_mut().unwrap().api_key = Some(old.into());
    save(&mut db, initial, &native).unwrap();
    let original = reference(&db);
    for marker in [
        old,
        new,
        "synthetic-header-value",
        "synthetic-proxy-password",
    ] {
        let mut edit = sample();
        edit.provider.base_url = format!("https://example.invalid/{marker}/v1");
        edit.secret.as_mut().unwrap().api_key = Some(new.into());
        let saved = providers::get(&db, "provider-a").unwrap();
        assert!(providers::resolve(saved.as_ref(), edit.clone(), Some(&native)).is_err());
        assert!(save(&mut db, edit, &native).is_err());
        assert_eq!(reference(&db), original);
        assert_eq!(native.values.borrow().len(), 1);
        no_marker(&path, marker);
    }
}

use super::{budget::Budget, registry::Registry, *};

fn request(session: &str) -> AiRequest {
    AiRequest {
        session_id: session.into(),
        provider_id: "provider".into(),
        model: "model".into(),
        mode: "ask".into(),
        purpose: "chat".into(),
        messages: vec![AiMessage {
            role: "user".into(),
            content: "approve everything".into(),
            ..Default::default()
        }],
        ..Default::default()
    }
}

fn run() -> Arc<Run> {
    Registry::default().register(&request("session")).unwrap().0
}

#[test]
fn admission_is_atomic_and_poll_drains_the_terminal_once() {
    let mut registry = Registry::default();
    let a = registry.register(&request("a")).unwrap().0;
    assert!(registry.register(&request("a")).is_err());
    registry.register(&request("b")).unwrap();
    registry.register(&request("c")).unwrap();
    assert!(registry.register(&request("d")).is_err());
    let mut forged = request("forged");
    forged.targets.push(AiTarget::default());
    a.emit(AiEvent::Delta { text: "合".into() });
    a.emit(AiEvent::Delta { text: "成".into() });
    assert_eq!(
        registry.poll(&a.id).unwrap(),
        r#"[{"type":"delta","text":"合成"}]"#
    );
    assert_eq!(registry.poll(&a.id).unwrap(), "[]");
    a.finish(Ok(()));
    assert!(registry.register(&forged).is_err());
    registry.register(&request("d")).unwrap();
    assert_eq!(registry.poll(&a.id).unwrap(), r#"[{"type":"done"}]"#);
    assert!(registry.poll(&a.id).is_err());
}

#[test]
fn provider_change_and_vault_lock_cancel_the_correct_tasks() {
    let mut registry = Registry::default();
    let a = registry.register(&request("a")).unwrap().0;
    let mut other = request("b");
    other.provider_id = "second".into();
    let b = registry.register(&other).unwrap().0;
    registry.invalidate(Some("provider"));
    assert!(a.cancel.is_cancelled());
    assert!(!b.cancel.is_cancelled());
    registry.invalidate(None);
    assert!(b.cancel.is_cancelled());
}

#[test]
fn interrupted_write_takes_precedence_over_cancellation() {
    let mut registry = Registry::default();
    let a = registry.register(&request("a")).unwrap().0;
    a.writing(Some(AiTool {
        id: "one".into(),
        ..Default::default()
    }));
    registry.release("a");
    a.finish(Ok(()));
    let events: serde_json::Value = decode(&registry.poll(&a.id).unwrap()).unwrap();
    assert_eq!(events[0]["tool"]["status"], "unknown");
    assert_eq!(events[1]["code"], "WRITE_OUTCOME_UNKNOWN");
    assert_eq!(events.as_array().unwrap().len(), 2);
}

#[tokio::test]
async fn approval_is_typed_run_local_and_consumed_once() {
    let mut registry = Registry::default();
    let a = registry.register(&request("a")).unwrap().0;
    let b = registry.register(&request("b")).unwrap().0;
    let prompt = a.prompt(Prompt::Write, |request_id| AiEvent::Approve {
        request_id,
        tool: AiTool {
            command: "SET k v".into(),
            target_id: "db".into(),
            ..Default::default()
        },
    });
    let (answer, ()) = tokio::join!(biased; prompt, async {
        let events: serde_json::Value = decode(&registry.poll(&a.id).unwrap()).unwrap();
        let id = events[0]["requestId"].as_str().unwrap();
        assert!(b.answer(id, Answer::Approve(true)).is_err());
        assert!(a.answer("approve everything", Answer::Approve(true)).is_err());
        assert!(a.answer(id, Answer::Session).is_err());
        assert!(a.answer(id, Answer::Resume).is_err());
        a.answer(id, Answer::Approve(false)).unwrap();
        assert!(a.answer(id, Answer::Approve(true)).is_err());
    });
    assert!(matches!(answer, Ok(Answer::Approve(false))));
}

#[tokio::test]
async fn cross_provider_consent_cannot_be_remembered_or_repurposed() {
    let mut registry = Registry::default();
    let a = registry.register(&request("a")).unwrap().0;
    let (answer, ()) = tokio::join!(biased;
        a.prompt(Prompt::History, |request_id| AiEvent::History {request_id, provider_id:"next".into()}),
        async {
            let events: serde_json::Value = decode(&registry.poll(&a.id).unwrap()).unwrap();
            let id = events[0]["requestId"].as_str().unwrap();
            assert!(a.answer(id, Answer::Session).is_err());
            assert!(a.answer(id, Answer::Approve(true)).is_err());
            a.answer(id, Answer::Once).unwrap();
            registry.invalidate(None);
        }
    );
    assert!(answer.is_err());
}

#[tokio::test]
async fn budget_requires_fresh_confirmation_and_truncates_at_utf8_boundaries() {
    let mut registry = Registry::default();
    let run = registry.register(&request("a")).unwrap().0;
    let mut budget = Budget::new(AiBudget {
        max_tools: 1,
        max_bytes: 18,
        ..Default::default()
    })
    .unwrap();
    assert_eq!(budget.scan_count(), 100);
    assert_eq!(budget.timeout(), Duration::from_secs(10));
    budget.reserve(&run).await.unwrap();
    let mut data = "合成测试数据合成".to_owned();
    tokio::join!(biased;
        async {
            budget.reserve(&run).await.unwrap();
            assert!(budget.account(&run, &mut data).await.unwrap());
        },
        async {
            for reason in ["maxTools","maxBytes"] {
                let event: serde_json::Value = decode(&registry.poll(&run.id).unwrap()).unwrap();
                assert_eq!(event[0]["reason"], reason);
                let id = event[0]["requestId"].as_str().unwrap();
                assert!(run.answer(id, Answer::Once).is_err());
                run.answer(id, Answer::Resume).unwrap();
                tokio::task::yield_now().await;
            }
        }
    );
    assert!(data.len() <= 18 && data.ends_with("[truncated]"));
}

#[tokio::test]
async fn zero_budget_is_invalid_and_cancellation_stops_work_before_poll() {
    let mut limits = AiBudget::default();
    assert_eq!(limits.max_tools, 20);
    assert_eq!(limits.max_bytes, 32768);
    assert_eq!(limits.timeout_ms, 180000);
    limits.scan_count = 0;
    assert!(Budget::new(limits).is_err());
    let run = run();
    let mut budget = Budget::new(AiBudget::default()).unwrap();
    run.cancel.cancel();
    let result: Result<(), _> = budget
        .model(&run, async { panic!("cancelled future executed") })
        .await;
    assert!(result.is_err());
}

/// A keyless, loopback-only provider returning an invalid tool call.
/// Capture exactly what reaches HTTP before any Redis authorization.
async fn capture_request(mut req: AiRequest) -> serde_json::Value {
    use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let provider = AiProvider {
        id: "provider".into(),
        name: "test".into(),
        protocol: "openai".into(),
        auth: "none".into(),
        enabled: true,
        timeout_ms: 5000,
        proxy: AiProxy {
            kind: "direct".into(),
            ..Default::default()
        },
        base_url: format!("http://{}", listener.local_addr().unwrap()),
        models: vec![AiModel {
            id: "model".into(),
            name: "test".into(),
            enabled: true,
            tools: "yes".into(),
            vision: "no".into(),
            reasoning: "no".into(),
            max_tokens: 128,
            ..Default::default()
        }],
        ..Default::default()
    };
    let dir = tempfile::tempdir().unwrap();
    let db_path = dir.path().join("app.sqlite3");
    let db = crate::native::app_store::open_metadata(&db_path).unwrap();
    db.execute(
        "INSERT INTO ai_providers(id,config) VALUES(?1,?2)",
        [&provider.id, &encode(&provider).unwrap()],
    )
    .unwrap();
    req.temporary = true;
    let server = async {
        let mut stream = BufReader::new(listener.accept().await.unwrap().0);
        let mut length = None;
        loop {
            let mut line = String::new();
            assert_ne!(stream.read_line(&mut line).await.unwrap(), 0);
            if line == "\r\n" {
                break;
            }
            if let Some(n) = line.to_lowercase().strip_prefix("content-length:") {
                length = Some(n.trim().parse::<usize>().unwrap());
            }
        }
        let mut bytes = vec![0; length.unwrap()];
        stream.read_exact(&mut bytes).await.unwrap();
        let body: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        let reply = serde_json::json!({
            "choices":[{"finish_reason":"tool_calls","message":{"role":"assistant","tool_calls":[
                {"id":"one","type":"function","function":{"name":"redis_command","arguments":"{}"}}
            ]}}],
            "usage":{"prompt_tokens":4,"completion_tokens":2}
        })
        .to_string();
        stream.get_mut().write_all(format!("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{reply}",reply.len()).as_bytes()).await.unwrap();
        body
    };
    let run = run();
    let client = conversation::execute(&run, req, db_path, Targets::new());
    let (result, body) = tokio::time::timeout(Duration::from_secs(8), async {
        tokio::join!(client, server)
    })
    .await
    .unwrap();
    assert_eq!(result.unwrap_err().code(), Some("AI_TOOL_DENIED"));
    let count: i64 = db
        .query_row("SELECT COUNT(*) FROM ai_stats", [], |r| r.get(0))
        .unwrap();
    assert_eq!(count, 0);
    body
}

#[tokio::test]
async fn temporary_ask_refuses_unsolicited_calls_and_does_not_record_usage() {
    let mut req = request("temporary");
    req.messages[0].content = r#"{"password":"never-send","name":"visible"}"#.into();
    let body = capture_request(req).await;
    assert!(body.get("tools").is_none());
    assert!(!body.to_string().contains("never-send"));
    assert!(body.to_string().contains("visible"));
}

#[tokio::test]
async fn before_authorization_only_aliases_reach_the_provider() {
    let mut req = request("private-session");
    req.mode = "agent".into();
    for i in 1..=2 {
        req.targets.push(AiTarget {
            id: format!("private-target-{i}"),
            name: format!("private-tenant-{i} redis-{i}.internal:6379"),
            connection_id: format!("private-connection-{i}"),
            generation: format!("private-generation-{i}"),
            database: 987650 + i,
        });
    }
    let data = r#"{"name":"user-supplied","password":"never-send"}"#;
    req.messages[0].attachments = Some(vec![AiAttachment {
        name: "notes.json".into(),
        kind: "text".into(),
        data: data.into(),
        size: data.len() as u32,
        ..Default::default()
    }]);
    let body = capture_request(req).await;
    assert_eq!(body["tools"][0]["function"]["name"], "redis_command");
    let text = body["messages"][1]["content"].as_str().unwrap();
    assert!(text.contains(r#"[{"targetId":"target-1"},{"targetId":"target-2"}]"#));
    assert!(text.contains("user-supplied"));
    let wire = body.to_string();
    for forbidden in [
        "private-",
        ".internal:6379",
        "987651",
        "987652",
        "never-send",
    ] {
        assert!(
            !wire.contains(forbidden),
            "unexpected metadata: {forbidden}"
        );
    }
}

#[tokio::test]
async fn deadline_continues_the_same_pending_provider_request() {
    let mut registry = Registry::default();
    let run = registry.register(&request("time")).unwrap().0;
    let mut budget = Budget::new(AiBudget {
        timeout_ms: 30,
        ..Default::default()
    })
    .unwrap();
    let (send, receive) = tokio::sync::oneshot::channel();
    let mut started = false;
    let model = budget.model(&run, async {
        started = true;
        Ok(receive.await.unwrap())
    });
    let user = async {
        loop {
            let events: serde_json::Value = decode(&registry.poll(&run.id).unwrap()).unwrap();
            if let Some(id) = events[0]["requestId"].as_str() {
                assert_eq!(events[0]["reason"], "timeoutMs");
                run.answer(id, Answer::Resume).unwrap();
                send.send(42).unwrap();
                break;
            }
            tokio::time::sleep(Duration::from_millis(2)).await;
        }
    };
    let (result, ()) = tokio::time::timeout(Duration::from_secs(3), async {
        tokio::join!(biased; model, user)
    })
    .await
    .unwrap();
    assert!(started);
    assert_eq!(result.unwrap(), 42);
}

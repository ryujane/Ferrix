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

#[tokio::test]
async fn admission_is_atomic_and_only_one_listener_receives_the_terminal() {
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
    let listener = registry.subscribe(&a.id).unwrap();
    assert!(registry.subscribe(&a.id).is_err());
    let (events, finished) = listener.next_events().await;
    assert!(!finished);
    assert_eq!(
        encode(&events).unwrap(),
        r#"[{"type":"delta","text":"合成"}]"#
    );
    let (terminal, ()) = tokio::join!(biased; listener.next_events(), async { a.finish(Ok(())) });
    assert_eq!(terminal, (vec![AiEvent::Done], true));
    assert!(registry.register(&forged).is_err());
    registry.register(&request("d")).unwrap();
    registry.retire(&a.id);
    assert!(registry.subscribe(&a.id).is_err());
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

#[tokio::test]
async fn interrupted_write_takes_precedence_over_cancellation() {
    let mut registry = Registry::default();
    let a = registry.register(&request("a")).unwrap().0;
    a.writing(Some(AiTool {
        id: "one".into(),
        ..Default::default()
    }));
    registry.release("a");
    a.finish(Ok(()));
    let events: serde_json::Value = serde_json::to_value(a.next_events().await.0).unwrap();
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
        let events: serde_json::Value = serde_json::to_value(a.next_events().await.0).unwrap();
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
            let events: serde_json::Value = serde_json::to_value(a.next_events().await.0).unwrap();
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
                let event = serde_json::to_value(run.next_events().await.0).unwrap();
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

async fn loopback_provider() -> (tempfile::TempDir, tokio::net::TcpListener) {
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
    (dir, listener)
}

async fn receive_request(
    listener: &tokio::net::TcpListener,
) -> (tokio::net::TcpStream, serde_json::Value) {
    use tokio::io::{AsyncBufReadExt, AsyncReadExt, BufReader};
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
    (stream.into_inner(), serde_json::from_slice(&bytes).unwrap())
}

#[tokio::test]
async fn chat_delivers_sse_text_before_the_server_sends_the_next_frame() {
    use tokio::io::AsyncWriteExt;
    let (dir, listener) = loopback_provider().await;
    let mut req = request("stream");
    req.temporary = true;
    req.parameters = Some(AiParameters {
        stream: Some(true),
        ..Default::default()
    });
    let run = run();
    let client = async {
        let path = dir.path().join("app.sqlite3");
        let result = conversation::execute(&run, req, path, Targets::new()).await;
        run.finish(result);
    };
    let server = async {
        let (mut socket, body) = receive_request(&listener).await;
        assert_eq!(body["stream"], true);
        socket
            .write_all(
                b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\n",
            )
            .await
            .unwrap();
        for text in ["剩余", "时间"] {
            let frame = serde_json::json!({"choices":[{"delta":{"content":text}}]});
            socket
                .write_all(format!("data: {frame}\n\n").as_bytes())
                .await
                .unwrap();
            // No more bytes are sent until the consumer receives this frame.
            let (events, finished) = run.next_events().await;
            assert!(!finished);
            assert_eq!(events, [AiEvent::Delta { text: text.into() }]);
        }
        socket.write_all(b"data: {\"choices\":[{\"delta\":{},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n").await.unwrap();
        assert_eq!(run.next_events().await, (vec![AiEvent::Done], true));
    };
    tokio::time::timeout(Duration::from_secs(3), async {
        tokio::join!(client, server)
    })
    .await
    .unwrap();
}

#[tokio::test]
async fn ask_grants_are_scoped_to_the_binding_and_disconnect_spares_plain_chat() {
    let (session, log, server) = redis::tests::fixture(redis::tests::Fault::Json).await;
    let mut registry = Registry::default();
    let mut req = request("ask");
    let target = AiTarget {
        id: "db".into(),
        generation: "1".into(),
        ..Default::default()
    };
    let bind = |registry: &mut Registry| {
        let handle = AgentSession::bind(&session, 0, "1").unwrap();
        registry.bind("ask".into(), target.clone(), handle).unwrap();
    };
    let key = (req.session_id.clone(), target.id.clone());
    bind(&mut registry);
    let (plain, _) = registry.register(&req).unwrap();
    registry.unbind(&key);
    plain.check().unwrap();
    registry.retire(&plain.id);
    bind(&mut registry);
    req.targets.push(target.clone());
    let initial = log.lock().unwrap().len();
    for answer in [Answer::Deny, Answer::Once, Answer::Session] {
        let (run, mut targets) = registry.register(&req).unwrap();
        let allowed = answer != Answer::Deny;
        let access = targets.get_mut("db").unwrap().authorize(&run, "db");
        tokio::pin!(access);
        let events = tokio::select! {
            result = &mut access => panic!("expected consent before {result:?}"),
            (events, _) = run.next_events() => events,
        };
        let AiEvent::Authorize { request_id, .. } = &events[0] else {
            panic!("expected read consent")
        };
        run.answer(request_id, answer).unwrap();
        assert_eq!(access.await.unwrap(), allowed);
        registry.retire(&run.id);
    }
    let (run, mut targets) = registry.register(&req).unwrap();
    let access = targets.get_mut("db").unwrap().authorize(&run, "db");
    assert!(
        tokio::time::timeout(Duration::from_secs(1), access)
            .await
            .unwrap()
            .unwrap()
    );
    registry.unbind(&key);
    assert!(run.cancel.is_cancelled());
    assert_eq!(log.lock().unwrap().len(), initial);
    server.abort();
}

#[tokio::test]
async fn reads_refill_free_slots_and_preserve_result_order_across_write_and_budget_barriers() {
    use serde_json::{Value, json};
    let gate = Arc::new(tokio::sync::Notify::new());
    let (session, log, server) =
        redis::tests::fixture(redis::tests::Fault::HoldPing(gate.clone())).await;
    let mut registry = Registry::default();
    let mut req = request("parallel");
    req.mode = "agent".into();
    for id in ["a", "b"] {
        let target = AiTarget {
            id: id.into(),
            generation: "1".into(),
            ..Default::default()
        };
        let binding = AgentSession::bind(&session, 0, "1").unwrap();
        registry
            .bind(req.session_id.clone(), target.clone(), binding)
            .unwrap();
        req.targets.push(target);
    }
    let (run, targets) = registry.register(&req).unwrap();
    let mut agent = agent::Agent {
        run: &run,
        denials: Default::default(),
        targets,
        redactor: Redactor::new(&[], &[], &[]),
        budget: Budget::new(AiBudget {
            max_tools: 5,
            ..Default::default()
        })
        .unwrap(),
    };
    let mut routes = agent::Routes::new(&req.targets);
    let call = |name: &str, arguments: Value| transport::Call {
        id: nonce(),
        name: name.into(),
        arguments,
    };
    let calls = [
        call(
            "redis_read",
            json!({"targetId":"target-1","argv":["PING","hold"]}),
        ),
        call(
            "redis_inspect_key",
            json!({"targetId":"target-2","key":"absent"}),
        ),
        call("redis_read", json!({"targetId":"target-1","argv":["PING"]})),
        call(
            "redis_read",
            json!({"targetId":"target-2","argv":["PTTL","k"]}),
        ),
        call(
            "redis_read",
            json!({"targetId":"target-1","argv":["JSON.GET","doc"]}),
        ),
        call(
            "redis_write",
            json!({"targetId":"target-1","argv":["SET","k","v"]}),
        ),
        call(
            "redis_read",
            json!({"targetId":"target-1","argv":["STRLEN","after"]}),
        ),
    ];
    let observe = async {
        let mut active = 0;
        let mut peak = 0;
        let mut resumed = false;
        loop {
            for event in run.next_events().await.0 {
                match event {
                    AiEvent::Authorize { request_id, .. } => {
                        run.answer(&request_id, Answer::Once).unwrap()
                    }
                    AiEvent::Tool { tool } if tool.status == "running" => {
                        active += 1;
                        peak = peak.max(active);
                    }
                    AiEvent::Tool { tool } if tool.status == "done" => {
                        active -= 1;
                        if tool.command.contains("JSON.GET") {
                            assert!(active >= 1);
                            assert!(log.lock().unwrap().iter().all(|a| a[0] != "WATCH"));
                            gate.notify_one();
                        }
                    }
                    AiEvent::Budget { request_id, reason } => {
                        assert_eq!(reason, "maxTools");
                        assert_eq!(active, 0);
                        resumed = true;
                        run.answer(&request_id, Answer::Resume).unwrap();
                    }
                    AiEvent::Approve { request_id, .. } => {
                        assert!(resumed);
                        assert!((2..=4).contains(&peak));
                        run.answer(&request_id, Answer::Approve(true)).unwrap();
                        return;
                    }
                    _ => {}
                }
            }
        }
    };
    let results = tokio::time::timeout(Duration::from_secs(3), async {
        tokio::join!(agent.calls(&mut req, &calls, &mut routes), observe).0
    })
    .await
    .unwrap()
    .unwrap();
    // The resumed budget has exactly three slots left. Keep the successful
    // sibling, report the read failure and never start the queued write.
    let mixed = [
        call(
            "redis_read",
            json!({"targetId":"target-1","argv":["HGET","doc","price"]}),
        ),
        call("redis_read", json!({"targetId":"target-2","argv":["PING"]})),
        call(
            "redis_write",
            json!({"targetId":"target-1","argv":["SET","skipped","v"]}),
        ),
    ];
    let partial = tokio::time::timeout(
        Duration::from_secs(3),
        agent.calls(&mut req, &mixed, &mut routes),
    )
    .await
    .unwrap()
    .unwrap();
    server.abort();
    assert_eq!(agent.budget.available(), 0);
    assert!(partial[0].is_error && partial[0].content.contains("WRONG_TYPE"));
    assert!(!partial[0].content.contains("private server detail"));
    assert!(!partial[1].is_error && partial[1].content.contains("PONG"));
    assert!(partial[2].is_error && partial[2].content.contains("AI_TOOL_SKIPPED"));
    assert!(
        log.lock()
            .unwrap()
            .iter()
            .all(|args| !args.iter().any(|arg| arg == "skipped"))
    );
    let data: Vec<Value> = results
        .iter()
        .map(|s| serde_json::from_str(&s.content).unwrap())
        .collect();
    assert_eq!(data[0]["data"], "hold");
    assert_eq!(data[1]["key"], "absent");
    assert_eq!(data[2]["data"], "PONG");
    assert_eq!(data[3]["data"], -2);
    assert_eq!(data[4]["data"], json!([123]));
    assert_eq!(data[5]["acknowledged"], true);
    assert_eq!(data[6]["data"], 4);
    let log = log.lock().unwrap();
    let position = |name| log.iter().position(|args| args[0] == name).unwrap();
    assert!(position("EXEC") < position("STRLEN"));
}

#[tokio::test]
async fn agent_requires_separate_approval_for_a_write_and_an_unknown_command() {
    let (session, log, server) = redis::tests::fixture(redis::tests::Fault::Json).await;
    let mut req = request("changes");
    req.mode = "agent".into();
    let target = AiTarget {
        id: "db".into(),
        generation: "1".into(),
        ..Default::default()
    };
    let mut registry = Registry::default();
    let binding = AgentSession::bind(&session, 0, "1").unwrap();
    registry
        .bind(req.session_id.clone(), target.clone(), binding)
        .unwrap();
    req.targets.push(target);
    let (run, targets) = registry.register(&req).unwrap();
    let mut agent = agent::Agent {
        run: &run,
        denials: Default::default(),
        targets,
        redactor: Redactor::new(&[], &[], &[]),
        budget: Budget::new(AiBudget::default()).unwrap(),
    };
    let mut routes = agent::Routes::new(&req.targets);
    let call = |name: &str, argv: &[&str]| transport::Call {
        id: nonce(),
        name: name.into(),
        arguments: serde_json::json!({"targetId":"target-1", "argv":argv}),
    };
    req.connections.push(AiConnection {
        id: String::new(),
        name: "Local".into(),
        generation: "1".into(),
        cluster: false,
        database: 0,
    });
    let set = ["SET", "k", "v"];
    req.mode = "ask".into();
    for (mixed, expected) in [
        (
            [call("redis_read", &["PING"]), call("redis_read", &set)],
            "AI_TOOL_DENIED",
        ),
        (
            [
                transport::Call {
                    id: nonce(),
                    name: "request_agent_mode".into(),
                    arguments: serde_json::json!({}),
                },
                call("redis_write", &set),
            ],
            "AI_TOOL_BATCH",
        ),
    ] {
        let rejected = tokio::time::timeout(
            Duration::from_secs(1),
            agent.calls(&mut req, &mixed, &mut routes),
        )
        .await
        .unwrap();
        assert_eq!(rejected.unwrap_err().code(), Some(expected));
    }
    req.mode = "agent".into();
    let calls = [
        call("redis_write", &set),
        transport::Call {
            id: nonce(),
            name: "list_sessions".into(),
            arguments: serde_json::json!({}),
        },
        call("redis_write", &["TEST.UNKNOWN", "k"]),
    ];
    let user = async {
        let mut first = None;
        let mut listed = false;
        loop {
            for event in run.next_events().await.0 {
                match event {
                    AiEvent::Authorize { request_id, .. } => {
                        run.answer(&request_id, Answer::Once).unwrap()
                    }
                    AiEvent::Tool { tool } if tool.name == "list_sessions" => {
                        assert!(log.lock().unwrap().iter().any(|a| a[0] == "EXEC"));
                        listed = true;
                    }
                    AiEvent::Approve { request_id, tool } => {
                        if let Some(previous) = first {
                            assert!(listed);
                            assert_ne!(previous, request_id);
                            assert_eq!(tool.risk.as_deref(), Some("unknown"));
                            run.answer(&request_id, Answer::Approve(false)).unwrap();
                            return;
                        }
                        assert_eq!(tool.risk.as_deref(), Some("write"));
                        assert!(log.lock().unwrap().iter().all(|a| a[0] != "SET"));
                        run.answer(&request_id, Answer::Approve(true)).unwrap();
                        first = Some(request_id);
                    }
                    _ => {}
                }
            }
        }
    };
    let result = tokio::time::timeout(Duration::from_secs(3), async {
        tokio::join!(agent.calls(&mut req, &calls, &mut routes), user).0
    })
    .await
    .unwrap();
    let results = result.unwrap();
    assert!(results[0].content.contains("acknowledged"));
    assert!(results[2].is_error && results[2].content.contains("AI_ACCESS_DENIED"));
    let retry = [call("redis_write", &["TEST.UNKNOWN", "k"])];
    let denied = tokio::time::timeout(
        Duration::from_secs(1),
        agent.calls(&mut req, &retry, &mut routes),
    )
    .await
    .unwrap()
    .unwrap();
    assert!(denied[0].content.contains("AI_ACCESS_DENIED"));
    server.abort();
    let log = log.lock().unwrap();
    assert_eq!(log.iter().filter(|a| a[0] == "SET").count(), 1);
    assert!(log.iter().all(|a| a[0] != "TEST.UNKNOWN"));
}

async fn reply_call(socket: tokio::net::TcpStream, name: &str, argv: &[&str]) {
    reply_tool(
        socket,
        name,
        serde_json::json!({"targetId":"target-1", "argv":argv}),
    )
    .await;
}

async fn reply_tool(socket: tokio::net::TcpStream, name: &str, args: serde_json::Value) {
    reply_tool_with_text(socket, name, args, "").await;
}

async fn reply_tool_with_text(
    socket: tokio::net::TcpStream,
    name: &str,
    args: serde_json::Value,
    text: &str,
) {
    use serde_json::json;
    reply_message(
        socket,
        json!({"role":"assistant","content":text,"tool_calls":[
            {"id":nonce(),"type":"function","function":{"name":name,"arguments":args.to_string()}}
        ]}),
    )
    .await;
}

async fn reply_message(mut socket: tokio::net::TcpStream, message: serde_json::Value) {
    use tokio::io::AsyncWriteExt;
    let reason = if message["tool_calls"].is_array() {
        "tool_calls"
    } else {
        "stop"
    };
    let reply = serde_json::json!({
        "choices":[{"finish_reason":reason,"message":message}],
        "usage":{"prompt_tokens":4,"completion_tokens":2}
    })
    .to_string();
    let response = format!(
        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{reply}",
        reply.len()
    );
    socket.write_all(response.as_bytes()).await.unwrap();
}

async fn receive_failure(listener: &tokio::net::TcpListener, code: &str) -> tokio::net::TcpStream {
    let (socket, body) = receive_request(listener).await;
    let messages = body["messages"].as_array().unwrap();
    let last = messages.last().unwrap();
    assert_eq!(last["role"], "tool");
    assert_eq!(
        last["tool_call_id"],
        messages[messages.len() - 2]["tool_calls"][0]["id"]
    );
    let failure: serde_json::Value =
        serde_json::from_str(last["content"].as_str().unwrap()).unwrap();
    assert_eq!(failure["code"], code);
    socket
}

async fn finish_after_failure(listener: &tokio::net::TcpListener, code: &str) {
    let socket = receive_failure(listener, code).await;
    reply_message(
        socket,
        serde_json::json!({"role":"assistant","content":"I cannot complete this operation."}),
    )
    .await;
}

#[tokio::test]
async fn list_sessions_shares_online_names_but_only_selected_databases_without_granting_access() {
    use serde_json::{Value, json};
    for allow in [false, true] {
        let (dir, listener) = loopback_provider().await;
        let (session, log, server) = redis::tests::fixture(redis::tests::Fault::Json).await;
        let mut req = request(&nonce());
        req.temporary = true;
        let mut registry = Registry::default();
        for (db, connection, name) in [
            (0, "private-a", "订单缓存"),
            (987651, "private-a", "订单缓存"),
            (987652, "private-b", "Staging"),
            (987654, "private-c", "redis://user:never-send@localhost"),
            (987653, "private-d", "Unselected"),
        ] {
            let target = AiTarget {
                id: format!("private-{db}"),
                generation: "1".into(),
                database: db,
                connection_id: connection.into(),
                name: name.into(),
            };
            registry
                .bind(
                    req.session_id.clone(),
                    target.clone(),
                    AgentSession::bind(&session, db, "1").unwrap(),
                )
                .unwrap();
            if !req.connections.iter().any(|c| c.id == connection) {
                req.connections.push(AiConnection {
                    id: connection.into(),
                    name: name.into(),
                    generation: "1".into(),
                    cluster: false,
                    database: db,
                });
            }
            if db != 987653 {
                req.targets.push(target);
            }
        }
        let (run, targets) = registry.register(&req).unwrap();
        let client = conversation::execute(&run, req, dir.path().join("app.sqlite3"), targets);
        let provider = async {
            let (socket, _) = receive_request(&listener).await;
            reply_tool_with_text(socket, "list_sessions", json!({}), "Checking connections.").await;
            let (socket, body) = receive_request(&listener).await;
            let wire = body.to_string();
            for hidden in ["private-", "987653", "never-send"] {
                assert!(!wire.contains(hidden), "unexpected metadata: {hidden}");
            }
            let last = body["messages"].as_array().unwrap().last().unwrap();
            let result: Value = serde_json::from_str(last["content"].as_str().unwrap()).unwrap();
            assert_eq!(
                result["sessions"],
                json!([
                    {"connection":"connection-1","connectionName":"订单缓存","database":0,"targetId":"target-1","readAuthorized":false},
                    {"connection":"connection-1","connectionName":"订单缓存","database":987651,"targetId":"target-2","readAuthorized":false},
                    {"connection":"connection-2","connectionName":"Staging","database":987652,"targetId":"target-3","readAuthorized":false},
                    {"connection":"connection-3","connectionName":"[REDACTED]","database":987654,"targetId":"target-4","readAuthorized":false},
                    {"connection":"connection-4","connectionName":"Unselected"}
                ])
            );
            reply_call(socket, "redis_read", &["PING"]).await;
            let (socket, _) = receive_request(&listener).await;
            reply_tool(socket, "request_agent_mode", json!({"reason":"Set a key"})).await;
            let (socket, body) = receive_request(&listener).await;
            let offered = |name: &str| {
                body["tools"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .any(|t| t["function"]["name"] == name)
            };
            assert!(!offered("request_agent_mode"));
            assert_eq!(offered("redis_write"), allow);
            assert_eq!(
                body["messages"][0]["content"]
                    .as_str()
                    .unwrap()
                    .contains("Agent is active"),
                allow
            );
            reply_call(socket, "redis_write", &["SET", "k", "v"]).await;
            if allow {
                let (socket, body) = receive_request(&listener).await;
                assert!(
                    body["messages"].as_array().unwrap().last().unwrap()["content"]
                        .as_str()
                        .unwrap()
                        .contains("acknowledged")
                );
                reply_call(socket, "redis_write", &["FLUSHDB"]).await;
            }
            finish_after_failure(&listener, "AI_TOOL_DENIED").await;
        };
        let user = async {
            let mut listed = false;
            let mut introduction = String::new();
            let mut enabled = false;
            let mut grants = 0;
            loop {
                for event in run.next_events().await.0 {
                    match event {
                        AiEvent::Delta { text } => introduction.push_str(&text),
                        AiEvent::Tool { tool } if tool.name == "list_sessions" => {
                            assert_eq!(introduction, "Checking connections.");
                            let local = tool.result.unwrap();
                            assert!(local.contains("target-2 · 订单缓存 · DB 987651"));
                            assert!(!local.contains("987653"));
                            listed = true;
                        }
                        other if !listed => panic!("unexpected event before listing: {other:?}"),
                        AiEvent::Authorize { request_id, .. } => {
                            assert!(listed);
                            grants += 1;
                            run.answer(&request_id, Answer::Session).unwrap();
                        }
                        AiEvent::AgentMode { request_id, reason } => {
                            assert_eq!(reason, "Set a key");
                            assert_eq!(grants, 1);
                            assert!(run.answer(&request_id, Answer::Approve(true)).is_err());
                            assert!(run.answer(&request_id, Answer::Session).is_err());
                            run.answer(
                                &request_id,
                                if allow {
                                    Answer::EnableAgent
                                } else {
                                    Answer::Deny
                                },
                            )
                            .unwrap();
                            assert!(run.answer(&request_id, Answer::EnableAgent).is_err());
                            if !allow {
                                return;
                            }
                        }
                        AiEvent::AgentModeEnabled => enabled = true,
                        AiEvent::Approve { request_id, .. } => {
                            assert!(enabled && grants == 2);
                            assert!(log.lock().unwrap().iter().all(|a| a[0] != "EXEC"));
                            run.answer(&request_id, Answer::Approve(true)).unwrap();
                            return;
                        }
                        _ => {}
                    }
                }
            }
        };
        let result = tokio::time::timeout(Duration::from_secs(5), async {
            tokio::join!(client, provider, user).0
        })
        .await
        .unwrap();
        server.abort();
        result.unwrap();
        assert_eq!(
            log.lock()
                .unwrap()
                .iter()
                .filter(|a| a[0] == "EXEC")
                .count(),
            usize::from(allow)
        );
    }
}

#[tokio::test]
async fn user_denials_reach_the_model_without_reprompting_or_executing_the_command() {
    use serde_json::json;
    for write in [false, true] {
        let (dir, listener) = loopback_provider().await;
        let (session, log, server) = redis::tests::fixture(redis::tests::Fault::Json).await;
        let mut req = request(&nonce());
        req.temporary = true;
        req.mode = "agent".into();
        let mut registry = Registry::default();
        for id in ["selected", "other-alias"] {
            let target = AiTarget {
                id: id.into(),
                generation: "1".into(),
                ..Default::default()
            };
            registry
                .bind(
                    req.session_id.clone(),
                    target.clone(),
                    AgentSession::bind(&session, 0, "1").unwrap(),
                )
                .unwrap();
            req.targets.push(target);
        }
        let (run, targets) = registry.register(&req).unwrap();
        let client = conversation::execute(&run, req, dir.path().join("app.sqlite3"), targets);
        let provider = async {
            let (mut socket, _) = receive_request(&listener).await;
            let (name, argv) = if write {
                ("redis_write", json!(["SET", "k", "secret"]))
            } else {
                ("redis_read", json!(["JSON.GET", "doc"]))
            };
            for alias in ["target-1", "target-2"] {
                reply_tool(socket, name, json!({"targetId":alias,"argv":argv})).await;
                socket = receive_failure(&listener, "AI_ACCESS_DENIED").await;
            }
            if write {
                reply_call(socket, "redis_read", &["JSON.GET", "doc"]).await;
                let (next, body) = receive_request(&listener).await;
                assert!(
                    body["messages"].as_array().unwrap().last().unwrap()["content"]
                        .as_str()
                        .unwrap()
                        .contains("[123]")
                );
                socket = next;
            }
            reply_message(
                socket,
                json!({"role":"assistant","content":"I respected your decision."}),
            )
            .await;
        };
        let user = async {
            let mut authorized = false;
            let mut approved = false;
            let mut answer = String::new();
            loop {
                let (events, finished) = run.next_events().await;
                for event in events {
                    match event {
                        AiEvent::Authorize { request_id, .. } => {
                            assert!(!authorized, "repeated read prompt");
                            authorized = true;
                            run.answer(
                                &request_id,
                                if write { Answer::Once } else { Answer::Deny },
                            )
                            .unwrap();
                        }
                        AiEvent::Approve { request_id, .. } => {
                            assert!(write && !approved, "unexpected approval prompt");
                            approved = true;
                            run.answer(&request_id, Answer::Approve(false)).unwrap();
                        }
                        AiEvent::Delta { text } => answer.push_str(&text),
                        AiEvent::Error { message, .. } => panic!("{message}"),
                        _ => {}
                    }
                }
                if finished {
                    break;
                }
            }
            assert!(authorized && approved == write);
            assert_eq!(answer, "I respected your decision.");
        };
        tokio::time::timeout(Duration::from_secs(3), async {
            tokio::join!(async { run.finish(client.await) }, provider, user);
        })
        .await
        .unwrap();
        server.abort();
        let log = log.lock().unwrap();
        assert!(
            log.iter()
                .all(|a| !matches!(a[0].as_str(), "SET" | "EXEC" | "MULTI"))
        );
        for command in ["WATCH", "JSON.GET"] {
            assert_eq!(
                log.iter().filter(|a| a[0] == command).count(),
                usize::from(write)
            );
        }
    }
}

#[tokio::test]
async fn denied_history_and_redis_context_stay_private_while_the_fresh_question_is_answered() {
    let (dir, listener) = loopback_provider().await;
    let (session, _, server) = redis::tests::fixture(redis::tests::Fault::Json).await;
    let mut req = request(&nonce());
    req.temporary = true;
    req.summary = Some("withheld-summary".into());
    req.messages[0].content = "current question".into();
    req.messages[0].context = Some(vec![AiContext {
        title: "withheld-title".into(),
        content: "withheld-data".into(),
        target_id: Some("db".into()),
    }]);
    req.messages.insert(
        0,
        AiMessage {
            role: "assistant".into(),
            provider_id: Some("other".into()),
            content: "withheld-history".into(),
            ..Default::default()
        },
    );
    let mut registry = Registry::default();
    let target = AiTarget {
        id: "db".into(),
        generation: "1".into(),
        ..Default::default()
    };
    registry
        .bind(
            req.session_id.clone(),
            target.clone(),
            AgentSession::bind(&session, 0, "1").unwrap(),
        )
        .unwrap();
    req.targets.push(target);
    let (run, targets) = registry.register(&req).unwrap();
    let client = conversation::execute(&run, req, dir.path().join("app.sqlite3"), targets);
    let user = async {
        for _ in 0..2 {
            let events = run.next_events().await.0;
            let id = match &events[0] {
                AiEvent::History { request_id, .. } | AiEvent::Authorize { request_id, .. } => {
                    request_id
                }
                _ => panic!("expected a consent prompt"),
            };
            run.answer(id, Answer::Deny).unwrap();
        }
    };
    let provider = async {
        let (socket, body) = receive_request(&listener).await;
        let wire = body.to_string();
        assert!(!wire.contains("withheld-"));
        assert!(wire.contains("current question"));
        assert!(wire.contains("declined to share") && wire.contains("denied Redis access"));
        reply_call(socket, "redis_read", &["PING"]).await;
        finish_after_failure(&listener, "AI_ACCESS_DENIED").await;
    };
    tokio::time::timeout(Duration::from_secs(3), async {
        tokio::join!(client, user, provider).0
    })
    .await
    .unwrap()
    .unwrap();
    server.abort();
}

#[tokio::test]
async fn ask_waits_for_access_returns_the_read_and_blocks_a_followup_write() {
    let (dir, listener) = loopback_provider().await;
    let (session, log, server) = redis::tests::fixture(redis::tests::Fault::Json).await;
    let mut req = request(&nonce());
    req.temporary = true;
    let target = AiTarget {
        id: nonce(),
        generation: "1".into(),
        ..Default::default()
    };
    req.targets.push(target.clone());
    let binding = AgentSession::bind(&session, 0, "1").unwrap();
    let mut registry = Registry::default();
    registry
        .bind(req.session_id.clone(), target.clone(), binding)
        .unwrap();
    let (run, targets) = registry.register(&req).unwrap();
    let client = conversation::execute(&run, req, dir.path().join("app.sqlite3"), targets);
    let provider = async {
        let (socket, body) = receive_request(&listener).await;
        let tools = body["tools"].as_array().unwrap();
        let mut names: Vec<_> = tools
            .iter()
            .map(|t| t["function"]["name"].as_str().unwrap())
            .collect();
        names.sort_unstable();
        assert_eq!(
            names,
            [
                "list_sessions",
                "redis_big_keys",
                "redis_inspect_key",
                "redis_memory_analysis",
                "redis_read",
                "redis_scan_keys",
                "redis_server_info",
                "redis_slowlog",
                "request_agent_mode"
            ]
        );
        reply_tool(
            socket,
            "redis_scan_keys",
            serde_json::json!({
                "targetId":"target-1", "cursor":0, "pattern":"private-pattern"
            }),
        )
        .await;
        let (socket, body) = receive_request(&listener).await;
        let feedback = body["messages"].as_array().unwrap().last().unwrap()["content"]
            .as_str()
            .unwrap();
        assert!(feedback.contains("redis_scan_keys") && feedback.contains("cursor"));
        assert!(!feedback.contains("private-pattern"));
        assert!(log.lock().unwrap().iter().all(|cmd| cmd[0] != "SCAN"));
        reply_call(socket, "redis_read", &["KEYS", "private-pattern"]).await;
        let socket = receive_failure(&listener, "AI_TOOL_DENIED").await;
        reply_call(socket, "redis_read", &["HGET", "doc", "price"]).await;
        let socket = receive_failure(&listener, "WRONG_TYPE").await;
        reply_call(socket, "redis_read", &["JSON.GET", "doc", "$.price"]).await;
        let (socket, body) = receive_request(&listener).await;
        let result = body["messages"].as_array().unwrap().last().unwrap();
        assert_eq!(result["role"], "tool");
        assert!(result["content"].as_str().unwrap().contains("[123]"));
        reply_call(socket, "redis_write", &["SET", "doc", "new"]).await;
        finish_after_failure(&listener, "AI_TOOL_DENIED").await;
    };
    let user = async {
        loop {
            for event in run.next_events().await.0 {
                if let AiEvent::Authorize {
                    request_id,
                    target_id,
                } = event
                {
                    assert_eq!(target_id, target.id);
                    assert!(!log.lock().unwrap().iter().any(|a| a[0] == "JSON.GET"));
                    run.answer(&request_id, Answer::Once).unwrap();
                    return;
                }
            }
        }
    };
    let result = tokio::time::timeout(Duration::from_secs(5), async {
        tokio::join!(client, provider, user).0
    })
    .await;
    server.abort();
    result.unwrap().unwrap();
    let commands = log.lock().unwrap();
    assert_eq!(commands.iter().filter(|a| a[0] == "HGET").count(), 1);
    assert!(commands.iter().all(|a| a[0] != "KEYS"));
    assert_eq!(commands.iter().filter(|a| a[0] == "JSON.GET").count(), 1);
    assert!(commands.iter().all(|a| a[0] != "SET" && a[0] != "WATCH"));
}

fn tool_names(body: &serde_json::Value) -> Vec<&str> {
    body["tools"]
        .as_array()
        .unwrap()
        .iter()
        .map(|t| t["function"]["name"].as_str().unwrap())
        .collect()
}

#[tokio::test]
async fn empty_chat_can_discover_switch_and_request_access_in_the_same_turn() {
    for mode in ["ask", "agent"] {
        discover_and_switch(mode).await;
    }
}

async fn discover_and_switch(mode: &str) {
    use serde_json::{Value, json};
    let (dir, listener) = loopback_provider().await;
    let (session, log, server) = redis::tests::fixture(redis::tests::Fault::Json).await;
    let mut req = request(&nonce());
    req.temporary = true;
    req.connections.push(AiConnection {
        id: "private-id".into(),
        name: "Orders".into(),
        generation: "1".into(),
        cluster: false,
        database: 3,
    });
    let (run, targets) = Registry::default().register(&req).unwrap();
    let client = conversation::execute(&run, req, dir.path().join("app.sqlite3"), targets);
    let provider = async {
        let (socket, body) = receive_request(&listener).await;
        assert_eq!(
            tool_names(&body),
            ["list_sessions", "request_agent_mode", "switch_connection"]
        );
        assert!(!body.to_string().contains("Orders"));
        let system = body["messages"][0]["content"].as_str().unwrap();
        assert!(!system.contains("redis_read") && !system.contains("redis_write"));
        reply_tool(socket, "list_sessions", json!({})).await;
        let (socket, body) = receive_request(&listener).await;
        let last = body["messages"].as_array().unwrap().last().unwrap();
        let listed: Value = serde_json::from_str(last["content"].as_str().unwrap()).unwrap();
        assert_eq!(
            listed["sessions"],
            json!([{"connection":"connection-1","connectionName":"Orders"}])
        );
        let socket = if mode == "agent" {
            reply_tool(socket, "request_agent_mode", json!({})).await;
            let (socket, body) = receive_request(&listener).await;
            assert_eq!(tool_names(&body), ["list_sessions", "switch_connection"]);
            socket
        } else {
            socket
        };
        reply_tool(
            socket,
            "switch_connection",
            json!({"connection":"connection-1","database":0}),
        )
        .await;
        let (socket, body) = receive_request(&listener).await;
        assert!(!body.to_string().contains("private-id"));
        assert!(tool_names(&body).contains(&"redis_read"));
        assert_eq!(tool_names(&body).contains(&"redis_write"), mode == "agent");
        assert_eq!(
            tool_names(&body).contains(&"request_agent_mode"),
            mode == "ask"
        );
        reply_call(socket, "redis_read", &["JSON.GET", "doc", "$.price"]).await;
        let (socket, _) = receive_request(&listener).await;
        let socket = if mode == "ask" {
            reply_tool(socket, "request_agent_mode", json!({"reason":"Set a key"})).await;
            receive_request(&listener).await.0
        } else {
            socket
        };
        reply_tool(
            socket,
            "switch_connection",
            json!({"connection":"connection-1"}),
        )
        .await;
        let (socket, body) = receive_request(&listener).await;
        let last = body["messages"].as_array().unwrap().last().unwrap();
        let changed: Value = serde_json::from_str(last["content"].as_str().unwrap()).unwrap();
        assert!(!tool_names(&body).contains(&"request_agent_mode"));
        assert_eq!(tool_names(&body).contains(&"redis_write"), mode == "agent");
        let system = body["messages"][0]["content"].as_str().unwrap();
        assert!(system.contains("redis_read"));
        assert_eq!(system.contains("redis_write"), mode == "agent");
        assert!(!system.contains("request_agent_mode"));
        assert_eq!(changed["targetId"], "target-2");
        assert_eq!(changed["database"], 3);
        assert_eq!(changed["readAuthorized"], false);
        // A command using the original alias must never be rerouted to DB 3.
        reply_call(socket, "redis_read", &["JSON.GET", "doc", "$.price"]).await;
        finish_after_failure(&listener, "AI_TOOL_ARGUMENT").await;
    };
    let user = async {
        let mut previous = None;
        let mut switches = 0;
        loop {
            for event in run.next_events().await.0 {
                match event {
                    AiEvent::AgentMode { request_id, .. } => {
                        let answer = if mode == "ask" {
                            assert_eq!(switches, 1);
                            Answer::Deny
                        } else {
                            Answer::EnableAgent
                        };
                        run.answer(&request_id, answer).unwrap();
                    }
                    AiEvent::BindTarget { binding_id, target } => {
                        assert_eq!(target.database, if switches == 0 { 0 } else { 3 });
                        assert_eq!(target.connection_id, "private-id");
                        assert!(run.answer(&binding_id, Answer::Session).is_err());
                        assert!(run.answer(&binding_id, Answer::Approve(true)).is_err());
                        let binding =
                            AgentSession::bind(&session, target.database, &target.generation)
                                .unwrap();
                        REGISTRY
                            .lock()
                            .unwrap()
                            .bind(run.session.clone(), target, binding)
                            .unwrap();
                        run.answer(&binding_id, Answer::Bound).unwrap();
                    }
                    AiEvent::TargetSwitched => {
                        switches += 1;
                        if switches == 2 {
                            REGISTRY
                                .lock()
                                .unwrap()
                                .unbind(&(run.session.clone(), previous.unwrap()));
                            run.check().unwrap();
                            return;
                        }
                    }
                    AiEvent::Authorize {
                        request_id,
                        target_id,
                    } => {
                        assert_eq!(switches, 1);
                        previous = Some(target_id);
                        run.answer(&request_id, Answer::Session).unwrap();
                    }
                    _ => {}
                }
            }
        }
    };
    let result = tokio::time::timeout(Duration::from_secs(5), async {
        tokio::join!(client, provider, user).0
    })
    .await;
    REGISTRY.lock().unwrap().release(&run.session);
    server.abort();
    result.unwrap().unwrap();
    assert_eq!(
        log.lock()
            .unwrap()
            .iter()
            .filter(|a| a[0] == "JSON.GET")
            .count(),
        1
    );
}

#[tokio::test]
async fn automatic_selection_rejects_invalid_aliases_and_nonzero_cluster_databases() {
    use serde_json::json;
    let mut req = request(&nonce());
    req.mode = "agent".into();
    req.connections.push(AiConnection {
        id: "private-id".into(),
        name: "Orders".into(),
        generation: "1".into(),
        cluster: true,
        database: 0,
    });
    let run = run();
    let mut agent = agent::Agent {
        run: &run,
        denials: Default::default(),
        targets: Targets::new(),
        redactor: Redactor::new(&[], &[], &[]),
        budget: Budget::new(AiBudget::default()).unwrap(),
    };
    let mut routes = agent::Routes::new(&[]);
    for (connection, database, expected) in [
        ("private-id", 0, "AI_TOOL_ARGUMENT"),
        ("connection-2", 0, "AI_TOOL_ARGUMENT"),
        ("connection-1", 3, "AI_TOOL_DENIED"),
    ] {
        let calls = [transport::Call {
            id: nonce(),
            name: "switch_connection".into(),
            arguments: json!({"connection":connection, "database":database}),
        }];
        let result = tokio::time::timeout(
            Duration::from_secs(1),
            agent.calls(&mut req, &calls, &mut routes),
        )
        .await
        .unwrap();
        assert_eq!(result.unwrap_err().code(), Some(expected));
    }
}

#[tokio::test]
async fn repeated_invalid_mode_requests_can_be_corrected_without_granting_consent() {
    let (dir, listener) = loopback_provider().await;
    let mut req = request(&nonce());
    req.temporary = true;
    let run = run();
    let client = conversation::execute(&run, req, dir.path().join("app.sqlite3"), Targets::new());
    let provider = async {
        for _ in 0..2 {
            let (socket, body) = receive_request(&listener).await;
            assert_eq!(tool_names(&body), ["list_sessions", "request_agent_mode"]);
            reply_tool(
                socket,
                "request_agent_mode",
                serde_json::json!({"reason":123}),
            )
            .await;
        }
        let (socket, body) = receive_request(&listener).await;
        assert_eq!(tool_names(&body), ["list_sessions", "request_agent_mode"]);
        let messages = body["messages"].as_array().unwrap();
        assert_eq!(
            messages
                .iter()
                .filter(|m| m["role"] == "tool"
                    && m["content"]
                        .as_str()
                        .unwrap()
                        .contains("request_agent_mode: reason must be a string"))
                .count(),
            2
        );
        reply_tool(socket, "list_sessions", serde_json::json!({})).await;
        let (socket, body) = receive_request(&listener).await;
        let result: serde_json::Value = serde_json::from_str(
            body["messages"].as_array().unwrap().last().unwrap()["content"]
                .as_str()
                .unwrap(),
        )
        .unwrap();
        assert_eq!(result["mode"], "ask");
        reply_message(
            socket,
            serde_json::json!({"role":"assistant","content":"No connections are online."}),
        )
        .await;
    };
    tokio::time::timeout(Duration::from_secs(3), async {
        tokio::join!(client, provider).0
    })
    .await
    .unwrap()
    .unwrap();
    let text: String = run
        .next_events()
        .await
        .0
        .into_iter()
        .filter_map(|event| match event {
            AiEvent::Delta { text } => Some(text),
            _ => None,
        })
        .collect();
    assert_eq!(text, "No connections are online.");
}

/// Capture exactly what reaches HTTP before any Redis authorization.
async fn capture_request(mut req: AiRequest) -> serde_json::Value {
    let (dir, listener) = loopback_provider().await;
    let db_path = dir.path().join("app.sqlite3");
    let db = crate::native::app_store::open_metadata(&db_path).unwrap();
    req.temporary = true;
    let server = async {
        let (socket, body) = receive_request(&listener).await;
        reply_call(socket, "redis_write", &["FLUSHDB"]).await;
        finish_after_failure(&listener, "AI_TOOL_DENIED").await;
        body
    };
    let run = run();
    let client = conversation::execute(&run, req, db_path, Targets::new());
    let (result, body) = tokio::time::timeout(Duration::from_secs(8), async {
        tokio::join!(client, server)
    })
    .await
    .unwrap();
    result.unwrap();
    let count: i64 = db
        .query_row(
            "SELECT (SELECT COUNT(*) FROM ai_stats) + (SELECT COUNT(*) FROM ai_usage_trend)",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(count, 0);
    body
}

#[tokio::test]
async fn temporary_ask_refuses_unsolicited_calls_and_does_not_record_usage() {
    let mut req = request("temporary");
    req.messages[0].content = r#"{"password":"never-send","name":"visible"}"#.into();
    let body = capture_request(req).await;
    assert_eq!(tool_names(&body), ["list_sessions", "request_agent_mode"]);
    assert!(!body.to_string().contains("never-send"));
    assert!(body.to_string().contains("visible"));
    let mut agent = request("no-connections");
    agent.mode = "agent".into();
    assert_eq!(tool_names(&capture_request(agent).await), ["list_sessions"]);
}

#[tokio::test]
async fn initial_request_identifies_targets_only_by_alias() {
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
    assert!(
        body["tools"]
            .as_array()
            .unwrap()
            .iter()
            .any(|t| t["function"]["name"] == "redis_write")
    );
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
        let events = serde_json::to_value(run.next_events().await.0).unwrap();
        let id = events[0]["requestId"].as_str().unwrap();
        assert_eq!(events[0]["reason"], "timeoutMs");
        run.answer(id, Answer::Resume).unwrap();
        send.send(42).unwrap();
    };
    let (result, ()) = tokio::time::timeout(Duration::from_secs(3), async {
        tokio::join!(biased; model, user)
    })
    .await
    .unwrap();
    assert!(started);
    assert_eq!(result.unwrap(), 42);
}

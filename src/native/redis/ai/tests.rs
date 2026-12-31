use super::*;
use redis::Value as Resp;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};

fn args(words: &[&str]) -> Vec<String> {
    words.iter().map(|s| s.to_string()).collect()
}

fn options(port: u16) -> StandaloneOptions {
    StandaloneOptions {
        host: "127.0.0.1".into(),
        port: port.into(),
        database: None,
        username: None,
        password: None,
        tls: None,
        ssh: None,
        proxy: None,
        connect_timeout_ms: Some(1000),
        operation_timeout_ms: Some(1500),
        max_response_bytes: None,
    }
}

async fn parent(options: StandaloneOptions) -> RedisSession {
    let connection = open_connection(&options, None, None).await.unwrap();
    let mut state = SessionState::new(options, None, None, &connection);
    state.interactive.get_mut().connection = Some(connection);
    RedisSession {
        state: Arc::new(state),
    }
}

fn redis_call(mode: &str, name: &str, input: &Value) -> tools::Invocation {
    let tools::Operation::Redis(call) = tools::resolve(mode, name, input).unwrap() else {
        panic!("expected a Redis operation")
    };
    call
}

#[test]
fn registry_rejects_scope_mismatches_and_malformed_arguments_before_dispatch() {
    let valid = json!({"targetId":"a","argv":["SET","key a","v 'x'"]});
    let write = redis_call("agent", "redis_write", &valid);
    assert_eq!(write.argv, ["SET", "key a", "v 'x'"]);
    assert_eq!(write.risk, Decision::Write);
    let unknown = json!({"targetId":"a","argv":["TEST.UNKNOWN","key"]});
    assert_eq!(
        redis_call("agent", "redis_write", &unknown).risk,
        Decision::Unknown
    );
    for mode in ["ask", "agent"] {
        for name in ["redis_read", "redis_command", "shell"] {
            assert!(tools::resolve(mode, name, &valid).is_err());
            assert!(tools::resolve(mode, name, &unknown).is_err());
        }
        for (name, input) in [
            ("list_sessions", json!({"targetId":"a"})),
            (
                "switch_connection",
                json!({"connection":"connection-1","database":-1}),
            ),
            (
                "switch_connection",
                json!({"connection":"connection-1","database":2147483648u64}),
            ),
            (
                "switch_connection",
                json!({"connection":"connection-1","database":0,"approve":true}),
            ),
            (
                "request_agent_mode",
                json!({"approve":true,"argv":["SET","k","v"]}),
            ),
            ("redis_write", json!({"targetId":"a","argv":["GET","k"]})),
            ("redis_write", json!({"targetId":"a","argv":["FLUSHDB"]})),
            (
                "redis_server_info",
                json!({"targetId":"a","section":"memory\nSET k v"}),
            ),
            ("redis_inspect_key", json!({"targetId":"a"})),
            ("redis_memory_analysis", json!({"targetId":"a","key":null})),
            ("redis_slowlog", json!({"targetId":"a","count":0})),
            ("redis_scan_keys", json!({"targetId":"a","cursor":"-1"})),
            ("redis_big_keys", json!({"targetId":"a","limit":51})),
        ] {
            assert!(tools::resolve(mode, name, &input).is_err(), "{mode} {name}");
        }
    }
    assert!(tools::resolve("ask", "redis_write", &valid).is_err());
    for input in [
        json!({"targetId":"a","argv":["GET","k"],"approve":true}),
        json!({"targetId":"a","argv":["GET",0]}),
        json!({"targetId":"a","argv":[["GET","k"],["DEL","k"]]}),
        json!({"targetId":"a","argv":[]}),
        json!({"targetId":" ","argv":["PING"]}),
        json!({"targetId":"a","argv":["GET","x".repeat(32768)]}),
    ] {
        assert!(tools::resolve("agent", "redis_read", &input).is_err())
    }
}

#[test]
fn opaque_bytes_and_slowlog_do_not_disclose_arguments() {
    let mut sample = reply::Sample::default();
    for bytes in [b"ab\0cd".as_slice(), b"ab\xffcd"] {
        assert_eq!(sample.string(bytes, 4096), json!({"binary":true,"bytes":5}));
    }
    let log = Resp::Array(vec![
        Resp::Int(1),
        Resp::Int(2),
        Resp::Int(3),
        Resp::Array(vec![
            Resp::BulkString(b"SET".to_vec()),
            Resp::BulkString(b"secret".to_vec()),
        ]),
        Resp::BulkString(b"private".to_vec()),
    ]);
    assert_eq!(
        sample.slowlog(&[log]),
        json!([{"command":"SET","durationUs":3,"time":2,"id":1}])
    );
    assert_eq!(
        sample.fields(&[
            Resp::BulkString(vec![255]),
            Resp::BulkString(b"secret".to_vec())
        ]),
        json!({})
    );
    assert!(sample.truncated && sample.binary);
}

#[test]
fn reply_limits_rows_bytes_and_stream_entries() {
    let mut sample = reply::Sample::default();
    let values = vec![Resp::Int(1); 70];
    assert_eq!(
        sample.value(&Resp::Array(values)).as_array().unwrap().len(),
        50
    );
    let row = Resp::Array(vec![
        Resp::BulkString(b"1-0".to_vec()),
        Resp::Array(vec![
            Resp::BulkString(b"field".to_vec()),
            Resp::BulkString(b"data".to_vec()),
        ]),
    ]);
    let rows = sample.stream(&vec![row; 21]);
    assert_eq!(rows.as_array().unwrap().len(), 20);
    assert_eq!(rows[0]["fields"]["field"], "data");
    assert_eq!(
        sample.string("测试".as_bytes(), 4),
        json!({"bytes":6,"omitted":true,"reason":"truncated_value"})
    );
    assert!(sample.truncated);
    assert!(reply::bounded(rows, 256)["data"].is_null());
}

#[test]
fn incomplete_scalars_are_omitted_without_losing_complete_siblings() {
    let mut sample = reply::Sample::default();
    let value = Resp::BulkString(format!("private-prefix{}", "a".repeat(4096)).into_bytes());
    let fields = sample.fields(&[
        Resp::BulkString(b"long".to_vec()),
        value.clone(),
        Resp::BulkString(b"short".to_vec()),
        Resp::BulkString(b"visible".to_vec()),
    ]);
    assert_eq!(fields["long"]["reason"], "truncated_value");
    assert_eq!(fields["short"], "visible");
    assert!(!fields.to_string().contains("private-prefix"));
    assert!(sample.truncated);
    let mut sample = reply::Sample::default();
    let strings = sample.value(&Resp::Array(vec![
        value.clone(),
        Resp::BulkString(vec![b'x'; 4096]),
    ]));
    assert_eq!(strings[0]["omitted"], true);
    assert_eq!(strings[1].as_str().unwrap().len(), 4096);
    assert_eq!(
        sample.json_value(&value).unwrap()["reason"],
        "truncated_value"
    );
    assert!(sample.truncated);
}

async fn request(reader: &mut BufReader<tokio::net::TcpStream>) -> Option<Vec<String>> {
    let mut line = String::new();
    if reader.read_line(&mut line).await.unwrap() == 0 {
        return None;
    }
    let count: usize = line[1..].trim().parse().unwrap();
    let mut args = Vec::new();
    for _ in 0..count {
        line.clear();
        reader.read_line(&mut line).await.unwrap();
        let n: usize = line[1..].trim().parse().unwrap();
        let mut buf = vec![0; n + 2];
        reader.read_exact(&mut buf).await.unwrap();
        args.push(String::from_utf8(buf[..n].to_vec()).unwrap());
    }
    Some(args)
}

#[derive(Clone)]
pub(crate) enum Fault {
    HoldPing(Arc<tokio::sync::Notify>),
    LoseExec,
    DenyMulti,
    Json,
    JsonWrite,
}

pub(crate) async fn fixture(
    fault: Fault,
) -> (
    RedisSession,
    Arc<StdMutex<Vec<Vec<String>>>>,
    tokio::task::JoinHandle<()>,
) {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let events = Arc::new(StdMutex::new(Vec::new()));
    let log = events.clone();
    let server = tokio::spawn(async move {
        loop {
            let (socket, _) = listener.accept().await.unwrap();
            let events = log.clone();
            let fault = fault.clone();
            tokio::spawn(async move {
                let mut reader = BufReader::new(socket);
                let mut committed = false;
                while let Some(args) = request(&mut reader).await {
                    events.lock().unwrap().push(args.clone());
                    // STRLEN observed four bytes, but the key grew before GETRANGE.
                    if args[0] == "GETRANGE" && args[1] == "growing" {
                        let n = args[3].parse::<usize>().unwrap() + 1;
                        let frame = format!("${n}\r\n{}\r\n", "x".repeat(n));
                        reader.get_mut().write_all(frame.as_bytes()).await.unwrap();
                        continue;
                    }
                    let response = match args[0].as_str() {
                        "CLIENT" | "SELECT" | "WATCH" => "+OK\r\n",
                        "PING" if args.get(1).is_some_and(|s| s == "hold") => {
                            if let Fault::HoldPing(gate) = &fault {
                                gate.notified().await;
                            }
                            "+hold\r\n"
                        }
                        "PING" => "+PONG\r\n",
                        "TYPE" if matches!(fault, Fault::JsonWrite) => "+ReJSON-RL\r\n",
                        "PTTL" if matches!(fault, Fault::JsonWrite) => ":5000\r\n",
                        "JSON.SET" => "+QUEUED\r\n",
                        "JSON.GET" if committed => "$5\r\n[456]\r\n",
                        "TYPE" => "+none\r\n",
                        "PTTL" => ":-2\r\n",
                        "JSON.GET" => "$5\r\n[123]\r\n",
                        "HGET" if args[1] == "doc" => "-WRONGTYPE private server detail\r\n",
                        "JSON.MGET" => "*2\r\n$5\r\n[123]\r\n$-1\r\n",
                        "STRLEN" => ":4\r\n",
                        "SUBSTR" | "GETRANGE" if args[1] == "profile" => "$2\r\nxx\r\n",
                        "MULTI" if matches!(fault, Fault::DenyMulti) => {
                            "-NOPERM no transaction\r\n"
                        }
                        "MULTI" => "+OK\r\n",
                        "SET" | "TEST.UNKNOWN" => "+QUEUED\r\n",
                        "COMMAND" => "-ERR no key spec\r\n",
                        "EXEC" if matches!(fault, Fault::LoseExec) => return,
                        "EXEC" => {
                            committed = true;
                            "*1\r\n+OK\r\n"
                        }
                        _ => "-ERR unexpected command\r\n",
                    };
                    if reader
                        .get_mut()
                        .write_all(response.as_bytes())
                        .await
                        .is_err()
                    {
                        return;
                    }
                }
            });
        }
    });
    (parent(options(port)).await, events, server)
}

#[tokio::test]
async fn projections_keep_scope_and_never_emit_an_incomplete_string() {
    let (session, _, server) = fixture(Fault::Json).await;
    let agent = AgentSession::bind(&session, 0, "1").unwrap();
    for name in ["GETRANGE", "SUBSTR"] {
        let result = agent
            .read(&args(&[name, "profile", "1", "2"]), 100)
            .await
            .unwrap();
        assert_eq!(result["scope"]["start"], 1);
        assert_eq!(result["scope"]["endInclusive"], 2);
        assert_eq!(result["truncated"], true);
        assert_eq!(result["data"]["reason"], "truncated_value");
        assert!(!result.to_string().contains("xx"));
    }
    let grown = agent.read(&args(&["GET", "growing"]), 100).await.unwrap();
    assert_eq!(grown["truncated"], true);
    assert_eq!(grown["data"]["omitted"], true);
    let json = agent
        .read(&args(&["JSON.MGET", "doc", "missing", "$.price"]), 100)
        .await
        .unwrap();
    assert_eq!(json["scope"]["path"], "$.price");
    assert_eq!(
        json["data"],
        json!([{"key":"doc","value":[123]},{"key":"missing","value":null}])
    );
    server.abort();
}

#[tokio::test]
async fn json_change_samples_only_reviewed_path_and_reports_ttl() {
    let (session, events, server) = fixture(Fault::JsonWrite).await;
    let agent = AgentSession::bind(&session, 0, "1").unwrap();
    let argv = args(&["JSON.SET", "doc", "$.price", "456"]);
    let prepared = agent.prepare(&argv).await.unwrap();
    assert_eq!(prepared.diff()["before"][0]["data"], json!([123]));
    assert_eq!(prepared.diff()["after"]["path"], "$.price");
    let result = prepared.execute().await.unwrap();
    assert_eq!(result["after"][0]["data"], json!([456]));
    assert_eq!(result["after"][0]["pttlMs"], 5000);
    let log = events.lock().unwrap();
    assert!(log.contains(&argv));
    assert!(
        log.iter()
            .filter(|a| a[0] == "JSON.GET")
            .all(|a| a[2] == "$.price")
    );
    server.abort();
}

#[tokio::test]
async fn lost_exec_is_unknown_and_never_retried() {
    let (session, events, server) = fixture(Fault::LoseExec).await;
    let agent = AgentSession::bind(&session, 3, "1").unwrap();
    let argv = args(&["SET", "key a", "v 'x'"]);
    let prepared = agent.prepare(&argv).await.unwrap();
    assert_eq!(prepared.diff()["argv"], json!(argv));
    assert_eq!(prepared.diff()["before"][0]["pttlMs"], -2);
    assert!(events.lock().unwrap().iter().all(|a| a[0] != "SET"));
    let result = prepared.execute().await.unwrap_err();
    assert_eq!(result.code(), Some("WRITE_OUTCOME_UNKNOWN"));
    let log = events.lock().unwrap();
    assert_eq!(log.iter().filter(|a| a[0] == "EXEC").count(), 1);
    assert_eq!(
        log.iter().filter(|a| a[0] == "SET").collect::<Vec<_>>(),
        vec![&argv]
    );
    server.abort();
}

#[tokio::test]
async fn policy_denials_and_transaction_acl_prevent_dispatch() {
    let (session, events, server) = fixture(Fault::DenyMulti).await;
    let agent = AgentSession::bind(&session, 0, "1").unwrap();
    let initial = events.lock().unwrap().len();
    for argv in [
        &["FLUSHDB"][..],
        &["SELECT", "2"],
        &["AUTH", "bad"],
        &["EXEC"],
    ] {
        assert!(agent.prepare(&args(argv)).await.is_err());
        assert!(agent.read(&args(argv), 100).await.is_err());
    }
    let argv = args(&["SET", "k", "v"]);
    assert!(agent.read(&argv, 100).await.is_err());
    assert_eq!(events.lock().unwrap().len(), initial);
    assert!(agent.prepare(&argv).await.unwrap().execute().await.is_err());
    let log = events.lock().unwrap();
    assert!(log.iter().any(|a| a[0] == "MULTI"));
    assert!(log.iter().all(|a| !matches!(a[0].as_str(), "SET" | "EXEC")));
    server.abort();
}

#[tokio::test]
async fn json_path_preserved_and_disconnect_revokes_preview() {
    let (session, events, server) = fixture(Fault::Json).await;
    assert!(AgentSession::bind(&session, 0, "stale").is_err());
    let agent = AgentSession::bind(&session, 3, "1").unwrap();
    let argv = args(&["JSON.GET", "doc", "$.price"]);
    let result = agent.read(&argv, 100).await.unwrap();
    assert_eq!(result["data"], json!([123]));
    assert!(events.lock().unwrap().contains(&argv));
    assert_eq!(session.get_info().database, 0);
    let prepared = agent.prepare(&args(&["SET", "k", "v"])).await.unwrap();
    session.close();
    agent.closed().await;
    assert!(agent.is_closed());
    assert!(prepared.execute().await.is_err());
    assert!(agent.read(&argv, 100).await.is_err());
    assert!(events.lock().unwrap().iter().all(|a| a[0] != "SET"));
    server.abort();
}

#[tokio::test]
async fn unknown_is_not_a_read_and_needs_a_new_preview_each_time() {
    let (session, events, server) = fixture(Fault::Json).await;
    let agent = AgentSession::bind(&session, 0, "1").unwrap();
    let argv = args(&["TEST.UNKNOWN", "k"]);
    assert!(agent.read(&argv, 100).await.is_err());
    let first = agent.prepare(&argv).await.unwrap();
    assert_eq!(first.diff()["unknown"], true);
    drop(first);
    let second = agent.prepare(&argv).await.unwrap();
    assert!(
        events
            .lock()
            .unwrap()
            .iter()
            .all(|a| a[0] != "TEST.UNKNOWN")
    );
    assert_eq!(second.execute().await.unwrap()["acknowledged"], true);
    let log = events.lock().unwrap();
    assert_eq!(log.iter().filter(|a| a[0] == "TEST.UNKNOWN").count(), 1);
    server.abort();
}

#[tokio::test]
async fn queued_agent_yields_to_parent_and_cancellation_frees_permits() {
    let (session, events, server) = fixture(Fault::Json).await;
    let agent = AgentSession::bind(&session, 0, "1").unwrap();
    let foreground = session
        .state
        .admission
        .clone()
        .acquire_owned()
        .await
        .unwrap();
    let initial = events.lock().unwrap().len();
    let run = agent.clone();
    let request = tokio::spawn(async move { run.read(&args(&["PING"]), 100).await });
    tokio::time::timeout(Duration::from_secs(2), async {
        while session.state.agent_admission.available_permits() == 4 {
            tokio::task::yield_now().await;
        }
    })
    .await
    .unwrap();
    assert_eq!(events.lock().unwrap().len(), initial);
    drop(foreground);
    assert_eq!(request.await.unwrap().unwrap()["data"], "PONG");
    let pending = agent
        .prepare(&args(&["SET", "key", "value"]))
        .await
        .unwrap();
    assert_eq!(session.state.agent_admission.available_permits(), 3);
    drop(pending);
    tokio::time::timeout(Duration::from_secs(2), async {
        while session.state.agent_admission.available_permits() != 4 {
            tokio::task::yield_now().await;
        }
    })
    .await
    .unwrap();
    assert!(events.lock().unwrap().iter().all(|a| a[0] != "SET"));
    server.abort();
}

// Opt-in: cargo test --lib native::redis::ai -- --include-ignored
// Only ever use a new loopback child, never a configured or shared Redis.
#[tokio::test]
#[ignore = "requires redis-server on PATH"]
async fn real_redis_isolated_db_conflict_ttl_and_samples() {
    use std::process::{Child, Command, Stdio};
    struct Cleanup(Child);
    impl Drop for Cleanup {
        fn drop(&mut self) {
            let _ = self.0.kill();
            let _ = self.0.wait();
        }
    }
    let dir = tempfile::tempdir().unwrap();
    let port = std::net::TcpListener::bind("127.0.0.1:0")
        .unwrap()
        .local_addr()
        .unwrap()
        .port();
    let secret = uuid::Uuid::new_v4().to_string();
    let mut server = Cleanup(
        Command::new("redis-server")
            .current_dir(dir.path())
            .args([
                "--bind",
                "127.0.0.1",
                "--port",
                &port.to_string(),
                "--save",
                "",
                "--appendonly",
                "no",
                "--requirepass",
                &secret,
                "--daemonize",
                "no",
            ])
            .stdout(Stdio::null())
            .spawn()
            .unwrap(),
    );
    let mut options = options(port);
    options.password = Some(secret);
    let mut conn = tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            assert!(server.0.try_wait().unwrap().is_none());
            if let Ok(conn) = connect(&options).await {
                break conn;
            }
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
    })
    .await
    .unwrap();
    let info: String = redis::cmd("INFO")
        .arg("server")
        .query_async(&mut conn)
        .await
        .unwrap();
    assert!(
        info.lines()
            .any(|s| s == format!("process_id:{}", server.0.id()))
    );
    let session = parent(options).await;
    let agent = AgentSession::bind(&session, 3, "1").unwrap();
    let set = redis_call(
        "agent",
        "redis_write",
        &json!({
            "targetId":"target-1", "argv":["SET", "sample", "a", "EX", "60"]
        }),
    );
    let prepared = agent.prepare(&set.argv).await.unwrap();
    assert_eq!(prepared.diff()["after"]["ttl"]["mode"], "EX");
    let written = prepared.execute().await.unwrap();
    assert_eq!(written["after"][0]["data"], "a");
    assert!(written["after"][0]["pttlMs"].as_i64().unwrap() > 0);
    assert_eq!(session.get_info().database, 0);
    assert_eq!(
        redis::cmd("DBSIZE")
            .query_async::<i64>(&mut conn)
            .await
            .unwrap(),
        0
    );
    redis::cmd("SELECT")
        .arg(3)
        .query_async::<()>(&mut conn)
        .await
        .unwrap();
    let prepared = agent
        .prepare(&args(&["RENAME", "sample", "dest"]))
        .await
        .unwrap();
    assert_eq!(prepared.diff()["before"][1]["type"], "none");
    redis::cmd("SET")
        .arg("dest")
        .arg("other")
        .query_async::<()>(&mut conn)
        .await
        .unwrap();
    assert_eq!(
        prepared.execute().await.unwrap_err().code(),
        Some("WRITE_CONFLICT")
    );
    assert_eq!(
        agent.read(&args(&["GET", "dest"]), 100).await.unwrap()["data"],
        "other"
    );
    let abandoned = agent.prepare(&args(&["DEL", "sample"])).await.unwrap();
    drop(abandoned);
    assert_eq!(
        agent.read(&args(&["GET", "sample"]), 100).await.unwrap()["data"],
        "a"
    );
    let persist = agent.prepare(&args(&["PERSIST", "sample"])).await.unwrap();
    assert_eq!(persist.execute().await.unwrap()["after"][0]["pttlMs"], -1);
    for (words, kind) in [
        (&["HSET", "h", "field", "value"][..], "hash"),
        (&["RPUSH", "l", "first"], "list"),
        (&["SADD", "s", "member"], "set"),
        (&["ZADD", "z", "1", "member"], "zset"),
        (&["XADD", "x", "*", "field", "value"], "stream"),
    ] {
        let result = agent
            .prepare(&args(words))
            .await
            .unwrap()
            .execute()
            .await
            .unwrap();
        assert_eq!(result["after"][0]["type"], kind, "{result}");
        assert_eq!(result["after"][0]["length"], 1);
    }
    redis::cmd("SET")
        .arg("long")
        .arg("a".repeat(4200))
        .query_async::<()>(&mut conn)
        .await
        .unwrap();
    let long = agent.read(&args(&["GET", "long"]), 100).await.unwrap();
    assert_eq!(
        long["data"],
        json!({"omitted":true,"bytes":4200,"reason":"truncated_value"})
    );
    let preview = agent.prepare(&args(&["PERSIST", "long"])).await.unwrap();
    assert_eq!(preview.diff()["truncated"], true);
    assert_eq!(preview.diff()["before"][0]["data"]["omitted"], true);
    assert_eq!(preview.execute().await.unwrap()["truncated"], true);
    let mget = agent
        .read(&args(&["MGET", "long", "sample"]), 100)
        .await
        .unwrap();
    assert_eq!(mget["data"][0]["omitted"], true);
    assert_eq!(mget["data"][1], "a");
    assert_eq!(mget["truncated"], true);
    let profile = r#"{"password":"sample-private","name":"sample-visible"}"#;
    redis::cmd("SET")
        .arg("profile")
        .arg(profile)
        .query_async::<()>(&mut conn)
        .await
        .unwrap();
    for name in ["GETRANGE", "SUBSTR"] {
        let argv = args(&[name, "profile", "13", "26"]);
        let result = agent.read(&argv, 100).await.unwrap();
        assert_eq!(result["scope"]["length"], profile.len());
        assert_eq!(result["truncated"], true);
        assert!(!result.to_string().contains("sample-private"));
    }
    let large = format!("sample-private{}", "a".repeat(4096));
    redis::cmd("HSET")
        .arg("h")
        .arg("note")
        .arg(large)
        .query_async::<()>(&mut conn)
        .await
        .unwrap();
    let hmget = agent
        .read(&args(&["HMGET", "h", "note", "field"]), 100)
        .await
        .unwrap();
    assert_eq!(hmget["truncated"], true);
    assert_eq!(hmget["data"][0]["field"], "note");
    assert_eq!(hmget["data"][0]["value"]["omitted"], true);
    assert_eq!(hmget["data"][1], json!({"field":"field","value":"value"}));
    assert!(!hmget.to_string().contains("sample-private"));
    assert_eq!(long["truncated"], true);
    redis::cmd("SET")
        .arg("binary")
        .arg(&[255u8, 0, 1][..])
        .query_async::<()>(&mut conn)
        .await
        .unwrap();
    let binary = agent.read(&args(&["GET", "binary"]), 100).await.unwrap();
    assert_eq!(binary["data"], json!({"binary":true,"bytes":3}));
    redis::cmd("RPUSH")
        .arg("l")
        .arg(vec!["row"; 60])
        .query_async::<()>(&mut conn)
        .await
        .unwrap();
    let list = agent
        .read(&args(&["LRANGE", "l", "0", "-1"]), 100)
        .await
        .unwrap();
    assert_eq!(list["data"].as_array().unwrap().len(), 50);
    assert_eq!(list["truncated"], true);
    let entries = agent
        .read(&args(&["XREAD", "STREAMS", "x", "0"]), 100)
        .await
        .unwrap();
    assert_eq!(entries["data"][0]["entries"][0]["fields"]["field"], "value");
    assert!(
        agent
            .read(&args(&["SCAN", "0", "COUNT", "2", "COUNT", "20000"]), 100)
            .await
            .is_err()
    );
    let scan = agent
        .read(&args(&["SCAN", "0", "COUNT", "100"]), 3)
        .await
        .unwrap();
    assert!(scan["data"].as_array().unwrap().len() <= 3);
    assert_eq!(scan["truncated"], true);
    let read = async |name: &str, mut input: Value| {
        input["targetId"] = json!("target-1");
        let call = redis_call("ask", name, &input);
        agent.read(&call.argv, 100).await.unwrap()
    };
    let info = read("redis_server_info", json!({"section":"server"})).await;
    assert!(info["data"].as_str().unwrap().contains("redis_version:"));
    let keys = read(
        "redis_scan_keys",
        json!({"pattern":"sam*","cursor":"0","count":100}),
    )
    .await;
    assert_eq!(keys["data"], json!(["sample"]));
    let key = read("redis_inspect_key", json!({"key":"sample"})).await;
    assert_eq!(key["type"], "string");
    assert_eq!(key["pttlMs"], -1);
    let memory = read("redis_memory_analysis", json!({})).await;
    assert!(memory["data"].as_str().unwrap().contains("used_memory:"));
    let usage = read("redis_memory_analysis", json!({"key":"sample"})).await;
    assert_eq!(usage["data"], key["memoryBytes"]);
    let slow = read("redis_slowlog", json!({"count":2})).await;
    assert_eq!(slow["scope"]["argumentsOmitted"], true);
    assert!(slow["data"].as_array().unwrap().len() <= 2);
    let value = read("redis_read", json!({"argv":["GET","sample"]})).await;
    assert_eq!(value["data"], "a");
    let analysis = read("redis_big_keys", json!({"limit":2})).await;
    assert_eq!(analysis["scope"]["typeCounts"]["stream"], 1);
    assert_eq!(analysis["scope"]["sampleOnly"], true);
    assert_eq!(analysis["truncated"], true);
    assert_eq!(analysis["data"].as_array().unwrap().len(), 2);
    assert!(
        analysis["data"][0]["memoryBytes"].as_u64().unwrap()
            >= analysis["data"][1]["memoryBytes"].as_u64().unwrap()
    );
    let filtered = read("redis_big_keys", json!({"pattern":"l*","limit":1})).await;
    assert_eq!(filtered["data"][0]["key"], "long");
    assert_eq!(session.get_info().generation, "1");
}

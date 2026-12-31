use super::*;
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
    time::timeout,
};

fn provider(protocol: &str) -> AiResolvedProvider {
    AiResolvedProvider {
        provider: AiProvider {
            protocol: protocol.into(),
            base_url: "https://example.invalid".into(),
            auth: "none".into(),
            proxy: AiProxy {
                kind: "direct".into(),
                ..Default::default()
            },
            timeout_ms: 3000,
            ..Default::default()
        },
        secret: AiSecret::default(),
    }
}

fn model() -> AiModel {
    AiModel {
        id: "example".into(),
        max_tokens: 4096,
        ..Default::default()
    }
}

#[test]
fn endpoint_rejects_unsafe_addresses_and_credential_syntax_before_persistence() {
    let mut p = provider("openai").provider;
    for bad in [
        "http://local.test",
        "http://localhost.evil",
        "http://192.168.1.1",
        "http://[::2]",
        "http://127.0.0.1@elsewhere",
        "https://user:pass@example.com",
        "https://@example.com",
        "https://example.com?api_key=foo",
        "https://example.com/#key",
        "https://example.com/a/../b",
        "https://example.com/sk-demo",
        "https://example.com/%73k-demo",
        "https://example.com/token/value",
        "https://example.com/api-key/123",
        "https://example.com/\npath",
        "file:///tmp/x",
        "https:user:pass@example.com/path://host",
        "https://evil.invalid\\@localhost",
    ] {
        p.base_url = bad.into();
        assert!(validate_provider(&p).is_err(), "{bad}");
    }
    for ok in [
        "http://127.0.0.42:9000",
        "http://[::1]",
        "http://localhost",
        "https://example.com",
    ] {
        p.base_url = ok.into();
        validate_provider(&p).unwrap();
        assert_eq!(
            http::endpoint(&p, false).unwrap().path(),
            "/v1/chat/completions"
        );
    }
}

#[test]
fn full_and_base_paths_never_replace_the_authority() {
    for (protocol, suffix) in [
        ("openai", "chat/completions"),
        ("responses", "responses"),
        ("anthropic", "messages"),
    ] {
        let mut p = provider(protocol).provider;
        p.base_url = "https://example.invalid/gateway/v2/".into();
        let full = format!("{}{suffix}", p.base_url);
        assert_eq!(http::endpoint(&p, false).unwrap().as_str(), full);
        p.full_url = true;
        p.base_url = full;
        assert_eq!(
            http::endpoint(&p, true).unwrap().as_str(),
            "https://example.invalid/gateway/v2/models"
        );
        p.base_url = "https://example.invalid//other.invalid/custom/".into();
        assert_eq!(http::endpoint(&p, false).unwrap().as_str(), p.base_url);
        assert!(http::endpoint(&p, true).is_err());
    }
}

#[test]
fn rejects_ambiguous_headers_and_invalid_proxies() {
    let mut p = provider("openai").provider;
    for name in [
        "HOST",
        "authorization",
        "Proxy-Authorization",
        "Content-Length",
        "Transfer-Encoding",
        "X-Api-Key",
        "Cookie",
        "X\r\nInjected",
        "x_forwarded_host",
    ] {
        p.headers = vec![name.into()];
        assert!(validate_provider(&p).is_err());
    }
    p.headers = vec!["X-Test".into(), "x-test".into()];
    assert!(validate_provider(&p).is_err());
    p.headers.clear();
    for kind in ["socks5", "http"] {
        p.proxy = AiProxy {
            kind: kind.into(),
            host: "::1".into(),
            port: 1080,
            ..Default::default()
        };
        validate_provider(&p).unwrap();
        p.proxy.host = "user:password@elsewhere".into();
        assert!(validate_provider(&p).is_err());
    }
}

#[test]
fn projects_only_user_content_and_inline_images() {
    let mut model = model();
    model.reasoning_effort = Some("medium".into());
    let mut msg = AiMessage {
        role: "user".into(),
        content: "Hello".into(),
        reasoning: Some("hidden".into()),
        context: Some(vec![AiContext {
            title: "key".into(),
            content: "context-value".into(),
            ..Default::default()
        }]),
        attachments: Some(vec![
            AiAttachment {
                kind: "text".into(),
                name: "file".into(),
                data: "attachment-value".into(),
                ..Default::default()
            },
            AiAttachment {
                kind: "image".into(),
                mime_type: "image/png".into(),
                data: "YQ==".into(),
                ..Default::default()
            },
        ]),
        ..Default::default()
    };
    let tools = [json!({"name":"read","description":"read","parameters":{"type":"object"}})];
    for protocol in ["openai", "responses", "anthropic"] {
        let provider = provider(protocol);
        let body = request::body(
            &provider.provider,
            &model,
            "system",
            std::slice::from_ref(&msg),
            &[],
            &tools,
        )
        .unwrap();
        let s = body.to_string();
        assert!(
            s.contains("context-value") && s.contains("attachment-value") && !s.contains("hidden")
        );
        match protocol {
            "openai" => {
                assert_eq!(
                    body["messages"][1]["content"][1]["image_url"]["url"],
                    "data:image/png;base64,YQ=="
                );
                assert_eq!(body["tools"][0]["function"], tools[0]);
                assert_eq!(body["reasoning_effort"], "medium");
            }
            "responses" => {
                assert_eq!(
                    body["input"][0]["content"][1]["image_url"],
                    "data:image/png;base64,YQ=="
                );
                assert_eq!(body["reasoning"]["summary"], "auto");
                assert_eq!(body["store"], false);
            }
            _ => {
                assert_eq!(body["messages"][0]["content"][1]["source"]["data"], "YQ==");
                assert_eq!(body["tools"][0]["input_schema"]["type"], "object");
                assert_eq!(body["thinking"]["display"], "summarized");
            }
        }
    }
    let p = provider("openai").provider;
    msg.attachments.as_mut().unwrap()[1].data = "https://not-inline.invalid".into();
    assert!(request::body(&p, &model, "", &[msg], &[], &[]).is_err());
}

fn fragmented(protocol: &str, events: &[Value]) -> Reply {
    let mut stream = stream::Stream::default();
    let mut data = String::from("\u{feff}: ping\r\n\r\n");
    for v in events {
        data.push_str(&format!("data: {v}\r\n\r\n"));
    }
    if protocol == "openai" {
        data.push_str("data:[DONE]\n\n");
    }
    let mut text = String::new();
    let mut summary = String::new();
    for b in data.bytes() {
        if let Some(reply) = stream
            .push(protocol, &[b], &mut |delta| match delta {
                Delta::Text(part) => text.push_str(&part),
                Delta::Summary(part) => summary.push_str(&part),
            })
            .unwrap()
        {
            assert_eq!(reply.text, text);
            assert_eq!(reply.summary, summary);
            return reply;
        }
    }
    panic!("missing terminal");
}

fn follow_up(protocol: &str, reply: Reply) -> Value {
    let results = reply
        .calls
        .iter()
        .map(|call| ToolResult {
            is_error: !call.arguments.is_object(),
            content: "result".into(),
        })
        .collect();
    let turn = Turn { reply, results };
    request::body(
        &provider(protocol).provider,
        &model(),
        "",
        &[],
        &[turn],
        &[],
    )
    .unwrap()
}

#[test]
fn fragmented_chat_interleaves_calls_and_final_usage_without_raw_reasoning() {
    let reply = fragmented(
        "openai",
        &[
            json!({"choices":[{"delta":{"content":"中文","reasoning_content":"private","reasoning_summary":"summary"}}]}),
            json!({"choices":[{"delta":{"tool_calls":[
            {"index":0,"id":"a","function":{"name":"re","arguments":"{\"key\":"}},
            {"index":1,"id":"b","function":{"name":"list","arguments":"{"}}]}}]}),
            json!({"choices":[{"delta":{"tool_calls":[
            {"index":1,"function":{"arguments":"}"}},
            {"index":0,"function":{"name":"ad","arguments":"1}"}}]},"finish_reason":"tool_calls"}]}),
            json!({"choices":[],"usage":{"prompt_tokens":10,"completion_tokens":8,"prompt_tokens_details":{"cached_tokens":6},"completion_tokens_details":{"reasoning_tokens":3}}}),
        ],
    );
    assert_eq!(reply.summary, "summary");
    assert_eq!(reply.calls[0].name, "read");
    assert_eq!(reply.calls[0].arguments["key"], 1);
    assert_eq!(reply.usage.as_ref().unwrap().cached_tokens, 6);
    assert_eq!(reply.usage.as_ref().unwrap().reasoning_tokens, 3);
    let body = follow_up("openai", reply);
    assert_eq!(body["messages"][1]["tool_call_id"], "a");
    assert_eq!(body["messages"][2]["tool_call_id"], "b");
}

#[test]
fn completed_blocks_keep_summary_order_without_repeating_streamed_prefixes() {
    let message = |text: &str| json!({"type":"message", "role":"assistant", "content":[{"type":"output_text", "text":text}]});
    let summary =
        |text: &str| json!({"type":"reasoning", "summary":[{"type":"summary_text", "text":text}]});
    let responses = json!({"status":"completed", "output":[
        message("正文"), summary("说明"), message("后续"), summary("摘要"), message("结论")
    ]});
    let anthropic = json!({"stop_reason":"end_turn", "content":[
        {"type":"text", "text":"正文"}, {"type":"thinking", "thinking":"说明"},
        {"type":"text", "text":"后续"}, {"type":"thinking", "thinking":"摘要"},
        {"type":"text", "text":"结论"}
    ]});
    for (protocol, body) in [("responses", responses), ("anthropic", anthropic)] {
        let reply = response::parse(protocol, &body).unwrap();
        let mut pieces = Vec::new();
        let collect = |part| match part {
            Delta::Text(s) => format!("text {s}"),
            Delta::Summary(s) => format!("summary {s}"),
        };
        reply
            .emit_remaining("", "", &mut |part| pieces.push(collect(part)))
            .unwrap();
        assert_eq!(
            pieces,
            [
                "text 正文",
                "summary 说明",
                "text 后续",
                "summary 摘要",
                "text 结论"
            ]
        );
        pieces.clear();
        reply
            .emit_remaining("正文后", "说明", &mut |part| {
                pieces.push(collect(part))
            })
            .unwrap();
        assert_eq!(pieces, ["text 续", "summary 摘要", "text 结论"]);
    }
}

#[test]
fn responses_uses_completed_arguments_and_replays_encrypted_item_only_in_history() {
    let reply = fragmented(
        "responses",
        &[
            json!({"type":"response.reasoning_summary_text.delta","delta":"摘要"}),
            json!({"type":"response.output_item.done","output_index":0,"item":{"type":"reasoning","encrypted_content":"opaque","summary":[{"type":"summary_text","text":"摘要"}]}}),
            json!({"type":"response.function_call_arguments.delta","delta":"{"}),
            json!({"type":"response.output_item.done","output_index":1,"item":{"type":"function_call","call_id":"c","name":"read","arguments":"{}"}}),
            json!({"type":"response.completed","response":{"status":"completed","usage":{"input_tokens":7,"output_tokens":3,"input_tokens_details":{"cached_tokens":2}}}}),
        ],
    );
    assert_eq!(reply.summary, "摘要");
    assert_eq!(reply.calls[0].arguments, json!({}));
    assert_eq!(reply.usage.as_ref().unwrap().cached_tokens, 2);
    let body = follow_up("responses", reply);
    assert_eq!(body["input"][0]["encrypted_content"], "opaque");
    assert_eq!(body["input"][2]["call_id"], "c");
    assert_eq!(body["input"][2]["output"], "result");
}

#[test]
fn anthropic_keeps_signatures_private_and_merges_cumulative_usage() {
    let reply = fragmented(
        "anthropic",
        &[
            json!({"type":"message_start","message":{"usage":{"input_tokens":7,"cache_creation_input_tokens":11,"cache_read_input_tokens":4,"output_tokens":1}}}),
            json!({"type":"content_block_start","index":0,"content_block":{"type":"thinking","thinking":""}}),
            json!({"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":"summary"}}),
            json!({"type":"content_block_delta","index":0,"delta":{"type":"signature_delta","signature":"signature"}}),
            json!({"type":"content_block_stop","index":0}),
            json!({"type":"content_block_start","index":1,"content_block":{"type":"tool_use","id":"c","name":"read","input":{}}}),
            json!({"type":"content_block_delta","index":1,"delta":{"type":"input_json_delta","partial_json":"{\"key\":"}}),
            json!({"type":"content_block_delta","index":1,"delta":{"type":"input_json_delta","partial_json":"42}"}}),
            json!({"type":"content_block_stop","index":1}),
            json!({"type":"message_delta","delta":{"stop_reason":"tool_use"},"usage":{"output_tokens":9}}),
            json!({"type":"message_stop"}),
        ],
    );
    assert_eq!(reply.summary, "summary");
    assert_eq!(reply.calls[0].arguments["key"], 42);
    let usage = reply.usage.as_ref().unwrap();
    assert_eq!(
        (
            usage.input_tokens,
            usage.cached_tokens,
            usage.cache_write_tokens,
            usage.output_tokens
        ),
        (22, 4, 11, 9)
    );
    let body = follow_up("anthropic", reply);
    assert_eq!(body["messages"][0]["content"][0]["signature"], "signature");
    assert_eq!(body["messages"][1]["content"][0]["tool_use_id"], "c");
    let reply = response::parse(
        "anthropic",
        &json!({"stop_reason":"tool_use","content":[
            {"type":"tool_use","id":"bad","name":"read","input":[]},
            {"type":"tool_use","id":"good","name":"read","input":{}}
        ]}),
    )
    .unwrap();
    let body = follow_up("anthropic", reply);
    assert_eq!(body["messages"][1]["content"][0]["is_error"], true);
    assert_eq!(body["messages"][1]["content"][1]["is_error"], false);
}

async fn listener() -> TcpListener {
    TcpListener::bind("127.0.0.1:0").await.unwrap()
}

async fn receive(server: &TcpListener) -> (TcpStream, String) {
    let (mut client, _) = timeout(Duration::from_secs(4), server.accept())
        .await
        .unwrap()
        .unwrap();
    let mut buf = Vec::new();
    loop {
        assert!(client.read_buf(&mut buf).await.unwrap() > 0);
        if let Some(i) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
            let head = String::from_utf8_lossy(&buf[..i]).to_ascii_lowercase();
            let n = head
                .lines()
                .find_map(|s| s.strip_prefix("content-length: "))
                .map(|s| s.parse::<usize>().unwrap())
                .unwrap_or_default();
            if buf.len() >= i + 4 + n {
                break;
            }
        }
    }
    (client, String::from_utf8(buf).unwrap())
}

fn local(server: &TcpListener, protocol: &str) -> AiResolvedProvider {
    let mut p = provider(protocol);
    p.provider.base_url = format!("http://{}", server.local_addr().unwrap());
    p
}

async fn respond(server: &TcpListener, mime: &str, body: &str) -> String {
    let (mut client, request) = receive(server).await;
    let http = format!(
        "HTTP/1.1 200 OK\r\nContent-Type: {mime}\r\nContent-Length: {}\r\n\r\n{body}",
        body.len()
    );
    client.write_all(http.as_bytes()).await.unwrap();
    request
}

#[tokio::test]
async fn models_use_custom_headers_and_bypass_proxy_for_localhost() {
    let server = listener().await;
    let mut p = local(&server, "anthropic");
    p.provider.base_url = p.provider.base_url.replace("127.0.0.1", "localhost");
    p.provider.auth = "x-api-key".into();
    p.secret.api_key = Some("synthetic-key".into());
    p.provider.headers = vec!["X-Tenant".into()];
    p.secret.headers = Some([("X-Tenant".into(), "demo".into())].into());
    p.provider.proxy = AiProxy {
        kind: "socks5".into(),
        host: "127.0.0.1".into(),
        port: 1,
        ..Default::default()
    };
    let cancel = CancellationToken::new();
    let (result, request) = tokio::join!(
        list_models(&p, &cancel),
        respond(
            &server,
            "application/json",
            r#"{"data":[{"id":"b"},{"id":"a"},{"id":"a"}]}"#
        )
    );
    assert_eq!(json!(result.unwrap()), json!([{"id":"a"}, {"id":"b"}]));
    assert!(request.starts_with("GET /v1/models HTTP/1.1"));
    assert!(request.contains("anthropic-version: 2023-06-01"));
    assert!(request.contains("x-api-key: synthetic-key"));
    assert!(request.contains("x-tenant: demo"));
    assert!(!request.contains("authorization:"));
}

#[tokio::test]
async fn models_use_the_configured_prefix_and_bearer_without_a_chat_request() {
    let server = listener().await;
    let cancel = CancellationToken::new();
    for (path, full, expected, body) in [
        (
            "/gateway/v1/",
            false,
            "/gateway/v1/models",
            r#"{"data":[{"id":"alpha","name":"Display name"},"beta"]}"#,
        ),
        (
            "/chat/completions",
            true,
            "/models",
            r#"{"models":[{"model":"beta","name":"Display name"},{"name":"alpha"}]}"#,
        ),
        ("/v1", false, "/v1/models", r#"["beta","alpha","beta"]"#),
    ] {
        let mut p = local(&server, "openai");
        p.provider.base_url.push_str(path);
        p.provider.full_url = full;
        p.provider.auth = "bearer".into();
        p.secret.api_key = Some("synthetic-key".into());
        let (result, request) = tokio::join!(
            list_models(&p, &cancel),
            respond(&server, "application/json", body)
        );
        assert_eq!(
            json!(result.unwrap()),
            json!([{"id":"alpha"}, {"id":"beta"}])
        );
        assert!(request.starts_with(&format!("GET {expected} HTTP/1.1\r\n")));
        assert!(request.contains("authorization: Bearer synthetic-key\r\n"));
        assert!(request.ends_with("\r\n\r\n"));
    }
}

#[test]
fn models_normalize_gateway_prices_limits_and_modalities() {
    let catalog = json!({"data":[{
        "id":"vendor/chat", "name":"not forwarded", "description":"not forwarded",
        "pricing":{"prompt":"0.0000002", "completion":0.0000012,
            "input_cache_read":"0", "input_cache_write":"2.5e-7"},
        "context_length":128000,"top_provider":{"max_completion_tokens":16384},
        "architecture":{"input_modalities":["text","image"],"output_modalities":["text","image"]},
        "supported_parameters":["tools","reasoning_effort"]
    }]});
    assert_eq!(
        json!(models::discover(&catalog).unwrap()),
        json!([{
            "id":"vendor/chat", "inputPrice":0.2, "outputPrice":1.2, "cachedPrice":0.0, "cacheWritePrice":0.25,
            "contextWindow":128000,"maxTokens":16384,"vision":"yes","imageOutput":true,
            "embedding":false,"tools":"yes","reasoning":"yes"
        }])
    );
}

#[test]
fn models_normalize_native_capabilities_and_ignore_invalid_optional_fields() {
    let catalog = json!({"models":[
        {"id":"a","context_window":1048576,"max_output_tokens":393216,"input_modalities":["text"],
         "output_modalities":["text"],"effort":{"supported_levels":["low","high","max","unknown","high"]}},
        {"id":"b","max_input_tokens":200000,"max_tokens":32000,"capabilities":{
          "image_input":{"supported":true},"thinking":{"supported":true},"effort":{"high":{"supported":true},"low":{"supported":false}}}},
        {"id":"c","pricing":{"prompt":"-1","completion":"NaN","input_cache_read":-2,"input_cache_write":"1e308"},
          "context_length":0, "max_output_tokens":4294967296u64, "supported_parameters":[],"input_modalities":[1]},
        {"name":"d","inputTokenLimit":8192,"outputTokenLimit":512,"supportedGenerationMethods":["embedContent"]},
        {"id":"e","pricing":{"currency":"CNY","prompt":"0.1"}},
        {"id":"f","pricing":{"unit":"million_tokens","prompt":"0.1"}}
    ]});
    assert_eq!(
        json!(models::discover(&catalog).unwrap()),
        json!([
            {"id":"a","contextWindow":1048576,"maxTokens":393216,"vision":"no","imageOutput":false,"embedding":false,"reasoning":"yes","supportedEfforts":["low","high","max"]},
            {"id":"b","contextWindow":200000,"maxTokens":32000,"vision":"yes","reasoning":"yes","supportedEfforts":["high"]},
            {"id":"c"},
            {"id":"d","contextWindow":8192,"maxTokens":512,"embedding":true},
            {"id":"e"},{"id":"f"}
        ])
    );
}

#[test]
fn models_distinguish_empty_lists_from_invalid_responses() {
    assert!(models::discover(&json!({"data": []})).unwrap().is_empty());
    for invalid in [
        json!({}),
        json!({"models": [{"id": 1, "name": "display"}]}),
        json!({"data": [{"id": "ok"}, {}]}),
        json!([" "]),
        json!(["bad\nid"]),
        json!(["x".repeat(513)]),
    ] {
        assert!(models::discover(&invalid).is_err());
    }
}

#[tokio::test]
async fn json_and_sse_emit_deltas_once_and_preserve_unknown_usage() {
    for (protocol, body) in [
        (
            "openai",
            json!({"choices":[{"message":{"content":"hello","reasoning_content":"private"},"finish_reason":"stop"}]}),
        ),
        (
            "responses",
            json!({"status":"completed","output":[{"type":"message","role":"assistant","content":[{"type":"output_text","text":"hello"}]}]}),
        ),
        (
            "anthropic",
            json!({"stop_reason":"end_turn","content":[{"type":"thinking","thinking":"private"},{"type":"text","text":"hello"}]}),
        ),
    ] {
        let server = listener().await;
        let p = local(&server, protocol);
        let mut text = String::new();
        let mut delta = |delta| match delta {
            Delta::Text(s) => text.push_str(&s),
            Delta::Summary(_) => panic!("unexpected private reasoning"),
        };
        let m = model();
        let cancel = CancellationToken::new();
        let json = body.to_string();
        let (reply, request) = tokio::join!(
            complete(&p, &m, "", &[], &[], &[], &cancel, &mut delta),
            respond(&server, "application/json", &json)
        );
        assert!(reply.unwrap().usage.is_none());
        assert_eq!(text, "hello");
        assert!(!request.contains("authorization:") && !request.contains("x-api-key:"));
    }
    let server = listener().await;
    let mut p = local(&server, "responses");
    p.provider.stream = true;
    let m = model();
    let cancel = CancellationToken::new();
    let mut text = String::new();
    let data = concat!(
        "data: {\"type\":\"response.output_text.delta\",\ndata: \"delta\":\"hi\"}\n\n",
        "data: {\"type\":\"response.completed\",\"response\":{\"status\":\"completed\",\"output\":[",
        "{\"type\":\"message\",\"role\":\"assistant\",\"content\":[{\"type\":\"output_text\",\"text\":\"hi\"}]}]}}\n\n"
    );
    let (reply, _) = tokio::join!(
        complete(&p, &m, "", &[], &[], &[], &cancel, |delta| {
            if let Delta::Text(s) = delta {
                text.push_str(&s)
            }
        }),
        respond(&server, "text/event-stream; charset=utf-8", data)
    );
    assert_eq!(reply.unwrap().text, "hi");
    assert_eq!(text, "hi");
}

#[tokio::test]
async fn redirect_http_failure_and_interrupted_post_never_retry_or_echo_secrets() {
    for status in [307, 429, 503, 0] {
        let server = listener().await;
        let sink = listener().await;
        let mut p = local(&server, "openai");
        p.provider.auth = "bearer".into();
        p.secret.api_key = Some("synthetic-key".into());
        let m = model();
        let cancel = CancellationToken::new();
        let (result, ()) = tokio::join!(test_provider(&p, &m, &cancel), async {
            let (mut socket, request) = receive(&server).await;
            assert!(request.starts_with("POST /v1/chat/completions "));
            assert!(request.contains("authorization: Bearer synthetic-key"));
            assert!(request.contains("Reply with OK."));
            if status != 0 {
                let msg = format!(
                    "HTTP/1.1 {status} synthetic-key\r\nLocation: http://{}/stolen\r\nConnection: close\r\n\r\nsynthetic-key",
                    sink.local_addr().unwrap()
                );
                socket.write_all(msg.as_bytes()).await.unwrap();
            }
        });
        let err = result.unwrap_err();
        assert!(!err.message().contains("synthetic-key"));
        if status != 0 {
            assert_eq!(err.code(), Some("AI_HTTP"));
        }
        assert!(
            timeout(Duration::from_millis(30), async {
                tokio::select! { _ = server.accept() => (), _ = sink.accept() => () }
            })
            .await
            .is_err()
        );
    }
}

#[tokio::test]
async fn cancel_before_connect_and_during_body_and_enforce_total_timeout() {
    let server = listener().await;
    let mut p = local(&server, "openai");
    p.provider.stream = true;
    p.provider.timeout_ms = 1000;
    let cancel = CancellationToken::new();
    cancel.cancel();
    assert_eq!(
        test_provider(&p, &model(), &cancel)
            .await
            .unwrap_err()
            .code(),
        Some("AI_CANCELLED")
    );
    assert!(
        timeout(Duration::from_millis(30), server.accept())
            .await
            .is_err()
    );
    for stop in [true, false] {
        let cancel = CancellationToken::new();
        let m = model();
        let (result, _socket) = tokio::join!(test_provider(&p, &m, &cancel), async {
            let (mut socket, _) = receive(&server).await;
            socket
                .write_all(
                    b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\n\r\n: pending\n\n",
                )
                .await
                .unwrap();
            if stop {
                cancel.cancel();
            }
            socket
        });
        assert_eq!(
            result.unwrap_err().code(),
            Some(if stop { "AI_CANCELLED" } else { "AI_TIMEOUT" })
        );
    }
}

#[tokio::test]
async fn truncated_and_failed_streams_never_return_partial_tool_calls() {
    let server = listener().await;
    let mut p = local(&server, "openai");
    p.provider.stream = true;
    let m = model();
    let cancel = CancellationToken::new();
    let call = json!({"choices":[{"delta":{"tool_calls":[{"index":0,"id":"c","function":{"name":"read","arguments":"{}"}}]},"finish_reason":"tool_calls"}]});
    for tail in [
        "",
        "data: {\"error\":{\"message\":\"synthetic-key\"}}\n\n",
        "data: malformed\n\n",
    ] {
        let data = format!("data: {call}\n\n{tail}");
        let (result, _) = tokio::join!(
            test_provider(&p, &m, &cancel),
            respond(&server, "text/event-stream", &data)
        );
        assert!(!result.unwrap_err().message().contains("synthetic-key"));
    }
}

#[tokio::test]
async fn authenticated_proxies_only_receive_tunnel_credentials() {
    for kind in ["http", "socks5"] {
        let server = listener().await;
        let mut p = provider("openai");
        p.provider.auth = "bearer".into();
        p.secret.api_key = Some("synthetic-key".into());
        p.secret.proxy_password = Some("pass".into());
        p.provider.proxy = AiProxy {
            kind: kind.into(),
            host: "127.0.0.1".into(),
            port: server.local_addr().unwrap().port(),
            username: "user".into(),
            has_password: true,
        };
        let m = model();
        let cancel = CancellationToken::new();
        let proxy = async {
            if kind == "http" {
                let (_, request) = receive(&server).await;
                assert!(request.starts_with("CONNECT example.invalid:443 "));
                assert!(
                    request
                        .to_lowercase()
                        .contains("proxy-authorization: basic dxnlcjpwyxnz")
                );
                assert!(!request.contains("synthetic-key"));
            } else {
                let (mut socket, _) = server.accept().await.unwrap();
                assert_eq!(socket.read_u8().await.unwrap(), 5);
                let mut methods = vec![0; socket.read_u8().await.unwrap() as usize];
                socket.read_exact(&mut methods).await.unwrap();
                assert!(methods.contains(&2));
                socket.write_all(&[5, 2]).await.unwrap();
                let mut auth = [0u8; 11];
                socket.read_exact(&mut auth).await.unwrap();
                assert_eq!(&auth, b"\x01\x04user\x04pass");
                socket.write_all(&[1, 0]).await.unwrap();
                let mut target = [0; 22];
                socket.read_exact(&mut target).await.unwrap();
                assert_eq!(&target, b"\x05\x01\x00\x03\x0fexample.invalid\x01\xbb");
            }
        };
        // The synthetic proxy closes before a tunnel exists. No external
        // connection or lookup is made, including for the SOCKS destination.
        let (result, seen) = tokio::join!(
            test_provider(&p, &m, &cancel),
            timeout(Duration::from_secs(4), proxy)
        );
        seen.unwrap();
        assert_eq!(result.unwrap_err().code(), Some("AI_NETWORK"));
    }
}

#[test]
fn completed_invalid_arguments_keep_their_call_id_but_ambiguous_or_incomplete_calls_fail() {
    let f = json!({"type":"function_call","call_id":"a","name":"read","arguments":"{}"});
    let reply = response::parse("responses", &json!({"status":"completed","output":[{"type":"function_call","call_id":"a","name":"read","arguments":"{"}]})).unwrap();
    assert!(!reply.calls[0].arguments.is_object());
    assert_eq!(follow_up("responses", reply)["input"][1]["call_id"], "a");
    for result in [
        json!({"status":"completed","output":[f,f]}),
        json!({"status":"incomplete","output":[f]}),
    ] {
        assert!(response::parse("responses", &result).is_err());
    }
    let block = json!({"type":"tool_use","id":"a","name":"read","input":{}});
    assert!(
        response::parse(
            "anthropic",
            &json!({"stop_reason":"max_tokens","content":[block]})
        )
        .is_err()
    );
}

#[test]
fn known_secrets_cannot_be_saved_as_unmarked_url_segments() {
    let mut p = provider("responses");
    p.secret.api_key = Some("xyz1234".into());
    p.secret.proxy_password = Some("opaque-example-1".into());
    p.secret.headers = Some([("x-tenant".into(), "opaque-example-2".into())].into());
    for path in ["xyz1234", "x-opaque-example-1", "opaque-example-2"] {
        p.provider.base_url = format!("https://example.invalid/{path}/v1");
        assert!(validate_credentials(&p.provider, &p.secret).is_err());
    }
}

#[test]
fn embedded_short_credentials_are_rejected_before_storage_even_when_encoded() {
    let mut p = provider("openai");
    p.secret.api_key = Some("qaX731".into());
    p.secret.proxy_password = Some("px2".into());
    p.secret.headers = Some([("X-Project".into(), "ab".into())].into());
    for address in [
        "http://127.0.0.1:8123/tenant-qaX731/v1",
        "https://example.invalid/qaX731-suffix/v1",
        "https://example.invalid/xqaX731y/v1",
        "https://example.invalid/tenant-%71aX731/v1",
        "https://example.invalid/tenant-%2571aX731/v1",
        "https://example.invalid/prefixpx2suffix",
        "https://example.invalid/xaby",
        "https://edge-qaX731.example.invalid/v1",
    ] {
        p.provider.base_url = address.into();
        assert!(
            validate_credentials(&p.provider, &p.secret).is_err(),
            "{address}"
        );
    }
}

#[test]
fn ordinary_short_proxy_passwords_do_not_match_standard_version_or_loopback_port() {
    let mut p = provider("openai");
    for address in [
        "https://api.example.invalid/v1",
        "http://127.0.0.1:8123/v1/",
    ] {
        p.provider.base_url = address.into();
        for password in ["a", "v", "1", "v1", "123"] {
            p.secret.proxy_password = Some(password.into());
            validate_credentials(&p.provider, &p.secret).unwrap();
        }
    }
}

#[tokio::test]
async fn leaked_short_key_stops_both_probe_and_discovery_before_connecting() {
    let server = listener().await;
    let mut p = local(&server, "openai");
    p.provider.auth = "bearer".into();
    p.secret.api_key = Some("qaX731".into());
    let base = p.provider.base_url.clone();
    let cancel = CancellationToken::new();
    for path in ["/tenant-qaX731/v1", "/tenant-%71aX731/v1"] {
        p.provider.base_url = format!("{base}{path}");
        let probe = test_provider(&p, &model(), &cancel).await.unwrap_err();
        let discovery = list_models(&p, &cancel).await.unwrap_err();
        for error in [probe, discovery] {
            assert_eq!(error.code(), Some("AI_INVALID_PROVIDER"));
            assert!(!error.message().contains("qaX731"));
        }
    }
    assert!(
        timeout(Duration::from_millis(30), server.accept())
            .await
            .is_err()
    );
}

#[tokio::test]
async fn https_probe_initializes_tls_and_rejects_untrusted_loopback_certificate() {
    let server = listener().await;
    let mut p = local(&server, "openai");
    p.provider.base_url = p.provider.base_url.replacen("http:", "https:", 1);
    let cancel = CancellationToken::new();
    let m = model();
    let peer = async {
        // Build the server only after the client connects. Running this test
        // alone exercises cold startup without Redis or a server installing TLS.
        let (socket, _) = server.accept().await.unwrap();
        let provider = rustls::crypto::CryptoProvider::get_default()
            .unwrap()
            .clone();
        let cert = rcgen::generate_simple_self_signed(vec!["127.0.0.1".into()]).unwrap();
        let key = rustls::pki_types::PrivatePkcs8KeyDer::from(cert.signing_key.serialize_der());
        let config = rustls::ServerConfig::builder_with_provider(provider)
            .with_safe_default_protocol_versions()
            .unwrap()
            .with_no_client_auth()
            .with_single_cert(vec![cert.cert.der().clone()], key.into())
            .unwrap();
        let acceptor = tokio_rustls::TlsAcceptor::from(std::sync::Arc::new(config));
        let failure = acceptor.accept(socket).await.unwrap_err();
        assert!(
            matches!(
                failure
                    .get_ref()
                    .and_then(|cause| cause.downcast_ref::<rustls::Error>()),
                Some(rustls::Error::AlertReceived(_))
            ),
            "expected client rejection, got {failure:?}"
        );
    };
    let (result, peer) = tokio::join!(
        test_provider(&p, &m, &cancel),
        timeout(Duration::from_secs(5), peer)
    );
    peer.unwrap();
    assert_eq!(result.unwrap_err().code(), Some("AI_NETWORK"));
}

use super::{AiPreview, Decision::*, Redactor, UNTRUSTED_NOTICE, classify};
use serde_json::{Value, json};

#[test]
fn tools_require_an_exact_chat_mode() {
    for mode in ["ASK", "Agent", "agent ", "", "chat", "system"] {
        for cmd in ["GET k", "SET k v", "FERRIX.META k", "module.extra"] {
            assert_eq!(
                classify(mode, &cmd.split_whitespace().collect::<Vec<_>>()),
                Deny
            );
        }
    }
    assert!(UNTRUSTED_NOTICE.contains("untrusted"));
}

#[test]
fn refuses_admin_code_execution_and_state_changes_even_if_renamed_in_case() {
    for cmd in [
        "FlUshAll AsYnC",
        "FLUSHDB sync",
        "SHUTDOWN NOSAVE",
        "cOnFiG sEt dir x",
        "CONFIG GET requirepass",
        "ACL SeTuSeR admin on",
        "acl list",
        "module load x",
        "DEBUG sleep 2",
        "RePlicaOf host 6379",
        "slaveof no one",
        "cluster reset",
        "sentinel failover x",
        "PSYNC ? -1",
        "bgsave",
        "KEYS *",
        "AUTH user p",
        "HELLO 3 AUTH user p",
        "CLIENT REPLY OFF",
        "MONITOR",
        "multi",
        "WATCH k",
        "Unwatch",
        "exec",
        "discard",
        "select 10",
        "MOVE k 2",
        "copy k dst dB 1 REPLACE",
        "swapdb 1 2",
        "migrate host 1 k 0 1 AUTH p",
        "eVal return 0",
        "eval_ro x 0",
        "eVaLsHa x 0",
        "evalsha_ro x 0",
        "script load x",
        "FuNcTiOn load x",
        "fcall x 0",
        "fcall_ro x 0",
        "rg.pyexecute source",
        "RG.FUNCTION LOAD x",
        "subscribe pub",
        "BLPOP x 0",
        "xread BLOCK 0 STREAMS k $",
        "xreadgroup group g c BLOCK 0 STREAMS k >",
        "memory purge",
        "SLOWLOG RESET",
        "LATENCY RESET",
        "xinfo SETID k 1",
        "object HELP foo",
        "command getkeys FLUSHALL",
        "FERRIX.RESET k",
        "RESTORE key 0 payload",
    ] {
        let argv = cmd.split_whitespace().collect::<Vec<_>>();
        assert_eq!(classify("agent", &argv), Deny, "{cmd}");
        assert_eq!(classify("ask", &argv), Deny, "{cmd}");
    }
}

#[test]
fn binary_and_invalid_tokens_never_get_unknown_approval() {
    assert_eq!(classify::<String>("agent", &[]), Deny);
    for verb in [
        "",
        " GET",
        "GET ",
        "GЕT",
        "GET k",
        "GET;FLUSHALL",
        "ACL|SETUSER",
        "GET\0",
        "*1\r\n",
    ] {
        assert_eq!(classify("agent", &[verb, "key"]), Deny);
    }
    for argv in [
        [&b"GET\xff"[..], &b"key"[..]],
        [b"GET", b"k\x00ey"],
        [b"CUSTOM", b"\xff"],
        [b"GET", b"k\r\nFLUSHDB"],
        [b"CONFIG", b"SET\0"],
    ] {
        assert_eq!(classify("agent", &argv), Deny);
    }
    for arg in ["a\u{202e}b", "a\u{200b}b", "\u{feff}name"] {
        assert_eq!(classify("agent", &["GET", arg]), Deny);
    }
    assert_eq!(classify("agent", &vec!["x"; 1025]), Deny);
    assert_eq!(classify("agent", &["GET", &"x".repeat(65536)]), Deny);
    for key in ["", "KEYS", "a;b", "SET key password", "测试 KEY", "存储:🔒"] {
        assert_eq!(classify("agent", &["GET", key]), Read);
    }
}

#[test]
fn exact_read_shapes_and_flags() {
    for cmd in [
        "INFO",
        "INFO commandstats",
        "DBSIZE",
        "sLowLog gEt 10",
        "SLOWLOG LEN",
        "MEMORY uSaGe k SAMPLES 5",
        "LATENCY LATEST",
        "OBJECT encoding k",
        "get k",
        "hgetall k",
        "getrange k 0 -1",
        "HSCAN k 0 MATCH field* COUNT 50",
        "sCan 0 MaTcH * CoUnT 100 TYPE hash",
        "XRANGE k - + count 20",
        "xinfo groups s",
        "zrange k 0 49 Withscores",
        "FERRIX.META k",
        "ferrix.analyze",
        "JSON.GET k $.path",
        "xread count 10 streams k 0",
        "BITFIELD_RO k GET i8 0",
    ] {
        let argv = cmd.split_whitespace().collect::<Vec<_>>();
        assert_eq!(classify("agent", &argv), Read, "{cmd}");
        assert_eq!(classify("ask", &argv), Read, "{cmd}");
    }
    for cmd in [
        "GET",
        "GET k EXTRA",
        "SCAN bad",
        "SCAN 0 MATCH",
        "SCAN 0 count 0",
        "SCAN 0 count -1",
        "SCAN 0 STORE x",
        "XINFO STREAM s FULL COUNT 0",
        "SLOWLOG GET -1",
        "SLOWLOG GET 1 RESET",
        "MEMORY USAGE k PURGE 1",
        "BITFIELD_RO k SET i8 0 1",
        "ZRANGE k 0 49 STORE dest",
        "FERRIX.META k extra",
    ] {
        assert_eq!(
            classify("agent", &cmd.split_whitespace().collect::<Vec<_>>()),
            Deny,
            "{cmd}"
        );
    }
}

#[test]
fn only_agent_can_request_writes_and_unknown_commands() {
    for cmd in [
        "GETDEL k",
        "GETEX k PERSIST",
        "SET k v NX GET",
        "hset k f v",
        "mset a b c d",
        "EXPIRE k 100 NX",
        "rename a b",
        "copy k dst REPLACE",
        "DEL a b",
        "UNLINK a b",
        "LPOP k",
        "sPop k",
        "zadd k 1 v",
        "xadd k * f v",
        "xgroup create k g $",
        "xreadgroup group g c STREAMS k >",
        "BITFIELD k SET i8 0 1",
        "JSON.SET k $ 1",
        "SORT k sToRe dst",
        "GEORADIUS k 0 0 1 m STOREDIST dst",
    ] {
        let argv = cmd.split_whitespace().collect::<Vec<_>>();
        assert_eq!(classify("agent", &argv), Write, "{cmd}");
        assert_eq!(classify("ask", &argv), Deny, "{cmd}");
    }
    for name in ["GETX", "X.GET", "acme-new", "ACME_2", "SETUP"] {
        assert_eq!(classify("agent", &[name, "k"]), Unknown);
        assert_eq!(classify("ask", &[name, "k"]), Deny);
    }
}

fn redactor() -> Redactor {
    Redactor::new(
        &["customer_?d".into(), "biz.code".into()],
        &["pay:*".into(), "私有:?".into()],
        &["".into(), "fake$own.123".into()],
    )
}

#[test]
fn recursive_rules_cover_embedded_json_and_preserve_safe_siblings() {
    let input = json!({
        "data":[{"userPassword":"a", "x-API-key":"b", "Customer-ID":"c", "biz.code":true,
            "refresh_Token":"d","privateKey":["e"],"normal":"ok"}],
        "embedded": r#"{"token":"hidden","normal":1}"#,
        "fake$own.123": "hidden",
        "keyspace": {"pay:alice": "hidden", "明文": "shown"}
    });
    let output = redactor().value(&input);
    for (key, value) in output["data"][0].as_object().unwrap() {
        assert_eq!(
            value,
            if key == "normal" { "ok" } else { "[REDACTED]" },
            "{key}"
        );
    }
    assert_eq!(output["keyspace"]["明文"], "shown");
    assert!(!output.to_string().contains("hidden"));
    assert!(!output.to_string().contains("fake$own"));
    let parsed: Value = serde_json::from_str(output["embedded"].as_str().unwrap()).unwrap();
    assert_eq!(parsed["normal"], 1);
}

#[test]
fn masks_secret_text_and_truncated_output() {
    let r = redactor();
    for text in [
        "password = 'do not send'",
        "API_KEY: demo",
        "REDISCLI_AUTH=synthetic",
        "AccessToken=synthetic",
        "Authorization: Bearer fake",
        "X-Api-Key: synthetic",
        "redis-cli -a fake",
        "user> aUtH guest synthetic",
        "hello 3 auth user synthetic",
        "ACL SETUSER admin >synthetic",
        "CONFIG set masterauth synthetic",
        "-----BEGIN OPENSSH PRIVATE KEY-----\nsynthetic\n-----END OPENSSH PRIVATE KEY-----",
        "-----BEGIN RSA PRIVATE KEY-----\ntruncated",
        "rediss://guest:pass@localhost/1",
        "redis://localhost",
        "https://guest:pass@localhost",
        "eyJhbGciOiJIUzI1NiJ9.e30.fake",
        "plain fake$own.123 value",
        r#"prefix {"customer_id":"truncated"#,
        "支付 pay:ABC",
        "私有:值",
        "token:abc",
        "redis://host?x=1",
    ] {
        assert_eq!(r.text(text), "[REDACTED]", "{text}");
    }
}

#[test]
fn avoid_substring_and_regex_false_positives() {
    let r = redactor();
    for plain in [
        "monkey",
        "passwordless",
        "tokenCount",
        "tokenizer",
        "passenger",
        "payroll:7",
        "bizXcode",
        "customer_added",
        "私有:两个",
        "普通值",
        "fakeXownY123",
        "example https://example.test/docs",
        "GET shows fields",
        "GET AUTHorship",
    ] {
        assert_eq!(r.text(plain), plain);
    }
    let input =
        json!({"usage":{"inputTokens":100, "outputTokens":12}, "hasApiKey": false, "monkey":4});
    assert_eq!(r.value(&input), input);
}

#[test]
fn protects_bare_scalars_and_projections() {
    let r = redactor();
    for cmd in [
        "GET pay:alice",
        "MGET x pay:alice",
        "HGET account pAssWord",
        "HMGET account normal customer_id",
        "JSON.GET k $.nested.apiKey",
        "JSON.GET k $['token']",
        "SORT h GET account:*->password",
        "HSET account token synthetic",
        "AUTH user synthetic",
    ] {
        let output = r.result(
            &cmd.split_whitespace().collect::<Vec<_>>(),
            &json!({"data":"synthetic"}),
        );
        assert_eq!(output, "[REDACTED]", "{cmd}");
    }
    assert_eq!(
        r.result(&[&b"GET"[..], &b"\xff"[..]], &json!("binary")),
        "[REDACTED]"
    );
    assert_eq!(
        r.result(&["GET", "key"], &json!({"data":"normal"})),
        json!({"data":"normal"})
    );
}

#[test]
fn preview_masks_context_and_raw_auth_without_dropping_other_entries() {
    let input = json!([
        {"key":"Pay:7","value":"hidden"},
        {"argv":["HGET","k","pwd"],"output":"hidden"},
        {"command":"GET pay:x","output":"hidden"},
        {"field":"my-field","value":"hidden"},
        ["AUTH","user","hidden"], ["hello","3","auth","user","hidden"],
        ["password", "hidden"], {"key":"normal","value":"shown"}
    ]);
    let output = AiPreview::redact(
        input.to_string(),
        vec!["myField".into()],
        vec!["pay:*".into()],
    );
    assert!(!output.contains("hidden"), "{output}");
    assert!(output.contains("shown"));
}

#[test]
fn context_edges_and_repeated_fields_do_not_reintroduce_secrets() {
    let r = redactor();
    for input in [
        r#"{"result":"fake$own.123","result":"shown"}"#,
        r#"{"result":"redis://hidden","result":"shown"}"#,
        r#"{"password":"hidden","password":"[REDACTED]"}"#,
        "migrate host 123 key 0 20 AUTH2 alice hidden",
        "SENTINEL SET primary auth-pass hidden",
        "https://example.test/path?token=hidden",
        "redis+unix:///tmp/hidden",
    ] {
        let clean = r.text(input);
        assert!(
            !clean.contains("hidden") && !clean.contains("fake$own"),
            "{clean}"
        );
    }
    let data = json!({"data":["pay:1","shown"], "truncated":true});
    assert_eq!(
        r.result(&["SCAN", "0"], &data),
        json!({"data":["[REDACTED]","shown"],"truncated":true})
    );
}

#[test]
fn masks_partial_results_before_serialization_and_context_preview() {
    let r = redactor();
    for line in [
        "HVALS account",
        "SORT h GET account:*->color",
        "getRange profile 13 26",
        "SuBsTr profile -20 -7",
        "GETBIT profile 108",
        "BITFIELD_RO profile GET u8 104",
        "BITFIELD profile GET i8 104",
        "LINDEX profile 1",
        "LRANGE profile 1 1",
        "RPOP profile",
        "JSON.ARRPOP profile $",
        "JSON.GET profile $.*",
        "JSON.GET profile $.items[1]",
        "SETBIT profile 108 1",
        "BITCOUNT profile 13 13",
    ] {
        let argv: Vec<_> = line.split_whitespace().collect();
        // The approval shows exactly what would execute. It has no response yet.
        let approval = json!({"argv":argv});
        assert_eq!(r.result(&argv, &approval), approval);
        for truncated in [false, true] {
            let raw = json!({"data":"sample-private","truncated":truncated,
                "scope":{"start":13,"endInclusive":26,"length":53}});
            let event = r.result(&argv, &raw);
            assert_eq!(event["data"], "[REDACTED]", "{line}");
            assert_eq!(event["reason"], "partial_projection");
            assert_eq!(event["truncated"], truncated);
            assert_eq!(event["scope"]["start"], 13);
            assert!(!event.to_string().contains("sample-private"));
        }
        let preview = AiPreview::redact(
            json!({"argv":argv,"selection":"sample-private"}).to_string(),
            vec![],
            vec![],
        );
        assert!(!preview.contains("sample-private"), "{line}");
    }
    let full = r.result(
        &["GET", "profile"],
        &json!({"data":r#"{"password":"sample-private","name":"sample-visible"}"#}),
    );
    assert!(!full.to_string().contains("sample-private"));
    assert!(full.to_string().contains("sample-visible"));
}

#[test]
fn json_paths_protect_write_replies_and_nested_previews() {
    let r = redactor();
    for argv in [
        vec!["JSON.ARRPOP", "profile", "$.*", "0"],
        vec!["JSON.ARRPOP", "profile", r#"$['pass\u0077ord']"#],
        vec!["JSON.MGET", "one", "two", "$..*"],
        vec!["JSON.GET", "profile", "$[0:2]"],
        vec!["JSON.GET", "profile", "$.items[?(@.code)]"],
        vec!["JSON.MSET", "one", "$.price", "42", "two", "$.*", "42"],
    ] {
        let raw = json!({"data":"sample-private","before":[{"data":["sample-private"]}],
            "after":[{"data":["sample-private"]}]});
        assert!(
            !r.result(&argv, &raw).to_string().contains("sample-private"),
            "{argv:?}"
        );
    }
    let raw = json!({"before":[{"scope":{"path":"$.password"},"data":["sample-private"]}],
        "after":[{"scope":{"path":"$.items[0].name"},"data":["sample-visible"]}]});
    let safe = r.result(&["EXPIRE", "profile", "30"], &raw).to_string();
    assert!(!safe.contains("sample-private"));
    assert!(safe.contains("sample-visible"));
}

#[test]
fn truncated_values_are_omitted_but_page_limits_keep_complete_members() {
    let r = redactor();
    let sample = json!({"data":"sample-private","truncated":true,"scope":{"byteLimit":4096}});
    let safe = r.result(&["GET", "profile"], &sample);
    assert_eq!(safe["data"], "[REDACTED]");
    assert_eq!(safe["reason"], "truncated_value");
    let list = json!({"data":["password","sample-private","sample-visible"],"truncated":true});
    let clean = r.result(&["LRANGE", "list", "0", "49"], &list);
    assert_eq!(clean["data"][1], "[REDACTED]");
    assert_eq!(clean["data"][2], "sample-visible");
    let page = json!({"data":[{"omitted":true,"bytes":5100,"reason":"truncated_value"},
        "sample-visible",r#"{"token":"sample-private"}"#],"truncated":true});
    for argv in [
        vec!["LRANGE", "list", "0", "49"],
        vec!["MGET", "one", "two", "three"],
    ] {
        let safe = r.result(&argv, &page);
        assert_eq!(safe["data"][0]["reason"], "truncated_value");
        assert_eq!(safe["data"][1], "sample-visible");
        assert!(!safe.to_string().contains("sample-private"));
    }
}

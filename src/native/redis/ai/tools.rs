//! The same registry advertises and resolves Redis operations and local chat tools.
use super::*;

#[derive(Clone, Copy, PartialEq)]
enum Access {
    Read,
    Write,
}

use Access::{Read, Write};

#[derive(Clone, Copy)]
enum Field {
    Text,
    RequiredText,
    Database,
    Cursor,
    Positive(usize),
    Argv,
}

use Field::*;

impl Field {
    fn required(self) -> bool {
        matches!(self, RequiredText | Argv)
    }

    fn schema(self) -> Value {
        match self {
            Text | RequiredText => json!({"type":"string"}),
            Database => json!({"type":"integer","minimum":0,"maximum":i32::MAX}),
            Cursor => {
                json!({"type":"string","description":"Unsigned decimal cursor as a string. Start with '0'."})
            }
            Positive(max) => json!({"type":"integer","minimum":1,"maximum":max}),
            Argv => {
                json!({"type":"array","items":{"type":"string"},"minItems":1,"maxItems":MAX_ARGS})
            }
        }
    }

    fn accepts(self, value: &Value) -> bool {
        match self {
            Text | RequiredText => value.is_string(),
            Database => value.as_u64().is_some_and(|n| n <= i32::MAX as u64),
            Cursor => value.as_str().is_some_and(|s| s.parse::<u64>().is_ok()),
            Positive(max) => value.as_u64().is_some_and(|n| n > 0 && n <= max as u64),
            Argv => value.as_array().is_some_and(|args| {
                (1..=MAX_ARGS).contains(&args.len()) && args.iter().all(Value::is_string)
            }),
        }
    }

    fn expected(self) -> String {
        match self {
            Text | RequiredText => "a string".into(),
            Database => "an integer from 0 to 2147483647".into(),
            Cursor => "an unsigned decimal string, starting with \"0\" for the first page".into(),
            Positive(max) => format!("an integer from 1 to {max}"),
            Argv => format!("an array of 1 to {MAX_ARGS} string tokens, including the command"),
        }
    }
}

enum Handler {
    Redis(Access, fn(&Value) -> Vec<String>),
    ListSessions,
    RequestAgentMode,
    SwitchConnection,
}

struct Tool {
    name: &'static str,
    description: &'static str,
    fields: &'static [(&'static str, Field)],
    handler: Handler,
}

fn raw(args: &Value) -> Vec<String> {
    args["argv"]
        .as_array()
        .unwrap()
        .iter()
        .map(|s| s.as_str().unwrap().to_owned())
        .collect()
}

const READ: Tool = Tool {
    name: "redis_read",
    description: "Run one known read-only Redis command, e.g. GET, HGETALL, LRANGE, ZRANGE or JSON.GET. Supply exact string tokens including numbers and the command, never shell text. For key patterns use redis_scan_keys. KEYS is blocked. Results are bounded.",
    fields: &[("argv", Argv)],
    handler: Handler::Redis(Read, raw),
};

const WRITE: Tool = Tool {
    name: "redis_write",
    description: "Propose one change or unknown Redis command as exact string tokens including the command. Each call requires separate approval. Dangerous commands are blocked. Never retry an uncertain write.",
    fields: &[("argv", Argv)],
    handler: Handler::Redis(Write, raw),
};

pub(crate) const REQUEST_AGENT_MODE: &str = "request_agent_mode";
pub(crate) const LIST_SESSIONS: &str = "list_sessions";
pub(crate) const SWITCH_CONNECTION: &str = "switch_connection";

const TOOLS: &[Tool] = &[
    Tool {
        name: LIST_SESSIONS,
        description: "List online Redis connections at the start of this turn, including connection aliases and names. Only selected databases have a targetId and readAuthorized status. Listing grants no access.",
        fields: &[],
        handler: Handler::ListSessions,
    },
    Tool {
        name: REQUEST_AGENT_MODE,
        description: "Ask the user to switch this chat to Agent for a requested Redis terminal operation that needs it. Call alone with a short reason. This does not approve or execute commands. Wait for the decision.",
        fields: &[("reason", Text)],
        handler: Handler::RequestAgentMode,
    },
    Tool {
        name: SWITCH_CONNECTION,
        description: "Select an online Redis connection for this chat, replacing its previous targets. Use a connection alias from list_sessions. Omit database to use that connection's current DB, always 0 for clusters. Call alone and use the returned targetId. Selection grants no Redis access.",
        fields: &[("connection", RequiredText), ("database", Database)],
        handler: Handler::SwitchConnection,
    },
    Tool {
        name: "redis_server_info",
        description: "Read Redis INFO, optionally one section such as server, clients, stats, replication, commandstats or keyspace.",
        fields: &[("section", Text)],
        handler: Handler::Redis(Read, |args| {
            let mut argv = vec!["INFO".into()];
            if let Some(section) = args["section"].as_str() {
                argv.push(section.into());
            }
            argv
        }),
    },
    Tool {
        name: "redis_scan_keys",
        description: "Search one bounded SCAN page by Redis glob pattern. Start with cursor '0'. Use nextCursors only for a single primary. Count is capped by the scan budget.",
        fields: &[
            ("pattern", Text),
            ("cursor", Cursor),
            ("count", Positive(1000)),
        ],
        handler: Handler::Redis(Read, |args| {
            let mut argv = vec!["SCAN".into(), args["cursor"].as_str().unwrap_or("0").into()];
            if let Some(pattern) = args["pattern"].as_str() {
                argv.extend(["MATCH".into(), pattern.into()]);
            }
            if let Some(count) = args["count"].as_u64() {
                argv.extend(["COUNT".into(), count.to_string()]);
            }
            argv
        }),
    },
    Tool {
        name: "redis_inspect_key",
        description: "Inspect one exact key's type, remaining TTL in milliseconds, length and estimated memory. Use redis_read for its value.",
        fields: &[("key", RequiredText)],
        handler: Handler::Redis(Read, |args| {
            vec!["FERRIX.META".into(), args["key"].as_str().unwrap().into()]
        }),
    },
    Tool {
        name: "redis_memory_analysis",
        description: "Read server memory usage, limits, peak, fragmentation and eviction policy via INFO memory. With a key, estimate that key's memory usage in bytes instead.",
        fields: &[("key", Text)],
        handler: Handler::Redis(Read, |args| match args["key"].as_str() {
            Some(key) => vec![
                "MEMORY".into(),
                "USAGE".into(),
                key.into(),
                "SAMPLES".into(),
                "5".into(),
            ],
            None => vec!["INFO".into(), "memory".into()],
        }),
    },
    Tool {
        name: "redis_big_keys",
        description: "Rank keys by estimated memory within one bounded SCAN sample, optionally filtered by glob pattern. Returns up to limit keys (default 10), sample totals and type counts. Never infer a database-wide ranking. Cursor follows redis_scan_keys.",
        fields: &[
            ("pattern", Text),
            ("cursor", Cursor),
            ("limit", Positive(reply::ROWS)),
        ],
        handler: Handler::Redis(Read, |args| {
            vec![
                "FERRIX.ANALYZE".into(),
                args["pattern"].as_str().unwrap_or("*").into(),
                args["limit"].as_u64().unwrap_or(10).to_string(),
                args["cursor"].as_str().unwrap_or("0").into(),
            ]
        }),
    },
    Tool {
        name: "redis_slowlog",
        description: "Read recent slow commands with timestamps and duration in microseconds. Arguments and client details are omitted. Default count is 10.",
        fields: &[("count", Positive(reply::ROWS))],
        handler: Handler::Redis(Read, |args| {
            vec![
                "SLOWLOG".into(),
                "GET".into(),
                args["count"].as_u64().unwrap_or(10).to_string(),
            ]
        }),
    },
    READ,
    WRITE,
];

fn available(mode: &str) -> impl Iterator<Item = &'static Tool> {
    TOOLS.iter().filter(move |tool| match mode {
        "ask" => !matches!(tool.handler, Handler::Redis(Write, _)),
        "agent" => !matches!(tool.handler, Handler::RequestAgentMode),
        _ => false,
    })
}

pub(crate) fn definitions(mode: &str, has_targets: bool, online: bool) -> Vec<Value> {
    let tools = available(mode).filter(|tool| match tool.handler {
        Handler::Redis(..) => has_targets,
        Handler::SwitchConnection => online,
        _ => true,
    });
    tools.map(|tool| {
        let mut properties = json!({});
        let mut required = Vec::new();
        if matches!(tool.handler, Handler::Redis(..)) {
            properties["targetId"] = json!({"type":"string","description":"Current target alias, e.g. target-1"});
            required.push("targetId");
        }
        for &(name, field) in tool.fields {
            properties[name] = field.schema();
            if field.required() {
                required.push(name);
            }
        }
        json!({"name":tool.name,"description":tool.description,"parameters":{
            "type":"object","additionalProperties":false,"required":required,"properties":properties
        }})
    }).collect()
}

pub(crate) struct Invocation {
    pub name: &'static str,
    pub target_id: String,
    pub argv: Vec<String>,
    pub risk: Decision,
}

fn checked(mode: &str, argv: &[String]) -> Result<(Access, Decision), JsError> {
    validate(argv)?;
    let risk = decide(mode, argv);
    let access = match risk {
        Decision::Read => Read,
        Decision::Write | Decision::Unknown => Write,
        Decision::Deny => return Err(denied()),
    };
    Ok((access, risk))
}

pub(crate) enum Operation<'a> {
    Redis(Invocation),
    ListSessions,
    RequestAgentMode(&'a str),
    SwitchConnection {
        connection: &'a str,
        database: Option<u32>,
    },
}

// Only registry names and schema fields may appear in validation feedback.
// Arguments can contain keys, values or credentials.
fn arguments(tool: &Tool, detail: &str) -> JsError {
    error("AI_TOOL_ARGUMENT", &format!("{}: {detail}", tool.name))
}

pub(crate) fn resolve<'a>(
    mode: &str,
    name: &str,
    args: &'a Value,
) -> Result<Operation<'a>, JsError> {
    let tool = available(mode)
        .find(|tool| tool.name == name)
        .ok_or_else(|| {
            error(
                "AI_TOOL_DENIED",
                "Tool unavailable in the current chat mode",
            )
        })?;
    let input = args
        .as_object()
        .ok_or_else(|| arguments(tool, "Expected a JSON object"))?;
    if input.keys().any(|k| {
        !(k == "targetId" && matches!(tool.handler, Handler::Redis(..)))
            && !tool.fields.iter().any(|(name, _)| *name == k.as_str())
    }) {
        return Err(arguments(
            tool,
            "Unexpected field. Use only the declared parameters",
        ));
    }
    for &(name, field) in tool.fields {
        if !input
            .get(name)
            .map_or(!field.required(), |v| field.accepts(v))
        {
            return Err(arguments(
                tool,
                &format!("{name} must be {}", field.expected()),
            ));
        }
    }
    let (expected, build) = match tool.handler {
        Handler::ListSessions => return Ok(Operation::ListSessions),
        Handler::SwitchConnection => {
            return Ok(Operation::SwitchConnection {
                connection: args["connection"].as_str().unwrap(),
                database: args["database"].as_u64().map(|n| n as u32),
            });
        }
        Handler::RequestAgentMode => {
            let reason = args["reason"].as_str().unwrap_or_default();
            if reason.len() > 1024 || reason.chars().any(char::is_control) {
                return Err(arguments(
                    tool,
                    "reason must be a single line of at most 1024 bytes",
                ));
            }
            return Ok(Operation::RequestAgentMode(reason.trim()));
        }
        Handler::Redis(access, build) => (access, build),
    };
    let target = args["targetId"]
        .as_str()
        .filter(|s| !s.trim().is_empty() && s.len() <= 512)
        .ok_or_else(|| {
            arguments(
                tool,
                "targetId must be a current target alias from list_sessions",
            )
        })?;
    let argv = build(args);
    let (access, risk) = checked(mode, &argv).map_err(|err| {
        if err.code() == Some("INVALID_ARGUMENT") {
            return arguments(tool, "Expected a nonempty command of at most 32 KiB");
        }
        let reason = if argv[0].eq_ignore_ascii_case("KEYS") {
            "KEYS is blocked. Use redis_scan_keys for pattern searches"
        } else if mode == "ask" {
            "Ask allows only recognized read-only Redis commands with valid arguments"
        } else {
            "Redis policy blocked this command or its arguments"
        };
        error("AI_TOOL_DENIED", &format!("{}: {reason}", tool.name))
    })?;
    if access != expected {
        return Err(error(
            "AI_TOOL_DENIED",
            if expected == Read {
                "redis_read cannot execute a write or an unrecognized command"
            } else {
                "redis_write cannot execute a read-only command"
            },
        ));
    }
    Ok(Operation::Redis(Invocation {
        name: tool.name,
        target_id: target.into(),
        argv,
        risk,
    }))
}

pub(crate) fn manual(target: &str, argv: &[String]) -> Result<Invocation, JsError> {
    if target.trim().is_empty() || target.len() > 512 {
        return Err(invalid());
    }
    let (access, risk) = checked("agent", argv)?;
    Ok(Invocation {
        name: if access == Read {
            READ.name
        } else {
            WRITE.name
        },
        target_id: target.into(),
        argv: argv.to_vec(),
        risk,
    })
}

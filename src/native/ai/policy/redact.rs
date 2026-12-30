//! Sanitize at the last native boundary, before truncation or serialization.
//! A projection such as HGET can return a bare scalar with no field name.
//! For this reason the original argv must accompany every Redis result.

use regex::{Regex, RegexSet, RegexSetBuilder};
use serde_json::{Value, json};
use std::sync::LazyLock;
use zeroize::Zeroizing;

const MASK: &str = "[REDACTED]";
const MAX_DEPTH: usize = 48;

static MATERIAL: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(concat!(
        r"(?ix)",
        r"-----BEGIN\s+[^\r\n]*PRIVATE\s+KEY",
        r"|\b(?:rediss?(?:\+(?:sentinel|cluster|unix|tls))?|valkey[s]?|mongodb(?:\+srv)?|postgres(?:ql)?|mysql|amqps?|ssh|socks5h?)://",
        r"|\b[a-z][a-z0-9+.\-]*://[^\s/]+@",
        r"|\b(?:bearer|basic)\s+[\w+/=.-]+",
        r"|\beyJ[a-z0-9_-]+\.[a-z0-9_-]+\.[a-z0-9_-]*",
        r"|\b(?:sk-(?:proj-|ant-)?|gh[pousr]_|github_pat_|xox[baprs]-)[a-z0-9_-]{12,}",
        r"|\b(?:redis-cli|valkey-cli)\b[^\r\n]*(?:\s-a\s|--pass(?:word)?[=\s])",
        r"|\bauth2?\b[\s:=]+\S|\bsentinel\s+set\b|\bacl\s+setuser\b|\bconfig\s+set\s+(?:requirepass|masterauth)\b",
    )).unwrap()
});

static WORDS: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"[\p{L}\p{N}_.@:/?*+-]+").unwrap());

// Only direct fields preserve an unambiguous name. An array index is
// safe en route to a named member, not as the final scalar selection.
static NAMED_PATH: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"\A(?:\$|\.|\$?(?:(?:\.[\p{L}\p{N}_-]+)|(?:\[-?[0-9]+\]))*\.[\p{L}\p{N}_-]+)\z")
        .unwrap()
});

fn partial_projection<T: AsRef<[u8]>>(argv: &[T]) -> bool {
    let arg = |i: usize| {
        argv.get(i)
            .and_then(|v| std::str::from_utf8(v.as_ref()).ok())
            .unwrap_or_default()
    };
    let path = |i| !NAMED_PATH.is_match(arg(i));
    match arg(0).to_ascii_uppercase().as_str() {
        // Byte and bit ranges can reconstruct a protected field even
        // when the requested slice fits entirely within the byte limit.
        "GETRANGE" | "SUBSTR" | "GETBIT" | "SETBIT" | "BITFIELD" | "BITFIELD_RO" | "BITPOS"
        | "LINDEX" | "LPOP" | "RPOP" | "LMPOP" | "LMOVE" | "RPOPLPUSH" | "LTRIM"
        | "JSON.ARRPOP" | "JSON.ARRTRIM" | "HVALS" | "SORT" | "SORT_RO" => true,
        "BITCOUNT" => argv.len() > 2,
        // A range starting mid-list may skip a preceding field label.
        "LRANGE" => arg(2) != "0",
        "JSON.GET" => (2..argv.len()).any(path),
        "JSON.MGET" => path(argv.len() - 1),
        "JSON.MSET" => (2..argv.len()).step_by(3).any(path),
        name if name.starts_with("JSON.") => argv.len() > 2 && path(2),
        _ => false,
    }
}

// Copy only typed metadata. Never echo an arbitrary path, selection, nested
// snapshot or sibling of a result whose field provenance was lost.
fn omitted(value: &Value, reason: &str) -> Value {
    let mut out = json!({"data": MASK, "reason":reason});
    for flag in ["truncated", "binaryOmitted", "acknowledged"] {
        if let Some(v) = value.get(flag).and_then(Value::as_bool) {
            out[flag] = json!(v);
        }
    }
    if let Some(scope) = value.get("scope") {
        for field in [
            "start",
            "endInclusive",
            "length",
            "index",
            "limit",
            "byteLimit",
            "totalBytes",
        ] {
            if let Some(n) = scope.get(field).filter(|n| n.is_number()) {
                out["scope"][field] = n.clone();
            }
        }
    }
    out
}

// Only escaped literals and the two documented wildcards reach the regex
// compiler. A rule set exceeding its limits must fail closed.
struct Rules(Option<RegexSet>);

impl Rules {
    fn new(rules: &[String], field: bool) -> Self {
        let patterns = rules
            .iter()
            .map(|s| s.trim())
            .filter(|s| !s.is_empty())
            .map(|s| {
                let s = if field { normalize(s) } else { s.to_owned() };
                let glob = regex::escape(&s).replace(r"\*", ".*").replace(r"\?", ".");
                format!(r"\A{glob}\z")
            });
        Self(
            RegexSetBuilder::new(patterns)
                .case_insensitive(true)
                .dot_matches_new_line(true)
                .build()
                .ok(),
        )
    }

    fn matches(&self, s: &str) -> bool {
        self.0.as_ref().is_none_or(|set| set.is_match(s))
    }
}

fn normalize(field: &str) -> String {
    field.replace(['-', '_', ' '], "").to_ascii_lowercase()
}

pub(crate) struct Redactor {
    fields: Rules,
    keys: Rules,
    // Do not compile credentials into a regex or expose them through Debug.
    secrets: Zeroizing<Vec<String>>,
}

impl Redactor {
    pub(crate) fn new(fields: &[String], keys: &[String], secrets: &[String]) -> Self {
        Self {
            fields: Rules::new(fields, true),
            keys: Rules::new(keys, false),
            secrets: Zeroizing::new(secrets.iter().filter(|s| !s.is_empty()).cloned().collect()),
        }
    }

    fn credential(&self, s: &str) -> bool {
        self.secrets.iter().any(|secret| s.contains(secret))
    }

    fn field(&self, name: &str) -> bool {
        let name = normalize(name);
        matches!(
            name.as_str(),
            "pass"
                | "pwd"
                | "auth"
                | "jwt"
                | "cookie"
                | "setcookie"
                | "authorization"
                | "proxyauthorization"
                | "passphrase"
                | "credential"
                | "credentials"
                | "masterauth"
                | "requirepass"
                | "sessionid"
                | "rediscliauth"
                | "密码"
                | "密钥"
                | "令牌"
        ) || [
            "password",
            "passwd",
            "secret",
            "token",
            "apikey",
            "privatekey",
            "accesskey",
            "secretkey",
        ]
        .iter()
        .any(|suffix| name.ends_with(suffix))
            || self.fields.matches(&name)
    }

    fn sensitive(&self, s: &str) -> bool {
        self.keys.matches(s)
            || self.field(s)
            || self.credential(s)
            || MATERIAL.is_match(s)
            || s.split([':', '.', '/', '?', '&', '[', ']', '\'', '"', '='])
                .any(|part| !part.is_empty() && self.field(part))
    }

    fn unsafe_command<T: AsRef<[u8]>>(&self, argv: &[T]) -> bool {
        let Some((verb, args)) = argv.split_first() else {
            return true;
        };
        let Ok(verb) = std::str::from_utf8(verb.as_ref()) else {
            return true;
        };
        let command = verb.to_ascii_uppercase();
        if matches!(
            command.as_str(),
            "AUTH" | "HELLO" | "ACL" | "CONFIG" | "MIGRATE" | "SENTINEL"
        ) || self.credential(verb)
        {
            return true;
        }
        args.iter().any(|item| {
            let Ok(s) = std::str::from_utf8(item.as_ref()) else {
                return true;
            };
            self.sensitive(s)
        })
    }

    pub(crate) fn result<T: AsRef<[u8]>>(&self, argv: &[T], data: &Value) -> Value {
        if self.unsafe_command(argv) {
            return MASK.into();
        }
        // The engine uses the same function for a command-only approval.
        // Never hide harmless argv just because the reply will be omitted.
        if partial_projection(argv)
            && !data
                .as_object()
                .is_some_and(|o| o.len() == 1 && o.contains_key("argv"))
        {
            return omitted(data, "partial_projection");
        }
        self.value(data)
    }

    pub(crate) fn text(&self, input: &str) -> String {
        self.string(input, 0)
    }

    fn string(&self, input: &str, depth: usize) -> String {
        if depth >= MAX_DEPTH {
            return MASK.to_owned();
        }
        if input.trim_start().starts_with(['{', '[', '"'])
            && let Ok(json) = serde_json::from_str::<Value>(input)
        {
            // Never return the original bytes here. A parser keeps only
            // the last occurrence of a duplicate key. Earlier values can
            // still contain secrets even if the parsed value looks clean.
            return self.walk(&json, depth + 1).to_string();
        }
        // Free-form and truncated data are ambiguous. Mask the whole scalar
        // instead of risking spillover from a multiline key or quoted value.
        if self.sensitive(input)
            || WORDS.find_iter(input).any(|word| {
                let token = word.as_str().trim_end_matches(':');
                let rest = &input[word.end()..];
                self.keys.matches(token)
                    || (token.contains(':') && self.sensitive(token))
                    || (self.field(token)
                        && (!rest.trim().is_empty() || word.as_str().ends_with(':')))
            })
        {
            MASK.to_owned()
        } else {
            input.to_owned()
        }
    }

    pub(crate) fn value(&self, value: &Value) -> Value {
        self.walk(value, 0)
    }

    fn walk(&self, value: &Value, depth: usize) -> Value {
        if depth >= MAX_DEPTH {
            return MASK.into();
        }
        match value {
            Value::Object(obj) => {
                // The Redis sampler omits overlong values individually. A
                // truncated page can still contain complete, named entries.
                if value.get("truncated") == Some(&Value::Bool(true))
                    && value.get("data").is_some_and(Value::is_string)
                {
                    return omitted(value, "truncated_value");
                }
                if let Some(path) = value.pointer("/scope/path").and_then(Value::as_str)
                    && (!NAMED_PATH.is_match(path) || self.sensitive(path))
                {
                    return omitted(value, "partial_projection");
                }
                // A key, field or argv identifies the subject of the entire
                // record, including siblings such as output, before and after.
                for (name, data) in obj {
                    match name.to_ascii_lowercase().as_str() {
                        "key" | "field" | "name"
                            if data.as_str().is_some_and(|s| self.sensitive(s)) =>
                        {
                            return MASK.into();
                        }
                        "argv" | "command" => {
                            let args = if let Some(arr) = data.as_array() {
                                let Some(args) =
                                    arr.iter().map(Value::as_str).collect::<Option<Vec<_>>>()
                                else {
                                    return MASK.into();
                                };
                                args
                            } else if let Some(s) = data.as_str() {
                                s.split_whitespace().collect()
                            } else {
                                return MASK.into();
                            };
                            if self.unsafe_command(&args) {
                                return MASK.into();
                            }
                            if obj.len() > 1 && partial_projection(&args) {
                                return omitted(value, "partial_projection");
                            }
                        }
                        _ => {}
                    }
                }
                Value::Object(
                    obj.iter()
                        .map(|(name, data)| {
                            let hide_name = self.keys.matches(name)
                                || self.credential(name)
                                || MATERIAL.is_match(name);
                            let presence_flag = data.is_boolean()
                                && matches!(name.as_str(), "hasApiKey" | "hasPassword")
                                && !self.fields.matches(&normalize(name));
                            let out = if hide_name || (!presence_flag && self.sensitive(name)) {
                                MASK.into()
                            } else {
                                self.walk(data, depth + 1)
                            };
                            (
                                if hide_name {
                                    MASK.to_owned()
                                } else {
                                    name.clone()
                                },
                                out,
                            )
                        })
                        .collect(),
                )
            }
            Value::Array(items) => {
                // Raw RESP-like ["AUTH", ...] and field/value pairs.
                if items.first().and_then(Value::as_str).is_some_and(|s| {
                    matches!(
                        s.to_ascii_uppercase().as_str(),
                        "AUTH" | "HELLO" | "ACL" | "CONFIG" | "MIGRATE"
                    )
                }) {
                    return MASK.into();
                }
                Value::Array(
                    items
                        .iter()
                        .enumerate()
                        .map(|(i, item)| {
                            if i > 0 && items[i - 1].as_str().is_some_and(|s| self.field(s)) {
                                MASK.into()
                            } else {
                                self.walk(item, depth + 1)
                            }
                        })
                        .collect(),
                )
            }
            Value::String(s) => Value::String(self.string(s, depth + 1)),
            _ if self.credential(&value.to_string()) => MASK.into(),
            _ => value.clone(),
        }
    }
}

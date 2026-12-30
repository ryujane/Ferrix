//! Bound and label RESP2 samples before releasing them to the policy redactor.
//! Never render arbitrary server errors, binary bytes or slow-log arguments.

use super::*;
use redis::Value as Resp;

pub(super) const STRING: usize = 4096;
pub(super) const ROWS: usize = 50;
pub(super) const STREAM: usize = 20;

pub(super) fn bounded(value: Value, budget: usize) -> Value {
    if serde_json::to_vec(&value).is_ok_and(|bytes| bytes.len() <= budget) {
        value
    } else {
        json!({"data":null,"truncated":true,"scope":{"byteLimit":budget,"reason":"response_limit"}})
    }
}

pub(super) fn text(bytes: &[u8]) -> Option<&str> {
    std::str::from_utf8(bytes).ok().filter(|s| {
        !s.chars()
            .any(|c| c.is_control() && !matches!(c, '\t' | '\n' | '\r'))
    })
}

#[derive(Default)]
pub(super) struct Sample {
    pub truncated: bool,
    pub binary: bool,
}

impl Sample {
    pub fn finish(self, data: Value, scope: Value) -> Value {
        json!({"data":data, "scope":scope,"truncated":self.truncated,"binaryOmitted":self.binary})
    }

    // A scalar prefix may have lost a credential suffix or the rest of a
    // JSON object. Keep complete siblings, never forward a partial scalar.
    pub fn omitted(&mut self, bytes: usize) -> Value {
        self.truncated = true;
        json!({"omitted":true,"bytes":bytes,"reason":"truncated_value"})
    }

    pub fn json_value(&mut self, raw: &Resp) -> ResultValue {
        match raw {
            Resp::Nil => Ok(Value::Null),
            Resp::BulkString(bytes) if bytes.len() > STRING => Ok(self.omitted(bytes.len())),
            Resp::BulkString(bytes) => serde_json::from_slice(bytes).map_err(|_| invalid()),
            _ => Err(invalid()),
        }
    }

    pub fn string(&mut self, bytes: &[u8], limit: usize) -> Value {
        if bytes.len() > limit {
            self.omitted(bytes.len())
        } else if let Some(value) = text(bytes) {
            json!(value)
        } else {
            self.binary = true;
            json!({"binary":true,"bytes":bytes.len()})
        }
    }

    pub fn value(&mut self, value: &Resp) -> Value {
        self.render(value, 0)
    }

    fn render(&mut self, value: &Resp, depth: usize) -> Value {
        if depth > 6 {
            self.truncated = true;
            return Value::Null;
        }
        match value {
            Resp::Nil => Value::Null,
            Resp::Okay => json!("OK"),
            Resp::Int(n) => json!(n),
            Resp::Double(n) => json!(n),
            Resp::Boolean(flag) => json!(flag),
            Resp::SimpleString(s) => self.string(s.as_bytes(), STRING),
            Resp::BulkString(bytes) => self.string(bytes, STRING),
            Resp::Array(values) | Resp::Set(values) => {
                self.truncated |= values.len() > ROWS;
                Value::Array(
                    values
                        .iter()
                        .take(ROWS)
                        .map(|v| self.render(v, depth + 1))
                        .collect(),
                )
            }
            _ => {
                self.truncated = true;
                Value::Null
            }
        }
    }

    // Preserve field names so a secret under e.g. "password" can be redacted
    // recursively. Never return the value of a non-text/oversized field.
    pub fn fields(&mut self, values: &[Resp]) -> Value {
        self.truncated |= values.len() > ROWS * 2;
        let mut fields = serde_json::Map::new();
        for pair in values.chunks_exact(2).take(ROWS) {
            if let Resp::BulkString(bytes) = &pair[0]
                && bytes.len() <= STRING
                && let Some(name) = text(bytes)
            {
                if fields
                    .insert(name.to_string(), self.value(&pair[1]))
                    .is_some()
                {
                    self.truncated = true;
                }
            } else {
                self.binary = true;
                self.truncated = true;
            }
        }
        Value::Object(fields)
    }

    pub fn stream(&mut self, values: &[Resp]) -> Value {
        self.truncated |= values.len() > STREAM;
        Value::Array(
            values
                .iter()
                .take(STREAM)
                .filter_map(|row| {
                    if let Resp::Array(row) = row
                        && let [id, Resp::Array(fields)] = row.as_slice()
                    {
                        Some(json!({"id":self.value(id),"fields":self.fields(fields)}))
                    } else {
                        self.truncated = true;
                        None
                    }
                })
                .collect(),
        )
    }

    pub fn streams(&mut self, streams: &[Resp]) -> Value {
        let mut remaining = STREAM;
        let mut data = Vec::new();
        for stream in streams.iter().take(STREAM) {
            let Resp::Array(parts) = stream else { continue };
            let [Resp::BulkString(key), Resp::Array(rows)] = parts.as_slice() else {
                continue;
            };
            let n = remaining.min(rows.len());
            self.truncated |= rows.len() > n;
            remaining -= n;
            if let Some(key) = text(key)
                && key.len() <= STRING
            {
                data.push(json!({"key":key,"entries":self.stream(&rows[..n])}));
            } else {
                self.binary = true;
            }
        }
        self.truncated |= streams.len() > STREAM || remaining == 0;
        Value::Array(data)
    }

    pub fn slowlog(&mut self, values: &[Resp]) -> Value {
        self.truncated |= values.len() > ROWS;
        Value::Array(
            values
                .iter()
                .take(ROWS)
                .filter_map(|row| {
                    let Resp::Array(parts) = row else { return None };
                    let [
                        Resp::Int(id),
                        Resp::Int(time),
                        Resp::Int(micros),
                        Resp::Array(args),
                        ..,
                    ] = parts.as_slice()
                    else {
                        return None;
                    };
                    let command = match args.first() {
                        Some(Resp::BulkString(bytes))
                            if bytes.len() <= 64
                                && bytes
                                    .iter()
                                    .all(|byte| byte.is_ascii_alphanumeric() || *byte == b'.') =>
                        {
                            text(bytes)
                        }
                        _ => None,
                    };
                    Some(json!({"id":id,"time":time,"durationUs":micros,"command":command}))
                })
                .collect(),
        )
    }
}

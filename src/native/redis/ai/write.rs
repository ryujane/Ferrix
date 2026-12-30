//! WATCH from before the first preview read until the single EXEC. No restore,
//! reconnect, fallback to an unguarded write, or second attempt on any error.

use super::*;
use redis::Value as Resp;

pub(super) struct Preview {
    pub diff: Value,
    keys: Vec<String>,
    unknown: bool,
}

fn plan(argv: &[String], before: &[Value], unknown: bool) -> Value {
    if unknown {
        return json!({"effect":"unknown","ttl":"unknown","risk":"unknown command; effects and affected keys may be incomplete"});
    }
    let name = argv[0].to_ascii_uppercase();
    let first = before.first().unwrap_or(&Value::Null);
    let mut result = json!({"operation":name,"key":first["key"],"ttl":"command dependent"});
    match name.as_str() {
        "DEL" | "UNLINK" => return json!({"type":"none","pttlMs":-2,"keys":&argv[1..]}),
        "RENAME" | "RENAMENX" | "COPY" => {
            return json!({"operation":name,"destination":argv.get(2),
            "sourceRetained":name=="COPY","destinationPttlMs":first["pttlMs"],"destinationType":first["type"],
            "conditional":name!="RENAME"});
        }
        "PERSIST" => result["ttl"] = json!({"pttlMs":-1}),
        "GETDEL" => return json!({"type":"none","pttlMs":-2}),
        "GETEX" => {
            result["ttl"] = match argv.get(2) {
                Some(mode) if mode.eq_ignore_ascii_case("PERSIST") => json!({"pttlMs":-1}),
                Some(mode) => json!({"mode":mode,"value":argv.get(3)}),
                None => json!("preserve"),
            };
        }
        "EXPIRE" | "PEXPIRE" | "EXPIREAT" | "PEXPIREAT" => {
            result["ttl"] = json!({"mode":name,"value":argv.get(2)})
        }
        "SET" | "SETNX" | "SETEX" | "PSETEX" | "GETSET" => {
            let timed = matches!(name.as_str(), "SETEX" | "PSETEX");
            result["type"] = json!("string");
            result["conditional"] = json!(
                name == "SETNX"
                    || argv
                        .iter()
                        .skip(3)
                        .any(|s| s.eq_ignore_ascii_case("NX") || s.eq_ignore_ascii_case("XX"))
            );
            result["data"] = json!(argv.get(if timed { 3 } else { 2 }));
            result["ttl"] = if timed {
                json!({"mode":name,"value":argv.get(2)})
            } else if let Some(i) = argv.iter().enumerate().skip(3).find_map(|(i, s)| {
                matches!(
                    s.to_ascii_uppercase().as_str(),
                    "EX" | "PX" | "EXAT" | "PXAT" | "KEEPTTL"
                )
                .then_some(i)
            }) {
                if argv[i].eq_ignore_ascii_case("KEEPTTL") {
                    json!("preserve")
                } else {
                    json!({"mode":argv[i],"value":argv.get(i+1)})
                }
            } else {
                json!({"pttlMs":-1})
            };
        }
        "MSET" | "MSETNX" => result["ttl"] = json!({"pttlMs":-1}),
        "HSET" | "HMSET" | "HSETNX" => {
            result["ttl"] = json!("preserve");
            result["setFields"] = Value::Object(
                argv[2..]
                    .chunks_exact(2)
                    .map(|pair| (pair[0].clone(), json!(pair[1])))
                    .collect(),
            );
        }
        "JSON.SET" | "JSON.MERGE" => {
            result["ttl"] = json!("preserve");
            result["path"] = json!(argv.get(2));
            result["data"] = json!(argv.get(3));
        }
        _ => {
            if matches!(
                name.as_str(),
                "HDEL"
                    | "HINCRBY"
                    | "HINCRBYFLOAT"
                    | "LPUSH"
                    | "RPUSH"
                    | "LSET"
                    | "LPOP"
                    | "RPOP"
                    | "LREM"
                    | "LTRIM"
                    | "SADD"
                    | "SREM"
                    | "ZADD"
                    | "ZREM"
                    | "XADD"
                    | "XDEL"
                    | "XTRIM"
                    | "APPEND"
                    | "SETRANGE"
                    | "INCR"
                    | "DECR"
                    | "INCRBY"
                    | "DECRBY"
                    | "JSON.DEL"
                    | "JSON.FORGET"
                    | "JSON.CLEAR"
            ) {
                result["ttl"] = json!("preserve if key survives");
            }
            result["changes"] = json!(argv.get(2..));
        }
    }
    result
}

impl Worker {
    async fn targets(&mut self, argv: &[String], unknown: bool) -> Result<Vec<String>, JsError> {
        let name = argv[0].to_ascii_uppercase();
        let keys = if unknown
            || matches!(
                name.as_str(),
                "SORT"
                    | "LMPOP"
                    | "ZMPOP"
                    | "GEORADIUS"
                    | "GEORADIUSBYMEMBER"
                    | "ZUNIONSTORE"
                    | "ZINTERSTORE"
                    | "ZDIFFSTORE"
                    | "XREADGROUP"
            ) {
            // A module may have arbitrary key positions. Ask Redis for its key
            // spec. Unknown commands without one have no provable key scope.
            match self
                .query::<Vec<String>>(None, redis::cmd("COMMAND").arg("GETKEYS").arg(argv))
                .await
            {
                Ok(keys) => keys,
                Err(e) if unknown && e.code() == Some("SERVER_ERROR") => vec![],
                Err(e) => return Err(e),
            }
        } else {
            match name.as_str() {
                "DEL" | "UNLINK" | "TOUCH" | "SUNIONSTORE" | "SDIFFSTORE" | "SINTERSTORE"
                | "PFMERGE" => argv[1..].to_vec(),
                "BITOP" => argv[2..].to_vec(),
                "MSET" | "MSETNX" => argv[1..].iter().step_by(2).cloned().collect(),
                "JSON.MSET" => argv[1..].iter().step_by(3).cloned().collect(),
                "RENAME" | "RENAMENX" | "COPY" | "SMOVE" | "LMOVE" | "RPOPLPUSH"
                | "GEOSEARCHSTORE" | "ZRANGESTORE" => argv.get(1..3).ok_or_else(invalid)?.to_vec(),
                "XGROUP" => vec![argv.get(2).ok_or_else(invalid)?.clone()],
                _ => vec![argv.get(1).ok_or_else(invalid)?.clone()],
            }
        };
        if !unknown && keys.is_empty() {
            return Err(invalid());
        }
        if keys.len() > 16 {
            return Err(error("TOOL_LIMIT", "Too many keys for one Redis change"));
        }
        if self.state.cluster_options.is_some()
            && keys.windows(2).any(|pair| {
                cluster::slot_for_key(pair[0].as_bytes())
                    != cluster::slot_for_key(pair[1].as_bytes())
            })
        {
            return Err(error(
                "CROSS_SLOT",
                "Redis Cluster requires one hash slot per change",
            ));
        }
        Ok(keys)
    }

    async fn snapshots(&mut self, keys: &[String], argv: &[String]) -> Result<Vec<Value>, JsError> {
        let mut values = Vec::new();
        for key in keys {
            values.push(self.snapshot(key, argv).await?);
        }
        Ok(values)
    }

    pub(super) async fn preview(&mut self, argv: &[String]) -> Result<Preview, JsError> {
        let unknown = matches!(decide("agent", argv), Decision::Unknown);
        let keys = self.targets(argv, unknown).await?;
        if let Some(key) = keys.first() {
            let watched: String = self
                .query(Some(key), redis::cmd("WATCH").arg(&keys))
                .await?;
            if watched != "OK" {
                return Err(denied());
            }
        }
        let before = self.snapshots(&keys, argv).await?;
        let after = plan(argv, &before, unknown);
        let truncated = before.iter().any(|v| v["truncated"] == true);
        let diff = json!({"truncated":truncated,"argv":argv,"database":self.state.database(),"unknown":unknown,
            "watchedKeys":keys,"before":before,"after":after,"planned":true});
        // Never truncate the exact argv/intent on the approval surface.
        if serde_json::to_vec(&diff).map_err(|_| invalid())?.len() > self.budget() {
            return Err(error(
                "TOOL_LIMIT",
                "Redis approval preview exceeds the response limit",
            ));
        }
        Ok(Preview {
            diff,
            keys,
            unknown,
        })
    }

    pub(super) async fn commit(&mut self, argv: &[String], preview: Preview) -> ResultValue {
        let key = preview.keys.first().map(String::as_str);
        if !matches!(
            (decide("agent", argv), preview.unknown),
            (Decision::Write, false) | (Decision::Unknown, true)
        ) {
            return Err(denied());
        }
        // Wait for MULTI's acknowledgement before submitting a mutation. An
        // ACL denying MULTI must never cause a pipelined write outside MULTI.
        let multi: String = self.query(key, &redis::cmd("MULTI")).await?;
        if multi != "OK" {
            return Err(denied());
        }
        let queued: String = self
            .query(key, redis::cmd(&argv[0]).arg(&argv[1..]))
            .await?;
        if queued != "QUEUED" {
            return Err(unknown_write());
        }
        let exec = self
            .connection
            .run::<Resp>(
                &self.state,
                key.map(str::as_bytes),
                Command::Single(&redis::cmd("EXEC")),
                None,
                false,
            )
            .await;
        let raw = match exec {
            Ok(Resp::Nil) => {
                return Err(error("WRITE_CONFLICT", "Redis key changed after preview"));
            }
            Ok(Resp::Array(mut rows)) if rows.len() == 1 => rows.remove(0),
            Err(RequestError::Redis(cause))
                if !cause.is_io_error()
                    && !cause.is_timeout()
                    && (cause.code().is_some() || cause.clone().into_server_errors().is_some()) =>
            {
                return Err(classify(cause));
            }
            _ => return Err(unknown_write()),
        };
        let mut sample = reply::Sample::default();
        let data = match (argv[0].to_ascii_uppercase().as_str(), &raw) {
            ("XREADGROUP", Resp::Array(streams)) => sample.streams(streams),
            ("XCLAIM", Resp::Array(rows)) => sample.stream(rows),
            ("XAUTOCLAIM", Resp::Array(items)) if items.len() >= 2 => {
                if let Resp::Array(rows) = &items[1] {
                    json!({"cursor":sample.value(&items[0]),"entries":sample.stream(rows)})
                } else {
                    Value::Null
                }
            }
            _ => sample.value(&raw),
        };
        let after = self.snapshots(&preview.keys, argv).await;
        // EXEC has already acknowledged. A failed follow-up inspection must
        // never turn into a retryable failure of the mutation.
        sample.truncated |= preview.diff["truncated"] == true
            || after
                .as_ref()
                .is_ok_and(|rows| rows.iter().any(|row| row["truncated"] == true));
        let mut result = json!({"acknowledged":true,"data":data,"before":preview.diff["before"],
            "after":after.as_ref().ok(),"inspectionFailed":after.is_err(),
            "truncated":sample.truncated,"binaryOmitted":sample.binary});
        if serde_json::to_vec(&result).map_or(true, |bytes| bytes.len() > self.budget()) {
            result =
                json!({"acknowledged":true,"truncated":true,"scope":{"byteLimit":self.budget()}});
        }
        Ok(result)
    }
}

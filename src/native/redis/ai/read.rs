use super::*;
use redis::Value as Resp;
use reply::{ROWS, STREAM, STRING, Sample};

fn argument(argv: &[String], i: usize) -> Result<&str, JsError> {
    argv.get(i).map(String::as_str).ok_or_else(invalid)
}

fn count(args: &mut Vec<String>, start: usize, cap: usize) -> Result<usize, JsError> {
    if start > args.len() || cap == 0 {
        return Err(invalid());
    }
    let mut requested = None;
    for pair in args[start..].chunks_exact_mut(2) {
        if pair[0].eq_ignore_ascii_case("COUNT") {
            let n = pair[1].parse::<usize>().map_err(|_| invalid())?.min(cap);
            if n == 0 || requested.replace(n).is_some() {
                return Err(invalid());
            }
            pair[1] = n.to_string();
        }
    }
    if let Some(n) = requested {
        return Ok(n);
    }
    args.extend(["COUNT".into(), cap.to_string()]);
    Ok(cap)
}

fn route(argv: &[String]) -> Option<&str> {
    let index = match argv[0].to_ascii_uppercase().as_str() {
        "MEMORY" if argv.get(1).is_some_and(|s| s.eq_ignore_ascii_case("USAGE")) => 2,
        "OBJECT" | "XINFO" => 2,
        "XREAD" => 4,
        "DBSIZE" | "TIME" | "INFO" | "SLOWLOG" | "LATENCY" | "MEMORY" | "PING" | "SCAN" => {
            return None;
        }
        _ => 1,
    };
    argv.get(index).map(String::as_str)
}

impl Worker {
    pub(super) async fn read(&mut self, argv: &[String], scan_limit: u32) -> ResultValue {
        let name = argv[0].to_ascii_uppercase();
        let result = match name.as_str() {
            "FERRIX.META" => self.metadata(argument(argv, 1)?, true).await?,
            "FERRIX.ANALYZE" | "SCAN" => self.scan(argv, scan_limit).await?,
            "GET" => self.string(argument(argv, 1)?).await?,
            "MGET" => {
                // Preserve MGET ordering (and nil for non-string values).
                let mut data = Vec::new();
                let mut sample = Sample {
                    truncated: argv.len() > ROWS + 1,
                    ..Default::default()
                };
                for key in argv.iter().skip(1).take(ROWS) {
                    match self.string(key).await {
                        Ok(v) => {
                            sample.truncated |= v["truncated"] == true;
                            sample.binary |= v["binaryOmitted"] == true;
                            data.push(v["data"].clone());
                        }
                        Err(e) if e.code() == Some("WRONG_TYPE") => data.push(Value::Null),
                        Err(e) => return Err(e),
                    }
                }
                sample.finish(
                    Value::Array(data),
                    json!({"keys":ROWS,"bytesPerKey":STRING,"atomic":false}),
                )
            }
            _ => self.command(argv, scan_limit).await?,
        };
        Ok(reply::bounded(result, self.budget()))
    }

    async fn string(&mut self, key: &str) -> ResultValue {
        let length: usize = self.query(Some(key), redis::cmd("STRLEN").arg(key)).await?;
        if length == 0 {
            let exists: bool = self.query(Some(key), redis::cmd("EXISTS").arg(key)).await?;
            if !exists {
                return Ok(json!({"data":null,"truncated":false,"scope":{"missing":true}}));
            }
        }
        // Read one lookahead byte. A concurrent writer can grow the value
        // after STRLEN, so length alone cannot certify the prefix is complete.
        let bytes: Vec<u8> = self
            .query(
                Some(key),
                redis::cmd("GETRANGE").arg(key).arg(0).arg(STRING),
            )
            .await?;
        let mut sample = Sample::default();
        let data = if length > STRING || bytes.len() > STRING {
            sample.omitted(length.max(bytes.len()))
        } else {
            sample.string(&bytes, STRING)
        };
        Ok(sample.finish(
            data,
            json!({"offset":0,"bytes":bytes.len().min(STRING),"totalBytes":length.max(bytes.len()),"byteLimit":STRING}),
        ))
    }

    pub(super) async fn metadata(&mut self, key: &str, memory: bool) -> ResultValue {
        let kind: String = self.query(Some(key), redis::cmd("TYPE").arg(key)).await?;
        let ttl: i64 = self.query(Some(key), redis::cmd("PTTL").arg(key)).await?;
        let mut value = json!({"key":key,"type":json::key_type(&kind),"pttlMs":ttl});
        if let Some(command) = keys::size_command(&kind) {
            let length: u64 = self.query(Some(key), redis::cmd(command).arg(key)).await?;
            value["length"] = json!(length);
        }
        if memory && kind != "none" {
            let usage: Option<u64> = self
                .query(
                    Some(key),
                    redis::cmd("MEMORY")
                        .arg("USAGE")
                        .arg(key)
                        .arg("SAMPLES")
                        .arg(5),
                )
                .await?;
            value["memoryBytes"] = json!(usage);
            value["memorySamples"] = json!(5);
        }
        Ok(value)
    }

    pub(super) async fn snapshot(&mut self, key: &str, argv: &[String]) -> ResultValue {
        let mut meta = self.metadata(key, false).await?;
        let kind = meta["type"].as_str().unwrap_or("");
        let args = match kind {
            "string" => vec!["GET", key],
            "list" => vec!["LRANGE", key, "0", "49"],
            "set" => vec!["SSCAN", key, "0"],
            "zset" => vec!["ZRANGE", key, "0", "49", "WITHSCORES"],
            "hash" => vec!["HSCAN", key, "0"],
            "stream" => vec!["XREVRANGE", key, "+", "-", "COUNT", "20"],
            "json" => {
                let path = argv.get(2).filter(|s| {
                    argv[0].to_ascii_uppercase().starts_with("JSON.")
                        && (s.starts_with('$') || s.starts_with('.'))
                });
                vec!["JSON.GET", key, path.map_or("$", String::as_str)]
            }
            _ => return Ok(meta),
        };
        let args: Vec<_> = args.into_iter().map(String::from).collect();
        let preview = self.read(&args, ROWS as u32).await?;
        meta["truncated"] = json!(
            preview["truncated"] == true
                || meta["length"].as_u64().is_some_and(|n| match kind {
                    "stream" => n > STREAM as u64,
                    "string" => n > STRING as u64,
                    _ => n > ROWS as u64,
                })
        );
        for field in ["data", "scope", "binaryOmitted"] {
            meta[field] = preview[field].clone();
        }
        Ok(meta)
    }

    async fn scan(&mut self, argv: &[String], limit: u32) -> ResultValue {
        let analyze = argv[0].eq_ignore_ascii_case("FERRIX.ANALYZE");
        let mut args = if analyze {
            vec![
                "SCAN".into(),
                argv.get(3).cloned().unwrap_or_else(|| "0".into()),
                "MATCH".into(),
                argv.get(1).cloned().unwrap_or_else(|| "*".into()),
            ]
        } else {
            argv.to_vec()
        };
        let cap = count(&mut args, 2, limit.min(1000) as usize)?;
        let mut sample = Sample::default();
        let mut keys = Vec::new();
        let mut cursors = Vec::new();
        let mut command = redis::cmd("SCAN");
        command.arg(&args[1..]);
        let total = match &mut self.connection {
            Connection::Standalone(conn, _) => {
                let (cursor, values): (u64, Vec<Vec<u8>>) =
                    command.query_async(conn).await.map_err(classify)?;
                cursors.push(cursor.to_string());
                keys = values;
                1
            }
            Connection::Cluster(cluster) => {
                let topology = cluster.scan_topology()?;
                // A single nonzero cursor cannot name multiple primary nodes.
                if args[1] != "0" && topology.primaries.len() > 1 {
                    return Err(invalid());
                }
                for node in &topology.primaries {
                    if keys.len() >= cap {
                        break;
                    }
                    let (cursor, values) =
                        cluster.scan_primary(&self.state, node, &command).await?;
                    cursors.push(cursor.to_string());
                    keys.extend(values);
                }
                topology.primaries.len()
            }
        };
        sample.truncated =
            keys.len() > cap || cursors.len() < total || cursors.iter().any(|c| c != "0");
        let mut data = Vec::new();
        let mut types = std::collections::BTreeMap::<String, usize>::new();
        let mut memory = 0_u64;
        let mut expiring = 0;
        let mut persistent = 0;
        for bytes in keys.iter().take(cap) {
            let value = if analyze
                && let Some(key) = reply::text(bytes)
                && key.len() <= STRING
            {
                let meta = self.metadata(key, true).await?;
                memory = memory.saturating_add(meta["memoryBytes"].as_u64().unwrap_or_default());
                match meta["pttlMs"].as_i64() {
                    Some(-1) => persistent += 1,
                    Some(0..) => expiring += 1,
                    _ => {}
                }
                *types
                    .entry(meta["type"].as_str().unwrap_or("").into())
                    .or_default() += 1;
                meta
            } else if bytes.len() > STRING {
                sample.omitted(bytes.len())
            } else {
                sample.string(bytes, STRING)
            };
            data.push(value);
        }
        let mut scope = json!({"countLimit":cap,"sampled":data.len(),"start":args[1],
            "primaries":total,"nextCursors":cursors,"typeCounts":types,"sampleOnly":analyze});
        if analyze {
            scope["sampleMemoryBytes"] = json!(memory);
            scope["expiringKeys"] = json!(expiring);
            scope["persistentKeys"] = json!(persistent);
            if let Some(top) = argv.get(2) {
                let top = top.parse::<usize>().map_err(|_| invalid())?.min(ROWS);
                // Rank the whole sample before applying the response byte limit.
                // Binary names and keys gone before MEMORY USAGE cannot be ranked.
                data.retain(|item| item["memoryBytes"].is_u64());
                scope["measured"] = json!(data.len());
                scope["rankLimit"] = json!(top);
                data.sort_unstable_by(|a, b| {
                    b["memoryBytes"]
                        .as_u64()
                        .cmp(&a["memoryBytes"].as_u64())
                        .then_with(|| a["key"].as_str().cmp(&b["key"].as_str()))
                });
                sample.truncated |= data.len() > top;
                data.truncate(top);
            }
        }
        Ok(sample.finish(Value::Array(data), scope))
    }

    async fn command(&mut self, argv: &[String], scan_limit: u32) -> ResultValue {
        let name = argv[0].to_ascii_uppercase();
        let mut args = argv.to_vec();
        let mut sample = Sample::default();
        let mut scope = json!({"rowLimit":ROWS,"bytesPerValue":STRING});
        if self.state.cluster_options.is_some() && route(argv).is_none() {
            scope["node"] = json!("one cluster node");
        }
        match name.as_str() {
            "GETBIT" | "BITFIELD_RO" => {
                scope = json!({"projection":"bits"});
                sample.truncated = true;
            }
            "LINDEX" => {
                scope = json!({"index":argv[2]});
                sample.truncated = true;
            }
            "HGET" => scope = json!({"field":argv[2],"byteLimit":STRING}),
            "JSON.MGET" => {
                scope = json!({"path":argv.last(),"rowLimit":ROWS,"byteLimit":STRING});
                if args.len() > ROWS + 2 {
                    sample.truncated = true;
                    args.drain(ROWS + 1..args.len() - 1);
                }
            }
            "HGETALL" | "HKEYS" | "HVALS" | "SMEMBERS" => {
                args[0] = if name == "SMEMBERS" { "SSCAN" } else { "HSCAN" }.into();
                args.push("0".into());
            }
            "XREAD" => {
                if args[1].eq_ignore_ascii_case("STREAMS") {
                    args.splice(1..1, ["COUNT".to_string(), STREAM.to_string()]);
                }
                let n = args[2].parse::<usize>().map_err(|_| invalid())?.min(STREAM);
                args[2] = n.to_string();
                if (args.len() - 4) / 2 > STREAM {
                    return Err(invalid());
                }
                scope = json!({"rowLimit":STREAM,"perStream":n,"sampleOnly":true});
            }
            "XINFO" if args[1].eq_ignore_ascii_case("STREAM") => {
                // Full entry bodies must use the bounded range formatter.
                args.truncate(3);
            }
            "ZRANGEBYSCORE" | "ZREVRANGEBYSCORE" | "ZRANGEBYLEX" | "ZREVRANGEBYLEX" | "ZRANGE"
                if name != "ZRANGE"
                    || args[4..].iter().any(|s| {
                        s.eq_ignore_ascii_case("BYSCORE") || s.eq_ignore_ascii_case("BYLEX")
                    }) =>
            {
                let mut found = false;
                for i in 4..args.len() {
                    if args[i].eq_ignore_ascii_case("LIMIT") {
                        if found {
                            return Err(invalid());
                        }
                        found = true;
                        let n = argument(&args, i + 2)?
                            .parse::<i64>()
                            .map_err(|_| invalid())?;
                        if n < 0 || n > ROWS as i64 {
                            args[i + 2] = ROWS.to_string();
                        }
                    }
                }
                if !found {
                    args.extend(["LIMIT".into(), "0".into(), ROWS.to_string()]);
                }
                scope = json!({"rowLimit":ROWS,"sampleOnly":true});
            }
            "GETRANGE" | "SUBSTR" | "LRANGE" | "ZRANGE" | "ZREVRANGE" => {
                let mut start: i64 = argument(argv, 2)?.parse().map_err(|_| invalid())?;
                let mut end: i64 = argument(argv, 3)?.parse().map_err(|_| invalid())?;
                if args.iter().skip(4).any(|s| {
                    !s.eq_ignore_ascii_case("WITHSCORES") && !s.eq_ignore_ascii_case("REV")
                }) {
                    return Err(invalid());
                }
                let (command, limit) = match name.as_str() {
                    "GETRANGE" | "SUBSTR" => ("STRLEN", STRING),
                    "LRANGE" => ("LLEN", ROWS),
                    _ => ("ZCARD", ROWS),
                };
                let length: i64 = self
                    .query(route(argv), redis::cmd(command).arg(&argv[1]))
                    .await?;
                if start < 0 {
                    start = (length + start).max(0)
                }
                if end < 0 {
                    end += length
                }
                if end < start || start >= length {
                    return Ok(sample.finish(
                        if name == "GETRANGE" || name == "SUBSTR" {
                            json!("")
                        } else {
                            json!([])
                        },
                        json!({"length":length,"empty":true}),
                    ));
                }
                end = end.min(length - 1);
                let stop = end.min(start.saturating_add(limit as i64 - 1));
                // Selecting a short slice is still a projection, even when
                // the requested range itself fits within the response limit.
                sample.truncated = start != 0 || stop < length - 1;
                args[2] = start.to_string();
                args[3] = stop.to_string();
                scope = json!({"start":start,"endInclusive":stop,"length":length,"limit":limit});
            }
            "XRANGE" | "XREVRANGE" => {
                let n = count(&mut args, 4, STREAM)?;
                scope = json!({"start":argv[2],"end":argv[3],"rowLimit":n,"sampleOnly":true});
            }
            "SLOWLOG" if argument(argv, 1)?.eq_ignore_ascii_case("GET") => {
                let n = args
                    .get(2)
                    .and_then(|s| s.parse::<usize>().ok())
                    .unwrap_or(10)
                    .min(ROWS);
                args.truncate(2);
                args.push(n.to_string());
                scope = json!({"latest":n,"argumentsOmitted":true,"sampleOnly":true});
            }
            "JSON.GET" => {
                if args.len() == 2 {
                    args.push("$".into());
                }
                if args.len() != 3 {
                    return Err(invalid());
                }
                scope = json!({"path":args[2],"byteLimit":STRING});
            }
            "MEMORY" if args.len() == 5 => {
                let n = args[4].parse::<usize>().map_err(|_| invalid())?;
                if n == 0 || n > ROWS {
                    return Err(invalid());
                }
            }
            "HRANDFIELD" | "ZRANDMEMBER" | "SRANDMEMBER" if args.len() >= 3 => {
                let n = args[2].parse::<i64>().map_err(|_| invalid())?;
                let capped = n.clamp(-(ROWS as i64), ROWS as i64);
                sample.truncated = capped != n;
                args[2] = capped.to_string();
            }
            _ => {}
        }
        let scan = matches!(
            args[0].to_ascii_uppercase().as_str(),
            "HSCAN" | "SSCAN" | "ZSCAN"
        );
        if scan {
            let n = count(&mut args, 3, ROWS.min(scan_limit as usize))?;
            scope = json!({"cursor":args[2],"rowLimit":n,"sampleOnly":true});
        }
        if !matches!(decide("agent", &args), Decision::Read) {
            return Err(denied());
        }
        let raw: Resp = self
            .query(route(&args), redis::cmd(&args[0]).arg(&args[1..]))
            .await?;
        let data = match (&raw, name.as_str()) {
            (Resp::Array(page), _) if scan => {
                let [cursor, Resp::Array(items)] = page.as_slice() else {
                    return Err(invalid());
                };
                scope["nextCursor"] = sample.value(cursor);
                sample.truncated |= scope["nextCursor"] != "0";
                let width = if args[0].eq_ignore_ascii_case("SSCAN") {
                    1
                } else {
                    2
                };
                let limit = scope["rowLimit"].as_u64().unwrap() as usize * width;
                sample.truncated |= items.len() > limit;
                let items = &items[..limit.min(items.len())];
                if args[0].eq_ignore_ascii_case("HSCAN") {
                    let fields = sample.fields(items);
                    if name == "HKEYS" {
                        json!(fields.as_object().unwrap().keys().collect::<Vec<_>>())
                    } else {
                        fields
                    }
                } else {
                    Value::Array(items.iter().map(|v| sample.value(v)).collect())
                }
            }
            (Resp::Array(rows), "XRANGE" | "XREVRANGE") => {
                sample.truncated |= rows.len() >= scope["rowLimit"].as_u64().unwrap() as usize;
                sample.stream(rows)
            }
            (Resp::Array(rows), "SLOWLOG") => sample.slowlog(rows),
            (Resp::Array(rows), "XREAD") => sample.streams(rows),
            (Resp::Array(items), "HRANDFIELD") if args.len() == 4 => sample.fields(items),
            (Resp::Array(items), "XINFO") if args[1].eq_ignore_ascii_case("STREAM") => {
                // XINFO can embed entry payloads as alternating names and
                // values. Expose only metadata; XRANGE renders fields safely.
                scope["entriesOmitted"] = json!(true);
                let mut fields = serde_json::Map::new();
                for pair in items.chunks_exact(2) {
                    if let Resp::BulkString(bytes) = &pair[0]
                        && let Some(field) = reply::text(bytes)
                        && matches!(
                            field,
                            "length"
                                | "radix-tree-keys"
                                | "radix-tree-nodes"
                                | "last-generated-id"
                                | "max-deleted-entry-id"
                                | "entries-added"
                                | "recorded-first-entry-id"
                                | "groups"
                        )
                        && !matches!(pair[1], Resp::Array(_))
                    {
                        fields.insert(field.to_owned(), sample.value(&pair[1]));
                    }
                }
                Value::Object(fields)
            }
            (
                Resp::Array(items),
                "ZRANGE" | "ZREVRANGE" | "ZRANGEBYSCORE" | "ZREVRANGEBYSCORE" | "ZRANGEBYLEX"
                | "ZREVRANGEBYLEX" | "ZRANDMEMBER",
            ) => {
                let cap = if args
                    .iter()
                    .skip(3)
                    .any(|s| s.eq_ignore_ascii_case("WITHSCORES"))
                {
                    2 * ROWS
                } else {
                    ROWS
                };
                sample.truncated |=
                    items.len() > cap || scope["sampleOnly"] == true && items.len() == cap;
                Value::Array(items.iter().take(cap).map(|v| sample.value(v)).collect())
            }
            (Resp::BulkString(_), "GETRANGE" | "SUBSTR") if sample.truncated => {
                sample.omitted(scope["length"].as_u64().ok_or_else(invalid)? as usize)
            }
            (_, "JSON.GET") => sample.json_value(&raw)?,
            (Resp::Array(values), "JSON.MGET") => {
                if values.len() != args.len() - 2 {
                    return Err(invalid());
                }
                let mut matches = Vec::new();
                for (key, raw) in args[1..].iter().zip(values) {
                    matches.push(json!({"key":key,"value":sample.json_value(raw)?}));
                }
                Value::Array(matches)
            }
            (Resp::Array(values), "HMGET") => {
                if values.len() != args.len() - 2 {
                    return Err(invalid());
                }
                sample.truncated |= values.len() > ROWS;
                let rows = args[2..]
                    .iter()
                    .zip(values)
                    .take(ROWS)
                    .map(|(field, raw)| json!({"field":field,"value":sample.value(raw)}))
                    .collect();
                Value::Array(rows)
            }
            (Resp::BulkString(bytes), "INFO") => {
                sample.string(bytes, self.budget().saturating_sub(512))
            }
            _ => sample.value(&raw),
        };
        Ok(sample.finish(data, scope))
    }
}

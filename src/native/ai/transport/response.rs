use super::*;

pub(super) const MAX_RESPONSE: usize = 16 * 1024 * 1024;

pub(super) fn json_bytes(data: &[u8]) -> Result<Value, JsError> {
    let value: Value = serde_json::from_slice(data).map_err(|_| malformed())?;
    if !value["error"].is_null() || value["type"] == "error" {
        return Err(error("AI_PROVIDER_ERROR", "AI provider returned an error"));
    }
    Ok(value)
}

pub(super) async fn read_json(mut response: reqwest::Response) -> Result<Value, JsError> {
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(http::network_error)? {
        if bytes.len() + chunk.len() > MAX_RESPONSE {
            return Err(malformed());
        }
        bytes.extend_from_slice(&chunk);
    }
    json_bytes(&bytes)
}

fn usage(protocol: &str, value: &Value) -> Option<AiUsage> {
    let mut usage = AiUsage::default();
    match protocol {
        "anthropic" => {
            usage.cached_tokens = value["cache_read_input_tokens"]
                .as_u64()
                .unwrap_or_default();
            usage.cache_write_tokens = value["cache_creation_input_tokens"]
                .as_u64()
                .unwrap_or_default();
            // Anthropic reports uncached input separately. Normalize to OpenAI totals.
            usage.input_tokens = value["input_tokens"]
                .as_u64()?
                .checked_add(usage.cached_tokens)?
                .checked_add(usage.cache_write_tokens)?;
            usage.output_tokens = value["output_tokens"].as_u64()?;
        }
        _ => {
            let (input, output) = if protocol == "responses" {
                ("input_tokens", "output_tokens")
            } else {
                ("prompt_tokens", "completion_tokens")
            };
            usage.input_tokens = value[input].as_u64()?;
            usage.output_tokens = value[output].as_u64()?;
            usage.cached_tokens = value[format!("{input}_details")]["cached_tokens"]
                .as_u64()
                .or_else(|| value["prompt_cache_hit_tokens"].as_u64())
                .unwrap_or_default();
            usage.reasoning_tokens = value[format!("{output}_details")]["reasoning_tokens"]
                .as_u64()
                .unwrap_or_default();
        }
    }
    Some(usage)
}

fn required(v: &Value) -> Result<&str, JsError> {
    v.as_str().filter(|s| !s.is_empty()).ok_or_else(malformed)
}

impl Reply {
    fn push_summary(&mut self, part: &str) {
        if part.is_empty() {
            return;
        }
        self.summary.push_str(part);
        self.summary_positions
            .push((self.text.len(), self.summary.len()));
    }

    // A completed Responses payload can include blocks that had no deltas.
    // Replay only the unseen suffix of each channel, in provider order.
    pub(super) fn emit_remaining(
        &self,
        shown_text: &str,
        shown_summary: &str,
        send: &mut impl FnMut(Delta),
    ) -> Result<(), JsError> {
        if !self.text.starts_with(shown_text) || !self.summary.starts_with(shown_summary) {
            return Err(malformed());
        }
        let mut text = shown_text.len();
        let mut summary = shown_summary.len();
        for &(before, end) in &self.summary_positions {
            if before > text {
                send(Delta::Text(self.text[text..before].to_owned()));
                text = before;
            }
            if end > summary {
                send(Delta::Summary(self.summary[summary..end].to_owned()));
                summary = end;
            }
        }
        if text < self.text.len() {
            send(Delta::Text(self.text[text..].to_owned()));
        }
        Ok(())
    }

    fn call(&mut self, id: &Value, name: &Value, args: &Value) -> Result<(), JsError> {
        let id = required(id)?;
        let name = required(name)?;
        // A completed call with a usable ID can receive a schema error. Never
        // substitute an empty object, which could execute a no-argument tool.
        let arguments: Value = if let Some(text) = args.as_str() {
            serde_json::from_str(text).unwrap_or(Value::Null)
        } else {
            args.clone()
        };
        if self.calls.len() >= 128
            || id.len() > 512
            || name.len() > 256
            || self.calls.iter().any(|c| c.id == id)
        {
            return Err(malformed());
        }
        self.calls.push(Call {
            id: id.to_owned(),
            name: name.to_owned(),
            arguments,
        });
        Ok(())
    }

    fn chat(&mut self, choice: &Value) -> Result<(), JsError> {
        let m = &choice["message"];
        // Never surface a compatible endpoint's raw reasoning_content / reasoning.
        self.push_summary(m["reasoning_summary"].as_str().unwrap_or_default());
        self.text = m["content"]
            .as_str()
            .or_else(|| m["refusal"].as_str())
            .unwrap_or_default()
            .to_owned();
        let mut calls = Vec::new();
        for item in m["tool_calls"].as_array().into_iter().flatten() {
            let f = &item["function"];
            self.call(&item["id"], &f["name"], &f["arguments"])?;
            calls.push(json!({"type":"function","id":item["id"],"function":{"name":f["name"],"arguments":f["arguments"]}}));
        }
        match choice["finish_reason"].as_str() {
            Some("stop") if calls.is_empty() => {}
            Some("tool_calls") if !calls.is_empty() => {}
            _ => return Err(malformed()),
        }
        let mut replay = json!({"role":"assistant","content":self.text});
        if !calls.is_empty() {
            replay["tool_calls"] = Value::Array(calls);
            if let Some(raw) = m["reasoning_content"].as_str() {
                replay["reasoning_content"] = json!(raw);
            }
        }
        self.continuation.push(replay);
        Ok(())
    }

    fn responses(&mut self, v: &Value) -> Result<(), JsError> {
        if v["status"] != "completed" {
            return Err(malformed());
        }
        for item in v["output"].as_array().ok_or_else(malformed)? {
            match item["type"].as_str() {
                Some("message") if item["role"] == "assistant" => {
                    for part in item["content"].as_array().ok_or_else(malformed)? {
                        match part["type"].as_str() {
                            Some("output_text") => self.text.push_str(required(&part["text"])?),
                            Some("refusal") => self.text.push_str(required(&part["refusal"])?),
                            _ => {}
                        }
                    }
                }
                Some("reasoning") => {
                    for part in item["summary"].as_array().into_iter().flatten() {
                        if part["type"] == "summary_text" {
                            self.push_summary(part["text"].as_str().unwrap_or_default());
                        }
                    }
                }
                Some("function_call") => {
                    if !item["status"].is_null() && item["status"] != "completed" {
                        return Err(malformed());
                    }
                    self.call(&item["call_id"], &item["name"], &item["arguments"])?;
                }
                _ => continue,
            }
            self.continuation.push(item.clone());
        }
        Ok(())
    }

    fn anthropic(&mut self, v: &Value) -> Result<(), JsError> {
        for part in v["content"].as_array().ok_or_else(malformed)? {
            match part["type"].as_str() {
                Some("text") => self.text.push_str(required(&part["text"])?),
                Some("tool_use") => self.call(&part["id"], &part["name"], &part["input"])?,
                Some("thinking") => {
                    self.push_summary(part["thinking"].as_str().unwrap_or_default())
                }
                Some("redacted_thinking") => {}
                _ => continue,
            }
        }
        match v["stop_reason"].as_str() {
            Some("end_turn" | "stop_sequence") if self.calls.is_empty() => {}
            Some("tool_use") if !self.calls.is_empty() => {}
            _ => return Err(malformed()),
        }
        self.continuation
            .push(json!({"role":"assistant","content":v["content"]}));
        Ok(())
    }
}

pub(super) fn parse(protocol: &str, value: &Value) -> Result<Reply, JsError> {
    let mut reply = Reply {
        usage: usage(protocol, &value["usage"]),
        ..Default::default()
    };
    match protocol {
        "openai" => reply.chat(&value["choices"][0])?,
        "responses" => reply.responses(value)?,
        "anthropic" => reply.anthropic(value)?,
        _ => return Err(malformed()),
    }
    if reply.text.is_empty() && reply.calls.is_empty() {
        return Err(malformed());
    }
    Ok(reply)
}

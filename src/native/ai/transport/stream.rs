//! Frame lines as bytes, so a split UTF-8 code point or CRLF never corrupts a
//! delta. No tool call leaves this layer before an explicit protocol terminal.
use super::*;
use std::collections::BTreeMap;

#[derive(Default)]
struct Frames {
    line: Vec<u8>,
    data: Vec<u8>,
    after_cr: bool,
    started: bool,
}

impl Frames {
    fn push(
        &mut self,
        bytes: &[u8],
        mut event: impl FnMut(&[u8]) -> Result<bool, JsError>,
    ) -> Result<bool, JsError> {
        for &byte in bytes {
            let skip = self.after_cr && byte == b'\n';
            self.after_cr = byte == b'\r';
            if skip {
                continue;
            }
            if !matches!(byte, b'\r' | b'\n') {
                self.line.push(byte);
                continue;
            }
            let mut line = self.line.as_slice();
            if !self.started {
                line = line.strip_prefix(b"\xef\xbb\xbf").unwrap_or(line);
                self.started = true;
            }
            if line.is_empty() && !self.data.is_empty() {
                self.data.pop();
                if event(&self.data)? {
                    return Ok(true);
                }
                self.data.clear();
            } else if let Some(data) = line.strip_prefix(b"data:") {
                self.data
                    .extend_from_slice(data.strip_prefix(b" ").unwrap_or(data));
                self.data.push(b'\n');
            } else if line
                .strip_prefix(b"event:")
                .is_some_and(|s| s.trim_ascii() == b"error")
            {
                return Err(malformed());
            }
            self.line.clear();
        }
        Ok(false)
    }
}

#[derive(Default)]
struct Chat {
    content: String,
    summary: String,
    reasoning: String,
    calls: BTreeMap<u64, Fragments>,
    finish: Option<String>,
    usage: Value,
}

#[derive(Default)]
struct Fragments {
    id: String,
    name: String,
    arguments: String,
}

fn emit(text: &mut String, value: &Value, kind: fn(String) -> Delta, send: &mut impl FnMut(Delta)) {
    if let Some(s) = value.as_str().filter(|s| !s.is_empty()) {
        text.push_str(s);
        send(kind(s.to_owned()));
    }
}

fn fragment(s: &mut String, value: &Value) {
    if let Some(part) = value.as_str() {
        s.push_str(part);
    }
}

impl Chat {
    fn push(&mut self, value: &Value, send: &mut impl FnMut(Delta)) -> Result<(), JsError> {
        if value["usage"].is_object() {
            self.usage = value["usage"].clone();
        }
        let choice = &value["choices"][0];
        if choice.is_null() {
            return Ok(());
        }
        if self.finish.is_some() {
            return Err(malformed());
        }
        let d = &choice["delta"];
        emit(&mut self.content, &d["content"], Delta::Text, send);
        emit(&mut self.content, &d["refusal"], Delta::Text, send);
        emit(
            &mut self.summary,
            &d["reasoning_summary"],
            Delta::Summary,
            send,
        );
        fragment(&mut self.reasoning, &d["reasoning_content"]);
        for call in d["tool_calls"].as_array().into_iter().flatten() {
            let index = call["index"]
                .as_u64()
                .filter(|i| *i < 128)
                .ok_or_else(malformed)?;
            let f = self.calls.entry(index).or_default();
            fragment(&mut f.id, &call["id"]);
            fragment(&mut f.name, &call["function"]["name"]);
            fragment(&mut f.arguments, &call["function"]["arguments"]);
        }
        self.finish = choice["finish_reason"].as_str().map(str::to_owned);
        Ok(())
    }

    fn finish(self) -> Result<Reply, JsError> {
        let calls: Vec<_> = self
            .calls
            .into_values()
            .map(|f| json!({"id":f.id,"function":{"name":f.name,"arguments":f.arguments}}))
            .collect();
        let message = json!({"content":self.content,"reasoning_summary":self.summary,"tool_calls":calls,
            "reasoning_content":if self.reasoning.is_empty(){None}else{Some(self.reasoning)}});
        response::parse(
            "openai",
            &json!({"choices":[{"message":message,"finish_reason":self.finish}],"usage":self.usage}),
        )
    }
}

#[derive(Default)]
struct Responses {
    text: String,
    summary: String,
    items: BTreeMap<u64, Value>,
}

impl Responses {
    fn push(&mut self, v: &Value, send: &mut impl FnMut(Delta)) -> Result<Option<Reply>, JsError> {
        match v["type"].as_str() {
            Some("response.failed" | "response.incomplete" | "response.cancelled") => {
                return Err(malformed());
            }
            Some("response.output_text.delta" | "response.refusal.delta") => {
                emit(&mut self.text, &v["delta"], Delta::Text, send)
            }
            Some("response.reasoning_summary_text.delta") => {
                emit(&mut self.summary, &v["delta"], Delta::Summary, send)
            }
            // A completed item contains the assembled arguments and the final
            // encrypted reasoning. Never execute partial argument deltas.
            Some("response.output_item.done") => {
                let index = v["output_index"].as_u64().ok_or_else(malformed)?;
                if self.items.insert(index, v["item"].clone()).is_some() {
                    return Err(malformed());
                }
            }
            Some("response.completed") => {
                let mut completed = v["response"].clone();
                if !completed.is_object() {
                    return Err(malformed());
                }
                if completed["output"].is_null() {
                    completed["output"] =
                        Value::Array(std::mem::take(&mut self.items).into_values().collect());
                }
                let reply = response::parse("responses", &completed)?;
                for (full, shown, kind) in [
                    (
                        &reply.summary,
                        &self.summary,
                        Delta::Summary as fn(String) -> Delta,
                    ),
                    (&reply.text, &self.text, Delta::Text),
                ] {
                    let tail = full.strip_prefix(shown).ok_or_else(malformed)?;
                    if !tail.is_empty() {
                        send(kind(tail.to_owned()));
                    }
                }
                return Ok(Some(reply));
            }
            _ => {}
        }
        Ok(None)
    }
}

#[derive(Default)]
struct Messages {
    started: bool,
    open: Option<Value>,
    arguments: String,
    content: Vec<Value>,
    usage: Value,
    reason: Option<String>,
}

impl Messages {
    fn push(&mut self, v: &Value, send: &mut impl FnMut(Delta)) -> Result<Option<Reply>, JsError> {
        let kind = v["type"].as_str().ok_or_else(malformed)?;
        if kind.starts_with("content_block_")
            && (!self.started
                || self.reason.is_some()
                || v["index"].as_u64() != Some(self.content.len() as u64))
        {
            return Err(malformed());
        }
        let delta = &v["delta"];
        match kind {
            "message_start" if !self.started => {
                self.started = true;
                self.usage = v["message"]["usage"].clone();
            }
            "content_block_start" if self.open.is_none() => {
                let block = &v["content_block"];
                if !block.is_object() {
                    return Err(malformed());
                }
                if let Some(s) = block["text"].as_str().filter(|s| !s.is_empty()) {
                    send(Delta::Text(s.to_owned()));
                }
                if let Some(s) = block["thinking"].as_str().filter(|s| !s.is_empty()) {
                    send(Delta::Summary(s.to_owned()));
                }
                self.open = Some(block.clone());
            }
            "content_block_delta" => {
                let block = self.open.as_mut().ok_or_else(malformed)?;
                let (field, kind) = match (block["type"].as_str(), delta["type"].as_str()) {
                    (Some("tool_use"), Some("input_json_delta")) => {
                        self.arguments
                            .push_str(delta["partial_json"].as_str().ok_or_else(malformed)?);
                        return Ok(None);
                    }
                    (Some("text"), Some("text_delta")) => {
                        ("text", Some(Delta::Text as fn(String) -> Delta))
                    }
                    (Some("thinking"), Some("thinking_delta")) => {
                        ("thinking", Some(Delta::Summary as fn(String) -> Delta))
                    }
                    (Some("thinking"), Some("signature_delta")) => ("signature", None),
                    (_, Some("citations_delta")) => return Ok(None),
                    _ => return Err(malformed()),
                };
                let part = delta[field].as_str().ok_or_else(malformed)?;
                if block[field].is_null() {
                    block[field] = json!("");
                }
                let Value::String(text) = &mut block[field] else {
                    return Err(malformed());
                };
                text.push_str(part);
                if let Some(kind) = kind.filter(|_| !part.is_empty()) {
                    send(kind(part.to_owned()));
                }
            }
            "content_block_stop" => {
                let mut block = self.open.take().ok_or_else(malformed)?;
                if !self.arguments.is_empty() {
                    block["input"] =
                        serde_json::from_str(&self.arguments).map_err(|_| malformed())?;
                    self.arguments.clear();
                }
                self.content.push(block);
            }
            "message_delta" if self.started && self.open.is_none() => {
                if let Some(reason) = delta["stop_reason"].as_str() {
                    self.reason = Some(reason.to_owned());
                }
                if let Some(usage) = v["usage"].as_object() {
                    for (key, value) in usage {
                        if !self.usage.is_null() && !self.usage.is_object() {
                            return Err(malformed());
                        }
                        self.usage[key] = value.clone();
                    }
                }
            }
            "message_stop" if self.started && self.open.is_none() => {
                let value =
                    json!({"content":self.content,"stop_reason":self.reason,"usage":self.usage});
                return response::parse("anthropic", &value).map(Some);
            }
            "message_start" | "message_delta" | "message_stop" | "content_block_start" => {
                return Err(malformed());
            }
            _ => {}
        }
        Ok(None)
    }
}

#[derive(Default)]
pub(super) struct Stream {
    frames: Frames,
    chat: Chat,
    responses: Responses,
    messages: Messages,
}

impl Stream {
    pub(super) fn push(
        &mut self,
        protocol: &str,
        bytes: &[u8],
        send: &mut impl FnMut(Delta),
    ) -> Result<Option<Reply>, JsError> {
        let mut completed = None;
        self.frames.push(bytes, |data| {
            if data.trim_ascii() == b"[DONE]" && protocol == "openai" {
                completed = Some(std::mem::take(&mut self.chat).finish()?);
                return Ok(true);
            }
            let value = response::json_bytes(data)?;
            completed = match protocol {
                "openai" => {
                    self.chat.push(&value, send)?;
                    None
                }
                "responses" => self.responses.push(&value, send)?,
                "anthropic" => self.messages.push(&value, send)?,
                _ => return Err(malformed()),
            };
            Ok(completed.is_some())
        })?;
        Ok(completed)
    }
}

pub(super) async fn read(
    mut response: reqwest::Response,
    protocol: &str,
    send: &mut impl FnMut(Delta),
) -> Result<Reply, JsError> {
    let mut stream = Stream::default();
    let mut size = 0;
    while let Some(bytes) = response.chunk().await.map_err(http::network_error)? {
        size += bytes.len();
        if size > response::MAX_RESPONSE {
            return Err(malformed());
        }
        if let Some(reply) = stream.push(protocol, &bytes, send)? {
            return Ok(reply);
        }
    }
    Err(malformed())
}

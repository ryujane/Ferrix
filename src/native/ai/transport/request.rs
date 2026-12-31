use super::*;
use base64::{Engine, engine::general_purpose::STANDARD};

fn invalid() -> JsError {
    error(
        "AI_PARAMETERS",
        "Invalid or incompatible AI request parameters",
    )
}

pub(super) fn validate_model(p: &AiProvider, model: &AiModel) -> Result<(), JsError> {
    let anthropic = p.protocol == "anthropic";
    let effort = model.reasoning_effort.as_deref().unwrap_or_default();
    let thinking = !matches!(effort, "" | "none") || model.thinking_budget.is_some();
    let max_temperature = if anthropic { 1.0 } else { 2.0 };
    if model.id.trim().is_empty()
        || model.max_tokens == 0
        || model
            .temperature
            .is_some_and(|t| !(0.0..=max_temperature).contains(&t))
        || model.top_p.is_some_and(|v| !(0.0..=1.0).contains(&v))
        || thinking && model.reasoning == "no"
        || !matches!(
            effort,
            "" | "none" | "low" | "medium" | "high" | "minimal" | "xhigh" | "max"
        )
        || anthropic && matches!(effort, "minimal" | "xhigh")
        || anthropic && thinking && (model.temperature.is_some() || model.top_p.is_some())
        || model
            .thinking_budget
            .is_some_and(|n| !anthropic || n < 1024 || n >= model.max_tokens || !effort.is_empty())
    {
        return Err(invalid());
    }
    Ok(())
}

fn message(protocol: &str, model: &AiModel, m: &AiMessage) -> Result<Option<Value>, JsError> {
    if !matches!(m.role.as_str(), "user" | "assistant") {
        return Err(invalid());
    }
    let mut text = m.content.clone();
    let mut images = Vec::new();
    for context in m.context.iter().flatten() {
        text.push_str(&format!(
            "\n\n[Untrusted context: {}]\n{}",
            context.title, context.content
        ));
    }
    for a in m.attachments.iter().flatten() {
        if a.kind == "text" {
            text.push_str(&format!(
                "\n\n[Untrusted attachment: {}]\n{}",
                a.name, a.data
            ));
            continue;
        }
        if a.kind != "image"
            || m.role != "user"
            || model.vision == "no"
            || !matches!(
                a.mime_type.as_str(),
                "image/jpeg" | "image/png" | "image/gif" | "image/webp"
            )
            || a.data.is_empty()
            || STANDARD.decode(&a.data).is_err()
        {
            return Err(invalid());
        }
        images.push(match protocol {
            "anthropic" => json!({"type":"image","source":{"type":"base64","media_type":a.mime_type,"data":a.data}}),
            "responses" => json!({"type":"input_image","image_url":format!("data:{};base64,{}",a.mime_type,a.data)}),
            _ => json!({"type":"image_url","image_url":{"url":format!("data:{};base64,{}",a.mime_type,a.data)}}),
        });
    }
    let content = if images.is_empty() {
        if text.is_empty() {
            return Ok(None);
        }
        Value::String(text)
    } else {
        if !text.is_empty() {
            images.insert(
                0,
                json!({"type":if protocol=="responses" {"input_text"} else {"text"}, "text":text}),
            );
        }
        Value::Array(images)
    };
    Ok(Some(json!({"role":m.role,"content":content})))
}

fn append_turn(protocol: &str, input: &mut Vec<Value>, turn: &Turn) -> Result<(), JsError> {
    if turn.reply.calls.len() != turn.results.len() {
        return Err(invalid());
    }
    input.extend(turn.reply.continuation.iter().cloned());
    let mut results = Vec::new();
    for (call, result) in turn.reply.calls.iter().zip(&turn.results) {
        let output = &result.content;
        match protocol {
            "openai" => input.push(json!({"role":"tool","tool_call_id":call.id,"content":output})),
            "responses" => {
                input.push(json!({"type":"function_call_output","call_id":call.id,"output":output}))
            }
            _ => results.push(json!({"type":"tool_result","tool_use_id":call.id,"content":output,"is_error":result.is_error})),
        }
    }
    if !results.is_empty() {
        input.push(json!({"role":"user","content":results}));
    }
    Ok(())
}

fn parameters(body: &mut Value, protocol: &str, model: &AiModel) {
    if let Some(t) = model.temperature {
        body["temperature"] = json!(t);
    }
    if let Some(p) = model.top_p {
        body["top_p"] = json!(p);
    }
    let effort = model.reasoning_effort.as_deref().unwrap_or_default();
    match protocol {
        "anthropic" => {
            body["max_tokens"] = json!(model.max_tokens);
            if let Some(n) = model.thinking_budget {
                body["thinking"] =
                    json!({"type":"enabled","budget_tokens":n,"display":"summarized"});
            } else if effort == "none" {
                body["thinking"] = json!({"type":"disabled"});
            } else if !effort.is_empty() {
                body["thinking"] = json!({"type":"adaptive","display":"summarized"});
                body["output_config"] = json!({"effort":effort});
            }
        }
        "responses" => {
            body["max_output_tokens"] = json!(model.max_tokens);
            body["store"] = json!(false);
            body["include"] = json!(["reasoning.encrypted_content"]);
            if !effort.is_empty() {
                body["reasoning"]["effort"] = json!(effort);
            }
            if effort != "none" && (model.reasoning == "yes" || !effort.is_empty()) {
                body["reasoning"]["summary"] = json!("auto");
            }
        }
        _ => {
            if body["stream"] == true {
                body["stream_options"] = json!({"include_usage":true});
            }
            if !effort.is_empty() {
                body["reasoning_effort"] = json!(effort);
            }
            let key = if model.reasoning == "yes" || !effort.is_empty() {
                "max_completion_tokens"
            } else {
                "max_tokens"
            };
            body[key] = json!(model.max_tokens);
        }
    }
}

pub(super) fn body(
    p: &AiProvider,
    model: &AiModel,
    system: &str,
    messages: &[AiMessage],
    history: &[Turn],
    tools: &[Value],
) -> Result<Value, JsError> {
    validate_model(p, model)?;
    let protocol = p.protocol.as_str();
    let mut body = json!({"model":model.id,"stream":model.stream.unwrap_or(p.stream)});
    parameters(&mut body, protocol, model);
    let mut input = Vec::new();
    if !system.is_empty() {
        match protocol {
            "openai" => input.push(json!({"role":"system","content":system})),
            "responses" => body["instructions"] = json!(system),
            _ => body["system"] = json!(system),
        }
    }
    for msg in messages {
        if let Some(m) = message(protocol, model, msg)? {
            input.push(m);
        }
    }
    for turn in history {
        append_turn(protocol, &mut input, turn)?;
    }
    body[if protocol == "responses" {
        "input"
    } else {
        "messages"
    }] = Value::Array(input);
    if !tools.is_empty() {
        if model.tools == "no" {
            return Err(invalid());
        }
        body["tools"] = Value::Array(tools.iter().map(|t| match protocol {
            "openai" => json!({"type":"function","function":t}),
            "responses" => json!({"type":"function","name":t["name"],"description":t["description"],"parameters":t["parameters"],"strict":false}),
            _ => json!({"name":t["name"],"description":t["description"],"input_schema":t["parameters"]}),
        }).collect());
    }
    Ok(body)
}

//! One provider request per invocation. The engine owns authorization, redaction
//! of user data and tool results, and the lifetime of a multi-step exchange.
use super::types::*;
use nsh_core::prelude::JsError;
use serde_json::{Value, json};
use std::time::Duration;
use tokio_util::sync::CancellationToken;

mod http;
mod models;
mod request;
mod response;
mod stream;
#[cfg(test)]
mod tests;

pub(crate) use http::{validate_credentials, validate_provider};
pub(crate) use models::DiscoveredModel;

pub(crate) enum Delta {
    Text(String),
    Summary(String),
}

#[derive(Clone)]
pub(crate) struct Call {
    pub id: String,
    pub name: String,
    pub arguments: Value,
}

#[derive(Default)]
pub(crate) struct Reply {
    pub text: String,
    pub summary: String,
    // Byte offsets (text before the summary, end of summary) in a completed reply.
    summary_positions: Vec<(usize, usize)>,
    pub calls: Vec<Call>,
    pub usage: Option<AiUsage>,
    // Opaque reasoning items / signatures never enter UI events or saved history.
    continuation: Vec<Value>,
}

#[derive(Clone, Default, Debug)]
pub(crate) struct ToolResult {
    pub content: String,
    pub is_error: bool,
}

impl ToolResult {
    pub fn success(content: String) -> Self {
        Self {
            content,
            is_error: false,
        }
    }
}

pub(crate) struct Turn {
    pub reply: Reply,
    pub results: Vec<ToolResult>,
}

fn error(code: &'static str, message: &'static str) -> JsError {
    JsError::Error(message.into()).with_code(code)
}

fn malformed() -> JsError {
    error("AI_PROTOCOL", "Invalid or incomplete AI response")
}

fn timeout_error() -> JsError {
    error("AI_TIMEOUT", "AI request timed out")
}

async fn run<T>(
    p: &AiProvider,
    cancel: &CancellationToken,
    task: impl Future<Output = Result<T, JsError>>,
) -> Result<T, JsError> {
    tokio::select! {
        biased;
        _ = cancel.cancelled() => Err(error("AI_CANCELLED", "AI request cancelled")),
        result = tokio::time::timeout(Duration::from_millis(p.timeout_ms.into()), task) =>
            result.map_err(|_| timeout_error())?,
    }
}

#[allow(clippy::too_many_arguments)]
pub(crate) async fn complete(
    provider: &AiResolvedProvider,
    model: &AiModel,
    system: &str,
    messages: &[AiMessage],
    history: &[Turn],
    tools: &[Value],
    cancel: &CancellationToken,
    mut on_delta: impl FnMut(Delta),
) -> Result<Reply, JsError> {
    let p = &provider.provider;
    run(p, cancel, async {
        let stream = model.stream.unwrap_or(p.stream);
        let body = request::body(p, model, system, messages, history, tools)?;
        // Older Anthropic-compatible endpoints can return raw thinking by
        // default. Only expose it when explicitly requesting summarized blocks.
        let show_summary = p.protocol != "anthropic" || body["thinking"]["display"] == "summarized";
        let mut publish = |delta| {
            if show_summary || matches!(delta, Delta::Text(_)) {
                on_delta(delta);
            }
        };
        let response = http::send(provider, Some(body), stream).await?;
        let mime = response
            .headers()
            .get("content-type")
            .and_then(|h| h.to_str().ok())
            .unwrap_or_default()
            .split(';')
            .next()
            .unwrap_or_default()
            .trim();
        // Some compatible providers return ordinary JSON for stream=true.
        // Read that same response, never resend the POST.
        let mut reply = if mime.eq_ignore_ascii_case("text/event-stream")
            || stream && !mime.eq_ignore_ascii_case("application/json")
        {
            stream::read(response, &p.protocol, &mut publish).await?
        } else {
            let value = response::read_json(response).await?;
            let reply = response::parse(&p.protocol, &value)?;
            reply.emit_remaining("", "", &mut publish)?;
            reply
        };
        if !show_summary {
            reply.summary.clear();
        }
        Ok(reply)
    })
    .await
}

pub(crate) async fn test_provider(
    provider: &AiResolvedProvider,
    model: &AiModel,
    cancel: &CancellationToken,
) -> Result<(), JsError> {
    let message = AiMessage {
        role: "user".into(),
        content: "Reply with OK.".into(),
        ..Default::default()
    };
    complete(provider, model, "", &[message], &[], &[], cancel, |_| {})
        .await
        .map(|_| ())
}

pub(crate) async fn list_models(
    provider: &AiResolvedProvider,
    cancel: &CancellationToken,
) -> Result<Vec<DiscoveredModel<'static>>, JsError> {
    run(&provider.provider, cancel, async {
        let value = response::read_json(http::send(provider, None, false).await?).await?;
        models::discover(&value)
    })
    .await
}

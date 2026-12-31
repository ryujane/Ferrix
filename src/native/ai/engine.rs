//! AI entry points. TS owns presentation and conversation history. The native
//! runtime owns live handles, capability checks, approvals and credentials.
use super::{
    policy::{self, Decision, Redactor},
    transport,
    types::*,
};
use crate::native::{
    RedisSession,
    app_store::ai as store,
    redis::ai::{self as redis, AgentSession},
};
use nsh_core::prelude::*;
use registry::{Answer, Probe, Prompt, REGISTRY, Run, Targets, nonce, unbound};
use std::{
    path::PathBuf,
    sync::{Arc, OnceLock},
    time::{Duration, Instant},
};
use tokio::runtime::Runtime;
use tokio_util::sync::CancellationToken;
use zeroize::Zeroizing;

mod agent;
mod budget;
mod conversation;
mod output;
mod registry;
pub(crate) use output::check_id;
#[cfg(test)]
mod tests;

fn error(code: &str, message: &str) -> JsError {
    JsError::Error(message.into()).with_code(code)
}

fn invalid() -> JsError {
    error("AI_INVALID_REQUEST", "Invalid AI request")
}

fn encode(value: &impl serde::Serialize) -> Result<String, JsError> {
    serde_json::to_string(value).map_err(|_| invalid())
}

fn decode<T: serde::de::DeserializeOwned>(json: &str) -> Result<T, JsError> {
    if json.len() > 64 * 1024 * 1024 {
        return Err(invalid());
    }
    serde_json::from_str(json).map_err(|_| invalid())
}

fn unavailable() -> JsError {
    error("AI_UNAVAILABLE", "AI worker is unavailable")
}

fn runtime() -> Result<&'static Runtime, JsError> {
    static RUNTIME: OnceLock<Result<Runtime, std::io::Error>> = OnceLock::new();
    RUNTIME
        .get_or_init(|| {
            tokio::runtime::Builder::new_multi_thread()
                .worker_threads(2)
                .thread_name("ferrix-ai")
                .enable_all()
                .build()
        })
        .as_ref()
        .map_err(|_| unavailable())
}

fn path(sys: System) -> Result<PathBuf, JsError> {
    sys.data_dir
        .map(|p| p.join("app.sqlite3"))
        .ok_or_else(unavailable)
}

/// Called under the storage lock. Never enter storage while holding REGISTRY.
pub(crate) fn invalidate_provider(id: Option<&str>) {
    REGISTRY.lock().unwrap().invalidate(id);
}

/// Streaming chat, isolated Redis bindings and single-use decisions.
#[module]
pub struct AiChat;

#[module]
impl AiChat {
    /// Bind the conversation's AiTarget JSON to a live Redis session and database.
    /// Reject stale generations. Each new binding requires fresh authorization.
    pub fn bind(
        session_id: String,
        target_json: String,
        session: Instance<RedisSession>,
    ) -> Result<(), JsError> {
        let target: AiTarget = decode(&target_json)?;
        if session_id.is_empty()
            || target.id.is_empty()
            || target.connection_id.is_empty()
            || target.generation.is_empty()
        {
            return Err(invalid());
        }
        let handle =
            session.with(|redis| AgentSession::bind(redis, target.database, &target.generation))?;
        REGISTRY.lock().unwrap().bind(session_id, target, handle)
    }

    /// Remove the target ID and its grants from the conversation.
    /// Removing a binding cancels a run that includes this target.
    pub fn unbind(session_id: String, target_id: String) {
        REGISTRY.lock().unwrap().unbind(&(session_id, target_id));
    }

    /// Revoke all provider grants for this target and cancel any run using it.
    /// Keep the binding for future authorization.
    pub fn revoke(session_id: String, target_id: String) {
        REGISTRY.lock().unwrap().revoke(&(session_id, target_id));
    }

    /// Cancel the conversation's active run and discard all its bindings and grants.
    /// The underlying Redis sessions remain open.
    pub fn release(session_id: String) {
        REGISTRY.lock().unwrap().release(&session_id);
    }

    /// Register before resolving credentials so edits and vault locks also
    /// cancel tasks waiting for the storage lock.
    pub fn start(request_json: String, sys: System) -> Result<String, JsError> {
        let request: AiRequest = decode(&request_json)?;
        conversation::validate(&request)?;
        let path = path(sys)?;
        let worker = runtime()?;
        let (run, targets) = REGISTRY.lock().unwrap().register(&request)?;
        let id = run.id.clone();
        worker.spawn(async move {
            let result = tokio::select! {
                biased;
                _ = run.cancel.cancelled() => Ok(()),
                result = conversation::execute(&run, request, path, targets) => result,
            };
            run.finish(result);
        });
        Ok(id)
    }

    /// Deliver ordered events as JSON until the terminal event has been handled.
    pub async fn listen(
        run_id: String,
        #[args(events_json)] listener: Callback<String>,
    ) -> Result<(), JsError> {
        deliver_events(&run_id, async |json| {
            listener.call_async(json).await.map_err(|_| unavailable())
        })
        .await
    }

    /// Request cancellation by run ID. The listener receives the terminal event.
    /// An interrupted write may have executed and is never retried automatically.
    pub fn cancel(run_id: String) {
        if let Ok(run) = REGISTRY.lock().unwrap().get(&run_id) {
            run.cancel.cancel();
        }
    }

    /// Answer the pending request ID for this run. Use `once` for this run,
    /// `session` for this conversation, provider and target, or `deny` to refuse.
    /// Cross-provider history transfers accept only `once` or `deny`.
    /// Only a pending mode switch accepts `agent`. This grants no Redis access.
    pub fn authorize(run_id: String, request_id: String, scope: String) -> Result<(), JsError> {
        let choice = match scope.as_str() {
            "once" => Answer::Once,
            "session" => Answer::Session,
            "agent" => Answer::EnableAgent,
            "deny" => Answer::Deny,
            _ => return Err(invalid()),
        };
        REGISTRY
            .lock()
            .unwrap()
            .get(&run_id)?
            .answer(&request_id, choice)
    }

    /// Resume a connection switch after binding the exact live session.
    /// The worker verifies the new binding before retiring the old routes.
    pub fn target_bound(run_id: String, binding_id: String) -> Result<(), JsError> {
        REGISTRY
            .lock()
            .unwrap()
            .get(&run_id)?
            .answer(&binding_id, Answer::Bound)
    }

    /// Allow or deny the run's pending command request ID exactly once.
    /// Success records the decision. Poll for the actual execution outcome.
    pub fn approve(run_id: String, request_id: String, allow: bool) -> Result<(), JsError> {
        REGISTRY
            .lock()
            .unwrap()
            .get(&run_id)?
            .answer(&request_id, Answer::Approve(allow))
    }

    /// Continue the run at its pending budget request ID with a fresh budget.
    /// This neither authorizes commands nor replays completed operations.
    pub fn resume(run_id: String, request_id: String) -> Result<(), JsError> {
        REGISTRY
            .lock()
            .unwrap()
            .get(&run_id)?
            .answer(&request_id, Answer::Resume)
    }

    /// Fetch model IDs and optional capabilities, token limits and prices as JSON.
    /// Provider changes or a vault lock cancel the request.
    pub fn list_models(input_json: String, sys: System) -> Result<Later<String>, JsError> {
        probe(input_json, None, path(sys)?)
    }

    /// Test the given model ID using AiProviderInput JSON without Redis tools.
    /// Resolve to AiTestResult JSON with latencyMs and message, or reject on
    /// failure, provider changes or a vault lock.
    pub fn test_provider(
        input_json: String,
        model: String,
        sys: System,
    ) -> Result<Later<String>, JsError> {
        probe(input_json, Some(model), path(sys)?)
    }
}

pub(crate) async fn deliver_events(
    id: &str,
    mut send: impl AsyncFnMut(String) -> Result<(), JsError>,
) -> Result<(), JsError> {
    let run = REGISTRY.lock().unwrap().subscribe(id)?;
    loop {
        let (events, finished) = run.next_events().await;
        // Await the JS callback for backpressure. New arrivals stay ordered
        // in the run mailbox while the UI is handling the previous delivery.
        let result = send(encode(&events)?).await;
        if finished || result.is_err() {
            if !finished {
                run.cancel.cancel();
            }
            REGISTRY.lock().unwrap().retire(id);
            return result;
        }
    }
}

fn probe(json: String, model_id: Option<String>, path: PathBuf) -> Result<Later<String>, JsError> {
    let input: AiProviderInput = decode(&Zeroizing::new(json))?;
    let task = Probe::register(&input.provider.id);
    let (mut tx, rx) = tokio::sync::oneshot::channel();
    runtime()?.spawn(async move {
        let work = async {
            let (resolved, owner, path) = tokio::task::spawn_blocking(move || {
                let (resolved, owner) = store::resolve_input(&path, input)?;
                Ok::<_, JsError>((resolved, owner, path))
            })
            .await
            .map_err(|_| unavailable())??;
            if let Some(id) = model_id {
                output::check_id(&id, &resolved.secret)?;
                let model = resolved
                    .provider
                    .models
                    .iter()
                    .find(|m| m.id == id)
                    .ok_or_else(invalid)?;
                let start = Instant::now();
                transport::test_provider(&resolved, model, &task.token).await?;
                encode(&AiTestResult {
                    latency_ms: start.elapsed().as_millis() as u64,
                    message: "OK".into(),
                })
            } else {
                let models = transport::list_models(&resolved, &task.token).await?;
                for model in &models {
                    output::check_id(&model.id, &resolved.secret)?;
                }
                let json = encode(&models)?;
                if let Some(owner) = owner {
                    tokio::task::spawn_blocking(move || {
                        store::cache_models(&path, owner, &json)?;
                        Ok(json)
                    })
                    .await
                    .map_err(|_| unavailable())?
                } else {
                    Ok(json)
                }
            }
        };
        let result = tokio::select! {
            biased;
            _ = tx.closed() => return,
            _ = task.token.cancelled() => Err(error("AI_CANCELLED", "Provider request cancelled")),
            result = work => result,
        };
        let _ = tx.send(result);
    });
    Ok(Later::new(
        async move { rx.await.map_err(|_| unavailable())? },
    ))
}

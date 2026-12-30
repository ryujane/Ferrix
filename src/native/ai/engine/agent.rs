//! A write is a barrier. Only consecutive reads may share a batch, and
//! results always go back in the provider's original call order.
use super::{budget::Budget, *};
use serde_json::{Value, json};
use tokio::time::timeout;

/// Freeze the request's display order once. Only aliases travel over HTTP.
/// The original provider call stays untouched for protocol continuation.
pub(super) struct Routes(Vec<(String, String)>);

impl Routes {
    pub fn new(targets: &[AiTarget]) -> Self {
        Self(
            targets
                .iter()
                .enumerate()
                .map(|(i, target)| (format!("target-{}", i + 1), target.id.clone()))
                .collect(),
        )
    }

    pub fn aliases(&self) -> impl Iterator<Item = &str> {
        self.0.iter().map(|(alias, _)| alias.as_str())
    }

    fn command(&self, call: &transport::Call, redactor: &Redactor) -> Result<Command, JsError> {
        let mut cmd = Command::parse(&call.name, &call.arguments, redactor)?;
        // Resolve exactly once, before any authorization, preview or dispatch.
        // Never fall back to a matching native ID for an unknown alias.
        let (_, id) = self
            .0
            .iter()
            .find(|(alias, _)| alias == &cmd.tool.target_id)
            .ok_or_else(unbound)?;
        cmd.tool.target_id.clone_from(id);
        Ok(cmd)
    }
}

struct Command {
    argv: Vec<String>,
    tool: AiTool,
    read: bool,
}

impl Command {
    fn parse(name: &str, args: &Value, redactor: &Redactor) -> Result<Self, JsError> {
        if name != "redis_command" {
            return Err(forbidden());
        }
        let (target_id, argv) = redis::parse(name, args).map_err(|_| forbidden())?;
        let risk = match policy::classify("agent", &argv) {
            Decision::Read => "read",
            Decision::Write => "write",
            Decision::Unknown => "unknown",
            Decision::Deny => return Err(forbidden()),
        };
        let safe = redactor.result(&argv, &json!({"argv": argv}));
        let command = match safe.get("argv").and_then(Value::as_array) {
            Some(args) => args
                .iter()
                .map(Value::to_string)
                .collect::<Vec<_>>()
                .join(" "),
            None => format!("{} [redacted]", redactor.text(&argv[0])),
        };
        let tool = AiTool {
            id: nonce(),
            target_id,
            name: name.into(),
            command,
            status: "pending".into(),
            risk: Some(risk.into()),
            ..Default::default()
        };
        Ok(Self {
            argv,
            tool,
            read: risk == "read",
        })
    }

    fn emit(&mut self, run: &Run, status: &str) {
        self.tool.status = status.into();
        run.emit(AiEvent::Tool {
            tool: self.tool.clone(),
        });
    }

    async fn approve(&mut self, run: &Run) -> Result<(), JsError> {
        let choice = run
            .prompt(Prompt::Write, |request_id| AiEvent::Approve {
                request_id,
                tool: self.tool.clone(),
            })
            .await?;
        if choice != Answer::Approve(true) {
            self.emit(run, "denied");
            return Err(error("AI_ACCESS_DENIED", "Command declined"));
        }
        Ok(())
    }

    fn diff(&mut self, data: &Value) {
        if let Some(before) = data.get("before") {
            self.tool.before = Some(before.to_string());
        }
        if let Some(after) = data.get("after") {
            self.tool.after = Some(after.to_string());
        }
    }

    fn visible_key(&self, redactor: &Redactor) -> Option<String> {
        match self.argv[0].to_ascii_uppercase().as_str() {
            "GET" | "GETRANGE" | "STRLEN" | "TYPE" | "TTL" | "PTTL" | "JSON.GET" | "HGET"
            | "HMGET" | "HGETALL" | "LRANGE" | "SMEMBERS" | "ZRANGE" | "XRANGE" | "XREVRANGE"
            | "FERRIX.META" => {
                let key = self.argv.get(1)?;
                let probe = json!({"data":key});
                (redactor.result(&self.argv, &probe) == probe && redactor.text(key) == *key)
                    .then(|| key.clone())
            }
            _ => None,
        }
    }
}

fn forbidden() -> JsError {
    error("AI_TOOL_DENIED", "Invalid or prohibited tool call")
}

pub(super) struct Agent<'a> {
    pub run: &'a Run,
    pub targets: Targets,
    pub once: HashSet<String>,
    pub redactor: Redactor,
    pub budget: Budget,
}

impl Agent<'_> {
    fn target(&self, id: &str) -> Result<&AgentSession, JsError> {
        self.run.check()?;
        self.targets
            .get(id)
            .filter(|h| !h.is_closed())
            .ok_or_else(unbound)
    }

    pub async fn authorize(&mut self, id: &str) -> Result<(), JsError> {
        self.target(id)?;
        self.run.authorize(id, &mut self.once).await
    }

    pub async fn manual(&mut self, target: &str, argv: &[String]) -> Result<(), JsError> {
        let args = json!({"targetId":target, "argv":argv});
        let command = Command::parse("redis_command", &args, &self.redactor)?;
        self.dispatch(vec![command], true).await.map(|_| ())
    }

    pub async fn calls(
        &mut self,
        calls: &[transport::Call],
        routes: &Routes,
    ) -> Result<Vec<String>, JsError> {
        // Reject an unsafe batch before executing any of its commands.
        let commands = calls
            .iter()
            .map(|call| {
                let cmd = routes.command(call, &self.redactor)?;
                self.target(&cmd.tool.target_id)?;
                Ok(cmd)
            })
            .collect::<Result<Vec<_>, JsError>>()?;
        self.dispatch(commands, false).await
    }

    async fn dispatch(
        &mut self,
        mut commands: Vec<Command>,
        manual: bool,
    ) -> Result<Vec<String>, JsError> {
        let run = self.run;
        let mut results = Vec::with_capacity(commands.len());
        let mut pending = commands.as_mut_slice();
        while !pending.is_empty() {
            let count = batch_len(pending, self.budget.available());
            let (batch, rest) = pending.split_at_mut(count);
            pending = rest;
            for cmd in batch.iter_mut() {
                self.budget.reserve(run).await?;
                self.authorize(&cmd.tool.target_id).await?;
                cmd.emit(run, "pending");
            }
            self.budget.checkpoint(run).await?;
            if !batch[0].read {
                let cmd = &mut batch[0];
                results.push(self.write(cmd).await?);
                continue;
            }
            if manual {
                batch[0].approve(run).await?;
                self.budget.checkpoint(run).await?;
            }
            let start = Instant::now();
            for cmd in batch.iter_mut() {
                cmd.emit(run, "running");
            }
            // Borrowed futures are dropped together on cancellation. Detached
            // tasks must never outlive a revoked grant.
            let (a, b, c, d) = tokio::join!(
                self.read(batch.first()),
                self.read(batch.get(1)),
                self.read(batch.get(2)),
                self.read(batch.get(3)),
            );
            for (cmd, result) in batch.iter_mut().zip([a, b, c, d]) {
                let data = result.inspect_err(|_| cmd.emit(run, "error"))?;
                results.push(self.complete(cmd, data, start).await?);
            }
        }
        Ok(results)
    }

    async fn read(&self, cmd: Option<&Command>) -> Result<Option<Value>, JsError> {
        let Some(cmd) = cmd else { return Ok(None) };
        let session = self.target(&cmd.tool.target_id)?;
        let limit = self.budget.timeout().min(self.budget.remaining());
        let result = timeout(limit, session.read(&cmd.argv, self.budget.scan_count())).await;
        match result {
            Ok(Ok(value)) => Ok(Some(value)),
            Ok(Err(err)) => Err(tool_error(err)),
            Err(_) => Ok(None),
        }
    }

    async fn write(&mut self, cmd: &mut Command) -> Result<String, JsError> {
        let run = self.run;
        let start = Instant::now();
        let session = self.target(&cmd.tool.target_id)?;
        let limit = self.budget.timeout().min(self.budget.remaining());
        let prepared = match timeout(limit, session.prepare(&cmd.argv)).await {
            Ok(Ok(plan)) => plan,
            Ok(Err(err)) => {
                cmd.emit(run, "error");
                return Err(tool_error(err));
            }
            Err(_) => return self.complete(cmd, None, start).await,
        };
        let preparation_time = start.elapsed();
        let safe = self.redactor.result(&cmd.argv, prepared.diff());
        cmd.diff(&safe);
        if cmd.tool.before.is_none() {
            cmd.tool.before = Some(safe.to_string());
        }
        self.budget.checkpoint(run).await?;
        // The UI can only resolve this nonce. It cannot change the captured
        // target, argv or WATCH state, nor reuse the prepared command.
        cmd.approve(run).await?;
        self.budget.checkpoint(run).await?;
        self.target(&cmd.tool.target_id)?;
        let remaining = self.budget.timeout().saturating_sub(preparation_time);
        if remaining.is_zero() {
            drop(prepared);
            return self.complete(cmd, None, start).await;
        }
        cmd.emit(run, "running");
        run.writing(Some(cmd.tool.clone()));
        let result = timeout(remaining.min(self.budget.remaining()), prepared.execute()).await;
        match result {
            Err(_) => Err(error("WRITE_OUTCOME_UNKNOWN", "Redis write timed out")),
            Ok(Err(err)) if err.code() == Some("WRITE_OUTCOME_UNKNOWN") => Err(tool_error(err)),
            Ok(Err(err)) => {
                run.writing(None);
                cmd.emit(run, "error");
                Err(tool_error(err))
            }
            Ok(Ok(data)) => {
                run.writing(None);
                self.complete(cmd, Some(data), start).await
            }
        }
    }

    async fn complete(
        &mut self,
        cmd: &mut Command,
        data: Option<Value>,
        start: Instant,
    ) -> Result<String, JsError> {
        let run = self.run;
        cmd.tool.duration_ms = Some(start.elapsed().as_millis() as u64);
        let Some(data) = data else {
            cmd.emit(run, "error");
            let reason = if self.budget.remaining().is_zero() {
                "timeoutMs"
            } else {
                "toolTimeoutMs"
            };
            self.budget.pause(run, reason).await?;
            return Ok("Tool timed out. Do not repeat.".into());
        };
        let safe = self.redactor.result(&cmd.argv, &data);
        if cmd.read {
            cmd.tool.key = cmd.visible_key(&self.redactor);
        } else {
            cmd.diff(&safe);
            // A completed write remains visible even if the user cancels
            // instead of extending the result budget.
            cmd.emit(run, "done");
        }
        let mut text = safe.to_string();
        let truncated = self.budget.account(run, &mut text).await?;
        cmd.tool.truncated = Some(
            truncated
                || data
                    .get("truncated")
                    .and_then(Value::as_bool)
                    .unwrap_or(false),
        );
        cmd.tool.result = Some(text.clone());
        cmd.emit(run, "done");
        Ok(text)
    }
}

fn tool_error(err: JsError) -> JsError {
    error(err.code().unwrap_or("AI_TOOL_ERROR"), "Redis tool failed")
}

fn batch_len(commands: &[Command], available: usize) -> usize {
    commands
        .iter()
        .take(4.min(available))
        .take_while(|c| c.read)
        .count()
        .max(1)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn parse(argv: &[&str]) -> Result<Command, JsError> {
        Command::parse(
            "redis_command",
            &json!({"targetId":"t","argv":argv}),
            &Redactor::new(&[], &[], &[]),
        )
    }

    #[test]
    fn model_routes_reverse_order_to_native_approval_ids_without_rewriting_history() {
        let targets = ["local-left", "local-right"].map(|id| AiTarget {
            id: id.into(),
            ..Default::default()
        });
        let routes = Routes::new(&targets);
        let redactor = Redactor::new(&[], &[], &[]);
        let call = |id: &str| transport::Call {
            id: nonce(),
            name: "redis_command".into(),
            arguments: json!({"targetId":id,"argv":["SET","key","value"]}),
        };
        for (alias, native) in [("target-2", "local-right"), ("target-1", "local-left")] {
            let original = call(alias);
            let cmd = routes.command(&original, &redactor).unwrap();
            assert_eq!(cmd.tool.target_id, native);
            assert_eq!(cmd.argv, ["SET", "key", "value"]);
            assert_eq!(original.arguments["targetId"], alias);
        }
        for id in [
            "local-left",
            "target-0",
            "target-3",
            "target-01",
            "Target-1",
        ] {
            assert!(routes.command(&call(id), &redactor).is_err());
        }
    }

    #[test]
    fn reads_stop_at_four_budget_or_write_barriers() {
        let mut calls: Vec<_> = (0..5).map(|_| parse(&["GET", "test"]).unwrap()).collect();
        calls.push(parse(&["SET", "test", "ok"]).unwrap());
        calls.push(parse(&["GET", "test"]).unwrap());
        assert_eq!(batch_len(&calls, 20), 4);
        assert_eq!(batch_len(&calls, 2), 2);
        assert_eq!(batch_len(&calls[3..], 20), 2);
        assert_eq!(batch_len(&calls[5..], 20), 1);
        assert!(!calls[5].read);
    }

    #[test]
    fn only_redis_tools_are_recognized_and_unknown_requires_its_own_decision() {
        let redactor = Redactor::new(&[], &[], &[]);
        for name in ["shell", "http", "mcp", "redis_command_extra"] {
            assert!(Command::parse(name, &json!({}), &redactor).is_err());
        }
        assert!(parse(&["FLUSHALL"]).is_err());
        let unknown = parse(&["CUSTOM.OP", "k"]).unwrap();
        assert!(!unknown.read);
        assert_eq!(unknown.tool.risk.as_deref(), Some("unknown"));
        assert_ne!(unknown.tool.id, parse(&["CUSTOM.OP", "k"]).unwrap().tool.id);
        let sensitive = parse(&["HGET", "profile", "password"]).unwrap();
        assert!(sensitive.visible_key(&redactor).is_none());
        assert!(!sensitive.tool.command.contains("password"));
    }
}

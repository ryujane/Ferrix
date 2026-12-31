//! Reads finish independently. Writes are barriers and results always go
//! back in the provider's original call order.
use super::{budget::Budget, redis::tools, transport::ToolResult, *};
use futures_util::stream::{FuturesUnordered, StreamExt};
use serde_json::{Value, json};
use tokio::time::timeout;

/// Never reuse a target alias after switching, even for the same connection.
pub(super) struct Routes {
    entries: Vec<(String, String)>,
    issued: usize,
}

impl Routes {
    pub fn new(targets: &[AiTarget]) -> Self {
        Self {
            entries: targets
                .iter()
                .enumerate()
                .map(|(i, target)| (format!("target-{}", i + 1), target.id.clone()))
                .collect(),
            issued: targets.len(),
        }
    }

    fn replace(&mut self, target: &AiTarget) -> &str {
        self.issued += 1;
        self.entries.clear();
        self.entries
            .push((format!("target-{}", self.issued), target.id.clone()));
        &self.entries[0].0
    }

    pub fn aliases(&self) -> impl Iterator<Item = &str> {
        self.entries.iter().map(|(alias, _)| alias.as_str())
    }

    fn command(
        &self,
        invocation: tools::Invocation,
        redactor: &Redactor,
    ) -> Result<Command, JsError> {
        let mut cmd = Command::new(invocation, redactor)?;
        // Resolve exactly once, before any authorization, preview or dispatch.
        // Never fall back to a matching native ID for an unknown alias.
        let (_, id) = self
            .entries
            .iter()
            .find(|(alias, _)| alias == &cmd.tool.target_id)
            .ok_or_else(|| error("AI_TOOL_ARGUMENT", "Unknown or retired targetId. Use list_sessions to find the current target for the requested database."))?;
        cmd.tool.target_id.clone_from(id);
        Ok(cmd)
    }
}

enum Step<'a> {
    Redis(Command),
    ListSessions(&'a AiRequest, &'a Routes),
}

struct Command {
    argv: Vec<String>,
    tool: AiTool,
    read: bool,
}

impl Command {
    fn new(invocation: tools::Invocation, redactor: &Redactor) -> Result<Self, JsError> {
        let tools::Invocation {
            name,
            target_id,
            argv,
            risk,
        } = invocation;
        let risk = match risk {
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

    async fn approve(&self, run: &Run) -> Result<bool, JsError> {
        let choice = run
            .prompt(Prompt::Write, |request_id| AiEvent::Approve {
                request_id,
                tool: self.tool.clone(),
            })
            .await?;
        Ok(choice == Answer::Approve(true))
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
    error(
        "AI_TOOL_DENIED",
        "Redis policy blocked this command or its arguments",
    )
}

const READ_DECLINED: &str = "The user denied Redis access. The command did not run. Do not request access to this database again this turn. Continue with available information.";
const WRITE_DECLINED: &str = "The user declined the proposed command. It did not run. Do not propose further writes to this database this turn. Continue with available information.";

#[derive(Default)]
pub(super) struct Denials {
    reads: Vec<AgentSession>,
    writes: Vec<AgentSession>,
}

impl Denials {
    pub fn read_blocked(&self, session: &AgentSession) -> bool {
        self.reads.iter().any(|s| s.same_database(session))
    }
}

pub(super) struct Agent<'a> {
    pub run: &'a Run,
    pub targets: Targets,
    pub redactor: Redactor,
    pub budget: Budget,
    pub denials: Denials,
}

impl Agent<'_> {
    fn target(&self, id: &str) -> Result<&AgentSession, JsError> {
        self.run.check()?;
        self.targets
            .get(id)
            .map(|target| &target.session)
            .filter(|h| !h.is_closed())
            .ok_or_else(unbound)
    }

    fn write_blocked(&self, id: &str) -> Result<bool, JsError> {
        let session = self.target(id)?;
        Ok(self.denials.writes.iter().any(|s| s.same_database(session)))
    }

    pub async fn authorize(&mut self, id: &str) -> Result<bool, JsError> {
        let target = self.targets.get_mut(id).ok_or_else(unbound)?;
        if self.denials.read_blocked(&target.session) {
            return Ok(false);
        }
        let allowed = target.authorize(self.run, id).await?;
        if !allowed {
            self.denials.reads.push(target.session.clone());
        }
        Ok(allowed)
    }

    pub async fn manual(&mut self, target: &str, argv: &[String]) -> Result<(), JsError> {
        let invocation = tools::manual(target, argv).map_err(|_| forbidden())?;
        let command = Command::new(invocation, &self.redactor)?;
        self.dispatch(vec![Step::Redis(command)], true)
            .await
            .map(|_| ())
    }

    pub async fn calls(
        &mut self,
        request: &mut AiRequest,
        calls: &[transport::Call],
        routes: &mut Routes,
    ) -> Result<Vec<ToolResult>, JsError> {
        // Validate the whole turn under its original mode. A mode request
        // cannot authorize a sibling call, even with explicit confirmation.
        let mut steps = Vec::with_capacity(calls.len());
        for call in calls {
            match tools::resolve(&request.mode, &call.name, &call.arguments)? {
                tools::Operation::Redis(invocation) => {
                    let cmd = routes.command(invocation, &self.redactor)?;
                    self.target(&cmd.tool.target_id)?;
                    steps.push(Step::Redis(cmd));
                }
                tools::Operation::ListSessions => steps.push(Step::ListSessions(request, routes)),
                tools::Operation::SwitchConnection {
                    connection,
                    database,
                } => {
                    if calls.len() != 1 {
                        return Err(error(
                            "AI_TOOL_BATCH",
                            "Call switch_connection alone and wait for the new targetId",
                        ));
                    }
                    let result = self
                        .switch_connection(request, routes, connection, database)
                        .await?;
                    return Ok(vec![ToolResult::success(result)]);
                }
                tools::Operation::RequestAgentMode(reason) => {
                    if calls.len() != 1 {
                        return Err(error(
                            "AI_TOOL_BATCH",
                            "Call request_agent_mode alone and wait for the user's decision",
                        ));
                    }
                    return Ok(vec![ToolResult::success(
                        self.request_agent_mode(request, reason).await?,
                    )]);
                }
            }
        }
        self.dispatch(steps, false).await
    }

    async fn list_sessions(
        &mut self,
        request: &AiRequest,
        routes: &Routes,
    ) -> Result<String, JsError> {
        self.budget.reserve(self.run).await?;
        let mut sessions = Vec::with_capacity(request.targets.len());
        let mut local = Vec::new();
        for (target, alias) in request.targets.iter().zip(routes.aliases()) {
            self.target(&target.id)?;
            let index = request
                .connections
                .iter()
                .position(|c| c.id == target.connection_id)
                .ok_or_else(unbound)?;
            let name = self.redactor.text(&target.name);
            local.push(format!("{alias} · {name} · DB {}", target.database));
            sessions.push(json!({
                "connection": format!("connection-{}", index + 1),
                "connectionName": name,
                "database": target.database,
                "targetId": alias,
                "readAuthorized": self.targets[&target.id].authorized() && !self.denials.read_blocked(&self.targets[&target.id].session)
            }));
        }
        for (index, c) in request.connections.iter().enumerate() {
            if request.targets.iter().any(|t| t.connection_id == c.id) {
                continue;
            }
            let alias = format!("connection-{}", index + 1);
            let name = self.redactor.text(&c.name);
            local.push(format!("{alias} · {name}"));
            sessions.push(json!({"connection": alias, "connectionName": name}));
        }
        let mut result = json!({"mode":request.mode,"sessions":sessions}).to_string();
        let truncated = self.budget.account(self.run, &mut result).await?;
        self.run.emit(AiEvent::Tool {
            tool: AiTool {
                id: nonce(),
                name: tools::LIST_SESSIONS.into(),
                status: "done".into(),
                result: Some(local.join("\n")),
                truncated: Some(truncated),
                ..Default::default()
            },
        });
        Ok(result)
    }

    async fn switch_connection(
        &mut self,
        request: &mut AiRequest,
        routes: &mut Routes,
        connection: &str,
        database: Option<u32>,
    ) -> Result<String, JsError> {
        let c = connection
            .strip_prefix("connection-")
            .filter(|n| matches!(n.as_bytes().first(), Some(b'1'..=b'9')))
            .and_then(|n| n.parse::<usize>().ok())
            .and_then(|index| request.connections.get(index - 1))
            .ok_or_else(|| {
                error(
                    "AI_TOOL_ARGUMENT",
                    "switch_connection: use a connection alias returned by list_sessions",
                )
            })?;
        let database = database.unwrap_or(c.database);
        if c.cluster && database != 0 {
            return Err(error(
                "AI_TOOL_DENIED",
                "switch_connection: Redis Cluster supports only DB 0",
            ));
        }
        let target = AiTarget {
            id: nonce(),
            connection_id: c.id.clone(),
            name: c.name.clone(),
            generation: c.generation.clone(),
            database,
        };
        self.budget.reserve(self.run).await?;
        self.run
            .prompt(Prompt::Binding, |binding_id| AiEvent::BindTarget {
                binding_id,
                target: target.clone(),
            })
            .await?;
        REGISTRY
            .lock()
            .unwrap()
            .switch_target(self.run, &mut self.targets, &target)?;
        let alias = routes.replace(&target);
        let name = self.redactor.text(&target.name);
        request.targets = vec![target];
        self.run.emit(AiEvent::TargetSwitched);
        let mut result = json!({
            "changed":true, "connection":connection, "database":database,
            "targetId":alias, "readAuthorized":false, "previousTargetsRemoved":true
        })
        .to_string();
        let truncated = self.budget.account(self.run, &mut result).await?;
        self.run.emit(AiEvent::Tool {
            tool: AiTool {
                id: nonce(),
                name: tools::SWITCH_CONNECTION.into(),
                status: "done".into(),
                result: Some(format!("{name} · DB {database}")),
                truncated: Some(truncated),
                ..Default::default()
            },
        });
        Ok(result)
    }

    async fn request_agent_mode(
        &mut self,
        request: &mut AiRequest,
        reason: &str,
    ) -> Result<String, JsError> {
        let run = self.run;
        self.budget.reserve(run).await?;
        let answer = run
            .prompt(Prompt::AgentMode, |request_id| AiEvent::AgentMode {
                request_id,
                reason: self.redactor.text(reason),
            })
            .await?;
        let accepted = answer == Answer::EnableAgent;
        if accepted {
            for target in self.targets.values_mut() {
                target.clear_grants();
            }
            request.mode = "agent".into();
            run.emit(AiEvent::AgentModeEnabled);
        }
        let mut result =
            json!({"mode":request.mode,"changed":accepted,"commandApproved":false}).to_string();
        let truncated = self.budget.account(run, &mut result).await?;
        run.emit(AiEvent::Tool {
            tool: AiTool {
                id: nonce(),
                name: tools::REQUEST_AGENT_MODE.into(),
                status: if accepted { "done" } else { "denied" }.into(),
                result: Some(result.clone()),
                truncated: Some(truncated),
                ..Default::default()
            },
        });
        Ok(result)
    }

    // Only pass local diagnostics here. Redis server messages can echo values.
    async fn failure(&mut self, code: &str, detail: &str) -> Result<ToolResult, JsError> {
        let mut content = json!({"error": detail, "code": code}).to_string();
        self.budget.account(self.run, &mut content).await?;
        Ok(ToolResult {
            content,
            is_error: true,
        })
    }

    pub async fn reject_batch(
        &mut self,
        count: usize,
        cause: &JsError,
    ) -> Result<Vec<ToolResult>, JsError> {
        let detail = format!("No call in this batch ran. {}", cause.message());
        let mut results = Vec::with_capacity(count);
        for _ in 0..count {
            self.budget.reserve(self.run).await?;
            results.push(
                self.failure(cause.code().unwrap_or("AI_TOOL_ERROR"), &detail)
                    .await?,
            );
        }
        Ok(results)
    }

    async fn declined(
        &mut self,
        cmd: &mut Command,
        manual: bool,
        detail: &str,
    ) -> Result<ToolResult, JsError> {
        cmd.emit(self.run, "denied");
        if manual {
            return Err(error("AI_ACCESS_DENIED", detail));
        }
        self.failure("AI_ACCESS_DENIED", detail).await
    }

    async fn command_failure(
        &mut self,
        cmd: &mut Command,
        cause: JsError,
        manual: bool,
    ) -> Result<ToolResult, JsError> {
        cmd.tool.result = Some(cause.message().into());
        cmd.emit(self.run, "error");
        if manual
            || matches!(
                cause.code(),
                Some("SESSION_CLOSED" | "WRITE_OUTCOME_UNKNOWN")
            )
        {
            return Err(cause);
        }
        self.failure(cause.code().unwrap_or("AI_TOOL_ERROR"), cause.message())
            .await
    }

    async fn dispatch(
        &mut self,
        steps: Vec<Step<'_>>,
        manual: bool,
    ) -> Result<Vec<ToolResult>, JsError> {
        let run = self.run;
        const PARALLEL_READS: usize = 4;
        let mut results = vec![ToolResult::default(); steps.len()];
        let mut failed = false;
        let mut pending = steps.into_iter().enumerate().peekable();
        let mut reads = FuturesUnordered::new();
        loop {
            // Gather initial grants before polling any reads. When refilling,
            // drain active work before asking for a new grant or call budget.
            let starting = reads.is_empty();
            while !failed && reads.len() < PARALLEL_READS {
                let Some((_, next)) = pending.peek() else {
                    break;
                };
                if !reads.is_empty() {
                    let Step::Redis(cmd) = next else { break };
                    if !cmd.read
                        || self.budget.available() == 0
                        || self.budget.remaining().is_zero()
                        || (!starting && !self.targets[&cmd.tool.target_id].authorized())
                    {
                        break;
                    }
                }
                let (index, step) = pending.next().unwrap();
                let mut cmd = match step {
                    Step::Redis(cmd) => cmd,
                    Step::ListSessions(request, routes) => {
                        results[index] =
                            ToolResult::success(self.list_sessions(request, routes).await?);
                        continue;
                    }
                };
                self.budget.reserve(run).await?;
                let id = &cmd.tool.target_id;
                if !cmd.read && !self.denials.writes.is_empty() && self.write_blocked(id)? {
                    results[index] = self.declined(&mut cmd, manual, WRITE_DECLINED).await?;
                    failed = true;
                    break;
                }
                if !self.authorize(id).await? {
                    results[index] = self.declined(&mut cmd, manual, READ_DECLINED).await?;
                    failed = true;
                    break;
                }
                cmd.emit(run, "pending");
                if manual && cmd.read && !cmd.approve(run).await? {
                    cmd.emit(run, "denied");
                    return Err(error("AI_ACCESS_DENIED", "Command declined"));
                }
                self.budget.checkpoint(run).await?;
                if !cmd.read {
                    results[index] = self.write(&mut cmd, manual).await?;
                    failed = results[index].is_error;
                    continue;
                }
                let work = self
                    .target(&cmd.tool.target_id)?
                    .read(&cmd.argv, self.budget.scan_count());
                let limit = self.budget.timeout().min(self.budget.remaining());
                reads.push(async move {
                    cmd.emit(run, "running");
                    let start = Instant::now();
                    let result = timeout(limit, work)
                        .await
                        .ok()
                        .transpose()
                        .map_err(tool_error);
                    (index, cmd, start, result)
                });
            }
            let Some((index, mut cmd, start, result)) = reads.next().await else {
                break;
            };
            results[index] = match result {
                Ok(data) => self.complete(&mut cmd, data, start, manual).await?,
                Err(err) => self.command_failure(&mut cmd, err, manual).await?,
            };
            failed |= results[index].is_error;
        }
        // Drain in-flight reads, but do not start later work (especially writes)
        // on the assumption that a failed prerequisite succeeded.
        for (index, _) in pending {
            self.budget.reserve(run).await?;
            results[index] = self
                .failure(
                    "AI_TOOL_SKIPPED",
                    "Not executed because an earlier call failed.",
                )
                .await?;
        }
        Ok(results)
    }

    async fn write(&mut self, cmd: &mut Command, manual: bool) -> Result<ToolResult, JsError> {
        let run = self.run;
        let start = Instant::now();
        let session = self.target(&cmd.tool.target_id)?;
        let limit = self.budget.timeout().min(self.budget.remaining());
        let prepared = match timeout(limit, session.prepare(&cmd.argv)).await {
            Ok(Ok(plan)) => plan,
            Ok(Err(err)) => return self.command_failure(cmd, tool_error(err), manual).await,
            Err(_) => return self.complete(cmd, None, start, manual).await,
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
        if !cmd.approve(run).await? {
            drop(prepared);
            self.denials
                .writes
                .push(self.targets[&cmd.tool.target_id].session.clone());
            return self.declined(cmd, manual, WRITE_DECLINED).await;
        }
        self.budget.checkpoint(run).await?;
        self.target(&cmd.tool.target_id)?;
        let remaining = self.budget.timeout().saturating_sub(preparation_time);
        if remaining.is_zero() {
            drop(prepared);
            return self.complete(cmd, None, start, manual).await;
        }
        cmd.emit(run, "running");
        run.writing(Some(cmd.tool.clone()));
        let result = timeout(remaining.min(self.budget.remaining()), prepared.execute()).await;
        match result {
            Err(_) => Err(error("WRITE_OUTCOME_UNKNOWN", "Redis write timed out")),
            Ok(Err(err)) if err.code() == Some("WRITE_OUTCOME_UNKNOWN") => Err(tool_error(err)),
            Ok(Err(err)) => {
                run.writing(None);
                self.command_failure(cmd, tool_error(err), manual).await
            }
            Ok(Ok(data)) => {
                run.writing(None);
                self.complete(cmd, Some(data), start, manual).await
            }
        }
    }

    async fn complete(
        &mut self,
        cmd: &mut Command,
        data: Option<Value>,
        start: Instant,
        manual: bool,
    ) -> Result<ToolResult, JsError> {
        let run = self.run;
        cmd.tool.duration_ms = Some(start.elapsed().as_millis() as u64);
        let Some(data) = data else {
            return self
                .command_failure(
                    cmd,
                    error(
                        "TIMEOUT",
                        "Tool timed out. Narrow the request or explain the timeout.",
                    ),
                    manual,
                )
                .await;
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
        Ok(ToolResult::success(text))
    }
}

fn tool_error(err: JsError) -> JsError {
    let code = err.code().unwrap_or("AI_TOOL_ERROR");
    let detail = match code {
        "WRONG_TYPE" => "Redis key type mismatch. Inspect the key type before choosing a command.",
        "CROSS_SLOT" => "Redis Cluster requires keys in the same hash slot.",
        "WRITE_CONFLICT" => {
            "The key changed after preview. Inspect the new state before proposing another change."
        }
        "PERMISSION_DENIED" | "AUTHENTICATION_FAILED" => {
            "Redis denied access. Do not retry or bypass permissions."
        }
        "TOOL_LIMIT" => "The result or preview exceeded the allowed size. Narrow the request.",
        "SERVER_ERROR" => {
            "Redis rejected the command. Check its syntax, arguments and server support."
        }
        "TIMEOUT" => "Redis timed out. Narrow the request or explain the timeout.",
        "CONNECTION_FAILED" | "SESSION_CLOSED" => "Redis connection unavailable.",
        _ => "Redis tool failed. Explain the limitation if no safe alternative is available.",
    };
    error(code, detail)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn parse(argv: &[&str]) -> Result<Command, JsError> {
        let argv = argv.iter().copied().map(String::from).collect::<Vec<_>>();
        Command::new(tools::manual("t", &argv)?, &Redactor::new(&[], &[], &[]))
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
            name: "redis_write".into(),
            arguments: json!({"targetId":id,"argv":["SET","key","value"]}),
        };
        let route = |call: &transport::Call| {
            let tools::Operation::Redis(invocation) =
                tools::resolve("agent", &call.name, &call.arguments).unwrap()
            else {
                unreachable!()
            };
            routes.command(invocation, &redactor)
        };
        for (alias, native) in [("target-2", "local-right"), ("target-1", "local-left")] {
            let original = call(alias);
            let cmd = route(&original).unwrap();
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
            assert!(route(&call(id)).is_err());
        }
    }

    #[test]
    fn manual_commands_preserve_risk_and_redaction() {
        let redactor = Redactor::new(&[], &[], &[]);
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

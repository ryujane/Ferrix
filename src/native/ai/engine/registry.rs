//! Runtime authority never enters a serialized session. A binding owns its
//! grants, so replacing even an identically named Session loses all authority.
use super::*;
use std::collections::{HashMap, HashSet};
use std::sync::{LazyLock, Mutex};
use std::time::Instant;
use tokio::sync::oneshot;
use uuid::Uuid;

pub(super) static REGISTRY: LazyLock<Mutex<Registry>> = LazyLock::new(Default::default);

#[derive(Default)]
pub(super) struct Registry {
    bindings: HashMap<(String, String), Binding>,
    runs: HashMap<String, Arc<Run>>,
    probes: HashMap<String, (String, CancellationToken)>,
}

struct Binding {
    target: AiTarget,
    session: AgentSession,
    providers: HashSet<String>,
    stop: CancellationToken,
}

impl Drop for Binding {
    fn drop(&mut self) {
        self.stop.cancel();
    }
}

pub(super) type Targets = HashMap<String, AgentSession>;

impl Registry {
    pub fn bind(
        &mut self,
        session: String,
        target: AiTarget,
        handle: AgentSession,
    ) -> Result<(), JsError> {
        let key = (session, target.id.clone());
        let stop = CancellationToken::new();
        let worker = runtime()?;
        self.revoke(&key);
        self.bindings.insert(
            key.clone(),
            Binding {
                target,
                session: handle.clone(),
                providers: HashSet::new(),
                stop: stop.clone(),
            },
        );
        worker.spawn(async move {
            tokio::select! {
                _ = stop.cancelled() => (),
                _ = handle.closed() => {
                    let mut registry = REGISTRY.lock().unwrap();
                    // A replacement may have won the race with disconnect.
                    if !stop.is_cancelled() {
                        registry.unbind(&key);
                    }
                }
            }
        });
        Ok(())
    }

    pub fn revoke(&mut self, key: &(String, String)) {
        if let Some(binding) = self.bindings.get_mut(key) {
            binding.providers.clear();
            self.stop_session(&key.0);
        }
    }

    pub fn unbind(&mut self, key: &(String, String)) {
        if self.bindings.remove(key).is_some() {
            self.stop_session(&key.0);
        }
    }

    fn stop_session(&self, session: &str) {
        for run in self.runs.values().filter(|r| r.session == session) {
            run.cancel.cancel();
        }
    }

    pub fn release(&mut self, session: &str) {
        self.stop_session(session);
        self.bindings.retain(|(id, _), _| id != session);
    }

    pub fn invalidate(&mut self, provider: Option<&str>) {
        for run in self.runs.values() {
            if provider.is_none_or(|p| p == run.provider) {
                run.cancel.cancel();
            }
        }
        for (id, token) in self.probes.values() {
            if provider.is_none_or(|p| p == id) {
                token.cancel();
            }
        }
        if let Some(id) = provider {
            for binding in self.bindings.values_mut() {
                binding.providers.remove(id);
            }
        } else {
            self.bindings.clear();
        }
    }

    pub fn register(&mut self, request: &AiRequest) -> Result<(Arc<Run>, Targets), JsError> {
        self.runs.retain(|_, run| !run.expired());
        let mut active = self.runs.values().filter(|run| !run.finished());
        if active.clone().count() >= 3 || active.any(|run| run.session == request.session_id) {
            return Err(error(
                "AI_BUSY",
                "Conversation is running or concurrency limit reached",
            ));
        }
        let mut targets = Targets::new();
        for target in &request.targets {
            let key = (request.session_id.clone(), target.id.clone());
            let binding = self.bindings.get(&key).ok_or_else(unbound)?;
            let bound = &binding.target;
            if bound.connection_id != target.connection_id
                || bound.database != target.database
                || bound.generation != target.generation
                || bound.name != target.name
                || binding.session.is_closed()
                || targets
                    .insert(target.id.clone(), binding.session.clone())
                    .is_some()
            {
                return Err(unbound());
            }
        }
        let run = Arc::new(Run::new(&request.session_id, &request.provider_id));
        self.runs.insert(run.id.clone(), run.clone());
        Ok((run, targets))
    }

    pub fn get(&self, id: &str) -> Result<&Arc<Run>, JsError> {
        self.runs.get(id).ok_or_else(stale)
    }

    pub fn poll(&mut self, id: &str) -> Result<String, JsError> {
        let (events, finished) = self.get(id)?.drain();
        if finished {
            self.runs.remove(id);
        }
        encode(&events)
    }

    fn grant(&mut self, run: &Run, target: &str, remember: bool) -> Result<bool, JsError> {
        // Invalidation and granting take the same lock. A response queued
        // before revocation cannot put a grant back on a replacement handle.
        run.check()?;
        let key = (run.session.clone(), target.to_owned());
        let binding = self.bindings.get_mut(&key).ok_or_else(unbound)?;
        if binding.session.is_closed() {
            return Err(unbound());
        }
        if remember {
            binding.providers.insert(run.provider.clone());
        }
        Ok(binding.providers.contains(&run.provider))
    }
}

pub(super) struct Probe {
    id: String,
    pub token: CancellationToken,
}

impl Probe {
    pub fn register(provider: &str) -> Self {
        let id = nonce();
        let token = CancellationToken::new();
        REGISTRY
            .lock()
            .unwrap()
            .probes
            .insert(id.clone(), (provider.into(), token.clone()));
        Self { id, token }
    }
}

impl Drop for Probe {
    fn drop(&mut self) {
        self.token.cancel();
        REGISTRY.lock().unwrap().probes.remove(&self.id);
    }
}

pub(super) fn nonce() -> String {
    Uuid::new_v4().to_string()
}

pub(super) fn unbound() -> JsError {
    error(
        "AI_TARGET_UNAVAILABLE",
        "Redis target is not bound or has disconnected",
    )
}

fn stale() -> JsError {
    error("AI_STALE_REQUEST", "This request is no longer pending")
}

#[derive(PartialEq, Eq)]
pub(super) enum Answer {
    Once,
    Session,
    Deny,
    Approve(bool),
    Resume,
}

#[derive(Clone, Copy)]
pub(super) enum Prompt {
    Read,
    History,
    Write,
    Budget,
}

impl Prompt {
    fn accepts(self, answer: &Answer) -> bool {
        matches!(
            (self, answer),
            (Self::Read, Answer::Once | Answer::Session | Answer::Deny)
                | (Self::History, Answer::Once | Answer::Deny)
                | (Self::Write, Answer::Approve(_))
                | (Self::Budget, Answer::Resume)
        )
    }
}

struct Pending {
    id: String,
    prompt: Prompt,
    tx: oneshot::Sender<Answer>,
}

#[derive(Default)]
struct Mailbox {
    events: Vec<AiEvent>,
    pending: Option<Pending>,
    writing: Option<AiTool>,
    end: Option<Instant>,
}

pub(super) struct Run {
    pub id: String,
    pub session: String,
    pub provider: String,
    pub cancel: CancellationToken,
    mailbox: Mutex<Mailbox>,
}

impl Run {
    fn new(session: &str, provider: &str) -> Self {
        Self {
            id: nonce(),
            session: session.into(),
            provider: provider.into(),
            cancel: CancellationToken::new(),
            mailbox: Mutex::default(),
        }
    }

    pub fn check(&self) -> Result<(), JsError> {
        if self.cancel.is_cancelled() {
            Err(stale())
        } else {
            Ok(())
        }
    }

    fn finished(&self) -> bool {
        self.mailbox.lock().unwrap().end.is_some()
    }

    fn expired(&self) -> bool {
        self.mailbox
            .lock()
            .unwrap()
            .end
            .is_some_and(|t| t.elapsed() > Duration::from_secs(300))
    }

    fn drain(&self) -> (Vec<AiEvent>, bool) {
        let mut mailbox = self.mailbox.lock().unwrap();
        (std::mem::take(&mut mailbox.events), mailbox.end.is_some())
    }

    pub fn emit(&self, event: AiEvent) {
        let mut mailbox = self.mailbox.lock().unwrap();
        if self.cancel.is_cancelled() || mailbox.end.is_some() {
            return;
        }
        match (mailbox.events.last_mut(), &event) {
            (Some(AiEvent::Delta { text }), AiEvent::Delta { text: more })
            | (Some(AiEvent::Reasoning { text }), AiEvent::Reasoning { text: more }) => {
                text.push_str(more)
            }
            _ => mailbox.events.push(event),
        }
    }

    pub fn writing(&self, tool: Option<AiTool>) {
        self.mailbox.lock().unwrap().writing = tool;
    }

    pub fn finish(&self, result: Result<(), JsError>) {
        let mut mailbox = self.mailbox.lock().unwrap();
        mailbox.pending = None;
        let terminal = if let Some(mut tool) = mailbox.writing.take() {
            tool.status = "unknown".into();
            mailbox.events.push(AiEvent::Tool { tool });
            AiEvent::Error {
                code: "WRITE_OUTCOME_UNKNOWN".into(),
                message: "Write may have executed. Verify Redis before retrying.".into(),
            }
        } else if self.cancel.is_cancelled() {
            AiEvent::Cancelled
        } else if let Err(err) = result {
            AiEvent::Error {
                code: err.code().unwrap_or("AI_ERROR").into(),
                message: err.message().into(),
            }
        } else {
            AiEvent::Done
        };
        mailbox.events.push(terminal);
        mailbox.end = Some(Instant::now());
    }

    pub fn answer(&self, id: &str, answer: Answer) -> Result<(), JsError> {
        let mut mailbox = self.mailbox.lock().unwrap();
        self.check()?;
        if !mailbox
            .pending
            .as_ref()
            .is_some_and(|p| p.id == id && p.prompt.accepts(&answer))
        {
            return Err(stale());
        }
        mailbox
            .pending
            .take()
            .unwrap()
            .tx
            .send(answer)
            .map_err(|_| stale())
    }

    pub async fn prompt(
        &self,
        prompt: Prompt,
        make: impl FnOnce(String) -> AiEvent,
    ) -> Result<Answer, JsError> {
        let (tx, rx) = oneshot::channel();
        {
            let mut mailbox = self.mailbox.lock().unwrap();
            self.check()?;
            if mailbox.pending.is_some() || mailbox.end.is_some() {
                return Err(stale());
            }
            let id = nonce();
            mailbox.events.push(make(id.clone()));
            mailbox.pending = Some(Pending { id, prompt, tx });
        }
        let answer = tokio::time::timeout(Duration::from_secs(180), rx)
            .await
            .map_err(|_| error("AI_PROMPT_TIMEOUT", "Confirmation expired"))?
            .map_err(|_| stale())?;
        self.check()?;
        Ok(answer)
    }

    pub async fn authorize(&self, target: &str, once: &mut HashSet<String>) -> Result<(), JsError> {
        if once.contains(target) || REGISTRY.lock().unwrap().grant(self, target, false)? {
            return self.check();
        }
        let choice = self
            .prompt(Prompt::Read, |request_id| AiEvent::Authorize {
                request_id,
                target_id: target.into(),
            })
            .await?;
        match choice {
            Answer::Session => {
                REGISTRY.lock().unwrap().grant(self, target, true)?;
            }
            Answer::Once => {
                once.insert(target.into());
            }
            _ => return Err(error("AI_ACCESS_DENIED", "Redis access denied")),
        }
        Ok(())
    }
}

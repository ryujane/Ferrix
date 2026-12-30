use super::*;
use tokio::time::Instant;

/// A continuation replenishes one window. It never rewinds an iterator,
/// resubmits an HTTP request or re-executes a Redis command.
pub(super) struct Budget {
    limits: AiBudget,
    deadline: Instant,
    calls: u32,
    bytes: usize,
}

impl Budget {
    pub fn new(limits: AiBudget) -> Result<Self, JsError> {
        if [
            limits.max_tools,
            limits.max_bytes,
            limits.scan_count,
            limits.tool_timeout_ms,
            limits.timeout_ms,
        ]
        .contains(&0)
        {
            return Err(invalid());
        }
        Ok(Self {
            deadline: Instant::now() + Duration::from_millis(limits.timeout_ms.into()),
            limits,
            calls: 0,
            bytes: 0,
        })
    }

    pub async fn pause(&mut self, run: &Run, reason: &str) -> Result<(), JsError> {
        run.prompt(Prompt::Budget, |request_id| AiEvent::Budget {
            request_id,
            reason: reason.into(),
        })
        .await?;
        *self = Self::new(self.limits.clone())?;
        Ok(())
    }

    pub async fn checkpoint(&mut self, run: &Run) -> Result<(), JsError> {
        run.check()?;
        if Instant::now() >= self.deadline {
            self.pause(run, "timeoutMs").await?;
        }
        Ok(())
    }

    pub async fn model<T>(
        &mut self,
        run: &Run,
        work: impl Future<Output = Result<T, JsError>>,
    ) -> Result<T, JsError> {
        tokio::pin!(work);
        loop {
            self.checkpoint(run).await?;
            tokio::select! {
                biased;
                _ = tokio::time::sleep_until(self.deadline) => self.pause(run, "timeoutMs").await?,
                result = &mut work => return result,
            }
        }
    }

    pub fn available(&self) -> usize {
        (self.limits.max_tools - self.calls) as usize
    }

    pub async fn reserve(&mut self, run: &Run) -> Result<(), JsError> {
        self.checkpoint(run).await?;
        if self.available() == 0 {
            self.pause(run, "maxTools").await?;
        }
        self.calls += 1;
        Ok(())
    }

    pub fn scan_count(&self) -> u32 {
        self.limits.scan_count
    }

    pub fn timeout(&self) -> Duration {
        Duration::from_millis(self.limits.tool_timeout_ms.into())
    }

    pub fn remaining(&self) -> Duration {
        self.deadline.saturating_duration_since(Instant::now())
    }

    pub async fn account(&mut self, run: &Run, text: &mut String) -> Result<bool, JsError> {
        let max = self.limits.max_bytes as usize;
        if self.bytes.saturating_add(text.len()) > max {
            self.pause(run, "maxBytes").await?;
        }
        let truncated = text.len() > max;
        if truncated {
            const SUFFIX: &str = "…[truncated]";
            let end = text.floor_char_boundary(max.saturating_sub(SUFFIX.len()));
            text.truncate(end);
            if max >= SUFFIX.len() {
                text.push_str(SUFFIX);
            }
        }
        self.bytes += text.len();
        Ok(truncated)
    }
}

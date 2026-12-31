//! A provider may echo request headers. Do not let a credential cross into
//! TS, even when split across consecutive SSE frames or model steps.
use super::*;

pub(super) fn values(secret: &AiSecret) -> impl Iterator<Item = &String> {
    secret
        .api_key
        .iter()
        .chain(&secret.proxy_password)
        .chain(secret.headers.iter().flat_map(|headers| headers.values()))
        .filter(|s| !s.is_empty())
}

pub(crate) fn check_id(id: &str, secret: &AiSecret) -> Result<(), JsError> {
    if values(secret).any(|s| id == s || s.len() >= 8 && id.contains(s)) {
        return Err(invalid());
    }
    Ok(())
}

#[derive(Default)]
pub(super) struct Output {
    text: Zeroizing<String>,
    summary: Zeroizing<String>,
}

impl Output {
    pub fn push(&mut self, run: &Run, secret: &AiSecret, delta: transport::Delta) {
        let (pending, chunk, reasoning) = match delta {
            transport::Delta::Text(s) => (&mut self.text, s, false),
            transport::Delta::Summary(s) => (&mut self.summary, s, true),
        };
        pending.push_str(&chunk);
        // Only retain a suffix that might be the beginning of a credential.
        let mut end = pending.len();
        for value in values(secret) {
            if pending.contains(value) {
                **pending = pending.replace(value, "[REDACTED]");
                end = pending.len();
            }
        }
        for value in values(secret) {
            let start = pending.ceil_char_boundary(pending.len().saturating_sub(value.len() - 1));
            if let Some((offset, _)) = pending[start..]
                .char_indices()
                .find(|(i, _)| value.starts_with(&pending[start + i..]))
            {
                end = end.min(start + offset);
            }
        }
        if end > 0 {
            publish(run, pending.drain(..end).collect(), reasoning);
        }
    }

    pub fn finish(self, run: &Run) {
        publish(run, self.text.to_string(), false);
        publish(run, self.summary.to_string(), true);
    }
}

fn publish(run: &Run, text: String, reasoning: bool) {
    if !text.is_empty() {
        run.emit(if reasoning {
            AiEvent::Reasoning { text }
        } else {
            AiEvent::Delta { text }
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn credentials_split_across_deltas_do_not_enter_history() {
        let mut registry = registry::Registry::default();
        let run = registry.register(&AiRequest::default()).unwrap().0;
        let secret = AiSecret {
            api_key: Some("synthetic-key".into()),
            headers: None,
            proxy_password: None,
        };
        let mut output = Output::default();
        output.push(
            &run,
            &secret,
            transport::Delta::Text("前缀 synthetic-".into()),
        );
        output.push(&run, &secret, transport::Delta::Summary("safe".into()));
        let first = encode(&run.next_events().await.0).unwrap();
        assert!(!first.contains("synthetic"));
        output.push(&run, &secret, transport::Delta::Text("key 后缀".into()));
        output.finish(&run);
        let last = encode(&run.next_events().await.0).unwrap();
        assert!(last.contains("[REDACTED] 后缀") && !last.contains("key"));
        assert!(check_id("name-synthetic-key", &secret).is_err());
    }
}

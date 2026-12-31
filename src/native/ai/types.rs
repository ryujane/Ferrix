//! Shared JSON boundary with src/data/ai/contract.ts.
//! Durations and timestamps use milliseconds. Live authority is never persisted.

use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use zeroize::Zeroize;

#[derive(Clone, PartialEq, Deserialize, Debug, Serialize, Default)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct AiParameters {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stream: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub thinking_budget: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub temperature: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub top_p: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub max_tokens: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reasoning_effort: Option<String>,
}

#[derive(Clone, PartialEq, Deserialize, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum ModelField {
    ContextWindow,
    MaxTokens,
    InputPrice,
    OutputPrice,
    CachedPrice,
    CacheWritePrice,
    Vision,
    Tools,
    Reasoning,
    ImageOutput,
    Embedding,
    SupportedEfforts,
}

#[derive(Clone, PartialEq, Deserialize, Debug, Serialize, Default)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct AiModel {
    pub id: String,
    pub name: String,
    pub enabled: bool,
    pub vision: String,
    pub tools: String,
    pub reasoning: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub image_output: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub embedding: Option<bool>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub supported_efforts: Vec<String>,
    // Missing on older records. An empty list means all discovered fields can refresh.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub manual_fields: Option<Vec<ModelField>>,
    pub context_window: u32,
    pub max_tokens: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub input_price: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub output_price: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cached_price: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cache_write_price: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stream: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub thinking_budget: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub temperature: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub top_p: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reasoning_effort: Option<String>,
}

#[derive(Clone, PartialEq, Deserialize, Debug, Serialize, Default)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct AiProxy {
    pub kind: String,
    pub host: String,
    pub port: u16,
    pub username: String,
    pub has_password: bool,
}

#[derive(Clone, PartialEq, Deserialize, Debug, Serialize, Default)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct AiProvider {
    pub id: String,
    pub name: String,
    pub protocol: String,
    pub base_url: String,
    pub full_url: bool,
    pub auth: String,
    pub enabled: bool,
    pub models: Vec<AiModel>,
    pub headers: Vec<String>,
    pub has_api_key: bool,
    pub proxy: AiProxy,
    pub timeout_ms: u32,
    pub stream: bool,
}

#[derive(Clone, PartialEq, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct AiSecret {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub api_key: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub headers: Option<HashMap<String, String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub proxy_password: Option<String>,
}

#[derive(Clone, PartialEq, Deserialize, Default)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct AiProviderInput {
    pub provider: AiProvider,
    pub secret: Option<AiSecret>,
}

#[derive(Clone, PartialEq, Deserialize, Debug, Serialize, Default)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct AiTemplate {
    pub id: String,
    pub name: String,
    pub content: String,
}

#[derive(Clone, PartialEq, Deserialize, Debug, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct AiBudget {
    pub max_tools: u32,
    pub max_bytes: u32,
    pub scan_count: u32,
    pub tool_timeout_ms: u32,
    pub timeout_ms: u32,
}

#[derive(Clone, PartialEq, Deserialize, Debug, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct AiPreferences {
    pub provider_id: String,
    pub model: String,
    pub language: String,
    pub instructions: String,
    pub templates: Vec<AiTemplate>,
    // Older databases and v1 exports contain this key. Never apply or re-export it.
    #[serde(
        default,
        rename = "parameters",
        skip_serializing,
        deserialize_with = "discard_parameters"
    )]
    pub legacy_parameters: (),
    pub auto_title: bool,
    pub auto_compact: bool,
    pub history_days: u32,
    pub budget: AiBudget,
    pub redact_fields: Vec<String>,
    pub redact_keys: Vec<String>,
}

#[derive(Clone, PartialEq, Deserialize, Debug, Serialize, Default)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct AiUsage {
    pub input_tokens: u64,
    pub output_tokens: u64,
    pub cached_tokens: u64,
    pub cache_write_tokens: u64,
    pub reasoning_tokens: u64,
}

#[derive(Clone, PartialEq, Deserialize, Debug, Serialize, Default)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct AiStats {
    pub provider_id: String,
    pub model: String,
    pub period: String,
    pub requests: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub usage: Option<AiUsage>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cost: Option<f64>,
}

#[derive(Clone, PartialEq, Deserialize, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AiUsagePoint {
    pub period: String,
    pub bucket: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub days_ago: Option<u32>,
    pub requests: u64,
    pub messages: u64,
    pub input_tokens: Option<u64>,
    pub output_tokens: Option<u64>,
    pub cache_tokens: Option<u64>,
}

#[derive(Clone, PartialEq, Deserialize, Debug, Serialize, Default)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct AiTarget {
    pub id: String,
    pub connection_id: String,
    pub name: String,
    pub database: u32,
    pub generation: String,
}

/// Discovery metadata for one turn. Only AiTarget can hold a binding.
#[derive(Clone, PartialEq, Deserialize, Debug, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct AiConnection {
    pub id: String,
    pub name: String,
    pub generation: String,
    pub cluster: bool,
    pub database: u32,
}

#[derive(Clone, PartialEq, Deserialize, Debug, Serialize, Default)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct AiAttachment {
    pub id: String,
    pub name: String,
    pub mime_type: String,
    pub kind: String,
    pub data: String,
    pub size: u32,
}

#[derive(Clone, PartialEq, Deserialize, Debug, Serialize, Default)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct AiContext {
    pub title: String,
    pub content: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub target_id: Option<String>,
}

#[derive(Clone, PartialEq, Deserialize, Debug, Serialize, Default)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct AiTool {
    pub id: String,
    // JS string index in the saved reply. Older messages group tools at the top.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub content_offset: Option<u32>,
    pub target_id: String,
    pub name: String,
    pub command: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub key: Option<String>,
    pub status: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub result: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub before: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub after: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub truncated: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub duration_ms: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub risk: Option<String>,
}

#[derive(Clone, PartialEq, Deserialize, Debug, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct AiReasoningPosition {
    pub content_offset: u32,
    pub reasoning_offset: u32,
    pub tool_count: u32,
}

#[derive(Clone, PartialEq, Deserialize, Debug, Serialize, Default)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct AiMessage {
    pub id: String,
    pub role: String,
    pub content: String,
    pub created_at: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub provider_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub provider_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub attachments: Option<Vec<AiAttachment>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub context: Option<Vec<AiContext>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reasoning: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reasoning_positions: Option<Vec<AiReasoningPosition>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tools: Option<Vec<AiTool>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub usage: Option<AiUsage>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cost: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub duration_ms: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub status: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Clone, PartialEq, Deserialize, Debug, Serialize, Default)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct AiSession {
    pub id: String,
    pub title: String,
    pub created_at: u64,
    pub updated_at: u64,
    pub pinned: bool,
    pub temporary: bool,
    pub provider_id: String,
    pub model: String,
    pub mode: String,
    pub targets: Vec<AiTarget>,
    pub messages: Vec<AiMessage>,
    pub draft: String,
    pub summary: String,
    pub summary_through: u32,
    pub summary_providers: Vec<String>,
    pub draft_attachments: Vec<AiAttachment>,
    pub instructions: String,
    pub parameters: AiParameters,
}

#[derive(Clone, PartialEq, Deserialize, Debug, Serialize, Default)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct AiSnapshot {
    pub providers: Vec<AiProvider>,
    pub preferences: AiPreferences,
    pub sessions: Vec<AiSession>,
    pub stats: Vec<AiStats>,
    pub usage_trend: Vec<AiUsagePoint>,
}

#[derive(Clone, PartialEq, Deserialize, Debug, Serialize, Default)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct AiRequest {
    pub session_id: String,
    pub provider_id: String,
    pub model: String,
    pub mode: String,
    pub purpose: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub command: Option<Vec<String>>,
    pub temporary: bool,
    pub targets: Vec<AiTarget>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub connections: Vec<AiConnection>,
    pub messages: Vec<AiMessage>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub summary: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub summary_providers: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub instructions: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub parameters: Option<AiParameters>,
}

#[derive(Clone, PartialEq, Deserialize, Debug, Serialize, Default)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct AiTestResult {
    pub latency_ms: u64,
    pub message: String,
}

// Secret serialization is for the native credential store only. Never include
// this object or the resolved provider in an NSH return value or diagnostics.
impl Drop for AiSecret {
    fn drop(&mut self) {
        self.api_key.zeroize();
        self.proxy_password.zeroize();
        if let Some(headers) = &mut self.headers {
            for value in headers.values_mut() {
                value.zeroize();
            }
        }
    }
}

pub(crate) struct AiResolvedProvider {
    pub provider: AiProvider,
    pub secret: AiSecret,
}

impl Default for AiBudget {
    fn default() -> Self {
        Self {
            max_tools: 20,
            max_bytes: 32 * 1024,
            scan_count: 100,
            tool_timeout_ms: 10_000,
            timeout_ms: 180_000,
        }
    }
}

fn discard_parameters<'de, D: serde::Deserializer<'de>>(input: D) -> Result<(), D::Error> {
    AiParameters::deserialize(input).map(drop)
}

impl Default for AiPreferences {
    fn default() -> Self {
        Self {
            provider_id: String::new(),
            model: String::new(),
            language: "auto".into(),
            instructions: String::new(),
            templates: Vec::new(),
            legacy_parameters: (),
            auto_title: true,
            auto_compact: true,
            history_days: 0,
            budget: AiBudget::default(),
            redact_fields: Vec::new(),
            redact_keys: Vec::new(),
        }
    }
}

/// Ordered, run-local events. Pending decisions reference a native request,
/// never a command or a grant supplied by the UI.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub(crate) enum AiEvent {
    Delta {
        text: String,
    },
    Reasoning {
        text: String,
    },
    Usage {
        usage: AiUsage,
        #[serde(skip_serializing_if = "Option::is_none")]
        cost: Option<f64>,
    },
    Tool {
        tool: AiTool,
    },
    Authorize {
        request_id: String,
        target_id: String,
    },
    History {
        request_id: String,
        provider_id: String,
    },
    AgentMode {
        request_id: String,
        reason: String,
    },
    AgentModeEnabled,
    BindTarget {
        binding_id: String,
        target: AiTarget,
    },
    TargetSwitched,
    Approve {
        request_id: String,
        tool: AiTool,
    },
    Budget {
        request_id: String,
        reason: String,
    },
    Error {
        code: String,
        message: String,
    },
    Done,
    Cancelled,
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{from_value, json, to_value};

    #[test]
    fn provider_secrets_are_not_metadata() {
        let provider = AiProvider::default();
        let mut metadata = to_value(&provider).unwrap();
        assert!(metadata.get("secret").is_none());
        metadata["apiKey"] = json!("synthetic");
        assert!(from_value::<AiProvider>(metadata).is_err());
        let input: AiProviderInput = from_value(json!({
            "provider": provider,
            "secret": { "apiKey": "", "headers": { "X-Test": "synthetic" } }
        }))
        .unwrap();
        let secret = input.secret.unwrap();
        assert_eq!(secret.api_key.as_deref(), Some(""));
        assert!(secret.proxy_password.is_none());
        assert_eq!(secret.headers.as_ref().unwrap()["X-Test"], "synthetic");
    }

    #[test]
    fn events_preserve_request_identity_and_omit_missing_metrics() {
        let event = AiEvent::Authorize {
            request_id: "read".into(),
            target_id: "db".into(),
        };
        assert_eq!(
            to_value(event).unwrap(),
            json!({"type":"authorize","requestId":"read","targetId":"db"})
        );
        assert_eq!(to_value(AiEvent::Done).unwrap(), json!({"type":"done"}));
        let mut stats = AiStats::default();
        let unknown = to_value(&stats).unwrap();
        assert!(unknown.get("usage").is_none());
        assert!(unknown.get("cost").is_none());
        stats.usage = Some(AiUsage::default());
        stats.cost = Some(0.0);
        let known = to_value(stats).unwrap();
        assert_eq!(known["usage"]["inputTokens"], 0);
        assert_eq!(known["cost"], 0.0);
    }

    #[test]
    fn session_keeps_history_sources_but_rejects_grants() {
        let session = AiSession {
            summary_providers: vec!["first".into(), "second".into()],
            messages: vec![AiMessage {
                provider_name: Some("Previous provider".into()),
                model_name: Some("Previous model".into()),
                content: "查询结果".into(),
                reasoning: Some("摘要".into()),
                reasoning_positions: Some(vec![AiReasoningPosition {
                    content_offset: 2,
                    reasoning_offset: 0,
                    tool_count: 1,
                }]),
                tools: Some(vec![AiTool {
                    content_offset: Some(2),
                    ..Default::default()
                }]),
                ..Default::default()
            }],
            ..Default::default()
        };
        let mut stored = to_value(&session).unwrap();
        assert_eq!(stored["summaryProviders"], json!(["first", "second"]));
        assert_eq!(stored["messages"][0]["providerName"], "Previous provider");
        assert_eq!(from_value::<AiSession>(stored.clone()).unwrap(), session);
        stored["messages"][0]
            .as_object_mut()
            .unwrap()
            .remove("reasoningPositions");
        let tool = stored["messages"][0]["tools"][0].as_object_mut().unwrap();
        assert_eq!(tool.remove("contentOffset"), Some(json!(2)));
        let legacy = from_value::<AiSession>(stored.clone()).unwrap();
        assert_eq!(legacy.messages[0].reasoning.as_deref(), Some("摘要"));
        assert!(legacy.messages[0].reasoning_positions.is_none());
        assert_eq!(
            legacy.messages[0].tools.as_ref().unwrap()[0].content_offset,
            None
        );
        stored["authorized"] = json!(true);
        assert!(from_value::<AiSession>(stored).is_err());
    }
}

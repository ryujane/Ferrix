use super::*;
use serde::{Deserialize, Serialize};

// Only IDs, validated numbers and known capability values cross the UI boundary.
#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct DiscoveredModel<'a> {
    pub id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    context_window: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    max_tokens: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    input_price: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    output_price: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    cached_price: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    cache_write_price: Option<f64>,
    #[serde(borrow, skip_serializing_if = "Option::is_none")]
    vision: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    tools: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    reasoning: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    image_output: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    embedding: Option<bool>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    supported_efforts: Vec<&'a str>,
}

const EFFORTS: [&str; 6] = ["minimal", "low", "medium", "high", "xhigh", "max"];

impl DiscoveredModel<'_> {
    // Draft catalogs return through the JS boundary when a provider is saved.
    pub(crate) fn valid(&self) -> bool {
        valid_id(&self.id)
            && self.context_window != Some(0)
            && self.max_tokens != Some(0)
            && [self.vision, self.tools, self.reasoning]
                .into_iter()
                .flatten()
                .all(|v| matches!(v, "yes" | "no"))
            && self.supported_efforts.iter().all(|v| EFFORTS.contains(v))
            && [
                self.input_price,
                self.output_price,
                self.cached_price,
                self.cache_write_price,
            ]
            .into_iter()
            .flatten()
            .all(|v| v.is_finite() && v >= 0.0)
    }
}

fn valid_id(id: &str) -> bool {
    !id.trim().is_empty() && id.len() <= 512 && !id.chars().any(char::is_control)
}

fn limit(value: &Value) -> Option<u32> {
    let n = match value {
        Value::String(s) => s.parse().ok()?,
        _ => u32::try_from(value.as_u64()?).ok()?,
    };
    (n > 0).then_some(n)
}

// OpenRouter quotes USD per token. A negative rate means dynamic pricing.
fn per_million(value: &Value) -> Option<f64> {
    // Shift the decimal exponent before parsing so e.g. 0.0000002 displays as 0.2.
    let number;
    let text = match value {
        Value::String(s) => s.trim(),
        Value::Number(n) => {
            number = n.to_string();
            &number
        }
        _ => return None,
    };
    let (digits, exponent) = text.split_once(['e', 'E']).unwrap_or((text, "0"));
    let power = exponent.parse::<i32>().ok()?.checked_add(6)?;
    let price = format!("{digits}e{power}").parse::<f64>().ok()?;
    (price.is_finite() && price >= 0.0).then_some(price)
}

fn supported(value: &Value) -> Option<bool> {
    value.as_bool().or_else(|| value["supported"].as_bool())
}

fn includes(value: &Value, keys: &[&str]) -> Option<bool> {
    let list = value.as_array()?;
    if list.is_empty() || !list.iter().all(Value::is_string) {
        return None;
    }
    Some(list.iter().any(|item| keys.iter().any(|key| item == key)))
}

fn capability(value: bool) -> &'static str {
    if value { "yes" } else { "no" }
}

fn parse(model: &Value) -> Result<DiscoveredModel<'static>, JsError> {
    let id = model
        .get("id")
        .or_else(|| model.get("model"))
        .or_else(|| model.get("name"))
        .unwrap_or(model)
        .as_str()
        .ok_or_else(malformed)?;
    if !valid_id(id) {
        return Err(malformed());
    }
    let top = &model["top_provider"];
    let price = &model["pricing"];
    let currency = price.get("currency").or_else(|| model.get("currency"));
    let usd = currency.is_none_or(|v| v.as_str().is_some_and(|s| s.eq_ignore_ascii_case("USD")));
    let per_token = price
        .get("unit")
        .is_none_or(|v| matches!(v.as_str(), Some("token" | "per_token")));
    let rate = |key: &str| {
        if usd && per_token {
            per_million(&price[key])
        } else {
            None
        }
    };
    let caps = &model["capabilities"];
    let params = &model["supported_parameters"];
    let modalities = |key: &str| model.get(key).unwrap_or(&model["architecture"][key]);
    let output = modalities("output_modalities");
    let supported_efforts: Vec<_> = EFFORTS
        .into_iter()
        .filter(|level| {
            includes(&model["effort"]["supported_levels"], &[*level])
                .or_else(|| supported(&caps["effort"][*level]))
                == Some(true)
        })
        .collect();
    let reasoning = supported(&caps["reasoning"])
        .or_else(|| supported(&caps["thinking"]))
        .or_else(|| (!supported_efforts.is_empty()).then_some(true))
        .or_else(|| {
            includes(
                params,
                &["reasoning", "reasoning_effort", "include_reasoning"],
            )
        });
    Ok(DiscoveredModel {
        id: id.to_owned(),
        context_window: [
            "context_window",
            "context_length",
            "max_input_tokens",
            "inputTokenLimit",
        ]
        .iter()
        .find_map(|key| limit(&model[*key]))
        .or_else(|| limit(&top["context_length"])),
        max_tokens: [
            "max_output_tokens",
            "max_completion_tokens",
            "max_tokens",
            "outputTokenLimit",
        ]
        .iter()
        .find_map(|key| limit(&model[*key]))
        .or_else(|| limit(&top["max_completion_tokens"])),
        input_price: rate("prompt"),
        output_price: rate("completion"),
        cached_price: rate("input_cache_read"),
        cache_write_price: rate("input_cache_write"),
        vision: supported(&caps["vision"])
            .or_else(|| supported(&caps["image_input"]))
            .or_else(|| includes(modalities("input_modalities"), &["image"]))
            .map(capability),
        tools: supported(&caps["tools"])
            .or_else(|| supported(&caps["tool_calling"]))
            .or_else(|| includes(params, &["tools", "tool_choice"]))
            .map(capability),
        reasoning: reasoning.map(capability),
        image_output: supported(&caps["image_output"]).or_else(|| includes(output, &["image"])),
        embedding: supported(&caps["embedding"])
            .or_else(|| includes(output, &["embeddings", "embedding"]))
            .or_else(|| includes(&model["supportedGenerationMethods"], &["embedContent"])),
        supported_efforts,
    })
}

pub(super) fn discover(value: &Value) -> Result<Vec<DiscoveredModel<'static>>, JsError> {
    let list = value
        .get("data")
        .or_else(|| value.get("models"))
        .unwrap_or(value)
        .as_array()
        .ok_or_else(malformed)?;
    let mut models = list.iter().map(parse).collect::<Result<Vec<_>, _>>()?;
    models.sort_by(|a, b| a.id.cmp(&b.id));
    models.dedup_by(|a, b| a.id == b.id);
    Ok(models)
}

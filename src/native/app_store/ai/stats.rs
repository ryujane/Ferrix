//! Keep only three rolling counters per provider/model. No message or session IDs.
use super::*;

pub(super) fn read(db: &Connection) -> Result<Vec<AiStats>, JsError> {
    list(
        db,
        "SELECT stats FROM ai_stats WHERE period='total'
        OR (period='today' AND bucket=date('now','localtime'))
        OR (period='month' AND bucket=strftime('%Y-%m','now','localtime'))
        ORDER BY provider_id,model,period",
    )
}

/// Engine passes only usage from persistent chats.
pub(crate) fn record_usage(path: &Path, stats: AiStats) -> Result<(), JsError> {
    if stats.cost.is_some_and(|v| !v.is_finite() || v < 0.0) {
        return Err(invalid());
    }
    let _lock = data_lock(path)?;
    let mut db = open_metadata(path)?;
    let tx = db.transaction().map_err(store_error)?;
    let date: String = tx
        .query_row("SELECT date('now','localtime')", [], |r| r.get(0))
        .map_err(store_error)?;
    for (period, bucket) in [
        ("today", date.as_str()),
        ("month", &date[..7]),
        ("total", ""),
    ] {
        let old = tx.query_row(
            "SELECT stats FROM ai_stats WHERE provider_id=?1 AND model=?2 AND period=?3 AND bucket=?4",
            params![stats.provider_id,stats.model,period,bucket], |r| r.get::<_,String>(0)
        ).optional().map_err(store_error)?;
        let mut next = stats.clone();
        next.period = period.into();
        if let Some(old) = old {
            let prior: AiStats = parse(&old)?;
            next.requests = next.requests.saturating_add(prior.requests);
            next.cost = next.cost.zip(prior.cost).map(|(a, b)| a + b);
            if next.cost.is_some_and(|v| !v.is_finite()) {
                return Err(invalid());
            }
            next.usage = next.usage.zip(prior.usage).map(|(mut now, prev)| {
                now.input_tokens = now.input_tokens.saturating_add(prev.input_tokens);
                now.output_tokens = now.output_tokens.saturating_add(prev.output_tokens);
                now.cached_tokens = now.cached_tokens.saturating_add(prev.cached_tokens);
                now.cache_write_tokens = now
                    .cache_write_tokens
                    .saturating_add(prev.cache_write_tokens);
                now.reasoning_tokens = now.reasoning_tokens.saturating_add(prev.reasoning_tokens);
                now
            });
        }
        tx.execute(
            "INSERT OR REPLACE INTO ai_stats VALUES(?1,?2,?3,?4,?5)",
            params![next.provider_id, next.model, period, bucket, encode(&next)?],
        )
        .map_err(store_error)?;
    }
    tx.commit().map_err(store_error)
}

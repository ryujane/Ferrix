//! Rolling model totals and anonymous time buckets. No message or session IDs.
use super::*;

pub(super) fn read(db: &Connection, today: &str) -> Result<Vec<AiStats>, JsError> {
    let mut stats = db
        .prepare(
            "SELECT stats FROM ai_stats WHERE period='total'
             OR (period='month' AND bucket=substr(?1,1,7))
             ORDER BY provider_id,model,period",
        )
        .map_err(store_error)?
        .query_map([today], |row| row.get::<_, String>(0))
        .map_err(store_error)?
        .map(|row| parse(&row.map_err(store_error)?))
        .collect::<Result<Vec<AiStats>, _>>()?;
    // Days are contiguous by provider and model, newest first. Read each once
    // for today's totals and the two inclusive local-calendar windows.
    let mut daily = db
        .prepare(
            "SELECT stats, bucket >= date(?1,'-6 days'), bucket=?1 FROM ai_stats
             WHERE period='today' AND bucket BETWEEN date(?1,'-29 days') AND ?1
             ORDER BY provider_id,model,bucket DESC",
        )
        .map_err(store_error)?;
    let mut rows = daily.query([today]).map_err(store_error)?;
    let mut week: Option<AiStats> = None;
    let mut month: Option<AiStats> = None;
    while let Some(row) = rows.next().map_err(store_error)? {
        let entry: AiStats = parse(&row.get::<_, String>(0).map_err(store_error)?)?;
        if month
            .as_ref()
            .is_some_and(|m| m.provider_id != entry.provider_id || m.model != entry.model)
        {
            stats.extend(week.take());
            stats.extend(month.take());
        }
        if row.get::<_, bool>(2).map_err(store_error)? {
            stats.push(entry.clone());
        }
        if row.get::<_, bool>(1).map_err(store_error)? {
            if let Some(sum) = &mut week {
                merge(sum, &entry)?;
            } else {
                week = Some(AiStats {
                    period: "last7".into(),
                    ..entry.clone()
                });
            }
        }
        if let Some(sum) = &mut month {
            merge(sum, &entry)?;
        } else {
            month = Some(AiStats {
                period: "last30".into(),
                ..entry
            });
        }
    }
    stats.extend(week);
    stats.extend(month);
    Ok(stats)
}

// Share daily observations between the month and both rolling windows. Only
// the chart needs to fill idle days, so snapshots stay sparse during chat.
pub(super) fn trend(db: &Connection, today: &str) -> Result<Vec<AiUsagePoint>, JsError> {
    let mut statement = db
        .prepare(
            "SELECT stats, CAST(julianday(?1)-julianday(bucket) AS INTEGER)
             FROM ai_usage_trend WHERE period='total'
             OR (period='today' AND substr(bucket,1,10)=?1)
             OR (period='month' AND bucket BETWEEN min(date(?1,'start of month'),date(?1,'-29 days')) AND ?1)
             ORDER BY period,bucket",
        )
        .map_err(store_error)?;
    let mut rows = statement.query([today]).map_err(store_error)?;
    let mut trend = Vec::new();
    while let Some(row) = rows.next().map_err(store_error)? {
        let mut point: AiUsagePoint = parse(&row.get::<_, String>(0).map_err(store_error)?)?;
        if point.period == "month" {
            point.days_ago = Some(row.get(1).map_err(store_error)?);
            if !point.bucket.starts_with(&today[..7]) {
                point.period = "last30".into();
            }
        }
        trend.push(point);
    }
    Ok(trend)
}

fn merge(sum: &mut AiStats, entry: &AiStats) -> Result<(), JsError> {
    sum.requests = sum.requests.saturating_add(entry.requests);
    sum.cost = sum.cost.zip(entry.cost).map(|(a, b)| a + b);
    if sum.cost.is_some_and(|v| !v.is_finite()) {
        return Err(invalid());
    }
    if let (Some(a), Some(b)) = (&mut sum.usage, &entry.usage) {
        a.input_tokens = a.input_tokens.saturating_add(b.input_tokens);
        a.output_tokens = a.output_tokens.saturating_add(b.output_tokens);
        a.cached_tokens = a.cached_tokens.saturating_add(b.cached_tokens);
        a.cache_write_tokens = a.cache_write_tokens.saturating_add(b.cache_write_tokens);
        a.reasoning_tokens = a.reasoning_tokens.saturating_add(b.reasoning_tokens);
    } else {
        sum.usage = None;
    }
    Ok(())
}

pub(super) fn reset(db: &mut Connection) -> Result<(), JsError> {
    let tx = db.transaction().map_err(store_error)?;
    tx.execute_batch("DELETE FROM ai_stats; DELETE FROM ai_usage_trend;")
        .map_err(store_error)?;
    tx.commit().map_err(store_error)
}

/// Engine passes only usage from persistent chats.
pub(crate) fn record_usage(path: &Path, stats: AiStats, message: bool) -> Result<(), JsError> {
    if stats.cost.is_some_and(|v| !v.is_finite() || v < 0.0) {
        return Err(invalid());
    }
    let _lock = data_lock(path)?;
    let mut db = open_metadata(path)?;
    let tx = db.transaction().map_err(store_error)?;
    let hour: String = tx
        .query_row(
            "SELECT strftime('%Y-%m-%d %H','now','localtime')",
            [],
            |r| r.get(0),
        )
        .map_err(store_error)?;
    let day = &hour[..10];
    let month = &hour[..7];
    tx.execute(
        "DELETE FROM ai_usage_trend WHERE (period='today' AND bucket<?1)
         OR (period='month' AND bucket<?2 AND bucket<date(?1,'-29 days'))",
        params![day, month],
    )
    .map_err(store_error)?;
    tx.execute(
        "DELETE FROM ai_stats WHERE (period='today' AND bucket<date(?1,'-29 days'))
         OR (period='month' AND bucket<?2)",
        params![day, month],
    )
    .map_err(store_error)?;
    let usage = stats.usage.as_ref();
    for (period, bucket, point) in [
        ("today", day, hour.as_str()),
        ("month", month, day),
        ("total", "", month),
    ] {
        let previous = tx
            .query_row(
                "SELECT stats FROM ai_usage_trend WHERE period=?1 AND bucket=?2",
                params![period, point],
                |r| r.get::<_, String>(0),
            )
            .optional()
            .map_err(store_error)?;
        let mut trend = AiUsagePoint {
            period: period.into(),
            bucket: point.into(),
            days_ago: None,
            requests: stats.requests,
            messages: u64::from(message),
            input_tokens: usage.map(|u| u.input_tokens),
            output_tokens: usage.map(|u| u.output_tokens),
            cache_tokens: usage.map(|u| u.cached_tokens.saturating_add(u.cache_write_tokens)),
        };
        if let Some(previous) = previous {
            let prior: AiUsagePoint = parse(&previous)?;
            let sum = |a: Option<u64>, b| a.zip(b).map(|(x, y)| x.saturating_add(y));
            trend.requests = trend.requests.saturating_add(prior.requests);
            trend.messages = trend.messages.saturating_add(prior.messages);
            trend.input_tokens = sum(trend.input_tokens, prior.input_tokens);
            trend.output_tokens = sum(trend.output_tokens, prior.output_tokens);
            trend.cache_tokens = sum(trend.cache_tokens, prior.cache_tokens);
        }
        tx.execute(
            "INSERT OR REPLACE INTO ai_usage_trend VALUES(?1,?2,?3)",
            params![period, point, encode(&trend)?],
        )
        .map_err(store_error)?;
        let old = tx.query_row(
            "SELECT stats FROM ai_stats WHERE provider_id=?1 AND model=?2 AND period=?3 AND bucket=?4",
            params![stats.provider_id,stats.model,period,bucket], |r| r.get::<_,String>(0)
        ).optional().map_err(store_error)?;
        let mut next = stats.clone();
        next.period = period.into();
        if let Some(old) = old {
            merge(&mut next, &parse(&old)?)?;
        }
        tx.execute(
            "INSERT OR REPLACE INTO ai_stats VALUES(?1,?2,?3,?4,?5)",
            params![next.provider_id, next.model, period, bucket, encode(&next)?],
        )
        .map_err(store_error)?;
    }
    tx.commit().map_err(store_error)
}

//! 标签、书签、说话人重命名、声纹、用量统计、运行时计数、术语候选、会话合并/拆分、字幕导入与同步快照。
use super::*;
use crate::domain::stats::{ProviderUsage, UsageDay};
use crate::storage::sync::{SyncBookmark, SyncSession, SyncVoiceprint, SYNC_BUNDLE_VERSION};
use std::collections::{BTreeMap, BTreeSet};

const BOOKMARK_LABEL_MAX_CHARS: usize = 80;
const TAG_MAX_CHARS: usize = 32;
const VOICEPRINT_NAME_MAX_CHARS: usize = 60;

fn normalize_tags(tags: &[String]) -> Vec<String> {
    let mut set = BTreeSet::new();
    for tag in tags {
        let trimmed: String = tag.trim().chars().take(TAG_MAX_CHARS).collect();
        if !trimmed.trim().is_empty() { set.insert(trimmed.trim().to_string()); }
    }
    set.into_iter().collect()
}
fn session_tags(conn: &Connection, session_id: i64) -> AppResult<Vec<String>> {
    let mut stmt = conn.prepare("SELECT tag FROM session_tags WHERE session_id = ?1 ORDER BY tag ASC")?;
    let rows = stmt.query_map(params![session_id], |row| row.get::<_, String>(0))?.collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}
fn write_session_tags(conn: &Connection, session_id: i64, tags: &[String]) -> AppResult<Vec<String>> {
    let normalized = normalize_tags(tags);
    conn.execute("DELETE FROM session_tags WHERE session_id = ?1", params![session_id])?;
    insert_session_tags(conn, session_id, &normalized)?;
    conn.execute("UPDATE sessions SET tags = ?1 WHERE id = ?2", params![translated_extra_json(&normalized), session_id])?;
    Ok(normalized)
}
fn to_u64(value: i64) -> u64 { u64::try_from(value.max(0)).unwrap_or(0) }

impl SqliteHistoryStore {
    pub fn list_tags(&self) -> AppResult<Vec<String>> {
        let conn = self.lock()?; let mut stmt = conn.prepare("SELECT DISTINCT st.tag FROM session_tags st JOIN sessions s ON s.id = st.session_id WHERE s.ephemeral = 0 ORDER BY st.tag ASC")?;
        let rows = stmt.query_map([], |row| row.get::<_, String>(0))?.collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(rows)
    } pub fn set_session_tags(&self, session_id: i64, tags: &[String]) -> AppResult<Vec<String>> {
        let mut conn = self.lock()?; let tx = conn.transaction()?;
        if !session_exists(&tx, session_id)? { return Err(not_found("会话", session_id)); }
        let normalized = write_session_tags(&tx, session_id, tags)?;
        tx.commit()?; Ok(normalized)
    } pub fn list_bookmarks(&self, session_id: i64) -> AppResult<Vec<Bookmark>> {
        let conn = self.lock()?; require_session(&conn, session_id)?;
        let mut stmt = conn.prepare("SELECT id, session_id, ts_ms, label, created_at FROM session_bookmarks WHERE session_id = ?1 ORDER BY ts_ms ASC, id ASC")?;
        let rows = stmt.query_map(params![session_id], |row| Ok(Bookmark { id: row.get(0)?, session_id: row.get(1)?, ts_ms: row.get(2)?, label: row.get(3)?, created_at: row.get(4)? }))?.collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(rows)
    } pub fn add_bookmark(&self, session_id: i64, ts_ms: i64, label: &str) -> AppResult<Bookmark> {
        let trimmed = label.trim();
        if trimmed.is_empty() { return Err(AppError::Validation("书签标签不能为空".into())); }
        if trimmed.chars().count() > BOOKMARK_LABEL_MAX_CHARS { return Err(AppError::Validation(format!("书签标签不能超过 {BOOKMARK_LABEL_MAX_CHARS} 个字符"))); }
        let conn = self.lock()?; require_session(&conn, session_id)?;
        let created_at = now_rfc3339();
        conn.execute("INSERT INTO session_bookmarks (session_id, ts_ms, label, created_at) VALUES (?1, ?2, ?3, ?4)", params![session_id, ts_ms, trimmed, created_at])?;
        Ok(Bookmark { id: conn.last_insert_rowid(), session_id, ts_ms, label: trimmed.to_string(), created_at })
    } pub fn delete_bookmark(&self, bookmark_id: i64) -> AppResult<()> {
        execute_existing(&*self.lock()?, "DELETE FROM session_bookmarks WHERE id = ?1", params![bookmark_id], "书签", bookmark_id)
    } pub fn rename_speaker(&self, session_id: i64, from: &str, to: &str) -> AppResult<u32> {
        let (from, to) = (from.trim(), to.trim());
        if from.is_empty() || to.is_empty() { return Err(AppError::Validation("说话人名称不能为空".into())); }
        let conn = self.lock()?; require_session(&conn, session_id)?;
        Ok(to_u32(conn.execute("UPDATE segments SET speaker = ?1 WHERE session_id = ?2 AND speaker = ?3", params![to, session_id, from])? as i64))
    } pub fn set_segment_embedding(&self, segment_id: i64, embedding: &[f32]) -> AppResult<()> {
        execute_existing(&*self.lock()?, "UPDATE segments SET speaker_embedding = ?1 WHERE id = ?2", params![embedding_to_bytes(embedding), segment_id], "字幕段", segment_id)
    } pub fn match_voiceprint(&self, embedding: &[f32], threshold: f32) -> AppResult<Option<String>> {
        if embedding.is_empty() { return Ok(None); }
        let conn = self.lock()?; let mut stmt = conn.prepare("SELECT name, embedding FROM voiceprints ORDER BY id ASC")?;
        let rows = stmt.query_map([], |row| Ok((row.get::<_, String>(0)?, row.get::<_, Vec<u8>>(1)?)))?.collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(best_match(embedding, rows.iter().map(|(name, bytes)| (name.as_str(), bytes.as_slice())), threshold))
    } pub fn list_voiceprints(&self) -> AppResult<Vec<VoiceprintInfo>> {
        let conn = self.lock()?; let mut stmt = conn.prepare("SELECT MIN(id), name, MIN(created_at), COUNT(*) FROM voiceprints GROUP BY name ORDER BY MIN(id) ASC")?;
        let rows = stmt.query_map([], |row| Ok(VoiceprintInfo { id: row.get(0)?, name: row.get(1)?, created_at: row.get(2)?, samples: to_u32(row.get::<_, i64>(3)?) }))?.collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(rows)
    } pub fn register_voiceprint(&self, name: &str, segment_id: i64) -> AppResult<VoiceprintInfo> {
        let trimmed: String = name.trim().chars().take(VOICEPRINT_NAME_MAX_CHARS).collect();
        let trimmed = trimmed.trim();
        if trimmed.is_empty() { return Err(AppError::Validation("声纹名称不能为空".into())); }
        let mut conn = self.lock()?; let tx = conn.transaction()?;
        let embedding: Option<Vec<u8>> = tx.query_row("SELECT speaker_embedding FROM segments WHERE id = ?1", params![segment_id], |row| row.get(0)).optional()?.flatten();
        let Some(embedding) = embedding.filter(|bytes| !bytes.is_empty()) else {
            if tx.query_row("SELECT EXISTS(SELECT 1 FROM segments WHERE id = ?1)", params![segment_id], |row| row.get::<_, bool>(0))? { return Err(AppError::coded("voiceprint.no_embedding", "该字幕段没有可用于注册声纹的说话人向量")); }
            return Err(not_found("字幕段", segment_id));
        };
        let created_at = now_rfc3339();
        tx.execute("INSERT INTO voiceprints (name, embedding, created_at) VALUES (?1, ?2, ?3)", params![trimmed, embedding, created_at])?;
        let id = tx.last_insert_rowid();
        let samples: i64 = tx.query_row("SELECT COUNT(*) FROM voiceprints WHERE name = ?1", params![trimmed], |row| row.get(0))?;
        tx.commit()?;
        Ok(VoiceprintInfo { id, name: trimmed.to_string(), created_at, samples: to_u32(samples) })
    } pub fn delete_voiceprint(&self, id: i64) -> AppResult<()> {
        let mut conn = self.lock()?; let tx = conn.transaction()?;
        let Some(name) = tx.query_row("SELECT name FROM voiceprints WHERE id = ?1", params![id], |row| row.get::<_, String>(0)).optional()? else { return Err(not_found("声纹", id)); };
        tx.execute("DELETE FROM voiceprints WHERE name = ?1", params![name])?;
        tx.commit()?; Ok(())
    } pub fn record_usage(&self, provider: &str, chars: u64, tokens_in: Option<u32>, tokens_out: Option<u32>, latency_ms: u32, success: bool) -> AppResult<()> {
        self.lock()?.execute(
            "INSERT INTO usage_events (ts, provider, chars, tokens_in, tokens_out, latency_ms, success) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![now_rfc3339(), provider.trim(), i64::try_from(chars).unwrap_or(i64::MAX), tokens_in.map(i64::from), tokens_out.map(i64::from), i64::from(latency_ms), i64::from(success)],
        )?;
        Ok(())
    } pub fn usage_report(&self, days: u32, price_in_per_million: f32, price_out_per_million: f32) -> AppResult<UsageReport> {
        let conn = self.lock()?; let days = days.min(3650);
        let today = Local::now().date_naive();
        let start_date = (days > 0).then(|| today - Duration::days(i64::from(days) - 1));
        let where_clause = if start_date.is_some() { "WHERE substr(ts, 1, 10) >= ?1" } else { "" };
        let mut date_params = Vec::new();
        if let Some(date) = start_date { date_params.push(Value::Text(date.format("%Y-%m-%d").to_string())); }
        let (price_in, price_out) = (f64::from(price_in_per_million.max(0.0)), f64::from(price_out_per_million.max(0.0)));
        let cost_of = |tokens_in: u64, tokens_out: u64| tokens_in as f64 * price_in / 1_000_000.0 + tokens_out as f64 * price_out / 1_000_000.0;
        let mut providers = Vec::new();
        {
            let mut stmt = conn.prepare(&format!("SELECT provider, COUNT(*), COALESCE(SUM(CASE WHEN success = 0 THEN 1 ELSE 0 END), 0), COALESCE(SUM(chars), 0), COALESCE(SUM(COALESCE(tokens_in, 0)), 0), COALESCE(SUM(COALESCE(tokens_out, 0)), 0), COALESCE(SUM(latency_ms), 0) FROM usage_events {where_clause} GROUP BY provider ORDER BY provider ASC"))?;
            let mut rows = stmt.query(params_from_iter(date_params.iter()))?;
            while let Some(row) = rows.next()? {
                let requests = row.get::<_, i64>(1)?;
                let (tokens_in, tokens_out) = (to_u64(row.get::<_, i64>(4)?), to_u64(row.get::<_, i64>(5)?));
                providers.push(ProviderUsage { provider: row.get(0)?, requests: to_u32(requests), failures: to_u32(row.get::<_, i64>(2)?), chars: to_u64(row.get::<_, i64>(3)?), tokens_in, tokens_out, avg_latency_ms: if requests > 0 { to_u32(row.get::<_, i64>(6)? / requests) } else { 0 }, estimated_cost: cost_of(tokens_in, tokens_out) });
            }
        }
        let mut buckets: BTreeMap<String, (u32, u64, u64, u64)> = BTreeMap::new();
        {
            let mut stmt = conn.prepare(&format!("SELECT substr(ts, 1, 10) AS day, COUNT(*), COALESCE(SUM(chars), 0), COALESCE(SUM(COALESCE(tokens_in, 0)), 0), COALESCE(SUM(COALESCE(tokens_out, 0)), 0) FROM usage_events {where_clause} GROUP BY day ORDER BY day ASC"))?;
            let mut rows = stmt.query(params_from_iter(date_params.iter()))?;
            while let Some(row) = rows.next()? {
                let Some(day) = row.get::<_, Option<String>>(0)?.filter(|value| !value.is_empty()) else { continue };
                buckets.insert(day, (to_u32(row.get::<_, i64>(1)?), to_u64(row.get::<_, i64>(2)?), to_u64(row.get::<_, i64>(3)?), to_u64(row.get::<_, i64>(4)?)));
            }
        }
        let daily: Vec<UsageDay> = match start_date {
            Some(mut cursor) => {
                let mut out = Vec::new();
                while cursor <= today {
                    let date = cursor.format("%Y-%m-%d").to_string();
                    let (requests, chars, tokens_in, tokens_out) = buckets.remove(&date).unwrap_or_default();
                    out.push(UsageDay { date, requests, chars, cost: cost_of(tokens_in, tokens_out) });
                    cursor += Duration::days(1);
                }
                out
            }
            None => buckets.into_iter().map(|(date, (requests, chars, tokens_in, tokens_out))| UsageDay { date, requests, chars, cost: cost_of(tokens_in, tokens_out) }).collect(),
        };
        let (total_requests, total_failures, total_chars, total_tokens_in, total_tokens_out) = (
            providers.iter().map(|item| item.requests).sum(), providers.iter().map(|item| item.failures).sum(), providers.iter().map(|item| item.chars).sum(),
            providers.iter().map(|item| item.tokens_in).sum(), providers.iter().map(|item| item.tokens_out).sum(),
        );
        Ok(UsageReport { days, total_requests, total_failures, total_chars, total_tokens_in, total_tokens_out, estimated_cost: cost_of(total_tokens_in, total_tokens_out), providers, daily })
    } pub fn load_runtime_counters(&self) -> AppResult<RuntimeCounters> {
        let conn = self.lock()?; let mut stmt = conn.prepare("SELECT key, value FROM runtime_counters")?;
        let rows = stmt.query_map([], |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)))?.collect::<rusqlite::Result<Vec<_>>>()?;
        let mut counters = RuntimeCounters::default();
        for (key, value) in rows {
            let parsed = value.parse::<u64>().unwrap_or(0);
            match key.as_str() {
                "dropped" => counters.dropped = parsed, "retries" => counters.retries = parsed, "reconnects" => counters.reconnects = parsed,
                "fallbacks" => counters.fallbacks = parsed, "failures" => counters.failures = parsed, "last_provider" => counters.last_provider = (!value.is_empty()).then_some(value), _ => {}
            }
        }
        Ok(counters)
    } pub fn save_runtime_counters(&self, counters: &RuntimeCounters) -> AppResult<()> {
        let mut conn = self.lock()?; let tx = conn.transaction()?;
        let entries = [("dropped", counters.dropped.to_string()), ("retries", counters.retries.to_string()), ("reconnects", counters.reconnects.to_string()), ("fallbacks", counters.fallbacks.to_string()), ("failures", counters.failures.to_string()), ("last_provider", counters.last_provider.clone().unwrap_or_default())];
        for (key, value) in entries { tx.execute("INSERT INTO runtime_counters (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value", params![key, value])?; }
        tx.commit()?; Ok(())
    } pub fn glossary_candidates(&self, session_id: Option<i64>, limit: Option<u32>) -> AppResult<Vec<GlossaryCandidate>> {
        let conn = self.lock()?; if let Some(id) = session_id { require_session(&conn, id)?; }
        let limit = limit.unwrap_or(50).clamp(1, 500) as usize;
        let sql = if session_id.is_some() {
            "SELECT original, translated, edited FROM segments WHERE session_id = ?1 AND translated IS NOT NULL AND trim(original) <> '' AND trim(translated) <> ''"
        } else {
            "SELECT original, translated, edited FROM segments WHERE translated IS NOT NULL AND trim(original) <> '' AND trim(translated) <> '' AND session_id IN (SELECT id FROM sessions WHERE ephemeral = 0)"
        };
        let mut stmt = conn.prepare(sql)?;
        let rows: Vec<(String, String, i64)> = match session_id {
            Some(id) => stmt.query_map(params![id], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))?.collect::<rusqlite::Result<Vec<_>>>()?,
            None => stmt.query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))?.collect::<rusqlite::Result<Vec<_>>>()?,
        };
        let mut grouped: BTreeMap<String, BTreeMap<String, (u32, bool)>> = BTreeMap::new();
        for (original, translated, edited) in rows {
            let entry = grouped.entry(original.trim().to_string()).or_default().entry(translated.trim().to_string()).or_insert((0, false));
            entry.0 = entry.0.saturating_add(1);
            entry.1 |= edited != 0;
        }
        let mut candidates = Vec::new();
        for (source, targets) in grouped {
            let total: u32 = targets.values().map(|(count, _)| *count).sum();
            let (differing, repeated) = (targets.len() >= 2, total >= 2);
            for (target, (count, edited)) in targets { if edited || repeated || differing { candidates.push(GlossaryCandidate { source: source.clone(), target, count }); } }
        }
        candidates.sort_by(|a, b| b.count.cmp(&a.count).then_with(|| a.source.cmp(&b.source)).then_with(|| a.target.cmp(&b.target)));
        candidates.truncate(limit);
        Ok(candidates)
    } pub fn merge_sessions(&self, ids: &[i64], title: Option<&str>) -> AppResult<i64> {
        let unique = unique_ids(ids);
        if unique.len() < 2 { return Err(AppError::Validation("至少选择两个会话进行合并".into())); }
        let normalized_title = title.map(str::trim).filter(|value| !value.is_empty());
        if normalized_title.is_some_and(|value| value.chars().count() > 80) { return Err(AppError::Validation("会话标题不能超过 80 个字符".into())); }
        struct MergeSource { id: i64, started_at: String, ended_at: Option<String>, source_lang: String, target_lang: String, title: Option<String>, favorite: bool, tags: Vec<String> }
        let mut conn = self.lock()?; let tx = conn.transaction()?;
        let mut sources: Vec<MergeSource> = Vec::new();
        for id in &unique {
            let row = tx.query_row("SELECT id, started_at, ended_at, source_lang, target_lang, title, favorite FROM sessions WHERE id = ?1", params![id], |row| {
                Ok(MergeSource { id: row.get(0)?, started_at: row.get(1)?, ended_at: row.get(2)?, source_lang: row.get(3)?, target_lang: row.get(4)?, title: row.get(5)?, favorite: row.get::<_, i64>(6)? != 0, tags: Vec::new() })
            }).optional()?;
            let Some(mut source) = row else { return Err(not_found("会话", *id)) };
            source.tags = session_tags(&tx, source.id)?;
            sources.push(source);
        }
        sources.sort_by(|a, b| a.started_at.cmp(&b.started_at).then_with(|| a.id.cmp(&b.id)));
        let started_at = sources[0].started_at.clone();
        let ended_at = if sources.iter().all(|source| source.ended_at.is_some()) { sources.iter().filter_map(|source| source.ended_at.clone()).max() } else { None };
        let favorite = sources.iter().any(|source| source.favorite);
        let merged_title = normalized_title.map(str::to_string).or_else(|| sources.iter().find_map(|source| source.title.as_deref().map(str::trim).filter(|value| !value.is_empty()).map(str::to_string)));
        let tags = normalize_tags(&sources.iter().flat_map(|source| source.tags.clone()).collect::<Vec<_>>());
        let sync_id = Uuid::new_v4().to_string();
        let new_id = insert_session(&tx, &SessionInsert { started_at: &started_at, ended_at: ended_at.as_deref(), source_lang: &sources[0].source_lang, target_lang: &sources[0].target_lang, title: merged_title.as_deref(), favorite, tags: &tags, sync_id: &sync_id })?;
        insert_session_tags(&tx, new_id, &tags)?;
        let mut cursor_end: Option<i64> = None;
        for source in &sources {
            let segments = query_segments(&tx, source.id)?;
            let shift = match (segments.first().map(|segment| segment.ts_ms), cursor_end) { (Some(first_ts), Some(end)) if first_ts < end => end - first_ts, _ => 0 };
            if let Some(first) = segments.first() {
                let last_end = segments.iter().map(|segment| segment.ts_ms + i64::from(segment.duration_ms)).max().unwrap_or(first.ts_ms);
                let shifted_end = last_end + shift;
                cursor_end = Some(cursor_end.map_or(shifted_end, |end| end.max(shifted_end)));
            }
            // 按时间顺序重新插入字幕段，使合并会话中的段 id 与时间顺序一致（历史查询按 id 排序）。
            tx.execute("INSERT INTO segments (session_id, ts_ms, original, translated, translated_secondary, detected_lang, target_lang, speaker, duration_ms, latency_ms, translated_extra, edited, translation_skipped, asr_ms, translate_ms, speaker_embedding) SELECT ?1, ts_ms + ?2, original, translated, translated_secondary, detected_lang, target_lang, speaker, duration_ms, latency_ms, translated_extra, edited, translation_skipped, asr_ms, translate_ms, speaker_embedding FROM segments WHERE session_id = ?3 ORDER BY ts_ms ASC, id ASC", params![new_id, shift, source.id])?;
            tx.execute("INSERT INTO session_bookmarks (session_id, ts_ms, label, created_at) SELECT ?1, ts_ms + ?2, label, created_at FROM session_bookmarks WHERE session_id = ?3 ORDER BY ts_ms ASC, id ASC", params![new_id, shift, source.id])?;
            tx.execute("DELETE FROM sessions WHERE id = ?1", params![source.id])?;
        }
        tx.commit()?;
        drop(conn);
        merge_session_audio(&sources.iter().map(|source| source.id).collect::<Vec<_>>(), new_id);
        Ok(new_id)
    } pub fn split_session(&self, session_id: i64, at_segment_id: i64) -> AppResult<i64> {
        let mut conn = self.lock()?; let tx = conn.transaction()?;
        let session = tx.query_row("SELECT ended_at, source_lang, target_lang FROM sessions WHERE id = ?1", params![session_id], |row| Ok((row.get::<_, Option<String>>(0)?, row.get::<_, String>(1)?, row.get::<_, String>(2)?))).optional()?;
        let Some((ended_at, source_lang, target_lang)) = session else { return Err(not_found("会话", session_id)) };
        let target = tx.query_row("SELECT session_id, ts_ms FROM segments WHERE id = ?1", params![at_segment_id], |row| Ok((row.get::<_, i64>(0)?, row.get::<_, i64>(1)?))).optional()?;
        let Some((owner, split_ts)) = target else { return Err(not_found("字幕段", at_segment_id)) };
        if owner != session_id { return Err(AppError::Validation("字幕段不属于该会话".into())); }
        let first_ts: Option<i64> = tx.query_row("SELECT MIN(ts_ms) FROM segments WHERE session_id = ?1 AND id >= ?2", params![session_id, at_segment_id], |row| row.get(0))?;
        let started_at = first_ts.map(format_rfc3339_ms).unwrap_or_else(now_rfc3339);
        let tags = session_tags(&tx, session_id)?;
        let sync_id = Uuid::new_v4().to_string();
        let new_id = insert_session(&tx, &SessionInsert { started_at: &started_at, ended_at: ended_at.as_deref(), source_lang: &source_lang, target_lang: &target_lang, title: None, favorite: false, tags: &tags, sync_id: &sync_id })?;
        if tx.execute("UPDATE segments SET session_id = ?1 WHERE session_id = ?2 AND id >= ?3", params![new_id, session_id, at_segment_id])? == 0 { return Err(AppError::Validation("没有可拆分的字幕段".into())); }
        insert_session_tags(&tx, new_id, &tags)?;
        tx.execute("UPDATE session_bookmarks SET session_id = ?1 WHERE session_id = ?2 AND ts_ms >= ?3", params![new_id, session_id, split_ts])?;
        tx.commit()?; Ok(new_id)
    } pub fn import_subtitles(&self, format: &str, content: &str) -> AppResult<i64> {
        let mut conn = self.lock()?; let tx = conn.transaction()?;
        let session_id = match format.trim().to_ascii_lowercase().as_str() {
            "srt" => import_cues(&tx, parse_srt(content)?)?, "vtt" => import_cues(&tx, parse_vtt(content)?)?, "json" => import_json(&tx, content)?,
            other => return Err(AppError::Validation(format!("不支持的导入格式：{other}"))),
        };
        tx.commit()?; Ok(session_id)
    } pub fn sync_bundle(&self) -> AppResult<SyncBundle> {
        let conn = self.lock()?;
        type SessionRow = (i64, String, String, Option<String>, String, String, Option<String>, bool);
        let session_rows: Vec<SessionRow> = {
            let mut stmt = conn.prepare("SELECT id, sync_id, started_at, ended_at, source_lang, target_lang, title, favorite FROM sessions WHERE ephemeral = 0 ORDER BY started_at ASC, id ASC")?;
            let rows = stmt.query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?, row.get(5)?, row.get(6)?, row.get::<_, i64>(7)? != 0)))?.collect::<rusqlite::Result<Vec<_>>>()?;
            rows
        };
        let mut sessions = Vec::new();
        for (id, sync_id, started_at, ended_at, source_lang, target_lang, title, favorite) in session_rows {
            if sync_id.trim().is_empty() { continue; }
            let segments = query_segments(&conn, id)?.into_iter().map(|segment| SyncSegment {
                ts_ms: segment.ts_ms, original: segment.original, translated: segment.translated, translated_secondary: segment.translated_secondary, detected_lang: segment.detected_lang,
                target_lang: segment.target_lang, speaker: segment.speaker, duration_ms: segment.duration_ms, latency_ms: segment.latency_ms, translated_extra: segment.translated_extra,
                edited: segment.edited, translation_skipped: segment.translation_skipped, asr_ms: segment.asr_ms, translate_ms: segment.translate_ms,
            }).collect();
            let mut stmt = conn.prepare("SELECT ts_ms, label, created_at FROM session_bookmarks WHERE session_id = ?1 ORDER BY ts_ms ASC, id ASC")?;
            let bookmarks = stmt.query_map(params![id], |row| Ok(SyncBookmark { ts_ms: row.get(0)?, label: row.get(1)?, created_at: row.get(2)? }))?.collect::<rusqlite::Result<Vec<_>>>()?;
            sessions.push(SyncSession { sync_id, started_at, ended_at, source_lang, target_lang, title, favorite, tags: session_tags(&conn, id)?, segments, bookmarks });
        }
        let mut stmt = conn.prepare("SELECT name, embedding, created_at FROM voiceprints ORDER BY id ASC")?;
        let voiceprints = stmt.query_map([], |row| Ok(SyncVoiceprint { name: row.get(0)?, embedding: hex::encode(row.get::<_, Vec<u8>>(1)?), created_at: row.get(2)? }))?.collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(SyncBundle { version: SYNC_BUNDLE_VERSION, exported_at: now_rfc3339(), sessions, voiceprints })
    } pub fn sync_apply(&self, bundle: &SyncBundle) -> AppResult<SyncResult> {
        let mut conn = self.lock()?; let tx = conn.transaction()?;
        let mut result = SyncResult::default();
        for session in &bundle.sessions {
            let sync_id = session.sync_id.trim();
            if sync_id.is_empty() { result.skipped_sessions = result.skipped_sessions.saturating_add(1); continue; }
            let existing: Option<(i64, Option<String>)> = tx.query_row("SELECT id, title FROM sessions WHERE sync_id = ?1", params![sync_id], |row| Ok((row.get(0)?, row.get(1)?))).optional()?;
            if let Some((existing_id, existing_title)) = existing {
                result.skipped_sessions = result.skipped_sessions.saturating_add(1);
                let local_segments: i64 = tx.query_row("SELECT COUNT(*) FROM segments WHERE session_id = ?1", params![existing_id], |row| row.get(0))?;
                let mut merged = 0u32;
                for segment in &session.segments { if insert_segment(&tx, existing_id, &SegRow::from_sync(segment), true)? > 0 { merged = merged.saturating_add(1); } }
                for bookmark in &session.bookmarks {
                    let created_at = if bookmark.created_at.trim().is_empty() { now_rfc3339() } else { bookmark.created_at.clone() };
                    tx.execute("INSERT INTO session_bookmarks (session_id, ts_ms, label, created_at) SELECT ?1, ?2, ?3, ?4 WHERE NOT EXISTS (SELECT 1 FROM session_bookmarks WHERE session_id = ?1 AND ts_ms = ?2 AND label = ?3)", params![existing_id, bookmark.ts_ms, bookmark.label.trim(), created_at])?;
                }
                let mut merged_tags = session_tags(&tx, existing_id)?;
                merged_tags.extend(session.tags.iter().cloned());
                write_session_tags(&tx, existing_id, &normalize_tags(&merged_tags))?;
                result.merged_segments = result.merged_segments.saturating_add(merged);
                result.conflicts.push(SyncConflict { sync_id: sync_id.to_string(), title: existing_title.or_else(|| session.title.clone()).unwrap_or_default(), local_segments: to_u32(local_segments), remote_segments: to_u32(session.segments.len() as i64), merged_segments: merged });
                continue;
            }
            let started_at = if session.started_at.trim().is_empty() { now_rfc3339() } else { session.started_at.clone() };
            let source_lang = if session.source_lang.trim().is_empty() { "auto".to_string() } else { session.source_lang.clone() };
            let target_lang = if session.target_lang.trim().is_empty() { "zh-CN".to_string() } else { session.target_lang.clone() };
            let tags = normalize_tags(&session.tags);
            let new_id = insert_session(&tx, &SessionInsert { started_at: &started_at, ended_at: session.ended_at.as_deref(), source_lang: &source_lang, target_lang: &target_lang, title: session.title.as_deref(), favorite: session.favorite, tags: &tags, sync_id })?;
            insert_session_tags(&tx, new_id, &tags)?;
            for segment in &session.segments { insert_segment(&tx, new_id, &SegRow::from_sync(segment), false)?; result.imported_segments = result.imported_segments.saturating_add(1); }
            for bookmark in &session.bookmarks {
                let created_at = if bookmark.created_at.trim().is_empty() { now_rfc3339() } else { bookmark.created_at.clone() };
                tx.execute("INSERT INTO session_bookmarks (session_id, ts_ms, label, created_at) VALUES (?1, ?2, ?3, ?4)", params![new_id, bookmark.ts_ms, bookmark.label.trim(), created_at])?;
            }
            result.imported_sessions = result.imported_sessions.saturating_add(1);
        }
        for voiceprint in &bundle.voiceprints {
            let name = voiceprint.name.trim();
            let Ok(embedding) = hex::decode(voiceprint.embedding.trim()) else { continue };
            if name.is_empty() || embedding.is_empty() { continue; }
            let exists = tx.query_row("SELECT EXISTS(SELECT 1 FROM voiceprints WHERE name = ?1 AND embedding = ?2)", params![name, embedding], |row| row.get::<_, bool>(0))?;
            if !exists {
                let created_at = if voiceprint.created_at.trim().is_empty() { now_rfc3339() } else { voiceprint.created_at.clone() };
                tx.execute("INSERT INTO voiceprints (name, embedding, created_at) VALUES (?1, ?2, ?3)", params![name, embedding, created_at])?;
            }
        }
        tx.commit()?; Ok(result)
    } pub fn delete_sessions(&self, ids: &[i64]) -> AppResult<u32> {
        let unique = unique_ids(ids);
        if unique.is_empty() { return Ok(0); }
        let mut conn = self.lock()?; let tx = conn.transaction()?;
        let mut deleted = 0u32;
        for id in &unique { deleted = deleted.saturating_add(to_u32(tx.execute("DELETE FROM sessions WHERE id = ?1", params![id])? as i64)); }
        tx.commit()?;
        drop(conn);
        for id in &unique { remove_audio_file(*id); }
        Ok(deleted)
    } pub fn delete_segments(&self, ids: &[i64]) -> AppResult<u32> {
        let unique = unique_ids(ids);
        if unique.is_empty() { return Ok(0); }
        let mut conn = self.lock()?; let tx = conn.transaction()?;
        let mut deleted = 0u32;
        for id in &unique { deleted = deleted.saturating_add(to_u32(tx.execute("DELETE FROM segments WHERE id = ?1", params![id])? as i64)); }
        tx.commit()?; Ok(deleted)
    } pub fn set_sessions_tags(&self, ids: &[i64], tags: &[String]) -> AppResult<u32> {
        let unique = unique_ids(ids);
        if unique.is_empty() { return Ok(0); }
        let mut conn = self.lock()?; let tx = conn.transaction()?;
        let mut updated = 0u32;
        for id in &unique { if session_exists(&tx, *id)? { write_session_tags(&tx, *id, tags)?; updated = updated.saturating_add(1); } }
        tx.commit()?; Ok(updated)
    } pub fn replace_in_session(&self, session_id: i64, query: &str, replacement: &str, fields: &str) -> AppResult<u32> {
        let needle = query.trim();
        if needle.is_empty() { return Err(AppError::Validation("查找内容不能为空".into())); }
        let mode = match fields.trim().to_ascii_lowercase().as_str() {
            "original" => "original", "translated" => "translated", "both" => "both",
            other => return Err(AppError::Validation(format!("不支持的替换范围：{other}"))),
        };
        let mut conn = self.lock()?; let tx = conn.transaction()?;
        if !session_exists(&tx, session_id)? { return Err(not_found("会话", session_id)); }
        let mut changed = 0u32;
        for segment in query_segments(&tx, session_id)? {
            let replace = |text: &str| text.replace(needle, replacement);
            let (in_original, in_translated) = (mode == "original" || mode == "both", mode == "translated" || mode == "both");
            let next_original = if in_original { replace(&segment.original) } else { segment.original.clone() };
            let next_translated = if in_translated && segment.translated.is_some() { segment.translated.as_deref().map(replace) } else { segment.translated.clone() };
            let next_secondary = if in_translated && segment.translated_secondary.is_some() { segment.translated_secondary.as_deref().map(replace) } else { segment.translated_secondary.clone() };
            if next_original == segment.original && next_translated == segment.translated && next_secondary == segment.translated_secondary { continue; }
            let skipped = if next_translated.is_some() { false } else { segment.translation_skipped };
            tx.execute("UPDATE segments SET original = ?1, translated = ?2, translated_secondary = ?3, edited = 1, translation_skipped = ?4 WHERE id = ?5", params![next_original, next_translated, next_secondary, i64::from(skipped), segment.id])?;
            changed = changed.saturating_add(1);
        }
        tx.commit()?; Ok(changed)
    } pub fn update_segment_speaker(&self, segment_id: i64, speaker: Option<&str>) -> AppResult<SubtitleSegment> {
        let normalized = speaker.map(str::trim).filter(|value| !value.is_empty());
        let conn = self.lock()?;
        execute_existing(&conn, "UPDATE segments SET speaker = ?1 WHERE id = ?2", params![normalized, segment_id], "字幕段", segment_id)?; query_segment(&conn, segment_id)
    } pub fn remember_translation(&self, source: &str, target_lang: &str, translated: &str) -> AppResult<()> {
        let (source, target_lang, translated) = (source.trim(), target_lang.trim(), translated.trim());
        if source.is_empty() || target_lang.is_empty() || translated.is_empty() || source.chars().count() > 2000 || translated.chars().count() > 2000 { return Ok(()); }
        self.lock()?.execute("INSERT INTO translation_memory (source, target_lang, translated, updated_at) VALUES (?1, ?2, ?3, ?4) ON CONFLICT(source, target_lang) DO UPDATE SET translated = excluded.translated, updated_at = excluded.updated_at", params![source, target_lang, translated, now_rfc3339()])?;
        Ok(())
    } pub fn lookup_translation_memory(&self, source: &str, target_lang: &str) -> AppResult<Option<String>> {
        let (source, target_lang) = (source.trim(), target_lang.trim());
        if source.is_empty() || target_lang.is_empty() { return Ok(None); }
        Ok(self.lock()?.query_row("SELECT translated FROM translation_memory WHERE source = ?1 AND target_lang = ?2", params![source, target_lang], |row| row.get::<_, String>(0)).optional()?)
    } pub fn list_translation_memory(&self) -> AppResult<Vec<TranslationMemoryEntry>> {
        let conn = self.lock()?; let mut stmt = conn.prepare("SELECT id, source, target_lang, translated, updated_at FROM translation_memory ORDER BY updated_at DESC, id DESC LIMIT 500")?;
        let rows = stmt.query_map([], |row| Ok(TranslationMemoryEntry { id: row.get(0)?, source: row.get(1)?, target_lang: row.get(2)?, translated: row.get(3)?, updated_at: row.get(4)? }))?.collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(rows)
    } pub fn delete_translation_memory(&self, id: i64) -> AppResult<()> {
        execute_existing(&*self.lock()?, "DELETE FROM translation_memory WHERE id = ?1", params![id], "译文偏好", id)
    } pub fn clear_translation_memory(&self) -> AppResult<u32> { Ok(to_u32(self.lock()?.execute("DELETE FROM translation_memory", [])? as i64)) }
    pub fn mark_session_ephemeral(&self, session_id: i64) -> AppResult<()> {
        execute_existing(&*self.lock()?, "UPDATE sessions SET ephemeral = 1 WHERE id = ?1", params![session_id], "会话", session_id)
    } pub fn purge_ephemeral_sessions(&self) -> AppResult<u32> {
        let mut conn = self.lock()?;
        let ids: Vec<i64> = { let mut stmt = conn.prepare("SELECT id FROM sessions WHERE ephemeral = 1")?; let rows = stmt.query_map([], |row| row.get(0))?.collect::<rusqlite::Result<Vec<_>>>()?; rows };
        if ids.is_empty() { return Ok(0); }
        let tx = conn.transaction()?;
        for id in &ids { tx.execute("DELETE FROM sessions WHERE id = ?1", params![id])?; }
        tx.commit()?;
        drop(conn);
        for id in &ids { remove_audio_file(*id); }
        Ok(to_u32(ids.len() as i64))
    }
}

fn format_rfc3339_ms(ms: i64) -> String { Local.timestamp_millis_opt(ms).single().map(|dt| dt.to_rfc3339_opts(SecondsFormat::Secs, false)).unwrap_or_else(now_rfc3339) }
fn read_wav_parts(path: &Path) -> AppResult<(Vec<u8>, Vec<u8>)> {
    let data = fs::read(path)?;
    if data.len() < 12 || &data[0..4] != b"RIFF" || &data[8..12] != b"WAVE" { return Err(AppError::Validation("不是有效的 WAV 文件".into())); }
    let (mut pos, mut fmt, mut pcm) = (12usize, None, None);
    while pos + 8 <= data.len() {
        let id = &data[pos..pos + 4];
        let size = u32::from_le_bytes([data[pos + 4], data[pos + 5], data[pos + 6], data[pos + 7]]) as usize;
        let start = pos + 8;
        let end = start.checked_add(size).filter(|end| *end <= data.len()).ok_or_else(|| AppError::Validation("WAV 数据块长度无效".into()))?;
        if id == b"fmt " { fmt = Some(data[start..end].to_vec()); } else if id == b"data" { pcm = Some(data[start..end].to_vec()); }
        pos = end + (size & 1);
    }
    Ok((fmt.ok_or_else(|| AppError::Validation("WAV 缺少 fmt 块".into()))?, pcm.ok_or_else(|| AppError::Validation("WAV 缺少 data 块".into()))?))
}
fn concat_wav_files(files: &[PathBuf], target: &Path) -> AppResult<bool> {
    let (mut fmt, mut pcm_all): (Option<Vec<u8>>, Vec<u8>) = (None, Vec::new());
    for file in files {
        let (file_fmt, file_pcm) = match read_wav_parts(file) { Ok(parts) => parts, Err(err) => { log::warn!("跳过无法解析的音频文件（{}）：{err}", file.display()); continue; } };
        match &fmt {
            None => { fmt = Some(file_fmt); pcm_all.extend_from_slice(&file_pcm); }
            Some(existing) if *existing == file_fmt => pcm_all.extend_from_slice(&file_pcm),
            Some(_) => log::warn!("跳过音频格式不一致的文件：{}", file.display()),
        }
    }
    let Some(fmt) = fmt else { return Ok(false) };
    if pcm_all.is_empty() { return Ok(false); }
    let pad = pcm_all.len() % 2;
    let riff_size = 4u32 + 8 + fmt.len() as u32 + 8 + pcm_all.len() as u32 + pad as u32;
    let mut out = Vec::with_capacity(8 + riff_size as usize);
    out.extend_from_slice(b"RIFF"); out.extend_from_slice(&riff_size.to_le_bytes()); out.extend_from_slice(b"WAVEfmt ");
    out.extend_from_slice(&(fmt.len() as u32).to_le_bytes()); out.extend_from_slice(&fmt); out.extend_from_slice(b"data");
    out.extend_from_slice(&(pcm_all.len() as u32).to_le_bytes()); out.extend_from_slice(&pcm_all);
    if pad == 1 { out.push(0); }
    if let Some(parent) = target.parent().filter(|parent| !parent.as_os_str().is_empty()) { fs::create_dir_all(parent)?; }
    fs::write(target, out)?;
    Ok(true)
}
fn merge_session_audio(source_ids: &[i64], new_id: i64) {
    let files: Vec<PathBuf> = source_ids.iter().map(|id| audio_file_path(*id)).filter(|path| path.is_file()).collect();
    if files.is_empty() { return; }
    match concat_wav_files(&files, &audio_file_path(new_id)) {
        Ok(true) => for file in &files { if let Err(err) = fs::remove_file(file) { log::warn!("删除已合并的会话音频失败（{}）：{err}", file.display()); } },
        Ok(false) => log::warn!("合并会话音频失败：没有可用的 WAV 数据"),
        Err(err) => log::warn!("合并会话音频失败：{err}"),
    }
}

#[derive(Clone, Debug)]
struct ParsedCue { start_ms: i64, end_ms: i64, text: String }
fn parse_timestamp(raw: &str) -> Option<i64> {
    let token = raw.split_whitespace().next()?;
    let (clock, frac) = token.split_once(',').or_else(|| token.split_once('.')).unwrap_or((token, "0"));
    let (hours, minutes, seconds) = match clock.split(':').collect::<Vec<_>>().as_slice() {
        [h, m, s] => (h.parse::<i64>().ok()?, m.parse::<i64>().ok()?, s.parse::<i64>().ok()?),
        [m, s] => (0, m.parse::<i64>().ok()?, s.parse::<i64>().ok()?),
        _ => return None,
    };
    let digits: String = frac.chars().take_while(|ch| ch.is_ascii_digit()).collect();
    if digits.len() < frac.len() { return None; }
    let millis = match digits.len() { 0 => 0, 1 => digits.parse::<i64>().ok()? * 100, 2 => digits.parse::<i64>().ok()? * 10, _ => digits[..3].parse::<i64>().ok()? };
    Some((hours * 3600 + minutes * 60 + seconds) * 1000 + millis)
}
fn parse_timing_line(line: &str) -> AppResult<(i64, i64)> {
    let (start_raw, end_raw) = line.split_once("-->").ok_or_else(|| AppError::Validation("字幕时间轴格式无效".into()))?;
    let start = parse_timestamp(start_raw).ok_or_else(|| AppError::Validation(format!("无法解析开始时间：{}", start_raw.trim())))?;
    let end = parse_timestamp(end_raw).ok_or_else(|| AppError::Validation(format!("无法解析结束时间：{}", end_raw.trim())))?;
    Ok((start, end.max(start)))
}
fn blocks_of_lines(content: &str) -> Vec<Vec<&str>> {
    let mut blocks = Vec::new();
    let mut current: Vec<&str> = Vec::new();
    for line in content.lines() {
        if line.trim().is_empty() { if !current.is_empty() { blocks.push(std::mem::take(&mut current)); } } else { current.push(line); }
    }
    if !current.is_empty() { blocks.push(current); }
    blocks
}
fn parse_srt(content: &str) -> AppResult<Vec<ParsedCue>> {
    let normalized = content.trim_start_matches('\u{feff}').replace("\r\n", "\n").replace('\r', "\n");
    let mut cues = Vec::new();
    for block in blocks_of_lines(&normalized) {
        let timing_index = block.iter().position(|line| line.contains("-->")).ok_or_else(|| AppError::Validation("SRT 字幕块缺少时间轴".into()))?;
        let (start_ms, end_ms) = parse_timing_line(block[timing_index])?;
        let text = block[timing_index + 1..].join("\n").trim().to_string();
        if !text.is_empty() { cues.push(ParsedCue { start_ms, end_ms, text }); }
    }
    Ok(cues)
}
fn strip_vtt_markup(text: &str) -> String {
    let (mut out, mut in_tag) = (String::new(), false);
    for ch in text.chars() { match ch { '<' => in_tag = true, '>' => in_tag = false, _ if !in_tag => out.push(ch), _ => {} } }
    out.replace("&amp;", "&").replace("&lt;", "<").replace("&gt;", ">").replace("&nbsp;", " ").replace("&lrm;", "").replace("&rlm;", "")
}
fn parse_vtt(content: &str) -> AppResult<Vec<ParsedCue>> {
    let normalized = content.trim_start_matches('\u{feff}').replace("\r\n", "\n").replace('\r', "\n");
    let mut cues = Vec::new();
    for block in blocks_of_lines(&normalized) {
        let first = block[0].trim();
        if first.starts_with("WEBVTT") || first.starts_with("NOTE") || first.starts_with("STYLE") || first.starts_with("REGION") { continue; }
        let Some(timing_index) = block.iter().position(|line| line.contains("-->")) else { continue };
        let (start_ms, end_ms) = parse_timing_line(block[timing_index])?;
        let text = strip_vtt_markup(&block[timing_index + 1..].join("\n")).trim().to_string();
        if !text.is_empty() { cues.push(ParsedCue { start_ms, end_ms, text }); }
    }
    Ok(cues)
}
fn import_cues(tx: &rusqlite::Transaction<'_>, cues: Vec<ParsedCue>) -> AppResult<i64> {
    if cues.is_empty() { return Err(AppError::Validation("未解析到任何字幕".into())); }
    let base_ms = Local::now().timestamp_millis();
    let (started_at, ended_at) = (format_rfc3339_ms(base_ms), format_rfc3339_ms(base_ms + cues.iter().map(|cue| cue.end_ms).max().unwrap_or(0)));
    let (title, sync_id) = (auto_title(&cues[0].text, None), Uuid::new_v4().to_string());
    let session_id = insert_session(tx, &SessionInsert { started_at: &started_at, ended_at: Some(&ended_at), source_lang: "auto", target_lang: "zh-CN", title: title.as_deref(), favorite: false, tags: &[], sync_id: &sync_id })?;
    for cue in cues {
        let duration = (cue.end_ms - cue.start_ms).clamp(1, i64::from(u32::MAX)) as u32;
        insert_segment(tx, session_id, &SegRow { ts_ms: base_ms + cue.start_ms, original: &cue.text, translated: None, translated_secondary: None, detected_lang: None, target_lang: None, speaker: None, duration_ms: duration, latency_ms: 0, translated_extra: &[], edited: false, translation_skipped: true, asr_ms: 0, translate_ms: 0 }, false)?;
    }
    Ok(session_id)
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct JsonSessionMeta { started_at: Option<String>, ended_at: Option<String>, source_lang: Option<String>, target_lang: Option<String>, title: Option<String>, favorite: bool, tags: Vec<String> }
#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct JsonSegment {
    ts_ms: i64, original: String, translated: Option<String>, translated_secondary: Option<String>, detected_lang: Option<String>, target_lang: Option<String>, speaker: Option<String>,
    duration_ms: u32, latency_ms: u32, translated_extra: Vec<String>, edited: bool, translation_skipped: bool, asr_ms: u32, translate_ms: u32,
}
fn import_json(tx: &rusqlite::Transaction<'_>, content: &str) -> AppResult<i64> {
    let value: serde_json::Value = serde_json::from_str(content).map_err(|err| AppError::Validation(format!("JSON 字幕格式无效：{err}")))?;
    let (meta, segments_value): (JsonSessionMeta, Vec<serde_json::Value>) = match &value {
        serde_json::Value::Array(items) => (JsonSessionMeta::default(), items.clone()),
        serde_json::Value::Object(map) => {
            let segments = map.get("segments").and_then(|item| item.as_array()).cloned().ok_or_else(|| AppError::Validation("JSON 字幕缺少 segments 数组".into()))?;
            let meta = match map.get("session") { Some(session) => serde_json::from_value(session.clone()).map_err(|err| AppError::Validation(format!("JSON 会话信息无效：{err}")))?, None => JsonSessionMeta::default() };
            (meta, segments)
        }
        _ => return Err(AppError::Validation("JSON 字幕格式无效".into())),
    };
    let mut segments = Vec::new();
    for item in segments_value {
        let segment: JsonSegment = serde_json::from_value(item).map_err(|err| AppError::Validation(format!("JSON 字幕段无效：{err}")))?;
        if !segment.original.trim().is_empty() { segments.push(segment); }
    }
    if segments.is_empty() { return Err(AppError::Validation("未解析到任何字幕".into())); }
    let clean = |value: Option<&str>, fallback: &str| value.map(str::trim).filter(|value| !value.is_empty()).unwrap_or(fallback).to_string();
    let started_at = meta.started_at.as_deref().map(str::trim).filter(|value| !value.is_empty()).map(str::to_string).unwrap_or_else(now_rfc3339);
    let base_ms = chrono::DateTime::parse_from_rfc3339(&started_at).map(|dt| dt.timestamp_millis()).unwrap_or_else(|_| Local::now().timestamp_millis());
    let (source_lang, target_lang) = (clean(meta.source_lang.as_deref(), "auto"), clean(meta.target_lang.as_deref(), "zh-CN"));
    let title = meta.title.as_deref().map(str::trim).filter(|value| !value.is_empty()).map(str::to_string).or_else(|| auto_title(&segments[0].original, segments[0].translated.as_deref()));
    let (tags, sync_id) = (normalize_tags(&meta.tags), Uuid::new_v4().to_string());
    let session_id = insert_session(tx, &SessionInsert { started_at: &started_at, ended_at: meta.ended_at.as_deref(), source_lang: &source_lang, target_lang: &target_lang, title: title.as_deref(), favorite: meta.favorite, tags: &tags, sync_id: &sync_id })?;
    insert_session_tags(tx, session_id, &tags)?;
    for (index, segment) in segments.iter().enumerate() {
        insert_segment(tx, session_id, &SegRow {
            ts_ms: if segment.ts_ms > 0 { segment.ts_ms } else { base_ms + index as i64 * 1000 }, original: segment.original.trim(), translated: segment.translated.as_deref(),
            translated_secondary: segment.translated_secondary.as_deref(), detected_lang: segment.detected_lang.as_deref(), target_lang: segment.target_lang.as_deref(),
            speaker: segment.speaker.as_deref(), duration_ms: segment.duration_ms.max(300), latency_ms: segment.latency_ms, translated_extra: &segment.translated_extra,
            edited: segment.edited, translation_skipped: segment.translation_skipped, asr_ms: segment.asr_ms, translate_ms: segment.translate_ms,
        }, false)?;
    }
    Ok(session_id)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn open_store(dir: &tempfile::TempDir) -> SqliteHistoryStore { SqliteHistoryStore::open(&dir.path().join("shio.db"), None).unwrap() }
    fn seg<'a>(ts_ms: i64, original: &'a str, translated: Option<&'a str>) -> NewSegment<'a> {
        NewSegment { ts_ms, original, translated, translated_secondary: None, detected_lang: Some("en"), target_lang: Some("zh-CN"), speaker: None, duration_ms: 500, latency_ms: 100, translated_extra: &[], edited: false, translation_skipped: false, asr_ms: 0, translate_ms: 0 }
    }
    #[test]
    fn tags_bookmarks_merge_import_and_sync() {
        let dir = tempfile::tempdir().unwrap();
        let store = open_store(&dir);
        let (a, b) = (store.create_session("en", "zh-CN").unwrap(), store.create_session("en", "zh-CN").unwrap());
        assert_eq!(store.set_session_tags(a, &[" 会议 ".into(), "产品".into(), "会议".into()]).unwrap(), vec!["产品".to_string(), "会议".to_string()]);
        store.set_session_tags(b, &["个人".into()]).unwrap();
        store.delete_session(b).unwrap();
        assert_eq!((store.list_tags().unwrap(), store.set_session_tags(9999, &["x".into()]).is_err()), (vec!["产品".to_string(), "会议".to_string()], true));
        let session = store.create_session("en", "zh-CN").unwrap();
        let (second, first) = (store.add_bookmark(session, 2_000, "重点").unwrap(), store.add_bookmark(session, 1_000, "  开头  ").unwrap());
        assert_eq!((first.label.as_str(), store.list_bookmarks(session).unwrap().iter().map(|b| b.id).collect::<Vec<_>>(), store.add_bookmark(session, 1_000, " ").is_err()), ("开头", vec![first.id, second.id], true));
        store.delete_bookmark(first.id).unwrap();
        let (m1, m2) = (store.create_session("en", "zh-CN").unwrap(), store.create_session("ja", "zh-CN").unwrap());
        store.add_segment(m1, seg(9_400, "first", Some("第一"))).unwrap();
        store.add_segment(m2, seg(9_000, "zeroth", Some("零"))).unwrap();
        store.add_bookmark(m1, 9_600, "书签一").unwrap();
        let merged = store.merge_sessions(&[m1, m2], Some("合并会议")).unwrap();
        assert_eq!((store.session_segments(merged).unwrap().iter().map(|s| (s.original.as_str(), s.ts_ms)).collect::<Vec<_>>(), store.list_bookmarks(merged).unwrap()[0].ts_ms), (vec![("first", 9_400), ("zeroth", 9_900)], 9_600));
        let b = store.add_segment(merged, seg(12_000, "b", Some("乙"))).unwrap();
        let new_id = store.split_session(merged, b).unwrap();
        assert_eq!((store.session_segments(merged).unwrap().len(), store.session_segments(new_id).unwrap()[0].id), (2, b));
        let srt_session = store.import_subtitles("srt", "1\n00:00:01,000 --> 00:00:02,500\nHello there\n").unwrap();
        assert_eq!((store.session_segments(srt_session).unwrap()[0].original.as_str(), store.session_segments(srt_session).unwrap()[0].duration_ms, store.import_subtitles("txt", "x").is_err()), ("Hello there", 1500, true));
        let json_session = store.import_subtitles("json", r#"{"session":{"sourceLang":"ja","title":"导入测试"},"segments":[{"tsMs":1000,"original":"こんにちは","translated":"你好","durationMs":700}]}"#).unwrap();
        assert_eq!((store.session_segments(json_session).unwrap()[0].translated.as_deref(), store.list_sessions().unwrap().into_iter().find(|s| s.id == json_session).unwrap().title.as_deref()), (Some("你好"), Some("导入测试")));
        let (sync_dir, other_dir) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let sync_store = open_store(&sync_dir);
        let session = sync_store.create_session("en", "zh-CN").unwrap();
        let seg_id = sync_store.add_segment(session, seg(1_000, "sync me", Some("同步我"))).unwrap();
        sync_store.set_segment_embedding(seg_id, &[0.5, 0.5]).unwrap();
        sync_store.register_voiceprint("Alice", seg_id).unwrap();
        let bundle = sync_store.sync_bundle().unwrap();
        let other = open_store(&other_dir);
        let imported = other.sync_apply(&bundle).unwrap();
        assert_eq!((imported.imported_sessions, imported.imported_segments, other.list_voiceprints().unwrap().len(), other.match_voiceprint(&[0.5, 0.5], 0.9).unwrap().as_deref(), other.sync_apply(&bundle).unwrap().skipped_sessions), (1, 1, 1, Some("Alice"), 1));
    }

    #[test]
    fn speakers_voiceprints_runtime_usage_and_glossary_candidates() {
        let dir = tempfile::tempdir().unwrap();
        let store = open_store(&dir);
        // 说话人重命名
        let session = store.create_session("en", "zh-CN").unwrap();
        assert!(matches!(store.rename_speaker(9999, "A", "B").unwrap_err(), AppError::NotFound(_)));
        assert!(matches!(store.rename_speaker(session, " ", "B").unwrap_err(), AppError::Validation(_)));
        assert!(matches!(store.rename_speaker(session, "A", "").unwrap_err(), AppError::Validation(_)));
        let with_speaker = store.add_segment(session, NewSegment { speaker: Some("Alice"), ..seg(1_000, "hello", Some("你好")) }).unwrap();
        let other = store.add_segment(session, NewSegment { speaker: Some("Bob"), ..seg(2_000, "world", Some("世界")) }).unwrap();
        assert_eq!(store.rename_speaker(session, " Alice ", " Carol ").unwrap(), 1);
        assert_eq!(store.segment(with_speaker).unwrap().speaker.as_deref(), Some("Carol"));
        assert_eq!(store.segment(other).unwrap().speaker.as_deref(), Some("Bob"));
        // 声纹
        assert!(matches!(store.set_segment_embedding(9999, &[1.0]).unwrap_err(), AppError::NotFound(_)));
        assert_eq!(store.match_voiceprint(&[], 0.5).unwrap(), None);
        assert!(matches!(store.register_voiceprint(" ", with_speaker).unwrap_err(), AppError::Validation(_)));
        assert!(matches!(store.register_voiceprint("Alice", 9999).unwrap_err(), AppError::NotFound(_)));
        let no_emb = store.register_voiceprint("Alice", with_speaker).unwrap_err();
        assert_eq!(no_emb.code(), "voiceprint.no_embedding");
        store.set_segment_embedding(with_speaker, &[1.0, 0.0]).unwrap();
        store.set_segment_embedding(other, &[0.0, 1.0]).unwrap();
        let vp1 = store.register_voiceprint("  Alice  ", with_speaker).unwrap();
        assert_eq!((vp1.name.as_str(), vp1.samples), ("Alice", 1));
        let vp2 = store.register_voiceprint("Alice", with_speaker).unwrap();
        assert_eq!(vp2.samples, 2);
        let vp3 = store.register_voiceprint("Bob", other).unwrap();
        let listed = store.list_voiceprints().unwrap();
        assert_eq!(listed.iter().map(|v| (v.id, v.name.as_str(), v.samples)).collect::<Vec<_>>(), vec![(vp1.id, "Alice", 2), (vp3.id, "Bob", 1)]);
        assert_eq!(store.match_voiceprint(&[0.99, 0.01], 0.9).unwrap().as_deref(), Some("Alice"));
        assert_eq!(store.match_voiceprint(&[0.0, 0.0], 0.9).unwrap(), None);
        assert!(matches!(store.delete_voiceprint(9999).unwrap_err(), AppError::NotFound(_)));
        store.delete_voiceprint(vp1.id).unwrap();
        assert_eq!(store.list_voiceprints().unwrap().iter().map(|v| v.name.as_str()).collect::<Vec<_>>(), vec!["Bob"]);
        // 用量统计
        store.record_usage("llm", 100, Some(1_000), Some(500), 200, true).unwrap();
        store.record_usage(" llm ", 50, None, None, 100, false).unwrap();
        store.record_usage("google", 20, None, None, 50, true).unwrap();
        store.record_usage("old", 1, None, None, 1, true).unwrap();
        store.lock().unwrap().execute("UPDATE usage_events SET ts = '2020-01-01T00:00:00Z' WHERE provider = 'old'", []).unwrap();
        let report = store.usage_report(0, 2.0, 4.0).unwrap();
        assert_eq!((report.days, report.total_requests, report.total_failures, report.total_chars, report.total_tokens_in, report.total_tokens_out), (0, 4, 1, 171, 1_000, 500));
        assert!((report.estimated_cost - 0.004).abs() < 1e-9);
        let llm = report.providers.iter().find(|p| p.provider == "llm").unwrap();
        assert_eq!((llm.requests, llm.failures, llm.chars, llm.tokens_in, llm.tokens_out, llm.avg_latency_ms), (2, 1, 150, 1_000, 500, 150));
        assert!((llm.estimated_cost - 0.004).abs() < 1e-9);
        assert!(report.daily.iter().any(|day| day.date == "2020-01-01" && day.requests == 1));
        let today = Local::now().date_naive();
        let recent = store.usage_report(7, -5.0, -1.0).unwrap();
        assert_eq!((recent.days, recent.daily.len(), recent.estimated_cost), (7, 7, 0.0));
        assert_eq!(recent.daily.last().unwrap().date, today.format("%Y-%m-%d").to_string());
        let clamped = store.usage_report(99_999, 1.0, 1.0).unwrap();
        assert_eq!(clamped.days, 3650);
        assert!(clamped.daily.len() >= 7);
        // 运行时计数
        assert_eq!(store.load_runtime_counters().unwrap(), RuntimeCounters::default());
        let counters = RuntimeCounters { dropped: 1, retries: 2, reconnects: 3, fallbacks: 4, failures: 5, last_provider: Some("llm".into()) };
        store.save_runtime_counters(&counters).unwrap();
        store.save_runtime_counters(&RuntimeCounters { dropped: 9, last_provider: None, ..Default::default() }).unwrap();
        let loaded = store.load_runtime_counters().unwrap();
        assert_eq!((loaded.dropped, loaded.retries, loaded.reconnects, loaded.fallbacks, loaded.failures, loaded.last_provider), (9, 0, 0, 0, 0, None));
        { let conn = store.lock().unwrap(); conn.execute("UPDATE runtime_counters SET value = 'not-a-number' WHERE key = 'dropped'", []).unwrap(); conn.execute("INSERT INTO runtime_counters (key, value) VALUES ('unknown', '7')", []).unwrap(); }
        let loaded = store.load_runtime_counters().unwrap();
        assert_eq!((loaded.dropped, loaded.last_provider), (0, None));
        // 术语候选
        assert!(matches!(store.glossary_candidates(Some(9999), None).unwrap_err(), AppError::NotFound(_)));
        let g1 = store.create_session("en", "zh-CN").unwrap();
        store.add_segment(g1, seg(1_000, " hello ", Some("你好"))).unwrap();
        store.add_segment(g1, seg(2_000, "hello", Some("您好"))).unwrap();
        store.add_segment(g1, seg(3_000, "repeat", Some("重复"))).unwrap();
        store.add_segment(g1, seg(4_000, "repeat", Some("重复"))).unwrap();
        store.add_segment(g1, seg(5_000, "once", Some("一次"))).unwrap();
        store.add_segment(g1, seg(6_000, "edited", Some("已编辑"))).unwrap();
        store.add_segment(g1, seg(7_000, "empty", Some("   "))).unwrap();
        store.lock().unwrap().execute("UPDATE segments SET edited = 1 WHERE original = 'edited'", []).unwrap();
        let candidates = store.glossary_candidates(Some(g1), None).unwrap();
        let pairs: Vec<(&str, &str, u32)> = candidates.iter().map(|c| (c.source.as_str(), c.target.as_str(), c.count)).collect();
        assert!(pairs.contains(&("hello", "你好", 1)) && pairs.contains(&("hello", "您好", 1)) && pairs.contains(&("repeat", "重复", 2)) && pairs.contains(&("edited", "已编辑", 1)));
        assert!(!pairs.iter().any(|(source, _, _)| *source == "once" || *source == "empty"));
        assert_eq!(store.glossary_candidates(Some(g1), Some(1)).unwrap().len(), 1);
        let eph = store.create_session("en", "zh-CN").unwrap();
        store.add_segment(eph, seg(1_000, "hidden", Some("隐藏"))).unwrap();
        store.mark_session_ephemeral(eph).unwrap();
        assert!(matches!(store.mark_session_ephemeral(9999).unwrap_err(), AppError::NotFound(_)));
        let all = store.glossary_candidates(None, None).unwrap();
        assert!(all.iter().any(|c| c.source == "repeat") && !all.iter().any(|c| c.source == "hidden"));
        assert!(!store.list_tags().unwrap().iter().any(|t| t == "x"));
        assert_eq!(store.purge_ephemeral_sessions().unwrap(), 1);
        assert_eq!(store.purge_ephemeral_sessions().unwrap(), 0);
        assert!(store.segment(9999).is_err());
    }

    #[test]
    fn bulk_delete_replace_translation_memory_and_ephemeral_rules() {
        let dir = tempfile::tempdir().unwrap();
        let store = open_store(&dir);
        let (s1, s2) = (store.create_session("en", "zh-CN").unwrap(), store.create_session("en", "zh-CN").unwrap());
        let a = store.add_segment(s1, seg(1_000, "hello world", Some("你好 世界"))).unwrap();
        let b = store.add_segment(s1, NewSegment { translation_skipped: true, ..seg(2_000, "only original", None) }).unwrap();
        let c = store.add_segment(s2, seg(3_000, "second", Some("第二"))).unwrap();
        // 批量标签
        assert_eq!(store.set_sessions_tags(&[], &["x".into()]).unwrap(), 0);
        assert_eq!(store.set_sessions_tags(&[s1, s1, 9999], &[" 标签 ".to_string(), "标签".into(), "".into()]).unwrap(), 1);
        assert_eq!(store.list_tags().unwrap(), vec!["标签".to_string()]);
        // 替换
        assert!(matches!(store.replace_in_session(s1, "  ", "x", "both").unwrap_err(), AppError::Validation(_)));
        assert!(matches!(store.replace_in_session(s1, "hello", "x", "bogus").unwrap_err(), AppError::Validation(_)));
        assert!(matches!(store.replace_in_session(9999, "hello", "x", "both").unwrap_err(), AppError::NotFound(_)));
        assert_eq!(store.replace_in_session(s1, "hello", "hi", "original").unwrap(), 1);
        assert_eq!(store.replace_in_session(s1, "世界", "地球", "translated").unwrap(), 1);
        assert_eq!(store.replace_in_session(s1, "zzz", "x", "both").unwrap(), 0);
        let updated = store.segment(a).unwrap();
        assert_eq!((updated.original.as_str(), updated.translated.as_deref(), updated.edited), ("hi world", Some("你好 地球"), true));
        // 替换使原文匹配而译文为空的段在 translated 范围不改变；both 范围编辑原文并保留 translation_skipped
        assert_eq!(store.replace_in_session(s1, "only", "just", "translated").unwrap(), 0);
        assert_eq!(store.replace_in_session(s1, "only", "just", "both").unwrap(), 1);
        assert!(store.segment(b).unwrap().translation_skipped);
        // 更新说话人
        assert!(matches!(store.update_segment_speaker(9999, Some("A")).unwrap_err(), AppError::NotFound(_)));
        assert_eq!(store.update_segment_speaker(a, Some("  ")).unwrap().speaker, None);
        assert_eq!(store.update_segment_speaker(a, Some(" Alice ")).unwrap().speaker.as_deref(), Some("Alice"));
        // 译文记忆
        store.remember_translation("  ", "zh-CN", "x").unwrap();
        store.remember_translation("a", "zh-CN", &"长".repeat(2001)).unwrap();
        store.remember_translation(" hello ", "zh-CN", " 你好 ").unwrap();
        store.remember_translation("hello", "zh-CN", "您好").unwrap();
        assert_eq!(store.lookup_translation_memory(" hello ", "zh-CN").unwrap().as_deref(), Some("您好"));
        assert_eq!(store.lookup_translation_memory("", "zh-CN").unwrap(), None);
        assert_eq!(store.lookup_translation_memory("hello", "").unwrap(), None);
        let entries = store.list_translation_memory().unwrap();
        assert_eq!((entries.len(), entries[0].source.as_str(), entries[0].translated.as_str()), (1, "hello", "您好"));
        assert!(matches!(store.delete_translation_memory(9999).unwrap_err(), AppError::NotFound(_)));
        store.delete_translation_memory(entries[0].id).unwrap();
        assert!(store.list_translation_memory().unwrap().is_empty());
        store.remember_translation("a", "zh-CN", "甲").unwrap();
        store.remember_translation("b", "zh-CN", "乙").unwrap();
        assert_eq!(store.clear_translation_memory().unwrap(), 2);
        assert_eq!(store.clear_translation_memory().unwrap(), 0);
        // 批量删除字幕段
        assert_eq!(store.delete_segments(&[]).unwrap(), 0);
        assert_eq!(store.delete_segments(&[b, b, 9999]).unwrap(), 1);
        assert!(store.segment(b).is_err());
        assert_eq!(store.segment(c).unwrap().original, "second");
        // 批量删除会话（含标签级联）
        assert_eq!(store.delete_sessions(&[]).unwrap(), 0);
        assert_eq!(store.delete_sessions(&[s1, s1, 9999]).unwrap(), 1);
        assert!(store.session_segments(s1).unwrap().is_empty());
        assert_eq!(store.session_segments(s2).unwrap().len(), 1);
        // 同步：空 sync_id、默认值、无效声纹与重复书签
        let bundle = SyncBundle {
            version: SYNC_BUNDLE_VERSION, exported_at: String::new(),
            sessions: vec![
                SyncSession { sync_id: "   ".into(), ..Default::default() },
                SyncSession {
                    sync_id: "new-sync".into(), started_at: "  ".into(), ended_at: None, source_lang: " ".into(), target_lang: "".into(), title: None, favorite: true,
                    tags: vec![" b ".into(), "a".into(), "b".into()],
                    segments: vec![crate::storage::sync::SyncSegment { ts_ms: 1_000, original: "synced".into(), translated: Some("同步".into()), duration_ms: 0, ..Default::default() }],
                    bookmarks: vec![crate::storage::sync::SyncBookmark { ts_ms: 500, label: " 书签 ".into(), created_at: " ".into() }],
                },
            ],
            voiceprints: vec![
                SyncVoiceprint { name: "bad".into(), embedding: "zz".into(), created_at: String::new() },
                SyncVoiceprint { name: " ".into(), embedding: "0102".into(), created_at: String::new() },
                SyncVoiceprint { name: "Valid".into(), embedding: "0102".into(), created_at: " ".into() },
            ],
        };
        let result = store.sync_apply(&bundle).unwrap();
        assert_eq!((result.skipped_sessions, result.imported_sessions, result.imported_segments), (1, 1, 1));
        let synced = store.list_sessions().unwrap().into_iter().find(|s| s.title.as_deref().is_some()).or_else(|| store.list_sessions().unwrap().into_iter().last()).unwrap();
        let synced_session = store.list_sessions().unwrap().into_iter().find(|s| s.id != s2).unwrap();
        let _ = (synced, synced_session);
        assert_eq!(store.list_voiceprints().unwrap().iter().map(|v| v.name.as_str()).collect::<Vec<_>>(), vec!["Valid"]);
        let again = store.sync_apply(&bundle).unwrap();
        assert_eq!((again.imported_sessions, again.skipped_sessions, again.merged_segments), (0, 2, 0));
        assert_eq!(store.list_voiceprints().unwrap().len(), 1);
    }

    #[test]
    fn import_parsers_wav_helpers_and_split_errors() {
        let dir = tempfile::tempdir().unwrap();
        let store = open_store(&dir);
        // 拆分错误
        let session = store.create_session("en", "zh-CN").unwrap();
        let seg1 = store.add_segment(session, seg(1_000, "first", Some("一"))).unwrap();
        let seg2 = store.add_segment(session, seg(2_000, "second", Some("二"))).unwrap();
        let other = store.create_session("en", "zh-CN").unwrap();
        assert!(matches!(store.split_session(9999, seg1).unwrap_err(), AppError::NotFound(_)));
        assert!(matches!(store.split_session(session, 9999).unwrap_err(), AppError::NotFound(_)));
        assert!(matches!(store.split_session(other, seg1).unwrap_err(), AppError::Validation(_)));
        let split = store.split_session(session, seg2).unwrap();
        assert_eq!((store.session_segments(session).unwrap().len(), store.session_segments(split).unwrap().len()), (1, 1));
        // 导入格式与错误
        for bad in ["txt", ""] { assert!(matches!(store.import_subtitles(bad, "x").unwrap_err(), AppError::Validation(_))); }
        assert!(matches!(store.import_subtitles("srt", "no timing here").unwrap_err(), AppError::Validation(_)));
        assert!(matches!(store.import_subtitles("srt", "1\nbad --> 00:00:02,000\nHi").unwrap_err(), AppError::Validation(_)));
        assert!(matches!(store.import_subtitles("srt", "1\n00:00:01,000 --> bad\nHi").unwrap_err(), AppError::Validation(_)));
        assert!(matches!(store.import_subtitles("srt", "1\n00:00:01,000 --> 00:00:02,000\n   ").unwrap_err(), AppError::Validation(_)));
        assert!(matches!(store.import_subtitles("json", "not json").unwrap_err(), AppError::Validation(_)));
        assert!(matches!(store.import_subtitles("json", "42").unwrap_err(), AppError::Validation(_)));
        assert!(matches!(store.import_subtitles("json", "{}").unwrap_err(), AppError::Validation(_)));
        assert!(matches!(store.import_subtitles("json", r#"{"segments":[],"session":5}"#).unwrap_err(), AppError::Validation(_)));
        assert!(matches!(store.import_subtitles("json", r#"{"segments":[{"original":"   "}]}"#).unwrap_err(), AppError::Validation(_)));
        assert!(matches!(store.import_subtitles("json", r#"{"segments":[{"original":"x","durationMs":"bad"}]}"#).unwrap_err(), AppError::Validation(_)));
        // VTT：带 BOM/CRLF、注释块、样式、标签与实体
        let vtt = "\u{feff}WEBVTT\r\n\r\nNOTE comment\r\nignore\r\n\r\nSTYLE\r\n::cue{}\r\n\r\n1\r\n00:01.500 --> 00:02.250 align:start\r\n<v Alice>Hello &amp; &lt;world&gt;&nbsp;&lrm;&rlm;</v>\r\n\r\nREGION\r\nid:r\r\n\r\n00:00:03.000 --> 00:00:04.000\r\n<b>Second</b>\r\n\r\n00:00:05.000 --> 00:00:06.000\r\n   \r\n\r\n00:00:07.000 --> 00:00:08.000\r\nno markup";
        let vtt_session = store.import_subtitles("vtt", vtt).unwrap();
        let vtt_segments = store.session_segments(vtt_session).unwrap();
        assert_eq!(vtt_segments.iter().map(|s| (s.original.as_str(), s.duration_ms, s.translation_skipped)).collect::<Vec<_>>(), vec![("Hello & <world>", 750, true), ("Second", 1000, true), ("no markup", 1000, true)]);
        // SRT 时间轴变体（两位/一位小数、无小数、mm:ss）
        let srt = "1\n00:00:01.5 --> 00:00:02.25\nA\n\n2\n00:00:03,004 --> 00:00:04,999\nB\n\n3\n01:02:03 --> 01:02:04\nC\n";
        let srt_session = store.import_subtitles("srt", srt).unwrap();
        assert_eq!(store.session_segments(srt_session).unwrap().iter().map(|s| s.duration_ms).collect::<Vec<_>>(), vec![750, 1995, 1000]);
        // JSON 数组与默认值
        let arr = store.import_subtitles("json", r#"[{"original":"first","translated":"第一"},{"original":"second","tsMs":5000,"durationMs":10}]"#).unwrap();
        let arr_segments = store.session_segments(arr).unwrap();
        assert_eq!(arr_segments.len(), 2);
        assert!(arr_segments[0].ts_ms > 0 && arr_segments[0].duration_ms == 300);
        assert_eq!(arr_segments[1].ts_ms, 5000);
        let meta = store.import_subtitles("json", r#"{"session":{"startedAt":"not-a-date","sourceLang":" ","targetLang":" ","favorite":true,"tags":["t"],"endedAt":"2026-01-01T00:00:00Z"},"segments":[{"original":" meta ","translated":"元","speaker":"A","durationMs":900,"edited":true}]}"#).unwrap();
        let summary = store.list_sessions().unwrap().into_iter().find(|s| s.id == meta).unwrap();
        assert_eq!((summary.source_lang.as_str(), summary.target_lang.as_str(), summary.favorite, summary.tags), ("auto", "zh-CN", true, vec!["t".to_string()]));
        assert_eq!(store.session_segments(meta).unwrap()[0].original, "meta");
        let no_session = store.import_subtitles("json", r#"{"segments":[{"original":"x","translated":"y"}]}"#).unwrap();
        let ns = store.list_sessions().unwrap().into_iter().find(|s| s.id == no_session).unwrap();
        assert!(ns.title.is_some());
        // 时间解析辅助
        assert_eq!((parse_timestamp("01:02:03,004"), parse_timestamp("02:03.5"), parse_timestamp("00:00:01"), parse_timestamp("bad"), parse_timestamp("1:2:3:4"), parse_timestamp("00:00:01,x")), (Some(3_723_004), Some(123_500), Some(1_000), None, None, None));
        assert_eq!(parse_timing_line("00:00:05,000 --> 00:00:01,000").unwrap(), (5_000, 5_000));
        assert!(parse_timing_line("00:00:01,000").is_err());
        assert_eq!(strip_vtt_markup("<i>a</i><b>b</b>"), "ab");
        assert_eq!(blocks_of_lines("a\n\nb\nc\n"), vec![vec!["a"], vec!["b", "c"]]);
        assert!(format_rfc3339_ms(i64::MIN).contains('T'));
        // WAV 辅助
        let wav_dir = tempfile::tempdir().unwrap();
        let bad_short = wav_dir.path().join("short.wav"); fs::write(&bad_short, b"RIFF").unwrap();
        assert!(matches!(read_wav_parts(&bad_short).unwrap_err(), AppError::Validation(_)));
        let not_wave = wav_dir.path().join("not.wav"); fs::write(&not_wave, b"RIFF\0\0\0\0NOPE").unwrap();
        assert!(matches!(read_wav_parts(&not_wave).unwrap_err(), AppError::Validation(_)));
        let bad_len = wav_dir.path().join("len.wav"); fs::write(&bad_len, b"RIFF\0\0\0\0WAVEfmt \xff\xff\xff\xff").unwrap();
        assert!(matches!(read_wav_parts(&bad_len).unwrap_err(), AppError::Validation(_)));
        let no_fmt = wav_dir.path().join("nofmt.wav"); fs::write(&no_fmt, b"RIFF\0\0\0\0WAVEdata\x02\x00\x00\x00\x01\x02").unwrap();
        assert!(matches!(read_wav_parts(&no_fmt).unwrap_err(), AppError::Validation(_)));
        let no_data = wav_dir.path().join("nodata.wav"); fs::write(&no_data, b"RIFF\0\0\0\0WAVEfmt \x02\x00\x00\x00\x01\x00").unwrap();
        assert!(matches!(read_wav_parts(&no_data).unwrap_err(), AppError::Validation(_)));
        let wav_bytes = |fmt: &[u8], pcm: &[u8]| { let mut v = Vec::new(); let size = 4u32 + 8 + fmt.len() as u32 + 8 + pcm.len() as u32 + (pcm.len() % 2) as u32; v.extend_from_slice(b"RIFF"); v.extend_from_slice(&size.to_le_bytes()); v.extend_from_slice(b"WAVEfmt "); v.extend_from_slice(&(fmt.len() as u32).to_le_bytes()); v.extend_from_slice(fmt); v.extend_from_slice(b"data"); v.extend_from_slice(&(pcm.len() as u32).to_le_bytes()); v.extend_from_slice(pcm); if pcm.len() % 2 == 1 { v.push(0); } v };
        let (f1, f2) = (wav_dir.path().join("a.wav"), wav_dir.path().join("b.wav"));
        fs::write(&f1, wav_bytes(b"fmtA", &[1, 2, 3])).unwrap();
        fs::write(&f2, wav_bytes(b"fmtA", &[4, 5])).unwrap();
        let other_fmt = wav_dir.path().join("c.wav"); fs::write(&other_fmt, wav_bytes(b"fmtB", &[6])).unwrap();
        let out = wav_dir.path().join("nested/out.wav");
        assert!(concat_wav_files(&[f1.clone(), bad_short.clone(), other_fmt.clone(), f2.clone()], &out).unwrap());
        let (fmt, pcm) = read_wav_parts(&out).unwrap();
        assert_eq!((fmt, pcm), (b"fmtA".to_vec(), vec![1, 2, 3, 4, 5]));
        assert!(!concat_wav_files(std::slice::from_ref(&bad_short), &out).unwrap());
        let empty_pcm = wav_dir.path().join("empty.wav"); fs::write(&empty_pcm, wav_bytes(b"fmtA", &[])).unwrap();
        assert!(!concat_wav_files(&[empty_pcm], &out).unwrap());
        // 无音频时合并会话不会写文件
        let m1 = store.create_session("en", "zh-CN").unwrap();
        let m2 = store.create_session("en", "zh-CN").unwrap();
        assert!(matches!(store.merge_sessions(&[m1], None).unwrap_err(), AppError::Validation(_)));
        assert!(matches!(store.merge_sessions(&[m1, 9999], None).unwrap_err(), AppError::NotFound(_)));
        assert!(matches!(store.merge_sessions(&[m1, m2], Some(&"长".repeat(81))).unwrap_err(), AppError::Validation(_)));
        assert!(store.merge_sessions(&[m1, m2], None).is_ok());
    }
}

//! 标签、书签、说话人重命名、声纹、用量统计、运行时计数、术语候选、会话合并/拆分、字幕导入与同步快照。
use super::*;
use crate::domain::stats::{ProviderUsage, UsageDay};
use crate::storage::sync::{SyncBookmark, SyncBundle, SyncSegment, SyncSession, SyncVoiceprint, SYNC_BUNDLE_VERSION};
use std::collections::{BTreeMap, BTreeSet};

const BOOKMARK_LABEL_MAX_CHARS: usize = 80;
const TAG_MAX_CHARS: usize = 32;
const VOICEPRINT_NAME_MAX_CHARS: usize = 60;

fn normalize_tags(tags: &[String]) -> Vec<String> {
    let mut set = BTreeSet::new();
    for tag in tags {
        let trimmed: String = tag.trim().chars().take(TAG_MAX_CHARS).collect();
        let trimmed = trimmed.trim();
        if !trimmed.is_empty() {
            set.insert(trimmed.to_string());
        }
    }
    set.into_iter().collect()
}

fn session_tags(conn: &Connection, session_id: i64) -> AppResult<Vec<String>> {
    let mut stmt = conn.prepare("SELECT tag FROM session_tags WHERE session_id = ?1 ORDER BY tag ASC")?;
    let tags = stmt.query_map(params![session_id], |row| row.get::<_, String>(0))?.collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(tags)
}

fn write_session_tags(conn: &Connection, session_id: i64, tags: &[String]) -> AppResult<Vec<String>> {
    let normalized = normalize_tags(tags);
    conn.execute("DELETE FROM session_tags WHERE session_id = ?1", params![session_id])?;
    for tag in &normalized {
        conn.execute("INSERT OR IGNORE INTO session_tags (session_id, tag) VALUES (?1, ?2)", params![session_id, tag])?;
    }
    conn.execute("UPDATE sessions SET tags = ?1 WHERE id = ?2", params![translated_extra_json(&normalized), session_id])?;
    Ok(normalized)
}

impl SqliteHistoryStore {
    pub(super) fn list_tags(&self) -> AppResult<Vec<String>> {
        let conn = self.lock()?;
        let mut stmt = conn.prepare("SELECT DISTINCT st.tag FROM session_tags st JOIN sessions s ON s.id = st.session_id WHERE s.ephemeral = 0 ORDER BY st.tag ASC")?;
        let tags = stmt.query_map([], |row| row.get::<_, String>(0))?.collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(tags)
    }

    pub(super) fn set_session_tags(&self, session_id: i64, tags: &[String]) -> AppResult<Vec<String>> {
        let mut conn = self.lock()?;
        let tx = conn.transaction()?;
        if !session_exists(&tx, session_id)? {
            return Err(not_found("会话", session_id));
        }
        let normalized = write_session_tags(&tx, session_id, tags)?;
        tx.commit()?;
        Ok(normalized)
    }

    pub(super) fn list_bookmarks(&self, session_id: i64) -> AppResult<Vec<Bookmark>> {
        let conn = self.lock()?;
        require_session(&conn, session_id)?;
        let mut stmt = conn.prepare("SELECT id, session_id, ts_ms, label, created_at FROM session_bookmarks WHERE session_id = ?1 ORDER BY ts_ms ASC, id ASC")?;
        let bookmarks = stmt
            .query_map(params![session_id], |row| {
                Ok(Bookmark { id: row.get(0)?, session_id: row.get(1)?, ts_ms: row.get(2)?, label: row.get(3)?, created_at: row.get(4)? })
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(bookmarks)
    }

    pub(super) fn add_bookmark(&self, session_id: i64, ts_ms: i64, label: &str) -> AppResult<Bookmark> {
        let trimmed = label.trim();
        if trimmed.is_empty() {
            return Err(AppError::Validation("书签标签不能为空".into()));
        }
        if trimmed.chars().count() > BOOKMARK_LABEL_MAX_CHARS {
            return Err(AppError::Validation(format!("书签标签不能超过 {BOOKMARK_LABEL_MAX_CHARS} 个字符")));
        }
        let conn = self.lock()?;
        require_session(&conn, session_id)?;
        let created_at = now_rfc3339();
        conn.execute("INSERT INTO session_bookmarks (session_id, ts_ms, label, created_at) VALUES (?1, ?2, ?3, ?4)", params![session_id, ts_ms, trimmed, created_at])?;
        Ok(Bookmark { id: conn.last_insert_rowid(), session_id, ts_ms, label: trimmed.to_string(), created_at })
    }

    pub(super) fn delete_bookmark(&self, bookmark_id: i64) -> AppResult<()> {
        let conn = self.lock()?;
        execute_existing(&conn, "DELETE FROM session_bookmarks WHERE id = ?1", params![bookmark_id], "书签", bookmark_id)
    }

    pub(super) fn rename_speaker(&self, session_id: i64, from: &str, to: &str) -> AppResult<u32> {
        let from = from.trim();
        let to = to.trim();
        if from.is_empty() || to.is_empty() {
            return Err(AppError::Validation("说话人名称不能为空".into()));
        }
        let conn = self.lock()?;
        require_session(&conn, session_id)?;
        let updated = conn.execute("UPDATE segments SET speaker = ?1 WHERE session_id = ?2 AND speaker = ?3", params![to, session_id, from])?;
        Ok(to_u32(updated as i64))
    }

    pub(super) fn set_segment_embedding(&self, segment_id: i64, embedding: &[f32]) -> AppResult<()> {
        let conn = self.lock()?;
        execute_existing(&conn, "UPDATE segments SET speaker_embedding = ?1 WHERE id = ?2", params![embedding_to_bytes(embedding), segment_id], "字幕段", segment_id)
    }

    pub(super) fn match_voiceprint(&self, embedding: &[f32], threshold: f32) -> AppResult<Option<String>> {
        if embedding.is_empty() {
            return Ok(None);
        }
        let conn = self.lock()?;
        let mut stmt = conn.prepare("SELECT name, embedding FROM voiceprints ORDER BY id ASC")?;
        let rows = stmt.query_map([], |row| Ok((row.get::<_, String>(0)?, row.get::<_, Vec<u8>>(1)?)))?.collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(best_match(embedding, rows.iter().map(|(name, bytes)| (name.as_str(), bytes.as_slice())), threshold))
    }

    pub(super) fn list_voiceprints(&self) -> AppResult<Vec<VoiceprintInfo>> {
        let conn = self.lock()?;
        let mut stmt = conn.prepare("SELECT MIN(id), name, MIN(created_at), COUNT(*) FROM voiceprints GROUP BY name ORDER BY MIN(id) ASC")?;
        let items = stmt
            .query_map([], |row| {
                let samples: i64 = row.get(3)?;
                Ok(VoiceprintInfo { id: row.get(0)?, name: row.get(1)?, created_at: row.get(2)?, samples: to_u32(samples) })
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(items)
    }

    pub(super) fn register_voiceprint(&self, name: &str, segment_id: i64) -> AppResult<VoiceprintInfo> {
        let trimmed: String = name.trim().chars().take(VOICEPRINT_NAME_MAX_CHARS).collect();
        let trimmed = trimmed.trim();
        if trimmed.is_empty() {
            return Err(AppError::Validation("声纹名称不能为空".into()));
        }
        let mut conn = self.lock()?;
        let tx = conn.transaction()?;
        let embedding: Option<Vec<u8>> = tx
            .query_row("SELECT speaker_embedding FROM segments WHERE id = ?1", params![segment_id], |row| row.get(0))
            .optional()?
            .flatten();
        let Some(embedding) = embedding.filter(|bytes| !bytes.is_empty()) else {
            let exists = tx.query_row("SELECT EXISTS(SELECT 1 FROM segments WHERE id = ?1)", params![segment_id], |row| row.get::<_, bool>(0))?;
            if !exists {
                return Err(not_found("字幕段", segment_id));
            }
            return Err(AppError::coded("voiceprint.no_embedding", "该字幕段没有可用于注册声纹的说话人向量"));
        };
        let created_at = now_rfc3339();
        tx.execute("INSERT INTO voiceprints (name, embedding, created_at) VALUES (?1, ?2, ?3)", params![trimmed, embedding, created_at])?;
        let id = tx.last_insert_rowid();
        let samples: i64 = tx.query_row("SELECT COUNT(*) FROM voiceprints WHERE name = ?1", params![trimmed], |row| row.get(0))?;
        tx.commit()?;
        Ok(VoiceprintInfo { id, name: trimmed.to_string(), created_at, samples: to_u32(samples) })
    }

    pub(super) fn delete_voiceprint(&self, id: i64) -> AppResult<()> {
        let mut conn = self.lock()?;
        let tx = conn.transaction()?;
        let name: Option<String> = tx.query_row("SELECT name FROM voiceprints WHERE id = ?1", params![id], |row| row.get(0)).optional()?;
        let Some(name) = name else {
            return Err(not_found("声纹", id));
        };
        tx.execute("DELETE FROM voiceprints WHERE name = ?1", params![name])?;
        tx.commit()?;
        Ok(())
    }

    pub(super) fn record_usage(
        &self,
        provider: &str,
        chars: u64,
        tokens_in: Option<u32>,
        tokens_out: Option<u32>,
        latency_ms: u32,
        success: bool,
    ) -> AppResult<()> {
        let conn = self.lock()?;
        conn.execute(
            "INSERT INTO usage_events (ts, provider, chars, tokens_in, tokens_out, latency_ms, success) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![
                now_rfc3339(),
                provider.trim(),
                i64::try_from(chars).unwrap_or(i64::MAX),
                tokens_in.map(i64::from),
                tokens_out.map(i64::from),
                i64::from(latency_ms),
                i64::from(success),
            ],
        )?;
        Ok(())
    }

    pub(super) fn usage_report(&self, days: u32, price_in_per_million: f32, price_out_per_million: f32) -> AppResult<UsageReport> {
        let conn = self.lock()?;
        let days = days.min(3650);
        let today = Local::now().date_naive();
        let start_date = (days > 0).then(|| today - Duration::days(i64::from(days) - 1));
        let where_clause = if start_date.is_some() { "WHERE substr(ts, 1, 10) >= ?1" } else { "" };
        let mut date_params = Vec::new();
        if let Some(date) = start_date {
            date_params.push(Value::Text(date.format("%Y-%m-%d").to_string()));
        }
        let price_in = f64::from(price_in_per_million.max(0.0));
        let price_out = f64::from(price_out_per_million.max(0.0));
        let cost_of = |tokens_in: u64, tokens_out: u64| tokens_in as f64 * price_in / 1_000_000.0 + tokens_out as f64 * price_out / 1_000_000.0;

        let mut providers = Vec::new();
        {
            let mut stmt = conn.prepare(&format!(
                "SELECT provider, COUNT(*), COALESCE(SUM(CASE WHEN success = 0 THEN 1 ELSE 0 END), 0), COALESCE(SUM(chars), 0), COALESCE(SUM(COALESCE(tokens_in, 0)), 0), COALESCE(SUM(COALESCE(tokens_out, 0)), 0), COALESCE(SUM(latency_ms), 0) FROM usage_events {where_clause} GROUP BY provider ORDER BY provider ASC"
            ))?;
            let mut rows = stmt.query(params_from_iter(date_params.iter()))?;
            while let Some(row) = rows.next()? {
                let requests = row.get::<_, i64>(1)?;
                let failures = row.get::<_, i64>(2)?;
                let chars = row.get::<_, i64>(3)?;
                let tokens_in = row.get::<_, i64>(4)?;
                let tokens_out = row.get::<_, i64>(5)?;
                let latency_sum = row.get::<_, i64>(6)?;
                let tokens_in_u = u64::try_from(tokens_in.max(0)).unwrap_or(0);
                let tokens_out_u = u64::try_from(tokens_out.max(0)).unwrap_or(0);
                providers.push(ProviderUsage {
                    provider: row.get(0)?,
                    requests: to_u32(requests),
                    failures: to_u32(failures),
                    chars: u64::try_from(chars.max(0)).unwrap_or(0),
                    tokens_in: tokens_in_u,
                    tokens_out: tokens_out_u,
                    avg_latency_ms: if requests > 0 { to_u32(latency_sum / requests) } else { 0 },
                    estimated_cost: cost_of(tokens_in_u, tokens_out_u),
                });
            }
        }

        let mut buckets: BTreeMap<String, (u32, u64, u64, u64)> = BTreeMap::new();
        {
            let mut stmt = conn.prepare(&format!(
                "SELECT substr(ts, 1, 10) AS day, COUNT(*), COALESCE(SUM(chars), 0), COALESCE(SUM(COALESCE(tokens_in, 0)), 0), COALESCE(SUM(COALESCE(tokens_out, 0)), 0) FROM usage_events {where_clause} GROUP BY day ORDER BY day ASC"
            ))?;
            let mut rows = stmt.query(params_from_iter(date_params.iter()))?;
            while let Some(row) = rows.next()? {
                let day: Option<String> = row.get(0)?;
                let Some(day) = day.filter(|value| !value.is_empty()) else {
                    continue;
                };
                buckets.insert(
                    day,
                    (to_u32(row.get::<_, i64>(1)?), u64::try_from(row.get::<_, i64>(2)?.max(0)).unwrap_or(0), u64::try_from(row.get::<_, i64>(3)?.max(0)).unwrap_or(0), u64::try_from(row.get::<_, i64>(4)?.max(0)).unwrap_or(0)),
                );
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
            None => buckets
                .into_iter()
                .map(|(date, (requests, chars, tokens_in, tokens_out))| UsageDay { date, requests, chars, cost: cost_of(tokens_in, tokens_out) })
                .collect(),
        };

        let total_requests = providers.iter().map(|item| item.requests).sum();
        let total_failures = providers.iter().map(|item| item.failures).sum();
        let total_chars = providers.iter().map(|item| item.chars).sum();
        let total_tokens_in = providers.iter().map(|item| item.tokens_in).sum();
        let total_tokens_out = providers.iter().map(|item| item.tokens_out).sum();
        Ok(UsageReport {
            days,
            total_requests,
            total_failures,
            total_chars,
            total_tokens_in,
            total_tokens_out,
            estimated_cost: cost_of(total_tokens_in, total_tokens_out),
            providers,
            daily,
        })
    }

    pub(super) fn load_runtime_counters(&self) -> AppResult<RuntimeCounters> {
        let conn = self.lock()?;
        let mut stmt = conn.prepare("SELECT key, value FROM runtime_counters")?;
        let rows = stmt.query_map([], |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)))?.collect::<rusqlite::Result<Vec<_>>>()?;
        let mut counters = RuntimeCounters::default();
        for (key, value) in rows {
            let parsed = value.parse::<u64>().unwrap_or(0);
            match key.as_str() {
                "dropped" => counters.dropped = parsed,
                "retries" => counters.retries = parsed,
                "reconnects" => counters.reconnects = parsed,
                "fallbacks" => counters.fallbacks = parsed,
                "failures" => counters.failures = parsed,
                "last_provider" => counters.last_provider = (!value.is_empty()).then_some(value),
                _ => {}
            }
        }
        Ok(counters)
    }

    pub(super) fn save_runtime_counters(&self, counters: &RuntimeCounters) -> AppResult<()> {
        let mut conn = self.lock()?;
        let tx = conn.transaction()?;
        let entries = [
            ("dropped", counters.dropped.to_string()),
            ("retries", counters.retries.to_string()),
            ("reconnects", counters.reconnects.to_string()),
            ("fallbacks", counters.fallbacks.to_string()),
            ("failures", counters.failures.to_string()),
            ("last_provider", counters.last_provider.clone().unwrap_or_default()),
        ];
        for (key, value) in entries {
            tx.execute(
                "INSERT INTO runtime_counters (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                params![key, value],
            )?;
        }
        tx.commit()?;
        Ok(())
    }

    pub(super) fn glossary_candidates(&self, session_id: Option<i64>, limit: Option<u32>) -> AppResult<Vec<GlossaryCandidate>> {
        let conn = self.lock()?;
        if let Some(id) = session_id {
            require_session(&conn, id)?;
        }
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
            let source = original.trim().to_string();
            let target = translated.trim().to_string();
            let entry = grouped.entry(source).or_default().entry(target).or_insert((0, false));
            entry.0 = entry.0.saturating_add(1);
            entry.1 |= edited != 0;
        }
        let mut candidates = Vec::new();
        for (source, targets) in grouped {
            let total: u32 = targets.values().map(|(count, _)| *count).sum();
            let differing = targets.len() >= 2;
            let repeated = total >= 2;
            for (target, (count, edited)) in targets {
                if edited || repeated || differing {
                    candidates.push(GlossaryCandidate { source: source.clone(), target, count });
                }
            }
        }
        candidates.sort_by(|a, b| b.count.cmp(&a.count).then_with(|| a.source.cmp(&b.source)).then_with(|| a.target.cmp(&b.target)));
        candidates.truncate(limit);
        Ok(candidates)
    }

    pub(super) fn merge_sessions(&self, ids: &[i64], title: Option<&str>) -> AppResult<i64> {
        let mut unique: Vec<i64> = Vec::new();
        for id in ids {
            if !unique.contains(id) {
                unique.push(*id);
            }
        }
        if unique.len() < 2 {
            return Err(AppError::Validation("至少选择两个会话进行合并".into()));
        }
        let normalized_title = title.map(str::trim).filter(|value| !value.is_empty());
        if normalized_title.is_some_and(|value| value.chars().count() > 80) {
            return Err(AppError::Validation("会话标题不能超过 80 个字符".into()));
        }
        struct MergeSource {
            id: i64,
            started_at: String,
            ended_at: Option<String>,
            source_lang: String,
            target_lang: String,
            title: Option<String>,
            favorite: bool,
            tags: Vec<String>,
        }
        let mut conn = self.lock()?;
        let tx = conn.transaction()?;
        let mut sources: Vec<MergeSource> = Vec::new();
        for id in &unique {
            let row = tx
                .query_row(
                    "SELECT id, started_at, ended_at, source_lang, target_lang, title, favorite FROM sessions WHERE id = ?1",
                    params![id],
                    |row| {
                        Ok(MergeSource {
                            id: row.get(0)?,
                            started_at: row.get(1)?,
                            ended_at: row.get(2)?,
                            source_lang: row.get(3)?,
                            target_lang: row.get(4)?,
                            title: row.get(5)?,
                            favorite: row.get::<_, i64>(6)? != 0,
                            tags: Vec::new(),
                        })
                    },
                )
                .optional()?;
            let Some(mut source) = row else {
                return Err(not_found("会话", *id));
            };
            source.tags = session_tags(&tx, source.id)?;
            sources.push(source);
        }
        sources.sort_by(|a, b| a.started_at.cmp(&b.started_at).then_with(|| a.id.cmp(&b.id)));
        let started_at = sources[0].started_at.clone();
        let ended_at = if sources.iter().all(|source| source.ended_at.is_some()) {
            sources.iter().filter_map(|source| source.ended_at.clone()).max()
        } else {
            None
        };
        let favorite = sources.iter().any(|source| source.favorite);
        let merged_title = normalized_title.map(str::to_string).or_else(|| {
            sources.iter().find_map(|source| source.title.as_deref().map(str::trim).filter(|value| !value.is_empty()).map(str::to_string))
        });
        let tags = normalize_tags(&sources.iter().flat_map(|source| source.tags.clone()).collect::<Vec<_>>());
        tx.execute(
            "INSERT INTO sessions (started_at, ended_at, source_lang, target_lang, title, favorite, tags, sync_id) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            params![started_at, ended_at, sources[0].source_lang, sources[0].target_lang, merged_title, i64::from(favorite), translated_extra_json(&tags), Uuid::new_v4().to_string()],
        )?;
        let new_id = tx.last_insert_rowid();
        for tag in &tags {
            tx.execute("INSERT OR IGNORE INTO session_tags (session_id, tag) VALUES (?1, ?2)", params![new_id, tag])?;
        }
        let mut cursor_end: Option<i64> = None;
        for source in &sources {
            let segments = {
                let mut stmt = tx.prepare(&format!("SELECT {SEGMENT_COLUMNS} FROM segments WHERE session_id = ?1 ORDER BY id ASC"))?;
                let rows = stmt.query_map(params![source.id], segment_from_row)?.collect::<rusqlite::Result<Vec<_>>>()?;
                rows
            };
            let shift = match (segments.first().map(|segment| segment.ts_ms), cursor_end) {
                (Some(first_ts), Some(end)) if first_ts < end => end - first_ts,
                _ => 0,
            };
            if let Some(first) = segments.first() {
                let last_end = segments.iter().map(|segment| segment.ts_ms + i64::from(segment.duration_ms)).max().unwrap_or(first.ts_ms);
                let shifted_end = last_end + shift;
                cursor_end = Some(cursor_end.map_or(shifted_end, |end| end.max(shifted_end)));
            }
            // 按时间顺序重新插入字幕段，使合并会话中的段 id 与时间顺序一致（历史查询按 id 排序）。
            tx.execute(
                "INSERT INTO segments (session_id, ts_ms, original, translated, translated_secondary, detected_lang, target_lang, speaker, duration_ms, latency_ms, translated_extra, edited, translation_skipped, asr_ms, translate_ms, speaker_embedding) \
                 SELECT ?1, ts_ms + ?2, original, translated, translated_secondary, detected_lang, target_lang, speaker, duration_ms, latency_ms, translated_extra, edited, translation_skipped, asr_ms, translate_ms, speaker_embedding \
                 FROM segments WHERE session_id = ?3 ORDER BY ts_ms ASC, id ASC",
                params![new_id, shift, source.id],
            )?;
            tx.execute(
                "INSERT INTO session_bookmarks (session_id, ts_ms, label, created_at) SELECT ?1, ts_ms + ?2, label, created_at FROM session_bookmarks WHERE session_id = ?3 ORDER BY ts_ms ASC, id ASC",
                params![new_id, shift, source.id],
            )?;
            tx.execute("DELETE FROM sessions WHERE id = ?1", params![source.id])?;
        }
        tx.commit()?;
        drop(conn);
        let source_ids: Vec<i64> = sources.iter().map(|source| source.id).collect();
        merge_session_audio(&source_ids, new_id);
        Ok(new_id)
    }

    pub(super) fn split_session(&self, session_id: i64, at_segment_id: i64) -> AppResult<i64> {
        let mut conn = self.lock()?;
        let tx = conn.transaction()?;
        let session = tx
            .query_row("SELECT ended_at, source_lang, target_lang FROM sessions WHERE id = ?1", params![session_id], |row| {
                Ok((row.get::<_, Option<String>>(0)?, row.get::<_, String>(1)?, row.get::<_, String>(2)?))
            })
            .optional()?;
        let Some((ended_at, source_lang, target_lang)) = session else {
            return Err(not_found("会话", session_id));
        };
        let target = tx
            .query_row("SELECT session_id, ts_ms FROM segments WHERE id = ?1", params![at_segment_id], |row| Ok((row.get::<_, i64>(0)?, row.get::<_, i64>(1)?)))
            .optional()?;
        let Some((owner, split_ts)) = target else {
            return Err(not_found("字幕段", at_segment_id));
        };
        if owner != session_id {
            return Err(AppError::Validation("字幕段不属于该会话".into()));
        }
        let first_ts: Option<i64> = tx.query_row("SELECT MIN(ts_ms) FROM segments WHERE session_id = ?1 AND id >= ?2", params![session_id, at_segment_id], |row| row.get(0))?;
        let started_at = first_ts.map(format_rfc3339_ms).unwrap_or_else(now_rfc3339);
        let tags = session_tags(&tx, session_id)?;
        tx.execute(
            "INSERT INTO sessions (started_at, ended_at, source_lang, target_lang, title, favorite, tags, sync_id) VALUES (?1, ?2, ?3, ?4, NULL, 0, ?5, ?6)",
            params![started_at, ended_at, source_lang, target_lang, translated_extra_json(&tags), Uuid::new_v4().to_string()],
        )?;
        let new_id = tx.last_insert_rowid();
        let moved = tx.execute("UPDATE segments SET session_id = ?1 WHERE session_id = ?2 AND id >= ?3", params![new_id, session_id, at_segment_id])?;
        if moved == 0 {
            return Err(AppError::Validation("没有可拆分的字幕段".into()));
        }
        for tag in &tags {
            tx.execute("INSERT OR IGNORE INTO session_tags (session_id, tag) VALUES (?1, ?2)", params![new_id, tag])?;
        }
        tx.execute("UPDATE session_bookmarks SET session_id = ?1 WHERE session_id = ?2 AND ts_ms >= ?3", params![new_id, session_id, split_ts])?;
        tx.commit()?;
        Ok(new_id)
    }

    pub(super) fn import_subtitles(&self, format: &str, content: &str) -> AppResult<i64> {
        let mut conn = self.lock()?;
        let tx = conn.transaction()?;
        let session_id = match format.trim().to_ascii_lowercase().as_str() {
            "srt" => import_cues(&tx, parse_srt(content)?)?,
            "vtt" => import_cues(&tx, parse_vtt(content)?)?,
            "json" => import_json(&tx, content)?,
            other => return Err(AppError::Validation(format!("不支持的导入格式：{other}"))),
        };
        tx.commit()?;
        Ok(session_id)
    }

    pub(super) fn sync_bundle(&self) -> AppResult<SyncBundle> {
        let conn = self.lock()?;
        type SessionRow = (i64, String, String, Option<String>, String, String, Option<String>, bool, String);
        let session_rows: Vec<SessionRow> = {
            let mut stmt = conn.prepare("SELECT id, sync_id, started_at, ended_at, source_lang, target_lang, title, favorite, tags FROM sessions WHERE ephemeral = 0 ORDER BY started_at ASC, id ASC")?;
            let rows = stmt
                .query_map([], |row| {
                    Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?, row.get(5)?, row.get(6)?, row.get::<_, i64>(7)? != 0, row.get(8)?))
                })?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            rows
        };
        let mut sessions = Vec::new();
        for (id, sync_id, started_at, ended_at, source_lang, target_lang, title, favorite, tags_raw) in session_rows {
            if sync_id.trim().is_empty() {
                continue;
            }
            let tags = session_tags(&conn, id)?;
            let _ = tags_raw;
            let segments = query_segments(&conn, id)?
                .into_iter()
                .map(|segment| SyncSegment {
                    ts_ms: segment.ts_ms,
                    original: segment.original,
                    translated: segment.translated,
                    translated_secondary: segment.translated_secondary,
                    detected_lang: segment.detected_lang,
                    target_lang: segment.target_lang,
                    speaker: segment.speaker,
                    duration_ms: segment.duration_ms,
                    latency_ms: segment.latency_ms,
                    translated_extra: segment.translated_extra,
                    edited: segment.edited,
                    translation_skipped: segment.translation_skipped,
                    asr_ms: segment.asr_ms,
                    translate_ms: segment.translate_ms,
                })
                .collect();
            let bookmarks = {
                let mut stmt = conn.prepare("SELECT ts_ms, label, created_at FROM session_bookmarks WHERE session_id = ?1 ORDER BY ts_ms ASC, id ASC")?;
                let rows = stmt
                    .query_map(params![id], |row| Ok(SyncBookmark { ts_ms: row.get(0)?, label: row.get(1)?, created_at: row.get(2)? }))?
                    .collect::<rusqlite::Result<Vec<_>>>()?;
                rows
            };
            sessions.push(SyncSession { sync_id, started_at, ended_at, source_lang, target_lang, title, favorite, tags, segments, bookmarks });
        }
        let voiceprints = {
            let mut stmt = conn.prepare("SELECT name, embedding, created_at FROM voiceprints ORDER BY id ASC")?;
            let rows = stmt
                .query_map([], |row| {
                    let name: String = row.get(0)?;
                    let embedding: Vec<u8> = row.get(1)?;
                    let created_at: String = row.get(2)?;
                    Ok(SyncVoiceprint { name, embedding: hex::encode(embedding), created_at })
                })?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            rows
        };
        Ok(SyncBundle { version: SYNC_BUNDLE_VERSION, exported_at: now_rfc3339(), sessions, voiceprints })
    }

    pub(super) fn sync_apply(&self, bundle: &SyncBundle) -> AppResult<SyncResult> {
        let mut conn = self.lock()?;
        let tx = conn.transaction()?;
        let mut result = SyncResult::default();
        for session in &bundle.sessions {
            let sync_id = session.sync_id.trim();
            if sync_id.is_empty() {
                result.skipped_sessions = result.skipped_sessions.saturating_add(1);
                continue;
            }
            let existing: Option<(i64, Option<String>)> = tx
                .query_row("SELECT id, title FROM sessions WHERE sync_id = ?1", params![sync_id], |row| Ok((row.get(0)?, row.get(1)?)))
                .optional()?;
            if let Some((existing_id, existing_title)) = existing {
                result.skipped_sessions = result.skipped_sessions.saturating_add(1);
                let local_segments: i64 = tx.query_row("SELECT COUNT(*) FROM segments WHERE session_id = ?1", params![existing_id], |row| row.get(0))?;
                let mut merged = 0u32;
                for segment in &session.segments {
                    let inserted = tx.execute(
                        "INSERT INTO segments (session_id, ts_ms, original, translated, translated_secondary, detected_lang, target_lang, speaker, duration_ms, latency_ms, translated_extra, edited, translation_skipped, asr_ms, translate_ms) SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15 WHERE NOT EXISTS (SELECT 1 FROM segments WHERE session_id = ?1 AND ts_ms = ?2 AND original = ?3)",
                        params![
                            existing_id,
                            segment.ts_ms,
                            segment.original,
                            segment.translated,
                            segment.translated_secondary,
                            segment.detected_lang,
                            segment.target_lang,
                            segment.speaker,
                            i64::from(segment.duration_ms),
                            i64::from(segment.latency_ms),
                            translated_extra_json(&segment.translated_extra),
                            i64::from(segment.edited),
                            i64::from(segment.translation_skipped),
                            i64::from(segment.asr_ms),
                            i64::from(segment.translate_ms),
                        ],
                    )?;
                    if inserted > 0 {
                        merged = merged.saturating_add(1);
                    }
                }
                for bookmark in &session.bookmarks {
                    let created_at = if bookmark.created_at.trim().is_empty() { now_rfc3339() } else { bookmark.created_at.clone() };
                    tx.execute(
                        "INSERT INTO session_bookmarks (session_id, ts_ms, label, created_at) SELECT ?1, ?2, ?3, ?4 WHERE NOT EXISTS (SELECT 1 FROM session_bookmarks WHERE session_id = ?1 AND ts_ms = ?2 AND label = ?3)",
                        params![existing_id, bookmark.ts_ms, bookmark.label.trim(), created_at],
                    )?;
                }
                let mut merged_tags = session_tags(&tx, existing_id)?;
                merged_tags.extend(session.tags.iter().cloned());
                write_session_tags(&tx, existing_id, &normalize_tags(&merged_tags))?;
                result.merged_segments = result.merged_segments.saturating_add(merged);
                result.conflicts.push(SyncConflict {
                    sync_id: sync_id.to_string(),
                    title: existing_title.or_else(|| session.title.clone()).unwrap_or_default(),
                    local_segments: to_u32(local_segments),
                    remote_segments: to_u32(session.segments.len() as i64),
                    merged_segments: merged,
                });
                continue;
            }
            let started_at = if session.started_at.trim().is_empty() { now_rfc3339() } else { session.started_at.clone() };
            let source_lang = if session.source_lang.trim().is_empty() { "auto".to_string() } else { session.source_lang.clone() };
            let target_lang = if session.target_lang.trim().is_empty() { "zh-CN".to_string() } else { session.target_lang.clone() };
            let tags = normalize_tags(&session.tags);
            tx.execute(
                "INSERT INTO sessions (started_at, ended_at, source_lang, target_lang, title, favorite, tags, sync_id) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
                params![started_at, session.ended_at, source_lang, target_lang, session.title, i64::from(session.favorite), translated_extra_json(&tags), sync_id],
            )?;
            let new_id = tx.last_insert_rowid();
            for tag in &tags {
                tx.execute("INSERT OR IGNORE INTO session_tags (session_id, tag) VALUES (?1, ?2)", params![new_id, tag])?;
            }
            for segment in &session.segments {
                tx.execute(
                    "INSERT INTO segments (session_id, ts_ms, original, translated, translated_secondary, detected_lang, target_lang, speaker, duration_ms, latency_ms, translated_extra, edited, translation_skipped, asr_ms, translate_ms) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15)",
                    params![
                        new_id,
                        segment.ts_ms,
                        segment.original,
                        segment.translated,
                        segment.translated_secondary,
                        segment.detected_lang,
                        segment.target_lang,
                        segment.speaker,
                        i64::from(segment.duration_ms),
                        i64::from(segment.latency_ms),
                        translated_extra_json(&segment.translated_extra),
                        i64::from(segment.edited),
                        i64::from(segment.translation_skipped),
                        i64::from(segment.asr_ms),
                        i64::from(segment.translate_ms),
                    ],
                )?;
                result.imported_segments = result.imported_segments.saturating_add(1);
            }
            for bookmark in &session.bookmarks {
                let created_at = if bookmark.created_at.trim().is_empty() { now_rfc3339() } else { bookmark.created_at.clone() };
                tx.execute(
                    "INSERT INTO session_bookmarks (session_id, ts_ms, label, created_at) VALUES (?1, ?2, ?3, ?4)",
                    params![new_id, bookmark.ts_ms, bookmark.label.trim(), created_at],
                )?;
            }
            result.imported_sessions = result.imported_sessions.saturating_add(1);
        }
        for voiceprint in &bundle.voiceprints {
            let name = voiceprint.name.trim();
            if name.is_empty() {
                continue;
            }
            let Ok(embedding) = hex::decode(voiceprint.embedding.trim()) else {
                continue;
            };
            if embedding.is_empty() {
                continue;
            }
            let exists = tx.query_row("SELECT EXISTS(SELECT 1 FROM voiceprints WHERE name = ?1 AND embedding = ?2)", params![name, embedding], |row| row.get::<_, bool>(0))?;
            if !exists {
                let created_at = if voiceprint.created_at.trim().is_empty() { now_rfc3339() } else { voiceprint.created_at.clone() };
                tx.execute("INSERT INTO voiceprints (name, embedding, created_at) VALUES (?1, ?2, ?3)", params![name, embedding, created_at])?;
            }
        }
        tx.commit()?;
        Ok(result)
    }

    pub(super) fn delete_sessions(&self, ids: &[i64]) -> AppResult<u32> {
        let mut unique: Vec<i64> = Vec::new();
        for id in ids {
            if !unique.contains(id) {
                unique.push(*id);
            }
        }
        if unique.is_empty() {
            return Ok(0);
        }
        let mut conn = self.lock()?;
        let tx = conn.transaction()?;
        let mut deleted = 0u32;
        for id in &unique {
            deleted = deleted.saturating_add(to_u32(tx.execute("DELETE FROM sessions WHERE id = ?1", params![id])? as i64));
        }
        tx.commit()?;
        drop(conn);
        for id in &unique {
            remove_audio_file(*id);
        }
        Ok(deleted)
    }

    pub(super) fn delete_segments(&self, ids: &[i64]) -> AppResult<u32> {
        let mut unique: Vec<i64> = Vec::new();
        for id in ids {
            if !unique.contains(id) {
                unique.push(*id);
            }
        }
        if unique.is_empty() {
            return Ok(0);
        }
        let mut conn = self.lock()?;
        let tx = conn.transaction()?;
        let mut deleted = 0u32;
        for id in &unique {
            deleted = deleted.saturating_add(to_u32(tx.execute("DELETE FROM segments WHERE id = ?1", params![id])? as i64));
        }
        tx.commit()?;
        Ok(deleted)
    }

    pub(super) fn set_sessions_tags(&self, ids: &[i64], tags: &[String]) -> AppResult<u32> {
        let mut unique: Vec<i64> = Vec::new();
        for id in ids {
            if !unique.contains(id) {
                unique.push(*id);
            }
        }
        if unique.is_empty() {
            return Ok(0);
        }
        let mut conn = self.lock()?;
        let tx = conn.transaction()?;
        let mut updated = 0u32;
        for id in &unique {
            if !session_exists(&tx, *id)? {
                continue;
            }
            write_session_tags(&tx, *id, tags)?;
            updated = updated.saturating_add(1);
        }
        tx.commit()?;
        Ok(updated)
    }

    pub(super) fn replace_in_session(&self, session_id: i64, query: &str, replacement: &str, fields: &str) -> AppResult<u32> {
        let needle = query.trim();
        if needle.is_empty() {
            return Err(AppError::Validation("查找内容不能为空".into()));
        }
        let mode = match fields.trim().to_ascii_lowercase().as_str() {
            "original" => "original",
            "translated" => "translated",
            "both" => "both",
            other => return Err(AppError::Validation(format!("不支持的替换范围：{other}"))),
        };
        let mut conn = self.lock()?;
        let tx = conn.transaction()?;
        if !session_exists(&tx, session_id)? {
            return Err(not_found("会话", session_id));
        }
        let segments = query_segments(&tx, session_id)?;
        let mut changed = 0u32;
        for segment in segments {
            let next_original = if mode == "original" || mode == "both" { segment.original.replace(needle, replacement) } else { segment.original.clone() };
            let next_translated = if (mode == "translated" || mode == "both") && segment.translated.is_some() {
                segment.translated.as_ref().map(|text| text.replace(needle, replacement))
            } else {
                segment.translated.clone()
            };
            let next_secondary = if (mode == "translated" || mode == "both") && segment.translated_secondary.is_some() {
                segment.translated_secondary.as_ref().map(|text| text.replace(needle, replacement))
            } else {
                segment.translated_secondary.clone()
            };
            if next_original == segment.original && next_translated == segment.translated && next_secondary == segment.translated_secondary {
                continue;
            }
            let skipped = if next_translated.is_some() { false } else { segment.translation_skipped };
            tx.execute(
                "UPDATE segments SET original = ?1, translated = ?2, translated_secondary = ?3, edited = 1, translation_skipped = ?4 WHERE id = ?5",
                params![next_original, next_translated, next_secondary, i64::from(skipped), segment.id],
            )?;
            changed = changed.saturating_add(1);
        }
        tx.commit()?;
        Ok(changed)
    }

    pub(super) fn update_segment_speaker(&self, segment_id: i64, speaker: Option<&str>) -> AppResult<SubtitleSegment> {
        let normalized = speaker.map(str::trim).filter(|value| !value.is_empty());
        let conn = self.lock()?;
        execute_existing(&conn, "UPDATE segments SET speaker = ?1 WHERE id = ?2", params![normalized, segment_id], "字幕段", segment_id)?;
        conn.query_row(&format!("SELECT {SEGMENT_COLUMNS} FROM segments WHERE id = ?1"), params![segment_id], segment_from_row).map_err(Into::into)
    }

    pub(super) fn remember_translation(&self, source: &str, target_lang: &str, translated: &str) -> AppResult<()> {
        let source = source.trim();
        let target_lang = target_lang.trim();
        let translated = translated.trim();
        if source.is_empty() || target_lang.is_empty() || translated.is_empty() || source.chars().count() > 2000 || translated.chars().count() > 2000 {
            return Ok(());
        }
        let conn = self.lock()?;
        conn.execute(
            "INSERT INTO translation_memory (source, target_lang, translated, updated_at) VALUES (?1, ?2, ?3, ?4) ON CONFLICT(source, target_lang) DO UPDATE SET translated = excluded.translated, updated_at = excluded.updated_at",
            params![source, target_lang, translated, now_rfc3339()],
        )?;
        Ok(())
    }

    pub(super) fn lookup_translation_memory(&self, source: &str, target_lang: &str) -> AppResult<Option<String>> {
        let source = source.trim();
        let target_lang = target_lang.trim();
        if source.is_empty() || target_lang.is_empty() {
            return Ok(None);
        }
        let conn = self.lock()?;
        Ok(conn
            .query_row("SELECT translated FROM translation_memory WHERE source = ?1 AND target_lang = ?2", params![source, target_lang], |row| row.get::<_, String>(0))
            .optional()?)
    }

    pub(super) fn list_translation_memory(&self) -> AppResult<Vec<TranslationMemoryEntry>> {
        let conn = self.lock()?;
        let mut stmt = conn.prepare("SELECT id, source, target_lang, translated, updated_at FROM translation_memory ORDER BY updated_at DESC, id DESC LIMIT 500")?;
        let entries = stmt
            .query_map([], |row| {
                Ok(TranslationMemoryEntry {
                    id: row.get(0)?,
                    source: row.get(1)?,
                    target_lang: row.get(2)?,
                    translated: row.get(3)?,
                    updated_at: row.get(4)?,
                })
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(entries)
    }

    pub(super) fn delete_translation_memory(&self, id: i64) -> AppResult<()> {
        let conn = self.lock()?;
        execute_existing(&conn, "DELETE FROM translation_memory WHERE id = ?1", params![id], "译文偏好", id)
    }

    pub(super) fn clear_translation_memory(&self) -> AppResult<u32> {
        let conn = self.lock()?;
        Ok(to_u32(conn.execute("DELETE FROM translation_memory", [])? as i64))
    }

    pub(super) fn mark_session_ephemeral(&self, session_id: i64) -> AppResult<()> {
        let conn = self.lock()?;
        execute_existing(&conn, "UPDATE sessions SET ephemeral = 1 WHERE id = ?1", params![session_id], "会话", session_id)
    }

    pub(super) fn purge_ephemeral_sessions(&self) -> AppResult<u32> {
        let mut conn = self.lock()?;
        let ids: Vec<i64> = {
            let mut stmt = conn.prepare("SELECT id FROM sessions WHERE ephemeral = 1")?;
            let rows = stmt.query_map([], |row| row.get(0))?.collect::<rusqlite::Result<Vec<_>>>()?;
            rows
        };
        if ids.is_empty() {
            return Ok(0);
        }
        let tx = conn.transaction()?;
        for id in &ids {
            tx.execute("DELETE FROM sessions WHERE id = ?1", params![id])?;
        }
        tx.commit()?;
        drop(conn);
        for id in &ids {
            remove_audio_file(*id);
        }
        Ok(to_u32(ids.len() as i64))
    }
}

fn format_rfc3339_ms(ms: i64) -> String {
    Local.timestamp_millis_opt(ms).single().map(|dt| dt.to_rfc3339_opts(SecondsFormat::Secs, false)).unwrap_or_else(now_rfc3339)
}

fn read_wav_parts(path: &Path) -> AppResult<(Vec<u8>, Vec<u8>)> {
    let data = fs::read(path)?;
    if data.len() < 12 || &data[0..4] != b"RIFF" || &data[8..12] != b"WAVE" {
        return Err(AppError::Validation("不是有效的 WAV 文件".into()));
    }
    let mut pos = 12usize;
    let mut fmt: Option<Vec<u8>> = None;
    let mut pcm: Option<Vec<u8>> = None;
    while pos + 8 <= data.len() {
        let id = &data[pos..pos + 4];
        let size = u32::from_le_bytes([data[pos + 4], data[pos + 5], data[pos + 6], data[pos + 7]]) as usize;
        let start = pos + 8;
        let end = start.checked_add(size).filter(|end| *end <= data.len()).ok_or_else(|| AppError::Validation("WAV 数据块长度无效".into()))?;
        if id == b"fmt " {
            fmt = Some(data[start..end].to_vec());
        } else if id == b"data" {
            pcm = Some(data[start..end].to_vec());
        }
        pos = end + (size & 1);
    }
    let fmt = fmt.ok_or_else(|| AppError::Validation("WAV 缺少 fmt 块".into()))?;
    let pcm = pcm.ok_or_else(|| AppError::Validation("WAV 缺少 data 块".into()))?;
    Ok((fmt, pcm))
}

fn concat_wav_files(files: &[PathBuf], target: &Path) -> AppResult<bool> {
    let mut fmt: Option<Vec<u8>> = None;
    let mut pcm_all = Vec::new();
    for file in files {
        let (file_fmt, file_pcm) = match read_wav_parts(file) {
            Ok(parts) => parts,
            Err(err) => {
                log::warn!("跳过无法解析的音频文件（{}）：{err}", file.display());
                continue;
            }
        };
        match &fmt {
            None => {
                fmt = Some(file_fmt);
                pcm_all.extend_from_slice(&file_pcm);
            }
            Some(existing) if *existing == file_fmt => pcm_all.extend_from_slice(&file_pcm),
            Some(_) => log::warn!("跳过音频格式不一致的文件：{}", file.display()),
        }
    }
    let Some(fmt) = fmt else {
        return Ok(false);
    };
    if pcm_all.is_empty() {
        return Ok(false);
    }
    let pad = pcm_all.len() % 2;
    let fmt_chunk_size = 8u32 + fmt.len() as u32;
    let data_chunk_size = 8u32 + pcm_all.len() as u32 + pad as u32;
    let riff_size = 4u32 + fmt_chunk_size + data_chunk_size;
    let mut out = Vec::with_capacity(8 + riff_size as usize);
    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&riff_size.to_le_bytes());
    out.extend_from_slice(b"WAVE");
    out.extend_from_slice(b"fmt ");
    out.extend_from_slice(&(fmt.len() as u32).to_le_bytes());
    out.extend_from_slice(&fmt);
    out.extend_from_slice(b"data");
    out.extend_from_slice(&(pcm_all.len() as u32).to_le_bytes());
    out.extend_from_slice(&pcm_all);
    if pad == 1 {
        out.push(0);
    }
    if let Some(parent) = target.parent().filter(|parent| !parent.as_os_str().is_empty()) {
        fs::create_dir_all(parent)?;
    }
    fs::write(target, out)?;
    Ok(true)
}

fn merge_session_audio(source_ids: &[i64], new_id: i64) {
    let files: Vec<PathBuf> = source_ids.iter().map(|id| audio_file_path(*id)).filter(|path| path.is_file()).collect();
    if files.is_empty() {
        return;
    }
    let target = audio_file_path(new_id);
    match concat_wav_files(&files, &target) {
        Ok(true) => {
            for file in &files {
                if let Err(err) = fs::remove_file(file) {
                    log::warn!("删除已合并的会话音频失败（{}）：{err}", file.display());
                }
            }
        }
        Ok(false) => log::warn!("合并会话音频失败：没有可用的 WAV 数据"),
        Err(err) => log::warn!("合并会话音频失败：{err}"),
    }
}

#[derive(Clone, Debug)]
struct ParsedCue {
    start_ms: i64,
    end_ms: i64,
    text: String,
}

fn parse_timestamp(raw: &str) -> Option<i64> {
    let token = raw.split_whitespace().next()?;
    let (clock, frac) = token.split_once(',').or_else(|| token.split_once('.')).unwrap_or((token, "0"));
    let parts: Vec<&str> = clock.split(':').collect();
    let (hours, minutes, seconds) = match parts.as_slice() {
        [h, m, s] => (h.parse::<i64>().ok()?, m.parse::<i64>().ok()?, s.parse::<i64>().ok()?),
        [m, s] => (0, m.parse::<i64>().ok()?, s.parse::<i64>().ok()?),
        _ => return None,
    };
    let digits: String = frac.chars().take_while(|ch| ch.is_ascii_digit()).collect();
    if digits.len() < frac.len() {
        return None;
    }
    let millis = match digits.len() {
        0 => 0,
        1 => digits.parse::<i64>().ok()? * 100,
        2 => digits.parse::<i64>().ok()? * 10,
        _ => digits[..3].parse::<i64>().ok()?,
    };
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
        if line.trim().is_empty() {
            if !current.is_empty() {
                blocks.push(std::mem::take(&mut current));
            }
        } else {
            current.push(line);
        }
    }
    if !current.is_empty() {
        blocks.push(current);
    }
    blocks
}

fn parse_srt(content: &str) -> AppResult<Vec<ParsedCue>> {
    let normalized = content.trim_start_matches('\u{feff}').replace("\r\n", "\n").replace('\r', "\n");
    let mut cues = Vec::new();
    for block in blocks_of_lines(&normalized) {
        let timing_index = block.iter().position(|line| line.contains("-->")).ok_or_else(|| AppError::Validation("SRT 字幕块缺少时间轴".into()))?;
        let (start_ms, end_ms) = parse_timing_line(block[timing_index])?;
        let text = block[timing_index + 1..].join("\n").trim().to_string();
        if text.is_empty() {
            continue;
        }
        cues.push(ParsedCue { start_ms, end_ms, text });
    }
    Ok(cues)
}

fn strip_vtt_markup(text: &str) -> String {
    let mut out = String::new();
    let mut in_tag = false;
    for ch in text.chars() {
        match ch {
            '<' => in_tag = true,
            '>' => in_tag = false,
            _ if !in_tag => out.push(ch),
            _ => {}
        }
    }
    out.replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&nbsp;", " ")
        .replace("&lrm;", "")
        .replace("&rlm;", "")
}

fn parse_vtt(content: &str) -> AppResult<Vec<ParsedCue>> {
    let normalized = content.trim_start_matches('\u{feff}').replace("\r\n", "\n").replace('\r', "\n");
    let mut cues = Vec::new();
    for block in blocks_of_lines(&normalized) {
        let first = block[0].trim();
        if first.starts_with("WEBVTT") || first.starts_with("NOTE") || first.starts_with("STYLE") || first.starts_with("REGION") {
            continue;
        }
        let Some(timing_index) = block.iter().position(|line| line.contains("-->")) else {
            continue;
        };
        let (start_ms, end_ms) = parse_timing_line(block[timing_index])?;
        let text = strip_vtt_markup(&block[timing_index + 1..].join("\n")).trim().to_string();
        if text.is_empty() {
            continue;
        }
        cues.push(ParsedCue { start_ms, end_ms, text });
    }
    Ok(cues)
}

fn import_cues(tx: &rusqlite::Transaction<'_>, cues: Vec<ParsedCue>) -> AppResult<i64> {
    if cues.is_empty() {
        return Err(AppError::Validation("未解析到任何字幕".into()));
    }
    let base_ms = Local::now().timestamp_millis();
    let started_at = format_rfc3339_ms(base_ms);
    let last_end = cues.iter().map(|cue| cue.end_ms).max().unwrap_or(0);
    let ended_at = format_rfc3339_ms(base_ms + last_end);
    let title = auto_title(&cues[0].text, None);
    tx.execute(
        "INSERT INTO sessions (started_at, ended_at, source_lang, target_lang, title, favorite, tags, sync_id) VALUES (?1, ?2, 'auto', 'zh-CN', ?3, 0, '[]', ?4)",
        params![started_at, ended_at, title, Uuid::new_v4().to_string()],
    )?;
    let session_id = tx.last_insert_rowid();
    for cue in cues {
        let duration = (cue.end_ms - cue.start_ms).clamp(1, i64::from(u32::MAX)) as u32;
        tx.execute(
            "INSERT INTO segments (session_id, ts_ms, original, translated, translated_secondary, detected_lang, target_lang, speaker, duration_ms, latency_ms, translated_extra, edited, translation_skipped, asr_ms, translate_ms) VALUES (?1, ?2, ?3, NULL, NULL, NULL, NULL, NULL, ?4, 0, '[]', 0, 1, 0, 0)",
            params![session_id, base_ms + cue.start_ms, cue.text, i64::from(duration)],
        )?;
    }
    Ok(session_id)
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct JsonSessionMeta {
    started_at: Option<String>,
    ended_at: Option<String>,
    source_lang: Option<String>,
    target_lang: Option<String>,
    title: Option<String>,
    favorite: bool,
    tags: Vec<String>,
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct JsonSegment {
    ts_ms: i64,
    original: String,
    translated: Option<String>,
    translated_secondary: Option<String>,
    detected_lang: Option<String>,
    target_lang: Option<String>,
    speaker: Option<String>,
    duration_ms: u32,
    latency_ms: u32,
    translated_extra: Vec<String>,
    edited: bool,
    translation_skipped: bool,
    asr_ms: u32,
    translate_ms: u32,
}

fn import_json(tx: &rusqlite::Transaction<'_>, content: &str) -> AppResult<i64> {
    let value: serde_json::Value = serde_json::from_str(content).map_err(|err| AppError::Validation(format!("JSON 字幕格式无效：{err}")))?;
    let (meta, segments_value): (JsonSessionMeta, Vec<serde_json::Value>) = match &value {
        serde_json::Value::Array(items) => (JsonSessionMeta::default(), items.clone()),
        serde_json::Value::Object(map) => {
            let segments = map
                .get("segments")
                .and_then(|item| item.as_array())
                .cloned()
                .ok_or_else(|| AppError::Validation("JSON 字幕缺少 segments 数组".into()))?;
            let meta = match map.get("session") {
                Some(session) => serde_json::from_value(session.clone()).map_err(|err| AppError::Validation(format!("JSON 会话信息无效：{err}")))?,
                None => JsonSessionMeta::default(),
            };
            (meta, segments)
        }
        _ => return Err(AppError::Validation("JSON 字幕格式无效".into())),
    };
    let mut segments = Vec::new();
    for item in segments_value {
        let segment: JsonSegment = serde_json::from_value(item).map_err(|err| AppError::Validation(format!("JSON 字幕段无效：{err}")))?;
        if segment.original.trim().is_empty() {
            continue;
        }
        segments.push(segment);
    }
    if segments.is_empty() {
        return Err(AppError::Validation("未解析到任何字幕".into()));
    }
    let started_at = meta.started_at.as_deref().map(str::trim).filter(|value| !value.is_empty()).map(str::to_string).unwrap_or_else(now_rfc3339);
    let base_ms = chrono::DateTime::parse_from_rfc3339(&started_at).map(|dt| dt.timestamp_millis()).unwrap_or_else(|_| Local::now().timestamp_millis());
    let source_lang = meta.source_lang.as_deref().map(str::trim).filter(|value| !value.is_empty()).unwrap_or("auto").to_string();
    let target_lang = meta.target_lang.as_deref().map(str::trim).filter(|value| !value.is_empty()).unwrap_or("zh-CN").to_string();
    let title = meta
        .title
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string)
        .or_else(|| auto_title(&segments[0].original, segments[0].translated.as_deref()));
    let tags = normalize_tags(&meta.tags);
    tx.execute(
        "INSERT INTO sessions (started_at, ended_at, source_lang, target_lang, title, favorite, tags, sync_id) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
        params![started_at, meta.ended_at, source_lang, target_lang, title, i64::from(meta.favorite), translated_extra_json(&tags), Uuid::new_v4().to_string()],
    )?;
    let session_id = tx.last_insert_rowid();
    for tag in &tags {
        tx.execute("INSERT OR IGNORE INTO session_tags (session_id, tag) VALUES (?1, ?2)", params![session_id, tag])?;
    }
    for (index, segment) in segments.iter().enumerate() {
        let ts_ms = if segment.ts_ms > 0 { segment.ts_ms } else { base_ms + index as i64 * 1000 };
        tx.execute(
            "INSERT INTO segments (session_id, ts_ms, original, translated, translated_secondary, detected_lang, target_lang, speaker, duration_ms, latency_ms, translated_extra, edited, translation_skipped, asr_ms, translate_ms) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15)",
            params![
                session_id,
                ts_ms,
                segment.original.trim(),
                segment.translated,
                segment.translated_secondary,
                segment.detected_lang,
                segment.target_lang,
                segment.speaker,
                i64::from(segment.duration_ms.max(300)),
                i64::from(segment.latency_ms),
                translated_extra_json(&segment.translated_extra),
                i64::from(segment.edited),
                i64::from(segment.translation_skipped),
                i64::from(segment.asr_ms),
                i64::from(segment.translate_ms),
            ],
        )?;
    }
    Ok(session_id)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn open_store(dir: &tempfile::TempDir) -> SqliteHistoryStore {
        SqliteHistoryStore::open(&dir.path().join("shio.db"), None).unwrap()
    }

    fn seg<'a>(ts_ms: i64, original: &'a str, translated: Option<&'a str>) -> NewSegment<'a> {
        NewSegment {
            ts_ms,
            original,
            translated,
            translated_secondary: None,
            detected_lang: Some("en"),
            target_lang: Some("zh-CN"),
            speaker: None,
            duration_ms: 500,
            latency_ms: 100,
            translated_extra: &[],
            edited: false,
            translation_skipped: false,
            asr_ms: 0,
            translate_ms: 0,
        }
    }

    #[test]
    fn tags_roundtrip_and_filterable() {
        let dir = tempfile::tempdir().unwrap();
        let store = open_store(&dir);
        let a = store.create_session("en", "zh-CN").unwrap();
        let b = store.create_session("en", "zh-CN").unwrap();
        let tags = store.set_session_tags(a, &[" 会议 ".into(), "产品".into(), "会议".into(), "  ".into()]).unwrap();
        assert_eq!(tags, vec!["产品".to_string(), "会议".to_string()]);
        store.set_session_tags(b, &["个人".into()]).unwrap();
        assert_eq!(store.list_tags().unwrap(), vec!["个人".to_string(), "产品".to_string(), "会议".to_string()]);
        let sessions = store.list_sessions().unwrap();
        assert_eq!(sessions.iter().find(|s| s.id == a).unwrap().tags, vec!["产品".to_string(), "会议".to_string()]);
        let replaced = store.set_session_tags(a, &["个人".into()]).unwrap();
        assert_eq!(replaced, vec!["个人".to_string()]);
        assert!(store.set_session_tags(9999, &["x".into()]).is_err());
        store.delete_session(b).unwrap();
        assert_eq!(store.list_tags().unwrap(), vec!["个人".to_string()], "删除会话后标签应级联清理");
    }

    #[test]
    fn bookmarks_add_list_delete_and_cascade() {
        let dir = tempfile::tempdir().unwrap();
        let store = open_store(&dir);
        let session = store.create_session("en", "zh-CN").unwrap();
        assert!(store.list_bookmarks(session).unwrap().is_empty());
        let second = store.add_bookmark(session, 2_000, "重点").unwrap();
        let first = store.add_bookmark(session, 1_000, "  开头  ").unwrap();
        assert_eq!(first.label, "开头");
        assert_eq!(first.session_id, session);
        assert!(matches!(store.add_bookmark(session, 1_000, "   "), Err(AppError::Validation(_))));
        assert!(matches!(store.add_bookmark(9999, 1_000, "x"), Err(AppError::NotFound(_))));
        let listed = store.list_bookmarks(session).unwrap();
        assert_eq!(listed.iter().map(|b| b.id).collect::<Vec<_>>(), vec![first.id, second.id], "按 ts_ms 升序");
        store.delete_bookmark(first.id).unwrap();
        assert_eq!(store.list_bookmarks(session).unwrap().len(), 1);
        assert!(matches!(store.delete_bookmark(first.id), Err(AppError::NotFound(_))));
        store.delete_session(session).unwrap();
        assert!(matches!(store.list_bookmarks(session), Err(AppError::NotFound(_))));
        let orphan_count: i64 = store.lock().unwrap().query_row("SELECT COUNT(*) FROM session_bookmarks", [], |row| row.get(0)).unwrap();
        assert_eq!(orphan_count, 0);
    }

    #[test]
    fn rename_speaker_updates_only_matching_segments() {
        let dir = tempfile::tempdir().unwrap();
        let store = open_store(&dir);
        let session = store.create_session("en", "zh-CN").unwrap();
        let other = store.create_session("en", "zh-CN").unwrap();
        let mut first = seg(1_000, "one", Some("一"));
        first.speaker = Some("说话人 1");
        let mut second = seg(2_000, "two", Some("二"));
        second.speaker = Some("说话人 2");
        let mut third = seg(3_000, "three", Some("三"));
        third.speaker = Some("说话人 1");
        store.add_segment(session, first).unwrap();
        store.add_segment(session, second).unwrap();
        store.add_segment(session, third).unwrap();
        let mut other_seg = seg(1_000, "other", Some("别的"));
        other_seg.speaker = Some("说话人 1");
        store.add_segment(other, other_seg).unwrap();

        assert_eq!(store.rename_speaker(session, "说话人 1", "Alice").unwrap(), 2);
        let speakers: Vec<Option<String>> = store.session_segments(session).unwrap().into_iter().map(|s| s.speaker).collect();
        assert_eq!(speakers, vec![Some("Alice".into()), Some("说话人 2".into()), Some("Alice".into())]);
        assert_eq!(store.session_segments(other).unwrap()[0].speaker.as_deref(), Some("说话人 1"), "不影响其他会话");
        assert!(matches!(store.rename_speaker(session, " ", "x"), Err(AppError::Validation(_))));
        assert!(matches!(store.rename_speaker(9999, "a", "b"), Err(AppError::NotFound(_))));
    }

    #[test]
    fn voiceprints_register_match_list_and_delete() {
        let dir = tempfile::tempdir().unwrap();
        let store = open_store(&dir);
        let session = store.create_session("en", "zh-CN").unwrap();
        let plain = store.add_segment(session, seg(1_000, "no embedding", Some("无向量"))).unwrap();
        let alice = store.add_segment(session, seg(2_000, "alice", Some("爱丽丝"))).unwrap();
        let bob = store.add_segment(session, seg(3_000, "bob", Some("鲍勃"))).unwrap();
        store.set_segment_embedding(alice, &[1.0, 0.0, 0.0]).unwrap();
        store.set_segment_embedding(bob, &[0.0, 1.0, 0.0]).unwrap();
        assert!(matches!(store.set_segment_embedding(9999, &[1.0]), Err(AppError::NotFound(_))));

        let err = store.register_voiceprint("无名", plain).unwrap_err();
        assert_eq!(err.code(), "voiceprint.no_embedding");
        assert!(matches!(store.register_voiceprint("  ", alice), Err(AppError::Validation(_))));

        let first = store.register_voiceprint("Alice", alice).unwrap();
        assert_eq!((first.name.as_str(), first.samples), ("Alice", 1));
        let second = store.register_voiceprint("Alice", alice).unwrap();
        assert_eq!(second.samples, 2);
        store.register_voiceprint("Bob", bob).unwrap();
        let listed = store.list_voiceprints().unwrap();
        assert_eq!(listed.len(), 2);
        assert_eq!(listed[0].name, "Alice");
        assert_eq!(listed[0].samples, 2);
        assert_eq!(listed[1].name, "Bob");
        assert_eq!(listed[1].samples, 1);

        assert_eq!(store.match_voiceprint(&[0.99, 0.01, 0.0], 0.9).unwrap().as_deref(), Some("Alice"));
        assert_eq!(store.match_voiceprint(&[0.0, 1.0, 0.0], 0.9).unwrap().as_deref(), Some("Bob"));
        assert_eq!(store.match_voiceprint(&[0.0, 0.0, 1.0], 0.9).unwrap(), None);
        assert_eq!(store.match_voiceprint(&[], 0.5).unwrap(), None);
        assert_eq!(store.match_voiceprint(&[1.0, 0.0], 0.5).unwrap(), None, "维度不同不匹配");

        store.delete_voiceprint(listed[0].id).unwrap();
        assert_eq!(store.list_voiceprints().unwrap().iter().map(|v| v.name.as_str()).collect::<Vec<_>>(), vec!["Bob"]);
        assert!(matches!(store.delete_voiceprint(9999), Err(AppError::NotFound(_))));
    }

    #[test]
    fn usage_events_aggregate_by_provider_and_day_with_cost() {
        let dir = tempfile::tempdir().unwrap();
        let store = open_store(&dir);
        store.record_usage("google", 100, None, None, 120, true).unwrap();
        store.record_usage("google", 50, None, None, 80, false).unwrap();
        store.record_usage("llm", 300, Some(1_000), Some(500), 900, true).unwrap();
        store.record_usage("deepl", 20, None, None, 60, true).unwrap();

        let report = store.usage_report(7, 2.0, 4.0).unwrap();
        assert_eq!(report.days, 7);
        assert_eq!(report.daily.len(), 7);
        assert_eq!(report.total_requests, 4);
        assert_eq!(report.total_failures, 1);
        assert_eq!(report.total_chars, 470);
        assert_eq!(report.total_tokens_in, 1_000);
        assert_eq!(report.total_tokens_out, 500);
        let expected_cost = 1_000.0 * 2.0 / 1e6 + 500.0 * 4.0 / 1e6;
        assert!((report.estimated_cost - expected_cost).abs() < 1e-12);
        let providers: Vec<&str> = report.providers.iter().map(|p| p.provider.as_str()).collect();
        assert_eq!(providers, vec!["deepl", "google", "llm"]);
        let google = report.providers.iter().find(|p| p.provider == "google").unwrap();
        assert_eq!((google.requests, google.failures, google.chars), (2, 1, 150));
        assert_eq!(google.avg_latency_ms, 100);
        let llm = report.providers.iter().find(|p| p.provider == "llm").unwrap();
        assert!((llm.estimated_cost - expected_cost).abs() < 1e-12);
        let today = &report.daily[6];
        assert_eq!(today.date, Local::now().format("%Y-%m-%d").to_string());
        assert_eq!((today.requests, today.chars), (4, 470));
        assert!((today.cost - expected_cost).abs() < 1e-12);
        assert_eq!(report.daily[0].requests, 0);

        let all = store.usage_report(0, 0.0, 0.0).unwrap();
        assert_eq!(all.days, 0);
        assert_eq!(all.daily.len(), 1);
        assert_eq!(all.estimated_cost, 0.0);
    }

    #[test]
    fn runtime_counters_roundtrip_and_default() {
        let dir = tempfile::tempdir().unwrap();
        let store = open_store(&dir);
        assert_eq!(store.load_runtime_counters().unwrap(), RuntimeCounters::default());
        let counters = RuntimeCounters { dropped: 3, retries: 5, reconnects: 1, fallbacks: 2, failures: 4, last_provider: Some("llm".into()) };
        store.save_runtime_counters(&counters).unwrap();
        assert_eq!(store.load_runtime_counters().unwrap(), counters);
        store.save_runtime_counters(&RuntimeCounters { dropped: 9, ..Default::default() }).unwrap();
        let reset = store.load_runtime_counters().unwrap();
        assert_eq!(reset, RuntimeCounters { dropped: 9, ..Default::default() });
        assert_eq!(reset.last_provider, None);
    }

    #[test]
    fn glossary_candidates_include_edited_repeated_and_differing_pairs() {
        let dir = tempfile::tempdir().unwrap();
        let store = open_store(&dir);
        let session = store.create_session("en", "zh-CN").unwrap();
        store.add_segment(session, seg(1_000, "Shio", Some("汐"))).unwrap();
        store.add_segment(session, seg(2_000, "Shio", Some("汐"))).unwrap();
        store.add_segment(session, seg(3_000, "gpu", Some("显卡"))).unwrap();
        store.add_segment(session, seg(4_000, "gpu", Some("图形处理器"))).unwrap();
        let edited = store.add_segment(session, seg(5_000, "once", Some("一次"))).unwrap();
        store.update_segment(edited, None, Some(Some("仅此一次")), None, None).unwrap();
        store.add_segment(session, seg(6_000, "unique", Some("唯一"))).unwrap();

        let candidates = store.glossary_candidates(Some(session), None).unwrap();
        let pairs: Vec<(&str, &str, u32)> = candidates.iter().map(|c| (c.source.as_str(), c.target.as_str(), c.count)).collect();
        assert_eq!(
            pairs,
            vec![("Shio", "汐", 2), ("gpu", "图形处理器", 1), ("gpu", "显卡", 1), ("once", "仅此一次", 1)],
            "编辑段、重复源与多译法都应入选，唯一未编辑段排除，按次数/原文/译文排序"
        );
        assert!(!pairs.iter().any(|(source, _, _)| *source == "unique"));
        let limited = store.glossary_candidates(Some(session), Some(2)).unwrap();
        assert_eq!(limited.len(), 2);
        assert_eq!(limited[0].source, "Shio");
        let all = store.glossary_candidates(None, None).unwrap();
        assert_eq!(all.len(), 4);
        assert!(matches!(store.glossary_candidates(Some(9999), None), Err(AppError::NotFound(_))));
    }

    #[test]
    fn merge_sessions_concatenates_chronologically_shifts_overlaps_and_moves_tags_bookmarks() {
        let dir = tempfile::tempdir().unwrap();
        let store = open_store(&dir);
        let first = store.create_session("en", "zh-CN").unwrap();
        store.lock().unwrap().execute("UPDATE sessions SET started_at = '2026-12-01T10:00:00+08:00', ended_at = '2026-12-01T10:01:00+08:00' WHERE id = ?1", params![first]).unwrap();
        store.add_segment(first, seg(9_400, "first", Some("第一"))).unwrap();
        store.add_segment(first, seg(9_900, "second", Some("第二"))).unwrap();
        store.set_session_tags(first, &["会议".into()]).unwrap();
        store.add_bookmark(first, 9_600, "书签一").unwrap();

        let second = store.create_session("ja", "zh-CN").unwrap();
        store.lock().unwrap().execute("UPDATE sessions SET started_at = '2026-12-01T09:59:30+08:00', ended_at = '2026-12-01T10:02:00+08:00' WHERE id = ?1", params![second]).unwrap();
        store.add_segment(second, seg(9_000, "zeroth", Some("零"))).unwrap();
        store.set_session_tags(second, &["产品".into()]).unwrap();
        store.add_bookmark(second, 9_500, "书签零").unwrap();

        let merged = store.merge_sessions(&[first, second], Some("合并会议")).unwrap();
        let sessions = store.list_sessions().unwrap();
        assert_eq!(sessions.iter().map(|s| s.id).collect::<Vec<_>>(), vec![merged], "源会话已删除");
        let summary = sessions.iter().find(|s| s.id == merged).unwrap();
        assert_eq!(summary.title.as_deref(), Some("合并会议"));
        assert_eq!(summary.started_at, "2026-12-01T09:59:30+08:00");
        assert_eq!(summary.ended_at.as_deref(), Some("2026-12-01T10:02:00+08:00"));
        assert_eq!(summary.source_lang, "ja");
        assert_eq!(summary.tags, vec!["产品".to_string(), "会议".to_string()]);
        assert_eq!(summary.segment_count, 3);

        let segments = store.session_segments(merged).unwrap();
        assert_eq!(segments.iter().map(|s| s.original.as_str()).collect::<Vec<_>>(), vec!["zeroth", "first", "second"]);
        // 后一会话从 9400 开始，但前一会话（zeroth 段）结束于 9500，因此整体后移 100 ms
        assert_eq!(segments.iter().map(|s| s.ts_ms).collect::<Vec<_>>(), vec![9_000, 9_500, 10_000]);
        let bookmarks = store.list_bookmarks(merged).unwrap();
        assert_eq!(bookmarks.iter().map(|b| (b.label.as_str(), b.ts_ms)).collect::<Vec<_>>(), vec![("书签零", 9_500), ("书签一", 9_700)]);

        assert!(matches!(store.merge_sessions(&[merged], None), Err(AppError::Validation(_))));
        assert!(matches!(store.merge_sessions(&[merged, 9999], None), Err(AppError::NotFound(_))));
    }

    #[test]
    fn split_session_moves_tail_segments_bookmarks_and_copies_tags() {
        let dir = tempfile::tempdir().unwrap();
        let store = open_store(&dir);
        let session = store.create_session("en", "zh-CN").unwrap();
        let a = store.add_segment(session, seg(1_000, "a", Some("甲"))).unwrap();
        let b = store.add_segment(session, seg(2_000, "b", Some("乙"))).unwrap();
        let c = store.add_segment(session, seg(3_000, "c", Some("丙"))).unwrap();
        store.set_session_tags(session, &["会议".into()]).unwrap();
        store.add_bookmark(session, 1_500, "前").unwrap();
        store.add_bookmark(session, 2_500, "后").unwrap();

        let new_id = store.split_session(session, b).unwrap();
        assert_eq!(store.session_segments(session).unwrap().iter().map(|s| s.id).collect::<Vec<_>>(), vec![a]);
        let moved = store.session_segments(new_id).unwrap();
        assert_eq!(moved.iter().map(|s| s.id).collect::<Vec<_>>(), vec![b, c]);
        let sessions = store.list_sessions().unwrap();
        let created = sessions.iter().find(|s| s.id == new_id).unwrap();
        assert_eq!(created.tags, vec!["会议".to_string()]);
        assert_eq!(created.started_at, format_rfc3339_ms(2_000));
        assert_eq!(store.list_bookmarks(session).unwrap().iter().map(|b| b.label.as_str()).collect::<Vec<_>>(), vec!["前"]);
        assert_eq!(store.list_bookmarks(new_id).unwrap().iter().map(|b| b.label.as_str()).collect::<Vec<_>>(), vec!["后"]);

        assert!(matches!(store.split_session(session, b), Err(AppError::Validation(_))), "b 已不在原会话");
        assert!(matches!(store.split_session(session, 9999), Err(AppError::NotFound(_))));
    }

    #[test]
    fn import_srt_vtt_and_json_subtitles() {
        let dir = tempfile::tempdir().unwrap();
        let store = open_store(&dir);
        let srt = "1\n00:00:01,000 --> 00:00:02,500\nHello there\n\n2\n00:00:03,000 --> 00:00:04,000\nSecond line\nline two\n";
        let srt_session = store.import_subtitles("srt", srt).unwrap();
        let segments = store.session_segments(srt_session).unwrap();
        assert_eq!(segments.len(), 2);
        assert_eq!(segments[0].original, "Hello there");
        assert_eq!(segments[0].duration_ms, 1500);
        assert_eq!(segments[1].original, "Second line\nline two");
        assert_eq!(segments[1].ts_ms - segments[0].ts_ms, 2000);
        assert!(segments.iter().all(|s| s.translated.is_none() && s.translation_skipped));
        assert!(store.failed_segments(srt_session).unwrap().is_empty(), "导入的未翻译段不计为失败");
        let session = store.list_sessions().unwrap().into_iter().find(|s| s.id == srt_session).unwrap();
        assert_eq!(session.title.as_deref(), Some("Hello there"));

        let vtt = "WEBVTT\n\nNOTE ignore me\n\n00:01.000 --> 00:02.000\n<v Speaker>Hi &amp; bye</v>\n\ncue-2\n00:00:03.500 --> 00:00:04.000\nSecond\n";
        let vtt_session = store.import_subtitles("VTT", vtt).unwrap();
        let vtt_segments = store.session_segments(vtt_session).unwrap();
        assert_eq!(vtt_segments.len(), 2);
        assert_eq!(vtt_segments[0].original, "Hi & bye");
        assert_eq!(vtt_segments[0].duration_ms, 1000);
        assert_eq!(vtt_segments[1].original, "Second");
        assert_eq!(vtt_segments[1].duration_ms, 500);

        let json = r#"{"session":{"sourceLang":"ja","targetLang":"zh-CN","title":"导入测试","tags":["导入"],"startedAt":"2026-12-01T10:00:00+08:00"},"segments":[{"tsMs":1000,"original":"こんにちは","translated":"你好","translatedExtra":["hi"],"durationMs":700,"edited":true,"translationSkipped":false}]}"#;
        let json_session = store.import_subtitles("json", json).unwrap();
        let json_segments = store.session_segments(json_session).unwrap();
        assert_eq!(json_segments.len(), 1);
        assert_eq!(json_segments[0].original, "こんにちは");
        assert_eq!(json_segments[0].translated.as_deref(), Some("你好"));
        assert_eq!(json_segments[0].translated_extra, vec!["hi".to_string()]);
        assert!(json_segments[0].edited);
        let json_summary = store.list_sessions().unwrap().into_iter().find(|s| s.id == json_session).unwrap();
        assert_eq!(json_summary.title.as_deref(), Some("导入测试"));
        assert_eq!(json_summary.tags, vec!["导入".to_string()]);

        assert!(matches!(store.import_subtitles("txt", "x"), Err(AppError::Validation(_))));
        assert!(matches!(store.import_subtitles("srt", "   "), Err(AppError::Validation(_))));
        assert!(matches!(store.import_subtitles("json", "{bad"), Err(AppError::Validation(_))));
    }

    #[test]
    fn sync_bundle_apply_dedupes_by_sync_id_and_merges_voiceprints() {
        let dir = tempfile::tempdir().unwrap();
        let store = open_store(&dir);
        let session = store.create_session("en", "zh-CN").unwrap();
        let seg_id = store.add_segment(session, seg(1_000, "sync me", Some("同步我"))).unwrap();
        store.set_segment_embedding(seg_id, &[0.5, 0.5]).unwrap();
        store.register_voiceprint("Alice", seg_id).unwrap();
        store.set_session_tags(session, &["同步".into()]).unwrap();
        store.add_bookmark(session, 1_100, "标记").unwrap();

        let bundle = store.sync_bundle().unwrap();
        assert_eq!(bundle.sessions.len(), 1);
        assert_eq!(bundle.sessions[0].segments.len(), 1);
        assert_eq!(bundle.sessions[0].tags, vec!["同步".to_string()]);
        assert_eq!(bundle.sessions[0].bookmarks.len(), 1);
        assert_eq!(bundle.voiceprints.len(), 1);

        let again = store.sync_apply(&bundle).unwrap();
        assert_eq!((again.imported_sessions, again.skipped_sessions, again.imported_segments), (0, 1, 0), "相同 sync_id 不重复导入");

        let other_dir = tempfile::tempdir().unwrap();
        let other = open_store(&other_dir);
        let first = other.sync_apply(&bundle).unwrap();
        assert_eq!((first.imported_sessions, first.imported_segments), (1, 1));
        let imported_session = other.list_sessions().unwrap().remove(0);
        assert_eq!(imported_session.tags, vec!["同步".to_string()]);
        let imported_segments = other.session_segments(imported_session.id).unwrap();
        assert_eq!(imported_segments[0].original, "sync me");
        assert_eq!(other.list_bookmarks(imported_session.id).unwrap().len(), 1);
        assert_eq!(other.list_voiceprints().unwrap().len(), 1);
        assert_eq!(other.match_voiceprint(&[0.5, 0.5], 0.9).unwrap().as_deref(), Some("Alice"));
        let duplicate = other.sync_apply(&bundle).unwrap();
        assert_eq!((duplicate.imported_sessions, duplicate.skipped_sessions), (0, 1));
        assert_eq!(other.list_voiceprints().unwrap().len(), 1, "声纹去重");
    }

    #[test]
    fn concat_wav_files_joins_matching_pcm_and_skips_invalid() {
        let dir = tempfile::tempdir().unwrap();
        let make_wav = |path: &Path, samples: &[i16]| {
            let mut pcm = Vec::new();
            for sample in samples {
                pcm.extend_from_slice(&sample.to_le_bytes());
            }
            let fmt = {
                let mut fmt = Vec::new();
                fmt.extend_from_slice(&1u16.to_le_bytes()); // PCM
                fmt.extend_from_slice(&1u16.to_le_bytes()); // mono
                fmt.extend_from_slice(&16_000u32.to_le_bytes());
                fmt.extend_from_slice(&(16_000u32 * 2).to_le_bytes());
                fmt.extend_from_slice(&2u16.to_le_bytes());
                fmt.extend_from_slice(&16u16.to_le_bytes());
                fmt
            };
            let riff_size = 4 + 8 + fmt.len() as u32 + 8 + pcm.len() as u32;
            let mut out = Vec::new();
            out.extend_from_slice(b"RIFF");
            out.extend_from_slice(&riff_size.to_le_bytes());
            out.extend_from_slice(b"WAVE");
            out.extend_from_slice(b"fmt ");
            out.extend_from_slice(&(fmt.len() as u32).to_le_bytes());
            out.extend_from_slice(&fmt);
            out.extend_from_slice(b"data");
            out.extend_from_slice(&(pcm.len() as u32).to_le_bytes());
            out.extend_from_slice(&pcm);
            fs::write(path, out).unwrap();
        };
        let a = dir.path().join("a.wav");
        let b = dir.path().join("b.wav");
        let bad = dir.path().join("bad.wav");
        let out = dir.path().join("out.wav");
        make_wav(&a, &[1, 2, 3]);
        make_wav(&b, &[4, 5]);
        fs::write(&bad, b"not a wav").unwrap();
        assert!(concat_wav_files(&[a.clone(), bad, b.clone()], &out).unwrap());
        let (fmt, pcm) = read_wav_parts(&out).unwrap();
        assert_eq!(fmt.len(), 16);
        let samples: Vec<i16> = pcm.chunks_exact(2).map(|chunk| i16::from_le_bytes([chunk[0], chunk[1]])).collect();
        assert_eq!(samples, vec![1, 2, 3, 4, 5]);
        assert!(!concat_wav_files(&[dir.path().join("missing.wav")], &dir.path().join("none.wav")).unwrap());
    }

    #[test]
    fn batch_memory_ephemeral_replace_and_speaker_operations() {
        let dir = tempfile::tempdir().unwrap();
        let store = open_store(&dir);
        let first = store.create_session("en", "zh-CN").unwrap();
        let second = store.create_session("en", "zh-CN").unwrap();
        let ephemeral = store.create_session("en", "zh-CN").unwrap();
        let s1 = store.add_segment(first, seg(1_000, "hello world", Some("你好世界"))).unwrap();
        let s2 = store.add_segment(first, seg(2_000, "hello there", Some("你好呀"))).unwrap();
        let s3 = store.add_segment(second, seg(3_000, "other", Some("其他"))).unwrap();
        store.add_segment(ephemeral, seg(4_000, "temp", Some("临时"))).unwrap();

        // 临时会话不进入列表、搜索、标签与同步包，并在清理时删除
        store.mark_session_ephemeral(ephemeral).unwrap();
        store.set_session_tags(ephemeral, &["临时".into()]).unwrap();
        store.set_session_tags(first, &["正式".into()]).unwrap();
        assert_eq!(store.list_sessions().unwrap().len(), 2);
        assert!(store.search_sessions("temp").unwrap().is_empty());
        assert_eq!(store.list_tags().unwrap(), vec!["正式".to_string()]);
        assert_eq!(store.sync_bundle().unwrap().sessions.len(), 2);
        assert_eq!(store.purge_ephemeral_sessions().unwrap(), 1);
        assert_eq!(store.list_sessions().unwrap().len(), 2);

        // 批量标签、批量删除字幕与会话
        assert_eq!(store.set_sessions_tags(&[first, second], &["批量".into()]).unwrap(), 2);
        assert_eq!(store.list_sessions().unwrap().iter().find(|s| s.id == second).unwrap().tags, vec!["批量".to_string()]);
        assert_eq!(store.delete_segments(&[s3]).unwrap(), 1);
        assert_eq!(store.delete_sessions(&[second]).unwrap(), 1);
        assert_eq!(store.list_sessions().unwrap().len(), 1);

        // 查找替换：译文范围只改译文并标记人工编辑
        let changed = store.replace_in_session(first, "你好", "您好", "translated").unwrap();
        assert_eq!(changed, 2);
        let segments = store.session_segments(first).unwrap();
        assert_eq!(segments[0].translated.as_deref(), Some("您好世界"));
        assert_eq!(segments[0].original, "hello world");
        assert!(segments.iter().all(|segment| segment.edited));
        assert_eq!(store.replace_in_session(first, "hello", "hi", "both").unwrap(), 2);
        assert_eq!(store.session_segments(first).unwrap()[0].original, "hi world");

        // 单段说话人修改
        let updated = store.update_segment_speaker(s2, Some(" Alice ")).unwrap();
        assert_eq!(updated.speaker.as_deref(), Some("Alice"));
        let cleared = store.update_segment_speaker(s2, None).unwrap();
        assert_eq!(cleared.speaker, None);

        // 译文偏好记忆：upsert、查询、列表、删除、清空
        store.remember_translation("hello", "zh-CN", "你好").unwrap();
        store.remember_translation("hello", "zh-CN", "您好").unwrap();
        assert_eq!(store.lookup_translation_memory("hello", "zh-CN").unwrap().as_deref(), Some("您好"));
        assert_eq!(store.lookup_translation_memory("hello", "ja").unwrap(), None);
        let entries = store.list_translation_memory().unwrap();
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].translated, "您好");
        store.delete_translation_memory(entries[0].id).unwrap();
        assert!(store.list_translation_memory().unwrap().is_empty());
        store.remember_translation("a", "zh-CN", "甲").unwrap();
        store.remember_translation("b", "zh-CN", "乙").unwrap();
        assert_eq!(store.clear_translation_memory().unwrap(), 2);
        let _ = s1;
    }
}

//! SQLite 历史存储：会话与字幕段的增删查、搜索、重命名与 Markdown/SRT/VTT 导出。

use std::fs;
use std::path::Path;
use std::sync::{Mutex, MutexGuard};

use chrono::{Local, SecondsFormat, TimeZone};
use rusqlite::{params, Connection, OptionalExtension, Row};

use crate::domain::error::{AppError, AppResult};
use crate::domain::subtitle::{SessionSearchResult, SessionSummary, SubtitleSegment};

pub trait HistoryStore: Send + Sync {
    fn create_session(&self, source_lang: &str, target_lang: &str) -> AppResult<i64>;
    fn end_session(&self, session_id: i64) -> AppResult<()>;
    // 参数直接对应 segments 表字段，保持 trait 签名清晰。
    #[allow(clippy::too_many_arguments)]
    fn add_segment(
        &self,
        session_id: i64,
        ts_ms: i64,
        original: &str,
        translated: Option<&str>,
        detected_lang: Option<&str>,
        duration_ms: u32,
        latency_ms: u32,
    ) -> AppResult<i64>;
    fn list_sessions(&self) -> AppResult<Vec<SessionSummary>>;
    fn session_segments(&self, session_id: i64) -> AppResult<Vec<SubtitleSegment>>;
    fn session_segments_page(
        &self,
        session_id: i64,
        limit: u32,
        offset: u32,
    ) -> AppResult<Vec<SubtitleSegment>>;
    fn segment(&self, segment_id: i64) -> AppResult<SubtitleSegment>;
    fn previous_segments(
        &self,
        session_id: i64,
        before_segment_id: i64,
        limit: u32,
    ) -> AppResult<Vec<SubtitleSegment>>;
    fn update_segment_translation(
        &self,
        segment_id: i64,
        translated: Option<&str>,
    ) -> AppResult<()>;
    fn delete_session(&self, session_id: i64) -> AppResult<()>;
    fn clear_all(&self) -> AppResult<()>;
    fn session_markdown(&self, session_id: i64) -> AppResult<String>;
    fn session_srt(&self, session_id: i64) -> AppResult<String>;
    fn session_vtt(&self, session_id: i64) -> AppResult<String>;
    fn rename_session(&self, session_id: i64, title: Option<&str>) -> AppResult<()>;
    fn search_sessions(&self, query: &str) -> AppResult<Vec<SessionSearchResult>>;
    fn end_stale_sessions(&self) -> AppResult<()>;
}

pub struct SqliteHistoryStore {
    conn: Mutex<Connection>,
}

impl SqliteHistoryStore {
    pub fn open(path: &Path) -> AppResult<Self> {
        if let Some(parent) = path.parent().filter(|p| !p.as_os_str().is_empty()) {
            fs::create_dir_all(parent)?;
        }
        let conn = Connection::open(path)?;
        conn.execute_batch(
            "PRAGMA foreign_keys = ON;
             PRAGMA journal_mode = WAL;
             CREATE TABLE IF NOT EXISTS sessions (
                 id INTEGER PRIMARY KEY AUTOINCREMENT,
                 started_at TEXT NOT NULL,
                 ended_at TEXT,
                 source_lang TEXT NOT NULL,
                 target_lang TEXT NOT NULL,
                 title TEXT
             );
             CREATE TABLE IF NOT EXISTS segments (
                 id INTEGER PRIMARY KEY AUTOINCREMENT,
                 session_id INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
                 ts_ms INTEGER NOT NULL,
                 original TEXT NOT NULL,
                 translated TEXT,
                 detected_lang TEXT,
                 duration_ms INTEGER NOT NULL,
                 latency_ms INTEGER NOT NULL
             );
             CREATE INDEX IF NOT EXISTS idx_segments_session ON segments(session_id);
             CREATE VIRTUAL TABLE IF NOT EXISTS segments_fts USING fts5(
                 original,
                 translated,
                 tokenize = 'trigram'
             );
             CREATE TRIGGER IF NOT EXISTS segments_fts_ai AFTER INSERT ON segments BEGIN
                 INSERT INTO segments_fts(rowid, original, translated)
                 VALUES (new.id, new.original, COALESCE(new.translated, ''));
             END;
             CREATE TRIGGER IF NOT EXISTS segments_fts_ad AFTER DELETE ON segments BEGIN
                 DELETE FROM segments_fts WHERE rowid = old.id;
             END;
             CREATE TRIGGER IF NOT EXISTS segments_fts_au
             AFTER UPDATE OF original, translated ON segments BEGIN
                 DELETE FROM segments_fts WHERE rowid = old.id;
                 INSERT INTO segments_fts(rowid, original, translated)
                 VALUES (new.id, new.original, COALESCE(new.translated, ''));
             END;",
        )?;
        // 旧库迁移：FTS 表首次创建后从现有 segments 重建索引，之后由触发器保持同步。
        let user_version: i64 = conn.query_row("PRAGMA user_version", [], |row| row.get(0))?;
        if user_version < SCHEMA_VERSION {
            conn.execute_batch(
                "DELETE FROM segments_fts;
                 INSERT INTO segments_fts(rowid, original, translated)
                     SELECT id, original, COALESCE(translated, '') FROM segments;
                 PRAGMA user_version = 1;",
            )?;
        }
        Ok(Self {
            conn: Mutex::new(conn),
        })
    }

    fn lock(&self) -> AppResult<MutexGuard<'_, Connection>> {
        self.conn
            .lock()
            .map_err(|_| AppError::Storage("历史数据库连接锁已失效".into()))
    }
}

fn now_rfc3339() -> String {
    Local::now().to_rfc3339_opts(SecondsFormat::Secs, false)
}

fn format_ts(ts_ms: i64) -> String {
    Local
        .timestamp_millis_opt(ts_ms)
        .single()
        .map(|dt| dt.format("%H:%M:%S").to_string())
        .unwrap_or_else(|| "--:--:--".into())
}

impl HistoryStore for SqliteHistoryStore {
    fn create_session(&self, source_lang: &str, target_lang: &str) -> AppResult<i64> {
        let conn = self.lock()?;
        conn.execute(
            "INSERT INTO sessions (started_at, ended_at, source_lang, target_lang, title)
             VALUES (?1, NULL, ?2, ?3, NULL)",
            params![now_rfc3339(), source_lang, target_lang],
        )?;
        Ok(conn.last_insert_rowid())
    }

    fn end_session(&self, session_id: i64) -> AppResult<()> {
        let conn = self.lock()?;
        let updated = conn.execute(
            "UPDATE sessions SET ended_at = ?1 WHERE id = ?2 AND ended_at IS NULL",
            params![now_rfc3339(), session_id],
        )?;
        if updated == 0 {
            let exists: Option<i64> = conn
                .query_row(
                    "SELECT id FROM sessions WHERE id = ?1",
                    params![session_id],
                    |row| row.get(0),
                )
                .optional()?;
            if exists.is_none() {
                return Err(AppError::NotFound(format!("会话不存在：{session_id}")));
            }
        }
        Ok(())
    }

    fn add_segment(
        &self,
        session_id: i64,
        ts_ms: i64,
        original: &str,
        translated: Option<&str>,
        detected_lang: Option<&str>,
        duration_ms: u32,
        latency_ms: u32,
    ) -> AppResult<i64> {
        let conn = self.lock()?;
        conn.execute(
            "INSERT INTO segments (session_id, ts_ms, original, translated, detected_lang, duration_ms, latency_ms)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![
                session_id,
                ts_ms,
                original,
                translated,
                detected_lang,
                i64::from(duration_ms),
                i64::from(latency_ms),
            ],
        )?;
        Ok(conn.last_insert_rowid())
    }

    fn list_sessions(&self) -> AppResult<Vec<SessionSummary>> {
        let conn = self.lock()?;
        let mut stmt = conn.prepare(
            "SELECT s.id, s.started_at, s.ended_at, s.source_lang, s.target_lang, s.title,
                    COUNT(seg.id) AS segment_count,
                    (SELECT first_seg.original FROM segments first_seg
                      WHERE first_seg.session_id = s.id
                      ORDER BY first_seg.id ASC LIMIT 1) AS preview
             FROM sessions s
             LEFT JOIN segments seg ON seg.session_id = s.id
             GROUP BY s.id
             ORDER BY s.id DESC",
        )?;
        let rows = stmt.query_map([], session_summary_from_row)?;
        let mut sessions = Vec::new();
        for row in rows {
            sessions.push(row?);
        }
        Ok(sessions)
    }

    fn session_segments(&self, session_id: i64) -> AppResult<Vec<SubtitleSegment>> {
        let conn = self.lock()?;
        query_segments(&conn, session_id)
    }

    fn session_segments_page(
        &self,
        session_id: i64,
        limit: u32,
        offset: u32,
    ) -> AppResult<Vec<SubtitleSegment>> {
        let conn = self.lock()?;
        let mut stmt = conn.prepare(
            "SELECT id, session_id, ts_ms, original, translated, detected_lang, duration_ms, latency_ms
             FROM segments
             WHERE session_id = ?1
             ORDER BY id ASC
             LIMIT ?2 OFFSET ?3",
        )?;
        let rows = stmt.query_map(
            params![session_id, i64::from(limit), i64::from(offset)],
            segment_from_row,
        )?;
        let mut segments = Vec::new();
        for row in rows {
            segments.push(row?);
        }
        Ok(segments)
    }

    fn segment(&self, segment_id: i64) -> AppResult<SubtitleSegment> {
        let conn = self.lock()?;
        conn.query_row(
            "SELECT id, session_id, ts_ms, original, translated, detected_lang, duration_ms, latency_ms
             FROM segments WHERE id = ?1",
            params![segment_id],
            segment_from_row,
        )
        .optional()?
        .ok_or_else(|| AppError::NotFound(format!("字幕段不存在：{segment_id}")))
    }

    fn previous_segments(
        &self,
        session_id: i64,
        before_segment_id: i64,
        limit: u32,
    ) -> AppResult<Vec<SubtitleSegment>> {
        if limit == 0 {
            return Ok(Vec::new());
        }
        let conn = self.lock()?;
        let mut stmt = conn.prepare(
            "SELECT id, session_id, ts_ms, original, translated, detected_lang, duration_ms, latency_ms
             FROM segments
             WHERE session_id = ?1 AND id < ?2
             ORDER BY id DESC
             LIMIT ?3",
        )?;
        let mut segments = stmt
            .query_map(
                params![session_id, before_segment_id, i64::from(limit)],
                segment_from_row,
            )?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        // 查询按 id 倒序取最近 N 条，翻回时间正序作为上下文。
        segments.reverse();
        Ok(segments)
    }

    fn update_segment_translation(
        &self,
        segment_id: i64,
        translated: Option<&str>,
    ) -> AppResult<()> {
        let conn = self.lock()?;
        let updated = conn.execute(
            "UPDATE segments SET translated = ?1 WHERE id = ?2",
            params![translated, segment_id],
        )?;
        if updated == 0 {
            return Err(AppError::NotFound(format!("字幕段不存在：{segment_id}")));
        }
        Ok(())
    }

    fn delete_session(&self, session_id: i64) -> AppResult<()> {
        let conn = self.lock()?;
        conn.execute("DELETE FROM sessions WHERE id = ?1", params![session_id])?;
        Ok(())
    }

    fn clear_all(&self) -> AppResult<()> {
        let mut conn = self.lock()?;
        let tx = conn.transaction()?;
        tx.execute("DELETE FROM segments", [])?;
        tx.execute("DELETE FROM sessions", [])?;
        tx.commit()?;
        Ok(())
    }

    fn session_markdown(&self, session_id: i64) -> AppResult<String> {
        let (session, segments) = {
            let conn = self.lock()?;
            session_with_segments(&conn, session_id)?
        };

        let ended = session.ended_at.as_deref().unwrap_or("进行中");
        let mut out = String::new();
        out.push_str("# 翻译记录\n\n");
        if let Some(title) = session.title.as_deref() {
            out.push_str(&format!("- 标题：{title}\n"));
        }
        out.push_str(&format!("- 时间：{} ~ {}\n", session.started_at, ended));
        out.push_str(&format!(
            "- 语言：{} → {}\n",
            session.source_lang, session.target_lang
        ));
        out.push_str(&format!("- 段数：{}\n\n", segments.len()));
        out.push_str("## 字幕\n");
        for segment in &segments {
            out.push('\n');
            out.push_str(&format!(
                "[{}] {}\n",
                format_ts(segment.ts_ms),
                segment.original
            ));
            out.push_str(segment.translated.as_deref().unwrap_or("（未翻译）"));
            out.push('\n');
        }
        Ok(out)
    }

    fn session_srt(&self, session_id: i64) -> AppResult<String> {
        let (session, segments) = {
            let conn = self.lock()?;
            session_with_segments(&conn, session_id)?
        };
        let start_ms = session_start_ms(&session.started_at, &segments);
        let cues: Vec<String> = segments
            .iter()
            .enumerate()
            .map(|(index, segment)| {
                let (start, end) = cue_times(segment, start_ms);
                let mut cue = format!(
                    "{}\n{} --> {}\n{}",
                    index + 1,
                    format_cue_time(start, ','),
                    format_cue_time(end, ','),
                    segment.original
                );
                append_translated_line(&mut cue, segment);
                cue
            })
            .collect();
        if cues.is_empty() {
            return Ok(String::new());
        }
        Ok(format!("{}\n", cues.join("\n\n")))
    }

    fn session_vtt(&self, session_id: i64) -> AppResult<String> {
        let (session, segments) = {
            let conn = self.lock()?;
            session_with_segments(&conn, session_id)?
        };
        let start_ms = session_start_ms(&session.started_at, &segments);
        let cues: Vec<String> = segments
            .iter()
            .map(|segment| {
                let (start, end) = cue_times(segment, start_ms);
                let mut cue = format!(
                    "{} --> {}\n{}",
                    format_cue_time(start, '.'),
                    format_cue_time(end, '.'),
                    segment.original
                );
                append_translated_line(&mut cue, segment);
                cue
            })
            .collect();
        if cues.is_empty() {
            return Ok("WEBVTT\n\n".into());
        }
        Ok(format!("WEBVTT\n\n{}\n", cues.join("\n\n")))
    }

    fn rename_session(&self, session_id: i64, title: Option<&str>) -> AppResult<()> {
        let normalized = title.map(str::trim).filter(|value| !value.is_empty());
        if let Some(value) = normalized {
            if value.chars().count() > 80 {
                return Err(AppError::Validation("会话标题不能超过 80 个字符".into()));
            }
        }
        let conn = self.lock()?;
        let exists: Option<i64> = conn
            .query_row(
                "SELECT id FROM sessions WHERE id = ?1",
                params![session_id],
                |row| row.get(0),
            )
            .optional()?;
        if exists.is_none() {
            return Err(AppError::NotFound(format!("会话不存在：{session_id}")));
        }
        conn.execute(
            "UPDATE sessions SET title = ?1 WHERE id = ?2",
            params![normalized, session_id],
        )?;
        Ok(())
    }

    fn search_sessions(&self, query: &str) -> AppResult<Vec<SessionSearchResult>> {
        let trimmed = query.trim();
        if trimmed.is_empty() {
            return Ok(Vec::new());
        }
        let pattern = format!("%{}%", escape_like(trimmed));
        let conn = self.lock()?;
        // 少于 3 个字符时 trigram 无法生成 token，退回 LIKE。
        if trimmed.chars().count() < FTS_MIN_QUERY_CHARS {
            return search_sessions_like(&conn, &pattern);
        }
        let fts_query = fts_phrase(trimmed);
        let mut stmt = conn.prepare(
            "SELECT s.id, s.started_at, s.ended_at, s.source_lang, s.target_lang, s.title,
                    (SELECT COUNT(*) FROM segments WHERE session_id = s.id),
                    (SELECT first_seg.original FROM segments first_seg
                      WHERE first_seg.session_id = s.id
                      ORDER BY first_seg.id ASC LIMIT 1) AS preview
             FROM sessions s
             WHERE s.title LIKE ?1 ESCAPE '\\'
                OR s.started_at LIKE ?1 ESCAPE '\\'
                OR s.source_lang LIKE ?1 ESCAPE '\\'
                OR s.target_lang LIKE ?1 ESCAPE '\\'
                OR EXISTS (
                    SELECT 1 FROM segments_fts
                    JOIN segments seg ON seg.id = segments_fts.rowid
                    WHERE seg.session_id = s.id
                      AND segments_fts MATCH ?2
                )
             ORDER BY s.id DESC",
        )?;
        let rows = stmt.query_map(params![pattern, fts_query], session_summary_from_row)?;
        let mut results = Vec::new();
        for row in rows {
            let session = row?;
            let mut match_stmt = conn.prepare(
                "SELECT id, session_id, ts_ms, original, translated, detected_lang, duration_ms, latency_ms
                 FROM segments
                 WHERE session_id = ?1
                   AND id IN (
                       SELECT rowid FROM segments_fts WHERE segments_fts MATCH ?2
                   )
                 ORDER BY id ASC",
            )?;
            let matches = match_stmt
                .query_map(params![session.id, fts_query], segment_from_row)?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            results.push(SessionSearchResult {
                match_count: u32::try_from(matches.len()).unwrap_or(u32::MAX),
                session,
                matches,
            });
        }
        Ok(results)
    }

    fn end_stale_sessions(&self) -> AppResult<()> {
        let conn = self.lock()?;
        conn.execute(
            "UPDATE sessions SET ended_at = ?1 WHERE ended_at IS NULL",
            params![now_rfc3339()],
        )?;
        Ok(())
    }
}

/// trigram tokenizer 至少需要 3 个字符才能生成 token。
const FTS_MIN_QUERY_CHARS: usize = 3;
/// 当前数据库 schema 版本；从 0 升级到 1 时建立并回填 FTS 索引。
const SCHEMA_VERSION: i64 = 1;

/// 把用户输入转成 FTS5 引号短语，转义内部双引号，避免 MATCH 语法注入。
fn fts_phrase(query: &str) -> String {
    format!("\"{}\"", query.replace('"', "\"\""))
}

/// 短查询（<3 字符）的 LIKE 兜底搜索，保持与 trigram 之前一致的行为。
fn search_sessions_like(conn: &Connection, pattern: &str) -> AppResult<Vec<SessionSearchResult>> {
    let mut stmt = conn.prepare(
        "SELECT s.id, s.started_at, s.ended_at, s.source_lang, s.target_lang, s.title,
                (SELECT COUNT(*) FROM segments WHERE session_id = s.id),
                (SELECT first_seg.original FROM segments first_seg
                  WHERE first_seg.session_id = s.id
                  ORDER BY first_seg.id ASC LIMIT 1) AS preview
         FROM sessions s
         WHERE s.title LIKE ?1 ESCAPE '\\'
            OR s.started_at LIKE ?1 ESCAPE '\\'
            OR s.source_lang LIKE ?1 ESCAPE '\\'
            OR s.target_lang LIKE ?1 ESCAPE '\\'
            OR EXISTS (
                SELECT 1 FROM segments seg
                WHERE seg.session_id = s.id
                  AND (seg.original LIKE ?1 ESCAPE '\\'
                       OR seg.translated LIKE ?1 ESCAPE '\\')
            )
         ORDER BY s.id DESC",
    )?;
    let rows = stmt.query_map(params![pattern], session_summary_from_row)?;
    let mut results = Vec::new();
    for row in rows {
        let session = row?;
        let mut match_stmt = conn.prepare(
            "SELECT id, session_id, ts_ms, original, translated, detected_lang, duration_ms, latency_ms
             FROM segments
             WHERE session_id = ?1
               AND (original LIKE ?2 ESCAPE '\\' OR translated LIKE ?2 ESCAPE '\\')
             ORDER BY id ASC",
        )?;
        let matches = match_stmt
            .query_map(params![session.id, pattern], segment_from_row)?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        results.push(SessionSearchResult {
            match_count: u32::try_from(matches.len()).unwrap_or(u32::MAX),
            session,
            matches,
        });
    }
    Ok(results)
}

fn escape_like(query: &str) -> String {
    let mut escaped = String::with_capacity(query.len());
    for ch in query.chars() {
        if matches!(ch, '%' | '_' | '\\') {
            escaped.push('\\');
        }
        escaped.push(ch);
    }
    escaped
}

fn session_with_segments(
    conn: &Connection,
    session_id: i64,
) -> AppResult<(SessionSummary, Vec<SubtitleSegment>)> {
    let session: Option<SessionSummary> = conn
        .query_row(
            "SELECT s.id, s.started_at, s.ended_at, s.source_lang, s.target_lang, s.title,
                    (SELECT COUNT(*) FROM segments WHERE session_id = s.id),
                    (SELECT first_seg.original FROM segments first_seg
                      WHERE first_seg.session_id = s.id
                      ORDER BY first_seg.id ASC LIMIT 1)
             FROM sessions s WHERE s.id = ?1",
            params![session_id],
            session_summary_from_row,
        )
        .optional()?;
    let Some(session) = session else {
        return Err(AppError::NotFound(format!("会话不存在：{session_id}")));
    };
    let segments = query_segments(conn, session_id)?;
    Ok((session, segments))
}

fn session_start_ms(started_at: &str, segments: &[SubtitleSegment]) -> i64 {
    match chrono::DateTime::parse_from_rfc3339(started_at) {
        Ok(dt) => dt.timestamp_millis(),
        Err(_) => segments.first().map(|segment| segment.ts_ms).unwrap_or(0),
    }
}

fn cue_times(segment: &SubtitleSegment, start_ms: i64) -> (i64, i64) {
    let start = (segment.ts_ms - start_ms).max(0);
    let end = start + i64::from(segment.duration_ms.max(300));
    (start, end)
}

fn format_cue_time(ms: i64, sep: char) -> String {
    let total = ms.max(0);
    let hours = total / 3_600_000;
    let minutes = (total % 3_600_000) / 60_000;
    let seconds = (total % 60_000) / 1000;
    let millis = total % 1000;
    format!("{hours:02}:{minutes:02}:{seconds:02}{sep}{millis:03}")
}

fn append_translated_line(out: &mut String, segment: &SubtitleSegment) {
    if let Some(translated) = segment
        .translated
        .as_deref()
        .map(str::trim)
        .filter(|text| !text.is_empty())
    {
        out.push('\n');
        out.push_str(translated);
    }
}

fn query_segments(conn: &Connection, session_id: i64) -> AppResult<Vec<SubtitleSegment>> {
    let mut stmt = conn.prepare(
        "SELECT id, session_id, ts_ms, original, translated, detected_lang, duration_ms, latency_ms
         FROM segments
         WHERE session_id = ?1
         ORDER BY id ASC",
    )?;
    let rows = stmt.query_map(params![session_id], segment_from_row)?;
    let mut segments = Vec::new();
    for row in rows {
        segments.push(row?);
    }
    Ok(segments)
}

fn segment_from_row(row: &Row<'_>) -> rusqlite::Result<SubtitleSegment> {
    Ok(SubtitleSegment {
        id: row.get(0)?,
        session_id: row.get(1)?,
        ts_ms: row.get(2)?,
        original: row.get(3)?,
        translated: row.get(4)?,
        detected_lang: row.get(5)?,
        duration_ms: row.get(6)?,
        latency_ms: row.get(7)?,
    })
}

fn session_summary_from_row(row: &Row<'_>) -> rusqlite::Result<SessionSummary> {
    let count: i64 = row.get(6)?;
    Ok(SessionSummary {
        id: row.get(0)?,
        started_at: row.get(1)?,
        ended_at: row.get(2)?,
        source_lang: row.get(3)?,
        target_lang: row.get(4)?,
        title: row.get(5)?,
        segment_count: u32::try_from(count).unwrap_or(u32::MAX),
        preview: row.get(7)?,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::error::AppError;
    use crate::domain::subtitle::SubtitleSegment;

    fn open_store(dir: &tempfile::TempDir) -> SqliteHistoryStore {
        SqliteHistoryStore::open(&dir.path().join("shio.db")).unwrap()
    }

    #[test]
    fn create_end_list_session() {
        let dir = tempfile::tempdir().unwrap();
        let store = open_store(&dir);
        let id = store.create_session("auto", "zh-CN").unwrap();
        store.end_session(id).unwrap();
        let sessions = store.list_sessions().unwrap();
        assert_eq!(sessions.len(), 1);
        let summary = &sessions[0];
        assert_eq!(summary.id, id);
        assert!(summary.ended_at.is_some());
        assert_eq!(summary.source_lang, "auto");
        assert_eq!(summary.target_lang, "zh-CN");
        assert_eq!(summary.segment_count, 0);
        assert_eq!(summary.preview, None);
    }

    #[test]
    fn add_segment_and_fetch_preserves_fields() {
        let dir = tempfile::tempdir().unwrap();
        let store = open_store(&dir);
        let id = store.create_session("auto", "zh-CN").unwrap();
        let sid = store
            .add_segment(
                id,
                1_700_000_000_000,
                "hello",
                Some("你好"),
                Some("en"),
                1200,
                340,
            )
            .unwrap();
        let sid2 = store
            .add_segment(id, 1_700_000_001_200, "only original", None, None, 800, 120)
            .unwrap();
        assert_ne!(sid, sid2);

        let segments = store.session_segments(id).unwrap();
        assert_eq!(
            segments,
            vec![
                SubtitleSegment {
                    id: sid,
                    session_id: id,
                    ts_ms: 1_700_000_000_000,
                    original: "hello".into(),
                    translated: Some("你好".into()),
                    detected_lang: Some("en".into()),
                    duration_ms: 1200,
                    latency_ms: 340,
                },
                SubtitleSegment {
                    id: sid2,
                    session_id: id,
                    ts_ms: 1_700_000_001_200,
                    original: "only original".into(),
                    translated: None,
                    detected_lang: None,
                    duration_ms: 800,
                    latency_ms: 120,
                },
            ]
        );

        let sessions = store.list_sessions().unwrap();
        assert_eq!(sessions[0].segment_count, 2);
        assert_eq!(sessions[0].preview, Some("hello".into()));
    }

    #[test]
    fn delete_session_cascades_segments() {
        let dir = tempfile::tempdir().unwrap();
        let store = open_store(&dir);
        let id = store.create_session("auto", "zh-CN").unwrap();
        store
            .add_segment(
                id,
                1_700_000_000_000,
                "hello",
                Some("你好"),
                Some("en"),
                1200,
                340,
            )
            .unwrap();
        store.delete_session(id).unwrap();
        assert!(store.list_sessions().unwrap().is_empty());
        assert!(store.session_segments(id).unwrap().is_empty());
    }

    #[test]
    fn clear_all_empties() {
        let dir = tempfile::tempdir().unwrap();
        let store = open_store(&dir);
        for _ in 0..2 {
            let id = store.create_session("auto", "zh-CN").unwrap();
            store
                .add_segment(
                    id,
                    1_700_000_000_000,
                    "hello",
                    Some("你好"),
                    Some("en"),
                    1200,
                    340,
                )
                .unwrap();
        }
        store.clear_all().unwrap();
        assert!(store.list_sessions().unwrap().is_empty());
    }

    #[test]
    fn session_markdown_contains_header_and_lines() {
        let dir = tempfile::tempdir().unwrap();
        let store = open_store(&dir);
        let id = store.create_session("auto", "zh-CN").unwrap();
        store
            .add_segment(
                id,
                1_700_000_000_000,
                "hello",
                Some("你好"),
                Some("en"),
                1200,
                340,
            )
            .unwrap();
        store
            .add_segment(id, 1_700_000_002_000, "only original", None, None, 800, 120)
            .unwrap();
        let markdown = store.session_markdown(id).unwrap();
        assert!(markdown.contains("# 翻译记录"));
        assert!(markdown.contains("hello"));
        assert!(markdown.contains("你好"));
        assert!(markdown.contains("only original"));
        assert!(markdown.contains("（未翻译）"));
        assert!(!markdown.contains("None"));
        assert!(!markdown.contains("null"));
        assert!(markdown.contains("进行中"));
    }

    #[test]
    fn session_markdown_missing_session_is_not_found() {
        let dir = tempfile::tempdir().unwrap();
        let store = open_store(&dir);
        let err = store.session_markdown(42).unwrap_err();
        assert!(matches!(err, AppError::NotFound(_)));
    }

    #[test]
    fn session_summary_starts_without_title() {
        let dir = tempfile::tempdir().unwrap();
        let store = open_store(&dir);
        store.create_session("auto", "zh-CN").unwrap();
        assert_eq!(store.list_sessions().unwrap()[0].title, None);
    }

    #[test]
    fn session_markdown_includes_title_when_present() {
        let dir = tempfile::tempdir().unwrap();
        let store = open_store(&dir);
        let id = store.create_session("auto", "zh-CN").unwrap();
        store.rename_session(id, Some("产品会议")).unwrap();
        let markdown = store.session_markdown(id).unwrap();
        assert!(markdown.contains("- 标题：产品会议"));
    }

    #[test]
    fn rename_session_trims_clears_and_validates() {
        let dir = tempfile::tempdir().unwrap();
        let store = open_store(&dir);
        let id = store.create_session("auto", "zh-CN").unwrap();

        store.rename_session(id, Some("  产品会议  ")).unwrap();
        assert_eq!(
            store.list_sessions().unwrap()[0].title.as_deref(),
            Some("产品会议")
        );

        store.rename_session(id, Some("   ")).unwrap();
        assert_eq!(store.list_sessions().unwrap()[0].title, None);

        store.rename_session(id, Some("重命名")).unwrap();
        store.rename_session(id, None).unwrap();
        assert_eq!(store.list_sessions().unwrap()[0].title, None);

        let exactly_80 = "标".repeat(80);
        store.rename_session(id, Some(&exactly_80)).unwrap();
        let too_long = "标".repeat(81);
        let err = store.rename_session(id, Some(&too_long)).unwrap_err();
        assert!(matches!(err, AppError::Validation(_)));
        assert_eq!(
            store.list_sessions().unwrap()[0].title.as_deref(),
            Some(exactly_80.as_str())
        );

        let err = store.rename_session(9999, Some("x")).unwrap_err();
        assert!(matches!(err, AppError::NotFound(_)));
    }

    fn session_start_millis(store: &SqliteHistoryStore, session_id: i64) -> i64 {
        let sessions = store.list_sessions().unwrap();
        let session = sessions
            .iter()
            .find(|session| session.id == session_id)
            .unwrap();
        chrono::DateTime::parse_from_rfc3339(&session.started_at)
            .unwrap()
            .timestamp_millis()
    }

    #[test]
    fn session_srt_and_vtt_exact_output() {
        let dir = tempfile::tempdir().unwrap();
        let store = open_store(&dir);
        let id = store.create_session("auto", "zh-CN").unwrap();
        let start = session_start_millis(&store, id);
        store
            .add_segment(id, start, "hello", Some("你好"), Some("en"), 1200, 10)
            .unwrap();
        store
            .add_segment(id, start + 1500, "only", None, None, 100, 10)
            .unwrap();
        store
            .add_segment(id, start - 500, "early", Some("   "), None, 500, 10)
            .unwrap();

        let expected_srt = "1\n00:00:00,000 --> 00:00:01,200\nhello\n你好\n\n\
2\n00:00:01,500 --> 00:00:01,800\nonly\n\n\
3\n00:00:00,000 --> 00:00:00,500\nearly\n";
        assert_eq!(store.session_srt(id).unwrap(), expected_srt);

        let expected_vtt = "WEBVTT\n\n\
00:00:00.000 --> 00:00:01.200\nhello\n你好\n\n\
00:00:01.500 --> 00:00:01.800\nonly\n\n\
00:00:00.000 --> 00:00:00.500\nearly\n";
        assert_eq!(store.session_vtt(id).unwrap(), expected_vtt);
    }

    #[test]
    fn session_srt_and_vtt_empty_and_fallback_start() {
        let dir = tempfile::tempdir().unwrap();
        let store = open_store(&dir);
        let id = store.create_session("auto", "zh-CN").unwrap();
        assert_eq!(store.session_srt(id).unwrap(), "");
        assert_eq!(store.session_vtt(id).unwrap(), "WEBVTT\n\n");

        {
            let conn = store.lock().unwrap();
            conn.execute(
                "UPDATE sessions SET started_at = 'not-a-date' WHERE id = ?1",
                params![id],
            )
            .unwrap();
        }
        store
            .add_segment(id, 5_000, "first", None, None, 1000, 10)
            .unwrap();
        store
            .add_segment(id, 6_000, "second", None, None, 1000, 10)
            .unwrap();
        let srt = store.session_srt(id).unwrap();
        assert!(srt.starts_with(
            "1\n00:00:00,000 --> 00:00:01,000\nfirst\n\n2\n00:00:01,000 --> 00:00:02,000\nsecond\n"
        ));
    }

    #[test]
    fn session_srt_and_vtt_missing_session_not_found() {
        let dir = tempfile::tempdir().unwrap();
        let store = open_store(&dir);
        assert!(matches!(
            store.session_srt(7).unwrap_err(),
            AppError::NotFound(_)
        ));
        assert!(matches!(
            store.session_vtt(7).unwrap_err(),
            AppError::NotFound(_)
        ));
    }

    #[test]
    fn search_sessions_matches_fields_and_orders_results() {
        let dir = tempfile::tempdir().unwrap();
        let store = open_store(&dir);
        let first = store.create_session("en", "zh-CN").unwrap();
        store.rename_session(first, Some("Meeting Notes")).unwrap();
        store
            .add_segment(
                first,
                1_000,
                "hello world",
                Some("你好世界"),
                Some("en"),
                900,
                10,
            )
            .unwrap();
        store
            .add_segment(first, 2_000, "another line", None, Some("en"), 900, 10)
            .unwrap();
        let second = store.create_session("ja", "en-US").unwrap();
        store
            .add_segment(
                second,
                1_000,
                "hello there",
                Some("你好"),
                Some("ja"),
                900,
                10,
            )
            .unwrap();

        assert!(store.search_sessions("   ").unwrap().is_empty());

        let results = store.search_sessions("HELLO").unwrap();
        assert_eq!(results.len(), 2);
        assert_eq!(results[0].session.id, second);
        assert_eq!(results[1].session.id, first);
        assert_eq!(results[0].match_count, 1);
        assert_eq!(results[0].matches.len(), 1);
        assert_eq!(results[0].matches[0].original, "hello there");
        assert_eq!(results[1].matches[0].original, "hello world");
        assert_eq!(
            results[1].matches[0].translated.as_deref(),
            Some("你好世界")
        );

        let by_original = store.search_sessions("another").unwrap();
        assert_eq!(by_original.len(), 1);
        assert_eq!(by_original[0].session.id, first);
        assert_eq!(by_original[0].matches.len(), 1);
        assert_eq!(by_original[0].matches[0].original, "another line");

        let by_translated = store.search_sessions("你好").unwrap();
        assert_eq!(by_translated.len(), 2);
        assert_eq!(by_translated[0].match_count, 1);

        let by_title = store.search_sessions("meeting").unwrap();
        assert_eq!(by_title.len(), 1);
        assert_eq!(by_title[0].session.id, first);
        assert!(by_title[0].matches.is_empty());
        assert_eq!(by_title[0].match_count, 0);

        store
            .add_segment(
                second,
                2_000,
                "say hello again",
                Some("再说你好"),
                Some("ja"),
                900,
                10,
            )
            .unwrap();
        let repeated = store.search_sessions("hello").unwrap();
        assert_eq!(repeated[0].session.id, second);
        assert_eq!(repeated[0].match_count, 2);
        assert!(repeated[0].matches[0].id < repeated[0].matches[1].id);

        let by_source_lang = store.search_sessions("ja").unwrap();
        assert_eq!(by_source_lang.len(), 1);
        assert_eq!(by_source_lang[0].session.id, second);
        assert!(by_source_lang[0].matches.is_empty());

        let by_target_lang = store.search_sessions("zh-CN").unwrap();
        assert_eq!(by_target_lang.len(), 1);
        assert_eq!(by_target_lang[0].session.id, first);

        let by_date = store.search_sessions("20").unwrap();
        assert_eq!(by_date.len(), 2);
    }

    #[test]
    fn search_sessions_escapes_like_wildcards() {
        let dir = tempfile::tempdir().unwrap();
        let store = open_store(&dir);
        let percent = store.create_session("auto", "zh-CN").unwrap();
        store
            .add_segment(percent, 1_000, "100% done", None, None, 500, 10)
            .unwrap();
        let underscore = store.create_session("auto", "zh-CN").unwrap();
        store
            .add_segment(underscore, 1_000, "a_b", None, None, 500, 10)
            .unwrap();
        let plain = store.create_session("auto", "zh-CN").unwrap();
        store
            .add_segment(plain, 1_000, "plain text", None, None, 500, 10)
            .unwrap();

        let percent_results = store.search_sessions("%").unwrap();
        assert_eq!(percent_results.len(), 1);
        assert_eq!(percent_results[0].session.id, percent);

        let underscore_results = store.search_sessions("_").unwrap();
        assert_eq!(underscore_results.len(), 1);
        assert_eq!(underscore_results[0].session.id, underscore);
    }

    #[test]
    fn end_stale_sessions_only_closes_open_sessions() {
        let dir = tempfile::tempdir().unwrap();
        let store = open_store(&dir);
        let ended = store.create_session("auto", "zh-CN").unwrap();
        store.end_session(ended).unwrap();
        let ended_before = store
            .list_sessions()
            .unwrap()
            .into_iter()
            .find(|s| s.id == ended)
            .unwrap()
            .ended_at;
        let open = store.create_session("auto", "zh-CN").unwrap();

        store.end_stale_sessions().unwrap();

        let sessions = store.list_sessions().unwrap();
        let now_ended = sessions.iter().find(|s| s.id == ended).unwrap();
        assert_eq!(now_ended.ended_at, ended_before);
        let now_closed = sessions.iter().find(|s| s.id == open).unwrap();
        assert!(now_closed.ended_at.is_some());
    }

    #[test]
    fn fts5_trigram_tokenizer_is_available() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE VIRTUAL TABLE t USING fts5(x, tokenize = 'trigram');
             INSERT INTO t(rowid, x) VALUES (1, 'Hello world');",
        )
        .unwrap();
        let hits: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM t WHERE t MATCH '\"hello\"'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(hits, 1);
    }

    #[test]
    fn session_segments_page_slices_without_changing_all_rows() {
        let dir = tempfile::tempdir().unwrap();
        let store = open_store(&dir);
        let id = store.create_session("auto", "zh-CN").unwrap();
        for i in 0..5 {
            store
                .add_segment(id, 1_000 + i, &format!("line {i}"), None, None, 500, 10)
                .unwrap();
        }
        let all = store.session_segments(id).unwrap();
        assert_eq!(all.len(), 5);
        let page = store.session_segments_page(id, 2, 1).unwrap();
        assert_eq!(
            page.iter().map(|s| s.original.as_str()).collect::<Vec<_>>(),
            vec!["line 1", "line 2"]
        );
        let tail = store.session_segments_page(id, 2, 4).unwrap();
        assert_eq!(tail.len(), 1);
        assert_eq!(tail[0].original, "line 4");
        assert!(store.session_segments_page(id, 2, 99).unwrap().is_empty());
        assert!(store.session_segments_page(999, 10, 0).unwrap().is_empty());
    }

    #[test]
    fn segment_lookup_previous_and_translation_update() {
        let dir = tempfile::tempdir().unwrap();
        let store = open_store(&dir);
        let session = store.create_session("auto", "zh-CN").unwrap();
        let other = store.create_session("auto", "zh-CN").unwrap();
        let mut ids = Vec::new();
        for (i, (original, translated)) in
            [("one", Some("一")), ("two", Some("二")), ("three", None)]
                .into_iter()
                .enumerate()
        {
            ids.push(
                store
                    .add_segment(
                        session,
                        1_000 + i as i64,
                        original,
                        translated,
                        None,
                        500,
                        10,
                    )
                    .unwrap(),
            );
        }
        let other_id = store
            .add_segment(other, 1_000, "other session", Some("其它"), None, 500, 10)
            .unwrap();

        let third = store.segment(ids[2]).unwrap();
        assert_eq!(third.original, "three");
        assert_eq!(third.translated, None);
        let err = store.segment(9999).unwrap_err();
        assert!(matches!(err, AppError::NotFound(_)));

        let previous = store.previous_segments(session, ids[2], 2).unwrap();
        assert_eq!(
            previous.iter().map(|s| s.id).collect::<Vec<_>>(),
            vec![ids[0], ids[1]]
        );
        let previous_one = store.previous_segments(session, ids[1], 5).unwrap();
        assert_eq!(previous_one.len(), 1);
        assert_eq!(previous_one[0].id, ids[0]);
        assert!(store
            .previous_segments(session, ids[0], 2)
            .unwrap()
            .is_empty());
        assert!(store
            .previous_segments(session, ids[2], 0)
            .unwrap()
            .is_empty());
        assert_ne!(other_id, ids[2]);

        store
            .update_segment_translation(ids[2], Some("三"))
            .unwrap();
        assert_eq!(
            store.segment(ids[2]).unwrap().translated.as_deref(),
            Some("三")
        );
        let err = store
            .update_segment_translation(9999, Some("x"))
            .unwrap_err();
        assert!(matches!(err, AppError::NotFound(_)));
    }

    #[test]
    fn search_fts_matches_long_queries_and_triggers_keep_index_synced() {
        let dir = tempfile::tempdir().unwrap();
        let store = open_store(&dir);
        let session = store.create_session("en", "zh-CN").unwrap();
        let first = store
            .add_segment(
                session,
                1_000,
                "old phrase here",
                Some("旧短语"),
                Some("en"),
                500,
                10,
            )
            .unwrap();
        let second = store
            .add_segment(session, 2_000, "100% done", None, Some("en"), 500, 10)
            .unwrap();

        // trigram 短语匹配：不区分大小写，中文 ≥3 字符同样由 FTS 命中。
        let by_old = store.search_sessions("OLD PHRASE").unwrap();
        assert_eq!(by_old.len(), 1);
        assert_eq!(by_old[0].match_count, 1);
        assert_eq!(by_old[0].matches[0].id, first);
        assert_eq!(store.search_sessions("旧短语").unwrap().len(), 1);
        // 中文 2 字符走 LIKE 兜底。
        assert_eq!(store.search_sessions("短语").unwrap().len(), 1);
        // 含 % 的长查询按字面匹配，而不是通配符。
        let percent = store.search_sessions("100%").unwrap();
        assert_eq!(percent.len(), 1);
        assert_eq!(percent[0].matches[0].id, second);
        assert!(store.search_sessions("no-such-text").unwrap().is_empty());

        // 更新译文后触发器同步 FTS：旧译文不再命中，新译文可命中。
        store
            .update_segment_translation(first, Some("全新译文"))
            .unwrap();
        assert!(store.search_sessions("旧短语").unwrap().is_empty());
        let by_new = store.search_sessions("全新译文").unwrap();
        assert_eq!(by_new.len(), 1);
        assert_eq!(by_new[0].matches[0].id, first);

        // 删除会话后级联删除同步清理 FTS 索引。
        store.delete_session(session).unwrap();
        let fts_count: i64 = store
            .lock()
            .unwrap()
            .query_row("SELECT COUNT(*) FROM segments_fts", [], |row| row.get(0))
            .unwrap();
        assert_eq!(fts_count, 0);
        assert!(store.search_sessions("全新译文").unwrap().is_empty());
    }

    #[test]
    fn search_rebuilds_fts_index_when_migrating_legacy_database() {
        let dir = tempfile::tempdir().unwrap();
        let db_path = dir.path().join("shio.db");
        {
            let conn = Connection::open(&db_path).unwrap();
            conn.execute_batch(
                "CREATE TABLE sessions (
                     id INTEGER PRIMARY KEY AUTOINCREMENT,
                     started_at TEXT NOT NULL,
                     ended_at TEXT,
                     source_lang TEXT NOT NULL,
                     target_lang TEXT NOT NULL,
                     title TEXT
                 );
                 CREATE TABLE segments (
                     id INTEGER PRIMARY KEY AUTOINCREMENT,
                     session_id INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
                     ts_ms INTEGER NOT NULL,
                     original TEXT NOT NULL,
                     translated TEXT,
                     detected_lang TEXT,
                     duration_ms INTEGER NOT NULL,
                     latency_ms INTEGER NOT NULL
                 );
                 INSERT INTO sessions (id, started_at, source_lang, target_lang)
                     VALUES (1, '2026-01-01T00:00:00+00:00', 'auto', 'zh-CN');
                 INSERT INTO segments (id, session_id, ts_ms, original, translated, duration_ms, latency_ms)
                     VALUES (7, 1, 1000, 'legacy transcript line', '遗留记录', 500, 10);",
            )
            .unwrap();
        }

        let store = open_store(&dir);
        let version: i64 = store
            .lock()
            .unwrap()
            .query_row("PRAGMA user_version", [], |row| row.get(0))
            .unwrap();
        assert_eq!(version, 1);

        let results = store.search_sessions("transcript").unwrap();
        assert_eq!(results.len(), 1);
        assert_eq!(results[0].match_count, 1);
        assert_eq!(results[0].matches[0].id, 7);

        // 再次打开同一数据库不会重复索引。
        drop(store);
        let reopened = open_store(&dir);
        let results = reopened.search_sessions("transcript").unwrap();
        assert_eq!(results[0].matches.len(), 1);
        assert_eq!(results[0].match_count, 1);
    }
}

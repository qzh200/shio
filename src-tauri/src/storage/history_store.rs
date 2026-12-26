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
             CREATE INDEX IF NOT EXISTS idx_segments_session ON segments(session_id);",
        )?;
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

    fn end_stale_sessions(&self) -> AppResult<()> {
        let conn = self.lock()?;
        conn.execute(
            "UPDATE sessions SET ended_at = ?1 WHERE ended_at IS NULL",
            params![now_rfc3339()],
        )?;
        Ok(())
    }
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
}

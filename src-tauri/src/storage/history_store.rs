//! SQLite 历史存储：会话与字幕段的增删查、Markdown 导出。

use std::fs;
use std::path::Path;
use std::sync::{Mutex, MutexGuard};

use chrono::{Local, SecondsFormat, TimeZone};
use rusqlite::{params, Connection, OptionalExtension, Row};

use crate::domain::error::{AppError, AppResult};
use crate::domain::subtitle::{SessionSummary, SubtitleSegment};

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
            "SELECT s.id, s.started_at, s.ended_at, s.source_lang, s.target_lang,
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
            let session: Option<SessionSummary> = conn
                .query_row(
                    "SELECT s.id, s.started_at, s.ended_at, s.source_lang, s.target_lang,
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
            (session, query_segments(&conn, session_id)?)
        };

        let ended = session.ended_at.as_deref().unwrap_or("进行中");
        let mut out = String::new();
        out.push_str("# 翻译记录\n\n");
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
}

fn query_segments(conn: &Connection, session_id: i64) -> AppResult<Vec<SubtitleSegment>> {
    let mut stmt = conn.prepare(
        "SELECT id, session_id, ts_ms, original, translated, detected_lang, duration_ms, latency_ms
         FROM segments
         WHERE session_id = ?1
         ORDER BY id ASC",
    )?;
    let rows = stmt.query_map(params![session_id], |row| {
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
    })?;
    let mut segments = Vec::new();
    for row in rows {
        segments.push(row?);
    }
    Ok(segments)
}

fn session_summary_from_row(row: &Row<'_>) -> rusqlite::Result<SessionSummary> {
    let count: i64 = row.get(5)?;
    Ok(SessionSummary {
        id: row.get(0)?,
        started_at: row.get(1)?,
        ended_at: row.get(2)?,
        source_lang: row.get(3)?,
        target_lang: row.get(4)?,
        segment_count: u32::try_from(count).unwrap_or(u32::MAX),
        preview: row.get(6)?,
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
}

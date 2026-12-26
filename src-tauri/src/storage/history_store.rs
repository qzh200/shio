//! SQLite 历史存储：会话与字幕段的增删查、搜索、重命名与 Markdown/SRT/VTT 导出。
use crate::domain::error::{AppError, AppResult};
use crate::domain::subtitle::{SessionSearchResult, SessionSummary, SubtitleSegment};
use chrono::{Local, SecondsFormat, TimeZone};
use rusqlite::{params, Connection, OptionalExtension, Row};
use std::fs;
use std::path::Path;
use std::sync::{Mutex, MutexGuard};
pub trait HistoryStore: Send + Sync {
    fn create_session(&self, source_lang: &str, target_lang: &str) -> AppResult<i64>;
    fn end_session(&self, session_id: i64) -> AppResult<()>;
    #[allow(clippy::too_many_arguments)]
    fn add_segment(&self, session_id: i64, ts_ms: i64, original: &str, translated: Option<&str>, detected_lang: Option<&str>, duration_ms: u32, latency_ms: u32) -> AppResult<i64>;
    fn list_sessions(&self) -> AppResult<Vec<SessionSummary>>;
    fn session_segments(&self, session_id: i64) -> AppResult<Vec<SubtitleSegment>>;
    fn session_segments_page(&self, session_id: i64, limit: u32, offset: u32) -> AppResult<Vec<SubtitleSegment>>;
    fn segment(&self, segment_id: i64) -> AppResult<SubtitleSegment>;
    fn previous_segments(&self, session_id: i64, before_segment_id: i64, limit: u32) -> AppResult<Vec<SubtitleSegment>>;
    fn update_segment_translation(&self, segment_id: i64, translated: Option<&str>) -> AppResult<()>;
    fn delete_session(&self, session_id: i64) -> AppResult<()>;
    fn set_session_favorite(&self, session_id: i64, favorite: bool) -> AppResult<()>;
    fn delete_segment(&self, segment_id: i64) -> AppResult<()>;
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
             CREATE TABLE IF NOT EXISTS sessions (id INTEGER PRIMARY KEY AUTOINCREMENT, started_at TEXT NOT NULL, ended_at TEXT, source_lang TEXT NOT NULL, target_lang TEXT NOT NULL, title TEXT, favorite INTEGER NOT NULL DEFAULT 0);
             CREATE TABLE IF NOT EXISTS segments (id INTEGER PRIMARY KEY AUTOINCREMENT, session_id INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE, ts_ms INTEGER NOT NULL, original TEXT NOT NULL, translated TEXT, detected_lang TEXT, duration_ms INTEGER NOT NULL, latency_ms INTEGER NOT NULL);
             CREATE INDEX IF NOT EXISTS idx_segments_session ON segments(session_id);
             CREATE VIRTUAL TABLE IF NOT EXISTS segments_fts USING fts5(original, translated, tokenize = 'trigram');
             CREATE TRIGGER IF NOT EXISTS segments_fts_ai AFTER INSERT ON segments BEGIN INSERT INTO segments_fts(rowid, original, translated) VALUES (new.id, new.original, COALESCE(new.translated, '')); END;
             CREATE TRIGGER IF NOT EXISTS segments_fts_ad AFTER DELETE ON segments BEGIN DELETE FROM segments_fts WHERE rowid = old.id; END;
             CREATE TRIGGER IF NOT EXISTS segments_fts_au AFTER UPDATE OF original, translated ON segments BEGIN DELETE FROM segments_fts WHERE rowid = old.id; INSERT INTO segments_fts(rowid, original, translated) VALUES (new.id, new.original, COALESCE(new.translated, '')); END;",
        )?;
        if !table_has_column(&conn, "sessions", "favorite")? {
            conn.execute_batch("ALTER TABLE sessions ADD COLUMN favorite INTEGER NOT NULL DEFAULT 0;")?;
        }
        let user_version: i64 = conn.query_row("PRAGMA user_version", [], |row| row.get(0))?;
        if user_version < SCHEMA_VERSION {
            conn.execute_batch(
                "DELETE FROM segments_fts; INSERT INTO segments_fts(rowid, original, translated) SELECT id, original, COALESCE(translated, '') FROM segments; PRAGMA user_version = 1;",
            )?;
        }
        Ok(Self { conn: Mutex::new(conn) })
    }
    fn lock(&self) -> AppResult<MutexGuard<'_, Connection>> {
        self.conn.lock().map_err(|_| AppError::Storage("历史数据库连接锁已失效".into()))
    }
    fn load_session(&self, session_id: i64) -> AppResult<(SessionSummary, Vec<SubtitleSegment>)> {
        let conn = self.lock()?;
        session_with_segments(&conn, session_id)
    }
    fn export_cues(&self, session_id: i64, prefix: &str, numbered: bool, sep: char) -> AppResult<String> {
        let (session, segments) = self.load_session(session_id)?;
        let cues = format_cues(&session, &segments, numbered, sep);
        Ok(if cues.is_empty() { prefix.into() } else { format!("{prefix}{}\n", cues.join("\n\n")) })
    }
}
const FTS_MIN_QUERY_CHARS: usize = 3;
const SCHEMA_VERSION: i64 = 1;
const AUTO_TITLE_MAX_CHARS: usize = 32;
const SEGMENT_COLUMNS: &str = "id, session_id, ts_ms, original, translated, detected_lang, duration_ms, latency_ms";
const SESSION_COLUMNS: &str = "s.id, s.started_at, s.ended_at, s.source_lang, s.target_lang, s.title, s.favorite, (SELECT COUNT(*) FROM segments WHERE session_id = s.id), (SELECT first_seg.original FROM segments first_seg WHERE first_seg.session_id = s.id ORDER BY first_seg.id ASC LIMIT 1) AS preview";
const TITLE_MATCH: &str = "s.title LIKE ?1 ESCAPE '\\' OR s.started_at LIKE ?1 ESCAPE '\\' OR s.source_lang LIKE ?1 ESCAPE '\\' OR s.target_lang LIKE ?1 ESCAPE '\\'";
fn not_found(kind: &str, id: i64) -> AppError {
    AppError::NotFound(format!("{kind}不存在：{id}"))
}
fn now_rfc3339() -> String {
    Local::now().to_rfc3339_opts(SecondsFormat::Secs, false)
}
fn execute_existing<P: rusqlite::Params>(conn: &Connection, sql: &str, params: P, kind: &str, id: i64) -> AppResult<()> {
    if conn.execute(sql, params)? == 0 {
        Err(not_found(kind, id))
    } else {
        Ok(())
    }
}
impl HistoryStore for SqliteHistoryStore {
    fn create_session(&self, source_lang: &str, target_lang: &str) -> AppResult<i64> {
        let conn = self.lock()?;
        conn.execute("INSERT INTO sessions (started_at, source_lang, target_lang) VALUES (?1, ?2, ?3)", params![now_rfc3339(), source_lang, target_lang])?;
        Ok(conn.last_insert_rowid())
    }
    fn end_session(&self, session_id: i64) -> AppResult<()> {
        let conn = self.lock()?;
        let updated = conn.execute("UPDATE sessions SET ended_at = ?1 WHERE id = ?2 AND ended_at IS NULL", params![now_rfc3339(), session_id])?;
        if updated == 0 && !conn.query_row("SELECT EXISTS(SELECT 1 FROM sessions WHERE id = ?1)", params![session_id], |row| row.get::<_, bool>(0))? {
            return Err(not_found("会话", session_id));
        }
        Ok(())
    }
    fn add_segment(&self, session_id: i64, ts_ms: i64, original: &str, translated: Option<&str>, detected_lang: Option<&str>, duration_ms: u32, latency_ms: u32) -> AppResult<i64> {
        let mut conn = self.lock()?;
        let tx = conn.transaction()?;
        let first_untitled: Option<bool> =
            tx.query_row("SELECT s.title IS NULL AND NOT EXISTS (SELECT 1 FROM segments WHERE session_id = s.id) FROM sessions s WHERE s.id = ?1", params![session_id], |row| row.get(0)).optional()?;
        if first_untitled == Some(true) {
            if let Some(title) = auto_title(original, translated) {
                tx.execute("UPDATE sessions SET title = ?1 WHERE id = ?2 AND title IS NULL", params![title, session_id])?;
            }
        }
        tx.execute(
            "INSERT INTO segments (session_id, ts_ms, original, translated, detected_lang, duration_ms, latency_ms) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![session_id, ts_ms, original, translated, detected_lang, i64::from(duration_ms), i64::from(latency_ms)],
        )?;
        let segment_id = tx.last_insert_rowid();
        tx.commit()?;
        Ok(segment_id)
    }
    fn list_sessions(&self) -> AppResult<Vec<SessionSummary>> {
        let conn = self.lock()?;
        let mut stmt = conn.prepare(&format!("SELECT {SESSION_COLUMNS} FROM sessions s ORDER BY s.id DESC"))?;
        let sessions = stmt.query_map([], session_summary_from_row)?.collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(sessions)
    }
    fn session_segments(&self, session_id: i64) -> AppResult<Vec<SubtitleSegment>> {
        let conn = self.lock()?;
        query_segments(&conn, session_id)
    }
    fn session_segments_page(&self, session_id: i64, limit: u32, offset: u32) -> AppResult<Vec<SubtitleSegment>> {
        let conn = self.lock()?;
        let mut stmt = conn.prepare(&format!("SELECT {SEGMENT_COLUMNS} FROM segments WHERE session_id = ?1 ORDER BY id ASC LIMIT ?2 OFFSET ?3"))?;
        let segments = stmt.query_map(params![session_id, i64::from(limit), i64::from(offset)], segment_from_row)?.collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(segments)
    }
    fn segment(&self, segment_id: i64) -> AppResult<SubtitleSegment> {
        let conn = self.lock()?;
        conn.query_row(&format!("SELECT {SEGMENT_COLUMNS} FROM segments WHERE id = ?1"), params![segment_id], segment_from_row).optional()?.ok_or_else(|| not_found("字幕段", segment_id))
    }
    fn previous_segments(&self, session_id: i64, before_segment_id: i64, limit: u32) -> AppResult<Vec<SubtitleSegment>> {
        if limit == 0 {
            return Ok(Vec::new());
        }
        let conn = self.lock()?;
        let mut stmt = conn.prepare(&format!("SELECT {SEGMENT_COLUMNS} FROM segments WHERE session_id = ?1 AND id < ?2 ORDER BY id DESC LIMIT ?3"))?;
        let mut segments = stmt.query_map(params![session_id, before_segment_id, i64::from(limit)], segment_from_row)?.collect::<rusqlite::Result<Vec<_>>>()?;
        segments.reverse();
        Ok(segments)
    }
    fn update_segment_translation(&self, segment_id: i64, translated: Option<&str>) -> AppResult<()> {
        let conn = self.lock()?;
        execute_existing(&conn, "UPDATE segments SET translated = ?1 WHERE id = ?2", params![translated, segment_id], "字幕段", segment_id)
    }
    fn delete_session(&self, session_id: i64) -> AppResult<()> {
        self.lock()?.execute("DELETE FROM sessions WHERE id = ?1", params![session_id])?;
        Ok(())
    }
    fn set_session_favorite(&self, session_id: i64, favorite: bool) -> AppResult<()> {
        let conn = self.lock()?;
        execute_existing(&conn, "UPDATE sessions SET favorite = ?1 WHERE id = ?2", params![i64::from(favorite), session_id], "会话", session_id)
    }
    fn delete_segment(&self, segment_id: i64) -> AppResult<()> {
        let conn = self.lock()?;
        execute_existing(&conn, "DELETE FROM segments WHERE id = ?1", params![segment_id], "字幕段", segment_id)
    }
    fn clear_all(&self) -> AppResult<()> {
        let mut conn = self.lock()?;
        let tx = conn.transaction()?;
        tx.execute_batch("DELETE FROM segments; DELETE FROM sessions;")?;
        tx.commit()?;
        Ok(())
    }
    fn session_markdown(&self, session_id: i64) -> AppResult<String> {
        let (session, segments) = self.load_session(session_id)?;
        let ended = session.ended_at.as_deref().unwrap_or("进行中");
        let mut out = String::from("# 翻译记录\n\n");
        if let Some(title) = session.title.as_deref() {
            out.push_str(&format!("- 标题：{title}\n"));
        }
        out.push_str(&format!("- 时间：{} ~ {ended}\n- 语言：{} → {}\n- 段数：{}\n\n## 字幕\n", session.started_at, session.source_lang, session.target_lang, segments.len()));
        for segment in &segments {
            let ts = Local.timestamp_millis_opt(segment.ts_ms).single().map_or_else(|| "--:--:--".into(), |dt| dt.format("%H:%M:%S").to_string());
            out.push_str(&format!("\n[{ts}] {}\n{}\n", segment.original, segment.translated.as_deref().unwrap_or("（未翻译）")));
        }
        Ok(out)
    }
    fn session_srt(&self, session_id: i64) -> AppResult<String> {
        self.export_cues(session_id, "", true, ',')
    }
    fn session_vtt(&self, session_id: i64) -> AppResult<String> {
        self.export_cues(session_id, "WEBVTT\n\n", false, '.')
    }
    fn rename_session(&self, session_id: i64, title: Option<&str>) -> AppResult<()> {
        let normalized = title.map(str::trim).filter(|value| !value.is_empty());
        if normalized.is_some_and(|value| value.chars().count() > 80) {
            return Err(AppError::Validation("会话标题不能超过 80 个字符".into()));
        }
        let conn = self.lock()?;
        execute_existing(&conn, "UPDATE sessions SET title = ?1 WHERE id = ?2", params![normalized, session_id], "会话", session_id)
    }
    fn search_sessions(&self, query: &str) -> AppResult<Vec<SessionSearchResult>> {
        let trimmed = query.trim();
        if trimmed.is_empty() {
            return Ok(Vec::new());
        }
        let conn = self.lock()?;
        let pattern = format!("%{}%", escape_like(trimmed));
        if trimmed.chars().count() < FTS_MIN_QUERY_CHARS {
            return search_sessions_like(&conn, &pattern);
        }
        let fts_query = fts_phrase(trimmed);
        let sessions_sql = format!("SELECT {SESSION_COLUMNS} FROM sessions s WHERE {TITLE_MATCH} OR EXISTS (SELECT 1 FROM segments_fts JOIN segments seg ON seg.id = segments_fts.rowid WHERE seg.session_id = s.id AND segments_fts MATCH ?2) ORDER BY s.id DESC");
        let match_sql = format!("SELECT {SEGMENT_COLUMNS} FROM segments WHERE session_id = ?1 AND id IN (SELECT rowid FROM segments_fts WHERE segments_fts MATCH ?2) ORDER BY id ASC");
        run_search(&conn, &sessions_sql, params![pattern, fts_query], &match_sql, &fts_query)
    }
    fn end_stale_sessions(&self) -> AppResult<()> {
        self.lock()?.execute("UPDATE sessions SET ended_at = ?1 WHERE ended_at IS NULL", params![now_rfc3339()])?;
        Ok(())
    }
}
fn table_has_column(conn: &Connection, table: &str, column: &str) -> AppResult<bool> {
    let mut stmt = conn.prepare(&format!("PRAGMA table_info({table})"))?;
    let mut rows = stmt.query([])?;
    while let Some(row) = rows.next()? {
        if row.get::<_, String>(1)? == column {
            return Ok(true);
        }
    }
    Ok(false)
}
pub(crate) fn auto_title(original: &str, translated: Option<&str>) -> Option<String> {
    translated.filter(|text| !text.trim().is_empty()).and_then(first_collapsed_line).or_else(|| first_collapsed_line(original))
}
fn first_collapsed_line(text: &str) -> Option<String> {
    let line = text.lines().map(str::trim).find(|line| !line.is_empty())?;
    let collapsed = line.split_whitespace().collect::<Vec<_>>().join(" ");
    let mut chars = collapsed.chars();
    let head: String = chars.by_ref().take(AUTO_TITLE_MAX_CHARS).collect();
    Some(if chars.next().is_some() { format!("{head}…") } else { head })
}
fn fts_phrase(query: &str) -> String {
    format!("\"{}\"", query.replace('"', "\"\""))
}
fn escape_like(query: &str) -> String {
    query.replace('\\', "\\\\").replace('%', "\\%").replace('_', "\\_")
}
fn run_search<P: rusqlite::Params>(conn: &Connection, sessions_sql: &str, sessions_params: P, match_sql: &str, match_param: &str) -> AppResult<Vec<SessionSearchResult>> {
    let mut stmt = conn.prepare(sessions_sql)?;
    let mut results = Vec::new();
    for row in stmt.query_map(sessions_params, session_summary_from_row)? {
        let session = row?;
        let mut match_stmt = conn.prepare(match_sql)?;
        let matches = match_stmt.query_map(params![session.id, match_param], segment_from_row)?.collect::<rusqlite::Result<Vec<_>>>()?;
        results.push(SessionSearchResult { match_count: u32::try_from(matches.len()).unwrap_or(u32::MAX), session, matches });
    }
    Ok(results)
}
fn search_sessions_like(conn: &Connection, pattern: &str) -> AppResult<Vec<SessionSearchResult>> {
    let sessions_sql = format!("SELECT {SESSION_COLUMNS} FROM sessions s WHERE {TITLE_MATCH} OR EXISTS (SELECT 1 FROM segments seg WHERE seg.session_id = s.id AND (seg.original LIKE ?1 ESCAPE '\\' OR seg.translated LIKE ?1 ESCAPE '\\')) ORDER BY s.id DESC");
    let match_sql = format!("SELECT {SEGMENT_COLUMNS} FROM segments WHERE session_id = ?1 AND (original LIKE ?2 ESCAPE '\\' OR translated LIKE ?2 ESCAPE '\\') ORDER BY id ASC");
    run_search(conn, &sessions_sql, params![pattern], &match_sql, pattern)
}
fn session_with_segments(conn: &Connection, session_id: i64) -> AppResult<(SessionSummary, Vec<SubtitleSegment>)> {
    let session =
        conn.query_row(&format!("SELECT {SESSION_COLUMNS} FROM sessions s WHERE s.id = ?1"), params![session_id], session_summary_from_row).optional()?.ok_or_else(|| not_found("会话", session_id))?;
    Ok((session, query_segments(conn, session_id)?))
}
fn session_start_ms(started_at: &str, segments: &[SubtitleSegment]) -> i64 {
    chrono::DateTime::parse_from_rfc3339(started_at).map(|dt| dt.timestamp_millis()).unwrap_or_else(|_| segments.first().map_or(0, |segment| segment.ts_ms))
}
fn cue_times(segment: &SubtitleSegment, start_ms: i64) -> (i64, i64) {
    let start = (segment.ts_ms - start_ms).max(0);
    (start, start + i64::from(segment.duration_ms.max(300)))
}
fn format_cue_time(ms: i64, sep: char) -> String {
    let total = ms.max(0);
    let (h, m, s) = (total / 3_600_000, total / 60_000 % 60, total / 1000 % 60);
    format!("{h:02}:{m:02}:{s:02}{sep}{:03}", total % 1000)
}
fn append_translated_line(out: &mut String, segment: &SubtitleSegment) {
    if let Some(translated) = segment.translated.as_deref().map(str::trim).filter(|text| !text.is_empty()) {
        out.push('\n');
        out.push_str(translated);
    }
}
fn format_cues(session: &SessionSummary, segments: &[SubtitleSegment], numbered: bool, sep: char) -> Vec<String> {
    let start_ms = session_start_ms(&session.started_at, segments);
    segments
        .iter()
        .enumerate()
        .map(|(index, segment)| {
            let (start, end) = cue_times(segment, start_ms);
            let mut cue = if numbered { format!("{}\n", index + 1) } else { String::new() };
            cue.push_str(&format!("{} --> {}\n{}", format_cue_time(start, sep), format_cue_time(end, sep), segment.original));
            append_translated_line(&mut cue, segment);
            cue
        })
        .collect()
}
fn query_segments(conn: &Connection, session_id: i64) -> AppResult<Vec<SubtitleSegment>> {
    let mut stmt = conn.prepare(&format!("SELECT {SEGMENT_COLUMNS} FROM segments WHERE session_id = ?1 ORDER BY id ASC"))?;
    let segments = stmt.query_map(params![session_id], segment_from_row)?.collect::<rusqlite::Result<Vec<_>>>()?;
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
    let favorite: i64 = row.get(6)?;
    let count: i64 = row.get(7)?;
    Ok(SessionSummary {
        id: row.get(0)?,
        started_at: row.get(1)?,
        ended_at: row.get(2)?,
        source_lang: row.get(3)?,
        target_lang: row.get(4)?,
        title: row.get(5)?,
        favorite: favorite != 0,
        segment_count: u32::try_from(count).unwrap_or(u32::MAX),
        preview: row.get(8)?,
    })
}

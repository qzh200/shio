//! SQLite 历史存储：会话与字幕段的增删查、搜索、分页、统计、清理、多格式导出、标签/书签/声纹/用量与同步。
use crate::domain::error::{AppError, AppResult};
use crate::domain::stats::{
    DailyUsage, ExportVariant, GlossaryCandidate, HistoryFilter, SessionDiagnostics, SessionPage, SyncConflict, SyncResult,
    TranslationMemoryEntry, UsageReport, UsageStats, VoiceprintInfo,
};
use crate::domain::subtitle::{Bookmark, NewSegment, SessionSearchResult, SessionSummary, SubtitleSegment};
use crate::paths;
use crate::storage::sync::{SyncBundle, SyncSegment};
use crate::storage::voiceprints::{best_match, embedding_to_bytes};
use chrono::{Duration, Local, SecondsFormat, TimeZone};
use rusqlite::types::Value;
use rusqlite::{params, params_from_iter, Connection, OptionalExtension, Row};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};
use uuid::Uuid;
pub use export::ExportFormat;
mod export;
mod extras;
mod search;

/// 进程内运行时计数持久化模型（重启后恢复统计页数据）。
#[derive(Clone, Debug, PartialEq, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct RuntimeCounters { pub dropped: u64, pub retries: u64, pub reconnects: u64, pub fallbacks: u64, pub failures: u64, pub last_provider: Option<String> }
pub struct SqliteHistoryStore { conn: Mutex<Connection> }

impl SqliteHistoryStore {
    pub fn open(path: &Path, key: Option<&str>) -> AppResult<Self> {
        if let Some(parent) = path.parent().filter(|p| !p.as_os_str().is_empty()) { fs::create_dir_all(parent)?; }
        let conn = open_connection(path, key)?;
        conn.execute_batch(
            "PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL;
             CREATE TABLE IF NOT EXISTS sessions (id INTEGER PRIMARY KEY AUTOINCREMENT, started_at TEXT NOT NULL, ended_at TEXT, source_lang TEXT NOT NULL, target_lang TEXT NOT NULL, title TEXT, favorite INTEGER NOT NULL DEFAULT 0, tags TEXT NOT NULL DEFAULT '[]', summary TEXT, sync_id TEXT, ephemeral INTEGER NOT NULL DEFAULT 0);
             CREATE TABLE IF NOT EXISTS segments (id INTEGER PRIMARY KEY AUTOINCREMENT, session_id INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE, ts_ms INTEGER NOT NULL, original TEXT NOT NULL, translated TEXT, translated_secondary TEXT, detected_lang TEXT, target_lang TEXT, speaker TEXT, duration_ms INTEGER NOT NULL, latency_ms INTEGER NOT NULL, translated_extra TEXT NOT NULL DEFAULT '[]', edited INTEGER NOT NULL DEFAULT 0, translation_skipped INTEGER NOT NULL DEFAULT 0, asr_ms INTEGER NOT NULL DEFAULT 0, translate_ms INTEGER NOT NULL DEFAULT 0, speaker_embedding BLOB);
             CREATE INDEX IF NOT EXISTS idx_segments_session ON segments(session_id);
             CREATE TABLE IF NOT EXISTS session_tags (session_id INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE, tag TEXT NOT NULL, PRIMARY KEY (session_id, tag)); CREATE INDEX IF NOT EXISTS idx_session_tags_tag ON session_tags(tag);
             CREATE TABLE IF NOT EXISTS session_bookmarks (id INTEGER PRIMARY KEY AUTOINCREMENT, session_id INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE, ts_ms INTEGER NOT NULL, label TEXT NOT NULL, created_at TEXT NOT NULL); CREATE INDEX IF NOT EXISTS idx_session_bookmarks_session ON session_bookmarks(session_id);
             CREATE TABLE IF NOT EXISTS voiceprints (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, embedding BLOB NOT NULL, created_at TEXT NOT NULL);
             CREATE TABLE IF NOT EXISTS usage_events (id INTEGER PRIMARY KEY AUTOINCREMENT, ts TEXT NOT NULL, provider TEXT NOT NULL, chars INTEGER NOT NULL, tokens_in INTEGER, tokens_out INTEGER, latency_ms INTEGER NOT NULL, success INTEGER NOT NULL); CREATE INDEX IF NOT EXISTS idx_usage_events_ts ON usage_events(ts);
             CREATE TABLE IF NOT EXISTS runtime_counters (key TEXT PRIMARY KEY, value TEXT NOT NULL);
             CREATE TABLE IF NOT EXISTS translation_memory (id INTEGER PRIMARY KEY AUTOINCREMENT, source TEXT NOT NULL, target_lang TEXT NOT NULL, translated TEXT NOT NULL, updated_at TEXT NOT NULL, UNIQUE(source, target_lang));
             CREATE VIRTUAL TABLE IF NOT EXISTS segments_fts USING fts5(original, translated, tokenize = 'trigram');
             CREATE TRIGGER IF NOT EXISTS segments_fts_ai AFTER INSERT ON segments BEGIN INSERT INTO segments_fts(rowid, original, translated) VALUES (new.id, new.original, COALESCE(new.translated, '')); END;
             CREATE TRIGGER IF NOT EXISTS segments_fts_ad AFTER DELETE ON segments BEGIN DELETE FROM segments_fts WHERE rowid = old.id; END;
             CREATE TRIGGER IF NOT EXISTS segments_fts_au AFTER UPDATE OF original, translated ON segments BEGIN DELETE FROM segments_fts WHERE rowid = old.id; INSERT INTO segments_fts(rowid, original, translated) VALUES (new.id, new.original, COALESCE(new.translated, '')); END;
             CREATE VIRTUAL TABLE IF NOT EXISTS segments_fts_bi USING fts5(bigrams, tokenize = 'unicode61');",
        )?;
        if !table_has_column(&conn, "sessions", "favorite")? { conn.execute_batch("ALTER TABLE sessions ADD COLUMN favorite INTEGER NOT NULL DEFAULT 0;")?; }
        for (column, ddl) in [("tags", "TEXT NOT NULL DEFAULT '[]'"), ("summary", "TEXT"), ("sync_id", "TEXT"), ("ephemeral", "INTEGER NOT NULL DEFAULT 0")] {
            if !table_has_column(&conn, "sessions", column)? { conn.execute_batch(&format!("ALTER TABLE sessions ADD COLUMN {column} {ddl};"))?; }
        }
        for (column, ddl) in [
            ("translated_secondary", "TEXT"), ("target_lang", "TEXT"), ("speaker", "TEXT"), ("translated_extra", "TEXT NOT NULL DEFAULT '[]'"),
            ("edited", "INTEGER NOT NULL DEFAULT 0"), ("translation_skipped", "INTEGER NOT NULL DEFAULT 0"), ("asr_ms", "INTEGER NOT NULL DEFAULT 0"),
            ("translate_ms", "INTEGER NOT NULL DEFAULT 0"), ("speaker_embedding", "BLOB"),
        ] {
            if !table_has_column(&conn, "segments", column)? { conn.execute_batch(&format!("ALTER TABLE segments ADD COLUMN {column} {ddl};"))?; }
        }
        conn.execute_batch(&bigram_trigger_sql())?;
        conn.execute_batch("CREATE UNIQUE INDEX IF NOT EXISTS idx_sessions_sync_id ON sessions(sync_id);")?;
        let user_version: i64 = conn.query_row("PRAGMA user_version", [], |row| row.get(0))?;
        if user_version < SCHEMA_VERSION {
            conn.execute_batch(&format!("DELETE FROM segments_fts; INSERT INTO segments_fts(rowid, original, translated) SELECT id, original, COALESCE(translated, '') FROM segments; DELETE FROM segments_fts_bi; {} PRAGMA user_version = {SCHEMA_VERSION};", bigram_rebuild_sql()))?;
        }
        backfill_sync_ids(&conn)?;
        Ok(Self { conn: Mutex::new(conn) })
    }
    fn lock(&self) -> AppResult<MutexGuard<'_, Connection>> { self.conn.lock().map_err(|_| AppError::Storage("历史数据库连接锁已失效".into())) }
    fn load_session(&self, session_id: i64) -> AppResult<(SessionSummary, Vec<SubtitleSegment>)> { session_with_segments(&*self.lock()?, session_id) }
}

/// 打开数据库连接；`key` 为 64 位十六进制原始密钥（SQLCipher），必须在其它语句之前应用。
pub fn open_connection(path: &Path, key: Option<&str>) -> AppResult<Connection> {
    if let Some(key) = key { validate_db_key(key)?; }
    let conn = Connection::open(path)?;
    apply_key(&conn, key)?;
    Ok(conn)
}
pub fn apply_key(conn: &Connection, key: Option<&str>) -> AppResult<()> {
    let Some(key) = key else { return Ok(()) };
    conn.execute_batch(&format!("PRAGMA key = \"x'{}'\";", validate_db_key(key)?))?;
    Ok(())
}
pub fn validate_db_key(key: &str) -> AppResult<&str> {
    let key = key.trim();
    if key.len() != 64 || !key.bytes().all(|b| b.is_ascii_hexdigit()) { return Err(AppError::Storage("数据库密钥格式无效，应为 64 位十六进制字符串".into())); }
    Ok(key)
}
/// 将 `source` 导出到 `target`（可跨加密/明文），使用 SQLCipher 的 `sqlcipher_export` 保证 WAL 中的数据完整。
pub fn export_database(source: &Path, source_key: Option<&str>, target: &Path, target_key: Option<&str>) -> AppResult<()> {
    remove_database_files(target);
    let conn = open_connection(source, source_key)?;
    let target_path = target.to_string_lossy().replace('\'', "''");
    let key_clause = match target_key { Some(key) => format!("\"x'{}'\"", validate_db_key(key)?), None => "''".to_string() };
    conn.execute_batch(&format!("ATTACH DATABASE '{target_path}' AS target KEY {key_clause}; SELECT sqlcipher_export('target'); DETACH DATABASE target;"))?;
    Ok(())
}
/// 删除数据库主文件及 `-wal`/`-shm` 伴生文件（忽略不存在的文件）。
pub fn remove_database_files(path: &Path) {
    for candidate in [path.to_path_buf(), db_sidecar(path, "-wal"), db_sidecar(path, "-shm")] {
        match fs::remove_file(&candidate) {
            Ok(()) => {}
            Err(err) if err.kind() == ErrorKind::NotFound => {}
            Err(err) => log::warn!("删除数据库文件失败（{}）：{err}", candidate.display()),
        }
    }
}
pub(crate) fn db_sidecar(path: &Path, suffix: &str) -> PathBuf {
    let mut name = path.as_os_str().to_os_string();
    name.push(suffix);
    PathBuf::from(name)
}

const FTS_BIGRAM_QUERY_CHARS: usize = 2;
const SCHEMA_VERSION: i64 = 2;
const AUTO_TITLE_MAX_CHARS: usize = 32;
const SEGMENT_COLUMNS: &str = "id, session_id, ts_ms, original, translated, translated_secondary, detected_lang, target_lang, speaker, duration_ms, latency_ms, translated_extra, edited, translation_skipped, asr_ms, translate_ms";
const SEGMENT_INSERT: &str = "INSERT INTO segments (session_id, ts_ms, original, translated, translated_secondary, detected_lang, target_lang, speaker, duration_ms, latency_ms, translated_extra, edited, translation_skipped, asr_ms, translate_ms) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15)";
const SEGMENT_INSERT_MISSING: &str = "INSERT INTO segments (session_id, ts_ms, original, translated, translated_secondary, detected_lang, target_lang, speaker, duration_ms, latency_ms, translated_extra, edited, translation_skipped, asr_ms, translate_ms) SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15 WHERE NOT EXISTS (SELECT 1 FROM segments WHERE session_id = ?1 AND ts_ms = ?2 AND original = ?3)";
const SESSION_SELECT: &str = "SELECT s.id, s.started_at, s.ended_at, s.source_lang, s.target_lang, s.title, s.favorite, COALESCE(agg.segment_count, 0), preview_seg.original, s.tags, s.summary";
const SESSION_FROM: &str = "FROM sessions s LEFT JOIN (SELECT session_id, COUNT(*) AS segment_count, MIN(id) AS first_segment_id FROM segments GROUP BY session_id) agg ON agg.session_id = s.id LEFT JOIN segments preview_seg ON preview_seg.id = agg.first_segment_id";

fn title_match(placeholder: usize) -> String {
    format!("s.title LIKE ?{placeholder} ESCAPE '\\' OR s.started_at LIKE ?{placeholder} ESCAPE '\\' OR s.source_lang LIKE ?{placeholder} ESCAPE '\\' OR s.target_lang LIKE ?{placeholder} ESCAPE '\\'")
}
fn segment_columns_prefixed(alias: &str) -> String {
    format!("{alias}.id, {alias}.session_id, {alias}.ts_ms, {alias}.original, {alias}.translated, {alias}.translated_secondary, {alias}.detected_lang, {alias}.target_lang, {alias}.speaker, {alias}.duration_ms, {alias}.latency_ms, {alias}.translated_extra, {alias}.edited, {alias}.translation_skipped, {alias}.asr_ms, {alias}.translate_ms")
}
/// 把任意文本表达式展开为空格分隔的字符二元组（SQLite 递归 CTE，供 FTS5 unicode61 分词）。
fn bigram_expr(text_expr: &str) -> String {
    format!("COALESCE((WITH RECURSIVE src(pos, ch) AS (SELECT 1, substr({text_expr}, 1, 1) UNION ALL SELECT pos + 1, substr({text_expr}, pos + 1, 1) FROM src WHERE pos < length({text_expr})) SELECT group_concat(ch || COALESCE((SELECT s2.ch FROM src s2 WHERE s2.pos = src.pos + 1), ''), ' ') FROM src WHERE pos < (SELECT MAX(pos) FROM src)), '')")
}
fn bigram_trigger_sql() -> String {
    let expr = bigram_expr("COALESCE(new.original, '') || ' ' || COALESCE(new.translated, '')");
    format!("CREATE TRIGGER IF NOT EXISTS segments_fts_bi_ai AFTER INSERT ON segments BEGIN INSERT INTO segments_fts_bi(rowid, bigrams) VALUES (new.id, {expr}); END; CREATE TRIGGER IF NOT EXISTS segments_fts_bi_ad AFTER DELETE ON segments BEGIN DELETE FROM segments_fts_bi WHERE rowid = old.id; END; CREATE TRIGGER IF NOT EXISTS segments_fts_bi_au AFTER UPDATE OF original, translated ON segments BEGIN DELETE FROM segments_fts_bi WHERE rowid = old.id; INSERT INTO segments_fts_bi(rowid, bigrams) VALUES (new.id, {expr}); END;")
}
fn bigram_rebuild_sql() -> String {
    let expr = bigram_expr("COALESCE(original, '') || ' ' || COALESCE(translated, '')");
    format!("INSERT INTO segments_fts_bi(rowid, bigrams) SELECT id, {expr} FROM segments;")
}
fn backfill_sync_ids(conn: &Connection) -> AppResult<()> {
    let ids: Vec<i64> = { let mut stmt = conn.prepare("SELECT id FROM sessions WHERE sync_id IS NULL OR sync_id = ''")?; let rows = stmt.query_map([], |row| row.get(0))?.collect::<rusqlite::Result<Vec<_>>>()?; rows };
    for id in ids { conn.execute("UPDATE sessions SET sync_id = ?1 WHERE id = ?2", params![Uuid::new_v4().to_string(), id])?; }
    Ok(())
}
fn parse_translated_extra(raw: &str) -> Vec<String> { serde_json::from_str::<Vec<String>>(raw).unwrap_or_default() }
fn translated_extra_json(extra: &[String]) -> String { serde_json::to_string(extra).unwrap_or_else(|_| "[]".into()) }
fn session_exists(conn: &Connection, session_id: i64) -> AppResult<bool> {
    Ok(conn.query_row("SELECT EXISTS(SELECT 1 FROM sessions WHERE id = ?1)", params![session_id], |row| row.get::<_, bool>(0))?)
}
fn require_session(conn: &Connection, session_id: i64) -> AppResult<()> { if session_exists(conn, session_id)? { Ok(()) } else { Err(not_found("会话", session_id)) } }
fn not_found(kind: &str, id: i64) -> AppError { AppError::NotFound(format!("{kind}不存在：{id}")) }
fn now_rfc3339() -> String { Local::now().to_rfc3339_opts(SecondsFormat::Secs, false) }
fn to_u32(value: i64) -> u32 { u32::try_from(value.max(0)).unwrap_or(u32::MAX) }
fn execute_existing<P: rusqlite::Params>(conn: &Connection, sql: &str, params: P, kind: &str, id: i64) -> AppResult<()> {
    if conn.execute(sql, params)? == 0 { Err(not_found(kind, id)) } else { Ok(()) }
}
fn audio_file_path(session_id: i64) -> PathBuf { paths::audio_dir().join(format!("session-{session_id}.wav")) }
fn remove_audio_file(session_id: i64) {
    match fs::remove_file(audio_file_path(session_id)) {
        Ok(()) => {}
        Err(err) if err.kind() == ErrorKind::NotFound => {}
        Err(err) => log::warn!("删除会话音频文件失败（{session_id}）：{err}"),
    }
}
fn clear_audio_files() {
    let entries = match fs::read_dir(paths::audio_dir()) {
        Ok(entries) => entries,
        Err(err) if err.kind() == ErrorKind::NotFound => return,
        Err(err) => { log::warn!("读取音频目录失败：{err}"); return; }
    };
    for entry in entries.flatten() {
        let name = entry.file_name();
        let name = name.to_string_lossy();
        if name.starts_with("session-") && name.ends_with(".wav") {
            if let Err(err) = fs::remove_file(entry.path()) { log::warn!("删除会话音频文件失败（{name}）：{err}"); }
        }
    }
}
fn percentile_offset(count: i64, pct: i64) -> i64 { if count <= 0 { 0 } else { (((count * pct + 99) / 100).max(1) - 1).min(count - 1) } }
fn latency_percentile(conn: &Connection, session_id: i64, count: i64, pct: i64) -> AppResult<u32> {
    if count <= 0 { return Ok(0); }
    let value: Option<i64> = conn.query_row("SELECT latency_ms FROM segments WHERE session_id = ?1 ORDER BY latency_ms ASC LIMIT 1 OFFSET ?2", params![session_id, percentile_offset(count, pct)], |row| row.get(0)).optional()?;
    Ok(to_u32(value.unwrap_or(0)))
}
fn unique_ids(ids: &[i64]) -> Vec<i64> {
    let mut unique = Vec::with_capacity(ids.len());
    for id in ids { if !unique.contains(id) { unique.push(*id); } }
    unique
}

struct SegRow<'a> {
    ts_ms: i64, original: &'a str, translated: Option<&'a str>, translated_secondary: Option<&'a str>, detected_lang: Option<&'a str>,
    target_lang: Option<&'a str>, speaker: Option<&'a str>, duration_ms: u32, latency_ms: u32, translated_extra: &'a [String],
    edited: bool, translation_skipped: bool, asr_ms: u32, translate_ms: u32,
}
impl<'a> SegRow<'a> {
    fn from_new(seg: &'a NewSegment<'_>) -> Self {
        Self { ts_ms: seg.ts_ms, original: seg.original, translated: seg.translated, translated_secondary: seg.translated_secondary, detected_lang: seg.detected_lang, target_lang: seg.target_lang, speaker: seg.speaker, duration_ms: seg.duration_ms, latency_ms: seg.latency_ms, translated_extra: seg.translated_extra, edited: seg.edited, translation_skipped: seg.translation_skipped, asr_ms: seg.asr_ms, translate_ms: seg.translate_ms }
    }
    fn from_sync(seg: &'a SyncSegment) -> Self {
        Self { ts_ms: seg.ts_ms, original: &seg.original, translated: seg.translated.as_deref(), translated_secondary: seg.translated_secondary.as_deref(), detected_lang: seg.detected_lang.as_deref(), target_lang: seg.target_lang.as_deref(), speaker: seg.speaker.as_deref(), duration_ms: seg.duration_ms, latency_ms: seg.latency_ms, translated_extra: &seg.translated_extra, edited: seg.edited, translation_skipped: seg.translation_skipped, asr_ms: seg.asr_ms, translate_ms: seg.translate_ms }
    }
}
fn insert_segment(conn: &Connection, session_id: i64, seg: &SegRow<'_>, if_missing: bool) -> AppResult<usize> {
    let extra = translated_extra_json(seg.translated_extra);
    Ok(conn.execute(
        if if_missing { SEGMENT_INSERT_MISSING } else { SEGMENT_INSERT },
        params![session_id, seg.ts_ms, seg.original, seg.translated, seg.translated_secondary, seg.detected_lang, seg.target_lang, seg.speaker, i64::from(seg.duration_ms), i64::from(seg.latency_ms), extra, i64::from(seg.edited), i64::from(seg.translation_skipped), i64::from(seg.asr_ms), i64::from(seg.translate_ms)],
    )?)
}

struct SessionInsert<'a> { started_at: &'a str, ended_at: Option<&'a str>, source_lang: &'a str, target_lang: &'a str, title: Option<&'a str>, favorite: bool, tags: &'a [String], sync_id: &'a str }
fn insert_session(conn: &Connection, session: &SessionInsert<'_>) -> AppResult<i64> {
    conn.execute(
        "INSERT INTO sessions (started_at, ended_at, source_lang, target_lang, title, favorite, tags, sync_id) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
        params![session.started_at, session.ended_at, session.source_lang, session.target_lang, session.title, i64::from(session.favorite), translated_extra_json(session.tags), session.sync_id],
    )?;
    Ok(conn.last_insert_rowid())
}
fn insert_session_tags(conn: &Connection, session_id: i64, tags: &[String]) -> AppResult<()> {
    for tag in tags { conn.execute("INSERT OR IGNORE INTO session_tags (session_id, tag) VALUES (?1, ?2)", params![session_id, tag])?; }
    Ok(())
}
fn query_segment(conn: &Connection, segment_id: i64) -> AppResult<SubtitleSegment> {
    conn.query_row(&format!("SELECT {SEGMENT_COLUMNS} FROM segments WHERE id = ?1"), params![segment_id], segment_from_row).optional()?.ok_or_else(|| not_found("字幕段", segment_id))
}

impl SqliteHistoryStore {
    pub fn create_session(&self, source_lang: &str, target_lang: &str) -> AppResult<i64> {
        let conn = self.lock()?; let sync_id = Uuid::new_v4().to_string();
        insert_session(&conn, &SessionInsert { started_at: &now_rfc3339(), ended_at: None, source_lang, target_lang, title: None, favorite: false, tags: &[], sync_id: &sync_id })
    } pub fn end_session(&self, session_id: i64) -> AppResult<()> {
        let conn = self.lock()?; let updated = conn.execute("UPDATE sessions SET ended_at = ?1 WHERE id = ?2 AND ended_at IS NULL", params![now_rfc3339(), session_id])?;
        if updated == 0 && !session_exists(&conn, session_id)? { return Err(not_found("会话", session_id)); }
        Ok(())
    } pub fn add_segment(&self, session_id: i64, seg: NewSegment<'_>) -> AppResult<i64> {
        let mut conn = self.lock()?;
        let tx = conn.transaction()?;
        let first_untitled: Option<bool> = tx.query_row("SELECT s.title IS NULL AND NOT EXISTS (SELECT 1 FROM segments WHERE session_id = s.id) FROM sessions s WHERE s.id = ?1", params![session_id], |row| row.get(0)).optional()?;
        if first_untitled == Some(true) {
            if let Some(title) = auto_title(seg.original, seg.translated) { tx.execute("UPDATE sessions SET title = ?1 WHERE id = ?2 AND title IS NULL", params![title, session_id])?; }
        }
        insert_segment(&tx, session_id, &SegRow::from_new(&seg), false)?;
        let segment_id = tx.last_insert_rowid();
        tx.commit()?;
        Ok(segment_id)
    } pub fn list_sessions(&self) -> AppResult<Vec<SessionSummary>> {
        let conn = self.lock()?; let mut stmt = conn.prepare(&format!("{SESSION_SELECT} {SESSION_FROM} WHERE s.ephemeral = 0 ORDER BY s.id DESC"))?;
        let rows = stmt.query_map([], session_summary_from_row)?.collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(rows)
    }
    pub fn session_segments(&self, session_id: i64) -> AppResult<Vec<SubtitleSegment>> { query_segments(&*self.lock()?, session_id)     } pub fn session_segments_page(&self, session_id: i64, limit: u32, offset: u32) -> AppResult<Vec<SubtitleSegment>> {
        let conn = self.lock()?; let mut stmt = conn.prepare(&format!("SELECT {SEGMENT_COLUMNS} FROM segments WHERE session_id = ?1 ORDER BY id ASC LIMIT ?2 OFFSET ?3"))?;
        let rows = stmt.query_map(params![session_id, i64::from(limit), i64::from(offset)], segment_from_row)?.collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(rows)
    }
    pub fn segment(&self, segment_id: i64) -> AppResult<SubtitleSegment> { query_segment(&*self.lock()?, segment_id)     } pub fn previous_segments(&self, session_id: i64, before_segment_id: i64, limit: u32) -> AppResult<Vec<SubtitleSegment>> {
        if limit == 0 { return Ok(Vec::new()); }
        let conn = self.lock()?; let mut stmt = conn.prepare(&format!("SELECT {SEGMENT_COLUMNS} FROM segments WHERE session_id = ?1 AND id < ?2 ORDER BY id DESC LIMIT ?3"))?;
        let mut segments = stmt.query_map(params![session_id, before_segment_id, i64::from(limit)], segment_from_row)?.collect::<rusqlite::Result<Vec<_>>>()?;
        segments.reverse();
        Ok(segments)
    } pub fn update_segment_translation_full(&self, segment_id: i64, translated: Option<&str>, translated_secondary: Option<&str>, translated_extra: &[String]) -> AppResult<()> {
        execute_existing(&*self.lock()?, "UPDATE segments SET translated = ?1, translated_secondary = ?2, translated_extra = ?3, translation_skipped = CASE WHEN ?1 IS NOT NULL THEN 0 ELSE translation_skipped END WHERE id = ?4", params![translated, translated_secondary, translated_extra_json(translated_extra), segment_id], "字幕段", segment_id)
    } pub fn update_segment(&self, segment_id: i64, original: Option<&str>, translated: Option<Option<&str>>, translated_secondary: Option<Option<&str>>, translated_extra: Option<&[String]>) -> AppResult<SubtitleSegment> {
        let conn = self.lock()?; let current = query_segment(&conn, segment_id)?;
        let next_original = match original {
            Some(text) => {
                let trimmed = text.trim();
                if trimmed.is_empty() { return Err(AppError::Validation("原文不能为空".into())); }
                trimmed.to_string()
            }
            None => current.original.clone(),
        };
        let normalize = |value: Option<Option<&str>>, fallback: &Option<String>| match value {
            None => fallback.clone(),
            Some(None) => None,
            Some(Some(text)) => Some(text.to_string()).filter(|value| !value.trim().is_empty()),
        };
        let next_translated = normalize(translated, &current.translated);
        let next_secondary = normalize(translated_secondary, &current.translated_secondary);
        let next_extra: Vec<String> = match translated_extra {
            None => current.translated_extra.clone(),
            Some(items) => items.iter().map(|item| item.trim().to_string()).filter(|item| !item.is_empty()).collect(),
        };
        let skipped = if translated.is_some_and(|value| value.is_some_and(|text| !text.trim().is_empty())) { false } else { current.translation_skipped };
        conn.execute("UPDATE segments SET original = ?1, translated = ?2, translated_secondary = ?3, translated_extra = ?4, edited = 1, translation_skipped = ?5 WHERE id = ?6", params![next_original, next_translated, next_secondary, translated_extra_json(&next_extra), i64::from(skipped), segment_id])?;
        query_segment(&conn, segment_id)
    } pub fn delete_session(&self, session_id: i64) -> AppResult<()> {
        self.lock()?.execute("DELETE FROM sessions WHERE id = ?1", params![session_id])?;
        remove_audio_file(session_id);
        Ok(())
    } pub fn set_session_favorite(&self, session_id: i64, favorite: bool) -> AppResult<()> {
        execute_existing(&*self.lock()?, "UPDATE sessions SET favorite = ?1 WHERE id = ?2", params![i64::from(favorite), session_id], "会话", session_id)
    } pub fn delete_segment(&self, segment_id: i64) -> AppResult<()> {
        execute_existing(&*self.lock()?, "DELETE FROM segments WHERE id = ?1", params![segment_id], "字幕段", segment_id)
    } pub fn clear_all(&self) -> AppResult<()> {
        { let mut conn = self.lock()?; let tx = conn.transaction()?; tx.execute_batch("DELETE FROM segments; DELETE FROM sessions;")?; tx.commit()?; }
        clear_audio_files();
        Ok(())
    } pub fn rename_session(&self, session_id: i64, title: Option<&str>) -> AppResult<()> {
        let normalized = title.map(str::trim).filter(|value| !value.is_empty());
        if normalized.is_some_and(|value| value.chars().count() > 80) { return Err(AppError::Validation("会话标题不能超过 80 个字符".into())); }
        execute_existing(&*self.lock()?, "UPDATE sessions SET title = ?1 WHERE id = ?2", params![normalized, session_id], "会话", session_id)
    } pub fn set_session_summary(&self, session_id: i64, summary: Option<&str>) -> AppResult<()> {
        let normalized = summary.map(str::trim).filter(|value| !value.is_empty());
        execute_existing(&*self.lock()?, "UPDATE sessions SET summary = ?1 WHERE id = ?2", params![normalized, session_id], "会话", session_id)
    } pub fn end_stale_sessions(&self) -> AppResult<()> {
        self.lock()?.execute("UPDATE sessions SET ended_at = ?1 WHERE ended_at IS NULL", params![now_rfc3339()])?;
        Ok(())
    } pub fn last_open_session(&self) -> AppResult<Option<SessionSummary>> {
        let conn = self.lock()?; let mut stmt = conn.prepare(&format!("{SESSION_SELECT} {SESSION_FROM} WHERE s.ended_at IS NULL AND s.ephemeral = 0 ORDER BY s.id DESC LIMIT 1"))?;
        let row = stmt.query_row([], session_summary_from_row).optional()?;
        Ok(row)
    } pub fn failed_segments(&self, session_id: i64) -> AppResult<Vec<SubtitleSegment>> {
        let conn = self.lock()?; let mut stmt = conn.prepare(&format!("SELECT {SEGMENT_COLUMNS} FROM segments WHERE session_id = ?1 AND translated IS NULL AND translation_skipped = 0 ORDER BY id ASC"))?;
        let rows = stmt.query_map(params![session_id], segment_from_row)?.collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(rows)
    } pub fn prune(&self, retention_days: u32, max_sessions: u32) -> AppResult<u32> {
        if retention_days == 0 && max_sessions == 0 { return Ok(0); }
        let mut conn = self.lock()?;
        let rows = {
            let mut stmt = conn.prepare("SELECT id, started_at, favorite, ended_at IS NULL FROM sessions WHERE ephemeral = 0 ORDER BY id DESC")?;
            let rows = stmt.query_map([], |row| Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?, row.get::<_, i64>(2)? != 0, row.get::<_, bool>(3)?)))?.collect::<rusqlite::Result<Vec<_>>>()?;
            rows
        };
        let cutoff_ms = (Local::now() - Duration::days(i64::from(retention_days))).timestamp_millis();
        let mut victims = Vec::new();
        for (rank, (id, started_at, favorite, open)) in rows.iter().enumerate() {
            if *favorite || *open { continue; }
            let too_old = retention_days > 0 && chrono::DateTime::parse_from_rfc3339(started_at).map(|dt| dt.timestamp_millis() < cutoff_ms).unwrap_or(false);
            if too_old || (max_sessions > 0 && rank >= max_sessions as usize) { victims.push(*id); }
        }
        if victims.is_empty() { return Ok(0); }
        let tx = conn.transaction()?;
        for id in &victims { tx.execute("DELETE FROM sessions WHERE id = ?1", params![id])?; }
        tx.commit()?;
        drop(conn);
        for id in &victims { remove_audio_file(*id); }
        Ok(to_u32(victims.len() as i64))
    } pub fn usage_stats(&self, days: u32) -> AppResult<UsageStats> {
        let conn = self.lock()?; let days = days.min(3650);
        let today = Local::now().date_naive();
        let start_date = (days > 0).then(|| today - Duration::days(i64::from(days) - 1));
        let (where_clause, date_params) = match start_date.map(|date| date.format("%Y-%m-%d").to_string()) {
            Some(day) => ("WHERE s.ephemeral = 0 AND substr(s.started_at, 1, 10) >= ?1", vec![Value::Text(day)]),
            None => ("WHERE s.ephemeral = 0", Vec::new()),
        };
        let total_sessions: i64 = conn.query_row(&format!("SELECT COUNT(*) FROM sessions s {where_clause}"), params_from_iter(date_params.iter()), |row| row.get(0))?;
        let (segments, chars, duration_ms, latency_sum, failed): (i64, i64, i64, i64, i64) = conn.query_row(
            &format!("SELECT COUNT(*), COALESCE(SUM(LENGTH(seg.original) + COALESCE(LENGTH(seg.translated), 0) + COALESCE(LENGTH(seg.translated_secondary), 0)), 0), COALESCE(SUM(seg.duration_ms), 0), COALESCE(SUM(seg.latency_ms), 0), COALESCE(SUM(CASE WHEN seg.translated IS NULL AND seg.translation_skipped = 0 THEN 1 ELSE 0 END), 0) FROM segments seg JOIN sessions s ON s.id = seg.session_id {where_clause}"),
            params_from_iter(date_params.iter()),
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?)),
        )?;
        let p95_latency_ms = if segments > 0 {
            let mut p95_params = date_params.clone();
            p95_params.push(Value::Integer(percentile_offset(segments, 95)));
            conn.query_row(
                &format!("SELECT seg.latency_ms FROM segments seg JOIN sessions s ON s.id = seg.session_id {where_clause} ORDER BY seg.latency_ms ASC LIMIT 1 OFFSET ?{}", date_params.len() + 1),
                params_from_iter(p95_params.iter()),
                |row| row.get::<_, i64>(0),
            ).optional()?.map_or(0, to_u32)
        } else { 0 };
        let buckets = {
            let mut stmt = conn.prepare(&format!("SELECT substr(s.started_at, 1, 10) AS day, COUNT(*), COALESCE(SUM(agg.segment_count), 0), COALESCE(SUM(agg.chars), 0) FROM sessions s LEFT JOIN (SELECT session_id, COUNT(*) AS segment_count, COALESCE(SUM(LENGTH(original) + COALESCE(LENGTH(translated), 0) + COALESCE(LENGTH(translated_secondary), 0)), 0) AS chars FROM segments GROUP BY session_id) agg ON agg.session_id = s.id {where_clause} GROUP BY day ORDER BY day ASC"))?;
            let mut buckets = BTreeMap::new();
            let mut rows = stmt.query(params_from_iter(date_params.iter()))?;
            while let Some(row) = rows.next()? {
                let Some(day) = row.get::<_, Option<String>>(0)?.filter(|day| !day.is_empty()) else { continue };
                buckets.insert(day, (to_u32(row.get::<_, i64>(1)?), to_u32(row.get::<_, i64>(2)?), to_u32(row.get::<_, i64>(3)?)));
            }
            buckets
        };
        let daily = match start_date {
            Some(mut cursor) => {
                let mut buckets = buckets;
                let mut daily = Vec::new();
                while cursor <= today {
                    let date = cursor.format("%Y-%m-%d").to_string();
                    let (sessions, segments, chars) = buckets.remove(&date).unwrap_or_default();
                    daily.push(DailyUsage { date, sessions, segments, chars });
                    cursor += Duration::days(1);
                }
                daily
            }
            None => buckets.into_iter().map(|(date, (sessions, segments, chars))| DailyUsage { date, sessions, segments, chars }).collect(),
        };
        Ok(UsageStats {
            total_sessions: to_u32(total_sessions), total_segments: to_u32(segments), total_chars: to_u32(chars), total_duration_ms: duration_ms,
            avg_latency_ms: if segments > 0 { to_u32(latency_sum / segments) } else { 0 }, p95_latency_ms, failed_segments: to_u32(failed), daily,
        })
    } pub fn session_diagnostics(&self, session_id: i64) -> AppResult<SessionDiagnostics> {
        let conn = self.lock()?; require_session(&conn, session_id)?;
        let (count, failed, latency_sum, duration_ms, max_latency): (i64, i64, i64, i64, i64) = conn.query_row(
            "SELECT COUNT(*), COALESCE(SUM(CASE WHEN translated IS NULL AND translation_skipped = 0 THEN 1 ELSE 0 END), 0), COALESCE(SUM(latency_ms), 0), COALESCE(SUM(duration_ms), 0), COALESCE(MAX(latency_ms), 0) FROM segments WHERE session_id = ?1",
            params![session_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?)),
        )?;
        let mut stmt = conn.prepare("SELECT DISTINCT detected_lang FROM segments WHERE session_id = ?1 AND detected_lang IS NOT NULL AND detected_lang <> '' ORDER BY detected_lang ASC")?;
        let detected_languages = stmt.query_map(params![session_id], |row| row.get::<_, String>(0))?.collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(SessionDiagnostics {
            session_id, segment_count: to_u32(count), failed_count: to_u32(failed), avg_latency_ms: if count > 0 { to_u32(latency_sum / count) } else { 0 },
            p50_latency_ms: latency_percentile(&conn, session_id, count, 50)?, p95_latency_ms: latency_percentile(&conn, session_id, count, 95)?,
            max_latency_ms: to_u32(max_latency), duration_ms, detected_languages,
        })
    }
}

fn table_has_column(conn: &Connection, table: &str, column: &str) -> AppResult<bool> {
    let mut stmt = conn.prepare(&format!("PRAGMA table_info({table})"))?;
    let mut rows = stmt.query([])?;
    while let Some(row) = rows.next()? { if row.get::<_, String>(1)? == column { return Ok(true); } }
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
fn session_with_segments(conn: &Connection, session_id: i64) -> AppResult<(SessionSummary, Vec<SubtitleSegment>)> {
    let session = conn.query_row(&format!("{SESSION_SELECT} {SESSION_FROM} WHERE s.id = ?1"), params![session_id], session_summary_from_row).optional()?.ok_or_else(|| not_found("会话", session_id))?;
    Ok((session, query_segments(conn, session_id)?))
}
fn query_segments(conn: &Connection, session_id: i64) -> AppResult<Vec<SubtitleSegment>> {
    let mut stmt = conn.prepare(&format!("SELECT {SEGMENT_COLUMNS} FROM segments WHERE session_id = ?1 ORDER BY id ASC"))?;
    let rows = stmt.query_map(params![session_id], segment_from_row)?.collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}
fn segment_from_row(row: &Row<'_>) -> rusqlite::Result<SubtitleSegment> {
    let extra_raw: String = row.get(11)?;
    Ok(SubtitleSegment {
        id: row.get(0)?, session_id: row.get(1)?, ts_ms: row.get(2)?, original: row.get(3)?, translated: row.get(4)?, translated_secondary: row.get(5)?,
        detected_lang: row.get(6)?, target_lang: row.get(7)?, speaker: row.get(8)?, duration_ms: row.get(9)?, latency_ms: row.get(10)?,
        translated_extra: parse_translated_extra(&extra_raw), edited: row.get::<_, i64>(12)? != 0, translation_skipped: row.get::<_, i64>(13)? != 0,
        asr_ms: to_u32(row.get::<_, i64>(14)?), translate_ms: to_u32(row.get::<_, i64>(15)?),
    })
}
fn session_summary_from_row(row: &Row<'_>) -> rusqlite::Result<SessionSummary> {
    let tags_raw: String = row.get(9)?;
    Ok(SessionSummary {
        id: row.get(0)?, started_at: row.get(1)?, ended_at: row.get(2)?, source_lang: row.get(3)?, target_lang: row.get(4)?, title: row.get(5)?,
        favorite: row.get::<_, i64>(6)? != 0, segment_count: u32::try_from(row.get::<_, i64>(7)?).unwrap_or(u32::MAX), preview: row.get(8)?,
        tags: parse_translated_extra(&tags_raw), summary: row.get(10)?,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    fn open_store(dir: &tempfile::TempDir) -> SqliteHistoryStore { SqliteHistoryStore::open(&dir.path().join("shio.db"), None).unwrap() }
    fn seg<'a>(ts_ms: i64, original: &'a str, translated: Option<&'a str>) -> NewSegment<'a> {
        NewSegment { ts_ms, original, translated, translated_secondary: None, detected_lang: Some("en"), target_lang: Some("zh-CN"), speaker: None, duration_ms: 500, latency_ms: 100, translated_extra: &[], edited: false, translation_skipped: false, asr_ms: 0, translate_ms: 0 }
    }
    #[test]
    fn sessions_segments_titles_and_cleanup() {
        let dir = tempfile::tempdir().unwrap();
        let store = open_store(&dir);
        let ids: Vec<i64> = (0..3).map(|_| { let id = store.create_session("auto", "zh-CN").unwrap(); store.end_session(id).unwrap(); id }).collect();
        let page = store.list_sessions_page_filtered(2, 1, &HistoryFilter::default()).unwrap();
        assert_eq!((store.list_sessions().unwrap().len(), page.total, page.items.iter().map(|s| s.id).collect::<Vec<_>>()), (3, 3, vec![ids[1], ids[0]]));
        let id = store.create_session("en", "zh-CN").unwrap();
        let first = store.add_segment(id, NewSegment { ts_ms: 1_000, original: "hello", translated: Some("你好"), translated_secondary: Some("こんにちは"), detected_lang: Some("en"), target_lang: Some("zh-CN"), speaker: Some("说话人 1"), duration_ms: 1200, latency_ms: 340, translated_extra: &[], edited: false, translation_skipped: false, asr_ms: 0, translate_ms: 0 }).unwrap();
        let (second, third) = (store.add_segment(id, seg(2_000, "world", None)).unwrap(), store.add_segment(id, seg(3_000, "three", None)).unwrap());
        let head = &store.session_segments(id).unwrap()[0];
        assert_eq!((head.id, head.translated_secondary.as_deref(), head.speaker.as_deref(), store.list_sessions().unwrap()[0].segment_count, store.session_segments_page(id, 1, 1).unwrap()[0].original.as_str(), store.failed_segments(id).unwrap().iter().map(|s| s.id).collect::<Vec<_>>(), store.previous_segments(id, third, 2).unwrap().iter().map(|s| s.id).collect::<Vec<_>>()), (first, Some("こんにちは"), Some("说话人 1"), 3, "world", vec![second, third], vec![first, second]));
        store.update_segment_translation_full(third, Some("三"), Some("three-alt"), &["extra".into()]).unwrap();
        let updated = store.update_segment(third, Some("three!"), Some(Some("  ")), None, None).unwrap();
        assert_eq!((updated.original.as_str(), updated.translated.is_none(), updated.translated_secondary.as_deref(), updated.translated_extra.clone(), updated.edited), ("three!", true, Some("three-alt"), vec!["extra".to_string()], true));
        store.delete_segment(second).unwrap();
        store.set_session_favorite(id, true).unwrap();
        store.delete_session(id).unwrap();
        assert!(store.session_segments(id).unwrap().is_empty() && matches!(store.end_session(9999), Err(AppError::NotFound(_))));
        let renamed = store.create_session("en", "zh-CN").unwrap();
        store.rename_session(renamed, Some("  产品会议  ")).unwrap();
        assert_eq!((store.list_sessions().unwrap().into_iter().find(|s| s.id == renamed).unwrap().title.as_deref(), store.rename_session(renamed, Some(&"标".repeat(81))).is_err(), auto_title("  hello   world\tfoo  ", None).as_deref(), auto_title("original line", Some("译文一行\n译文二行")).as_deref(), auto_title(&"字".repeat(33), None)), (Some("产品会议"), true, Some("hello world foo"), Some("译文一行"), Some(format!("{}…", "字".repeat(32)))));
        let auto = store.create_session("en", "zh-CN").unwrap();
        store.add_segment(auto, seg(1_000, "original line", Some("  第一行  \n第二行"))).unwrap();
        store.add_segment(auto, seg(2_000, "second", Some("第二段译文"))).unwrap();
        store.end_stale_sessions().unwrap();
        let old = (Local::now() - Duration::days(60)).to_rfc3339_opts(SecondsFormat::Secs, false);
        store.lock().unwrap().execute("UPDATE sessions SET started_at = ?1 WHERE id = ?2", params![old, ids[0]]).unwrap();
        assert_eq!((store.list_sessions().unwrap().into_iter().find(|s| s.id == auto).unwrap().title.as_deref(), store.last_open_session().unwrap().is_none(), store.prune(30, 0).unwrap(), store.prune(0, 0).unwrap()), (Some("第一行"), true, 1, 0));
        store.clear_all().unwrap();
        assert!(store.list_sessions().unwrap().is_empty() && store.lock().unwrap().query_row("SELECT COUNT(*) FROM segments_fts", [], |row| row.get::<_, i64>(0)).unwrap() == 0);
    }
    #[test]
    fn migration_stats_and_encrypted_export() {
        let dir = tempfile::tempdir().unwrap();
        Connection::open(dir.path().join("shio.db")).unwrap().execute_batch("CREATE TABLE sessions (id INTEGER PRIMARY KEY AUTOINCREMENT, started_at TEXT NOT NULL, ended_at TEXT, source_lang TEXT NOT NULL, target_lang TEXT NOT NULL, title TEXT); CREATE TABLE segments (id INTEGER PRIMARY KEY AUTOINCREMENT, session_id INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE, ts_ms INTEGER NOT NULL, original TEXT NOT NULL, translated TEXT, detected_lang TEXT, duration_ms INTEGER NOT NULL, latency_ms INTEGER NOT NULL); INSERT INTO sessions (id, started_at, source_lang, target_lang) VALUES (1, '2026-01-01T00:00:00+00:00', 'auto', 'zh-CN'); INSERT INTO segments (id, session_id, ts_ms, original, translated, duration_ms, latency_ms) VALUES (7, 1, 1000, 'legacy transcript line', '遗留记录', 500, 10);").unwrap();
        let store = open_store(&dir);
        let session = store.list_sessions().unwrap().remove(0);
        let user_version: i64 = store.lock().unwrap().query_row("PRAGMA user_version", [], |row| row.get(0)).unwrap();
        assert_eq!((user_version, session.favorite, session.tags.len(), store.segment(7).unwrap().original.as_str(), store.search_sessions_filtered("transcript", &HistoryFilter::default()).unwrap()[0].matches[0].id), (SCHEMA_VERSION, false, 0, "legacy transcript line", 7));
        assert!(store.lock().unwrap().query_row::<Option<String>, _, _>("SELECT sync_id FROM sessions WHERE id = 1", [], |row| row.get(0)).unwrap().is_some_and(|value| !value.is_empty()));
        let stats_dir = tempfile::tempdir().unwrap();
        let store = open_store(&stats_dir);
        let session = store.create_session("en", "zh-CN").unwrap();
        store.end_session(session).unwrap();
        store.add_segment(session, seg(1_000, "hello", Some("你好"))).unwrap();
        store.add_segment(session, seg(2_000, "world", None)).unwrap();
        let (stats, diag) = (store.usage_stats(7).unwrap(), store.session_diagnostics(session).unwrap());
        assert_eq!((stats.total_sessions, stats.total_segments, stats.total_chars, stats.total_duration_ms, stats.avg_latency_ms, stats.p95_latency_ms, stats.failed_segments, stats.daily.len(), stats.daily.last().unwrap().chars), (1, 2, 12, 1_000, 100, 100, 1, 7, 12));
        assert_eq!((diag.segment_count, diag.failed_count, diag.avg_latency_ms, diag.p50_latency_ms, diag.p95_latency_ms, diag.max_latency_ms, diag.duration_ms, diag.detected_languages.clone()), (2, 1, 100, 100, 100, 100, 1_000, vec!["en".to_string()]));
        let (plain, encrypted, roundtrip) = (stats_dir.path().join("plain.db"), stats_dir.path().join("encrypted.db"), stats_dir.path().join("roundtrip.db"));
        let key = "0123456789abcdef".repeat(4);
        {
            let store = SqliteHistoryStore::open(&plain, None).unwrap();
            let id = store.create_session("en", "zh-CN").unwrap();
            store.add_segment(id, seg(1_000, "secret hello", Some("秘密你好"))).unwrap();
        }
        export_database(&plain, None, &encrypted, Some(&key)).unwrap();
        assert!(open_connection(&encrypted, None).unwrap().query_row("SELECT COUNT(*) FROM sessions", [], |row| row.get::<_, i64>(0)).is_err() && open_connection(&encrypted, Some(&"f".repeat(64))).unwrap().query_row("SELECT COUNT(*) FROM sessions", [], |row| row.get::<_, i64>(0)).is_err());
        export_database(&encrypted, Some(&key), &roundtrip, None).unwrap();
        assert_eq!(SqliteHistoryStore::open(&roundtrip, None).unwrap().session_segments(1).unwrap()[0].original, "secret hello");
        assert!(matches!(open_connection(&roundtrip, Some("bad-key")), Err(AppError::Storage(_))) && validate_db_key(&"a".repeat(64)).is_ok() && validate_db_key("not-hex").is_err());
    }
}

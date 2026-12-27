//! SQLite 历史存储：会话与字幕段的增删查、搜索、分页、统计、清理、多格式导出、标签/书签/声纹/用量与同步。
use crate::domain::error::{AppError, AppResult};
use crate::domain::stats::{
    DailyUsage, ExportVariant, GlossaryCandidate, HistoryFilter, SessionDiagnostics, SessionPage, SyncConflict, SyncResult,
    TranslationMemoryEntry, UsageReport, UsageStats, VoiceprintInfo,
};
use crate::domain::subtitle::{Bookmark, NewSegment, SessionSearchResult, SessionSummary, SubtitleSegment};
use crate::paths;
use crate::storage::sync::SyncBundle;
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
pub struct RuntimeCounters {
    pub dropped: u64,
    pub retries: u64,
    pub reconnects: u64,
    pub fallbacks: u64,
    pub failures: u64,
    pub last_provider: Option<String>,
}
pub trait HistoryStore: Send + Sync {
    fn create_session(&self, source_lang: &str, target_lang: &str) -> AppResult<i64>;
    fn end_session(&self, session_id: i64) -> AppResult<()>;
    fn add_segment(&self, session_id: i64, seg: NewSegment<'_>) -> AppResult<i64>;
    fn list_sessions(&self) -> AppResult<Vec<SessionSummary>>;
    fn list_sessions_page(&self, limit: u32, offset: u32) -> AppResult<SessionPage>;
    fn list_sessions_page_filtered(&self, limit: u32, offset: u32, filter: &HistoryFilter) -> AppResult<SessionPage>;
    fn session_segments(&self, session_id: i64) -> AppResult<Vec<SubtitleSegment>>;
    fn session_segments_page(&self, session_id: i64, limit: u32, offset: u32) -> AppResult<Vec<SubtitleSegment>>;
    fn segment(&self, segment_id: i64) -> AppResult<SubtitleSegment>;
    fn previous_segments(&self, session_id: i64, before_segment_id: i64, limit: u32) -> AppResult<Vec<SubtitleSegment>>;
    fn update_segment_translation(&self, segment_id: i64, translated: Option<&str>, translated_secondary: Option<&str>) -> AppResult<()>;
    fn update_segment_translation_full(&self, segment_id: i64, translated: Option<&str>, translated_secondary: Option<&str>, translated_extra: &[String]) -> AppResult<()>;
    fn update_segment(
        &self,
        segment_id: i64,
        original: Option<&str>,
        translated: Option<Option<&str>>,
        translated_secondary: Option<Option<&str>>,
        translated_extra: Option<&[String]>,
    ) -> AppResult<SubtitleSegment>;
    fn delete_session(&self, session_id: i64) -> AppResult<()>;
    fn set_session_favorite(&self, session_id: i64, favorite: bool) -> AppResult<()>;
    fn delete_segment(&self, segment_id: i64) -> AppResult<()>;
    fn clear_all(&self) -> AppResult<()>;
    fn session_markdown(&self, session_id: i64) -> AppResult<String>;
    fn session_srt(&self, session_id: i64) -> AppResult<String>;
    fn session_vtt(&self, session_id: i64) -> AppResult<String>;
    fn session_export(
        &self,
        session_id: i64,
        format: ExportFormat,
        variant: ExportVariant,
        start_ms: Option<i64>,
        end_ms: Option<i64>,
    ) -> AppResult<String>;
    fn rename_session(&self, session_id: i64, title: Option<&str>) -> AppResult<()>;
    fn set_session_summary(&self, session_id: i64, summary: Option<&str>) -> AppResult<()>;
    fn search_sessions(&self, query: &str) -> AppResult<Vec<SessionSearchResult>>;
    fn search_sessions_filtered(&self, query: &str, filter: &HistoryFilter) -> AppResult<Vec<SessionSearchResult>>;
    fn end_stale_sessions(&self) -> AppResult<()>;
    fn last_open_session(&self) -> AppResult<Option<SessionSummary>>;
    fn failed_segments(&self, session_id: i64) -> AppResult<Vec<SubtitleSegment>>;
    fn prune(&self, retention_days: u32, max_sessions: u32) -> AppResult<u32>;
    fn usage_stats(&self, days: u32) -> AppResult<UsageStats>;
    fn session_diagnostics(&self, session_id: i64) -> AppResult<SessionDiagnostics>;
    fn set_segment_embedding(&self, segment_id: i64, embedding: &[f32]) -> AppResult<()>;
    fn match_voiceprint(&self, embedding: &[f32], threshold: f32) -> AppResult<Option<String>>;
    fn record_usage(
        &self,
        provider: &str,
        chars: u64,
        tokens_in: Option<u32>,
        tokens_out: Option<u32>,
        latency_ms: u32,
        success: bool,
    ) -> AppResult<()>;
    fn usage_report(&self, days: u32, price_in_per_million: f32, price_out_per_million: f32) -> AppResult<UsageReport>;
    fn load_runtime_counters(&self) -> AppResult<RuntimeCounters>;
    fn save_runtime_counters(&self, counters: &RuntimeCounters) -> AppResult<()>;
    fn list_tags(&self) -> AppResult<Vec<String>>;
    fn set_session_tags(&self, session_id: i64, tags: &[String]) -> AppResult<Vec<String>>;
    fn list_bookmarks(&self, session_id: i64) -> AppResult<Vec<Bookmark>>;
    fn add_bookmark(&self, session_id: i64, ts_ms: i64, label: &str) -> AppResult<Bookmark>;
    fn delete_bookmark(&self, bookmark_id: i64) -> AppResult<()>;
    fn rename_speaker(&self, session_id: i64, from: &str, to: &str) -> AppResult<u32>;
    fn list_voiceprints(&self) -> AppResult<Vec<VoiceprintInfo>>;
    fn register_voiceprint(&self, name: &str, segment_id: i64) -> AppResult<VoiceprintInfo>;
    fn delete_voiceprint(&self, id: i64) -> AppResult<()>;
    fn glossary_candidates(&self, session_id: Option<i64>, limit: Option<u32>) -> AppResult<Vec<GlossaryCandidate>>;
    fn merge_sessions(&self, ids: &[i64], title: Option<&str>) -> AppResult<i64>;
    fn split_session(&self, session_id: i64, at_segment_id: i64) -> AppResult<i64>;
    fn import_subtitles(&self, format: &str, content: &str) -> AppResult<i64>;
    fn sync_bundle(&self) -> AppResult<SyncBundle>;
    fn sync_apply(&self, bundle: &SyncBundle) -> AppResult<SyncResult>;
    fn delete_sessions(&self, ids: &[i64]) -> AppResult<u32>;
    fn delete_segments(&self, ids: &[i64]) -> AppResult<u32>;
    fn set_sessions_tags(&self, ids: &[i64], tags: &[String]) -> AppResult<u32>;
    fn replace_in_session(&self, session_id: i64, query: &str, replacement: &str, fields: &str) -> AppResult<u32>;
    fn update_segment_speaker(&self, segment_id: i64, speaker: Option<&str>) -> AppResult<SubtitleSegment>;
    fn remember_translation(&self, source: &str, target_lang: &str, translated: &str) -> AppResult<()>;
    fn lookup_translation_memory(&self, source: &str, target_lang: &str) -> AppResult<Option<String>>;
    fn list_translation_memory(&self) -> AppResult<Vec<TranslationMemoryEntry>>;
    fn delete_translation_memory(&self, id: i64) -> AppResult<()>;
    fn clear_translation_memory(&self) -> AppResult<u32>;
    fn mark_session_ephemeral(&self, session_id: i64) -> AppResult<()>;
    fn purge_ephemeral_sessions(&self) -> AppResult<u32>;
}
pub struct SqliteHistoryStore {
    conn: Mutex<Connection>,
}
impl SqliteHistoryStore {
    pub fn open(path: &Path, key: Option<&str>) -> AppResult<Self> {
        if let Some(parent) = path.parent().filter(|p| !p.as_os_str().is_empty()) {
            fs::create_dir_all(parent)?;
        }
        let conn = open_connection(path, key)?;
        conn.execute_batch(
            "PRAGMA foreign_keys = ON;
             PRAGMA journal_mode = WAL;
             CREATE TABLE IF NOT EXISTS sessions (id INTEGER PRIMARY KEY AUTOINCREMENT, started_at TEXT NOT NULL, ended_at TEXT, source_lang TEXT NOT NULL, target_lang TEXT NOT NULL, title TEXT, favorite INTEGER NOT NULL DEFAULT 0, tags TEXT NOT NULL DEFAULT '[]', summary TEXT, sync_id TEXT, ephemeral INTEGER NOT NULL DEFAULT 0);
             CREATE TABLE IF NOT EXISTS segments (id INTEGER PRIMARY KEY AUTOINCREMENT, session_id INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE, ts_ms INTEGER NOT NULL, original TEXT NOT NULL, translated TEXT, translated_secondary TEXT, detected_lang TEXT, target_lang TEXT, speaker TEXT, duration_ms INTEGER NOT NULL, latency_ms INTEGER NOT NULL, translated_extra TEXT NOT NULL DEFAULT '[]', edited INTEGER NOT NULL DEFAULT 0, translation_skipped INTEGER NOT NULL DEFAULT 0, asr_ms INTEGER NOT NULL DEFAULT 0, translate_ms INTEGER NOT NULL DEFAULT 0, speaker_embedding BLOB);
             CREATE INDEX IF NOT EXISTS idx_segments_session ON segments(session_id);
             CREATE TABLE IF NOT EXISTS session_tags (session_id INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE, tag TEXT NOT NULL, PRIMARY KEY (session_id, tag));
             CREATE INDEX IF NOT EXISTS idx_session_tags_tag ON session_tags(tag);
             CREATE TABLE IF NOT EXISTS session_bookmarks (id INTEGER PRIMARY KEY AUTOINCREMENT, session_id INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE, ts_ms INTEGER NOT NULL, label TEXT NOT NULL, created_at TEXT NOT NULL);
             CREATE INDEX IF NOT EXISTS idx_session_bookmarks_session ON session_bookmarks(session_id);
             CREATE TABLE IF NOT EXISTS voiceprints (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, embedding BLOB NOT NULL, created_at TEXT NOT NULL);
             CREATE TABLE IF NOT EXISTS usage_events (id INTEGER PRIMARY KEY AUTOINCREMENT, ts TEXT NOT NULL, provider TEXT NOT NULL, chars INTEGER NOT NULL, tokens_in INTEGER, tokens_out INTEGER, latency_ms INTEGER NOT NULL, success INTEGER NOT NULL);
             CREATE INDEX IF NOT EXISTS idx_usage_events_ts ON usage_events(ts);
             CREATE TABLE IF NOT EXISTS runtime_counters (key TEXT PRIMARY KEY, value TEXT NOT NULL);
             CREATE TABLE IF NOT EXISTS translation_memory (id INTEGER PRIMARY KEY AUTOINCREMENT, source TEXT NOT NULL, target_lang TEXT NOT NULL, translated TEXT NOT NULL, updated_at TEXT NOT NULL, UNIQUE(source, target_lang));
             CREATE VIRTUAL TABLE IF NOT EXISTS segments_fts USING fts5(original, translated, tokenize = 'trigram');
             CREATE TRIGGER IF NOT EXISTS segments_fts_ai AFTER INSERT ON segments BEGIN INSERT INTO segments_fts(rowid, original, translated) VALUES (new.id, new.original, COALESCE(new.translated, '')); END;
             CREATE TRIGGER IF NOT EXISTS segments_fts_ad AFTER DELETE ON segments BEGIN DELETE FROM segments_fts WHERE rowid = old.id; END;
             CREATE TRIGGER IF NOT EXISTS segments_fts_au AFTER UPDATE OF original, translated ON segments BEGIN DELETE FROM segments_fts WHERE rowid = old.id; INSERT INTO segments_fts(rowid, original, translated) VALUES (new.id, new.original, COALESCE(new.translated, '')); END;
             CREATE VIRTUAL TABLE IF NOT EXISTS segments_fts_bi USING fts5(bigrams, tokenize = 'unicode61');",
        )?;
        if !table_has_column(&conn, "sessions", "favorite")? {
            conn.execute_batch("ALTER TABLE sessions ADD COLUMN favorite INTEGER NOT NULL DEFAULT 0;")?;
        }
        for (column, ddl) in [("tags", "TEXT NOT NULL DEFAULT '[]'"), ("summary", "TEXT"), ("sync_id", "TEXT"), ("ephemeral", "INTEGER NOT NULL DEFAULT 0")] {
            if !table_has_column(&conn, "sessions", column)? {
                conn.execute_batch(&format!("ALTER TABLE sessions ADD COLUMN {column} {ddl};"))?;
            }
        }
        for (column, ddl) in [
            ("translated_secondary", "TEXT"),
            ("target_lang", "TEXT"),
            ("speaker", "TEXT"),
            ("translated_extra", "TEXT NOT NULL DEFAULT '[]'"),
            ("edited", "INTEGER NOT NULL DEFAULT 0"),
            ("translation_skipped", "INTEGER NOT NULL DEFAULT 0"),
            ("asr_ms", "INTEGER NOT NULL DEFAULT 0"),
            ("translate_ms", "INTEGER NOT NULL DEFAULT 0"),
            ("speaker_embedding", "BLOB"),
        ] {
            if !table_has_column(&conn, "segments", column)? {
                conn.execute_batch(&format!("ALTER TABLE segments ADD COLUMN {column} {ddl};"))?;
            }
        }
        conn.execute_batch(&bigram_trigger_sql())?;
        conn.execute_batch("CREATE UNIQUE INDEX IF NOT EXISTS idx_sessions_sync_id ON sessions(sync_id);")?;
        let user_version: i64 = conn.query_row("PRAGMA user_version", [], |row| row.get(0))?;
        if user_version < SCHEMA_VERSION {
            conn.execute_batch(&format!(
                "DELETE FROM segments_fts; INSERT INTO segments_fts(rowid, original, translated) SELECT id, original, COALESCE(translated, '') FROM segments; DELETE FROM segments_fts_bi; {} PRAGMA user_version = {SCHEMA_VERSION};",
                bigram_rebuild_sql()
            ))?;
        }
        backfill_sync_ids(&conn)?;
        Ok(Self { conn: Mutex::new(conn) })
    }
    fn lock(&self) -> AppResult<MutexGuard<'_, Connection>> {
        self.conn.lock().map_err(|_| AppError::Storage("历史数据库连接锁已失效".into()))
    }
    fn load_session(&self, session_id: i64) -> AppResult<(SessionSummary, Vec<SubtitleSegment>)> {
        let conn = self.lock()?;
        session_with_segments(&conn, session_id)
    }
}
/// 打开数据库连接；`key` 为 64 位十六进制原始密钥（SQLCipher），必须在其它语句之前应用。
pub fn open_connection(path: &Path, key: Option<&str>) -> AppResult<Connection> {
    if let Some(key) = key {
        validate_db_key(key)?;
    }
    let conn = Connection::open(path)?;
    apply_key(&conn, key)?;
    Ok(conn)
}
pub fn apply_key(conn: &Connection, key: Option<&str>) -> AppResult<()> {
    let Some(key) = key else {
        return Ok(());
    };
    let hex = validate_db_key(key)?;
    conn.execute_batch(&format!("PRAGMA key = \"x'{hex}'\";"))?;
    Ok(())
}
pub fn validate_db_key(key: &str) -> AppResult<&str> {
    let key = key.trim();
    if key.len() != 64 || !key.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(AppError::Storage("数据库密钥格式无效，应为 64 位十六进制字符串".into()));
    }
    Ok(key)
}
/// 将 `source` 导出到 `target`（可跨加密/明文），使用 SQLCipher 的 `sqlcipher_export` 保证 WAL 中的数据完整。
pub fn export_database(source: &Path, source_key: Option<&str>, target: &Path, target_key: Option<&str>) -> AppResult<()> {
    remove_database_files(target);
    let conn = open_connection(source, source_key)?;
    let target_path = target.to_string_lossy().replace('\'', "''");
    let key_clause = match target_key {
        Some(key) => format!("\"x'{}'\"", validate_db_key(key)?),
        None => "''".to_string(),
    };
    conn.execute_batch(&format!(
        "ATTACH DATABASE '{target_path}' AS target KEY {key_clause}; SELECT sqlcipher_export('target'); DETACH DATABASE target;"
    ))?;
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
fn db_sidecar(path: &Path, suffix: &str) -> PathBuf {
    let mut name = path.as_os_str().to_os_string();
    name.push(suffix);
    PathBuf::from(name)
}
const FTS_BIGRAM_QUERY_CHARS: usize = 2;
const SCHEMA_VERSION: i64 = 2;
const AUTO_TITLE_MAX_CHARS: usize = 32;
const SEGMENT_COLUMNS: &str = "id, session_id, ts_ms, original, translated, translated_secondary, detected_lang, target_lang, speaker, duration_ms, latency_ms, translated_extra, edited, translation_skipped, asr_ms, translate_ms";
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
    format!(
        "COALESCE((WITH RECURSIVE src(pos, ch) AS (SELECT 1, substr({text_expr}, 1, 1) UNION ALL SELECT pos + 1, substr({text_expr}, pos + 1, 1) FROM src WHERE pos < length({text_expr})) SELECT group_concat(ch || COALESCE((SELECT s2.ch FROM src s2 WHERE s2.pos = src.pos + 1), ''), ' ') FROM src WHERE pos < (SELECT MAX(pos) FROM src)), '')"
    )
}
fn bigram_trigger_sql() -> String {
    let expr = bigram_expr("COALESCE(new.original, '') || ' ' || COALESCE(new.translated, '')");
    format!(
        "CREATE TRIGGER IF NOT EXISTS segments_fts_bi_ai AFTER INSERT ON segments BEGIN INSERT INTO segments_fts_bi(rowid, bigrams) VALUES (new.id, {expr}); END;
         CREATE TRIGGER IF NOT EXISTS segments_fts_bi_ad AFTER DELETE ON segments BEGIN DELETE FROM segments_fts_bi WHERE rowid = old.id; END;
         CREATE TRIGGER IF NOT EXISTS segments_fts_bi_au AFTER UPDATE OF original, translated ON segments BEGIN DELETE FROM segments_fts_bi WHERE rowid = old.id; INSERT INTO segments_fts_bi(rowid, bigrams) VALUES (new.id, {expr}); END;"
    )
}
fn bigram_rebuild_sql() -> String {
    let expr = bigram_expr("COALESCE(original, '') || ' ' || COALESCE(translated, '')");
    format!("INSERT INTO segments_fts_bi(rowid, bigrams) SELECT id, {expr} FROM segments;")
}
fn backfill_sync_ids(conn: &Connection) -> AppResult<()> {
    let ids: Vec<i64> = {
        let mut stmt = conn.prepare("SELECT id FROM sessions WHERE sync_id IS NULL OR sync_id = ''")?;
        let rows = stmt.query_map([], |row| row.get(0))?.collect::<rusqlite::Result<Vec<_>>>()?;
        rows
    };
    for id in ids {
        conn.execute("UPDATE sessions SET sync_id = ?1 WHERE id = ?2", params![Uuid::new_v4().to_string(), id])?;
    }
    Ok(())
}
fn parse_translated_extra(raw: &str) -> Vec<String> {
    serde_json::from_str::<Vec<String>>(raw).unwrap_or_default()
}
fn translated_extra_json(extra: &[String]) -> String {
    serde_json::to_string(extra).unwrap_or_else(|_| "[]".into())
}

fn session_exists(conn: &Connection, session_id: i64) -> AppResult<bool> {
    Ok(conn.query_row("SELECT EXISTS(SELECT 1 FROM sessions WHERE id = ?1)", params![session_id], |row| row.get::<_, bool>(0))?)
}
fn require_session(conn: &Connection, session_id: i64) -> AppResult<()> {
    if session_exists(conn, session_id)? {
        Ok(())
    } else {
        Err(not_found("会话", session_id))
    }
}
fn not_found(kind: &str, id: i64) -> AppError {
    AppError::NotFound(format!("{kind}不存在：{id}"))
}
fn now_rfc3339() -> String {
    Local::now().to_rfc3339_opts(SecondsFormat::Secs, false)
}
fn to_u32(value: i64) -> u32 {
    u32::try_from(value.max(0)).unwrap_or(u32::MAX)
}
fn execute_existing<P: rusqlite::Params>(conn: &Connection, sql: &str, params: P, kind: &str, id: i64) -> AppResult<()> {
    if conn.execute(sql, params)? == 0 {
        Err(not_found(kind, id))
    } else {
        Ok(())
    }
}
fn audio_file_path(session_id: i64) -> PathBuf {
    paths::audio_dir().join(format!("session-{session_id}.wav"))
}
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
        Err(err) => {
            log::warn!("读取音频目录失败：{err}");
            return;
        }
    };
    for entry in entries.flatten() {
        let name = entry.file_name();
        let name = name.to_string_lossy();
        if name.starts_with("session-") && name.ends_with(".wav") {
            if let Err(err) = fs::remove_file(entry.path()) {
                log::warn!("删除会话音频文件失败（{name}）：{err}");
            }
        }
    }
}
fn percentile_offset(count: i64, pct: i64) -> i64 {
    if count <= 0 {
        return 0;
    }
    (((count * pct + 99) / 100).max(1) - 1).min(count - 1)
}
fn latency_percentile(conn: &Connection, session_id: i64, count: i64, pct: i64) -> AppResult<u32> {
    if count <= 0 {
        return Ok(0);
    }
    let offset = percentile_offset(count, pct);
    let value: Option<i64> =
        conn.query_row("SELECT latency_ms FROM segments WHERE session_id = ?1 ORDER BY latency_ms ASC LIMIT 1 OFFSET ?2", params![session_id, offset], |row| row.get(0)).optional()?;
    Ok(to_u32(value.unwrap_or(0)))
}
impl HistoryStore for SqliteHistoryStore {
    fn create_session(&self, source_lang: &str, target_lang: &str) -> AppResult<i64> {
        let conn = self.lock()?;
        conn.execute(
            "INSERT INTO sessions (started_at, source_lang, target_lang, sync_id) VALUES (?1, ?2, ?3, ?4)",
            params![now_rfc3339(), source_lang, target_lang, Uuid::new_v4().to_string()],
        )?;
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
    fn add_segment(&self, session_id: i64, seg: NewSegment<'_>) -> AppResult<i64> {
        let mut conn = self.lock()?;
        let tx = conn.transaction()?;
        let first_untitled: Option<bool> =
            tx.query_row("SELECT s.title IS NULL AND NOT EXISTS (SELECT 1 FROM segments WHERE session_id = s.id) FROM sessions s WHERE s.id = ?1", params![session_id], |row| row.get(0)).optional()?;
        if first_untitled == Some(true) {
            if let Some(title) = auto_title(seg.original, seg.translated) {
                tx.execute("UPDATE sessions SET title = ?1 WHERE id = ?2 AND title IS NULL", params![title, session_id])?;
            }
        }
        tx.execute(
            "INSERT INTO segments (session_id, ts_ms, original, translated, translated_secondary, detected_lang, target_lang, speaker, duration_ms, latency_ms, translated_extra, edited, translation_skipped, asr_ms, translate_ms) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15)",
            params![
                session_id,
                seg.ts_ms,
                seg.original,
                seg.translated,
                seg.translated_secondary,
                seg.detected_lang,
                seg.target_lang,
                seg.speaker,
                i64::from(seg.duration_ms),
                i64::from(seg.latency_ms),
                translated_extra_json(seg.translated_extra),
                i64::from(seg.edited),
                i64::from(seg.translation_skipped),
                i64::from(seg.asr_ms),
                i64::from(seg.translate_ms),
            ],
        )?;
        let segment_id = tx.last_insert_rowid();
        tx.commit()?;
        Ok(segment_id)
    }
    fn list_sessions(&self) -> AppResult<Vec<SessionSummary>> {
        let conn = self.lock()?;
        let mut stmt = conn.prepare(&format!("{SESSION_SELECT} {SESSION_FROM} WHERE s.ephemeral = 0 ORDER BY s.id DESC"))?;
        let sessions = stmt.query_map([], session_summary_from_row)?.collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(sessions)
    }
    fn list_sessions_page(&self, limit: u32, offset: u32) -> AppResult<SessionPage> {
        self.list_sessions_page_filtered(limit, offset, &HistoryFilter::default())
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
    fn update_segment_translation(&self, segment_id: i64, translated: Option<&str>, translated_secondary: Option<&str>) -> AppResult<()> {
        let conn = self.lock()?;
        execute_existing(
            &conn,
            "UPDATE segments SET translated = ?1, translated_secondary = ?2, translation_skipped = CASE WHEN ?1 IS NOT NULL THEN 0 ELSE translation_skipped END WHERE id = ?3",
            params![translated, translated_secondary, segment_id],
            "字幕段",
            segment_id,
        )
    }
    fn update_segment_translation_full(&self, segment_id: i64, translated: Option<&str>, translated_secondary: Option<&str>, translated_extra: &[String]) -> AppResult<()> {
        let conn = self.lock()?;
        execute_existing(
            &conn,
            "UPDATE segments SET translated = ?1, translated_secondary = ?2, translated_extra = ?3, translation_skipped = CASE WHEN ?1 IS NOT NULL THEN 0 ELSE translation_skipped END WHERE id = ?4",
            params![translated, translated_secondary, translated_extra_json(translated_extra), segment_id],
            "字幕段",
            segment_id,
        )
    }
    fn update_segment(
        &self,
        segment_id: i64,
        original: Option<&str>,
        translated: Option<Option<&str>>,
        translated_secondary: Option<Option<&str>>,
        translated_extra: Option<&[String]>,
    ) -> AppResult<SubtitleSegment> {
        let conn = self.lock()?;
        let current = conn
            .query_row(&format!("SELECT {SEGMENT_COLUMNS} FROM segments WHERE id = ?1"), params![segment_id], segment_from_row)
            .optional()?
            .ok_or_else(|| not_found("字幕段", segment_id))?;
        let next_original = match original {
            Some(text) => {
                let trimmed = text.trim();
                if trimmed.is_empty() {
                    return Err(AppError::Validation("原文不能为空".into()));
                }
                trimmed.to_string()
            }
            None => current.original.clone(),
        };
        let next_translated = match translated {
            None => current.translated.clone(),
            Some(None) => None,
            Some(Some(text)) => Some(text.to_string()).filter(|value| !value.trim().is_empty()),
        };
        let next_secondary = match translated_secondary {
            None => current.translated_secondary.clone(),
            Some(None) => None,
            Some(Some(text)) => Some(text.to_string()).filter(|value| !value.trim().is_empty()),
        };
        let next_extra: Vec<String> = match translated_extra {
            None => current.translated_extra.clone(),
            Some(items) => items.iter().map(|item| item.trim().to_string()).filter(|item| !item.is_empty()).collect(),
        };
        let skipped = if translated.is_some_and(|value| value.is_some_and(|text| !text.trim().is_empty())) { false } else { current.translation_skipped };
        conn.execute(
            "UPDATE segments SET original = ?1, translated = ?2, translated_secondary = ?3, translated_extra = ?4, edited = 1, translation_skipped = ?5 WHERE id = ?6",
            params![next_original, next_translated, next_secondary, translated_extra_json(&next_extra), i64::from(skipped), segment_id],
        )?;
        conn.query_row(&format!("SELECT {SEGMENT_COLUMNS} FROM segments WHERE id = ?1"), params![segment_id], segment_from_row).map_err(Into::into)
    }
    fn delete_session(&self, session_id: i64) -> AppResult<()> {
        self.lock()?.execute("DELETE FROM sessions WHERE id = ?1", params![session_id])?;
        remove_audio_file(session_id);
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
        {
            let mut conn = self.lock()?;
            let tx = conn.transaction()?;
            tx.execute_batch("DELETE FROM segments; DELETE FROM sessions;")?;
            tx.commit()?;
        }
        clear_audio_files();
        Ok(())
    }
    fn session_markdown(&self, session_id: i64) -> AppResult<String> {
        self.session_export(session_id, ExportFormat::Markdown, ExportVariant::Bilingual, None, None)
    }
    fn session_srt(&self, session_id: i64) -> AppResult<String> {
        self.session_export(session_id, ExportFormat::Srt, ExportVariant::Bilingual, None, None)
    }
    fn session_vtt(&self, session_id: i64) -> AppResult<String> {
        self.session_export(session_id, ExportFormat::Vtt, ExportVariant::Bilingual, None, None)
    }
    fn rename_session(&self, session_id: i64, title: Option<&str>) -> AppResult<()> {
        let normalized = title.map(str::trim).filter(|value| !value.is_empty());
        if normalized.is_some_and(|value| value.chars().count() > 80) {
            return Err(AppError::Validation("会话标题不能超过 80 个字符".into()));
        }
        let conn = self.lock()?;
        execute_existing(&conn, "UPDATE sessions SET title = ?1 WHERE id = ?2", params![normalized, session_id], "会话", session_id)
    }
    fn set_session_summary(&self, session_id: i64, summary: Option<&str>) -> AppResult<()> {
        let normalized = summary.map(str::trim).filter(|value| !value.is_empty());
        let conn = self.lock()?;
        execute_existing(&conn, "UPDATE sessions SET summary = ?1 WHERE id = ?2", params![normalized, session_id], "会话", session_id)
    }
    fn search_sessions(&self, query: &str) -> AppResult<Vec<SessionSearchResult>> {
        self.search_sessions_filtered(query, &HistoryFilter::default())
    }
    fn end_stale_sessions(&self) -> AppResult<()> {
        self.lock()?.execute("UPDATE sessions SET ended_at = ?1 WHERE ended_at IS NULL", params![now_rfc3339()])?;
        Ok(())
    }
    fn last_open_session(&self) -> AppResult<Option<SessionSummary>> {
        let conn = self.lock()?;
        let mut stmt = conn.prepare(&format!("{SESSION_SELECT} {SESSION_FROM} WHERE s.ended_at IS NULL AND s.ephemeral = 0 ORDER BY s.id DESC LIMIT 1"))?;
        Ok(stmt.query_row([], session_summary_from_row).optional()?)
    }
    fn failed_segments(&self, session_id: i64) -> AppResult<Vec<SubtitleSegment>> {
        let conn = self.lock()?;
        let mut stmt = conn.prepare(&format!("SELECT {SEGMENT_COLUMNS} FROM segments WHERE session_id = ?1 AND translated IS NULL AND translation_skipped = 0 ORDER BY id ASC"))?;
        let segments = stmt.query_map(params![session_id], segment_from_row)?.collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(segments)
    }
    fn prune(&self, retention_days: u32, max_sessions: u32) -> AppResult<u32> {
        if retention_days == 0 && max_sessions == 0 {
            return Ok(0);
        }
        let mut conn = self.lock()?;
        let rows = {
            let mut stmt = conn.prepare("SELECT id, started_at, favorite, ended_at IS NULL FROM sessions WHERE ephemeral = 0 ORDER BY id DESC")?;
            let rows = stmt.query_map([], |row| Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?, row.get::<_, i64>(2)? != 0, row.get::<_, bool>(3)?)))?.collect::<rusqlite::Result<Vec<_>>>()?;
            rows
        };
        let cutoff_ms = (Local::now() - Duration::days(i64::from(retention_days))).timestamp_millis();
        let mut victims = Vec::new();
        for (rank, (id, started_at, favorite, open)) in rows.iter().enumerate() {
            if *favorite || *open {
                continue;
            }
            let too_old = retention_days > 0 && chrono::DateTime::parse_from_rfc3339(started_at).map(|dt| dt.timestamp_millis() < cutoff_ms).unwrap_or(false);
            let beyond = max_sessions > 0 && rank >= max_sessions as usize;
            if too_old || beyond {
                victims.push(*id);
            }
        }
        if victims.is_empty() {
            return Ok(0);
        }
        let tx = conn.transaction()?;
        for id in &victims {
            tx.execute("DELETE FROM sessions WHERE id = ?1", params![id])?;
        }
        tx.commit()?;
        drop(conn);
        for id in &victims {
            remove_audio_file(*id);
        }
        Ok(to_u32(victims.len() as i64))
    }
    fn usage_stats(&self, days: u32) -> AppResult<UsageStats> {
        let conn = self.lock()?;
        let days = days.min(3650);
        let today = Local::now().date_naive();
        let start_date = (days > 0).then(|| today - Duration::days(i64::from(days) - 1));
        let start_day = start_date.map(|date| date.format("%Y-%m-%d").to_string());
        let (where_clause, date_params) = match &start_day {
            Some(day) => ("WHERE s.ephemeral = 0 AND substr(s.started_at, 1, 10) >= ?1", vec![Value::Text(day.clone())]),
            None => ("WHERE s.ephemeral = 0", Vec::new()),
        };
        let total_sessions: i64 = conn.query_row(&format!("SELECT COUNT(*) FROM sessions s {where_clause}"), params_from_iter(date_params.iter()), |row| row.get(0))?;
        let (segments, chars, duration_ms, latency_sum, failed): (i64, i64, i64, i64, i64) = conn.query_row(
            &format!(
                "SELECT COUNT(*), COALESCE(SUM(LENGTH(seg.original) + COALESCE(LENGTH(seg.translated), 0) + COALESCE(LENGTH(seg.translated_secondary), 0)), 0), COALESCE(SUM(seg.duration_ms), 0), COALESCE(SUM(seg.latency_ms), 0), COALESCE(SUM(CASE WHEN seg.translated IS NULL AND seg.translation_skipped = 0 THEN 1 ELSE 0 END), 0) FROM segments seg JOIN sessions s ON s.id = seg.session_id {where_clause}"
            ),
            params_from_iter(date_params.iter()),
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?)),
        )?;
        let p95_latency_ms = if segments > 0 {
            let offset = percentile_offset(segments, 95);
            let offset_placeholder = if start_day.is_some() { "?2" } else { "?1" };
            let mut p95_params = date_params.clone();
            p95_params.push(Value::Integer(offset));
            conn.query_row(
                &format!("SELECT seg.latency_ms FROM segments seg JOIN sessions s ON s.id = seg.session_id {where_clause} ORDER BY seg.latency_ms ASC LIMIT 1 OFFSET {offset_placeholder}"),
                params_from_iter(p95_params.iter()),
                |row| row.get::<_, i64>(0),
            )
            .optional()?
            .map_or(0, to_u32)
        } else {
            0
        };
        let buckets = {
            let mut stmt = conn.prepare(&format!(
                "SELECT substr(s.started_at, 1, 10) AS day, COUNT(*), COALESCE(SUM(agg.segment_count), 0), COALESCE(SUM(agg.chars), 0) FROM sessions s LEFT JOIN (SELECT session_id, COUNT(*) AS segment_count, COALESCE(SUM(LENGTH(original) + COALESCE(LENGTH(translated), 0) + COALESCE(LENGTH(translated_secondary), 0)), 0) AS chars FROM segments GROUP BY session_id) agg ON agg.session_id = s.id {where_clause} GROUP BY day ORDER BY day ASC"
            ))?;
            let mut buckets = BTreeMap::new();
            let mut rows = stmt.query(params_from_iter(date_params.iter()))?;
            while let Some(row) = rows.next()? {
                let Some(day) = row.get::<_, Option<String>>(0)?.filter(|day| !day.is_empty()) else {
                    continue;
                };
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
            total_sessions: to_u32(total_sessions),
            total_segments: to_u32(segments),
            total_chars: to_u32(chars),
            total_duration_ms: duration_ms,
            avg_latency_ms: if segments > 0 { to_u32(latency_sum / segments) } else { 0 },
            p95_latency_ms,
            failed_segments: to_u32(failed),
            daily,
        })
    }
    fn session_diagnostics(&self, session_id: i64) -> AppResult<SessionDiagnostics> {
        let conn = self.lock()?;
        if !conn.query_row("SELECT EXISTS(SELECT 1 FROM sessions WHERE id = ?1)", params![session_id], |row| row.get::<_, bool>(0))? {
            return Err(not_found("会话", session_id));
        }
        let (count, failed, latency_sum, duration_ms, max_latency): (i64, i64, i64, i64, i64) = conn.query_row(
            "SELECT COUNT(*), COALESCE(SUM(CASE WHEN translated IS NULL AND translation_skipped = 0 THEN 1 ELSE 0 END), 0), COALESCE(SUM(latency_ms), 0), COALESCE(SUM(duration_ms), 0), COALESCE(MAX(latency_ms), 0) FROM segments WHERE session_id = ?1",
            params![session_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?)),
        )?;
        let p50_latency_ms = latency_percentile(&conn, session_id, count, 50)?;
        let p95_latency_ms = latency_percentile(&conn, session_id, count, 95)?;
        let mut stmt = conn.prepare("SELECT DISTINCT detected_lang FROM segments WHERE session_id = ?1 AND detected_lang IS NOT NULL AND detected_lang <> '' ORDER BY detected_lang ASC")?;
        let detected_languages = stmt.query_map(params![session_id], |row| row.get::<_, String>(0))?.collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(SessionDiagnostics {
            session_id,
            segment_count: to_u32(count),
            failed_count: to_u32(failed),
            avg_latency_ms: if count > 0 { to_u32(latency_sum / count) } else { 0 },
            p50_latency_ms,
            p95_latency_ms,
            max_latency_ms: to_u32(max_latency),
            duration_ms,
            detected_languages,
        })
    }
    fn list_sessions_page_filtered(&self, limit: u32, offset: u32, filter: &HistoryFilter) -> AppResult<SessionPage> {
        SqliteHistoryStore::list_sessions_page_filtered(self, limit, offset, filter)
    }
    fn search_sessions_filtered(&self, query: &str, filter: &HistoryFilter) -> AppResult<Vec<SessionSearchResult>> {
        SqliteHistoryStore::search_sessions_filtered(self, query, filter)
    }
    fn delete_sessions(&self, ids: &[i64]) -> AppResult<u32> {
        SqliteHistoryStore::delete_sessions(self, ids)
    }
    fn delete_segments(&self, ids: &[i64]) -> AppResult<u32> {
        SqliteHistoryStore::delete_segments(self, ids)
    }
    fn set_sessions_tags(&self, ids: &[i64], tags: &[String]) -> AppResult<u32> {
        SqliteHistoryStore::set_sessions_tags(self, ids, tags)
    }
    fn replace_in_session(&self, session_id: i64, query: &str, replacement: &str, fields: &str) -> AppResult<u32> {
        SqliteHistoryStore::replace_in_session(self, session_id, query, replacement, fields)
    }
    fn update_segment_speaker(&self, segment_id: i64, speaker: Option<&str>) -> AppResult<SubtitleSegment> {
        SqliteHistoryStore::update_segment_speaker(self, segment_id, speaker)
    }
    fn remember_translation(&self, source: &str, target_lang: &str, translated: &str) -> AppResult<()> {
        SqliteHistoryStore::remember_translation(self, source, target_lang, translated)
    }
    fn lookup_translation_memory(&self, source: &str, target_lang: &str) -> AppResult<Option<String>> {
        SqliteHistoryStore::lookup_translation_memory(self, source, target_lang)
    }
    fn list_translation_memory(&self) -> AppResult<Vec<TranslationMemoryEntry>> {
        SqliteHistoryStore::list_translation_memory(self)
    }
    fn delete_translation_memory(&self, id: i64) -> AppResult<()> {
        SqliteHistoryStore::delete_translation_memory(self, id)
    }
    fn clear_translation_memory(&self) -> AppResult<u32> {
        SqliteHistoryStore::clear_translation_memory(self)
    }
    fn mark_session_ephemeral(&self, session_id: i64) -> AppResult<()> {
        SqliteHistoryStore::mark_session_ephemeral(self, session_id)
    }
    fn purge_ephemeral_sessions(&self) -> AppResult<u32> {
        SqliteHistoryStore::purge_ephemeral_sessions(self)
    }
    fn session_export(&self, session_id: i64, format: ExportFormat, variant: ExportVariant, start_ms: Option<i64>, end_ms: Option<i64>) -> AppResult<String> {
        SqliteHistoryStore::session_export(self, session_id, format, variant, start_ms, end_ms)
    }
    fn list_tags(&self) -> AppResult<Vec<String>> {
        SqliteHistoryStore::list_tags(self)
    }
    fn set_session_tags(&self, session_id: i64, tags: &[String]) -> AppResult<Vec<String>> {
        SqliteHistoryStore::set_session_tags(self, session_id, tags)
    }
    fn list_bookmarks(&self, session_id: i64) -> AppResult<Vec<Bookmark>> {
        SqliteHistoryStore::list_bookmarks(self, session_id)
    }
    fn add_bookmark(&self, session_id: i64, ts_ms: i64, label: &str) -> AppResult<Bookmark> {
        SqliteHistoryStore::add_bookmark(self, session_id, ts_ms, label)
    }
    fn delete_bookmark(&self, bookmark_id: i64) -> AppResult<()> {
        SqliteHistoryStore::delete_bookmark(self, bookmark_id)
    }
    fn rename_speaker(&self, session_id: i64, from: &str, to: &str) -> AppResult<u32> {
        SqliteHistoryStore::rename_speaker(self, session_id, from, to)
    }
    fn set_segment_embedding(&self, segment_id: i64, embedding: &[f32]) -> AppResult<()> {
        SqliteHistoryStore::set_segment_embedding(self, segment_id, embedding)
    }
    fn match_voiceprint(&self, embedding: &[f32], threshold: f32) -> AppResult<Option<String>> {
        SqliteHistoryStore::match_voiceprint(self, embedding, threshold)
    }
    fn list_voiceprints(&self) -> AppResult<Vec<VoiceprintInfo>> {
        SqliteHistoryStore::list_voiceprints(self)
    }
    fn register_voiceprint(&self, name: &str, segment_id: i64) -> AppResult<VoiceprintInfo> {
        SqliteHistoryStore::register_voiceprint(self, name, segment_id)
    }
    fn delete_voiceprint(&self, id: i64) -> AppResult<()> {
        SqliteHistoryStore::delete_voiceprint(self, id)
    }
    fn record_usage(&self, provider: &str, chars: u64, tokens_in: Option<u32>, tokens_out: Option<u32>, latency_ms: u32, success: bool) -> AppResult<()> {
        SqliteHistoryStore::record_usage(self, provider, chars, tokens_in, tokens_out, latency_ms, success)
    }
    fn usage_report(&self, days: u32, price_in_per_million: f32, price_out_per_million: f32) -> AppResult<UsageReport> {
        SqliteHistoryStore::usage_report(self, days, price_in_per_million, price_out_per_million)
    }
    fn load_runtime_counters(&self) -> AppResult<RuntimeCounters> {
        SqliteHistoryStore::load_runtime_counters(self)
    }
    fn save_runtime_counters(&self, counters: &RuntimeCounters) -> AppResult<()> {
        SqliteHistoryStore::save_runtime_counters(self, counters)
    }
    fn glossary_candidates(&self, session_id: Option<i64>, limit: Option<u32>) -> AppResult<Vec<GlossaryCandidate>> {
        SqliteHistoryStore::glossary_candidates(self, session_id, limit)
    }
    fn merge_sessions(&self, ids: &[i64], title: Option<&str>) -> AppResult<i64> {
        SqliteHistoryStore::merge_sessions(self, ids, title)
    }
    fn split_session(&self, session_id: i64, at_segment_id: i64) -> AppResult<i64> {
        SqliteHistoryStore::split_session(self, session_id, at_segment_id)
    }
    fn import_subtitles(&self, format: &str, content: &str) -> AppResult<i64> {
        SqliteHistoryStore::import_subtitles(self, format, content)
    }
    fn sync_bundle(&self) -> AppResult<SyncBundle> {
        SqliteHistoryStore::sync_bundle(self)
    }
    fn sync_apply(&self, bundle: &SyncBundle) -> AppResult<SyncResult> {
        SqliteHistoryStore::sync_apply(self, bundle)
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
fn session_with_segments(conn: &Connection, session_id: i64) -> AppResult<(SessionSummary, Vec<SubtitleSegment>)> {
    let session = conn.query_row(&format!("{SESSION_SELECT} {SESSION_FROM} WHERE s.id = ?1"), params![session_id], session_summary_from_row).optional()?.ok_or_else(|| not_found("会话", session_id))?;
    Ok((session, query_segments(conn, session_id)?))
}
fn query_segments(conn: &Connection, session_id: i64) -> AppResult<Vec<SubtitleSegment>> {
    let mut stmt = conn.prepare(&format!("SELECT {SEGMENT_COLUMNS} FROM segments WHERE session_id = ?1 ORDER BY id ASC"))?;
    let segments = stmt.query_map(params![session_id], segment_from_row)?.collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(segments)
}
fn segment_from_row(row: &Row<'_>) -> rusqlite::Result<SubtitleSegment> {
    let extra_raw: String = row.get(11)?;
    let edited: i64 = row.get(12)?;
    let skipped: i64 = row.get(13)?;
    let asr_ms: i64 = row.get(14)?;
    let translate_ms: i64 = row.get(15)?;
    Ok(SubtitleSegment {
        id: row.get(0)?,
        session_id: row.get(1)?,
        ts_ms: row.get(2)?,
        original: row.get(3)?,
        translated: row.get(4)?,
        translated_secondary: row.get(5)?,
        detected_lang: row.get(6)?,
        target_lang: row.get(7)?,
        speaker: row.get(8)?,
        duration_ms: row.get(9)?,
        latency_ms: row.get(10)?,
        translated_extra: parse_translated_extra(&extra_raw),
        edited: edited != 0,
        translation_skipped: skipped != 0,
        asr_ms: to_u32(asr_ms),
        translate_ms: to_u32(translate_ms),
    })
}
fn session_summary_from_row(row: &Row<'_>) -> rusqlite::Result<SessionSummary> {
    let favorite: i64 = row.get(6)?;
    let count: i64 = row.get(7)?;
    let tags_raw: String = row.get(9)?;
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
        tags: parse_translated_extra(&tags_raw),
        summary: row.get(10)?,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn open_store(dir: &tempfile::TempDir) -> SqliteHistoryStore {
        SqliteHistoryStore::open(&dir.path().join("shio.db"), None).unwrap()
    }

    fn seg<'a>(ts_ms: i64, original: &'a str, translated: Option<&'a str>) -> NewSegment<'a> {
        NewSegment { ts_ms, original, translated, translated_secondary: None, detected_lang: Some("en"), target_lang: Some("zh-CN"), speaker: None, duration_ms: 500, latency_ms: 100, translated_extra: &[], edited: false, translation_skipped: false, asr_ms: 0, translate_ms: 0 }
    }

    fn title_of(store: &SqliteHistoryStore, session_id: i64) -> Option<String> {
        store.list_sessions().unwrap().into_iter().find(|session| session.id == session_id).unwrap().title
    }

    fn set_started_at(store: &SqliteHistoryStore, session_id: i64, started_at: &str) {
        store.lock().unwrap().execute("UPDATE sessions SET started_at = ?1 WHERE id = ?2", params![started_at, session_id]).unwrap();
    }

    fn session_start_millis(store: &SqliteHistoryStore, session_id: i64) -> i64 {
        let sessions = store.list_sessions().unwrap();
        let session = sessions.iter().find(|session| session.id == session_id).unwrap();
        chrono::DateTime::parse_from_rfc3339(&session.started_at).unwrap().timestamp_millis()
    }

    #[test]
    fn create_end_list_and_paginate_sessions_with_total() {
        let dir = tempfile::tempdir().unwrap();
        let store = open_store(&dir);
        let mut ids = Vec::new();
        for _ in 0..5 {
            let id = store.create_session("auto", "zh-CN").unwrap();
            store.end_session(id).unwrap();
            ids.push(id);
        }
        let all = store.list_sessions().unwrap();
        assert_eq!(all.len(), 5);
        assert_eq!(all[0].id, ids[4], "列表按最新会话优先");
        assert_eq!(all[0].source_lang, "auto");
        assert_eq!(all[0].target_lang, "zh-CN");
        assert!(all[0].ended_at.is_some());

        let page = store.list_sessions_page(2, 0).unwrap();
        assert_eq!(page.total, 5);
        assert_eq!(page.items.iter().map(|s| s.id).collect::<Vec<_>>(), vec![ids[4], ids[3]]);
        let page = store.list_sessions_page(2, 2).unwrap();
        assert_eq!(page.total, 5);
        assert_eq!(page.items.iter().map(|s| s.id).collect::<Vec<_>>(), vec![ids[2], ids[1]]);
        let tail = store.list_sessions_page(10, 4).unwrap();
        assert_eq!(tail.total, 5);
        assert_eq!(tail.items.len(), 1);
        let empty = store.list_sessions_page(10, 99).unwrap();
        assert!(empty.items.is_empty());
        assert_eq!(empty.total, 5, "空页仍需返回总数");
        assert!(matches!(store.end_session(9999), Err(AppError::NotFound(_))));
    }

    #[test]
    fn add_segment_preserves_new_fields_and_updates_summary() {
        let dir = tempfile::tempdir().unwrap();
        let store = open_store(&dir);
        let id = store.create_session("en", "zh-CN").unwrap();
        let first = store
            .add_segment(
                id,
                NewSegment {
                    ts_ms: 1_700_000_000_000,
                    original: "hello",
                    translated: Some("你好"),
                    translated_secondary: Some("こんにちは"),
                    detected_lang: Some("en"),
                    target_lang: Some("zh-CN"),
                    speaker: Some("说话人 1"),
                    duration_ms: 1200,
                    latency_ms: 340,
                    translated_extra: &[],
                    edited: false,
                    translation_skipped: false,
                    asr_ms: 0,
                    translate_ms: 0,
                },
            )
            .unwrap();
        let second = store.add_segment(id, seg(1_700_000_001_200, "world", None)).unwrap();
        assert_ne!(first, second);

        let segments = store.session_segments(id).unwrap();
        assert_eq!(segments.len(), 2);
        let head = &segments[0];
        assert_eq!(head.id, first);
        assert_eq!(head.session_id, id);
        assert_eq!(head.original, "hello");
        assert_eq!(head.translated.as_deref(), Some("你好"));
        assert_eq!(head.translated_secondary.as_deref(), Some("こんにちは"));
        assert_eq!(head.detected_lang.as_deref(), Some("en"));
        assert_eq!(head.target_lang.as_deref(), Some("zh-CN"));
        assert_eq!(head.speaker.as_deref(), Some("说话人 1"));
        assert_eq!((head.duration_ms, head.latency_ms), (1200, 340));
        assert_eq!(segments[1].translated, None);

        let sessions = store.list_sessions().unwrap();
        assert_eq!(sessions[0].segment_count, 2);
        assert_eq!(sessions[0].preview.as_deref(), Some("hello"));

        let page = store.session_segments_page(id, 1, 1).unwrap();
        assert_eq!(page.len(), 1);
        assert_eq!(page[0].original, "world");
        assert!(store.session_segments_page(id, 10, 99).unwrap().is_empty());
    }

    #[test]
    fn failed_segments_previous_segments_lookup_and_translation_updates() {
        let dir = tempfile::tempdir().unwrap();
        let store = open_store(&dir);
        let session = store.create_session("en", "zh-CN").unwrap();
        let other = store.create_session("en", "zh-CN").unwrap();
        let mut ids = Vec::new();
        for (index, (original, translated)) in [("one", Some("一")), ("two", Some("二")), ("three", None)].into_iter().enumerate() {
            ids.push(store.add_segment(session, seg(1_000 + index as i64, original, translated)).unwrap());
        }
        let other_id = store.add_segment(other, seg(1_000, "other session", None)).unwrap();

        let failed = store.failed_segments(session).unwrap();
        assert_eq!(failed.iter().map(|s| s.id).collect::<Vec<_>>(), vec![ids[2]]);
        assert_eq!(failed[0].original, "three");

        let third = store.segment(ids[2]).unwrap();
        assert_eq!(third.original, "three");
        assert!(matches!(store.segment(9999), Err(AppError::NotFound(_))));

        let previous = store.previous_segments(session, ids[2], 2).unwrap();
        assert_eq!(previous.iter().map(|s| s.id).collect::<Vec<_>>(), vec![ids[0], ids[1]]);
        let previous_one = store.previous_segments(session, ids[1], 5).unwrap();
        assert_eq!(previous_one.len(), 1);
        assert_eq!(previous_one[0].id, ids[0]);
        assert!(store.previous_segments(session, ids[0], 2).unwrap().is_empty());
        assert!(store.previous_segments(session, ids[2], 0).unwrap().is_empty());
        assert_ne!(other_id, ids[2]);

        store.update_segment_translation(ids[2], Some("三"), Some("three-alt")).unwrap();
        let updated = store.segment(ids[2]).unwrap();
        assert_eq!(updated.translated.as_deref(), Some("三"));
        assert_eq!(updated.translated_secondary.as_deref(), Some("three-alt"));
        assert!(store.failed_segments(session).unwrap().is_empty());
        assert!(matches!(store.update_segment_translation(9999, Some("x"), None), Err(AppError::NotFound(_))));
    }

    #[test]
    fn delete_segment_delete_session_and_clear_all_cascade() {
        let dir = tempfile::tempdir().unwrap();
        let store = open_store(&dir);
        let keep_session = store.create_session("en", "zh-CN").unwrap();
        let keep = store.add_segment(keep_session, seg(1_000, "keep this phrase", Some("保留译文"))).unwrap();
        let removed = store.add_segment(keep_session, seg(2_000, "remove unique token", Some("删除短语"))).unwrap();
        assert_eq!(store.search_sessions("unique token").unwrap()[0].match_count, 1);

        store.delete_segment(removed).unwrap();
        assert!(store.search_sessions("unique token").unwrap().is_empty());
        assert!(store.segment(removed).is_err());
        assert_eq!(store.segment(keep).unwrap().original, "keep this phrase");
        assert_eq!(store.session_segments(keep_session).unwrap().len(), 1);
        assert!(matches!(store.delete_segment(removed), Err(AppError::NotFound(_))));

        let doomed = store.create_session("en", "zh-CN").unwrap();
        store.add_segment(doomed, seg(1_000, "doomed", None)).unwrap();
        store.set_session_favorite(doomed, true).unwrap();
        assert!(store.list_sessions().unwrap().iter().find(|s| s.id == doomed).unwrap().favorite);
        store.delete_session(doomed).unwrap();
        assert!(store.session_segments(doomed).unwrap().is_empty());
        assert!(store.search_sessions("doomed").unwrap().is_empty());
        assert!(matches!(store.set_session_favorite(9999, true), Err(AppError::NotFound(_))));

        store.clear_all().unwrap();
        assert!(store.list_sessions().unwrap().is_empty());
        let fts_count: i64 = store.lock().unwrap().query_row("SELECT COUNT(*) FROM segments_fts", [], |row| row.get(0)).unwrap();
        assert_eq!(fts_count, 0);
    }

    #[test]
    fn rename_session_trims_clears_and_validates() {
        let dir = tempfile::tempdir().unwrap();
        let store = open_store(&dir);
        let id = store.create_session("auto", "zh-CN").unwrap();
        store.rename_session(id, Some("  产品会议  ")).unwrap();
        assert_eq!(title_of(&store, id).as_deref(), Some("产品会议"));
        store.rename_session(id, Some("   ")).unwrap();
        assert_eq!(title_of(&store, id), None);
        store.rename_session(id, Some("重命名")).unwrap();
        store.rename_session(id, None).unwrap();
        assert_eq!(title_of(&store, id), None);
        let exactly_80 = "标".repeat(80);
        store.rename_session(id, Some(&exactly_80)).unwrap();
        assert!(matches!(store.rename_session(id, Some(&"标".repeat(81))), Err(AppError::Validation(_))));
        assert_eq!(title_of(&store, id).as_deref(), Some(exactly_80.as_str()));
        assert!(matches!(store.rename_session(9999, Some("x")), Err(AppError::NotFound(_))));
    }

    #[test]
    fn add_segment_auto_titles_only_the_first_segment() {
        assert_eq!(auto_title("hello world", Some("你好世界")), Some("你好世界".into()));
        assert_eq!(auto_title("hello", None), Some("hello".into()));
        assert_eq!(auto_title("hello", Some("   ")), Some("hello".into()));
        assert_eq!(auto_title("  hello   world\tfoo  ", None), Some("hello world foo".into()));
        assert_eq!(auto_title("original line", Some("译文一行\n译文二行")), Some("译文一行".into()));
        assert_eq!(auto_title("   ", None), None);
        let exact = "字".repeat(32);
        assert_eq!(auto_title(&exact, None), Some(exact.clone()));
        assert_eq!(auto_title(&"字".repeat(33), None), Some(format!("{}…", "字".repeat(32))));

        let dir = tempfile::tempdir().unwrap();
        let store = open_store(&dir);
        let session = store.create_session("en", "zh-CN").unwrap();
        assert_eq!(title_of(&store, session), None);
        store.add_segment(session, seg(1_000, "original line", Some("  第一行  \n第二行"))).unwrap();
        assert_eq!(title_of(&store, session).as_deref(), Some("第一行"));
        store.add_segment(session, seg(2_000, "second original", Some("第二段译文"))).unwrap();
        assert_eq!(title_of(&store, session).as_deref(), Some("第一行"), "后续段不覆盖自动标题");

        let renamed = store.create_session("en", "zh-CN").unwrap();
        store.rename_session(renamed, Some("自定义标题")).unwrap();
        store.add_segment(renamed, seg(1_000, "hello", Some("你好"))).unwrap();
        assert_eq!(title_of(&store, renamed).as_deref(), Some("自定义标题"));

        let cleared = store.create_session("en", "zh-CN").unwrap();
        store.add_segment(cleared, seg(1_000, "first line", Some("第一句"))).unwrap();
        store.rename_session(cleared, None).unwrap();
        store.add_segment(cleared, seg(2_000, "second line", Some("第二句"))).unwrap();
        assert_eq!(title_of(&store, cleared), None, "清空标题后不再自动重建");
    }

    #[test]
    fn end_stale_sessions_and_last_open_session() {
        let dir = tempfile::tempdir().unwrap();
        let store = open_store(&dir);
        assert_eq!(store.last_open_session().unwrap(), None);
        let ended = store.create_session("auto", "zh-CN").unwrap();
        store.end_session(ended).unwrap();
        let ended_before = store.list_sessions().unwrap().into_iter().find(|s| s.id == ended).unwrap().ended_at;
        let open = store.create_session("auto", "zh-CN").unwrap();
        store.add_segment(open, seg(1_000, "hello", Some("你好"))).unwrap();
        assert_eq!(store.last_open_session().unwrap().unwrap().id, open);

        store.end_stale_sessions().unwrap();
        let sessions = store.list_sessions().unwrap();
        assert_eq!(sessions.iter().find(|s| s.id == ended).unwrap().ended_at, ended_before);
        assert!(sessions.iter().find(|s| s.id == open).unwrap().ended_at.is_some());
        assert_eq!(store.last_open_session().unwrap(), None);
    }

    #[test]
    fn prune_retention_days_protects_favorite_and_open_sessions() {
        let dir = tempfile::tempdir().unwrap();
        let store = open_store(&dir);
        let old_ended = store.create_session("en", "zh-CN").unwrap();
        store.end_session(old_ended).unwrap();
        let old_favorite = store.create_session("en", "zh-CN").unwrap();
        store.end_session(old_favorite).unwrap();
        store.set_session_favorite(old_favorite, true).unwrap();
        let old_open = store.create_session("en", "zh-CN").unwrap();
        let recent = store.create_session("en", "zh-CN").unwrap();
        store.end_session(recent).unwrap();
        let old = (Local::now() - Duration::days(60)).to_rfc3339_opts(SecondsFormat::Secs, false);
        for id in [old_ended, old_favorite, old_open] {
            set_started_at(&store, id, &old);
        }
        assert_eq!(store.prune(30, 0).unwrap(), 1);
        let remaining: Vec<i64> = store.list_sessions().unwrap().iter().map(|s| s.id).collect();
        assert!(remaining.contains(&old_favorite));
        assert!(remaining.contains(&old_open));
        assert!(remaining.contains(&recent));
        assert!(!remaining.contains(&old_ended));
        assert_eq!(store.prune(0, 0).unwrap(), 0);
    }

    #[test]
    fn prune_max_sessions_keeps_newest_and_protects_favorites() {
        let dir = tempfile::tempdir().unwrap();
        let store = open_store(&dir);
        let mut ids = Vec::new();
        for _ in 0..4 {
            let id = store.create_session("en", "zh-CN").unwrap();
            store.end_session(id).unwrap();
            ids.push(id);
        }
        store.set_session_favorite(ids[0], true).unwrap();
        // 保留最新 2 个（ids[3]、ids[2]）；ids[1] 超出上限被清理；ids[0] 因收藏保留。
        assert_eq!(store.prune(0, 2).unwrap(), 1);
        let remaining: Vec<i64> = store.list_sessions().unwrap().iter().map(|s| s.id).collect();
        assert_eq!(remaining, vec![ids[3], ids[2], ids[0]]);
    }

    #[test]
    fn usage_stats_and_session_diagnostics_aggregate_latency_and_languages() {
        let dir = tempfile::tempdir().unwrap();
        let store = open_store(&dir);
        let session = store.create_session("en", "zh-CN").unwrap();
        store.end_session(session).unwrap();
        store
            .add_segment(session, NewSegment { ts_ms: 1_000, original: "hello", translated: Some("你好"), translated_secondary: Some("hi"), detected_lang: Some("en"), target_lang: Some("zh-CN"), speaker: None, duration_ms: 500, latency_ms: 100, translated_extra: &[], edited: false, translation_skipped: false, asr_ms: 0, translate_ms: 0 })
            .unwrap();
        store
            .add_segment(session, NewSegment { ts_ms: 2_000, original: "world", translated: None, translated_secondary: None, detected_lang: Some("ja"), target_lang: Some("zh-CN"), speaker: None, duration_ms: 700, latency_ms: 300, translated_extra: &[], edited: false, translation_skipped: false, asr_ms: 0, translate_ms: 0 })
            .unwrap();
        let empty = store.create_session("en", "zh-CN").unwrap();
        store.end_session(empty).unwrap();

        let stats = store.usage_stats(7).unwrap();
        assert_eq!(stats.total_sessions, 2);
        assert_eq!(stats.total_segments, 2);
        assert_eq!(stats.total_chars, 14);
        assert_eq!(stats.total_duration_ms, 1_200);
        assert_eq!(stats.avg_latency_ms, 200);
        assert_eq!(stats.p95_latency_ms, 300);
        assert_eq!(stats.failed_segments, 1);
        assert_eq!(stats.daily.len(), 7);
        assert_eq!(stats.daily.last().unwrap().date, Local::now().format("%Y-%m-%d").to_string());
        assert_eq!(stats.daily.last().unwrap().sessions, 2);
        assert_eq!(stats.daily.last().unwrap().segments, 2);
        assert_eq!(stats.daily.last().unwrap().chars, 14);
        let all = store.usage_stats(0).unwrap();
        assert_eq!(all.daily.len(), 1, "days=0 时仅返回有数据的日期");

        let diag = store.session_diagnostics(session).unwrap();
        assert_eq!(diag.session_id, session);
        assert_eq!(diag.segment_count, 2);
        assert_eq!(diag.failed_count, 1);
        assert_eq!(diag.avg_latency_ms, 200);
        assert_eq!(diag.p50_latency_ms, 100);
        assert_eq!(diag.p95_latency_ms, 300);
        assert_eq!(diag.max_latency_ms, 300);
        assert_eq!(diag.duration_ms, 1_200);
        assert_eq!(diag.detected_languages, vec!["en", "ja"]);
        let empty_diag = store.session_diagnostics(empty).unwrap();
        assert_eq!((empty_diag.segment_count, empty_diag.avg_latency_ms, empty_diag.p95_latency_ms), (0, 0, 0));
        assert!(matches!(store.session_diagnostics(9999), Err(AppError::NotFound(_))));
    }

    #[test]
    fn exports_include_speaker_secondary_translation_and_exact_cues() {
        let dir = tempfile::tempdir().unwrap();
        let store = open_store(&dir);
        let id = store.create_session("auto", "zh-CN").unwrap();
        let start = session_start_millis(&store, id);
        store
            .add_segment(
                id,
                NewSegment { ts_ms: start, original: "hello", translated: Some("你好"), translated_secondary: Some("こんにちは"), detected_lang: Some("en"), target_lang: Some("zh-CN"), speaker: Some("说话人 1"), duration_ms: 1200, latency_ms: 10, translated_extra: &[], edited: false, translation_skipped: false, asr_ms: 0, translate_ms: 0 },
            )
            .unwrap();
        store.add_segment(id, seg(start + 1_500, "only", None)).unwrap();
        store
            .add_segment(id, NewSegment { ts_ms: start - 500, original: "early", translated: Some("   "), translated_secondary: None, detected_lang: None, target_lang: None, speaker: None, duration_ms: 500, latency_ms: 10, translated_extra: &[], edited: false, translation_skipped: false, asr_ms: 0, translate_ms: 0 })
            .unwrap();

        let expected_srt = "1\n00:00:00,000 --> 00:00:01,200\n[说话人 1] hello\n你好\nこんにちは\n\n\
2\n00:00:01,500 --> 00:00:02,000\nonly\n\n\
3\n00:00:00,000 --> 00:00:00,500\nearly\n";
        assert_eq!(store.session_srt(id).unwrap(), expected_srt);
        let expected_vtt = "WEBVTT\n\n\
00:00:00.000 --> 00:00:01.200\n[说话人 1] hello\n你好\nこんにちは\n\n\
00:00:01.500 --> 00:00:02.000\nonly\n\n\
00:00:00.000 --> 00:00:00.500\nearly\n";
        assert_eq!(store.session_vtt(id).unwrap(), expected_vtt);

        let markdown = store.session_markdown(id).unwrap();
        assert!(markdown.contains("# 翻译记录"));
        assert!(markdown.contains("- 语言：auto → zh-CN"));
        assert!(markdown.contains("[说话人 1] hello"));
        assert!(markdown.contains("你好"));
        assert!(markdown.contains("こんにちは"));
        assert!(markdown.contains("only"));
        assert!(markdown.contains("（未翻译）"));
        assert!(markdown.contains("进行中"));
        assert!(!markdown.contains("None"));
        assert!(!markdown.contains("null"));

        store.rename_session(id, Some("产品会议")).unwrap();
        assert!(store.session_markdown(id).unwrap().contains("- 标题：产品会议"));

        let empty = store.create_session("auto", "zh-CN").unwrap();
        assert_eq!(store.session_srt(empty).unwrap(), "");
        assert_eq!(store.session_vtt(empty).unwrap(), "WEBVTT\n\n");
        assert!(matches!(store.session_srt(9999), Err(AppError::NotFound(_))));
        assert!(matches!(store.session_vtt(9999), Err(AppError::NotFound(_))));
        assert!(matches!(store.session_markdown(9999), Err(AppError::NotFound(_))));
    }

    #[test]
    fn srt_falls_back_to_first_segment_timestamp_when_start_is_invalid() {
        let dir = tempfile::tempdir().unwrap();
        let store = open_store(&dir);
        let id = store.create_session("auto", "zh-CN").unwrap();
        set_started_at(&store, id, "not-a-date");
        store.add_segment(id, seg(5_000, "first", None)).unwrap();
        store.add_segment(id, seg(6_000, "second", None)).unwrap();
        let srt = store.session_srt(id).unwrap();
        assert!(srt.starts_with("1\n00:00:00,000 --> 00:00:00,500\nfirst\n\n2\n00:00:01,000 --> 00:00:01,500\nsecond\n"), "{srt}");
    }

    #[test]
    fn search_matches_fields_orders_results_and_escapes_wildcards() {
        let dir = tempfile::tempdir().unwrap();
        let store = open_store(&dir);
        let first = store.create_session("en", "zh-CN").unwrap();
        store.rename_session(first, Some("Meeting Notes")).unwrap();
        store.add_segment(first, seg(1_000, "hello world", Some("你好世界"))).unwrap();
        store.add_segment(first, seg(2_000, "another line", None)).unwrap();
        let second = store.create_session("ja", "en-US").unwrap();
        store.add_segment(second, seg(1_000, "hello there", Some("你好"))).unwrap();

        assert!(store.search_sessions("   ").unwrap().is_empty());

        let results = store.search_sessions("HELLO").unwrap();
        assert_eq!(results.len(), 2);
        assert_eq!(results[0].session.id, second);
        assert_eq!(results[1].session.id, first);
        assert_eq!(results[0].match_count, 1);
        assert_eq!(results[0].matches[0].original, "hello there");
        assert_eq!(results[1].matches[0].original, "hello world");
        assert_eq!(results[1].matches[0].translated.as_deref(), Some("你好世界"));

        let by_original = store.search_sessions("another").unwrap();
        assert_eq!(by_original.len(), 1);
        assert_eq!(by_original[0].matches.len(), 1);
        assert_eq!(by_original[0].matches[0].original, "another line");

        let by_translated = store.search_sessions("你好").unwrap();
        assert_eq!(by_translated.len(), 2, "2 字符中文查询走 LIKE 兜底");
        assert_eq!(by_translated[0].match_count, 1);

        let by_title = store.search_sessions("meeting").unwrap();
        assert_eq!(by_title.len(), 1);
        assert_eq!(by_title[0].session.id, first);
        assert!(by_title[0].matches.is_empty());
        assert_eq!(by_title[0].match_count, 0);

        store.add_segment(second, seg(2_000, "say hello again", Some("再说你好"))).unwrap();
        let repeated = store.search_sessions("hello").unwrap();
        assert_eq!(repeated[0].session.id, second);
        assert_eq!(repeated[0].match_count, 2);
        assert!(repeated[0].matches[0].id < repeated[0].matches[1].id);

        assert_eq!(store.search_sessions("ja").unwrap()[0].session.id, second);
        assert_eq!(store.search_sessions("zh-CN").unwrap()[0].session.id, first);

        let percent = store.create_session("auto", "zh-CN").unwrap();
        store.add_segment(percent, seg(1_000, "100% done", None)).unwrap();
        let underscore = store.create_session("auto", "zh-CN").unwrap();
        store.add_segment(underscore, seg(1_000, "a_b", None)).unwrap();
        let percent_results = store.search_sessions("%").unwrap();
        assert_eq!(percent_results.len(), 1);
        assert_eq!(percent_results[0].session.id, percent);
        let underscore_results = store.search_sessions("_").unwrap();
        assert_eq!(underscore_results.len(), 1);
        assert_eq!(underscore_results[0].session.id, underscore);
        let long_percent = store.search_sessions("100%").unwrap();
        assert_eq!(long_percent.len(), 1);
        assert_eq!(long_percent[0].matches[0].original, "100% done");
    }

    #[test]
    fn search_fts_triggers_stay_synced_and_carry_favorite() {
        let dir = tempfile::tempdir().unwrap();
        let store = open_store(&dir);
        let session = store.create_session("en", "zh-CN").unwrap();
        store.rename_session(session, Some("固定标题")).unwrap();
        let first = store.add_segment(session, seg(1_000, "old phrase here", Some("旧短语"))).unwrap();
        let second = store.add_segment(session, seg(2_000, "100% done", None)).unwrap();
        store.set_session_favorite(session, true).unwrap();

        let by_old = store.search_sessions("OLD PHRASE").unwrap();
        assert_eq!(by_old.len(), 1);
        assert!(by_old[0].session.favorite);
        assert_eq!(by_old[0].match_count, 1);
        assert_eq!(by_old[0].matches[0].id, first);
        assert_eq!(store.search_sessions("旧短语").unwrap().len(), 1);
        let by_fts_percent = store.search_sessions("100%").unwrap();
        assert_eq!(by_fts_percent[0].matches[0].id, second);
        assert!(store.search_sessions("no-such-text").unwrap().is_empty());

        store.update_segment_translation(first, Some("全新译文"), None).unwrap();
        assert!(store.search_sessions("旧短语").unwrap().is_empty());
        let by_new = store.search_sessions("全新译文").unwrap();
        assert_eq!(by_new.len(), 1);
        assert_eq!(by_new[0].matches[0].id, first);

        store.delete_session(session).unwrap();
        assert!(store.search_sessions("全新译文").unwrap().is_empty());
    }

    #[test]
    fn legacy_database_is_migrated_with_new_columns_and_fts_rebuild() {
        let dir = tempfile::tempdir().unwrap();
        let db_path = dir.path().join("shio.db");
        {
            let conn = Connection::open(&db_path).unwrap();
            conn.execute_batch(
                "CREATE TABLE sessions (id INTEGER PRIMARY KEY AUTOINCREMENT, started_at TEXT NOT NULL, ended_at TEXT, source_lang TEXT NOT NULL, target_lang TEXT NOT NULL, title TEXT);
                 CREATE TABLE segments (id INTEGER PRIMARY KEY AUTOINCREMENT, session_id INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE, ts_ms INTEGER NOT NULL, original TEXT NOT NULL, translated TEXT, detected_lang TEXT, duration_ms INTEGER NOT NULL, latency_ms INTEGER NOT NULL);
                 INSERT INTO sessions (id, started_at, source_lang, target_lang) VALUES (1, '2026-01-01T00:00:00+00:00', 'auto', 'zh-CN');
                 INSERT INTO segments (id, session_id, ts_ms, original, translated, duration_ms, latency_ms) VALUES (7, 1, 1000, 'legacy transcript line', '遗留记录', 500, 10);",
            )
            .unwrap();
        }
        let store = open_store(&dir);
        let version: i64 = store.lock().unwrap().query_row("PRAGMA user_version", [], |row| row.get(0)).unwrap();
        assert_eq!(version, SCHEMA_VERSION);
        let session = store.list_sessions().unwrap().remove(0);
        assert!(!session.favorite);
        let segment = store.segment(7).unwrap();
        assert_eq!(segment.original, "legacy transcript line");
        assert_eq!(segment.translated_secondary, None);
        assert_eq!(segment.target_lang, None);
        assert_eq!(segment.speaker, None);
        let results = store.search_sessions("transcript").unwrap();
        assert_eq!(results.len(), 1);
        assert_eq!(results[0].matches[0].id, 7);
        drop(store);
        let reopened = open_store(&dir);
        assert_eq!(reopened.search_sessions("transcript").unwrap()[0].matches.len(), 1);
        reopened.set_session_favorite(1, true).unwrap();
        assert!(reopened.list_sessions().unwrap()[0].favorite);
    }

    #[test]
    fn sqlcipher_export_roundtrips_between_plain_and_encrypted_databases() {
        let dir = tempfile::tempdir().unwrap();
        let plain = dir.path().join("plain.db");
        let encrypted = dir.path().join("encrypted.db");
        let roundtrip = dir.path().join("roundtrip.db");
        let key = "0123456789abcdef".repeat(4);
        {
            let store = SqliteHistoryStore::open(&plain, None).unwrap();
            let id = store.create_session("en", "zh-CN").unwrap();
            store
                .add_segment(
                    id,
                    NewSegment { ts_ms: 1_000, original: "secret hello", translated: Some("秘密你好"), translated_secondary: Some("bonjour"), detected_lang: Some("en"), target_lang: Some("zh-CN"), speaker: Some("说话人 1"), duration_ms: 500, latency_ms: 10, translated_extra: &[], edited: false, translation_skipped: false, asr_ms: 0, translate_ms: 0 },
                )
                .unwrap();
        }
        export_database(&plain, None, &encrypted, Some(&key)).unwrap();
        // 无密钥打开加密库：连接可建立，但任何读取都会失败。
        {
            let conn = open_connection(&encrypted, None).unwrap();
            let count: Result<i64, _> = conn.query_row("SELECT COUNT(*) FROM sessions", [], |row| row.get(0));
            assert!(count.is_err(), "加密数据库不应在无密钥时可读");
        }
        {
            let conn = open_connection(&encrypted, Some(&"f".repeat(64))).unwrap();
            let count: Result<i64, _> = conn.query_row("SELECT COUNT(*) FROM sessions", [], |row| row.get(0));
            assert!(count.is_err(), "错误密钥不应打开加密数据库");
        }
        {
            let store = SqliteHistoryStore::open(&encrypted, Some(&key)).unwrap();
            let sessions = store.list_sessions().unwrap();
            assert_eq!(sessions.len(), 1);
            let segments = store.session_segments(sessions[0].id).unwrap();
            assert_eq!(segments.len(), 1);
            assert_eq!(segments[0].original, "secret hello");
            assert_eq!(segments[0].translated_secondary.as_deref(), Some("bonjour"));
            assert_eq!(segments[0].speaker.as_deref(), Some("说话人 1"));
            assert_eq!(store.search_sessions("secret").unwrap().len(), 1);
        }
        export_database(&encrypted, Some(&key), &roundtrip, None).unwrap();
        let store = SqliteHistoryStore::open(&roundtrip, None).unwrap();
        let sessions = store.list_sessions().unwrap();
        assert_eq!(sessions.len(), 1);
        assert_eq!(store.session_segments(sessions[0].id).unwrap()[0].original, "secret hello");
        assert!(matches!(open_connection(&roundtrip, Some("bad-key")), Err(AppError::Storage(_))));
    }
}

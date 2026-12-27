//! 历史分页与搜索：>=3 字符走 trigram FTS，2 字符走 bigram FTS，1 字符回退 LIKE。
use super::*;

fn fts_phrase(query: &str) -> String { format!("\"{}\"", query.replace('"', "\"\"")) }
fn escape_like(query: &str) -> String { query.replace('\\', "\\\\").replace('%', "\\%").replace('_', "\\_") }

fn run_search(conn: &Connection, sessions_sql: &str, sessions_params: &[Value], match_sql: &str, match_tail: &[Value]) -> AppResult<Vec<SessionSearchResult>> {
    let mut stmt = conn.prepare(sessions_sql)?;
    let mut results = Vec::new();
    for row in stmt.query_map(params_from_iter(sessions_params.iter()), session_summary_from_row)? {
        let session = row?;
        let mut match_params = Vec::with_capacity(match_tail.len() + 1);
        match_params.push(Value::Integer(session.id));
        match_params.extend_from_slice(match_tail);
        let matches = conn.prepare(match_sql)?.query_map(params_from_iter(match_params.iter()), segment_from_row)?.collect::<rusqlite::Result<Vec<_>>>()?;
        results.push(SessionSearchResult { match_count: u32::try_from(matches.len()).unwrap_or(u32::MAX), session, matches });
    }
    Ok(results)
}

impl SqliteHistoryStore {
    pub fn list_sessions_page(&self, limit: u32, offset: u32, favorite_only: Option<bool>) -> AppResult<SessionPage> {
        let conn = self.lock()?;
        let where_clause = if favorite_only == Some(true) { "WHERE s.ephemeral = 0 AND s.favorite = 1" } else { "WHERE s.ephemeral = 0" };
        let total: i64 = conn.query_row(&format!("SELECT COUNT(*) FROM sessions s {where_clause}"), [], |row| row.get(0))?;
        let sql = format!("{SESSION_SELECT} {SESSION_FROM} {where_clause} ORDER BY s.id DESC LIMIT ?1 OFFSET ?2");
        let items = conn.prepare(&sql)?.query_map(params![i64::from(limit), i64::from(offset)], session_summary_from_row)?.collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(SessionPage { items, total: to_u32(total) })
    }

    pub fn search_sessions(&self, query: &str) -> AppResult<Vec<SessionSearchResult>> {
        let trimmed = query.trim();
        if trimmed.is_empty() { return Ok(Vec::new()); }
        let conn = self.lock()?;
        let pattern = format!("%{}%", escape_like(trimmed));
        let title = title_match(1);
        let char_count = trimmed.chars().count();
        if char_count < FTS_BIGRAM_QUERY_CHARS {
            let sessions_sql = format!(
                "{SESSION_SELECT} {SESSION_FROM} WHERE s.ephemeral = 0 AND ({title} OR EXISTS (SELECT 1 FROM segments seg WHERE seg.session_id = s.id AND (seg.original LIKE ?1 ESCAPE '\\' OR seg.translated LIKE ?1 ESCAPE '\\'))) ORDER BY s.id DESC"
            );
            let sessions_params = vec![Value::Text(pattern.clone())];
            let match_sql = format!(
                "SELECT {} FROM segments seg WHERE seg.session_id = ?1 AND (seg.original LIKE ?2 ESCAPE '\\' OR seg.translated LIKE ?2 ESCAPE '\\') ORDER BY seg.id ASC",
                segment_columns_prefixed("seg")
            );
            let match_tail = vec![Value::Text(pattern)];
            return run_search(&conn, &sessions_sql, &sessions_params, &match_sql, &match_tail);
        }
        let fts_table = if char_count == FTS_BIGRAM_QUERY_CHARS { "segments_fts_bi" } else { "segments_fts" };
        let fts_query = fts_phrase(trimmed);
        let sessions_sql = format!(
            "{SESSION_SELECT} {SESSION_FROM} WHERE s.ephemeral = 0 AND ({title} OR EXISTS (SELECT 1 FROM {fts_table} JOIN segments seg ON seg.id = {fts_table}.rowid WHERE seg.session_id = s.id AND {fts_table} MATCH ?2)) ORDER BY s.id DESC"
        );
        let sessions_params = vec![Value::Text(pattern), Value::Text(fts_query.clone())];
        let match_sql = format!(
            "SELECT {} FROM segments seg WHERE seg.session_id = ?1 AND seg.id IN (SELECT rowid FROM {fts_table} WHERE {fts_table} MATCH ?2) ORDER BY seg.id ASC",
            segment_columns_prefixed("seg")
        );
        let match_tail = vec![Value::Text(fts_query)];
        run_search(&conn, &sessions_sql, &sessions_params, &match_sql, &match_tail)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn open_store(dir: &tempfile::TempDir) -> SqliteHistoryStore { SqliteHistoryStore::open(&dir.path().join("shio.db"), None).unwrap() }
    fn seg<'a>(ts_ms: i64, original: &'a str, translated: Option<&'a str>, lang: Option<&'a str>) -> NewSegment<'a> {
        NewSegment { ts_ms, original, translated, translated_secondary: None, detected_lang: lang, target_lang: Some("zh-CN"), duration_ms: 500, latency_ms: 100, translated_extra: &[], edited: false, translation_skipped: false, asr_ms: 0, translate_ms: 0 }
    }
    fn search(store: &SqliteHistoryStore, query: &str) -> Vec<SessionSearchResult> { store.search_sessions(query).unwrap() }
    #[test]
    fn queries_favorite_page_and_legacy_rebuild() {
        let dir = tempfile::tempdir().unwrap();
        let store = open_store(&dir);
        let session = store.create_session("zh-CN", "en").unwrap();
        let first = store.add_segment(session, seg(1_000, "苹果手机", Some("apple phone"), Some("zh-CN"))).unwrap();
        let second = store.add_segment(session, seg(2_000, "今天天气很好", Some("nice weather"), Some("zh-CN"))).unwrap();
        assert_eq!((search(&store, "苹")[0].matches[0].id, search(&store, "苹果")[0].matches[0].id, search(&store, "苹果手")[0].matches[0].id, search(&store, "w")[0].match_count, search(&store, "天气")[0].matches[0].id, search(&store, "天气很好")[0].matches[0].id), (first, first, first, 1, second, second));
        store.update_segment(first, Some("香蕉牛奶"), Some(Some("banana milk")), None, None).unwrap();
        assert!(search(&store, "苹果").is_empty() && search(&store, "香蕉")[0].matches[0].id == first);
        store.delete_segment(first).unwrap();
        assert!(search(&store, "香蕉").is_empty() && store.lock().unwrap().query_row("SELECT COUNT(*) FROM segments_fts_bi", [], |row| row.get::<_, i64>(0)).unwrap() == 1);
        assert_eq!((store.list_sessions_page(10, 0, Some(true)).unwrap().total, store.list_sessions_page(10, 0, None).unwrap().total), (0, 1));
        store.set_session_favorite(session, true).unwrap();
        assert_eq!(store.list_sessions_page(10, 0, Some(true)).unwrap().items[0].id, session);
        drop(store);
        let legacy_dir = tempfile::tempdir().unwrap();
        Connection::open(legacy_dir.path().join("shio.db")).unwrap().execute_batch("CREATE TABLE sessions (id INTEGER PRIMARY KEY AUTOINCREMENT, started_at TEXT NOT NULL, ended_at TEXT, source_lang TEXT NOT NULL, target_lang TEXT NOT NULL, title TEXT, favorite INTEGER NOT NULL DEFAULT 0); CREATE TABLE segments (id INTEGER PRIMARY KEY AUTOINCREMENT, session_id INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE, ts_ms INTEGER NOT NULL, original TEXT NOT NULL, translated TEXT, translated_secondary TEXT, detected_lang TEXT, target_lang TEXT, speaker TEXT, duration_ms INTEGER NOT NULL, latency_ms INTEGER NOT NULL); CREATE VIRTUAL TABLE segments_fts USING fts5(original, translated, tokenize = 'trigram'); INSERT INTO sessions (id, started_at, source_lang, target_lang) VALUES (1, '2026-01-01T00:00:00+00:00', 'zh-CN', 'en'); INSERT INTO segments (id, session_id, ts_ms, original, translated, duration_ms, latency_ms) VALUES (7, 1, 1000, '旧数据库记录', 'legacy record', 500, 10); PRAGMA user_version = 1;").unwrap();
        let store = open_store(&legacy_dir);
        assert_eq!((search(&store, "旧数")[0].matches[0].id, search(&store, "数据").len()), (7, 1));
    }
}

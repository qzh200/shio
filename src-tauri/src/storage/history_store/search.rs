//! 历史搜索与过滤：>=3 字符走 trigram FTS，2 字符走 bigram FTS，1 字符回退 LIKE；支持标签/日期/语言/说话人过滤。
use super::*;

struct FilterSql { clause: String, params: Vec<Value> }

fn filter_sql(filter: &HistoryFilter, first_placeholder: usize) -> FilterSql {
    let mut parts: Vec<String> = Vec::new();
    let mut params: Vec<Value> = Vec::new();
    let mut next = first_placeholder;
    for tag in filter.tags.iter().map(|tag| tag.trim()).filter(|tag| !tag.is_empty()) {
        parts.push(format!("EXISTS (SELECT 1 FROM session_tags st WHERE st.session_id = s.id AND st.tag = ?{next})"));
        params.push(Value::Text(tag.to_string()));
        next += 1;
    }
    for (op, value) in [(">=", filter.from.as_deref()), ("<=", filter.to.as_deref())] {
        if let Some(value) = value.map(str::trim).filter(|value| !value.is_empty()) {
            parts.push(if value.len() == 10 { format!("substr(s.started_at, 1, 10) {op} ?{next}") } else { format!("s.started_at {op} ?{next}") });
            params.push(Value::Text(value.to_string()));
            next += 1;
        }
    }
    if let Some(language) = filter.language.as_deref().map(str::trim).filter(|value| !value.is_empty()) {
        parts.push(format!("(s.source_lang = ?{next} OR s.target_lang = ?{next} OR EXISTS (SELECT 1 FROM segments fseg WHERE fseg.session_id = s.id AND fseg.detected_lang = ?{next}))"));
        params.push(Value::Text(language.to_string()));
        next += 1;
    }
    if let Some(speaker) = filter.speaker.as_deref().map(str::trim).filter(|value| !value.is_empty()) {
        parts.push(format!("EXISTS (SELECT 1 FROM segments fseg WHERE fseg.session_id = s.id AND fseg.speaker = ?{next})"));
        params.push(Value::Text(speaker.to_string()));
    }
    FilterSql { clause: if parts.is_empty() { String::new() } else { format!(" AND {}", parts.join(" AND ")) }, params }
}
fn where_clause(filter: &HistoryFilter) -> FilterSql {
    let built = filter_sql(filter, 1);
    let clause = if built.clause.is_empty() { "WHERE s.ephemeral = 0".to_string() } else { format!("WHERE s.ephemeral = 0 AND {}", built.clause.trim_start_matches(" AND ")) };
    FilterSql { clause, params: built.params }
}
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
    pub fn list_sessions_page_filtered(&self, limit: u32, offset: u32, filter: &HistoryFilter) -> AppResult<SessionPage> {
        let conn = self.lock()?; let built = where_clause(filter);
        let total: i64 = conn.query_row(&format!("SELECT COUNT(*) FROM sessions s {}", built.clause), params_from_iter(built.params.iter()), |row| row.get(0))?;
        let sql = format!("{SESSION_SELECT} {SESSION_FROM} {} ORDER BY s.id DESC LIMIT ?{} OFFSET ?{}", built.clause, built.params.len() + 1, built.params.len() + 2);
        let mut params_vec = built.params;
        params_vec.push(Value::Integer(i64::from(limit)));
        params_vec.push(Value::Integer(i64::from(offset)));
        let items = conn.prepare(&sql)?.query_map(params_from_iter(params_vec.iter()), session_summary_from_row)?.collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(SessionPage { items, total: to_u32(total) })
    }

    pub fn search_sessions_filtered(&self, query: &str, filter: &HistoryFilter) -> AppResult<Vec<SessionSearchResult>> {
        let trimmed = query.trim();
        if trimmed.is_empty() { return Ok(Vec::new()); }
        let conn = self.lock()?; let session_filter = filter_sql(filter, 1);
        let pattern_index = session_filter.params.len() + 1;
        let pattern = format!("%{}%", escape_like(trimmed));
        let mut sessions_params = session_filter.params.clone();
        sessions_params.push(Value::Text(pattern.clone()));
        let title = title_match(pattern_index);
        let char_count = trimmed.chars().count();
        if char_count < FTS_BIGRAM_QUERY_CHARS {
            let sessions_sql = format!(
                "{SESSION_SELECT} {SESSION_FROM} WHERE s.ephemeral = 0 AND ({title} OR EXISTS (SELECT 1 FROM segments seg WHERE seg.session_id = s.id AND (seg.original LIKE ?{pattern_index} ESCAPE '\\' OR seg.translated LIKE ?{pattern_index} ESCAPE '\\'))){} ORDER BY s.id DESC",
                session_filter.clause
            );
            let match_filter = filter_sql(filter, 2);
            let match_sql = format!(
                "SELECT {} FROM segments seg JOIN sessions s ON s.id = seg.session_id WHERE seg.session_id = ?1 AND (seg.original LIKE ?{} ESCAPE '\\' OR seg.translated LIKE ?{} ESCAPE '\\'){} ORDER BY seg.id ASC",
                segment_columns_prefixed("seg"), match_filter.params.len() + 2, match_filter.params.len() + 2, match_filter.clause
            );
            let mut match_tail = match_filter.params;
            match_tail.push(Value::Text(pattern));
            return run_search(&conn, &sessions_sql, &sessions_params, &match_sql, &match_tail);
        }
        let fts_table = if char_count == FTS_BIGRAM_QUERY_CHARS { "segments_fts_bi" } else { "segments_fts" };
        let fts_query = fts_phrase(trimmed);
        let match_index = pattern_index + 1;
        sessions_params.push(Value::Text(fts_query.clone()));
        let sessions_sql = format!(
            "{SESSION_SELECT} {SESSION_FROM} WHERE s.ephemeral = 0 AND ({title} OR EXISTS (SELECT 1 FROM {fts_table} JOIN segments seg ON seg.id = {fts_table}.rowid WHERE seg.session_id = s.id AND {fts_table} MATCH ?{match_index})){} ORDER BY s.id DESC",
            session_filter.clause
        );
        let match_filter = filter_sql(filter, 2);
        let match_sql = format!(
            "SELECT {} FROM segments seg JOIN sessions s ON s.id = seg.session_id WHERE seg.session_id = ?1 AND seg.id IN (SELECT rowid FROM {fts_table} WHERE {fts_table} MATCH ?{}){} ORDER BY seg.id ASC",
            segment_columns_prefixed("seg"), match_filter.params.len() + 2, match_filter.clause
        );
        let mut match_tail = match_filter.params;
        match_tail.push(Value::Text(fts_query));
        run_search(&conn, &sessions_sql, &sessions_params, &match_sql, &match_tail)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn open_store(dir: &tempfile::TempDir) -> SqliteHistoryStore { SqliteHistoryStore::open(&dir.path().join("shio.db"), None).unwrap() }
    fn seg<'a>(ts_ms: i64, original: &'a str, translated: Option<&'a str>, speaker: Option<&'a str>, lang: Option<&'a str>) -> NewSegment<'a> {
        NewSegment { ts_ms, original, translated, translated_secondary: None, detected_lang: lang, target_lang: Some("zh-CN"), speaker, duration_ms: 500, latency_ms: 100, translated_extra: &[], edited: false, translation_skipped: false, asr_ms: 0, translate_ms: 0 }
    }
    fn search(store: &SqliteHistoryStore, query: &str) -> Vec<SessionSearchResult> { store.search_sessions_filtered(query, &HistoryFilter::default()).unwrap() }
    #[test]
    fn queries_filters_and_legacy_rebuild() {
        let dir = tempfile::tempdir().unwrap();
        let store = open_store(&dir);
        let session = store.create_session("zh-CN", "en").unwrap();
        let first = store.add_segment(session, seg(1_000, "苹果手机", Some("apple phone"), Some("Alice"), Some("zh-CN"))).unwrap();
        let second = store.add_segment(session, seg(2_000, "今天天气很好", Some("nice weather"), Some("Bob"), Some("zh-CN"))).unwrap();
        assert_eq!((search(&store, "苹")[0].matches[0].id, search(&store, "苹果")[0].matches[0].id, search(&store, "苹果手")[0].matches[0].id, search(&store, "w")[0].match_count, search(&store, "天气")[0].matches[0].id, search(&store, "天气很好")[0].matches[0].id), (first, first, first, 1, second, second));
        store.update_segment(first, Some("香蕉牛奶"), Some(Some("banana milk")), None, None).unwrap();
        assert!(search(&store, "苹果").is_empty() && search(&store, "香蕉")[0].matches[0].id == first);
        store.delete_segment(first).unwrap();
        assert!(search(&store, "香蕉").is_empty() && store.lock().unwrap().query_row("SELECT COUNT(*) FROM segments_fts_bi", [], |row| row.get::<_, i64>(0)).unwrap() == 1);
        store.set_session_tags(session, &["会议".into()]).unwrap();
        let tag = HistoryFilter { tags: vec!["会议".into()], ..Default::default() };
        assert_eq!((store.list_sessions_page_filtered(10, 0, &tag).unwrap().total, store.list_sessions_page_filtered(10, 0, &HistoryFilter { speaker: Some("Bob".into()), ..Default::default() }).unwrap().items[0].id, store.search_sessions_filtered("天气", &tag).unwrap()[0].session.id, store.list_sessions_page_filtered(10, 0, &HistoryFilter { language: Some("ja".into()), ..Default::default() }).unwrap().items.len()), (1, session, session, 0));
        drop(store);
        let legacy_dir = tempfile::tempdir().unwrap();
        Connection::open(legacy_dir.path().join("shio.db")).unwrap().execute_batch("CREATE TABLE sessions (id INTEGER PRIMARY KEY AUTOINCREMENT, started_at TEXT NOT NULL, ended_at TEXT, source_lang TEXT NOT NULL, target_lang TEXT NOT NULL, title TEXT, favorite INTEGER NOT NULL DEFAULT 0); CREATE TABLE segments (id INTEGER PRIMARY KEY AUTOINCREMENT, session_id INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE, ts_ms INTEGER NOT NULL, original TEXT NOT NULL, translated TEXT, translated_secondary TEXT, detected_lang TEXT, target_lang TEXT, speaker TEXT, duration_ms INTEGER NOT NULL, latency_ms INTEGER NOT NULL); CREATE VIRTUAL TABLE segments_fts USING fts5(original, translated, tokenize = 'trigram'); INSERT INTO sessions (id, started_at, source_lang, target_lang) VALUES (1, '2026-01-01T00:00:00+00:00', 'zh-CN', 'en'); INSERT INTO segments (id, session_id, ts_ms, original, translated, duration_ms, latency_ms) VALUES (7, 1, 1000, '旧数据库记录', 'legacy record', 500, 10); PRAGMA user_version = 1;").unwrap();
        let store = open_store(&legacy_dir);
        assert_eq!((search(&store, "旧数")[0].matches[0].id, search(&store, "数据").len()), (7, 1));
    }
}

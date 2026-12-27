//! 历史搜索与过滤：>=3 字符走 trigram FTS，2 字符走 bigram FTS，1 字符回退 LIKE；支持标签/日期/语言/说话人过滤。
use super::*;

struct FilterSql {
    clause: String,
    params: Vec<Value>,
}

fn filter_sql(filter: &HistoryFilter, first_placeholder: usize) -> FilterSql {
    let mut parts: Vec<String> = Vec::new();
    let mut params: Vec<Value> = Vec::new();
    let mut next = first_placeholder;
    for tag in filter.tags.iter().map(|tag| tag.trim()).filter(|tag| !tag.is_empty()) {
        parts.push(format!("EXISTS (SELECT 1 FROM session_tags st WHERE st.session_id = s.id AND st.tag = ?{next})"));
        params.push(Value::Text(tag.to_string()));
        next += 1;
    }
    if let Some(from) = filter.from.as_deref().map(str::trim).filter(|value| !value.is_empty()) {
        if from.len() == 10 {
            parts.push(format!("substr(s.started_at, 1, 10) >= ?{next}"));
        } else {
            parts.push(format!("s.started_at >= ?{next}"));
        }
        params.push(Value::Text(from.to_string()));
        next += 1;
    }
    if let Some(to) = filter.to.as_deref().map(str::trim).filter(|value| !value.is_empty()) {
        if to.len() == 10 {
            parts.push(format!("substr(s.started_at, 1, 10) <= ?{next}"));
        } else {
            parts.push(format!("s.started_at <= ?{next}"));
        }
        params.push(Value::Text(to.to_string()));
        next += 1;
    }
    if let Some(language) = filter.language.as_deref().map(str::trim).filter(|value| !value.is_empty()) {
        parts.push(format!(
            "(s.source_lang = ?{next} OR s.target_lang = ?{next} OR EXISTS (SELECT 1 FROM segments fseg WHERE fseg.session_id = s.id AND fseg.detected_lang = ?{next}))"
        ));
        params.push(Value::Text(language.to_string()));
        next += 1;
    }
    if let Some(speaker) = filter.speaker.as_deref().map(str::trim).filter(|value| !value.is_empty()) {
        parts.push(format!("EXISTS (SELECT 1 FROM segments fseg WHERE fseg.session_id = s.id AND fseg.speaker = ?{next})"));
        params.push(Value::Text(speaker.to_string()));
    }
    FilterSql {
        clause: if parts.is_empty() { String::new() } else { format!(" AND {}", parts.join(" AND ")) },
        params,
    }
}

fn where_clause(filter: &HistoryFilter) -> FilterSql {
    let built = filter_sql(filter, 1);
    let clause = if built.clause.is_empty() {
        "WHERE s.ephemeral = 0".to_string()
    } else {
        format!("WHERE s.ephemeral = 0 AND {}", built.clause.trim_start_matches(" AND "))
    };
    FilterSql { clause, params: built.params }
}

fn fts_phrase(query: &str) -> String {
    format!("\"{}\"", query.replace('"', "\"\""))
}

fn escape_like(query: &str) -> String {
    query.replace('\\', "\\\\").replace('%', "\\%").replace('_', "\\_")
}

fn run_search(conn: &Connection, sessions_sql: &str, sessions_params: &[Value], match_sql: &str, match_tail: &[Value]) -> AppResult<Vec<SessionSearchResult>> {
    let mut stmt = conn.prepare(sessions_sql)?;
    let mut results = Vec::new();
    for row in stmt.query_map(params_from_iter(sessions_params.iter()), session_summary_from_row)? {
        let session = row?;
        let mut match_params = Vec::with_capacity(match_tail.len() + 1);
        match_params.push(Value::Integer(session.id));
        match_params.extend_from_slice(match_tail);
        let mut match_stmt = conn.prepare(match_sql)?;
        let matches = match_stmt.query_map(params_from_iter(match_params.iter()), segment_from_row)?.collect::<rusqlite::Result<Vec<_>>>()?;
        results.push(SessionSearchResult { match_count: u32::try_from(matches.len()).unwrap_or(u32::MAX), session, matches });
    }
    Ok(results)
}

impl SqliteHistoryStore {
    pub(super) fn list_sessions_page_filtered(&self, limit: u32, offset: u32, filter: &HistoryFilter) -> AppResult<SessionPage> {
        let conn = self.lock()?;
        let built = where_clause(filter);
        let total: i64 = conn.query_row(&format!("SELECT COUNT(*) FROM sessions s {}", built.clause), params_from_iter(built.params.iter()), |row| row.get(0))?;
        let limit_placeholder = built.params.len() + 1;
        let offset_placeholder = built.params.len() + 2;
        let sql = format!("{SESSION_SELECT} {SESSION_FROM} {} ORDER BY s.id DESC LIMIT ?{limit_placeholder} OFFSET ?{offset_placeholder}", built.clause);
        let mut params_vec = built.params;
        params_vec.push(Value::Integer(i64::from(limit)));
        params_vec.push(Value::Integer(i64::from(offset)));
        let mut stmt = conn.prepare(&sql)?;
        let items = stmt.query_map(params_from_iter(params_vec.iter()), session_summary_from_row)?.collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(SessionPage { items, total: to_u32(total) })
    }

    pub(super) fn search_sessions_filtered(&self, query: &str, filter: &HistoryFilter) -> AppResult<Vec<SessionSearchResult>> {
        let trimmed = query.trim();
        if trimmed.is_empty() {
            return Ok(Vec::new());
        }
        let conn = self.lock()?;
        let session_filter = filter_sql(filter, 1);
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
            let pattern_match_index = match_filter.params.len() + 2;
            let match_sql = format!(
                "SELECT {} FROM segments seg JOIN sessions s ON s.id = seg.session_id WHERE seg.session_id = ?1 AND (seg.original LIKE ?{pattern_match_index} ESCAPE '\\' OR seg.translated LIKE ?{pattern_match_index} ESCAPE '\\'){} ORDER BY seg.id ASC",
                segment_columns_prefixed("seg"),
                match_filter.clause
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
        let fts_match_index = match_filter.params.len() + 2;
        let match_sql = format!(
            "SELECT {} FROM segments seg JOIN sessions s ON s.id = seg.session_id WHERE seg.session_id = ?1 AND seg.id IN (SELECT rowid FROM {fts_table} WHERE {fts_table} MATCH ?{fts_match_index}){} ORDER BY seg.id ASC",
            segment_columns_prefixed("seg"),
            match_filter.clause
        );
        let mut match_tail = match_filter.params;
        match_tail.push(Value::Text(fts_query));
        run_search(&conn, &sessions_sql, &sessions_params, &match_sql, &match_tail)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn open_store(dir: &tempfile::TempDir) -> SqliteHistoryStore {
        SqliteHistoryStore::open(&dir.path().join("shio.db"), None).unwrap()
    }

    fn seg<'a>(ts_ms: i64, original: &'a str, translated: Option<&'a str>, speaker: Option<&'a str>, lang: Option<&'a str>) -> NewSegment<'a> {
        NewSegment {
            ts_ms,
            original,
            translated,
            translated_secondary: None,
            detected_lang: lang,
            target_lang: Some("zh-CN"),
            speaker,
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
    fn chinese_queries_of_one_two_and_three_chars_match() {
        let dir = tempfile::tempdir().unwrap();
        let store = open_store(&dir);
        let session = store.create_session("zh-CN", "en").unwrap();
        let first = store.add_segment(session, seg(1_000, "你好世界", Some("hello world"), None, Some("zh-CN"))).unwrap();
        let second = store.add_segment(session, seg(2_000, "今天天气很好", Some("nice weather today"), None, Some("zh-CN"))).unwrap();

        // 1 字符：LIKE 兜底
        let one = store.search_sessions("你").unwrap();
        assert_eq!(one.len(), 1);
        assert_eq!(one[0].matches[0].id, first);
        let one_translated = store.search_sessions("w").unwrap();
        assert_eq!(one_translated[0].match_count, 2, "1 字符英文也走 LIKE 并匹配译文");

        // 2 字符：bigram FTS
        let two = store.search_sessions("你好").unwrap();
        assert_eq!(two.len(), 1);
        assert_eq!(two[0].matches[0].id, first);
        let two_original = store.search_sessions("天气").unwrap();
        assert_eq!(two_original[0].matches[0].id, second);
        let two_translated = store.search_sessions("你好").unwrap();
        assert_eq!(two_translated[0].match_count, 1);
        let two_english = store.search_sessions("he").unwrap();
        assert_eq!(two_english.len(), 1);
        assert_eq!(two_english[0].matches[0].id, first);

        // 3+ 字符：trigram FTS
        let three = store.search_sessions("你好世").unwrap();
        assert_eq!(three[0].matches[0].id, first);
        let four = store.search_sessions("天气很好").unwrap();
        assert_eq!(four[0].matches[0].id, second);
        assert!(store.search_sessions("不存在").unwrap().is_empty());
        assert!(store.search_sessions("你好").unwrap()[0].matches.iter().all(|item| item.id == first));
    }

    #[test]
    fn bigram_index_stays_in_sync_on_edit_and_delete() {
        let dir = tempfile::tempdir().unwrap();
        let store = open_store(&dir);
        let session = store.create_session("zh-CN", "en").unwrap();
        let id = store.add_segment(session, seg(1_000, "苹果手机", Some("apple phone"), None, None)).unwrap();
        assert_eq!(store.search_sessions("苹果").unwrap().len(), 1);
        store.update_segment(id, Some("香蕉牛奶"), Some(Some("banana milk")), None, None).unwrap();
        assert!(store.search_sessions("苹果").unwrap().is_empty(), "旧二元组应随编辑移除");
        assert_eq!(store.search_sessions("香蕉").unwrap()[0].matches[0].id, id);
        assert_eq!(store.search_sessions("ba").unwrap()[0].matches[0].id, id);
        store.delete_segment(id).unwrap();
        assert!(store.search_sessions("香蕉").unwrap().is_empty());
        let bi_count: i64 = store.lock().unwrap().query_row("SELECT COUNT(*) FROM segments_fts_bi", [], |row| row.get(0)).unwrap();
        assert_eq!(bi_count, 0);
    }

    #[test]
    fn filters_by_tags_dates_language_and_speaker() {
        let dir = tempfile::tempdir().unwrap();
        let store = open_store(&dir);
        let alpha = store.create_session("en", "zh-CN").unwrap();
        store.lock().unwrap().execute("UPDATE sessions SET started_at = '2026-12-01T09:00:00+08:00' WHERE id = ?1", params![alpha]).unwrap();
        store.add_segment(alpha, seg(1_000, "hello alpha", Some("你好甲"), Some("Alice"), Some("en"))).unwrap();
        store.set_session_tags(alpha, &["会议".into(), "产品".into()]).unwrap();

        let beta = store.create_session("ja", "zh-CN").unwrap();
        store.lock().unwrap().execute("UPDATE sessions SET started_at = '2026-12-15T09:00:00+08:00' WHERE id = ?1", params![beta]).unwrap();
        store.add_segment(beta, seg(1_000, "こんにちは beta", Some("你好乙"), Some("Bob"), Some("ja"))).unwrap();
        store.set_session_tags(beta, &["会议".into()]).unwrap();

        let gamma = store.create_session("en", "zh-CN").unwrap();
        store.lock().unwrap().execute("UPDATE sessions SET started_at = '2026-12-25T09:00:00+08:00' WHERE id = ?1", params![gamma]).unwrap();
        store.add_segment(gamma, seg(1_000, "hello gamma", Some("你好丙"), Some("Alice"), Some("en"))).unwrap();
        store.set_session_tags(gamma, &["个人".into()]).unwrap();

        let by_tag = store.list_sessions_page_filtered(10, 0, &HistoryFilter { tags: vec!["会议".into()], ..Default::default() }).unwrap();
        assert_eq!(by_tag.total, 2);
        assert_eq!(by_tag.items.iter().map(|s| s.id).collect::<Vec<_>>(), vec![beta, alpha]);
        let by_tags_and = store.list_sessions_page_filtered(10, 0, &HistoryFilter { tags: vec!["会议".into(), "产品".into()], ..Default::default() }).unwrap();
        assert_eq!(by_tags_and.items.iter().map(|s| s.id).collect::<Vec<_>>(), vec![alpha]);

        let range = store.list_sessions_page_filtered(10, 0, &HistoryFilter { from: Some("2026-12-05".into()), to: Some("2026-12-20".into()), ..Default::default() }).unwrap();
        assert_eq!(range.items.iter().map(|s| s.id).collect::<Vec<_>>(), vec![beta]);

        let by_language = store.list_sessions_page_filtered(10, 0, &HistoryFilter { language: Some("ja".into()), ..Default::default() }).unwrap();
        assert_eq!(by_language.items.iter().map(|s| s.id).collect::<Vec<_>>(), vec![beta]);

        let by_speaker = store.list_sessions_page_filtered(10, 0, &HistoryFilter { speaker: Some("Alice".into()), ..Default::default() }).unwrap();
        assert_eq!(by_speaker.items.iter().map(|s| s.id).collect::<Vec<_>>(), vec![gamma, alpha]);

        // 分页总数与过滤一致，空页仍返回总数
        let page = store.list_sessions_page_filtered(1, 1, &HistoryFilter { tags: vec!["会议".into()], ..Default::default() }).unwrap();
        assert_eq!(page.total, 2);
        assert_eq!(page.items.iter().map(|s| s.id).collect::<Vec<_>>(), vec![alpha]);
        let empty = store.list_sessions_page_filtered(10, 10, &HistoryFilter { tags: vec!["会议".into()], ..Default::default() }).unwrap();
        assert!(empty.items.is_empty());
        assert_eq!(empty.total, 2);

        // 搜索结合过滤
        let search = store.search_sessions_filtered("hello", &HistoryFilter { tags: vec!["会议".into()], ..Default::default() }).unwrap();
        assert_eq!(search.len(), 1);
        assert_eq!(search[0].session.id, alpha);
        let search_two = store.search_sessions_filtered("你好", &HistoryFilter { speaker: Some("Bob".into()), ..Default::default() }).unwrap();
        assert_eq!(search_two.len(), 1);
        assert_eq!(search_two[0].session.id, beta);
        let search_one = store.search_sessions_filtered("你", &HistoryFilter { from: Some("2026-12-20".into()), ..Default::default() }).unwrap();
        assert_eq!(search_one.len(), 1);
        assert_eq!(search_one[0].session.id, gamma);
        assert!(store.search_sessions_filtered("hello", &HistoryFilter { language: Some("ja".into()), ..Default::default() }).unwrap().is_empty());
    }

    #[test]
    fn legacy_database_bigram_index_is_rebuilt_on_open() {
        let dir = tempfile::tempdir().unwrap();
        let db_path = dir.path().join("shio.db");
        {
            let conn = Connection::open(&db_path).unwrap();
            conn.execute_batch(
                "CREATE TABLE sessions (id INTEGER PRIMARY KEY AUTOINCREMENT, started_at TEXT NOT NULL, ended_at TEXT, source_lang TEXT NOT NULL, target_lang TEXT NOT NULL, title TEXT, favorite INTEGER NOT NULL DEFAULT 0);
                 CREATE TABLE segments (id INTEGER PRIMARY KEY AUTOINCREMENT, session_id INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE, ts_ms INTEGER NOT NULL, original TEXT NOT NULL, translated TEXT, translated_secondary TEXT, detected_lang TEXT, target_lang TEXT, speaker TEXT, duration_ms INTEGER NOT NULL, latency_ms INTEGER NOT NULL);
                 CREATE VIRTUAL TABLE segments_fts USING fts5(original, translated, tokenize = 'trigram');
                 INSERT INTO sessions (id, started_at, source_lang, target_lang) VALUES (1, '2026-01-01T00:00:00+00:00', 'zh-CN', 'en');
                 INSERT INTO segments (id, session_id, ts_ms, original, translated, duration_ms, latency_ms) VALUES (7, 1, 1000, '旧数据库记录', 'legacy record', 500, 10);
                 PRAGMA user_version = 1;",
            )
            .unwrap();
        }
        let store = open_store(&dir);
        let results = store.search_sessions("旧数").unwrap();
        assert_eq!(results.len(), 1);
        assert_eq!(results[0].matches[0].id, 7);
        assert_eq!(store.search_sessions("数据").unwrap().len(), 1);
        let session = &store.list_sessions().unwrap()[0];
        assert!(session.tags.is_empty());
        assert!(session.summary.is_none());
        let sync_id: Option<String> = store.lock().unwrap().query_row("SELECT sync_id FROM sessions WHERE id = 1", [], |row| row.get(0)).unwrap();
        assert!(sync_id.is_some_and(|value| !value.is_empty()), "旧会话应回填 sync_id");
    }
}

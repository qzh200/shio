//! 批量删除、译文记忆与临时会话清理。
use super::*;

impl SqliteHistoryStore {
    pub fn delete_sessions(&self, ids: &[i64]) -> AppResult<u32> {
        let unique = unique_ids(ids);
        if unique.is_empty() { return Ok(0); }
        let mut conn = self.lock()?; let tx = conn.transaction()?;
        let mut deleted = 0u32;
        for id in &unique { deleted = deleted.saturating_add(to_u32(tx.execute("DELETE FROM sessions WHERE id = ?1", params![id])? as i64)); }
        tx.commit()?;
        drop(conn);
        for id in &unique { remove_audio_file(*id); }
        Ok(deleted)
    }
    pub fn delete_segments(&self, ids: &[i64]) -> AppResult<u32> {
        let unique = unique_ids(ids);
        if unique.is_empty() { return Ok(0); }
        let mut conn = self.lock()?; let tx = conn.transaction()?;
        let mut deleted = 0u32;
        for id in &unique { deleted = deleted.saturating_add(to_u32(tx.execute("DELETE FROM segments WHERE id = ?1", params![id])? as i64)); }
        tx.commit()?; Ok(deleted)
    }
    pub fn remember_translation(&self, source: &str, target_lang: &str, translated: &str) -> AppResult<()> {
        let (source, target_lang, translated) = (source.trim(), target_lang.trim(), translated.trim());
        if source.is_empty() || target_lang.is_empty() || translated.is_empty() || source.chars().count() > 2000 || translated.chars().count() > 2000 { return Ok(()); }
        self.lock()?.execute("INSERT INTO translation_memory (source, target_lang, translated, updated_at) VALUES (?1, ?2, ?3, ?4) ON CONFLICT(source, target_lang) DO UPDATE SET translated = excluded.translated, updated_at = excluded.updated_at", params![source, target_lang, translated, now_rfc3339()])?;
        Ok(())
    }
    pub fn lookup_translation_memory(&self, source: &str, target_lang: &str) -> AppResult<Option<String>> {
        let (source, target_lang) = (source.trim(), target_lang.trim());
        if source.is_empty() || target_lang.is_empty() { return Ok(None); }
        Ok(self.lock()?.query_row("SELECT translated FROM translation_memory WHERE source = ?1 AND target_lang = ?2", params![source, target_lang], |row| row.get::<_, String>(0)).optional()?)
    }
    pub fn list_translation_memory(&self) -> AppResult<Vec<TranslationMemoryEntry>> {
        let conn = self.lock()?; let mut stmt = conn.prepare("SELECT id, source, target_lang, translated, updated_at FROM translation_memory ORDER BY updated_at DESC, id DESC LIMIT 500")?;
        let rows = stmt.query_map([], |row| Ok(TranslationMemoryEntry { id: row.get(0)?, source: row.get(1)?, target_lang: row.get(2)?, translated: row.get(3)?, updated_at: row.get(4)? }))?.collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(rows)
    }
    pub fn delete_translation_memory(&self, id: i64) -> AppResult<()> {
        execute_existing(&*self.lock()?, "DELETE FROM translation_memory WHERE id = ?1", params![id], "译文偏好", id)
    }
    pub fn clear_translation_memory(&self) -> AppResult<u32> { Ok(to_u32(self.lock()?.execute("DELETE FROM translation_memory", [])? as i64)) }
    pub fn mark_session_ephemeral(&self, session_id: i64) -> AppResult<()> {
        execute_existing(&*self.lock()?, "UPDATE sessions SET ephemeral = 1 WHERE id = ?1", params![session_id], "会话", session_id)
    }
    pub fn purge_ephemeral_sessions(&self) -> AppResult<u32> {
        let mut conn = self.lock()?;
        let ids: Vec<i64> = { let mut stmt = conn.prepare("SELECT id FROM sessions WHERE ephemeral = 1")?; let rows = stmt.query_map([], |row| row.get(0))?.collect::<rusqlite::Result<Vec<_>>>()?; rows };
        if ids.is_empty() { return Ok(0); }
        let tx = conn.transaction()?;
        for id in &ids { tx.execute("DELETE FROM sessions WHERE id = ?1", params![id])?; }
        tx.commit()?;
        drop(conn);
        for id in &ids { remove_audio_file(*id); }
        Ok(to_u32(ids.len() as i64))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn open_store(dir: &tempfile::TempDir) -> SqliteHistoryStore { SqliteHistoryStore::open(&dir.path().join("shio.db"), None).unwrap() }
    fn seg<'a>(ts_ms: i64, original: &'a str, translated: Option<&'a str>) -> NewSegment<'a> {
        NewSegment { ts_ms, original, translated, translated_secondary: None, detected_lang: Some("en"), target_lang: Some("zh-CN"), duration_ms: 500, latency_ms: 100, translated_extra: &[], edited: false, translation_skipped: false, asr_ms: 0, translate_ms: 0 }
    }
    #[test]
    fn bulk_delete_translation_memory_and_ephemeral_rules() {
        let dir = tempfile::tempdir().unwrap();
        let store = open_store(&dir);
        let (s1, s2) = (store.create_session("en", "zh-CN").unwrap(), store.create_session("en", "zh-CN").unwrap());
        let a = store.add_segment(s1, seg(1_000, "hello world", Some("你好 世界"))).unwrap();
        let b = store.add_segment(s1, NewSegment { translation_skipped: true, ..seg(2_000, "only original", None) }).unwrap();
        let c = store.add_segment(s2, seg(3_000, "second", Some("第二"))).unwrap();
        // 译文记忆
        store.remember_translation("  ", "zh-CN", "x").unwrap();
        store.remember_translation("a", "zh-CN", &"长".repeat(2001)).unwrap();
        store.remember_translation(" hello ", "zh-CN", " 你好 ").unwrap();
        store.remember_translation("hello", "zh-CN", "您好").unwrap();
        assert_eq!(store.lookup_translation_memory(" hello ", "zh-CN").unwrap().as_deref(), Some("您好"));
        assert_eq!(store.lookup_translation_memory("", "zh-CN").unwrap(), None);
        assert_eq!(store.lookup_translation_memory("hello", "").unwrap(), None);
        let entries = store.list_translation_memory().unwrap();
        assert_eq!((entries.len(), entries[0].source.as_str(), entries[0].translated.as_str()), (1, "hello", "您好"));
        assert!(matches!(store.delete_translation_memory(9999).unwrap_err(), AppError::NotFound(_)));
        store.delete_translation_memory(entries[0].id).unwrap();
        assert!(store.list_translation_memory().unwrap().is_empty());
        store.remember_translation("a", "zh-CN", "甲").unwrap();
        store.remember_translation("b", "zh-CN", "乙").unwrap();
        assert_eq!(store.clear_translation_memory().unwrap(), 2);
        assert_eq!(store.clear_translation_memory().unwrap(), 0);
        // 批量删除字幕段
        assert_eq!(store.delete_segments(&[]).unwrap(), 0);
        assert_eq!(store.delete_segments(&[b, b, 9999]).unwrap(), 1);
        assert!(store.segment(b).is_err());
        assert_eq!(store.segment(a).unwrap().original, "hello world");
        assert_eq!(store.segment(c).unwrap().original, "second");
        // 临时会话
        let eph = store.create_session("en", "zh-CN").unwrap();
        store.add_segment(eph, seg(1_000, "hidden", Some("隐藏"))).unwrap();
        store.mark_session_ephemeral(eph).unwrap();
        assert!(matches!(store.mark_session_ephemeral(9999).unwrap_err(), AppError::NotFound(_)));
        assert!(store.list_sessions().unwrap().iter().all(|s| s.id != eph));
        assert_eq!(store.purge_ephemeral_sessions().unwrap(), 1);
        assert_eq!(store.purge_ephemeral_sessions().unwrap(), 0);
        // 批量删除会话
        assert_eq!(store.delete_sessions(&[]).unwrap(), 0);
        assert_eq!(store.delete_sessions(&[s1, s1, 9999]).unwrap(), 1);
        assert!(store.session_segments(s1).unwrap().is_empty());
        assert_eq!(store.session_segments(s2).unwrap().len(), 1);
        assert!(store.segment(9999).is_err());
    }
}

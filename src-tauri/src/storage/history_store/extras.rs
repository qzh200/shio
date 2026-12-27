//! 批量删除与临时会话清理。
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
        NewSegment { ts_ms, original, translated, translated_secondary: None, detected_lang: Some("en"), target_lang: Some("zh-CN"), duration_ms: 500, latency_ms: 100, edited: false, translation_skipped: false, asr_ms: 0, translate_ms: 0 }
    }
    #[test]
    fn bulk_delete_segments_and_ephemeral_rules() {
        let dir = tempfile::tempdir().unwrap();
        let store = open_store(&dir);
        let (s1, s2) = (store.create_session("en", "zh-CN").unwrap(), store.create_session("en", "zh-CN").unwrap());
        let a = store.add_segment(s1, seg(1_000, "hello world", Some("你好 世界"))).unwrap();
        let b = store.add_segment(s1, NewSegment { translation_skipped: true, ..seg(2_000, "only original", None) }).unwrap();
        let c = store.add_segment(s2, seg(3_000, "second", Some("第二"))).unwrap();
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

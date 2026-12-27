//! 会话多格式导出：Markdown / SRT / TXT，支持双语/原文/译文变体。
use super::*;
use ts_rs::TS;

#[derive(Clone, Copy, Debug, PartialEq, Eq, TS)]
#[ts(rename_all = "lowercase")]
pub enum ExportFormat {
    #[ts(rename = "md")]
    Markdown,
    Srt,
    Txt,
}

impl ExportFormat {
    pub fn parse(format: &str) -> AppResult<Self> {
        match format.trim().to_ascii_lowercase().as_str() {
            "md" | "markdown" => Ok(Self::Markdown),
            "srt" => Ok(Self::Srt),
            "txt" => Ok(Self::Txt),
            other => Err(AppError::Validation(format!("不支持的导出格式：{other}"))),
        }
    }
    pub fn extension(self) -> &'static str {
        match self { Self::Markdown => "md", Self::Srt => "srt", Self::Txt => "txt" }
    }
    pub fn filter(self) -> (&'static str, &'static [&'static str]) {
        match self {
            Self::Markdown => ("Markdown", &["md"]), Self::Srt => ("SubRip", &["srt"]), Self::Txt => ("Plain Text", &["txt"]),
        }
    }
}

fn session_start_ms(started_at: &str, segments: &[SubtitleSegment]) -> i64 {
    chrono::DateTime::parse_from_rfc3339(started_at).map(|dt| dt.timestamp_millis()).unwrap_or_else(|_| segments.first().map_or(0, |segment| segment.ts_ms))
}
fn cue_times(segment: &SubtitleSegment, start_ms: i64) -> (i64, i64) {
    let start = (segment.ts_ms - start_ms).max(0);
    (start, start + i64::from(segment.duration_ms.max(300)))
}
fn format_cue_time(ms: i64) -> String {
    let total = ms.max(0);
    format!("{:02}:{:02}:{:02},{:03}", total / 3_600_000, total / 60_000 % 60, total / 1000 % 60, total % 1000)
}
fn non_empty(text: Option<&str>) -> Option<&str> { text.map(str::trim).filter(|value| !value.is_empty()) }
/// 主译文、次译文与额外目标语言译文（去空、去首尾空白）。
fn translations(segment: &SubtitleSegment) -> Vec<&str> {
    [segment.translated.as_deref(), segment.translated_secondary.as_deref()]
        .into_iter()
        .chain(segment.translated_extra.iter().map(|item| Some(item.as_str())))
        .filter_map(non_empty)
        .collect()
}
fn cue_text(segment: &SubtitleSegment, variant: ExportVariant) -> Option<String> {
    let original = segment.original.clone();
    let lines = translations(segment);
    match variant {
        ExportVariant::Bilingual => {
            let mut out = original;
            for text in &lines { out.push('\n'); out.push_str(text); }
            Some(out)
        }
        ExportVariant::Original => Some(original),
        ExportVariant::Translated => if lines.is_empty() { None } else { Some(lines.join("\n")) },
    }
}
fn format_srt(start_ms: i64, segments: &[SubtitleSegment], variant: ExportVariant) -> String {
    let mut cues = Vec::new();
    for segment in segments {
        let Some(text) = cue_text(segment, variant) else { continue };
        let (start, end) = cue_times(segment, start_ms);
        cues.push(format!("{}\n{} --> {}\n{text}", cues.len() + 1, format_cue_time(start), format_cue_time(end)));
    }
    if cues.is_empty() { String::new() } else { format!("{}\n", cues.join("\n\n")) }
}
fn local_clock(ts_ms: i64) -> String { Local.timestamp_millis_opt(ts_ms).single().map_or_else(|| "--:--:--".into(), |dt| dt.format("%H:%M:%S").to_string()) }
/// 文本类变体的公共首行与译文行：Translated 仅返回 `[ts]` 首行。
fn variant_parts(segment: &SubtitleSegment, variant: ExportVariant, ts: &str) -> (String, Vec<String>) {
    let original = segment.original.clone();
    let lines: Vec<String> = translations(segment).into_iter().map(str::to_string).collect();
    let head = match variant {
        ExportVariant::Translated => format!("[{ts}]"),
        ExportVariant::Bilingual | ExportVariant::Original => format!("[{ts}] {original}"),
    };
    (head, lines)
}
fn format_txt(segments: &[SubtitleSegment], variant: ExportVariant) -> String {
    let mut blocks = Vec::new();
    for segment in segments {
        let (head, lines) = variant_parts(segment, variant, &local_clock(segment.ts_ms));
        let block = match variant {
            ExportVariant::Translated if lines.is_empty() => continue,
            ExportVariant::Translated => format!("{head} {}", lines.join(" / ")),
            ExportVariant::Original => head,
            ExportVariant::Bilingual if lines.is_empty() => head,
            ExportVariant::Bilingual => format!("{head}\n{}", lines.join("\n")),
        };
        blocks.push(block);
    }
    if blocks.is_empty() { String::new() } else { format!("{}\n", blocks.join("\n\n")) }
}
fn format_markdown(session: &SessionSummary, segments: &[SubtitleSegment], variant: ExportVariant) -> String {
    let ended = session.ended_at.as_deref().unwrap_or("进行中");
    let mut out = String::from("# 翻译记录\n\n");
    if let Some(title) = session.title.as_deref() { out.push_str(&format!("- 标题：{title}\n")); }
    out.push_str(&format!("- 时间：{} ~ {ended}\n- 语言：{} → {}\n- 段数：{}\n\n## 字幕\n", session.started_at, session.source_lang, session.target_lang, segments.len()));
    for segment in segments {
        let (head, lines) = variant_parts(segment, variant, &local_clock(segment.ts_ms));
        match variant {
            ExportVariant::Bilingual => {
                let mut details = vec![non_empty(segment.translated.as_deref()).unwrap_or("（未翻译）").to_string()];
                details.extend(non_empty(segment.translated_secondary.as_deref()).map(str::to_string));
                details.extend(segment.translated_extra.iter().filter_map(|extra| non_empty(Some(extra.as_str())).map(str::to_string)));
                out.push_str(&format!("\n{head}\n{}\n", details.join("\n")));
            }
            ExportVariant::Translated => out.push_str(&format!("\n{head}\n{}\n", if lines.is_empty() { "（未翻译）".to_string() } else { lines.join("\n") })),
            ExportVariant::Original => out.push_str(&format!("\n{head}\n")),
        }
    }
    out
}

pub(crate) fn format_live_subtitles(start_ms: i64, segments: &[SubtitleSegment], format: ExportFormat) -> AppResult<String> {
    let variant = ExportVariant::Bilingual;
    match format {
        ExportFormat::Srt => Ok(format_srt(start_ms, segments, variant)),
        ExportFormat::Txt => Ok(format_txt(segments, variant)),
        ExportFormat::Markdown => Err(AppError::Validation("实时会话支持 SRT 或 TXT 导出".into())),
    }
}

impl SqliteHistoryStore {
    pub fn session_export(&self, session_id: i64, format: ExportFormat, variant: ExportVariant) -> AppResult<String> {
        let (session, segments) = self.load_session(session_id)?;
        match format {
            ExportFormat::Markdown => Ok(format_markdown(&session, &segments, variant)),
            ExportFormat::Srt => Ok(format_srt(session_start_ms(&session.started_at, &segments), &segments, variant)),
            ExportFormat::Txt => Ok(format_txt(&segments, variant)),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn store_with_session() -> (tempfile::TempDir, SqliteHistoryStore, i64, i64) {
        let dir = tempfile::tempdir().unwrap();
        let store = SqliteHistoryStore::open(&dir.path().join("shio.db"), None).unwrap();
        let session = store.create_session("en", "zh-CN").unwrap();
        let start = chrono::DateTime::parse_from_rfc3339(&store.list_sessions().unwrap()[0].started_at).unwrap().timestamp_millis();
        let extra = vec!["こんにちは".to_string(), "안녕하세요".to_string()];
        #[allow(clippy::too_many_arguments)]
        fn seg<'a>(ts_ms: i64, original: &'a str, translated: Option<&'a str>, secondary: Option<&'a str>, duration_ms: u32, skipped: bool, extra: &'a [String]) -> NewSegment<'a> {
            NewSegment { ts_ms, original, translated, translated_secondary: secondary, detected_lang: Some("en"), target_lang: Some("zh-CN"), duration_ms, latency_ms: 10, translated_extra: extra, edited: false, translation_skipped: skipped, asr_ms: 0, translate_ms: 0 }
        }
        store.add_segment(session, seg(start, "hello", Some("你好"), Some("bonjour"), 1_250, false, &extra)).unwrap();
        store.add_segment(session, seg(start + 2_000, "world", None, None, 500, true, &[])).unwrap();
        (dir, store, session, start)
    }
    fn export(store: &SqliteHistoryStore, session: i64, format: ExportFormat, variant: ExportVariant) -> String { store.session_export(session, format, variant).unwrap() }
    #[test]
    fn live_export_starts_at_retained_cue_offset() {
        let (_dir, store, session, start) = store_with_session();
        let segments = store.session_segments(session).unwrap();
        assert_eq!(format_live_subtitles(start, &segments[1..], ExportFormat::Srt).unwrap(),
            "1\n00:00:02,000 --> 00:00:02,500\nworld\n");
        let txt = format_live_subtitles(start, &segments[1..], ExportFormat::Txt).unwrap();
        assert!(txt.contains("world") && !txt.contains("hello"));
    }
    #[test]
    fn formats_and_variants() {
        assert_eq!((ExportFormat::parse(" MD ").unwrap(), ExportFormat::Markdown.extension(), ExportFormat::Markdown.filter(), ExportFormat::Srt.filter(), ExportFormat::Txt.filter()), (ExportFormat::Markdown, "md", ("Markdown", &["md"][..]), ("SubRip", &["srt"][..]), ("Plain Text", &["txt"][..])));
        for bad in ["vtt", "ass", "json", "docx", ""] { assert!(matches!(ExportFormat::parse(bad), Err(AppError::Validation(_)))); }
        let (_dir, store, session, _start) = store_with_session();
        let txt = export(&store, session, ExportFormat::Txt, ExportVariant::Bilingual);
        assert!(txt.contains("hello\n你好\nbonjour\nこんにちは\n안녕하세요\n\n") && txt.contains("world\n") && !export(&store, session, ExportFormat::Txt, ExportVariant::Original).contains("你好"));
        let txt_translated = export(&store, session, ExportFormat::Txt, ExportVariant::Translated);
        assert!(txt_translated.contains("你好 / bonjour / こんにちは / 안녕하세요") && !txt_translated.contains("world"));
        let md = export(&store, session, ExportFormat::Markdown, ExportVariant::Bilingual);
        assert!(md.contains("# 翻译记录") && md.contains("- 语言：en → zh-CN") && md.contains("你好\nbonjour\nこんにちは\n안녕하세요\n") && md.contains("（未翻译）"));
        let md_translated = export(&store, session, ExportFormat::Markdown, ExportVariant::Translated);
        assert!(md_translated.contains("你好\nbonjour\nこんにちは\n안녕하세요") && md_translated.contains("（未翻译）") && !md_translated.contains("hello"));
        assert_eq!(export(&store, session, ExportFormat::Srt, ExportVariant::Original), "1\n00:00:00,000 --> 00:00:01,250\nhello\n\n2\n00:00:02,000 --> 00:00:02,500\nworld\n");
        assert_eq!(export(&store, session, ExportFormat::Srt, ExportVariant::Bilingual), "1\n00:00:00,000 --> 00:00:01,250\nhello\n你好\nbonjour\nこんにちは\n안녕하세요\n\n2\n00:00:02,000 --> 00:00:02,500\nworld\n");
        assert_eq!(export(&store, session, ExportFormat::Srt, ExportVariant::Translated), "1\n00:00:00,000 --> 00:00:01,250\n你好\nbonjour\nこんにちは\n안녕하세요\n");
    }
}

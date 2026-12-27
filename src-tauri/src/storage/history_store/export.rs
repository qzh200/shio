//! 会话多格式导出：Markdown / SRT / VTT / ASS / TXT / JSON，支持双语/原文/译文/并排变体与时间范围过滤。
use super::*;
use ts_rs::TS;

#[derive(Clone, Copy, Debug, PartialEq, Eq, TS)]
#[ts(rename_all = "lowercase")]
pub enum ExportFormat {
    #[ts(rename = "md")]
    Markdown,
    Srt,
    Vtt,
    Ass,
    Txt,
    Json,
}

impl ExportFormat {
    pub fn parse(format: &str) -> AppResult<Self> {
        match format.trim().to_ascii_lowercase().as_str() {
            "md" | "markdown" => Ok(Self::Markdown),
            "srt" => Ok(Self::Srt),
            "vtt" => Ok(Self::Vtt),
            "ass" => Ok(Self::Ass),
            "txt" => Ok(Self::Txt),
            "json" => Ok(Self::Json),
            other => Err(AppError::Validation(format!("不支持的导出格式：{other}"))),
        }
    }
    pub fn extension(self) -> &'static str {
        match self { Self::Markdown => "md", Self::Srt => "srt", Self::Vtt => "vtt", Self::Ass => "ass", Self::Txt => "txt", Self::Json => "json" }
    }
    pub fn filter(self) -> (&'static str, &'static [&'static str]) {
        match self {
            Self::Markdown => ("Markdown", &["md"]), Self::Srt => ("SubRip", &["srt"]), Self::Vtt => ("WebVTT", &["vtt"]),
            Self::Ass => ("Advanced SubStation Alpha", &["ass"]), Self::Txt => ("Plain Text", &["txt"]), Self::Json => ("JSON", &["json"]),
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
fn format_cue_time(ms: i64, sep: char) -> String {
    let total = ms.max(0);
    format!("{:02}:{:02}:{:02}{sep}{:03}", total / 3_600_000, total / 60_000 % 60, total / 1000 % 60, total % 1000)
}
fn format_ass_time(ms: i64) -> String {
    let total = ms.max(0);
    format!("{}:{:02}:{:02}.{:02}", total / 3_600_000, total / 60_000 % 60, total / 1000 % 60, (total % 1000) / 10)
}
fn non_empty(text: Option<&str>) -> Option<&str> { text.map(str::trim).filter(|value| !value.is_empty()) }
fn original_with_speaker(segment: &SubtitleSegment) -> String {
    match non_empty(segment.speaker.as_deref()) { Some(speaker) => format!("[{speaker}] {}", segment.original), None => segment.original.clone() }
}
/// 主译文、次译文与额外目标语言译文（去空、去首尾空白）。
fn translations(segment: &SubtitleSegment) -> Vec<&str> {
    [segment.translated.as_deref(), segment.translated_secondary.as_deref()]
        .into_iter()
        .chain(segment.translated_extra.iter().map(|item| Some(item.as_str())))
        .filter_map(non_empty)
        .collect()
}
fn side_by_side(original: &str, lines: &[String]) -> String { if lines.is_empty() { original.to_string() } else { format!("{original} | {}", lines.join(" / ")) } }
fn cue_text(segment: &SubtitleSegment, variant: ExportVariant) -> Option<String> {
    let original = original_with_speaker(segment);
    let lines = translations(segment);
    match variant {
        ExportVariant::Bilingual => {
            let mut out = original;
            for text in &lines { out.push('\n'); out.push_str(text); }
            Some(out)
        }
        ExportVariant::Original => Some(original),
        ExportVariant::Translated => if lines.is_empty() { None } else { Some(lines.join("\n")) },
        ExportVariant::SideBySide => Some(if lines.is_empty() { original } else { format!("{original} | {}", lines.join(" / ")) }),
    }
}
fn format_cues(session: &SessionSummary, segments: &[SubtitleSegment], variant: ExportVariant, numbered: bool, sep: char, prefix: &str) -> String {
    let start_ms = session_start_ms(&session.started_at, segments);
    let mut cues = Vec::new();
    for segment in segments {
        let Some(text) = cue_text(segment, variant) else { continue };
        let (start, end) = cue_times(segment, start_ms);
        let number = if numbered { format!("{}\n", cues.len() + 1) } else { String::new() };
        cues.push(format!("{number}{} --> {}\n{text}", format_cue_time(start, sep), format_cue_time(end, sep)));
    }
    if cues.is_empty() { prefix.to_string() } else { format!("{prefix}{}\n", cues.join("\n\n")) }
}

const ASS_HEADER: &str = "[Script Info]\nScriptType: v4.00+\nPlayResX: 1920\nPlayResY: 1080\nWrapStyle: 0\n\n\
[V4+ Styles]\nFormat: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\n\
Style: Default,Arial,48,&H00FFFFFF,&H000000FF,&H00101010,&H80000000,0,0,0,0,100,100,0,0,1,2,1,2,20,20,30,1\n\n\
[Events]\nFormat: Layer, Start, End, Style, Name, Speaker, Effect, Text\n";

fn escape_ass_text(text: &str) -> String { text.replace('{', "\\{").replace('}', "\\}").replace("\r\n", "\n").replace('\n', "\\N") }
fn format_ass(session: &SessionSummary, segments: &[SubtitleSegment], variant: ExportVariant) -> String {
    let start_ms = session_start_ms(&session.started_at, segments);
    let mut out = String::from(ASS_HEADER);
    for segment in segments {
        let Some(text) = cue_text(segment, variant) else { continue };
        let (start, end) = cue_times(segment, start_ms);
        out.push_str(&format!("Dialogue: 0,{},{},Default,,0,0,0,{}\n", format_ass_time(start), format_ass_time(end), escape_ass_text(&text)));
    }
    out
}
fn local_clock(ts_ms: i64) -> String { Local.timestamp_millis_opt(ts_ms).single().map_or_else(|| "--:--:--".into(), |dt| dt.format("%H:%M:%S").to_string()) }
/// 文本类变体的公共首行与译文行：Translated 仅返回 `[ts]` 首行；SideBySide 已在首行拼好译文。
fn variant_parts(segment: &SubtitleSegment, variant: ExportVariant, ts: &str) -> (String, Vec<String>) {
    let original = original_with_speaker(segment);
    let lines: Vec<String> = translations(segment).into_iter().map(str::to_string).collect();
    let head = match variant {
        ExportVariant::Translated => format!("[{ts}]"),
        ExportVariant::SideBySide => format!("[{ts}] {}", side_by_side(&original, &lines)),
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
            ExportVariant::Original | ExportVariant::SideBySide => head,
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
            ExportVariant::Original | ExportVariant::SideBySide => out.push_str(&format!("\n{head}\n")),
        }
    }
    out
}
fn format_json(session: &SessionSummary, segments: &[SubtitleSegment]) -> AppResult<String> {
    let value = serde_json::json!({
        "version": 1, "format": "shio-subtitles", "exportedAt": now_rfc3339(),
        "session": {
            "id": session.id, "startedAt": session.started_at, "endedAt": session.ended_at, "sourceLang": session.source_lang,
            "targetLang": session.target_lang, "title": session.title, "favorite": session.favorite, "tags": session.tags, "summary": session.summary,
        },
        "segments": segments,
    });
    Ok(format!("{}\n", serde_json::to_string_pretty(&value)?))
}
fn filter_segments(segments: Vec<SubtitleSegment>, start_ms: Option<i64>, end_ms: Option<i64>) -> AppResult<Vec<SubtitleSegment>> {
    if let (Some(start), Some(end)) = (start_ms, end_ms) {
        if start > end { return Err(AppError::Validation("时间范围的开始不能晚于结束".into())); }
    }
    Ok(segments.into_iter().filter(|segment| start_ms.is_none_or(|start| segment.ts_ms >= start) && end_ms.is_none_or(|end| segment.ts_ms <= end)).collect())
}

impl SqliteHistoryStore {
    pub fn session_export(&self, session_id: i64, format: ExportFormat, variant: ExportVariant, start_ms: Option<i64>, end_ms: Option<i64>) -> AppResult<String> {
        let (session, segments) = self.load_session(session_id)?;
        let segments = filter_segments(segments, start_ms, end_ms)?;
        match format {
            ExportFormat::Markdown => Ok(format_markdown(&session, &segments, variant)),
            ExportFormat::Srt => Ok(format_cues(&session, &segments, variant, true, ',', "")),
            ExportFormat::Vtt => Ok(format_cues(&session, &segments, variant, false, '.', "WEBVTT\n\n")),
            ExportFormat::Ass => Ok(format_ass(&session, &segments, variant)),
            ExportFormat::Txt => Ok(format_txt(&segments, variant)),
            ExportFormat::Json => format_json(&session, &segments),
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
        fn seg<'a>(ts_ms: i64, original: &'a str, translated: Option<&'a str>, secondary: Option<&'a str>, speaker: Option<&'a str>, duration_ms: u32, skipped: bool, extra: &'a [String]) -> NewSegment<'a> {
            NewSegment { ts_ms, original, translated, translated_secondary: secondary, detected_lang: Some("en"), target_lang: Some("zh-CN"), speaker, duration_ms, latency_ms: 10, translated_extra: extra, edited: false, translation_skipped: skipped, asr_ms: 0, translate_ms: 0 }
        }
        store.add_segment(session, seg(start, "hello", Some("你好"), Some("bonjour"), Some("说话人 1"), 1_250, false, &extra)).unwrap();
        store.add_segment(session, seg(start + 2_000, "world", None, None, None, 500, true, &[])).unwrap();
        (dir, store, session, start)
    }
    fn export(store: &SqliteHistoryStore, session: i64, format: ExportFormat, variant: ExportVariant) -> String { store.session_export(session, format, variant, None, None).unwrap() }
    #[test]
    fn all_formats_variants_and_roundtrip() {
        let (_dir, store, session, start) = store_with_session();
        let ass = export(&store, session, ExportFormat::Ass, ExportVariant::Bilingual);
        assert!(ass.starts_with("[Script Info]\nScriptType: v4.00+\n") && ass.contains("Style: Default,Arial,48,") && ass.contains("Dialogue: 0,0:00:00.00,0:00:01.25,Default,,0,0,0,[说话人 1] hello\\N你好\\Nbonjour\\Nこんにちは\\N안녕하세요\n") && ass.contains("Dialogue: 0,0:00:02.00,0:00:02.50,Default,,0,0,0,world\n"));
        let translated = export(&store, session, ExportFormat::Ass, ExportVariant::Translated);
        assert!(translated.contains("你好\\Nbonjour\\Nこんにちは\\N안녕하세요\n") && !translated.contains("world"));
        let txt = export(&store, session, ExportFormat::Txt, ExportVariant::Bilingual);
        assert!(txt.contains("[说话人 1] hello\n你好\nbonjour\nこんにちは\n안녕하세요\n\n") && txt.contains("world\n") && !export(&store, session, ExportFormat::Txt, ExportVariant::Original).contains("你好"));
        assert!(export(&store, session, ExportFormat::Txt, ExportVariant::Translated).contains("你好 / bonjour / こんにちは / 안녕하세요"));
        let md = export(&store, session, ExportFormat::Markdown, ExportVariant::Bilingual);
        assert!(md.contains("# 翻译记录") && md.contains("- 语言：en → zh-CN") && md.contains("你好\nbonjour\nこんにちは\n안녕하세요\n") && md.contains("（未翻译）"));
        let md_translated = export(&store, session, ExportFormat::Markdown, ExportVariant::Translated);
        assert!(md_translated.contains("你好\nbonjour\nこんにちは\n안녕하세요") && md_translated.contains("（未翻译）") && !md_translated.contains("hello"));
        assert_eq!(export(&store, session, ExportFormat::Srt, ExportVariant::Original), "1\n00:00:00,000 --> 00:00:01,250\n[说话人 1] hello\n\n2\n00:00:02,000 --> 00:00:02,500\nworld\n");
        assert!(export(&store, session, ExportFormat::Vtt, ExportVariant::SideBySide).starts_with("WEBVTT\n\n00:00:00.000 --> 00:00:01.250\n[说话人 1] hello | 你好 / bonjour / こんにちは / 안녕하세요\n\n"));
        assert_eq!((store.session_export(session, ExportFormat::Srt, ExportVariant::Original, Some(start + 1_000), Some(start + 3_000)).unwrap(), store.session_export(session, ExportFormat::Vtt, ExportVariant::Original, Some(start + 10_000), None).unwrap(), store.session_export(session, ExportFormat::Srt, ExportVariant::Original, Some(10), Some(5)).is_err()), ("1\n00:00:02,000 --> 00:00:02,500\nworld\n".to_string(), "WEBVTT\n\n".to_string(), true));
        let json = export(&store, session, ExportFormat::Json, ExportVariant::Original);
        let parsed: serde_json::Value = serde_json::from_str(&json).unwrap();
        assert_eq!((parsed["version"].as_u64(), parsed["format"].as_str(), parsed["session"]["sourceLang"].as_str(), parsed["segments"].as_array().unwrap().len(), parsed["segments"][0]["translatedExtra"][0].as_str(), parsed["segments"][1]["translationSkipped"].as_bool()), (Some(1), Some("shio-subtitles"), Some("en"), 2, Some("こんにちは"), Some(true)));
        let imported = store.import_subtitles("json", &json).unwrap();
        let segments = store.session_segments(imported).unwrap();
        assert_ne!(imported, session);
        assert_eq!((segments.len(), segments[0].original.as_str(), segments[0].translated.as_deref(), segments[0].translated_secondary.as_deref(), segments[0].speaker.as_deref(), segments[0].translated_extra.clone(), segments[1].translation_skipped, segments[1].translated.is_none()), (2, "hello", Some("你好"), Some("bonjour"), Some("说话人 1"), vec!["こんにちは".to_string(), "안녕하세요".to_string()], true, true));
    }
}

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
        match self {
            Self::Markdown => "md",
            Self::Srt => "srt",
            Self::Vtt => "vtt",
            Self::Ass => "ass",
            Self::Txt => "txt",
            Self::Json => "json",
        }
    }

    pub fn filter(self) -> (&'static str, &'static [&'static str]) {
        match self {
            Self::Markdown => ("Markdown", &["md"]),
            Self::Srt => ("SubRip", &["srt"]),
            Self::Vtt => ("WebVTT", &["vtt"]),
            Self::Ass => ("Advanced SubStation Alpha", &["ass"]),
            Self::Txt => ("Plain Text", &["txt"]),
            Self::Json => ("JSON", &["json"]),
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
    let (h, m, s) = (total / 3_600_000, total / 60_000 % 60, total / 1000 % 60);
    format!("{h:02}:{m:02}:{s:02}{sep}{:03}", total % 1000)
}

fn format_ass_time(ms: i64) -> String {
    let total = ms.max(0);
    let (h, m, s) = (total / 3_600_000, total / 60_000 % 60, total / 1000 % 60);
    let cs = (total % 1000) / 10;
    format!("{h}:{m:02}:{s:02}.{cs:02}")
}

fn non_empty(text: Option<&str>) -> Option<&str> {
    text.map(str::trim).filter(|value| !value.is_empty())
}

fn original_with_speaker(segment: &SubtitleSegment) -> String {
    match non_empty(segment.speaker.as_deref()) {
        Some(speaker) => format!("[{speaker}] {}", segment.original),
        None => segment.original.clone(),
    }
}

/// 主译文、次译文与额外目标语言译文（去空、去首尾空白）。
fn translations(segment: &SubtitleSegment) -> Vec<&str> {
    let mut out = Vec::new();
    if let Some(text) = non_empty(segment.translated.as_deref()) {
        out.push(text);
    }
    if let Some(text) = non_empty(segment.translated_secondary.as_deref()) {
        out.push(text);
    }
    for extra in &segment.translated_extra {
        if let Some(text) = non_empty(Some(extra.as_str())) {
            out.push(text);
        }
    }
    out
}

fn cue_text(segment: &SubtitleSegment, variant: ExportVariant) -> Option<String> {
    let original = original_with_speaker(segment);
    let lines = translations(segment);
    match variant {
        ExportVariant::Bilingual => {
            let mut out = original;
            for text in &lines {
                out.push('\n');
                out.push_str(text);
            }
            Some(out)
        }
        ExportVariant::Original => Some(original),
        ExportVariant::Translated => {
            if lines.is_empty() {
                None
            } else {
                Some(lines.join("\n"))
            }
        }
        ExportVariant::SideBySide => {
            if lines.is_empty() {
                Some(original)
            } else {
                Some(format!("{original} | {}", lines.join(" / ")))
            }
        }
    }
}

fn format_cues(session: &SessionSummary, segments: &[SubtitleSegment], variant: ExportVariant, numbered: bool, sep: char, prefix: &str) -> String {
    let start_ms = session_start_ms(&session.started_at, segments);
    let mut cues = Vec::new();
    for segment in segments {
        let Some(text) = cue_text(segment, variant) else {
            continue;
        };
        let (start, end) = cue_times(segment, start_ms);
        let mut cue = if numbered { format!("{}\n", cues.len() + 1) } else { String::new() };
        cue.push_str(&format!("{} --> {}\n{}", format_cue_time(start, sep), format_cue_time(end, sep), text));
        cues.push(cue);
    }
    if cues.is_empty() {
        prefix.to_string()
    } else {
        format!("{prefix}{}\n", cues.join("\n\n"))
    }
}

const ASS_HEADER: &str = "[Script Info]\nScriptType: v4.00+\nPlayResX: 1920\nPlayResY: 1080\nWrapStyle: 0\n\n\
[V4+ Styles]\nFormat: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\n\
Style: Default,Arial,48,&H00FFFFFF,&H000000FF,&H00101010,&H80000000,0,0,0,0,100,100,0,0,1,2,1,2,20,20,30,1\n\n\
[Events]\nFormat: Layer, Start, End, Style, Name, Speaker, Effect, Text\n";

fn escape_ass_text(text: &str) -> String {
    text.replace('{', "\\{").replace('}', "\\}").replace("\r\n", "\n").replace('\n', "\\N")
}

fn format_ass(session: &SessionSummary, segments: &[SubtitleSegment], variant: ExportVariant) -> String {
    let start_ms = session_start_ms(&session.started_at, segments);
    let mut out = String::from(ASS_HEADER);
    for segment in segments {
        let Some(text) = cue_text(segment, variant) else {
            continue;
        };
        let (start, end) = cue_times(segment, start_ms);
        out.push_str(&format!("Dialogue: 0,{},{},Default,,0,0,0,{}\n", format_ass_time(start), format_ass_time(end), escape_ass_text(&text)));
    }
    out
}

fn local_clock(ts_ms: i64) -> String {
    Local.timestamp_millis_opt(ts_ms).single().map_or_else(|| "--:--:--".into(), |dt| dt.format("%H:%M:%S").to_string())
}

fn format_txt(segments: &[SubtitleSegment], variant: ExportVariant) -> String {
    let mut blocks = Vec::new();
    for segment in segments {
        let ts = local_clock(segment.ts_ms);
        let original = original_with_speaker(segment);
        let lines = translations(segment);
        let block = match variant {
            ExportVariant::Bilingual => {
                let mut out = format!("[{ts}] {original}");
                for text in &lines {
                    out.push('\n');
                    out.push_str(text);
                }
                out
            }
            ExportVariant::Original => format!("[{ts}] {original}"),
            ExportVariant::Translated => {
                if lines.is_empty() {
                    continue;
                }
                format!("[{ts}] {}", lines.join(" / "))
            }
            ExportVariant::SideBySide => {
                if lines.is_empty() {
                    format!("[{ts}] {original}")
                } else {
                    format!("[{ts}] {original} | {}", lines.join(" / "))
                }
            }
        };
        blocks.push(block);
    }
    if blocks.is_empty() {
        String::new()
    } else {
        format!("{}\n", blocks.join("\n\n"))
    }
}

fn format_markdown(session: &SessionSummary, segments: &[SubtitleSegment], variant: ExportVariant) -> String {
    let ended = session.ended_at.as_deref().unwrap_or("进行中");
    let mut out = String::from("# 翻译记录\n\n");
    if let Some(title) = session.title.as_deref() {
        out.push_str(&format!("- 标题：{title}\n"));
    }
    out.push_str(&format!(
        "- 时间：{} ~ {ended}\n- 语言：{} → {}\n- 段数：{}\n\n## 字幕\n",
        session.started_at,
        session.source_lang,
        session.target_lang,
        segments.len()
    ));
    for segment in segments {
        let ts = local_clock(segment.ts_ms);
        let original = original_with_speaker(segment);
        let lines = translations(segment);
        match variant {
            ExportVariant::Bilingual => {
                out.push_str(&format!("\n[{ts}] {original}\n"));
                match non_empty(segment.translated.as_deref()) {
                    Some(translated) => out.push_str(translated),
                    None => out.push_str("（未翻译）"),
                }
                if let Some(secondary) = non_empty(segment.translated_secondary.as_deref()) {
                    out.push('\n');
                    out.push_str(secondary);
                }
                for extra in &segment.translated_extra {
                    if let Some(text) = non_empty(Some(extra.as_str())) {
                        out.push('\n');
                        out.push_str(text);
                    }
                }
                out.push('\n');
            }
            ExportVariant::Original => out.push_str(&format!("\n[{ts}] {original}\n")),
            ExportVariant::Translated => {
                out.push_str(&format!("\n[{ts}]\n"));
                if lines.is_empty() {
                    out.push_str("（未翻译）");
                } else {
                    out.push_str(&lines.join("\n"));
                }
                out.push('\n');
            }
            ExportVariant::SideBySide => {
                if lines.is_empty() {
                    out.push_str(&format!("\n[{ts}] {original}\n"));
                } else {
                    out.push_str(&format!("\n[{ts}] {original} | {}\n", lines.join(" / ")));
                }
            }
        }
    }
    out
}

fn format_json(session: &SessionSummary, segments: &[SubtitleSegment]) -> AppResult<String> {
    let value = serde_json::json!({
        "version": 1,
        "format": "shio-subtitles",
        "exportedAt": now_rfc3339(),
        "session": {
            "id": session.id,
            "startedAt": session.started_at,
            "endedAt": session.ended_at,
            "sourceLang": session.source_lang,
            "targetLang": session.target_lang,
            "title": session.title,
            "favorite": session.favorite,
            "tags": session.tags,
            "summary": session.summary,
        },
        "segments": segments,
    });
    Ok(format!("{}\n", serde_json::to_string_pretty(&value)?))
}

fn filter_segments(segments: Vec<SubtitleSegment>, start_ms: Option<i64>, end_ms: Option<i64>) -> AppResult<Vec<SubtitleSegment>> {
    if let (Some(start), Some(end)) = (start_ms, end_ms) {
        if start > end {
            return Err(AppError::Validation("时间范围的开始不能晚于结束".into()));
        }
    }
    Ok(segments
        .into_iter()
        .filter(|segment| start_ms.is_none_or(|start| segment.ts_ms >= start) && end_ms.is_none_or(|end| segment.ts_ms <= end))
        .collect())
}

impl SqliteHistoryStore {
    pub(super) fn session_export(
        &self,
        session_id: i64,
        format: ExportFormat,
        variant: ExportVariant,
        start_ms: Option<i64>,
        end_ms: Option<i64>,
    ) -> AppResult<String> {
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
        store
            .add_segment(
                session,
                NewSegment {
                    ts_ms: start,
                    original: "hello",
                    translated: Some("你好"),
                    translated_secondary: Some("bonjour"),
                    detected_lang: Some("en"),
                    target_lang: Some("zh-CN"),
                    speaker: Some("说话人 1"),
                    duration_ms: 1_250,
                    latency_ms: 10,
                    translated_extra: &extra,
                    edited: false,
                    translation_skipped: false,
                    asr_ms: 0,
                    translate_ms: 0,
                },
            )
            .unwrap();
        store
            .add_segment(
                session,
                NewSegment {
                    ts_ms: start + 2_000,
                    original: "world",
                    translated: None,
                    translated_secondary: None,
                    detected_lang: Some("en"),
                    target_lang: Some("zh-CN"),
                    speaker: None,
                    duration_ms: 500,
                    latency_ms: 10,
                    translated_extra: &[],
                    edited: false,
                    translation_skipped: true,
                    asr_ms: 0,
                    translate_ms: 0,
                },
            )
            .unwrap();
        (dir, store, session, start)
    }

    #[test]
    fn ass_export_has_header_dialogue_and_centisecond_timing() {
        let (_dir, store, session, _start) = store_with_session();
        let ass = store.session_export(session, ExportFormat::Ass, ExportVariant::Bilingual, None, None).unwrap();
        assert!(ass.starts_with("[Script Info]\nScriptType: v4.00+\n"), "{ass}");
        assert!(ass.contains("[V4+ Styles]"));
        assert!(ass.contains("Style: Default,Arial,48,"));
        assert!(ass.contains("[Events]\nFormat: Layer, Start, End, Style, Name, Speaker, Effect, Text\n"));
        assert!(ass.contains("Dialogue: 0,0:00:00.00,0:00:01.25,Default,,0,0,0,[说话人 1] hello\\N你好\\Nbonjour\\Nこんにちは\\N안녕하세요\n"), "{ass}");
        assert!(ass.contains("Dialogue: 0,0:00:02.00,0:00:02.50,Default,,0,0,0,world\n"));
        let original = store.session_export(session, ExportFormat::Ass, ExportVariant::Original, None, None).unwrap();
        assert!(original.contains("Dialogue: 0,0:00:00.00,0:00:01.25,Default,,0,0,0,[说话人 1] hello\n"));
        assert!(original.contains("Dialogue: 0,0:00:02.00,0:00:02.50,Default,,0,0,0,world\n"));
        let translated = store.session_export(session, ExportFormat::Ass, ExportVariant::Translated, None, None).unwrap();
        assert!(translated.contains("Dialogue: 0,0:00:00.00,0:00:01.25,Default,,0,0,0,你好\\Nbonjour\\Nこんにちは\\N안녕하세요\n"));
        assert!(!translated.contains("world"), "无译文段在 translated 变体中被跳过");
        let side = store.session_export(session, ExportFormat::Ass, ExportVariant::SideBySide, None, None).unwrap();
        assert!(side.contains("Dialogue: 0,0:00:00.00,0:00:01.25,Default,,0,0,0,[说话人 1] hello | 你好 / bonjour / こんにちは / 안녕하세요\n"));
    }

    #[test]
    fn txt_and_markdown_variants_render_original_translated_and_side_by_side() {
        let (_dir, store, session, _start) = store_with_session();
        let txt = store.session_export(session, ExportFormat::Txt, ExportVariant::Bilingual, None, None).unwrap();
        assert!(txt.contains("[说话人 1] hello\n你好\nbonjour\nこんにちは\n안녕하세요\n\n"));
        assert!(txt.contains("world\n"));
        assert!(txt.ends_with('\n'));

        let txt_original = store.session_export(session, ExportFormat::Txt, ExportVariant::Original, None, None).unwrap();
        assert!(txt_original.contains("[说话人 1] hello\n\n"));
        assert!(!txt_original.contains("你好"));
        let txt_translated = store.session_export(session, ExportFormat::Txt, ExportVariant::Translated, None, None).unwrap();
        assert!(txt_translated.contains("你好 / bonjour / こんにちは / 안녕하세요"));
        assert!(!txt_translated.contains("world"));
        let txt_side = store.session_export(session, ExportFormat::Txt, ExportVariant::SideBySide, None, None).unwrap();
        assert!(txt_side.contains("[说话人 1] hello | 你好 / bonjour / こんにちは / 안녕하세요"));
        assert!(txt_side.contains("world"));

        let md = store.session_export(session, ExportFormat::Markdown, ExportVariant::Bilingual, None, None).unwrap();
        assert!(md.contains("你好\nbonjour\nこんにちは\n안녕하세요\n"), "{md}");
        assert!(md.contains("（未翻译）"));
        let md_original = store.session_export(session, ExportFormat::Markdown, ExportVariant::Original, None, None).unwrap();
        assert!(md_original.contains("[说话人 1] hello"));
        assert!(!md_original.contains("[说话人 1] hello\n你好"), "原文导出不应包含译文行（标题沿用自动生成的会话标题）：{md_original}");
        let md_translated = store.session_export(session, ExportFormat::Markdown, ExportVariant::Translated, None, None).unwrap();
        assert!(md_translated.contains("你好\nbonjour\nこんにちは\n안녕하세요"));
        assert!(md_translated.contains("（未翻译）"));
        assert!(!md_translated.contains("hello"));
        let md_side = store.session_export(session, ExportFormat::Markdown, ExportVariant::SideBySide, None, None).unwrap();
        assert!(md_side.contains("[说话人 1] hello | 你好 / bonjour / こんにちは / 안녕하세요"));
    }

    #[test]
    fn cue_variants_and_time_range_filtering() {
        let (_dir, store, session, start) = store_with_session();
        let srt_original = store.session_export(session, ExportFormat::Srt, ExportVariant::Original, None, None).unwrap();
        assert_eq!(srt_original, "1\n00:00:00,000 --> 00:00:01,250\n[说话人 1] hello\n\n2\n00:00:02,000 --> 00:00:02,500\nworld\n");
        let srt_translated = store.session_export(session, ExportFormat::Srt, ExportVariant::Translated, None, None).unwrap();
        assert_eq!(srt_translated, "1\n00:00:00,000 --> 00:00:01,250\n你好\nbonjour\nこんにちは\n안녕하세요\n");
        let srt_side = store.session_export(session, ExportFormat::Srt, ExportVariant::SideBySide, None, None).unwrap();
        assert_eq!(
            srt_side,
            "1\n00:00:00,000 --> 00:00:01,250\n[说话人 1] hello | 你好 / bonjour / こんにちは / 안녕하세요\n\n2\n00:00:02,000 --> 00:00:02,500\nworld\n"
        );
        let vtt_side = store.session_export(session, ExportFormat::Vtt, ExportVariant::SideBySide, None, None).unwrap();
        assert!(vtt_side.starts_with("WEBVTT\n\n00:00:00.000 --> 00:00:01.250\n[说话人 1] hello | 你好 / bonjour / こんにちは / 안녕하세요\n\n"));

        // 时间范围只保留范围内的段，cue 时间仍相对会话开始
        let ranged = store.session_export(session, ExportFormat::Srt, ExportVariant::Original, Some(start + 1_000), Some(start + 3_000)).unwrap();
        assert_eq!(ranged, "1\n00:00:02,000 --> 00:00:02,500\nworld\n");
        let empty = store.session_export(session, ExportFormat::Vtt, ExportVariant::Original, Some(start + 10_000), None).unwrap();
        assert_eq!(empty, "WEBVTT\n\n");
        let err = store.session_export(session, ExportFormat::Srt, ExportVariant::Original, Some(10), Some(5)).unwrap_err();
        assert!(matches!(err, AppError::Validation(_)));
    }

    #[test]
    fn json_export_contains_full_segments_and_roundtrips_through_import() {
        let (_dir, store, session, _start) = store_with_session();
        let json = store.session_export(session, ExportFormat::Json, ExportVariant::Original, None, None).unwrap();
        let parsed: serde_json::Value = serde_json::from_str(&json).unwrap();
        assert_eq!(parsed["version"], 1);
        assert_eq!(parsed["format"], "shio-subtitles");
        assert_eq!(parsed["session"]["sourceLang"], "en");
        assert_eq!(parsed["segments"].as_array().unwrap().len(), 2);
        assert_eq!(parsed["segments"][0]["translatedExtra"][0], "こんにちは");
        assert_eq!(parsed["segments"][0]["speaker"], "说话人 1");
        assert_eq!(parsed["segments"][1]["translationSkipped"], true);

        let imported = store.import_subtitles("json", &json).unwrap();
        assert_ne!(imported, session);
        let segments = store.session_segments(imported).unwrap();
        assert_eq!(segments.len(), 2);
        assert_eq!(segments[0].original, "hello");
        assert_eq!(segments[0].translated.as_deref(), Some("你好"));
        assert_eq!(segments[0].translated_secondary.as_deref(), Some("bonjour"));
        assert_eq!(segments[0].translated_extra, vec!["こんにちは", "안녕하세요"]);
        assert_eq!(segments[0].speaker.as_deref(), Some("说话人 1"));
        assert!(segments[1].translation_skipped);
        assert_eq!(segments[1].translated, None);
    }
}

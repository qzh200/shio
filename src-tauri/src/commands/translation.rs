//! 翻译辅助命令：术语表导入导出、翻译缓存清理与 Docker 检测。
use crate::domain::error::{AppError, AppResult};
use crate::domain::settings::{GlossaryProfile, MAX_GLOSSARY_CHARS};
use crate::state::AppState;
use serde::{Deserialize, Serialize};
use std::path::Path;
use tauri::{AppHandle, State};
use tauri_plugin_dialog::DialogExt;
#[derive(Deserialize)]
struct GlossaryDraft { #[serde(default)] id: Option<String>, #[serde(default)] name: Option<String>, content: String }
#[derive(Deserialize)]
#[serde(untagged)]
enum GlossaryFile { List(Vec<GlossaryDraft>), Wrapped { profiles: Vec<GlossaryDraft> } }
#[derive(Serialize)]
struct GlossaryExport<'a> { profiles: &'a [GlossaryProfile] }
fn new_profile_id() -> String { format!("{:016x}", rand::random::<u64>()) }
fn normalize_profiles(items: Vec<GlossaryDraft>, fallback_name: &str) -> AppResult<Vec<GlossaryProfile>> {
    items.into_iter().enumerate().map(|(index, draft)| {
        let name = draft.name.map(|n| n.trim().to_string()).filter(|n| !n.is_empty()).unwrap_or_else(|| if index == 0 { fallback_name.to_string() } else { format!("{fallback_name} {}", index + 1) });
        if draft.content.chars().count() > MAX_GLOSSARY_CHARS { return Err(AppError::Validation(format!("术语表「{name}」不能超过 {MAX_GLOSSARY_CHARS} 个字符"))); }
        let id = draft.id.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).unwrap_or_else(new_profile_id);
        Ok(GlossaryProfile { id, name, content: draft.content })
    }).collect()
}
fn file_stem_name(path: &Path) -> String { path.file_stem().and_then(|s| s.to_str()).map(str::trim).filter(|s| !s.is_empty()).unwrap_or("术语表").to_string() }
fn parse_glossary_file(path: &Path) -> AppResult<Vec<GlossaryProfile>> {
    let raw = std::fs::read_to_string(path).map_err(|err| AppError::Io(format!("读取术语表文件失败：{err}")))?;
    let (text, stem) = (raw.strip_prefix('\u{feff}').unwrap_or(&raw), file_stem_name(path));
    let is_json = path.extension().and_then(|e| e.to_str()).map(|e| e.eq_ignore_ascii_case("json")).unwrap_or(false);
    if !is_json { return normalize_profiles(vec![GlossaryDraft { id: None, name: Some(stem.clone()), content: text.to_string() }], &stem); }
    let parsed: GlossaryFile = serde_json::from_str(text).map_err(|err| AppError::Validation(format!("术语表文件格式无效：{err}")))?;
    let drafts = match parsed { GlossaryFile::List(items) => items, GlossaryFile::Wrapped { profiles } => profiles };
    normalize_profiles(drafts, &stem)
}
#[tauri::command]
pub async fn import_glossary(app: AppHandle) -> AppResult<Vec<GlossaryProfile>> {
    tauri::async_runtime::spawn_blocking(move || -> AppResult<Vec<GlossaryProfile>> {
        let picked = app.dialog().file().add_filter("术语表", &["json", "csv", "txt"]).blocking_pick_file();
        let Some(file_path) = picked else { return Ok(Vec::new()) };
        parse_glossary_file(&file_path.into_path().map_err(|err| AppError::Io(format!("文件路径无效：{err}")))?)
    }).await.map_err(|err| AppError::Io(format!("导入术语表任务异常终止：{err}")))?
}
pub(crate) fn glossary_export_body(profiles: &[GlossaryProfile]) -> AppResult<String> { Ok(serde_json::to_string_pretty(&GlossaryExport { profiles })?) }
#[tauri::command]
pub async fn export_glossary(app: AppHandle, profiles: Vec<GlossaryProfile>) -> AppResult<Option<String>> {
    let body = glossary_export_body(&profiles)?;
    tauri::async_runtime::spawn_blocking(move || crate::commands::save_text_with_dialog(&app, "shio-glossary.json", &body, ("JSON", &["json"])))
        .await.map_err(|err| AppError::Io(format!("导出术语表任务异常终止：{err}")))?
}
#[tauri::command]
pub fn clear_translation_cache(state: State<'_, AppState>) -> u32 { state.translation_cache.clear() }
#[tauri::command]
pub async fn detect_docker() -> Option<String> {
    tauri::async_runtime::spawn_blocking(|| {
        let mut cmd = std::process::Command::new("docker"); cmd.arg("--version");
        #[cfg(target_os = "windows")]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x0800_0000);
        }
        let output = cmd.output().ok()?; if !output.status.success() { return None; }
        String::from_utf8_lossy(&output.stdout).lines().map(str::trim).find(|l| !l.is_empty()).map(str::to_string)
    }).await.ok().flatten()
}

#[cfg(test)]
mod tests {
    use super::*;
    use tauri::Manager;
    #[test]
    fn parse_glossary_files_text_and_json_variants() {
        let dir = tempfile::tempdir().unwrap();
        let text = dir.path().join("我的术语.txt");
        std::fs::write(&text, "\u{feff}hello = 你好\nworld = 世界").unwrap();
        let parsed = parse_glossary_file(&text).unwrap();
        assert_eq!(parsed.len(), 1);
        assert_eq!((parsed[0].name.as_str(), parsed[0].content.as_str()), ("我的术语", "hello = 你好\nworld = 世界"));
        assert_eq!(parsed[0].id.len(), 16);
        let csv = dir.path().join("terms.csv");
        std::fs::write(&csv, "a=b").unwrap();
        assert_eq!(parse_glossary_file(&csv).unwrap()[0].name, "terms");
        let no_name = dir.path().join(" .txt");
        std::fs::write(&no_name, "x").unwrap();
        assert!(!parse_glossary_file(&no_name).unwrap()[0].name.is_empty());
        let json_list = dir.path().join("list.json");
        std::fs::write(&json_list, r#"[{"content":"a=b"},{"name":"  ","content":"c=d"},{"id":"custom-id","name":" 自定义 ","content":"e=f"}]"#).unwrap();
        let parsed = parse_glossary_file(&json_list).unwrap();
        assert_eq!(parsed.iter().map(|p| (p.id.as_str(), p.name.as_str())).collect::<Vec<_>>(), vec![(parsed[0].id.as_str(), "list"), (parsed[1].id.as_str(), "list 2"), ("custom-id", "自定义")]);
        assert_eq!(parsed[0].id, parsed[0].id.trim());
        let wrapped = dir.path().join("wrapped.JSON");
        std::fs::write(&wrapped, r#"{"profiles":[{"id":" ","name":"A","content":"x"}]}"#).unwrap();
        let parsed = parse_glossary_file(&wrapped).unwrap();
        assert_eq!((parsed.len(), parsed[0].name.as_str(), parsed[0].id.len()), (1, "A", 16));
        let bad = dir.path().join("bad.json");
        std::fs::write(&bad, "{not json").unwrap();
        assert!(matches!(parse_glossary_file(&bad).unwrap_err(), AppError::Validation(_)));
        let too_long = dir.path().join("long.txt");
        std::fs::write(&too_long, "a".repeat(MAX_GLOSSARY_CHARS + 1)).unwrap();
        assert!(matches!(parse_glossary_file(&too_long).unwrap_err(), AppError::Validation(_)));
        assert!(matches!(parse_glossary_file(&dir.path().join("missing.txt")).unwrap_err(), AppError::Io(_)));
        let body = glossary_export_body(&parsed).unwrap();
        let value: serde_json::Value = serde_json::from_str(&body).unwrap();
        assert_eq!(value["profiles"][0]["name"], "A");
        assert_ne!(new_profile_id(), new_profile_id());
    }
    #[tokio::test]
    async fn cache_command_and_docker_detection() {
        let dir = tempfile::tempdir().unwrap();
        let state = crate::state::AppState::initialize(dir.path().to_path_buf(), std::sync::Arc::new(|_| {})).unwrap();
        state.translation_cache.put("k".into(), crate::providers::TranslateOutput::new("v", None, "p"));
        let app = tauri::test::mock_app(); app.manage(state);
        let st = app.state::<crate::state::AppState>();
        assert_eq!(clear_translation_cache(st.clone()), 1);
        assert_eq!(clear_translation_cache(st), 0);
        let _ = detect_docker().await;
    }
}

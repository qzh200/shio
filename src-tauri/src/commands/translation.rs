//! 翻译辅助命令：术语表导入导出、翻译缓存清理与 Docker 检测。
use crate::domain::error::{AppError, AppResult};
use crate::domain::settings::{GlossaryProfile, MAX_GLOSSARY_CHARS};
use crate::state::AppState;
use serde::{Deserialize, Serialize};
use std::path::Path;
use tauri::{AppHandle, State};
use tauri_plugin_dialog::DialogExt;

#[derive(Deserialize)]
struct GlossaryDraft {
    #[serde(default)]
    id: Option<String>,
    #[serde(default)]
    name: Option<String>,
    content: String,
}

#[derive(Deserialize)]
#[serde(untagged)]
enum GlossaryFile {
    List(Vec<GlossaryDraft>),
    Wrapped { profiles: Vec<GlossaryDraft> },
}

#[derive(Serialize)]
struct GlossaryExport<'a> {
    profiles: &'a [GlossaryProfile],
}

fn new_profile_id() -> String {
    format!("{:016x}", rand::random::<u64>())
}

fn normalize_profiles(items: Vec<GlossaryDraft>, fallback_name: &str) -> AppResult<Vec<GlossaryProfile>> {
    items
        .into_iter()
        .enumerate()
        .map(|(index, draft)| {
            let name = draft.name.map(|n| n.trim().to_string()).filter(|n| !n.is_empty()).unwrap_or_else(|| if index == 0 { fallback_name.to_string() } else { format!("{fallback_name} {}", index + 1) });
            if draft.content.chars().count() > MAX_GLOSSARY_CHARS {
                return Err(AppError::Validation(format!("术语表「{name}」不能超过 {MAX_GLOSSARY_CHARS} 个字符")));
            }
            let id = draft.id.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).unwrap_or_else(new_profile_id);
            Ok(GlossaryProfile { id, name, content: draft.content })
        })
        .collect()
}

fn file_stem_name(path: &Path) -> String {
    path.file_stem().and_then(|s| s.to_str()).map(str::trim).filter(|s| !s.is_empty()).unwrap_or("术语表").to_string()
}

fn parse_glossary_file(path: &Path) -> AppResult<Vec<GlossaryProfile>> {
    let raw = std::fs::read_to_string(path).map_err(|err| AppError::Io(format!("读取术语表文件失败：{err}")))?;
    let text = raw.strip_prefix('\u{feff}').unwrap_or(&raw);
    let stem = file_stem_name(path);
    let is_json = path.extension().and_then(|e| e.to_str()).map(|e| e.eq_ignore_ascii_case("json")).unwrap_or(false);
    if !is_json {
        return normalize_profiles(vec![GlossaryDraft { id: None, name: Some(stem.clone()), content: text.to_string() }], &stem);
    }
    let parsed: GlossaryFile = serde_json::from_str(text).map_err(|err| AppError::Validation(format!("术语表文件格式无效：{err}")))?;
    let drafts = match parsed {
        GlossaryFile::List(items) => items,
        GlossaryFile::Wrapped { profiles } => profiles,
    };
    normalize_profiles(drafts, &stem)
}

#[tauri::command]
pub async fn import_glossary(app: AppHandle) -> AppResult<Vec<GlossaryProfile>> {
    tauri::async_runtime::spawn_blocking(move || -> AppResult<Vec<GlossaryProfile>> {
        let picked = app.dialog().file().add_filter("术语表", &["json", "csv", "txt"]).blocking_pick_file();
        let Some(file_path) = picked else {
            return Ok(Vec::new());
        };
        let path = file_path.into_path().map_err(|err| AppError::Io(format!("文件路径无效：{err}")))?;
        parse_glossary_file(&path)
    })
    .await
    .map_err(|err| AppError::Io(format!("导入术语表任务异常终止：{err}")))?
}

#[tauri::command]
pub async fn export_glossary(app: AppHandle, profiles: Vec<GlossaryProfile>) -> AppResult<Option<String>> {
    let body = serde_json::to_string_pretty(&GlossaryExport { profiles: &profiles })?;
    tauri::async_runtime::spawn_blocking(move || crate::commands::save_text_with_dialog(&app, "shio-glossary.json", &body, ("JSON", &["json"])))
        .await
        .map_err(|err| AppError::Io(format!("导出术语表任务异常终止：{err}")))?
}

#[tauri::command]
pub fn clear_translation_cache(state: State<'_, AppState>) -> u32 {
    state.translation_cache.clear()
}

#[tauri::command]
pub async fn detect_docker() -> Option<String> {
    tauri::async_runtime::spawn_blocking(|| {
        let mut cmd = std::process::Command::new("docker");
        cmd.arg("--version");
        #[cfg(target_os = "windows")]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x0800_0000);
        }
        let output = cmd.output().ok()?;
        if !output.status.success() {
            return None;
        }
        let stdout = String::from_utf8_lossy(&output.stdout);
        let line = stdout.lines().map(str::trim).find(|l| !l.is_empty())?;
        Some(line.to_string())
    })
    .await
    .ok()
    .flatten()
}

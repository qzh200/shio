use crate::audio::{self, AudioDeviceInfo};
use crate::commands::overlay::*;
use crate::commands::save_text_with_dialog;
use crate::domain::error::{AppError, AppResult};
use crate::domain::settings::*;
use crate::frontend_events::EVENT_SETTINGS_CHANGED;
use crate::paths;
use crate::shortcuts::{self, ShortcutRegistration};
use crate::state::AppState;
use crate::storage::history_store::HistoryStore;
use crate::storage::secrets;
use chrono::Local;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{AppHandle, Emitter, State};
use tauri_plugin_autostart::ManagerExt;
type H = AppHandle;
type St<'a> = State<'a, AppState>;
type Res<T> = AppResult<T>;
type Str = String;
const DIAGNOSTICS_LOG_LINES: usize = 150;
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SecretStatus {
    pub asr_openai: bool,
    pub translation_deepl: bool,
    pub translation_microsoft: bool,
    pub translation_llm: bool,
    pub translation_libretranslate: bool,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ApiKeyField {
    AsrOpenai,
    TranslationDeepl,
    TranslationMicrosoft,
    TranslationLlm,
    TranslationLibretranslate,
}
impl ApiKeyField {
    pub fn parse(field: &str) -> AppResult<Self> {
        let bad = || AppError::Validation(format!("不支持的 API Key 字段：{field}"));
        match field {
            "asrOpenai" => Ok(Self::AsrOpenai),
            "translationDeepl" => Ok(Self::TranslationDeepl),
            "translationMicrosoft" => Ok(Self::TranslationMicrosoft),
            "translationLlm" => Ok(Self::TranslationLlm),
            "translationLibretranslate" => Ok(Self::TranslationLibretranslate),
            _ => Err(bad()),
        }
    }
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SettingsResetSection {
    Audio,
    Asr,
    Translation,
    Network,
    Overlay,
    Appearance,
    Shortcuts,
}
impl SettingsResetSection {
    pub fn parse(section: &str) -> AppResult<Self> {
        let bad = || AppError::Validation(format!("不支持的设置分区：{section}"));
        match section {
            "audio" => Ok(Self::Audio),
            "asr" => Ok(Self::Asr),
            "translation" => Ok(Self::Translation),
            "network" => Ok(Self::Network),
            "overlay" => Ok(Self::Overlay),
            "appearance" => Ok(Self::Appearance),
            "shortcuts" => Ok(Self::Shortcuts),
            _ => Err(bad()),
        }
    }
}
pub(crate) fn secret_status_from(settings: &Settings) -> SecretStatus {
    let has = |key: &str| !key.trim().is_empty();
    SecretStatus {
        asr_openai: has(&settings.asr.openai.api_key),
        translation_deepl: has(&settings.translation.deepl.api_key),
        translation_microsoft: has(&settings.translation.microsoft.api_key),
        translation_llm: has(&settings.translation.llm.api_key),
        translation_libretranslate: has(&settings.translation.libretranslate.api_key),
    }
}
fn deep_merge(base: &mut Value, patch: &Value) {
    match (base, patch) {
        (Value::Object(b), Value::Object(p)) => {
            for (k, v) in p {
                match b.get_mut(k) {
                    Some(e) => deep_merge(e, v),
                    None => *b.entry(k.clone()).or_insert_with(|| v.clone()) = v.clone(),
                }
            }
        }
        (slot, replacement) => *slot = replacement.clone(),
    }
}
pub(crate) fn resolve_draft_settings(state: &AppState, draft: Option<Settings>) -> Settings {
    let stored = state.settings.read().unwrap().clone();
    let mut draft = draft.unwrap_or_else(|| stored.clone());
    secrets::keep_stored_keys(&stored, &mut draft);
    draft
}
pub(crate) fn redacted_settings(state: &AppState) -> Settings {
    secrets::redact(&state.settings.read().unwrap())
}
pub(crate) fn emit_changed(app: &AppHandle, redacted: &Settings) {
    if let Err(err) = app.emit(EVENT_SETTINGS_CHANGED, redacted) {
        log::warn!("发送设置变更事件失败：{err}");
    }
}
pub(crate) fn patch_settings_in_state(state: &AppState, patch: &Value, prepare: impl FnOnce(&mut Settings)) -> AppResult<(Settings, Settings)> {
    let (previous, saved) = state.update_settings(|current| {
        let mut base = current.clone();
        prepare(&mut base);
        let bad = |msg: String| AppError::Validation(format!("设置格式无效：{msg}"));
        if !patch.is_object() {
            return Err(bad("补丁必须是 JSON 对象".into()));
        }
        let mut merged = serde_json::to_value(&base)?;
        deep_merge(&mut merged, patch);
        let mut next: Settings = serde_json::from_value(merged).map_err(|err| bad(err.to_string()))?;
        secrets::keep_stored_keys(&base, &mut next);
        next.validate()?;
        Ok(next)
    })?;
    Ok((previous, secrets::redact(&saved)))
}
pub(crate) fn reset_section_in_state(state: &AppState, section: SettingsResetSection) -> AppResult<Settings> {
    let (_, saved) = state.update_settings(|current| {
        let mut next = current.clone();
        match section {
            SettingsResetSection::Audio => next.audio = Default::default(),
            SettingsResetSection::Asr => next.asr = Default::default(),
            SettingsResetSection::Translation => next.translation = Default::default(),
            SettingsResetSection::Network => next.proxy = Default::default(),
            SettingsResetSection::Overlay => next.overlay = Default::default(),
            SettingsResetSection::Shortcuts => next.general.shortcuts = Default::default(),
            SettingsResetSection::Appearance => {
                let d = GeneralSettings::default();
                next.general.theme = d.theme;
                next.general.close_behavior = d.close_behavior;
                next.general.launch_at_login = d.launch_at_login;
                next.general.main_window_width = d.main_window_width;
                next.general.main_window_height = d.main_window_height;
            }
        }
        Ok(next)
    })?;
    Ok(secrets::redact(&saved))
}
pub(crate) fn clear_api_key_in_state(state: &AppState, field: ApiKeyField) -> AppResult<Settings> {
    let account = match field {
        ApiKeyField::AsrOpenai => secrets::ACCOUNT_ASR_OPENAI,
        ApiKeyField::TranslationDeepl => secrets::ACCOUNT_TRANSLATION_DEEPL,
        ApiKeyField::TranslationMicrosoft => secrets::ACCOUNT_TRANSLATION_MICROSOFT,
        ApiKeyField::TranslationLlm => secrets::ACCOUNT_TRANSLATION_LLM,
        ApiKeyField::TranslationLibretranslate => secrets::ACCOUNT_TRANSLATION_LIBRETRANSLATE,
    };
    state.secrets.delete(account)?;
    let (_, saved) = state.update_settings(|current| {
        let mut next = current.clone();
        secrets::clear_key_in_memory(&mut next, account);
        Ok(next)
    })?;
    Ok(secrets::redact(&saved))
}
pub(crate) fn persist_settings_redacted(st: &AppState, v: Settings) -> AppResult<Settings> {
    let saved = st.persist_settings(v)?;
    Ok(secrets::redact(&saved))
}
pub fn persist_settings(a: &AppHandle, st: &AppState, v: Settings) -> AppResult<Settings> {
    let saved = persist_settings_redacted(st, v)?;
    emit_changed(a, &saved);
    crate::tray::refresh(a);
    Ok(saved)
}
pub fn sync_autostart(app: &AppHandle, enabled: bool) {
    let m = app.autolaunch();
    match m.is_enabled() {
        Ok(v) if v == enabled => return,
        Ok(_) => {}
        Err(e) => log::warn!("读取开机自启状态失败：{e}"),
    }
    let r = if enabled { m.enable() } else { m.disable() };
    if let Err(e) = r {
        log::warn!("{}开机自启失败：{e}", if enabled { "启用" } else { "禁用" });
    }
}
#[tauri::command]
pub fn get_settings(state: St<'_>) -> Res<Settings> {
    Ok(redacted_settings(&state))
}
#[tauri::command]
pub fn patch_settings(app: H, state: St<'_>, patch: Value) -> Res<Settings> {
    let merge = |b: &mut Settings| merge_live_overlay_window(&app, &mut b.overlay);
    let (prev, saved) = patch_settings_in_state(&state, &patch, merge)?;
    if prev.overlay != saved.overlay {
        apply_overlay_settings(&app, &saved.overlay);
    }
    let (pg, sg) = (&prev.general, &saved.general);
    let (pw, ph) = (pg.main_window_width, pg.main_window_height);
    let (nw, nh) = (sg.main_window_width, sg.main_window_height);
    if (pw, ph) != (nw, nh) {
        apply_main_window_size(&app, nw, nh);
    }
    if pg.launch_at_login != sg.launch_at_login {
        sync_autostart(&app, sg.launch_at_login);
    }
    if pg.shortcuts != sg.shortcuts {
        shortcuts::apply_shortcuts(&app, &state);
    }
    emit_changed(&app, &saved);
    crate::tray::refresh(&app);
    Ok(saved)
}
#[tauri::command]
pub fn reset_settings(app: H, state: St<'_>) -> Res<Settings> {
    secrets::clear_all(state.secrets.as_ref())?;
    let saved = persist_settings(&app, &state, Settings::default())?;
    apply_overlay_settings(&app, &saved.overlay);
    let g = &saved.general;
    let (w, h) = (g.main_window_width, g.main_window_height);
    apply_main_window_size(&app, w, h);
    sync_autostart(&app, false);
    shortcuts::apply_shortcuts(&app, &state);
    Ok(saved)
}
#[tauri::command]
pub fn reset_settings_section(app: H, state: St<'_>, section: Str) -> Res<Settings> {
    let section = SettingsResetSection::parse(&section)?;
    let saved = reset_section_in_state(&state, section)?;
    match section {
        SettingsResetSection::Overlay => apply_overlay_settings(&app, &saved.overlay),
        SettingsResetSection::Appearance => {
            let g = &saved.general;
            let (w, h) = (g.main_window_width, g.main_window_height);
            apply_main_window_size(&app, w, h);
            sync_autostart(&app, g.launch_at_login);
        }
        SettingsResetSection::Shortcuts => shortcuts::apply_shortcuts(&app, &state),
        _ => {}
    }
    emit_changed(&app, &saved);
    crate::tray::refresh(&app);
    Ok(saved)
}
#[tauri::command]
pub fn secret_status(state: St<'_>) -> SecretStatus {
    secret_status_from(&state.settings.read().unwrap())
}
#[tauri::command]
pub fn clear_api_key(app: H, state: St<'_>, field: Str) -> Res<Settings> {
    let field = ApiKeyField::parse(&field)?;
    let saved = clear_api_key_in_state(&state, field)?;
    emit_changed(&app, &saved);
    crate::tray::refresh(&app);
    Ok(saved)
}
#[tauri::command]
pub fn shortcut_status(state: St<'_>) -> Vec<ShortcutRegistration> {
    state.shortcut_status.lock().unwrap().clone()
}
pub(crate) fn diagnostics_file_name(now: chrono::DateTime<Local>) -> String {
    format!("shio-diagnostics-{}.txt", now.format("%Y%m%d-%H%M%S"))
}
pub(crate) fn tail_lines(content: &str, max_lines: usize) -> Vec<&str> {
    let lines: Vec<&str> = content.lines().collect();
    lines[lines.len().saturating_sub(max_lines)..].to_vec()
}
fn describe_device_result(label: &str, result: AppResult<Vec<AudioDeviceInfo>>) -> String {
    match result {
        Ok(devices) if devices.is_empty() => format!("{label}：（无设备）\n"),
        Ok(devices) => {
            let mut out = format!("{label}：\n");
            for d in devices {
                let mark = if d.is_default { "（默认）" } else { "" };
                out.push_str(&format!("  - {} [{}]{}\n", d.name, d.id, mark));
            }
            out
        }
        Err(err) => format!("{label}：（枚举失败：{err}）\n"),
    }
}
#[allow(clippy::too_many_arguments)]
pub(crate) fn format_diagnostics(app_version: &str, os_arch: &str, webview_version: &str, data_dir: &str, settings_summary: &str, audio_devices: &str, db_summary: &str, log_tail: &str) -> String {
    format!(
        "Shio 诊断信息\n==============\n版本：{app_version}\n系统：{os_arch}\n\
         WebView2：{webview_version}\n数据目录：{data_dir}\n生成时间：{generated}\n\n\
         [设置（API Key 已脱敏）]\n{settings_summary}\n\n[音频设备]\n{audio_devices}\
         \n[数据库]\n{db_summary}\n\n[日志尾部（最多 {DIAGNOSTICS_LOG_LINES} 行）]\n{log_tail}\n",
        generated = Local::now().to_rfc3339_opts(chrono::SecondsFormat::Secs, false),
    )
}
fn mask_url_credentials(raw: &str) -> String {
    let Some((scheme, rest)) = raw.split_once("://") else {
        return raw.to_string();
    };
    let (authority, suffix) = match rest.find(['/', '?', '#']) {
        Some(index) => (&rest[..index], &rest[index..]),
        None => (rest, ""),
    };
    let Some((userinfo, host)) = authority.rsplit_once('@') else {
        return raw.to_string();
    };
    let user = userinfo.split_once(':').map_or(userinfo, |(user, _)| user);
    format!("{scheme}://{user}:***@{host}{suffix}")
}
#[tauri::command]
pub async fn export_diagnostics(app: H, state: St<'_>) -> Res<Option<String>> {
    let mut redacted = redacted_settings(&state);
    redacted.proxy.url = mask_url_credentials(&redacted.proxy.url);
    let summary = serde_json::to_string_pretty(&redacted)?;
    let dev = |label: &str, kind| describe_device_result(label, audio::list_devices(kind));
    let lb = dev("回环（系统输出）", AudioSourceKind::Loopback);
    let audio = lb + &dev("麦克风", AudioSourceKind::Microphone);
    let db = match state.history.list_sessions() {
        Ok(list) => {
            let segs: u64 = list.iter().map(|s| u64::from(s.segment_count)).sum();
            format!("会话数：{}\n字幕段数：{segs}", list.len())
        }
        Err(e) => format!("读取数据库统计失败：{e}"),
    };
    let log = match std::fs::read_to_string(paths::log_path()) {
        Ok(text) => {
            let tail = tail_lines(&text, DIAGNOSTICS_LOG_LINES);
            if tail.is_empty() {
                "（日志为空）".into()
            } else {
                tail.join("\n")
            }
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => "（暂无日志）".into(),
        Err(e) => format!("（读取日志失败：{e}）"),
    };
    let os = format!("{} / {}", std::env::consts::OS, std::env::consts::ARCH);
    let web = tauri::webview_version().unwrap_or_else(|e| format!("未知（{e}）"));
    let dir = paths::data_dir().display().to_string();
    let content = format_diagnostics(env!("CARGO_PKG_VERSION"), &os, &web, &dir, &summary, &audio, &db, &log);
    let file = diagnostics_file_name(Local::now());
    tauri::async_runtime::spawn_blocking(move || save_text_with_dialog(&app, &file, &content, ("文本文件", &["txt"]))).await.map_err(|err| AppError::Io(format!("导出诊断信息任务异常终止：{err}")))?
}

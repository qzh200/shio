//! 设置相关命令：读取、局部更新、按分区恢复默认、密钥状态与诊断信息导出。

use chrono::Local;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{AppHandle, Emitter, State};
use tauri_plugin_autostart::ManagerExt;

use crate::audio::{self, AudioDeviceInfo};
use crate::commands::overlay::{
    apply_main_window_size, apply_overlay_settings, merge_live_overlay_window,
};
use crate::commands::save_text_with_dialog;
use crate::domain::error::{AppError, AppResult};
use crate::domain::settings::{
    AsrSettings, AudioSettings, AudioSourceKind, GeneralSettings, OverlaySettings, Settings,
    ShortcutSettings, TranslationSettings,
};
use crate::frontend_events::EVENT_SETTINGS_CHANGED;
use crate::paths;
use crate::shortcuts::{self, ShortcutRegistration};
use crate::state::AppState;
use crate::storage::history_store::HistoryStore;
use crate::storage::secrets;

/// 诊断信息包含的日志尾部行数。
const DIAGNOSTICS_LOG_LINES: usize = 150;

/// 各服务商 API Key 是否已在系统凭据库配置（明文永不回传前端）。
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SecretStatus {
    pub asr_openai: bool,
    pub translation_deepl: bool,
    pub translation_microsoft: bool,
    pub translation_llm: bool,
    pub translation_libretranslate: bool,
}

/// 可清除的 API Key 字段名（与前端 `ApiKeyField` 一致）。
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
        match field {
            "asrOpenai" => Ok(Self::AsrOpenai),
            "translationDeepl" => Ok(Self::TranslationDeepl),
            "translationMicrosoft" => Ok(Self::TranslationMicrosoft),
            "translationLlm" => Ok(Self::TranslationLlm),
            "translationLibretranslate" => Ok(Self::TranslationLibretranslate),
            other => Err(AppError::Validation(format!(
                "不支持的 API Key 字段：{other}"
            ))),
        }
    }

    pub fn account(self) -> &'static str {
        match self {
            Self::AsrOpenai => secrets::ACCOUNT_ASR_OPENAI,
            Self::TranslationDeepl => secrets::ACCOUNT_TRANSLATION_DEEPL,
            Self::TranslationMicrosoft => secrets::ACCOUNT_TRANSLATION_MICROSOFT,
            Self::TranslationLlm => secrets::ACCOUNT_TRANSLATION_LLM,
            Self::TranslationLibretranslate => secrets::ACCOUNT_TRANSLATION_LIBRETRANSLATE,
        }
    }
}

/// 可分节恢复默认的设置分区（与前端 `SettingsResetSection` 一致）。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SettingsResetSection {
    Audio,
    Asr,
    Translation,
    Overlay,
    Appearance,
    Shortcuts,
}

impl SettingsResetSection {
    pub fn parse(section: &str) -> AppResult<Self> {
        match section {
            "audio" => Ok(Self::Audio),
            "asr" => Ok(Self::Asr),
            "translation" => Ok(Self::Translation),
            "overlay" => Ok(Self::Overlay),
            "appearance" => Ok(Self::Appearance),
            "shortcuts" => Ok(Self::Shortcuts),
            other => Err(AppError::Validation(format!("不支持的设置分区：{other}"))),
        }
    }
}

/// 根据内存中已水合的设置计算各服务商密钥配置状态。
pub(crate) fn secret_status_from(settings: &Settings) -> SecretStatus {
    let mut view = settings.clone();
    let mut status = SecretStatus {
        asr_openai: false,
        translation_deepl: false,
        translation_microsoft: false,
        translation_llm: false,
        translation_libretranslate: false,
    };
    for (account, field) in secrets::API_KEY_FIELDS {
        let present = !field(&mut view).trim().is_empty();
        match account {
            secrets::ACCOUNT_ASR_OPENAI => status.asr_openai = present,
            secrets::ACCOUNT_TRANSLATION_DEEPL => status.translation_deepl = present,
            secrets::ACCOUNT_TRANSLATION_MICROSOFT => status.translation_microsoft = present,
            secrets::ACCOUNT_TRANSLATION_LLM => status.translation_llm = present,
            secrets::ACCOUNT_TRANSLATION_LIBRETRANSLATE => {
                status.translation_libretranslate = present
            }
            _ => {}
        }
    }
    status
}

fn deep_merge(base: &mut Value, patch: &Value) {
    match (base, patch) {
        (Value::Object(base_map), Value::Object(patch_map)) => {
            for (key, value) in patch_map {
                match base_map.get_mut(key) {
                    Some(existing) => deep_merge(existing, value),
                    None => {
                        base_map.insert(key.clone(), value.clone());
                    }
                }
            }
        }
        (base_slot, replacement) => *base_slot = replacement.clone(),
    }
}

/// 把 JSON 补丁深度合并进当前水合设置，保留空 API Key 对应的已保存密钥并校验结果。
pub(crate) fn apply_settings_patch(current: &Settings, patch: &Value) -> AppResult<Settings> {
    if !patch.is_object() {
        return Err(AppError::Validation(
            "设置格式无效：补丁必须是 JSON 对象".into(),
        ));
    }
    let mut base = serde_json::to_value(current)?;
    deep_merge(&mut base, patch);
    let mut next: Settings = serde_json::from_value(base)
        .map_err(|err| AppError::Validation(format!("设置格式无效：{err}")))?;
    secrets::keep_stored_keys(current, &mut next);
    next.validate()?;
    Ok(next)
}

/// 返回某个分区恢复默认后的完整设置（不改动秘钥存储；落盘时由凭据 diff 清理）。
pub(crate) fn apply_reset_section(current: &Settings, section: SettingsResetSection) -> Settings {
    let mut next = current.clone();
    match section {
        SettingsResetSection::Audio => next.audio = AudioSettings::default(),
        SettingsResetSection::Asr => next.asr = AsrSettings::default(),
        SettingsResetSection::Translation => next.translation = TranslationSettings::default(),
        SettingsResetSection::Overlay => next.overlay = OverlaySettings::default(),
        SettingsResetSection::Appearance => {
            let defaults = GeneralSettings::default();
            next.general.theme = defaults.theme;
            next.general.close_behavior = defaults.close_behavior;
            next.general.launch_at_login = defaults.launch_at_login;
            next.general.main_window_width = defaults.main_window_width;
            next.general.main_window_height = defaults.main_window_height;
        }
        SettingsResetSection::Shortcuts => next.general.shortcuts = ShortcutSettings::default(),
    }
    next
}

/// 解析测试/就绪度命令的草稿设置：未传草稿用当前设置；空 API Key 沿用已保存密钥。
pub(crate) fn resolve_draft_settings(state: &AppState, draft: Option<Settings>) -> Settings {
    let stored = state.settings.read().unwrap();
    match draft {
        None => stored.clone(),
        Some(mut draft) => {
            secrets::keep_stored_keys(&stored, &mut draft);
            draft
        }
    }
}

/// 当前内存设置的脱敏快照（所有 API Key 为空）。
pub(crate) fn redacted_settings(state: &AppState) -> Settings {
    secrets::redact(&state.settings.read().unwrap())
}

fn emit_settings_changed(app: &AppHandle, redacted: &Settings) {
    if let Err(err) = app.emit(EVENT_SETTINGS_CHANGED, redacted) {
        log::warn!("发送设置变更事件失败：{err}");
    }
}

/// 只为发生变化的设置项应用副作用（悬浮窗、主窗口尺寸、开机自启、快捷键）。
pub(crate) fn apply_changed_side_effects(
    app: &AppHandle,
    state: &AppState,
    previous: &Settings,
    next: &Settings,
) {
    if previous.overlay != next.overlay {
        apply_overlay_settings(app, &next.overlay);
    }
    if previous.general.main_window_width != next.general.main_window_width
        || previous.general.main_window_height != next.general.main_window_height
    {
        apply_main_window_size(
            app,
            next.general.main_window_width,
            next.general.main_window_height,
        );
    }
    if previous.general.launch_at_login != next.general.launch_at_login {
        sync_autostart(app, next.general.launch_at_login);
    }
    if previous.general.shortcuts != next.general.shortcuts {
        shortcuts::apply_shortcuts(app, state);
    }
}

/// 在设置写入锁内应用 JSON 补丁并以脱敏快照返回（旧设置保留为内部副作用比较用）。
pub(crate) fn patch_settings_in_state(
    state: &AppState,
    patch: &Value,
    prepare: impl FnOnce(&mut Settings),
) -> AppResult<(Settings, Settings)> {
    let (previous, saved) = state.update_settings(|current| {
        let mut base = current.clone();
        prepare(&mut base);
        apply_settings_patch(&base, patch)
    })?;
    Ok((previous, secrets::redact(&saved)))
}

/// 在设置写入锁内恢复指定分区默认（含清理对应凭据），返回脱敏新设置。
pub(crate) fn reset_section_in_state(
    state: &AppState,
    section: SettingsResetSection,
) -> AppResult<Settings> {
    let (_, saved) = state.update_settings(|current| Ok(apply_reset_section(current, section)))?;
    Ok(secrets::redact(&saved))
}

/// 在设置写入锁内清除某个 API Key（内存 + 凭据库），返回脱敏设置。
pub(crate) fn clear_api_key_in_state(state: &AppState, field: ApiKeyField) -> AppResult<Settings> {
    let account = field.account();
    // 显式删除凭据条目（幂等）：即使内存字段已为空，也能保证系统凭据库无残留。
    state.secrets.delete(account)?;
    let (_, saved) = state.update_settings(|current| {
        let mut next = current.clone();
        secrets::clear_key_in_memory(&mut next, account);
        Ok(next)
    })?;
    Ok(secrets::redact(&saved))
}

/// 校验并保存设置，返回脱敏设置（不广播事件、不刷新托盘）。
pub(crate) fn persist_settings_redacted(
    state: &AppState,
    settings: Settings,
) -> AppResult<Settings> {
    let saved = state.persist_settings(settings)?;
    Ok(secrets::redact(&saved))
}

/// 校验并保存设置，广播脱敏后的 `settings-changed` 并刷新托盘；返回脱敏设置。
pub fn persist_settings(
    app: &AppHandle,
    state: &AppState,
    settings: Settings,
) -> AppResult<Settings> {
    let redacted = persist_settings_redacted(state, settings)?;
    emit_settings_changed(app, &redacted);
    crate::tray::refresh(app);
    Ok(redacted)
}

/// 把操作系统开机自启状态同步为 `enabled`；失败只记录日志。
pub fn sync_autostart(app: &AppHandle, enabled: bool) {
    let manager = app.autolaunch();
    match manager.is_enabled() {
        Ok(current) if current == enabled => return,
        Ok(_) => {}
        Err(err) => log::warn!("读取开机自启状态失败：{err}"),
    }
    let result = if enabled {
        manager.enable()
    } else {
        manager.disable()
    };
    if let Err(err) = result {
        log::warn!(
            "{}开机自启失败：{err}",
            if enabled { "启用" } else { "禁用" }
        );
    }
}

#[tauri::command]
pub fn get_settings(state: State<'_, AppState>) -> AppResult<Settings> {
    Ok(redacted_settings(&state))
}

#[tauri::command]
pub fn patch_settings(
    app: AppHandle,
    state: State<'_, AppState>,
    patch: Value,
) -> AppResult<Settings> {
    // 合并悬浮窗实时位置，避免正在拖动的窗口被内存中的旧坐标拉回；尺寸以补丁/设置为准。
    let (previous, redacted) = patch_settings_in_state(&state, &patch, |base| {
        merge_live_overlay_window(&app, &mut base.overlay);
    })?;
    apply_changed_side_effects(&app, &state, &previous, &redacted);
    emit_settings_changed(&app, &redacted);
    crate::tray::refresh(&app);
    Ok(redacted)
}

#[tauri::command]
pub fn reset_settings(app: AppHandle, state: State<'_, AppState>) -> AppResult<Settings> {
    // 先清空系统凭据库（幂等），再以默认设置脱敏落盘并广播。
    secrets::clear_all(state.secrets.as_ref())?;
    let saved = persist_settings(&app, &state, Settings::default())?;
    apply_overlay_settings(&app, &saved.overlay);
    apply_main_window_size(
        &app,
        saved.general.main_window_width,
        saved.general.main_window_height,
    );
    sync_autostart(&app, false);
    shortcuts::apply_shortcuts(&app, &state);
    Ok(saved)
}

#[tauri::command]
pub fn reset_settings_section(
    app: AppHandle,
    state: State<'_, AppState>,
    section: String,
) -> AppResult<Settings> {
    let section = SettingsResetSection::parse(&section)?;
    let redacted = reset_section_in_state(&state, section)?;
    match section {
        SettingsResetSection::Overlay => apply_overlay_settings(&app, &redacted.overlay),
        SettingsResetSection::Appearance => {
            apply_main_window_size(
                &app,
                redacted.general.main_window_width,
                redacted.general.main_window_height,
            );
            sync_autostart(&app, redacted.general.launch_at_login);
        }
        SettingsResetSection::Shortcuts => shortcuts::apply_shortcuts(&app, &state),
        SettingsResetSection::Audio
        | SettingsResetSection::Asr
        | SettingsResetSection::Translation => {}
    }
    emit_settings_changed(&app, &redacted);
    crate::tray::refresh(&app);
    Ok(redacted)
}

#[tauri::command]
pub fn secret_status(state: State<'_, AppState>) -> SecretStatus {
    secret_status_from(&state.settings.read().unwrap())
}

#[tauri::command]
pub fn clear_api_key(
    app: AppHandle,
    state: State<'_, AppState>,
    field: String,
) -> AppResult<Settings> {
    let field = ApiKeyField::parse(&field)?;
    let redacted = clear_api_key_in_state(&state, field)?;
    emit_settings_changed(&app, &redacted);
    crate::tray::refresh(&app);
    Ok(redacted)
}

#[tauri::command]
pub fn shortcut_status(state: State<'_, AppState>) -> Vec<ShortcutRegistration> {
    state.shortcut_status.lock().unwrap().clone()
}

/// 诊断文件名：`shio-diagnostics-YYYYMMDD-HHmmss.txt`。
pub(crate) fn diagnostics_file_name(now: chrono::DateTime<Local>) -> String {
    format!("shio-diagnostics-{}.txt", now.format("%Y%m%d-%H%M%S"))
}

/// 取文本最后 `max_lines` 行。
pub(crate) fn tail_lines(content: &str, max_lines: usize) -> Vec<&str> {
    let lines: Vec<&str> = content.lines().collect();
    let start = lines.len().saturating_sub(max_lines);
    lines[start..].to_vec()
}

fn describe_device_result(label: &str, result: AppResult<Vec<AudioDeviceInfo>>) -> String {
    match result {
        Ok(devices) if devices.is_empty() => format!("{label}：（无设备）\n"),
        Ok(devices) => {
            let mut out = format!("{label}：\n");
            for device in devices {
                out.push_str(&format!(
                    "  - {} [{}]{}\n",
                    device.name,
                    device.id,
                    if device.is_default {
                        "（默认）"
                    } else {
                        ""
                    }
                ));
            }
            out
        }
        Err(err) => format!("{label}：（枚举失败：{err}）\n"),
    }
}

fn read_log_tail() -> String {
    match std::fs::read_to_string(paths::log_path()) {
        Ok(content) => {
            let tail = tail_lines(&content, DIAGNOSTICS_LOG_LINES);
            if tail.is_empty() {
                "（日志为空）".to_string()
            } else {
                tail.join("\n")
            }
        }
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => "（暂无日志）".to_string(),
        Err(err) => format!("（读取日志失败：{err}）"),
    }
}

/// 组装诊断信息文本；调用方需传入已脱敏的设置 JSON，此函数不接触 API Key。
#[allow(clippy::too_many_arguments)]
pub(crate) fn format_diagnostics(
    app_version: &str,
    os_arch: &str,
    webview_version: &str,
    data_dir: &str,
    settings_summary: &str,
    audio_devices: &str,
    db_summary: &str,
    log_tail: &str,
) -> String {
    format!(
        "Shio 诊断信息\n\
==============\n\
版本：{app_version}\n\
系统：{os_arch}\n\
WebView2：{webview_version}\n\
数据目录：{data_dir}\n\
生成时间：{generated}\n\n\
[设置（API Key 已脱敏）]\n\
{settings_summary}\n\n\
[音频设备]\n\
{audio_devices}\n\
[数据库]\n\
{db_summary}\n\n\
[日志尾部（最多 {DIAGNOSTICS_LOG_LINES} 行）]\n\
{log_tail}\n",
        generated = Local::now().to_rfc3339_opts(chrono::SecondsFormat::Secs, false),
    )
}

#[tauri::command]
pub async fn export_diagnostics(
    app: AppHandle,
    state: State<'_, AppState>,
) -> AppResult<Option<String>> {
    let settings = state.settings.read().unwrap().clone();
    let settings_summary = serde_json::to_string_pretty(&secrets::redact(&settings))?;
    let data_dir = paths::data_dir();
    let webview_version = tauri::webview_version().unwrap_or_else(|err| format!("未知（{err}）"));
    let audio_devices = format!(
        "{}{}",
        describe_device_result(
            "回环（系统输出）",
            audio::list_devices(AudioSourceKind::Loopback)
        ),
        describe_device_result("麦克风", audio::list_devices(AudioSourceKind::Microphone))
    );
    let db_summary = match state.history.list_sessions() {
        Ok(sessions) => {
            let segments: u64 = sessions
                .iter()
                .map(|session| u64::from(session.segment_count))
                .sum();
            format!("会话数：{}\n字幕段数：{segments}", sessions.len())
        }
        Err(err) => format!("读取数据库统计失败：{err}"),
    };
    let os_arch = format!("{} / {}", std::env::consts::OS, std::env::consts::ARCH);
    let content = format_diagnostics(
        env!("CARGO_PKG_VERSION"),
        &os_arch,
        &webview_version,
        &data_dir.display().to_string(),
        &settings_summary,
        &audio_devices,
        &db_summary,
        &read_log_tail(),
    );
    let file_name = diagnostics_file_name(Local::now());
    tauri::async_runtime::spawn_blocking(move || {
        save_text_with_dialog(&app, &file_name, &content, ("文本文件", &["txt"]))
    })
    .await
    .map_err(|err| AppError::Io(format!("导出诊断信息任务异常终止：{err}")))?
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::TimeZone;

    #[test]
    fn diagnostics_file_name_and_tail_lines() {
        let now = Local.with_ymd_and_hms(2026, 12, 26, 9, 5, 7).unwrap();
        assert_eq!(
            diagnostics_file_name(now),
            "shio-diagnostics-20261226-090507.txt"
        );

        let content = (1..=200)
            .map(|i| format!("line {i}"))
            .collect::<Vec<_>>()
            .join("\n");
        let tail = tail_lines(&content, 150);
        assert_eq!(tail.len(), 150);
        assert_eq!(tail.first(), Some(&"line 51"));
        assert_eq!(tail.last(), Some(&"line 200"));
        assert_eq!(tail_lines("only", 150), vec!["only"]);
        assert!(tail_lines("", 150).is_empty());
    }

    #[test]
    fn diagnostics_report_redacts_api_keys_and_includes_sections() {
        let mut settings = Settings::default();
        settings.asr.openai.api_key = "sk-secret-asr".into();
        settings.translation.deepl.api_key = "deepl-secret".into();
        settings.translation.llm.api_key = "llm-secret".into();
        let summary = serde_json::to_string_pretty(&secrets::redact(&settings)).unwrap();
        let report = format_diagnostics(
            "0.1.0",
            "windows / x86_64",
            "120.0.0.0",
            "C:\\Users\\demo\\.shio",
            &summary,
            "回环（系统输出）：\n  - 扬声器 [dev-1]（默认）\n",
            "会话数：2\n字幕段数：5",
            "line a\nline b",
        );
        assert!(report.contains("版本：0.1.0"));
        assert!(report.contains("WebView2：120.0.0.0"));
        assert!(report.contains("数据目录：C:\\Users\\demo\\.shio"));
        assert!(report.contains("API Key 已脱敏"));
        assert!(report.contains("会话数：2"));
        assert!(report.contains("字幕段数：5"));
        assert!(report.contains("line b"));
        for secret in ["sk-secret-asr", "deepl-secret", "llm-secret"] {
            assert!(!report.contains(secret), "诊断信息不能包含 API Key");
        }
    }

    use std::sync::Arc;

    use crate::domain::settings::{
        AsrProviderKind, CloseBehavior, ModelDownloadSource, ThemeMode, TranslationProviderKind,
    };
    use crate::pipeline::EventSink;
    use crate::storage::secrets::{MemorySecretStore, SecretStore};

    fn state_with_secrets(
        keys: &[(&str, &str)],
    ) -> (tempfile::TempDir, Arc<MemorySecretStore>, AppState) {
        let dir = tempfile::tempdir().unwrap();
        let store = Arc::new(MemorySecretStore::new());
        for (account, value) in keys {
            store.set(account, value).unwrap();
        }
        let sink: EventSink = Arc::new(|_| {});
        let state =
            AppState::initialize_with_secrets(dir.path().to_path_buf(), sink, store.clone())
                .unwrap();
        (dir, store, state)
    }

    fn all_key_accounts() -> [&'static str; 5] {
        [
            secrets::ACCOUNT_ASR_OPENAI,
            secrets::ACCOUNT_TRANSLATION_DEEPL,
            secrets::ACCOUNT_TRANSLATION_MICROSOFT,
            secrets::ACCOUNT_TRANSLATION_LLM,
            secrets::ACCOUNT_TRANSLATION_LIBRETRANSLATE,
        ]
    }

    #[test]
    fn deep_merge_replaces_arrays_and_scalars_but_merges_objects() {
        let mut base = serde_json::json!({"a": {"b": 1, "c": [1, 2]}, "d": true});
        let patch = serde_json::json!({"a": {"c": [3], "e": {"f": 2}}, "d": "x"});
        deep_merge(&mut base, &patch);
        assert_eq!(
            base,
            serde_json::json!({"a": {"b": 1, "c": [3], "e": {"f": 2}}, "d": "x"})
        );
    }

    #[test]
    fn patch_deep_merges_objects_and_preserves_untouched_siblings() {
        let (_dir, _store, state) = state_with_secrets(&[]);
        let patch = serde_json::json!({
            "audio": {"silenceMs": 700},
            "overlay": {"showOriginal": false, "maxLines": 5},
            "translation": {"deepl": {"pro": true}},
            "general": {"shortcuts": {"toggleSession": "Ctrl+Alt+S"}}
        });
        let (previous, saved) = patch_settings_in_state(&state, &patch, |_| {}).unwrap();
        assert_eq!(saved.audio.silence_ms, 700);
        assert_eq!(saved.audio.min_speech_ms, previous.audio.min_speech_ms);
        assert_eq!(saved.audio.max_segment_ms, previous.audio.max_segment_ms);
        assert!(!saved.overlay.show_original);
        assert_eq!(saved.overlay.max_lines, 5);
        assert_eq!(saved.overlay.opacity, previous.overlay.opacity);
        assert!(saved.translation.deepl.pro);
        assert_eq!(saved.general.shortcuts.toggle_session, "Ctrl+Alt+S");
        assert_eq!(
            saved.general.shortcuts.toggle_pause,
            previous.general.shortcuts.toggle_pause
        );
        // 内存与设置文件均已落盘。
        assert_eq!(state.settings.read().unwrap().audio.silence_ms, 700);
        assert_eq!(state.settings_store.load().audio.silence_ms, 700);
        assert_eq!(state.settings_store.load().overlay.max_lines, 5);
    }

    #[test]
    fn patch_validation_failure_leaves_state_and_secrets_untouched() {
        let (dir, store, state) = state_with_secrets(&[(secrets::ACCOUNT_ASR_OPENAI, "sk-stored")]);
        let before = state.settings.read().unwrap().clone();
        let settings_path = dir.path().join("settings.json");
        let before_file = std::fs::read_to_string(&settings_path).ok();

        let invalid_value = serde_json::json!({
            "overlay": {"opacity": 0.1},
            "audio": {"silenceMs": 700},
            "asr": {"openai": {"apiKey": "sk-new"}}
        });
        let err = patch_settings_in_state(&state, &invalid_value, |_| {}).unwrap_err();
        assert!(matches!(err, AppError::Validation(_)));

        let malformed = serde_json::json!({"audio": {"silenceMs": "abc"}});
        match patch_settings_in_state(&state, &malformed, |_| {}) {
            Err(AppError::Validation(message)) => {
                assert!(message.starts_with("设置格式无效："), "{message}")
            }
            other => panic!("类型错误应返回设置格式无效：{other:?}"),
        }

        let non_object = serde_json::json!([1, 2, 3]);
        assert!(matches!(
            patch_settings_in_state(&state, &non_object, |_| {}),
            Err(AppError::Validation(_))
        ));

        assert_eq!(*state.settings.read().unwrap(), before);
        assert_eq!(std::fs::read_to_string(&settings_path).ok(), before_file);
        assert_eq!(
            store.get(secrets::ACCOUNT_ASR_OPENAI).unwrap().as_deref(),
            Some("sk-stored")
        );
        assert_eq!(
            state.settings.read().unwrap().asr.openai.api_key,
            "sk-stored"
        );
    }

    #[test]
    fn patch_keeps_blank_keys_and_updates_non_blank_keys() {
        let (dir, store, state) = state_with_secrets(&[]);
        let patch = serde_json::json!({
            "asr": {"openai": {"apiKey": "sk-1"}},
            "translation": {"deepl": {"apiKey": "dl-1"}}
        });
        let (_, saved) = patch_settings_in_state(&state, &patch, |_| {}).unwrap();
        // 返回给前端的快照必须脱敏，但内存与凭据库已水合。
        assert_eq!(saved.asr.openai.api_key, "");
        assert_eq!(saved.translation.deepl.api_key, "");
        assert_eq!(state.settings.read().unwrap().asr.openai.api_key, "sk-1");
        assert_eq!(
            state.settings.read().unwrap().translation.deepl.api_key,
            "dl-1"
        );
        assert_eq!(
            store.get(secrets::ACCOUNT_ASR_OPENAI).unwrap().as_deref(),
            Some("sk-1")
        );
        assert_eq!(
            store
                .get(secrets::ACCOUNT_TRANSLATION_DEEPL)
                .unwrap()
                .as_deref(),
            Some("dl-1")
        );
        let file = std::fs::read_to_string(dir.path().join("settings.json")).unwrap();
        assert!(!file.contains("sk-1") && !file.contains("dl-1"));

        // 空字符串 / 纯空白 incoming 保留已保存密钥。
        let keep_patch = serde_json::json!({
            "asr": {"openai": {"apiKey": ""}},
            "translation": {"deepl": {"apiKey": "   "}}
        });
        let (_, saved) = patch_settings_in_state(&state, &keep_patch, |_| {}).unwrap();
        assert_eq!(saved.asr.openai.api_key, "");
        assert_eq!(state.settings.read().unwrap().asr.openai.api_key, "sk-1");
        assert_eq!(
            state.settings.read().unwrap().translation.deepl.api_key,
            "dl-1"
        );
        assert_eq!(
            store.get(secrets::ACCOUNT_ASR_OPENAI).unwrap().as_deref(),
            Some("sk-1")
        );

        // 非空新密钥更新内存与凭据库。
        let update_patch = serde_json::json!({"asr": {"openai": {"apiKey": "sk-2"}}});
        let (_, saved) = patch_settings_in_state(&state, &update_patch, |_| {}).unwrap();
        assert_eq!(saved.asr.openai.api_key, "");
        assert_eq!(state.settings.read().unwrap().asr.openai.api_key, "sk-2");
        assert_eq!(
            store.get(secrets::ACCOUNT_ASR_OPENAI).unwrap().as_deref(),
            Some("sk-2")
        );
    }

    #[test]
    fn clear_api_key_removes_from_keyring_and_memory() {
        let (_dir, store, state) = state_with_secrets(&[
            (secrets::ACCOUNT_ASR_OPENAI, "sk-stored"),
            (secrets::ACCOUNT_TRANSLATION_DEEPL, "dl-stored"),
        ]);
        let redacted = clear_api_key_in_state(&state, ApiKeyField::AsrOpenai).unwrap();
        assert_eq!(redacted.asr.openai.api_key, "");
        assert_eq!(redacted.translation.deepl.api_key, "");
        assert_eq!(state.settings.read().unwrap().asr.openai.api_key, "");
        assert_eq!(store.get(secrets::ACCOUNT_ASR_OPENAI).unwrap(), None);
        assert_eq!(
            state.settings.read().unwrap().translation.deepl.api_key,
            "dl-stored"
        );
        assert_eq!(
            store
                .get(secrets::ACCOUNT_TRANSLATION_DEEPL)
                .unwrap()
                .as_deref(),
            Some("dl-stored")
        );

        assert!(ApiKeyField::parse("asrOpenai").is_ok());
        assert!(ApiKeyField::parse("translationDeepl").is_ok());
        assert!(ApiKeyField::parse("translationMicrosoft").is_ok());
        assert!(ApiKeyField::parse("translationLlm").is_ok());
        assert!(ApiKeyField::parse("translationLibretranslate").is_ok());
        assert!(matches!(
            ApiKeyField::parse("unknown"),
            Err(AppError::Validation(_))
        ));
    }

    #[test]
    fn secret_status_reads_in_memory_keys_and_serializes_camel_case() {
        let (_dir, _store, state) = state_with_secrets(&[
            (secrets::ACCOUNT_ASR_OPENAI, "sk-stored"),
            (secrets::ACCOUNT_TRANSLATION_LLM, "llm-stored"),
        ]);
        let status = secret_status_from(&state.settings.read().unwrap());
        assert!(status.asr_openai);
        assert!(!status.translation_deepl);
        assert!(!status.translation_microsoft);
        assert!(status.translation_llm);
        assert!(!status.translation_libretranslate);
        let value = serde_json::to_value(&status).unwrap();
        assert_eq!(value["asrOpenai"], true);
        assert_eq!(value["translationDeepl"], false);
        assert_eq!(value["translationMicrosoft"], false);
        assert_eq!(value["translationLlm"], true);
        assert_eq!(value["translationLibretranslate"], false);

        let mut blank = Settings::default();
        blank.translation.deepl.api_key = "   ".into();
        assert!(!secret_status_from(&blank).translation_deepl);
    }

    fn customized_settings() -> Settings {
        let mut settings = Settings::default();
        settings.audio.source = AudioSourceKind::Microphone;
        settings.audio.silence_ms = 900;
        settings.asr.provider = AsrProviderKind::OpenAi;
        settings.asr.openai.api_key = "sk-asr".into();
        settings.asr.local.download_source = ModelDownloadSource::Mirror;
        settings.translation.provider = TranslationProviderKind::DeepL;
        settings.translation.target_language = "ja".into();
        settings.translation.glossary = "Shio = 汐".into();
        settings.translation.deepl.api_key = "dl-key".into();
        settings.translation.microsoft.api_key = "ms-key".into();
        settings.translation.llm.api_key = "llm-key".into();
        settings.translation.libretranslate.api_key = "lt-key".into();
        settings.overlay.opacity = 0.5;
        settings.overlay.show_original = false;
        settings.overlay.x = 321;
        settings.general.theme = ThemeMode::Dark;
        settings.general.close_behavior = CloseBehavior::Quit;
        settings.general.launch_at_login = true;
        settings.general.main_window_width = 1200;
        settings.general.main_window_height = 900;
        settings.general.shortcuts.toggle_session = "Ctrl+Alt+S".into();
        settings.general.onboarded = true;
        settings.general.tray_hint_shown = true;
        settings
    }

    /// 构造带全部五个已保存密钥与自定义设置的状态。
    fn customized_state() -> (tempfile::TempDir, Arc<MemorySecretStore>, AppState) {
        let dir = tempfile::tempdir().unwrap();
        let store = Arc::new(MemorySecretStore::new());
        let sink: EventSink = Arc::new(|_| {});
        let state =
            AppState::initialize_with_secrets(dir.path().to_path_buf(), sink, store.clone())
                .unwrap();
        let next = customized_settings();
        state.persist_settings(next).unwrap();
        (dir, store, state)
    }

    #[test]
    fn reset_section_audio_and_overlay_keep_other_sections_and_keys() {
        let (_dir, store, state) = customized_state();
        let saved = reset_section_in_state(&state, SettingsResetSection::Audio).unwrap();
        assert_eq!(saved.audio, AudioSettings::default());
        assert_eq!(saved.asr.provider, AsrProviderKind::OpenAi);
        assert_eq!(saved.translation.target_language, "ja");
        assert_eq!(saved.overlay.opacity, 0.5);
        assert!(saved.general.onboarded);
        for account in all_key_accounts() {
            assert!(
                store.get(account).unwrap().is_some(),
                "{account} 不应被清除"
            );
        }
        // 返回值脱敏，内存保持水合。
        assert_eq!(saved.asr.openai.api_key, "");
        assert_eq!(state.settings.read().unwrap().asr.openai.api_key, "sk-asr");

        let saved = reset_section_in_state(&state, SettingsResetSection::Overlay).unwrap();
        assert_eq!(saved.overlay, OverlaySettings::default());
        assert_eq!(saved.general.theme, ThemeMode::Dark);
        assert_eq!(saved.translation.target_language, "ja");
        assert_eq!(
            store
                .get(secrets::ACCOUNT_TRANSLATION_DEEPL)
                .unwrap()
                .as_deref(),
            Some("dl-key")
        );
    }

    #[test]
    fn reset_section_asr_and_translation_clear_their_keys_only() {
        let (_dir, store, state) = customized_state();
        let saved = reset_section_in_state(&state, SettingsResetSection::Asr).unwrap();
        assert_eq!(saved.asr, AsrSettings::default());
        assert_eq!(saved.asr.openai.api_key, "");
        assert_eq!(state.settings.read().unwrap().asr.openai.api_key, "");
        assert_eq!(store.get(secrets::ACCOUNT_ASR_OPENAI).unwrap(), None);
        for account in [
            secrets::ACCOUNT_TRANSLATION_DEEPL,
            secrets::ACCOUNT_TRANSLATION_MICROSOFT,
            secrets::ACCOUNT_TRANSLATION_LLM,
            secrets::ACCOUNT_TRANSLATION_LIBRETRANSLATE,
        ] {
            assert!(
                store.get(account).unwrap().is_some(),
                "{account} 不应被清除"
            );
        }

        // 重新写入 ASR 密钥后再重置翻译分区，确认只清四个翻译密钥。
        let mut next = state.settings.read().unwrap().clone();
        next.asr.openai.api_key = "sk-again".into();
        state.persist_settings(next).unwrap();
        let saved = reset_section_in_state(&state, SettingsResetSection::Translation).unwrap();
        assert_eq!(saved.translation, TranslationSettings::default());
        assert_eq!(saved.translation.deepl.api_key, "");
        let memory = state.settings.read().unwrap().clone();
        assert_eq!(memory.translation.deepl.api_key, "");
        assert_eq!(memory.translation.microsoft.api_key, "");
        assert_eq!(memory.translation.llm.api_key, "");
        assert_eq!(memory.translation.libretranslate.api_key, "");
        assert_eq!(memory.asr.openai.api_key, "sk-again");
        assert_eq!(
            store.get(secrets::ACCOUNT_ASR_OPENAI).unwrap().as_deref(),
            Some("sk-again")
        );
        for account in [
            secrets::ACCOUNT_TRANSLATION_DEEPL,
            secrets::ACCOUNT_TRANSLATION_MICROSOFT,
            secrets::ACCOUNT_TRANSLATION_LLM,
            secrets::ACCOUNT_TRANSLATION_LIBRETRANSLATE,
        ] {
            assert_eq!(store.get(account).unwrap(), None, "{account} 应被清除");
        }
        // 其他分区不受影响。
        assert_eq!(saved.overlay.opacity, 0.5);
        assert_eq!(saved.general.theme, ThemeMode::Dark);
        assert_eq!(saved.general.shortcuts.toggle_session, "Ctrl+Alt+S");
    }

    #[test]
    fn reset_section_appearance_and_shortcuts_keep_unrelated_fields() {
        let (_dir, store, state) = customized_state();
        let saved = reset_section_in_state(&state, SettingsResetSection::Appearance).unwrap();
        let defaults = GeneralSettings::default();
        assert_eq!(saved.general.theme, defaults.theme);
        assert_eq!(saved.general.close_behavior, defaults.close_behavior);
        assert!(!saved.general.launch_at_login);
        assert_eq!(saved.general.main_window_width, defaults.main_window_width);
        assert_eq!(
            saved.general.main_window_height,
            defaults.main_window_height
        );
        // 保留快捷键、引导与托盘提示状态。
        assert_eq!(saved.general.shortcuts.toggle_session, "Ctrl+Alt+S");
        assert!(saved.general.onboarded);
        assert!(saved.general.tray_hint_shown);
        assert_eq!(saved.audio, customized_settings().audio);
        assert_eq!(saved.translation.target_language, "ja");
        for account in all_key_accounts() {
            assert!(
                store.get(account).unwrap().is_some(),
                "{account} 不应被清除"
            );
        }

        let saved = reset_section_in_state(&state, SettingsResetSection::Shortcuts).unwrap();
        assert_eq!(saved.general.shortcuts, ShortcutSettings::default());
        // 主题/行为保持 appearance 重置后的值，其他字段保持原样。
        assert_eq!(saved.general.theme, defaults.theme);
        assert!(saved.general.onboarded);
        assert!(saved.general.tray_hint_shown);
        assert_eq!(saved.overlay.opacity, 0.5);
        assert_eq!(saved.general.main_window_width, defaults.main_window_width);
    }

    #[test]
    fn reset_section_parser_rejects_unknown_section_and_accepts_all() {
        for (raw, expected) in [
            ("audio", SettingsResetSection::Audio),
            ("asr", SettingsResetSection::Asr),
            ("translation", SettingsResetSection::Translation),
            ("overlay", SettingsResetSection::Overlay),
            ("appearance", SettingsResetSection::Appearance),
            ("shortcuts", SettingsResetSection::Shortcuts),
        ] {
            assert_eq!(SettingsResetSection::parse(raw).unwrap(), expected);
        }
        assert!(matches!(
            SettingsResetSection::parse("general"),
            Err(AppError::Validation(_))
        ));
        assert!(matches!(
            SettingsResetSection::parse(""),
            Err(AppError::Validation(_))
        ));
    }

    #[test]
    fn snapshots_and_persisted_returns_are_redacted_while_memory_hydrated() {
        let (_dir, _store, state) = customized_state();
        let snapshot = redacted_settings(&state);
        for field_value in [
            &snapshot.asr.openai.api_key,
            &snapshot.translation.deepl.api_key,
            &snapshot.translation.microsoft.api_key,
            &snapshot.translation.llm.api_key,
            &snapshot.translation.libretranslate.api_key,
        ] {
            assert!(field_value.is_empty());
        }
        assert_eq!(snapshot.translation.target_language, "ja");
        // 内存仍保留密钥供水合使用。
        assert_eq!(state.settings.read().unwrap().asr.openai.api_key, "sk-asr");

        let mut next = state.settings.read().unwrap().clone();
        next.translation.llm.api_key = "llm-new".into();
        let redacted = persist_settings_redacted(&state, next).unwrap();
        assert_eq!(redacted.translation.llm.api_key, "");
        assert_eq!(
            state.settings.read().unwrap().translation.llm.api_key,
            "llm-new"
        );
        let json = serde_json::to_string(&redacted).unwrap();
        for secret in ["sk-asr", "dl-key", "ms-key", "llm-new", "lt-key"] {
            assert!(!json.contains(secret), "返回快照不能包含密钥 {secret}");
        }
    }

    #[test]
    fn draft_settings_resolve_stored_keys_for_readiness() {
        let (_dir, _store, state) = state_with_secrets(&[
            (secrets::ACCOUNT_ASR_OPENAI, "sk-stored"),
            (secrets::ACCOUNT_TRANSLATION_DEEPL, "dl-stored"),
        ]);
        let base = state.settings.read().unwrap().clone();
        // 无草稿返回已保存（水合）设置。
        let current = resolve_draft_settings(&state, None);
        assert_eq!(current.asr.openai.api_key, base.asr.openai.api_key);

        let mut draft = Settings::default();
        draft.asr.provider = AsrProviderKind::OpenAi;
        draft.asr.openai.api_key = String::new();
        draft.translation.provider = TranslationProviderKind::DeepL;
        draft.translation.deepl.api_key = "   ".into();
        let resolved = resolve_draft_settings(&state, Some(draft));
        assert_eq!(resolved.asr.openai.api_key, "sk-stored");
        assert_eq!(resolved.translation.deepl.api_key, "dl-stored");
        let readiness = crate::commands::evaluate_readiness(&resolved);
        assert!(readiness.asr.ready);
        assert!(readiness.translation.ready);
        assert!(readiness.issues.is_empty());

        // 草稿显式填写新密钥时保留草稿值。
        let mut with_key = Settings::default();
        with_key.asr.provider = AsrProviderKind::OpenAi;
        with_key.asr.openai.api_key = "sk-draft".into();
        let resolved = resolve_draft_settings(&state, Some(with_key));
        assert_eq!(resolved.asr.openai.api_key, "sk-draft");
    }
}

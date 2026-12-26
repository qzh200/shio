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
        if next.history.encrypt != current.history.encrypt {
            return Err(AppError::Validation("数据库加密请使用加密开关切换".into()));
        }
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
fn apply_pipeline_if_running(state: &AppState, saved: &Settings) {
    if state.pipeline.state().running {
        if let Err(err) = state.pipeline.apply_settings(saved) {
            log::warn!("运行中的翻译管线应用新设置失败：{err}");
        }
    }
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
    apply_pipeline_if_running(&state, &saved);
    Ok(saved)
}
#[tauri::command]
pub fn reset_settings(app: H, state: St<'_>) -> Res<Settings> {
    secrets::clear_all(state.secrets.as_ref())?;
    // 数据库可能仍处于加密状态：全局重置保留 history.encrypt，关闭加密必须走 set_history_encryption 迁移。
    let encrypt = state.settings.read().unwrap().history.encrypt;
    let next = Settings { history: HistorySettings { encrypt, ..Default::default() }, ..Default::default() };
    let saved = persist_settings(&app, &state, next)?;
    apply_overlay_settings(&app, &saved.overlay);
    let g = &saved.general;
    let (w, h) = (g.main_window_width, g.main_window_height);
    apply_main_window_size(&app, w, h);
    sync_autostart(&app, false);
    shortcuts::apply_shortcuts(&app, &state);
    apply_pipeline_if_running(&state, &saved);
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
    apply_pipeline_if_running(&state, &saved);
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
#[tauri::command]
pub fn apply_scene_preset(app: H, state: St<'_>, id: Str) -> Res<Settings> {
    let preset = state
        .settings
        .read()
        .unwrap()
        .general
        .presets
        .iter()
        .find(|p| p.id == id)
        .cloned()
        .ok_or_else(|| AppError::NotFound(format!("场景预设不存在：{id}")))?;
    let patch = serde_json::json!({
        "audio": { "source": preset.audio_source },
        "asr": { "provider": preset.asr_provider },
        "translation": { "provider": preset.translation_provider, "target_language": preset.target_language },
        "overlay": { "style_preset": preset.overlay_style },
    });
    let (prev, saved) = patch_settings_in_state(&state, &patch, |_| {})?;
    if prev.overlay != saved.overlay {
        apply_overlay_settings(&app, &saved.overlay);
    }
    if prev.general.shortcuts != saved.general.shortcuts {
        shortcuts::apply_shortcuts(&app, &state);
    }
    emit_changed(&app, &saved);
    crate::tray::refresh(&app);
    apply_pipeline_if_running(&state, &saved);
    Ok(saved)
}
#[tauri::command]
pub fn cycle_scene_preset(app: H, state: St<'_>) -> Res<Settings> {
    let (presets, current) = {
        let s = state.settings.read().unwrap();
        (s.general.presets.clone(), s.clone())
    };
    if presets.len() <= 1 {
        return Ok(secrets::redact(&current));
    }
    let same = |p: &ScenePreset| {
        p.audio_source == current.audio.source
            && p.asr_provider == current.asr.provider
            && p.translation_provider == current.translation.provider
            && p.target_language == current.translation.target_language
            && p.overlay_style == current.overlay.style_preset
    };
    let next = presets.iter().position(same).map_or(0, |i| (i + 1) % presets.len());
    let id = presets[next].id.clone();
    apply_scene_preset(app, state, id)
}
#[tauri::command]
pub fn cycle_target_language(app: H, state: St<'_>) -> Res<Settings> {
    let (target, secondary) = {
        let s = state.settings.read().unwrap();
        (s.translation.target_language.clone(), s.translation.secondary_target_language.clone())
    };
    if target == secondary {
        return Ok(redacted_settings(&state));
    }
    let (_, saved) = state.update_settings(|current| {
        let mut next = current.clone();
        std::mem::swap(&mut next.translation.target_language, &mut next.translation.secondary_target_language);
        Ok(next)
    })?;
    let saved = secrets::redact(&saved);
    emit_changed(&app, &saved);
    apply_pipeline_if_running(&state, &saved);
    Ok(saved)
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
pub(crate) fn format_diagnostics(app_version: &str, os_arch: &str, webview_version: &str, data_dir: &str, settings_summary: &str, audio_devices: &str, db_summary: &str, runtime_summary: &str, panic_tail: &str, log_tail: &str) -> String {
    format!(
        "Shio 诊断信息\n==============\n版本：{app_version}\n系统：{os_arch}\n\
         WebView2：{webview_version}\n数据目录：{data_dir}\n生成时间：{generated}\n\n\
         [设置（API Key 已脱敏）]\n{settings_summary}\n\n[音频设备]\n{audio_devices}\
         \n[数据库]\n{db_summary}\n\n[运行时]\n{runtime_summary}\n\n\
         [崩溃日志（最多 {DIAGNOSTICS_LOG_LINES} 行）]\n{panic_tail}\n\n\
         [日志尾部（最多 {DIAGNOSTICS_LOG_LINES} 行）]\n{log_tail}\n",
        generated = Local::now().to_rfc3339_opts(chrono::SecondsFormat::Secs, false),
    )
}
fn read_log_tail(path: &std::path::Path, empty: &str, missing: &str) -> String {
    match std::fs::read_to_string(path) {
        Ok(text) => {
            let tail = tail_lines(&text, DIAGNOSTICS_LOG_LINES);
            if tail.is_empty() { empty.into() } else { tail.join("\n") }
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => missing.into(),
        Err(e) => format!("（读取日志失败：{e}）"),
    }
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
    let (hits, misses, entries) = state.translation_cache.stats();
    let rt = state.runtime_stats.snapshot(hits, misses, entries);
    let runtime = format!(
        "丢弃分段：{}\n重试次数：{}\n缓存命中：{}\n缓存未命中：{}\n缓存条目：{}\n重连次数：{}\n麦克风静音：{}",
        rt.dropped_segments, rt.retry_attempts, rt.cache_hits, rt.cache_misses, rt.cache_entries, rt.reconnects,
        if rt.mic_muted { "是" } else { "否" }
    );
    let log = read_log_tail(&paths::log_path(), "（日志为空）", "（暂无日志）");
    let panic = read_log_tail(&paths::log_dir().join("shio-panic.log"), "（崩溃日志为空）", "（暂无崩溃日志）");
    let os = format!("{} / {}", std::env::consts::OS, std::env::consts::ARCH);
    let web = tauri::webview_version().unwrap_or_else(|e| format!("未知（{e}）"));
    let dir = paths::data_dir().display().to_string();
    let content = format_diagnostics(env!("CARGO_PKG_VERSION"), &os, &web, &dir, &summary, &audio, &db, &runtime, &panic, &log);
    let file = diagnostics_file_name(Local::now());
    tauri::async_runtime::spawn_blocking(move || save_text_with_dialog(&app, &file, &content, ("文本文件", &["txt"]))).await.map_err(|err| AppError::Io(format!("导出诊断信息任务异常终止：{err}")))?
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::settings::{CloseBehavior, ThemeMode, TranslationProviderKind};
    use crate::pipeline::EventSink;
    use crate::storage::secrets::{MemorySecretStore, SecretStore, ACCOUNT_ASR_OPENAI, ACCOUNT_TRANSLATION_DEEPL};
    use chrono::TimeZone;
    use std::sync::Arc;

    fn state_with_secrets(keys: &[(&str, &str)]) -> (tempfile::TempDir, Arc<MemorySecretStore>, AppState) {
        let dir = tempfile::tempdir().unwrap();
        let store = Arc::new(MemorySecretStore::new());
        for (account, value) in keys {
            store.set(account, value).unwrap();
        }
        let sink: EventSink = Arc::new(|_| {});
        let state = AppState::initialize_with_secrets(dir.path().to_path_buf(), sink, store.clone()).unwrap();
        (dir, store, state)
    }

    #[test]
    fn diagnostics_file_name_and_tail_lines() {
        let now = Local.with_ymd_and_hms(2026, 12, 26, 9, 5, 7).unwrap();
        assert_eq!(diagnostics_file_name(now), "shio-diagnostics-20261226-090507.txt");
        let content = (1..=200).map(|i| format!("line {i}")).collect::<Vec<_>>().join("\n");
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
            "丢弃分段：1\n重试次数：2",
            "line a\nline b",
            "log a\nlog b",
        );
        assert!(report.contains("版本：0.1.0"));
        assert!(report.contains("WebView2：120.0.0.0"));
        assert!(report.contains("数据目录：C:\\Users\\demo\\.shio"));
        assert!(report.contains("API Key 已脱敏"));
        assert!(report.contains("会话数：2"));
        assert!(report.contains("字幕段数：5"));
        assert!(report.contains("重试次数：2"));
        assert!(report.contains("line b"));
        assert!(report.contains("log b"));
        for secret in ["sk-secret-asr", "deepl-secret", "llm-secret"] {
            assert!(!report.contains(secret), "诊断信息不能包含 API Key");
        }
    }

    #[test]
    fn mask_url_credentials_hides_password_and_keeps_shape() {
        assert_eq!(mask_url_credentials("http://127.0.0.1:7890"), "http://127.0.0.1:7890");
        assert_eq!(mask_url_credentials("127.0.0.1:7890"), "127.0.0.1:7890");
        assert_eq!(mask_url_credentials("socks5://user:secret@127.0.0.1:1080"), "socks5://user:***@127.0.0.1:1080");
        assert_eq!(mask_url_credentials("http://user@proxy.local/path?x=1#frag"), "http://user:***@proxy.local/path?x=1#frag");
        assert_eq!(mask_url_credentials("http://user:pass@proxy.local"), "http://user:***@proxy.local");
        assert_eq!(mask_url_credentials(""), "");
    }

    #[test]
    fn deep_merge_replaces_arrays_and_scalars_but_merges_objects() {
        let mut base = serde_json::json!({"a": {"b": 1, "c": [1, 2]}, "d": true});
        let patch = serde_json::json!({"a": {"c": [3], "e": {"f": 2}}, "d": "x"});
        deep_merge(&mut base, &patch);
        assert_eq!(base, serde_json::json!({"a": {"b": 1, "c": [3], "e": {"f": 2}}, "d": "x"}));
    }

    #[test]
    fn parse_enums_and_secret_status() {
        for field in ["asrOpenai", "translationDeepl", "translationMicrosoft", "translationLlm", "translationLibretranslate"] {
            assert!(ApiKeyField::parse(field).is_ok(), "应接受密钥字段 {field}");
        }
        assert!(matches!(ApiKeyField::parse("unknown"), Err(AppError::Validation(_))));
        for section in ["audio", "asr", "translation", "network", "overlay", "appearance", "shortcuts"] {
            assert!(SettingsResetSection::parse(section).is_ok(), "应接受分区 {section}");
        }
        assert!(matches!(SettingsResetSection::parse("about"), Err(AppError::Validation(_))));

        let mut settings = Settings::default();
        settings.asr.openai.api_key = "sk".into();
        settings.translation.deepl.api_key = "  ".into();
        let status = secret_status_from(&settings);
        assert!(status.asr_openai);
        assert!(!status.translation_deepl);
        assert!(!status.translation_microsoft);
        assert!(!status.translation_llm);
        assert!(!status.translation_libretranslate);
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
        assert_eq!(saved.general.shortcuts.toggle_pause, previous.general.shortcuts.toggle_pause);
        assert_eq!(state.settings.read().unwrap().audio.silence_ms, 700);
        assert_eq!(state.settings_store.load().audio.silence_ms, 700);
        assert_eq!(state.settings_store.load().overlay.max_lines, 5);
    }

    #[test]
    fn patch_validation_failure_leaves_state_and_secrets_untouched() {
        let (dir, store, state) = state_with_secrets(&[(ACCOUNT_ASR_OPENAI, "sk-stored")]);
        let before = state.settings.read().unwrap().clone();
        let settings_path = dir.path().join("settings.json");
        let before_file = std::fs::read_to_string(&settings_path).ok();

        let invalid_value = serde_json::json!({
            "overlay": {"opacity": 0.1},
            "audio": {"silenceMs": 700},
            "asr": {"openai": {"apiKey": "sk-new"}}
        });
        assert!(matches!(patch_settings_in_state(&state, &invalid_value, |_| {}), Err(AppError::Validation(_))));

        let malformed = serde_json::json!({"audio": {"silenceMs": "abc"}});
        match patch_settings_in_state(&state, &malformed, |_| {}) {
            Err(AppError::Validation(message)) => assert!(message.starts_with("设置格式无效："), "{message}"),
            other => panic!("类型错误应返回设置格式无效：{other:?}"),
        }
        assert!(matches!(patch_settings_in_state(&state, &serde_json::json!([1, 2, 3]), |_| {}), Err(AppError::Validation(_))));

        // history.encrypt 只能通过 set_history_encryption 切换。
        let encrypt_patch = serde_json::json!({"history": {"encrypt": true}});
        match patch_settings_in_state(&state, &encrypt_patch, |_| {}) {
            Err(AppError::Validation(message)) => assert!(message.contains("加密")),
            other => panic!("应拒绝直接切换加密：{other:?}"),
        }

        assert_eq!(*state.settings.read().unwrap(), before);
        assert_eq!(std::fs::read_to_string(&settings_path).ok(), before_file);
        assert_eq!(store.get(ACCOUNT_ASR_OPENAI).unwrap().as_deref(), Some("sk-stored"));
        assert_eq!(state.settings.read().unwrap().asr.openai.api_key, "sk-stored");
    }

    #[test]
    fn patch_keeps_blank_keys_and_updates_non_blank_keys() {
        let (dir, store, state) = state_with_secrets(&[]);
        let patch = serde_json::json!({
            "asr": {"openai": {"apiKey": "sk-1"}},
            "translation": {"deepl": {"apiKey": "dl-1"}}
        });
        let (_, saved) = patch_settings_in_state(&state, &patch, |_| {}).unwrap();
        assert_eq!(saved.asr.openai.api_key, "");
        assert_eq!(saved.translation.deepl.api_key, "");
        assert_eq!(state.settings.read().unwrap().asr.openai.api_key, "sk-1");
        assert_eq!(state.settings.read().unwrap().translation.deepl.api_key, "dl-1");
        assert_eq!(store.get(ACCOUNT_ASR_OPENAI).unwrap().as_deref(), Some("sk-1"));
        assert_eq!(store.get(ACCOUNT_TRANSLATION_DEEPL).unwrap().as_deref(), Some("dl-1"));
        let file = std::fs::read_to_string(dir.path().join("settings.json")).unwrap();
        assert!(!file.contains("sk-1") && !file.contains("dl-1"));

        let keep_patch = serde_json::json!({"asr": {"openai": {"apiKey": ""}}, "translation": {"deepl": {"apiKey": "   "}}});
        let (_, saved) = patch_settings_in_state(&state, &keep_patch, |_| {}).unwrap();
        assert_eq!(saved.asr.openai.api_key, "");
        assert_eq!(state.settings.read().unwrap().asr.openai.api_key, "sk-1");
        assert_eq!(state.settings.read().unwrap().translation.deepl.api_key, "dl-1");

        let update_patch = serde_json::json!({"asr": {"openai": {"apiKey": "sk-2"}}});
        patch_settings_in_state(&state, &update_patch, |_| {}).unwrap();
        assert_eq!(state.settings.read().unwrap().asr.openai.api_key, "sk-2");
        assert_eq!(store.get(ACCOUNT_ASR_OPENAI).unwrap().as_deref(), Some("sk-2"));
    }

    #[test]
    fn clear_api_key_removes_from_keyring_and_memory() {
        let (_dir, store, state) = state_with_secrets(&[(ACCOUNT_ASR_OPENAI, "sk-stored"), (ACCOUNT_TRANSLATION_DEEPL, "dl-stored")]);
        let redacted = clear_api_key_in_state(&state, ApiKeyField::AsrOpenai).unwrap();
        assert_eq!(redacted.asr.openai.api_key, "");
        assert_eq!(redacted.translation.deepl.api_key, "");
        assert_eq!(state.settings.read().unwrap().asr.openai.api_key, "");
        assert_eq!(store.get(ACCOUNT_ASR_OPENAI).unwrap(), None);
        assert_eq!(state.settings.read().unwrap().translation.deepl.api_key, "dl-stored");
        assert_eq!(store.get(ACCOUNT_TRANSLATION_DEEPL).unwrap().as_deref(), Some("dl-stored"));
    }

    #[test]
    fn reset_section_restores_only_that_section() {
        let (_dir, _store, state) = state_with_secrets(&[]);
        let patch = serde_json::json!({"audio": {"silenceMs": 700}, "overlay": {"maxLines": 5}, "general": {"theme": "dark", "mainWindowWidth": 1200, "shortcuts": {"toggleSession": "Ctrl+Alt+S"}}});
        patch_settings_in_state(&state, &patch, |_| {}).unwrap();
        let saved = reset_section_in_state(&state, SettingsResetSection::Audio).unwrap();
        assert_eq!(saved.audio.silence_ms, 450);
        assert_eq!(saved.overlay.max_lines, 5);
        let saved = reset_section_in_state(&state, SettingsResetSection::Overlay).unwrap();
        assert_eq!(saved.overlay.max_lines, 3);
        assert_eq!(saved.general.theme, ThemeMode::Dark);
        let saved = reset_section_in_state(&state, SettingsResetSection::Appearance).unwrap();
        assert_eq!(saved.general.theme, ThemeMode::System);
        assert_eq!(saved.general.main_window_width, 980);
        assert_eq!(saved.general.close_behavior, CloseBehavior::Tray);
        assert_eq!(saved.general.shortcuts.toggle_session, "Ctrl+Alt+S", "外观重置不应重置快捷键");
        let saved = reset_section_in_state(&state, SettingsResetSection::Shortcuts).unwrap();
        assert_eq!(saved.general.shortcuts.toggle_session, "Ctrl+Shift+Space");
    }

    #[test]
    fn draft_settings_prefer_draft_but_resolve_stored_keys() {
        let (_dir, _store, state) = state_with_secrets(&[(ACCOUNT_TRANSLATION_DEEPL, "dl-stored")]);
        assert_eq!(resolve_draft_settings(&state, None).translation.target_language, "zh-CN");
        let mut draft = Settings::default();
        draft.translation.provider = TranslationProviderKind::DeepL;
        draft.translation.target_language = "ja".into();
        draft.translation.deepl.api_key = "   ".into();
        let resolved = resolve_draft_settings(&state, Some(draft));
        assert_eq!(resolved.translation.target_language, "ja");
        assert_eq!(resolved.translation.deepl.api_key, "dl-stored");
        assert_eq!(state.settings.read().unwrap().translation.target_language, "zh-CN");
        let mut explicit = Settings::default();
        explicit.translation.deepl.api_key = "dl-draft".into();
        assert_eq!(resolve_draft_settings(&state, Some(explicit)).translation.deepl.api_key, "dl-draft");
    }
}

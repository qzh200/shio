use crate::audio::{self, AudioDeviceInfo};
use crate::commands::{overlay::*, save_text_with_dialog};
use crate::domain::{error::{AppError, AppResult}, settings::*};
use crate::frontend_events::EVENT_SETTINGS_CHANGED;
use crate::paths;
use crate::shortcuts::{self, ShortcutRegistration};
use crate::state::AppState;
use crate::storage::secrets;
use chrono::Local;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{AppHandle, Emitter, State};
use tauri_plugin_autostart::ManagerExt;
use ts_rs::TS;
type H = AppHandle;
type St<'a> = State<'a, AppState>;
type Res<T> = AppResult<T>;
type Str = String;
const DIAGNOSTICS_LOG_LINES: usize = 150;
const DIAGNOSTICS_CONTENT_LIMIT: u32 = 50;
macro_rules! api_key_fields {
    ($($variant:ident => $name:literal, $account:ident, $status:ident, $($field:ident).+;)*) => {
        #[derive(Clone, Copy, Debug, PartialEq, Eq, TS)] #[ts(rename_all = "camelCase")] pub enum ApiKeyField { $($variant),* }
        impl ApiKeyField {
            pub fn parse(field: &str) -> AppResult<Self> { match field { $($name => Ok(Self::$variant),)* _ => Err(AppError::Validation(format!("不支持的 API Key 字段：{field}"))) } }
            fn account(self) -> &'static str { match self { $(Self::$variant => secrets::$account),* } }
            fn is_set(self, s: &Settings) -> bool { let key = match self { $(Self::$variant => &s.$($field).+),* }; !key.trim().is_empty() }
        }
        #[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)] #[serde(rename_all = "camelCase")] pub struct SecretStatus { $(pub $status: bool,)* pub keyring_available: bool }
        pub(crate) fn secret_status_from(settings: &Settings, keyring_available: bool) -> SecretStatus { SecretStatus { $($status: ApiKeyField::$variant.is_set(settings),)* keyring_available } }
    };
}
api_key_fields! {
    AsrOpenai => "asrOpenai", ACCOUNT_ASR_OPENAI, asr_openai, asr.openai.api_key;
    TranslationDeepl => "translationDeepl", ACCOUNT_TRANSLATION_DEEPL, translation_deepl, translation.deepl.api_key;
    TranslationLlm => "translationLlm", ACCOUNT_TRANSLATION_LLM, translation_llm, translation.llm.api_key;
    TranslationCustom => "translationCustom", ACCOUNT_TRANSLATION_CUSTOM, translation_custom, translation.custom.api_key;
}
macro_rules! reset_sections {
    ($($variant:ident => $name:literal),* $(,)?) => {
        #[derive(Clone, Copy, Debug, PartialEq, Eq, TS)] #[ts(rename_all = "lowercase")] pub enum SettingsResetSection { $($variant),* }
        impl SettingsResetSection {
            pub fn parse(section: &str) -> AppResult<Self> { match section { $($name => Ok(Self::$variant),)* _ => Err(AppError::Validation(format!("不支持的设置分区：{section}"))) } }
        }
    };
}
reset_sections! { Audio => "audio", Asr => "asr", Translation => "translation", Network => "network", Overlay => "overlay", Appearance => "appearance", Shortcuts => "shortcuts", Privacy => "privacy" }
fn deep_merge(base: &mut Value, patch: &Value) {
    match (base, patch) {
        (Value::Object(b), Value::Object(p)) => { for (k, v) in p { match b.get_mut(k) { Some(e) => deep_merge(e, v), None => { b.insert(k.clone(), v.clone()); } } } }
        (slot, replacement) => *slot = replacement.clone(),
    }
}
pub(crate) fn resolve_draft_settings(state: &AppState, draft: Option<Settings>) -> Settings {
    let stored = state.settings.read().unwrap().clone();
    let mut draft = draft.unwrap_or_else(|| stored.clone());
    secrets::keep_stored_keys(&stored, &mut draft);
    draft
}
pub(crate) fn redacted_settings(state: &AppState) -> Settings { secrets::redact(&state.settings.read().unwrap()) }
pub(crate) fn emit_changed<R: tauri::Runtime>(app: &AppHandle<R>, redacted: &Settings) {
    if let Err(err) = app.emit(EVENT_SETTINGS_CHANGED, redacted) { log::warn!("发送设置变更事件失败：{err}"); }
}
fn fan_out(app: &AppHandle, saved: &Settings) {
    emit_changed(app, saved);
    crate::tray::refresh(app);
}
pub(crate) fn patch_settings_in_state(state: &AppState, patch: &Value, prepare: impl FnOnce(&mut Settings)) -> AppResult<(Settings, Settings)> {
    let (previous, saved) = state.update_settings(|current| {
        let (mut base, bad) = (current.clone(), |msg: String| AppError::Validation(format!("设置格式无效：{msg}")));
        prepare(&mut base);
        if !patch.is_object() { return Err(bad("补丁必须是 JSON 对象".into())); }
        let mut merged = serde_json::to_value(&base)?;
        deep_merge(&mut merged, patch);
        let mut next: Settings = serde_json::from_value(merged).map_err(|err| bad(err.to_string()))?;
        secrets::keep_stored_keys(&base, &mut next);
        if next.history.encrypt != current.history.encrypt {
            if next.history.encrypt && !state.secrets.available() { return Err(AppError::coded("keyring.unavailable", "系统凭据库不可用，无法开启历史数据库加密")); }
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
            SettingsResetSection::Appearance => { let (g, d) = (&mut next.general, GeneralSettings::default()); g.theme = d.theme; g.close_behavior = d.close_behavior; g.launch_at_login = d.launch_at_login; g.main_window_width = d.main_window_width; g.main_window_height = d.main_window_height; }
            // history.encrypt 必须与数据库实际加密状态一致；切换加密需走 set_history_encryption 的 SQLCipher 迁移。
            SettingsResetSection::Privacy => {
                let (h, d, g) = (HistorySettings::default(), GeneralSettings::default(), &mut next.general);
                next.history.enabled = h.enabled; next.history.keep_audio = h.keep_audio;
                g.diagnostics_include_content = d.diagnostics_include_content;
            }
        }
        Ok(next)
    })?;
    Ok(secrets::redact(&saved))
}
pub(crate) fn clear_api_key_in_state(state: &AppState, field: ApiKeyField) -> AppResult<Settings> {
    let account = field.account();
    state.secrets.delete(account)?;
    let (_, saved) = state.update_settings(|current| { let mut next = current.clone(); secrets::clear_key_in_memory(&mut next, account); Ok(next) })?;
    Ok(secrets::redact(&saved))
}
pub(crate) fn persist_settings_redacted(st: &AppState, v: Settings) -> AppResult<Settings> { Ok(secrets::redact(&st.persist_settings(v)?)) }
pub(crate) fn persist_settings_emit<R: tauri::Runtime>(a: &AppHandle<R>, st: &AppState, v: Settings) -> AppResult<Settings> {
    let saved = persist_settings_redacted(st, v)?;
    emit_changed(a, &saved);
    Ok(saved)
}
pub fn persist_settings(a: &AppHandle, st: &AppState, v: Settings) -> AppResult<Settings> {
    let saved = persist_settings_emit(a, st, v)?;
    crate::tray::refresh(a);
    Ok(saved)
}
pub fn sync_autostart<R: tauri::Runtime>(app: &AppHandle<R>, enabled: bool) {
    let m = app.autolaunch();
    match m.is_enabled() { Ok(v) if v == enabled => return, Ok(_) => {}, Err(e) => log::warn!("读取开机自启状态失败：{e}") }
    if let Err(e) = if enabled { m.enable() } else { m.disable() } { log::warn!("{}开机自启失败：{e}", if enabled { "启用" } else { "禁用" }); }
}
#[tauri::command] pub fn get_settings(state: St<'_>) -> Res<Settings> { Ok(redacted_settings(&state)) }
pub(crate) fn patch_settings_core<R: tauri::Runtime>(app: &AppHandle<R>, state: &AppState, patch: &Value) -> AppResult<(Settings, Settings)> {
    // 窗口 getter 会与主线程往返，必须在持有设置写锁之前读取实时位置，避免与窗口事件处理器互锁。
    let mut live = state.settings.read().unwrap().overlay.clone();
    merge_live_overlay_window(app, &mut live);
    let (prev, saved) = patch_settings_in_state(state, patch, |b| apply_live_overlay_window(&mut b.overlay, &live))?;
    if prev.overlay != saved.overlay { apply_overlay_settings(app, &saved.overlay); }
    let (pg, sg) = (&prev.general, &saved.general);
    if (pg.main_window_width, pg.main_window_height) != (sg.main_window_width, sg.main_window_height) { apply_main_window_size(app, sg.main_window_width, sg.main_window_height); }
    Ok((prev, saved))
}
#[tauri::command] pub fn patch_settings(app: H, state: St<'_>, patch: Value) -> Res<Settings> {
    let (prev, saved) = patch_settings_core(&app, &state, &patch)?;
    let (pg, sg) = (&prev.general, &saved.general);
    if pg.launch_at_login != sg.launch_at_login { sync_autostart(&app, sg.launch_at_login); }
    if pg.shortcuts != sg.shortcuts { shortcuts::apply_shortcuts(&app, &state); }
    fan_out(&app, &saved);
    Ok(saved)
}
pub(crate) fn reset_settings_core<R: tauri::Runtime>(app: &AppHandle<R>, state: &AppState) -> AppResult<Settings> {
    secrets::clear_all(state.secrets.as_ref())?;
    // 数据库可能仍处于加密状态：全局重置保留 history.encrypt，关闭加密必须走 set_history_encryption 迁移。
    let next = Settings { history: HistorySettings { encrypt: state.settings.read().unwrap().history.encrypt, ..Default::default() }, ..Default::default() };
    let saved = persist_settings_emit(app, state, next)?;
    apply_overlay_settings(app, &saved.overlay); apply_main_window_size(app, saved.general.main_window_width, saved.general.main_window_height);
    Ok(saved)
}
#[tauri::command]
pub fn reset_settings(app: H, state: St<'_>) -> Res<Settings> {
    let saved = reset_settings_core(&app, &state)?;
    crate::tray::refresh(&app); sync_autostart(&app, false); shortcuts::apply_shortcuts(&app, &state);
    Ok(saved)
}
pub(crate) fn reset_section_core<R: tauri::Runtime>(app: &AppHandle<R>, state: &AppState, section: SettingsResetSection) -> AppResult<Settings> {
    let saved = reset_section_in_state(state, section)?;
    match section {
        SettingsResetSection::Overlay => apply_overlay_settings(app, &saved.overlay),
        SettingsResetSection::Appearance => { let g = &saved.general; apply_main_window_size(app, g.main_window_width, g.main_window_height); }
        _ => {}
    }
    emit_changed(app, &saved);
    Ok(saved)
}
#[tauri::command] pub fn reset_settings_section(app: H, state: St<'_>, section: Str) -> Res<Settings> {
    let section = SettingsResetSection::parse(&section)?; let saved = reset_section_core(&app, &state, section)?;
    match section {
        SettingsResetSection::Appearance => sync_autostart(&app, saved.general.launch_at_login),
        SettingsResetSection::Shortcuts => shortcuts::apply_shortcuts(&app, &state),
        _ => {}
    }
    crate::tray::refresh(&app);
    Ok(saved)
}
#[tauri::command] pub fn secret_status(state: St<'_>) -> SecretStatus { secret_status_from(&state.settings.read().unwrap(), state.secrets.available()) }
pub(crate) fn clear_api_key_core<R: tauri::Runtime>(app: &AppHandle<R>, state: &AppState, field: Str) -> AppResult<Settings> {
    let saved = clear_api_key_in_state(state, ApiKeyField::parse(&field)?)?;
    emit_changed(app, &saved);
    Ok(saved)
}
#[tauri::command] pub fn clear_api_key(app: H, state: St<'_>, field: Str) -> Res<Settings> {
    let saved = clear_api_key_core(&app, &state, field)?;
    crate::tray::refresh(&app);
    Ok(saved)
}
#[tauri::command] pub fn shortcut_status(state: St<'_>) -> Vec<ShortcutRegistration> { state.shortcut_status.lock().unwrap().clone() }
pub(crate) fn diagnostics_file_name(now: chrono::DateTime<Local>) -> String { format!("shio-diagnostics-{}.txt", now.format("%Y%m%d-%H%M%S")) }
pub(crate) fn tail_lines(content: &str, max_lines: usize) -> Vec<&str> {
    let lines: Vec<&str> = content.lines().collect();
    lines[lines.len().saturating_sub(max_lines)..].to_vec()
}
fn describe_device_result(label: &str, result: AppResult<Vec<AudioDeviceInfo>>) -> String {
    match result {
        Ok(devices) if devices.is_empty() => format!("{label}：（无设备）\n"),
        Ok(devices) => { let mut out = format!("{label}：\n"); for d in devices { out.push_str(&format!("  - {} [{}]{}\n", d.name, d.id, if d.is_default { "（默认）" } else { "" })); } out }
        Err(err) => format!("{label}：（枚举失败：{err}）\n"),
    }
}
fn diagnostics_content(state: &AppState, include: bool) -> String {
    if !include { return "（未包含字幕内容；可在「设置 → 数据与隐私」中开启）".into(); }
    let sessions = match state.history.list_sessions() { Ok(list) => list, Err(err) => return format!("（读取会话失败：{err}）") };
    let Some(latest) = sessions.first() else { return "（暂无字幕内容）".into(); };
    let segments = match state.history.session_segments_page(latest.id, DIAGNOSTICS_CONTENT_LIMIT, 0) { Ok(list) => list, Err(err) => return format!("（读取字幕内容失败：{err}）") };
    if segments.is_empty() { return "（暂无字幕内容）".into(); }
    let mut out = format!("会话 #{}（最多 {DIAGNOSTICS_CONTENT_LIMIT} 段）：\n", latest.id);
    for seg in segments {
        let (secs, translated) = (seg.ts_ms / 1000, seg.translated.as_deref().unwrap_or(""));
        if translated.is_empty() { out.push_str(&format!("[{:02}:{:02}] {}\n", secs / 60, secs % 60, seg.original)); }
        else { out.push_str(&format!("[{:02}:{:02}] {} → {}\n", secs / 60, secs % 60, seg.original, translated)); }
    }
    out
}
#[allow(clippy::too_many_arguments)]
pub(crate) fn format_diagnostics(app_version: &str, os_arch: &str, webview_version: &str, data_dir: &str, settings_summary: &str, audio_devices: &str, db_summary: &str, content_summary: &str, runtime_summary: &str, panic_tail: &str, log_tail: &str) -> String {
    format!(
        "Shio 诊断信息\n==============\n版本：{app_version}\n系统：{os_arch}\nWebView2：{webview_version}\n数据目录：{data_dir}\n生成时间：{generated}\n\n\
         [设置（API Key 已脱敏）]\n{settings_summary}\n\n[音频设备]\n{audio_devices}\n[数据库]\n{db_summary}\n\n[字幕内容]\n{content_summary}\n\n[运行时]\n{runtime_summary}\n\n\
         [崩溃日志（最多 {DIAGNOSTICS_LOG_LINES} 行）]\n{panic_tail}\n\n[日志尾部（最多 {DIAGNOSTICS_LOG_LINES} 行）]\n{log_tail}\n",
        generated = Local::now().to_rfc3339_opts(chrono::SecondsFormat::Secs, false),
    )
}
fn read_log_tail(path: &std::path::Path, empty: &str, missing: &str) -> String {
    match std::fs::read_to_string(path) {
        Ok(text) => { let tail = tail_lines(&text, DIAGNOSTICS_LOG_LINES); if tail.is_empty() { empty.into() } else { tail.join("\n") } }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => missing.into(),
        Err(e) => format!("（读取日志失败：{e}）"),
    }
}
fn mask_url_credentials(raw: &str) -> String {
    let Some((scheme, rest)) = raw.split_once("://") else { return raw.to_string(); };
    let (authority, suffix) = match rest.find(['/', '?', '#']) { Some(index) => (&rest[..index], &rest[index..]), None => (rest, "") };
    let Some((userinfo, host)) = authority.rsplit_once('@') else { return raw.to_string(); };
    let user = userinfo.split_once(':').map_or(userinfo, |(user, _)| user);
    format!("{scheme}://{user}:***@{host}{suffix}")
}
#[allow(clippy::too_many_arguments)]
pub(crate) fn build_diagnostics_report(state: &AppState, app_version: &str, os_arch: &str, webview_version: &str, data_dir: &str, log_path: &std::path::Path, panic_path: &std::path::Path, probe: impl Fn(&str, AudioSourceKind) -> AppResult<Vec<AudioDeviceInfo>>) -> AppResult<String> {
    let mut redacted = redacted_settings(state);
    redacted.proxy.url = mask_url_credentials(&redacted.proxy.url);
    let include_content = redacted.general.diagnostics_include_content;
    let summary = serde_json::to_string_pretty(&redacted)?;
    let dev = |label: &str, kind| describe_device_result(label, probe(label, kind));
    let audio = dev("回环（系统输出）", AudioSourceKind::Loopback) + &dev("麦克风", AudioSourceKind::Microphone);
    let db = match state.history.list_sessions() {
        Ok(list) => format!("会话数：{}\n字幕段数：{}", list.len(), list.iter().map(|s| u64::from(s.segment_count)).sum::<u64>()),
        Err(e) => format!("读取数据库统计失败：{e}"),
    };
    let content_summary = diagnostics_content(state, include_content);
    let (hits, misses, entries) = state.translation_cache.stats();
    let runtime = format!("缓存命中：{hits}\n缓存未命中：{misses}\n缓存条目：{entries}");
    let log = read_log_tail(log_path, "（日志为空）", "（暂无日志）"); let panic = read_log_tail(panic_path, "（崩溃日志为空）", "（暂无崩溃日志）");
    Ok(format_diagnostics(app_version, os_arch, webview_version, data_dir, &summary, &audio, &db, &content_summary, &runtime, &panic, &log))
}
#[tauri::command] pub async fn export_diagnostics(app: H, state: St<'_>) -> Res<Option<String>> {
    let os = format!("{} / {}", std::env::consts::OS, std::env::consts::ARCH); let web = tauri::webview_version().unwrap_or_else(|e| format!("未知（{e}）")); let dir = paths::data_dir().display().to_string();
    let content = build_diagnostics_report(&state, env!("CARGO_PKG_VERSION"), &os, &web, &dir, &paths::log_path(), &paths::log_dir().join("shio-panic.log"), |_, kind| audio::list_devices(kind))?;
    let file = diagnostics_file_name(Local::now());
    tauri::async_runtime::spawn_blocking(move || save_text_with_dialog(&app, &file, &content, ("文本文件", &["txt"]))).await.map_err(|err| AppError::Io(format!("导出诊断信息任务异常终止：{err}")))?
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::settings::{CloseBehavior, ThemeMode, TranslationProviderKind};
    use crate::pipeline::EventSink;
    use crate::storage::secrets::{MemorySecretStore, SecretStore, ACCOUNT_ASR_OPENAI, ACCOUNT_TRANSLATION_DEEPL};
    use chrono::TimeZone; use std::sync::Arc;
    fn state_with_secrets(keys: &[(&str, &str)]) -> (tempfile::TempDir, Arc<MemorySecretStore>, AppState) {
        let dir = tempfile::tempdir().unwrap();
        let store = Arc::new(MemorySecretStore::new());
        for (account, value) in keys { store.set(account, value).unwrap(); }
        let sink: EventSink = Arc::new(|_| {});
        let state = AppState::initialize_with_secrets(dir.path().to_path_buf(), sink, store.clone()).unwrap();
        (dir, store, state)
    }
    #[test]
    fn diagnostics_helpers_and_report() {
        assert_eq!(diagnostics_file_name(Local.with_ymd_and_hms(2026, 12, 26, 9, 5, 7).unwrap()), "shio-diagnostics-20261226-090507.txt");
        let content = (1..=200).map(|i| format!("line {i}")).collect::<Vec<_>>().join("\n");
        let tail = tail_lines(&content, 150);
        assert_eq!((tail.len(), tail.first(), tail.last()), (150, Some(&"line 51"), Some(&"line 200")));
        assert_eq!(tail_lines("only", 150), vec!["only"]); assert!(tail_lines("", 150).is_empty());
        for (raw, expected) in [("http://127.0.0.1:7890", "http://127.0.0.1:7890"), ("127.0.0.1:7890", "127.0.0.1:7890"), ("socks5://user:secret@127.0.0.1:1080", "socks5://user:***@127.0.0.1:1080"), ("http://user@proxy.local/path?x=1#frag", "http://user:***@proxy.local/path?x=1#frag"), ("http://user:pass@proxy.local", "http://user:***@proxy.local"), ("", "")] {
            assert_eq!(mask_url_credentials(raw), expected);
        }
        let mut settings = Settings::default();
        settings.asr.openai.api_key = "sk-secret-asr".into();
        settings.translation.deepl.api_key = "deepl-secret".into();
        settings.translation.llm.api_key = "llm-secret".into();
        let summary = serde_json::to_string_pretty(&secrets::redact(&settings)).unwrap();
        let report = format_diagnostics("0.1.0", "windows / x86_64", "120.0.0.0", "C:\\Users\\demo\\.shio", &summary, "回环（系统输出）：\n  - 扬声器 [dev-1]（默认）\n", "会话数：2\n字幕段数：5", "（未包含字幕内容）", "丢弃分段：1\n重试次数：2", "line a\nline b", "log a\nlog b");
        for expected in ["版本：0.1.0", "WebView2：120.0.0.0", "数据目录：C:\\Users\\demo\\.shio", "API Key 已脱敏", "会话数：2", "字幕段数：5", "[字幕内容]\n（未包含字幕内容）", "重试次数：2", "line b", "log b"] { assert!(report.contains(expected), "缺少 {expected}"); }
        for secret in ["sk-secret-asr", "deepl-secret", "llm-secret"] { assert!(!report.contains(secret), "诊断信息不能包含 API Key"); }
        let mut base = serde_json::json!({"a": {"b": 1, "c": [1, 2]}, "d": true});
        deep_merge(&mut base, &serde_json::json!({"a": {"c": [3], "e": {"f": 2}}, "d": "x"}));
        assert_eq!(base, serde_json::json!({"a": {"b": 1, "c": [3], "e": {"f": 2}}, "d": "x"}));
    }
    #[test]
    fn parse_enums_and_secret_status() {
        for field in ["asrOpenai", "translationDeepl", "translationLlm", "translationCustom"] { assert!(ApiKeyField::parse(field).is_ok(), "应接受密钥字段 {field}"); }
        assert!(matches!(ApiKeyField::parse("unknown"), Err(AppError::Validation(_))));
        for section in ["audio", "asr", "translation", "network", "overlay", "appearance", "shortcuts", "privacy"] { assert!(SettingsResetSection::parse(section).is_ok(), "应接受分区 {section}"); }
        for removed in ["about", "presets", "sync"] { assert!(matches!(SettingsResetSection::parse(removed), Err(AppError::Validation(_)))); }
        let mut settings = Settings::default(); settings.asr.openai.api_key = "sk".into(); settings.translation.deepl.api_key = "  ".into(); settings.translation.llm.api_key = "ll".into(); settings.translation.custom.api_key = "cu".into();
        let status = secret_status_from(&settings, false);
        assert_eq!((status.asr_openai, status.translation_deepl, status.translation_llm, status.translation_custom, status.keyring_available), (true, false, true, true, false));
        assert!(secret_status_from(&settings, true).keyring_available);
    }
    #[test]
    fn patch_merges_validates_and_preserves_secrets() {
        let (dir, store, state) = state_with_secrets(&[(ACCOUNT_ASR_OPENAI, "sk-stored")]);
        let (previous, saved) = patch_settings_in_state(&state, &serde_json::json!({"audio": {"silenceMs": 700}, "overlay": {"showOriginal": false, "fontSize": 26}, "translation": {"deepl": {"pro": true}}, "general": {"shortcuts": {"toggleSession": "Ctrl+Alt+S"}}}), |_| {}).unwrap();
        assert_eq!((saved.audio.silence_ms, saved.audio.min_speech_ms, saved.overlay.show_original, saved.overlay.font_size, saved.translation.deepl.pro, saved.general.shortcuts.toggle_session.as_str()), (700, previous.audio.min_speech_ms, false, 26, true, "Ctrl+Alt+S"));
        assert_eq!((state.settings_store.load().audio.silence_ms, state.settings_store.load().overlay.font_size), (700, 26));
        let (before, settings_path) = (state.settings.read().unwrap().clone(), dir.path().join("settings.json"));
        let before_file = std::fs::read_to_string(&settings_path).ok();
        for invalid in [serde_json::json!({"overlay": {"opacity": 0.1}, "audio": {"silenceMs": 700}, "asr": {"openai": {"apiKey": "sk-new"}}}), serde_json::json!([1, 2, 3])] { assert!(matches!(patch_settings_in_state(&state, &invalid, |_| {}), Err(AppError::Validation(_)))); }
        match patch_settings_in_state(&state, &serde_json::json!({"audio": {"silenceMs": "abc"}}), |_| {}) {
            Err(AppError::Validation(message)) => assert!(message.starts_with("设置格式无效："), "{message}"),
            other => panic!("类型错误应返回设置格式无效：{other:?}"),
        }
        match patch_settings_in_state(&state, &serde_json::json!({"history": {"encrypt": true}}), |_| {}) {
            Err(AppError::Validation(message)) => assert!(message.contains("加密")),
            other => panic!("应拒绝直接切换加密：{other:?}"),
        }
        assert_eq!((state.settings.read().unwrap().clone(), std::fs::read_to_string(&settings_path).ok(), store.get(ACCOUNT_ASR_OPENAI).unwrap()), (before, before_file, Some("sk-stored".to_string())));
        let (_, saved) = patch_settings_in_state(&state, &serde_json::json!({"asr": {"openai": {"apiKey": "sk-1"}}, "translation": {"deepl": {"apiKey": "dl-1"}}}), |_| {}).unwrap();
        assert_eq!((saved.asr.openai.api_key.as_str(), saved.translation.deepl.api_key.as_str(), state.settings.read().unwrap().asr.openai.api_key.as_str(), store.get(ACCOUNT_TRANSLATION_DEEPL).unwrap().as_deref()), ("", "", "sk-1", Some("dl-1")));
        let file = std::fs::read_to_string(dir.path().join("settings.json")).unwrap();
        assert!(!file.contains("sk-1") && !file.contains("dl-1"));
        patch_settings_in_state(&state, &serde_json::json!({"asr": {"openai": {"apiKey": ""}}, "translation": {"deepl": {"apiKey": "   "}}}), |_| {}).unwrap();
        assert_eq!((state.settings.read().unwrap().asr.openai.api_key.as_str(), state.settings.read().unwrap().translation.deepl.api_key.as_str()), ("sk-1", "dl-1"));
        patch_settings_in_state(&state, &serde_json::json!({"asr": {"openai": {"apiKey": "sk-2"}}}), |_| {}).unwrap();
        assert_eq!((state.settings.read().unwrap().asr.openai.api_key.as_str(), store.get(ACCOUNT_ASR_OPENAI).unwrap().as_deref()), ("sk-2", Some("sk-2")));
    }
    #[test]
    fn switching_to_custom_translation_provider_before_url_is_saved() {
        let (_dir, _store, state) = state_with_secrets(&[]);
        let (_, saved) = patch_settings_in_state(&state, &serde_json::json!({"translation": {"provider": "custom"}}), |_| {}).unwrap();
        assert_eq!((saved.translation.provider, saved.translation.custom.url.as_str()), (TranslationProviderKind::Custom, ""));
        let (_, saved) = patch_settings_in_state(&state, &serde_json::json!({"translation": {"custom": {"url": "https://example.com/translate"}}}), |_| {}).unwrap();
        assert_eq!(saved.translation.custom.url, "https://example.com/translate");
        assert!(matches!(patch_settings_in_state(&state, &serde_json::json!({"translation": {"custom": {"url": "not-a-url"}}}), |_| {}), Err(AppError::Validation(_))));
        assert_eq!(state.settings.read().unwrap().translation.custom.url, "https://example.com/translate");
    }
    #[test]
    fn clear_keys() {
        let (_dir, store, state) = state_with_secrets(&[(ACCOUNT_ASR_OPENAI, "sk-stored"), (ACCOUNT_TRANSLATION_DEEPL, "dl-stored"), (secrets::ACCOUNT_TRANSLATION_LLM, "ll-stored"), (secrets::ACCOUNT_TRANSLATION_CUSTOM, "cu-stored")]);
        let redacted = clear_api_key_in_state(&state, ApiKeyField::AsrOpenai).unwrap();
        assert_eq!((redacted.asr.openai.api_key.as_str(), redacted.translation.deepl.api_key.as_str(), store.get(ACCOUNT_ASR_OPENAI).unwrap().as_deref(), state.settings.read().unwrap().translation.deepl.api_key.as_str()), ("", "", None, "dl-stored"));
        for field in [ApiKeyField::TranslationLlm, ApiKeyField::TranslationCustom] { clear_api_key_in_state(&state, field).unwrap(); }
        assert!(state.settings.read().unwrap().translation.llm.api_key.is_empty() && state.settings.read().unwrap().translation.custom.api_key.is_empty());
        assert_eq!(store.entries().len(), 1);
    }
    #[test]
    fn reset_sections_preserve_adjacent_settings() {
        let (_dir, _store, state) = state_with_secrets(&[]);
        patch_settings_in_state(&state, &serde_json::json!({"audio": {"silenceMs": 700}, "overlay": {"fontSize": 26}, "general": {"theme": "dark", "mainWindowWidth": 1200, "shortcuts": {"toggleSession": "Ctrl+Alt+S"}, "diagnosticsIncludeContent": true}, "history": {"enabled": false, "keepAudio": true}}), |_| {}).unwrap();
        state.update_settings(|c| { let mut n = c.clone(); n.history.encrypt = true; Ok(n) }).unwrap();
        let saved = reset_section_in_state(&state, SettingsResetSection::Audio).unwrap(); assert_eq!((saved.audio.silence_ms, saved.audio.auto_gain, saved.overlay.font_size), (150, true, 26));
        let saved = reset_section_in_state(&state, SettingsResetSection::Overlay).unwrap(); assert_eq!((saved.overlay.font_size, saved.general.theme), (22, ThemeMode::Dark));
        let saved = reset_section_in_state(&state, SettingsResetSection::Appearance).unwrap();
        assert_eq!((saved.general.theme, saved.general.main_window_width, saved.general.close_behavior, saved.general.shortcuts.toggle_session.as_str()), (ThemeMode::System, 980, CloseBehavior::Tray, "Ctrl+Alt+S"));
        assert_eq!(reset_section_in_state(&state, SettingsResetSection::Shortcuts).unwrap().general.shortcuts.toggle_session, "Ctrl+Shift+Space");
        let saved = reset_section_in_state(&state, SettingsResetSection::Privacy).unwrap();
        assert_eq!((saved.history.enabled, saved.history.keep_audio, saved.history.encrypt, saved.general.diagnostics_include_content, saved.general.theme), (true, false, true, false, ThemeMode::System));
    }
    #[test]
    fn draft_settings_and_diagnostics_content() {
        let (_dir, _store, state) = state_with_secrets(&[(ACCOUNT_TRANSLATION_DEEPL, "dl-stored")]);
        assert_eq!(resolve_draft_settings(&state, None).translation.target_language, "zh-CN");
        let mut draft = Settings::default();
        draft.translation.provider = TranslationProviderKind::DeepL; draft.translation.target_language = "ja".into(); draft.translation.deepl.api_key = "   ".into();
        let resolved = resolve_draft_settings(&state, Some(draft));
        assert_eq!((resolved.translation.target_language.as_str(), resolved.translation.deepl.api_key.as_str(), state.settings.read().unwrap().translation.target_language.as_str()), ("ja", "dl-stored", "zh-CN"));
        let mut explicit = Settings::default(); explicit.translation.deepl.api_key = "dl-draft".into();
        assert_eq!(resolve_draft_settings(&state, Some(explicit)).translation.deepl.api_key, "dl-draft");
        assert!(diagnostics_content(&state, false).contains("未包含字幕内容") && diagnostics_content(&state, true).contains("暂无字幕内容"));
        let session_id = state.history.create_session("auto", "zh-CN").unwrap();
        let seg = crate::domain::subtitle::NewSegment { ts_ms: 65_000, original: "hello world", translated: Some("你好世界"), translated_secondary: None, detected_lang: Some("en"), target_lang: Some("zh-CN"), duration_ms: 1000, latency_ms: 10, edited: false, translation_skipped: false, asr_ms: 0, translate_ms: 0 };
        state.history.add_segment(session_id, seg).unwrap();
        let on = diagnostics_content(&state, true);
        assert!(on.contains("hello world → 你好世界") && on.contains("[01:05]") && !diagnostics_content(&state, false).contains("hello world"), "{on}");
    }
    #[test]
    fn enabling_history_encrypt_requires_available_keyring() {
        struct UnavailableStore(MemorySecretStore);
        impl SecretStore for UnavailableStore {
            fn get(&self, account: &str) -> AppResult<Option<String>> { self.0.get(account) }
            fn set(&self, account: &str, value: &str) -> AppResult<()> { self.0.set(account, value) }
            fn delete(&self, account: &str) -> AppResult<()> { self.0.delete(account) }
            fn available(&self) -> bool { false }
        }
        let dir = tempfile::tempdir().unwrap();
        let state = AppState::initialize_with_secrets(dir.path().to_path_buf(), Arc::new(|_| {}) as EventSink, Arc::new(UnavailableStore(MemorySecretStore::new()))).unwrap();
        match patch_settings_in_state(&state, &serde_json::json!({"history": {"encrypt": true}}), |_| {}) {
            Err(AppError::Coded { code, .. }) => assert_eq!(code, "keyring.unavailable"),
            other => panic!("凭据库不可用时应返回 keyring.unavailable：{other:?}"),
        }
        assert!(!state.settings.read().unwrap().history.encrypt);
    }

    use tauri::Manager;
    use tauri::test::MockRuntime;
    use tauri::{WebviewUrl, WebviewWindowBuilder};
    fn mock_app_with_state(keys: &[(&str, &str)]) -> (tempfile::TempDir, Arc<MemorySecretStore>, tauri::App<MockRuntime>) {
        let dir = tempfile::tempdir().unwrap();
        let store = Arc::new(MemorySecretStore::new());
        for (account, value) in keys { store.set(account, value).unwrap(); }
        let sink: EventSink = Arc::new(|_| {});
        let state = AppState::initialize_with_secrets(dir.path().to_path_buf(), sink, store.clone()).unwrap();
        let app = tauri::test::mock_app(); app.manage(state); (dir, store, app)
    }
    fn add_window(app: &tauri::App<MockRuntime>, label: &str) { WebviewWindowBuilder::new(app, label, WebviewUrl::App("index.html".into())).build().unwrap(); }
    #[test]
    fn state_commands_and_clear_api_key_core() {
        let (_dir, store, app) = mock_app_with_state(&[(ACCOUNT_ASR_OPENAI, "sk-test")]);
        let st = app.state::<AppState>();
        let settings = get_settings(st.clone()).unwrap();
        assert!(settings.asr.openai.api_key.is_empty());
        let status = secret_status(st.clone());
        assert!(status.asr_openai && status.keyring_available);
        assert!(shortcut_status(st.clone()).is_empty());
        *st.shortcut_status.lock().unwrap() = vec![ShortcutRegistration { action: "toggleSession".into(), accelerator: "Ctrl+Shift+Space".into(), registered: true, error: None }];
        assert_eq!(shortcut_status(st.clone()).len(), 1);
        let saved = clear_api_key_core(app.handle(), &st, "asrOpenai".into()).unwrap();
        assert!(saved.asr.openai.api_key.is_empty());
        assert_eq!(store.get(ACCOUNT_ASR_OPENAI).unwrap(), None);
        assert!(matches!(clear_api_key_core(app.handle(), &st, "unknown".into()).unwrap_err(), AppError::Validation(_)));
    }
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn patch_and_reset_cores_with_mock_windows() {
        let (_dir, store, app) = mock_app_with_state(&[(ACCOUNT_ASR_OPENAI, "sk-test"), (secrets::ACCOUNT_TRANSLATION_DEEPL, "dl-test")]);
        let st = app.state::<AppState>();
        add_window(&app, "main"); add_window(&app, "overlay");
        let (prev, saved) = patch_settings_core(app.handle(), &st, &serde_json::json!({"overlay": {"showOriginal": false, "fontSize": 26}, "general": {"mainWindowWidth": 1100, "mainWindowHeight": 700}, "audio": {"silenceMs": 650}})).unwrap();
        assert_eq!((prev.overlay.show_original, saved.overlay.show_original, saved.overlay.font_size, saved.general.main_window_width, saved.general.main_window_height, saved.audio.silence_ms), (true, false, 26, 1100, 700, 650));
        assert_eq!(st.settings_store.load().overlay.font_size, 26);
        assert!(matches!(patch_settings_core(app.handle(), &st, &serde_json::json!([1])).unwrap_err(), AppError::Validation(_)));
        // 分区重置核心
        let saved = reset_section_core(app.handle(), &st, SettingsResetSection::Overlay).unwrap();
        assert_eq!(saved.overlay.font_size, 22);
        let saved = reset_section_core(app.handle(), &st, SettingsResetSection::Appearance).unwrap();
        assert_eq!(saved.general.main_window_width, 980);
        let saved = reset_section_core(app.handle(), &st, SettingsResetSection::Audio).unwrap();
        assert_eq!(saved.audio.silence_ms, Settings::default().audio.silence_ms);
        // 全局重置核心：清除密钥、保留加密标志
        st.update_settings(|c| { let mut n = c.clone(); n.history.encrypt = false; Ok(n) }).unwrap();
        let saved = reset_settings_core(app.handle(), &st).unwrap();
        assert!(saved.asr.openai.api_key.is_empty() && saved.translation.deepl.api_key.is_empty());
        assert_eq!(store.entries().len(), 0);
        assert_eq!((saved.overlay.font_size, saved.general.main_window_width), (22, 980));
    }
    #[test]
    fn diagnostics_report_covers_content_devices_logs_and_errors() {
        let (dir, _store, app) = mock_app_with_state(&[]);
        let st = app.state::<AppState>();
        let mut settings = st.settings.read().unwrap().clone();
        settings.proxy.mode = ProxyMode::Custom; settings.proxy.url = "socks5://user:pass@proxy.local:1080".into();
        st.update_settings(|_| Ok(settings.clone())).unwrap();
        let log = dir.path().join("shio.log"); let panic = dir.path().join("panic.log");
        let report = build_diagnostics_report(&st, "0.1.0", "win/x64", "120", "C:\\data", &log, &panic, |_, kind| if kind == AudioSourceKind::Loopback { Ok(vec![AudioDeviceInfo { id: "d1".into(), name: "扬声器".into(), is_default: true }]) } else { Err(AppError::Audio("no mic".into())) }).unwrap();
        assert!(report.contains("socks5://user:***@proxy.local:1080") && !report.contains(":pass@"));
        assert!(report.contains("（暂无日志）") && report.contains("（暂无崩溃日志）"));
        assert!(report.contains("（未包含字幕内容"));
        assert!(report.contains("回环（系统输出）：") && report.contains("扬声器 [d1]（默认）") && report.contains("麦克风：（枚举失败"));
        assert!(report.contains("会话数：0"));
        // 日志为空 / 有内容 / 读取失败（目录）
        std::fs::write(&log, "").unwrap(); std::fs::write(&panic, "panic line").unwrap();
        let report = build_diagnostics_report(&st, "0.1.0", "win/x64", "120", "C:\\data", &log, &panic, |_, _| Ok(vec![])).unwrap();
        assert!(report.contains("（日志为空）") && report.contains("panic line") && report.contains("回环（系统输出）：（无设备）"));
        std::fs::write(&log, "a\nb\n").unwrap();
        let report = build_diagnostics_report(&st, "0.1.0", "win/x64", "120", "C:\\data", &log, &panic, |_, _| Ok(vec![])).unwrap();
        assert!(report.contains("a\nb"));
        let report = build_diagnostics_report(&st, "0.1.0", "win/x64", "120", "C:\\data", dir.path(), &panic, |_, _| Ok(vec![])).unwrap();
        assert!(report.contains("（读取日志失败"));
        // 开启字幕内容：无会话 / 有会话但无字幕 / 有字幕（含未翻译）
        let mut with_content = st.settings.read().unwrap().clone(); with_content.general.diagnostics_include_content = true;
        st.update_settings(|_| Ok(with_content.clone())).unwrap();
        let report = build_diagnostics_report(&st, "0.1.0", "win/x64", "120", "C:\\data", &log, &panic, |_, _| Ok(vec![])).unwrap();
        assert!(report.contains("（暂无字幕内容）"));
        let session = st.history.create_session("en", "zh-CN").unwrap();
        let report = build_diagnostics_report(&st, "0.1.0", "win/x64", "120", "C:\\data", &log, &panic, |_, _| Ok(vec![])).unwrap();
        assert!(report.contains("（暂无字幕内容）"));
        st.history.add_segment(session, crate::domain::subtitle::NewSegment { ts_ms: 65_000, original: "hello", translated: Some("你好"), translated_secondary: None, detected_lang: Some("en"), target_lang: Some("zh-CN"), duration_ms: 500, latency_ms: 10, edited: false, translation_skipped: false, asr_ms: 0, translate_ms: 0 }).unwrap();
        st.history.add_segment(session, crate::domain::subtitle::NewSegment { ts_ms: 3_000, original: "raw", translated: None, translated_secondary: None, detected_lang: None, target_lang: None, duration_ms: 500, latency_ms: 10, edited: false, translation_skipped: true, asr_ms: 0, translate_ms: 0 }).unwrap();
        let report = build_diagnostics_report(&st, "0.1.0", "win/x64", "120", "C:\\data", &log, &panic, |_, _| Ok(vec![])).unwrap();
        assert!(report.contains("[01:05] hello → 你好") && report.contains("[00:03] raw"));
    }
}

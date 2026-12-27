use crate::audio::{self, AudioDeviceInfo};
use crate::commands::{overlay::*, save_text_with_dialog};
use crate::domain::{error::{AppError, AppResult}, language::is_valid_target_language, settings::*, stats::RuntimeStatsSnapshot};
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
use tauri_plugin_dialog::DialogExt;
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
    TranslationMicrosoft => "translationMicrosoft", ACCOUNT_TRANSLATION_MICROSOFT, translation_microsoft, translation.microsoft.api_key;
    TranslationLlm => "translationLlm", ACCOUNT_TRANSLATION_LLM, translation_llm, translation.llm.api_key;
    TranslationLibretranslate => "translationLibretranslate", ACCOUNT_TRANSLATION_LIBRETRANSLATE, translation_libretranslate, translation.libretranslate.api_key;
    TranslationBaidu => "translationBaidu", ACCOUNT_TRANSLATION_BAIDU, translation_baidu, translation.baidu.secret_key;
    TranslationYoudao => "translationYoudao", ACCOUNT_TRANSLATION_YOUDAO, translation_youdao, translation.youdao.app_secret;
    TranslationTencent => "translationTencent", ACCOUNT_TRANSLATION_TENCENT, translation_tencent, translation.tencent.secret_key;
    TranslationAzure => "translationAzure", ACCOUNT_TRANSLATION_AZURE, translation_azure, translation.azure.api_key;
    TranslationVolcengine => "translationVolcengine", ACCOUNT_TRANSLATION_VOLCENGINE, translation_volcengine, translation.volcengine.secret_key;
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
reset_sections! { Audio => "audio", Asr => "asr", Translation => "translation", Network => "network", Overlay => "overlay", Appearance => "appearance", Shortcuts => "shortcuts", Presets => "presets", Privacy => "privacy", Sync => "sync" }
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
fn generate_overlay_token() -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut bytes = [0u8; 12];
    rand::RngCore::fill_bytes(&mut rand::thread_rng(), &mut bytes);
    let mut out = String::with_capacity(24);
    for byte in bytes { out.push(HEX[usize::from(byte >> 4)] as char); out.push(HEX[usize::from(byte & 0x0f)] as char); }
    out
}
fn ensure_web_overlay_token(next: &mut Settings) {
    let overlay = &mut next.overlay;
    if (overlay.web_overlay_enabled || overlay.remote_control_enabled) && overlay.web_overlay_token.trim().is_empty() { overlay.web_overlay_token = generate_overlay_token(); }
}
fn fan_out(app: &AppHandle, state: &AppState, saved: &Settings) -> AppResult<()> {
    emit_changed(app, saved);
    crate::tray::refresh(app);
    apply_pipeline_if_running(state, saved);
    crate::automation::sync(app);
    crate::web_overlay::sync_server(app, state, saved)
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
        ensure_web_overlay_token(&mut next);
        next.validate()?;
        Ok(next)
    })?;
    Ok((previous, secrets::redact(&saved)))
}
pub(crate) fn reset_section_in_state(state: &AppState, section: SettingsResetSection) -> AppResult<Settings> {
    if section == SettingsResetSection::Sync { secrets::set_sync_passphrase(state.secrets.as_ref(), None)?; }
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
            SettingsResetSection::Presets => { let (g, d) = (&mut next.general, GeneralSettings::default()); g.presets = d.presets; g.app_rules = d.app_rules; g.auto_switch_presets = d.auto_switch_presets; }
            // history.encrypt 必须与数据库实际加密状态一致；切换加密需走 set_history_encryption 的 SQLCipher 迁移。
            SettingsResetSection::Privacy => {
                let (h, d, g) = (HistorySettings::default(), GeneralSettings::default(), &mut next.general);
                next.history.enabled = h.enabled; next.history.retention_days = h.retention_days; next.history.retention_max_sessions = h.retention_max_sessions; next.history.keep_audio = h.keep_audio;
                g.auto_summary = d.auto_summary; g.diagnostics_include_content = d.diagnostics_include_content;
            }
            SettingsResetSection::Sync => next.sync = SyncSettings::default(),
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
fn apply_pipeline_if_running(state: &AppState, saved: &Settings) {
    if state.pipeline.state().running { if let Err(err) = state.pipeline.apply_settings(saved) { log::warn!("运行中的翻译管线应用新设置失败：{err}"); } }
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
    fan_out(&app, &state, &saved)?;
    Ok(saved)
}
pub(crate) fn reset_settings_core<R: tauri::Runtime>(app: &AppHandle<R>, state: &AppState) -> AppResult<Settings> {
    secrets::clear_all(state.secrets.as_ref())?;
    // 数据库可能仍处于加密状态：全局重置保留 history.encrypt，关闭加密必须走 set_history_encryption 迁移。
    let next = Settings { history: HistorySettings { encrypt: state.settings.read().unwrap().history.encrypt, ..Default::default() }, ..Default::default() };
    let saved = persist_settings_emit(app, state, next)?;
    apply_overlay_settings(app, &saved.overlay); apply_main_window_size(app, saved.general.main_window_width, saved.general.main_window_height);
    apply_pipeline_if_running(state, &saved);
    Ok(saved)
}
#[tauri::command]
pub fn reset_settings(app: H, state: St<'_>) -> Res<Settings> {
    let saved = reset_settings_core(&app, &state)?;
    crate::tray::refresh(&app); sync_autostart(&app, false); shortcuts::apply_shortcuts(&app, &state);
    crate::automation::sync(&app); crate::web_overlay::sync_server(&app, &state, &saved)?;
    Ok(saved)
}
pub(crate) fn reset_section_core<R: tauri::Runtime>(app: &AppHandle<R>, state: &AppState, section: SettingsResetSection) -> AppResult<Settings> {
    let saved = reset_section_in_state(state, section)?;
    match section {
        SettingsResetSection::Overlay => apply_overlay_settings(app, &saved.overlay),
        SettingsResetSection::Appearance => { let g = &saved.general; apply_main_window_size(app, g.main_window_width, g.main_window_height); }
        _ => {}
    }
    emit_changed(app, &saved); apply_pipeline_if_running(state, &saved);
    Ok(saved)
}
#[tauri::command] pub fn reset_settings_section(app: H, state: St<'_>, section: Str) -> Res<Settings> {
    let section = SettingsResetSection::parse(&section)?; let saved = reset_section_core(&app, &state, section)?;
    match section {
        SettingsResetSection::Overlay => crate::web_overlay::sync_server(&app, &state, &saved)?,
        SettingsResetSection::Appearance => sync_autostart(&app, saved.general.launch_at_login),
        SettingsResetSection::Shortcuts => shortcuts::apply_shortcuts(&app, &state),
        _ => {}
    }
    crate::tray::refresh(&app); crate::automation::sync(&app);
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
macro_rules! put {
    ($map:expr, $key:literal, $value:expr) => { if let Some(v) = $value { $map.insert($key.into(), serde_json::json!(v)); } };
}
pub(crate) fn preset_patch(preset: &ScenePreset, glossary: Option<&str>) -> Value {
    let mut audio = serde_json::Map::new();
    audio.insert("source".into(), serde_json::json!(preset.audio_source));
    put!(audio, "deviceId", &preset.audio_device_id); put!(audio, "micDeviceId", &preset.audio_mic_device_id);
    if !preset.audio_process_names.is_empty() { audio.insert("processNames".into(), serde_json::json!(preset.audio_process_names)); }
    put!(audio, "noiseSuppression", preset.noise_suppression); put!(audio, "autoGain", preset.auto_gain); put!(audio, "echoCancel", preset.echo_cancel); put!(audio, "silenceMs", preset.silence_ms); put!(audio, "maxSegmentMs", preset.max_segment_ms);
    let mut asr = serde_json::Map::new();
    asr.insert("provider".into(), serde_json::json!(preset.asr_provider)); asr.insert("diarization".into(), serde_json::json!({ "enabled": preset.diarization_enabled }));
    let mut local = serde_json::Map::new();
    put!(local, "modelPath", &preset.asr_model_path); put!(local, "useGpu", preset.asr_use_gpu);
    if !local.is_empty() { asr.insert("local".into(), Value::Object(local)); }
    if let Some(value) = &preset.sherpa_model_dir { asr.insert("sherpa".into(), serde_json::json!({ "modelDir": value })); }
    let mut translation = serde_json::Map::new();
    translation.insert("provider".into(), serde_json::json!(preset.translation_provider)); translation.insert("targetLanguage".into(), Value::String(preset.target_language.clone()));
    translation.insert("fallbackProviders".into(), serde_json::json!(preset.fallback_providers)); translation.insert("llm".into(), serde_json::json!({ "domainPreset": preset.llm_domain_preset }));
    put!(translation, "sourceLanguage", &preset.source_language);
    if let Some(content) = glossary { translation.insert("glossary".into(), Value::String(content.to_string())); }
    let mut overlay = serde_json::Map::new();
    overlay.insert("stylePreset".into(), serde_json::json!(preset.overlay_style)); overlay.insert("snapPosition".into(), serde_json::json!(preset.snap_position));
    put!(overlay, "fontSize", preset.overlay_font_size); put!(overlay, "opacity", preset.overlay_opacity);
    put!(overlay, "showOriginal", preset.overlay_show_original); put!(overlay, "showTranslation", preset.overlay_show_translation);
    put!(overlay, "fontFamily", &preset.overlay_font_family);
    serde_json::json!({ "audio": audio, "asr": asr, "translation": translation, "overlay": overlay })
}
pub(crate) fn apply_preset_inner<R: tauri::Runtime>(app: &AppHandle<R>, state: &AppState, preset_id: &str) -> AppResult<()> {
    let (preset, glossary) = {
        let s = state.settings.read().unwrap();
        let preset = s.general.presets.iter().find(|p| p.id == preset_id).cloned().ok_or_else(|| AppError::NotFound(format!("场景预设不存在：{preset_id}")))?;
        let glossary = if preset.glossary_profile_id.trim().is_empty() { None } else { s.translation.glossary_profiles.iter().find(|p| p.id == preset.glossary_profile_id).map(|p| p.content.clone()) };
        (preset, glossary)
    };
    let (prev, saved) = patch_settings_in_state(state, &preset_patch(&preset, glossary.as_deref()), |_| {})?;
    if prev.overlay != saved.overlay { apply_overlay_settings(app, &saved.overlay); }
    emit_changed(app, &saved); apply_pipeline_if_running(state, &saved);
    if let Err(err) = if preset.show_overlay { show_overlay_generic(app) } else { hide_overlay_generic(app) } { log::warn!("应用场景预设切换悬浮窗显示失败：{err}"); }
    Ok(())
}
#[tauri::command] pub fn apply_scene_preset(app: H, state: St<'_>, id: Str) -> Res<Settings> { apply_preset_inner(&app, &state, &id)?; crate::tray::refresh(&app); Ok(redacted_settings(&state)) }
pub(crate) fn reset_runtime_stats_in_state(state: &AppState) -> RuntimeStatsSnapshot {
    state.runtime_stats.reset();
    if let Err(err) = state.history.save_runtime_counters(&crate::storage::history_store::RuntimeCounters::default()) { log::warn!("持久化运行时计数清零失败：{err}"); }
    let (hits, misses, entries) = state.translation_cache.stats();
    state.runtime_stats.snapshot(hits, misses, entries)
}
#[tauri::command] pub fn reset_runtime_stats(state: St<'_>) -> RuntimeStatsSnapshot { reset_runtime_stats_in_state(&state) }
pub(crate) fn presets_export_body(settings: &Settings) -> AppResult<String> { Ok(serde_json::to_string_pretty(&settings.general.presets)?) }
#[tauri::command] pub async fn export_presets(app: H, state: St<'_>) -> Res<Option<String>> {
    let body = presets_export_body(&state.settings.read().unwrap())?;
    tauri::async_runtime::spawn_blocking(move || save_text_with_dialog(&app, "shio-presets.json", &body, ("JSON", &["json"]))).await.map_err(|err| AppError::Io(format!("导出场景预设任务异常终止：{err}")))?
}
pub(crate) fn normalize_imported_presets(raw: Vec<ScenePreset>, current: &Settings) -> AppResult<Vec<ScenePreset>> {
    if raw.is_empty() { return Err(AppError::Validation("导入文件不包含场景预设".into())); }
    let builtin_ids: Vec<&str> = current.general.presets.iter().filter(|p| p.builtin).map(|p| p.id.as_str()).collect();
    let (mut seen, mut out) = (std::collections::HashSet::new(), Vec::with_capacity(raw.len()));
    for (index, mut preset) in raw.into_iter().enumerate() {
        preset.name = preset.name.trim().to_string();
        if preset.name.is_empty() { return Err(AppError::Validation(format!("第 {} 个场景预设缺少名称", index + 1))); }
        if !is_valid_target_language(&preset.target_language) { return Err(AppError::Validation(format!("场景预设「{}」的目标语言无效：{}", preset.name, preset.target_language))); }
        preset.id = preset.id.trim().to_string();
        if preset.id.is_empty() || seen.contains(&preset.id) || builtin_ids.contains(&preset.id.as_str()) {
            preset.id = format!("imported-{}", index + 1);
            let mut suffix = 1;
            while seen.contains(&preset.id) || builtin_ids.contains(&preset.id.as_str()) { suffix += 1; preset.id = format!("imported-{}-{suffix}", index + 1); }
        }
        seen.insert(preset.id.clone()); preset.builtin = false; out.push(preset);
    }
    let mut probe = current.clone(); probe.general.presets = out.clone(); probe.validate()?;
    Ok(out)
}
pub(crate) fn import_presets_from_path(path: &std::path::Path, current: &Settings) -> AppResult<Vec<ScenePreset>> {
    let text = std::fs::read_to_string(path).map_err(|err| AppError::Io(format!("读取场景预设文件失败：{err}")))?;
    let raw: Vec<ScenePreset> = serde_json::from_str(&text).map_err(|err| AppError::Validation(format!("场景预设文件格式无效：{err}")))?;
    normalize_imported_presets(raw, current)
}
#[tauri::command] pub async fn import_presets(app: H, state: St<'_>) -> Res<Option<Vec<ScenePreset>>> {
    let current = state.settings.read().unwrap().clone();
    tauri::async_runtime::spawn_blocking(move || -> AppResult<Option<Vec<ScenePreset>>> {
        let Some(file_path) = app.dialog().file().add_filter("JSON", &["json"]).blocking_pick_file() else { return Ok(None); };
        let path = file_path.into_path().map_err(|err| AppError::Io(format!("文件路径无效：{err}")))?;
        Ok(Some(import_presets_from_path(&path, &current)?))
    }).await.map_err(|err| AppError::Io(format!("导入场景预设任务异常终止：{err}")))?
}
pub(crate) fn cycle_scene_preset_inner<R: tauri::Runtime>(app: &AppHandle<R>, state: &AppState) -> AppResult<Settings> {
    let (presets, current) = { let s = state.settings.read().unwrap(); (s.general.presets.clone(), s.clone()) };
    if presets.len() <= 1 { return Ok(secrets::redact(&current)); }
    let same = |p: &ScenePreset| p.audio_source == current.audio.source && p.asr_provider == current.asr.provider && p.translation_provider == current.translation.provider && p.target_language == current.translation.target_language && p.overlay_style == current.overlay.style_preset;
    let next = presets.iter().position(same).map_or(0, |i| (i + 1) % presets.len());
    let id = presets[next].id.clone();
    apply_preset_inner(app, state, &id)?;
    Ok(redacted_settings(state))
}
pub(crate) fn cycle_target_language_inner<R: tauri::Runtime>(app: &AppHandle<R>, state: &AppState) -> AppResult<Settings> {
    let (target, secondary) = { let s = state.settings.read().unwrap(); (s.translation.target_language.clone(), s.translation.secondary_target_language.clone()) };
    if target == secondary { return Ok(redacted_settings(state)); }
    let (_, saved) = state.update_settings(|current| {
        let mut next = current.clone();
        std::mem::swap(&mut next.translation.target_language, &mut next.translation.secondary_target_language);
        Ok(next)
    })?;
    let saved = secrets::redact(&saved);
    emit_changed(app, &saved); apply_pipeline_if_running(state, &saved);
    Ok(saved)
}
#[tauri::command] pub fn cycle_target_language(app: H, state: St<'_>) -> Res<Settings> { cycle_target_language_inner(&app, &state) }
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
    if !include { return "（未包含字幕内容；可在「设置 → 关于与数据」中开启）".into(); }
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
    let (hits, misses, entries) = state.translation_cache.stats(); let rt = state.runtime_stats.snapshot(hits, misses, entries);
    let runtime = format!("丢弃分段：{}\n重试次数：{}\n缓存命中：{}\n缓存未命中：{}\n缓存条目：{}\n重连次数：{}\n麦克风静音：{}", rt.dropped_segments, rt.retry_attempts, rt.cache_hits, rt.cache_misses, rt.cache_entries, rt.reconnects, if rt.mic_muted { "是" } else { "否" });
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
        for field in ["asrOpenai", "translationDeepl", "translationMicrosoft", "translationLlm", "translationLibretranslate", "translationBaidu", "translationYoudao", "translationTencent", "translationAzure", "translationVolcengine", "translationCustom"] { assert!(ApiKeyField::parse(field).is_ok(), "应接受密钥字段 {field}"); }
        assert!(matches!(ApiKeyField::parse("unknown"), Err(AppError::Validation(_))));
        for section in ["audio", "asr", "translation", "network", "overlay", "appearance", "shortcuts", "presets", "privacy", "sync"] { assert!(SettingsResetSection::parse(section).is_ok(), "应接受分区 {section}"); }
        assert!(matches!(SettingsResetSection::parse("about"), Err(AppError::Validation(_))));
        let mut settings = Settings::default(); settings.asr.openai.api_key = "sk".into(); settings.translation.deepl.api_key = "  ".into(); settings.translation.baidu.secret_key = "bd".into(); settings.translation.custom.api_key = "cu".into();
        let status = secret_status_from(&settings, false);
        assert_eq!((status.asr_openai, status.translation_deepl, status.translation_microsoft, status.translation_llm, status.translation_libretranslate, status.translation_baidu, status.translation_youdao, status.translation_tencent, status.translation_azure, status.translation_volcengine, status.translation_custom, status.keyring_available), (true, false, false, false, false, true, false, false, false, false, true, false));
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
    fn clear_keys_and_web_overlay_token() {
        let (_dir, store, state) = state_with_secrets(&[(ACCOUNT_ASR_OPENAI, "sk-stored"), (ACCOUNT_TRANSLATION_DEEPL, "dl-stored"), (secrets::ACCOUNT_TRANSLATION_BAIDU, "bd-stored"), (secrets::ACCOUNT_TRANSLATION_CUSTOM, "cu-stored")]);
        let redacted = clear_api_key_in_state(&state, ApiKeyField::AsrOpenai).unwrap();
        assert_eq!((redacted.asr.openai.api_key.as_str(), redacted.translation.deepl.api_key.as_str(), store.get(ACCOUNT_ASR_OPENAI).unwrap().as_deref(), state.settings.read().unwrap().translation.deepl.api_key.as_str()), ("", "", None, "dl-stored"));
        for field in [ApiKeyField::TranslationBaidu, ApiKeyField::TranslationCustom] { clear_api_key_in_state(&state, field).unwrap(); }
        assert!(state.settings.read().unwrap().translation.baidu.secret_key.is_empty() && state.settings.read().unwrap().translation.custom.api_key.is_empty());
        assert_eq!(store.entries().len(), 1);
        let (_dir2, _store2, state) = state_with_secrets(&[]);
        assert!(state.settings.read().unwrap().overlay.web_overlay_token.is_empty());
        let (_, saved) = patch_settings_in_state(&state, &serde_json::json!({"overlay": {"webOverlayEnabled": true}}), |_| {}).unwrap();
        let token = saved.overlay.web_overlay_token.clone();
        assert_eq!((token.len(), token.chars().all(|c| c.is_ascii_hexdigit()), state.settings_store.load().overlay.web_overlay_token == token), (24, true, true));
        let (_, saved) = patch_settings_in_state(&state, &serde_json::json!({"overlay": {"webOverlayPort": 17999}}), |_| {}).unwrap();
        assert_eq!(saved.overlay.web_overlay_token, token, "已有 token 不应被重新生成");
        let (_dir3, _store3, other) = state_with_secrets(&[]);
        let (_, saved) = patch_settings_in_state(&other, &serde_json::json!({"overlay": {"remoteControlEnabled": true}}), |_| {}).unwrap();
        assert_eq!(saved.overlay.web_overlay_token.len(), 24);
    }
    #[test]
    fn reset_sections_preserve_adjacent_settings() {
        let (_dir, store, state) = state_with_secrets(&[(secrets::ACCOUNT_SYNC_PASSPHRASE, "secret-pass")]);
        patch_settings_in_state(&state, &serde_json::json!({"audio": {"silenceMs": 700}, "overlay": {"fontSize": 26}, "general": {"theme": "dark", "mainWindowWidth": 1200, "shortcuts": {"toggleSession": "Ctrl+Alt+S"}, "presets": [], "appRules": [{"processName": "game.exe", "presetId": "gaming"}], "autoSwitchPresets": true, "autoSummary": true, "diagnosticsIncludeContent": true}, "history": {"enabled": false, "retentionDays": 30, "retentionMaxSessions": 100, "keepAudio": true}, "sync": {"enabled": true, "dir": "D:/sync", "autoSyncIntervalMin": 15}}), |_| {}).unwrap();
        state.update_settings(|c| { let mut n = c.clone(); n.history.encrypt = true; Ok(n) }).unwrap();
        let saved = reset_section_in_state(&state, SettingsResetSection::Audio).unwrap(); assert_eq!((saved.audio.silence_ms, saved.overlay.font_size), (450, 26));
        let saved = reset_section_in_state(&state, SettingsResetSection::Overlay).unwrap(); assert_eq!((saved.overlay.font_size, saved.general.theme), (22, ThemeMode::Dark));
        let saved = reset_section_in_state(&state, SettingsResetSection::Appearance).unwrap();
        assert_eq!((saved.general.theme, saved.general.main_window_width, saved.general.close_behavior, saved.general.shortcuts.toggle_session.as_str()), (ThemeMode::System, 980, CloseBehavior::Tray, "Ctrl+Alt+S"));
        assert_eq!(reset_section_in_state(&state, SettingsResetSection::Shortcuts).unwrap().general.shortcuts.toggle_session, "Ctrl+Shift+Space");
        let saved = reset_section_in_state(&state, SettingsResetSection::Presets).unwrap(); assert_eq!((saved.general.presets == default_presets(), saved.general.app_rules.is_empty(), saved.general.auto_switch_presets, saved.general.theme), (true, true, false, ThemeMode::System));
        let saved = reset_section_in_state(&state, SettingsResetSection::Privacy).unwrap();
        assert_eq!((saved.history.enabled, saved.history.retention_days, saved.history.retention_max_sessions, saved.history.keep_audio, saved.history.encrypt, saved.general.auto_summary, saved.general.diagnostics_include_content), (true, 0, 0, false, true, false, false));
        let saved = reset_section_in_state(&state, SettingsResetSection::Sync).unwrap(); assert_eq!((saved.sync == SyncSettings::default(), store.get(secrets::ACCOUNT_SYNC_PASSPHRASE).unwrap()), (true, None));
    }
    #[test]
    fn draft_presets_diagnostics_and_runtime() {
        let (_dir, _store, state) = state_with_secrets(&[(ACCOUNT_TRANSLATION_DEEPL, "dl-stored")]);
        assert_eq!(resolve_draft_settings(&state, None).translation.target_language, "zh-CN");
        let mut draft = Settings::default();
        draft.translation.provider = TranslationProviderKind::DeepL; draft.translation.target_language = "ja".into(); draft.translation.deepl.api_key = "   ".into();
        let resolved = resolve_draft_settings(&state, Some(draft));
        assert_eq!((resolved.translation.target_language.as_str(), resolved.translation.deepl.api_key.as_str(), state.settings.read().unwrap().translation.target_language.as_str()), ("ja", "dl-stored", "zh-CN"));
        let mut explicit = Settings::default(); explicit.translation.deepl.api_key = "dl-draft".into();
        assert_eq!(resolve_draft_settings(&state, Some(explicit)).translation.deepl.api_key, "dl-draft");
        let mut current = Settings::default();
        current.translation.glossary_profiles.push(GlossaryProfile { id: "g1".into(), name: "术语".into(), content: "A=B".into() });
        let mut imported = ScenePreset { id: "video".into(), name: "  导入预设  ".into(), target_language: "ja".into(), builtin: true, ..ScenePreset::default() };
        let second = ScenePreset { id: "video".into(), name: "重复 ID".into(), target_language: "en".into(), ..ScenePreset::default() };
        let out = normalize_imported_presets(vec![imported.clone(), second], &current).unwrap();
        assert_eq!((out[0].name.as_str(), out[0].builtin, out[0].id.as_str(), out[1].id.as_str(), out[0].target_language.as_str()), ("导入预设", false, "imported-1", "imported-2", "ja"));
        imported.target_language = "not-a-language".into();
        assert!(matches!(normalize_imported_presets(vec![imported], &current), Err(AppError::Validation(_))) && matches!(normalize_imported_presets(Vec::new(), &current), Err(AppError::Validation(_))) && matches!(normalize_imported_presets(vec![ScenePreset { name: "  ".into(), ..ScenePreset::default() }], &current), Err(AppError::Validation(_))));
        assert!(diagnostics_content(&state, false).contains("未包含字幕内容") && diagnostics_content(&state, true).contains("暂无字幕内容"));
        let session_id = state.history.create_session("auto", "zh-CN").unwrap();
        let seg = crate::domain::subtitle::NewSegment { ts_ms: 65_000, original: "hello world", translated: Some("你好世界"), translated_secondary: None, detected_lang: Some("en"), target_lang: Some("zh-CN"), speaker: None, duration_ms: 1000, latency_ms: 10, translated_extra: &[], edited: false, translation_skipped: false, asr_ms: 0, translate_ms: 0 };
        state.history.add_segment(session_id, seg).unwrap();
        let on = diagnostics_content(&state, true);
        assert!(on.contains("hello world → 你好世界") && on.contains("[01:05]") && !diagnostics_content(&state, false).contains("hello world"), "{on}");
        state.runtime_stats.add_dropped(3); state.runtime_stats.add_retry(); state.runtime_stats.add_reconnect(); state.runtime_stats.add_fallback(); state.runtime_stats.add_provider_failure();
        state.runtime_stats.set_last_provider("deepl"); state.runtime_stats.set_mic_muted(true);
        let snapshot = reset_runtime_stats_in_state(&state);
        assert_eq!((snapshot.dropped_segments, snapshot.retry_attempts, snapshot.reconnects, snapshot.fallbacks, snapshot.provider_failures, snapshot.last_provider, snapshot.mic_muted, snapshot.cache_entries), (0, 0, 0, 0, 0, None, false, 0));
    }
    #[test]
    fn preset_patch_applies_extended_fields_and_minimal_keeps_current() {
        let (_dir, _store, state) = state_with_secrets(&[]);
        let profile = GlossaryProfile { id: "g1".into(), name: "游戏术语".into(), content: "NPC=非玩家角色".into() };
        let preset = ScenePreset {
            id: "custom-1".into(), name: "游戏".into(), audio_source: AudioSourceKind::Process, asr_provider: AsrProviderKind::Sherpa, translation_provider: TranslationProviderKind::Llm, target_language: "en".into(),
            overlay_style: OverlayStylePreset::Minimal, builtin: false, glossary_profile_id: "g1".into(), fallback_providers: vec![TranslationProviderKind::DeepL, TranslationProviderKind::Google],
            diarization_enabled: true, llm_domain_preset: LlmDomainPreset::Game, show_overlay: false, snap_position: OverlaySnap::BottomCenter, audio_device_id: Some("dev-out".into()),
            audio_mic_device_id: Some("dev-mic".into()), audio_process_names: vec!["game.exe".into()], noise_suppression: Some(false), auto_gain: Some(true), echo_cancel: Some(true),
            silence_ms: Some(300), max_segment_ms: Some(9_000), source_language: Some("ja".into()), asr_model_path: Some("models/ggml-base.bin".into()), asr_use_gpu: Some(true),
            sherpa_model_dir: Some("models/sherpa".into()), overlay_font_size: Some(28), overlay_opacity: Some(0.5), overlay_show_original: Some(false), overlay_show_translation: Some(true),
            overlay_font_family: Some("Microsoft YaHei".into()),
        };
        let (_, saved) = patch_settings_in_state(&state, &preset_patch(&preset, Some(&profile.content)), |_| {}).unwrap();
        assert_eq!((saved.audio.source, saved.audio.device_id.as_deref(), saved.audio.mic_device_id.as_deref(), saved.audio.process_names.clone(), saved.audio.noise_suppression, saved.audio.auto_gain, saved.audio.echo_cancel, saved.audio.silence_ms, saved.audio.max_segment_ms), (AudioSourceKind::Process, Some("dev-out"), Some("dev-mic"), vec!["game.exe".to_string()], false, true, true, 300, 9_000));
        assert_eq!((saved.asr.provider, saved.asr.diarization.enabled, saved.asr.local.model_path.as_str(), saved.asr.local.use_gpu, saved.asr.sherpa.model_dir.as_str()), (AsrProviderKind::Sherpa, true, "models/ggml-base.bin", true, "models/sherpa"));
        assert_eq!((saved.translation.provider, saved.translation.source_language.as_str(), saved.translation.target_language.as_str(), saved.translation.glossary.as_str(), saved.translation.fallback_providers.clone(), saved.translation.llm.domain_preset), (TranslationProviderKind::Llm, "ja", "en", "NPC=非玩家角色", vec![TranslationProviderKind::DeepL, TranslationProviderKind::Google], LlmDomainPreset::Game));
        assert_eq!((saved.overlay.style_preset, saved.overlay.snap_position, saved.overlay.font_size, saved.overlay.opacity, saved.overlay.show_original, saved.overlay.show_translation, saved.overlay.font_family.as_str()), (OverlayStylePreset::Minimal, OverlaySnap::BottomCenter, 28, 0.5, false, true, "Microsoft YaHei"));
        let mut plain = preset.clone(); plain.glossary_profile_id.clear();
        assert_eq!(patch_settings_in_state(&state, &preset_patch(&plain, None), |_| {}).unwrap().1.translation.glossary, "NPC=非玩家角色");
        let minimal_patch = preset_patch(&ScenePreset { audio_source: AudioSourceKind::Loopback, ..ScenePreset::default() }, None);
        for (section, key) in [("audio", "deviceId"), ("audio", "processNames"), ("asr", "local"), ("asr", "sherpa"), ("translation", "sourceLanguage"), ("overlay", "fontSize")] { assert!(minimal_patch[section].get(key).is_none(), "{section}.{key}"); }
        let (_, saved) = patch_settings_in_state(&state, &minimal_patch, |_| {}).unwrap();
        assert_eq!((saved.audio.source, saved.audio.device_id.as_deref(), saved.audio.process_names.clone(), saved.audio.silence_ms, saved.asr.local.model_path.as_str(), saved.translation.source_language.as_str(), saved.translation.glossary.as_str(), saved.overlay.font_size, saved.overlay.font_family.as_str()), (AudioSourceKind::Loopback, Some("dev-out"), vec!["game.exe".to_string()], 300, "models/ggml-base.bin", "ja", "NPC=非玩家角色", 28, "Microsoft YaHei"));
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
    async fn patch_reset_and_cycle_cores_with_mock_windows() {
        let (dir, store, app) = mock_app_with_state(&[(ACCOUNT_ASR_OPENAI, "sk-test"), (secrets::ACCOUNT_TRANSLATION_DEEPL, "dl-test")]);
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
        // 循环目标语言
        let swapped = cycle_target_language_inner(app.handle(), &st).unwrap();
        assert_eq!((swapped.translation.target_language.as_str(), swapped.translation.secondary_target_language.as_str()), ("en", "zh-CN"));
        let mut same = swapped.clone(); same.translation.secondary_target_language = same.translation.target_language.clone();
        st.update_settings(|_| Ok(same)).unwrap();
        let unchanged = cycle_target_language_inner(app.handle(), &st).unwrap();
        assert_eq!(unchanged.translation.target_language, unchanged.translation.secondary_target_language);
        // 应用预设与循环预设
        assert!(matches!(apply_preset_inner(app.handle(), &st, "missing").unwrap_err(), AppError::NotFound(_)));
        let mut settings = st.settings.read().unwrap().clone();
        let mut profile_preset = settings.general.presets[0].clone();
        profile_preset.id = "with-glossary".into(); profile_preset.name = "术语预设".into(); profile_preset.glossary_profile_id = "g1".into(); profile_preset.show_overlay = true;
        let mut hidden_preset = settings.general.presets[1].clone();
        hidden_preset.id = "hidden-overlay".into(); hidden_preset.name = "隐藏".into(); hidden_preset.show_overlay = false;
        settings.general.presets = vec![profile_preset, hidden_preset];
        settings.translation.glossary_profiles = vec![GlossaryProfile { id: "g1".into(), name: "术语".into(), content: "hello => 你好".into() }];
        st.update_settings(|_| Ok(settings)).unwrap();
        apply_preset_inner(app.handle(), &st, "with-glossary").unwrap();
        assert_eq!(st.settings.read().unwrap().translation.glossary, "hello => 你好");
        apply_preset_inner(app.handle(), &st, "hidden-overlay").unwrap();
        let cycled = cycle_scene_preset_inner(app.handle(), &st).unwrap();
        assert_eq!(cycled.general.presets.len(), 2);
        // 只有一个预设时不变
        let mut one = st.settings.read().unwrap().clone(); one.general.presets.truncate(1);
        st.update_settings(|_| Ok(one)).unwrap();
        let before = st.settings.read().unwrap().clone();
        let same = cycle_scene_preset_inner(app.handle(), &st).unwrap();
        assert_eq!(same.overlay.style_preset, before.overlay.style_preset);
        // 预设导出与导入
        let body = presets_export_body(&st.settings.read().unwrap()).unwrap();
        let parsed: Vec<ScenePreset> = serde_json::from_str(&body).unwrap();
        assert_eq!(parsed.len(), 1);
        let preset_json = serde_json::to_string(&vec![
            ScenePreset { id: " ".into(), name: " 导入一 ".into(), target_language: "en".into(), ..ScenePreset::default() },
            ScenePreset { id: "imported-1".into(), name: "导入二".into(), target_language: "ja".into(), builtin: true, ..ScenePreset::default() },
            ScenePreset { id: "imported-1".into(), name: "导入三".into(), target_language: "ko".into(), ..ScenePreset::default() },
        ]).unwrap();
        let path = dir.path().join("presets.json"); std::fs::write(&path, &preset_json).unwrap();
        let imported = import_presets_from_path(&path, &st.settings.read().unwrap()).unwrap();
        assert_eq!(imported.iter().map(|p| (p.id.as_str(), p.name.as_str(), p.builtin)).collect::<Vec<_>>(), vec![("imported-1", "导入一", false), ("imported-2", "导入二", false), ("imported-3", "导入三", false)]);
        let bad = dir.path().join("bad.json"); std::fs::write(&bad, "{bad").unwrap();
        assert!(matches!(import_presets_from_path(&bad, &st.settings.read().unwrap()).unwrap_err(), AppError::Validation(_)));
        assert!(matches!(import_presets_from_path(&dir.path().join("missing.json"), &st.settings.read().unwrap()).unwrap_err(), AppError::Io(_)));
        let invalid_name = dir.path().join("invalid-name.json"); std::fs::write(&invalid_name, r#"[{"id":"x","name":" ","targetLanguage":"en"}]"#).unwrap();
        assert!(matches!(import_presets_from_path(&invalid_name, &st.settings.read().unwrap()).unwrap_err(), AppError::Validation(_)));
        let invalid_lang = dir.path().join("invalid-lang.json"); std::fs::write(&invalid_lang, r#"[{"id":"x","name":"A","targetLanguage":"xx-YY"}]"#).unwrap();
        assert!(matches!(import_presets_from_path(&invalid_lang, &st.settings.read().unwrap()).unwrap_err(), AppError::Validation(_)));
        let empty_file = dir.path().join("empty.json"); std::fs::write(&empty_file, "[]").unwrap();
        assert!(matches!(import_presets_from_path(&empty_file, &st.settings.read().unwrap()).unwrap_err(), AppError::Validation(_)));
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
        st.history.add_segment(session, crate::domain::subtitle::NewSegment { ts_ms: 65_000, original: "hello", translated: Some("你好"), translated_secondary: None, detected_lang: Some("en"), target_lang: Some("zh-CN"), speaker: None, duration_ms: 500, latency_ms: 10, translated_extra: &[], edited: false, translation_skipped: false, asr_ms: 0, translate_ms: 0 }).unwrap();
        st.history.add_segment(session, crate::domain::subtitle::NewSegment { ts_ms: 3_000, original: "raw", translated: None, translated_secondary: None, detected_lang: None, target_lang: None, speaker: None, duration_ms: 500, latency_ms: 10, translated_extra: &[], edited: false, translation_skipped: true, asr_ms: 0, translate_ms: 0 }).unwrap();
        let report = build_diagnostics_report(&st, "0.1.0", "win/x64", "120", "C:\\data", &log, &panic, |_, _| Ok(vec![])).unwrap();
        assert!(report.contains("[01:05] hello → 你好") && report.contains("[00:03] raw"));
    }
}

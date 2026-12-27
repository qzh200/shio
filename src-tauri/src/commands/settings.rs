use crate::audio::{self, AudioDeviceInfo};
use crate::commands::overlay::*;
use crate::commands::save_text_with_dialog;
use crate::domain::error::{AppError, AppResult};
use crate::domain::language::is_valid_target_language;
use crate::domain::settings::*;
use crate::domain::stats::RuntimeStatsSnapshot;
use crate::frontend_events::EVENT_SETTINGS_CHANGED;
use crate::paths;
use crate::shortcuts::{self, ShortcutRegistration};
use crate::state::AppState;
use crate::storage::history_store::HistoryStore;
use crate::storage::secrets;
use chrono::Local;
use serde::{Deserialize, Serialize};
use ts_rs::TS;
use serde_json::Value;
use tauri::{AppHandle, Emitter, State};
use tauri_plugin_autostart::ManagerExt;
use tauri_plugin_dialog::DialogExt;
type H = AppHandle;
type St<'a> = State<'a, AppState>;
type Res<T> = AppResult<T>;
type Str = String;
const DIAGNOSTICS_LOG_LINES: usize = 150;
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct SecretStatus {
    pub asr_openai: bool,
    pub translation_deepl: bool,
    pub translation_microsoft: bool,
    pub translation_llm: bool,
    pub translation_libretranslate: bool,
    pub translation_baidu: bool,
    pub translation_youdao: bool,
    pub translation_tencent: bool,
    pub translation_azure: bool,
    pub translation_volcengine: bool,
    pub translation_custom: bool,
    pub keyring_available: bool,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq, TS)]
#[ts(rename_all = "camelCase")]
pub enum ApiKeyField {
    AsrOpenai,
    TranslationDeepl,
    TranslationMicrosoft,
    TranslationLlm,
    TranslationLibretranslate,
    TranslationBaidu,
    TranslationYoudao,
    TranslationTencent,
    TranslationAzure,
    TranslationVolcengine,
    TranslationCustom,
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
            "translationBaidu" => Ok(Self::TranslationBaidu),
            "translationYoudao" => Ok(Self::TranslationYoudao),
            "translationTencent" => Ok(Self::TranslationTencent),
            "translationAzure" => Ok(Self::TranslationAzure),
            "translationVolcengine" => Ok(Self::TranslationVolcengine),
            "translationCustom" => Ok(Self::TranslationCustom),
            _ => Err(bad()),
        }
    }
}
#[derive(Clone, Copy, Debug, PartialEq, Eq, TS)]
#[ts(rename_all = "lowercase")]
pub enum SettingsResetSection {
    Audio,
    Asr,
    Translation,
    Network,
    Overlay,
    Appearance,
    Shortcuts,
    Presets,
    Privacy,
    Sync,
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
            "presets" => Ok(Self::Presets),
            "privacy" => Ok(Self::Privacy),
            "sync" => Ok(Self::Sync),
            _ => Err(bad()),
        }
    }
}
pub(crate) fn secret_status_from(settings: &Settings, keyring_available: bool) -> SecretStatus {
    let has = |key: &str| !key.trim().is_empty();
    let t = &settings.translation;
    SecretStatus {
        asr_openai: has(&settings.asr.openai.api_key),
        translation_deepl: has(&t.deepl.api_key),
        translation_microsoft: has(&t.microsoft.api_key),
        translation_llm: has(&t.llm.api_key),
        translation_libretranslate: has(&t.libretranslate.api_key),
        translation_baidu: has(&t.baidu.secret_key),
        translation_youdao: has(&t.youdao.app_secret),
        translation_tencent: has(&t.tencent.secret_key),
        translation_azure: has(&t.azure.api_key),
        translation_volcengine: has(&t.volcengine.secret_key),
        translation_custom: has(&t.custom.api_key),
        keyring_available,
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
fn generate_overlay_token() -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut bytes = [0u8; 12];
    rand::RngCore::fill_bytes(&mut rand::thread_rng(), &mut bytes);
    let mut out = String::with_capacity(24);
    for byte in bytes {
        out.push(HEX[usize::from(byte >> 4)] as char);
        out.push(HEX[usize::from(byte & 0x0f)] as char);
    }
    out
}
fn ensure_web_overlay_token(next: &mut Settings) {
    let overlay = &mut next.overlay;
    if (overlay.web_overlay_enabled || overlay.remote_control_enabled) && overlay.web_overlay_token.trim().is_empty() {
        overlay.web_overlay_token = generate_overlay_token();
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
            if next.history.encrypt && !state.secrets.available() {
                return Err(AppError::coded("keyring.unavailable", "系统凭据库不可用，无法开启历史数据库加密"));
            }
            return Err(AppError::Validation("数据库加密请使用加密开关切换".into()));
        }
        ensure_web_overlay_token(&mut next);
        next.validate()?;
        Ok(next)
    })?;
    Ok((previous, secrets::redact(&saved)))
}
pub(crate) fn reset_section_in_state(state: &AppState, section: SettingsResetSection) -> AppResult<Settings> {
    if section == SettingsResetSection::Sync {
        secrets::set_sync_passphrase(state.secrets.as_ref(), None)?;
    }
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
            SettingsResetSection::Presets => {
                let d = GeneralSettings::default();
                next.general.presets = d.presets;
                next.general.app_rules = d.app_rules;
                next.general.auto_switch_presets = d.auto_switch_presets;
            }
            SettingsResetSection::Privacy => {
                let h = HistorySettings::default();
                next.history.enabled = h.enabled;
                next.history.retention_days = h.retention_days;
                next.history.retention_max_sessions = h.retention_max_sessions;
                next.history.keep_audio = h.keep_audio;
                // history.encrypt 必须与数据库实际加密状态一致；切换加密需走 set_history_encryption 的 SQLCipher 迁移。
                let d = GeneralSettings::default();
                next.general.auto_summary = d.auto_summary;
                next.general.diagnostics_include_content = d.diagnostics_include_content;
            }
            SettingsResetSection::Sync => next.sync = SyncSettings::default(),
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
        ApiKeyField::TranslationBaidu => secrets::ACCOUNT_TRANSLATION_BAIDU,
        ApiKeyField::TranslationYoudao => secrets::ACCOUNT_TRANSLATION_YOUDAO,
        ApiKeyField::TranslationTencent => secrets::ACCOUNT_TRANSLATION_TENCENT,
        ApiKeyField::TranslationAzure => secrets::ACCOUNT_TRANSLATION_AZURE,
        ApiKeyField::TranslationVolcengine => secrets::ACCOUNT_TRANSLATION_VOLCENGINE,
        ApiKeyField::TranslationCustom => secrets::ACCOUNT_TRANSLATION_CUSTOM,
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
    crate::automation::sync(&app);
    crate::web_overlay::sync_server(&app, &state, &saved)?;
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
    crate::automation::sync(&app);
    crate::web_overlay::sync_server(&app, &state, &saved)?;
    Ok(saved)
}
#[tauri::command]
pub fn reset_settings_section(app: H, state: St<'_>, section: Str) -> Res<Settings> {
    let section = SettingsResetSection::parse(&section)?;
    let saved = reset_section_in_state(&state, section)?;
    match section {
        SettingsResetSection::Overlay => {
            apply_overlay_settings(&app, &saved.overlay);
            crate::web_overlay::sync_server(&app, &state, &saved)?;
        }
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
    crate::automation::sync(&app);
    Ok(saved)
}
#[tauri::command]
pub fn secret_status(state: St<'_>) -> SecretStatus {
    secret_status_from(&state.settings.read().unwrap(), state.secrets.available())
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
pub(crate) fn preset_patch(preset: &ScenePreset, glossary: Option<&str>) -> Value {
    let mut audio = serde_json::Map::new();
    audio.insert("source".into(), serde_json::json!(preset.audio_source));
    if let Some(value) = &preset.audio_device_id {
        audio.insert("deviceId".into(), Value::String(value.clone()));
    }
    if let Some(value) = &preset.audio_mic_device_id {
        audio.insert("micDeviceId".into(), Value::String(value.clone()));
    }
    if !preset.audio_process_names.is_empty() {
        audio.insert("processNames".into(), serde_json::json!(preset.audio_process_names));
    }
    if let Some(value) = preset.noise_suppression {
        audio.insert("noiseSuppression".into(), Value::Bool(value));
    }
    if let Some(value) = preset.auto_gain {
        audio.insert("autoGain".into(), Value::Bool(value));
    }
    if let Some(value) = preset.echo_cancel {
        audio.insert("echoCancel".into(), Value::Bool(value));
    }
    if let Some(value) = preset.silence_ms {
        audio.insert("silenceMs".into(), serde_json::json!(value));
    }
    if let Some(value) = preset.max_segment_ms {
        audio.insert("maxSegmentMs".into(), serde_json::json!(value));
    }

    let mut asr = serde_json::Map::new();
    asr.insert("provider".into(), serde_json::json!(preset.asr_provider));
    asr.insert("diarization".into(), serde_json::json!({ "enabled": preset.diarization_enabled }));
    let mut local = serde_json::Map::new();
    if let Some(value) = &preset.asr_model_path {
        local.insert("modelPath".into(), Value::String(value.clone()));
    }
    if let Some(value) = preset.asr_use_gpu {
        local.insert("useGpu".into(), Value::Bool(value));
    }
    if !local.is_empty() {
        asr.insert("local".into(), Value::Object(local));
    }
    if let Some(value) = &preset.sherpa_model_dir {
        asr.insert("sherpa".into(), serde_json::json!({ "modelDir": value }));
    }

    let mut translation = serde_json::Map::new();
    translation.insert("provider".into(), serde_json::json!(preset.translation_provider));
    translation.insert("targetLanguage".into(), Value::String(preset.target_language.clone()));
    translation.insert("fallbackProviders".into(), serde_json::json!(preset.fallback_providers));
    translation.insert("llm".into(), serde_json::json!({ "domainPreset": preset.llm_domain_preset }));
    if let Some(value) = &preset.source_language {
        translation.insert("sourceLanguage".into(), Value::String(value.clone()));
    }
    if let Some(content) = glossary {
        translation.insert("glossary".into(), Value::String(content.to_string()));
    }

    let mut overlay = serde_json::Map::new();
    overlay.insert("stylePreset".into(), serde_json::json!(preset.overlay_style));
    overlay.insert("snapPosition".into(), serde_json::json!(preset.snap_position));
    if let Some(value) = preset.overlay_font_size {
        overlay.insert("fontSize".into(), serde_json::json!(value));
    }
    if let Some(value) = preset.overlay_opacity {
        overlay.insert("opacity".into(), serde_json::json!(value));
    }
    if let Some(value) = preset.overlay_show_original {
        overlay.insert("showOriginal".into(), Value::Bool(value));
    }
    if let Some(value) = preset.overlay_show_translation {
        overlay.insert("showTranslation".into(), Value::Bool(value));
    }
    if let Some(value) = &preset.overlay_font_family {
        overlay.insert("fontFamily".into(), Value::String(value.clone()));
    }

    serde_json::json!({
        "audio": audio,
        "asr": asr,
        "translation": translation,
        "overlay": overlay,
    })
}
pub(crate) fn apply_preset_inner(app: &AppHandle, state: &AppState, preset_id: &str) -> AppResult<()> {
    let (preset, glossary) = {
        let s = state.settings.read().unwrap();
        let preset = s
            .general
            .presets
            .iter()
            .find(|p| p.id == preset_id)
            .cloned()
            .ok_or_else(|| AppError::NotFound(format!("场景预设不存在：{preset_id}")))?;
        let glossary = if preset.glossary_profile_id.trim().is_empty() {
            None
        } else {
            s.translation.glossary_profiles.iter().find(|p| p.id == preset.glossary_profile_id).map(|p| p.content.clone())
        };
        (preset, glossary)
    };
    let patch = preset_patch(&preset, glossary.as_deref());
    let (prev, saved) = patch_settings_in_state(state, &patch, |_| {})?;
    if prev.overlay != saved.overlay {
        apply_overlay_settings(app, &saved.overlay);
    }
    if prev.general.shortcuts != saved.general.shortcuts {
        shortcuts::apply_shortcuts(app, state);
    }
    emit_changed(app, &saved);
    crate::tray::refresh(app);
    apply_pipeline_if_running(state, &saved);
    let visibility = if preset.show_overlay { show_overlay(app.clone()) } else { hide_overlay(app.clone()) };
    if let Err(err) = visibility {
        log::warn!("应用场景预设切换悬浮窗显示失败：{err}");
    }
    Ok(())
}
#[tauri::command]
pub fn apply_scene_preset(app: H, state: St<'_>, id: Str) -> Res<Settings> {
    apply_preset_inner(&app, &state, &id)?;
    Ok(redacted_settings(&state))
}
pub(crate) fn reset_runtime_stats_in_state(state: &AppState) -> RuntimeStatsSnapshot {
    state.runtime_stats.reset();
    if let Err(err) = state.history.save_runtime_counters(&crate::storage::history_store::RuntimeCounters::default()) {
        log::warn!("持久化运行时计数清零失败：{err}");
    }
    let (hits, misses, entries) = state.translation_cache.stats();
    state.runtime_stats.snapshot(hits, misses, entries)
}
#[tauri::command]
pub fn reset_runtime_stats(state: St<'_>) -> RuntimeStatsSnapshot {
    reset_runtime_stats_in_state(&state)
}
#[tauri::command]
pub async fn export_presets(app: H, state: St<'_>) -> Res<Option<String>> {
    let presets = state.settings.read().unwrap().general.presets.clone();
    let body = serde_json::to_string_pretty(&presets)?;
    tauri::async_runtime::spawn_blocking(move || save_text_with_dialog(&app, "shio-presets.json", &body, ("JSON", &["json"])))
        .await
        .map_err(|err| AppError::Io(format!("导出场景预设任务异常终止：{err}")))?
}
pub(crate) fn normalize_imported_presets(raw: Vec<ScenePreset>, current: &Settings) -> AppResult<Vec<ScenePreset>> {
    if raw.is_empty() {
        return Err(AppError::Validation("导入文件不包含场景预设".into()));
    }
    let builtin_ids: Vec<&str> = current.general.presets.iter().filter(|p| p.builtin).map(|p| p.id.as_str()).collect();
    let mut seen = std::collections::HashSet::new();
    let mut out = Vec::with_capacity(raw.len());
    for (index, mut preset) in raw.into_iter().enumerate() {
        preset.name = preset.name.trim().to_string();
        if preset.name.is_empty() {
            return Err(AppError::Validation(format!("第 {} 个场景预设缺少名称", index + 1)));
        }
        if !is_valid_target_language(&preset.target_language) {
            return Err(AppError::Validation(format!("场景预设「{}」的目标语言无效：{}", preset.name, preset.target_language)));
        }
        preset.id = preset.id.trim().to_string();
        if preset.id.is_empty() || seen.contains(&preset.id) || builtin_ids.contains(&preset.id.as_str()) {
            preset.id = format!("imported-{}", index + 1);
            let mut suffix = 1;
            while seen.contains(&preset.id) || builtin_ids.contains(&preset.id.as_str()) {
                suffix += 1;
                preset.id = format!("imported-{}-{suffix}", index + 1);
            }
        }
        seen.insert(preset.id.clone());
        preset.builtin = false;
        out.push(preset);
    }
    let mut probe = current.clone();
    probe.general.presets = out.clone();
    probe.validate()?;
    Ok(out)
}
#[tauri::command]
pub async fn import_presets(app: H, state: St<'_>) -> Res<Option<Vec<ScenePreset>>> {
    let current = state.settings.read().unwrap().clone();
    tauri::async_runtime::spawn_blocking(move || -> AppResult<Option<Vec<ScenePreset>>> {
        let picked = app.dialog().file().add_filter("JSON", &["json"]).blocking_pick_file();
        let Some(file_path) = picked else {
            return Ok(None);
        };
        let path = file_path.into_path().map_err(|err| AppError::Io(format!("文件路径无效：{err}")))?;
        let text = std::fs::read_to_string(&path).map_err(|err| AppError::Io(format!("读取场景预设文件失败：{err}")))?;
        let raw: Vec<ScenePreset> = serde_json::from_str(&text).map_err(|err| AppError::Validation(format!("场景预设文件格式无效：{err}")))?;
        Ok(Some(normalize_imported_presets(raw, &current)?))
    })
    .await
    .map_err(|err| AppError::Io(format!("导入场景预设任务异常终止：{err}")))?
}
pub(crate) fn cycle_scene_preset(app: H, state: St<'_>) -> Res<Settings> {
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
const DIAGNOSTICS_CONTENT_LIMIT: u32 = 50;
fn diagnostics_content(state: &AppState, include: bool) -> String {
    if !include {
        return "（未包含字幕内容；可在「设置 → 关于与数据」中开启）".into();
    }
    let sessions = match state.history.list_sessions() {
        Ok(list) => list,
        Err(err) => return format!("（读取会话失败：{err}）"),
    };
    let Some(latest) = sessions.first() else {
        return "（暂无字幕内容）".into();
    };
    let segments = match state.history.session_segments_page(latest.id, DIAGNOSTICS_CONTENT_LIMIT, 0) {
        Ok(list) => list,
        Err(err) => return format!("（读取字幕内容失败：{err}）"),
    };
    if segments.is_empty() {
        return "（暂无字幕内容）".into();
    }
    let mut out = format!("会话 #{}（最多 {DIAGNOSTICS_CONTENT_LIMIT} 段）：\n", latest.id);
    for seg in segments {
        let secs = seg.ts_ms / 1000;
        let translated = seg.translated.as_deref().unwrap_or("");
        if translated.is_empty() {
            out.push_str(&format!("[{:02}:{:02}] {}\n", secs / 60, secs % 60, seg.original));
        } else {
            out.push_str(&format!("[{:02}:{:02}] {} → {}\n", secs / 60, secs % 60, seg.original, translated));
        }
    }
    out
}
#[allow(clippy::too_many_arguments)]
pub(crate) fn format_diagnostics(app_version: &str, os_arch: &str, webview_version: &str, data_dir: &str, settings_summary: &str, audio_devices: &str, db_summary: &str, content_summary: &str, runtime_summary: &str, panic_tail: &str, log_tail: &str) -> String {
    format!(
        "Shio 诊断信息\n==============\n版本：{app_version}\n系统：{os_arch}\n\
         WebView2：{webview_version}\n数据目录：{data_dir}\n生成时间：{generated}\n\n\
         [设置（API Key 已脱敏）]\n{settings_summary}\n\n[音频设备]\n{audio_devices}\
         \n[数据库]\n{db_summary}\n\n[字幕内容]\n{content_summary}\n\n[运行时]\n{runtime_summary}\n\n\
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
    let include_content = redacted.general.diagnostics_include_content;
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
    let content_summary = diagnostics_content(&state, include_content);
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
    let content = format_diagnostics(env!("CARGO_PKG_VERSION"), &os, &web, &dir, &summary, &audio, &db, &content_summary, &runtime, &panic, &log);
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
            "（未包含字幕内容）",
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
        assert!(report.contains("[字幕内容]\n（未包含字幕内容）"));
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
        for field in [
            "asrOpenai",
            "translationDeepl",
            "translationMicrosoft",
            "translationLlm",
            "translationLibretranslate",
            "translationBaidu",
            "translationYoudao",
            "translationTencent",
            "translationAzure",
            "translationVolcengine",
            "translationCustom",
        ] {
            assert!(ApiKeyField::parse(field).is_ok(), "应接受密钥字段 {field}");
        }
        assert!(matches!(ApiKeyField::parse("unknown"), Err(AppError::Validation(_))));
        for section in ["audio", "asr", "translation", "network", "overlay", "appearance", "shortcuts", "presets", "privacy", "sync"] {
            assert!(SettingsResetSection::parse(section).is_ok(), "应接受分区 {section}");
        }
        assert!(matches!(SettingsResetSection::parse("about"), Err(AppError::Validation(_))));

        let mut settings = Settings::default();
        settings.asr.openai.api_key = "sk".into();
        settings.translation.deepl.api_key = "  ".into();
        settings.translation.baidu.secret_key = "bd".into();
        settings.translation.custom.api_key = "cu".into();
        let status = secret_status_from(&settings, false);
        assert!(status.asr_openai);
        assert!(!status.translation_deepl);
        assert!(!status.translation_microsoft);
        assert!(!status.translation_llm);
        assert!(!status.translation_libretranslate);
        assert!(status.translation_baidu);
        assert!(!status.translation_youdao);
        assert!(!status.translation_tencent);
        assert!(!status.translation_azure);
        assert!(!status.translation_volcengine);
        assert!(status.translation_custom);
        assert!(!status.keyring_available);
        assert!(secret_status_from(&settings, true).keyring_available);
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
    fn clear_new_provider_keys_removes_from_keyring_and_memory() {
        let (_dir, store, state) = state_with_secrets(&[
            (secrets::ACCOUNT_TRANSLATION_BAIDU, "bd-stored"),
            (secrets::ACCOUNT_TRANSLATION_YOUDAO, "yd-stored"),
            (secrets::ACCOUNT_TRANSLATION_TENCENT, "tc-stored"),
            (secrets::ACCOUNT_TRANSLATION_AZURE, "az-stored"),
            (secrets::ACCOUNT_TRANSLATION_VOLCENGINE, "ve-stored"),
            (secrets::ACCOUNT_TRANSLATION_CUSTOM, "cu-stored"),
        ]);
        let fields = [
            (ApiKeyField::TranslationBaidu, secrets::ACCOUNT_TRANSLATION_BAIDU, "bd-stored"),
            (ApiKeyField::TranslationYoudao, secrets::ACCOUNT_TRANSLATION_YOUDAO, "yd-stored"),
            (ApiKeyField::TranslationTencent, secrets::ACCOUNT_TRANSLATION_TENCENT, "tc-stored"),
            (ApiKeyField::TranslationAzure, secrets::ACCOUNT_TRANSLATION_AZURE, "az-stored"),
            (ApiKeyField::TranslationVolcengine, secrets::ACCOUNT_TRANSLATION_VOLCENGINE, "ve-stored"),
            (ApiKeyField::TranslationCustom, secrets::ACCOUNT_TRANSLATION_CUSTOM, "cu-stored"),
        ];
        for (field, account, _) in fields {
            let redacted = clear_api_key_in_state(&state, field).unwrap();
            assert_eq!(store.get(account).unwrap(), None, "应清除 {account}");
            assert_eq!(redacted.translation.baidu.secret_key, "");
            assert_eq!(redacted.translation.custom.api_key, "");
        }
        assert!(state.settings.read().unwrap().translation.baidu.secret_key.is_empty());
        assert!(state.settings.read().unwrap().translation.volcengine.secret_key.is_empty());
        assert_eq!(store.entries().len(), 0);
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
    fn reset_presets_restores_presets_rules_and_auto_switch() {
        let (_dir, _store, state) = state_with_secrets(&[]);
        let patch = serde_json::json!({
            "general": {
                "presets": [],
                "appRules": [{"processName": "game.exe", "presetId": "gaming"}],
                "autoSwitchPresets": true,
                "theme": "dark"
            }
        });
        patch_settings_in_state(&state, &patch, |_| {}).unwrap();
        let saved = reset_section_in_state(&state, SettingsResetSection::Presets).unwrap();
        assert_eq!(saved.general.presets, default_presets());
        assert!(saved.general.app_rules.is_empty());
        assert!(!saved.general.auto_switch_presets);
        assert_eq!(saved.general.theme, ThemeMode::Dark, "预设重置不应重置外观");
    }

    #[test]
    fn reset_privacy_restores_fields_but_keeps_encryption() {
        let (_dir, _store, state) = state_with_secrets(&[]);
        let patch = serde_json::json!({
            "history": {"enabled": false, "retentionDays": 30, "retentionMaxSessions": 100, "keepAudio": true},
            "general": {"autoSummary": true, "diagnosticsIncludeContent": true}
        });
        patch_settings_in_state(&state, &patch, |_| {}).unwrap();
        state
            .update_settings(|current| {
                let mut next = current.clone();
                next.history.encrypt = true;
                Ok(next)
            })
            .unwrap();
        let saved = reset_section_in_state(&state, SettingsResetSection::Privacy).unwrap();
        assert!(saved.history.enabled);
        assert_eq!(saved.history.retention_days, 0);
        assert_eq!(saved.history.retention_max_sessions, 0);
        assert!(!saved.history.keep_audio);
        assert!(saved.history.encrypt, "隐私重置必须保留数据库加密状态");
        assert!(!saved.general.auto_summary);
        assert!(!saved.general.diagnostics_include_content);
    }

    #[test]
    fn reset_sync_restores_sync_settings_and_clears_passphrase() {
        let (_dir, store, state) = state_with_secrets(&[(secrets::ACCOUNT_SYNC_PASSPHRASE, "secret-pass")]);
        let patch = serde_json::json!({"sync": {"enabled": true, "dir": "D:/sync", "autoSyncIntervalMin": 15}});
        patch_settings_in_state(&state, &patch, |_| {}).unwrap();
        let saved = reset_section_in_state(&state, SettingsResetSection::Sync).unwrap();
        assert_eq!(saved.sync, SyncSettings::default());
        assert_eq!(store.get(secrets::ACCOUNT_SYNC_PASSPHRASE).unwrap(), None);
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

    #[test]
    fn enabling_web_overlay_generates_persistent_token_once() {
        let (_dir, _store, state) = state_with_secrets(&[]);
        assert!(state.settings.read().unwrap().overlay.web_overlay_token.is_empty());
        let patch = serde_json::json!({"overlay": {"webOverlayEnabled": true}});
        let (_, saved) = patch_settings_in_state(&state, &patch, |_| {}).unwrap();
        let token = saved.overlay.web_overlay_token.clone();
        assert_eq!(token.len(), 24, "token 应为 24 位十六进制：{token}");
        assert!(token.chars().all(|c| c.is_ascii_hexdigit()));
        assert_eq!(state.settings.read().unwrap().overlay.web_overlay_token, token);
        assert_eq!(state.settings_store.load().overlay.web_overlay_token, token);

        let (_, saved) = patch_settings_in_state(&state, &serde_json::json!({"overlay": {"webOverlayPort": 17999}}), |_| {}).unwrap();
        assert_eq!(saved.overlay.web_overlay_token, token, "已有 token 不应被重新生成");

        // 仅开启远程控制同样需要 token。
        let (_dir2, _store2, other) = state_with_secrets(&[]);
        let (_, saved) = patch_settings_in_state(&other, &serde_json::json!({"overlay": {"remoteControlEnabled": true}}), |_| {}).unwrap();
        assert_eq!(saved.overlay.web_overlay_token.len(), 24);
    }

    #[test]
    fn enabling_history_encrypt_requires_available_keyring() {
        struct UnavailableStore(MemorySecretStore);
        impl SecretStore for UnavailableStore {
            fn get(&self, account: &str) -> AppResult<Option<String>> {
                self.0.get(account)
            }
            fn set(&self, account: &str, value: &str) -> AppResult<()> {
                self.0.set(account, value)
            }
            fn delete(&self, account: &str) -> AppResult<()> {
                self.0.delete(account)
            }
            fn available(&self) -> bool {
                false
            }
        }
        let dir = tempfile::tempdir().unwrap();
        let sink: EventSink = Arc::new(|_| {});
        let state = AppState::initialize_with_secrets(dir.path().to_path_buf(), sink, Arc::new(UnavailableStore(MemorySecretStore::new()))).unwrap();
        let patch = serde_json::json!({"history": {"encrypt": true}});
        match patch_settings_in_state(&state, &patch, |_| {}) {
            Err(AppError::Coded { code, .. }) => assert_eq!(code, "keyring.unavailable"),
            other => panic!("凭据库不可用时应返回 keyring.unavailable：{other:?}"),
        }
        assert!(!state.settings.read().unwrap().history.encrypt);
    }

    #[test]
    fn preset_patch_applies_all_extended_fields() {
        let (_dir, _store, state) = state_with_secrets(&[]);
        let profile = GlossaryProfile { id: "g1".into(), name: "游戏术语".into(), content: "NPC=非玩家角色".into() };
        let preset = ScenePreset {
            id: "custom-1".into(),
            name: "游戏".into(),
            audio_source: AudioSourceKind::Process,
            asr_provider: AsrProviderKind::Sherpa,
            translation_provider: TranslationProviderKind::Llm,
            target_language: "en".into(),
            overlay_style: OverlayStylePreset::Minimal,
            builtin: false,
            glossary_profile_id: "g1".into(),
            fallback_providers: vec![TranslationProviderKind::DeepL, TranslationProviderKind::Google],
            diarization_enabled: true,
            llm_domain_preset: LlmDomainPreset::Game,
            show_overlay: false,
            snap_position: OverlaySnap::BottomCenter,
            audio_device_id: Some("dev-out".into()),
            audio_mic_device_id: Some("dev-mic".into()),
            audio_process_names: vec!["game.exe".into()],
            noise_suppression: Some(false),
            auto_gain: Some(true),
            echo_cancel: Some(true),
            silence_ms: Some(300),
            max_segment_ms: Some(9_000),
            source_language: Some("ja".into()),
            asr_model_path: Some("models/ggml-base.bin".into()),
            asr_use_gpu: Some(true),
            sherpa_model_dir: Some("models/sherpa".into()),
            overlay_font_size: Some(28),
            overlay_opacity: Some(0.5),
            overlay_show_original: Some(false),
            overlay_show_translation: Some(true),
            overlay_font_family: Some("Microsoft YaHei".into()),
        };
        let patch = preset_patch(&preset, Some(&profile.content));
        let (_, saved) = patch_settings_in_state(&state, &patch, |_| {}).unwrap();
        assert_eq!(saved.audio.source, AudioSourceKind::Process);
        assert_eq!(saved.audio.device_id.as_deref(), Some("dev-out"));
        assert_eq!(saved.audio.mic_device_id.as_deref(), Some("dev-mic"));
        assert_eq!(saved.audio.process_names, vec!["game.exe".to_string()]);
        assert!(!saved.audio.noise_suppression);
        assert!(saved.audio.auto_gain);
        assert!(saved.audio.echo_cancel);
        assert_eq!(saved.audio.silence_ms, 300);
        assert_eq!(saved.audio.max_segment_ms, 9_000);
        assert_eq!(saved.asr.provider, AsrProviderKind::Sherpa);
        assert!(saved.asr.diarization.enabled);
        assert_eq!(saved.asr.local.model_path, "models/ggml-base.bin");
        assert!(saved.asr.local.use_gpu);
        assert_eq!(saved.asr.sherpa.model_dir, "models/sherpa");
        assert_eq!(saved.translation.provider, TranslationProviderKind::Llm);
        assert_eq!(saved.translation.source_language, "ja");
        assert_eq!(saved.translation.target_language, "en");
        assert_eq!(saved.translation.glossary, "NPC=非玩家角色");
        assert_eq!(saved.translation.fallback_providers, vec![TranslationProviderKind::DeepL, TranslationProviderKind::Google]);
        assert_eq!(saved.translation.llm.domain_preset, LlmDomainPreset::Game);
        assert_eq!(saved.overlay.style_preset, OverlayStylePreset::Minimal);
        assert_eq!(saved.overlay.snap_position, OverlaySnap::BottomCenter);
        assert_eq!(saved.overlay.font_size, 28);
        assert!((saved.overlay.opacity - 0.5).abs() < 1e-6);
        assert!(!saved.overlay.show_original);
        assert!(saved.overlay.show_translation);
        assert_eq!(saved.overlay.font_family, "Microsoft YaHei");

        // 预设未关联术语表配置时不覆盖当前术语表。
        let mut plain = preset.clone();
        plain.glossary_profile_id.clear();
        let patch = preset_patch(&plain, None);
        let (_, saved) = patch_settings_in_state(&state, &patch, |_| {}).unwrap();
        assert_eq!(saved.translation.glossary, "NPC=非玩家角色");

        // 快照字段为 None / 空时不出现在补丁中，保留当前设置。
        let minimal = ScenePreset { audio_source: AudioSourceKind::Loopback, ..ScenePreset::default() };
        let minimal_patch = preset_patch(&minimal, None);
        assert!(minimal_patch["audio"].get("deviceId").is_none());
        assert!(minimal_patch["audio"].get("processNames").is_none());
        assert!(minimal_patch["asr"].get("local").is_none());
        assert!(minimal_patch["asr"].get("sherpa").is_none());
        assert!(minimal_patch["translation"].get("sourceLanguage").is_none());
        assert!(minimal_patch["overlay"].get("fontSize").is_none());
        let (_, saved) = patch_settings_in_state(&state, &minimal_patch, |_| {}).unwrap();
        assert_eq!(saved.audio.source, AudioSourceKind::Loopback);
        assert_eq!(saved.audio.device_id.as_deref(), Some("dev-out"));
        assert_eq!(saved.audio.mic_device_id.as_deref(), Some("dev-mic"));
        assert_eq!(saved.audio.process_names, vec!["game.exe".to_string()]);
        assert!(!saved.audio.noise_suppression);
        assert!(saved.audio.auto_gain);
        assert!(saved.audio.echo_cancel);
        assert_eq!(saved.audio.silence_ms, 300);
        assert_eq!(saved.audio.max_segment_ms, 9_000);
        assert_eq!(saved.asr.local.model_path, "models/ggml-base.bin");
        assert!(saved.asr.local.use_gpu);
        assert_eq!(saved.asr.sherpa.model_dir, "models/sherpa");
        assert_eq!(saved.translation.source_language, "ja");
        assert_eq!(saved.translation.glossary, "NPC=非玩家角色");
        assert_eq!(saved.overlay.font_size, 28);
        assert!((saved.overlay.opacity - 0.5).abs() < 1e-6);
        assert!(!saved.overlay.show_original);
        assert!(saved.overlay.show_translation);
        assert_eq!(saved.overlay.font_family, "Microsoft YaHei");
    }

    #[test]
    fn normalize_imported_presets_validates_and_reassigns_ids() {
        let mut current = Settings::default();
        current.translation.glossary_profiles.push(GlossaryProfile { id: "g1".into(), name: "术语".into(), content: "A=B".into() });
        let mut imported = ScenePreset { id: "video".into(), name: "  导入预设  ".into(), target_language: "ja".into(), builtin: true, ..ScenePreset::default() };
        let second = ScenePreset { id: "video".into(), name: "重复 ID".into(), target_language: "en".into(), builtin: false, ..ScenePreset::default() };
        let out = normalize_imported_presets(vec![imported.clone(), second], &current).unwrap();
        assert_eq!(out.len(), 2);
        assert_eq!(out[0].name, "导入预设");
        assert!(!out[0].builtin, "导入预设不应保留只读标记");
        assert_ne!(out[0].id, "video", "不应覆盖内置预设 ID");
        assert_ne!(out[1].id, out[0].id, "重复 ID 应被重写");
        assert_eq!(out[1].id, "imported-2");
        assert_eq!(out[0].target_language, "ja");

        imported.target_language = "not-a-language".into();
        assert!(matches!(normalize_imported_presets(vec![imported], &current), Err(AppError::Validation(_))));
        assert!(matches!(normalize_imported_presets(Vec::new(), &current), Err(AppError::Validation(_))));
        let blank_name = ScenePreset { name: "  ".into(), ..ScenePreset::default() };
        assert!(matches!(normalize_imported_presets(vec![blank_name], &current), Err(AppError::Validation(_))));
    }

    #[test]
    fn diagnostics_content_respects_include_flag() {
        let (_dir, _store, state) = state_with_secrets(&[]);
        let off = diagnostics_content(&state, false);
        assert!(off.contains("未包含字幕内容"));
        let on = diagnostics_content(&state, true);
        assert!(on.contains("暂无字幕内容"), "无会话时不应包含内容：{on}");

        let session_id = state.history.create_session("auto", "zh-CN").unwrap();
        let seg = crate::domain::subtitle::NewSegment {
            ts_ms: 65_000,
            original: "hello world",
            translated: Some("你好世界"),
            translated_secondary: None,
            detected_lang: Some("en"),
            target_lang: Some("zh-CN"),
            speaker: None,
            duration_ms: 1000,
            latency_ms: 10,
            translated_extra: &[],
            edited: false,
            translation_skipped: false,
            asr_ms: 0,
            translate_ms: 0,
        };
        state.history.add_segment(session_id, seg).unwrap();
        let on = diagnostics_content(&state, true);
        assert!(on.contains("hello world → 你好世界"), "{on}");
        assert!(on.contains("[01:05]"), "{on}");
        let off = diagnostics_content(&state, false);
        assert!(!off.contains("hello world"), "关闭时不得包含字幕内容：{off}");
    }

    #[test]
    fn reset_runtime_stats_clears_counters_and_keeps_cache_stats() {
        let (_dir, _store, state) = state_with_secrets(&[]);
        state.runtime_stats.add_dropped(3);
        state.runtime_stats.add_retry();
        state.runtime_stats.add_reconnect();
        state.runtime_stats.add_fallback();
        state.runtime_stats.add_provider_failure();
        state.runtime_stats.set_last_provider("deepl");
        state.runtime_stats.set_mic_muted(true);
        let snapshot = reset_runtime_stats_in_state(&state);
        assert_eq!(snapshot.dropped_segments, 0);
        assert_eq!(snapshot.retry_attempts, 0);
        assert_eq!(snapshot.reconnects, 0);
        assert_eq!(snapshot.fallbacks, 0);
        assert_eq!(snapshot.provider_failures, 0);
        assert_eq!(snapshot.last_provider, None);
        assert!(!snapshot.mic_muted);
        assert_eq!(snapshot.cache_entries, 0);
    }
}

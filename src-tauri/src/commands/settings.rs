//! 设置相关命令：读取、保存、恢复默认、快捷键状态与诊断信息导出。

use chrono::Local;
use tauri::{AppHandle, Emitter, State};
use tauri_plugin_autostart::ManagerExt;

use crate::audio::{self, AudioDeviceInfo};
use crate::commands::overlay::{
    apply_main_window_size, apply_overlay_settings, merge_live_overlay_window,
};
use crate::commands::save_text_with_dialog;
use crate::domain::error::{AppError, AppResult};
use crate::domain::settings::{AudioSourceKind, Settings};
use crate::frontend_events::EVENT_SETTINGS_CHANGED;
use crate::paths;
use crate::shortcuts::{self, ShortcutRegistration};
use crate::state::AppState;
use crate::storage::history_store::HistoryStore;
use crate::storage::secrets;

/// 诊断信息包含的日志尾部行数。
const DIAGNOSTICS_LOG_LINES: usize = 150;

/// 在设置写入锁内校验、同步凭据、脱敏落盘并更新内存（不广播事件）。
pub(crate) fn save_settings_locked(state: &AppState, settings: Settings) -> AppResult<Settings> {
    state.persist_settings(settings)
}

/// 校验并保存设置，广播 `settings-changed`；不触碰悬浮窗、开机自启与快捷键。
pub fn persist_settings(
    app: &AppHandle,
    state: &AppState,
    settings: Settings,
) -> AppResult<Settings> {
    let saved = save_settings_locked(state, settings)?;
    if let Err(err) = app.emit(EVENT_SETTINGS_CHANGED, &saved) {
        log::warn!("发送设置变更事件失败：{err}");
    }
    Ok(saved)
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
    Ok(state.settings.read().unwrap().clone())
}

#[tauri::command]
pub fn save_settings(
    app: AppHandle,
    state: State<'_, AppState>,
    mut settings: Settings,
) -> AppResult<Settings> {
    // 合并悬浮窗实时位置，避免前端持有的旧坐标把正在拖动的窗口拉回原位；尺寸以设置为准。
    merge_live_overlay_window(&app, &mut settings.overlay);
    settings.validate()?;
    let saved = persist_settings(&app, &state, settings)?;
    apply_overlay_settings(&app, &saved.overlay);
    apply_main_window_size(
        &app,
        saved.general.main_window_width,
        saved.general.main_window_height,
    );
    sync_autostart(&app, saved.general.launch_at_login);
    shortcuts::apply_shortcuts(&app, &state);
    Ok(saved)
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
}

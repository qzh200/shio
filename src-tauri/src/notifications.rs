//! 系统通知助手：失败只记录日志，不影响调用方。

use tauri::AppHandle;
use tauri_plugin_notification::NotificationExt;

/// 发送一条系统通知（标题 + 正文）。
pub fn notify(app: &AppHandle, title: &str, body: &str) {
    if let Err(err) = app.notification().builder().title(title).body(body).show() {
        log::warn!("发送系统通知失败（{title}）：{err}");
    }
}

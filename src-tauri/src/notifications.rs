//! 系统通知助手：失败只记录日志，不影响调用方。
use tauri::{AppHandle, Runtime};
use tauri_plugin_notification::NotificationExt;
pub fn notify<R: Runtime>(app: &AppHandle<R>, title: &str, body: &str) {
    if let Err(err) = app.notification().builder().title(title).body(body).show() { log::warn!("发送系统通知失败（{title}）：{err}"); }
}

//! 前台应用自动切换场景预设：轮询前台进程，命中 `general.appRules` 时应用对应预设并广播事件。
use crate::domain::settings::AppRule;
use crate::frontend_events::{PresetAutoSwitchedPayload, EVENT_PRESET_AUTO_SWITCHED};
use crate::state::AppState;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};
pub struct AutomationHandle { pub stop: Arc<AtomicBool> }
const POLL_INTERVAL_MS: u64 = 1000;
fn normalize_process(name: &str) -> Option<String> {
    let base = name.trim().rsplit(['\\', '/']).next().unwrap_or("").trim(); if base.is_empty() { return None; }
    let lower = base.to_ascii_lowercase();
    Some(lower.strip_suffix(".exe").map_or(lower.clone(), str::to_string))
}
/// 纯匹配逻辑：按顺序匹配规则，返回第一条命中的预设 ID。规则与进程名均忽略大小写与路径，规则可省略 `.exe` 后缀。
pub(crate) fn match_rule(rules: &[AppRule], exe: &str) -> Option<String> {
    let exe = normalize_process(exe)?;
    for rule in rules {
        if rule.preset_id.trim().is_empty() { continue; }
        if normalize_process(&rule.process_name).is_some_and(|pattern| pattern == exe) { return Some(rule.preset_id.clone()); }
    }
    None
}
#[cfg(target_os = "windows")]
fn foreground_process_name() -> Option<String> {
    use windows::core::PWSTR;
    use windows::Win32::Foundation::CloseHandle;
    use windows::Win32::System::Threading::{OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION};
    use windows::Win32::UI::WindowsAndMessaging::{GetForegroundWindow, GetWindowThreadProcessId};
    unsafe {
        let hwnd = GetForegroundWindow();
        if hwnd.is_invalid() { return None; }
        let mut pid = 0u32;
        GetWindowThreadProcessId(hwnd, Some(&mut pid as *mut u32));
        if pid == 0 { return None; }
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?; let (mut buf, mut len) = ([0u16; 1024], 1024u32);
        let result = QueryFullProcessImageNameW(handle, PROCESS_NAME_WIN32, PWSTR(buf.as_mut_ptr()), &mut len); let _ = CloseHandle(handle);
        result.ok()?;
        let path = String::from_utf16_lossy(&buf[..len as usize]);
        let name = path.rsplit(['\\', '/']).next().unwrap_or(&path).trim();
        (!name.is_empty()).then(|| name.to_ascii_lowercase())
    }
}
#[cfg(not(target_os = "windows"))]
fn foreground_process_name() -> Option<String> { None }
fn sleep_unless_stopped(stop: &AtomicBool, duration: Duration) {
    let deadline = Instant::now() + duration;
    while !stop.load(Ordering::SeqCst) {
        let now = Instant::now();
        if now >= deadline { break; }
        std::thread::sleep((deadline - now).min(Duration::from_millis(100)));
    }
}
fn clear_if_same(state: &AppState, stop: &Arc<AtomicBool>) {
    if let Ok(mut slot) = state.automation.lock() { if slot.as_ref().is_some_and(|handle| Arc::ptr_eq(&handle.stop, stop)) { *slot = None; } }
}
fn watch_loop(app: AppHandle, stop: Arc<AtomicBool>) {
    let mut last_preset: Option<String> = None;
    while !stop.load(Ordering::SeqCst) {
        let state = app.state::<AppState>();
        let rules = { let s = state.settings.read().unwrap(); if !s.general.auto_switch_presets || s.general.app_rules.is_empty() { break; } s.general.app_rules.clone() };
        if let Some(exe) = foreground_process_name() {
            match match_rule(&rules, &exe) {
                Some(preset_id) => if last_preset.as_deref() != Some(preset_id.as_str()) && state.settings.read().unwrap().general.presets.iter().any(|p| p.id == preset_id) {
                    last_preset = Some(preset_id.clone());
                    match crate::commands::apply_preset_inner(&app, &state, &preset_id) {
                        Ok(()) => if let Err(err) = app.emit(EVENT_PRESET_AUTO_SWITCHED, PresetAutoSwitchedPayload { preset_id, process_name: exe }) { log::warn!("发送预设自动切换事件失败：{err}"); },
                        Err(err) => log::warn!("自动切换场景预设失败：{err}"),
                    }
                },
                None => last_preset = None,
            }
        }
        sleep_unless_stopped(&stop, Duration::from_millis(POLL_INTERVAL_MS));
    }
    clear_if_same(&app.state::<AppState>(), &stop);
}
/// 根据当前设置启动或停止前台应用监听线程；可重复调用。
pub fn sync(app: &AppHandle) {
    let Some(state) = app.try_state::<AppState>() else { return; };
    let should_run = { let s = state.settings.read().unwrap(); s.general.auto_switch_presets && !s.general.app_rules.is_empty() };
    let Ok(mut slot) = state.automation.lock() else { return; };
    if should_run {
        if slot.is_none() {
            let stop = Arc::new(AtomicBool::new(false));
            let (thread_stop, thread_app) = (stop.clone(), app.clone());
            match std::thread::Builder::new().name("shio-automation".into()).spawn(move || watch_loop(thread_app, thread_stop)) { Ok(_) => *slot = Some(AutomationHandle { stop }), Err(err) => log::warn!("启动前台应用监听线程失败：{err}") }
        }
    } else if let Some(handle) = slot.take() { handle.stop.store(true, Ordering::SeqCst); }
}
#[cfg(test)]
mod tests {
    use super::*;
    fn rule(process: &str, preset: &str) -> AppRule { AppRule { process_name: process.into(), preset_id: preset.into() } }
    #[test]
    fn match_rule_normalizes_and_prefers_first_match() {
        let rules = vec![rule("notepad.exe", "p1"), rule("Discord", "p2"), rule("C:\\Games\\Steam.EXE", "p3"), rule("game", "first"), rule("game.exe", "second")];
        for (exe, expected) in [("notepad.exe", Some("p1")), ("NOTEPAD.EXE", Some("p1")), ("notepad", Some("p1")), ("discord.exe", Some("p2")), ("discord", Some("p2")), ("C:\\Games\\steam.exe", Some("p3")), ("  steam.EXE ", Some("p3")), ("game.exe", Some("first"))] { assert_eq!(match_rule(&rules, exe).as_deref(), expected, "{exe}"); }
        let invalid = vec![rule("notepad.exe", "p1"), rule("   ", "p2"), rule("chrome.exe", ""), rule("", "p3")];
        for (rules, exe) in [(invalid.as_slice(), "chrome.exe"), (invalid.as_slice(), "explorer.exe"), (invalid.as_slice(), ""), (invalid.as_slice(), "   "), (&invalid[..0], "notepad.exe"), (invalid.as_slice(), "notepad.exe.bak")] { assert_eq!(match_rule(rules, exe), None, "{exe}"); }
    }
}

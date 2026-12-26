use super::settings::{emit_changed, persist_settings};
use crate::domain::error::{AppError, AppResult};
use crate::domain::settings::{OverlayPosition, OverlaySettings, Settings};
use crate::state::AppState;
use crate::storage::secrets;
use std::sync::atomic::Ordering;
use std::time::Duration;
use tauri::{AppHandle, LogicalPosition, LogicalSize, Manager, Monitor, PhysicalPosition, PhysicalSize, State, WebviewWindow, Window};
type H = AppHandle;
type St<'a> = State<'a, AppState>;
type Res<T> = AppResult<T>;
type Str = String;
type PPos = PhysicalPosition<i32>;
type OS = OverlaySettings;
type MA = MonitorArea;
type MS = [MonitorArea];
const POS: i32 = 100;
const MAIN_MIN_WIDTH: u32 = 720;
const MAIN_MAX_WIDTH: u32 = 2400;
const MAIN_MIN_HEIGHT: u32 = 480;
const MAIN_MAX_HEIGHT: u32 = 1600;
const VIS_W: f64 = 80.0;
const VIS_H: f64 = 40.0;
const DEBOUNCE_MS: u64 = 300;
const MARGIN: f64 = 24.0;
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum OverlayPreset {
    TopCenter,
    BottomCenter,
    TopRight,
}
impl OverlayPreset {
    pub(crate) fn parse(v: &str) -> AppResult<Self> {
        match v {
            "top-center" => Ok(Self::TopCenter),
            "bottom-center" => Ok(Self::BottomCenter),
            "top-right" => Ok(Self::TopRight),
            _ => Err(AppError::Validation(format!("不支持的悬浮窗位置预设：{v}"))),
        }
    }
}
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct MonitorArea {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}
pub(crate) fn preset_overlay_position(p: OverlayPreset, w: f64, h: f64, a: MA) -> (i32, i32) {
    let mx = (a.x + a.width - w - MARGIN).max(a.x + MARGIN);
    let my = (a.y + a.height - h - MARGIN).max(a.y + MARGIN);
    let (right, bottom) = (p == OverlayPreset::TopRight, p == OverlayPreset::BottomCenter);
    let cx = a.x + (a.width - w) / 2.0;
    let x = if right { mx } else { cx };
    let y = if bottom { my } else { a.y + MARGIN };
    let x = x.clamp(a.x + MARGIN, mx).round() as i32;
    let y = y.clamp(a.y + MARGIN, my).round() as i32;
    (x, y)
}
fn inside(a: &MonitorArea, x: f64, y: f64) -> bool {
    (a.x..a.x + a.width).contains(&x) && (a.y..a.y + a.height).contains(&y)
}
pub(crate) fn clamp_overlay_position(x: f64, y: f64, w: f64, h: f64, ms: &MS) -> (f64, f64) {
    let d = |a: &MonitorArea| {
        let dx = (a.x - x).max(x - a.x - a.width).max(0.0);
        let dy = (a.y - y).max(y - a.y - a.height).max(0.0);
        dx * dx + dy * dy
    };
    let near = ms.iter().min_by(|a, b| d(a).total_cmp(&d(b)));
    let Some(a) = ms.iter().find(|a| inside(a, x, y)).or(near) else {
        return (x, y);
    };
    let (w, h) = (w.max(0.0), h.max(0.0));
    let (aw, ah) = (a.width.max(0.0), a.height.max(0.0));
    let (vw, vh) = (VIS_W.min(w).min(aw), VIS_H.min(h).min(ah));
    let (min_x, min_y) = (a.x - (w - vw), a.y - (h - vh));
    let (max_x, max_y) = ((a.x + aw - vw).max(min_x), (a.y + ah - vh).max(min_y));
    (x.clamp(min_x, max_x), y.clamp(min_y, max_y))
}
fn marea(m: &Monitor) -> Option<MonitorArea> {
    let s = m.scale_factor();
    if s <= 0.0 {
        return None;
    }
    let a = m.work_area();
    let (x, y) = (a.position.x as f64 / s, a.position.y as f64 / s);
    let (w, h) = (a.size.width as f64 / s, a.size.height as f64 / s);
    Some(MonitorArea { x, y, width: w, height: h })
}
fn warea(c: Option<Monitor>, p: Option<Monitor>, av: Vec<Monitor>) -> Option<MonitorArea> {
    c.and_then(|m| marea(&m)).or_else(|| p.and_then(|m| marea(&m))).or_else(|| av.iter().find_map(marea))
}
macro_rules! win_area {
    ($w:expr) => {
        warea($w.current_monitor().ok().flatten(), $w.primary_monitor().ok().flatten(), $w.available_monitors().unwrap_or_default())
    };
}
fn werr(err: tauri::Error) -> AppError {
    AppError::Io(err.to_string())
}
fn owin(app: &AppHandle) -> AppResult<WebviewWindow> {
    app.get_webview_window("overlay").ok_or(AppError::NotFound("悬浮窗不存在".into()))
}
fn monitor_key(m: &Monitor) -> String {
    match m.name() {
        Some(name) if !name.trim().is_empty() => name.clone(),
        _ => {
            let p = m.position();
            format!("monitor-{}-{}", p.x, p.y)
        }
    }
}
fn overlay_monitor_key(win: &WebviewWindow) -> Option<String> {
    win.current_monitor().ok().flatten().map(|m| monitor_key(&m))
}
pub fn apply_overlay_settings(app: &AppHandle, overlay: &OverlaySettings) {
    let Some(win) = app.get_webview_window("overlay") else {
        return;
    };
    let (w, h) = (overlay.width as f64, overlay.height as f64);
    let _ = win.set_size(LogicalSize::new(w, h));
    let ms = win.available_monitors().unwrap_or_default();
    let areas: Vec<_> = ms.iter().filter_map(marea).collect();
    let saved = overlay_monitor_key(&win).and_then(|name| overlay.per_monitor_positions.get(&name).copied());
    let (ox, oy) = saved.map_or((overlay.x as f64, overlay.y as f64), |p| (p.x as f64, p.y as f64));
    let (x, y) = clamp_overlay_position(ox, oy, w, h, &areas);
    let _ = win.set_position(LogicalPosition::new(x, y));
    let _ = win.set_ignore_cursor_events(overlay.click_through);
}
pub(crate) fn clamp_main_window_size(w: u32, h: u32, a: Option<&MonitorArea>) -> (u32, u32) {
    let w = w.clamp(MAIN_MIN_WIDTH, MAIN_MAX_WIDTH);
    let h = h.clamp(MAIN_MIN_HEIGHT, MAIN_MAX_HEIGHT);
    let Some(a) = a else {
        return (w, h);
    };
    let mw = (a.width.floor() as u32).max(MAIN_MIN_WIDTH);
    let mh = (a.height.floor() as u32).max(MAIN_MIN_HEIGHT);
    (w.min(mw), h.min(mh))
}
pub(crate) fn is_clamped_preference(i: (u32, u32), s: (u32, u32), a: Option<&MonitorArea>) -> bool {
    i == clamp_main_window_size(s.0, s.1, a)
}
pub fn apply_main_window_size(app: &AppHandle, width: u32, height: u32) {
    let Some(win) = app.get_webview_window("main") else {
        return;
    };
    let area = win_area!(win);
    let target = clamp_main_window_size(width, height, area.as_ref());
    let state = app.try_state::<AppState>();
    let paused = win.is_maximized().unwrap_or(false) || win.is_minimized().unwrap_or(false);
    if paused {
        if let Some(st) = state {
            *st.pending_main_size.lock().unwrap() = Some(target);
        }
        return;
    }
    if let Some(st) = state {
        st.pending_main_size.lock().unwrap().take();
    }
    let size = LogicalSize::new(target.0 as f64, target.1 as f64);
    let _ = win.set_size(size);
}
pub fn adopt_main_window_size(app: &AppHandle, state: &AppState) {
    let Some(win) = app.get_webview_window("main") else {
        return;
    };
    if win.is_maximized().unwrap_or(false) || win.is_minimized().unwrap_or(false) {
        return;
    }
    let Ok(size) = win.inner_size() else {
        return;
    };
    let sf = win.scale_factor().unwrap_or(1.0);
    let s = if sf > 0.0 { sf } else { 1.0 };
    let w = (size.width as f64 / s).round() as u32;
    let h = (size.height as f64 / s).round() as u32;
    let (w, h) = clamp_main_window_size(w, h, None);
    let _write = state.settings_write.lock().unwrap();
    let snapshot = {
        let mut g = state.settings.write().unwrap();
        if g.general.main_window_width == w && g.general.main_window_height == h {
            return;
        }
        (g.general.main_window_width, g.general.main_window_height) = (w, h);
        drop(g);
        state.settings.read().unwrap().clone()
    };
    if let Err(err) = state.write_settings_file(&snapshot) {
        log::warn!("同步主窗口尺寸失败：{err}");
    }
}
pub(crate) fn logical_overlay_position(pos: PPos, scale: f64) -> (i32, i32) {
    let s = if scale > 0.0 { scale } else { 1.0 };
    let x = (pos.x as f64 / s).round() as i32;
    let y = (pos.y as f64 / s).round() as i32;
    (x, y)
}
pub(crate) fn merge_live_overlay_position(o: &mut OverlaySettings, pos: Option<PPos>, s: f64) {
    if let Some(pos) = pos {
        let (x, y) = logical_overlay_position(pos, s);
        (o.x, o.y) = (x, y);
    }
}
pub fn merge_live_overlay_window(app: &AppHandle, overlay: &mut OverlaySettings) {
    if let Some(win) = app.get_webview_window("overlay") {
        let s = win.scale_factor().unwrap_or(1.0);
        merge_live_overlay_position(overlay, win.outer_position().ok(), s);
    }
}
pub fn handle_overlay_moved(app: &AppHandle, state: &AppState, pos: PPos, scale: f64) {
    let (x, y) = logical_overlay_position(pos, scale);
    let monitor = app.get_webview_window("overlay").and_then(|win| overlay_monitor_key(&win));
    let generation = {
        let _write = state.settings_write.lock().unwrap();
        let mut s = state.settings.write().unwrap();
        (s.overlay.x, s.overlay.y) = (x, y);
        if let Some(name) = monitor {
            s.overlay.per_monitor_positions.insert(name, OverlayPosition { x, y });
        }
        drop(s);
        state.overlay_move_generation.fetch_add(1, Ordering::SeqCst) + 1
    };
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_millis(DEBOUNCE_MS)).await;
        let st = app.state::<AppState>();
        persist_overlay_move(&st, generation);
    });
}
pub(crate) fn persist_overlay_move(state: &AppState, generation: u64) {
    let _write = state.settings_write.lock().unwrap();
    if state.overlay_move_generation.load(Ordering::SeqCst) != generation {
        return;
    }
    let snapshot = state.settings.read().unwrap().clone();
    if let Err(err) = state.write_settings_file(&snapshot) {
        log::warn!("保存悬浮窗位置失败：{err}");
    }
}
pub(crate) fn clamp_overlay_size(w: u32, h: u32) -> (u32, u32) {
    (w.clamp(320, 2400), h.clamp(120, 1200))
}
pub fn handle_overlay_resized(window: &Window, size: PhysicalSize<u32>, scale_factor: f64) {
    let Some(state) = window.try_state::<AppState>() else {
        return;
    };
    let s = if scale_factor > 0.0 { scale_factor } else { 1.0 };
    let w = (size.width as f64 / s).round() as u32;
    let h = (size.height as f64 / s).round() as u32;
    let (w, h) = clamp_overlay_size(w, h);
    let app = window.app_handle().clone();
    let generation = {
        let _write = state.settings_write.lock().unwrap();
        let mut settings = state.settings.write().unwrap();
        if (settings.overlay.width, settings.overlay.height) == (w, h) {
            return;
        }
        (settings.overlay.width, settings.overlay.height) = (w, h);
        state.overlay_resize_generation.fetch_add(1, Ordering::SeqCst) + 1
    };
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_millis(DEBOUNCE_MS)).await;
        let st = app.state::<AppState>();
        let _write = st.settings_write.lock().unwrap();
        if st.overlay_resize_generation.load(Ordering::SeqCst) != generation {
            return;
        }
        let snapshot = st.settings.read().unwrap().clone();
        match st.write_settings_file(&snapshot) {
            Ok(()) => emit_changed(&app, &secrets::redact(&snapshot)),
            Err(err) => log::warn!("保存悬浮窗尺寸失败：{err}"),
        }
    });
}
pub fn handle_main_resized(window: &Window, size: PhysicalSize<u32>, scale_factor: f64) {
    if window.is_maximized().unwrap_or(false) || window.is_minimized().unwrap_or(false) {
        return;
    }
    let Some(state) = window.try_state::<AppState>() else {
        return;
    };
    let pending = state.pending_main_size.lock().unwrap().take();
    if let Some((w, h)) = pending {
        let _ = window.set_size(LogicalSize::new(w as f64, h as f64));
        return;
    }
    let area = win_area!(window);
    let s = if scale_factor > 0.0 { scale_factor } else { 1.0 };
    let w = (size.width as f64 / s).round() as u32;
    let h = (size.height as f64 / s).round() as u32;
    let (w, h) = clamp_main_window_size(w, h, None);
    let app = window.app_handle().clone();
    let generation = {
        let _write = state.settings_write.lock().unwrap();
        let snap = state.settings.read().unwrap().clone();
        let g = &snap.general;
        let stored = (g.main_window_width, g.main_window_height);
        if (w, h) == stored || is_clamped_preference((w, h), stored, area.as_ref()) {
            return;
        }
        {
            let mut g = state.settings.write().unwrap();
            (g.general.main_window_width, g.general.main_window_height) = (w, h);
        }
        state.main_resize_generation.fetch_add(1, Ordering::SeqCst) + 1
    };
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_millis(DEBOUNCE_MS)).await;
        let st = app.state::<AppState>();
        if let Some(snapshot) = persist_main_resize(&st, generation) {
            emit_changed(&app, &snapshot);
        }
    });
}
pub(crate) fn persist_main_resize(state: &AppState, generation: u64) -> Option<Settings> {
    let _write = state.settings_write.lock().unwrap();
    if state.main_resize_generation.load(Ordering::SeqCst) != generation {
        return None;
    }
    let snapshot = state.settings.read().unwrap().clone();
    match state.write_settings_file(&snapshot) {
        Ok(()) => Some(secrets::redact(&snapshot)),
        Err(err) => {
            log::warn!("保存主窗口尺寸失败：{err}");
            None
        }
    }
}
fn upd(a: &AppHandle, s: &AppState, f: impl FnOnce(&mut OS)) -> AppResult<Settings> {
    let mut settings = s.settings.read().unwrap().clone();
    f(&mut settings.overlay);
    let saved = persist_settings(a, s, settings)?;
    apply_overlay_settings(a, &saved.overlay);
    Ok(saved)
}
pub fn toggle_overlay_click_through(app: &AppHandle) -> AppResult<Settings> {
    let state = app.state::<AppState>();
    let next = !state.settings.read().unwrap().overlay.click_through;
    upd(app, &state, |o| o.click_through = next)
}
pub fn toggle_overlay_locked(app: &AppHandle) -> AppResult<Settings> {
    let state = app.state::<AppState>();
    let next = !state.settings.read().unwrap().overlay.locked;
    upd(app, &state, |o| o.locked = next)
}
#[tauri::command]
pub fn toggle_overlay_show_original(app: H) -> Res<Settings> {
    let state = app.state::<AppState>();
    let next = !state.settings.read().unwrap().overlay.show_original;
    upd(&app, &state, |o| o.show_original = next)
}
#[tauri::command]
pub fn toggle_overlay_show_translation(app: H) -> Res<Settings> {
    let state = app.state::<AppState>();
    let next = !state.settings.read().unwrap().overlay.show_translation;
    upd(&app, &state, |o| o.show_translation = next)
}
#[tauri::command]
pub fn set_overlay_preset(app: H, state: St<'_>, preset: Str) -> Res<Settings> {
    let preset = OverlayPreset::parse(&preset)?;
    let (w, h) = {
        let s = state.settings.read().unwrap();
        (s.overlay.width as f64, s.overlay.height as f64)
    };
    let Some(win) = app.get_webview_window("overlay") else {
        return Ok(secrets::redact(&state.settings.read().unwrap()));
    };
    let Some(area) = win_area!(win) else {
        return Ok(secrets::redact(&state.settings.read().unwrap()));
    };
    let (x, y) = preset_overlay_position(preset, w, h, area);
    let monitor = overlay_monitor_key(&win);
    upd(&app, &state, |o| {
        (o.x, o.y) = (x, y);
        if let Some(name) = monitor {
            o.per_monitor_positions.insert(name, OverlayPosition { x, y });
        }
    })
}
#[tauri::command]
pub fn show_overlay(app: H) -> Res<()> {
    let win = owin(&app)?;
    win.show().map_err(werr)?;
    crate::tray::refresh(&app);
    Ok(())
}
#[tauri::command]
pub fn hide_overlay(app: H) -> Res<()> {
    let win = owin(&app)?;
    win.hide().map_err(werr)?;
    crate::tray::refresh(&app);
    Ok(())
}
#[tauri::command]
pub fn toggle_overlay(app: H) -> Res<()> {
    let win = owin(&app)?;
    if win.is_visible().map_err(werr)? {
        win.hide().map_err(werr)?;
    } else {
        win.show().map_err(werr)?;
    }
    crate::tray::refresh(&app);
    Ok(())
}
#[tauri::command]
pub fn show_main_window(app: H) -> Res<()> {
    let err = || AppError::NotFound("主窗口不存在".into());
    let win = app.get_webview_window("main").ok_or_else(err)?;
    win.show().map_err(werr)?;
    win.set_focus().map_err(werr)
}
#[tauri::command]
pub fn set_overlay_click_through(app: H, state: St<'_>, enabled: bool) -> Res<Settings> {
    upd(&app, &state, |o| o.click_through = enabled)
}
#[tauri::command]
pub fn reset_overlay_position(app: H, state: St<'_>) -> Res<Settings> {
    upd(&app, &state, |o| {
        o.per_monitor_positions.clear();
        (o.x, o.y) = (POS, POS);
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn single_monitor() -> Vec<MonitorArea> {
        vec![MonitorArea { x: 0.0, y: 0.0, width: 1920.0, height: 1040.0 }]
    }

    #[test]
    fn preset_parse_accepts_known_positions_and_rejects_unknown() {
        assert_eq!(OverlayPreset::parse("top-center").unwrap(), OverlayPreset::TopCenter);
        assert_eq!(OverlayPreset::parse("bottom-center").unwrap(), OverlayPreset::BottomCenter);
        assert_eq!(OverlayPreset::parse("top-right").unwrap(), OverlayPreset::TopRight);
        assert!(matches!(OverlayPreset::parse("middle"), Err(AppError::Validation(_))));
    }

    #[test]
    fn clamp_keeps_inside_work_area_unchanged() {
        assert_eq!(clamp_overlay_position(300.0, 200.0, 760.0, 260.0, &single_monitor()), (300.0, 200.0));
    }

    #[test]
    fn clamp_keeps_minimum_visible_margin_on_single_monitor() {
        let monitor = single_monitor();
        assert_eq!(clamp_overlay_position(5000.0, 5000.0, 760.0, 260.0, &monitor), (1920.0 - 80.0, 1040.0 - 40.0));
        assert_eq!(clamp_overlay_position(-5000.0, -5000.0, 760.0, 260.0, &monitor), (-(760.0 - 80.0), -(260.0 - 40.0)));
    }

    #[test]
    fn clamp_picks_monitor_containing_point_in_multi_monitor_setup() {
        let monitors = vec![
            MonitorArea { x: -1920.0, y: 0.0, width: 1920.0, height: 1040.0 },
            MonitorArea { x: 0.0, y: 0.0, width: 1920.0, height: 1040.0 },
            MonitorArea { x: 1920.0, y: 0.0, width: 2560.0, height: 1400.0 },
        ];
        assert_eq!(clamp_overlay_position(2500.0, 500.0, 760.0, 260.0, &monitors), (2500.0, 500.0));
        assert_eq!(clamp_overlay_position(9999.0, 9999.0, 760.0, 260.0, &monitors), (1920.0 + 2560.0 - 80.0, 1400.0 - 40.0));
        assert_eq!(clamp_overlay_position(-1500.0, 100.0, 760.0, 260.0, &monitors), (-1500.0, 100.0));
        assert_eq!(clamp_overlay_position(2000.0, -500.0, 760.0, 260.0, &monitors), (2000.0, -220.0));
    }

    #[test]
    fn clamp_without_monitors_or_window_larger_than_screen() {
        assert_eq!(clamp_overlay_position(10.0, 20.0, 760.0, 260.0, &[]), (10.0, 20.0));
        let small = vec![MonitorArea { x: 0.0, y: 0.0, width: 600.0, height: 200.0 }];
        assert_eq!(clamp_overlay_position(400.0, 100.0, 760.0, 260.0, &small), (400.0, 100.0));
        let (x, _) = clamp_overlay_position(5000.0, 0.0, 760.0, 260.0, &small);
        assert!(x <= 600.0 - 80.0 + 1e-6);
        let (_, y) = clamp_overlay_position(0.0, 5000.0, 760.0, 260.0, &small);
        assert!(y <= 200.0 - 40.0 + 1e-6);
    }

    #[test]
    fn logical_position_converts_with_scale_factor() {
        assert_eq!(logical_overlay_position(PhysicalPosition::new(300, 150), 1.5), (200, 100));
        assert_eq!(logical_overlay_position(PhysicalPosition::new(300, 150), 1.0), (300, 150));
        assert_eq!(logical_overlay_position(PhysicalPosition::new(10, 20), 0.0), (10, 20));
    }

    #[test]
    fn preset_positions_use_work_area_with_24px_margin() {
        let area = MonitorArea { x: 0.0, y: 0.0, width: 1920.0, height: 1040.0 };
        assert_eq!(preset_overlay_position(OverlayPreset::TopCenter, 760.0, 260.0, area), (580, 24));
        assert_eq!(preset_overlay_position(OverlayPreset::BottomCenter, 760.0, 260.0, area), (580, 756));
        assert_eq!(preset_overlay_position(OverlayPreset::TopRight, 760.0, 260.0, area), (1136, 24));
        let left = MonitorArea { x: -1920.0, y: 0.0, width: 1920.0, height: 1040.0 };
        assert_eq!(preset_overlay_position(OverlayPreset::BottomCenter, 760.0, 260.0, left), (-1340, 756));
        assert_eq!(preset_overlay_position(OverlayPreset::TopRight, 760.0, 260.0, left), (-784, 24));
        let tiny = MonitorArea { x: 0.0, y: 0.0, width: 500.0, height: 200.0 };
        assert_eq!(preset_overlay_position(OverlayPreset::TopCenter, 760.0, 260.0, tiny), (24, 24));
        assert_eq!(preset_overlay_position(OverlayPreset::BottomCenter, 760.0, 260.0, tiny), (24, 24));
    }
}

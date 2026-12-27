use super::settings::{emit_changed, persist_settings_emit};
use crate::domain::error::{AppError, AppResult};
use crate::domain::settings::{OverlayPosition, OverlaySettings, OverlaySnap, OverlayWindowMode, Settings};
use crate::domain::stats::WebOverlayInfo;
use crate::domain::subtitle::SubtitleSegment;
use crate::frontend_events::{NavigatePayload, OverlayPinPayload, EVENT_NAVIGATE, EVENT_OVERLAY_PIN, EVENT_OVERLAY_VISIBILITY};
use crate::state::AppState;
use crate::storage::secrets;
use std::sync::atomic::Ordering;
use std::time::Duration;
use tauri::{AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, Monitor, PhysicalPosition, PhysicalSize, Runtime, State, WebviewUrl, WebviewWindow, WebviewWindowBuilder, Window};
type H = AppHandle; type St<'a> = State<'a, AppState>; type Res<T> = AppResult<T>; type Str = String; type PPos = PhysicalPosition<i32>; type OS = OverlaySettings; type MA = MonitorArea; type MS = [MonitorArea];
const POS: i32 = 100;
const MAIN_MIN_WIDTH: u32 = 720; const MAIN_MAX_WIDTH: u32 = 2400; const MAIN_MIN_HEIGHT: u32 = 480; const MAIN_MAX_HEIGHT: u32 = 1600;
const VIS_W: f64 = 80.0; const VIS_H: f64 = 40.0; const MARGIN: f64 = 24.0; const SECONDARY_GAP: f64 = 12.0;
const DEBOUNCE_MS: u64 = 300; const SNAP_TOLERANCE: i32 = 2;
pub(crate) const PRIMARY_OVERLAY_LABEL: &str = "overlay"; pub(crate) const SECONDARY_OVERLAY_LABEL: &str = "overlay-secondary";
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct MonitorArea { pub x: f64, pub y: f64, pub width: f64, pub height: f64 }
pub(crate) fn snap_overlay_position(snap: OverlaySnap, w: f64, h: f64, a: MA) -> (i32, i32) {
    let (mx, my) = ((a.x + a.width - w - MARGIN).max(a.x + MARGIN), (a.y + a.height - h - MARGIN).max(a.y + MARGIN));
    let (x, y) = match snap {
        OverlaySnap::None | OverlaySnap::TopLeft => (a.x + MARGIN, a.y + MARGIN),
        OverlaySnap::TopCenter => (a.x + (a.width - w) / 2.0, a.y + MARGIN), OverlaySnap::BottomCenter => (a.x + (a.width - w) / 2.0, a.y + a.height - h - MARGIN),
        OverlaySnap::TopRight => (a.x + a.width - w - MARGIN, a.y + MARGIN), OverlaySnap::BottomLeft => (a.x + MARGIN, a.y + a.height - h - MARGIN), OverlaySnap::BottomRight => (a.x + a.width - w - MARGIN, a.y + a.height - h - MARGIN),
    };
    (x.clamp(a.x + MARGIN, mx).round() as i32, y.clamp(a.y + MARGIN, my).round() as i32)
}
pub(crate) fn secondary_snap_position(snap: OverlaySnap, primary: (i32, i32), w: f64, h: f64, a: MA) -> (i32, i32) {
    let (px, py) = (primary.0 as f64, primary.1 as f64);
    let (top, bottom) = (a.y + MARGIN, (a.y + a.height - h - MARGIN).max(a.y + MARGIN));
    let (below, above) = (py + h + SECONDARY_GAP, py - h - SECONDARY_GAP);
    let prefer_below = !matches!(snap, OverlaySnap::BottomCenter | OverlaySnap::BottomLeft | OverlaySnap::BottomRight);
    let (first, fallback) = if prefer_below { (below, above) } else { (above, below) };
    let (y, min_x, max_x) = ((if (top..=bottom).contains(&first) { first } else { fallback }).clamp(top, bottom), a.x + MARGIN, (a.x + a.width - w - MARGIN).max(a.x + MARGIN));
    (px.clamp(min_x, max_x).round() as i32, y.round() as i32)
}
fn default_secondary_position(primary: (i32, i32), h: f64) -> (i32, i32) { (primary.0, primary.1 + h.round() as i32 + SECONDARY_GAP as i32) }
fn parse_snap(slot: &str) -> AppResult<OverlaySnap> { serde_json::from_value(serde_json::Value::String(slot.to_string())).map_err(|_| AppError::Validation(format!("不支持的贴靠位置：{slot}"))) }
fn parse_window_mode(mode: &str) -> AppResult<OverlayWindowMode> { serde_json::from_value(serde_json::Value::String(mode.to_string())).map_err(|_| AppError::Validation(format!("不支持的悬浮窗模式：{mode}"))) }
fn inside(a: &MonitorArea, x: f64, y: f64) -> bool { (a.x..a.x + a.width).contains(&x) && (a.y..a.y + a.height).contains(&y) }
pub(crate) fn clamp_overlay_position(x: f64, y: f64, w: f64, h: f64, ms: &MS) -> (f64, f64) {
    let d = |a: &MonitorArea| { let dx = (a.x - x).max(x - a.x - a.width).max(0.0); let dy = (a.y - y).max(y - a.y - a.height).max(0.0); dx * dx + dy * dy };
    let near = ms.iter().min_by(|a, b| d(a).total_cmp(&d(b)));
    let Some(a) = ms.iter().find(|a| inside(a, x, y)).or(near) else { return (x, y); };
    let (w, h, aw, ah) = (w.max(0.0), h.max(0.0), a.width.max(0.0), a.height.max(0.0));
    let (vw, vh) = (VIS_W.min(w).min(aw), VIS_H.min(h).min(ah));
    let (min_x, min_y) = (a.x - (w - vw), a.y - (h - vh));
    (x.clamp(min_x, (a.x + aw - vw).max(min_x)), y.clamp(min_y, (a.y + ah - vh).max(min_y)))
}
fn marea(m: &Monitor) -> Option<MonitorArea> {
    let s = m.scale_factor();
    if s <= 0.0 { return None; }
    let a = m.work_area();
    Some(MonitorArea { x: a.position.x as f64 / s, y: a.position.y as f64 / s, width: a.size.width as f64 / s, height: a.size.height as f64 / s })
}
fn monitor_info(m: &Monitor) -> Option<(MonitorArea, String)> { marea(m).map(|a| (a, monitor_key(m))) }
fn cursor_monitor<R: Runtime>(app: &AppHandle<R>) -> Option<(MonitorArea, String)> {
    let (cursor, monitors) = (app.cursor_position().ok()?, app.available_monitors().ok()?);
    let hit = monitors.iter().find(|m| { let (p, s) = (m.position(), m.size()); (p.x as f64..p.x as f64 + s.width as f64).contains(&cursor.x) && (p.y as f64..p.y as f64 + s.height as f64).contains(&cursor.y) });
    let monitor = match hit { Some(m) => m.clone(), None => app.primary_monitor().ok().flatten()? };
    monitor_info(&monitor)
}
fn primary_monitor_info<R: Runtime>(app: &AppHandle<R>) -> Option<(MonitorArea, String)> { app.primary_monitor().ok().flatten().and_then(|m| monitor_info(&m)) }
/// 依据 `follow_active_monitor` 选择贴靠目标显示器：开启时取光标所在显示器，否则主显示器；都拿不到时回退到另一来源。
fn target_monitor<R: Runtime>(app: &AppHandle<R>, overlay: &OverlaySettings) -> Option<(MonitorArea, String)> {
    if overlay.follow_active_monitor { cursor_monitor(app).or_else(|| primary_monitor_info(app)) } else { primary_monitor_info(app).or_else(|| cursor_monitor(app)) }
}
fn warea(c: Option<Monitor>, p: Option<Monitor>, av: Vec<Monitor>) -> Option<MonitorArea> {
    c.and_then(|m| marea(&m)).or_else(|| p.and_then(|m| marea(&m))).or_else(|| av.iter().find_map(marea))
}
macro_rules! win_area { ($w:expr) => { warea($w.current_monitor().ok().flatten(), $w.primary_monitor().ok().flatten(), $w.available_monitors().unwrap_or_default()) }; }
fn werr(err: tauri::Error) -> AppError { AppError::Io(err.to_string()) }
fn owin<R: Runtime>(app: &AppHandle<R>) -> AppResult<WebviewWindow<R>> { app.get_webview_window(PRIMARY_OVERLAY_LABEL).ok_or(AppError::NotFound("悬浮窗不存在".into())) }
fn overlay_windows<R: Runtime>(app: &AppHandle<R>) -> Vec<WebviewWindow<R>> { [PRIMARY_OVERLAY_LABEL, SECONDARY_OVERLAY_LABEL].iter().filter_map(|label| app.get_webview_window(label)).collect() }
fn monitor_key(m: &Monitor) -> String {
    match m.name() {
        Some(name) if !name.trim().is_empty() => name.clone(),
        _ => { let p = m.position(); format!("monitor-{}-{}", p.x, p.y) }
    }
}
fn overlay_monitor_key<R: Runtime>(win: &WebviewWindow<R>) -> Option<String> { win.current_monitor().ok().flatten().map(|m| monitor_key(&m)) }
pub fn apply_overlay_settings<R: Runtime>(app: &AppHandle<R>, overlay: &OverlaySettings) {
    let Some(win) = app.get_webview_window(PRIMARY_OVERLAY_LABEL) else { return; };
    let (w, h) = (overlay.width as f64, overlay.height as f64);
    let _ = win.set_size(LogicalSize::new(w, h));
    let areas: Vec<_> = win.available_monitors().unwrap_or_default().iter().filter_map(marea).collect();
    let snap_area = (overlay.snap_position != OverlaySnap::None).then(|| target_monitor(app, overlay).map(|(area, _)| area).or_else(|| win_area!(win))).flatten();
    let (x, y) = match snap_area {
        Some(area) => { let (sx, sy) = snap_overlay_position(overlay.snap_position, w, h, area); (sx as f64, sy as f64) }
        None => { let (x, y) = overlay_monitor_key(&win).and_then(|name| overlay.per_monitor_positions.get(&name).copied()).map_or((overlay.x as f64, overlay.y as f64), |p| (p.x as f64, p.y as f64)); clamp_overlay_position(x, y, w, h, &areas) }
    };
    let _ = win.set_position(LogicalPosition::new(x, y));
    let _ = win.set_ignore_cursor_events(overlay.click_through);
    apply_secondary_overlay(app, overlay, w, h, (x.round() as i32, y.round() as i32), snap_area);
}
fn create_secondary_window<R: Runtime>(app: &AppHandle<R>, overlay: &OverlaySettings, w: f64, h: f64, primary: (i32, i32), visible: bool) -> Result<WebviewWindow<R>, tauri::Error> {
    let (x, y) = default_secondary_position(primary, h);
    let win = WebviewWindowBuilder::new(app, SECONDARY_OVERLAY_LABEL, WebviewUrl::App("index.html?mode=secondary".into())).title("Shio Overlay Translation").inner_size(w, h).position(x as f64, y as f64).decorations(false).transparent(true).always_on_top(true).skip_taskbar(true).shadow(false).resizable(true).visible(visible).build()?;
    let _ = win.set_ignore_cursor_events(overlay.click_through);
    Ok(win)
}
fn place_secondary<R: Runtime>(sec: &WebviewWindow<R>, overlay: &OverlaySettings, w: f64, h: f64, primary: (i32, i32), snap_area: Option<MonitorArea>, primary_visible: bool) {
    let _ = sec.set_size(LogicalSize::new(w, h));
    let (sx, sy) = match snap_area {
        Some(area) => secondary_snap_position(overlay.snap_position, primary, w, h, area),
        None => {
            let areas: Vec<_> = sec.available_monitors().unwrap_or_default().iter().filter_map(marea).collect();
            let fallback = default_secondary_position(primary, h);
            let (ox, oy) = overlay_monitor_key(sec).and_then(|name| overlay.secondary_positions.get(&name).copied()).map_or((fallback.0 as f64, fallback.1 as f64), |p| (p.x as f64, p.y as f64));
            let (cx, cy) = clamp_overlay_position(ox, oy, w, h, &areas);
            (cx.round() as i32, cy.round() as i32)
        }
    };
    let _ = sec.set_position(LogicalPosition::new(sx, sy)); let _ = sec.set_ignore_cursor_events(overlay.click_through); let _ = sec.set_always_on_top(true);
    if primary_visible && !sec.is_visible().unwrap_or(false) { let _ = sec.show(); }
}
/// Windows 上在同步命令或事件回调（WebView2 回调线程即主线程）里调用 `WebviewWindowBuilder::build` 会死锁，创建副悬浮窗必须放到独立线程。
fn create_secondary_async<R: Runtime>(app: AppHandle<R>, fallback: OverlaySettings, primary: (i32, i32)) {
    tauri::async_runtime::spawn_blocking(move || {
        let current = app.try_state::<AppState>().map(|st| st.settings.read().unwrap().overlay.clone()).unwrap_or(fallback);
        if current.window_mode != OverlayWindowMode::Split || app.get_webview_window(SECONDARY_OVERLAY_LABEL).is_some() { return; }
        let (w, h) = (current.width as f64, current.height as f64);
        let primary_visible = app.get_webview_window(PRIMARY_OVERLAY_LABEL).and_then(|win| win.is_visible().ok()).unwrap_or(false);
        let win = match create_secondary_window(&app, &current, w, h, primary, primary_visible) { Ok(win) => win, Err(err) => { log::warn!("创建副悬浮窗失败：{err}"); return; } };
        let latest = app.try_state::<AppState>().map(|st| st.settings.read().unwrap().overlay.clone()).unwrap_or(current);
        if latest.window_mode != OverlayWindowMode::Split { let _ = win.destroy(); return; }
        let snap_area = (latest.snap_position != OverlaySnap::None).then(|| target_monitor(&app, &latest).map(|(area, _)| area).or_else(|| win_area!(&win))).flatten();
        place_secondary(&win, &latest, latest.width as f64, latest.height as f64, primary, snap_area, primary_visible);
    });
}
fn apply_secondary_overlay<R: Runtime>(app: &AppHandle<R>, overlay: &OverlaySettings, w: f64, h: f64, primary: (i32, i32), snap_area: Option<MonitorArea>) {
    if overlay.window_mode != OverlayWindowMode::Split {
        if let Some(sec) = app.get_webview_window(SECONDARY_OVERLAY_LABEL) { let _ = sec.destroy(); }
        return;
    }
    if let Some(sec) = app.get_webview_window(SECONDARY_OVERLAY_LABEL) {
        let primary_visible = app.get_webview_window(PRIMARY_OVERLAY_LABEL).and_then(|win| win.is_visible().ok()).unwrap_or(false);
        place_secondary(&sec, overlay, w, h, primary, snap_area, primary_visible);
        return;
    }
    create_secondary_async(app.clone(), overlay.clone(), primary);
}
pub(crate) fn clamp_main_window_size(w: u32, h: u32, a: Option<&MonitorArea>) -> (u32, u32) {
    let (w, h) = (w.clamp(MAIN_MIN_WIDTH, MAIN_MAX_WIDTH), h.clamp(MAIN_MIN_HEIGHT, MAIN_MAX_HEIGHT));
    let Some(a) = a else { return (w, h); };
    (w.min((a.width.floor() as u32).max(MAIN_MIN_WIDTH)), h.min((a.height.floor() as u32).max(MAIN_MIN_HEIGHT)))
}
pub(crate) fn is_clamped_preference(i: (u32, u32), s: (u32, u32), a: Option<&MonitorArea>) -> bool { i == clamp_main_window_size(s.0, s.1, a) }
pub fn apply_main_window_size<R: Runtime>(app: &AppHandle<R>, width: u32, height: u32) {
    let Some(win) = app.get_webview_window("main") else { return; };
    let target = clamp_main_window_size(width, height, win_area!(win).as_ref());
    let state = app.try_state::<AppState>();
    if win.is_maximized().unwrap_or(false) || win.is_minimized().unwrap_or(false) {
        if let Some(st) = state { *st.pending_main_size.lock().unwrap() = Some(target); }
        return;
    }
    if let Some(st) = state { st.pending_main_size.lock().unwrap().take(); }
    let _ = win.set_size(LogicalSize::new(target.0 as f64, target.1 as f64));
}
pub fn adopt_main_window_size<R: Runtime>(app: &AppHandle<R>, state: &AppState) {
    let Some(win) = app.get_webview_window("main") else { return; };
    if win.is_maximized().unwrap_or(false) || win.is_minimized().unwrap_or(false) { return; }
    let Ok(size) = win.inner_size() else { return; };
    let s = { let sf = win.scale_factor().unwrap_or(1.0); if sf > 0.0 { sf } else { 1.0 } };
    let (w, h) = clamp_main_window_size((size.width as f64 / s).round() as u32, (size.height as f64 / s).round() as u32, None);
    let _write = state.settings_write.lock().unwrap();
    let snapshot = {
        let mut g = state.settings.write().unwrap();
        if g.general.main_window_width == w && g.general.main_window_height == h { return; }
        (g.general.main_window_width, g.general.main_window_height) = (w, h);
        drop(g);
        state.settings.read().unwrap().clone()
    };
    if let Err(err) = state.write_settings_file(&snapshot) { log::warn!("同步主窗口尺寸失败：{err}"); }
}
pub(crate) fn logical_overlay_position(pos: PPos, scale: f64) -> (i32, i32) {
    let s = if scale > 0.0 { scale } else { 1.0 };
    ((pos.x as f64 / s).round() as i32, (pos.y as f64 / s).round() as i32)
}
pub(crate) fn merge_live_overlay_position(o: &mut OverlaySettings, pos: Option<PPos>, s: f64) {
    if let Some(pos) = pos { (o.x, o.y) = logical_overlay_position(pos, s); }
}
pub fn merge_live_overlay_window<R: Runtime>(app: &AppHandle<R>, overlay: &mut OverlaySettings) {
    if let Some(win) = app.get_webview_window(PRIMARY_OVERLAY_LABEL) { merge_live_overlay_position(overlay, win.outer_position().ok(), win.scale_factor().unwrap_or(1.0)); }
    if let Some(win) = app.get_webview_window(SECONDARY_OVERLAY_LABEL) {
        if let Ok(pos) = win.outer_position() {
            let (x, y) = logical_overlay_position(pos, win.scale_factor().unwrap_or(1.0));
            if let Some(name) = overlay_monitor_key(&win) { overlay.secondary_positions.insert(name, OverlayPosition { x, y }); }
        }
    }
}
/// 把 `merge_live_overlay_window` 读到的实时位置快照合并进持锁后读到的设置。
pub(crate) fn apply_live_overlay_window(target: &mut OverlaySettings, live: &OverlaySettings) {
    target.x = live.x; target.y = live.y; target.secondary_positions.clone_from(&live.secondary_positions);
}
/// 按窗口标签分派移动事件：`overlay` 持久化主窗口位置（并清除被手动拖动脱离的贴靠状态），`overlay-secondary` 按显示器持久化副窗口位置。
pub fn handle_overlay_moved_labeled<R: Runtime>(app: &AppHandle<R>, state: &AppState, label: &str, pos: PPos, scale: f64) {
    if label == SECONDARY_OVERLAY_LABEL { handle_secondary_moved(app, state, label, pos, scale); } else { handle_overlay_moved(app, state, pos, scale); }
}
pub fn handle_overlay_moved<R: Runtime>(app: &AppHandle<R>, state: &AppState, pos: PPos, scale: f64) {
    let (x, y) = logical_overlay_position(pos, scale);
    let monitor = app.get_webview_window(PRIMARY_OVERLAY_LABEL).and_then(|win| win.current_monitor().ok().flatten());
    let monitor_name = monitor.as_ref().map(monitor_key);
    let generation = {
        let _write = state.settings_write.lock().unwrap();
        let mut s = state.settings.write().unwrap();
        let on_snap_slot = match (s.overlay.snap_position, monitor.as_ref().and_then(marea)) {
            (OverlaySnap::None, _) | (_, None) => true,
            (snap, Some(area)) => { let e = snap_overlay_position(snap, s.overlay.width as f64, s.overlay.height as f64, area); (e.0 - x).abs() <= SNAP_TOLERANCE && (e.1 - y).abs() <= SNAP_TOLERANCE }
        };
        if !on_snap_slot { s.overlay.snap_position = OverlaySnap::None; }
        (s.overlay.x, s.overlay.y) = (x, y);
        if let Some(name) = monitor_name { s.overlay.per_monitor_positions.insert(name, OverlayPosition { x, y }); }
        drop(s);
        state.overlay_move_generation.fetch_add(1, Ordering::SeqCst) + 1
    };
    schedule_overlay_persist(app, generation);
}
fn handle_secondary_moved<R: Runtime>(app: &AppHandle<R>, state: &AppState, label: &str, pos: PPos, scale: f64) {
    let (x, y) = logical_overlay_position(pos, scale);
    let monitor = app.get_webview_window(label).and_then(|win| overlay_monitor_key(&win));
    let generation = {
        let _write = state.settings_write.lock().unwrap();
        let mut s = state.settings.write().unwrap();
        if let Some(name) = monitor { s.overlay.secondary_positions.insert(name, OverlayPosition { x, y }); }
        drop(s);
        state.overlay_move_generation.fetch_add(1, Ordering::SeqCst) + 1
    };
    schedule_overlay_persist(app, generation);
}
fn schedule_overlay_persist<R: Runtime>(app: &AppHandle<R>, generation: u64) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_millis(DEBOUNCE_MS)).await;
        persist_overlay_move(&app.state::<AppState>(), generation);
    });
}
pub(crate) fn persist_overlay_move(state: &AppState, generation: u64) {
    let _write = state.settings_write.lock().unwrap();
    if state.overlay_move_generation.load(Ordering::SeqCst) != generation { return; }
    let snapshot = state.settings.read().unwrap().clone();
    if let Err(err) = state.write_settings_file(&snapshot) { log::warn!("保存悬浮窗位置失败：{err}"); }
}
pub(crate) fn clamp_overlay_size(w: u32, h: u32) -> (u32, u32) { (w.clamp(320, 2400), h.clamp(120, 1200)) }
/// 按窗口标签分派尺寸事件：副悬浮窗跟随主悬浮窗尺寸设置，不允许单独改变。
pub fn handle_overlay_resized_labeled<R: Runtime>(window: &Window<R>, label: &str, size: PhysicalSize<u32>, scale_factor: f64) {
    if label != SECONDARY_OVERLAY_LABEL { handle_overlay_resized(window, size, scale_factor); return; }
    let Some(state) = window.try_state::<AppState>() else { return; };
    let (tw, th) = { let o = state.settings.read().unwrap().overlay.clone(); clamp_overlay_size(o.width, o.height) };
    let s = if scale_factor > 0.0 { scale_factor } else { 1.0 };
    if ((size.width as f64 / s).round() as u32, (size.height as f64 / s).round() as u32) != (tw, th) { let _ = window.set_size(LogicalSize::new(tw as f64, th as f64)); }
}
pub fn handle_overlay_resized<R: Runtime>(window: &Window<R>, size: PhysicalSize<u32>, scale_factor: f64) {
    let Some(state) = window.try_state::<AppState>() else { return; };
    let s = if scale_factor > 0.0 { scale_factor } else { 1.0 };
    let ((w, h), app) = (clamp_overlay_size((size.width as f64 / s).round() as u32, (size.height as f64 / s).round() as u32), window.app_handle().clone());
    let generation = {
        let _write = state.settings_write.lock().unwrap();
        let mut settings = state.settings.write().unwrap();
        if (settings.overlay.width, settings.overlay.height) == (w, h) { return; }
        (settings.overlay.width, settings.overlay.height) = (w, h);
        state.overlay_resize_generation.fetch_add(1, Ordering::SeqCst) + 1
    };
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_millis(DEBOUNCE_MS)).await;
        let st = app.state::<AppState>(); let _write = st.settings_write.lock().unwrap();
        if st.overlay_resize_generation.load(Ordering::SeqCst) != generation { return; }
        let snapshot = st.settings.read().unwrap().clone();
        match st.write_settings_file(&snapshot) { Ok(()) => emit_changed(&app, &secrets::redact(&snapshot)), Err(err) => log::warn!("保存悬浮窗尺寸失败：{err}") }
    });
}
pub fn handle_main_resized<R: Runtime>(window: &Window<R>, size: PhysicalSize<u32>, scale_factor: f64) {
    if window.is_maximized().unwrap_or(false) || window.is_minimized().unwrap_or(false) { return; }
    let Some(state) = window.try_state::<AppState>() else { return; };
    if let Some((w, h)) = state.pending_main_size.lock().unwrap().take() { let _ = window.set_size(LogicalSize::new(w as f64, h as f64)); return; }
    let (area, s) = (win_area!(window), if scale_factor > 0.0 { scale_factor } else { 1.0 });
    let ((w, h), app) = (clamp_main_window_size((size.width as f64 / s).round() as u32, (size.height as f64 / s).round() as u32, None), window.app_handle().clone());
    let generation = {
        let _write = state.settings_write.lock().unwrap();
        let snap = state.settings.read().unwrap().clone();
        let stored = (snap.general.main_window_width, snap.general.main_window_height);
        if (w, h) == stored || is_clamped_preference((w, h), stored, area.as_ref()) { return; }
        { let mut g = state.settings.write().unwrap(); (g.general.main_window_width, g.general.main_window_height) = (w, h); }
        state.main_resize_generation.fetch_add(1, Ordering::SeqCst) + 1
    };
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_millis(DEBOUNCE_MS)).await;
        if let Some(snapshot) = persist_main_resize(&app.state::<AppState>(), generation) { emit_changed(&app, &snapshot); }
    });
}
pub(crate) fn persist_main_resize(state: &AppState, generation: u64) -> Option<Settings> {
    let _write = state.settings_write.lock().unwrap();
    if state.main_resize_generation.load(Ordering::SeqCst) != generation { return None; }
    let snapshot = state.settings.read().unwrap().clone();
    match state.write_settings_file(&snapshot) { Ok(()) => Some(secrets::redact(&snapshot)), Err(err) => { log::warn!("保存主窗口尺寸失败：{err}"); None } }
}
fn upd<R: Runtime>(a: &AppHandle<R>, s: &AppState, f: impl FnOnce(&mut OS)) -> AppResult<Settings> {
    let mut settings = s.settings.read().unwrap().clone();
    f(&mut settings.overlay);
    let saved = persist_settings_emit(a, s, settings)?; apply_overlay_settings(a, &saved.overlay);
    Ok(saved)
}
fn save_overlay<R: Runtime>(a: &AppHandle<R>, s: &AppState, f: impl FnOnce(&mut OS)) -> AppResult<Settings> {
    let (_, saved) = s.update_settings(|current| { let mut next = current.clone(); f(&mut next.overlay); Ok(next) })?;
    apply_overlay_settings(a, &saved.overlay);
    emit_changed(a, &secrets::redact(&saved));
    Ok(saved)
}
fn toggle_flag<R: Runtime>(app: &AppHandle<R>, get: impl FnOnce(&OS) -> bool, set: impl FnOnce(&mut OS, bool)) -> AppResult<Settings> {
    let state = app.state::<AppState>();
    let next = !get(&state.settings.read().unwrap().overlay);
    upd(app, &state, |o| set(o, next))
}
pub fn toggle_overlay_click_through<R: Runtime>(app: &AppHandle<R>) -> AppResult<Settings> { toggle_flag(app, |o| o.click_through, |o, v| o.click_through = v) }
pub fn toggle_overlay_locked<R: Runtime>(app: &AppHandle<R>) -> AppResult<Settings> { toggle_flag(app, |o| o.locked, |o, v| o.locked = v) }
pub(crate) fn toggle_overlay_original_generic<R: Runtime>(app: &AppHandle<R>) -> AppResult<Settings> { toggle_flag(app, |o| o.show_original, |o, v| o.show_original = v) }
pub(crate) fn toggle_overlay_translation_generic<R: Runtime>(app: &AppHandle<R>) -> AppResult<Settings> { toggle_flag(app, |o| o.show_translation, |o, v| o.show_translation = v) }
#[tauri::command] pub fn toggle_overlay_show_original(app: H) -> Res<Settings> { let saved = toggle_overlay_original_generic(&app)?; crate::tray::refresh(&app); Ok(saved) }
#[tauri::command] pub fn toggle_overlay_show_translation(app: H) -> Res<Settings> { let saved = toggle_overlay_translation_generic(&app)?; crate::tray::refresh(&app); Ok(saved) }
pub(crate) fn overlay_visible_generic<R: Runtime>(app: &AppHandle<R>) -> AppResult<bool> { owin(app)?.is_visible().map_err(werr) }
fn emit_overlay_visibility<R: Runtime>(app: &AppHandle<R>) { let _ = app.emit(EVENT_OVERLAY_VISIBILITY, overlay_visible_generic(app).unwrap_or(false)); }
pub fn show_overlay_generic<R: Runtime>(app: &AppHandle<R>) -> Res<()> {
    owin(app)?.show().map_err(werr)?;
    if let Some(sec) = app.get_webview_window(SECONDARY_OVERLAY_LABEL) { let _ = sec.show(); }
    emit_overlay_visibility(app);
    Ok(())
}
#[tauri::command] pub fn show_overlay(app: H) -> Res<()> { show_overlay_generic(&app)?; crate::tray::refresh(&app); Ok(()) }
pub fn hide_overlay_generic<R: Runtime>(app: &AppHandle<R>) -> Res<()> {
    owin(app)?.hide().map_err(werr)?;
    if let Some(sec) = app.get_webview_window(SECONDARY_OVERLAY_LABEL) { let _ = sec.hide(); }
    emit_overlay_visibility(app);
    Ok(())
}
#[tauri::command] pub fn hide_overlay(app: H) -> Res<()> { hide_overlay_generic(&app)?; crate::tray::refresh(&app); Ok(()) }
pub fn toggle_overlay_generic<R: Runtime>(app: &AppHandle<R>) -> Res<()> {
    let show = !owin(app)?.is_visible().map_err(werr)?;
    for w in overlay_windows(app) { let _ = if show { w.show() } else { w.hide() }; }
    emit_overlay_visibility(app);
    Ok(())
}
#[tauri::command] pub fn toggle_overlay(app: H) -> Res<()> { toggle_overlay_generic(&app)?; crate::tray::refresh(&app); Ok(()) }
#[tauri::command] pub fn get_overlay_visible(app: H) -> Res<bool> { overlay_visible_generic(&app) }
pub fn show_main_window_generic<R: Runtime>(app: &AppHandle<R>) -> Res<()> {
    let win = app.get_webview_window("main").ok_or_else(|| AppError::NotFound("主窗口不存在".into()))?;
    win.show().map_err(werr)?;
    win.set_focus().map_err(werr)
}
#[tauri::command] pub fn show_main_window(app: H) -> Res<()> { show_main_window_generic(&app) }
/// 打开主窗口并跳转到「设置 → 悬浮窗」。
pub(crate) fn open_overlay_settings_generic<R: Runtime>(app: &AppHandle<R>) -> Res<()> {
    show_main_window_generic(app)?;
    app.emit(EVENT_NAVIGATE, NavigatePayload { page: "settings".into(), section: Some("overlay".into()) }).map_err(werr)?;
    Ok(())
}
#[tauri::command] pub fn open_overlay_settings(app: H) -> Res<()> { open_overlay_settings_generic(&app) }
#[tauri::command] pub fn set_overlay_click_through(app: H, state: St<'_>, enabled: bool) -> Res<Settings> { let saved = upd(&app, &state, |o| o.click_through = enabled)?; crate::tray::refresh(&app); Ok(saved) }
#[tauri::command] pub fn reset_overlay_position(app: H, state: St<'_>) -> Res<Settings> {
    let saved = upd(&app, &state, |o| { o.per_monitor_positions.clear(); o.secondary_positions.clear(); o.snap_position = OverlaySnap::None; (o.x, o.y) = (POS, POS); })?;
    crate::tray::refresh(&app); Ok(saved)
}
#[tauri::command] pub fn snap_overlay(app: H, state: St<'_>, slot: Str) -> Res<()> {
    let snap = parse_snap(&slot)?;
    let overlay = state.settings.read().unwrap().overlay.clone();
    let (w, h) = (overlay.width as f64, overlay.height as f64);
    let Some((area, monitor_name)) = target_monitor(&app, &overlay) else { return Err(AppError::NotFound("未找到可用显示器".into())); };
    let primary = snap_overlay_position(snap, w, h, area);
    let secondary = (snap != OverlaySnap::None && overlay.window_mode == OverlayWindowMode::Split).then(|| secondary_snap_position(snap, primary, w, h, area));
    save_overlay(&app, &state, |o| {
        o.snap_position = snap;
        if snap != OverlaySnap::None {
            (o.x, o.y) = primary;
            o.per_monitor_positions.insert(monitor_name.clone(), OverlayPosition { x: primary.0, y: primary.1 });
            if let Some((sx, sy)) = secondary { o.secondary_positions.insert(monitor_name.clone(), OverlayPosition { x: sx, y: sy }); }
        }
    })?;
    Ok(())
}
#[tauri::command] pub fn set_overlay_window_mode(app: H, state: St<'_>, mode: Str) -> Res<()> {
    let mode = parse_window_mode(&mode)?;
    save_overlay(&app, &state, |o| o.window_mode = mode)?;
    Ok(())
}
pub fn set_overlay_pin_inner<R: Runtime>(app: &AppHandle<R>, state: &AppState, segment_id: Option<i64>) -> AppResult<Option<SubtitleSegment>> {
    let segment = match segment_id { Some(id) if id >= 0 => state.history.segment(id).ok(), _ => None };
    *state.pinned_segment.lock().unwrap() = segment.clone();
    if let Err(err) = app.emit(EVENT_OVERLAY_PIN, OverlayPinPayload { segment: segment.clone() }) { log::warn!("发送固定字幕事件失败：{err}"); }
    Ok(segment)
}
#[tauri::command] pub fn set_overlay_pin(app: H, state: St<'_>, segment_id: Option<i64>) -> Res<Option<SubtitleSegment>> { set_overlay_pin_inner(&app, &state, segment_id) }
#[tauri::command] pub fn get_overlay_pin(state: St<'_>) -> Res<Option<SubtitleSegment>> { Ok(state.pinned_segment.lock().unwrap().clone()) }
#[tauri::command] pub fn get_web_overlay_info(state: St<'_>) -> Res<WebOverlayInfo> { Ok(crate::web_overlay::info(&state)) }

#[cfg(test)]
mod tests {
    use super::*;
    fn area(x: f64, y: f64, width: f64, height: f64) -> MonitorArea { MonitorArea { x, y, width, height } }
    #[test]
    fn parses_slots_modes_and_snaps_positions() {
        for (raw, expected) in [("none", OverlaySnap::None), ("top-center", OverlaySnap::TopCenter), ("bottom-center", OverlaySnap::BottomCenter), ("top-left", OverlaySnap::TopLeft), ("top-right", OverlaySnap::TopRight), ("bottom-left", OverlaySnap::BottomLeft), ("bottom-right", OverlaySnap::BottomRight)] {
            assert_eq!(parse_snap(raw).unwrap(), expected);
        }
        for bad in ["center", ""] { assert!(matches!(parse_snap(bad), Err(AppError::Validation(_)))); }
        assert_eq!((parse_window_mode("single").unwrap(), parse_window_mode("split").unwrap()), (OverlayWindowMode::Single, OverlayWindowMode::Split));
        assert!(matches!(parse_window_mode("dual"), Err(AppError::Validation(_))));
        let a = area(0.0, 0.0, 1920.0, 1040.0);
        for (snap, expected) in [(OverlaySnap::TopLeft, (24, 24)), (OverlaySnap::TopCenter, (580, 24)), (OverlaySnap::TopRight, (1136, 24)), (OverlaySnap::BottomLeft, (24, 756)), (OverlaySnap::BottomCenter, (580, 756)), (OverlaySnap::BottomRight, (1136, 756)), (OverlaySnap::None, (24, 24))] {
            assert_eq!(snap_overlay_position(snap, 760.0, 260.0, a), expected);
        }
        let left = area(-1920.0, -200.0, 1920.0, 1040.0);
        assert_eq!((snap_overlay_position(OverlaySnap::BottomLeft, 760.0, 260.0, left), snap_overlay_position(OverlaySnap::TopRight, 760.0, 260.0, left), snap_overlay_position(OverlaySnap::BottomRight, 760.0, 260.0, left)), ((-1896, 556), (-784, -176), (-784, 556)));
        let tiny = area(0.0, 0.0, 500.0, 200.0);
        assert_eq!((snap_overlay_position(OverlaySnap::BottomRight, 760.0, 260.0, tiny), snap_overlay_position(OverlaySnap::TopLeft, 760.0, 260.0, tiny)), ((24, 24), (24, 24)));
        let (top, bottom, top_left, bottom_right) = (snap_overlay_position(OverlaySnap::TopCenter, 760.0, 260.0, a), snap_overlay_position(OverlaySnap::BottomCenter, 760.0, 260.0, a), snap_overlay_position(OverlaySnap::TopLeft, 760.0, 260.0, a), snap_overlay_position(OverlaySnap::BottomRight, 760.0, 260.0, a));
        assert_eq!((secondary_snap_position(OverlaySnap::TopCenter, top, 760.0, 260.0, a), secondary_snap_position(OverlaySnap::BottomCenter, bottom, 760.0, 260.0, a), secondary_snap_position(OverlaySnap::TopLeft, top_left, 760.0, 260.0, a), secondary_snap_position(OverlaySnap::BottomRight, bottom_right, 760.0, 260.0, a)), ((580, 296), (580, 484), (24, 296), (1136, 484)));
        let short = area(0.0, 0.0, 1920.0, 560.0); let (_, flipped) = secondary_snap_position(OverlaySnap::TopCenter, snap_overlay_position(OverlaySnap::TopCenter, 760.0, 260.0, short), 760.0, 260.0, short); assert_eq!(flipped, 24);
        let b = snap_overlay_position(OverlaySnap::BottomCenter, 760.0, 260.0, short); assert_eq!((b.1, secondary_snap_position(OverlaySnap::BottomCenter, b, 760.0, 260.0, short).1), (276, 276));
        assert_eq!((default_secondary_position((100, 200), 260.0), logical_overlay_position(PhysicalPosition::new(300, 150), 1.5), logical_overlay_position(PhysicalPosition::new(300, 150), 1.0), logical_overlay_position(PhysicalPosition::new(10, 20), 0.0)), ((100, 472), (200, 100), (300, 150), (10, 20)));
    }
    #[test]
    fn clamps_overlay_positions_inside_work_areas() {
        let single = [area(0.0, 0.0, 1920.0, 1040.0)]; assert_eq!((clamp_overlay_position(300.0, 200.0, 760.0, 260.0, &single), clamp_overlay_position(5000.0, 5000.0, 760.0, 260.0, &single), clamp_overlay_position(-5000.0, -5000.0, 760.0, 260.0, &single)), ((300.0, 200.0), (1840.0, 1000.0), (-680.0, -220.0)));
        let monitors = [area(-1920.0, 0.0, 1920.0, 1040.0), area(0.0, 0.0, 1920.0, 1040.0), area(1920.0, 0.0, 2560.0, 1400.0)];
        assert_eq!((clamp_overlay_position(2500.0, 500.0, 760.0, 260.0, &monitors), clamp_overlay_position(9999.0, 9999.0, 760.0, 260.0, &monitors), clamp_overlay_position(-1500.0, 100.0, 760.0, 260.0, &monitors), clamp_overlay_position(2000.0, -500.0, 760.0, 260.0, &monitors)), ((2500.0, 500.0), (4400.0, 1360.0), (-1500.0, 100.0), (2000.0, -220.0)));
        assert_eq!(clamp_overlay_position(10.0, 20.0, 760.0, 260.0, &[]), (10.0, 20.0));
        let small = [area(0.0, 0.0, 600.0, 200.0)]; assert_eq!(clamp_overlay_position(400.0, 100.0, 760.0, 260.0, &small), (400.0, 100.0));
        assert!(clamp_overlay_position(5000.0, 0.0, 760.0, 260.0, &small).0 <= 520.0 + 1e-6 && clamp_overlay_position(0.0, 5000.0, 760.0, 260.0, &small).1 <= 160.0 + 1e-6);
    }

    use crate::domain::subtitle::NewSegment;
    use tauri::test::MockRuntime;
    use tauri::{WebviewUrl, WebviewWindowBuilder};
    fn mock_app_with_state() -> (tempfile::TempDir, tauri::App<MockRuntime>) {
        let dir = tempfile::tempdir().unwrap();
        let state = AppState::initialize(dir.path().to_path_buf(), std::sync::Arc::new(|_| {})).unwrap();
        let app = tauri::test::mock_app(); app.manage(state); (dir, app)
    }
    fn add_window(app: &tauri::App<MockRuntime>, label: &str) -> WebviewWindow<MockRuntime> {
        WebviewWindowBuilder::new(app, label, WebviewUrl::App("index.html".into())).build().unwrap()
    }
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn generic_overlay_window_operations_with_mock_runtime() {
        let (_dir, app) = mock_app_with_state();
        let st = app.state::<AppState>();
        let main = add_window(&app, "main");
        let overlay_win = add_window(&app, PRIMARY_OVERLAY_LABEL);
        let mut overlay = st.settings.read().unwrap().overlay.clone();
        overlay.click_through = true; overlay.snap_position = OverlaySnap::None; overlay.window_mode = OverlayWindowMode::Single;
        st.settings.write().unwrap().overlay = overlay.clone();
        apply_overlay_settings(app.handle(), &overlay);
        assert!(app.get_webview_window(SECONDARY_OVERLAY_LABEL).is_none());
        overlay.window_mode = OverlayWindowMode::Split; overlay.click_through = false;
        st.settings.write().unwrap().overlay = overlay.clone();
        apply_overlay_settings(app.handle(), &overlay);
        tokio::time::timeout(Duration::from_secs(2), async { loop { if app.get_webview_window(SECONDARY_OVERLAY_LABEL).is_some() { break; } tokio::time::sleep(Duration::from_millis(10)).await; } }).await.expect("副悬浮窗未在超时内创建");
        apply_secondary_overlay(app.handle(), &overlay, 760.0, 260.0, (10, 20), None);
        overlay.window_mode = OverlayWindowMode::Single;
        st.settings.write().unwrap().overlay = overlay.clone();
        apply_overlay_settings(app.handle(), &overlay);
        // 主窗口尺寸
        apply_main_window_size(app.handle(), 5000, 10);
        assert_eq!((st.pending_main_size.lock().unwrap().is_some(), true), (false, true));
        st.pending_main_size.lock().unwrap().replace((800, 500));
        apply_main_window_size(app.handle(), 900, 600);
        assert!(st.pending_main_size.lock().unwrap().is_none());
        adopt_main_window_size(app.handle(), &st);
        let size = { let s = st.settings.read().unwrap(); (s.general.main_window_width, s.general.main_window_height) };
        assert_eq!(size, (720, 480));
        // 窗口位置与尺寸事件
        let mut live = overlay.clone();
        merge_live_overlay_window(app.handle(), &mut live);
        assert_eq!((live.x, live.y), (0, 0));
        let gen_before = st.overlay_move_generation.load(Ordering::SeqCst);
        handle_overlay_moved_labeled(app.handle(), &st, PRIMARY_OVERLAY_LABEL, PhysicalPosition::new(300, 200), 1.5);
        assert_eq!(st.overlay_move_generation.load(Ordering::SeqCst), gen_before + 1);
        let moved = st.settings.read().unwrap().overlay.clone();
        assert_eq!((moved.x, moved.y), (200, 133));
        handle_overlay_moved_labeled(app.handle(), &st, SECONDARY_OVERLAY_LABEL, PhysicalPosition::new(100, 100), 1.0);
        assert_eq!(st.overlay_move_generation.load(Ordering::SeqCst), gen_before + 2);
        persist_overlay_move(&st, st.overlay_move_generation.load(Ordering::SeqCst));
        persist_overlay_move(&st, 0);
        let window = overlay_win.as_ref().window();
        let resize_before = st.overlay_resize_generation.load(Ordering::SeqCst);
        handle_overlay_resized_labeled(&window, PRIMARY_OVERLAY_LABEL, PhysicalSize::new(1000, 500), 1.0);
        assert_eq!(st.overlay_resize_generation.load(Ordering::SeqCst), resize_before + 1);
        assert_eq!({ let s = st.settings.read().unwrap(); (s.overlay.width, s.overlay.height) }, (1000, 500));
        handle_overlay_resized_labeled(&window, PRIMARY_OVERLAY_LABEL, PhysicalSize::new(1000, 500), 1.0);
        handle_overlay_resized_labeled(&window, SECONDARY_OVERLAY_LABEL, PhysicalSize::new(10, 10), 1.0);
        handle_overlay_resized_labeled(&window, SECONDARY_OVERLAY_LABEL, PhysicalSize::new(1000, 500), 0.0);
        let main_window = main.as_ref().window();
        let main_before = st.main_resize_generation.load(Ordering::SeqCst);
        handle_main_resized(&main_window, PhysicalSize::new(1000, 600), 1.0);
        assert_eq!(st.main_resize_generation.load(Ordering::SeqCst), main_before + 1);
        assert_eq!({ let s = st.settings.read().unwrap(); (s.general.main_window_width, s.general.main_window_height) }, (1000, 600));
        handle_main_resized(&main_window, PhysicalSize::new(1000, 600), 1.0);
        let pending = st.pending_main_size.lock().unwrap().take();
        let _ = pending;
        let persisted = persist_main_resize(&st, st.main_resize_generation.load(Ordering::SeqCst));
        assert!(persisted.is_some());
        assert!(persist_main_resize(&st, 0).is_none());
        tokio::time::sleep(Duration::from_millis(380)).await;
        // 显示/隐藏/切换
        show_overlay_generic(app.handle()).unwrap();
        assert!(overlay_visible_generic(app.handle()).is_ok());
        hide_overlay_generic(app.handle()).unwrap();
        toggle_overlay_generic(app.handle()).unwrap();
        show_main_window_generic(app.handle()).unwrap();
        open_overlay_settings_generic(app.handle()).unwrap();
        // 固定字幕与状态命令
        let session = st.history.create_session("en", "zh-CN").unwrap();
        let segment_id = st.history.add_segment(session, NewSegment { ts_ms: 1_000, original: "hello", translated: Some("你好"), translated_secondary: None, detected_lang: Some("en"), target_lang: Some("zh-CN"), speaker: None, duration_ms: 500, latency_ms: 10, translated_extra: &[], edited: false, translation_skipped: false, asr_ms: 0, translate_ms: 0 }).unwrap();
        assert_eq!(set_overlay_pin_inner(app.handle(), &st, Some(segment_id)).unwrap().unwrap().id, segment_id);
        assert!(get_overlay_pin(st.clone()).unwrap().is_some());
        assert!(set_overlay_pin_inner(app.handle(), &st, Some(-1)).unwrap().is_none());
        assert!(get_overlay_pin(st.clone()).unwrap().is_none());
        let info = get_web_overlay_info(st.clone()).unwrap();
        assert!(info.url.contains("/overlay?token="));
        // 切换开关与保存
        assert!(toggle_overlay_click_through(app.handle()).unwrap().overlay.click_through);
        assert!(toggle_overlay_locked(app.handle()).unwrap().overlay.locked);
        let saved = upd(app.handle(), &st, |o| { o.x = 111; o.y = 222; o.per_monitor_positions.clear(); }).unwrap();
        assert_eq!((saved.overlay.x, saved.overlay.y), (111, 222));
        let saved = save_overlay(app.handle(), &st, |o| o.window_mode = OverlayWindowMode::Split).unwrap();
        assert_eq!(saved.overlay.window_mode, OverlayWindowMode::Split);
        assert_eq!(set_overlay_pin_inner(app.handle(), &st, None).unwrap(), None);
        assert!(saved.overlay.window_mode == OverlayWindowMode::Split);
        // 缺少窗口时的安全返回
        let (_dir2, empty_app) = mock_app_with_state();
        assert!(show_overlay_generic(empty_app.handle()).is_err());
        assert!(hide_overlay_generic(empty_app.handle()).is_err());
        assert!(toggle_overlay_generic(empty_app.handle()).is_err());
        assert!(overlay_visible_generic(empty_app.handle()).is_err());
        assert!(show_main_window_generic(empty_app.handle()).is_err());
        assert!(open_overlay_settings_generic(empty_app.handle()).is_err());
        apply_overlay_settings(empty_app.handle(), &overlay);
        apply_main_window_size(empty_app.handle(), 800, 600);
        let empty_state = empty_app.state::<AppState>();
        adopt_main_window_size(empty_app.handle(), &empty_state);
        let mut untouched = overlay.clone();
        merge_live_overlay_window(empty_app.handle(), &mut untouched);
        let win = add_window(&empty_app, "other");
        let other_window = win.as_ref().window();
        handle_overlay_resized(&other_window, PhysicalSize::new(100, 100), 1.0);
        handle_main_resized(&other_window, PhysicalSize::new(100, 100), 1.0);
        handle_overlay_moved_labeled(empty_app.handle(), &empty_state, PRIMARY_OVERLAY_LABEL, PhysicalPosition::new(1, 1), 1.0);
        assert_eq!(clamp_overlay_size(0, 0), (320, 120));
        assert_eq!(clamp_overlay_size(9999, 9999), (2400, 1200));
    }
}

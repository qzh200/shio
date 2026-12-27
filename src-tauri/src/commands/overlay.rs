use super::settings::{emit_changed, persist_settings};
use crate::domain::error::{AppError, AppResult};
use crate::domain::settings::{OverlayPosition, OverlaySettings, OverlaySnap, OverlayWindowMode, Settings};
use crate::domain::stats::WebOverlayInfo;
use crate::domain::subtitle::SubtitleSegment;
use crate::frontend_events::{OverlayPinPayload, EVENT_OVERLAY_PIN};
use crate::state::AppState;
use ts_rs::TS;
use crate::storage::history_store::HistoryStore;
use crate::storage::secrets;
use std::sync::atomic::Ordering;
use std::time::Duration;
use tauri::{
    AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, Monitor, PhysicalPosition, PhysicalSize, State, WebviewUrl,
    WebviewWindow, WebviewWindowBuilder, Window,
};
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
const SECONDARY_GAP: f64 = 12.0;
const SNAP_TOLERANCE: i32 = 2;
pub(crate) const PRIMARY_OVERLAY_LABEL: &str = "overlay";
pub(crate) const SECONDARY_OVERLAY_LABEL: &str = "overlay-secondary";
#[derive(Clone, Copy, Debug, PartialEq, Eq, TS)]
#[ts(rename_all = "kebab-case")]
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
/// 纯函数：把贴靠槽位换算为显示器工作区内的左上角逻辑坐标（四周保留 `MARGIN` 边距并夹取到可见范围）。
pub(crate) fn snap_overlay_position(snap: OverlaySnap, w: f64, h: f64, a: MA) -> (i32, i32) {
    let mx = (a.x + a.width - w - MARGIN).max(a.x + MARGIN);
    let my = (a.y + a.height - h - MARGIN).max(a.y + MARGIN);
    let (x, y) = match snap {
        OverlaySnap::None | OverlaySnap::TopLeft => (a.x + MARGIN, a.y + MARGIN),
        OverlaySnap::TopCenter => (a.x + (a.width - w) / 2.0, a.y + MARGIN),
        OverlaySnap::BottomCenter => (a.x + (a.width - w) / 2.0, a.y + a.height - h - MARGIN),
        OverlaySnap::TopRight => (a.x + a.width - w - MARGIN, a.y + MARGIN),
        OverlaySnap::BottomLeft => (a.x + MARGIN, a.y + a.height - h - MARGIN),
        OverlaySnap::BottomRight => (a.x + a.width - w - MARGIN, a.y + a.height - h - MARGIN),
    };
    let x = x.clamp(a.x + MARGIN, mx).round() as i32;
    let y = y.clamp(a.y + MARGIN, my).round() as i32;
    (x, y)
}
/// 纯函数：分屏模式下副悬浮窗的贴靠位置——优先与主悬浮窗相邻（顶部槽位放下方，底部槽位放上方），放不下时换边并夹取。
pub(crate) fn secondary_snap_position(snap: OverlaySnap, primary: (i32, i32), w: f64, h: f64, a: MA) -> (i32, i32) {
    let (px, py) = (primary.0 as f64, primary.1 as f64);
    let top = a.y + MARGIN;
    let bottom = (a.y + a.height - h - MARGIN).max(top);
    let below = py + h + SECONDARY_GAP;
    let above = py - h - SECONDARY_GAP;
    let prefer_below = !matches!(snap, OverlaySnap::BottomCenter | OverlaySnap::BottomLeft | OverlaySnap::BottomRight);
    let (first, fallback) = if prefer_below { (below, above) } else { (above, below) };
    let y = if (top..=bottom).contains(&first) { first } else { fallback };
    let y = y.clamp(top, bottom);
    let min_x = a.x + MARGIN;
    let max_x = (a.x + a.width - w - MARGIN).max(min_x);
    let x = px.clamp(min_x, max_x);
    (x.round() as i32, y.round() as i32)
}
fn default_secondary_position(primary: (i32, i32), h: f64) -> (i32, i32) {
    (primary.0, primary.1 + h.round() as i32 + SECONDARY_GAP as i32)
}
pub(crate) fn preset_overlay_position(p: OverlayPreset, w: f64, h: f64, a: MA) -> (i32, i32) {
    let snap = match p {
        OverlayPreset::TopCenter => OverlaySnap::TopCenter,
        OverlayPreset::BottomCenter => OverlaySnap::BottomCenter,
        OverlayPreset::TopRight => OverlaySnap::TopRight,
    };
    snap_overlay_position(snap, w, h, a)
}
fn parse_snap(slot: &str) -> AppResult<OverlaySnap> {
    serde_json::from_value(serde_json::Value::String(slot.to_string()))
        .map_err(|_| AppError::Validation(format!("不支持的贴靠位置：{slot}")))
}
fn parse_window_mode(mode: &str) -> AppResult<OverlayWindowMode> {
    serde_json::from_value(serde_json::Value::String(mode.to_string()))
        .map_err(|_| AppError::Validation(format!("不支持的悬浮窗模式：{mode}")))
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
fn monitor_info(m: &Monitor) -> Option<(MonitorArea, String)> {
    marea(m).map(|a| (a, monitor_key(m)))
}
fn cursor_monitor(app: &AppHandle) -> Option<(MonitorArea, String)> {
    let cursor = app.cursor_position().ok()?;
    let monitors = app.available_monitors().ok()?;
    let hit = monitors.iter().find(|m| {
        let p = m.position();
        let s = m.size();
        let (left, top) = (p.x as f64, p.y as f64);
        (left..left + s.width as f64).contains(&cursor.x) && (top..top + s.height as f64).contains(&cursor.y)
    });
    let monitor = match hit {
        Some(m) => m.clone(),
        None => app.primary_monitor().ok().flatten()?,
    };
    monitor_info(&monitor)
}
fn primary_monitor_info(app: &AppHandle) -> Option<(MonitorArea, String)> {
    app.primary_monitor().ok().flatten().and_then(|m| monitor_info(&m))
}
/// 依据 `follow_active_monitor` 选择贴靠目标显示器：开启时取光标所在显示器，否则主显示器；都拿不到时回退到另一来源。
fn target_monitor(app: &AppHandle, overlay: &OverlaySettings) -> Option<(MonitorArea, String)> {
    if overlay.follow_active_monitor {
        cursor_monitor(app).or_else(|| primary_monitor_info(app))
    } else {
        primary_monitor_info(app).or_else(|| cursor_monitor(app))
    }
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
    app.get_webview_window(PRIMARY_OVERLAY_LABEL).ok_or(AppError::NotFound("悬浮窗不存在".into()))
}
fn overlay_windows(app: &AppHandle) -> Vec<WebviewWindow> {
    [PRIMARY_OVERLAY_LABEL, SECONDARY_OVERLAY_LABEL].iter().filter_map(|label| app.get_webview_window(label)).collect()
}
/// 显示所有悬浮窗（主窗口与分屏副窗口），供启动会话等主窗口之外的调用方复用。
pub fn show_all_overlay_windows(app: &AppHandle) {
    for win in overlay_windows(app) {
        let _ = win.show();
    }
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
    let Some(win) = app.get_webview_window(PRIMARY_OVERLAY_LABEL) else {
        return;
    };
    let (w, h) = (overlay.width as f64, overlay.height as f64);
    let _ = win.set_size(LogicalSize::new(w, h));
    let ms = win.available_monitors().unwrap_or_default();
    let areas: Vec<_> = ms.iter().filter_map(marea).collect();
    let snap_area = if overlay.snap_position != OverlaySnap::None {
        target_monitor(app, overlay).map(|(area, _)| area).or_else(|| win_area!(win))
    } else {
        None
    };
    let (x, y) = match snap_area {
        Some(area) => {
            let (sx, sy) = snap_overlay_position(overlay.snap_position, w, h, area);
            (sx as f64, sy as f64)
        }
        None => {
            let saved = overlay_monitor_key(&win).and_then(|name| overlay.per_monitor_positions.get(&name).copied());
            let (ox, oy) = saved.map_or((overlay.x as f64, overlay.y as f64), |p| (p.x as f64, p.y as f64));
            clamp_overlay_position(ox, oy, w, h, &areas)
        }
    };
    let _ = win.set_position(LogicalPosition::new(x, y));
    let _ = win.set_ignore_cursor_events(overlay.click_through);
    apply_secondary_overlay(app, overlay, w, h, (x.round() as i32, y.round() as i32), snap_area);
}
fn create_secondary_window(
    app: &AppHandle,
    overlay: &OverlaySettings,
    w: f64,
    h: f64,
    primary: (i32, i32),
    visible: bool,
) -> Result<WebviewWindow, tauri::Error> {
    let (x, y) = default_secondary_position(primary, h);
    let win = WebviewWindowBuilder::new(app, SECONDARY_OVERLAY_LABEL, WebviewUrl::App("index.html?mode=secondary".into()))
        .title("Shio Overlay Translation")
        .inner_size(w, h)
        .position(x as f64, y as f64)
        .decorations(false)
        .transparent(true)
        .always_on_top(true)
        .skip_taskbar(true)
        .shadow(false)
        .resizable(true)
        .visible(visible)
        .build()?;
    let _ = win.set_ignore_cursor_events(overlay.click_through);
    Ok(win)
}
fn apply_secondary_overlay(app: &AppHandle, overlay: &OverlaySettings, w: f64, h: f64, primary: (i32, i32), snap_area: Option<MonitorArea>) {
    if overlay.window_mode != OverlayWindowMode::Split {
        if let Some(sec) = app.get_webview_window(SECONDARY_OVERLAY_LABEL) {
            let _ = sec.destroy();
        }
        return;
    }
    let primary_visible = app
        .get_webview_window(PRIMARY_OVERLAY_LABEL)
        .and_then(|win| win.is_visible().ok())
        .unwrap_or(false);
    let sec = match app.get_webview_window(SECONDARY_OVERLAY_LABEL) {
        Some(win) => win,
        None => match create_secondary_window(app, overlay, w, h, primary, primary_visible) {
            Ok(win) => win,
            Err(err) => {
                log::warn!("创建副悬浮窗失败：{err}");
                return;
            }
        },
    };
    let _ = sec.set_size(LogicalSize::new(w, h));
    let (sx, sy) = match snap_area {
        Some(area) => secondary_snap_position(overlay.snap_position, primary, w, h, area),
        None => {
            let areas: Vec<_> = sec.available_monitors().unwrap_or_default().iter().filter_map(marea).collect();
            let saved = overlay_monitor_key(&sec).and_then(|name| overlay.secondary_positions.get(&name).copied());
            let fallback = default_secondary_position(primary, h);
            let (ox, oy) = saved.map_or((fallback.0 as f64, fallback.1 as f64), |p| (p.x as f64, p.y as f64));
            let (cx, cy) = clamp_overlay_position(ox, oy, w, h, &areas);
            (cx.round() as i32, cy.round() as i32)
        }
    };
    let _ = sec.set_position(LogicalPosition::new(sx, sy));
    let _ = sec.set_ignore_cursor_events(overlay.click_through);
    let _ = sec.set_always_on_top(true);
    if primary_visible && !sec.is_visible().unwrap_or(false) {
        let _ = sec.show();
    }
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
    if let Some(win) = app.get_webview_window(PRIMARY_OVERLAY_LABEL) {
        let s = win.scale_factor().unwrap_or(1.0);
        merge_live_overlay_position(overlay, win.outer_position().ok(), s);
    }
    if let Some(win) = app.get_webview_window(SECONDARY_OVERLAY_LABEL) {
        let s = win.scale_factor().unwrap_or(1.0);
        if let Ok(pos) = win.outer_position() {
            let (x, y) = logical_overlay_position(pos, s);
            if let Some(name) = overlay_monitor_key(&win) {
                overlay.secondary_positions.insert(name, OverlayPosition { x, y });
            }
        }
    }
}
/// 按窗口标签分派移动事件：`overlay` 持久化主窗口位置（并清除被手动拖动脱离的贴靠状态），`overlay-secondary` 按显示器持久化副窗口位置。
pub fn handle_overlay_moved_labeled(app: &AppHandle, state: &AppState, label: &str, pos: PPos, scale: f64) {
    if label == SECONDARY_OVERLAY_LABEL {
        handle_secondary_moved(app, state, label, pos, scale);
    } else {
        handle_overlay_moved(app, state, pos, scale);
    }
}
pub fn handle_overlay_moved(app: &AppHandle, state: &AppState, pos: PPos, scale: f64) {
    let (x, y) = logical_overlay_position(pos, scale);
    let monitor = app.get_webview_window(PRIMARY_OVERLAY_LABEL).and_then(|win| win.current_monitor().ok().flatten());
    let monitor_name = monitor.as_ref().map(monitor_key);
    let generation = {
        let _write = state.settings_write.lock().unwrap();
        let mut s = state.settings.write().unwrap();
        let snap = s.overlay.snap_position;
        let on_snap_slot = match (snap, monitor.as_ref().and_then(marea)) {
            (OverlaySnap::None, _) => true,
            (snap, Some(area)) => {
                let expected = snap_overlay_position(snap, s.overlay.width as f64, s.overlay.height as f64, area);
                (expected.0 - x).abs() <= SNAP_TOLERANCE && (expected.1 - y).abs() <= SNAP_TOLERANCE
            }
            (_, None) => true,
        };
        if !on_snap_slot {
            s.overlay.snap_position = OverlaySnap::None;
        }
        (s.overlay.x, s.overlay.y) = (x, y);
        if let Some(name) = monitor_name {
            s.overlay.per_monitor_positions.insert(name, OverlayPosition { x, y });
        }
        drop(s);
        state.overlay_move_generation.fetch_add(1, Ordering::SeqCst) + 1
    };
    schedule_overlay_persist(app, generation);
}
fn handle_secondary_moved(app: &AppHandle, state: &AppState, label: &str, pos: PPos, scale: f64) {
    let (x, y) = logical_overlay_position(pos, scale);
    let monitor = app.get_webview_window(label).and_then(|win| overlay_monitor_key(&win));
    let generation = {
        let _write = state.settings_write.lock().unwrap();
        let mut s = state.settings.write().unwrap();
        if let Some(name) = monitor {
            s.overlay.secondary_positions.insert(name, OverlayPosition { x, y });
        }
        drop(s);
        state.overlay_move_generation.fetch_add(1, Ordering::SeqCst) + 1
    };
    schedule_overlay_persist(app, generation);
}
fn schedule_overlay_persist(app: &AppHandle, generation: u64) {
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
/// 按窗口标签分派尺寸事件：副悬浮窗跟随主悬浮窗尺寸设置，不允许单独改变。
pub fn handle_overlay_resized_labeled(window: &Window, label: &str, size: PhysicalSize<u32>, scale_factor: f64) {
    if label != SECONDARY_OVERLAY_LABEL {
        handle_overlay_resized(window, size, scale_factor);
        return;
    }
    let Some(state) = window.try_state::<AppState>() else {
        return;
    };
    let (tw, th) = {
        let o = state.settings.read().unwrap().overlay.clone();
        clamp_overlay_size(o.width, o.height)
    };
    let s = if scale_factor > 0.0 { scale_factor } else { 1.0 };
    let w = (size.width as f64 / s).round() as u32;
    let h = (size.height as f64 / s).round() as u32;
    if (w, h) != (tw, th) {
        let _ = window.set_size(LogicalSize::new(tw as f64, th as f64));
    }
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
fn save_overlay(a: &AppHandle, s: &AppState, f: impl FnOnce(&mut OS)) -> AppResult<Settings> {
    let (_, saved) = s.update_settings(|current| {
        let mut next = current.clone();
        f(&mut next.overlay);
        Ok(next)
    })?;
    apply_overlay_settings(a, &saved.overlay);
    emit_changed(a, &secrets::redact(&saved));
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
    let Some(win) = app.get_webview_window(PRIMARY_OVERLAY_LABEL) else {
        return Ok(secrets::redact(&state.settings.read().unwrap()));
    };
    let Some(area) = win_area!(win) else {
        return Ok(secrets::redact(&state.settings.read().unwrap()));
    };
    let (x, y) = preset_overlay_position(preset, w, h, area);
    let monitor = overlay_monitor_key(&win);
    upd(&app, &state, |o| {
        o.snap_position = OverlaySnap::None;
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
    if let Some(sec) = app.get_webview_window(SECONDARY_OVERLAY_LABEL) {
        let _ = sec.show();
    }
    crate::tray::refresh(&app);
    Ok(())
}
#[tauri::command]
pub fn hide_overlay(app: H) -> Res<()> {
    let win = owin(&app)?;
    win.hide().map_err(werr)?;
    if let Some(sec) = app.get_webview_window(SECONDARY_OVERLAY_LABEL) {
        let _ = sec.hide();
    }
    crate::tray::refresh(&app);
    Ok(())
}
#[tauri::command]
pub fn toggle_overlay(app: H) -> Res<()> {
    let win = owin(&app)?;
    let show = !win.is_visible().map_err(werr)?;
    for w in overlay_windows(&app) {
        let _ = if show { w.show() } else { w.hide() };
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
        o.secondary_positions.clear();
        o.snap_position = OverlaySnap::None;
        (o.x, o.y) = (POS, POS);
    })
}
/// 把悬浮窗贴靠到目标显示器的槽位（`follow_active_monitor` 决定取光标所在显示器还是主显示器），并持久化位置与 `snapPosition`。
#[tauri::command]
pub fn snap_overlay(app: H, state: St<'_>, slot: Str) -> Res<()> {
    let snap = parse_snap(&slot)?;
    let overlay = state.settings.read().unwrap().overlay.clone();
    let (w, h) = (overlay.width as f64, overlay.height as f64);
    let Some((area, monitor_name)) = target_monitor(&app, &overlay) else {
        return Err(AppError::NotFound("未找到可用显示器".into()));
    };
    let primary = snap_overlay_position(snap, w, h, area);
    let secondary = (snap != OverlaySnap::None && overlay.window_mode == OverlayWindowMode::Split)
        .then(|| secondary_snap_position(snap, primary, w, h, area));
    save_overlay(&app, &state, |o| {
        o.snap_position = snap;
        if snap != OverlaySnap::None {
            (o.x, o.y) = primary;
            o.per_monitor_positions.insert(monitor_name.clone(), OverlayPosition { x: primary.0, y: primary.1 });
            if let Some((sx, sy)) = secondary {
                o.secondary_positions.insert(monitor_name.clone(), OverlayPosition { x: sx, y: sy });
            }
        }
    })?;
    Ok(())
}
#[tauri::command]
pub fn set_overlay_window_mode(app: H, state: St<'_>, mode: Str) -> Res<()> {
    let mode = parse_window_mode(&mode)?;
    save_overlay(&app, &state, |o| o.window_mode = mode)?;
    Ok(())
}
#[tauri::command]
pub fn set_overlay_pin(app: H, state: St<'_>, segment_id: Option<i64>) -> Res<Option<SubtitleSegment>> {
    let segment = match segment_id {
        Some(id) if id >= 0 => state.history.segment(id).ok(),
        _ => None,
    };
    *state.pinned_segment.lock().unwrap() = segment.clone();
    if let Err(err) = app.emit(EVENT_OVERLAY_PIN, OverlayPinPayload { segment: segment.clone() }) {
        log::warn!("发送固定字幕事件失败：{err}");
    }
    Ok(segment)
}
#[tauri::command]
pub fn get_overlay_pin(state: St<'_>) -> Res<Option<SubtitleSegment>> {
    Ok(state.pinned_segment.lock().unwrap().clone())
}
#[tauri::command]
pub fn get_web_overlay_info(state: St<'_>) -> Res<WebOverlayInfo> {
    Ok(crate::web_overlay::info(&state))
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
    fn snap_parse_accepts_all_slots_and_rejects_unknown() {
        for (raw, expected) in [
            ("none", OverlaySnap::None),
            ("top-center", OverlaySnap::TopCenter),
            ("bottom-center", OverlaySnap::BottomCenter),
            ("top-left", OverlaySnap::TopLeft),
            ("top-right", OverlaySnap::TopRight),
            ("bottom-left", OverlaySnap::BottomLeft),
            ("bottom-right", OverlaySnap::BottomRight),
        ] {
            assert_eq!(parse_snap(raw).unwrap(), expected);
        }
        assert!(matches!(parse_snap("center"), Err(AppError::Validation(_))));
        assert!(matches!(parse_snap(""), Err(AppError::Validation(_))));
    }

    #[test]
    fn window_mode_parse_accepts_single_and_split() {
        assert_eq!(parse_window_mode("single").unwrap(), OverlayWindowMode::Single);
        assert_eq!(parse_window_mode("split").unwrap(), OverlayWindowMode::Split);
        assert!(matches!(parse_window_mode("dual"), Err(AppError::Validation(_))));
    }

    #[test]
    fn snap_positions_cover_every_slot_with_24px_margin() {
        let area = MonitorArea { x: 0.0, y: 0.0, width: 1920.0, height: 1040.0 };
        assert_eq!(snap_overlay_position(OverlaySnap::TopLeft, 760.0, 260.0, area), (24, 24));
        assert_eq!(snap_overlay_position(OverlaySnap::TopCenter, 760.0, 260.0, area), (580, 24));
        assert_eq!(snap_overlay_position(OverlaySnap::TopRight, 760.0, 260.0, area), (1136, 24));
        assert_eq!(snap_overlay_position(OverlaySnap::BottomLeft, 760.0, 260.0, area), (24, 756));
        assert_eq!(snap_overlay_position(OverlaySnap::BottomCenter, 760.0, 260.0, area), (580, 756));
        assert_eq!(snap_overlay_position(OverlaySnap::BottomRight, 760.0, 260.0, area), (1136, 756));
        assert_eq!(snap_overlay_position(OverlaySnap::None, 760.0, 260.0, area), (24, 24));
    }

    #[test]
    fn snap_positions_respect_secondary_monitor_origin_and_tiny_screens() {
        let left = MonitorArea { x: -1920.0, y: -200.0, width: 1920.0, height: 1040.0 };
        assert_eq!(snap_overlay_position(OverlaySnap::BottomLeft, 760.0, 260.0, left), (-1896, 556));
        assert_eq!(snap_overlay_position(OverlaySnap::TopRight, 760.0, 260.0, left), (-784, -176));
        assert_eq!(snap_overlay_position(OverlaySnap::BottomRight, 760.0, 260.0, left), (-784, 556));
        let tiny = MonitorArea { x: 0.0, y: 0.0, width: 500.0, height: 200.0 };
        assert_eq!(snap_overlay_position(OverlaySnap::BottomRight, 760.0, 260.0, tiny), (24, 24));
        assert_eq!(snap_overlay_position(OverlaySnap::TopLeft, 760.0, 260.0, tiny), (24, 24));
    }

    #[test]
    fn secondary_snap_stacks_below_top_slots_and_above_bottom_slots() {
        let area = MonitorArea { x: 0.0, y: 0.0, width: 1920.0, height: 1040.0 };
        let top = snap_overlay_position(OverlaySnap::TopCenter, 760.0, 260.0, area);
        assert_eq!(secondary_snap_position(OverlaySnap::TopCenter, top, 760.0, 260.0, area), (580, 24 + 260 + 12));
        let bottom = snap_overlay_position(OverlaySnap::BottomCenter, 760.0, 260.0, area);
        assert_eq!(secondary_snap_position(OverlaySnap::BottomCenter, bottom, 760.0, 260.0, area), (580, 756 - 260 - 12));
        let top_left = snap_overlay_position(OverlaySnap::TopLeft, 760.0, 260.0, area);
        assert_eq!(secondary_snap_position(OverlaySnap::TopLeft, top_left, 760.0, 260.0, area), (24, 296));
        let bottom_right = snap_overlay_position(OverlaySnap::BottomRight, 760.0, 260.0, area);
        assert_eq!(secondary_snap_position(OverlaySnap::BottomRight, bottom_right, 760.0, 260.0, area), (1136, 484));
    }

    #[test]
    fn secondary_snap_flips_side_when_preferred_slot_overflows() {
        let area = MonitorArea { x: 0.0, y: 0.0, width: 1920.0, height: 620.0 };
        // 主窗口在顶部，下方放不下副窗口（24 + 260 + 12 + 260 = 556 <= 596 仍可放下），改用更矮的工作区验证翻转。
        let short = MonitorArea { x: 0.0, y: 0.0, width: 1920.0, height: 560.0 };
        let top = snap_overlay_position(OverlaySnap::TopCenter, 760.0, 260.0, short);
        let (_, flipped) = secondary_snap_position(OverlaySnap::TopCenter, top, 760.0, 260.0, short);
        assert_eq!(flipped, 24);
        // 主窗口在底部且上下都放不下副窗口时，回落后仍夹取在工作区内。
        let bottom = snap_overlay_position(OverlaySnap::BottomCenter, 760.0, 260.0, short);
        assert_eq!(bottom.1, 560 - 260 - 24);
        let (_, fallback) = secondary_snap_position(OverlaySnap::BottomCenter, bottom, 760.0, 260.0, short);
        assert_eq!(fallback, bottom.1);
        // 普通尺寸下底部槽位上方空间充足，不发生翻转。
        let normal = snap_overlay_position(OverlaySnap::BottomCenter, 760.0, 260.0, area);
        let (_, above) = secondary_snap_position(OverlaySnap::BottomCenter, normal, 760.0, 260.0, area);
        assert_eq!(above, normal.1 - 260 - 12);
    }

    #[test]
    fn default_secondary_position_sits_below_primary() {
        assert_eq!(default_secondary_position((100, 200), 260.0), (100, 472));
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

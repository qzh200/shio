//! 悬浮窗与主窗口命令：位置钳制、拖动持久化、点击穿透与锁定切换。

use std::sync::atomic::Ordering;
use std::time::Duration;

use tauri::{
    AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, PhysicalPosition, PhysicalSize,
    State, WebviewWindow, Window,
};

use crate::domain::error::{AppError, AppResult};
use crate::domain::settings::{OverlaySettings, Settings};
use crate::frontend_events::EVENT_SETTINGS_CHANGED;
use crate::state::AppState;
use crate::storage::secrets;

use super::settings::persist_settings;

const DEFAULT_OVERLAY_X: i32 = 100;
const DEFAULT_OVERLAY_Y: i32 = 100;
const MAIN_MIN_WIDTH: u32 = 720;
const MAIN_MAX_WIDTH: u32 = 2400;
const MAIN_MIN_HEIGHT: u32 = 480;
const MAIN_MAX_HEIGHT: u32 = 1600;
/// 限制到显示器工作区内时至少保留的可见宽度 / 高度。
const MIN_VISIBLE_WIDTH: f64 = 80.0;
const MIN_VISIBLE_HEIGHT: f64 = 40.0;
/// 悬浮窗拖动落盘防抖时长（毫秒，尾随）。
const OVERLAY_MOVE_DEBOUNCE_MS: u64 = 300;
/// 主窗口缩放落盘防抖时长（毫秒，尾随）。
const MAIN_RESIZE_DEBOUNCE_MS: u64 = 300;
/// 悬浮窗位置预设距工作区边缘的边距（逻辑像素）。
const OVERLAY_PRESET_MARGIN: f64 = 24.0;

/// 悬浮窗位置预设。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum OverlayPreset {
    TopCenter,
    BottomCenter,
    TopRight,
}

impl OverlayPreset {
    pub(crate) fn parse(value: &str) -> AppResult<Self> {
        match value {
            "top-center" => Ok(Self::TopCenter),
            "bottom-center" => Ok(Self::BottomCenter),
            "top-right" => Ok(Self::TopRight),
            other => Err(AppError::Validation(format!(
                "不支持的悬浮窗位置预设：{other}"
            ))),
        }
    }
}

/// 在当前显示器工作区内按预设位置计算悬浮窗左上角（逻辑坐标，24px 边距）。
pub(crate) fn preset_overlay_position(
    preset: OverlayPreset,
    width: f64,
    height: f64,
    area: MonitorArea,
) -> (i32, i32) {
    let margin = OVERLAY_PRESET_MARGIN;
    let max_x = (area.x + area.width - width - margin).max(area.x + margin);
    let max_y = (area.y + area.height - height - margin).max(area.y + margin);
    let x = match preset {
        OverlayPreset::TopCenter | OverlayPreset::BottomCenter => {
            area.x + (area.width - width) / 2.0
        }
        OverlayPreset::TopRight => max_x,
    };
    let y = match preset {
        OverlayPreset::TopCenter | OverlayPreset::TopRight => area.y + margin,
        OverlayPreset::BottomCenter => max_y,
    };
    let x = x.clamp(area.x + margin, max_x);
    let y = y.clamp(area.y + margin, max_y);
    (x.round() as i32, y.round() as i32)
}

/// 显示器工作区的逻辑坐标矩形。
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct MonitorArea {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

fn window_error(err: tauri::Error) -> AppError {
    AppError::Io(err.to_string())
}

fn overlay_window(app: &AppHandle) -> AppResult<WebviewWindow> {
    app.get_webview_window("overlay")
        .ok_or_else(|| AppError::NotFound("悬浮窗不存在".into()))
}

/// 把悬浮窗目标位置限制在所选显示器工作区内，至少保留约 80px 宽、40px 高的可见区域。
pub(crate) fn clamp_overlay_position(
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    monitors: &[MonitorArea],
) -> (f64, f64) {
    let Some(area) = pick_monitor(x, y, monitors) else {
        return (x, y);
    };
    let width = width.max(0.0);
    let height = height.max(0.0);
    let area_width = area.width.max(0.0);
    let area_height = area.height.max(0.0);
    let min_visible_w = MIN_VISIBLE_WIDTH.min(width).min(area_width);
    let min_visible_h = MIN_VISIBLE_HEIGHT.min(height).min(area_height);
    let min_x = area.x - (width - min_visible_w);
    let max_x = (area.x + area_width - min_visible_w).max(min_x);
    let min_y = area.y - (height - min_visible_h);
    let max_y = (area.y + area_height - min_visible_h).max(min_y);
    (x.clamp(min_x, max_x), y.clamp(min_y, max_y))
}

fn pick_monitor(x: f64, y: f64, monitors: &[MonitorArea]) -> Option<&MonitorArea> {
    monitors
        .iter()
        .find(|area| {
            x >= area.x && x < area.x + area.width && y >= area.y && y < area.y + area.height
        })
        .or_else(|| {
            monitors.iter().min_by(|a, b| {
                distance_sq(x, y, a)
                    .partial_cmp(&distance_sq(x, y, b))
                    .unwrap_or(std::cmp::Ordering::Equal)
            })
        })
}

fn distance_sq(x: f64, y: f64, area: &MonitorArea) -> f64 {
    let dx = if x < area.x {
        area.x - x
    } else if x > area.x + area.width {
        x - (area.x + area.width)
    } else {
        0.0
    };
    let dy = if y < area.y {
        area.y - y
    } else if y > area.y + area.height {
        y - (area.y + area.height)
    } else {
        0.0
    };
    dx * dx + dy * dy
}

fn monitor_area_of(monitor: &tauri::Monitor) -> Option<MonitorArea> {
    let scale = monitor.scale_factor();
    if scale <= 0.0 {
        return None;
    }
    let area = monitor.work_area();
    Some(MonitorArea {
        x: area.position.x as f64 / scale,
        y: area.position.y as f64 / scale,
        width: area.size.width as f64 / scale,
        height: area.size.height as f64 / scale,
    })
}

fn logical_monitor_areas(window: &WebviewWindow) -> Vec<MonitorArea> {
    let Ok(monitors) = window.available_monitors() else {
        return Vec::new();
    };
    monitors.iter().filter_map(monitor_area_of).collect()
}

/// 依次取当前显示器、主显示器、首个可用显示器的工作区。
fn resolve_monitor_area(
    current: Option<tauri::Monitor>,
    primary: Option<tauri::Monitor>,
    available: Vec<tauri::Monitor>,
) -> Option<MonitorArea> {
    current
        .and_then(|monitor| monitor_area_of(&monitor))
        .or_else(|| primary.and_then(|monitor| monitor_area_of(&monitor)))
        .or_else(|| available.iter().find_map(monitor_area_of))
}

/// 悬浮窗当前所在显示器的工作区；无法获取时退回主显示器或首个可用显示器。
fn window_monitor_area(window: &WebviewWindow) -> Option<MonitorArea> {
    resolve_monitor_area(
        window.current_monitor().ok().flatten(),
        window.primary_monitor().ok().flatten(),
        window.available_monitors().unwrap_or_default(),
    )
}

/// 主窗口当前所在显示器的工作区；无法获取时退回主显示器或首个可用显示器。
fn main_window_monitor_area(window: &Window) -> Option<MonitorArea> {
    resolve_monitor_area(
        window.current_monitor().ok().flatten(),
        window.primary_monitor().ok().flatten(),
        window.available_monitors().unwrap_or_default(),
    )
}

/// 把设置中的悬浮窗尺寸、位置与点击穿透应用到 `overlay` 窗口，位置按显示器工作区钳制。
pub fn apply_overlay_settings(app: &AppHandle, overlay: &OverlaySettings) {
    if let Some(window) = app.get_webview_window("overlay") {
        let _ = window.set_size(LogicalSize::new(
            overlay.width as f64,
            overlay.height as f64,
        ));
        let areas = logical_monitor_areas(&window);
        let (x, y) = clamp_overlay_position(
            overlay.x as f64,
            overlay.y as f64,
            overlay.width as f64,
            overlay.height as f64,
            &areas,
        );
        let _ = window.set_position(LogicalPosition::new(x, y));
        let _ = window.set_ignore_cursor_events(overlay.click_through);
    }
}

/// 把主窗口尺寸钳制在合法范围，并在给定显示器工作区下不超过工作区大小；
/// 显示器比最小尺寸还小时仍保持最小边界。
pub(crate) fn clamp_main_window_size(
    width: u32,
    height: u32,
    area: Option<&MonitorArea>,
) -> (u32, u32) {
    let width = width.clamp(MAIN_MIN_WIDTH, MAIN_MAX_WIDTH);
    let height = height.clamp(MAIN_MIN_HEIGHT, MAIN_MAX_HEIGHT);
    let Some(area) = area else {
        return (width, height);
    };
    let max_width = (area.width.floor() as u32).max(MAIN_MIN_WIDTH);
    let max_height = (area.height.floor() as u32).max(MAIN_MIN_HEIGHT);
    (width.min(max_width), height.min(max_height))
}

/// 判断窗口当前尺寸是否只是“按显示器工作区钳制后的已保存偏好”的反映。
pub(crate) fn is_clamped_preference(
    incoming: (u32, u32),
    stored: (u32, u32),
    area: Option<&MonitorArea>,
) -> bool {
    incoming == clamp_main_window_size(stored.0, stored.1, area)
}

/// 把设置中的主窗口尺寸应用到 `main` 窗口；最大化或最小化时暂存目标，恢复后应用。
pub fn apply_main_window_size(app: &AppHandle, width: u32, height: u32) {
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    let area = window_monitor_area(&window);
    let target = clamp_main_window_size(width, height, area.as_ref());
    let state = app.try_state::<AppState>();
    if window.is_maximized().unwrap_or(false) || window.is_minimized().unwrap_or(false) {
        if let Some(state) = state {
            *state.pending_main_size.lock().unwrap() = Some(target);
        }
        return;
    }
    if let Some(state) = state {
        state.pending_main_size.lock().unwrap().take();
    }
    let _ = window.set_size(LogicalSize::new(target.0 as f64, target.1 as f64));
}

/// 启动时把 window-state 插件恢复后的主窗口尺寸同步到内存与设置文件，
/// 不主动调整窗口，避免旧默认值覆盖已记住的尺寸。
pub fn adopt_main_window_size(app: &AppHandle, state: &AppState) {
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    if window.is_maximized().unwrap_or(false) || window.is_minimized().unwrap_or(false) {
        return;
    }
    let Ok(size) = window.inner_size() else {
        return;
    };
    let scale_factor = window.scale_factor().unwrap_or(1.0);
    let scale = if scale_factor > 0.0 {
        scale_factor
    } else {
        1.0
    };
    let width = (size.width as f64 / scale).round() as u32;
    let height = (size.height as f64 / scale).round() as u32;
    let (width, height) = clamp_main_window_size(width, height, None);
    let _write = state.settings_write.lock().unwrap();
    {
        let mut settings = state.settings.write().unwrap();
        if settings.general.main_window_width == width
            && settings.general.main_window_height == height
        {
            return;
        }
        settings.general.main_window_width = width;
        settings.general.main_window_height = height;
    }
    let snapshot = state.settings.read().unwrap().clone();
    if let Err(err) = state.write_settings_file(&snapshot) {
        log::warn!("同步主窗口尺寸失败：{err}");
    }
}

/// 物理坐标按缩放比转为逻辑坐标。
pub(crate) fn logical_overlay_position(
    position: PhysicalPosition<i32>,
    scale_factor: f64,
) -> (i32, i32) {
    let scale = if scale_factor > 0.0 {
        scale_factor
    } else {
        1.0
    };
    (
        (position.x as f64 / scale).round() as i32,
        (position.y as f64 / scale).round() as i32,
    )
}

/// 把窗口的物理位置按缩放比转成逻辑坐标并合并进悬浮窗设置，尺寸保持设置值不变。
pub(crate) fn merge_live_overlay_position(
    overlay: &mut OverlaySettings,
    position: Option<PhysicalPosition<i32>>,
    scale_factor: f64,
) {
    if let Some(position) = position {
        let (x, y) = logical_overlay_position(position, scale_factor);
        overlay.x = x;
        overlay.y = y;
    }
}

/// 读取悬浮窗当前实时位置并合并到设置中，避免旧的前端坐标把窗口拉回去。
pub fn merge_live_overlay_window(app: &AppHandle, overlay: &mut OverlaySettings) {
    let Some(window) = app.get_webview_window("overlay") else {
        return;
    };
    let scale = window.scale_factor().unwrap_or(1.0);
    let position = window.outer_position().ok();
    merge_live_overlay_position(overlay, position, scale);
}

/// 处理悬浮窗拖动：立即更新内存位置，并做 300ms 尾随防抖落盘（按代数丢弃过期任务）。
pub fn handle_overlay_moved(
    app: &AppHandle,
    state: &AppState,
    position: PhysicalPosition<i32>,
    scale_factor: f64,
) {
    let (x, y) = logical_overlay_position(position, scale_factor);
    let generation = {
        // 与显式保存共用写入锁：内存位置、代数与落盘顺序保持一致。
        let _write = state.settings_write.lock().unwrap();
        {
            let mut settings = state.settings.write().unwrap();
            settings.overlay.x = x;
            settings.overlay.y = y;
        }
        state.overlay_move_generation.fetch_add(1, Ordering::SeqCst) + 1
    };
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_millis(OVERLAY_MOVE_DEBOUNCE_MS)).await;
        let state = app.state::<AppState>();
        persist_overlay_move(&state, generation);
    });
}

/// 防抖落盘悬浮窗位置：在设置写入锁内复查代数后保存最新内存设置，
/// 确保过期拖动任务不会覆盖之后的显式保存。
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

/// 处理主窗口缩放：跳过最大化/最小化、待应用暂存尺寸与仅反映钳制偏好的事件，
/// 其余立即更新内存尺寸并做 300ms 尾随防抖落盘。
pub fn handle_main_resized(window: &Window, size: PhysicalSize<u32>, scale_factor: f64) {
    if window.is_maximized().unwrap_or(false) || window.is_minimized().unwrap_or(false) {
        return;
    }
    // 启动早期（setup 托管状态之前）的窗口事件可能先到达，此时安全跳过。
    let Some(state) = window.try_state::<AppState>() else {
        return;
    };
    // 最大化/最小化期间保存的尺寸在恢复时应用一次，忽略随之而来的旧恢复尺寸事件。
    let pending = state.pending_main_size.lock().unwrap().take();
    if let Some((width, height)) = pending {
        let _ = window.set_size(LogicalSize::new(width as f64, height as f64));
        return;
    }
    let area = main_window_monitor_area(window);
    let scale = if scale_factor > 0.0 {
        scale_factor
    } else {
        1.0
    };
    let width = (size.width as f64 / scale).round() as u32;
    let height = (size.height as f64 / scale).round() as u32;
    let (width, height) = clamp_main_window_size(width, height, None);
    let app = window.app_handle().clone();
    let generation = {
        // 与显式保存共用写入锁：内存尺寸、代数与落盘顺序保持一致。
        let _write = state.settings_write.lock().unwrap();
        let stored = {
            let settings = state.settings.read().unwrap();
            (
                settings.general.main_window_width,
                settings.general.main_window_height,
            )
        };
        // 窗口只是在反映“按工作区钳制后的已保存偏好”时（如 1600 被钳到 1040），
        // 不覆盖用户保存的偏好；用户拖到其他尺寸仍正常记录。
        if (width, height) == stored
            || is_clamped_preference((width, height), stored, area.as_ref())
        {
            return;
        }
        {
            let mut settings = state.settings.write().unwrap();
            settings.general.main_window_width = width;
            settings.general.main_window_height = height;
        }
        state.main_resize_generation.fetch_add(1, Ordering::SeqCst) + 1
    };
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_millis(MAIN_RESIZE_DEBOUNCE_MS)).await;
        let state = app.state::<AppState>();
        if let Some(snapshot) = persist_main_resize(&state, generation) {
            if let Err(err) = app.emit(EVENT_SETTINGS_CHANGED, &snapshot) {
                log::warn!("发送设置变更事件失败：{err}");
            }
        }
    });
}

/// 防抖落盘主窗口尺寸：在设置写入锁内复查代数后保存最新内存设置并返回快照，
/// 确保过期缩放任务不会覆盖之后的显式保存。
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

fn update_overlay_settings(
    app: &AppHandle,
    state: &AppState,
    mutate: impl FnOnce(&mut OverlaySettings),
) -> AppResult<Settings> {
    let mut settings = state.settings.read().unwrap().clone();
    mutate(&mut settings.overlay);
    let saved = persist_settings(app, state, settings)?;
    apply_overlay_settings(app, &saved.overlay);
    Ok(saved)
}

/// 切换悬浮窗点击穿透并持久化（命令、托盘与全局快捷键共用）。
pub fn toggle_overlay_click_through(app: &AppHandle) -> AppResult<Settings> {
    let state = app.state::<AppState>();
    let enabled = !state.settings.read().unwrap().overlay.click_through;
    update_overlay_settings(app, &state, |overlay| overlay.click_through = enabled)
}

/// 切换悬浮窗位置锁定并持久化（命令、托盘与全局快捷键共用）。
pub fn toggle_overlay_locked(app: &AppHandle) -> AppResult<Settings> {
    let state = app.state::<AppState>();
    let locked = !state.settings.read().unwrap().overlay.locked;
    update_overlay_settings(app, &state, |overlay| overlay.locked = locked)
}

/// 切换悬浮窗原文显示并持久化（命令、托盘与全局快捷键共用）。
#[tauri::command]
pub fn toggle_overlay_show_original(app: AppHandle) -> AppResult<Settings> {
    let state = app.state::<AppState>();
    let show_original = !state.settings.read().unwrap().overlay.show_original;
    update_overlay_settings(&app, &state, |overlay| {
        overlay.show_original = show_original
    })
}

/// 把悬浮窗移动到当前显示器工作区的预设位置并保存。
#[tauri::command]
pub fn set_overlay_preset(
    app: AppHandle,
    state: State<'_, AppState>,
    preset: String,
) -> AppResult<Settings> {
    let preset = OverlayPreset::parse(&preset)?;
    let (width, height) = {
        let settings = state.settings.read().unwrap();
        (
            settings.overlay.width as f64,
            settings.overlay.height as f64,
        )
    };
    let Some(area) = app
        .get_webview_window("overlay")
        .and_then(|window| window_monitor_area(&window))
    else {
        return Ok(secrets::redact(&state.settings.read().unwrap()));
    };
    let (x, y) = preset_overlay_position(preset, width, height, area);
    update_overlay_settings(&app, &state, |overlay| {
        overlay.x = x;
        overlay.y = y;
    })
}

#[tauri::command]
pub fn show_overlay(app: AppHandle) -> AppResult<()> {
    overlay_window(&app)?.show().map_err(window_error)?;
    crate::tray::refresh(&app);
    Ok(())
}

#[tauri::command]
pub fn hide_overlay(app: AppHandle) -> AppResult<()> {
    overlay_window(&app)?.hide().map_err(window_error)?;
    crate::tray::refresh(&app);
    Ok(())
}

#[tauri::command]
pub fn toggle_overlay(app: AppHandle) -> AppResult<()> {
    let window = overlay_window(&app)?;
    if window.is_visible().map_err(window_error)? {
        window.hide().map_err(window_error)?;
    } else {
        window.show().map_err(window_error)?;
    }
    crate::tray::refresh(&app);
    Ok(())
}

#[tauri::command]
pub fn show_main_window(app: AppHandle) -> AppResult<()> {
    let window = app
        .get_webview_window("main")
        .ok_or_else(|| AppError::NotFound("主窗口不存在".into()))?;
    window.show().map_err(window_error)?;
    window.set_focus().map_err(window_error)
}

#[tauri::command]
pub fn set_overlay_click_through(
    app: AppHandle,
    state: State<'_, AppState>,
    enabled: bool,
) -> AppResult<Settings> {
    update_overlay_settings(&app, &state, |overlay| overlay.click_through = enabled)
}

#[tauri::command]
pub fn reset_overlay_position(app: AppHandle, state: State<'_, AppState>) -> AppResult<Settings> {
    update_overlay_settings(&app, &state, |overlay| {
        overlay.x = DEFAULT_OVERLAY_X;
        overlay.y = DEFAULT_OVERLAY_Y;
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn single_monitor() -> Vec<MonitorArea> {
        vec![MonitorArea {
            x: 0.0,
            y: 0.0,
            width: 1920.0,
            height: 1040.0,
        }]
    }

    #[test]
    fn clamp_keeps_inside_work_area_unchanged() {
        let (x, y) = clamp_overlay_position(300.0, 200.0, 760.0, 260.0, &single_monitor());
        assert_eq!((x, y), (300.0, 200.0));
    }

    #[test]
    fn clamp_keeps_minimum_visible_margin_on_single_monitor() {
        let monitor = single_monitor();
        // 越界右侧/下侧：保留 80px 宽、40px 高可见。
        let (x, y) = clamp_overlay_position(5000.0, 5000.0, 760.0, 260.0, &monitor);
        assert_eq!((x, y), (1920.0 - 80.0, 1040.0 - 40.0));
        // 越界左侧/上侧：至少右/下边缘剩 80px / 40px 可见。
        let (x, y) = clamp_overlay_position(-5000.0, -5000.0, 760.0, 260.0, &monitor);
        assert_eq!((x, y), (-(760.0 - 80.0), -(260.0 - 40.0)));
    }

    #[test]
    fn clamp_picks_monitor_containing_point_in_multi_monitor_setup() {
        let monitors = vec![
            MonitorArea {
                x: -1920.0,
                y: 0.0,
                width: 1920.0,
                height: 1040.0,
            },
            MonitorArea {
                x: 0.0,
                y: 0.0,
                width: 1920.0,
                height: 1040.0,
            },
            MonitorArea {
                x: 1920.0,
                y: 0.0,
                width: 2560.0,
                height: 1400.0,
            },
        ];
        // 位于右侧副屏内部，原样保留。
        let (x, y) = clamp_overlay_position(2500.0, 500.0, 760.0, 260.0, &monitors);
        assert_eq!((x, y), (2500.0, 500.0));
        // 右侧副屏越界时钳制到副屏右边界，而不是主屏。
        let (x, y) = clamp_overlay_position(9999.0, 9999.0, 760.0, 260.0, &monitors);
        assert_eq!((x, y), (1920.0 + 2560.0 - 80.0, 1400.0 - 40.0));
        // 左侧副屏负坐标区域正常保留。
        let (x, y) = clamp_overlay_position(-1500.0, 100.0, 760.0, 260.0, &monitors);
        assert_eq!((x, y), (-1500.0, 100.0));
        // 落在所有显示器之外时选最近显示器并钳制（上边缘外移仍保留 40px 可见）。
        let (x, y) = clamp_overlay_position(2000.0, -500.0, 760.0, 260.0, &monitors);
        assert_eq!((x, y), (2000.0, -220.0));
    }

    #[test]
    fn clamp_without_monitors_or_window_larger_than_screen() {
        assert_eq!(
            clamp_overlay_position(10.0, 20.0, 760.0, 260.0, &[]),
            (10.0, 20.0)
        );
        let small = vec![MonitorArea {
            x: 0.0,
            y: 0.0,
            width: 600.0,
            height: 200.0,
        }];
        let (x, y) = clamp_overlay_position(400.0, 100.0, 760.0, 260.0, &small);
        // 窗口比显示器大时仍允许，但保证至少 80px / 40px 可见。
        assert_eq!((x, y), (400.0, 100.0));
        let (x, _) = clamp_overlay_position(5000.0, 0.0, 760.0, 260.0, &small);
        assert!(x <= 600.0 - 80.0 + 1e-6);
        let (_, y) = clamp_overlay_position(0.0, 5000.0, 760.0, 260.0, &small);
        assert!(y <= 200.0 - 40.0 + 1e-6);
    }

    #[test]
    fn logical_position_converts_with_scale_factor() {
        assert_eq!(
            logical_overlay_position(PhysicalPosition::new(300, 150), 1.5),
            (200, 100)
        );
        assert_eq!(
            logical_overlay_position(PhysicalPosition::new(300, 150), 1.0),
            (300, 150)
        );
        assert_eq!(
            logical_overlay_position(PhysicalPosition::new(10, 20), 0.0),
            (10, 20)
        );
    }

    #[test]
    fn moved_persist_is_generation_guarded_against_explicit_save() {
        let dir = tempfile::tempdir().unwrap();
        let sink: crate::pipeline::EventSink = std::sync::Arc::new(|_| {});
        let state = AppState::initialize(dir.path().to_path_buf(), sink).unwrap();

        {
            let mut settings = state.settings.write().unwrap();
            settings.overlay.x = 111;
            settings.overlay.y = 222;
        }
        let generation = state.overlay_move_generation.fetch_add(1, Ordering::SeqCst) + 1;
        persist_overlay_move(&state, generation);
        let persisted = state.settings_store.load();
        assert_eq!((persisted.overlay.x, persisted.overlay.y), (111, 222));

        // 更新的拖动让旧代数的落盘任务失效。
        {
            let mut settings = state.settings.write().unwrap();
            settings.overlay.x = 333;
            settings.overlay.y = 444;
        }
        state.overlay_move_generation.fetch_add(1, Ordering::SeqCst);
        persist_overlay_move(&state, generation);
        let persisted = state.settings_store.load();
        assert_eq!((persisted.overlay.x, persisted.overlay.y), (111, 222));

        // 显式保存（如切换点击穿透）递增代数并落盘；随后运行的旧移动任务必须被丢弃，
        // 不能把点击穿透等新设置覆盖回旧快照。
        let pending_generation = state.overlay_move_generation.load(Ordering::SeqCst);
        let mut next = state.settings.read().unwrap().clone();
        next.overlay.click_through = true;
        state.persist_settings(next).unwrap();
        persist_overlay_move(&state, pending_generation);
        let persisted = state.settings_store.load();
        assert!(
            persisted.overlay.click_through,
            "旧移动任务不能覆盖显式保存"
        );
        assert_eq!((persisted.overlay.x, persisted.overlay.y), (333, 444));
        let memory = state.settings.read().unwrap().clone();
        assert!(memory.overlay.click_through);
        assert_eq!((memory.overlay.x, memory.overlay.y), (333, 444));
    }

    #[test]
    fn preset_positions_use_work_area_with_24px_margin() {
        let area = MonitorArea {
            x: 0.0,
            y: 0.0,
            width: 1920.0,
            height: 1040.0,
        };
        assert_eq!(
            preset_overlay_position(OverlayPreset::TopCenter, 760.0, 260.0, area),
            (580, 24)
        );
        assert_eq!(
            preset_overlay_position(OverlayPreset::BottomCenter, 760.0, 260.0, area),
            (580, 756)
        );
        assert_eq!(
            preset_overlay_position(OverlayPreset::TopRight, 760.0, 260.0, area),
            (1136, 24)
        );

        // 副屏负坐标工作区按同一规则计算。
        let left = MonitorArea {
            x: -1920.0,
            y: 0.0,
            width: 1920.0,
            height: 1040.0,
        };
        assert_eq!(
            preset_overlay_position(OverlayPreset::BottomCenter, 760.0, 260.0, left),
            (-1340, 756)
        );
        assert_eq!(
            preset_overlay_position(OverlayPreset::TopRight, 760.0, 260.0, left),
            (-784, 24)
        );

        // 工作区比窗口小时仍保持 24px 左上边距，不产生越界负值。
        let tiny = MonitorArea {
            x: 0.0,
            y: 0.0,
            width: 500.0,
            height: 200.0,
        };
        assert_eq!(
            preset_overlay_position(OverlayPreset::TopCenter, 760.0, 260.0, tiny),
            (24, 24)
        );
        assert_eq!(
            preset_overlay_position(OverlayPreset::BottomCenter, 760.0, 260.0, tiny),
            (24, 24)
        );
    }

    #[test]
    fn overlay_preset_parses_supported_names() {
        assert_eq!(
            OverlayPreset::parse("top-center").unwrap(),
            OverlayPreset::TopCenter
        );
        assert_eq!(
            OverlayPreset::parse("bottom-center").unwrap(),
            OverlayPreset::BottomCenter
        );
        assert_eq!(
            OverlayPreset::parse("top-right").unwrap(),
            OverlayPreset::TopRight
        );
        assert!(matches!(
            OverlayPreset::parse("middle"),
            Err(AppError::Validation(_))
        ));
    }

    #[test]
    fn clamp_main_window_size_respects_bounds_and_work_area() {
        assert_eq!(clamp_main_window_size(980, 680, None), (980, 680));
        assert_eq!(clamp_main_window_size(500, 300, None), (720, 480));
        assert_eq!(clamp_main_window_size(3000, 2000, None), (2400, 1600));

        let area = MonitorArea {
            x: 0.0,
            y: 0.0,
            width: 1919.5,
            height: 1039.9,
        };
        assert_eq!(
            clamp_main_window_size(2400, 1600, Some(&area)),
            (1919, 1039)
        );
        assert_eq!(clamp_main_window_size(1500, 900, Some(&area)), (1500, 900));

        let small = MonitorArea {
            x: 0.0,
            y: 0.0,
            width: 600.0,
            height: 300.0,
        };
        assert_eq!(clamp_main_window_size(980, 680, Some(&small)), (720, 480));
    }

    #[test]
    fn clamped_preference_guard_detects_monitor_capped_sizes() {
        let area = MonitorArea {
            x: 0.0,
            y: 0.0,
            width: 1920.0,
            height: 1040.0,
        };
        // 已保存偏好 2400x1600 在 1920x1040 工作区上被钳制为 1920x1040，
        // 窗口反映该钳制结果时不应覆盖偏好。
        assert!(is_clamped_preference(
            (1920, 1040),
            (2400, 1600),
            Some(&area)
        ));
        // 用户拖到其他尺寸仍应记录。
        assert!(!is_clamped_preference(
            (1500, 900),
            (2400, 1600),
            Some(&area)
        ));
        // 偏好本身在工作区内时原样比较。
        assert!(is_clamped_preference((980, 680), (980, 680), Some(&area)));
        assert!(!is_clamped_preference((720, 480), (980, 680), Some(&area)));
        // 无工作区信息时相等即视为已保存偏好。
        assert!(is_clamped_preference((980, 680), (980, 680), None));
        assert!(!is_clamped_preference((1000, 700), (980, 680), None));
    }

    #[test]
    fn merge_live_overlay_position_preserves_settings_size() {
        let mut overlay = OverlaySettings {
            width: 1000,
            height: 500,
            ..OverlaySettings::default()
        };
        merge_live_overlay_position(&mut overlay, Some(PhysicalPosition::new(400, 300)), 2.0);
        assert_eq!((overlay.x, overlay.y), (200, 150));
        assert_eq!((overlay.width, overlay.height), (1000, 500));

        merge_live_overlay_position(&mut overlay, Some(PhysicalPosition::new(10, 20)), 0.0);
        assert_eq!((overlay.x, overlay.y), (10, 20));
        assert_eq!((overlay.width, overlay.height), (1000, 500));

        merge_live_overlay_position(&mut overlay, None, 1.0);
        assert_eq!((overlay.x, overlay.y), (10, 20));
        assert_eq!((overlay.width, overlay.height), (1000, 500));
    }

    #[test]
    fn main_resize_persist_is_generation_guarded_against_explicit_save() {
        let dir = tempfile::tempdir().unwrap();
        let sink: crate::pipeline::EventSink = std::sync::Arc::new(|_| {});
        let state = AppState::initialize(dir.path().to_path_buf(), sink).unwrap();

        {
            let mut settings = state.settings.write().unwrap();
            settings.general.main_window_width = 1200;
            settings.general.main_window_height = 800;
        }
        let generation = state.main_resize_generation.fetch_add(1, Ordering::SeqCst) + 1;
        let snapshot = persist_main_resize(&state, generation).expect("成功落盘应返回快照");
        assert_eq!(
            (
                snapshot.general.main_window_width,
                snapshot.general.main_window_height
            ),
            (1200, 800),
            "成功落盘应返回最新内存快照"
        );
        let persisted = state.settings_store.load();
        assert_eq!(
            (
                persisted.general.main_window_width,
                persisted.general.main_window_height
            ),
            (1200, 800)
        );

        // 更新的缩放让旧代数的落盘任务失效。
        {
            let mut settings = state.settings.write().unwrap();
            settings.general.main_window_width = 1320;
            settings.general.main_window_height = 880;
        }
        state.main_resize_generation.fetch_add(1, Ordering::SeqCst);
        assert!(
            persist_main_resize(&state, generation).is_none(),
            "过期代数不应落盘"
        );
        let persisted = state.settings_store.load();
        assert_eq!(
            (
                persisted.general.main_window_width,
                persisted.general.main_window_height
            ),
            (1200, 800)
        );

        // 显式保存递增两个代数；旧缩放任务必须被丢弃，不能覆盖显式保存。
        let pending_generation = state.main_resize_generation.load(Ordering::SeqCst);
        let overlay_generation = state.overlay_move_generation.load(Ordering::SeqCst);
        let mut next = state.settings.read().unwrap().clone();
        next.general.theme = crate::domain::settings::ThemeMode::Dark;
        state.persist_settings(next).unwrap();
        assert_eq!(
            state.main_resize_generation.load(Ordering::SeqCst),
            pending_generation + 1
        );
        assert_eq!(
            state.overlay_move_generation.load(Ordering::SeqCst),
            overlay_generation + 1
        );
        assert!(
            persist_main_resize(&state, pending_generation).is_none(),
            "旧缩放任务必须被丢弃"
        );
        let persisted = state.settings_store.load();
        assert_eq!(
            persisted.general.theme,
            crate::domain::settings::ThemeMode::Dark,
            "旧缩放任务不能覆盖显式保存"
        );
        let memory = state.settings.read().unwrap().clone();
        assert_eq!(
            memory.general.theme,
            crate::domain::settings::ThemeMode::Dark
        );
        assert_eq!(
            (
                memory.general.main_window_width,
                memory.general.main_window_height
            ),
            (1320, 880)
        );
    }

    #[test]
    fn persist_main_resize_returns_redacted_snapshot() {
        let dir = tempfile::tempdir().unwrap();
        let secrets = std::sync::Arc::new(crate::storage::secrets::MemorySecretStore::new());
        let sink: crate::pipeline::EventSink = std::sync::Arc::new(|_| {});
        let state =
            AppState::initialize_with_secrets(dir.path().to_path_buf(), sink, secrets.clone())
                .unwrap();
        let mut next = state.settings.read().unwrap().clone();
        next.translation.deepl.api_key = "dl-resize-secret".into();
        next.general.main_window_width = 1400;
        next.general.main_window_height = 900;
        state.persist_settings(next).unwrap();

        let generation = state.main_resize_generation.fetch_add(1, Ordering::SeqCst) + 1;
        let snapshot = persist_main_resize(&state, generation).expect("成功落盘应返回快照");
        assert_eq!(
            (
                snapshot.general.main_window_width,
                snapshot.general.main_window_height
            ),
            (1400, 900)
        );
        assert_eq!(snapshot.translation.deepl.api_key, "");
        assert_eq!(
            state.settings.read().unwrap().translation.deepl.api_key,
            "dl-resize-secret"
        );
        let file = std::fs::read_to_string(dir.path().join("settings.json")).unwrap();
        assert!(!file.contains("dl-resize-secret"));
    }
}

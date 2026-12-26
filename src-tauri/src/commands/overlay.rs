//! 悬浮窗与主窗口命令：位置钳制、拖动持久化、点击穿透与锁定切换。

use std::sync::atomic::Ordering;
use std::time::Duration;

use tauri::{
    AppHandle, LogicalPosition, LogicalSize, Manager, PhysicalPosition, PhysicalSize, State,
    WebviewWindow,
};

use crate::domain::error::{AppError, AppResult};
use crate::domain::settings::{OverlaySettings, Settings};
use crate::state::AppState;

use super::settings::persist_settings;

const DEFAULT_OVERLAY_X: i32 = 100;
const DEFAULT_OVERLAY_Y: i32 = 100;
const OVERLAY_MIN_WIDTH: u32 = 320;
const OVERLAY_MAX_WIDTH: u32 = 2400;
const OVERLAY_MIN_HEIGHT: u32 = 120;
const OVERLAY_MAX_HEIGHT: u32 = 1200;
/// 限制到显示器工作区内时至少保留的可见宽度 / 高度。
const MIN_VISIBLE_WIDTH: f64 = 80.0;
const MIN_VISIBLE_HEIGHT: f64 = 40.0;
/// 悬浮窗拖动落盘防抖时长（毫秒，尾随）。
const OVERLAY_MOVE_DEBOUNCE_MS: u64 = 300;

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

fn logical_monitor_areas(window: &WebviewWindow) -> Vec<MonitorArea> {
    let Ok(monitors) = window.available_monitors() else {
        return Vec::new();
    };
    monitors
        .iter()
        .filter_map(|monitor| {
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
        })
        .collect()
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

/// 把窗口的物理位置与尺寸按缩放比转成逻辑值并合并进悬浮窗设置（尺寸钳制在合法范围）。
pub(crate) fn merge_live_overlay_geometry(
    overlay: &mut OverlaySettings,
    position: Option<PhysicalPosition<i32>>,
    size: Option<PhysicalSize<u32>>,
    scale_factor: f64,
) {
    if let Some(position) = position {
        let (x, y) = logical_overlay_position(position, scale_factor);
        overlay.x = x;
        overlay.y = y;
    }
    if let Some(size) = size {
        let scale = if scale_factor > 0.0 {
            scale_factor
        } else {
            1.0
        };
        let width = (size.width as f64 / scale).round() as u32;
        let height = (size.height as f64 / scale).round() as u32;
        overlay.width = width.clamp(OVERLAY_MIN_WIDTH, OVERLAY_MAX_WIDTH);
        overlay.height = height.clamp(OVERLAY_MIN_HEIGHT, OVERLAY_MAX_HEIGHT);
    }
}

/// 读取悬浮窗当前实时位置/尺寸并合并到设置中，避免旧的前端坐标把窗口拉回去。
pub fn merge_live_overlay_window(app: &AppHandle, overlay: &mut OverlaySettings) {
    let Some(window) = app.get_webview_window("overlay") else {
        return;
    };
    let scale = window.scale_factor().unwrap_or(1.0);
    let position = window.outer_position().ok();
    let size = window.inner_size().ok();
    merge_live_overlay_geometry(overlay, position, size, scale);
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
    if let Err(err) = state.settings_store.save(&snapshot) {
        eprintln!("保存悬浮窗位置失败：{err}");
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

#[tauri::command]
pub fn show_overlay(app: AppHandle) -> AppResult<()> {
    overlay_window(&app)?.show().map_err(window_error)
}

#[tauri::command]
pub fn hide_overlay(app: AppHandle) -> AppResult<()> {
    overlay_window(&app)?.hide().map_err(window_error)
}

#[tauri::command]
pub fn toggle_overlay(app: AppHandle) -> AppResult<()> {
    let window = overlay_window(&app)?;
    if window.is_visible().map_err(window_error)? {
        window.hide().map_err(window_error)
    } else {
        window.show().map_err(window_error)
    }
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
        super::super::settings::save_settings_locked(&state, next).unwrap();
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
    fn merge_live_geometry_clamps_size_and_keeps_bounds() {
        let mut overlay = OverlaySettings::default();
        merge_live_overlay_geometry(
            &mut overlay,
            Some(PhysicalPosition::new(400, 300)),
            Some(PhysicalSize::new(300, 500)),
            2.0,
        );
        assert_eq!((overlay.x, overlay.y), (200, 150));
        assert_eq!(overlay.width, 320);
        assert_eq!(overlay.height, 250);

        merge_live_overlay_geometry(
            &mut overlay,
            Some(PhysicalPosition::new(10, 20)),
            Some(PhysicalSize::new(5000, 100)),
            1.0,
        );
        assert_eq!((overlay.x, overlay.y), (10, 20));
        assert_eq!(overlay.width, 2400);
        assert_eq!(overlay.height, 120);

        merge_live_overlay_geometry(&mut overlay, None, None, 1.0);
        assert_eq!((overlay.x, overlay.y), (10, 20));
        assert_eq!((overlay.width, overlay.height), (2400, 120));
    }
}

//! 本地 Web overlay 与远程控制服务（axum HTTP + WebSocket）。
//!
//! - `GET /overlay?token=`：OBS 浏览器源 / 手机可用的自包含字幕页（内联 CSS/JS，无外部资源）。
//! - `GET /remote?token=`：移动端友好的远程控制页（状态、隐私标识、开始/停止/暂停/继续、最近字幕）。
//! - `GET /ws?token=`：WebSocket，转发 `state.web_events` 广播的 `{"type","payload"}` 事件。
//! - `GET /api/status`、`POST /api/start|stop|pause|resume`：令牌保护的 REST 控制接口。
//!
//! 令牌校验支持查询参数 `token` 或 `Authorization: Bearer <token>`。
use crate::commands::emit_changed;
use crate::domain::error::{AppError, AppResult};
use crate::domain::settings::Settings;
use crate::domain::stats::WebOverlayInfo;
use crate::domain::subtitle::PipelineState;
use crate::state::AppState;
use crate::storage::secrets;
use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::{Query, State as AxumState};
use axum::http::header::AUTHORIZATION;
use axum::http::{HeaderMap, StatusCode};
use axum::response::{Html, IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::Deserialize;
use serde_json::json;
use std::future::Future;
use std::net::{SocketAddr, TcpListener as StdTcpListener, UdpSocket};
use std::pin::Pin;
use std::sync::Arc;
use tauri::{AppHandle, Manager};
use tokio::sync::broadcast;

type ActionFuture = Pin<Box<dyn Future<Output = AppResult<PipelineState>> + Send>>;
const LAN_PROBE_ADDR: &str = "8.8.8.8:80";

pub struct WebOverlayHandle {
    pub port: u16,
    pub token: String,
    pub shutdown: Option<tokio::sync::oneshot::Sender<()>>,
}

/// 后端动作抽象：生产实现委托给 Tauri `AppState`，测试可注入确定性的内存实现。
pub trait WebBackend: Send + Sync + 'static {
    fn settings(&self) -> Settings;
    fn pipeline_state(&self) -> PipelineState;
    fn start(&self) -> ActionFuture;
    fn stop(&self) -> ActionFuture;
    fn pause(&self) -> ActionFuture;
    fn resume(&self) -> ActionFuture;
    fn subscribe(&self) -> broadcast::Receiver<String>;
}

struct AppBackend {
    app: AppHandle,
}

impl WebBackend for AppBackend {
    fn settings(&self) -> Settings {
        self.app.state::<AppState>().settings.read().unwrap().clone()
    }
    fn pipeline_state(&self) -> PipelineState {
        self.app.state::<AppState>().pipeline.state()
    }
    fn start(&self) -> ActionFuture {
        let app = self.app.clone();
        Box::pin(async move {
            let state = app.state::<AppState>();
            crate::commands::start_pipeline(&app, &state, false).await
        })
    }
    fn stop(&self) -> ActionFuture {
        let app = self.app.clone();
        Box::pin(async move {
            let state = app.state::<AppState>();
            let next = state.pipeline.stop().await?;
            if let Err(err) = crate::commands::prune_with_settings(&state) {
                log::warn!("远程停止会话后按保留策略清理历史失败：{err}");
            }
            Ok(next)
        })
    }
    fn pause(&self) -> ActionFuture {
        let app = self.app.clone();
        Box::pin(async move {
            let state = app.state::<AppState>();
            state.pipeline.pause().await
        })
    }
    fn resume(&self) -> ActionFuture {
        let app = self.app.clone();
        Box::pin(async move {
            let state = app.state::<AppState>();
            state.pipeline.resume().await
        })
    }
    fn subscribe(&self) -> broadcast::Receiver<String> {
        self.app.state::<AppState>().web_events.subscribe()
    }
}

#[derive(Clone)]
struct Ctx {
    backend: Arc<dyn WebBackend>,
    token: String,
}

#[derive(Debug, Deserialize)]
struct AuthQuery {
    token: Option<String>,
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PageQuery {
    token: Option<String>,
    font_size: Option<u32>,
    color: Option<String>,
    bg: Option<String>,
    align: Option<String>,
    lang: Option<String>,
    dir: Option<String>,
    max_lines: Option<u32>,
    show_original: Option<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum ServerAction {
    Keep,
    Stop,
    Restart,
}

/// 纯函数：比较期望状态与当前运行句柄，决定保持、停止还是重启服务。
pub(crate) fn server_action(current: Option<(u16, &str)>, want: bool, port: u16, token: &str) -> ServerAction {
    match (want, current) {
        (false, None) => ServerAction::Keep,
        (false, Some(_)) => ServerAction::Stop,
        (true, Some((p, t))) if p == port && t == token && !token.is_empty() => ServerAction::Keep,
        (true, _) => ServerAction::Restart,
    }
}

/// 判断语言代码是否属于从右向左书写的语言（阿拉伯语/希伯来语/波斯语/乌尔都语）。
pub fn is_rtl_lang(lang: &str) -> bool {
    let base = lang.trim().to_ascii_lowercase();
    let base = base.split(['-', '_']).next().unwrap_or("");
    matches!(base, "ar" | "he" | "fa" | "ur")
}

fn generate_token() -> String {
    let bytes: [u8; 12] = rand::random();
    hex::encode(bytes)
}

/// 通过 UDP 路由探测本机局域网 IP（不发送数据包）；无可用路由时返回 None。
fn local_ip() -> Option<String> {
    let socket = UdpSocket::bind("0.0.0.0:0").ok()?;
    socket.connect(LAN_PROBE_ADDR).ok()?;
    let ip = socket.local_addr().ok()?.ip().to_string();
    (!ip.is_empty() && ip != "0.0.0.0").then_some(ip)
}

/// 幂等地启动/停止/重启 Web overlay 服务：`web_overlay_enabled || remote_control_enabled` 变化时同步。
/// 首次启用且令牌为空时生成 24 位十六进制令牌并持久化（发出 settings-changed 让前端拿到新令牌）。
pub fn sync_server(app: &AppHandle, state: &AppState, settings: &Settings) -> AppResult<()> {
    let overlay = &settings.overlay;
    let want = overlay.web_overlay_enabled || overlay.remote_control_enabled;
    let port = overlay.web_overlay_port;
    let mut token = overlay.web_overlay_token.trim().to_string();
    if want && token.is_empty() {
        token = generate_token();
        let generated = token.clone();
        let (_, saved) = state.update_settings(|current| {
            let mut next = current.clone();
            next.overlay.web_overlay_token = generated.clone();
            Ok(next)
        })?;
        emit_changed(app, &secrets::redact(&saved));
    }
    let action = {
        let guard = state.web_overlay.lock().unwrap();
        server_action(guard.as_ref().map(|h| (h.port, h.token.as_str())), want, port, &token)
    };
    match action {
        ServerAction::Keep => Ok(()),
        ServerAction::Stop => {
            stop_locked(state);
            Ok(())
        }
        ServerAction::Restart => {
            stop_locked(state);
            if !want {
                return Ok(());
            }
            let listener = StdTcpListener::bind(("0.0.0.0", port)).map_err(|err| {
                if err.kind() == std::io::ErrorKind::AddrInUse {
                    AppError::coded("overlay.port_in_use", format!("Web 悬浮窗端口 {port} 已被占用，请更换端口"))
                } else {
                    AppError::coded("overlay.bind_failed", format!("启动 Web 悬浮窗服务失败：{err}"))
                }
            })?;
            let backend: Arc<dyn WebBackend> = Arc::new(AppBackend { app: app.clone() });
            let (bound_port, shutdown) = spawn_server(listener, backend, token.clone())?;
            *state.web_overlay.lock().unwrap() = Some(WebOverlayHandle { port: bound_port, token, shutdown: Some(shutdown) });
            log::info!("Web 悬浮窗服务已启动：端口 {bound_port}");
            Ok(())
        }
    }
}

fn stop_locked(state: &AppState) {
    if let Some(mut handle) = state.web_overlay.lock().unwrap().take() {
        if let Some(tx) = handle.shutdown.take() {
            let _ = tx.send(());
        }
        log::info!("Web 悬浮窗服务已停止：端口 {}", handle.port);
    }
}

fn spawn_detached<F>(future: F)
where
    F: Future<Output = ()> + Send + 'static,
{
    if tokio::runtime::Handle::try_current().is_ok() {
        tokio::spawn(future);
    } else {
        tauri::async_runtime::spawn(future);
    }
}

/// 用已绑定的同步监听器启动 axum 服务，返回实际端口与优雅关闭句柄。
pub(crate) fn spawn_server(
    listener: StdTcpListener,
    backend: Arc<dyn WebBackend>,
    token: String,
) -> AppResult<(u16, tokio::sync::oneshot::Sender<()>)> {
    let addr: SocketAddr = listener.local_addr()?;
    listener.set_nonblocking(true)?;
    let (shutdown_tx, shutdown_rx) = tokio::sync::oneshot::channel();
    let router = build_router(backend, token);
    spawn_detached(async move {
        let listener = match tokio::net::TcpListener::from_std(listener) {
            Ok(listener) => listener,
            Err(err) => {
                log::warn!("Web 悬浮窗监听器初始化失败：{err}");
                return;
            }
        };
        let serve = axum::serve(listener, router).with_graceful_shutdown(async move {
            let _ = shutdown_rx.await;
        });
        if let Err(err) = serve.await {
            log::warn!("Web 悬浮窗服务异常退出：{err}");
        }
    });
    Ok((addr.port(), shutdown_tx))
}

pub fn info(state: &AppState) -> WebOverlayInfo {
    let settings = state.settings.read().unwrap();
    let port = settings.overlay.web_overlay_port;
    let token = settings.overlay.web_overlay_token.clone();
    let lan = local_ip().unwrap_or_else(|| "127.0.0.1".into());
    WebOverlayInfo {
        enabled: settings.overlay.web_overlay_enabled || settings.overlay.remote_control_enabled,
        port,
        url: format!("http://127.0.0.1:{port}/overlay?token={token}"),
        remote_url: format!("http://{lan}:{port}/remote?token={token}"),
        token,
    }
}

fn build_router(backend: Arc<dyn WebBackend>, token: String) -> Router {
    let ctx = Ctx { backend, token };
    Router::new()
        .route("/overlay", get(overlay_page))
        .route("/remote", get(remote_page))
        .route("/ws", get(ws_handler))
        .route("/api/status", get(api_status))
        .route("/api/start", post(api_start))
        .route("/api/stop", post(api_stop))
        .route("/api/pause", post(api_pause))
        .route("/api/resume", post(api_resume))
        .with_state(ctx)
}

fn bearer_token(headers: &HeaderMap) -> Option<String> {
    let raw = headers.get(AUTHORIZATION)?.to_str().ok()?;
    let (scheme, token) = raw.split_once(' ')?;
    scheme.eq_ignore_ascii_case("bearer").then(|| token.trim().to_string())
}

fn constant_time_eq(a: &str, b: &str) -> bool {
    let (a, b) = (a.as_bytes(), b.as_bytes());
    if a.len() != b.len() {
        return false;
    }
    a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

fn authorized(ctx: &Ctx, query_token: Option<&str>, headers: &HeaderMap) -> bool {
    if ctx.token.is_empty() {
        return false;
    }
    let candidate = query_token.map(str::to_string).or_else(|| bearer_token(headers));
    candidate.is_some_and(|provided| constant_time_eq(&ctx.token, provided.trim()))
}

fn unauthorized() -> Response {
    (
        StatusCode::UNAUTHORIZED,
        Json(json!({ "ok": false, "error": { "kind": "error", "code": "overlay.unauthorized", "message": "无效的访问令牌" } })),
    )
        .into_response()
}

fn unauthorized_page() -> Response {
    (
        StatusCode::UNAUTHORIZED,
        Html("<!doctype html><html lang=\"zh-CN\"><meta charset=\"utf-8\"><title>401</title><body><p>无效的访问令牌</p></body></html>"),
    )
        .into_response()
}

fn sanitize_css_value(input: Option<&str>, fallback: &str) -> String {
    match input {
        Some(value)
            if !value.is_empty()
                && value.len() <= 64
                && value.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '#' | '(' | ')' | ',' | '.' | '%' | ' ' | '-')) =>
        {
            value.to_string()
        }
        _ => fallback.to_string(),
    }
}

async fn overlay_page(
    AxumState(ctx): AxumState<Ctx>,
    headers: HeaderMap,
    Query(query): Query<PageQuery>,
) -> Response {
    if !authorized(&ctx, query.token.as_deref(), &headers) {
        return unauthorized_page();
    }
    Html(render_overlay_html(&query)).into_response()
}

async fn remote_page(
    AxumState(ctx): AxumState<Ctx>,
    headers: HeaderMap,
    Query(query): Query<AuthQuery>,
) -> Response {
    if !authorized(&ctx, query.token.as_deref(), &headers) {
        return unauthorized_page();
    }
    Html(REMOTE_HTML).into_response()
}

async fn ws_handler(
    AxumState(ctx): AxumState<Ctx>,
    headers: HeaderMap,
    Query(query): Query<AuthQuery>,
    ws: WebSocketUpgrade,
) -> Response {
    if !authorized(&ctx, query.token.as_deref(), &headers) {
        return unauthorized();
    }
    ws.on_upgrade(move |socket| handle_socket(socket, ctx))
}

async fn handle_socket(mut socket: WebSocket, ctx: Ctx) {
    let mut events = ctx.backend.subscribe();
    let initial = json!({ "type": "pipeline-state", "payload": ctx.backend.pipeline_state() });
    if socket.send(Message::Text(initial.to_string().into())).await.is_err() {
        return;
    }
    loop {
        tokio::select! {
            event = events.recv() => match event {
                Ok(text) => {
                    if socket.send(Message::Text(text.into())).await.is_err() {
                        break;
                    }
                }
                Err(broadcast::error::RecvError::Lagged(_)) => continue,
                Err(broadcast::error::RecvError::Closed) => break,
            },
            incoming = socket.recv() => match incoming {
                Some(Ok(Message::Close(_))) | None => break,
                Some(Err(_)) => break,
                Some(Ok(_)) => {}
            },
        }
    }
}

async fn api_status(
    AxumState(ctx): AxumState<Ctx>,
    headers: HeaderMap,
    Query(query): Query<AuthQuery>,
) -> Response {
    if !authorized(&ctx, query.token.as_deref(), &headers) {
        return unauthorized();
    }
    status_response(&ctx)
}

fn status_response(ctx: &Ctx) -> Response {
    let settings = ctx.backend.settings();
    let state = ctx.backend.pipeline_state();
    Json(json!({
        "ok": true,
        "state": state,
        "privacyMode": !settings.history.enabled,
        "sourceLanguage": settings.translation.source_language,
        "targetLanguage": settings.translation.target_language,
        "overlay": {
            "showOriginal": settings.overlay.show_original,
            "showTranslation": settings.overlay.show_translation,
            "windowMode": settings.overlay.window_mode,
        },
    }))
    .into_response()
}

fn action_response(ctx: &Ctx, result: AppResult<PipelineState>) -> Response {
    let privacy = !ctx.backend.settings().history.enabled;
    match result {
        Ok(state) => Json(json!({ "ok": true, "state": state, "privacyMode": privacy })).into_response(),
        Err(err) => {
            let state = ctx.backend.pipeline_state();
            (StatusCode::CONFLICT, Json(json!({ "ok": false, "error": err, "state": state, "privacyMode": privacy }))).into_response()
        }
    }
}

async fn api_start(
    AxumState(ctx): AxumState<Ctx>,
    headers: HeaderMap,
    Query(query): Query<AuthQuery>,
) -> Response {
    if !authorized(&ctx, query.token.as_deref(), &headers) {
        return unauthorized();
    }
    let result = ctx.backend.start().await;
    action_response(&ctx, result)
}

async fn api_stop(
    AxumState(ctx): AxumState<Ctx>,
    headers: HeaderMap,
    Query(query): Query<AuthQuery>,
) -> Response {
    if !authorized(&ctx, query.token.as_deref(), &headers) {
        return unauthorized();
    }
    let result = ctx.backend.stop().await;
    action_response(&ctx, result)
}

async fn api_pause(
    AxumState(ctx): AxumState<Ctx>,
    headers: HeaderMap,
    Query(query): Query<AuthQuery>,
) -> Response {
    if !authorized(&ctx, query.token.as_deref(), &headers) {
        return unauthorized();
    }
    let result = ctx.backend.pause().await;
    action_response(&ctx, result)
}

async fn api_resume(
    AxumState(ctx): AxumState<Ctx>,
    headers: HeaderMap,
    Query(query): Query<AuthQuery>,
) -> Response {
    if !authorized(&ctx, query.token.as_deref(), &headers) {
        return unauthorized();
    }
    let result = ctx.backend.resume().await;
    action_response(&ctx, result)
}

fn render_overlay_html(query: &PageQuery) -> String {
    let font_size = query.font_size.unwrap_or(28).clamp(12, 120);
    let color = sanitize_css_value(query.color.as_deref(), "#ffffff");
    let bg = sanitize_css_value(query.bg.as_deref(), "rgba(8, 12, 18, 0.78)");
    let align = match query.align.as_deref() {
        Some("left") => "left",
        Some("right") => "right",
        _ => "center",
    };
    let rtl = query.dir.as_deref() == Some("rtl") || query.lang.as_deref().is_some_and(is_rtl_lang);
    let dir = if rtl { "rtl" } else { "ltr" };
    let max_lines = query.max_lines.unwrap_or(6).clamp(1, 20);
    let show_original = if query.show_original.as_deref() == Some("0") { "0" } else { "1" };
    let mut html = String::with_capacity(9000);
    html.push_str("<!doctype html><html lang=\"zh-CN\" dir=\"");
    html.push_str(dir);
    html.push_str("\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width, initial-scale=1\"><title>Shio Overlay</title><style>");
    html.push_str(&format!(
        "html,body{{height:100%;margin:0;background:transparent;overflow:hidden;font-family:'Segoe UI','Microsoft YaHei UI','PingFang SC','Noto Sans SC',sans-serif;color:{color};}}#app{{box-sizing:border-box;height:100%;display:flex;flex-direction:column;justify-content:flex-end;padding:12px;}}#stage{{box-sizing:border-box;max-height:100%;display:flex;flex-direction:column;gap:8px;background:{bg};border-radius:16px;padding:14px 18px;overflow:hidden;}}#status{{display:flex;align-items:center;gap:8px;font-size:12px;opacity:.85;}}#dot{{width:8px;height:8px;border-radius:999px;background:#8b95a5;flex:none;}}#dot.listening{{background:#22c55e;}}#dot.recognizing,#dot.translating,#dot.reconnecting{{background:#f59e0b;}}#dot.error{{background:#ef4444;}}#dot.paused{{background:#94a3b8;}}#level{{display:inline-flex;align-items:flex-end;gap:2px;height:12px;}}#level i{{display:block;width:2.5px;height:3px;border-radius:999px;background:#2dd4bf;transition:height .1s ease-out;}}#privacy{{margin-inline-start:auto;border:1px solid rgba(245,158,11,.55);color:#fcd34d;border-radius:999px;padding:1px 8px;font-size:11px;}}#lines{{display:flex;flex-direction:column;gap:6px;overflow-y:auto;text-align:{align};}}#lines::-webkit-scrollbar{{width:0;height:0;}}.line{{display:flex;flex-direction:column;gap:2px;opacity:.62;transition:opacity .2s ease;}}.line.latest{{opacity:1;}}.line p{{margin:0;white-space:pre-wrap;word-break:break-word;line-height:1.35;text-shadow:0 2px 10px rgba(0,0,0,.65);}}.translated{{font-size:{font_size}px;font-weight:600;letter-spacing:-.01em;}}.original{{font-size:{small}px;font-weight:400;opacity:.86;}}.extra{{font-size:{small}px;font-weight:400;opacity:.8;}}.interim{{opacity:.9;}}.interim .translated{{font-weight:500;}}.empty{{margin:0;font-size:{small}px;opacity:.8;}}@media (max-width:640px){{#app{{padding:6px;}}#stage{{padding:10px 12px;border-radius:12px;}}.translated{{font-size:{mobile}px;}}}}</style></head><body><div id=\"app\"><div id=\"stage\"><div id=\"status\"><span id=\"dot\" class=\"dot\"></span><span id=\"phase\">待机</span><span id=\"level\" aria-hidden=\"true\"><i></i><i></i><i></i><i></i></span><span id=\"privacy\" hidden>隐私模式</span></div><div id=\"lines\"></div><p id=\"empty\" class=\"empty\">等待音频…</p></div></div>",
        small = (font_size as f64 * 0.78).round().max(10.0) as u32,
        mobile = ((font_size as f64) * 0.8).round().max(12.0) as u32,
    ));
    html.push_str(&format!(
        "<script>window.__SHIO_OVERLAY__={{maxLines:{max_lines},showOriginal:{show_original}}};</script>"
    ));
    html.push_str(OVERLAY_SCRIPT);
    html.push_str("</body></html>");
    html
}

const OVERLAY_SCRIPT: &str = r##"<script>(function(){
  var cfg = window.__SHIO_OVERLAY__ || { maxLines: 6, showOriginal: 1 };
  var token = new URLSearchParams(location.search).get("token") || "";
  var PHASES = { idle: "待机", listening: "监听中", paused: "已暂停", recognizing: "识别中", translating: "翻译中", error: "错误", reconnecting: "重连中" };
  var RTL = /^(ar|he|fa|ur)([-_]|$)/i;
  var state = { lines: [], interim: null, running: false, phase: "idle", level: 0 };
  var linesEl = document.getElementById("lines");
  var emptyEl = document.getElementById("empty");
  var phaseEl = document.getElementById("phase");
  var dotEl = document.getElementById("dot");
  var levelEl = document.getElementById("level");
  var privacyEl = document.getElementById("privacy");
  var bars = Array.prototype.slice.call(levelEl.querySelectorAll("i"));
  function isRtl(lang) { return !!lang && RTL.test(String(lang)); }
  function make(tag, cls, text, lang) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined && text !== null) node.textContent = String(text);
    if (isRtl(lang)) node.dir = "rtl";
    return node;
  }
  function lineNode(seg, cls) {
    var wrap = make("div", "line" + (cls ? " " + cls : ""));
    var showOriginal = cfg.showOriginal !== 0;
    if (seg.translated) {
      wrap.appendChild(make("p", "translated", seg.translated, seg.targetLang));
      if (seg.translatedSecondary) wrap.appendChild(make("p", "extra", seg.translatedSecondary, null));
      if (Array.isArray(seg.translatedExtra)) seg.translatedExtra.forEach(function(text){ if (text) wrap.appendChild(make("p", "extra", text, null)); });
    } else if (seg.translationSkipped) {
      wrap.appendChild(make("p", "translated", "", null));
    } else if (seg.original) {
      wrap.appendChild(make("p", "translated", seg.original, seg.detectedLang));
    }
    if (seg.original && (showOriginal || !seg.translated)) wrap.appendChild(make("p", "original", seg.original, seg.detectedLang));
    return wrap;
  }
  function render() {
    phaseEl.textContent = PHASES[state.phase] || state.phase || "待机";
    dotEl.className = "dot " + (state.phase || "idle");
    bars.forEach(function(bar, i){
      var factor = [0.45, 0.95, 0.65, 0.8][i] || 0.6;
      bar.style.height = Math.max(3, Math.round(state.level * factor * 11)) + "px";
    });
    linesEl.textContent = "";
    var total = state.lines.length + (state.interim ? 1 : 0);
    emptyEl.hidden = total > 0;
    state.lines.forEach(function(seg, i){
      var node = lineNode(seg, i === state.lines.length - 1 && !state.interim ? "latest" : "");
      linesEl.appendChild(node);
    });
    if (state.interim) {
      var inter = state.interim;
      var wrap = make("div", "line latest interim");
      var partial = inter.translated && inter.translated.trim().length > 0 ? inter.translated : "翻译中…";
      wrap.appendChild(make("p", "translated", partial, inter.targetLang));
      if (cfg.showOriginal !== 0 || !inter.translated) wrap.appendChild(make("p", "original", inter.original || "", inter.detectedLang));
      linesEl.appendChild(wrap);
    }
    linesEl.scrollTop = linesEl.scrollHeight;
  }
  function connect() {
    var proto = location.protocol === "https:" ? "wss://" : "ws://";
    var ws = new WebSocket(proto + location.host + "/ws?token=" + encodeURIComponent(token));
    ws.onmessage = function(ev) {
      var msg;
      try { msg = JSON.parse(ev.data); } catch (e) { return; }
      var p = msg.payload || {};
      if (msg.type === "subtitle") {
        state.lines.push(p);
        if (state.lines.length > cfg.maxLines) state.lines = state.lines.slice(-cfg.maxLines);
        if (state.interim && state.interim.original === p.original) state.interim = null;
      } else if (msg.type === "subtitle-interim") {
        state.interim = p;
      } else if (msg.type === "pipeline-state") {
        state.running = !!p.running;
        state.phase = p.phase || "idle";
        if (!p.running) { state.interim = null; state.level = 0; }
      } else if (msg.type === "audio-level") {
        state.level = Math.max(0, Math.min(1, Number(p.rms) || 0));
      } else {
        return;
      }
      render();
    };
    ws.onclose = function() { setTimeout(connect, 2000); };
    ws.onerror = function() { try { ws.close(); } catch (e) {} };
  }
  fetch("/api/status?token=" + encodeURIComponent(token)).then(function(res){ return res.json(); }).then(function(data){
    privacyEl.hidden = !(data && data.privacyMode);
    if (data && data.state) { state.running = !!data.state.running; state.phase = data.state.phase || "idle"; render(); }
  }).catch(function(){});
  render();
  connect();
})();</script>"##;

const REMOTE_HTML: &str = r##"<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"><title>Shio 远程控制</title><style>
:root{color-scheme:dark;--bg:#0b0f14;--card:#121821;--line:#243040;--ink:#e8eef6;--muted:#93a1b5;--accent:#2dd4bf;--danger:#f87171;--warn:#fbbf24;}
*{box-sizing:border-box}html,body{margin:0;background:var(--bg);color:var(--ink);font-family:'Segoe UI','Microsoft YaHei UI','PingFang SC',sans-serif;-webkit-text-size-adjust:100%;}
body{min-height:100dvh;display:flex;flex-direction:column;}
header{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:16px 16px 8px;}
h1{margin:0;font-size:17px;font-weight:600;letter-spacing:.01em;}
h2{margin:0 0 8px;font-size:13px;font-weight:600;color:var(--muted);text-transform:uppercase;letter-spacing:.06em;}
main{padding:8px 16px 24px;display:flex;flex-direction:column;gap:12px;max-width:720px;width:100%;margin:0 auto;}
.card{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:14px;}
.status{display:flex;align-items:center;gap:10px;font-size:15px;font-weight:600;}
.dot{width:10px;height:10px;border-radius:999px;background:#64748b;flex:none;}
.dot.listening{background:#22c55e;box-shadow:0 0 0 4px rgba(34,197,94,.18);}
.dot.recognizing,.dot.translating,.dot.reconnecting{background:#f59e0b;}
.dot.error{background:#ef4444;}
.badge{font-size:11px;font-weight:600;border-radius:999px;padding:3px 9px;border:1px solid var(--line);color:var(--muted);}
.badge.warn{border-color:rgba(251,191,36,.5);color:var(--warn);background:rgba(251,191,36,.08);}
.actions{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px;}
button{appearance:none;border:1px solid var(--line);background:#182230;color:var(--ink);border-radius:12px;min-height:48px;font-size:15px;font-weight:600;padding:10px 12px;touch-action:manipulation;transition:background .15s,border-color .15s,opacity .15s;}
button:active{transform:translateY(1px);}
button:disabled{opacity:.38;}
button.primary{background:rgba(45,212,191,.16);border-color:rgba(45,212,191,.5);color:#99f6e4;}
button.danger{background:rgba(248,113,113,.12);border-color:rgba(248,113,113,.45);color:#fecaca;}
.error{margin:0;font-size:13px;color:#fca5a5;border:1px solid rgba(248,113,113,.4);background:rgba(248,113,113,.08);border-radius:10px;padding:10px 12px;word-break:break-word;}
.lines{display:flex;flex-direction:column;gap:10px;max-height:48dvh;overflow-y:auto;}
.line{display:flex;flex-direction:column;gap:2px;padding-bottom:10px;border-bottom:1px solid rgba(36,48,64,.65);}
.line:last-child{border-bottom:none;padding-bottom:0;}
.translated{margin:0;font-size:15px;font-weight:600;line-height:1.4;white-space:pre-wrap;word-break:break-word;}
.original{margin:0;font-size:12.5px;color:var(--muted);line-height:1.4;white-space:pre-wrap;word-break:break-word;}
.empty{margin:0;font-size:13px;color:var(--muted);}
footer{padding:0 16px 18px;font-size:11.5px;color:var(--muted);text-align:center;}
@media (min-width:640px){.actions{grid-template-columns:repeat(4,minmax(0,1fr));}}
</style></head><body>
<header><h1>Shio 远程控制</h1><span id="privacy" class="badge warn" hidden>隐私模式</span></header>
<main>
  <section class="card status"><span id="dot" class="dot"></span><span id="phase">待机</span></section>
  <p id="error" class="error" hidden></p>
  <section class="actions">
    <button id="start" class="primary" type="button">开始</button>
    <button id="pause" type="button">暂停</button>
    <button id="resume" type="button">继续</button>
    <button id="stop" class="danger" type="button">停止</button>
  </section>
  <section class="card"><h2>最近字幕</h2><div id="lines" class="lines"><p class="empty">暂无字幕</p></div></section>
</main>
<footer>Shio 本地远程控制 · 仅限同一局域网使用</footer>
<script>(function(){
  var token = new URLSearchParams(location.search).get("token") || "";
  var $ = function(id){ return document.getElementById(id); };
  var phaseEl = $("phase"), dotEl = $("dot"), privacyEl = $("privacy"), linesEl = $("lines"), errorEl = $("error");
  var buttons = { start: $("start"), pause: $("pause"), resume: $("resume"), stop: $("stop") };
  var PHASES = { idle: "待机", listening: "监听中", paused: "已暂停", recognizing: "识别中", translating: "翻译中", error: "错误", reconnecting: "重连中" };
  var RTL = /^(ar|he|fa|ur)([-_]|$)/i;
  var state = { running: false, phase: "idle", error: null };
  var privacy = false, lines = [], busy = false;
  function isRtl(lang){ return !!lang && RTL.test(String(lang)); }
  function applyStatus(data) {
    if (data) {
      if (data.state) state = data.state;
      if (typeof data.privacyMode === "boolean") privacy = data.privacyMode;
    }
    phaseEl.textContent = PHASES[state.phase] || state.phase || "待机";
    dotEl.className = "dot " + (state.phase || "idle");
    privacyEl.hidden = !privacy;
    buttons.start.disabled = busy || !!state.running;
    buttons.stop.disabled = busy || !state.running;
    buttons.pause.disabled = busy || !state.running || state.phase === "paused";
    buttons.resume.disabled = busy || !state.running || state.phase !== "paused";
    if (state.error) { errorEl.textContent = state.error; errorEl.hidden = false; } else if (!busy) { errorEl.hidden = true; }
  }
  function api(path, method) {
    return fetch(path + "?token=" + encodeURIComponent(token), { method: method || "GET" }).then(function(res){
      return res.json().catch(function(){ return {}; }).then(function(body){
        if (!res.ok) { throw new Error((body && body.error && body.error.message) || ("HTTP " + res.status)); }
        return body;
      });
    });
  }
  function act(path) {
    if (busy) return;
    busy = true; applyStatus(null);
    api(path, "POST").then(function(body){ busy = false; applyStatus(body); }).catch(function(err){ busy = false; errorEl.textContent = err.message || String(err); errorEl.hidden = false; applyStatus(null); });
  }
  buttons.start.onclick = function(){ act("/api/start"); };
  buttons.stop.onclick = function(){ act("/api/stop"); };
  buttons.pause.onclick = function(){ act("/api/pause"); };
  buttons.resume.onclick = function(){ act("/api/resume"); };
  function renderLines() {
    linesEl.textContent = "";
    if (lines.length === 0) { var p = document.createElement("p"); p.className = "empty"; p.textContent = "暂无字幕"; linesEl.appendChild(p); return; }
    lines.forEach(function(seg){
      var item = document.createElement("div"); item.className = "line";
      var tr = document.createElement("p"); tr.className = "translated"; tr.textContent = seg.translated || (seg.translationSkipped ? "" : seg.original || ""); if (isRtl(seg.targetLang)) tr.dir = "rtl";
      var or = document.createElement("p"); or.className = "original"; or.textContent = seg.original || ""; if (isRtl(seg.detectedLang)) or.dir = "rtl";
      item.appendChild(tr); item.appendChild(or); linesEl.appendChild(item);
    });
    linesEl.scrollTop = linesEl.scrollHeight;
  }
  function connect() {
    var proto = location.protocol === "https:" ? "wss://" : "ws://";
    var ws = new WebSocket(proto + location.host + "/ws?token=" + encodeURIComponent(token));
    ws.onmessage = function(ev) {
      var msg;
      try { msg = JSON.parse(ev.data); } catch (e) { return; }
      if (msg.type === "pipeline-state") { applyStatus({ state: msg.payload }); }
      else if (msg.type === "subtitle") { lines.push(msg.payload); if (lines.length > 30) lines = lines.slice(-30); renderLines(); }
    };
    ws.onclose = function(){ setTimeout(connect, 2000); };
    ws.onerror = function(){ try { ws.close(); } catch (e) {} };
  }
  api("/api/status").then(applyStatus).catch(function(err){ errorEl.textContent = err.message || String(err); errorEl.hidden = false; });
  connect();
})();</script></body></html>"##;

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::settings::HistorySettings;
    use crate::domain::subtitle::PipelinePhase;
    use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
    use std::sync::Mutex;
    use std::time::Duration;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    struct TestBackend {
        settings: Mutex<Settings>,
        state: Arc<Mutex<PipelineState>>,
        events: broadcast::Sender<String>,
        start_calls: AtomicUsize,
        stop_calls: AtomicUsize,
        pause_calls: AtomicUsize,
        resume_calls: AtomicUsize,
        fail_start: AtomicBool,
    }

    impl TestBackend {
        fn new() -> Arc<Self> {
            let (events, _) = broadcast::channel(32);
            let settings = Settings { history: HistorySettings { enabled: false, ..HistorySettings::default() }, ..Settings::default() };
            Arc::new(Self {
                settings: Mutex::new(settings),
                state: Arc::new(Mutex::new(PipelineState { running: true, session_id: Some(7), phase: PipelinePhase::Listening, error: None })),
                events,
                start_calls: AtomicUsize::new(0),
                stop_calls: AtomicUsize::new(0),
                pause_calls: AtomicUsize::new(0),
                resume_calls: AtomicUsize::new(0),
                fail_start: AtomicBool::new(false),
            })
        }
    }

    impl WebBackend for TestBackend {
        fn settings(&self) -> Settings {
            self.settings.lock().unwrap().clone()
        }
        fn pipeline_state(&self) -> PipelineState {
            self.state.lock().unwrap().clone()
        }
        fn start(&self) -> ActionFuture {
            self.start_calls.fetch_add(1, Ordering::SeqCst);
            let fail = self.fail_start.load(Ordering::SeqCst);
            let state = self.state.clone();
            Box::pin(async move {
                if fail {
                    return Err(AppError::coded("pipeline.busy", "已有翻译会话正在运行"));
                }
                let mut next = state.lock().unwrap().clone();
                next.running = true;
                next.phase = PipelinePhase::Listening;
                *state.lock().unwrap() = next.clone();
                Ok(next)
            })
        }
        fn stop(&self) -> ActionFuture {
            self.stop_calls.fetch_add(1, Ordering::SeqCst);
            let state = self.state.clone();
            Box::pin(async move {
                let next = PipelineState::idle();
                *state.lock().unwrap() = next.clone();
                Ok(next)
            })
        }
        fn pause(&self) -> ActionFuture {
            self.pause_calls.fetch_add(1, Ordering::SeqCst);
            let state = self.state.clone();
            Box::pin(async move {
                let mut next = state.lock().unwrap().clone();
                next.phase = PipelinePhase::Paused;
                *state.lock().unwrap() = next.clone();
                Ok(next)
            })
        }
        fn resume(&self) -> ActionFuture {
            self.resume_calls.fetch_add(1, Ordering::SeqCst);
            let state = self.state.clone();
            Box::pin(async move {
                let mut next = state.lock().unwrap().clone();
                next.phase = PipelinePhase::Listening;
                *state.lock().unwrap() = next.clone();
                Ok(next)
            })
        }
        fn subscribe(&self) -> broadcast::Receiver<String> {
            self.events.subscribe()
        }
    }

    fn start_test_server(backend: Arc<dyn WebBackend>, token: &str) -> (u16, tokio::sync::oneshot::Sender<()>) {
        let listener = StdTcpListener::bind("127.0.0.1:0").unwrap();
        spawn_server(listener, backend, token.to_string()).unwrap()
    }

    fn client() -> reqwest::Client {
        reqwest::Client::builder().timeout(Duration::from_secs(5)).build().unwrap()
    }

    #[test]
    fn rtl_detection_matches_rtl_language_codes() {
        for lang in ["ar", "ar-SA", "AR_eg", "he", "he-IL", "fa", "fa-IR", "ur", "ur-PK"] {
            assert!(is_rtl_lang(lang), "{lang} should be RTL");
        }
        for lang in ["", "zh", "zh-CN", "en", "ja", "arx", "hebrew", "farsi"] {
            assert!(!is_rtl_lang(lang), "{lang} should be LTR");
        }
    }

    #[test]
    fn server_action_is_idempotent_and_restarts_on_config_change() {
        assert_eq!(server_action(None, false, 17890, ""), ServerAction::Keep);
        assert_eq!(server_action(Some((17890, "t")), false, 17890, "t"), ServerAction::Stop);
        assert_eq!(server_action(None, true, 17890, "t"), ServerAction::Restart);
        assert_eq!(server_action(Some((17890, "t")), true, 17890, "t"), ServerAction::Keep);
        assert_eq!(server_action(Some((17890, "t")), true, 17891, "t"), ServerAction::Restart);
        assert_eq!(server_action(Some((17890, "t")), true, 17890, "other"), ServerAction::Restart);
        assert_eq!(server_action(Some((17890, "")), true, 17890, ""), ServerAction::Restart);
    }

    #[test]
    fn overlay_html_applies_style_query_and_direction() {
        let rtl = PageQuery { token: Some("t".into()), font_size: Some(40), color: Some("#ffcc00".into()), bg: Some("transparent".into()), align: Some("left".into()), lang: Some("ar-SA".into()), ..PageQuery::default() };
        let html = render_overlay_html(&rtl);
        assert!(html.starts_with("<!doctype html><html lang=\"zh-CN\" dir=\"rtl\""));
        assert!(html.contains("font-size:40px"));
        assert!(html.contains("color:#ffcc00"));
        assert!(html.contains("background:transparent"));
        assert!(html.contains("text-align:left"));
        assert!(html.contains("/ws?token="));
        assert!(!html.contains("http://"));
        let ltr = render_overlay_html(&PageQuery { lang: Some("zh-CN".into()), font_size: Some(9999), color: Some("red;}</style><script>".into()), ..PageQuery::default() });
        assert!(ltr.contains("dir=\"ltr\""));
        assert!(ltr.contains("font-size:120px"));
        assert!(!ltr.contains("</style><script>"));
        assert!(ltr.contains("color:#ffffff"));
        let explicit = render_overlay_html(&PageQuery { dir: Some("rtl".into()), ..PageQuery::default() });
        assert!(explicit.contains("dir=\"rtl\""));
    }

    #[tokio::test]
    async fn overlay_page_rejects_bad_tokens_and_serves_html_with_valid_token() {
        let backend: Arc<dyn WebBackend> = TestBackend::new();
        let (port, shutdown) = start_test_server(backend, "secret-token");
        let base = format!("http://127.0.0.1:{port}");
        let client = client();

        let missing = client.get(format!("{base}/overlay")).send().await.unwrap();
        assert_eq!(missing.status(), StatusCode::UNAUTHORIZED);
        let wrong = client.get(format!("{base}/overlay?token=nope")).send().await.unwrap();
        assert_eq!(wrong.status(), StatusCode::UNAUTHORIZED);

        let ok = client
            .get(format!("{base}/overlay?token=secret-token&fontSize=32&color=%23ffcc00&align=right"))
            .send()
            .await
            .unwrap();
        assert_eq!(ok.status(), StatusCode::OK);
        assert!(ok.headers().get("content-type").unwrap().to_str().unwrap().starts_with("text/html"));
        let body = ok.text().await.unwrap();
        assert!(body.contains("<!doctype html>"));
        assert!(body.contains("font-size:32px"));
        assert!(body.contains("color:#ffcc00"));
        assert!(body.contains("text-align:right"));
        assert!(body.contains("/ws?token="));

        let remote = client.get(format!("{base}/remote?token=secret-token")).send().await.unwrap();
        assert_eq!(remote.status(), StatusCode::OK);
        let remote_body = remote.text().await.unwrap();
        assert!(remote_body.contains("远程控制"));
        assert!(remote_body.contains("/api/start"));
        let remote_bad = client.get(format!("{base}/remote?token=bad")).send().await.unwrap();
        assert_eq!(remote_bad.status(), StatusCode::UNAUTHORIZED);

        let _ = shutdown.send(());
    }

    #[tokio::test]
    async fn api_status_requires_token_and_reports_privacy_and_state() {
        let backend: Arc<dyn WebBackend> = TestBackend::new();
        let (port, shutdown) = start_test_server(backend, "status-token");
        let base = format!("http://127.0.0.1:{port}");
        let client = client();

        let denied = client.get(format!("{base}/api/status")).send().await.unwrap();
        assert_eq!(denied.status(), StatusCode::UNAUTHORIZED);
        let denied_body: serde_json::Value = denied.json().await.unwrap();
        assert_eq!(denied_body["error"]["code"], "overlay.unauthorized");

        let query = client.get(format!("{base}/api/status?token=status-token")).send().await.unwrap();
        assert_eq!(query.status(), StatusCode::OK);
        let body: serde_json::Value = query.json().await.unwrap();
        assert_eq!(body["ok"], true);
        assert_eq!(body["state"]["running"], true);
        assert_eq!(body["state"]["sessionId"], 7);
        assert_eq!(body["state"]["phase"], "listening");
        assert_eq!(body["privacyMode"], true);

        let bearer = client
            .get(format!("{base}/api/status"))
            .header("Authorization", "Bearer status-token")
            .send()
            .await
            .unwrap();
        assert_eq!(bearer.status(), StatusCode::OK);
        let wrong_bearer = client
            .get(format!("{base}/api/status"))
            .header("Authorization", "Bearer other-token")
            .send()
            .await
            .unwrap();
        assert_eq!(wrong_bearer.status(), StatusCode::UNAUTHORIZED);

        let _ = shutdown.send(());
    }

    #[tokio::test]
    async fn api_actions_require_token_drive_backend_and_report_errors() {
        let backend = TestBackend::new();
        let dyn_backend: Arc<dyn WebBackend> = backend.clone();
        let (port, shutdown) = start_test_server(dyn_backend, "action-token");
        let base = format!("http://127.0.0.1:{port}");
        let client = client();

        let denied = client.post(format!("{base}/api/start?token=wrong")).send().await.unwrap();
        assert_eq!(denied.status(), StatusCode::UNAUTHORIZED);
        assert_eq!(backend.start_calls.load(Ordering::SeqCst), 0);

        let stop = client.post(format!("{base}/api/stop?token=action-token")).send().await.unwrap();
        assert_eq!(stop.status(), StatusCode::OK);
        let stop_body: serde_json::Value = stop.json().await.unwrap();
        assert_eq!(stop_body["ok"], true);
        assert_eq!(stop_body["state"]["running"], false);
        assert_eq!(backend.stop_calls.load(Ordering::SeqCst), 1);

        let start = client.post(format!("{base}/api/start?token=action-token")).send().await.unwrap();
        assert_eq!(start.status(), StatusCode::OK);
        let start_body: serde_json::Value = start.json().await.unwrap();
        assert_eq!(start_body["state"]["running"], true);
        assert_eq!(start_body["state"]["phase"], "listening");
        assert_eq!(backend.start_calls.load(Ordering::SeqCst), 1);

        let pause = client.post(format!("{base}/api/pause?token=action-token")).send().await.unwrap();
        let pause_body: serde_json::Value = pause.json().await.unwrap();
        assert_eq!(pause_body["state"]["phase"], "paused");
        assert_eq!(backend.pause_calls.load(Ordering::SeqCst), 1);
        let resume = client.post(format!("{base}/api/resume?token=action-token")).send().await.unwrap();
        let resume_body: serde_json::Value = resume.json().await.unwrap();
        assert_eq!(resume_body["state"]["phase"], "listening");
        assert_eq!(backend.resume_calls.load(Ordering::SeqCst), 1);

        backend.fail_start.store(true, Ordering::SeqCst);
        let failed = client.post(format!("{base}/api/start?token=action-token")).send().await.unwrap();
        assert_eq!(failed.status(), StatusCode::CONFLICT);
        let failed_body: serde_json::Value = failed.json().await.unwrap();
        assert_eq!(failed_body["ok"], false);
        assert_eq!(failed_body["error"]["code"], "pipeline.busy");
        assert_eq!(failed_body["state"]["running"], true);

        let _ = shutdown.send(());
    }

    async fn read_http_headers(stream: &mut tokio::net::TcpStream) -> String {
        let mut buf = Vec::new();
        let mut byte = [0u8; 1];
        loop {
            stream.read_exact(&mut byte).await.unwrap();
            buf.push(byte[0]);
            if buf.ends_with(b"\r\n\r\n") {
                break;
            }
        }
        String::from_utf8(buf).unwrap()
    }

    async fn read_ws_text_frame(stream: &mut tokio::net::TcpStream) -> String {
        let mut head = [0u8; 2];
        stream.read_exact(&mut head).await.unwrap();
        assert_eq!(head[0] & 0x0f, 0x1, "expected text frame");
        let mut len = (head[1] & 0x7f) as usize;
        if len == 126 {
            let mut ext = [0u8; 2];
            stream.read_exact(&mut ext).await.unwrap();
            len = u16::from_be_bytes(ext) as usize;
        } else if len == 127 {
            let mut ext = [0u8; 8];
            stream.read_exact(&mut ext).await.unwrap();
            len = u64::from_be_bytes(ext) as usize;
        }
        let mut payload = vec![0u8; len];
        stream.read_exact(&mut payload).await.unwrap();
        String::from_utf8(payload).unwrap()
    }

    async fn send_ws_upgrade(port: u16, path: &str) -> tokio::net::TcpStream {
        let mut stream = tokio::net::TcpStream::connect(("127.0.0.1", port)).await.unwrap();
        let request = format!(
            "GET {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n"
        );
        stream.write_all(request.as_bytes()).await.unwrap();
        stream
    }

    #[tokio::test]
    async fn websocket_rejects_bad_token_and_forwards_broadcast_events() {
        let backend = TestBackend::new();
        let dyn_backend: Arc<dyn WebBackend> = backend.clone();
        let (port, shutdown) = start_test_server(dyn_backend, "ws-token");

        let mut bad = send_ws_upgrade(port, "/ws?token=wrong").await;
        let bad_headers = read_http_headers(&mut bad).await;
        assert!(bad_headers.starts_with("HTTP/1.1 401"), "unexpected response: {bad_headers}");

        let mut stream = send_ws_upgrade(port, "/ws?token=ws-token").await;
        let headers = read_http_headers(&mut stream).await;
        assert!(headers.starts_with("HTTP/1.1 101"), "unexpected response: {headers}");

        let initial = tokio::time::timeout(Duration::from_secs(5), read_ws_text_frame(&mut stream)).await.unwrap();
        let initial: serde_json::Value = serde_json::from_str(&initial).unwrap();
        assert_eq!(initial["type"], "pipeline-state");
        assert_eq!(initial["payload"]["running"], true);

        let event = json!({ "type": "subtitle", "payload": { "id": 11, "original": "hello", "translated": "你好" } }).to_string();
        backend.events.send(event.clone()).unwrap();
        let forwarded = tokio::time::timeout(Duration::from_secs(5), read_ws_text_frame(&mut stream)).await.unwrap();
        let forwarded: serde_json::Value = serde_json::from_str(&forwarded).unwrap();
        assert_eq!(forwarded["type"], "subtitle");
        assert_eq!(forwarded["payload"]["id"], 11);
        assert_eq!(forwarded["payload"]["translated"], "你好");

        let level = json!({ "type": "audio-level", "payload": { "rms": 0.42 } }).to_string();
        backend.events.send(level).unwrap();
        let forwarded = tokio::time::timeout(Duration::from_secs(5), read_ws_text_frame(&mut stream)).await.unwrap();
        let forwarded: serde_json::Value = serde_json::from_str(&forwarded).unwrap();
        assert_eq!(forwarded["type"], "audio-level");
        assert!((forwarded["payload"]["rms"].as_f64().unwrap() - 0.42).abs() < 1e-6);

        let _ = shutdown.send(());
    }
}

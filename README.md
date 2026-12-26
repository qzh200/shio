# Shio

实时音频翻译桌面软件：把系统声音或麦克风输入实时转成双语字幕，叠加在置顶悬浮窗里，并写入历史记录。Tauri 2 + Rust 后端，React 18 + TypeScript + Tailwind CSS 前端。

## 功能

- **实时翻译**：会话控制台展示阶段（待机 / 监听中 / 已暂停 / 识别中 / 翻译中 / 错误）、统计与 32 段电平；字幕流自动跟随、可暂停跟随并「回到最新」，原文先上屏、译文返回后替换，失败段可重试，单条可复制，保留最近 200 条。
- **暂停 / 继续**：运行中暂停采集与翻译（会话保持打开），继续沿用同一会话；运行中切换音频来源需确认并重启会话。
- **翻译与识别**：本地 Whisper（官方 / 镜像下载、大小与 SHA256 校验）或 OpenAI 兼容 ASR；Google（429/403 自动回退备用端点）、DeepL、Microsoft、LLM（带上文与术语表）、LibreTranslate；静音幻觉过滤。
- **网络代理**：自动识别系统代理与环境变量、自定义 HTTP / HTTPS / SOCKS 代理（支持认证）、关闭代理直连；统一作用于翻译、识别、模型下载与检查更新。
- **悬浮字幕窗**：无边框透明置顶，可拖动、拖拽边缘调整尺寸并自动记住、锁定、点击穿透、三种位置预设；悬浮窗内设置按钮可调背景色、文字颜色、不透明度、字号、最大行数、高对比与显示原文；悬停 HUD 与点击穿透角标；空闲自动淡出。
- **历史记录**：SQLite 存储会话与字幕，全文搜索（标题/原文/译文/日期/语言），200 条分页，重命名、收藏筛选、自动标题、删除单条字幕/会话、清空历史，导出 Markdown / SRT / WebVTT，失败段重试。
- **设置**：8 个自动保存分区（音频 / 语音识别 / 翻译服务 / 网络代理 / 悬浮窗 / 外观与行为 / 快捷键 / 关于与数据），通过 `patch_settings` 字段级合并并校验；API Key 只存系统凭据库，界面与事件只返回脱敏空值，支持显式清除与分节恢复默认。
- **命令面板与快捷键**：`Ctrl+K` 命令面板（最近使用、页面/设置跳转、会话与悬浮窗操作、主题切换）；全局快捷键可录制与清除（默认 `Ctrl+Shift+Space` 启停、`Ctrl+Shift+P` 暂停、`Ctrl+Shift+H` 悬浮窗、`Ctrl+Shift+O` 原文、`Ctrl+Shift+L` 点击穿透）；`Ctrl+1/2/3` 切页，`?` 快捷键帮助。
- **界面布局与右键菜单**：侧边栏宽度与顶栏高度支持拖拽调整并自动记住；右键菜单提供编辑操作、布局重置与设置入口，悬浮窗右键可打开设置、切换原文/锁定、控制会话与窗口。
- **首次引导 / 更新 / 托盘**：三步引导内联配置引擎；启动静默检查更新、侧栏徽标与设置页安装；托盘菜单按状态动态重建并带勾选项，支持 `--minimized` 自启动、关闭到托盘、窗口尺寸记忆（最小 720×480，显示器工作区不足时临时缩小）。
- **安全与诊断**：设置原子写盘；日志轮转；导出诊断信息；浅色 / 深色 / 跟随系统；单实例。

## 技术栈

Tauri 2（Windows Mica、透明悬浮窗、托盘、单实例、updater、autostart、global-shortcut、window-state、log、dialog、notification）· Rust（tokio、serde、reqwest、rusqlite、wasapi、whisper-rs、keyring、log）· React 18、TypeScript strict、Vite 7、Tailwind CSS 3.4、Radix UI、framer-motion、lucide-react、sonner、TanStack Query。

## 目录

```
src/                      前端（App、components/layout、components/settings、components/ui、
                          features/{live,history,settings,overlay,onboarding}、lib/api、types）
src-tauri/src/            Rust 后端（commands、pipeline、providers、audio、storage、domain、tray）
scripts/check-versions.mjs  校验三处版本号一致
.github/workflows/release.yml  标签发布：构建 NSIS 安装包与 updater 清单
```

依赖方向单向：`commands → pipeline / providers / audio / storage → domain`。领域模型不依赖 Tauri、IO 或 UI；管线通过 trait 注入识别、翻译、采集与历史仓库。

## 后端命令与事件

- 设置：`get_settings`、`patch_settings`、`reset_settings`、`reset_settings_section`、`secret_status`、`clear_api_key`。
- 识别/翻译：`test_asr`、`test_translation`、`engine_readiness`、`list_whisper_models`、`download_whisper_model`、`delete_whisper_model`。
- 会话：`list_audio_devices`、`start_session`、`stop_session`、`pause_session`、`resume_session`、`pipeline_state`。
- 历史：`list_sessions`、`session_segments`、`search_history`、`rename_session`、`retranslate_segment`、`delete_session`、`delete_segment`、`set_session_favorite`、`clear_history`、`export_session`。
- 悬浮窗/窗口：`show_overlay`、`hide_overlay`、`toggle_overlay`、`toggle_overlay_show_original`、`set_overlay_preset`、`set_overlay_click_through`、`reset_overlay_position`、`show_main_window`。
- 应用：`open_data_dir`、`open_logs_dir`、`data_stats`、`app_info`、`shortcut_status`、`check_update`、`install_update`、`export_diagnostics`。
- 事件：`subtitle`、`subtitle-interim`、`pipeline-state`、`pipeline-error`、`audio-level`、`settings-changed`（脱敏）、`model-download`、`update-progress`、`navigate`。

## 开发

前置：Windows（真实音频采集仅支持 Windows WASAPI 回环 / 麦克风）、Node.js 20+、pnpm、Rust 与 MSVC 工具链（本地构建 `whisper-rs` 需要 cmake）。

```bash
pnpm install
pnpm tauri dev        # 完整桌面应用
pnpm typecheck && pnpm build
pnpm check:versions
cd src-tauri && cargo clippy --all-targets -- -D warnings && cargo build
```

## 数据与配置

- `~/.shio/settings.json`：设置原子写盘，不含明文 API Key；旧版本缺字段用默认值。
- `~/.shio/shio.db`：SQLite WAL，`sessions`（含 `title`、`favorite`）与 `segments`，FTS5 全文索引；首段自动生成标题（≤32 字）。
- `~/.shio/models/ggml-*.bin`：本地 Whisper 模型；`~/.shio/logs/shio.log`：轮转日志。
- API Key 存于系统凭据库；`patch_settings` 空值保留已存密钥，仅显式清除或恢复默认会删除。
- 悬浮窗外观与主题立即生效；音频、识别、翻译、代理与分段参数下次开始会话时生效。

## 发布

推送 `v*` 标签或手动触发 `.github/workflows/release.yml`：校验版本号、类型检查、构建 Windows NSIS 安装包并发布草稿 Release（含 `.sig` 与 `latest.json`）。需配置 `TAURI_SIGNING_PRIVATE_KEY`（及可选密码）并替换 `tauri.conf.json` 中的 updater 占位公钥与 `OWNER/REPO` 端点。`package.json`、`src-tauri/Cargo.toml`、`src-tauri/tauri.conf.json` 版本号必须一致。

## 已知限制

- 仅 Windows 真实采集；不支持按应用单独采集或系统/麦克风混音。
- 字幕先显示原文、译文返回后替换，非逐字流式；无说话人分离、虚拟滚动、保留策略或整库导出。
- 界面中文为主，无完整国际化；不强制服务商 × 语言校验。
- Google 免费端点受限流影响，429/403 回退备用端点，仍失败时提示稍后重试或改用其它服务商。
- 自动更新需替换真实 updater 端点、公钥与签名私钥；当前仅产出 Windows NSIS 安装包。

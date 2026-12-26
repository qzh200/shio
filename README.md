# Shio

实时音频翻译桌面软件：把系统声音、麦克风、两者混音或指定应用的声音实时转成双语字幕，叠加在置顶悬浮窗里，并写入历史记录。Tauri 2 + Rust 后端，React 18 + TypeScript + Tailwind CSS 前端。

## 功能

- **实时翻译**：会话控制台展示阶段（待机 / 监听中 / 已暂停 / 识别中 / 翻译中 / 重连中 / 错误）、统计与 32 段电平；虚拟滚动字幕流自动跟随、可暂停跟随并「回到最新」，原文先上屏、译文返回后替换，失败段可重试，单条可复制，保留最近 1000 条。ASR 与翻译两阶段并行，高负载丢弃的段数在界面显示。上次会话异常结束时可选择继续追加或结束。
- **暂停 / 继续**：运行中暂停采集与翻译（会话保持打开），继续沿用同一会话；运行中切换音频来源需确认并重启会话。
- **音频来源**：系统输出回环、麦克风、系统 + 麦克风混音（独立设备、增益与一键静音）、指定应用（Windows 进程回环，按进程名选择）。设备断开时自动重连（指数退避，最多 10 次）。48k/44.1k 输入经抗混叠窗函数 sinc 重采样到 16k。
- **语音识别**：本地 Whisper（tiny / base / small / medium q5_0 / large-v3-turbo q5_0，官方 / 镜像下载，大小与 SHA256 校验，可选 GPU 构建特性 `gpu-vulkan` / `gpu-cuda`）、Sherpa 流式识别（zipformer 中英双语，增量 partial 字幕 + 端点切分，约 189 MB）、OpenAI 兼容 ASR；Silero VAD 门控与静音幻觉过滤；可选说话人分离（Sherpa 说话人嵌入 + 在线余弦聚类，标记「说话人 N」）。
- **翻译与识别**：Google（429/403 自动回退备用端点）、DeepL、Microsoft、LLM（带上文与术语表）、LibreTranslate；翻译失败按退避重试（可配置次数与基础间隔），支持主备服务商链自动降级、LRU 结果缓存、术语表结构化（`原文 => 译文` / CSV，翻译后校验替换）与多术语表配置、双向翻译（同时产出两个目标语言，适配会议场景）。内置自建 LibreTranslate 向导（Docker 命令复制、检测、连接测试）。
- **网络代理**：自动识别系统代理与环境变量、自定义 HTTP / HTTPS / SOCKS 代理（支持认证）、关闭代理直连；统一作用于翻译、识别、模型下载与检查更新。
- **悬浮字幕窗**：无边框透明置顶，可拖动、拖拽边缘调整尺寸并自动记住（按显示器分别记忆位置）、锁定、点击穿透、三种位置预设；样式预设（经典 / 影院 / 极简 / 高对比 / 自定义）、自定义字体、字号随窗口高度与最大行数自动缩放、显示原文/译文切换（译文与原文相同时只显示一行）、关键词高亮（术语表）、说话人标签、方向标签、历史回看滚动与「回到最新」；悬停 HUD 与点击穿透角标；空闲自动淡出。
- **历史记录**：SQLite 存储会话与字幕，全文搜索（标题/原文/译文/日期/语言），会话分页（每页 50）、字幕虚拟滚动（每页 200），重命名、收藏筛选、自动标题、删除单条字幕/会话、清空历史，导出 Markdown / SRT / WebVTT（含次要译文与说话人前缀），整库导出 ZIP，失败段/整会话批量重译；可选保留会话音频（16k 单声道 WAV），点击字幕跳转回放。
- **统计页**：按 7 / 30 / 90 天或全部查看会话数、字幕段数、字数、平均与 P95 延迟、失败段、每日用量柱状图、会话诊断（P50/P95/最大延迟、检测语言）与运行时指标（丢弃段、重试、缓存命中、重连、麦克风静音）。
- **隐私与数据**：隐私模式（不写入历史）、历史保留策略（天数 / 会话数上限，收藏与进行中会话受保护）、备份 / 恢复 ZIP（明文数据库导出 + 脱敏设置 + 音频）、SQLCipher 整库加密开关（AWS-LC 提供方，密钥存系统凭据库，切换后自动重启）、手动立即清理。
- **设置**：8 个自动保存分区（音频 / 语音识别 / 翻译服务 / 网络代理 / 悬浮窗 / 外观与行为 / 快捷键 / 关于与数据），通过 `patch_settings` 字段级合并并校验；API Key 只存系统凭据库，界面与事件只返回脱敏空值，支持显式清除与分节恢复默认。翻译服务、术语表与分段参数运行中修改即时生效（识别引擎、音频来源与模型下次会话生效）。界面支持中文 / English。
- **场景预设**：内置「看视频 / 会议 / 游戏」，可新增自定义预设（音频来源、识别与翻译服务、目标语言、悬浮窗样式），一键切换或通过快捷键轮换。
- **命令面板与快捷键**：`Ctrl+K` 命令面板（最近使用、页面/设置跳转、会话与悬浮窗操作、场景预设、主题切换）；全局快捷键可录制与清除（默认 `Ctrl+Shift+Space` 启停、`Ctrl+Shift+P` 暂停、`Ctrl+Shift+H` 悬浮窗、`Ctrl+Shift+O` 原文、`Ctrl+Shift+L` 点击穿透、`Ctrl+Shift+M` 麦克风静音、`Ctrl+Shift+T` 译文、`Ctrl+Shift+G` 切换目标语言）；`Ctrl+1/2/3/4` 切页（实时 / 历史 / 设置 / 统计），`?` 快捷键帮助。
- **界面布局与右键菜单**：侧边栏宽度与顶栏高度支持拖拽调整并自动记住；右键菜单提供编辑操作、布局重置与设置入口，悬浮窗右键可打开设置、切换原文/锁定、控制会话与窗口。
- **首次引导 / 更新 / 托盘**：三步引导内联配置引擎；启动静默检查更新、侧栏徽标与设置页安装；托盘菜单按状态动态重建并带勾选项（含「显示译文」），支持 `--minimized` 自启动、关闭到托盘、窗口尺寸记忆（最小 720×480，显示器工作区不足时临时缩小）；管线错误在开启通知时发送系统通知。
- **安全与诊断**：设置原子写盘；日志轮转；崩溃日志（`shio-panic.log`）；导出诊断信息（含运行时指标与崩溃日志尾部）；浅色 / 深色 / 跟随系统；单实例。

## 技术栈

Tauri 2（Windows Mica、透明悬浮窗、托盘、单实例、updater、autostart、global-shortcut、window-state、log、dialog、notification、asset protocol）· Rust（tokio、serde、reqwest、rusqlite + SQLCipher / AWS-LC、wasapi、whisper-rs、sherpa-onnx、keyring、zip、log）· React 18、TypeScript strict、Vite 7、Tailwind CSS 3.4、Radix UI、framer-motion、@tanstack/react-query、@tanstack/react-virtual、lucide-react、sonner。

## 目录

```
src/                      前端（App、components/layout、components/settings、components/ui、
                          features/{live,history,settings,overlay,onboarding,stats}、lib/api、lib/i18n、types）
src-tauri/src/            Rust 后端（commands、pipeline、providers、audio、storage、domain、tray）
scripts/check-versions.mjs  校验三处版本号一致
scripts/fetch-sherpa.mjs    下载 sherpa-onnx win-x64 静态 MD 运行库到 src-tauri/vendor/sherpa/lib
.github/workflows/ci.yml    CI：类型检查、lint、前端单测、Rust 测试、clippy、构建
.github/workflows/release.yml  标签发布：构建 NSIS 安装包与 updater 清单
```

依赖方向单向：`commands → pipeline / providers / audio / storage → domain`。领域模型不依赖 Tauri、IO 或 UI；管线通过 trait 注入识别、翻译、采集与历史仓库。

## 后端命令与事件

- 设置：`get_settings`、`patch_settings`、`reset_settings`、`reset_settings_section`、`secret_status`、`clear_api_key`、`apply_scene_preset`、`cycle_scene_preset`、`cycle_target_language`。
- 识别/翻译/模型：`test_asr`、`test_translation`、`engine_readiness`、`list_speech_models`、`download_speech_model`、`delete_speech_model`、`benchmark_asr`、`import_glossary`、`export_glossary`、`clear_translation_cache`、`detect_docker`。
- 会话：`list_audio_devices`、`list_audio_processes`、`start_session(resume)`、`stop_session`、`pause_session`、`resume_session`、`pipeline_state`、`last_open_session`、`end_open_session`、`toggle_mic_mute`。
- 历史/数据：`list_sessions_page`、`session_segments`、`search_history`、`rename_session`、`retranslate_segment`、`retranslate_session`、`delete_session`、`delete_segment`、`set_session_favorite`、`clear_history`、`export_session`、`export_library`、`usage_stats`、`session_diagnostics`、`prune_history`、`backup_data`、`restore_backup`、`session_audio_path`、`set_history_encryption`。
- 悬浮窗/窗口：`show_overlay`、`hide_overlay`、`toggle_overlay`、`toggle_overlay_show_original`、`toggle_overlay_show_translation`、`set_overlay_preset`、`set_overlay_click_through`、`reset_overlay_position`、`show_main_window`。
- 应用：`open_data_dir`、`open_logs_dir`、`data_stats`、`runtime_stats`、`app_info`、`shortcut_status`、`notify_user`、`check_update`、`install_update`、`export_diagnostics`。
- 事件：`subtitle`、`subtitle-interim`、`pipeline-state`、`pipeline-error`、`pipeline-dropped`、`retranslate-progress`、`audio-level`、`settings-changed`（脱敏）、`model-download`、`update-progress`、`navigate`。

## 开发

前置：Windows（真实音频采集仅支持 Windows WASAPI 回环 / 麦克风 / 进程回环）、Node.js 20+、pnpm、Rust 与 MSVC 工具链（本地构建 `whisper-rs`、`aws-lc-rs` 需要 cmake，且 cmake 需在 PATH 中）。

```bash
pnpm install
pnpm fetch:sherpa     # 首次：下载 sherpa-onnx win-x64 静态 MD 运行库（约 100 MB）到 src-tauri/vendor/sherpa/lib
pnpm tauri dev        # 完整桌面应用（tauri 脚本会自动执行 fetch:sherpa）
pnpm typecheck && pnpm lint && pnpm test:unit && pnpm build
pnpm check:versions
cd src-tauri && cargo clippy --all-targets -- -D warnings && cargo test && cargo build
```

说明：

- `sherpa-onnx` crates.io 默认静态库使用 `/MT`，与 Rust / whisper.cpp 的 `/MD` 运行库冲突；`.cargo/config.toml` 通过 `SHERPA_ONNX_LIB_DIR` 指向 `vendor/sherpa/lib` 的 MD 静态库。`pnpm tauri ...` 会自动拉取；直接 `cargo build` 前请先执行 `pnpm fetch:sherpa`。
- 本地 Whisper 默认 CPU 构建；如需 GPU 后端：`cargo build --features gpu-vulkan` 或 `--features gpu-cuda`（并在设置中开启「使用 GPU」，需要对应驱动 / SDK）。
- `src-tauri/.cargo/config.toml` 固定了 whisper.cpp 的 `/O2` 发布优化与 SQLCipher 的自定义提供方编译开关，不要删除。
- 本地数据目录可通过 `SHIO_DATA_DIR` 覆盖。

## 数据与配置

- `~/.shio/settings.json`：设置原子写盘，不含明文 API Key；旧版本缺字段用默认值。
- `~/.shio/shio.db`：SQLite WAL，`sessions`（含 `title`、`favorite`）与 `segments`（含 `translated_secondary`、`target_lang`、`speaker`），FTS5 全文索引；首段自动生成标题（≤32 字）。开启加密后由 SQLCipher 整库加密，密钥存系统凭据库（`db_key`）。
- `~/.shio/audio/session-<id>.wav`：开启「保留会话音频」后写入的 16k 单声道录音，用于历史回放；删除会话 / 清理历史时同步删除。
- `~/.shio/models/`：本地 Whisper 模型（`ggml-*.bin`）；`models/sherpa/<id>/`：Sherpa 流式模型；`models/speaker/<id>/`：说话人嵌入模型。
- `~/.shio/logs/shio.log`：轮转日志；`shio-panic.log`：崩溃日志。
- API Key 存于系统凭据库；`patch_settings` 空值保留已存密钥，仅显式清除或恢复默认会删除。
- 悬浮窗外观、主题与语言立即生效；翻译服务、术语表与分段参数运行中即时生效；音频来源、识别引擎与模型修改下次开始会话时生效。
- 加密开关、备份恢复通过待生效文件（`shio.db.migrating` / `shio.db.restore` / `settings.json.restore` / `audio.restore/`）在下次启动时原子切换并自动重启。

## 发布

推送 `v*` 标签或手动触发 `.github/workflows/release.yml`：校验版本号、类型检查、lint、单元测试、Rust 测试与 clippy、拉取 sherpa-onnx 运行库、构建 Windows NSIS 安装包并发布草稿 Release（含 `.sig` 与 `latest.json`）。需配置 `TAURI_SIGNING_PRIVATE_KEY`（及可选密码）并替换 `tauri.conf.json` 中的 updater 占位公钥与 `OWNER/REPO` 端点（代码签名证书同样需自行配置）。`package.json`、`src-tauri/Cargo.toml`、`src-tauri/tauri.conf.json` 版本号必须一致。

## 已知限制

- 仅 Windows 真实采集（WASAPI 回环 / 麦克风 / 进程回环）；macOS / Linux 采集未实现。
- 字幕先显示原文、译文返回后替换；Sherpa 流式识别提供 partial 原文，Whisper 为整段识别；无逐字译文流式。
- 说话人分离基于分段级说话人嵌入聚类（每段一个说话人），不支持单段内多人交替。
- 双向翻译在同一悬浮窗内同时显示两个目标语言，不提供独立双悬浮窗。
- 界面与英文翻译覆盖前端文案；后端错误信息仍为中文。
- Google 免费端点受限流影响，429/403 回退备用端点，仍失败时提示稍后重试或改用其它服务商。
- 自动更新需替换真实 updater 端点、公钥与签名私钥；当前仅产出 Windows NSIS 安装包。

# Shio

实时音频翻译桌面软件：把系统声音、麦克风、两者混音或指定应用的声音实时转成双语字幕，叠加在置顶悬浮窗里，并写入历史记录。Tauri 2 + Rust 后端，React 18 + TypeScript + Tailwind CSS 前端。

## 功能

- **实时翻译**：会话控制台展示阶段（待机 / 监听中 / 已暂停 / 识别中 / 翻译中 / 重连中 / 错误）、统计与实时电平条（含 VAD 阈值标记）；虚拟滚动字幕流自动跟随、可暂停跟随并「回到最新」，原文先上屏、译文返回后替换，失败段可重试，单条可复制，保留最近 1000 条（超出时提示；隐私模式下不保存）。ASR 与翻译两阶段并行，高负载丢弃的段数在界面显示。上次会话异常结束时可选择继续追加或结束。支持「仅识别」模式（关闭翻译只出原文）、推测翻译（流式 partial 防抖预译，最终段校正）、额外目标语言（每条字幕同时翻译到多个语言）、按说话人映射目标语言、平均延迟拆分为识别 / 翻译两段；侧栏显示隐私模式与服务商降级徽标，页面显示仅识别徽标。指定应用来源支持多选与排除列表，切换来源保留各自上次的设备/应用选择；字幕流内搜索（`Ctrl+F`）支持高亮、匹配计数与上下跳转；书签与离线媒体导入为直接按钮；就绪检查问题按错误码本地化并可直达对应设置分区；运行中尚无字幕时提示首段识别等待时间。
- **暂停 / 继续**：运行中暂停采集与翻译（会话保持打开），继续沿用同一会话；运行中切换音频来源需确认并重启会话。
- **音频来源**：系统输出回环、麦克风、系统 + 麦克风混音（独立设备、增益与一键静音）、指定应用（可多选应用并设置排除列表，按可执行文件名匹配全部同名进程）。设备断开时自动重连（指数退避，最多 10 次）。48k/44.1k 输入经抗混叠窗函数 sinc 重采样到 16k。设置页提供「试音 3 秒」：按当前音频来源采集并显示电平 / 阈值 / 峰值与识别文本，无需开启翻译会话。
- **音频增强与录音**：可选噪声抑制（自适应频谱门限）、自动增益（平滑 + 限幅）、混音回声消除（以系统声音为参考的 NLMS 自适应滤波）；「检测到语音自动开始」待机监听并在持续语音时自动开始会话；「原始质量录音」保留采集端原始采样率，支持导出会话录音。
- **离线媒体导入**：选择 mp3 / wav / flac / ogg / m4a / aac / mp4（容器自动选择音频轨道），后台解码（symphonia）→ 语音分段 → 识别 → 翻译 → 写入新会话；显示解码 / 识别 / 翻译进度并可取消；隐私模式下导入为临时会话（不进入历史列表，可导出后删除，应用重启时自动清理）。
- **语音识别**：本地 Whisper（tiny / base / small / medium q5_0 / large-v3-turbo q5_0，官方 / 镜像下载，大小与 SHA256 校验，可选 GPU 构建特性 `gpu-vulkan` / `gpu-cuda`）、Sherpa 流式识别（zipformer 中英双语，增量 partial 字幕 + 端点切分，约 189 MB）、OpenAI 兼容 ASR；Silero VAD 门控与静音幻觉过滤；支持导入本地 `ggml-*.bin` 模型与按内存 / 核数推荐模型；可选说话人分离（Sherpa 说话人嵌入 + 在线余弦聚类，阈值可调，标记「说话人 N」），支持声纹注册、跨会话匹配与说话人重命名。
- **翻译与识别**：Google（429/403 自动回退备用端点）、DeepL、Microsoft、LLM（OpenAI 兼容）、LibreTranslate、百度翻译、有道智云、腾讯 TMT、Azure Translator、火山翻译、自定义 HTTP 服务商；翻译失败按退避重试（可配置次数与基础间隔），支持主备服务商链自动降级（运行时统计降级与失败次数）、LRU 结果缓存、术语表结构化（`原文 => 译文` / CSV，翻译后校验替换）与多术语表配置、双向翻译（同时产出两个目标语言）。LLM 支持服务预设（Ollama / LM Studio / DeepSeek / SiliconFlow / OpenAI / OpenRouter）、领域预设（通用 / 游戏 / 动漫 / 技术 / 会议）、自定义提示词模板（占位符 `{target}` `{glossary}` `{context}` `{text}`）、温度 / 最大输出 / 上下文条数 / 价格估算配置。内置自建 LibreTranslate 向导（Docker 命令复制、检测、连接测试）。译文偏好记忆：人工编辑保存的译文按原文 + 目标语言记住，后续翻译优先复用（可在翻译服务设置中启用 / 查看 / 删除 / 清空）。
- **自定义 HTTP 翻译服务商协议**：向 `translation.custom.url` 发送 `POST` JSON `{ text, source, target, context, glossary }`；`translation.custom.headers` 附加自定义请求头，配置 API Key 时自动附加 `Authorization: Bearer <key>`；响应需包含 `text`、`translation` 或 `translated` 字段（字符串），非 2xx 或缺少字段返回编码错误。
- **网络代理**：自动识别系统代理与环境变量、自定义 HTTP / HTTPS / SOCKS 代理（支持认证）、关闭代理直连；统一作用于翻译、识别、模型下载、会话总结与检查更新。
- **悬浮字幕窗**：无边框透明置顶，可拖动、拖拽边缘调整尺寸并自动记住（按显示器分别记忆位置）、锁定、点击穿透、位置吸附（顶部居中 / 底部居中 / 四角）、跟随当前活动显示器、单窗或双窗（原文 + 独立译文窗）、并排或堆叠排版、行距 / 阴影 / 描边 / 背景模糊 / 当前句高亮 / RTL 自动方向、固定某条字幕（Pin）、样式预设（经典 / 影院 / 极简 / 高对比 / 自定义）、自定义字体、自动字号、显示原文/译文切换、关键词高亮（术语表）、说话人标签（按说话人配色）、方向标签、历史回看滚动与「回到最新」；悬停/聚焦显示 HUD 与点击穿透角标；空闲自动淡出。悬浮窗内快捷面板仅保留原文/译文、字号、透明度、暂停与锁定，其余外观、布局与 Web 设置在主窗口「设置 → 悬浮窗」中调整。悬浮窗快捷操作：切换目标语言、暂停 / 继续、字号增大 / 减小（顶栏与右键菜单）；设置页提供所见即所得悬浮窗预览，并与悬浮窗内设置面板共用同一份选项与默认值。
- **浏览器 / OBS 悬浮窗与远程控制**：可选本地 HTTP + WebSocket 服务（默认端口 17890，令牌鉴权，可生成 / 复制带令牌的 URL），`/overlay` 为可嵌入 OBS 浏览器源或手机页面的实时字幕页，`/remote` 为手机远程控制页（状态、隐私标识、开始 / 暂停 / 继续 / 停止、最近字幕），并提供令牌保护的 REST 接口 `/api/status`、`/api/start|stop|pause|resume`。
- **历史记录**：SQLite 存储会话与字幕，全文搜索（标题/原文/译文/日期/语言/说话人；≥3 字符 trigram FTS、2 字符 bigram FTS、1 字符 LIKE 回退），按标签 / 日期范围 / 语言 / 说话人过滤，会话分页（每页 50）、字幕虚拟滚动（每页 200），重命名、收藏筛选、标签、书签、自动标题、说话人重命名、字幕内联编辑（标记人工校正，可编辑说话人，批量重译默认跳过，可强制覆盖）、一键把「原文 => 译文」加入术语表、术语候选提取、删除单条字幕/会话、清空历史；字幕多选后可批量重译 / 删除；会话「多选」后可合并 / 导出为 ZIP / 批量设置标签 / 删除，导出对话框统一选择当前会话 / 所选会话 / 整库；筛选收进「筛选」面板，行内次要操作收进「⋯」菜单；会话内查找替换（原文 / 译文 / 两者）；导出 Markdown / SRT / WebVTT / ASS / TXT / JSON，可选双语 / 仅原文 / 仅译文 / 并排四种变体与时间段范围；整库导出 ZIP；导入 SRT / VTT / 本应用 JSON 字幕；会话合并（按时间顺序拼接并消除重叠、合并标签与书签）与拆分；失败段 / 整会话 / 选中段批量重译（可取消、显示进度）；会话 AI 摘要（摘要 / 待办 / 关键词，复用 LLM 配置）；可选保留会话音频（16k 单声道 WAV 或原始采样率 WAV），点击字幕跳转回放并可导出录音；头部操作按主次收进「更多」菜单。
- **统计页**：按 7 / 30 / 90 天或全部查看会话数、字幕段数、字符数、平均与 P95 延迟、失败段、每日用量柱状图（图表 / 表格切换）、会话诊断（P50/P95/最大延迟、检测语言）、用量与成本面板（按服务商请求数、失败数、字符、Token、平均延迟、估算成本；每日用量；导出 CSV / JSON 报告）与运行时健康（丢弃段、重试、缓存命中、重连、降级、服务商失败、最近成功服务商、麦克风静音，可重置并持久化计数）。图表柱支持键盘聚焦与悬停提示，并可切换为可访问的数据表格视图。
- **隐私与数据**：隐私模式（不写入历史，界面与托盘显示标识）、历史保留策略（天数 / 会话数上限，收藏与进行中会话受保护）、备份 / 恢复 ZIP（明文数据库导出 + 脱敏设置 + 音频；可选口令加密，Argon2id + AES-256-GCM）、SQLCipher 整库加密开关（AWS-LC 提供方，密钥存系统凭据库，切换后自动重启，迁移临时文件安全擦除）、手动立即清理、端到端加密同步包（导出 / 导入 / 目录同步，按会话 `sync_id` 去重合并；同会话两端新增字幕会合并，保留本地编辑并在结果中列出冲突会话）、自动定时同步（关闭 / 5 / 15 / 30 / 60 分钟）与上次同步结果查询、诊断导出可选是否包含字幕内容。
- **设置**：11 个自动保存分区（音频 / 语音识别 / 翻译服务 / 悬浮窗 / 场景预设 / 外观与行为 / 快捷键 / 网络代理 / 数据与隐私 / 备份与同步 / 关于），通过 `patch_settings` 字段级合并并校验；API Key 只存系统凭据库，界面与事件只返回脱敏空值，支持显式清除与分节恢复默认。自动保存状态指示（保存中 / 已保存）；音频来源切换、识别引擎与模型标记为下次会话生效（音频来源切换会重启会话），运行中可一键「重启会话应用」；翻译服务、术语表、分段参数与增强开关运行中修改即时生效。界面支持中文 / English；后端错误带稳定 `code`（如 `provider.rate_limited`、`keyring.unavailable`、`media.decode_failed`），就绪检查项与托盘菜单同样按语言本地化。
- **场景预设与自动化**（独立设置分区，核心覆盖项默认展开）：内置「看视频 / 会议 / 游戏」，可新增自定义预设（音频来源、识别与翻译服务、目标语言、悬浮窗样式、术语表配置、备用服务商、说话人分离、LLM 领域、悬浮窗显隐与吸附位置），并支持可选完整快照字段（设备 / 进程、噪声抑制 / 自动增益 / 回声消除、分段时长、源语言、Whisper / Sherpa 模型与 GPU、悬浮窗字号 / 透明度 / 原文译文显隐 / 字体），未填写的字段保持当前设置；支持导入 / 导出预设 JSON；可按前台应用自动切换预设（进程名 → 预设规则，切换时发出通知事件）。
- **命令面板与快捷键**：`Ctrl+K` 命令面板（最近使用、页面/设置跳转、会话与悬浮窗操作、场景预设、主题切换）；全局快捷键可录制与清除（默认 `Ctrl+Shift+Space` 启停、`Ctrl+Shift+P` 暂停、`Ctrl+Shift+H` 悬浮窗、`Ctrl+Shift+O` 原文、`Ctrl+Shift+L` 点击穿透、`Ctrl+Shift+M` 麦克风静音、`Ctrl+Shift+T` 译文、`Ctrl+Shift+G` 切换目标语言）；`Ctrl+1/2/3/4` 切页（实时 / 历史 / 设置 / 统计），`?` 快捷键帮助。
- **界面布局与右键菜单**：侧边栏宽度与顶栏高度支持拖拽调整并自动记住；右键菜单提供编辑操作、布局重置与设置入口，支持键盘方向键与焦点归还；悬浮窗右键提供切换目标语言、字号、锁定与重置位置。
- **首次引导 / 更新 / 托盘**：三步引导内联配置引擎（可直接下载 / 选择本地 Whisper 或 Sherpa 模型、测试识别与翻译），未通过就绪检查时禁用「开始使用」；启动静默检查更新、侧栏徽标与设置页安装；托盘菜单按状态动态重建并带勾选项（含「显示译文」、切换目标语言、隐私模式标识，随界面语言本地化），支持 `--minimized` 自启动、关闭到托盘、窗口尺寸记忆（最小 720×480，显示器工作区不足时临时缩小）；管线错误在开启通知时发送系统通知。
- **安全与诊断**：设置原子写盘；日志轮转；崩溃日志（`shio-panic.log`）；导出诊断信息（含运行时指标与崩溃日志尾部）；浅色 / 深色 / 跟随系统；单实例。

## 技术栈

Tauri 2（Windows Mica、透明悬浮窗、托盘、单实例、updater、autostart、global-shortcut、window-state、log、dialog、notification、asset protocol）· Rust（tokio、axum、serde、reqwest、rusqlite + SQLCipher / AWS-LC、argon2 + aes-gcm、symphonia、wasapi、whisper-rs、sherpa-onnx、keyring、zip、sysinfo、log）· React 18、TypeScript strict、Vite 7、Tailwind CSS 3.4、Radix UI、framer-motion、@tanstack/react-query、@tanstack/react-virtual、lucide-react、sonner。

## 目录

```
src/                      前端（App、components/layout、components/settings、components/ui、
                          features/{live,history,settings,overlay,onboarding,stats}、lib/api、lib/i18n、types）
src/types/generated/      ts-rs 从 Rust 类型自动生成的 TypeScript 绑定（勿手改；`pnpm types:gen` 重新生成）
src-tauri/src/            Rust 后端（commands、pipeline、providers、audio、storage、domain、automation、
                          web_overlay、media_import、tray、type_export）
scripts/check-versions.mjs        校验三处版本号一致
scripts/check-release-config.mjs  发布前检查 updater 端点 / 公钥 / 签名密钥配置
scripts/gen-types.mjs             运行 ts-rs 导出测试（含桶文件 index.ts）并校验生成结果（--check）
scripts/fetch-sherpa.mjs          下载 sherpa-onnx win-x64 静态 MD 运行库到 src-tauri/vendor/sherpa/lib
docs/RELEASE.md                   发布与签名指南
.github/workflows/ci.yml          CI：类型检查、lint、前端单测、Rust 测试、clippy、构建
.github/workflows/release.yml     标签发布：构建 NSIS 安装包与 updater 清单
```

依赖方向单向：`commands → pipeline / providers / audio / storage → domain`。领域模型不依赖 Tauri、IO 或 UI；管线通过 trait 注入识别、翻译、采集与历史仓库。

## 后端命令与事件

- 设置/预设/自动化：`get_settings`、`patch_settings`、`reset_settings`、`reset_settings_section`、`secret_status`、`clear_api_key`、`shortcut_status`、`apply_scene_preset`、`cycle_target_language`、`reset_runtime_stats`、`export_presets`、`import_presets`、`export_diagnostics`、`pick_directory`。
- 识别/翻译/模型：`test_asr`、`test_translation`、`engine_readiness`、`list_speech_models`、`download_speech_model`、`delete_speech_model`、`import_speech_model`、`recommend_speech_model`、`import_glossary`、`export_glossary`、`clear_translation_cache`、`detect_docker`。
- 会话/音频：`list_audio_devices`、`list_audio_processes`、`start_session(resume)`、`stop_session`、`pause_session`、`resume_session`、`pipeline_state`、`last_open_session`、`end_open_session`、`toggle_mic_mute`、`export_session_audio`、`import_media_file`、`cancel_media_import`。
- 历史/数据：`list_sessions_page`、`session_segments`、`search_history`、`rename_session`、`retranslate_segment`、`retranslate_session`、`retranslate_segments`、`cancel_retranslate`、`update_segment`、`delete_session`、`delete_segment`、`set_session_favorite`、`clear_history`、`export_session`、`export_library`、`import_subtitles`、`merge_sessions`、`split_session`、`list_tags`、`set_session_tags`、`list_bookmarks`、`add_bookmark`、`delete_bookmark`、`rename_speaker`、`list_voiceprints`、`register_voiceprint`、`delete_voiceprint`、`glossary_candidates`、`summarize_session`、`usage_stats`、`usage_report`、`export_usage_report`、`session_diagnostics`、`prune_history`、`backup_data`、`restore_backup`、`session_audio_path`、`set_history_encryption`。
- 同步：`sync_export`、`sync_import`、`sync_now`、`set_sync_passphrase`。
- 悬浮窗/Web：`show_overlay`、`hide_overlay`、`toggle_overlay`、`toggle_overlay_show_original`、`toggle_overlay_show_translation`、`set_overlay_click_through`、`reset_overlay_position`、`snap_overlay`、`set_overlay_window_mode`、`set_overlay_pin`、`get_overlay_pin`、`get_web_overlay_info`、`show_main_window`。
- 应用：`open_data_dir`、`open_logs_dir`、`data_stats`、`runtime_stats`、`app_info`、`notify_user`、`check_update`、`install_update`。
- 事件：`subtitle`、`subtitle-interim`、`pipeline-state`、`pipeline-error`、`pipeline-dropped`、`retranslate-progress`、`audio-level`、`settings-changed`（脱敏）、`model-download`、`update-progress`、`navigate`、`media-progress`、`preset-auto-switched`、`overlay-pin`。

## 开发

前置：Windows（真实音频采集仅支持 Windows WASAPI 回环 / 麦克风 / 进程回环）、Node.js 20+、pnpm、Rust 与 MSVC 工具链（本地构建 `whisper-rs`、`aws-lc-rs` 需要 cmake，且 cmake 需在 PATH 中）。

```bash
pnpm install
pnpm fetch:sherpa     # 首次：下载 sherpa-onnx win-x64 静态 MD 运行库（约 100 MB）到 src-tauri/vendor/sherpa/lib
pnpm tauri dev        # 完整桌面应用（tauri 脚本会自动执行 fetch:sherpa）
pnpm typecheck && pnpm lint && pnpm test:unit && pnpm build
pnpm check:versions && pnpm check:release
pnpm types:gen        # Rust 类型改动后重新生成 src/types/generated（CI 用 pnpm types:check 校验）
cd src-tauri && cargo clippy --all-targets -- -D warnings && cargo test && cargo build
```

说明：

- `sherpa-onnx` crates.io 默认静态库使用 `/MT`，与 Rust / whisper.cpp 的 `/MD` 运行库冲突；`.cargo/config.toml` 通过 `SHERPA_ONNX_LIB_DIR` 指向 `vendor/sherpa/lib` 的 MD 静态库。`pnpm tauri ...` 会自动拉取；直接 `cargo build` 前请先执行 `pnpm fetch:sherpa`。
- 本地 Whisper 默认 CPU 构建；如需 GPU 后端：`cargo build --features gpu-vulkan` 或 `--features gpu-cuda`（并在设置中开启「使用 GPU」，需要对应驱动 / SDK）。
- `src-tauri/.cargo/config.toml` 固定了 whisper.cpp 的 `/O2` 发布优化与 SQLCipher 的自定义提供方编译开关，不要删除。
- 本地数据目录可通过 `SHIO_DATA_DIR` 覆盖。
- 前端 IPC 类型由 Rust 侧 `#[derive(TS)]` 通过 ts-rs 生成到 `src/types/generated/`（`src/types/index.ts` 统一重导出，`src/types/manual.ts` 仅保留前端专用的 `SettingsPatch` 与 `AppErrorPayload`）。修改 `domain/`、`frontend_events.rs`、命令输出结构等可序列化类型后运行 `pnpm types:gen` 并提交生成文件；`cargo test` 会运行 `export_bindings` 导出测试，CI 在 Rust 测试后用 `pnpm types:check` 校验生成结果与仓库一致。输出目录与大整数映射（`number`）由 `src-tauri/.cargo/config.toml` 的 `TS_RS_EXPORT_DIR` / `TS_RS_LARGE_INT` 控制；脚本从 `src-tauri/` 目录调用 cargo 以读取该配置。

## 数据与配置

- `~/.shio/settings.json`：设置原子写盘，不含明文 API Key；旧版本缺字段用默认值，旧版 `audio.processName` 自动迁移为 `audio.processNames` 数组。
- `~/.shio/shio.db`：SQLite WAL，`sessions`（含 `title`、`favorite`、`tags`、`summary`、`sync_id`）与 `segments`（含 `translated_secondary`、`translated_extra`、`target_lang`、`speaker`、`edited`、`translation_skipped`、`asr_ms`、`translate_ms`、`speaker_embedding`），FTS5 trigram + bigram 全文索引，以及标签、书签、声纹、用量事件、运行时计数表；首段自动生成标题（≤32 字）。开启加密后由 SQLCipher 整库加密，密钥存系统凭据库（`db_key`）。
- `~/.shio/audio/session-<id>.wav`：开启「保留会话音频」后写入的录音（默认 16k 单声道，开启「原始质量录音」时按采集端原始采样率），用于历史回放与导出；删除会话 / 清理历史时同步删除。
- `~/.shio/models/`：本地 Whisper 模型（`ggml-*.bin`，含导入的自定义模型）；`models/sherpa/<id>/`：Sherpa 流式模型；`models/speaker/<id>/`：说话人嵌入模型。
- `~/.shio/logs/shio.log`：轮转日志；`shio-panic.log`：崩溃日志。
- API Key / 同步口令存于系统凭据库；`patch_settings` 空值保留已存密钥，仅显式清除或恢复默认会删除。
- 悬浮窗外观、主题与语言立即生效；翻译服务、术语表、分段参数与音频增强运行中即时生效；音频来源、识别引擎与模型修改下次开始会话时生效。
- 加密开关、备份恢复通过待生效文件（`shio.db.migrating` / `shio.db.restore` / `settings.json.restore` / `audio.restore/`）在下次启动时原子切换并自动重启；迁移临时文件在切换前用随机数据覆写擦除。
- 备份 ZIP 可选口令加密（文件头 `SHIOENC1`，Argon2id 派生密钥 + AES-256-GCM）；同步文件为 `shio-sync.enc`（文件头 `SHIOSYNC1`，同一套加密），按 `sync_id` 合并去重，不覆盖已有编辑。
- 本地 Web 悬浮窗 / 远程控制仅监听本机与局域网，所有路由要求令牌（`?token=` 或 `Authorization: Bearer`）；可在设置中查看与复制带令牌的地址。

## 发布

推送 `v*` 标签或手动触发 `.github/workflows/release.yml`：校验版本号、类型检查、lint、单元测试、Rust 测试与 clippy、拉取 sherpa-onnx 运行库、构建 Windows NSIS 安装包并发布草稿 Release（含 `.sig` 与 `latest.json`）。发布前请按 [`docs/RELEASE.md`](docs/RELEASE.md) 配置 `TAURI_SIGNING_PRIVATE_KEY`（及可选密码）、替换 `tauri.conf.json` 中的 updater 占位公钥与 `OWNER/REPO` 端点，并用 `pnpm check:release` 自检；`package.json`、`src-tauri/Cargo.toml`、`src-tauri/tauri.conf.json` 版本号必须一致。

## 已知限制

- **当前版本仅 Windows 完整支持**：真实音频采集在 Windows 完整支持（WASAPI 回环 / 麦克风 / 进程回环）；Linux 为基于 `pactl` / `parecord` 的尽力而为实现（不支持按应用采集，未在 Windows 上实测）；macOS 仅提供平台骨架与明确的 `audio.platform_unsupported` 错误；前台应用自动切换预设仅 Windows 实现。界面与文档已标注该限制。
- Whisper 为整段识别，Sherpa 流式识别提供 partial 原文与推测 partial 译文，但最终字幕仍需端点确认；无逐字译文流式。
- 说话人分离基于分段级说话人嵌入聚类（每段一个说话人），不支持单段内多人交替；已提供说话人配色、单段说话人编辑与会话内批量重命名；声纹库仅在开启说话人分离与声纹匹配时参与命名。
- 会话合并会按时间顺序重排字幕并重写段 id，录音文件仅在采样格式一致时拼接。
- 界面与英文翻译覆盖前端文案；后端错误信息为中文并附带稳定错误码，前端按错误码本地化常用错误。
- Google 免费端点受限流影响，429/403 回退备用端点，仍失败时提示稍后重试或改用其它服务商。
- 自动更新需替换真实 updater 端点、公钥与签名私钥；当前仅产出 Windows NSIS 安装包，无代码签名配置。

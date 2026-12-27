# Shio
实时音频翻译桌面软件：把系统声音、麦克风、混音或指定应用的声音实时转成双语字幕，叠加在置顶悬浮窗，并写入历史。Tauri 2 + Rust 后端，React 18 + TypeScript + Tailwind 前端。
## 功能
- **实时翻译**：会话控制台（阶段 / 统计 / 电平条 / 虚拟滚动字幕流 / 跟随与回到最新 / 重试与复制 / 最近 1000 条 / 隐私模式不落盘）；ASR 与翻译并行、仅识别模式、推测翻译、额外目标语言、按说话人映射语言、延迟拆分；`Ctrl+F` 字幕流内搜索、书签、离线媒体导入（mp3/wav/flac/ogg/m4a/aac/mp4，进度与取消，隐私模式临时会话）、就绪检查本地化、首段等待提示；运行中可暂停 / 继续或确认后重启会话。
- **音频**：系统输出回环 / 麦克风 / 混音 / 指定应用多选与排除；断开自动重连；抗混叠重采样到 16k；试音 3 秒；噪声抑制、自动增益、回声消除；语音自动开始；原始质量录音与导出。
- **识别**：本地 Whisper（tiny..large-v3-turbo，官方 / 镜像下载，大小与 SHA256 校验，默认 Vulkan GPU 构建，可选 `gpu-cuda`；按模型规模自动选择上下文窗口与线程数）、Sherpa 流式 Zipformer（术语表热词、语言检测）、Sherpa 离线 SenseVoice（中英日韩粤，CPU 快速）、OpenAI 兼容 ASR；Silero VAD 门控；模型导入与按内存推荐；说话人分离、声纹注册匹配、说话人重命名。
- **翻译**：Google（429/403 回退）、DeepL、Microsoft、LLM（服务 / 领域预设、提示词模板、上下文、价格）、LibreTranslate、百度、有道、腾讯、Azure、火山、自定义 HTTP；重试退避、主备降级、LRU 缓存、术语表与候选、双向翻译、译文偏好记忆；网络代理（自动 / 自定义 / 关闭）。
- **悬浮窗**：置顶透明、拖拽缩放并记忆、锁定、点击穿透、吸附、跟随活动显示器、单 / 双窗、并排 / 堆叠、行距 / 阴影 / 描边 / 模糊 / 高亮 / RTL、固定字幕、样式预设、字体、自动字号、关键词高亮、说话人配色、历史回看、快捷面板与快捷操作；设置页所见即所得预览。
- **Web 悬浮窗 / 远程控制**：本地 HTTP + WebSocket（令牌鉴权），`/overlay`、`/remote`、`/api/status|start|stop|pause|resume`。
- **历史**：SQLite + FTS5 全文搜索、标签 / 日期 / 语言 / 说话人筛选、分页与虚拟滚动、编辑、收藏、书签、批量重译 / 删除、合并 / 拆分、查找替换、导出 Markdown/SRT/VTT/ASS/TXT/JSON（四种变体）、整库 ZIP、导入字幕、AI 摘要、录音回放与导出。
- **统计**：7 / 30 / 90 天与全部指标、延迟与每日用量（图表 / 表格）、会话诊断、用量与成本、CSV / JSON 报告、运行时健康。
- **隐私与数据**：隐私模式、保留策略、备份 / 恢复 ZIP（可选 Argon2id + AES-256-GCM 口令加密）、SQLCipher 整库加密、E2E 同步包与目录同步（按 `sync_id` 合并、冲突列表）、定时同步、诊断导出。
- **设置**：11 个自动保存分区，`patch_settings` 字段级合并校验；API Key 仅存系统凭据库；下次会话生效标记与一键重启会话；中文 / English；稳定错误码与就绪本地化。
- **预设与自动化**：内置 / 自定义场景预设与快照字段、导入导出、按前台应用自动切换（Windows）。
- **命令面板与快捷键**：`Ctrl+K` 命令面板；全局快捷键可录制；`Ctrl+1/2/3/4` 切页、`?` 帮助；侧边栏 / 顶栏拖拽调尺寸；右键菜单。
- **引导 / 更新 / 托盘**：三步引导内联配置与测试；启动检查更新与安装；托盘动态菜单（本地化、隐私标识）；`--minimized`、关闭到托盘、窗口尺寸记忆；系统通知。
- **安全与诊断**：设置原子写盘、日志轮转、崩溃日志、诊断导出、浅色 / 深色 / 跟随系统、单实例。
## 技术栈
Tauri 2（Mica、透明悬浮窗、托盘、单实例、updater、autostart、global-shortcut、window-state、log、dialog、notification、asset protocol）· Rust（tokio、axum、serde、reqwest、rusqlite + SQLCipher/AWS-LC、argon2 + aes-gcm、symphonia、wasapi、whisper-rs、sherpa-onnx、keyring、zip、sysinfo）· React 18、TypeScript strict、Vite 7、Tailwind CSS 3.4、Radix UI、framer-motion、@tanstack/react-query、@tanstack/react-virtual、lucide-react、sonner。
## 目录与开发
- `src/`：前端（`features/{live,history,settings,overlay,onboarding,stats}`、`components/{layout,settings,transcript,ui}`、`lib/api`、`lib/i18n`、`types/`）；`src/types/generated/`：ts-rs 生成绑定（勿手改，`pnpm types:gen`）；`src-tauri/src/`：Rust 后端（`commands`、`pipeline`、`providers`、`audio`、`storage`、`domain`、`web_overlay`、`media_import`、`tray`、`type_export`），依赖单向 `commands → pipeline / providers / audio / storage → domain`；`scripts/`、`docs/RELEASE.md`、`.github/workflows/`。
- 前置：Windows（真实音频采集仅支持 Windows WASAPI）、Node.js 20+、pnpm、Rust + MSVC 工具链、cmake 在 PATH、Vulkan SDK（默认构建启用 `gpu-vulkan`，需设置 `VULKAN_SDK`；纯 CPU 构建用 `cargo --no-default-features`）。
```bash
pnpm install
pnpm fetch:sherpa     # 首次：下载 sherpa-onnx win-x64 静态 MD 运行库到 src-tauri/vendor/sherpa/lib
pnpm tauri dev        # 完整桌面应用
pnpm typecheck && pnpm lint && pnpm test:unit && pnpm build
pnpm check:versions && pnpm check:release && pnpm types:gen   # types:gen：Rust 类型改动后重新生成
cd src-tauri && cargo clippy --all-targets -- -D warnings && cargo test && cargo build
```
- 构建说明：`sherpa-onnx` 默认静态库 `/MT` 与 Rust / whisper.cpp 的 `/MD` 冲突，`.cargo/config.toml` 通过 `SHERPA_ONNX_LIB_DIR` 指向 MD 静态库；本地 Whisper 默认编译 Vulkan 后端（`default = ["gpu-vulkan"]`，需要 Vulkan SDK 与 `VULKAN_SDK` 环境变量，设置里的「使用 GPU 加速」控制运行时是否走 GPU），仅 CPU 构建用 `--no-default-features`，CUDA 用 `--features gpu-cuda`；`third_party/whisper-rs-sys` 是 whisper-rs-sys 0.15.0 的本地补丁副本（仅给 `rte.glsl` 加 include guard，兼容 Vulkan SDK 1.4.370 的 shaderc）；`.cargo/config.toml` 固定 whisper.cpp `/O2` 与 SQLCipher 开关，勿删；`SHIO_DATA_DIR` 覆盖数据目录；修改可序列化类型后运行 `pnpm types:gen` 并提交，CI 用 `pnpm types:check` 校验。
## 数据与配置
- `~/.shio/settings.json`：原子写盘，不含明文 API Key；旧字段用默认值，旧 `audio.processName` 迁移为 `audio.processNames`。
- `~/.shio/shio.db`：SQLite WAL + FTS5（trigram / bigram）；`sessions`（title/favorite/tags/summary/sync_id/ephemeral）、`segments`（translated_secondary/translated_extra/target_lang/speaker/edited/translation_skipped/asr_ms/translate_ms/speaker_embedding）及标签、书签、声纹、用量、运行时计数、译文记忆表；可选 SQLCipher 加密（密钥存凭据库 `db_key`）。
- `~/.shio/audio/session-<id>.wav`、`~/.shio/models/{ggml-*.bin,sherpa/<id>/,speaker/<id>/}`、`~/.shio/logs/{shio.log,shio-panic.log}`。
- 待生效切换文件：`shio.db.migrating` / `shio.db.restore` / `settings.json.restore` / `audio.restore/`，下次启动原子切换并自动重启；备份 ZIP 口令加密（`SHIOENC1`，Argon2id + AES-256-GCM）；同步文件 `shio-sync.enc`（`SHIOSYNC1`），按 `sync_id` 合并去重；Web 悬浮窗 / 远程控制所有路由要求令牌（`?token=` 或 `Authorization: Bearer`）。
## 发布
推送 `v*` 标签或手动触发 `.github/workflows/release.yml`：校验版本、前端检查、Rust 测试与 clippy、构建 Windows NSIS 安装包并发布草稿 Release（含 `.sig` 与 `latest.json`）。按 [`docs/RELEASE.md`](docs/RELEASE.md) 配置签名密钥与 updater 端点，`pnpm check:release` 自检。
## 已知限制
- 仅 Windows 完整支持音频采集与前台应用自动切换；Linux 为 `pactl` / `parecord` 尽力实现（不支持按应用采集）；macOS 仅平台骨架（`audio.platform_unsupported`）。
- Whisper 与 SenseVoice 为整段识别；Sherpa 流式提供 partial 原文与推测 partial 译文，最终字幕仍需端点确认（0.7s 尾部静音 / 10s 最长句）；无逐字流式译文。
- 说话人分离为分段级（每段一个说话人）；会话合并会重排字幕并重写段 id，录音仅在采样格式一致时拼接。
- 后端错误为中文并带稳定错误码，前端按错误码本地化常用错误。
- 自动更新需替换真实 updater 端点、公钥与签名私钥；仅产出 Windows NSIS 安装包，无代码签名配置。

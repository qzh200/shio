# Shio
实时音频翻译桌面软件：把系统声音、麦克风、混音或指定应用的声音实时转成双语字幕，叠加在置顶悬浮窗，并写入历史。Tauri 2 + Rust 后端，React 18 + TypeScript + Tailwind 前端。
## 功能
- **实时翻译**：开始前可选择仅原文或双语、目标语言和是否保存本场，不修改全局默认；字幕流区分音源、识别与翻译问题，并标记重连和过载缺口。支持暂停与继续、搜索与复制、批量补译失败段、结束后直接导出 SRT/TXT，以及离线音视频导入。无历史的实时会话只能手动导出内存中保留的最近 1000 段。
- **音频**：系统输出回环 / 麦克风 / 混音 / 指定应用多选与排除；断开自动重连；抗混叠重采样到 16k；试音 3 秒；噪声抑制、自动增益、回声消除；语音自动开始；原始质量录音与导出。
- **识别**：本地 Whisper large-v3-turbo（官方 / 镜像下载，大小与 SHA256 校验，默认 Vulkan GPU 构建，可选 `gpu-cuda`）、Sherpa 离线 SenseVoice（中英日韩粤，CPU 快速，默认推荐）、OpenAI 兼容 ASR；Silero VAD 门控。
- **翻译**：Google（429/403 回退）、DeepL、LLM（服务 / 领域预设、提示词模板、上下文）、自定义 HTTP；重试退避、主备降级、LRU 缓存、双向翻译、额外目标语言、译文偏好记忆；网络代理（自动 / 自定义 / 关闭）。
- **悬浮窗**：置顶透明、拖拽缩放并记忆、锁定、点击穿透、吸附、跟随活动显示器、并排 / 堆叠、阴影 / 描边 / 高亮 / RTL、固定字幕、样式预设、字体、自动字号、快捷面板与快捷操作；设置页所见即所得预览。
- **历史**：SQLite + FTS5 全文搜索、分页与虚拟滚动、编辑、收藏、批量重译 / 删除、导出 Markdown/SRT/TXT（双语 / 原文 / 译文）、录音回放与导出。
- **隐私与数据**：实时页分别说明在线服务接收的内容与本地保存范围；全局关闭历史后，本场不能恢复保存。数据与隐私提供已保存会话数、总时长、备份与恢复、数据库加密和诊断导出。
- **设置**：10 个自动保存分区（高频项直出、调参收进「高级选项」），`patch_settings` 字段级合并校验；API Key 仅存系统凭据库；下次会话生效标记与一键重启会话；中文 / English；稳定错误码与就绪本地化。
- **命令面板与快捷键**：`Ctrl+K` 命令面板；4 个全局快捷键可录制；`Ctrl+1/2/3` 切页、`?` 帮助；侧边栏拖拽调尺寸；右键菜单。
- **引导 / 更新 / 托盘**：引导内下载推荐识别模型，用所选音源试音并验证第一条字幕；翻译可稍后配置。启动检查更新与安装；动态托盘菜单；支持 `--minimized`、关闭到托盘、窗口尺寸记忆和系统通知。
- **安全与诊断**：设置原子写盘、日志轮转、崩溃日志、诊断导出、浅色 / 深色 / 跟随系统、单实例。
## 技术栈
Tauri 2（Mica、透明悬浮窗、托盘、单实例、updater、autostart、global-shortcut、window-state、log、dialog、notification、asset protocol）· Rust（tokio、serde、reqwest、rusqlite + SQLCipher/AWS-LC、argon2 + aes-gcm、symphonia、wasapi、whisper-rs、sherpa-onnx、keyring、zip）· React 18、TypeScript strict、Vite 7、Tailwind CSS 3.4、Radix UI、framer-motion、@tanstack/react-query、@tanstack/react-virtual、lucide-react、sonner。
## 目录与开发
- `src/`：前端（`features/{live,history,settings,overlay,onboarding}`、`components/{layout,settings,transcript,ui}`、`lib/api`、`lib/i18n`、`types/`）；`src/types/generated/`：ts-rs 生成绑定（勿手改，`pnpm types:gen`）；`src-tauri/src/`：Rust 后端（`commands`、`pipeline`、`providers`、`audio`、`storage`、`domain`、`media_import`、`tray`、`type_export`），依赖单向 `commands → pipeline / providers / audio / storage → domain`；`scripts/`、`docs/RELEASE.md`、`.github/workflows/`。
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
- `~/.shio/shio.db`：SQLite WAL + FTS5（trigram / bigram）；`sessions`（title/favorite/ephemeral）、`segments`（translated_secondary/translated_extra/target_lang/edited/translation_skipped/asr_ms/translate_ms）及译文记忆表；可选 SQLCipher 加密（密钥存凭据库 `db_key`）。
- `~/.shio/audio/session-<id>.wav`、`~/.shio/models/{ggml-large-v3-turbo-q5_0.bin,sherpa/sense-voice/}`、`~/.shio/logs/{shio.log,shio-panic.log}`。
- 待生效切换文件：`shio.db.migrating` / `shio.db.restore` / `settings.json.restore` / `audio.restore/`，下次启动原子切换并自动重启；备份 ZIP 口令加密（`SHIOENC1`，Argon2id + AES-256-GCM）。
## 发布
推送 `v*` 标签或手动触发 `.github/workflows/release.yml`：校验版本、前端检查、Rust 测试与 clippy、构建 Windows NSIS 安装包并发布草稿 Release（含 `.sig` 与 `latest.json`）。按 [`docs/RELEASE.md`](docs/RELEASE.md) 配置签名密钥与 updater 端点，`pnpm check:release` 自检。
## 已知限制
- 仅 Windows 完整支持音频采集；Linux 为 `pactl` / `parecord` 尽力实现（不支持按应用采集）；macOS 仅平台骨架（`audio.platform_unsupported`）。
- Whisper 与 SenseVoice 为整段识别；SenseVoice 实时路径以 Silero VAD 端点与 partial 译文模拟流式，无逐字流式译文。
- 后端错误为中文并带稳定错误码，前端按错误码本地化常用错误。
- 自动更新需替换真实 updater 端点、公钥与签名私钥；仅产出 Windows NSIS 安装包，无代码签名配置。

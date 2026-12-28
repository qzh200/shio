<p align="center">
  <img src="docs/assets/logo.png" width="112" alt="Shio logo" />
</p>

<h1 align="center">Shio</h1>

<p align="center"><strong>面向 Windows 的实时音频翻译桌面应用，置顶悬浮窗展示双语字幕。</strong></p>

<p align="center">
  <strong>简体中文</strong> · <a href="README.md">English</a>
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-GPL--3.0--or--later-blue?style=flat-square" alt="许可证：GPL-3.0-or-later" /></a>
  <img src="https://img.shields.io/badge/platform-Windows%2010%2F11-0f2942?style=flat-square" alt="平台：Windows 10/11" />
  <img src="https://img.shields.io/badge/Tauri-2-24C8DB?style=flat-square&logo=tauri&logoColor=white" alt="Tauri 2" />
  <img src="https://img.shields.io/badge/Rust-2021-000000?style=flat-square&logo=rust&logoColor=white" alt="Rust 2021" />
  <img src="https://img.shields.io/badge/React-18-61DAFB?style=flat-square&logo=react&logoColor=black" alt="React 18" />
  <img src="https://img.shields.io/badge/TypeScript-5.6-3178C6?style=flat-square&logo=typescript&logoColor=white" alt="TypeScript 5.6" />
  <img src="https://img.shields.io/badge/Tailwind_CSS-3.4-06B6D4?style=flat-square&logo=tailwindcss&logoColor=white" alt="Tailwind CSS 3.4" />
</p>

<p align="center">
  <img src="docs/assets/live.png" alt="Shio 实时翻译页面与双语字幕" width="100%" />
</p>

Shio 采集系统声音、麦克风、系统声音与麦克风的混音，或指定应用的声音，在本地实时识别并翻译，通过透明置顶的悬浮窗显示双语字幕。每场会话都可以保存到本地 SQLite 历史记录，支持全文搜索、编辑、重新翻译与导出。

后端使用 **Tauri 2（Rust）**，前端使用 **React 18 + TypeScript + Tailwind CSS**。默认使用本地语音识别，音频不会离开你的电脑。

## 特性亮点

- **本地语音识别** — 推荐 X-ASR-zh-en Zipformer transducer 模型（约 168 MB，中英双语、带标点，增量重解码提供实时 partial，CPU）；另提供 Qwen3-ASR 0.6B（约 941 MB）与 1.7B（约 2.3 GB）高精度模型（按语音段整段识别，适合更看重准确率的场景，CPU）；TinyASR 语言包（每个约 43 MB，纯 Rust、INT4、CPU，带标点、段落切分与语种识别，15 个语言包覆盖 75 种语言）；同时支持 Whisper `large-v3-turbo`（547 MB，Vulkan GPU 或 CPU）以及任意 OpenAI 兼容识别接口。GPU 加速仅通过 Vulkan（Whisper）实现，Sherpa 与 TinyASR 模型在 CPU 上运行。
- **灵活的翻译服务** — Google 翻译、DeepL（免费 / Pro）、LLM（任意 OpenAI 兼容接口：Ollama、LM Studio、DeepSeek、硅基流动、OpenAI、OpenRouter 等）或自定义 HTTP 接口；支持重试退避、LRU 缓存、双向翻译、中间结果推测翻译与系统代理。
- **置顶双语悬浮窗** — 透明、可拖拽、可缩放、点击穿透、边缘吸附、按显示器记忆位置、堆叠或并排布局、样式预设、自定义字体、文字阴影 / 描边，并在设置页提供所见即所得预览。
- **完整的本地历史** — SQLite WAL + FTS5 全文搜索、分页与虚拟滚动、字幕编辑、收藏、批量重译 / 删除、录音回放，以及 Markdown / SRT / TXT 导出（双语 / 原文 / 译文）。
- **隐私优先** — API Key 仅保存在系统凭据库；历史数据库可选 SQLCipher 加密；备份为口令加密 ZIP（Argon2id + AES-256-GCM）。在线翻译服务只会收到识别后的文本，不会收到音频。
- **完善的桌面体验** — 首次使用引导（下载推荐模型并用真实音源验证第一条字幕）、`Ctrl+K` 命令面板、可录制的全局快捷键、托盘菜单、开机自启、单实例、浅色 / 深色 / 跟随系统主题、中文 / English 界面以及带签名的自动更新。

## 界面截图

### 悬浮字幕窗

<p align="center">
  <img src="docs/assets/overlay.png" alt="Shio 悬浮字幕窗显示双语字幕" width="760" />
</p>

### 历史记录与设置

<table>
  <tr>
    <td width="50%"><img src="docs/assets/history.png" alt="历史记录页面：会话列表、双语字幕与重新翻译" /></td>
    <td width="50%"><img src="docs/assets/settings.png" alt="语音识别设置：已安装 X-ASR 模型" /></td>
  </tr>
  <tr>
    <td align="center"><sub>历史记录 — 搜索、编辑、重新翻译、导出</sub></td>
    <td align="center"><sub>设置 — 10 个自动保存分区，高级选项默认收起</sub></td>
  </tr>
</table>

## 功能说明

### 实时翻译

- 开始前可选择**只看原文**或**双语字幕**、本场目标语言以及是否保存本场，不修改全局默认设置。
- 分别呈现音频、识别与翻译状态，并标记重连与丢段缺口。
- 支持暂停 / 继续、字幕流内搜索与复制、批量补译失败段、结束后导出 SRT / TXT，以及离线导入音视频文件进行识别与翻译。
- 虚拟化字幕流在内存中保留最近 1000 段；开启保存时完整记录写入历史。

### 音频采集（Windows WASAPI）

- 系统输出回环、麦克风、系统声音 + 麦克风混音，或指定应用（多选并支持排除）。
- 设备断开自动重连（带退避）、抗混叠重采样到 16 kHz、3 秒试音。
- 噪声抑制（谱门限）、自动增益、回声消除、语音自动开始，以及开启保留音频后的原始质量录音。
- 语音检测阈值、静音结束时长与最长分段时长控制分段：Sherpa 模型使用能量 VAD 门控，Whisper 使用能量 VAD + Silero VAD 门控。自动分段会在 X-ASR-zh-en 识别出逗号、句号时立即切分字幕段。

### 语音识别

| 后端 | 模型 | 运行位置 | 说明 |
| --- | --- | --- | --- |
| **Sherpa / X-ASR-zh-en**（推荐） | X-ASR-zh-en 离线 Zipformer transducer，int8，约 168 MB | 本地 CPU | 中英双语、带标点，增量重解码提供实时 partial |
| **Sherpa / Qwen3-ASR**（高精度） | Qwen3-ASR 0.6B，int8，约 941 MB | 本地 CPU | 中英双语、带标点、准确率更高；按语音段整段识别，无实时 partial |
| **Sherpa / Qwen3-ASR 1.7B**（最高精度） | Qwen3-ASR 1.7B，int8，约 2.3 GB | 本地 CPU | 中英双语、带标点、准确率最高；按语音段整段识别，无实时 partial |
| **TinyASR** | 语言包（`tinyasr-zh`、`tinyasr-en-es-it-pt` 等），每个约 43 MB | 本地 CPU | 15 个语言包覆盖 75 种语言，每次识别一种语言（tinylid 自动识别），带标点、段落切分与实时流式输出 |
| **Whisper** | `ggml-large-v3-turbo-q5_0.bin`，547 MB | 本地 GPU（默认 Vulkan 构建）或 CPU | 多语言，整段识别 |
| **OpenAI 兼容** | 自行配置的模型 | 远程 API | 任意 `/v1/audio/transcriptions` 接口 |

- 模型下载支持官方源与镜像源，按精确大小与 SHA-256 校验；首次引导可一键下载推荐模型。
- GPU 加速通过 Vulkan 实现（`gpu-vulkan`，默认构建；`--no-default-features` 可构建纯 CPU 版本）。Whisper 在「语音识别 → 高级选项」开启「使用 GPU 加速」后使用 Vulkan，无可用 Vulkan GPU 时自动回退到 CPU。无需安装 CUDA 工具包或额外下载运行库。
- Sherpa 本地模型（X-ASR-zh-en、Qwen3-ASR）在 CPU 上运行：sherpa-onnx / ONNX Runtime 在 Windows 上没有 Vulkan 执行提供器。
- TinyASR 在 CPU 上运行（纯 Rust SIMD）；每个语言包每次会话只识别一种语言，源语言为「自动」时用 tinylid 从最初检测到的语音自动识别。

### 翻译

- 服务商：**Google 翻译**（免费端点）、**DeepL**（免费 / Pro）、**LLM**（OpenAI 兼容服务地址、模型、温度、最大 Token、上下文、提示词模板，领域预设：通用 / 游戏 / 动漫 / 技术 / 会议）以及**自定义 HTTP**。
- 可靠性与速度：重试退避、LRU 翻译缓存、双向翻译与第二目标语言、中间结果推测翻译，以及网络代理（自动 / 自定义 / 关闭）。

### 悬浮窗

- 置顶透明窗口，支持拖拽与缩放、记忆尺寸与按显示器记忆位置、位置锁定、点击穿透、边缘吸附与跟随活动显示器。
- 布局支持堆叠或并排；可设置文字对齐、字体、自动字号、文字阴影 / 描边、高亮当前句、RTL / 自动方向以及样式预设。
- 工具栏可直接显示 / 隐藏原文与译文、暂停 / 继续、打开设置；设置页提供实时预览。

### 历史与数据

- 本地 SQLite 数据库（WAL）+ FTS5 全文搜索（trigram / bigram 分词）。
- 会话列表支持收藏、批量选择、重命名、删除与清空；详情页支持字幕编辑、单段 / 整场重译、录音回放与导出。
- 导出格式：**Markdown**、**SRT**、**TXT**；变体：**双语**、**原文**、**译文**。
- 备份与恢复使用口令加密 ZIP（`SHIOENC1`，Argon2id + AES-256-GCM）；数据库可选 SQLCipher 加密，密钥存于系统凭据库。
- 支持诊断导出、日志轮转、崩溃日志与数据统计。

### 桌面集成

- 10 个自动保存的设置分区：音频、语音识别、翻译服务、网络代理、悬浮窗、外观与行为、快捷键、数据与隐私、备份与恢复、关于。二级参数默认折叠在**高级选项**中。
- 命令面板（`Ctrl+K`）、4 个可录制的全局快捷键（切换会话、切换悬浮窗、暂停 / 继续、点击穿透）、`Ctrl+1/2/3` 切页、`Ctrl+B` 收起侧边栏、`?` 快捷键帮助、可拖拽侧边栏与右键菜单。
- 首次使用引导、托盘菜单（含会话控制）、关闭到托盘、开机自启、`--minimized` 启动、窗口尺寸记忆、系统通知、单实例保护，以及基于 Tauri updater 的签名自动更新。

## 技术栈

| 层次 | 技术 |
| --- | --- |
| 桌面外壳 | Tauri 2 — Mica 主窗口、透明悬浮窗、托盘、单实例、updater、autostart、全局快捷键、窗口状态、日志、对话框、通知、资源协议 |
| 后端（Rust） | tokio、serde、reqwest（rustls）、rusqlite + SQLCipher（AWS-LC）、argon2 + aes-gcm、symphonia、wasapi、whisper-rs、sherpa-onnx、keyring、ts-rs |
| 前端 | React 18、TypeScript（strict）、Vite 7、Tailwind CSS 3.4、Radix UI、framer-motion、TanStack Query、TanStack Virtual、lucide-react、sonner |

## 快速开始

### 环境要求

- **Windows 10 / 11**（真实音频采集仅支持 Windows WASAPI）
- Node.js 20+ 与 pnpm
- Rust 工具链（MSVC 目标）
- `PATH` 中可用的 CMake
- [Vulkan SDK](https://vulkan.lunarg.com/)，并设置 `VULKAN_SDK` 环境变量（默认构建启用 `gpu-vulkan`；纯 CPU 构建见下文）

### 从源码运行

```bash
pnpm install
pnpm fetch:sherpa     # 首次：下载 sherpa-onnx win-x64 CPU 共享运行库到 src-tauri/vendor/sherpa/lib
pnpm tauri dev        # 启动完整桌面应用
```

首次启动时，引导流程可以下载推荐的 X-ASR 模型，并用所选音源试音验证第一条字幕。数据保存在 `~/.shio/`（可用 `SHIO_DATA_DIR` 覆盖）。

### 构建与检查

```bash
pnpm typecheck && pnpm lint && pnpm test:unit && pnpm build
pnpm check:versions && pnpm check:release
pnpm types:gen        # 修改 Rust IPC 类型后重新生成 TypeScript 绑定
cd src-tauri && cargo clippy --all-targets -- -D warnings && cargo test && cargo build
```

### 构建选项

- **纯 CPU Rust 构建**：`cargo build --no-default-features`（关闭 `gpu-vulkan`）。
- `sherpa-onnx` 使用官方 CPU 共享运行库（`features = ["shared"]`）；`pnpm fetch:sherpa` 下载并解出 DLL 与导入库到 `src-tauri/vendor/sherpa/lib`，安装包会把 `onnxruntime.dll` 等 3 个 DLL 放到 exe 同目录（优先于系统目录里的同名 DLL）。无需 CUDA 运行库。
- `src-tauri/third_party/whisper-rs-sys` 是 `whisper-rs-sys` 0.15.0 的本地补丁副本（仅给 `rte.glsl` 加 include guard，兼容 Vulkan SDK 1.4.370+ 的 shaderc）。请勿删除 `.cargo/config.toml`，它固定了 whisper.cpp 优化参数与 SQLCipher 配置。

## 目录结构

```text
src/                         React 前端
  features/{live,history,settings,overlay,onboarding,stats}/
  components/{layout,settings,transcript,ui}/
  lib/api/                   带类型的 Tauri IPC 封装
  lib/i18n.ts, i18n-parts/   中文源文案 + 英文翻译
  types/generated/           ts-rs 生成的绑定（勿手改）
src-tauri/src/               Rust 后端
  commands/                  Tauri 命令处理
  pipeline/                  会话 worker、分段器、媒体导入
  providers/                 识别 / 翻译服务商与模型目录
  audio/                     WASAPI 采集、音频增强、重采样
  storage/                   SQLite 历史、密钥、加密备份
  domain/                    设置、语言与错误类型
scripts/                     sherpa 运行库下载、版本 / 发布检查、类型生成
docs/                        发布指南与 README 图片资源
.github/workflows/           Windows NSIS 发布工作流
```

依赖单向流动：`commands → pipeline / providers / audio / storage → domain`。

## 数据与配置

| 路径 | 内容 |
| --- | --- |
| `~/.shio/settings.json` | 原子写盘的设置（不含明文 API Key；旧字段按默认值忽略） |
| `~/.shio/shio.db` | SQLite WAL 历史数据库与 FTS5 索引；可选 SQLCipher 加密 |
| `~/.shio/audio/session-<id>.wav` | 开启保留音频后的会话录音 |
| `~/.shio/models/` | Whisper `ggml-large-v3-turbo-q5_0.bin` 与 `sherpa/x-asr-zh-en/` |
| `~/.shio/logs/` | 轮转日志 `shio.log` 与崩溃日志 `shio-panic.log` |

待生效的切换文件（`shio.db.migrating`、`shio.db.restore`、`settings.json.restore`、`audio.restore/`）会在下次启动时原子应用。

## 平台支持

| 平台 | 状态 |
| --- | --- |
| Windows 10 / 11 | 完整支持 — WASAPI 回环、麦克风、混音、按应用采集、原始质量录音 |
| Linux | 通过 `pactl` / `parecord` 尽力实现；不支持按应用采集与原始质量录音 |
| macOS | 仅平台骨架（`audio.platform_unsupported`） |

## 发布

推送 `v*` 标签或手动触发工作流时，会校验版本、运行前端检查与 Rust 测试、构建 Windows NSIS 安装包，并发布草稿 GitHub Release（包含更新签名 `.sig` 与 `latest.json`）。签名密钥与 updater 配置见 [`docs/RELEASE.md`](docs/RELEASE.md)。

## 已知限制

- 完整音频采集仅支持 Windows。
- Whisper 为整段识别；默认 X-ASR-zh-en 路径通过增量重解码提供实时 partial，仅支持中英双语，Whisper 支持更多语言，TinyASR 语言包覆盖 75 种语言（每个包一种语言）。
- 仓库不内置代码签名证书；未配置签名时发布产物为未签名版本。
- 发布工作流仅产出 Windows NSIS 安装包。

## 许可证

[GNU 通用公共许可证 v3.0 或更高版本](LICENSE) © 2026 qzh200

Shio 是自由软件：你可以依据自由软件基金会发布的 GNU 通用公共许可证（第 3 版或你选择的任何更高版本）的条款重新分发和/或修改它。Shio 的发布是希望它有用，但不提供任何担保，甚至不包含适销性或特定用途适用性的默示担保。详见 [GNU GPL v3](https://www.gnu.org/licenses/gpl-3.0.html)。随附的 TinyASR 库与模型（`src-tauri/third_party/tinyasr`，TelegramMessenger/TinyASR）同样采用 GPL-3.0-or-later 许可。

## 致谢

Shio 离不开优秀的开源项目：[Tauri](https://tauri.app/)、[whisper.cpp / whisper-rs](https://github.com/tazz4843/whisper-rs)、[sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx) 与 k2-fsa / X-ASR 的 X-ASR-zh-en 模型、[TinyASR](https://github.com/dkaraush/tinyasr) 与 TelegramMessenger 的模型、[Radix UI](https://www.radix-ui.com/)、[Tailwind CSS](https://tailwindcss.com/)、[TanStack Query](https://tanstack.com/query)、[Framer Motion](https://www.framer.com/motion/) 以及 [Lucide](https://lucide.dev/)。

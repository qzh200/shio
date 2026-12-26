# Shio 实时音频翻译 — 设计文档

日期：2026-12-25（2026-12-26 更新：前端界面重构为 Tide Console，设计细节见 `docs/design-system.md`；同日 feature wave 2：自动更新与安装包签名纳入范围、全局快捷键可配置、会话暂停/继续、API Key 迁移至系统凭据库、收紧 CSP；wave 3：可折叠侧边栏、主窗口与悬浮窗尺寸可调、更亮的应用图标；wave 4：设置页改为自动保存主从布局与分区重置、`save_settings` 移除并改用 `patch_settings`、API Key 经 IPC 脱敏、历史收藏与删除单条字幕/自动标题、托盘动态菜单与 `--minimized` 隐藏启动）
状态：已实施

## 1. 意图与为什么

做一个 Windows 桌面软件，把正在播放的声音（视频、会议、直播、游戏）或麦克风输入实时转成字幕：语音识别 → 翻译 → 悬浮字幕窗叠在屏幕最上层。主窗口负责实时控制、设置与历史记录。

目标用户：看外语视频 / 参加外语会议 / 听外语直播，需要不打断当前操作就能看懂内容的人。

## 2. 目标 / 非目标

### 目标
- 实时管线：采集 → 分段 → 识别 → 翻译 → 字幕事件；单段延迟约 1–4 秒。
- 悬浮窗：无边框、透明、置顶、不占任务栏；可拖动、可调透明度/字号/行数/宽度/高度（默认 760×260）、显示原文+译文、点击穿透开关、锁定位置；托盘可显示/隐藏/开始/停止。
- 主窗口：实时页（开始/停止、来源切换、设备选择、电平表、字幕流、会话统计）、设置页、历史页；窗口可自由缩放（最小 720×480）并记住尺寸。
- 设置：音频来源（系统声音回环 / 麦克风）、识别后端（OpenAI 兼容云端 / 本地 whisper.cpp）、翻译后端（Google 默认、DeepL、Microsoft、LLM/OpenAI 兼容、LibreTranslate）、源/目标语言、分段参数、悬浮窗外观与宽高、主窗口尺寸。
- 历史：SQLite 存会话与字幕行，可查看、搜索、收藏、重命名、删除单条字幕 / 单条会话 / 清空、导出 Markdown / SRT / WebVTT；新会话首段自动生成标题。
- 界面：默认跟随系统主题（浅色/深色/跟随系统三选一，默认跟随系统）；Tide Console 视觉语言（表面层级、潮汐青单一强调色、玻璃仅用于顶栏与悬浮窗，详见 `docs/design-system.md`）；组件采用 Radix 原语 + class-variance-authority + tailwind-merge + lucide-react + sonner + framer-motion。
- 视觉验证覆盖浅色与深色两套主题、系统主题切换、以及悬浮窗在两种主题下的可读性。
- 可靠性与翻译质量（wave 2）：会话暂停/继续；运行中确认后切换音频来源并开启新会话；失败段重试；LLM 携带同会话上下文、术语表、本地 Whisper 幻觉过滤；本地模型可选下载源并做 SHA256 校验；悬浮窗高对比与位置预设；历史分页。
- 体验与发布（wave 2）：首次使用引导、`?` 快捷键帮助、命令面板 MRU；可配置全局快捷键（含注册状态提示与冲突校验）；关闭行为 / 开机自启 / 主窗口几何记忆；诊断导出；检查与安装更新；API Key 存入系统凭据库；GitHub Actions 发布流水线与签名自动更新。
- 窗口与体验（wave 3）：侧边栏可折叠（展开 208px 显示文字标签，折叠 68px 仅图标，状态记忆在本地）；主窗口与悬浮窗尺寸可在设置中调整并即时应用，手动拖动主窗口边缘的尺寸也会被记住并同步回设置，启动时保留上次记住的窗口尺寸；应用图标与站点图标改为瓷白底、墨蓝单波浪与青色字幕条的扁平图标，BrandMark 与之同构。

### 非目标
- 非 Windows 平台的音频采集（其它平台返回明确错误；界面与后端其余部分保持跨平台可编译）。
- 说话人分离、字幕文件时间轴对齐、按应用单独采集音频（仅整机系统声音或麦克风）。
- 本地翻译模型推理（本地翻译走 Ollama 等 OpenAI 兼容本地服务）。

### 反目标
- 蓝紫渐变、毛玻璃堆砌、Emoji 图标、假数据兜底。
- 把业务逻辑塞进 Tauri command 或 React 组件。
- 未配置 API Key / 模型时静默假装成功。

## 3. 约束

- 技术栈照 cc-switch 等成熟 Rust 桌面项目：
  - 后端：Tauri 2 + Rust（tokio、serde、reqwest、rusqlite bundled、wasapi 0.28、whisper-rs 0.16、tray-icon、thiserror、anyhow、dirs、crossbeam-channel、hound）。
  - 前端：React 18 + TypeScript（strict）+ Vite + TailwindCSS 3.4 + Radix 原语 + class-variance-authority + tailwind-merge + lucide-react + sonner + framer-motion + @tanstack/react-query + vitest + @testing-library/react。
- Tauri 插件：`tauri-plugin-dialog`（导出与诊断保存对话框）、`tauri-plugin-single-instance`、`tauri-plugin-global-shortcut`（可配置全局快捷键）、`tauri-plugin-updater`（检查/安装更新，安装后用 `restart` 重启）、`tauri-plugin-autostart`（开机自启动）、`tauri-plugin-window-state`（主窗口位置与尺寸记忆）、`tauri-plugin-log`（`~/.shio/logs/` 日志）、`tauri-plugin-notification`；不引入多余插件。
- 仅 Windows 实现真实音频采集（WASAPI 回环与麦克风），用 `#[cfg(windows)]` 隔离。
- 数据目录 `~/.shio/`：`settings.json`、`shio.db`、`models/`、`logs/`；测试可注入临时目录。`settings.json` 不保存 API Key，密钥存于系统凭据库（Windows 凭据管理器，经 `keyring`）。
- 安全：`tauri.conf.json` 的 `app.security.csp` 收紧（不再为 `null`）：`default-src 'self'`、`script-src 'self'`、`object-src 'none'`、`base-uri 'self'`，样式允许内联，IPC 仅放行 `ipc:` 与 `http://ipc.localhost`；开发模式用单独的 `devCsp` 放行 Vite（`http://localhost:1420`）。
- Rust 1.100 / MSVC；本地构建 whisper-rs 需要 cmake（VS BuildTools 自带，构建时加入 PATH）。
- 单实例、托盘常驻；关闭主窗口行为可选隐藏到托盘（默认）或退出程序，开机自动启动可开关；托盘退出才结束进程。
- 发布：GitHub Actions 工作流（`.github/workflows/release.yml`）在 `windows-latest` 上校验版本（`pnpm check:versions`）与测试后，用 `tauri-apps/tauri-action@v0` 构建 Windows NSIS 安装包并生成 `latest.json`；更新端点占位为 `https://github.com/OWNER/REPO/releases/latest/download/latest.json`，占位公钥与签名私钥在发版前替换/配置。

## 4. 方案取舍

| 方案 | 内容 | 取舍 |
|---|---|---|
| A. Tauri 2 + React/TS（选定） | Rust 后端 + WebView2 前端 | 画面与组件生态最好；悬浮窗透明/置顶/无边框现成；依赖已缓存。代价：多一个 WebView 运行时、前端需构建 |
| B. egui/eframe 纯 Rust | 单二进制原生绘制 | 无 WebView、体积小；但排版/字体/组件要大量手绘，观感与开发效率差 |
| C. Slint | 声明式原生 | 单二进制；组件与视觉打磨弱于 Web，音频/托盘/悬浮窗集成仍需额外工作 |

选 A：与用户点名的 cc-switch 同栈，满足「画面好看」「尽量用已有组件」。

## 5. 架构

```
src-tauri/src/
  main.rs                  入口
  lib.rs                   Builder、插件、窗口、托盘、命令注册、事件
  state.rs                 AppState { settings, history, pipeline, audio }
  domain/                  纯模型，不依赖 Tauri/IO
    settings.rs            Settings 及子结构、默认值、校验
    language.rs            语言表与各服务商代码映射
    subtitle.rs            SubtitleSegment、PipelineState、SessionSummary
    error.rs               AppError(thiserror) + 可序列化
  providers/               外部能力抽象 + 实现
    mod.rs                 AsrProvider / TranslateProvider trait、工厂
    asr_openai.rs          OpenAI 兼容 /audio/transcriptions（multipart WAV）
    asr_whisper.rs         本地 whisper-rs（模型加载、转写）
    translate_google.rs    Google 免费端点（默认）
    translate_deepl.rs     DeepL API
    translate_microsoft.rs Azure Translator
    translate_llm.rs       OpenAI 兼容 chat/completions（含 Ollama）
    translate_libretranslate.rs
  audio/
    mod.rs                 AudioSource trait、设备信息、采集线程
    wasapi_capture.rs      Windows WASAPI 回环/麦克风采集
    pcm.rs                 混单声道 + 线性重采样到 16k + WAV 编码
    segmenter.rs           能量 VAD 分段（静音挂起、最短/最长时长）
  pipeline/
    mod.rs                 Pipeline：启动/停止、采集线程 + 处理任务、事件发射
    worker.rs              分段 → 识别 → 翻译 → 入库 → 发事件
  storage/
    settings_store.rs      JSON 原子写（临时文件 + rename）
    history_store.rs       SQLite DAO（sessions / segments）
  commands/                Tauri 命令薄层（参数校验 + 转发 service）
    settings.rs audio.rs session.rs history.rs overlay.rs providers.rs
  tray.rs                  托盘菜单
  frontend_events.rs       事件名常量与 payload 结构
```

依赖方向单向：`commands → pipeline/services → providers/audio/storage → domain`。`domain` 不依赖任何上层；`providers` 只依赖 `domain` 与 reqwest；`audio` 只依赖 `domain`；`pipeline` 通过 trait 注入采集源、识别、翻译、事件接收器与历史仓库，因此可用假实现做单元测试，不依赖声卡/Tauri/网络。

### 5.1 核心 trait

```rust
// providers
#[async_trait]
pub trait AsrProvider: Send + Sync {
    async fn transcribe(&self, input: AsrInput) -> Result<AsrOutput, AppError>;
}
pub struct AsrInput { pub wav: Vec<u8>, pub sample_rate: u32, pub language: Option<String> }
pub struct AsrOutput { pub text: String, pub detected_language: Option<String> }

#[async_trait]
pub trait TranslateProvider: Send + Sync {
    async fn translate(&self, req: TranslateRequest) -> Result<TranslateOutput, AppError>;
}
pub struct TranslateRequest { pub text: String, pub source: String, pub target: String }
pub struct TranslateOutput { pub text: String, pub detected_source: Option<String> }

// audio
pub trait AudioSource: Send {
    /// 阻塞读取一块 16k 单声道 f32 采样；None 表示结束/被停止。
    fn next_chunk(&mut self) -> Result<Option<Vec<f32>>, AppError>;
}
```

`Pipeline` 构造参数：`Arc<dyn AsrProvider>`、`Arc<dyn TranslateProvider>`、`Arc<dyn HistoryStore>`、`Box<dyn AudioSource + Send>`、事件 sink（`dyn Fn(PipelineEvent) + Send + Sync`）。这样生产环境由 Tauri `AppHandle::emit` 实现 sink，测试用收集器。

### 5.2 音频采集（Windows）

- 枚举设备：`DeviceEnumerator::get_device_collection(Direction::Render)`（回环用渲染设备）与 `Direction::Capture`（麦克风），返回 `{id, name, is_default}`。
- 采集线程：`initialize_mta()` → 选设备（id 为空取默认）→ `get_iaudioclient` → `get_mixformat` → `initialize_client(&mixfmt, Direction::Capture, EventsShared{autoconvert:false, buffer_duration_hns: default_period}, None)`（渲染设备 + `Direction::Capture` 即 WASAPI 回环）→ 事件驱动读取 `AudioCaptureClient::read_from_device` → 转 f32、混单声道、重采样 16k → 通过 channel 发给管线。
- 回环在无声时可能不产生数据包，读取循环用事件超时（~200ms）避免卡死。
- 停止：`AtomicBool` + 停止标志；线程退出时 `stop_stream`。

### 5.3 分段器（纯函数状态机）

- 输入 16k 单声道 f32；每 20ms 帧算 RMS。
- 阈值默认 0.012；连续语音达到 `min_speech_ms`（默认 600）开始记录；静音持续 `silence_ms`（默认 450）结束；单段上限 `max_segment_ms`（默认 6000），到上限强制切分。
- 输出 `Vec<f32>` 段（补少量前后静音），同时把 RMS 提供给 UI 电平表（节流 ~10Hz）。
- 纯函数可测：静音、单句、两句间隔、超长强制切分、极短噪声丢弃。

### 5.4 管线流程

1. 采集线程产出 16k f32 块 → tokio 任务送入 `Segmenter`。
2. 段完成 → `pcm::encode_wav`（16-bit mono 16k）→ `AsrProvider::transcribe`。
3. 识别文本非空 → `TranslateProvider::translate`（source=`auto` 或设置值）。
4. 写历史（`segments` 行）→ 发 `subtitle` 事件（含原文、译文、检测语言、延迟 ms、时间戳）。
5. 任何一步失败：发 `pipeline-error`（带阶段：识别/翻译）并继续监听，不中断会话；连续失败不做无限重试。
6. 停止：结束会话（写 `ended_at`），发 `pipeline-state`。

并发与背压（裁定）：单一消费任务串行处理分段（保证字幕顺序与语音顺序一致）；采集到处理之间用容量 4 的有界队列，队列满时丢弃最旧的未处理段（实时性优先，旧段已过时）。识别或翻译失败时：发 `pipeline-error`；若识别成功而翻译失败，仍以 `translated: None` 发出并入库该条字幕（界面显示原文 + 「翻译失败」徽标），不伪造译文。停止时：先停采集，给正在处理的分段最多 2 秒宽限完成并落库/发事件，再写 `ended_at` 并发 `pipeline-state`；退出应用同样给 2 秒宽限后结束进程。

运行中修改设置（裁定，wave 4 更新）：设置页自动保存，每次修改经 `patch_settings` 字段级落盘；管线在会话开始时对设置做快照。会话进行中，悬浮窗外观（透明度/字号/行数/宽度/高度/显示原文/锁定/点击穿透/高对比）随补丁立即应用并预览，主题立即生效，主窗口尺寸变更后立即应用；其余影响管线的设置（音频来源/设备、识别、翻译、语言、分段参数）从下一次会话开始生效，设置页提示「会话进行中：悬浮窗外观、主题与窗口尺寸立即生效，其余设置下次开始会话时生效」；全局快捷键修改后立即重新注册。手动缩放会同步回设置并广播事件（见 5.9）。

暂停/继续（wave 2 裁定）：`pause_session` 停止采集但保持会话打开（阶段 `paused`、`running: true`）；`resume_session` 为同一会话重启采集；暂停中停止等同正常停止；待机时暂停/继续为无操作并返回当前状态。运行中切换音频来源由前端确认后经 `patch_settings` 更新音频设置、结束当前会话并重新开始会话。

失败段重试（wave 2 裁定）：`retranslate_segment(segment_id)` 用当前已保存的翻译设置（含术语表与同会话前文上下文）重译单条；成功更新数据库并返回新段，provider 失败返回错误且不改库，未知 id 返回 `NotFound`。悬浮窗位置预设通过 `set_overlay_preset` 在当前显示器工作区内定位（距边缘 24px）。

`test_asr`（裁定）：用内置的 16k 单声道 WAV 语音样本（`assets/test_speech.wav`，由 Windows SAPI 生成并提交）走当前配置的识别后端，验证配置/模型可用；不临时录音。

`test_translation`（裁定）：把一段固定测试文本（可被前端传入）走当前翻译后端，返回译文或错误。

`test_asr` / `test_translation` / `engine_readiness`（wave 4 更新）：可接受可选的前端当前设置作为测试输入，不落盘；其中留空 / 空白的 API Key 字段由后端套用已保存凭据库密钥后再构造 provider。

导出（裁定，wave 4 更新）：后端命令 `export_session(session_id, format)` 按 Markdown / SRT / WebVTT 格式经 `tauri-plugin-dialog` 打开系统保存对话框并写文件，返回保存路径（用户取消返回 `None`）；历史搜索、重命名、收藏与删除单条字幕分别由 `search_history`、`rename_session`、`set_session_favorite`、`delete_segment` 提供。

悬浮窗联动（裁定）：`start_session` 时若悬浮窗隐藏则自动显示；`stop_session` 不隐藏悬浮窗，保留最后字幕，由用户通过悬浮窗按钮/托盘隐藏。

### 5.5 服务商实现要点

- **ASR — OpenAI 兼容**：`POST {base_url}/audio/transcriptions`，multipart：`file`(wav, filename=audio.wav)、`model`、可选 `language`、`response_format=json`；Bearer Key。解析 `{ "text": ... }`。默认 base `https://api.openai.com/v1`，模型 `whisper-1`。兼容 Groq（`https://api.groq.com/openai/v1`，`whisper-large-v3-turbo`）、SiliconFlow 等。
- **ASR — 本地 Whisper**：whisper-rs 0.16；模型路径默认 `~/.shio/models/ggml-base.bin`；首次使用按路径加载并缓存（`OnceLock`/Mutex 存 context）；`FullParams` 设置语言、`no_context`；收集段文本拼接。模型不存在时返回明确错误「请先在设置中下载或选择模型」。提供模型下载命令（ggml-tiny/base/small 从 HuggingFace 下载到 `~/.shio/models/`，发进度事件）。
- **内置测试语音**：`assets/test_speech.wav`（16k mono 16-bit，SAPI 合成的一句英文），`include_bytes!` 进二进制，供 `test_asr` 使用。
- **翻译 — Google（默认）**：`GET https://translate.googleapis.com/translate_a/single?client=gtx&sl={src}&tl={target}&dt=t&q={text}`；解析嵌套数组，拼接 `[0][i][0]`；`detected_source` 取 `[2]`。无需 Key。
- **翻译 — DeepL**：`POST https://api-free.deepl.com/v2/translate`（Key 以 `:fx` 结尾）或 `https://api.deepl.com/v2/translate`；Header `Authorization: DeepL-Auth-Key {key}`；JSON `{text:[...], target_lang, source_lang?}`；解析 `translations[0].text`。语言码映射（如 zh-CN→ZH，en→EN，ja→JA）。
- **翻译 — Microsoft**：`POST https://api.cognitive.microsofttranslator.com/translate?api-version=3.0&to={target}`（可选 `from`）；Header `Ocp-Apim-Subscription-Key`、可选 `Ocp-Apim-Subscription-Region`；JSON `[{"Text": ...}]`；解析 `[0].translations[0].text`。
- **翻译 — LLM（OpenAI 兼容，含 Ollama）**：`POST {base_url}/chat/completions`，`model`，messages：system「你是翻译引擎，只输出译文，不要解释」+ user 文本；解析 `choices[0].message.content`。默认 base `http://localhost:11434/v1`（Ollama）、模型 `qwen3:4b-instruct-2507-q4_K_M` 仅作占位默认值，可改。wave 2：请求附带同会话前几段作为上下文与术语表（每行 `原文 = 译文`）；本地 Whisper 过滤常见静音幻觉；模型下载支持官方 HuggingFace 与 hf-mirror 镜像，下载后校验大小与 SHA256。
- **翻译 — LibreTranslate**：`POST {base_url}/translate`，JSON `{q, source, target, format:"text", api_key?}`；解析 `translatedText`。
- 所有 provider 用 `reqwest::Client`（超时 30s，rustls），错误统一映射为 `AppError::Provider { provider, message }`，不吞错。
- `tauri-plugin-dialog` 用于导出保存对话框；不引入 fs 插件（写文件在 Rust 命令内完成）。

### 5.6 设置模型（默认值）

```rust
Settings {
  audio: { source: Loopback, device_id: None,
           silence_ms: 450, min_speech_ms: 600, max_segment_ms: 6000, threshold: 0.012 },
  asr: { provider: WhisperLocal,
         openai: { base_url: "https://api.openai.com/v1", api_key: "", model: "whisper-1" },
         local:  { model_path: "~/.shio/models/ggml-base.bin", download_source: "official" } }, // "official" | "mirror"
  translation: { provider: Google, source_language: "auto", target_language: "zh-CN",
                 glossary: "",
                 deepl: { api_key: "", pro: false },
                 microsoft: { api_key: "", region: "" },
                 llm: { base_url: "http://localhost:11434/v1", api_key: "", model: "qwen3:4b-instruct-2507-q4_K_M" },
                 libretranslate: { base_url: "https://libretranslate.com", api_key: "" } },
  overlay: { opacity: 0.86, font_size: 22, show_original: true, max_lines: 3,
             width: 760, height: 260, x: 100, y: 100, click_through: false, locked: false,
             contrast: "normal" },   // width 320–2400、height 120–1200；contrast: "normal" | "high"
  general: { theme: "system",       // "system" | "light" | "dark"
             main_window_width: 980, main_window_height: 680, // 720–2400 / 480–1600
             shortcuts: { toggle_session: "Ctrl+Shift+Space", toggle_overlay: "Ctrl+Shift+H",
                          toggle_click_through: "Ctrl+Shift+L", toggle_original: "Ctrl+Shift+O",
                          toggle_pause: "Ctrl+Shift+P" },
             close_behavior: "tray", // "tray" | "quit"
             launch_at_login: false, onboarded: false, tray_hint_shown: false }
}
```

缺失字段经 `#[serde(default)]` 使用默认值。`patch_settings` 对部分设置做字段级深合并（对象递归合并，数组与标量替换），再做校验：语言码在表中；数值范围（opacity 0.2–1.0、font_size 14–48、max_lines 1–8、overlay.width 320–2400、overlay.height 120–1200、main_window_width 720–2400、main_window_height 480–1600、分段参数下限）；provider 取值合法；快捷键每条非空绑定须含修饰键 + 非修饰键且互不重复（大小写不敏感），空字符串表示未绑定/禁用。API Key 持久化到系统凭据库，`settings.json` 中始终序列化为空字符串；`patch_settings` 收到空 / 空白密钥时保留已存密钥，非空值写入凭据库；`get_settings`、所有返回 `Settings` 的命令与 `settings-changed` 事件都返回脱敏后的空 `apiKey`，密钥仅能通过 `clear_api_key(field)` 或重置（`reset_settings` / `reset_settings_section` 的 `asr`、`translation`）清除。无效设置返回 `AppError::Validation`，不修改内存状态也不写入文件。`reset_settings_section` 按 `audio | asr | translation | overlay | appearance | shortcuts` 重置对应分区（`appearance` 保留快捷键、引导与托盘提示标记），其余输入返回校验错误。

### 5.7 存储

- `settings.json`：临时文件 + rename 原子写；加载失败/不存在时返回默认值（损坏文件备份为 `.bak` 并回到默认）。API Key 经 `keyring` 存入 Windows 凭据管理器，`settings.json` 中 apiKey 恒为空字符串。
- 日志与诊断：`~/.shio/logs/shio.log`（轮转保留 1 份，上限 2 MiB）；`export_diagnostics` 默认保存 `shio-diagnostics-YYYYMMDD-HHmmss.txt`，含版本、OS/arch、WebView2 版本、数据目录、脱敏设置摘要、音频设备、数据库计数与最近约 150 行日志。
- `shio.db`（SQLite，WAL，`rusqlite` bundled）：
  - `sessions(id INTEGER PK AUTOINCREMENT, started_at TEXT, ended_at TEXT, source_lang TEXT, target_lang TEXT, title TEXT, favorite INTEGER NOT NULL DEFAULT 0)`（旧库启动时按 `pragma table_info` 判断并 `ALTER TABLE` 补 `favorite` 列）
  - `segments(id INTEGER PK AUTOINCREMENT, session_id INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE, ts_ms INTEGER, original TEXT, translated TEXT, detected_lang TEXT, duration_ms INTEGER, latency_ms INTEGER)`（`translated` 允许 NULL 表示翻译失败）
  - 操作：`create_session`、`end_session`、`add_segment`、`list_sessions`（含段数/首句摘要与 `favorite`）、`session_segments`（支持 `limit`/`offset` 分页）、`retranslate` 更新段、`delete_session`、`delete_segment`（同时保持 FTS 索引同步，缺失 id 返回 `NotFound`）、`set_session_favorite`、`rename_session`、`search_history`、`clear_all`、`export_markdown(session_id)`。`add_segment` 在会话标题为空且此前无字幕时自动生成标题：取译文首行（为空 / 空白时回退原文），合并空白、最多 32 字，超出加 `…`；已有标题或用户清空后的标题不再改写。`Mutex<Connection>` 保护。

### 5.8 Tauri 命令与事件

命令（invoke）：`get_settings`、`patch_settings(patch)`、`reset_settings`、`reset_settings_section(section)`、`secret_status`、`clear_api_key(field)`、`list_audio_devices(kind)`、`start_session`、`stop_session`、`pause_session`、`resume_session`、`pipeline_state`、`list_sessions`、`session_segments(session_id, limit?, offset?)`（不传 limit 返回全部）、`search_history(query)`、`rename_session(session_id, title)`、`retranslate_segment(segment_id)`、`delete_session(session_id)`、`delete_segment(segment_id)`、`set_session_favorite(session_id, favorite)`、`clear_history`、`export_session(session_id, format)`、`show_overlay`、`hide_overlay`、`toggle_overlay`、`toggle_overlay_show_original`、`set_overlay_preset(preset)`、`set_overlay_click_through(enabled)`、`reset_overlay_position`、`show_main_window`、`test_asr(settings?)`、`test_translation(text, settings?)`、`engine_readiness(settings?)`、`list_whisper_models`、`download_whisper_model(name, source?)`、`delete_whisper_model(name)`、`shortcut_status`、`open_data_dir`、`open_logs_dir`、`data_stats`、`app_info`、`check_update`、`install_update`、`export_diagnostics`。`save_settings` 与前端 `saveSettings` 已移除。所有返回 `Settings` 的命令与事件都脱敏（`apiKey` 为空）；`patch_settings` 深合并补丁、校验、持久化、仅对变化字段应用副作用（悬浮窗、主窗口尺寸、开机自启、快捷键）、刷新托盘并广播 `settings-changed`；`reset_settings` 清空全部密钥并恢复默认；`reset_settings_section` 重置指定分区；`secret_status` 返回 `{ asrOpenai, translationDeepl, translationMicrosoft, translationLlm, translationLibretranslate }`；`clear_api_key(field)` 移除指定密钥。`test_asr` / `test_translation` / `engine_readiness` 传入可选的当前草稿 `Settings` 时只测该配置不落盘，留空的 API Key 沿用后端已保存密钥；`download_whisper_model` 显式 `source` 优先于设置中的下载源。

事件（Rust → 前端）：
- `subtitle`：`{ sessionId, id, tsMs, original, translated: string | null, detectedLang, durationMs, latencyMs, error? }`（翻译失败时 `translated` 为 `null`，`error` 字段给出阶段与信息）
- `subtitle-interim`：识别完成、译文返回前的临时字幕
- `pipeline-state`：`{ running, sessionId, phase: "idle"|"listening"|"paused"|"recognizing"|"translating"|"error", error? }`
- `pipeline-error`：`{ phase, message }`
- `audio-level`：`{ rms }`（约 10Hz）
- `settings-changed`：脱敏的完整 `Settings`
- `model-download`：`{ name, downloaded, total, done }`
- `update-progress`：`{ downloaded, total }`（下载更新时；`total` 为 0 表示未知）
- `navigate`：`"settings" | "history"`（托盘「打开设置…」「打开历史记录…」触发页面跳转）

### 5.9 窗口与托盘

- `main`（主窗口）：默认 980×680，最小 720×480，标题「Shio」；Windows 11 启用 Mica/Acrylic 窗口效果（`windowEffects`），其余系统回退纯色背景；位置与尺寸由 `tauri-plugin-window-state` 记忆（SIZE | POSITION | MAXIMIZED，存于 `%APPDATA%/com.shio.translator/.window-state.json`）并在下次启动恢复；`overlay` 被排除在该插件之外。
- 主窗口尺寸（wave 3）：保存于 `general.mainWindowWidth` / `mainWindowHeight`（u32，默认 980 / 680，范围 720–2400 / 480–1600）。经 `patch_settings` 变更或恢复默认时经 `apply_main_window_size` 应用到 `main`；最大化或最小化期间把按当前显示器工作区夹取后的目标暂存到 `AppState.pending_main_size`，窗口恢复后由首次 `Resized` 应用该目标并忽略系统恢复尺寸，保留保存的偏好。启动时不按设置调整窗口：window-state 插件先恢复已记住的尺寸，再由 `adopt_main_window_size` 把实际逻辑尺寸（跳过最大化/最小化、夹取到主窗口边界、只写内存与设置文件、不广播）同步进设置，升级或首次启动因此保留原有窗口尺寸；`--minimized`（开机自启）启动时不显示主窗口。手动拖动/缩放由 `WindowEvent::Resized` 进入 `handle_main_resized`：与当前值相等或等于按当前显示器工作区夹取后的已保存偏好（`is_clamped_preference`，防止小显示器临时缩小覆盖偏好）时忽略；否则更新内存，300ms 防抖落盘（`main_resize_generation` 代数保护，`persist_settings` 同时递增该代数与 `overlay_move_generation`，过期任务被丢弃），成功落盘后广播 `settings-changed` 快照，前端据此同步查询缓存与设置界面。
- `overlay`：初始隐藏，窗口尺寸取自 `settings.overlay.width` / `height`（默认 760×260，范围 320–2400 / 120–1200，可在设置中调整，`apply_overlay_settings` 应用尺寸并按工作区夹取位置），`decorations:false, transparent:true, alwaysOnTop:true, skipTaskbar:true, shadow:false, resizable:true`；内容 `background: transparent`，内部卡片自绘背景；顶部 `data-tauri-drag-region` 拖动（锁定时禁用）；点击穿透用 `set_ignore_cursor_events`；位置在 `WindowEvent::Moved` 时 300ms 防抖记忆，持久化设置时只合并实时位置、不覆盖设置中的宽高；x/y/w/h 持久化在 `settings.json`。
- 主窗口关闭事件：按 `general.closeBehavior` 处理——`tray`（默认）且 `!quitting` 时阻止并隐藏到托盘，`quit` 直接退出；托盘「退出」置 `quitting` 并退出。`launchAtLogin` 同步到开机自启动项，自启动注册参数 `["--minimized"]`；`tauri.conf.json` 中主窗口 `visible: false`，启动时仅在进程参数不含 `--minimized` 时显示并聚焦主窗口，隐藏启动不破坏 `adopt_main_window_size` 与 window-state 恢复。
- 托盘菜单（动态重建）：`tray::refresh(app)` 在设置持久化、管线状态变化与悬浮窗显示/隐藏时重建菜单（启动早期通过 `try_state` 安全跳过）。带勾选的复选项：`显示悬浮窗`（悬浮窗可见）、`显示原文`、`点击穿透`、`锁定位置`；`开始翻译` / `停止翻译` 随管线状态切换；`暂停翻译` / `继续翻译`（待机时禁用 `暂停翻译`）；`打开主窗口`、`打开设置…`、`打开历史记录…`（显示主窗口并发送 `navigate` 事件）、`退出`。左键单击托盘图标切换主窗口显示。
- 单实例插件避免重复启动。

## 6. 前端设计

完整设计系统、令牌表、页面解剖与测试契约见 [`docs/design-system.md`](../../design-system.md)。以下为架构摘要。

### 6.1 视觉方向（Tide Console，跟随系统主题）

- **主题**：默认 `system`，用 `matchMedia('(prefers-color-scheme: dark)')` 监听系统切换（并同步 Tauri 窗口标题栏主题）；设置里可强制浅色/深色。浅色与深色各自定义完整令牌。
  - 深色：深渊石墨底 `#07090c`，三层表面 `#0e1218 / #141922 / #1b222d`，顶栏与悬浮窗使用半透明模糊表面，主色潮汐青 `hsl(164 68% 59%)`，暖琥珀作警告，强调色仅用于主操作、选中与实时状态。
  - 浅色：雾白底 `#f1f4f7`，白色面板 `#ffffff` 与 `#f6f8fa` 嵌入表面，主色 `hsl(172 87% 33%)`，其余语义色等比适配。
  - 不使用蓝紫渐变、满屏毛玻璃、Emoji 图标；玻璃只用于顶栏与悬浮窗。
- **层级与形状**：内容放在 16px 圆角的抬升面板（柔和投影 + 1px 内高光）中，表单与统计块使用 12px 嵌入表面；控件 10px 圆角，主操作与徽标为胶囊形。
- **排版**：页面标题 20px 半粗，区块标题 15px，正文 13px，说明 11.5–12.5px；时间、延迟、段数等数值使用等宽字体与 `tabular-nums`。
- **动效**：页面切换 180ms 淡入上移，字幕条目 220ms 入场，状态点呼吸环 1.9s，侧边栏展开/收起 200ms 宽度过渡；全部尊重 `prefers-reduced-motion`。
- **图标**：统一 lucide-react，不用 Emoji。

### 6.2 页面
- **外壳**：可折叠侧边栏（`aside#app-sidebar`，`data-collapsed="true|false"`；展开 208px 含品牌标记、Shio 字标、文字标签与底部版本号，折叠 68px 仅图标且标签 `sr-only`，`nav[aria-label="主导航"]`，状态存于 `localStorage` 键 `shio.sidebar.collapsed`，默认展开）+ 48px 玻璃顶栏（搜索命令按钮）+ 命令面板（`Ctrl+K`，含「最近使用」与暂停/继续、显隐原文、悬浮窗位置预设、重新打开引导、查看快捷键、检查更新、打开数据目录、导出诊断信息、7 个设置分区跳转等命令，设置写入经 `patch_settings`）+ `Ctrl+1/2/3` 切页 + `?` 快捷键帮助 + 首次使用引导三步对话框（第 2 步可配置引擎并即时保存）+ 页面切换动画；订阅 `navigate` 事件切换页面。
- **实时翻译**：`PageHeader` 之下是会话控制台面板（相位环与唯一 `role="status"`、引擎链路、开始/暂停/继续/停止按钮、音频输入行、三宫格统计、32 段波形电平与 VAD 阈值线），随后是就绪预检、错误横幅（含「重新开始」/「检查设置」）、可关闭的会话摘要卡与字幕流面板（`role="log"`，逐行时间戳/延迟胶囊、语言码、译文与原文，失败条目保留原文并标记并提供「重试翻译」，每条可复制；超过 200 条时提示仅显示最近 200 条并可查看历史记录）。空状态给出明确引导。
- **设置**：自动保存的主从设置页——没有「保存设置」按钮、未保存标记、草稿或滚动高亮。左栏 `nav[aria-label="设置分区"]` 按「识别与翻译」（音频 / 语音识别 / 翻译服务）、「外观与系统」（悬浮窗 / 外观与行为 / 快捷键）、「数据与关于」（关于与数据）三组导航，右栏只渲染当前分区；顶部为紧凑「引擎就绪」条（语音识别 / 翻译服务两行与「重新检测」）与会话运行中提示。前 6 个分区有「恢复本节默认」（二次确认），「关于与数据」包含应用信息、打开数据目录 / 日志目录、更新、诊断导出、重新打开引导、数据占用统计、清空历史（二次确认）与全局「恢复默认设置」。共享原语提供防抖文本输入、`SecretField`（显示/隐藏、已保存、清除）、滑块 + 数值输入框；API Key 经 IPC 脱敏，仅能显式清除或重置；测试识别/测试翻译使用当前设置并由后端沿用已存密钥；模型下载进度全局缓存并显式传入下载源；悬浮窗外观修改即时预览；主窗口尺寸（宽度 720–2400 / 高度 480–1600）与手动缩放外部同步逻辑保持（见 4.3 与上方 5.9）。
- **历史记录**：两栏面板布局。左栏会话列表带搜索、收藏筛选（全部 / 收藏）、时间、段数、摘要、收藏星标、进行中徽标与悬停删除；右栏详情展示日期、语言对、收藏、字幕条数、重命名/导出/复制与分页（「加载更多」）字幕时间线，每条字幕可复制或打开「删除字幕」确认后删除；新会话首段自动生成标题（最多 32 字 + `…`）。「清空历史」位于会话列表标题栏，运行中禁用。删除会话、删除字幕、清空均二次确认。
- **悬浮窗**：透明窗口上的玻璃卡片；顶栏为拖动手柄、状态点（含相位色类名）、阶段文案、迷你波形与悬停显示的圆形按钮（开始/停止、显示/隐藏原文、主窗口、隐藏），锁定时禁止拖动；字幕区按 `max_lines` 显示最近若干条，译文大字、原文小字（可关），新条目轻量上浮入场；空状态「等待音频…」；窗口宽高、字体大小、透明度、高对比模式与位置预设实时响应设置。

### 6.3 代码组织
```
src/
  main.tsx               按窗口 label 挂载主窗口或悬浮窗
  App.tsx                QueryClientProvider、主题、settings-changed / model-download 等事件订阅（含模型下载进度全局缓存）、窗口分流与 Toaster
  components/layout/     AppShell、SidebarRail、TopBar、PageHeader、CommandPalette、ShortcutHelpDialog
  components/settings/   SettingTextInput、SecretField、NumberSliderField、SectionHeading、SettingsSection 等共享设置原语
  components/transcript/ TranscriptItem（实时流与历史详情共用）
  components/ui/         button, badge, dialog, input, label, kbd, progress, select, skeleton, slider, switch, tooltip
  features/live/         LivePage、SessionDeck、SessionStats、LevelMeter、SourceControl、SubtitleFeed、usePipeline
  features/settings/     SettingsPage、useSettings、ModelManager、LanguageSelect、sections/*
  features/history/      HistoryPage、useHistory
  features/overlay/      OverlayApp、OverlayCard、useOverlay
  features/onboarding/   OnboardingDialog（含可操作的引擎配置步骤）
  lib/api/               invoke 封装（每个领域一个文件）+ 事件订阅
  lib/                   clipboard、format、providers、navigation、pipeline-status、shortcuts、icons、theme、utils
  types/                 Settings、SubtitleSegment、SessionSummary（含 favorite）、SecretStatus、DataStats 等（与 Rust serde camelCase 对齐）
  index.css              设计令牌、基础样式与组件层
```
Tauri 命令参数/返回统一 camelCase（`#[serde(rename_all = "camelCase")]`），前端类型镜像。

## 7. 测试与验证

- Rust 单元测试（`cargo test`，不依赖硬件/网络）：
  - settings 默认值、校验拒绝越界、JSON 往返（含主窗口默认 980 / 680 与 720–2400 / 480–1600 范围）；
  - `pcm`：立体声混单声道、重采样长度与幅度合理、WAV 头合法；
  - `segmenter`：静音/单句/双句/超长切分/短噪声丢弃；
  - providers：用本地 mock HTTP（`wiremock` 或 std TcpListener）验证 Google/DeepL/Microsoft/LLM/LibreTranslate/OpenAI-ASR 的请求形状、解析与错误映射；
  - `history_store`：临时目录建库、写会话与段、列表、导出、删除、清空；
  - `pipeline`：假 `AudioSource` + 假 ASR/翻译 + 内存历史 + 收集 sink，验证事件序列、历史落库、识别失败发错误事件且不中断；
  - `commands::overlay`：主窗口尺寸夹取（最小/最大边界与工作区）、显示器钳制偏好守卫（`clamped_preference_guard_detects_monitor_capped_sizes`）、悬浮窗持久化只合并实时位置并保留设置中的宽高、主窗口缩放 300ms 防抖落盘的代数保护（成功返回快照；显式变更递增代数后过期任务返回 `None` 被丢弃）；
  - `commands::settings`：`patch_settings` 深合并与校验失败不改状态、空密钥保留已存密钥、`clear_api_key` 清除凭据与内存、所有返回与 `settings-changed` 脱敏（内存保持已填充）、`reset_settings_section` 各分区与保留字段、`test_*` / `engine_readiness` 草稿按空密钥沿用已存密钥解析、`download_whisper_model` 显式下载源；`history_store` 收藏列迁移与列表/搜索、`delete_segment` 同步 FTS、首段自动标题、`data_stats` 统计。
- Rust 集成/烟测：本地 Ollama（已运行，`qwen3:4b-instruct`）验证 LLM 翻译真实请求；Google 端点真实请求验证；WASAPI 设备枚举与短时采集烟测（可选，取决于当前声卡）；whisper 模型下载后本地转写烟测（网络允许时）。
- 前端：`pnpm check:versions`、`pnpm typecheck`、`pnpm test:unit`（vitest + testing-library：工具函数、快捷键、设置页（主从分区切换、自动保存字段级补丁、分区重置与全局重置、密钥脱敏/清除、模型下载进度缓存、窗口尺寸防抖提交与外部同步）、实时页（错误操作、会话摘要、截断提示、复制、来源切换补丁）、字幕流、悬浮窗、历史（收藏切换/筛选、删除字幕确认、分页/重试）、引导与命令面板、侧边栏折叠与持久化、`navigate` 事件切页）、`pnpm build:renderer`；发布流水线见 `.github/workflows/release.yml`。
- 视觉验证：`scripts/visual-check.mjs` 用本机 Chrome / Edge（`playwright-core`）打开 Vite 预览（devMock 提供数据），在 1440×900 浅/深色下截取实时页、历史页、设置页与悬浮窗，页面或控制台错误会使脚本失败；另用 980×680（真实窗口尺寸）逐页检查布局与命令面板。
- 整体：`cargo clippy --all-targets -- -D warnings`、`cargo test`、`cargo build`；启动构建出的 exe 确认存活后关闭。
- 未验证项（交付时说明）：真实 GPU 悬浮窗透明/置顶/拖动、真实声卡回环长时间稳定性、真实云 API Key 调用。

## 8. Git 提交计划（Conventional Commits，按主题）

1. `docs: add design spec for Shio real-time translator`
2. `docs: add implementation plan`
3. `chore: scaffold Tauri 2 + React workspace`
4. `feat(domain): add settings, language and subtitle models`
5. `feat(storage): add settings store and SQLite history store`
6. `feat(providers): add translation providers and OpenAI-compatible ASR`
7. `feat(audio): add WASAPI capture, PCM conversion and VAD segmenter`
8. `feat(providers): add local whisper.cpp ASR`
9. `feat(pipeline): add capture-to-subtitle pipeline`
10. `feat(commands): add Tauri commands, events, tray and overlay window`
11. `feat(ui): add design system and main window pages`
12. `feat(overlay): add floating subtitle overlay`
13. `test(ui): add frontend tests and visual verification`

## 9. 构建者检查后的裁定（我的决定）

构建者检查提出的 7 个问题均可在不改变产品形态的前提下裁定，已写入正文对应章节：

1. **管线并发**：串行消费 + 容量 4 有界队列，满则丢最旧未处理段；顺序与语音一致。
2. **会话中改设置**：管线快照设置；悬浮窗外观即时生效，其余下次会话生效并提示。
3. **`test_asr`**：用内置 `assets/test_speech.wav` 走当前识别后端，不临时录音。
4. **识别成功翻译失败**：仍发出并入库原文，`translated: null`，界面显示原文 + 失败徽标，并发 `pipeline-error`。
5. **导出**：Rust 命令 `export_session(session_id, format)` 按 Markdown / SRT / WebVTT 经 `tauri-plugin-dialog` 保存对话框写文件并返回路径（取消返回 `None`）。
6. **悬浮窗联动**：开始时自动显示；停止时保留悬浮窗与最后字幕。
7. **停止/退出时在途分段**：最多 2 秒宽限完成落库，再结束会话/退出。

## 10. 留给构建者决定

- 具体组件内部实现细节（如电平表用 CSS 还是 canvas、Select 用 Radix 还是原生）。
- 测试中 mock HTTP 的选型（wiremock / 手写 TCP）。
- 文案措辞（中文为主）。
- 构建脚本细节（npm/pnpm；本机 pnpm 已装，优先 pnpm）。

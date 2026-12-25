# Shio 实时音频翻译 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 构建 Windows 桌面软件 Shio：采集系统声音回环或麦克风，实时语音识别 + 翻译，以液态玻璃悬浮字幕窗叠加显示，并提供主窗口（实时控制 / 设置 / 历史）。

**Architecture:** Tauri 2 + Rust 分层后端（domain ← providers / audio / storage ← pipeline ← commands ← lib.rs），React 18 + TypeScript + Tailwind + Radix 前端；两窗口（`main` 与透明置顶 `overlay`）；数据存 `~/.shio/`（`settings.json`、`shio.db`、`models/`）。

**Tech Stack:** Rust 1.100 / Tauri 2.13 / tokio / serde / reqwest(rustls) / rusqlite(bundled) / wasapi 0.28 / whisper-rs 0.16 / hound / thiserror / tauri-plugin-dialog / tauri-plugin-single-instance；React 18 / TypeScript / Vite 7 / TailwindCSS 3.4 / Radix 原语 / lucide-react / sonner / framer-motion / @tanstack/react-query / vitest / @testing-library/react；pnpm。

**Spec:** `docs/superpowers/specs/2026-12-25-shio-realtime-translator-design.md`

## Global Constraints

- 仅 Windows 实现真实音频采集（`#[cfg(windows)]` 隔离 wasapi）；其它平台 `open_source` 返回 `AppError::Audio("当前平台不支持音频采集")`，其余代码跨平台可编译。
- 数据目录：`SHIO_DATA_DIR` 环境变量优先，否则 `~/.shio/`。所有存储路径通过 `paths.rs` 解析，测试注入临时目录。
- 所有前后端交换结构体 `#[serde(rename_all = "camelCase")]`；Tauri 命令 Rust 参数 snake_case，前端 invoke 用 camelCase。
- 错误统一 `AppError`（`domain/error.rs`，thiserror），实现 `Serialize` 输出 `{ kind, message }`；禁止吞错、禁止假数据兜底。
- 默认设置：`audio.source=loopback`、`asr.provider=whisper_local`、`translation.provider=google`、`translation.source_language=auto`、`translation.target_language=zh-CN`、`general.theme=system`、`overlay={opacity:0.86,fontSize:22,showOriginal:true,maxLines:3,width:760,height:260,x:100,y:100,clickThrough:false,locked:false}`。
- 默认跟随系统主题；液态玻璃 + 3D 动效；深浅两套令牌都要好看；尊重 `prefers-reduced-motion`；图标只用 lucide-react，不用 Emoji，不用蓝紫渐变。
- Rust 检查：`cargo fmt`、`cargo clippy --all-targets -- -D warnings`、`cargo test`。前端检查：`pnpm typecheck`、`pnpm test:unit`、`pnpm build:renderer`。
- 本机构建 whisper-rs 需 cmake 在 PATH：`export PATH="/c/Program Files (x86)/Microsoft Visual Studio/2022/BuildTools/Common7/IDE/CommonExtensions/Microsoft/CMake/CMake/bin:$PATH"`。
- 提交：Conventional Commits，只暂存本任务文件，不使用 `git add -A`。

## Review Focus

1. 翻译失败（识别成功）：`subtitle` 事件与历史行必须保留原文、`translated: null`，界面显示「翻译失败」徽标，且管线继续监听（Task 8 / 11 / 14 测试覆盖）。
2. 分段边界：静音输入不得产生空段；达到 `max_segment_ms` 强制切分不得丢语音、不得产生零长度段（Task 6 测试覆盖）。
3. 停止会话：`stop` 必须只结束一次会话（`ended_at` 写入一次）、在宽限内返回 `Idle`，自然结束（音源 EOF）与手动停止走同一收尾路径（Task 8 测试覆盖）。
4. 设置损坏/非法：非法值保存必须返回 `Validation` 且不覆盖原文件；损坏的 `settings.json` 必须备份 `.bak` 并回退默认，启动不崩（Task 2 / 3 测试覆盖）。
5. 服务商错误：任意服务商非 2xx、网络错误、非预期 JSON 必须映射为 `AppError::Provider { provider, message }`（含服务商名），不得 panic（Task 4 / 5 测试覆盖）。
6. 悬浮窗：必须遵守 `maxLines`、`showOriginal`、`fontSize`、`opacity`，深浅主题下文字可读（Task 14 测试覆盖）。

---

### Task 1: 脚手架（Tauri 2 + React/TS + Tailwind + 图标 + 测试语音）

**Files:**
- Create: `package.json`, `pnpm-workspace.yaml`(不需要), `vite.config.ts`, `tsconfig.json`, `tsconfig.node.json`, `tailwind.config.ts`, `postcss.config.js`, `index.html`, `.gitignore`, `src/main.tsx`, `src/index.css`, `src/vite-env.d.ts`
- Create: `src-tauri/Cargo.toml`, `src-tauri/build.rs`, `src-tauri/tauri.conf.json`, `src-tauri/capabilities/default.json`, `src-tauri/src/main.rs`, `src-tauri/src/lib.rs`
- Create: `src-tauri/icons/{32x32.png,128x128.png,128x128@2x.png,icon.png,icon.ico}`, `src-tauri/assets/test_speech.wav`

**Interfaces:**
- Produces: crate `shio_lib`（`src-tauri/src/lib.rs` 导出 `pub fn run()`）；bin `shio`；前端入口 `index.html → src/main.tsx`；`@/` 路径别名指向 `src/`。

- [ ] **Step 1: 写根配置文件**

`package.json`（关键字段）：
```json
{
  "name": "shio",
  "private": true,
  "version": "0.1.0",
  "type": "module",
  "scripts": {
    "dev": "vite",
    "dev:renderer": "vite",
    "build": "tsc --noEmit && vite build",
    "build:renderer": "vite build",
    "preview": "vite preview --port 4173 --strictPort",
    "tauri": "tauri",
    "typecheck": "tsc --noEmit",
    "test:unit": "vitest run",
    "test:unit:watch": "vitest"
  },
  "dependencies": {
    "@radix-ui/react-dialog": "^1.1.15",
    "@radix-ui/react-label": "^2.1.7",
    "@radix-ui/react-scroll-area": "^1.2.10",
    "@radix-ui/react-select": "^2.2.6",
    "@radix-ui/react-separator": "^1.1.7",
    "@radix-ui/react-slider": "^1.3.5",
    "@radix-ui/react-slot": "^1.2.3",
    "@radix-ui/react-switch": "^1.2.6",
    "@radix-ui/react-tabs": "^1.1.13",
    "@radix-ui/react-tooltip": "^1.2.8",
    "@tanstack/react-query": "^5.90.3",
    "@tauri-apps/api": "^2.10.1",
    "class-variance-authority": "^0.7.1",
    "clsx": "^2.1.1",
    "framer-motion": "^12.23.25",
    "lucide-react": "^0.542.0",
    "react": "^18.3.1",
    "react-dom": "^18.3.1",
    "sonner": "^2.0.7",
    "tailwind-merge": "^3.3.1"
  },
  "devDependencies": {
    "@tauri-apps/cli": "^2.12.4",
    "@testing-library/jest-dom": "^6.6.3",
    "@testing-library/react": "^16.0.1",
    "@testing-library/user-event": "^14.5.2",
    "@types/node": "^20.0.0",
    "@types/react": "^18.3.0",
    "@types/react-dom": "^18.3.0",
    "@vitejs/plugin-react": "^4.2.0",
    "autoprefixer": "^10.4.20",
    "jsdom": "^25.0.0",
    "postcss": "^8.4.49",
    "tailwindcss": "^3.4.17",
    "tailwindcss-animate": "^1.0.7",
    "typescript": "^5.6.0",
    "vite": "^7.3.0",
    "vitest": "^2.1.0"
  }
}
```

`vite.config.ts`：`plugins: [react()]`；`resolve.alias: { "@": path.resolve(__dirname, "src") }`；`clearScreen: false`；`server: { port: 1420, strictPort: true, watch: { ignored: ["**/src-tauri/**"] } }`；`build: { target: "chrome105" }`；`test: { environment: "jsdom", globals: true, setupFiles: "./src/test/setup.ts", css: true }`（文件头 `/// <reference types="vitest" />`）。

`tsconfig.json`：`strict: true`、`noUnusedLocals: true`、`noUnusedParameters: true`、`noFallthroughCasesInSwitch: true`、`jsx: "react-jsx"`、`moduleResolution: "bundler"`、`paths: { "@/*": ["./src/*"] }`、`types: ["vitest/globals", "@testing-library/jest-dom"]`、`include: ["src"]`。

`tailwind.config.ts`：`darkMode: "class"`；`content: ["./index.html", "./src/**/*.{ts,tsx}"]`；`theme.extend` 映射 CSS 变量（`--background`, `--foreground`, `--card`, `--primary`, `--muted-foreground`, `--border`, `--ring`, `--success`, `--warning`, `--destructive` 用 `hsl(var(--x) / <alpha-value>)`），`borderRadius: { lg: "var(--radius)", md: "calc(var(--radius) - 4px)", sm: "calc(var(--radius) - 8px)" }`；`plugins: [tailwindcssAnimate]`。

`src-tauri/tauri.conf.json`：
```json
{
  "$schema": "https://schema.tauri.app/config/2",
  "productName": "Shio",
  "version": "0.1.0",
  "identifier": "com.shio.translator",
  "build": {
    "beforeDevCommand": "pnpm dev:renderer",
    "devUrl": "http://localhost:1420",
    "beforeBuildCommand": "pnpm build:renderer",
    "frontendDist": "../dist"
  },
  "app": {
    "windows": [
      {
        "label": "main", "title": "Shio", "width": 980, "height": 680,
        "minWidth": 860, "minHeight": 600, "center": true,
        "windowEffects": { "effects": ["mica"] }
      },
      {
        "label": "overlay", "title": "Shio Overlay", "url": "index.html",
        "width": 760, "height": 260, "visible": false, "decorations": false,
        "transparent": true, "alwaysOnTop": true, "skipTaskbar": true,
        "shadow": false, "resizable": true
      }
    ],
    "security": { "csp": null }
  },
  "bundle": {
    "active": true, "targets": "all",
    "icon": ["icons/32x32.png", "icons/128x128.png", "icons/128x128@2x.png", "icons/icon.ico"]
  }
}
```

`src-tauri/capabilities/default.json`：`identifier: "default"`，`windows: ["main", "overlay"]`，`permissions: ["core:default", "core:window:allow-start-dragging", "dialog:default"]`。

`src-tauri/Cargo.toml`（本任务先放核心依赖，whisper-rs 在 Task 5 加）：
```toml
[package]
name = "shio"
version = "0.1.0"
description = "Shio real-time audio translator"
edition = "2021"
rust-version = "1.85"

[lib]
name = "shio_lib"
crate-type = ["rlib"]
doctest = false

[[bin]]
name = "shio"
path = "src/main.rs"
test = false

[build-dependencies]
tauri-build = { version = "2", features = [] }

[dependencies]
tauri = { version = "2", features = ["tray-icon", "image-png"] }
tauri-plugin-dialog = "2"
tauri-plugin-single-instance = "2"
serde = { version = "1", features = ["derive"] }
serde_json = "1"
tokio = { version = "1", features = ["macros", "rt-multi-thread", "time", "sync", "fs", "io-util"] }
reqwest = { version = "0.12", default-features = false, features = ["json", "multipart", "rustls-tls", "stream"] }
rusqlite = { version = "0.37", features = ["bundled"] }
async-trait = "0.1"
thiserror = "2"
anyhow = "1"
chrono = { version = "0.4", features = ["serde"] }
dirs = "6"
hound = "3.5"
futures-util = "0.3"

[target.'cfg(windows)'.dependencies]
wasapi = "0.28"

[dev-dependencies]
wiremock = "0.6"
tempfile = "3"
tokio = { version = "1", features = ["macros", "rt-multi-thread", "test-util"] }

[profile.dev]
debug = "line-tables-only"

[profile.release]
codegen-units = 16
lto = "thin"
opt-level = "s"
panic = "unwind"
strip = "symbols"
```

`src-tauri/build.rs`：`fn main() { tauri_build::build() }`。
`src-tauri/src/main.rs`：`#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")] fn main() { shio_lib::run() }`。
`src-tauri/src/lib.rs`（占位，Task 9 替换）：
```rust
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .run(tauri::generate_context!())
        .expect("error while running Shio");
}
```
`src/main.tsx`（占位，Task 10 替换）：挂载一个 `<div>Shio</div>`；`src/index.css`：`@tailwind base; @tailwind components; @tailwind utilities;`；`src/test/setup.ts`：`import "@testing-library/jest-dom";`。
`.gitignore`：`node_modules/`, `dist/`, `src-tauri/target/`, `.superpowers/`, `*.log`, `.DS_Store`。

- [ ] **Step 2: 生成图标与测试语音**

用 PowerShell（System.Drawing）生成 1024×1024 图标：深墨底 `#0B0E13` 圆角方块，青绿 `#2DD4BF` 的潮汐双弧线；导出 `icon.png` 并缩放为 `32x32.png`、`128x128.png`、`128x128@2x.png`（256）与 `icon.ico`（含 16/32/48/256）到 `src-tauri/icons/`。脚本为一次性脚手架，生成后删除。
用 SAPI 生成测试语音（保留资产提交）：
```powershell
Add-Type -AssemblyName System.Speech
$s = New-Object System.Speech.Synthesis.SpeechSynthesizer
New-Item -ItemType Directory -Force -Path "E:\Shio\src-tauri\assets" | Out-Null
$s.SetOutputToWaveFile("E:\Shio\src-tauri\assets\test_speech.wav")
$s.Speak("Hello, this is a test of the speech recognition system.")
$s.Dispose()
```

- [ ] **Step 3: 安装并验证脚手架**

Run: `pnpm install` → 成功生成 `pnpm-lock.yaml`。
Run: `pnpm build:renderer` → `dist/` 生成。
Run（在 `src-tauri/`，先 `export PATH="...CMake/bin:$PATH"`）: `cargo check` → 编译通过。
Run: `cargo fmt --check` → 通过。

- [ ] **Step 4: Commit**

```bash
git add package.json pnpm-lock.yaml vite.config.ts tsconfig.json tsconfig.node.json tailwind.config.ts postcss.config.js index.html .gitignore src/main.tsx src/index.css src/vite-env.d.ts src/test/setup.ts src-tauri/Cargo.toml src-tauri/Cargo.lock src-tauri/build.rs src-tauri/tauri.conf.json src-tauri/capabilities/default.json src-tauri/src/main.rs src-tauri/src/lib.rs src-tauri/icons src-tauri/assets/test_speech.wav
git commit -m "chore: scaffold Tauri 2 + React workspace"
```

---

### Task 2: 领域模型（settings / language / subtitle / error）

**Files:**
- Create: `src-tauri/src/domain/mod.rs`, `settings.rs`, `language.rs`, `subtitle.rs`, `error.rs`
- Modify: `src-tauri/src/lib.rs`（`pub mod domain;`）

**Interfaces:**
- Produces:
  - `domain::error::{AppError, AppResult}`（`AppError` 变体：`Validation(String)`, `Config(String)`, `Storage(String)`, `Audio(String)`, `Provider { provider: String, message: String }`, `Io(String)`, `NotFound(String)`；`Serialize` → `{ "kind": "...", "message": "..." }`；`From<std::io::Error>`, `From<rusqlite::Error>`, `From<serde_json::Error>`, `From<reqwest::Error>`）。
  - `domain::settings::{Settings, AudioSettings, AudioSourceKind, AsrSettings, AsrProviderKind, OpenAiAsrConfig, LocalWhisperConfig, TranslationSettings, TranslationProviderKind, DeepLConfig, MicrosoftConfig, LlmConfig, LibreTranslateConfig, OverlaySettings, GeneralSettings, ThemeMode}`；`Settings::default()`、`Settings::validate(&self) -> AppResult<()>`。
  - `domain::language::{LANGUAGES, is_valid_source_language, is_valid_target_language, language_name, iso639_1, google_code, deepl_code, microsoft_code, libretranslate_code, llm_language_name}`。
  - `domain::subtitle::{SubtitleSegment, SessionSummary, PipelineState, PipelinePhase}`。

- [ ] **Step 1: 写失败测试**（`domain/settings.rs`、`language.rs` 内 `#[cfg(test)]`）

```rust
#[test]
fn default_settings_match_spec() {
    let s = Settings::default();
    assert_eq!(s.audio.source, AudioSourceKind::Loopback);
    assert_eq!(s.audio.silence_ms, 450);
    assert_eq!(s.audio.min_speech_ms, 600);
    assert_eq!(s.audio.max_segment_ms, 6000);
    assert!((s.audio.threshold - 0.012).abs() < 1e-6);
    assert_eq!(s.asr.provider, AsrProviderKind::WhisperLocal);
    assert_eq!(s.translation.provider, TranslationProviderKind::Google);
    assert_eq!(s.translation.source_language, "auto");
    assert_eq!(s.translation.target_language, "zh-CN");
    assert_eq!(s.general.theme, ThemeMode::System);
    assert_eq!(s.overlay.max_lines, 3);
    assert!((s.overlay.opacity - 0.86).abs() < 1e-6);
    assert!(s.overlay.show_original);
}

#[test]
fn settings_roundtrip_uses_camel_case() {
    let s = Settings::default();
    let json = serde_json::to_string(&s).unwrap();
    assert!(json.contains("\"maxSegmentMs\":6000"));
    assert!(json.contains("\"sourceLanguage\":\"auto\""));
    assert!(json.contains("\"provider\":\"whisper_local\""));
    assert!(json.contains("\"provider\":\"google\""));
    assert_eq!(serde_json::from_str::<Settings>(&json).unwrap(), s);
}

#[test]
fn validate_rejects_out_of_range_overlay() {
    let mut s = Settings::default();
    s.overlay.opacity = 0.1;
    assert!(matches!(s.validate(), Err(AppError::Validation(_))));
    s.overlay.opacity = 0.86;
    s.overlay.font_size = 8;
    assert!(matches!(s.validate(), Err(AppError::Validation(_))));
    s.overlay.font_size = 22;
    s.overlay.max_lines = 0;
    assert!(matches!(s.validate(), Err(AppError::Validation(_))));
}

#[test]
fn validate_rejects_unknown_language() {
    let mut s = Settings::default();
    s.translation.target_language = "xx-YY".into();
    assert!(matches!(s.validate(), Err(AppError::Validation(_))));
    s.translation.target_language = "auto".into();
    assert!(matches!(s.validate(), Err(AppError::Validation(_))));
    s.translation.target_language = "zh-CN".into();
    s.translation.source_language = "nope".into();
    assert!(matches!(s.validate(), Err(AppError::Validation(_))));
}

#[test]
fn validate_rejects_inverted_segment_bounds() {
    let mut s = Settings::default();
    s.audio.max_segment_ms = 500;
    s.audio.min_speech_ms = 600;
    assert!(matches!(s.validate(), Err(AppError::Validation(_))));
}

#[test]
fn provider_code_mappings() {
    assert_eq!(deepl_code("zh-CN"), Some("ZH-HANS"));
    assert_eq!(deepl_code("zh-TW"), Some("ZH-HANT"));
    assert_eq!(deepl_code("en"), Some("EN"));
    assert_eq!(deepl_code("auto"), None);
    assert_eq!(microsoft_code("zh-CN"), "zh-Hans");
    assert_eq!(microsoft_code("zh-TW"), "zh-Hant");
    assert_eq!(microsoft_code("en"), "en");
    assert_eq!(iso639_1("zh-CN"), Some("zh"));
    assert_eq!(iso639_1("en"), Some("en"));
    assert_eq!(iso639_1("auto"), None);
    assert_eq!(llm_language_name("zh-CN"), "Simplified Chinese");
    assert_eq!(llm_language_name("ja"), "Japanese");
    assert_eq!(google_code("zh-CN"), "zh-CN");
    assert_eq!(libretranslate_code("zh-CN"), "zh");
    assert!(is_valid_target_language("zh-CN"));
    assert!(!is_valid_target_language("auto"));
    assert!(is_valid_source_language("auto"));
}
```

- [ ] **Step 2: 运行测试确认失败**

Run: `cargo test --lib domain` → 编译失败（模块/类型不存在）。

- [ ] **Step 3: 实现**

`language.rs`：`LANGUAGES: &[(&str, &str)] = &[("zh-CN","简体中文"),("zh-TW","繁體中文"),("en","English"),("ja","日本語"),("ko","한국어"),("fr","Français"),("de","Deutsch"),("es","Español"),("ru","Русский"),("pt","Português"),("it","Italiano"),("ar","العربية"),("th","ไทย"),("vi","Tiếng Việt"),("id","Bahasa Indonesia"),("hi","हिन्दी"),("tr","Türkçe"),("nl","Nederlands"),("pl","Polski"),("uk","Українська")]`。`iso639_1` 映射表（zh-CN/zh-TW→zh，其余取主语言码）；`deepl_code` 覆盖常见语言（zh-CN→ZH-HANS, zh-TW→ZH-HANT, en→EN, ja→JA, ko→KO, fr→FR, de→DE, es→ES, ru→RU, pt→PT-BR, it→IT, ar→AR, tr→TR, nl→NL, pl→PL, uk→UK）；`microsoft_code`（zh-CN→zh-Hans, zh-TW→zh-Hant, 其余原码）；`libretranslate_code`（zh-CN/zh-TW→zh，其余取主语言码）；`llm_language_name` 返回英文语言名（"Simplified Chinese", "Traditional Chinese", "English", "Japanese", "Korean", "French", "German", "Spanish", "Russian", "Portuguese", "Italian", "Arabic", "Thai", "Vietnamese", "Indonesian", "Hindi", "Turkish", "Dutch", "Polish", "Ukrainian"）。

`settings.rs`：按 Interfaces 定义所有结构体与默认值；`validate()` 检查：`opacity 0.2..=1.0`、`font_size 14..=48`、`max_lines 1..=8`、`width 320..=2400`、`height 120..=1200`、`silence_ms 150..=3000`、`min_speech_ms 100..=3000`、`max_segment_ms 1000..=15000`、`max_segment_ms >= min_speech_ms`、`threshold 0.001..=0.2`、语言合法、`asr.openai.base_url` / `llm.base_url` / `libretranslate.base_url` 非空。每个字段加 `#[serde(default)]` 以便缺字段时用默认值。

`error.rs`：定义 `AppError`，手写 `impl Serialize`（`{ kind, message }`，`kind` 取 `validation|config|storage|audio|provider|io|not_found`），`Display` 用 thiserror 中文消息。

`subtitle.rs`：
```rust
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SubtitleSegment {
    pub id: i64, pub session_id: i64, pub ts_ms: i64,
    pub original: String, pub translated: Option<String>,
    pub detected_lang: Option<String>, pub duration_ms: u32, pub latency_ms: u32,
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionSummary {
    pub id: i64, pub started_at: String, pub ended_at: Option<String>,
    pub source_lang: String, pub target_lang: String,
    pub segment_count: u32, pub preview: Option<String>,
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PipelineState {
    pub running: bool, pub session_id: Option<i64>,
    pub phase: PipelinePhase, pub error: Option<String>,
}
impl PipelineState { pub fn idle() -> Self { ... } }
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PipelinePhase { Idle, Listening, Recognizing, Translating, Error }
```

- [ ] **Step 4: 运行测试确认通过**

Run: `cargo test --lib domain` → 全部通过。

- [ ] **Step 5: Commit**

```bash
git add src-tauri/src/domain src-tauri/src/lib.rs
git commit -m "feat(domain): add settings, language and subtitle models"
```

---

### Task 3: 存储（settings 原子写 + SQLite 历史）

**Files:**
- Create: `src-tauri/src/storage/mod.rs`, `settings_store.rs`, `history_store.rs`, `src-tauri/src/paths.rs`
- Modify: `src-tauri/src/lib.rs`（`pub mod storage; pub mod paths;`）

**Interfaces:**
- Produces:
  - `paths::{data_dir, settings_path, db_path, models_dir} -> PathBuf`（`SHIO_DATA_DIR` 优先，否则 `~/.shio`）。
  - `storage::settings_store::{SettingsStore}`：`new(path: PathBuf) -> Self`、`load(&self) -> Settings`、`save(&self, &Settings) -> AppResult<()>`（先 `validate`，临时文件 + rename）。
  - `storage::history_store::{HistoryStore, SqliteHistoryStore}`：
    ```rust
    pub trait HistoryStore: Send + Sync {
        fn create_session(&self, source_lang: &str, target_lang: &str) -> AppResult<i64>;
        fn end_session(&self, session_id: i64) -> AppResult<()>;
        fn add_segment(&self, session_id: i64, ts_ms: i64, original: &str, translated: Option<&str>, detected_lang: Option<&str>, duration_ms: u32, latency_ms: u32) -> AppResult<i64>;
        fn list_sessions(&self) -> AppResult<Vec<SessionSummary>>;
        fn session_segments(&self, session_id: i64) -> AppResult<Vec<SubtitleSegment>>;
        fn delete_session(&self, session_id: i64) -> AppResult<()>;
        fn clear_all(&self) -> AppResult<()>;
        fn session_markdown(&self, session_id: i64) -> AppResult<String>;
    }
    impl SqliteHistoryStore { pub fn open(path: &std::path::Path) -> AppResult<Self>; }
    ```

- [ ] **Step 1: 写失败测试**

`settings_store.rs` tests（用 `tempfile::tempdir()`）：
```rust
#[test]
fn load_missing_returns_defaults() { /* load() == Settings::default() */ }
#[test]
fn save_then_load_roundtrips() { /* save 修改后的 settings，load 相等 */ }
#[test]
fn load_corrupt_backs_up_and_returns_defaults() {
    // 写 "not json" 到 settings.json；load() == default；同目录出现 settings.json.bak 且内容为 "not json"
}
#[test]
fn save_rejects_invalid_and_keeps_file() {
    // 先 save(default)；再 save(opacity=0.1) 返回 Err(Validation)；load() 仍为 default
}
```
`history_store.rs` tests：
```rust
#[test]
fn create_end_list_session() {
    // create_session("auto","zh-CN") -> id；end_session(id)；list_sessions() 长度 1，ended_at.is_some()，source_lang=="auto"，target_lang=="zh-CN"，segment_count==0，preview==None
}
#[test]
fn add_segment_and_fetch_preserves_fields() {
    // add_segment(id, 1700000000000, "hello", Some("你好"), Some("en"), 1200, 340) -> sid
    // add_segment(id, ..., "only original", None, None, 800, 120) -> sid2
    // session_segments(id) 长度 2，字段一致；list_sessions()[0].segment_count==2，preview==Some("hello")
}
#[test]
fn delete_session_cascades_segments() {
    // delete_session(id) 后 list_sessions 为空，session_segments(id) 为空
}
#[test]
fn clear_all_empties() { /* 两个会话后 clear_all，list_sessions 为空 */ }
#[test]
fn session_markdown_contains_header_and_lines() {
    // 含 "# 翻译记录"、原文 "hello"、译文 "你好"、仅原文行的 "only original"；无译文行不出现 "None"/"null"
}
```
`paths.rs` test：`#[test] fn data_dir_respects_env_override()`（设置 `SHIO_DATA_DIR` 为临时目录，断言 `data_dir()` 相等）。

- [ ] **Step 2: 运行测试确认失败**

Run: `cargo test --lib storage` → 编译失败。

- [ ] **Step 3: 实现**

- `paths.rs`：`data_dir()` 读 `SHIO_DATA_DIR`（非空则用），否则 `dirs::home_dir().unwrap_or_else(|| PathBuf::from(".")).join(".shio")`；其余三个函数在其上拼接。
- `settings_store.rs`：`load()`：文件不存在→默认；读取失败或 `serde_json::from_str` 失败→把原文件重命名为 `settings.json.bak`（已存在则覆盖）并返回默认。`save()`：`settings.validate()?` → `create_dir_all(parent)` → 写 `settings.json.tmp` → `fs::rename(tmp, path)`。
- `history_store.rs`：`open()` 创建父目录、`Connection::open(path)`、`PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL;`、建表（`CREATE TABLE IF NOT EXISTS sessions(...)`、`segments(...)`，`ON DELETE CASCADE`）。`Mutex<Connection>`。`list_sessions()` 用 `LEFT JOIN` 聚合 `COUNT(s.id)` 与首句 `original`（`MIN(segments.id)` 对应行）；`session_markdown` 输出：
  ```
  # 翻译记录

  - 时间：{started_at} ~ {ended_at 或 进行中}
  - 语言：{source_lang} → {target_lang}
  - 段数：{n}

  ## 字幕

  [{HH:MM:SS}] {original}
  {translated 或 "（未翻译）"}
  ```
  （`ts_ms` 转本地时间 `HH:MM:SS`，用 chrono `Local`）。

- [ ] **Step 4: 运行测试确认通过**

Run: `cargo test --lib storage` 与 `cargo test --lib paths` → 通过。

- [ ] **Step 5: Commit**

```bash
git add src-tauri/src/storage src-tauri/src/paths.rs src-tauri/src/lib.rs
git commit -m "feat(storage): add settings store and SQLite history store"
```

---

### Task 4: 翻译服务商（Google 默认 / DeepL / Microsoft / LLM / LibreTranslate）

**Files:**
- Create: `src-tauri/src/providers/mod.rs`, `translate_google.rs`, `translate_deepl.rs`, `translate_microsoft.rs`, `translate_llm.rs`, `translate_libretranslate.rs`
- Modify: `src-tauri/src/lib.rs`（`pub mod providers;`）

**Interfaces:**
- Produces（`providers/mod.rs`）：
  ```rust
  #[derive(Clone, Debug)]
  pub struct TranslateRequest { pub text: String, pub source: String, pub target: String }
  #[derive(Clone, Debug, PartialEq)]
  pub struct TranslateOutput { pub text: String, pub detected_source: Option<String> }
  #[async_trait::async_trait]
  pub trait TranslateProvider: Send + Sync {
      fn name(&self) -> &'static str;
      async fn translate(&self, req: TranslateRequest) -> AppResult<TranslateOutput>;
  }
  pub fn http_client() -> reqwest::Client; // 超时 30s
  pub fn build_translate_provider(cfg: &TranslationSettings, client: reqwest::Client) -> Arc<dyn TranslateProvider>;
  ```
  各实现：
  - `GoogleTranslator::new(client)` / `with_base_url(client, base_url)`，`name() == "google"`，默认 `https://translate.googleapis.com`。
  - `DeepLTranslator::new(client, api_key, pro)` / `with_endpoint(client, endpoint, api_key)`，`name() == "deepl"`，默认 `https://api-free.deepl.com` 或 `https://api.deepl.com`。
  - `MicrosoftTranslator::new(client, api_key, region)` / `with_endpoint(client, endpoint, api_key, region)`，`name() == "microsoft"`，默认 `https://api.cognitive.microsofttranslator.com`。
  - `LlmTranslator::new(client, base_url, api_key, model)`，`name() == "llm"`。
  - `LibreTranslateTranslator::new(client, base_url, api_key)`，`name() == "libretranslate"`。

- [ ] **Step 1: 写失败测试**（每个 provider 文件内 `#[cfg(test)]`，用 `wiremock`）

```rust
// translate_google.rs
#[tokio::test]
async fn google_parses_segments_and_detected_language() {
    let server = MockServer::start().await;
    Mock::given(method("GET")).and(path("/translate_a/single"))
        .and(query_param("client", "gtx")).and(query_param("sl", "auto"))
        .and(query_param("tl", "zh-CN")).and(query_param("q", "hello world"))
        .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!([
            [["你好", "hello", null, null, 10], ["世界", " world", null, null, 10]],
            null, "en"
        ])))
        .mount(&server).await;
    let p = GoogleTranslator::with_base_url(http_client(), server.uri());
    let out = p.translate(TranslateRequest { text: "hello world".into(), source: "auto".into(), target: "zh-CN".into() }).await.unwrap();
    assert_eq!(out.text, "你好世界");
    assert_eq!(out.detected_source.as_deref(), Some("en"));
}

#[tokio::test]
async fn google_maps_http_error_to_provider_error() {
    let server = MockServer::start().await;
    Mock::given(method("GET")).respond_with(ResponseTemplate::new(429).set_body_string("rate limited")).mount(&server).await;
    let p = GoogleTranslator::with_base_url(http_client(), server.uri());
    let err = p.translate(TranslateRequest { text: "hi".into(), source: "auto".into(), target: "zh-CN".into() }).await.unwrap_err();
    assert!(matches!(&err, AppError::Provider { provider, message } if provider == "google" && message.contains("429")));
}

// translate_deepl.rs
#[tokio::test]
async fn deepl_sends_auth_and_maps_language_codes() {
    // mock POST /v2/translate, header Authorization "DeepL-Auth-Key key:fx", body_json 含 {"text":["hello world"],"target_lang":"ZH-HANS"}
    // 返回 {"translations":[{"detected_source_language":"EN","text":"你好世界"}]}
    // assert out.text=="你好世界", out.detected_source==Some("EN")
}
#[tokio::test]
async fn deepl_maps_http_error_to_provider_error() { /* 403 → provider=="deepl" */ }

// translate_microsoft.rs
#[tokio::test]
async fn microsoft_sends_key_region_and_parses_translation() {
    // mock POST /translate, query api-version=3.0, to=zh-Hans, from=en; header Ocp-Apim-Subscription-Key "ms-key", Ocp-Apim-Subscription-Region "eastasia"
    // body_json [{"Text":"hello world"}]
    // 返回 [{"detectedLanguage":{"language":"en","score":1.0},"translations":[{"text":"你好世界","to":"zh-Hans"}]}]
    // assert out.text=="你好世界", detected_source==Some("en")
}
#[tokio::test]
async fn microsoft_omits_from_when_source_auto() { /* source "auto" → 请求 query 不含 from */ }

// translate_llm.rs
#[tokio::test]
async fn llm_posts_chat_completions_and_returns_content() {
    // mock POST /v1/chat/completions, header Authorization "Bearer llm-key"
    // body_json 断言 model=="test-model"、messages[0].role=="system" 且 content 含 "Simplified Chinese"、messages[1].content=="hello world"
    // 返回 {"choices":[{"message":{"content":" 你好世界 "}}]}
    // assert out.text=="你好世界"
}
#[tokio::test]
async fn llm_handles_empty_api_key_without_auth_header() { /* api_key "" → 无 Authorization 头（可只断言成功返回） */ }

// translate_libretranslate.rs
#[tokio::test]
async fn libretranslate_posts_json_and_parses() {
    // mock POST /translate, body_json {"q":"hello world","source":"auto","target":"zh","format":"text"}
    // 返回 {"translatedText":"你好世界","detectedLanguage":{"language":"en"}}
    // assert out.text=="你好世界", detected_source==Some("en")
}

// providers/mod.rs
#[test]
fn factory_builds_provider_by_kind() {
    let client = http_client();
    for (kind, expected) in [
        (TranslationProviderKind::Google, "google"),
        (TranslationProviderKind::DeepL, "deepl"),
        (TranslationProviderKind::Microsoft, "microsoft"),
        (TranslationProviderKind::Llm, "llm"),
        (TranslationProviderKind::LibreTranslate, "libretranslate"),
    ] {
        let mut s = TranslationSettings::default();
        s.provider = kind;
        assert_eq!(build_translate_provider(&s, client.clone()).name(), expected);
    }
}
```

- [ ] **Step 2: 运行测试确认失败**

Run: `cargo test --lib providers` → 编译失败。

- [ ] **Step 3: 实现**

- `providers/mod.rs`：定义 trait 与工厂；`http_client()` 用 `reqwest::Client::builder().timeout(Duration::from_secs(30)).build().expect("http client")`。工厂按 `cfg.provider` 用配置字段构造各 provider（DeepL `pro` 选端点；base_url 去尾部 `/`）。
- 统一错误辅助：`fn provider_error(provider: &str, status: reqwest::StatusCode, body: &str) -> AppError` → `AppError::Provider { provider: provider.into(), message: format!("HTTP {status}: {}", body.chars().take(200).collect::<String>()) }`；网络错误 → `AppError::Provider { provider, message: e.to_string() }`；JSON 解析错误同样映射为 Provider 错误（含 provider 名）。
- Google：`GET {base}/translate_a/single?client=gtx&sl={google_code(source)}&tl={google_code(target)}&dt=t&q={text}`，用 `.query(&[...])`；解析 `v[0]` 数组拼接 `item[0]`，`detected_source = v[2]`。
- DeepL：JSON `{ "text": [text], "target_lang": deepl_code(target), 可选 "source_lang": deepl_code(source) }`；`source=="auto"` 或 `deepl_code` 为 None 时省略；Header `Authorization: DeepL-Auth-Key {key}`；解析 `translations[0].text` 与 `detected_source_language`。
- Microsoft：query `api-version=3.0`, `to=microsoft_code(target)`, source!="auto" 时 `from=microsoft_code(source)`；Header `Ocp-Apim-Subscription-Key`，region 非空时加 `Ocp-Apim-Subscription-Region`；body `[{"Text": text}]`；解析 `[0].translations[0].text` 与 `[0].detectedLanguage.language`。
- LLM：`POST {base_url}/chat/completions`；system 提示：`format!("你是翻译引擎。把用户输入翻译为{}。只输出译文，不要解释、不要引号。", llm_language_name(target))`；user 为原文；解析 `choices[0].message.content` 并 `trim()`；`api_key` 非空才加 `Authorization: Bearer`。
- LibreTranslate：`POST {base_url}/translate`，body `{q, source: libretranslate_code(source), target: libretranslate_code(target), format: "text", 可选 api_key}`；解析 `translatedText` 与 `detectedLanguage.language`。

- [ ] **Step 4: 运行测试确认通过**

Run: `cargo test --lib providers` → 通过。

- [ ] **Step 5: Commit**

```bash
git add src-tauri/src/providers src-tauri/src/lib.rs
git commit -m "feat(providers): add translation providers"
```

---

### Task 5: 语音识别服务商（OpenAI 兼容云端 + 本地 whisper.cpp + 模型管理）

**Files:**
- Create: `src-tauri/src/providers/asr_openai.rs`, `asr_whisper.rs`, `whisper_models.rs`
- Modify: `src-tauri/src/providers/mod.rs`（`AsrProvider`, `AsrInput`, `AsrOutput`, `build_asr_provider`, `TEST_SPEECH_WAV`）, `src-tauri/Cargo.toml`（加 `whisper-rs = "0.16"`）

**Interfaces:**
- Produces:
  ```rust
  #[derive(Clone, Debug)]
  pub struct AsrInput { pub wav: Vec<u8>, pub language: Option<String> }
  #[derive(Clone, Debug, PartialEq)]
  pub struct AsrOutput { pub text: String, pub detected_language: Option<String> }
  #[async_trait::async_trait]
  pub trait AsrProvider: Send + Sync {
      fn name(&self) -> &'static str;
      async fn transcribe(&self, input: AsrInput) -> AppResult<AsrOutput>;
  }
  pub const TEST_SPEECH_WAV: &[u8] = include_bytes!("../../assets/test_speech.wav");
  pub fn build_asr_provider(cfg: &AsrSettings, client: reqwest::Client) -> Arc<dyn AsrProvider>;
  ```
  - `OpenAiAsr::new(client, base_url, api_key, model)`，`name() == "openai"`。
  - `WhisperLocalAsr::new(model_path: PathBuf)`，`name() == "whisper_local"`。
  - `whisper_models::{WHISPER_MODELS, WhisperModelSpec, WhisperModelStatus, find_spec, model_url, list_models, default_model_path}`。

- [ ] **Step 1: 写失败测试**

```rust
// asr_openai.rs
#[tokio::test]
async fn openai_asr_posts_multipart_and_returns_trimmed_text() {
    let server = MockServer::start().await;
    Mock::given(method("POST")).and(path("/audio/transcriptions"))
        .and(header("authorization", "Bearer sk-test"))
        .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({"text":" hello world "})))
        .mount(&server).await;
    let p = OpenAiAsr::new(http_client(), server.uri(), "sk-test".into(), "whisper-1".into());
    let out = p.transcribe(AsrInput { wav: b"RIFF....".to_vec(), language: Some("en".into()) }).await.unwrap();
    assert_eq!(out.text, "hello world");
    let reqs = server.received_requests().await.unwrap();
    let body = String::from_utf8_lossy(&reqs[0].body);
    assert!(reqs[0].headers.get("content-type").unwrap().to_str().unwrap().starts_with("multipart/form-data"));
    assert!(body.contains("name=\"model\"") && body.contains("whisper-1"));
    assert!(body.contains("name=\"file\"") && body.contains("filename=\"audio.wav\""));
    assert!(body.contains("name=\"language\"") && body.contains("en"));
}
#[tokio::test]
async fn openai_asr_omits_language_for_auto() { /* language: None → body 不含 name="language" */ }
#[tokio::test]
async fn openai_asr_maps_http_error() { /* 401 → AppError::Provider{provider=="openai"} */ }

// asr_whisper.rs
#[test]
fn missing_model_returns_clear_error() {
    let p = WhisperLocalAsr::new(std::path::PathBuf::from("Z:/definitely/missing/model.bin"));
    let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
    let err = rt.block_on(p.transcribe(AsrInput { wav: TEST_SPEECH_WAV.to_vec(), language: None })).unwrap_err();
    assert!(matches!(&err, AppError::Provider { provider, message } if provider == "whisper_local" && message.contains("模型")));
}
#[tokio::test]
#[ignore = "需要已下载模型，设置 SHIO_WHISPER_MODEL 后运行"]
async fn whisper_transcribes_builtin_sample() {
    let path = std::env::var("SHIO_WHISPER_MODEL").expect("SHIO_WHISPER_MODEL");
    let p = WhisperLocalAsr::new(path.into());
    let out = p.transcribe(AsrInput { wav: TEST_SPEECH_WAV.to_vec(), language: Some("en".into()) }).await.unwrap();
    assert!(out.text.to_lowercase().contains("speech"));
}

// whisper_models.rs
#[test]
fn lists_models_and_reports_download_state() {
    let dir = tempfile::tempdir().unwrap();
    std::fs::write(dir.path().join("ggml-tiny.bin"), b"12345").unwrap();
    let list = list_models(dir.path());
    assert_eq!(list.len(), 3);
    let tiny = list.iter().find(|m| m.id == "tiny").unwrap();
    assert!(tiny.downloaded && tiny.size_bytes == 5);
    assert!(!list.iter().find(|m| m.id == "base").unwrap().downloaded);
    assert_eq!(find_spec("base").unwrap().file, "ggml-base.bin");
    assert!(find_spec("huge").is_none());
    assert_eq!(model_url("ggml-base.bin"), "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.bin");
}

// providers/mod.rs
#[test]
fn asr_factory_builds_by_kind() { /* whisper_local → "whisper_local"；openai → "openai" */ }
```

- [ ] **Step 2: 运行测试确认失败**

Run: `cargo test --lib providers` → 编译失败。

- [ ] **Step 3: 实现**

- `Cargo.toml` 加 `whisper-rs = "0.16"`（默认 feature）。构建前确保 cmake 在 PATH。
- `asr_openai.rs`：`POST {base_url}/audio/transcriptions`，`multipart::Form`：`file`（`Part::bytes(input.wav).file_name("audio.wav").mime_str("audio/wav")`）、`model`、可选 `language`、`response_format=json`；`api_key` 非空加 Bearer；非 2xx → `provider_error("openai", ...)`；解析 `{ "text": String }`，trim；`detected_language: input.language`。
- `asr_whisper.rs`：`WhisperLocalAsr { model_path: PathBuf, context: Mutex<Option<Arc<WhisperContext>>> }`。`context()`：文件不存在 → `AppError::Provider { provider: "whisper_local", message: format!("未找到 Whisper 模型：{}，请先在设置中下载或选择模型", path.display()) }`；`WhisperContext::new_with_params(path, WhisperContextParameters::default())` 失败 → Provider 错误含原因；缓存 `Arc<WhisperContext>`。`transcribe`：`pcm::decode_wav_mono(&input.wav)` → 若采样率 != 16000 用 `pcm::resample_linear` 重采样；`spawn_blocking` 中 `ctx.create_state()` → `FullParams::new(SamplingStrategy::Greedy { best_of: 1 })`，设置 `set_n_threads(4)`、`set_language(input.language.as_deref())`、`set_translate(false)`、`set_no_context(true)`、`set_suppress_blank(true)`、`set_print_special(false)`、`set_print_progress(false)`、`set_print_realtime(false)`、`set_print_timestamps(false)`；`state.full(params, &samples)`；遍历 `0..state.full_n_segments()` 用 `state.get_segment(i)` 的 `to_str_lossy()`（若 API 为 `full_get_segment_text` 以 crate 实际为准）拼接并 trim。`detected_language`：若 `input.language` 有值回传，否则 `None`。
- `whisper_models.rs`：
  ```rust
  pub struct WhisperModelSpec { pub id: &'static str, pub label: &'static str, pub file: &'static str, pub size_mb: u32 }
  pub const WHISPER_MODELS: &[WhisperModelSpec] = &[
      WhisperModelSpec { id: "tiny", label: "Tiny · 75 MB", file: "ggml-tiny.bin", size_mb: 75 },
      WhisperModelSpec { id: "base", label: "Base · 142 MB", file: "ggml-base.bin", size_mb: 142 },
      WhisperModelSpec { id: "small", label: "Small · 466 MB", file: "ggml-small.bin", size_mb: 466 },
  ];
  #[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
  #[serde(rename_all = "camelCase")]
  pub struct WhisperModelStatus { pub id: String, pub label: String, pub path: String, pub downloaded: bool, pub size_bytes: u64 }
  ```
  `list_models(dir)` 对每个 spec 查 `dir.join(file)` 存在性与 metadata 长度；`default_model_path(models_dir)` 返回 `models_dir.join("ggml-base.bin")`。
- `providers/mod.rs` 加 `build_asr_provider`：`WhisperLocalAsr::new(PathBuf::from(&cfg.local.model_path))`（`~` 展开为 home：`expand_tilde` 辅助函数，`~/.shio/models/ggml-base.bin` 默认值）；`OpenAiAsr::new(client, cfg.openai.base_url, cfg.openai.api_key, cfg.openai.model)`。

- [ ] **Step 4: 运行测试确认通过**

Run: `cargo test --lib providers` → 通过（`whisper-rs` 首次编译较慢）。

- [ ] **Step 5: Commit**

```bash
git add src-tauri/src/providers src-tauri/Cargo.toml src-tauri/Cargo.lock
git commit -m "feat(providers): add OpenAI-compatible and local whisper.cpp ASR"
```

---

### Task 6: 音频纯逻辑（PCM 转换 + VAD 分段器）

**Files:**
- Create: `src-tauri/src/audio/mod.rs`, `pcm.rs`, `segmenter.rs`
- Modify: `src-tauri/src/lib.rs`（`pub mod audio;`）

**Interfaces:**
- Produces:
  - `audio::pcm::{TARGET_SAMPLE_RATE, mix_to_mono, resample_linear, rms, encode_wav_16k_mono, decode_wav_mono, bytes_to_mono_f32}`。
    ```rust
    pub const TARGET_SAMPLE_RATE: u32 = 16_000;
    pub fn mix_to_mono(interleaved: &[f32], channels: u16) -> Vec<f32>;
    pub fn resample_linear(input: &[f32], from_rate: u32, to_rate: u32) -> Vec<f32>;
    pub fn rms(samples: &[f32]) -> f32;
    pub fn encode_wav_16k_mono(samples: &[f32]) -> Vec<u8>;
    pub fn decode_wav_mono(wav: &[u8]) -> AppResult<(Vec<f32>, u32)>; // 任意声道混合为单声道 f32，返回 (samples, sample_rate)
    pub fn bytes_to_mono_f32(bytes: &[u8], sample_rate: u32, channels: u16, bits_per_sample: u16, is_float: bool) -> AppResult<Vec<f32>>; // 支持 f32 32bit 与 i16 16bit
    ```
  - `audio::segmenter::{SegmenterConfig, Segmenter}`：
    ```rust
    #[derive(Clone, Debug)]
    pub struct SegmenterConfig { pub sample_rate: u32, pub silence_ms: u32, pub min_speech_ms: u32, pub max_segment_ms: u32, pub threshold: f32 }
    pub struct Segmenter { /* ... */ }
    impl Segmenter {
        pub fn new(config: SegmenterConfig) -> Self;
        pub fn push(&mut self, samples: &[f32]) -> Vec<Vec<f32>>;
        pub fn flush(&mut self) -> Option<Vec<f32>>;
        pub fn last_rms(&self) -> f32;
    }
    ```

- [ ] **Step 1: 写失败测试**

`pcm.rs` tests：
```rust
#[test]
fn mix_to_mono_averages_channels() {
    assert_eq!(mix_to_mono(&[1.0, 0.0, 0.5, 0.5], 2), vec![0.5, 0.5]);
}
#[test]
fn resample_preserves_duration() {
    let input = vec![0.5f32; 48_000];
    let out = resample_linear(&input, 48_000, 16_000);
    assert_eq!(out.len(), 16_000);
    assert!(out.iter().all(|v| (*v - 0.5).abs() < 1e-6));
}
#[test]
fn rms_of_silence_is_zero_and_tone_positive() {
    assert_eq!(rms(&vec![0.0; 320]), 0.0);
    let tone: Vec<f32> = (0..320).map(|i| (i as f32 * 0.1).sin() * 0.3).collect();
    assert!(rms(&tone) > 0.1);
}
#[test]
fn encode_wav_has_16k_mono_pcm_header() {
    let wav = encode_wav_16k_mono(&vec![0.25f32; 1600]);
    assert_eq!(&wav[0..4], b"RIFF");
    assert_eq!(&wav[8..12], b"WAVE");
    assert_eq!(u16::from_le_bytes([wav[22], wav[23]]), 1);      // channels
    assert_eq!(u32::from_le_bytes([wav[24], wav[25], wav[26], wav[27]]), 16_000);
    assert_eq!(u16::from_le_bytes([wav[34], wav[35]]), 16);     // bits
}
#[test]
fn decode_wav_roundtrip() {
    let input: Vec<f32> = (0..1600).map(|i| ((i as f32) * 0.05).sin() * 0.5).collect();
    let (out, rate) = decode_wav_mono(&encode_wav_16k_mono(&input)).unwrap();
    assert_eq!(rate, 16_000);
    assert_eq!(out.len(), input.len());
    for (a, b) in input.iter().zip(out.iter()) { assert!((a - b).abs() < 1e-3); }
}
#[test]
fn bytes_to_mono_f32_handles_f32_and_i16() {
    let f: Vec<f32> = vec![0.5, -0.5, 0.25, 0.75];
    let bytes: Vec<u8> = f.iter().flat_map(|v| v.to_le_bytes()).collect();
    assert_eq!(bytes_to_mono_f32(&bytes, 48_000, 2, 32, true).unwrap(), vec![0.0, 0.5]);
    let i: Vec<u8> = [16384i16, -16384i16].iter().flat_map(|v| v.to_le_bytes()).collect();
    let out = bytes_to_mono_f32(&i, 44_100, 1, 16, false).unwrap();
    assert!((out[0] - 0.5).abs() < 1e-3 && (out[1] + 0.5).abs() < 1e-3);
}
```
`segmenter.rs` tests：
```rust
fn cfg() -> SegmenterConfig { SegmenterConfig { sample_rate: 16_000, silence_ms: 100, min_speech_ms: 200, max_segment_ms: 600, threshold: 0.012 } }
fn tone(ms: u32) -> Vec<f32> { (0..(16 * ms)).map(|i| ((i as f32) * 0.17).sin() * 0.3).collect() }
fn silence(ms: u32) -> Vec<f32> { vec![0.0; (16 * ms) as usize] }
#[test]
fn silence_only_emits_nothing() {
    let mut s = Segmenter::new(cfg());
    assert!(s.push(&silence(1000)).is_empty());
    assert!(s.flush().is_none());
}
#[test]
fn single_utterance_emits_one_segment() {
    let mut s = Segmenter::new(cfg());
    let mut out = s.push(&tone(500));
    out.extend(s.push(&silence(400)));
    assert_eq!(out.len(), 1);
    assert!(out[0].len() >= 16 * 500 && out[0].len() <= 16 * 650, "len={}", out[0].len());
    assert!(rms(&out[0]) > 0.05);
}
#[test]
fn two_utterances_separated_by_long_silence_emit_two_segments() {
    let mut s = Segmenter::new(cfg());
    let mut out = s.push(&tone(400));
    out.extend(s.push(&silence(300)));
    out.extend(s.push(&tone(400)));
    out.extend(s.push(&silence(300)));
    assert_eq!(out.len(), 2);
}
#[test]
fn long_speech_is_forced_split_at_max_duration() {
    let mut s = Segmenter::new(cfg());
    let mut out = s.push(&tone(1500));
    out.extend(s.push(&silence(300)));
    assert!(out.len() >= 2);
    assert!(out.iter().all(|seg| seg.len() <= 16 * 600));
}
#[test]
fn short_noise_burst_is_dropped() {
    let mut s = Segmenter::new(cfg());
    let mut out = s.push(&tone(60));
    out.extend(s.push(&silence(300)));
    assert!(out.is_empty());
}
#[test]
fn flush_emits_pending_speech() {
    let mut s = Segmenter::new(cfg());
    assert!(s.push(&tone(300)).is_empty());
    let tail = s.flush().expect("pending speech");
    assert!(tail.len() >= 16 * 300);
    assert!(s.flush().is_none());
}
```

- [ ] **Step 2: 运行测试确认失败**

Run: `cargo test --lib audio` → 编译失败。

- [ ] **Step 3: 实现**

- `pcm.rs`：`mix_to_mono` 按帧平均；`resample_linear` 按比例线性插值（`to_rate==from_rate` 直接返回 clone；输出长度 `input.len() * to_rate / from_rate`，按 `pos = i * from_rate / to_rate` 插值）；`rms` 平方均值开方；`encode_wav_16k_mono` 用 `hound::WavSpec { channels: 1, sample_rate: 16000, bits_per_sample: 16, sample_format: Int }` 写入 `Cursor<Vec<u8>>`，样本 clamp 到 [-1,1] 乘 32767 转 i16；`decode_wav_mono` 用 `hound::WavReader` 读取（按 `sample_format` 读 i16/f32），混单声道返回；`bytes_to_mono_f32` 按 `bits_per_sample`+`is_float` 解析为 f32 再 `mix_to_mono`。
- `segmenter.rs`：20ms 帧（`frame_len = sample_rate/50`）。内部保留不完整帧缓冲。每完整帧算 rms 更新 `last_rms`；状态：`idle` / `speech { buf, speech_ms, silence_run_ms }`。语音帧（rms >= threshold）：idle→进入 speech 并入缓冲；speech→入缓冲、`silence_run_ms=0`、`speech_ms+=20`。静音帧：speech→入缓冲、`silence_run_ms+=20`；若 `silence_run_ms >= silence_ms` 则若 `speech_ms >= min_speech_ms` 输出缓冲并清空状态，否则丢弃。任何时刻 `buf.len() >= max_segment_ms * sample_rate / 1000` → 输出缓冲并重置状态（若本帧是语音，下一帧重新开始）。`flush()`：speech 且 `speech_ms >= min_speech_ms` 时输出缓冲并重置，否则重置返回 None。

- [ ] **Step 4: 运行测试确认通过**

Run: `cargo test --lib audio` → 通过。

- [ ] **Step 5: Commit**

```bash
git add src-tauri/src/audio src-tauri/src/lib.rs
git commit -m "feat(audio): add PCM conversion and VAD segmenter"
```

---

### Task 7: WASAPI 采集（回环 + 麦克风）与设备枚举

**Files:**
- Create: `src-tauri/src/audio/wasapi_capture.rs`
- Modify: `src-tauri/src/audio/mod.rs`（`AudioDeviceInfo`, `AudioSource` trait, `list_devices`, `open_source`）

**Interfaces:**
- Produces：
  ```rust
  #[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
  #[serde(rename_all = "camelCase")]
  pub struct AudioDeviceInfo { pub id: String, pub name: String, pub is_default: bool }
  pub trait AudioSource: Send {
      fn next_chunk(&mut self) -> AppResult<Option<Vec<f32>>>; // 16k mono f32；None = 已停止/结束
      fn stop(&mut self);
  }
  pub fn list_devices(kind: AudioSourceKind) -> AppResult<Vec<AudioDeviceInfo>>;
  pub fn open_source(kind: AudioSourceKind, device_id: Option<&str>) -> AppResult<Box<dyn AudioSource + Send>>;
  ```

- [ ] **Step 1: 写失败测试**

`audio/mod.rs` tests：
```rust
#[test]
fn open_source_with_unknown_device_errors() {
    let err = open_source(AudioSourceKind::Loopback, Some("definitely-not-a-device")).err().expect("should fail");
    assert!(matches!(err, AppError::Audio(_)));
}
#[cfg(windows)]
#[test]
fn list_devices_returns_default_entries() {
    let loopback = list_devices(AudioSourceKind::Loopback).unwrap();
    let mic = list_devices(AudioSourceKind::Microphone).unwrap();
    // 至少包含默认设备（无声卡机器跳过）
    if !loopback.is_empty() { assert!(loopback.iter().any(|d| d.is_default)); assert!(loopback.iter().all(|d| !d.name.is_empty() && !d.id.is_empty())); }
    if !mic.is_empty() { assert!(mic.iter().any(|d| d.is_default)); }
}
#[cfg(windows)]
#[test]
#[ignore = "需要真实声卡与正在播放的声音；手动烟测"]
fn captures_loopback_chunks() {
    let mut src = open_source(AudioSourceKind::Loopback, None).unwrap();
    let mut got = 0usize;
    for _ in 0..5 { if let Some(chunk) = src.next_chunk().unwrap() { got += chunk.len(); } }
    src.stop();
    assert!(got > 0);
}
```

- [ ] **Step 2: 运行测试确认失败**

Run: `cargo test --lib audio` → 编译失败。

- [ ] **Step 3: 实现**

`audio/mod.rs`：`#[cfg(windows)] mod wasapi_capture;`；`list_devices` / `open_source` 在 windows 调用 `wasapi_capture`，非 windows：`list_devices` 返回 `Ok(vec![])`，`open_source` 返回 `Err(AppError::Audio("当前平台不支持音频采集".into()))`。

`wasapi_capture.rs`（`#[cfg(windows)]`）：
- 设备枚举：`wasapi::initialize_mta().ok()`；`DeviceEnumerator::new()`；`get_device_collection(dir)`（Loopback 用 `Direction::Render`，Microphone 用 `Direction::Capture`）；`get_default_device(dir)` 取默认 id；遍历 `get_nbr_devices` + `get_device_at_index`，取 `get_id()` 与 `get_friendlyname()`，`is_default = id == default_id`。注意 COM 初始化每线程一次（`initialize_mta()` 幂等，忽略错误）。
- `open_wasapi_source`：`DeviceEnumerator::new()` → 按 `device_id`（Some 用 `get_device(id)`，None 用 `get_default_device(dir)`）→ `device.get_iaudioclient()` → `get_mixformat()` 取采样率/声道/位深/子格式（`WaveFormat::get_samplespersec/get_nchannels/get_bitspersample`；是否浮点看 `get_subformat() == KSDATAFORMAT_SUBTYPE_IEEE_FLOAT` 或 crate 提供的方法）→ `get_device_period()` 得 `default_period` → `StreamMode::EventsShared { autoconvert: false, buffer_duration_hns: default_period }` → `initialize_client(&mixfmt, Direction::Capture, mode, None)`（渲染设备 + Capture 即回环）→ `set_get_eventhandle()` → `get_audiocaptureclient()` → `start_stream()`。
- `WasapiSource::next_chunk`：检查 `stop` 标志 → `stop_stream` 返回 `Ok(None)`；`h_event.wait_for_event(200)`；超时返回 `Ok(Some(vec![]))`（管线忽略空块）；读到数据（`read_from_device` 循环直至 `flags` 无 `DATA_DISCONTINUITY`/silent 判断：silent 包丢弃）→ `bytes_to_mono_f32` → `resample_linear(..., rate, 16_000)` → `Ok(Some(chunk))`。任何 wasapi 错误转 `AppError::Audio(e.to_string())`。
- `stop(&mut self)` 置 `AtomicBool`。

- [ ] **Step 4: 运行测试确认通过**

Run: `cargo test --lib audio` → 通过；`cargo check` 通过。

- [ ] **Step 5: Commit**

```bash
git add src-tauri/src/audio src-tauri/src/lib.rs
git commit -m "feat(audio): add WASAPI loopback and microphone capture"
```

---

### Task 8: 管线（Pipeline + PipelineService）

**Files:**
- Create: `src-tauri/src/pipeline/mod.rs`, `src-tauri/src/pipeline/worker.rs`
- Modify: `src-tauri/src/lib.rs`（`pub mod pipeline;`）

**Interfaces:**
- Produces（`pipeline/mod.rs`）：
  ```rust
  #[derive(Clone, Debug, PartialEq)]
  pub enum PipelineEvent {
      Subtitle(SubtitleSegment),
      State(PipelineState),
      Level(f32),
      Error { phase: String, message: String },
  }
  pub type EventSink = Arc<dyn Fn(PipelineEvent) + Send + Sync>;

  pub struct Pipeline { /* ... */ }
  impl Pipeline {
      pub fn new(asr: Arc<dyn AsrProvider>, translator: Arc<dyn TranslateProvider>, history: Arc<dyn HistoryStore>, sink: EventSink, segmenter_config: SegmenterConfig, source_lang: String, target_lang: String) -> Self;
      pub fn start(&self, session_id: i64, source: Box<dyn AudioSource + Send>) -> AppResult<()>;
      pub async fn stop(&self) -> AppResult<PipelineState>;
      pub fn state(&self) -> PipelineState;
  }

  pub struct ProviderFactory { pub asr: Arc<dyn Fn(&AsrSettings) -> Arc<dyn AsrProvider> + Send + Sync>, pub translate: Arc<dyn Fn(&TranslationSettings) -> Arc<dyn TranslateProvider> + Send + Sync> }
  impl ProviderFactory { pub fn production() -> Self; }
  pub type SourceFactory = Arc<dyn Fn(AudioSourceKind, Option<&str>) -> AppResult<Box<dyn AudioSource + Send>> + Send + Sync>;

  pub struct PipelineService { /* ... */ }
  impl PipelineService {
      pub fn new(history: Arc<dyn HistoryStore>, sink: EventSink, providers: ProviderFactory, sources: SourceFactory) -> Self;
      pub fn state(&self) -> PipelineState;
      pub async fn start(&self, settings: &Settings) -> AppResult<PipelineState>;
      pub async fn stop(&self) -> AppResult<PipelineState>;
      pub async fn test_asr(&self, settings: &Settings) -> AppResult<AsrOutput>;
      pub async fn test_translation(&self, settings: &Settings, text: &str) -> AppResult<TranslateOutput>;
  }
  ```
- 语义（来自 spec 裁定）：串行消费；段队列容量 4，满则丢最旧；ASR 失败发 `Error{phase:"识别"}` 不落库；翻译失败发 `Error{phase:"翻译"}` 且以 `translated=None` 落库并发 `Subtitle`；`stop()` 置停止、停采集、清空待处理队列、给在途分段最多 2 秒宽限，然后结束会话（`end_session` 一次）并发 `State(Idle)`；采集自然结束（EOF）走同一收尾路径。

- [ ] **Step 1: 写失败测试**（`pipeline/mod.rs` 内 `#[cfg(test)]`）

```rust
struct FakeSource { chunks: VecDeque<Vec<f32>> }
impl AudioSource for FakeSource {
    fn next_chunk(&mut self) -> AppResult<Option<Vec<f32>>> { Ok(self.chunks.pop_front()) }
    fn stop(&mut self) {}
}
struct FakeAsr { fail: bool }
#[async_trait::async_trait]
impl AsrProvider for FakeAsr {
    fn name(&self) -> &'static str { "fake_asr" }
    async fn transcribe(&self, _input: AsrInput) -> AppResult<AsrOutput> {
        if self.fail { return Err(AppError::Provider { provider: "fake_asr".into(), message: "boom".into() }); }
        Ok(AsrOutput { text: " hello world ".into(), detected_language: Some("en".into()) })
    }
}
struct FakeTranslator { fail: bool }
#[async_trait::async_trait]
impl TranslateProvider for FakeTranslator {
    fn name(&self) -> &'static str { "fake_translate" }
    async fn translate(&self, req: TranslateRequest) -> AppResult<TranslateOutput> {
        if self.fail { return Err(AppError::Provider { provider: "fake_translate".into(), message: "nope".into() }); }
        Ok(TranslateOutput { text: format!("译:{}", req.text), detected_source: Some("en".into()) })
    }
}
#[derive(Default)]
struct MemoryHistory { inner: Mutex<Mem> }
struct Mem { sessions: Vec<(i64, bool)>, segments: Vec<SubtitleSegment>, next_id: i64 }
// impl HistoryStore：create_session 记 (id, ended=false)；end_session 置 true；add_segment 推入并返回 id；其余 unimplemented!() 或空实现

fn speech_then_silence() -> VecDeque<Vec<f32>> {
    // 1 个 600ms 语音块 + 600ms 静音块（16k），使 segmenter 产出一段
}
async fn wait_idle(state: &Arc<Mutex<PipelineState>>) { /* 最多 2s 轮询 running==false */ }

#[tokio::test]
async fn pipeline_transcribes_translates_persists_and_emits_subtitle() {
    // sink 收集事件；history 记 session 1；start(1, FakeSource)；wait_idle
    // 断言：存在 Subtitle{ original=="hello world", translated==Some("译:hello world"), detected_lang==Some("en") }
    // history.segments.len()==1；sessions[0].ended==true；最终 state.running==false && phase==Idle
}
#[tokio::test]
async fn translation_failure_keeps_original_and_continues_listening() {
    // translator fail=true；断言 Subtitle{ translated==None, original=="hello world" }；存在 Error{phase:"翻译"}；history.segments.len()==1；最终 Idle
}
#[tokio::test]
async fn asr_failure_emits_error_and_persists_nothing() {
    // asr fail=true；断言无 Subtitle；存在 Error{phase:"识别"}；history.segments 为空；最终 Idle
}
#[tokio::test]
async fn stop_ends_session_once_and_returns_idle() {
    // source 永不结束（自定义 source 返回空块直到 stop）；start；sleep 50ms；stop().await；断言 state.phase==Idle && running==false；history end_session 调用次数==1
}
#[test]
fn queue_drops_oldest_when_full() {
    // SegmentQueue::new(4)；push 0..=4；len()==4；pop 顺序为 1,2,3,4
}
#[tokio::test]
async fn service_start_creates_session_and_stop_ends_it() {
    // PipelineService::new(MemoryHistory, sink, fake ProviderFactory, fake SourceFactory 返回 speech_then_silence)
    // start(&Settings::default()).await → state.running；wait idle；stop().await → Idle；history 有 1 个会话且已结束
}
#[tokio::test]
async fn service_start_twice_errors() {
    // 用永不结束的 FakeSource；start 两次 → 第二次 Err(Validation)；最后 stop
}
#[tokio::test]
async fn service_test_translation_uses_configured_provider() {
    // test_translation(&Settings::default(), "hi").await → "译:hi"
}
```
（`PipelineService` 的 fake ProviderFactory：`asr` 返回 `Arc::new(FakeAsr{fail:false})`，`translate` 返回 `Arc::new(FakeTranslator{fail:false})`；`SourceFactory` 每次返回新的 `FakeSource`。）

- [ ] **Step 2: 运行测试确认失败**

Run: `cargo test --lib pipeline` → 编译失败。

- [ ] **Step 3: 实现**

`pipeline/mod.rs`：
- `SegmentQueue`（`Mutex<VecDeque<Vec<f32>>>`，容量 4，`push` 满时 `pop_front`，`pop`、`clear`、`len`）。
- `Pipeline`：字段按 Interfaces；`state: Arc<Mutex<PipelineState>>` 与 sink 包装（每次 State 事件更新 state 并转发）。`start`：检查 `state.running`（true → `Err(AppError::Validation("已有翻译会话正在运行"))`）；设状态 `{ running:true, session_id:Some(id), phase:Listening, error:None }` 并发 `State`；创建 `stop_flag: Arc<AtomicBool>`、`queue`、`notify: Arc<Notify>`、`closed: Arc<AtomicBool>`；`std::thread::Builder::new().name("shio-capture".into()).spawn(...)` 捕获线程：持 `Segmenter::new(cfg)`，循环 `if stop_flag.load() { source.stop(); break }` → `source.next_chunk()`：`Ok(Some(chunk))` 非空则 `segmenter.push(&chunk)` 逐个段 `queue.push(seg); notify.notify_one()`，电平事件节流（距上次 ≥100ms 时 `sink(Level(segmenter.last_rms()))`）；`Ok(None)` 或 `Err(e)`（发 `Error{phase:"音频"}`）→ break；退出时 `closed.store(true); notify.notify_one()`。`tokio::spawn(consumer_loop(...))`。保存 `RunningHandle` 到 `self.running`。`stop`：取 RunningHandle（无则返回当前 state）；`stop_flag.store(true)`；`spawn_blocking` join 捕获线程（等待 ≤ 若干 200ms 周期）；`queue.clear(); closed.store(true); notify.notify_one();`；`tokio::time::timeout(Duration::from_secs(2), consumer).await` 忽略超时；返回 `self.state()`。consumer 收尾时把 state 置 Idle（`running:false, session_id:None, phase:Idle, error:None`）并发 `State(Idle)`，并 `history.end_session(session_id)`。
- `pipeline/worker.rs`：`async fn process_segment(samples, ctx)`：`duration_ms = samples.len() * 1000 / 16000`；`ts_ms = Utc::now().timestamp_millis()`；`started = Instant::now()`；发 `State(Recognizing)`；`wav = encode_wav_16k_mono(&samples)`；`asr.transcribe(AsrInput{ wav, language: source_lang!="auto" then iso639_1(source_lang) })`：Err → `sink(Error{phase:"识别", message})`，发 `State(Listening)`，返回；`text = out.text.trim()`，空则发 `State(Listening)` 返回；发 `State(Translating)`；`translator.translate(TranslateRequest{ text, source: source_lang, target: target_lang })`：Err → `sink(Error{phase:"翻译", message})`，`translated=None`；Ok → `Some(out.text)`；`latency_ms = started.elapsed().as_millis() as u32`；`history.add_segment(session_id, ts_ms, text, translated.as_deref(), detected_lang, duration_ms, latency_ms)`：Ok(id) → 发 `Subtitle(SubtitleSegment{ id, session_id, ts_ms, original: text.into(), translated, detected_lang, duration_ms, latency_ms })`；Err(e) → `sink(Error{phase:"存储", message})`；最后发 `State(Listening)`。
- `PipelineService`：`state: Arc<Mutex<PipelineState>>`；`sink` 包装在 `new` 中；`start` 按 Interfaces 实现：运行中检查 → 建 source（失败直接返回错误，不建会话）→ `history.create_session` → 构建 providers → 构建 Pipeline（传入包装后的 sink）→ `pipeline.start(session_id, source)?` → 存 `Mutex<Option<Arc<Pipeline>>>` → 返回 `pipeline.state()`。`stop` 取 pipeline 并 `stop().await`。`test_asr`：`TEST_SPEECH_WAV` → `decode_wav_mono` → 若 rate != 16000 重采样 → `encode_wav_16k_mono` → `asr.transcribe(AsrInput{ wav, language: iso639_1(source) })`。`test_translation`：`translator.translate(TranslateRequest{ text: text.into(), source: settings.translation.source_language.clone(), target: settings.translation.target_language.clone() })`。

- [ ] **Step 4: 运行测试确认通过**

Run: `cargo test --lib pipeline` → 通过。

- [ ] **Step 5: Commit**

```bash
git add src-tauri/src/pipeline src-tauri/src/lib.rs
git commit -m "feat(pipeline): add capture-to-subtitle pipeline and service"
```

---

### Task 9: Tauri 集成（state / commands / events / tray / overlay 窗口）

**Files:**
- Create: `src-tauri/src/state.rs`, `src-tauri/src/frontend_events.rs`, `src-tauri/src/tray.rs`, `src-tauri/src/commands/{mod.rs,settings.rs,audio.rs,session.rs,history.rs,overlay.rs,providers.rs}`
- Modify: `src-tauri/src/lib.rs`

**Interfaces:**
- Produces：
  - `state::AppState { settings: RwLock<Settings>, settings_store: SettingsStore, history: Arc<SqliteHistoryStore>, pipeline: Arc<PipelineService>, quitting: AtomicBool }`；`AppState::initialize(data_dir: PathBuf, sink: EventSink) -> AppResult<AppState>`。
  - `frontend_events`：事件名常量 `EVENT_SUBTITLE="subtitle"`, `EVENT_PIPELINE_STATE="pipeline-state"`, `EVENT_PIPELINE_ERROR="pipeline-error"`, `EVENT_AUDIO_LEVEL="audio-level"`, `EVENT_SETTINGS_CHANGED="settings-changed"`, `EVENT_MODEL_DOWNLOAD="model-download"`；payload 结构 `PipelineErrorPayload{phase,message}`、`AudioLevelPayload{rms}`、`ModelDownloadPayload{name,downloaded,total,done}`。
  - Tauri 命令（`commands` 模块，全部 `#[tauri::command]`，`Result<T, AppError>`）：`get_settings`、`save_settings`、`reset_settings`、`list_audio_devices`、`start_session`、`stop_session`、`pipeline_state`、`list_sessions`、`session_segments`、`delete_session`、`clear_history`、`session_markdown`、`export_session_markdown`、`show_overlay`、`hide_overlay`、`toggle_overlay`、`show_main_window`、`set_overlay_click_through`、`test_asr`、`test_translation`、`list_whisper_models`、`download_whisper_model`、`app_info`。

- [ ] **Step 1: 写失败测试**

`frontend_events.rs` tests：
```rust
#[test]
fn payloads_serialize_camel_case() {
    let p = PipelineErrorPayload { phase: "翻译".into(), message: "x".into() };
    assert_eq!(serde_json::to_string(&p).unwrap(), r#"{"phase":"翻译","message":"x"}"#);
    let m = ModelDownloadPayload { name: "tiny".into(), downloaded: 10, total: 100, done: false };
    let v: serde_json::Value = serde_json::to_value(&m).unwrap();
    assert_eq!(v["downloaded"], 10); assert_eq!(v["done"], false);
}
```
`state.rs` tests：
```rust
#[test]
fn initialize_creates_data_files_and_default_settings() {
    let dir = tempfile::tempdir().unwrap();
    let sink: EventSink = Arc::new(|_| {});
    let state = AppState::initialize(dir.path().to_path_buf(), sink).unwrap();
    assert!(dir.path().join("shio.db").exists());
    assert_eq!(state.settings.read().unwrap().translation.provider, TranslationProviderKind::Google);
}
```
`paths.rs` 已有测试。

- [ ] **Step 2: 运行测试确认失败**

Run: `cargo test --lib frontend_events state` → 编译失败。

- [ ] **Step 3: 实现**

- `state.rs`：`initialize`：`SettingsStore::new(data_dir.join("settings.json"))` → `load()`；`SqliteHistoryStore::open(&data_dir.join("shio.db"))?`；`PipelineService::new(history.clone(), sink, ProviderFactory::production(), Arc::new(|kind, id| audio::open_source(kind, id)))`。
- `commands/settings.rs`：`get_settings` 返回 clone；`save_settings(app, state, settings)`：`state.settings_store.save(&settings)?`；更新内存；`app.emit(EVENT_SETTINGS_CHANGED, &settings)`；应用悬浮窗外观：`if let Some(win) = app.get_webview_window("overlay") { let _ = win.set_size(LogicalSize::new(settings.overlay.width as f64, settings.overlay.height as f64)); let _ = win.set_position(LogicalPosition::new(settings.overlay.x as f64, settings.overlay.y as f64)); let _ = win.set_ignore_cursor_events(settings.overlay.click_through); }`；返回 settings。`reset_settings`：`Settings::default()` 走同样保存流程。
- `commands/audio.rs`：`list_audio_devices(kind)` → `audio::list_devices(kind)`。
- `commands/session.rs`：`start_session(app, state)`：读 settings 快照 → `state.pipeline.start(&settings).await?` → 自动显示悬浮窗（`if let Some(win) = app.get_webview_window("overlay") { let _ = win.show(); }`）→ 返回 state；`stop_session` → `state.pipeline.stop().await`；`pipeline_state` → `state.pipeline.state()`；`test_asr` → `state.pipeline.test_asr(&snapshot).await`；`test_translation(text)` → `state.pipeline.test_translation(&snapshot, &text).await`；`app_info` → `AppInfo { version: env!("CARGO_PKG_VERSION"), data_dir: paths::data_dir().display().to_string() }`（结构在 `commands/session.rs` 定义并 `Serialize` camelCase）。
- `commands/history.rs`：转发到 `state.history`；`export_session_markdown(app, state, session_id)`：`md = state.history.session_markdown(session_id)?`；`let path = app.dialog().file().add_filter("Markdown", &["md"]).set_file_name(format!("shio-session-{session_id}.md")).blocking_save_file()`；`None` → `Ok(None)`；`Some(p)` → `std::fs::write(p.as_path(), md)` 失败 → `AppError::Io`；返回 `Some(p.to_string())`。
- `commands/overlay.rs`：`show_overlay` → `win.show()`；`hide_overlay` → `win.hide()`；`toggle_overlay` → 依 `win.is_visible()` show/hide；`show_main_window` → main `show()` + `set_focus()`；`set_overlay_click_through(enabled)` → `win.set_ignore_cursor_events(enabled)`（并保存 `settings.overlay.click_through` 到内存+磁盘，发 `settings-changed`）。
- `commands/providers.rs`：`list_whisper_models()` → `whisper_models::list_models(&paths::models_dir())`；`download_whisper_model(app, name)`：`find_spec(&name)` 不存在 → `AppError::Validation`；`create_dir_all(models_dir)`；`reqwest::get(model_url)` 检查状态；流式写 `{file}.part`（`bytes_stream` + `tokio::fs::File::write_all`），每块累计并 `app.emit(EVENT_MODEL_DOWNLOAD, ModelDownloadPayload{ name, downloaded, total, done: false })`；完成后 rename 为 `{file}`，发 `done:true`；返回最终路径字符串。下载失败删除 `.part` 并返回 Provider 错误。
- `tray.rs`：`setup_tray(app: &AppHandle) -> tauri::Result<()>`：`Menu::with_items` 含 `toggle_overlay`("显示/隐藏悬浮窗")、`toggle_session`("开始/停止翻译")、`show_main`("打开主窗口")、`quit`("退出")；`TrayIconBuilder::with_id("shio-tray").icon(app.default_window_icon().unwrap().clone()).menu(&menu).show_menu_on_left_click(false).on_menu_event(...)`：`toggle_overlay` → 调 toggle；`toggle_session` → `spawn` 读状态决定 start/stop（start 用当前 settings，并显示 overlay）；`show_main` → show + focus；`quit` → `quitting.store(true); spawn { state.pipeline.stop().await; app.exit(0) }`；`on_tray_icon_event`：左键 `TrayIconEvent::Click { button: Left, button_state: Up, .. }` → show main + focus。
- `lib.rs`：`tauri::Builder::default().plugin(single_instance).plugin(dialog).setup(|app| { let handle = app.handle().clone(); let sink: EventSink = Arc::new(move |ev| match ev { Subtitle(s) => emit(EVENT_SUBTITLE,&s), State(s) => emit(EVENT_PIPELINE_STATE,&s), Level(rms) => emit(EVENT_AUDIO_LEVEL, AudioLevelPayload{rms}), Error{phase,message} => emit(EVENT_PIPELINE_ERROR, PipelineErrorPayload{phase,message}) }); let state = AppState::initialize(paths::data_dir(), sink)?; app.manage(state); tray::setup_tray(&handle)?; // overlay 初始位置/大小/点击穿透 from settings; Ok(()) }).on_window_event(|window, event| { if let WindowEvent::CloseRequested { api, .. } = event { let state = window.state::<AppState>(); if !state.quitting.load(Ordering::SeqCst) { api.prevent_close(); let _ = window.hide(); } } }).invoke_handler(tauri::generate_handler![ ...all commands... ]).run(...)`。单实例插件回调：已有实例时显示主窗口。`AppState` 需要实现 `Send + Sync`（`SqliteHistoryStore`、`PipelineService` 均为 Send+Sync）。

- [ ] **Step 4: 验证**

Run: `cargo test --lib` → 通过；`cargo clippy --all-targets -- -D warnings` → 通过；`cargo build` → 生成 `target/debug/shio.exe`；启动 exe 等 4 秒确认进程存活后结束（PowerShell `Start-Process` + `HasExited` 检查）。

- [ ] **Step 5: Commit**

```bash
git add src-tauri/src/state.rs src-tauri/src/frontend_events.rs src-tauri/src/tray.rs src-tauri/src/commands src-tauri/src/lib.rs
git commit -m "feat(app): wire Tauri commands, events, tray and overlay window"
```

---

### Task 10: 前端基础（设计令牌 / 液态玻璃与 3D 组件 / 主题 / API / 壳）

**Files:**
- Create: `src/index.css`, `src/lib/utils.ts`, `src/lib/theme.ts`, `src/lib/api/{errors.ts,settings.ts,audio.ts,session.ts,history.ts,overlay.ts,events.ts}`, `src/types/index.ts`, `src/lib/devMock.ts`
- Create: `src/components/ui/{button.tsx,card.tsx,input.tsx,label.tsx,textarea.tsx,switch.tsx,select.tsx,slider.tsx,tabs.tsx,badge.tsx,separator.tsx,scroll-area.tsx,tooltip.tsx,dialog.tsx,progress.tsx}`
- Create: `src/components/glass/TiltCard.tsx`, `src/components/layout/{Sidebar.tsx,PageHeader.tsx}`
- Create: `src/App.tsx`, `src/main.tsx`（替换占位）
- Tests: `src/lib/utils.test.ts`, `src/lib/theme.test.ts`, `src/lib/api/errors.test.ts`, `src/lib/api/api.test.ts`, `src/components/ui/button.test.tsx`

**Interfaces:**
- Produces:
  - `types/index.ts`：`Settings` 及其子类型、`SubtitleSegment`、`SessionSummary`、`PipelineState`、`PipelinePhase`、`AudioDeviceInfo`、`WhisperModelStatus`、`AsrOutput`、`TranslateOutput`、`PipelineErrorPayload`、`AudioLevelPayload`、`ModelDownloadPayload`、`AppInfo`（字段与 Rust camelCase 完全一致）。
  - `lib/api/*`：`getSettings()`, `saveSettings(s)`, `resetSettings()`, `listAudioDevices(kind)`, `startSession()`, `stopSession()`, `getPipelineState()`, `testAsr()`, `testTranslation(text)`, `appInfo()`, `listWhisperModels()`, `downloadWhisperModel(name)`, `listSessions()`, `sessionSegments(sessionId)`, `deleteSession(sessionId)`, `clearHistory()`, `sessionMarkdown(sessionId)`, `exportSessionMarkdown(sessionId)`, `showOverlay()`, `hideOverlay()`, `toggleOverlay()`, `showMainWindow()`, `setOverlayClickThrough(enabled)`；`events.ts`：`onSubtitle(cb)`, `onPipelineState(cb)`, `onPipelineError(cb)`, `onAudioLevel(cb)`, `onSettingsChanged(cb)`, `onModelDownload(cb)`（均返回 `Promise<UnlistenFn>`）。
  - `lib/theme.ts`：`resolveTheme(mode: ThemeMode, prefersDark: boolean): "light" | "dark"`；`useTheme(mode)` 应用 `document.documentElement.classList.toggle("dark", ...)` 并监听系统切换。
  - `components/glass/TiltCard.tsx`：`<TiltCard className?>`（framer-motion 指针倾斜 ±3°，`useReducedMotion` 时关闭）。
  - `components/ui/*`：shadcn 风格组件（cva + Radix + `cn`）。
  - `App.tsx`：`QueryClientProvider` + `Toaster`（sonner，theme 跟随）+ 根据 `getCurrentWindow().label === "overlay"` 渲染 `OverlayApp` 或主壳（主壳含 `Sidebar` 导航：实时翻译 / 历史记录 / 设置，页面切换用 `AnimatePresence`；此任务先渲染占位页，Task 11–14 替换）。

- [ ] **Step 1: 写失败测试**

```ts
// src/lib/utils.test.ts
import { cn } from "./utils";
test("cn merges conflicting tailwind classes", () => {
  expect(cn("p-2", "p-4", false && "hidden", "text-sm")).toBe("p-4 text-sm");
});

// src/lib/theme.test.ts
import { resolveTheme } from "./theme";
test("resolveTheme follows system when mode is system", () => {
  expect(resolveTheme("system", true)).toBe("dark");
  expect(resolveTheme("system", false)).toBe("light");
  expect(resolveTheme("light", true)).toBe("light");
  expect(resolveTheme("dark", false)).toBe("dark");
});

// src/lib/api/errors.test.ts
import { toErrorMessage } from "./errors";
test("toErrorMessage extracts message from tauri error payloads", () => {
  expect(toErrorMessage({ kind: "provider", message: "google: HTTP 429" })).toBe("google: HTTP 429");
  expect(toErrorMessage("plain")).toBe("plain");
  expect(toErrorMessage(new Error("boom"))).toBe("boom");
  expect(toErrorMessage(null)).toBe("未知错误");
});

// src/lib/api/api.test.ts
import { invoke } from "@tauri-apps/api/core";
import { deleteSession } from "./history";
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
test("deleteSession invokes command with camelCase args", async () => {
  vi.mocked(invoke).mockResolvedValue(undefined);
  await deleteSession(3);
  expect(invoke).toHaveBeenCalledWith("delete_session", { sessionId: 3 });
});

// src/components/ui/button.test.tsx
test("Button renders children and handles click", async () => {
  const onClick = vi.fn();
  render(<Button onClick={onClick}>开始翻译</Button>);
  await userEvent.click(screen.getByRole("button", { name: "开始翻译" }));
  expect(onClick).toHaveBeenCalledTimes(1);
});
test("disabled Button does not fire click", async () => {
  const onClick = vi.fn();
  render(<Button disabled onClick={onClick}>开始翻译</Button>);
  await userEvent.click(screen.getByRole("button", { name: "开始翻译" }));
  expect(onClick).not.toHaveBeenCalled();
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `pnpm test:unit` → 失败（模块不存在）。

- [ ] **Step 3: 实现**

- `src/index.css`：`@tailwind` 三层；`:root` 与 `.dark` 定义 HSL 变量令牌（按 spec 6.1 的浅色/深色值：深色底 `#0B0E13`、玻璃面板 `rgba(22,27,36,0.55)`、高光描边 `rgba(255,255,255,0.10)`、文字 `#E8ECF1`/`#8A94A6`、主色 `#2DD4BF`；浅色底 `#EEF2F6`、玻璃面板 `rgba(255,255,255,0.55)`、外描边 `rgba(15,23,42,0.08)`、文字 `#0F172A`/`#5B6779`、主色 `#0D9488`；成功/警告/错误按 spec）；`.glass` 工具类（`background: var(--glass-bg); backdrop-filter: blur(20px) saturate(140%); border: 1px solid var(--glass-border); box-shadow: inset 0 1px 0 var(--glass-highlight), 0 18px 40px -18px rgba(0,0,0,.45);`）；`.glass-overlay` 供悬浮窗；`html, body, #root { height: 100% }`；`body { background: var(--app-bg); color: hsl(var(--foreground)); font-family: "Segoe UI Variable Text", "Segoe UI", "Microsoft YaHei UI", "PingFang SC", system-ui, sans-serif; }`；`@media (prefers-reduced-motion: reduce) { *, *::before, *::after { animation-duration: 0.01ms !important; transition-duration: 0.01ms !important; } }`；自定义细滚动条。
- `tailwind.config.ts` 的 `backgroundImage`/`boxShadow` 可加 glass 相关；所有颜色走 CSS 变量，禁止硬编码单主题颜色。
- `lib/utils.ts`：`cn(...inputs: ClassValue[]) => twMerge(clsx(inputs))`。
- `lib/theme.ts`：`resolveTheme`；`useTheme(mode)`：`useEffect` 内 `matchMedia("(prefers-color-scheme: dark)")` 监听 `change`，`apply()` 切换 `dark` class 并设置 `document.documentElement.dataset.theme`。
- `lib/api/*`：每个函数 `invoke<T>("command_name", args?)`；`errors.ts` 的 `toErrorMessage(err: unknown): string`。
- `types/index.ts`：与 Rust 模型一一对应。
- `components/ui/*`：按 shadcn 风格实现；`Button` 变体 `default | secondary | outline | ghost | destructive | glass`，尺寸 `sm | md | lg | icon`，用 framer-motion `whileTap={{ scale: 0.97 }}`（disabled 时不响应）；`Card` 用 `.glass` 风格；`Select` 封装 Radix Select（Trigger/Content/Item）；`Slider` 封装 Radix Slider；`Switch` 封装 Radix Switch；`Dialog` 封装 Radix Dialog；`Tooltip` 封装 Radix Tooltip；`ScrollArea` 封装 Radix ScrollArea；`Progress` 为简单进度条；`Badge` 变体 `default | success | warning | destructive | outline`。
- `components/glass/TiltCard.tsx`：`motion.div`，`onPointerMove` 计算相对中心 `-0.5..0.5`，`rotateX = -y * 3`、`rotateY = x * 3`，`transformPerspective: 900`；`onPointerLeave` 回 `{ rotateX: 0, rotateY: 0 }`；spring `{ stiffness: 260, damping: 22 }`；`useReducedMotion()` 为 true 时用普通 `div`。
- `lib/devMock.ts`：仅当 `import.meta.env.DEV && !("__TAURI_INTERNALS__" in window)` 时安装 `window.__TAURI_INTERNALS__` 最小 mock（`invoke` 返回默认设置/示例设备/空历史/示例字幕；`listen` 返回 unlisten；窗口 label 从 URL 参数 `?window=overlay` 推断，默认 `main`），供浏览器预览与 Playwright 截图；生产构建因 `import.meta.env.DEV` 为 false 被摇树移除。`main.tsx` 顶部 `if (import.meta.env.DEV) await import("./lib/devMock")` 后再渲染。
- `App.tsx` + `Sidebar`：侧栏（品牌 "Shio 潮"、三个导航项 lucide 图标 `AudioLines`/`History`/`Settings`、底部主题与版本）；内容区 `AnimatePresence mode="wait"` 轻微缩放淡入；`PageHeader`。

- [ ] **Step 4: 运行测试确认通过**

Run: `pnpm typecheck && pnpm test:unit` → 通过。

- [ ] **Step 5: Commit**

```bash
git add src/index.css src/lib src/types src/components src/App.tsx src/main.tsx tailwind.config.ts
git commit -m "feat(ui): add design system, theme, API layer and app shell"
```

---

### Task 11: 实时翻译页

**Files:**
- Create: `src/features/live/{LivePage.tsx,usePipeline.ts,LevelMeter.tsx,SubtitleFeed.tsx,SessionStats.tsx,SourceControl.tsx}`
- Modify: `src/App.tsx`（live 页渲染 `LivePage`）
- Tests: `src/features/live/LivePage.test.tsx`

**Interfaces:**
- Produces：`LivePage()` 无 props；`usePipeline()` 返回 `{ state, subtitles, level, error, start, stop, clearError }`（订阅 `subtitle`/`pipeline-state`/`pipeline-error`/`audio-level` 事件；`start()` 调 `startSession()`，`stop()` 调 `stopSession()`；字幕保留最近 200 条；`level` 为最近 rms 0..1）。

- [ ] **Step 1: 写失败测试**（mock `@/lib/api/*` 与 `@/lib/api/events`）

```tsx
// 用可控的事件回调表模拟 events：capture callbacks in onSubtitle/onPipelineState/onPipelineError/onAudioLevel
test("shows empty state when idle", () => { /* 渲染 LivePage；断言 "等待音频" 文案与 "开始翻译" 按钮存在 */ });
test("start button calls startSession and shows stop when running", async () => {
  // 点击 "开始翻译" → startSession 被调用；触发 pipeline-state {running:true, phase:"listening"} → 按钮变为 "停止翻译"，状态胶囊含 "监听中"
});
test("subtitle event renders original and translation; null translation shows failure badge", async () => {
  // 触发 subtitle {original:"hello", translated:"你好", ...} → 文本都在；再触发 translated:null → 出现 "翻译失败"
});
test("pipeline error event shows error banner", async () => {
  // 触发 pipeline-error {phase:"翻译", message:"google: HTTP 429"} → 页面显示该消息
});
test("stats show count and average latency", async () => {
  // 触发两条 subtitle（latencyMs 200 与 400）→ 显示段数 2 与平均延迟 300 ms
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `pnpm test:unit src/features/live` → 失败。

- [ ] **Step 3: 实现**

- `LivePage`：顶部状态条卡片（状态胶囊：待机/监听中/识别中/翻译中 + 错误红点；`SourceControl`：分段开关 系统声音/麦克风 + 设备 Select，运行中禁用并提示「停止后可切换」，切换即 `saveSettings`；主按钮 开始翻译/停止翻译，加载态禁用）；中部两栏：左 `LevelMeter`（24 根竖条，按 rms 与 index 计算高度 + CSS 过渡，流动感）+ `SessionStats`（段数、平均延迟 ms、会话时长，`useEffect` 每秒更新时长）；右 `SubtitleFeed`（滚动区，`TiltCard` 风格条目：译文大字、原文小字、检测语言 Badge、延迟 Badge、时间 HH:MM:SS；`translated === null` 显示「翻译失败」destructive Badge；自动滚到底部；空状态：图标 + 一句引导）。错误横幅可关闭。
- 监听事件在 `useEffect` 挂载时注册，卸载时 `unlisten`；`start` 失败用 sonner toast 显示 `toErrorMessage(err)`。
- 页面容器用 `TiltCard` 仅包主控制卡片（3D 轻微倾斜），字幕条目用 framer-motion `layout` + 入场 `y: 8, opacity: 0 → 0`。

- [ ] **Step 4: 运行测试确认通过**

Run: `pnpm typecheck && pnpm test:unit src/features/live` → 通过。

- [ ] **Step 5: Commit**

```bash
git add src/features/live src/App.tsx
git commit -m "feat(ui): add live translation page"
```

---

### Task 12: 设置页

**Files:**
- Create: `src/features/settings/{SettingsPage.tsx,useSettings.ts,LanguageSelect.tsx,ModelManager.tsx}`, `src/features/settings/sections/{AudioSection.tsx,AsrSection.tsx,TranslationSection.tsx,OverlaySection.tsx,GeneralSection.tsx}`, `src/lib/languages.ts`（`LANGUAGES` 常量与 `languageLabel(code)`，与 Rust `language.rs` 同一列表）
- Modify: `src/App.tsx`（settings 页渲染 `SettingsPage`）
- Tests: `src/features/settings/SettingsPage.test.tsx`

**Interfaces:**
- Produces：`SettingsPage()`；`LanguageSelect({ value, onChange, includeAuto? })`（使用 `LANGUAGES` 常量，与 Rust `language.rs` 同一列表，值 `auto` + 20 个语言码）；`ModelManager()`（列出 `listWhisperModels()`，下载按钮 + `onModelDownload` 进度条，完成后刷新列表并 toast）。

- [ ] **Step 1: 写失败测试**（mock api；`settings` fixture 为默认设置）

```tsx
test("renders google provider by default without api key field", async () => {
  // 渲染 SettingsPage；等待加载完成；断言 "Google 翻译" 可见；断言不存在 "API Key" 输入框（在翻译卡片内）
});
test("switching translation provider reveals its fields", async () => {
  // 选择 DeepL → 出现 "DeepL API Key" 输入；选择 LLM → 出现 "Base URL"、"模型"、"API Key"
});
test("save sends updated provider and target language", async () => {
  // 改目标语言为 "ja"（通过 LanguageSelect 或点击选项）；点 "保存设置" → saveSettings 被调用，参数 translation.targetLanguage === "ja"；toast 成功文案出现
});
test("shows notice when session is running", async () => {
  // getPipelineState 返回 running:true → 渲染 "下次开始会话生效" 提示
});
test("save validation error surfaces message", async () => {
  // saveSettings reject { kind:"validation", message:"不透明度必须在 0.2 到 1.0 之间" } → 页面/toast 显示该消息
});
test("test translation button shows result", async () => {
  // testTranslation resolve { text:"你好世界", detectedSource:"en" } → 点击 "测试翻译" → 显示 "你好世界"
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `pnpm test:unit src/features/settings` → 失败。

- [ ] **Step 3: 实现**

- `useSettings.ts`：`useQuery(["settings"], getSettings)` 提供 `initial`；本地表单 state `draft`；`save()` 调 `saveSettings(draft)` → `setQueryData` + toast；`reset()` 调 `resetSettings()` 并覆盖 draft；错误 toast `toErrorMessage(err)`；订阅 `settings-changed` 同步外部修改。
- 分区卡片（`TiltCard` + `Card`）：
  - `AudioSection`：来源 Switch（loopback/microphone 分段）、设备 Select（`listAudioDevices(draft.audio.source)`，value `deviceId ?? "default"`）、滑块：静音判定 150–3000ms、最短语音 100–3000ms、最长分段 1000–15000ms、阈值 0.001–0.2（步长 0.001）。
  - `AsrSection`：识别后端分段（本地 Whisper / OpenAI 兼容）；本地：`ModelManager` + 当前模型路径显示；OpenAI 兼容：Base URL、API Key（password）、模型；按钮「测试识别」→ `testAsr()`，成功 toast 显示识别文本，失败 toast 错误；`test_asr` 可能较慢，按钮加载态。
  - `TranslationSection`：翻译服务 Select（Google 翻译 / DeepL / Microsoft Translator / LLM (OpenAI 兼容) / LibreTranslate）；源语言 `LanguageSelect includeAuto`、目标语言 `LanguageSelect`；按 provider 条件渲染字段（Google 无字段；DeepL：API Key + Pro Switch；Microsoft：API Key + Region；LLM：Base URL + API Key + 模型；LibreTranslate：Base URL + API Key）；「测试翻译」按钮 → `testTranslation("Hello, how are you?")` 显示译文。
  - `OverlaySection`：不透明度 Slider 0.2–1.0、字号 Slider 14–48、最大行数 Slider 1–8、显示原文 Switch、点击穿透 Switch、锁定位置 Switch；按钮「显示/隐藏悬浮窗」。
  - `GeneralSection`：主题三选（跟随系统/浅色/深色）；应用信息（版本、数据目录来自 `appInfo()`）。
- 页面底部固定操作条：「恢复默认」「保存设置」；保存中禁用；运行中提示「会话进行中：悬浮窗外观立即生效，其余设置下次开始会话时生效」。

- [ ] **Step 4: 运行测试确认通过**

Run: `pnpm typecheck && pnpm test:unit src/features/settings` → 通过。

- [ ] **Step 5: Commit**

```bash
git add src/features/settings src/App.tsx
git commit -m "feat(ui): add settings page"
```

---

### Task 13: 历史记录页

**Files:**
- Create: `src/features/history/{HistoryPage.tsx,useHistory.ts}`
- Modify: `src/App.tsx`（history 页渲染 `HistoryPage`）
- Tests: `src/features/history/HistoryPage.test.tsx`

**Interfaces:**
- Produces：`HistoryPage()`。

- [ ] **Step 1: 写失败测试**

```tsx
test("shows empty state when no sessions", async () => {
  // listSessions → []；断言空状态文案与图标容器存在
});
test("selecting a session loads and shows its segments", async () => {
  // listSessions → [summary(id:1, preview:"hello", segmentCount:2)]；sessionSegments(1) → 两条；点击会话 → 显示原文/译文/时间；translated:null 行显示 "翻译失败"
});
test("delete confirm calls deleteSession and refreshes list", async () => {
  // 点击删除 → Dialog 确认 → deleteSession(1) 被调用；listSessions 再次调用
});
test("export calls exportSessionMarkdown and toasts the saved path", async () => {
  // exportSessionMarkdown resolve "C:/tmp/a.md" → toast 含路径；resolve null → toast "已取消"
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `pnpm test:unit src/features/history` → 失败。

- [ ] **Step 3: 实现**

- `useHistory.ts`：`useQuery(["sessions"], listSessions)`；`useQuery(["session-segments", selectedId], () => sessionSegments(selectedId), { enabled: !!selectedId })`；`deleteMutation`、`clearMutation`、`exportMutation`，成功后 `invalidateQueries(["sessions"])` 与 toast。
- `HistoryPage`：两栏（左会话列表：时间 `startedAt` 格式化、段数 Badge、首句摘要、hover 显示删除按钮；右详情：标题 + 源/目标语言 + 导出 Markdown 按钮 + 清空历史按钮（`Dialog` 确认）；逐行字幕卡片：时间 HH:MM:SS、原文、译文（null → 「翻译失败」Badge）、延迟）。空状态引导。

- [ ] **Step 4: 运行测试确认通过**

Run: `pnpm typecheck && pnpm test:unit src/features/history` → 通过。

- [ ] **Step 5: Commit**

```bash
git add src/features/history src/App.tsx
git commit -m "feat(ui): add history page"
```

---

### Task 14: 悬浮字幕窗

**Files:**
- Create: `src/features/overlay/{OverlayApp.tsx,OverlayCard.tsx,useOverlay.ts}`
- Modify: `src/App.tsx`（label === "overlay" 时渲染 `OverlayApp`）
- Tests: `src/features/overlay/OverlayApp.test.tsx`

**Interfaces:**
- Produces：`OverlayApp()`；`useOverlay()` 返回 `{ settings, lines, state, start, stop, hide, openMain }`（`getSettings` 初始化；订阅 `subtitle`（保留最近 50 条）、`pipeline-state`、`settings-changed`、`audio-level`；`start/stop` 调 API；`hide` → `hideOverlay()`；`openMain` → `showMainWindow()`）。

- [ ] **Step 1: 写失败测试**

```tsx
test("shows empty state before any subtitle", async () => {
  // getSettings resolve default；断言 "等待音频" 可见
});
test("renders latest lines respecting maxLines and showOriginal", async () => {
  // settings.overlay.maxLines=2, showOriginal=true；触发 3 条 subtitle → 仅最近 2 条的译文与原文可见，第 1 条不可见
});
test("null translation shows failure badge", async () => {
  // 触发 translated:null → 出现 "翻译失败"
});
test("settings-changed updates fontSize and opacity", async () => {
  // 触发 settings-changed { overlay: { fontSize: 32, opacity: 0.5, ... } } → 卡片 style 含 fontSize "32px" 与 opacity "0.5"
});
test("status dot and buttons reflect pipeline state", async () => {
  // pipeline-state running:true → 按钮显示 "停止"；点击 → stopSession 被调用；点击 "主窗口" → showMainWindow 被调用
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `pnpm test:unit src/features/overlay` → 失败。

- [ ] **Step 3: 实现**

- `OverlayApp`：根 `div` 透明（`background: transparent`），内边距 6px；`OverlayCard` 液态玻璃卡片（`.glass-overlay`，背景透明度由 `opacity` 控制、文字随主题；圆角 18px；高光内描边；深/浅主题均可读）。
- 顶部栏：`data-tauri-drag-region` 拖动区（`settings.overlay.locked` 时不加该属性）+ 小把手图标 + 状态点（按 phase 着色，running 时脉冲）+ 状态文字 + 快捷按钮（开始/停止、主窗口 `PanelTopOpen`、隐藏 `EyeOff`，按钮用半透明玻璃样式，hover 才显形）。
- 字幕区：取 `lines.slice(-maxLines)`；每条：译文（`fontSize` px、字重 600、`text-shadow` 保可读）、原文（`showOriginal` 时显示，0.78em 次要色）；`translated === null` → 原文 + 「翻译失败」Badge；`AnimatePresence` + `motion.div` 入场 `{ y: 10, opacity: 0 } → { y: 0, opacity: 1 }`；空状态居中「等待音频…」+ 提示。
- 点击穿透由 Rust `set_ignore_cursor_events` 控制；当 `settings.overlay.clickThrough` 为 true 时顶部栏显示小锁图标提示（从主窗口或托盘关闭穿透）。
- 主题：`useTheme(settings.general.theme)`，`document.body.style.background = "transparent"`。

- [ ] **Step 4: 运行测试确认通过**

Run: `pnpm typecheck && pnpm test:unit src/features/overlay` → 通过。

- [ ] **Step 5: Commit**

```bash
git add src/features/overlay src/App.tsx
git commit -m "feat(overlay): add floating subtitle overlay"
```

---

### Task 15: 端到端验证、视觉检查与 README

**Files:**
- Create: `README.md`, `scripts/visual-check.mjs`（一次性/可复用 Playwright 截图脚本）, `docs/screenshots/{live-light.png,live-dark.png,settings-light.png,settings-dark.png,history-dark.png,overlay-dark.png,overlay-light.png}`
- Modify: `.gitignore`（加入 `scripts/.shots/` 临时输出）

**Interfaces:**
- Produces：可复现的验证步骤与截图证据；README 含功能、架构图（文字）、安装/构建、配置说明（各服务商字段、whisper 模型下载、cmake 提示）、已知限制。

- [ ] **Step 1: 运行全部静态检查与单测**

Run（`src-tauri/`，带 cmake PATH）: `cargo fmt --check && cargo clippy --all-targets -- -D warnings && cargo test` → 全绿。
Run: `pnpm typecheck && pnpm test:unit && pnpm build:renderer` → 全绿。

- [ ] **Step 2: 真实后端烟测（可运行部分）**

- 本地 Ollama：用 `cargo test` 的临时 ignored 测试或小脚本请求 `http://localhost:11434/v1/chat/completions`（模型 `qwen3:4b-instruct-2507-q4_K_M`）验证 LLM 翻译真实可用；断言返回中文译文。
- Google：真实调用 `translate_google`（网络可用）验证 `hello world → 你好世界`（可作为 ignored 测试 `live_google_translate`，验证时运行一次）。
- WASAPI：运行 `captures_loopback_chunks` ignored 测试（若有声卡与播放）；若当前环境无声卡，记录为未验证。
- Whisper 本地：尝试下载 `ggml-tiny.bin`（75 MB）到 `~/.shio/models/`，设置 `SHIO_WHISPER_MODEL` 运行 `whisper_transcribes_builtin_sample`；若下载失败或超时，记录为未验证并说明原因。

- [ ] **Step 3: 视觉验证（Playwright / 浏览器）**

- 启动 `pnpm dev:renderer`（1420 端口），用 Playwright（或本机 Edge headless）打开 `http://localhost:1420`（devMock 提供数据），分别设置 `prefers-color-scheme: light/dark` 截图：实时页、设置页、历史页；再打开 `http://localhost:1420/?window=overlay`（devMock 识别该参数）截图悬浮窗两种主题；检查：玻璃层次、3D 卡片、对比度、对齐、空状态、按钮反馈、无溢出。
- 发现视觉问题修复后重跑该页截图，直至通过；把最终截图存入 `docs/screenshots/`，删除临时脚本输出。若无法安装 Playwright，用本机 Edge `--headless --screenshot` 完成并说明。

- [ ] **Step 4: 真实窗口烟测**

Run: `cargo build`（debug）→ 启动 `src-tauri/target/debug/shio.exe`，等待 5 秒确认进程未退出，然后结束进程（PowerShell `Start-Process`/`HasExited`/`Stop-Process`）。记录真实 GPU 透明悬浮窗、托盘、拖动等需人工确认的项。

- [ ] **Step 5: 写 README 并 Commit**

```bash
git add README.md scripts/visual-check.mjs docs/screenshots .gitignore
git commit -m "docs: add README and visual verification screenshots"
```

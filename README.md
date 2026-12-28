<p align="center">
  <img src="docs/assets/logo.png" width="112" alt="Shio logo" />
</p>

<h1 align="center">Shio</h1>

<p align="center"><strong>Real-time audio translation for Windows, with an always-on-top bilingual subtitle overlay.</strong></p>

<p align="center">
  <a href="README.zh-CN.md">简体中文</a> · <strong>English</strong>
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-GPL--3.0--or--later-blue?style=flat-square" alt="License: GPL-3.0-or-later" /></a>
  <img src="https://img.shields.io/badge/platform-Windows%2010%2F11-0f2942?style=flat-square" alt="Platform: Windows 10/11" />
  <img src="https://img.shields.io/badge/Tauri-2-24C8DB?style=flat-square&logo=tauri&logoColor=white" alt="Tauri 2" />
  <img src="https://img.shields.io/badge/Rust-2021-000000?style=flat-square&logo=rust&logoColor=white" alt="Rust 2021" />
  <img src="https://img.shields.io/badge/React-18-61DAFB?style=flat-square&logo=react&logoColor=black" alt="React 18" />
  <img src="https://img.shields.io/badge/TypeScript-5.6-3178C6?style=flat-square&logo=typescript&logoColor=white" alt="TypeScript 5.6" />
  <img src="https://img.shields.io/badge/Tailwind_CSS-3.4-06B6D4?style=flat-square&logo=tailwindcss&logoColor=white" alt="Tailwind CSS 3.4" />
</p>

<p align="center">
  <img src="docs/assets/live-en.png" alt="Shio live translation page showing bilingual subtitles" width="100%" />
</p>

Shio captures system audio, a microphone, a mix of both, or audio from specific applications, transcribes it locally in real time, translates each segment, and renders bilingual subtitles in a transparent, always-on-top overlay. Every session can be saved to a local SQLite history with full-text search, editing, retranslation, and export.

Built with **Tauri 2** (Rust backend) and **React 18 + TypeScript + Tailwind CSS** on the frontend. Speech recognition runs on-device by default — audio never leaves your computer.

## Highlights

- **Local speech recognition** — X-ASR-zh-en Zipformer transducer (~168 MB, Chinese + English, punctuation, live partials via incremental re-decoding, CPU) is the recommended model. Qwen3-ASR 0.6B (~941 MB) and 1.7B (~2.3 GB) are available for accuracy-focused use (whole-segment decoding without live partials, CPU). TinyASR language packs (~43 MB each, CPU-only, pure Rust, INT4, punctuation + paragraphing + spoken language ID) cover 75 languages across 15 packs. Whisper `large-v3-turbo` (547 MB, Vulkan GPU or CPU) and any OpenAI-compatible ASR endpoint are also supported. GPU acceleration uses Vulkan only (Whisper); Sherpa and TinyASR models run on CPU.
- **Flexible translation** — Google Translate, DeepL (free / Pro), LLM via any OpenAI-compatible API (Ollama, LM Studio, DeepSeek, SiliconFlow, OpenAI, OpenRouter, …), or a custom HTTP endpoint. Retries with backoff, LRU cache, bidirectional mode, speculative translation for partial results, and a system proxy mode.
- **Always-on-top subtitle overlay** — transparent, draggable, resizable, click-through, edge-snapping, per-monitor position memory, stacked or side-by-side layouts, style presets, custom fonts, text shadow/stroke, and live preview in settings.
- **Complete local history** — SQLite WAL + FTS5 full-text search, pagination with virtual scrolling, segment editing, favorites, batch retranslate/delete, audio playback, and Markdown / SRT / TXT export (bilingual, original, or translated).
- **Privacy first** — API keys live in the OS keyring, the history database can be encrypted with SQLCipher, and backups are passphrase-encrypted ZIP archives (Argon2id + AES-256-GCM). Online translation providers only receive recognized text, never audio.
- **Polished desktop experience** — onboarding with model download and a live audio check, `Ctrl+K` command palette, customizable global shortcuts, tray menu, launch at login, single instance, light / dark / system themes, English and Simplified Chinese UI, and signed auto-updates.

## Screenshots

### Floating overlay

<p align="center">
  <img src="docs/assets/overlay-en.png" alt="Shio overlay window with bilingual subtitles" width="760" />
</p>

### History and settings

<table>
  <tr>
    <td width="50%"><img src="docs/assets/history-en.png" alt="History page with sessions, bilingual segments, and retranslate action" /></td>
    <td width="50%"><img src="docs/assets/settings-en.png" alt="Speech recognition settings with the X-ASR model installed" /></td>
  </tr>
  <tr>
    <td align="center"><sub>History — search, edit, retranslate, export</sub></td>
    <td align="center"><sub>Settings — 10 auto-saved sections, advanced options folded</sub></td>
  </tr>
</table>

## Features

### Live translation

- Start with **original only** or **bilingual** subtitles, pick a target language, and choose whether to save the session — without changing your global defaults.
- Separate audio, recognition, and translation status, with reconnect and dropped-segment gap markers.
- Pause / resume, search and copy within the feed, batch retranslate failed segments, export SRT / TXT after a session, and import audio / video files for offline transcription and translation.
- Virtualized feed keeps the latest 1000 segments in memory; the full record is written to history when saving is enabled.

### Audio capture (Windows WASAPI)

- System output loopback, microphone, mixed system + microphone, or specific applications (multi-select with exclusions).
- Automatic reconnect on device loss (with backoff), anti-aliased resampling to 16 kHz, and a 3-second audio test.
- Noise suppression (spectral gate), automatic gain, echo cancellation, voice-activated auto-start, and raw-quality session recording when audio retention is enabled.
- Voice detection threshold, silence duration, and maximum segment length control segmentation. Sherpa models use an energy VAD gate; Whisper uses an energy VAD gate with Silero VAD. Auto segment splits X-ASR-zh-en subtitles as soon as a comma or period is recognized.

### Speech recognition

| Backend | Model | Runs on | Notes |
| --- | --- | --- | --- |
| **Sherpa / X-ASR-zh-en** (recommended) | X-ASR-zh-en offline Zipformer transducer, int8, ~168 MB | Local CPU | Chinese + English, punctuation, live partials via incremental re-decoding |
| **Sherpa / Qwen3-ASR** (high accuracy) | Qwen3-ASR 0.6B, int8, ~941 MB | Local CPU | Chinese + English, punctuation, higher accuracy; whole-segment decoding without live partials |
| **Sherpa / Qwen3-ASR 1.7B** (max accuracy) | Qwen3-ASR 1.7B, int8, ~2.3 GB | Local CPU | Chinese + English, punctuation, highest accuracy; whole-segment decoding without live partials |
| **TinyASR** | Language packs (`tinyasr-zh`, `tinyasr-en-es-it-pt`, …), ~43 MB each | Local CPU | 75 languages in 15 packs, one language per recognition (auto-detected with tinylid), punctuation, paragraphing, live streaming |
| **Whisper** | `ggml-large-v3-turbo-q5_0.bin`, 547 MB | Local GPU (Vulkan, default build) or CPU | Multilingual, whole-segment decoding |
| **OpenAI-compatible** | Your configured model | Remote API | Any `/v1/audio/transcriptions` endpoint |

- Model downloads support an official source and a mirror, verified by exact size and SHA-256. Onboarding can download the recommended model in one click.
- GPU acceleration uses Vulkan (`gpu-vulkan`, the default build; CPU-only build with `--no-default-features`). Whisper enables it with “Use GPU Acceleration” under ASR → Advanced and falls back to CPU when no Vulkan GPU is available. No CUDA toolkit or extra runtime download is needed.
- Sherpa local models (X-ASR-zh-en, Qwen3-ASR) run on CPU: sherpa-onnx / ONNX Runtime has no Vulkan execution provider on Windows.
- TinyASR runs on CPU (pure Rust SIMD); each language pack recognizes one language per session, and with source language "Auto" the language is detected from the first speech with tinylid.

### Translation

- Providers: **Google Translate** (free endpoint), **DeepL** (free / Pro), **LLM** (OpenAI-compatible base URL, model, temperature, max tokens, context window, prompt template, domain presets: general / game / anime / tech / meeting), and **Custom HTTP**.
- Reliability and speed: retry with backoff, LRU translation cache, bidirectional translation with a secondary target language, speculative translation of interim results, and network proxy modes (auto / custom / off).

### Floating overlay

- Always-on-top transparent window with drag and resize, remembered size and per-monitor position, position lock, click-through toggle, edge snapping, and follow-active-monitor.
- Layouts: stacked or side-by-side; text alignment, font family, auto font size, text shadow and stroke, highlight current line, RTL / auto direction, and style presets.
- Show or hide original / translation, pause / resume, and open settings directly from the overlay toolbar. The settings page includes a WYSIWYG preview.

### History and data

- Local SQLite database (WAL) with FTS5 full-text search (trigram / bigram tokenizers).
- Session list with favorites, batch selection, rename, delete, and clear; detail view with segment editing, per-segment and session retranslation, audio playback, and export.
- Export formats: **Markdown**, **SRT**, **TXT**; variants: **bilingual**, **original**, **translated**.
- Backup and restore via passphrase-encrypted ZIP (`SHIOENC1`, Argon2id + AES-256-GCM); optional SQLCipher database encryption with the key stored in the OS keyring.
- Diagnostics export, log rotation, crash log, and data statistics.

### Desktop integration

- 10 auto-saved settings sections: Audio, Speech Recognition, Translation, Network Proxy, Overlay, Appearance & Behavior, Shortcuts, Data & Privacy, Backup & Restore, About. Tier-2 parameters are collapsed under **Advanced options**.
- Command palette (`Ctrl+K`), four recordable global shortcuts (toggle session, toggle overlay, pause/resume, click-through), `Ctrl+1/2/3` page switching, `Ctrl+B` sidebar toggle, `?` shortcut help, resizable sidebar, and context menus.
- Onboarding flow, tray menu with session controls, close-to-tray, launch at login, `--minimized` startup, window size memory, system notifications, single-instance guard, and signed auto-updates via Tauri updater.

## Tech stack

| Layer | Technologies |
| --- | --- |
| Desktop shell | Tauri 2 — Mica main window, transparent overlay, tray, single instance, updater, autostart, global shortcuts, window state, log, dialog, notification, asset protocol |
| Backend (Rust) | tokio, serde, reqwest (rustls), rusqlite + SQLCipher (AWS-LC), argon2 + aes-gcm, symphonia, wasapi, whisper-rs, sherpa-onnx, keyring, ts-rs |
| Frontend | React 18, TypeScript (strict), Vite 7, Tailwind CSS 3.4, Radix UI, framer-motion, TanStack Query, TanStack Virtual, lucide-react, sonner |

## Getting started

### Prerequisites

- **Windows 10 / 11** (real audio capture requires Windows WASAPI)
- Node.js 20+ and pnpm
- Rust toolchain with the MSVC target
- CMake on `PATH`
- [Vulkan SDK](https://vulkan.lunarg.com/) with the `VULKAN_SDK` environment variable set (the default build enables `gpu-vulkan`; see below for CPU-only builds)

### Run from source

```bash
pnpm install
pnpm fetch:sherpa     # first run: download sherpa-onnx win-x64 CPU shared runtime libs to src-tauri/vendor/sherpa/lib
pnpm tauri dev        # full desktop app
```

On first launch, the onboarding flow can download the recommended X-ASR model and verify your audio source with a live subtitle test. Data is stored in `~/.shio/` (override with `SHIO_DATA_DIR`).

### Build and verify

```bash
pnpm typecheck && pnpm lint && pnpm test:unit && pnpm build
pnpm check:versions && pnpm check:release
pnpm types:gen        # regenerate TypeScript bindings after changing Rust IPC types
cd src-tauri && cargo clippy --all-targets -- -D warnings && cargo test && cargo build
```

### Build options

- **CPU-only Rust build**: `cargo build --no-default-features` (disables `gpu-vulkan`).
- `sherpa-onnx` uses the official CPU shared runtime (`features = ["shared"]`); `pnpm fetch:sherpa` downloads the DLLs and import libs to `src-tauri/vendor/sherpa/lib`, and the installer places `onnxruntime.dll` and the other 2 DLLs next to the exe (taking precedence over same-named DLLs in system directories). No CUDA runtime libraries are needed.
- `src-tauri/third_party/whisper-rs-sys` is a patched copy of `whisper-rs-sys` 0.15.0 (an include guard in `rte.glsl` for Vulkan SDK 1.4.370+ shaderc). Do not remove `.cargo/config.toml` — it pins whisper.cpp optimization flags and SQLCipher settings.

## Project structure

```text
src/                         React frontend
  features/{live,history,settings,overlay,onboarding,stats}/
  components/{layout,settings,transcript,ui}/
  lib/api/                   typed Tauri IPC wrappers
  lib/i18n.ts, i18n-parts/   Chinese source strings + English translations
  types/generated/           ts-rs bindings (generated, do not edit)
src-tauri/src/               Rust backend
  commands/                  Tauri command handlers
  pipeline/                  session worker, segmenter, media import
  providers/                 ASR / translation providers, model catalog
  audio/                     WASAPI capture, enhancement, resampling
  storage/                   SQLite history, secrets, encrypted backup
  domain/                    settings, language, error types
scripts/                     sherpa runtime fetch, version/release checks, type generation
docs/                        release guide and README assets
.github/workflows/           Windows NSIS release workflow
```

Dependencies flow one way: `commands → pipeline / providers / audio / storage → domain`.

## Data and configuration

| Path | Contents |
| --- | --- |
| `~/.shio/settings.json` | Atomically written settings (no plaintext API keys; legacy fields are ignored with defaults) |
| `~/.shio/shio.db` | SQLite WAL history database with FTS5 indexes; optionally SQLCipher-encrypted |
| `~/.shio/audio/session-<id>.wav` | Session recordings when audio retention is enabled |
| `~/.shio/models/` | Whisper `ggml-large-v3-turbo-q5_0.bin` and `sherpa/x-asr-zh-en/` |
| `~/.shio/logs/` | Rotating `shio.log` and `shio-panic.log` |

Pending switches (`shio.db.migrating`, `shio.db.restore`, `settings.json.restore`, `audio.restore/`) are applied atomically on the next launch.

## Platform support

| Platform | Status |
| --- | --- |
| Windows 10 / 11 | Full support — WASAPI loopback, microphone, mix, per-application capture, raw-quality recording |
| Linux | Best-effort via `pactl` / `parecord`; per-application capture and raw-quality recording are not supported |
| macOS | Platform skeleton only (`audio.platform_unsupported`) |

## Releases

Pushing a `v*` tag (or manually running the workflow) validates versions, runs frontend checks and Rust tests, builds the Windows NSIS installer, and publishes a draft GitHub Release with updater signature (`.sig`) and `latest.json`. See [`docs/RELEASE.md`](docs/RELEASE.md) for signing keys and updater configuration.

## Known limitations

- Full audio capture support is Windows-only.
- Whisper decodes whole segments; the default X-ASR-zh-en path produces live partials via incremental re-decoding and supports Chinese + English only. Whisper handles additional languages, and TinyASR packs cover 75 languages (one language per pack).
- The repository does not ship code-signing certificates; releases are unsigned unless you configure signing in `tauri.conf.json`.
- Only a Windows NSIS installer is produced by the release workflow.

## License

[GNU General Public License v3.0 or later](LICENSE) © 2026 qzh200

Shio is free software: you can redistribute it and/or modify it under the terms of the GNU General Public License as published by the Free Software Foundation, either version 3 of the License, or (at your option) any later version. Shio is distributed in the hope that it will be useful, but WITHOUT ANY WARRANTY; without even the implied warranty of MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the [GNU GPL v3](https://www.gnu.org/licenses/gpl-3.0.html) for details. The bundled TinyASR library and models (`src-tauri/third_party/tinyasr`, TelegramMessenger/TinyASR) are also licensed under GPL-3.0-or-later.

## Acknowledgements

Shio stands on the shoulders of excellent open-source projects: [Tauri](https://tauri.app/), [whisper.cpp / whisper-rs](https://github.com/tazz4843/whisper-rs), [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx) and the X-ASR-zh-en model from k2-fsa / X-ASR, [TinyASR](https://github.com/dkaraush/tinyasr) and its models from TelegramMessenger, [Radix UI](https://www.radix-ui.com/), [Tailwind CSS](https://tailwindcss.com/), [TanStack Query](https://tanstack.com/query), [Framer Motion](https://www.framer.com/motion/), and [Lucide](https://lucide.dev/).

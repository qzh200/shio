# Shio

实时音频翻译桌面软件：把系统声音或麦克风输入实时转成双语字幕，叠加在屏幕最上层的悬浮窗里。后端使用 Tauri 2 + Rust，前端使用 React 18 + TypeScript + Tailwind CSS。

面向看外语视频、参加外语会议、听外语直播时不想被打断的场景：选择音频来源，点一次「开始翻译」，识别和译文就会出现在主窗口与悬浮窗中，并同步写入历史记录。

## 功能

- **实时翻译工作台**：会话控制台集中展示阶段（待机 / 监听中 / 识别中 / 翻译中 / 错误）、引擎链路、会话时长、字幕段数、平均延迟与 48 段实时波形电平；下方是自动滚动的双语字幕流，失败条目单独标记并保留原文。识别完成后**原文先上屏**（「翻译中…」占位），译文返回后原位替换；待机时预检当前引擎配置，缺模型或未填 API Key 时直接提示并一键跳到设置。
- **悬浮字幕窗**：无边框透明置顶窗口，支持拖动、锁定位置、点击穿透、显示/隐藏原文、调整不透明度、字号与最大行数；当前句加粗强调、历史句弱化，顶栏默认隐藏（悬停或键盘聚焦时出现），长时间无语音自动降低存在感；拖动位置自动记忆并适配多显示器，入场有轻量动效，实时响应设置变更。
- **历史记录**：SQLite 保存会话与逐行字幕；支持全文搜索（标题、原文、译文、日期、语言码）并高亮定位命中段；会话可重命名、按今天/昨天/更早分组；支持导出 Markdown / SRT / WebVTT、复制全部或单条字幕、仅看翻译失败段；运行中的会话会实时刷新；删除单条会话或清空历史（会话运行中自动禁用）。
- **设置中心**：顶部「引擎就绪」卡实时评估识别与翻译是否可用；覆盖音频来源与设备、VAD 分段参数、语音识别（本地 Whisper 模型下载 / 设为当前 / 删除 / OpenAI 兼容接口）、翻译服务（Google、DeepL、Microsoft Translator、LLM、LibreTranslate）、悬浮窗外观与主题；通用分区提供快捷键一览与打开数据目录；内置「测试识别」「测试翻译」，保存前可恢复默认。
- **命令面板与快捷键**：`Ctrl+K` 打开命令面板，键盘搜索并执行页面跳转、启停会话、切换音频来源、切换点击穿透 / 锁定 / 重置悬浮窗位置、跳转设置分区与切换主题；`Ctrl+1/2/3` 直接切换页面；全局快捷键 `Ctrl+Shift+Space` 启停翻译、`Ctrl+Shift+H` 显隐悬浮窗、`Ctrl+Shift+L` 切换点击穿透（主窗口隐藏或视频全屏时同样生效）。
- **浅色 / 深色 / 跟随系统**：两套完整设计令牌，界面与悬浮窗同步切换。
- **托盘与单实例**：托盘菜单可显示/隐藏悬浮窗、开始/停止翻译、切换点击穿透、锁定/解锁悬浮窗位置、打开主窗口或退出；关闭主窗口默认隐藏到托盘。

## 技术栈

| 层 | 选型 |
|---|---|
| 桌面外壳 | Tauri 2（Windows Mica 窗口效果、透明置顶悬浮窗、托盘、单实例） |
| 后端 | Rust：tokio、serde、reqwest、rusqlite、wasapi、whisper-rs、tray-icon |
| 前端 | React 18、TypeScript strict、Vite 7、Tailwind CSS 3.4、Radix UI 原语、framer-motion、lucide-react、sonner、TanStack Query |
| 存储 | `~/.shio/settings.json`（原子写）、`~/.shio/shio.db`（SQLite WAL）、`~/.shio/models/` |
| 测试与视觉验证 | Vitest + Testing Library；Playwright（本机 Chrome/Edge）在 1440×900 与 980×680 下浅/深色截图 |

## 界面与设计系统

视觉方向为 **Tide Console（潮汐控制台）**：深色优先的深渊石墨工作面，靠表面层级、柔和投影与青色强调色建立层次；浅色主题为雾白工作面。布局由 68px 图标导航栏、48px 玻璃顶栏与大标题页面组成，页面内用抬升的面板组织内容，而不是满屏发丝分割线。

设计令牌、组件约定、页面解剖与测试契约见 [`docs/design-system.md`](docs/design-system.md)。

```
┌────┬──────────────────────────────────────────────────┐
│    │ 顶栏：会话状态 + 引擎链路        搜索命令 Ctrl K │
│ 导 ├──────────────────────────────────────────────────┤
│ 航 │ 页面标题 / 说明                       主要操作   │
│ 栏 │ ┌──────────────────────────────────────────────┐ │
│    │ │ 会话控制台（阶段环 / 主操作 / 输入 / 统计）  │ │
│    │ └──────────────────────────────────────────────┘ │
│    │ ┌──────────────────────────────────────────────┐ │
│    │ │ 字幕流 / 历史详情 / 设置表单                 │ │
│    │ └──────────────────────────────────────────────┘ │
└────┴──────────────────────────────────────────────────┘
```

## 架构

```mermaid
flowchart LR
  UI["React 前端 (src/)"] -->|invoke 命令| CMD["Tauri commands"]
  UI -->|事件订阅| EVT["subtitle / pipeline-state / audio-level / settings-changed / model-download"]
  CMD --> PIPE["Pipeline (采集 → 分段 → 识别 → 翻译)"]
  PIPE --> AUDIO["WASAPI 回环 / 麦克风"]
  PIPE --> ASR["本地 Whisper / OpenAI 兼容 ASR"]
  PIPE --> TR["Google / DeepL / Microsoft / LLM / LibreTranslate"]
  PIPE --> STORE["SQLite 历史仓库"]
  PIPE --> EVT
  CMD --> SET["settings.json"]
```

依赖方向单向：`commands → pipeline / services → providers / audio / storage → domain`。领域模型不依赖 Tauri、IO 或 UI；管线通过 trait 注入识别、翻译、采集与历史仓库，单元测试使用假实现，不依赖声卡或网络。

### 目录结构

```
src/                          前端
  App.tsx                     查询客户端、主题、事件订阅与窗口分流
  components/
    layout/                   AppShell、SidebarRail、TopBar、PageHeader、CommandPalette
    transcript/               TranscriptItem（实时流与历史共用）
    ui/                       button、badge、dialog、input、kbd、label、progress、select、skeleton、slider、switch、tooltip
  features/
    live/                     LivePage、SessionDeck、SessionStats、LevelMeter、SourceControl、SubtitleFeed、usePipeline
    history/                  HistoryPage、useHistory
    settings/                 SettingsPage、useSettings、ModelManager、LanguageSelect、sections/*
    overlay/                  OverlayApp、OverlayCard、useOverlay
  lib/
    api/                      Tauri invoke 封装与事件订阅
    format.ts / providers.ts / navigation.ts / pipeline-status.ts / theme.ts
  types/                      与 Rust serde(camelCase) 对齐的共享类型
  index.css                   设计令牌、基础样式与组件层
src-tauri/src/                Rust 后端（commands / pipeline / providers / audio / storage / domain / tray）
docs/
  design-system.md            前端设计系统、页面结构与测试契约
  superpowers/specs/          产品与架构设计文档
  superpowers/plans/          历史实施计划
```

## 开发

前置条件：Windows（真实音频采集仅 Windows）、Node.js 20+、pnpm、Rust 1.100+ 与 MSVC 工具链（本地构建 `whisper-rs` 需要 cmake）。

```bash
pnpm install
pnpm dev:renderer      # Vite 前端预览（浏览器内注入 devMock，不启动 Tauri）
pnpm tauri dev         # 启动完整桌面应用
```

生产构建与打包：

```bash
pnpm build             # tsc --noEmit && vite build
pnpm tauri build       # 生成安装包
```

## 验证

```bash
pnpm typecheck                      # TypeScript 严格检查
pnpm test:unit                      # Vitest：11 个测试文件 / 116 个用例
pnpm build                          # 类型检查 + 前端构建
node scripts/visual-check.mjs --no-server --out scripts/.shots   # 需先启动 pnpm dev:renderer
cargo clippy --all-targets -- -D warnings && cargo test   # 在 src-tauri 下运行
```

视觉检查使用本机 Chrome / Edge 与注入的 devMock，分别在浅色、深色下截取实时页、历史页、设置页与悬浮窗；页面异常或控制台错误会让脚本以非零码退出。真实窗口尺寸 980×680（最小 860×600）需要在窄屏下单独检查布局。

## 配置与数据

- 设置文件：`~/.shio/settings.json`。保存时做完整校验（语言码、不透明度 0.2–1.0、字号 14–48、最大行数 1–8、分段参数下限等），非法设置返回校验错误且不落盘。
- 历史数据库：`~/.shio/shio.db`（WAL），`sessions`（含可选 `title`）与 `segments` 两张表，字幕允许 `translated = NULL` 表示翻译失败；应用启动时会收尾上次异常退出留下的未结束会话。
- 本地模型：`~/.shio/models/ggml-*.bin`，由设置页下载并显示进度，下载完成后校验文件大小；可在模型列表中设为当前或删除（正在使用的模型不可删除）。
- 会话中修改设置：悬浮窗外观立即生效；音频、识别、翻译与分段参数在下一次开始会话时生效，界面会提示。

## 已知限制

- 真实音频采集仅支持 Windows（WASAPI 回环与麦克风）；其他平台返回明确错误。
- 不包含说话人分离、字幕文件时间轴对齐与自动更新 / 代码签名安装包。
- 系统全局快捷键固定为 `Ctrl+Shift+Space`（启停）、`Ctrl+Shift+H`（显隐悬浮窗）、`Ctrl+Shift+L`（点击穿透），暂不支持自定义。
- 中间态字幕先显示原文，译文返回后替换；不是流式逐字输出。
- 云服务商需要各自的有效 API Key；LLM 翻译可指向本地 Ollama 等 OpenAI 兼容服务。

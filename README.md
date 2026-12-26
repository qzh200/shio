# Shio

实时音频翻译桌面软件：把系统声音或麦克风输入实时转成双语字幕，叠加在屏幕最上层的悬浮窗里。后端使用 Tauri 2 + Rust，前端使用 React 18 + TypeScript + Tailwind CSS。

面向看外语视频、参加外语会议、听外语直播时不想被打断的场景：选择音频来源，点一次「开始翻译」，识别和译文就会出现在主窗口与悬浮窗中，并同步写入历史记录。

## 功能

- **实时翻译工作台**：会话控制台集中展示阶段（待机 / 监听中 / 已暂停 / 识别中 / 翻译中 / 错误）、引擎链路、会话时长、字幕段数、平均延迟与 32 段实时波形电平（含「语音检测阈值 NN%」与「当前 NN%」标签及阈值线）；待机时「开始翻译」为主色实心按钮，运行中暂停 / 继续与停止为描边按钮（停止悬停转为危险色）。下方是自动跟随最新字幕的双语字幕流：向上滚动查看历史时暂停自动滚动并提供「回到最新」；相邻字幕语言不变时只在该语言首行显示语言码；失败条目单独标记并保留原文。识别完成后**原文先上屏**（「翻译中…」占位），译文返回后原位替换；待机时预检当前引擎配置，缺模型或未填 API Key 时直接提示并一键跳到设置。
- **暂停 / 继续**：会话进行中可随时暂停采集与翻译（会话保持打开、阶段显示「已暂停」），继续时沿用同一会话；暂停中停止等同于正常结束会话。
- **运行中切换音频来源**：运行中选择其它来源或设备会先弹出「切换音频来源」确认对话框，确认后结束当前会话、保存新设置并立即开始新会话。
- **失败段重试**：实时字幕流与历史详情中，翻译失败的条目提供「重试翻译」，使用当前翻译设置（含术语表与会话上文）重译并更新记录。
- **翻译与识别增强**：LLM 翻译会携带同会话前文作为上下文；术语表（每行 `原文 = 译文`）注入 LLM 翻译与语音识别提示；本地 Whisper 过滤常见静音幻觉。
- **悬浮字幕窗**：无边框透明置顶窗口，支持拖动、锁定位置、点击穿透、显示/隐藏原文、调整不透明度、字号、最大行数与窗口宽高（默认 760×260，范围 320–2400 / 120–1200，可在设置中调整）；高对比模式（更深的背板与文字描边投影）、位置预设（顶部居中 / 底部居中 / 右上角）；顶栏是叠加在字幕上的 HUD（不挤占字幕空间），悬停或键盘聚焦时出现，含「原文」开关胶囊（Eye / EyeOff）、开始/停止、主窗口与隐藏按钮，图标按钮带 32px 点击热区；未运行的空状态提供「开始监听」按钮。开启点击穿透后卡片右上角常驻「点击穿透」提示徽标（系统级穿透下无法悬停查看）；当前句加粗强调、历史句弱化；长时间无语音自动降低存在感；拖动位置自动记忆并适配多显示器，入场有轻量动效，实时响应设置变更。
- **历史记录**：SQLite 保存会话与逐行字幕；支持全文搜索（标题、原文、译文、日期、语言码）并高亮定位命中段；长会话按 200 条分页「加载更多」；会话可重命名、按今天/昨天/更早分组；相邻字幕语言不变时只在该语言首行显示语言码，单条复制按钮在悬停或聚焦时显现；支持导出 Markdown / SRT / WebVTT、复制全部或单条字幕、仅看翻译失败段、重试翻译失败段；运行中的会话会实时刷新已加载范围；「清空历史」位于「会话列表」标题栏（会话运行中自动禁用），删除单条会话或清空历史都需确认。
- **设置中心**：左栏分组分区导航（识别与翻译 / 外观与系统，有未保存改动的分区带提示点），右栏内容最大 960px 且左对齐；分区卡片将标题与说明整合在卡片头部并用分割线组织表单；顶部「引擎就绪」区（`ShieldCheck` 标题与「重新检测」在面板外，面板内以双列状态条实时评估识别与翻译是否可用）；「保存设置」在无改动时禁用，滑块数值直接以等宽文本显示；覆盖音频来源与设备、VAD 分段参数、语音识别（本地 Whisper 模型下载 / 设为当前 / 删除 / OpenAI 兼容接口）、翻译服务（Google、DeepL、Microsoft Translator、LLM、LibreTranslate）、悬浮窗外观与宽高、主题；通用分区提供主窗口尺寸（宽度 720–2400 / 高度 480–1600，保存后立即调整；直接拖动窗口边缘调整的尺寸会自动同步并记住，设置页打开时也不会用旧值覆盖它）、自定义全局快捷键与注册状态、关闭行为（最小化到托盘 / 退出程序）、开机自动启动、重新打开使用引导、检查与安装更新、导出诊断信息、应用信息与打开数据目录；内置使用当前草稿设置的「测试识别」「测试翻译」，「恢复默认」需二次确认。
- **模型下载源与校验**：本地 Whisper 模型可选官方 HuggingFace 或国内镜像 hf-mirror，下载完成后校验文件大小与 SHA256；若当前生效模型不可用，下载完成后自动设为当前。
- **可配置全局快捷键**：默认 `Ctrl+Shift+Space` 启停翻译、`Ctrl+Shift+P` 暂停/继续翻译、`Ctrl+Shift+H` 显隐悬浮窗、`Ctrl+Shift+O` 显隐原文、`Ctrl+Shift+L` 切换点击穿透；可在设置中录制新组合或清除绑定（未绑定即禁用），校验必须包含修饰键且不能重复，保存后提示系统注册失败原因；`?` 打开快捷键帮助。
- **命令面板**：`Ctrl+K` 打开命令面板，键盘搜索并执行页面跳转、启停/暂停会话、切换音频来源、切换点击穿透 / 锁定 / 重置与预设悬浮窗位置、显示/隐藏原文、重新打开使用引导、查看快捷键、跳转设置分区与切换主题；搜索为空时展示「最近使用」；`Ctrl+1/2/3` 直接切换页面。
- **首次使用引导**：首次启动进入三步引导（音频来源 → 引擎就绪 → 完成），可跳过；可从设置或命令面板重新打开。
- **API Key 安全存储**：DeepL / Microsoft / LLM / LibreTranslate / OpenAI 兼容识别的 API Key 存入系统凭据库（Windows 凭据管理器），`settings.json` 中不保存明文密钥。
- **检查与安装更新**：设置页可手动检查更新，显示新版本说明并以进度条下载安装，完成后自动重启；更新包经签名校验，发布流程见「发布与更新」。
- **诊断导出**：一键导出诊断文本包（版本、系统与 WebView2 版本、数据目录、脱敏设置摘要、音频设备、数据库统计与最近日志），经系统保存对话框选择位置。
- **浅色 / 深色 / 跟随系统**：两套完整设计令牌，界面与悬浮窗同步切换。
- **托盘与单实例**：托盘菜单可显示/隐藏悬浮窗、开始/停止翻译、切换点击穿透、锁定/解锁悬浮窗位置、打开主窗口或退出；关闭主窗口的行为可选隐藏到托盘或直接退出，开机自动启动可开关；主窗口可自由缩放（最小 720×480），位置与尺寸会被记忆——启动时沿用上次记住的窗口尺寸并同步回设置，在设置中修改或恢复默认后才按设置调整窗口；最大化/最小化期间保存的尺寸在恢复后生效，显示器工作区不足时只临时缩小窗口而不改写已保存的尺寸偏好；手动拖动的尺寸 300ms 防抖后同步回设置。

## 技术栈

| 层 | 选型 |
|---|---|
| 桌面外壳 | Tauri 2（Windows Mica 窗口效果、透明置顶悬浮窗、托盘、单实例） |
| 后端 | Rust：tokio、serde、reqwest、rusqlite、wasapi、whisper-rs、tray-icon、keyring、log，以及 Tauri 插件（updater、autostart、global-shortcut、window-state、log、dialog、single-instance、notification） |
| 前端 | React 18、TypeScript strict、Vite 7、Tailwind CSS 3.4、Radix UI 原语、framer-motion、lucide-react、sonner、TanStack Query |
| 存储 | `~/.shio/settings.json`（原子写，不含 API Key）、`~/.shio/shio.db`（SQLite WAL）、`~/.shio/models/`、`~/.shio/logs/`；API Key 存于系统凭据库（Windows 凭据管理器） |
| 测试与视觉验证 | Vitest + Testing Library；Playwright（本机 Chrome/Edge）在 1440×900 与 980×680 下浅/深色截图 |

## 界面与设计系统

视觉方向为 **Tide Console（潮汐控制台）**：深色优先的深渊石墨工作面，靠表面层级、柔和投影与青色强调色建立层次；浅色主题为雾白工作面。布局由可折叠侧边栏（展开 208px 显示品牌标记、Shio 字标、带文字标签的导航与底部版本号，折叠 68px 仅图标；会话运行中「实时翻译」旁带呼吸圆点；折叠状态保存在本地 `localStorage`）、48px 玻璃顶栏（右侧仅保留「搜索命令 Ctrl K」入口）与大标题页面组成，页面内用抬升的面板组织内容，而不是满屏发丝分割线。品牌标记是一道墨色单波浪加一条青色字幕短条，与应用图标（`src-tauri/icons/`，瓷白底、墨蓝 `#0f2942` 单波浪与青色 `#0f9e8a` 字幕条）和站点图标 `public/favicon.svg` 同构；页面、设置分区、音频来源与管线阶段的图标由 `src/lib/icons.ts` 统一映射。

设计令牌、组件约定、页面解剖与测试契约见 [`docs/design-system.md`](docs/design-system.md)。

```
┌────┬──────────────────────────────────────────────────┐
│    │                                  搜索命令 Ctrl K │
│ 侧 ├──────────────────────────────────────────────────┤
│ 边 │ 页面标题 / 说明                       主要操作   │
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
    layout/                   AppShell、SidebarRail、TopBar、BrandMark、PageHeader、CommandPalette、ShortcutHelpDialog
    transcript/               TranscriptItem（实时流与历史共用）
    ui/                       button、badge、dialog、input、kbd、label、progress、select、skeleton、slider、switch、tooltip
  assets/
    app-icon.svg              应用图标母版（与 BrandMark 同构）
  features/
    live/                     LivePage、SessionDeck、SessionStats、LevelMeter、SourceControl、SubtitleFeed、usePipeline
    history/                  HistoryPage、useHistory
    settings/                 SettingsPage、useSettings、ModelManager、LanguageSelect、sections/*
    overlay/                  OverlayApp、OverlayCard、useOverlay
    onboarding/               OnboardingDialog（首次使用引导）
  lib/
    api/                      Tauri invoke 封装与事件订阅
    icons.ts / shortcuts.ts / format.ts / providers.ts / navigation.ts / pipeline-status.ts / theme.ts
  types/                      与 Rust serde(camelCase) 对齐的共享类型
  index.css                   设计令牌、基础样式与组件层
src-tauri/src/                Rust 后端（commands / pipeline / providers / audio / storage / domain / tray）
scripts/
  check-versions.mjs          校验 package.json / Cargo.toml / tauri.conf.json 版本号一致
  visual-check.mjs            浅/深色视觉回归截图脚本
.github/workflows/
  release.yml                 标签发布：校验、测试、构建 NSIS 安装包并发布更新清单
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
pnpm check:versions    # 校验三处版本号一致
pnpm build             # tsc --noEmit && vite build
pnpm tauri build       # 生成安装包（Windows NSIS）
```

## 验证

```bash
pnpm check:versions                 # 校验三处版本号一致
pnpm typecheck                      # TypeScript 严格检查
pnpm test:unit                      # Vitest 单元测试
pnpm build                          # 类型检查 + 前端构建
node scripts/visual-check.mjs --no-server --out scripts/.shots   # 需先启动 pnpm dev:renderer
cargo clippy --all-targets -- -D warnings && cargo test   # 在 src-tauri 下运行
```

视觉检查使用本机 Chrome / Edge 与注入的 devMock，分别在浅色、深色下截取实时页、历史页、设置页与悬浮窗；页面异常或控制台错误会让脚本以非零码退出。真实窗口默认 980×680（最小 720×480，主窗口尺寸可在设置中调整），需要在窄屏下单独检查布局。

## 配置与数据

- **设置文件**：`~/.shio/settings.json`。保存时做完整校验（语言码、不透明度 0.2–1.0、字号 14–48、最大行数 1–8、悬浮窗宽 320–2400 / 高 120–1200、主窗口宽 720–2400 / 高 480–1600、分段参数下限、快捷键必须含修饰键且不可重复等），非法设置返回校验错误且不落盘；旧版本设置文件缺少的新字段加载时使用默认值。
- **API Key**：不再写入 `settings.json`。所有 API Key 存入系统凭据库（Windows 凭据管理器，经 Rust `keyring`），`settings.json` 中对应字段保持空字符串；保存设置时写入或更新凭据，恢复默认时清除已存密钥。
- **日志与诊断**：应用日志位于 `~/.shio/logs/shio.log`（轮转保留 1 份、单文件上限 2 MiB）。设置页「导出诊断信息」会经系统保存对话框导出文本包（默认文件名 `shio-diagnostics-YYYYMMDD-HHmmss.txt`）：应用版本、系统与 WebView2 版本、数据目录、脱敏设置摘要（不含 API Key）、音频设备列表、数据库会话 / 字幕总数与最近约 150 行应用日志。
- **历史数据库**：`~/.shio/shio.db`（WAL），`sessions`（含可选 `title`）与 `segments` 两张表，字幕允许 `translated = NULL` 表示翻译失败，界面提供「重试翻译」；应用启动时会收尾上次异常退出留下的未结束会话。
- **本地模型**：`~/.shio/models/ggml-*.bin`，由设置页从官方 HuggingFace 或国内镜像 hf-mirror 下载并显示进度，下载完成后校验文件大小与 SHA256；可在模型列表中设为当前或删除（正在使用的模型不可删除）。若当前配置的模型文件不存在，下载完成会自动设为当前，启动时若模型目录中仅有一个已下载模型也会自动选用，避免就绪检查误报缺模型。
- **会话中修改设置**：悬浮窗外观（透明度、字号、行数、宽高、显示原文、锁定、点击穿透、高对比）、主题与主窗口尺寸保存后立即生效；音频、识别、翻译、分段参数在下一次开始会话时生效，界面会提示。全局快捷键保存后立即重新注册；运行中切换音频来源会经确认对话框结束当前会话并立即开始新会话。手动拖动主窗口边缘调整的尺寸会自动同步到设置（设置页草稿同步新尺寸，不覆盖其他未保存修改）。

## 发布与更新

发布由 GitHub Actions 工作流 [`.github/workflows/release.yml`](.github/workflows/release.yml) 完成：推送 `v*` 标签（如 `v0.1.0`）或手动触发 `workflow_dispatch` 后，在 `windows-latest` 上安装依赖并运行 `pnpm check:versions`、`pnpm typecheck`、`pnpm test:unit`，再用 `tauri-apps/tauri-action@v0` 构建 NSIS 安装包并发布 GitHub Release（草稿）。发布资产包含 NSIS 安装包、更新签名（`.sig`）与 updater 清单 `latest.json`；**草稿发布后**，`https://github.com/OWNER/REPO/releases/latest/download/latest.json` 才可被客户端读取。

### 1. 生成更新签名密钥

```bash
pnpm tauri signer generate -w ~/.shio/keys/shio-updater.key
```

命令生成私钥文件与对应 `.pub` 公钥文件（如 `~/.shio/keys/shio-updater.key.pub`）；生成时设置的密码即私钥密码。私钥与密码不得提交到仓库，只通过 GitHub Actions Secrets 提供给发布流水线。

### 2. 配置更新端点与公钥

编辑 `src-tauri/tauri.conf.json` 的 `plugins.updater`：

- `pubkey`：填入上一步生成的公钥内容。仓库中提交的是**占位公钥**，发版前必须替换，否则客户端无法校验更新签名。
- `endpoints`：设置为 `https://github.com/OWNER/REPO/releases/latest/download/latest.json`，并把 `OWNER/REPO` 替换为真实仓库路径（如 `acme/shio`）。更新端点必须与 Release 所在仓库一致。
- `bundle.createUpdaterArtifacts` 保持 `true`，用于生成更新签名产物（NSIS 安装包的 `.sig` 与 `latest.json`）。

### 3. 配置 GitHub Secrets

在仓库 Settings → Secrets and variables → Actions 中添加：

| Secret | 内容 |
|---|---|
| `TAURI_SIGNING_PRIVATE_KEY` | 私钥文件（`shio-updater.key`）的内容 |
| `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` | 生成密钥时设置的密码（未设置密码则留空） |

`GITHUB_TOKEN` 由 Actions 自动注入，工作流已声明 `permissions: contents: write` 以创建 Release。

### 4. 同步版本号并打标签发布

`package.json`、`src-tauri/Cargo.toml` 与 `src-tauri/tauri.conf.json` 三处版本号必须一致：

```bash
pnpm check:versions
```

发版时同时修改三处版本号并运行上述校验（工作流也会执行），然后推送与版本号对应的标签（如 `v0.1.0`；工作流会在构建前校验标签与 `package.json` 版本一致）：

```bash
git tag v0.1.0
git push origin v0.1.0
```

流水线完成后到 GitHub Releases 检查草稿并点击「Publish release」。客户端在设置页「检查更新」会从 `latest.json` 读取新版本与说明，下载并校验签名安装包，安装完成后自动重启。也可手动运行 `workflow_dispatch` 在默认分支构建，此时按 `tauri.conf.json` 的版本号创建 `v<version>` 标签。

当前工作流只构建 Windows NSIS 安装包（按当前用户安装 currentUser，简体中文 / 英文安装界面；安装包与卸载程序图标由 `bundle.windows.nsis.installerIcon` / `uninstallerIcon` 指向 `icons/icon.ico`；`updaterJsonPreferNsis: true` 让 `latest.json` 优先指向 NSIS 安装包）。`latest.json` 由 `tauri-action` 自动生成并上传；若 GitHub 仓库为私有，`releases/latest/download/latest.json` 无法匿名访问，需要公开仓库或自行部署带鉴权的更新端点。

## 已知限制

- 真实音频采集仅支持 Windows（WASAPI 回环与麦克风）；其他平台返回明确错误，且不支持按应用单独采集音频（只能采集整机系统声音或麦克风）。
- 中间态字幕先显示原文，译文返回后替换；不是流式逐字输出的识别结果。
- 不包含说话人分离与字幕文件时间轴对齐。
- 界面仅提供中文（`zh-CN`）。
- 云服务商需要各自的有效 API Key；LLM 翻译可指向本地 Ollama 等 OpenAI 兼容服务。
- Google 翻译使用非官方免费端点：主端点返回 429/403 时会自动回退到备用免费端点（`clients5.google.com/translate_a/t?client=dict-chrome-ex`）；两者都被限流时提示「请求过于频繁」并建议稍后重试或改用 DeepL / Microsoft / LLM / LibreTranslate（免费端点受 Google 侧限流影响，稳定性不作保证）。
- 自动更新需要发布时配置真实的 updater 端点、公钥与签名私钥；仓库默认的 `OWNER/REPO` 与公钥只是占位值，未替换前更新不会生效。发布流水线当前只产出 Windows NSIS 安装包。

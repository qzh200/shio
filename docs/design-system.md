# Shio 设计系统 — Tide Console

适用于 `src/` 下所有界面（主窗口与悬浮窗）。目标是让界面读起来像当代 Rust 桌面工具（Zed / Warp / Lapce 一类），而不是网页后台或旧版 WinUI 模板：深色优先的石墨工作面、清晰表面层级、克制的青色强调、较大的标题与数字、键盘优先交互。

## 1. 原则

1. **表面层级代替满屏描边**：页面内容放在抬升面板（`.panel`）里，面板内部用更深的嵌入表面（`.panel-inset`）承载表单与数据；只在同一面板内部使用细分隔线。
2. **单一强调色**：潮汐青只用于主操作、焦点、选中态、实时状态与关键数值；不铺渐变背景，不用蓝紫渐变。
3. **玻璃只服务可读性**：顶栏与悬浮窗使用半透明 + 模糊；正文面板保持不透明。
4. **数字是主角**：会话时长、延迟、段数采用 20px 左右的等宽粗体与 `tabular-nums`；标题 20px，正文 13px，说明 11.5–12.5px。
5. **动效轻、短、可关闭**：页面切换 180ms 淡入上移，字幕条目 220ms 入场，状态点呼吸环 1.9s；全部尊重 `prefers-reduced-motion`。
6. **键盘优先**：`Ctrl+1/2/3` 切页，`Ctrl+K` 打开命令面板，方向键 + 回车执行命令，`Esc` 关闭。

## 2. 令牌

令牌定义在 `src/index.css`，Tailwind 映射在 `tailwind.config.ts`。

### 2.1 颜色

| 语义 | 深色 | 浅色 | 用途 |
|---|---|---|---|
| `--canvas` | `#07090c` | `#f1f4f7` | 窗口底色，叠加两处低透明度径向光晕 |
| `--rail` | `#0a0d11` | `#fbfcfd` | 左侧图标栏 |
| `--surface-1` | `#0e1218` | `#ffffff` | `.panel` 内容面板 |
| `--surface-2` | `#141922` | `#f6f8fa` | 嵌入卡片、输入框、统计块 |
| `--surface-3` | `#1b222d` | `#eceff4` | 悬停、工具提示、开关轨道 |
| `--surface-glass` | `rgba(12,16,22,.74)` | `rgba(255,255,255,.78)` | 顶栏 |
| `--text-strong` / `--text-muted` / `--text-faint` | `#eef2f7` / `#8b95a6` / `#5e6878` | `#0b1219` / `#5a6575` / `#8c96a5` | 主文字 / 次要 / 弱提示 |
| `--primary`（HSL） | `164 68% 59%` | `172 87% 33%` | 主操作、选中、实时状态 |
| `--success` / `--warning` / `--destructive` | `152 62% 52%` / `36 92% 60%` / `0 78% 66%` | `152 72% 30%` / `32 88% 40%` / `0 66% 48%` | 状态语义 |
| `--border-subtle` / `--border-strong` | `rgba(255,255,255,.06)` / `.13` | `rgba(12,18,25,.06)` / `.14` | 面板内线 / 控件边框 |

同时保留 HSL 变量（`--background`、`--foreground`、`--card`、`--popover`、`--primary`、`--muted`、`--accent`、`--destructive`、`--success`、`--warning`、`--border`、`--input`、`--ring` 等）供 Tailwind 颜色工具类与测试断言的类名（如悬浮窗状态点的 `bg-success`、`bg-muted-foreground/60`）使用。

### 2.2 形状与阴影

- 圆角：面板 16px（`rounded-2xl` / `.panel`），嵌入卡片 12px（`rounded-xl` / `.panel-inset`），控件与按钮 10px（`rounded-md`），胶囊按钮与徽标全圆。
- 阴影：`--panel-shadow` 组合柔和外阴影与 1px 内高光；主操作按钮带强调色投影 `--accent-glow`。
- 滚动条 10px，轨道透明，滑块 3px 透明边框内缩。

### 2.3 字体与字号

- 无衬线：`"Segoe UI Variable Text", "Segoe UI", "Microsoft YaHei UI", "PingFang SC", system-ui`。
- 等宽：`"Cascadia Code", "Cascadia Mono", ui-monospace, Consolas`，所有时间、延迟、段数、数值使用 `tabular-nums`。
- 规模：页面标题 20px/28px 半粗；区块标题 15px；面板标题 13px；正文 13px；表格/字幕译文 15px 中等；说明 11.5–12px；元信息 10.5–11px。

## 3. 外壳

- `src/components/layout/AppShell.tsx`：`PipelineProvider` 之上组合图标栏、顶栏、页面切换与命令面板；全局监听 `Ctrl+K` 与 `Ctrl+1/2/3`。
- `SidebarRail`（68px）：品牌渐变磁贴、三个导航按钮（`nav[aria-label="主导航"]`，可访问名称为「实时翻译 / 历史记录 / 设置」）、激活态左侧 3px 发光指示条与青色底块、底部命令面板按钮与版本号。
- `TopBar`（48px，`.surface-glass`）：左侧会话状态按钮（相位点 + 阶段 + 运行时长 + 引擎链路），右侧「搜索命令」按钮显示 `Ctrl K` 键帽。
- `PageHeader`：页面标题 + 说明 + 右侧操作，无底边框，由页面呼吸空间与面板隔开。
- `CommandPalette`：Radix Dialog 承载的搜索框 + 分组列表（导航 / 会话 / 界面），支持方向键、回车、悬停选中、过滤与空结果提示；主题命令直接保存设置。

## 4. 页面结构

### 4.1 实时翻译 `features/live`

```
PageHeader
SessionDeck（.panel）
  ├─ 第一行：相位环 + 阶段（唯一 role="status"）+ 引擎链路 | 开始/停止胶囊按钮
  ├─ 第二行：音频输入 标签 + 来源分段 + 设备下拉 + 运行中提示
  └─ 第三行：SessionStats 三宫格 + LevelMeter 48 段波形
错误横幅（role="alert"，可关闭）
SubtitleFeed（.panel，flex-1）
  ├─ 头部：实时字幕 + 条数徽标 + 监听状态
  └─ role="log"：空状态（等待音频）或 TranscriptItem 列表
```

- `SessionStats`：三块等宽数字卡片（字幕段数 / 平均延迟 / 会话时长），testid 分别为 `stat-segments`、`stat-latency`、`stat-duration`；延迟文本必须包含 `NNN ms`（数字与单位间保留空格）。
- `LevelMeter`：`role="meter" aria-label="音频电平"`，`aria-valuenow` 为四舍五入后的百分比；高度随 `Math.sqrt(rms)` 变化，运行时右侧高电平条转琥珀色，停止后归零。
- `TranscriptItem`：`[54–62px | 1fr]` 网格；左列时间戳 `HH:mm:ss` + 延迟小胶囊；右列语言标签（大写）、译文（15px 中等）与原文（12.5px 弱化）；翻译失败时显示「翻译失败」徽标与「翻译未完成，已保留识别原文。」并保留原文。

### 4.2 历史记录 `features/history`

- 顶部：`PageHeader`，有会话时右侧显示「清空历史」（运行中禁用并带 tooltip）。
- 加载：左侧面板与右侧详情骨架屏；错误：面板内 `role="alert"` + 「重试」；空态：`history-empty-icon` + 「还没有历史记录」。
- 主体两栏（`md:grid-cols-[286px_minmax(0,1fr)]`）：左侧会话卡片列表（搜索框、时间、段数、摘要、进行中徽标、悬停显示删除按钮），右侧会话详情（日期、语言对、条数、「导出 Markdown」）与 `TranscriptItem` 时间线。
- 删除与清空均走确认对话框；会话运行中禁止删除当前会话与清空，且确认前再次校验状态。

### 4.3 设置 `features/settings`

- `PageHeader` 右侧：未保存徽标（有改动时）、「恢复默认」、「保存设置」。
- 左栏 `nav[aria-label="设置分区"]` 面板：音频 / 语音识别 / 翻译服务 / 悬浮窗 / 通用，带图标与滚动高亮（scrollspy）。
- 右栏滚动区：运行中提示、保存错误、五个 `<section aria-labelledby>` 分区；每个分区由图标磁贴 + 标题 + 说明 + `.panel` 表单组成。
- 子节：
  - 音频：来源分段（`系统声音` / `麦克风`）+ 设备下拉（缺失设备时显示「原设备不可用，请重新选择」并允许修复）+ 四个滑块。
  - 语音识别：本地 Whisper / OpenAI 兼容分段；本地模式展示模型路径与 `ModelManager`（模型列表 `li[aria-label=模型名称]`、下载进度条、错误重试）；OpenAI 模式展示 Base URL / API Key / 模型；底部「测试识别」与结果/失败提示。
  - 翻译服务：服务商下拉 + 源/目标语言 + 按服务商动态字段（DeepL Pro 开关、Microsoft 区域、LLM Base URL/模型等）；「测试翻译」使用固定英文句子。
  - 悬浮窗：不透明度 / 字号 / 最大行数滑块 + 显示原文 / 点击穿透 / 锁定位置开关 + 「显示/隐藏悬浮窗」。
  - 通用：外观主题分段（`role="group" aria-label="外观主题"`：跟随系统 / 浅色 / 深色）+ 应用信息（版本、数据目录）。

### 4.4 悬浮窗 `features/overlay`

- `OverlayCard` 由 `overlay-frame`、`overlay-card`（`.overlay-surface`，内联 `fontSize` 与 `opacity`）、`overlay-content`（内联 `fontSize`）三层组成。
- 顶栏 `overlay-top-bar`：未锁定时带 `data-tauri-drag-region`；锁定时显示锁图标且不可拖动；包含拖动手柄、状态点（`overlay-status-dot`）、阶段文字、运行时迷你波形、点击穿透提示（`role="img"`）与悬停显示的圆形按钮（开始/停止、主窗口、隐藏）。
- 字幕区按 `maxLines` 显示最近若干条，译文 1em 半粗、原文 0.78em 弱化；空状态显示「等待音频…」；字体与主题实时响应 `settings-changed`。

## 5. 组件约定

- 基础原语位于 `src/components/ui`：`button`（primary / secondary / outline / ghost / destructive；尺寸 sm / md / lg / icon / icon-sm）、`badge`（胶囊）、`dialog`、`input`、`label`、`select`、`slider`、`switch`、`progress`、`tooltip`、`kbd`、`skeleton`。
- 未使用的旧原语（card、tabs、textarea、scroll-area、separator）已删除，不保留兼容导出。
- 表单字段统一模式：`Label htmlFor` + 控件 `id`；分段控件使用 `.segmented` / `.segmented-item` 与 `aria-pressed`；开关同时提供 `id` 与 `aria-label`。
- 共享逻辑：`lib/format.ts`（时间与字节格式）、`lib/providers.ts`（服务商显示名）、`lib/navigation.ts`（页面元数据与快捷键）、`lib/pipeline-status.ts`（相位文案与状态点类名）。
- 错误反馈使用 sonner toast + 页面内 `role="alert"`；按钮执行中使用 `aria-busy` 与旋转图标，禁用态不靠颜色单独表达。

## 6. 测试与视觉契约

- 智能组件测试不得依赖内部类名（除下方明确列出的契约）；页面可访问名称与文案是稳定契约。
- `LivePage`：整页仅一个 `role="status"`；按钮名「开始翻译 / 停止翻译」；运行中来源按钮禁用且 DOM 含「停止后可切换」；`stat-segments` / `stat-latency` / `stat-duration` 存在且数值格式正确；字幕流为 `role="log" aria-label="字幕流"`，条目含 `HH:mm:ss`、`NNN ms`、大写的检测语言码（如 `EN`）、翻译失败徽标。
- `HistoryPage`：空状态 `history-empty-icon` 内含 svg，无「导出 Markdown」「清空历史」；会话按钮以摘要为可访问名称；删除按钮 `删除会话 <日期>`；语言对文本精确为 `English → 简体中文` 这类扁平字符串；确认对话框保留「删除会话」「清空历史记录」「确认删除」「确认清空」「取消」。
- `SettingsPage`：区块用 `role="region"` 名称「翻译服务」「语音识别」；提示原文「会话进行中：悬浮窗外观立即生效，其余设置下次开始会话时生效」；按钮「保存设置」「恢复默认」「测试识别」「测试翻译」「重试」；模型行 `listitem[name=<label>]`；主题组「外观主题」。
- `Overlay`：testid `overlay-frame`、`overlay-card`、`overlay-content`、`overlay-top-bar`、`overlay-status-dot`、`overlay-line-<id>`；状态点类名包含 `bg-muted-foreground/60`、`bg-success` 与运行时的 `motion-safe:animate-pulse`；按钮可访问名称「开始 / 停止 / 主窗口 / 隐藏」。

## 7. 验证流程

1. `pnpm -s typecheck && pnpm -s test:unit`（9 文件 / 70 例）。
2. 启动 `pnpm dev:renderer` 作为受管服务，然后运行 `node scripts/visual-check.mjs --no-server --out scripts/.shots`（1440×900，浅/深色，失败即非零退出）；结束后停止服务。
3. 用 Playwright 在本机 Chrome / Edge 下以 980×680（Tauri 真实窗口尺寸，最小 860）检查浅/深色的实时页（待机与运行）、历史页、设置页、命令面板与悬浮窗；读取截图确认没有溢出、裁切与对比度不足。
4. 最终 `pnpm -s build`。
5. `scripts/.shots/` 是临时截图目录，不提交。

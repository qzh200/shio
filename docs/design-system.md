# Shio 设计系统 — Tide Console

适用于 `src/` 下所有界面（主窗口与悬浮窗）。目标是让界面读起来像当代 Rust 桌面工具（Zed / Warp / Lapce 一类），而不是网页后台或旧版 WinUI 模板：深色优先的石墨工作面、清晰表面层级、克制的青色强调、较大的标题与数字、键盘优先交互。

## 1. 原则

1. **表面层级代替满屏描边**：页面内容放在抬升面板（`.panel`）里，面板内部用更深的嵌入表面（`.panel-inset`）承载表单与数据；只在同一面板内部使用细分隔线。
2. **单一强调色**：潮汐青只用于主操作、焦点、选中态、实时状态与关键数值；不铺渐变背景，不用蓝紫渐变。
3. **玻璃只服务可读性**：顶栏与悬浮窗使用半透明 + 模糊；正文面板保持不透明。
4. **数字是主角**：会话时长、延迟、段数采用 20px 左右的等宽粗体与 `tabular-nums`；标题 20px，正文 13px，说明 11.5–12.5px。
5. **动效轻、短、可关闭**：页面切换 180ms 淡入上移，字幕条目 220ms 入场，状态点呼吸环 1.9s；全部尊重 `prefers-reduced-motion`。
6. **键盘优先**：`Ctrl+1/2/3` 切页，`Ctrl+K` 打开命令面板，方向键 + 回车执行命令，`Esc` 关闭，`?` 打开快捷键帮助；系统级全局快捷键在主窗口隐藏或视频全屏时同样生效，可在设置页「通用」中自定义（默认 `Ctrl+Shift+Space` 启停翻译、`Ctrl+Shift+P` 暂停/继续翻译、`Ctrl+Shift+H` 显隐悬浮窗、`Ctrl+Shift+O` 显隐原文、`Ctrl+Shift+L` 点击穿透；空绑定即禁用）。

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
| `--text-strong` / `--text-muted` / `--text-faint` | `#eef2f7` / `#8b95a6` / `#828d9e` | `#0b1219` / `#5a6575` / `#626c7c` | 主文字 / 次要 / 弱提示（`--text-faint` 对面板底色对比度 ≥ 4.5:1，满足 WCAG AA） |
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

### 2.4 特殊样式类

- `.overlay-contrast-high`：悬浮窗高对比模式。当 `overlay.contrast === "high"` 时附加到 `overlay-card`，使用不透明深色背板 `rgba(4, 6, 10, .94)` 并关闭背景模糊，避免明亮视频背景干扰字幕。
- `.overlay-text`：悬浮窗字幕文本（译文、原文、中间态行）的共享类；在 `.overlay-contrast-high` 下为文字追加描边与多层投影（`text-shadow`）。
- `.virtual-row`：历史长会话字幕行的渲染优化类（`content-visibility: auto`、`contain-intrinsic-size: auto 64px`），离屏行跳过渲染；`TranscriptItem` 根节点统一携带。

## 3. 外壳

- `src/components/layout/AppShell.tsx`：`PipelineProvider` 之上组合图标栏、顶栏、页面切换、命令面板、首次使用引导 `OnboardingDialog` 与快捷键帮助 `ShortcutHelpDialog`；全局监听 `Ctrl+K`、`Ctrl+1/2/3` 与 `?`（`?` 在输入框 / textarea / contentEditable 内或带修饰键时不触发）。`["settings"]` 加载成功且 `general.onboarded === false` 时显示引导对话框，跳过或完成后写入 `onboarded = true`；设置加载失败不显示。
- `SidebarRail`（68px）：品牌渐变磁贴、三个导航按钮（`nav[aria-label="主导航"]`，可访问名称为「实时翻译 / 历史记录 / 设置」）、激活态左侧 3px 发光指示条与青色底块、底部命令面板按钮与版本号。
- `TopBar`（48px，`.surface-glass`）：左侧会话状态按钮（相位点 + 阶段 + 运行时长 + 引擎链路），右侧「搜索命令」按钮显示 `Ctrl K` 键帽。
- `PageHeader`：页面标题 + 说明 + 右侧操作，无底边框，由页面呼吸空间与面板隔开。
- `CommandPalette`：Radix Dialog 承载的搜索框 + 分组列表（最近使用 / 导航 / 会话 / 音频 / 悬浮窗 / 界面 / 设置），支持方向键、回车、悬停选中、过滤与空结果提示；命令覆盖页面跳转、启停会话、暂停/继续翻译（运行中）、切换音频来源、切换点击穿透、锁定/解锁与重置/预设悬浮窗位置（顶部居中 / 底部居中 / 右上角）、显示/隐藏原文、重新打开使用引导、查看快捷键、跳转设置分区（`onNavigate(page, section?)` 联动 `AppShell` 的 `settingsSection`）与切换主题；保存类命令直接持久化并更新 `["settings"]` 缓存。MRU 存于 `localStorage` 键 `shio.palette.mru`（最多 5 个命令 id，最近优先；损坏值按空处理），仅在搜索词为空时作为「最近使用」分组展示，执行命令时更新。
- `OnboardingDialog`：三步首次引导（① 音频来源：来源分段 + 设备选择，修改经 `saveSettings` 保存；② 引擎就绪：`engineReadiness` 状态、「重新检测」与「前往设置」（`aria-label` 为「前往设置：语音识别」/「前往设置：翻译服务」）→ `onNavigate("settings", "asr" | "translation")`；③ 完成：展示当前全局快捷键提示 + 「开始使用」）；提供「上一步」「下一步」「跳过引导」，完成、跳过或关闭均持久化 `general.onboarded = true`。
- `ShortcutHelpDialog`：`?` 打开，分「窗口内」（`Ctrl+K` 命令面板与 `Ctrl+1/2/3` 页面切换）与「全局（任意窗口生效）」两组列出当前全局快捷键（经 `formatAccelerator` 显示键帽，空绑定显示「未绑定」），并提供「在设置中修改」跳转到设置「通用」分区。

## 4. 页面结构

### 4.1 实时翻译 `features/live`

```
PageHeader
SessionDeck（.panel）
  ├─ 第一行：相位环 + 阶段（唯一 role="status"）+ 引擎链路 | 开始 / 暂停 / 继续 / 停止胶囊按钮
  ├─ 第二行：音频输入 标签 + 来源分段 + 设备下拉（运行中可切换，经「切换音频来源」确认对话框结束并重启会话）
  └─ 第三行：SessionStats 三宫格 + LevelMeter 48 段波形 + VAD 阈值线
待机预检提示（data-testid="readiness-issues"，无 role；仅空闲且 engine_readiness.issues 非空时显示，可带「去检查设置」）
错误横幅（role="alert"，可关闭）
SubtitleFeed（.panel，flex-1）
  ├─ 头部：实时字幕 + 条数徽标（不重复展示运行/阶段指示）
  └─ role="log"：空状态（等待音频）、TranscriptItem 列表与末尾的中间态字幕（data-testid="interim-line-<interimId>"，原文 + 「翻译中…」；最终 subtitle 到达后替换）
```

- `engineReadiness` 查询键为 `["engine-readiness", settings]`，运行中不查询；预检卡不得引入新的 `role="status"`（整页仍只有 SessionDeck 阶段一个）。
- `usePipeline` 同时订阅 `subtitle-interim` 事件并暴露 `interims`；按 `sessionId + original` 在最终字幕到达时移除对应中间态，停止/开始时清空；提供 `pause()`、`resume()` 与 `retrySegment(segmentId)`。
- 暂停与继续：运行且未暂停时主操作区出现「暂停」，`phase === "paused"` 时显示「继续翻译」，待机不显示暂停按钮，停止始终可用；阶段文案由 `PHASE_META` 提供「已暂停」。
- 运行中切换音频来源：选择不同来源或设备时弹出确认对话框「切换音频来源」（说明会结束当前会话并开始新会话，按钮「取消」/「确认切换」）；确认后 `stop()` → 用新音频设置 `saveSettings` → `start()`。不再显示「停止后可切换」提示。
- 状态去重：SubtitleFeed 头部只保留「实时字幕」与条数徽标，不再重复运行/阶段指示；SessionDeck 保留唯一的 `role="status"`。

- `SessionStats`：三块等宽数字卡片（字幕段数 / 平均延迟 / 会话时长），testid 分别为 `stat-segments`、`stat-latency`、`stat-duration`；延迟文本必须包含 `NNN ms`（数字与单位间保留空格）。
- `LevelMeter`：`role="meter" aria-label="音频电平"`，`aria-valuenow` 为四舍五入后的百分比；高度随 `Math.sqrt(rms)` 变化，运行时右侧高电平条转琥珀色，停止后归零。新增 `threshold` 属性（RMS，0.001–0.2）：在 `min(100, Math.sqrt(threshold) * 100)%` 高度绘制水平 VAD 阈值线（`data-testid="vad-threshold-line"`，可访问名称「语音检测阈值」），由 SessionDeck 传入 `audio.threshold`。
- `TranscriptItem`：根节点带 `.virtual-row`；`[54–62px | 1fr]` 网格；左列时间戳 `HH:mm:ss` + 延迟小胶囊；右列语言标签（大写）、译文（15px 中等）与原文（12.5px 弱化）；翻译失败时显示「翻译失败」徽标与「翻译未完成，已保留识别原文。」并保留原文；支持可选 `onRetry` / `retrying`，失败条目在提供 `onRetry` 时显示「重试翻译」（重试中 `aria-busy`），成功后原位替换译文。

### 4.2 历史记录 `features/history`

- 顶部：`PageHeader`，有会话时右侧显示「清空历史」（运行中禁用并带 tooltip）。
- 加载：左侧面板与右侧详情骨架屏；错误：面板内 `role="alert"` + 「重试」；空态：`history-empty-icon` + 「还没有历史记录」。
- 主体两栏（`md:grid-cols-[286px_minmax(0,1fr)]`）：左侧会话卡片列表（全文搜索框、今天/昨天/更早分组、标题或时间、段数、摘要、进行中徽标、悬停显示删除按钮；搜索时显示「N 处匹配」徽标与命中片段），右侧会话详情（标题 + 行内重命名、日期、语言对、条数、「复制全部」「导出」、失败筛选分段「全部 / 仅看失败 (n)」）与 `TranscriptItem` 时间线。
- 搜索：输入防抖 250ms，走 `searchHistory(query)`（匹配标题、原文、译文、日期、语言码）；命中段高亮并滚动到第一处命中；清空搜索回到 `listSessions`。
- 导出：「导出」打开格式对话框（Markdown `.md` / SRT `.srt` / WebVTT `.vtt`），确认后调用 `exportSession(id, format)`；导出完成后 toast 保存路径。
- 复制：每条字幕提供「复制字幕」图标按钮（原文 + 译文），头部「复制全部」复制整场字幕；复制失败以 toast 提示。
- 分页：首次加载 `sessionSegments(id, 200, 0)`；返回恰好 200 条时详情面板底部显示「加载更多」，点击按下一 offset 追加并按 segment id 去重，返回少于 200 条时隐藏。运行中轮询刷新已加载范围（`limit` 为已加载条数、`offset 0`）并整体替换。详情字幕行均带 `.virtual-row`。
- 失败重试：翻译失败段（`translated === null`）经 `TranscriptItem` 的 `onRetry` 调用 `retranslateSegment(id)`；每行独立 pending，成功替换详情与搜索命中中的该条并 toast 成功、刷新历史查询，失败 toast 错误。
- 运行中的会话：`useHistory({ live })` 在会话运行时每 1.5s 轮询会话列表、搜索结果与当前已加载范围。
- 删除与清空均走确认对话框；会话运行中禁止删除当前会话与清空，且确认前再次校验状态。

### 4.3 设置 `features/settings`

- `PageHeader` 右侧：未保存徽标（有改动时）、「恢复默认」、「保存设置」。「恢复默认」打开确认对话框「恢复默认设置」（说明会重置 API Key、模型路径、悬浮窗几何与快捷键），只有点击「确认恢复」才调用 `resetSettings`，「取消」仅关闭对话框。
- 左栏 `nav[aria-label="设置分区"]` 面板：音频 / 语音识别 / 翻译服务 / 悬浮窗 / 通用，带图标与滚动高亮（scrollspy）。
- 右栏滚动区：运行中提示、保存错误、「引擎就绪」卡、五个 `<section aria-labelledby>` 分区；每个分区由图标磁贴 + 标题 + 说明 + `.panel` 表单组成。
- 「引擎就绪」卡（非 region，避免与分区重名）：查询 `engineReadiness`，展示语音识别与翻译服务的状态点 + 详情，`issues` 非空时逐条列出，并提供「重新检测」；保存/恢复默认后刷新就绪与模型列表。`focusSection` 属性用于从命令面板直接滚动到指定分区。
- 子节：
  - 音频：来源分段（`系统声音` / `麦克风`）+ 设备下拉（缺失设备时显示「原设备不可用，请重新选择」并允许修复）+ 四个滑块。
  - 语音识别：本地 Whisper / OpenAI 兼容分段；本地模式展示模型路径、模型下载源分段（官方 HuggingFace / 国内镜像 hf-mirror，绑定草稿 `asr.local.downloadSource`）与 `ModelManager`（模型列表 `li[aria-label=模型名称]`、下载进度条、错误重试、下载后校验文件大小与 SHA256、「当前使用」徽标、「设为当前」写入草稿路径、「删除」确认对话框）；OpenAI 模式展示 Base URL / API Key / 模型；底部「测试识别」用当前草稿 `Settings` 调 `testAsr(draft)` 并显示结果/失败提示。
  - 翻译服务：服务商下拉 + 源/目标语言 + 术语表 textarea（`translation.glossary`，占位 `原文 = 译文`，说明用于 LLM 翻译与语音识别提示）+ 按服务商动态字段（DeepL Pro 开关、Microsoft 区域、LLM Base URL/模型等）；「测试翻译」用固定英文句子与当前草稿 `Settings` 调 `testTranslation`。
  - 悬浮窗：不透明度 / 字号 / 最大行数滑块 + 显示原文 / 点击穿透 / 锁定位置开关 + 对比度分段（「标准」/「高对比」，绑定草稿 `overlay.contrast`）+ 位置预设按钮「顶部居中」「底部居中」「右上角」（调用 `setOverlayPreset`，草稿有改动时禁用并提示「保存或撤销修改后调整位置」，成功后更新 `["settings"]` 缓存）+ 「显示/隐藏悬浮窗」。
  - 通用：
    - 外观主题分段（`role="group" aria-label="外观主题"`：跟随系统 / 浅色 / 深色）。
    - 全局快捷键编辑器：按 `GLOBAL_SHORTCUT_ACTIONS` 列出 5 个动作（开始/停止翻译、暂停/继续翻译、显示/隐藏悬浮字幕窗、显示/隐藏原文、切换点击穿透）；每个动作以 `<Kbd>` 键帽显示当前绑定（空绑定显示「未绑定」），支持录制下一组按键（`acceleratorFromEvent`，`Esc` 取消录制）与 Backspace/Delete 或「清除」解绑（写入空字符串）；`validateShortcuts` 错误内联展示；通过 `shortcutStatus()` 查询系统注册结果，`registered === false && error !== null` 的条目汇总到 `role="alert"` 警告块「部分全局快捷键未生效」，逐条显示 `<accelerator> — <error>（可能被其他程序占用）`，保存或恢复默认后刷新该查询。
    - 关闭行为分段（`tray` 最小化到托盘 / `quit` 退出程序）与「开机自动启动」开关（`launchAtLogin`）。
    - 「重新打开使用引导」按钮：用已保存设置立即写入 `general.onboarded = false` 并更新 `["settings"]` 缓存，触发 `OnboardingDialog`。
    - 更新分区：当前版本与「检查更新」（`checkUpdate()`：`null` → toast「已是最新版本」；有更新时内联展示新版本、日期与说明，并提供「立即更新」调用 `installUpdate()`，经 `onUpdateProgress` 显示下载进度，提示「更新完成后应用会自动重启」，错误 toast）。
    - 诊断分区：「导出诊断信息」按钮（`exportDiagnostics()`，toast 保存路径或取消）。
    - 应用信息：版本、数据目录与「打开数据目录」。

### 4.4 悬浮窗 `features/overlay`

- `OverlayCard` 由 `overlay-frame`、`overlay-card`（`.overlay-surface`，内联 `fontSize` 与 `opacity`）、`overlay-content`（内联 `fontSize`）三层组成。`settings.overlay.contrast === "high"` 时 `overlay-card` 附加 `overlay-contrast-high`；字幕文本元素（译文、原文、中间态行）统一附加 `overlay-text`。
- 顶栏 `overlay-top-bar`：未锁定时带 `data-tauri-drag-region`；锁定时显示锁图标且不可拖动；包含拖动手柄、状态点（`overlay-status-dot`）、阶段文字（来自 `PHASE_META`，含「已暂停」）、运行时迷你波形、点击穿透提示（`role="img"`）与圆形按钮（开始/停止、显示/隐藏原文、主窗口、隐藏）。显示/隐藏原文按钮使用 Eye / EyeOff 图标，`aria-label` 为「隐藏原文」或「显示原文」，调用 `toggleOverlayShowOriginal()`，状态经 `settings-changed` 回流。顶栏默认隐藏，悬停悬浮窗或键盘聚焦时显示（按钮始终可聚焦可点击）。
- 字幕区按 `maxLines` 显示最近若干条，译文 1em 半粗、原文 0.78em 弱化；当前句加粗保持不透明，较早句子弱化（`opacity-60`）；识别完成等待译文期间显示中间态行（`overlay-interim`：原文 + 「翻译中…」）；空状态显示「等待音频…」；字体、对比度与主题实时响应 `settings-changed`。
- 位置预设：`set_overlay_preset("top-center" | "bottom-center" | "top-right")` 将悬浮窗在当前显示器的可用工作区内定位（距边缘 24px），持久化并应用，随后广播 `settings-changed`。
- 运行中 15 秒没有新的字幕活动时，`overlay-frame` 标记 `data-idle="true"` 并淡化（`opacity-60 hover:opacity-100`），有新活动或停止后恢复；`overlay-card` 的内联 `fontSize` / `opacity` 契约不变。
- 后端在 `WindowEvent::Moved` 时记忆悬浮窗位置（300ms 防抖写入，不广播 `settings-changed`），保存设置时合并窗口实时位置与尺寸，并按显示器可用区域夹取位置。

## 5. 组件约定

- 基础原语位于 `src/components/ui`：`button`（primary / secondary / outline / ghost / destructive；尺寸 sm / md / lg / icon / icon-sm）、`badge`（胶囊）、`dialog`、`input`、`label`、`select`、`slider`、`switch`、`progress`、`tooltip`、`kbd`、`skeleton`。
- 未使用的旧原语（card、tabs、textarea、scroll-area、separator）已删除，不保留兼容导出。
- 表单字段统一模式：`Label htmlFor` + 控件 `id`；分段控件使用 `.segmented` / `.segmented-item` 与 `aria-pressed`；开关同时提供 `id` 与 `aria-label`。
- 共享逻辑：`lib/format.ts`（时间与字节格式）、`lib/providers.ts`（服务商显示名）、`lib/navigation.ts`（页面元数据与快捷键）、`lib/pipeline-status.ts`（相位文案与状态点类名，含 `paused`）、`lib/shortcuts.ts`（全局快捷键动作清单 `GLOBAL_SHORTCUT_ACTIONS`、键帽格式化 `formatAccelerator`、校验 `validateShortcuts` 与按键录制 `acceleratorFromEvent`）。
- 确认与引导对话框统一用 `Dialog` 承载：恢复默认、删除会话、清空历史、切换音频来源、首次使用引导、快捷键帮助。
- 错误反馈使用 sonner toast + 页面内 `role="alert"`；按钮执行中使用 `aria-busy` 与旋转图标，禁用态不靠颜色单独表达。

## 6. 测试与视觉契约

- 智能组件测试不得依赖内部类名（除下方明确列出的契约）；页面可访问名称与文案是稳定契约。
- `LivePage`：整页仅一个 `role="status"`（SubtitleFeed 头部不重复阶段/运行指示）；按钮名「开始翻译 / 停止翻译」，运行中显示「暂停」、暂停中显示「继续翻译」，待机无暂停按钮；运行中切换来源或设备弹出「切换音频来源」确认对话框（「取消」/「确认切换」），确认后结束当前会话、保存设置并开始新会话，DOM 不再出现「停止后可切换」；`stat-segments` / `stat-latency` / `stat-duration` 存在且数值格式正确；`LevelMeter` 的 `vad-threshold-line` 带可访问名称「语音检测阈值」；字幕流为 `role="log" aria-label="字幕流"`，条目含 `HH:mm:ss`、`NNN ms`、大写的检测语言码（如 `EN`）、翻译失败徽标与「重试翻译」按钮；中间态字幕 `interim-line-<interimId>` 位于字幕流内并在最终字幕到达后移除；就绪预检 `readiness-issues` 不带 `role="status"` / `role="alert"`，仅在待机且有问题时出现。
- `HistoryPage`：空状态 `history-empty-icon` 内含 svg，无「导出」与「清空历史」；会话按钮以标题或时间为可访问名称（未命名时日期，默认压缩）——测试按 `会话按钮` 的可访问名称约定；删除按钮 `删除会话 <日期>`；语言对文本精确为 `English → 简体中文` 这类扁平字符串；确认对话框保留「删除会话」「清空历史记录」「确认删除」「确认清空」「取消」；导出对话框「导出会话」/ 格式选项 /「导出」，重命名「重命名会话」/「会话标题」，复制「复制全部」「复制字幕」，失败筛选「全部」「仅看失败 (n)」；分页「加载更多」仅在满页时出现并追加下一页；失败行提供「重试翻译」并原位替换译文；详情字幕行带 `virtual-row` 类。
- `SettingsPage`：区块用 `role="region"` 名称「翻译服务」「语音识别」；提示原文「会话进行中：悬浮窗外观立即生效，其余设置下次开始会话时生效」；按钮「保存设置」「恢复默认」「测试识别」「测试翻译」「重试」「重新检测」「设为当前 <label>」「删除 <label>」「打开数据目录」「重新打开使用引导」「检查更新」「立即更新」「导出诊断信息」「确认恢复」「清除」；模型行 `listitem[name=<label>]`；主题组「外观主题」；「引擎就绪」卡不是 region；「恢复默认」先打开「恢复默认设置」确认对话框，取消不调用重置；快捷键编辑显示「未绑定」/ 键帽，注册失败时 `role="alert"` 块含「部分全局快捷键未生效」与逐条 `<accelerator> — <error>`；关闭行为分段（最小化到托盘 / 退出程序）、「开机自动启动」开关、悬浮窗对比度分段（标准 / 高对比）与位置预设按钮（「顶部居中」「底部居中」「右上角」）、术语表 textarea 与模型下载源分段（官方 HuggingFace / 国内镜像 hf-mirror）；「测试识别」「测试翻译」传递当前草稿设置。
- `Overlay`：testid `overlay-frame`、`overlay-card`、`overlay-content`、`overlay-top-bar`、`overlay-status-dot`、`overlay-line-<id>`、`overlay-interim`；状态点类名包含 `bg-muted-foreground/60`、`bg-success` 与运行时的 `motion-safe:animate-pulse`；按钮可访问名称「开始 / 停止 / 主窗口 / 隐藏 / 隐藏原文（或显示原文）」；高对比设置下 `overlay-card` 带 `overlay-contrast-high`，字幕文本元素带 `overlay-text`；当前句保持不透明、较早句 `opacity-60`；顶栏默认 `opacity-0`，悬浮窗悬停/聚焦后显示；空闲 15 秒后 `overlay-frame` 带 `data-idle="true"`；暂停阶段显示来自 `PHASE_META` 的「已暂停」。
- 引导、快捷键帮助与命令面板：`["settings"]` 已加载且 `general.onboarded === false` 时显示 `OnboardingDialog`（步骤按钮「上一步」「下一步」，提供「跳过引导」「开始使用」「重新检测」「前往设置」且可访问名称为「前往设置：语音识别 / 翻译服务」）；`?` 打开 `ShortcutHelpDialog`（「窗口内」列出 `Ctrl+K` 与 `Ctrl+1/2/3`，「全局（任意窗口生效）」列出当前全局快捷键，空绑定显示「未绑定」，含「在设置中修改」）；命令面板含「暂停翻译 / 继续翻译」「显示原文 / 隐藏原文」「悬浮窗位置：顶部居中 / 底部居中 / 右上角」「重新打开使用引导」「查看快捷键」，`shio.palette.mru` 保存最多 5 条最近命令并在空搜索时显示「最近使用」。

## 7. 验证流程

1. `pnpm -s check:versions && pnpm -s typecheck && pnpm -s test:unit`。
2. 启动 `pnpm dev:renderer` 作为受管服务，然后运行 `node scripts/visual-check.mjs --no-server --out scripts/.shots`（1440×900，浅/深色，失败即非零退出）；结束后停止服务。
3. 用 Playwright 在本机 Chrome / Edge 下以 980×680（Tauri 真实窗口尺寸，最小 860）检查浅/深色的实时页（待机与运行）、历史页、设置页、命令面板与悬浮窗；读取截图确认没有溢出、裁切与对比度不足。
4. 最终 `pnpm -s build`。
5. 后端：`cargo test`、`cargo clippy --all-targets -- -D warnings`、`cargo fmt --check`（在 `src-tauri` 下）。
6. `scripts/.shots/` 是临时截图目录，不提交。

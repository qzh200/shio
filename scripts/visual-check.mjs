#!/usr/bin/env node
// 可复用的视觉检查脚本：用本机 Chrome/Edge（playwright-core，无需下载浏览器）
// 打开 Vite 开发服务器（devMock 提供数据），分别在浅色/深色主题下截图
// 实时页、设置页、历史页与悬浮字幕窗，任何页面错误或控制台错误都会使脚本失败。
//
// 用法：
//   node scripts/visual-check.mjs [--out docs/screenshots] [--base http://localhost:1420]
//                                 [--chrome <path>] [--no-server]
// 临时对比时可输出到 scripts/.shots/（已加入 .gitignore）。

import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function parseArgs(argv) {
  const options = { out: "docs/screenshots", base: "http://localhost:1420", chrome: "", server: true };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--out") options.out = argv[++i];
    else if (arg === "--base") options.base = argv[++i].replace(/\/$/, "");
    else if (arg === "--chrome") options.chrome = argv[++i];
    else if (arg === "--no-server") options.server = false;
    else throw new Error(`未知参数：${arg}`);
  }
  return options;
}

function findChrome(explicit) {
  const candidates = [
    explicit,
    process.env.CHROME_PATH,
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
    "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  ].filter(Boolean);
  const found = candidates.find((candidate) => existsSync(candidate));
  if (!found) throw new Error("未找到 Chrome/Edge，请用 --chrome 或 CHROME_PATH 指定可执行文件");
  return found;
}

async function serverReady(base) {
  try {
    const response = await fetch(base, { signal: AbortSignal.timeout(1500) });
    return response.ok;
  } catch {
    return false;
  }
}

async function waitForServer(base, timeoutMs = 60_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await serverReady(base)) return;
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  throw new Error(`等待开发服务器超时：${base}`);
}

function startDevServer() {
  const isWindows = process.platform === "win32";
  const child = spawn(isWindows ? "pnpm dev:renderer" : "pnpm", ["dev:renderer"], {
    cwd: ROOT,
    stdio: "ignore",
    shell: isWindows,
  });
  const stop = () => {
    if (child.exitCode !== null) return;
    if (isWindows) {
      spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" });
    } else {
      child.kill("SIGTERM");
    }
  };
  return { child, stop };
}

function watchPage(page, label, errors) {
  page.on("pageerror", (error) => errors.push(`[${label}] pageerror: ${error.message}`));
  page.on("console", (message) => {
    if (message.type() !== "error") return;
    // 浏览器自动请求 /favicon.ico 的 404 与页面本身无关。
    const url = message.location().url ?? "";
    if (url.endsWith("/favicon.ico")) return;
    errors.push(`[${label}] console: ${message.text()} (${url})`);
  });
}

async function capture(page, outDir, name) {
  const file = path.join(outDir, `${name}.png`);
  await page.screenshot({ path: file, animations: "disabled" });
  console.log(`saved ${path.relative(ROOT, file)}`);
}

// 透明悬浮窗在浏览器里没有桌面背景，注入一层模拟桌面壁纸以便检查玻璃层次与可读性。
async function addDesktopBackdrop(page, theme) {
  const gradient =
    theme === "dark"
      ? "radial-gradient(55% 70% at 15% 15%, #1e3a5f 0%, transparent 65%), radial-gradient(50% 60% at 85% 80%, #4c1d4f 0%, transparent 65%), linear-gradient(135deg, #0f172a, #1e293b 55%, #312e81)"
      : "radial-gradient(55% 70% at 15% 15%, #99f6e4 0%, transparent 65%), radial-gradient(50% 60% at 85% 80%, #fbcfe8 0%, transparent 65%), linear-gradient(135deg, #e0f2fe, #f1f5f9 55%, #ede9fe)";
  await page.addStyleTag({
    content: `html { background: ${gradient} !important; background-attachment: fixed !important; } body { background: transparent !important; }`,
  });
}

async function waitForText(page, text, timeout = 10_000) {
  await page.getByText(text, { exact: false }).first().waitFor({ state: "visible", timeout });
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const outDir = path.resolve(ROOT, options.out);
  await mkdir(outDir, { recursive: true });

  let server = null;
  if (options.server && !(await serverReady(options.base))) {
    server = startDevServer();
    await waitForServer(options.base);
  }

  const browser = await chromium.launch({
    executablePath: findChrome(options.chrome),
    headless: true,
    args: ["--hide-scrollbars", "--force-color-profile=srgb"],
  });
  const errors = [];
  const cleanup = async () => {
    await browser.close().catch(() => {});
    server?.stop();
  };

  try {
    for (const theme of ["light", "dark"]) {
      const context = await browser.newContext({
        viewport: { width: 1440, height: 900 },
        deviceScaleFactor: 1,
        colorScheme: theme,
        reducedMotion: "reduce",
        locale: "zh-CN",
      });
      const page = await context.newPage();
      watchPage(page, `main-${theme}`, errors);

      await page.goto(`${options.base}/`, { waitUntil: "networkidle" });
      await waitForText(page, "实时翻译");
      await page.waitForTimeout(400);

      const nav = page.getByRole("navigation", { name: "主导航" });
      if (theme === "light") {
        // 浅色：待机空状态。
        await capture(page, outDir, "live-light");
      } else {
        // 深色：启动会话，等待字幕流与统计更新，检查动态态。
        await page.getByRole("button", { name: "开始翻译" }).click();
        await waitForText(page, "欢迎回到现场演示。", 8_000);
        await waitForText(page, "让我们听听系统如何实时捕获音频。", 8_000);
        await page.waitForTimeout(300);
        // 悬停主按钮检查按压/悬停反馈不会引起布局位移。
        await page.getByRole("button", { name: "停止翻译" }).hover();
        await capture(page, outDir, "live-dark");
        await page.getByRole("button", { name: "停止翻译" }).click();
        await page.getByRole("button", { name: "开始翻译" }).waitFor({ state: "visible" });
      }

      await nav.getByRole("button", { name: "设置" }).click();
      await waitForText(page, "设置");
      await page.waitForTimeout(500);
      await capture(page, outDir, `settings-${theme}`);

      await nav.getByRole("button", { name: "历史记录" }).click();
      await waitForText(page, "会话列表");
      await page.waitForTimeout(500);
      await capture(page, outDir, `history-${theme}`);
      await context.close();

      const overlayContext = await browser.newContext({
        viewport: { width: 800, height: 300 },
        deviceScaleFactor: 1,
        colorScheme: theme,
        reducedMotion: "reduce",
        locale: "zh-CN",
      });
      const overlay = await overlayContext.newPage();
      watchPage(overlay, `overlay-${theme}`, errors);
      await overlay.goto(`${options.base}/?window=overlay`, { waitUntil: "networkidle" });
      await overlay.getByTestId("overlay-root").waitFor({ state: "visible" });
      await addDesktopBackdrop(overlay, theme);
      await overlay.getByRole("button", { name: "开始", exact: true }).click();
      await waitForText(overlay, "欢迎回到现场演示。", 8_000);
      await waitForText(overlay, "译文将显示在悬浮字幕窗口中。", 8_000);
      await overlay.waitForTimeout(400);
      await capture(overlay, outDir, `overlay-${theme}`);
      await overlayContext.close();
    }
  } finally {
    await cleanup();
  }

  if (errors.length > 0) {
    console.error(`发现 ${errors.length} 个页面/控制台错误：`);
    for (const error of errors) console.error(`  ${error}`);
    process.exitCode = 1;
    return;
  }
  console.log("视觉检查截图完成，无页面错误。");
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

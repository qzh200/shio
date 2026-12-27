// 发布前自检：确认 updater 端点 / 公钥 / 签名密钥不再是占位配置。
// 用法：pnpm check:release（只报告）；CI 发布步骤可传 --strict 让占位配置直接失败。
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const strict = process.argv.includes("--strict");
const root = resolve(import.meta.dirname, "..");
const config = JSON.parse(readFileSync(resolve(root, "src-tauri/tauri.conf.json"), "utf8"));
const updater = config?.plugins?.updater ?? {};
const endpoints = Array.isArray(updater.endpoints) ? updater.endpoints : [];
const pubkey = typeof updater.pubkey === "string" ? updater.pubkey : "";
const problems = [];

if (endpoints.length === 0) {
  problems.push("plugins.updater.endpoints 为空：需要指向真实仓库的 latest.json 地址");
} else if (endpoints.some((endpoint) => /OWNER\/REPO/i.test(endpoint))) {
  problems.push(`plugins.updater.endpoints 仍是占位地址：${endpoints.join(", ")}`);
}
if (pubkey.trim().length === 0) {
  problems.push("plugins.updater.pubkey 为空：需要用 `pnpm tauri signer generate` 生成的公钥替换");
} else if (pubkey.includes("dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IDY1NDEyQzYyOTlDMjlBOUYK")) {
  problems.push("plugins.updater.pubkey 仍是仓库自带的占位公钥");
}
if (!process.env.TAURI_SIGNING_PRIVATE_KEY) {
  problems.push("未设置 TAURI_SIGNING_PRIVATE_KEY：CI 发布与本地 updater 签名需要私钥内容或私钥文件路径");
}
if (config?.bundle?.windows?.signCommand == null) {
  problems.push("未配置 Windows 代码签名（可选）：bundle.windows.signCommand 为空，安装包与 exe 不会带可信签名");
}

if (problems.length === 0) {
  console.log("发布配置检查通过：updater 端点、公钥与签名密钥均已配置。");
  process.exit(0);
}
for (const problem of problems) {
  console.log(`- ${problem}`);
}
if (strict) {
  console.error("发布配置检查失败（--strict）。");
  process.exit(1);
}
console.log("提示：以上为发布前需人工确认的配置项，详见 docs/RELEASE.md。");

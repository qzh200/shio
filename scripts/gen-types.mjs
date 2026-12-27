// 从 Rust 类型生成前端 TypeScript 绑定（ts-rs）。`--check` 校验生成结果与已提交文件一致（CI 使用）。
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = resolve(root, "src/types/generated");
// cwd 必须是 src-tauri，才能读取 src-tauri/.cargo/config.toml（TS_RS_*、SQLCipher 与 sherpa 环境）。
// `--no-default-features` 供 CI 使用：不依赖 Vulkan SDK 也能运行导出测试。
const cargoArgs = ["test", "--lib"];
if (process.argv.includes("--no-default-features")) cargoArgs.push("--no-default-features");
cargoArgs.push("export_bindings");
execFileSync("cargo", cargoArgs, { cwd: join(root, "src-tauri"), stdio: "inherit" });
if (!existsSync(outDir)) {
  console.error(`类型生成目录不存在：${outDir}`);
  process.exit(1);
}
const names = readdirSync(outDir).filter((file) => file.endsWith(".ts") && file !== "index.ts");
if (names.length === 0) {
  console.error("没有生成任何 TypeScript 类型，请检查 ts-rs 导出测试。");
  process.exit(1);
}
if (!existsSync(join(outDir, "index.ts"))) {
  console.error("缺少桶文件 src/types/generated/index.ts（应由 export_bindings 测试生成）。");
  process.exit(1);
}
console.log(`已生成 ${names.length} 个 TypeScript 类型到 src/types/generated/`);
if (process.argv.includes("--check")) {
  // 用内容 diff 而非 git status：Windows 上 core.autocrlf 会让未改内容的文件也显示为已修改。
  const diff = execFileSync("git", ["diff", "HEAD", "--name-only", "--", "src/types/generated"], { cwd: root, encoding: "utf8" }).trim();
  const untracked = execFileSync("git", ["ls-files", "--others", "--exclude-standard", "--", "src/types/generated"], { cwd: root, encoding: "utf8" }).trim();
  const changed = [diff, untracked].filter(Boolean).join("\n");
  if (changed.length > 0) {
    console.error("生成类型与 Rust 定义不一致，请运行 `pnpm types:gen` 并提交 src/types/generated：\n" + changed);
    process.exit(1);
  }
  console.log("生成类型与仓库内容一致。");
}

// 下载 sherpa-onnx 官方 win-x64 静态 MD 运行库到 src-tauri/vendor/sherpa/lib。
// crates.io 默认静态库为 /MT，与 Rust / whisper.cpp 的 /MD 运行库冲突；改用 MD 版本。
import { spawnSync } from "node:child_process";
import { createWriteStream, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const vendorDir = join(root, "src-tauri", "vendor", "sherpa");
const libDir = join(vendorDir, "lib");
const marker = join(libDir, "sherpa-onnx-c-api.lib");
if (existsSync(marker)) process.exit(0);

const cargo = readFileSync(join(root, "src-tauri", "Cargo.toml"), "utf8");
const version = cargo.match(/sherpa-onnx\s*=\s*"([^"]+)"/)?.[1];
if (!version) {
  console.error("无法从 src-tauri/Cargo.toml 读取 sherpa-onnx 版本");
  process.exit(1);
}
const archive = `sherpa-onnx-v${version}-win-x64-static-MD-Release-lib.tar.bz2`;
const url = `https://github.com/k2-fsa/sherpa-onnx/releases/download/v${version}/${archive}`;
const tmpDir = join(vendorDir, ".download");
rmSync(tmpDir, { recursive: true, force: true });
mkdirSync(tmpDir, { recursive: true });
const archivePath = join(tmpDir, archive);
console.log(`下载 sherpa-onnx ${version} 运行库（约 100 MB）…`);
const response = await fetch(url);
if (!response.ok || !response.body) {
  console.error(`下载失败：HTTP ${response.status} ${url}`);
  process.exit(1);
}
await pipeline(Readable.fromWeb(response.body), createWriteStream(archivePath));
const extracted = spawnSync("tar", ["-xjf", archivePath, "-C", tmpDir], { stdio: "inherit" });
if (extracted.status !== 0) {
  console.error("解压失败：需要系统 tar（支持 bzip2）");
  process.exit(1);
}
const dir = readdirSync(tmpDir).find((name) => name.startsWith("sherpa-onnx-"));
if (!dir) {
  console.error("压缩包结构异常");
  process.exit(1);
}
rmSync(libDir, { recursive: true, force: true });
mkdirSync(libDir, { recursive: true });
for (const file of readdirSync(join(tmpDir, dir, "lib"))) {
  renameSync(join(tmpDir, dir, "lib", file), join(libDir, file));
}
rmSync(tmpDir, { recursive: true, force: true });
writeFileSync(marker, "");
console.log(`已安装 sherpa-onnx 运行库：${libDir}`);

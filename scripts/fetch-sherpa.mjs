// 下载 sherpa-onnx 官方 win-x64 静态 MD 运行库到 src-tauri/vendor/sherpa/lib（crates.io 默认 /MT 与 /MD 冲突）。
import { spawnSync } from "node:child_process";
import { createWriteStream, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync } from "node:fs";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const vendorDir = join(root, "src-tauri", "vendor", "sherpa");
const libDir = join(vendorDir, "lib");
const version = readFileSync(join(root, "src-tauri", "Cargo.toml"), "utf8").match(/sherpa-onnx\s*=\s*"([^"]+)"/)?.[1];
if (!version) {
  console.error("无法从 src-tauri/Cargo.toml 读取 sherpa-onnx 版本");
  process.exit(1);
}
const apiLib = "sherpa-onnx-c-api.lib";
function hasApiLib(dir) {
  const file = statSync(join(dir, apiLib), { throwIfNoEntry: false });
  return file?.isFile() && file.size > 0;
}
if (hasApiLib(libDir)) process.exit(0);
const archive = `sherpa-onnx-v${version}-win-x64-static-MD-Release-lib.tar.bz2`;
const tmpDir = join(vendorDir, ".download");
rmSync(tmpDir, { recursive: true, force: true });
mkdirSync(tmpDir, { recursive: true });
const archivePath = join(tmpDir, archive);
console.log(`下载 sherpa-onnx ${version} 运行库（约 100 MB）…`);
const response = await fetch(`https://github.com/k2-fsa/sherpa-onnx/releases/download/v${version}/${archive}`);
if (!response.ok || !response.body) {
  console.error(`下载失败：HTTP ${response.status} ${archive}`);
  process.exit(1);
}
await pipeline(Readable.fromWeb(response.body), createWriteStream(archivePath));
if (spawnSync("tar", ["-xjf", archivePath, "-C", tmpDir], { stdio: "inherit" }).status !== 0) {
  console.error("解压失败：需要系统 tar（支持 bzip2）");
  process.exit(1);
}
const dir = readdirSync(tmpDir, { withFileTypes: true }).find(
  (entry) => entry.isDirectory() && entry.name.startsWith("sherpa-onnx-"),
);
if (!dir || !hasApiLib(join(tmpDir, dir.name, "lib"))) {
  console.error("压缩包结构异常或 sherpa-onnx-c-api.lib 为空");
  process.exit(1);
}
rmSync(libDir, { recursive: true, force: true });
renameSync(join(tmpDir, dir.name, "lib"), libDir);
rmSync(tmpDir, { recursive: true, force: true });
console.log(`已安装 sherpa-onnx 运行库：${libDir}`);

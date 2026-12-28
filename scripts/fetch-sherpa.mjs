// 下载 sherpa-onnx 官方 win-x64 CPU 共享运行库到 src-tauri/vendor/sherpa/lib（无 CUDA 依赖，约 8 MB 归档）。
import { spawnSync } from "node:child_process";
import { createWriteStream, existsSync, mkdirSync, openSync, closeSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const vendorDir = join(root, "src-tauri", "vendor", "sherpa");
const libDir = join(vendorDir, "lib");
const version = readFileSync(join(root, "src-tauri", "Cargo.toml"), "utf8").match(/sherpa-onnx\s*=\s*\{[^}]*version\s*=\s*"([^"]+)"/)?.[1];
if (!version) {
  console.error("无法从 src-tauri/Cargo.toml 读取 sherpa-onnx 版本");
  process.exit(1);
}
const archive = `sherpa-onnx-v${version}-win-x64-shared-MD-Release-lib.tar.bz2`;
const stem = archive.replace(/\.tar\.bz2$/, "");
const members = [
  "onnxruntime.dll",
  "onnxruntime.lib",
  "onnxruntime_providers_shared.dll",
  "sherpa-onnx-c-api.dll",
  "sherpa-onnx-c-api.lib",
];
const hasAll = () =>
  existsSync(libDir) &&
  readdirSync(libDir).length === members.length &&
  members.every((name) => statSync(join(libDir, name), { throwIfNoEntry: false })?.size > 0);
if (hasAll()) process.exit(0);

const tmpDir = join(vendorDir, ".download");
rmSync(tmpDir, { recursive: true, force: true });
mkdirSync(tmpDir, { recursive: true });
const archivePath = join(tmpDir, archive);
console.log(`下载 sherpa-onnx ${version} CPU 运行库（约 8 MB）…`);
const response = await fetch(`https://github.com/k2-fsa/sherpa-onnx/releases/download/v${version}/${archive}`);
if (!response.ok || !response.body) {
  console.error(`下载失败：HTTP ${response.status} ${archive}`);
  process.exit(1);
}
await pipeline(Readable.fromWeb(response.body), createWriteStream(archivePath));

const extractMember = (member, outPath) => {
  const fd = openSync(outPath, "w");
  const result = spawnSync("tar", ["-xjf", archivePath, "-O", `${stem}/lib/${member}`], { stdio: ["ignore", fd, "inherit"] });
  closeSync(fd);
  if (result.status !== 0 || !statSync(outPath, { throwIfNoEntry: false })?.size) {
    console.error(`解压失败：${member}`);
    process.exit(1);
  }
};

rmSync(libDir, { recursive: true, force: true });
mkdirSync(libDir, { recursive: true });
for (const member of members) extractMember(member, join(libDir, member));
rmSync(tmpDir, { recursive: true, force: true });
if (!hasAll()) {
  console.error("安装的 sherpa-onnx 运行库不完整");
  process.exit(1);
}
console.log(`已安装 sherpa-onnx CPU 运行库：${libDir}`);

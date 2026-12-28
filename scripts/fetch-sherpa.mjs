// 下载 sherpa-onnx 官方 win-x64 CUDA 共享运行库到 src-tauri/vendor/sherpa/lib（含 GPU 推理支持）。
// 归档里没有链接用的 onnxruntime.lib，从 scripts/sherpa/onnxruntime.lib 复制（4 个 C API 导出）。
import { spawnSync } from "node:child_process";
import { createWriteStream, mkdirSync, openSync, closeSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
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
const archive = `sherpa-onnx-v${version}-cuda-12.x-cudnn-9.x-onnxruntime1.28.2-win-x64-cuda.tar.bz2`;
const stem = archive.replace(/\.tar\.bz2$/, "");
const members = [
  "onnxruntime.dll",
  "onnxruntime_providers_cuda.dll",
  "onnxruntime_providers_shared.dll",
  "sherpa-onnx-c-api.dll",
  "sherpa-onnx-c-api.lib",
];
const required = [...members, "onnxruntime.lib"];
const hasAll = () => required.every((name) => statSync(join(libDir, name), { throwIfNoEntry: false })?.size > 0);
if (hasAll()) process.exit(0);

const tmpDir = join(vendorDir, ".download");
rmSync(tmpDir, { recursive: true, force: true });
mkdirSync(tmpDir, { recursive: true });
const archivePath = join(tmpDir, archive);
console.log(`下载 sherpa-onnx ${version} CUDA 运行库（约 600 MB）…`);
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
// 链接用的 onnxruntime 导入库（LIBRARY onnxruntime.dll，4 个 C API 导出）。
writeFileSync(join(libDir, "onnxruntime.lib"), readFileSync(join(root, "scripts", "sherpa", "onnxruntime.lib")));
rmSync(tmpDir, { recursive: true, force: true });
if (!hasAll() || readdirSync(libDir).length !== required.length) {
  console.error("安装的 sherpa-onnx 运行库不完整");
  process.exit(1);
}
console.log(`已安装 sherpa-onnx CUDA 运行库：${libDir}`);

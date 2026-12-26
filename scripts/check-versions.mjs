#!/usr/bin/env node
// 校验 package.json、src-tauri/Cargo.toml 与 src-tauri/tauri.conf.json 的版本号一致。
import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function fail(message) {
  console.error(`check-versions: ${message}`);
  process.exit(1);
}

async function readText(relPath) {
  try {
    return await readFile(resolve(root, relPath), "utf8");
  } catch (error) {
    fail(`无法读取 ${relPath}：${error.message}`);
  }
}

async function readJson(relPath) {
  const text = await readText(relPath);
  try {
    return JSON.parse(text);
  } catch (error) {
    fail(`无法解析 ${relPath}：${error.message}`);
  }
}

/** 读取 Cargo.toml 中 [package] 表的第一个 version 字段。 */
function parseCargoPackageVersion(toml) {
  let inPackage = false;
  for (const line of toml.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed.startsWith("[")) {
      inPackage = /^\[package\]\s*(#.*)?$/.test(trimmed);
      continue;
    }
    if (!inPackage || trimmed.startsWith("#")) continue;
    const match = /^version\s*=\s*"([^"]*)"/.exec(trimmed);
    if (match) return match[1];
  }
  return undefined;
}

async function main() {
  const packageJson = await readJson("package.json");
  const cargoToml = await readText("src-tauri/Cargo.toml");
  const tauriConf = await readJson("src-tauri/tauri.conf.json");

  const entries = [
    ["package.json", packageJson.version],
    ["src-tauri/Cargo.toml", parseCargoPackageVersion(cargoToml)],
    ["src-tauri/tauri.conf.json", tauriConf.version],
  ];

  for (const [source, version] of entries) {
    console.log(`${source}: ${typeof version === "string" && version !== "" ? version : "(缺少版本号)"}`);
  }

  const missing = entries.filter(([, version]) => typeof version !== "string" || version.trim() === "");
  if (missing.length > 0) {
    fail(`以下文件缺少有效的版本号：${missing.map(([source]) => source).join("、")}`);
  }

  const versions = new Set(entries.map(([, version]) => version));
  if (versions.size !== 1) {
    fail(
      `版本号不一致，请先同步 package.json、src-tauri/Cargo.toml 与 src-tauri/tauri.conf.json 的 version 字段。`,
    );
  }

  console.log(`版本号一致：${entries[0][1]}`);
}

await main();

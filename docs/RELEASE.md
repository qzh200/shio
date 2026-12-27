# Shio 发布与签名指南
适用于 `v*` 标签发布（`.github/workflows/release.yml`）。仓库不内置签名密钥或 updater 地址。
## 前置检查
```bash
pnpm check:versions && pnpm typecheck && pnpm lint && pnpm test:unit && pnpm build
cd src-tauri && cargo clippy --all-targets -- -D warnings && cargo test && cargo build
pnpm check:release      # 报告未配置项；加 --strict 作为发布门禁
```
## 配置
- `pnpm tauri signer generate -w ~/.tauri/shio.key`：公钥写入 `src-tauri/tauri.conf.json` 的 `plugins.updater.pubkey`；私钥与密码写入 GitHub Secrets `TAURI_SIGNING_PRIVATE_KEY` / `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`。私钥勿提交，丢失后无法再推送更新。
- 将 `plugins.updater.endpoints` 的 `https://github.com/OWNER/REPO/releases/latest/download/latest.json` 替换为真实仓库地址。发布流程先创建草稿 Release，点击 Publish 后客户端才能读取 `latest.json`。
- 代码签名（可选）：在 `bundle.windows` 配置 `certificateThumbprint` / `digestAlgorithm` / `timestampUrl` 或 `signCommand`。
## 发布
1. 同步 `package.json`、`src-tauri/Cargo.toml`、`src-tauri/tauri.conf.json` 版本号并提交。
2. `pnpm check:versions && pnpm check:release`。
3. `git tag v0.x.y && git push origin v0.x.y`（标签必须与版本一致）。
4. 等待工作流完成，检查草稿 Release 的 NSIS 安装包与 `latest.json` 后发布。
## 构建注意
- 仅构建 Windows x64 NSIS（简体中文 / English，按当前用户安装）；平台支持范围见 README。
- 图标：`pnpm tauri icon src/assets/app-icon.svg` 后删除 `src-tauri/icons/{android,ios}`。
- 依赖 `pnpm fetch:sherpa` 与 cmake（whisper-rs / aws-lc-rs）；打包前退出正在运行的 `shio.exe`。
- 本地构建 release 时建议设置短的 `CARGO_TARGET_DIR`（如 `E:\t`）：`whisper-rs-sys` 的 Vulkan 着色器子工程路径在 `src-tauri/target` 下会超过 Windows 260 字符上限，导致 MSBuild 构建失败。release 工作流已设置独立的短 target 目录。

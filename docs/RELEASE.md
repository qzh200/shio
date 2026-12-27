# Shio 发布与签名指南

适用于 `v*` 标签发布（`.github/workflows/release.yml`）。仓库不内置任何真实签名密钥或 updater 地址，以下步骤需由发布者一次性完成。

## 1. 前置检查

```bash
pnpm check:versions     # package.json / Cargo.toml / tauri.conf.json 版本一致
pnpm typecheck && pnpm lint && pnpm test:unit && pnpm build
cd src-tauri && cargo clippy --all-targets -- -D warnings && cargo test && cargo build
pnpm check:release      # 报告尚未配置的发布项；加 --strict 作为发布门禁
```

## 2. 生成 updater 签名密钥

```bash
pnpm tauri signer generate -w ~/.tauri/shio.key
```

- 公钥（`~/.tauri/shio.key.pub` 内容）写入 `src-tauri/tauri.conf.json` 的 `plugins.updater.pubkey`。
- 私钥内容写入 GitHub 仓库 Secrets `TAURI_SIGNING_PRIVATE_KEY`，私钥密码写入 `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`（无密码可留空）。
- 私钥不要提交到仓库；丢失私钥后已安装客户端无法验证后续更新，只能手动重装。

## 3. 配置 updater 端点

把 `src-tauri/tauri.conf.json` 的

```json
"endpoints": ["https://github.com/OWNER/REPO/releases/latest/download/latest.json"]
```

替换为真实仓库地址（`OWNER/REPO`）。发布流程会先创建**草稿** Release；在 GitHub 上点击 Publish release 后 `releases/latest/download/latest.json` 才可被客户端读取。

## 4. Windows 代码签名（可选但建议）

当前 `bundle.windows` 未配置签名。准备代码签名证书后，可在 `tauri.conf.json` 中添加 `bundle.windows.certificateThumbprint` / `digestAlgorithm` / `timestampUrl`，或使用 `signCommand`（如 Azure Trusted Signing / SignPath）。配置后 `pnpm check:release` 不再提示该项。

## 5. 平台与安装包

- 当前 CI 仅构建 Windows x64 NSIS 安装包（`--bundles nsis`），语言为简体中文 / English，按当前用户安装。
- **平台支持范围**：当前版本仅 Windows 完整支持音频采集（WASAPI 回环 / 麦克风 / 进程回环）与前台应用自动切换预设；Linux 为尽力实现且不支持按应用采集，macOS 仅有平台骨架。安装包描述、README 与界面（使用引导 / 音频设置）均标注该限制，不提供 Linux / macOS 正式安装包。
- 发布前确认 `src-tauri/icons/` 为最新图标（`pnpm tauri icon src/assets/app-icon.svg` 后删除 `android`、`ios` 目录）。
- 打包时若 `shio.exe` 仍在运行会锁定输出，请先退出应用。
- 构建依赖 `pnpm fetch:sherpa`（sherpa-onnx win-x64 静态 MD 运行库）与 cmake（whisper-rs / aws-lc-rs）。

## 6. 发布步骤

1. 更新 `package.json`、`src-tauri/Cargo.toml`、`src-tauri/tauri.conf.json` 版本号并提交。
2. `pnpm check:versions && pnpm check:release`。
3. 打标签并推送：`git tag v0.x.y && git push origin v0.x.y`（标签必须与版本号一致）。
4. 等待 `.github/workflows/release.yml` 完成：校验版本、前端检查、Rust clippy / 测试、构建 NSIS、上传 `.sig` 与 `latest.json`。
5. 在 GitHub 检查草稿 Release 的安装包与 `latest.json`，确认后发布。

## 7. 平台说明

- Windows：音频采集完整（WASAPI 回环 / 麦克风 / 进程回环）。
- Linux：`audio/platform/linux.rs` 使用 `pactl` / `parecord` 尽力实现，不支持按应用采集，未在 Windows 开发机实测；构建与打包流程尚未在 CI 中覆盖。
- macOS：`audio/platform/macos.rs` 仅为骨架，调用返回 `audio.platform_unsupported`；需要后续接入 ScreenCaptureKit / CoreAudio 后才能发布 macOS 版本。

//! Whisper 模型命令：列出下载状态与流式下载模型文件。

use std::path::Path;

use futures_util::StreamExt;
use tauri::{AppHandle, Emitter};
use tokio::io::AsyncWriteExt;

use crate::domain::error::{AppError, AppResult};
use crate::frontend_events::{ModelDownloadPayload, EVENT_MODEL_DOWNLOAD};
use crate::paths;
use crate::providers::whisper_models::{self, WhisperModelStatus};

const DOWNLOAD_PROVIDER: &str = "whisper_download";

fn download_error(message: impl Into<String>) -> AppError {
    AppError::Provider {
        provider: DOWNLOAD_PROVIDER.into(),
        message: message.into(),
    }
}

fn emit_progress(app: &AppHandle, name: &str, downloaded: u64, total: u64, done: bool) {
    if let Err(err) = app.emit(
        EVENT_MODEL_DOWNLOAD,
        ModelDownloadPayload {
            name: name.to_string(),
            downloaded,
            total,
            done,
        },
    ) {
        eprintln!("发送模型下载进度事件失败：{err}");
    }
}

#[tauri::command]
pub fn list_whisper_models() -> AppResult<Vec<WhisperModelStatus>> {
    Ok(whisper_models::list_models(&paths::models_dir()))
}

#[tauri::command]
pub async fn download_whisper_model(app: AppHandle, name: String) -> AppResult<String> {
    let spec = whisper_models::find_spec(&name)
        .ok_or_else(|| AppError::Validation(format!("未知的 Whisper 模型：{name}")))?;
    let dir = paths::models_dir();
    tokio::fs::create_dir_all(&dir).await?;
    let final_path = dir.join(spec.file);
    let part_path = dir.join(format!("{}.part", spec.file));

    match fetch_model(&app, &name, spec.file, &part_path).await {
        Ok((downloaded, total)) => {
            if let Err(err) = tokio::fs::rename(&part_path, &final_path).await {
                let _ = tokio::fs::remove_file(&part_path).await;
                return Err(download_error(format!("保存模型文件失败：{err}")));
            }
            let done_total = if total == 0 { downloaded } else { total };
            emit_progress(&app, &name, downloaded, done_total, true);
            Ok(final_path.to_string_lossy().into_owned())
        }
        Err(err) => {
            let _ = tokio::fs::remove_file(&part_path).await;
            Err(err)
        }
    }
}

/// 下载到 `part_path`，返回（已下载字节数, 总字节数；未知时为 0）。
async fn fetch_model(
    app: &AppHandle,
    name: &str,
    file_name: &str,
    part_path: &Path,
) -> AppResult<(u64, u64)> {
    let response = reqwest::Client::new()
        .get(whisper_models::model_url(file_name))
        .send()
        .await
        .map_err(|err| download_error(format!("请求下载地址失败：{err}")))?;
    let status = response.status();
    if !status.is_success() {
        return Err(download_error(format!(
            "下载服务返回 HTTP {}",
            status.as_u16()
        )));
    }
    let total = response.content_length().unwrap_or(0);
    let mut stream = response.bytes_stream();
    let mut file = tokio::fs::File::create(part_path)
        .await
        .map_err(|err| download_error(format!("创建临时文件失败：{err}")))?;
    let mut downloaded: u64 = 0;
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|err| download_error(format!("下载中断：{err}")))?;
        file.write_all(&chunk)
            .await
            .map_err(|err| download_error(format!("写入模型文件失败：{err}")))?;
        downloaded += chunk.len() as u64;
        emit_progress(app, name, downloaded, total, false);
    }
    file.flush()
        .await
        .map_err(|err| download_error(format!("写入模型文件失败：{err}")))?;
    Ok((downloaded, total))
}

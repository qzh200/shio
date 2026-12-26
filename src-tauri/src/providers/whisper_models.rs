//! 本地 Whisper 模型清单、下载地址与状态查询。

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct WhisperModelSpec {
    pub id: &'static str,
    pub label: &'static str,
    pub file: &'static str,
    pub size_mb: u32,
}

pub const WHISPER_MODELS: &[WhisperModelSpec] = &[
    WhisperModelSpec {
        id: "tiny",
        label: "Tiny · 75 MB",
        file: "ggml-tiny.bin",
        size_mb: 75,
    },
    WhisperModelSpec {
        id: "base",
        label: "Base · 142 MB",
        file: "ggml-base.bin",
        size_mb: 142,
    },
    WhisperModelSpec {
        id: "small",
        label: "Small · 466 MB",
        file: "ggml-small.bin",
        size_mb: 466,
    },
];

const MODEL_BASE_URL: &str = "https://huggingface.co/ggerganov/whisper.cpp/resolve/main";

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WhisperModelStatus {
    pub id: String,
    pub label: String,
    pub path: String,
    pub downloaded: bool,
    pub size_bytes: u64,
    /// 是否为当前本地 Whisper 设置指向的模型。
    pub active: bool,
}

/// 按模型 id 查找模型规格。
pub fn find_spec(id: &str) -> Option<&'static WhisperModelSpec> {
    WHISPER_MODELS.iter().find(|spec| spec.id == id)
}

/// 模型文件的 HuggingFace 下载地址。
pub fn model_url(file: &str) -> String {
    format!("{MODEL_BASE_URL}/{file}")
}

/// 列出全部模型及其在 `dir` 下的下载状态；`active_path` 为当前设置指向的模型文件路径。
pub fn list_models(dir: &Path, active_path: &Path) -> Vec<WhisperModelStatus> {
    WHISPER_MODELS
        .iter()
        .map(|spec| {
            let path = dir.join(spec.file);
            let meta = std::fs::metadata(&path).ok().filter(|m| m.is_file());
            WhisperModelStatus {
                id: spec.id.to_string(),
                label: spec.label.to_string(),
                path: path.to_string_lossy().into_owned(),
                downloaded: meta.is_some(),
                size_bytes: meta.map(|m| m.len()).unwrap_or(0),
                active: path == active_path,
            }
        })
        .collect()
}

/// 默认模型（base）在模型目录下的路径。
pub fn default_model_path(models_dir: &Path) -> PathBuf {
    models_dir.join("ggml-base.bin")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lists_models_and_reports_download_state() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("ggml-tiny.bin"), b"12345").unwrap();
        let active = dir.path().join("ggml-base.bin");
        let list = list_models(dir.path(), &active);
        assert_eq!(list.len(), 3);
        let tiny = list.iter().find(|m| m.id == "tiny").unwrap();
        assert!(tiny.downloaded && tiny.size_bytes == 5);
        assert!(!tiny.active);
        assert_eq!(tiny.label, "Tiny · 75 MB");
        assert_eq!(serde_json::to_value(tiny).unwrap()["sizeBytes"], 5);
        assert_eq!(serde_json::to_value(tiny).unwrap()["active"], false);
        let base = list.iter().find(|m| m.id == "base").unwrap();
        assert!(!base.downloaded);
        assert!(base.active);
        assert_eq!(
            list.iter().filter(|m| m.active).count(),
            1,
            "只有一个模型处于激活状态"
        );
        assert_eq!(find_spec("base").unwrap().file, "ggml-base.bin");
        assert!(find_spec("huge").is_none());
        assert_eq!(
            model_url("ggml-base.bin"),
            "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.bin"
        );
        assert_eq!(
            default_model_path(dir.path()),
            dir.path().join("ggml-base.bin")
        );
    }
}

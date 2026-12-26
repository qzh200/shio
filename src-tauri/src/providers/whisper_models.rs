//! 本地 Whisper 模型清单、下载地址与状态查询。

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::domain::settings::ModelDownloadSource;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct WhisperModelSpec {
    pub id: &'static str,
    pub label: &'static str,
    pub file: &'static str,
    pub size_mb: u32,
    pub sha256: &'static str,
}

pub const WHISPER_MODELS: &[WhisperModelSpec] = &[
    WhisperModelSpec {
        id: "tiny",
        label: "Tiny · 75 MB",
        file: "ggml-tiny.bin",
        size_mb: 75,
        sha256: "be07e048e1e599ad46341c8d2a135645097a538221678b7acdd1b1919c6e1b21",
    },
    WhisperModelSpec {
        id: "base",
        label: "Base · 142 MB",
        file: "ggml-base.bin",
        size_mb: 142,
        sha256: "60ed5bc3dd14eea856493d334349b405782ddcaf0028d4b5df4088345fba2efe",
    },
    WhisperModelSpec {
        id: "small",
        label: "Small · 466 MB",
        file: "ggml-small.bin",
        size_mb: 466,
        sha256: "1be3a9b2063867b937e64e2ec7483364a79917e157fa98c5d94b5c1fffea987b",
    },
];

const OFFICIAL_MODEL_BASE_URL: &str = "https://huggingface.co/ggerganov/whisper.cpp/resolve/main";
const MIRROR_MODEL_BASE_URL: &str = "https://hf-mirror.com/ggerganov/whisper.cpp/resolve/main";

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

/// 模型下载地址；`source` 选择官方 HuggingFace 或国内镜像 hf-mirror。
pub fn model_url(file: &str, source: ModelDownloadSource) -> String {
    let base = match source {
        ModelDownloadSource::Official => OFFICIAL_MODEL_BASE_URL,
        ModelDownloadSource::Mirror => MIRROR_MODEL_BASE_URL,
    };
    format!("{base}/{file}")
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

/// 本地模型文件视为可用所需的最小字节数（1 MiB）。
pub const MIN_MODEL_BYTES: u64 = 1_048_576;

/// 路径是否为可用的模型文件（存在、为普通文件且不小于 `MIN_MODEL_BYTES`）。
pub fn is_usable_model_file(path: &Path) -> bool {
    std::fs::metadata(path)
        .map(|meta| meta.is_file() && meta.len() >= MIN_MODEL_BYTES)
        .unwrap_or(false)
}

/// 当前配置的模型不可用时，若 `models_dir` 里恰好只有一个已下载的可用模型，返回它的路径。
/// 没有或多个可用模型时返回 `None`，交给用户手动选择。
pub fn find_replacement_model(models_dir: &Path, active_path: &Path) -> Option<PathBuf> {
    if is_usable_model_file(active_path) {
        return None;
    }
    let mut candidates = WHISPER_MODELS
        .iter()
        .map(|spec| models_dir.join(spec.file))
        .filter(|path| is_usable_model_file(path));
    let first = candidates.next()?;
    if candidates.next().is_some() {
        return None;
    }
    Some(first)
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
            model_url("ggml-base.bin", ModelDownloadSource::Official),
            "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.bin"
        );
        assert_eq!(
            model_url("ggml-tiny.bin", ModelDownloadSource::Mirror),
            "https://hf-mirror.com/ggerganov/whisper.cpp/resolve/main/ggml-tiny.bin"
        );
        assert_eq!(
            default_model_path(dir.path()),
            dir.path().join("ggml-base.bin")
        );
    }

    #[test]
    fn replacement_model_requires_missing_active_and_single_candidate() {
        let dir = tempfile::tempdir().unwrap();
        let active = dir.path().join("ggml-base.bin");
        // 没有任何已下载模型：无可替代项。
        assert_eq!(find_replacement_model(dir.path(), &active), None);

        let tiny = dir.path().join("ggml-tiny.bin");
        let file = std::fs::File::create(&tiny).unwrap();
        file.set_len(MIN_MODEL_BYTES).unwrap();
        let expected = dir.path().join("ggml-tiny.bin");
        assert_eq!(find_replacement_model(dir.path(), &active), Some(expected));

        // 当前模型已可用时不切换。
        let active_usable = dir.path().join("active.bin");
        let file = std::fs::File::create(&active_usable).unwrap();
        file.set_len(MIN_MODEL_BYTES).unwrap();
        assert_eq!(find_replacement_model(dir.path(), &active_usable), None);

        // 存在多个可用模型时不擅自替用户选择。
        let base = dir.path().join("ggml-base.bin");
        let file = std::fs::File::create(&base).unwrap();
        file.set_len(MIN_MODEL_BYTES).unwrap();
        let missing = dir.path().join("missing.bin");
        assert_eq!(find_replacement_model(dir.path(), &missing), None);
    }

    #[test]
    fn specs_carry_expected_sha256_constants() {
        let sha = |id: &str| find_spec(id).unwrap().sha256;
        assert_eq!(
            sha("tiny"),
            "be07e048e1e599ad46341c8d2a135645097a538221678b7acdd1b1919c6e1b21"
        );
        assert_eq!(
            sha("base"),
            "60ed5bc3dd14eea856493d334349b405782ddcaf0028d4b5df4088345fba2efe"
        );
        assert_eq!(
            sha("small"),
            "1be3a9b2063867b937e64e2ec7483364a79917e157fa98c5d94b5c1fffea987b"
        );
        for spec in WHISPER_MODELS {
            assert_eq!(spec.sha256.len(), 64);
            assert!(spec.sha256.chars().all(|c| c.is_ascii_hexdigit()));
        }
    }
}

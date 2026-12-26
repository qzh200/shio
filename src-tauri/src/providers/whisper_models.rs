//! 本地 Whisper 模型清单、下载地址与状态查询。
use crate::domain::settings::ModelDownloadSource;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct WhisperModelSpec {
    pub id: &'static str,
    pub label: &'static str,
    pub file: &'static str,
    pub size_mb: u32,
    pub sha256: &'static str,
}
pub const WHISPER_MODELS: &[WhisperModelSpec] = &[
    WhisperModelSpec { id: "tiny", label: "Tiny · 75 MB", file: "ggml-tiny.bin", size_mb: 75, sha256: "be07e048e1e599ad46341c8d2a135645097a538221678b7acdd1b1919c6e1b21" },
    WhisperModelSpec { id: "base", label: "Base · 142 MB", file: "ggml-base.bin", size_mb: 142, sha256: "60ed5bc3dd14eea856493d334349b405782ddcaf0028d4b5df4088345fba2efe" },
    WhisperModelSpec { id: "small", label: "Small · 466 MB", file: "ggml-small.bin", size_mb: 466, sha256: "1be3a9b2063867b937e64e2ec7483364a79917e157fa98c5d94b5c1fffea987b" },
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
    pub active: bool,
}
pub fn find_spec(id: &str) -> Option<&'static WhisperModelSpec> {
    WHISPER_MODELS.iter().find(|spec| spec.id == id)
}
pub fn model_url(file: &str, source: ModelDownloadSource) -> String {
    let base = match source {
        ModelDownloadSource::Official => OFFICIAL_MODEL_BASE_URL,
        ModelDownloadSource::Mirror => MIRROR_MODEL_BASE_URL,
    };
    format!("{base}/{file}")
}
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
pub fn default_model_path(models_dir: &Path) -> PathBuf {
    models_dir.join("ggml-base.bin")
}
pub const MIN_MODEL_BYTES: u64 = 1_048_576;
pub fn is_usable_model_file(path: &Path) -> bool {
    std::fs::metadata(path).map(|m| m.is_file() && m.len() >= MIN_MODEL_BYTES).unwrap_or(false)
}
pub fn find_replacement_model(models_dir: &Path, active_path: &Path) -> Option<PathBuf> {
    if is_usable_model_file(active_path) {
        return None;
    }
    let mut candidates = WHISPER_MODELS.iter().map(|spec| models_dir.join(spec.file)).filter(|path| is_usable_model_file(path));
    let first = candidates.next()?;
    candidates.next().is_none().then_some(first)
}

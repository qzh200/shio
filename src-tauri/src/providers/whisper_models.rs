//! 本地 Whisper 模型辅助：清单来自模型目录，提供下载地址、状态列表与可用性判断。
use crate::domain::model::{SpeechModelKind, SpeechModelSpec, SpeechModelStatus};
use crate::domain::settings::ModelDownloadSource;
use crate::providers::model_catalog::{self, WHISPER_REPO};
use std::path::{Path, PathBuf};

pub const MIN_MODEL_BYTES: u64 = 1_048_576;

pub fn find_spec(id: &str) -> Option<&'static SpeechModelSpec> {
    model_catalog::find_spec(id).filter(|spec| spec.kind == SpeechModelKind::Whisper)
}

pub fn model_url(file: &str, source: ModelDownloadSource) -> String {
    model_catalog::hf_url(WHISPER_REPO, file, source)
}

pub fn list_models(dir: &Path, active_path: &Path) -> Vec<SpeechModelStatus> {
    model_catalog::specs()
        .iter()
        .filter(|spec| spec.kind == SpeechModelKind::Whisper)
        .map(|spec| {
            let Some(file) = spec.files.first() else {
                return SpeechModelStatus { id: spec.id.clone(), kind: spec.kind, label: spec.label.clone(), dir: dir.to_string_lossy().into_owned(), downloaded: false, size_bytes: 0, active: false };
            };
            let path = dir.join(&file.file_name);
            let meta = std::fs::metadata(&path).ok().filter(|m| m.is_file());
            SpeechModelStatus {
                id: spec.id.clone(),
                kind: spec.kind,
                label: spec.label.clone(),
                dir: dir.to_string_lossy().into_owned(),
                downloaded: meta.as_ref().map(|m| model_catalog::size_within_tolerance(m.len(), file.size_mb)).unwrap_or(false),
                size_bytes: meta.map(|m| m.len()).unwrap_or(0),
                active: path == active_path,
            }
        })
        .collect()
}

pub fn is_usable_model_file(path: &Path) -> bool {
    std::fs::metadata(path).map(|m| m.is_file() && m.len() >= MIN_MODEL_BYTES).unwrap_or(false)
}

pub fn find_replacement_model(models_dir: &Path, active_path: &Path) -> Option<PathBuf> {
    if is_usable_model_file(active_path) {
        return None;
    }
    let mut candidates = model_catalog::specs()
        .iter()
        .filter(|spec| spec.kind == SpeechModelKind::Whisper)
        .filter_map(|spec| spec.files.first())
        .map(|file| models_dir.join(&file.file_name))
        .filter(|path| is_usable_model_file(path));
    let first = candidates.next()?;
    candidates.next().is_none().then_some(first)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn find_spec_only_matches_whisper_models() {
        assert_eq!(find_spec("base").unwrap().id, "base");
        assert!(find_spec(crate::providers::model_catalog::SHERPA_MODEL_ID).is_none());
        assert!(find_spec("unknown").is_none());
    }

    #[test]
    fn usable_model_requires_file_over_one_mib() {
        let dir = tempfile::tempdir().unwrap();
        let small = dir.path().join("small.bin");
        std::fs::write(&small, vec![0u8; 1024]).unwrap();
        assert!(!is_usable_model_file(&small));
        assert!(!is_usable_model_file(&dir.path().join("missing.bin")));
        let enough = dir.path().join("enough.bin");
        std::fs::write(&enough, vec![0u8; MIN_MODEL_BYTES as usize]).unwrap();
        assert!(is_usable_model_file(&enough));
    }

    #[test]
    fn replacement_model_picks_unique_usable_alternative() {
        let dir = tempfile::tempdir().unwrap();
        let active = dir.path().join("ggml-base.bin");
        assert_eq!(find_replacement_model(dir.path(), &active), None);
        std::fs::write(dir.path().join("ggml-tiny.bin"), vec![0u8; MIN_MODEL_BYTES as usize]).unwrap();
        assert_eq!(find_replacement_model(dir.path(), &active), Some(dir.path().join("ggml-tiny.bin")));
        // 存在多个候选时不自动猜测。
        std::fs::write(dir.path().join("ggml-small.bin"), vec![0u8; MIN_MODEL_BYTES as usize]).unwrap();
        assert_eq!(find_replacement_model(dir.path(), &active), None);
        // 当前模型可用时保持不变。
        std::fs::write(&active, vec![0u8; MIN_MODEL_BYTES as usize]).unwrap();
        assert_eq!(find_replacement_model(dir.path(), &active), None);
    }

    #[test]
    fn model_url_uses_whisper_repo_and_source() {
        assert_eq!(model_url("ggml-base.bin", ModelDownloadSource::Official), "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.bin");
        assert_eq!(model_url("ggml-base.bin", ModelDownloadSource::Mirror), "https://hf-mirror.com/ggerganov/whisper.cpp/resolve/main/ggml-base.bin");
    }

    #[test]
    fn list_models_marks_active_and_only_counts_tolerated_sizes_as_downloaded() {
        let dir = tempfile::tempdir().unwrap();
        let base = dir.path().join("ggml-base.bin");
        std::fs::write(&base, vec![0u8; 1024]).unwrap();
        let models = list_models(dir.path(), &base);
        assert_eq!(models.len(), 5);
        assert!(models.iter().all(|model| !model.downloaded), "过小的文件不应视为已下载");
        let base_status = models.iter().find(|model| model.id == "base").unwrap();
        assert!(base_status.active);
        assert_eq!(base_status.size_bytes, 1024);
        let tiny = models.iter().find(|model| model.id == "tiny").unwrap();
        assert!(!tiny.active);
        assert_eq!(tiny.size_bytes, 0);
        assert_eq!(base_status.dir, dir.path().to_string_lossy());
    }
}

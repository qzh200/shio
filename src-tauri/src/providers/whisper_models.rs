//! 本地 Whisper 模型辅助：清单来自模型目录，提供可用性判断与替代模型查找。
use crate::domain::model::SpeechModelKind;
use crate::providers::model_catalog;
use std::path::{Path, PathBuf};
pub const MIN_MODEL_BYTES: u64 = 1_048_576;
pub fn is_usable_model_file(path: &Path) -> bool {
    std::fs::metadata(path).map(|m| m.is_file() && m.len() >= MIN_MODEL_BYTES).unwrap_or(false)
}
pub fn find_replacement_model(models_dir: &Path, active_path: &Path) -> Option<PathBuf> {
    if is_usable_model_file(active_path) { return None; }
    let mut candidates = model_catalog::specs().iter().filter(|spec| spec.kind == SpeechModelKind::Whisper)
        .filter_map(|spec| spec.files.first()).map(|file| models_dir.join(&file.file_name)).filter(|path| is_usable_model_file(path));
    let first = candidates.next()?;
    candidates.next().is_none().then_some(first)
}
#[cfg(test)] mod tests {
    use super::*;
    #[test] fn usable_and_unique_replacement_model() {
        let dir = tempfile::tempdir().unwrap(); let (active, small, tiny) = (dir.path().join("ggml-base.bin"), dir.path().join("small.bin"), dir.path().join("ggml-tiny.bin"));
        std::fs::write(&small, vec![0u8; 1024]).unwrap(); assert!(!is_usable_model_file(&small) && !is_usable_model_file(&dir.path().join("missing.bin")) && find_replacement_model(dir.path(), &active).is_none());
        std::fs::write(&tiny, vec![0u8; MIN_MODEL_BYTES as usize]).unwrap(); assert!(is_usable_model_file(&tiny) && find_replacement_model(dir.path(), &active) == Some(tiny));
        std::fs::write(dir.path().join("ggml-small.bin"), vec![0u8; MIN_MODEL_BYTES as usize]).unwrap(); assert_eq!(find_replacement_model(dir.path(), &active), None, "存在多个候选时不自动猜测");
        std::fs::write(&active, vec![0u8; MIN_MODEL_BYTES as usize]).unwrap(); assert!(find_replacement_model(dir.path(), &active).is_none());
    }
}

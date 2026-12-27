//! 语音模型目录：Whisper 本地模型与 SenseVoice 离线识别模型的清单一览。
use crate::domain::model::{ModelFileSpec, SpeechModelKind, SpeechModelSpec};
use crate::domain::settings::ModelDownloadSource;
use crate::paths;
use std::path::PathBuf;
use std::sync::LazyLock;
pub const SENSE_VOICE_MODEL_ID: &str = "sense-voice";
pub const WHISPER_REPO: &str = "ggerganov/whisper.cpp";
const SENSE_VOICE_REPO: &str = "csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17";
fn file(file_name: &str, size_mb: u32, sha256: Option<&str>) -> ModelFileSpec {
    ModelFileSpec { file_name: file_name.to_string(), url_name: file_name.to_string(), size_mb, sha256: sha256.map(str::to_string) }
}
fn whisper(id: &str, label: &str, file_name: &str, size_mb: u32, sha256: Option<&str>) -> SpeechModelSpec {
    SpeechModelSpec { id: id.to_string(), kind: SpeechModelKind::Whisper, label: label.to_string(), size_mb, files: vec![file(file_name, size_mb, sha256)] }
}
fn build_specs() -> Vec<SpeechModelSpec> {
    let sense_voice_files = vec![file("model.int8.onnx", 228, None), file("tokens.txt", 0, None)];
    let sense_voice_size_mb: u32 = sense_voice_files.iter().map(|f| f.size_mb).sum();
    vec![
        whisper("large-v3-turbo", "Large v3 Turbo · 高精度 · 547 MB", "ggml-large-v3-turbo-q5_0.bin", 547, None),
        SpeechModelSpec {
            id: SENSE_VOICE_MODEL_ID.to_string(), kind: SpeechModelKind::SherpaOffline, label: format!("SenseVoice 实时（中英日韩粤）· 推荐 · {sense_voice_size_mb} MB"), size_mb: sense_voice_size_mb, files: sense_voice_files,
        },
    ]
}
static SPECS: LazyLock<Vec<SpeechModelSpec>> = LazyLock::new(build_specs);
pub fn specs() -> &'static [SpeechModelSpec] { SPECS.as_slice() }
pub fn find_spec(id: &str) -> Option<&'static SpeechModelSpec> { specs().iter().find(|spec| spec.id == id) }
pub fn model_dir_in(root: &std::path::Path, spec: &SpeechModelSpec) -> PathBuf {
    match spec.kind {
        SpeechModelKind::Whisper => root.to_path_buf(),
        SpeechModelKind::SherpaOffline => root.join("sherpa").join(&spec.id),
    }
}
pub fn model_dir(spec: &SpeechModelSpec) -> PathBuf { model_dir_in(&paths::models_dir(), spec) }
pub fn model_file_path_in(root: &std::path::Path, spec: &SpeechModelSpec, file_name: &str) -> PathBuf { model_dir_in(root, spec).join(file_name) }
pub fn model_file_path(spec: &SpeechModelSpec, file_name: &str) -> PathBuf { model_dir(spec).join(file_name) }
/// 校验文件大小是否落在预期兆字节数的 95%–105% 区间内；预期为 0（极小文件）时只要求非空。
pub fn size_within_tolerance(actual_bytes: u64, expected_mb: u32) -> bool {
    if expected_mb == 0 { return actual_bytes > 0; }
    let expected = u64::from(expected_mb) * 1024 * 1024;
    (expected * 95 / 100..=expected * 105 / 100).contains(&actual_bytes)
}
pub fn is_downloaded_in(root: &std::path::Path, spec: &SpeechModelSpec) -> bool {
    spec.files.iter().all(|file| {
        let path = model_file_path_in(root, spec, &file.file_name);
        std::fs::metadata(&path).map(|meta| meta.is_file() && size_within_tolerance(meta.len(), file.size_mb)).unwrap_or(false)
    })
}
pub fn is_downloaded(spec: &SpeechModelSpec) -> bool { is_downloaded_in(&paths::models_dir(), spec) }
pub fn hf_url(repo: &str, file_name: &str, source: ModelDownloadSource) -> String {
    let host = match source { ModelDownloadSource::Official => "https://huggingface.co", ModelDownloadSource::Mirror => "https://hf-mirror.com" };
    format!("{host}/{repo}/resolve/main/{file_name}")
}
/// 模型的下载地址（按模型类型选择对应的 Hugging Face 仓库，镜像源切换主机）。
pub fn file_url(spec: &SpeechModelSpec, file: &ModelFileSpec, source: ModelDownloadSource) -> String {
    match spec.kind {
        SpeechModelKind::Whisper => hf_url(WHISPER_REPO, &file.url_name, source),
        SpeechModelKind::SherpaOffline => hf_url(SENSE_VOICE_REPO, &file.url_name, source),
    }
}
#[cfg(test)]
mod tests {
    use super::*; use std::collections::HashSet;
    #[test]
    fn specs_paths_urls_and_tolerance_match_contract() {
        let specs = specs();
        assert_eq!((specs.iter().map(|s| s.id.as_str()).collect::<HashSet<_>>().len(), specs.len()), (2, 2));
        for spec in specs {
            assert!(spec.size_mb > 0 && !spec.files.is_empty() && !spec.label.trim().is_empty() && spec.files.iter().all(|f| !f.file_name.is_empty() && !f.url_name.is_empty()) && spec.size_mb == spec.files.iter().map(|f| f.size_mb).sum::<u32>(), "{}", spec.id);
        }
        let turbo = find_spec("large-v3-turbo").unwrap();
        assert!(turbo.kind == SpeechModelKind::Whisper && turbo.files.len() == 1 && turbo.files[0].file_name == "ggml-large-v3-turbo-q5_0.bin" && turbo.files[0].size_mb == 547 && turbo.label.contains("547 MB"));
        let sense_voice = find_spec(SENSE_VOICE_MODEL_ID).unwrap();
        let root = paths::models_dir();
        assert!(sense_voice.kind == SpeechModelKind::SherpaOffline && sense_voice.files.len() == 2 && sense_voice.files.iter().any(|f| f.file_name == "model.int8.onnx" && f.size_mb == 228) && sense_voice.files.iter().any(|f| f.file_name == "tokens.txt"));
        assert_eq!((model_dir(sense_voice), file_url(sense_voice, &sense_voice.files[0], ModelDownloadSource::Mirror)), (root.join("sherpa").join(SENSE_VOICE_MODEL_ID), format!("https://hf-mirror.com/{SENSE_VOICE_REPO}/resolve/main/model.int8.onnx")));
        assert_eq!(serde_json::to_value(SpeechModelKind::SherpaOffline).unwrap(), "sherpa_offline");
        assert!(find_spec("no-such-model").is_none());
        assert_eq!((model_dir(turbo).as_path(), model_file_path(turbo, "ggml-large-v3-turbo-q5_0.bin")), (root.as_path(), root.join("ggml-large-v3-turbo-q5_0.bin")));
        assert_eq!((model_file_path(sense_voice, "tokens.txt")), root.join("sherpa").join(SENSE_VOICE_MODEL_ID).join("tokens.txt"));
        assert_eq!((hf_url("repo/x", "file.bin", ModelDownloadSource::Official), hf_url("repo/x", "file.bin", ModelDownloadSource::Mirror)), ("https://huggingface.co/repo/x/resolve/main/file.bin".into(), "https://hf-mirror.com/repo/x/resolve/main/file.bin".into()));
        assert_eq!(file_url(turbo, &turbo.files[0], ModelDownloadSource::Official), format!("https://huggingface.co/{WHISPER_REPO}/resolve/main/ggml-large-v3-turbo-q5_0.bin"));
        assert!(file_url(sense_voice, &sense_voice.files[0], ModelDownloadSource::Mirror).starts_with("https://hf-mirror.com/"));
        let expected = 75u64 * 1024 * 1024;
        assert!(size_within_tolerance(expected, 75) && size_within_tolerance(expected * 95 / 100, 75) && size_within_tolerance(expected * 105 / 100, 75) && !size_within_tolerance(expected * 94 / 100, 75) && !size_within_tolerance(expected * 106 / 100, 75) && !size_within_tolerance(0, 75) && size_within_tolerance(1, 0) && !size_within_tolerance(0, 0));
        let missing = SpeechModelSpec { id: "missing-test-model".into(), kind: SpeechModelKind::SherpaOffline, label: "missing".into(), size_mb: 1, files: vec![ModelFileSpec { file_name: "never-exists.onnx".into(), url_name: "never-exists.onnx".into(), size_mb: 1, sha256: None }] }; assert!(!is_downloaded(&missing));
    }
}

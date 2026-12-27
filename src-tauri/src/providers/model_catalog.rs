//! 语音模型目录：Whisper、Sherpa 流式/离线识别与说话人声纹嵌入模型的清单一览。
use crate::domain::model::{ModelFileSpec, SpeechModelKind, SpeechModelSpec};
use crate::domain::settings::ModelDownloadSource;
use crate::paths;
use std::path::PathBuf;
use std::sync::LazyLock;
pub const SHERPA_MODEL_ID: &str = "streaming-zipformer-bilingual-zh-en";
pub const SENSE_VOICE_MODEL_ID: &str = "sense-voice";
pub const SPEAKER_MODEL_ID: &str = "3dspeaker-embedding";
pub const WHISPER_REPO: &str = "ggerganov/whisper.cpp";
const SHERPA_REPO: &str = "csukuangfj/sherpa-onnx-streaming-zipformer-bilingual-zh-en-2023-02-20";
const SENSE_VOICE_REPO: &str = "csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17";
const SPEAKER_MODEL_FILE: &str = "3dspeaker_speech_eres2net_base_sv_zh-cn_3dspeaker_16k.onnx";
const SPEAKER_MODEL_URL: &str = "https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-recongition-models/3dspeaker_speech_eres2net_base_sv_zh-cn_3dspeaker_16k.onnx";
const WHISPER_MODELS: [(&str, &str, &str, u32, Option<&str>); 5] = [
    ("tiny", "Tiny · 75 MB", "ggml-tiny.bin", 75, Some("be07e048e1e599ad46341c8d2a135645097a538221678b7acdd1b1919c6e1b21")),
    ("base", "Base · 142 MB", "ggml-base.bin", 142, Some("60ed5bc3dd14eea856493d334349b405782ddcaf0028d4b5df4088345fba2efe")),
    ("small", "Small · 466 MB", "ggml-small.bin", 466, Some("1be3a9b2063867b937e64e2ec7483364a79917e157fa98c5d94b5c1fffea987b")),
    ("medium", "Medium · 514 MB", "ggml-medium-q5_0.bin", 514, None),
    ("large-v3-turbo", "Large v3 Turbo · 547 MB", "ggml-large-v3-turbo-q5_0.bin", 547, None),
];
fn file(file_name: &str, size_mb: u32, sha256: Option<&str>) -> ModelFileSpec {
    ModelFileSpec { file_name: file_name.to_string(), url_name: file_name.to_string(), size_mb, sha256: sha256.map(str::to_string) }
}
fn whisper(id: &str, label: &str, file_name: &str, size_mb: u32, sha256: Option<&str>) -> SpeechModelSpec {
    SpeechModelSpec { id: id.to_string(), kind: SpeechModelKind::Whisper, label: label.to_string(), size_mb, files: vec![file(file_name, size_mb, sha256)] }
}
fn build_specs() -> Vec<SpeechModelSpec> {
    let sherpa_files = vec![
        file("encoder-epoch-99-avg-1.int8.onnx", 173, None), file("decoder-epoch-99-avg-1.onnx", 13, None),
        file("joiner-epoch-99-avg-1.int8.onnx", 3, None), file("tokens.txt", 0, None), file("bpe.vocab", 0, None),
    ];
    let sherpa_size_mb: u32 = sherpa_files.iter().map(|f| f.size_mb).sum();
    let sense_voice_files = vec![file("model.int8.onnx", 228, None), file("tokens.txt", 0, None)];
    let sense_voice_size_mb: u32 = sense_voice_files.iter().map(|f| f.size_mb).sum();
    let mut specs: Vec<SpeechModelSpec> = WHISPER_MODELS.iter().map(|&(id, label, file_name, size_mb, sha256)| whisper(id, label, file_name, size_mb, sha256)).collect();
    specs.push(SpeechModelSpec {
        id: SHERPA_MODEL_ID.to_string(), kind: SpeechModelKind::SherpaStreaming, label: format!("Zipformer 流式（中英）· 旧版 · {sherpa_size_mb} MB"), size_mb: sherpa_size_mb, files: sherpa_files,
    });
    specs.push(SpeechModelSpec {
        id: SENSE_VOICE_MODEL_ID.to_string(), kind: SpeechModelKind::SherpaOffline, label: format!("SenseVoice 实时（中英日韩粤）· 推荐 · {sense_voice_size_mb} MB"), size_mb: sense_voice_size_mb, files: sense_voice_files,
    });
    specs.push(SpeechModelSpec {
        id: SPEAKER_MODEL_ID.to_string(), kind: SpeechModelKind::SpeakerEmbedding, label: "3D-Speaker 声纹嵌入 · 38 MB".to_string(), size_mb: 38,
        files: vec![ModelFileSpec { file_name: SPEAKER_MODEL_FILE.to_string(), url_name: SPEAKER_MODEL_URL.to_string(), size_mb: 38, sha256: None }],
    });
    specs
}
static SPECS: LazyLock<Vec<SpeechModelSpec>> = LazyLock::new(build_specs);
pub fn specs() -> &'static [SpeechModelSpec] { SPECS.as_slice() }
pub fn find_spec(id: &str) -> Option<&'static SpeechModelSpec> { specs().iter().find(|spec| spec.id == id) }
pub fn model_dir_in(root: &std::path::Path, spec: &SpeechModelSpec) -> PathBuf {
    match spec.kind {
        SpeechModelKind::Whisper => root.to_path_buf(),
        SpeechModelKind::SherpaStreaming | SpeechModelKind::SherpaOffline => root.join("sherpa").join(&spec.id),
        SpeechModelKind::SpeakerEmbedding => root.join("speaker").join(&spec.id),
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
/// 模型的下载地址；GitHub 托管文件没有 HF 镜像，忽略 mirror 始终回退到官方地址。
pub fn file_url(spec: &SpeechModelSpec, file: &ModelFileSpec, source: ModelDownloadSource) -> String {
    match spec.kind {
        SpeechModelKind::Whisper => hf_url(WHISPER_REPO, &file.url_name, source),
        SpeechModelKind::SherpaStreaming => hf_url(SHERPA_REPO, &file.url_name, source),
        SpeechModelKind::SherpaOffline => hf_url(SENSE_VOICE_REPO, &file.url_name, source),
        SpeechModelKind::SpeakerEmbedding => file.url_name.clone(),
    }
}
#[cfg(test)]
mod tests {
    use super::*; use std::collections::HashSet;
    #[test]
    fn specs_paths_urls_and_tolerance_match_contract() {
        let specs = specs();
        assert_eq!((specs.iter().map(|s| s.id.as_str()).collect::<HashSet<_>>().len(), specs.len()), (8, 8));
        for spec in specs {
            assert!(spec.size_mb > 0 && !spec.files.is_empty() && !spec.label.trim().is_empty() && spec.files.iter().all(|f| !f.file_name.is_empty() && !f.url_name.is_empty()) && spec.size_mb == spec.files.iter().map(|f| f.size_mb).sum::<u32>(), "{}", spec.id);
        }
        for id in ["tiny", "base", "small", "medium", "large-v3-turbo"] {
            let spec = find_spec(id).unwrap_or_else(|| panic!("缺少 Whisper 模型 {id}")); assert!(spec.kind == SpeechModelKind::Whisper && spec.files.len() == 1 && spec.files[0].file_name.starts_with("ggml-") && spec.files[0].file_name.ends_with(".bin"));
        }
        let (sherpa, speaker, base, tiny) = (find_spec(SHERPA_MODEL_ID).unwrap(), find_spec(SPEAKER_MODEL_ID).unwrap(), find_spec("base").unwrap(), find_spec("tiny").unwrap());
        assert!(sherpa.kind == SpeechModelKind::SherpaStreaming && sherpa.files.len() == 5 && sherpa.files.iter().any(|f| f.file_name == "tokens.txt") && sherpa.files.iter().any(|f| f.file_name == "bpe.vocab"));
        let sense_voice = find_spec(SENSE_VOICE_MODEL_ID).unwrap();
        let root = paths::models_dir();
        assert!(sense_voice.kind == SpeechModelKind::SherpaOffline && sense_voice.files.len() == 2 && sense_voice.files.iter().any(|f| f.file_name == "model.int8.onnx" && f.size_mb == 228) && sense_voice.files.iter().any(|f| f.file_name == "tokens.txt"));
        assert_eq!((model_dir(sense_voice), file_url(sense_voice, &sense_voice.files[0], ModelDownloadSource::Mirror)), (root.join("sherpa").join(SENSE_VOICE_MODEL_ID), format!("https://hf-mirror.com/{SENSE_VOICE_REPO}/resolve/main/model.int8.onnx")));
        assert_eq!(serde_json::to_value(SpeechModelKind::SherpaOffline).unwrap(), "sherpa_offline");
        assert!(speaker.kind == SpeechModelKind::SpeakerEmbedding && speaker.files[0].file_name == SPEAKER_MODEL_FILE && find_spec("no-such-model").is_none());
        assert_eq!((model_dir(base).as_path(), model_file_path(base, "ggml-base.bin")), (root.as_path(), root.join("ggml-base.bin")));
        assert_eq!((model_dir(sherpa), model_file_path(sherpa, "tokens.txt"), model_dir(speaker)), (root.join("sherpa").join(SHERPA_MODEL_ID), root.join("sherpa").join(SHERPA_MODEL_ID).join("tokens.txt"), root.join("speaker").join(SPEAKER_MODEL_ID)));
        assert_eq!((hf_url("repo/x", "file.bin", ModelDownloadSource::Official), hf_url("repo/x", "file.bin", ModelDownloadSource::Mirror)), ("https://huggingface.co/repo/x/resolve/main/file.bin".into(), "https://hf-mirror.com/repo/x/resolve/main/file.bin".into()));
        assert_eq!(file_url(tiny, &tiny.files[0], ModelDownloadSource::Official), format!("https://huggingface.co/{WHISPER_REPO}/resolve/main/ggml-tiny.bin"));
        assert!(file_url(sherpa, &sherpa.files[0], ModelDownloadSource::Mirror).starts_with("https://hf-mirror.com/") && file_url(speaker, &speaker.files[0], ModelDownloadSource::Mirror) == SPEAKER_MODEL_URL);
        let expected = 75u64 * 1024 * 1024;
        assert!(size_within_tolerance(expected, 75) && size_within_tolerance(expected * 95 / 100, 75) && size_within_tolerance(expected * 105 / 100, 75) && !size_within_tolerance(expected * 94 / 100, 75) && !size_within_tolerance(expected * 106 / 100, 75) && !size_within_tolerance(0, 75) && size_within_tolerance(1, 0) && !size_within_tolerance(0, 0));
        let missing = SpeechModelSpec { id: "missing-test-model".into(), kind: SpeechModelKind::SherpaStreaming, label: "missing".into(), size_mb: 1, files: vec![ModelFileSpec { file_name: "never-exists.onnx".into(), url_name: "never-exists.onnx".into(), size_mb: 1, sha256: None }] }; assert!(!is_downloaded(&missing));
    }
}

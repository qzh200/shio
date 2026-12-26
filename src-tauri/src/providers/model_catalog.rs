//! 语音模型目录：Whisper、Sherpa 流式识别与说话人声纹嵌入模型的清单一览。
use crate::domain::model::{ModelFileSpec, SpeechModelKind, SpeechModelSpec};
use crate::domain::settings::ModelDownloadSource;
use crate::paths;
use std::path::PathBuf;
use std::sync::LazyLock;

pub const SHERPA_MODEL_ID: &str = "streaming-zipformer-bilingual-zh-en";
pub const SPEAKER_MODEL_ID: &str = "3dspeaker-embedding";
pub const WHISPER_REPO: &str = "ggerganov/whisper.cpp";
const SHERPA_REPO: &str = "csukuangfj/sherpa-onnx-streaming-zipformer-bilingual-zh-en-2023-02-20";
const SPEAKER_MODEL_FILE: &str = "3dspeaker_speech_eres2net_base_sv_zh-cn_3dspeaker_16k.onnx";
const SPEAKER_MODEL_URL: &str = "https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-recongition-models/3dspeaker_speech_eres2net_base_sv_zh-cn_3dspeaker_16k.onnx";

fn file(file_name: &str, size_mb: u32, sha256: Option<&str>) -> ModelFileSpec {
    ModelFileSpec { file_name: file_name.to_string(), url_name: file_name.to_string(), size_mb, sha256: sha256.map(str::to_string) }
}

fn whisper(id: &str, label: &str, file_name: &str, size_mb: u32, sha256: Option<&str>) -> SpeechModelSpec {
    SpeechModelSpec { id: id.to_string(), kind: SpeechModelKind::Whisper, label: label.to_string(), size_mb, files: vec![file(file_name, size_mb, sha256)] }
}

fn build_specs() -> Vec<SpeechModelSpec> {
    let sherpa_files = vec![
        file("encoder-epoch-99-avg-1.int8.onnx", 173, None),
        file("decoder-epoch-99-avg-1.onnx", 13, None),
        file("joiner-epoch-99-avg-1.int8.onnx", 3, None),
        file("tokens.txt", 0, None),
    ];
    let sherpa_size_mb = sherpa_files.iter().map(|f| f.size_mb).sum();
    vec![
        whisper("tiny", "Tiny · 75 MB", "ggml-tiny.bin", 75, Some("be07e048e1e599ad46341c8d2a135645097a538221678b7acdd1b1919c6e1b21")),
        whisper("base", "Base · 142 MB", "ggml-base.bin", 142, Some("60ed5bc3dd14eea856493d334349b405782ddcaf0028d4b5df4088345fba2efe")),
        whisper("small", "Small · 466 MB", "ggml-small.bin", 466, Some("1be3a9b2063867b937e64e2ec7483364a79917e157fa98c5d94b5c1fffea987b")),
        whisper("medium", "Medium · 514 MB", "ggml-medium-q5_0.bin", 514, None),
        whisper("large-v3-turbo", "Large v3 Turbo · 547 MB", "ggml-large-v3-turbo-q5_0.bin", 547, None),
        SpeechModelSpec {
            id: SHERPA_MODEL_ID.to_string(),
            kind: SpeechModelKind::SherpaStreaming,
            label: format!("Zipformer 流式双语（中英）· {sherpa_size_mb} MB"),
            size_mb: sherpa_size_mb,
            files: sherpa_files,
        },
        SpeechModelSpec {
            id: SPEAKER_MODEL_ID.to_string(),
            kind: SpeechModelKind::SpeakerEmbedding,
            label: "3D-Speaker 声纹嵌入 · 38 MB".to_string(),
            size_mb: 38,
            files: vec![ModelFileSpec {
                file_name: SPEAKER_MODEL_FILE.to_string(),
                url_name: SPEAKER_MODEL_URL.to_string(),
                size_mb: 38,
                sha256: None,
            }],
        },
    ]
}

static SPECS: LazyLock<Vec<SpeechModelSpec>> = LazyLock::new(build_specs);

pub fn specs() -> &'static [SpeechModelSpec] {
    SPECS.as_slice()
}

pub fn find_spec(id: &str) -> Option<&'static SpeechModelSpec> {
    specs().iter().find(|spec| spec.id == id)
}

pub fn model_dir(spec: &SpeechModelSpec) -> PathBuf {
    let root = paths::models_dir();
    match spec.kind {
        SpeechModelKind::Whisper => root,
        SpeechModelKind::SherpaStreaming => root.join("sherpa").join(&spec.id),
        SpeechModelKind::SpeakerEmbedding => root.join("speaker").join(&spec.id),
    }
}

pub fn model_file_path(spec: &SpeechModelSpec, file_name: &str) -> PathBuf {
    model_dir(spec).join(file_name)
}

/// 校验文件大小是否落在预期兆字节数的 95%–105% 区间内；预期为 0（极小文件）时只要求非空。
pub fn size_within_tolerance(actual_bytes: u64, expected_mb: u32) -> bool {
    if expected_mb == 0 {
        return actual_bytes > 0;
    }
    let expected = u64::from(expected_mb) * 1024 * 1024;
    (expected * 95 / 100..=expected * 105 / 100).contains(&actual_bytes)
}

pub fn is_downloaded(spec: &SpeechModelSpec) -> bool {
    spec.files.iter().all(|file| {
        let path = model_file_path(spec, &file.file_name);
        std::fs::metadata(&path).map(|meta| meta.is_file() && size_within_tolerance(meta.len(), file.size_mb)).unwrap_or(false)
    })
}

pub fn hf_url(repo: &str, file_name: &str, source: ModelDownloadSource) -> String {
    let host = match source {
        ModelDownloadSource::Official => "https://huggingface.co",
        ModelDownloadSource::Mirror => "https://hf-mirror.com",
    };
    format!("{host}/{repo}/resolve/main/{file_name}")
}

/// 模型的下载地址；GitHub 托管文件没有 HF 镜像，忽略 mirror 始终回退到官方地址。
pub fn file_url(spec: &SpeechModelSpec, file: &ModelFileSpec, source: ModelDownloadSource) -> String {
    match spec.kind {
        SpeechModelKind::Whisper => hf_url(WHISPER_REPO, &file.url_name, source),
        SpeechModelKind::SherpaStreaming => hf_url(SHERPA_REPO, &file.url_name, source),
        SpeechModelKind::SpeakerEmbedding => file.url_name.clone(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashSet;

    #[test]
    fn specs_have_unique_ids_positive_sizes_and_expected_files() {
        let specs = specs();
        let ids: HashSet<&str> = specs.iter().map(|spec| spec.id.as_str()).collect();
        assert_eq!(ids.len(), specs.len(), "模型 id 不能重复");
        for spec in specs {
            assert!(spec.size_mb > 0, "{} 大小应为正", spec.id);
            assert!(!spec.files.is_empty(), "{} 应包含文件", spec.id);
            assert!(!spec.label.trim().is_empty());
            let files_sum: u32 = spec.files.iter().map(|file| file.size_mb).sum();
            assert_eq!(spec.size_mb, files_sum, "{} 的 size_mb 应等于文件大小之和", spec.id);
            for file in &spec.files {
                assert!(!file.file_name.is_empty());
                assert!(!file.url_name.is_empty());
            }
        }
        assert_eq!(specs.len(), 7);
    }

    #[test]
    fn find_spec_resolves_whisper_sherpa_and_speaker_models() {
        for id in ["tiny", "base", "small", "medium", "large-v3-turbo"] {
            let spec = find_spec(id).unwrap_or_else(|| panic!("缺少 Whisper 模型 {id}"));
            assert_eq!(spec.kind, SpeechModelKind::Whisper);
            assert_eq!(spec.files.len(), 1);
            assert!(spec.files[0].file_name.starts_with("ggml-") && spec.files[0].file_name.ends_with(".bin"));
        }
        let sherpa = find_spec(SHERPA_MODEL_ID).unwrap();
        assert_eq!(sherpa.kind, SpeechModelKind::SherpaStreaming);
        assert_eq!(sherpa.files.len(), 4);
        assert!(sherpa.files.iter().any(|file| file.file_name == "tokens.txt"));
        let speaker = find_spec(SPEAKER_MODEL_ID).unwrap();
        assert_eq!(speaker.kind, SpeechModelKind::SpeakerEmbedding);
        assert_eq!(speaker.files[0].file_name, SPEAKER_MODEL_FILE);
        assert!(find_spec("no-such-model").is_none());
    }

    #[test]
    fn model_dir_layout_matches_contract() {
        let root = paths::models_dir();
        let whisper = find_spec("base").unwrap();
        assert_eq!(model_dir(whisper), root);
        assert_eq!(model_file_path(whisper, "ggml-base.bin"), root.join("ggml-base.bin"));
        let sherpa = find_spec(SHERPA_MODEL_ID).unwrap();
        assert_eq!(model_dir(sherpa), root.join("sherpa").join(SHERPA_MODEL_ID));
        assert_eq!(model_file_path(sherpa, "tokens.txt"), root.join("sherpa").join(SHERPA_MODEL_ID).join("tokens.txt"));
        let speaker = find_spec(SPEAKER_MODEL_ID).unwrap();
        assert_eq!(model_dir(speaker), root.join("speaker").join(SPEAKER_MODEL_ID));
    }

    #[test]
    fn download_urls_respect_source_and_model_kind() {
        assert_eq!(hf_url("repo/x", "file.bin", ModelDownloadSource::Official), "https://huggingface.co/repo/x/resolve/main/file.bin");
        assert_eq!(hf_url("repo/x", "file.bin", ModelDownloadSource::Mirror), "https://hf-mirror.com/repo/x/resolve/main/file.bin");
        let whisper = find_spec("tiny").unwrap();
        assert_eq!(file_url(whisper, &whisper.files[0], ModelDownloadSource::Official), format!("https://huggingface.co/{WHISPER_REPO}/resolve/main/ggml-tiny.bin"));
        let sherpa = find_spec(SHERPA_MODEL_ID).unwrap();
        assert!(file_url(sherpa, &sherpa.files[0], ModelDownloadSource::Mirror).starts_with("https://hf-mirror.com/"));
        let speaker = find_spec(SPEAKER_MODEL_ID).unwrap();
        assert_eq!(file_url(speaker, &speaker.files[0], ModelDownloadSource::Mirror), SPEAKER_MODEL_URL);
    }

    #[test]
    fn size_tolerance_is_five_percent_and_missing_files_are_not_downloaded() {
        let expected = 75u64 * 1024 * 1024;
        assert!(size_within_tolerance(expected, 75));
        assert!(size_within_tolerance(expected * 95 / 100, 75));
        assert!(size_within_tolerance(expected * 105 / 100, 75));
        assert!(!size_within_tolerance(expected * 94 / 100, 75));
        assert!(!size_within_tolerance(expected * 106 / 100, 75));
        assert!(!size_within_tolerance(0, 75));
        assert!(size_within_tolerance(1, 0));
        assert!(!size_within_tolerance(0, 0));
        let missing = SpeechModelSpec {
            id: "missing-test-model".into(),
            kind: SpeechModelKind::SherpaStreaming,
            label: "missing".into(),
            size_mb: 1,
            files: vec![ModelFileSpec { file_name: "never-exists.onnx".into(), url_name: "never-exists.onnx".into(), size_mb: 1, sha256: None }],
        };
        assert!(!is_downloaded(&missing));
    }
}

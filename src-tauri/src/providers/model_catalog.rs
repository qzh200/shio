//! 语音模型目录：Whisper 本地模型与 Sherpa 流式 X-ASR 识别模型的清单一览。
use crate::domain::model::{ModelFileSpec, SpeechModelKind, SpeechModelSpec};
use crate::domain::settings::ModelDownloadSource;
use crate::paths;
use std::path::PathBuf;
use std::sync::LazyLock;
pub const X_ASR_MODEL_ID: &str = "x-asr-480ms";
pub const WHISPER_REPO: &str = "ggerganov/whisper.cpp";
/// 官方 X-ASR 流式模型只发布在 GitHub Release 的 tar.bz2 归档；镜像源使用同字节内容的 Hugging Face 仓库（逐文件下载）。
const X_ASR_MIRROR_REPO: &str = "lorneluo/sherpa-onnx-x-asr-480ms-streaming-zipformer-transducer-zh-en-punct-int8-2026-06-05";
const X_ASR_ARCHIVE_NAME: &str = "sherpa-onnx-x-asr-480ms-streaming-zipformer-transducer-zh-en-punct-int8-2026-06-05.tar.bz2";
const X_ASR_ARCHIVE_URL: &str = "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-x-asr-480ms-streaming-zipformer-transducer-zh-en-punct-int8-2026-06-05.tar.bz2";
const X_ASR_ARCHIVE_BYTES: u64 = 133_895_136;
const X_ASR_ARCHIVE_SHA256: &str = "fa5f63d618e5a01526e275a358bb7772e403f84808a4769fba52cffd8160bf74";
/// 官方归档下载描述：下载并校验 tar.bz2 后只解出模型目录需要的文件。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ArchiveDownload { pub file_name: &'static str, pub url: &'static str, pub bytes: u64, pub sha256: &'static str }
fn file(file_name: &str, size_mb: u32, bytes: u64, sha256: Option<&str>) -> ModelFileSpec {
    ModelFileSpec { file_name: file_name.to_string(), url_name: file_name.to_string(), size_mb, bytes, sha256: sha256.map(str::to_string) }
}
fn whisper(id: &str, label: &str, file_name: &str, size_mb: u32, sha256: Option<&str>) -> SpeechModelSpec {
    let bytes = u64::from(size_mb) * 1024 * 1024;
    SpeechModelSpec { id: id.to_string(), kind: SpeechModelKind::Whisper, label: label.to_string(), size_mb, files: vec![file(file_name, size_mb, bytes, sha256)] }
}
fn build_specs() -> Vec<SpeechModelSpec> {
    let x_asr_files = vec![
        file("encoder.int8.onnx", 148, 155_278_641, Some("908596dcc137a73b95be908ca55e88caa1b3dbbe8027c171615f4b0609c5eb1e")),
        file("decoder.onnx", 11, 11_309_084, Some("a1cbc9eac2d5e3fb6617a218c67ad6daaa7f4e0fd225f08b2c22ab0413c8c257")),
        file("joiner.int8.onnx", 3, 2_581_422, Some("aedb7fa697b2ab43f20499826fff7c997eea7d67db77be97769aeeeb726e63b3")),
        file("tokens.txt", 0, 58_806, Some("b818a60878b9aae978cbb8ad594acbd403d76d1af2e31ef4197c84e2dbdba27c")),
    ];
    let x_asr_size_mb: u32 = x_asr_files.iter().map(|f| f.size_mb).sum();
    vec![
        whisper("large-v3-turbo", "Large v3 Turbo · 高精度 · 547 MB", "ggml-large-v3-turbo-q5_0.bin", 547, None),
        SpeechModelSpec {
            id: X_ASR_MODEL_ID.to_string(), kind: SpeechModelKind::Sherpa, label: format!("X-ASR 实时（中英，带标点）· 推荐 · {x_asr_size_mb} MB"), size_mb: x_asr_size_mb, files: x_asr_files,
        },
    ]
}
static SPECS: LazyLock<Vec<SpeechModelSpec>> = LazyLock::new(build_specs);
pub fn specs() -> &'static [SpeechModelSpec] { SPECS.as_slice() }
pub fn find_spec(id: &str) -> Option<&'static SpeechModelSpec> { specs().iter().find(|spec| spec.id == id) }
pub fn model_dir_in(root: &std::path::Path, spec: &SpeechModelSpec) -> PathBuf {
    match spec.kind {
        SpeechModelKind::Whisper => root.to_path_buf(),
        SpeechModelKind::Sherpa => root.join("sherpa").join(&spec.id),
    }
}
pub fn model_dir(spec: &SpeechModelSpec) -> PathBuf { model_dir_in(&paths::models_dir(), spec) }
pub fn model_file_path_in(root: &std::path::Path, spec: &SpeechModelSpec, file_name: &str) -> PathBuf { model_dir_in(root, spec).join(file_name) }
pub fn model_file_path(spec: &SpeechModelSpec, file_name: &str) -> PathBuf { model_dir(spec).join(file_name) }
/// 校验文件大小是否落在预期字节数的 95%–105% 区间内；预期为 0 时只要求非空。
pub fn size_within_tolerance(actual_bytes: u64, expected_bytes: u64) -> bool {
    if expected_bytes == 0 { return actual_bytes > 0; }
    (expected_bytes * 95 / 100..=expected_bytes * 105 / 100).contains(&actual_bytes)
}
pub fn is_downloaded_in(root: &std::path::Path, spec: &SpeechModelSpec) -> bool {
    spec.files.iter().all(|file| {
        let path = model_file_path_in(root, spec, &file.file_name);
        std::fs::metadata(&path).map(|meta| meta.is_file() && size_within_tolerance(meta.len(), file.bytes)).unwrap_or(false)
    })
}
pub fn is_downloaded(spec: &SpeechModelSpec) -> bool { is_downloaded_in(&paths::models_dir(), spec) }
pub fn hf_url(repo: &str, file_name: &str, source: ModelDownloadSource) -> String {
    let host = match source { ModelDownloadSource::Official => "https://huggingface.co", ModelDownloadSource::Mirror => "https://hf-mirror.com" };
    format!("{host}/{repo}/resolve/main/{file_name}")
}
/// 模型的逐文件下载地址（Whisper 走 whisper.cpp 仓库；Sherpa 走 X-ASR 的 Hugging Face 仓库，官方源由归档下载代替）。
pub fn file_url(spec: &SpeechModelSpec, file: &ModelFileSpec, source: ModelDownloadSource) -> String {
    match spec.kind {
        SpeechModelKind::Whisper => hf_url(WHISPER_REPO, &file.url_name, source),
        SpeechModelKind::Sherpa => hf_url(X_ASR_MIRROR_REPO, &file.url_name, source),
    }
}
/// 官方源下需要先下载 tar.bz2 归档再解包的模型；镜像源或其它模型返回 None（逐文件下载）。
pub fn archive_download(spec: &SpeechModelSpec, source: ModelDownloadSource) -> Option<ArchiveDownload> {
    (spec.id == X_ASR_MODEL_ID && source == ModelDownloadSource::Official).then_some(ArchiveDownload {
        file_name: X_ASR_ARCHIVE_NAME, url: X_ASR_ARCHIVE_URL, bytes: X_ASR_ARCHIVE_BYTES, sha256: X_ASR_ARCHIVE_SHA256,
    })
}
#[cfg(test)]
mod tests {
    use super::*; use std::collections::HashSet;
    #[test]
    fn specs_paths_urls_and_tolerance_match_contract() {
        let specs = specs();
        assert_eq!((specs.iter().map(|s| s.id.as_str()).collect::<HashSet<_>>().len(), specs.len()), (2, 2));
        for spec in specs {
            assert!(spec.size_mb > 0 && !spec.files.is_empty() && !spec.label.trim().is_empty() && spec.files.iter().all(|f| !f.file_name.is_empty() && !f.url_name.is_empty() && f.bytes > 0), "{}", spec.id);
        }
        let turbo = find_spec("large-v3-turbo").unwrap();
        assert!(turbo.kind == SpeechModelKind::Whisper && turbo.files.len() == 1 && turbo.files[0].file_name == "ggml-large-v3-turbo-q5_0.bin" && turbo.files[0].size_mb == 547 && turbo.files[0].bytes == 547 * 1024 * 1024 && turbo.label.contains("547 MB"));
        let x_asr = find_spec(X_ASR_MODEL_ID).unwrap();
        let root = paths::models_dir();
        assert!(x_asr.kind == SpeechModelKind::Sherpa && x_asr.files.len() == 4 && x_asr.label.contains("X-ASR") && x_asr.label.contains("162 MB"));
        for (name, bytes) in [("encoder.int8.onnx", 155_278_641u64), ("decoder.onnx", 11_309_084), ("joiner.int8.onnx", 2_581_422), ("tokens.txt", 58_806)] {
            let file = x_asr.files.iter().find(|f| f.file_name == name).unwrap_or_else(|| panic!("缺少 {name}"));
            assert!(file.bytes == bytes && file.sha256.as_deref().is_some_and(|sha| sha.len() == 64), "{name}");
            assert!(size_within_tolerance(bytes, file.bytes) && size_within_tolerance(bytes * 95 / 100, file.bytes) && !size_within_tolerance(bytes * 94 / 100, file.bytes));
        }
        assert_eq!((model_dir(x_asr), file_url(x_asr, &x_asr.files[0], ModelDownloadSource::Mirror)), (root.join("sherpa").join(X_ASR_MODEL_ID), format!("https://hf-mirror.com/{X_ASR_MIRROR_REPO}/resolve/main/encoder.int8.onnx")));
        let archive = archive_download(x_asr, ModelDownloadSource::Official).expect("官方源应走归档下载");
        assert!(archive.url.starts_with("https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/") && archive.file_name.ends_with(".tar.bz2") && archive.bytes == 133_895_136 && archive.sha256.len() == 64);
        assert!(archive_download(x_asr, ModelDownloadSource::Mirror).is_none() && archive_download(turbo, ModelDownloadSource::Official).is_none());
        assert_eq!(serde_json::to_value(SpeechModelKind::Sherpa).unwrap(), "sherpa");
        assert!(find_spec("no-such-model").is_none());
        assert_eq!((model_dir(turbo).as_path(), model_file_path(turbo, "ggml-large-v3-turbo-q5_0.bin")), (root.as_path(), root.join("ggml-large-v3-turbo-q5_0.bin")));
        assert_eq!((model_file_path(x_asr, "tokens.txt")), root.join("sherpa").join(X_ASR_MODEL_ID).join("tokens.txt"));
        assert_eq!((hf_url("repo/x", "file.bin", ModelDownloadSource::Official), hf_url("repo/x", "file.bin", ModelDownloadSource::Mirror)), ("https://huggingface.co/repo/x/resolve/main/file.bin".into(), "https://hf-mirror.com/repo/x/resolve/main/file.bin".into()));
        assert_eq!(file_url(turbo, &turbo.files[0], ModelDownloadSource::Official), format!("https://huggingface.co/{WHISPER_REPO}/resolve/main/ggml-large-v3-turbo-q5_0.bin"));
        let expected = 75u64 * 1024 * 1024;
        assert!(size_within_tolerance(expected, expected) && size_within_tolerance(expected * 95 / 100, expected) && size_within_tolerance(expected * 105 / 100, expected) && !size_within_tolerance(expected * 94 / 100, expected) && !size_within_tolerance(expected * 106 / 100, expected) && size_within_tolerance(1, 0) && !size_within_tolerance(0, 0));
        let missing = SpeechModelSpec { id: "missing-test-model".into(), kind: SpeechModelKind::Sherpa, label: "missing".into(), size_mb: 1, files: vec![ModelFileSpec { file_name: "never-exists.onnx".into(), url_name: "never-exists.onnx".into(), size_mb: 1, bytes: 1024 * 1024, sha256: None }] }; assert!(!is_downloaded(&missing));
    }
}

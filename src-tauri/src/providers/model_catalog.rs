//! 语音模型目录：Whisper 本地模型与 Sherpa 本地模型（X-ASR-zh-en 离线、Qwen3-ASR 0.6B/1.7B 高精度离线），全部支持 GPU 推理。
use crate::domain::model::{ModelFileSpec, SpeechModelKind, SpeechModelSpec};
use crate::domain::settings::ModelDownloadSource;
use crate::paths;
use std::path::PathBuf;
use std::sync::LazyLock;
pub const X_ASR_ZH_EN_MODEL_ID: &str = "x-asr-zh-en";
pub const QWEN3_MODEL_ID: &str = "qwen3-asr-0.6b";
pub const QWEN3_1_7B_MODEL_ID: &str = "qwen3-asr-1.7b";
pub const WHISPER_REPO: &str = "ggerganov/whisper.cpp";
/// X-ASR-zh-en 离线模型只发布在官方 GitHub Release 的 tar.bz2 归档（无 HF 镜像仓库），下载时两种下载源都走归档。
const X_ASR_ZH_EN_ARCHIVE_NAME: &str = "sherpa-onnx-x-asr-zipformer-transducer-zh-en-punct-int8-2026-06-03.tar.bz2";
const X_ASR_ZH_EN_ARCHIVE_URL: &str = "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-x-asr-zipformer-transducer-zh-en-punct-int8-2026-06-03.tar.bz2";
const X_ASR_ZH_EN_ARCHIVE_BYTES: u64 = 136_396_739;
const X_ASR_ZH_EN_ARCHIVE_SHA256: &str = "5d02c36d7b44e886b7c8f0d8e051f8713acab96c264bb6ef9e718be39a6a2224";
/// Qwen3-ASR 0.6B 只有官方 GitHub Release 归档（无 HF 镜像仓库），下载时两种下载源都走归档。
const QWEN3_ARCHIVE_NAME: &str = "sherpa-onnx-qwen3-asr-0.6B-int8-2026-03-25.tar.bz2";
const QWEN3_ARCHIVE_URL: &str = "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-qwen3-asr-0.6B-int8-2026-03-25.tar.bz2";
const QWEN3_ARCHIVE_BYTES: u64 = 878_702_423;
const QWEN3_ARCHIVE_SHA256: &str = "393f8a14e2f5fb96746aaab342997a40641001fbd5bf9592a080a8329178ee96";
/// Qwen3-ASR 1.7B 只有 ModelScope 上的单文件 int8 导出（k2-fsa 文档指向该仓库），逐文件下载时两种下载源都走 ModelScope。
const QWEN3_1_7B_REPO: &str = "zengshuishui/Qwen3-ASR-onnx";
const QWEN3_1_7B_REVISION: &str = "master";
/// 官方归档下载描述：下载并校验 tar.bz2 后只解出模型目录需要的文件。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ArchiveDownload { pub file_name: &'static str, pub url: &'static str, pub bytes: u64, pub sha256: &'static str }
fn file(file_name: &str, size_mb: u32, bytes: u64, sha256: Option<&str>) -> ModelFileSpec {
    ModelFileSpec { file_name: file_name.to_string(), url_name: file_name.to_string(), size_mb, bytes, sha256: sha256.map(str::to_string) }
}
fn remote_file(file_name: &str, url_name: &str, size_mb: u32, bytes: u64, sha256: &str) -> ModelFileSpec {
    ModelFileSpec { file_name: file_name.to_string(), url_name: url_name.to_string(), size_mb, bytes, sha256: Some(sha256.to_string()) }
}
fn whisper(id: &str, label: &str, file_name: &str, size_mb: u32, sha256: Option<&str>) -> SpeechModelSpec {
    let bytes = u64::from(size_mb) * 1024 * 1024;
    SpeechModelSpec { id: id.to_string(), kind: SpeechModelKind::Whisper, label: label.to_string(), size_mb, files: vec![file(file_name, size_mb, bytes, sha256)] }
}
fn build_specs() -> Vec<SpeechModelSpec> {
    let x_asr_zh_en_files = vec![
        file("encoder-epoch-99-avg-1.int8.onnx", 154, 161_015_713, Some("7f6aa62056efd8af9da13e0faa81cd3f284d2fb2e3b63de56fd2dfd3450910dc")),
        file("decoder-epoch-99-avg-1.onnx", 11, 11_309_084, Some("72f47405d3c1033bebccbef82f90071e7b4ba3e71b9c986f2b74244b25723aed")),
        file("joiner-epoch-99-avg-1.int8.onnx", 3, 2_581_422, Some("aedb7fa697b2ab43f20499826fff7c997eea7d67db77be97769aeeeb726e63b3")),
        file("tokens.txt", 0, 58_806, Some("b818a60878b9aae978cbb8ad594acbd403d76d1af2e31ef4197c84e2dbdba27c")),
    ];
    let x_asr_zh_en_size_mb: u32 = x_asr_zh_en_files.iter().map(|f| f.size_mb).sum();
    let qwen3_files = vec![
        file("conv_frontend.onnx", 42, 44_148_281, Some("d22dc4423e0940e49884e903d2ea2f7e5567c14fc1aed97e4e26d6b8f208ef9e")),
        file("encoder.int8.onnx", 174, 182_491_662, Some("60748d3e6744a57c9c91e1b17424a6c2990567e8adceb0783940c03ed98fa9d9")),
        file("decoder.int8.onnx", 721, 755_914_231, Some("4f6885be5959ae26af3089d38ee7972c5fafbeeb1cf8d5e76eab6d8b61ca5771")),
        file("tokenizer/merges.txt", 2, 1_671_853, Some("8831e4f1a044471340f7c0a83d7bd71306a5b867e95fd870f74d0c5308a904d5")),
        file("tokenizer/tokenizer_config.json", 0, 12_487, Some("4942d005604266809309cabc9f4e9cb89ce855d59b14681fdc0e1cc62ea26c4c")),
        file("tokenizer/vocab.json", 3, 2_776_833, Some("ca10d7e9fb3ed18575dd1e277a2579c16d108e32f27439684afa0e10b1440910")),
    ];
    let qwen3_1_7b_files = vec![
        remote_file("conv_frontend.onnx", "model_1.7B/conv_frontend.onnx", 46, 48_080_441, "fa894a4ba53da6a4238f2a6ca0b09362e505d39cecbd646051b033e2e8d7e2fb"),
        remote_file("encoder.int8.onnx", "model_1.7B/encoder.int8.onnx", 300, 314_222_162, "436fbd910a0c8914851e5ac1354e807be9f283d08a5da728adaa609731c41469"),
        remote_file("decoder.int8.onnx", "model_1.7B/decoder.int8.onnx", 1943, 2_037_458_645, "c43c853fa6e97d08365cb8a5502b360b595cd43c00dc60e4d8ca7cc18cad460b"),
        remote_file("tokenizer/merges.txt", "tokenizer/merges.txt", 2, 1_671_853, "8831e4f1a044471340f7c0a83d7bd71306a5b867e95fd870f74d0c5308a904d5"),
        remote_file("tokenizer/tokenizer_config.json", "tokenizer/tokenizer_config.json", 0, 12_487, "4942d005604266809309cabc9f4e9cb89ce855d59b14681fdc0e1cc62ea26c4c"),
        remote_file("tokenizer/vocab.json", "tokenizer/vocab.json", 3, 2_776_833, "ca10d7e9fb3ed18575dd1e277a2579c16d108e32f27439684afa0e10b1440910"),
    ];
    vec![
        whisper("large-v3-turbo", "Large v3 Turbo · 高精度 · 547 MB", "ggml-large-v3-turbo-q5_0.bin", 547, None),
        SpeechModelSpec {
            id: X_ASR_ZH_EN_MODEL_ID.to_string(), kind: SpeechModelKind::Sherpa, label: format!("X-ASR-zh-en · 推荐（中英，带标点）· {x_asr_zh_en_size_mb} MB"), size_mb: x_asr_zh_en_size_mb, files: x_asr_zh_en_files,
        },
        SpeechModelSpec {
            id: QWEN3_MODEL_ID.to_string(), kind: SpeechModelKind::Sherpa, label: "Qwen3-ASR 0.6B · 高精度分段 · 941 MB".to_string(), size_mb: 941, files: qwen3_files,
        },
        SpeechModelSpec {
            id: QWEN3_1_7B_MODEL_ID.to_string(), kind: SpeechModelKind::Sherpa, label: "Qwen3-ASR 1.7B · 最高精度 · 2294 MB".to_string(), size_mb: 2294, files: qwen3_1_7b_files,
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
/// 模型的逐文件下载地址（Whisper 走 whisper.cpp 仓库；X-ASR-zh-en 与 Qwen3-ASR 0.6B 走官方归档；Qwen3-ASR 1.7B 走 ModelScope 单文件导出）。
pub fn file_url(spec: &SpeechModelSpec, file: &ModelFileSpec, source: ModelDownloadSource) -> String {
    match spec.kind {
        SpeechModelKind::Whisper => hf_url(WHISPER_REPO, &file.url_name, source),
        SpeechModelKind::Sherpa if spec.id == QWEN3_MODEL_ID => QWEN3_ARCHIVE_URL.to_string(),
        SpeechModelKind::Sherpa if spec.id == QWEN3_1_7B_MODEL_ID => format!("https://modelscope.cn/models/{QWEN3_1_7B_REPO}/resolve/{QWEN3_1_7B_REVISION}/{}", file.url_name),
        SpeechModelKind::Sherpa => X_ASR_ZH_EN_ARCHIVE_URL.to_string(),
    }
}
/// 需要先下载 tar.bz2 归档再解包的模型（两种下载源都走归档）；其它模型返回 None（逐文件下载）。
pub fn archive_download(spec: &SpeechModelSpec, _source: ModelDownloadSource) -> Option<ArchiveDownload> {
    if spec.id == QWEN3_MODEL_ID {
        return Some(ArchiveDownload { file_name: QWEN3_ARCHIVE_NAME, url: QWEN3_ARCHIVE_URL, bytes: QWEN3_ARCHIVE_BYTES, sha256: QWEN3_ARCHIVE_SHA256 });
    }
    (spec.id == X_ASR_ZH_EN_MODEL_ID).then_some(ArchiveDownload {
        file_name: X_ASR_ZH_EN_ARCHIVE_NAME, url: X_ASR_ZH_EN_ARCHIVE_URL, bytes: X_ASR_ZH_EN_ARCHIVE_BYTES, sha256: X_ASR_ZH_EN_ARCHIVE_SHA256,
    })
}
/// GPU 加速（onnxruntime CUDA EP）需要的 CUDA 12 / cuDNN 9 运行库：下载 PyPI 上的 NVIDIA wheel（zip）并解出其中全部 DLL 到数据目录 runtime/cuda。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CudaRuntimeWheel { pub file_name: String, pub url: String, pub bytes: u64, pub sha256: String }
fn cuda_wheel(file_name: &str, url: &str, bytes: u64, sha256: &str) -> CudaRuntimeWheel {
    CudaRuntimeWheel { file_name: file_name.to_string(), url: url.to_string(), bytes, sha256: sha256.to_string() }
}
static CUDA_RUNTIME_WHEELS: LazyLock<Vec<CudaRuntimeWheel>> = LazyLock::new(|| vec![
    cuda_wheel("nvidia_cuda_runtime_cu12-12.9.79-py3-none-win_amd64.whl", "https://files.pythonhosted.org/packages/59/df/e7c3a360be4f7b93cee39271b792669baeb3846c58a4df6dfcf187a7ffab/nvidia_cuda_runtime_cu12-12.9.79-py3-none-win_amd64.whl", 3_591_604, "8e018af8fa02363876860388bd10ccb89eb9ab8fb0aa749aaf58430a9f7c4891"),
    cuda_wheel("nvidia_cublas_cu12-12.9.2.10-py3-none-win_amd64.whl", "https://files.pythonhosted.org/packages/20/e2/fc9a0e985249d873150276d5afb02e39a66817fedbf1a385724393e505ed/nvidia_cublas_cu12-12.9.2.10-py3-none-win_amd64.whl", 553_162_896, "623f43027d40d44ceadf0043f002bd25cf353e8f13ce90b9a87057019f560661"),
    cuda_wheel("nvidia_cufft_cu12-11.4.1.4-py3-none-win_amd64.whl", "https://files.pythonhosted.org/packages/20/ee/29955203338515b940bd4f60ffdbc073428f25ef9bfbce44c9a066aedc5c/nvidia_cufft_cu12-11.4.1.4-py3-none-win_amd64.whl", 200_067_309, "8e5bfaac795e93f80611f807d42844e8e27e340e0cde270dcb6c65386d795b80"),
    cuda_wheel("nvidia_cuda_nvrtc_cu12-12.9.86-py3-none-win_amd64.whl", "https://files.pythonhosted.org/packages/52/de/823919be3b9d0ccbf1f784035423c5f18f4267fb0123558d58b813c6ec86/nvidia_cuda_nvrtc_cu12-12.9.86-py3-none-win_amd64.whl", 76_408_187, "72972ebdcf504d69462d3bcd67e7b81edd25d0fb85a2c46d3ea3517666636349"),
    cuda_wheel("nvidia_cudnn_cu12-9.29.0.40-py3-none-win_amd64.whl", "https://files.pythonhosted.org/packages/3e/fe/ed733d2337cdde5af83f6520778c90d5fe6bd5e5cbca16e368e8392ae5f8/nvidia_cudnn_cu12-9.29.0.40-py3-none-win_amd64.whl", 698_319_054, "69e3b98a4307d9981cdb9503e252a9c7d1d760ded838b5728db98b714ba97088"),
]);
pub fn cuda_runtime_wheels() -> &'static [CudaRuntimeWheel] { CUDA_RUNTIME_WHEELS.as_slice() }
pub fn cuda_runtime_dir_in(data_dir: &std::path::Path) -> PathBuf { data_dir.join("runtime").join("cuda") }
#[cfg(test)]
mod tests {
    use super::*; use std::collections::HashSet;
    #[test]
    fn specs_paths_urls_and_tolerance_match_contract() {
        let specs = specs();
        assert_eq!((specs.iter().map(|s| s.id.as_str()).collect::<HashSet<_>>().len(), specs.len()), (4, 4));
        for spec in specs {
            assert!(spec.size_mb > 0 && !spec.files.is_empty() && !spec.label.trim().is_empty() && spec.files.iter().all(|f| !f.file_name.is_empty() && !f.url_name.is_empty() && f.bytes > 0), "{}", spec.id);
        }
        let turbo = find_spec("large-v3-turbo").unwrap();
        assert!(turbo.kind == SpeechModelKind::Whisper && turbo.files.len() == 1 && turbo.files[0].file_name == "ggml-large-v3-turbo-q5_0.bin" && turbo.files[0].size_mb == 547 && turbo.files[0].bytes == 547 * 1024 * 1024 && turbo.label.contains("547 MB"));
        let x_asr = find_spec(X_ASR_ZH_EN_MODEL_ID).unwrap();
        let root = paths::models_dir();
        assert!(x_asr.kind == SpeechModelKind::Sherpa && x_asr.files.len() == 4 && x_asr.label.contains("X-ASR-zh-en") && x_asr.label.contains("168 MB"));
        for (name, bytes) in [("encoder-epoch-99-avg-1.int8.onnx", 161_015_713u64), ("decoder-epoch-99-avg-1.onnx", 11_309_084), ("joiner-epoch-99-avg-1.int8.onnx", 2_581_422), ("tokens.txt", 58_806)] {
            let file = x_asr.files.iter().find(|f| f.file_name == name).unwrap_or_else(|| panic!("缺少 {name}"));
            assert!(file.bytes == bytes && file.sha256.as_deref().is_some_and(|sha| sha.len() == 64), "{name}");
            assert!(size_within_tolerance(bytes, file.bytes) && size_within_tolerance(bytes * 95 / 100, file.bytes) && !size_within_tolerance(bytes * 94 / 100, file.bytes));
        }
        assert_eq!(x_asr.files.iter().map(|f| f.bytes).sum::<u64>(), 174_965_025);
        assert_eq!((model_dir(x_asr), file_url(x_asr, &x_asr.files[0], ModelDownloadSource::Mirror)), (root.join("sherpa").join(X_ASR_ZH_EN_MODEL_ID), X_ASR_ZH_EN_ARCHIVE_URL.to_string()));
        let qwen3 = find_spec(QWEN3_MODEL_ID).unwrap();
        assert!(qwen3.kind == SpeechModelKind::Sherpa && qwen3.files.len() == 6 && qwen3.label.contains("Qwen3-ASR") && qwen3.label.contains("941 MB"));
        assert_eq!(qwen3.files.iter().map(|f| f.bytes).sum::<u64>(), 987_015_347);
        for name in ["conv_frontend.onnx", "encoder.int8.onnx", "decoder.int8.onnx", "tokenizer/merges.txt", "tokenizer/tokenizer_config.json", "tokenizer/vocab.json"] {
            let file = qwen3.files.iter().find(|f| f.file_name == name).unwrap_or_else(|| panic!("缺少 {name}"));
            assert!(file.sha256.as_deref().is_some_and(|sha| sha.len() == 64), "{name}");
        }
        assert_eq!(model_dir(qwen3), root.join("sherpa").join(QWEN3_MODEL_ID));
        let qwen3_17b = find_spec(QWEN3_1_7B_MODEL_ID).unwrap();
        assert!(qwen3_17b.kind == SpeechModelKind::Sherpa && qwen3_17b.files.len() == 6 && qwen3_17b.label.contains("1.7B") && qwen3_17b.label.contains("2294 MB"));
        assert_eq!(qwen3_17b.files.iter().map(|f| f.bytes).sum::<u64>(), 2_404_222_421);
        assert_eq!(model_dir(qwen3_17b), root.join("sherpa").join(QWEN3_1_7B_MODEL_ID));
        for name in ["conv_frontend.onnx", "encoder.int8.onnx", "decoder.int8.onnx", "tokenizer/merges.txt", "tokenizer/tokenizer_config.json", "tokenizer/vocab.json"] {
            let file = qwen3_17b.files.iter().find(|f| f.file_name == name).unwrap_or_else(|| panic!("缺少 {name}"));
            assert!(file.sha256.as_deref().is_some_and(|sha| sha.len() == 64), "{name}");
        }
        let decoder = qwen3_17b.files.iter().find(|f| f.file_name == "decoder.int8.onnx").unwrap();
        for source in [ModelDownloadSource::Official, ModelDownloadSource::Mirror] {
            assert_eq!(file_url(qwen3_17b, decoder, source), "https://modelscope.cn/models/zengshuishui/Qwen3-ASR-onnx/resolve/master/model_1.7B/decoder.int8.onnx");
            assert!(archive_download(qwen3_17b, source).is_none());
        }
        assert_eq!(model_file_path(qwen3, "tokenizer/vocab.json"), root.join("sherpa").join(QWEN3_MODEL_ID).join("tokenizer/vocab.json"));
        for source in [ModelDownloadSource::Official, ModelDownloadSource::Mirror] {
            let archive = archive_download(qwen3, source).expect("Qwen3 两种下载源都应走官方归档");
            assert!(archive.url.ends_with(QWEN3_ARCHIVE_NAME) && archive.bytes == QWEN3_ARCHIVE_BYTES && archive.sha256 == QWEN3_ARCHIVE_SHA256);
        }
        for source in [ModelDownloadSource::Official, ModelDownloadSource::Mirror] {
            let archive = archive_download(x_asr, source).expect("X-ASR-zh-en 两种下载源都应走官方归档");
            assert!(archive.url == X_ASR_ZH_EN_ARCHIVE_URL && archive.file_name == X_ASR_ZH_EN_ARCHIVE_NAME && archive.bytes == 136_396_739 && archive.sha256 == X_ASR_ZH_EN_ARCHIVE_SHA256);
        }
        assert!(archive_download(turbo, ModelDownloadSource::Official).is_none());
        assert_eq!(serde_json::to_value(SpeechModelKind::Sherpa).unwrap(), "sherpa");
        assert!(find_spec("no-such-model").is_none());
        assert_eq!((model_dir(turbo).as_path(), model_file_path(turbo, "ggml-large-v3-turbo-q5_0.bin")), (root.as_path(), root.join("ggml-large-v3-turbo-q5_0.bin")));
        assert_eq!((model_file_path(x_asr, "tokens.txt")), root.join("sherpa").join(X_ASR_ZH_EN_MODEL_ID).join("tokens.txt"));
        assert_eq!((hf_url("repo/x", "file.bin", ModelDownloadSource::Official), hf_url("repo/x", "file.bin", ModelDownloadSource::Mirror)), ("https://huggingface.co/repo/x/resolve/main/file.bin".into(), "https://hf-mirror.com/repo/x/resolve/main/file.bin".into()));
        assert_eq!(file_url(turbo, &turbo.files[0], ModelDownloadSource::Official), format!("https://huggingface.co/{WHISPER_REPO}/resolve/main/ggml-large-v3-turbo-q5_0.bin"));
        let expected = 75u64 * 1024 * 1024;
        assert!(size_within_tolerance(expected, expected) && size_within_tolerance(expected * 95 / 100, expected) && size_within_tolerance(expected * 105 / 100, expected) && !size_within_tolerance(expected * 94 / 100, expected) && !size_within_tolerance(expected * 106 / 100, expected) && size_within_tolerance(1, 0) && !size_within_tolerance(0, 0));
        let missing = SpeechModelSpec { id: "missing-test-model".into(), kind: SpeechModelKind::Sherpa, label: "missing".into(), size_mb: 1, files: vec![ModelFileSpec { file_name: "never-exists.onnx".into(), url_name: "never-exists.onnx".into(), size_mb: 1, bytes: 1024 * 1024, sha256: None }] }; assert!(!is_downloaded(&missing));
        let wheels = cuda_runtime_wheels();
        assert_eq!(wheels.len(), 5);
        assert!(wheels.iter().all(|w| w.url.starts_with("https://files.pythonhosted.org/") && w.file_name.ends_with(".whl") && w.bytes > 1_000_000 && w.sha256.len() == 64));
        assert_eq!(cuda_runtime_dir_in(&root), root.join("runtime").join("cuda"));
    }
}

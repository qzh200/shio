//! 语音模型目录（Whisper / Sherpa 流式识别 / 说话人分离）的类型定义。
use serde::{Deserialize, Serialize};
use ts_rs::TS;
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum SpeechModelKind {
    Whisper,
    SherpaStreaming,
    SpeakerEmbedding,
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ModelFileSpec {
    pub file_name: String,
    pub url_name: String,
    pub size_mb: u32,
    pub sha256: Option<String>,
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct SpeechModelSpec {
    pub id: String,
    pub kind: SpeechModelKind,
    pub label: String,
    pub size_mb: u32,
    pub files: Vec<ModelFileSpec>,
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct SpeechModelStatus {
    pub id: String,
    pub kind: SpeechModelKind,
    pub label: String,
    pub dir: String,
    pub downloaded: bool,
    pub size_bytes: u64,
    pub active: bool,
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct BenchmarkResult {
    pub model_id: String,
    pub elapsed_ms: u32,
    pub text: String,
    pub detected_language: Option<String>,
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ModelRecommendation {
    pub recommended_id: String,
    pub reason: String,
    pub alternatives: Vec<String>,
}

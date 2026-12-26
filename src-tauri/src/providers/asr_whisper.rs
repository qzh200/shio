//! 本地 whisper.cpp 语音识别（whisper-rs）。
use crate::audio::pcm;
use crate::domain::error::AppResult;
use crate::providers::{provider_error, AsrInput, AsrOutput, AsrProvider};
use async_trait::async_trait;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use whisper_rs::{FullParams, SamplingStrategy, WhisperContext, WhisperContextParameters};
const PROVIDER_NAME: &str = "whisper_local";
const N_THREADS: i32 = 4;
pub struct WhisperLocalAsr {
    model_path: PathBuf,
    context: Mutex<Option<Arc<WhisperContext>>>,
}
impl WhisperLocalAsr {
    pub fn new(model_path: PathBuf) -> Self {
        Self { model_path, context: Mutex::new(None) }
    }
    fn context(&self) -> AppResult<Arc<WhisperContext>> {
        let guard = self.context.lock();
        let mut guard = guard.map_err(|_| provider_error(PROVIDER_NAME, "Whisper 模型缓存锁已失效"))?;
        if let Some(ctx) = guard.as_ref() {
            return Ok(Arc::clone(ctx));
        }
        if !self.model_path.is_file() {
            let path = self.model_path.display();
            let msg = format!("未找到 Whisper 模型：{path}，请先在设置中下载或选择模型");
            return Err(provider_error(PROVIDER_NAME, msg));
        }
        let path = &self.model_path;
        let params = WhisperContextParameters::default();
        let ctx = WhisperContext::new_with_params(path, params).map_err(|e| {
            let msg = format!("加载 Whisper 模型失败（{}）：{e}", path.display());
            provider_error(PROVIDER_NAME, msg)
        })?;
        let ctx = Arc::new(ctx);
        *guard = Some(Arc::clone(&ctx));
        Ok(ctx)
    }
}
#[async_trait]
impl AsrProvider for WhisperLocalAsr {
    fn name(&self) -> &'static str {
        PROVIDER_NAME
    }
    async fn transcribe(&self, input: AsrInput) -> AppResult<AsrOutput> {
        let ctx = self.context()?;
        let AsrInput { wav, language, prompt } = input;
        let (samples, rate) = pcm::decode_wav_mono(&wav)?;
        let samples = if rate == pcm::TARGET_SAMPLE_RATE { samples } else { pcm::resample_linear(&samples, rate, pcm::TARGET_SAMPLE_RATE) };
        let detected_language = language.clone();
        let text = tokio::task::spawn_blocking(move || -> AppResult<String> {
            let mut state = ctx.create_state().map_err(|e| provider_error(PROVIDER_NAME, format!("创建 Whisper 识别状态失败：{e}")))?;
            let mut params = FullParams::new(SamplingStrategy::Greedy { best_of: 1 });
            params.set_n_threads(N_THREADS);
            params.set_language(language.as_deref());
            params.set_translate(false);
            params.set_no_context(true);
            if let Some(prompt) = prompt.as_deref().map(str::trim).filter(|p| !p.is_empty()) {
                params.set_initial_prompt(prompt);
            }
            params.set_suppress_blank(true);
            params.set_print_special(false);
            params.set_print_progress(false);
            params.set_print_realtime(false);
            params.set_print_timestamps(false);
            state.full(params, &samples).map_err(|e| provider_error(PROVIDER_NAME, format!("Whisper 识别失败：{e}")))?;
            let mut text = String::new();
            for segment in state.as_iter() {
                let piece = segment.to_str_lossy().map_err(|e| provider_error(PROVIDER_NAME, format!("Whisper 结果解码失败：{e}")))?;
                text.push_str(&piece);
            }
            Ok(text.trim().to_string())
        })
        .await
        .map_err(|e| provider_error(PROVIDER_NAME, format!("Whisper 识别任务异常终止：{e}")))??;
        Ok(AsrOutput { text, detected_language })
    }
}

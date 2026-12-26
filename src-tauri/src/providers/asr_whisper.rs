//! 本地 whisper.cpp 语音识别（whisper-rs）。

use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use async_trait::async_trait;
use whisper_rs::{FullParams, SamplingStrategy, WhisperContext, WhisperContextParameters};

use crate::audio::pcm;
use crate::domain::error::{AppError, AppResult};
use crate::providers::{AsrInput, AsrOutput, AsrProvider};

const PROVIDER_NAME: &str = "whisper_local";
const N_THREADS: i32 = 4;

pub struct WhisperLocalAsr {
    model_path: PathBuf,
    context: Mutex<Option<Arc<WhisperContext>>>,
}

impl WhisperLocalAsr {
    pub fn new(model_path: PathBuf) -> Self {
        Self {
            model_path,
            context: Mutex::new(None),
        }
    }

    /// 返回缓存的识别上下文；模型缺失或加载失败时返回带 `whisper_local` 服务商名的错误。
    fn context(&self) -> AppResult<Arc<WhisperContext>> {
        let mut guard = self
            .context
            .lock()
            .map_err(|_| provider_error("Whisper 模型缓存锁已失效"))?;
        if let Some(ctx) = guard.as_ref() {
            return Ok(Arc::clone(ctx));
        }
        if !self.model_path.is_file() {
            return Err(provider_error(format!(
                "未找到 Whisper 模型：{}，请先在设置中下载或选择模型",
                self.model_path.display()
            )));
        }
        let ctx =
            WhisperContext::new_with_params(&self.model_path, WhisperContextParameters::default())
                .map_err(|e| {
                    provider_error(format!(
                        "加载 Whisper 模型失败（{}）：{e}",
                        self.model_path.display()
                    ))
                })?;
        let ctx = Arc::new(ctx);
        *guard = Some(Arc::clone(&ctx));
        Ok(ctx)
    }
}

fn provider_error(message: impl Into<String>) -> AppError {
    AppError::Provider {
        provider: PROVIDER_NAME.into(),
        message: message.into(),
    }
}

#[async_trait]
impl AsrProvider for WhisperLocalAsr {
    fn name(&self) -> &'static str {
        PROVIDER_NAME
    }

    async fn transcribe(&self, input: AsrInput) -> AppResult<AsrOutput> {
        let ctx = self.context()?;
        let AsrInput {
            wav,
            language,
            prompt,
        } = input;
        let (samples, rate) = pcm::decode_wav_mono(&wav)?;
        let samples = if rate == pcm::TARGET_SAMPLE_RATE {
            samples
        } else {
            pcm::resample_linear(&samples, rate, pcm::TARGET_SAMPLE_RATE)
        };
        let detected_language = language.clone();

        let text = tokio::task::spawn_blocking(move || -> AppResult<String> {
            let mut state = ctx
                .create_state()
                .map_err(|e| provider_error(format!("创建 Whisper 识别状态失败：{e}")))?;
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
            state
                .full(params, &samples)
                .map_err(|e| provider_error(format!("Whisper 识别失败：{e}")))?;

            let mut text = String::new();
            for segment in state.as_iter() {
                let piece = segment
                    .to_str_lossy()
                    .map_err(|e| provider_error(format!("Whisper 结果解码失败：{e}")))?;
                text.push_str(&piece);
            }
            Ok(text.trim().to_string())
        })
        .await
        .map_err(|e| provider_error(format!("Whisper 识别任务异常终止：{e}")))??;

        Ok(AsrOutput {
            text,
            detected_language,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::error::AppError;
    use crate::providers::{AsrInput, AsrProvider, TEST_SPEECH_WAV};

    #[test]
    fn missing_model_returns_clear_error() {
        let p = WhisperLocalAsr::new(std::path::PathBuf::from("Z:/definitely/missing/model.bin"));
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        let err = rt
            .block_on(p.transcribe(AsrInput {
                wav: TEST_SPEECH_WAV.to_vec(),
                language: None,
                prompt: None,
            }))
            .unwrap_err();
        assert!(
            matches!(&err, AppError::Provider { provider, message } if provider == "whisper_local" && message.contains("模型"))
        );
    }

    #[tokio::test]
    #[ignore = "需要已下载模型，设置 SHIO_WHISPER_MODEL 后运行"]
    async fn whisper_transcribes_builtin_sample() {
        let path = std::env::var("SHIO_WHISPER_MODEL").expect("SHIO_WHISPER_MODEL");
        let p = WhisperLocalAsr::new(path.into());
        let out = p
            .transcribe(AsrInput {
                wav: TEST_SPEECH_WAV.to_vec(),
                language: Some("en".into()),
                prompt: None,
            })
            .await
            .unwrap();
        assert!(out.text.to_lowercase().contains("speech"));
    }
}

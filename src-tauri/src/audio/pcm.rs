//! PCM 工具：声道混合、重采样、音量计算与 WAV 编解码。

use std::io::Cursor;

use crate::domain::error::{AppError, AppResult};

/// 语音识别链路统一使用的采样率。
pub const TARGET_SAMPLE_RATE: u32 = 16_000;

/// 把交错多声道采样按帧平均为单声道。
pub fn mix_to_mono(interleaved: &[f32], channels: u16) -> Vec<f32> {
    let ch = channels as usize;
    if ch <= 1 {
        return interleaved.to_vec();
    }
    interleaved
        .chunks_exact(ch)
        .map(|frame| frame.iter().sum::<f32>() / ch as f32)
        .collect()
}

/// 线性插值重采样。输出长度为 `input.len() * to_rate / from_rate`。
pub fn resample_linear(input: &[f32], from_rate: u32, to_rate: u32) -> Vec<f32> {
    if from_rate == to_rate || input.is_empty() || from_rate == 0 || to_rate == 0 {
        return input.to_vec();
    }
    let out_len = input.len() * to_rate as usize / from_rate as usize;
    let step = from_rate as f64 / to_rate as f64;
    let last = input.len() - 1;
    (0..out_len)
        .map(|i| {
            let pos = i as f64 * step;
            let idx = pos.floor() as usize;
            let frac = (pos - idx as f64) as f32;
            let a = input[idx.min(last)];
            let b = input[(idx + 1).min(last)];
            a + (b - a) * frac
        })
        .collect()
}

/// 均方根音量（空切片为 0）。
pub fn rms(samples: &[f32]) -> f32 {
    if samples.is_empty() {
        return 0.0;
    }
    (samples.iter().map(|v| v * v).sum::<f32>() / samples.len() as f32).sqrt()
}

/// 编码为 16kHz 单声道 16bit PCM WAV。
pub fn encode_wav_16k_mono(samples: &[f32]) -> Vec<u8> {
    let spec = hound::WavSpec {
        channels: 1,
        sample_rate: TARGET_SAMPLE_RATE,
        bits_per_sample: 16,
        sample_format: hound::SampleFormat::Int,
    };
    let mut cursor = Cursor::new(Vec::new());
    {
        let mut writer =
            hound::WavWriter::new(&mut cursor, spec).expect("writing WAV to memory cannot fail");
        for &sample in samples {
            let value = (sample.clamp(-1.0, 1.0) * i16::MAX as f32).round() as i16;
            writer
                .write_sample(value)
                .expect("writing WAV sample to memory cannot fail");
        }
        writer
            .finalize()
            .expect("finalizing WAV in memory cannot fail");
    }
    cursor.into_inner()
}

/// 解码任意声道/位深的 WAV，混合为单声道 f32，返回 `(samples, sample_rate)`。
pub fn decode_wav_mono(wav: &[u8]) -> AppResult<(Vec<f32>, u32)> {
    let mut reader = hound::WavReader::new(Cursor::new(wav))
        .map_err(|e| AppError::Audio(format!("无法解析 WAV：{e}")))?;
    let spec = reader.spec();
    let interleaved: Vec<f32> = match spec.sample_format {
        hound::SampleFormat::Float => reader
            .samples::<f32>()
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| AppError::Audio(format!("读取 WAV 样本失败：{e}")))?,
        hound::SampleFormat::Int => {
            let scale = match spec.bits_per_sample {
                8 => 1.0 / 128.0,
                16 => 1.0 / 32_768.0,
                24 => 1.0 / 8_388_608.0,
                32 => 1.0 / 2_147_483_648.0,
                other => {
                    return Err(AppError::Audio(format!("不支持的 WAV 位深：{other}")));
                }
            };
            reader
                .samples::<i32>()
                .map(|s| s.map(|v| v as f32 * scale))
                .collect::<Result<Vec<_>, _>>()
                .map_err(|e| AppError::Audio(format!("读取 WAV 样本失败：{e}")))?
        }
    };
    Ok((mix_to_mono(&interleaved, spec.channels), spec.sample_rate))
}

/// 把原始 PCM 字节解析为单声道 f32；支持 f32 32bit 与 i16 16bit。
pub fn bytes_to_mono_f32(
    bytes: &[u8],
    _sample_rate: u32,
    channels: u16,
    bits_per_sample: u16,
    is_float: bool,
) -> AppResult<Vec<f32>> {
    let ch = channels.max(1) as usize;
    let sample_bytes = bits_per_sample as usize / 8;
    let frame_bytes = sample_bytes * ch;
    if sample_bytes == 0 || bytes.len() % frame_bytes != 0 {
        return Err(AppError::Audio(format!(
            "PCM 数据长度 {} 与格式 {}bit/{}ch 不匹配",
            bytes.len(),
            bits_per_sample,
            channels
        )));
    }
    let samples: Vec<f32> = match (bits_per_sample, is_float) {
        (32, true) => bytes
            .chunks_exact(4)
            .map(|b| f32::from_le_bytes([b[0], b[1], b[2], b[3]]))
            .collect(),
        (16, false) => bytes
            .chunks_exact(2)
            .map(|b| i16::from_le_bytes([b[0], b[1]]) as f32 / 32_768.0)
            .collect(),
        _ => {
            return Err(AppError::Audio(format!(
                "不支持的 PCM 格式：{bits_per_sample}bit，float={is_float}"
            )));
        }
    };
    Ok(mix_to_mono(&samples, channels))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mix_to_mono_averages_channels() {
        assert_eq!(mix_to_mono(&[1.0, 0.0, 0.5, 0.5], 2), vec![0.5, 0.5]);
    }

    #[test]
    fn resample_preserves_duration() {
        let input = vec![0.5f32; 48_000];
        let out = resample_linear(&input, 48_000, 16_000);
        assert_eq!(out.len(), 16_000);
        assert!(out.iter().all(|v| (*v - 0.5).abs() < 1e-6));
    }

    #[test]
    fn rms_of_silence_is_zero_and_tone_positive() {
        assert_eq!(rms(&vec![0.0; 320]), 0.0);
        let tone: Vec<f32> = (0..320).map(|i| (i as f32 * 0.1).sin() * 0.3).collect();
        assert!(rms(&tone) > 0.1);
    }

    #[test]
    fn encode_wav_has_16k_mono_pcm_header() {
        let wav = encode_wav_16k_mono(&vec![0.25f32; 1600]);
        assert_eq!(&wav[0..4], b"RIFF");
        assert_eq!(&wav[8..12], b"WAVE");
        assert_eq!(u16::from_le_bytes([wav[22], wav[23]]), 1); // channels
        assert_eq!(
            u32::from_le_bytes([wav[24], wav[25], wav[26], wav[27]]),
            16_000
        );
        assert_eq!(u16::from_le_bytes([wav[34], wav[35]]), 16); // bits
    }

    #[test]
    fn decode_wav_roundtrip() {
        let input: Vec<f32> = (0..1600).map(|i| ((i as f32) * 0.05).sin() * 0.5).collect();
        let (out, rate) = decode_wav_mono(&encode_wav_16k_mono(&input)).unwrap();
        assert_eq!(rate, 16_000);
        assert_eq!(out.len(), input.len());
        for (a, b) in input.iter().zip(out.iter()) {
            assert!((a - b).abs() < 1e-3);
        }
    }

    #[test]
    fn bytes_to_mono_f32_handles_f32_and_i16() {
        let f: Vec<f32> = vec![0.5, -0.5, 0.25, 0.75];
        let bytes: Vec<u8> = f.iter().flat_map(|v| v.to_le_bytes()).collect();
        assert_eq!(
            bytes_to_mono_f32(&bytes, 48_000, 2, 32, true).unwrap(),
            vec![0.0, 0.5]
        );
        let i: Vec<u8> = [16384i16, -16384i16]
            .iter()
            .flat_map(|v| v.to_le_bytes())
            .collect();
        let out = bytes_to_mono_f32(&i, 44_100, 1, 16, false).unwrap();
        assert!((out[0] - 0.5).abs() < 1e-3 && (out[1] + 0.5).abs() < 1e-3);
    }
}

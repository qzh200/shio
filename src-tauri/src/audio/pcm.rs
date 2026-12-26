//! PCM 工具：声道混合、重采样、音量计算与 WAV 编解码。
use crate::domain::error::{AppError, AppResult};
use std::io::Cursor;
pub const TARGET_SAMPLE_RATE: u32 = 16_000;
pub fn mix_to_mono(interleaved: &[f32], channels: u16) -> Vec<f32> {
    let ch = channels as usize;
    if ch <= 1 {
        return interleaved.to_vec();
    }
    interleaved.chunks_exact(ch).map(|frame| frame.iter().sum::<f32>() / ch as f32).collect()
}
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
pub fn rms(samples: &[f32]) -> f32 {
    if samples.is_empty() {
        return 0.0;
    }
    (samples.iter().map(|v| v * v).sum::<f32>() / samples.len() as f32).sqrt()
}
pub fn encode_wav_16k_mono(samples: &[f32]) -> Vec<u8> {
    let spec = hound::WavSpec { channels: 1, sample_rate: TARGET_SAMPLE_RATE, bits_per_sample: 16, sample_format: hound::SampleFormat::Int };
    let mut cursor = Cursor::new(Vec::new());
    let mut writer = hound::WavWriter::new(&mut cursor, spec).expect("writing WAV to memory cannot fail");
    for &sample in samples {
        let value = (sample.clamp(-1.0, 1.0) * i16::MAX as f32).round() as i16;
        writer.write_sample(value).expect("writing WAV sample to memory cannot fail");
    }
    writer.finalize().expect("finalizing WAV in memory cannot fail");
    cursor.into_inner()
}
pub fn decode_wav_mono(wav: &[u8]) -> AppResult<(Vec<f32>, u32)> {
    let mut reader = hound::WavReader::new(Cursor::new(wav)).map_err(|e| AppError::Audio(format!("无法解析 WAV：{e}")))?;
    let spec = reader.spec();
    let read_err = |e| AppError::Audio(format!("读取 WAV 样本失败：{e}"));
    let interleaved: Vec<f32> = match spec.sample_format {
        hound::SampleFormat::Float => reader.samples::<f32>().collect::<Result<Vec<_>, _>>().map_err(read_err)?,
        hound::SampleFormat::Int => {
            let scale = match spec.bits_per_sample {
                8 => 1.0 / 128.0,
                16 => 1.0 / 32_768.0,
                24 => 1.0 / 8_388_608.0,
                32 => 1.0 / 2_147_483_648.0,
                other => return Err(AppError::Audio(format!("不支持的 WAV 位深：{other}"))),
            };
            reader.samples::<i32>().map(|s| s.map(|v| v as f32 * scale)).collect::<Result<Vec<_>, _>>().map_err(read_err)?
        }
    };
    Ok((mix_to_mono(&interleaved, spec.channels), spec.sample_rate))
}
pub fn bytes_to_mono_f32(bytes: &[u8], _sample_rate: u32, channels: u16, bits_per_sample: u16, is_float: bool) -> AppResult<Vec<f32>> {
    let ch = channels.max(1) as usize;
    let sample_bytes = bits_per_sample as usize / 8;
    let frame_bytes = sample_bytes * ch;
    if sample_bytes == 0 || bytes.len() % frame_bytes != 0 {
        return Err(AppError::Audio(format!("PCM 数据长度 {} 与格式 {}bit/{}ch 不匹配", bytes.len(), bits_per_sample, channels)));
    }
    let samples: Vec<f32> = match (bits_per_sample, is_float) {
        (32, true) => bytes.chunks_exact(4).map(|b| f32::from_le_bytes(b.try_into().expect("4-byte chunk"))).collect(),
        (16, false) => bytes.chunks_exact(2).map(|b| i16::from_le_bytes(b.try_into().expect("2-byte chunk")) as f32 / 32_768.0).collect(),
        _ => {
            return Err(AppError::Audio(format!("不支持的 PCM 格式：{bits_per_sample}bit，float={is_float}")));
        }
    };
    Ok(mix_to_mono(&samples, channels))
}

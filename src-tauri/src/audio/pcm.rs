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
/// 加窗 sinc 抗混叠重采样：下采样时按截止频率展宽核半径，避免高频折叠成假语音。
pub fn resample(input: &[f32], from_rate: u32, to_rate: u32) -> Vec<f32> {
    if from_rate == to_rate || input.is_empty() || from_rate == 0 || to_rate == 0 {
        return input.to_vec();
    }
    let ratio = to_rate as f64 / from_rate as f64;
    let out_len = ((input.len() as f64) * ratio).round().max(1.0) as usize;
    let cutoff = ratio.min(1.0);
    // 每侧 8 个 sinc 零点；下采样时按 1/cutoff 展宽，保证过渡带落在目标奈奎斯特频率以下。
    const ZEROS: f64 = 8.0;
    const PHASES: usize = 256;
    let radius = (ZEROS / cutoff).ceil() as isize;
    let taps = (2 * radius + 1) as usize;
    // 预先计算每个小数相位的内核并归一化直流增益，避免逐采样调用 sin。
    let mut table = vec![0.0f64; PHASES * taps];
    for phase in 0..PHASES {
        let frac = phase as f64 / PHASES as f64;
        let row = &mut table[phase * taps..(phase + 1) * taps];
        let mut sum = 0.0;
        for (k, slot) in row.iter_mut().enumerate() {
            let x = k as isize as f64 - radius as f64 - frac;
            let sinc = if x.abs() < 1e-9 { 1.0 } else { let a = std::f64::consts::PI * cutoff * x; a.sin() / a };
            let t = x / radius as f64;
            let window = if t.abs() >= 1.0 { 0.0 } else { 0.42 + 0.5 * (std::f64::consts::PI * t).cos() + 0.08 * (2.0 * std::f64::consts::PI * t).cos() };
            let w = cutoff * sinc * window;
            *slot = w;
            sum += w;
        }
        if sum.abs() > 1e-9 {
            for v in row.iter_mut() {
                *v /= sum;
            }
        }
    }
    let step = from_rate as f64 / to_rate as f64;
    let last = input.len() as isize - 1;
    let mut out = Vec::with_capacity(out_len);
    for i in 0..out_len {
        let pos = i as f64 * step;
        let base = pos.floor();
        let phase = (((pos - base) * PHASES as f64) as usize).min(PHASES - 1);
        let row = &table[phase * taps..(phase + 1) * taps];
        let center = base as isize - radius;
        let mut acc = 0.0f64;
        for (k, &w) in row.iter().enumerate() {
            let idx = (center + k as isize).clamp(0, last) as usize;
            acc += input[idx] as f64 * w;
        }
        out.push(acc as f32);
    }
    out
}
pub fn rms(samples: &[f32]) -> f32 {
    if samples.is_empty() {
        return 0.0;
    }
    (samples.iter().map(|v| v * v).sum::<f32>() / samples.len() as f32).sqrt()
}
/// 把单声道采样编码为 16bit 单声道 WAV；`sample_rate` 为采样率（16k 识别路径或原始质量录音）。
pub fn encode_wav_mono(samples: &[f32], sample_rate: u32) -> Vec<u8> {
    let spec = hound::WavSpec { channels: 1, sample_rate: sample_rate.max(1), bits_per_sample: 16, sample_format: hound::SampleFormat::Int };
    let mut cursor = Cursor::new(Vec::new());
    let mut writer = hound::WavWriter::new(&mut cursor, spec).expect("writing WAV to memory cannot fail");
    for &sample in samples {
        let value = (sample.clamp(-1.0, 1.0) * i16::MAX as f32).round() as i16;
        writer.write_sample(value).expect("writing WAV sample to memory cannot fail");
    }
    writer.finalize().expect("finalizing WAV in memory cannot fail");
    cursor.into_inner()
}
pub fn encode_wav_16k_mono(samples: &[f32]) -> Vec<u8> {
    encode_wav_mono(samples, TARGET_SAMPLE_RATE)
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

#[cfg(test)]
mod tests {
    use super::*;

    fn sine(rate: u32, freq: f32, seconds: f32, amp: f32) -> Vec<f32> {
        let count = (rate as f32 * seconds) as usize;
        (0..count).map(|i| (2.0 * std::f32::consts::PI * freq * i as f32 / rate as f32).sin() * amp).collect()
    }

    fn interior_rms(samples: &[f32], trim: usize) -> f32 {
        rms(&samples[trim..samples.len() - trim])
    }

    #[test]
    fn mix_to_mono_averages_channels_and_passes_mono_through() {
        assert_eq!(mix_to_mono(&[1.0, 0.0, 0.5, 0.5], 2), vec![0.5, 0.5]);
        assert_eq!(mix_to_mono(&[0.25, -0.5], 1), vec![0.25, -0.5]);
        assert!(mix_to_mono(&[], 2).is_empty());
    }

    #[test]
    fn resample_handles_identity_empty_and_lengths() {
        let input: Vec<f32> = (0..100).map(|i| i as f32 / 100.0).collect();
        assert_eq!(resample(&input, 16_000, 16_000), input);
        assert!(resample(&[], 48_000, 16_000).is_empty());
        assert!(resample(&input, 0, 16_000) == input);
        assert_eq!(resample(&vec![0.5; 4_800], 48_000, 16_000).len(), 1_600);
        assert_eq!(resample(&vec![0.5; 1_600], 16_000, 48_000).len(), 4_800);
        assert_eq!(resample(&[0.5], 48_000, 16_000).len(), 1);
    }

    #[test]
    fn resample_preserves_amplitude_for_in_band_signal() {
        let dc = resample(&vec![0.5; 48_000], 48_000, 16_000);
        assert_eq!(dc.len(), 16_000);
        for value in &dc[200..dc.len() - 200] {
            assert!((value - 0.5).abs() < 2e-3, "DC 偏移异常：{value}");
        }
        let tone = sine(48_000, 1_000.0, 0.5, 0.5);
        let out = resample(&tone, 48_000, 16_000);
        assert_eq!(out.len(), 8_000);
        let expected = interior_rms(&tone, 2_000);
        let actual = interior_rms(&out, 600);
        assert!((actual - expected).abs() < 0.03, "1kHz 幅度偏差过大：expected={expected} actual={actual}");
    }

    #[test]
    fn resample_attenuates_aliasing_high_frequency_tone() {
        let high = sine(48_000, 11_000.0, 0.5, 0.5);
        let out = resample(&high, 48_000, 16_000);
        assert_eq!(out.len(), 8_000);
        let high_rms = interior_rms(&out, 600);
        let low = resample(&sine(48_000, 1_000.0, 0.5, 0.5), 48_000, 16_000);
        let low_rms = interior_rms(&low, 600);
        assert!(high_rms < 0.05, "11kHz 高频应被抗混叠滤波衰减，实际 RMS={high_rms}");
        assert!(high_rms < low_rms * 0.2, "高频残留 {high_rms} 应远小于带内信号 {low_rms}");
    }

    #[test]
    fn rms_of_silence_is_zero_and_tone_positive() {
        assert_eq!(rms(&[0.0; 320]), 0.0);
        assert_eq!(rms(&[]), 0.0);
        let tone: Vec<f32> = (0..320).map(|i| (i as f32 * 0.1).sin() * 0.3).collect();
        assert!(rms(&tone) > 0.1);
    }

    #[test]
    fn encode_wav_has_16k_mono_pcm_header() {
        let wav = encode_wav_16k_mono(&vec![0.25f32; 1600]);
        assert_eq!(&wav[0..4], b"RIFF");
        assert_eq!(&wav[8..12], b"WAVE");
        assert_eq!(u16::from_le_bytes([wav[22], wav[23]]), 1);
        assert_eq!(u32::from_le_bytes([wav[24], wav[25], wav[26], wav[27]]), 16_000);
        assert_eq!(u16::from_le_bytes([wav[34], wav[35]]), 16);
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
        assert!(matches!(decode_wav_mono(b"not a wav"), Err(AppError::Audio(_))));
    }

    #[test]
    fn bytes_to_mono_f32_handles_f32_and_i16_and_rejects_bad_layout() {
        let f: Vec<f32> = vec![0.5, -0.5, 0.25, 0.75];
        let bytes: Vec<u8> = f.iter().flat_map(|v| v.to_le_bytes()).collect();
        assert_eq!(bytes_to_mono_f32(&bytes, 48_000, 2, 32, true).unwrap(), vec![0.0, 0.5]);
        let i: Vec<u8> = [16384i16, -16384i16].iter().flat_map(|v| v.to_le_bytes()).collect();
        let out = bytes_to_mono_f32(&i, 44_100, 1, 16, false).unwrap();
        assert!((out[0] - 0.5).abs() < 1e-3 && (out[1] + 0.5).abs() < 1e-3);
        assert!(matches!(bytes_to_mono_f32(&[1, 2, 3], 16_000, 2, 16, false), Err(AppError::Audio(_))));
        assert!(matches!(bytes_to_mono_f32(&[0; 4], 16_000, 1, 24, false), Err(AppError::Audio(_))));
    }
}

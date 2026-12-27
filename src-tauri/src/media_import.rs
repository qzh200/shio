//! 离线媒体文件导入：解码 → 分段 → 识别 → 翻译 → 写入历史。
use crate::audio::pcm::{self, TARGET_SAMPLE_RATE};
use crate::audio::segmenter::{Segmenter, SegmenterConfig};
use crate::domain::error::{AppError, AppResult};
use crate::domain::settings::AudioSettings;
use std::fs::File;
use std::io::ErrorKind;
use std::path::Path;
use symphonia::core::audio::SampleBuffer;
use symphonia::core::codecs::DecoderOptions;
use symphonia::core::errors::Error as SymphoniaError;
use symphonia::core::formats::{FormatOptions, Track};
use symphonia::core::io::MediaSourceStream;
use symphonia::core::meta::MetadataOptions;
use symphonia::core::probe::Hint;

/// 解码后的 16k 单声道采样。
#[derive(Debug)]
pub struct DecodedMedia {
    pub samples: Vec<f32>,
    pub duration_ms: u64,
}

/// 分段结果：相对媒体起点的起始时间、时长与 16k 单声道采样。
#[derive(Debug, Clone, PartialEq)]
pub struct MediaSegment {
    pub start_ms: i64,
    pub duration_ms: u32,
    pub samples: Vec<f32>,
}

fn decode_error(message: impl Into<String>) -> AppError {
    AppError::coded("media.decode_failed", message)
}

/// 优先选择首个带采样率的音频轨道；容器（如 mp4）的默认轨道可能是视频时避免误选。
fn select_audio_track<'a>(tracks: &'a [Track], default: Option<&'a Track>) -> Option<&'a Track> {
    tracks
        .iter()
        .find(|track| track.codec_params.sample_rate.map(|rate| rate > 0).unwrap_or(false))
        .or(default)
}

/// 用 symphonia 解码音频文件为 16k 单声道 f32 采样（mp3/wav/flac/ogg/aac/m4a 以及 mp4 容器中的音频轨道）。
pub fn decode_media(path: &Path) -> AppResult<DecodedMedia> {
    let file = File::open(path).map_err(|err| decode_error(format!("无法打开媒体文件：{err}")))?;
    let mss = MediaSourceStream::new(Box::new(file), Default::default());
    let mut hint = Hint::new();
    if let Some(ext) = path.extension().and_then(|ext| ext.to_str()) {
        hint.with_extension(ext);
    }
    let probed = symphonia::default::get_probe()
        .format(&hint, mss, &FormatOptions::default(), &MetadataOptions::default())
        .map_err(|err| decode_error(format!("无法识别媒体格式：{err}")))?;
    let mut format = probed.format;
    let track = select_audio_track(format.tracks(), format.default_track()).ok_or_else(|| decode_error("媒体文件不包含音频轨道"))?;
    let track_id = track.id;
    let codec_params = track.codec_params.clone();
    let sample_rate = codec_params.sample_rate.filter(|rate| *rate > 0).ok_or_else(|| decode_error("媒体文件缺少采样率信息"))?;
    let mut decoder = symphonia::default::get_codecs()
        .make(&codec_params, &DecoderOptions::default())
        .map_err(|err| decode_error(format!("不支持的音频编码：{err}")))?;
    let mut samples: Vec<f32> = Vec::new();
    loop {
        let packet = match format.next_packet() {
            Ok(packet) => packet,
            Err(SymphoniaError::IoError(err)) if err.kind() == ErrorKind::UnexpectedEof => break,
            Err(SymphoniaError::ResetRequired) => break,
            Err(err) => return Err(decode_error(format!("读取媒体数据失败：{err}"))),
        };
        if packet.track_id() != track_id {
            continue;
        }
        match decoder.decode(&packet) {
            Ok(decoded) => {
                let spec = *decoded.spec();
                let channels = spec.channels.count().max(1);
                let mut buffer = SampleBuffer::<f32>::new(decoded.capacity() as u64, spec);
                buffer.copy_interleaved_ref(decoded);
                for frame in buffer.samples().chunks(channels) {
                    samples.push(frame.iter().sum::<f32>() / channels as f32);
                }
            }
            Err(SymphoniaError::DecodeError(_)) => continue,
            Err(SymphoniaError::IoError(err)) if err.kind() == ErrorKind::UnexpectedEof => break,
            Err(err) => return Err(decode_error(format!("解码音频失败：{err}"))),
        }
    }
    if samples.is_empty() {
        return Err(decode_error("媒体文件没有可解码的音频内容"));
    }
    let samples = if sample_rate == TARGET_SAMPLE_RATE { samples } else { pcm::resample(&samples, sample_rate, TARGET_SAMPLE_RATE) };
    let duration_ms = (samples.len() as u64 * 1000) / u64::from(TARGET_SAMPLE_RATE);
    Ok(DecodedMedia { samples, duration_ms })
}

/// 把 16k 采样按语音活动分段并估算每段在媒体时间轴上的起点与时长。
/// 没有检测到语音时回退为按 `max_segment_ms` 等长切分，保证整段音频仍可识别。
pub fn segment_decoded(samples: &[f32], audio: &AudioSettings) -> Vec<MediaSegment> {
    if samples.is_empty() {
        return Vec::new();
    }
    let config = SegmenterConfig {
        sample_rate: TARGET_SAMPLE_RATE,
        silence_ms: audio.silence_ms,
        min_speech_ms: audio.min_speech_ms,
        max_segment_ms: audio.max_segment_ms,
        threshold: audio.threshold,
    };
    let mut segmenter = Segmenter::new(config);
    let chunk_len = (TARGET_SAMPLE_RATE as usize / 10).max(1);
    let mut processed = 0usize;
    let mut segments = Vec::new();
    let record = |chunk: Vec<f32>, processed: usize, out: &mut Vec<MediaSegment>| {
        if chunk.is_empty() {
            return;
        }
        let duration_ms = ((chunk.len() as u64 * 1000) / u64::from(TARGET_SAMPLE_RATE)).max(1);
        let end_ms = (processed as u64 * 1000) / u64::from(TARGET_SAMPLE_RATE);
        let start_ms = end_ms.saturating_sub(duration_ms) as i64;
        out.push(MediaSegment { start_ms, duration_ms: duration_ms as u32, samples: chunk });
    };
    for chunk in samples.chunks(chunk_len) {
        processed += chunk.len();
        for found in segmenter.push(chunk) {
            record(found, processed, &mut segments);
        }
    }
    if let Some(found) = segmenter.flush() {
        record(found, processed, &mut segments);
    }
    if segments.is_empty() {
        let window = (audio.max_segment_ms as usize * TARGET_SAMPLE_RATE as usize / 1000).max(chunk_len);
        let mut start = 0usize;
        while start < samples.len() {
            let end = (start + window).min(samples.len());
            let piece = samples[start..end].to_vec();
            let duration_ms = ((piece.len() as u64 * 1000) / u64::from(TARGET_SAMPLE_RATE)).max(1) as u32;
            segments.push(MediaSegment {
                start_ms: (start as u64 * 1000 / u64::from(TARGET_SAMPLE_RATE)) as i64,
                duration_ms,
                samples: piece,
            });
            start = end;
        }
    }
    segments
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn write_wav(dir: &tempfile::TempDir, name: &str, samples: &[f32], rate: u32) {
        let spec = hound::WavSpec { channels: 1, sample_rate: rate, bits_per_sample: 16, sample_format: hound::SampleFormat::Int };
        let mut writer = hound::WavWriter::create(dir.path().join(name), spec).unwrap();
        for sample in samples {
            writer.write_sample((sample.clamp(-1.0, 1.0) * i16::MAX as f32) as i16).unwrap();
        }
        writer.finalize().unwrap();
    }

    fn tone(rate: u32, ms: u32) -> Vec<f32> {
        (0..(rate / 1000 * ms)).map(|i| ((i as f32) * 0.12).sin() * 0.4).collect()
    }

    fn silence(rate: u32, ms: u32) -> Vec<f32> {
        vec![0.0; (rate / 1000 * ms) as usize]
    }

    #[test]
    fn decodes_wav_and_resamples_to_16k() {
        let dir = tempfile::tempdir().unwrap();
        let mut pcm48 = Vec::new();
        pcm48.extend(silence(48_000, 100));
        pcm48.extend(tone(48_000, 400));
        pcm48.extend(silence(48_000, 100));
        write_wav(&dir, "clip.wav", &pcm48, 48_000);
        let decoded = decode_media(&dir.path().join("clip.wav")).unwrap();
        assert!((decoded.duration_ms as i64 - 600).abs() <= 20, "duration {}", decoded.duration_ms);
        assert!((decoded.samples.len() as i64 - 9600).abs() <= 320);
    }

    #[test]
    fn segments_speech_regions_and_falls_back_for_silence() {
        let settings = AudioSettings { silence_ms: 150, min_speech_ms: 100, max_segment_ms: 4000, ..AudioSettings::default() };
        let rate = 16_000;
        let mut pcm16 = Vec::new();
        pcm16.extend(silence(rate, 100));
        pcm16.extend(tone(rate, 400));
        pcm16.extend(silence(rate, 500));
        pcm16.extend(tone(rate, 300));
        pcm16.extend(silence(rate, 400));
        let segments = segment_decoded(&pcm16, &settings);
        assert!(segments.len() >= 2, "expected speech segments, got {}", segments.len());
        for segment in &segments {
            assert!(segment.start_ms >= 0);
            assert!(segment.duration_ms >= 100);
            assert!(!segment.samples.is_empty());
        }
        let silent = vec![0.0f32; rate as usize];
        let fallback = segment_decoded(&silent, &settings);
        assert_eq!(fallback.len(), 1);
        assert_eq!(fallback[0].duration_ms, 1000);
    }

    #[test]
    fn selects_first_audio_track_over_default_video_track() {
        use symphonia::core::codecs::CodecParameters;
        let video = Track::new(1, CodecParameters::new());
        let mut audio_params = CodecParameters::new();
        audio_params.with_sample_rate(48_000);
        let audio = Track::new(2, audio_params);
        let tracks = [video, audio];
        let picked = select_audio_track(&tracks, tracks.first()).unwrap();
        assert_eq!(picked.id, 2);

        let video_only = [Track::new(1, CodecParameters::new())];
        let fallback = select_audio_track(&video_only, video_only.first()).unwrap();
        assert_eq!(fallback.id, 1);
    }

    #[test]
    fn corrupt_file_returns_coded_error() {
        let dir = tempfile::tempdir().unwrap();
        let path: PathBuf = dir.path().join("broken.mp3");
        std::fs::write(&path, b"not really an audio file").unwrap();
        let err = decode_media(&path).unwrap_err();
        assert_eq!(err.code(), "media.decode_failed");
    }
}

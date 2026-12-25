//! Windows WASAPI 音频采集：系统回环与麦克风。

use std::cell::Cell;
use std::sync::atomic::{AtomicBool, Ordering};

use wasapi::{
    AudioCaptureClient, AudioClient, DeviceEnumerator, Direction, Handle, SampleType, StreamMode,
    WaveFormat,
};

use crate::audio::pcm::{bytes_to_mono_f32, resample_linear, TARGET_SAMPLE_RATE};
use crate::audio::{AudioDeviceInfo, AudioSource};
use crate::domain::error::{AppError, AppResult};
use crate::domain::settings::AudioSourceKind;

fn wasapi_err(context: &str, err: impl std::fmt::Display) -> AppError {
    AppError::Audio(format!("{context}：{err}"))
}

thread_local! {
    static COM_INITIALIZED: Cell<bool> = const { Cell::new(false) };
}

/// 等待采集事件的超时时间（毫秒）；超时后按静音补齐，保证 VAD 能感知停顿。
const EVENT_TIMEOUT_MS: u32 = 200;

/// 在当前线程初始化 COM（MTA）。每线程只成功初始化一次，重复调用会增加 COM 引用计数。
fn ensure_mta() -> AppResult<()> {
    COM_INITIALIZED.with(|initialized| {
        if initialized.get() {
            return Ok(());
        }
        // S_OK / S_FALSE 都表示成功；线程已处于其它公寓（如 STA）时返回错误。
        wasapi::initialize_mta()
            .ok()
            .map_err(|e| AppError::Audio(format!("无法在当前线程初始化 COM（MTA）：{e}")))?;
        initialized.set(true);
        Ok(())
    })
}

fn direction_for(kind: AudioSourceKind) -> Direction {
    match kind {
        // 回环采集的是渲染（播放）设备的混音输出。
        AudioSourceKind::Loopback => Direction::Render,
        AudioSourceKind::Microphone => Direction::Capture,
    }
}

struct CaptureFormat {
    sample_rate: u32,
    channels: u16,
    bits_per_sample: u16,
    is_float: bool,
    block_align: usize,
}

impl CaptureFormat {
    fn from_wave_format(format: &WaveFormat) -> AppResult<Self> {
        let sample_type = format
            .get_subformat()
            .map_err(|e| wasapi_err("不支持的设备采样格式", e))?;
        let bits_per_sample = format.get_bitspersample();
        let is_float = matches!(sample_type, SampleType::Float);
        // `pcm::bytes_to_mono_f32` 仅支持 32bit 浮点与 16bit 整数 PCM，在启动采集流前拒绝其它格式。
        if !matches!((bits_per_sample, is_float), (32, true) | (16, false)) {
            return Err(AppError::Audio(format!(
                "不支持的设备采集格式：{bits_per_sample}bit，float={is_float}（仅支持 32bit 浮点与 16bit 整数 PCM）"
            )));
        }
        Ok(Self {
            sample_rate: format.get_samplespersec(),
            channels: format.get_nchannels(),
            bits_per_sample,
            is_float,
            block_align: format.get_blockalign() as usize,
        })
    }
}

/// 枚举指定类型音源对应的 WASAPI 设备。
pub fn list_wasapi_devices(kind: AudioSourceKind) -> AppResult<Vec<AudioDeviceInfo>> {
    ensure_mta()?;
    let direction = direction_for(kind);
    let enumerator =
        DeviceEnumerator::new().map_err(|e| wasapi_err("无法创建音频设备枚举器", e))?;
    let collection = enumerator
        .get_device_collection(direction)
        .map_err(|e| wasapi_err("无法枚举音频设备", e))?;
    let count = collection
        .get_nbr_devices()
        .map_err(|e| wasapi_err("无法读取音频设备数量", e))?;
    if count == 0 {
        return Ok(Vec::new());
    }
    let default_id = enumerator
        .get_default_device(direction)
        .map_err(|e| wasapi_err("无法获取默认音频设备", e))?
        .get_id()
        .map_err(|e| wasapi_err("无法读取默认音频设备 ID", e))?;

    let mut devices = Vec::with_capacity(count as usize);
    for index in 0..count {
        let device = collection
            .get_device_at_index(index)
            .map_err(|e| wasapi_err("无法打开音频设备", e))?;
        let id = device
            .get_id()
            .map_err(|e| wasapi_err("无法读取音频设备 ID", e))?;
        let name = device
            .get_friendlyname()
            .map_err(|e| wasapi_err("无法读取音频设备名称", e))?;
        devices.push(AudioDeviceInfo {
            is_default: id == default_id,
            id,
            name,
        });
    }
    Ok(devices)
}

/// 打开 WASAPI 采集源（回环或麦克风）。
pub fn open_wasapi_source(
    kind: AudioSourceKind,
    device_id: Option<&str>,
) -> AppResult<Box<dyn AudioSource + Send>> {
    ensure_mta()?;
    let direction = direction_for(kind);
    let enumerator =
        DeviceEnumerator::new().map_err(|e| wasapi_err("无法创建音频设备枚举器", e))?;
    let device = match device_id {
        Some(id) => enumerator
            .get_device(id)
            .map_err(|e| wasapi_err(&format!("无法打开音频设备 {id}"), e))?,
        None => enumerator
            .get_default_device(direction)
            .map_err(|e| wasapi_err("无法获取默认音频设备", e))?,
    };
    let mut client = device
        .get_iaudioclient()
        .map_err(|e| wasapi_err("无法访问音频客户端", e))?;
    let mix_format = client
        .get_mixformat()
        .map_err(|e| wasapi_err("无法读取设备混音格式", e))?;
    // 在初始化/启动采集流之前校验格式，不支持的设备在打开阶段即失败。
    let format = CaptureFormat::from_wave_format(&mix_format)?;
    let (default_period, _min_period) = client
        .get_device_period()
        .map_err(|e| wasapi_err("无法读取设备周期", e))?;

    // 渲染设备 + Direction::Capture 即系统回环；麦克风设备本身就是采集方向。
    client
        .initialize_client(
            &mix_format,
            Direction::Capture,
            StreamMode::EventsShared {
                autoconvert: false,
                buffer_duration_hns: default_period,
            },
            None,
        )
        .map_err(|e| wasapi_err("无法初始化音频采集流", e))?;
    let event = client
        .set_get_eventhandle()
        .map_err(|e| wasapi_err("无法创建采集事件句柄", e))?;
    let capture = client
        .get_audiocaptureclient()
        .map_err(|e| wasapi_err("无法获取音频采集客户端", e))?;
    client
        .start_stream()
        .map_err(|e| wasapi_err("无法启动音频采集流", e))?;

    Ok(Box::new(WasapiSource {
        client,
        capture,
        event,
        format,
        buffer: Vec::new(),
        stopped: AtomicBool::new(false),
    }))
}

struct WasapiSource {
    client: AudioClient,
    capture: AudioCaptureClient,
    event: Handle,
    format: CaptureFormat,
    buffer: Vec<u8>,
    stopped: AtomicBool,
}

// SAFETY: WASAPI 对象在 MTA 中创建，`AudioSource` 仅通过 `&mut self` 串行访问，
// 任意时刻只有一个线程使用它们；采集线程调用 `next_chunk` 时会确保该线程已加入 MTA。
unsafe impl Send for WasapiSource {}

impl AudioSource for WasapiSource {
    fn next_chunk(&mut self) -> AppResult<Option<Vec<f32>>> {
        ensure_mta()?;
        if self.stopped.load(Ordering::SeqCst) {
            self.client
                .stop_stream()
                .map_err(|e| wasapi_err("停止音频采集流失败", e))?;
            return Ok(None);
        }
        if let Err(err) = self.event.wait_for_event(EVENT_TIMEOUT_MS) {
            return match err {
                wasapi::WasapiError::EventTimeout => {
                    // 超时视为该时段没有音频，按 200ms 静音补齐，让 VAD 能累计静音并切段。
                    let silence_samples =
                        TARGET_SAMPLE_RATE as usize * EVENT_TIMEOUT_MS as usize / 1000;
                    Ok(Some(vec![0.0; silence_samples]))
                }
                other => Err(wasapi_err("等待音频采集事件失败", other)),
            };
        }

        let mut pcm = Vec::new();
        while let Some(frames) = self
            .capture
            .get_next_packet_size()
            .map_err(|e| wasapi_err("读取音频包大小失败", e))?
        {
            if frames == 0 {
                break;
            }
            let needed = frames as usize * self.format.block_align;
            if self.buffer.len() < needed {
                self.buffer.resize(needed, 0);
            }
            // 静音包已被 `read_from_device` 填零；保留其时长（零采样）让 VAD 看到静音。
            let (frames_read, _info) = self
                .capture
                .read_from_device(&mut self.buffer[..needed])
                .map_err(|e| wasapi_err("读取音频数据失败", e))?;
            if frames_read == 0 {
                continue;
            }
            let bytes_len = frames_read as usize * self.format.block_align;
            pcm.extend_from_slice(&self.buffer[..bytes_len]);
        }
        if pcm.is_empty() {
            return Ok(Some(Vec::new()));
        }
        let mono = bytes_to_mono_f32(
            &pcm,
            self.format.sample_rate,
            self.format.channels,
            self.format.bits_per_sample,
            self.format.is_float,
        )?;
        let resampled = resample_linear(&mono, self.format.sample_rate, TARGET_SAMPLE_RATE);
        Ok(Some(resampled))
    }

    fn stop(&mut self) {
        self.stopped.store(true, Ordering::SeqCst);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn format(bits: usize, sample_type: SampleType, rate: usize, channels: usize) -> WaveFormat {
        WaveFormat::new(bits, bits, sample_type, rate, channels, None)
    }

    #[test]
    fn capture_format_accepts_supported_and_rejects_unsupported() {
        let f32_stereo = CaptureFormat::from_wave_format(&format(32, SampleType::Float, 48_000, 2))
            .expect("32bit float is supported");
        assert_eq!(f32_stereo.sample_rate, 48_000);
        assert_eq!(f32_stereo.channels, 2);
        assert_eq!(f32_stereo.bits_per_sample, 32);
        assert!(f32_stereo.is_float);
        assert_eq!(f32_stereo.block_align, 8);

        let i16_mono = CaptureFormat::from_wave_format(&format(16, SampleType::Int, 44_100, 1))
            .expect("16bit int is supported");
        assert!(!i16_mono.is_float);
        assert_eq!(i16_mono.bits_per_sample, 16);

        for unsupported in [
            format(24, SampleType::Int, 48_000, 2),
            format(32, SampleType::Int, 48_000, 2),
            format(8, SampleType::Int, 48_000, 2),
        ] {
            let err = CaptureFormat::from_wave_format(&unsupported)
                .err()
                .expect("unsupported format should fail");
            assert!(matches!(err, AppError::Audio(_)));
        }
    }
}

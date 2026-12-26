//! Windows WASAPI 音频采集：系统回环与麦克风。
use crate::audio::pcm::{bytes_to_mono_f32, resample, TARGET_SAMPLE_RATE};
use crate::audio::{AudioDeviceInfo, AudioSource};
use crate::domain::error::{AppError, AppResult};
use crate::domain::settings::AudioSourceKind;
use std::cell::Cell;
use std::sync::atomic::{AtomicBool, Ordering};
use wasapi::{AudioCaptureClient, AudioClient, DeviceEnumerator, Direction, Handle, SampleType, StreamMode, WaveFormat};
pub(crate) fn wasapi_err(context: &str, err: impl std::fmt::Display) -> AppError {
    AppError::Audio(format!("{context}：{err}"))
}
pub(crate) trait WasapiResult<T> {
    fn ctx(self, context: &str) -> AppResult<T>;
}
impl<T, E: std::fmt::Display> WasapiResult<T> for Result<T, E> {
    fn ctx(self, context: &str) -> AppResult<T> {
        self.map_err(|e| wasapi_err(context, e))
    }
}
thread_local! {
    static COM_INITIALIZED: Cell<bool> = const { Cell::new(false) };
}
const EVENT_TIMEOUT_MS: u32 = 200;
pub(crate) fn ensure_mta() -> AppResult<()> {
    COM_INITIALIZED.with(|initialized| {
        if initialized.get() {
            return Ok(());
        }
        wasapi::initialize_mta().ok().map_err(|e| AppError::Audio(format!("无法在当前线程初始化 COM（MTA）：{e}")))?;
        initialized.set(true);
        Ok(())
    })
}
fn direction_for(kind: AudioSourceKind) -> Direction {
    match kind {
        AudioSourceKind::Loopback | AudioSourceKind::Mix | AudioSourceKind::Process => Direction::Render,
        AudioSourceKind::Microphone => Direction::Capture,
    }
}
pub(crate) struct CaptureFormat {
    pub(crate) sample_rate: u32,
    pub(crate) channels: u16,
    pub(crate) bits_per_sample: u16,
    pub(crate) is_float: bool,
    pub(crate) block_align: usize,
}
impl CaptureFormat {
    fn from_wave_format(format: &WaveFormat) -> AppResult<Self> {
        let sample_type = format.get_subformat().ctx("不支持的设备采样格式")?;
        let bits_per_sample = format.get_bitspersample();
        let is_float = matches!(sample_type, SampleType::Float);
        if !matches!((bits_per_sample, is_float), (32, true) | (16, false)) {
            return Err(AppError::Audio(format!("不支持的设备采集格式：{bits_per_sample}bit，float={is_float}（仅支持 32bit 浮点与 16bit 整数 PCM）")));
        }
        Ok(Self { sample_rate: format.get_samplespersec(), channels: format.get_nchannels(), bits_per_sample, is_float, block_align: format.get_blockalign() as usize })
    }
}
pub fn list_wasapi_devices(kind: AudioSourceKind) -> AppResult<Vec<AudioDeviceInfo>> {
    ensure_mta()?;
    let direction = direction_for(kind);
    let enumerator = DeviceEnumerator::new().ctx("无法创建音频设备枚举器")?;
    let collection = enumerator.get_device_collection(direction).ctx("无法枚举音频设备")?;
    let count = collection.get_nbr_devices().ctx("无法读取音频设备数量")?;
    if count == 0 {
        return Ok(Vec::new());
    }
    let default_id = enumerator.get_default_device(direction).ctx("无法获取默认音频设备")?.get_id().ctx("无法读取默认音频设备 ID")?;
    let mut devices = Vec::with_capacity(count as usize);
    for index in 0..count {
        let device = collection.get_device_at_index(index).ctx("无法打开音频设备")?;
        let id = device.get_id().ctx("无法读取音频设备 ID")?;
        let name = device.get_friendlyname().ctx("无法读取音频设备名称")?;
        devices.push(AudioDeviceInfo { is_default: id == default_id, id, name });
    }
    Ok(devices)
}
pub fn open_wasapi_source(kind: AudioSourceKind, device_id: Option<&str>) -> AppResult<Box<dyn AudioSource + Send>> {
    ensure_mta()?;
    let direction = direction_for(kind);
    let enumerator = DeviceEnumerator::new().ctx("无法创建音频设备枚举器")?;
    let device = match device_id {
        Some(id) => enumerator.get_device(id).ctx(&format!("无法打开音频设备 {id}"))?,
        None => enumerator.get_default_device(direction).ctx("无法获取默认音频设备")?,
    };
    let mut client = device.get_iaudioclient().ctx("无法访问音频客户端")?;
    let mix_format = client.get_mixformat().ctx("无法读取设备混音格式")?;
    let format = CaptureFormat::from_wave_format(&mix_format)?;
    let (default_period, _) = client.get_device_period().ctx("无法读取设备周期")?;
    client.initialize_client(&mix_format, Direction::Capture, StreamMode::EventsShared { autoconvert: false, buffer_duration_hns: default_period }, None).ctx("无法初始化音频采集流")?;
    let event = client.set_get_eventhandle().ctx("无法创建采集事件句柄")?;
    let capture = client.get_audiocaptureclient().ctx("无法获取音频采集客户端")?;
    client.start_stream().ctx("无法启动音频采集流")?;
    Ok(Box::new(WasapiSource { client, capture, event, format, buffer: Vec::new(), stopped: AtomicBool::new(false) }))
}
pub(crate) struct WasapiSource {
    client: AudioClient,
    capture: AudioCaptureClient,
    event: Handle,
    format: CaptureFormat,
    buffer: Vec<u8>,
    stopped: AtomicBool,
}
impl WasapiSource {
    pub(crate) fn from_parts(client: AudioClient, capture: AudioCaptureClient, event: Handle, format: CaptureFormat) -> Self {
        Self { client, capture, event, format, buffer: Vec::new(), stopped: AtomicBool::new(false) }
    }
}
unsafe impl Send for WasapiSource {}
impl AudioSource for WasapiSource {
    fn next_chunk(&mut self) -> AppResult<Option<Vec<f32>>> {
        ensure_mta()?;
        if self.stopped.load(Ordering::SeqCst) {
            self.client.stop_stream().ctx("停止音频采集流失败")?;
            return Ok(None);
        }
        if let Err(err) = self.event.wait_for_event(EVENT_TIMEOUT_MS) {
            return match err {
                wasapi::WasapiError::EventTimeout => {
                    let silence = TARGET_SAMPLE_RATE as usize * EVENT_TIMEOUT_MS as usize / 1000;
                    Ok(Some(vec![0.0; silence]))
                }
                other => Err(wasapi_err("等待音频采集事件失败", other)),
            };
        }
        let mut pcm = Vec::new();
        while let Some(frames) = self.capture.get_next_packet_size().ctx("读取音频包大小失败")? {
            if frames == 0 {
                break;
            }
            let needed = frames as usize * self.format.block_align;
            if self.buffer.len() < needed {
                self.buffer.resize(needed, 0);
            }
            let (frames_read, _) = self.capture.read_from_device(&mut self.buffer[..needed]).ctx("读取音频数据失败")?;
            if frames_read == 0 {
                continue;
            }
            pcm.extend_from_slice(&self.buffer[..frames_read as usize * self.format.block_align]);
        }
        if pcm.is_empty() {
            return Ok(Some(Vec::new()));
        }
        let f = &self.format;
        let (rate, ch, bits, flt) = (f.sample_rate, f.channels, f.bits_per_sample, f.is_float);
        let mono = bytes_to_mono_f32(&pcm, rate, ch, bits, flt)?;
        Ok(Some(resample(&mono, rate, TARGET_SAMPLE_RATE)))
    }
    fn stop(&mut self) {
        self.stopped.store(true, Ordering::SeqCst);
    }
}

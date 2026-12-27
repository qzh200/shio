//! Windows 音频采集：WASAPI 系统回环 / 麦克风，以及按进程回环（ActivateAudioInterfaceAsync + PROCESS_LOOPBACK）。
use crate::audio::mix::MultiSource;
use crate::audio::pcm::{bytes_to_mono_f32, resample, TARGET_SAMPLE_RATE};
use crate::audio::{AudioDeviceInfo, AudioProcessInfo, AudioSource, RawAudioSink};
use crate::domain::error::{AppError, AppResult};
use crate::domain::settings::AudioSourceKind;
use std::cell::Cell;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use wasapi::{AudioCaptureClient, AudioClient, Device, DeviceEnumerator, DeviceState, Direction, Handle, SampleType, SessionState, StreamMode, WaveFormat};
use windows::core::PWSTR;
use windows::Win32::Foundation::CloseHandle;
use windows::Win32::System::Diagnostics::ToolHelp::{
    CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS,
};
use windows::Win32::System::Threading::{
    OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION,
};

const PROCESS_LOOPBACK_RATE: usize = 48_000;
const PROCESS_LOOPBACK_CHANNELS: usize = 2;
const EVENT_TIMEOUT_MS: u32 = 200;

fn wasapi_err(context: &str, err: impl std::fmt::Display) -> AppError {
    AppError::Audio(format!("{context}：{err}"))
}

trait WasapiResult<T> {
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

struct CaptureFormat {
    sample_rate: u32,
    channels: u16,
    bits_per_sample: u16,
    is_float: bool,
    block_align: usize,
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

pub(crate) fn list_wasapi_devices(kind: AudioSourceKind) -> AppResult<Vec<AudioDeviceInfo>> {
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

pub(crate) fn open_wasapi_source(kind: AudioSourceKind, device_id: Option<&str>) -> AppResult<Box<dyn AudioSource + Send>> {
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
    Ok(Box::new(WasapiSource { client, capture, event, format, buffer: Vec::new(), stopped: AtomicBool::new(false), raw: None }))
}

struct WasapiSource {
    client: AudioClient,
    capture: AudioCaptureClient,
    event: Handle,
    format: CaptureFormat,
    buffer: Vec<u8>,
    stopped: AtomicBool,
    raw: Option<Arc<dyn RawAudioSink>>,
}

impl WasapiSource {
    fn from_parts(client: AudioClient, capture: AudioCaptureClient, event: Handle, format: CaptureFormat) -> Self {
        Self { client, capture, event, format, buffer: Vec::new(), stopped: AtomicBool::new(false), raw: None }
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
        if let Some(sink) = &self.raw {
            sink.write_native(&mono);
        }
        Ok(Some(resample(&mono, rate, TARGET_SAMPLE_RATE)))
    }
    fn stop(&mut self) {
        self.stopped.store(true, Ordering::SeqCst);
    }
    fn native_sample_rate(&self) -> u32 {
        self.format.sample_rate
    }
    fn supports_raw_recording(&self) -> bool {
        true
    }
    fn set_raw_recorder(&mut self, recorder: Arc<dyn RawAudioSink>) {
        self.raw = Some(recorder);
    }
}

fn process_exe_name(pid: u32) -> Option<String> {
    unsafe {
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
        let mut buf = [0u16; 1024];
        let mut len = buf.len() as u32;
        let result = QueryFullProcessImageNameW(handle, PROCESS_NAME_WIN32, PWSTR(buf.as_mut_ptr()), &mut len);
        let _ = CloseHandle(handle);
        result.ok()?;
        let path = String::from_utf16_lossy(&buf[..len as usize]);
        let name = path.rsplit(['\\', '/']).next().unwrap_or(&path).trim();
        (!name.is_empty()).then(|| name.to_string())
    }
}

fn find_processes_by_exe(name: &str) -> Vec<u32> {
    unsafe {
        let Ok(snapshot) = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) else {
            return Vec::new();
        };
        let mut entry = PROCESSENTRY32W { dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32, ..Default::default() };
        let mut found = Vec::new();
        if Process32FirstW(snapshot, &mut entry).is_ok() {
            loop {
                let end = entry.szExeFile.iter().position(|&c| c == 0).unwrap_or(entry.szExeFile.len());
                let exe = String::from_utf16_lossy(&entry.szExeFile[..end]);
                if exe.eq_ignore_ascii_case(name) {
                    found.push(entry.th32ProcessID);
                }
                if Process32NextW(snapshot, &mut entry).is_err() {
                    break;
                }
            }
        }
        let _ = CloseHandle(snapshot);
        found
    }
}

/// 枚举所有活动输出设备上的渲染音频会话所属进程（每个 pid 一条），按“正在发声优先、名称排序”返回。
pub(crate) fn list_processes() -> AppResult<Vec<AudioProcessInfo>> {
    ensure_mta()?;
    let enumerator = DeviceEnumerator::new().ctx("无法创建音频设备枚举器")?;
    let mut entries: Vec<AudioProcessInfo> = Vec::new();
    let mut collect = |device: Device| -> AppResult<()> {
        let manager = device.get_iaudiosessionmanager().ctx("无法访问音频会话管理器")?;
        let sessions = manager.get_audiosessionenumerator().ctx("无法枚举音频会话")?;
        for session in &sessions {
            let Ok(session) = session else { continue };
            let Ok(pid) = session.get_process_id() else { continue };
            if pid == 0 {
                continue;
            }
            let active = session.get_state().map(|state| state == SessionState::Active).unwrap_or(false);
            let Some(name) = process_exe_name(pid) else { continue };
            match entries.iter_mut().find(|entry| entry.pid == pid) {
                Some(existing) => existing.active |= active,
                None => entries.push(AudioProcessInfo { pid, name, active }),
            }
        }
        Ok(())
    };
    match enumerator.get_device_collection(Direction::Render) {
        Ok(collection) => {
            let count = collection.get_nbr_devices().unwrap_or(0);
            for index in 0..count {
                let Ok(device) = collection.get_device_at_index(index) else { continue };
                if device.get_state().map(|state| state != DeviceState::Active).unwrap_or(false) {
                    continue;
                }
                let _ = collect(device);
            }
        }
        Err(_) => {
            let device = enumerator.get_default_device(Direction::Render).ctx("无法获取默认音频输出设备")?;
            collect(device)?;
        }
    }
    entries.sort_by(|a, b| b.active.cmp(&a.active).then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase())).then_with(|| a.pid.cmp(&b.pid)));
    Ok(entries)
}

fn normalize_exe(raw: &str) -> String {
    let trimmed = raw.trim().trim_matches('"');
    trimmed.rsplit(['\\', '/']).next().unwrap_or(trimmed).trim().to_string()
}

/// 打开指定 pid 的音频回环采集（含子进程树），需要 Windows 10 2004 及以上版本。
fn open_process_source_for_pid(pid: u32, label: &str) -> AppResult<Box<dyn AudioSource + Send>> {
    ensure_mta()?;
    let mut client = AudioClient::new_application_loopback_client(pid, true)
        .map_err(|err| wasapi_err(&format!("无法启动应用「{label}」的音频回环（需要 Windows 10 2004 及以上版本）"), err))?;
    let wave = WaveFormat::new(16, 16, SampleType::Int, PROCESS_LOOPBACK_RATE, PROCESS_LOOPBACK_CHANNELS, None);
    let mode = StreamMode::EventsShared { autoconvert: true, buffer_duration_hns: 200_000 };
    client.initialize_client(&wave, Direction::Capture, mode, None).ctx("无法初始化应用音频采集流")?;
    let event = client.set_get_eventhandle().ctx("无法创建应用音频采集事件句柄")?;
    let capture = client.get_audiocaptureclient().ctx("无法获取应用音频采集客户端")?;
    client.start_stream().ctx("无法启动应用音频采集流")?;
    let format = CaptureFormat {
        sample_rate: PROCESS_LOOPBACK_RATE as u32,
        channels: PROCESS_LOOPBACK_CHANNELS as u16,
        bits_per_sample: 16,
        is_float: false,
        block_align: PROCESS_LOOPBACK_CHANNELS * 2,
    };
    Ok(Box::new(WasapiSource::from_parts(client, capture, event, format)))
}

/// 从已枚举的会话与进程快照中筛出待捕获的 (pid, 应用名) 目标：跳过排除项，同名多开保留全部 pid 并去重。
fn select_process_targets(
    sessions: &[AudioProcessInfo],
    requested: &[String],
    excludes: &[String],
    snapshot_lookup: impl Fn(&str) -> Vec<u32>,
) -> (Vec<(u32, String)>, bool) {
    let excluded: Vec<String> = excludes.iter().map(|name| normalize_exe(name).to_lowercase()).filter(|name| !name.is_empty()).collect();
    let mut targets: Vec<(u32, String)> = Vec::new();
    let mut excluded_hit = false;
    for name in requested {
        if excluded.iter().any(|excluded_name| excluded_name == &name.to_lowercase()) {
            excluded_hit = true;
            continue;
        }
        let mut pids: Vec<u32> = sessions.iter().filter(|entry| entry.name.eq_ignore_ascii_case(name)).map(|entry| entry.pid).collect();
        if pids.is_empty() {
            // 应用可能刚启动或尚未播放声音（还没有音频会话），回退到进程快照按 exe 名匹配全部 pid。
            pids = snapshot_lookup(name);
        }
        for pid in pids {
            if !targets.iter().any(|(existing, _)| *existing == pid) {
                targets.push((pid, name.clone()));
            }
        }
    }
    (targets, excluded_hit)
}

/// 打开配置的多个应用（同名多开时包含全部 pid）并混合为单路采集；排除 `exclude_processes`。
pub(crate) fn open_process_sources(names: &[String], excludes: &[String]) -> AppResult<Box<dyn AudioSource + Send>> {
    ensure_mta()?;
    let requested: Vec<String> = names.iter().map(|name| normalize_exe(name)).filter(|name| !name.is_empty()).collect();
    if requested.is_empty() {
        return Err(AppError::Audio("未指定要捕获的应用程序名称".into()));
    }
    let sessions = list_processes().unwrap_or_default();
    let (targets, excluded_hit) = select_process_targets(&sessions, &requested, excludes, find_processes_by_exe);
    if targets.is_empty() {
        return Err(AppError::Audio(if excluded_hit {
            format!("所选应用均已在排除列表中：{}", requested.join("、"))
        } else {
            format!("未找到正在运行的应用「{}」，请先启动该应用后再试", requested.join("、"))
        }));
    }
    let mut sources: Vec<Box<dyn AudioSource + Send>> = Vec::new();
    let mut failures: Vec<String> = Vec::new();
    for (pid, name) in &targets {
        match open_process_source_for_pid(*pid, name) {
            Ok(source) => sources.push(source),
            Err(err) => {
                log::warn!("打开应用 {name}（PID {pid}）音频回环失败：{err}");
                failures.push(err.to_string());
            }
        }
    }
    if sources.is_empty() {
        return Err(AppError::Audio(format!("无法捕获应用「{}」的音频：{}", requested.join("、"), failures.join("；"))));
    }
    if sources.len() == 1 {
        return Ok(sources.pop().expect("single source"));
    }
    Ok(Box::new(MultiSource::open(sources)?))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalize_exe_strips_paths_and_quotes() {
        assert_eq!(normalize_exe("  \"C:\\Program Files\\Game\\game.exe\" "), "game.exe");
        assert_eq!(normalize_exe("/usr/bin/firefox"), "firefox");
        assert_eq!(normalize_exe("chrome.exe"), "chrome.exe");
        assert_eq!(normalize_exe("   "), "");
    }

    #[test]
    fn process_target_selection_applies_excludes_and_dedupes() {
        let sessions = vec![
            AudioProcessInfo { pid: 10, name: "game.exe".into(), active: true },
            AudioProcessInfo { pid: 11, name: "game.exe".into(), active: false },
            AudioProcessInfo { pid: 20, name: "music.exe".into(), active: true },
            AudioProcessInfo { pid: 30, name: "chat.exe".into(), active: false },
        ];
        let requested = vec!["game.exe".to_string(), "game.exe".to_string(), "music.exe".to_string(), "chat.exe".to_string()];
        let excludes = vec!["chat.exe".to_string()];
        let (targets, excluded_hit) = select_process_targets(&sessions, &requested, &excludes, |_| Vec::new());
        assert_eq!(targets, vec![(10, "game.exe".to_string()), (11, "game.exe".to_string()), (20, "music.exe".to_string())]);
        assert!(excluded_hit);
        // 会话里没有记录时回退到进程快照，并按 pid 去重。
        let (fallback, _) = select_process_targets(&[], &["firefox.exe".to_string()], &[], |name| if name == "firefox.exe" { vec![7, 8, 7] } else { Vec::new() });
        assert_eq!(fallback, vec![(7, "firefox.exe".to_string()), (8, "firefox.exe".to_string())]);
        let (none, hit) = select_process_targets(&sessions, &["chat.exe".to_string()], &excludes, |_| Vec::new());
        assert!(none.is_empty() && hit);
    }
}

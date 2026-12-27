//! Linux 音频采集（尽力而为实现；未在 Windows 上验证）：通过 PulseAudio / PipeWire 兼容层的 `pactl` 枚举设备与进程、`parecord` 采集原始 PCM。
//! 系统回环（monitor 源）与麦克风可采集；按应用单独采集需要 PipeWire 的 per-node 捕获，当前返回 `audio.platform_unsupported`；缺少 `pactl`/`parecord` 时同样返回该错误码。
use crate::audio::{AudioDeviceInfo, AudioProcessInfo, AudioSource};
use crate::domain::error::{AppError, AppResult};
use crate::domain::settings::AudioSourceKind;
use std::io::Read;
use std::process::{Child, Command, Stdio};
use std::sync::{atomic::{AtomicBool, Ordering}, mpsc::{sync_channel, Receiver, RecvTimeoutError}};
use std::time::Duration;
const PARECORD_RATE: u32 = 16_000; const PARECORD_CHANNELS: u16 = 1;
const PARECORD_CHUNK_SAMPLES: usize = 1_600; const CHANNEL_CAPACITY: usize = 16;

fn unsupported(message: impl Into<String>) -> AppError { AppError::coded("audio.platform_unsupported", message) }
fn command_available(command: &str) -> bool {
    Command::new(command).arg("--version").stdout(Stdio::null()).stderr(Stdio::null()).status().map(|status| status.success()).unwrap_or(false)
}
fn run_pactl(args: &[&str]) -> AppResult<String> {
    let output = Command::new("pactl").args(args).output().map_err(|err| unsupported(format!("Linux 音频需要 pactl（PulseAudio/PipeWire），当前无法执行：{err}")))?;
    if !output.status.success() { return Err(AppError::Audio(format!("pactl {} 失败：{}", args.join(" "), String::from_utf8_lossy(&output.stderr).trim()))); }
    Ok(String::from_utf8_lossy(&output.stdout).into_owned())
}

pub(crate) fn list_devices(kind: AudioSourceKind) -> AppResult<Vec<AudioDeviceInfo>> {
    if !command_available("pactl") { return Err(unsupported("枚举音频设备需要 pactl（未找到该命令）")); }
    let listing = run_pactl(&["list", "short", "sources"])?;
    let want_monitor = !matches!(kind, AudioSourceKind::Microphone);
    let mut devices = Vec::new();
    for line in listing.lines() {
        let Some(name) = line.split('\t').nth(1).map(str::trim).filter(|name| !name.is_empty()) else { continue };
        if name.ends_with(".monitor") == want_monitor { devices.push(AudioDeviceInfo { id: name.to_string(), name: name.to_string(), is_default: devices.is_empty() }); }
    }
    Ok(devices)
}

fn parse_sink_inputs(listing: &str) -> Vec<AudioProcessInfo> {
    let (mut entries, mut pid, mut binary, mut app_name, mut active) = (Vec::new(), None::<u32>, None::<String>, None::<String>, true);
    let mut flush = |pid: Option<u32>, binary: &Option<String>, app_name: &Option<String>, active: bool, entries: &mut Vec<AudioProcessInfo>| {
        let Some(pid) = pid else { return };
        let name = binary.clone().or_else(|| app_name.clone()).unwrap_or_else(|| format!("PID {pid}"));
        match entries.iter_mut().find(|entry| entry.pid == pid) {
            Some(existing) => existing.active |= active,
            None => entries.push(AudioProcessInfo { pid, name, active }),
        }
    };
    for raw in listing.lines() {
        let line = raw.trim();
        if line.starts_with("Sink Input #") { flush(pid.take(), &binary, &app_name, active, &mut entries); binary = None; app_name = None; active = true; }
        else if let Some(value) = line.strip_prefix("Corked:") { active = !value.trim().eq_ignore_ascii_case("yes"); }
        else {
            let prop = |prefix: &str| line.strip_prefix(prefix).map(|value| value.trim().trim_matches('"').to_string());
            if let Some(value) = prop("application.process.id =") { pid = value.parse::<u32>().ok(); }
            else if let Some(value) = prop("application.process.binary =") { binary = Some(value); }
            else if let Some(value) = prop("application.name =") { app_name = Some(value); }
        }
    }
    flush(pid, &binary, &app_name, active, &mut entries);
    entries.sort_by(|a, b| b.active.cmp(&a.active).then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase())).then_with(|| a.pid.cmp(&b.pid)));
    entries
}

pub(crate) fn list_processes() -> AppResult<Vec<AudioProcessInfo>> {
    if !command_available("pactl") { return Err(unsupported("枚举音频进程需要 pactl（未找到该命令）")); }
    Ok(parse_sink_inputs(&run_pactl(&["list", "sink-inputs"])?))
}

struct ParecordSource { child: Child, rx: Receiver<Vec<f32>>, stopped: AtomicBool }
impl AudioSource for ParecordSource {
    fn next_chunk(&mut self) -> AppResult<Option<Vec<f32>>> {
        if self.stopped.load(Ordering::SeqCst) { return Ok(None); }
        match self.rx.recv_timeout(Duration::from_millis(500)) {
            Ok(chunk) => Ok(Some(chunk)),
            Err(RecvTimeoutError::Timeout) => Ok(Some(vec![0.0; PARECORD_CHUNK_SAMPLES])),
            Err(RecvTimeoutError::Disconnected) => Ok(None),
        }
    }
    fn stop(&mut self) { if !self.stopped.swap(true, Ordering::SeqCst) { let _ = self.child.kill(); let _ = self.child.wait(); } }
}
impl Drop for ParecordSource { fn drop(&mut self) { self.stop(); } }

fn resolve_device(kind: AudioSourceKind, device_id: Option<&str>) -> AppResult<String> {
    if let Some(id) = device_id.map(str::trim).filter(|id| !id.is_empty()) { return Ok(id.to_string()); }
    if kind == AudioSourceKind::Microphone { return Ok("@DEFAULT_SOURCE@".into()); }
    list_devices(AudioSourceKind::Loopback)?.first().map(|device| device.id.clone())
        .ok_or_else(|| AppError::Audio("未找到系统声音监听设备（monitor 源），请确认 PulseAudio/PipeWire 正在运行".into()))
}

pub(crate) fn open_single_source(kind: AudioSourceKind, device_id: Option<&str>) -> AppResult<Box<dyn AudioSource + Send>> {
    if !command_available("parecord") { return Err(unsupported("Linux 音频采集需要 parecord（未找到该命令）")); }
    let device = resolve_device(kind, device_id)?;
    let mut child = Command::new("parecord")
        .args([format!("--device={device}"), "--format=s16le".into(), format!("--rate={PARECORD_RATE}"), format!("--channels={PARECORD_CHANNELS}"), "--raw".into()])
        .stdout(Stdio::piped()).stderr(Stdio::null()).spawn().map_err(|err| AppError::Audio(format!("无法启动 parecord：{err}")))?;
    let mut stdout = child.stdout.take().ok_or_else(|| AppError::Audio("无法读取 parecord 输出".into()))?;
    let (tx, rx) = sync_channel::<Vec<f32>>(CHANNEL_CAPACITY);
    std::thread::Builder::new().name("shio-parecord".into()).spawn(move || {
        let mut bytes = vec![0u8; PARECORD_CHUNK_SAMPLES * 2];
        while stdout.read_exact(&mut bytes).is_ok() {
            let samples: Vec<f32> = bytes.chunks_exact(2).map(|pair| i16::from_le_bytes([pair[0], pair[1]]) as f32 / 32_768.0).collect();
            if tx.send(samples).is_err() { break; }
        }
    }).map_err(|err| AppError::Audio(format!("无法启动 parecord 读取线程：{err}")))?;
    Ok(Box::new(ParecordSource { child, rx, stopped: AtomicBool::new(false) }))
}
pub(crate) fn open_process_sources(_names: &[String], _excludes: &[String]) -> AppResult<Box<dyn AudioSource + Send>> {
    Err(unsupported("Linux 暂不支持按应用单独采集音频，请改用系统声音来源"))
}

#[cfg(test)]
mod tests {
    use super::*; #[test] fn linux_errors_and_sink_input_parsing() {
        assert!(unsupported("测试").code() == "audio.platform_unsupported" && open_process_sources(&["firefox".into()], &[]).unwrap_err().code() == "audio.platform_unsupported");
        let listing = "Sink Input #12\n\tCorked: no\n\tProperties:\n\t\tapplication.name = \"Firefox\"\n\t\tapplication.process.binary = \"firefox\"\n\t\tapplication.process.id = \"4321\"\nSink Input #13\n\tCorked: yes\n\tProperties:\n\t\tapplication.name = \"mpv\"\n\t\tapplication.process.id = \"99\"\n";
        assert!(parse_sink_inputs(listing) == vec![AudioProcessInfo { pid: 4321, name: "firefox".into(), active: true }, AudioProcessInfo { pid: 99, name: "mpv".into(), active: false }]);
    }
}

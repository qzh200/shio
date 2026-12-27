//! Linux 音频采集（尽力而为实现；未在 Windows 上验证）：通过 PulseAudio / PipeWire 兼容层的
//! `pactl` 枚举设备与进程、`parecord` 采集原始 PCM。
//!
//! 能力边界：系统回环（monitor 源）与麦克风可采集；按应用单独采集需要 PipeWire 的 per-node 捕获，
//! 当前返回错误码 `audio.platform_unsupported`。缺少 `pactl`/`parecord` 时同样返回该错误码。
use crate::audio::{AudioDeviceInfo, AudioProcessInfo, AudioSource};
use crate::domain::error::{AppError, AppResult};
use crate::domain::settings::AudioSourceKind;
use std::io::Read;
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{sync_channel, Receiver, RecvTimeoutError};
use std::time::Duration;

const PARECORD_RATE: u32 = 16_000;
const PARECORD_CHANNELS: u16 = 1;
const PARECORD_CHUNK_SAMPLES: usize = 1_600;
const CHANNEL_CAPACITY: usize = 16;

fn unsupported(message: impl Into<String>) -> AppError {
    AppError::coded("audio.platform_unsupported", message)
}

fn command_available(command: &str) -> bool {
    Command::new(command).arg("--version").stdout(Stdio::null()).stderr(Stdio::null()).status().map(|status| status.success()).unwrap_or(false)
}

fn run_pactl(args: &[&str]) -> AppResult<String> {
    let output = Command::new("pactl").args(args).output().map_err(|err| unsupported(format!("Linux 音频需要 pactl（PulseAudio/PipeWire），当前无法执行：{err}")))?;
    if !output.status.success() {
        return Err(AppError::Audio(format!("pactl {} 失败：{}", args.join(" "), String::from_utf8_lossy(&output.stderr).trim())));
    }
    Ok(String::from_utf8_lossy(&output.stdout).into_owned())
}

pub(crate) fn list_devices(kind: AudioSourceKind) -> AppResult<Vec<AudioDeviceInfo>> {
    if !command_available("pactl") {
        return Err(unsupported("枚举音频设备需要 pactl（未找到该命令）"));
    }
    let listing = run_pactl(&["list", "short", "sources"])?;
    let want_monitor = matches!(kind, AudioSourceKind::Loopback | AudioSourceKind::Mix | AudioSourceKind::Process);
    let mut devices = Vec::new();
    for line in listing.lines() {
        let fields: Vec<&str> = line.split('\t').collect();
        if fields.len() < 2 {
            continue;
        }
        let name = fields[1].trim();
        if name.is_empty() {
            continue;
        }
        let is_monitor = name.ends_with(".monitor");
        if is_monitor != want_monitor {
            continue;
        }
        devices.push(AudioDeviceInfo { id: name.to_string(), name: name.to_string(), is_default: devices.is_empty() });
    }
    Ok(devices)
}

pub(crate) fn list_processes() -> AppResult<Vec<AudioProcessInfo>> {
    if !command_available("pactl") {
        return Err(unsupported("枚举音频进程需要 pactl（未找到该命令）"));
    }
    let listing = run_pactl(&["list", "sink-inputs"])?;
    let mut entries: Vec<AudioProcessInfo> = Vec::new();
    let mut pid: Option<u32> = None;
    let mut binary: Option<String> = None;
    let mut app_name: Option<String> = None;
    let mut active = true;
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
        if line.starts_with("Sink Input #") {
            flush(pid.take(), &binary, &app_name, active, &mut entries);
            binary = None;
            app_name = None;
            active = true;
            continue;
        }
        if let Some(value) = line.strip_prefix("Corked:") {
            active = !value.trim().eq_ignore_ascii_case("yes");
            continue;
        }
        let parse_prop = |prefix: &str| line.strip_prefix(prefix).map(|value| value.trim().trim_matches('"').to_string());
        if let Some(value) = parse_prop("application.process.id =") {
            pid = value.parse::<u32>().ok();
        } else if let Some(value) = parse_prop("application.process.binary =") {
            binary = Some(value);
        } else if let Some(value) = parse_prop("application.name =") {
            app_name = Some(value);
        }
    }
    flush(pid, &binary, &app_name, active, &mut entries);
    entries.sort_by(|a, b| b.active.cmp(&a.active).then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase())).then_with(|| a.pid.cmp(&b.pid)));
    Ok(entries)
}

struct ParecordSource {
    child: Child,
    rx: Receiver<Vec<f32>>,
    stopped: AtomicBool,
}

impl AudioSource for ParecordSource {
    fn next_chunk(&mut self) -> AppResult<Option<Vec<f32>>> {
        if self.stopped.load(Ordering::SeqCst) {
            return Ok(None);
        }
        match self.rx.recv_timeout(Duration::from_millis(500)) {
            Ok(chunk) => Ok(Some(chunk)),
            Err(RecvTimeoutError::Timeout) => Ok(Some(vec![0.0; PARECORD_CHUNK_SAMPLES])),
            Err(RecvTimeoutError::Disconnected) => Ok(None),
        }
    }
    fn stop(&mut self) {
        if !self.stopped.swap(true, Ordering::SeqCst) {
            let _ = self.child.kill();
            let _ = self.child.wait();
        }
    }
}

impl Drop for ParecordSource {
    fn drop(&mut self) {
        self.stop();
    }
}

fn resolve_device(kind: AudioSourceKind, device_id: Option<&str>) -> AppResult<String> {
    if let Some(id) = device_id.map(str::trim).filter(|id| !id.is_empty()) {
        return Ok(id.to_string());
    }
    match kind {
        AudioSourceKind::Microphone => Ok("@DEFAULT_SOURCE@".into()),
        _ => {
            let devices = list_devices(AudioSourceKind::Loopback)?;
            devices.first().map(|device| device.id.clone()).ok_or_else(|| AppError::Audio("未找到系统声音监听设备（monitor 源），请确认 PulseAudio/PipeWire 正在运行".into()))
        }
    }
}

pub(crate) fn open_single_source(kind: AudioSourceKind, device_id: Option<&str>) -> AppResult<Box<dyn AudioSource + Send>> {
    if !command_available("parecord") {
        return Err(unsupported("Linux 音频采集需要 parecord（未找到该命令）"));
    }
    let device = resolve_device(kind, device_id)?;
    let mut child = Command::new("parecord")
        .args([
            format!("--device={device}").as_str(),
            "--format=s16le",
            &format!("--rate={PARECORD_RATE}"),
            &format!("--channels={PARECORD_CHANNELS}"),
            "--raw",
        ])
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|err| AppError::Audio(format!("无法启动 parecord：{err}")))?;
    let mut stdout = child.stdout.take().ok_or_else(|| AppError::Audio("无法读取 parecord 输出".into()))?;
    let (tx, rx) = sync_channel::<Vec<f32>>(CHANNEL_CAPACITY);
    std::thread::Builder::new()
        .name("shio-parecord".into())
        .spawn(move || {
            let mut bytes = vec![0u8; PARECORD_CHUNK_SAMPLES * 2];
            loop {
                match stdout.read_exact(&mut bytes) {
                    Ok(()) => {
                        let samples: Vec<f32> = bytes.chunks_exact(2).map(|pair| i16::from_le_bytes([pair[0], pair[1]]) as f32 / 32_768.0).collect();
                        if tx.send(samples).is_err() {
                            break;
                        }
                    }
                    Err(_) => break,
                }
            }
        })
        .map_err(|err| AppError::Audio(format!("无法启动 parecord 读取线程：{err}")))?;
    Ok(Box::new(ParecordSource { child, rx, stopped: AtomicBool::new(false) }))
}

pub(crate) fn open_process_sources(_names: &[String], _excludes: &[String]) -> AppResult<Box<dyn AudioSource + Send>> {
    Err(unsupported("Linux 暂不支持按应用单独采集音频，请改用系统声音来源"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unsupported_error_uses_coded_platform_error() {
        let err = unsupported("测试");
        assert_eq!(err.code(), "audio.platform_unsupported");
        let err = open_process_sources(&["firefox".into()], &[]).unwrap_err();
        assert_eq!(err.code(), "audio.platform_unsupported");
    }

    #[test]
    fn sink_input_listing_parses_pid_binary_and_cork_state() {
        let listing = "Sink Input #12\n\tCorked: no\n\tProperties:\n\t\tapplication.name = \"Firefox\"\n\t\tapplication.process.binary = \"firefox\"\n\t\tapplication.process.id = \"4321\"\nSink Input #13\n\tCorked: yes\n\tProperties:\n\t\tapplication.name = \"mpv\"\n\t\tapplication.process.id = \"99\"\n";
        // 与 list_processes 相同的解析流程（不调用外部进程）。
        let mut entries: Vec<AudioProcessInfo> = Vec::new();
        let mut pid: Option<u32> = None;
        let mut binary: Option<String> = None;
        let mut app_name: Option<String> = None;
        let mut active = true;
        let mut flush = |pid: Option<u32>, binary: &Option<String>, app_name: &Option<String>, active: bool, entries: &mut Vec<AudioProcessInfo>| {
            let Some(pid) = pid else { return };
            let name = binary.clone().or_else(|| app_name.clone()).unwrap_or_else(|| format!("PID {pid}"));
            entries.push(AudioProcessInfo { pid, name, active });
        };
        for raw in listing.lines() {
            let line = raw.trim();
            if line.starts_with("Sink Input #") {
                flush(pid.take(), &binary, &app_name, active, &mut entries);
                binary = None;
                app_name = None;
                active = true;
                continue;
            }
            if let Some(value) = line.strip_prefix("Corked:") {
                active = !value.trim().eq_ignore_ascii_case("yes");
                continue;
            }
            let parse_prop = |prefix: &str| line.strip_prefix(prefix).map(|value| value.trim().trim_matches('"').to_string());
            if let Some(value) = parse_prop("application.process.id =") {
                pid = value.parse::<u32>().ok();
            } else if let Some(value) = parse_prop("application.process.binary =") {
                binary = Some(value);
            } else if let Some(value) = parse_prop("application.name =") {
                app_name = Some(value);
            }
        }
        flush(pid, &binary, &app_name, active, &mut entries);
        assert_eq!(entries, vec![AudioProcessInfo { pid: 4321, name: "firefox".into(), active: true }, AudioProcessInfo { pid: 99, name: "mpv".into(), active: false }]);
    }
}

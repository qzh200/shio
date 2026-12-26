//! Windows 按进程回环采集：ActivateAudioInterfaceAsync + PROCESS_LOOPBACK，以及渲染音频会话枚举。
use crate::audio::wasapi_capture::{ensure_mta, wasapi_err, CaptureFormat, WasapiResult, WasapiSource};
use crate::audio::{AudioProcessInfo, AudioSource};
use crate::domain::error::{AppError, AppResult};
use wasapi::{AudioClient, Device, DeviceEnumerator, DeviceState, Direction, SampleType, SessionState, StreamMode, WaveFormat};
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
fn find_process_by_exe(name: &str) -> Option<u32> {
    unsafe {
        let snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0).ok()?;
        let mut entry = PROCESSENTRY32W { dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32, ..Default::default() };
        let mut found = None;
        if Process32FirstW(snapshot, &mut entry).is_ok() {
            loop {
                let end = entry.szExeFile.iter().position(|&c| c == 0).unwrap_or(entry.szExeFile.len());
                let exe = String::from_utf16_lossy(&entry.szExeFile[..end]);
                if exe.eq_ignore_ascii_case(name) {
                    found = Some(entry.th32ProcessID);
                    break;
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
/// 枚举所有活动输出设备上的渲染音频会话所属进程，按“正在发声优先、名称排序”返回。
pub fn list_processes() -> AppResult<Vec<AudioProcessInfo>> {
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
fn resolve_pid(process_name: &str) -> AppResult<u32> {
    let raw = process_name.trim().trim_matches('"');
    let name = raw.rsplit(['\\', '/']).next().unwrap_or(raw).trim();
    if name.is_empty() {
        return Err(AppError::Audio("未指定要捕获的应用程序名称".into()));
    }
    let sessions = list_processes()?;
    if let Some(entry) = sessions.iter().find(|entry| entry.active && entry.name.eq_ignore_ascii_case(name)) {
        return Ok(entry.pid);
    }
    if let Some(entry) = sessions.iter().find(|entry| entry.name.eq_ignore_ascii_case(name)) {
        return Ok(entry.pid);
    }
    // 应用可能刚启动或尚未播放声音（还没有音频会话），回退到进程快照按 exe 名匹配。
    if let Some(pid) = find_process_by_exe(name) {
        return Ok(pid);
    }
    Err(AppError::Audio(format!("未找到正在运行的应用「{name}」，请先启动该应用后再试")))
}
/// 打开指定进程（含子进程树）的音频回环采集，需要 Windows 10 2004 及以上版本。
pub fn open_process_source(process_name: &str) -> AppResult<Box<dyn AudioSource + Send>> {
    ensure_mta()?;
    let pid = resolve_pid(process_name)?;
    let mut client = AudioClient::new_application_loopback_client(pid, true)
        .map_err(|err| wasapi_err(&format!("无法启动应用「{}」的音频回环（需要 Windows 10 2004 及以上版本）", process_name.trim()), err))?;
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

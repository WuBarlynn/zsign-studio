use serde::Serialize;
use serde_json::Value;
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tauri::AppHandle;

use crate::exec::{run_command, tail_lines, LineHandler, RunOptions, RunResult, Stream};
use crate::install_error::{
    classify_install_error, install_error_advice, is_pair_record_conflict, InstallErrorKind,
};
use crate::jobs::Job;
use crate::paths::{pairing_home_dir, temp_root_dir};
use crate::settings::backend_path;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IosDevice {
    pub udid: String,
    pub name: String,
    pub device_class: String,
    pub product_type: String,
    pub product_version: String,
    pub build_version: String,
    pub connection: String,
    pub model_name: String,
    pub channels: Vec<String>,
    pub sources: Vec<String>,
    pub last_seen_at: u64,
    pub provisional: bool,
}

/// One shared discovery result for the device page, settings and environment check.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceScan {
    pub devices: Vec<IosDevice>,
    /// usbmux answered, so a missing device means "not connected", not "tool broken".
    pub channel_ok: bool,
    pub error: Option<String>,
    pub bonjour_probed: bool,
    pub scanned_at: u64,
}

pub fn run_backend(
    app: &AppHandle,
    args: &[String],
    options: RunOptions,
) -> Result<crate::exec::RunResult, String> {
    let binary = backend_path(app);
    if !binary.is_file() {
        return Err(format!(
            "未找到 pymobiledevice3 后端：{}。请重新安装应用，或在设置中指定后端路径。",
            binary.display()
        ));
    }
    let mut all_args = vec!["--no-color".to_string()];
    all_args.extend_from_slice(args);
    run_command(&binary.display().to_string(), &all_args, options)
}

pub fn get_backend_version(app: &AppHandle) -> Result<String, String> {
    let result = run_backend(
        app,
        &["version".to_string()],
        RunOptions {
            timeout: Some(Duration::from_secs(45)),
            ..Default::default()
        },
    )?;
    if result.code != 0 {
        let message = tail_lines(
            if result.stderr.trim().is_empty() {
                &result.stdout
            } else {
                &result.stderr
            },
            4,
        );
        return Err(if message.is_empty() {
            "pymobiledevice3 无法启动".to_string()
        } else {
            message
        });
    }
    let text = format!("{}\n{}", result.stdout, result.stderr);
    if let Some(version) = extract_version(&text) {
        return Ok(version);
    }
    Ok(text
        .lines()
        .last()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .unwrap_or("unknown")
        .to_string())
}

fn extract_version(text: &str) -> Option<String> {
    let chars: Vec<char> = text.chars().collect();
    let mut index = 0;
    while index + 4 < chars.len() {
        if chars[index].is_ascii_digit() && chars[index + 1] == '.' {
            let start = index;
            let mut end = index + 1;
            let mut dots = 0;
            while end < chars.len()
                && (chars[end].is_ascii_digit() || (chars[end] == '.' && dots < 2))
            {
                if chars[end] == '.' {
                    dots += 1;
                }
                end += 1;
            }
            let candidate: String = chars[start..end].iter().collect();
            if candidate.matches('.').count() >= 1 && end > start + 2 {
                return Some(candidate);
            }
            index = end;
        } else {
            index += 1;
        }
    }
    None
}

fn normalize_connection(value: Option<&Value>) -> String {
    let Some(text) = value.and_then(Value::as_str) else {
        return "unknown".to_string();
    };
    let lower = text.to_ascii_lowercase();
    if lower.contains("usb") {
        "USB".to_string()
    } else if lower.contains("network") || lower.contains("wifi") || lower.contains("wi-fi") {
        "Network".to_string()
    } else {
        "unknown".to_string()
    }
}

fn map_device(raw: &Value) -> Option<IosDevice> {
    let udid = raw
        .get("Identifier")
        .or_else(|| raw.get("UniqueDeviceID"))
        .and_then(Value::as_str)
        .filter(|value| !value.is_empty())?;
    let product_type = raw
        .get("ProductType")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let connection = normalize_connection(raw.get("ConnectionType"));
    Some(IosDevice {
        udid: udid.to_string(),
        name: raw
            .get("DeviceName")
            .and_then(Value::as_str)
            .filter(|value| !value.is_empty())
            .unwrap_or("iOS 设备")
            .to_string(),
        device_class: raw
            .get("DeviceClass")
            .and_then(Value::as_str)
            .unwrap_or("iPhone")
            .to_string(),
        product_type: product_type.clone(),
        product_version: raw
            .get("ProductVersion")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        build_version: raw
            .get("BuildVersion")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        connection: connection.clone(),
        model_name: device_marketing_name(&product_type),
        channels: vec![connection],
        sources: vec!["usbmux".to_string()],
        last_seen_at: now_ms(),
        provisional: false,
    })
}

fn parse_device_list(stdout: &str) -> Result<Vec<IosDevice>, String> {
    let trimmed = stdout.trim();
    if trimmed.is_empty() {
        return Ok(Vec::new());
    }
    let parsed: Value = match serde_json::from_str(trimmed) {
        Ok(value) => value,
        Err(_) => {
            let start = trimmed
                .rfind('[')
                .ok_or_else(|| "无法解析设备列表输出".to_string())?;
            serde_json::from_str(&trimmed[start..])
                .map_err(|_| "无法解析设备列表输出".to_string())?
        }
    };
    let Some(items) = parsed.as_array() else {
        return Ok(Vec::new());
    };
    Ok(items.iter().filter_map(map_device).collect())
}

fn parse_bonjour_list(stdout: &str) -> Vec<IosDevice> {
    let trimmed = stdout.trim();
    if trimmed.is_empty() {
        return Vec::new();
    }
    let parsed: Value = match serde_json::from_str(trimmed) {
        Ok(value) => value,
        Err(_) => {
            let Some(start) = trimmed.rfind('[') else {
                return Vec::new();
            };
            serde_json::from_str(&trimmed[start..]).unwrap_or(Value::Null)
        }
    };
    parsed
        .as_array()
        .map(|items| items.iter().filter_map(map_bonjour_device).collect())
        .unwrap_or_default()
}

fn map_bonjour_device(raw: &Value) -> Option<IosDevice> {
    let udid = raw
        .get("UniqueDeviceID")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .or_else(|| {
            raw.get("UDID")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|value| !value.is_empty())
        })?;
    let product_type = raw
        .get("ProductType")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    Some(IosDevice {
        udid: udid.to_string(),
        name: raw
            .get("DeviceName")
            .and_then(Value::as_str)
            .filter(|value| !value.is_empty())
            .unwrap_or("iOS 设备")
            .to_string(),
        device_class: raw
            .get("DeviceClass")
            .and_then(Value::as_str)
            .unwrap_or("iPhone")
            .to_string(),
        product_type: product_type.clone(),
        product_version: raw
            .get("ProductVersion")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        build_version: raw
            .get("BuildVersion")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        connection: "Network".to_string(),
        model_name: device_marketing_name(&product_type),
        channels: vec!["Network".to_string()],
        sources: vec!["bonjour".to_string()],
        last_seen_at: now_ms(),
        provisional: false,
    })
}

fn list_bonjour_devices(app: &AppHandle) -> Vec<IosDevice> {
    let result = run_backend(
        app,
        &[
            "bonjour".to_string(),
            "mobdev2".to_string(),
            "--timeout".to_string(),
            "2".to_string(),
        ],
        RunOptions {
            timeout: Some(Duration::from_secs(8)),
            ..Default::default()
        },
    );
    match result {
        Ok(result) if result.code == 0 => parse_bonjour_list(&result.stdout),
        _ => Vec::new(),
    }
}

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.as_millis() as u64)
        .unwrap_or(0)
}

fn normalize_udid(value: &str) -> String {
    value.trim().to_ascii_lowercase()
}

fn connection_rank(connection: &str) -> u8 {
    match connection {
        "USB" => 0,
        "Network" => 1,
        _ => 2,
    }
}

fn push_label(list: &mut Vec<String>, value: &str) {
    if value.is_empty() || value == "unknown" {
        return;
    }
    if !list.iter().any(|item| item.eq_ignore_ascii_case(value)) {
        list.push(value.to_string());
    }
}

fn merge_device(target: &mut IosDevice, incoming: IosDevice) {
    for channel in incoming
        .channels
        .iter()
        .chain(std::iter::once(&incoming.connection))
    {
        push_label(&mut target.channels, channel);
    }
    for source in &incoming.sources {
        push_label(&mut target.sources, source);
    }
    if target.name == "iOS 设备" && incoming.name != "iOS 设备" {
        target.name = incoming.name;
    }
    if target.device_class.is_empty() {
        target.device_class = incoming.device_class;
    }
    if target.product_type.is_empty() {
        target.product_type = incoming.product_type;
    }
    if target.product_version.is_empty() {
        target.product_version = incoming.product_version;
    }
    if target.build_version.is_empty() {
        target.build_version = incoming.build_version;
    }
    if target.model_name == "iOS 设备" && incoming.model_name != "iOS 设备" {
        target.model_name = incoming.model_name;
    }
    if target.provisional && !incoming.provisional {
        target.provisional = false;
    }
    target.last_seen_at = target.last_seen_at.max(incoming.last_seen_at);
}

fn push_device(devices: &mut Vec<IosDevice>, device: IosDevice) {
    let key = normalize_udid(&device.udid);
    if let Some(existing) = devices
        .iter_mut()
        .find(|item| normalize_udid(&item.udid) == key)
    {
        merge_device(existing, device);
    } else {
        devices.push(device);
    }
}

fn finalize_devices(devices: &mut Vec<IosDevice>) {
    for device in devices.iter_mut() {
        device.channels.retain(|channel| channel != "unknown");
        device.channels.sort_by_key(|channel| connection_rank(channel));
        device.channels.dedup();
        device.connection = device
            .channels
            .first()
            .cloned()
            .unwrap_or_else(|| "unknown".to_string());
        device.sources.sort();
        device.sources.dedup();
    }
    devices.sort_by(|left, right| {
        connection_rank(&left.connection)
            .cmp(&connection_rank(&right.connection))
            .then_with(|| left.name.to_lowercase().cmp(&right.name.to_lowercase()))
            .then_with(|| normalize_udid(&left.udid).cmp(&normalize_udid(&right.udid)))
    });
}

fn provisional_device(udid: &str) -> IosDevice {
    IosDevice {
        udid: udid.trim().to_string(),
        name: "iOS 设备".to_string(),
        device_class: "iPhone".to_string(),
        product_type: String::new(),
        product_version: String::new(),
        build_version: String::new(),
        connection: "unknown".to_string(),
        model_name: "iOS 设备".to_string(),
        channels: Vec::new(),
        sources: vec!["usbmux-simple".to_string()],
        last_seen_at: now_ms(),
        provisional: true,
    }
}

fn parse_simple_udids(stdout: &str) -> Vec<String> {
    serde_json::from_str::<Value>(stdout.trim())
        .ok()
        .and_then(|value| value.as_array().cloned())
        .map(|items| {
            items
                .iter()
                .filter_map(Value::as_str)
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default()
}

fn simple_udids(app: &AppHandle, transport: &str) -> Vec<String> {
    let result = run_backend(
        app,
        &[
            "usbmux".to_string(),
            "list".to_string(),
            "--simple".to_string(),
            transport.to_string(),
        ],
        RunOptions {
            timeout: Some(Duration::from_secs(20)),
            ..Default::default()
        },
    );
    match result {
        Ok(result) if result.code == 0 => parse_simple_udids(&result.stdout),
        _ => Vec::new(),
    }
}

struct TransportCacheEntry {
    at: Instant,
    labels: HashMap<String, Vec<String>>,
}

const TRANSPORT_CACHE_TTL: Duration = Duration::from_secs(20);

fn transport_cache() -> &'static std::sync::Mutex<Option<TransportCacheEntry>> {
    static CACHE: std::sync::OnceLock<std::sync::Mutex<Option<TransportCacheEntry>>> =
        std::sync::OnceLock::new();
    CACHE.get_or_init(|| std::sync::Mutex::new(None))
}

fn cached_transports(unknown: &[String]) -> Option<HashMap<String, Vec<String>>> {
    let guard = lock_or_recover(transport_cache());
    let entry = guard.as_ref()?;
    if entry.at.elapsed() >= TRANSPORT_CACHE_TTL {
        return None;
    }
    if unknown
        .iter()
        .any(|udid| !entry.labels.contains_key(udid))
    {
        return None;
    }
    Some(entry.labels.clone())
}

fn apply_transports(devices: &mut [IosDevice], labels: &HashMap<String, Vec<String>>) {
    for device in devices
        .iter_mut()
        .filter(|device| device.connection == "unknown")
    {
        if let Some(found) = labels.get(&normalize_udid(&device.udid)) {
            for label in found {
                push_label(&mut device.channels, label);
            }
        }
    }
}

#[derive(Clone)]
struct DeviceMetadata {
    name: Option<String>,
    device_class: Option<String>,
    product_type: Option<String>,
    product_version: Option<String>,
    build_version: Option<String>,
}

fn parse_lockdown_info(stdout: &str) -> Option<DeviceMetadata> {
    let parsed: Value = serde_json::from_str(stdout.trim()).ok()?;
    let text = |key: &str| {
        parsed
            .get(key)
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(str::to_string)
    };
    let metadata = DeviceMetadata {
        name: text("DeviceName"),
        device_class: text("DeviceClass"),
        product_type: text("ProductType"),
        product_version: text("ProductVersion"),
        build_version: text("BuildVersion"),
    };
    if metadata.name.is_none() && metadata.product_type.is_none() {
        return None;
    }
    Some(metadata)
}

struct MetadataCacheEntry {
    at: Instant,
    info: Option<DeviceMetadata>,
}

const METADATA_CACHE_TTL: Duration = Duration::from_secs(60);
const METADATA_RETRY_TTL: Duration = Duration::from_secs(15);

fn metadata_cache() -> &'static std::sync::Mutex<Option<HashMap<String, MetadataCacheEntry>>> {
    static CACHE: std::sync::OnceLock<
        std::sync::Mutex<Option<HashMap<String, MetadataCacheEntry>>>,
    > = std::sync::OnceLock::new();
    CACHE.get_or_init(|| std::sync::Mutex::new(None))
}

fn udid_key(value: &str) -> String {
    normalize_udid(value).replace('-', "")
}

fn cached_metadata(udid: &str) -> Option<Option<DeviceMetadata>> {
    let guard = lock_or_recover(metadata_cache());
    let entry = guard.as_ref()?.get(udid)?;
    let ttl = if entry.info.is_some() {
        METADATA_CACHE_TTL
    } else {
        METADATA_RETRY_TTL
    };
    if entry.at.elapsed() >= ttl {
        return None;
    }
    Some(entry.info.clone())
}

fn store_metadata(udid: &str, info: Option<DeviceMetadata>) {
    let mut guard = lock_or_recover(metadata_cache());
    guard
        .get_or_insert_with(HashMap::new)
        .insert(udid.to_string(), MetadataCacheEntry { at: Instant::now(), info });
}

/// `usbmux list` 依赖 lockdownd 的值；在 Windows 上这一步经常失败，只留下 UDID。
/// 已配对的情况下改用 `lockdown info` 补读名称、机型和系统版本。
fn fetch_lockdown_metadata(app: &AppHandle, udid: &str) -> Option<DeviceMetadata> {
    let result = run_backend(
        app,
        &[
            "lockdown".to_string(),
            "info".to_string(),
            "--udid".to_string(),
            udid.to_string(),
        ],
        RunOptions {
            timeout: Some(Duration::from_secs(15)),
            ..Default::default()
        },
    )
    .ok()?;
    if result.code != 0 {
        return None;
    }
    parse_lockdown_info(&result.stdout)
}

fn has_classic_pair_record(app: &AppHandle, udid: &str) -> bool {
    let key = udid_key(udid);
    if crate::pairing::list_pairing_records(app)
        .iter()
        .any(|record| record.kind == "classic" && udid_key(&record.udid) == key)
    {
        return true;
    }
    let plain = udid.replace('-', "");
    let mut candidates = vec![
        pairing_home_dir(app).join(format!("{udid}.plist")),
        pairing_home_dir(app).join(format!("{plain}.plist")),
    ];
    #[cfg(target_os = "windows")]
    {
        if let Some(program_data) = std::env::var_os("ALLUSERSPROFILE") {
            let dir = PathBuf::from(program_data).join("Apple").join("Lockdown");
            candidates.push(dir.join(format!("{udid}.plist")));
            candidates.push(dir.join(format!("{plain}.plist")));
        }
        if let Some(profile) = std::env::var_os("USERPROFILE") {
            let profile = PathBuf::from(profile);
            for base in ["Roaming", "Local"] {
                let dir = profile
                    .join("AppData")
                    .join(base)
                    .join("Apple Computer")
                    .join("Lockdown");
                candidates.push(dir.join(format!("{udid}.plist")));
                candidates.push(dir.join(format!("{plain}.plist")));
            }
        }
    }
    candidates.iter().any(|path| path.exists())
}

fn apply_metadata(device: &mut IosDevice, info: &DeviceMetadata) {
    if let Some(name) = &info.name {
        device.name = name.clone();
    }
    if let Some(device_class) = &info.device_class {
        device.device_class = device_class.clone();
    }
    if let Some(product_type) = &info.product_type {
        device.product_type = product_type.clone();
        device.model_name = device_marketing_name(product_type);
    }
    if let Some(version) = &info.product_version {
        device.product_version = version.clone();
    }
    if let Some(build) = &info.build_version {
        device.build_version = build.clone();
    }
    device.provisional = false;
}

fn fill_device_metadata(app: &AppHandle, devices: &mut [IosDevice]) {
    for device in devices.iter_mut() {
        if !device.provisional
            && !device.product_type.is_empty()
            && !device.product_version.is_empty()
        {
            continue;
        }
        // `lockdown info` reaches devices through usbmuxd; Bonjour-only entries
        // (RemotePairing, iOS 17+) are not reachable that way.
        if !device
            .sources
            .iter()
            .any(|source| source == "usbmux" || source == "usbmux-simple")
        {
            continue;
        }
        let key = udid_key(&device.udid);
        let info = match cached_metadata(&key) {
            Some(info) => info,
            None => {
                // Autopair would pop a trust dialog from a background scan, so only
                // query devices that already have a classic pair record.
                if !has_classic_pair_record(app, &device.udid) {
                    continue;
                }
                let fetched = fetch_lockdown_metadata(app, &device.udid);
                store_metadata(&key, fetched.clone());
                fetched
            }
        };
        if let Some(info) = info {
            apply_metadata(device, &info);
        }
    }
}

/// Windows 的 usbmuxd 在完整列表里常常不带 ConnectionType，导致界面只能显示
/// “未知连接方式”。此时按 USB / Network 各取一次简单列表，用 UDID 反查通道。
fn resolve_unknown_transports(app: &AppHandle, devices: &mut [IosDevice]) {
    let unknown: Vec<String> = devices
        .iter()
        .filter(|device| device.connection == "unknown")
        .map(|device| normalize_udid(&device.udid))
        .collect();
    if unknown.is_empty() {
        return;
    }
    let labels = match cached_transports(&unknown) {
        Some(labels) => labels,
        None => {
            let mut labels: HashMap<String, Vec<String>> = HashMap::new();
            for udid in simple_udids(app, "--usb") {
                labels
                    .entry(normalize_udid(&udid))
                    .or_default()
                    .push("USB".to_string());
            }
            for udid in simple_udids(app, "--network") {
                labels
                    .entry(normalize_udid(&udid))
                    .or_default()
                    .push("Network".to_string());
            }
            *lock_or_recover(transport_cache()) = Some(TransportCacheEntry {
                at: Instant::now(),
                labels: labels.clone(),
            });
            labels
        }
    };
    apply_transports(devices, &labels);
}

fn scan_devices(app: &AppHandle, full: bool) -> DeviceScan {
    let mut devices: Vec<IosDevice> = Vec::new();
    let mut usbmux_error: Option<String> = None;
    let mut channel_ok = false;

    match run_backend(
        app,
        &["usbmux".to_string(), "list".to_string()],
        RunOptions {
            timeout: Some(Duration::from_secs(40)),
            ..Default::default()
        },
    ) {
        Ok(result) if result.code == 0 => match parse_device_list(&result.stdout) {
            Ok(list) => {
                channel_ok = true;
                for device in list {
                    push_device(&mut devices, device);
                }
            }
            Err(err) => usbmux_error = Some(err),
        },
        Ok(result) => {
            let message = tail_lines(
                if result.stderr.trim().is_empty() {
                    &result.stdout
                } else {
                    &result.stderr
                },
                6,
            );
            usbmux_error = Some(if message.is_empty() {
                "无法获取设备列表，请确认已安装 usbmuxd / Apple 移动设备支持".to_string()
            } else {
                message
            });
        }
        Err(err) => usbmux_error = Some(err),
    }

    // The simple list only carries UDIDs; use it to keep devices visible when
    // the full listing cannot be parsed.
    if !channel_ok {
        if let Ok(simple) = run_backend(
            app,
            &[
                "usbmux".to_string(),
                "list".to_string(),
                "--simple".to_string(),
            ],
            RunOptions {
                timeout: Some(Duration::from_secs(20)),
                ..Default::default()
            },
        ) {
            if simple.code == 0 {
                if let Ok(parsed) = serde_json::from_str::<Value>(simple.stdout.trim()) {
                    if let Some(items) = parsed.as_array() {
                        channel_ok = true;
                        for udid in items.iter().filter_map(Value::as_str) {
                            push_device(&mut devices, provisional_device(udid));
                        }
                    }
                }
            }
        }
    }

    let has_network_device = devices
        .iter()
        .any(|device| device.channels.iter().any(|channel| channel == "Network"));
    // Bonjour cannot see USB devices but can add a second network device that
    // usbmux missed; a manual full refresh pays that cost on purpose.
    let probe_bonjour = full || !has_network_device;
    if probe_bonjour {
        for device in list_bonjour_devices(app) {
            push_device(&mut devices, device);
        }
    }

    resolve_unknown_transports(app, &mut devices);
    fill_device_metadata(app, &mut devices);
    finalize_devices(&mut devices);
    DeviceScan {
        devices,
        channel_ok,
        error: if channel_ok { None } else { usbmux_error },
        bonjour_probed: probe_bonjour,
        scanned_at: now_ms(),
    }
}

struct ScanCacheEntry {
    at: std::time::Instant,
    full: bool,
    scan: DeviceScan,
}

const SCAN_CACHE_TTL: Duration = Duration::from_secs(2);

fn scan_cache() -> &'static std::sync::Mutex<Option<ScanCacheEntry>> {
    static CACHE: std::sync::OnceLock<std::sync::Mutex<Option<ScanCacheEntry>>> =
        std::sync::OnceLock::new();
    CACHE.get_or_init(|| std::sync::Mutex::new(None))
}

fn scan_lock() -> &'static std::sync::Mutex<()> {
    static LOCK: std::sync::OnceLock<std::sync::Mutex<()>> = std::sync::OnceLock::new();
    LOCK.get_or_init(|| std::sync::Mutex::new(()))
}

fn lock_or_recover<T>(mutex: &std::sync::Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn cached_scan(full: bool) -> Option<DeviceScan> {
    let guard = lock_or_recover(scan_cache());
    guard.as_ref().and_then(|entry| {
        if entry.at.elapsed() < SCAN_CACHE_TTL && (entry.full || !full) {
            Some(entry.scan.clone())
        } else {
            None
        }
    })
}

/// Device discovery shared by the device page and the environment check.
/// `full` also probes Bonjour even when a network device is already known.
pub fn list_devices(app: &AppHandle, full: bool) -> DeviceScan {
    if let Some(scan) = cached_scan(full) {
        return scan;
    }
    let _guard = lock_or_recover(scan_lock());
    // Another caller may have completed a scan while this one waited.
    if let Some(scan) = cached_scan(full) {
        return scan;
    }
    let scan = scan_devices(app, full);
    *lock_or_recover(scan_cache()) = Some(ScanCacheEntry {
        at: std::time::Instant::now(),
        full,
        scan: scan.clone(),
    });
    scan
}

/// Returns the UDID of the only connected device. Used when importing a
/// pairing record that does not carry a device UDID in its file name.
pub fn single_device_hint(app: &AppHandle) -> Option<String> {
    if let Ok(result) = run_backend(
        app,
        &[
            "usbmux".to_string(),
            "list".to_string(),
            "--simple".to_string(),
        ],
        RunOptions {
            timeout: Some(Duration::from_secs(12)),
            ..Default::default()
        },
    ) {
        if result.code == 0 {
            if let Ok(parsed) = serde_json::from_str::<Value>(result.stdout.trim()) {
                if let Some(items) = parsed.as_array() {
                    if items.len() == 1 {
                        return items[0].as_str().map(str::to_string);
                    }
                    if !items.is_empty() {
                        return None;
                    }
                }
            }
        }
    }
    let devices = list_bonjour_devices(app);
    if devices.len() == 1 {
        Some(devices[0].udid.clone())
    } else {
        None
    }
}

fn job_line_handler(job: &Arc<Job>) -> LineHandler {
    let target = job.clone();
    Arc::new(move |line: &str, stream: Stream| {
        let label = match stream {
            Stream::Stderr => "stderr",
            Stream::Stdout => "stdout",
        };
        target.log(line, label);
    })
}

fn temp_pair_file(app: &AppHandle, udid: &str) -> PathBuf {
    let safe: String = udid
        .chars()
        .map(|ch| if ch.is_ascii_alphanumeric() || ch == '-' { ch } else { '_' })
        .collect();
    temp_root_dir(app).join(format!("pair-{safe}.plist"))
}

struct PairRecordProbe {
    path: Option<PathBuf>,
    error: Option<String>,
}

fn probe_pair_record(app: &AppHandle, udid: &str, job: &Arc<Job>) -> PairRecordProbe {
    let temp = temp_pair_file(app, udid);
    let _ = fs::remove_file(&temp);
    let result = run_backend(
        app,
        &[
            "lockdown".to_string(),
            "save-pair-record".to_string(),
            temp.display().to_string(),
            "--udid".to_string(),
            udid.to_string(),
        ],
        RunOptions {
            timeout: Some(Duration::from_secs(30)),
            cancel: Some(job.cancel_flag()),
            on_line: Some(job_line_handler(job)),
        },
    );
    match result {
        Ok(result) => {
            let size = fs::metadata(&temp).map(|meta| meta.len()).unwrap_or(0);
            if result.code == 0 && size > 100 {
                return PairRecordProbe {
                    path: Some(temp),
                    error: None,
                };
            }
            let _ = fs::remove_file(&temp);
            let message = tail_lines(
                if result.stderr.trim().is_empty() {
                    &result.stdout
                } else {
                    &result.stderr
                },
                6,
            );
            PairRecordProbe {
                path: None,
                error: Some(if message.is_empty() {
                    "本机没有该设备的配对记录".to_string()
                } else {
                    message
                }),
            }
        }
        Err(err) => {
            let _ = fs::remove_file(&temp);
            PairRecordProbe {
                path: None,
                error: Some(err),
            }
        }
    }
}

fn friendly_pair_error(raw: &str) -> String {
    let text = raw.to_ascii_lowercase();
    if text.contains("userdenied")
        || text.contains("denied pairing")
        || text.contains("user denied")
    {
        return "设备上拒绝了配对。请重试，并在设备弹窗中点击“信任”。".to_string();
    }
    if text.contains("pending") || text.contains("timeout") || text.contains("timed out") {
        return "未在设备上确认配对。请保持设备解锁，并在“信任此电脑”弹窗中点击“信任”。".to_string();
    }
    if text.contains("network") && text.contains("pair") {
        return "设备当前通过 Wi-Fi 连接。配对必须使用 USB 数据线，请插线后重试。".to_string();
    }
    if text.contains("devicepublickey") || text.contains("pairingerror") {
        return "无法读取设备配对密钥。设备可能已与另一台电脑配对、处于锁定状态或连接不稳定；请解锁并重新插拔 USB 后重试。".to_string();
    }
    if text.contains("nodeviceconnected") || text.contains("no device") || text.contains("not found") {
        return "未找到设备，请确认 USB 数据线已连接、设备已解锁。".to_string();
    }
    if text.contains("already paired") {
        return "设备已与本机配对，无需重复配对。".to_string();
    }
    if raw.trim().is_empty() {
        "配对失败。请确认设备已解锁，并在“信任此电脑”弹窗中点击“信任”。".to_string()
    } else {
        raw.to_string()
    }
}

/// Windows keeps the host record under Apple's shared Lockdown folder and the
/// Apple Mobile Device Service refuses to overwrite it (SavePairRecord reports
/// 183 / ERROR_ALREADY_EXISTS). Removing the record forces a clean pairing
/// attempt instead of the endless trust loop.
#[cfg(target_os = "windows")]
fn clear_stale_pair_records(app: &AppHandle, udid: &str) -> Result<usize, String> {
    let mut files = Vec::new();
    let program_data = std::env::var_os("ALLUSERSPROFILE")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("C:\\ProgramData"));
    files.push(
        program_data
            .join("Apple")
            .join("Lockdown")
            .join(format!("{udid}.plist")),
    );
    if let Some(profile) = std::env::var_os("USERPROFILE") {
        let profile = PathBuf::from(profile);
        for base in ["Roaming", "Local"] {
            files.push(
                profile
                    .join("AppData")
                    .join(base)
                    .join("Apple Computer")
                    .join("Lockdown")
                    .join(format!("{udid}.plist")),
            );
        }
    }
    files.push(pairing_home_dir(app).join(format!("{udid}.plist")));

    let mut removed = 0;
    let mut failures = Vec::new();
    for file in files {
        if !file.exists() {
            continue;
        }
        if let Ok(metadata) = fs::metadata(&file) {
            let mut permissions = metadata.permissions();
            if permissions.readonly() {
                permissions.set_readonly(false);
                let _ = fs::set_permissions(&file, permissions);
            }
        }
        match fs::remove_file(&file) {
            Ok(()) => removed += 1,
            Err(err) => failures.push(format!("{}（{err}）", file.display())),
        }
    }
    if removed > 0 || failures.is_empty() {
        Ok(removed)
    } else {
        Err(failures.join("；"))
    }
}

#[cfg(not(target_os = "windows"))]
fn clear_stale_pair_records(_app: &AppHandle, _udid: &str) -> Result<usize, String> {
    Ok(0)
}

fn run_pair_attempt(app: &AppHandle, udid: &str, job: &Arc<Job>) -> Result<RunResult, String> {
    run_backend(
        app,
        &[
            "lockdown".to_string(),
            "pair".to_string(),
            "--udid".to_string(),
            udid.to_string(),
        ],
        RunOptions {
            timeout: Some(Duration::from_secs(180)),
            cancel: Some(job.cancel_flag()),
            on_line: Some(job_line_handler(job)),
        },
    )
}

fn pair_failure_text(result: &RunResult) -> String {
    tail_lines(
        if result.stderr.trim().is_empty() {
            &result.stdout
        } else {
            &result.stderr
        },
        10,
    )
}

fn pair_record_works(app: &AppHandle, udid: &str) -> bool {
    match run_backend(
        app,
        &[
            "lockdown".to_string(),
            "info".to_string(),
            "--udid".to_string(),
            udid.to_string(),
        ],
        RunOptions {
            timeout: Some(Duration::from_secs(30)),
            ..Default::default()
        },
    ) {
        Ok(result) if result.code == 0 => true,
        Ok(result) => {
            let raw = tail_lines(
                if result.stderr.trim().is_empty() {
                    &result.stdout
                } else {
                    &result.stderr
                },
                6,
            );
            let lower = raw.to_ascii_lowercase();
            !is_pair_record_conflict(&raw)
                && !lower.contains("pairing")
                && !lower.contains("pair record")
                && !lower.contains("invalid host id")
                && !lower.contains("not paired")
                && !lower.contains("trust")
        }
        // A backend hiccup is not proof that the record is broken.
        Err(_) => true,
    }
}

pub fn pair_device(
    app: &AppHandle,
    udid: &str,
    job: &Arc<Job>,
    connection: Option<&str>,
) -> Result<(), String> {
    if let Some(connection) = connection {
        if connection != "USB" {
            return Err("配对需要通过 USB 数据线连接设备。请插上数据线后重试。".to_string());
        }
    }

    job.log("检查设备是否已有可复用的配对记录…", "system");
    let existing = probe_pair_record(app, udid, job);
    if let Some(path) = existing.path {
        let _ = fs::remove_file(path);
        if pair_record_works(app, udid) {
            job.log("本机已有该设备的配对记录，无需重新配对。", "system");
            return Ok(());
        }
        job.log(
            "现有配对记录无法建立会话，正在清理并重新配对。",
            "system",
        );
        if let Ok(removed) = clear_stale_pair_records(app, udid) {
            if removed > 0 {
                job.log(
                    &format!("已清理 {removed} 个过期的配对记录文件。"),
                    "system",
                );
            }
        }
    }

    job.log(
        "设备尚未配对，开始配对。请解锁设备，并在弹窗中点击“信任此电脑”。",
        "system",
    );
    let mut result = run_pair_attempt(app, udid, job)?;
    if result.code != 0 && !result.canceled {
        let raw = pair_failure_text(&result);
        if is_pair_record_conflict(&raw) {
            match clear_stale_pair_records(app, udid) {
                Ok(removed) if removed > 0 => {
                    job.log(
                        &format!(
                            "检测到过期的配对记录，已清理 {removed} 个文件；请重新在设备上点击“信任此电脑”。"
                        ),
                        "system",
                    );
                    result = run_pair_attempt(app, udid, job)?;
                }
                Ok(_) => {}
                Err(err) => job.log(&format!("清理过期配对记录失败：{err}"), "stderr"),
            }
        }
    }

    if result.canceled {
        return Err("配对已取消".to_string());
    }
    if result.timed_out {
        return Err(
            "配对超时。请保持设备解锁，并在“信任此电脑”弹窗中点击“信任”。".to_string(),
        );
    }
    if result.code != 0 {
        let retry = probe_pair_record(app, udid, job);
        if let Some(path) = retry.path {
            let _ = fs::remove_file(path);
            job.log("配对记录已生成，按配对成功处理。", "system");
            return Ok(());
        }
        return Err(friendly_pair_error(&pair_failure_text(&result)));
    }
    Ok(())
}

fn parse_wifi_enabled(text: &str) -> Option<bool> {
    serde_json::from_str::<Value>(text.trim())
        .ok()
        .and_then(|parsed| {
            parsed
                .get("EnableWifiConnections")
                .and_then(Value::as_bool)
        })
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WifiOutcome {
    Enabled,
    AlreadyEnabled,
    /// The setting command returned success but the device did not confirm it.
    Unconfirmed,
}

pub fn enable_wifi_connections(
    app: &AppHandle,
    udid: &str,
    job: &Arc<Job>,
    connection: Option<&str>,
) -> Result<WifiOutcome, String> {
    if let Some(connection) = connection {
        if connection != "USB" {
            return Err("开启无线连接需要通过 USB 数据线连接设备。请插上数据线后重试。".to_string());
        }
    }

    job.log("检查配对状态…", "system");
    let probe = probe_pair_record(app, udid, job);
    let Some(path) = probe.path else {
        let extra = probe
            .error
            .map(|error| format!("\n{error}"))
            .unwrap_or_default();
        return Err(format!(
            "设备尚未配对，无法开启无线连接。请先在「设备」页用 USB 完成配对。{extra}"
        ));
    };
    let _ = fs::remove_file(path);

    job.log("读取当前无线连接状态…", "system");
    let current = run_backend(
        app,
        &[
            "lockdown".to_string(),
            "wifi-connections".to_string(),
            "--udid".to_string(),
            udid.to_string(),
        ],
        RunOptions {
            timeout: Some(Duration::from_secs(30)),
            cancel: Some(job.cancel_flag()),
            on_line: Some(job_line_handler(job)),
        },
    );
    if let Ok(result) = &current {
        if result.code == 0 {
            if let Some(enabled) = parse_wifi_enabled(&result.stdout) {
                job.log(
                    &format!(
                        "当前无线连接状态：{}",
                        if enabled { "已开启" } else { "未开启" }
                    ),
                    "system",
                );
                if enabled {
                    job.log(
                        "无线连接本来就是开启状态，无需重复设置。请直接刷新设备列表。",
                        "system",
                    );
                    return Ok(WifiOutcome::AlreadyEnabled);
                }
            }
        }
    }

    job.log("正在开启无线连接…", "system");
    let result = run_backend(
        app,
        &[
            "lockdown".to_string(),
            "wifi-connections".to_string(),
            "on".to_string(),
            "--udid".to_string(),
            udid.to_string(),
        ],
        RunOptions {
            timeout: Some(Duration::from_secs(60)),
            cancel: Some(job.cancel_flag()),
            on_line: Some(job_line_handler(job)),
        },
    )?;

    if result.canceled {
        return Err("操作已取消".to_string());
    }
    if result.code != 0 {
        let message = tail_lines(
            if result.stderr.trim().is_empty() {
                &result.stdout
            } else {
                &result.stderr
            },
            8,
        );
        return Err(if message.is_empty() {
            "无法开启无线连接".to_string()
        } else {
            message
        });
    }

    // A command exit code of 0 only means the request was accepted; read the
    // state back so "unknown" is never reported as a confirmed success.
    let verify = run_backend(
        app,
        &[
            "lockdown".to_string(),
            "wifi-connections".to_string(),
            "--udid".to_string(),
            udid.to_string(),
        ],
        RunOptions {
            timeout: Some(Duration::from_secs(30)),
            cancel: Some(job.cancel_flag()),
            on_line: Some(job_line_handler(job)),
        },
    );
    let verify = match verify {
        Ok(verify) if verify.code == 0 => verify,
        Ok(verify) => {
            let message = tail_lines(
                if verify.stderr.trim().is_empty() {
                    &verify.stdout
                } else {
                    &verify.stderr
                },
                4,
            );
            job.log(
                &format!(
                    "无法回读无线连接状态：{}",
                    if message.is_empty() {
                        "设备未返回结果".to_string()
                    } else {
                        message
                    }
                ),
                "system",
            );
            return Ok(WifiOutcome::Unconfirmed);
        }
        Err(err) => {
            job.log(&format!("无法回读无线连接状态：{err}"), "system");
            return Ok(WifiOutcome::Unconfirmed);
        }
    };
    let text = verify.stdout.trim();
    job.log(&format!("无线连接状态：{text}"), "system");
    match parse_wifi_enabled(text) {
        Some(true) => Ok(WifiOutcome::Enabled),
        Some(false) => Err("设备返回的无线连接状态仍为关闭，请重试。".to_string()),
        None => {
            job.log(
                "设备返回的内容无法识别，请拔掉数据线后刷新设备列表确认是否已通过 Wi-Fi 出现。",
                "system",
            );
            Ok(WifiOutcome::Unconfirmed)
        }
    }
}

pub fn export_pair_record(
    app: &AppHandle,
    udid: &str,
    destination: &Path,
    job: Option<&Arc<Job>>,
) -> Result<(), String> {
    if let Some(parent) = destination.parent() {
        fs::create_dir_all(parent).map_err(|err| err.to_string())?;
    }
    let result = run_backend(
        app,
        &[
            "lockdown".to_string(),
            "save-pair-record".to_string(),
            destination.display().to_string(),
            "--udid".to_string(),
            udid.to_string(),
        ],
        RunOptions {
            timeout: Some(Duration::from_secs(60)),
            cancel: job.map(|job| job.cancel_flag()),
            on_line: job.map(|job| job_line_handler(job)),
        },
    )?;
    if result.code != 0 || !destination.exists() {
        let message = tail_lines(
            if result.stderr.trim().is_empty() {
                &result.stdout
            } else {
                &result.stderr
            },
            6,
        );
        return Err(if message.is_empty() {
            "导出配对文件失败".to_string()
        } else {
            message
        });
    }
    Ok(())
}

#[derive(Clone)]
struct InstallAttempt {
    label: String,
    flags: Vec<String>,
}

/// Removes a sanitized temporary IPA when the install attempt finishes.
struct TempPath(PathBuf);

impl Drop for TempPath {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}

fn install_attempts(connection: &str, ipa_path: &str, udid: &str) -> Vec<InstallAttempt> {
    let base = vec![
        "apps".to_string(),
        "install".to_string(),
        ipa_path.to_string(),
        "--udid".to_string(),
        udid.to_string(),
    ];
    let mut attempts = Vec::new();
    if connection == "Network" {
        attempts.push(InstallAttempt {
            label: "默认无线通道".to_string(),
            flags: base.clone(),
        });
        let mut mobdev2 = base.clone();
        mobdev2.push("--mobdev2".to_string());
        attempts.push(InstallAttempt {
            label: "Wi-Fi 直连 (mobdev2)".to_string(),
            flags: mobdev2.clone(),
        });
        if cfg!(target_os = "macos") {
            let mut native = base.clone();
            native.push("--native".to_string());
            attempts.push(InstallAttempt {
                label: "macOS 原生无线隧道".to_string(),
                flags: native,
            });
        }
        mobdev2.push("--streaming".to_string());
        attempts.push(InstallAttempt {
            label: "Wi-Fi 流式安装".to_string(),
            flags: mobdev2,
        });
    } else {
        attempts.push(InstallAttempt {
            label: "USB 安装".to_string(),
            flags: base.clone(),
        });
        let mut streaming = base.clone();
        streaming.push("--streaming".to_string());
        attempts.push(InstallAttempt {
            label: "USB 流式安装".to_string(),
            flags: streaming,
        });
        if cfg!(target_os = "macos") {
            let mut native = base;
            native.push("--native".to_string());
            attempts.push(InstallAttempt {
                label: "macOS 原生隧道".to_string(),
                flags: native,
            });
        }
    }
    attempts
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InstallAttemptInfo {
    pub label: String,
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub kind: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub summary: Option<String>,
    pub elapsed_ms: u64,
}

pub struct InstallReport {
    pub transport: String,
    pub attempts: Vec<InstallAttemptInfo>,
}

pub struct InstallFailure {
    pub message: String,
    pub kind: String,
    pub attempts: Vec<InstallAttemptInfo>,
}

fn install_failure(
    kind: InstallErrorKind,
    summary: &str,
    network: bool,
    attempts: Vec<InstallAttemptInfo>,
) -> InstallFailure {
    let advice = install_error_advice(kind, network);
    let message = if kind == InstallErrorKind::Canceled {
        advice.to_string()
    } else if summary.trim().is_empty() {
        format!("安装失败。{advice}")
    } else {
        format!("安装失败：{summary}\n{advice}")
    };
    InstallFailure {
        message,
        kind: kind.as_str().to_string(),
        attempts,
    }
}

pub fn install_package(
    app: &AppHandle,
    ipa_path: &str,
    device: (&str, &str, Option<&str>),
    job: &Arc<Job>,
) -> Result<InstallReport, InstallFailure> {
    let (udid, connection, product_version) = device;
    let network = connection == "Network";
    if !Path::new(ipa_path).exists() {
        return Err(InstallFailure {
            message: format!("IPA 文件不存在：{ipa_path}"),
            kind: InstallErrorKind::Unknown.as_str().to_string(),
            attempts: Vec::new(),
        });
    }
    let mut _cleaned_ipa: Option<TempPath> = None;
    let mut install_source = ipa_path.to_string();
    match crate::ipa::has_apple_double_entries(Path::new(ipa_path)) {
        Ok(true) => {
            let temp = temp_root_dir(app).join(format!("install-{}-clean.ipa", job.id));
            match crate::ipa::strip_apple_double_entries(Path::new(ipa_path), &temp) {
                Ok(_) => {
                    job.log(
                        "已移除 IPA 中的 macOS 元数据（Payload/._*.app），避免安装时报 IXErrorDomain 10。",
                        "system",
                    );
                    install_source = temp.display().to_string();
                    _cleaned_ipa = Some(TempPath(temp));
                }
                Err(err) => {
                    job.log(&format!("清理 IPA 元数据失败，将尝试安装原文件：{err}"), "stderr")
                }
            }
        }
        Ok(false) => {}
        Err(err) => job.log(&format!("无法检查 IPA 元数据：{err}"), "stderr"),
    }
    let mut queue: std::collections::VecDeque<InstallAttempt> =
        install_attempts(connection, &install_source, udid).into();
    let mut total = queue.len();
    let mut records: Vec<InstallAttemptInfo> = Vec::new();
    let mut last_kind = InstallErrorKind::Unknown;
    let mut last_summary = String::new();
    let mut pair_repaired = false;
    let started = std::time::Instant::now();

    job.log(
        &format!("共 {total} 个安装通道，单次最长 20 分钟；遇到连接问题会自动换通道，可随时取消。"),
        "system",
    );

    let mut index = 0usize;
    while let Some(attempt) = queue.pop_front() {
        index += 1;
        if job.is_canceled() {
            return Err(install_failure(
                InstallErrorKind::Canceled,
                "",
                network,
                records,
            ));
        }
        let extra = product_version
            .map(|version| format!("（iOS {version}）"))
            .unwrap_or_default();
        job.log(
            &format!(
                "第 {}/{total} 次尝试：{}{extra}（已用 {} 秒）",
                index,
                attempt.label,
                started.elapsed().as_secs()
            ),
            "system",
        );
        job.stage("installing");
        job.set_transport(&attempt.label);

        let attempt_started = std::time::Instant::now();
        let result = match run_backend(
            app,
            &attempt.flags,
            RunOptions {
                timeout: Some(Duration::from_secs(20 * 60)),
                cancel: Some(job.cancel_flag()),
                on_line: Some(job_line_handler(job)),
            },
        ) {
            Ok(result) => result,
            Err(err) => {
                let detail = classify_install_error(&err, false);
                let summary = if detail.summary.is_empty() {
                    err.clone()
                } else {
                    detail.summary.clone()
                };
                records.push(InstallAttemptInfo {
                    label: attempt.label.clone(),
                    ok: false,
                    kind: Some(detail.kind.as_str().to_string()),
                    summary: Some(summary.clone()),
                    elapsed_ms: attempt_started.elapsed().as_millis() as u64,
                });
                job.log(&format!("尝试失败：{} — {summary}", attempt.label), "stderr");
                if !detail.kind.retry_next() {
                    return Err(install_failure(detail.kind, &summary, network, records));
                }
                last_kind = detail.kind;
                last_summary = summary;
                continue;
            }
        };

        if result.canceled {
            records.push(InstallAttemptInfo {
                label: attempt.label.clone(),
                ok: false,
                kind: Some(InstallErrorKind::Canceled.as_str().to_string()),
                summary: Some("已取消".to_string()),
                elapsed_ms: attempt_started.elapsed().as_millis() as u64,
            });
            return Err(install_failure(
                InstallErrorKind::Canceled,
                "已取消",
                network,
                records,
            ));
        }
        if result.code == 0 {
            records.push(InstallAttemptInfo {
                label: attempt.label.clone(),
                ok: true,
                kind: None,
                summary: None,
                elapsed_ms: attempt_started.elapsed().as_millis() as u64,
            });
            job.log(&format!("安装成功：{}", attempt.label), "system");
            return Ok(InstallReport {
                transport: attempt.label.clone(),
                attempts: records,
            });
        }

        let raw = tail_lines(
            if result.stderr.trim().is_empty() {
                &result.stdout
            } else {
                &result.stderr
            },
            10,
        );
        if !pair_repaired && is_pair_record_conflict(&raw) {
            match clear_stale_pair_records(app, udid) {
                Ok(removed) if removed > 0 => {
                    pair_repaired = true;
                    total += 1;
                    job.log(
                        &format!(
                            "检测到过期的配对记录，已清理 {removed} 个文件；正在重试本通道，请重新在设备上点击“信任此电脑”。"
                        ),
                        "system",
                    );
                    records.push(InstallAttemptInfo {
                        label: attempt.label.clone(),
                        ok: false,
                        kind: Some(InstallErrorKind::Untrusted.as_str().to_string()),
                        summary: Some("配对记录冲突，已清理并重试".to_string()),
                        elapsed_ms: attempt_started.elapsed().as_millis() as u64,
                    });
                    queue.push_front(attempt);
                    continue;
                }
                Ok(_) => {}
                Err(err) => job.log(&format!("清理过期配对记录失败：{err}"), "stderr"),
            }
        }
        let detail = classify_install_error(&raw, result.timed_out);
        let summary = if result.timed_out {
            format!("安装超时（{}）", attempt.label)
        } else if detail.summary.is_empty() {
            format!("{} 未返回失败原因", attempt.label)
        } else {
            detail.summary.clone()
        };
        records.push(InstallAttemptInfo {
            label: attempt.label.clone(),
            ok: false,
            kind: Some(detail.kind.as_str().to_string()),
            summary: Some(summary.clone()),
            elapsed_ms: attempt_started.elapsed().as_millis() as u64,
        });
        job.log(
            &format!(
                "尝试失败：{} — {}{}",
                attempt.label,
                summary,
                if detail.kind.retry_next() {
                    "（将尝试下一个通道）"
                } else {
                    "（停止自动重试）"
                }
            ),
            "stderr",
        );
        if !detail.kind.retry_next() {
            return Err(install_failure(detail.kind, &summary, network, records));
        }
        last_kind = detail.kind;
        last_summary = summary;
    }

    Err(install_failure(last_kind, &last_summary, network, records))
}

pub fn pairing_home(app: &AppHandle) -> PathBuf {
    pairing_home_dir(app)
}

fn device_marketing_name(product_type: &str) -> String {
    let name = match product_type {
        "iPhone10,1" | "iPhone10,4" => "iPhone 8",
        "iPhone10,2" | "iPhone10,5" => "iPhone 8 Plus",
        "iPhone10,3" | "iPhone10,6" => "iPhone X",
        "iPhone11,2" => "iPhone XS",
        "iPhone11,4" | "iPhone11,6" => "iPhone XS Max",
        "iPhone11,8" => "iPhone XR",
        "iPhone12,1" => "iPhone 11",
        "iPhone12,3" => "iPhone 11 Pro",
        "iPhone12,5" => "iPhone 11 Pro Max",
        "iPhone12,8" => "iPhone SE (2nd generation)",
        "iPhone13,1" => "iPhone 12 mini",
        "iPhone13,2" => "iPhone 12",
        "iPhone13,3" => "iPhone 12 Pro",
        "iPhone13,4" => "iPhone 12 Pro Max",
        "iPhone14,2" => "iPhone 13 Pro",
        "iPhone14,3" => "iPhone 13 Pro Max",
        "iPhone14,4" => "iPhone 13 mini",
        "iPhone14,5" => "iPhone 13",
        "iPhone14,6" => "iPhone SE (3rd generation)",
        "iPhone14,7" => "iPhone 14",
        "iPhone14,8" => "iPhone 14 Plus",
        "iPhone15,2" => "iPhone 14 Pro",
        "iPhone15,3" => "iPhone 14 Pro Max",
        "iPhone15,4" => "iPhone 15",
        "iPhone15,5" => "iPhone 15 Plus",
        "iPhone16,1" => "iPhone 15 Pro",
        "iPhone16,2" => "iPhone 15 Pro Max",
        "iPhone17,1" => "iPhone 16 Pro",
        "iPhone17,2" => "iPhone 16 Pro Max",
        "iPhone17,3" => "iPhone 16",
        "iPhone17,4" => "iPhone 16 Plus",
        "iPhone17,5" => "iPhone 16e",
        "iPhone18,1" => "iPhone 17 Pro",
        "iPhone18,2" => "iPhone 17 Pro Max",
        "iPhone18,3" => "iPhone 17",
        "iPhone18,4" => "iPhone Air",
        "iPad8,1" | "iPad8,2" | "iPad8,3" | "iPad8,4" => "iPad Pro 11-inch (1st generation)",
        "iPad8,5" | "iPad8,6" | "iPad8,7" | "iPad8,8" => {
            "iPad Pro 12.9-inch (3rd generation)"
        }
        "iPad8,9" | "iPad8,10" => "iPad Pro 11-inch (2nd generation)",
        "iPad8,11" | "iPad8,12" => "iPad Pro 12.9-inch (4th generation)",
        "iPad11,1" | "iPad11,2" => "iPad mini (5th generation)",
        "iPad11,3" | "iPad11,4" => "iPad Air (3rd generation)",
        "iPad11,6" | "iPad11,7" => "iPad (8th generation)",
        "iPad12,1" | "iPad12,2" => "iPad (9th generation)",
        "iPad13,1" | "iPad13,2" => "iPad Air (4th generation)",
        "iPad13,4" | "iPad13,5" => "iPad Pro 11-inch (3rd generation)",
        "iPad13,6" | "iPad13,7" => "iPad Pro 12.9-inch (5th generation)",
        "iPad13,8" | "iPad13,9" | "iPad13,10" | "iPad13,11" => {
            "iPad Pro 12.9-inch (6th generation)"
        }
        "iPad13,16" | "iPad13,17" => "iPad Air (5th generation)",
        "iPad13,18" | "iPad13,19" => "iPad (10th generation)",
        "iPad14,1" | "iPad14,2" => "iPad mini (6th generation)",
        "iPad14,3" | "iPad14,4" => "iPad Pro 11-inch (4th generation)",
        "iPad14,5" | "iPad14,6" => "iPad Pro 12.9-inch (6th generation)",
        "iPad14,8" | "iPad14,9" => "iPad Air 11-inch (M2)",
        "iPad14,10" | "iPad14,11" => "iPad Air 13-inch (M2)",
        "iPad16,3" | "iPad16,4" => "iPad Pro 11-inch (M4)",
        "iPad16,5" | "iPad16,6" => "iPad Pro 13-inch (M4)",
        "AppleTV6,2" => "Apple TV 4K (3rd generation)",
        "AppleTV11,1" => "Apple TV 4K (2nd generation)",
        "RealityDevice14,1" => "Apple Vision Pro",
        "Watch6,1" => "Apple Watch Series 6 (40mm)",
        "Watch6,2" => "Apple Watch Series 6 (44mm)",
        "Watch7,1" | "Watch7,3" => "Apple Watch Series 7 (41mm)",
        "Watch7,2" | "Watch7,4" => "Apple Watch Series 7 (45mm)",
        _ => product_type,
    };
    name.to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn usb_device(udid: &str, name: &str) -> IosDevice {
        IosDevice {
            udid: udid.to_string(),
            name: name.to_string(),
            device_class: "iPhone".to_string(),
            product_type: "iPhone16,1".to_string(),
            product_version: "18.4".to_string(),
            build_version: "22E240".to_string(),
            connection: "USB".to_string(),
            model_name: "iPhone 15 Pro".to_string(),
            channels: vec!["USB".to_string()],
            sources: vec!["usbmux".to_string()],
            last_seen_at: 1_700_000_000_000,
            provisional: false,
        }
    }

    fn network_device(udid: &str, name: &str) -> IosDevice {
        IosDevice {
            udid: udid.to_string(),
            name: name.to_string(),
            device_class: "iPhone".to_string(),
            product_type: "iPhone16,1".to_string(),
            product_version: "18.4".to_string(),
            build_version: "22E240".to_string(),
            connection: "Network".to_string(),
            model_name: "iPhone 15 Pro".to_string(),
            channels: vec!["Network".to_string()],
            sources: vec!["bonjour".to_string()],
            last_seen_at: 1_700_000_000_500,
            provisional: false,
        }
    }

    #[test]
    fn merges_same_udid_with_different_case_and_channels() {
        let mut devices = vec![usb_device("00008030-AAAA", "iPhone 15")];
        push_device(&mut devices, network_device("00008030-aaaa", "iPhone 15"));
        finalize_devices(&mut devices);

        assert_eq!(devices.len(), 1);
        assert_eq!(devices[0].udid, "00008030-AAAA");
        assert_eq!(devices[0].connection, "USB");
        assert_eq!(devices[0].channels, vec!["USB", "Network"]);
        assert_eq!(devices[0].sources, vec!["bonjour", "usbmux"]);
        assert_eq!(devices[0].last_seen_at, 1_700_000_000_500);
    }

    #[test]
    fn bonjour_upgrades_provisional_device_metadata() {
        let mut devices = vec![provisional_device("00008110-0001")];
        push_device(&mut devices, network_device("00008110-0001", "iPad Pro"));
        finalize_devices(&mut devices);

        assert_eq!(devices.len(), 1);
        assert!(!devices[0].provisional);
        assert_eq!(devices[0].connection, "Network");
        assert_eq!(devices[0].name, "iPad Pro");
        assert_eq!(devices[0].channels, vec!["Network"]);
        assert!(devices[0]
            .sources
            .contains(&"usbmux-simple".to_string()));
    }

    #[test]
    fn usb_metadata_wins_when_bonjour_reports_the_same_device() {
        let mut devices = vec![usb_device("00008030-BBBB", "iPhone 15")];
        push_device(&mut devices, network_device("00008030-bbbb", "iOS 设备"));
        finalize_devices(&mut devices);

        assert_eq!(devices[0].connection, "USB");
        assert_eq!(devices[0].name, "iPhone 15");
        assert_eq!(devices[0].product_version, "18.4");
        assert_eq!(devices[0].channels, vec!["USB", "Network"]);
    }

    #[test]
    fn sorts_usb_before_wifi_and_keeps_unknown_last() {
        let mut devices = vec![
            network_device("wifi-1", "Wi-Fi Phone"),
            provisional_device("unknown-1"),
            usb_device("usb-1", "Cable Phone"),
        ];
        finalize_devices(&mut devices);

        let order: Vec<&str> = devices.iter().map(|item| item.udid.as_str()).collect();
        assert_eq!(order, vec!["usb-1", "wifi-1", "unknown-1"]);
        assert_eq!(devices[2].connection, "unknown");
    }

    #[test]
    fn parses_simple_udid_listings() {
        assert_eq!(
            parse_simple_udids(r#"["00008110-0001","00008110-0002"]"#),
            vec!["00008110-0001", "00008110-0002"]
        );
        assert!(parse_simple_udids("").is_empty());
        assert!(parse_simple_udids("not json").is_empty());
        assert!(parse_simple_udids(r#"{"Identifier":"x"}"#).is_empty());
    }

    #[test]
    fn resolves_unknown_transport_from_simple_listings() {
        let mut devices = vec![
            provisional_device("00008110-0001"),
            provisional_device("00008110-0002"),
        ];
        let mut labels: HashMap<String, Vec<String>> = HashMap::new();
        labels.insert("00008110-0001".to_string(), vec!["USB".to_string()]);
        labels.insert(
            "00008110-0002".to_string(),
            vec!["USB".to_string(), "Network".to_string()],
        );

        apply_transports(&mut devices, &labels);
        finalize_devices(&mut devices);

        let usb = devices
            .iter()
            .find(|device| device.udid == "00008110-0001")
            .expect("usb device");
        assert_eq!(usb.connection, "USB");
        assert_eq!(usb.channels, vec!["USB"]);
        let both = devices
            .iter()
            .find(|device| device.udid == "00008110-0002")
            .expect("dual transport device");
        assert_eq!(both.connection, "USB");
        assert_eq!(both.channels, vec!["USB", "Network"]);
    }

    #[test]
    fn leaves_transport_unknown_without_matching_probe() {
        let mut devices = vec![provisional_device("00008110-0003")];
        apply_transports(&mut devices, &HashMap::new());
        finalize_devices(&mut devices);

        assert_eq!(devices[0].connection, "unknown");
        assert!(devices[0].channels.is_empty());
    }

    #[test]
    fn parses_lockdown_info_metadata() {
        let info = parse_lockdown_info(
            r#"{"DeviceName":"Alice 的 iPhone","DeviceClass":"iPhone","ProductType":"iPhone16,1","ProductVersion":"18.5","BuildVersion":"22F76","UniqueDeviceID":"00008150-0001"}"#,
        )
        .expect("metadata");

        assert_eq!(info.name.as_deref(), Some("Alice 的 iPhone"));
        assert_eq!(info.device_class.as_deref(), Some("iPhone"));
        assert_eq!(info.product_type.as_deref(), Some("iPhone16,1"));
        assert_eq!(info.product_version.as_deref(), Some("18.5"));
        assert_eq!(info.build_version.as_deref(), Some("22F76"));

        assert!(parse_lockdown_info("").is_none());
        assert!(parse_lockdown_info("not json").is_none());
        assert!(parse_lockdown_info(r#"{"Result":"Success"}"#).is_none());
    }

    #[test]
    fn fills_provisional_device_from_lockdown_info() {
        let mut devices = vec![provisional_device("00008150-0001")];
        let info = parse_lockdown_info(
            r#"{"DeviceName":"Alice 的 iPhone","DeviceClass":"iPhone","ProductType":"iPhone16,1","ProductVersion":"18.5","BuildVersion":"22F76"}"#,
        )
        .expect("metadata");

        apply_metadata(&mut devices[0], &info);
        finalize_devices(&mut devices);

        let device = &devices[0];
        assert_eq!(device.name, "Alice 的 iPhone");
        assert_eq!(device.model_name, "iPhone 15 Pro");
        assert_eq!(device.product_version, "18.5");
        assert_eq!(device.build_version, "22F76");
        assert!(!device.provisional);
    }

    #[test]
    fn reads_wifi_state_only_when_the_device_answers_clearly() {
        assert_eq!(parse_wifi_enabled(r#"{"EnableWifiConnections": true}"#), Some(true));
        assert_eq!(parse_wifi_enabled(r#"{"EnableWifiConnections": false}"#), Some(false));
        assert_eq!(parse_wifi_enabled(r#"{"EnableWifiConnections": null}"#), None);
        assert_eq!(parse_wifi_enabled("not json"), None);
        assert_eq!(parse_wifi_enabled(""), None);
    }
}

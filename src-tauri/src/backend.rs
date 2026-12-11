use serde::Serialize;
use serde_json::Value;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;
use tauri::AppHandle;

use crate::exec::{run_command, tail_lines, LineHandler, RunOptions, Stream};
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
        connection: normalize_connection(raw.get("ConnectionType")),
        model_name: device_marketing_name(&product_type),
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

pub fn list_devices(app: &AppHandle) -> Result<Vec<IosDevice>, String> {
    let mut devices: Vec<IosDevice> = Vec::new();
    let mut usbmux_error: Option<String> = None;

    match run_backend(
        app,
        &["usbmux".to_string(), "list".to_string()],
        RunOptions {
            timeout: Some(Duration::from_secs(40)),
            ..Default::default()
        },
    ) {
        Ok(result) if result.code == 0 => match parse_device_list(&result.stdout) {
            Ok(list) => devices.extend(list),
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

    if devices.is_empty() {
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
                        devices.extend(items.iter().filter_map(Value::as_str).map(|udid| IosDevice {
                            udid: udid.to_string(),
                            name: "iOS 设备".to_string(),
                            device_class: "iPhone".to_string(),
                            product_type: String::new(),
                            product_version: String::new(),
                            build_version: String::new(),
                            connection: "unknown".to_string(),
                            model_name: "iOS 设备".to_string(),
                        }));
                    }
                }
            }
        }
    }

    let has_network_device = devices
        .iter()
        .any(|device| device.connection == "Network");
    if !has_network_device {
        for device in list_bonjour_devices(app) {
            if let Some(existing) = devices
                .iter_mut()
                .find(|item| item.udid.eq_ignore_ascii_case(&device.udid))
            {
                if existing.connection == "unknown" {
                    *existing = device;
                }
            } else {
                devices.push(device);
            }
        }
    }

    fn connection_rank(connection: &str) -> u8 {
        match connection {
            "USB" => 0,
            "Network" => 1,
            _ => 2,
        }
    }
    devices.sort_by_key(|device| connection_rank(&device.connection));

    if !devices.is_empty() {
        return Ok(devices);
    }
    if let Some(error) = usbmux_error {
        if !error.trim().is_empty() {
            return Err(error);
        }
    }
    Ok(Vec::new())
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
        job.log("本机已有该设备的配对记录，无需重新配对。", "system");
        return Ok(());
    }

    job.log(
        "设备尚未配对，开始配对。请解锁设备，并在弹窗中点击“信任此电脑”。",
        "system",
    );
    let result = run_backend(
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
    )?;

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
        let raw = tail_lines(
            if result.stderr.trim().is_empty() {
                &result.stdout
            } else {
                &result.stderr
            },
            10,
        );
        return Err(friendly_pair_error(&raw));
    }
    Ok(())
}

pub fn enable_wifi_connections(
    app: &AppHandle,
    udid: &str,
    job: &Arc<Job>,
    connection: Option<&str>,
) -> Result<(), String> {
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
            if let Ok(parsed) = serde_json::from_str::<Value>(result.stdout.trim()) {
                if let Some(enabled) = parsed
                    .get("EnableWifiConnections")
                    .and_then(Value::as_bool)
                {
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
                        return Ok(());
                    }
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
    )?;
    if verify.code == 0 {
        let text = verify.stdout.trim();
        job.log(&format!("无线连接状态：{text}"), "system");
        if let Ok(parsed) = serde_json::from_str::<Value>(text) {
            if parsed
                .get("EnableWifiConnections")
                .and_then(Value::as_bool)
                == Some(false)
            {
                return Err("设备返回的无线连接状态仍为关闭，请重试。".to_string());
            }
        }
    }
    job.log(
        "无线设置已更新。设备可能会短暂离线，请拔掉数据线后等待几秒再刷新设备列表。",
        "system",
    );
    Ok(())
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

struct InstallAttempt {
    label: String,
    flags: Vec<String>,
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

pub fn install_package(
    app: &AppHandle,
    ipa_path: &str,
    device: (&str, &str, Option<&str>),
    job: &Arc<Job>,
) -> Result<String, String> {
    let (udid, connection, product_version) = device;
    if !Path::new(ipa_path).exists() {
        return Err(format!("IPA 文件不存在：{ipa_path}"));
    }
    let attempts = install_attempts(connection, ipa_path, udid);
    let total = attempts.len();
    let mut last_error = String::new();

    for (index, attempt) in attempts.iter().enumerate() {
        if job.is_canceled() {
            return Err("安装已取消".to_string());
        }
        let extra = product_version
            .map(|version| format!("（iOS {version}）"))
            .unwrap_or_default();
        job.log(
            &format!("第 {}/{total} 次尝试：{}{extra}", index + 1, attempt.label),
            "system",
        );
        job.stage("installing");
        job.set_transport(&attempt.label);

        let result = run_backend(
            app,
            &attempt.flags,
            RunOptions {
                timeout: Some(Duration::from_secs(20 * 60)),
                cancel: Some(job.cancel_flag()),
                on_line: Some(job_line_handler(job)),
            },
        )?;

        if result.canceled {
            return Err("安装已取消".to_string());
        }
        if result.code == 0 {
            job.log(&format!("安装成功：{}", attempt.label), "system");
            return Ok(attempt.label.clone());
        }

        last_error = tail_lines(
            if result.stderr.trim().is_empty() {
                &result.stdout
            } else {
                &result.stderr
            },
            10,
        );
        if result.timed_out {
            last_error = format!("安装超时（{}）", attempt.label);
        }
        job.log(
            &format!(
                "尝试失败：{}{}",
                attempt.label,
                if last_error.is_empty() {
                    String::new()
                } else {
                    format!("\n{last_error}")
                }
            ),
            "stderr",
        );
    }

    Err(format!(
        "安装失败{}{}\n提示：iOS 17+ 无线安装需要设备与本机在同一 Wi-Fi，且已通过 USB 配对并开启“无线连接”；必要时请重新插入 USB。",
        if last_error.is_empty() { "" } else { "：" },
        last_error
    ))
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

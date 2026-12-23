#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod backend;
mod certs;
mod exec;
mod install_error;
mod ipa;
mod jobs;
mod operations;
mod pairing;
mod paths;
mod preflight;
mod profile;
mod settings;
mod zsign;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager, State, Window};
use tauri_plugin_dialog::DialogExt;

use crate::certs::ImportCertRequest;
use crate::exec::{run_command, tail_lines, RunOptions};
use crate::jobs::{JobLogLine, JobManager, JobState};
use crate::settings::{SettingsState, StudioSettings};
use crate::zsign::SignOptions;

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct PickFileOptions {
    title: Option<String>,
    extensions: Option<Vec<String>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PickCertFilesResult {
    p12_path: String,
    profile_path: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct InstallRequest {
    ipa_path: String,
    udid: String,
    connection: String,
    product_version: Option<String>,
}

fn truncate_error(value: &str) -> String {
    value.chars().take(600).collect()
}

fn open_path(path: &Path) -> Result<(), String> {
    if !path.exists() {
        return Err("路径不存在".to_string());
    }
    let status = if cfg!(target_os = "macos") {
        Command::new("open").arg(path).status()
    } else if cfg!(target_os = "windows") {
        Command::new("explorer").arg(path).status()
    } else {
        Command::new("xdg-open").arg(path).status()
    };
    status
        .map(|_| ())
        .map_err(|err| truncate_error(&err.to_string()))
}

/// Opens Explorer with the file selected. The Shell API avoids the command-line
/// quoting pitfalls that made Explorer fall back to the user's Documents folder.
#[cfg(target_os = "windows")]
fn reveal_in_file_manager(path: &Path) -> Result<(), String> {
    let target = path.to_path_buf();
    std::thread::spawn(move || reveal_in_sta_thread(&target))
        .join()
        .map_err(|_| "打开资源管理器时线程异常退出".to_string())?
}

/// `SHOpenFolderAndSelectItems` expects a single-threaded apartment, so the
/// call runs on a dedicated thread with its own COM initialization.
#[cfg(target_os = "windows")]
fn reveal_in_sta_thread(path: &Path) -> Result<(), String> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::System::Com::{
        CoInitializeEx, CoUninitialize, COINIT_APARTMENTTHREADED,
    };
    use windows_sys::Win32::UI::Shell::{
        ILFree, SHOpenFolderAndSelectItems, SHParseDisplayName,
    };

    let wide: Vec<u16> = path
        .as_os_str()
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    unsafe {
        let initialized = CoInitializeEx(std::ptr::null(), COINIT_APARTMENTTHREADED as u32) >= 0;
        let mut pidl = std::ptr::null_mut();
        let parsed = SHParseDisplayName(
            wide.as_ptr(),
            std::ptr::null_mut(),
            &mut pidl,
            0,
            std::ptr::null_mut(),
        );
        let opened = if parsed >= 0 {
            SHOpenFolderAndSelectItems(pidl, 0, std::ptr::null(), 0)
        } else {
            parsed
        };
        if !pidl.is_null() {
            ILFree(pidl);
        }
        if initialized {
            CoUninitialize();
        }
        if parsed < 0 {
            return Err(format!("无法定位文件（0x{:08X}）", parsed as u32));
        }
        if opened < 0 {
            return Err(format!("无法打开资源管理器（0x{:08X}）", opened as u32));
        }
    }
    Ok(())
}

fn reveal_path(path: &Path) -> Result<(), String> {
    if !path.exists() {
        return Err("路径不存在".to_string());
    }
    if path.is_dir() {
        return open_path(path);
    }
    #[cfg(target_os = "linux")]
    {
        return open_path(path.parent().unwrap_or(path));
    }
    #[cfg(target_os = "macos")]
    {
        return Command::new("open")
            .arg("-R")
            .arg(path)
            .status()
            .map(|_| ())
            .map_err(|err| truncate_error(&err.to_string()));
    }
    #[cfg(target_os = "windows")]
    {
        return reveal_in_file_manager(path);
    }
}

fn open_external(url: &str) -> Result<(), String> {
    if !(url.starts_with("http://") || url.starts_with("https://")) {
        return Err("只允许打开 http/https 链接".to_string());
    }
    let status = if cfg!(target_os = "macos") {
        Command::new("open").arg(url).status()
    } else if cfg!(target_os = "windows") {
        Command::new("cmd")
            .args(["/C", "start", "", url])
            .status()
    } else {
        Command::new("xdg-open").arg(url).status()
    };
    status
        .map(|_| ())
        .map_err(|err| truncate_error(&err.to_string()))
}

fn with_filter<R: tauri::Runtime>(
    builder: tauri_plugin_dialog::FileDialogBuilder<R>,
    options: &PickFileOptions,
) -> tauri_plugin_dialog::FileDialogBuilder<R> {
    let mut builder = builder;
    if let Some(title) = options.title.as_deref() {
        builder = builder.set_title(title);
    }
    if let Some(extensions) = options.extensions.as_ref() {
        if !extensions.is_empty() {
            let refs: Vec<&str> = extensions.iter().map(String::as_str).collect();
            builder = builder.add_filter("文件", &refs);
        }
    }
    builder
}

#[tauri::command]
fn app_meta(app: AppHandle) -> Value {
    json!({
        "version": app.package_info().version.to_string(),
        "platform": paths::platform_name(),
        "arch": paths::arch_name(),
        "isPackaged": !cfg!(debug_assertions)
    })
}

#[tauri::command]
fn settings_get(state: State<SettingsState>) -> StudioSettings {
    state.inner.lock().unwrap().clone()
}

#[tauri::command]
fn settings_update(app: AppHandle, patch: Value) -> Result<StudioSettings, String> {
    settings::update_settings(&app, patch)
}

#[tauri::command]
async fn env_check(app: AppHandle) -> Value {
    tauri::async_runtime::spawn_blocking(move || build_env(&app))
        .await
        .unwrap_or_else(|err| {
            json!({
                "platform": paths::platform_name(),
                "arch": paths::arch_name(),
                "dataDir": "",
                "pairingHome": "",
                "logFile": "",
                "items": [{
                    "key": "backend",
                    "label": "环境检测",
                    "ok": false,
                    "detail": err.to_string()
                }]
            })
        })
}

fn build_env(app: &AppHandle) -> Value {
    let zsign_bin = settings::zsign_path(&app);
    let backend_bin = settings::backend_path(&app);

    let zsign_item = if !zsign_bin.is_file() {
        json!({
            "key": "zsign",
            "label": "zsign 签名引擎",
            "ok": false,
            "detail": zsign_bin.display().to_string(),
            "hint": "应用资源不完整：请重新安装，或在设置中指定 zsign 可执行文件路径。"
        })
    } else {
        match run_command(
            &zsign_bin.display().to_string(),
            &["-v".to_string()],
            RunOptions {
                timeout: Some(Duration::from_secs(20)),
                ..Default::default()
            },
        ) {
            Ok(result) if result.code == 0 => {
                let text = result.stdout.trim();
                let version = text
                    .split_whitespace()
                    .last()
                    .map(str::to_string)
                    .unwrap_or_else(|| "unknown".to_string());
                json!({
                    "key": "zsign",
                    "label": "zsign 签名引擎",
                    "ok": true,
                    "detail": format!("v{version}")
                })
            }
            Ok(result) => json!({
                "key": "zsign",
                "label": "zsign 签名引擎",
                "ok": false,
                "detail": truncate_error(&tail_lines(
                    if result.stderr.trim().is_empty() { &result.stdout } else { &result.stderr },
                    4
                )),
                "hint": "无法执行 zsign。macOS 上可检查文件权限，Windows 上请确认未被杀毒软件拦截。"
            }),
            Err(err) => json!({
                "key": "zsign",
                "label": "zsign 签名引擎",
                "ok": false,
                "detail": truncate_error(&err),
                "hint": "无法执行 zsign。macOS 上可检查文件权限，Windows 上请确认未被杀毒软件拦截。"
            }),
        }
    };

    let backend_item = if !backend_bin.is_file() {
        json!({
            "key": "backend",
            "label": "pymobiledevice3 设备后端",
            "ok": false,
            "detail": backend_bin.display().to_string(),
            "hint": "应用资源不完整：请重新安装，或在设置中指定 pymobiledevice3 可执行文件路径。"
        })
    } else {
        match backend::get_backend_version(&app) {
            Ok(version) => json!({
                "key": "backend",
                "label": "pymobiledevice3 设备后端",
                "ok": true,
                "detail": format!("v{version}")
            }),
            Err(err) => json!({
                "key": "backend",
                "label": "pymobiledevice3 设备后端",
                "ok": false,
                "detail": truncate_error(&err),
                "hint": "后端无法启动。请确认安装目录没有被移动，并检查系统安全软件是否拦截。"
            }),
        }
    };

    // Reuse the same normalized scan as the device page so the counts cannot disagree.
    let scan = backend::list_devices(&app, false);
    let usbmux_item = if scan.channel_ok {
        let count = scan.devices.len();
        let usb = scan
            .devices
            .iter()
            .filter(|device| device.channels.iter().any(|channel| channel == "USB"))
            .count();
        let wifi = scan
            .devices
            .iter()
            .filter(|device| device.channels.iter().any(|channel| channel == "Network"))
            .count();
        let hint = if count > 0 {
            None
        } else if cfg!(target_os = "windows") {
            Some("Windows 需要安装 Apple Devices（Microsoft Store）或 iTunes 来提供驱动与 usbmuxd 服务。")
        } else if cfg!(target_os = "linux") {
            Some("Linux 需要安装 usbmuxd；多数发行版可用 sudo apt install usbmuxd。")
        } else {
            Some("请用数据线连接设备并解锁，或确认设备与电脑在同一 Wi-Fi。")
        };
        json!({
            "key": "usbmux",
            "label": "USB / Wi-Fi 设备通道",
            "ok": true,
            "detail": if count > 0 {
                format!("已发现 {count} 台设备（USB {usb} · Wi-Fi {wifi}）")
            } else {
                "usbmuxd 运行正常，暂未发现设备".to_string()
            },
            "hint": hint
        })
    } else {
        let detail = truncate_error(scan.error.as_deref().unwrap_or_default());
        json!({
            "key": "usbmux",
            "label": "USB / Wi-Fi 设备通道",
            "ok": false,
            "detail": if detail.is_empty() { "usbmuxd 不可用".to_string() } else { detail },
            "hint": if cfg!(target_os = "windows") {
                "请安装 Apple Devices（Microsoft Store）或 iTunes，并确保 Apple Mobile Device Service 正在运行。"
            } else if cfg!(target_os = "linux") {
                "请安装 usbmuxd 并启动服务：sudo apt install usbmuxd"
            } else {
                "macOS 自带 usbmuxd。若仍不可用，请尝试重新插拔数据线或重启。"
            }
        })
    };

    json!({
        "platform": paths::platform_name(),
        "arch": paths::arch_name(),
        "dataDir": paths::data_dir(&app).display().to_string(),
        "pairingHome": paths::pairing_home_dir(&app).display().to_string(),
        "items": [zsign_item, backend_item, usbmux_item]
    })
}

#[tauri::command]
fn window_state(window: Window) -> Value {
    json!({
        "maximized": window.is_maximized().unwrap_or(false),
        "fullscreen": window.is_fullscreen().unwrap_or(false),
        "platform": paths::platform_name()
    })
}

#[tauri::command]
fn window_minimize(window: Window) -> Result<(), String> {
    window.minimize().map_err(|err| err.to_string())
}

#[tauri::command]
fn window_toggle_maximize(window: Window) -> Result<(), String> {
    if window.is_maximized().unwrap_or(false) {
        window.unmaximize().map_err(|err| err.to_string())
    } else {
        window.maximize().map_err(|err| err.to_string())
    }
}

#[tauri::command]
fn window_close(window: Window) -> Result<(), String> {
    window.close().map_err(|err| err.to_string())
}

#[tauri::command]
async fn dialog_pick_directory(app: AppHandle) -> Option<String> {
    tauri::async_runtime::spawn_blocking(move || {
        app.dialog()
            .file()
            .set_title("选择文件夹")
            .blocking_pick_folder()
            .and_then(|path| path.into_path().ok())
            .map(|path| path.display().to_string())
    })
    .await
    .ok()
    .flatten()
}

#[tauri::command]
async fn dialog_pick_file(app: AppHandle, options: Option<PickFileOptions>) -> Option<String> {
    tauri::async_runtime::spawn_blocking(move || {
        let options = options.unwrap_or_default();
        let builder = with_filter(app.dialog().file(), &options);
        builder
            .blocking_pick_file()
            .and_then(|path| path.into_path().ok())
            .map(|path| path.display().to_string())
    })
    .await
    .ok()
    .flatten()
}

#[tauri::command]
async fn ipa_pick(app: AppHandle) -> Option<String> {
    tauri::async_runtime::spawn_blocking(move || {
        app.dialog()
            .file()
            .set_title("选择 IPA 文件")
            .add_filter("iOS 应用包", &["ipa"])
            .blocking_pick_file()
            .and_then(|path| path.into_path().ok())
            .map(|path| path.display().to_string())
    })
    .await
    .ok()
    .flatten()
}

#[tauri::command]
async fn ipa_inspect(path: String) -> Result<ipa::IpaInfo, String> {
    if path.trim().is_empty() {
        return Err("IPA 路径无效".to_string());
    }
    tauri::async_runtime::spawn_blocking(move || ipa::inspect_ipa(&path))
        .await
        .map_err(|err| err.to_string())?
}

#[tauri::command]
fn ipa_suggest_output(app: AppHandle, ipa_path: String, app_name: Option<String>) -> String {
    ipa::suggest_output_path(&app, &ipa_path, app_name.as_deref())
}

#[tauri::command]
fn ipa_reveal(path: String) -> Result<(), String> {
    reveal_path(Path::new(&path))
}

#[tauri::command]
fn shell_open_external(url: String) -> Result<(), String> {
    open_external(&url)
}

#[tauri::command]
fn certs_list(app: AppHandle) -> Vec<certs::CertAsset> {
    certs::list_certificates(&app)
}

#[tauri::command]
async fn certs_pick_files(app: AppHandle) -> Option<PickCertFilesResult> {
    tauri::async_runtime::spawn_blocking(move || {
        let p12 = app
            .dialog()
            .file()
            .set_title("选择 .p12 证书")
            .add_filter("PKCS#12 证书", &["p12", "pfx"])
            .blocking_pick_file()
            .and_then(|path| path.into_path().ok())
            .map(|path| path.display().to_string())?;
        let profile = app
            .dialog()
            .file()
            .set_title("选择 .mobileprovision 描述文件")
            .add_filter("描述文件", &["mobileprovision"])
            .blocking_pick_file()
            .and_then(|path| path.into_path().ok())
            .map(|path| path.display().to_string())?;
        Some(PickCertFilesResult {
            p12_path: p12,
            profile_path: profile,
        })
    })
    .await
    .ok()
    .flatten()
}

#[tauri::command]
async fn certs_import(
    app: AppHandle,
    request: ImportCertRequest,
) -> Result<certs::CertAsset, String> {
    tauri::async_runtime::spawn_blocking(move || certs::import_certificate(&app, request))
        .await
        .map_err(|err| err.to_string())?
}

#[tauri::command]
fn certs_delete(app: AppHandle, id: String) -> Result<(), String> {
    certs::delete_certificate(&app, &id)
}

#[tauri::command]
fn certs_set_active(app: AppHandle, id: String) -> Result<(), String> {
    certs::set_active_certificate(&app, &id)
}

#[tauri::command]
fn certs_rename(app: AppHandle, id: String, name: String) -> Result<certs::CertAsset, String> {
    certs::rename_certificate(&app, &id, &name)
}

#[tauri::command]
fn certs_forget_password(app: AppHandle, id: String) -> Result<(), String> {
    certs::forget_password(&app, &id)
}

#[tauri::command]
fn certs_reveal(app: AppHandle, id: String) -> Result<(), String> {
    let asset = certs::list_certificates(&app)
        .into_iter()
        .find(|item| item.id == id)
        .ok_or_else(|| "证书不存在".to_string())?;
    reveal_path(Path::new(&asset.p12_path))
}

#[tauri::command]
fn pairing_list(app: AppHandle) -> Vec<pairing::PairingRecordFile> {
    pairing::list_pairing_records(&app)
}

#[tauri::command]
async fn pairing_pick_file(app: AppHandle) -> Option<String> {
    tauri::async_runtime::spawn_blocking(move || {
        app.dialog()
            .file()
            .set_title("导入配对文件")
            .add_filter("配对记录", &["plist"])
            .blocking_pick_file()
            .and_then(|path| path.into_path().ok())
            .map(|path| path.display().to_string())
    })
    .await
    .ok()
    .flatten()
}

#[tauri::command]
async fn pairing_preview_import(
    app: AppHandle,
    path: String,
    udid: Option<String>,
) -> Result<pairing::PairingImportPreview, String> {
    tauri::async_runtime::spawn_blocking(move || {
        pairing::preview_pairing_import(&app, &path, udid.as_deref())
    })
    .await
    .map_err(|err| err.to_string())?
}

#[tauri::command]
async fn pairing_import_file(
    app: AppHandle,
    path: String,
    udid: Option<String>,
    overwrite: Option<bool>,
) -> Result<pairing::PairingRecordFile, String> {
    tauri::async_runtime::spawn_blocking(move || {
        pairing::import_pairing_file(&app, &path, udid.as_deref(), overwrite.unwrap_or(false))
    })
    .await
    .map_err(|err| err.to_string())?
}

#[tauri::command]
async fn pairing_export_record(
    app: AppHandle,
    udid: String,
    kind: Option<String>,
) -> Result<Option<String>, String> {
    let default_name = if kind.as_deref() == Some("remote") {
        format!("remote_{udid}.plist")
    } else {
        format!("{udid}.plist")
    };
    let downloaded = app
        .path()
        .download_dir()
        .ok()
        .map(|dir| dir.join(&default_name));
    let dialog_app = app.clone();
    let dialog_name = default_name.clone();
    let target = tauri::async_runtime::spawn_blocking(move || {
        let mut builder = dialog_app
            .dialog()
            .file()
            .set_title("导出配对文件")
            .add_filter("配对记录", &["plist"])
            .set_file_name(dialog_name);
        if let Some(path) = downloaded.as_ref() {
            if let Some(parent) = path.parent() {
                builder = builder.set_directory(parent);
            }
        }
        builder
            .blocking_save_file()
            .and_then(|path| path.into_path().ok())
            .map(|path| path.display().to_string())
    })
    .await
    .map_err(|err| err.to_string())?;
    let Some(target) = target else {
        return Ok(None);
    };
    pairing::export_pairing_record(&app, &udid, &target, kind.as_deref())?;
    Ok(Some(target))
}

#[tauri::command]
fn pairing_remove(
    app: AppHandle,
    udid: String,
    kind: Option<String>,
) -> Result<(), String> {
    pairing::remove_pairing_record_from_library(&app, &udid, kind.as_deref())
}

#[tauri::command]
async fn pairing_backup(
    app: AppHandle,
    udid: String,
    kind: Option<String>,
) -> Result<pairing::PairingRecordFile, String> {
    tauri::async_runtime::spawn_blocking(move || {
        pairing::backup_pair_record(&app, &udid, kind.as_deref(), None)
    })
    .await
    .map_err(|err| err.to_string())?
}

#[tauri::command]
fn pairing_open_folder(app: AppHandle) -> Result<(), String> {
    open_path(&paths::pairing_library_dir(&app))
}

#[tauri::command]
fn pairing_reveal(path: String) -> Result<(), String> {
    reveal_path(Path::new(&path))
}

#[tauri::command]
async fn devices_list(app: AppHandle, full: Option<bool>) -> Value {
    let full = full.unwrap_or(false);
    let result =
        tauri::async_runtime::spawn_blocking(move || backend::list_devices(&app, full)).await;
    match result {
        Ok(scan) => json!({
            "devices": scan.devices,
            "channelOk": scan.channel_ok,
            "error": scan.error,
            "bonjourProbed": scan.bonjour_probed,
            "scannedAt": scan.scanned_at
        }),
        Err(error) => json!({
            "devices": [],
            "channelOk": false,
            "error": error.to_string()
        }),
    }
}

#[tauri::command]
fn devices_pair(
    app: AppHandle,
    udid: String,
    connection: Option<String>,
) -> Result<JobState, String> {
    if udid.trim().is_empty() {
        return Err("UDID 无效".to_string());
    }
    operations::start_pair_operation(&app, udid, connection)
}

#[tauri::command]
fn devices_enable_wifi(
    app: AppHandle,
    udid: String,
    connection: Option<String>,
) -> Result<JobState, String> {
    if udid.trim().is_empty() {
        return Err("UDID 无效".to_string());
    }
    operations::start_wifi_operation(&app, udid, connection)
}

#[tauri::command]
fn devices_install(app: AppHandle, request: InstallRequest) -> Result<JobState, String> {
    if request.ipa_path.trim().is_empty() {
        return Err("IPA 路径无效".to_string());
    }
    if !Path::new(&request.ipa_path).is_file() {
        return Err("IPA 文件不存在或已被移动".to_string());
    }
    if request.udid.trim().is_empty() {
        return Err("设备 UDID 无效".to_string());
    }
    operations::start_install_operation(
        &app,
        request.ipa_path,
        request.udid,
        request.connection,
        request.product_version,
    )
}

#[tauri::command]
fn sign_start(app: AppHandle, options: SignOptions) -> Result<JobState, String> {
    if options.ipa_path.trim().is_empty() {
        return Err("IPA 路径无效".to_string());
    }
    if options.output_path.trim().is_empty() {
        return Err("输出路径无效".to_string());
    }
    operations::start_sign_operation(&app, options)
}

#[tauri::command]
fn sign_preflight(app: AppHandle, request: preflight::PreflightRequest) -> preflight::PreflightResult {
    preflight::run(&app, request)
}

#[tauri::command]
fn sign_output_exists(path: String) -> bool {
    Path::new(&path).is_file()
}

#[tauri::command]
fn jobs_cancel(app: AppHandle, job_id: String) -> bool {
    app.state::<JobManager>().cancel(&job_id)
}

#[tauri::command]
fn jobs_get(app: AppHandle, id: Option<String>) -> Option<JobState> {
    let manager = app.state::<JobManager>();
    id.as_deref()
        .filter(|value| !value.is_empty())
        .and_then(|value| manager.get(value))
        .map(|job| job.snapshot())
}

#[tauri::command]
fn jobs_active(app: AppHandle) -> Option<JobState> {
    app.state::<JobManager>()
        .active()
        .map(|job| job.snapshot())
}

#[tauri::command]
fn jobs_logs(app: AppHandle, id: String) -> Vec<JobLogLine> {
    app.state::<JobManager>()
        .get(&id)
        .map(|job| job.logs())
        .unwrap_or_default()
}

#[tauri::command]
async fn sign_pick_dylibs(app: AppHandle) -> Vec<String> {
    tauri::async_runtime::spawn_blocking(move || {
        app.dialog()
            .file()
            .set_title("选择要注入的 dylib")
            .add_filter("动态库", &["dylib"])
            .blocking_pick_files()
            .unwrap_or_default()
            .into_iter()
            .filter_map(|path| path.into_path().ok())
            .map(|path| path.display().to_string())
            .collect()
    })
    .await
    .unwrap_or_default()
}

#[tauri::command]
async fn sign_pick_output(app: AppHandle, default_path: Option<String>) -> Option<String> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut builder = app
            .dialog()
            .file()
            .set_title("选择签名输出位置")
            .add_filter("iOS 应用包", &["ipa"]);
        if let Some(default_path) = default_path.as_deref().filter(|value| !value.is_empty()) {
            let path = PathBuf::from(default_path);
            if let Some(parent) = path.parent() {
                if parent.exists() {
                    builder = builder.set_directory(parent);
                }
            }
            if let Some(name) = path.file_name() {
                builder = builder.set_file_name(name.to_string_lossy().to_string());
            }
        }
        builder
            .blocking_save_file()
            .and_then(|path| path.into_path().ok())
            .map(|path| path.display().to_string())
    })
    .await
    .ok()
    .flatten()
}

#[tauri::command]
async fn diagnostics_export(app: AppHandle, text: String) -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let name = "zsign-diagnostics.txt".to_string();
        let Some(path) = app
            .dialog()
            .file()
            .set_title("导出诊断信息")
            .set_file_name(name)
            .add_filter("文本", &["txt"])
            .blocking_save_file()
            .and_then(|path| path.into_path().ok())
        else {
            return Ok(None);
        };
        std::fs::write(&path, text).map_err(|err| format!("写入诊断文件失败：{err}"))?;
        Ok(Some(path.display().to_string()))
    })
    .await
    .map_err(|err| err.to_string())?
}

#[derive(Default)]
struct LaunchState {
    /// Paths opened before the webview was ready to consume them.
    queue: Mutex<Vec<String>>,
    ready: AtomicBool,
}

fn enqueue_launch_path(launch: &LaunchState, path: String) {
    let mut queue = launch
        .queue
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    push_unique_path(&mut queue, path);
}

fn push_unique_path(queue: &mut Vec<String>, path: String) {
    if !queue.iter().any(|item| item == &path) {
        queue.push(path);
    }
}

fn deliver_launch_paths(app: &AppHandle, paths: Vec<String>) {
    let launch = app.state::<LaunchState>();
    {
        let mut queue = launch
            .queue
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        // Until the renderer takes the queue, keep paths for its first request.
        if !launch.ready.load(Ordering::SeqCst) {
            for path in paths {
                push_unique_path(&mut queue, path);
            }
            return;
        }
    }
    for path in paths {
        let _ = app.emit("studio:open-file", path);
    }
}

fn focus_main_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

#[tauri::command]
fn take_launch_paths(state: State<LaunchState>) -> Vec<String> {
    let mut queue = state
        .queue
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let paths = std::mem::take(&mut *queue);
    state.ready.store(true, Ordering::SeqCst);
    paths
}

fn initial_ipa_argument() -> Option<String> {
    for arg in std::env::args().skip(1) {
        if arg.starts_with('-') {
            continue;
        }
        if arg.to_ascii_lowercase().ends_with(".ipa") && Path::new(&arg).exists() {
            return Some(arg);
        }
    }
    None
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(SettingsState {
            inner: Mutex::new(StudioSettings {
                theme: "light".to_string(),
                output_dir: String::new(),
                active_cert_id: None,
                last_device_udid: None,
                auto_install_after_sign: false,
                open_output_after_sign: false,
                zsign_path: None,
                backend_path: None,
            }),
            write_lock: Mutex::new(()),
        })
        .manage(JobManager::default())
        .manage(LaunchState::default())
        .setup(|app| {
            let handle = app.handle().clone();
            paths::ensure_app_dirs(&handle);
            pairing::sync_library_to_home(&handle);
            let loaded = settings::load_settings(&handle);
            {
                let state = app.state::<SettingsState>();
                *state.inner.lock().unwrap() = loaded;
            }

            if let Some(window) = app.get_webview_window("main") {
                #[cfg(not(target_os = "macos"))]
                {
                    let _ = window.set_decorations(false);
                }
                let _ = window.show();
                let emitter = window.clone();
                window.on_window_event(move |event| {
                    if matches!(
                        event,
                        tauri::WindowEvent::Resized(_) | tauri::WindowEvent::Focused(_)
                    ) {
                        let _ = emitter.emit(
                            "studio:window-state",
                            json!({
                                "maximized": emitter.is_maximized().unwrap_or(false),
                                "fullscreen": emitter.is_fullscreen().unwrap_or(false),
                                "platform": paths::platform_name()
                            }),
                        );
                    }
                });
            }

            if let Some(ipa) = initial_ipa_argument() {
                // The renderer consumes this queue on mount; no fixed delay needed.
                enqueue_launch_path(&app.state::<LaunchState>(), ipa);
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            app_meta,
            settings_get,
            settings_update,
            env_check,
            diagnostics_export,
            take_launch_paths,
            window_state,
            window_minimize,
            window_toggle_maximize,
            window_close,
            dialog_pick_directory,
            dialog_pick_file,
            ipa_pick,
            ipa_inspect,
            ipa_suggest_output,
            ipa_reveal,
            shell_open_external,
            certs_list,
            certs_pick_files,
            certs_import,
            certs_delete,
            certs_set_active,
            certs_rename,
            certs_forget_password,
            certs_reveal,
            pairing_list,
            pairing_pick_file,
            pairing_preview_import,
            pairing_import_file,
            pairing_export_record,
            pairing_remove,
            pairing_backup,
            pairing_open_folder,
            pairing_reveal,
            devices_list,
            devices_pair,
            devices_enable_wifi,
            devices_install,
            sign_start,
            sign_preflight,
            sign_output_exists,
            jobs_cancel,
            jobs_get,
            jobs_active,
            jobs_logs,
            sign_pick_dylibs,
            sign_pick_output
        ])
        .build(tauri::generate_context!())
        .expect("error while building ZSign Studio")
        .run(|handle, event| {
            #[cfg(target_os = "macos")]
            {
                match event {
                    tauri::RunEvent::Opened { urls } => {
                        // Reuse the window that is already open.
                        focus_main_window(handle);
                        let paths: Vec<String> = urls
                            .iter()
                            .filter_map(|url| url.to_file_path().ok())
                            .map(|path| path.display().to_string())
                            .collect();
                        if !paths.is_empty() {
                            deliver_launch_paths(handle, paths);
                        }
                    }
                    tauri::RunEvent::Reopen { .. } => focus_main_window(handle),
                    _ => {}
                }
            }
            #[cfg(not(target_os = "macos"))]
            {
                let _ = (handle, event);
            }
        });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn launch_queue_is_deduplicated_and_drained_once() {
        let launch = LaunchState::default();
        enqueue_launch_path(&launch, "/tmp/a.ipa".to_string());
        enqueue_launch_path(&launch, "/tmp/a.ipa".to_string());
        enqueue_launch_path(&launch, "/tmp/b.ipa".to_string());
        {
            let queue = launch.queue.lock().unwrap();
            assert_eq!(*queue, vec!["/tmp/a.ipa", "/tmp/b.ipa"]);
        }
        let paths = {
            let mut queue = launch.queue.lock().unwrap();
            let paths = std::mem::take(&mut *queue);
            launch.ready.store(true, Ordering::SeqCst);
            paths
        };
        assert_eq!(paths.len(), 2);
        assert!(launch.ready.load(Ordering::SeqCst));
        assert!(launch.queue.lock().unwrap().is_empty());
    }
}

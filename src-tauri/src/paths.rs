use std::fs;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager};

pub fn platform_name() -> &'static str {
    if cfg!(target_os = "macos") {
        "darwin"
    } else if cfg!(target_os = "windows") {
        "win32"
    } else {
        "linux"
    }
}

pub fn arch_name() -> &'static str {
    match std::env::consts::ARCH {
        "aarch64" => "arm64",
        "x86_64" => "x64",
        other => other,
    }
}

pub fn platform_key() -> String {
    format!("{}-{}", platform_name(), arch_name())
}

pub fn exe_suffix() -> &'static str {
    if cfg!(target_os = "windows") {
        ".exe"
    } else {
        ""
    }
}

pub fn executable(name: &str) -> String {
    format!("{name}{}", exe_suffix())
}

pub fn ensure_dir(dir: &Path) -> PathBuf {
    let _ = fs::create_dir_all(dir);
    dir.to_path_buf()
}

pub fn home_dir(app: &AppHandle) -> PathBuf {
    app.path()
        .home_dir()
        .unwrap_or_else(|_| PathBuf::from("."))
}

/// Mirrors Electron's `app.getPath('userData')` so certificates, pairing
/// records and settings from the previous desktop build keep working.
pub fn data_dir(app: &AppHandle) -> PathBuf {
    if cfg!(target_os = "macos") {
        home_dir(app)
            .join("Library")
            .join("Application Support")
            .join("ZSign Studio")
    } else if cfg!(target_os = "windows") {
        std::env::var_os("APPDATA")
            .map(PathBuf::from)
            .unwrap_or_else(|| {
                home_dir(app)
                    .join("AppData")
                    .join("Roaming")
            })
            .join("ZSign Studio")
    } else {
        std::env::var_os("XDG_CONFIG_HOME")
            .map(PathBuf::from)
            .filter(|path| path.is_absolute())
            .unwrap_or_else(|| home_dir(app).join(".config"))
            .join("ZSign Studio")
    }
}

pub fn logs_dir(app: &AppHandle) -> PathBuf {
    ensure_dir(&data_dir(app).join("logs"))
}

pub fn log_file(app: &AppHandle) -> PathBuf {
    logs_dir(app).join("zsign-studio.log")
}

pub fn certificates_dir(app: &AppHandle) -> PathBuf {
    ensure_dir(&data_dir(app).join("certificates"))
}

pub fn pairing_library_dir(app: &AppHandle) -> PathBuf {
    ensure_dir(&data_dir(app).join("pairing"))
}

pub fn default_output_dir(app: &AppHandle) -> PathBuf {
    ensure_dir(&data_dir(app).join("output"))
}

pub fn temp_root_dir(app: &AppHandle) -> PathBuf {
    ensure_dir(&data_dir(app).join("temp"))
}

/// Matches pymobiledevice3's own home-folder resolution.
pub fn pairing_home_dir(app: &AppHandle) -> PathBuf {
    let home = home_dir(app);
    if cfg!(target_os = "windows") {
        return ensure_dir(&home.join(".pymobiledevice3"));
    }
    let legacy = home.join(".pymobiledevice3");
    if legacy.is_dir() {
        return legacy;
    }
    let base = std::env::var_os("XDG_DATA_HOME")
        .map(PathBuf::from)
        .filter(|path| path.is_absolute())
        .unwrap_or_else(|| home.join(".local").join("share"));
    ensure_dir(&base.join("pymobiledevice3"))
}

pub fn settings_file(app: &AppHandle) -> PathBuf {
    data_dir(app).join("settings.json")
}

pub fn resource_bin_root(app: &AppHandle) -> PathBuf {
    if let Ok(resource_dir) = app.path().resource_dir() {
        for candidate in [
            resource_dir.join("resources").join("bin"),
            resource_dir.join("bin"),
        ] {
            if candidate.exists() {
                return candidate;
            }
        }
    }
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .unwrap_or_else(|| Path::new("."))
        .join("resources")
        .join("bin")
}

pub fn bin_root(app: &AppHandle) -> PathBuf {
    let base = resource_bin_root(app);
    let keyed = base.join(platform_key());
    if keyed.exists() {
        keyed
    } else {
        base
    }
}

pub fn bundled_zsign_path(app: &AppHandle) -> PathBuf {
    bin_root(app).join(executable("zsign"))
}

pub fn bundled_backend_path(app: &AppHandle) -> PathBuf {
    bin_root(app)
        .join("pymobiledevice3")
        .join(executable("pymobiledevice3"))
}

pub fn ensure_app_dirs(app: &AppHandle) {
    let _ = data_dir(app);
    let _ = logs_dir(app);
    let _ = certificates_dir(app);
    let _ = pairing_library_dir(app);
    let _ = default_output_dir(app);
    let _ = temp_root_dir(app);
    let _ = pairing_home_dir(app);
}

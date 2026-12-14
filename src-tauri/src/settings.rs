use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::fs;
use std::path::Path;
use std::sync::Mutex;
use tauri::{AppHandle, Manager};

use crate::paths::{default_output_dir, ensure_dir, settings_file};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StudioSettings {
    pub theme: String,
    pub output_dir: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub active_cert_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_device_udid: Option<String>,
    pub auto_install_after_sign: bool,
    pub open_output_after_sign: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub zsign_path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub backend_path: Option<String>,
}

impl StudioSettings {
    pub fn defaults(app: &AppHandle) -> Self {
        Self {
            theme: "light".to_string(),
            output_dir: default_output_dir(app).display().to_string(),
            active_cert_id: None,
            last_device_udid: None,
            auto_install_after_sign: false,
            open_output_after_sign: false,
            zsign_path: None,
            backend_path: None,
        }
    }
}

pub struct SettingsState {
    pub inner: Mutex<StudioSettings>,
    /// Serializes read-merge-write cycles so adjacent updates cannot overwrite each other.
    pub write_lock: Mutex<()>,
}

pub fn load_settings(app: &AppHandle) -> StudioSettings {
    let base = StudioSettings::defaults(app);
    let path = settings_file(app);
    let Ok(text) = fs::read_to_string(path) else {
        return base;
    };
    let Ok(parsed) = serde_json::from_str::<Value>(&text) else {
        return base;
    };
    let Ok(mut merged) = serde_json::to_value(&base) else {
        return base;
    };
    if let (Some(target), Some(source)) = (merged.as_object_mut(), parsed.as_object()) {
        for (key, value) in source {
            target.insert(key.clone(), value.clone());
        }
    }
    serde_json::from_value(merged).unwrap_or(base)
}

fn lock_or_recover<T>(mutex: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn write_settings_file(path: &Path, settings: &StudioSettings) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|err| format!("无法创建设置目录：{err}"))?;
    }
    let text = serde_json::to_string_pretty(settings)
        .map_err(|err| format!("无法序列化设置：{err}"))?;
    let temp = path.with_extension("json.tmp");
    // Write to a sibling file first so a failed write never truncates the real settings.
    fs::write(&temp, text).map_err(|err| format!("无法写入设置文件：{err}"))?;
    if let Err(err) = fs::rename(&temp, path) {
        let _ = fs::remove_file(&temp);
        return Err(format!("无法保存设置文件：{err}"));
    }
    Ok(())
}

pub fn get_settings(app: &AppHandle) -> StudioSettings {
    let state = app.state::<SettingsState>();
    let settings = lock_or_recover(&state.inner).clone();
    settings
}

pub fn update_settings(app: &AppHandle, patch: Value) -> Result<StudioSettings, String> {
    let state = app.state::<SettingsState>();
    // Hold the write lock across merge, persistence and the in-memory commit.
    let _guard = lock_or_recover(&state.write_lock);
    let current = lock_or_recover(&state.inner).clone();
    let mut merged = serde_json::to_value(&current).unwrap_or(Value::Null);
    if let (Some(target), Some(source)) = (merged.as_object_mut(), patch.as_object()) {
        for (key, value) in source {
            if value.is_null() {
                target.remove(key);
            } else {
                target.insert(key.clone(), value.clone());
            }
        }
    }
    let mut next: StudioSettings = serde_json::from_value(merged).unwrap_or_else(|_| current.clone());
    if next.theme != "dark" && next.theme != "light" && next.theme != "system" {
        next.theme = "light".to_string();
    }
    if next
        .zsign_path
        .as_deref()
        .map(str::trim)
        .unwrap_or("")
        .is_empty()
    {
        next.zsign_path = None;
    }
    if next
        .backend_path
        .as_deref()
        .map(str::trim)
        .unwrap_or("")
        .is_empty()
    {
        next.backend_path = None;
    }
    if next.output_dir.trim().is_empty() {
        next.output_dir = default_output_dir(app).display().to_string();
    }
    if !next.output_dir.trim().is_empty() {
        ensure_dir(Path::new(&next.output_dir));
    }
    // Only publish the new state after it is safely on disk.
    write_settings_file(&settings_file(app), &next)?;
    *lock_or_recover(&state.inner) = next.clone();
    Ok(next)
}

pub fn zsign_path(app: &AppHandle) -> std::path::PathBuf {
    let override_path = get_settings(app).zsign_path.unwrap_or_default();
    if !override_path.trim().is_empty() {
        return std::path::PathBuf::from(override_path);
    }
    crate::paths::bundled_zsign_path(app)
}

pub fn backend_path(app: &AppHandle) -> std::path::PathBuf {
    let override_path = get_settings(app).backend_path.unwrap_or_default();
    if !override_path.trim().is_empty() {
        return std::path::PathBuf::from(override_path);
    }
    crate::paths::bundled_backend_path(app)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample() -> StudioSettings {
        StudioSettings {
            theme: "light".to_string(),
            output_dir: "/tmp/output".to_string(),
            active_cert_id: None,
            last_device_udid: None,
            auto_install_after_sign: false,
            open_output_after_sign: false,
            zsign_path: None,
            backend_path: None,
        }
    }

    #[test]
    fn writes_settings_atomically_and_reports_failures() {
        let dir = std::env::temp_dir().join(format!("zsign-settings-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).expect("temp dir");
        let path = dir.join("settings.json");

        write_settings_file(&path, &sample()).expect("write settings");
        let text = fs::read_to_string(&path).expect("read settings");
        assert!(text.contains("\"theme\": \"light\""));
        assert!(!dir.join("settings.json.tmp").exists());

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mut perms = fs::metadata(&dir).expect("metadata").permissions();
            perms.set_mode(0o555);
            fs::set_permissions(&dir, perms).expect("chmod read-only");
            let result = write_settings_file(&dir.join("other.json"), &sample());
            assert!(result.is_err(), "read-only directory must fail");
            let mut perms = fs::metadata(&dir).expect("metadata").permissions();
            perms.set_mode(0o755);
            fs::set_permissions(&dir, perms).expect("chmod writable");
        }

        fs::remove_dir_all(&dir).ok();
    }
}

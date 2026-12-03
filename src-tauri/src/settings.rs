use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::fs;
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

pub fn persist_settings(app: &AppHandle, settings: &StudioSettings) {
    let path = settings_file(app);
    if let Some(parent) = path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    if let Ok(text) = serde_json::to_string_pretty(settings) {
        let _ = fs::write(path, text);
    }
}

pub fn get_settings(app: &AppHandle) -> StudioSettings {
    app.state::<SettingsState>().inner.lock().unwrap().clone()
}

pub fn update_settings(app: &AppHandle, patch: Value) -> StudioSettings {
    let state = app.state::<SettingsState>();
    let current = state.inner.lock().unwrap().clone();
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
        ensure_dir(std::path::Path::new(&next.output_dir));
    }
    persist_settings(app, &next);
    *state.inner.lock().unwrap() = next.clone();
    next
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

use base64::Engine;
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::fs;
use std::path::{Path, PathBuf};
use tauri::AppHandle;

use crate::paths::{certificates_dir, ensure_dir};
use crate::profile::{parse_mobile_provision, parse_p12, ProfileInfo};
use crate::settings::{get_settings, update_settings};

const KEYRING_SERVICE: &str = "ZSign Studio";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum PasswordStorage {
    Keyring,
    Legacy,
    None,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CertMeta {
    pub id: String,
    pub display_name: String,
    pub created_at: String,
    pub p12_file: String,
    pub profile_file: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub password_enc: Option<String>,
    pub requires_password: bool,
    pub common_name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub team_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub organization: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub not_before: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub not_after: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub serial: Option<String>,
    #[serde(default)]
    pub profile: ProfileInfo,
}

impl Default for ProfileInfo {
    fn default() -> Self {
        Self {
            name: None,
            uuid: None,
            team_id: None,
            team_name: None,
            expires_at: None,
            created_at: None,
            application_identifier: None,
            get_task_allow: None,
            provisioned_devices: None,
            provisions_all_devices: None,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CertAsset {
    pub id: String,
    pub display_name: String,
    pub common_name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub team_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub organization: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub not_before: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub not_after: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub serial: Option<String>,
    pub p12_path: String,
    pub profile_path: String,
    pub profile: ProfileInfo,
    pub requires_password: bool,
    pub has_stored_password: bool,
    pub password_storage: PasswordStorage,
    pub created_at: String,
    pub is_active: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportCertRequest {
    pub p12_path: String,
    pub profile_path: String,
    #[serde(default)]
    pub password: String,
    #[serde(default)]
    pub display_name: Option<String>,
}

fn cert_dir(app: &AppHandle, id: &str) -> PathBuf {
    certificates_dir(app).join(id)
}

fn meta_path(app: &AppHandle, id: &str) -> PathBuf {
    cert_dir(app, id).join("meta.json")
}

fn read_meta(app: &AppHandle, id: &str) -> Option<CertMeta> {
    let text = fs::read_to_string(meta_path(app, id)).ok()?;
    serde_json::from_str(&text).ok()
}

fn write_meta(app: &AppHandle, meta: &CertMeta) -> Result<(), String> {
    let dir = cert_dir(app, &meta.id);
    fs::create_dir_all(&dir).map_err(|err| err.to_string())?;
    let text = serde_json::to_string_pretty(meta).map_err(|err| err.to_string())?;
    fs::write(dir.join("meta.json"), text).map_err(|err| err.to_string())
}

fn now_iso() -> String {
    crate::pairing::iso_now()
}

fn keyring_entry(id: &str) -> Option<keyring::Entry> {
    keyring::Entry::new(KEYRING_SERVICE, id).ok()
}

fn store_password(id: &str, password: &str) -> bool {
    keyring_entry(id)
        .and_then(|entry| entry.set_password(password).ok())
        .is_some()
}

fn load_password(id: &str) -> Option<String> {
    keyring_entry(id).and_then(|entry| entry.get_password().ok())
}

fn delete_password(id: &str) {
    if let Some(entry) = keyring_entry(id) {
        let _ = entry.delete_credential();
    }
}

fn store_password_verified(id: &str, password: &str) -> bool {
    if !store_password(id, password) {
        return false;
    }
    if load_password(id).as_deref() == Some(password) {
        return true;
    }
    // Do not leave an unreadable entry behind for the next attempt.
    delete_password(id);
    false
}

fn storage_state(value: Option<&str>) -> PasswordStorage {
    match value {
        Some("keyring") => PasswordStorage::Keyring,
        Some(value) if value.starts_with("plain:") => PasswordStorage::Legacy,
        _ => PasswordStorage::None,
    }
}

fn password_storage(meta: &CertMeta) -> PasswordStorage {
    storage_state(meta.password_enc.as_deref())
}

fn decode_legacy_password(encoded: &str) -> Option<String> {
    base64::engine::general_purpose::STANDARD
        .decode(encoded)
        .ok()
        .and_then(|bytes| String::from_utf8(bytes).ok())
}

fn legacy_password_from_meta(meta: &CertMeta) -> Option<String> {
    let stored = meta.password_enc.as_deref()?;
    let encoded = stored.strip_prefix("plain:")?;
    decode_legacy_password(encoded)
}

fn migrate_legacy_password(app: &AppHandle, meta: &mut CertMeta) -> Option<String> {
    if password_storage(meta) != PasswordStorage::Legacy {
        return None;
    }
    let Some(password) = legacy_password_from_meta(meta) else {
        // A corrupt legacy value cannot be used; remove it so the user is
        // prompted for the password instead of retrying it forever.
        meta.password_enc = None;
        let _ = write_meta(app, meta);
        return None;
    };
    if store_password_verified(&meta.id, &password) {
        meta.password_enc = Some("keyring".to_string());
        let _ = write_meta(app, meta);
    }
    Some(password)
}

fn password_from_meta(app: &AppHandle, meta: &mut CertMeta) -> Option<String> {
    match password_storage(meta) {
        PasswordStorage::Keyring => load_password(&meta.id),
        PasswordStorage::Legacy => migrate_legacy_password(app, meta),
        PasswordStorage::None => None,
    }
}

fn has_stored_password(meta: &CertMeta) -> bool {
    password_storage(meta) == PasswordStorage::Keyring
}

fn new_password_enc(stored: bool) -> Option<String> {
    stored.then(|| "keyring".to_string())
}

fn to_asset(app: &AppHandle, meta: &CertMeta) -> CertAsset {
    let active_id = get_settings(app).active_cert_id;
    let dir = cert_dir(app, &meta.id);
    CertAsset {
        id: meta.id.clone(),
        display_name: meta.display_name.clone(),
        common_name: meta.common_name.clone(),
        team_id: meta.team_id.clone(),
        organization: meta.organization.clone(),
        not_before: meta.not_before.clone(),
        not_after: meta.not_after.clone(),
        serial: meta.serial.clone(),
        p12_path: dir.join(&meta.p12_file).display().to_string(),
        profile_path: dir.join(&meta.profile_file).display().to_string(),
        profile: meta.profile.clone(),
        requires_password: meta.requires_password,
        has_stored_password: has_stored_password(meta),
        password_storage: password_storage(meta),
        created_at: meta.created_at.clone(),
        is_active: active_id.as_deref() == Some(meta.id.as_str()),
    }
}

pub fn list_certificates(app: &AppHandle) -> Vec<CertAsset> {
    let root = certificates_dir(app);
    let Ok(entries) = fs::read_dir(root) else {
        return Vec::new();
    };
    let mut result: Vec<CertAsset> = Vec::new();
    for entry in entries.flatten() {
        if !entry.path().is_dir() {
            continue;
        }
        let id = entry.file_name().to_string_lossy().to_string();
        let Some(meta) = read_meta(app, &id) else {
            continue;
        };
        let dir = cert_dir(app, &meta.id);
        if !dir.join(&meta.p12_file).exists() || !dir.join(&meta.profile_file).exists() {
            continue;
        }
        result.push(to_asset(app, &meta));
    }
    result.sort_by(|a, b| b.created_at.cmp(&a.created_at));
    result
}

fn active_cert_exists(app: &AppHandle) -> bool {
    let active = get_settings(app).active_cert_id;
    match active {
        Some(id) => list_certificates(app).iter().any(|cert| cert.id == id),
        None => false,
    }
}

pub fn import_certificate(
    app: &AppHandle,
    request: ImportCertRequest,
) -> Result<CertAsset, String> {
    if request.p12_path.trim().is_empty() || !Path::new(&request.p12_path).exists() {
        return Err("请选择有效的 .p12 证书文件".to_string());
    }
    if request.profile_path.trim().is_empty() || !Path::new(&request.profile_path).exists() {
        return Err("请选择有效的 .mobileprovision 描述文件".to_string());
    }

    let p12_buffer = fs::read(&request.p12_path)
        .map_err(|_| "无法读取 .p12 证书文件".to_string())?;
    let profile_buffer = fs::read(&request.profile_path)
        .map_err(|_| "无法读取 .mobileprovision 描述文件".to_string())?;
    let profile = parse_mobile_provision(&profile_buffer)?;

    let mut password = request.password.clone();
    let mut requires_password = false;
    let p12_info = match parse_p12(&p12_buffer, "") {
        Ok(info) => {
            password.clear();
            info
        }
        Err(_) => {
            requires_password = true;
            if password.is_empty() {
                return Err("该 .p12 受密码保护，请填写证书密码后重试".to_string());
            }
            parse_p12(&p12_buffer, &password)?
        }
    };

    let id = uuid::Uuid::new_v4().to_string();
    let dir = cert_dir(app, &id);
    ensure_dir(&dir);
    let p12_file = "identity.p12".to_string();
    let profile_file = "profile.mobileprovision".to_string();

    let result = (|| -> Result<CertAsset, String> {
        fs::copy(&request.p12_path, dir.join(&p12_file))
            .map_err(|err| err.to_string())?;
        fs::copy(&request.profile_path, dir.join(&profile_file))
            .map_err(|err| err.to_string())?;

        let password_enc = if password.is_empty() {
            None
        } else {
            new_password_enc(store_password_verified(&id, &password))
        };

        let display_name = request
            .display_name
            .as_ref()
            .map(|value| value.trim().to_string())
            .filter(|value| !value.is_empty())
            .or_else(|| profile.name.clone())
            .filter(|value| !value.is_empty())
            .unwrap_or_else(|| p12_info.common_name.clone());

        let meta = CertMeta {
            id: id.clone(),
            display_name,
            created_at: now_iso(),
            p12_file,
            profile_file,
            password_enc,
            requires_password,
            common_name: p12_info.common_name.clone(),
            team_id: p12_info.team_id.clone().or_else(|| profile.team_id.clone()),
            organization: p12_info.organization.clone(),
            not_before: p12_info.not_before.clone(),
            not_after: p12_info.not_after.clone(),
            serial: p12_info.serial.clone(),
            profile,
        };
        write_meta(app, &meta)?;

        if !active_cert_exists(app) {
            update_settings(app, json!({ "activeCertId": id }));
        }
        Ok(to_asset(app, &meta))
    })();

    if result.is_err() {
        let _ = fs::remove_dir_all(&dir);
        delete_password(&id);
    }
    result
}

pub fn delete_certificate(app: &AppHandle, id: &str) -> Result<(), String> {
    if read_meta(app, id).is_none() {
        return Err("证书不存在".to_string());
    }
    fs::remove_dir_all(cert_dir(app, id)).map_err(|err| err.to_string())?;
    delete_password(id);
    if get_settings(app).active_cert_id.as_deref() == Some(id) {
        let next = list_certificates(app).first().map(|cert| cert.id.clone());
        match next {
            Some(next_id) => {
                update_settings(app, json!({ "activeCertId": next_id }));
            }
            None => {
                update_settings(app, json!({ "activeCertId": null }));
            }
        }
    }
    Ok(())
}

pub fn set_active_certificate(app: &AppHandle, id: &str) -> Result<(), String> {
    if read_meta(app, id).is_none() {
        return Err("证书不存在".to_string());
    }
    update_settings(app, json!({ "activeCertId": id }));
    Ok(())
}

pub fn rename_certificate(app: &AppHandle, id: &str, name: &str) -> Result<CertAsset, String> {
    let mut meta = read_meta(app, id).ok_or_else(|| "证书不存在".to_string())?;
    let clean = name.trim();
    if clean.is_empty() {
        return Err("名称不能为空".to_string());
    }
    meta.display_name = clean.to_string();
    write_meta(app, &meta)?;
    Ok(to_asset(app, &meta))
}

pub fn get_signing_material(
    app: &AppHandle,
    id: &str,
    password_override: Option<&str>,
) -> Result<(CertAsset, String), String> {
    let mut meta = read_meta(app, id).ok_or_else(|| "证书不存在".to_string())?;
    let mut password = password_override.unwrap_or_default().to_string();
    if password.is_empty() {
        password = password_from_meta(app, &mut meta).unwrap_or_default();
    }
    if meta.requires_password && password.is_empty() {
        return Err("该证书受密码保护，请填写证书密码".to_string());
    }
    Ok((to_asset(app, &meta), password))
}

/// Removes any stored credential for a certificate. Legacy reversible
/// passwords can be cleared without re-importing the certificate.
pub fn forget_password(app: &AppHandle, id: &str) -> Result<(), String> {
    let mut meta = read_meta(app, id).ok_or_else(|| "证书不存在".to_string())?;
    meta.password_enc = None;
    write_meta(app, &meta)?;
    delete_password(id);
    Ok(())
}

/// Persists a password that was successfully used for signing. This also
/// migrates certificates imported by the previous desktop build, whose
/// stored safeStorage blobs cannot be read here.
pub fn remember_password(app: &AppHandle, id: &str, password: &str) {
    if password.is_empty() {
        return;
    }
    let Some(mut meta) = read_meta(app, id) else {
        return;
    };
    if password_storage(&meta) == PasswordStorage::Keyring
        && load_password(id).as_deref() == Some(password)
    {
        return;
    }
    if store_password_verified(id, password) {
        meta.password_enc = Some("keyring".to_string());
        let _ = write_meta(app, &meta);
    }
}

#[cfg(test)]
mod tests {
    use super::{
        decode_legacy_password, new_password_enc, storage_state, PasswordStorage,
    };
    use base64::Engine;

    #[test]
    fn classifies_only_keyring_as_secure_storage() {
        assert_eq!(storage_state(Some("keyring")), PasswordStorage::Keyring);
        assert_eq!(
            storage_state(Some("plain:c2VjcmV0")),
            PasswordStorage::Legacy
        );
        assert_eq!(storage_state(None), PasswordStorage::None);
        assert_eq!(storage_state(Some("unknown")), PasswordStorage::None);
    }

    #[test]
    fn failed_keyring_write_never_falls_back_to_reversible_storage() {
        assert_eq!(new_password_enc(false), None);
        assert_eq!(new_password_enc(true).as_deref(), Some("keyring"));
    }

    #[test]
    fn legacy_password_preserves_leading_and_trailing_spaces() {
        let password = "  spaced password  ";
        let encoded = base64::engine::general_purpose::STANDARD.encode(password);
        assert_eq!(
            decode_legacy_password(&encoded).as_deref(),
            Some(password)
        );
    }

    #[test]
    fn serializes_password_storage_for_renderer() {
        assert_eq!(
            serde_json::to_string(&PasswordStorage::Keyring).unwrap(),
            "\"keyring\""
        );
        assert_eq!(
            serde_json::to_string(&PasswordStorage::Legacy).unwrap(),
            "\"legacy\""
        );
        assert_eq!(
            serde_json::to_string(&PasswordStorage::None).unwrap(),
            "\"none\""
        );
    }
}

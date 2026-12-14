use plist::Value;
use serde::Serialize;
use std::collections::HashMap;
use std::fs;
use std::io::Cursor;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::AppHandle;

use crate::jobs::Job;
use crate::paths::{pairing_home_dir, pairing_library_dir, temp_root_dir};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PairingRecordFile {
    pub udid: String,
    pub kind: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub remote_id: Option<String>,
    pub file_name: String,
    pub path: String,
    pub size: u64,
    pub modified_at: String,
    pub source: String,
    pub backed_up: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub host_id: Option<String>,
}

pub fn is_valid_udid(value: &str) -> bool {
    if value.is_empty() {
        return false;
    }
    let mut group = 0usize;
    let mut total_hex = 0usize;
    for ch in value.chars() {
        if ch == '-' {
            if group < 8 {
                return false;
            }
            group = 0;
        } else if ch.is_ascii_hexdigit() {
            group += 1;
            total_hex += 1;
        } else {
            return false;
        }
    }
    group >= 8 && total_hex >= 8
}

fn is_remote_id(value: &str) -> bool {
    value.len() >= 8
        && value
            .chars()
            .all(|ch| ch.is_ascii_hexdigit() || ch == '-')
}

fn pair_file_name(udid: &str) -> String {
    format!("{udid}.plist")
}

fn remote_pair_file_name(key: &str) -> String {
    let safe: String = key
        .chars()
        .map(|ch| {
            if ch.is_ascii_alphanumeric() || ch == '.' || ch == '_' || ch == '-' {
                ch
            } else {
                '_'
            }
        })
        .collect();
    format!("remote_{safe}.plist")
}

fn read_pair_record(file: &Path) -> Option<plist::Dictionary> {
    let bytes = fs::read(file).ok()?;
    let value = Value::from_reader(Cursor::new(bytes)).ok()?;
    value.into_dictionary()
}

fn string_value(dict: &plist::Dictionary, key: &str) -> Option<String> {
    dict.get(key)
        .and_then(Value::as_string)
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
}

/// Pairing records store certificates and private keys as plist `<data>`
/// values, so a string-only check would reject valid classic records.
fn has_plist_value(dict: &plist::Dictionary, key: &str) -> bool {
    match dict.get(key) {
        Some(Value::String(value)) => !value.trim().is_empty(),
        Some(Value::Data(value)) => !value.is_empty(),
        _ => false,
    }
}

fn civil_from_days(days: i64) -> (i64, u32, u32) {
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let year = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let month = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    (if month <= 2 { year + 1 } else { year }, month, day)
}

pub fn iso_from_system_time(time: SystemTime) -> String {
    let duration = time.duration_since(UNIX_EPOCH).unwrap_or_default();
    let secs = duration.as_secs() as i64;
    let days = secs.div_euclid(86_400);
    let remainder = secs.rem_euclid(86_400);
    let (year, month, day) = civil_from_days(days);
    format!(
        "{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}Z",
        remainder / 3600,
        (remainder % 3600) / 60,
        remainder % 60
    )
}

pub fn iso_now() -> String {
    iso_from_system_time(SystemTime::now())
}

struct PairFileEntry {
    key: String,
    kind: String,
    file: PathBuf,
}

fn scan_pair_files(dir: &Path) -> Vec<PairFileEntry> {
    let Ok(entries) = fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut result = Vec::new();
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        if !name.to_ascii_lowercase().ends_with(".plist") {
            continue;
        }
        let base = name[..name.len() - ".plist".len()].to_string();
        if let Some(rest) = base
            .strip_prefix("remote_")
            .or_else(|| base.strip_prefix("REMOTE_"))
        {
            if rest.is_empty() {
                continue;
            }
            result.push(PairFileEntry {
                key: rest.to_string(),
                kind: "remote".to_string(),
                file: entry.path(),
            });
        } else if is_valid_udid(&base) {
            result.push(PairFileEntry {
                key: base,
                kind: "classic".to_string(),
                file: entry.path(),
            });
        }
    }
    result
}

struct RecordInfo {
    size: u64,
    modified_at: String,
    host_id: Option<String>,
    remote_id: Option<String>,
}

fn record_info(file: &Path) -> RecordInfo {
    let metadata = fs::metadata(file).ok();
    let data = read_pair_record(file);
    RecordInfo {
        size: metadata.as_ref().map(|item| item.len()).unwrap_or(0),
        modified_at: metadata
            .and_then(|item| item.modified().ok())
            .map(iso_from_system_time)
            .unwrap_or_else(iso_now),
        host_id: data.as_ref().and_then(|dict| string_value(dict, "HostID")),
        remote_id: data
            .as_ref()
            .and_then(|dict| string_value(dict, "identifier")),
    }
}

pub fn list_pairing_records(app: &AppHandle) -> Vec<PairingRecordFile> {
    let home = pairing_home_dir(app);
    let library = pairing_library_dir(app);

    let mut local: HashMap<String, PairFileEntry> = HashMap::new();
    for entry in scan_pair_files(&home) {
        local.insert(format!("{}:{}", entry.kind, entry.key), entry);
    }
    let mut imported: HashMap<String, PairFileEntry> = HashMap::new();
    for entry in scan_pair_files(&library) {
        imported.insert(format!("{}:{}", entry.kind, entry.key), entry);
    }

    let mut records: Vec<PairingRecordFile> = Vec::new();
    for (id, entry) in &local {
        let info = record_info(&entry.file);
        records.push(PairingRecordFile {
            udid: entry.key.clone(),
            kind: entry.kind.clone(),
            remote_id: if entry.kind == "remote" {
                Some(info.remote_id.clone().unwrap_or_else(|| entry.key.clone()))
            } else {
                None
            },
            file_name: entry
                .file
                .file_name()
                .map(|value| value.to_string_lossy().to_string())
                .unwrap_or_default(),
            path: entry.file.display().to_string(),
            size: info.size,
            modified_at: info.modified_at,
            source: "local".to_string(),
            backed_up: imported.contains_key(id),
            host_id: info.host_id,
        });
    }
    for (id, entry) in &imported {
        if local.contains_key(id) {
            continue;
        }
        let info = record_info(&entry.file);
        records.push(PairingRecordFile {
            udid: entry.key.clone(),
            kind: entry.kind.clone(),
            remote_id: if entry.kind == "remote" {
                Some(info.remote_id.clone().unwrap_or_else(|| entry.key.clone()))
            } else {
                None
            },
            file_name: entry
                .file
                .file_name()
                .map(|value| value.to_string_lossy().to_string())
                .unwrap_or_default(),
            path: entry.file.display().to_string(),
            size: info.size,
            modified_at: info.modified_at,
            source: "imported".to_string(),
            backed_up: true,
            host_id: info.host_id,
        });
    }
    records.sort_by(|a, b| b.modified_at.cmp(&a.modified_at));
    records
}

fn copy_pair_record(source: &Path, destination: &Path) -> Result<(), String> {
    if let Some(parent) = destination.parent() {
        fs::create_dir_all(parent).map_err(|err| err.to_string())?;
    }
    fs::copy(source, destination).map_err(|err| err.to_string())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(destination, fs::Permissions::from_mode(0o600));
    }
    Ok(())
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PairingImportPreview {
    pub kind: String,
    pub key: String,
    pub file_name: String,
    pub existing: bool,
    pub identical: bool,
    pub suggested_binding: bool,
}

struct ResolvedImport {
    kind: String,
    key: String,
    remote_id: Option<String>,
    file_name: String,
    suggested_binding: bool,
}

fn resolve_import(
    app: &AppHandle,
    source: &Path,
    data: &plist::Dictionary,
    udid_hint: Option<&str>,
) -> Result<ResolvedImport, String> {
    let hint = udid_hint.filter(|value| is_valid_udid(value));
    let file_base = source
        .file_stem()
        .map(|value| value.to_string_lossy().to_string())
        .unwrap_or_default()
        .trim_start_matches("remote_")
        .to_string();

    let base_is_udid = is_valid_udid(&file_base);
    let mut resolved_hint = hint.map(str::to_string);
    let mut suggested_binding = false;
    if resolved_hint.is_none() && !base_is_udid {
        resolved_hint = crate::backend::single_device_hint(app);
        suggested_binding = resolved_hint.is_some();
    }
    let hint = resolved_hint.as_deref();
    let canonical_key = |base: &str| -> String {
        if let Some(hint) = hint {
            if is_valid_udid(base) && base.eq_ignore_ascii_case(hint) {
                return hint.to_string();
            }
        }
        base.to_string()
    };

    let remote_id = string_value(data, "identifier").unwrap_or_default();
    let is_remote = !remote_id.is_empty()
        && data.contains_key("public_key")
        && data.contains_key("private_key");

    if is_remote {
        if !is_remote_id(&remote_id) {
            return Err("iOS 26 配对文件中的 identifier 无效".to_string());
        }
        let key = if base_is_udid {
            canonical_key(&file_base)
        } else if let Some(hint) = hint {
            hint.to_string()
        } else {
            remote_id.clone()
        };
        return Ok(ResolvedImport {
            kind: "remote".to_string(),
            key: key.clone(),
            remote_id: Some(remote_id),
            file_name: remote_pair_file_name(&key),
            suggested_binding,
        });
    }

    let has_key_material = has_plist_value(data, "HostPrivateKey")
        || has_plist_value(data, "HostCertificate")
        || has_plist_value(data, "DeviceCertificate");
    if !has_key_material || !has_plist_value(data, "HostID") {
        return Err(
            "该 plist 不是有效的配对记录：经典记录需包含 HostID / HostPrivateKey；iOS 26 记录需包含 identifier / public_key / private_key"
                .to_string(),
        );
    }

    let mut udid = file_base.clone();
    if is_valid_udid(&udid) {
        udid = canonical_key(&udid);
    } else if let Some(hint) = hint {
        udid = hint.to_string();
    } else {
        let from_plist = string_value(data, "UDID")
            .or_else(|| string_value(data, "UniqueDeviceID"))
            .or_else(|| string_value(data, "Identifier"));
        match from_plist {
            Some(value) if is_valid_udid(&value) => udid = value,
            _ => {
                return Err(
                    "无法判断配对文件对应的设备 UDID。请连接该设备后重新导入，或把文件重命名为「设备UDID.plist」/「remote_设备UDID.plist」"
                        .to_string(),
                )
            }
        }
    }

    Ok(ResolvedImport {
        kind: "classic".to_string(),
        key: udid.clone(),
        remote_id: None,
        file_name: pair_file_name(&udid),
        suggested_binding,
    })
}

fn pair_record_matches(source: &Path, destination: &Path) -> bool {
    match (fs::read(source), fs::read(destination)) {
        (Ok(left), Ok(right)) => left == right,
        _ => false,
    }
}

fn write_pair_record(source: &Path, destination: &Path) -> Result<Option<Vec<u8>>, String> {
    let previous = fs::read(destination).ok();
    let temp = destination.with_extension("plist.zs-tmp");
    let _ = fs::remove_file(&temp);
    copy_pair_record(source, &temp)?;
    #[cfg(windows)]
    {
        let _ = fs::remove_file(destination);
    }
    if let Err(err) = fs::rename(&temp, destination) {
        let _ = fs::remove_file(&temp);
        return Err(err.to_string());
    }
    Ok(previous)
}

fn restore_pair_record(previous: Option<Vec<u8>>, destination: &Path) {
    if let Some(bytes) = previous {
        let _ = fs::write(destination, bytes);
    }
}

pub fn preview_pairing_import(
    app: &AppHandle,
    source_path: &str,
    udid_hint: Option<&str>,
) -> Result<PairingImportPreview, String> {
    let source = Path::new(source_path);
    if source_path.trim().is_empty() || !source.exists() {
        return Err("请选择有效的配对文件".to_string());
    }
    let data = read_pair_record(source)
        .ok_or_else(|| "无法读取配对文件，请选择有效的 .plist 配对记录".to_string())?;
    let resolved = resolve_import(app, source, &data, udid_hint)?;
    let library_file = pairing_library_dir(app).join(&resolved.file_name);
    let home_file = pairing_home_dir(app).join(&resolved.file_name);
    let library_exists = library_file.is_file();
    let home_exists = home_file.is_file();
    let existing = library_exists || home_exists;
    let identical = existing
        && (!library_exists || pair_record_matches(source, &library_file))
        && (!home_exists || pair_record_matches(source, &home_file));
    Ok(PairingImportPreview {
        kind: resolved.kind,
        key: resolved.key,
        file_name: resolved.file_name,
        existing,
        identical,
        suggested_binding: resolved.suggested_binding,
    })
}

pub fn import_pairing_file(
    app: &AppHandle,
    source_path: &str,
    udid_hint: Option<&str>,
    overwrite: bool,
) -> Result<PairingRecordFile, String> {
    let source = Path::new(source_path);
    if source_path.trim().is_empty() || !source.exists() {
        return Err("请选择有效的配对文件".to_string());
    }
    let data = read_pair_record(source)
        .ok_or_else(|| "无法读取配对文件，请选择有效的 .plist 配对记录".to_string())?;
    let resolved = resolve_import(app, source, &data, udid_hint)?;

    let library_file = pairing_library_dir(app).join(&resolved.file_name);
    let home_file = pairing_home_dir(app).join(&resolved.file_name);
    let library_exists = library_file.is_file();
    let home_exists = home_file.is_file();
    let identical = (library_exists || home_exists)
        && (!library_exists || pair_record_matches(source, &library_file))
        && (!home_exists || pair_record_matches(source, &home_file));
    if (library_exists || home_exists) && !identical && !overwrite {
        return Err("配对库中已有内容不同的同名记录，请确认后再覆盖".to_string());
    }

    if !identical {
        let library_previous = write_pair_record(source, &library_file)?;
        if let Err(err) = write_pair_record(source, &home_file) {
            restore_pair_record(library_previous, &library_file);
            return Err(format!("保存配对文件失败：{err}"));
        }
    }

    let info = record_info(&home_file);
    Ok(PairingRecordFile {
        udid: resolved.key,
        kind: resolved.kind,
        remote_id: resolved.remote_id,
        file_name: resolved.file_name,
        path: library_file.display().to_string(),
        size: info.size,
        modified_at: info.modified_at,
        source: "imported".to_string(),
        backed_up: true,
        host_id: info.host_id,
    })
}

fn normalize_kind(kind: Option<&str>) -> Option<&str> {
    match kind {
        Some("remote") => Some("remote"),
        Some("classic") => Some("classic"),
        _ => None,
    }
}

pub fn export_pairing_record(
    app: &AppHandle,
    udid: &str,
    destination: &str,
    kind: Option<&str>,
) -> Result<(), String> {
    let kind = normalize_kind(kind);
    let names: Vec<String> = match kind {
        Some("remote") => vec![remote_pair_file_name(udid)],
        Some("classic") => vec![pair_file_name(udid)],
        _ => vec![pair_file_name(udid), remote_pair_file_name(udid)],
    };
    let mut candidates: Vec<PathBuf> = Vec::new();
    for name in &names {
        candidates.push(pairing_home_dir(app).join(name));
    }
    for name in &names {
        candidates.push(pairing_library_dir(app).join(name));
    }
    let source = candidates
        .into_iter()
        .find(|candidate| candidate.exists())
        .ok_or_else(|| match kind {
            Some("remote") => "没有找到该设备的远程配对记录".to_string(),
            Some("classic") => "没有找到该设备的经典配对记录".to_string(),
            _ => "没有找到该设备的配对文件".to_string(),
        })?;
    copy_pair_record(&source, Path::new(destination))
}

/// Makes pairing records imported by older builds available to the
/// pymobiledevice3 backend without overwriting newer local records.
pub fn sync_library_to_home(app: &AppHandle) {
    let library = pairing_library_dir(app);
    let home = pairing_home_dir(app);
    let Ok(entries) = fs::read_dir(library) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let is_plist = path
            .extension()
            .and_then(|value| value.to_str())
            .map(|value| value.eq_ignore_ascii_case("plist"))
            .unwrap_or(false);
        if !is_plist {
            continue;
        }
        let Some(name) = path.file_name() else {
            continue;
        };
        let target = home.join(name);
        if !target.exists() {
            let _ = copy_pair_record(&path, &target);
        }
    }
}

pub fn remove_pairing_record_from_library(
    app: &AppHandle,
    udid: &str,
    kind: Option<&str>,
) -> Result<(), String> {
    let kind = normalize_kind(kind);
    let names: Vec<String> = match kind {
        Some("remote") => vec![remote_pair_file_name(udid)],
        Some("classic") => vec![pair_file_name(udid)],
        _ => vec![pair_file_name(udid), remote_pair_file_name(udid)],
    };
    let mut removed = false;
    for name in names {
        let file = pairing_library_dir(app).join(name);
        if file.exists() {
            fs::remove_file(&file).map_err(|err| err.to_string())?;
            removed = true;
        }
    }
    if !removed {
        return Err("配对库中没有该文件".to_string());
    }
    Ok(())
}

pub fn backup_pair_record(
    app: &AppHandle,
    udid: &str,
    kind: Option<&str>,
    job: Option<&Arc<Job>>,
) -> Result<PairingRecordFile, String> {
    let kind = normalize_kind(kind).unwrap_or("classic");
    let file_name = match kind {
        "remote" => remote_pair_file_name(udid),
        _ => pair_file_name(udid),
    };
    let home_file = pairing_home_dir(app).join(&file_name);
    let mut source = home_file;
    let mut temp_file: Option<PathBuf> = None;

    if !source.exists() {
        if kind == "remote" {
            return Err("没有找到该设备的远程配对记录，请先开启无线连接或重新配对".to_string());
        }
        let temp = temp_root_dir(app).join(format!(
            "pair-export-{}.plist",
            udid
                .chars()
                .map(|ch| if ch.is_ascii_alphanumeric() || ch == '-' { ch } else { '_' })
                .collect::<String>()
        ));
        crate::backend::export_pair_record(app, udid, &temp, job)?;
        source = temp.clone();
        temp_file = Some(temp);
    }

    let library_file = pairing_library_dir(app).join(&file_name);
    let result = write_pair_record(&source, &library_file).map(|_| {
        let info = record_info(&library_file);
        PairingRecordFile {
            udid: udid.to_string(),
            kind: kind.to_string(),
            remote_id: if kind == "remote" {
                Some(info.remote_id.clone().unwrap_or_else(|| udid.to_string()))
            } else {
                None
            },
            file_name: file_name.clone(),
            path: library_file.display().to_string(),
            size: info.size,
            modified_at: info.modified_at,
            source: "imported".to_string(),
            backed_up: true,
            host_id: info.host_id,
        }
    });
    if let Some(temp) = temp_file {
        let _ = fs::remove_file(temp);
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    #[test]
    fn accepts_data_values_in_classic_pair_records() {
        let xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>HostID</key><string>B43E3C86-BB96-9039-56A0-92F95E75D984</string>
  <key>HostPrivateKey</key><data>AAAA</data>
  <key>HostCertificate</key><data>AAAA</data>
  <key>DeviceCertificate</key><data>AAAA</data>
</dict>
</plist>"#;
        let dict = Value::from_reader(Cursor::new(xml.as_bytes()))
            .expect("plist should parse")
            .into_dictionary()
            .expect("root should be a dictionary");
        assert!(has_plist_value(&dict, "HostID"));
        assert!(has_plist_value(&dict, "HostPrivateKey"));
        assert!(has_plist_value(&dict, "HostCertificate"));
        assert!(has_plist_value(&dict, "DeviceCertificate"));
    }

    #[test]
    fn validates_udid_formats() {
        assert!(is_valid_udid("00008150-001A78502E28C01C"));
        assert!(is_valid_udid("00008150001A78502E28C01C"));
        assert!(!is_valid_udid("pairingFile"));
        assert!(!is_valid_udid("ddeaf073-aeb2-3607-a8f9-5aaf694d89a5"));
    }

    fn scratch_dir(label: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|duration| duration.as_nanos())
            .unwrap_or(0);
        let dir = std::env::temp_dir().join(format!(
            "zsign-pair-{label}-{}-{nanos}",
            std::process::id()
        ));
        fs::create_dir_all(&dir).expect("scratch dir");
        dir
    }

    #[test]
    fn compares_pair_record_content() {
        let dir = scratch_dir("compare");
        let left = dir.join("left.plist");
        let same = dir.join("same.plist");
        let other = dir.join("other.plist");
        fs::write(&left, b"same-bytes").expect("left");
        fs::write(&same, b"same-bytes").expect("same");
        fs::write(&other, b"other-bytes").expect("other");

        assert!(pair_record_matches(&left, &same));
        assert!(!pair_record_matches(&left, &other));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn write_pair_record_allows_restoring_previous_content() {
        let dir = scratch_dir("write");
        let source = dir.join("source.plist");
        let destination = dir.join("destination.plist");
        fs::write(&source, b"new").expect("source");
        fs::write(&destination, b"old").expect("destination");

        let previous = write_pair_record(&source, &destination).expect("write record");
        assert_eq!(fs::read(&destination).expect("new content"), b"new");

        restore_pair_record(previous, &destination);
        assert_eq!(fs::read(&destination).expect("restored content"), b"old");
        let _ = fs::remove_dir_all(&dir);
    }
}

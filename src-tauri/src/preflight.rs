use serde::{Deserialize, Serialize};
use std::fs;
use std::io::Cursor;
use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::AppHandle;

use crate::certs::{self, CertAsset, PasswordStorage};
use crate::ipa::{self, AppBundleInfo};
use crate::zsign::SignOptions;

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PreflightRequest {
    pub ipa_path: String,
    pub output_path: String,
    #[serde(default)]
    pub cert_id: Option<String>,
    #[serde(default)]
    pub adhoc: bool,
    #[serde(default)]
    pub bundle_id: Option<String>,
    #[serde(default)]
    pub bundle_name: Option<String>,
    #[serde(default)]
    pub bundle_version: Option<String>,
    #[serde(default)]
    pub install_after_sign: bool,
    #[serde(default)]
    pub install_device_udid: Option<String>,
    #[serde(default)]
    pub install_device_version: Option<String>,
    #[serde(default)]
    pub password_provided: bool,
    #[serde(default)]
    pub expected_input_size: Option<u64>,
    #[serde(default)]
    pub expected_input_modified_ms: Option<u64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PreflightIssue {
    pub code: String,
    pub scope: String,
    pub severity: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub field: Option<String>,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub action: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EffectiveConfig {
    pub bundle_id: String,
    pub display_name: String,
    pub version: String,
    pub build: String,
    pub output_path: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PreflightResult {
    pub effective: EffectiveConfig,
    pub issues: Vec<PreflightIssue>,
    pub can_sign: bool,
    pub can_attempt_install: bool,
}

fn issue(
    code: &str,
    scope: &str,
    severity: &str,
    field: Option<&str>,
    message: impl Into<String>,
    action: Option<&str>,
) -> PreflightIssue {
    PreflightIssue {
        code: code.to_string(),
        scope: scope.to_string(),
        severity: severity.to_string(),
        field: field.map(str::to_string),
        message: message.into(),
        action: action.map(str::to_string),
    }
}

fn override_value(value: Option<&str>) -> Option<String> {
    value
        .map(str::trim)
        .filter(|item| !item.is_empty())
        .map(str::to_string)
}

fn parse_version(value: &str) -> Option<Vec<u64>> {
    let core = value.trim().split([' ', '-']).next()?;
    if core.is_empty() {
        return None;
    }
    let mut parts = Vec::new();
    for part in core.split('.') {
        let digits: String = part.chars().take_while(|ch| ch.is_ascii_digit()).collect();
        if digits.is_empty() {
            return None;
        }
        parts.push(digits.parse().ok()?);
    }
    Some(parts)
}

fn version_less(left: &str, right: &str) -> Option<bool> {
    let left = parse_version(left)?;
    let right = parse_version(right)?;
    let length = left.len().max(right.len());
    for index in 0..length {
        let a = *left.get(index).unwrap_or(&0);
        let b = *right.get(index).unwrap_or(&0);
        if a != b {
            return Some(a < b);
        }
    }
    Some(false)
}

fn app_id_matches(rule: &str, bundle_id: &str) -> bool {
    let pattern = rule.split_once('.').map(|(_, rest)| rest).unwrap_or(rule);
    if pattern == "*" {
        return true;
    }
    if let Some(prefix) = pattern.strip_suffix('*') {
        return bundle_id.starts_with(prefix.trim_end_matches('.'));
    }
    pattern == bundle_id
}

fn civil_from_days(days: i64) -> (i64, u32, u32) {
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146_096) / 365;
    let year = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let month = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    (if month <= 2 { year + 1 } else { year }, month, day)
}

fn today_utc() -> String {
    let seconds = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_secs() as i64)
        .unwrap_or(0);
    let (year, month, day) = civil_from_days(seconds.div_euclid(86_400));
    format!("{year:04}-{month:02}-{day:02}")
}

fn iso_date(value: Option<&str>) -> Option<String> {
    let text = value?.trim();
    if text.len() < 10 {
        return None;
    }
    let date = &text[..10];
    if date.as_bytes().get(4) == Some(&b'-') && date.as_bytes().get(7) == Some(&b'-') {
        Some(date.to_string())
    } else {
        None
    }
}

fn profile_device_status(profile_path: &str, udid: &str) -> Option<bool> {
    let bytes = fs::read(profile_path).ok()?;
    let plist_bytes = crate::profile::extract_profile_plist(&bytes)?;
    let value = plist::Value::from_reader(Cursor::new(plist_bytes)).ok()?;
    let dictionary = value.as_dictionary()?;
    if dictionary
        .get("ProvisionsAllDevices")
        .and_then(|value| value.as_boolean())
        .unwrap_or(false)
    {
        return Some(true);
    }
    let devices = dictionary.get("ProvisionedDevices")?.as_array()?;
    Some(
        devices
            .iter()
            .filter_map(|item| item.as_string())
            .any(|item| item.eq_ignore_ascii_case(udid)),
    )
}

fn evaluate(
    request: &PreflightRequest,
    input: Option<&AppBundleInfo>,
    actual_size: u64,
    actual_modified_ms: u64,
    cert: Option<&CertAsset>,
) -> PreflightResult {
    let mut issues = Vec::new();
    let today = today_utc();
    let input_path = Path::new(&request.ipa_path);
    let output_path = Path::new(&request.output_path);
    let bundle_override = override_value(request.bundle_id.as_deref());
    let version_override = override_value(request.bundle_version.as_deref());
    let display_override = override_value(request.bundle_name.as_deref());

    let effective = EffectiveConfig {
        bundle_id: bundle_override
            .clone()
            .or_else(|| input.map(|info| info.bundle_id.clone()))
            .unwrap_or_default(),
        display_name: display_override.unwrap_or_else(|| {
            input_path
                .file_stem()
                .map(|value| value.to_string_lossy().to_string())
                .unwrap_or_else(|| "App".to_string())
        }),
        version: version_override
            .clone()
            .or_else(|| input.map(|info| info.version.clone()))
            .unwrap_or_default(),
        build: version_override
            .or_else(|| input.map(|info| info.build.clone()))
            .unwrap_or_default(),
        output_path: std::path::absolute(output_path)
            .map(|path| path.display().to_string())
            .unwrap_or_else(|_| request.output_path.clone()),
    };

    if !input_path.is_file() {
        issues.push(issue(
            "INPUT_MISSING",
            "sign",
            "block",
            Some("ipa"),
            "IPA 文件不存在，请重新载入",
            Some("chooseCert"),
        ));
    } else if request
        .expected_input_size
        .map(|expected| expected != actual_size)
        .unwrap_or(false)
        || request
            .expected_input_modified_ms
            .map(|expected| expected != actual_modified_ms)
            .unwrap_or(false)
    {
        issues.push(issue(
            "INPUT_CHANGED",
            "sign",
            "warning",
            Some("ipa"),
            "IPA 在载入后发生变化，建议重新载入后再签名",
            None,
        ));
    }

    let output_absolute = std::path::absolute(output_path).ok();
    let input_absolute = std::path::absolute(input_path).ok();
    if let (Some(input_abs), Some(output_abs)) = (input_absolute.as_ref(), output_absolute.as_ref()) {
        let same = fs::canonicalize(input_abs)
            .ok()
            .zip(fs::canonicalize(output_abs).ok())
            .map(|(left, right)| left == right)
            .unwrap_or(false);
        if same {
            issues.push(issue(
                "OUTPUT_IS_INPUT",
                "sign",
                "block",
                Some("outputPath"),
                "输出文件不能是原始 IPA，请更换文件名",
                Some("changeOutput"),
            ));
        }
    }
    if output_path.is_file() {
        issues.push(issue(
            "OUTPUT_CONFLICT",
            "sign",
            "warning",
            Some("outputPath"),
            "同名输出文件已存在，将自动编号或按你的确认替换",
            Some("changeOutput"),
        ));
    }
    if let Some(parent) = output_path.parent().filter(|parent| !parent.as_os_str().is_empty()) {
        if parent.exists() {
            if fs::metadata(parent)
                .map(|meta| meta.permissions().readonly())
                .unwrap_or(false)
            {
                issues.push(issue(
                    "OUTPUT_NOT_WRITABLE",
                    "sign",
                    "block",
                    Some("outputPath"),
                    "输出目录不可写，请选择其他位置",
                    Some("changeOutput"),
                ));
            }
        } else {
            issues.push(issue(
                "OUTPUT_DIR_MISSING",
                "sign",
                "warning",
                Some("outputPath"),
                "输出目录不存在，签名时会自动创建",
                None,
            ));
        }
    }

    if !request.adhoc {
        match cert {
            None => issues.push(issue(
                "CERT_REQUIRED",
                "sign",
                "block",
                Some("certId"),
                "请选择签名证书，或切换到 Ad-hoc 模式",
                Some("chooseCert"),
            )),
            Some(asset) => {
                if let Some(not_after) = iso_date(asset.not_after.as_deref()) {
                    if not_after.as_str() < today.as_str() {
                        issues.push(issue(
                            "CERT_EXPIRED",
                            "sign",
                            "block",
                            Some("certId"),
                            format!("签名证书已于 {not_after} 过期"),
                            Some("chooseCert"),
                        ));
                    }
                }
                if let Some(expires) = iso_date(asset.profile.expires_at.as_deref()) {
                    if expires.as_str() < today.as_str() {
                        issues.push(issue(
                            "PROFILE_EXPIRED",
                            "sign",
                            "warning",
                            Some("certId"),
                            format!("描述文件已于 {expires} 过期，安装可能被拒绝"),
                            Some("chooseCert"),
                        ));
                    }
                }
                let stored = asset.has_stored_password
                    || asset.password_storage == PasswordStorage::Legacy;
                if asset.requires_password && !stored && !request.password_provided {
                    issues.push(issue(
                        "CERT_PASSWORD_REQUIRED",
                        "sign",
                        "block",
                        Some("password"),
                        "该证书受密码保护，请输入证书密码",
                        None,
                    ));
                }
                match asset.profile.application_identifier.as_deref() {
                    Some(rule) => {
                        if !effective.bundle_id.is_empty()
                            && effective.bundle_id != "未知"
                            && !app_id_matches(rule, &effective.bundle_id)
                        {
                            issues.push(issue(
                                "PROFILE_APP_ID_MISMATCH",
                                "sign",
                                "block",
                                Some("bundleId"),
                                format!(
                                    "最终 Bundle ID {} 不在描述文件授权 {} 内",
                                    effective.bundle_id, rule
                                ),
                                Some("chooseCert"),
                            ));
                        }
                    }
                    None => issues.push(issue(
                        "PROFILE_APP_ID_UNKNOWN",
                        "sign",
                        "unknown",
                        Some("bundleId"),
                        "描述文件缺少应用标识，无法确认 Bundle ID 是否被授权",
                        None,
                    )),
                }
                if let (Some(cert_team), Some(profile_team)) =
                    (asset.team_id.as_deref(), asset.profile.team_id.as_deref())
                {
                    if !cert_team.is_empty()
                        && !profile_team.is_empty()
                        && cert_team != profile_team
                    {
                        issues.push(issue(
                            "PROFILE_TEAM_MISMATCH",
                            "sign",
                            "warning",
                            Some("certId"),
                            "证书 Team ID 与描述文件不一致，签名可能失败",
                            Some("chooseCert"),
                        ));
                    }
                }
            }
        }
    }

    if request.install_after_sign {
        let device_udid = request
            .install_device_udid
            .as_deref()
            .map(str::trim)
            .filter(|value| !value.is_empty());
        if device_udid.is_none() {
            issues.push(issue(
                "DEVICE_REQUIRED",
                "install",
                "block",
                Some("device"),
                "已开启签名后安装，但没有选择设备",
                Some("chooseDevice"),
            ));
        }
        if request.adhoc {
            issues.push(issue(
                "ADHOC_INSTALL_LIMITATION",
                "install",
                "warning",
                Some("device"),
                "Ad-hoc 签名未经证书授权，普通设备可能无法安装",
                None,
            ));
        }
        if let (Some(min_os), Some(device_version)) = (
            input.and_then(|info| info.min_os.as_deref()),
            request
                .install_device_version
                .as_deref()
                .map(str::trim)
                .filter(|value| !value.is_empty()),
        ) {
            if version_less(device_version, min_os) == Some(true) {
                issues.push(issue(
                    "MIN_OS_UNSUPPORTED",
                    "install",
                    "block",
                    Some("device"),
                    format!("设备系统 {device_version} 低于应用要求 {min_os}"),
                    Some("chooseDevice"),
                ));
            }
        } else if device_udid.is_some() {
            issues.push(issue(
                "DEVICE_STATE_UNKNOWN",
                "install",
                "unknown",
                Some("device"),
                "无法确认目标设备的系统版本，安装将尽力尝试",
                None,
            ));
        }
        if let (Some(udid), Some(asset)) = (device_udid, cert) {
            match profile_device_status(&asset.profile_path, udid) {
                Some(true) => {}
                Some(false) => issues.push(issue(
                    "DEVICE_NOT_PROVISIONED",
                    "install",
                    "block",
                    Some("device"),
                    "描述文件的设备列表中不包含目标设备",
                    Some("chooseDevice"),
                )),
                None => issues.push(issue(
                    "DEVICE_PROVISION_UNKNOWN",
                    "install",
                    "unknown",
                    Some("device"),
                    "无法读取描述文件的设备列表，安装结果需以设备为准",
                    None,
                )),
            }
        }
    }

    let can_sign = !issues
        .iter()
        .any(|item| item.scope == "sign" && item.severity == "block");
    let can_attempt_install = can_sign
        && !issues
            .iter()
            .any(|item| item.scope == "install" && item.severity == "block");
    PreflightResult {
        effective,
        issues,
        can_sign,
        can_attempt_install,
    }
}

pub fn run(app: &AppHandle, request: PreflightRequest) -> PreflightResult {
    let input_path = Path::new(&request.ipa_path);
    let metadata = fs::metadata(input_path).ok();
    let actual_size = metadata.as_ref().map(|meta| meta.len()).unwrap_or(0);
    let actual_modified_ms = metadata
        .and_then(|meta| meta.modified().ok())
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map(|duration| duration.as_millis() as u64)
        .unwrap_or(0);
    let input_info = ipa::read_app_bundle_info(input_path).ok();
    let cert = request.cert_id.as_deref().and_then(|id| {
        certs::list_certificates(app)
            .into_iter()
            .find(|asset| asset.id == id)
    });
    evaluate(
        &request,
        input_info.as_ref(),
        actual_size,
        actual_modified_ms,
        cert.as_ref(),
    )
}

pub fn validate_signing(app: &AppHandle, options: &SignOptions) -> Result<(), String> {
    let request = PreflightRequest {
        ipa_path: options.ipa_path.clone(),
        output_path: options.output_path.clone(),
        cert_id: options.cert_id.clone(),
        adhoc: options.adhoc,
        bundle_id: options.bundle_id.clone(),
        bundle_name: options.bundle_name.clone(),
        bundle_version: options.bundle_version.clone(),
        install_after_sign: false,
        install_device_udid: None,
        install_device_version: None,
        password_provided: options
            .password
            .as_deref()
            .map(|value| !value.is_empty())
            .unwrap_or(false),
        expected_input_size: None,
        expected_input_modified_ms: None,
    };
    let result = run(app, request);
    if result.can_sign {
        return Ok(());
    }
    Err(result
        .issues
        .iter()
        .find(|item| item.scope == "sign" && item.severity == "block")
        .map(|item| item.message.clone())
        .unwrap_or_else(|| "签名前检查未通过".to_string()))
}

#[cfg(test)]
mod tests {
    use super::{
        app_id_matches, civil_from_days, parse_version, profile_device_status, version_less,
    };
    use std::fs;
    use std::path::PathBuf;

    #[test]
    fn compares_dotted_versions() {
        assert_eq!(version_less("15.7", "16.0"), Some(true));
        assert_eq!(version_less("16.0", "16.0.1"), Some(true));
        assert_eq!(version_less("16.1", "16.0"), Some(false));
        assert_eq!(version_less("16", "16.0"), Some(false));
        assert_eq!(version_less("unknown", "16.0"), None);
        assert_eq!(parse_version("16.4.1"), Some(vec![16, 4, 1]));
    }

    #[test]
    fn matches_profile_application_identifier_rules() {
        assert!(app_id_matches("ABCDE12345.com.example.app", "com.example.app"));
        assert!(app_id_matches("ABCDE12345.com.example.*", "com.example.tool"));
        assert!(app_id_matches("ABCDE12345.*", "com.anything.here"));
        assert!(!app_id_matches("ABCDE12345.com.example.app", "com.example.other"));
        assert!(!app_id_matches("ABCDE12345.com.example.*", "com.otherexample.tool"));
    }

    #[test]
    fn converts_epoch_days_to_calendar_dates() {
        assert_eq!(civil_from_days(0), (1970, 1, 1));
        assert_eq!(civil_from_days(19_000), (2022, 1, 8));
    }

    fn scratch_dir(label: &str) -> PathBuf {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|duration| duration.as_nanos())
            .unwrap_or(0);
        let dir = std::env::temp_dir().join(format!(
            "zsign-preflight-{label}-{}-{nanos}",
            std::process::id()
        ));
        fs::create_dir_all(&dir).expect("scratch dir");
        dir
    }

    #[test]
    fn matches_provisioned_device_list() {
        let dir = scratch_dir("devices");
        let profile = dir.join("profile.mobileprovision");
        fs::write(
            &profile,
            r#"<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0">
<dict>
  <key>ProvisionsAllDevices</key><false/>
  <key>ProvisionedDevices</key>
  <array><string>00008150-001A78502E28C01C</string></array>
</dict>
</plist>"#,
        )
        .expect("profile fixture");

        assert_eq!(
            profile_device_status(profile.to_str().unwrap(), "00008150-001a78502e28c01c"),
            Some(true)
        );
        assert_eq!(
            profile_device_status(profile.to_str().unwrap(), "00008150-FFFFFFFFFFFFFFFF"),
            Some(false)
        );
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn treats_all_devices_profile_as_provisioned() {
        let dir = scratch_dir("all-devices");
        let profile = dir.join("profile.mobileprovision");
        fs::write(
            &profile,
            r#"<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0">
<dict>
  <key>ProvisionsAllDevices</key><true/>
</dict>
</plist>"#,
        )
        .expect("profile fixture");

        assert_eq!(
            profile_device_status(profile.to_str().unwrap(), "00008150-001A78502E28C01C"),
            Some(true)
        );
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn reports_unknown_when_profile_has_no_device_section() {
        let dir = scratch_dir("unknown");
        let profile = dir.join("profile.mobileprovision");
        fs::write(
            &profile,
            r#"<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0">
<dict><key>Name</key><string>Fixture</string></dict>
</plist>"#,
        )
        .expect("profile fixture");

        assert_eq!(
            profile_device_status(profile.to_str().unwrap(), "00008150-001A78502E28C01C"),
            None
        );
        let _ = fs::remove_dir_all(&dir);
    }
}

use openssl::nid::Nid;
use openssl::pkcs12::Pkcs12;
use openssl::x509::X509;
use plist::Value;
use serde::{Deserialize, Serialize};
use std::io::Cursor;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProfileInfo {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub uuid: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub team_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub team_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub expires_at: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub created_at: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub application_identifier: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub get_task_allow: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub provisioned_devices: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub provisions_all_devices: Option<bool>,
}

#[derive(Debug, Clone, Default)]
pub struct P12Info {
    pub common_name: String,
    pub team_id: Option<String>,
    pub organization: Option<String>,
    pub not_before: Option<String>,
    pub not_after: Option<String>,
    pub serial: Option<String>,
}

fn name_field(cert: &X509, nid: Nid) -> Option<String> {
    cert.subject_name()
        .entries_by_nid(nid)
        .next()
        .and_then(|entry| entry.data().to_string().ok())
        .filter(|value| !value.trim().is_empty())
}

fn asn1_time_iso(time: &openssl::asn1::Asn1TimeRef) -> Option<String> {
    let raw = time.to_string();
    let parts: Vec<&str> = raw.split_whitespace().collect();
    if parts.len() < 4 {
        return None;
    }
    let month = match parts[0] {
        "Jan" => 1,
        "Feb" => 2,
        "Mar" => 3,
        "Apr" => 4,
        "May" => 5,
        "Jun" => 6,
        "Jul" => 7,
        "Aug" => 8,
        "Sep" => 9,
        "Oct" => 10,
        "Nov" => 11,
        "Dec" => 12,
        _ => return None,
    };
    let day: u32 = parts[1].parse().ok()?;
    let clock: Vec<&str> = parts[2].split(':').collect();
    if clock.len() < 3 {
        return None;
    }
    let hour: u32 = clock[0].parse().ok()?;
    let minute: u32 = clock[1].parse().ok()?;
    let second: u32 = clock[2].split('.').next()?.parse().ok()?;
    let mut year: i32 = parts[3].parse().ok()?;
    if year < 100 {
        year += if year >= 50 { 1900 } else { 2000 };
    }
    Some(format!(
        "{year:04}-{month:02}-{day:02}T{hour:02}:{minute:02}:{second:02}Z"
    ))
}

pub fn parse_p12(buffer: &[u8], password: &str) -> Result<P12Info, String> {
    let p12 = Pkcs12::from_der(buffer)
        .map_err(|_| "证书密码不正确，或文件不是有效的 .p12 证书".to_string())?;
    let parsed = p12
        .parse2(password)
        .map_err(|_| "证书密码不正确，或文件不是有效的 .p12 证书".to_string())?;
    let cert_owned = match parsed.cert {
        Some(cert) => Some(cert),
        None => parsed
            .ca
            .as_ref()
            .and_then(|stack| stack.iter().next())
            .and_then(|cert| cert.to_der().ok())
            .and_then(|der| X509::from_der(&der).ok()),
    };
    let cert = cert_owned
        .as_ref()
        .ok_or_else(|| ".p12 中不包含任何证书".to_string())?;

    let serial = cert
        .serial_number()
        .to_bn()
        .ok()
        .and_then(|number| number.to_hex_str().ok())
        .map(|value| value.to_string());

    Ok(P12Info {
        common_name: name_field(cert, Nid::COMMONNAME).unwrap_or_else(|| "未命名证书".to_string()),
        team_id: name_field(cert, Nid::ORGANIZATIONALUNITNAME),
        organization: name_field(cert, Nid::ORGANIZATIONNAME),
        not_before: asn1_time_iso(cert.not_before()),
        not_after: asn1_time_iso(cert.not_after()),
        serial,
    })
}

fn find_subslice(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    if needle.is_empty() || haystack.len() < needle.len() {
        return None;
    }
    haystack
        .windows(needle.len())
        .position(|window| window == needle)
}

fn rfind_subslice(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    if needle.is_empty() || haystack.len() < needle.len() {
        return None;
    }
    haystack
        .windows(needle.len())
        .rposition(|window| window == needle)
}

pub fn extract_profile_plist(buffer: &[u8]) -> Option<Vec<u8>> {
    if buffer.starts_with(b"bplist00") {
        return Some(buffer.to_vec());
    }
    let start = find_subslice(buffer, b"<?xml")?;
    let end_start = rfind_subslice(buffer, b"</plist>")?;
    let end = end_start + b"</plist>".len();
    if end > start {
        Some(buffer[start..end].to_vec())
    } else {
        None
    }
}

fn string_of(dict: &plist::Dictionary, key: &str) -> Option<String> {
    dict.get(key)
        .and_then(Value::as_string)
        .map(str::to_string)
        .filter(|value| !value.is_empty())
}

pub fn parse_mobile_provision(buffer: &[u8]) -> Result<ProfileInfo, String> {
    let plist_bytes =
        extract_profile_plist(buffer).ok_or_else(|| "无法解析 .mobileprovision 描述文件".to_string())?;
    let value = Value::from_reader(Cursor::new(&plist_bytes))
        .map_err(|_| "无法解析 .mobileprovision 中的 plist 内容".to_string())?;
    let dict = value
        .as_dictionary()
        .ok_or_else(|| "无法解析 .mobileprovision 中的 plist 内容".to_string())?;

    let entitlements = dict
        .get("Entitlements")
        .and_then(Value::as_dictionary);
    let team_id = dict
        .get("TeamIdentifier")
        .and_then(Value::as_array)
        .and_then(|teams| teams.first())
        .and_then(Value::as_string)
        .map(str::to_string);
    let provisioned_devices = dict
        .get("ProvisionedDevices")
        .and_then(Value::as_array)
        .map(|devices| devices.len());

    Ok(ProfileInfo {
        name: string_of(dict, "Name"),
        uuid: string_of(dict, "UUID"),
        team_id,
        team_name: string_of(dict, "TeamName"),
        expires_at: dict
            .get("ExpirationDate")
            .and_then(Value::as_date)
            .map(|date| date.to_xml_format()),
        created_at: dict
            .get("CreationDate")
            .and_then(Value::as_date)
            .map(|date| date.to_xml_format()),
        application_identifier: entitlements
            .and_then(|items| string_of(items, "application-identifier")),
        get_task_allow: entitlements
            .and_then(|items| items.get("get-task-allow"))
            .and_then(Value::as_boolean),
        provisioned_devices,
        provisions_all_devices: dict
            .get("ProvisionsAllDevices")
            .and_then(Value::as_boolean),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::process::Command;

    #[test]
    fn parses_mobile_provision_plist() {
        let xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Name</key><string>Test Profile</string>
  <key>UUID</key><string>11111111-2222-3333-4444-555555555555</string>
  <key>TeamIdentifier</key><array><string>TEAM123456</string></array>
  <key>TeamName</key><string>Test Team</string>
  <key>ExpirationDate</key><date>2027-08-28T00:00:00Z</date>
  <key>CreationDate</key><date>2026-08-28T00:00:00Z</date>
  <key>ProvisionedDevices</key><array><string>udid-1</string><string>udid-2</string></array>
  <key>Entitlements</key>
  <dict>
    <key>application-identifier</key><string>TEAM123456.com.example.app</string>
    <key>get-task-allow</key><true/>
  </dict>
</dict>
</plist>"#;
        let info = parse_mobile_provision(xml.as_bytes()).expect("profile should parse");
        assert_eq!(info.name.as_deref(), Some("Test Profile"));
        assert_eq!(info.team_id.as_deref(), Some("TEAM123456"));
        assert_eq!(info.team_name.as_deref(), Some("Test Team"));
        assert_eq!(
            info.application_identifier.as_deref(),
            Some("TEAM123456.com.example.app")
        );
        assert_eq!(info.get_task_allow, Some(true));
        assert_eq!(info.provisioned_devices, Some(2));
        assert!(info.expires_at.is_some());
    }

    #[test]
    fn parses_p12_with_empty_password() {
        let dir = std::env::temp_dir().join(format!("zsign-p12-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).expect("temp dir");
        let key = dir.join("key.pem");
        let cert = dir.join("cert.pem");
        let p12 = dir.join("identity.p12");

        let generated = Command::new("openssl")
            .args([
                "req",
                "-x509",
                "-newkey",
                "rsa:2048",
                "-keyout",
                key.to_str().unwrap(),
                "-out",
                cert.to_str().unwrap(),
                "-days",
                "365",
                "-nodes",
                "-subj",
                "/CN=ZSign Test/OU=TEAM123456/O=Test Org",
            ])
            .status()
            .map(|status| status.success())
            .unwrap_or(false);
        if !generated {
            return;
        }
        let exported = Command::new("openssl")
            .args([
                "pkcs12",
                "-export",
                "-out",
                p12.to_str().unwrap(),
                "-inkey",
                key.to_str().unwrap(),
                "-in",
                cert.to_str().unwrap(),
                "-passout",
                "pass:",
            ])
            .status()
            .map(|status| status.success())
            .unwrap_or(false);
        if !exported {
            let _ = fs::remove_dir_all(&dir);
            return;
        }

        let info = parse_p12(&fs::read(&p12).expect("read p12"), "").expect("p12 should parse");
        assert_eq!(info.common_name, "ZSign Test");
        assert_eq!(info.team_id.as_deref(), Some("TEAM123456"));
        assert_eq!(info.organization.as_deref(), Some("Test Org"));
        assert!(info.not_after.is_some());
        let _ = fs::remove_dir_all(&dir);
    }
}

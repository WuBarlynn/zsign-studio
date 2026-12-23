/// Why an install attempt failed, and whether another transport could help.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum InstallErrorKind {
    Canceled,
    Disconnected,
    Transient,
    Authorization,
    Incompatible,
    Locked,
    Untrusted,
    Unknown,
}

impl InstallErrorKind {
    pub fn as_str(self) -> &'static str {
        match self {
            InstallErrorKind::Canceled => "canceled",
            InstallErrorKind::Disconnected => "disconnected",
            InstallErrorKind::Transient => "transient",
            InstallErrorKind::Authorization => "authorization",
            InstallErrorKind::Incompatible => "incompatible",
            InstallErrorKind::Locked => "locked",
            InstallErrorKind::Untrusted => "untrusted",
            InstallErrorKind::Unknown => "unknown",
        }
    }

    /// Only connection-level failures are worth another transport.
    pub fn retry_next(self) -> bool {
        matches!(
            self,
            InstallErrorKind::Disconnected | InstallErrorKind::Transient
        )
    }
}

#[derive(Debug, Clone)]
pub struct InstallFailureDetail {
    pub kind: InstallErrorKind,
    pub summary: String,
}

fn contains_any(text: &str, needles: &[&str]) -> bool {
    needles.iter().any(|needle| text.contains(needle))
}

/// Apple's usbmuxd refuses to overwrite a stale host record on Windows
/// (SavePairRecord usually reports 183 / ERROR_ALREADY_EXISTS), leaving the
/// device stuck in a trust loop until the record is removed.
pub fn is_pair_record_conflict(raw: &str) -> bool {
    let text = raw.to_ascii_lowercase();
    text.contains("savepairrecord") || text.contains("save pair record")
}

/// Keep the most diagnostic line instead of a multi-line Python traceback.
pub fn summarize_install_error(raw: &str) -> String {
    let lines: Vec<&str> = raw
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .collect();
    let candidate = lines
        .iter()
        .rev()
        .find(|line| {
            let lower = line.to_ascii_lowercase();
            !lower.starts_with("traceback")
                && !lower.starts_with("file \"")
                && contains_any(
                    &lower,
                    &[
                        "error",
                        "failed",
                        "failure",
                        "unable",
                        "cannot",
                        "can't",
                        "denied",
                        "timed out",
                        "timeout",
                        "exception",
                        "not authorized",
                        "not signed",
                    ],
                )
        })
        .or_else(|| lines.last())
        .copied()
        .unwrap_or("");
    let mut cleaned = candidate.trim();
    for prefix in ["ERROR:", "Error:", "error:"] {
        if let Some(rest) = cleaned.strip_prefix(prefix) {
            cleaned = rest.trim();
        }
    }
    let mut summary = cleaned.split_whitespace().collect::<Vec<_>>().join(" ");
    if summary.chars().count() > 220 {
        summary = summary.chars().take(219).collect::<String>() + "…";
    }
    summary
}

pub fn classify_install_error(raw: &str, timed_out: bool) -> InstallFailureDetail {
    let text = raw.to_ascii_lowercase();
    let kind = if contains_any(
        &text,
        &[
            "not authorized",
            "unauthorized",
            "authorization",
            "entitlement",
            "provisioning profile",
            "applicationverificationfailed",
            "invalid signature",
            "failed to verify",
            "signature verify",
            "code signature",
            "not signed",
            "0xe8008015",
            "0xe8008016",
            "0xe8008001",
            "0xe8008012",
            "mismatched application identifier",
            "does not match the entitlement",
        ],
    ) {
        InstallErrorKind::Authorization
    } else if contains_any(
        &text,
        &[
            "requires a newer version",
            "minimumosversion",
            "minimum os",
            "os version is too low",
            "not compatible",
            "incompatible",
            "requires ios",
            "device os version",
        ],
    ) {
        InstallErrorKind::Incompatible
    } else if contains_any(
        &text,
        &[
            "device is locked",
            "device locked",
            "passcode",
            "unlock the device",
            "unlock your device",
        ],
    ) {
        InstallErrorKind::Locked
    } else if is_pair_record_conflict(&text) {
        InstallErrorKind::Untrusted
    } else if contains_any(
        &text,
        &[
            "not trusted",
            "trust this computer",
            "trust prompt",
            "pair record",
            "pairing",
            "userdenied",
            "denied pairing",
            "device is not paired",
            "invalid host id",
        ],
    ) {
        InstallErrorKind::Untrusted
    } else if contains_any(
        &text,
        &[
            "disconnected",
            "no device",
            "device not found",
            "not connected",
            "nodeviceconnected",
            "could not connect",
            "cannot connect",
            "unable to connect",
            "connection reset",
            "connection refused",
            "connection closed",
            "connection aborted",
            "broken pipe",
            "socket",
            "usbmux",
            "service unavailable",
            "device offline",
            "no route to host",
            "network is unreachable",
        ],
    ) {
        InstallErrorKind::Disconnected
    } else if timed_out
        || contains_any(
            &text,
            &[
                "timed out",
                "timeout",
                "temporarily",
                "temporary",
                "busy",
                "try again",
                "eagain",
                "already in progress",
            ],
        )
    {
        InstallErrorKind::Transient
    } else {
        InstallErrorKind::Unknown
    };
    InstallFailureDetail {
        kind,
        summary: summarize_install_error(raw),
    }
}

/// Guidance attached to the final failure; transport advice is only relevant
/// to the transport that actually failed.
pub fn install_error_advice(kind: InstallErrorKind, network: bool) -> &'static str {
    match kind {
        InstallErrorKind::Canceled => "安装已取消，已生成的签名 IPA 不会被删除。",
        InstallErrorKind::Disconnected | InstallErrorKind::Transient => {
            if network {
                "无线通道连接不稳定。可保持设备解锁并靠近路由器后重试，或改用 USB 数据线连接。"
            } else {
                "连接已中断。请重新插入数据线，确认设备解锁且已信任本机后重试。"
            }
        }
        InstallErrorKind::Authorization => {
            "设备拒绝了签名。请检查证书、描述文件与 Bundle ID 是否匹配，重新签名后再安装。"
        }
        InstallErrorKind::Incompatible => {
            "当前设备系统版本不满足该应用的最低要求，无法安装。"
        }
        InstallErrorKind::Locked => "请解锁设备并保持屏幕常亮，然后重试安装。",
        InstallErrorKind::Untrusted => {
            if cfg!(target_os = "windows") {
                "设备尚未信任本机。请解锁设备并在“信任此电脑”弹窗中确认；若反复提示，请删除 C:\\ProgramData\\Apple\\Lockdown 中该设备的 plist 后重新配对。"
            } else {
                "设备尚未信任本机。请解锁设备并在“信任此电脑”弹窗中确认，或重新配对后重试。"
            }
        }
        InstallErrorKind::Unknown => {
            if network {
                "请查看上方原文，确认设备在线后重试；仍失败时可改用 USB 数据线。"
            } else {
                "请查看上方原文，确认设备已解锁并信任本机后重试。"
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stops_retrying_authorization_failures() {
        let detail = classify_install_error(
            "ERROR: ApplicationVerificationFailed: failed to verify code signature",
            false,
        );
        assert_eq!(detail.kind, InstallErrorKind::Authorization);
        assert!(!detail.kind.retry_next());
        assert!(detail.summary.contains("ApplicationVerificationFailed"));
    }

    #[test]
    fn stops_retrying_incompatible_apps() {
        let detail = classify_install_error(
            "The app requires a newer version of iOS than is installed on this device.",
            false,
        );
        assert_eq!(detail.kind, InstallErrorKind::Incompatible);
        assert!(!detail.kind.retry_next());
    }

    #[test]
    fn treats_pair_record_conflicts_as_untrusted() {
        let detail = classify_install_error(
            "ERROR usbmuxd rejected the SavePairRecord request: {'MessageType': 'Result', 'Number': 183}",
            false,
        );
        assert_eq!(detail.kind, InstallErrorKind::Untrusted);
        assert!(!detail.kind.retry_next());
        assert!(detail.summary.contains("SavePairRecord"));
        assert!(is_pair_record_conflict("SavePairRecord"));
        assert!(!is_pair_record_conflict("device disconnected"));
    }

    #[test]
    fn asks_the_user_to_unlock_or_trust() {
        assert_eq!(
            classify_install_error("Device is locked. Please unlock it.", false).kind,
            InstallErrorKind::Locked
        );
        assert_eq!(
            classify_install_error("The device is not trusted by this computer", false).kind,
            InstallErrorKind::Untrusted
        );
    }

    #[test]
    fn retries_after_disconnects_and_timeouts() {
        assert_eq!(
            classify_install_error("ERROR: device disconnected", false).kind,
            InstallErrorKind::Disconnected
        );
        assert_eq!(
            classify_install_error("No device connected", false).kind,
            InstallErrorKind::Disconnected
        );
        let timeout = classify_install_error("", true);
        assert_eq!(timeout.kind, InstallErrorKind::Transient);
        assert!(timeout.kind.retry_next());
    }

    #[test]
    fn keeps_unknown_errors_without_automatic_retry() {
        let detail = classify_install_error("Weird failure 42", false);
        assert_eq!(detail.kind, InstallErrorKind::Unknown);
        assert!(!detail.kind.retry_next());
        assert!(!detail.summary.is_empty());
    }

    #[test]
    fn summarizes_the_most_relevant_line() {
        let raw = "Traceback (most recent call last):\n  File \"x.py\", line 1\nERROR: Could not connect to device\n";
        let summary = summarize_install_error(raw);
        assert_eq!(summary, "Could not connect to device");
        let long = "x".repeat(400);
        assert!(summarize_install_error(&long).chars().count() <= 220);
    }

    #[test]
    fn only_mentions_usb_when_the_network_failed() {
        let network = install_error_advice(InstallErrorKind::Transient, true);
        assert!(network.contains("USB"));
        let usb = install_error_advice(InstallErrorKind::Transient, false);
        assert!(!usb.contains("Wi-Fi"));
        assert!(!usb.contains("无线"));
    }
}

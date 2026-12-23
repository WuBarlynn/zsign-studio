use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tauri::AppHandle;

use crate::certs::get_signing_material;
use crate::exec::{run_command, tail_lines, LineHandler, RunOptions, Stream};
use crate::jobs::Job;
use crate::paths::temp_root_dir;
use crate::settings::zsign_path;

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SignOptions {
    pub ipa_path: String,
    pub output_path: String,
    #[serde(default)]
    pub cert_id: Option<String>,
    #[serde(default)]
    pub password: Option<String>,
    #[serde(default)]
    pub adhoc: bool,
    #[serde(default)]
    pub bundle_id: Option<String>,
    #[serde(default)]
    pub bundle_name: Option<String>,
    #[serde(default)]
    pub bundle_version: Option<String>,
    #[serde(default)]
    pub zip_level: i32,
    #[serde(default)]
    pub enable_documents: bool,
    #[serde(default)]
    pub remove_extensions: bool,
    #[serde(default)]
    pub remove_watch: bool,
    #[serde(
        default,
        rename = "removeUISupportedDevices",
        alias = "removeUiSupportedDevices"
    )]
    pub remove_ui_supported_devices: bool,
    #[serde(default)]
    pub force: bool,
    #[serde(default)]
    pub dylibs: Vec<String>,
    #[serde(default)]
    pub weak_inject: bool,
    #[serde(default)]
    pub inject_extensions: bool,
    #[serde(default)]
    pub install_after_sign: bool,
    #[serde(default)]
    pub install_device_udid: Option<String>,
    #[serde(default)]
    pub install_device_connection: Option<String>,
    #[serde(default)]
    pub install_device_version: Option<String>,
    #[serde(default)]
    pub keep_temp: bool,
    #[serde(default)]
    pub overwrite_output: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SignResult {
    pub output_path: String,
    pub output_size: u64,
    pub duration_ms: u64,
}

fn job_line_handler(job: &Arc<Job>) -> LineHandler {
    let target = job.clone();
    Arc::new(move |line: &str, stream: Stream| {
        let label = match stream {
            Stream::Stderr => "stderr",
            Stream::Stdout => "stdout",
        };
        target.log(line, label);
        let lower = line.to_ascii_lowercase();
        if lower.contains(">>> unzip:") {
            target.stage("preparing");
        } else if lower.contains(">>> signing:") {
            target.stage("signing");
        } else if lower.contains(">>> archiving:") {
            target.stage("packaging");
        }
    })
}

fn absolute_path(path: &str) -> PathBuf {
    std::path::absolute(path).unwrap_or_else(|_| PathBuf::from(path))
}

fn log_command(job: &Job, args: &[String]) {
    let mut parts: Vec<String> = Vec::with_capacity(args.len() + 1);
    parts.push("zsign".to_string());
    let mut mask_next = false;
    for arg in args {
        if mask_next {
            parts.push("******".to_string());
            mask_next = false;
            continue;
        }
        if arg == "-p" {
            mask_next = true;
        }
        if arg.contains(' ') {
            parts.push(format!("\"{arg}\""));
        } else {
            parts.push(arg.clone());
        }
    }
    job.log(&format!("$ {}", parts.join(" ")), "system");
}

fn file_signature(path: &Path) -> Option<(u64, u128)> {
    let metadata = fs::metadata(path).ok()?;
    if !metadata.is_file() {
        return None;
    }
    Some((
        metadata.len(),
        metadata
            .modified()
            .ok()
            .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|duration| duration.as_millis())
            .unwrap_or(0),
    ))
}

fn same_file(left: &Path, right: &Path) -> bool {
    if let (Ok(a), Ok(b)) = (fs::canonicalize(left), fs::canonicalize(right)) {
        if a == b {
            return true;
        }
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if let (Ok(a), Ok(b)) = (fs::metadata(left), fs::metadata(right)) {
            if a.dev() == b.dev() && a.ino() == b.ino() {
                return true;
            }
        }
    }
    let normalize = |path: &Path| {
        let text = path.to_string_lossy().to_string();
        if cfg!(any(target_os = "macos", target_os = "windows")) {
            text.to_lowercase()
        } else {
            text
        }
    };
    normalize(left) == normalize(right)
}

fn unique_output_path(target: &Path) -> PathBuf {
    let dir = target
        .parent()
        .map(Path::to_path_buf)
        .unwrap_or_else(|| PathBuf::from("."));
    let stem = target
        .file_stem()
        .map(|value| value.to_string_lossy().to_string())
        .unwrap_or_else(|| "App".to_string());
    let mut index = 2;
    loop {
        let candidate = dir.join(format!("{stem}-{index}.ipa"));
        if !candidate.exists() {
            return candidate;
        }
        index += 1;
    }
}

fn sanitize_temp_stem(path: &Path) -> String {
    path.file_stem()
        .map(|value| value.to_string_lossy().chars().take(40).collect::<String>())
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| "output".to_string())
}

fn commit_signed_output(
    temp: &Path,
    requested: &Path,
    overwrite: bool,
    target_before: Option<(u64, u128)>,
) -> Result<PathBuf, String> {
    if overwrite {
        let current = file_signature(requested);
        match (target_before, current) {
            (Some(before), Some(now)) if before == now => {
                #[cfg(windows)]
                {
                    let _ = fs::remove_file(requested);
                }
                fs::rename(temp, requested)
                    .map_err(|err| format!("无法替换输出文件：{err}"))?;
                Ok(requested.to_path_buf())
            }
            (Some(_), None) => fs::rename(temp, requested)
                .map(|_| requested.to_path_buf())
                .map_err(|err| format!("无法写入输出文件：{err}")),
            (Some(_), Some(_)) => Err(
                "目标文件已被其他进程修改，为避免覆盖已停止保存，请重新选择输出路径".to_string(),
            ),
            (None, _) => Err("任务开始时输出文件已不存在，请重新选择输出路径".to_string()),
        }
    } else {
        // hard_link is atomic and fails when the name already exists, so a file that
        // appeared after preflight is never overwritten.
        for _ in 0..64 {
            let candidate = if requested.exists() {
                unique_output_path(requested)
            } else {
                requested.to_path_buf()
            };
            match fs::hard_link(temp, &candidate) {
                Ok(()) => {
                    let _ = fs::remove_file(temp);
                    return Ok(candidate);
                }
                Err(err) if err.kind() == std::io::ErrorKind::AlreadyExists => continue,
                Err(err) => return Err(format!("无法保存输出文件：{err}")),
            }
        }
        Err("无法分配可用的输出文件名，请更换目录后重试".to_string())
    }
}

struct ExpectedBundle {
    bundle_id: Option<String>,
    version: Option<String>,
    build: Option<String>,
}

fn expected_bundle_info(options: &SignOptions, input_path: &Path) -> ExpectedBundle {
    let input = crate::ipa::read_app_bundle_info(input_path).ok();
    let override_version = options
        .bundle_version
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string);
    ExpectedBundle {
        bundle_id: options
            .bundle_id
            .as_deref()
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(str::to_string)
            .or_else(|| input.as_ref().map(|info| info.bundle_id.clone())),
        version: override_version
            .clone()
            .or_else(|| input.as_ref().map(|info| info.version.clone())),
        build: override_version.or_else(|| input.as_ref().map(|info| info.build.clone())),
    }
}

fn verify_signed_output(path: &Path, expected: &ExpectedBundle) -> Result<(), String> {
    let metadata = fs::metadata(path).map_err(|_| "签名未生成输出文件".to_string())?;
    if metadata.len() == 0 {
        return Err("签名生成了空文件，签名可能失败".to_string());
    }
    let info = crate::ipa::read_app_bundle_info(path)
        .map_err(|err| format!("签名产物校验失败：{err}"))?;
    if info.bundle_id.is_empty() {
        return Err("签名产物缺少 CFBundleIdentifier".to_string());
    }
    if let Some(expected_id) = expected.bundle_id.as_deref().filter(|value| !value.is_empty()) {
        if info.bundle_id != expected_id {
            return Err(format!(
                "签名产物的 Bundle ID 为 {}，与预期 {} 不一致",
                info.bundle_id, expected_id
            ));
        }
    }
    if let Some(version) = expected.version.as_deref().filter(|value| !value.is_empty()) {
        if info.version != version {
            return Err(format!(
                "签名产物的版本为 {}，与预期 {} 不一致",
                info.version, version
            ));
        }
    }
    if let Some(build) = expected.build.as_deref().filter(|value| !value.is_empty()) {
        if info.build != build {
            return Err(format!(
                "签名产物的 Build 为 {}，与预期 {} 不一致",
                info.build, build
            ));
        }
    }
    Ok(())
}

pub fn sign_ipa(
    app: &AppHandle,
    options: &SignOptions,
    job: &Arc<Job>,
) -> Result<SignResult, String> {
    let started = Instant::now();
    let binary = zsign_path(app);
    if !binary.is_file() {
        return Err(format!(
            "未找到 zsign 可执行文件：{}。请重新安装应用，或在设置中指定 zsign 路径。",
            binary.display()
        ));
    }
    if !Path::new(&options.ipa_path).exists() {
        return Err("IPA 文件不存在".to_string());
    }
    if !options.output_path.to_ascii_lowercase().ends_with(".ipa") {
        return Err("输出文件必须以 .ipa 结尾".to_string());
    }
    let input_path = absolute_path(&options.ipa_path);
    let requested_output = absolute_path(&options.output_path);
    if same_file(&input_path, &requested_output) {
        return Err("输出文件不能覆盖原始 IPA，请选择新的文件名".to_string());
    }
    let output_parent = requested_output
        .parent()
        .map(Path::to_path_buf)
        .unwrap_or_else(|| PathBuf::from("."));
    fs::create_dir_all(&output_parent).map_err(|err| err.to_string())?;
    let target_before = file_signature(&requested_output);
    if options.overwrite_output && target_before.is_none() {
        return Err("任务开始时输出文件不存在，请重新选择输出路径".to_string());
    }
    let expected = expected_bundle_info(options, &input_path);

    // Re-run the same checks the UI previewed; never trust a stale preflight result.
    crate::preflight::validate_signing(app, options)?;

    // Never let zsign write the final file directly: verify, then commit atomically.
    let temp_output = output_parent.join(format!(
        ".zsign-{}-{}.tmp.ipa",
        job.id,
        sanitize_temp_stem(&requested_output)
    ));
    let _ = fs::remove_file(&temp_output);

    let temp_dir = temp_root_dir(app).join(format!("sign-{}", job.id));
    fs::create_dir_all(&temp_dir).map_err(|err| err.to_string())?;

    // AppleDouble entries make the device installer treat `Payload/._App.app`
    // as an app bundle and fail with IXErrorDomain 10.
    let mut signing_input = input_path.clone();
    match crate::ipa::has_apple_double_entries(&input_path) {
        Ok(true) => {
            let cleaned = temp_dir.join("input-clean.ipa");
            match crate::ipa::strip_apple_double_entries(&input_path, &cleaned) {
                Ok(_) => {
                    job.log(
                        "已移除 IPA 中的 macOS 元数据（Payload/._*.app），避免安装时报 IXErrorDomain 10。",
                        "system",
                    );
                    signing_input = cleaned;
                }
                Err(err) => job.log(&format!("清理 IPA 元数据失败，将使用原文件：{err}"), "stderr"),
            }
        }
        Ok(false) => {}
        Err(err) => job.log(&format!("无法检查 IPA 元数据：{err}"), "stderr"),
    }

    let mut args: Vec<String> = Vec::new();
    let mut signing_credentials: Option<(String, String)> = None;
    if options.adhoc {
        args.push("-a".to_string());
    } else {
        let cert_id = options
            .cert_id
            .as_deref()
            .filter(|value| !value.trim().is_empty())
            .ok_or_else(|| "请选择签名证书，或切换到 Ad-hoc 模式".to_string())?;
        let (asset, password) =
            get_signing_material(app, cert_id, options.password.as_deref())?;
        args.push("-k".to_string());
        args.push(asset.p12_path);
        args.push("-m".to_string());
        args.push(asset.profile_path);
        if !password.is_empty() {
            args.push("-p".to_string());
            args.push(password.clone());
        }
        signing_credentials = Some((cert_id.to_string(), password));
    }

    if let Some(value) = options.bundle_id.as_deref().map(str::trim).filter(|v| !v.is_empty()) {
        args.push("-b".to_string());
        args.push(value.to_string());
    }
    if let Some(value) = options.bundle_name.as_deref().map(str::trim).filter(|v| !v.is_empty()) {
        args.push("-n".to_string());
        args.push(value.to_string());
    }
    if let Some(value) = options
        .bundle_version
        .as_deref()
        .map(str::trim)
        .filter(|v| !v.is_empty())
    {
        args.push("-r".to_string());
        args.push(value.to_string());
    }
    if (0..=9).contains(&options.zip_level) {
        args.push("-z".to_string());
        args.push(options.zip_level.to_string());
    }
    if options.enable_documents {
        args.push("-S".to_string());
    }
    if options.remove_extensions {
        args.push("-E".to_string());
    }
    if options.remove_watch {
        args.push("-W".to_string());
    }
    if options.remove_ui_supported_devices {
        args.push("-U".to_string());
    }
    if options.force {
        args.push("-f".to_string());
    }
    if options.weak_inject {
        args.push("-w".to_string());
    }
    if options.inject_extensions {
        args.push("-P".to_string());
    }
    for dylib in &options.dylibs {
        if !Path::new(dylib).exists() {
            return Err(format!("注入的 dylib 不存在：{dylib}"));
        }
        args.push("-l".to_string());
        args.push(dylib.clone());
    }

    args.push("-t".to_string());
    args.push(temp_dir.display().to_string());
    args.push("-o".to_string());
    args.push(temp_output.display().to_string());
    args.push(signing_input.display().to_string());

    job.stage("signing");
    log_command(job, &args);

    let run = (|| -> Result<(), String> {
        let result = run_command(
            &binary.display().to_string(),
            &args,
            RunOptions {
                timeout: Some(Duration::from_secs(30 * 60)),
                cancel: Some(job.cancel_flag()),
                on_line: Some(job_line_handler(job)),
            },
        )?;
        if result.canceled {
            return Err("签名已取消".to_string());
        }
        if result.timed_out {
            return Err("签名超时".to_string());
        }
        if result.code != 0 {
            let message = tail_lines(
                if result.stderr.trim().is_empty() {
                    &result.stdout
                } else {
                    &result.stderr
                },
                10,
            );
            return Err(if message.is_empty() {
                "zsign 签名失败".to_string()
            } else {
                message
            });
        }
        Ok(())
    })();

    let cleanup = || {
        let _ = fs::remove_file(&temp_output);
        if !options.keep_temp {
            let _ = fs::remove_dir_all(&temp_dir);
        }
    };

    if let Err(err) = run {
        cleanup();
        return Err(err);
    }

    let output_size = match fs::metadata(&temp_output) {
        Ok(metadata) => metadata.len(),
        Err(_) => {
            cleanup();
            return Err("zsign 未生成输出文件".to_string());
        }
    };
    if let Err(err) = verify_signed_output(&temp_output, &expected) {
        cleanup();
        return Err(err);
    }
    let final_path = match commit_signed_output(
        &temp_output,
        &requested_output,
        options.overwrite_output,
        target_before,
    ) {
        Ok(path) => path,
        Err(err) => {
            cleanup();
            return Err(err);
        }
    };
    if !options.keep_temp {
        let _ = fs::remove_dir_all(&temp_dir);
    }

    if let Some((cert_id, password)) = signing_credentials {
        crate::certs::remember_password(app, &cert_id, &password);
    }

    Ok(SignResult {
        output_path: final_path.display().to_string(),
        output_size,
        duration_ms: started.elapsed().as_millis() as u64,
    })
}

#[cfg(test)]
mod tests {
    use super::SignOptions;
    use serde_json::{json, Value};

    fn parse(extra: Value) -> SignOptions {
        let mut value = json!({
            "ipaPath": "fixture.ipa",
            "outputPath": "result.ipa"
        });
        if let (Some(target), Some(source)) = (value.as_object_mut(), extra.as_object()) {
            for (key, item) in source {
                target.insert(key.clone(), item.clone());
            }
        }
        serde_json::from_value(value).expect("renderer request must deserialize")
    }

    #[test]
    fn accepts_renderer_remove_ui_supported_devices() {
        let options = parse(json!({ "removeUISupportedDevices": true }));
        assert!(options.remove_ui_supported_devices);
    }

    #[test]
    fn accepts_legacy_remove_ui_supported_devices_spelling() {
        let options = parse(json!({ "removeUiSupportedDevices": true }));
        assert!(options.remove_ui_supported_devices);
    }

    #[test]
    fn defaults_remove_ui_supported_devices_to_false() {
        let options = parse(json!({}));
        assert!(!options.remove_ui_supported_devices);
        let explicit = parse(json!({ "removeUISupportedDevices": false }));
        assert!(!explicit.remove_ui_supported_devices);
    }

    #[test]
    fn accepts_all_boolean_options_from_renderer() {
        let options = parse(json!({
            "adhoc": true,
            "enableDocuments": true,
            "removeExtensions": true,
            "removeWatch": true,
            "removeUISupportedDevices": true,
            "force": true,
            "weakInject": true,
            "injectExtensions": true,
            "installAfterSign": true,
            "keepTemp": true
        }));
        assert!(options.adhoc);
        assert!(options.enable_documents);
        assert!(options.remove_extensions);
        assert!(options.remove_watch);
        assert!(options.remove_ui_supported_devices);
        assert!(options.force);
        assert!(options.weak_inject);
        assert!(options.inject_extensions);
        assert!(options.install_after_sign);
        assert!(options.keep_temp);
        assert!(!options.overwrite_output);
    }

    #[test]
    fn accepts_overwrite_output_from_renderer() {
        let options = parse(json!({ "overwriteOutput": true }));
        assert!(options.overwrite_output);
    }

    use super::{
        commit_signed_output, file_signature, same_file, verify_signed_output, ExpectedBundle,
    };
    use std::fs;
    use std::io::Write;
    use std::path::{Path, PathBuf};

    fn scratch_dir(label: &str) -> PathBuf {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|duration| duration.as_nanos())
            .unwrap_or(0);
        let dir = std::env::temp_dir().join(format!(
            "zsign-output-{label}-{}-{nanos}",
            std::process::id()
        ));
        fs::create_dir_all(&dir).expect("scratch dir");
        dir
    }

    fn write(path: &Path, content: &[u8]) {
        fs::write(path, content).expect("write fixture file");
    }

    fn write_ipa(path: &Path, version: &str, build: &str) {
        let file = fs::File::create(path).expect("create fixture ipa");
        let mut zip = zip::ZipWriter::new(file);
        let options = zip::write::SimpleFileOptions::default();
        let plist = format!(
            r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleIdentifier</key><string>com.example.fixture</string>
  <key>CFBundleShortVersionString</key><string>{version}</string>
  <key>CFBundleVersion</key><string>{build}</string>
</dict>
</plist>
"#
        );
        zip.start_file("Payload/Fixture.app/Info.plist", options)
            .expect("start info plist");
        zip.write_all(plist.as_bytes()).expect("write info plist");
        zip.finish().expect("finish fixture ipa");
    }

    #[test]
    fn renames_output_instead_of_overwriting_existing_file() {
        let dir = scratch_dir("rename");
        let requested = dir.join("App-signed.ipa");
        let temp = dir.join(".task.tmp.ipa");
        write(&requested, b"old-output");
        write(&temp, b"new-output");

        let committed = commit_signed_output(&temp, &requested, false, None).expect("commit");

        assert_ne!(committed, requested);
        assert_eq!(fs::read(&requested).expect("old output"), b"old-output");
        assert_eq!(fs::read(&committed).expect("new output"), b"new-output");
        assert!(!temp.exists());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn replaces_target_only_when_signature_is_unchanged() {
        let dir = scratch_dir("replace");
        let requested = dir.join("App-signed.ipa");
        let temp = dir.join(".task.tmp.ipa");
        write(&requested, b"old-output");
        let before = file_signature(&requested);
        write(&temp, b"new-output");

        let committed =
            commit_signed_output(&temp, &requested, true, before).expect("replace unchanged target");

        assert_eq!(committed, requested);
        assert_eq!(fs::read(&requested).expect("replaced output"), b"new-output");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn refuses_to_replace_target_changed_after_confirmation() {
        let dir = scratch_dir("changed");
        let requested = dir.join("App-signed.ipa");
        let temp = dir.join(".task.tmp.ipa");
        write(&requested, b"old-output");
        let before = file_signature(&requested);
        write(&requested, b"changed-by-another-process");
        write(&temp, b"new-output");

        let result = commit_signed_output(&temp, &requested, true, before);

        assert!(result.is_err());
        assert_eq!(
            fs::read(&requested).expect("target kept"),
            b"changed-by-another-process"
        );
        assert!(temp.exists());
        let _ = fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn detects_symlink_alias_of_the_input() {
        let dir = scratch_dir("alias");
        let input = dir.join("App.ipa");
        let alias = dir.join("App-link.ipa");
        write(&input, b"input");
        std::os::unix::fs::symlink(&input, &alias).expect("create symlink");

        assert!(same_file(&input, &alias));
        assert!(!same_file(&input, &dir.join("Other.ipa")));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn verifies_bundle_metadata_of_signed_output() {
        let dir = scratch_dir("verify");
        let output = dir.join("signed.ipa");
        write_ipa(&output, "2.0", "2.0");

        let expected = ExpectedBundle {
            bundle_id: Some("com.example.fixture".to_string()),
            version: Some("2.0".to_string()),
            build: Some("2.0".to_string()),
        };
        assert!(verify_signed_output(&output, &expected).is_ok());

        let mismatch = ExpectedBundle {
            bundle_id: Some("com.example.fixture".to_string()),
            version: Some("3.0".to_string()),
            build: Some("3.0".to_string()),
        };
        assert!(verify_signed_output(&output, &mismatch).is_err());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn rejects_unreadable_signed_output() {
        let dir = scratch_dir("broken");
        let output = dir.join("broken.ipa");
        write(&output, b"not a zip");

        let expected = ExpectedBundle {
            bundle_id: None,
            version: None,
            build: None,
        };
        assert!(verify_signed_output(&output, &expected).is_err());
        let _ = fs::remove_dir_all(&dir);
    }
}

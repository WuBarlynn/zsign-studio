use tauri::{AppHandle, Manager};

use crate::backend::{enable_wifi_connections, install_package, pair_device, WifiOutcome};
use crate::jobs::{BackupInfo, InstalledInfo, JobManager, JobResult, JobState};
use crate::pairing::backup_pair_record;
use crate::zsign::{sign_ipa, SignOptions};

fn message_of(error: String) -> String {
    error
}

pub fn start_sign_operation(
    app: &AppHandle,
    options: SignOptions,
) -> Result<JobState, String> {
    let manager = app.state::<JobManager>();
    let job = manager.start(app, "sign")?;
    let snapshot = job.snapshot();
    let app_handle = app.clone();
    let job_handle = job.clone();
    std::thread::spawn(move || {
        let result = sign_ipa(&app_handle, &options, &job_handle);
        match result {
            Ok(sign_result) => {
                let mut job_result = JobResult {
                    output_path: Some(sign_result.output_path.clone()),
                    output_size: Some(sign_result.output_size),
                    duration_ms: Some(sign_result.duration_ms),
                    installed: None,
                    backup: None,
                    udid: None,
                    transport: None,
                    wifi_confirmed: None,

                    ipa_path: None,
                };
                if options.install_after_sign {
                    // Remember the intended target even when the install fails or is canceled.
                    job_result.udid = options.install_device_udid.clone();
                }
                if options.install_after_sign && !job_handle.is_canceled() {
                    if let Some(udid) = options.install_device_udid.clone() {
                        let connection = options
                            .install_device_connection
                            .clone()
                            .unwrap_or_else(|| "unknown".to_string());
                        match install_package(
                            &app_handle,
                            &sign_result.output_path,
                            (
                                udid.as_str(),
                                connection.as_str(),
                                options.install_device_version.as_deref(),
                            ),
                            &job_handle,
                        ) {
                            Ok(report) => {
                                job_result.installed = Some(InstalledInfo {
                                    ok: true,
                                    transport: report.transport.clone(),
                                    error: None,
                                    kind: None,
                                    attempts: report.attempts,
                                });
                                job_result.transport = Some(report.transport);
                            }
                            Err(failure) => {
                                job_handle.log(
                                    &format!(
                                        "{}：{}",
                                        if failure.kind == "canceled" {
                                            "签名完成，安装已取消"
                                        } else {
                                            "签名成功，但安装失败"
                                        },
                                        failure.message
                                    ),
                                    "stderr",
                                );
                                job_result.installed = Some(InstalledInfo {
                                    ok: false,
                                    transport: String::new(),
                                    error: Some(failure.message),
                                    kind: Some(failure.kind),
                                    attempts: failure.attempts,
                                });
                            }
                        }
                    }
                }
                job_handle.finish(
                    if job_handle.is_canceled() {
                        "canceled"
                    } else {
                        "success"
                    },
                    None,
                    Some(job_result),
                );
            }
            Err(error) => {
                job_handle.finish(
                    if job_handle.is_canceled() {
                        "canceled"
                    } else {
                        "failed"
                    },
                    Some(message_of(error)),
                    None,
                );
            }
        }
        app_handle.state::<JobManager>().release(&job_handle);
    });
    Ok(snapshot)
}

pub fn start_install_operation(
    app: &AppHandle,
    ipa_path: String,
    udid: String,
    connection: String,
    product_version: Option<String>,
) -> Result<JobState, String> {
    let manager = app.state::<JobManager>();
    let job = manager.start(app, "install")?;
    let snapshot = job.snapshot();
    let app_handle = app.clone();
    let job_handle = job.clone();
    std::thread::spawn(move || {
        let result = install_package(
            &app_handle,
            &ipa_path,
            (
                udid.as_str(),
                connection.as_str(),
                product_version.as_deref(),
            ),
            &job_handle,
        );
        match result {
            Ok(report) => {
                job_handle.finish(
                    if job_handle.is_canceled() {
                        "canceled"
                    } else {
                        "success"
                    },
                    None,
                    Some(JobResult {
                        output_path: None,
                        output_size: None,
                        duration_ms: None,
                        installed: Some(InstalledInfo {
                            ok: true,
                            transport: report.transport.clone(),
                            error: None,
                            kind: None,
                            attempts: report.attempts,
                        }),
                        backup: None,
                        udid: Some(udid),
                        transport: Some(report.transport),
                        wifi_confirmed: None,
                        ipa_path: Some(ipa_path),
                    }),
                );
            }
            Err(failure) => {
                job_handle.log(&failure.message, "stderr");
                job_handle.finish(
                    if job_handle.is_canceled() {
                        "canceled"
                    } else {
                        "failed"
                    },
                    Some(failure.message.clone()),
                    Some(JobResult {
                        output_path: None,
                        output_size: None,
                        duration_ms: None,
                        installed: Some(InstalledInfo {
                            ok: false,
                            transport: String::new(),
                            error: Some(failure.message),
                            kind: Some(failure.kind),
                            attempts: failure.attempts,
                        }),
                        backup: None,
                        udid: Some(udid),
                        transport: None,
                        wifi_confirmed: None,
                        ipa_path: Some(ipa_path),
                    }),
                );
            }
        }
        app_handle.state::<JobManager>().release(&job_handle);
    });
    Ok(snapshot)
}

pub fn start_pair_operation(
    app: &AppHandle,
    udid: String,
    connection: Option<String>,
) -> Result<JobState, String> {
    let manager = app.state::<JobManager>();
    let job = manager.start(app, "pair")?;
    let snapshot = job.snapshot();
    let app_handle = app.clone();
    let job_handle = job.clone();
    std::thread::spawn(move || {
        job_handle.stage("pairing");
        let result = pair_device(
            &app_handle,
            &udid,
            &job_handle,
            connection.as_deref(),
        );
        match result {
            Ok(()) => {
                job_handle.log("配对就绪，正在保存配对文件…", "system");
                let backup =
                    match backup_pair_record(&app_handle, &udid, None, Some(&job_handle)) {
                        Ok(record) => {
                            job_handle.log(
                                &format!("配对文件已保存：{}", record.file_name),
                                "system",
                            );
                            Some(BackupInfo {
                                ok: true,
                                file_name: Some(record.file_name),
                                error: None,
                            })
                        }
                        Err(error) => {
                            job_handle.log(
                                &format!("配对就绪，但保存配对文件失败：{error}"),
                                "stderr",
                            );
                            Some(BackupInfo {
                                ok: false,
                                file_name: None,
                                error: Some(error),
                            })
                        }
                    };
                job_handle.finish(
                    if job_handle.is_canceled() {
                        "canceled"
                    } else {
                        "success"
                    },
                    None,
                    Some(JobResult {
                        output_path: None,
                        output_size: None,
                        duration_ms: None,
                        installed: None,
                        backup,
                        udid: Some(udid),
                        transport: None,
                        wifi_confirmed: None,

                        ipa_path: None,
                    }),
                );
            }
            Err(error) => {
                job_handle.finish(
                    if job_handle.is_canceled() {
                        "canceled"
                    } else {
                        "failed"
                    },
                    Some(message_of(error)),
                    None,
                );
            }
        }
        app_handle.state::<JobManager>().release(&job_handle);
    });
    Ok(snapshot)
}

pub fn start_wifi_operation(
    app: &AppHandle,
    udid: String,
    connection: Option<String>,
) -> Result<JobState, String> {
    let manager = app.state::<JobManager>();
    let job = manager.start(app, "wifi")?;
    let snapshot = job.snapshot();
    let app_handle = app.clone();
    let job_handle = job.clone();
    std::thread::spawn(move || {
        let result = enable_wifi_connections(
            &app_handle,
            &udid,
            &job_handle,
            connection.as_deref(),
        );
        match result {
            Ok(outcome) => {
                let confirmed = outcome != WifiOutcome::Unconfirmed;
                match outcome {
                    WifiOutcome::AlreadyEnabled => job_handle.log(
                        "无线连接本来就是开启状态，无需重复设置。",
                        "system",
                    ),
                    WifiOutcome::Enabled => job_handle.log(
                        "已开启。断开数据线后，设备会通过同一 Wi-Fi 出现在设备列表中。",
                        "system",
                    ),
                    WifiOutcome::Unconfirmed => job_handle.log(
                        "无线设置已提交，但设备未回读确认。请拔线后刷新设备列表验证。",
                        "system",
                    ),
                }
                job_handle.finish(
                    if job_handle.is_canceled() {
                        "canceled"
                    } else {
                        "success"
                    },
                    None,
                    Some(JobResult {
                        output_path: None,
                        output_size: None,
                        duration_ms: None,
                        installed: None,
                        backup: None,
                        udid: Some(udid),
                        transport: None,
                        wifi_confirmed: Some(confirmed),

                        ipa_path: None,
                    }),
                );
            }
            Err(error) => {
                job_handle.finish(
                    if job_handle.is_canceled() {
                        "canceled"
                    } else {
                        "failed"
                    },
                    Some(message_of(error)),
                    None,
                );
            }
        }
        app_handle.state::<JobManager>().release(&job_handle);
    });
    Ok(snapshot)
}

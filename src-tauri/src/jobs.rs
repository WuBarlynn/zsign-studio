use serde::Serialize;
use serde_json::json;
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter};

use crate::exec::now_ms;

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InstalledInfo {
    pub ok: bool,
    pub transport: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupInfo {
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub file_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct JobResult {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub output_path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub output_size: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub duration_ms: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub installed: Option<InstalledInfo>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub backup: Option<BackupInfo>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub udid: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub transport: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct JobState {
    pub job_id: String,
    pub kind: String,
    pub status: String,
    pub stage: String,
    pub started_at: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub finished_at: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub transport: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub result: Option<JobResult>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct JobLogLine {
    pub job_id: String,
    pub line: String,
    pub stream: String,
}

pub struct Job {
    pub id: String,
    pub kind: String,
    app: AppHandle,
    state: Mutex<JobState>,
    cancel: Arc<AtomicBool>,
    lines: Mutex<Vec<String>>,
}

impl Job {
    fn emit_state(&self) {
        let snapshot = self.snapshot();
        let _ = self.app.emit(
            "studio:job-event",
            json!({
                "type": "state",
                "jobId": self.id,
                "state": snapshot
            }),
        );
    }

    pub fn snapshot(&self) -> JobState {
        self.state.lock().unwrap().clone()
    }

    pub fn cancel_flag(&self) -> Arc<AtomicBool> {
        self.cancel.clone()
    }

    pub fn is_canceled(&self) -> bool {
        self.cancel.load(Ordering::SeqCst)
    }

    pub fn log(&self, line: &str, stream: &str) {
        let clean = line.replace('\r', "");
        if clean.trim().is_empty() {
            return;
        }
        {
            let mut lines = self.lines.lock().unwrap();
            lines.push(clean.clone());
            if lines.len() > 4000 {
                let excess = lines.len() - 4000;
                lines.drain(0..excess);
            }
        }
        let _ = self.app.emit(
            "studio:job-event",
            json!({
                "type": "log",
                "jobId": self.id,
                "line": {
                    "jobId": self.id,
                    "line": clean,
                    "stream": stream
                }
            }),
        );
    }

    pub fn log_text(&self) -> String {
        self.lines.lock().unwrap().join("\n")
    }

    pub fn stage(&self, stage: &str) {
        {
            let mut state = self.state.lock().unwrap();
            if state.stage == stage || state.status != "running" {
                return;
            }
            state.stage = stage.to_string();
        }
        self.emit_state();
    }

    pub fn set_transport(&self, transport: &str) {
        {
            let mut state = self.state.lock().unwrap();
            state.transport = Some(transport.to_string());
        }
        self.emit_state();
    }

    pub fn finish(&self, status: &str, error: Option<String>, result: Option<JobResult>) {
        {
            let mut state = self.state.lock().unwrap();
            if state.status != "running" {
                return;
            }
            state.status = status.to_string();
            state.finished_at = Some(now_ms());
            if error.is_some() {
                state.error = error;
            }
            if result.is_some() {
                state.result = result;
            }
        }
        self.emit_state();
    }
}

pub struct JobManager {
    jobs: Mutex<HashMap<String, Arc<Job>>>,
    active: Mutex<Option<Arc<Job>>>,
}

impl Default for JobManager {
    fn default() -> Self {
        Self {
            jobs: Mutex::new(HashMap::new()),
            active: Mutex::new(None),
        }
    }
}

impl JobManager {
    pub fn start(&self, app: &AppHandle, kind: &str) -> Result<Arc<Job>, String> {
        {
            let active = self.active.lock().unwrap();
            if let Some(job) = active.as_ref() {
                if job.snapshot().status == "running" {
                    return Err("已有任务正在进行，请等待完成或先取消。".to_string());
                }
            }
        }
        let job = Arc::new(Job {
            id: uuid::Uuid::new_v4().to_string(),
            kind: kind.to_string(),
            app: app.clone(),
            state: Mutex::new(JobState {
                job_id: String::new(),
                kind: kind.to_string(),
                status: "running".to_string(),
                stage: "preparing".to_string(),
                started_at: now_ms(),
                finished_at: None,
                error: None,
                transport: None,
                result: None,
            }),
            cancel: Arc::new(AtomicBool::new(false)),
            lines: Mutex::new(Vec::new()),
        });
        // The job id is generated after the struct literal; patch it in.
        {
            let mut state = job.state.lock().unwrap();
            state.job_id = job.id.clone();
        }
        {
            let mut jobs = self.jobs.lock().unwrap();
            jobs.insert(job.id.clone(), job.clone());
        }
        {
            let mut active = self.active.lock().unwrap();
            *active = Some(job.clone());
        }
        let snapshot = job.snapshot();
        let _ = app.emit(
            "studio:job-event",
            json!({
                "type": "state",
                "jobId": job.id,
                "state": snapshot
            }),
        );
        Ok(job)
    }

    pub fn get(&self, id: &str) -> Option<Arc<Job>> {
        self.jobs.lock().unwrap().get(id).cloned()
    }

    pub fn active(&self) -> Option<Arc<Job>> {
        self.active
            .lock()
            .unwrap()
            .as_ref()
            .filter(|job| job.snapshot().status == "running")
            .cloned()
    }

    pub fn cancel(&self, id: &str) -> bool {
        if let Some(job) = self.get(id) {
            job.cancel.store(true, Ordering::SeqCst);
            true
        } else {
            false
        }
    }

    pub fn release(&self, job: &Arc<Job>) {
        {
            let mut active = self.active.lock().unwrap();
            if active.as_ref().map(|item| item.id == job.id).unwrap_or(false) {
                *active = None;
            }
        }
        let mut jobs = self.jobs.lock().unwrap();
        if jobs.len() > 30 {
            let ids: Vec<String> = jobs
                .values()
                .filter(|item| item.snapshot().status != "running")
                .map(|item| item.id.clone())
                .take(jobs.len().saturating_sub(20))
                .collect();
            for id in ids {
                jobs.remove(&id);
            }
        }
    }
}

pub fn report_job_failure(job: &Arc<Job>, message: &str) {
    job.finish(
        if job.is_canceled() { "canceled" } else { "failed" },
        Some(message.to_string()),
        None,
    );
}

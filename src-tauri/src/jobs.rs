use serde::Serialize;
use serde_json::json;
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Emitter};

use crate::backend::InstallAttemptInfo;
use crate::exec::now_ms;

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InstalledInfo {
    pub ok: bool,
    pub transport: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub kind: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub attempts: Vec<InstallAttemptInfo>,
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
    /// Source package of a standalone install, used to match a retained artifact.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ipa_path: Option<String>,
    /// WiFi operation confirmed by reading the state back from the device.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub wifi_confirmed: Option<bool>,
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
    pub seq: u64,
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
    lines: Mutex<Vec<JobLogLine>>,
    pending: Mutex<Vec<JobLogLine>>,
    closed: AtomicBool,
    seq: AtomicU64,
}

fn blocks_new_job(status: &str) -> bool {
    status == "running" || status == "canceling"
}

/// Bounds the per-job log buffer so a chatty tool cannot grow memory without limit.
const MAX_LOG_LINES: usize = 4000;

fn push_log_line(lines: &mut Vec<JobLogLine>, entry: JobLogLine) {
    lines.push(entry);
    if lines.len() > MAX_LOG_LINES {
        let excess = lines.len() - MAX_LOG_LINES;
        lines.drain(0..excess);
    }
}

impl Job {
    fn emit_state(&self) {
        let (seq, snapshot) = {
            let mut state = self.state.lock().unwrap();
            let seq = self.seq.fetch_add(1, Ordering::SeqCst) + 1;
            state.seq = seq;
            (seq, state.clone())
        };
        let _ = self.app.emit(
            "studio:job-event",
            json!({
                "type": "state",
                "jobId": self.id,
                "seq": seq,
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
        let entry = JobLogLine {
            job_id: self.id.clone(),
            line: clean,
            stream: stream.to_string(),
        };
        {
            let mut lines = self.lines.lock().unwrap();
            push_log_line(&mut lines, entry.clone());
        }
        // Batched by the flusher thread so chatty tools cannot flood the webview.
        self.pending.lock().unwrap().push(entry);
    }

    /// Emits buffered lines as one event. Returns true once the job is closed
    /// and nothing remains, which lets its flusher thread exit.
    fn flush_logs(&self) -> bool {
        let batch: Vec<JobLogLine> = {
            let mut pending = self.pending.lock().unwrap();
            if pending.is_empty() {
                return self.closed.load(Ordering::SeqCst);
            }
            pending.drain(..).collect()
        };
        let seq = self.seq.fetch_add(1, Ordering::SeqCst) + 1;
        let _ = self.app.emit(
            "studio:job-event",
            json!({
                "type": "logs",
                "jobId": self.id,
                "seq": seq,
                "lines": batch
            }),
        );
        self.closed.load(Ordering::SeqCst) && self.pending.lock().unwrap().is_empty()
    }

    pub fn log_text(&self) -> String {
        self.lines
            .lock()
            .unwrap()
            .iter()
            .map(|entry| entry.line.as_str())
            .collect::<Vec<_>>()
            .join("\n")
    }

    pub fn logs(&self) -> Vec<JobLogLine> {
        self.lines.lock().unwrap().clone()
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
            if state.status != "running" {
                return;
            }
            state.transport = Some(transport.to_string());
        }
        self.emit_state();
    }

    pub fn request_cancel(&self) {
        {
            let mut state = self.state.lock().unwrap();
            if state.status != "running" {
                return;
            }
            state.status = "canceling".to_string();
        }
        self.cancel.store(true, Ordering::SeqCst);
        self.emit_state();
    }

    pub fn finish(&self, status: &str, error: Option<String>, result: Option<JobResult>) {
        {
            let mut state = self.state.lock().unwrap();
            if !blocks_new_job(&state.status) {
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
        self.closed.store(true, Ordering::SeqCst);
        // Flush the tail before the terminal state so its logs are not lost.
        self.flush_logs();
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
        // Check and register inside one critical section so two submissions cannot both pass.
        let mut active = self.active.lock().unwrap();
        if let Some(job) = active.as_ref() {
            if blocks_new_job(&job.snapshot().status) {
                return Err("已有任务正在进行，请等待完成或先取消。".to_string());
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
                seq: 0,
            }),
            cancel: Arc::new(AtomicBool::new(false)),
            lines: Mutex::new(Vec::new()),
            pending: Mutex::new(Vec::new()),
            closed: AtomicBool::new(false),
            seq: AtomicU64::new(0),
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
        *active = Some(job.clone());
        drop(active);
        job.emit_state();
        // One lightweight flusher per job; it exits as soon as the job closes.
        let weak = Arc::downgrade(&job);
        std::thread::spawn(move || loop {
            std::thread::sleep(Duration::from_millis(120));
            let Some(job) = weak.upgrade() else {
                break;
            };
            if job.flush_logs() {
                break;
            }
        });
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
            .filter(|job| blocks_new_job(&job.snapshot().status))
            .cloned()
    }

    pub fn cancel(&self, id: &str) -> bool {
        if let Some(job) = self.get(id) {
            if blocks_new_job(&job.snapshot().status) {
                job.request_cancel();
                return true;
            }
        }
        false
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

#[cfg(test)]
mod tests {
    use super::{
        blocks_new_job, push_log_line, InstalledInfo, JobLogLine, JobResult, JobState,
        MAX_LOG_LINES,
    };

    #[test]
    fn keeps_only_the_newest_log_lines() {
        let mut lines = Vec::new();
        for index in 0..(MAX_LOG_LINES + 25) {
            push_log_line(
                &mut lines,
                JobLogLine {
                    job_id: "job-1".to_string(),
                    line: format!("line {index}"),
                    stream: "stdout".to_string(),
                },
            );
        }
        assert_eq!(lines.len(), MAX_LOG_LINES);
        assert_eq!(lines[0].line, "line 25");
        assert_eq!(
            lines[MAX_LOG_LINES - 1].line,
            format!("line {}", MAX_LOG_LINES + 24)
        );
    }

    #[test]
    fn blocks_new_jobs_while_running_or_canceling() {
        assert!(blocks_new_job("running"));
        assert!(blocks_new_job("canceling"));
        assert!(!blocks_new_job("success"));
        assert!(!blocks_new_job("failed"));
        assert!(!blocks_new_job("canceled"));
    }

    #[test]
    fn serializes_sequence_and_stage_results() {
        let state = JobState {
            job_id: "job-1".to_string(),
            kind: "sign".to_string(),
            status: "success".to_string(),
            stage: "packaging".to_string(),
            started_at: 1,
            finished_at: Some(2),
            error: None,
            transport: None,
            result: Some(JobResult {
                output_path: Some("/tmp/App-signed.ipa".to_string()),
                installed: Some(InstalledInfo {
                    ok: false,
                    transport: "USB".to_string(),
                    error: Some("device disconnected".to_string()),
                    kind: Some("disconnected".to_string()),
                    attempts: vec![],
                }),
                ..Default::default()
            }),
            seq: 7,
        };
        let value = serde_json::to_value(&state).expect("job state serializes");
        assert_eq!(value["seq"], 7);
        assert_eq!(value["result"]["installed"]["ok"], false);
        assert_eq!(value["result"]["outputPath"], "/tmp/App-signed.ipa");
    }
}

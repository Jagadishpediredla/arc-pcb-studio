//! Background ECAD job registry and frontend progress event dispatcher.

use chrono::Utc;
use dashmap::DashMap;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter};
use uuid::Uuid;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EcadJobStatus {
    pub job_id: String,
    pub kind: String,
    pub target_path: String,
    pub revision: String,
    pub status: String, // "queued" | "running" | "succeeded" | "failed"
    pub progress: u8,
    pub started_at: String,
    pub finished_at: Option<String>,
    pub artifact_paths: Vec<String>,
    pub error: Option<String>,
}

pub fn create_job(
    jobs: &DashMap<String, EcadJobStatus>,
    app: &AppHandle,
    kind: &str,
    target_path: &str,
    revision: &str,
) -> EcadJobStatus {
    let job = EcadJobStatus {
        job_id: Uuid::new_v4().to_string(),
        kind: kind.to_string(),
        target_path: target_path.to_string(),
        revision: revision.to_string(),
        status: "running".to_string(),
        progress: 10,
        started_at: Utc::now().to_rfc3339(),
        finished_at: None,
        artifact_paths: Vec::new(),
        error: None,
    };
    jobs.insert(job.job_id.clone(), job.clone());
    let _ = app.emit("ecad-job-updated", &job);
    job
}

pub fn complete_job_ok(
    jobs: &DashMap<String, EcadJobStatus>,
    app: &AppHandle,
    job_id: &str,
    artifact_paths: Vec<String>,
) -> Option<EcadJobStatus> {
    let mut updated = None;
    if let Some(mut entry) = jobs.get_mut(job_id) {
        entry.status = "succeeded".to_string();
        entry.progress = 100;
        entry.finished_at = Some(Utc::now().to_rfc3339());
        entry.artifact_paths = artifact_paths;
        updated = Some(entry.clone());
    }
    if let Some(ref j) = updated {
        let _ = app.emit("ecad-job-updated", j);
    }
    updated
}

pub fn complete_job_err(
    jobs: &DashMap<String, EcadJobStatus>,
    app: &AppHandle,
    job_id: &str,
    err: String,
) -> Option<EcadJobStatus> {
    let mut updated = None;
    if let Some(mut entry) = jobs.get_mut(job_id) {
        entry.status = "failed".to_string();
        entry.progress = 100;
        entry.finished_at = Some(Utc::now().to_rfc3339());
        entry.error = Some(err);
        updated = Some(entry.clone());
    }
    if let Some(ref j) = updated {
        let _ = app.emit("ecad-job-updated", j);
    }
    updated
}

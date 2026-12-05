//! Internal End-to-End Auto Layout Pipeline Profiler & Cross-Stage 3D Pre-Warmer.
//!
//! Records fine-grained sub-function timings across all 8 stages (including parallel
//! background spans) to `<project_root>/.arc_auto_layout_profile.json` and merges
//! Stage 8 backend + UI stall telemetry for deterministic bottleneck analysis.
//! Zero user-facing UI noise; pure internal diagnostics + cross-stage pre-warming.

use serde::Serialize;
use serde_json::Value;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Instant, SystemTime, UNIX_EPOCH};

#[derive(Debug, Clone, Serialize)]
pub struct PipelineSpan {
    pub stage: u8,
    pub name: String,
    pub engine: String,
    pub start_ms: u64,
    pub end_ms: u64,
    pub duration_ms: u64,
    pub parallel: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct PipelineProfileReport {
    pub started_at_epoch_ms: u64,
    pub total_backend_ms: u64,
    pub board_width_mm: f64,
    pub board_height_mm: f64,
    pub parts_count: usize,
    pub nets_count: usize,
    pub eco_retries: u32,
    pub engine_totals_ms: HashMap<String, u64>,
    pub stage_totals_ms: HashMap<String, u64>,
    pub spans: Vec<PipelineSpan>,
}

struct ActiveSession {
    project_root: PathBuf,
    started_at: Instant,
    started_at_epoch_ms: u64,
    spans: Mutex<Vec<PipelineSpan>>,
}

static ACTIVE_SESSION: OnceLock<Mutex<Option<Arc<ActiveSession>>>> = OnceLock::new();
static PIPELINE_RUNNING: AtomicBool = AtomicBool::new(false);

/// Returns true while the backend auto-layout pipeline (Stages 1..7) is actively mutating the PCB.
pub fn is_pipeline_running() -> bool {
    PIPELINE_RUNNING.load(Ordering::Acquire)
}

fn session_lock() -> &'static Mutex<Option<Arc<ActiveSession>>> {
    ACTIVE_SESSION.get_or_init(|| Mutex::new(None))
}

fn now_epoch_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// Starts a fresh profiling session for an Auto Layout run.
pub fn begin_session(project_root: &Path) {
    PIPELINE_RUNNING.store(true, Ordering::Release);
    let sess = Arc::new(ActiveSession {
        project_root: project_root.to_path_buf(),
        started_at: Instant::now(),
        started_at_epoch_ms: now_epoch_ms(),
        spans: Mutex::new(Vec::with_capacity(128)),
    });
    if let Ok(mut guard) = session_lock().lock() {
        *guard = Some(sess);
    }
    // Remove stale stage8 backend file from earlier run so reports never mix runs.
    let _ = std::fs::remove_file(project_root.join(".arc_auto_layout_stage8_backend.json"));
}

/// Records a completed span measured from `start_instant` to now.
pub fn record_span(
    stage: u8,
    name: &str,
    engine: &str,
    parallel: bool,
    start_instant: Instant,
    detail: Option<String>,
) {
    let sess_opt = session_lock().lock().ok().and_then(|g| g.clone());
    let Some(sess) = sess_opt else { return };
    let now = Instant::now();
    let start_ms = start_instant.saturating_duration_since(sess.started_at).as_millis() as u64;
    let end_ms = now.saturating_duration_since(sess.started_at).as_millis() as u64;
    let duration_ms = now.saturating_duration_since(start_instant).as_millis() as u64;
    if let Ok(mut spans) = sess.spans.lock() {
        spans.push(PipelineSpan {
            stage,
            name: name.to_string(),
            engine: engine.to_string(),
            start_ms,
            end_ms,
            duration_ms,
            parallel,
            detail,
        });
    };
}

/// Records a sub-span with explicit millisecond duration (e.g., from Python worker or sub-timers).
#[allow(dead_code)]
pub fn record_sub_duration(
    stage: u8,
    name: &str,
    engine: &str,
    parallel: bool,
    duration_ms: u64,
    detail: Option<String>,
) {
    let sess_opt = session_lock().lock().ok().and_then(|g| g.clone());
    let Some(sess) = sess_opt else { return };
    let end_ms = sess.started_at.elapsed().as_millis() as u64;
    let start_ms = end_ms.saturating_sub(duration_ms);
    if let Ok(mut spans) = sess.spans.lock() {
        spans.push(PipelineSpan {
            stage,
            name: name.to_string(),
            engine: engine.to_string(),
            start_ms,
            end_ms,
            duration_ms,
            parallel,
            detail,
        });
    };
}

/// Persists `<project_root>/.arc_auto_layout_profile.json` at the end of Stage 7.
/// Keeps the session alive so Stage 8 backend commands (`render_pcb_3d`, `render_pcb_2d`)
/// can append their exact sub-spans too!
pub fn flush_backend_profile(
    total_backend_ms: u64,
    board_width_mm: f64,
    board_height_mm: f64,
    parts_count: usize,
    nets_count: usize,
    eco_retries: u32,
) {
    PIPELINE_RUNNING.store(false, Ordering::Release);
    let sess_opt = session_lock().lock().ok().and_then(|g| g.clone());
    let Some(sess) = sess_opt else { return };
    let spans = sess
        .spans
        .lock()
        .map(|s| s.clone())
        .unwrap_or_default();

    let mut engine_totals_ms: HashMap<String, u64> = HashMap::new();
    let mut stage_totals_ms: HashMap<String, u64> = HashMap::new();
    for sp in &spans {
        if !sp.parallel {
            *engine_totals_ms.entry(sp.engine.clone()).or_insert(0) += sp.duration_ms;
            *stage_totals_ms.entry(format!("stage_{}", sp.stage)).or_insert(0) += sp.duration_ms;
        }
    }

    let report = PipelineProfileReport {
        started_at_epoch_ms: sess.started_at_epoch_ms,
        total_backend_ms,
        board_width_mm,
        board_height_mm,
        parts_count,
        nets_count,
        eco_retries,
        engine_totals_ms,
        stage_totals_ms,
        spans,
    };
    if let Ok(json_str) = serde_json::to_string_pretty(&report) {
        let _ = std::fs::write(sess.project_root.join(".arc_auto_layout_profile.json"), json_str);
    }
}

/// Flushes Stage 8 backend spans (3D GLB render, 2D SVG render, prewarm wait) into
/// `<project_root>/.arc_auto_layout_stage8_backend.json`.
pub fn flush_stage8_spans() {
    let sess_opt = session_lock().lock().ok().and_then(|g| g.clone());
    let Some(sess) = sess_opt else { return };
    let stage8_spans: Vec<PipelineSpan> = sess
        .spans
        .lock()
        .map(|s| s.iter().filter(|sp| sp.stage == 8 || sp.parallel).cloned().collect())
        .unwrap_or_default();
    if let Ok(json_str) = serde_json::to_string_pretty(&serde_json::json!({
        "session_started_at_epoch_ms": sess.started_at_epoch_ms,
        "elapsed_since_pipeline_start_ms": sess.started_at.elapsed().as_millis() as u64,
        "spans": stage8_spans,
    })) {
        let _ = std::fs::write(
            sess.project_root.join(".arc_auto_layout_stage8_backend.json"),
            json_str,
        );
    }
}

/// Persists frontend click-to-completion Stage 8 & UI freeze/stall telemetry.
#[tauri::command]
pub async fn ecad_write_auto_layout_ui_profile(
    project_root: String,
    report: Value,
) -> Result<(), String> {
    let root = PathBuf::from(&project_root);
    if !root.is_dir() {
        return Err(format!("Project root not found: {project_root}"));
    }
    flush_stage8_spans();
    let out_path = root.join(".arc_auto_layout_ui_profile.json");
    let text = serde_json::to_string_pretty(&report).map_err(|e| e.to_string())?;
    std::fs::write(&out_path, text).map_err(|e| format!("Failed writing UI profile: {e}"))?;
    Ok(())
}

/// Persists 3D move-and-incremental-route end-to-end timing telemetry & UI stall breakdown
/// to `<project_root>/.arc_move_route_profile.json` (latest + rolling history of last 25 moves).
#[tauri::command]
pub async fn ecad_write_move_route_profile(
    project_root: String,
    report: Value,
) -> Result<(), String> {
    let root = PathBuf::from(&project_root);
    if !root.is_dir() {
        return Err(format!("Project root not found: {project_root}"));
    }
    let out_path = root.join(".arc_move_route_profile.json");
    let mut history: Vec<Value> = if let Ok(raw) = std::fs::read_to_string(&out_path) {
        serde_json::from_str::<Value>(&raw)
            .ok()
            .and_then(|v| v.get("history").and_then(|h| h.as_array()).cloned())
            .unwrap_or_default()
    } else {
        Vec::new()
    };
    history.insert(0, report.clone());
    if history.len() > 25 {
        history.truncate(25);
    }
    let payload = serde_json::json!({
        "latest": report,
        "history": history,
    });
    let text = serde_json::to_string_pretty(&payload).map_err(|e| e.to_string())?;
    std::fs::write(&out_path, text).map_err(|e| format!("Failed writing move-route profile: {e}"))?;
    Ok(())
}

// ---------------------------------------------------------------------------
// Cross-Stage 1 -> Stage 8 Parallel 3D Model Pre-Warmer
// ---------------------------------------------------------------------------

struct PrewarmState {
    pcb_key: String,
    completed: bool,
    completed_at: Option<Instant>,
    notify: Arc<tokio::sync::Notify>,
}

static PREWARM_STATE: OnceLock<Mutex<Option<Arc<Mutex<PrewarmState>>>>> = OnceLock::new();

fn prewarm_slot() -> &'static Mutex<Option<Arc<Mutex<PrewarmState>>>> {
    PREWARM_STATE.get_or_init(|| Mutex::new(None))
}

fn canonical_pcb_key(pcb_path: &Path) -> String {
    pcb_path
        .canonicalize()
        .unwrap_or_else(|_| pcb_path.to_path_buf())
        .to_string_lossy()
        .to_ascii_lowercase()
}

/// Immediately after Stage 1 syncs footprints to `.kicad_pcb`, snapshots the PCB file and
/// spawns a background async task that hydrates missing 3D STEP/WRL models from CDN AND
/// pre-builds per-model `.glb` assets into `~/.arc/cache/ecad/model_glb_v1/` while
/// Stages 2–7 execute in parallel!
pub fn start_stage8_3d_prewarm(pcb_path: &Path) {
    let Ok(raw_snapshot) = std::fs::read_to_string(pcb_path) else {
        return;
    };
    let pcb_key = canonical_pcb_key(pcb_path);
    let pcb_dir = pcb_path.parent().map(|p| p.to_path_buf());
    let cli_path = std::env::var("KICAD_CLI_PATH").ok().or_else(|| {
        super::install::detect_kicad_installations()
            .first()
            .map(|k| k.kicad_cli_path.clone())
    });

    let notify = Arc::new(tokio::sync::Notify::new());
    let state = Arc::new(Mutex::new(PrewarmState {
        pcb_key: pcb_key.clone(),
        completed: false,
        completed_at: None,
        notify: Arc::clone(&notify),
    }));
    if let Ok(mut guard) = prewarm_slot().lock() {
        *guard = Some(Arc::clone(&state));
    }

    let state_bg = Arc::clone(&state);
    let _ = std::thread::Builder::new()
        .name("ecad-stage8-3d-prewarm".into())
        .spawn(move || {
            let t_all = Instant::now();
            // Write snapshot to an isolated temp file so Stages 2-7 never race with reads.
            let tmp_snap = std::env::temp_dir().join(format!(
                "arc_3d_prewarm_{}_{}.kicad_pcb",
                std::process::id(),
                now_epoch_ms()
            ));
            if std::fs::write(&tmp_snap, &raw_snapshot).is_err() {
                if let Ok(mut st) = state_bg.lock() {
                    st.completed = true;
                    st.completed_at = Some(Instant::now());
                    st.notify.notify_waiters();
                }
                return;
            }

            let rt = tokio::runtime::Builder::new_current_thread()
                .enable_all()
                .build();
            if let Ok(rt) = rt {
                rt.block_on(async {
                    let t_cdn = Instant::now();
                    let cdn_out = super::cdn_libs::hydrate_board_3d_models_from_cdn(&tmp_snap).await;
                    record_span(
                        8,
                        "prewarm_3d_cdn_hydrate",
                        "bg_prewarm",
                        true,
                        t_cdn,
                        Some(format!(
                            "req={} cached={} fetched={} timeout={}",
                            cdn_out.requested, cdn_out.cached_already, cdn_out.fetched_now, cdn_out.timed_out
                        )),
                    );

                    if let Some(ref cli) = cli_path {
                        let t_models = Instant::now();
                        if let Ok(ast) = crate::pcb::sexpr::parse_sexpr(&raw_snapshot) {
                            let instances = super::render_glb_models::extract_footprint_instances(
                                &ast,
                                pcb_dir.as_deref(),
                            );
                            let built = super::render_glb_models::load_or_build_model_assets(cli, &instances).await;
                            let cnt = built.as_ref().map(|m| m.len()).unwrap_or(0);
                            record_span(
                                8,
                                "prewarm_3d_model_glb_cache",
                                "bg_prewarm",
                                true,
                                t_models,
                                Some(format!("instances={} unique_models={}", instances.len(), cnt)),
                            );
                        }
                    }
                });
            }

            let _ = std::fs::remove_file(&tmp_snap);
            record_span(
                8,
                "stage8_3d_prewarm_total",
                "bg_prewarm",
                true,
                t_all,
                None,
            );
            if let Ok(mut st) = state_bg.lock() {
                st.completed = true;
                st.completed_at = Some(Instant::now());
                st.notify.notify_waiters();
            };
        });
}

/// Called by Stage 8 (`render_pcb_glb_with_options`).
/// Returns `true` if the Stage 1 background pre-warmer already hydrated 3D models for this PCB
/// (waiting briefly if it's still finishing), so Stage 8 skips duplicate CDN hydration!
pub async fn await_stage8_3d_prewarm_if_active(pcb_path: &Path) -> bool {
    let key = canonical_pcb_key(pcb_path);
    let state_opt = prewarm_slot().lock().ok().and_then(|g| g.clone());
    let Some(state) = state_opt else {
        return false;
    };

    let (matches, already_done, fresh, notify) = {
        let Ok(st) = state.lock() else { return false };
        let matches = st.pcb_key == key;
        let fresh = st
            .completed_at
            .map(|t| t.elapsed().as_secs() <= 900)
            .unwrap_or(false);
        (matches, st.completed, fresh, Arc::clone(&st.notify))
    };

    if !matches {
        return false;
    }
    if already_done {
        return fresh;
    }

    let t_wait = Instant::now();
    let _ = tokio::time::timeout(std::time::Duration::from_secs(15), notify.notified()).await;
    record_span(
        8,
        "await_bg_3d_prewarm",
        "bg_prewarm",
        false,
        t_wait,
        None,
    );
    state.lock().map(|st| st.completed).unwrap_or(false)
}

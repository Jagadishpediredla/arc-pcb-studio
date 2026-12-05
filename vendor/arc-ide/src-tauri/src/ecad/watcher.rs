//! Debounced file watcher for open KiCad project files (`.kicad_pro`, `.kicad_sch`, `.kicad_pcb`, `kicad.json`).
//!
//! Uses trailing-edge debounce (150 ms quiet window, 600 ms max coalesce cap), per-directory
//! `SyncHashRegistry` locking, and SHA-256 content dedup so:
//! - Agent `edit_file` hooks and OS watcher events NEVER race or double-compile.
//! - Self-emitted `.kicad_sch` / UUID-backfill writes NEVER trigger ping-pong loops or duplicate UI refreshes.
//! - Manual edits to `kicad.json` (Monaco / external editors) lint & compile automatically off the main thread
//!   and emit `"kicad-json-synced"`, while only emitting `"ecad-project-changed"` when `.kicad_sch`/`.kicad_pcb`
//!   artifacts actually changed.

use super::install::{detect_kicad_installations, KiCadInstallation};
use super::kicad_json::{compiler, decompiler, schema, SyncHashRegistry};
use super::ActiveProjectWatcher;
use notify::{Event, EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};
use tokio::sync::{mpsc, Mutex};

const DEBOUNCE_QUIET_MS: u64 = 150;
const DEBOUNCE_MAX_WAIT_MS: u64 = 600;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EcadProjectChangedEvent {
    pub project_root: String,
    pub changed_files: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct KicadJsonSyncedEvent {
    pub project_root: String,
    pub json_path: String,
    pub status: String,
    pub error_count: usize,
    pub warning_count: usize,
    pub elapsed_ms: u64,
    pub compiled_files: Vec<String>,
}

fn is_kicad_tracked_file(path: &Path) -> bool {
    let s = path.to_string_lossy().to_lowercase();
    let name = path.file_name().and_then(|name| name.to_str()).unwrap_or_default();
    if s.contains("-backups")
        || s.contains('~')
        || s.ends_with(".lck")
        || name.starts_with(".arc-plan-")
        || name.starts_with(".arc-draft-")
    {
        return false;
    }
    schema::is_kicad_json_file(path)
        || matches!(
            path.extension().and_then(|e| e.to_str()),
            Some("kicad_pro") | Some("kicad_sch") | Some("kicad_pcb") | Some("sch") | Some("pcb")
        )
        || matches!(name, "sym-lib-table" | "fp-lib-table")
}

async fn resolve_watcher_lib_dirs(
    cached_install: &Arc<Mutex<Option<KiCadInstallation>>>,
) -> (Option<PathBuf>, Option<PathBuf>) {
    if let Some(inst) = cached_install.lock().await.clone() {
        return (
            inst.symbols_dir.map(PathBuf::from),
            inst.footprints_dir.map(PathBuf::from),
        );
    }
    let installs = tokio::task::spawn_blocking(detect_kicad_installations)
        .await
        .unwrap_or_default();
    if let Some(first) = installs.into_iter().next() {
        let dirs = (
            first.symbols_dir.clone().map(PathBuf::from),
            first.footprints_dir.clone().map(PathBuf::from),
        );
        *cached_install.lock().await = Some(first);
        return dirs;
    }
    (None, None)
}

/// Processes a coalesced batch of filesystem events.
/// Returns the subset of files that represent real, non-self-emitted KiCad artifact updates
/// worthy of triggering a frontend canvas refresh (`ecad-project-changed`).
async fn handle_bidirectional_sync(
    app: &AppHandle,
    files: &[String],
    project_root: &str,
    sync_registry: &Arc<SyncHashRegistry>,
    cached_install: &Arc<Mutex<Option<KiCadInstallation>>>,
) -> Vec<String> {
    let mut external_sch: Option<PathBuf> = None;
    let mut external_json: Option<PathBuf> = None;
    let mut renderable_changes: Vec<String> = Vec::new();

    for raw in files {
        let p = Path::new(raw);
        let is_json = schema::is_kicad_json_file(p);
        let ext = p.extension().and_then(|e| e.to_str()).unwrap_or("");

        // File removed: still notify UI if it was a KiCad artifact
        if !p.is_file() {
            if !is_json {
                renderable_changes.push(raw.clone());
            }
            continue;
        }

        // Skip self-emitted writes (already recorded in SyncHashRegistry by hook/compiler/decompiler)
        if sync_registry.matches_current_disk(p) {
            continue;
        }

        if is_json {
            external_json = Some(p.to_path_buf());
        } else {
            renderable_changes.push(raw.clone());
            if ext == "kicad_sch" {
                external_sch = Some(p.to_path_buf());
            }
        }
    }

    // 1. External `.kicad_sch` edit (e.g. user saved in KiCad GUI) -> reverse-sync to `kicad.json`
    if let Some(sch_path) = external_sch {
        let root_dir = PathBuf::from(project_root);
        let reg = sync_registry.clone();
        let _ = tokio::task::spawn_blocking(move || {
            let root_sch = crate::ecad::project::discover_project(&root_dir)
                .ok()
                .and_then(|info| info.root_sch_path.map(PathBuf::from))
                .unwrap_or(sch_path);
            let json_path = schema::resolve_kicad_json_path(&root_sch);
            let _ = decompiler::decompile_schematic_to_kicad_json(&root_sch, &json_path, &reg);
        })
        .await;
        return renderable_changes;
    }

    // 2. External manual edit to `kicad.json` (Monaco / external IDE) -> locked lint + forward compile
    if let Some(json_path) = external_json {
        let (sym_dir, fp_dir) = resolve_watcher_lib_dirs(cached_install).await;
        let reg = sync_registry.clone();
        let sync_outcome = tokio::task::spawn_blocking(move || {
            compiler::lint_and_compile_if_changed(
                &json_path,
                sym_dir.as_deref(),
                fp_dir.as_deref(),
                &reg,
            )
        })
        .await
        .ok()
        .and_then(Result::ok)
        .flatten();

        if let Some(res) = sync_outcome {
            let _ = app.emit(
                "kicad-json-synced",
                KicadJsonSyncedEvent {
                    project_root: project_root.to_string(),
                    json_path: res.json_path.clone(),
                    status: res.status.clone(),
                    error_count: res.lint.error_count,
                    warning_count: res.lint.warning_count,
                    elapsed_ms: res.lint.elapsed_ms,
                    compiled_files: res.compiled_files.clone(),
                },
            );
            // Only wake up the schematic renderer if compilation actually produced updated `.kicad_sch`
            if res.status == "COMPILED" {
                for f in res.compiled_files {
                    if !renderable_changes.contains(&f) {
                        renderable_changes.push(f);
                    }
                }
            }
        }
    }

    renderable_changes
}

pub fn start_watching_project(
    app: AppHandle,
    project_root: &Path,
    kicad_json_sync: Arc<SyncHashRegistry>,
    cached_install: Arc<Mutex<Option<KiCadInstallation>>>,
) -> Result<ActiveProjectWatcher, String> {
    let root_str = project_root.to_string_lossy().to_string();
    let (ev_tx, mut ev_rx) = mpsc::unbounded_channel::<String>();
    let (stop_tx, mut stop_rx) = tokio::sync::watch::channel(false);

    let mut watcher: RecommendedWatcher = notify::recommended_watcher(move |res: Result<Event, notify::Error>| {
        if let Ok(event) = res {
            if matches!(event.kind, EventKind::Modify(_) | EventKind::Create(_) | EventKind::Remove(_)) {
                for p in event.paths {
                    if is_kicad_tracked_file(&p) {
                        let _ = ev_tx.send(p.to_string_lossy().to_string());
                    }
                }
            }
        }
    })
    .map_err(|e| format!("Failed creating ECAD watcher: {}", e))?;

    watcher
        .watch(project_root, RecursiveMode::Recursive)
        .map_err(|e| format!("Failed watching KiCad project {}: {}", project_root.display(), e))?;

    let root_emit = root_str.clone();
    tokio::spawn(async move {
        let mut pending: HashSet<String> = HashSet::new();
        loop {
            tokio::select! {
                _ = stop_rx.changed() => {
                    if *stop_rx.borrow() {
                        break;
                    }
                }
                maybe_path = ev_rx.recv() => {
                    let Some(first_path) = maybe_path else {
                        break;
                    };
                    pending.insert(first_path);
                    let batch_start = Instant::now();
                    // Trailing-edge debounce: wait 150ms of quiet, capped at 600ms total
                    loop {
                        let elapsed = batch_start.elapsed().as_millis() as u64;
                        if elapsed >= DEBOUNCE_MAX_WAIT_MS {
                            break;
                        }
                        let wait_ms = DEBOUNCE_QUIET_MS.min(DEBOUNCE_MAX_WAIT_MS - elapsed);
                        tokio::select! {
                            _ = stop_rx.changed() => {
                                if *stop_rx.borrow() {
                                    return;
                                }
                            }
                            next_path = ev_rx.recv() => {
                                match next_path {
                                    Some(p) => { pending.insert(p); }
                                    None => break,
                                }
                            }
                            _ = tokio::time::sleep(Duration::from_millis(wait_ms)) => {
                                break;
                            }
                        }
                    }
                    while let Ok(more) = ev_rx.try_recv() {
                        pending.insert(more);
                    }
                    let files: Vec<String> = pending.drain().collect();
                    // Never trigger Stage 8 3D/2D watcher refreshes while Stages 1..7 are actively
                    // writing intermediate placement/ECO/routing snapshots (avoids CPU contention & flicker).
                    if super::pipeline_profiler::is_pipeline_running() {
                        continue;
                    }
                    if !files.is_empty() {
                        let renderable = handle_bidirectional_sync(
                            &app,
                            &files,
                            &root_emit,
                            &kicad_json_sync,
                            &cached_install,
                        )
                        .await;
                        if !renderable.is_empty() {
                            let _ = app.emit(
                                "ecad-project-changed",
                                EcadProjectChangedEvent {
                                    project_root: root_emit.clone(),
                                    changed_files: renderable,
                                },
                            );
                        }
                    }
                }
            }
        }
    });

    Ok(ActiveProjectWatcher {
        project_root: root_str,
        _watcher: watcher,
        stop_tx,
    })
}

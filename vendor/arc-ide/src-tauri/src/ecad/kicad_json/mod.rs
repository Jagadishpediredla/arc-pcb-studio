//! Native Rust `kicad.json` (`arc-kicad-v2`) bidirectional schematic ecosystem.
//!
//! Coordinates:
//! - Pre-compile Rust linter + forward compiler (`ecad_lint_and_sync_kicad_json`)
//! - Auto-extraction on KiCad project open / starter creation on new project (`ecad_ensure_kicad_json`)
//! - Low-level KiCad right-click component properties inspector & writer (`ecad_manage_component`)
//! - Bulk group move & multi-sheet block layout manager (`ecad_manage_layout`)
//! - SHA-256 `SyncHashRegistry` preventing file-watcher ping-pong loops.

pub mod compiler;
pub mod component_ops;
mod component_writer;
pub mod decompiler;
pub mod layout_ops;
pub mod linter;
mod linter_erc;
mod linter_rules;
pub mod proof_verifier;
pub mod schema;
pub mod sheet_block_ops;
pub mod spatial_ops;
#[cfg(test)]
mod proof_verifier_tests;
#[cfg(test)]
mod visual_regression_tests;

use crate::ecad::install::detect_kicad_installations;
use crate::ecad::EcadState;
use dashmap::DashMap;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use tauri::{command, State};

use std::sync::{Arc, Mutex as StdMutex};

/// Thread-safe SHA-256 registry + per-directory sync lock preventing watcher ping-pong
/// loops and concurrent agent-hook vs file-watcher compile races.
#[derive(Default)]
pub struct SyncHashRegistry {
    hashes: DashMap<PathBuf, String>,
    dir_locks: DashMap<PathBuf, Arc<StdMutex<()>>>,
}

impl SyncHashRegistry {
    pub fn new() -> Self {
        Self {
            hashes: DashMap::new(),
            dir_locks: DashMap::new(),
        }
    }

    fn normalize_key(path: &Path) -> PathBuf {
        fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf())
    }

    /// Returns a per-directory mutex shared by all files in the same circuit project so
    /// agent `edit_file` hooks, OS watcher syncs, and component/layout tools never race.
    pub fn lock_for_dir(&self, path: &Path) -> Arc<StdMutex<()>> {
        let dir = if path.is_dir() {
            path
        } else {
            path.parent().unwrap_or(path)
        };
        let key = Self::normalize_key(dir);
        self.dir_locks
            .entry(key)
            .or_insert_with(|| Arc::new(StdMutex::new(())))
            .clone()
    }

    pub fn record_hash(&self, path: &Path, sha256: String) {
        self.hashes.insert(Self::normalize_key(path), sha256);
    }

    /// Returns `true` if `path`'s current disk contents match the last self-emitted hash.
    pub fn matches_current_disk(&self, path: &Path) -> bool {
        let Ok(bytes) = fs::read(path) else {
            return false;
        };
        let cur = schema::sha256_hex(&bytes);
        let key = Self::normalize_key(path);
        self.hashes
            .get(&key)
            .is_some_and(|recorded| *recorded == cur)
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EnsureKicadJsonResult {
    /// `"EXTRACTED"` | `"CREATED_STARTER"` | `"ALREADY_SYNCED"`
    pub status: String,
    pub json_path: String,
    pub root_sch_path: Option<String>,
    pub component_count: usize,
}

/// Resolves KiCad symbols & footprints directories from cached install, fresh probe, or offline library fallback.
pub(crate) async fn resolve_kicad_lib_dirs(state: &EcadState) -> (Option<PathBuf>, Option<PathBuf>) {
    if let Some(cached) = state.cached_install.lock().await.clone() {
        if let Some(ref sym) = cached.symbols_dir {
            if Path::new(sym).is_dir() {
                return (
                    Some(PathBuf::from(sym)),
                    cached.footprints_dir.map(PathBuf::from),
                );
            }
        }
    }
    let installs = tokio::task::spawn_blocking(detect_kicad_installations)
        .await
        .unwrap_or_default();
    if let Some(first) = installs.into_iter().next() {
        if let Some(ref sym) = first.symbols_dir {
            if Path::new(sym).is_dir() {
                let sym_buf = PathBuf::from(sym);
                let fp_buf = first.footprints_dir.clone().map(PathBuf::from);
                *state.cached_install.lock().await = Some(first);
                return (Some(sym_buf), fp_buf);
            }
        }
    }
    let sym_cdn = crate::ecad::cdn_libs::resolve_symbols_dir_with_cdn();
    let fp_cdn = crate::ecad::cdn_libs::resolve_footprints_dir_with_cdn();
    (Some(sym_cdn), Some(fp_cdn))
}

/// Ensures `kicad.json` exists and is synchronized for a project or `.kicad_sch`:
/// - If a `.kicad_sch` exists -> extracts everything from S-expressions into `kicad.json`.
/// - If no `.kicad_sch` exists yet -> creates a clean starter `kicad.json`.
pub fn ensure_kicad_json_for_path(
    project_or_sch: &Path,
    project_name_hint: Option<&str>,
    registry: &SyncHashRegistry,
) -> Result<EnsureKicadJsonResult, String> {
    let json_path = schema::resolve_kicad_json_path(project_or_sch);

    // Find an existing root `.kicad_sch` if available
    let root_sch: Option<PathBuf> = if project_or_sch.is_file()
        && project_or_sch.extension().and_then(|s| s.to_str()) == Some("kicad_sch")
    {
        Some(project_or_sch.to_path_buf())
    } else {
        let search_dir = json_path.parent().unwrap_or(project_or_sch);
        if search_dir.is_dir() {
            crate::ecad::project::discover_project(search_dir)
                .ok()
                .and_then(|info| info.root_sch_path.map(PathBuf::from))
        } else {
            None
        }
    };

    if let Some(sch) = root_sch {
        // Never overwrite an existing kicad.json that is newer than `.kicad_sch` or already synced.
        if json_path.is_file() {
            let sch_fname = sch
                .file_name()
                .and_then(|s| s.to_str())
                .unwrap_or_default()
                .to_ascii_lowercase();
            let sch_stem = sch
                .file_stem()
                .and_then(|s| s.to_str())
                .unwrap_or_default()
                .to_ascii_lowercase();
            let existing_doc = fs::read_to_string(&json_path)
                .ok()
                .and_then(|s| serde_json::from_str::<schema::KicadJsonDoc>(&s).ok());
            let same_project = existing_doc.as_ref().is_some_and(|d| {
                d.effective_sch_filename().to_ascii_lowercase() == sch_fname
                    || d.project.trim().to_ascii_lowercase() == sch_stem
            });
            let json_newer = fs::metadata(&json_path)
                .and_then(|m| m.modified())
                .ok()
                .zip(fs::metadata(&sch).and_then(|m| m.modified()).ok())
                .is_some_and(|(jm, sm)| jm >= sm);
            if same_project && (json_newer || (registry.matches_current_disk(&sch) && registry.matches_current_disk(&json_path))) {
                let count = existing_doc
                    .as_ref()
                    .map(|d| d.total_component_count())
                    .unwrap_or(0);
                return Ok(EnsureKicadJsonResult {
                    status: "ALREADY_SYNCED".to_string(),
                    json_path: json_path.to_string_lossy().to_string(),
                    root_sch_path: Some(sch.to_string_lossy().to_string()),
                    component_count: count,
                });
            }
        }
        let doc = decompiler::decompile_schematic_to_kicad_json(&sch, &json_path, registry)?;
        return Ok(EnsureKicadJsonResult {
            status: "EXTRACTED".to_string(),
            json_path: json_path.to_string_lossy().to_string(),
            root_sch_path: Some(sch.to_string_lossy().to_string()),
            component_count: doc.total_component_count(),
        });
    }

    if json_path.is_file() {
        let count = fs::read_to_string(&json_path)
            .ok()
            .and_then(|s| serde_json::from_str::<schema::KicadJsonDoc>(&s).ok())
            .map(|d| d.total_component_count())
            .unwrap_or(0);
        return Ok(EnsureKicadJsonResult {
            status: "ALREADY_SYNCED".to_string(),
            json_path: json_path.to_string_lossy().to_string(),
            root_sch_path: None,
            component_count: count,
        });
    }

    let derived_name = project_name_hint
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .or_else(|| {
            project_or_sch
                .file_stem()
                .and_then(|s| s.to_str())
                .map(str::to_string)
        })
        .unwrap_or_else(|| "UntitledProject".to_string());

    let starter = schema::KicadJsonDoc::starter(&derived_name, None);
    if let Some(parent) = json_path.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let pretty = format!(
        "{}\n",
        serde_json::to_string_pretty(&starter).map_err(|e| e.to_string())?
    );
    registry.record_hash(&json_path, schema::sha256_hex(pretty.as_bytes()));
    fs::write(&json_path, pretty).map_err(|e| e.to_string())?;

    Ok(EnsureKicadJsonResult {
        status: "CREATED_STARTER".to_string(),
        json_path: json_path.to_string_lossy().to_string(),
        root_sch_path: None,
        component_count: 0,
    })
}

/// Tauri IPC hook invoked by `edit_file` / `write_file` ONLY when `kicad.json` is edited.
#[command]
pub async fn ecad_lint_and_sync_kicad_json(
    state: State<'_, EcadState>,
    path: String,
    compile: Option<bool>,
) -> Result<compiler::KicadJsonSyncResult, String> {
    let (sym_dir, fp_dir) = resolve_kicad_lib_dirs(&state).await;
    if let (Some(ref sdir), Some(ref fdir)) = (&sym_dir, &fp_dir) {
        if let Ok(raw) = std::fs::read_to_string(&path) {
            if let Ok(doc) = serde_json::from_str::<schema::KicadJsonDoc>(&raw) {
                let mut lib_ids = Vec::new();
                let mut fp_ids = Vec::new();
                for blk in &doc.blocks {
                    for c in &blk.components {
                        lib_ids.push(c.lib.clone());
                        if let Some(ref fp) = c.fp {
                            fp_ids.push(fp.clone());
                        }
                    }
                }
                for sh in &doc.sheets {
                    for blk in &sh.blocks {
                        for c in &blk.components {
                            lib_ids.push(c.lib.clone());
                            if let Some(ref fp) = c.fp {
                                fp_ids.push(fp.clone());
                            }
                        }
                    }
                }
                if !lib_ids.is_empty() || !fp_ids.is_empty() {
                    let cdn_sym_dir = crate::ecad::cdn_libs::cdn_symbols_dir();
                    let cdn_fp_dir = crate::ecad::cdn_libs::cdn_footprints_dir();
                    let missing_libs: Vec<String> = lib_ids
                        .into_iter()
                        .filter(|id| {
                            let Some((lib, _)) = id.split_once(':') else { return false; };
                            let fname = format!("{}.kicad_sym", lib.trim());
                            !sdir.join(&fname).is_file() && !cdn_sym_dir.join(&fname).is_file()
                        })
                        .collect();
                    let missing_fps: Vec<String> = fp_ids
                        .into_iter()
                        .filter(|fp| {
                            let Some((lib, name)) = fp.split_once(':') else { return false; };
                            let rel = PathBuf::from(format!("{}.pretty", lib.trim()))
                                .join(format!("{}.kicad_mod", name.trim()));
                            !fdir.join(&rel).is_file() && !cdn_fp_dir.join(&rel).is_file()
                        })
                        .collect();
                    if !missing_libs.is_empty() || !missing_fps.is_empty() {
                        let _ = crate::ecad::cdn_libs::hydrate_libraries_parallel(
                            &missing_libs,
                            &missing_fps,
                            &cdn_sym_dir,
                            &cdn_fp_dir,
                            std::time::Duration::from_secs(10),
                        )
                        .await;
                    }
                }
            }
        }
    }
    let registry = state.kicad_json_sync.clone();
    let should_compile = compile.unwrap_or(true);
    tokio::task::spawn_blocking(move || {
        let p = Path::new(&path);
        let res = compiler::lint_and_compile_kicad_json(
            p,
            sym_dir.as_deref(),
            fp_dir.as_deref(),
            should_compile,
            &registry,
        )?;
        let proj_dir = if p.is_dir() { Some(p) } else { p.parent() };
        if let Some(dir) = proj_dir {
            let _ = crate::ecad::vcs::record_domain_snapshot(
                dir,
                crate::ecad::vcs::EcadVcsDomain::Schematic,
                "Synced schematic & kicad.json",
            );
        }
        Ok(res)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Auto-extracts `kicad.json` from an opened KiCad schematic or creates a starter `kicad.json`.
#[command]
pub async fn ecad_ensure_kicad_json(
    state: State<'_, EcadState>,
    path: String,
    project_name: Option<String>,
) -> Result<EnsureKicadJsonResult, String> {
    let registry = state.kicad_json_sync.clone();
    tokio::task::spawn_blocking(move || {
        ensure_kicad_json_for_path(Path::new(&path), project_name.as_deref(), &registry)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[derive(Debug, Clone, Deserialize)]
pub struct BatchComponentUpdateItem {
    pub target: String,
    #[serde(flatten)]
    pub patch: component_ops::ComponentWritePatch,
}

/// Low-level KiCad right-click Component Properties tool (`fetch` | `batch_fetch` | `write` | `batch_write` | `delete` | `batch_delete`).
#[command]
pub async fn ecad_manage_component(
    state: State<'_, EcadState>,
    file: String,
    action: String,
    target: Option<String>,
    targets: Option<Vec<String>>,
    patch: Option<component_ops::ComponentWritePatch>,
    updates: Option<Vec<BatchComponentUpdateItem>>,
) -> Result<serde_json::Value, String> {
    let registry = state.kicad_json_sync.clone();
    tokio::task::spawn_blocking(move || {
        let entry = Path::new(&file);
        match action.trim().to_ascii_lowercase().as_str() {
            "fetch" | "get" | "inspect" | "batch_fetch" => {
                if let Some(list) = targets.filter(|l| !l.is_empty()) {
                    let mut components = Vec::with_capacity(list.len());
                    let mut errors = Vec::new();
                    for t in list.iter().take(32) {
                        match component_ops::fetch_component_properties(entry, t) {
                            Ok(details) => components.push(details),
                            Err(e) => errors.push(serde_json::json!({ "target": t, "error": e })),
                        }
                    }
                    return serde_json::to_value(serde_json::json!({
                        "ok": errors.is_empty(),
                        "count": components.len(),
                        "components": components,
                        "errors": errors,
                    }))
                    .map_err(|e| e.to_string());
                }
                let t = target.as_deref().ok_or("fetch requires 'target' (ref/uuid) or 'targets' array.")?;
                let details = component_ops::fetch_component_properties(entry, t)?;
                serde_json::to_value(details).map_err(|e| e.to_string())
            }
            "write" | "update" | "set" => {
                let t = target.as_deref().ok_or("write requires 'target' (ref or uuid).")?;
                let p = patch.unwrap_or_default();
                let updated = component_writer::write_component_properties(entry, t, &p, &registry)?;
                serde_json::to_value(updated).map_err(|e| e.to_string())
            }
            "batch_write" => {
                let list = updates.unwrap_or_default();
                if list.is_empty() {
                    return Err("batch_write requires a non-empty 'updates' array.".to_string());
                }
                let mut results = Vec::with_capacity(list.len());
                for item in list {
                    let updated =
                        component_writer::write_component_properties(entry, &item.target, &item.patch, &registry)?;
                    results.push(updated);
                }
                serde_json::to_value(serde_json::json!({
                    "ok": true,
                    "updated_count": results.len(),
                    "components": results
                }))
                .map_err(|e| e.to_string())
            }
            "delete" | "remove" | "batch_delete" => {
                if let Some(list) = targets.filter(|l| !l.is_empty()) {
                    let mut deleted = Vec::with_capacity(list.len());
                    let mut errors = Vec::new();
                    for t in list.iter().take(32) {
                        match component_ops::delete_component_from_schematic(entry, t, &registry) {
                            Ok(sheet_file) => deleted.push(serde_json::json!({ "target": t, "sheet_file": sheet_file })),
                            Err(e) => errors.push(serde_json::json!({ "target": t, "error": e })),
                        }
                    }
                    return Ok(serde_json::json!({
                        "ok": errors.is_empty(),
                        "deleted_count": deleted.len(),
                        "deleted": deleted,
                        "errors": errors,
                    }));
                }
                let t = target.as_deref().ok_or("delete requires 'target' (ref/uuid) or 'targets' array.")?;
                let sheet_file = component_ops::delete_component_from_schematic(entry, t, &registry)?;
                Ok(serde_json::json!({ "ok": true, "deleted": t, "sheet_file": sheet_file }))
            }
            other => Err(format!(
                "Unknown ecad_manage_component action '{}'; expected fetch, batch_fetch, write, batch_write, delete, or batch_delete.",
                other
            )),
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

fn dispatch_layout_action(
    entry: &Path,
    action: &str,
    refs: Option<&[String]>,
    block_id: Option<&str>,
    dx_mm: Option<f64>,
    dy_mm: Option<f64>,
    dx_grid: Option<i32>,
    dy_grid: Option<i32>,
    net_name: Option<&str>,
    label_text: Option<&str>,
    at_mm: Option<[f64; 2]>,
    angle: Option<f64>,
    sheet_args: &sheet_block_ops::SheetBlockMutationArgs,
    sym_dir: Option<&Path>,
    fp_dir: Option<&Path>,
    registry: &SyncHashRegistry,
) -> Result<serde_json::Value, String> {
    let effective_dx = dx_mm.unwrap_or(0.0) + dx_grid.map(|g| g as f64 * 1.27).unwrap_or(0.0);
    let effective_dy = dy_mm.unwrap_or(0.0) + dy_grid.map(|g| g as f64 * 1.27).unwrap_or(0.0);

    match action.trim().to_ascii_lowercase().as_str() {
        "list_structure" => {
            let s = layout_ops::list_project_structure(entry)?;
            serde_json::to_value(s).map_err(|e| e.to_string())
        }
        "inspect_layout" | "get_spatial_info" | "spatial_info" => {
            let s = spatial_ops::inspect_spatial_layout(entry)?;
            serde_json::to_value(s).map_err(|e| e.to_string())
        }
        "move_group" => {
            let r = layout_ops::move_component_group(
                entry,
                refs.unwrap_or(&[]),
                block_id,
                effective_dx,
                effective_dy,
                registry,
            )?;
            serde_json::to_value(r).map_err(|e| e.to_string())
        }
        "move_label" => {
            let r = spatial_ops::move_schematic_label(
                entry,
                label_text.or(net_name),
                at_mm,
                effective_dx,
                effective_dy,
                if at_mm.is_some() && effective_dx.abs() < 1e-4 && effective_dy.abs() < 1e-4 { at_mm } else { None },
                angle,
                registry,
            )?;
            serde_json::to_value(r).map_err(|e| e.to_string())
        }
        "move_wire" => {
            let r = spatial_ops::move_schematic_wire(
                entry,
                at_mm,
                effective_dx,
                effective_dy,
                registry,
            )?;
            serde_json::to_value(r).map_err(|e| e.to_string())
        }
        "add_sheet"
        | "edit_sheet"
        | "rename_sheet"
        | "delete_sheet"
        | "add_block"
        | "edit_block"
        | "rename_block"
        | "delete_block"
        | "move_block" => {
            let r = sheet_block_ops::manage_sheet_or_block_operation(
                entry,
                action,
                sheet_args,
                sym_dir,
                fp_dir,
                registry,
            )?;
            serde_json::to_value(r).map_err(|e| e.to_string())
        }
        "tidy_labels" => {
            let files = layout_ops::tidy_all_sheet_labels(entry, registry)?;
            Ok(serde_json::json!({ "ok": true, "tidied_sheets": files }))
        }
        other => Err(format!(
            "Unknown ecad_manage_layout action '{}'; expected list_structure, inspect_layout, move_group, move_label, move_wire, add_sheet, edit_sheet, rename_sheet, delete_sheet, add_block, edit_block, rename_block, delete_block, move_block, tidy_labels, or batch.",
            other
        )),
    }
}

/// Bulk layout & multi-sheet/block CRUD manager (`list_structure` | `inspect_layout` | `move_group` | `move_label` | `move_wire` | `add_sheet` | `edit_sheet` | `rename_sheet` | `delete_sheet` | `add_block` | `edit_block` | `rename_block` | `delete_block` | `move_block` | `tidy_labels` | `batch`).
#[command]
#[allow(clippy::too_many_arguments)]
pub async fn ecad_manage_layout(
    state: State<'_, EcadState>,
    file: String,
    action: String,
    refs: Option<Vec<String>>,
    block_id: Option<String>,
    new_block_id: Option<String>,
    dx_mm: Option<f64>,
    dy_mm: Option<f64>,
    dx_grid: Option<i32>,
    dy_grid: Option<i32>,
    net_name: Option<String>,
    label_text: Option<String>,
    at_mm: Option<[f64; 2]>,
    angle: Option<f64>,
    sheet_id: Option<String>,
    new_sheet_id: Option<String>,
    target_sheet_id: Option<String>,
    title: Option<String>,
    filename: Option<String>,
    paper: Option<String>,
    row: Option<u8>,
    ports: Option<Vec<schema::KicadJsonPort>>,
    add_ports: Option<Vec<schema::KicadJsonPort>>,
    remove_ports: Option<Vec<String>>,
    bounds: Option<[f64; 4]>,
    power_flags: Option<Vec<String>>,
    notes: Option<Vec<String>>,
    move_blocks_to: Option<String>,
    operations: Option<Vec<serde_json::Value>>,
) -> Result<serde_json::Value, String> {
    let (sym_dir, fp_dir) = resolve_kicad_lib_dirs(&state).await;
    let registry = state.kicad_json_sync.clone();
    tokio::task::spawn_blocking(move || {
        let entry = Path::new(&file);
        if action.trim().eq_ignore_ascii_case("batch") {
            let ops = operations.unwrap_or_default();
            if ops.is_empty() || ops.len() > 24 {
                return Err("batch requires 'operations' array with 1..24 items.".to_string());
            }
            let mut results = Vec::with_capacity(ops.len());
            let mut failed = 0usize;
            for (idx, op) in ops.iter().enumerate() {
                let op_action = op.get("action").and_then(|v| v.as_str()).unwrap_or("");
                let op_refs: Option<Vec<String>> = op
                    .get("refs")
                    .and_then(|v| serde_json::from_value(v.clone()).ok());
                let op_ports: Option<Vec<schema::KicadJsonPort>> = op
                    .get("ports")
                    .and_then(|v| serde_json::from_value(v.clone()).ok());
                let op_add_ports: Vec<schema::KicadJsonPort> = op
                    .get("add_ports")
                    .and_then(|v| serde_json::from_value(v.clone()).ok())
                    .unwrap_or_default();
                let op_remove_ports: Vec<String> = op
                    .get("remove_ports")
                    .and_then(|v| serde_json::from_value(v.clone()).ok())
                    .unwrap_or_default();
                let op_at: Option<[f64; 2]> = op
                    .get("at_mm")
                    .and_then(|v| serde_json::from_value(v.clone()).ok());
                let op_bounds: Option<[f64; 4]> = op
                    .get("bounds")
                    .and_then(|v| serde_json::from_value(v.clone()).ok());
                let op_power_flags: Option<Vec<String>> = op
                    .get("power_flags")
                    .and_then(|v| serde_json::from_value(v.clone()).ok());
                let op_notes: Option<Vec<String>> = op
                    .get("notes")
                    .and_then(|v| serde_json::from_value(v.clone()).ok());
                let op_sheet_args = sheet_block_ops::SheetBlockMutationArgs {
                    sheet_id: op.get("sheet_id").and_then(|v| v.as_str()).map(String::from),
                    new_sheet_id: op.get("new_sheet_id").and_then(|v| v.as_str()).map(String::from),
                    target_sheet_id: op.get("target_sheet_id").and_then(|v| v.as_str()).map(String::from),
                    title: op.get("title").and_then(|v| v.as_str()).map(String::from),
                    filename: op.get("filename").and_then(|v| v.as_str()).map(String::from),
                    paper: op.get("paper").and_then(|v| v.as_str()).map(String::from),
                    row: op.get("row").and_then(|v| v.as_u64()).and_then(|n| u8::try_from(n).ok()),
                    ports: op_ports,
                    add_ports: op_add_ports,
                    remove_ports: op_remove_ports,
                    block_id: op.get("block_id").and_then(|v| v.as_str()).map(String::from),
                    new_block_id: op.get("new_block_id").and_then(|v| v.as_str()).map(String::from),
                    bounds: op_bounds,
                    power_flags: op_power_flags,
                    notes: op_notes,
                    move_blocks_to: op.get("move_blocks_to").and_then(|v| v.as_str()).map(String::from),
                };
                let res = dispatch_layout_action(
                    entry,
                    op_action,
                    op_refs.as_deref(),
                    op.get("block_id").and_then(|v| v.as_str()),
                    op.get("dx_mm").and_then(|v| v.as_f64()),
                    op.get("dy_mm").and_then(|v| v.as_f64()),
                    op.get("dx_grid").and_then(|v| v.as_i64()).map(|n| n as i32),
                    op.get("dy_grid").and_then(|v| v.as_i64()).map(|n| n as i32),
                    op.get("net_name").and_then(|v| v.as_str()),
                    op.get("label_text").and_then(|v| v.as_str()),
                    op_at,
                    op.get("angle").and_then(|v| v.as_f64()),
                    &op_sheet_args,
                    sym_dir.as_deref(),
                    fp_dir.as_deref(),
                    &registry,
                );
                match res {
                    Ok(v) => results.push(v),
                    Err(e) => {
                        failed += 1;
                        results.push(serde_json::json!({ "ok": false, "index": idx, "action": op_action, "error": e }));
                    }
                }
            }
            return Ok(serde_json::json!({
                "ok": failed == 0,
                "action": "batch",
                "total": results.len(),
                "failed": failed,
                "results": results,
            }));
        }
        let sheet_args = sheet_block_ops::SheetBlockMutationArgs {
            sheet_id,
            new_sheet_id,
            target_sheet_id,
            title,
            filename,
            paper,
            row,
            ports,
            add_ports: add_ports.unwrap_or_default(),
            remove_ports: remove_ports.unwrap_or_default(),
            block_id: block_id.clone(),
            new_block_id,
            bounds,
            power_flags,
            notes,
            move_blocks_to,
        };
        dispatch_layout_action(
            entry,
            &action,
            refs.as_deref(),
            block_id.as_deref(),
            dx_mm,
            dy_mm,
            dx_grid,
            dy_grid,
            net_name.as_deref(),
            label_text.as_deref(),
            at_mm,
            angle,
            &sheet_args,
            sym_dir.as_deref(),
            fp_dir.as_deref(),
            &registry,
        )
    })
    .await
    .map_err(|e| e.to_string())?
}

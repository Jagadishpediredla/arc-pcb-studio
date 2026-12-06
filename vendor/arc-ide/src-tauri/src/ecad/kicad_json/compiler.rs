//! Forward compiler: compiles validated `kicad.json` (`arc-kicad-v2`) into KiCad 9 `.kicad_sch`
//! (single-sheet and multi-sheet), preserves/backfills KiCad frontend UUIDs, and updates the
//! SHA-256 sync registry to prevent watcher ping-pong loops.

use super::linter::{lint_kicad_json, KicadJsonLintIssue, KicadJsonLintReport};
use super::proof_verifier::{evaluate_proof_tests, extract_block_snip_targets, BlockSnipTarget, ProofEvaluationReport};
use super::schema::{resolve_root_sch_for_json, sha256_hex, KicadJsonBlock, KicadJsonComponent, KicadJsonDoc};
use super::SyncHashRegistry;
use crate::ecad::sch_ast::{inspect_schematic, snap_127, PlacedComponentInfo};
use crate::ecad::sch_block_engine::{
    compile_schematic_plan, BlockBuildSpec, DeclarativeComponentSpec, HierarchicalSheetBuildSpec,
    SchematicCompileOptions,
};
use crate::ecad::sch_hierarchy::HierarchicalPortSpec;
use crate::ecad::sch_sheet_planner::find_existing_block_bounds_exact;
use crate::ecad::sym_lib::get_symbol_detail;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap};
use std::fs;
use std::path::{Path, PathBuf};

#[derive(Default)]
struct ExistingLayoutSnapshot {
    by_uuid: HashMap<String, (f64, f64, f64)>,
    by_ref: HashMap<String, (f64, f64, f64)>,
    block_bounds: HashMap<String, [f64; 4]>,
}

impl ExistingLayoutSnapshot {
    fn lookup_component(&self, c: &KicadJsonComponent) -> Option<(f64, f64, f64)> {
        if let Some(id) = c.id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            if let Some(&pos) = self.by_uuid.get(&id.to_ascii_lowercase()) {
                return Some(pos);
            }
        }
        self.by_ref
            .get(&c.reference.trim().to_ascii_uppercase())
            .copied()
    }

    fn lookup_block_bounds(&self, blk: &KicadJsonBlock) -> Option<[f64; 4]> {
        for key in [blk.title.trim(), blk.id.trim()] {
            if !key.is_empty() {
                if let Some(&b) = self.block_bounds.get(&key.to_ascii_lowercase()) {
                    return Some(b);
                }
            }
        }
        None
    }
}

fn capture_existing_layout_snapshot(
    doc: &KicadJsonDoc,
    root_sch: &Path,
    target_files: &[PathBuf],
) -> ExistingLayoutSnapshot {
    let mut snap = ExistingLayoutSnapshot::default();
    for path in target_files {
        if !path.is_file() {
            continue;
        }
        if let Ok(summary) = inspect_schematic(path) {
            for c in summary.components {
                let pose = (c.x, c.y, c.angle);
                if !c.uuid.trim().is_empty() {
                    snap.by_uuid.insert(c.uuid.trim().to_ascii_lowercase(), pose);
                }
                snap.by_ref.insert(c.reference.trim().to_ascii_uppercase(), pose);
            }
        }
    }
    let sch_dir = root_sch.parent().unwrap_or_else(|| Path::new("."));
    for blk in &doc.blocks {
        let q = if !blk.title.trim().is_empty() { blk.title.trim() } else { blk.id.trim() };
        if let Some((_, b)) = find_existing_block_bounds_exact(root_sch, q) {
            snap.block_bounds.insert(q.to_ascii_lowercase(), b);
            snap.block_bounds.insert(blk.id.trim().to_ascii_lowercase(), b);
        }
    }
    for sh in &doc.sheets {
        let sp = sch_dir.join(&sh.filename);
        if !sp.is_file() {
            continue;
        }
        for blk in &sh.blocks {
            let q = if !blk.title.trim().is_empty() { blk.title.trim() } else { blk.id.trim() };
            if let Some((_, b)) = find_existing_block_bounds_exact(&sp, q) {
                snap.block_bounds.insert(q.to_ascii_lowercase(), b);
                snap.block_bounds.insert(blk.id.trim().to_ascii_lowercase(), b);
            }
        }
    }
    snap
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct KicadJsonSyncResult {
    /// `"COMPILED"` | `"LINT_ONLY"` | `"LINT_REJECTED"` | `"COMPILE_ERROR"`
    pub status: String,
    pub json_path: String,
    pub root_sch_path: Option<String>,
    pub compiled_files: Vec<String>,
    pub lint: KicadJsonLintReport,
    pub component_count: usize,
    pub uuids_synced: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub compile_error: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub proof_report: Option<ProofEvaluationReport>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub block_snip_targets: Vec<BlockSnipTarget>,
}

fn resolve_default_footprint(symbols_dir: &Path, lib_id: &str, value: &str) -> Option<String> {
    if let Ok(detail) = get_symbol_detail(symbols_dir, lib_id) {
        if let Some(fp) = detail
            .properties
            .get("Footprint")
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
        {
            return Some(fp);
        }
    }
    crate::ecad::sch_block_symbols::fallback_default_footprint_for_symbol(lib_id, value)
        .map(str::to_string)
}

fn convert_component(
    c: &KicadJsonComponent,
    symbols_dir: &Path,
    snapshot: &ExistingLayoutSnapshot,
) -> (DeclarativeComponentSpec, bool) {
    let default_val = c
        .lib
        .split(':')
        .nth(1)
        .unwrap_or(&c.lib)
        .to_string();
    let value = c
        .val
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .unwrap_or(default_val);

    let footprint = c
        .fp
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .or_else(|| resolve_default_footprint(symbols_dir, &c.lib, &value));

    let prev_pose = snapshot.lookup_component(c);
    let raw_pos = c.at_mm.or_else(|| prev_pose.map(|(x, y, _)| [x, y]));
    let dx_total = c.dx_mm.unwrap_or(0.0) + c.dx_grid.map(|g| g as f64 * 1.27).unwrap_or(0.0);
    let dy_total = c.dy_mm.unwrap_or(0.0) + c.dy_grid.map(|g| g as f64 * 1.27).unwrap_or(0.0);
    let at_mm = raw_pos.map(|[x, y]| [snap_127(x + dx_total), snap_127(y + dy_total)]);
    let angle = c.angle.or_else(|| prev_pose.map(|(_, _, a)| a));
    let had_prev = prev_pose.is_some();

    (
        DeclarativeComponentSpec {
            reference: c.reference.trim().to_string(),
            uuid: c.id.as_deref().map(str::trim).filter(|s| !s.is_empty()).map(str::to_string),
            lib_id: c.lib.trim().to_string(),
            value,
            footprint,
            role: c.role.clone(),
            angle,
            mirror: c.mirror.clone(),
            at_mm,
            grid_col: c.grid_col,
            grid_row: c.grid_row,
            unit: c.unit,
            dnp: c.dnp,
            pins: c.pins.clone(),
            fields: c.fields.clone(),
        },
        had_prev,
    )
}

fn convert_block(
    blk: &KicadJsonBlock,
    sheet_ports: &[String],
    symbols_dir: &Path,
    snapshot: &ExistingLayoutSnapshot,
) -> BlockBuildSpec {
    let mut hier_nets = blk.hierarchical_nets.clone();
    for p in sheet_ports {
        if !hier_nets.iter().any(|h| h == p) {
            // Only attach hierarchical net if used inside this block
            let used = blk
                .components
                .iter()
                .any(|c| c.pins.values().any(|n| n.trim() == p));
            if used {
                hier_nets.push(p.clone());
            }
        }
    }

    let mut had_any_existing = false;
    let mut components = Vec::with_capacity(blk.components.len());
    for c in &blk.components {
        let (spec, had_prev) = convert_component(c, symbols_dir, snapshot);
        if had_prev {
            had_any_existing = true;
        }
        components.push(spec);
    }
    let inherited_bounds = blk.bounds.or_else(|| snapshot.lookup_block_bounds(blk));
    let has_explicit_layout = blk.components.iter().any(|part| {
        part.at_mm.is_some()
            || part.grid_col.is_some()
            || part.grid_row.is_some()
            || part.dx_grid.is_some()
            || part.dy_grid.is_some()
            || part.dx_mm.is_some()
            || part.dy_mm.is_some()
            || part.angle.is_some()
    });
    let preserve_layout = blk.bounds.is_some() || has_explicit_layout
        || (had_any_existing && inherited_bounds.is_some() && has_explicit_layout);

    BlockBuildSpec {
        block_id: Some(blk.id.clone()),
        title: if blk.title.trim().is_empty() {
            Some(blk.id.clone())
        } else {
            Some(blk.title.clone())
        },
        row: blk.row,
        weight: blk.weight,
        bounds: inherited_bounds,
        components,
        unconnected_policy: Some("no_connect".to_string()),
        power_flag_nets: blk.power_flags.clone(),
        hierarchical_nets: hier_nets,
        notes: blk.notes.clone(),
        preserve_layout,
    }
}

fn to_compile_options(
    doc: &KicadJsonDoc,
    symbols_dir: &Path,
    snapshot: &ExistingLayoutSnapshot,
) -> SchematicCompileOptions {
    let blocks: Vec<BlockBuildSpec> = doc
        .blocks
        .iter()
        .map(|b| convert_block(b, &[], symbols_dir, snapshot))
        .collect();

    let sheets: Vec<HierarchicalSheetBuildSpec> = doc
        .sheets
        .iter()
        .map(|s| {
            let port_names: Vec<String> = s.ports.iter().map(|p| p.name.clone()).collect();
            let ports: Vec<HierarchicalPortSpec> = s
                .ports
                .iter()
                .map(|p| HierarchicalPortSpec {
                    name: p.name.clone(),
                    direction: p.port_type.clone(),
                    side: p.side.clone(),
                })
                .collect();
            let sheet_blocks: Vec<BlockBuildSpec> = s
                .blocks
                .iter()
                .map(|b| convert_block(b, &port_names, symbols_dir, snapshot))
                .collect();
            HierarchicalSheetBuildSpec {
                name: if s.title.trim().is_empty() {
                    s.sheet_id.clone()
                } else {
                    s.title.clone()
                },
                filename: s.filename.clone(),
                row: s.row,
                paper: s.paper.clone(),
                ports,
                blocks: sheet_blocks,
            }
        })
        .collect();

    // Fit and pack fresh layouts while preserving imported or manually placed blocks.
    let compact_frames = blocks.iter().chain(sheets.iter().flat_map(|sheet| &sheet.blocks))
        .all(|block| !block.preserve_layout);
    SchematicCompileOptions {
        paper: doc.paper.clone(),
        title: doc.title.clone().or_else(|| Some(doc.project.clone())),
        blocks,
        sheets,
        compact_frames,
        checks: Vec::new(),
    }
}

/// Applies optional extra fields (Datasheet, Description, custom fields, mirror, dnp, unit)
/// and preserves existing KiCad UUIDs onto the freshly compiled `.kicad_sch`.
fn collect_placed_component_map(sch_files: &[PathBuf]) -> HashMap<String, PlacedComponentInfo> {
    let mut map = HashMap::new();
    for path in sch_files {
        if let Ok(summary) = inspect_schematic(path) {
            for c in summary.components {
                map.insert(c.reference.to_ascii_uppercase(), c);
            }
        }
    }
    map
}

fn backfill_uuids_and_footprints(
    doc: &mut KicadJsonDoc,
    placed: &HashMap<String, PlacedComponentInfo>,
) -> usize {
    let mut synced = 0usize;
    let mut apply_to_blocks = |blocks: &mut [KicadJsonBlock]| {
        for blk in blocks.iter_mut() {
            for comp in blk.components.iter_mut() {
                if let Some(info) = placed.get(&comp.reference.to_ascii_uppercase()) {
                    if comp.id.as_deref() != Some(info.uuid.as_str()) && !info.uuid.is_empty() {
                        comp.id = Some(info.uuid.clone());
                        synced += 1;
                    }
                    if comp.fp.as_deref().map(str::trim).unwrap_or("").is_empty()
                        && !info.footprint.trim().is_empty()
                    {
                        comp.fp = Some(info.footprint.clone());
                        synced += 1;
                    }
                }
            }
        }
    };

    apply_to_blocks(&mut doc.blocks);
    for sheet in doc.sheets.iter_mut() {
        apply_to_blocks(&mut sheet.blocks);
    }
    synced
}

/// Watcher fast-path: acquires the per-directory sync lock first and immediately skips
/// work if `kicad.json` matches the last hash already processed by an agent hook or write.
pub fn lint_and_compile_if_changed(
    json_path: &Path,
    symbols_dir: Option<&Path>,
    footprints_dir: Option<&Path>,
    registry: &SyncHashRegistry,
) -> Result<Option<KicadJsonSyncResult>, String> {
    let dir_lock = registry.lock_for_dir(json_path);
    let _guard = dir_lock.lock().unwrap_or_else(|e| e.into_inner());
    if registry.matches_current_disk(json_path) {
        return Ok(None);
    }
    lint_and_compile_locked(json_path, symbols_dir, footprints_dir, true, registry).map(Some)
}

/// Lints `kicad.json` and, when `compile == true` and zero lint errors exist, compiles it
/// atomically into KiCad 9 `.kicad_sch` (and child sheets) while recording SHA-256 hashes.
pub fn lint_and_compile_kicad_json(
    json_path: &Path,
    symbols_dir: Option<&Path>,
    footprints_dir: Option<&Path>,
    compile: bool,
    registry: &SyncHashRegistry,
) -> Result<KicadJsonSyncResult, String> {
    let dir_lock = registry.lock_for_dir(json_path);
    let _guard = dir_lock.lock().unwrap_or_else(|e| e.into_inner());
    lint_and_compile_locked(json_path, symbols_dir, footprints_dir, compile, registry)
}

fn lint_and_compile_locked(
    json_path: &Path,
    symbols_dir: Option<&Path>,
    footprints_dir: Option<&Path>,
    compile: bool,
    registry: &SyncHashRegistry,
) -> Result<KicadJsonSyncResult, String> {
    let raw = fs::read_to_string(json_path)
        .map_err(|e| format!("Failed reading {}: {}", json_path.display(), e))?;
    let raw_hash = sha256_hex(raw.as_bytes());
    let json_label = json_path.to_string_lossy().to_string();

    let (mut lint_report, maybe_doc) = lint_kicad_json(&json_label, &raw, symbols_dir, footprints_dir);
    let proof_report = maybe_doc.as_ref().and_then(evaluate_proof_tests);
    if let Some(ref pr) = proof_report {
        for f in &pr.failures {
            lint_report.error_count += 1;
            lint_report.issues.push(KicadJsonLintIssue {
                rule_id: f.code.clone(),
                severity: "error".to_string(),
                location: Some("$.proof_tests".to_string()),
                component: None,
                message: f.message.clone(),
                remediation: Some(format!("Fix '{}' condition in kicad.json or proof_tests.", f.category)),
                valid_pins: Vec::new(),
                suggestions: Vec::new(),
            });
        }
        lint_report.ok = lint_report.error_count == 0;
        if !lint_report.ok {
            lint_report.status = "LINT_REJECTED".to_string();
        }
    }
    if lint_report.error_count > 0 || maybe_doc.is_none() {
        registry.record_hash(json_path, raw_hash);
        return Ok(KicadJsonSyncResult {
            status: "LINT_REJECTED".to_string(),
            json_path: json_label,
            root_sch_path: None,
            compiled_files: Vec::new(),
            component_count: lint_report.component_count,
            lint: lint_report,
            uuids_synced: 0,
            compile_error: None,
            proof_report,
            block_snip_targets: Vec::new(),
        });
    }

    let mut doc = maybe_doc.unwrap();
    let root_sch = resolve_root_sch_for_json(json_path, &doc);

    if !compile || (doc.blocks.is_empty() && doc.sheets.is_empty()) {
        registry.record_hash(json_path, raw_hash);
        return Ok(KicadJsonSyncResult {
            status: "LINT_ONLY".to_string(),
            json_path: json_label,
            root_sch_path: Some(root_sch.to_string_lossy().to_string()),
            compiled_files: Vec::new(),
            component_count: doc.total_component_count(),
            lint: lint_report,
            uuids_synced: 0,
            compile_error: None,
            proof_report,
            block_snip_targets: Vec::new(),
        });
    }

    let Some(sdir) = symbols_dir else {
        return Ok(KicadJsonSyncResult {
            status: "COMPILE_ERROR".to_string(),
            json_path: json_label,
            root_sch_path: Some(root_sch.to_string_lossy().to_string()),
            compiled_files: Vec::new(),
            component_count: doc.total_component_count(),
            lint: lint_report,
            uuids_synced: 0,
            compile_error: Some("KiCad symbols directory not detected; lint passed but compilation skipped.".to_string()),
            proof_report,
            block_snip_targets: Vec::new(),
        });
    };

    let sch_dir = root_sch.parent().unwrap_or_else(|| Path::new("."));
    let mut target_files: Vec<PathBuf> = vec![root_sch.clone()];
    for s in &doc.sheets {
        let cp = sch_dir.join(&s.filename);
        if !target_files.contains(&cp) {
            target_files.push(cp);
        }
    }
    // Include any previously auto-paginated child sheets (sheet_*.kicad_sch) so rewriting kicad.json
    // NEVER collides with stale sub-sheets ("Reference already exists").
    if let Ok(entries) = fs::read_dir(sch_dir) {
        for entry in entries.flatten() {
            let p = entry.path();
            if let Some(fname) = p.file_name().and_then(|s| s.to_str()) {
                if fname.starts_with("sheet_") && fname.ends_with(".kicad_sch") && !target_files.contains(&p) {
                    target_files.push(p);
                }
            }
        }
    }

    // Snapshot existing placed component positions, angles, and block bounds BEFORE rebuilding
    // so adding, editing, or removing individual components NEVER reshapes untouched layout.
    let existing_snapshot = capture_existing_layout_snapshot(&doc, &root_sch, &target_files);
    let opts = to_compile_options(&doc, sdir, &existing_snapshot);

    // Back up existing schematics in memory so any failure restores cleanly
    let mut backups: BTreeMap<PathBuf, Vec<u8>> = BTreeMap::new();
    for tf in &target_files {
        if let Ok(bytes) = fs::read(tf) {
            backups.insert(tf.clone(), bytes);
            let _ = fs::remove_file(tf);
        }
    }

    match compile_schematic_plan(&root_sch, sdir, &opts) {
        Ok(receipts) => {
            let mut compiled_paths: Vec<PathBuf> = vec![root_sch.clone()];
            for r in &receipts {
                let p = PathBuf::from(&r.file);
                if !compiled_paths.contains(&p) {
                    compiled_paths.push(p);
                }
            }
            for s in &doc.sheets {
                let cp = sch_dir.join(&s.filename);
                if cp.is_file() && !compiled_paths.contains(&cp) {
                    compiled_paths.push(cp);
                }
            }

            // Record hashes for all emitted .kicad_sch files so watcher does not reverse-decompile
            for cp in &compiled_paths {
                if let Ok(bytes) = fs::read(cp) {
                    registry.record_hash(cp, sha256_hex(&bytes));
                }
            }

            // Backfill KiCad frontend UUIDs + resolved default footprints into kicad.json
            let placed = collect_placed_component_map(&compiled_paths);
            let uuids_synced = backfill_uuids_and_footprints(&mut doc, &placed);
            if uuids_synced > 0 {
                if let Ok(pretty) = serde_json::to_string_pretty(&doc) {
                    let out = format!("{}\n", pretty);
                    registry.record_hash(json_path, sha256_hex(out.as_bytes()));
                    let _ = fs::write(json_path, out);
                }
            } else {
                registry.record_hash(json_path, sha256_hex(raw.as_bytes()));
            }

            let block_snip_targets = extract_block_snip_targets(&doc, &root_sch);
            Ok(KicadJsonSyncResult {
                status: "COMPILED".to_string(),
                json_path: json_label,
                root_sch_path: Some(root_sch.to_string_lossy().to_string()),
                compiled_files: compiled_paths
                    .into_iter()
                    .map(|p| p.to_string_lossy().to_string())
                    .collect(),
                component_count: doc.total_component_count(),
                lint: lint_report,
                uuids_synced,
                compile_error: None,
                proof_report,
                block_snip_targets,
            })
        }
        Err(err) => {
            // Restore previous .kicad_sch files atomically on compile failure
            for (tf, bytes) in &backups {
                let _ = fs::write(tf, bytes);
            }
            if !root_sch.is_file() {
                let paper = doc.paper.as_deref().unwrap_or("A3");
                let _ = crate::ecad::sch_ast::create_schematic_with_uuid(&root_sch, paper, true);
            }
            Ok(KicadJsonSyncResult {
                status: "COMPILE_ERROR".to_string(),
                json_path: json_label,
                root_sch_path: Some(root_sch.to_string_lossy().to_string()),
                compiled_files: Vec::new(),
                component_count: doc.total_component_count(),
                lint: lint_report,
                uuids_synced: 0,
                compile_error: Some(err),
                proof_report,
                block_snip_targets: Vec::new(),
            })
        }
    }
}

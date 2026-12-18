//! Bulk layout & multi-sheet block management (`ecad_manage_layout`).
//!
//! Enables real KiCad engineering workflows in one token-efficient call:
//! - `move_group`: Translate a list of component refs (or an entire functional block) by `[dx_mm, dy_mm]`
//!   including their properties, block frame, and intra-group wires/labels/junctions/no_connects.
//! - `list_structure`: Compact overview of all sheets, blocks, ports, component counts, and inter-sheet nets.
//! - `manage_sheet`: Add a hierarchical child sheet, rename a sheet, or move a block between sheets.
//! - `tidy_labels`: De-overlap labels across root and all child sheets in one shot.

use super::decompiler::decompile_schematic_to_kicad_json;
use super::schema::{
    resolve_kicad_json_path, resolve_root_sch_for_json, sha256_hex, KicadJsonDoc,
};
pub use super::sheet_block_ops::{manage_sheet_or_block_operation, SheetBlockMutationArgs};
use super::SyncHashRegistry;
use crate::ecad::sch_ast::{fmt_f, publish_schematic_text, snap_127};
use crate::ecad::sch_label_optimizer::optimize_schematic_labels;
use crate::ecad::sym_lib::{arg_str, as_f64, extract_properties, head_name, list_items, nth_val};
use lexpr::Value;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StructureBlockSummary {
    pub id: String,
    pub title: String,
    pub row: Option<u8>,
    pub bounds: Option<[f64; 4]>,
    pub component_count: usize,
    pub refs: Vec<String>,
    pub power_flags: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StructureSheetSummary {
    pub sheet_id: String,
    pub filename: String,
    pub title: String,
    pub ports: Vec<String>,
    pub blocks: Vec<StructureBlockSummary>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProjectStructureSummary {
    pub json_path: String,
    pub project: String,
    pub paper: String,
    pub sch_file: String,
    pub total_components: usize,
    pub root_blocks: Vec<StructureBlockSummary>,
    pub sheets: Vec<StructureSheetSummary>,
    pub inter_sheet_connections: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GroupMoveResult {
    pub ok: bool,
    pub sheet_file: String,
    pub moved_refs: Vec<String>,
    pub delta_mm: [f64; 2],
    pub shifted_wires: usize,
    pub shifted_labels: usize,
}

pub(crate) fn translate_at_node(node: &Value, dx: f64, dy: f64) -> Result<Value, String> {
    let x = snap_127(nth_val(node, 1).and_then(as_f64).unwrap_or(0.0) + dx);
    let y = snap_127(nth_val(node, 2).and_then(as_f64).unwrap_or(0.0) + dy);
    if let Some(a) = nth_val(node, 3).and_then(as_f64) {
        lexpr::from_str(&format!("(at {} {} {})", fmt_f(x), fmt_f(y), fmt_f(a))).map_err(|e| e.to_string())
    } else {
        lexpr::from_str(&format!("(at {} {})", fmt_f(x), fmt_f(y))).map_err(|e| e.to_string())
    }
}

pub(crate) fn translate_symbol_node(sym: &Value, dx: f64, dy: f64) -> Result<Value, String> {
    let items: Vec<Value> = sym
        .list_iter()
        .map(|it| it.cloned().collect())
        .ok_or("Malformed symbol S-expr")?;
    let mut out = Vec::with_capacity(items.len());
    for ch in items {
        match head_name(&ch) {
            Some("at") => out.push(translate_at_node(&ch, dx, dy)?),
            Some("property") => {
                let pitems: Vec<Value> = ch.list_iter().map(|it| it.cloned().collect()).unwrap_or_default();
                let mut pout = Vec::with_capacity(pitems.len());
                for pch in pitems {
                    if head_name(&pch) == Some("at") {
                        pout.push(translate_at_node(&pch, dx, dy)?);
                    } else {
                        pout.push(pch);
                    }
                }
                out.push(Value::list(pout));
            }
            _ => out.push(ch),
        }
    }
    Ok(Value::list(out))
}

pub(crate) fn point_in_bbox(x: f64, y: f64, bbox: [f64; 4]) -> bool {
    x >= bbox[0] - 0.5 && x <= bbox[2] + 0.5 && y >= bbox[1] - 0.5 && y <= bbox[3] + 0.5
}

pub(crate) fn translate_wire_if_inside(wire: &Value, dx: f64, dy: f64, bbox: [f64; 4]) -> Result<(Value, bool), String> {
    let items: Vec<Value> = wire
        .list_iter()
        .map(|it| it.cloned().collect())
        .ok_or("Malformed wire")?;
    let mut pts: Vec<[f64; 2]> = Vec::new();
    for ch in &items {
        if head_name(ch) == Some("pts") {
            if let Some(pnodes) = list_items(ch) {
                for pn in pnodes.iter().skip(1) {
                    if head_name(pn) == Some("xy") {
                        pts.push([
                            nth_val(pn, 1).and_then(as_f64).unwrap_or(0.0),
                            nth_val(pn, 2).and_then(as_f64).unwrap_or(0.0),
                        ]);
                    }
                }
            }
        }
    }
    if pts.is_empty() || !pts.iter().all(|[x, y]| point_in_bbox(*x, *y, bbox)) {
        return Ok((wire.clone(), false));
    }
    let mut out = Vec::with_capacity(items.len());
    for ch in items {
        if head_name(&ch) == Some("pts") {
            let mut pt_s = String::from("(pts");
            for [x, y] in &pts {
                pt_s.push_str(&format!(" (xy {} {})", fmt_f(snap_127(x + dx)), fmt_f(snap_127(y + dy))));
            }
            pt_s.push(')');
            out.push(lexpr::from_str(&pt_s).map_err(|e| e.to_string())?);
        } else {
            out.push(ch);
        }
    }
    Ok((Value::list(out), true))
}

/// Translates a group of components (by `refs` or `block_id`) by `[dx_mm, dy_mm]`,
/// moving their properties and enclosed wires/labels/junctions/no_connects on the 1.27mm grid.
pub fn move_component_group(
    sch_path: &Path,
    refs: &[String],
    block_id: Option<&str>,
    dx_mm: f64,
    dy_mm: f64,
    registry: &SyncHashRegistry,
) -> Result<GroupMoveResult, String> {
    let dx = snap_127(dx_mm);
    let dy = snap_127(dy_mm);

    let json_path = resolve_kicad_json_path(sch_path);
    let mut target_refs: HashSet<String> = refs.iter().map(|r| r.trim().to_ascii_uppercase()).collect();
    if let Some(bid) = block_id {
        if let Ok(raw_j) = fs::read_to_string(&json_path) {
            if let Ok(doc) = serde_json::from_str::<KicadJsonDoc>(&raw_j) {
                for blk in doc
                    .blocks
                    .iter()
                    .chain(doc.sheets.iter().flat_map(|s| s.blocks.iter()))
                {
                    if blk.id.eq_ignore_ascii_case(bid.trim()) || blk.title.eq_ignore_ascii_case(bid.trim()) {
                        for c in &blk.components {
                            target_refs.insert(c.reference.trim().to_ascii_uppercase());
                        }
                    }
                }
            }
        }
    }

    if target_refs.is_empty() {
        return Err("Provide at least one component ref or a valid block_id to move.".to_string());
    }

    let raw = fs::read_to_string(sch_path).map_err(|e| e.to_string())?;
    let ast = lexpr::from_str(&raw).map_err(|e| e.to_string())?;
    let mut nodes: Vec<Value> = ast
        .list_iter()
        .map(|it| it.cloned().collect())
        .ok_or("Invalid .kicad_sch root S-expression")?;

    // Pass 1: locate bounding box of selected symbols
    let mut min_x = f64::INFINITY;
    let mut min_y = f64::INFINITY;
    let mut max_x = f64::NEG_INFINITY;
    let mut max_y = f64::NEG_INFINITY;
    let mut moved_refs: Vec<String> = Vec::new();

    for node in &mut nodes {
        if head_name(node) != Some("symbol") {
            continue;
        }
        let props = extract_properties(node);
        let r = props.get("Reference").map(|s| s.trim().to_string()).unwrap_or_default();
        if !target_refs.contains(&r.to_ascii_uppercase()) {
            continue;
        }
        if let Some(items) = list_items(node) {
            for ch in &items {
                if head_name(ch) == Some("at") {
                    let x = nth_val(ch, 1).and_then(as_f64).unwrap_or(0.0);
                    let y = nth_val(ch, 2).and_then(as_f64).unwrap_or(0.0);
                    min_x = min_x.min(x - 10.16);
                    min_y = min_y.min(y - 10.16);
                    max_x = max_x.max(x + 10.16);
                    max_y = max_y.max(y + 10.16);
                }
            }
        }
        *node = translate_symbol_node(node, dx, dy)?;
        moved_refs.push(r);
    }

    if moved_refs.is_empty() {
        return Err("None of the requested component refs were found on this schematic sheet.".to_string());
    }

    let bbox = [min_x, min_y, max_x, max_y];
    let mut shifted_wires = 0usize;
    let mut shifted_labels = 0usize;

    // Pass 2: shift intra-group wires, labels, junctions, and no_connects
    for node in &mut nodes {
        match head_name(node) {
            Some("wire") => {
                let (next_w, moved) = translate_wire_if_inside(node, dx, dy, bbox)?;
                if moved {
                    *node = next_w;
                    shifted_wires += 1;
                }
            }
            Some("label" | "global_label" | "hierarchical_label" | "junction" | "no_connect") => {
                let items: Vec<Value> = node.list_iter().map(|it| it.cloned().collect()).unwrap_or_default();
                let mut inside = false;
                for ch in &items {
                    if head_name(ch) == Some("at") {
                        let x = nth_val(ch, 1).and_then(as_f64).unwrap_or(0.0);
                        let y = nth_val(ch, 2).and_then(as_f64).unwrap_or(0.0);
                        inside = point_in_bbox(x, y, bbox);
                    }
                }
                if inside {
                    let mut out = Vec::with_capacity(items.len());
                    for ch in items {
                        if head_name(&ch) == Some("at") {
                            out.push(translate_at_node(&ch, dx, dy)?);
                        } else {
                            out.push(ch);
                        }
                    }
                    *node = Value::list(out);
                    shifted_labels += 1;
                }
            }
            _ => {}
        }
    }

    let new_raw = format!("{}\n", Value::list(nodes));
    publish_schematic_text(sch_path, &new_raw, Some(&raw))?;
    registry.record_hash(sch_path, sha256_hex(new_raw.as_bytes()));
    let _ = decompile_schematic_to_kicad_json(sch_path, &json_path, registry);

    Ok(GroupMoveResult {
        ok: true,
        sheet_file: sch_path.to_string_lossy().to_string(),
        moved_refs,
        delta_mm: [dx, dy],
        shifted_wires,
        shifted_labels,
    })
}

/// Returns a compact, token-efficient structural map of all sheets, blocks, ports, and component counts.
pub fn list_project_structure(entry_path: &Path) -> Result<ProjectStructureSummary, String> {
    let json_path = resolve_kicad_json_path(entry_path);
    let raw = fs::read_to_string(&json_path)
        .map_err(|e| format!("kicad.json not found at {}: {}", json_path.display(), e))?;
    let doc: KicadJsonDoc = serde_json::from_str(&raw)
        .map_err(|e| format!("Invalid kicad.json: {}", e))?;

    let map_blocks = |blocks: &[super::schema::KicadJsonBlock]| -> Vec<StructureBlockSummary> {
        blocks
            .iter()
            .map(|b| StructureBlockSummary {
                id: b.id.clone(),
                title: b.title.clone(),
                row: b.row,
                bounds: b.bounds,
                component_count: b.components.len(),
                refs: b.components.iter().map(|c| c.reference.clone()).collect(),
                power_flags: b.power_flags.clone(),
            })
            .collect()
    };

    let sheets = doc
        .sheets
        .iter()
        .map(|s| StructureSheetSummary {
            sheet_id: s.sheet_id.clone(),
            filename: s.filename.clone(),
            title: s.title.clone(),
            ports: s.ports.iter().map(|p| format!("{}:{}", p.name, p.port_type)).collect(),
            blocks: map_blocks(&s.blocks),
        })
        .collect();

    Ok(ProjectStructureSummary {
        json_path: json_path.to_string_lossy().to_string(),
        project: doc.project.clone(),
        paper: doc.paper.clone().unwrap_or_else(|| "A3".to_string()),
        sch_file: doc.effective_sch_filename(),
        total_components: doc.total_component_count(),
        root_blocks: map_blocks(&doc.blocks),
        sheets,
        inter_sheet_connections: doc.inter_sheet_connections.len(),
    })
}

/// Runs label collision optimization across root and all child sheets in a project.
pub fn tidy_all_sheet_labels(entry_path: &Path, registry: &SyncHashRegistry) -> Result<Vec<String>, String> {
    let json_path = resolve_kicad_json_path(entry_path);
    let mut targets: Vec<PathBuf> = Vec::new();
    if let Ok(raw) = fs::read_to_string(&json_path) {
        if let Ok(doc) = serde_json::from_str::<KicadJsonDoc>(&raw) {
            let root = resolve_root_sch_for_json(&json_path, &doc);
            let dir = root.parent().unwrap_or_else(|| Path::new("."));
            if root.is_file() {
                targets.push(root.clone());
            }
            for s in &doc.sheets {
                let cp = dir.join(&s.filename);
                if cp.is_file() {
                    targets.push(cp);
                }
            }
        }
    }
    if targets.is_empty() && entry_path.extension().and_then(|s| s.to_str()) == Some("kicad_sch") {
        targets.push(entry_path.to_path_buf());
    }
    let mut tidied = Vec::new();
    for sch in targets {
        if optimize_schematic_labels(&sch).is_ok() {
            if let Ok(bytes) = fs::read(&sch) {
                registry.record_hash(&sch, sha256_hex(&bytes));
            }
            tidied.push(sch.to_string_lossy().to_string());
        }
    }
    Ok(tidied)
}

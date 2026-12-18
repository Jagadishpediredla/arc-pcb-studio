//! Spatial inspection and fine-grained layout manipulation (`inspect_layout`, `move_label`, `move_wire`).
//!
//! Provides the AI agent with spatial awareness of component, pin, label, and block
//! coordinates on the standard 50-mil (1.27 mm) and 100-mil (2.54 mm) grids,
//! plus surgical nudging of wires and labels.

use super::layout_ops::{point_in_bbox, translate_at_node};
use super::schema::{resolve_kicad_json_path, sha256_hex, KicadJsonDoc};
use super::SyncHashRegistry;
use super::decompiler::decompile_schematic_to_kicad_json;
use crate::ecad::sch_ast::{fmt_f, publish_schematic_text, snap_127};
use crate::ecad::sym_lib::{arg_str, as_f64, extract_properties, head_name, list_items, nth_val};
use lexpr::Value;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::Path;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LabelMoveResult {
    pub ok: bool,
    pub sheet_file: String,
    pub label: String,
    pub new_at_mm: [f64; 2],
    pub new_grid_50mil: [i32; 2],
    pub angle: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WireMoveResult {
    pub ok: bool,
    pub sheet_file: String,
    pub shifted_wires: usize,
    pub delta_mm: [f64; 2],
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SpatialComponentItem {
    #[serde(rename = "ref")]
    pub reference: String,
    pub lib_id: String,
    pub at_mm: [f64; 2],
    pub grid_50mil: [i32; 2],
    pub grid_100mil: [i32; 2],
    pub angle: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SpatialLabelItem {
    pub text: String,
    #[serde(rename = "type")]
    pub label_type: String,
    pub at_mm: [f64; 2],
    pub grid_50mil: [i32; 2],
    pub angle: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SpatialBlockItem {
    pub id: String,
    pub title: String,
    pub bounds_mm: [f64; 4],
    pub bounds_grid_50mil: [i32; 4],
    pub component_refs: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SpatialLayoutSummary {
    pub ok: bool,
    pub sheet_file: String,
    pub blocks: Vec<SpatialBlockItem>,
    pub components: Vec<SpatialComponentItem>,
    pub labels: Vec<SpatialLabelItem>,
    pub wire_count: usize,
}

/// Moves or rotates an individual net label by name or coordinate.
pub fn move_schematic_label(
    sch_path: &Path,
    label_text: Option<&str>,
    target_at: Option<[f64; 2]>,
    dx_mm: f64,
    dy_mm: f64,
    new_at_mm: Option<[f64; 2]>,
    new_angle: Option<f64>,
    registry: &SyncHashRegistry,
) -> Result<LabelMoveResult, String> {
    let raw = fs::read_to_string(sch_path).map_err(|e| e.to_string())?;
    let ast = lexpr::from_str(&raw).map_err(|e| e.to_string())?;
    let mut nodes: Vec<Value> = ast
        .list_iter()
        .map(|it| it.cloned().collect())
        .ok_or("Invalid .kicad_sch root S-expression")?;

    let mut moved_text = String::new();
    let mut final_at = [0.0, 0.0];
    let mut final_angle = 0.0;
    let mut matched = false;

    let target_norm = label_text.map(|s| s.trim().to_ascii_uppercase());

    for node in &mut nodes {
        match head_name(node) {
            Some("label" | "global_label" | "hierarchical_label") => {
                let items: Vec<Value> = node.list_iter().map(|it| it.cloned().collect()).unwrap_or_default();
                let txt = items.get(1).and_then(|v| v.as_str().or_else(|| v.as_symbol())).unwrap_or("").to_string();
                let mut cur_at = [0.0, 0.0];
                let mut cur_angle = 0.0;
                for ch in &items {
                    if head_name(ch) == Some("at") {
                        cur_at = [
                            nth_val(ch, 1).and_then(as_f64).unwrap_or(0.0),
                            nth_val(ch, 2).and_then(as_f64).unwrap_or(0.0),
                        ];
                        cur_angle = nth_val(ch, 3).and_then(as_f64).unwrap_or(0.0);
                        break;
                    }
                }

                let matches_text = target_norm.as_ref().map(|tn| tn == &txt.to_ascii_uppercase()).unwrap_or(false);
                let matches_pos = target_at.map(|[tx, ty]| (cur_at[0] - tx).abs() < 2.54 && (cur_at[1] - ty).abs() < 2.54).unwrap_or(false);

                if matches_text || matches_pos {
                    let next_pos = new_at_mm
                        .map(|[x, y]| [snap_127(x), snap_127(y)])
                        .unwrap_or([snap_127(cur_at[0] + dx_mm), snap_127(cur_at[1] + dy_mm)]);
                    let next_angle = new_angle.unwrap_or(cur_angle);

                    let mut out = Vec::with_capacity(items.len());
                    for ch in items {
                        if head_name(&ch) == Some("at") {
                            out.push(lexpr::from_str(&format!(
                                "(at {} {} {})",
                                fmt_f(next_pos[0]),
                                fmt_f(next_pos[1]),
                                fmt_f(next_angle)
                            )).map_err(|e| e.to_string())?);
                        } else {
                            out.push(ch);
                        }
                    }
                    *node = Value::list(out);
                    moved_text = txt;
                    final_at = next_pos;
                    final_angle = next_angle;
                    matched = true;
                    break;
                }
            }
            _ => {}
        }
    }

    if !matched {
        return Err(format!(
            "Label '{}' not found on sheet '{}'.",
            label_text.unwrap_or("<unspecified>"),
            sch_path.display()
        ));
    }

    let new_raw = format!("{}\n", Value::list(nodes));
    publish_schematic_text(sch_path, &new_raw, Some(&raw))?;
    registry.record_hash(sch_path, sha256_hex(new_raw.as_bytes()));

    let json_path = resolve_kicad_json_path(sch_path);
    let _ = decompile_schematic_to_kicad_json(sch_path, &json_path, registry);

    Ok(LabelMoveResult {
        ok: true,
        sheet_file: sch_path.to_string_lossy().to_string(),
        label: moved_text,
        new_at_mm: final_at,
        new_grid_50mil: [
            (final_at[0] / 1.27).round() as i32,
            (final_at[1] / 1.27).round() as i32,
        ],
        angle: final_angle,
    })
}

/// Nudges wire segments matching an explicit coordinate or bounding region.
pub fn move_schematic_wire(
    sch_path: &Path,
    near_point: Option<[f64; 2]>,
    dx_mm: f64,
    dy_mm: f64,
    registry: &SyncHashRegistry,
) -> Result<WireMoveResult, String> {
    let raw = fs::read_to_string(sch_path).map_err(|e| e.to_string())?;
    let ast = lexpr::from_str(&raw).map_err(|e| e.to_string())?;
    let mut nodes: Vec<Value> = ast
        .list_iter()
        .map(|it| it.cloned().collect())
        .ok_or("Invalid .kicad_sch root S-expression")?;

    let dx = snap_127(dx_mm);
    let dy = snap_127(dy_mm);
    let mut shifted = 0usize;

    for node in &mut nodes {
        if head_name(node) != Some("wire") {
            continue;
        }
        let items: Vec<Value> = node.list_iter().map(|it| it.cloned().collect()).unwrap_or_default();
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
        let matches = match near_point {
            Some([nx, ny]) => pts.iter().any(|[px, py]| (px - nx).abs() < 2.54 && (py - ny).abs() < 2.54),
            None => true,
        };
        if matches && !pts.is_empty() {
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
            *node = Value::list(out);
            shifted += 1;
            if near_point.is_some() {
                break;
            }
        }
    }

    if shifted == 0 {
        return Err("No matching wire segment found near specified coordinates.".to_string());
    }

    let new_raw = format!("{}\n", Value::list(nodes));
    publish_schematic_text(sch_path, &new_raw, Some(&raw))?;
    registry.record_hash(sch_path, sha256_hex(new_raw.as_bytes()));

    let json_path = resolve_kicad_json_path(sch_path);
    let _ = decompile_schematic_to_kicad_json(sch_path, &json_path, registry);

    Ok(WireMoveResult {
        ok: true,
        sheet_file: sch_path.to_string_lossy().to_string(),
        shifted_wires: shifted,
        delta_mm: [dx, dy],
    })
}

/// Returns a token-efficient spatial telemetry summary of all blocks, components, and labels.
pub fn inspect_spatial_layout(sch_path: &Path) -> Result<SpatialLayoutSummary, String> {
    let raw = fs::read_to_string(sch_path).map_err(|e| e.to_string())?;
    let ast = lexpr::from_str(&raw).map_err(|e| e.to_string())?;
    let nodes: Vec<Value> = ast
        .list_iter()
        .map(|it| it.cloned().collect())
        .ok_or("Invalid .kicad_sch root S-expression")?;

    let json_path = resolve_kicad_json_path(sch_path);
    let mut blocks = Vec::new();
    if let Ok(raw_j) = fs::read_to_string(&json_path) {
        if let Ok(doc) = serde_json::from_str::<KicadJsonDoc>(&raw_j) {
            for b in doc.blocks.iter().chain(doc.sheets.iter().flat_map(|s| s.blocks.iter())) {
                let bounds = b.bounds.unwrap_or([0.0, 0.0, 0.0, 0.0]);
                blocks.push(SpatialBlockItem {
                    id: b.id.clone(),
                    title: b.title.clone(),
                    bounds_mm: bounds,
                    bounds_grid_50mil: [
                        (bounds[0] / 1.27).round() as i32,
                        (bounds[1] / 1.27).round() as i32,
                        (bounds[2] / 1.27).round() as i32,
                        (bounds[3] / 1.27).round() as i32,
                    ],
                    component_refs: b.components.iter().map(|c| c.reference.clone()).collect(),
                });
            }
        }
    }

    let mut components = Vec::new();
    let mut labels = Vec::new();
    let mut wire_count = 0usize;

    for node in &nodes {
        match head_name(node) {
            Some("symbol") => {
                let props = extract_properties(node);
                let r = props.get("Reference").cloned().unwrap_or_default();
                if r.is_empty() || r.starts_with("#PWR") {
                    continue;
                }
                let mut at_mm = [0.0, 0.0];
                let mut angle = 0.0;
                let mut lib_id = String::new();
                if let Some(items) = list_items(node) {
                    for ch in &items {
                        match head_name(ch) {
                            Some("at") => {
                                at_mm = [
                                    nth_val(ch, 1).and_then(as_f64).unwrap_or(0.0),
                                    nth_val(ch, 2).and_then(as_f64).unwrap_or(0.0),
                                ];
                                angle = nth_val(ch, 3).and_then(as_f64).unwrap_or(0.0);
                            }
                            Some("lib_id") => lib_id = arg_str(ch, 1).unwrap_or("").to_string(),
                            _ => {}
                        }
                    }
                }
                components.push(SpatialComponentItem {
                    reference: r,
                    lib_id,
                    at_mm,
                    grid_50mil: [
                        (at_mm[0] / 1.27).round() as i32,
                        (at_mm[1] / 1.27).round() as i32,
                    ],
                    grid_100mil: [
                        (at_mm[0] / 2.54).round() as i32,
                        (at_mm[1] / 2.54).round() as i32,
                    ],
                    angle,
                });
            }
            Some(h @ ("label" | "global_label" | "hierarchical_label")) => {
                let items: Vec<Value> = node.list_iter().map(|it| it.cloned().collect()).unwrap_or_default();
                let txt = items.get(1).and_then(|v| v.as_str().or_else(|| v.as_symbol())).unwrap_or("");
                let mut at_mm = [0.0, 0.0];
                let mut angle = 0.0;
                for ch in &items {
                    if head_name(ch) == Some("at") {
                        at_mm = [
                            nth_val(ch, 1).and_then(as_f64).unwrap_or(0.0),
                            nth_val(ch, 2).and_then(as_f64).unwrap_or(0.0),
                        ];
                        angle = nth_val(ch, 3).and_then(as_f64).unwrap_or(0.0);
                        break;
                    }
                }
                labels.push(SpatialLabelItem {
                    text: txt.to_string(),
                    label_type: h.to_string(),
                    at_mm,
                    grid_50mil: [
                        (at_mm[0] / 1.27).round() as i32,
                        (at_mm[1] / 1.27).round() as i32,
                    ],
                    angle,
                });
            }
            Some("wire") => wire_count += 1,
            _ => {}
        }
    }

    Ok(SpatialLayoutSummary {
        ok: true,
        sheet_file: sch_path.to_string_lossy().to_string(),
        blocks,
        components,
        labels,
        wire_count,
    })
}

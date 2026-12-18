//! Native interactive KiCad Eeschema CAD actions for ARC IDE.
//!
//! Coordinates atomic `.kicad_sch` S-expression mutations and `.arc-schematic-revisions` undo/redo.

use super::sch_ast::{
    fmt_f, insert_schematic_nodes, junction_sexpr, label_sexpr, no_connect_sexpr,
    publish_schematic_text, serialize_schematic_ast, snap_127,
};
use super::sch_interactive_symbol::{
    extract_lib_pin_defs, find_symbol_indices, move_symbol_property_at, mutate_symbol_pose,
    symbol_pose_and_pins,
};
use super::sch_interactive_wires::{
    apply_rubber_band_wires, delete_wire_segment_in_ast, insert_orthogonal_wire_path,
    move_wire_endpoint_in_ast, move_wire_vertex_in_ast, pts_match, slide_wire_segment_in_ast,
};
use super::sch_layout::shift_symbol;
use super::sym_lib::{arg_str, as_f64, head_name, list_items, nth_val};
use lexpr::Value;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fs;
use std::path::Path;
use tauri::command;

#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "action", rename_all = "snake_case")]
pub enum SchInteractiveAction {
    MoveSymbol {
        reference: String,
        to_x: f64,
        to_y: f64,
        rubber_band: Option<bool>,
        grid_mm: Option<f64>,
    },
    MoveGroup {
        references: Vec<String>,
        dx_mm: f64,
        dy_mm: f64,
        rubber_band: Option<bool>,
        grid_mm: Option<f64>,
    },
    RotateSymbol {
        reference: String,
        clockwise: Option<bool>,
        rubber_band: Option<bool>,
    },
    MirrorSymbol {
        reference: String,
        axis: String,
        rubber_band: Option<bool>,
    },
    DeleteSymbol {
        reference: String,
    },
    UpdateSymbolField {
        reference: String,
        field: String,
        value: String,
    },
    MoveSymbolProperty {
        reference: String,
        field: String,
        to_x: f64,
        to_y: f64,
        angle: Option<f64>,
    },
    AddWirePath {
        points: Vec<[f64; 2]>,
    },
    MoveWireEndpoint {
        old_x1: f64,
        old_y1: f64,
        old_x2: f64,
        old_y2: f64,
        endpoint_index: u8,
        new_x: f64,
        new_y: f64,
    },
    MoveWireVertex {
        old_x: f64,
        old_y: f64,
        new_x: f64,
        new_y: f64,
    },
    SlideWireSegment {
        x1: f64,
        y1: f64,
        x2: f64,
        y2: f64,
        delta_x: f64,
        delta_y: f64,
    },
    DeleteWireSegment {
        x1: f64,
        y1: f64,
        x2: f64,
        y2: f64,
    },
    UpsertLabel {
        kind: String,
        text: String,
        x: f64,
        y: f64,
        angle: Option<f64>,
        old_x: Option<f64>,
        old_y: Option<f64>,
        old_text: Option<String>,
    },
    DeleteLabel {
        text: String,
        x: f64,
        y: f64,
    },
    ToggleJunction {
        x: f64,
        y: f64,
    },
    ToggleNoConnect {
        x: f64,
        y: f64,
    },
    #[serde(alias = "restore_revision")]
    Undo {
        undo_token: String,
    },
    Redo {
        undo_token: String,
    },
    RestoreRevision {
        undo_token: String,
    },
    SetSchText {
        text: String,
        summary: Option<String>,
    },
}

#[derive(Debug, Clone, Serialize)]
pub struct SchInteractiveResult {
    pub ok: bool,
    pub revision: String,
    pub undo_token: Option<String>,
    pub summary: String,
    pub updated_sch_text: String,
}

fn sha256_hex(data: &str) -> String {
    format!("{:x}", Sha256::digest(data.as_bytes()))
}

fn at_matches(node: &Value, target: (f64, f64)) -> bool {
    list_items(node)
        .and_then(|it| {
            it.into_iter().find(|c| head_name(c) == Some("at")).and_then(|at| {
                Some(pts_match(
                    (nth_val(at, 1).and_then(as_f64)?, nth_val(at, 2).and_then(as_f64)?),
                    target,
                ))
            })
        })
        .unwrap_or(false)
}

#[command]
pub async fn ecad_interactive_sch_edit(
    file: String,
    op: SchInteractiveAction,
) -> Result<SchInteractiveResult, String> {
    let path = Path::new(&file);
    if !path
        .extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| e.eq_ignore_ascii_case("kicad_sch"))
    {
        return Err("Target file must be a .kicad_sch schematic.".into());
    }
    let canon = fs::canonicalize(path).map_err(|e| e.to_string())?;
    let source = fs::read_to_string(&canon).map_err(|e| e.to_string())?;

    if let SchInteractiveAction::SetSchText { text, summary } = op {
        lexpr::from_str(&text).map_err(|e| format!("Invalid schematic S-expression: {e}"))?;
        let after_hash = sha256_hex(&text);
        publish_schematic_text(&canon, &text, Some(&source))?;
        let sum_msg = summary.unwrap_or_else(|| "Updated schematic".into());
        if let Some(proj_dir) = canon.parent() {
            let json_path = proj_dir.join("kicad.json");
            if json_path.is_file() {
                let reg = super::kicad_json::SyncHashRegistry::new();
                let _ = super::kicad_json::decompiler::decompile_schematic_to_kicad_json(&canon, &json_path, &reg);
            }
            let _ = super::vcs::record_domain_snapshot(proj_dir, super::vcs::EcadVcsDomain::Schematic, &sum_msg);
        }
        return Ok(SchInteractiveResult {
            ok: true,
            revision: after_hash,
            undo_token: None,
            summary: sum_msg,
            updated_sch_text: text,
        });
    }

    let before_hash = sha256_hex(&source);
    let file_name = canon.file_name().ok_or("Missing schematic filename")?;
    let revisions_dir = canon
        .parent()
        .ok_or("Missing project directory")?
        .join(".arc-schematic-revisions")
        .join(file_name);

    let target_undo_token = match &op {
        SchInteractiveAction::Undo { undo_token }
        | SchInteractiveAction::Redo { undo_token }
        | SchInteractiveAction::RestoreRevision { undo_token } => Some(undo_token.clone()),
        _ => None,
    };

    if let Some(undo_token) = target_undo_token {
        let (old_hash, _) = undo_token
            .split_once('.')
            .ok_or("Invalid undo token format")?;
        let snapshot = fs::read_to_string(revisions_dir.join(&undo_token))
            .map_err(|e| format!("Cannot read revision snapshot: {e}"))?;
        let reverse_token = format!("{before_hash}.{old_hash}");
        fs::create_dir_all(&revisions_dir).map_err(|e| e.to_string())?;
        let _ = publish_schematic_text(&revisions_dir.join(&reverse_token), &source, None);
        publish_schematic_text(&canon, &snapshot, Some(&source))?;
        return Ok(SchInteractiveResult {
            ok: true,
            revision: old_hash.to_string(),
            undo_token: Some(reverse_token),
            summary: "Restored schematic revision".into(),
            updated_sch_text: snapshot,
        });
    }

    let ast = lexpr::from_str(&source).map_err(|e| format!("S-expr parse error: {e}"))?;
    let mut nodes: Vec<Value> = ast
        .list_iter()
        .map(|it| it.cloned().collect())
        .ok_or("Invalid .kicad_sch root")?;
    let lib_pins = extract_lib_pin_defs(&nodes);

    let summary = match op {
        SchInteractiveAction::MoveSymbol {
            reference,
            to_x,
            to_y,
            rubber_band,
            grid_mm,
        } => {
            let idxs = find_symbol_indices(&nodes, &reference);
            let &idx = idxs.first().ok_or_else(|| format!("Symbol '{reference}' not found"))?;
            let (ox, oy, _, _, old_pins) = symbol_pose_and_pins(&nodes[idx], &lib_pins)
                .ok_or("Cannot read symbol coordinates")?;
            let step = grid_mm.filter(|g| g.is_finite() && *g >= 0.05 && *g <= 25.4);
            let (dx, dy) = if let Some(g) = step {
                let snap_g = |v: f64| ((v / g).round() * g * 1000.0).round() / 1000.0;
                (snap_g(to_x - ox), snap_g(to_y - oy))
            } else {
                (snap_127(to_x - ox), snap_127(to_y - oy))
            };
            nodes[idx] = shift_symbol(&nodes[idx], dx, dy);
            if rubber_band.unwrap_or(true) {
                if let Some((_, _, _, _, new_pins)) = symbol_pose_and_pins(&nodes[idx], &lib_pins) {
                    apply_rubber_band_wires(&mut nodes, &old_pins, &new_pins)?;
                }
            }
            format!("Moved {reference} by ({}, {}) mm", fmt_f(dx), fmt_f(dy))
        }
        SchInteractiveAction::MoveGroup {
            references,
            dx_mm,
            dy_mm,
            rubber_band,
            grid_mm,
        } => {
            if references.is_empty() {
                return Err("MoveGroup requires at least one component reference".into());
            }
            let step = grid_mm.filter(|g| g.is_finite() && *g >= 0.05 && *g <= 25.4);
            let (dx, dy) = if let Some(g) = step {
                let snap_g = |v: f64| ((v / g).round() * g * 1000.0).round() / 1000.0;
                (snap_g(dx_mm), snap_g(dy_mm))
            } else {
                (snap_127(dx_mm), snap_127(dy_mm))
            };
            let mut moved_refs = Vec::new();
            let mut old_pins_all: Vec<(f64, f64)> = Vec::new();
            let mut new_pins_all: Vec<(f64, f64)> = Vec::new();

            for reference in &references {
                for idx in find_symbol_indices(&nodes, reference) {
                    if let Some((_, _, _, _, old_pins)) = symbol_pose_and_pins(&nodes[idx], &lib_pins) {
                        nodes[idx] = shift_symbol(&nodes[idx], dx, dy);
                        if let Some((_, _, _, _, new_pins)) = symbol_pose_and_pins(&nodes[idx], &lib_pins) {
                            old_pins_all.extend(old_pins);
                            new_pins_all.extend(new_pins);
                        }
                        moved_refs.push(reference.clone());
                    }
                }
            }
            if moved_refs.is_empty() {
                return Err("No matching symbols found for MoveGroup".into());
            }

            // Shift any interior labels, junctions, or no-connects attached directly to moved pins
            for node in nodes.iter_mut() {
                if !matches!(
                    head_name(node),
                    Some("label" | "global_label" | "hierarchical_label" | "junction" | "no_connect")
                ) {
                    continue;
                }
                let attached = old_pins_all.iter().any(|&op| at_matches(node, op));
                if attached {
                    *node = shift_symbol(node, dx, dy);
                }
            }

            if rubber_band.unwrap_or(true) && !old_pins_all.is_empty() {
                apply_rubber_band_wires(&mut nodes, &old_pins_all, &new_pins_all)?;
            }
            format!(
                "Moved block ({} component(s): {}) by ({}, {}) mm",
                moved_refs.len(),
                moved_refs.join(", "),
                fmt_f(dx),
                fmt_f(dy)
            )
        }
        SchInteractiveAction::RotateSymbol {
            reference,
            clockwise,
            rubber_band,
        } => {
            let idxs = find_symbol_indices(&nodes, &reference);
            let &idx = idxs.first().ok_or_else(|| format!("Symbol '{reference}' not found"))?;
            let (_, _, old_ang, _, old_pins) = symbol_pose_and_pins(&nodes[idx], &lib_pins)
                .ok_or("Cannot read symbol coordinates")?;
            let step = if clockwise.unwrap_or(false) { 270.0 } else { 90.0 };
            let next_ang = (old_ang + step).rem_euclid(360.0);
            nodes[idx] = mutate_symbol_pose(&nodes[idx], Some(next_ang), None)?;
            if rubber_band.unwrap_or(true) {
                if let Some((_, _, _, _, new_pins)) = symbol_pose_and_pins(&nodes[idx], &lib_pins) {
                    apply_rubber_band_wires(&mut nodes, &old_pins, &new_pins)?;
                }
            }
            format!("Rotated {reference} to {}°", fmt_f(next_ang))
        }
        SchInteractiveAction::MirrorSymbol {
            reference,
            axis,
            rubber_band,
        } => {
            let ax = if axis.eq_ignore_ascii_case("y") { "y" } else { "x" };
            let idxs = find_symbol_indices(&nodes, &reference);
            let &idx = idxs.first().ok_or_else(|| format!("Symbol '{reference}' not found"))?;
            let (_, _, _, _, old_pins) = symbol_pose_and_pins(&nodes[idx], &lib_pins)
                .ok_or("Cannot read symbol coordinates")?;
            nodes[idx] = mutate_symbol_pose(&nodes[idx], None, Some(ax))?;
            if rubber_band.unwrap_or(true) {
                if let Some((_, _, _, _, new_pins)) = symbol_pose_and_pins(&nodes[idx], &lib_pins) {
                    apply_rubber_band_wires(&mut nodes, &old_pins, &new_pins)?;
                }
            }
            format!("Mirrored {reference} across {ax}-axis")
        }
        SchInteractiveAction::DeleteSymbol { reference } => {
            let idxs = find_symbol_indices(&nodes, &reference);
            if idxs.is_empty() {
                return Err(format!("Symbol '{reference}' not found"));
            }
            for &idx in idxs.iter().rev() {
                nodes.remove(idx);
            }
            format!("Deleted symbol {reference}")
        }
        SchInteractiveAction::UpdateSymbolField {
            reference,
            field,
            value,
        } => {
            let idxs = find_symbol_indices(&nodes, &reference);
            let &idx = idxs.first().ok_or_else(|| format!("Symbol '{reference}' not found"))?;
            let mut items: Vec<Value> = list_items(&nodes[idx])
                .ok_or("Malformed symbol")?
                .into_iter()
                .cloned()
                .collect();
            for child in &mut items {
                if head_name(child) == Some("property")
                    && arg_str(child, 1).is_some_and(|k| k.eq_ignore_ascii_case(&field))
                {
                    let mut pvec: Vec<Value> = child.list_iter().unwrap().cloned().collect();
                    if pvec.len() > 2 {
                        pvec[2] = Value::string(value.clone());
                        *child = Value::list(pvec);
                    }
                }
            }
            nodes[idx] = Value::list(items);
            format!("Updated {reference}.{field} = {value}")
        }
        SchInteractiveAction::MoveSymbolProperty {
            reference,
            field,
            to_x,
            to_y,
            angle,
        } => {
            let idxs = find_symbol_indices(&nodes, &reference);
            let &idx = idxs.first().ok_or_else(|| format!("Symbol '{reference}' not found"))?;
            nodes[idx] = move_symbol_property_at(&nodes[idx], &field, to_x, to_y, angle)?;
            format!("Moved {reference}.{field} text")
        }
        SchInteractiveAction::AddWirePath { points } => {
            let count = insert_orthogonal_wire_path(&mut nodes, &points)?;
            format!("Added {count} orthogonal wire segment(s)")
        }
        SchInteractiveAction::MoveWireEndpoint {
            old_x1,
            old_y1,
            old_x2,
            old_y2,
            endpoint_index,
            new_x,
            new_y,
        } => {
            let found = move_wire_endpoint_in_ast(
                &mut nodes,
                (old_x1, old_y1, old_x2, old_y2),
                endpoint_index,
                new_x,
                new_y,
            )?;
            if !found {
                return Err("Target wire segment not found".into());
            }
            "Moved wire endpoint".into()
        }
        SchInteractiveAction::MoveWireVertex {
            old_x,
            old_y,
            new_x,
            new_y,
        } => {
            let count = move_wire_vertex_in_ast(&mut nodes, old_x, old_y, new_x, new_y)?;
            format!("Moved wire corner ({count} segments updated)")
        }
        SchInteractiveAction::SlideWireSegment {
            x1,
            y1,
            x2,
            y2,
            delta_x,
            delta_y,
        } => {
            let count = slide_wire_segment_in_ast(&mut nodes, (x1, y1, x2, y2), delta_x, delta_y)?;
            format!("Slid wire segment ({count} connected segments adjusted)")
        }
        SchInteractiveAction::DeleteWireSegment { x1, y1, x2, y2 } => {
            let removed = delete_wire_segment_in_ast(&mut nodes, (x1, y1, x2, y2));
            if removed == 0 {
                return Err("Wire segment not found".into());
            }
            format!("Deleted {removed} wire segment(s)")
        }
        SchInteractiveAction::UpsertLabel {
            kind,
            text,
            x,
            y,
            angle,
            old_x,
            old_y,
            old_text,
        } => {
            if let (Some(ox), Some(oy)) = (old_x, old_y) {
                nodes.retain(|n| {
                    if !matches!(
                        head_name(n),
                        Some("label" | "global_label" | "hierarchical_label")
                    ) {
                        return true;
                    }
                    let t_ok = old_text.as_deref().map(|ot| arg_str(n, 1) == Some(ot)).unwrap_or(true);
                    !(t_ok && at_matches(n, (ox, oy)))
                });
            }
            let expr = label_sexpr(&kind, text.trim(), x, y, angle.unwrap_or(0.0));
            insert_schematic_nodes(&mut nodes, &[expr])?;
            format!("Placed {} '{}'", kind, text.trim())
        }
        SchInteractiveAction::DeleteLabel { text, x, y } => {
            let before = nodes.len();
            nodes.retain(|n| {
                if !matches!(
                    head_name(n),
                    Some("label" | "global_label" | "hierarchical_label")
                ) {
                    return true;
                }
                let t_ok = text.is_empty()
                    || arg_str(n, 1).is_some_and(|t| t.eq_ignore_ascii_case(&text));
                !(t_ok && at_matches(n, (x, y)))
            });
            format!("Deleted {} label(s)", before.saturating_sub(nodes.len()))
        }
        SchInteractiveAction::ToggleJunction { x, y } => {
            let before = nodes.len();
            nodes.retain(|n| !(head_name(n) == Some("junction") && at_matches(n, (x, y))));
            if nodes.len() == before {
                insert_schematic_nodes(&mut nodes, &[junction_sexpr(x, y)])?;
                format!("Added junction at ({}, {})", fmt_f(x), fmt_f(y))
            } else {
                format!("Removed junction at ({}, {})", fmt_f(x), fmt_f(y))
            }
        }
        SchInteractiveAction::ToggleNoConnect { x, y } => {
            let before = nodes.len();
            nodes.retain(|n| !(head_name(n) == Some("no_connect") && at_matches(n, (x, y))));
            if nodes.len() == before {
                insert_schematic_nodes(&mut nodes, &[no_connect_sexpr(x, y)])?;
                format!("Added no-connect flag at ({}, {})", fmt_f(x), fmt_f(y))
            } else {
                format!("Removed no-connect flag at ({}, {})", fmt_f(x), fmt_f(y))
            }
        }
        SchInteractiveAction::Undo { .. }
        | SchInteractiveAction::Redo { .. }
        | SchInteractiveAction::RestoreRevision { .. }
        | SchInteractiveAction::SetSchText { .. } => unreachable!(),
    };

    let updated = serialize_schematic_ast(&nodes);
    let after_hash = sha256_hex(&updated);
    let undo_token = format!("{before_hash}.{after_hash}");
    fs::create_dir_all(&revisions_dir).map_err(|e| e.to_string())?;
    publish_schematic_text(&revisions_dir.join(&undo_token), &source, None)?;
    publish_schematic_text(&canon, &updated, Some(&source))?;
    if let Some(proj_dir) = canon.parent() {
        let json_path = proj_dir.join("kicad.json");
        if json_path.is_file() {
            let reg = super::kicad_json::SyncHashRegistry::new();
            let _ = super::kicad_json::decompiler::decompile_schematic_to_kicad_json(&canon, &json_path, &reg);
        }
        let _ = super::vcs::record_domain_snapshot(proj_dir, super::vcs::EcadVcsDomain::Schematic, &summary);
    }

    Ok(SchInteractiveResult {
        ok: true,
        revision: after_hash,
        undo_token: Some(undo_token),
        summary,
        updated_sch_text: updated,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn move_group_shifts_interior_wires_and_rubber_bands_external_wires() {
        let dir = tempfile::tempdir().unwrap();
        let sch_path = dir.path().join("block_move.kicad_sch");
        let raw = r#"(kicad_sch (version 20231120) (generator "eeschema")
  (lib_symbols
    (symbol "Device:R" (pin_numbers hide)
      (symbol "R_1_1"
        (pin passive line (at 0 3.81 270) (length 1.27) (name "~" (effects (font (size 1.27 1.27)))) (number "1" (effects (font (size 1.27 1.27)))))
        (pin passive line (at 0 -3.81 90) (length 1.27) (name "~" (effects (font (size 1.27 1.27)))) (number "2" (effects (font (size 1.27 1.27)))))
      )
    )
  )
  (symbol (lib_id "Device:R") (at 25.4 25.4 0) (uuid "r1")
    (property "Reference" "R1" (at 27.94 24.13 0))
    (property "Value" "10k" (at 27.94 26.67 0))
  )
  (symbol (lib_id "Device:R") (at 38.1 25.4 0) (uuid "r2")
    (property "Reference" "R2" (at 40.64 24.13 0))
    (property "Value" "10k" (at 40.64 26.67 0))
  )
  (wire (pts (xy 25.4 21.59) (xy 38.1 21.59)) (uuid "w_int"))
  (wire (pts (xy 38.1 29.21) (xy 50.8 29.21)) (uuid "w_ext"))
)"#;
        fs::write(&sch_path, raw).unwrap();
        let res = ecad_interactive_sch_edit(
            sch_path.to_string_lossy().into_owned(),
            SchInteractiveAction::MoveGroup {
                references: vec!["R1".into(), "R2".into()],
                dx_mm: 5.08,
                dy_mm: 5.08,
                rubber_band: Some(true),
                grid_mm: Some(1.27),
            },
        )
        .await
        .expect("MoveGroup succeeded");
        assert!(res.ok);
        // Interior wire between R1.1 (25.4,21.59) and R2.1 (38.1,21.59) moved rigidly by (+5.08, +5.08) -> (30.48, 26.67)..(43.18, 26.67)
        assert!(res.updated_sch_text.contains("(xy 30.48 26.67)"));
        assert!(res.updated_sch_text.contains("(xy 43.18 26.67)"));
        // External wire endpoint stays anchored at (50.8 29.21) with orthogonal rubber-band elbow
        assert!(res.updated_sch_text.contains("(xy 50.8 29.21)"));
    }
}

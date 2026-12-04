//! Pure-Rust standalone PCB mutation engine for ARC Circuit.
//! Intercepts direct PCB actions (`move_component`, `move_components`, `apply_placement_plan`,
//! `rotate_component`, `flip_component`, `set_board_size`, `set_copper_layers`, `set_design_rules`,
//! `add_zone`, `fill_zones`, `sync_pcb_json`, `batch`) so Pico can directly edit `.kicad_pcb`
//! and `pcb.json` without regenerating the schematic and without requiring Python `pcbnew`.

use crate::ecad::engineering::{generate_kicad_dru, write_kicad_dru_atomic};
use crate::ecad::mcp_pcb::pcb_edit;
use crate::ecad::mcp_pcb_production::execute_production_pcb_action;
use crate::ecad::mcp_pcb_sexpr_ops::atomic_write_sexpr;
use crate::ecad::pcb_json::decompile_pcb_to_pcb_json;
use crate::ecad::pcb_json::schema::pcb_json_path_for_pcb;
use crate::pcb::model::PcbBoard;
use crate::pcb::sexpr::{parse_sexpr, SExprNode};
use crate::pcb::transform_engine::{
    apply_atomic_footprint_transforms_to_pcb_text, FootprintTransformRequest,
};
use crate::studio_pcb_json_sync::{autoroute_standalone, sync_pcb_json_standalone};
use serde_json::{json, Value};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};

pub(crate) fn load_board(pcb_path: &Path) -> Result<(String, PcbBoard), String> {
    let raw = fs::read_to_string(pcb_path)
        .map_err(|e| format!("Failed reading .kicad_pcb '{}': {}", pcb_path.display(), e))?;
    let ast = parse_sexpr(&raw).map_err(|e| format!("Invalid .kicad_pcb S-expr: {e}"))?;
    let board = PcbBoard::from_ast(&ast)?;
    Ok((raw, board))
}

pub(crate) fn atomic_write_text(target: &Path, text: &str) -> Result<(), String> {
    let parent = target.parent().unwrap_or_else(|| Path::new("."));
    let mut tmp = tempfile::NamedTempFile::new_in(parent).map_err(|e| e.to_string())?;
    tmp.write_all(text.as_bytes()).map_err(|e| e.to_string())?;
    tmp.as_file().sync_all().map_err(|e| e.to_string())?;
    tmp.persist(target).map_err(|e| e.to_string())?;
    Ok(())
}

pub(crate) fn normalize_side(raw: Option<&str>) -> Option<String> {
    let s = raw?.trim().to_ascii_lowercase();
    match s.as_str() {
        "b.cu" | "bottom" | "back" | "b" => Some("bottom".to_string()),
        "f.cu" | "top" | "front" | "f" => Some("top".to_string()),
        _ => None,
    }
}

fn refresh_pcb_json_if_present(pcb_path: &Path) {
    let json_path = pcb_json_path_for_pcb(pcb_path);
    if json_path.is_file() {
        let _ = decompile_pcb_to_pcb_json(pcb_path);
    }
}

fn normalize_deg(deg: f64) -> f64 {
    let mut a = deg % 360.0;
    if a < 0.0 {
        a += 360.0;
    }
    (a * 100.0).round() / 100.0
}

fn apply_transforms_and_save(
    pcb_path: &Path,
    raw_pcb: &str,
    reqs: &[FootprintTransformRequest],
    keep_vias: bool,
) -> Result<Value, String> {
    if reqs.is_empty() {
        return Ok(json!({
            "ok": true,
            "engine": "rust_transform_engine",
            "applied_count": 0,
            "updated_refs": [],
            "flipped_refs": [],
        }));
    }
    let (patched, updated_refs, flipped_refs, moved_ko, moved_vias, stripped_zones) =
        apply_atomic_footprint_transforms_to_pcb_text(raw_pcb, reqs, keep_vias);
    atomic_write_text(pcb_path, &patched)?;
    refresh_pcb_json_if_present(pcb_path);
    Ok(json!({
        "ok": true,
        "engine": "rust_transform_engine",
        "pcb_path": pcb_path.to_string_lossy(),
        "applied_count": updated_refs.len(),
        "updated_refs": updated_refs,
        "flipped_refs": flipped_refs,
        "moved_keepout_zones": moved_ko,
        "moved_vias": moved_vias,
        "stripped_filled_zones": stripped_zones,
    }))
}

fn build_transform_from_item(
    board: &PcbBoard,
    item: &Value,
) -> Result<FootprintTransformRequest, String> {
    let reference = item
        .get("reference")
        .or_else(|| item.get("ref"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "Missing component 'reference' (or 'ref')".to_string())?;
    let current = board
        .footprints
        .iter()
        .find(|fp| fp.reference.eq_ignore_ascii_case(reference))
        .ok_or_else(|| format!("Component '{}' not found on PCB", reference))?;

    let dx = item.get("dx").or_else(|| item.get("dx_mm")).and_then(Value::as_f64).unwrap_or(0.0);
    let dy = item.get("dy").or_else(|| item.get("dy_mm")).and_then(Value::as_f64).unwrap_or(0.0);
    let x = item
        .get("x")
        .or_else(|| item.get("x_mm"))
        .and_then(Value::as_f64)
        .unwrap_or(current.x + dx);
    let y = item
        .get("y")
        .or_else(|| item.get("y_mm"))
        .and_then(Value::as_f64)
        .unwrap_or(current.y + dy);

    let d_rot_opt = item
        .get("d_rotation_deg")
        .or_else(|| item.get("delta_rotation_deg"))
        .or_else(|| item.get("d_rot"))
        .and_then(Value::as_f64);
    let rot_opt = item
        .get("rotation")
        .or_else(|| item.get("rotation_deg"))
        .or_else(|| item.get("angle"))
        .or_else(|| item.get("rot"))
        .and_then(Value::as_f64);
    let relative = item.get("relative").and_then(Value::as_bool).unwrap_or(false);
    let rotation = if let Some(dr) = d_rot_opt {
        normalize_deg(current.kicad_ccw_rotation_deg() + dr)
    } else {
        match rot_opt {
            Some(r) if relative => normalize_deg(current.kicad_ccw_rotation_deg() + r),
            Some(r) => normalize_deg(r),
            None => current.kicad_ccw_rotation_deg(),
        }
    };

    let side = normalize_side(
        item.get("side")
            .or_else(|| item.get("target_side"))
            .or_else(|| item.get("layer"))
            .and_then(Value::as_str),
    );

    Ok(FootprintTransformRequest {
        reference: current.reference.clone(),
        x,
        y,
        rotation,
        side,
    })
}

fn is_edge_cuts_graphic(node: &SExprNode) -> bool {
    let Some(tag) = node.tag_name() else {
        return false;
    };
    if !matches!(tag, "gr_rect" | "gr_line" | "gr_arc" | "gr_poly" | "gr_circle") {
        return false;
    }
    node.find_child("layer")
        .and_then(|l| l.children().get(1))
        .and_then(SExprNode::as_str)
        .map(|s| s.eq_ignore_ascii_case("Edge.Cuts"))
        .unwrap_or(false)
}

fn build_edge_cuts_nodes(
    w: f64,
    h: f64,
    ox: f64,
    oy: f64,
    corner_r: f64,
) -> Result<Vec<SExprNode>, String> {
    let r = corner_r.clamp(0.0, (w.min(h) * 0.45).max(0.0));
    let (x1, y1, x2, y2) = (ox, oy, ox + w, oy + h);
    let raw_nodes = if r >= 0.1 {
        let diag = r * (1.0 - std::f64::consts::FRAC_1_SQRT_2);
        format!(
            concat!(
                "(edges\n",
                "  (gr_line (start {x1r:.4} {y1:.4}) (end {x2r:.4} {y1:.4}) (stroke (width 0.1) (type default)) (layer \"Edge.Cuts\") (uuid \"{u1}\"))\n",
                "  (gr_arc (start {x2r:.4} {y1:.4}) (mid {x2d:.4} {y1d:.4}) (end {x2:.4} {y1r:.4}) (stroke (width 0.1) (type default)) (layer \"Edge.Cuts\") (uuid \"{u2}\"))\n",
                "  (gr_line (start {x2:.4} {y1r:.4}) (end {x2:.4} {y2r:.4}) (stroke (width 0.1) (type default)) (layer \"Edge.Cuts\") (uuid \"{u3}\"))\n",
                "  (gr_arc (start {x2:.4} {y2r:.4}) (mid {x2d:.4} {y2d:.4}) (end {x2r:.4} {y2:.4}) (stroke (width 0.1) (type default)) (layer \"Edge.Cuts\") (uuid \"{u4}\"))\n",
                "  (gr_line (start {x2r:.4} {y2:.4}) (end {x1r:.4} {y2:.4}) (stroke (width 0.1) (type default)) (layer \"Edge.Cuts\") (uuid \"{u5}\"))\n",
                "  (gr_arc (start {x1r:.4} {y2:.4}) (mid {x1d:.4} {y2d:.4}) (end {x1:.4} {y2r:.4}) (stroke (width 0.1) (type default)) (layer \"Edge.Cuts\") (uuid \"{u6}\"))\n",
                "  (gr_line (start {x1:.4} {y2r:.4}) (end {x1:.4} {y1r:.4}) (stroke (width 0.1) (type default)) (layer \"Edge.Cuts\") (uuid \"{u7}\"))\n",
                "  (gr_arc (start {x1:.4} {y1r:.4}) (mid {x1d:.4} {y1d:.4}) (end {x1r:.4} {y1:.4}) (stroke (width 0.1) (type default)) (layer \"Edge.Cuts\") (uuid \"{u8}\"))\n",
                ")"
            ),
            x1 = x1, y1 = y1, x2 = x2, y2 = y2,
            x1r = x1 + r, x2r = x2 - r, y1r = y1 + r, y2r = y2 - r,
            x1d = x1 + diag, x2d = x2 - diag, y1d = y1 + diag, y2d = y2 - diag,
            u1 = uuid::Uuid::new_v4(), u2 = uuid::Uuid::new_v4(),
            u3 = uuid::Uuid::new_v4(), u4 = uuid::Uuid::new_v4(),
            u5 = uuid::Uuid::new_v4(), u6 = uuid::Uuid::new_v4(),
            u7 = uuid::Uuid::new_v4(), u8 = uuid::Uuid::new_v4(),
        )
    } else {
        format!(
            "(edges (gr_rect (start {x1:.4} {y1:.4}) (end {x2:.4} {y2:.4}) (stroke (width 0.1) (type default)) (fill no) (layer \"Edge.Cuts\") (uuid \"{u}\")))",
            u = uuid::Uuid::new_v4()
        )
    };
    let parsed = parse_sexpr(&raw_nodes).map_err(|e| format!("Failed building Edge.Cuts AST: {e}"))?;
    Ok(parsed.children().iter().skip(1).cloned().collect())
}

pub fn set_board_size_native(pcb_path: &Path, params: &Value) -> Result<Value, String> {
    let w = params.get("width_mm").or_else(|| params.get("width")).and_then(Value::as_f64)
        .ok_or_else(|| "set_board_size requires numeric 'width_mm'".to_string())?;
    let h = params.get("height_mm").or_else(|| params.get("height")).and_then(Value::as_f64)
        .ok_or_else(|| "set_board_size requires numeric 'height_mm'".to_string())?;
    if w < 5.0 || h < 5.0 || w > 1000.0 || h > 1000.0 {
        return Err(format!("Board size {}x{} mm is out of range (5..1000 mm)", w, h));
    }
    let ox = params.get("origin_x_mm").and_then(Value::as_f64).unwrap_or(0.0);
    let oy = params.get("origin_y_mm").and_then(Value::as_f64).unwrap_or(0.0);
    let cr = params.get("corner_radius_mm").and_then(Value::as_f64).unwrap_or(0.0);

    let raw = fs::read_to_string(pcb_path)
        .map_err(|e| format!("Failed reading .kicad_pcb '{}': {}", pcb_path.display(), e))?;
    let mut ast = parse_sexpr(&raw).map_err(|e| format!("Invalid .kicad_pcb S-expr: {e}"))?;
    let new_edges = build_edge_cuts_nodes(w, h, ox, oy, cr)?;
    if let Some(children) = ast.children_mut() {
        children.retain(|node| !is_edge_cuts_graphic(node));
        children.extend(new_edges);
    }
    atomic_write_sexpr(pcb_path, &ast)?;
    refresh_pcb_json_if_present(pcb_path);
    Ok(json!({
        "ok": true,
        "engine": "rust_sexpr_board_resize",
        "pcb_path": pcb_path.to_string_lossy(),
        "width_mm": w,
        "height_mm": h,
        "origin_x_mm": ox,
        "origin_y_mm": oy,
        "corner_radius_mm": cr,
    }))
}

fn set_copper_layers_native(pcb_path: &Path, params: &Value) -> Result<Value, String> {
    let count = params
        .get("layers")
        .or_else(|| params.get("copper_layers"))
        .or_else(|| params.get("count"))
        .and_then(Value::as_u64)
        .unwrap_or(2);
    if !matches!(count, 2 | 4) {
        return Err(format!("Unsupported copper layer count {} (expected 2 or 4)", count));
    }
    let inner = if count == 4 {
        "  (4 \"In1.Cu\" power)\n  (6 \"In2.Cu\" power)\n"
    } else {
        ""
    };
    let layers_block = format!(
        "(layers\n  (0 \"F.Cu\" signal)\n{inner}  (2 \"B.Cu\" signal)\n\
         (9 \"F.Adhes\" user \"F.Adhesive\") (11 \"B.Adhes\" user \"B.Adhesive\")\n\
         (13 \"F.Paste\" user) (15 \"B.Paste\" user)\n\
         (5 \"F.SilkS\" user \"F.Silkscreen\") (7 \"B.SilkS\" user \"B.Silkscreen\")\n\
         (1 \"F.Mask\" user) (3 \"B.Mask\" user)\n\
         (17 \"Dwgs.User\" user \"User.Drawings\") (19 \"Cmts.User\" user \"User.Comments\")\n\
         (21 \"Eco1.User\" user \"User.Eco1\") (23 \"Eco2.User\" user \"User.Eco2\")\n\
         (25 \"Edge.Cuts\" user) (27 \"Margin\" user)\n\
         (31 \"F.CrtYd\" user \"F.Courtyard\") (29 \"B.CrtYd\" user \"B.Courtyard\")\n\
         (35 \"F.Fab\" user) (33 \"B.Fab\" user))"
    );
    let raw = fs::read_to_string(pcb_path)
        .map_err(|e| format!("Failed reading .kicad_pcb '{}': {}", pcb_path.display(), e))?;
    let mut ast = parse_sexpr(&raw).map_err(|e| format!("Invalid .kicad_pcb S-expr: {e}"))?;
    let parsed_layers = parse_sexpr(&layers_block).map_err(|e| e.to_string())?;
    if let Some(children) = ast.children_mut() {
        if let Some(idx) = children.iter().position(|n| n.tag_name() == Some("layers")) {
            children[idx] = parsed_layers;
        }
    }
    atomic_write_sexpr(pcb_path, &ast)?;
    refresh_pcb_json_if_present(pcb_path);
    Ok(json!({
        "ok": true,
        "engine": "rust_sexpr_stackup",
        "pcb_path": pcb_path.to_string_lossy(),
        "copper_layers": count,
    }))
}

fn set_design_rules_native(pcb_path: &Path, params: &Value) -> Result<Value, String> {
    let profile = params.get("profile").and_then(Value::as_str).unwrap_or("jlcpcb_2layer");
    let mut dru = generate_kicad_dru(profile);
    if let Some(clr) = params.get("clearance_mm").and_then(Value::as_f64) {
        dru.push_str(&format!("\n(rule \"arc_custom_clearance\"\n  (constraint clearance (min {:.3}mm))\n)\n", clr.max(0.1)));
    }
    if let Some(tw) = params.get("track_width_mm").and_then(Value::as_f64) {
        dru.push_str(&format!("\n(rule \"arc_custom_track\"\n  (constraint track_width (min {:.3}mm))\n)\n", tw.max(0.1)));
    }
    if let Some(via_d) = params.get("via_diameter_mm").or_else(|| params.get("via_size_mm")).and_then(Value::as_f64) {
        dru.push_str(&format!("\n(rule \"arc_custom_via\"\n  (constraint via_diameter (min {:.3}mm))\n)\n", via_d.max(0.3)));
    }
    let dru_path = pcb_path.with_extension("kicad_dru");
    let written = write_kicad_dru_atomic(&dru_path, &dru)?;
    Ok(json!({
        "ok": true,
        "engine": "rust_dru_rules",
        "dru_path": written,
        "profile": profile,
    }))
}

/// Pure-Rust standalone dispatcher for all `kicad_pcb_edit` actions.
pub fn execute_standalone_pcb_edit(
    pcb_path: &Path,
    action: &str,
    params: &Value,
) -> Result<Value, String> {
    match action {
        "batch" => {
            let ops = params
                .get("operations")
                .or_else(|| params.get("ops"))
                .or_else(|| params.get("steps"))
                .and_then(Value::as_array)
                .ok_or_else(|| "batch requires an 'operations' or 'steps' array".to_string())?;
            let mut results = Vec::with_capacity(ops.len());
            for op in ops {
                let sub_action = op
                    .get("action")
                    .and_then(Value::as_str)
                    .ok_or_else(|| "Each batch operation requires 'action'".to_string())?;
                let mut merged = serde_json::Map::new();
                if let Some(obj) = op.as_object() {
                    for (k, v) in obj {
                        if k != "action" && k != "params" { merged.insert(k.clone(), v.clone()); }
                    }
                }
                if let Some(nested) = op.get("params").and_then(Value::as_object) {
                    for (k, v) in nested { merged.insert(k.clone(), v.clone()); }
                }
                let res = execute_standalone_pcb_edit(pcb_path, sub_action, &Value::Object(merged))?;
                results.push(json!({ "action": sub_action, "result": res }));
            }
            Ok(json!({ "ok": true, "count": results.len(), "results": results }))
        }
        "move_component" | "move_rotate_footprint" | "nudge_footprint" | "place_footprint" => {
            let (raw, board) = load_board(pcb_path)?;
            if let Some(items) = params
                .get("moves")
                .or_else(|| params.get("placements"))
                .or_else(|| params.get("components"))
                .or_else(|| params.get("items"))
                .and_then(Value::as_array)
            {
                let mut reqs = Vec::with_capacity(items.len());
                for item in items {
                    reqs.push(build_transform_from_item(&board, item)?);
                }
                let keep_vias = params.get("keep_vias").and_then(Value::as_bool).unwrap_or(false);
                return apply_transforms_and_save(pcb_path, &raw, &reqs, keep_vias);
            }
            if action == "place_footprint" {
                let ref_str = params.get("reference").or_else(|| params.get("ref")).and_then(Value::as_str).unwrap_or("");
                let exists = !ref_str.is_empty() && board.footprints.iter().any(|fp| fp.reference.eq_ignore_ascii_case(ref_str));
                if !exists {
                    return pcb_edit(pcb_path, action, params);
                }
            }
            let req = build_transform_from_item(&board, params)?;
            let keep_vias = params.get("keep_vias").and_then(Value::as_bool).unwrap_or(false);
            apply_transforms_and_save(pcb_path, &raw, &[req], keep_vias)
        }
        "move_components" | "move_footprints" | "apply_placement_plan" => {
            let items = params
                .get("moves")
                .or_else(|| params.get("placements"))
                .or_else(|| params.get("components"))
                .or_else(|| params.get("items"))
                .and_then(Value::as_array)
                .ok_or_else(|| format!("{} requires a 'moves' or 'components' array", action))?;
            let (raw, board) = load_board(pcb_path)?;
            let mut reqs = Vec::with_capacity(items.len());
            for item in items {
                reqs.push(build_transform_from_item(&board, item)?);
            }
            let keep_vias = params.get("keep_vias").and_then(Value::as_bool).unwrap_or(false);
            apply_transforms_and_save(pcb_path, &raw, &reqs, keep_vias)
        }
        "rotate_component" | "rotate_footprint" => {
            let (raw, board) = load_board(pcb_path)?;
            let reference = params.get("reference").or_else(|| params.get("ref")).and_then(Value::as_str)
                .ok_or_else(|| "rotate_component requires 'reference' (or 'ref')".to_string())?;
            let current = board
                .footprints
                .iter()
                .find(|fp| fp.reference.eq_ignore_ascii_case(reference))
                .ok_or_else(|| format!("Component '{}' not found on PCB", reference))?;
            let d_rot = params.get("d_rotation_deg").or_else(|| params.get("delta_rotation_deg")).and_then(Value::as_f64);
            let angle = d_rot.or_else(|| params.get("angle").or_else(|| params.get("rotation")).or_else(|| params.get("rotation_deg")).and_then(Value::as_f64)).unwrap_or(90.0);
            let relative = d_rot.is_some() || params.get("relative").and_then(Value::as_bool).unwrap_or(false);
            let new_rot = if relative {
                normalize_deg(current.kicad_ccw_rotation_deg() + angle)
            } else {
                normalize_deg(angle)
            };
            let req = FootprintTransformRequest {
                reference: current.reference.clone(),
                x: current.x,
                y: current.y,
                rotation: new_rot,
                side: None,
            };
            apply_transforms_and_save(pcb_path, &raw, &[req], false)
        }
        "flip_component" | "flip_footprint" => {
            let (raw, board) = load_board(pcb_path)?;
            let reference = params.get("reference").or_else(|| params.get("ref")).and_then(Value::as_str)
                .ok_or_else(|| "flip_component requires 'reference' (or 'ref')".to_string())?;
            let current = board.footprints.iter().find(|fp| fp.reference.eq_ignore_ascii_case(reference))
                .ok_or_else(|| format!("Component '{}' not found on PCB", reference))?;
            let target_side = normalize_side(params.get("side").or_else(|| params.get("target_side")).or_else(|| params.get("layer")).and_then(Value::as_str))
                .unwrap_or_else(|| if current.layer.eq_ignore_ascii_case("B.Cu") { "top".into() } else { "bottom".into() });
            let req = FootprintTransformRequest {
                reference: current.reference.clone(),
                x: current.x,
                y: current.y,
                rotation: current.kicad_ccw_rotation_deg(),
                side: Some(target_side),
            };
            apply_transforms_and_save(pcb_path, &raw, &[req], false)
        }
        "list_footprints" => {
            let (_, board) = load_board(pcb_path)?;
            let fps: Vec<Value> = board.footprints.iter().map(|fp| json!({
                "ref": fp.reference,
                "value": fp.value,
                "footprint": fp.library_link,
                "x": (fp.x * 1000.0).round() / 1000.0,
                "y": (fp.y * 1000.0).round() / 1000.0,
                "rot": fp.kicad_ccw_rotation_deg(),
                "layer": fp.layer,
                "pad_count": fp.pads.len(),
            })).collect();
            Ok(json!({ "ok": true, "count": fps.len(), "footprints": fps }))
        }
        "align_footprints" => {
            let (raw, board) = load_board(pcb_path)?;
            let refs: Vec<String> = params.get("refs").and_then(Value::as_array)
                .ok_or("align_footprints requires 'refs' array")?
                .iter().filter_map(|v| v.as_str().map(str::to_string)).collect();
            if refs.is_empty() { return Err("align_footprints requires at least 1 ref".into()); }
            let axis = params.get("axis").and_then(Value::as_str).unwrap_or("x").to_ascii_lowercase();
            let mut found = Vec::new();
            for r in &refs {
                if let Some(fp) = board.footprints.iter().find(|f| f.reference.eq_ignore_ascii_case(r)) {
                    found.push(fp);
                }
            }
            if found.is_empty() { return Err("No matching footprints found for align_footprints".into()); }
            let anchor_x = params.get("x_mm").or_else(|| params.get("x")).and_then(Value::as_f64).unwrap_or(found[0].x);
            let anchor_y = params.get("y_mm").or_else(|| params.get("y")).and_then(Value::as_f64).unwrap_or(found[0].y);
            let spacing = params.get("spacing_mm").and_then(Value::as_f64);
            let reqs: Vec<FootprintTransformRequest> = found.iter().enumerate().map(|(i, fp)| {
                let (nx, ny) = if axis == "y" {
                    (anchor_x, spacing.map(|s| anchor_y + s * (i as f64)).unwrap_or(fp.y))
                } else {
                    (spacing.map(|s| anchor_x + s * (i as f64)).unwrap_or(fp.x), anchor_y)
                };
                FootprintTransformRequest { reference: fp.reference.clone(), x: nx, y: ny, rotation: fp.kicad_ccw_rotation_deg(), side: None }
            }).collect();
            apply_transforms_and_save(pcb_path, &raw, &reqs, false)
        }
        "delete_traces" => {
            let raw = fs::read_to_string(pcb_path).map_err(|e| e.to_string())?;
            let mut ast = parse_sexpr(&raw).map_err(|e| e.to_string())?;
            let net_filter = params.get("net_name").and_then(Value::as_str).map(|s| s.to_ascii_lowercase());
            let include_vias = params.get("include_vias").and_then(Value::as_bool).unwrap_or(true);
            let mut removed = 0usize;
            if let Some(children) = ast.children_mut() {
                let before = children.len();
                children.retain(|node| {
                    let tag = node.tag_name().unwrap_or("");
                    let is_copper = tag == "segment" || tag == "arc" || (include_vias && tag == "via");
                    if !is_copper { return true; }
                    if let Some(ref nf) = net_filter {
                        let s = node.serialize_pretty(0).to_ascii_lowercase();
                        !s.contains(nf)
                    } else {
                        false
                    }
                });
                removed = before.saturating_sub(children.len());
            }
            atomic_write_sexpr(pcb_path, &ast)?;
            refresh_pcb_json_if_present(pcb_path);
            Ok(json!({ "ok": true, "engine": "rust_sexpr_traces", "removed_count": removed }))
        }
        "autoroute" | "auto_route" | "autoroute_board" => autoroute_standalone(pcb_path, params),
        "set_board_size" => set_board_size_native(pcb_path, params),
        "set_copper_layers" => set_copper_layers_native(pcb_path, params),
        "set_design_rules" => set_design_rules_native(pcb_path, params),
        "add_zone" | "fill_zones" => {
            let mut p = if params.is_object() { params.clone() } else { json!({}) };
            if let Some(obj) = p.as_object_mut() {
                obj.entry("apply".to_string()).or_insert_with(|| json!(true));
            }
            execute_production_pcb_action(pcb_path, "pour_empty_space_gnd_flood", &p)
        }
        "sync_pcb_json" => {
            let json_path = params.get("json_path").and_then(Value::as_str).map(PathBuf::from)
                .unwrap_or_else(|| pcb_json_path_for_pcb(pcb_path));
            let auto_place = params.get("auto_place").and_then(Value::as_bool).unwrap_or(false);
            let autoroute = params.get("autoroute").and_then(Value::as_bool).unwrap_or(false);
            let run_verify = params.get("run_verify").and_then(Value::as_bool).unwrap_or(false);
            let res = sync_pcb_json_standalone(&json_path, auto_place, autoroute, run_verify)?;
            Ok(json!({ "ok": res.status == "SYNCED", "data": res }))
        }
        _ => pcb_edit(pcb_path, action, params),
    }
}

//! Structured Pure-Rust S-Expression AST Operations, Decoupling Audit & Layer Inspection.
//! Provides atomic, schema-validated S-expr reads/writes (`gr_text`, `footprint`, `segment`)
//! and a pure-Rust AST context extractor matching `kicad_pcb_ast.py`.

use crate::pcb::chamfer::find_sharp_corners;
use crate::pcb::geometry::BoardGeometryEngine;
use crate::pcb::model::{FootprintSemantic, PcbSemanticModel};
use crate::pcb::placement::DeterministicPlacer;
use crate::pcb::sexpr::{parse_sexpr, SExprNode};
use crate::pcb::sexpr_linter::lint_raw_and_semantic_pcb;
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap};
use std::fs;
use std::io::Write;
use std::path::Path;

pub fn canonical_kicad_layer(raw: &str) -> String {
    let t = raw.trim();
    match t.to_ascii_lowercase().as_str() {
        "f.cu" | "top" | "front" => "F.Cu".into(),
        "b.cu" | "bottom" | "back" => "B.Cu".into(),
        "in1.cu" => "In1.Cu".into(),
        "in2.cu" => "In2.Cu".into(),
        "f.mask" | "top_mask" => "F.Mask".into(),
        "b.mask" | "bottom_mask" => "B.Mask".into(),
        "f.silks" | "f.silkscreen" | "top_silk" | "silk" => "F.SilkS".into(),
        "b.silks" | "b.silkscreen" | "bottom_silk" => "B.SilkS".into(),
        "f.paste" => "F.Paste".into(),
        "b.paste" => "B.Paste".into(),
        "f.fab" => "F.Fab".into(),
        "b.fab" => "B.Fab".into(),
        "dwgs.user" | "user.drawings" => "Dwgs.User".into(),
        "cmts.user" | "user.comments" => "Cmts.User".into(),
        "eco1.user" | "user.eco1" => "Eco1.User".into(),
        "edge.cuts" => "Edge.Cuts".into(),
        _ => t.to_string(),
    }
}

pub fn atomic_write_sexpr(pcb_path: &Path, ast: &SExprNode) -> Result<(), String> {
    let serialized = ast.serialize_pretty(0);
    // Parse back + hydrate semantic model before touching target file
    let check_ast = parse_sexpr(&serialized).map_err(|e| format!("AST re-parse failed: {e}"))?;
    let _check_board = PcbSemanticModel::from_ast(&check_ast)?;
    let parent = pcb_path.parent().unwrap_or_else(|| Path::new("."));
    let mut tmp = tempfile::NamedTempFile::new_in(parent).map_err(|e| e.to_string())?;
    tmp.write_all(serialized.as_bytes()).map_err(|e| e.to_string())?;
    tmp.as_file().sync_all().map_err(|e| e.to_string())?;
    tmp.persist(pcb_path).map_err(|e| e.to_string())?;
    Ok(())
}

pub fn audit_ic_decoupling(model: &PcbSemanticModel, max_dist_mm: f64) -> Value {
    let caps: Vec<&FootprintSemantic> = model
        .footprints
        .iter()
        .filter(|fp| {
            let r = fp.reference.to_ascii_uppercase();
            let v = fp.value.to_ascii_uppercase();
            r.starts_with('C') || v.contains("UF") || v.contains("NF") || v.contains("PF")
        })
        .collect();

    let mut flagged = Vec::new();
    let mut checked_power_pins = 0usize;

    for fp in &model.footprints {
        if fp.pads.len() < 6 {
            continue;
        }
        let r_up = fp.reference.to_ascii_uppercase();
        if r_up.starts_with('J') || r_up.starts_with("TP") || r_up.starts_with('H') {
            continue;
        }
        for pad in &fp.pads {
            if pad.net_id == 0 {
                continue;
            }
            let net_up = pad.net_name.to_ascii_uppercase();
            let is_pwr = net_up.contains("VCC")
                || net_up.contains("VDD")
                || net_up.contains("3V3")
                || net_up.contains("5V")
                || net_up.contains("VBUS")
                || net_up.contains("VIN")
                || net_up.contains("VBAT");
            if !is_pwr {
                continue;
            }
            checked_power_pins += 1;
            let ic_pad_pos = fp.world_pad_center(pad);
            let mut best_dist = f64::INFINITY;
            let mut best_cap = String::new();
            for cap in &caps {
                if let Some(cap_pad) = cap.pads.iter().find(|cp| cp.net_id == pad.net_id) {
                    let d = ic_pad_pos.dist(cap.world_pad_center(cap_pad));
                    if d < best_dist {
                        best_dist = d;
                        best_cap = cap.reference.clone();
                    }
                }
            }
            if best_dist > max_dist_mm {
                flagged.push(json!({
                    "ic_ref": fp.reference,
                    "pad": pad.number,
                    "net": pad.net_name,
                    "nearest_cap": if best_cap.is_empty() { Value::Null } else { json!(best_cap) },
                    "distance_mm": if best_dist.is_finite() { json!((best_dist * 100.0).round() / 100.0) } else { json!(999.0) },
                    "limit_mm": max_dist_mm,
                }));
            }
        }
    }

    json!({
        "checked_ic_power_pins": checked_power_pins,
        "missing_or_far_count": flagged.len(),
        "passed": flagged.is_empty(),
        "issues": flagged,
    })
}

pub fn build_rust_ast_context(pcb_path: &Path) -> Result<Value, String> {
    let raw = fs::read_to_string(pcb_path).map_err(|e| format!("Failed reading PCB: {e}"))?;
    let ast = parse_sexpr(&raw).map_err(|e| e.to_string())?;
    let model = PcbSemanticModel::from_ast(&ast)?;
    let geom = BoardGeometryEngine::audit_board_outline(&model);
    let bb = geom.bounding_box;
    let has_bounds = bb.width() > 2.0 && bb.height() > 2.0;

    let mut oob_refs = Vec::new();
    let mut fps_out = Vec::new();
    for fp in &model.footprints {
        let cb = DeterministicPlacer::courtyard_box(fp.x, fp.y, fp.rotation, fp);
        let oob = has_bounds && !bb.contains_box(&cb, 0.05);
        if oob {
            oob_refs.push(fp.reference.clone());
        }
        fps_out.push(json!({
            "ref": fp.reference,
            "val": fp.value,
            "fp": fp.library_link,
            "x": (fp.x * 100.0).round() / 100.0,
            "y": (fp.y * 100.0).round() / 100.0,
            "rot": (fp.rotation * 10.0).round() / 10.0,
            "layer": fp.layer,
            "bbox": [
                (cb.min_x * 100.0).round() / 100.0,
                (cb.min_y * 100.0).round() / 100.0,
                (cb.max_x * 100.0).round() / 100.0,
                (cb.max_y * 100.0).round() / 100.0,
            ],
            "out_of_board": oob,
            "pad_count": fp.pads.len(),
        }));
    }

    let mut net_pads: BTreeMap<String, Vec<String>> = BTreeMap::new();
    for fp in &model.footprints {
        for pad in &fp.pads {
            if !pad.net_name.is_empty() && !pad.net_name.starts_with("unconnected-") {
                net_pads
                    .entry(pad.net_name.clone())
                    .or_default()
                    .push(format!("{}.{}", fp.reference, pad.number));
            }
        }
    }
    let filtered_nets: BTreeMap<String, Vec<String>> = net_pads
        .into_iter()
        .filter(|(_, v)| v.len() >= 2)
        .collect();

    let (rem_90, rem_acute, sharp_hits) = find_sharp_corners(&model, 30);
    let decap = audit_ic_decoupling(&model, 6.0);
    let board_texts: Vec<Value> = model
        .silk_texts
        .iter()
        .filter(|t| t.category == "user")
        .take(120)
        .map(|t| {
            json!({
                "text": t.text,
                "layer": t.layer,
                "x": (t.x * 100.0).round() / 100.0,
                "y": (t.y * 100.0).round() / 100.0,
                "rot": (t.rotation * 10.0).round() / 10.0,
                "height": (t.height * 100.0).round() / 100.0,
                "mirrored": t.mirrored,
            })
        })
        .collect();

    let layers: Vec<String> = model.layers.iter().map(|l| l.canonical_name.clone()).collect();
    Ok(json!({
        "board_mm": {
            "x0": (bb.min_x * 100.0).round() / 100.0,
            "y0": (bb.min_y * 100.0).round() / 100.0,
            "w": (bb.width() * 100.0).round() / 100.0,
            "h": (bb.height() * 100.0).round() / 100.0,
        },
        "layers": layers,
        "counts": {
            "footprints": fps_out.len(),
            "segments": model.segments.len(),
            "vias": model.vias.len(),
            "zones": model.zones.len(),
            "texts": board_texts.len(),
            "out_of_board": oob_refs.len(),
            "ninety_deg_corners": rem_90,
            "acute_corners": rem_acute,
        },
        "out_of_board_refs": oob_refs,
        "footprints": fps_out,
        "board_texts": board_texts,
        "sharp_corners": sharp_hits,
        "decap_audit": decap,
        "nets": filtered_nets,
    }))
}

fn build_gr_text_node(
    text: &str,
    x: f64,
    y: f64,
    rot: f64,
    layer: &str,
    height: f64,
    thickness: f64,
    mirrored: bool,
    knockout: bool,
    uid: &str,
) -> SExprNode {
    let mut layer_items = vec![SExprNode::Atom("layer".into()), SExprNode::Quoted(layer.into())];
    if knockout {
        layer_items.push(SExprNode::Atom("knockout".into()));
    }
    let mut eff_items = vec![
        SExprNode::Atom("effects".into()),
        SExprNode::List(vec![
            SExprNode::Atom("font".into()),
            SExprNode::List(vec![
                SExprNode::Atom("size".into()),
                SExprNode::Atom(format!("{height:.3}")),
                SExprNode::Atom(format!("{height:.3}")),
            ]),
            SExprNode::List(vec![
                SExprNode::Atom("thickness".into()),
                SExprNode::Atom(format!("{thickness:.3}")),
            ]),
        ]),
    ];
    if mirrored {
        eff_items.push(SExprNode::List(vec![
            SExprNode::Atom("justify".into()),
            SExprNode::Atom("mirror".into()),
        ]));
    }
    SExprNode::List(vec![
        SExprNode::Atom("gr_text".into()),
        SExprNode::Quoted(text.into()),
        SExprNode::List(vec![
            SExprNode::Atom("at".into()),
            SExprNode::Atom(format!("{x:.4}")),
            SExprNode::Atom(format!("{y:.4}")),
            SExprNode::Atom(format!("{rot:.2}")),
        ]),
        SExprNode::List(layer_items),
        SExprNode::List(vec![SExprNode::Atom("uuid".into()), SExprNode::Quoted(uid.into())]),
        SExprNode::List(eff_items),
    ])
}

pub fn execute_edit_pcb_sexpr(pcb_path: &Path, params: &Value) -> Result<Value, String> {
    let op = params
        .get("op")
        .or_else(|| params.get("operation"))
        .and_then(Value::as_str)
        .unwrap_or("read_summary");

    if op == "read_summary" || op == "inspect" {
        let ctx = build_rust_ast_context(pcb_path)?;
        return Ok(json!({ "ok": true, "engine": "rust_sexpr_ast", "op": op, "context": ctx }));
    }

    let raw = fs::read_to_string(pcb_path).map_err(|e| format!("Failed reading PCB: {e}"))?;
    let mut ast = parse_sexpr(&raw).map_err(|e| e.to_string())?;
    let summary: Value;

    match op {
        "add_text" => {
            let text = params.get("text").and_then(Value::as_str).ok_or("edit_pcb_sexpr(add_text) requires text")?;
            let layer = canonical_kicad_layer(params.get("layer").and_then(Value::as_str).unwrap_or("F.SilkS"));
            let x = params.get("x_mm").or_else(|| params.get("x")).and_then(Value::as_f64).unwrap_or(10.0);
            let y = params.get("y_mm").or_else(|| params.get("y")).and_then(Value::as_f64).unwrap_or(10.0);
            let rot = params.get("rotation_deg").and_then(Value::as_f64).unwrap_or(0.0);
            let h = params.get("size_mm").or_else(|| params.get("height_mm")).and_then(Value::as_f64).unwrap_or(1.5).clamp(0.4, 25.0);
            let t = params.get("thickness_mm").and_then(Value::as_f64).unwrap_or((h * 0.16).max(0.15));
            let mirrored = params.get("mirrored").and_then(Value::as_bool).unwrap_or_else(|| layer.starts_with("B."));
            let knockout = params.get("knockout").and_then(Value::as_bool).unwrap_or(false);
            let uid = uuid::Uuid::new_v4().to_string();
            let node = build_gr_text_node(text, x, y, rot, &layer, h, t, mirrored, knockout, &uid);
            let items = ast.children_mut().ok_or("Invalid root AST")?;
            items.push(node);
            summary = json!({ "added_text": text, "layer": layer, "x_mm": x, "y_mm": y, "mirrored": mirrored, "knockout": knockout });
        }
        "delete_text" => {
            let match_text = params.get("match_text").or_else(|| params.get("text")).and_then(Value::as_str).unwrap_or("");
            let layer_filter = params.get("layer").and_then(Value::as_str).map(canonical_kicad_layer);
            let items = ast.children_mut().ok_or("Invalid root AST")?;
            let before = items.len();
            items.retain(|n| {
                if n.tag_name() != Some("gr_text") {
                    return true;
                }
                let txt = n.children().get(1).and_then(|c| c.as_str()).unwrap_or("");
                let lay = n.find_child("layer").and_then(|l| l.children().get(1)).and_then(|c| c.as_str()).unwrap_or("");
                let text_ok = match_text.is_empty() || txt == match_text;
                let layer_ok = layer_filter.as_ref().map(|lf| lf == lay).unwrap_or(true);
                !(text_ok && layer_ok)
            });
            let removed = before.saturating_sub(items.len());
            summary = json!({ "removed_count": removed, "match_text": match_text });
        }
        "edit_text" => {
            let match_text = params.get("match_text").and_then(Value::as_str).unwrap_or("");
            let new_text = params.get("new_text").or_else(|| params.get("text")).and_then(Value::as_str);
            let new_layer = params.get("layer").and_then(Value::as_str).map(canonical_kicad_layer);
            let x = params.get("x_mm").and_then(Value::as_f64);
            let y = params.get("y_mm").and_then(Value::as_f64);
            let rot = params.get("rotation_deg").and_then(Value::as_f64);
            let items = ast.children_mut().ok_or("Invalid root AST")?;
            let mut updated = 0usize;
            for node in items.iter_mut() {
                if node.tag_name() != Some("gr_text") {
                    continue;
                }
                let cur_txt = node.children().get(1).and_then(|c| c.as_str()).unwrap_or("").to_string();
                if !match_text.is_empty() && cur_txt != match_text {
                    continue;
                }
                if let Some(nt) = new_text {
                    if let Some(ch) = node.children_mut().and_then(|v| v.get_mut(1)) {
                        *ch = SExprNode::Quoted(nt.to_string());
                    }
                }
                if let Some(ref nl) = new_layer {
                    if let Some(ch) = node.children_mut().and_then(|v| v.iter_mut().find(|n| n.tag_name() == Some("layer"))) {
                        if let Some(lv) = ch.children_mut().and_then(|v| v.get_mut(1)) {
                            *lv = SExprNode::Quoted(nl.clone());
                        }
                    }
                }
                if x.is_some() || y.is_some() || rot.is_some() {
                    let cur_at = node.find_child("at");
                    let cx = x.unwrap_or_else(|| cur_at.and_then(|a| a.children().get(1)).and_then(|v| v.as_f64()).unwrap_or(0.0));
                    let cy = y.unwrap_or_else(|| cur_at.and_then(|a| a.children().get(2)).and_then(|v| v.as_f64()).unwrap_or(0.0));
                    let cr = rot.or_else(|| cur_at.and_then(|a| a.children().get(3)).and_then(|v| v.as_f64()));
                    node.set_at_coordinates(cx, cy, cr);
                }
                updated += 1;
                if !match_text.is_empty() {
                    break;
                }
            }
            summary = json!({ "updated_count": updated });
        }
        "move_footprint" => {
            let target_ref = params.get("ref").or_else(|| params.get("reference")).and_then(Value::as_str).ok_or("move_footprint requires ref")?;
            let x = params.get("x_mm").and_then(Value::as_f64).ok_or("move_footprint requires x_mm")?;
            let y = params.get("y_mm").and_then(Value::as_f64).ok_or("move_footprint requires y_mm")?;
            let rot = params.get("rotation_deg").and_then(Value::as_f64).unwrap_or(0.0);
            let items = ast.children_mut().ok_or("Invalid root AST")?;
            let mut moved = false;
            for node in items.iter_mut() {
                if node.tag_name() != Some("footprint") {
                    continue;
                }
                let is_match = node.find_children("property").any(|p| {
                    p.children().get(1).and_then(|c| c.as_str()) == Some("Reference")
                        && p.children().get(2).and_then(|c| c.as_str()) == Some(target_ref)
                }) || node.find_children("fp_text").any(|p| {
                    p.children().get(1).and_then(|c| c.as_str()) == Some("reference")
                        && p.children().get(2).and_then(|c| c.as_str()) == Some(target_ref)
                });
                if is_match {
                    moved = node.set_footprint_pose_lossless(x, y, rot);
                    break;
                }
            }
            if !moved {
                return Err(format!("Footprint '{target_ref}' not found in S-expr AST"));
            }
            summary = json!({ "ref": target_ref, "x_mm": x, "y_mm": y, "rotation_deg": rot });
        }
        "move_footprints_batch" => {
            let moves = params.get("moves").and_then(Value::as_array).ok_or("move_footprints_batch requires moves array")?;
            let items = ast.children_mut().ok_or("Invalid root AST")?;
            let mut moved_count = 0usize;
            for mv in moves {
                let Some(target_ref) = mv.get("ref").or_else(|| mv.get("reference")).and_then(Value::as_str) else {
                    continue;
                };
                let Some(x) = mv.get("x_mm").or_else(|| mv.get("x")).and_then(Value::as_f64) else {
                    continue;
                };
                let Some(y) = mv.get("y_mm").or_else(|| mv.get("y")).and_then(Value::as_f64) else {
                    continue;
                };
                let rot = mv.get("rotation_deg").or_else(|| mv.get("rotation")).and_then(Value::as_f64).unwrap_or(0.0);
                for node in items.iter_mut() {
                    if node.tag_name() != Some("footprint") {
                        continue;
                    }
                    let is_match = node.find_children("property").any(|p| {
                        p.children().get(1).and_then(|c| c.as_str()) == Some("Reference")
                            && p.children().get(2).and_then(|c| c.as_str()).map(|s| s.eq_ignore_ascii_case(target_ref)).unwrap_or(false)
                    }) || node.find_children("fp_text").any(|p| {
                        p.children().get(1).and_then(|c| c.as_str()) == Some("reference")
                            && p.children().get(2).and_then(|c| c.as_str()).map(|s| s.eq_ignore_ascii_case(target_ref)).unwrap_or(false)
                    });
                    if is_match {
                        if node.set_footprint_pose_lossless(x, y, rot) {
                            moved_count += 1;
                        }
                        break;
                    }
                }
            }
            summary = json!({ "moved_count": moved_count });
        }
        "set_trace_width" => {
            let width = params.get("width_mm").and_then(Value::as_f64).ok_or("set_trace_width requires width_mm")?.clamp(0.1, 10.0);
            let target_net = params.get("net").and_then(Value::as_str);
            let board_check = PcbSemanticModel::from_ast(&ast)?;
            let mut net_id_filter: Option<u32> = params.get("net_id").and_then(Value::as_u64).map(|n| n as u32);
            if net_id_filter.is_none() {
                if let Some(tn) = target_net {
                    net_id_filter = board_check.nets.values().find(|n| n.name.eq_ignore_ascii_case(tn)).map(|n| n.id);
                }
            }
            let items = ast.children_mut().ok_or("Invalid root AST")?;
            let mut updated = 0usize;
            for node in items.iter_mut() {
                if node.tag_name() != Some("segment") {
                    continue;
                }
                let seg_net = node.find_child("net").and_then(|c| c.children().get(1)).and_then(|v| v.as_i64()).map(|n| n as u32);
                if let Some(want) = net_id_filter {
                    if seg_net != Some(want) {
                        continue;
                    }
                }
                if let Some(w_node) = node.children_mut().and_then(|v| v.iter_mut().find(|c| c.tag_name() == Some("width"))) {
                    if let Some(wv) = w_node.children_mut().and_then(|v| v.get_mut(1)) {
                        *wv = SExprNode::Atom(format!("{width:.4}"));
                        updated += 1;
                    }
                }
            }
            summary = json!({ "updated_segments": updated, "width_mm": width, "net_id": net_id_filter });
        }
        other => return Err(format!("Unsupported edit_pcb_sexpr op: {other}")),
    }

    atomic_write_sexpr(pcb_path, &ast)?;
    let new_raw = fs::read_to_string(pcb_path).map_err(|e| e.to_string())?;
    let new_board = PcbSemanticModel::from_ast(&parse_sexpr(&new_raw).map_err(|e| e.to_string())?)?;
    let lint = lint_raw_and_semantic_pcb(&new_raw, &new_board);
    let _unused: HashMap<String, String> = HashMap::new();
    Ok(json!({
        "ok": lint.error_count == 0,
        "engine": "rust_sexpr_ast_verified",
        "op": op,
        "summary": summary,
        "lint_score": lint.score_out_of_100,
        "lint_errors": lint.error_count,
        "lint_warnings": lint.warning_count,
    }))
}

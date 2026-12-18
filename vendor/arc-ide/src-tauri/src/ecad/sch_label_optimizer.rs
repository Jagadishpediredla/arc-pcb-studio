//! Deterministic post-layout schematic label collision resolver.
//! Repositions component Reference/Value, power flag names, and note text into
//! collision-free 1.27 mm grid whitespace clear of symbol bodies, pins, wires,
//! junctions, net labels, and red dashed section borders.

use super::sch_ast::{
    component_body_aabb, compute_world_pins, insert_schematic_nodes, snap_127, write_ast,
    PlacedComponentInfo,
};
use super::sch_label_fields::{
    drawn_body, estimate_text_box, find_child, get_prop_pos, get_prop_str, parse_at_xy_ang,
    score_boxes, update_prop_pos,
};
use super::sch_label_router::{
    overlaps, route_block_labels, Obstacles, RectBox,
};
pub(super) use super::sch_label_router::{
    net_label_width_mm, rendered_net_label_bounds, BlockLayout,
};
use super::sym_lib::{
    arg_str, as_f64, extract_pins_with_units, head_name, list_items, nth_val, SymbolPinDef,
};
use lexpr::Value;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::path::Path;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LabelOptimizationResult {
    pub file: String,
    pub total_symbols_checked: usize,
    pub adjusted_count: usize,
    pub residual_collisions: usize,
    pub residual_refs: Vec<String>,
    #[serde(default)]
    pub upside_down_fixed: usize,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub legibility_issues: Vec<super::sch_label_legibility::LegibilityIssue>,
}

pub fn optimize_schematic_labels(sch_path: &Path) -> Result<LabelOptimizationResult, String> {
    let raw = fs::read_to_string(sch_path)
        .map_err(|e| format!("Failed reading {}: {}", sch_path.display(), e))?;
    let ast = lexpr::from_str(&raw).map_err(|e| format!("S-expression parse error: {}", e))?;
    let mut top_items: Vec<Value> = ast
        .list_iter()
        .map(|it| it.cloned().collect())
        .ok_or("Malformed schematic root")?;
    let result = optimize_schematic_fields(sch_path, &mut top_items, None)?;
    write_ast(sch_path, &top_items)?;
    Ok(result)
}

pub(super) fn optimize_schematic_fields(
    sch_path: &Path,
    top_items: &mut Vec<Value>,
    block: Option<BlockLayout<'_>>,
) -> Result<LabelOptimizationResult, String> {
    let mut lib_pins: HashMap<String, Vec<(u32, SymbolPinDef)>> = HashMap::new();
    let mut lib_drawings = HashMap::new();
    for node in top_items.iter() {
        if head_name(node) == Some("lib_symbols") {
            if let Some(children) = list_items(node) {
                for sym in children.into_iter().skip(1) {
                    if head_name(sym) == Some("symbol") {
                        if let Some(id) = arg_str(sym, 1) {
                            lib_pins.insert(id.to_string(), extract_pins_with_units(sym));
                            lib_drawings.insert(id, sym);
                        }
                    }
                }
            }
        }
    }

    let mut obs = Obstacles {
        bodies: Vec::new(),
        wires: Vec::new(),
        junctions: Vec::new(),
        borders: Vec::new(),
    };
    let mut placed_text: Vec<RectBox> = Vec::new();
    let mut sym_indices: Vec<(usize, PlacedComponentInfo, bool, RectBox)> = Vec::new();
    let mut wire_segs: Vec<((f64, f64), (f64, f64))> = Vec::new();

    for (idx, node) in top_items.iter().enumerate() {
        match head_name(node) {
            Some("wire") => {
                if let Some(pts) = find_child(node, "pts").and_then(list_items) {
                    let coords: Vec<(f64, f64)> = pts
                        .into_iter()
                        .skip(1)
                        .filter_map(|p| Some((nth_val(p, 1).and_then(as_f64)?, nth_val(p, 2).and_then(as_f64)?)))
                        .collect();
                    for seg in coords.windows(2) {
                        wire_segs.push((seg[0], seg[1]));
                        obs.wires.push(RectBox {
                            min_x: seg[0].0.min(seg[1].0) - 0.85,
                            max_x: seg[0].0.max(seg[1].0) + 0.85,
                            min_y: seg[0].1.min(seg[1].1) - 0.85,
                            max_y: seg[0].1.max(seg[1].1) + 0.85,
                        });
                    }
                }
            }
            Some("junction") | Some("no_connect") => {
                if let Some((x, y, _)) = parse_at_xy_ang(node) {
                    obs.junctions.push(RectBox { min_x: x - 1.27, max_x: x + 1.27, min_y: y - 1.27, max_y: y + 1.27 });
                }
            }
            Some("rectangle") => {
                if let (Some(st), Some(en)) = (find_child(node, "start"), find_child(node, "end")) {
                    if let (Some(x1), Some(y1), Some(x2), Some(y2)) = (
                        nth_val(st, 1).and_then(as_f64), nth_val(st, 2).and_then(as_f64),
                        nth_val(en, 1).and_then(as_f64), nth_val(en, 2).and_then(as_f64),
                    ) {
                        let (lx, rx, ty, by) = (x1.min(x2), x1.max(x2), y1.min(y2), y1.max(y2));
                        obs.borders.push(RectBox { min_x: lx - 0.8, max_x: lx + 0.8, min_y: ty, max_y: by });
                        obs.borders.push(RectBox { min_x: rx - 0.8, max_x: rx + 0.8, min_y: ty, max_y: by });
                        obs.borders.push(RectBox { min_x: lx, max_x: rx, min_y: ty - 0.8, max_y: ty + 0.8 });
                        obs.borders.push(RectBox { min_x: lx, max_x: rx, min_y: by - 0.8, max_y: by + 0.8 });
                    }
                }
            }
            Some("label") | Some("global_label") | Some("hierarchical_label") => {
                // Reserved and repaired in Step 1b via repair_existing_net_labels after power labels.
            }
            Some("text") => {
                if let (Some(txt), Some((x, y, _))) = (arg_str(node, 1), parse_at_xy_ang(node)) {
                    let w = f64::max(4.0, txt.chars().count() as f64 * 1.65);
                    obs.borders.push(RectBox { min_x: x - 0.5, max_x: x + w, min_y: y - 1.8, max_y: y + 1.8 });
                }
            }
            Some("symbol") => {
                if let (Some(lib_id), Some((x, y, ang))) = (
                    find_child(node, "lib_id").and_then(|n| arg_str(n, 1)),
                    parse_at_xy_ang(node),
                ) {
                    let ref_des = get_prop_str(node, "Reference").unwrap_or_default();
                    let val = get_prop_str(node, "Value").unwrap_or_default();
                    let unit = find_child(node, "unit").and_then(|u| nth_val(u, 1)).and_then(as_f64).unwrap_or(1.0) as u32;
                    let raw_pins: Vec<SymbolPinDef> = lib_pins.get(lib_id).map(|v| {
                        v.iter().filter(|(u, _)| *u == 0 || *u == unit).map(|(_, p)| p.clone()).collect()
                    }).unwrap_or_default();
                    let mirror = find_child(node, "mirror").and_then(|m| nth_val(m, 1)).and_then(Value::as_symbol);
                    let pins = compute_world_pins(&raw_pins, x, y, ang, mirror);
                    let comp = PlacedComponentInfo {
                        reference: ref_des.clone(), value: val, footprint: String::new(),
                        lib_id: lib_id.to_string(), uuid: String::new(), x, y, angle: ang, pins,
                    };
                    let body = lib_drawings.get(lib_id)
                        .and_then(|sym| drawn_body(sym, unit, x, y, ang, mirror))
                        .unwrap_or_else(|| {
                            let (min_x, min_y, max_x, max_y) = component_body_aabb(&comp);
                            RectBox { min_x, min_y, max_x, max_y }
                        });
                    obs.bodies.push(RectBox { min_x: body.min_x - 0.55, min_y: body.min_y - 0.55, max_x: body.max_x + 0.55, max_y: body.max_y + 0.55 });
                    for (pin, definition) in comp.pins.iter().zip(&raw_pins) {
                        let end_x = pin.x - pin.outward_dx * definition.length;
                        let end_y = pin.y - pin.outward_dy * definition.length;
                        obs.bodies.push(RectBox {
                            min_x: pin.x.min(end_x) - 0.85, max_x: pin.x.max(end_x) + 0.85,
                            min_y: pin.y.min(end_y) - 0.85, max_y: pin.y.max(end_y) + 0.85,
                        });
                    }
                    let is_pwr = ref_des.starts_with('#') || lib_id.starts_with("power:");
                    sym_indices.push((idx, comp, is_pwr, body));
                }
            }
            _ => {}
        }
    }

    let block_bounds = block.as_ref().map(|b| b.bounds);
    let pad_text = |r: RectBox| RectBox {
        min_x: r.min_x - 0.35,
        min_y: r.min_y - 0.35,
        max_x: r.max_x + 0.35,
        max_y: r.max_y + 0.35,
    };
    let out_of_block_pen = |r: RectBox| -> f64 {
        let Some([bl, bt, br, bb]) = block_bounds else {
            return 0.0;
        };
        if r.min_x < bl + 2.54 || r.max_x > br - 2.54 || r.min_y < bt + 10.16 || r.max_y > bb - 2.54 {
            1200.0
        } else {
            0.0
        }
    };

    let mut adjusted_count = 0usize;
    let mut residual_refs = Vec::new();
    let belongs_to_block = |comp: &PlacedComponentInfo, is_power: bool| {
        block.as_ref().is_none_or(|layout| {
            if !is_power {
                return layout.new_refs.contains(comp.reference.as_str());
            }
            let [left, top, right, bottom] = layout.bounds;
            comp.x > left && comp.x < right && comp.y > top && comp.y < bottom
        })
    };
    for (idx, comp, is_power, _) in &sym_indices {
        if belongs_to_block(comp, *is_power) { continue; }
        for (key, value) in [("Reference", &comp.reference), ("Value", &comp.value)] {
            if *is_power && key == "Reference" { continue; }
            if let Some((x, y, angle)) = get_prop_pos(&top_items[*idx], key) {
                placed_text.push(pad_text(estimate_text_box(value, x, y, comp.angle, angle, None, 1.27)));
            }
        }
    }

    // 1. Place and reserve power symbol Value labels (+3V3, +5V, GND, PWR_FLAG) BEFORE routing
    // signal net labels so signal labels and wire stubs never collide with power rail names.
    for (idx, comp, is_pwr, _) in &sym_indices {
        if !*is_pwr || !belongs_to_block(comp, true) { continue; }
        let is_gnd = comp.value.to_uppercase().contains("GND") || comp.value.to_uppercase().contains("VSS");
        let hw = f64::max(2.54, snap_127(comp.value.chars().count() as f64 * 0.65 + 1.27));
        let outward = if is_gnd { 1.0 } else { -1.0 };
        let field_angle = 0.0;
        let mut cands: Vec<_> = [3.81, 5.08, 6.35, 7.62, 8.89]
            .into_iter().map(|dy| (comp.x, snap_127(comp.y + outward * dy))).collect();
        for dx in [hw + 1.27, hw + 3.81, hw + 6.35] {
            for dy in [1.27, 3.81, 6.35, -1.27, -3.81] {
                cands.push((snap_127(comp.x + dx), snap_127(comp.y + outward * dy)));
                cands.push((snap_127(comp.x - dx), snap_127(comp.y + outward * dy)));
            }
        }
        let mut best = cands[0];
        let mut best_sc = f64::INFINITY;
        for c in cands {
            let vb = pad_text(estimate_text_box(&comp.value, c.0, c.1, 0.0, field_angle, None, 1.27));
            let sc = score_boxes(&[vb], comp.x, comp.y, &obs, &placed_text) + out_of_block_pen(vb);
            if sc < best_sc { best_sc = sc; best = c; }
        }
        if best_sc >= 700.0 { residual_refs.push(comp.reference.clone()); }
        top_items[*idx] = update_prop_pos(&top_items[*idx], "Value", best.0, best.1, field_angle, None);
        placed_text.push(pad_text(estimate_text_box(&comp.value, best.0, best.1, 0.0, field_angle, None, 1.27)));
    }

    // 1b. Repair existing net labels whose KiCad SPIN_STYLE (justify ...) or orientation
    // projects backward into a wire/component body or collides with adjacent bodies/labels.
    adjusted_count += super::sch_net_label_repair::repair_existing_net_labels(
        top_items,
        &mut obs,
        &mut placed_text,
        &sym_indices,
        &wire_segs,
    );

    // 2. Verify non-overlapping component envelopes and route signal net labels around all
    // bodies, wires, junctions, and already-reserved power symbol Value labels.
    let mut routed = Vec::new();
    if let Some(layout) = block.as_ref() {
        let [left, top, right, bottom] = layout.bounds;
        for (i, (_, component, power, body)) in sym_indices.iter().enumerate() {
            if *power || !layout.new_refs.contains(component.reference.as_str()) { continue; }
            let clearance = 0.65;
            let envelope = RectBox {
                min_x: body.min_x - clearance, max_x: body.max_x + clearance,
                min_y: body.min_y - clearance, max_y: body.max_y + clearance,
            };
            if envelope.min_x < left + 2.54 || envelope.max_x > right - 2.54
                || envelope.min_y < top + 10.16 || envelope.max_y > bottom - 5.08
            {
                return Err(format!("{} does not fit within '{}'; enlarge or replan the block. No changes saved.", component.reference, layout.title));
            }
            if let Some((_, other, _, _)) = sym_indices.iter().enumerate().find_map(|(j, symbol)| {
                (j != i && !symbol.2 && overlaps(envelope, symbol.3)).then_some(symbol)
            }) {
                return Err(format!("{} overlaps {} in '{}'; adjust the block layout before saving. No changes saved.", component.reference, other.reference, layout.title));
            }
        }
        routed = route_block_labels(layout, &mut obs, &mut placed_text)?;
    }

    // 3. Optimize component Reference & Value text into crisp horizontal (0°) collision-free whitespace.
    for (idx, comp, is_pwr, body) in &sym_indices {
        if *is_pwr || !belongs_to_block(comp, false) { continue; }
        let RectBox { min_x, min_y, max_x, max_y } = *body;
        let mid_x = snap_127((min_x + max_x) * 0.5);
        let mid_y = snap_127((min_y + max_y) * 0.5);
        let max_chars = comp.reference.chars().count().max(comp.value.chars().count()) as f64;
        let half_tw = f64::max(1.27, snap_127(max_chars * 0.58 + 0.64));
        let cur_r = get_prop_pos(&top_items[*idx], "Reference").unwrap_or((mid_x, snap_127(min_y - 3.81), 0.0));
        let cur_v = get_prop_pos(&top_items[*idx], "Value").unwrap_or((mid_x, snap_127(min_y - 1.27), 0.0));
        // KiCad toggles field orientation when the parent symbol is rotated by 90°.
        let field_angle = (comp.angle.round() as i32).rem_euclid(180) as f64;

        let mut cands = vec![(cur_r.0, cur_r.1, cur_v.0, cur_v.1)];
        let (top_y, bot_y) = (snap_127(min_y - 2.54), snap_127(max_y + 2.54));
        for x in [mid_x, snap_127(min_x), snap_127(max_x), snap_127(mid_x - 2.54), snap_127(mid_x + 2.54)] {
            cands.push((x, top_y - 2.54, x, top_y));
            cands.push((x, bot_y, x, bot_y + 2.54));
            cands.push((x, top_y - 5.08, x, top_y - 2.54));
            cands.push((x, bot_y + 2.54, x, bot_y + 5.08));
            cands.push((x, top_y - 7.62, x, top_y - 5.08));
            cands.push((x, bot_y + 5.08, x, bot_y + 7.62));
        }
        let (left, right) = (snap_127(min_x - half_tw - 2.54), snap_127(max_x + half_tw + 2.54));
        for x in [right, left, right + 2.54, left - 2.54, right + 5.08, left - 5.08, right + 7.62, left - 7.62] {
            for y in [mid_y, top_y, bot_y, snap_127(top_y - 2.54), snap_127(bot_y + 2.54)] {
                cands.push((x, y - 1.27, x, y + 1.27));
            }
        }

        // In a row of upright passives, keep both fields beside their owner.
        // Score the compact right-hand position first for every member of the row.
        let upright_pair = comp.pins.len() == 2 && comp.pins.iter().all(|p| p.outward_dy.abs() > 0.5);
        let side_x = snap_127(max_x + half_tw + 1.27);
        if upright_pair {
            cands.push((side_x, mid_y - 1.27, side_x, mid_y + 1.27));
            let side_left = snap_127(min_x - half_tw - 1.27);
            cands.push((side_left, mid_y - 1.27, side_left, mid_y + 1.27));
        }
        let mut best = cands[0];
        let mut best_score = f64::INFINITY;
        for cand in cands {
            let rb = pad_text(estimate_text_box(&comp.reference, cand.0, cand.1, comp.angle, field_angle, None, 1.27));
            let vb = pad_text(estimate_text_box(&comp.value, cand.2, cand.3, comp.angle, field_angle, None, 1.27));
            let sc = score_boxes(&[rb, vb], comp.x, comp.y, &obs, &placed_text)
                + if upright_pair {
                    0.6 * (cand.0 - side_x).abs() + (0.5 * (cand.1 + cand.3) - mid_y).abs()
                } else { 0.0 }
                + out_of_block_pen(rb)
                + out_of_block_pen(vb)
                + if overlaps(rb, vb) { 950.0 } else { 0.0 };
            if sc < best_score { best_score = sc; best = cand; }
        }
        if best_score >= 700.0 { residual_refs.push(comp.reference.clone()); }
        if (best.0 - cur_r.0).abs() > 0.05 || (best.1 - cur_r.1).abs() > 0.05
            || (best.2 - cur_v.0).abs() > 0.05 || (best.3 - cur_v.1).abs() > 0.05
            || (field_angle - cur_r.2).abs() > 0.05 || (field_angle - cur_v.2).abs() > 0.05
        {
            adjusted_count += 1;
        }
        let mut node = update_prop_pos(&top_items[*idx], "Reference", best.0, best.1, field_angle, None);
        node = update_prop_pos(&node, "Value", best.2, best.3, field_angle, None);
        top_items[*idx] = node;
        placed_text.push(pad_text(estimate_text_box(&comp.reference, best.0, best.1, comp.angle, field_angle, None, 1.27)));
        placed_text.push(pad_text(estimate_text_box(&comp.value, best.2, best.3, comp.angle, field_angle, None, 1.27)));
    }

    insert_schematic_nodes(top_items, &routed)?;
    let (upside_down_fixed, legibility_issues) = super::sch_label_legibility::normalize_and_audit_legibility(top_items, &obs, None);
    adjusted_count += upside_down_fixed;
    Ok(LabelOptimizationResult {
        file: sch_path.to_string_lossy().to_string(),
        total_symbols_checked: sym_indices.len(),
        adjusted_count,
        residual_collisions: residual_refs.len(),
        residual_refs,
        upside_down_fixed,
        legibility_issues,
    })
}

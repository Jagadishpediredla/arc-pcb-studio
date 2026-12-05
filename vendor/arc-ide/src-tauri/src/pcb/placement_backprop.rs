//! 2-Pass Bidirectional Spatial Back-Propagation & Mid-Project Elastic Auto-Adjustment Engine.
//! Couples Board Sizing (Pass 1 forward area/perimeter -> Pass 2 2D Guillotine shelf back-prop
//! -> Post-Placement envelope shrink/expand back-prop) with Multi-Stage Placement Back-Propagation.

use crate::pcb::geometry::{BoardGeometryEngine, BoundingBox2D};
use crate::pcb::model::{FootprintSemantic, PcbSemanticModel, Point2D};
use crate::pcb::placement_legalizer::{is_state_legal, PlacedState};
use crate::pcb::placement_rules::{
    classify_footprint, compute_flush_edge_axis_coord, courtyard_box, infer_perimeter_edge,
    is_decoupling_bypass_capacitor, is_gnd_pour_net, is_perimeter_component, is_power_rail_net,
    rotated_courtyard_center, snap, uses_body_flush_edge_alignment, FunctionalCluster,
};
use std::collections::{HashMap, HashSet};

fn is_global_rail_net(name: &str) -> bool {
    let u = name.trim().to_ascii_uppercase();
    u.is_empty()
        || matches!(u.as_str(), "GND" | "AGND" | "DGND" | "PGND" | "VSS" | "NC")
        || u.starts_with("UNCONNECTED")
}

fn world_pad(fp: &FootprintSemantic, st: &PlacedState, pad_idx: usize) -> Point2D {
    let p = &fp.pads[pad_idx];
    let (c, s) = (st.rot.to_radians().cos(), st.rot.to_radians().sin());
    Point2D { x: st.x + p.rel_x * c - p.rel_y * s, y: st.y + p.rel_x * s + p.rel_y * c }
}

/// Pass-2 2D Guillotine / Shelf-Packing Back-Propagation inside `compute_optimal_board_size`.
#[allow(clippy::too_many_arguments)]
pub fn backprop_2d_shelf_sizing(
    model: &PcbSemanticModel,
    pass1_w: f64,
    pass1_h: f64,
    margin: f64,
    gap: f64,
    aspect: f64,
    top_density_target: f64,
) -> (f64, f64) {
    let (mut rf_w, mut rf_h, mut top_conn_w, mut top_conn_h) = (0.0_f64, 0.0_f64, 0.0_f64, 0.0_f64);
    let (mut side_conn_w, mut side_conn_h, mut bot_btn_w, mut bot_btn_h) = (0.0_f64, 0.0_f64, 0.0_f64, 0.0_f64);
    let (mut hole_dia, mut hole_count) = (0.0_f64, 0usize);
    let (mut interior_inflated, mut max_int_w, mut max_int_h) = (0.0_f64, 0.0_f64, 0.0_f64);

    for fp in &model.footprints {
        if fp.exclude_from_pos_or_bom { continue; }
        let cl = classify_footprint(fp);
        let (cw, len) = (fp.courtyard_width.max(0.8), fp.courtyard_length.max(0.8));
        let (short_s, long_s) = (cw.min(len), cw.max(len));
        match cl {
            FunctionalCluster::MechanicalLocked => { hole_dia = hole_dia.max(long_s); hole_count += 1; }
            FunctionalCluster::RfWirelessModule => {
                let bw = fp.body_width.max(0.8);
                let bl = fp.body_length.max(0.8);
                rf_w += bw.min(bl) + gap;
                rf_h = rf_h.max(bw.max(bl));
            }
            FunctionalCluster::EdgeConnector => {
                if top_conn_w == 0.0 || long_s <= 11.0 {
                    top_conn_w += long_s + 1.5;
                    top_conn_h = top_conn_h.max(short_s);
                } else {
                    side_conn_w = side_conn_w.max(short_s);
                    side_conn_h += long_s + 1.5;
                }
            }
            FunctionalCluster::UserButton => { bot_btn_w += long_s + 1.6; bot_btn_h = bot_btn_h.max(short_s); }
            _ => {
                interior_inflated += fp.effective_courtyard_area() + (cw + len) * gap + gap * gap;
                max_int_w = max_int_w.max(long_s);
                max_int_h = max_int_h.max(short_s);
            }
        }
    }

    let corner_span = if hole_count > 0 { (hole_dia + margin + 0.4).max(5.5) } else { margin + 0.8 };
    let total_pads: usize = model.footprints.iter().map(|f| f.pads.len()).sum();
    let eff_shelf_density = if model.footprints.len() >= 75 || total_pads >= 240 {
        (top_density_target * 0.96).clamp(0.36, 0.43)
    } else if model.footprints.len() >= 45 || total_pads >= 140 {
        (top_density_target * 1.08).clamp(0.42, 0.52)
    } else {
        (top_density_target * 1.24).clamp(0.48, 0.76)
    };
    let req_interior_area = interior_inflated / eff_shelf_density;
    let top_shelf_w = 2.0 * corner_span + rf_w + top_conn_w + 1.6;
    let bot_shelf_w = 2.0 * corner_span + bot_btn_w + 1.4;
    let base_w = top_shelf_w
        .max(bot_shelf_w)
        .max(max_int_w + side_conn_w + 2.0 * margin + 2.5)
        .max((req_interior_area * aspect).sqrt() + 2.0 * margin);
    let target_w = base_w.min(pass1_w).max(top_shelf_w.max(24.0));

    let top_anchor_h = rf_h.max(top_conn_h);
    let lateral_pocket_w = (target_w - 2.0 * margin - rf_w - side_conn_w - 1.5).max(0.0);
    let lateral_pocket_h = (top_anchor_h - 0.6).max(0.0);
    let lateral_pocket_usable = (lateral_pocket_w * lateral_pocket_h * 0.86).max(0.0);

    let rem_interior_area = (req_interior_area - lateral_pocket_usable).max(max_int_w * max_int_h);
    let usable_lower_w = (target_w - 2.0 * margin - side_conn_w * 0.5 - 1.2).max(12.0);
    let lower_shelf_h = (rem_interior_area / usable_lower_w).max(max_int_h + 1.5);

    let bot_band_h = if bot_btn_h > 0.0 {
        (bot_btn_h + 1.4).max(if hole_count >= 3 { hole_dia * 0.55 } else { 0.0 })
    } else if hole_count >= 3 {
        corner_span
    } else {
        margin
    };
    let side_req_h = 2.0 * corner_span + side_conn_h + 1.5;
    let packed_h = (margin + top_anchor_h + 0.9 + lower_shelf_h + bot_band_h + margin)
        .max(side_req_h)
        .max(20.0);

    let bp_w = (target_w * 0.94 + pass1_w * 0.06).min(pass1_w).max(top_shelf_w);
    let bp_h = (packed_h * 0.94 + pass1_h * 0.06).min(pass1_h).max(side_req_h.max(18.0));
    (bp_w, bp_h)
}

type NetPadIndex = HashMap<u32, Vec<(usize, usize)>>;

fn build_net_pad_index(model: &PcbSemanticModel, states: &[PlacedState]) -> NetPadIndex {
    let mut idx: NetPadIndex = HashMap::new();
    for (si, st) in states.iter().enumerate() {
        let fp = &model.footprints[st.fp_idx];
        for (pi, p) in fp.pads.iter().enumerate() {
            if p.net_id > 0 && !is_global_rail_net(&p.net_name) {
                idx.entry(p.net_id).or_default().push((si, pi));
            }
        }
    }
    idx
}

fn is_bank_or_decap_protected(fp: &FootprintSemantic, st: &PlacedState) -> bool {
    is_decoupling_bypass_capacitor(fp, st.cluster)
        || st.cluster == FunctionalCluster::IndicatorLed
}

fn connected_anchor_and_hpwl_fast(
    model: &PcbSemanticModel,
    states: &[PlacedState],
    net_index: &NetPadIndex,
    self_si: usize,
    cand: &PlacedState,
    exclude_set: Option<&HashSet<usize>>,
    fallback: Point2D,
) -> (Point2D, f64, f64) {
    let fp = &model.footprints[cand.fp_idx];
    let (mut sx, mut sy, mut sw, mut hpwl) = (0.0, 0.0, 0.0, 0.0);
    for (pi, p) in fp.pads.iter().enumerate() {
        if p.net_id == 0 || is_global_rail_net(&p.net_name) { continue; }
        let Some(peers) = net_index.get(&p.net_id) else { continue };
        let w = if is_power_rail_net(&p.net_name) { 0.65 } else { 1.35 };
        let my_wp = world_pad(fp, cand, pi);
        let mut best_d = f64::INFINITY;
        for &(oi, opi) in peers {
            if oi == self_si || exclude_set.map_or(false, |ex| ex.contains(&oi)) { continue; }
            let ost = &states[oi];
            let ofp = &model.footprints[ost.fp_idx];
            let mult = if is_perimeter_component(ost.cluster)
                || matches!(ost.cluster, FunctionalCluster::RfWirelessModule | FunctionalCluster::CoreDigitalMcu)
            { 1.65 } else { 1.0 };
            let wp = world_pad(ofp, ost, opi);
            let d = (my_wp.x - wp.x).abs() + (my_wp.y - wp.y).abs();
            if d < best_d { best_d = d; }
            let ew = w * mult;
            sx += wp.x * ew;
            sy += wp.y * ew;
            sw += ew;
        }
        if best_d.is_finite() { hpwl += best_d * w; }
    }
    let anchor = if sw > 0.05 { Point2D { x: sx / sw, y: sy / sw } } else { fallback };
    (anchor, sw, hpwl)
}

/// Step B1 (Stage 7 -> Stage 5/4 Back-Prop): 2D Grid Pocket & Orthogonal Gravity Compaction.
pub(crate) fn backprop_grid_pocket_compaction(
    model: &PcbSemanticModel,
    states: &mut [PlacedState],
    bbox: &BoundingBox2D,
    margin: f64,
    grid: f64,
    gap: f64,
    keepouts: &[BoundingBox2D],
) -> usize {
    let step = grid.clamp(0.25, 0.5);
    let mut moved = 0usize;
    let core_gravity = Point2D { x: bbox.min_x + bbox.width() * 0.36, y: bbox.min_y + bbox.height() * 0.32 };

    let net_index = build_net_pad_index(model, states);
    for _pass in 0..4 {
        let mut improved = false;
        let mut order: Vec<usize> = (0..states.len())
            .filter(|&i| {
                !states[i].locked
                    && !states[i].edge_locked
                    && !is_perimeter_component(states[i].cluster)
                    && states[i].cluster != FunctionalCluster::MechanicalLocked
                    && !is_bank_or_decap_protected(&model.footprints[states[i].fp_idx], &states[i])
            })
            .collect();
        order.sort_by(|&a, &b| {
            let da = (states[a].y - bbox.min_y) * 1.2 + (states[a].x - bbox.min_x) * 0.8;
            let db = (states[b].y - bbox.min_y) * 1.2 + (states[b].x - bbox.min_x) * 0.8;
            da.total_cmp(&db)
        });

        for si in order {
            let fp = &model.footprints[states[si].fp_idx];
            let (net_anchor, sw, cur_hpwl) = connected_anchor_and_hpwl_fast(model, states, &net_index, si, &states[si], None, core_gravity);
            let target = if sw > 0.05 {
                Point2D { x: net_anchor.x * 0.88 + core_gravity.x * 0.12, y: net_anchor.y * 0.88 + core_gravity.y * 0.12 }
            } else { core_gravity };
            let cur_c = rotated_courtyard_center(states[si].x, states[si].y, states[si].rot, fp);
            let (vx, vy) = (target.x - cur_c.x, target.y - cur_c.y);
            if vx.hypot(vy) < step * 1.2 { continue; }

            let mut best_cand: Option<(f64, PlacedState)> = None;
            let cur_dist = (cur_c.x - target.x).abs() + (cur_c.y - target.y).abs() * 1.15;

            for frac in [0.75, 0.50, 0.30, 0.15] {
                let dx = snap((vx * frac).clamp(-10.0, 10.0), step);
                let dy = snap((vy * frac).clamp(-10.0, 10.0), step);
                for (px, py) in [(dx, dy), (0.0, dy), (dx, 0.0), (dx, snap(-step * 2.0, step)), (snap(-step * 2.0, step), dy)] {
                    if px.abs() < 0.05 && py.abs() < 0.05 { continue; }
                    let mut cand = states[si].clone();
                    cand.x = snap(states[si].x + px, step);
                    cand.y = snap(states[si].y + py, step);
                    let nc = rotated_courtyard_center(cand.x, cand.y, cand.rot, fp);
                    let new_dist = (nc.x - target.x).abs() + (nc.y - target.y).abs() * 1.15;
                    if new_dist + 0.12 >= cur_dist || best_cand.as_ref().map_or(false, |(bd, _)| new_dist >= *bd) {
                        continue;
                    }
                    if sw > 0.05 {
                        let (_, _, cand_hpwl) = connected_anchor_and_hpwl_fast(model, states, &net_index, si, &cand, None, core_gravity);
                        if cand_hpwl > cur_hpwl + 0.35 { continue; }
                    }
                    if !is_state_legal(model, &cand, si, states, bbox, margin, gap, keepouts) { continue; }
                    best_cand = Some((new_dist, cand));
                }
                if best_cand.is_some() { break; }
            }
            if let Some((_, win)) = best_cand {
                states[si] = win;
                moved += 1;
                improved = true;
            }
        }
        if !improved { break; }
    }
    moved
}

/// Step B2 (Stage 5/4 -> Stage 3 Back-Prop): Co-translates each unlocked interior IC together
/// with its tightly coupled passive halo as a cohesive 2D macro-island into open pockets.
pub(crate) fn backprop_passive_halo_to_ics(
    model: &PcbSemanticModel,
    states: &mut [PlacedState],
    bbox: &BoundingBox2D,
    margin: f64,
    grid: f64,
    gap: f64,
    keepouts: &[BoundingBox2D],
) -> usize {
    let step = grid.clamp(0.25, 0.5);
    let mut moved_groups = 0usize;
    let core_gravity = Point2D { x: bbox.min_x + bbox.width() * 0.35, y: bbox.min_y + bbox.height() * 0.30 };

    let net_index = build_net_pad_index(model, states);
    let ic_indices: Vec<usize> = (0..states.len())
        .filter(|&i| {
            !states[i].locked && !states[i].edge_locked && !is_perimeter_component(states[i].cluster)
                && states[i].cluster != FunctionalCluster::MechanicalLocked
                && (model.footprints[states[i].fp_idx].pads.len() >= 3
                    || matches!(states[i].cluster, FunctionalCluster::CoreDigitalMcu | FunctionalCluster::PowerRegulation | FunctionalCluster::AnalogSensorRf | FunctionalCluster::EsdProtection))
        })
        .collect();

    for ic_si in ic_indices {
        let ic_fp = &model.footprints[states[ic_si].fp_idx];
        let ic_cb = courtyard_box(states[ic_si].x, states[ic_si].y, states[ic_si].rot, ic_fp);
        let ic_nets: HashSet<u32> = ic_fp.pads.iter().filter(|p| p.net_id > 0 && !is_global_rail_net(&p.net_name)).map(|p| p.net_id).collect();
        let ic_pwr_nets: HashSet<u32> = ic_fp.pads.iter().filter(|p| p.net_id > 0 && !is_gnd_pour_net(&p.net_name) && is_power_rail_net(&p.net_name)).map(|p| p.net_id).collect();
        let mut group: HashSet<usize> = HashSet::from([ic_si]);
        for (oi, ost) in states.iter().enumerate() {
            if oi == ic_si || ost.locked || ost.edge_locked || ost.layer != states[ic_si].layer
                || is_perimeter_component(ost.cluster) || ost.cluster == FunctionalCluster::MechanicalLocked
            { continue; }
            let ofp = &model.footprints[ost.fp_idx];
            if ofp.pads.len() > 4 { continue; }
            let ocb = courtyard_box(ost.x, ost.y, ost.rot, ofp);
            let dx = (ic_cb.min_x - ocb.max_x).max(ocb.min_x - ic_cb.max_x).max(0.0);
            let dy = (ic_cb.min_y - ocb.max_y).max(ocb.min_y - ic_cb.max_y).max(0.0);
            let near_sig = dx.hypot(dy) <= 4.2 && ofp.pads.iter().any(|p| ic_nets.contains(&p.net_id));
            let near_decap = dx.hypot(dy) <= 4.6
                && is_decoupling_bypass_capacitor(ofp, ost.cluster)
                && ofp.pads.iter().any(|p| ic_pwr_nets.contains(&p.net_id));
            if near_sig || near_decap {
                group.insert(oi);
            }
        }
        let (ext_anchor, sw, _) = connected_anchor_and_hpwl_fast(model, states, &net_index, ic_si, &states[ic_si], Some(&group), core_gravity);
        let target = if sw > 0.05 {
            Point2D { x: ext_anchor.x * 0.76 + core_gravity.x * 0.24, y: ext_anchor.y * 0.78 + core_gravity.y * 0.22 }
        } else { core_gravity };
        let ic_c = rotated_courtyard_center(states[ic_si].x, states[ic_si].y, states[ic_si].rot, ic_fp);
        let (vx, vy) = (target.x - ic_c.x, target.y - ic_c.y);
        if vx.hypot(vy) < step * 1.5 { continue; }

        let cur_cost = (ic_c.x - target.x).abs() + (ic_c.y - target.y).abs() * 1.15;
        let group_vec: Vec<usize> = group.iter().copied().collect();
        let mut shifted = false;

        for frac in [0.65, 0.45, 0.25, 0.12] {
            let dx = snap((vx * frac).clamp(-9.0, 9.0), step);
            let dy = snap((vy * frac).clamp(-9.0, 9.0), step);
            for (px, py) in [(dx, dy), (0.0, dy), (dx, 0.0)] {
                if px.abs() < 0.05 && py.abs() < 0.05 { continue; }
                let nc = Point2D { x: ic_c.x + px, y: ic_c.y + py };
                if (nc.x - target.x).abs() + (nc.y - target.y).abs() * 1.15 + 0.15 >= cur_cost { continue; }
                let snapshot: Vec<(usize, PlacedState)> = group_vec.iter().map(|&idx| (idx, states[idx].clone())).collect();
                for &idx in &group_vec {
                    states[idx].x = snap(states[idx].x + px, step);
                    states[idx].y = snap(states[idx].y + py, step);
                }
                if group_vec.iter().all(|&idx| is_state_legal(model, &states[idx], idx, states, bbox, margin, gap, keepouts)) {
                    moved_groups += 1;
                    shifted = true;
                    break;
                }
                for (idx, prev) in snapshot { states[idx] = prev; }
            }
            if shifted { break; }
        }
    }
    moved_groups
}

/// Step B3 (Stage 3/4 -> Stage 1 Back-Prop): Slides unlocked perimeter components along their edge.
pub(crate) fn backprop_interior_to_perimeter_anchors(
    model: &PcbSemanticModel,
    states: &mut [PlacedState],
    bbox: &BoundingBox2D,
    margin: f64,
    grid: f64,
    gap: f64,
    keepouts: &[BoundingBox2D],
) -> usize {
    let step = grid.clamp(0.25, 0.5);
    let mut aligned = 0usize;
    let fallback = Point2D { x: (bbox.min_x + bbox.max_x) * 0.5, y: (bbox.min_y + bbox.max_y) * 0.5 };

    let net_index = build_net_pad_index(model, states);
    for si in 0..states.len() {
        if states[si].locked || !is_perimeter_component(states[si].cluster) { continue; }
        let fp = &model.footprints[states[si].fp_idx];
        let edge = infer_perimeter_edge(
            fp, states[si].cluster, states[si].x, states[si].y, states[si].rot, &states[si].layer, bbox,
        );
        let horiz_edge = matches!(edge, "top" | "bottom");
        let body_flush = uses_body_flush_edge_alignment(fp, states[si].cluster);
        let axis_coord = compute_flush_edge_axis_coord(
            edge, bbox, states[si].rot, &states[si].layer, fp, states[si].cluster, margin,
        );
        let snapped_normal = if body_flush { axis_coord } else { snap(axis_coord, grid.clamp(0.1, 0.25)) };

        // First guarantee normal-axis stays tightly anchored to the resolved board edge
        let cur_normal = if horiz_edge { states[si].y } else { states[si].x };
        if (cur_normal - snapped_normal).abs() > 0.15 {
            let mut seated = states[si].clone();
            if horiz_edge { seated.y = snapped_normal; } else { seated.x = snapped_normal; }
            if is_state_legal(model, &seated, si, states, bbox, margin, gap, keepouts) {
                states[si] = seated;
                aligned += 1;
            }
        }

        let (anchor, sw, _) = connected_anchor_and_hpwl_fast(model, states, &net_index, si, &states[si], None, fallback);
        if sw < 0.05 { continue; }
        let cur_c = rotated_courtyard_center(states[si].x, states[si].y, states[si].rot, fp);
        let delta = if horiz_edge { anchor.x - cur_c.x } else { anchor.y - cur_c.y };
        if delta.abs() < step * 1.5 { continue; }

        for frac in [0.75, 0.50, 0.25] {
            let d_step = snap((delta * frac).clamp(-14.0, 14.0), step);
            if d_step.abs() < 0.05 { continue; }
            let mut cand = states[si].clone();
            if horiz_edge {
                cand.x = snap(states[si].x + d_step, step);
                cand.y = snapped_normal;
            } else {
                cand.y = snap(states[si].y + d_step, step);
                cand.x = snapped_normal;
            }
            if is_state_legal(model, &cand, si, states, bbox, margin, gap, keepouts) {
                states[si] = cand;
                aligned += 1;
                break;
            }
        }
    }
    aligned
}

/// Step B4: 2D Spiral-Inward Envelope Squeeze (pulls outer-frontier components & unpinned buttons radially toward core).
pub(crate) fn backprop_squeeze_2d_envelope(
    model: &PcbSemanticModel,
    states: &mut [PlacedState],
    bbox: &BoundingBox2D,
    margin: f64,
    grid: f64,
    gap: f64,
    keepouts: &[BoundingBox2D],
) -> usize {
    let step = grid.clamp(0.25, 0.5);
    let mut squeezed = 0usize;

    for _pass in 0..4 {
        let (mut cx_sum, mut cy_sum, mut cw_sum) = (0.0_f64, 0.0_f64, 0.0_f64);
        let mut core_max_y = bbox.min_y + margin;
        for st in states.iter() {
            if st.cluster == FunctionalCluster::MechanicalLocked || st.cluster == FunctionalCluster::UserButton {
                continue;
            }
            let fp = &model.footprints[st.fp_idx];
            let cb = courtyard_box(st.x, st.y, st.rot, fp);
            let w = if st.cluster == FunctionalCluster::CoreDigitalMcu { 3.0 } else { 1.0 };
            cx_sum += ((cb.min_x + cb.max_x) * 0.5) * w;
            cy_sum += ((cb.min_y + cb.max_y) * 0.5) * w;
            cw_sum += w;
            if !is_perimeter_component(st.cluster) {
                core_max_y = core_max_y.max(cb.max_y);
            }
        }
        let anchor_core = if cw_sum > 0.1 {
            Point2D { x: cx_sum / cw_sum, y: cy_sum / cw_sum }
        } else {
            Point2D { x: bbox.min_x + bbox.width() * 0.5, y: bbox.min_y + bbox.height() * 0.5 }
        };

        let net_index = build_net_pad_index(model, states);
        let mut order: Vec<usize> = (0..states.len())
            .filter(|&i| {
                !states[i].locked
                    && !states[i].edge_locked
                    && states[i].cluster != FunctionalCluster::MechanicalLocked
                    && !is_perimeter_component(states[i].cluster)
                    && !is_bank_or_decap_protected(&model.footprints[states[i].fp_idx], &states[i])
            })
            .collect();
        order.sort_by(|&a, &b| {
            let da = (states[a].x - anchor_core.x).hypot(states[a].y - anchor_core.y);
            let db = (states[b].x - anchor_core.x).hypot(states[b].y - anchor_core.y);
            db.total_cmp(&da)
        });
        let _ = core_max_y;
        let mut pass_moved = false;
        for si in order {
            let (net_pt, sw, cur_hpwl) = connected_anchor_and_hpwl_fast(model, states, &net_index, si, &states[si], None, anchor_core);
            let (pull_x, pull_y) = if sw > 0.05 {
                (net_pt.x * 0.82 + anchor_core.x * 0.18, net_pt.y * 0.82 + anchor_core.y * 0.18)
            } else {
                (anchor_core.x, anchor_core.y)
            };
            let cur_dist = (states[si].x - pull_x).hypot(states[si].y - pull_y);
            if cur_dist < step * 1.1 { continue; }
            let mut moved_this = false;
            for frac in [0.75, 0.50, 0.30] {
                let dx = snap(((pull_x - states[si].x) * frac).clamp(-8.0, 8.0), step);
                let dy = snap(((pull_y - states[si].y) * frac).clamp(-8.0, 8.0), step);
                for (px, py) in [(dx, dy), (0.0, dy), (dx, 0.0)] {
                    if px.abs() < step * 0.5 && py.abs() < step * 0.5 { continue; }
                    let mut cand = states[si].clone();
                    cand.x = snap(states[si].x + px, step);
                    cand.y = snap(states[si].y + py, step);
                    let new_dist = (cand.x - pull_x).hypot(cand.y - pull_y);
                    if new_dist + step * 0.4 >= cur_dist { continue; }
                    if sw > 0.05 {
                        let (_, _, cand_hpwl) = connected_anchor_and_hpwl_fast(model, states, &net_index, si, &cand, None, anchor_core);
                        if cand_hpwl > cur_hpwl + 0.40 { continue; }
                    }
                    if is_state_legal(model, &cand, si, states, bbox, margin, gap, keepouts) {
                        states[si] = cand;
                        squeezed += 1;
                        pass_moved = true;
                        moved_this = true;
                        break;
                    }
                }
                if moved_this { break; }
            }
        }
        if !pass_moved { break; }
    }
    squeezed
}

/// Runs a 3-Round Bidirectional Spatial Back-Propagation Sweep across placement stages:
/// Round 1: IC+Passive Halo Co-Pull -> 2D Empty-Pocket Outlier Relocation -> Inter-Component Gap Bisection -> Perimeter Alignment
/// Round 2: Grid Pocket Gravity -> 2D Empty-Pocket Relocation -> Inter-Component Gap Bisection -> Outer-Frontier Envelope Squeeze
/// Round 3: Final Inter-Component Gap Tightening -> Perimeter Edge Re-Alignment.
#[allow(clippy::too_many_arguments)]
pub(crate) fn run_two_pass_stage_backpropagation(
    model: &PcbSemanticModel,
    states: &mut [PlacedState],
    bbox: &BoundingBox2D,
    margin: f64,
    grid: f64,
    gap: f64,
    keepouts: &[BoundingBox2D],
    density: crate::pcb::placement_profile::PlacementDensityMode,
) -> usize {
    let rounds = match density {
        crate::pcb::placement_profile::PlacementDensityMode::Compact => 3usize,
        crate::pcb::placement_profile::PlacementDensityMode::Balanced => 2usize,
        crate::pcb::placement_profile::PlacementDensityMode::Relaxed => 1usize,
    };
    let mut total = 0usize;
    let t_bp = std::time::Instant::now();
    let bp_budget = std::time::Duration::from_millis(if model.footprints.len() >= 45 { 1150 } else { 850 });
    for round in 0..rounds {
        if t_bp.elapsed() >= bp_budget {
            break;
        }
        let mut round_moves = 0usize;
        if round == 0 {
            round_moves += backprop_passive_halo_to_ics(model, states, bbox, margin, grid, gap, keepouts);
        } else {
            round_moves += backprop_grid_pocket_compaction(model, states, bbox, margin, grid, gap, keepouts);
        }
        if t_bp.elapsed() < bp_budget && density != crate::pcb::placement_profile::PlacementDensityMode::Relaxed {
            round_moves += crate::pcb::placement_space_opt::relocate_outliers_into_empty_pockets(
                model, states, bbox, margin, grid, gap, keepouts,
            );
            if t_bp.elapsed() < bp_budget {
                round_moves += crate::pcb::placement_pocket_filler::fill_empty_pockets_for_width_reduction(
                    model, states, bbox, margin, grid, gap, keepouts,
                );
            }
        }
        let total_pads: usize = model.footprints.iter().map(|f| f.pads.len()).sum();
        let via_channel_gap = if model.footprints.len() >= 75 || total_pads >= 240 {
            gap.max(0.72)
        } else if model.footprints.len() >= 45 || total_pads >= 140 {
            gap.max(0.58)
        } else {
            gap
        };
        if t_bp.elapsed() < bp_budget {
            round_moves += crate::pcb::placement_space_opt::compact_inter_component_gaps(
                model, states, bbox, margin, grid, via_channel_gap, keepouts, density,
            );
        }
        if t_bp.elapsed() < bp_budget {
            round_moves += backprop_interior_to_perimeter_anchors(model, states, bbox, margin, grid, via_channel_gap, keepouts);
        }
        if t_bp.elapsed() < bp_budget && round < 2 && density != crate::pcb::placement_profile::PlacementDensityMode::Relaxed {
            round_moves += backprop_squeeze_2d_envelope(model, states, bbox, margin, grid, via_channel_gap, keepouts);
            if t_bp.elapsed() < bp_budget {
                round_moves += crate::pcb::placement_pack_2d::compact_interior_rectangles_2d(
                    model, states, bbox, margin, grid, via_channel_gap, keepouts, density,
                );
            }
        }
        total += round_moves;
        if round_moves == 0 {
            break;
        }
    }
    total
}

/// Computes density-calibrated post-placement tight board dimensions `(tight_w, tight_h)`.
pub fn compute_post_placement_backprop_board_size(
    model: &PcbSemanticModel,
    margin: f64,
    gap: f64,
    density: crate::pcb::placement_profile::PlacementDensityMode,
) -> Option<(f64, f64)> {
    let total_pads: usize = model.footprints.iter().map(|f| f.pads.len()).sum();
    let eff_gap = if model.footprints.len() >= 75 || total_pads >= 240 {
        gap.max(0.72)
    } else if model.footprints.len() >= 45 || total_pads >= 140 {
        gap.max(0.58)
    } else {
        gap
    };
    let p = crate::pcb::placement_pocket_grid::propose_pocket_aware_board_shrink(model, margin, eff_gap, density);
    let l = crate::pcb::placement_space_opt::compute_tight_backprop_board_size(model, margin, eff_gap, density);
    let k = crate::pcb::placement_pack_2d::compute_tight_rectangle_packed_board_size(model, margin, eff_gap, density);
    let cand = [p, l, k]
        .into_iter()
        .flatten()
        .min_by(|&(aw, ah), &(bw, bh)| (aw * ah).total_cmp(&(bw * bh)))?;
    if model.footprints.len() >= 75 || total_pads >= 240 {
        let bb = BoardGeometryEngine::audit_board_outline(model).bounding_box;
        let min_w = (bb.width() * 0.84).ceil();
        let min_h = (bb.height() * 0.84).ceil();
        Some((cand.0.max(min_w), cand.1.max(min_h)))
    } else {
        Some(cand)
    }
}

/// Expands a mid-project `delta_refs` set to include 1-hop elastically movable passive/auxiliary
/// neighbors sharing signal nets so existing local components can shift on the grid to make room.
pub fn expand_elastic_neighborhood_for_delta(
    model: &PcbSemanticModel,
    delta_refs: &[String],
) -> Vec<String> {
    let delta_set: HashSet<String> = delta_refs.iter().map(|s| s.trim().to_uppercase()).collect();
    let mut active_nets: HashSet<u32> = HashSet::new();
    for fp in &model.footprints {
        if delta_set.contains(&fp.reference.trim().to_uppercase()) {
            for p in &fp.pads {
                if p.net_id > 0 && !is_global_rail_net(&p.net_name) { active_nets.insert(p.net_id); }
            }
        }
    }
    let mut expanded = delta_set;
    for fp in &model.footprints {
        let r = fp.reference.trim().to_uppercase();
        if expanded.contains(&r) || fp.locked { continue; }
        let cl = classify_footprint(fp);
        if is_perimeter_component(cl)
            || matches!(cl, FunctionalCluster::MechanicalLocked | FunctionalCluster::RfWirelessModule)
            || fp.pads.len() > 8
        { continue; }
        if fp.pads.iter().any(|p| active_nets.contains(&p.net_id)) { expanded.insert(r); }
    }
    let mut out: Vec<String> = expanded.into_iter().collect();
    out.sort();
    out
}

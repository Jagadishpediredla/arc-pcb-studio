//! Global Minimal-Axis 2D Grid Alignment for Similar-Size ICs, SOTs & Same-Footprint Passives.
//!
//! Aligns functionally diverse parts that share identical or matching package footprints/sizes
//! (e.g. all 8-pin SOIC-8 ICs, all SOT-23/SOT-223 parts, and all same-size R/C/D passives) onto
//! a minimal set of shared board-wide X-columns and Y-rows — even across large distances — using
//! strict axis-locked commits so aligned components never zigzag.

use std::collections::HashMap;

use crate::pcb::geometry::BoundingBox2D;
use crate::pcb::model::{FootprintSemantic, PcbSemanticModel, Point2D};
use crate::pcb::placement_legalizer::{find_free_slot, is_state_legal, PlacedState};
use crate::pcb::placement_rules::{
    clamp_origin_to_board, courtyard_box_on_layer, is_decoupling_bypass_capacitor,
    is_gnd_pour_net, is_low_profile_smd_passive, is_perimeter_component, is_power_rail_net,
    normalize_cardinal, snap, FunctionalCluster,
};

fn footprint_center(model: &PcbSemanticModel, st: &PlacedState) -> (f64, f64) {
    let cb = courtyard_box_on_layer(st.x, st.y, st.rot, &st.layer, &model.footprints[st.fp_idx]);
    ((cb.min_x + cb.max_x) * 0.5, (cb.min_y + cb.max_y) * 0.5)
}

fn origin_for_center(model: &PcbSemanticModel, st: &PlacedState, target_cx: f64, target_cy: f64, step: f64) -> (f64, f64) {
    let cb0 = courtyard_box_on_layer(0.0, 0.0, st.rot, &st.layer, &model.footprints[st.fp_idx]);
    let rel_cx = (cb0.min_x + cb0.max_x) * 0.5;
    let rel_cy = (cb0.min_y + cb0.max_y) * 0.5;
    (snap(target_cx - rel_cx, step), snap(target_cy - rel_cy, step))
}

/// Rescues overlapping 2-pin SMD passives (`max <= 8`) so an IC/SOT can lock onto an exact X or Y axis.
#[allow(clippy::too_many_arguments)]
fn try_commit_with_passive_rescue(
    model: &PcbSemanticModel,
    states: &mut [PlacedState],
    si: usize,
    cand: PlacedState,
    bbox: &BoundingBox2D,
    margin: f64,
    grid: f64,
    gap: f64,
    keepouts: &[BoundingBox2D],
    allow_rescue: bool,
) -> bool {
    if is_state_legal(model, &cand, si, states, bbox, margin, gap, keepouts) {
        states[si] = cand;
        return true;
    }
    if !allow_rescue {
        return false;
    }
    let step = grid.clamp(0.25, 0.5);
    let fp = &model.footprints[cand.fp_idx];
    let cbox = courtyard_box_on_layer(cand.x, cand.y, cand.rot, &cand.layer, fp);
    let padded = BoundingBox2D {
        min_x: cbox.min_x - gap - 0.15,
        min_y: cbox.min_y - gap - 0.15,
        max_x: cbox.max_x + gap + 0.15,
        max_y: cbox.max_y + gap + 0.15,
    };
    let mut work = states.to_vec();
    let mut displaced = Vec::new();
    for (oi, ost) in work.iter().enumerate() {
        if oi == si || ost.locked {
            continue;
        }
        let ofp = &model.footprints[ost.fp_idx];
        let obox = courtyard_box_on_layer(ost.x, ost.y, ost.rot, &ost.layer, ofp);
        if padded.overlap_area(&obox).2 > 0.01 {
            if !is_low_profile_smd_passive(ofp) || is_decoupling_bypass_capacitor(ofp, ost.cluster) {
                return false;
            }
            displaced.push(oi);
        }
    }
    if displaced.is_empty() || displaced.len() > 14 {
        return false;
    }
    for &di in &displaced {
        work[di].x = -9999.0;
        work[di].y = -9999.0;
    }
    if !is_state_legal(model, &cand, si, &work, bbox, margin, gap, keepouts) {
        return false;
    }
    work[si] = cand;
    for &di in &displaced {
        let dfp = &model.footprints[states[di].fp_idx];
        let others: Vec<PlacedState> = work
            .iter()
            .enumerate()
            .filter(|(k, s)| *k != di && s.x > -5000.0)
            .map(|(_, s)| s.clone())
            .collect();
        let (cx0, cy0) = clamp_origin_to_board(states[di].x, states[di].y, states[di].rot, dfp, bbox, margin);
        let Some((rx, ry)) = find_free_slot(
            model, dfp, cx0, cy0, states[di].rot, &states[di].layer, states[di].has_tht,
            &others, bbox, margin, gap, step, keepouts,
        ) else {
            return false;
        };
        if (rx - states[di].x).hypot(ry - states[di].y) > 11.0 {
            return false;
        }
        let mut rst = states[di].clone();
        rst.x = rx;
        rst.y = ry;
        work[di] = rst;
    }
    states.clone_from_slice(&work);
    true
}

/// Strictly preserves `rail_val` on the locked axis (`lock_x = true` keeps center X == rail_val;
/// `lock_x = false` keeps center Y == rail_val), stepping ONLY along the perpendicular axis.
#[allow(clippy::too_many_arguments)]
fn try_commit_axis_locked(
    model: &PcbSemanticModel,
    states: &mut [PlacedState],
    si: usize,
    rail_val: f64,
    lock_x: bool,
    force_rot: Option<f64>,
    bbox: &BoundingBox2D,
    margin: f64,
    grid: f64,
    gap: f64,
    keepouts: &[BoundingBox2D],
    allow_rescue: bool,
    step_offsets: &[f64],
) -> bool {
    let step = grid.clamp(0.25, 0.5);
    let (cur_cx, cur_cy) = footprint_center(model, &states[si]);
    for &delta in step_offsets {
        let mut cand = states[si].clone();
        if let Some(r) = force_rot {
            if !cand.rot_locked {
                cand.rot = normalize_cardinal(r);
            }
        }
        let (tx, ty) = if lock_x {
            (rail_val, cur_cy + delta)
        } else {
            (cur_cx + delta, rail_val)
        };
        let (nx, ny) = origin_for_center(model, &cand, tx, ty, step);
        cand.x = nx;
        cand.y = ny;
        if try_commit_with_passive_rescue(model, states, si, cand, bbox, margin, grid, gap, keepouts, allow_rescue) {
            return true;
        }
    }
    false
}

fn ic_or_sot_cohort_key(fp: &FootprintSemantic, st: &PlacedState) -> Option<String> {
    if st.locked || st.edge_locked || fp.exclude_from_pos_or_bom {
        return None;
    }
    if is_perimeter_component(st.cluster)
        || matches!(
            st.cluster,
            FunctionalCluster::RfWirelessModule
                | FunctionalCluster::EdgeConnector
                | FunctionalCluster::MechanicalLocked
                | FunctionalCluster::UserButton
        )
    {
        return None;
    }
    let n = fp.pads.len();
    if n < 3 {
        return None;
    }
    let r = fp.reference.trim().to_ascii_uppercase();
    let lib = fp.library_link.trim().to_ascii_uppercase();
    if r.starts_with('K') || r.starts_with("RLY") || lib.contains("RELAY") {
        return None;
    }
    if r.starts_with('U') || r.starts_with("VR") || r.starts_with("IC") {
        // Unified global IC cohort per copper layer so ALL main ICs (SOIC-8, SOIC-16, SOIC-28, QFN, LQFP, SOT)
        // lock onto shared minimal X-columns and Y-rows instead of zigzagging across fragmented package buckets.
        return Some(format!("0_IC|{}", st.layer));
    }
    if r.starts_with('Q') {
        return Some(format!("1_TRANS|{}", st.layer));
    }
    None
}

/// Clusters scalar coordinates within `band` and returns consensus rails sorted by member count (desc).
fn build_consensus_rails(coords: &[(usize, f64)], band: f64, step: f64) -> Vec<(f64, Vec<usize>)> {
    let mut sorted = coords.to_vec();
    sorted.sort_by(|a, b| a.1.total_cmp(&b.1));
    let mut groups: Vec<Vec<(usize, f64)>> = Vec::new();
    for item in sorted {
        if let Some(last) = groups.last_mut() {
            let mean = last.iter().map(|t| t.1).sum::<f64>() / (last.len() as f64);
            if (item.1 - mean).abs() <= band {
                last.push(item);
                continue;
            }
        }
        groups.push(vec![item]);
    }
    let mut rails: Vec<(f64, Vec<usize>)> = groups
        .into_iter()
        .map(|g| {
            let mut vals: Vec<f64> = g.iter().map(|t| t.1).collect();
            vals.sort_by(|a, b| a.total_cmp(b));
            let med = snap(vals[vals.len() / 2], step);
            let ids = g.into_iter().map(|t| t.0).collect();
            (med, ids)
        })
        .collect();
    rails.sort_by(|a, b| b.1.len().cmp(&a.1.len()));
    rails
}

/// Pass 1: Global minimal-axis 2D grid alignment for all same-package/same-pin-tier ICs & SOTs.
/// Aligns both X-columns and Y-rows strictly without lateral zigzag drift.
#[allow(clippy::too_many_arguments)]
pub(crate) fn align_similar_ics_2d_grid(
    model: &PcbSemanticModel,
    states: &mut [PlacedState],
    bbox: &BoundingBox2D,
    margin: f64,
    grid: f64,
    gap: f64,
    keepouts: &[BoundingBox2D],
) -> usize {
    let step = grid.clamp(0.25, 0.5);
    let mut cohorts: HashMap<String, Vec<usize>> = HashMap::new();
    for (si, st) in states.iter().enumerate() {
        if let Some(k) = ic_or_sot_cohort_key(&model.footprints[st.fp_idx], st) {
            cohorts.entry(k).or_default().push(si);
        }
    }
    let mut keys: Vec<String> = cohorts.keys().cloned().collect();
    keys.sort();

    let mut moved = 0usize;
    let y_rescue = [0.0, 0.5, -0.5, 1.0, -1.0, 1.5, -1.5, 2.5, -2.5, 3.5, -3.5, 5.0, -5.0, 7.0, -7.0, 9.0, -9.0];
    let x_locked_only = [0.0];
    let x_rescue_singleton = [0.0, 0.5, -0.5, 1.0, -1.0, 1.5, -1.5];

    for k in keys {
        let mut members = cohorts.remove(&k).unwrap_or_default();
        if members.len() < 2 {
            continue;
        }
        // Largest ICs anchor first so smaller SOIC/SOT parts snap cleanly to the main IC grid rails
        members.sort_by(|&a, &b| {
            let fa = &model.footprints[states[a].fp_idx];
            let fb = &model.footprints[states[b].fp_idx];
            let aa = fa.courtyard_width * fa.courtyard_length;
            let ab = fb.courtyard_width * fb.courtyard_length;
            ab.total_cmp(&aa).then_with(|| fa.reference.cmp(&fb.reference))
        });

        // Step A: Normalize cohort rotation to 0 deg upright North-Pole
        for &si in &members {
            if states[si].rot_locked {
                continue;
            }
            let rot_n = normalize_cardinal(states[si].rot);
            if rot_n.abs() < 1.0 || (rot_n - 360.0).abs() < 1.0 {
                continue;
            }
            let (cx, _) = footprint_center(model, &states[si]);
            for &dx in &[0.0_f64, -1.5, 1.5, -3.0, 3.0, -4.5, 4.5] {
                if try_commit_axis_locked(model, states, si, cx + dx, true, Some(0.0), bbox, margin, grid, gap, keepouts, true, &y_rescue) {
                    moved += 1;
                    break;
                }
            }
        }

        // Step B: Collapse scattered X coordinates onto minimal shared global X-columns (Y-only rescue!)
        let x_coords: Vec<(usize, f64)> = members.iter().map(|&si| (si, footprint_center(model, &states[si]).0)).collect();
        let x_rails = build_consensus_rails(&x_coords, 7.5, step);
        let mut anchored_cols: Vec<f64> = Vec::new();
        for (rail_x, rail_ids) in &x_rails {
            if rail_ids.len() >= 2 || anchored_cols.iter().all(|&cx| (cx - rail_x).abs() > 9.0) {
                anchored_cols.push(*rail_x);
            }
        }
        for &si in &members {
            let (cur_cx, _) = footprint_center(model, &states[si]);
            let mut cands = anchored_cols.clone();
            cands.sort_by(|a, b| (a - cur_cx).abs().total_cmp(&(b - cur_cx).abs()));
            for rail_x in cands {
                let d = (rail_x - cur_cx).abs();
                if d < 0.15 {
                    break;
                }
                if d > 14.0 {
                    continue;
                }
                if try_commit_axis_locked(model, states, si, rail_x, true, None, bbox, margin, grid, gap, keepouts, true, &y_rescue) {
                    moved += 1;
                    break;
                }
            }
        }

        // Step C: Collapse Y coordinates onto minimal shared Y-rows WITHOUT breaking shared X-columns!
        let post_x: Vec<(usize, f64)> = members.iter().map(|&si| (si, footprint_center(model, &states[si]).0)).collect();
        let y_coords: Vec<(usize, f64)> = members.iter().map(|&si| (si, footprint_center(model, &states[si]).1)).collect();
        let y_rails = build_consensus_rails(&y_coords, 6.0, step);
        let mut anchored_rows: Vec<f64> = Vec::new();
        for (rail_y, rail_ids) in &y_rails {
            if rail_ids.len() >= 2 || anchored_rows.iter().all(|&cy| (cy - rail_y).abs() > 7.5) {
                anchored_rows.push(*rail_y);
            }
        }
        for &si in &members {
            let (cur_cx, cur_cy) = footprint_center(model, &states[si]);
            let shares_x_col = post_x.iter().filter(|&&(oj, ox)| oj != si && (ox - cur_cx).abs() <= 0.30).count() >= 1;
            let x_steps: &[f64] = if shares_x_col { &x_locked_only } else { &x_rescue_singleton };
            let mut cands = anchored_rows.clone();
            cands.sort_by(|a, b| (a - cur_cy).abs().total_cmp(&(b - cur_cy).abs()));
            for rail_y in cands {
                let d = (rail_y - cur_cy).abs();
                if d < 0.15 {
                    break;
                }
                if d > 10.0 {
                    continue;
                }
                if try_commit_axis_locked(model, states, si, rail_y, false, None, bbox, margin, grid, gap, keepouts, true, x_steps) {
                    moved += 1;
                    break;
                }
            }
        }

        // Step D: Second X-column lock pass preserving shared Y-rows so exact (rail_x, rail_y) intersections snap cleanly
        let post_y: Vec<(usize, f64)> = members.iter().map(|&si| (si, footprint_center(model, &states[si]).1)).collect();
        let x_coords2: Vec<(usize, f64)> = members.iter().map(|&si| (si, footprint_center(model, &states[si]).0)).collect();
        let x_rails2 = build_consensus_rails(&x_coords2, 7.5, step);
        let strong_cols: Vec<f64> = x_rails2.iter().filter(|r| r.1.len() >= 2).map(|r| r.0).collect();
        for &si in &members {
            let (cur_cx, cur_cy) = footprint_center(model, &states[si]);
            let already_on_col = strong_cols.iter().any(|&rx| (rx - cur_cx).abs() <= 0.25);
            if already_on_col {
                continue;
            }
            let shares_y_row = post_y.iter().filter(|&&(oj, oy)| oj != si && (oy - cur_cy).abs() <= 0.30).count() >= 1;
            let y_steps: &[f64] = if shares_y_row { &x_locked_only } else { &y_rescue };
            let mut cands = strong_cols.clone();
            cands.sort_by(|a, b| (a - cur_cx).abs().total_cmp(&(b - cur_cx).abs()));
            for rail_x in cands {
                let d = (rail_x - cur_cx).abs();
                if d < 0.15 || d > 12.0 {
                    continue;
                }
                if try_commit_axis_locked(model, states, si, rail_x, true, None, bbox, margin, grid, gap, keepouts, true, y_steps) {
                    moved += 1;
                    break;
                }
            }
        }
    }
    moved
}

fn is_non_polarized_2pin(fp: &FootprintSemantic) -> bool {
    if fp.pads.len() != 2 {
        return false;
    }
    let r = fp.reference.trim().to_ascii_uppercase();
    let lib = fp.library_link.trim().to_ascii_uppercase();
    if r.starts_with('D') || r.starts_with("LED") || r.starts_with("BT") || r.starts_with("CP")
        || lib.contains("DIODE") || lib.contains("LED") || lib.contains("CP_")
        || lib.contains("POLARIZED") || lib.contains("TANTALUM")
    {
        return false;
    }
    r.starts_with('R') || r.starts_with('C') || r.starts_with('L') || r.starts_with("FB")
}

/// Ensures two vertically stacked SMD passives on the same layer leave >= 1.45mm vertical gap
/// whenever their X spans overlap so North-Pole RefDes labels never collide.
fn has_vertical_label_headroom(
    model: &PcbSemanticModel,
    states: &[PlacedState],
    si: usize,
    cand: &PlacedState,
) -> bool {
    let fp = &model.footprints[cand.fp_idx];
    let cb = courtyard_box_on_layer(cand.x, cand.y, cand.rot, &cand.layer, fp);
    for (oi, ost) in states.iter().enumerate() {
        if oi == si || ost.layer != cand.layer || ost.x < -5000.0 {
            continue;
        }
        let ofp = &model.footprints[ost.fp_idx];
        let ob = courtyard_box_on_layer(ost.x, ost.y, ost.rot, &ost.layer, ofp);
        let x_overlap = (cb.max_x + 1.05).min(ob.max_x + 1.05) - (cb.min_x - 1.05).max(ob.min_x - 1.05);
        if x_overlap > 0.0 {
            let v_gap = if cb.max_y <= ob.min_y {
                ob.min_y - cb.max_y
            } else if ob.max_y <= cb.min_y {
                cb.min_y - ob.max_y
            } else {
                0.0
            };
            if v_gap < 1.45 {
                return false;
            }
        }
    }
    true
}

fn passive_signal_hpwl(model: &PcbSemanticModel, states: &[PlacedState], si: usize, cand: &PlacedState) -> f64 {
    let fp = &model.footprints[cand.fp_idx];
    let rad = cand.rot.to_radians();
    let (c, s) = (rad.cos(), rad.sin());
    let mut total = 0.0;
    for pad in &fp.pads {
        if pad.net_id <= 1 || is_gnd_pour_net(&pad.net_name) || is_power_rail_net(&pad.net_name) {
            continue;
        }
        let wp = Point2D { x: cand.x + pad.rel_x * c - pad.rel_y * s, y: cand.y + pad.rel_x * s + pad.rel_y * c };
        let mut best_d = f64::INFINITY;
        for (oi, ost) in states.iter().enumerate() {
            if oi == si { continue; }
            let ofp = &model.footprints[ost.fp_idx];
            let orad = ost.rot.to_radians();
            let (oc, os) = (orad.cos(), orad.sin());
            for op in &ofp.pads {
                if op.net_id == pad.net_id {
                    let ox = ost.x + op.rel_x * oc - op.rel_y * os;
                    let oy = ost.y + op.rel_x * os + op.rel_y * oc;
                    let d = (wp.x - ox).abs() + (wp.y - oy).abs();
                    if d < best_d { best_d = d; }
                }
            }
        }
        if best_d.is_finite() { total += best_d; }
    }
    total
}

#[allow(clippy::too_many_arguments)]
fn try_commit_passive_axis_locked(
    model: &PcbSemanticModel,
    states: &mut [PlacedState],
    si: usize,
    rail_val: f64,
    lock_x: bool,
    bbox: &BoundingBox2D,
    margin: f64,
    grid: f64,
    gap: f64,
    keepouts: &[BoundingBox2D],
    step_offsets: &[f64],
) -> bool {
    let step = grid.clamp(0.25, 0.5);
    let (cur_cx, cur_cy) = footprint_center(model, &states[si]);
    let base_hpwl = passive_signal_hpwl(model, states, si, &states[si]);
    for &delta in step_offsets {
        let mut cand = states[si].clone();
        let (tx, ty) = if lock_x {
            (rail_val, cur_cy + delta)
        } else {
            (cur_cx + delta, rail_val)
        };
        let (nx, ny) = origin_for_center(model, &cand, tx, ty, step);
        cand.x = nx;
        cand.y = ny;
        // Strict corridor-preserving guard: never drag a passive away from its connected signal pin!
        if passive_signal_hpwl(model, states, si, &cand) > base_hpwl + 1.25 {
            continue;
        }
        if !has_vertical_label_headroom(model, states, si, &cand) {
            continue;
        }
        if is_state_legal(model, &cand, si, states, bbox, margin, gap, keepouts) {
            states[si] = cand;
            return true;
        }
    }
    false
}

/// Pass 2: Global Minimal-Axis 2D Grid Snap for ALL 2-pin SMD passives per copper layer (`R`, `C`, `D`, `L`, `FB`).
/// Mirrors `align_similar_ics_2d_grid`: locks existing grid batches as rail anchors and pulls scattered/far
/// passives onto shared board-wide X-columns & Y-rows while preserving vertical RefDes label headroom.
#[allow(clippy::too_many_arguments)]
pub(crate) fn snap_passives_to_global_grid(
    model: &PcbSemanticModel,
    states: &mut [PlacedState],
    bbox: &BoundingBox2D,
    margin: f64,
    grid: f64,
    gap: f64,
    keepouts: &[BoundingBox2D],
) -> usize {
    let step = grid.clamp(0.25, 0.5);
    let mut by_layer: HashMap<String, Vec<usize>> = HashMap::new();
    for (si, st) in states.iter().enumerate() {
        if st.locked || st.edge_locked || is_perimeter_component(st.cluster) {
            continue;
        }
        let fp = &model.footprints[st.fp_idx];
        if !is_low_profile_smd_passive(fp) || is_decoupling_bypass_capacitor(fp, st.cluster) {
            continue;
        }
        by_layer.entry(st.layer.clone()).or_default().push(si);
    }

    let mut moved = 0usize;
    let dy_steps = [0.0, 0.5, -0.5, 1.0, -1.0, 1.5, -1.5, 2.5, -2.5, 3.5, -3.5];
    let dx_steps = [0.0, 0.5, -0.5, 1.0, -1.0, 1.5, -1.5, 2.5, -2.5];

    let mut layers: Vec<String> = by_layer.keys().cloned().collect();
    layers.sort();
    for layer_key in layers {
        let members = by_layer.remove(&layer_key).unwrap_or_default();
        if members.len() < 2 {
            continue;
        }

        // Preserve tightly formed 2D batch members (sharing both an X-column AND a Y-row with peers)
        let init_centers: Vec<(usize, f64, f64)> = members
            .iter()
            .map(|&si| {
                let (cx, cy) = footprint_center(model, &states[si]);
                (si, cx, cy)
            })
            .collect();
        let mut batch_locked: std::collections::HashSet<usize> = std::collections::HashSet::new();
        for &(si, cx, cy) in &init_centers {
            let x_peers = init_centers.iter().filter(|&&(oj, ox, _)| oj != si && (ox - cx).abs() <= 0.16).count();
            let y_peers = init_centers.iter().filter(|&&(oj, _, oy)| oj != si && (oy - cy).abs() <= 0.16).count();
            if x_peers >= 1 && y_peers >= 1 {
                batch_locked.insert(si);
            }
        }

        // Step A: Normalize non-polarized 180/270 flipped R/C/L/FB parts back to crisp 0/90 upright orientations
        for &si in &members {
            if batch_locked.contains(&si) || states[si].rot_locked {
                continue;
            }
            let fp = &model.footprints[states[si].fp_idx];
            if !is_non_polarized_2pin(fp) {
                continue;
            }
            let r = normalize_cardinal(states[si].rot);
            let target_r = if (r - 180.0).abs() < 1.0 {
                Some(0.0)
            } else if (r - 270.0).abs() < 1.0 {
                Some(90.0)
            } else {
                None
            };
            if let Some(nr) = target_r {
                let mut cand = states[si].clone();
                cand.rot = nr;
                let base_h = passive_signal_hpwl(model, states, si, &states[si]);
                let new_h = passive_signal_hpwl(model, states, si, &cand);
                if new_h <= base_h + 0.08
                    && is_state_legal(model, &cand, si, states, bbox, margin, gap, keepouts)
                {
                    states[si] = cand;
                    moved += 1;
                }
            }
        }

        // Step B: Collapse scattered X coordinates onto global shared passive X-columns (up to 9.5mm reach)
        let x_coords: Vec<(usize, f64)> = members.iter().map(|&si| (si, footprint_center(model, &states[si]).0)).collect();
        let x_rails = build_consensus_rails(&x_coords, 4.2, step);
        let mut col_xs: Vec<f64> = Vec::new();
        for (rail_x, rail_ids) in &x_rails {
            if rail_ids.len() >= 2 || col_xs.iter().all(|&cx| (cx - rail_x).abs() > 5.0) {
                col_xs.push(*rail_x);
            }
        }
        for &si in &members {
            if batch_locked.contains(&si) {
                continue;
            }
            let (cx, _) = footprint_center(model, &states[si]);
            let mut cands = col_xs.clone();
            cands.sort_by(|a, b| (a - cx).abs().total_cmp(&(b - cx).abs()));
            for rail_x in cands {
                let d = (rail_x - cx).abs();
                if d < 0.12 {
                    break;
                }
                if d > 3.5 {
                    continue;
                }
                if try_commit_passive_axis_locked(model, states, si, rail_x, true, bbox, margin, grid, gap, keepouts, &dy_steps) {
                    moved += 1;
                    break;
                }
            }
        }

        // Step C: Collapse Y coordinates onto global shared Y-rows WITHOUT breaking shared X-columns!
        let post_px: Vec<(usize, f64)> = members.iter().map(|&si| (si, footprint_center(model, &states[si]).0)).collect();
        let y_coords: Vec<(usize, f64)> = members.iter().map(|&si| (si, footprint_center(model, &states[si]).1)).collect();
        let y_rails = build_consensus_rails(&y_coords, 3.2, step);
        let mut row_ys: Vec<f64> = Vec::new();
        for (rail_y, rail_ids) in &y_rails {
            if rail_ids.len() >= 2 || row_ys.iter().all(|&cy| (cy - rail_y).abs() > 4.0) {
                row_ys.push(*rail_y);
            }
        }
        for &si in &members {
            if batch_locked.contains(&si) {
                continue;
            }
            let (cx, cy) = footprint_center(model, &states[si]);
            let shares_x = post_px.iter().filter(|&&(oj, ox)| oj != si && (ox - cx).abs() <= 0.25).count() >= 1;
            let x_steps: &[f64] = if shares_x { &[0.0] } else { &dx_steps };
            let mut cands = row_ys.clone();
            cands.sort_by(|a, b| (a - cy).abs().total_cmp(&(b - cy).abs()));
            for rail_y in cands {
                let d = (rail_y - cy).abs();
                if d < 0.12 {
                    break;
                }
                if d > 3.5 {
                    continue;
                }
                if try_commit_passive_axis_locked(model, states, si, rail_y, false, bbox, margin, grid, gap, keepouts, x_steps) {
                    moved += 1;
                    break;
                }
            }
        }

        // Step D: Second X-column lock pass preserving shared Y-rows so far-apart passives sit on crisp (X, Y) intersections
        let post_py: Vec<(usize, f64)> = members.iter().map(|&si| (si, footprint_center(model, &states[si]).1)).collect();
        let x_coords2: Vec<(usize, f64)> = members.iter().map(|&si| (si, footprint_center(model, &states[si]).0)).collect();
        let x_rails2 = build_consensus_rails(&x_coords2, 4.2, step);
        let strong_cols: Vec<f64> = x_rails2.iter().filter(|r| r.1.len() >= 2).map(|r| r.0).collect();
        for &si in &members {
            if batch_locked.contains(&si) {
                continue;
            }
            let (cx, cy) = footprint_center(model, &states[si]);
            if strong_cols.iter().any(|&rx| (rx - cx).abs() <= 0.20) {
                continue;
            }
            let shares_y = post_py.iter().filter(|&&(oj, oy)| oj != si && (oy - cy).abs() <= 0.25).count() >= 1;
            let y_steps: &[f64] = if shares_y { &[0.0] } else { &dy_steps };
            let mut cands = strong_cols.clone();
            cands.sort_by(|a, b| (a - cx).abs().total_cmp(&(b - cx).abs()));
            for rail_x in cands {
                let d = (rail_x - cx).abs();
                if d < 0.12 || d > 3.5 {
                    continue;
                }
                if try_commit_passive_axis_locked(model, states, si, rail_x, true, bbox, margin, grid, gap, keepouts, y_steps) {
                    moved += 1;
                    break;
                }
            }
        }
    }
    moved
}

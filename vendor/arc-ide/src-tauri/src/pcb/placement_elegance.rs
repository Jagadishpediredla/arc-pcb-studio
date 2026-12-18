//! Production board-elegance passes & objective 0-100 scorer.
//!
//! Informed by open-source EDA benchmarks (Copper `BOARD_ELEGANCE.md`, Altium Rooms,
//! HeyPCB equal-pitch LED/button rows, and our 10-board KiCad production corpus):
//! 1. `seat_mounting_holes`: Seats unlocked `MountingHole*` / `H*` / `MH*` footprints
//!    symmetrically at the 4 board corners first, then long-edge midpoints.
//! 2. `align_repeated_part_arrays`: Detects 4+ identical unlocked components (LEDs,
//!    switches, buttons, pots, relays, headers) and aligns them into a uniform row/column
//!    at one shared rotation and strictly equal pitch when legal.
//! 3. `align_coupled_passive_pairs`: Aligns 2-pin passives joined by a private 2-pin
//!    signal net (e.g., LED + current-limiting resistor, RC filter, voltage divider)
//!    side-by-side with minimal pin-to-pin wire length and zero twist.
//! 4. `evaluate_board_elegance`: Computes a deterministic 0-100 placement elegance score
//!    with 5 weighted sub-scores (`space`, `connectors`, `order`, `proximity`, `holes`)
//!    and hard legality gating (capped at 49 if any collision or OOB footprint exists).

use std::collections::HashMap;

use serde::{Deserialize, Serialize};

use crate::pcb::geometry::BoundingBox2D;
use crate::pcb::model::{FootprintSemantic, PcbSemanticModel, Point2D};
use crate::pcb::placement_grid_aligner::{
    aspect_aligned_rotation, is_alignable_passive, origin_for_courtyard_center,
};
use crate::pcb::placement_legalizer::{is_state_legal, PlacedState};
use crate::pcb::placement_rules::{
    body_box, courtyard_box, is_perimeter_component, normalize_cardinal, rotated_courtyard_center,
    round3, snap, uses_body_flush_edge_alignment, FunctionalCluster,
};

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct BoardEleganceReport {
    pub score: f64,
    pub ungated_score: f64,
    pub space_score: f64,
    pub connectors_score: f64,
    pub order_score: f64,
    pub proximity_score: f64,
    pub holes_score: f64,
    pub worst_findings: Vec<String>,
}

fn is_mounting_hole_fp(fp: &FootprintSemantic) -> bool {
    let r = fp.reference.to_uppercase();
    let lib = fp.library_link.to_uppercase();
    lib.contains("MOUNTINGHOLE")
        || lib.contains("PLAIN_HOLE")
        || r.starts_with("MH")
        || (r.starts_with('H') && r[1..].chars().all(|c| c.is_ascii_digit()) && r.len() >= 2)
}

fn is_repeatable_array_part(fp: &FootprintSemantic, cluster: FunctionalCluster) -> bool {
    if is_mounting_hole_fp(fp) || fp.pads.len() > 16 { return false; }
    matches!(
        cluster,
        FunctionalCluster::IndicatorLed
            | FunctionalCluster::UserButton
            | FunctionalCluster::AnalogSensorRf
            | FunctionalCluster::GeneralPassive
    ) && (fp.courtyard_width.max(fp.courtyard_length) >= 2.2)
}

fn world_pad(fp: &FootprintSemantic, st: &PlacedState, pad_idx: usize) -> Point2D {
    let pad = &fp.pads[pad_idx];
    let rad = st.rot.to_radians();
    let (cos, sin) = (rad.cos(), rad.sin());
    Point2D {
        x: st.x + pad.rel_x * cos - pad.rel_y * sin,
        y: st.y + pad.rel_x * sin + pad.rel_y * cos,
    }
}

/// Seat unlocked mounting holes symmetrically at the 4 board corners first,
/// then long-edge midpoints (matching industrial mechanical standards).
pub(crate) fn seat_mounting_holes(
    model: &PcbSemanticModel,
    states: &mut [PlacedState],
    bbox: &BoundingBox2D,
    margin: f64,
    grid: f64,
    gap: f64,
    keepouts: &[BoundingBox2D],
) -> usize {
    let mut hole_indices: Vec<usize> = states
        .iter()
        .enumerate()
        .filter(|(_, s)| !s.locked && is_mounting_hole_fp(&model.footprints[s.fp_idx]))
        .map(|(i, _)| i)
        .collect();
    hole_indices.sort_by(|&a, &b| {
        let ra = &model.footprints[states[a].fp_idx].reference;
        let rb = &model.footprints[states[b].fp_idx].reference;
        ra.len().cmp(&rb.len()).then_with(|| ra.cmp(rb))
    });
    if hole_indices.is_empty() { return 0; }

    let max_half = hole_indices
        .iter()
        .map(|&si| {
            let fp = &model.footprints[states[si].fp_idx];
            0.5 * fp.courtyard_width.max(fp.courtyard_length)
        })
        .fold(1.8f64, f64::max);
    let safe_grid = if grid > 1e-6 { grid } else { 0.05 };
    let edge_tol = (margin * 0.55).clamp(0.65, 1.25);
    // Add safe_grid + 0.05mm buffer and snap strictly INWARD so IEEE-754 half-grid rounding
    // never trims the corner courtyard below `edge_tol` (which previously caused `is_state_legal` to reject H1..H3).
    let inset = (max_half + edge_tol + safe_grid + 0.05).max(4.5);
    let snap_inward_min = |v: f64| -> f64 { round3(((v / safe_grid) - 1e-9).ceil() * safe_grid) };
    let snap_inward_max = |v: f64| -> f64 { round3(((v / safe_grid) + 1e-9).floor() * safe_grid) };
    let (x0, x1) = (snap_inward_min(bbox.min_x + inset), snap_inward_max(bbox.max_x - inset));
    let (y0, y1) = (snap_inward_min(bbox.min_y + inset), snap_inward_max(bbox.max_y - inset));
    if x1 <= x0 + 2.0 || y1 <= y0 + 2.0 { return 0; }
    let cx = snap(0.5 * (bbox.min_x + bbox.max_x), safe_grid);
    let cy = snap(0.5 * (bbox.min_y + bbox.max_y), safe_grid);

    // 2 holes -> diagonally opposite or left/right midpoint corners;
    // 4 holes -> all 4 corners; 6 holes -> 4 corners + 2 long-edge midpoints.
    let mut targets: Vec<(f64, f64)> = if hole_indices.len() == 2 {
        if bbox.width() >= bbox.height() {
            vec![(x0, cy), (x1, cy)]
        } else {
            vec![(cx, y0), (cx, y1)]
        }
    } else if bbox.width() >= bbox.height() {
        vec![(x0, y0), (x1, y0), (x0, y1), (x1, y1), (cx, y0), (cx, y1)]
    } else {
        vec![(x0, y0), (x1, y0), (x0, y1), (x1, y1), (x0, cy), (x1, cy)]
    };
    targets.truncate(hole_indices.len());

    // Atomic two-phase seating so freshly synced stacked holes never block each other's corner datums.
    let pairs: Vec<(usize, (f64, f64))> = hole_indices.into_iter().zip(targets.into_iter()).collect();
    let snapshot: Vec<(usize, PlacedState)> = pairs.iter().map(|&(si, _)| (si, states[si].clone())).collect();
    for &(si, (tx, ty)) in &pairs {
        let fp = &model.footprints[states[si].fp_idx];
        let (ox, oy) = origin_for_courtyard_center(tx, ty, 0.0, fp);
        states[si].x = round3(ox);
        states[si].y = round3(oy);
        states[si].rot = 0.0;
    }
    let mut seated = 0usize;
    for ((si, (tx, ty)), (_, prev)) in pairs.into_iter().zip(snapshot.into_iter()) {
        let cand = states[si].clone();
        if is_state_legal(model, &cand, si, states, bbox, margin, gap, keepouts) {
            states[si].locked = true;
            states[si].edge_locked = true;
            states[si].rot_locked = true;
            states[si].reason = "Mounting hole seated symmetrically at board mechanical datum.".into();
            seated += 1;
        } else {
            // If an existing locked keepout/connector blocks the exact ideal corner, nudge strictly inward
            // along edge/diagonal before falling back so mounting holes never stay stranded mid-board.
            let fp = &model.footprints[states[si].fp_idx];
            let dir_x = if tx <= cx { 1.0 } else { -1.0 };
            let dir_y = if ty <= cy { 1.0 } else { -1.0 };
            let mut nudged: Option<PlacedState> = None;
            'nudge: for step_mm in [0.2, 0.5, 1.0, 1.5, 2.0, 3.0, 4.0, 5.5, 7.0] {
                for &(mx, my) in &[
                    (tx + dir_x * step_mm, ty),
                    (tx, ty + dir_y * step_mm),
                    (tx + dir_x * step_mm, ty + dir_y * step_mm),
                ] {
                    let (ox, oy) = origin_for_courtyard_center(snap(mx, safe_grid), snap(my, safe_grid), 0.0, fp);
                    let mut try_st = states[si].clone();
                    try_st.x = round3(ox);
                    try_st.y = round3(oy);
                    try_st.rot = 0.0;
                    if is_state_legal(model, &try_st, si, states, bbox, margin, gap, keepouts) {
                        nudged = Some(try_st);
                        break 'nudge;
                    }
                }
            }
            if let Some(ok_st) = nudged {
                states[si] = ok_st;
                states[si].locked = true;
                states[si].edge_locked = true;
                states[si].rot_locked = true;
                states[si].reason = "Mounting hole seated at nearest legal board corner datum.".into();
                seated += 1;
            } else {
                states[si] = prev;
            }
        }
    }
    seated
}

/// Align groups of 4+ identical unlocked components (e.g. LED rows, tactile switch banks,
/// potentiometers) into a clean single-orientation uniform-pitch row or column.
pub(crate) fn align_repeated_part_arrays(
    model: &PcbSemanticModel,
    states: &mut [PlacedState],
    bbox: &BoundingBox2D,
    margin: f64,
    grid: f64,
    gap: f64,
    keepouts: &[BoundingBox2D],
) -> usize {
    let mut by_lib: HashMap<(String, String), Vec<usize>> = HashMap::new();
    for (si, st) in states.iter().enumerate() {
        if st.locked || st.edge_locked || st.rot_locked { continue; }
        let fp = &model.footprints[st.fp_idx];
        if !is_repeatable_array_part(fp, st.cluster) { continue; }
        // Only group genuinely distinct visual arrays (LEDs, switches, buttons, >2.2mm parts);
        // regular small SMD passives are already handled by placement_grid_aligner.
        if is_alignable_passive(fp) && st.cluster != FunctionalCluster::IndicatorLed { continue; }
        let lib_key = fp.library_link.trim().to_uppercase();
        if lib_key.is_empty() { continue; }
        by_lib
            .entry((st.layer.clone(), lib_key))
            .or_default()
            .push(si);
    }

    let mut aligned_arrays = 0usize;
    let mut keys: Vec<_> = by_lib.keys().cloned().collect();
    keys.sort();

    for key in keys {
        let mut group = by_lib.remove(&key).unwrap_or_default();
        if group.len() < 2 || group.len() > 16 { continue; }
        // Sort numerically/lexicographically by reference (e.g., D1, D2, D3, D4 or SW1..SW4)
        group.sort_by(|&a, &b| {
            let ra = &model.footprints[states[a].fp_idx].reference;
            let rb = &model.footprints[states[b].fp_idx].reference;
            ra.len().cmp(&rb.len()).then_with(|| ra.cmp(rb))
        });

        let centers: Vec<Point2D> = group
            .iter()
            .map(|&si| rotated_courtyard_center(states[si].x, states[si].y, states[si].rot, &model.footprints[states[si].fp_idx]))
            .collect();
        let (mut min_x, mut max_x, mut min_y, mut max_y) = (f64::INFINITY, f64::NEG_INFINITY, f64::INFINITY, f64::NEG_INFINITY);
        let (mut sx, mut sy) = (0.0, 0.0);
        for c in &centers {
            min_x = min_x.min(c.x); max_x = max_x.max(c.x);
            min_y = min_y.min(c.y); max_y = max_y.max(c.y);
            sx += c.x; sy += c.y;
        }
        let n = group.len() as f64;
        let horizontal = (max_x - min_x) >= (max_y - min_y);
        let fp0 = &model.footprints[states[group[0]].fp_idx];
        let shared_rot = normalize_cardinal(states[group[0]].rot);
        let cb0 = courtyard_box(0.0, 0.0, shared_rot, fp0);
        let raw_pitch = (if horizontal { cb0.width() } else { cb0.height() }) + gap.max(0.55);
        let pitch = ((raw_pitch / grid).ceil() * grid).max(grid);

        let mean_x = snap(sx / n, grid);
        let mean_y = snap(sy / n, grid);
        let span = pitch * (n - 1.0);
        let start = if horizontal {
            snap(mean_x - 0.5 * span, grid)
        } else {
            snap(mean_y - 0.5 * span, grid)
        };

        let snapshot: Vec<(usize, PlacedState)> = group.iter().map(|&si| (si, states[si].clone())).collect();
        // Phase 1: Tentatively write all array members together so old positions don't self-block.
        for (k, &si) in group.iter().enumerate() {
            let fp = &model.footprints[states[si].fp_idx];
            let (tx, ty) = if horizontal {
                (start + (k as f64) * pitch, mean_y)
            } else {
                (mean_x, start + (k as f64) * pitch)
            };
            let (ox, oy) = origin_for_courtyard_center(tx, ty, shared_rot, fp);
            states[si].x = snap(ox, grid);
            states[si].y = snap(oy, grid);
            states[si].rot = shared_rot;
            states[si].reason = format!(
                "Aligned in uniform {}-part array ({:.2}mm equal pitch).",
                group.len(),
                pitch
            );
        }
        // Phase 2: Verify every member is strictly legal; rollback atomically if blocked.
        let all_legal = group.iter().all(|&si| {
            let cand = states[si].clone();
            is_state_legal(model, &cand, si, states, bbox, margin, gap, keepouts)
        });
        if all_legal { aligned_arrays += 1; } else {
            for (si, prev) in snapshot {
                states[si] = prev;
            }
        }
    }
    aligned_arrays
}

/// Align 2-pin passives coupled by a private 2-pin signal net (e.g., LED + series
/// current-limiting resistor, RC filter pair, voltage divider pair) side-by-side with
/// minimum pin-to-pin distance and zero wire twist.
pub(crate) fn align_coupled_passive_pairs(
    model: &PcbSemanticModel,
    states: &mut [PlacedState],
    bbox: &BoundingBox2D,
    margin: f64,
    grid: f64,
    gap: f64,
    keepouts: &[BoundingBox2D],
) -> usize {
    let mut net_members: HashMap<u32, Vec<(usize, usize)>> = HashMap::new();
    for (si, st) in states.iter().enumerate() {
        let fp = &model.footprints[st.fp_idx];
        for (pi, pad) in fp.pads.iter().enumerate() {
            if pad.net_id <= 1 { continue; }
            if let Some(nd) = model.nets.get(&pad.net_id) {
                if nd.is_power { continue; }
            }
            net_members.entry(pad.net_id).or_default().push((si, pi));
        }
    }

    let mut aligned = 0usize;
    let mut net_ids: Vec<u32> = net_members.keys().copied().collect();
    net_ids.sort_unstable();

    for nid in net_ids {
        let members = &net_members[&nid];
        if members.len() != 2 { continue; }
        let ((sa, pa), (sb, pb)) = (members[0], members[1]);
        if sa == sb || states[sa].layer != states[sb].layer { continue; }
        let (fpa, fpb) = (&model.footprints[states[sa].fp_idx], &model.footprints[states[sb].fp_idx]);
        if fpa.pads.len() != 2 || fpb.pads.len() != 2 { continue; }
        // Choose anchor (larger part or LED/locked) and mover (smaller unlocked 2-pin passive).
        let (anchor, anchor_pi, mover, mover_pi) = if states[sb].locked || states[sb].edge_locked {
            if states[sa].locked || states[sa].edge_locked { continue; }
            (sb, pb, sa, pa)
        } else if states[sa].locked
            || states[sa].edge_locked
            || states[sa].cluster == FunctionalCluster::IndicatorLed
            || (fpa.courtyard_width * fpa.courtyard_length >= fpb.courtyard_width * fpb.courtyard_length)
        {
            (sa, pa, sb, pb)
        } else {
            (sb, pb, sa, pa)
        };

        let fp_a = &model.footprints[states[anchor].fp_idx];
        let fp_m = &model.footprints[states[mover].fp_idx];
        if !is_alignable_passive(fp_m) { continue; }

        let cur_dist = world_pad(fp_a, &states[anchor], anchor_pi)
            .dist(world_pad(fp_m, &states[mover], mover_pi));
        if cur_dist <= 2.2 { continue; }

        let ca = rotated_courtyard_center(states[anchor].x, states[anchor].y, states[anchor].rot, fp_a);
        let ba = courtyard_box(states[anchor].x, states[anchor].y, states[anchor].rot, fp_a);
        let want_vert = ba.height() >= ba.width();
        let rots: Vec<f64> = if states[mover].rot_locked {
            vec![states[mover].rot]
        } else {
            let r0 = aspect_aligned_rotation(fp_m, want_vert);
            vec![r0, normalize_cardinal(r0 + 180.0)]
        };

        let mut best: Option<(f64, PlacedState)> = None;
        for rot in rots {
            let bm = courtyard_box(0.0, 0.0, rot, fp_m);
            let dx = 0.5 * (ba.width() + bm.width()) + gap;
            let dy = 0.5 * (ba.height() + bm.height()) + gap;
            for (cx, cy) in [
                (ca.x + dx, ca.y),
                (ca.x - dx, ca.y),
                (ca.x, ca.y + dy),
                (ca.x, ca.y - dy),
            ] {
                let (ox, oy) = origin_for_courtyard_center(snap(cx, grid), snap(cy, grid), rot, fp_m);
                let mut cand = states[mover].clone();
                cand.x = snap(ox, grid);
                cand.y = snap(oy, grid);
                cand.rot = rot;
                if !is_state_legal(model, &cand, mover, states, bbox, margin, gap, keepouts) { continue; }
                let d = world_pad(fp_a, &states[anchor], anchor_pi)
                    .dist(world_pad(fp_m, &cand, mover_pi));
                if d + 0.35 < cur_dist && best.as_ref().map_or(true, |(bd, _)| d < *bd) {
                    cand.reason = format!("Coupled passive aligned beside {} ({:.2}mm pad-to-pad).", fp_a.reference, d);
                    best = Some((d, cand));
                }
            }
        }
        if let Some((_, win)) = best {
            states[mover] = win;
            aligned += 1;
        }
    }
    aligned
}

fn lerp_score(val: f64, good: f64, bad: f64) -> f64 {
    if (bad - good).abs() < 1e-9 { return 1.0; }
    ((bad - val) / (bad - good)).clamp(0.0, 1.0)
}

/// Deterministic 0-100 board elegance evaluation modeled on Copper's `BOARD_ELEGANCE.md`
/// and calibrated to our 10-board production KiCad corpus.
pub(crate) fn evaluate_board_elegance(
    model: &PcbSemanticModel,
    states: &[PlacedState],
    bbox: &BoundingBox2D,
    grid: f64,
    collision_count: usize,
    out_of_board_count: usize,
    passive_alignment_pct: f64,
    decoupling_median_mm: f64,
    packing_density_pct: f64,
) -> BoardEleganceReport {
    let mut worst = Vec::new();
    let bw = bbox.width().max(1.0);
    let bh = bbox.height().max(1.0);

    // 1. Space (25 pts): packing density vs 52% target + quadrant balance
    let density_err = (packing_density_pct - 52.0).abs();
    let density_ratio = lerp_score(density_err, 12.0, 42.0);
    let (cx, cy) = (0.5 * (bbox.min_x + bbox.max_x), 0.5 * (bbox.min_y + bbox.max_y));
    let mut quad_area = [0.0f64; 4];
    for st in states {
        let fp = &model.footprints[st.fp_idx];
        let c = rotated_courtyard_center(st.x, st.y, st.rot, fp);
        let q = (if c.x >= cx { 1 } else { 0 }) + (if c.y >= cy { 2 } else { 0 });
        quad_area[q] += fp.courtyard_width * fp.courtyard_length;
    }
    let q_total: f64 = quad_area.iter().sum::<f64>().max(1e-6);
    let q_max = quad_area.iter().copied().fold(0.0f64, f64::max) / q_total;
    let balance_ratio = lerp_score(q_max, 0.35, 0.75);
    let space_score = 25.0 * (0.65 * density_ratio + 0.35 * balance_ratio);
    if packing_density_pct < 20.0 {
        worst.push(format!("Sparse board utilization ({:.1}%, target 35-65%).", packing_density_pct));
    }

    // 2. Connectors (20 pts): edge connectors near board perimeter
    let mut conn_n = 0usize;
    let mut conn_sum = 0.0f64;
    for st in states {
        if !is_perimeter_component(st.cluster) { continue; }
        conn_n += 1;
        let fp = &model.footprints[st.fp_idx];
        let b = if uses_body_flush_edge_alignment(fp, st.cluster) {
            body_box(st.x, st.y, st.rot, fp)
        } else {
            courtyard_box(st.x, st.y, st.rot, fp)
        };
        let d_edge = (b.min_x - bbox.min_x)
            .min(bbox.max_x - b.max_x)
            .min(b.min_y - bbox.min_y)
            .min(bbox.max_y - b.max_y)
            .max(0.0);
        let s = lerp_score(d_edge, 2.0, 8.0);
        conn_sum += s;
        if d_edge > 4.5 {
            worst.push(format!("Perimeter part {} sits {:.1}mm inside edge.", model.footprints[st.fp_idx].reference, d_edge));
        }
    }
    let connectors_score = if conn_n > 0 { 20.0 * (conn_sum / conn_n as f64) } else { 20.0 };

    // 3. Order (25 pts): cardinal rotations + grid snap + passive alignment %
    let mut cardinal_ok = 0usize;
    let mut grid_ok = 0usize;
    let g_step = grid.max(0.25).min(0.5);
    for st in states {
        let r_mod = st.rot.rem_euclid(90.0);
        if r_mod < 0.5 || (90.0 - r_mod) < 0.5 { cardinal_ok += 1; }
        let gx = (st.x / g_step - (st.x / g_step).round()).abs() * g_step;
        let gy = (st.y / g_step - (st.y / g_step).round()).abs() * g_step;
        let fp = &model.footprints[st.fp_idx];
        if (gx <= 0.06 && gy <= 0.06) || (uses_body_flush_edge_alignment(fp, st.cluster) && (gx <= 0.06 || gy <= 0.06)) { grid_ok += 1; }
    }
    let n_all = states.len().max(1) as f64;
    let card_ratio = cardinal_ok as f64 / n_all;
    let grid_ratio = grid_ok as f64 / n_all;
    let align_ratio = (passive_alignment_pct / 100.0).clamp(0.0, 1.0);
    let order_score = 25.0 * (0.30 * card_ratio + 0.30 * grid_ratio + 0.40 * align_ratio);
    if passive_alignment_pct < 75.0 && states.len() >= 6 {
        worst.push(format!("Passive alignment {:.1}% (target >= 80%).", passive_alignment_pct));
    }

    // 4. Proximity (20 pts): decoupling distance to IC VDD pads
    let prox_ratio = if decoupling_median_mm > 0.01 {
        lerp_score(decoupling_median_mm, 3.2, 10.0)
    } else {
        1.0
    };
    let proximity_score = 20.0 * prox_ratio;
    if decoupling_median_mm > 5.5 {
        worst.push(format!("Decoupling median {:.2}mm from IC pads (target <= 4.0mm).", decoupling_median_mm));
    }

    // 5. Holes (10 pts): mounting hole symmetry about centerlines
    let holes: Vec<Point2D> = states
        .iter()
        .filter(|s| is_mounting_hole_fp(&model.footprints[s.fp_idx]))
        .map(|s| rotated_courtyard_center(s.x, s.y, s.rot, &model.footprints[s.fp_idx]))
        .collect();
    let holes_score = if holes.len() >= 2 {
        let mut sym_ok = 0usize;
        for h in &holes {
            let mx = 2.0 * cx - h.x;
            let my = 2.0 * cy - h.y;
            let has_mirror = holes.iter().any(|o| {
                ((o.x - mx).abs() < 0.8 && (o.y - h.y).abs() < 0.8)
                    || ((o.x - h.x).abs() < 0.8 && (o.y - my).abs() < 0.8)
            });
            if has_mirror { sym_ok += 1; }
        }
        10.0 * (sym_ok as f64 / holes.len() as f64)
    } else {
        10.0
    };

    let ungated = (space_score + connectors_score + order_score + proximity_score + holes_score).clamp(0.0, 100.0);
    let gated = if collision_count > 0 || out_of_board_count > 0 {
        if collision_count > 0 {
            worst.insert(0, format!("{} courtyard collision(s) gate elegance score <= 49.", collision_count));
        }
        if out_of_board_count > 0 {
            worst.insert(0, format!("{} footprint(s) outside {:.1}x{:.1}mm board outline.", out_of_board_count, bw, bh));
        }
        ungated.min(49.0)
    } else {
        ungated
    };

    worst.truncate(5);
    BoardEleganceReport {
        score: round3(gated),
        ungated_score: round3(ungated),
        space_score: round3(space_score),
        connectors_score: round3(connectors_score),
        order_score: round3(order_score),
        proximity_score: round3(proximity_score),
        holes_score: round3(holes_score),
        worst_findings: worst,
    }
}

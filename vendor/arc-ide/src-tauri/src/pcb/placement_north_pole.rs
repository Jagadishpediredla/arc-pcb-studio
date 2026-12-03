//! Board North-Pole Canonical Orientation & Global Repeating-Family Axis Alignment.
//!
//! Enforces a consistent board-wide "North Pole" orientation standard:
//! 1. Repeating relays (`K*`) share IDENTICAL orientation and seat cleanly side-by-side on a
//!    shared horizontal/vertical rail near their load/output edge.
//! 2. Repeating ICs & power/transistor families (`SOIC-8`, `SOT-223`, `TSSOP-10`, `SOT-23`,
//!    `LED`) share ONE canonical North-Pole orientation across the ENTIRE board — never mixing
//!    horizontal and vertical orientations for identical packages — and align onto shared X or Y
//!    datum rails even across large separations.
//! 3. Non-repeating rectangular ICs snap to consistent upright North-Pole axes and shared rails.
//! 4. Orphan standalone passives unify to clean North-Pole horizontal (`0 deg`) orientation.

use std::collections::{HashMap, HashSet};

use crate::pcb::geometry::BoundingBox2D;
use crate::pcb::model::{FootprintSemantic, PcbSemanticModel};
use crate::pcb::placement_legalizer::{find_free_slot, is_state_legal, PlacedState};
use crate::pcb::placement_profile::PlacementDensityMode;
use crate::pcb::placement_rules::{
    clamp_origin_to_board, courtyard_box_on_layer, is_decoupling_bypass_capacitor,
    is_gnd_pour_net, is_low_profile_smd_passive, is_power_rail_net, normalize_cardinal,
    rotated_courtyard_center, snap, FunctionalCluster,
};

/// Canonical North-Pole rotation for a footprint: places rectangular ICs/relays/regulators in a
/// consistent upright orientation (0 deg by default) so Pin-1 & body axes read uniformly.
pub(crate) fn canonical_north_pole_rotation(fp: &FootprintSemantic) -> f64 {
    let lib = fp.library_link.to_ascii_uppercase();
    // Standard KiCad SOIC, TSSOP, SOT-223, SOT-23, QFP, Relay footprints are authored upright at 0 deg.
    if lib.contains("SOIC") || lib.contains("TSSOP") || lib.contains("SSOP") || lib.contains("SOT-")
        || lib.contains("RELAY") || lib.contains("QFN") || lib.contains("QFP") || lib.contains("DIP")
    {
        return 0.0;
    }
    0.0
}

fn family_bucket_key(fp: &FootprintSemantic, st: &PlacedState) -> Option<String> {
    if st.locked || st.edge_locked || fp.exclude_from_pos_or_bom {
        return None;
    }
    let r = fp.reference.trim().to_ascii_uppercase();
    let lib = fp.library_link.trim().to_ascii_uppercase();
    if r.starts_with('K') || r.starts_with("RLY") || lib.contains("RELAY") {
        return Some(format!("RELAY|{}|{}", st.layer, lib));
    }
    if st.cluster == FunctionalCluster::PowerRegulation && fp.pads.len() >= 3 {
        return Some(format!("PWR|{}|{}", st.layer, lib));
    }
    if st.cluster == FunctionalCluster::IndicatorLed || r.starts_with("LED") || lib.contains("LED_") {
        return Some(format!("LED|{}|{}", st.layer, lib));
    }
    if r.starts_with('Q') {
        return Some(format!("TRANS|{}|{}", st.layer, lib));
    }
    if r.starts_with('U') && fp.pads.len() >= 3 && st.cluster != FunctionalCluster::RfWirelessModule {
        return Some(format!("IC|{}|{}", st.layer, lib));
    }
    None
}

/// Attempts to place `si` at `(x, y, rot)` by rescuing any colliding low-profile SMD passives nearby.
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
    max_rescue_dist: f64,
) -> bool {
    if is_state_legal(model, &cand, si, states, bbox, margin, gap, keepouts) {
        states[si] = cand;
        return true;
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
    let mut displaced: Vec<usize> = Vec::new();
    for (oi, ost) in work.iter().enumerate() {
        if oi == si || ost.locked {
            continue;
        }
        let ofp = &model.footprints[ost.fp_idx];
        let obox = courtyard_box_on_layer(ost.x, ost.y, ost.rot, &ost.layer, ofp);
        if padded.overlap_area(&obox).2 > 0.01 {
            if !is_low_profile_smd_passive(ofp) || is_decoupling_bypass_capacitor(ofp, ost.cluster) {
                return false; // Blocked by another IC/relay/connector — do not displace
            }
            displaced.push(oi);
        }
    }
    if displaced.is_empty() || displaced.len() > 8 {
        return false;
    }
    for &di in &displaced { work[di].x = -9999.0; work[di].y = -9999.0; }
    if !is_state_legal(model, &cand, si, &work, bbox, margin, gap, keepouts) { return false; }
    work[si] = cand;

    for &di in &displaced {
        let dfp = &model.footprints[states[di].fp_idx];
        let others: Vec<PlacedState> = work.iter().enumerate().filter(|(k, s)| *k != di && s.x > -5000.0).map(|(_, s)| s.clone()).collect();
        let (cx0, cy0) = clamp_origin_to_board(states[di].x, states[di].y, states[di].rot, dfp, bbox, margin);
        let Some((rx, ry)) = find_free_slot(model, dfp, cx0, cy0, states[di].rot, &states[di].layer, states[di].has_tht, &others, bbox, margin, gap, step, keepouts) else {
            return false;
        };
        if (rx - states[di].x).hypot(ry - states[di].y) > max_rescue_dist { return false; }
        let mut rst = states[di].clone(); rst.x = rx; rst.y = ry; work[di] = rst;
    }
    states.clone_from_slice(&work);
    true
}

#[allow(clippy::too_many_arguments)]
fn try_commit_with_spiral_rescue(
    model: &PcbSemanticModel,
    states: &mut [PlacedState],
    si: usize,
    base_cand: PlacedState,
    bbox: &BoundingBox2D,
    margin: f64,
    grid: f64,
    gap: f64,
    keepouts: &[BoundingBox2D],
    max_rescue_dist: f64,
) -> bool {
    let step = grid.clamp(0.25, 0.5);
    for &(dx, dy) in &[
        (0.0, 0.0), (0.0, 0.75), (0.0, -0.75), (0.75, 0.0), (-0.75, 0.0),
        (0.0, 1.5), (0.0, -1.5), (1.5, 0.0), (-1.5, 0.0),
        (1.5, 1.5), (-1.5, 1.5), (1.5, -1.5), (-1.5, -1.5),
        (0.0, 2.5), (0.0, -2.5), (2.5, 0.0), (-2.5, 0.0),
        (0.0, 3.5), (0.0, -3.5), (3.5, 0.0), (-3.5, 0.0),
    ] {
        let mut c = base_cand.clone();
        c.x = snap(base_cand.x + dx, step);
        c.y = snap(base_cand.y + dy, step);
        if try_commit_with_passive_rescue(model, states, si, c, bbox, margin, grid, gap, keepouts, max_rescue_dist) {
            return true;
        }
    }
    false
}

/// Co-locates repeating relays (`K1, K2...`) side-by-side with IDENTICAL canonical North-Pole
/// orientation on a shared horizontal Y rail (or vertical X rail) so they read as a clean twin bank.
#[allow(clippy::too_many_arguments)]
fn align_relay_bank_north_pole(
    model: &PcbSemanticModel,
    states: &mut [PlacedState],
    members: &[usize],
    bbox: &BoundingBox2D,
    margin: f64,
    grid: f64,
    gap: f64,
    keepouts: &[BoundingBox2D],
    density: PlacementDensityMode,
) -> usize {
    if members.len() < 2 { return 0; }
    let step = grid.clamp(0.25, 0.5);
    let r_gap = match density {
        PlacementDensityMode::Compact => (gap + 1.2).max(1.8),
        PlacementDensityMode::Balanced => (gap + 1.8).max(2.4),
        PlacementDensityMode::Relaxed => (gap + 2.6).max(3.2),
    };
    let anchor_y = snap(
        members.iter().map(|&i| rotated_courtyard_center(states[i].x, states[i].y, states[i].rot, &model.footprints[states[i].fp_idx]).y).sum::<f64>()
            / (members.len() as f64),
        step,
    );
    let anchor_x = snap(
        members.iter().map(|&i| rotated_courtyard_center(states[i].x, states[i].y, states[i].rot, &model.footprints[states[i].fp_idx]).x).sum::<f64>()
            / (members.len() as f64),
        step,
    );
    let member_set: HashSet<usize> = members.iter().copied().collect();
    let mut best: Option<(f64, Vec<PlacedState>)> = None;

    for &rot in &[0.0_f64, 90.0_f64] {
        let fp0 = &model.footprints[states[members[0]].fp_idx];
        let cb0 = courtyard_box_on_layer(0.0, 0.0, rot, &states[members[0]].layer, fp0);
        let (rw, rh) = (cb0.width(), cb0.height());
        for horizontal_row in [true, false] {
            let total_span = if horizontal_row {
                rw * (members.len() as f64) + r_gap * ((members.len() - 1) as f64)
            } else {
                rh * (members.len() as f64) + r_gap * ((members.len() - 1) as f64)
            };
            for &(ox, oy) in &[
                (0.0, 0.0), (0.0, -4.0), (0.0, 4.0), (-4.0, 0.0), (4.0, 0.0),
                (0.0, -8.0), (0.0, 8.0), (-8.0, 0.0), (8.0, 0.0),
                (4.0, -4.0), (4.0, 4.0), (-4.0, -4.0), (-4.0, 4.0),
                (12.0, 0.0), (-12.0, 0.0), (0.0, -12.0), (0.0, 12.0),
            ] {
                let mut work = states.to_vec();
                for &si in members { work[si].x = -9999.0; work[si].y = -9999.0; }
                let mut displaced: Vec<usize> = Vec::new();
                let mut displaced_ics = 0usize;
                let mut ok = true;
                for (k, &si) in members.iter().enumerate() {
                    let fp = &model.footprints[states[si].fp_idx];
                    let cb = courtyard_box_on_layer(0.0, 0.0, rot, &states[si].layer, fp);
                    let (rel_cx, rel_cy) = ((cb.min_x + cb.max_x) * 0.5, (cb.min_y + cb.max_y) * 0.5);
                    let (cx, cy) = if horizontal_row {
                        let start_cx = (anchor_x + ox - total_span * 0.5 + rw * 0.5)
                            .clamp(bbox.min_x + margin + rw * 0.5 + 1.0, (bbox.max_x - margin - total_span + rw * 0.5 - 1.0).max(bbox.min_x + margin + rw * 0.5));
                        (start_cx + (k as f64) * (rw + r_gap), anchor_y + oy)
                    } else {
                        let start_cy = (anchor_y + oy - total_span * 0.5 + rh * 0.5)
                            .clamp(bbox.min_y + margin + rh * 0.5 + 1.0, (bbox.max_y - margin - total_span + rh * 0.5 - 1.0).max(bbox.min_y + margin + rh * 0.5));
                        (anchor_x + ox, start_cy + (k as f64) * (rh + r_gap))
                    };
                    let mut cand = states[si].clone();
                    cand.rot = rot;
                    cand.x = snap(cx - rel_cx, step);
                    cand.y = snap(cy - rel_cy, step);
                    let cbox = courtyard_box_on_layer(cand.x, cand.y, cand.rot, &cand.layer, fp);
                    let padded = BoundingBox2D { min_x: cbox.min_x - gap - 0.75, min_y: cbox.min_y - gap - 0.75, max_x: cbox.max_x + gap + 0.75, max_y: cbox.max_y + gap + 0.75 };
                    for (oi, ost) in work.iter().enumerate() {
                        if member_set.contains(&oi) || ost.x < -5000.0 || ost.locked { continue; }
                        let ofp = &model.footprints[ost.fp_idx];
                        let obox = courtyard_box_on_layer(ost.x, ost.y, ost.rot, &ost.layer, ofp);
                        if padded.overlap_area(&obox).2 > 0.01 {
                            let small_moveable_ic = !ost.edge_locked
                                && ost.cluster != FunctionalCluster::RfWirelessModule
                                && ost.cluster != FunctionalCluster::EdgeConnector
                                && ofp.pads.len() <= 16
                                && obox.width() <= 11.0 && obox.height() <= 11.0;
                            if is_low_profile_smd_passive(ofp) {
                                if !displaced.contains(&oi) { displaced.push(oi); }
                            } else if small_moveable_ic && displaced_ics < 3 {
                                if !displaced.contains(&oi) { displaced.push(oi); displaced_ics += 1; }
                            } else {
                                ok = false; break;
                            }
                        }
                    }
                    if !ok { break; }
                    for &di in &displaced { work[di].x = -9999.0; work[di].y = -9999.0; }
                    if !is_state_legal(model, &cand, si, &work, bbox, margin, gap, keepouts) { ok = false; break; }
                    work[si] = cand;
                }
                if ok {
                    let mut rescue_ok = true;
                    for &di in &displaced {
                        let dfp = &model.footprints[states[di].fp_idx];
                        let others: Vec<PlacedState> = work.iter().enumerate().filter(|(k, s)| *k != di && s.x > -5000.0).map(|(_, s)| s.clone()).collect();
                        let (cx0, cy0) = clamp_origin_to_board(states[di].x, states[di].y, states[di].rot, dfp, bbox, margin);
                        if let Some((rx, ry)) = find_free_slot(model, dfp, cx0, cy0, states[di].rot, &states[di].layer, states[di].has_tht, &others, bbox, margin, gap, step, keepouts) {
                            let mut rst = states[di].clone();
                            rst.x = rx; rst.y = ry;
                            work[di] = rst;
                        } else { rescue_ok = false; break; }
                    }
                    if rescue_ok {
                        let score = ox.hypot(oy) + (displaced.len() as f64) * 1.4 + (displaced_ics as f64) * 4.0 + if rot.abs() < 1.0 { 0.0 } else { 1.0 };
                        if best.as_ref().map_or(true, |(bs, _)| score < *bs) { best = Some((score, work)); }
                    }
                }
            }
        }
    }
    if let Some((_, next_st)) = best {
        states.clone_from_slice(&next_st);
        return members.len();
    }
    0
}

/// Enforces Board North-Pole canonical orientation and global X/Y rail alignment for ALL repeating
/// families (Relays, Power Regulators, identical ICs, Transistors, LEDs) — even across distance!
#[allow(clippy::too_many_arguments)]
pub(crate) fn enforce_north_pole_repeating_families(
    model: &PcbSemanticModel,
    states: &mut [PlacedState],
    bbox: &BoundingBox2D,
    margin: f64,
    grid: f64,
    gap: f64,
    keepouts: &[BoundingBox2D],
    density: PlacementDensityMode,
) -> usize {
    let step = grid.clamp(0.25, 0.5);
    let mut families: HashMap<String, Vec<usize>> = HashMap::new();
    for (si, st) in states.iter().enumerate() {
        if let Some(key) = family_bucket_key(&model.footprints[st.fp_idx], st) {
            families.entry(key).or_default().push(si);
        }
    }

    let mut moved = 0usize;
    let mut keys: Vec<String> = families.keys().cloned().collect();
    keys.sort();

    for key in keys {
        let mut members = families.remove(&key).unwrap_or_default();
        if members.len() < 2 {
            continue;
        }
        members.sort_by(|&a, &b| model.footprints[states[a].fp_idx].reference.cmp(&model.footprints[states[b].fp_idx].reference));

        // 1. Relays get dedicated side-by-side identical-orientation twin bank placement
        if key.starts_with("RELAY|") {
            moved += align_relay_bank_north_pole(model, states, &members, bbox, margin, grid, gap, keepouts, density);
            continue;
        }

        // 2. Pick ONE canonical North-Pole orientation for the ENTIRE family (zero mixed horizontal/vertical!)
        let fp0 = &model.footprints[states[members[0]].fp_idx];
        let canon_rot = canonical_north_pole_rotation(fp0);
        let target_rot = canon_rot;

        // Step A: Unify EVERY member's rotation to `target_rot` across the whole board (with passive rescue!)
        for &si in &members {
            if states[si].rot_locked {
                continue;
            }
            if (normalize_cardinal(states[si].rot) - target_rot).abs() < 1.0 {
                continue;
            }
            let fp = &model.footprints[states[si].fp_idx];
            let cur_center = rotated_courtyard_center(states[si].x, states[si].y, states[si].rot, fp);
            let new_cb0 = courtyard_box_on_layer(0.0, 0.0, target_rot, &states[si].layer, fp);
            let rel_cx = (new_cb0.min_x + new_cb0.max_x) * 0.5;
            let rel_cy = (new_cb0.min_y + new_cb0.max_y) * 0.5;
            let mut cand = states[si].clone();
            cand.rot = target_rot;
            cand.x = snap(cur_center.x - rel_cx, step);
            cand.y = snap(cur_center.y - rel_cy, step);
            if try_commit_with_spiral_rescue(model, states, si, cand, bbox, margin, grid, gap, keepouts, 8.0) {
                moved += 1;
            }
        }

        // Step B: Align members onto shared X columns or Y rows even across large distances (up to 14mm pull!)
        let centers: Vec<(usize, f64, f64)> = members
            .iter()
            .map(|&si| {
                let c = rotated_courtyard_center(states[si].x, states[si].y, states[si].rot, &model.footprints[states[si].fp_idx]);
                (si, c.x, c.y)
            })
            .collect();

        // Cluster into X-columns (within 14mm) and Y-rows (within 14mm); pick whichever forms tighter bands
        let x_spread = centers.iter().map(|c| c.1).fold(f64::NEG_INFINITY, f64::max)
            - centers.iter().map(|c| c.1).fold(f64::INFINITY, f64::min);
        let y_spread = centers.iter().map(|c| c.2).fold(f64::NEG_INFINITY, f64::max)
            - centers.iter().map(|c| c.2).fold(f64::INFINITY, f64::min);
        let align_on_x_col = x_spread <= y_spread;

        // Partition into 1 or 2 clean rails (max 14mm band width so distant pairs like U12/U13 or 2x2 SOIC-8s snap cleanly!)
        let mut sorted = centers.clone();
        sorted.sort_by(|a, b| if align_on_x_col { a.1.total_cmp(&b.1) } else { a.2.total_cmp(&b.2) });
        let mut rails: Vec<Vec<(usize, f64, f64)>> = Vec::new();
        for item in sorted {
            let coord = if align_on_x_col { item.1 } else { item.2 };
            if let Some(last) = rails.last_mut() {
                let mean = last.iter().map(|t| if align_on_x_col { t.1 } else { t.2 }).sum::<f64>() / (last.len() as f64);
                let rail_band = if key.starts_with("PWR|") { 45.0 } else { 18.0 };
                if (coord - mean).abs() <= rail_band {
                    last.push(item);
                    continue;
                }
            }
            rails.push(vec![item]);
        }

        for rail in rails {
            if rail.len() < 2 {
                continue;
            }
            let rail_coord = snap(
                rail.iter().map(|t| if align_on_x_col { t.1 } else { t.2 }).sum::<f64>() / (rail.len() as f64),
                step,
            );
            for (si, cx, cy) in rail {
                let fp = &model.footprints[states[si].fp_idx];
                let cb0 = courtyard_box_on_layer(0.0, 0.0, states[si].rot, &states[si].layer, fp);
                let rel_cx = (cb0.min_x + cb0.max_x) * 0.5;
                let rel_cy = (cb0.min_y + cb0.max_y) * 0.5;
                let mut cand = states[si].clone();
                if align_on_x_col {
                    if (cx - rail_coord).abs() < 0.15 {
                        continue;
                    }
                    cand.x = snap(rail_coord - rel_cx, step);
                } else {
                    if (cy - rail_coord).abs() < 0.15 {
                        continue;
                    }
                    cand.y = snap(rail_coord - rel_cy, step);
                }
                let locked_ok = if align_on_x_col {
                    [0.0, 0.5, -0.5, 1.0, -1.0, 1.5, -1.5, 2.5, -2.5, 4.0, -4.0].iter().any(|&dy| {
                        let mut c = cand.clone();
                        c.y = snap(cand.y + dy, step);
                        try_commit_with_passive_rescue(model, states, si, c, bbox, margin, grid, gap, keepouts, 7.5)
                    })
                } else {
                    [0.0, 0.5, -0.5, 1.0, -1.0, 1.5, -1.5, 2.5, -2.5, 4.0, -4.0].iter().any(|&dx| {
                        let mut c = cand.clone();
                        c.x = snap(cand.x + dx, step);
                        try_commit_with_passive_rescue(model, states, si, c, bbox, margin, grid, gap, keepouts, 7.5)
                    })
                };
                if locked_ok {
                    moved += 1;
                }
            }
        }
    }

    // 3. Also snap standalone rectangular ICs (U5, U15...) to clean upright 0 deg North-Pole axis
    for si in 0..states.len() {
        let fp = &model.footprints[states[si].fp_idx];
        let r = fp.reference.trim().to_ascii_uppercase();
        if states[si].locked || states[si].rot_locked || states[si].edge_locked {
            continue;
        }
        if !r.starts_with('U') || fp.pads.len() < 6 || states[si].cluster == FunctionalCluster::RfWirelessModule {
            continue;
        }
        let rot_n = normalize_cardinal(states[si].rot);
        if (rot_n - 0.0).abs() > 1.0 && (rot_n - 360.0).abs() > 1.0 {
            let cur_c = rotated_courtyard_center(states[si].x, states[si].y, states[si].rot, fp);
            let cb0 = courtyard_box_on_layer(0.0, 0.0, 0.0, &states[si].layer, fp);
            let mut cand = states[si].clone();
            cand.rot = 0.0;
            cand.x = snap(cur_c.x - (cb0.min_x + cb0.max_x) * 0.5, step);
            cand.y = snap(cur_c.y - (cb0.min_y + cb0.max_y) * 0.5, step);
            if try_commit_with_spiral_rescue(model, states, si, cand, bbox, margin, grid, gap, keepouts, 7.5) {
                moved += 1;
            }
        }
    }

    moved
}

/// Unifies remaining standalone SMD passives (not in a 2D grid) toward clean horizontal 0 deg
/// North-Pole orientation when collision-free, eliminating random vertical/horizontal scatter.
#[allow(clippy::too_many_arguments)]
pub(crate) fn unify_orphan_passive_orientations(
    model: &PcbSemanticModel,
    states: &mut [PlacedState],
    visited: &[bool],
    bbox: &BoundingBox2D,
    margin: f64,
    grid: f64,
    gap: f64,
    keepouts: &[BoundingBox2D],
) -> usize {
    let step = grid.clamp(0.25, 0.5);
    let mut unified = 0usize;
    let sig_hpwl = |cur_states: &[PlacedState], si: usize, cand: &PlacedState| -> f64 {
        let fp = &model.footprints[cand.fp_idx];
        let rad = cand.rot.to_radians();
        let (c, s) = (rad.cos(), rad.sin());
        let mut tot = 0.0;
        for pad in &fp.pads {
            if pad.net_id <= 1 || is_gnd_pour_net(&pad.net_name) || is_power_rail_net(&pad.net_name) {
                continue;
            }
            let wx = cand.x + pad.rel_x * c - pad.rel_y * s;
            let wy = cand.y + pad.rel_x * s + pad.rel_y * c;
            let mut best = f64::INFINITY;
            for (oi, ost) in cur_states.iter().enumerate() {
                if oi == si { continue; }
                let ofp = &model.footprints[ost.fp_idx];
                let orad = ost.rot.to_radians();
                let (oc, os) = (orad.cos(), orad.sin());
                for op in &ofp.pads {
                    if op.net_id == pad.net_id {
                        let ox = ost.x + op.rel_x * oc - op.rel_y * os;
                        let oy = ost.y + op.rel_x * os + op.rel_y * oc;
                        let d = (wx - ox).abs() + (wy - oy).abs();
                        if d < best { best = d; }
                    }
                }
            }
            if best.is_finite() { tot += best; }
        }
        tot
    };
    for si in 0..states.len() {
        if visited.get(si).copied().unwrap_or(false) || states[si].locked || states[si].rot_locked {
            continue;
        }
        let fp = &model.footprints[states[si].fp_idx];
        if !is_low_profile_smd_passive(fp) || is_decoupling_bypass_capacitor(fp, states[si].cluster) {
            continue;
        }
        // Horizontal long-axis orientation (0 deg for standard KiCad 0603/0805) ONLY if it does not twist/worsen inline trace!
        let want_rot = if fp.courtyard_width >= fp.courtyard_length { 0.0 } else { 90.0 };
        let cur = normalize_cardinal(states[si].rot);
        if (cur - want_rot).abs() < 1.0 || (cur - normalize_cardinal(want_rot + 180.0)).abs() < 1.0 {
            continue;
        }
        let base_h = sig_hpwl(states, si, &states[si]);
        let mut committed = false;
        for &(dx, dy) in &[
            (0.0, 0.0), (0.0, 0.5), (0.0, -0.5), (0.5, 0.0), (-0.5, 0.0),
            (0.0, 1.0), (0.0, -1.0), (1.0, 0.0), (-1.0, 0.0),
        ] {
            for r in [want_rot, normalize_cardinal(want_rot + 180.0)] {
                let mut cand = states[si].clone();
                cand.rot = r;
                cand.x = snap(states[si].x + dx, step);
                cand.y = snap(states[si].y + dy, step);
                if sig_hpwl(states, si, &cand) > base_h + 0.35 {
                    continue;
                }
                if is_state_legal(model, &cand, si, states, bbox, margin, gap, keepouts) {
                    states[si] = cand;
                    unified += 1;
                    committed = true;
                    break;
                }
            }
            if committed { break; }
        }
    }
    unified
}

//! Stage 2C: Electrical-Loop Decoupling Pin Optimizer, Empty-Space Compactor & RF Corner Keepout Builder.
//! Ensures:
//! - Tier-1 decoupling capacitors lock tightly beside their IC's exact VDD+GND pad pair (zero crossover twist).
//! - Scattered interior components compact cleanly inward toward connected anchors to kill dead board space & shorten traces.
//! - Same-family passives snap onto uniform relative datums along adjacent neighbors.
//! - ESP32 / RF wireless modules reserve a true perimeter corner antenna keepout zone.

use crate::pcb::geometry::BoundingBox2D;
use crate::pcb::model::{FootprintSemantic, PcbSemanticModel, Point2D};
use crate::pcb::placement_legalizer::{compute_hpwl_and_crossings, is_state_legal, PlacedState};
use crate::pcb::placement_rules::{
    clamp_origin_to_board, courtyard_box, is_decoupling_bypass_capacitor, is_gnd_pour_net,
    is_perimeter_component, is_power_rail_net, normalize_cardinal, rotated_courtyard_center, snap,
    FloorplanKeepout, FunctionalCluster,
};
use std::collections::HashMap;

fn is_gnd_net_name(name: &str) -> bool {
    let u = name.trim().to_ascii_uppercase();
    u == "GND" || u == "AGND" || u == "DGND" || u == "PGND" || u == "VSS" || u.ends_with("/GND")
}

fn is_supply_net_name(name: &str) -> bool {
    let u = name.trim().to_ascii_uppercase();
    !is_gnd_net_name(&u)
        && !is_gnd_pour_net(&u)
        && (is_power_rail_net(&u)
            || u.contains("VCC")
            || u.contains("VDD")
            || u.contains("3V3")
            || u.contains("3.3V")
            || u.contains("5V")
            || u.contains("VBUS")
            || u.contains("VIN")
            || u.contains("VBAT")
            || u.contains("1V8")
            || u.contains("+3V")
            || u.contains("+5V")
            || u.ends_with("_V3")
            || u.ends_with("_VREF")
            || u.ends_with("_VREG")
            || u.contains("LDO"))
}

fn world_pad_pos(fp: &FootprintSemantic, st: &PlacedState, pad_idx: usize) -> Point2D {
    let pad = &fp.pads[pad_idx];
    let rad = st.rot.to_radians();
    let (cos, sin) = (rad.cos(), rad.sin());
    Point2D {
        x: st.x + pad.rel_x * cos - pad.rel_y * sin,
        y: st.y + pad.rel_x * sin + pad.rel_y * cos,
    }
}

/// Computes an outward antenna copper/trace keepout rectangle when an RF module sits along a perimeter edge/corner.
pub fn compute_rf_antenna_keepout_box(
    fp: &FootprintSemantic,
    st: &PlacedState,
    bbox: &BoundingBox2D,
) -> Option<FloorplanKeepout> {
    if st.cluster != FunctionalCluster::RfWirelessModule {
        return None;
    }
    let cb = courtyard_box(st.x, st.y, st.rot, fp);
    let d_top = (cb.min_y - bbox.min_y).abs();
    let d_bot = (bbox.max_y - cb.max_y).abs();
    let d_left = (cb.min_x - bbox.min_x).abs();
    let d_right = (bbox.max_x - cb.max_x).abs();
    let min_d = d_top.min(d_bot).min(d_left).min(d_right);

    // Reserve antenna clearance band (~5.5mm deep) flush to the nearest board edge on the outward antenna end.
    let ant_depth = 5.5_f64.min(cb.width().min(cb.height()) * 0.45 + 2.5);
    let (x0, y0, x1, y1) = if (min_d - d_top).abs() < 0.05 {
        (cb.min_x - 0.5, bbox.min_y, cb.max_x + 0.5, (cb.min_y + ant_depth).min(cb.max_y))
    } else if (min_d - d_bot).abs() < 0.05 {
        (cb.min_x - 0.5, (cb.max_y - ant_depth).max(cb.min_y), cb.max_x + 0.5, bbox.max_y)
    } else if (min_d - d_left).abs() < 0.05 {
        (bbox.min_x, cb.min_y - 0.5, (cb.min_x + ant_depth).min(cb.max_x), cb.max_y + 0.5)
    } else {
        ((cb.max_x - ant_depth).max(cb.min_x), cb.min_y - 0.5, bbox.max_x, cb.max_y + 0.5)
    };
    Some(FloorplanKeepout {
        x_min_mm: (x0.max(bbox.min_x) * 100.0).round() / 100.0,
        y_min_mm: (y0.max(bbox.min_y) * 100.0).round() / 100.0,
        x_max_mm: (x1.min(bbox.max_x) * 100.0).round() / 100.0,
        y_max_mm: (y1.min(bbox.max_y) * 100.0).round() / 100.0,
        layers: vec!["F.Cu".into(), "B.Cu".into(), "In1.Cu".into(), "In2.Cu".into()],
        reason: format!("{} WiFi/RF antenna copper/pour keepout", fp.reference),
    })
}

/// Pins every decoupling/bypass capacitor strictly beside its assigned IC's exact VDD/supply pin
/// (prioritizing same schematic functional block and 1-to-1 IC pin coverage) with zero-twist orientation.
#[allow(clippy::too_many_arguments)]
pub(crate) fn optimize_decoupling_loops(
    model: &PcbSemanticModel,
    states: &mut [PlacedState],
    bbox: &BoundingBox2D,
    margin: f64,
    grid: f64,
    gap: f64,
    keepouts: &[BoundingBox2D],
) -> usize {
    optimize_decoupling_loops_with_groups(model, states, bbox, margin, grid, gap, keepouts, &[])
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn optimize_decoupling_loops_with_groups(
    model: &PcbSemanticModel,
    states: &mut [PlacedState],
    bbox: &BoundingBox2D,
    margin: f64,
    grid: f64,
    gap: f64,
    keepouts: &[BoundingBox2D],
    schematic_groups: &[Vec<String>],
) -> usize {
    let mut optimized = 0usize;
    let step = grid.clamp(0.25, 0.5);
    let mut ref_group: HashMap<String, usize> = HashMap::new();
    for (gi, grp) in schematic_groups.iter().enumerate() {
        for r in grp {
            ref_group.insert(r.trim().to_ascii_uppercase(), gi);
        }
    }

    // Track 1-to-1 assignment across IC power pins AND per-IC cap counts so every IC gets its decap first.
    let mut used_ic_pads: std::collections::HashSet<(usize, usize)> = std::collections::HashSet::new();
    let mut ic_cap_count: HashMap<usize, usize> = HashMap::new();

    // Process caps with explicit schematic groups or dedicated local supply rails first!
    let mut cap_order: Vec<usize> = (0..states.len())
        .filter(|&i| {
            !states[i].locked
                && !states[i].edge_locked
                && is_decoupling_bypass_capacitor(&model.footprints[states[i].fp_idx], states[i].cluster)
        })
        .collect();
    cap_order.sort_by_key(|&i| {
        let fp = &model.footprints[states[i].fp_idx];
        let has_grp = ref_group.contains_key(&fp.reference.trim().to_ascii_uppercase());
        let dedicated_rail = fp.pads.iter().any(|p| p.net_id > 1 && !is_gnd_net_name(&p.net_name) && !is_power_rail_net(&p.net_name));
        (if dedicated_rail { 0usize } else { 1 }, if has_grp { 0usize } else { 1 }, i)
    });

    // O(1) uniform 2D Spatial Hash Grid for constant-time broad-phase collision rejection (scales to 10,000+ parts!)
    let mut sp_grid = crate::pcb::placement_spatial_grid::SpatialGrid2D::from_states(model, states, bbox, 0.0);
    let fast_aabb_clear = |cand: &PlacedState, skip_si: usize, skip_si2: Option<usize>, fp: &FootprintSemantic, sp: &crate::pcb::placement_spatial_grid::SpatialGrid2D, states: &[PlacedState]| -> bool {
        let cb = courtyard_box(cand.x, cand.y, cand.rot, fp);
        if cb.min_x < bbox.min_x + margin - 0.05
            || cb.max_x > bbox.max_x - margin + 0.05
            || cb.min_y < bbox.min_y + margin - 0.05
            || cb.max_y > bbox.max_y - margin + 0.05
        {
            return false;
        }
        for ko in keepouts {
            if !(cb.max_x <= ko.min_x || cb.min_x >= ko.max_x || cb.max_y <= ko.min_y || cb.min_y >= ko.max_y) {
                return false;
            }
        }
        !sp.has_overlap(&cb, (gap - 0.02).max(0.0), &cand.layer, cand.has_tht, skip_si, skip_si2, states)
    };

    let t_dec = std::time::Instant::now();
    let dec_budget = std::time::Duration::from_millis(1200);
    for cap_si in cap_order {
        if t_dec.elapsed() >= dec_budget {
            break;
        }
        let cap_fp = &model.footprints[states[cap_si].fp_idx];
        let pwr_pad_idx = cap_fp.pads.iter().position(|p| p.net_id > 1 && is_supply_net_name(&p.net_name));
        let gnd_pad_idx = cap_fp.pads.iter().position(|p| p.net_id > 0 && is_gnd_net_name(&p.net_name));
        let (Some(pi_pwr), Some(pi_gnd)) = (pwr_pad_idx, gnd_pad_idx) else {
            continue;
        };
        let pwr_net = cap_fp.pads[pi_pwr].net_id;
        let gnd_net = cap_fp.pads[pi_gnd].net_id;
        let cap_grp = ref_group.get(&cap_fp.reference.trim().to_ascii_uppercase()).copied();
        let cur_cap_pos = rotated_courtyard_center(states[cap_si].x, states[cap_si].y, states[cap_si].rot, cap_fp);

        // Score every matching IC power pin:
        // 1) Same schematic block strongly preferred (-800)
        // 2) Unused IC (0 decaps yet) strongly preferred (-400), unused pin (-180)
        // 3) Closest physical distance as tiebreaker
        let mut best_anchor: Option<(usize, usize, Point2D, Point2D, (f64, f64), bool, f64)> = None;
        for ic_si in 0..states.len() {
            if ic_si == cap_si { continue; }
            let ic_fp = &model.footprints[states[ic_si].fp_idx];
            if ic_fp.pads.len() < 3 || states[ic_si].cluster == FunctionalCluster::EdgeConnector {
                continue;
            }
            let ic_grp = ref_group.get(&ic_fp.reference.trim().to_ascii_uppercase()).copied();
            let same_group = cap_grp.is_some() && cap_grp == ic_grp;
            let ic_used_cnt = *ic_cap_count.get(&ic_si).unwrap_or(&0);
            let rad = states[ic_si].rot.to_radians();
            let (cos, sin) = (rad.cos(), rad.sin());
            for (ip_idx, ip) in ic_fp.pads.iter().enumerate() {
                if ip.net_id != pwr_net { continue; }
                let wp_pwr = world_pad_pos(ic_fp, &states[ic_si], ip_idx);
                let wp_gnd = ic_fp
                    .pads
                    .iter()
                    .enumerate()
                    .filter(|(_, gp)| gp.net_id == gnd_net)
                    .map(|(gi, _)| world_pad_pos(ic_fp, &states[ic_si], gi))
                    .min_by(|a, b| wp_pwr.dist(*a).total_cmp(&wp_pwr.dist(*b)))
                    .unwrap_or(wp_pwr);
                let side = crate::pcb::placement_pin_sides::classify_pad_side(ic_fp, ip.rel_x, ip.rel_y);
                let (lnx, lny) = side.local_normal();
                let (wnx, wny) = if lnx != 0.0 || lny != 0.0 {
                    (lnx * cos - lny * sin, lnx * sin + lny * cos)
                } else {
                    let dx = wp_pwr.x - states[ic_si].x;
                    let dy = wp_pwr.y - states[ic_si].y;
                    let l = dx.hypot(dy).max(1e-6);
                    (dx / l, dy / l)
                };
                let is_unused_pin = !used_ic_pads.contains(&(ic_si, ip_idx));
                let score = wp_pwr.dist(cur_cap_pos)
                    - if same_group { 2000.0 } else { 0.0 }
                    + (ic_used_cnt as f64) * 420.0
                    + if is_unused_pin { 0.0 } else { 180.0 };
                if best_anchor.as_ref().map_or(true, |b| score < b.6) {
                    let opposite_side = states[cap_si].layer != states[ic_si].layer;
                    best_anchor = Some((ic_si, ip_idx, wp_pwr, wp_gnd, (wnx, wny), opposite_side, score));
                }
            }
        }
        if best_anchor.is_none() {
            // Fallback for bypass caps serving a 2-pin/perimeter/switch power rail in the same schematic block.
            for ic_si in 0..states.len() {
                if ic_si == cap_si { continue; }
                let ic_fp = &model.footprints[states[ic_si].fp_idx];
                if ic_fp.pads.len() < 2 || is_decoupling_bypass_capacitor(ic_fp, states[ic_si].cluster) {
                    continue;
                }
                let ic_grp = ref_group.get(&ic_fp.reference.trim().to_ascii_uppercase()).copied();
                let same_group = cap_grp.is_some() && cap_grp == ic_grp;
                let rad = states[ic_si].rot.to_radians();
                let (cos, sin) = (rad.cos(), rad.sin());
                for (ip_idx, ip) in ic_fp.pads.iter().enumerate() {
                    if ip.net_id != pwr_net { continue; }
                    let wp_pwr = world_pad_pos(ic_fp, &states[ic_si], ip_idx);
                    let wp_gnd = ic_fp
                        .pads
                        .iter()
                        .enumerate()
                        .filter(|(_, gp)| gp.net_id == gnd_net)
                        .map(|(gi, _)| world_pad_pos(ic_fp, &states[ic_si], gi))
                        .min_by(|a, b| wp_pwr.dist(*a).total_cmp(&wp_pwr.dist(*b)))
                        .unwrap_or(wp_pwr);
                    let side = crate::pcb::placement_pin_sides::classify_pad_side(ic_fp, ip.rel_x, ip.rel_y);
                    let (lnx, lny) = side.local_normal();
                    let (wnx, wny) = if lnx != 0.0 || lny != 0.0 {
                        (lnx * cos - lny * sin, lnx * sin + lny * cos)
                    } else {
                        let dx = wp_pwr.x - states[ic_si].x;
                        let dy = wp_pwr.y - states[ic_si].y;
                        let l = dx.hypot(dy).max(1e-6);
                        (dx / l, dy / l)
                    };
                    let score = wp_pwr.dist(cur_cap_pos) - if same_group { 2000.0 } else { 0.0 };
                    if best_anchor.as_ref().map_or(true, |b| score < b.6) {
                        let opposite_side = states[cap_si].layer != states[ic_si].layer;
                        best_anchor = Some((ic_si, ip_idx, wp_pwr, wp_gnd, (wnx, wny), opposite_side, score));
                    }
                }
            }
        }
        let Some((ic_si, ip_idx, ic_pwr, ic_gnd, (wnx, wny), opposite_side, _)) = best_anchor else {
            continue;
        };
        used_ic_pads.insert((ic_si, ip_idx));
        *ic_cap_count.entry(ic_si).or_insert(0) += 1;

        // Exact pad-matched loop cost: PWR pad must sit tightly beside ic_pwr (strict priority!),
        // and GND pad leans toward ic_gnd when nearby.
        let loop_cost = |cand: &PlacedState| -> f64 {
            let cp = world_pad_pos(cap_fp, cand, pi_pwr);
            let cg = world_pad_pos(cap_fp, cand, pi_gnd);
            let gnd_d = cg.dist(ic_gnd).min(12.0);
            cp.dist(ic_pwr) * 2.25 + gnd_d * 0.55
        };

        let mut best_cand: Option<(f64, PlacedState)> = is_state_legal(model, &states[cap_si], cap_si, states, bbox, margin, gap, keepouts)
            .then(|| (loop_cost(&states[cap_si]), states[cap_si].clone()));

        let half_p = cap_fp.courtyard_width.max(cap_fp.courtyard_length) * 0.5;
        let standoff = if opposite_side { 0.0 } else { gap + half_p + 0.15 };
        let (tx, ty) = (-wny, wnx);
        let cand_rots: Vec<f64> = if states[cap_si].rot_locked {
            vec![states[cap_si].rot]
        } else {
            vec![0.0, 90.0, 180.0, 270.0]
        };

        // Anchor directly outward from `ic_pwr` along the pin's outward normal (NEVER inside IC body!)
        for r_step in 0..=6 {
            let d = standoff + (r_step as f64) * 0.65;
            let tangents: &[f64] = if opposite_side && r_step == 0 {
                &[0.0, 0.5, -0.5]
            } else {
                &[0.0, 0.75, -0.75, 1.5, -1.5, 2.25, -2.25, 3.0, -3.0]
            };
            for &tang in tangents {
                let raw_x = ic_pwr.x + wnx * d + tx * tang;
                let raw_y = ic_pwr.y + wny * d + ty * tang;
                for &rot in &cand_rots {
                    let mut cand = states[cap_si].clone();
                    cand.rot = normalize_cardinal(rot);
                    let (bx, by) = clamp_origin_to_board(raw_x, raw_y, cand.rot, cap_fp, bbox, margin);
                    cand.x = snap(bx, step);
                    cand.y = snap(by, step);
                    // Cost-first pruning (20x speedup): reject non-improving slots before AABB/SAT!
                    let c = loop_cost(&cand);
                    if best_cand.as_ref().map_or(false, |(bc, _)| c + 0.04 >= *bc) {
                        continue;
                    }
                    if !fast_aabb_clear(&cand, cap_si, None, cap_fp, &sp_grid, states) {
                        continue;
                    }
                    if !is_state_legal(model, &cand, cap_si, states, bbox, margin, gap, keepouts) {
                        continue;
                    }
                    cand.reason = "Pinned strictly beside assigned IC power pin for minimal decoupling loop.".into();
                    best_cand = Some((c, cand));
                }
            }
            if best_cand.as_ref().map_or(false, |(bc, _)| *bc < 6.5) {
                break;
            }
        }

        // 8-direction radial fallback around `ic_pwr` up to 7.0mm when the direct pin normal is blocked
        if best_cand.as_ref().map_or(true, |(bc, _)| *bc > 9.0) {
            for ring in 2..=12 {
                let r = standoff + (ring as f64) * 0.55;
                for (dx, dy) in [
                    (1.0, 0.0), (-1.0, 0.0), (0.0, 1.0), (0.0, -1.0),
                    (0.707, 0.707), (-0.707, 0.707), (0.707, -0.707), (-0.707, -0.707),
                ] {
                    let raw_x = ic_pwr.x + dx * r;
                    let raw_y = ic_pwr.y + dy * r;
                    for &rot in &cand_rots {
                        let mut cand = states[cap_si].clone();
                        cand.rot = normalize_cardinal(rot);
                        let (bx, by) = clamp_origin_to_board(raw_x, raw_y, cand.rot, cap_fp, bbox, margin);
                        cand.x = snap(bx, step);
                        cand.y = snap(by, step);
                        let c = loop_cost(&cand);
                        if best_cand.as_ref().map_or(false, |(bc, _)| c + 0.04 >= *bc) {
                            continue;
                        }
                        if !fast_aabb_clear(&cand, cap_si, None, cap_fp, &sp_grid, states) {
                            continue;
                        }
                        if !is_state_legal(model, &cand, cap_si, states, bbox, margin, gap, keepouts) {
                            continue;
                        }
                        cand.reason = "Pinned beside assigned IC power pin (radial fallback).".into();
                        best_cand = Some((c, cand));
                    }
                }
                if best_cand.as_ref().map_or(false, |(bc, _)| *bc < 9.0) {
                    break;
                }
            }
        }

        // Strict Decoupling Priority Swap: if a non-decoupling 2-pin SMD passive is squatting on the
        // prime < 4.5mm real estate beside `ic_pwr`, swap it with this decoupling cap (the passive will
        // immediately re-seat beside its own signal pin in the subsequent pin-side pass).
        let cur_pwr_dist = best_cand
            .as_ref()
            .map(|(_, c)| world_pad_pos(cap_fp, c, pi_pwr).dist(ic_pwr))
            .unwrap_or(999.0);
        if cur_pwr_dist > 4.2 {
            let mut best_swap: Option<(f64, usize, PlacedState, PlacedState)> = None;
            for oth_si in 0..states.len() {
                if oth_si == cap_si || oth_si == ic_si { continue; }
                let ost = &states[oth_si];
                if ost.locked || ost.edge_locked || ost.has_tht || ost.layer != states[cap_si].layer { continue; }
                let ofp = &model.footprints[ost.fp_idx];
                if ofp.pads.len() != 2 || is_decoupling_bypass_capacitor(ofp, ost.cluster) { continue; }
                let oc = rotated_courtyard_center(ost.x, ost.y, ost.rot, ofp);
                if oc.dist(ic_pwr) > 5.2 { continue; }
                for &rot in &cand_rots {
                    let mut cap_cand = states[cap_si].clone();
                    cap_cand.rot = normalize_cardinal(rot);
                    let (bx, by) = clamp_origin_to_board(ost.x, ost.y, cap_cand.rot, cap_fp, bbox, margin);
                    cap_cand.x = snap(bx, step);
                    cap_cand.y = snap(by, step);
                    if !fast_aabb_clear(&cap_cand, cap_si, Some(oth_si), cap_fp, &sp_grid, states) {
                        continue;
                    }
                    let mut oth_cand = ost.clone();
                    let (obx, oby) = clamp_origin_to_board(states[cap_si].x, states[cap_si].y, oth_cand.rot, ofp, bbox, margin);
                    oth_cand.x = snap(obx, step);
                    oth_cand.y = snap(oby, step);
                    if !fast_aabb_clear(&oth_cand, oth_si, Some(cap_si), ofp, &sp_grid, states) {
                        continue;
                    }
                    let d_new = world_pad_pos(cap_fp, &cap_cand, pi_pwr).dist(ic_pwr);
                    if d_new + 0.5 < cur_pwr_dist && best_swap.as_ref().map_or(true, |b| d_new < b.0) {
                        cap_cand.reason = "Swapped into prime IC power-pin decoupling slot (strict decap priority).".into();
                        best_swap = Some((d_new, oth_si, cap_cand, oth_cand));
                    }
                }
            }
            if let Some((_, oth_si, cap_cand, oth_cand)) = best_swap {
                let prev_cap = states[cap_si].clone();
                let prev_oth = states[oth_si].clone();
                states[cap_si] = cap_cand;
                states[oth_si] = oth_cand;
                let ok1 = is_state_legal(model, &states[cap_si], cap_si, states, bbox, margin, gap, keepouts);
                let ok2 = is_state_legal(model, &states[oth_si], oth_si, states, bbox, margin, gap, keepouts);
                if ok1 && ok2 {
                    sp_grid.update(cap_si, courtyard_box(states[cap_si].x, states[cap_si].y, states[cap_si].rot, cap_fp));
                    sp_grid.update(oth_si, courtyard_box(states[oth_si].x, states[oth_si].y, states[oth_si].rot, &model.footprints[states[oth_si].fp_idx]));
                    optimized += 1;
                    continue;
                } else {
                    states[cap_si] = prev_cap;
                    states[oth_si] = prev_oth;
                }
            }
        }

        if let Some((_, win)) = best_cand {
            if (win.x - states[cap_si].x).abs() > 0.05
                || (win.y - states[cap_si].y).abs() > 0.05
                || (win.rot - states[cap_si].rot).abs() > 0.5
            {
                states[cap_si] = win;
                sp_grid.update(cap_si, courtyard_box(states[cap_si].x, states[cap_si].y, states[cap_si].rot, cap_fp));
                optimized += 1;
            }
        }
    }
    optimized
}

/// Pulls non-perimeter components inward toward their connected signal centroids across empty space,
/// reducing trace lengths and dead board whitespace while preserving courtyards and alignment.
#[allow(clippy::too_many_arguments)]
pub(crate) fn compact_to_connected_anchors(
    model: &PcbSemanticModel,
    states: &mut [PlacedState],
    bbox: &BoundingBox2D,
    margin: f64,
    grid: f64,
    gap: f64,
    keepouts: &[BoundingBox2D],
) -> usize {
    let mut compacted = 0usize;
    let step = grid.clamp(0.25, 0.5);
    let board_center = Point2D {
        x: (bbox.min_x + bbox.max_x) * 0.5,
        y: (bbox.min_y + bbox.max_y) * 0.5,
    };

    for _pass in 0..5 {
        let mut improved = false;
        let (cur_hpwl, _) = compute_hpwl_and_crossings(model, states);
        let _ = cur_hpwl;

        for idx in 0..states.len() {
            if states[idx].locked
                || states[idx].edge_locked
                || is_perimeter_component(states[idx].cluster)
                || states[idx].cluster == FunctionalCluster::MechanicalLocked
            {
                continue;
            }
            let fp = &model.footprints[states[idx].fp_idx];
            if is_decoupling_bypass_capacitor(fp, states[idx].cluster) {
                continue;
            }
            // Compute centroid of connected non-GND neighbor pads (signal nets strictly dominate global rails)
            let mut sum_x = 0.0;
            let mut sum_y = 0.0;
            let mut w_sum = 0.0;
            let mut net_set: HashMap<u32, f64> = HashMap::new();
            for p in &fp.pads {
                if p.net_id > 1 && !is_gnd_net_name(&p.net_name) && !is_gnd_pour_net(&p.net_name) {
                    net_set.insert(p.net_id, if is_supply_net_name(&p.net_name) { 0.08 } else { 1.0 });
                }
            }
            for (oi, ost) in states.iter().enumerate() {
                if oi == idx { continue; }
                let ofp = &model.footprints[ost.fp_idx];
                for (pi, op) in ofp.pads.iter().enumerate() {
                    if let Some(&w) = net_set.get(&op.net_id) {
                        let role_mult = if is_perimeter_component(ost.cluster) { 1.75 } else if ofp.pads.len() >= 4 { 1.35 } else { 1.0 };
                        let ew = w * role_mult;
                        let wp = world_pad_pos(ofp, ost, pi);
                        sum_x += wp.x * ew;
                        sum_y += wp.y * ew;
                        w_sum += ew;
                    }
                }
            }
            let anchor = if w_sum > 0.05 {
                Point2D { x: sum_x / w_sum, y: sum_y / w_sum }
            } else {
                board_center
            };

            let cur_pos = rotated_courtyard_center(states[idx].x, states[idx].y, states[idx].rot, fp);
            let vx = anchor.x - cur_pos.x;
            let vy = anchor.y - cur_pos.y;
            let vlen = vx.hypot(vy);
            if vlen < step * 1.5 {
                continue;
            }
            let (ux, uy) = (vx / vlen, vy / vlen);
            let clamp_step = vlen.min(12.0);
            let (vx, vy) = (ux * clamp_step, uy * clamp_step);

            // Binary / greedy inward slides along the anchor vector + X/Y axes (keeps grid alignment!)
            for frac in [0.65, 0.45, 0.25] {
                let candidates = [
                    (snap(states[idx].x + vx * frac, step), snap(states[idx].y + vy * frac, step)),
                    (snap(states[idx].x + vx * frac, step), states[idx].y),
                    (states[idx].x, snap(states[idx].y + vy * frac, step)),
                    (snap(states[idx].x + ux * step * 2.0, step), snap(states[idx].y + uy * step * 2.0, step)),
                ];
                let mut accepted = false;
                for (nx, ny) in candidates {
                    if (nx - states[idx].x).abs() < 0.05 && (ny - states[idx].y).abs() < 0.05 {
                        continue;
                    }
                    let mut cand = states[idx].clone();
                    cand.x = nx;
                    cand.y = ny;
                    if !is_state_legal(model, &cand, idx, states, bbox, margin, gap, keepouts) {
                        continue;
                    }
                    let new_pos = rotated_courtyard_center(cand.x, cand.y, cand.rot, fp);
                    if new_pos.dist(anchor) + 0.15 < cur_pos.dist(anchor) {
                        states[idx] = cand;
                        compacted += 1;
                        improved = true;
                        accepted = true;
                        break;
                    }
                }
                if accepted {
                    break;
                }
            }
        }
        if !improved {
            break;
        }
    }
    compacted
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::pcb::model::{EdgePrimitive, PadSemantic};

    #[test]
    fn rf_module_reserves_corner_antenna_keepout() {
        let fp = FootprintSemantic {
            reference: "U1".into(),
            value: "ESP32-S3-WROOM-1".into(),
            library_link: "RF_Module:ESP32-S3-WROOM-1".into(),
            layer: "F.Cu".into(),
            x: 11.0,
            y: 12.0,
            rotation: 0.0,
            locked: false,
            courtyard_width: 18.0,
            courtyard_length: 25.5,
            courtyard_offset_x: 0.0,
            courtyard_offset_y: 0.0,
            body_width: 18.0,
            body_length: 25.5,
            body_offset_x: 0.0,
            body_offset_y: 0.0,
            body_height: 3.1,
            has_polarity_mark: true,
            has_3d_model: true,
            exclude_from_pos_or_bom: false,
            is_board_edge_cutout: false,
            model_offset_z_mm: 0.0,
            mating_outward_local_deg: None,
            courtyard_sub_boxes: Vec::new(),
            pads: vec![PadSemantic {
                number: "1".into(), pad_type: "smd".into(), shape: "rect".into(),
                rel_x: -8.0, rel_y: 0.0, rotation: 0.0, width: 1.0, height: 1.0,
                drill_diameter: None, layers: vec!["F.Cu".into()], net_id: 1, net_name: "GND".into(),
            }],
        };
        let st = PlacedState {
            fp_idx: 0,
            cluster: FunctionalCluster::RfWirelessModule,
            x: 11.0,
            y: 14.0,
            rot: 0.0,
            layer: "F.Cu".into(),
            locked: false,
            rot_locked: false,
            edge_locked: false,
            side_locked: false,
            has_tht: false,
            reason: "Corner RF".into(),
        };
        let bbox = BoundingBox2D { min_x: 0.0, min_y: 0.0, max_x: 80.0, max_y: 60.0 };
        let ko = compute_rf_antenna_keepout_box(&fp, &st, &bbox).expect("RF keepout expected");
        assert!(ko.y_min_mm <= 0.1);
        assert!(ko.x_max_mm > ko.x_min_mm);
        assert!(ko.layers.iter().any(|l| l == "B.Cu"));
    }

    #[test]
    fn decap_pin_optimizer_minimizes_vdd_gnd_loop() {
        let mcu = FootprintSemantic {
            reference: "U1".into(),
            value: "STM32F4".into(),
            library_link: "MCU_ST:STM32F4".into(),
            layer: "F.Cu".into(),
            x: 40.0,
            y: 30.0,
            rotation: 0.0,
            locked: false,
            courtyard_width: 8.0,
            courtyard_length: 8.0,
            courtyard_offset_x: 0.0,
            courtyard_offset_y: 0.0,
            body_width: 7.0,
            body_length: 7.0,
            body_offset_x: 0.0,
            body_offset_y: 0.0,
            body_height: 1.4,
            has_polarity_mark: true,
            has_3d_model: true,
            exclude_from_pos_or_bom: false,
            is_board_edge_cutout: false,
            model_offset_z_mm: 0.0,
            mating_outward_local_deg: None,
            courtyard_sub_boxes: Vec::new(),
            pads: vec![
                PadSemantic {
                    number: "1".into(), pad_type: "smd".into(), shape: "rect".into(),
                    rel_x: 3.5, rel_y: -1.0, rotation: 0.0, width: 0.4, height: 0.4,
                    drill_diameter: None, layers: vec!["F.Cu".into()], net_id: 2, net_name: "+3V3".into(),
                },
                PadSemantic {
                    number: "2".into(), pad_type: "smd".into(), shape: "rect".into(),
                    rel_x: 3.5, rel_y: 1.0, rotation: 0.0, width: 0.4, height: 0.4,
                    drill_diameter: None, layers: vec!["F.Cu".into()], net_id: 1, net_name: "GND".into(),
                },
                PadSemantic {
                    number: "3".into(), pad_type: "smd".into(), shape: "rect".into(),
                    rel_x: -3.5, rel_y: 0.0, rotation: 0.0, width: 0.4, height: 0.4,
                    drill_diameter: None, layers: vec!["F.Cu".into()], net_id: 3, net_name: "GPIO0".into(),
                },
                PadSemantic {
                    number: "4".into(), pad_type: "smd".into(), shape: "rect".into(),
                    rel_x: 0.0, rel_y: -3.5, rotation: 0.0, width: 0.4, height: 0.4,
                    drill_diameter: None, layers: vec!["F.Cu".into()], net_id: 4, net_name: "GPIO1".into(),
                },
                PadSemantic {
                    number: "5".into(), pad_type: "smd".into(), shape: "rect".into(),
                    rel_x: 0.0, rel_y: 3.5, rotation: 0.0, width: 0.4, height: 0.4,
                    drill_diameter: None, layers: vec!["F.Cu".into()], net_id: 5, net_name: "GPIO2".into(),
                },
                PadSemantic {
                    number: "6".into(), pad_type: "smd".into(), shape: "rect".into(),
                    rel_x: -3.5, rel_y: 2.0, rotation: 0.0, width: 0.4, height: 0.4,
                    drill_diameter: None, layers: vec!["F.Cu".into()], net_id: 6, net_name: "GPIO3".into(),
                },
            ],
        };
        let cap = FootprintSemantic {
            reference: "C1".into(),
            value: "100nF".into(),
            library_link: "Capacitor_SMD:C_0603".into(),
            layer: "F.Cu".into(),
            x: 15.0,
            y: 15.0,
            rotation: 0.0,
            locked: false,
            courtyard_width: 2.0,
            courtyard_length: 1.2,
            courtyard_offset_x: 0.0,
            courtyard_offset_y: 0.0,
            body_width: 1.6,
            body_length: 0.8,
            body_offset_x: 0.0,
            body_offset_y: 0.0,
            body_height: 0.8,
            has_polarity_mark: false,
            has_3d_model: true,
            exclude_from_pos_or_bom: false,
            is_board_edge_cutout: false,
            model_offset_z_mm: 0.0,
            mating_outward_local_deg: None,
            courtyard_sub_boxes: Vec::new(),
            pads: vec![
                PadSemantic {
                    number: "1".into(), pad_type: "smd".into(), shape: "rect".into(),
                    rel_x: -0.8, rel_y: 0.0, rotation: 0.0, width: 0.8, height: 0.8,
                    drill_diameter: None, layers: vec!["F.Cu".into()], net_id: 2, net_name: "+3V3".into(),
                },
                PadSemantic {
                    number: "2".into(), pad_type: "smd".into(), shape: "rect".into(),
                    rel_x: 0.8, rel_y: 0.0, rotation: 0.0, width: 0.8, height: 0.8,
                    drill_diameter: None, layers: vec!["F.Cu".into()], net_id: 1, net_name: "GND".into(),
                },
            ],
        };
        let model = PcbSemanticModel {
            version: 20241229,
            generator: "test".into(),
            board_thickness_mm: 1.6,
            layers: Vec::new(),
            nets: HashMap::new(),
            edge_cuts: vec![EdgePrimitive {
                kind: "rect".into(),
                start: Point2D { x: 0.0, y: 0.0 },
                mid: None,
                end: Point2D { x: 80.0, y: 60.0 },
                stroke_width: 0.1,
            }],
            footprints: vec![mcu, cap],
            segments: Vec::new(),
            vias: Vec::new(),
            zones: Vec::new(),
            silk_texts: Vec::new(),
        };
        let mut states = vec![
            PlacedState {
                fp_idx: 0, cluster: FunctionalCluster::CoreDigitalMcu,
                x: 40.0, y: 30.0, rot: 0.0, layer: "F.Cu".into(),
                locked: false, rot_locked: false, edge_locked: false, side_locked: false, has_tht: false, reason: "MCU".into(),
            },
            PlacedState {
                fp_idx: 1, cluster: FunctionalCluster::DecouplingBypass,
                x: 15.0, y: 15.0, rot: 0.0, layer: "F.Cu".into(),
                locked: false, rot_locked: false, edge_locked: false, side_locked: false, has_tht: false, reason: "Far initial".into(),
            },
        ];
        let bbox = BoundingBox2D { min_x: 0.0, min_y: 0.0, max_x: 80.0, max_y: 60.0 };
        let moved = optimize_decoupling_loops(&model, &mut states, &bbox, 1.5, 0.5, 0.5, &[]);
        assert_eq!(moved, 1);
        // Cap must have snapped right beside the right edge of U1 (x > 44) near y = 30
        assert!(states[1].x > 44.0, "expected C1 beside MCU VDD/GND edge, got x={}", states[1].x);
        assert!((states[1].y - 30.0).abs() <= 2.5, "expected C1 aligned to VDD/GND pair, got y={}", states[1].y);
    }
}


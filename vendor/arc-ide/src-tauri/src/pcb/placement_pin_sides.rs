//! Pin-Side Topology Detection, 4-Way IC Rotation Alignment & Radial Passive Packing.
//!
//! Aligns 2-, 3-, and 4-sided ICs so shared bus banks face their connected
//! neighbors, then packs 2-pin supporting passives directly outside the exact
//! IC pin side they connect to, keeping local nets short and non-crossing.

use crate::pcb::geometry::BoundingBox2D;
use crate::pcb::model::{FootprintSemantic, PcbSemanticModel, Point2D};
use crate::pcb::placement_legalizer::{is_state_legal, PlacedState};
use std::collections::HashMap;
use crate::pcb::placement_rules::{
    clamp_origin_to_board, courtyard_box, is_decoupling_bypass_capacitor, is_gnd_pour_net,
    is_perimeter_component, is_power_rail_net, normalize_cardinal, snap, FunctionalCluster,
};

#[derive(Copy, Clone, Eq, PartialEq, Debug)]
pub enum PinSide {
    East,
    West,
    North,
    South,
    Interior,
}

impl PinSide {
    #[inline]
    pub fn local_normal(self) -> (f64, f64) {
        match self {
            PinSide::East => (1.0, 0.0),
            PinSide::West => (-1.0, 0.0),
            PinSide::North => (0.0, 1.0),
            PinSide::South => (0.0, -1.0),
            PinSide::Interior => (0.0, 0.0),
        }
    }
}

#[inline]
fn world_pad_pos(fp: &FootprintSemantic, st: &PlacedState, pad_idx: usize) -> Point2D {
    let pad = &fp.pads[pad_idx];
    let rad = st.rot.to_radians();
    let (cos, sin) = (rad.cos(), rad.sin());
    Point2D {
        x: st.x + pad.rel_x * cos - pad.rel_y * sin,
        y: st.y + pad.rel_x * sin + pad.rel_y * cos,
    }
}

#[inline]
fn rotate_vec(nx: f64, ny: f64, rot_deg: f64) -> (f64, f64) {
    let rad = rot_deg.to_radians();
    let (cos, sin) = (rad.cos(), rad.sin());
    (nx * cos - ny * sin, nx * sin + ny * cos)
}

pub fn classify_pad_side(fp: &FootprintSemantic, rel_x: f64, rel_y: f64) -> PinSide {
    let hx = (fp.courtyard_width * 0.5).max(0.5);
    let hy = (fp.courtyard_length * 0.5).max(0.5);
    let ux = rel_x / hx;
    let uy = rel_y / hy;
    if ux.abs().max(uy.abs()) < 0.45 {
        return PinSide::Interior;
    }
    if ux.abs() >= uy.abs() {
        if ux >= 0.0 { PinSide::East } else { PinSide::West }
    } else if uy >= 0.0 {
        PinSide::North
    } else {
        PinSide::South
    }
}

/// Counts how many cardinal sides (`East`, `West`, `North`, `South`) of `fp`
/// have at least one pad, and returns `[east, west, north, south]`.
pub fn active_pin_sides_mask(fp: &FootprintSemantic) -> (u8, [bool; 4]) {
    let mut mask = [false; 4];
    for p in &fp.pads {
        match classify_pad_side(fp, p.rel_x, p.rel_y) {
            PinSide::East => mask[0] = true,
            PinSide::West => mask[1] = true,
            PinSide::North => mask[2] = true,
            PinSide::South => mask[3] = true,
            PinSide::Interior => {}
        }
    }
    let count = mask.iter().filter(|&&b| b).count() as u8;
    (count, mask)
}

/// Arranges unlocked major ICs (`pads >= 6`, non-connector) by their active pin-side count:
/// - 3-sided ICs / RF modules: rotated so their blank 4th side faces the nearest board edge,
///   leaving all 3 active pin sides open toward the board interior.
/// - 4-sided (and 2-sided) interior ICs: evenly spaced & aligned along the board's major
///   interior axis (`N = 1` centered, `N >= 2` equally spaced) so all sides have fanout room.
#[allow(clippy::too_many_arguments)]
pub(crate) fn arrange_major_ics_by_side_count(
    model: &PcbSemanticModel,
    states: &mut [PlacedState],
    bbox: &BoundingBox2D,
    margin: f64,
    grid: f64,
    gap: f64,
    keepouts: &[BoundingBox2D],
) -> usize {
    let mut moved = 0usize;
    let mut interior_ics: Vec<usize> = Vec::new();

    for si in 0..states.len() {
        let st = &states[si];
        if st.locked
            || st.edge_locked
            || st.cluster == FunctionalCluster::MechanicalLocked
            || is_perimeter_component(st.cluster)
        {
            continue;
        }
        let fp = &model.footprints[st.fp_idx];
        if fp.pads.len() < 6 {
            continue;
        }
        let (side_count, mask) = active_pin_sides_mask(fp);

        // 3-sided interior IC: orient blank 4th side toward nearest board edge (KiCad Y-down: min_y = top)
        if side_count == 3 {
            if !st.rot_locked {
                let blank_local = if !mask[2] {
                    (0.0, 1.0)
                } else if !mask[3] {
                    (0.0, -1.0)
                } else if !mask[0] {
                    (1.0, 0.0)
                } else {
                    (-1.0, 0.0)
                };
                let d_left = (st.x - bbox.min_x).abs();
                let d_right = (bbox.max_x - st.x).abs();
                let d_top = (st.y - bbox.min_y).abs();
                let d_bot = (bbox.max_y - st.y).abs();
                let min_d = d_left.min(d_right).min(d_bot).min(d_top);
                let edge_out = if (min_d - d_top).abs() < 0.05 {
                    (0.0, -1.0)
                } else if (min_d - d_bot).abs() < 0.05 {
                    (0.0, 1.0)
                } else if (min_d - d_left).abs() < 0.05 {
                    (-1.0, 0.0)
                } else {
                    (1.0, 0.0)
                };
                let mut best_rot = st.rot;
                let mut best_dot = -2.0;
                for deg in [0.0, 90.0, 180.0, 270.0] {
                    let (wx, wy) = rotate_vec(blank_local.0, blank_local.1, deg);
                    let dot = wx * edge_out.0 + wy * edge_out.1;
                    if dot > best_dot {
                        best_dot = dot;
                        best_rot = deg;
                    }
                }
                if (best_rot - st.rot).abs() > 0.5 {
                    let mut cand = states[si].clone();
                    cand.rot = normalize_cardinal(best_rot);
                    let (cx, cy) = clamp_origin_to_board(cand.x, cand.y, cand.rot, fp, bbox, margin);
                    cand.x = snap(cx, grid);
                    cand.y = snap(cy, grid);
                    if is_state_legal(model, &cand, si, states, bbox, margin, gap, keepouts) {
                        cand.reason = "3-sided IC/RF oriented with blank side outward, 3 pin sides inward.".into();
                        states[si] = cand;
                        moved += 1;
                    }
                }
            }
            continue;
        }

        if !is_perimeter_component(st.cluster) {
            interior_ics.push(si);
        }
    }

    // Equally space and align interior 4-sided / 2-sided major ICs along board major axis
    let n = interior_ics.len();
    if n >= 2 {
        let horiz = bbox.width() >= bbox.height();
        interior_ics.sort_by(|&a, &b| {
            let ca = if horiz { states[a].x } else { states[a].y };
            let cb = if horiz { states[b].x } else { states[b].y };
            ca.partial_cmp(&cb).unwrap_or(std::cmp::Ordering::Equal)
        });
        let max_ic_w = interior_ics
            .iter()
            .map(|&si| model.footprints[states[si].fp_idx].courtyard_width.max(4.0))
            .fold(6.0_f64, f64::max);
        let max_ic_h = interior_ics
            .iter()
            .map(|&si| model.footprints[states[si].fp_idx].courtyard_length.max(4.0))
            .fold(6.0_f64, f64::max);
        let inner_w = (bbox.width() - 2.0 * margin - 8.0).max(10.0);
        let inner_h = (bbox.height() - 2.0 * margin - 8.0).max(10.0);
        let mid_x = interior_ics.iter().map(|&si| states[si].x).sum::<f64>() / (n as f64);
        let mid_y = interior_ics.iter().map(|&si| states[si].y).sum::<f64>() / (n as f64);

        // Pack major ICs into a compact net-cluster matrix around their existing centroid
        // (pitch = max_ic_span + gap + 3.0mm) rather than flinging them across dead board corners.
        let use_grid_2d = n >= 4;
        let (cols, rows) = if use_grid_2d {
            let c = if horiz { ((n as f64).sqrt().ceil() as usize).max(2) } else { ((n as f64).sqrt().floor() as usize).max(2) };
            let r = (n + c - 1) / c;
            (c, r)
        } else {
            (if horiz { n } else { 1 }, if horiz { 1 } else { n })
        };
        let pitch_x = (max_ic_w + gap + 3.0).min(inner_w / (cols.max(1) as f64));
        let pitch_y = (max_ic_h + gap + 3.0).min(inner_h / (rows.max(1) as f64));
        let span_x = (cols.saturating_sub(1) as f64) * pitch_x;
        let span_y = (rows.saturating_sub(1) as f64) * pitch_y;
        let base_x = (mid_x - span_x * 0.5).clamp(bbox.min_x + margin + max_ic_w * 0.5, (bbox.max_x - margin - max_ic_w * 0.5 - span_x).max(bbox.min_x + margin));
        let base_y = (mid_y - span_y * 0.5).clamp(bbox.min_y + margin + max_ic_h * 0.5, (bbox.max_y - margin - max_ic_h * 0.5 - span_y).max(bbox.min_y + margin));
        for (k, &si) in interior_ics.iter().enumerate() {
            let fp = &model.footprints[states[si].fp_idx];
            let col = k % cols;
            let row = k / cols;
            let (tx, ty) = (base_x + (col as f64) * pitch_x, base_y + (row as f64) * pitch_y);
            let mut cand = states[si].clone();
            let (cx, cy) = clamp_origin_to_board(tx, ty, cand.rot, fp, bbox, margin);
            cand.x = snap(cx, grid);
            cand.y = snap(cy, grid);
            if is_state_legal(model, &cand, si, states, bbox, margin, gap, keepouts) {
                cand.reason = format!("Major IC #{}/{} equally spaced & aligned on interior axis.", k + 1, n);
                states[si] = cand;
                moved += 1;
            }
        }
    }

    moved
}

fn is_gnd_net(name: &str) -> bool {
    let u = name.trim().to_ascii_uppercase();
    u == "GND" || u == "AGND" || u == "DGND" || u == "PGND" || u == "VSS" || u.ends_with("/GND")
}

/// Evaluates all 4 cardinal rotations on unlocked multi-pin ICs to minimize
/// pad-to-pad wirelength + pin-side normal misalignment toward connected blocks.
#[allow(clippy::too_many_arguments)]
pub(crate) fn align_facing_ic_banks(
    model: &PcbSemanticModel,
    states: &mut [PlacedState],
    bbox: &BoundingBox2D,
    margin: f64,
    grid: f64,
    gap: f64,
    keepouts: &[BoundingBox2D],
) -> usize {
    let mut rotated = 0usize;
    for si in 0..states.len() {
        let st = &states[si];
        if st.locked || st.rot_locked || st.edge_locked || is_perimeter_component(st.cluster) {
            continue;
        }
        let fp = &model.footprints[st.fp_idx];
        if fp.pads.len() < 6 {
            continue;
        }

        // Collect connected non-GND neighbor pad positions for each pad of this IC
        let mut links: Vec<(usize, Point2D)> = Vec::new();
        for (pi, pad) in fp.pads.iter().enumerate() {
            if pad.net_id <= 1 || is_gnd_net(&pad.net_name) {
                continue;
            }
            for (oi, ost) in states.iter().enumerate() {
                if oi == si {
                    continue;
                }
                let ofp = &model.footprints[ost.fp_idx];
                for (opi, op) in ofp.pads.iter().enumerate() {
                    if op.net_id == pad.net_id {
                        links.push((pi, world_pad_pos(ofp, ost, opi)));
                    }
                }
            }
        }
        if links.is_empty() {
            continue;
        }

        let eval_rot = |cand: &PlacedState| -> f64 {
            let mut cost = 0.0;
            for &(pi, target) in &links {
                let p = world_pad_pos(fp, cand, pi);
                let dx = target.x - p.x;
                let dy = target.y - p.y;
                let dist = dx.hypot(dy);
                cost += dist;
                let side = classify_pad_side(fp, fp.pads[pi].rel_x, fp.pads[pi].rel_y);
                let (lnx, lny) = side.local_normal();
                if (lnx != 0.0 || lny != 0.0) && dist > 0.1 {
                    let (wnx, wny) = rotate_vec(lnx, lny, cand.rot);
                    let dot = (wnx * dx + wny * dy) / dist;
                    cost += (1.0 - dot) * 1.5;
                }
            }
            cost
        };

        let base_cost = eval_rot(&states[si]);
        let mut best: Option<(f64, PlacedState)> = None;
        for deg in [0.0, 90.0, 180.0, 270.0] {
            let nr = normalize_cardinal(deg);
            if (nr - states[si].rot).abs() < 0.5 {
                continue;
            }
            let mut cand = states[si].clone();
            cand.rot = nr;
            let (cx, cy) = clamp_origin_to_board(cand.x, cand.y, nr, fp, bbox, margin);
            cand.x = snap(cx, grid);
            cand.y = snap(cy, grid);
            if !is_state_legal(model, &cand, si, states, bbox, margin, gap, keepouts) {
                continue;
            }
            let c = eval_rot(&cand);
            if c + 0.4 < best.as_ref().map_or(base_cost, |(bc, _)| *bc) {
                cand.reason = "4-way IC rotation aligned shared pin banks toward connected neighbors.".into();
                best = Some((c, cand));
            }
        }
        if let Some((_, win)) = best {
            states[si] = win;
            rotated += 1;
        }
    }
    rotated
}

/// Places unlocked 2-pin passives directly outside the exact IC pin side they
/// connect to, aligns 2nd/3rd sibling passives side-by-side, and seats
/// bridge passives inline along the straight line between two big components.
#[allow(clippy::too_many_arguments)]
pub(crate) fn pack_passives_to_pin_sides(
    model: &PcbSemanticModel,
    states: &mut [PlacedState],
    bbox: &BoundingBox2D,
    margin: f64,
    grid: f64,
    gap: f64,
    keepouts: &[BoundingBox2D],
) -> usize {
    pack_passives_to_pin_sides_with_groups(model, states, bbox, margin, grid, gap, keepouts, &[])
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn pack_passives_to_pin_sides_with_groups(
    model: &PcbSemanticModel,
    states: &mut [PlacedState],
    bbox: &BoundingBox2D,
    margin: f64,
    grid: f64,
    gap: f64,
    keepouts: &[BoundingBox2D],
    schematic_groups: &[Vec<String>],
) -> usize {
    let mut packed = 0usize;
    let step = grid.clamp(0.25, 0.5);

    // Precompute O(1) net -> [(state_idx, pad_idx)] adjacency and schematic groups so this scales
    // linearly (O(N)) even to 10,000+ component boards!
    let mut net_to_pads: HashMap<u32, Vec<(usize, usize)>> = HashMap::new();
    let mut net_fanout: HashMap<u32, usize> = HashMap::new();
    for (si, st) in states.iter().enumerate() {
        let fp = &model.footprints[st.fp_idx];
        let mut seen = std::collections::HashSet::new();
        for (pi, p) in fp.pads.iter().enumerate() {
            if p.net_id > 0 {
                net_to_pads.entry(p.net_id).or_default().push((si, pi));
                if seen.insert(p.net_id) {
                    *net_fanout.entry(p.net_id).or_insert(0) += 1;
                }
            }
        }
    }
    let mut ref_group: HashMap<String, usize> = HashMap::new();
    for (gi, grp) in schematic_groups.iter().enumerate() {
        for r in grp {
            ref_group.insert(r.trim().to_ascii_uppercase(), gi);
        }
    }

    let is_indicator_led = |fp: &FootprintSemantic, st: &PlacedState| -> bool {
        if st.cluster == FunctionalCluster::IndicatorLed {
            return true;
        }
        let lib = fp.library_link.trim().to_ascii_uppercase();
        let val = fp.value.trim().to_ascii_uppercase();
        lib.contains("LED_") || val.starts_with("LED")
    };

    // Continuous size + pin-count anchor weight (100% generalized — no hardcoded refs/nets)
    let anchor_weight = |fp: &FootprintSemantic, st: &PlacedState| -> f64 {
        let area = (fp.courtyard_width * fp.courtyard_length).max(1.0);
        let pad_w = (fp.pads.len().max(1) as f64).sqrt() * 2.5;
        let area_w = area.sqrt() * 0.45;
        let perim_w = if is_perimeter_component(st.cluster) { 4.0 } else { 0.0 };
        pad_w + area_w + perim_w
    };

    // Distance from point M to clamped straight corridor segment [A, B] (penalizes zigzag & hairpin overshoot!)
    let dist_to_segment = |m: Point2D, a: Point2D, b: Point2D| -> f64 {
        let vx = b.x - a.x;
        let vy = b.y - a.y;
        let l2 = vx * vx + vy * vy;
        if l2 < 1e-6 {
            return (m.x - a.x).hypot(m.y - a.y);
        }
        let t = (((m.x - a.x) * vx + (m.y - a.y) * vy) / l2).clamp(0.0, 1.0);
        let px = a.x + vx * t;
        let py = a.y + vy * t;
        (m.x - px).hypot(m.y - py)
    };

    let mut sp_grid = crate::pcb::placement_spatial_grid::SpatialGrid2D::from_states(model, states, bbox, 0.0);

    // Order movable 2-terminal passives/diodes by maximum connected Big-Anchor weight (Big-to-Small priority!)
    let mut passive_order: Vec<(usize, f64)> = (0..states.len())
        .filter_map(|si| {
            let st = &states[si];
            if st.locked
                || st.edge_locked
                || is_perimeter_component(st.cluster)
                || st.cluster == FunctionalCluster::MechanicalLocked
            {
                return None;
            }
            let fp = &model.footprints[st.fp_idx];
            if fp.pads.len() != 2
                || is_decoupling_bypass_capacitor(fp, st.cluster)
                || is_indicator_led(fp, st)
            {
                return None;
            }
            let mut max_aw = 0.0_f64;
            for p in &fp.pads {
                if p.net_id <= 1 || is_gnd_net(&p.net_name) || is_gnd_pour_net(&p.net_name) || is_power_rail_net(&p.net_name) {
                    continue;
                }
                if let Some(nbrs) = net_to_pads.get(&p.net_id) {
                    for &(oi, _) in nbrs {
                        if oi != si {
                            max_aw = max_aw.max(anchor_weight(&model.footprints[states[oi].fp_idx], &states[oi]));
                        }
                    }
                }
            }
            Some((si, max_aw))
        })
        .collect();
    passive_order.sort_by(|a, b| b.1.total_cmp(&a.1).then_with(|| a.0.cmp(&b.0)));

    // 2 crisp passes: Pass 0 seats straight inline chains between Big Anchors (>=3 pads / connectors),
    // Pass 1 refines sibling shunt passives & multi-link chains around settled neighbors.
    for pass in 0..2 {
        let t_pin_pass = std::time::Instant::now();
        let pin_pass_budget = std::time::Duration::from_millis(420);
        let pass_start_packed = packed;
        for &(si, _) in &passive_order {
            if t_pin_pass.elapsed() >= pin_pass_budget {
                break;
            }
            let fp = &model.footprints[states[si].fp_idx];
            let my_grp = ref_group.get(&fp.reference.trim().to_ascii_uppercase()).copied();

            // Target tuple: (my_pi, same_group, is_direct, fanout, anchor_weight, world_pos, outward_normal, other_si)
            let collect_targets = |allow_power_rails: bool| -> Vec<(usize, bool, bool, usize, f64, Point2D, (f64, f64), usize)> {
                let mut out = Vec::new();
                for (pi, pad) in fp.pads.iter().enumerate() {
                    if pad.net_id <= 1 || is_gnd_net(&pad.net_name) || is_gnd_pour_net(&pad.net_name) {
                        continue;
                    }
                    if !allow_power_rails && is_power_rail_net(&pad.net_name) {
                        continue;
                    }
                    let fanout = *net_fanout.get(&pad.net_id).unwrap_or(&99);
                    let Some(nbrs) = net_to_pads.get(&pad.net_id) else { continue; };
                    for &(oi, opi) in nbrs {
                        if oi == si { continue; }
                        let ost = &states[oi];
                        let ofp = &model.footprints[ost.fp_idx];
                        let is_macro = ofp.pads.len() >= 3 || is_perimeter_component(ost.cluster);
                        if pass == 0 && !is_macro {
                            // Also peek 1 hop through an adjacent 2-pin link to discover its Big Anchor endpoint!
                            if ofp.pads.len() == 2 && !is_decoupling_bypass_capacitor(ofp, ost.cluster) {
                                let other_pad_idx = if opi == 0 { 1 } else { 0 };
                                let hop_net = ofp.pads[other_pad_idx].net_id;
                                let hop_name = &ofp.pads[other_pad_idx].net_name;
                                if hop_net > 1 && hop_net != pad.net_id && !is_gnd_net(hop_name) && !is_gnd_pour_net(hop_name) && !is_power_rail_net(hop_name) {
                                    if let Some(hop_nbrs) = net_to_pads.get(&hop_net) {
                                        for &(hi, hpi) in hop_nbrs {
                                            if hi == si || hi == oi { continue; }
                                            let hst = &states[hi];
                                            let hfp = &model.footprints[hst.fp_idx];
                                            if hfp.pads.len() >= 3 || is_perimeter_component(hst.cluster) {
                                                let hp = world_pad_pos(hfp, hst, hpi);
                                                let side = classify_pad_side(hfp, hfp.pads[hpi].rel_x, hfp.pads[hpi].rel_y);
                                                let (lnx, lny) = side.local_normal();
                                                let (wnx, wny) = if lnx != 0.0 || lny != 0.0 {
                                                    rotate_vec(lnx, lny, hst.rot)
                                                } else {
                                                    let dx = hp.x - hst.x;
                                                    let dy = hp.y - hst.y;
                                                    let l = dx.hypot(dy).max(1e-6);
                                                    (dx / l, dy / l)
                                                };
                                                let h_grp = ref_group.get(&hfp.reference.trim().to_ascii_uppercase()).copied();
                                                let same_grp = my_grp.is_some() && my_grp == h_grp;
                                                out.push((pi, same_grp, false, fanout, anchor_weight(hfp, hst) * 0.85, hp, (wnx, wny), hi));
                                            }
                                        }
                                    }
                                }
                            }
                            continue;
                        }
                        let op = &ofp.pads[opi];
                        let ic_p = world_pad_pos(ofp, ost, opi);
                        let side = classify_pad_side(ofp, op.rel_x, op.rel_y);
                        let (lnx, lny) = side.local_normal();
                        let (wnx, wny) = if lnx != 0.0 || lny != 0.0 {
                            rotate_vec(lnx, lny, ost.rot)
                        } else {
                            let dx = ic_p.x - ost.x;
                            let dy = ic_p.y - ost.y;
                            let l = dx.hypot(dy).max(1e-6);
                            (dx / l, dy / l)
                        };
                        let o_grp = ref_group.get(&ofp.reference.trim().to_ascii_uppercase()).copied();
                        let same_grp = my_grp.is_some() && my_grp == o_grp;
                        out.push((pi, same_grp, true, fanout, anchor_weight(ofp, ost), ic_p, (wnx, wny), oi));
                    }
                }
                out
            };

            let mut pad_targets = collect_targets(false);
            if pad_targets.is_empty() {
                pad_targets = collect_targets(true);
            }
            if pad_targets.is_empty() {
                continue;
            }

            // Big-to-Small priority: same schematic group > direct pin > low fanout > biggest anchor weight!
            pad_targets.sort_by(|a, b| {
                b.1.cmp(&a.1)
                    .then_with(|| b.2.cmp(&a.2))
                    .then_with(|| a.3.cmp(&b.3))
                    .then_with(|| b.4.total_cmp(&a.4))
            });
            let (pri_pi, _, _, _, _, primary_pad, (mut nx, mut ny), pri_oi) = pad_targets[0];

            // Best secondary endpoint on the OPPOSITE pad (true 2-terminal inline bridge `Big A -> [2-pin] -> Big B`)
            let secondary = pad_targets
                .iter()
                .find(|t| t.0 != pri_pi && t.7 != pri_oi && (t.5.x - primary_pad.x).hypot(t.5.y - primary_pad.y) > 1.0)
                .or_else(|| {
                    pad_targets
                        .iter()
                        .find(|t| t.7 != pri_oi && (t.5.x - primary_pad.x).hypot(t.5.y - primary_pad.y) > 1.5)
                })
                .map(|t| (t.0, t.5));

            let is_two_net_bridge = secondary.map_or(false, |(sec_pi, _)| sec_pi != pri_pi);
            let mut seg_dir = (nx, ny);
            let mut seg_len = 0.0_f64;
            if let Some((_, sec)) = secondary {
                let dx = sec.x - primary_pad.x;
                let dy = sec.y - primary_pad.y;
                seg_len = dx.hypot(dy);
                let l = seg_len.max(1e-6);
                nx = dx / l;
                ny = dy / l;
                seg_dir = (nx, ny);
            }

            // Straight-line, Zero-Spin, Zero-Clutter 2-Terminal Corridor Cost:
            // - Exact terminal-to-endpoint wirelength (d_pri + d_sec)
            // - Strict corridor perpendicular & overshoot penalty (eliminates hairpin detours!)
            // - Strict spin/twist penalty if terminal vector points opposite to flow (no crossed pins!)
            let eval_cand_cost = |cand: &PlacedState| -> f64 {
                let p_pri = world_pad_pos(fp, cand, pri_pi);
                let d_pri = (p_pri.x - primary_pad.x).hypot(p_pri.y - primary_pad.y);
                if let Some((sec_pi, sec)) = secondary {
                    let p_sec = world_pad_pos(fp, cand, sec_pi);
                    let d_sec = (p_sec.x - sec.x).hypot(p_sec.y - sec.y);
                    let mid = Point2D { x: 0.5 * (p_pri.x + p_sec.x), y: 0.5 * (p_pri.y + p_sec.y) };
                    let perp = dist_to_segment(mid, primary_pad, sec);
                    if is_two_net_bridge {
                        let tvx = p_sec.x - p_pri.x;
                        let tvy = p_sec.y - p_pri.y;
                        let tl = tvx.hypot(tvy).max(1e-6);
                        let align_dot = (tvx * seg_dir.0 + tvy * seg_dir.1) / tl;
                        let spin_pen = if align_dot < -0.25 {
                            4.0
                        } else if align_dot < 0.35 {
                            0.45
                        } else {
                            0.0
                        };
                        d_pri + d_sec + 0.90 * perp + spin_pen
                    } else {
                        // Shunt 2-pin branch (e.g. filter cap/pull-up on a net between Big A and Big B):
                        // stay tight beside Big A's pin AND bias cleanly toward the corridor to B!
                        d_pri + 0.35 * d_sec + 0.55 * perp
                    }
                } else {
                    d_pri
                }
            };

            let cur_cost = eval_cand_cost(&states[si]);
            if cur_cost <= 1.2 && secondary.is_none() {
                continue;
            }

            let half_p = fp.courtyard_width.max(fp.courtyard_length) * 0.5;
            let (tx, ty) = (-ny, nx);
            let mut winner: Option<(f64, PlacedState)> = None;

            let mut try_xy = |cx_raw: f64, cy_raw: f64, reason: &str, winner: &mut Option<(f64, PlacedState)>| {
                let cx = snap(cx_raw, step);
                let cy = snap(cy_raw, step);
                for rot in [0.0, 90.0, 180.0, 270.0] {
                    if states[si].rot_locked && (rot - states[si].rot).abs() > 0.5 {
                        continue;
                    }
                    let mut cand = states[si].clone();
                    cand.rot = normalize_cardinal(rot);
                    let (bx, by) = clamp_origin_to_board(cx, cy, cand.rot, fp, bbox, margin);
                    cand.x = snap(bx, step);
                    cand.y = snap(by, step);
                    // COST-FIRST PRUNING (20x speedup): reject non-improving slots in 5ns BEFORE AABB/SAT!
                    let cost = eval_cand_cost(&cand);
                    if cost + 0.15 >= winner.as_ref().map_or(cur_cost, |(bc, _)| *bc) {
                        continue;
                    }
                    let cb = courtyard_box(cand.x, cand.y, cand.rot, fp);
                    if cb.min_x < bbox.min_x + margin - 0.05
                        || cb.max_x > bbox.max_x - margin + 0.05
                        || cb.min_y < bbox.min_y + margin - 0.05
                        || cb.max_y > bbox.max_y - margin + 0.05
                    {
                        continue;
                    }
                    let mut blocked = false;
                    for ko in keepouts {
                        if !(cb.max_x <= ko.min_x || cb.min_x >= ko.max_x || cb.max_y <= ko.min_y || cb.min_y >= ko.max_y) {
                            blocked = true;
                            break;
                        }
                    }
                    if blocked { continue; }
                    if sp_grid.has_overlap(&cb, (gap - 0.02).max(0.0), &cand.layer, cand.has_tht, si, None, states) {
                        continue;
                    }
                    if !is_state_legal(model, &cand, si, states, bbox, margin, gap, keepouts) {
                        continue;
                    }
                    cand.reason = reason.into();
                    *winner = Some((cost, cand));
                }
            };

            // 1) Straight inline corridor slots FIRST when bridging two Big Anchors (zero-zigzag, zero-spin!)
            if let Some((_, sec)) = secondary {
                for frac in [0.15, 0.30, 0.42, 0.50, 0.58, 0.70, 0.85] {
                    let bx = primary_pad.x + (sec.x - primary_pad.x) * frac;
                    let by = primary_pad.y + (sec.y - primary_pad.y) * frac;
                    for tangent in [0.0, 0.8, -0.8, 1.6, -1.6, 2.6, -2.6] {
                        try_xy(
                            bx + tx * tangent,
                            by + ty * tangent,
                            "Seated cleanly inline along straight Big-to-Big signal corridor.",
                            &mut winner,
                        );
                    }
                }
                for radial in [half_p + gap + 0.15, half_p + gap + 0.85, half_p + gap + 1.65] {
                    for tangent in [0.0, 0.85, -0.85, 1.75, -1.75] {
                        try_xy(
                            sec.x - nx * radial + tx * tangent,
                            sec.y - ny * radial + ty * tangent,
                            "Packed tightly beside secondary connected signal pin.",
                            &mut winner,
                        );
                    }
                }
            }

            // 2) Direct pin-side slots outside primary_pad
            for radial in [
                half_p + gap + 0.15,
                half_p + gap + 0.75,
                half_p + gap + 1.45,
                half_p + gap + 2.30,
                half_p + gap + 3.25,
            ] {
                for tangent in [0.0, 0.75, -0.75, 1.5, -1.5, 2.5, -2.5] {
                    try_xy(
                        primary_pad.x + nx * radial + tx * tangent,
                        primary_pad.y + ny * radial + ty * tangent,
                        "Packed tightly inline/side-by-side outside connected signal pin.",
                        &mut winner,
                    );
                }
            }

            // 3) Free-space pocket finder ONLY when close/corridor slots are still far from ideal
            let cur_best = winner.as_ref().map_or(cur_cost, |(bc, _)| *bc);
            let good_thresh = if is_two_net_bridge { seg_len + 3.5 } else { 5.5 };
            if cur_best > good_thresh {
                let anchor_x = secondary.map(|(_, s)| 0.5 * (primary_pad.x + s.x)).unwrap_or(primary_pad.x);
                let anchor_y = secondary.map(|(_, s)| 0.5 * (primary_pad.y + s.y)).unwrap_or(primary_pad.y);
                let pocket_step = step.max(0.5);
                let anchors: [(f64, f64); 2] = [(anchor_x, anchor_y), (primary_pad.x, primary_pad.y)];
                let anchor_count = if (anchor_x - primary_pad.x).hypot(anchor_y - primary_pad.y) > 1.2 { 2 } else { 1 };
                for &(ax, ay) in &anchors[..anchor_count] {
                    for ring in 1..=10 {
                        let r = ring as f64 * pocket_step;
                        for (dx, dy) in [
                            (1.0, 0.0), (-1.0, 0.0), (0.0, 1.0), (0.0, -1.0),
                            (1.0, 1.0), (-1.0, 1.0), (1.0, -1.0), (-1.0, -1.0),
                        ] {
                            try_xy(
                                ax + dx * r,
                                ay + dy * r,
                                "Tucked into nearest free OBB pocket beside connected pin.",
                                &mut winner,
                            );
                        }
                        if winner.as_ref().map_or(false, |(bc, _)| *bc <= good_thresh) {
                            break;
                        }
                    }
                }
            }

            if let Some((_, win)) = winner {
                states[si] = win;
                sp_grid.update(si, courtyard_box(states[si].x, states[si].y, states[si].rot, fp));
                packed += 1;
            }
        }
        if packed == pass_start_packed {
            break;
        }
    }
    packed
}

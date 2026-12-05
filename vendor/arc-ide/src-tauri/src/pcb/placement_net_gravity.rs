//! Wirelength-Driven Net-Gravity Placement & Tight Cluster Compaction.
//!
//! Eliminates excessive component spread and long tracks before routing by directly
//! optimizing true pad-to-pad Manhattan HPWL (excluding GND floods):
//! 1. Close-net big components (`pads >= 4` or large courtyard) pulled tight face-to-face.
//! 2. Connector-linked components (TVS/ESD, fuses, relays, series resistors, transceivers)
//!    anchored tightly behind their connected edge connector's inward face.
//! 3. Supporting passives & iterative coordinate-descent compaction removing dead whitespace.

use crate::pcb::geometry::BoundingBox2D;
use crate::pcb::model::{FootprintSemantic, PcbSemanticModel, Point2D};
use crate::pcb::placement_legalizer::{is_state_legal, PlacedState};
use crate::pcb::placement_rules::{
    clamp_origin_to_board, courtyard_box, is_decoupling_bypass_capacitor, is_gnd_pour_net,
    is_perimeter_component, is_power_rail_net, normalize_cardinal, rotated_courtyard_center, snap,
    FunctionalCluster,
};
use std::collections::{HashMap, HashSet};

#[inline]
fn world_pad_pos(fp: &FootprintSemantic, st: &PlacedState, pad_idx: usize) -> Point2D {
    let pad = &fp.pads[pad_idx];
    let (cos, sin) = (st.rot.to_radians().cos(), st.rot.to_radians().sin());
    Point2D { x: st.x + pad.rel_x * cos - pad.rel_y * sin, y: st.y + pad.rel_x * sin + pad.rel_y * cos }
}

#[inline]
fn is_big_component(fp: &FootprintSemantic) -> bool {
    fp.pads.len() >= 4 || (fp.courtyard_width * fp.courtyard_length) >= 20.0
}

#[inline]
fn is_movable_interior(st: &PlacedState) -> bool {
    !st.locked && !st.edge_locked && !is_perimeter_component(st.cluster)
        && st.cluster != FunctionalCluster::MechanicalLocked
}

/// Fanout-normalized per-net pull weights excluding GND/NC so 2–3 pin signal buses dominate.
fn build_net_weights(model: &PcbSemanticModel) -> HashMap<u32, f64> {
    let mut net_fps: HashMap<u32, HashSet<usize>> = HashMap::new();
    let mut net_names: HashMap<u32, String> = HashMap::new();
    for (fi, fp) in model.footprints.iter().enumerate() {
        for p in &fp.pads {
            if p.net_id == 0 { continue; }
            let t = p.net_name.trim();
            if t.is_empty() || t.eq_ignore_ascii_case("NC")
                || t.to_ascii_uppercase().starts_with("UNCONNECTED") || is_gnd_pour_net(t)
            {
                continue;
            }
            net_fps.entry(p.net_id).or_default().insert(fi);
            net_names.entry(p.net_id).or_insert_with(|| t.to_string());
        }
    }
    let mut weights = HashMap::with_capacity(net_fps.len());
    for (net_id, fps) in net_fps {
        if fps.len() < 2 { continue; }
        let name = net_names.get(&net_id).map(|s| s.as_str()).unwrap_or("");
        let w = if is_power_rail_net(name) {
            if fps.len() <= 3 { 1.00 } else { 0.06 }
        } else {
            match fps.len() { 2 => 4.80, 3 => 3.00, 4..=6 => 1.75, _ => 0.80 }
        };
        weights.insert(net_id, w);
    }
    weights
}

#[inline]
fn anchor_size_pin_weight(fp: &FootprintSemantic, st: &PlacedState) -> f64 {
    let area = (fp.courtyard_width * fp.courtyard_length).max(1.0);
    let pad_term = (fp.pads.len().max(1) as f64).sqrt() * 0.35;
    let size_term = area.sqrt() * 0.08;
    let perim_bonus = if is_perimeter_component(st.cluster) { 0.65 } else { 0.0 };
    (0.85 + pad_term + size_term + perim_bonus).clamp(1.0, 4.5)
}

/// Builds virtual pairwise cohesion weights between state indices from:
/// 1. **Big-to-Big 2-hop & 3-hop chain bridges**: traces signal chains through 1 or 2 inline
///    2-terminal passives/diodes (`Big A --[2-pin]-- Big B` and `Big A --[2-pin]--[2-pin]-- Big B`)
///    weighted by endpoint component size & pin count so big anchors co-locate with room for small parts!
/// 2. **Schematic functional block groups** (`kicad.json` blocks): keeps components belonging to
///    the same functional block grouped together instead of scattering across opposite corners.
fn build_virtual_pair_affinity(
    model: &PcbSemanticModel,
    states: &[PlacedState],
    net_weights: &HashMap<u32, f64>,
    schematic_groups: &[Vec<String>],
) -> HashMap<(usize, usize), f64> {
    let mut virt: HashMap<(usize, usize), f64> = HashMap::new();
    let mut add_pair = |a: usize, b: usize, w: f64| {
        if a == b || w <= 0.0 { return; }
        let key = if a < b { (a, b) } else { (b, a) };
        *virt.entry(key).or_insert(0.0) += w;
    };

    let mut net_members: HashMap<u32, Vec<usize>> = HashMap::new();
    for (si, st) in states.iter().enumerate() {
        let fp = &model.footprints[st.fp_idx];
        let mut seen = HashSet::new();
        for p in &fp.pads {
            if p.net_id > 1 && net_weights.get(&p.net_id).copied().unwrap_or(0.0) >= 0.50 && seen.insert(p.net_id) {
                net_members.entry(p.net_id).or_default().push(si);
            }
        }
    }

    let is_inline_2pin = |idx: usize| -> bool {
        let fp = &model.footprints[states[idx].fp_idx];
        fp.pads.len() == 2 && !is_decoupling_bypass_capacitor(fp, states[idx].cluster)
    };
    let is_macro_anchor = |idx: usize| -> bool {
        let fp = &model.footprints[states[idx].fp_idx];
        is_perimeter_component(states[idx].cluster) || fp.pads.len() >= 3 || is_big_component(fp)
    };

    // Pass A: 2-hop (Big <-> 2-pin <-> Big) and 3-hop (Big <-> 2-pin <-> 2-pin <-> Big) chains
    for (si, st) in states.iter().enumerate() {
        let fp = &model.footprints[st.fp_idx];
        if !is_inline_2pin(si) {
            continue;
        }
        let n0 = fp.pads[0].net_id;
        let n1 = fp.pads[1].net_id;
        if n0 == n1 || n0 <= 1 || n1 <= 1 { continue; }
        let w0 = net_weights.get(&n0).copied().unwrap_or(0.0);
        let w1 = net_weights.get(&n1).copied().unwrap_or(0.0);
        if w0 < 0.75 || w1 < 0.75 { continue; }
        let (Some(m0), Some(m1)) = (net_members.get(&n0), net_members.get(&n1)) else { continue };
        let fan_scale = 1.0 / ((m0.len().max(1) * m1.len().max(1)) as f64).sqrt().max(1.0);
        let base_bridge_w = (3.10 * fan_scale).clamp(0.55, 3.10);

        // Expand 1 extra hop if a neighbor is another inline 2-pin link (captures 3-hop chains cleanly)
        let expand_endpoints = |members: &[usize], via_net: u32| -> Vec<(usize, f64)> {
            let mut out = Vec::new();
            for &m in members {
                if m == si { continue; }
                out.push((m, 1.0));
                if is_inline_2pin(m) {
                    let mfp = &model.footprints[states[m].fp_idx];
                    let other_net = if mfp.pads[0].net_id == via_net { mfp.pads[1].net_id } else { mfp.pads[0].net_id };
                    if other_net > 1 && other_net != via_net && net_weights.get(&other_net).copied().unwrap_or(0.0) >= 0.75 {
                        if let Some(m2s) = net_members.get(&other_net) {
                            for &m2 in m2s {
                                if m2 != m && m2 != si && is_macro_anchor(m2) {
                                    out.push((m2, 0.65));
                                }
                            }
                        }
                    }
                }
            }
            out
        };
        let end0 = expand_endpoints(m0, n0);
        let end1 = expand_endpoints(m1, n1);
        for &(a, fa) in &end0 {
            for &(b, fb) in &end1 {
                if a == b { continue; }
                let macro_boost = if is_macro_anchor(a) && is_macro_anchor(b) {
                    let wa = anchor_size_pin_weight(&model.footprints[states[a].fp_idx], &states[a]);
                    let wb = anchor_size_pin_weight(&model.footprints[states[b].fp_idx], &states[b]);
                    ((wa + wb) * 0.35).clamp(1.0, 2.2)
                } else {
                    1.0
                };
                add_pair(a, b, base_bridge_w * fa * fb * macro_boost);
            }
        }
    }

    if !schematic_groups.is_empty() {
        let mut ref_to_si: HashMap<String, usize> = HashMap::new();
        for (si, st) in states.iter().enumerate() {
            ref_to_si.insert(model.footprints[st.fp_idx].reference.trim().to_ascii_uppercase(), si);
        }
        for grp in schematic_groups {
            let members: Vec<usize> = grp
                .iter()
                .filter_map(|r| ref_to_si.get(&r.trim().to_ascii_uppercase()).copied())
                .filter(|&si| !is_decoupling_bypass_capacitor(&model.footprints[states[si].fp_idx], states[si].cluster))
                .collect();
            if members.len() < 2 { continue; }
            let scale = (1.0 / (members.len() as f64).sqrt()).clamp(0.35, 1.0);
            for i in 0..members.len() {
                for j in (i + 1)..members.len() {
                    let (a, b) = (members[i], members[j]);
                    let big_a = is_perimeter_component(states[a].cluster) || is_big_component(&model.footprints[states[a].fp_idx]);
                    let big_b = is_perimeter_component(states[b].cluster) || is_big_component(&model.footprints[states[b].fp_idx]);
                    let w = if big_a && big_b { 2.20 * scale } else { 1.15 * scale };
                    add_pair(a, b, w);
                }
            }
        }
    }

    virt
}

#[inline]
fn virt_weight(virt: &HashMap<(usize, usize), f64>, a: usize, b: usize) -> f64 {
    let key = if a < b { (a, b) } else { (b, a) };
    virt.get(&key).copied().unwrap_or(0.0)
}

/// Weighted pad-to-pad Manhattan wirelength for `cand` against all connected non-GND neighbors.
#[allow(clippy::too_many_arguments)]
fn pad_hpwl_cost(
    model: &PcbSemanticModel, states: &[PlacedState], self_si: usize, cand: &PlacedState,
    net_weights: &HashMap<u32, f64>, virt: &HashMap<(usize, usize), f64>,
    connector_mult: f64, big_ic_mult: f64,
) -> f64 {
    let fp = &model.footprints[cand.fp_idx];
    let mut total = 0.0;
    for (pi, pad) in fp.pads.iter().enumerate() {
        let Some(&base_w) = net_weights.get(&pad.net_id) else { continue };
        let my_p = world_pad_pos(fp, cand, pi);
        let (mut min_d, mut best_mult) = (f64::INFINITY, 1.0_f64);
        for (oi, ost) in states.iter().enumerate() {
            if oi == self_si { continue; }
            let ofp = &model.footprints[ost.fp_idx];
            let mult = if matches!(ost.cluster, FunctionalCluster::EdgeConnector | FunctionalCluster::RfWirelessModule) {
                connector_mult
            } else if is_big_component(ofp) {
                big_ic_mult
            } else {
                1.0
            };
            for (opi, op) in ofp.pads.iter().enumerate() {
                if op.net_id != pad.net_id { continue; }
                let op_pos = world_pad_pos(ofp, ost, opi);
                let d = (my_p.x - op_pos.x).abs() + (my_p.y - op_pos.y).abs();
                if d < min_d { min_d = d; best_mult = mult; }
            }
        }
        if min_d.is_finite() { total += min_d * base_w * best_mult; }
    }
    if !virt.is_empty() {
        let my_c = rotated_courtyard_center(cand.x, cand.y, cand.rot, fp);
        for (oi, ost) in states.iter().enumerate() {
            if oi == self_si { continue; }
            let vw = virt_weight(virt, self_si, oi);
            if vw <= 0.0 { continue; }
            let ofp = &model.footprints[ost.fp_idx];
            let oc = rotated_courtyard_center(ost.x, ost.y, ost.rot, ofp);
            total += ((my_c.x - oc.x).abs() + (my_c.y - oc.y).abs()) * vw * 0.55;
        }
    }
    total
}

fn weighted_pad_centroid(
    model: &PcbSemanticModel, states: &[PlacedState], self_si: usize,
    net_weights: &HashMap<u32, f64>, virt: &HashMap<(usize, usize), f64>,
    only_big_or_perimeter: bool,
) -> Option<(Point2D, f64)> {
    let fp = &model.footprints[states[self_si].fp_idx];
    let my_nets: HashSet<u32> = fp.pads.iter().filter_map(|p| net_weights.contains_key(&p.net_id).then_some(p.net_id)).collect();
    let (mut sx, mut sy, mut sw) = (0.0, 0.0, 0.0);
    for (oi, ost) in states.iter().enumerate() {
        if oi == self_si { continue; }
        let ofp = &model.footprints[ost.fp_idx];
        if only_big_or_perimeter && !(is_perimeter_component(ost.cluster) || is_big_component(ofp)) { continue; }
        let mult = if matches!(ost.cluster, FunctionalCluster::EdgeConnector | FunctionalCluster::RfWirelessModule) {
            2.0
        } else if is_big_component(ofp) { 1.5 } else { 1.0 };
        for (opi, op) in ofp.pads.iter().enumerate() {
            if !my_nets.contains(&op.net_id) { continue; }
            let w = net_weights[&op.net_id] * mult;
            let wp = world_pad_pos(ofp, ost, opi);
            sx += wp.x * w; sy += wp.y * w; sw += w;
        }
        let vw = virt_weight(virt, self_si, oi);
        if vw > 0.0 {
            let oc = rotated_courtyard_center(ost.x, ost.y, ost.rot, ofp);
            let w = vw * mult * 0.75;
            sx += oc.x * w; sy += oc.y * w; sw += w;
        }
    }
    if sw > 0.05 { Some((Point2D { x: sx / sw, y: sy / sw }, sw)) } else { None }
}

fn pairwise_net_affinity(fa: &FootprintSemantic, fb: &FootprintSemantic, net_weights: &HashMap<u32, f64>) -> f64 {
    let nets_a: HashSet<u32> = fa.pads.iter().filter_map(|p| net_weights.contains_key(&p.net_id).then_some(p.net_id)).collect();
    let mut shared = HashSet::new();
    let mut score = 0.0;
    for p in &fb.pads {
        if nets_a.contains(&p.net_id) && shared.insert(p.net_id) {
            score += net_weights[&p.net_id];
        }
    }
    score
}

#[allow(clippy::too_many_arguments)]
fn test_slot_candidates(
    model: &PcbSemanticModel, states: &[PlacedState], si: usize, candidates_xy: &[(f64, f64)],
    net_weights: &HashMap<u32, f64>, virt: &HashMap<(usize, usize), f64>,
    connector_mult: f64, big_ic_mult: f64,
    bbox: &BoundingBox2D, margin: f64, step: f64, gap: f64, keepouts: &[BoundingBox2D],
    base_cost: f64, reason: &str,
) -> Option<(f64, PlacedState)> {
    let fp = &model.footprints[states[si].fp_idx];
    let rots: &[f64] = if states[si].rot_locked { &[states[si].rot] } else { &[0.0, 90.0, 180.0, 270.0] };
    let sp_grid = crate::pcb::placement_spatial_grid::SpatialGrid2D::from_states(model, states, bbox, 0.0);
    let g = (gap - 0.02).max(0.0);
    let mut winner: Option<(f64, PlacedState)> = None;
    let mut best_c = base_cost;
    for &(raw_x, raw_y) in candidates_xy {
        for &deg in rots {
            let nr = normalize_cardinal(deg);
            let mut cand = states[si].clone();
            cand.rot = nr;
            let (bx, by) = clamp_origin_to_board(raw_x, raw_y, nr, fp, bbox, margin);
            cand.x = snap(bx, step);
            cand.y = snap(by, step);
            // Cost-first pruning: evaluate cheap Manhattan pad cost BEFORE collision/SAT legality!
            let c = pad_hpwl_cost(model, states, si, &cand, net_weights, virt, connector_mult, big_ic_mult);
            if c + 0.15 >= best_c {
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
            if keepouts.iter().any(|ko| !(cb.max_x <= ko.min_x || cb.min_x >= ko.max_x || cb.max_y <= ko.min_y || cb.min_y >= ko.max_y)) {
                continue;
            }
            if sp_grid.has_overlap(&cb, g, &cand.layer, cand.has_tht, si, None, states) {
                continue;
            }
            if !is_state_legal(model, &cand, si, states, bbox, margin, gap, keepouts) { continue; }
            best_c = c;
            cand.reason = reason.to_string();
            winner = Some((c, cand));
        }
    }
    winner
}

/// Priority 1: Pulls heavily net-connected big components (MCUs, regulators, drivers, relays,
/// transceivers, optocouplers) tightly adjacent and face-to-face to minimize bus track length.
#[allow(clippy::too_many_arguments)]
pub(crate) fn cluster_connected_big_components(
    model: &PcbSemanticModel, states: &mut [PlacedState], bbox: &BoundingBox2D,
    margin: f64, grid: f64, gap: f64, keepouts: &[BoundingBox2D],
) -> usize {
    cluster_connected_big_components_with_groups(model, states, bbox, margin, grid, gap, keepouts, &[])
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn cluster_connected_big_components_with_groups(
    model: &PcbSemanticModel, states: &mut [PlacedState], bbox: &BoundingBox2D,
    margin: f64, grid: f64, gap: f64, keepouts: &[BoundingBox2D],
    schematic_groups: &[Vec<String>],
) -> usize {
    let net_weights = build_net_weights(model);
    if net_weights.is_empty() { return 0; }
    let virt = build_virtual_pair_affinity(model, states, &net_weights, schematic_groups);
    let step = grid.clamp(0.25, 0.5);

    let mut big_indices: Vec<(usize, f64)> = (0..states.len())
        .filter(|&i| is_movable_interior(&states[i]) && is_big_component(&model.footprints[states[i].fp_idx]))
        .map(|i| {
            let fi = &model.footprints[states[i].fp_idx];
            let anchor_aff: f64 = (0..states.len())
                .filter(|&j| j != i && (is_perimeter_component(states[j].cluster) || is_big_component(&model.footprints[states[j].fp_idx])))
                .map(|j| {
                    let m = if is_perimeter_component(states[j].cluster) { 1.8 } else { 1.0 };
                    (pairwise_net_affinity(fi, &model.footprints[states[j].fp_idx], &net_weights) + virt_weight(&virt, i, j)) * m
                })
                .sum();
            (i, anchor_aff)
        })
        .collect();
    big_indices.sort_by(|a, b| b.1.total_cmp(&a.1).then_with(|| a.0.cmp(&b.0)));

    let mut moved = 0usize;
    for _pass in 0..4 {
        let mut improved = false;
        for &(si, aff) in &big_indices {
            if aff < 0.25 { continue; }
            let fp = &model.footprints[states[si].fp_idx];
            let cur_cost = pad_hpwl_cost(model, states, si, &states[si], &net_weights, &virt, 1.8, 1.5);
            let mut cands: Vec<(f64, f64)> = Vec::with_capacity(64);

            if let Some((cent, _)) = weighted_pad_centroid(model, states, si, &net_weights, &virt, true) {
                let cur_c = rotated_courtyard_center(states[si].x, states[si].y, states[si].rot, fp);
                let (vx, vy) = (cent.x - cur_c.x, cent.y - cur_c.y);
                for frac in [1.0, 0.75, 0.50, 0.25] {
                    cands.push((states[si].x + vx * frac, states[si].y + vy * frac));
                    cands.push((states[si].x + vx * frac, states[si].y));
                    cands.push((states[si].x, states[si].y + vy * frac));
                }
            }

            let best_nbr = (0..states.len())
                .filter(|&j| j != si && (is_perimeter_component(states[j].cluster) || is_big_component(&model.footprints[states[j].fp_idx])))
                .map(|j| (j, pairwise_net_affinity(fp, &model.footprints[states[j].fp_idx], &net_weights) + virt_weight(&virt, si, j)))
                .max_by(|a, b| a.1.total_cmp(&b.1));
            if let Some((ni, _)) = best_nbr.filter(|(_, a)| *a >= 0.45) {
                let nb = courtyard_box(states[ni].x, states[ni].y, states[ni].rot, &model.footprints[states[ni].fp_idx]);
                let (ncx, ncy) = (0.5 * (nb.min_x + nb.max_x), 0.5 * (nb.min_y + nb.max_y));
                let my_half = 0.5 * fp.courtyard_width.max(fp.courtyard_length);
                let cur_c = rotated_courtyard_center(states[si].x, states[si].y, states[si].rot, fp);
                let (ox_off, oy_off) = (states[si].x - cur_c.x, states[si].y - cur_c.y);
                for extra in [gap + 0.40, gap + 1.85, gap + 3.60, gap + 5.20] {
                    let (rx, lx) = (nb.max_x + my_half + extra + ox_off, nb.min_x - my_half - extra + ox_off);
                    let (by, ty) = (nb.max_y + my_half + extra + oy_off, nb.min_y - my_half - extra + oy_off);
                    for shift in [0.0, -3.0, 3.0] {
                        cands.push((rx, ncy + shift + oy_off));
                        cands.push((lx, ncy + shift + oy_off));
                        cands.push((ncx + shift + ox_off, by));
                        cands.push((ncx + shift + ox_off, ty));
                    }
                }
            }

            if let Some((_, win)) = test_slot_candidates(
                model, states, si, &cands, &net_weights, &virt, 1.8, 1.5,
                bbox, margin, step, gap, keepouts, cur_cost,
                "Pulled close to high-affinity net-coupled big component for minimal track length.",
            ) {
                states[si] = win;
                moved += 1;
                improved = true;
            }
        }
        if !improved { break; }
    }
    moved
}

/// Priority 2: Pulls connector-linked components (TVS/ESD, fuses, reverse-polarity FETs,
/// relays, terminal drivers, series resistors) tightly behind their edge connector's inward face.
#[allow(clippy::too_many_arguments)]
pub(crate) fn pack_connector_adjacent_components(
    model: &PcbSemanticModel, states: &mut [PlacedState], bbox: &BoundingBox2D,
    margin: f64, grid: f64, gap: f64, keepouts: &[BoundingBox2D],
) -> usize {
    pack_connector_adjacent_components_with_groups(model, states, bbox, margin, grid, gap, keepouts, &[])
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn pack_connector_adjacent_components_with_groups(
    model: &PcbSemanticModel, states: &mut [PlacedState], bbox: &BoundingBox2D,
    margin: f64, grid: f64, gap: f64, keepouts: &[BoundingBox2D],
    schematic_groups: &[Vec<String>],
) -> usize {
    let net_weights = build_net_weights(model);
    if net_weights.is_empty() { return 0; }
    let virt = build_virtual_pair_affinity(model, states, &net_weights, schematic_groups);
    let step = grid.clamp(0.25, 0.5);
    let connectors: Vec<usize> = (0..states.len())
        .filter(|&i| states[i].cluster == FunctionalCluster::EdgeConnector)
        .collect();
    if connectors.is_empty() { return 0; }

    let mut moved = 0usize;
    for si in 0..states.len() {
        if !is_movable_interior(&states[si]) { continue; }
        let fp = &model.footprints[states[si].fp_idx];
        if is_decoupling_bypass_capacitor(fp, states[si].cluster) { continue; }
        let best_conn = connectors
            .iter()
            .map(|&ci| (ci, pairwise_net_affinity(fp, &model.footprints[states[ci].fp_idx], &net_weights) + virt_weight(&virt, si, ci)))
            .max_by(|a, b| a.1.total_cmp(&b.1));
        let Some((ci, _)) = best_conn.filter(|(_, a)| *a >= 0.45) else { continue };

        let cfp = &model.footprints[states[ci].fp_idx];
        let cb = courtyard_box(states[ci].x, states[ci].y, states[ci].rot, cfp);
        let (d_top, d_bot) = ((cb.min_y - bbox.min_y).abs(), (bbox.max_y - cb.max_y).abs());
        let (d_left, d_right) = ((cb.min_x - bbox.min_x).abs(), (bbox.max_x - cb.max_x).abs());
        let min_d = d_top.min(d_bot).min(d_left).min(d_right);
        let (inx, iny, ex, ey): (f64, f64, f64, f64) = if (min_d - d_top).abs() < 0.05 {
            (0.0, 1.0, 0.5 * (cb.min_x + cb.max_x), cb.max_y)
        } else if (min_d - d_bot).abs() < 0.05 {
            (0.0, -1.0, 0.5 * (cb.min_x + cb.max_x), cb.min_y)
        } else if (min_d - d_left).abs() < 0.05 {
            (1.0, 0.0, cb.max_x, 0.5 * (cb.min_y + cb.max_y))
        } else {
            (-1.0, 0.0, cb.min_x, 0.5 * (cb.min_y + cb.max_y))
        };

        let my_nets: HashSet<u32> = fp.pads.iter().filter_map(|p| net_weights.contains_key(&p.net_id).then_some(p.net_id)).collect();
        let (mut px_sum, mut py_sum, mut cnt) = (0.0, 0.0, 0.0);
        for (pi, cp) in cfp.pads.iter().enumerate() {
            if my_nets.contains(&cp.net_id) {
                let wp = world_pad_pos(cfp, &states[ci], pi);
                px_sum += wp.x; py_sum += wp.y; cnt += 1.0;
            }
        }
        let anchor_x = if cnt > 0.0 && inx.abs() < 0.5 { px_sum / cnt } else { ex };
        let anchor_y = if cnt > 0.0 && iny.abs() < 0.5 { py_sum / cnt } else { ey };

        let my_half = 0.5 * fp.courtyard_width.max(fp.courtyard_length);
        let (tx, ty) = (-iny, inx);
        let mut cands = Vec::with_capacity(32);
        for radial in [my_half + gap + 0.25, my_half + gap + 1.0, my_half + gap + 2.0, my_half + gap + 3.5] {
            for tang in [0.0, -1.25, 1.25, -2.75, 2.75, -4.5, 4.5] {
                cands.push((anchor_x + inx * radial + tx * tang, anchor_y + iny * radial + ty * tang));
            }
        }
        let cur_cost = pad_hpwl_cost(model, states, si, &states[si], &net_weights, &virt, 2.2, 1.3);
        if let Some((_, win)) = test_slot_candidates(
            model, states, si, &cands, &net_weights, &virt, 2.2, 1.3,
            bbox, margin, step, gap, keepouts, cur_cost,
            "Anchored tightly behind connected edge connector inward face.",
        ) {
            states[si] = win;
            moved += 1;
        }
    }
    moved
}

/// Priority 3 & 4: Coordinate-descent pad-HPWL compaction pulling big components first and
/// supporting passives immediately afterward directly toward their exact connected signal pads.
#[allow(clippy::too_many_arguments)]
pub(crate) fn compact_cluster_hpwl(
    model: &PcbSemanticModel, states: &mut [PlacedState], bbox: &BoundingBox2D,
    margin: f64, grid: f64, gap: f64, keepouts: &[BoundingBox2D],
) -> usize {
    compact_cluster_hpwl_with_groups(model, states, bbox, margin, grid, gap, keepouts, &[])
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn compact_cluster_hpwl_with_groups(
    model: &PcbSemanticModel, states: &mut [PlacedState], bbox: &BoundingBox2D,
    margin: f64, grid: f64, gap: f64, keepouts: &[BoundingBox2D],
    schematic_groups: &[Vec<String>],
) -> usize {
    let net_weights = build_net_weights(model);
    if net_weights.is_empty() { return 0; }
    let virt = build_virtual_pair_affinity(model, states, &net_weights, schematic_groups);
    let step = grid.clamp(0.25, 0.5);
    let mut moved = 0usize;

    let mut order: Vec<usize> = (0..states.len())
        .filter(|&i| {
            is_movable_interior(&states[i])
                && !is_decoupling_bypass_capacitor(&model.footprints[states[i].fp_idx], states[i].cluster)
        })
        .collect();
    order.sort_by(|&a, &b| {
        let fa = &model.footprints[states[a].fp_idx];
        let fb = &model.footprints[states[b].fp_idx];
        fb.pads.len().cmp(&fa.pads.len())
            .then_with(|| (fb.courtyard_width * fb.courtyard_length).total_cmp(&(fa.courtyard_width * fa.courtyard_length)))
    });

    for _pass in 0..4 {
        let mut improved = false;
        for &si in &order {
            let fp = &model.footprints[states[si].fp_idx];
            let Some((cent, _)) = weighted_pad_centroid(model, states, si, &net_weights, &virt, false) else { continue };
            let cur_c = rotated_courtyard_center(states[si].x, states[si].y, states[si].rot, fp);
            let (vx, vy) = (cent.x - cur_c.x, cent.y - cur_c.y);
            if vx.hypot(vy) < step { continue; }
            let cur_cost = pad_hpwl_cost(model, states, si, &states[si], &net_weights, &virt, 1.8, 1.4);
            let mut cands = Vec::with_capacity(34);
            for frac in [1.0, 0.80, 0.60, 0.40, 0.20] {
                cands.push((states[si].x + vx * frac, states[si].y + vy * frac));
                cands.push((states[si].x + vx * frac, states[si].y));
                cands.push((states[si].x, states[si].y + vy * frac));
            }
            if fp.pads.len() <= 4 {
                for r in [2.5, 4.5, 6.5] {
                    for (dx, dy) in [(1.0, 0.0), (-1.0, 0.0), (0.0, 1.0), (0.0, -1.0)] {
                        cands.push((cent.x + dx * r, cent.y + dy * r));
                    }
                }
            }
            if let Some((_, win)) = test_slot_candidates(
                model, states, si, &cands, &net_weights, &virt, 1.8, 1.4,
                bbox, margin, step, gap, keepouts, cur_cost,
                "Compacted tightly toward connected signal pads for shorter tracks.",
            ) {
                states[si] = win;
                moved += 1;
                improved = true;
            }
        }
        if !improved { break; }
    }
    moved
}

/// Minimizes MST airwire crossings & RUDY congestion on unlocked multi-pin ICs via cardinal
/// 0°/90°/180°/270° rotation checks while preserving crisp grid alignment.
pub(crate) fn untangle_ic_rotations_and_crossings(
    model: &PcbSemanticModel, states: &mut [PlacedState], bbox: &BoundingBox2D, margin: f64, grid: f64, gap: f64, keepouts: &[BoundingBox2D],
) -> usize {
    let step = grid.clamp(0.25, 0.5);
    let mut base = crate::pcb::placement_rudy::evaluate_layout_routability(model, states, bbox);
    let mut rotated = 0usize;
    let ics: Vec<usize> = (0..states.len())
        .filter(|&i| is_movable_interior(&states[i]) && !states[i].rot_locked && is_big_component(&model.footprints[states[i].fp_idx]))
        .collect();
    for si in ics {
        let orig = states[si].clone();
        let fp = &model.footprints[orig.fp_idx];
        let (mut best_st, mut best_m) = (orig.clone(), base);
        for deg in [0.0, 90.0, 180.0, 270.0] {
            let nr = normalize_cardinal(deg);
            if (nr - orig.rot).abs() < 0.5 { continue; }
            let mut cand = orig.clone();
            cand.rot = nr;
            let (bx, by) = clamp_origin_to_board(orig.x, orig.y, nr, fp, bbox, margin);
            cand.x = snap(bx, step); cand.y = snap(by, step);
            if !is_state_legal(model, &cand, si, states, bbox, margin, gap, keepouts) { continue; }
            states[si] = cand.clone();
            let m = crate::pcb::placement_rudy::evaluate_layout_routability(model, states, bbox);
            let better = m.mst_crossings < best_m.mst_crossings
                || (m.mst_crossings == best_m.mst_crossings && m.composite_cost + 0.5 < best_m.composite_cost);
            if better { best_m = m; best_st = cand; }
        }
        if (best_st.rot - orig.rot).abs() > 0.5 {
            best_st.reason = "Rotated IC to minimize track crossings and routing congestion.".into();
            states[si] = best_st;
            base = best_m;
            rotated += 1;
        } else {
            states[si] = orig;
        }
    }
    rotated
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::pcb::model::{EdgePrimitive, NetDef, PadSemantic};

    fn mk_pad(num: &str, rx: f64, ry: f64, net_id: u32, net: &str) -> PadSemantic {
        PadSemantic {
            number: num.into(), pad_type: "smd".into(), shape: "rect".into(),
            rel_x: rx, rel_y: ry, rotation: 0.0, width: 0.8, height: 0.8,
            drill_diameter: None, layers: vec!["F.Cu".into()], net_id, net_name: net.into(),
        }
    }

    fn mk_fp(ref_des: &str, w: f64, h: f64, pads: Vec<PadSemantic>) -> FootprintSemantic {
        FootprintSemantic {
            reference: ref_des.into(), value: ref_des.into(), library_link: "Test:Part".into(),
            layer: "F.Cu".into(), x: 0.0, y: 0.0, rotation: 0.0, locked: false,
            courtyard_width: w, courtyard_length: h, courtyard_offset_x: 0.0, courtyard_offset_y: 0.0,
            body_width: w, body_length: h, body_offset_x: 0.0, body_offset_y: 0.0, body_height: 1.5,
            has_polarity_mark: false, has_3d_model: false, exclude_from_pos_or_bom: false,
            is_board_edge_cutout: false, model_offset_z_mm: 0.0, mating_outward_local_deg: None,
            courtyard_sub_boxes: Vec::new(), pads,
        }
    }

    fn mk_state(idx: usize, cl: FunctionalCluster, x: f64, y: f64) -> PlacedState {
        PlacedState {
            fp_idx: idx, cluster: cl, x, y, rot: 0.0, layer: "F.Cu".into(),
            locked: false, rot_locked: false, edge_locked: cl == FunctionalCluster::EdgeConnector,
            side_locked: false, has_tht: false, reason: String::new(),
        }
    }

    #[test]
    fn pulls_connected_big_ics_and_connector_parts_tight_together() {
        let fps = vec![
            mk_fp("J1", 6.0, 10.0, vec![mk_pad("1", 2.0, -2.0, 2, "USB_DP"), mk_pad("2", 2.0, 2.0, 3, "USB_DM")]),
            mk_fp("D1", 3.0, 3.0, vec![mk_pad("1", -1.0, 0.0, 2, "USB_DP"), mk_pad("2", 1.0, 0.0, 3, "USB_DM")]),
            mk_fp("U1", 10.0, 10.0, vec![
                mk_pad("1", -4.5, -2.0, 2, "USB_DP"), mk_pad("2", -4.5, 2.0, 3, "USB_DM"),
                mk_pad("3", 4.5, -2.0, 4, "SPI_SCK"), mk_pad("4", 4.5, 2.0, 5, "SPI_MOSI"),
            ]),
            mk_fp("U2", 8.0, 8.0, vec![
                mk_pad("1", -3.5, -2.0, 4, "SPI_SCK"), mk_pad("2", -3.5, 2.0, 5, "SPI_MOSI"),
                mk_pad("3", 3.5, 0.0, 1, "GND"), mk_pad("4", 3.5, 2.0, 1, "GND"),
            ]),
        ];
        let mut nets = HashMap::new();
        for fp in &fps { for p in &fp.pads {
            nets.entry(p.net_id).or_insert(NetDef { id: p.net_id, name: p.net_name.clone(), is_power: false, is_diff_pair: false, net_class: "Default".into() });
        }}
        let model = PcbSemanticModel {
            version: 20240108, generator: "test".into(), board_thickness_mm: 1.6, layers: vec![], nets,
            edge_cuts: vec![EdgePrimitive { kind: "rect".into(), start: Point2D { x: 0.0, y: 0.0 }, end: Point2D { x: 80.0, y: 60.0 }, mid: None, stroke_width: 0.1 }],
            footprints: fps, segments: vec![], vias: vec![], zones: vec![], silk_texts: vec![],
        };
        let bbox = BoundingBox2D { min_x: 0.0, min_y: 0.0, max_x: 80.0, max_y: 60.0 };
        let mut states = vec![
            mk_state(0, FunctionalCluster::EdgeConnector, 4.5, 30.0),
            mk_state(1, FunctionalCluster::EsdProtection, 55.0, 50.0),
            mk_state(2, FunctionalCluster::CoreDigitalMcu, 35.0, 30.0),
            mk_state(3, FunctionalCluster::AnalogSensorRf, 70.0, 12.0),
        ];
        let d_u1_u2_before = (states[2].x - states[3].x).hypot(states[2].y - states[3].y);
        let d_j1_d1_before = (states[0].x - states[1].x).hypot(states[0].y - states[1].y);
        assert!(cluster_connected_big_components(&model, &mut states, &bbox, 1.5, 0.5, 0.5, &[]) > 0);
        let _ = pack_connector_adjacent_components(&model, &mut states, &bbox, 1.5, 0.5, 0.5, &[]);
        let _ = compact_cluster_hpwl(&model, &mut states, &bbox, 1.5, 0.5, 0.5, &[]);
        assert!((states[2].x - states[3].x).hypot(states[2].y - states[3].y) < d_u1_u2_before * 0.5);
        assert!((states[0].x - states[1].x).hypot(states[0].y - states[1].y) < d_j1_d1_before * 0.4);
    }
}

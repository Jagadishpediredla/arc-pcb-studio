//! Unified Button & End-Connector Bank Grouping.
//!
//! 1. Groups repeating `UserButton` switches (SW1..SWn) ordered by electrical node affinity
//!    onto ONE contiguous perimeter edge (with clean SMD passive rescue), falling back cleanly
//!    to affinity-paired 2+2 banks (never isolated random singletons), and pulls each button's
//!    directly attached pull-up/debounce resistors neatly inboard.
//! 2. Groups any remaining repeating identical `EdgeConnector` families onto one wall edge.

use std::collections::{HashMap, HashSet};
use std::time::Instant;

use crate::pcb::geometry::BoundingBox2D;
use crate::pcb::model::{FootprintSemantic, PcbSemanticModel};
use crate::pcb::placement_legalizer::{find_free_slot, is_state_legal, PlacedState};
use crate::pcb::placement_profile::PlacementDensityMode;
use crate::pcb::placement_rules::{
    best_edge_parallel_rotation, compute_flush_edge_axis_coord, courtyard_box_on_layer,
    is_gnd_pour_net, is_low_profile_smd_passive, is_perimeter_component, label_unit_inflated_box, snap, FunctionalCluster,
};

fn is_power_or_gnd_net(name: &str) -> bool {
    if is_gnd_pour_net(name) {
        return true;
    }
    let u = name.trim().to_ascii_uppercase();
    u.is_empty() || u.contains("VCC") || u.contains("VDD") || u.contains("3V3")
        || u.contains("5V") || u.contains("12V") || u.contains("24V")
        || u.contains("VBUS") || u.contains("VIN")
}

fn fp_signal_nets(fp: &FootprintSemantic) -> HashSet<u32> {
    fp.pads.iter().filter(|p| p.net_id > 0 && !is_power_or_gnd_net(&p.net_name)).map(|p| p.net_id).collect()
}

fn state_hpwl(model: &PcbSemanticModel, states: &[PlacedState], si: usize, cand: &PlacedState) -> f64 {
    let my_nets = fp_signal_nets(&model.footprints[cand.fp_idx]);
    if my_nets.is_empty() {
        return 0.0;
    }
    let mut total = 0.0;
    for nid in my_nets {
        let (mut x0, mut x1) = (cand.x, cand.x);
        let (mut y0, mut y1) = (cand.y, cand.y);
        let mut cnt = 1usize;
        for (oi, ost) in states.iter().enumerate() {
            if oi == si || ost.x < -5000.0 {
                continue;
            }
            if model.footprints[ost.fp_idx].pads.iter().any(|p| p.net_id == nid) {
                x0 = x0.min(ost.x); x1 = x1.max(ost.x);
                y0 = y0.min(ost.y); y1 = y1.max(ost.y);
                cnt += 1;
            }
        }
        if cnt >= 2 {
            total += (x1 - x0) + (y1 - y0);
        }
    }
    total
}

fn order_by_electrical_affinity(model: &PcbSemanticModel, states: &[PlacedState], items: &[usize]) -> Vec<usize> {
    if items.len() <= 2 {
        return items.to_vec();
    }
    let mut net_to_fps: HashMap<u32, Vec<usize>> = HashMap::new();
    for (si, st) in states.iter().enumerate() {
        for nid in fp_signal_nets(&model.footprints[st.fp_idx]) {
            net_to_fps.entry(nid).or_default().push(si);
        }
    }
    let mut one_hop: HashMap<usize, HashSet<usize>> = HashMap::new();
    let mut sig_nets: HashMap<usize, HashSet<u32>> = HashMap::new();
    for &si in items {
        let nets = fp_signal_nets(&model.footprints[states[si].fp_idx]);
        let mut nbrs = HashSet::new();
        for &nid in &nets {
            if let Some(fps) = net_to_fps.get(&nid).filter(|v| v.len() <= 8) {
                for &f in fps { if f != si { nbrs.insert(f); } }
            }
        }
        one_hop.insert(si, nbrs);
        sig_nets.insert(si, nets);
    }

    let affinity = |a: usize, b: usize| -> f64 {
        let shared_direct = sig_nets[&a].intersection(&sig_nets[&b]).count() as f64;
        let shared_hop = one_hop[&a].intersection(&one_hop[&b]).count() as f64;
        let dist = (states[a].x - states[b].x).hypot(states[a].y - states[b].y);
        shared_direct * 12.0 + shared_hop * 4.5 + 1.5 / (1.0 + dist * 0.15)
    };

    let mut remaining = items.to_vec();
    remaining.sort_by(|&a, &b| {
        model.footprints[states[a].fp_idx]
            .reference
            .cmp(&model.footprints[states[b].fp_idx].reference)
    });
    let mut ordered = vec![remaining.remove(0)];
    while !remaining.is_empty() {
        let last = *ordered.last().unwrap();
        let best_pos = remaining
            .iter()
            .enumerate()
            .max_by(|(_, &a), (_, &b)| affinity(last, a).total_cmp(&affinity(last, b)))
            .map(|(i, _)| i)
            .unwrap_or(0);
        ordered.push(remaining.remove(best_pos));
    }
    ordered
}

fn edge_usable_span(
    model: &PcbSemanticModel,
    states: &[PlacedState],
    bbox: &BoundingBox2D,
    edge: &str,
    margin: f64,
) -> (f64, f64) {
    let horiz = edge == "top" || edge == "bottom";
    let (mut lo, mut hi) = if horiz {
        (bbox.min_x + margin + 0.6, bbox.max_x - margin - 0.6)
    } else {
        (bbox.min_y + margin + 0.6, bbox.max_y - margin - 0.6)
    };
    for st in states {
        if st.cluster != FunctionalCluster::MechanicalLocked {
            continue;
        }
        let cb = courtyard_box_on_layer(st.x, st.y, st.rot, &st.layer, &model.footprints[st.fp_idx]);
        let near_edge = match edge {
            "top" => cb.min_y <= bbox.min_y + 7.0,
            "bottom" => cb.max_y >= bbox.max_y - 7.0,
            "left" => cb.min_x <= bbox.min_x + 7.0,
            _ => cb.max_x >= bbox.max_x - 7.0,
        };
        if !near_edge {
            continue;
        }
        if horiz {
            if cb.max_x < (bbox.min_x + bbox.max_x) * 0.5 {
                lo = lo.max(cb.max_x + 0.9);
            } else {
                hi = hi.min(cb.min_x - 0.9);
            }
        } else if cb.max_y < (bbox.min_y + bbox.max_y) * 0.5 {
            lo = lo.max(cb.max_y + 0.9);
        } else {
            hi = hi.min(cb.min_y - 0.9);
        }
    }
    (lo, hi)
}

#[allow(clippy::too_many_arguments)]
fn try_seat_line_on_edge(
    model: &PcbSemanticModel,
    states: &[PlacedState],
    group: &[usize],
    edge: &str,
    bbox: &BoundingBox2D,
    margin: f64,
    step: f64,
    gap: f64,
    item_gap: f64,
    max_displace: usize,
    keepouts: &[BoundingBox2D],
    use_flush_connector_rot: bool,
    deadline: Instant,
    budget_ms: u128,
) -> Option<(f64, Vec<(usize, PlacedState)>)> {
    let horizontal = edge == "top" || edge == "bottom";
    let (a_min, a_max) = edge_usable_span(model, states, bbox, edge, margin);
    let mut trial_base = states.to_vec();
    for &si in group {
        trial_base[si].x = -9999.0;
        trial_base[si].y = -9999.0;
    }

    let rot_choices: Vec<f64> = if use_flush_connector_rot {
        vec![best_edge_parallel_rotation(edge, &model.footprints[states[group[0]].fp_idx])]
    } else if horizontal {
        vec![0.0, 90.0]
    } else {
        vec![90.0, 0.0]
    };

    let mut best: Option<(f64, Vec<(usize, PlacedState)>)> = None;
    for (ri, &rot) in rot_choices.iter().enumerate() {
        let mut spans = Vec::with_capacity(group.len());
        let mut max_depth = 0.0_f64;
        for &si in group {
            let cb = courtyard_box_on_layer(0.0, 0.0, rot, &states[si].layer, &model.footprints[states[si].fp_idx]);
            spans.push(if horizontal { cb.width() } else { cb.height() });
            max_depth = max_depth.max(if horizontal { cb.height() } else { cb.width() });
        }
        let total_span = spans.iter().sum::<f64>() + item_gap * ((group.len().saturating_sub(1)) as f64);
        if a_max - a_min < total_span {
            continue;
        }
        let insets: &[f64] = if use_flush_connector_rot { &[0.0] } else { &[0.0, 0.75] };
        for &extra_inset in insets {
            let steps = (((a_max - a_min - total_span) / 3.0).ceil() as usize).clamp(3, 9);
            for k in 0..=steps {
                if deadline.elapsed().as_millis() > budget_ms {
                    return best;
                }
                let start = a_min + (a_max - a_min - total_span) * (k as f64 / steps as f64);
                let mut work = trial_base.clone();
                let mut placed = Vec::with_capacity(group.len());
                let mut displaced: Vec<usize> = Vec::new();
                let mut cursor = start;
                let mut ok = true;

                for (bi, &si) in group.iter().enumerate() {
                    let fp = &model.footprints[states[si].fp_idx];
                    let pos_along = snap(cursor + spans[bi] * 0.5, step);
                    cursor += spans[bi] + item_gap;
                    let mut cand = states[si].clone();
                    cand.rot = rot;
                    let rail = if use_flush_connector_rot {
                        compute_flush_edge_axis_coord(edge, bbox, rot, &cand.layer, fp, cand.cluster, margin)
                    } else {
                        let inset = margin.max(0.85) + max_depth * 0.5 + extra_inset;
                        match edge {
                            "bottom" => snap(bbox.max_y - inset, step),
                            "top" => snap(bbox.min_y + inset, step),
                            "left" => snap(bbox.min_x + inset, step),
                            _ => snap(bbox.max_x - inset, step),
                        }
                    };
                    let cb0 = courtyard_box_on_layer(0.0, 0.0, rot, &cand.layer, fp);
                    let (rcx, rcy) = ((cb0.min_x + cb0.max_x) * 0.5, (cb0.min_y + cb0.max_y) * 0.5);
                    if horizontal {
                        cand.x = snap(pos_along - rcx, step);
                        cand.y = if use_flush_connector_rot { rail } else { snap(rail - rcy, step) };
                    } else {
                        cand.x = if use_flush_connector_rot { rail } else { snap(rail - rcx, step) };
                        cand.y = snap(pos_along - rcy, step);
                    }
                    if is_state_legal(model, &cand, si, &work, bbox, margin, gap, keepouts) {
                        work[si] = cand.clone();
                        placed.push((si, cand));
                    } else {
                        let eff_g = if cand.has_tht || is_perimeter_component(cand.cluster) { gap.max(0.85) } else { gap };
                        let mut blockers = Vec::new();
                        let mut hard = false;
                        for (oi, ost) in work.iter().enumerate() {
                            if oi == si || ost.x < -5000.0 || ost.layer != cand.layer {
                                continue;
                            }
                            let ofp = &model.footprints[ost.fp_idx];
                            let pg = eff_g.max(if ost.has_tht || is_perimeter_component(ost.cluster) { gap.max(0.85) } else { gap });
                            let a_box = label_unit_inflated_box(cand.x, cand.y, cand.rot, &cand.layer, fp, pg);
                            let b_box = label_unit_inflated_box(ost.x, ost.y, ost.rot, &ost.layer, ofp, pg);
                            if a_box.overlap_area(&b_box).2 > 0.005 {
                                if !ost.locked && !ost.edge_locked
                                    && (is_low_profile_smd_passive(ofp)
                                        || matches!(ost.cluster, FunctionalCluster::GeneralPassive | FunctionalCluster::DecouplingBypass | FunctionalCluster::IndicatorLed))
                                { blockers.push(oi); } else { hard = true; break; }
                            }
                        }
                        if hard || blockers.is_empty() || displaced.len() + blockers.len() > max_displace {
                            ok = false;
                            break;
                        }
                        for &blk in &blockers { work[blk].x = -9999.0; work[blk].y = -9999.0; displaced.push(blk); }
                        if is_state_legal(model, &cand, si, &work, bbox, margin, gap, keepouts) {
                            work[si] = cand.clone();
                            placed.push((si, cand));
                        } else {
                            ok = false;
                            break;
                        }
                    }
                }
                if !ok {
                    continue;
                }
                for &di in &displaced {
                    let orig = &states[di];
                    let dfp = &model.footprints[orig.fp_idx];
                    let others: Vec<PlacedState> = work.iter().enumerate().filter(|(k2, s)| *k2 != di && s.x > -5000.0).map(|(_, s)| s.clone()).collect();
                    if let Some((nx, ny)) = find_free_slot(
                        model, dfp, orig.x, orig.y, orig.rot, &orig.layer, orig.has_tht,
                        &others, bbox, margin, gap, step, keepouts,
                    ) {
                        let mut nst = orig.clone(); nst.x = nx; nst.y = ny;
                        work[di] = nst.clone(); placed.push((di, nst));
                    } else {
                        ok = false;
                        break;
                    }
                }
                if !ok {
                    continue;
                }
                let hpwl: f64 = group.iter().map(|&si| state_hpwl(model, &work, si, &work[si])).sum();
                let center_bias = ((start + total_span * 0.5) - (a_min + a_max) * 0.5).abs() * 0.10;
                let score = hpwl * 0.30 + center_bias + (displaced.len() as f64) * 1.4 + (ri as f64) * 0.4 + extra_inset * 0.8;
                if best.as_ref().map_or(true, |(bs, _)| score < *bs) {
                    best = Some((score, placed));
                }
                if displaced.is_empty() && ri == 0 && extra_inset == 0.0 && k >= 2 {
                    break;
                }
            }
        }
    }
    best
}

#[allow(clippy::too_many_arguments)]
fn pull_button_passives_inboard(
    model: &PcbSemanticModel,
    states: &mut [PlacedState],
    btns: &[usize],
    bbox: &BoundingBox2D,
    margin: f64,
    step: f64,
    gap: f64,
    keepouts: &[BoundingBox2D],
) -> usize {
    let cx_b = (bbox.min_x + bbox.max_x) * 0.5;
    let cy_b = (bbox.min_y + bbox.max_y) * 0.5;
    let mut moved = 0usize;
    let mut touched = HashSet::new();

    for &bi in btns {
        let b_nets = fp_signal_nets(&model.footprints[states[bi].fp_idx]);
        if b_nets.is_empty() { continue; }
        let (bx, by) = (states[bi].x, states[bi].y);
        let (dx_in, dy_in) = ((cx_b - bx).signum(), (cy_b - by).signum());
        let horiz_edge = (by - bbox.min_y).abs().min((bbox.max_y - by).abs())
            <= (bx - bbox.min_x).abs().min((bbox.max_x - bx).abs());

        let mut attached = Vec::new();
        for (pi, pst) in states.iter().enumerate() {
            if pst.locked || pst.edge_locked || touched.contains(&pi) || pst.layer != states[bi].layer {
                continue;
            }
            let pfp = &model.footprints[pst.fp_idx];
            if is_low_profile_smd_passive(pfp) && fp_signal_nets(pfp).intersection(&b_nets).next().is_some() {
                attached.push(pi);
            }
        }
        for (idx_a, pi) in attached.into_iter().take(2).enumerate() {
            let cur_dist = (states[pi].x - bx).hypot(states[pi].y - by);
            if cur_dist <= 5.5 {
                touched.insert(pi);
                continue;
            }
            let lateral = if idx_a == 0 { 0.0 } else { 2.2 };
            let (tx, ty) = if horiz_edge {
                (bx + lateral, by + dy_in * 4.4)
            } else {
                (bx + dx_in * 4.4, by + lateral)
            };
            let others: Vec<PlacedState> = states.iter().enumerate().filter(|(k, _)| *k != pi).map(|(_, s)| s.clone()).collect();
            let pfp = &model.footprints[states[pi].fp_idx];
            if let Some((nx, ny)) = find_free_slot(
                model, pfp, tx, ty, states[pi].rot, &states[pi].layer, states[pi].has_tht,
                &others, bbox, margin, gap, step, keepouts,
            ) {
                if (nx - bx).hypot(ny - by) + 1.2 < cur_dist {
                    states[pi].x = nx;
                    states[pi].y = ny;
                    touched.insert(pi);
                    moved += 1;
                }
            }
        }
    }
    moved
}

/// Phase 0B: Unites UserButtons onto ONE perimeter edge (affinity-ordered, up to 16 passive rescues),
/// falling back cleanly to affinity-paired 2+2 banks, and unites any remaining repeated EdgeConnectors.
#[allow(clippy::too_many_arguments)]
pub(crate) fn group_buttons_and_end_connectors(
    model: &PcbSemanticModel,
    states: &mut [PlacedState],
    bbox: &BoundingBox2D,
    margin: f64,
    grid: f64,
    gap: f64,
    keepouts: &[BoundingBox2D],
    density: PlacementDensityMode,
) -> usize {
    let t0 = Instant::now();
    let step = grid.clamp(0.25, 0.5);
    let btn_gap = match density {
        PlacementDensityMode::Compact => (gap + 0.55).max(0.95),
        PlacementDensityMode::Balanced => (gap + 0.90).max(1.30),
        PlacementDensityMode::Relaxed => (gap + 1.40).max(1.85),
    };
    let mut moved = 0usize;

    let raw_btns: Vec<usize> = (0..states.len())
        .filter(|&i| states[i].cluster == FunctionalCluster::UserButton && !states[i].locked && states[i].layer == "F.Cu")
        .collect();
    if raw_btns.len() >= 2 {
        let btns = order_by_electrical_affinity(model, states, &raw_btns);
        let mut best_all: Option<(f64, Vec<(usize, PlacedState)>)> = None;
        for edge in ["bottom", "right", "left", "top"] {
            if let Some((sc, win)) = try_seat_line_on_edge(
                model, states, &btns, edge, bbox, margin, step, gap, btn_gap, 12, keepouts, false, t0, 140,
            ) {
                if best_all.as_ref().map_or(true, |(bs, _)| sc < *bs) {
                    best_all = Some((sc, win));
                }
            }
        }
        if let Some((_, win)) = best_all {
            moved += win.len();
            for (si, st_new) in win {
                states[si] = st_new;
            }
            moved += pull_button_passives_inboard(model, states, &btns, bbox, margin, step, gap, keepouts);
        } else if btns.len() >= 4 {
            let mid = btns.len() / 2;
            let (grp_a, grp_b) = (&btns[..mid], &btns[mid..]);
            let mut seated_a_edge = "";
            let mut best_a: Option<(f64, &str, Vec<(usize, PlacedState)>)> = None;
            for edge in ["bottom", "right", "left", "top"] {
                if let Some((sc, win)) = try_seat_line_on_edge(
                    model, states, grp_a, edge, bbox, margin, step, gap, btn_gap, 10, keepouts, false, t0, 180,
                ) {
                    if best_a.as_ref().map_or(true, |(bs, _, _)| sc < *bs) {
                        best_a = Some((sc, edge, win));
                    }
                }
            }
            if let Some((_, ea, win_a)) = best_a {
                seated_a_edge = ea; moved += win_a.len();
                for (si, st_new) in win_a { states[si] = st_new; }
            }
            let mut best_b: Option<(f64, Vec<(usize, PlacedState)>)> = None;
            for edge in ["right", "left", "top", "bottom"] {
                let same_bonus = if edge == seated_a_edge { -4.0 } else { 0.0 };
                if let Some((sc, win)) = try_seat_line_on_edge(
                    model, states, grp_b, edge, bbox, margin, step, gap, btn_gap, 10, keepouts, false, t0, 180,
                ) {
                    if best_b.as_ref().map_or(true, |(bs, _)| sc + same_bonus < *bs) {
                        best_b = Some((sc + same_bonus, win));
                    }
                }
            }
            if let Some((_, win_b)) = best_b {
                moved += win_b.len();
                for (si, st_new) in win_b { states[si] = st_new; }
            }
            moved += pull_button_passives_inboard(model, states, &btns, bbox, margin, step, gap, keepouts);
        }
    }

    let mut conn_fams: HashMap<String, Vec<usize>> = HashMap::new();
    for (si, st) in states.iter().enumerate() {
        if st.locked || st.cluster != FunctionalCluster::EdgeConnector {
            continue;
        }
        let lib = model.footprints[st.fp_idx].library_link.to_ascii_uppercase();
        if lib.contains("PINHEADER") || lib.contains("PINSOCKET") || lib.contains("HEADER")
            || lib.contains("TERMINALBLOCK") || lib.contains("PHOENIX") || lib.contains("SCREW")
            || lib.contains("USB")
        {
            continue;
        }
        conn_fams.entry(lib).or_default().push(si);
    }
    for (_, fam) in conn_fams {
        if fam.len() < 2 || fam.len() > 8 {
            continue;
        }
        let ordered = order_by_electrical_affinity(model, states, &fam);
        let mut best_c: Option<(f64, Vec<(usize, PlacedState)>)> = None;
        for edge in ["bottom", "right", "left", "top"] {
            if let Some((sc, win)) = try_seat_line_on_edge(
                model, states, &ordered, edge, bbox, margin, step, gap, btn_gap, 10, keepouts, true, t0, 220,
            ) {
                if best_c.as_ref().map_or(true, |(bs, _)| sc < *bs) {
                    best_c = Some((sc, win));
                }
            }
        }
        if let Some((_, win)) = best_c {
            moved += win.len();
            for (si, st_new) in win {
                states[si] = st_new;
            }
        }
    }
    moved
}

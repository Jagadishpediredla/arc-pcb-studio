//! 2D Empty-Pocket Filling Migration: Coupled Mini-Island (IC + Passives) &
//! Outer-Frontier Width/Height Reduction Relocation.

use crate::pcb::geometry::BoundingBox2D;
use crate::pcb::model::{PcbSemanticModel, Point2D};
use crate::pcb::placement_legalizer::{is_state_legal, PlacedState};
use crate::pcb::placement_pocket_grid::{
    component_anchor_and_hpwl, detect_pockets_on_grid, interior_envelope_excluding,
    is_global_rail_net, is_movable_interior, nearest_neighbor_dist, origin_for_courtyard_center,
    state_fcu_boxes, GridPocket,
};
use crate::pcb::placement_rules::{
    courtyard_box, is_decoupling_bypass_capacitor, is_gnd_pour_net, is_power_rail_net,
    normalize_cardinal, rotated_courtyard_center, snap, FunctionalCluster,
};
use std::collections::HashSet;
use std::time::Instant;

fn collect_coupled_island(
    model: &PcbSemanticModel,
    states: &[PlacedState],
    root_si: usize,
) -> Vec<usize> {
    let rfp = &model.footprints[states[root_si].fp_idx];
    let rc = rotated_courtyard_center(states[root_si].x, states[root_si].y, states[root_si].rot, rfp);
    let root_nets: HashSet<u32> = rfp
        .pads
        .iter()
        .filter(|p| p.net_id > 0 && !is_global_rail_net(&p.net_name))
        .map(|p| p.net_id)
        .collect();
    let root_pwr_nets: HashSet<u32> = rfp
        .pads
        .iter()
        .filter(|p| p.net_id > 0 && !is_gnd_pour_net(&p.net_name) && is_power_rail_net(&p.net_name))
        .map(|p| p.net_id)
        .collect();
    if root_nets.is_empty() && root_pwr_nets.is_empty() { return vec![root_si]; }
    let mut sat: Vec<(usize, f64)> = Vec::new();
    for (oi, ost) in states.iter().enumerate() {
        if oi == root_si || !is_movable_interior(ost) || ost.layer != states[root_si].layer { continue; }
        let ofp = &model.footprints[ost.fp_idx];
        if ofp.pads.len() > 4 { continue; }
        let oc = rotated_courtyard_center(ost.x, ost.y, ost.rot, ofp);
        let d = rc.dist(oc);
        let shared_sig = d <= 9.5 && ofp.pads.iter().any(|p| root_nets.contains(&p.net_id));
        let shared_decap = d <= 5.2
            && is_decoupling_bypass_capacitor(ofp, ost.cluster)
            && ofp.pads.iter().any(|p| root_pwr_nets.contains(&p.net_id));
        if shared_sig || shared_decap { sat.push((oi, d)); }
    }
    sat.sort_by(|a, b| a.1.total_cmp(&b.1));
    sat.truncate(3);
    let mut out = Vec::with_capacity(1 + sat.len());
    out.push(root_si);
    for (oi, _) in sat { out.push(oi); }
    out
}

#[allow(clippy::too_many_arguments)]
fn migrate_coupled_islands(
    model: &PcbSemanticModel,
    states: &mut [PlacedState],
    large_pockets: &[GridPocket],
    bbox: &BoundingBox2D,
    margin: f64,
    step: f64,
    gap: f64,
    keepouts: &[BoundingBox2D],
    core_pt: Point2D,
    t0: Instant,
) -> usize {
    let mut roots: Vec<(usize, f64)> = (0..states.len())
        .filter(|&i| {
            let pc = model.footprints[states[i].fp_idx].pads.len();
            is_movable_interior(&states[i]) && (3..=16).contains(&pc)
        })
        .map(|i| {
            let cb = courtyard_box(states[i].x, states[i].y, states[i].rot, &model.footprints[states[i].fp_idx]);
            let sc = 1.55 * (cb.max_x - bbox.min_x) / bbox.width().max(1.0)
                + 1.15 * (cb.max_y - bbox.min_y) / bbox.height().max(1.0);
            (i, sc)
        })
        .collect();
    roots.sort_by(|a, b| b.1.total_cmp(&a.1));
    roots.truncate(16);

    let mut moved = 0usize;
    let mut used: HashSet<usize> = HashSet::new();
    for (root_si, _) in roots {
        if t0.elapsed().as_millis() > 140 { break; }
        if used.contains(&root_si) { continue; }
        let members: Vec<usize> = collect_coupled_island(model, states, root_si)
            .into_iter()
            .filter(|m| !used.contains(m))
            .collect();
        if members.len() < 2 { continue; }
        let mset: HashSet<usize> = members.iter().copied().collect();

        let (mut ix0, mut iy0, mut ix1, mut iy1) = (f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY);
        for &mi in &members {
            let cb = courtyard_box(states[mi].x, states[mi].y, states[mi].rot, &model.footprints[states[mi].fp_idx]);
            ix0 = ix0.min(cb.min_x); iy0 = iy0.min(cb.min_y);
            ix1 = ix1.max(cb.max_x); iy1 = iy1.max(cb.max_y);
        }
        let (iw, ih) = (ix1 - ix0, iy1 - iy0);
        let ic = Point2D { x: (ix0 + ix1) * 0.5, y: (iy0 + iy1) * 0.5 };
        let env_wo = interior_envelope_excluding(model, states, &mset);
        let env_now = interior_envelope_excluding(model, states, &HashSet::new());
        let cur_hpwl: f64 = members
            .iter()
            .map(|&mi| component_anchor_and_hpwl(model, states, mi, &states[mi], Some(&mset), core_pt).2)
            .sum();
        let (root_anchor, _, _) = component_anchor_and_hpwl(model, states, root_si, &states[root_si], Some(&mset), core_pt);

        let eval_island = |trial: &[PlacedState], dx: f64, dy: f64| -> (f64, f64, f64) {
            let n_hpwl: f64 = members
                .iter()
                .map(|&mi| component_anchor_and_hpwl(model, trial, mi, &trial[mi], Some(&mset), core_pt).2)
                .sum();
            let mut span_gain = 0.0_f64;
            let env_term = if let (Some(ew), Some(en)) = (env_wo, env_now) {
                let nw = ew.max_x.max(ix1 + dx) - ew.min_x.min(ix0 + dx);
                let nh = ew.max_y.max(iy1 + dy) - ew.min_y.min(iy0 + dy);
                span_gain = (en.width() - nw).max(en.height() - nh);
                (nw - ew.width()).max(0.0) * 3.0
                    + (nh - ew.height()).max(0.0) * 2.0
                    + (nw * nh - ew.width() * ew.height()).max(0.0) * 0.18
            } else { 0.0 };
            let bias = (ic.x + dx - bbox.min_x) * 0.22 + (ic.y + dy - bbox.min_y) * 0.16;
            (n_hpwl * 0.72 + env_term + bias, n_hpwl, span_gain)
        };
        let (cur_score, _, _) = eval_island(states, 0.0, 0.0);
        let mut best_shift: Option<(f64, f64, f64)> = None;

        for pocket in large_pockets {
            let pr = pocket.rect;
            if pr.width() + 0.6 < iw || pr.height() + 0.6 < ih { continue; }
            let lo_x = pr.min_x + iw * 0.5;
            let hi_x = (pr.max_x - iw * 0.5).max(lo_x);
            let lo_y = pr.min_y + ih * 0.5;
            let hi_y = (pr.max_y - ih * 0.5).max(lo_y);
            for (tx, ty) in [
                (root_anchor.x.clamp(lo_x, hi_x), root_anchor.y.clamp(lo_y, hi_y)),
                (lo_x, lo_y),
                (lo_x, pocket.center.y.clamp(lo_y, hi_y)),
                (pocket.center.x.clamp(lo_x, hi_x), pocket.center.y.clamp(lo_y, hi_y)),
            ] {
                let (dx, dy) = (snap(tx - ic.x, step), snap(ty - ic.y, step));
                if dx.abs() + dy.abs() < 1.2 { continue; }
                let mut trial = states.to_vec();
                for &mi in &members {
                    trial[mi].x = snap(trial[mi].x + dx, step);
                    trial[mi].y = snap(trial[mi].y + dy, step);
                }
                if !members.iter().all(|&mi| is_state_legal(model, &trial[mi], mi, &trial, bbox, margin, gap, keepouts)) {
                    continue;
                }
                let (sc, n_hpwl, span_gain) = eval_island(&trial, dx, dy);
                let max_add = if span_gain >= 1.5 { 1.8 * members.len() as f64 } else { 0.6 * members.len() as f64 };
                if n_hpwl <= cur_hpwl + max_add && sc + 0.50 < cur_score && best_shift.map_or(true, |(bs, _, _)| sc < bs) {
                    best_shift = Some((sc, dx, dy));
                }
            }
        }
        if let Some((_, dx, dy)) = best_shift {
            for &mi in &members {
                states[mi].x = snap(states[mi].x + dx, step);
                states[mi].y = snap(states[mi].y + dy, step);
                used.insert(mi);
            }
            moved += members.len();
        }
    }
    moved
}

/// Migrates outer-frontier mini-islands (IC + directly attached passives) and individual
/// electrically suitable components into detected 2D empty pockets to collapse dead zones
/// and shrink overall board width & height.
#[allow(clippy::too_many_arguments)]
pub(crate) fn fill_empty_pockets_for_width_reduction(
    model: &PcbSemanticModel,
    states: &mut [PlacedState],
    bbox: &BoundingBox2D,
    margin: f64,
    grid: f64,
    gap: f64,
    keepouts: &[BoundingBox2D],
) -> usize {
    let step = grid.clamp(0.25, 0.5);
    let core_pt = Point2D { x: bbox.min_x + bbox.width() * 0.36, y: bbox.min_y + bbox.height() * 0.34 };
    let t0 = Instant::now();
    let mut total_moved = 0usize;

    for _sweep in 0..2 {
        if t0.elapsed().as_millis() > 260 { break; }
        let mut sweep_moved = 0usize;
        let boxes_a = state_fcu_boxes(model, states);
        let (pockets_a, _) = detect_pockets_on_grid(&boxes_a, bbox, margin, gap, keepouts);
        let mut large_pockets: Vec<GridPocket> = pockets_a.into_iter().filter(|p| p.area_mm2 >= 22.0).collect();
        large_pockets.truncate(6);
        if !large_pockets.is_empty() && t0.elapsed().as_millis() <= 140 {
            let im = migrate_coupled_islands(model, states, &large_pockets, bbox, margin, step, gap, keepouts, core_pt, t0);
            sweep_moved += im;
            total_moved += im;
        }

        let boxes_b = state_fcu_boxes(model, states);
        let (mut pockets_b, _) = detect_pockets_on_grid(&boxes_b, bbox, margin, gap, keepouts);
        pockets_b.truncate(8);
        if pockets_b.is_empty() {
            if sweep_moved == 0 { break; }
            continue;
        }

        let mut order: Vec<(usize, f64)> = (0..states.len())
            .filter(|&i| {
                is_movable_interior(&states[i])
                    && !is_decoupling_bypass_capacitor(&model.footprints[states[i].fp_idx], states[i].cluster)
                    && states[i].cluster != FunctionalCluster::IndicatorLed
            })
            .map(|i| {
                let fp = &model.footprints[states[i].fp_idx];
                let cb = courtyard_box(states[i].x, states[i].y, states[i].rot, fp);
                let iso = nearest_neighbor_dist(model, states, i, &states[i]);
                let wp = (cb.max_x - bbox.min_x) / bbox.width().max(1.0);
                let hp = (cb.max_y - bbox.min_y) / bbox.height().max(1.0);
                (i, wp * 5.2 + hp * 3.8 + iso * 1.45)
            })
            .collect();
        order.sort_by(|a, b| b.1.total_cmp(&a.1));
        order.truncate(36);

        for (si, _) in order {
            if t0.elapsed().as_millis() > 260 { break; }
            let fp = &model.footprints[states[si].fp_idx];
            if states[si].cluster == FunctionalCluster::CoreDigitalMcu && fp.pads.len() >= 20 { continue; }
            let skip_one: HashSet<usize> = std::iter::once(si).collect();
            let env_wo = interior_envelope_excluding(model, states, &skip_one);
            let env_now = interior_envelope_excluding(model, states, &HashSet::new());
            let (anchor_pt, sw, cur_hpwl) = component_anchor_and_hpwl(model, states, si, &states[si], None, core_pt);
            let pref = if sw > 0.05 { anchor_pt } else { core_pt };

            let eval_single = |cand: &PlacedState| -> (f64, f64, f64) {
                let (_, _, hpwl) = component_anchor_and_hpwl(model, states, si, cand, None, core_pt);
                let cb = courtyard_box(cand.x, cand.y, cand.rot, fp);
                let mut span_gain = 0.0_f64;
                let env_term = if let (Some(ew), Some(en)) = (env_wo, env_now) {
                    let nw = ew.max_x.max(cb.max_x) - ew.min_x.min(cb.min_x);
                    let nh = ew.max_y.max(cb.max_y) - ew.min_y.min(cb.min_y);
                    span_gain = (en.width() - nw).max(en.height() - nh);
                    (nw - ew.width()).max(0.0) * 3.2
                        + (nh - ew.height()).max(0.0) * 2.2
                        + (nw * nh - ew.width() * ew.height()).max(0.0) * 0.22
                } else { 0.0 };
                let iso = nearest_neighbor_dist(model, states, si, cand);
                let c = rotated_courtyard_center(cand.x, cand.y, cand.rot, fp);
                let bias = (c.x - bbox.min_x) * 0.16 + (c.y - bbox.min_y) * 0.12;
                (hpwl * 0.72 + env_term + iso * 0.65 + bias, hpwl, span_gain)
            };

            let (cur_cost, _, _) = eval_single(&states[si]);
            let two_rot = [states[si].rot, normalize_cardinal(states[si].rot + 90.0)];
            let rots: &[f64] = if states[si].rot_locked { &[states[si].rot] } else if fp.pads.len() <= 2 { &two_rot } else { &[0.0, 90.0, 180.0, 270.0] };
            let mut best: Option<(f64, PlacedState)> = None;

            for pocket in &pockets_b {
                let pr = pocket.rect;
                for &r in rots {
                    let nr = normalize_cardinal(r);
                    let probe = courtyard_box(0.0, 0.0, nr, fp);
                    let (pw, ph) = (probe.width(), probe.height());
                    if pw > pr.width() + 0.9 || ph > pr.height() + 0.9 { continue; }
                    let lo_x = pr.min_x + pw * 0.5;
                    let hi_x = (pr.max_x - pw * 0.5).max(lo_x);
                    let lo_y = pr.min_y + ph * 0.5;
                    let hi_y = (pr.max_y - ph * 0.5).max(lo_y);
                    for (tx, ty) in [
                        (pref.x.clamp(lo_x, hi_x), pref.y.clamp(lo_y, hi_y)),
                        (lo_x, lo_y),
                        (pocket.center.x.clamp(lo_x, hi_x), pocket.center.y.clamp(lo_y, hi_y)),
                    ] {
                        let (ox, oy) = origin_for_courtyard_center(tx, ty, nr, fp);
                        let mut cand = states[si].clone();
                        cand.x = snap(ox, step);
                        cand.y = snap(oy, step);
                        cand.rot = nr;
                        let (sc, cand_hpwl, span_gain) = eval_single(&cand);
                        let max_add = if span_gain >= 1.5 { 1.2 } else { 0.35 };
                        if cand_hpwl > cur_hpwl + max_add
                            || sc + 0.35 >= cur_cost
                            || best.as_ref().map_or(false, |(bs, _)| sc >= *bs)
                        {
                            continue;
                        }
                        if !is_state_legal(model, &cand, si, states, bbox, margin, gap, keepouts) { continue; }
                        best = Some((sc, cand));
                    }
                }
            }
            if let Some((_, win)) = best {
                states[si] = win;
                sweep_moved += 1;
                total_moved += 1;
            }
        }
        if sweep_moved == 0 { break; }
    }
    total_moved
}

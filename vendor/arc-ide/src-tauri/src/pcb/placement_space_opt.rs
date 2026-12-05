//! Multi-Round Spatial Back-Propagation: 2D Empty-Pocket Detection, Outlier Relocation,
//! Density-Aware Inter-Component Gap Compaction & Tight Envelope Board Sizing.

use crate::pcb::geometry::{BoardGeometryEngine, BoundingBox2D};
use crate::pcb::model::{FootprintSemantic, PcbSemanticModel, Point2D};
use crate::pcb::placement_legalizer::{is_state_legal, PlacedState};
use crate::pcb::placement_bank_align::{align_passive_banks_post_compaction, compute_louvain_communities};
use crate::pcb::placement_profile::PlacementDensityMode;
use crate::pcb::placement_rules::{
    body_box, classify_footprint, courtyard_box, infer_perimeter_edge,
    is_decoupling_bypass_capacitor, is_perimeter_component, is_power_rail_net, normalize_cardinal,
    rotated_courtyard_center, snap, FunctionalCluster,
};
use std::collections::{HashMap, HashSet, VecDeque};

#[derive(Debug, Clone, Copy)]
pub(crate) struct EmptyPocket {
    pub rect: BoundingBox2D,
    pub area_mm2: f64,
    pub center: Point2D,
}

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

fn is_movable_interior(st: &PlacedState) -> bool {
    !st.locked
        && !st.edge_locked
        && !is_perimeter_component(st.cluster)
        && st.cluster != FunctionalCluster::MechanicalLocked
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

fn is_decap_or_led_protected(fp: &FootprintSemantic, st: &PlacedState) -> bool {
    is_decoupling_bypass_capacitor(fp, st.cluster)
        || st.cluster == FunctionalCluster::IndicatorLed
}

fn connected_anchor_and_hpwl(
    model: &PcbSemanticModel,
    states: &[PlacedState],
    net_index: &NetPadIndex,
    self_si: usize,
    cand: &PlacedState,
    exclude: Option<&HashSet<usize>>,
    fallback: Point2D,
) -> (Point2D, f64, f64) {
    let fp = &model.footprints[cand.fp_idx];
    let (mut sx, mut sy, mut sw, mut hpwl) = (0.0, 0.0, 0.0, 0.0);
    for (pi, p) in fp.pads.iter().enumerate() {
        if p.net_id == 0 || is_global_rail_net(&p.net_name) { continue; }
        let Some(peers) = net_index.get(&p.net_id) else { continue };
        let w = if is_power_rail_net(&p.net_name) { 0.70 } else { 1.40 };
        let my_wp = world_pad(fp, cand, pi);
        let mut best_d = f64::INFINITY;
        for &(oi, opi) in peers {
            if oi == self_si || exclude.map_or(false, |ex| ex.contains(&oi)) { continue; }
            let ost = &states[oi];
            let ofp = &model.footprints[ost.fp_idx];
            let mult = if is_perimeter_component(ost.cluster)
                || matches!(ost.cluster, FunctionalCluster::RfWirelessModule | FunctionalCluster::CoreDigitalMcu)
            { 1.55 } else { 1.0 };
            let owp = world_pad(ofp, ost, opi);
            let d = (my_wp.x - owp.x).abs() + (my_wp.y - owp.y).abs();
            if d < best_d { best_d = d; }
            let ew = w * mult;
            sx += owp.x * ew;
            sy += owp.y * ew;
            sw += ew;
        }
        if best_d.is_finite() { hpwl += best_d * w; }
    }
    let anchor = if sw > 0.05 { Point2D { x: sx / sw, y: sy / sw } } else { fallback };
    (anchor, sw, hpwl)
}

fn nearest_neighbor_gap(
    model: &PcbSemanticModel,
    states: &[PlacedState],
    self_si: usize,
    cand: &PlacedState,
) -> f64 {
    let cb = courtyard_box(cand.x, cand.y, cand.rot, &model.footprints[cand.fp_idx]);
    let mut min_d = f64::INFINITY;
    for (oi, ost) in states.iter().enumerate() {
        if oi == self_si || ost.layer != cand.layer || ost.cluster == FunctionalCluster::MechanicalLocked {
            continue;
        }
        let ob = courtyard_box(ost.x, ost.y, ost.rot, &model.footprints[ost.fp_idx]);
        let dx = (cb.min_x - ob.max_x).max(ob.min_x - cb.max_x).max(0.0);
        let dy = (cb.min_y - ob.max_y).max(ob.min_y - cb.max_y).max(0.0);
        min_d = min_d.min(dx.hypot(dy));
    }
    if min_d.is_finite() { min_d } else { 0.0 }
}

fn interior_envelope_without(
    model: &PcbSemanticModel,
    states: &[PlacedState],
    skip_si: usize,
) -> Option<BoundingBox2D> {
    let (mut x0, mut y0, mut x1, mut y1) = (f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY);
    for (i, st) in states.iter().enumerate() {
        if i == skip_si || st.cluster == FunctionalCluster::MechanicalLocked { continue; }
        let fp = &model.footprints[st.fp_idx];
        let b = if st.cluster == FunctionalCluster::RfWirelessModule {
            body_box(st.x, st.y, st.rot, fp)
        } else {
            courtyard_box(st.x, st.y, st.rot, fp)
        };
        x0 = x0.min(b.min_x); y0 = y0.min(b.min_y); x1 = x1.max(b.max_x); y1 = y1.max(b.max_y);
    }
    if x0.is_finite() && x1 > x0 && y1 > y0 {
        Some(BoundingBox2D { min_x: x0, min_y: y0, max_x: x1, max_y: y1 })
    } else {
        None
    }
}

/// Scans the `F.Cu` occupancy grid (0.75mm cells) and extracts ranked maximal inscribed empty pockets.
pub(crate) fn detect_empty_pockets(
    model: &PcbSemanticModel,
    states: &[PlacedState],
    bbox: &BoundingBox2D,
    margin: f64,
    gap: f64,
    keepouts: &[BoundingBox2D],
) -> Vec<EmptyPocket> {
    let cell = 0.75_f64;
    let inner = BoundingBox2D {
        min_x: bbox.min_x + margin.max(0.8),
        min_y: bbox.min_y + margin.max(0.8),
        max_x: bbox.max_x - margin.max(0.8),
        max_y: bbox.max_y - margin.max(0.8),
    };
    if inner.width() < 4.0 || inner.height() < 4.0 { return Vec::new(); }
    let cols = ((inner.width() / cell).floor() as usize).clamp(4, 160);
    let rows = ((inner.height() / cell).floor() as usize).clamp(4, 160);
    let mut occ = vec![false; cols * rows];

    let mut mark_box = |b: BoundingBox2D, pad: f64| {
        let c0 = (((b.min_x - pad - inner.min_x) / cell).floor() as isize).clamp(0, (cols - 1) as isize) as usize;
        let c1 = (((b.max_x + pad - inner.min_x) / cell).ceil() as isize).clamp(0, cols as isize) as usize;
        let r0 = (((b.min_y - pad - inner.min_y) / cell).floor() as isize).clamp(0, (rows - 1) as isize) as usize;
        let r1 = (((b.max_y + pad - inner.min_y) / cell).ceil() as isize).clamp(0, rows as isize) as usize;
        for r in r0..r1 {
            for c in c0..c1 { occ[r * cols + c] = true; }
        }
    };

    for st in states {
        if st.layer != "F.Cu" && !st.has_tht { continue; }
        let fp = &model.footprints[st.fp_idx];
        for sb in fp.world_sub_courtyard_boxes_on_layer(st.x, st.y, st.rot, &st.layer) {
            mark_box(sb, gap * 0.45);
        }
    }
    for k in keepouts { mark_box(*k, 0.25); }

    let mut visited = vec![false; cols * rows];
    let mut pockets = Vec::new();
    for r in 0..rows {
        for c in 0..cols {
            let idx = r * cols + c;
            if occ[idx] || visited[idx] { continue; }
            let mut q = VecDeque::new();
            let mut comp_cells = Vec::new();
            visited[idx] = true;
            q.push_back((r, c));
            while let Some((cr, cc)) = q.pop_front() {
                comp_cells.push((cr, cc));
                for (dr, dc) in [(-1isize, 0), (1, 0), (0, -1), (0, 1)] {
                    let (nr, nc) = (cr as isize + dr, cc as isize + dc);
                    if nr >= 0 && nr < rows as isize && nc >= 0 && nc < cols as isize {
                        let (ur, uc) = (nr as usize, nc as usize);
                        let ni = ur * cols + uc;
                        if !occ[ni] && !visited[ni] {
                            visited[ni] = true;
                            q.push_back((ur, uc));
                        }
                    }
                }
            }
            if (comp_cells.len() as f64) * cell * cell < 12.0 { continue; }

            let (mut rmin, mut rmax, mut cmin, mut cmax) = (rows, 0usize, cols, 0usize);
            for &(cr, cc) in &comp_cells {
                rmin = rmin.min(cr); rmax = rmax.max(cr); cmin = cmin.min(cc); cmax = cmax.max(cc);
            }
            let (lw, lh) = (cmax - cmin + 1, rmax - rmin + 1);
            let mut in_comp = vec![false; lw * lh];
            for &(cr, cc) in &comp_cells { in_comp[(cr - rmin) * lw + (cc - cmin)] = true; }
            let mut heights = vec![0usize; lw];
            let mut best = (0usize, 0usize, 0usize, 0usize, 0usize);
            for lr in 0..lh {
                for lc in 0..lw {
                    heights[lc] = if in_comp[lr * lw + lc] { heights[lc] + 1 } else { 0 };
                }
                let mut stack: Vec<(usize, usize)> = Vec::new();
                for lc in 0..=lw {
                    let h = if lc < lw { heights[lc] } else { 0 };
                    let mut start = lc;
                    while let Some(&(sc, sh)) = stack.last() {
                        if sh <= h { break; }
                        stack.pop();
                        let area = sh * (lc - sc);
                        if area > best.0 { best = (area, lr + 1 - sh, sc, lr, lc - 1); }
                        start = sc;
                    }
                    stack.push((start, h));
                }
            }
            if best.0 == 0 { continue; }
            let rect = BoundingBox2D {
                min_x: inner.min_x + ((cmin + best.2) as f64) * cell,
                min_y: inner.min_y + ((rmin + best.1) as f64) * cell,
                max_x: inner.min_x + ((cmin + best.4 + 1) as f64) * cell,
                max_y: inner.min_y + ((rmin + best.3 + 1) as f64) * cell,
            };
            let area_mm2 = rect.width() * rect.height();
            if area_mm2 >= 10.0 && rect.width() >= 2.2 && rect.height() >= 2.2 {
                pockets.push(EmptyPocket {
                    rect,
                    area_mm2,
                    center: Point2D { x: (rect.min_x + rect.max_x) * 0.5, y: (rect.min_y + rect.max_y) * 0.5 },
                });
            }
        }
    }
    pockets.sort_by(|a, b| b.area_mm2.total_cmp(&a.area_mm2));
    pockets.truncate(14);
    pockets
}

/// Relocates outlying / isolated interior components into detected empty pockets across 4 cardinal rotations.
#[allow(clippy::too_many_arguments)]
pub(crate) fn relocate_outliers_into_empty_pockets(
    model: &PcbSemanticModel,
    states: &mut [PlacedState],
    bbox: &BoundingBox2D,
    margin: f64,
    grid: f64,
    gap: f64,
    keepouts: &[BoundingBox2D],
) -> usize {
    let step = grid.clamp(0.25, 0.5);
    let board_core = Point2D { x: bbox.min_x + bbox.width() * 0.42, y: bbox.min_y + bbox.height() * 0.36 };
    let mut moved = 0usize;
    let net_index = build_net_pad_index(model, states);
    let t_reloc = std::time::Instant::now();
    let reloc_budget = std::time::Duration::from_millis(450);
    for _round in 0..2 {
        if t_reloc.elapsed() >= reloc_budget { break; }
        let pockets = detect_empty_pockets(model, states, bbox, margin, gap, keepouts);
        if pockets.is_empty() { break; }
        let mut order: Vec<(usize, f64)> = (0..states.len())
            .filter(|&i| {
                is_movable_interior(&states[i])
                    && !is_decap_or_led_protected(&model.footprints[states[i].fp_idx], &states[i])
            })
            .map(|i| {
                let fp = &model.footprints[states[i].fp_idx];
                let cb = courtyard_box(states[i].x, states[i].y, states[i].rot, fp);
                let iso = nearest_neighbor_gap(model, states, i, &states[i]);
                let outer = (cb.max_y - bbox.min_y) / bbox.height().max(1.0)
                    + 0.75 * (cb.max_x - bbox.min_x) / bbox.width().max(1.0);
                (i, outer * 4.0 + iso * 1.4)
            })
            .collect();
        order.sort_by(|a, b| b.1.total_cmp(&a.1));

        let mut round_moved = 0usize;
        for (si, _) in order {
            if t_reloc.elapsed() >= reloc_budget { break; }
            let fp = &model.footprints[states[si].fp_idx];
            if states[si].cluster == FunctionalCluster::CoreDigitalMcu && fp.pads.len() >= 16 { continue; }
            let env_wo = interior_envelope_without(model, states, si);
            let eval_cost = |cand: &PlacedState| -> (f64, f64) {
                let (_, _, hpwl) = connected_anchor_and_hpwl(model, states, &net_index, si, cand, None, board_core);
                let cb = courtyard_box(cand.x, cand.y, cand.rot, fp);
                let env_term = if let Some(ew) = env_wo {
                    let nx0 = ew.min_x.min(cb.min_x);
                    let ny0 = ew.min_y.min(cb.min_y);
                    let nx1 = ew.max_x.max(cb.max_x);
                    let ny1 = ew.max_y.max(cb.max_y);
                    ((nx1 - nx0) * (ny1 - ny0) - ew.width() * ew.height()).max(0.0) * 0.08
                } else { 0.0 };
                let iso = nearest_neighbor_gap(model, states, si, cand);
                let c = rotated_courtyard_center(cand.x, cand.y, cand.rot, fp);
                let bias = (c.y - bbox.min_y) * 0.14 + (c.x - bbox.min_x) * 0.07;
                (hpwl * 0.85 + env_term + iso * 0.65 + bias, hpwl)
            };
            let (cur_cost, cur_hpwl) = eval_cost(&states[si]);
            let rots: &[f64] = if states[si].rot_locked { &[states[si].rot] } else { &[0.0, 90.0, 180.0, 270.0] };
            let (anchor_pt, sw, _) = connected_anchor_and_hpwl(model, states, &net_index, si, &states[si], None, board_core);
            let pref = if sw > 0.05 { anchor_pt } else { board_core };
            let mut best: Option<(f64, PlacedState)> = None;
            for pocket in pockets.iter().take(6) {
                let pr = pocket.rect;
                let cx = pref.x.clamp(pr.min_x + 0.8, (pr.max_x - 0.8).max(pr.min_x + 0.8));
                let cy = pref.y.clamp(pr.min_y + 0.8, (pr.max_y - 0.8).max(pr.min_y + 0.8));
                for (sx, sy) in [
                    (cx, cy),
                    (pocket.center.x, pocket.center.y),
                    (pr.min_x + pr.width() * 0.30, pr.min_y + pr.height() * 0.30),
                ] {
                    let (gx, gy) = (snap(sx, step), snap(sy, step));
                    for &r in rots {
                        let mut cand = states[si].clone();
                        cand.x = gx; cand.y = gy; cand.rot = normalize_cardinal(r);
                        let (sc, cand_hpwl) = eval_cost(&cand);
                        if cand_hpwl > cur_hpwl + 0.60 || sc + 0.45 >= cur_cost || best.as_ref().map_or(false, |(bs, _)| sc >= *bs) {
                            continue;
                        }
                        if !is_state_legal(model, &cand, si, states, bbox, margin, gap, keepouts) { continue; }
                        best = Some((sc, cand));
                    }
                }
            }
            if let Some((_, win)) = best {
                states[si] = win;
                moved += 1;
                round_moved += 1;
            }
        }
        if round_moved == 0 { break; }
    }
    moved
}

#[allow(clippy::too_many_arguments)]
fn bisect_slide_single(
    model: &PcbSemanticModel,
    states: &mut [PlacedState],
    net_index: &NetPadIndex,
    core_pt: Point2D,
    max_hpwl: Option<f64>,
    si: usize,
    vx: f64,
    vy: f64,
    bbox: &BoundingBox2D,
    margin: f64,
    step: f64,
    effective_gap: f64,
    keepouts: &[BoundingBox2D],
) -> bool {
    if vx.hypot(vy) < step * 0.9 { return false; }
    let mut best_cand: Option<PlacedState> = None;
    let (mut lo, mut hi) = (0.0_f64, 1.0_f64);
    for iter in 0..7 {
        let t = if iter == 0 { 1.0 } else { 0.5 * (lo + hi) };
        let nx = snap(states[si].x + vx * t, step);
        let ny = snap(states[si].y + vy * t, step);
        if (nx - states[si].x).abs() < 0.05 && (ny - states[si].y).abs() < 0.05 {
            if iter == 0 { return false; }
            break;
        }
        let mut cand = states[si].clone();
        cand.x = nx; cand.y = ny;
        let hpwl_ok = match max_hpwl {
            Some(lim) => connected_anchor_and_hpwl(model, states, net_index, si, &cand, None, core_pt).2 <= lim,
            None => true,
        };
        if hpwl_ok && is_state_legal(model, &cand, si, states, bbox, margin, effective_gap, keepouts) {
            best_cand = Some(cand);
            if iter == 0 { break; }
            lo = t;
        } else {
            hi = t;
        }
    }
    if let Some(win) = best_cand { states[si] = win; true } else { false }
}

/// Eliminates excessive dead inter-component spacing via density-calibrated 2D Directional Bisection
/// while preserving clean escape-channel halos around multi-pin / 4-sided ICs.
#[allow(clippy::too_many_arguments)]
pub(crate) fn compact_inter_component_gaps(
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
    let (passive_halo, ic_halo, qfp_halo, max_passes) = match density {
        PlacementDensityMode::Compact => (0.08, 0.20, 0.55, 3usize),
        PlacementDensityMode::Balanced => (0.24, 0.42, 0.90, 2usize),
        PlacementDensityMode::Relaxed => (0.68, 1.05, 1.55, 1usize),
    };
    let channel_for = |fp: &FootprintSemantic| -> f64 {
        if fp.pads.len() >= 16 { gap + qfp_halo }
        else if fp.pads.len() > 2 { gap + ic_halo }
        else { gap + passive_halo }
    };

    let (mut ax_sum, mut ay_sum, mut aw_sum) = (0.0, 0.0, 0.0);
    for st in states.iter() {
        let w = match st.cluster {
            FunctionalCluster::CoreDigitalMcu => 3.5,
            FunctionalCluster::RfWirelessModule => 1.2,
            FunctionalCluster::EdgeConnector => 1.4,
            FunctionalCluster::PowerRegulation => 1.8,
            _ => 0.4,
        };
        let c = rotated_courtyard_center(st.x, st.y, st.rot, &model.footprints[st.fp_idx]);
        ax_sum += c.x * w; ay_sum += c.y * w; aw_sum += w;
    }
    let geo_center = Point2D { x: bbox.min_x + bbox.width() * 0.5, y: bbox.min_y + bbox.height() * 0.5 };
    let core_pt = if aw_sum > 0.1 {
        Point2D {
            x: (ax_sum / aw_sum) * 0.78 + geo_center.x * 0.22,
            y: (ay_sum / aw_sum) * 0.78 + geo_center.y * 0.22,
        }
    } else {
        geo_center
    };

    let mut total_moves = 0usize;
    let net_index = build_net_pad_index(model, states);
    let t_compact = std::time::Instant::now();
    let compact_budget = std::time::Duration::from_millis(500);
    for _pass in 0..max_passes {
        if t_compact.elapsed() >= compact_budget { break; }
        let (comm_ids, comm_centroids) = compute_louvain_communities(model, states);
        let mut pass_moved = 0usize;
        let can_slide = |i: usize, st: &[PlacedState]| -> bool {
            is_movable_interior(&st[i]) && !is_decap_or_led_protected(&model.footprints[st[i].fp_idx], &st[i])
        };
        let mut y_order: Vec<usize> = (0..states.len()).filter(|&i| can_slide(i, states)).collect();
        y_order.sort_by(|&a, &b| states[a].y.total_cmp(&states[b].y));
        for si in y_order {
            let fp = &model.footprints[states[si].fp_idx];
            let (anchor, sw, cur_hpwl) = connected_anchor_and_hpwl(model, states, &net_index, si, &states[si], None, core_pt);
            let ty = if sw > 0.05 { anchor.y * 0.85 + core_pt.y * 0.15 } else { core_pt.y };
            let dy = (ty - states[si].y).clamp(-14.0, 14.0);
            let h_lim = if sw > 0.05 { Some(cur_hpwl + 0.40) } else { None };
            if dy.abs() >= step * 0.9 && bisect_slide_single(model, states, &net_index, core_pt, h_lim, si, 0.0, dy, bbox, margin, step, channel_for(fp), keepouts) {
                pass_moved += 1;
            }
        }
        let mut x_order: Vec<usize> = (0..states.len()).filter(|&i| can_slide(i, states)).collect();
        x_order.sort_by(|&a, &b| (states[a].x - core_pt.x).abs().total_cmp(&(states[b].x - core_pt.x).abs()));
        for si in x_order {
            let fp = &model.footprints[states[si].fp_idx];
            let (anchor, sw, cur_hpwl) = connected_anchor_and_hpwl(model, states, &net_index, si, &states[si], None, core_pt);
            let tx = if sw > 0.05 { anchor.x * 0.86 + core_pt.x * 0.14 } else { core_pt.x };
            let dx = (tx - states[si].x).clamp(-14.0, 10.0);
            let h_lim = if sw > 0.05 { Some(cur_hpwl + 0.40) } else { None };
            if dx.abs() >= step * 0.9 && bisect_slide_single(model, states, &net_index, core_pt, h_lim, si, dx, 0.0, bbox, margin, step, channel_for(fp), keepouts) {
                pass_moved += 1;
            }
        }
        let mut d_order: Vec<usize> = (0..states.len()).filter(|&i| can_slide(i, states)).collect();
        d_order.sort_by(|&a, &b| nearest_neighbor_gap(model, states, b, &states[b]).total_cmp(&nearest_neighbor_gap(model, states, a, &states[a])));
        for si in d_order {
            if t_compact.elapsed() >= compact_budget { break; }
            let fp = &model.footprints[states[si].fp_idx];
            let (anchor, sw, cur_hpwl) = connected_anchor_and_hpwl(model, states, &net_index, si, &states[si], None, core_pt);
            let comm_pt = comm_centroids.get(&comm_ids[si]).copied().unwrap_or(core_pt);
            let target = if sw > 0.05 {
                Point2D {
                    x: anchor.x * 0.82 + comm_pt.x * 0.10 + core_pt.x * 0.08,
                    y: anchor.y * 0.82 + comm_pt.y * 0.10 + core_pt.y * 0.08,
                }
            } else {
                Point2D { x: comm_pt.x * 0.55 + core_pt.x * 0.45, y: comm_pt.y * 0.55 + core_pt.y * 0.45 }
            };
            let cur_c = rotated_courtyard_center(states[si].x, states[si].y, states[si].rot, fp);
            let (vx, vy) = ((target.x - cur_c.x).clamp(-12.0, 12.0), (target.y - cur_c.y).clamp(-12.0, 12.0));
            let h_lim = if sw > 0.05 { Some(cur_hpwl + 0.40) } else { None };
            if bisect_slide_single(model, states, &net_index, core_pt, h_lim, si, vx, vy, bbox, margin, step, channel_for(fp), keepouts) {
                pass_moved += 1;
            }
            if !states[si].rot_locked && fp.pads.len() <= 4 {
                let mut flipped = states[si].clone();
                flipped.rot = normalize_cardinal(states[si].rot + 180.0);
                let (_, _, flip_hpwl) = connected_anchor_and_hpwl(model, states, &net_index, si, &flipped, None, core_pt);
                if flip_hpwl + 0.20 < cur_hpwl
                    && is_state_legal(model, &flipped, si, states, bbox, margin, gap, keepouts)
                {
                    states[si] = flipped;
                    pass_moved += 1;
                }
            }
        }
        total_moves += pass_moved;
        if pass_moved == 0 { break; }
    }
    total_moves
}

/// Computes density-calibrated post-placement board envelope `(tight_w, tight_h)`:
/// Compact trims aggressively, Balanced maintains production breathing clearance,
/// and Relaxed preserves wide, airy inter-component breathing room while trimming extreme empty plains.
pub fn compute_tight_backprop_board_size(
    model: &PcbSemanticModel,
    margin: f64,
    gap: f64,
    density: PlacementDensityMode,
) -> Option<(f64, f64)> {
    let bb = BoardGeometryEngine::audit_board_outline(model).bounding_box;
    let (cur_w, cur_h) = (bb.width(), bb.height());
    if cur_w < 18.0 || cur_h < 16.0 || model.footprints.len() < 4 { return None; }

    let (halo_w, halo_h, min_trim) = match density {
        PlacementDensityMode::Compact => (0.4_f64, 0.4_f64, 1.5_f64),
        PlacementDensityMode::Balanced => (1.4_f64, 1.2_f64, 1.8_f64),
        PlacementDensityMode::Relaxed => (4.5_f64, 3.8_f64, 3.5_f64),
    };

    let (mut int_min_x, mut int_max_x) = (f64::INFINITY, f64::NEG_INFINITY);
    let (mut int_min_y, mut int_max_y) = (f64::INFINITY, f64::NEG_INFINITY);
    let (mut top_span_w, mut bot_span_w, mut bot_band_h) = (0.0_f64, 0.0_f64, 0.0_f64);
    let (mut left_span_h, mut right_span_h, mut left_band_w, mut right_band_w) = (0.0_f64, 0.0_f64, 0.0_f64, 0.0_f64);
    let (mut hole_dia, mut hole_count) = (0.0_f64, 0usize);

    for fp in &model.footprints {
        if fp.exclude_from_pos_or_bom { continue; }
        let cl = classify_footprint(fp);
        let cb = courtyard_box(fp.x, fp.y, fp.rotation, fp);
        match cl {
            FunctionalCluster::MechanicalLocked => {
                hole_dia = hole_dia.max(cb.width().max(cb.height()));
                hole_count += 1;
            }
            FunctionalCluster::RfWirelessModule => {
                // Use physical body width+depth clipped inside board so outward antenna wings in free air
                // never falsely inflate edge/interior span requirements.
                let pb = body_box(fp.x, fp.y, fp.rotation, fp);
                top_span_w += pb.width() + gap + 0.4;
                int_min_x = int_min_x.min(pb.min_x.max(bb.min_x));
                int_max_x = int_max_x.max(pb.max_x.min(bb.max_x));
                int_min_y = int_min_y.min(pb.min_y.max(bb.min_y));
                int_max_y = int_max_y.max(pb.max_y);
            }
            FunctionalCluster::UserButton => {
                // User buttons track interior bottom envelope during shrink instead of anchoring dead space below.
                bot_span_w += cb.width() + gap + 0.6;
                bot_band_h = bot_band_h.max(cb.height() * 0.85);
            }
            FunctionalCluster::EdgeConnector => {
                match infer_perimeter_edge(fp, cl, fp.x, fp.y, fp.rotation, &fp.layer, &bb) {
                    "top" => {
                        top_span_w += cb.width() + gap + 0.8;
                        int_min_x = int_min_x.min(cb.min_x); int_max_x = int_max_x.max(cb.max_x);
                        int_min_y = int_min_y.min(cb.min_y); int_max_y = int_max_y.max(cb.max_y);
                    }
                    "bottom" => {
                        bot_span_w += cb.width() + gap + 1.0;
                        bot_band_h = bot_band_h.max(cb.height());
                    }
                    "left" => {
                        left_span_h += cb.height() + gap + 0.8;
                        left_band_w = left_band_w.max(cb.width());
                    }
                    _ => {
                        right_span_h += cb.height() + gap + 0.8;
                        right_band_w = right_band_w.max(cb.width());
                    }
                }
            }
            _ => {
                int_min_x = int_min_x.min(cb.min_x); int_max_x = int_max_x.max(cb.max_x);
                int_min_y = int_min_y.min(cb.min_y); int_max_y = int_max_y.max(cb.max_y);
            }
        }
    }

    let corner_keep = if hole_count > 0 { (hole_dia + margin + 0.4).max(6.0) } else { margin + 0.8 };
    let occ_span_w = if int_min_x.is_finite() && int_max_x > int_min_x { int_max_x - int_min_x } else { 16.0 };
    let occ_span_h = if int_min_y.is_finite() && int_max_y > int_min_y { int_max_y - int_min_y } else { 14.0 };
    let left_pad = left_band_w.max(margin) + gap + 0.9;
    let right_pad = if right_band_w > 0.0 { right_band_w + gap + margin + 0.9 }
        else if hole_count >= 2 { (margin + 1.5).max(corner_keep * 0.52) }
        else { margin + 1.2 };
    let req_w = (occ_span_w + left_pad + right_pad + halo_w)
        .max(2.0 * corner_keep + top_span_w + 1.0 + halo_w * 0.4)
        .max(2.0 * corner_keep + bot_span_w + 1.0 + halo_w * 0.4)
        .ceil()
        .max(22.0);

    let bot_clear = if bot_band_h > 0.0 {
        (bot_band_h + gap + 1.2).max(if hole_count >= 3 { hole_dia * 0.55 } else { 0.0 })
    } else if hole_count >= 3 { corner_keep } else { margin + 1.0 };
    let top_pad = (int_min_y - bb.min_y).clamp(0.0, margin + 0.6);
    let req_h = (top_pad + occ_span_h + bot_clear + margin + 0.8 + halo_h)
        .max(2.0 * corner_keep + left_span_h + 1.0 + halo_h * 0.4)
        .max(2.0 * corner_keep + right_span_h + 1.0 + halo_h * 0.4)
        .ceil()
        .max(18.0);

    let (tight_w, tight_h) = (req_w.min(cur_w), req_h.min(cur_h));
    if (cur_w - tight_w) >= min_trim || (cur_h - tight_h) >= min_trim {
        Some((tight_w, tight_h))
    } else {
        None
    }
}

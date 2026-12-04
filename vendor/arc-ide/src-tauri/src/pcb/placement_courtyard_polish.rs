//! Generalized Courtyard Alignment & Empty-Pocket Compactor.
//!
//! Purely geometry-driven (`F.CrtYd`/`B.CrtYd` dimensions, pad counts, and net connectivity)
//! with zero schematic-specific names or reference-prefix hardcoding.

use std::collections::{BTreeMap, HashMap, HashSet, VecDeque};
use std::time::{Duration, Instant};

use crate::pcb::geometry::BoundingBox2D;
use crate::pcb::model::{FootprintSemantic, PcbSemanticModel, Point2D};
use crate::pcb::placement_grid_aligner::{aspect_aligned_rotation, best_polarity_rotation};
use crate::pcb::placement_legalizer::{is_state_legal, PlacedState};
use crate::pcb::placement_profile::PlacementDensityMode;
use crate::pcb::placement_rules::{
    courtyard_box_on_layer, is_decoupling_bypass_capacitor, is_gnd_pour_net, is_perimeter_component,
    is_power_rail_net, normalize_cardinal, rotated_courtyard_center_on_layer, snap,
    FunctionalCluster,
};

#[derive(Debug, Clone, Default)]
#[allow(dead_code)]
pub(crate) struct CourtyardPolishReport {
    pub runs_aligned: usize,
    pub matrices_aligned: usize,
    pub edges_snapped: usize,
    pub pockets_compacted: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Hash)]
struct CourtyardShapeKey { layer: String, pad_tier: usize, short_bin: i32, long_bin: i32 }

fn shape_key(fp: &FootprintSemantic, st: &PlacedState) -> CourtyardShapeKey {
    let (w, h) = (fp.courtyard_width.max(0.6), fp.courtyard_length.max(0.6));
    CourtyardShapeKey {
        layer: st.layer.clone(),
        pad_tier: if fp.pads.len() <= 2 { 2 } else { fp.pads.len() },
        short_bin: (w.min(h) / 0.25).round() as i32,
        long_bin: (w.max(h) / 0.25).round() as i32,
    }
}

fn is_polishable_interior(fp: &FootprintSemantic, st: &PlacedState) -> bool {
    !st.locked && !st.edge_locked && !fp.exclude_from_pos_or_bom && !is_perimeter_component(st.cluster)
        && st.cluster != FunctionalCluster::MechanicalLocked && st.cluster != FunctionalCluster::RfWirelessModule
}

fn sbox(model: &PcbSemanticModel, st: &PlacedState) -> BoundingBox2D {
    courtyard_box_on_layer(st.x, st.y, st.rot, &st.layer, &model.footprints[st.fp_idx])
}

fn scenter(model: &PcbSemanticModel, st: &PlacedState) -> Point2D {
    rotated_courtyard_center_on_layer(st.x, st.y, st.rot, &st.layer, &model.footprints[st.fp_idx])
}

fn origin_for_center(cx: f64, cy: f64, rot: f64, layer: &str, fp: &FootprintSemantic) -> (f64, f64) {
    let c0 = rotated_courtyard_center_on_layer(0.0, 0.0, rot, layer, fp); (cx - c0.x, cy - c0.y)
}

fn is_signal_net(net_id: u32, net_name: &str) -> bool {
    let trim = net_name.trim();
    net_id > 1 && !trim.is_empty() && !is_gnd_pour_net(trim) && !is_power_rail_net(trim)
        && !trim.to_ascii_uppercase().starts_with("UNCONNECTED")
}

fn pad_world(fp: &FootprintSemantic, st: &PlacedState, pi: usize) -> Point2D {
    let (p, (c, s)) = (&fp.pads[pi], (st.rot.to_radians().cos(), st.rot.to_radians().sin()));
    Point2D { x: st.x + p.rel_x * c - p.rel_y * s, y: st.y + p.rel_x * s + p.rel_y * c }
}

fn subset_signal_hpwl(model: &PcbSemanticModel, states: &[PlacedState], subset: &[usize]) -> f64 {
    let mut total = 0.0;
    for &si in subset {
        let (st, fp) = (&states[si], &model.footprints[states[si].fp_idx]);
        for (pi, p) in fp.pads.iter().enumerate() {
            if !is_signal_net(p.net_id, &p.net_name) { continue; }
            let wp = pad_world(fp, st, pi);
            let mut best = f64::INFINITY;
            for (oi, ost) in states.iter().enumerate().filter(|(oi, _)| *oi != si) {
                let ofp = &model.footprints[ost.fp_idx];
                for (opi, _) in ofp.pads.iter().enumerate().filter(|(_, op)| op.net_id == p.net_id) {
                    let ow = pad_world(ofp, ost, opi);
                    best = best.min((wp.x - ow.x).abs() + (wp.y - ow.y).abs());
                }
            }
            if best.is_finite() { total += best; }
        }
    }
    total
}

fn majority_cardinal_rot(states: &[PlacedState], run: &[usize]) -> f64 {
    let mut counts: HashMap<i32, usize> = HashMap::new();
    for &si in run {
        *counts.entry((normalize_cardinal(states[si].rot) / 90.0).round() as i32 % 4).or_default() += 1;
    }
    (counts.into_iter().max_by_key(|&(_, c)| c).map_or(0, |(k, _)| k) as f64) * 90.0
}

fn collect_collinear_runs(
    model: &PcbSemanticModel, states: &[PlacedState], members: &[usize], horizontal: bool, locked: &HashSet<usize>,
) -> Vec<Vec<usize>> {
    let avail: Vec<usize> = members.iter().copied().filter(|i| !locked.contains(i)).collect();
    if avail.len() < 3 { return Vec::new(); }
    let mut visited = vec![false; avail.len()];
    let mut runs = Vec::new();
    for start in 0..avail.len() {
        if visited[start] { continue; }
        let sc = scenter(model, &states[avail[start]]);
        let mut band: Vec<usize> = (0..avail.len()).filter(|&pos| {
            !visited[pos] && (if horizontal { scenter(model, &states[avail[pos]]).y - sc.y }
                else { scenter(model, &states[avail[pos]]).x - sc.x }).abs() <= 1.85
        }).collect();
        if band.len() < 3 { continue; }
        band.sort_by(|&a, &b| {
            let (ca, cb) = (scenter(model, &states[avail[a]]), scenter(model, &states[avail[b]]));
            (if horizontal { ca.x } else { ca.y }).total_cmp(&(if horizontal { cb.x } else { cb.y }))
        });
        let mut cur = vec![band[0]];
        for &pos in &band[1..] {
            let (pb, cb) = (sbox(model, &states[avail[*cur.last().unwrap()]]), sbox(model, &states[avail[pos]]));
            let gap_along = if horizontal { cb.min_x - pb.max_x } else { cb.min_y - pb.max_y };
            if gap_along <= 7.0 {
                cur.push(pos);
            } else {
                if cur.len() >= 3 { for &p in &cur { visited[p] = true; } runs.push(cur.iter().map(|&p| avail[p]).collect()); }
                cur = vec![pos];
            }
        }
        if cur.len() >= 3 { for &p in &cur { visited[p] = true; } runs.push(cur.iter().map(|&p| avail[p]).collect()); }
    }
    runs
}

#[allow(clippy::too_many_arguments)]
fn try_equal_pitch_run(
    model: &PcbSemanticModel, states: &mut [PlacedState], run: &[usize], horizontal: bool,
    bbox: &BoundingBox2D, margin: f64, fine_grid: f64, compact_gap: f64, gap: f64, keepouts: &[BoundingBox2D],
) -> bool {
    let n = run.len();
    let centers: Vec<Point2D> = run.iter().map(|&si| scenter(model, &states[si])).collect();
    let mut trans: Vec<f64> = centers.iter().map(|c| if horizontal { c.y } else { c.x }).collect();
    trans.sort_by(|a, b| a.total_cmp(b));
    let (med_t, mean_t) = (snap(trans[n / 2], fine_grid), snap(trans.iter().sum::<f64>() / (n as f64), fine_grid));
    let along_vals: Vec<f64> = centers.iter().map(|c| if horizontal { c.x } else { c.y }).collect();
    let along_mid = snap((along_vals[0] + along_vals[n - 1]) * 0.5, fine_grid);
    let existing_pitch = snap(((along_vals[n - 1] - along_vals[0]) / ((n - 1) as f64)).max(fine_grid), fine_grid);

    let maj_rot = majority_cardinal_rot(states, run);
    let mut max_along = 0.8_f64;
    let rots: Vec<f64> = run.iter().map(|&si| {
        let fp = &model.footprints[states[si].fp_idx];
        let r = if states[si].rot_locked { states[si].rot }
            else if fp.pads.len() <= 2 { aspect_aligned_rotation(fp, horizontal) } else { maj_rot };
        let b0 = courtyard_box_on_layer(0.0, 0.0, r, &states[si].layer, fp);
        max_along = max_along.max(if horizontal { b0.width() } else { b0.height() }); r
    }).collect();

    let tight_pitch = (((max_along + compact_gap) / fine_grid).ceil() * fine_grid).max(fine_grid);
    let base_hpwl = subset_signal_hpwl(model, states, run);
    let mut pitches = vec![tight_pitch];
    if (existing_pitch - tight_pitch).abs() > 0.10 {
        pitches.push(snap((tight_pitch + existing_pitch) * 0.5, fine_grid));
        pitches.push(existing_pitch);
    }

    for &pitch in &pitches {
        let span = ((n - 1) as f64) * pitch;
        for &base_t in &[med_t, mean_t] {
            for &off in &[0.0, fine_grid, -fine_grid, fine_grid * 2.0, -fine_grid * 2.0] {
                let datum_t = snap(base_t + off, fine_grid);
                let prev: Vec<(usize, PlacedState)> = run.iter().map(|&si| (si, states[si].clone())).collect();
                let mut ok_decap = true;
                for (k, &si) in run.iter().enumerate() {
                    let fp = &model.footprints[states[si].fp_idx];
                    let along = snap(along_mid - span * 0.5 + (k as f64) * pitch, fine_grid);
                    let (cx_t, cy_t) = if horizontal { (along, datum_t) } else { (datum_t, along) };
                    let (ox0, oy0) = origin_for_center(cx_t, cy_t, rots[k], &states[si].layer, fp);
                    let final_r = if states[si].rot_locked { states[si].rot }
                        else if fp.pads.len() <= 2 { best_polarity_rotation(model, states, si, ox0, oy0, rots[k]) }
                        else { rots[k] };
                    let (ox, oy) = origin_for_center(cx_t, cy_t, final_r, &states[si].layer, fp);
                    let (nx, ny) = (snap(ox, fine_grid), snap(oy, fine_grid));
                    if is_decoupling_bypass_capacitor(fp, states[si].cluster) && (nx - states[si].x).hypot(ny - states[si].y) > 1.0 {
                        ok_decap = false; break;
                    }
                    states[si].x = nx; states[si].y = ny; states[si].rot = final_r;
                    states[si].reason = format!("Courtyard equal-pitch {} ({:.2}mm)", if horizontal { "row" } else { "col" }, pitch);
                }
                if ok_decap && subset_signal_hpwl(model, states, run) <= base_hpwl + 0.55 * (n as f64)
                    && run.iter().all(|&si| is_state_legal(model, &states[si], si, states, bbox, margin, gap, keepouts))
                {
                    return true;
                }
                for (si, st) in prev { states[si] = st; }
            }
        }
    }
    false
}

#[allow(clippy::too_many_arguments)]
fn align_2d_courtyard_matrices(
    model: &PcbSemanticModel, states: &mut [PlacedState], members: &[usize], locked: &mut HashSet<usize>,
    bbox: &BoundingBox2D, margin: f64, fine_grid: f64, compact_gap: f64, gap: f64, keepouts: &[BoundingBox2D],
) -> usize {
    let mut formed = 0usize;
    for &seed in members {
        if locked.contains(&seed) { continue; }
        let sc = scenter(model, &states[seed]);
        let mut near: Vec<(f64, usize)> = members.iter().copied()
            .filter(|&i| !locked.contains(&i))
            .map(|i| (sc.dist(scenter(model, &states[i])), i))
            .filter(|&(d, _)| d <= 13.5)
            .collect();
        near.sort_by(|a, b| a.0.total_cmp(&b.0));
        near.truncate(12);
        let n = near.len();
        if n < 4 { continue; }
        let cluster: Vec<usize> = near.into_iter().map(|(_, i)| i).collect();
        let maj_rot = majority_cardinal_rot(states, &cluster);
        let fp0 = &model.footprints[states[cluster[0]].fp_idx];
        let base_r = if fp0.pads.len() <= 2 { aspect_aligned_rotation(fp0, true) } else { maj_rot };
        let b0 = courtyard_box_on_layer(0.0, 0.0, base_r, &states[cluster[0]].layer, fp0);
        let px = (((b0.width() + compact_gap) / fine_grid).ceil() * fine_grid).max(fine_grid);
        let py = (((b0.height() + compact_gap) / fine_grid).ceil() * fine_grid).max(fine_grid);
        let centers: Vec<Point2D> = cluster.iter().map(|&i| scenter(model, &states[i])).collect();
        let cx = snap(centers.iter().map(|c| c.x).sum::<f64>() / (n as f64), fine_grid);
        let cy = snap(centers.iter().map(|c| c.y).sum::<f64>() / (n as f64), fine_grid);
        let base_hpwl = subset_signal_hpwl(model, states, &cluster);

        let mut best_win: Option<(f64, Vec<(usize, f64, f64, f64)>)> = None;
        for &cols in &[2usize, 3, 4] {
            let rows = n.div_ceil(cols);
            if rows < 2 || cols > n { continue; }
            let mut ordered = cluster.clone();
            ordered.sort_by(|&a, &b| scenter(model, &states[a]).y.total_cmp(&scenter(model, &states[b]).y));
            for chunk in ordered.chunks_mut(cols) {
                chunk.sort_by(|&a, &b| scenter(model, &states[a]).x.total_cmp(&scenter(model, &states[b]).x));
            }
            for &(dx, dy) in &[(0.0, 0.0), (-1.0, 0.0), (1.0, 0.0), (0.0, -1.0), (0.0, 1.0)] {
                let prev: Vec<(usize, PlacedState)> = ordered.iter().map(|&i| (i, states[i].clone())).collect();
                let mut ok = true;
                let mut travel = 0.0;
                let mut plan = Vec::with_capacity(n);
                for (k, &si) in ordered.iter().enumerate() {
                    let (r, c) = (k / cols, k % cols);
                    let tx = snap(cx + dx + (c as f64 - (cols as f64 - 1.0) * 0.5) * px, fine_grid);
                    let ty = snap(cy + dy + (r as f64 - (rows as f64 - 1.0) * 0.5) * py, fine_grid);
                    let fp = &model.footprints[states[si].fp_idx];
                    let fr = if states[si].rot_locked { states[si].rot } else { base_r };
                    let (ox, oy) = origin_for_center(tx, ty, fr, &states[si].layer, fp);
                    let (nx, ny) = (snap(ox, fine_grid), snap(oy, fine_grid));
                    let d = (nx - states[si].x).hypot(ny - states[si].y);
                    if d > 7.5 || (is_decoupling_bypass_capacitor(fp, states[si].cluster) && d > 1.0) {
                        ok = false; break;
                    }
                    travel += d;
                    states[si].x = nx; states[si].y = ny; states[si].rot = fr;
                    plan.push((si, nx, ny, fr));
                }
                if ok {
                    let h = subset_signal_hpwl(model, states, &ordered);
                    if h <= base_hpwl + 0.45 * (n as f64)
                        && ordered.iter().all(|&si| is_state_legal(model, &states[si], si, states, bbox, margin, gap, keepouts))
                    {
                        let cost = h * 1.2 + travel * 0.35;
                        if best_win.as_ref().map_or(true, |(bc, _)| cost < *bc) {
                            best_win = Some((cost, plan));
                        }
                    }
                }
                for (si, st) in prev { states[si] = st; }
            }
        }
        if let Some((_, plan)) = best_win {
            for (si, nx, ny, fr) in plan {
                states[si].x = nx; states[si].y = ny; states[si].rot = fr;
                states[si].reason = "Generalized 2D courtyard matrix".into();
                locked.insert(si);
            }
            formed += 1;
        }
    }
    formed
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn snap_courtyard_edges_and_pairs(
    model: &PcbSemanticModel, states: &mut [PlacedState], bbox: &BoundingBox2D, margin: f64,
    fine_grid: f64, gap: f64, keepouts: &[BoundingBox2D], max_jitter: f64,
) -> usize {
    let mut snapped = 0usize;
    let mut order: Vec<(usize, f64)> = (0..states.len())
        .filter(|&i| is_polishable_interior(&model.footprints[states[i].fp_idx], &states[i]))
        .map(|i| { let b = sbox(model, &states[i]); (i, b.width() * b.height()) })
        .collect();
    order.sort_by(|a, b| a.1.total_cmp(&b.1).then_with(|| a.0.cmp(&b.0)));

    let snap_res = 0.05_f64.min(fine_grid);
    for (si, area_i) in order {
        let fp = &model.footprints[states[si].fp_idx];
        let (bi, ci) = (sbox(model, &states[si]), scenter(model, &states[si]));
        let is_decap = is_decoupling_bypass_capacitor(fp, states[si].cluster);
        let base_hpwl = subset_signal_hpwl(model, states, &[si]);
        let (mut best_dx, mut best_dy): (Option<(f64, f64)>, Option<(f64, f64)>) = (None, None);

        for (oi, ost) in states.iter().enumerate() {
            if oi == si || ost.layer != states[si].layer { continue; }
            let (ob, oc) = (sbox(model, ost), scenter(model, ost));
            if ob.width() * ob.height() < area_i * 0.85
                && is_polishable_interior(&model.footprints[ost.fp_idx], ost)
            {
                continue;
            }
            if (ci.y - oc.y).abs() <= 13.0 {
                for cand_dx in [ob.min_x - bi.min_x, ob.max_x - bi.max_x, oc.x - ci.x] {
                    let (adx, span_d) = (cand_dx.abs(), (ci.y - oc.y).abs());
                    if adx > 0.03 && adx <= max_jitter && best_dx.map_or(true, |(bd, bs)| (adx + span_d * 0.05) < (bd.abs() + bs * 0.05)) {
                        best_dx = Some((cand_dx, span_d));
                    }
                }
            }
            if (ci.x - oc.x).abs() <= 13.0 {
                for cand_dy in [ob.min_y - bi.min_y, ob.max_y - bi.max_y, oc.y - ci.y] {
                    let (ady, span_d) = (cand_dy.abs(), (ci.x - oc.x).abs());
                    if ady > 0.03 && ady <= max_jitter && best_dy.map_or(true, |(bd, bs)| (ady + span_d * 0.05) < (bd.abs() + bs * 0.05)) {
                        best_dy = Some((cand_dy, span_d));
                    }
                }
            }
        }
        for (dx, dy) in [(best_dx.map_or(0.0, |v| v.0), 0.0), (0.0, best_dy.map_or(0.0, |v| v.0))] {
            if (dx.abs() < 0.03 && dy.abs() < 0.03) || (is_decap && dx.hypot(dy) > 0.45) { continue; }
            let mut cand = states[si].clone();
            cand.x = snap(cand.x + dx, snap_res); cand.y = snap(cand.y + dy, snap_res);
            if is_state_legal(model, &cand, si, states, bbox, margin, gap, keepouts) {
                let prev = states[si].clone();
                states[si] = cand;
                if subset_signal_hpwl(model, states, &[si]) <= base_hpwl + 0.30 { snapped += 1; } else { states[si] = prev; }
            }
        }
    }
    snapped
}

#[allow(clippy::too_many_arguments)]
fn compact_banks_and_pockets(
    model: &PcbSemanticModel, states: &mut [PlacedState], bbox: &BoundingBox2D, margin: f64,
    step: f64, gap: f64, keepouts: &[BoundingBox2D], deadline: Instant,
) -> usize {
    let movable: Vec<usize> = (0..states.len()).filter(|&i| {
        let fp = &model.footprints[states[i].fp_idx];
        is_polishable_interior(fp, &states[i]) && !is_decoupling_bypass_capacitor(fp, states[i].cluster)
    }).collect();
    if movable.is_empty() { return 0; }

    let (mut cx_s, mut cy_s, mut cw) = (0.0, 0.0, 0.0);
    for st in states.iter().filter(|st| st.cluster != FunctionalCluster::MechanicalLocked) {
        let c = scenter(model, st);
        let w = (model.footprints[st.fp_idx].pads.len() as f64).clamp(1.0, 16.0);
        cx_s += c.x * w; cy_s += c.y * w; cw += w;
    }
    let core = if cw > 0.1 { Point2D { x: cx_s / cw, y: cy_s / cw } }
        else { Point2D { x: (bbox.min_x + bbox.max_x) * 0.5, y: (bbox.min_y + bbox.max_y) * 0.5 } };

    // Transitive rigid-bank clustering so formed 1D rows/cols AND 2D matrices move together without shearing
    let mut visited = HashSet::new();
    let mut groups: Vec<Vec<usize>> = Vec::new();
    for &seed in &movable {
        if visited.contains(&seed) { continue; }
        let mut q = VecDeque::from([seed]);
        let mut grp = Vec::new();
        visited.insert(seed);
        while let Some(u) = q.pop_front() {
            grp.push(u);
            if grp.len() >= 16 { continue; }
            let cu = scenter(model, &states[u]);
            for &v in &movable {
                if visited.contains(&v) || states[v].layer != states[u].layer { continue; }
                let cv = scenter(model, &states[v]);
                let aligned_row = (cu.y - cv.y).abs() <= 0.08 && (cu.x - cv.x).abs() <= 14.0;
                let aligned_col = (cu.x - cv.x).abs() <= 0.08 && (cu.y - cv.y).abs() <= 14.0;
                if aligned_row || aligned_col {
                    visited.insert(v);
                    q.push_back(v);
                }
            }
        }
        groups.push(grp);
    }
    groups.sort_by(|a, b| b.len().cmp(&a.len()));

    let mut moves = 0usize;
    for grp in groups {
        if Instant::now() >= deadline { break; }
        let gset: HashSet<usize> = grp.iter().copied().collect();
        let (mut gx, mut gy) = (0.0, 0.0);
        let mut net_ids: HashSet<u32> = HashSet::new();
        for &si in &grp {
            let c = scenter(model, &states[si]);
            gx += c.x; gy += c.y;
            for p in &model.footprints[states[si].fp_idx].pads {
                if is_signal_net(p.net_id, &p.net_name) { net_ids.insert(p.net_id); }
            }
        }
        let gc = Point2D { x: gx / (grp.len() as f64), y: gy / (grp.len() as f64) };
        let (mut ax, mut ay, mut aw) = (0.0, 0.0, 0.0);
        for (oi, ost) in states.iter().enumerate().filter(|(oi, _)| !gset.contains(oi)) {
            let ofp = &model.footprints[ost.fp_idx];
            for (opi, _) in ofp.pads.iter().enumerate().filter(|(_, op)| net_ids.contains(&op.net_id)) {
                let wp = pad_world(ofp, ost, opi);
                ax += wp.x; ay += wp.y; aw += 1.0;
            }
        }
        let target = if aw > 0.1 {
            Point2D { x: (ax / aw) * 0.80 + core.x * 0.20, y: (ay / aw) * 0.80 + core.y * 0.20 }
        } else { core };
        let (vx, vy) = ((target.x - gc.x).clamp(-10.0, 10.0), (target.y - gc.y).clamp(-10.0, 10.0));
        if vx.hypot(vy) < step * 1.25 { continue; }
        let base_hpwl = subset_signal_hpwl(model, states, &grp);
        for (dx_raw, dy_raw) in [(vx, vy), (vx, 0.0), (0.0, vy)] {
            if dx_raw.hypot(dy_raw) < step * 1.25 { continue; }
            let mut committed = false;
            for frac in [0.75, 0.50, 0.25, 0.125] {
                let (dx, dy) = (snap(dx_raw * frac, step), snap(dy_raw * frac, step));
                if dx.abs() < 0.05 && dy.abs() < 0.05 { continue; }
                let nc = Point2D { x: gc.x + dx, y: gc.y + dy };
                if nc.dist(target) + 0.12 >= gc.dist(target) { continue; }
                let prev: Vec<(usize, PlacedState)> = grp.iter().map(|&si| (si, states[si].clone())).collect();
                for &si in &grp { states[si].x += dx; states[si].y += dy; }
                if grp.iter().all(|&si| is_state_legal(model, &states[si], si, states, bbox, margin, gap, keepouts))
                    && subset_signal_hpwl(model, states, &grp) <= base_hpwl + 0.35 * (grp.len() as f64)
                {
                    moves += grp.len(); committed = true; break;
                }
                for (si, st) in prev { states[si] = st; }
            }
            if committed { break; }
        }
    }
    moves
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn polish_courtyards_generalized(
    model: &PcbSemanticModel, states: &mut [PlacedState], bbox: &BoundingBox2D, margin: f64,
    grid: f64, gap: f64, keepouts: &[BoundingBox2D], density: PlacementDensityMode,
) -> CourtyardPolishReport {
    if states.len() < 3 { return CourtyardPolishReport::default(); }
    let fine_grid = grid.clamp(0.125, 0.25);
    let compact_gap = match density {
        PlacementDensityMode::Compact => gap.max(0.55),
        PlacementDensityMode::Balanced => gap.max(0.65),
        PlacementDensityMode::Relaxed => gap.max(0.95),
    };
    let deadline = Instant::now() + Duration::from_millis(240);

    let mut by_shape: BTreeMap<CourtyardShapeKey, Vec<usize>> = BTreeMap::new();
    for (si, st) in states.iter().enumerate() {
        let fp = &model.footprints[st.fp_idx];
        if is_polishable_interior(fp, st) { by_shape.entry(shape_key(fp, st)).or_default().push(si); }
    }
    let mut locked = HashSet::new();
    let (mut runs_aligned, mut matrices_aligned) = (0usize, 0usize);
    for members in by_shape.values() {
        if members.len() >= 3 {
            for horizontal in [true, false] {
                for run in collect_collinear_runs(model, states, members, horizontal, &locked) {
                    if try_equal_pitch_run(model, states, &run, horizontal, bbox, margin, fine_grid, compact_gap, gap, keepouts) {
                        locked.extend(run);
                        runs_aligned += 1;
                    }
                }
            }
        }
        if members.len() >= 4 && Instant::now() < deadline {
            matrices_aligned += align_2d_courtyard_matrices(
                model, states, members, &mut locked, bbox, margin, fine_grid, compact_gap, gap, keepouts,
            );
        }
    }
    let mut edges_snapped = if Instant::now() < deadline {
        snap_courtyard_edges_and_pairs(model, states, bbox, margin, fine_grid, gap, keepouts, 0.90)
    } else { 0 };
    let pockets_compacted = if density != PlacementDensityMode::Relaxed && Instant::now() < deadline {
        compact_banks_and_pockets(model, states, bbox, margin, fine_grid, gap, keepouts, deadline)
    } else { 0 };
    if pockets_compacted > 0 && Instant::now() < deadline {
        edges_snapped += snap_courtyard_edges_and_pairs(model, states, bbox, margin, fine_grid, gap, keepouts, 0.70);
    }
    CourtyardPolishReport { runs_aligned, matrices_aligned, edges_snapped, pockets_compacted }
}

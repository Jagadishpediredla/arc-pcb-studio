//! 2D Grid Empty-Pocket Detector (Histogram MER + L-Void Peeling)
//! and Pocket-Aware, Perimeter-Decoupled Pre-Routing Board Shrinkage.

use crate::pcb::geometry::{BoardGeometryEngine, BoundingBox2D};
use crate::pcb::model::{FootprintSemantic, PcbSemanticModel, Point2D};
use crate::pcb::placement_legalizer::PlacedState;
use crate::pcb::placement_profile::PlacementDensityMode;
use crate::pcb::placement_rules::{
    body_box, classify_footprint, courtyard_box, has_tht_pad, infer_perimeter_edge,
    is_perimeter_component, rotated_courtyard_center, FunctionalCluster,
};
use std::collections::{HashMap, HashSet, VecDeque};

#[derive(Debug, Clone, Copy)]
pub(crate) struct GridPocket {
    pub rect: BoundingBox2D,
    pub area_mm2: f64,
    pub center: Point2D,
}

pub(crate) fn is_global_rail_net(name: &str) -> bool {
    let u = name.trim().to_ascii_uppercase();
    u.is_empty()
        || matches!(u.as_str(), "GND" | "AGND" | "DGND" | "PGND" | "VSS" | "NC")
        || u.starts_with("UNCONNECTED")
}

pub(crate) fn world_pad(fp: &FootprintSemantic, st: &PlacedState, pad_idx: usize) -> Point2D {
    let p = &fp.pads[pad_idx];
    let (c, s) = (st.rot.to_radians().cos(), st.rot.to_radians().sin());
    Point2D { x: st.x + p.rel_x * c - p.rel_y * s, y: st.y + p.rel_x * s + p.rel_y * c }
}

pub(crate) fn origin_for_courtyard_center(cx: f64, cy: f64, rot: f64, fp: &FootprintSemantic) -> (f64, f64) {
    let off = rotated_courtyard_center(0.0, 0.0, rot, fp);
    (cx - off.x, cy - off.y)
}

pub(crate) fn is_movable_interior(st: &PlacedState) -> bool {
    !st.locked
        && !st.edge_locked
        && !is_perimeter_component(st.cluster)
        && st.cluster != FunctionalCluster::MechanicalLocked
        && st.cluster != FunctionalCluster::RfWirelessModule
}

pub(crate) fn state_fcu_boxes(model: &PcbSemanticModel, states: &[PlacedState]) -> Vec<BoundingBox2D> {
    let mut out = Vec::with_capacity(states.len() + 4);
    for st in states {
        if st.layer == "F.Cu" || st.has_tht {
            out.extend(
                model.footprints[st.fp_idx].world_sub_courtyard_boxes_on_layer(st.x, st.y, st.rot, &st.layer),
            );
        }
    }
    out
}

pub(crate) fn interior_envelope_excluding(
    model: &PcbSemanticModel,
    states: &[PlacedState],
    skip: &HashSet<usize>,
) -> Option<BoundingBox2D> {
    let (mut x0, mut y0, mut x1, mut y1) = (f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY);
    for (i, st) in states.iter().enumerate() {
        if skip.contains(&i) || !is_movable_interior(st) { continue; }
        let cb = courtyard_box(st.x, st.y, st.rot, &model.footprints[st.fp_idx]);
        x0 = x0.min(cb.min_x);
        y0 = y0.min(cb.min_y);
        x1 = x1.max(cb.max_x);
        y1 = y1.max(cb.max_y);
    }
    if x0.is_finite() && x1 > x0 && y1 > y0 {
        Some(BoundingBox2D { min_x: x0, min_y: y0, max_x: x1, max_y: y1 })
    } else {
        None
    }
}

pub(crate) fn component_anchor_and_hpwl(
    model: &PcbSemanticModel,
    states: &[PlacedState],
    self_si: usize,
    cand: &PlacedState,
    exclude: Option<&HashSet<usize>>,
    fallback: Point2D,
) -> (Point2D, f64, f64) {
    let fp = &model.footprints[cand.fp_idx];
    let mut net_w: HashMap<u32, f64> = HashMap::new();
    for p in &fp.pads {
        if p.net_id > 0 && !is_global_rail_net(&p.net_name) {
            let is_pwr = ["VCC", "VDD", "3V3", "5V", "VBUS"].iter().any(|k| p.net_name.contains(k));
            net_w.insert(p.net_id, if is_pwr { 0.65 } else { 1.35 });
        }
    }
    let (mut sx, mut sy, mut sw, mut hpwl) = (0.0, 0.0, 0.0, 0.0);
    for (pi, p) in fp.pads.iter().enumerate() {
        let Some(&w) = net_w.get(&p.net_id) else { continue };
        let my_wp = world_pad(fp, cand, pi);
        let mut best_d = f64::INFINITY;
        for (oi, ost) in states.iter().enumerate() {
            if oi == self_si || exclude.map_or(false, |ex| ex.contains(&oi)) { continue; }
            let ofp = &model.footprints[ost.fp_idx];
            let mult = if is_perimeter_component(ost.cluster)
                || matches!(ost.cluster, FunctionalCluster::RfWirelessModule | FunctionalCluster::CoreDigitalMcu)
            { 1.50 } else { 1.0 };
            for (opi, op) in ofp.pads.iter().enumerate() {
                if op.net_id != p.net_id { continue; }
                let owp = world_pad(ofp, ost, opi);
                let d = (my_wp.x - owp.x).abs() + (my_wp.y - owp.y).abs();
                if d < best_d { best_d = d; }
                let ew = w * mult;
                sx += owp.x * ew;
                sy += owp.y * ew;
                sw += ew;
            }
        }
        if best_d.is_finite() { hpwl += best_d * w; }
    }
    let anchor = if sw > 0.05 { Point2D { x: sx / sw, y: sy / sw } } else { fallback };
    (anchor, sw, hpwl)
}

pub(crate) fn nearest_neighbor_dist(
    model: &PcbSemanticModel,
    states: &[PlacedState],
    self_si: usize,
    cand: &PlacedState,
) -> f64 {
    let cb = courtyard_box(cand.x, cand.y, cand.rot, &model.footprints[cand.fp_idx]);
    let mut min_d = f64::INFINITY;
    for (oi, ost) in states.iter().enumerate() {
        if oi == self_si || ost.layer != cand.layer || ost.cluster == FunctionalCluster::MechanicalLocked { continue; }
        let ob = courtyard_box(ost.x, ost.y, ost.rot, &model.footprints[ost.fp_idx]);
        let dx = (cb.min_x - ob.max_x).max(ob.min_x - cb.max_x).max(0.0);
        let dy = (cb.min_y - ob.max_y).max(ob.min_y - cb.max_y).max(0.0);
        min_d = min_d.min(dx.hypot(dy));
    }
    if min_d.is_finite() { min_d } else { 0.0 }
}

fn extract_mer(in_comp: &[bool], lw: usize, lh: usize) -> (usize, usize, usize, usize, usize) {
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
    best
}

/// Scans a `0.75mm` 2D occupancy grid over the board interior and extracts ranked maximal
/// inscribed empty pockets (peeling up to 2 sub-rectangles from L-shaped voids) plus total
/// reclaimable empty-pocket area (`mm^2`).
pub(crate) fn detect_pockets_on_grid(
    boxes: &[BoundingBox2D],
    bbox: &BoundingBox2D,
    margin: f64,
    gap: f64,
    keepouts: &[BoundingBox2D],
) -> (Vec<GridPocket>, f64) {
    let cell = 0.75_f64;
    let pad_m = margin.max(0.8);
    let inner = BoundingBox2D {
        min_x: bbox.min_x + pad_m,
        min_y: bbox.min_y + pad_m,
        max_x: bbox.max_x - pad_m,
        max_y: bbox.max_y - pad_m,
    };
    if inner.width() < 4.0 || inner.height() < 4.0 { return (Vec::new(), 0.0); }
    let cols = ((inner.width() / cell).floor() as usize).clamp(4, 180);
    let rows = ((inner.height() / cell).floor() as usize).clamp(4, 180);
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
    for &b in boxes { mark_box(b, gap * 0.45); }
    for &k in keepouts { mark_box(k, 0.25); }

    let mut visited = vec![false; cols * rows];
    let mut pockets = Vec::new();
    let mut total_dead_area = 0.0_f64;
    let cell_area = cell * cell;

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
            if (comp_cells.len() as f64) * cell_area < 7.5 { continue; }
            let (mut rmin, mut rmax, mut cmin, mut cmax) = (rows, 0usize, cols, 0usize);
            for &(cr, cc) in &comp_cells {
                rmin = rmin.min(cr); rmax = rmax.max(cr); cmin = cmin.min(cc); cmax = cmax.max(cc);
            }
            let (lw, lh) = (cmax - cmin + 1, rmax - rmin + 1);
            let mut in_comp = vec![false; lw * lh];
            for &(cr, cc) in &comp_cells { in_comp[(cr - rmin) * lw + (cc - cmin)] = true; }
            for _peel in 0..2 {
                let best = extract_mer(&in_comp, lw, lh);
                if best.0 == 0 { break; }
                let rect = BoundingBox2D {
                    min_x: inner.min_x + ((cmin + best.2) as f64) * cell,
                    min_y: inner.min_y + ((rmin + best.1) as f64) * cell,
                    max_x: inner.min_x + ((cmin + best.4 + 1) as f64) * cell,
                    max_y: inner.min_y + ((rmin + best.3 + 1) as f64) * cell,
                };
                let area_mm2 = rect.width() * rect.height();
                if area_mm2 >= 6.5 && rect.width() >= 2.0 && rect.height() >= 2.0 {
                    if area_mm2 >= 10.0 { total_dead_area += area_mm2; }
                    pockets.push(GridPocket {
                        rect,
                        area_mm2,
                        center: Point2D { x: (rect.min_x + rect.max_x) * 0.5, y: (rect.min_y + rect.max_y) * 0.5 },
                    });
                    for lr in best.1..=best.3 {
                        for lc in best.2..=best.4 { in_comp[lr * lw + lc] = false; }
                    }
                } else { break; }
            }
        }
    }
    pockets.sort_by(|a, b| b.area_mm2.total_cmp(&a.area_mm2));
    pockets.truncate(18);
    (pockets, total_dead_area)
}

/// Computes a pocket-aware, perimeter-decoupled tight board envelope `(tight_w, tight_h)`:
/// 1) Never bakes old wide top-edge connector gaps into the interior X-span.
/// 2) Measures live 2D grid empty pockets (`>= 10 mm^2`) and applies a bounded width-first
///    squeeze when significant dead space remains so the next pre-routing pass collapses it.
pub fn propose_pocket_aware_board_shrink(
    model: &PcbSemanticModel,
    margin: f64,
    gap: f64,
    density: PlacementDensityMode,
) -> Option<(f64, f64)> {
    let bb = BoardGeometryEngine::audit_board_outline(model).bounding_box;
    let (cur_w, cur_h) = (bb.width(), bb.height());
    if cur_w < 18.0 || cur_h < 16.0 || model.footprints.len() < 4 { return None; }

    let (halo_w, halo_h, min_trim, max_fill) = match density {
        PlacementDensityMode::Compact => (0.5_f64, 0.4_f64, 1.5_f64, 0.72_f64),
        PlacementDensityMode::Balanced => (1.8_f64, 1.5_f64, 1.5_f64, 0.62_f64),
        PlacementDensityMode::Relaxed => (5.5_f64, 4.5_f64, 3.5_f64, 0.46_f64),
    };
    let (mut int_min_x, mut int_max_x) = (f64::INFINITY, f64::NEG_INFINITY);
    let (mut int_min_y, mut int_max_y) = (f64::INFINITY, f64::NEG_INFINITY);
    let (mut top_span_w, mut bot_span_w, mut top_band_h, mut bot_band_h) = (0.0_f64, 0.0_f64, 0.0_f64, 0.0_f64);
    let (mut left_span_h, mut right_span_h, mut left_band_w, mut right_band_w) = (0.0_f64, 0.0_f64, 0.0_f64, 0.0_f64);
    let (mut hole_dia, mut hole_count) = (0.0_f64, 0usize);
    let mut total_fp_area = 0.0_f64;
    let mut fcu_boxes = Vec::with_capacity(model.footprints.len());

    for fp in &model.footprints {
        if fp.exclude_from_pos_or_bom { continue; }
        let cl = classify_footprint(fp);
        let cb = courtyard_box(fp.x, fp.y, fp.rotation, fp);
        if fp.layer == "F.Cu" || has_tht_pad(fp) {
            fcu_boxes.extend(fp.world_sub_courtyard_boxes_on_layer(fp.x, fp.y, fp.rotation, &fp.layer));
        }
        match cl {
            FunctionalCluster::MechanicalLocked => {
                hole_dia = hole_dia.max(cb.width().max(cb.height()));
                hole_count += 1;
            }
            FunctionalCluster::RfWirelessModule => {
                let pb = body_box(fp.x, fp.y, fp.rotation, fp);
                top_span_w += pb.width() + gap + 0.4;
                top_band_h = top_band_h.max(pb.height());
                int_min_y = int_min_y.min(pb.min_y.max(bb.min_y));
                int_max_y = int_max_y.max(pb.max_y);
                total_fp_area += pb.width() * pb.height();
            }
            FunctionalCluster::EdgeConnector | FunctionalCluster::UserButton => {
                total_fp_area += fp.effective_courtyard_area();
                match infer_perimeter_edge(fp, cl, fp.x, fp.y, fp.rotation, &fp.layer, &bb) {
                    "top" => { top_span_w += cb.width() + gap + 0.8; top_band_h = top_band_h.max(cb.height()); }
                    "bottom" => { bot_span_w += cb.width() + gap + 1.0; bot_band_h = bot_band_h.max(cb.height()); }
                    "left" => { left_span_h += cb.height() + gap + 0.8; left_band_w = left_band_w.max(cb.width()); }
                    _ => { right_span_h += cb.height() + gap + 0.8; right_band_w = right_band_w.max(cb.width()); }
                }
            }
            _ => {
                int_min_x = int_min_x.min(cb.min_x); int_max_x = int_max_x.max(cb.max_x);
                int_min_y = int_min_y.min(cb.min_y); int_max_y = int_max_y.max(cb.max_y);
                total_fp_area += fp.effective_courtyard_area() + (cb.width() + cb.height()) * gap + gap * gap;
            }
        }
    }

    let corner_keep = if hole_count > 0 { (hole_dia + margin + 0.4).max(6.0) } else { margin + 0.8 };
    let occ_span_w = if int_min_x.is_finite() && int_max_x > int_min_x { int_max_x - int_min_x } else { 14.0 };
    let occ_span_h = if int_min_y.is_finite() && int_max_y > int_min_y { int_max_y - int_min_y } else { 14.0 };
    let left_pad = left_band_w.max(margin) + gap + 0.8;
    let right_pad = if right_band_w > 0.0 { right_band_w + gap + margin + 0.8 }
        else if hole_count >= 2 { (margin + 1.4).max(corner_keep * 0.50) }
        else { margin + 1.0 };

    let edge_min_w = (2.0 * corner_keep + top_span_w + 0.8).max(2.0 * corner_keep + bot_span_w + 0.8).max(22.0);
    let area_min_w = (total_fp_area / (cur_h.max(18.0) * max_fill)).max(22.0);
    let phys_min_w = edge_min_w.max(area_min_w).ceil();
    let mut req_w = (occ_span_w + left_pad + right_pad + halo_w).max(phys_min_w).ceil();

    let bot_clear = if bot_band_h > 0.0 {
        (bot_band_h + gap + 1.1).max(if hole_count >= 3 { hole_dia * 0.55 } else { 0.0 })
    } else if hole_count >= 3 { corner_keep } else { margin + 0.9 };
    let top_pad = if int_min_y.is_finite() { (int_min_y - bb.min_y).clamp(0.0, margin + 0.6) } else { top_band_h + margin };
    let edge_min_h = (2.0 * corner_keep + left_span_h + 0.8)
        .max(2.0 * corner_keep + right_span_h + 0.8)
        .max(top_band_h + bot_clear + margin + 3.0)
        .max(18.0);
    let area_min_h = (total_fp_area / (req_w.max(22.0) * max_fill)).max(18.0);
    let phys_min_h = edge_min_h.max(area_min_h).ceil();
    let mut req_h = (top_pad + occ_span_h + bot_clear + margin + 0.7 + halo_h).max(phys_min_h).ceil();

    if density != PlacementDensityMode::Relaxed {
        let (_, dead_pocket_area) = detect_pockets_on_grid(&fcu_boxes, &bb, margin, gap, &[]);
        if dead_pocket_area >= 20.0 {
            let squeeze_w = (dead_pocket_area / cur_h.max(20.0) * 0.78).clamp(2.0, 20.0);
            let target_w = (cur_w - squeeze_w).max(phys_min_w).ceil();
            if target_w < req_w { req_w = target_w; }
            if dead_pocket_area >= 40.0 && cur_h > cur_w * 0.82 {
                let squeeze_h = (dead_pocket_area / cur_w.max(20.0) * 0.70).clamp(1.5, 20.0);
                let target_h = (cur_h - squeeze_h).max(phys_min_h).ceil();
                if target_h < req_h { req_h = target_h; }
            }
        }
    }

    let (tight_w, tight_h) = (req_w.min(cur_w), req_h.min(cur_h));
    if (cur_w - tight_w) >= min_trim || (cur_h - tight_h) >= min_trim { Some((tight_w, tight_h)) } else { None }
}

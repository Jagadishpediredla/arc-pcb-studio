//! Clean-Room RUDY Routing Congestion Map & Pad-Level Prim MST Crossing Evaluator.
//!
//! Performance-engineered single-pass implementation (pure Rust, zero external crates):
//! - Hoists `(cos, sin)` once per footprint instead of per pad.
//! - Fuses RUDY 2D tile congestion overflow, weighted HPWL, and Prim's Manhattan MST
//!   airwire crossings into ONE pass over `states` with ONE net `HashMap`.

use std::collections::HashMap;

use crate::pcb::geometry::BoundingBox2D;
use crate::pcb::model::{PcbSemanticModel, Point2D};
use crate::pcb::placement_legalizer::PlacedState;

/// Composite routability metrics evaluated over a full board placement state.
#[derive(Debug, Clone, Copy, Default)]
pub(crate) struct RoutabilityMetrics {
    pub weighted_hpwl_mm: f64,
    pub mst_crossings: usize,
    pub rudy_overflow_mm: f64,
    pub composite_cost: f64,
}

/// Uniform 2D tile grid for RUDY congestion overflow estimation.
#[derive(Debug, Clone)]
pub(crate) struct RudyCongestionMap {
    pub origin_x: f64,
    pub origin_y: f64,
    pub tile_w: f64,
    pub tile_h: f64,
    pub cols: usize,
    pub rows: usize,
    pub track_capacity_per_tile: f64,
}

impl RudyCongestionMap {
    pub fn build(bbox: &BoundingBox2D, copper_layers: usize) -> Self {
        let bw = bbox.width().max(8.0);
        let bh = bbox.height().max(8.0);
        let cols = ((bw / 4.0).round() as usize).clamp(4, 24);
        let rows = ((bh / 4.0).round() as usize).clamp(4, 24);
        let tile_w = bw / (cols as f64);
        let tile_h = bh / (rows as f64);
        let signal_layers = copper_layers.clamp(2, 8) as f64;
        let tracks_x = (tile_h / 0.42) * 0.72 * (signal_layers * 0.5).max(1.0);
        let tracks_y = (tile_w / 0.42) * 0.72 * (signal_layers * 0.5).max(1.0);
        let track_capacity_per_tile = (tracks_x * tile_w + tracks_y * tile_h).max(4.0);
        Self {
            origin_x: bbox.min_x,
            origin_y: bbox.min_y,
            tile_w,
            tile_h,
            cols,
            rows,
            track_capacity_per_tile,
        }
    }
}

/// Returns true for power/ground pour nets that route via copper zones or wide buses.
pub(crate) fn is_power_or_gnd_net(model: &PcbSemanticModel, net_id: u32, fallback_name: &str) -> bool {
    if net_id <= 1 {
        return true;
    }
    if let Some(def) = model.nets.get(&net_id) {
        if def.is_power {
            return true;
        }
        return is_power_net_name(&def.name);
    }
    is_power_net_name(fallback_name)
}

fn is_power_net_name(raw: &str) -> bool {
    let u = raw.trim().to_ascii_uppercase();
    if u.is_empty() || u.starts_with("UNCONNECTED") {
        return true;
    }
    matches!(
        u.as_str(),
        "GND" | "AGND" | "DGND" | "PGND" | "VSS" | "VCC" | "VDD" | "3V3" | "+3V3" | "+3.3V"
            | "5V" | "+5V" | "VBUS" | "VBAT" | "VIN" | "V_IN" | "V_BAT" | "V_USB" | "PWR"
    ) || u.starts_with("GND")
        || u.ends_with("_GND")
        || u.starts_with("+3V")
        || u.starts_with("+5V")
        || u.starts_with("+12V")
        || u.starts_with("VCC_")
        || u.starts_with("VDD_")
}

#[inline]
pub(crate) fn rotated_pad_world(x: f64, y: f64, rot_deg: f64, rel_x: f64, rel_y: f64) -> Point2D {
    let rad = rot_deg.to_radians();
    let (cos, sin) = (rad.cos(), rad.sin());
    Point2D {
        x: x + rel_x * cos - rel_y * sin,
        y: y + rel_x * sin + rel_y * cos,
    }
}

#[inline]
fn cross_2d(o: Point2D, a: Point2D, b: Point2D) -> f64 {
    (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x)
}

fn segments_properly_intersect(a1: Point2D, a2: Point2D, b1: Point2D, b2: Point2D) -> bool {
    let eps = 1e-4;
    let (d1, d2) = (cross_2d(a1, a2, b1), cross_2d(a1, a2, b2));
    let (d3, d4) = (cross_2d(b1, b2, a1), cross_2d(b1, b2, a2));
    ((d1 > eps && d2 < -eps) || (d1 < -eps && d2 > eps))
        && ((d3 > eps && d4 < -eps) || (d3 < -eps && d4 > eps))
}

/// Single-pass, trig-hoisted full-board evaluator computing weighted HPWL, exact Prim's
/// Manhattan MST airwire crossings, and 2D RUDY routing congestion overflow simultaneously.
pub(crate) fn evaluate_layout_routability(
    model: &PcbSemanticModel,
    states: &[PlacedState],
    bbox: &BoundingBox2D,
) -> RoutabilityMetrics {
    let copper_layers = model
        .layers
        .iter()
        .filter(|l| l.canonical_name.ends_with(".Cu"))
        .count()
        .max(2);
    let map = RudyCongestionMap::build(bbox, copper_layers);
    let mut demand = vec![0.0_f64; map.cols * map.rows];
    let inv_tw = 1.0 / map.tile_w;
    let inv_th = 1.0 / map.tile_h;
    let max_col = (map.cols as isize) - 1;
    let max_row = (map.rows as isize) - 1;

    // Single net map storing (is_power, x0, y0, x1, y1, signal_pts).
    let mut net_data: HashMap<u32, (bool, f64, f64, f64, f64, Vec<Point2D>)> =
        HashMap::with_capacity(model.nets.len().max(16));

    for st in states {
        let fp = &model.footprints[st.fp_idx];
        let rad = st.rot.to_radians();
        let (cos, sin) = (rad.cos(), rad.sin());
        for pad in &fp.pads {
            if pad.net_id == 0 {
                continue;
            }
            let wx = st.x + pad.rel_x * cos - pad.rel_y * sin;
            let wy = st.y + pad.rel_x * sin + pad.rel_y * cos;
            let col = (((wx - map.origin_x) * inv_tw).floor() as isize).clamp(0, max_col) as usize;
            let row = (((wy - map.origin_y) * inv_th).floor() as isize).clamp(0, max_row) as usize;
            demand[row * map.cols + col] += 0.35;

            let e = net_data.entry(pad.net_id).or_insert_with(|| {
                let is_pwr = is_power_or_gnd_net(model, pad.net_id, &pad.net_name);
                (is_pwr, wx, wy, wx, wy, Vec::with_capacity(if is_pwr { 0 } else { 4 }))
            });
            e.1 = e.1.min(wx);
            e.2 = e.2.min(wy);
            e.3 = e.3.max(wx);
            e.4 = e.4.max(wy);
            if !e.0 && e.5.len() <= 20 {
                e.5.push(Point2D { x: wx, y: wy });
            }
        }
    }

    let mut weighted_hpwl_mm = 0.0_f64;
    let mut mst_segments: Vec<(u32, Point2D, Point2D)> = Vec::with_capacity(net_data.len() * 2);

    for (&net_id, &(is_pwr, x0, y0, x1, y1, ref pts)) in &net_data {
        let hpwl = (x1 - x0) + (y1 - y0);
        if is_pwr {
            if hpwl > 0.05 {
                weighted_hpwl_mm += hpwl * 0.22;
            }
            continue;
        }
        let pin_cnt = pts.len();
        if pin_cnt < 2 {
            continue;
        }
        weighted_hpwl_mm += hpwl;

        // RUDY tile demand accumulation for signal nets (2..=20 pins).
        if pin_cnt <= 20 && hpwl >= 0.25 {
            let (bx0, by0, bx1, by1) = (x0 - 0.6, y0 - 0.6, x1 + 0.6, y1 + 0.6);
            let steiner = 1.0 + 0.14 * ((pin_cnt.saturating_sub(2)) as f64).min(6.0);
            let wire_per_area = (hpwl * steiner) / ((bx1 - bx0).max(1.2) * (by1 - by0).max(1.2));
            let c0 = (((bx0 - map.origin_x) * inv_tw).floor() as isize).clamp(0, max_col) as usize;
            let c1 = (((bx1 - map.origin_x) * inv_tw).floor() as isize).clamp(0, max_col) as usize;
            let r0 = (((by0 - map.origin_y) * inv_th).floor() as isize).clamp(0, max_row) as usize;
            let r1 = (((by1 - map.origin_y) * inv_th).floor() as isize).clamp(0, max_row) as usize;
            for r in r0..=r1 {
                let ty0 = map.origin_y + (r as f64) * map.tile_h;
                let oy = (by1.min(ty0 + map.tile_h) - by0.max(ty0)).max(0.0);
                if oy <= 0.0 { continue; }
                for c in c0..=c1 {
                    let tx0 = map.origin_x + (c as f64) * map.tile_w;
                    let ox = (bx1.min(tx0 + map.tile_w) - bx0.max(tx0)).max(0.0);
                    if ox > 0.0 {
                        demand[r * map.cols + c] += wire_per_area * (ox * oy);
                    }
                }
            }
        }

        // Exact Prim's Manhattan MST segments for signal nets (2..=16 pins).
        if pin_cnt <= 16 {
            let n = pin_cnt;
            let mut in_tree = [false; 16];
            let mut min_dist = [f64::INFINITY; 16];
            let mut parent = [0usize; 16];
            in_tree[0] = true;
            for j in 1..n {
                min_dist[j] = (pts[0].x - pts[j].x).abs() + (pts[0].y - pts[j].y).abs();
            }
            for _ in 1..n {
                let mut best_u = n;
                let mut best_d = f64::INFINITY;
                for j in 0..n {
                    if !in_tree[j] && min_dist[j] < best_d {
                        best_d = min_dist[j];
                        best_u = j;
                    }
                }
                if best_u >= n { break; }
                in_tree[best_u] = true;
                let (p_a, p_b) = (pts[parent[best_u]], pts[best_u]);
                if (p_a.x - p_b.x).abs() + (p_a.y - p_b.y).abs() > 0.25 {
                    mst_segments.push((net_id, p_a, p_b));
                }
                for j in 0..n {
                    if !in_tree[j] {
                        let d = (pts[best_u].x - pts[j].x).abs() + (pts[best_u].y - pts[j].y).abs();
                        if d < min_dist[j] {
                            min_dist[j] = d;
                            parent[j] = best_u;
                        }
                    }
                }
            }
        }
    }

    let mut mst_crossings = 0usize;
    let limit = mst_segments.len().min(180);
    for i in 0..limit {
        let (na, a1, a2) = mst_segments[i];
        let (ax0, ax1) = (a1.x.min(a2.x), a1.x.max(a2.x));
        let (ay0, ay1) = (a1.y.min(a2.y), a1.y.max(a2.y));
        for j in (i + 1)..limit {
            let (nb, b1, b2) = mst_segments[j];
            if na == nb
                || ax1 < b1.x.min(b2.x)
                || b1.x.max(b2.x) < ax0
                || ay1 < b1.y.min(b2.y)
                || b1.y.max(b2.y) < ay0
            {
                continue;
            }
            if segments_properly_intersect(a1, a2, b1, b2) {
                mst_crossings += 1;
            }
        }
    }

    let rudy_overflow_mm: f64 = demand
        .iter()
        .map(|&d| (d - map.track_capacity_per_tile).max(0.0))
        .sum();
    let composite_cost =
        weighted_hpwl_mm + (mst_crossings as f64) * 4.5 + rudy_overflow_mm * 18.0;

    RoutabilityMetrics {
        weighted_hpwl_mm,
        mst_crossings,
        rudy_overflow_mm,
        composite_cost,
    }
}

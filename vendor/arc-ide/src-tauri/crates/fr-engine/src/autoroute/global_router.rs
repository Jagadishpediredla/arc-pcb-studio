//! Coarse 2D G-Cell Global Router with Vectorized Prefix-Sum L/Z-Pattern Routing
//! and PathFinder Negotiated Congestion.
//!
//! Computes fast per-connection routing corridors (`IntBox`, 4 G-Cell margin) in
//! under 1-2 ms so detailed polygon expansion (`MazeSearchEngine`) only searches
//! inside the guided corridor instead of brute-forcing the entire board.

use std::collections::HashMap;

use fr_geom::int_box::IntBox;

use crate::board::{ItemKey, RoutingBoard};
use crate::ids::NetNo;

/// Coarse grid dimension cap (64x64 = 4,096 cells -> fits in L1/L2 cache).
const MAX_GRID_DIM: usize = 64;
const MIN_GRID_DIM: usize = 8;
/// PathFinder history accumulation factor per iteration.
const HISTORY_ALPHA: f32 = 1.25;
const NEGOTIATION_ITERS: usize = 3;

#[derive(Clone, Debug)]
pub struct GlobalGuideMap {
    /// Per `ItemId.0`: guided search corridor in board coordinates.
    pub corridors: HashMap<i32, IntBox>,
    /// Per `ItemId.0`: tight connection bounding box (for MIS conflict graph).
    pub conn_boxes: HashMap<i32, IntBox>,
}

struct GCellGrid {
    gx: usize,
    gy: usize,
    min_x: i64,
    min_y: i64,
    cell_w: i64,
    cell_h: i64,
    capacity: Vec<f32>,
    usage: Vec<f32>,
    history: Vec<f32>,
    cost: Vec<f32>,
    row_pref: Vec<f32>,
    col_pref: Vec<f32>,
}

impl GCellGrid {
    fn new(bb: &IntBox, gx: usize, gy: usize) -> Self {
        let w = (bb.ur.x as i64 - bb.ll.x as i64).max(1);
        let h = (bb.ur.y as i64 - bb.ll.y as i64).max(1);
        let cell_w = (w / gx as i64).max(1);
        let cell_h = (h / gy as i64).max(1);
        let n = gx * gy;
        Self {
            gx,
            gy,
            min_x: bb.ll.x as i64,
            min_y: bb.ll.y as i64,
            cell_w,
            cell_h,
            capacity: vec![4.0; n],
            usage: vec![0.0; n],
            history: vec![0.0; n],
            cost: vec![1.0; n],
            row_pref: vec![0.0; (gx + 1) * gy],
            col_pref: vec![0.0; (gy + 1) * gx],
        }
    }

    #[inline]
    fn to_gx(&self, x: i32) -> usize {
        ((x as i64 - self.min_x) / self.cell_w).clamp(0, (self.gx - 1) as i64) as usize
    }

    #[inline]
    fn to_gy(&self, y: i32) -> usize {
        ((y as i64 - self.min_y) / self.cell_h).clamp(0, (self.gy - 1) as i64) as usize
    }

    #[inline]
    fn idx(&self, x: usize, y: usize) -> usize {
        y * self.gx + x
    }

    /// Vectorized cost & prefix-sum rebuild (pure contiguous f32 slices).
    fn rebuild_costs_and_prefix_sums(&mut self) {
        for i in 0..self.cost.len() {
            let overflow = (self.usage[i] - self.capacity[i]).max(0.0);
            self.cost[i] = 1.0 + self.history[i] * (1.0 + overflow) + overflow * 2.0;
        }
        for y in 0..self.gy {
            let row_off = y * self.gx;
            let pref_off = y * (self.gx + 1);
            let mut acc = 0.0f32;
            self.row_pref[pref_off] = 0.0;
            for x in 0..self.gx {
                acc += self.cost[row_off + x];
                self.row_pref[pref_off + x + 1] = acc;
            }
        }
        for x in 0..self.gx {
            let pref_off = x * (self.gy + 1);
            let mut acc = 0.0f32;
            self.col_pref[pref_off] = 0.0;
            for y in 0..self.gy {
                acc += self.cost[y * self.gx + x];
                self.col_pref[pref_off + y + 1] = acc;
            }
        }
    }

    #[inline]
    fn h_span_cost(&self, y: usize, x0: usize, x1: usize) -> f32 {
        let (lo, hi) = if x0 <= x1 { (x0, x1) } else { (x1, x0) };
        let off = y * (self.gx + 1);
        self.row_pref[off + hi + 1] - self.row_pref[off + lo]
    }

    #[inline]
    fn v_span_cost(&self, x: usize, y0: usize, y1: usize) -> f32 {
        let (lo, hi) = if y0 <= y1 { (y0, y1) } else { (y1, y0) };
        let off = x * (self.gy + 1);
        self.col_pref[off + hi + 1] - self.col_pref[off + lo]
    }

    fn best_pattern(&self, sx: usize, sy: usize, tx: usize, ty: usize) -> (bool, usize) {
        let (x0, x1) = if sx <= tx { (sx, tx) } else { (tx, sx) };
        let (y0, y1) = if sy <= ty { (sy, ty) } else { (ty, sy) };

        let mut best_cost = f32::MAX;
        let mut best_hvh = true;
        let mut best_bend = sx;

        for bx in x0..=x1 {
            let c = self.h_span_cost(sy, sx, bx)
                + self.v_span_cost(bx, sy, ty)
                + self.h_span_cost(ty, bx, tx);
            if c < best_cost {
                best_cost = c;
                best_hvh = true;
                best_bend = bx;
            }
        }
        for by in y0..=y1 {
            let c = self.v_span_cost(sx, sy, by)
                + self.h_span_cost(by, sx, tx)
                + self.v_span_cost(tx, by, ty);
            if c < best_cost {
                best_cost = c;
                best_hvh = false;
                best_bend = by;
            }
        }
        (best_hvh, best_bend)
    }

    fn add_pattern_usage(&mut self, sx: usize, sy: usize, tx: usize, ty: usize, hvh: bool, bend: usize, delta: f32) {
        if hvh {
            let (ax, bx) = if sx <= bend { (sx, bend) } else { (bend, sx) };
            for x in ax..=bx {
                let i = self.idx(x, sy);
                self.usage[i] += delta;
            }
            let (ay, by) = if sy <= ty { (sy, ty) } else { (ty, sy) };
            for y in ay..=by {
                let i = self.idx(bend, y);
                self.usage[i] += delta;
            }
            let (cx, dx) = if bend <= tx { (bend, tx) } else { (tx, bend) };
            for x in cx..=dx {
                let i = self.idx(x, ty);
                self.usage[i] += delta;
            }
        } else {
            let (ay, by) = if sy <= bend { (sy, bend) } else { (bend, sy) };
            for y in ay..=by {
                let i = self.idx(sx, y);
                self.usage[i] += delta;
            }
            let (ax, bx) = if sx <= tx { (sx, tx) } else { (tx, sx) };
            for x in ax..=bx {
                let i = self.idx(x, bend);
                self.usage[i] += delta;
            }
            let (cy, dy) = if bend <= ty { (bend, ty) } else { (ty, bend) };
            for y in cy..=dy {
                let i = self.idx(tx, y);
                self.usage[i] += delta;
            }
        }
    }

    fn update_history(&mut self) {
        for i in 0..self.usage.len() {
            let overflow = (self.usage[i] - self.capacity[i]).max(0.0);
            if overflow > 0.0 {
                self.history[i] += HISTORY_ALPHA * overflow;
            }
        }
    }
}

struct NetConn {
    item_id: i32,
    sx: usize,
    sy: usize,
    tx: usize,
    ty: usize,
    raw_box: IntBox,
}

/// Computes coarse G-Cell global routing corridors for all unrouted items on `board`.
pub fn compute_global_guides(board: &RoutingBoard, items: &[ItemKey]) -> GlobalGuideMap {
    let bb = board.bounding_box;
    let bw = (bb.ur.x as i64 - bb.ll.x as i64).max(1);
    let bh = (bb.ur.y as i64 - bb.ll.y as i64).max(1);
    let cell_target = (board.communication.get_resolution(crate::structure::Unit::Mm).max(1.0) * 1.5).round().max(1.0) as i64;
    let gx = ((bw / cell_target).clamp(MIN_GRID_DIM as i64, MAX_GRID_DIM as i64)) as usize;
    let gy = ((bh / cell_target).clamp(MIN_GRID_DIM as i64, MAX_GRID_DIM as i64)) as usize;

    let mut grid = GCellGrid::new(&bb, gx, gy);

    for k in board.get_items() {
        let it = board.item(k);
        if it.is_pin() || !it.is_routable() {
            let ib = it.bounding_box(board);
            let x0 = grid.to_gx(ib.ll.x);
            let y0 = grid.to_gy(ib.ll.y);
            let x1 = grid.to_gx(ib.ur.x);
            let y1 = grid.to_gy(ib.ur.y);
            for y in y0..=y1 {
                for x in x0..=x1 {
                    let i = grid.idx(x, y);
                    grid.capacity[i] = (grid.capacity[i] - 0.5).max(1.0);
                }
            }
        }
    }

    let mut conns: Vec<NetConn> = Vec::with_capacity(items.len());
    let mut conn_boxes: HashMap<i32, IntBox> = HashMap::with_capacity(items.len());

    for &k in items {
        let it = board.item(k);
        if it.net_count() == 0 {
            continue;
        }
        let id = it.id().0;
        let net: NetNo = it.net_number(0);
        let sbb = it.bounding_box(board);
        let scx = ((sbb.ll.x as i64 + sbb.ur.x as i64) / 2) as i32;
        let scy = ((sbb.ll.y as i64 + sbb.ur.y as i64) / 2) as i32;

        let unconn = board.unconnected_set(k, net);
        let mut best_d2 = i64::MAX;
        let mut best_tbb = sbb;
        for uk in unconn.iter() {
            let uit = board.item(uk);
            if uit.is_conduction_area() {
                continue;
            }
            let ubb = uit.bounding_box(board);
            let ucx = (ubb.ll.x as i64 + ubb.ur.x as i64) / 2;
            let ucy = (ubb.ll.y as i64 + ubb.ur.y as i64) / 2;
            let dx = ucx - scx as i64;
            let dy = ucy - scy as i64;
            let d2 = dx.saturating_mul(dx).saturating_add(dy.saturating_mul(dy));
            if d2 < best_d2 {
                best_d2 = d2;
                best_tbb = ubb;
            }
        }

        let tcx = ((best_tbb.ll.x as i64 + best_tbb.ur.x as i64) / 2) as i32;
        let tcy = ((best_tbb.ll.y as i64 + best_tbb.ur.y as i64) / 2) as i32;
        let raw_box = IntBox::new(
            sbb.ll.x.min(best_tbb.ll.x),
            sbb.ll.y.min(best_tbb.ll.y),
            sbb.ur.x.max(best_tbb.ur.x),
            sbb.ur.y.max(best_tbb.ur.y),
        );
        conn_boxes.insert(id, raw_box);
        conns.push(NetConn {
            item_id: id,
            sx: grid.to_gx(scx),
            sy: grid.to_gy(scy),
            tx: grid.to_gx(tcx),
            ty: grid.to_gy(tcy),
            raw_box,
        });
    }

    let mut chosen: Vec<(bool, usize)> = vec![(true, 0); conns.len()];
    for iter in 0..NEGOTIATION_ITERS {
        grid.usage.fill(0.0);
        grid.rebuild_costs_and_prefix_sums();
        for (idx, c) in conns.iter().enumerate() {
            let pat = grid.best_pattern(c.sx, c.sy, c.tx, c.ty);
            chosen[idx] = pat;
            grid.add_pattern_usage(c.sx, c.sy, c.tx, c.ty, pat.0, pat.1, 1.0);
        }
        if iter + 1 < NEGOTIATION_ITERS {
            grid.update_history();
        }
    }

    // Build guided corridor IntBox per connection (expanded by 4 G-Cells margin).
    let pad_x = (grid.cell_w * 4) as i32;
    let pad_y = (grid.cell_h * 4) as i32;
    let mut corridors: HashMap<i32, IntBox> = HashMap::with_capacity(conns.len());
    for (idx, c) in conns.iter().enumerate() {
        let (hvh, bend) = chosen[idx];
        let mut gx_min = c.sx.min(c.tx);
        let mut gx_max = c.sx.max(c.tx);
        let mut gy_min = c.sy.min(c.ty);
        let mut gy_max = c.sy.max(c.ty);
        if hvh {
            gx_min = gx_min.min(bend);
            gx_max = gx_max.max(bend);
        } else {
            gy_min = gy_min.min(bend);
            gy_max = gy_max.max(bend);
        }
        let wx0 = (grid.min_x + gx_min as i64 * grid.cell_w) as i32;
        let wy0 = (grid.min_y + gy_min as i64 * grid.cell_h) as i32;
        let wx1 = (grid.min_x + (gx_max as i64 + 1) * grid.cell_w) as i32;
        let wy1 = (grid.min_y + (gy_max as i64 + 1) * grid.cell_h) as i32;
        let corridor = IntBox::new(
            c.raw_box.ll.x.min(wx0).saturating_sub(pad_x).max(bb.ll.x),
            c.raw_box.ll.y.min(wy0).saturating_sub(pad_y).max(bb.ll.y),
            c.raw_box.ur.x.max(wx1).saturating_add(pad_x).min(bb.ur.x),
            c.raw_box.ur.y.max(wy1).saturating_add(pad_y).min(bb.ur.y),
        );
        corridors.insert(c.item_id, corridor);
    }

    GlobalGuideMap { corridors, conn_boxes }
}

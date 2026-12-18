//! Fast Spatial-Grid Octilinear Multi-Layer A* Pathfinder for Incremental & Rescue PCB Routing.

use crate::pcb::geometry::{
    point_in_polygon, point_to_pad_distance, segment_to_pad_distance,
    BoardGeometryEngine, BoundingBox2D,
};
use crate::pcb::model::{
    CopperZoneSemantic, PcbBoard, Point2D, TrackSegmentSemantic, ViaSemantic,
};
use std::cmp::Ordering;
use std::collections::{BinaryHeap, HashMap, HashSet};

#[derive(Clone)]
pub(crate) struct ForeignPad {
    pub net_id: u32,
    pub center: Point2D,
    pub width: f64,
    pub height: f64,
    pub rotation: f64,
    pub shape: String,
    pub is_tht: bool,
    pub layers: Vec<String>,
    pub bbox: BoundingBox2D,
}

#[derive(Clone, Copy)]
struct AStarEntry {
    f_mm: f64,
    g_mm: f64,
    idx: usize,
}

impl PartialEq for AStarEntry {
    fn eq(&self, other: &Self) -> bool { self.f_mm == other.f_mm }
}
impl Eq for AStarEntry {}
impl PartialOrd for AStarEntry {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> { Some(self.cmp(other)) }
}
impl Ord for AStarEntry {
    fn cmp(&self, other: &Self) -> Ordering {
        other.f_mm.partial_cmp(&self.f_mm).unwrap_or(Ordering::Equal)
    }
}

#[derive(Clone)]
struct AStarNode {
    gx: i32,
    gy: i32,
    layer_idx: usize,
    dir: u8,
    pos: Point2D,
    parent: Option<usize>,
}

fn via_touches_layer(v: &ViaSemantic, layer: &str) -> bool {
    let (ref a, ref b) = v.layers;
    (a == "F.Cu" && b == "B.Cu") || (a == "B.Cu" && b == "F.Cu") || a == layer || b == layer
}

pub(crate) struct ObstacleView<'a> {
    bounds: BoundingBox2D,
    pads: Vec<&'a ForeignPad>,
    segs: Vec<&'a TrackSegmentSemantic>,
    vias: Vec<&'a ViaSemantic>,
    keepouts: Vec<&'a CopperZoneSemantic>,
    // Flat 2.0mm uniform spatial grid for O(1) local clearance queries (200x+ faster than linear scan)
    grid_min_x: f64,
    grid_min_y: f64,
    inv_cell: f64,
    cols: usize,
    rows: usize,
    pad_cells: Vec<Vec<u32>>,
    seg_cells: Vec<Vec<u32>>,
    via_cells: Vec<Vec<u32>>,
}

impl<'a> ObstacleView<'a> {
    #[inline]
    fn cell_range(&self, min_x: f64, min_y: f64, max_x: f64, max_y: f64) -> (usize, usize, usize, usize) {
        let cx0 = (((min_x - self.grid_min_x) * self.inv_cell).floor() as isize).clamp(0, (self.cols - 1) as isize) as usize;
        let cx1 = (((max_x - self.grid_min_x) * self.inv_cell).floor() as isize).clamp(0, (self.cols - 1) as isize) as usize;
        let cy0 = (((min_y - self.grid_min_y) * self.inv_cell).floor() as isize).clamp(0, (self.rows - 1) as isize) as usize;
        let cy1 = (((max_y - self.grid_min_y) * self.inv_cell).floor() as isize).clamp(0, (self.rows - 1) as isize) as usize;
        (cx0, cx1, cy0, cy1)
    }

    pub(crate) fn build(
        board_bounds: BoundingBox2D,
        window: BoundingBox2D,
        active_net: u32,
        all_pads: &'a [ForeignPad],
        all_segs: &'a [TrackSegmentSemantic],
        all_vias: &'a [ViaSemantic],
        board: &'a PcbBoard,
    ) -> Self {
        let pads: Vec<&'a ForeignPad> = all_pads
            .iter()
            .filter(|p| {
                p.net_id != active_net
                    && p.bbox.max_x >= window.min_x && p.bbox.min_x <= window.max_x
                    && p.bbox.max_y >= window.min_y && p.bbox.min_y <= window.max_y
            })
            .collect();
        let segs: Vec<&'a TrackSegmentSemantic> = all_segs
            .iter()
            .filter(|s| {
                s.net_id != active_net && s.net_id > 0
                    && s.start.x.max(s.end.x) >= window.min_x && s.start.x.min(s.end.x) <= window.max_x
                    && s.start.y.max(s.end.y) >= window.min_y && s.start.y.min(s.end.y) <= window.max_y
            })
            .collect();
        let vias: Vec<&'a ViaSemantic> = all_vias
            .iter()
            .filter(|v| {
                v.net_id != active_net && v.net_id > 0
                    && v.pos.x + v.size >= window.min_x && v.pos.x - v.size <= window.max_x
                    && v.pos.y + v.size >= window.min_y && v.pos.y - v.size <= window.max_y
            })
            .collect();
        let keepouts = board.zones.iter().filter(|z| z.is_keepout && z.outline_pts.len() >= 3).collect();
        let search_bounds = BoundingBox2D {
            min_x: board_bounds.min_x.max(window.min_x),
            min_y: board_bounds.min_y.max(window.min_y),
            max_x: board_bounds.max_x.min(window.max_x),
            max_y: board_bounds.max_y.min(window.max_y),
        };
        let cell_mm = 2.0_f64;
        let grid_min_x = search_bounds.min_x - 2.0;
        let grid_min_y = search_bounds.min_y - 2.0;
        let span_x = (search_bounds.max_x - search_bounds.min_x + 4.0).max(cell_mm);
        let span_y = (search_bounds.max_y - search_bounds.min_y + 4.0).max(cell_mm);
        let cols = ((span_x / cell_mm).ceil() as usize).clamp(1, 256);
        let rows = ((span_y / cell_mm).ceil() as usize).clamp(1, 256);
        let eff_cell_x = span_x / cols as f64;
        let eff_cell_y = span_y / rows as f64;
        let eff_cell = eff_cell_x.max(eff_cell_y).max(cell_mm);
        let inv_cell = 1.0 / eff_cell;
        let cols = ((span_x * inv_cell).ceil() as usize).clamp(1, 256);
        let rows = ((span_y * inv_cell).ceil() as usize).clamp(1, 256);
        let n_cells = cols * rows;

        let mut view = Self {
            bounds: search_bounds,
            pads,
            segs,
            vias,
            keepouts,
            grid_min_x,
            grid_min_y,
            inv_cell,
            cols,
            rows,
            pad_cells: vec![Vec::new(); n_cells],
            seg_cells: vec![Vec::new(); n_cells],
            via_cells: vec![Vec::new(); n_cells],
        };

        for (i, p) in view.pads.iter().enumerate() {
            let (cx0, cx1, cy0, cy1) = view.cell_range(p.bbox.min_x, p.bbox.min_y, p.bbox.max_x, p.bbox.max_y);
            let idx = i as u32;
            for cy in cy0..=cy1 {
                let row_off = cy * cols;
                for cx in cx0..=cx1 {
                    view.pad_cells[row_off + cx].push(idx);
                }
            }
        }
        for (i, s) in view.segs.iter().enumerate() {
            let hw = s.width * 0.5;
            let (cx0, cx1, cy0, cy1) = view.cell_range(
                s.start.x.min(s.end.x) - hw,
                s.start.y.min(s.end.y) - hw,
                s.start.x.max(s.end.x) + hw,
                s.start.y.max(s.end.y) + hw,
            );
            let idx = i as u32;
            for cy in cy0..=cy1 {
                let row_off = cy * cols;
                for cx in cx0..=cx1 {
                    view.seg_cells[row_off + cx].push(idx);
                }
            }
        }
        for (i, v) in view.vias.iter().enumerate() {
            let vr = v.size * 0.5;
            let (cx0, cx1, cy0, cy1) = view.cell_range(v.pos.x - vr, v.pos.y - vr, v.pos.x + vr, v.pos.y + vr);
            let idx = i as u32;
            for cy in cy0..=cy1 {
                let row_off = cy * cols;
                for cx in cx0..=cx1 {
                    view.via_cells[row_off + cx].push(idx);
                }
            }
        }
        view
    }

    #[inline]
    fn point_in_bounds(&self, p: Point2D, margin: f64) -> bool {
        p.x >= self.bounds.min_x + margin
            && p.x <= self.bounds.max_x - margin
            && p.y >= self.bounds.min_y + margin
            && p.y <= self.bounds.max_y - margin
    }

    pub(crate) fn seg_clear(&self, a: Point2D, b: Point2D, layer: &str, width: f64, clearance: f64) -> bool {
        let hw = width * 0.5;
        if !self.point_in_bounds(a, hw) || !self.point_in_bounds(b, hw) {
            return false;
        }
        let smin_x = a.x.min(b.x) - hw - clearance;
        let smax_x = a.x.max(b.x) + hw + clearance;
        let smin_y = a.y.min(b.y) - hw - clearance;
        let smax_y = a.y.max(b.y) + hw + clearance;
        let (cx0, cx1, cy0, cy1) = self.cell_range(smin_x, smin_y, smax_x, smax_y);

        for cy in cy0..=cy1 {
            let row_off = cy * self.cols;
            for cx in cx0..=cx1 {
                let cidx = row_off + cx;
                for &pi in &self.pad_cells[cidx] {
                    let p = self.pads[pi as usize];
                    if !p.is_tht && !p.layers.iter().any(|l| l == layer || l == "*.Cu") { continue; }
                    if p.bbox.max_x < smin_x || p.bbox.min_x > smax_x || p.bbox.max_y < smin_y || p.bbox.min_y > smax_y { continue; }
                    let d = segment_to_pad_distance(a, b, p.center, p.width, p.height, p.rotation, &p.shape);
                    if d - hw < clearance - 0.002 { return false; }
                }
                for &si in &self.seg_cells[cidx] {
                    let s = self.segs[si as usize];
                    if s.layer != layer { continue; }
                    let shw = s.width * 0.5;
                    if s.start.x.max(s.end.x) + shw < smin_x || s.start.x.min(s.end.x) - shw > smax_x
                        || s.start.y.max(s.end.y) + shw < smin_y || s.start.y.min(s.end.y) - shw > smax_y {
                        continue;
                    }
                    let d = BoardGeometryEngine::segment_to_segment_distance(a, b, s.start, s.end);
                    if d - hw - shw < clearance - 0.002 { return false; }
                }
                for &vi in &self.via_cells[cidx] {
                    let v = self.vias[vi as usize];
                    if !via_touches_layer(v, layer) { continue; }
                    let vr = v.size * 0.5;
                    if v.pos.x + vr < smin_x || v.pos.x - vr > smax_x || v.pos.y + vr < smin_y || v.pos.y - vr > smax_y { continue; }
                    let d = BoardGeometryEngine::point_to_segment_distance(v.pos, a, b);
                    if d - hw - vr < clearance - 0.002 { return false; }
                }
            }
        }
        for k in &self.keepouts {
            if !k.keepout_no_tracks { continue; }
            if k.layer != "*.Cu" && !k.layer.is_empty() && k.layer != layer { continue; }
            let mid = Point2D { x: (a.x + b.x) * 0.5, y: (a.y + b.y) * 0.5 };
            if point_in_polygon(a, &k.outline_pts) || point_in_polygon(b, &k.outline_pts) || point_in_polygon(mid, &k.outline_pts) {
                return false;
            }
        }
        true
    }

    pub(crate) fn via_clear(&self, p: Point2D, via_size: f64, clearance: f64) -> bool {
        let vr = via_size * 0.5;
        if !self.point_in_bounds(p, vr) { return false; }
        let r_q = vr + clearance;
        let (cx0, cx1, cy0, cy1) = self.cell_range(p.x - r_q, p.y - r_q, p.x + r_q, p.y + r_q);

        for cy in cy0..=cy1 {
            let row_off = cy * self.cols;
            for cx in cx0..=cx1 {
                let cidx = row_off + cx;
                for &pi in &self.pad_cells[cidx] {
                    let pad = self.pads[pi as usize];
                    let d = point_to_pad_distance(p, pad.center, pad.width, pad.height, pad.rotation, &pad.shape);
                    if d - vr < clearance - 0.002 { return false; }
                }
                for &si in &self.seg_cells[cidx] {
                    let s = self.segs[si as usize];
                    let d = BoardGeometryEngine::point_to_segment_distance(p, s.start, s.end);
                    if d - vr - s.width * 0.5 < clearance - 0.002 { return false; }
                }
                for &vi in &self.via_cells[cidx] {
                    let v = self.vias[vi as usize];
                    if p.dist(v.pos) - vr - v.size * 0.5 < clearance - 0.002 { return false; }
                }
            }
        }
        for k in &self.keepouts {
            if k.keepout_no_vias && point_in_polygon(p, &k.outline_pts) { return false; }
        }
        true
    }

    pub(crate) fn pad_crowding(&self, p: Point2D, radius: f64) -> usize {
        let (cx0, cx1, cy0, cy1) = self.cell_range(p.x - radius, p.y - radius, p.x + radius, p.y + radius);
        let mut seen = HashSet::new();
        for cy in cy0..=cy1 {
            let row_off = cy * self.cols;
            for cx in cx0..=cx1 {
                for &pi in &self.pad_cells[row_off + cx] {
                    if self.pads[pi as usize].center.dist(p) <= radius {
                        seen.insert(pi);
                    }
                }
            }
        }
        seen.len()
    }
}

fn try_direct_dogleg(a: Point2D, b: Point2D, layer: &str, width: f64, clr: f64, obs: &ObstacleView<'_>) -> Option<Vec<Point2D>> {
    if a.dist(b) < 0.002 { return Some(vec![a, b]); }
    let dx = b.x - a.x;
    let dy = b.y - a.y;
    let adx = dx.abs();
    let ady = dy.abs();
    if adx < 0.01 || ady < 0.01 || (adx - ady).abs() < 0.01 {
        if obs.seg_clear(a, b, layer, width, clr) { return Some(vec![a, b]); }
    }
    let diag = adx.min(ady);
    if diag >= 0.01 {
        let e1 = Point2D { x: a.x + dx.signum() * diag, y: a.y + dy.signum() * diag };
        if obs.seg_clear(a, e1, layer, width, clr) && obs.seg_clear(e1, b, layer, width, clr) {
            return Some(vec![a, e1, b]);
        }
        let e2 = Point2D { x: b.x - dx.signum() * diag, y: b.y - dy.signum() * diag };
        if obs.seg_clear(a, e2, layer, width, clr) && obs.seg_clear(e2, b, layer, width, clr) {
            return Some(vec![a, e2, b]);
        }
    }
    // Orthogonal L-entry fallback: essential for 0.5mm-pitch QFN/USB-C pads where 45-deg clips neighbor pads
    let l1 = Point2D { x: b.x, y: a.y };
    if obs.seg_clear(a, l1, layer, width, clr) && obs.seg_clear(l1, b, layer, width, clr) {
        return Some(vec![a, l1, b]);
    }
    let l2 = Point2D { x: a.x, y: b.y };
    if obs.seg_clear(a, l2, layer, width, clr) && obs.seg_clear(l2, b, layer, width, clr) {
        return Some(vec![a, l2, b]);
    }
    None
}

const DIRS: [(i32, i32, f64); 8] = [
    (1, 0, 1.0), (1, 1, std::f64::consts::SQRT_2), (0, 1, 1.0), (-1, 1, std::f64::consts::SQRT_2),
    (-1, 0, 1.0), (-1, -1, std::f64::consts::SQRT_2), (0, -1, 1.0), (1, -1, std::f64::consts::SQRT_2),
];

#[derive(Clone, Copy)]
pub(crate) struct AStarRouteConfig {
    pub step_mm: f64,
    pub allow_vias: bool,
    pub max_expansions: usize,
    pub allow_90_turns: bool,
    pub via_cost_mm: f64,
    pub deadline: Option<std::time::Instant>,
}

pub(crate) fn route_astar_pair(
    start: Point2D,
    goal: Point2D,
    start_layers: &[String],
    goal_layers: &[String],
    board_layers: &[String],
    width: f64,
    via_size: f64,
    clr: f64,
    cfg: AStarRouteConfig,
    obs: &ObstacleView<'_>,
) -> Option<(Vec<(Point2D, Point2D, String)>, Vec<Point2D>)> {
    let (start, goal, start_layers, goal_layers) = if obs.pad_crowding(goal, 1.4) > obs.pad_crowding(start, 1.4) {
        (goal, start, goal_layers, start_layers)
    } else {
        (start, goal, start_layers, goal_layers)
    };
    let step_mm = cfg.step_mm;
    let allow_vias = cfg.allow_vias;
    let start_l_idx: Vec<usize> = start_layers.iter().filter_map(|l| board_layers.iter().position(|bl| bl == l)).collect();
    let goal_l_set: HashSet<usize> = goal_layers.iter().filter_map(|l| board_layers.iter().position(|bl| bl == l)).collect();
    if start_l_idx.is_empty() || goal_l_set.is_empty() { return None; }

    for &li in &start_l_idx {
        if goal_l_set.contains(&li) {
            if let Some(pts) = try_direct_dogleg(start, goal, &board_layers[li], width, clr, obs) {
                let segs: Vec<_> = pts.windows(2).filter(|w| w[0].dist(w[1]) >= 0.002).map(|w| (w[0], w[1], board_layers[li].clone())).collect();
                if !segs.is_empty() || start.dist(goal) < 0.002 {
                    return Some((segs, Vec::new()));
                }
            }
        }
    }

    // Fast 1-via L-bridge attempt across any layer pair when direct same-layer path is blocked
    if allow_vias && board_layers.len() > 1 {
        let mid_cands = [
            Point2D { x: goal.x, y: start.y },
            Point2D { x: start.x, y: goal.y },
            Point2D { x: (start.x + goal.x) * 0.5, y: (start.y + goal.y) * 0.5 },
        ];
        for vp in mid_cands {
            if vp.dist(start) < 0.15 || vp.dist(goal) < 0.15 { continue; }
            if !obs.via_clear(vp, via_size, clr) { continue; }
            for &ls in &start_l_idx {
                if let Some(pts1) = try_direct_dogleg(start, vp, &board_layers[ls], width, clr, obs) {
                    for &lg in &goal_l_set {
                        if lg == ls { continue; }
                        if let Some(pts2) = try_direct_dogleg(vp, goal, &board_layers[lg], width, clr, obs) {
                            let mut segs: Vec<(Point2D, Point2D, String)> = Vec::new();
                            for w in pts1.windows(2) {
                                if w[0].dist(w[1]) >= 0.002 { segs.push((w[0], w[1], board_layers[ls].clone())); }
                            }
                            for w in pts2.windows(2) {
                                if w[0].dist(w[1]) >= 0.002 { segs.push((w[0], w[1], board_layers[lg].clone())); }
                            }
                            return Some((segs, vec![vp]));
                        }
                    }
                }
            }
        }
    }

    // Anchor grid at `start` (0, 0) so fine-pitch pad exits stay strictly axis-aligned
    let goal_gx = ((goal.x - start.x) / step_mm).round() as i32;
    let goal_gy = ((goal.y - start.y) / step_mm).round() as i32;
    let heuristic_w = if cfg.max_expansions >= 50_000 {
        1.65
    } else if cfg.max_expansions >= 20_000 {
        1.45
    } else {
        1.25
    };
    let snap_radius = (step_mm * 4.0).max(0.85);

    let mut nodes: Vec<AStarNode> = Vec::with_capacity(2048);
    let mut heap: BinaryHeap<AStarEntry> = BinaryHeap::new();
    // Keyed by (gx, gy, layer_idx) for 8x leaner state space while preserving node dir for turn checks
    let mut best_g: HashMap<(i32, i32, usize), f64> = HashMap::with_capacity(2048);

    for &li in &start_l_idx {
        let root_idx = nodes.len();
        nodes.push(AStarNode { gx: 0, gy: 0, layer_idx: li, dir: 8, pos: start, parent: None });
        best_g.insert((0, 0, li), 0.0);
        heap.push(AStarEntry { f_mm: start.dist(goal) * heuristic_w, g_mm: 0.0, idx: root_idx });
        // Direct orthogonal pad-escape rays so fine-pitch 0.5mm QFN/USB-C pads clear their pad row immediately
        let cur_l = &board_layers[li];
        for &(dx, dy, du) in &[(1i32, 0i32, 0u8), (0, 1, 2), (-1, 0, 4), (0, -1, 6)] {
            for &steps in &[2i32, 4, 7, 10] {
                let nx = dx * steps;
                let ny = dy * steps;
                let npos = Point2D { x: start.x + nx as f64 * step_mm, y: start.y + ny as f64 * step_mm };
                if obs.seg_clear(start, npos, cur_l, width, clr) {
                    let ng = (steps as f64) * step_mm;
                    let key = (nx, ny, li);
                    if ng + 1e-6 < *best_g.get(&key).unwrap_or(&f64::INFINITY) {
                        best_g.insert(key, ng);
                        let nidx = nodes.len();
                        nodes.push(AStarNode { gx: nx, gy: ny, layer_idx: li, dir: du, pos: npos, parent: Some(root_idx) });
                        heap.push(AStarEntry { f_mm: ng + npos.dist(goal) * heuristic_w, g_mm: ng, idx: nidx });
                    }
                }
            }
        }
    }

    let mut expansions = 0usize;
    let mut goal_tail: Option<(usize, Vec<Point2D>, String)> = None;

    while let Some(top) = heap.pop() {
        expansions += 1;
        if expansions > cfg.max_expansions { break; }
        if (expansions & 0xFF) == 0 {
            if let Some(dl) = cfg.deadline {
                if std::time::Instant::now() >= dl { break; }
            }
        }
        let cur = nodes[top.idx].clone();
        if top.g_mm > *best_g.get(&(cur.gx, cur.gy, cur.layer_idx)).unwrap_or(&f64::INFINITY) + 1e-6 { continue; }
        let cur_layer = &board_layers[cur.layer_idx];
        if goal_l_set.contains(&cur.layer_idx) {
            if cur.pos.dist(goal) <= snap_radius {
                if let Some(pts) = try_direct_dogleg(cur.pos, goal, cur_layer, width, clr, obs) {
                    goal_tail = Some((top.idx, pts, cur_layer.clone()));
                    break;
                }
            } else if ((cur.gx - goal_gx).abs() == (cur.gy - goal_gy).abs() || cur.gx == goal_gx || cur.gy == goal_gy)
                && obs.seg_clear(cur.pos, goal, cur_layer, width, clr)
            {
                goal_tail = Some((top.idx, vec![cur.pos, goal], cur_layer.clone()));
                break;
            }
        }

        for (d_idx, &(dx, dy, len_mul)) in DIRS.iter().enumerate() {
            let du = d_idx as u8;
            let mut turn_pen = 0.0;
            if cur.dir != 8 {
                let raw_diff = (cur.dir as i8 - du as i8).abs();
                let diff = raw_diff.min(8 - raw_diff);
                if diff == 4 { continue; }
                if !cfg.allow_90_turns && diff > 1 { continue; }
                if cfg.allow_90_turns && diff > 2 { continue; }
                if diff == 1 {
                    turn_pen = 0.25 * step_mm;
                } else if diff == 2 {
                    turn_pen = 0.65 * step_mm;
                }
            }
            let nx = cur.gx + dx;
            let ny = cur.gy + dy;
            let ng = top.g_mm + len_mul * step_mm + turn_pen;
            let key = (nx, ny, cur.layer_idx);
            if ng + 1e-6 >= *best_g.get(&key).unwrap_or(&f64::INFINITY) { continue; }
            let npos = Point2D {
                x: start.x + nx as f64 * step_mm,
                y: start.y + ny as f64 * step_mm,
            };
            if !obs.seg_clear(cur.pos, npos, cur_layer, width, clr) { continue; }
            best_g.insert(key, ng);
            let nidx = nodes.len();
            nodes.push(AStarNode { gx: nx, gy: ny, layer_idx: cur.layer_idx, dir: du, pos: npos, parent: Some(top.idx) });
            heap.push(AStarEntry { f_mm: ng + npos.dist(goal) * heuristic_w, g_mm: ng, idx: nidx });
        }

        if allow_vias && board_layers.len() > 1 && cur.parent.is_some() && obs.via_clear(cur.pos, via_size, clr) {
            for li in 0..board_layers.len() {
                if li == cur.layer_idx { continue; }
                let ng = top.g_mm + cfg.via_cost_mm;
                let key = (cur.gx, cur.gy, li);
                if ng + 1e-6 < *best_g.get(&key).unwrap_or(&f64::INFINITY) {
                    best_g.insert(key, ng);
                    let nidx = nodes.len();
                    nodes.push(AStarNode { gx: cur.gx, gy: cur.gy, layer_idx: li, dir: 8, pos: cur.pos, parent: Some(top.idx) });
                    heap.push(AStarEntry { f_mm: ng + cur.pos.dist(goal) * heuristic_w, g_mm: ng, idx: nidx });
                }
            }
        }
    }

    let (end_idx, tail_pts, tail_layer) = goal_tail?;
    let mut chain: Vec<AStarNode> = Vec::new();
    let mut cur_opt = Some(end_idx);
    while let Some(i) = cur_opt {
        chain.push(nodes[i].clone());
        cur_opt = nodes[i].parent;
    }
    chain.reverse();

    let mut raw_segs: Vec<(Point2D, Point2D, String)> = Vec::new();
    let mut via_pts: Vec<Point2D> = Vec::new();
    for w in chain.windows(2) {
        if w[0].layer_idx != w[1].layer_idx {
            via_pts.push(w[0].pos);
        } else if w[0].pos.dist(w[1].pos) >= 0.002 {
            raw_segs.push((w[0].pos, w[1].pos, board_layers[w[0].layer_idx].clone()));
        }
    }
    for w in tail_pts.windows(2) {
        if w[0].dist(w[1]) >= 0.002 { raw_segs.push((w[0], w[1], tail_layer.clone())); }
    }

    let mut simplified: Vec<(Point2D, Point2D, String)> = Vec::with_capacity(raw_segs.len());
    for seg in raw_segs {
        if let Some(last) = simplified.last_mut() {
            if last.2 == seg.2 && last.1.dist(seg.0) < 1e-4 {
                let (v1x, v1y) = (last.1.x - last.0.x, last.1.y - last.0.y);
                let (v2x, v2y) = (seg.1.x - seg.0.x, seg.1.y - seg.0.y);
                let (l1, l2) = (v1x.hypot(v1y), v2x.hypot(v2y));
                if l1 > 1e-5 && l2 > 1e-5 && (v1x * v2x + v1y * v2y) / (l1 * l2) > 0.999 {
                    last.1 = seg.1;
                    continue;
                }
            }
        }
        simplified.push(seg);
    }
    Some((simplified, via_pts))
}

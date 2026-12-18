//! O(1) Uniform 2D Spatial Hash Grid for Linear-Scaling PCB Placement (10 to 10,000+ parts).
//!
//! Replaces O(N) broad-phase AABB scans inside placement compaction, pin-side packing,
//! net gravity, and OBB legalization so candidate probing stays constant-time regardless
//! of board component count.

use crate::pcb::geometry::BoundingBox2D;
use crate::pcb::model::PcbSemanticModel;
use crate::pcb::placement_legalizer::PlacedState;
use crate::pcb::placement_rules::courtyard_box;

pub(crate) struct SpatialGrid2D {
    origin_x: f64,
    origin_y: f64,
    inv_cell: f64,
    cols: usize,
    rows: usize,
    cells: Vec<Vec<usize>>,
    item_boxes: Vec<BoundingBox2D>,
    item_ranges: Vec<(usize, usize, usize, usize)>,
}

impl SpatialGrid2D {
    /// Builds a uniform spatial hash grid covering `bbox` for all `states` in O(N).
    pub(crate) fn from_states(
        model: &PcbSemanticModel,
        states: &[PlacedState],
        bbox: &BoundingBox2D,
        extra_pad: f64,
    ) -> Self {
        let n = states.len();
        let mut avg_span = 0.0_f64;
        let mut boxes = Vec::with_capacity(n);
        for st in states {
            let mut b = courtyard_box(st.x, st.y, st.rot, &model.footprints[st.fp_idx]);
            b.min_x -= extra_pad;
            b.max_x += extra_pad;
            b.min_y -= extra_pad;
            b.max_y += extra_pad;
            avg_span += (b.max_x - b.min_x).max(b.max_y - b.min_y);
            boxes.push(b);
        }
        let mean_dim = if n > 0 { avg_span / (n as f64) } else { 4.0 };
        let cell_size = (mean_dim * 1.65).clamp(4.0, 24.0);
        Self::from_boxes(boxes, bbox, cell_size)
    }

    pub(crate) fn from_boxes(
        boxes: Vec<BoundingBox2D>,
        bbox: &BoundingBox2D,
        cell_size: f64,
    ) -> Self {
        let cs = cell_size.max(2.0);
        let inv_cell = 1.0 / cs;
        let pad = cs;
        let origin_x = bbox.min_x - pad;
        let origin_y = bbox.min_y - pad;
        let span_x = (bbox.max_x - bbox.min_x + 2.0 * pad).max(cs);
        let span_y = (bbox.max_y - bbox.min_y + 2.0 * pad).max(cs);
        let cols = ((span_x * inv_cell).ceil() as usize).clamp(1, 512);
        let rows = ((span_y * inv_cell).ceil() as usize).clamp(1, 512);
        let mut grid = Self {
            origin_x,
            origin_y,
            inv_cell,
            cols,
            rows,
            cells: vec![Vec::new(); cols * rows],
            item_boxes: Vec::with_capacity(boxes.len()),
            item_ranges: Vec::with_capacity(boxes.len()),
        };
        for (idx, b) in boxes.into_iter().enumerate() {
            let r = grid.cell_range(&b);
            grid.insert_range(idx, r);
            grid.item_boxes.push(b);
            grid.item_ranges.push(r);
        }
        grid
    }

    #[inline]
    fn cell_range(&self, b: &BoundingBox2D) -> (usize, usize, usize, usize) {
        let cx0 = (((b.min_x - self.origin_x) * self.inv_cell).floor() as isize)
            .clamp(0, (self.cols - 1) as isize) as usize;
        let cx1 = (((b.max_x - self.origin_x) * self.inv_cell).floor() as isize)
            .clamp(0, (self.cols - 1) as isize) as usize;
        let cy0 = (((b.min_y - self.origin_y) * self.inv_cell).floor() as isize)
            .clamp(0, (self.rows - 1) as isize) as usize;
        let cy1 = (((b.max_y - self.origin_y) * self.inv_cell).floor() as isize)
            .clamp(0, (self.rows - 1) as isize) as usize;
        (cx0, cx1, cy0, cy1)
    }

    #[inline]
    fn insert_range(&mut self, idx: usize, (cx0, cx1, cy0, cy1): (usize, usize, usize, usize)) {
        for cy in cy0..=cy1 {
            let row_base = cy * self.cols;
            for cx in cx0..=cx1 {
                self.cells[row_base + cx].push(idx);
            }
        }
    }

    #[inline]
    fn remove_range(&mut self, idx: usize, (cx0, cx1, cy0, cy1): (usize, usize, usize, usize)) {
        for cy in cy0..=cy1 {
            let row_base = cy * self.cols;
            for cx in cx0..=cx1 {
                let cell = &mut self.cells[row_base + cx];
                if let Some(pos) = cell.iter().position(|&v| v == idx) {
                    cell.swap_remove(pos);
                }
            }
        }
    }

    /// O(1) incremental update when footprint `idx` moves or rotates.
    pub(crate) fn update(&mut self, idx: usize, new_box: BoundingBox2D) {
        let old_r = self.item_ranges[idx];
        let new_r = self.cell_range(&new_box);
        if old_r != new_r {
            self.remove_range(idx, old_r);
            self.insert_range(idx, new_r);
            self.item_ranges[idx] = new_r;
        }
        self.item_boxes[idx] = new_box;
    }

    /// O(1) broad-phase AABB overlap test against only the grid cells touched by `cand_box + gap`.
    #[inline]
    pub(crate) fn has_overlap(
        &self,
        cand_box: &BoundingBox2D,
        gap: f64,
        cand_layer: &str,
        cand_has_tht: bool,
        skip_a: usize,
        skip_b: Option<usize>,
        states: &[PlacedState],
    ) -> bool {
        let query = BoundingBox2D {
            min_x: cand_box.min_x - gap,
            max_x: cand_box.max_x + gap,
            min_y: cand_box.min_y - gap,
            max_y: cand_box.max_y + gap,
        };
        let (cx0, cx1, cy0, cy1) = self.cell_range(&query);
        for cy in cy0..=cy1 {
            let row_base = cy * self.cols;
            for cx in cx0..=cx1 {
                for &oi in &self.cells[row_base + cx] {
                    if oi == skip_a || skip_b == Some(oi) {
                        continue;
                    }
                    if states[oi].layer != cand_layer && !states[oi].has_tht && !cand_has_tht {
                        continue;
                    }
                    let ob = &self.item_boxes[oi];
                    if !(query.max_x <= ob.min_x
                        || query.min_x >= ob.max_x
                        || query.max_y <= ob.min_y
                        || query.min_y >= ob.max_y)
                    {
                        return true;
                    }
                }
            }
        }
        false
    }

    /// Collects unique nearby neighbor indices overlapping `query_box` for exact SAT/MTV checks.
    pub(crate) fn query_overlapping_indices(
        &self,
        query_box: &BoundingBox2D,
        out: &mut Vec<usize>,
    ) {
        out.clear();
        let (cx0, cx1, cy0, cy1) = self.cell_range(query_box);
        for cy in cy0..=cy1 {
            let row_base = cy * self.cols;
            for cx in cx0..=cx1 {
                for &oi in &self.cells[row_base + cx] {
                    let ob = &self.item_boxes[oi];
                    if !(query_box.max_x <= ob.min_x
                        || query_box.min_x >= ob.max_x
                        || query_box.max_y <= ob.min_y
                        || query_box.min_y >= ob.max_y)
                    {
                        if !out.contains(&oi) {
                            out.push(oi);
                        }
                    }
                }
            }
        }
    }
}

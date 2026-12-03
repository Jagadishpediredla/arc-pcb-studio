//! Single-Register AVX2 `SimdOctagon` & Partitioned SoA `PanelIndex`.
//!
//! Extracted for exact integer board-unit (`IntBox` / `IntOctagon` / `TileShape`)
//! fast overlap & dilation checks while preserving real KiCad outlines,
//! rotations, netclasses, and 0-DRC verification.

#[cfg(all(target_arch = "x86_64", target_feature = "avx2"))]
use std::arch::x86_64::*;

use fr_geom::{ConvexShape, IntBox, IntOctagon, TileShape};

use crate::board::{BasicBoard, ItemKey};
use crate::ids::{ClearanceClassNo, NetNo};

const PANEL_NX: usize = 8;
const PANEL_NY: usize = 8;

/// 32-byte aligned 8-halfplane octagon `[lx, -rx, ly, -uy, lxy, -uxy, lxmy, -uxmy]`.
#[repr(C, align(32))]
#[derive(Copy, Clone, Debug, PartialEq, Eq)]
pub struct SimdOctagon(pub [i32; 8]);

impl SimdOctagon {
    #[inline(always)]
    pub fn from_int_box(b: &IntBox) -> Self {
        let (lx, rx, ly, uy) = (b.ll.x, b.ur.x, b.ll.y, b.ur.y);
        Self([
            lx,
            -rx,
            ly,
            -uy,
            lx.saturating_add(ly),
            -(rx.saturating_add(uy)),
            lx.saturating_sub(uy),
            -(rx.saturating_sub(ly)),
        ])
    }

    #[inline(always)]
    pub fn from_int_octagon(o: &IntOctagon) -> Self {
        Self([
            o.left_x,
            -o.right_x,
            o.bottom_y,
            -o.top_y,
            o.lower_left_diagonal_x,
            -o.upper_right_diagonal_x,
            o.upper_left_diagonal_x,
            -o.lower_right_diagonal_x,
        ])
    }

    #[inline(always)]
    pub fn from_tile_shape(s: &TileShape) -> Self {
        if let Some(o) = s.bounding_octagon() {
            Self::from_int_octagon(&o)
        } else {
            Self::from_int_box(&s.bounding_box())
        }
    }

    /// Minkowski dilation by `r` board units (`ceil(sqrt(2) * r)` on diagonals).
    #[inline(always)]
    pub fn dilate(&self, r: i32) -> Self {
        let rd = (1.41421356 * r as f64).ceil() as i32;
        #[cfg(all(target_arch = "x86_64", target_feature = "avx2"))]
        unsafe {
            let va = _mm256_loadu_si256(self.0.as_ptr() as *const __m256i);
            let vr = _mm256_setr_epi32(r, r, r, r, rd, rd, rd, rd);
            let mut out = SimdOctagon([0; 8]);
            _mm256_storeu_si256(out.0.as_mut_ptr() as *mut __m256i, _mm256_sub_epi32(va, vr));
            return out;
        }
        #[allow(unreachable_code)]
        Self([
            self.0[0].saturating_sub(r),
            self.0[1].saturating_sub(r),
            self.0[2].saturating_sub(r),
            self.0[3].saturating_sub(r),
            self.0[4].saturating_sub(rd),
            self.0[5].saturating_sub(rd),
            self.0[6].saturating_sub(rd),
            self.0[7].saturating_sub(rd),
        ])
    }

    /// Conservative fast overlap test (`false` guarantees disjointness).
    #[inline(always)]
    pub fn fast_overlaps(&self, other: &Self) -> bool {
        #[cfg(all(target_arch = "x86_64", target_feature = "avx2"))]
        unsafe {
            let va = _mm256_loadu_si256(self.0.as_ptr() as *const __m256i);
            let vb = _mm256_loadu_si256(other.0.as_ptr() as *const __m256i);
            let m = _mm256_max_epi32(va, vb);
            let s = _mm256_hadd_epi32(m, m);
            let gt = _mm256_cmpgt_epi32(s, _mm256_setzero_si256());
            let mask = _mm256_movemask_ps(_mm256_castsi256_ps(gt));
            return (mask & 0x33) == 0;
        }
        #[allow(unreachable_code)]
        {
            for p in [0, 2, 4, 6] {
                if self.0[p].max(other.0[p]).saturating_add(self.0[p + 1].max(other.0[p + 1])) > 0 {
                    return false;
                }
            }
            true
        }
    }
}

#[derive(Copy, Clone, Debug)]
pub struct PanelItemMeta {
    pub key: ItemKey,
    pub net_no: NetNo,
    pub clearance_class: ClearanceClassNo,
}

#[repr(align(64))]
#[derive(Default, Clone)]
pub struct PanelLayerIndex {
    pub octagons: Vec<SimdOctagon>,
    pub meta: Vec<PanelItemMeta>,
}

/// Partitioned Structure-of-Arrays spatial index for fast AVX2 clearance pre-filtering.
pub struct PanelIndex {
    min_x: i64,
    min_y: i64,
    panel_w: i64,
    panel_h: i64,
    layers: usize,
    panels: Vec<Vec<PanelLayerIndex>>,
}

impl PanelIndex {
    pub fn build(board: &BasicBoard) -> Self {
        let bb = board.bounding_box;
        let bw = (bb.ur.x as i64 - bb.ll.x as i64).max(1);
        let bh = (bb.ur.y as i64 - bb.ll.y as i64).max(1);
        let panel_w = (bw / PANEL_NX as i64).max(1);
        let panel_h = (bh / PANEL_NY as i64).max(1);
        let layers = board.layer_structure.layers.len().max(1);
        let panels = vec![vec![PanelLayerIndex::default(); layers]; PANEL_NX * PANEL_NY];
        let mut idx = Self {
            min_x: bb.ll.x as i64,
            min_y: bb.ll.y as i64,
            panel_w,
            panel_h,
            layers,
            panels,
        };
        for key in board.get_items() {
            let it = board.item(key);
            let ib = it.bounding_box(board);
            let oct = SimdOctagon::from_int_box(&ib);
            let net_no = if it.net_count() > 0 { it.net_number(0) } else { 0 };
            let meta = PanelItemMeta {
                key,
                net_no,
                clearance_class: it.clearance_class(),
            };
            let px0 = idx.to_px(ib.ll.x);
            let px1 = idx.to_px(ib.ur.x);
            let py0 = idx.to_py(ib.ll.y);
            let py1 = idx.to_py(ib.ur.y);
            let l0 = it.first_layer(board).max(0) as usize;
            let l1 = (it.last_layer(board).max(0) as usize).min(layers - 1);
            for py in py0..=py1 {
                for px in px0..=px1 {
                    let pid = py * PANEL_NX + px;
                    for l in l0..=l1 {
                        idx.panels[pid][l].octagons.push(oct);
                        idx.panels[pid][l].meta.push(meta);
                    }
                }
            }
        }
        idx
    }

    #[inline(always)]
    fn to_px(&self, x: i32) -> usize {
        ((x as i64 - self.min_x) / self.panel_w).clamp(0, (PANEL_NX - 1) as i64) as usize
    }

    #[inline(always)]
    fn to_py(&self, y: i32) -> usize {
        ((y as i64 - self.min_y) / self.panel_h).clamp(0, (PANEL_NY - 1) as i64) as usize
    }

    /// Scans all panels intersecting `bbox` on `layer` using `SimdOctagon::fast_overlaps`.
    pub fn query_overlapping(
        &self,
        qoct: &SimdOctagon,
        bbox: &IntBox,
        layer: usize,
        out: &mut Vec<PanelItemMeta>,
    ) {
        out.clear();
        if layer >= self.layers {
            return;
        }
        let px0 = self.to_px(bbox.ll.x);
        let px1 = self.to_px(bbox.ur.x);
        let py0 = self.to_py(bbox.ll.y);
        let py1 = self.to_py(bbox.ur.y);
        for py in py0..=py1 {
            for px in px0..=px1 {
                let pl = &self.panels[py * PANEL_NX + px][layer];
                for i in 0..pl.octagons.len() {
                    if qoct.fast_overlaps(&pl.octagons[i]) {
                        out.push(pl.meta[i]);
                    }
                }
            }
        }
    }
}

/// Fast `SimdOctagon` clearance pre-filter for a `ConvexShape` pair.
#[inline(always)]
pub fn convex_shapes_disjoint_with_clearance(a: &ConvexShape, b: &ConvexShape, clearance: i32) -> bool {
    let oa = match a {
        ConvexShape::Tile(t) => SimdOctagon::from_tile_shape(t),
        ConvexShape::Circle(c) => SimdOctagon::from_int_box(&c.bounding_box()),
    };
    let ob = match b {
        ConvexShape::Tile(t) => SimdOctagon::from_tile_shape(t),
        ConvexShape::Circle(c) => SimdOctagon::from_int_box(&c.bounding_box()),
    };
    !oa.dilate(clearance).fast_overlaps(&ob)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn simd_octagon_overlap_and_dilate() {
        let a = SimdOctagon::from_int_box(&IntBox::new(0, 0, 100, 100));
        let b = SimdOctagon::from_int_box(&IntBox::new(150, 0, 250, 100));
        assert!(!a.fast_overlaps(&b));
        let a_dil = a.dilate(60);
        assert!(a_dil.fast_overlaps(&b));
        let c = SimdOctagon::from_int_box(&IntBox::new(50, 50, 150, 150));
        assert!(a.fast_overlaps(&c));

        let oct = IntOctagon::new(0, 0, 100, 100, -20, 120, 20, 80);
        let so = SimdOctagon::from_int_octagon(&oct);
        assert!(so.fast_overlaps(&a));
    }
}

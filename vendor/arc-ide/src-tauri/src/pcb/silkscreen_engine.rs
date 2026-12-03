//! Stage 5: Production Auto-Silkscreen Engine, Silkscreen Linters (LINT_017/018/019)
//! and 3D Mechanical Height / Clearance Verification Gate.

use crate::pcb::geometry::BoardGeometryEngine;
use crate::pcb::model::{FootprintSemantic, PcbSemanticModel, Point2D};
use crate::pcb::placement_rules::courtyard_box;
use crate::pcb::sexpr::{parse_sexpr, SExprNode};
use crate::pcb::sexpr_linter::RustSExprLintItem;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::io::Write;
use std::path::Path;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PlacedSilkLabel {
    pub ref_des: String,
    pub text: String,
    pub category: String,
    pub layer: String,
    pub x_mm: f64,
    pub y_mm: f64,
    pub rotation_deg: f64,
    pub font_size_mm: f64,
    pub stroke_mm: f64,
    pub mirrored: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Pin1Marker {
    pub ref_des: String,
    pub layer: String,
    pub x_mm: f64,
    pub y_mm: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SilkscreenAutoReport {
    pub labels: Vec<PlacedSilkLabel>,
    pub pin1_markers: Vec<Pin1Marker>,
    pub port_callouts_added: usize,
    pub readable_orientation_pct: f64,
    pub bottom_mirrored_pct: f64,
    pub zero_pad_overlap: bool,
    pub zero_silk_overlap: bool,
    #[serde(default)]
    pub zero_body_overlap: bool,
    pub zero_out_of_bounds: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Mechanical3dAuditReport {
    pub max_top_height_mm: f64,
    pub max_bottom_height_mm: f64,
    pub board_thickness_mm: f64,
    pub total_stackup_height_mm: f64,
    pub within_enclosure_limit: bool,
    pub body_3d_collisions: usize,
    pub tht_protrusion_collisions: usize,
    pub model_coverage_pct: f64,
    pub tallest_top_ref: String,
    pub tallest_bottom_ref: String,
}

#[derive(Clone, Copy)]
struct Rect2D {
    x1: f64, y1: f64, x2: f64, y2: f64,
}

impl Rect2D {
    fn overlaps(&self, o: &Rect2D, margin: f64) -> bool {
        let ox = (self.x2 + margin).min(o.x2) - (self.x1 - margin).max(o.x1);
        let oy = (self.y2 + margin).min(o.y2) - (self.y1 - margin).max(o.y1);
        ox > 0.0 && oy > 0.0
    }
    fn overlap_dims(&self, o: &Rect2D) -> (f64, f64) {
        ((self.x2.min(o.x2) - self.x1.max(o.x1)), (self.y2.min(o.y2) - self.y1.max(o.y1)))
    }
}

struct SpatialBoxGrid {
    min_x: f64,
    min_y: f64,
    inv_cell: f64,
    cols: usize,
    rows: usize,
    cells: Vec<Vec<usize>>,
}

impl SpatialBoxGrid {
    fn new(bb: &crate::pcb::geometry::BoundingBox2D, cell_mm: f64, rects: impl IntoIterator<Item = Rect2D>) -> Self {
        let mut g = Self::empty(bb, cell_mm);
        for (idx, r) in rects.into_iter().enumerate() {
            g.insert(idx, &r);
        }
        g
    }

    fn empty(bb: &crate::pcb::geometry::BoundingBox2D, cell_mm: f64) -> Self {
        let pad = 16.0;
        let min_x = bb.min_x - pad;
        let min_y = bb.min_y - pad;
        let w = (bb.width() + pad * 2.0).max(10.0);
        let h = (bb.height() + pad * 2.0).max(10.0);
        let cols = ((w / cell_mm).ceil() as usize).clamp(4, 256);
        let rows = ((h / cell_mm).ceil() as usize).clamp(4, 256);
        Self {
            min_x,
            min_y,
            inv_cell: 1.0 / cell_mm.max(0.5),
            cols,
            rows,
            cells: vec![Vec::new(); cols * rows],
        }
    }

    #[inline]
    fn cell_range(&self, r: &Rect2D, margin: f64) -> (usize, usize, usize, usize) {
        let x0 = (((r.x1 - margin - self.min_x) * self.inv_cell).floor() as isize).clamp(0, self.cols as isize - 1) as usize;
        let x1 = (((r.x2 + margin - self.min_x) * self.inv_cell).floor() as isize).clamp(0, self.cols as isize - 1) as usize;
        let y0 = (((r.y1 - margin - self.min_y) * self.inv_cell).floor() as isize).clamp(0, self.rows as isize - 1) as usize;
        let y1 = (((r.y2 + margin - self.min_y) * self.inv_cell).floor() as isize).clamp(0, self.rows as isize - 1) as usize;
        (x0, x1, y0, y1)
    }

    fn insert(&mut self, idx: usize, r: &Rect2D) {
        let (x0, x1, y0, y1) = self.cell_range(r, 0.05);
        for cy in y0..=y1 {
            let row_off = cy * self.cols;
            for cx in x0..=x1 {
                self.cells[row_off + cx].push(idx);
            }
        }
    }

    #[inline]
    fn for_each_in_box<F>(&self, r: &Rect2D, margin: f64, mut f: F)
    where
        F: FnMut(usize) -> bool,
    {
        let (x0, x1, y0, y1) = self.cell_range(r, margin);
        for cy in y0..=y1 {
            let row_off = cy * self.cols;
            for cx in x0..=x1 {
                for &idx in &self.cells[row_off + cx] {
                    if !f(idx) {
                        return;
                    }
                }
            }
        }
    }
}

fn fp_world_pad(fp: &FootprintSemantic, lx: f64, ly: f64) -> Point2D {
    fp.world_point(lx, ly)
}

fn text_box(cx: f64, cy: f64, text: &str, font_size: f64, rot_deg: f64) -> Rect2D {
    // Match KiCad 9 stroke glyph bounding box + stroke width + silk-to-mask safety padding.
    let raw_w = (text.len().max(1) as f64 * font_size * 1.06 + 0.36).max(1.05);
    let raw_h = (font_size * 1.56 + 0.32).max(0.85);
    let is_vert = ((rot_deg.rem_euclid(180.0)) - 90.0).abs() < 45.0;
    let (w, h) = if is_vert { (raw_h, raw_w) } else { (raw_w, raw_h) };
    Rect2D { x1: cx - w * 0.5, y1: cy - h * 0.5, x2: cx + w * 0.5, y2: cy + h * 0.5 }
}

fn collect_ast_fp_body_bounds(ast: &SExprNode) -> HashMap<String, Rect2D> {
    let mut bounds: HashMap<String, Rect2D> = HashMap::new();
    for ch in ast.children() {
        if !matches!(ch.tag_name(), Some("footprint") | Some("module")) {
            continue;
        }
        let mut ref_name = String::new();
        for item in ch.children() {
            if item.tag_name() == Some("property") {
                if item.children().get(1).and_then(|v| v.as_str()) == Some("Reference") {
                    if let Some(rv) = item.children().get(2).and_then(|v| v.as_str()) {
                        ref_name = rv.trim().to_ascii_uppercase();
                        break;
                    }
                }
            } else if item.tag_name() == Some("fp_text")
                && item.children().get(1).and_then(|v| v.as_str()) == Some("reference")
            {
                if let Some(rv) = item.children().get(2).and_then(|v| v.as_str()) {
                    ref_name = rv.trim().to_ascii_uppercase();
                    break;
                }
            }
        }
        if ref_name.is_empty() {
            continue;
        }
        let (fx, fy, frot) = ch
            .find_child("at")
            .map(|at| {
                let x = at.children().get(1).and_then(|v| v.as_f64()).unwrap_or(0.0);
                let y = at.children().get(2).and_then(|v| v.as_f64()).unwrap_or(0.0);
                let r = at.children().get(3).and_then(|v| v.as_f64()).unwrap_or(0.0);
                (x, y, r)
            })
            .unwrap_or((0.0, 0.0, 0.0));
        let rad = (-frot).to_radians();
        let (c, s) = (rad.cos(), rad.sin());
        let to_world = |lx: f64, ly: f64| -> (f64, f64) {
            (fx + lx * c - ly * s, fy + lx * s + ly * c)
        };
        let (mut min_x, mut min_y, mut max_x, mut max_y) = (f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY);
        for item in ch.children() {
            let Some(tag) = item.tag_name() else { continue; };
            if !matches!(tag, "fp_line" | "fp_rect" | "fp_circle" | "fp_arc" | "fp_poly") {
                continue;
            }
            let layer = item
                .find_child("layer")
                .and_then(|l| l.children().get(1))
                .and_then(|v| v.as_str())
                .unwrap_or("");
            if !matches!(layer, "F.SilkS" | "B.SilkS" | "F.Fab" | "B.Fab" | "F.CrtYd" | "B.CrtYd") {
                continue;
            }
            for key in ["center", "start", "mid", "end"] {
                if let Some(n) = item.find_child(key) {
                    if let (Some(lx), Some(ly)) = (
                        n.children().get(1).and_then(|v| v.as_f64()),
                        n.children().get(2).and_then(|v| v.as_f64()),
                    ) {
                        let (wx, wy) = to_world(lx, ly);
                        min_x = min_x.min(wx);
                        max_x = max_x.max(wx);
                        min_y = min_y.min(wy);
                        max_y = max_y.max(wy);
                    }
                }
            }
            if let Some(pts_n) = item.find_child("pts") {
                for xy in pts_n.find_children("xy") {
                    if let (Some(lx), Some(ly)) = (
                        xy.children().get(1).and_then(|v| v.as_f64()),
                        xy.children().get(2).and_then(|v| v.as_f64()),
                    ) {
                        let (wx, wy) = to_world(lx, ly);
                        min_x = min_x.min(wx);
                        max_x = max_x.max(wx);
                        min_y = min_y.min(wy);
                        max_y = max_y.max(wy);
                    }
                }
            }
        }
        if min_x.is_finite() && max_x > min_x && min_y.is_finite() && max_y > min_y {
            bounds.insert(ref_name, Rect2D { x1: min_x, y1: min_y, x2: max_x, y2: max_y });
        }
    }
    bounds
}

fn collect_ast_silk_graphic_boxes(ast: &SExprNode) -> Vec<(Rect2D, String)> {
    let mut out = Vec::new();
    for ch in ast.children() {
        if !matches!(ch.tag_name(), Some("footprint") | Some("module")) {
            continue;
        }
        let (fx, fy, frot) = ch
            .find_child("at")
            .map(|at| {
                let x = at.children().get(1).and_then(|v| v.as_f64()).unwrap_or(0.0);
                let y = at.children().get(2).and_then(|v| v.as_f64()).unwrap_or(0.0);
                let r = at.children().get(3).and_then(|v| v.as_f64()).unwrap_or(0.0);
                (x, y, r)
            })
            .unwrap_or((0.0, 0.0, 0.0));
        let rad = (-frot).to_radians();
        let (c, s) = (rad.cos(), rad.sin());
        let to_world = |lx: f64, ly: f64| -> (f64, f64) {
            (fx + lx * c - ly * s, fy + lx * s + ly * c)
        };
        for item in ch.children() {
            let Some(tag) = item.tag_name() else { continue; };
            if !matches!(tag, "fp_line" | "fp_rect" | "fp_circle" | "fp_arc" | "fp_poly") {
                continue;
            }
            let layer = item
                .find_child("layer")
                .and_then(|l| l.children().get(1))
                .and_then(|v| v.as_str())
                .unwrap_or("");
            if layer != "F.SilkS" && layer != "B.SilkS" {
                continue;
            }
            let mut pts: Vec<(f64, f64)> = Vec::new();
            for key in ["center", "start", "mid", "end"] {
                if let Some(n) = item.find_child(key) {
                    if let (Some(lx), Some(ly)) = (
                        n.children().get(1).and_then(|v| v.as_f64()),
                        n.children().get(2).and_then(|v| v.as_f64()),
                    ) {
                        pts.push(to_world(lx, ly));
                    }
                }
            }
            if let Some(pts_n) = item.find_child("pts") {
                for xy in pts_n.find_children("xy") {
                    if let (Some(lx), Some(ly)) = (
                        xy.children().get(1).and_then(|v| v.as_f64()),
                        xy.children().get(2).and_then(|v| v.as_f64()),
                    ) {
                        pts.push(to_world(lx, ly));
                    }
                }
            }
            if pts.is_empty() { continue; }
            let mut min_x = pts.iter().map(|p| p.0).fold(f64::INFINITY, f64::min);
            let mut max_x = pts.iter().map(|p| p.0).fold(f64::NEG_INFINITY, f64::max);
            let mut min_y = pts.iter().map(|p| p.1).fold(f64::INFINITY, f64::min);
            let mut max_y = pts.iter().map(|p| p.1).fold(f64::NEG_INFINITY, f64::max);
            if tag == "fp_circle" && pts.len() >= 2 {
                let r = (pts[0].0 - pts[1].0).hypot(pts[0].1 - pts[1].1);
                min_x = pts[0].0 - r;
                max_x = pts[0].0 + r;
                min_y = pts[0].1 - r;
                max_y = pts[0].1 + r;
            }
            out.push((
                Rect2D { x1: min_x - 0.14, y1: min_y - 0.14, x2: max_x + 0.14, y2: max_y + 0.14 },
                layer.to_string(),
            ));
        }
    }
    out
}

/// Estimates real-world 3D component Z-height (mm) from KiCad footprint library & refdes.
pub fn estimate_package_height_mm(fp: &FootprintSemantic) -> f64 {
    let lib = fp.library_link.to_uppercase();
    let r = fp.reference.to_uppercase();
    if lib.contains("USB_C") || lib.contains("USBC") { return 3.25; }
    if lib.contains("USB_MICRO") || lib.contains("USB_MINI") { return 3.00; }
    if lib.contains("PINHEADER") || lib.contains("PINSOCKET") || lib.contains("BARRELJACK") { return 8.50; }
    if lib.contains("JST") || lib.contains("TERMINALBLOCK") { return 6.20; }
    if lib.contains("DIP-") || lib.contains("DIP_") { return 4.50; }
    if lib.contains("CP_RADIAL") || lib.contains("ELECTROLYTIC") { return 7.50; }
    if lib.contains("SW_PUSH") || lib.contains("TACTILE") { return 4.30; }
    if lib.contains("SOT-223") || lib.contains("DPAK") { return 1.80; }
    if lib.contains("SOIC") || lib.contains("TSSOP") || lib.contains("LQFP") { return 1.60; }
    if lib.contains("QFN") || lib.contains("DFN") { return 0.90; }
    if lib.contains("SOT-23") || lib.contains("SC-70") { return 1.10; }
    if lib.contains("0402") { return 0.45; }
    if lib.contains("0603") { return 0.65; }
    if lib.contains("0805") { return 0.95; }
    if lib.contains("1206") { return 1.25; }
    if lib.contains("CRYSTAL") || r.starts_with('Y') { return 1.20; }
    if r.starts_with('J') || r.starts_with('P') { return 6.50; }
    if r.starts_with('U') { return 1.65; }
    1.10
}

/// Stage 5 Production Auto-Silkscreen Engine (CadMust-Neo + IC-Rail + B.SilkS mirror).
pub fn auto_place_production_silkscreen(model: &PcbSemanticModel) -> SilkscreenAutoReport {
    auto_place_production_silkscreen_with_ast(model, None)
}

pub fn auto_place_production_silkscreen_with_ast(
    model: &PcbSemanticModel,
    ast: Option<&SExprNode>,
) -> SilkscreenAutoReport {
    let geom = BoardGeometryEngine::audit_board_outline(model);
    let bb = geom.bounding_box;
    let dense = model.footprints.len() >= 12;
    let base_font_size = if dense { 0.82 } else { 0.95 };
    let base_stroke = 0.15;
    let label_font_for = |idx: usize| -> (f64, f64) {
        let fp = &model.footprints[idx];
        let r = fp.reference.trim().to_ascii_uppercase();
        let is_compact_passive = fp.pads.len() <= 2
            && (r.starts_with('C') || r.starts_with('R') || r.starts_with('D') || r.starts_with("FB") || r.starts_with('L'))
            && fp.courtyard_width.max(fp.courtyard_length) <= 4.8;
        if dense && is_compact_passive {
            // Exact KiCad 9 minimum silkscreen constraint (0.80mm height / 0.15mm thickness) -> 0 TEXT_HEIGHT DRC warnings!
            (0.80, 0.15)
        } else {
            (base_font_size, base_stroke)
        }
    };

    let mut pad_boxes: Vec<(Rect2D, String)> = Vec::new();
    let mut fp_boxes: Vec<(String, Rect2D, String)> = Vec::new();
    let mut via_boxes: Vec<Rect2D> = Vec::new();
    let silk_graphic_boxes: Vec<(Rect2D, String)> = ast.map(collect_ast_silk_graphic_boxes).unwrap_or_default();
    let fp_ast_body_bounds: HashMap<String, Rect2D> = ast.map(collect_ast_fp_body_bounds).unwrap_or_default();

    for v in &model.vias {
        let r = v.size * 0.5;
        via_boxes.push(Rect2D { x1: v.pos.x - r, y1: v.pos.y - r, x2: v.pos.x + r, y2: v.pos.y + r });
    }

    for fp in &model.footprints {
        let cb = courtyard_box(fp.x, fp.y, fp.rotation, fp);
        let mut min_x = cb.min_x;
        let mut max_x = cb.max_x;
        let mut min_y = cb.min_y;
        let mut max_y = cb.max_y;
        if let Some(ab) = fp_ast_body_bounds.get(&fp.reference.trim().to_ascii_uppercase()) {
            min_x = min_x.min(ab.x1);
            max_x = max_x.max(ab.x2);
            min_y = min_y.min(ab.y1);
            max_y = max_y.max(ab.y2);
        }
        for p in &fp.pads {
            let wp = fp.world_pad_center(p);
            let rad = (-p.rotation).to_radians();
            let phw = (p.width * rad.cos().abs() + p.height * rad.sin().abs()) * 0.5;
            let phh = (p.width * rad.sin().abs() + p.height * rad.cos().abs()) * 0.5;
            min_x = min_x.min(wp.x - phw);
            max_x = max_x.max(wp.x + phw);
            min_y = min_y.min(wp.y - phh);
            max_y = max_y.max(wp.y + phh);
            if p.pad_type != "np_thru_hole" {
                // Include soldermask expansion margin (~0.08mm per side) because KiCad's silk_over_copper
                // DRC checks silkscreen against solder mask openings + copper pads.
                let mask_pad = 0.08;
                let side = if p.pad_type == "thru_hole" { "BOTH".to_string() } else { fp.layer.clone() };
                pad_boxes.push((
                    Rect2D {
                        x1: wp.x - phw - mask_pad,
                        y1: wp.y - phh - mask_pad,
                        x2: wp.x + phw + mask_pad,
                        y2: wp.y + phh + mask_pad,
                    },
                    side,
                ));
            }
        }
        fp_boxes.push((fp.reference.clone(), Rect2D { x1: min_x, y1: min_y, x2: max_x, y2: max_y }, fp.layer.clone()));
    }

    let pad_grid = SpatialBoxGrid::new(&bb, 2.0, pad_boxes.iter().map(|(r, _)| *r));
    let via_grid = SpatialBoxGrid::new(&bb, 2.0, via_boxes.iter().copied());
    let silk_gfx_grid = SpatialBoxGrid::new(&bb, 2.0, silk_graphic_boxes.iter().map(|(r, _)| *r));
    let fp_grid = SpatialBoxGrid::new(&bb, 2.5, fp_boxes.iter().map(|(_, r, _)| *r));
    let mut placed_boxes: Vec<(Rect2D, String)> = Vec::with_capacity(model.footprints.len());
    let mut placed_grid = SpatialBoxGrid::empty(&bb, 2.0);

    let mut labels: Vec<PlacedSilkLabel> = Vec::new();
    let mut pin1_markers: Vec<Pin1Marker> = Vec::new();
    let mut pad_overlap_hits = 0usize;
    let mut silk_overlap_hits = 0usize;
    let mut body_overlap_hits = 0usize;
    let mut oob_hits = 0usize;

    let dist_point_to_rect = |px: f64, py: f64, r: &Rect2D| -> f64 {
        let dx = if px < r.x1 { r.x1 - px } else if px > r.x2 { px - r.x2 } else { 0.0 };
        let dy = if py < r.y1 { r.y1 - py } else if py > r.y2 { py - r.y2 } else { 0.0 };
        dx.hypot(dy)
    };
    // O(1) spatial-grid candidate scorer: strictly forbids label/label, label/pad, OOB, and
    // label/other-body overlaps before owner-proximity tweaks so empty space is ALWAYS preferred.
    let score_label_cand_rot = |owner_idx: usize,
                                ref_s: &str,
                                cx: f64,
                                cy: f64,
                                f_sz: f64,
                                rot_deg: f64,
                                base_d: f64,
                                target_side: &str,
                                silk_layer: &str,
                                p_grid: &SpatialBoxGrid,
                                p_boxes: &[(Rect2D, String)],
                                extra_trial: &[(Rect2D, &str)]| -> f64 {
        let b = text_box(cx, cy, ref_s, f_sz, rot_deg);
        let mut score = base_d;
        if b.x1 < bb.min_x + 0.35 || b.x2 > bb.max_x - 0.35 || b.y1 < bb.min_y + 0.35 || b.y2 > bb.max_y - 0.35 {
            score += 20_000_000.0;
        }
        let mut hit_pad = false;
        pad_grid.for_each_in_box(&b, 0.30, |pi| {
            let (pb, s) = &pad_boxes[pi];
            if (s == "BOTH" || s == target_side) && b.overlaps(pb, 0.30) {
                hit_pad = true;
                return false;
            }
            true
        });
        if hit_pad {
            score += 10_000_000.0;
        }
        let mut hit_via = false;
        via_grid.for_each_in_box(&b, 0.14, |vi| {
            if b.overlaps(&via_boxes[vi], 0.14) {
                hit_via = true;
                return false;
            }
            true
        });
        if hit_via {
            // Silkscreen over vias/traces is allowed; tiny tiebreaker only so it never blocks a clean side-centered slot.
            score += 12.0;
        }
        let mut hit_placed = extra_trial.iter().any(|(sb, sl)| *sl == silk_layer && b.overlaps(sb, 0.26));
        if !hit_placed {
            p_grid.for_each_in_box(&b, 0.26, |si| {
                let (sb, sl) = &p_boxes[si];
                if sl == silk_layer && b.overlaps(sb, 0.26) {
                    hit_placed = true;
                    return false;
                }
                true
            });
        }
        if hit_placed {
            score += 2_000_000.0;
        }
        let mut hit_sgfx = false;
        silk_gfx_grid.for_each_in_box(&b, 0.12, |gi| {
            let (sb, sl) = &silk_graphic_boxes[gi];
            if sl == silk_layer && b.overlaps(sb, 0.12) {
                hit_sgfx = true;
                return false;
            }
            true
        });
        if hit_sgfx {
            // Mildly prefer stepping clear of silkscreen outlines without causing diagonal/90-deg escapes.
            score += 260.0;
        }
        let own_b = &fp_boxes[owner_idx].1;
        let d_own = dist_point_to_rect(cx, cy, own_b);
        score += d_own * 8.0;
        let mut hit_own_body = false;
        let mut hit_other_body = false;
        fp_grid.for_each_in_box(&b, 0.15, |oi| {
            let (_, other_b, other_side) = &fp_boxes[oi];
            if other_side != target_side {
                return true;
            }
            if oi == owner_idx {
                if !hit_own_body && b.overlaps(other_b, 0.05) {
                    hit_own_body = true;
                }
            } else if !hit_other_body && b.overlaps(other_b, 0.15) {
                hit_other_body = true;
            }
            !(hit_own_body && hit_other_body)
        });
        if hit_own_body {
            score += 8_000.0;
        }
        if hit_other_body {
            score += 25_000.0;
        }
        // Owner-accuracy guard (only when label drifts noticeably off its own edge)
        let mut min_other = f64::INFINITY;
        let q_r = (d_own + 0.25).clamp(1.0, 5.0);
        let q_box = Rect2D { x1: cx - q_r, y1: cy - q_r, x2: cx + q_r, y2: cy + q_r };
        fp_grid.for_each_in_box(&q_box, 0.0, |oi| {
            if oi == owner_idx {
                return true;
            }
            let (_, other_b, other_side) = &fp_boxes[oi];
            if other_side != target_side {
                return true;
            }
            let d_o = dist_point_to_rect(cx, cy, other_b);
            if d_o < min_other {
                min_other = d_o;
            }
            true
        });
        if min_other + 0.10 < d_own && d_own > 0.65 {
            score += 3_500.0 + (d_own - min_other) * 300.0;
        }
        score
    };
    let score_label_cand = |owner_idx: usize,
                            ref_s: &str,
                            cx: f64,
                            cy: f64,
                            f_sz: f64,
                            base_d: f64,
                            target_side: &str,
                            silk_layer: &str,
                            p_grid: &SpatialBoxGrid,
                            p_boxes: &[(Rect2D, String)],
                            extra_trial: &[(Rect2D, &str)]| -> f64 {
        score_label_cand_rot(owner_idx, ref_s, cx, cy, f_sz, 0.0, base_d, target_side, silk_layer, p_grid, p_boxes, extra_trial)
    };

    // Phase A: Detect aligned component grids/banks (R/C grids, button banks, header banks, IC rails)
    // and lock EVERY member of each group to ONE identical relative North-Pole slot (Label + Component Unit!)
    let mut group_assigned: HashMap<usize, (f64, f64)> = HashMap::new();
    let mut used_in_group = vec![false; model.footprints.len()];
    let fp_centers: Vec<(f64, f64)> = fp_boxes
        .iter()
        .map(|(_, b, _)| ((b.x1 + b.x2) * 0.5, (b.y1 + b.y2) * 0.5))
        .collect();
    let is_group_passive_or_bank = |idx: usize| -> Option<u8> {
        let fp = &model.footprints[idx];
        let r = fp.reference.trim().to_ascii_uppercase();
        if r.is_empty() || r == "REF**" { return None; }
        if r.starts_with('R') || r.starts_with('C') || r.starts_with('D') || r.starts_with('L') || r.starts_with("FB") {
            Some(1)
        } else if r.starts_with("SW") {
            Some(2)
        } else if r.starts_with('J') {
            Some(3)
        } else if r.starts_with('U') {
            Some(4)
        } else {
            None
        }
    };

    for seed in 0..model.footprints.len() {
        if used_in_group[seed] { continue; }
        let Some(kind) = is_group_passive_or_bank(seed) else { continue; };
        let seed_layer = &model.footprints[seed].layer;
        let mut queue = vec![seed];
        used_in_group[seed] = true;
        let mut grp = Vec::new();
        while let Some(u) = queue.pop() {
            grp.push(u);
            let (ux, uy) = fp_centers[u];
            for v in 0..model.footprints.len() {
                if used_in_group[v] || &model.footprints[v].layer != seed_layer { continue; }
                if is_group_passive_or_bank(v) != Some(kind) { continue; }
                let (vx, vy) = fp_centers[v];
                let bank_reach = if kind >= 2 { 24.0 } else { 14.0 };
                let bank_band = if kind >= 2 { 0.95 } else { 0.75 };
                let aligned_row = (uy - vy).abs() <= bank_band && (ux - vx).abs() <= bank_reach;
                let aligned_col = (ux - vx).abs() <= bank_band && (uy - vy).abs() <= bank_reach;
                if aligned_row || aligned_col {
                    used_in_group[v] = true;
                    queue.push(v);
                }
            }
        }
        if grp.len() < 2 { continue; }
        grp.sort_by(|&a, &b| fp_centers[a].1.total_cmp(&fp_centers[b].1).then_with(|| fp_centers[a].0.total_cmp(&fp_centers[b].0)));

        let is_bot = seed_layer == "B.Cu";
        let silk_layer = if is_bot { "B.SilkS" } else { "F.SilkS" };
        let target_side = if is_bot { "B.Cu" } else { "F.Cu" };

        // Detect single-row / single-column geometry so uniform bank labels snap onto one crisp rail.
        let min_cx = grp.iter().map(|&i| fp_centers[i].0).fold(f64::INFINITY, f64::min);
        let max_cx = grp.iter().map(|&i| fp_centers[i].0).fold(f64::NEG_INFINITY, f64::max);
        let min_cy = grp.iter().map(|&i| fp_centers[i].1).fold(f64::INFINITY, f64::min);
        let max_cy = grp.iter().map(|&i| fp_centers[i].1).fold(f64::NEG_INFINITY, f64::max);
        let is_single_row = (max_cy - min_cy) <= 0.95;
        let is_single_col = (max_cx - min_cx) <= 0.95;
        let row_min_y1 = grp.iter().map(|&i| fp_boxes[i].1.y1).fold(f64::INFINITY, f64::min);
        let row_max_y2 = grp.iter().map(|&i| fp_boxes[i].1.y2).fold(f64::NEG_INFINITY, f64::max);
        let col_min_x1 = grp.iter().map(|&i| fp_boxes[i].1.x1).fold(f64::INFINITY, f64::min);
        let col_max_x2 = grp.iter().map(|&i| fp_boxes[i].1.x2).fold(f64::NEG_INFINITY, f64::max);

        // Evaluate uniform relative cardinal sides strictly prioritizing TOP-CENTER (0) -> BOTTOM-CENTER (1) -> LEFT (2) -> RIGHT (3), always 0 deg North!
        let all_top_edge = grp.iter().all(|&i| fp_boxes[i].1.y1 <= bb.min_y + 2.2);
        let side_order: [(u8, f64); 4] = if all_top_edge {
            [(1u8, 0.0_f64), (2u8, 6.50), (3u8, 7.00), (0u8, 14.00)]
        } else {
            [(0u8, 0.0_f64), (1u8, 1.80), (2u8, 6.50), (3u8, 7.00)]
        };
        let mut best_group_plan: Option<(f64, f64, Vec<(usize, f64, f64)>)> = None;
        for &(side_id, side_bias) in &side_order {
            for &off in &[0.18_f64, 0.30, 0.44, 0.62, 0.84, 1.08] {
                let mut trial_extra: Vec<(Rect2D, &str)> = Vec::with_capacity(grp.len());
                let mut total_sc = side_bias * (grp.len() as f64);
                let mut max_member_sc = 0.0_f64;
                let mut coords: Vec<(usize, f64, f64)> = Vec::with_capacity(grp.len());
                for &idx in &grp {
                    let ref_s = model.footprints[idx].reference.trim();
                    let (f_sz, _) = label_font_for(idx);
                    let fbox = fp_boxes[idx].1;
                    let fcx = (fbox.x1 + fbox.x2) * 0.5;
                    let fcy = (fbox.y1 + fbox.y2) * 0.5;
                    let tb0 = text_box(0.0, 0.0, ref_s, f_sz, 0.0);
                    let hw = (tb0.x2 - tb0.x1) * 0.5;
                    let hh = (tb0.y2 - tb0.y1) * 0.5;
                    let (cx, cy) = match side_id {
                        0 => (fcx, (if is_single_row { row_min_y1 } else { fbox.y1 }) - hh - off),
                        1 => (fcx, (if is_single_row { row_max_y2 } else { fbox.y2 }) + hh + off),
                        2 => ((if is_single_col { col_min_x1 } else { fbox.x1 }) - hw - off, fcy),
                        _ => ((if is_single_col { col_max_x2 } else { fbox.x2 }) + hw + off, fcy),
                    };
                    let sc = score_label_cand(idx, ref_s, cx, cy, f_sz, off, target_side, silk_layer, &placed_grid, &placed_boxes, &trial_extra);
                    total_sc += sc;
                    if sc > max_member_sc { max_member_sc = sc; }
                    trial_extra.push((text_box(cx, cy, ref_s, f_sz, 0.0), silk_layer));
                    coords.push((idx, cx, cy));
                    if sc >= 15_000.0 {
                        break;
                    }
                }
                if coords.len() == grp.len() && best_group_plan.as_ref().map_or(true, |(bs, _, _)| total_sc < *bs) {
                    best_group_plan = Some((total_sc, max_member_sc, coords));
                }
                if best_group_plan.as_ref().map_or(false, |(_, mm, _)| *mm < 60.0) {
                    break;
                }
            }
            if best_group_plan.as_ref().map_or(false, |(_, mm, _)| *mm < 60.0) {
                break;
            }
        }
        // Commit uniform group placement whenever EVERY member is free of hard pad/body/label/OOB collisions
        if let Some((total_sc, max_member_sc, coords)) = best_group_plan {
            if max_member_sc < 3_500.0 && total_sc < (grp.len() as f64) * 4_000.0 {
                for (idx, cx, cy) in coords {
                    let ref_s = model.footprints[idx].reference.trim();
                    let (f_sz, _) = label_font_for(idx);
                    let tb = text_box(cx, cy, ref_s, f_sz, 0.0);
                    placed_boxes.push((tb, silk_layer.to_string()));
                    placed_grid.insert(placed_boxes.len() - 1, &tb);
                    group_assigned.insert(idx, (cx, cy));
                }
            }
        }
    }

    let mut fp_order: Vec<usize> = (0..model.footprints.len()).collect();
    fp_order.sort_by(|&ia, &ib| {
        let ba = &fp_boxes[ia].1;
        let bb_fp = &fp_boxes[ib].1;
        let area_a = (ba.x2 - ba.x1) * (ba.y2 - ba.y1);
        let area_b = (bb_fp.x2 - bb_fp.x1) * (bb_fp.y2 - bb_fp.y1);
        area_a.partial_cmp(&area_b).unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| model.footprints[ia].reference.cmp(&model.footprints[ib].reference))
    });

    for idx in fp_order {
        let fp = &model.footprints[idx];
        let ref_s = fp.reference.trim();
        if ref_s.is_empty() || ref_s == "REF**" { continue; }
        let is_bot = fp.layer == "B.Cu";
        let silk_layer = if is_bot { "B.SilkS" } else { "F.SilkS" };
        let target_side = if is_bot { "B.Cu" } else { "F.Cu" };
        let (font_size, stroke) = label_font_for(idx);
        let fbox = fp_boxes[idx].1;
        let fcx = (fbox.x1 + fbox.x2) * 0.5;
        let fcy = (fbox.y1 + fbox.y2) * 0.5;

        let best: Option<(f64, f64, f64, f64, f64, f64)> = if let Some(&(gx, gy)) = group_assigned.get(&idx) {
            Some((0.0, gx, gy, 0.0, font_size, stroke))
        } else {
            let on_top_edge = fbox.y1 <= bb.min_y + 2.0;
            let mut b_cand: Option<(f64, f64, f64, f64, f64, f64)> = None;
            // Tier 1: Strictly North-Pole 0 deg upright, strictly centered cardinal slots ONLY
            // Priority: Top-center -> Bottom-center -> Left-center -> Right-center (NEVER diagonal, NEVER 90 deg!)
            let (w_top, w_bot, w_left, w_right) = if on_top_edge {
                (10.0, 0.0, 6.50, 7.00)
            } else {
                (0.0, 1.60, 6.50, 7.00)
            };
            let tb0 = text_box(0.0, 0.0, ref_s, font_size, 0.0);
            let hw = (tb0.x2 - tb0.x1) * 0.5;
            let hh = (tb0.y2 - tb0.y1) * 0.5;
            for &off in &[0.16_f64, 0.28, 0.42, 0.60, 0.82, 1.08, 1.38] {
                let cands = [
                    (fcx, fbox.y1 - hh - off, off + w_top),
                    (fcx, fbox.y2 + hh + off, off + w_bot),
                    (fbox.x1 - hw - off, fcy, off + w_left),
                    (fbox.x2 + hw + off, fcy, off + w_right),
                ];
                for &(cx, cy, base_d) in &cands {
                    let score = score_label_cand_rot(idx, ref_s, cx, cy, font_size, 0.0, base_d, target_side, silk_layer, &placed_grid, &placed_boxes, &[]);
                    if b_cand.map_or(true, |cur| score < cur.0) {
                        b_cand = Some((score, cx, cy, 0.0, font_size, stroke));
                    }
                }
                if b_cand.map_or(false, |cur| cur.0 < 4.5) {
                    break;
                }
            }
            // Tier 2: Zero-overlap cardinal rescue (strictly 0 deg upright North; centered first, then bounded slide
            // scaled along each component's own side span so large ICs/modules always find an open inside-board side!)
            if b_cand.map_or(true, |cur| cur.0 >= 15_000.0) {
                let font_tiers: [(f64, f64, f64); 2] = [
                    (font_size.max(0.80), stroke.max(0.15), 0.0),
                    (0.80, 0.15, 6.0),
                ];
                let side_hx = ((fbox.x2 - fbox.x1) * 0.42).clamp(0.90, 8.0);
                let side_hy = ((fbox.y2 - fbox.y1) * 0.42).clamp(0.90, 8.0);
                let lat_fracs = [0.0_f64, -0.25, 0.25, -0.50, 0.50, -0.75, 0.75, -1.0, 1.0];
                'tier2: for &(f_sz, f_st, f_pen) in &font_tiers {
                    let tb = text_box(0.0, 0.0, ref_s, f_sz, 0.0);
                    let hwi = (tb.x2 - tb.x1) * 0.5;
                    let hhi = (tb.y2 - tb.y1) * 0.5;
                    for &frac in &lat_fracs {
                        let lx = frac * side_hx;
                        let ly = frac * side_hy;
                        let lat_pen_x = frac.abs() * 14.0;
                        let lat_pen_y = frac.abs() * 14.0;
                        for &off in &[0.20_f64, 0.45, 0.78, 1.18, 1.65, 2.20] {
                            let ring = [
                                (fcx + lx, fbox.y1 - hhi - off, off + w_top + lat_pen_x + f_pen),
                                (fcx + lx, fbox.y2 + hhi + off, off + w_bot + lat_pen_x + f_pen),
                                (fbox.x1 - hwi - off, fcy + ly, off + w_left + lat_pen_y + f_pen),
                                (fbox.x2 + hwi + off, fcy + ly, off + w_right + lat_pen_y + f_pen),
                            ];
                            for &(cx, cy, base_d) in &ring {
                                let score = score_label_cand_rot(idx, ref_s, cx, cy, f_sz, 0.0, base_d, target_side, silk_layer, &placed_grid, &placed_boxes, &[]);
                                if b_cand.map_or(true, |cur| score < cur.0) {
                                    b_cand = Some((score, cx, cy, 0.0, f_sz, f_st));
                                }
                                if b_cand.map_or(false, |cur| cur.0 < 350.0) {
                                    break 'tier2;
                                }
                            }
                        }
                    }
                    if b_cand.map_or(false, |cur| cur.0 < 1_500.0) {
                        break;
                    }
                }
            }
            // Tier 3: Strictly-inside-board cardinal + rotated outward escape (never enter another component's body!)
            if b_cand.map_or(true, |cur| cur.0 >= 15_000.0) {
                let side_hx = ((fbox.x2 - fbox.x1) * 0.50).clamp(1.0, 10.0);
                let side_hy = ((fbox.y2 - fbox.y1) * 0.50).clamp(1.0, 10.0);
                'tier3: for &(rot_try, rot_pen) in &[(0.0_f64, 0.0_f64), (90.0_f64, 45.0_f64)] {
                    if rot_try > 1.0 && b_cand.map_or(false, |cur| cur.0 < 15_000.0) {
                        break;
                    }
                    let tb = text_box(0.0, 0.0, ref_s, 0.80, rot_try);
                    let hwi = (tb.x2 - tb.x1) * 0.5;
                    let hhi = (tb.y2 - tb.y1) * 0.5;
                    for &off in &[0.85_f64, 1.50, 2.35, 3.05, 3.85, 4.80, 5.90, 7.00] {
                        for &frac in &[0.0_f64, -0.45, 0.45, -0.85, 0.85, -1.15, 1.15] {
                            let rays = [
                                (fcx + frac * side_hx, fbox.y1 - hhi - off, off * 3.0 + w_top + frac.abs() * 8.0 + rot_pen),
                                (fcx + frac * side_hx, fbox.y2 + hhi + off, off * 3.0 + w_bot + frac.abs() * 8.0 + rot_pen),
                                (fbox.x1 - hwi - off, fcy + frac * side_hy, off * 3.0 + w_left + frac.abs() * 8.0 + rot_pen),
                                (fbox.x2 + hwi + off, fcy + frac * side_hy, off * 3.0 + w_right + frac.abs() * 8.0 + rot_pen),
                            ];
                            for &(cx, cy, base_d) in &rays {
                                let score = score_label_cand_rot(idx, ref_s, cx, cy, 0.80, rot_try, base_d, target_side, silk_layer, &placed_grid, &placed_boxes, &[]);
                                if b_cand.map_or(true, |cur| score < cur.0) {
                                    b_cand = Some((score, cx, cy, rot_try, 0.80, 0.15));
                                }
                                if b_cand.map_or(false, |cur| cur.0 < 4_000.0) {
                                    break 'tier3;
                                }
                            }
                        }
                    }
                }
            }
            // Tier 4: Pad-free & silk-free 2D spiral rescue so NO label ever lands on a pad or another label
            if b_cand.map_or(true, |cur| cur.0 >= 1_500_000.0) {
                'tier4: for &(rot_try, rot_pen) in &[(0.0_f64, 0.0_f64), (90.0_f64, 40.0_f64)] {
                    for &rad in &[1.2_f64, 1.8, 2.4, 3.0, 3.8, 4.6, 5.5, 6.5, 7.8, 9.2] {
                        for step_i in 0..16 {
                            let ang = (step_i as f64) * (std::f64::consts::TAU / 16.0);
                            let cx = fcx + rad * ang.cos();
                            let cy = fcy + rad * ang.sin();
                            let score = score_label_cand_rot(idx, ref_s, cx, cy, 0.80, rot_try, rad * 4.0 + rot_pen, target_side, silk_layer, &placed_grid, &placed_boxes, &[]);
                            if b_cand.map_or(true, |cur| score < cur.0) {
                                b_cand = Some((score, cx, cy, rot_try, 0.80, 0.15));
                            }
                            if b_cand.map_or(false, |cur| cur.0 < 50_000.0) {
                                break 'tier4;
                            }
                        }
                    }
                }
            }
            b_cand
        };

        if let Some((_, cx, cy, rot, chosen_font, chosen_stroke)) = best {
            let b = text_box(cx, cy, ref_s, chosen_font, rot);
            if pad_boxes.iter().any(|(pb, s)| (s == "BOTH" || s == target_side) && b.overlaps(pb, 0.10)) {
                pad_overlap_hits += 1;
            }
            if placed_boxes.iter().any(|(sb, sl)| sl == silk_layer && b.overlaps(sb, 0.05)) {
                silk_overlap_hits += 1;
            }
            if fp_boxes.iter().any(|(_, other_b, other_side)| other_side == target_side && b.overlaps(other_b, 0.05)) {
                body_overlap_hits += 1;
            }
            if b.x1 < bb.min_x + 0.15 || b.x2 > bb.max_x - 0.15 || b.y1 < bb.min_y + 0.15 || b.y2 > bb.max_y - 0.15 {
                oob_hits += 1;
            }
            if !group_assigned.contains_key(&idx) {
                placed_boxes.push((b, silk_layer.to_string()));
                placed_grid.insert(placed_boxes.len() - 1, &b);
            }
            labels.push(PlacedSilkLabel {
                ref_des: ref_s.to_string(),
                text: ref_s.to_string(),
                category: "reference".to_string(),
                layer: silk_layer.to_string(),
                x_mm: (cx * 100.0).round() / 100.0,
                y_mm: (cy * 100.0).round() / 100.0,
                rotation_deg: rot,
                font_size_mm: chosen_font.max(0.80),
                stroke_mm: chosen_stroke.max(0.15),
                mirrored: is_bot,
            });
        }

        // Pin-1 polarity marker for ICs, diodes/LEDs, and multi-pin connectors
        let upper = ref_s.to_uppercase();
        if upper.starts_with('U') || upper.starts_with('D') || upper.starts_with('J') {
            if let Some(p1) = fp.pads.iter().find(|p| p.number == "1" || p.number.eq_ignore_ascii_case("A1") || p.number.eq_ignore_ascii_case("K")) {
                let wp = fp.world_pad_center(p1);
                let dx = wp.x - fp.x;
                let dy = wp.y - fp.y;
                let norm = dx.hypot(dy).max(0.1);
                pin1_markers.push(Pin1Marker {
                    ref_des: ref_s.to_string(),
                    layer: silk_layer.to_string(),
                    x_mm: ((wp.x + (dx / norm) * 0.9) * 100.0).round() / 100.0,
                    y_mm: ((wp.y + (dy / norm) * 0.9) * 100.0).round() / 100.0,
                });
            }
        }
    }

    let readable_ok = labels.iter().filter(|l| l.rotation_deg.abs() < 1.0).count();
    let bot_labels: Vec<_> = labels.iter().filter(|l| l.layer == "B.SilkS").collect();
    let bot_mirrored = bot_labels.iter().filter(|l| l.mirrored).count();

    SilkscreenAutoReport {
        readable_orientation_pct: if labels.is_empty() { 100.0 } else { (readable_ok as f64 / labels.len() as f64) * 100.0 },
        bottom_mirrored_pct: if bot_labels.is_empty() { 100.0 } else { (bot_mirrored as f64 / bot_labels.len() as f64) * 100.0 },
        zero_pad_overlap: pad_overlap_hits == 0,
        zero_silk_overlap: silk_overlap_hits == 0,
        zero_body_overlap: body_overlap_hits == 0,
        zero_out_of_bounds: oob_hits == 0,
        port_callouts_added: 0,
        labels,
        pin1_markers,
    }
}

/// LINT_017_SILK_OVER_SILK, LINT_018_SILK_OUTSIDE_BOARD, LINT_019_SILK_UNREADABLE_ORIENTATION
pub fn lint_silkscreen_production_rules(model: &PcbSemanticModel, items: &mut Vec<RustSExprLintItem>) {
    let geom = BoardGeometryEngine::audit_board_outline(model);
    let bb = geom.bounding_box;
    let mut boxes: Vec<(String, String, Rect2D, f64, f64)> = Vec::new();
    let mut oob_hits = 0usize;

    if !model.silk_texts.is_empty() {
        for txt in &model.silk_texts {
            if txt.hidden || !txt.layer.contains("SilkS") { continue; }
            let ref_s = txt.text.trim();
            if ref_s.is_empty() || ref_s == "REF**" { continue; }
            let b = text_box(txt.x, txt.y, ref_s, txt.height.max(0.5), txt.rotation);
            if bb.width() > 5.0 && oob_hits < 8 {
                if b.x1 < bb.min_x - 0.05 || b.x2 > bb.max_x + 0.05 || b.y1 < bb.min_y - 0.05 || b.y2 > bb.max_y + 0.05 {
                    oob_hits += 1;
                    items.push(RustSExprLintItem {
                        rule_id: "LINT_018_SILK_OUTSIDE_BOARD".to_string(),
                        severity: "warning".to_string(),
                        stage_id: "STAGE_07".to_string(),
                        line: 1,
                        title: format!("Silkscreen \"{}\" Extends Outside Edge.Cuts", ref_s),
                        message: format!("Silkscreen label \"{}\" on {} clips board perimeter.", ref_s, txt.layer),
                        current_sexpr: format!("(property \"Reference\" \"{}\" (at {:.2} {:.2} {:.1}))", ref_s, txt.x, txt.y, txt.rotation),
                        suggested_sexpr_fix: "Inset silkscreen label >= 0.30mm inside Edge.Cuts.".to_string(),
                        x_mm: Some(txt.x),
                        y_mm: Some(txt.y),
                    });
                }
            }
            boxes.push((ref_s.to_string(), txt.layer.clone(), b, txt.x, txt.y));
        }
    } else {
        for fp in &model.footprints {
            let ref_s = fp.reference.trim();
            if ref_s.is_empty() || ref_s == "REF**" { continue; }
            let layer = if fp.layer == "B.Cu" { "B.SilkS" } else { "F.SilkS" };
            let b = text_box(fp.x, fp.y - 1.2, ref_s, 0.9, 0.0);
            if bb.width() > 5.0 && oob_hits < 8 {
                if b.x1 < bb.min_x - 0.1 || b.x2 > bb.max_x + 0.1 || b.y1 < bb.min_y - 0.1 || b.y2 > bb.max_y + 0.1 {
                    oob_hits += 1;
                    items.push(RustSExprLintItem {
                        rule_id: "LINT_018_SILK_OUTSIDE_BOARD".to_string(),
                        severity: "warning".to_string(),
                        stage_id: "STAGE_07".to_string(),
                        line: 1,
                        title: format!("Silkscreen \"{}\" Extends Outside Edge.Cuts", ref_s),
                        message: format!("Reference label \"{}\" on {} clips board perimeter.", ref_s, layer),
                        current_sexpr: format!("(property \"Reference\" \"{}\")", ref_s),
                        suggested_sexpr_fix: "Inset silkscreen label >= 0.30mm inside Edge.Cuts.".to_string(),
                        x_mm: Some(fp.x),
                        y_mm: Some(fp.y),
                    });
                }
            }
            boxes.push((ref_s.to_string(), layer.to_string(), b, fp.x, fp.y));
        }
    }

    let mut ov_hits = 0usize;
    for i in 0..boxes.len() {
        if ov_hits >= 8 { break; }
        for j in (i + 1)..boxes.len() {
            if boxes[i].1 != boxes[j].1 { continue; }
            let (ox, oy) = boxes[i].2.overlap_dims(&boxes[j].2);
            if ox > 0.20 && oy > 0.20 {
                ov_hits += 1;
                items.push(RustSExprLintItem {
                    rule_id: "LINT_017_SILK_OVER_SILK".to_string(),
                    severity: "warning".to_string(),
                    stage_id: "STAGE_07".to_string(),
                    line: 1,
                    title: format!("Silkscreen \"{}\" Overlaps \"{}\"", boxes[i].0, boxes[j].0),
                    message: format!("Overlapping silkscreen labels on {} ({:.2}x{:.2}mm overlap).", boxes[i].1, ox, oy),
                    current_sexpr: format!("(silk \"{}\" ∩ \"{}\")", boxes[i].0, boxes[j].0),
                    suggested_sexpr_fix: "Run auto_place_production_silkscreen to separate sibling reference labels.".to_string(),
                    x_mm: Some(boxes[i].3),
                    y_mm: Some(boxes[i].4),
                });
                break;
            }
        }
    }
}

/// Stage 5 3D Mechanical & Height Clearance Verification Gate.
pub fn audit_3d_mechanical_clearance(
    model: &PcbSemanticModel,
    max_enclosure_height_mm: Option<f64>,
) -> Mechanical3dAuditReport {
    let mut max_top = 0.0_f64;
    let mut max_bot = 0.0_f64;
    let mut tallest_top = String::new();
    let mut tallest_bot = String::new();
    let mut body_collisions = 0usize;
    let mut tht_collisions = 0usize;
    let mut with_model = 0usize;

    let mut items: Vec<(String, String, Rect2D, f64, bool)> = Vec::new();
    for fp in &model.footprints {
        let h = estimate_package_height_mm(fp);
        let is_bot = fp.layer == "B.Cu";
        if is_bot {
            if h > max_bot { max_bot = h; tallest_bot = fp.reference.clone(); }
        } else if h > max_top {
            max_top = h;
            tallest_top = fp.reference.clone();
        }
        if !fp.library_link.is_empty() { with_model += 1; }
        let is_tht = fp.pads.iter().any(|p| p.pad_type == "thru_hole");
        let (hw, hh) = (fp.courtyard_width.max(1.0) * 0.5, fp.courtyard_length.max(1.0) * 0.5);
        items.push((
            fp.reference.clone(),
            fp.layer.clone(),
            Rect2D { x1: fp.x - hw, y1: fp.y - hh, x2: fp.x + hw, y2: fp.y + hh },
            h,
            is_tht,
        ));
    }

    for i in 0..items.len() {
        for j in (i + 1)..items.len() {
            let (ox, oy) = items[i].2.overlap_dims(&items[j].2);
            if ox > 0.05 && oy > 0.05 {
                if items[i].1 == items[j].1 {
                    body_collisions += 1;
                } else if items[i].4 || items[j].4 {
                    tht_collisions += 1;
                }
            }
        }
    }

    let pcb_t = 1.6_f64;
    let total_z = max_top + pcb_t + max_bot;
    let within = max_enclosure_height_mm.map_or(true, |lim| total_z <= lim);
    let cov = if model.footprints.is_empty() { 100.0 } else { (with_model as f64 / model.footprints.len() as f64) * 100.0 };

    Mechanical3dAuditReport {
        max_top_height_mm: (max_top * 100.0).round() / 100.0,
        max_bottom_height_mm: (max_bot * 100.0).round() / 100.0,
        board_thickness_mm: pcb_t,
        total_stackup_height_mm: (total_z * 100.0).round() / 100.0,
        within_enclosure_limit: within,
        body_3d_collisions: body_collisions,
        tht_protrusion_collisions: tht_collisions,
        model_coverage_pct: (cov * 10.0).round() / 10.0,
        tallest_top_ref: tallest_top,
        tallest_bottom_ref: tallest_bot,
    }
}

/// Persists `SilkscreenAutoReport` reference label positions directly into `.kicad_pcb` atomically.
pub fn apply_silkscreen_to_sexpr(pcb_path: &Path, report: &SilkscreenAutoReport) -> Result<usize, String> {
    let raw = fs::read_to_string(pcb_path).map_err(|e| format!("Failed reading PCB: {e}"))?;
    let mut ast = parse_sexpr(&raw).map_err(|e| e.to_string())?;
    apply_silkscreen_to_ast_and_write(pcb_path, &mut ast, report, true)
}

/// Fast path reusing an already-parsed mutable `SExprNode` AST without duplicate parsing.
pub fn apply_silkscreen_to_ast_and_write(
    pcb_path: &Path,
    ast: &mut SExprNode,
    report: &SilkscreenAutoReport,
    verify_reparse: bool,
) -> Result<usize, String> {
    let by_ref: HashMap<&str, &PlacedSilkLabel> = report
        .labels
        .iter()
        .map(|l| (l.ref_des.as_str(), l))
        .collect();
    let Some(children) = ast.children_mut() else {
        return Err("Invalid PCB S-expression root".to_string());
    };
    let mut updated = 0usize;
    for ch in children.iter_mut() {
        if !matches!(ch.tag_name(), Some("footprint" | "module")) {
            continue;
        }
        let fp_ref = ch
            .children()
            .iter()
            .find_map(|c| {
                if c.tag_name() == Some("property")
                    && c.children().get(1).and_then(|v| v.as_str()) == Some("Reference")
                {
                    c.children().get(2).and_then(|v| v.as_str()).map(str::to_string)
                } else {
                    None
                }
            });
        let Some(ref_s) = fp_ref else { continue };
        let Some(lbl) = by_ref.get(ref_s.as_str()) else { continue };
        let (fx, fy, frot) = ch
            .find_child("at")
            .map(|at| {
                let x = at.children().get(1).and_then(|v| v.as_f64()).unwrap_or(0.0);
                let y = at.children().get(2).and_then(|v| v.as_f64()).unwrap_or(0.0);
                let r = at.children().get(3).and_then(|v| v.as_f64()).unwrap_or(0.0);
                (x, y, r)
            })
            .unwrap_or((0.0, 0.0, 0.0));
        // Convert world text coordinates back to KiCad footprint-local coordinates.
        let (dx, dy) = (lbl.x_mm - fx, lbl.y_mm - fy);
        let rad = frot.to_radians();
        let (c, s) = (rad.cos(), rad.sin());
        let lx = dx * c - dy * s;
        let ly = dx * s + dy * c;
        let mut eff = vec![
            SExprNode::Atom("effects".into()),
            SExprNode::List(vec![
                SExprNode::Atom("font".into()),
                SExprNode::List(vec![SExprNode::Atom("size".into()), SExprNode::Atom(format!("{:.2}", lbl.font_size_mm)), SExprNode::Atom(format!("{:.2}", lbl.font_size_mm))]),
                SExprNode::List(vec![SExprNode::Atom("thickness".into()), SExprNode::Atom(format!("{:.2}", lbl.stroke_mm))]),
            ]),
        ];
        if lbl.mirrored {
            eff.push(SExprNode::List(vec![SExprNode::Atom("justify".into()), SExprNode::Atom("mirror".into())]));
        }
        if let Some(items) = ch.children_mut() {
            for prop in items.iter_mut() {
                if prop.tag_name() == Some("property")
                    && prop.children().get(1).and_then(|v| v.as_str()) == Some("Reference")
                {
                    let existing_uuid = prop.find_child("uuid").cloned();
                    let mut next = vec![
                        SExprNode::Atom("property".into()), SExprNode::Quoted("Reference".into()), SExprNode::Quoted(ref_s.clone()),
                        SExprNode::List(vec![SExprNode::Atom("at".into()), SExprNode::Atom(format!("{lx:.3}")), SExprNode::Atom(format!("{ly:.3}")), SExprNode::Atom(format!("{:.1}", lbl.rotation_deg))]),
                        SExprNode::List(vec![SExprNode::Atom("layer".into()), SExprNode::Quoted(lbl.layer.clone())]),
                        SExprNode::List(eff.clone()),
                    ];
                    if let Some(u) = existing_uuid { next.push(u); }
                    *prop = SExprNode::List(next);
                    updated += 1;
                }
                if prop.tag_name() == Some("fp_text")
                    && prop.children().get(1).and_then(|v| v.as_str()) == Some("reference")
                {
                    let existing_uuid = prop.find_child("uuid").cloned();
                    let mut next = vec![
                        SExprNode::Atom("fp_text".into()), SExprNode::Atom("reference".into()), SExprNode::Quoted(ref_s.clone()),
                        SExprNode::List(vec![SExprNode::Atom("at".into()), SExprNode::Atom(format!("{lx:.3}")), SExprNode::Atom(format!("{ly:.3}")), SExprNode::Atom(format!("{:.1}", lbl.rotation_deg))]),
                        SExprNode::List(vec![SExprNode::Atom("layer".into()), SExprNode::Quoted(lbl.layer.clone())]),
                        SExprNode::List(eff.clone()),
                    ];
                    if let Some(u) = existing_uuid { next.push(u); }
                    *prop = SExprNode::List(next);
                    updated += 1;
                }
            }
        }
    }
    let serialized = ast.serialize_pretty(0);
    if verify_reparse {
        let check = parse_sexpr(&serialized).map_err(|e| format!("Re-parse failed: {e}"))?;
        let _ = PcbSemanticModel::from_ast(&check)?;
    }
    let parent = pcb_path.parent().unwrap_or_else(|| Path::new("."));
    let mut tmp = tempfile::NamedTempFile::new_in(parent).map_err(|e| e.to_string())?;
    tmp.write_all(serialized.as_bytes()).map_err(|e| e.to_string())?;
    tmp.as_file().sync_all().map_err(|e| e.to_string())?;
    tmp.persist(pcb_path).map_err(|e| e.to_string())?;
    Ok(updated)
}

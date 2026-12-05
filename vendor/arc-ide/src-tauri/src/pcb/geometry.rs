//! Step 3: Exact 2D Computational Geometry Engine for PCB Verification & Routing.
//! Supports `Edge.Cuts` contour manifold checks, exact 2D OBB SAT courtyard overlap
//! (with asymmetric local courtyard origins), point-in-polygon, segment-to-segment,
//! and segment-to-AABB exact distances.

use crate::pcb::model::{EdgePrimitive, FootprintSemantic, PcbSemanticModel, Point2D};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct BoundingBox2D {
    pub min_x: f64,
    pub min_y: f64,
    pub max_x: f64,
    pub max_y: f64,
}

impl BoundingBox2D {
    pub fn width(&self) -> f64 {
        (self.max_x - self.min_x).max(0.0)
    }

    pub fn height(&self) -> f64 {
        (self.max_y - self.min_y).max(0.0)
    }

    pub fn contains_box(&self, inner: &BoundingBox2D, margin: f64) -> bool {
        inner.min_x >= self.min_x + margin
            && inner.max_x <= self.max_x - margin
            && inner.min_y >= self.min_y + margin
            && inner.max_y <= self.max_y - margin
    }

    pub fn overlap_area(&self, other: &BoundingBox2D) -> (f64, f64, f64) {
        let ox = (self.max_x.min(other.max_x) - self.min_x.max(other.min_x)).max(0.0);
        let oy = (self.max_y.min(other.max_y) - self.min_y.max(other.min_y)).max(0.0);
        (ox, oy, ox * oy)
    }

    pub fn point_distance(&self, p: Point2D) -> f64 {
        let dx = if p.x < self.min_x {
            self.min_x - p.x
        } else if p.x > self.max_x {
            p.x - self.max_x
        } else {
            0.0
        };
        let dy = if p.y < self.min_y {
            self.min_y - p.y
        } else if p.y > self.max_y {
            p.y - self.max_y
        } else {
            0.0
        };
        dx.hypot(dy)
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct BoardGeometryAudit {
    pub is_closed_watertight: bool,
    pub has_self_intersections: bool,
    pub open_gap_endpoints: Vec<Point2D>,
    pub self_intersection_points: Vec<Point2D>,
    pub bounding_box: BoundingBox2D,
    pub board_area_mm2: f64,
}

fn check_single_obb_sat(
    a: &FootprintSemantic,
    box_a: (f64, f64, f64, f64),
    b: &FootprintSemantic,
    box_b: (f64, f64, f64, f64),
) -> Option<(f64, Point2D)> {
    let rad_a = a.rotation.to_radians();
    let rad_b = b.rotation.to_radians();
    let axes = [
        Point2D { x: rad_a.cos(), y: rad_a.sin() },
        Point2D { x: -rad_a.sin(), y: rad_a.cos() },
        Point2D { x: rad_b.cos(), y: rad_b.sin() },
        Point2D { x: -rad_b.sin(), y: rad_b.cos() },
    ];
    let corners_of = |fp: &FootprintSemantic, bx: (f64, f64, f64, f64)| -> ([Point2D; 4], Point2D) {
        let local = [
            (bx.0, bx.1),
            (bx.2, bx.1),
            (bx.2, bx.3),
            (bx.0, bx.3),
        ];
        let mut out = [Point2D { x: 0.0, y: 0.0 }; 4];
        for (idx, (lx, ly)) in local.iter().enumerate() {
            out[idx] = fp.world_point(*lx, *ly);
        }
        let ctr = fp.world_point((bx.0 + bx.2) * 0.5, (bx.1 + bx.3) * 0.5);
        (out, ctr)
    };
    let (ca, center_a) = corners_of(a, box_a);
    let (cb, center_b) = corners_of(b, box_b);
    let dx = center_b.x - center_a.x;
    let dy = center_b.y - center_a.y;
    let mut min_overlap = f64::INFINITY;
    let mut best_axis = Point2D { x: 1.0, y: 0.0 };
    for ax in &axes {
        let mut min_a = f64::INFINITY;
        let mut max_a = f64::NEG_INFINITY;
        for p in &ca {
            let proj = p.x * ax.x + p.y * ax.y;
            min_a = min_a.min(proj);
            max_a = max_a.max(proj);
        }
        let mut min_b = f64::INFINITY;
        let mut max_b = f64::NEG_INFINITY;
        for p in &cb {
            let proj = p.x * ax.x + p.y * ax.y;
            min_b = min_b.min(proj);
            max_b = max_b.max(proj);
        }
        let overlap = max_a.min(max_b) - min_a.max(min_b);
        if overlap <= 0.0 {
            return None;
        }
        if overlap < min_overlap {
            min_overlap = overlap;
            let dot = dx * ax.x + dy * ax.y;
            let sign = if dot >= 0.0 { 1.0 } else { -1.0 };
            best_axis = Point2D {
                x: ax.x * sign,
                y: ax.y * sign,
            };
        }
    }
    Some((min_overlap, best_axis))
}

/// Exact 2D Oriented Bounding Box (OBB) Separating Axis Theorem (SAT) overlap test.
/// Tests exact pairwise `courtyard_sub_boxes` when either footprint is non-convex (e.g. T/L RF
/// modules or notched connectors) while preserving zero-alloc single-OBB speed otherwise.
pub fn check_obb_sat_overlap(a: &FootprintSemantic, b: &FootprintSemantic) -> Option<(f64, Point2D)> {
    let single_a = (
        a.courtyard_offset_x - a.courtyard_width * 0.5,
        a.courtyard_offset_y - a.courtyard_length * 0.5,
        a.courtyard_offset_x + a.courtyard_width * 0.5,
        a.courtyard_offset_y + a.courtyard_length * 0.5,
    );
    let single_b = (
        b.courtyard_offset_x - b.courtyard_width * 0.5,
        b.courtyard_offset_y - b.courtyard_length * 0.5,
        b.courtyard_offset_x + b.courtyard_width * 0.5,
        b.courtyard_offset_y + b.courtyard_length * 0.5,
    );
    if a.courtyard_sub_boxes.len() < 2 && b.courtyard_sub_boxes.len() < 2 {
        return check_single_obb_sat(a, single_a, b, single_b);
    }
    check_single_obb_sat(a, single_a, b, single_b)?;

    let mut best: Option<(f64, Point2D)> = None;
    let a_single_arr = [BoundingBox2D {
        min_x: single_a.0,
        min_y: single_a.1,
        max_x: single_a.2,
        max_y: single_a.3,
    }];
    let b_single_arr = [BoundingBox2D {
        min_x: single_b.0,
        min_y: single_b.1,
        max_x: single_b.2,
        max_y: single_b.3,
    }];
    let a_list: &[BoundingBox2D] = if a.courtyard_sub_boxes.len() >= 2 {
        &a.courtyard_sub_boxes
    } else {
        &a_single_arr
    };
    let b_list: &[BoundingBox2D] = if b.courtyard_sub_boxes.len() >= 2 {
        &b.courtyard_sub_boxes
    } else {
        &b_single_arr
    };
    for sa in a_list {
        for sb in b_list {
            if let Some((pen, axis)) = check_single_obb_sat(
                a,
                (sa.min_x, sa.min_y, sa.max_x, sa.max_y),
                b,
                (sb.min_x, sb.min_y, sb.max_x, sb.max_y),
            ) {
                if best.map_or(true, |(bp, _)| pen > bp) {
                    best = Some((pen, axis));
                }
            }
        }
    }
    best
}

/// Ray-casting point-in-polygon test for zone fills and keepout polygons.
pub fn point_in_polygon(p: Point2D, poly: &[Point2D]) -> bool {
    if poly.len() < 3 {
        return false;
    }
    let mut inside = false;
    let mut j = poly.len() - 1;
    for i in 0..poly.len() {
        let pi = poly[i];
        let pj = poly[j];
        let intersect = ((pi.y > p.y) != (pj.y > p.y))
            && (p.x < (pj.x - pi.x) * (p.y - pi.y) / (pj.y - pi.y + 1e-12) + pi.x);
        if intersect {
            inside = !inside;
        }
        j = i;
    }
    inside
}

/// Exact distance from a line segment `[a, b]` to an axis-aligned rectangle `rect`.
/// Exact distance from world point `p` to a rotated KiCad pad (`circle`, `oval` stadium, `roundrect`, or `rect`).
pub fn point_to_pad_distance(
    p: Point2D,
    pad_center: Point2D,
    width: f64,
    height: f64,
    kicad_pad_rot_deg: f64,
    shape: &str,
) -> f64 {
    let rad = kicad_pad_rot_deg.to_radians();
    let (c, s) = (rad.cos(), rad.sin());
    let dx = p.x - pad_center.x;
    let dy = p.y - pad_center.y;
    let lx = dx * c - dy * s;
    let ly = dx * s + dy * c;
    let hx = (width * 0.5).max(0.0);
    let hy = (height * 0.5).max(0.0);
    if shape == "circle" || (shape == "oval" && (width - height).abs() < 0.01) {
        return (lx.hypot(ly) - hx.max(hy)).max(0.0);
    }
    if shape == "oval" {
        if hx >= hy {
            let spine = hx - hy;
            let qx = lx.clamp(-spine, spine);
            return ((lx - qx).hypot(ly) - hy).max(0.0);
        } else {
            let spine = hy - hx;
            let qy = ly.clamp(-spine, spine);
            return (lx.hypot(ly - qy) - hx).max(0.0);
        }
    }
    if shape == "roundrect" {
        let r = (width.min(height) * 0.25).clamp(0.0, hx.min(hy));
        let ix = (hx - r).max(0.0);
        let iy = (hy - r).max(0.0);
        let ox = (lx.abs() - ix).max(0.0);
        let oy = (ly.abs() - iy).max(0.0);
        return (ox.hypot(oy) - r).max(0.0);
    }
    let ox = (lx.abs() - hx).max(0.0);
    let oy = (ly.abs() - hy).max(0.0);
    ox.hypot(oy)
}

/// Exact minimum distance from world segment `[a, b]` to a rotated KiCad pad (`circle`, `oval`, `roundrect`, `rect`).
pub fn segment_to_pad_distance(
    a: Point2D,
    b: Point2D,
    pad_center: Point2D,
    width: f64,
    height: f64,
    kicad_pad_rot_deg: f64,
    shape: &str,
) -> f64 {
    let rad = kicad_pad_rot_deg.to_radians();
    let (c, s) = (rad.cos(), rad.sin());
    let to_local = |pt: Point2D| -> Point2D {
        let dx = pt.x - pad_center.x;
        let dy = pt.y - pad_center.y;
        Point2D {
            x: dx * c - dy * s,
            y: dx * s + dy * c,
        }
    };
    let la = to_local(a);
    let lb = to_local(b);
    let hx = (width * 0.5).max(0.0);
    let hy = (height * 0.5).max(0.0);
    if shape == "circle" || (shape == "oval" && (width - height).abs() < 0.01) {
        let d = BoardGeometryEngine::point_to_segment_distance(Point2D { x: 0.0, y: 0.0 }, la, lb);
        return (d - hx.max(hy)).max(0.0);
    }
    if shape == "oval" {
        let (sa, sb, r) = if hx >= hy {
            let spine = hx - hy;
            (Point2D { x: -spine, y: 0.0 }, Point2D { x: spine, y: 0.0 }, hy)
        } else {
            let spine = hy - hx;
            (Point2D { x: 0.0, y: -spine }, Point2D { x: 0.0, y: spine }, hx)
        };
        let d = BoardGeometryEngine::segment_to_segment_distance(la, lb, sa, sb);
        return (d - r).max(0.0);
    }
    if shape == "roundrect" {
        let r = (width.min(height) * 0.25).clamp(0.0, hx.min(hy));
        let inner = BoundingBox2D {
            min_x: -(hx - r),
            max_x: hx - r,
            min_y: -(hy - r),
            max_y: hy - r,
        };
        return (segment_to_aabb_distance(la, lb, &inner) - r).max(0.0);
    }
    let rect = BoundingBox2D { min_x: -hx, max_x: hx, min_y: -hy, max_y: hy };
    segment_to_aabb_distance(la, lb, &rect)
}

pub fn segment_to_aabb_distance(a: Point2D, b: Point2D, rect: &BoundingBox2D) -> f64 {
    if (a.x >= rect.min_x && a.x <= rect.max_x && a.y >= rect.min_y && a.y <= rect.max_y)
        || (b.x >= rect.min_x && b.x <= rect.max_x && b.y >= rect.min_y && b.y <= rect.max_y)
    {
        return 0.0;
    }
    let c0 = Point2D { x: rect.min_x, y: rect.min_y };
    let c1 = Point2D { x: rect.max_x, y: rect.min_y };
    let c2 = Point2D { x: rect.max_x, y: rect.max_y };
    let c3 = Point2D { x: rect.min_x, y: rect.max_y };
    BoardGeometryEngine::segment_to_segment_distance(a, b, c0, c1)
        .min(BoardGeometryEngine::segment_to_segment_distance(a, b, c1, c2))
        .min(BoardGeometryEngine::segment_to_segment_distance(a, b, c2, c3))
        .min(BoardGeometryEngine::segment_to_segment_distance(a, b, c3, c0))
}

pub struct BoardGeometryEngine;

impl BoardGeometryEngine {
    /// Audits `Edge.Cuts` primitives for contour closure, dimensions, and self-intersections.
    pub fn audit_board_outline(model: &PcbSemanticModel) -> BoardGeometryAudit {
        let segments = Self::extract_outline_segments(&model.edge_cuts);
        if segments.is_empty() {
            return BoardGeometryAudit {
                is_closed_watertight: false,
                has_self_intersections: false,
                open_gap_endpoints: Vec::new(),
                self_intersection_points: Vec::new(),
                bounding_box: BoundingBox2D {
                    min_x: 0.0,
                    min_y: 0.0,
                    max_x: 0.0,
                    max_y: 0.0,
                },
                board_area_mm2: 0.0,
            };
        }
        let mut min_x = f64::INFINITY;
        let mut min_y = f64::INFINITY;
        let mut max_x = f64::NEG_INFINITY;
        let mut max_y = f64::NEG_INFINITY;
        let mut endpoints: Vec<Point2D> = Vec::with_capacity(segments.len() * 2);
        for (a, b) in &segments {
            min_x = min_x.min(a.x).min(b.x);
            min_y = min_y.min(a.y).min(b.y);
            max_x = max_x.max(a.x).max(b.x);
            max_y = max_y.max(a.y).max(b.y);
            endpoints.push(*a);
            endpoints.push(*b);
        }
        let mut open_gap_endpoints = Vec::new();
        for (i, pt) in endpoints.iter().enumerate() {
            let mut matched = false;
            for (j, other) in endpoints.iter().enumerate() {
                if i != j && pt.dist(*other) <= 0.015 {
                    matched = true;
                    break;
                }
            }
            if !matched {
                open_gap_endpoints.push(*pt);
            }
        }
        let mut self_intersection_points = Vec::new();
        for i in 0..segments.len() {
            for j in (i + 1)..segments.len() {
                let (a1, a2) = segments[i];
                let (b1, b2) = segments[j];
                if a1.dist(b1) <= 0.02
                    || a1.dist(b2) <= 0.02
                    || a2.dist(b1) <= 0.02
                    || a2.dist(b2) <= 0.02
                {
                    continue;
                }
                if let Some(hit) = Self::proper_segment_intersection(a1, a2, b1, b2) {
                    self_intersection_points.push(hit);
                }
            }
        }
        let bbox = BoundingBox2D {
            min_x,
            min_y,
            max_x,
            max_y,
        };
        let board_area_mm2 = bbox.width() * bbox.height();
        BoardGeometryAudit {
            is_closed_watertight: open_gap_endpoints.is_empty(),
            has_self_intersections: !self_intersection_points.is_empty(),
            open_gap_endpoints,
            self_intersection_points,
            bounding_box: bbox,
            board_area_mm2,
        }
    }

    pub fn extract_outline_segments(edges: &[EdgePrimitive]) -> Vec<(Point2D, Point2D)> {
        let mut segs = Vec::new();
        for edge in edges {
            if edge.kind == "rect" {
                let p1 = edge.start;
                let p3 = edge.end;
                let p2 = Point2D { x: p3.x, y: p1.y };
                let p4 = Point2D { x: p1.x, y: p3.y };
                segs.push((p1, p2));
                segs.push((p2, p3));
                segs.push((p3, p4));
                segs.push((p4, p1));
            } else {
                segs.push((edge.start, edge.end));
            }
        }
        segs
    }

    pub fn point_to_segment_distance(p: Point2D, a: Point2D, b: Point2D) -> f64 {
        let dx = b.x - a.x;
        let dy = b.y - a.y;
        let len_sq = dx * dx + dy * dy;
        if len_sq < 1e-12 {
            return p.dist(a);
        }
        let t = (((p.x - a.x) * dx + (p.y - a.y) * dy) / len_sq).clamp(0.0, 1.0);
        let proj = Point2D {
            x: a.x + t * dx,
            y: a.y + t * dy,
        };
        p.dist(proj)
    }

    pub fn segment_to_segment_distance(a1: Point2D, a2: Point2D, b1: Point2D, b2: Point2D) -> f64 {
        if Self::proper_segment_intersection(a1, a2, b1, b2).is_some() {
            return 0.0;
        }
        let d1 = Self::point_to_segment_distance(a1, b1, b2);
        let d2 = Self::point_to_segment_distance(a2, b1, b2);
        let d3 = Self::point_to_segment_distance(b1, a1, a2);
        let d4 = Self::point_to_segment_distance(b2, a1, a2);
        d1.min(d2).min(d3).min(d4)
    }

    pub fn proper_segment_intersection(
        a1: Point2D,
        a2: Point2D,
        b1: Point2D,
        b2: Point2D,
    ) -> Option<Point2D> {
        let d1x = a2.x - a1.x;
        let d1y = a2.y - a1.y;
        let d2x = b2.x - b1.x;
        let d2y = b2.y - b1.y;
        let denom = d1x * d2y - d1y * d2x;
        if denom.abs() < 1e-10 {
            return None;
        }
        let s = ((b1.x - a1.x) * d2y - (b1.y - a1.y) * d2x) / denom;
        let t = ((b1.x - a1.x) * d1y - (b1.y - a1.y) * d1x) / denom;
        if (0.0..=1.0).contains(&s) && (0.0..=1.0).contains(&t) {
            Some(Point2D {
                x: a1.x + s * d1x,
                y: a1.y + s * d1y,
            })
        } else {
            None
        }
    }
}

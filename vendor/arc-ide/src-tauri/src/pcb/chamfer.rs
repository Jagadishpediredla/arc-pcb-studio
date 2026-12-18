//! Deterministic Clearance-Safe 45° Corner Chamfering Engine.
//! Eliminates sharp 90° bends and <85° acute copper acid traps by replacing them with
//! clearance-verified 135° (45° mitered) chamfer segments without introducing shorts.

use crate::pcb::geometry::{
    point_in_polygon, segment_to_pad_distance,
    BoardGeometryEngine, BoundingBox2D,
};
use crate::pcb::model::{PcbSemanticModel, Point2D, TrackSegmentSemantic};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ChamferReport {
    pub corners_found: usize,
    pub corners_chamfered: usize,
    pub corners_skipped_clearance: usize,
    pub collinear_merged: usize,
    pub segments_before: usize,
    pub segments_after: usize,
    pub remaining_90_deg_corners: usize,
    pub remaining_acute_corners: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SharpCornerHit {
    pub net_id: u32,
    pub layer: String,
    pub x_mm: f64,
    pub y_mm: f64,
    pub angle_deg: f64,
    pub is_90_deg: bool,
}

#[derive(Clone)]
struct PadGuard {
    net_id: u32,
    bbox: BoundingBox2D,
    center: Point2D,
    width: f64,
    height: f64,
    rotation: f64,
    shape: String,
    min_r: f64,
    layer_set: Vec<String>,
    is_tht: bool,
}

fn collect_pad_guards(board: &PcbSemanticModel) -> Vec<PadGuard> {
    let mut out = Vec::new();
    for fp in &board.footprints {
        for pad in &fp.pads {
            let c = fp.world_pad_center(pad);
            // KiCad stores pad.rotation as ABSOLUTE board CCW degrees (never add fp.rotation again!)
            let total_rot = (-pad.rotation).to_radians();
            let pw = pad.width * total_rot.cos().abs() + pad.height * total_rot.sin().abs();
            let ph = pad.width * total_rot.sin().abs() + pad.height * total_rot.cos().abs();
            let is_tht = pad.pad_type == "thru_hole"
                || pad.pad_type == "np_thru_hole"
                || pad.layers.iter().any(|l| l == "*.Cu");
            let mut layer_set = pad.layers.clone();
            if layer_set.is_empty() {
                layer_set.push(fp.layer.clone());
            }
            out.push(PadGuard {
                net_id: pad.net_id,
                bbox: BoundingBox2D {
                    min_x: c.x - pw * 0.5,
                    max_x: c.x + pw * 0.5,
                    min_y: c.y - ph * 0.5,
                    max_y: c.y + ph * 0.5,
                },
                center: c,
                width: pad.width,
                height: pad.height,
                rotation: pad.rotation,
                shape: pad.shape.clone(),
                min_r: (pw.min(ph) * 0.5).max(0.14),
                layer_set,
                is_tht,
            });
        }
    }
    out
}

fn pad_on_layer(pad: &PadGuard, layer: &str) -> bool {
    pad.is_tht || pad.layer_set.iter().any(|l| l == layer || l == "*.Cu")
}

fn point_anchored_on_pad_or_via(p: Point2D, net_id: u32, layer: &str, pads: &[PadGuard], board: &PcbSemanticModel) -> bool {
    if board.vias.iter().any(|v| v.net_id == net_id && v.pos.dist(p) <= (v.size * 0.5).max(0.16)) {
        return true;
    }
    pads.iter().any(|pad| {
        pad.net_id == net_id && pad_on_layer(pad, layer) && pad.center.dist(p) <= pad.min_r * 0.95
    })
}

fn matching_pad_or_via_anchor(p: Point2D, net_id: u32, layer: &str, pads: &[PadGuard], board: &PcbSemanticModel) -> Option<usize> {
    for (vi, v) in board.vias.iter().enumerate() {
        if v.net_id == net_id && v.pos.dist(p) <= (v.size * 0.5).max(0.18) {
            return Some(1_000_000 + vi);
        }
    }
    for (pi, pad) in pads.iter().enumerate() {
        if pad.net_id == net_id && pad_on_layer(pad, layer)
            && p.x >= pad.bbox.min_x - 0.03 && p.x <= pad.bbox.max_x + 0.03
            && p.y >= pad.bbox.min_y - 0.03 && p.y <= pad.bbox.max_y + 0.03
        {
            return Some(pi);
        }
    }
    None
}

fn is_teardrop_flank_with_pads(seg: &TrackSegmentSemantic, board: &PcbSemanticModel, pads: &[PadGuard]) -> bool {
    if seg.uuid.ends_with("-td-L") || seg.uuid.ends_with("-td-R") {
        return true;
    }
    if seg.net_id == 0 || seg.start.dist(seg.end) > 6.5 {
        return false;
    }
    for (p_pad, p_tip) in [(seg.start, seg.end), (seg.end, seg.start)] {
        let Some(anchor_id) = matching_pad_or_via_anchor(p_pad, seg.net_id, &seg.layer, pads, board) else {
            continue;
        };
        let on_parent_stem = board.segments.iter().any(|stem| {
            if std::ptr::eq(stem, seg) || stem.net_id != seg.net_id || stem.layer != seg.layer {
                return false;
            }
            let tip_on_stem = BoardGeometryEngine::point_to_segment_distance(p_tip, stem.start, stem.end) <= 0.03;
            if !tip_on_stem {
                return false;
            }
            matching_pad_or_via_anchor(stem.start, seg.net_id, &seg.layer, pads, board) == Some(anchor_id)
                || matching_pad_or_via_anchor(stem.end, seg.net_id, &seg.layer, pads, board) == Some(anchor_id)
        });
        if on_parent_stem {
            return true;
        }
    }
    false
}

pub fn is_teardrop_segment(seg: &TrackSegmentSemantic, board: &PcbSemanticModel) -> bool {
    let pads = collect_pad_guards(board);
    is_teardrop_flank_with_pads(seg, board, &pads)
}

/// Precomputes teardrop mask for every segment in O(N) using a single pad-guard pass.
pub fn precompute_teardrop_mask(board: &PcbSemanticModel) -> Vec<bool> {
    if board.segments.is_empty() {
        return Vec::new();
    }
    let pads = collect_pad_guards(board);
    board
        .segments
        .iter()
        .map(|seg| is_teardrop_flank_with_pads(seg, board, &pads))
        .collect()
}

/// Counts sharp bends (< 102 deg) between same-net, same-layer trace segments not centered on a pad/via.
pub fn find_sharp_corners(board: &PcbSemanticModel, max_hits: usize) -> (usize, usize, Vec<SharpCornerHit>) {
    let pads = collect_pad_guards(board);
    let mut c90 = 0usize;
    let mut c_acute = 0usize;
    let mut hits = Vec::new();
    let eps = 0.015;

    let is_td: Vec<bool> = board.segments.iter().map(|seg| is_teardrop_flank_with_pads(seg, board, &pads)).collect();
    // Spatial endpoint bucket map (0.01mm grid) so corner checks run in O(N) instead of O(N^2).
    let mut vertex_deg: std::collections::HashMap<(u32, &str, i64, i64), usize> = std::collections::HashMap::new();
    let mut vertex_segs: std::collections::HashMap<(u32, &str, i64, i64), Vec<usize>> = std::collections::HashMap::new();
    for (idx, s) in board.segments.iter().enumerate() {
        if s.net_id == 0 || is_td[idx] || s.start.dist(s.end) < eps {
            continue;
        }
        for pt in [s.start, s.end] {
            let qx = (pt.x * 100.0).round() as i64;
            let qy = (pt.y * 100.0).round() as i64;
            let k = (s.net_id, s.layer.as_str(), qx, qy);
            *vertex_deg.entry(k).or_insert(0) += 1;
            vertex_segs.entry(k).or_default().push(idx);
        }
    }
    let mut seen_pairs: std::collections::HashSet<(usize, usize)> = std::collections::HashSet::new();
    for ((net_id, layer, qx, qy), seg_indices) in &vertex_segs {
        // Gather candidate segments from this vertex cell and its 8 immediate 0.01mm neighbor cells
        let mut cand: Vec<usize> = seg_indices.clone();
        for dx in -1i64..=1 {
            for dy in -1i64..=1 {
                if dx == 0 && dy == 0 { continue; }
                if let Some(nb) = vertex_segs.get(&(*net_id, *layer, qx + dx, qy + dy)) {
                    cand.extend_from_slice(nb);
                }
            }
        }
        for ci in 0..cand.len() {
            let i = cand[ci];
            let a = &board.segments[i];
            if a.net_id == 0 || is_td[i] || a.start.dist(a.end) < 0.08 {
                continue;
            }
            for cj in (ci + 1)..cand.len() {
                let j = cand[cj];
                let pair = if i < j { (i, j) } else { (j, i) };
                if i == j || !seen_pairs.insert(pair) {
                    continue;
                }
                let b = &board.segments[j];
                if is_td[j] || b.net_id != a.net_id || b.layer != a.layer || b.start.dist(b.end) < 0.08 {
                    continue;
                }
            let shared = if a.end.dist(b.start) < eps {
                Some((a.start, a.end, b.end))
            } else if a.end.dist(b.end) < eps {
                Some((a.start, a.end, b.start))
            } else if a.start.dist(b.start) < eps {
                Some((a.end, a.start, b.end))
            } else if a.start.dist(b.end) < eps {
                Some((a.end, a.start, b.start))
            } else {
                None
            };
            let Some((pa, v, pb)) = shared else { continue };
            let (ux, uy) = (pa.x - v.x, pa.y - v.y);
            let (vx, vy) = (pb.x - v.x, pb.y - v.y);
            let denom = ux.hypot(uy) * vx.hypot(vy);
            if denom <= 1e-6 {
                continue;
            }
            let cos_ang = ((ux * vx + uy * vy) / denom).clamp(-1.0, 1.0);
            let ang = cos_ang.acos().to_degrees();
            if ang <= 102.0 && ang > 1.0 {
                if point_anchored_on_pad_or_via(v, a.net_id, &a.layer, &pads, board) {
                    continue;
                }
                let vk = (a.net_id, a.layer.as_str(), (v.x * 100.0).round() as i64, (v.y * 100.0).round() as i64);
                let exact_deg = board.segments.iter().enumerate().filter(|&(si, s)| {
                    !is_td[si]
                        && s.net_id == a.net_id
                        && s.layer == a.layer
                        && s.start.dist(s.end) >= eps
                        && (s.start.dist(v) < eps || s.end.dist(v) < eps)
                }).count();
                if vertex_deg.get(&vk).copied().unwrap_or(2) != 2 || exact_deg != 2 {
                    continue;
                }
                let is_90 = (80.0..=102.0).contains(&ang);
                if is_90 {
                    c90 += 1;
                } else {
                    c_acute += 1;
                }
                if hits.len() < max_hits {
                    hits.push(SharpCornerHit {
                        net_id: a.net_id,
                        layer: a.layer.clone(),
                        x_mm: (v.x * 1000.0).round() / 1000.0,
                        y_mm: (v.y * 1000.0).round() / 1000.0,
                        angle_deg: (ang * 10.0).round() / 10.0,
                        is_90_deg: is_90,
                    });
                }
            }
            }
        }
    }
    (c90, c_acute, hits)
}

fn chamfer_segment_clearance_ok(
    pa: Point2D,
    pb: Point2D,
    corner_v: Point2D,
    width: f64,
    layer: &str,
    net_id: u32,
    skip_a: usize,
    skip_b: usize,
    board: &PcbSemanticModel,
    pads: &[PadGuard],
    board_bbox: Option<&BoundingBox2D>,
    min_clearance: f64,
) -> bool {
    if let Some(bb) = board_bbox {
        let edge_req = width * 0.5 + min_clearance.max(0.25);
        let orig_edge = (corner_v.x - bb.min_x)
            .min(bb.max_x - corner_v.x)
            .min(corner_v.y - bb.min_y)
            .min(bb.max_y - corner_v.y);
        let eff_edge_req = edge_req.min(orig_edge - 0.001).max(0.0);
        if pa.x < bb.min_x + eff_edge_req || pa.x > bb.max_x - eff_edge_req
            || pa.y < bb.min_y + eff_edge_req || pa.y > bb.max_y - eff_edge_req
            || pb.x < bb.min_x + eff_edge_req || pb.x > bb.max_x - eff_edge_req
            || pb.y < bb.min_y + eff_edge_req || pb.y > bb.max_y - eff_edge_req
        {
            return false;
        }
    }
    let req_base = width * 0.5 + min_clearance;
    let c_min_x = pa.x.min(pb.x).min(corner_v.x);
    let c_max_x = pa.x.max(pb.x).max(corner_v.x);
    let c_min_y = pa.y.min(pb.y).min(corner_v.y);
    let c_max_y = pa.y.max(pb.y).max(corner_v.y);
    for pad in pads {
        if pad.net_id == net_id || !pad_on_layer(pad, layer) {
            continue;
        }
        let pad_r = pad.width.max(pad.height) * 0.72 + req_base;
        if pad.center.x + pad_r < c_min_x || pad.center.x - pad_r > c_max_x
            || pad.center.y + pad_r < c_min_y || pad.center.y - pad_r > c_max_y
        {
            continue;
        }
        let d_new = segment_to_pad_distance(pa, pb, pad.center, pad.width, pad.height, pad.rotation, &pad.shape);
        if d_new < req_base {
            let d_orig = segment_to_pad_distance(pa, corner_v, pad.center, pad.width, pad.height, pad.rotation, &pad.shape)
                .min(segment_to_pad_distance(corner_v, pb, pad.center, pad.width, pad.height, pad.rotation, &pad.shape));
            if d_new + 0.002 < d_orig {
                return false;
            }
        }
    }
    for v in &board.vias {
        if v.net_id == net_id {
            continue;
        }
        let d_new = BoardGeometryEngine::point_to_segment_distance(v.pos, pa, pb);
        let req_v = v.size * 0.5 + req_base;
        if d_new < req_v {
            let d_orig = BoardGeometryEngine::point_to_segment_distance(v.pos, pa, corner_v)
                .min(BoardGeometryEngine::point_to_segment_distance(v.pos, corner_v, pb));
            if d_new + 0.002 < d_orig {
                return false;
            }
        }
    }
    for (idx, seg) in board.segments.iter().enumerate() {
        if idx == skip_a || idx == skip_b || seg.net_id == net_id || seg.layer != layer {
            continue;
        }
        let margin = seg.width * 0.5 + req_base;
        if seg.start.x.max(seg.end.x) + margin < c_min_x
            || seg.start.x.min(seg.end.x) - margin > c_max_x
            || seg.start.y.max(seg.end.y) + margin < c_min_y
            || seg.start.y.min(seg.end.y) - margin > c_max_y
        {
            continue;
        }
        let d_new = BoardGeometryEngine::segment_to_segment_distance(pa, pb, seg.start, seg.end);
        if d_new < seg.width * 0.5 + req_base {
            let d_orig = BoardGeometryEngine::segment_to_segment_distance(pa, corner_v, seg.start, seg.end)
                .min(BoardGeometryEngine::segment_to_segment_distance(corner_v, pb, seg.start, seg.end));
            if d_new + 0.002 < d_orig {
                return false;
            }
        }
    }
    let mid = Point2D { x: (pa.x + pb.x) * 0.5, y: (pa.y + pb.y) * 0.5 };
    for z in &board.zones {
        if z.is_keepout && z.keepout_no_tracks && (z.layer == "*.Cu" || z.layer == layer || z.layer.is_empty()) {
            if point_in_polygon(pa, &z.outline_pts) || point_in_polygon(pb, &z.outline_pts) || point_in_polygon(mid, &z.outline_pts) {
                return false;
            }
        }
    }
    true
}

fn merge_collinear_touching_segments(board: &mut PcbSemanticModel) -> usize {
    let mut merged_total = 0usize;
    let eps = 0.008;
    loop {
        let mut changed = false;
        let n = board.segments.len();
        let mut removed = vec![false; n];
        'outer: for i in 0..n {
            if removed[i] || board.segments[i].net_id == 0 {
                continue;
            }
            for j in (i + 1)..n {
                if removed[j] {
                    continue;
                }
                let a = &board.segments[i];
                let b = &board.segments[j];
                if a.net_id != b.net_id || a.layer != b.layer || (a.width - b.width).abs() > 0.005 {
                    continue;
                }
                let combo = if a.end.dist(b.start) < eps {
                    Some((a.start, a.end, b.end))
                } else if a.end.dist(b.end) < eps {
                    Some((a.start, a.end, b.start))
                } else if a.start.dist(b.start) < eps {
                    Some((a.end, a.start, b.end))
                } else if a.start.dist(b.end) < eps {
                    Some((a.end, a.start, b.start))
                } else {
                    None
                };
                let Some((p0, v, p1)) = combo else { continue };
                let (ux, uy) = (p0.x - v.x, p0.y - v.y);
                let (vx, vy) = (p1.x - v.x, p1.y - v.y);
                let d1 = ux.hypot(uy);
                let d2 = vx.hypot(vy);
                if d1 < 1e-4 || d2 < 1e-4 {
                    continue;
                }
                let cos_a = ((ux * vx + uy * vy) / (d1 * d2)).clamp(-1.0, 1.0);
                let ang = cos_a.acos().to_degrees();
                if ang > 178.5 {
                    // Only merge if vertex v does not connect to any other same-net segment (T-junction)
                    let deg = board.segments.iter().enumerate().filter(|&(k, s)| {
                        !removed[k] && s.net_id == a.net_id && s.layer == a.layer
                            && (s.start.dist(v) < eps || s.end.dist(v) < eps)
                    }).count();
                    if deg == 2 {
                        board.segments[i].start = p0;
                        board.segments[i].end = p1;
                        removed[j] = true;
                        merged_total += 1;
                        changed = true;
                        break;
                    }
                }
            }
        }
        if !changed {
            break;
        }
        let mut idx = 0usize;
        board.segments.retain(|_| {
            let keep = !removed[idx];
            idx += 1;
            keep
        });
    }
    merged_total
}

/// Replaces all 90-degree & acute copper corners with clearance-safe 45-degree chamfer segments.
pub fn chamfer_board_corners(
    board: &mut PcbSemanticModel,
    target_miter_mm: f64,
    min_clearance_mm: f64,
) -> ChamferReport {
    let segments_before = board.segments.len();
    board.segments.retain(|s| s.start.dist(s.end) >= 0.015);
    let collinear_merged = merge_collinear_touching_segments(board);
    let pads = collect_pad_guards(board);
    let geom = BoardGeometryEngine::audit_board_outline(board);
    let has_bounds = geom.bounding_box.width() > 2.0 && geom.bounding_box.height() > 2.0;
    let bbox_opt = if has_bounds { Some(&geom.bounding_box) } else { None };

    let mut corners_found = 0usize;
    let mut corners_chamfered = 0usize;
    let mut corners_skipped_clearance = 0usize;
    let eps = 0.015;
    let mut chamfer_uid = 0usize;

    for _pass in 0..3 {
        let mut any_changed = false;
        let mut seen_vertices: HashSet<(i64, i64, u32, String)> = HashSet::new();
        let is_td: Vec<bool> = board
            .segments
            .iter()
            .map(|seg| is_teardrop_flank_with_pads(seg, board, &pads))
            .collect();
        let n = board.segments.len();
        let mut to_add: Vec<TrackSegmentSemantic> = Vec::new();

        for i in 0..n {
            if board.segments[i].net_id == 0 || is_td[i] || board.segments[i].start.dist(board.segments[i].end) < 0.075 {
                continue;
            }
            for j in (i + 1)..n {
                if is_td[j]
                    || board.segments[j].net_id != board.segments[i].net_id
                    || board.segments[j].layer != board.segments[i].layer
                    || board.segments[j].start.dist(board.segments[j].end) < 0.075
                {
                    continue;
                }
                let a = board.segments[i].clone();
                let b = board.segments[j].clone();
                let shared = if a.end.dist(b.start) < eps {
                    Some((a.start, a.end, b.end, true, false))
                } else if a.end.dist(b.end) < eps {
                    Some((a.start, a.end, b.start, true, true))
                } else if a.start.dist(b.start) < eps {
                    Some((a.end, a.start, b.end, false, false))
                } else if a.start.dist(b.end) < eps {
                    Some((a.end, a.start, b.start, false, true))
                } else {
                    None
                };
                let Some((pa_far, v, pb_far, a_is_end, b_is_end)) = shared else { continue };
                let vkey = ((v.x * 100.0).round() as i64, (v.y * 100.0).round() as i64, a.net_id, a.layer.clone());
                if seen_vertices.contains(&vkey) {
                    continue;
                }
                let la = pa_far.dist(v);
                let lb = pb_far.dist(v);
                let (ux, uy) = ((pa_far.x - v.x) / la, (pa_far.y - v.y) / la);
                let (vx, vy) = ((pb_far.x - v.x) / lb, (pb_far.y - v.y) / lb);
                let ang = (ux * vx + uy * vy).clamp(-1.0, 1.0).acos().to_degrees();
                if ang > 102.0 || ang <= 1.0 {
                    continue;
                }
                if point_anchored_on_pad_or_via(v, a.net_id, &a.layer, &pads, board) {
                    continue;
                }
                // Skip T-junctions (>2 segments at vertex v on same net/layer)
                let deg = board.segments.iter().enumerate().filter(|&(si, s)| {
                    !is_td[si]
                        && s.net_id == a.net_id
                        && s.layer == a.layer
                        && s.start.dist(s.end) >= eps
                        && (s.start.dist(v) < eps || s.end.dist(v) < eps)
                }).count();
                if deg != 2 {
                    continue;
                }
                seen_vertices.insert(vkey);
                corners_found += 1;

                let short_leg = la.min(lb);
                let max_d = if short_leg < 0.30 {
                    (short_leg - 0.020).min(short_leg * 0.85).max(0.032)
                } else {
                    (la * 0.46).min(lb * 0.46)
                };
                let mut candidates = vec![
                    target_miter_mm.clamp(0.10, max_d.max(0.10)),
                    (max_d * 0.92).min(0.45),
                    (max_d * 0.68).min(0.32),
                    0.22,
                    0.14,
                    0.09,
                    0.06,
                    0.045,
                    0.032,
                ];
                candidates.sort_by(|x, y| y.partial_cmp(x).unwrap_or(std::cmp::Ordering::Equal));
                let mut applied_here = false;
                for d in candidates {
                    if d > max_d || d < 0.030 {
                        continue;
                    }
                    let new_pa = Point2D { x: v.x + ux * d, y: v.y + uy * d };
                    let new_pb = Point2D { x: v.x + vx * d, y: v.y + vy * d };
                    if new_pa.dist(new_pb) < 0.025 {
                        continue;
                    }
                    if chamfer_segment_clearance_ok(
                        new_pa, new_pb, v, a.width.min(b.width), &a.layer, a.net_id,
                        i, j, board, &pads, bbox_opt, min_clearance_mm,
                    ) {
                        if a_is_end { board.segments[i].end = new_pa; } else { board.segments[i].start = new_pa; }
                        if b_is_end { board.segments[j].end = new_pb; } else { board.segments[j].start = new_pb; }
                        chamfer_uid += 1;
                        to_add.push(TrackSegmentSemantic {
                            uuid: format!("chamfer_{}_{}", a.net_id, chamfer_uid),
                            start: new_pa,
                            end: new_pb,
                            width: a.width.min(b.width),
                            layer: a.layer.clone(),
                            net_id: a.net_id,
                        });
                        corners_chamfered += 1;
                        applied_here = true;
                        any_changed = true;
                        break;
                    }
                }
                if !applied_here {
                    corners_skipped_clearance += 1;
                }
            }
        }
        board.segments.extend(to_add);
        board.segments.retain(|s| s.start.dist(s.end) >= 0.015);
        if !any_changed {
            break;
        }
    }

    let (remaining_90_deg_corners, remaining_acute_corners, _) = find_sharp_corners(board, 32);
    ChamferReport {
        corners_found,
        corners_chamfered,
        corners_skipped_clearance,
        collinear_merged,
        segments_before,
        segments_after: board.segments.len(),
        remaining_90_deg_corners,
        remaining_acute_corners,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::pcb::model::{NetDef, PcbSemanticModel, Point2D, TrackSegmentSemantic};
    use std::collections::HashMap;

    #[test]
    fn find_sharp_corners_ignores_three_way_t_junction_with_short_jog() {
        let mut nets = HashMap::new();
        nets.insert(1, NetDef { id: 1, name: "GND".into(), is_power: true, is_diff_pair: false, net_class: "Power".into() });
        let board = PcbSemanticModel {
            version: 20241229,
            generator: "test".into(),
            board_thickness_mm: 1.6,
            layers: Vec::new(),
            nets,
            edge_cuts: Vec::new(),
            footprints: Vec::new(),
            segments: vec![
                // Horizontal trunk arriving at (28.425, 18.584)
                TrackSegmentSemantic {
                    uuid: "seg1".into(),
                    start: Point2D { x: 25.0, y: 18.584 },
                    end: Point2D { x: 28.425, y: 18.584 },
                    width: 0.25,
                    layer: "F.Cu".into(),
                    net_id: 1,
                },
                // Vertical long leg leaving downward from (28.425, 18.584)
                TrackSegmentSemantic {
                    uuid: "seg2".into(),
                    start: Point2D { x: 28.425, y: 18.584 },
                    end: Point2D { x: 28.425, y: 16.0 },
                    width: 0.25,
                    layer: "F.Cu".into(),
                    net_id: 1,
                },
                // Short 0.066mm jog leg meeting at (28.425, 18.584) — makes this a 3-way T-junction
                TrackSegmentSemantic {
                    uuid: "seg3".into(),
                    start: Point2D { x: 28.425, y: 18.650 },
                    end: Point2D { x: 28.425, y: 18.584 },
                    width: 0.25,
                    layer: "F.Cu".into(),
                    net_id: 1,
                },
            ],
            vias: Vec::new(),
            zones: Vec::new(),
            silk_texts: Vec::new(),
        };
        let (c90, c_acute, hits) = find_sharp_corners(&board, 16);
        assert_eq!(c90, 0, "3-way T-junction with short jog must not trigger 90-deg hit: {hits:?}");
        assert_eq!(c_acute, 0);
        assert!(hits.is_empty());
    }
}

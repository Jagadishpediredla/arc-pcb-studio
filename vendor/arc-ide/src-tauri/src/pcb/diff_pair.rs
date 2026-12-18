//! Coupled Differential Pair Router & Octilinear Serpentine Skew Equalizer.
//! Routes P/N differential pairs with constant edge-to-edge gap (`width_mm + gap_mm` center offset),
//! auto-discovers matched pad pairs across shared driver->receiver components, and adds a DFM-clean
//! 45-deg trombone meander on the shorter leg when intra-pair skew exceeds `max_skew_mm`.

use crate::pcb::geometry::BoardGeometryEngine;
use crate::pcb::model::{PcbBoard, Point2D, TrackSegmentSemantic};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Deserialize)]
pub struct DiffPairRouteRequest {
    pub pos_net: String,
    pub neg_net: String,
    #[serde(default = "default_layer")]
    pub layer: String,
    #[serde(default = "default_width")]
    pub width_mm: f64,
    #[serde(default = "default_gap")]
    pub gap_mm: f64,
    #[serde(default = "default_max_skew")]
    pub max_skew_mm: f64,
    #[serde(default)]
    pub start_pos: Option<[f64; 2]>,
    #[serde(default)]
    pub end_pos: Option<[f64; 2]>,
    #[serde(default)]
    pub start_neg: Option<[f64; 2]>,
    #[serde(default)]
    pub end_neg: Option<[f64; 2]>,
}

fn default_layer() -> String { "F.Cu".to_string() }
fn default_width() -> f64 { 0.24 }
fn default_gap() -> f64 { 0.16 }
fn default_max_skew() -> f64 { 0.20 }

#[derive(Debug, Clone, Serialize)]
pub struct DiffPairRoutePlan {
    pub pos_net: String,
    pub neg_net: String,
    pub pos_net_id: u32,
    pub neg_net_id: u32,
    pub layer: String,
    pub width_mm: f64,
    pub gap_mm: f64,
    pub len_pos_mm: f64,
    pub len_neg_mm: f64,
    pub initial_skew_mm: f64,
    pub final_skew_mm: f64,
    pub tuned: bool,
    pub segments: Vec<TrackSegmentSemantic>,
}

fn find_net_id(board: &PcbBoard, name: &str) -> Option<u32> {
    let target = name.trim();
    board
        .nets
        .values()
        .find(|n| n.name.eq_ignore_ascii_case(target))
        .map(|n| n.id)
}

fn discover_endpoints(
    board: &PcbBoard,
    pos_id: u32,
    neg_id: u32,
) -> Result<(Point2D, Point2D, Point2D, Point2D), String> {
    let mut shared = Vec::new();
    for fp in &board.footprints {
        let p_pad = fp.pads.iter().find(|p| p.net_id == pos_id);
        let n_pad = fp.pads.iter().find(|p| p.net_id == neg_id);
        if let (Some(pp), Some(np)) = (p_pad, n_pad) {
            shared.push((fp.world_pad_center(pp), fp.world_pad_center(np)));
        }
    }
    if shared.len() < 2 {
        return Err("Cannot auto-discover differential pair endpoints: fewer than 2 components share both P/N nets (pass explicit start_pos/end_pos/start_neg/end_neg).".to_string());
    }
    // Choose the two endpoints farthest apart as driver -> receiver pair
    let mut best_pair = (0usize, 1usize, -1.0f64);
    for i in 0..shared.len() {
        for j in (i + 1)..shared.len() {
            let d = shared[i].0.dist(shared[j].0);
            if d > best_pair.2 {
                best_pair = (i, j, d);
            }
        }
    }
    let a = shared[best_pair.0];
    let b = shared[best_pair.1];
    Ok((a.0, b.0, a.1, b.1))
}

fn poly_length(pts: &[Point2D]) -> f64 {
    pts.windows(2).map(|w| w[0].dist(w[1])).sum()
}

fn octilinear_trunk(a: Point2D, b: Point2D) -> Vec<Point2D> {
    let dx = b.x - a.x;
    let dy = b.y - a.y;
    let ax = dx.abs();
    let ay = dy.abs();
    if ax < 0.01 || ay < 0.01 || (ax - ay).abs() < 0.01 {
        return vec![a, b];
    }
    let diag = ax.min(ay);
    let sx = dx.signum();
    let sy = dy.signum();
    // Place 45-deg miter symmetrically in the middle third when possible
    if ax > ay {
        let straight = (ax - diag) * 0.5;
        let p1 = Point2D { x: a.x + sx * straight, y: a.y };
        let p2 = Point2D { x: p1.x + sx * diag, y: a.y + sy * diag };
        vec![a, p1, p2, b]
    } else {
        let straight = (ay - diag) * 0.5;
        let p1 = Point2D { x: a.x, y: a.y + sy * straight };
        let p2 = Point2D { x: a.x + sx * diag, y: p1.y + sy * diag };
        vec![a, p1, p2, b]
    }
}

/// Inserts a 45-deg chamfered trombone meander of extra length `extra_mm` into the longest segment
/// of `pts`, deflecting orthogonally in `outward_sign` (+1.0 or -1.0) away from its partner leg.
fn apply_meander(pts: &[Point2D], extra_mm: f64, outward_sign: f64, min_clear: f64) -> (Vec<Point2D>, bool) {
    if extra_mm <= 0.02 || pts.len() < 2 {
        return (pts.to_vec(), false);
    }
    let mut best_idx = 0usize;
    let mut best_len = 0.0f64;
    for i in 0..(pts.len() - 1) {
        let len = pts[i].dist(pts[i + 1]);
        if len > best_len {
            best_len = len;
            best_idx = i;
        }
    }
    let a = pts[best_idx];
    let b = pts[best_idx + 1];
    let span = a.dist(b);
    let bump_w = (min_clear.max(0.45)).min(span * 0.45);
    if span < bump_w * 2.2 {
        return (pts.to_vec(), false);
    }
    // 45-deg ramp has delta length 2*sqrt(2)*h - 2*h + 2*h? Specifically: ramp dx=h, dy=h gives sqrt(2)*h vs h
    // Extra length from flat-top trapezoid bump height h with 45-deg ramps:
    // baseline consumed = 2*h + flat, path = 2*sqrt(2)*h + flat => delta_len = 2*(sqrt(2) - 1)*h = 0.828427 * h.
    // Wait: using right-angle chamfered U-jog with 45-deg corners (ramp_x=c, ramp_y=c, vertical leg v):
    // baseline = bump_w + 2*c; path = 2*sqrt(2)*c + 2*v + bump_w => delta = 2*v + 2*(sqrt(2)-1)*c.
    let c = (bump_w * 0.35).clamp(0.08, 0.35).min((extra_mm * 0.6).max(0.08));
    let max_flat = (span - 2.0 * c - bump_w).max(0.0);
    let v = ((extra_mm - 2.0 * (std::f64::consts::SQRT_2 - 1.0) * c) * 0.5).clamp(0.0, 6.0);
    if max_flat <= 0.01 || v <= 0.01 {
        return (pts.to_vec(), false);
    }
    let ux = (b.x - a.x) / span;
    let uy = (b.y - a.y) / span;
    let nx = -uy * outward_sign;
    let ny = ux * outward_sign;
    let start_s = (span - (bump_w + 2.0 * c)) * 0.5;
    let mut res = Vec::with_capacity(pts.len() + 6);
    res.extend_from_slice(&pts[..=best_idx]);
    let p_at = |s: f64, n: f64| Point2D {
        x: ((a.x + ux * s + nx * n) * 1000.0).round() / 1000.0,
        y: ((a.y + uy * s + ny * n) * 1000.0).round() / 1000.0,
    };
    res.push(p_at(start_s, 0.0));
    res.push(p_at(start_s + c, c));
    res.push(p_at(start_s + c, c + v));
    res.push(p_at(start_s + c + bump_w, c + v));
    res.push(p_at(start_s + c + bump_w, c));
    res.push(p_at(start_s + 2.0 * c + bump_w, 0.0));
    res.extend_from_slice(&pts[best_idx + 1..]);
    (res, true)
}

pub fn plan_differential_pair_route(
    board: &PcbBoard,
    req: &DiffPairRouteRequest,
) -> Result<DiffPairRoutePlan, String> {
    let pos_id = find_net_id(board, &req.pos_net)
        .ok_or_else(|| format!("Differential net '{}' not found on board.", req.pos_net))?;
    let neg_id = find_net_id(board, &req.neg_net)
        .ok_or_else(|| format!("Differential net '{}' not found on board.", req.neg_net))?;
    if pos_id == neg_id {
        return Err("pos_net and neg_net must be distinct nets.".to_string());
    }
    let (sp, ep, sn, en) = match (req.start_pos, req.end_pos, req.start_neg, req.end_neg) {
        (Some(a), Some(b), Some(c), Some(d)) => (
            Point2D { x: a[0], y: a[1] },
            Point2D { x: b[0], y: b[1] },
            Point2D { x: c[0], y: c[1] },
            Point2D { x: d[0], y: d[1] },
        ),
        _ => discover_endpoints(board, pos_id, neg_id)?,
    };

    let width = req.width_mm.clamp(0.10, 1.5);
    let gap = req.gap_mm.clamp(0.10, 1.5);
    let pitch = width + gap;

    let mid_start = Point2D { x: (sp.x + sn.x) * 0.5, y: (sp.y + sn.y) * 0.5 };
    let mid_end = Point2D { x: (ep.x + en.x) * 0.5, y: (ep.y + en.y) * 0.5 };
    let dir_x = mid_end.x - mid_start.x;
    let dir_y = mid_end.y - mid_start.y;
    let len = dir_x.hypot(dir_y).max(1e-6);
    // Unit normal pointing toward start_pos relative to center axis
    let mut nx = -dir_y / len;
    let mut ny = dir_x / len;
    if (sp.x - mid_start.x) * nx + (sp.y - mid_start.y) * ny < 0.0 {
        nx = -nx;
        ny = -ny;
    }

    let trunk = octilinear_trunk(mid_start, mid_end);
    let half = pitch * 0.5;
    let mut pos_pts = vec![sp];
    let mut neg_pts = vec![sn];
    for p in &trunk {
        pos_pts.push(Point2D {
            x: ((p.x + nx * half) * 1000.0).round() / 1000.0,
            y: ((p.y + ny * half) * 1000.0).round() / 1000.0,
        });
        neg_pts.push(Point2D {
            x: ((p.x - nx * half) * 1000.0).round() / 1000.0,
            y: ((p.y - ny * half) * 1000.0).round() / 1000.0,
        });
    }
    pos_pts.push(ep);
    neg_pts.push(en);

    let len_pos_init = poly_length(&pos_pts);
    let len_neg_init = poly_length(&neg_pts);
    let initial_skew = (len_pos_init - len_neg_init).abs();

    let mut tuned = false;
    let geom = BoardGeometryEngine::audit_board_outline(board);
    let _ = geom;
    if initial_skew > req.max_skew_mm.max(0.05) {
        let diff = initial_skew;
        if len_pos_init < len_neg_init {
            let (new_p, did) = apply_meander(&pos_pts, diff, 1.0, width * 3.0);
            pos_pts = new_p;
            tuned = did;
        } else {
            let (new_n, did) = apply_meander(&neg_pts, diff, -1.0, width * 3.0);
            neg_pts = new_n;
            tuned = did;
        }
    }

    let len_pos_mm = (poly_length(&pos_pts) * 1000.0).round() / 1000.0;
    let len_neg_mm = (poly_length(&neg_pts) * 1000.0).round() / 1000.0;
    let final_skew_mm = ((len_pos_mm - len_neg_mm).abs() * 1000.0).round() / 1000.0;

    let mut segments = Vec::new();
    for (idx, w) in pos_pts.windows(2).enumerate() {
        if w[0].dist(w[1]) > 0.005 {
            segments.push(TrackSegmentSemantic {
                uuid: format!("dp_p_{}", idx),
                start: w[0],
                end: w[1],
                width,
                layer: req.layer.clone(),
                net_id: pos_id,
            });
        }
    }
    for (idx, w) in neg_pts.windows(2).enumerate() {
        if w[0].dist(w[1]) > 0.005 {
            segments.push(TrackSegmentSemantic {
                uuid: format!("dp_n_{}", idx),
                start: w[0],
                end: w[1],
                width,
                layer: req.layer.clone(),
                net_id: neg_id,
            });
        }
    }

    Ok(DiffPairRoutePlan {
        pos_net: req.pos_net.clone(),
        neg_net: req.neg_net.clone(),
        pos_net_id: pos_id,
        neg_net_id: neg_id,
        layer: req.layer.clone(),
        width_mm: width,
        gap_mm: gap,
        len_pos_mm,
        len_neg_mm,
        initial_skew_mm: (initial_skew * 1000.0).round() / 1000.0,
        final_skew_mm,
        tuned,
        segments,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::pcb::sexpr::parse_sexpr;

    #[test]
    fn test_diff_pair_routing_and_skew_equalization() {
        let pcb = r#"(kicad_pcb (version 20240108)
          (general (thickness 1.6)) (layers (0 "F.Cu" signal) (31 "B.Cu" signal) (44 "Edge.Cuts" user))
          (net 0 "") (net 1 "USB_D_P") (net 2 "USB_D_N")
          (gr_rect (start 0 0) (end 80 60) (layer "Edge.Cuts") (width 0.1))
          (footprint "MCU" (layer "F.Cu") (at 20 30 0)
            (property "Reference" "U1") (property "Value" "ESP32")
            (pad "1" smd rect (at 3 -0.5) (size 0.5 0.5) (layers "F.Cu") (net 1 "USB_D_P"))
            (pad "2" smd rect (at 3 0.5) (size 0.5 0.5) (layers "F.Cu") (net 2 "USB_D_N"))
          )
          (footprint "USB_C" (layer "F.Cu") (at 60 40 0)
            (property "Reference" "J1") (property "Value" "USB_C")
            (pad "A6" smd rect (at -2 -1.0) (size 0.4 0.8) (layers "F.Cu") (net 1 "USB_D_P"))
            (pad "A7" smd rect (at -2 2.2) (size 0.4 0.8) (layers "F.Cu") (net 2 "USB_D_N"))
          )
        )"#;
        let board = PcbBoard::from_ast(&parse_sexpr(pcb).unwrap()).unwrap();
        let req = DiffPairRouteRequest {
            pos_net: "USB_D_P".into(),
            neg_net: "USB_D_N".into(),
            layer: "F.Cu".into(),
            width_mm: 0.24,
            gap_mm: 0.16,
            max_skew_mm: 0.20,
            start_pos: None,
            end_pos: None,
            start_neg: None,
            end_neg: None,
        };
        let plan = plan_differential_pair_route(&board, &req).unwrap();
        assert!(!plan.segments.is_empty());
        assert!(plan.final_skew_mm <= plan.initial_skew_mm);
    }
}

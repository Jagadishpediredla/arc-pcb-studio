//! Physical Connector & Edge-Port Orientation Geometry Engine.
//! Extracts footprint-local mating/antenna face direction from KiCad Fab/Courtyard/Edge.Cuts
//! vs signal pads, guarantees connectors face strictly outward off the board edge, and validates
//! perimeter placement & orientation independently.

use crate::pcb::sexpr::SExprNode;
use crate::pcb::geometry::BoundingBox2D;
use crate::pcb::model::{FootprintSemantic, PadSemantic, PcbSemanticModel, Point2D};
use crate::pcb::model_hydrator_helpers::{extract_at, extract_layer, extract_pts, extract_xy};
use crate::pcb::placement_rules::{
    body_box, classify_footprint, courtyard_box, cw_to_kicad_ccw_deg, is_flush_outer_edge_connector,
    normalize_cardinal, uses_body_flush_edge_alignment, FunctionalCluster,
};
use crate::pcb::validator_geometry::GeometryViolation;

/// Returns true for physical edge-mating connectors, ports, buttons, or PCB-antenna modules
/// whose mating/antenna face MUST orient outward toward the perimeter edge.
pub fn is_physical_edge_port(fp: &FootprintSemantic) -> bool {
    let r = fp.reference.to_uppercase();
    let v = fp.value.to_uppercase();
    let lib = fp.library_link.to_uppercase();
    if r.starts_with("TP")
        || r.starts_with('H')
        || r.starts_with("MH")
        || r.starts_with("FID")
        || r.starts_with('D')
        || r.starts_with('R')
        || r.starts_with('C')
        || r.starts_with('L')
        || r.starts_with('Q')
        || r.starts_with('F')
        || r.starts_with('Y')
        || r.starts_with('X')
        || r.starts_with("BZ")
        || lib.contains("DIODE")
        || lib.contains("D_SMA")
        || lib.contains("D_SMB")
        || lib.contains("D_SMC")
    {
        return false;
    }
    if fp.pads.len() <= 1 && !lib.contains("ANT") && !v.contains("ANT") {
        return false;
    }
    let cl = classify_footprint(fp);
    if matches!(cl, FunctionalCluster::RfWirelessModule | FunctionalCluster::EdgeConnector) {
        return true;
    }
    let has_external_keyword = lib.contains("TERMINAL")
        || lib.contains("JST")
        || lib.contains("MOLEX")
        || lib.contains("BARREL")
        || lib.contains("DC_JACK")
        || lib.contains("FPC")
        || lib.contains("FFC")
        || lib.contains("SD_CARD")
        || lib.contains("MICROSD")
        || lib.contains("DISPLAY")
        || lib.contains("OLED")
        || lib.contains("LCD")
        || (lib.contains("SMA") && !lib.contains("DIODE") && !lib.contains("D_SMA") && !v.contains("SMAJ") && !v.contains("SMBJ"))
        || lib.contains("UFL")
        || r.starts_with("USB");

    if has_external_keyword {
        return true;
    }
    if r.starts_with('J') || r.starts_with("CON") || r.starts_with("SW") || r.starts_with("BTN") {
        return fp.effective_mating_outward_local_deg().is_some();
    }
    false
}

/// Outward unit normal vector (nx, ny) in KiCad Y-down coordinates for a board edge.
pub fn edge_outward_unit(edge: &str) -> (f64, f64) {
    match edge.trim().to_lowercase().as_str() {
        "right" => (1.0, 0.0),
        "bottom" => (0.0, 1.0),
        "left" => (-1.0, 0.0),
        "top" => (0.0, -1.0),
        _ => (1.0, 0.0),
    }
}

/// Outward world angle in degrees (Y-down: 0=+X right, 90=+Y down, 180=-X left, 270=-Y up).
pub fn edge_outward_deg(edge: &str) -> f64 {
    match edge.trim().to_lowercase().as_str() {
        "right" => 0.0,
        "bottom" => 90.0,
        "left" => 180.0,
        "top" => 270.0,
        _ => 0.0,
    }
}

/// Computes signal pad bounding box & centroid, preferring non-NPTH signal pads over shield tabs.
fn signal_pad_stats(pads: &[PadSemantic]) -> Option<(f64, f64, f64, f64, f64, f64)> {
    let non_npth: Vec<&PadSemantic> = pads
        .iter()
        .filter(|p| p.pad_type != "np_thru_hole")
        .collect();
    if non_npth.is_empty() {
        return None;
    }
    let mut areas: Vec<f64> = non_npth.iter().map(|p| p.width * p.height).collect();
    areas.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    let median_area = areas[areas.len() / 2].max(0.05);

    let signal_subset: Vec<&PadSemantic> = non_npth
        .iter()
        .copied()
        .filter(|p| {
            let num_u = p.number.trim().to_ascii_uppercase();
            let is_mech_pad_num = num_u.is_empty()
                || num_u == "0"
                || num_u.starts_with("MP")
                || num_u.starts_with("MH")
                || num_u.starts_with("SH")
                || num_u.starts_with("MOUNT")
                || matches!(
                    num_u.as_str(),
                    "S1" | "S2" | "S3" | "S4" | "S5" | "S6" | "G1" | "G2" | "G3" | "G4"
                );
            let n = p.net_name.to_uppercase();
            let is_shield_tab = is_mech_pad_num
                || ((n.is_empty() || n == "GND" || n.contains("SHIELD") || n.contains("EARTH"))
                    && (p.width * p.height) > median_area * 1.85);
            !is_shield_tab
        })
        .collect();
    let active = if !signal_subset.is_empty() { &signal_subset } else { &non_npth };

    let mut min_x = f64::INFINITY;
    let mut max_x = f64::NEG_INFINITY;
    let mut min_y = f64::INFINITY;
    let mut max_y = f64::NEG_INFINITY;
    let (mut sx, mut sy) = (0.0, 0.0);
    for p in active {
        min_x = min_x.min(p.rel_x - p.width * 0.5);
        max_x = max_x.max(p.rel_x + p.width * 0.5);
        min_y = min_y.min(p.rel_y - p.height * 0.5);
        max_y = max_y.max(p.rel_y + p.height * 0.5);
        sx += p.rel_x;
        sy += p.rel_y;
    }
    let n = active.len() as f64;
    Some((min_x, max_x, min_y, max_y, sx / n, sy / n))
}

fn score_cardinal_protrusion(
    body_min_x: f64,
    body_max_x: f64,
    body_min_y: f64,
    body_max_y: f64,
    sig_min_x: f64,
    sig_max_x: f64,
    sig_min_y: f64,
    sig_max_y: f64,
    sig_cx: f64,
    sig_cy: f64,
) -> Option<f64> {
    let body_cx = (body_min_x + body_max_x) * 0.5;
    let body_cy = (body_min_y + body_max_y) * 0.5;
    let scores: [(f64, f64); 4] = [
        (0.0, (body_max_x - sig_max_x) + 0.55 * (body_cx - sig_cx)),
        (180.0, (sig_min_x - body_min_x) + 0.55 * (sig_cx - body_cx)),
        (90.0, (body_max_y - sig_max_y) + 0.55 * (body_cy - sig_cy)),
        (270.0, (sig_min_y - body_min_y) + 0.55 * (sig_cy - body_cy)),
    ];
    let mut sorted = scores;
    sorted.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));
    let best = sorted[0];
    let second = sorted[1];
    if best.1 >= 0.65 && (best.1 - second.1) >= 0.65 {
        return Some(best.0);
    }
    // Symmetric PCB-edge finger connectors (e.g. USB-A plug traces):
    // When all pads are aligned along one axis (pad centers span > 3x the orthogonal span)
    // and the pad finger length exceeds the pad center spread along that finger axis,
    // the mating tip points along the finger direction (preferring the side with slightly larger clearance).
    let pad_span_x = (sig_max_x - sig_min_x).max(0.1);
    let pad_span_y = (sig_max_y - sig_min_y).max(0.1);
    let body_w = (body_max_x - body_min_x).max(0.1);
    let body_h = (body_max_y - body_min_y).max(0.1);
    if body_w >= 4.0 && body_h >= 4.0 {
        let margin_r = body_max_x - sig_max_x;
        let margin_l = sig_min_x - body_min_x;
        let margin_b = body_max_y - sig_max_y;
        let margin_t = sig_min_y - body_min_y;
        if (margin_l + margin_r) > (margin_t + margin_b) * 1.4 && (margin_l - margin_r).abs() >= 0.15 {
            return Some(if margin_l > margin_r { 180.0 } else { 0.0 });
        }
        if (margin_t + margin_b) > (margin_l + margin_r) * 1.4 && (margin_t - margin_b).abs() >= 0.15 {
            return Some(if margin_t > margin_b { 270.0 } else { 90.0 });
        }
    }
    let _ = (pad_span_x, pad_span_y);
    None
}

/// Extracts footprint-local mating outward angle (0, 90, 180, 270 deg CW in Y-down)
/// from raw KiCad footprint primitives (Edge.Cuts edge-mount marks, F.Fab/F.CrtYd overhang).
pub fn extract_connector_mating_local_deg(
    fp_node: &SExprNode,
    pads: &[PadSemantic],
    cw: f64,
    cl: f64,
    off_x: f64,
    off_y: f64,
) -> Option<f64> {
    let (sig_min_x, sig_max_x, sig_min_y, sig_max_y, sig_cx, sig_cy) = signal_pad_stats(pads)?;

    let mut edge_pts: Vec<Point2D> = Vec::new();
    let mut fab_bounds: Option<(f64, f64, f64, f64)> = None;
    let mut expand_fab = |px: f64, py: f64| {
        if !px.is_finite() || !py.is_finite() {
            return;
        }
        fab_bounds = Some(match fab_bounds {
            None => (px, px, py, py),
            Some((mnx, mxx, mny, mxy)) => (mnx.min(px), mxx.max(px), mny.min(py), mxy.max(py)),
        });
    };

    for tag in ["fp_line", "fp_rect", "fp_arc"] {
        for node in fp_node.find_children(tag) {
            let layer = extract_layer(node);
            let s = extract_xy(node.find_child("start"));
            let e = extract_xy(node.find_child("end"));
            if layer == "Edge.Cuts" {
                edge_pts.push(s);
                edge_pts.push(e);
            } else if layer.ends_with("Fab") {
                expand_fab(s.x, s.y);
                expand_fab(e.x, e.y);
            }
        }
    }
    for node in fp_node.find_children("fp_poly") {
        if extract_layer(node).ends_with("Fab") {
            for pt in extract_pts(node.find_child("pts")) {
                expand_fab(pt.x, pt.y);
            }
        }
    }

    if !edge_pts.is_empty() {
        let ex = edge_pts.iter().map(|p| p.x).sum::<f64>() / edge_pts.len() as f64;
        let ey = edge_pts.iter().map(|p| p.y).sum::<f64>() / edge_pts.len() as f64;
        let dx = ex - sig_cx;
        let dy = ey - sig_cy;
        if dx.hypot(dy) >= 0.4 {
            return Some(normalize_cardinal(dy.atan2(dx).to_degrees()));
        }
    }

    // 1b. Check explicit "PCB Edge" / "Board Edge" / "Mating face" user text annotations
    // (standard across KiCad USB_C_Receptacle_GCT_USB4105, edge-mount SMA/RJ45/SD, etc.)
    for tag in ["fp_text", "property"] {
        for node in fp_node.find_children(tag) {
            if let SExprNode::List(items) = node {
                let mentions_edge = items.iter().any(|it| {
                    it.as_str()
                        .map(|s| {
                            let u = s.to_ascii_uppercase();
                            u.contains("PCB EDGE")
                                || u.contains("BOARD EDGE")
                                || u.contains("MATING FACE")
                                || u.contains("CONNECTOR EDGE")
                        })
                        .unwrap_or(false)
                });
                if mentions_edge {
                    let (tx, ty, _) = extract_at(node.find_child("at"));
                    let dx = tx - sig_cx;
                    let dy = ty - sig_cy;
                    if dx.hypot(dy) >= 0.25 {
                        return Some(normalize_cardinal(dy.atan2(dx).to_degrees()));
                    }
                }
            }
        }
    }

    let fp_lib_u = fp_node
        .children()
        .get(1)
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_ascii_uppercase();
    let is_vertical_pin_header = (fp_lib_u.contains("PINHEADER") || fp_lib_u.contains("PINSOCKET"))
        && !fp_lib_u.contains("HORIZONTAL")
        && !fp_lib_u.contains("RIGHTANGLE")
        && !fp_lib_u.contains("RIGHT_ANGLE")
        && !fp_lib_u.contains("SIDE_ENTRY")
        && !fp_lib_u.contains("EDGE_MOUNT");
    if is_vertical_pin_header {
        // Straight vertical pin headers mate upward (+Z), never sideways; let edge-parallel wall logic orient them!
        return None;
    }

    let (bx0, bx1, by0, by1) = fab_bounds.unwrap_or((
        off_x - cw * 0.5,
        off_x + cw * 0.5,
        off_y - cl * 0.5,
        off_y + cl * 0.5,
    ));
    let fab_cx = 0.5 * (bx0 + bx1);
    let fab_cy = 0.5 * (by0 + by1);
    let fab_w = (bx1 - bx0).max(1.0);
    let fab_h = (by1 - by0).max(1.0);
    // Priority 1a-RF: Embedded RF/Wi-Fi/BLE antenna keepout zone ALWAYS defines the outward antenna face!
    // Must execute BEFORE fp_poly (so an RF module's Pin-1 silkscreen triangle never overrides its antenna!)
    // and BEFORE generic body overhang scoring.
    // Secondary signal for symmetric RF modules: embedded keepout zone sits on the antenna side.
    // KiCad stores footprint-embedded zone polygon pts in board world coords, so inverse-transform to local.
    let (fp_x, fp_y, fp_raw_rot) = extract_at(fp_node.find_child("at"));
    let fp_rad = (-fp_raw_rot).to_radians();
    let (cos_r, sin_r) = (fp_rad.cos(), fp_rad.sin());
    let mut ko_sx = 0.0;
    let mut ko_sy = 0.0;
    let mut ko_n = 0usize;
    for z_node in fp_node.find_children("zone") {
        if z_node.find_child("keepout").is_none() {
            continue;
        }
        if let Some(poly) = z_node.find_child("polygon") {
            for pt in extract_pts(poly.find_child("pts")) {
                let dx = pt.x - fp_x;
                let dy = pt.y - fp_y;
                ko_sx += dx * cos_r + dy * sin_r;
                ko_sy += -dx * sin_r + dy * cos_r;
                ko_n += 1;
            }
        }
    }
    if ko_n > 0 {
        let kx = ko_sx / ko_n as f64;
        let ky = ko_sy / ko_n as f64;
        let dx = kx - sig_cx;
        let dy = ky - sig_cy;
        if dx.hypot(dy) >= 0.8 {
            return Some(normalize_cardinal(dy.atan2(dx).to_degrees()));
        }
    }

    let is_connector_or_terminal = fp_lib_u.contains("TERMINAL")
        || fp_lib_u.contains("PHOENIX")
        || fp_lib_u.contains("WAGO")
        || fp_lib_u.contains("ALTECH")
        || fp_lib_u.contains("METZ")
        || fp_lib_u.contains("USB")
        || fp_lib_u.contains("JST")
        || fp_lib_u.contains("MOLEX")
        || fp_lib_u.contains("BARREL")
        || fp_lib_u.contains("DC_JACK")
        || fp_lib_u.contains("RJ45")
        || fp_lib_u.contains("ETHERNET")
        || fp_lib_u.contains("CONNECTOR")
        || fp_lib_u.contains("CONN_")
        || fp_lib_u.contains("PINHEADER")
        || fp_lib_u.contains("PINSOCKET");
    // Priority 1c: Explicit F.SilkS/F.Fab wire-entry indicator triangle fp_poly (Phoenix/WAGO/Altech terminal blocks)
    // MUST run BEFORE generic body-overhang protrusion scoring, because Phoenix MKDS back walls overhang -Y slightly more
    // than the +Y wire-entry mouth, which otherwise flips terminal blocks 180 deg inward!
    if is_connector_or_terminal {
    for node in fp_node.find_children("fp_poly") {
        let layer = extract_layer(node);
        if !matches!(layer.as_str(), "F.SilkS" | "B.SilkS" | "F.Fab" | "B.Fab" | "Dwgs.User") {
            continue;
        }
        let poly_pts = extract_pts(node.find_child("pts"));
        if (3..=7).contains(&poly_pts.len()) {
            let p_min_x = poly_pts.iter().map(|p| p.x).fold(f64::INFINITY, f64::min);
            let p_max_x = poly_pts.iter().map(|p| p.x).fold(f64::NEG_INFINITY, f64::max);
            let p_min_y = poly_pts.iter().map(|p| p.y).fold(f64::INFINITY, f64::min);
            let p_max_y = poly_pts.iter().map(|p| p.y).fold(f64::NEG_INFINITY, f64::max);
            let pw = p_max_x - p_min_x;
            let ph = p_max_y - p_min_y;
            if pw <= 3.5 && ph <= 3.5 && (pw > 0.15 || ph > 0.15) {
                let pcx = 0.5 * (p_min_x + p_max_x);
                let pcy = 0.5 * (p_min_y + p_max_y);
                let dx = pcx - fab_cx;
                let dy = pcy - fab_cy;
                if dy.abs() >= fab_h * 0.35 || dx.abs() >= fab_w * 0.35 {
                    return Some(normalize_cardinal(dy.atan2(dx).to_degrees()));
                }
            }
        }
    }
    }
    if fp_lib_u.contains("TERMINALBLOCK") || fp_lib_u.contains("PHOENIX") || fp_lib_u.contains("WAGO") {
        // KLC F5.1 standard for horizontal screw terminal blocks: wire-entry mouth is +Y (90 deg) when pads span X.
        let span_x = sig_max_x - sig_min_x;
        let span_y = sig_max_y - sig_min_y;
        return Some(if span_x >= span_y { 90.0 } else { 0.0 });
    }
    if let Some(deg) = score_cardinal_protrusion(
        bx0, bx1, by0, by1, sig_min_x, sig_max_x, sig_min_y, sig_max_y, sig_cx, sig_cy,
    ) {
        return Some(deg);
    }
    let mut bevel_dx_sum = 0.0;
    let mut bevel_dy_sum = 0.0;
    let mut bevel_count = 0usize;
    for node in fp_node.find_children("fp_line") {
        let layer = extract_layer(node);
        if !layer.ends_with("Fab") {
            continue;
        }
        let s = extract_xy(node.find_child("start"));
        let e = extract_xy(node.find_child("end"));
        let seg_dx = (e.x - s.x).abs();
        let seg_dy = (e.y - s.y).abs();
        let seg_len = seg_dx.hypot(seg_dy);
        if seg_dx > 0.15 && seg_dy > 0.15 && (0.20..=2.0).contains(&seg_len) {
            let mx = 0.5 * (s.x + e.x);
            let my = 0.5 * (s.y + e.y);
            bevel_dx_sum += mx - fab_cx;
            bevel_dy_sum += my - fab_cy;
            bevel_count += 1;
        }
    }
    if bevel_count > 0 {
        let bdx = bevel_dx_sum / bevel_count as f64;
        let bdy = bevel_dy_sum / bevel_count as f64;
        if bdy.abs() >= fab_h * 0.25 || bdx.abs() >= fab_w * 0.25 {
            return Some(normalize_cardinal(bdy.atan2(bdx).to_degrees()));
        }
    }

    None
}

/// Fallback directional estimator from hydrated FootprintSemantic courtyard & pads.
pub fn infer_mating_local_deg_from_semantic(fp: &FootprintSemantic) -> Option<f64> {
    let desc_check = format!("{} {}", fp.library_link, fp.value).to_ascii_uppercase();
    let is_vert_hdr = (desc_check.contains("PINHEADER") || desc_check.contains("PINSOCKET"))
        && !desc_check.contains("HORIZONTAL")
        && !desc_check.contains("RIGHTANGLE")
        && !desc_check.contains("RIGHT_ANGLE")
        && !desc_check.contains("SIDE_ENTRY")
        && !desc_check.contains("EDGE_MOUNT");
    if is_vert_hdr {
        return None;
    }
    let (sig_min_x, sig_max_x, sig_min_y, sig_max_y, sig_cx, sig_cy) = signal_pad_stats(&fp.pads)?;
    if desc_check.contains("TERMINALBLOCK") || desc_check.contains("TERMINAL_BLOCK") || desc_check.contains("PHOENIX") || desc_check.contains("WAGO") {
        let span_x = sig_max_x - sig_min_x;
        let span_y = sig_max_y - sig_min_y;
        return Some(if span_x >= span_y { 90.0 } else { 0.0 });
    }
    if let Some(deg) = score_cardinal_protrusion(
        fp.courtyard_offset_x - fp.courtyard_width * 0.5,
        fp.courtyard_offset_x + fp.courtyard_width * 0.5,
        fp.courtyard_offset_y - fp.courtyard_length * 0.5,
        fp.courtyard_offset_y + fp.courtyard_length * 0.5,
        sig_min_x,
        sig_max_x,
        sig_min_y,
        sig_max_y,
        sig_cx,
        sig_cy,
    ) {
        return Some(deg);
    }

    // Universal KLC F5.1 fallback for symmetric or near-symmetric external connectors
    // (such as Phoenix/WAGO screw terminal blocks, symmetric pin headers, barrel jacks, etc.):
    // When pins run horizontally along X (courtyard_width >= courtyard_length), the mating face /
    // wire entry mouth in KiCad libraries is at +Y (local 90.0 deg). When pins run vertically
    // along Y (courtyard_length > courtyard_width), the mating face is at +X (local 0.0 deg).
    let ref_u = fp.reference.trim().to_ascii_uppercase();
    let desc_u = format!("{} {}", fp.library_link, fp.value).to_ascii_uppercase();
    let is_external_conn = ref_u.starts_with('J')
        || ref_u.starts_with("CN")
        || ref_u.starts_with("CON")
        || desc_u.contains("TERMINALBLOCK")
        || desc_u.contains("TERMINAL_BLOCK")
        || desc_u.contains("PHOENIX")
        || desc_u.contains("WAGO")
        || desc_u.contains("CONNECTOR")
        || desc_u.contains("USB")
        || desc_u.contains("RJ45")
        || desc_u.contains("BARREL")
        || desc_u.contains("JST")
        || desc_u.contains("MOLEX")
        || desc_u.contains("PINHEADER")
        || desc_u.contains("PINSOCKET")
        || desc_u.contains("HEADER");
    if is_external_conn {
        let span_x = sig_max_x - sig_min_x;
        let span_y = sig_max_y - sig_min_y;
        if span_x > span_y + 0.25 {
            return Some(90.0);
        } else if span_y > span_x + 0.25 {
            return Some(0.0);
        } else if fp.courtyard_width >= fp.courtyard_length {
            return Some(90.0);
        } else {
            return Some(0.0);
        }
    }
    None
}

/// Validates that physical external connectors & ports sit on a board perimeter edge and
/// that their mating / antenna face points outward (never backward into the PCB interior).
pub fn validate_connector_edge_orientations(
    model: &PcbSemanticModel,
    board_bbox: &BoundingBox2D,
    violations: &mut Vec<GeometryViolation>,
    edge_clearance_errs: &mut usize,
) {
    if board_bbox.width() <= 4.0 || board_bbox.height() <= 4.0 {
        return;
    }

    for fp in &model.footprints {
        if !is_physical_edge_port(fp) {
            continue;
        }
        let cl = classify_footprint(fp);
        let pbox = body_box(fp.x, fp.y, fp.rotation, fp);
        // Signed gap from physical metal/module body edge to board edge (>0 recessed inside, <0 protruding outside)
        let s_left = pbox.min_x - board_bbox.min_x;
        let s_right = board_bbox.max_x - pbox.max_x;
        let s_top = pbox.min_y - board_bbox.min_y;
        let s_bottom = board_bbox.max_y - pbox.max_y;

        let edge_gaps = [
            ("left", s_left),
            ("right", s_right),
            ("top", s_top),
            ("bottom", s_bottom),
        ];
        let min_abs = edge_gaps
            .iter()
            .map(|(_, g)| g.abs())
            .fold(f64::INFINITY, f64::min);
        // Near a board corner where two edges are within 0.8mm, prefer the edge aligned with the mating face.
        let (nearest_edge, signed_gap) = edge_gaps
            .into_iter()
            .min_by(|a, b| {
                let a_tie = a.1.abs() - min_abs <= 0.8;
                let b_tie = b.1.abs() - min_abs <= 0.8;
                if a_tie && b_tie {
                    if let Some(local_deg) = fp.effective_mating_outward_local_deg() {
                        let rad = (local_deg + fp.rotation).rem_euclid(360.0).to_radians();
                        let (wx, wy) = (rad.cos(), rad.sin());
                        let (ax, ay) = edge_outward_unit(a.0);
                        let (bx, by) = edge_outward_unit(b.0);
                        let da = wx * ax + wy * ay;
                        let db = wx * bx + wy * by;
                        if (da - db).abs() > 0.25 {
                            return db.partial_cmp(&da).unwrap_or(std::cmp::Ordering::Equal);
                        }
                    }
                }
                a.1.abs().partial_cmp(&b.1.abs()).unwrap_or(std::cmp::Ordering::Equal)
            })
            .unwrap_or(("left", 0.0));
        let nearest_gap = signed_gap.abs();

        if uses_body_flush_edge_alignment(fp, cl) {
            if signed_gap < -0.50 {
                *edge_clearance_errs += 1;
                violations.push(GeometryViolation {
                    code: "GEOM_CONNECTOR_PROTRUDES_OUTSIDE_EDGE".to_string(),
                    severity: "error".to_string(),
                    layer: fp.layer.clone(),
                    pos: Point2D { x: fp.x, y: fp.y },
                    message: format!(
                        "{} ({}) physical body protrudes {:.2}mm outside the '{}' board edge (must sit flush at 0.0mm).",
                        fp.reference, fp.value, -signed_gap, nearest_edge
                    ),
                    remediation_hint: format!(
                        "Align {} physical body edge flush with the '{}' board edge (0.0mm).",
                        fp.reference, nearest_edge
                    ),
                    affected_items: vec![fp.reference.clone()],
                });
            } else if signed_gap > 1.20 {
                *edge_clearance_errs += 1;
                violations.push(GeometryViolation {
                    code: if cl == FunctionalCluster::RfWirelessModule {
                        "GEOM_RF_ANTENNA_RECESSED_FROM_EDGE".to_string()
                    } else {
                        "GEOM_CONNECTOR_RECESSED_FROM_EDGE".to_string()
                    },
                    severity: "error".to_string(),
                    layer: fp.layer.clone(),
                    pos: Point2D { x: fp.x, y: fp.y },
                    message: format!(
                        "{} ({}) physical {} sits {:.2}mm recessed inside the '{}' board edge (must align flush to edge).",
                        fp.reference,
                        fp.value,
                        if cl == FunctionalCluster::RfWirelessModule { "antenna edge" } else { "body edge" },
                        signed_gap,
                        nearest_edge
                    ),
                    remediation_hint: format!(
                        "Slide {} flush to the '{}' board edge so its physical body aligns with Edge.Cuts.",
                        fp.reference, nearest_edge
                    ),
                    affected_items: vec![fp.reference.clone()],
                });
            }
        } else {
            let cbox = courtyard_box(fp.x, fp.y, fp.rotation, fp);
            let c_gap = (cbox.min_x - board_bbox.min_x)
                .abs()
                .min((board_bbox.max_x - cbox.max_x).abs())
                .min((cbox.min_y - board_bbox.min_y).abs())
                .min((board_bbox.max_y - cbox.max_y).abs());
            if c_gap > 2.2 {
                *edge_clearance_errs += 1;
                violations.push(GeometryViolation {
                    code: "GEOM_CONNECTOR_NOT_AT_EDGE".to_string(),
                    severity: "error".to_string(),
                    layer: fp.layer.clone(),
                    pos: Point2D { x: fp.x, y: fp.y },
                    message: format!(
                        "Physical port/connector {} ({}) sits {:.2}mm away from nearest '{}' board edge.",
                        fp.reference, fp.value, c_gap, nearest_edge
                    ),
                    remediation_hint: format!(
                        "Move {} onto the '{}' board perimeter with mating face pointing outward.",
                        fp.reference, nearest_edge
                    ),
                    affected_items: vec![fp.reference.clone()],
                });
            }
        }

        if let Some(local_deg) = fp.effective_mating_outward_local_deg() {
            let world_deg = (local_deg + fp.rotation).rem_euclid(360.0);
            let rad = world_deg.to_radians();
            let (wx, wy) = (rad.cos(), rad.sin());
            let (ex, ey) = edge_outward_unit(nearest_edge);
            let dot = wx * ex + wy * ey;
            if dot < 0.707 {
                let target_cw = normalize_cardinal(edge_outward_deg(nearest_edge) - local_deg);
                let target_kicad_ccw = cw_to_kicad_ccw_deg(target_cw);
                *edge_clearance_errs += 1;
                violations.push(GeometryViolation {
                    code: "GEOM_CONNECTOR_INWARD_FACING".to_string(),
                    severity: "error".to_string(),
                    layer: fp.layer.clone(),
                    pos: Point2D { x: fp.x, y: fp.y },
                    message: format!(
                        "Connector/port {} ({}) on '{}' edge faces {:.0} deg (inward/sideways instead of outward {:.0} deg).",
                        fp.reference, fp.value, nearest_edge, world_deg, edge_outward_deg(nearest_edge)
                    ),
                    remediation_hint: format!(
                        "Rotate {} to KiCad orientation {:.0} deg (CW {:.0} deg) so mating face points outward on '{}' edge.",
                        fp.reference, target_kicad_ccw, target_cw, nearest_edge
                    ),
                    affected_items: vec![fp.reference.clone()],
                });
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::pcb::sexpr::parse_sexpr;
    use crate::pcb::model::PcbBoard;
    use crate::pcb::placement::{DeterministicPlacer, PlacementOptions};
    use crate::pcb::constraints::EngineeringConstraintsProfile;
    use crate::pcb::validator_geometry::IndependentGeometryValidator;

    #[test]
    fn test_usb_c_and_rf_always_face_outward_on_edge_and_validator_catches_inward() {
        // USB-C receptacle: signal SMD pins at top (y=-3.0), metal shroud extends downward (y=+4.2)
        // Even with U1 MCU placed on interior pulling HPWL, J1 MUST face outward off its chosen edge.
        let pcb = r#"(kicad_pcb (version 20240108)
          (general (thickness 1.6))
          (layers (0 "F.Cu" signal) (31 "B.Cu" signal) (44 "Edge.Cuts" user))
          (net 0 "") (net 1 "VBUS") (net 2 "D_P") (net 3 "GND")
          (gr_rect (start 0 0) (end 50 40) (layer "Edge.Cuts") (width 0.1))
          (footprint "Connector_USB:USB_C_Receptacle_GCT_USB4105" (layer "F.Cu") (at 25 20 0)
            (property "Reference" "J1") (property "Value" "USB_C_Receptacle")
            (fp_rect (start -4.5 -3.6) (end 4.5 4.4) (layer "F.Fab"))
            (fp_rect (start -4.8 -3.8) (end 4.8 4.6) (layer "F.CrtYd"))
            (pad "A1" smd rect (at -2.0 -2.8) (size 0.4 0.9) (layers "F.Cu") (net 1 "VBUS"))
            (pad "A6" smd rect (at 0.0 -2.8) (size 0.3 0.9) (layers "F.Cu") (net 2 "D_P"))
            (pad "S1" thru_hole rect (at -4.3 0.0) (size 1.6 2.2) (layers "*.Cu") (net 3 "GND"))
            (pad "S2" thru_hole rect (at 4.3 0.0) (size 1.6 2.2) (layers "*.Cu") (net 3 "GND"))
          )
          (footprint "RF_Module:ESP32-WROOM-32" (layer "F.Cu") (at 25 25 0)
            (property "Reference" "U1") (property "Value" "ESP32-WROOM-32")
            (fp_rect (start -9.0 -14.0) (end 9.0 11.5) (layer "F.Fab"))
            (fp_rect (start -9.2 -14.2) (end 9.2 11.7) (layer "F.CrtYd"))
            (pad "1" smd rect (at -8.5 2.0) (size 1.2 0.8) (layers "F.Cu") (net 3 "GND"))
            (pad "2" smd rect (at 8.5 2.0) (size 1.2 0.8) (layers "F.Cu") (net 2 "D_P"))
            (pad "3" smd rect (at 0.0 10.5) (size 1.2 0.8) (layers "F.Cu") (net 1 "VBUS"))
          )
        )"#;
        let mut board = PcbBoard::from_ast(&parse_sexpr(pcb).unwrap()).unwrap();
        assert_eq!(board.footprints[0].mating_outward_local_deg, Some(90.0));
        assert_eq!(board.footprints[1].mating_outward_local_deg, Some(270.0));

        let plan = DeterministicPlacer::compute_placement_with_options(&board, &PlacementOptions::default());
        assert_eq!(plan.collision_count, 0);
        for mv in &plan.moves {
            if let Some(fp) = board.footprints.iter_mut().find(|f| f.reference == mv.reference) {
                fp.x = mv.x;
                fp.y = mv.y;
                fp.rotation = mv.rotation;
            }
        }
        let constraints = EngineeringConstraintsProfile::standard_production_profile(&crate::pcb::stackup::BoardStackupConfig::canonical_4_layer_jlc7628());
        let report = IndependentGeometryValidator::validate(&board, &constraints);
        assert!(
            !report.violations.iter().any(|v| matches!(
                v.code.as_str(),
                "GEOM_CONNECTOR_INWARD_FACING"
                    | "GEOM_CONNECTOR_NOT_AT_EDGE"
                    | "GEOM_CONNECTOR_PROTRUDES_OUTSIDE_EDGE"
                    | "GEOM_CONNECTOR_RECESSED_FROM_EDGE"
                    | "GEOM_RF_ANTENNA_RECESSED_FROM_EDGE"
            )),
            "Unexpected connector/RF edge alignment violation after placement: {:?}",
            report.violations
        );

        // Now intentionally flip J1 180 deg inward on its edge and assert validator catches it!
        board.footprints[0].rotation = normalize_cardinal(board.footprints[0].rotation + 180.0);
        let bad_report = IndependentGeometryValidator::validate(&board, &constraints);
        assert!(
            bad_report.violations.iter().any(|v| v.code == "GEOM_CONNECTOR_INWARD_FACING" && v.affected_items.contains(&"J1".to_string())),
            "Expected GEOM_CONNECTOR_INWARD_FACING when J1 flipped inward, got: {:?}",
            bad_report.violations
        );
    }
}

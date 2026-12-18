//! S-Expression AST extraction helpers for `model_hydrator`.

use crate::pcb::geometry::BoundingBox2D;
use crate::pcb::model::{NetDef, PadSemantic, Point2D};
use crate::pcb::sexpr::SExprNode;
use std::collections::HashMap;

pub(crate) fn is_hidden_node(node: &SExprNode) -> bool {
    if let Some(h) = node.find_child("hide") {
        let v = h.children().get(1).and_then(|s| s.as_str()).unwrap_or("yes");
        return v != "no";
    }
    node.children().iter().any(|n| n.as_str() == Some("hide"))
}

pub(crate) fn extract_layer(node: &SExprNode) -> String {
    extract_layer_or(node, "")
}

pub(crate) fn extract_layer_or(node: &SExprNode, default_layer: &str) -> String {
    node.find_child("layer")
        .and_then(|l| l.children().get(1))
        .and_then(|s| s.as_str())
        .or_else(|| {
            node.find_child("layers")
                .and_then(|l| l.children().get(1))
                .and_then(|s| s.as_str())
        })
        .unwrap_or(default_layer)
        .to_string()
}

/// Extracts zone layer while preserving multi-copper-layer keepouts as `"*.Cu"`.
pub(crate) fn extract_zone_layer(node: &SExprNode, default_layer: &str) -> String {
    if let Some(layers) = node.find_child("layers") {
        let cu_layers: Vec<&str> = layers
            .children()
            .iter()
            .skip(1)
            .filter_map(|c| c.as_str())
            .filter(|s| s.ends_with(".Cu"))
            .collect();
        if cu_layers.iter().any(|s| *s == "*.Cu") || cu_layers.len() >= 2 {
            return "*.Cu".to_string();
        }
        if let Some(first) = cu_layers.first() {
            return (*first).to_string();
        }
    }
    extract_layer_or(node, default_layer)
}

pub(crate) fn extract_pts(pts_node: Option<&SExprNode>) -> Vec<Point2D> {
    let mut out = Vec::new();
    if let Some(node) = pts_node {
        for xy in node.find_children("xy") {
            let c = xy.children();
            if c.len() >= 3 {
                out.push(Point2D {
                    x: c[1].as_f64().unwrap_or(0.0),
                    y: c[2].as_f64().unwrap_or(0.0),
                });
            }
        }
    }
    out
}

pub(crate) fn extract_xy(node: Option<&SExprNode>) -> Point2D {
    if let Some(n) = node {
        let c = n.children();
        if c.len() >= 3 {
            return Point2D {
                x: c[1].as_f64().unwrap_or(0.0),
                y: c[2].as_f64().unwrap_or(0.0),
            };
        }
    }
    Point2D { x: 0.0, y: 0.0 }
}

pub(crate) fn extract_at(node: Option<&SExprNode>) -> (f64, f64, f64) {
    if let Some(n) = node {
        let c = n.children();
        if c.len() >= 3 {
            let x = c[1].as_f64().unwrap_or(0.0);
            let y = c[2].as_f64().unwrap_or(0.0);
            let rot = c.get(3).and_then(|v| v.as_f64()).unwrap_or(0.0);
            return (x, y, rot);
        }
    }
    (0.0, 0.0, 0.0)
}

/// Supports BOTH KiCad 5-9 `(net <id> "<name>")` / `(net <id>)` AND KiCad 10 `(net "<name>")`.
pub(crate) fn extract_net(
    node: Option<&SExprNode>,
    nets: &mut HashMap<u32, NetDef>,
    net_name_to_id: &mut HashMap<String, u32>,
) -> (u32, String) {
    if let Some(n) = node {
        let c = n.children();
        if let Some(first) = c.get(1) {
            if let Some(id_i64) = first.as_i64() {
                let id = id_i64.max(0) as u32;
                let name = c
                    .get(2)
                    .and_then(|v| v.as_str())
                    .map(|s| s.to_string())
                    .or_else(|| nets.get(&id).map(|nd| nd.name.clone()))
                    .unwrap_or_default();
                return (id, name);
            }
            // KiCad 10 (`20260206`): `(net "<name>")` without integer net ID
            if let Some(raw_name) = first.as_str() {
                if raw_name.is_empty() {
                    return (0, String::new());
                }
                if let Some(&existing) = net_name_to_id.get(raw_name) {
                    return (existing, raw_name.to_string());
                }
                let next_id = nets.keys().copied().max().unwrap_or(0) + 1;
                let upper = raw_name.to_uppercase();
                let is_power = upper.contains("GND")
                    || upper.contains("VCC")
                    || upper.contains("VDD")
                    || upper.contains("5V")
                    || upper.contains("3V3")
                    || upper.contains("3.3V")
                    || upper.contains("VBUS")
                    || upper.contains("VIN");
                nets.insert(
                    next_id,
                    NetDef {
                        id: next_id,
                        name: raw_name.to_string(),
                        is_power,
                        is_diff_pair: false,
                        net_class: if is_power { "Power".to_string() } else { "Default".to_string() },
                    },
                );
                net_name_to_id.insert(raw_name.to_string(), next_id);
                return (next_id, raw_name.to_string());
            }
        }
    }
    (0, String::new())
}

pub(crate) fn extract_font_effects(node: Option<&SExprNode>) -> (f64, f64, f64, bool) {
    let mut h = 1.0;
    let mut w = 1.0;
    let mut t = 0.15;
    let mut mirrored = false;
    if let Some(eff) = node {
        if let Some(font) = eff.find_child("font") {
            let sz = extract_xy(font.find_child("size"));
            if sz.x > 0.0 {
                h = sz.x;
                w = sz.y;
            }
            if let Some(th) = font
                .find_child("thickness")
                .and_then(|n| n.children().get(1))
                .and_then(|v| v.as_f64())
            {
                t = th;
            }
        }
        if let Some(just) = eff.find_child("justify") {
            mirrored = just.children().iter().any(|c| c.as_str() == Some("mirror"));
        }
    }
    (h, w, t, mirrored)
}

/// Computes exact local courtyard `(width, length, offset_x, offset_y)` from ALL KiCad
/// `F.CrtYd`/`B.CrtYd` primitives (`fp_line`, `fp_rect`, `fp_poly`, `fp_circle`, `fp_arc`),
/// falling back to pads + Fab primitives while preserving asymmetric Pin-1 origins!
pub(crate) fn extract_courtyard_bounds(fp_node: &SExprNode, pads: &[PadSemantic], fp_x: f64, fp_y: f64, fp_raw_rot_deg: f64) -> (f64, f64, f64, f64) {
    let mut min_x = f64::INFINITY;
    let mut max_x = f64::NEG_INFINITY;
    let mut min_y = f64::INFINITY;
    let mut max_y = f64::NEG_INFINITY;

    let mut expand = |px: f64, py: f64| {
        if px.is_finite() && py.is_finite() {
            min_x = min_x.min(px);
            max_x = max_x.max(px);
            min_y = min_y.min(py);
            max_y = max_y.max(py);
        }
    };

    let collect_layer = |suffix: &str, exp: &mut dyn FnMut(f64, f64)| -> bool {
        let mut found = false;
        for tag in ["fp_line", "fp_rect", "fp_arc"] {
            for node in fp_node.find_children(tag) {
                if extract_layer(node).ends_with(suffix) {
                    let s = extract_xy(node.find_child("start"));
                    let e = extract_xy(node.find_child("end"));
                    exp(s.x, s.y);
                    exp(e.x, e.y);
                    if let Some(m) = node.find_child("mid") {
                        let mp = extract_xy(Some(m));
                        exp(mp.x, mp.y);
                    }
                    found = true;
                }
            }
        }
        for node in fp_node.find_children("fp_circle") {
            if extract_layer(node).ends_with(suffix) {
                let c = extract_xy(node.find_child("center"));
                let e = extract_xy(node.find_child("end"));
                let r = c.dist(e);
                exp(c.x - r, c.y - r);
                exp(c.x + r, c.y + r);
                found = true;
            }
        }
        for node in fp_node.find_children("fp_poly") {
            if extract_layer(node).ends_with(suffix) {
                for pt in extract_pts(node.find_child("pts")) {
                    exp(pt.x, pt.y);
                    found = true;
                }
            }
        }
        found
    };

    let mut crt_min_x = f64::INFINITY;
    let mut crt_max_x = f64::NEG_INFINITY;
    let mut crt_min_y = f64::INFINITY;
    let mut crt_max_y = f64::NEG_INFINITY;
    let mut expand_crt = |px: f64, py: f64| {
        if px.is_finite() && py.is_finite() {
            crt_min_x = crt_min_x.min(px);
            crt_max_x = crt_max_x.max(px);
            crt_min_y = crt_min_y.min(py);
            crt_max_y = crt_max_y.max(py);
        }
    };
    let has_crtyd = collect_layer("CrtYd", &mut expand_crt);

    let mut phys_min_x = f64::INFINITY;
    let mut phys_max_x = f64::NEG_INFINITY;
    let mut phys_min_y = f64::INFINITY;
    let mut phys_max_y = f64::NEG_INFINITY;
    let mut expand_phys = |px: f64, py: f64| {
        if px.is_finite() && py.is_finite() {
            phys_min_x = phys_min_x.min(px);
            phys_max_x = phys_max_x.max(px);
            phys_min_y = phys_min_y.min(py);
            phys_max_y = phys_max_y.max(py);
        }
    };
    let has_fab = collect_layer("Fab", &mut expand_phys);

    for p in pads {
        // KiCad stores pad rotation as ABSOLUTE board angle; convert to footprint-local angle
        let rad = (p.rotation - fp_raw_rot_deg).to_radians();
        let pw = p.width * rad.cos().abs() + p.height * rad.sin().abs();
        let ph = p.width * rad.sin().abs() + p.height * rad.cos().abs();
        let pad_margin = if p.pad_type.contains("thru_hole") { 0.40 } else { 0.25 };
        expand_phys(p.rel_x - pw * 0.5 - pad_margin, p.rel_y - ph * 0.5 - pad_margin);
        expand_phys(p.rel_x + pw * 0.5 + pad_margin, p.rel_y + ph * 0.5 + pad_margin);
    }

    // Always honor full KiCad F.CrtYd/B.CrtYd bounds unioned with physical Fab+pads so DRC
    // courtyards and RF antenna clearances are never truncated.
    if phys_min_x.is_finite() && phys_max_x > phys_min_x && phys_max_y > phys_min_y {
        expand(phys_min_x, phys_min_y);
        expand(phys_max_x, phys_max_y);
    }
    if has_crtyd && crt_min_x.is_finite() {
        expand(crt_min_x, crt_min_y);
        expand(crt_max_x, crt_max_y);
    }
    // Union any footprint-embedded keepout rule-area polygons (KiCad stores polygon pts in world coords)
    // when footprints or pads are forbidden so no mounting hole or neighbor can land inside an RF keepout.
    let fp_rad = (-fp_raw_rot_deg).to_radians();
    let (cos_r, sin_r) = (fp_rad.cos(), fp_rad.sin());
    for z_node in fp_node.find_children("zone") {
        let Some(ko) = z_node.find_child("keepout") else { continue; };
        let forbid = |k: &str| {
            ko.find_child(k)
                .and_then(|n| n.children().get(1))
                .and_then(|s| s.as_str())
                .map(|v| v == "not_allowed")
                .unwrap_or(false)
        };
        if !(forbid("footprints") || forbid("pads")) {
            continue;
        }
        if let Some(poly) = z_node.find_child("polygon") {
            for pt in extract_pts(poly.find_child("pts")) {
                let dx = pt.x - fp_x;
                let dy = pt.y - fp_y;
                // Inverse of KiCad CCW local_to_world: local = R(+fp_raw_rot) * (world - fp)
                let lx = dx * cos_r + dy * sin_r;
                let ly = -dx * sin_r + dy * cos_r;
                expand(lx, ly);
            }
        }
    }

    if !has_crtyd && !has_fab && pads.is_empty() {
        let _ = collect_layer("SilkS", &mut expand);
    }

    if min_x.is_finite() && max_x > min_x && max_y > min_y {
        let w = (max_x - min_x).max(0.8);
        let l = (max_y - min_y).max(0.8);
        let ox = (min_x + max_x) * 0.5;
        let oy = (min_y + max_y) * 0.5;
        (w, l, ox, oy)
    } else {
        (2.0, 2.0, 0.0, 0.0)
    }
}

fn sweep_rect_union_area(rects: &[BoundingBox2D]) -> f64 {
    if rects.is_empty() {
        return 0.0;
    }
    let mut ys: Vec<f64> = Vec::with_capacity(rects.len() * 2);
    for r in rects {
        ys.push(r.min_y);
        ys.push(r.max_y);
    }
    ys.sort_by(|a, b| a.total_cmp(b));
    ys.dedup_by(|a, b| (*a - *b).abs() < 1e-4);
    let mut area = 0.0;
    for w in ys.windows(2) {
        let dy = w[1] - w[0];
        if dy <= 1e-4 {
            continue;
        }
        let ym = 0.5 * (w[0] + w[1]);
        let mut xs: Vec<(f64, f64)> = rects
            .iter()
            .filter(|r| r.min_y < ym && r.max_y > ym)
            .map(|r| (r.min_x, r.max_x))
            .collect();
        if xs.is_empty() {
            continue;
        }
        xs.sort_by(|a, b| a.0.total_cmp(&b.0));
        let mut cur_s = xs[0].0;
        let mut cur_e = xs[0].1;
        let mut x_cov = 0.0;
        for &(s, e) in xs.iter().skip(1) {
            if s <= cur_e + 1e-4 {
                cur_e = cur_e.max(e);
            } else {
                x_cov += (cur_e - cur_s).max(0.0);
                cur_s = s;
                cur_e = e;
            }
        }
        x_cov += (cur_e - cur_s).max(0.0);
        area += x_cov * dy;
    }
    area
}

fn decompose_rectilinear_vertical_edges(v_edges: &[(f64, f64, f64)]) -> Option<Vec<BoundingBox2D>> {
    if v_edges.len() < 4 {
        return None;
    }
    let mut ys: Vec<f64> = Vec::with_capacity(v_edges.len() * 2);
    for &(_, y0, y1) in v_edges {
        ys.push(y0);
        ys.push(y1);
    }
    ys.sort_by(|a, b| a.total_cmp(b));
    ys.dedup_by(|a, b| (*a - *b).abs() < 0.005);
    if ys.len() < 3 {
        return None;
    }
    let mut out: Vec<BoundingBox2D> = Vec::new();
    for w in ys.windows(2) {
        let dy = w[1] - w[0];
        if dy <= 0.05 {
            continue;
        }
        let ym = 0.5 * (w[0] + w[1]);
        let mut xs: Vec<f64> = v_edges
            .iter()
            .filter(|&&(_, y0, y1)| y0 < ym && y1 > ym)
            .map(|&(x, _, _)| x)
            .collect();
        if xs.is_empty() {
            continue;
        }
        if xs.len() % 2 != 0 {
            return None;
        }
        xs.sort_by(|a, b| a.total_cmp(b));
        for pair in xs.chunks_exact(2) {
            let x0 = pair[0];
            let x1 = pair[1];
            if x1 - x0 <= 0.05 {
                continue;
            }
            if let Some(prev) = out.last_mut() {
                if (prev.min_x - x0).abs() < 0.01
                    && (prev.max_x - x1).abs() < 0.01
                    && (prev.max_y - w[0]).abs() < 0.01
                {
                    prev.max_y = w[1];
                    continue;
                }
            }
            out.push(BoundingBox2D {
                min_x: x0,
                max_x: x1,
                min_y: w[0],
                max_y: w[1],
            });
        }
    }
    if out.is_empty() { None } else { Some(out) }
}

/// Extracts minimal non-overlapping local courtyard sub-rectangles for non-convex T/L/U footprints
/// (`F.CrtYd`/`B.CrtYd` rectilinear outlines + embedded footprint keepout zones + physical body).
/// Returns an empty vector when a single rectangle already covers >=88% of bounding box area.
pub(crate) fn extract_courtyard_sub_boxes(
    fp_node: &SExprNode,
    pads: &[PadSemantic],
    fp_x: f64,
    fp_y: f64,
    fp_raw_rot_deg: f64,
    full_cw: f64,
    full_cl: f64,
) -> Vec<BoundingBox2D> {
    let full_area = full_cw.max(0.1) * full_cl.max(0.1);
    if full_area < 24.0 {
        return Vec::new();
    }

    let mut rects: Vec<BoundingBox2D> = Vec::new();
    let mut line_v_edges: Vec<(f64, f64, f64)> = Vec::new();
    let mut has_curved_or_diag = false;

    for node in fp_node.find_children("fp_rect") {
        if extract_layer(node).ends_with("CrtYd") {
            let s = extract_xy(node.find_child("start"));
            let e = extract_xy(node.find_child("end"));
            let x0 = s.x.min(e.x);
            let x1 = s.x.max(e.x);
            let y0 = s.y.min(e.y);
            let y1 = s.y.max(e.y);
            if x1 - x0 > 0.1 && y1 - y0 > 0.1 {
                rects.push(BoundingBox2D { min_x: x0, max_x: x1, min_y: y0, max_y: y1 });
            }
        }
    }

    for node in fp_node.find_children("fp_arc").chain(fp_node.find_children("fp_circle")) {
        if extract_layer(node).ends_with("CrtYd") {
            has_curved_or_diag = true;
            break;
        }
    }

    for node in fp_node.find_children("fp_line") {
        if extract_layer(node).ends_with("CrtYd") {
            let s = extract_xy(node.find_child("start"));
            let e = extract_xy(node.find_child("end"));
            let dx = (e.x - s.x).abs();
            let dy = (e.y - s.y).abs();
            if dx <= 0.025 && dy > 0.025 {
                line_v_edges.push((0.5 * (s.x + e.x), s.y.min(e.y), s.y.max(e.y)));
            } else if dx > 0.025 && dy > 0.025 {
                has_curved_or_diag = true;
            }
        }
    }

    if !has_curved_or_diag {
        if let Some(sub) = decompose_rectilinear_vertical_edges(&line_v_edges) {
            rects.extend(sub);
        }
    }

    for node in fp_node.find_children("fp_poly") {
        if extract_layer(node).ends_with("CrtYd") {
            let pts = extract_pts(node.find_child("pts"));
            if pts.len() >= 4 {
                let mut pv: Vec<(f64, f64, f64)> = Vec::new();
                let mut poly_diag = false;
                for idx in 0..pts.len() {
                    let a = pts[idx];
                    let b = pts[(idx + 1) % pts.len()];
                    let dx = (b.x - a.x).abs();
                    let dy = (b.y - a.y).abs();
                    if dx <= 0.025 && dy > 0.025 {
                        pv.push((0.5 * (a.x + b.x), a.y.min(b.y), a.y.max(b.y)));
                    } else if dx > 0.025 && dy > 0.025 {
                        poly_diag = true;
                    }
                }
                if !poly_diag {
                    if let Some(sub) = decompose_rectilinear_vertical_edges(&pv) {
                        rects.extend(sub);
                    }
                }
            }
        }
    }

    // Physical Fab + pads box in local space (ensure physical pins/body are never left uncovered
    // when embedded keepout zones are unioned separately from F.CrtYd body)
    let mut phys_min_x = f64::INFINITY;
    let mut phys_max_x = f64::NEG_INFINITY;
    let mut phys_min_y = f64::INFINITY;
    let mut phys_max_y = f64::NEG_INFINITY;
    let mut exp_phys = |px: f64, py: f64| {
        if px.is_finite() && py.is_finite() {
            phys_min_x = phys_min_x.min(px);
            phys_max_x = phys_max_x.max(px);
            phys_min_y = phys_min_y.min(py);
            phys_max_y = phys_max_y.max(py);
        }
    };
    for tag in ["fp_line", "fp_rect", "fp_arc"] {
        for node in fp_node.find_children(tag) {
            if extract_layer(node).ends_with("Fab") {
                let s = extract_xy(node.find_child("start"));
                let e = extract_xy(node.find_child("end"));
                exp_phys(s.x, s.y);
                exp_phys(e.x, e.y);
            }
        }
    }
    for p in pads {
        let rad = (p.rotation - fp_raw_rot_deg).to_radians();
        let pw = p.width * rad.cos().abs() + p.height * rad.sin().abs();
        let ph = p.width * rad.sin().abs() + p.height * rad.cos().abs();
        let pad_margin = if p.pad_type.contains("thru_hole") { 0.40 } else { 0.25 };
        exp_phys(p.rel_x - pw * 0.5 - pad_margin, p.rel_y - ph * 0.5 - pad_margin);
        exp_phys(p.rel_x + pw * 0.5 + pad_margin, p.rel_y + ph * 0.5 + pad_margin);
    }
    if rects.is_empty() && phys_min_x.is_finite() && phys_max_x > phys_min_x && phys_max_y > phys_min_y {
        rects.push(BoundingBox2D {
            min_x: phys_min_x,
            max_x: phys_max_x,
            min_y: phys_min_y,
            max_y: phys_max_y,
        });
    }

    // Add footprint-embedded keepout rule-area zones only when not redundant with existing rects
    let fp_rad = (-fp_raw_rot_deg).to_radians();
    let (cos_r, sin_r) = (fp_rad.cos(), fp_rad.sin());
    for z_node in fp_node.find_children("zone") {
        let Some(ko) = z_node.find_child("keepout") else { continue; };
        let forbid = |k: &str| {
            ko.find_child(k)
                .and_then(|n| n.children().get(1))
                .and_then(|s| s.as_str())
                .map(|v| v == "not_allowed")
                .unwrap_or(false)
        };
        if !(forbid("footprints") || forbid("pads")) {
            continue;
        }
        if let Some(poly) = z_node.find_child("polygon") {
            let mut kx0 = f64::INFINITY;
            let mut kx1 = f64::NEG_INFINITY;
            let mut ky0 = f64::INFINITY;
            let mut ky1 = f64::NEG_INFINITY;
            for pt in extract_pts(poly.find_child("pts")) {
                let dx = pt.x - fp_x;
                let dy = pt.y - fp_y;
                let lx = dx * cos_r + dy * sin_r;
                let ly = -dx * sin_r + dy * cos_r;
                kx0 = kx0.min(lx);
                kx1 = kx1.max(lx);
                ky0 = ky0.min(ly);
                ky1 = ky1.max(ly);
            }
            if kx0.is_finite() && kx1 - kx0 > 0.2 && ky1 - ky0 > 0.2 {
                rects.push(BoundingBox2D { min_x: kx0, max_x: kx1, min_y: ky0, max_y: ky1 });
            }
        }
    }

    if rects.len() < 2 {
        return Vec::new();
    }
    // Remove strictly contained/duplicate sub-boxes (within 0.05mm slack)
    let mut unique: Vec<BoundingBox2D> = Vec::with_capacity(rects.len());
    for i in 0..rects.len() {
        let a = rects[i];
        let mut covered = false;
        for j in 0..rects.len() {
            if i == j { continue; }
            let b = rects[j];
            let inside = a.min_x >= b.min_x - 0.05
                && a.max_x <= b.max_x + 0.05
                && a.min_y >= b.min_y - 0.05
                && a.max_y <= b.max_y + 0.05;
            if inside && (j < i || (b.width() * b.height()) > (a.width() * a.height()) + 0.05) {
                covered = true;
                break;
            }
        }
        if !covered {
            unique.push(a);
        }
    }
    if unique.len() < 2 || unique.len() > 8 {
        return Vec::new();
    }
    let union_area = sweep_rect_union_area(&unique);
    if union_area < full_area * 0.88 {
        unique
    } else {
        Vec::new()
    }
}

/// Computes exact local physical body `(width, length, offset_x, offset_y)` from KiCad
/// `F.Fab`/`B.Fab` mechanical outline primitives — deliberately EXCLUDING `F.CrtYd` clearance
/// margins, pad-inflation margins, and RF air-keepout zones.
///
/// This guarantees that:
/// - Side-entry/board-edge connectors (USB-C, USB-A/Micro, HDMI, RJ45, Barrel/Audio Jack, SD,
///   SMA, horizontal JST/Molex, etc.) align the **front edge of their metal/plastic body** flush
///   to the board outline regardless of where pads or footprint origins sit.
/// - RF / Wi-Fi / BLE / LoRa / GNSS modules align their **physical antenna edge** flush to the
///   board outline instead of being pushed 4–6mm inward by an external keepout air-zone polygon.
pub(crate) fn extract_physical_body_bounds(
    fp_node: &SExprNode,
    pads: &[PadSemantic],
    fp_raw_rot_deg: f64,
    cw: f64,
    cl: f64,
    off_x: f64,
    off_y: f64,
) -> (f64, f64, f64, f64) {
    let collect_layer = |suffix: &str| -> Option<(f64, f64, f64, f64)> {
        let mut min_x = f64::INFINITY;
        let mut max_x = f64::NEG_INFINITY;
        let mut min_y = f64::INFINITY;
        let mut max_y = f64::NEG_INFINITY;
        let mut found = false;
        let mut exp = |px: f64, py: f64| {
            if px.is_finite() && py.is_finite() {
                min_x = min_x.min(px);
                max_x = max_x.max(px);
                min_y = min_y.min(py);
                max_y = max_y.max(py);
                found = true;
            }
        };
        for tag in ["fp_line", "fp_rect", "fp_arc"] {
            for node in fp_node.find_children(tag) {
                if extract_layer(node).ends_with(suffix) {
                    let s = extract_xy(node.find_child("start"));
                    let e = extract_xy(node.find_child("end"));
                    exp(s.x, s.y);
                    exp(e.x, e.y);
                    if let Some(m) = node.find_child("mid") {
                        let mp = extract_xy(Some(m));
                        exp(mp.x, mp.y);
                    }
                }
            }
        }
        for node in fp_node.find_children("fp_circle") {
            if extract_layer(node).ends_with(suffix) {
                let c = extract_xy(node.find_child("center"));
                let e = extract_xy(node.find_child("end"));
                let r = c.dist(e);
                exp(c.x - r, c.y - r);
                exp(c.x + r, c.y + r);
            }
        }
        for node in fp_node.find_children("fp_poly") {
            if extract_layer(node).ends_with(suffix) {
                for pt in extract_pts(node.find_child("pts")) {
                    exp(pt.x, pt.y);
                }
            }
        }
        if found && min_x.is_finite() && max_x > min_x && max_y > min_y {
            Some((min_x, max_x, min_y, max_y))
        } else {
            None
        }
    };

    // Raw pad bounding box (zero margin inflation) for sanity validation / fallback
    let mut pad_min_x = f64::INFINITY;
    let mut pad_max_x = f64::NEG_INFINITY;
    let mut pad_min_y = f64::INFINITY;
    let mut pad_max_y = f64::NEG_INFINITY;
    for p in pads {
        let rad = (p.rotation - fp_raw_rot_deg).to_radians();
        let pw = p.width * rad.cos().abs() + p.height * rad.sin().abs();
        let ph = p.width * rad.sin().abs() + p.height * rad.cos().abs();
        pad_min_x = pad_min_x.min(p.rel_x - pw * 0.5);
        pad_max_x = pad_max_x.max(p.rel_x + pw * 0.5);
        pad_min_y = pad_min_y.min(p.rel_y - ph * 0.5);
        pad_max_y = pad_max_y.max(p.rel_y + ph * 0.5);
    }
    let pad_area = if pad_min_x.is_finite() && pad_max_x > pad_min_x && pad_max_y > pad_min_y {
        (pad_max_x - pad_min_x) * (pad_max_y - pad_min_y)
    } else {
        0.0
    };

    // Priority 1: KiCad F.Fab / B.Fab (KLC F5.2 exact physical body / metal shell / module PCB outline)
    if let Some((mnx, mxx, mny, mxy)) = collect_layer("Fab") {
        let fw = mxx - mnx;
        let fl = mxy - mny;
        let fab_area = fw * fl;
        if fw >= 0.4 && fl >= 0.4 && (pad_area <= 0.1 || fab_area >= pad_area * 0.25) {
            return (fw, fl, (mnx + mxx) * 0.5, (mny + mxy) * 0.5);
        }
    }

    // Priority 2: Silkscreen body outline if F.Fab is missing or tiny pin-1 dot only
    if let Some((mnx, mxx, mny, mxy)) = collect_layer("SilkS") {
        let sw = mxx - mnx;
        let sl = mxy - mny;
        if sw >= 0.4 && sl >= 0.4 && (pad_area <= 0.1 || sw * sl >= pad_area * 0.25) {
            return (sw, sl, (mnx + mxx) * 0.5, (mny + mxy) * 0.5);
        }
    }

    // Priority 3: Raw pad envelope
    if pad_min_x.is_finite() && pad_max_x > pad_min_x && pad_max_y > pad_min_y {
        return (
            (pad_max_x - pad_min_x).max(0.5),
            (pad_max_y - pad_min_y).max(0.5),
            (pad_min_x + pad_max_x) * 0.5,
            (pad_min_y + pad_max_y) * 0.5,
        );
    }

    ((cw - 0.5).max(0.8), (cl - 0.5).max(0.5), off_x, off_y)
}

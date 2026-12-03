//! S-Expression AST extraction helpers for `model_hydrator`.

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

//! Precision KiCad `.kicad_pcb` footprint pad, symbol outline, and Edge.Cuts bounds parser.

use super::project::{PcbBoardBounds, PcbFootprintMeta, PcbFootprintPad, PcbOutlinePrimitive};
use regex::Regex;
use std::fs;
use std::path::Path;
use std::sync::OnceLock;

struct PcbRegexes {
    prop_ref: Regex,
    fptext_ref: Regex,
    prop_val: Regex,
    fptext_val: Regex,
    layer: Regex,
    at: Regex,
    size: Regex,
    start: Regex,
    mid: Regex,
    end: Regex,
    center: Regex,
    angle: Regex,
    rratio: Regex,
    drill: Regex,
    xy: Regex,
    pad_hdr: Regex,
    pad_layers: Regex,
}

fn rx() -> &'static PcbRegexes {
    static RX: OnceLock<PcbRegexes> = OnceLock::new();
    RX.get_or_init(|| PcbRegexes {
        prop_ref: Regex::new(r#"\(property\s+"Reference"\s+"([^"]+)""#).unwrap(),
        fptext_ref: Regex::new(r#"\(fp_text\s+reference\s+"?([^"\s)]+)"?"#).unwrap(),
        prop_val: Regex::new(r#"\(property\s+"Value"\s+"([^"]+)""#).unwrap(),
        fptext_val: Regex::new(r#"\(fp_text\s+value\s+"?([^"\s)]+)"?"#).unwrap(),
        layer: Regex::new(r#"\(layer\s+"?([^"\s)]+)"?\s*\)"#).unwrap(),
        at: Regex::new(r#"\(at\s+([-\d.]+)\s+([-\d.]+)(?:\s+([-\d.]+))?\)"#).unwrap(),
        size: Regex::new(r#"\(size\s+([-\d.]+)\s+([-\d.]+)\)"#).unwrap(),
        start: Regex::new(r#"\(start\s+([-\d.]+)\s+([-\d.]+)\)"#).unwrap(),
        mid: Regex::new(r#"\(mid\s+([-\d.]+)\s+([-\d.]+)\)"#).unwrap(),
        end: Regex::new(r#"\(end\s+([-\d.]+)\s+([-\d.]+)\)"#).unwrap(),
        center: Regex::new(r#"\(center\s+([-\d.]+)\s+([-\d.]+)\)"#).unwrap(),
        angle: Regex::new(r#"\(angle\s+([-\d.]+)\)"#).unwrap(),
        rratio: Regex::new(r#"\(roundrect_rratio\s+([-\d.]+)\)"#).unwrap(),
        drill: Regex::new(r#"\(drill(?:\s+oval)?\s+([-\d.]+)"#).unwrap(),
        xy: Regex::new(r#"\(xy\s+([-\d.]+)\s+([-\d.]+)\)"#).unwrap(),
        pad_hdr: Regex::new(r#"^\(pad\s+(?:"([^"]*)"|([^\s()]+))\s+([a-zA-Z_]+)\s+([a-zA-Z_]+)"#).unwrap(),
        pad_layers: Regex::new(r#"\(layers\s+([^()]*)\)"#).unwrap(),
    })
}

#[inline]
fn kicad_local_to_board(fx: f64, fy: f64, cos_r: f64, sin_r: f64, lx: f64, ly: f64) -> (f64, f64) {
    // KiCad PCB coords are +Y down with CCW-positive orientation angles.
    (fx + lx * cos_r + ly * sin_r, fy - lx * sin_r + ly * cos_r)
}

#[inline]
fn parse_xy_pair(re: &Regex, text: &str) -> Option<(f64, f64)> {
    let cap = re.captures(text)?;
    let x = cap.get(1)?.as_str().parse::<f64>().ok()?;
    let y = cap.get(2)?.as_str().parse::<f64>().ok()?;
    Some((x, y))
}

#[inline]
fn expand_bounds(min_x: &mut f64, max_x: &mut f64, min_y: &mut f64, max_y: &mut f64, x: f64, y: f64) {
    *min_x = min_x.min(x);
    *max_x = max_x.max(x);
    *min_y = min_y.min(y);
    *max_y = max_y.max(y);
}

#[inline]
fn starts_with_sexpr_tag(text: &str, tag: &str) -> bool {
    let Some(after_paren) = text.strip_prefix('(') else {
        return false;
    };
    let Some(rest) = after_paren.strip_prefix(tag) else {
        return false;
    };
    matches!(rest.as_bytes().first(), Some(b) if b.is_ascii_whitespace() || *b == b')')
}

fn expand_arc_bounds(
    min_x: &mut f64,
    max_x: &mut f64,
    min_y: &mut f64,
    max_y: &mut f64,
    x1: f64,
    y1: f64,
    mx: f64,
    my: f64,
    x2: f64,
    y2: f64,
) {
    expand_bounds(min_x, max_x, min_y, max_y, x1, y1);
    expand_bounds(min_x, max_x, min_y, max_y, mx, my);
    expand_bounds(min_x, max_x, min_y, max_y, x2, y2);

    let d = 2.0 * (x1 * (my - y2) + mx * (y2 - y1) + x2 * (y1 - my));
    if d.abs() < 1e-6 {
        return;
    }
    let a_sq = x1 * x1 + y1 * y1;
    let b_sq = mx * mx + my * my;
    let c_sq = x2 * x2 + y2 * y2;
    let cx = (a_sq * (my - y2) + b_sq * (y2 - y1) + c_sq * (y1 - my)) / d;
    let cy = (a_sq * (x2 - mx) + b_sq * (x1 - x2) + c_sq * (mx - x1)) / d;
    let radius = (x1 - cx).hypot(y1 - cy);
    if !radius.is_finite() || radius <= 0.0 || radius > 1e5 {
        return;
    }

    let two_pi = std::f64::consts::TAU;
    let norm = |a: f64| ((a % two_pi) + two_pi) % two_pi;
    let a1 = norm((y1 - cy).atan2(x1 - cx));
    let am = norm((my - cy).atan2(mx - cx));
    let a2 = norm((y2 - cy).atan2(x2 - cx));
    let sweep_cw = norm(a2 - a1);
    let mid_cw = norm(am - a1);
    let anticlockwise = mid_cw > sweep_cw;

    for &cardinal in &[0.0, std::f64::consts::FRAC_PI_2, std::f64::consts::PI, 3.0 * std::f64::consts::FRAC_PI_2] {
        let t_cw = norm(cardinal - a1);
        let on_arc = if anticlockwise { t_cw >= sweep_cw } else { t_cw <= sweep_cw };
        if on_arc {
            expand_bounds(min_x, max_x, min_y, max_y, cx + radius * cardinal.cos(), cy + radius * cardinal.sin());
        }
    }
}

fn find_matching_paren(raw: &str, start: usize) -> usize {
    let bytes = raw.as_bytes();
    let len = bytes.len();
    let mut depth = 0i32;
    let mut in_quotes = false;
    let mut j = start;
    while j < len {
        let c = bytes[j];
        if c == b'"' && (j == 0 || bytes[j - 1] != b'\\') {
            in_quotes = !in_quotes;
        } else if !in_quotes {
            if c == b'(' {
                depth += 1;
            } else if c == b')' {
                depth -= 1;
                if depth == 0 {
                    return j + 1;
                }
            }
        }
        j += 1;
    }
    len
}

/// Yields direct child S-expression slices inside a parent block (depth 1 -> 2).
fn iter_child_blocks(block: &str) -> Vec<&str> {
    let bytes = block.as_bytes();
    let len = bytes.len();
    let mut children = Vec::new();
    let mut depth = 0i32;
    let mut in_quotes = false;
    let mut child_start = 0usize;

    for i in 0..len {
        let c = bytes[i];
        if c == b'"' && (i == 0 || bytes[i - 1] != b'\\') {
            in_quotes = !in_quotes;
            continue;
        }
        if in_quotes {
            continue;
        }
        if c == b'(' {
            depth += 1;
            if depth == 2 {
                child_start = i;
            }
        } else if c == b')' {
            if depth == 2 && i >= child_start {
                children.push(&block[child_start..=i]);
            }
            depth -= 1;
        }
    }
    children
}

fn is_relevant_outline_layer(layer: &str) -> bool {
    let l = layer.to_ascii_lowercase();
    l.contains("crtyd") || l.contains("courtyard") || l.contains("silk") || l.contains("fab")
}

/// Converts a legacy KiCad 5 `(fp_arc (start cx cy) (end sx sy) (angle deg))` into start/mid/end points.
fn legacy_arc_points(cx: f64, cy: f64, sx: f64, sy: f64, angle_deg: f64) -> ((f64, f64), (f64, f64), (f64, f64)) {
    let vx = sx - cx;
    let vy = sy - cy;
    let half = (angle_deg * 0.5).to_radians();
    let full = angle_deg.to_radians();
    let mid = (
        cx + vx * half.cos() - vy * half.sin(),
        cy + vx * half.sin() + vy * half.cos(),
    );
    let end = (
        cx + vx * full.cos() - vy * full.sin(),
        cy + vx * full.sin() + vy * full.cos(),
    );
    ((sx, sy), mid, end)
}

/// Parses both footprint placements/pads/outlines and board Edge.Cuts bounding box from `.kicad_pcb`.
pub fn parse_pcb_footprints_and_bounds(pcb_path: &Path) -> (Vec<PcbFootprintMeta>, Option<PcbBoardBounds>) {
    let Ok(raw) = fs::read_to_string(pcb_path) else {
        return (Vec::new(), None);
    };
    parse_pcb_str(&raw)
}

pub fn parse_pcb_str(raw: &str) -> (Vec<PcbFootprintMeta>, Option<PcbBoardBounds>) {
    let r = rx();
    let mut footprints = Vec::new();
    let mut edge_min_x = f64::INFINITY;
    let mut edge_max_x = f64::NEG_INFINITY;
    let mut edge_min_y = f64::INFINITY;
    let mut edge_max_y = f64::NEG_INFINITY;
    let mut all_min_x = f64::INFINITY;
    let mut all_max_x = f64::NEG_INFINITY;
    let mut all_min_y = f64::INFINITY;
    let mut all_max_y = f64::NEG_INFINITY;

    let bytes = raw.as_bytes();
    let len = bytes.len();
    let mut i = 0usize;

    while i + 8 < len {
        if bytes[i] != b'(' {
            i += 1;
            continue;
        }
        let tail = &raw[i..];
        if starts_with_sexpr_tag(tail, "footprint") || starts_with_sexpr_tag(tail, "module") {
            let end = find_matching_paren(raw, i);
            let block = &raw[i..end];
            i = end;

            if let Some((fp, fp_edge_bounds)) = parse_single_footprint(block, r) {
                if let Some((emin_x, emax_x, emin_y, emax_y)) = fp_edge_bounds {
                    expand_bounds(&mut edge_min_x, &mut edge_max_x, &mut edge_min_y, &mut edge_max_y, emin_x, emin_y);
                    expand_bounds(&mut edge_min_x, &mut edge_max_x, &mut edge_min_y, &mut edge_max_y, emax_x, emax_y);
                }
                expand_bounds(&mut all_min_x, &mut all_max_x, &mut all_min_y, &mut all_max_y, fp.x - fp.width * 0.5, fp.y - fp.height * 0.5);
                expand_bounds(&mut all_min_x, &mut all_max_x, &mut all_min_y, &mut all_max_y, fp.x + fp.width * 0.5, fp.y + fp.height * 0.5);
                footprints.push(fp);
            }
        } else if starts_with_sexpr_tag(tail, "gr_line")
            || starts_with_sexpr_tag(tail, "gr_rect")
            || starts_with_sexpr_tag(tail, "gr_circle")
            || starts_with_sexpr_tag(tail, "gr_arc")
            || starts_with_sexpr_tag(tail, "gr_poly")
            || starts_with_sexpr_tag(tail, "gr_curve")
        {
            let end = find_matching_paren(raw, i);
            let block = &raw[i..end];
            i = end;

            let layer = r
                .layer
                .captures(block)
                .and_then(|c| c.get(1))
                .map(|m| m.as_str())
                .unwrap_or("");
            if layer.eq_ignore_ascii_case("Edge.Cuts") {
                if starts_with_sexpr_tag(block, "gr_circle") {
                    if let (Some((cx, cy)), Some((ex, ey))) = (parse_xy_pair(&r.center, block), parse_xy_pair(&r.end, block)) {
                        let rad = (ex - cx).hypot(ey - cy);
                        expand_bounds(&mut edge_min_x, &mut edge_max_x, &mut edge_min_y, &mut edge_max_y, cx - rad, cy - rad);
                        expand_bounds(&mut edge_min_x, &mut edge_max_x, &mut edge_min_y, &mut edge_max_y, cx + rad, cy + rad);
                    }
                } else if starts_with_sexpr_tag(block, "gr_arc") {
                    if let (Some((sx, sy)), Some((ex, ey))) = (parse_xy_pair(&r.start, block), parse_xy_pair(&r.end, block)) {
                        if let Some((mx, my)) = parse_xy_pair(&r.mid, block) {
                            expand_arc_bounds(&mut edge_min_x, &mut edge_max_x, &mut edge_min_y, &mut edge_max_y, sx, sy, mx, my, ex, ey);
                        } else if let Some(ang) = r.angle.captures(block).and_then(|c| c.get(1)).and_then(|m| m.as_str().parse::<f64>().ok()) {
                            let ((p1x, p1y), (pmx, pmy), (p2x, p2y)) = legacy_arc_points(sx, sy, ex, ey, ang);
                            expand_arc_bounds(&mut edge_min_x, &mut edge_max_x, &mut edge_min_y, &mut edge_max_y, p1x, p1y, pmx, pmy, p2x, p2y);
                        } else {
                            expand_bounds(&mut edge_min_x, &mut edge_max_x, &mut edge_min_y, &mut edge_max_y, sx, sy);
                            expand_bounds(&mut edge_min_x, &mut edge_max_x, &mut edge_min_y, &mut edge_max_y, ex, ey);
                        }
                    }
                } else {
                    for (px, py) in [
                        parse_xy_pair(&r.start, block),
                        parse_xy_pair(&r.mid, block),
                        parse_xy_pair(&r.end, block),
                    ]
                    .into_iter()
                    .flatten()
                    {
                        expand_bounds(&mut edge_min_x, &mut edge_max_x, &mut edge_min_y, &mut edge_max_y, px, py);
                    }
                    for cap in r.xy.captures_iter(block) {
                        if let (Some(Ok(px)), Some(Ok(py))) = (
                            cap.get(1).map(|m| m.as_str().parse::<f64>()),
                            cap.get(2).map(|m| m.as_str().parse::<f64>()),
                        ) {
                            expand_bounds(&mut edge_min_x, &mut edge_max_x, &mut edge_min_y, &mut edge_max_y, px, py);
                        }
                    }
                }
            }
        } else {
            i += 1;
        }
    }

    let bounds = if edge_min_x.is_finite() && edge_max_x > edge_min_x && edge_max_y > edge_min_y {
        Some(PcbBoardBounds {
            min_x: edge_min_x,
            min_y: edge_min_y,
            max_x: edge_max_x,
            max_y: edge_max_y,
        })
    } else if all_min_x.is_finite() && all_max_x > all_min_x && all_max_y > all_min_y {
        Some(PcbBoardBounds {
            min_x: all_min_x,
            min_y: all_min_y,
            max_x: all_max_x,
            max_y: all_max_y,
        })
    } else {
        None
    };

    // Enrich with canonical Rust semantic body/courtyard/edge-flush metadata (single source of truth)
    if !footprints.is_empty() {
        if let Ok(ast) = crate::pcb::sexpr::parse_sexpr(raw) {
            if let Ok(board) = crate::pcb::model::PcbBoard::from_ast(&ast) {
                let mut sem_map = std::collections::HashMap::with_capacity(board.footprints.len());
                for sem in &board.footprints {
                    sem_map.insert(sem.reference.trim().to_uppercase(), sem);
                }
                for fp in &mut footprints {
                    if let Some(sem) = sem_map.get(&fp.reference.trim().to_uppercase()) {
                        let cl = crate::pcb::placement_rules::classify_footprint(sem);
                        fp.courtyard_width = sem.courtyard_width;
                        fp.courtyard_height = sem.courtyard_length;
                        fp.courtyard_offset_x = sem.courtyard_offset_x;
                        fp.courtyard_offset_y = sem.courtyard_offset_y;
                        fp.body_width = sem.body_width;
                        fp.body_height = sem.body_length;
                        fp.body_offset_x = sem.body_offset_x;
                        fp.body_offset_y = sem.body_offset_y;
                        fp.is_edge_flush = crate::pcb::placement_rules::uses_body_flush_edge_alignment(sem, cl);
                        fp.mating_outward_local_deg = sem.effective_mating_outward_local_deg();
                        fp.cluster = format!("{:?}", cl);
                    }
                }
            }
        }
    }

    (footprints, bounds)
}

fn parse_single_footprint(block: &str, r: &PcbRegexes) -> Option<(PcbFootprintMeta, Option<(f64, f64, f64, f64)>)> {
    let reference = r
        .prop_ref
        .captures(block)
        .and_then(|c| c.get(1))
        .or_else(|| r.fptext_ref.captures(block).and_then(|c| c.get(1)))
        .map(|m| m.as_str().trim().to_string())
        .unwrap_or_default();

    if reference.is_empty() || reference == "REF**" {
        return None;
    }

    let value = r
        .prop_val
        .captures(block)
        .and_then(|c| c.get(1))
        .or_else(|| r.fptext_val.captures(block).and_then(|c| c.get(1)))
        .map(|m| m.as_str().trim().to_string())
        .unwrap_or_default();

    let children = iter_child_blocks(block);

    let mut layer = "F.Cu".to_string();
    let mut fx = 0.0f64;
    let mut fy = 0.0f64;
    let mut frot_deg = 0.0f64;

    for child in &children {
        if starts_with_sexpr_tag(child, "layer") {
            if let Some(cap) = r.layer.captures(child).and_then(|c| c.get(1)) {
                layer = cap.as_str().to_string();
            }
        } else if starts_with_sexpr_tag(child, "at") {
            if let Some(cap) = r.at.captures(child) {
                fx = cap.get(1).and_then(|m| m.as_str().parse::<f64>().ok()).unwrap_or(0.0);
                fy = cap.get(2).and_then(|m| m.as_str().parse::<f64>().ok()).unwrap_or(0.0);
                frot_deg = cap.get(3).and_then(|m| m.as_str().parse::<f64>().ok()).unwrap_or(0.0);
            }
        }
    }

    let side = if layer.starts_with("B.") || layer.eq_ignore_ascii_case("bottom") {
        "bottom".to_string()
    } else {
        "top".to_string()
    };

    let rad = frot_deg.to_radians();
    let cos_r = rad.cos();
    let sin_r = rad.sin();

    let mut pads = Vec::new();
    let mut outlines = Vec::new();
    let mut min_x = f64::INFINITY;
    let mut max_x = f64::NEG_INFINITY;
    let mut min_y = f64::INFINITY;
    let mut max_y = f64::NEG_INFINITY;
    let mut fp_edge_min_x = f64::INFINITY;
    let mut fp_edge_max_x = f64::NEG_INFINITY;
    let mut fp_edge_min_y = f64::INFINITY;
    let mut fp_edge_max_y = f64::NEG_INFINITY;

    for child in children {
        if starts_with_sexpr_tag(child, "pad") {
            let Some(hdr) = r.pad_hdr.captures(child) else {
                continue;
            };
            let number = hdr
                .get(1)
                .or_else(|| hdr.get(2))
                .map(|m| m.as_str().to_string())
                .unwrap_or_default();
            let kind = hdr.get(3).map(|m| m.as_str().to_string()).unwrap_or_else(|| "smd".to_string());
            let shape = hdr.get(4).map(|m| m.as_str().to_string()).unwrap_or_else(|| "rect".to_string());

            let (px, py, pad_angle) = r
                .at
                .captures(child)
                .map(|c| {
                    (
                        c.get(1).and_then(|m| m.as_str().parse::<f64>().ok()).unwrap_or(0.0),
                        c.get(2).and_then(|m| m.as_str().parse::<f64>().ok()).unwrap_or(0.0),
                        c.get(3).and_then(|m| m.as_str().parse::<f64>().ok()).unwrap_or(frot_deg),
                    )
                })
                .unwrap_or((0.0, 0.0, frot_deg));
            let (pw, ph) = parse_xy_pair(&r.size, child).unwrap_or((0.8, 0.8));
            let roundrect_ratio = r
                .rratio
                .captures(child)
                .and_then(|c| c.get(1))
                .and_then(|m| m.as_str().parse::<f64>().ok())
                .unwrap_or(if shape == "roundrect" { 0.25 } else { 0.0 });
            let drill = r
                .drill
                .captures(child)
                .and_then(|c| c.get(1))
                .and_then(|m| m.as_str().parse::<f64>().ok())
                .unwrap_or(0.0);

            let (bx, by) = kicad_local_to_board(fx, fy, cos_r, sin_r, px, py);
            let pa_rad = pad_angle.to_radians();
            let half_x = (pw * 0.5) * pa_rad.cos().abs() + (ph * 0.5) * pa_rad.sin().abs();
            let half_y = (pw * 0.5) * pa_rad.sin().abs() + (ph * 0.5) * pa_rad.cos().abs();
            expand_bounds(&mut min_x, &mut max_x, &mut min_y, &mut max_y, bx - half_x, by - half_y);
            expand_bounds(&mut min_x, &mut max_x, &mut min_y, &mut max_y, bx + half_x, by + half_y);

            let pad_layers: Vec<String> = r
                .pad_layers
                .captures(child)
                .and_then(|c| c.get(1))
                .map(|m| {
                    m.as_str()
                        .split_whitespace()
                        .map(|tok| tok.trim_matches('"').to_string())
                        .filter(|s| !s.is_empty())
                        .collect()
                })
                .unwrap_or_default();

            pads.push(PcbFootprintPad {
                number,
                kind,
                shape,
                x: bx,
                y: by,
                w: pw,
                h: ph,
                angle: pad_angle,
                roundrect_ratio,
                drill,
                layers: pad_layers,
            });
        } else if starts_with_sexpr_tag(child, "fp_line")
            || starts_with_sexpr_tag(child, "fp_rect")
            || starts_with_sexpr_tag(child, "fp_circle")
            || starts_with_sexpr_tag(child, "fp_arc")
            || starts_with_sexpr_tag(child, "fp_poly")
        {
            let prim_layer = r
                .layer
                .captures(child)
                .and_then(|c| c.get(1))
                .map(|m| m.as_str().to_string())
                .unwrap_or_default();
            let is_edge_cuts = prim_layer.eq_ignore_ascii_case("Edge.Cuts");
            if !is_edge_cuts && !is_relevant_outline_layer(&prim_layer) {
                continue;
            }

            if starts_with_sexpr_tag(child, "fp_line") {
                if let (Some((sx, sy)), Some((ex, ey))) = (parse_xy_pair(&r.start, child), parse_xy_pair(&r.end, child)) {
                    let (x1, y1) = kicad_local_to_board(fx, fy, cos_r, sin_r, sx, sy);
                    let (x2, y2) = kicad_local_to_board(fx, fy, cos_r, sin_r, ex, ey);
                    if is_edge_cuts {
                        expand_bounds(&mut fp_edge_min_x, &mut fp_edge_max_x, &mut fp_edge_min_y, &mut fp_edge_max_y, x1, y1);
                        expand_bounds(&mut fp_edge_min_x, &mut fp_edge_max_x, &mut fp_edge_min_y, &mut fp_edge_max_y, x2, y2);
                    } else {
                        expand_bounds(&mut min_x, &mut max_x, &mut min_y, &mut max_y, x1, y1);
                        expand_bounds(&mut min_x, &mut max_x, &mut min_y, &mut max_y, x2, y2);
                        outlines.push(PcbOutlinePrimitive::Line { x1, y1, x2, y2, layer: prim_layer });
                    }
                }
            } else if starts_with_sexpr_tag(child, "fp_rect") {
                if let (Some((sx, sy)), Some((ex, ey))) = (parse_xy_pair(&r.start, child), parse_xy_pair(&r.end, child)) {
                    let corners = [(sx, sy), (ex, sy), (ex, ey), (sx, ey)];
                    let mut pts = Vec::with_capacity(4);
                    for (lx, ly) in corners {
                        let (bx, by) = kicad_local_to_board(fx, fy, cos_r, sin_r, lx, ly);
                        if is_edge_cuts {
                            expand_bounds(&mut fp_edge_min_x, &mut fp_edge_max_x, &mut fp_edge_min_y, &mut fp_edge_max_y, bx, by);
                        } else {
                            expand_bounds(&mut min_x, &mut max_x, &mut min_y, &mut max_y, bx, by);
                            pts.push([bx, by]);
                        }
                    }
                    if !is_edge_cuts {
                        outlines.push(PcbOutlinePrimitive::Poly { pts, layer: prim_layer });
                    }
                }
            } else if starts_with_sexpr_tag(child, "fp_circle") {
                if let (Some((cx, cy)), Some((ex, ey))) = (parse_xy_pair(&r.center, child), parse_xy_pair(&r.end, child)) {
                    let radius = (ex - cx).hypot(ey - cy);
                    let (bx, by) = kicad_local_to_board(fx, fy, cos_r, sin_r, cx, cy);
                    if is_edge_cuts {
                        expand_bounds(&mut fp_edge_min_x, &mut fp_edge_max_x, &mut fp_edge_min_y, &mut fp_edge_max_y, bx - radius, by - radius);
                        expand_bounds(&mut fp_edge_min_x, &mut fp_edge_max_x, &mut fp_edge_min_y, &mut fp_edge_max_y, bx + radius, by + radius);
                    } else {
                        expand_bounds(&mut min_x, &mut max_x, &mut min_y, &mut max_y, bx - radius, by - radius);
                        expand_bounds(&mut min_x, &mut max_x, &mut min_y, &mut max_y, bx + radius, by + radius);
                        outlines.push(PcbOutlinePrimitive::Circle { cx: bx, cy: by, r: radius, layer: prim_layer });
                    }
                }
            } else if starts_with_sexpr_tag(child, "fp_arc") {
                if let (Some((sx, sy)), Some((ex, ey))) = (parse_xy_pair(&r.start, child), parse_xy_pair(&r.end, child)) {
                    let ((lsx, lsy), (lmx, lmy), (lex, ley)) = if let Some((mx, my)) = parse_xy_pair(&r.mid, child) {
                        ((sx, sy), (mx, my), (ex, ey))
                    } else if let Some(ang) = r.angle.captures(child).and_then(|c| c.get(1)).and_then(|m| m.as_str().parse::<f64>().ok()) {
                        legacy_arc_points(sx, sy, ex, ey, ang)
                    } else {
                        continue;
                    };
                    let (x1, y1) = kicad_local_to_board(fx, fy, cos_r, sin_r, lsx, lsy);
                    let (mx, my) = kicad_local_to_board(fx, fy, cos_r, sin_r, lmx, lmy);
                    let (x2, y2) = kicad_local_to_board(fx, fy, cos_r, sin_r, lex, ley);
                    if is_edge_cuts {
                        expand_arc_bounds(&mut fp_edge_min_x, &mut fp_edge_max_x, &mut fp_edge_min_y, &mut fp_edge_max_y, x1, y1, mx, my, x2, y2);
                    } else {
                        expand_arc_bounds(&mut min_x, &mut max_x, &mut min_y, &mut max_y, x1, y1, mx, my, x2, y2);
                        outlines.push(PcbOutlinePrimitive::Arc { x1, y1, mx, my, x2, y2, layer: prim_layer });
                    }
                }
            } else if starts_with_sexpr_tag(child, "fp_poly") {
                let mut pts = Vec::new();
                for cap in r.xy.captures_iter(child) {
                    if let (Some(Ok(lx)), Some(Ok(ly))) = (
                        cap.get(1).map(|m| m.as_str().parse::<f64>()),
                        cap.get(2).map(|m| m.as_str().parse::<f64>()),
                    ) {
                        let (bx, by) = kicad_local_to_board(fx, fy, cos_r, sin_r, lx, ly);
                        if is_edge_cuts {
                            expand_bounds(&mut fp_edge_min_x, &mut fp_edge_max_x, &mut fp_edge_min_y, &mut fp_edge_max_y, bx, by);
                        } else {
                            expand_bounds(&mut min_x, &mut max_x, &mut min_y, &mut max_y, bx, by);
                            pts.push([bx, by]);
                        }
                    }
                }
                if !is_edge_cuts && pts.len() >= 2 {
                    outlines.push(PcbOutlinePrimitive::Poly { pts, layer: prim_layer });
                }
            }
        }
    }

    let (width, height) = if min_x.is_finite() && max_x.is_finite() {
        ((max_x - min_x).max(0.8), (max_y - min_y).max(0.8))
    } else {
        (4.0, 4.0)
    };

    let fp_edge = if fp_edge_min_x.is_finite() && fp_edge_max_x.is_finite() {
        Some((fp_edge_min_x, fp_edge_max_x, fp_edge_min_y, fp_edge_max_y))
    } else {
        None
    };

    Some((
        PcbFootprintMeta {
            reference,
            value,
            side,
            layer,
            x: fx,
            y: fy,
            width,
            height,
            rotation: frot_deg,
            pads,
            outlines,
            courtyard_width: width,
            courtyard_height: height,
            courtyard_offset_x: 0.0,
            courtyard_offset_y: 0.0,
            body_width: width,
            body_height: height,
            body_offset_x: 0.0,
            body_offset_y: 0.0,
            is_edge_flush: false,
            mating_outward_local_deg: None,
            cluster: String::new(),
        },
        fp_edge,
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_rotated_footprint_pads_circles_and_edge_cuts() {
        let pcb = r#"(kicad_pcb (version 20240108)
  (gr_rect (start 100 50) (end 160 90) (layer "Edge.Cuts"))
  (footprint "LED_SMD:LED_Round"
    (layer "B.Cu")
    (at 130 70 90)
    (property "Reference" "D1" (at 0 -2))
    (property "Value" "LED_RED" (at 0 2))
    (fp_circle (center 0 0) (end 1.5 0) (layer "B.CrtYd"))
    (pad "1" smd roundrect (at -1 0 90) (size 1.2 0.8) (roundrect_rratio 0.25))
    (pad "2" thru_hole circle (at 1 0 90) (size 1.0 1.0) (drill 0.6))
  )
)"#;
        let (fps, bounds) = parse_pcb_str(pcb);
        let b = bounds.expect("board bounds parsed");
        assert!((b.min_x - 100.0).abs() < 1e-6);
        assert!((b.max_x - 160.0).abs() < 1e-6);
        assert_eq!(fps.len(), 1);
        let d1 = &fps[0];
        assert_eq!(d1.reference, "D1");
        assert_eq!(d1.side, "bottom");
        assert!((d1.rotation - 90.0).abs() < 1e-6);
        assert_eq!(d1.pads.len(), 2);
        // Rotated +90 CCW in screen Y-down coords: (-1, 0) -> (130, 71), (1, 0) -> (130, 69)
        assert!((d1.pads[0].x - 130.0).abs() < 1e-5);
        assert!((d1.pads[0].y - 71.0).abs() < 1e-5);
        assert_eq!(d1.pads[0].shape, "roundrect");
        assert!((d1.pads[1].drill - 0.6).abs() < 1e-5);
        assert_eq!(d1.outlines.len(), 1);
        match &d1.outlines[0] {
            PcbOutlinePrimitive::Circle { cx, cy, r, layer } => {
                assert!((*cx - 130.0).abs() < 1e-5);
                assert!((*cy - 70.0).abs() < 1e-5);
                assert!((*r - 1.5).abs() < 1e-5);
                assert_eq!(layer, "B.CrtYd");
            }
            _ => panic!("expected circle outline"),
        }
    }

    #[test]
    fn parses_bottom_negative_angle_footprint_matching_svg_coords() {
        let pcb = r#"(kicad_pcb (version 20240108)
  (gr_line (start 141.75 80) (end 158.25 80) (layer "Edge.Cuts"))
  (gr_line (start 158.25 120) (end 141.75 120) (layer "Edge.Cuts"))
  (footprint "footprints:C_1005_C"
    (layer "B.Cu")
    (at 153.55 104.35 -90)
    (property "Reference" "C12" (at 0 -0.9 270))
    (property "Value" "0.1uF" (at 0 0.8 270))
    (fp_line (start 0.625 0.35) (end -0.625 0.35) (layer "B.CrtYd"))
    (pad "1" smd roundrect (at -0.45 0 270) (size 0.4 0.5) (layers "B.Cu" "B.Mask"))
    (pad "2" smd roundrect (at 0.45 0 270) (size 0.4 0.5) (layers "B.Cu" "B.Mask"))
  )
)"#;
        let (fps, bounds) = parse_pcb_str(pcb);
        let b = bounds.expect("board bounds parsed");
        assert!((b.min_x - 141.75).abs() < 1e-6);
        assert!((b.max_y - 120.0).abs() < 1e-6);
        assert_eq!(fps.len(), 1);
        let c12 = &fps[0];
        assert_eq!(c12.reference, "C12");
        assert_eq!(c12.side, "bottom");
        // For -90 deg (frot=-90): (-0.45, 0) -> (153.55, 103.90), (+0.45, 0) -> (153.55, 104.80)
        assert!((c12.pads[0].x - 153.55).abs() < 1e-5);
        assert!((c12.pads[0].y - 103.90).abs() < 1e-5);
        assert!((c12.pads[1].x - 153.55).abs() < 1e-5);
        assert!((c12.pads[1].y - 104.80).abs() < 1e-5);
        // With SVG offset (-140.5, -68.45) these equal (13.05, 35.45) & (13.05, 36.35) in StickHub-B_Cu.svg
        match &c12.outlines[0] {
            PcbOutlinePrimitive::Line { x1, y1, x2, y2, layer } => {
                assert_eq!(layer, "B.CrtYd");
                assert!((*x1 - 153.20).abs() < 1e-5);
                assert!((*y1 - 104.975).abs() < 1e-5);
                assert!((*x2 - 153.20).abs() < 1e-5);
                assert!((*y2 - 103.725).abs() < 1e-5);
            }
            _ => panic!("expected courtyard line"),
        }
    }

    #[test]
    fn parses_multiline_kicad9_edge_cuts_outlines_and_pad_layers() {
        let pcb = "(kicad_pcb\r\n  (version 20241229)\r\n  (gr_line\r\n    (start 2 0)\r\n    (end 60 0)\r\n    (layer \"Edge.Cuts\")\r\n  )\r\n  (gr_arc\r\n    (start 60 0)\r\n    (mid 61.414214 0.585786)\r\n    (end 62 2)\r\n    (layer \"Edge.Cuts\")\r\n  )\r\n  (gr_line\r\n    (start 62 2)\r\n    (end 62 45)\r\n    (layer \"Edge.Cuts\")\r\n  )\r\n  (gr_arc\r\n    (start 62 45)\r\n    (mid 61.414214 46.414214)\r\n    (end 60 47)\r\n    (layer \"Edge.Cuts\")\r\n  )\r\n  (gr_line\r\n    (start 60 47)\r\n    (end 2 47)\r\n    (layer \"Edge.Cuts\")\r\n  )\r\n  (gr_arc\r\n    (start 2 47)\r\n    (mid 0.585786 46.414214)\r\n    (end 0 45)\r\n    (layer \"Edge.Cuts\")\r\n  )\r\n  (gr_line\r\n    (start 0 45)\r\n    (end 0 2)\r\n    (layer \"Edge.Cuts\")\r\n  )\r\n  (gr_arc\r\n    (start 0 2)\r\n    (mid 0.585786 0.585786)\r\n    (end 2 0)\r\n    (layer \"Edge.Cuts\")\r\n  )\r\n  (footprint\r\n    \"RF_Module:ESP32-C3-WROOM-02\"\r\n    (layer\r\n      \"F.Cu\"\r\n    )\r\n    (at\r\n      24 13.1\r\n    )\r\n    (property \"Reference\" \"U3\" (at 0 8.07 0))\r\n    (property \"Value\" \"ESP32-C3-WROOM-02\" (at 0 8 0))\r\n    (fp_line\r\n      (start -9 -13.1)\r\n      (end 9 -13.1)\r\n      (layer \"F.Fab\")\r\n    )\r\n    (fp_line\r\n      (start 9 -13.1)\r\n      (end 9 6.9)\r\n      (layer \"F.Fab\")\r\n    )\r\n    (fp_line\r\n      (start 9 6.9)\r\n      (end -9 6.9)\r\n      (layer \"F.Fab\")\r\n    )\r\n    (fp_line\r\n      (start -9 6.9)\r\n      (end -9 -13.1)\r\n      (layer \"F.Fab\")\r\n    )\r\n    (pad \"19\" smd rect (at 0 0.75) (size 3.6 3.6) (layers \"F.Cu\" \"F.Mask\"))\r\n    (pad \"\" smd rect (at -0.14 -0.9) (size 0.7 0.7) (layers \"F.Paste\"))\r\n  )\r\n)";
        let (fps, bounds) = parse_pcb_str(pcb);
        let b = bounds.expect("edge cuts parsed across CRLF multiline");
        assert!((b.min_x - 0.0).abs() < 1e-6);
        assert!((b.min_y - 0.0).abs() < 1e-6);
        assert!((b.max_x - 62.0).abs() < 1e-6);
        assert!((b.max_y - 47.0).abs() < 1e-6);
        assert_eq!(fps.len(), 1);
        let u3 = &fps[0];
        assert_eq!(u3.outlines.len(), 4);
        assert!((u3.body_width - 18.0).abs() < 1e-3);
        assert!((u3.body_height - 20.0).abs() < 1e-3);
        assert!((u3.body_offset_x - 0.0).abs() < 1e-3);
        assert!((u3.body_offset_y - (-3.1)).abs() < 1e-3);
        assert_eq!(u3.pads[0].layers, vec!["F.Cu", "F.Mask"]);
        assert_eq!(u3.pads[1].layers, vec!["F.Paste"]);
    }
}

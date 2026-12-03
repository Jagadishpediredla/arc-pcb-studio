//! Orthogonal wire geometry, rubber-band pin stretching, segment sliding,
//! and auto-junction insertion for interactive KiCad schematic editing.

use super::sch_ast::{
    fmt_f, insert_schematic_nodes, junction_sexpr, parse_wire_segment, pt_near, pt_on_segment,
    snap_127, wire_sexpr,
};
use super::sym_lib::{as_f64, head_name, list_items, nth_val};
use lexpr::Value;

const WIRE_MATCH_TOL: f64 = 0.12;

pub(super) fn pts_match(a: (f64, f64), b: (f64, f64)) -> bool {
    (a.0 - b.0).abs() <= WIRE_MATCH_TOL && (a.1 - b.1).abs() <= WIRE_MATCH_TOL
}

pub(super) fn seg_matches(s: (f64, f64, f64, f64), t: (f64, f64, f64, f64)) -> bool {
    (pts_match((s.0, s.1), (t.0, t.1)) && pts_match((s.2, s.3), (t.2, t.3)))
        || (pts_match((s.0, s.1), (t.2, t.3)) && pts_match((s.2, s.3), (t.0, t.1)))
}

fn replace_wire_pts(node: &Value, x1: f64, y1: f64, x2: f64, y2: f64) -> Result<Value, String> {
    let items = list_items(node).ok_or("Malformed wire S-expression")?;
    let mut out = Vec::with_capacity(items.len());
    for item in items {
        if head_name(item) == Some("pts") {
            let pts_expr = format!(
                "(pts (xy {} {}) (xy {} {}))",
                fmt_f(x1),
                fmt_f(y1),
                fmt_f(x2),
                fmt_f(y2)
            );
            out.push(lexpr::from_str(&pts_expr).map_err(|e| e.to_string())?);
        } else {
            out.push(item.clone());
        }
    }
    Ok(Value::list(out))
}

fn has_junction_at(nodes: &[Value], pt: (f64, f64)) -> bool {
    nodes.iter().any(|n| {
        if head_name(n) != Some("junction") {
            return false;
        }
        list_items(n)
            .and_then(|items| {
                items.into_iter().find(|c| head_name(c) == Some("at")).and_then(|at| {
                    let x = nth_val(at, 1).and_then(as_f64)?;
                    let y = nth_val(at, 2).and_then(as_f64)?;
                    Some(pt_near((x, y), pt))
                })
            })
            .unwrap_or(false)
    })
}

/// Inserts an orthogonal multi-point wire path, decomposing any diagonal step into
/// horizontal-then-vertical segments and adding KiCad junctions on T-intersections.
pub(super) fn insert_orthogonal_wire_path(
    nodes: &mut Vec<Value>,
    points: &[[f64; 2]],
) -> Result<usize, String> {
    if points.len() < 2 {
        return Err("Wire path requires at least 2 points.".into());
    }
    let existing_wires: Vec<(f64, f64, f64, f64)> =
        nodes.iter().filter_map(parse_wire_segment).collect();

    let mut ortho_pts: Vec<(f64, f64)> = Vec::new();
    for raw in points {
        let pt = (
            ((raw[0] * 100.0).round()) / 100.0,
            ((raw[1] * 100.0).round()) / 100.0,
        );
        if let Some(&prev) = ortho_pts.last() {
            if pt_near(prev, pt) {
                continue;
            }
            if (prev.0 - pt.0).abs() > 0.02 && (prev.1 - pt.1).abs() > 0.02 {
                ortho_pts.push((pt.0, prev.1));
            }
        }
        ortho_pts.push(pt);
    }

    // Compress collinear consecutive segments
    let mut cleaned: Vec<(f64, f64)> = Vec::new();
    for pt in ortho_pts {
        if cleaned.len() >= 2 {
            let p1 = cleaned[cleaned.len() - 2];
            let p2 = cleaned[cleaned.len() - 1];
            let same_x = (p1.0 - p2.0).abs() <= 0.02 && (p2.0 - pt.0).abs() <= 0.02;
            let same_y = (p1.1 - p2.1).abs() <= 0.02 && (p2.1 - pt.1).abs() <= 0.02;
            if same_x || same_y {
                cleaned.pop();
            }
        }
        cleaned.push(pt);
    }

    let mut sexprs: Vec<String> = Vec::new();
    let mut added = 0usize;
    for pair in cleaned.windows(2) {
        let a = pair[0];
        let b = pair[1];
        if pt_near(a, b) {
            continue;
        }
        sexprs.push(wire_sexpr(a.0, a.1, b.0, b.1));
        added += 1;
    }

    if let (Some(&first), Some(&last)) = (cleaned.first(), cleaned.last()) {
        for end_pt in [first, last] {
            let hits_interior = existing_wires.iter().any(|&seg| {
                !pt_near(end_pt, (seg.0, seg.1))
                    && !pt_near(end_pt, (seg.2, seg.3))
                    && pt_on_segment(end_pt, seg)
            });
            if hits_interior && !has_junction_at(nodes, end_pt) {
                sexprs.push(junction_sexpr(end_pt.0, end_pt.1));
            }
        }
    }

    if !sexprs.is_empty() {
        insert_schematic_nodes(nodes, &sexprs)?;
    }
    Ok(added)
}

/// Stretches ("rubber-bands") wire endpoints attached to `old_pins` so they stay
/// connected to `new_pins` with clean 90-degree orthogonal geometry.
pub(super) fn apply_rubber_band_wires(
    nodes: &mut Vec<Value>,
    old_pins: &[(f64, f64)],
    new_pins: &[(f64, f64)],
) -> Result<usize, String> {
    if old_pins.len() != new_pins.len() || old_pins.is_empty() {
        return Ok(0);
    }
    let mut extra_wires: Vec<String> = Vec::new();
    let mut touched = 0usize;

    for node in nodes.iter_mut() {
        let Some((x1, y1, x2, y2)) = parse_wire_segment(node) else {
            continue;
        };
        let mut p1 = (x1, y1);
        let mut p2 = (x2, y2);
        let mut m1 = false;
        let mut m2 = false;

        for (old_p, new_p) in old_pins.iter().zip(new_pins.iter()) {
            if !m1 && pts_match(p1, *old_p) {
                p1 = *new_p;
                m1 = true;
            }
            if !m2 && pts_match(p2, *old_p) {
                p2 = *new_p;
                m2 = true;
            }
        }
        if !m1 && !m2 {
            continue;
        }
        touched += 1;

        let is_diag = (p1.0 - p2.0).abs() > 0.02 && (p1.1 - p2.1).abs() > 0.02;
        if !is_diag || (m1 && m2) {
            *node = replace_wire_pts(node, p1.0, p1.1, p2.0, p2.1)?;
        } else if m1 {
            // Keep p2 anchored; bend orthogonally through (p1.0, p2.1)
            let elbow = (p1.0, p2.1);
            *node = replace_wire_pts(node, elbow.0, elbow.1, p2.0, p2.1)?;
            if !pt_near(p1, elbow) {
                extra_wires.push(wire_sexpr(p1.0, p1.1, elbow.0, elbow.1));
            }
        } else {
            // Keep p1 anchored; bend orthogonally through (p2.0, p1.1)
            let elbow = (p2.0, p1.1);
            *node = replace_wire_pts(node, p1.0, p1.1, elbow.0, elbow.1)?;
            if !pt_near(elbow, p2) {
                extra_wires.push(wire_sexpr(elbow.0, elbow.1, p2.0, p2.1));
            }
        }
    }

    // Remove any degenerate zero-length wire segments created when an elbow collapses
    nodes.retain(|n| {
        if let Some((x1, y1, x2, y2)) = parse_wire_segment(n) {
            !pt_near((x1, y1), (x2, y2))
        } else {
            true
        }
    });

    if !extra_wires.is_empty() {
        insert_schematic_nodes(nodes, &extra_wires)?;
    }
    Ok(touched)
}

pub(super) fn move_wire_endpoint_in_ast(
    nodes: &mut [Value],
    target: (f64, f64, f64, f64),
    endpoint_index: u8,
    new_x: f64,
    new_y: f64,
) -> Result<bool, String> {
    let nx = ((new_x * 100.0).round()) / 100.0;
    let ny = ((new_y * 100.0).round()) / 100.0;
    for node in nodes.iter_mut() {
        let Some(seg) = parse_wire_segment(node) else {
            continue;
        };
        if !seg_matches(seg, target) {
            continue;
        }
        let forward = pts_match((seg.0, seg.1), (target.0, target.1));
        let edit_first = (endpoint_index == 0 && forward) || (endpoint_index != 0 && !forward);
        let (x1, y1, x2, y2) = if edit_first {
            (nx, ny, seg.2, seg.3)
        } else {
            (seg.0, seg.1, nx, ny)
        };
        *node = replace_wire_pts(node, x1, y1, x2, y2)?;
        return Ok(true);
    }
    Ok(false)
}

/// Slides an orthogonal wire segment perpendicular to its axis and stretches
/// any connected wire endpoints sharing its two original vertices.
pub(super) fn slide_wire_segment_in_ast(
    nodes: &mut [Value],
    target: (f64, f64, f64, f64),
    delta_x: f64,
    delta_y: f64,
) -> Result<usize, String> {
    let is_horiz = (target.1 - target.3).abs() <= (target.0 - target.2).abs();
    let dx = if is_horiz { 0.0 } else { snap_127(delta_x) };
    let dy = if is_horiz { snap_127(delta_y) } else { 0.0 };
    if dx.abs() < 1e-4 && dy.abs() < 1e-4 {
        return Ok(0);
    }
    let old_a = (target.0, target.1);
    let old_b = (target.2, target.3);
    let new_a = (((old_a.0 + dx) * 100.0).round() / 100.0, ((old_a.1 + dy) * 100.0).round() / 100.0);
    let new_b = (((old_b.0 + dx) * 100.0).round() / 100.0, ((old_b.1 + dy) * 100.0).round() / 100.0);

    let mut updated = 0usize;
    for node in nodes.iter_mut() {
        let Some(seg) = parse_wire_segment(node) else {
            continue;
        };
        if seg_matches(seg, target) {
            let forward = pts_match((seg.0, seg.1), old_a);
            let (p1, p2) = if forward { (new_a, new_b) } else { (new_b, new_a) };
            *node = replace_wire_pts(node, p1.0, p1.1, p2.0, p2.1)?;
            updated += 1;
            continue;
        }
        let mut p1 = (seg.0, seg.1);
        let mut p2 = (seg.2, seg.3);
        let mut changed = false;
        if pts_match(p1, old_a) {
            p1 = new_a;
            changed = true;
        } else if pts_match(p1, old_b) {
            p1 = new_b;
            changed = true;
        }
        if pts_match(p2, old_a) {
            p2 = new_a;
            changed = true;
        } else if pts_match(p2, old_b) {
            p2 = new_b;
            changed = true;
        }
        if changed {
            *node = replace_wire_pts(node, p1.0, p1.1, p2.0, p2.1)?;
            updated += 1;
        }
    }
    Ok(updated)
}

pub(super) fn delete_wire_segment_in_ast(
    nodes: &mut Vec<Value>,
    target: (f64, f64, f64, f64),
) -> usize {
    let before = nodes.len();
    nodes.retain(|node| {
        if let Some(seg) = parse_wire_segment(node) {
            !seg_matches(seg, target)
        } else {
            true
        }
    });
    before.saturating_sub(nodes.len())
}

/// Moves a shared wire vertex/corner `(old_x, old_y)` to `(new_x, new_y)` across all
/// wire segments meeting at that vertex (and updates any junction at that vertex).
pub(super) fn move_wire_vertex_in_ast(
    nodes: &mut [Value],
    old_x: f64,
    old_y: f64,
    new_x: f64,
    new_y: f64,
) -> Result<usize, String> {
    let nx = ((new_x * 100.0).round()) / 100.0;
    let ny = ((new_y * 100.0).round()) / 100.0;
    let target_pt = (old_x, old_y);
    let mut moved = 0usize;

    for node in nodes.iter_mut() {
        if let Some((x1, y1, x2, y2)) = parse_wire_segment(node) {
            let m1 = pts_match((x1, y1), target_pt);
            let m2 = pts_match((x2, y2), target_pt);
            if m1 || m2 {
                let p1 = if m1 { (nx, ny) } else { (x1, y1) };
                let p2 = if m2 { (nx, ny) } else { (x2, y2) };
                *node = replace_wire_pts(node, p1.0, p1.1, p2.0, p2.1)?;
                moved += 1;
            }
        } else if head_name(node) == Some("junction") {
            let Some(items) = list_items(node) else { continue };
            let hits = items.iter().any(|c| {
                head_name(c) == Some("at")
                    && nth_val(c, 1)
                        .and_then(as_f64)
                        .zip(nth_val(c, 2).and_then(as_f64))
                        .is_some_and(|p| pts_match(p, target_pt))
            });
            if hits {
                let mut out = Vec::with_capacity(items.len());
                for c in items {
                    if head_name(c) == Some("at") {
                        out.push(
                            lexpr::from_str(&format!("(at {} {})", fmt_f(nx), fmt_f(ny)))
                                .map_err(|e| e.to_string())?,
                        );
                    } else {
                        out.push(c.clone());
                    }
                }
                *node = Value::list(out);
            }
        }
    }
    Ok(moved)
}

//! Rigid block centering, symmetric frame containment, and post-build
//! zero-overlap wire & boundary verification for schematic functional blocks.

use super::sch_ast::{block_content_bounds, fmt_f, parse_wire_segment, snap_127};
use super::sch_block_geometry::{BLOCK_HEADER_MARGIN_MM, BLOCK_SIDE_MARGIN_MM};
use super::sch_block_grid::{ceil_grid, floor_grid, snap_grid};
use super::sch_label_fields::{find_child, get_prop_str, parse_at_xy_ang};
use super::sch_layout::shift_symbol;
use super::sym_lib::{arg_str, as_f64, head_name, nth_val};
use lexpr::Value;
use std::collections::BTreeSet;

fn shift_node_xy(node: &Value, dx: f64, dy: f64) -> Value {
    let shift_pair = |child: &Value, tag: &str| -> Value {
        let Some(x) = nth_val(child, 1).and_then(as_f64) else {
            return child.clone();
        };
        let Some(y) = nth_val(child, 2).and_then(as_f64) else {
            return child.clone();
        };
        if let Some(ang) = nth_val(child, 3).and_then(as_f64) {
            lexpr::from_str(&format!(
                "({tag} {} {} {})",
                fmt_f(x + dx),
                fmt_f(y + dy),
                fmt_f(ang)
            ))
            .unwrap_or_else(|_| child.clone())
        } else {
            lexpr::from_str(&format!("({tag} {} {})", fmt_f(x + dx), fmt_f(y + dy)))
                .unwrap_or_else(|_| child.clone())
        }
    };
    match head_name(node) {
        Some("wire") => {
            let fields: Vec<Value> = node
                .list_iter()
                .into_iter()
                .flatten()
                .map(|child| {
                    if head_name(child) == Some("pts") {
                        let pts: Vec<Value> = child
                            .list_iter()
                            .into_iter()
                            .flatten()
                            .enumerate()
                            .map(|(idx, pt)| {
                                if idx == 0 {
                                    pt.clone()
                                } else {
                                    shift_pair(pt, "xy")
                                }
                            })
                            .collect();
                        Value::list(pts)
                    } else {
                        child.clone()
                    }
                })
                .collect();
            Value::list(fields)
        }
        Some(
            "symbol" | "label" | "global_label" | "hierarchical_label" | "junction" | "no_connect",
        ) => shift_symbol(node, dx, dy),
        _ => node.clone(),
    }
}

pub(super) fn update_rect_and_heading(
    top_items: &mut [Value],
    old_bounds: [f64; 4],
    new_bounds: [f64; 4],
    title: &str,
) {
    let [ox1, oy1, ox2, oy2] = old_bounds;
    let [nx1, ny1, nx2, ny2] = new_bounds;
    for node in top_items.iter_mut() {
        match head_name(node) {
            Some("rectangle") => {
                let st = find_child(node, "start").and_then(|s| {
                    Some((nth_val(s, 1).and_then(as_f64)?, nth_val(s, 2).and_then(as_f64)?))
                });
                let en = find_child(node, "end").and_then(|e| {
                    Some((nth_val(e, 1).and_then(as_f64)?, nth_val(e, 2).and_then(as_f64)?))
                });
                if let (Some((sx, sy)), Some((ex, ey))) = (st, en) {
                    if (sx - ox1).abs() < 0.05
                        && (sy - oy1).abs() < 0.05
                        && (ex - ox2).abs() < 0.05
                        && (ey - oy2).abs() < 0.05
                    {
                        let fields: Vec<Value> = node
                            .list_iter()
                            .into_iter()
                            .flatten()
                            .map(|c| match head_name(c) {
                                Some("start") => lexpr::from_str(&format!(
                                    "(start {} {})",
                                    fmt_f(nx1),
                                    fmt_f(ny1)
                                ))
                                .unwrap_or_else(|_| c.clone()),
                                Some("end") => lexpr::from_str(&format!(
                                    "(end {} {})",
                                    fmt_f(nx2),
                                    fmt_f(ny2)
                                ))
                                .unwrap_or_else(|_| c.clone()),
                                _ => c.clone(),
                            })
                            .collect();
                        *node = Value::list(fields);
                    }
                }
            }
            Some("text") => {
                if let Some((tx, ty, _)) = parse_at_xy_ang(node) {
                    let is_heading = (tx - snap_127(ox1 + 3.81)).abs() < 0.05
                        && (ty - snap_127(oy1 + 5.08)).abs() < 0.05
                        && arg_str(node, 1).is_some_and(|t| {
                            t.split_whitespace().collect::<Vec<_>>().join(" ") == title
                        });
                    if is_heading {
                        *node = shift_symbol(node, nx1 - ox1, ny1 - oy1);
                    }
                }
            }
            _ => {}
        }
    }
}

/// Centers the newly assembled circuit (symbols + pins + Ref/Value text + wires + labels)
/// symmetrically on the `2.54 mm` grid inside the block frame and verifies containment.
/// For standalone auto-drawn frames (`auto_draw_box == true`), symmetrically expands the
/// frame around the centered circuit if needed so nothing ever escapes the block.
pub(super) fn center_and_contain_block(
    top_items: &mut [Value],
    bounds: [f64; 4],
    new_refs: &BTreeSet<&str>,
    title: &str,
    auto_draw_box: bool,
    note_count: usize,
    preserve_layout: bool,
) -> Result<[f64; 4], String> {
    let [bx1, by1, mut bx2, mut by2] = bounds;
    let item_refs: Vec<&Value> = top_items.iter().collect();
    let Some([cx0, cy0, cx1, cy1]) = block_content_bounds(&item_refs, bounds)? else {
        return Ok(bounds);
    };

    let footer_margin = if note_count == 0 {
        BLOCK_SIDE_MARGIN_MM
    } else {
        7.62 + note_count as f64 * 2.54
    };

    if auto_draw_box {
        let needed_w = ceil_grid((cx1 - cx0) + BLOCK_SIDE_MARGIN_MM * 2.0);
        let needed_h = ceil_grid((cy1 - cy0) + BLOCK_HEADER_MARGIN_MM + footer_margin);
        // Always allow expanding when new content overflows, but NEVER shrink an existing preserved block
        // when components are removed so the overall sheet layout and look stay stable.
        if needed_w > bx2 - bx1 + 0.01 {
            bx2 = snap_grid(bx1 + needed_w);
        } else if !preserve_layout && (bx2 - bx1) - needed_w > 25.4 {
            let min_w = 63.5; // Ensure minimum aesthetic frame width for title
            bx2 = snap_grid(bx1 + needed_w.max(min_w));
        }
        if needed_h > by2 - by1 + 0.01 {
            by2 = snap_grid(by1 + needed_h);
        } else if !preserve_layout && (by2 - by1) - needed_h > 20.32 {
            let min_h = 38.1;
            by2 = snap_grid(by1 + needed_h.max(min_h));
        }
        if (bx2 - bounds[2]).abs() > 0.01 || (by2 - bounds[3]).abs() > 0.01 {
            update_rect_and_heading(top_items, bounds, [bx1, by1, bx2, by2], title);
        }
    }

    let u_x1 = bx1 + BLOCK_SIDE_MARGIN_MM;
    let u_x2 = bx2 - BLOCK_SIDE_MARGIN_MM;
    let u_y1 = by1 + BLOCK_HEADER_MARGIN_MM;
    let u_y2 = by2 - footer_margin;

    // On incremental updates (`preserve_layout`), keep untouched components locked at their exact
    // coordinates (`dx = 0, dy = 0`) unless content literally overflows outside the usable margins.
    let mut dx = if preserve_layout {
        0.0
    } else {
        snap_grid((u_x1 + u_x2) * 0.5 - (cx0 + cx1) * 0.5)
    };
    let mut dy = if preserve_layout {
        0.0
    } else {
        snap_grid((u_y1 + u_y2) * 0.5 - (cy0 + cy1) * 0.5)
    };

    dx = constrain_content_shift(dx, cx0, cx1, u_x1, u_x2).unwrap_or(dx);
    dy = constrain_content_shift(dy, cy0, cy1, u_y1, u_y2).unwrap_or(dy);

    if dx.abs() < 0.01 && dy.abs() < 0.01 {
        return Ok([bx1, by1, bx2, by2]);
    }

    let orig_bx2 = bx2.max(bounds[2]);
    let orig_by2 = by2.max(bounds[3]);
    let inside_orig = |x: f64, y: f64| -> bool {
        x > bx1 + 0.01 && x < orig_bx2 - 0.01 && y > by1 + 0.01 && y < orig_by2 - 0.01
    };

    for node in top_items.iter_mut() {
        let should_shift = match head_name(node) {
            Some("symbol") => {
                let ref_des = get_prop_str(node, "Reference").unwrap_or_default();
                let is_pwr = ref_des.starts_with('#');
                let in_box = parse_at_xy_ang(node).is_some_and(|(x, y, _)| inside_orig(x, y));
                in_box && (is_pwr || new_refs.contains(ref_des.as_str()))
            }
            Some("wire") => parse_wire_segment(node)
                .is_some_and(|(x1, y1, x2, y2)| inside_orig(x1, y1) && inside_orig(x2, y2)),
            Some("label" | "global_label" | "hierarchical_label" | "junction" | "no_connect") => {
                parse_at_xy_ang(node).is_some_and(|(x, y, _)| inside_orig(x, y))
            }
            _ => false,
        };
        if should_shift {
            *node = shift_node_xy(node, dx, dy);
        }
    }
    Ok([bx1, by1, bx2, by2])
}

pub(super) fn constrain_content_shift(
    offset: f64, content_min: f64, content_max: f64, frame_min: f64, frame_max: f64,
) -> Option<f64> {
    let min = ceil_grid(frame_min - content_min);
    let max = floor_grid(frame_max - content_max);
    (min <= max).then(|| offset.clamp(min, max))
}

/// Checks whether two orthogonal wire segments share a positive-length collinear overlap.
pub(super) fn wires_collinear_overlap(
    a: (f64, f64, f64, f64),
    b: (f64, f64, f64, f64),
) -> bool {
    let a_horiz = (a.1 - a.3).abs() < 0.02;
    let b_horiz = (b.1 - b.3).abs() < 0.02;
    let a_vert = (a.0 - a.2).abs() < 0.02;
    let b_vert = (b.0 - b.2).abs() < 0.02;
    if a_horiz && b_horiz && (a.1 - b.1).abs() < 0.02 {
        let lo = a.0.min(a.2).max(b.0.min(b.2));
        let hi = a.0.max(a.2).min(b.0.max(b.2));
        return hi - lo > 0.05;
    }
    if a_vert && b_vert && (a.0 - b.0).abs() < 0.02 {
        let lo = a.1.min(a.3).max(b.1.min(b.3));
        let hi = a.1.max(a.3).min(b.1.max(b.3));
        return hi - lo > 0.05;
    }
    false
}

/// Drops exact duplicate edges within the generated block.
pub(super) fn remove_duplicate_block_wires(top_items: &mut Vec<Value>, bounds: [f64; 4]) {
    let [left, top, right, bottom] = bounds;
    let inside = |x: f64, y: f64| x >= left - 0.01 && x <= right + 0.01
        && y >= top - 0.01 && y <= bottom + 0.01;
    let mut seen = BTreeSet::new();
    top_items.retain(|node| {
        if head_name(node) != Some("wire") { return true; }
        let Some((x1, y1, x2, y2)) = parse_wire_segment(node) else { return true; };
        if !inside(x1, y1) || !inside(x2, y2) {
            return true;
        }
        let start = super::net_types::quant_key(x1, y1);
        let end = super::net_types::quant_key(x2, y2);
        seen.insert((start.min(end), start.max(end)))
    });
}

/// Rejects partially overlapping edges and checks block containment.
pub(super) fn verify_block_geometry(
    top_items: &[Value],
    bounds: [f64; 4],
    title: &str,
) -> Result<Vec<String>, String> {
    let [bx1, by1, bx2, by2] = bounds;
    let mut warnings = Vec::new();
    let inside = |x: f64, y: f64| {
        x >= bx1 - 0.01 && x <= bx2 + 0.01 && y >= by1 - 0.01 && y <= by2 + 0.01
    };

    let mut block_wires: Vec<(f64, f64, f64, f64)> = Vec::new();
    for node in top_items {
        if head_name(node) == Some("wire") {
            if let Some(seg) = parse_wire_segment(node) {
                if inside(seg.0, seg.1) && inside(seg.2, seg.3) {
                    block_wires.push(seg);
                }
            }
        }
    }
    for i in 0..block_wires.len() {
        for j in (i + 1)..block_wires.len() {
            if wires_collinear_overlap(block_wires[i], block_wires[j]) {
                return Err(format!(
                    "Collinear overlapping wires detected inside block '{}': {:?} and {:?}. No changes saved.",
                    title, block_wires[i], block_wires[j]
                ));
            }
        }
    }

    let item_refs: Vec<&Value> = top_items.iter().collect();
    if let Ok(Some([cx0, cy0, cx1, cy1])) = block_content_bounds(&item_refs, bounds) {
        if cx0 < bx1 + 1.27 || cx1 > bx2 - 1.27 || cy0 < by1 + 7.62 || cy1 > by2 - 1.27 {
            warnings.push(format!(
                "Block '{}' content is very close to frame edge; consider expanding the block width/height.",
                title
            ));
        }
    }
    Ok(warnings)
}

/// Verifies every placed component pin in the in-memory draft schematic matches its expected net.
pub(super) fn verify_draft_pin_parity(
    sch_path: &std::path::Path,
    top_items: &[Value],
    expected_pins: &[(&str, &str, &str)],
    resolved_title: &str,
) -> Result<(), String> {
    let draft = super::sch_ast::schematic_ast_from_items(&top_items.iter().collect::<Vec<_>>())?;
    let graph = super::net_types::SchematicNetGraph::from_schematic_with_draft(sch_path, Some(draft))?;
    for &(reference, pin, expected) in expected_pins {
        let net = graph
            .pin_to_net
            .get(&(reference.to_ascii_uppercase(), pin.to_string()))
            .and_then(|index| graph.nets.get(*index))
            .ok_or_else(|| format!("Draft has no connectivity for {}.{}.", reference, pin))?;
        let matches = if expected.eq_ignore_ascii_case("NC") {
            net.pins.len() == 1 && net.pins[0].no_connect && net.wires.is_empty() && net.labels.is_empty()
        } else {
            net.name.trim_start_matches('/') == expected.trim_start_matches('/')
        };
        if !matches {
            return Err(format!(
                "Block '{}' connects {}.{} to '{}' instead of '{}'. No changes saved.",
                resolved_title, reference, pin, net.name, expected
            ));
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_collinear_wire_overlap_but_allows_crossing() {
        assert!(wires_collinear_overlap(
            (10.0, 20.0, 30.0, 20.0),
            (20.0, 20.0, 40.0, 20.0)
        ));
        assert!(!wires_collinear_overlap(
            (10.0, 20.0, 30.0, 20.0),
            (20.0, 10.0, 20.0, 30.0)
        ));
        assert!(!wires_collinear_overlap(
            (10.0, 20.0, 20.0, 20.0),
            (20.0, 20.0, 30.0, 20.0)
        ));
    }
}

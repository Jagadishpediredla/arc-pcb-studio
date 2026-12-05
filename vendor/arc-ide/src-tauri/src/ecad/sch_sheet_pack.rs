//! Content-tight frame fitting and top-left architectural grid sheet packer for
//! built functional blocks (preserves 100% net connectivity and Title-Block keep-out).

use super::sch_ast::{fmt_f, parse_wire_segment, publish_schematic_ast, snap_127, text_sexpr};
use super::sch_block_contain::constrain_content_shift;
use super::sch_block_engine::BlockBuildResult;
use super::sch_block_grid::snap_grid;
use super::sch_label_fields::get_prop_str;
use super::sch_layout::{annotation, shift_symbol, union};
use super::sch_sheet_planner::{heading_key, paper_size_mm, wrap_block_heading};
use super::sym_lib::{arg_str, as_f64, head_name, list_items, nth_val};
use lexpr::Value;
use std::fs;
use std::path::Path;

struct FrameMeta {
    frame_index: usize,
    heading_index: usize,
    note_indices: Vec<usize>,
    content: Option<[f64; 4]>,
    footer: f64,
}

fn floor_127(v: f64) -> f64 {
    (v / 1.27).floor() * 1.27
}

fn point_of(node: &Value, tag: &str) -> Option<(f64, f64)> {
    let field = list_items(node)?
        .into_iter()
        .find(|child| head_name(child) == Some(tag))?;
    Some((
        nth_val(field, 1).and_then(as_f64)?,
        nth_val(field, 2).and_then(as_f64)?,
    ))
}

fn set_node_points(node: &Value, replacements: &[(&str, f64, f64)]) -> Result<Value, String> {
    let mut fields: Vec<_> = node
        .list_iter()
        .ok_or("Invalid frame entry.")?
        .cloned()
        .collect();
    for field in &mut fields {
        if let Some(&(tag, x, y)) = replacements
            .iter()
            .find(|entry| head_name(field) == Some(entry.0))
        {
            let angle = if tag == "at" { " 0" } else { "" };
            *field = lexpr::from_str(&format!("({tag} {} {}{angle})", fmt_f(x), fmt_f(y)))
                .map_err(|error| error.to_string())?;
        }
    }
    Ok(Value::list(fields))
}

#[derive(Clone)]
struct PackCandidate {
    rows: Vec<Vec<usize>>,
    margin_x: f64,
    margin_y: f64,
    gap: f64,
    right_limit: f64,
    bottom_limit: f64,
    title_keepout_x: f64,
    title_keepout_y: f64,
}

fn validate_rows(
    rows: &[Vec<usize>],
    sizes: &[(f64, f64)],
    margin_x: f64,
    margin_y: f64,
    gap: f64,
    right_limit: f64,
    bottom_limit: f64,
    title_keepout_x: f64,
    title_keepout_y: f64,
) -> bool {
    let mut y = margin_y;
    for row in rows {
        if row.is_empty() {
            return false;
        }
        let row_h = snap_127(row.iter().map(|&i| sizes[i].1).fold(0.0_f64, f64::max));
        if y + row_h > bottom_limit + 0.05 {
            return false;
        }
        let row_limit_x = if y + row_h > title_keepout_y + 0.05 {
            title_keepout_x.min(right_limit)
        } else {
            right_limit
        };
        let used_w: f64 = row.iter().map(|&i| sizes[i].0).sum::<f64>()
            + gap * (row.len().saturating_sub(1) as f64);
        if margin_x + used_w > row_limit_x + 0.05 {
            return false;
        }
        y = snap_127(y + row_h + gap);
    }
    true
}

/// Top-left chain-fill packer: starts at top-left, packs blocks left-to-right across
/// the full usable row width, wraps down when the row chain is full, and leaves any
/// unused canvas space cleanly at the bottom (respecting the bottom-right Title Block).
fn top_left_chain_rows(
    order: &[usize],
    sizes: &[(f64, f64)],
    margin_x: f64,
    margin_y: f64,
    gap: f64,
    right_limit: f64,
    bottom_limit: f64,
    title_keepout_x: f64,
    title_keepout_y: f64,
) -> Option<Vec<Vec<usize>>> {
    let mut rows: Vec<Vec<usize>> = Vec::new();
    let mut cur_row: Vec<usize> = Vec::new();
    let mut cur_x = margin_x;
    let mut cur_y = margin_y;

    for &i in order {
        let (w, h) = sizes[i];
        let next_row_h = snap_127(
            cur_row
                .iter()
                .map(|&j| sizes[j].1)
                .fold(h, f64::max),
        );
        let row_limit_x = if cur_y + next_row_h > title_keepout_y + 0.05 {
            title_keepout_x.min(right_limit)
        } else {
            right_limit
        };
        if !cur_row.is_empty() && cur_x + w > row_limit_x + 0.05 {
            let prev_row_h = snap_127(
                cur_row
                    .iter()
                    .map(|&j| sizes[j].1)
                    .fold(0.0_f64, f64::max),
            );
            rows.push(std::mem::take(&mut cur_row));
            cur_x = margin_x;
            cur_y = snap_127(cur_y + prev_row_h + gap);
        }
        cur_row.push(i);
        cur_x = snap_127(cur_x + w + gap);
    }
    if !cur_row.is_empty() {
        rows.push(cur_row);
    }
    if validate_rows(
        &rows,
        sizes,
        margin_x,
        margin_y,
        gap,
        right_limit,
        bottom_limit,
        title_keepout_x,
        title_keepout_y,
    ) {
        Some(rows)
    } else {
        None
    }
}

/// Ordered full-width DP row breaker used as a fallback when greedy top-left chain-fill
/// collides with the Title Block or bottom border (e.g. a tall block sitting over the Title Block).
fn dp_balanced_rows(
    order: &[usize],
    sizes: &[(f64, f64)],
    margin_x: f64,
    margin_y: f64,
    gap: f64,
    right_limit: f64,
    bottom_limit: f64,
    title_keepout_x: f64,
    title_keepout_y: f64,
) -> Option<Vec<Vec<usize>>> {
    let full_w = right_limit - margin_x;
    let keepout_w = (title_keepout_x - margin_x).max(0.0);
    let widest = sizes.iter().map(|&(w, _)| w).fold(0.0_f64, f64::max);
    let n = order.len();
    let mut best: Option<Vec<Vec<usize>>> = None;
    let mut best_score = f64::INFINITY;

    for raw_limit in [full_w, (full_w * 0.90).max(widest), (full_w * 0.78).max(widest), keepout_w.max(widest)] {
        let limit = full_w.min(raw_limit);
        let mut costs = vec![f64::INFINITY; n + 1];
        let mut breaks = vec![0usize; n];
        costs[n] = 0.0;
        for start in (0..n).rev() {
            let (mut used, mut row_h, mut content) = (0.0, 0.0_f64, 0.0);
            for end in start..n {
                let (w, h) = sizes[order[end]];
                used += w + if end == start { 0.0 } else { gap };
                if used > limit + 0.05 {
                    break;
                }
                row_h = row_h.max(h);
                content += w * h;
                let slack = (limit - used).max(0.0);
                let score = used * row_h - content + slack * row_h * 0.35 + gap * limit + costs[end + 1];
                if score < costs[start] {
                    costs[start] = score;
                    breaks[start] = end + 1;
                }
            }
        }
        if !costs[0].is_finite() {
            continue;
        }
        let mut rows = Vec::new();
        let mut start = 0;
        while start < n {
            let end = breaks[start];
            rows.push(order[start..end].to_vec());
            start = end;
        }
        if validate_rows(
            &rows,
            sizes,
            margin_x,
            margin_y,
            gap,
            right_limit,
            bottom_limit,
            title_keepout_x,
            title_keepout_y,
        ) {
            let total_h: f64 = rows
                .iter()
                .map(|r| r.iter().map(|&i| sizes[i].1).fold(0.0_f64, f64::max))
                .sum::<f64>()
                + gap * rows.len().saturating_sub(1) as f64;
            let wasted_w: f64 = rows
                .iter()
                .map(|r| {
                    let rw = r.iter().map(|&i| sizes[i].0).sum::<f64>()
                        + gap * r.len().saturating_sub(1) as f64;
                    (full_w - rw).max(0.0)
                })
                .sum();
            let score = total_h * 10.0 + wasted_w;
            if score < best_score {
                best_score = score;
                best = Some(rows);
            }
        }
    }
    best
}

pub(super) fn fit_built_frames(
    path: &Path,
    blocks: &mut [BlockBuildResult],
) -> Result<(), String> {
    fit_built_frames_impl(path, blocks, true, true, true)
}

fn fit_built_frames_impl(
    path: &Path,
    blocks: &mut [BlockBuildResult],
    allow_growth: bool,
    repack: bool,
    pad_rows: bool,
) -> Result<(), String> {
    let source = fs::read_to_string(path).map_err(|error| error.to_string())?;
    let tree = lexpr::from_str(&source).map_err(|error| error.to_string())?;
    let mut nodes: Vec<_> = tree
        .list_iter()
        .ok_or("Invalid schematic root.")?
        .cloned()
        .collect();
    let initial_bounds: Vec<_> = blocks.iter().map(|block| block.bounds_mm).collect();
    let mut expanded = false;
    let mut frame_meta: Vec<Option<FrameMeta>> = (0..blocks.len()).map(|_| None).collect();

    for (bi, block) in blocks.iter_mut().enumerate() {
        let [left, top, right, bottom] = block.bounds_mm;
        let items: Vec<_> = nodes.iter().collect();
        let Some([x0, y0, x1, y1]) = super::sch_ast::block_content_bounds(&items, block.bounds_mm)?
        else {
            continue;
        };
        let matches = |found: Option<(f64, f64)>, x: f64, y: f64| {
            found.is_some_and(|(fx, fy)| (fx - x).abs() < 0.05 && (fy - y).abs() < 0.05)
        };
        let Some(frame) = nodes.iter().position(|node| {
            head_name(node) == Some("rectangle")
                && matches(point_of(node, "start"), left, top)
                && matches(point_of(node, "end"), right, bottom)
        }) else {
            continue;
        };
        let heading = nodes
            .iter()
            .position(|node| {
                head_name(node) == Some("text")
                    && arg_str(node, 1).is_some_and(|text| heading_key(text) == block.block_title)
                    && matches(point_of(node, "at"), snap_127(left + 3.81), snap_127(top + 5.08))
            })
            .or_else(|| {
                nodes.iter().position(|node| {
                    head_name(node) == Some("text")
                        && arg_str(node, 1).is_some_and(|text| heading_key(text) == block.block_title)
                        && point_of(node, "at").is_some_and(|(x, y)| {
                            x >= left - 0.1
                                && x <= right + 0.1
                                && y >= top - 0.1
                                && y <= top + 14.0
                        })
                })
            });
        let Some(heading) = heading else {
            continue;
        };
        let mut notes_with_y: Vec<(usize, f64)> = nodes
            .iter()
            .enumerate()
            .filter_map(|(i, node)| {
                if i == heading || head_name(node) != Some("text") {
                    return None;
                }
                let (x, y) = point_of(node, "at")?;
                ((x - snap_127(left + 3.81)).abs() < 1.3
                    && y >= bottom - 12.7
                    && y <= bottom + 0.1)
                    .then_some((i, y))
            })
            .collect();
        notes_with_y.sort_by(|a, b| b.1.total_cmp(&a.1));
        let notes: Vec<usize> = notes_with_y.into_iter().map(|(i, _)| i).collect();

        let mut annotations = nodes
            .iter()
            .enumerate()
            .filter_map(|(i, node)| {
                if i == heading || notes.contains(&i) || head_name(node) != Some("text") {
                    return None;
                }
                let (x, y) = point_of(node, "at")?;
                (x > left && x < right && y > top && y < bottom)
                    .then(|| annotation(node))
                    .flatten()
            })
            .peekable();
        let can_center = annotations.peek().is_none();
        let extent = annotations.fold((x0, y0, x1, y1), union);
        let text_width = notes
            .iter()
            .copied()
            .filter_map(|i| annotation(&nodes[i]))
            .map(|bounds| bounds.2 - bounds.0)
            .fold(0.0, f64::max);
        let floor = |c: f64| (c / 2.54).floor() * 2.54;
        let ceil = |c: f64| (c / 2.54).ceil() * 2.54;
        let center_x = (extent.0 + extent.2) * 0.5;
        let grow_width = allow_growth && (extent.0 < left + 2.54 || extent.2 > right - 2.54);
        let needed_width = ceil((extent.2 - extent.0 + 10.16).max(text_width + 8.89).max(38.1));
        let frame_width = if grow_width {
            needed_width
        } else {
            needed_width.min(right - left)
        };
        let desired_left = floor(center_x - frame_width * 0.5);
        let mut new_left = if grow_width {
            desired_left
        } else {
            desired_left.clamp(left, (right - frame_width).max(left))
        };
        let mut new_right = new_left + frame_width;
        let footer = if notes.is_empty() {
            5.08
        } else {
            8.89 + 2.54 * notes.len() as f64
        };
        let usable_top = extent.1 - 12.7;
        let usable_bottom = extent.3 + footer;
        let grow_height = allow_growth && (extent.1 < top + 2.54 || extent.3 > bottom - 2.54);
        // Round the two padded edges independently. Rounding a centered origin
        // can otherwise consume the footer clearance and keep the full old frame.
        let padded_top = floor(usable_top);
        let padded_bottom = ceil(usable_bottom);
        let needed_height = (padded_bottom - padded_top).max(25.4);
        let frame_height = if grow_height {
            needed_height
        } else {
            needed_height.min(bottom - top)
        };
        let desired_top = padded_top;
        let mut new_top = if grow_height {
            desired_top
        } else {
            desired_top.clamp(top, (bottom - frame_height).max(top))
        };
        let mut new_bottom = if grow_height {
            new_top + frame_height
        } else {
            padded_bottom.clamp(new_top + 25.4, bottom)
        };
        if new_right - new_left + 0.01 < text_width + 7.62
            || new_right - extent.2 + 0.01 < 2.54
            || extent.0 - new_left + 0.01 < 2.54
        {
            (new_left, new_right) = (left, right);
        }
        let min_top_clear = (extent.1 - top).min(8.89);
        if new_bottom - extent.3 + 0.01 < footer || extent.1 - new_top + 0.01 < min_top_clear {
            (new_top, new_bottom) = (top, bottom);
        }
        expanded |= new_left < left - 0.01
            || new_right > right + 0.01
            || new_top < top - 0.01
            || new_bottom > bottom + 0.01;
        nodes[frame] = set_node_points(
            &nodes[frame],
            &[("start", new_left, new_top), ("end", new_right, new_bottom)],
        )?;
        let label_x = snap_127(new_left + 3.81);
        let (wrapped_heading, heading_size) =
            wrap_block_heading(&block.block_title, new_right - new_left);
        nodes[heading] = lexpr::from_str(&text_sexpr(
            &wrapped_heading,
            label_x,
            snap_127(new_top + 5.08),
            0.0,
            heading_size,
        ))
        .map_err(|error| error.to_string())?;
        for (k, &index) in notes.iter().enumerate() {
            nodes[index] = set_node_points(
                &nodes[index],
                &[("at", label_x, snap_127(new_bottom - 3.81 - k as f64 * 2.54))],
            )?;
        }
        block.bounds_mm = [new_left, new_top, new_right, new_bottom].map(snap_127);
        frame_meta[bi] = Some(FrameMeta {
            frame_index: frame,
            heading_index: heading,
            note_indices: notes,
            content: can_center.then_some([x0, y0, x1, y1]),
            footer,
        });
    }

    let original_items = list_items(&tree).ok_or("Invalid schematic root.")?;
    let packed = repack
        && pack_built_frames(
            &mut nodes,
            &original_items,
            &initial_bounds,
            blocks,
            &frame_meta,
            pad_rows,
        )?;
    if !packed {
        if expanded {
            for (block, bounds) in blocks.iter_mut().zip(initial_bounds) {
                block.bounds_mm = bounds;
            }
            // One oversized section should not prevent other frames from aligning.
            return fit_built_frames_impl(path, blocks, false, repack, pad_rows);
        }
        if repack {
            // Never commit un-packed individually-shrunk floating frames; preserve the aligned initial grid.
            for (block, bounds) in blocks.iter_mut().zip(initial_bounds) {
                block.bounds_mm = bounds;
            }
            return Ok(());
        }
    }

    let graph = |items: Vec<&Value>| -> Result<_, String> {
        let ast = super::sch_ast::schematic_ast_from_items(&items)?;
        super::net_types::SchematicNetGraph::from_schematic_with_draft(path, Some(ast))
    };
    let pin_groups = |graph: super::net_types::SchematicNetGraph| {
        let mut sets: Vec<_> = graph
            .nets
            .into_iter()
            .filter(|net| !net.pins.is_empty())
            .map(|net| {
                let mut pins: Vec<_> = net
                    .pins
                    .into_iter()
                    .map(|pin| (pin.sheet, pin.reference, pin.pin_number, pin.no_connect))
                    .collect();
                pins.sort_unstable();
                (net.name, pins)
            })
            .collect();
        sets.sort_unstable();
        sets
    };
    if pin_groups(graph(original_items)?) != pin_groups(graph(nodes.iter().collect())?) {
        for (block, bounds) in blocks.iter_mut().zip(initial_bounds.iter().copied()) {
            block.bounds_mm = bounds;
        }
        if repack && pad_rows {
            // Keep equal row heights while moving circuit contents as a unit.
            return fit_built_frames_impl(path, blocks, false, true, false);
        }
        for block in blocks.iter_mut() {
            block.warnings.push(
                "Frame packing would change pin connectivity; kept the original layout."
                    .to_string(),
            );
        }
        if repack {
            return fit_built_frames_impl(path, blocks, false, false, false);
        }
        return Ok(());
    }
    publish_schematic_ast(path, &nodes, Some(&source))
}

fn pack_built_frames(
    nodes: &mut [Value],
    original: &[&Value],
    initial: &[[f64; 4]],
    blocks: &mut [BlockBuildResult],
    frame_meta: &[Option<FrameMeta>],
    pad_rows: bool,
) -> Result<bool, String> {
    if blocks.is_empty() || frame_meta.iter().any(|m| m.is_none()) {
        return Ok(false);
    }

    let mut explicit_owner: Vec<Option<usize>> = vec![None; nodes.len()];
    for (bi, meta) in frame_meta.iter().enumerate() {
        if let Some(m) = meta {
            explicit_owner[m.frame_index] = Some(bi);
            explicit_owner[m.heading_index] = Some(bi);
            for &ni in &m.note_indices {
                explicit_owner[ni] = Some(bi);
            }
        }
    }

    let dist_to_box = |(x, y): (f64, f64), b: &[f64; 4]| -> f64 {
        let dx = if x < b[0] {
            b[0] - x
        } else if x > b[2] {
            x - b[2]
        } else {
            0.0
        };
        let dy = if y < b[1] {
            b[1] - y
        } else if y > b[3] {
            y - b[3]
        } else {
            0.0
        };
        dx.hypot(dy)
    };

    let owner_pt = |(x, y): (f64, f64)| -> Option<usize> {
        let mut best_inside: Option<(usize, f64, f64)> = None;
        for (bi, b) in initial.iter().enumerate() {
            if x >= b[0] - 0.5 && x <= b[2] + 0.5 && y >= b[1] - 0.5 && y <= b[3] + 0.5 {
                let margin = (x - b[0]).min(b[2] - x).min(y - b[1]).min(b[3] - y);
                let area = (b[2] - b[0]).max(1.0) * (b[3] - b[1]).max(1.0);
                let better = match best_inside {
                    None => true,
                    Some((_, best_m, best_a)) => {
                        margin > best_m + 0.05 || ((margin - best_m).abs() <= 0.05 && area < best_a)
                    }
                };
                if better {
                    best_inside = Some((bi, margin, area));
                }
            }
        }
        if let Some((bi, _, _)) = best_inside {
            return Some(bi);
        }
        initial
            .iter()
            .enumerate()
            .map(|(bi, b)| (bi, dist_to_box((x, y), b)))
            .filter(|&(_, d)| d <= 12.7)
            .min_by(|a, b| a.1.total_cmp(&b.1))
            .map(|(bi, _)| bi)
    };

    let mut ownership = Vec::with_capacity(nodes.len());
    for (ni, node) in original.iter().enumerate() {
        if let Some(bi) = explicit_owner[ni] {
            ownership.push(Some(bi));
            continue;
        }
        let index = match head_name(node) {
            Some("wire") => {
                let Some((x1, y1, x2, y2)) = parse_wire_segment(node) else {
                    return Ok(false);
                };
                let o1 = owner_pt((x1, y1));
                let o2 = owner_pt((x2, y2));
                if o1.is_some() && o1 == o2 {
                    o1
                } else {
                    let mid = ((x1 + x2) * 0.5, (y1 + y2) * 0.5);
                    let om = owner_pt(mid);
                    if let Some(bi) = om {
                        if dist_to_box((x1, y1), &initial[bi]) <= 12.7
                            && dist_to_box((x2, y2), &initial[bi]) <= 12.7
                        {
                            Some(bi)
                        } else {
                            return Ok(false);
                        }
                    } else {
                        return Ok(false);
                    }
                }
            }
            Some("rectangle") => {
                let first = point_of(node, "start").and_then(owner_pt);
                if first.is_none() || first != point_of(node, "end").and_then(owner_pt) {
                    return Ok(false);
                }
                first
            }
            Some("symbol") => {
                let by_ref = get_prop_str(node, "Reference")
                    .filter(|r| !r.starts_with('#'))
                    .and_then(|r| {
                        blocks
                            .iter()
                            .position(|b| b.placed_refs.iter().any(|pr| pr == &r))
                    });
                let frame = by_ref.or_else(|| point_of(node, "at").and_then(owner_pt));
                if frame.is_none() {
                    return Ok(false);
                }
                frame
            }
            Some(
                "label" | "global_label" | "hierarchical_label" | "junction" | "no_connect"
                | "text",
            ) => {
                let frame = point_of(node, "at").and_then(owner_pt);
                if frame.is_none() {
                    return Ok(false);
                }
                frame
            }
            Some(
                "sheet" | "bus" | "bus_entry" | "polyline" | "image" | "text_box"
                | "netclass_flag",
            ) => {
                return Ok(false);
            }
            _ => None,
        };
        ownership.push(index);
    }

    let paper = nodes
        .iter()
        .find(|node| head_name(node) == Some("paper"))
        .and_then(|p| arg_str(p, 1))
        .unwrap_or("A3");
    let [page_width, page_height] = paper_size_mm(paper);

    // Group blocks into horizontal visual bands (within 15.24mm Y tolerance) so minor
    // vertical jitter never swaps left-to-right reading order inside a row.
    let mut y_order: Vec<usize> = (0..blocks.len()).collect();
    y_order.sort_by(|&a, &b| initial[a][1].total_cmp(&initial[b][1]).then(a.cmp(&b)));
    let mut row_band = vec![0usize; blocks.len()];
    let mut cur_band = 0usize;
    let mut band_start_y = initial[y_order[0]][1];
    for &i in &y_order {
        if initial[i][1] - band_start_y > 15.24 {
            cur_band += 1;
            band_start_y = initial[i][1];
        }
        row_band[i] = cur_band;
    }
    let mut order: Vec<usize> = (0..blocks.len()).collect();
    order.sort_by(|&a, &b| {
        row_band[a]
            .cmp(&row_band[b])
            .then(initial[a][0].total_cmp(&initial[b][0]))
            .then(a.cmp(&b))
    });

    let sizes: Vec<(f64, f64)> = blocks
        .iter()
        .map(|b| {
            let [l, t, r, d] = b.bounds_mm;
            (snap_127(r - l), snap_127(d - t))
        })
        .collect();

    let right_limit = floor_127(page_width - 12.7);
    let title_keepout_x = floor_127(page_width - 126.0 - 5.08);
    let title_keepout_y = floor_127(page_height - 58.0);
    let std_bottom_limit = floor_127(page_height - 10.16);
    let compact_bottom_limit = floor_127(page_height - 8.89);

    let candidate = top_left_chain_rows(
        &order,
        &sizes,
        12.7,
        12.7,
        5.08,
        right_limit,
        std_bottom_limit,
        title_keepout_x,
        title_keepout_y,
    )
    .map(|rows| PackCandidate {
        rows,
        margin_x: 12.7,
        margin_y: 12.7,
        gap: 5.08,
        right_limit,
        bottom_limit: std_bottom_limit,
        title_keepout_x,
        title_keepout_y,
    })
    .or_else(|| {
        dp_balanced_rows(
            &order,
            &sizes,
            12.7,
            12.7,
            5.08,
            right_limit,
            std_bottom_limit,
            title_keepout_x,
            title_keepout_y,
        )
        .map(|rows| PackCandidate {
            rows,
            margin_x: 12.7,
            margin_y: 12.7,
            gap: 5.08,
            right_limit,
            bottom_limit: std_bottom_limit,
            title_keepout_x,
            title_keepout_y,
        })
    })
    .or_else(|| {
        top_left_chain_rows(
            &order,
            &sizes,
            12.7,
            10.16,
            3.81,
            right_limit,
            compact_bottom_limit,
            title_keepout_x,
            title_keepout_y,
        )
        .map(|rows| PackCandidate {
            rows,
            margin_x: 12.7,
            margin_y: 10.16,
            gap: 3.81,
            right_limit,
            bottom_limit: compact_bottom_limit,
            title_keepout_x,
            title_keepout_y,
        })
    })
    .or_else(|| {
        dp_balanced_rows(
            &order,
            &sizes,
            12.7,
            10.16,
            3.81,
            right_limit,
            compact_bottom_limit,
            title_keepout_x,
            title_keepout_y,
        )
        .map(|rows| PackCandidate {
            rows,
            margin_x: 12.7,
            margin_y: 10.16,
            gap: 3.81,
            right_limit,
            bottom_limit: compact_bottom_limit,
            title_keepout_x,
            title_keepout_y,
        })
    });

    let Some(plan) = candidate else {
        return Ok(false);
    };

    let mut deltas = vec![(0.0, 0.0); blocks.len()];
    let mut equalized_heights = vec![0.0_f64; blocks.len()];
    let mut extra_widths = vec![0.0_f64; blocks.len()];
    let mut prev_col_right_edges: Vec<f64> = Vec::new();
    let mut y = plan.margin_y;

    for (row_idx, row) in plan.rows.iter().enumerate() {
        let row_h = snap_127(row.iter().map(|&i| sizes[i].1).fold(0.0_f64, f64::max));
        let row_limit_x = if y + row_h > plan.title_keepout_y + 0.05 {
            plan.title_keepout_x.min(plan.right_limit)
        } else {
            plan.right_limit
        };
        let usable_row_w = row_limit_x - plan.margin_x;
        let sum_nat_w: f64 = row.iter().map(|&i| sizes[i].0).sum();
        let raw_used_w = sum_nat_w + plan.gap * (row.len().saturating_sub(1) as f64);
        let avail_slack = (usable_row_w - raw_used_w).max(0.0);
        let is_last_row = row_idx + 1 == plan.rows.len();

        // Soften per-block horizontal whitespace so every row stretches cleanly across
        // the usable sheet width (and any lone small bottom block snaps to a column seam above).
        let target_total_slack = if !pad_rows {
            0.0
        } else if !is_last_row || row.len() >= 2 || sum_nat_w >= usable_row_w * 0.45 {
            avail_slack
        } else {
            let max_lone_w = (sum_nat_w * 2.0).max(usable_row_w * 0.5).min(usable_row_w);
            prev_col_right_edges
                .iter()
                .copied()
                .filter(|&cx2| {
                    cx2 >= plan.margin_x + sum_nat_w - 0.05
                        && cx2 <= row_limit_x + 0.05
                        && cx2 - plan.margin_x <= max_lone_w + 0.05
                })
                .min_by(|a, b| a.total_cmp(b))
                .map(|cx2| snap_127((cx2 - plan.margin_x - sum_nat_w).max(0.0)))
                .unwrap_or_else(|| floor_127((sum_nat_w * 0.25).min(avail_slack)))
        };

        let mut remaining_slack = target_total_slack;
        let mut x = plan.margin_x;
        for (k, &i) in row.iter().enumerate() {
            let [left, top, _, _] = blocks[i].bounds_mm;
            let base_w = sizes[i].0;
            let blk_extra_w = if !pad_rows || target_total_slack <= 0.01 {
                0.0
            } else if k + 1 == row.len() {
                snap_127(remaining_slack.max(0.0))
            } else {
                let share = floor_127(target_total_slack * (base_w / sum_nat_w.max(1.0)))
                    .min(remaining_slack.max(0.0));
                remaining_slack = (remaining_slack - share).max(0.0);
                share
            };
            let span_w = snap_127(base_w + blk_extra_w);
            if x + span_w > plan.right_limit + 0.05
                || y + row_h > plan.bottom_limit + 0.05
                || (x + span_w > plan.title_keepout_x + 0.05
                    && y + row_h > plan.title_keepout_y + 0.05)
            {
                return Ok(false);
            }
            deltas[i] = (snap_127(x - left), snap_127(y - top));
            equalized_heights[i] = row_h;
            extra_widths[i] = snap_127(blk_extra_w);
            if !is_last_row && k + 1 < row.len() {
                prev_col_right_edges.push(snap_127(x + span_w));
            }
            x = snap_127(x + span_w + plan.gap);
        }
        y = snap_127(y + row_h + plan.gap);
    }

    let content_offsets: Vec<_> = blocks
        .iter()
        .enumerate()
        .map(|(bi, block)| {
            let Some(meta) = frame_meta[bi].as_ref().filter(|_| pad_rows) else {
                return (0.0, 0.0);
            };
            let Some([x0, y0, x1, y1]) = meta.content else {
                return (0.0, 0.0);
            };
            let [left, top, right, _] = block.bounds_mm;
            let center = |content_min, content_max, frame_min, frame_max| {
                let offset = snap_grid((frame_min + frame_max - content_min - content_max) * 0.5);
                constrain_content_shift(offset, content_min, content_max, frame_min, frame_max)
                    .unwrap_or(0.0)
            };
            (
                center(x0, x1, left + 2.54, right + extra_widths[bi] - 2.54),
                center(y0, y1, top + 12.7, top + equalized_heights[bi] - meta.footer),
            )
        })
        .collect();

    let shifted = |node: &Value, tag: &str, dx: f64, dy: f64| -> Result<Value, String> {
        let x = nth_val(node, 1).and_then(as_f64).ok_or("Invalid point X.")?;
        let y = nth_val(node, 2).and_then(as_f64).ok_or("Invalid point Y.")?;
        lexpr::from_str(&format!("({tag} {} {})", fmt_f(x + dx), fmt_f(y + dy)))
            .map_err(|error| error.to_string())
    };
    for (node, index) in nodes.iter_mut().zip(ownership) {
        let Some(index) = index else {
            continue;
        };
        let (base_dx, base_dy) = deltas[index];
        let is_circuit_content = matches!(
            head_name(node),
            Some(
                "wire"
                    | "symbol"
                    | "label"
                    | "global_label"
                    | "hierarchical_label"
                    | "junction"
                    | "no_connect"
            )
        );
        let dx = if is_circuit_content {
            snap_127(base_dx + content_offsets[index].0)
        } else {
            base_dx
        };
        let dy = if is_circuit_content {
            snap_127(base_dy + content_offsets[index].1)
        } else {
            base_dy
        };
        if dx.abs() < 0.01 && dy.abs() < 0.01 {
            continue;
        }
        *node = match head_name(node) {
            Some("rectangle") | Some("wire") => {
                let fields = node
                    .list_iter()
                    .ok_or("Invalid layout node.")?
                    .map(|child| match head_name(child) {
                        Some(tag @ ("start" | "end")) => shifted(child, tag, dx, dy),
                        Some("pts") => child
                            .list_iter()
                            .ok_or("Invalid wire points.")?
                            .enumerate()
                            .map(|(idx, pt)| {
                                if idx == 0 {
                                    Ok(pt.clone())
                                } else {
                                    shifted(pt, "xy", dx, dy)
                                }
                            })
                            .collect::<Result<Vec<_>, _>>()
                            .map(Value::list),
                        _ => Ok(child.clone()),
                    })
                    .collect::<Result<Vec<_>, _>>()?;
                Value::list(fields)
            }
            _ => shift_symbol(node, dx, dy),
        };
    }

    // Finalize flush borders, re-wrap headings to the final widened width, and
    // anchor footer notes cleanly inside each block's bottom margin.
    for (bi, block) in blocks.iter_mut().enumerate() {
        let (dx, dy) = deltas[bi];
        let [left, top, right, bottom] = block.bounds_mm;
        let old_w = right - left;
        let new_w = snap_127(old_w + extra_widths[bi]);
        let old_h = bottom - top;
        let new_h = equalized_heights[bi].max(old_h);
        let new_bounds = [left + dx, top + dy, left + dx + new_w, top + dy + new_h].map(snap_127);
        if let Some(meta) = &frame_meta[bi] {
            nodes[meta.frame_index] = set_node_points(
                &nodes[meta.frame_index],
                &[
                    ("start", new_bounds[0], new_bounds[1]),
                    ("end", new_bounds[2], new_bounds[3]),
                ],
            )?;
            let label_x = snap_127(new_bounds[0] + 3.81);
            let (wrapped_heading, heading_size) =
                wrap_block_heading(&block.block_title, new_bounds[2] - new_bounds[0]);
            nodes[meta.heading_index] = lexpr::from_str(&text_sexpr(
                &wrapped_heading,
                label_x,
                snap_127(new_bounds[1] + 5.08),
                0.0,
                heading_size,
            ))
            .map_err(|error| error.to_string())?;
            for (k, &ni) in meta.note_indices.iter().enumerate() {
                nodes[ni] = set_node_points(
                    &nodes[ni],
                    &[("at", label_x, snap_127(new_bounds[3] - 3.81 - k as f64 * 2.54))],
                )?;
            }
        }
        block.bounds_mm = new_bounds;
    }
    Ok(true)
}

//! Pin-affinity proximity placement, side-aware series lane balancing,
//! existing-sheet obstacle collection, and guaranteed non-overlapping legalization
//! on the 2.54 mm KiCad schematic grid.

use super::sch_ast::{component_body_aabb, PlacedComponentInfo};
use super::sch_block_classify::{is_ground_rail, is_rail, pin_mapped_net, BlockLane, ClassifiedComponent};
use super::sch_block_engine::DeclarativeComponentSpec;
use super::sch_block_geometry::{
    find_non_overlapping_pos_with_p2p, ComponentEnvelope, COMPONENT_GAP_MM,
};
use super::sch_block_grid::{ceil_grid, floor_grid, snap_grid, KICAD_GRID_MM};
use super::sch_block_topology::{violates_min_p2p_spacing, ConnectedPinAnchor};
use super::sch_label_fields::parse_at_xy_ang;
use super::sch_layout::{overlaps as bounds_overlaps, Bounds};
use super::sym_lib::{arg_str, head_name, SymbolDetail};
use lexpr::Value;

/// Collects approximate body bounding boxes of already-placed non-power symbols on the
/// schematic sheet inside (or overlapping) `bounds` so newly added blocks never collide
/// with pre-existing components.
pub(super) fn collect_existing_sheet_bodies(top_items: &[Value], bounds: [f64; 4]) -> Vec<Bounds> {
    let [bx1, by1, bx2, by2] = bounds;
    let mut out = Vec::new();
    for node in top_items {
        if head_name(node) != Some("symbol") {
            continue;
        }
        let is_pwr = node.list_iter().into_iter().flatten().any(|c| {
            (head_name(c) == Some("lib_id")
                && arg_str(c, 1).is_some_and(|s| s.starts_with("power:")))
                || (head_name(c) == Some("property")
                    && arg_str(c, 1) == Some("Reference")
                    && arg_str(c, 2).is_some_and(|r| r.starts_with('#')))
        });
        if is_pwr {
            continue;
        }
        if let Some((x, y, _)) = parse_at_xy_ang(node) {
            if x >= bx1 - 12.7 && x <= bx2 + 12.7 && y >= by1 - 12.7 && y <= by2 + 12.7 {
                out.push((x - 5.08, y - 5.08, x + 5.08, y + 5.08));
            }
        }
    }
    out
}

/// Computes the average X coordinate of placed anchor/series pins sharing a non-rail net
/// (falling back to any connected non-GND pin) with `spec`, enabling passives (`PullUp`,
/// `Shunt`, decoupling caps) to sit directly above/below their source pin for minimal wire length.
pub(super) fn compute_pin_affinity_x(
    spec: &DeclarativeComponentSpec,
    placed_parts: &[(&DeclarativeComponentSpec, PlacedComponentInfo, BlockLane)],
) -> Option<f64> {
    let mut signal_xs = Vec::new();
    let mut rail_xs = Vec::new();

    for net in spec.pins.values() {
        let trimmed = net.trim();
        if trimmed.is_empty() || trimmed.eq_ignore_ascii_case("NC") || is_ground_rail(trimmed) {
            continue;
        }
        let rail = is_rail(trimmed);
        for (p_spec, p_info, _) in placed_parts {
            for pin in &p_info.pins {
                if pin_mapped_net(p_spec, &pin.pin_number, &pin.pin_name) == trimmed {
                    if !rail {
                        signal_xs.push(pin.x);
                    } else {
                        rail_xs.push(pin.x);
                    }
                }
            }
        }
    }

    if !signal_xs.is_empty() {
        let avg = signal_xs.iter().sum::<f64>() / signal_xs.len() as f64;
        return Some(snap_grid(avg));
    }
    if !rail_xs.is_empty() {
        let avg = rail_xs.iter().sum::<f64>() / rail_xs.len() as f64;
        return Some(snap_grid(avg));
    }
    None
}

/// Sorts a rail passive row (`PullUp` or `Shunt`) left-to-right by connected pin affinity X
/// so vertical wires from the rail row to the main IC / series path never cross.
pub(super) fn sort_rail_row_by_affinity<'a>(
    items: &[&'a ClassifiedComponent<'a>],
    placed_parts: &[(&DeclarativeComponentSpec, PlacedComponentInfo, BlockLane)],
    fallback_x: f64,
) -> Vec<(&'a ClassifiedComponent<'a>, f64)> {
    let mut keyed: Vec<(&ClassifiedComponent<'a>, f64, usize)> = items
        .iter()
        .enumerate()
        .map(|(idx, &item)| {
            let ax = compute_pin_affinity_x(item.spec, placed_parts).unwrap_or(fallback_x);
            (item, ax, idx)
        })
        .collect();
    keyed.sort_by(|a, b| a.1.total_cmp(&b.1).then(a.2.cmp(&b.2)));
    keyed.into_iter().map(|(item, ax, _)| (item, ax)).collect()
}

/// Checks which side (`left` vs `right`) of already-placed `MainIc` anchors a series
/// component connects to, rebalancing `InputSeries` and `OutputSeries` so series resistors,
/// ferrites, and diodes sit directly beside their connected IC pin (minimal wire length).
pub(super) fn rebalance_series_by_ic_side<'a>(
    in_series: &[&'a ClassifiedComponent<'a>],
    out_series: &[&'a ClassifiedComponent<'a>],
    placed_parts: &[(&DeclarativeComponentSpec, PlacedComponentInfo, BlockLane)],
) -> (Vec<&'a ClassifiedComponent<'a>>, Vec<&'a ClassifiedComponent<'a>>) {
    let main_ics: Vec<_> = placed_parts
        .iter()
        .filter(|(_, _, lane)| *lane == BlockLane::MainIc)
        .collect();
    if main_ics.is_empty() {
        return (in_series.to_vec(), out_series.to_vec());
    }

    let mut left_lane = Vec::new();
    let mut right_lane = Vec::new();
    let classify_side = |item: &ClassifiedComponent<'a>, default_left: bool| -> bool {
        // Respect explicit user roles or fixed positions.
        if item.spec.at_mm.is_some()
            || item.spec.role.as_deref().is_some_and(|r| {
                r.eq_ignore_ascii_case("input_series") || r.eq_ignore_ascii_case("output_series")
            })
        {
            return default_left;
        }
        let mut left_hits = 0usize;
        let mut right_hits = 0usize;
        for net in item.spec.pins.values() {
            let t = net.trim();
            if t.is_empty() || t.eq_ignore_ascii_case("NC") || is_rail(t) {
                continue;
            }
            for (ic_spec, ic_info, _) in &main_ics {
                for pin in &ic_info.pins {
                    if pin_mapped_net(ic_spec, &pin.pin_number, &pin.pin_name) == t {
                        if pin.outward_dx < -0.5 {
                            left_hits += 1;
                        } else if pin.outward_dx > 0.5 {
                            right_hits += 1;
                        }
                    }
                }
            }
        }
        if left_hits > right_hits {
            true
        } else if right_hits > left_hits {
            false
        } else {
            default_left
        }
    };

    for &item in in_series {
        if classify_side(item, true) {
            left_lane.push(item);
        } else {
            right_lane.push(item);
        }
    }
    for &item in out_series {
        if classify_side(item, false) {
            left_lane.push(item);
        } else {
            right_lane.push(item);
        }
    }
    (left_lane, right_lane)
}

/// Sorts series components top-to-bottom by their connected anchor pin Y coordinate so
/// parallel horizontal traces between connectors, series passives, and main ICs never cross.
pub(super) fn order_series_by_connected_y<'a>(
    items: &[&'a ClassifiedComponent<'a>],
    placed_parts: &[(&DeclarativeComponentSpec, PlacedComponentInfo, BlockLane)],
) -> Vec<&'a ClassifiedComponent<'a>> {
    let mut keyed: Vec<(&ClassifiedComponent<'a>, f64, usize)> = items
        .iter()
        .enumerate()
        .map(|(idx, &item)| {
            let mut ys = Vec::new();
            for net in item.spec.pins.values() {
                let t = net.trim();
                if t.is_empty() || t.eq_ignore_ascii_case("NC") || is_rail(t) {
                    continue;
                }
                for (p_spec, p_info, _) in placed_parts {
                    for pin in &p_info.pins {
                        if pin_mapped_net(p_spec, &pin.pin_number, &pin.pin_name) == t {
                            ys.push(pin.y);
                        }
                    }
                }
            }
            let key_y = if ys.is_empty() {
                f64::INFINITY
            } else {
                ys.iter().sum::<f64>() / ys.len() as f64
            };
            (item, key_y, idx)
        })
        .collect();
    keyed.sort_by(|a, b| a.1.total_cmp(&b.1).then(a.2.cmp(&b.2)));
    keyed.into_iter().map(|(item, _, _)| item).collect()
}

/// Guaranteed non-overlapping 2.54 mm grid legalizer.
/// Uses `find_non_overlapping_pos` first; if the inner safe zone is saturated, performs a
/// repulsive outward ring search (up to 64 grid steps) strictly forbidding any component body
/// overlap instead of silently dropping onto an occupied bounding box.
pub(super) fn legalize_non_overlapping_pos(
    preferred_x: f64,
    preferred_y: f64,
    env: ComponentEnvelope,
    placed_bodies: &[Bounds],
    placed_clearances: &[Bounds],
    safe_zone: [f64; 4],
) -> [f64; 2] {
    legalize_non_overlapping_pos_with_p2p(
        preferred_x,
        preferred_y,
        env,
        placed_bodies,
        placed_clearances,
        safe_zone,
        None,
    )
}

#[allow(clippy::too_many_arguments)]
pub(super) fn legalize_non_overlapping_pos_with_p2p(
    preferred_x: f64,
    preferred_y: f64,
    env: ComponentEnvelope,
    placed_bodies: &[Bounds],
    placed_clearances: &[Bounds],
    safe_zone: [f64; 4],
    p2p_ctx: Option<(&DeclarativeComponentSpec, &SymbolDetail, f64, &[ConnectedPinAnchor])>,
) -> [f64; 2] {
    if let Some(pos) = find_non_overlapping_pos_with_p2p(
        preferred_x,
        preferred_y,
        env,
        placed_bodies,
        placed_clearances,
        safe_zone,
        p2p_ctx,
    ) {
        return pos;
    }

    let [ax1, ay1, ax2, ay2] = safe_zone;
    let min_cx = ceil_grid(ax1 - env.body_min_x + 1.27);
    let max_cx = floor_grid(ax2 - env.body_max_x - 1.27);
    let min_cy = ceil_grid(ay1 - env.body_min_y + 1.27);
    let max_cy = floor_grid(ay2 - env.body_max_y - 1.27);
    let start_x = snap_grid(preferred_x.clamp(min_cx.min(max_cx), min_cx.max(max_cx)));
    let start_y = snap_grid(preferred_y.clamp(min_cy.min(max_cy), min_cy.max(max_cy)));

    // Repulsive search prioritizing safe_zone + min P2P wire spacing first, then relaxing cleanly.
    for (enforce_bounds, enforce_p2p) in [(true, true), (false, true), (false, false)] {
        for radius in 1_i32..=64 {
            for dx in -radius..=radius {
                let rem = radius - dx.abs();
                let dy_list: &[i32] = if rem == 0 { &[0] } else { &[-rem, rem] };
                for &dy in dy_list {
                    let cx = snap_grid(start_x + dx as f64 * KICAD_GRID_MM);
                    let cy = snap_grid(start_y + dy as f64 * KICAD_GRID_MM);
                    if enforce_bounds
                        && (cx < min_cx - 0.01
                            || cx > max_cx + 0.01
                            || cy < min_cy - 0.01
                            || cy > max_cy + 0.01)
                    {
                        continue;
                    }
                    if cx < ax1 || cy < ay1 {
                        continue;
                    }
                    let body = env.body_aabb_at(cx, cy);
                    if placed_bodies
                        .iter()
                        .any(|&other| bounds_overlaps(body, other, COMPONENT_GAP_MM))
                    {
                        continue;
                    }
                    if enforce_p2p {
                        if let Some((spec, detail, angle, anchors)) = p2p_ctx {
                            if violates_min_p2p_spacing(spec, detail, cx, cy, angle, anchors) {
                                continue;
                            }
                        }
                    }
                    return [cx, cy];
                }
            }
        }
    }

    // Last-resort guaranteed clear slot strictly to the right of all existing bodies on grid.
    let max_body_x = placed_bodies
        .iter()
        .map(|b| b.2)
        .fold(start_x, f64::max);
    let clear_x = ceil_grid(max_body_x - env.body_min_x + COMPONENT_GAP_MM * 3.0);
    let _ = component_body_aabb;
    [clear_x, start_y]
}

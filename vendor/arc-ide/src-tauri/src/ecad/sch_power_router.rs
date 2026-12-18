//! Pin-side-aware Power & GND elbow router with progressive anti-collision stepping.
//!
//! Enforces industry-standard production schematic conventions:
//! - Positive supply rails (`+3V3`, `+5V`, `VCC`, `VDD`, `VBUS`, ...) ALWAYS point UP (`angle = 0°`).
//! - Ground rails (`GND`, `VSS`, `AGND`, `DGND`, ...) ALWAYS point DOWN (`angle = 0°`).
//! - Pins on the natural edge (supply on TOP, GND on BOTTOM) use clean short vertical stubs.
//! - Pins on LEFT/RIGHT sides ALWAYS route a collision-free outward horizontal stub + vertical
//!   elbow UP (supply) or DOWN (GND), stepping outward on the 2.54 mm grid when adjacent pins,
//!   other components, wires, or power glyphs are nearby.
//! - Pins on the opposite edge (GND on TOP, supply on BOTTOM) route a clean escape jog clear
//!   of the component body before turning DOWN (GND) or UP (supply).

use super::sch_ast::{
    component_body_aabb, junction_sexpr, snap_127, wire_sexpr, PlacedComponentInfo, PlacedPinWorld,
};
use super::sch_block_classify::{is_ground_rail, is_rail, pin_mapped_net, BlockLane};
use super::sch_block_contain::wires_collinear_overlap;
use super::sch_block_engine::DeclarativeComponentSpec;
use super::sch_block_symbols::place_power_symbol;
use super::sch_label_router::net_label_width_mm;
use super::sch_layout::{overlaps as aabb_overlaps, segment_bounds, Bounds};
use lexpr::Value;
use std::path::Path;

/// Full bounding box of a KiCad power/GND symbol glyph plus its visible Value text (`+3V3`, `GND`).
pub(super) fn power_glyph_bounds(rail: &str, x: f64, y: f64) -> Bounds {
    let half_w = f64::max(2.2, rail.chars().count() as f64 * 0.65 + 0.9);
    if is_ground_rail(rail) {
        (x - half_w, y - 0.4, x + half_w, y + 5.6)
    } else {
        (x - half_w, y - 5.8, x + half_w, y + 0.4)
    }
}

/// Checks if a proposed wire segment or power glyph collides with any component body,
/// existing wire, foreign pin keepout corridor, or previously placed power glyph.
fn candidate_is_clear(
    bounds: [f64; 4],
    segments: &[((f64, f64), (f64, f64))],
    glyph_box: Bounds,
    owner_ref: &str,
    owner_pin_nums: &[&str],
    placed_parts: &[(&DeclarativeComponentSpec, PlacedComponentInfo, BlockLane)],
    existing_wires: &[(f64, f64, f64, f64)],
    power_obstacles: &[Bounds],
) -> bool {
    let [bx1, by1, bx2, by2] = bounds;
    if glyph_box.0 < bx1 + 2.0
        || glyph_box.2 > bx2 - 2.0
        || glyph_box.1 < by1 + 9.5
        || glyph_box.3 > by2 - 2.0
    {
        return false;
    }
    for (index, &((ax, ay), (bx, by))) in segments.iter().enumerate() {
        if ax < bx1 + 2.0 || ax > bx2 - 2.0 || bx < bx1 + 2.0 || bx > bx2 - 2.0 {
            return false;
        }
        if ay < by1 + 9.5 || ay > by2 - 2.0 || by < by1 + 9.5 || by > by2 - 2.0 {
            return false;
        }
        if segments[..index].iter().any(|&((x1, y1), (x2, y2))| {
            wires_collinear_overlap((ax, ay, bx, by), (x1, y1, x2, y2))
        }) {
            return false;
        }
    }

    // Check against all component bodies (own body checked with tighter margin so pin exit is allowed).
    for (_, other, _) in placed_parts {
        let body = component_body_aabb(other);
        let is_owner = other.reference == owner_ref;
        let glyph_pad = if is_owner { 0.45 } else { 0.85 };
        if aabb_overlaps(glyph_box, body, glyph_pad) {
            return false;
        }
        for (idx, &(a, b)) in segments.iter().enumerate() {
            // Segment 0 starts right on the owner's pin tip; skip own-body test only on that exit leg.
            if is_owner && idx == 0 {
                continue;
            }
            if aabb_overlaps(segment_bounds(a, b), body, 0.55) {
                return false;
            }
        }
    }

    // Check against foreign pins (avoid vertical elbows or power symbols slamming across neighbor pins).
    for (spec, other, _) in placed_parts {
        for p in &other.pins {
            if other.reference == owner_ref && owner_pin_nums.contains(&p.pin_number.as_str()) {
                continue;
            }
            let pin_pad = (p.x - 1.1, p.y - 1.1, p.x + 1.1, p.y + 1.1);
            if aabb_overlaps(glyph_box, pin_pad, 0.35) {
                return false;
            }
            let net = pin_mapped_net(spec, &p.pin_number, &p.pin_name);
            let reach = if p.outward_dx.abs() > 0.5 && !net.is_empty()
                && !net.eq_ignore_ascii_case("NC") && !is_rail(net)
            {
                3.81 + net_label_width_mm(net)
            } else {
                3.81
            };
            let stub_tip = (p.x + p.outward_dx * reach, p.y + p.outward_dy * reach);
            let pin_corridor = segment_bounds((p.x, p.y), stub_tip);
            if p.outward_dx.abs() > 0.5 && aabb_overlaps(glyph_box, pin_corridor, 0.35) {
                return false;
            }
            for (idx, &(a, b)) in segments.iter().enumerate() {
                if idx == 0 && other.reference == owner_ref {
                    continue;
                }
                let sb = segment_bounds(a, b);
                if aabb_overlaps(sb, pin_pad, 0.3) || aabb_overlaps(sb, pin_corridor, 0.25) {
                    return false;
                }
            }
        }
    }

    // Check against existing wires (prevent unintended T-shorts or overlapping collinear runs).
    for &(wx1, wy1, wx2, wy2) in existing_wires {
        let wb = segment_bounds((wx1, wy1), (wx2, wy2));
        if aabb_overlaps(glyph_box, wb, 0.35) {
            return false;
        }
        for &(a, b) in segments {
            if aabb_overlaps(segment_bounds(a, b), wb, 0.22) {
                return false;
            }
        }
    }

    // Check against all previously placed power glyphs + their Value text boxes.
    for &po in power_obstacles {
        if aabb_overlaps(glyph_box, po, 0.6) {
            return false;
        }
        for &(a, b) in segments {
            if aabb_overlaps(segment_bounds(a, b), po, 0.35) {
                return false;
            }
        }
    }

    true
}

/// Builds a checked bus for the natural edges (supply at the top, ground at the bottom).
/// The symbol may exit beside the pin bank when the space directly above or below is occupied.
#[allow(clippy::too_many_arguments)]
pub(super) fn route_natural_power_bus(
    top_items: &mut Vec<Value>,
    sym_dir: &Path,
    bounds: [f64; 4],
    comp: &PlacedComponentInfo,
    pins: &mut [&PlacedPinWorld],
    rail: &str,
    placed_parts: &[(&DeclarativeComponentSpec, PlacedComponentInfo, BlockLane)],
    existing_wires: &mut Vec<(f64, f64, f64, f64)>,
    power_obstacles: &mut Vec<Bounds>,
    nodes: &mut Vec<String>,
    pwr_ctr: &mut usize,
) -> Result<bool, String> {
    pins.sort_by(|a, b| a.x.total_cmp(&b.x));
    let sign = if is_ground_rail(rail) { 1.0 } else { -1.0 };
    let extreme_y = pins.iter().map(|pin| pin.y * sign).fold(f64::NEG_INFINITY, f64::max) * sign;
    let owner_pins: Vec<_> = pins.iter().map(|pin| pin.pin_number.as_str()).collect();
    let left = pins[0].x;
    let right = pins[pins.len()-1].x;
    // A single vertical pin needs just one straight segment. Starting with a
    // short stem also lets a bypass capacitor fit beneath a nearby IC.
    if let [pin] = pins {
        for length in [1.27, 2.54, 3.81, 5.08, 7.62, 10.16] {
            let end_y = snap_127(pin.y + length * sign);
            let segment = ((pin.x, pin.y), (pin.x, end_y));
            let glyph = power_glyph_bounds(rail, pin.x, end_y);
            if candidate_is_clear(bounds, &[segment], glyph, &comp.reference, &owner_pins,
                placed_parts, existing_wires, power_obstacles) {
                place_power_symbol(top_items, sym_dir, rail, pin.x, end_y, pwr_ctr)?;
                nodes.push(wire_sexpr(pin.x, pin.y, pin.x, end_y));
                existing_wires.push((pin.x, pin.y, pin.x, end_y));
                power_obstacles.push(glyph);
                return Ok(true);
            }
        }
    }
    let exits = [(right, right), (left, left), (right, right+5.08),
        (left, left-5.08), (right, right+10.16), (left, left-10.16)];
    // Search every straight escape before introducing a lateral bend.
    for (edge_x, flag_x) in exits {
        for distance in [1.27, 2.54, 3.81, 5.08, 7.62] {
            let bus_y = snap_127(extreme_y + distance * sign);
            let flag_y = snap_127(bus_y + sign * 2.54);
            let mut segments: Vec<_> = pins.iter().map(|p| ((p.x, p.y), (p.x, bus_y))).collect();
            segments.extend(pins.windows(2).map(|p| ((p[0].x, bus_y), (p[1].x, bus_y))));
            if flag_x != edge_x {
                segments.push(((edge_x, bus_y), (flag_x, bus_y)));
            }
            segments.push(((flag_x, bus_y), (flag_x, flag_y)));
            let glyph = power_glyph_bounds(rail, flag_x, flag_y);
            if !candidate_is_clear(bounds, &segments, glyph, &comp.reference, &owner_pins,
                placed_parts, existing_wires, power_obstacles) {
                continue;
            }
            for ((x, y), (x2, y2)) in segments {
                nodes.push(wire_sexpr(x, y, x2, y2));
                existing_wires.push((x, y, x2, y2));
            }
            for p in pins.iter().filter(|p| p.x > left+0.01 && p.x < right-0.01) {
                nodes.push(junction_sexpr(p.x, bus_y));
            }
            if pins.len() > 1 {
                nodes.push(junction_sexpr(edge_x, bus_y));
            }
            place_power_symbol(top_items, sym_dir, rail, flag_x, flag_y, pwr_ctr)?;
            power_obstacles.push(glyph);
            return Ok(true);
        }
    }
    Ok(false)
}

/// Routes a clustered group of 2+ identical rail pins on the LEFT or RIGHT edge of a component
/// onto a stepped vertical trunk with an upright UP (supply) or DOWN (GND) power symbol.
#[allow(clippy::too_many_arguments)]
pub(super) fn route_side_power_bus(
    top_items: &mut Vec<Value>,
    sym_dir: &Path,
    bounds: [f64; 4],
    comp: &PlacedComponentInfo,
    pins: &[&PlacedPinWorld],
    rail: &str,
    direction: f64,
    placed_parts: &[(&DeclarativeComponentSpec, PlacedComponentInfo, BlockLane)],
    existing_wires: &mut Vec<(f64, f64, f64, f64)>,
    power_obstacles: &mut Vec<Bounds>,
    nodes: &mut Vec<String>,
    pwr_ctr: &mut usize,
) -> Result<bool, String> {
    let ground = is_ground_rail(rail);
    let end = if ground { pins[pins.len() - 1] } else { pins[0] };
    let owner_nums: Vec<&str> = pins.iter().map(|p| p.pin_number.as_str()).collect();
    let dir_sign = if ground { 1.0 } else { -1.0 };

    let mut chosen: Option<(f64, f64)> = None;
    for step in 0..10 {
        let trunk_x = snap_127(pins[0].x + direction * (6.35 + step as f64 * 2.54));
        for v_step in [2.54_f64, 5.08] {
            let symbol_y = snap_127(end.y + dir_sign * v_step);
            let mut segs: Vec<((f64, f64), (f64, f64))> = Vec::with_capacity(pins.len() + 2);
            for p in pins {
                segs.push(((p.x, p.y), (trunk_x, p.y)));
            }
            segs.push(((trunk_x, pins[0].y), (trunk_x, pins[pins.len() - 1].y)));
            segs.push(((trunk_x, end.y), (trunk_x, symbol_y)));
            let gbox = power_glyph_bounds(rail, trunk_x, symbol_y);
            if candidate_is_clear(
                bounds,
                &segs,
                gbox,
                &comp.reference,
                &owner_nums,
                placed_parts,
                existing_wires,
                power_obstacles,
            ) {
                chosen = Some((trunk_x, symbol_y));
                break;
            }
        }
        if chosen.is_some() {
            break;
        }
    }

    let Some((trunk_x, symbol_y)) = chosen else {
        return Ok(false);
    };

    for (index, pin) in pins.iter().enumerate() {
        nodes.push(wire_sexpr(pin.x, pin.y, trunk_x, pin.y));
        existing_wires.push((pin.x, pin.y, trunk_x, pin.y));
        if let Some(next) = pins.get(index + 1) {
            nodes.push(wire_sexpr(trunk_x, pin.y, trunk_x, next.y));
            existing_wires.push((trunk_x, pin.y, trunk_x, next.y));
        }
        if index > 0 && index + 1 < pins.len() {
            nodes.push(junction_sexpr(trunk_x, pin.y));
        }
    }
    nodes.push(junction_sexpr(trunk_x, end.y));
    nodes.push(wire_sexpr(trunk_x, end.y, trunk_x, symbol_y));
    existing_wires.push((trunk_x, end.y, trunk_x, symbol_y));
    place_power_symbol(top_items, sym_dir, rail, trunk_x, symbol_y, pwr_ctr)?;
    power_obstacles.push(power_glyph_bounds(rail, trunk_x, symbol_y));
    Ok(true)
}

/// Routes a single LEFT or RIGHT side power/GND pin using a clean L-elbow:
/// short outward horizontal stub (stepped wider if crowded) + vertical turn UP (supply)
/// or DOWN (GND) + upright power/GND symbol (`angle = 0°`).
#[allow(clippy::too_many_arguments)]
pub(super) fn route_side_power_elbow(
    top_items: &mut Vec<Value>,
    sym_dir: &Path,
    bounds: [f64; 4],
    comp: &PlacedComponentInfo,
    pin: &PlacedPinWorld,
    rail: &str,
    placed_parts: &[(&DeclarativeComponentSpec, PlacedComponentInfo, BlockLane)],
    existing_wires: &mut Vec<(f64, f64, f64, f64)>,
    power_obstacles: &mut Vec<Bounds>,
    nodes: &mut Vec<String>,
    pwr_ctr: &mut usize,
) -> Result<bool, String> {
    let [bx1, _, bx2, _] = bounds;
    let ground = is_ground_rail(rail);
    let dir_sign = if ground { 1.0 } else { -1.0 };

    // Count how many adjacent pins lie immediately in the vertical turn direction on this same side.
    let neighbor_blocks = comp.pins.iter().any(|other| {
        other.pin_number != pin.pin_number
            && (other.x - pin.x).abs() < 0.1
            && ((ground && other.y > pin.y && other.y <= pin.y + 5.10)
                || (!ground && other.y < pin.y && other.y >= pin.y - 5.10))
    });
    // Start wider if an adjacent pin sits directly in our vertical turn path so
    // the elbow and symbol clear the neighbor's stub and net label cleanly (12.7 mm).
    let base_reach = if neighbor_blocks { 12.70 } else { 3.81 };
    let avail_reach = if pin.outward_dx > 0.0 {
        (bx2 - 3.81 - pin.x).max(base_reach)
    } else {
        (pin.x - (bx1 + 3.81)).max(base_reach)
    };
    let max_steps = (((avail_reach - base_reach) / 2.54).floor() as usize + 1).clamp(1, 16);
    let owner_nums = [pin.pin_number.as_str()];

    let mut chosen: Option<(f64, f64)> = None;
    // Prefer minimal clean vertical turn (2.54 mm), then 5.08 mm if clearing adjacent pins/wires.
    'outer: for step in 0..max_steps {
        let ex = snap_127(pin.x + pin.outward_dx * (base_reach + step as f64 * 2.54));
        for v_leg in [2.54_f64, 5.08, 7.62] {
            let sym_y = snap_127(pin.y + dir_sign * v_leg);
            let segs = [((pin.x, pin.y), (ex, pin.y)), ((ex, pin.y), (ex, sym_y))];
            let gbox = power_glyph_bounds(rail, ex, sym_y);
            if candidate_is_clear(
                bounds,
                &segs,
                gbox,
                &comp.reference,
                &owner_nums,
                placed_parts,
                existing_wires,
                power_obstacles,
            ) {
                chosen = Some((ex, sym_y));
                break 'outer;
            }
        }
    }

    // Secondary relaxed pass: if tight inside a dense side, try closer 3.81 mm horizontal step too.
    if chosen.is_none() && neighbor_blocks {
        let ex = snap_127(pin.x + pin.outward_dx * 3.81);
        let sym_y = snap_127(pin.y + dir_sign * 2.54);
        let segs = [((pin.x, pin.y), (ex, pin.y)), ((ex, pin.y), (ex, sym_y))];
        let gbox = power_glyph_bounds(rail, ex, sym_y);
        if candidate_is_clear(
            bounds,
            &segs,
            gbox,
            &comp.reference,
            &owner_nums,
            placed_parts,
            existing_wires,
            power_obstacles,
        ) {
            chosen = Some((ex, sym_y));
        }
    }

    let Some((ex, sym_y)) = chosen else { return Ok(false); };

    nodes.push(wire_sexpr(pin.x, pin.y, ex, pin.y));
    existing_wires.push((pin.x, pin.y, ex, pin.y));
    nodes.push(wire_sexpr(ex, pin.y, ex, sym_y));
    existing_wires.push((ex, pin.y, ex, sym_y));
    place_power_symbol(top_items, sym_dir, rail, ex, sym_y, pwr_ctr)?;
    power_obstacles.push(power_glyph_bounds(rail, ex, sym_y));
    Ok(true)
}

/// Routes an opposite-side power/GND pin (GND on TOP edge or Supply on BOTTOM edge)
/// with a clean 3-segment escape elbow clear of the component body so Supply STILL points UP
/// and GND STILL points DOWN without crossing its own wire.
#[allow(clippy::too_many_arguments)]
pub(super) fn route_opposite_side_power_escape(
    top_items: &mut Vec<Value>,
    sym_dir: &Path,
    bounds: [f64; 4],
    comp: &PlacedComponentInfo,
    pin: &PlacedPinWorld,
    rail: &str,
    placed_parts: &[(&DeclarativeComponentSpec, PlacedComponentInfo, BlockLane)],
    existing_wires: &mut Vec<(f64, f64, f64, f64)>,
    power_obstacles: &mut Vec<Bounds>,
    nodes: &mut Vec<String>,
    pwr_ctr: &mut usize,
) -> Result<bool, String> {
    let ground = is_ground_rail(rail);
    let body = component_body_aabb(comp);
    let exit_y = snap_127(pin.y + pin.outward_dy * 2.54);
    let true_dir = if ground { 1.0 } else { -1.0 };
    let owner_nums = [pin.pin_number.as_str()];

    // 1. Gather all peer components/pins on this same rail within the block
    // to establish true spatial relativity (where destination components or peers sit).
    let mut peer_points = Vec::new();
    for (spec_other, other_comp, _) in placed_parts {
        if other_comp.reference == comp.reference {
            continue;
        }
        for other_p in &other_comp.pins {
            let mapped = pin_mapped_net(spec_other, &other_p.pin_number, &other_p.pin_name);
            if mapped == rail {
                peer_points.push((other_p.x, other_p.y));
            }
        }
    }

    // 2. Determine relative target anchor (nearest peer on this rail, or open block center)
    let (target_ref_x, target_ref_y) = if let Some(nearest) = peer_points.iter().min_by(|a, b| {
        let d_a = (a.0 - pin.x).hypot(a.1 - pin.y);
        let d_b = (b.0 - pin.x).hypot(b.1 - pin.y);
        d_a.total_cmp(&d_b)
    }) {
        (nearest.0, Some(nearest.1))
    } else {
        let block_mid_x = (bounds[0] + bounds[2]) * 0.5;
        (block_mid_x, None)
    };

    let rel_dx = target_ref_x - pin.x;

    // 3. Dynamically score lateral escape directions (+1.0 for RIGHT, -1.0 for LEFT) based on:
    //    - Relativity to target: positive reward for heading toward the destination/peer
    //    - Pin avoidance: strong penalty for stepping across pin banks on this component
    //    - Spatial clearance: distance to neighbor components and block boundaries
    let score_lateral_side = |side: f64| -> f64 {
        let mut score = 0.0;
        // Direction toward target / peers
        if rel_dx.abs() > 0.5 {
            if rel_dx * side > 0.0 {
                score += 50.0;
            } else {
                score -= 30.0;
            }
        } else {
            // If vertically aligned, prefer heading toward larger block boundary clearance
            let boundary_margin = if side > 0.0 { bounds[2] - body.2 } else { body.0 - bounds[0] };
            score += boundary_margin * 2.0;
        }

        // Avoid sides with outgoing pin stubs / net labels on the owning component
        let pins_on_side = comp.pins.iter().filter(|p| {
            if side > 0.0 { p.outward_dx > 0.5 } else { p.outward_dx < -0.5 }
        }).count();
        score -= pins_on_side as f64 * 20.0;

        // Clearance to nearest neighbor component on this side
        let mut min_neighbor_dist = if side > 0.0 { bounds[2] - body.2 } else { body.0 - bounds[0] };
        for (_, other, _) in placed_parts {
            if other.reference == comp.reference { continue; }
            let ob = component_body_aabb(other);
            if side > 0.0 && ob.0 >= body.2 {
                min_neighbor_dist = min_neighbor_dist.min(ob.0 - body.2);
            } else if side < 0.0 && ob.2 <= body.0 {
                min_neighbor_dist = min_neighbor_dist.min(body.0 - ob.2);
            }
        }
        score += min_neighbor_dist * 2.5;
        score
    };

    let score_left = score_lateral_side(-1.0);
    let score_right = score_lateral_side(1.0);

    let side_order = if score_right > score_left {
        [1.0_f64, -1.0]
    } else {
        [-1.0_f64, 1.0]
    };

    let mut chosen: Option<(f64, f64)> = None;
    'search: for side in side_order {
        let clear_edge = if side > 0.0 {
            (body.2 + 2.54).max(pin.x + 5.08)
        } else {
            (body.0 - 2.54).min(pin.x - 5.08)
        };
        for step in 0..8 {
            let ex = snap_127(clear_edge + side * (step as f64 * 2.54));
            let compact_y = snap_127(exit_y + true_dir * 5.08);
            let body_clear_y = if ground {
                snap_127(body.3 + 2.54)
            } else {
                snap_127(body.1 - 2.54)
            };
            let mut candidate_ys = vec![compact_y, body_clear_y, snap_127(body_clear_y + true_dir * 2.54)];
            if let Some(ty) = target_ref_y {
                let snap_ty = snap_127(ty);
                if (snap_ty - exit_y) * true_dir > 0.0 {
                    candidate_ys.insert(0, snap_ty);
                }
            }
            for sym_y in candidate_ys {
                let segs = [
                    ((pin.x, pin.y), (pin.x, exit_y)),
                    ((pin.x, exit_y), (ex, exit_y)),
                    ((ex, exit_y), (ex, sym_y)),
                ];
                let gbox = power_glyph_bounds(rail, ex, sym_y);
                if candidate_is_clear(
                    bounds,
                    &segs,
                    gbox,
                    &comp.reference,
                    &owner_nums,
                    placed_parts,
                    existing_wires,
                    power_obstacles,
                ) {
                    chosen = Some((ex, sym_y));
                    break 'search;
                }
            }
        }
    }

    if let Some((ex, sym_y)) = chosen {
        nodes.push(wire_sexpr(pin.x, pin.y, pin.x, exit_y));
        existing_wires.push((pin.x, pin.y, pin.x, exit_y));
        nodes.push(wire_sexpr(pin.x, exit_y, ex, exit_y));
        existing_wires.push((pin.x, exit_y, ex, exit_y));
        nodes.push(wire_sexpr(ex, exit_y, ex, sym_y));
        existing_wires.push((ex, exit_y, ex, sym_y));
        place_power_symbol(top_items, sym_dir, rail, ex, sym_y, pwr_ctr)?;
        power_obstacles.push(power_glyph_bounds(rail, ex, sym_y));
        return Ok(true);
    }
    Ok(false)
}

//! Exact schematic component sizing and gap-enforced non-overlapping placement.
//!
//! Computes true component envelopes combining drawn library graphics, rotated
//! pin tips, Ref/Value text clearance, per-side wire-stub + net-label lengths,
//! and explicit inter-component safety gaps on the 2.54 mm KiCad grid.

use super::sch_ast::compute_world_pins;
use super::sch_block_classify::{is_rail, pin_mapped_net, BlockLane, ClassifiedComponent};
use super::sch_block_engine::DeclarativeComponentSpec;
use super::sch_block_grid::{ceil_grid, floor_grid, snap_grid, KICAD_GRID_MM};
use super::sch_block_orient::solve_component_angle;
use super::sch_block_topology::{
    analyze_symbol_profile, violates_min_p2p_spacing, ConnectedPinAnchor, MIN_P2P_WIRE_MM,
};
use super::sch_label_fields::drawn_body;
use super::sch_label_router::{net_label_width_mm, RectBox};
use super::sch_layout::{overlaps as bounds_overlaps, Bounds};
use super::sym_lib::SymbolDetail;
use std::collections::{BTreeMap, BTreeSet};

/// Minimum physical clearance between component bodies (1 KiCad grid step = 2.54 mm / 100 mil).
pub(super) const COMPONENT_GAP_MM: f64 = KICAD_GRID_MM;
/// Minimum clearance corridor around component bodies when wires route around boundaries (2.54 mm).
pub(super) const WIRE_BODY_GAP_MM: f64 = KICAD_GRID_MM;
/// Minimum left/right/bottom margin between centered block content and block frame border (5.08 mm).
pub(super) const BLOCK_SIDE_MARGIN_MM: f64 = 5.08;
/// Minimum top margin below the block heading before any component, wire, or label (12.7 mm = 5 grid steps).
pub(super) const BLOCK_HEADER_MARGIN_MM: f64 = 12.7;

/// Complete local-space bounding geometry of a symbol at a specific rotation angle.
#[derive(Debug, Clone, Copy)]
pub(super) struct ComponentEnvelope {
    /// Tight visual body + pin-tip extents relative to `(0, 0)`.
    pub body_min_x: f64,
    pub body_max_x: f64,
    pub body_min_y: f64,
    pub body_max_y: f64,
    /// Full placement clearance box including Ref/Value text, connected wire-stub
    /// and net-label lengths on each pin side, and mandatory safety gap.
    pub clear_min_x: f64,
    pub clear_max_x: f64,
    pub clear_min_y: f64,
    pub clear_max_y: f64,
}

impl ComponentEnvelope {
    pub(super) fn body_aabb_at(&self, cx: f64, cy: f64) -> Bounds {
        (
            cx + self.body_min_x,
            cy + self.body_min_y,
            cx + self.body_max_x,
            cy + self.body_max_y,
        )
    }

    pub(super) fn clearance_aabb_at(&self, cx: f64, cy: f64) -> Bounds {
        (
            cx + self.clear_min_x,
            cy + self.clear_min_y,
            cx + self.clear_max_x,
            cy + self.clear_max_y,
        )
    }

    pub(super) fn left_reach(&self) -> f64 {
        (-self.clear_min_x).max(KICAD_GRID_MM)
    }

    pub(super) fn right_reach(&self) -> f64 {
        self.clear_max_x.max(KICAD_GRID_MM)
    }
}

/// Computes exact drawn-body, pin-tip, Ref/Value text, and per-side wire+label length
/// envelope for `spec` at `angle` degrees.
pub(super) fn compute_component_envelope(
    spec: &DeclarativeComponentSpec,
    detail: &SymbolDetail,
    angle: f64,
) -> ComponentEnvelope {
    compute_component_envelope_with_direct_nets(spec, detail, angle, None)
}

/// Computes exact envelope treating label-terminated pins as full chevron footprints on grid,
/// while keeping directly wire-connected intra-batch pins tight (`5.08 mm`) for short wires.
pub(super) fn compute_component_envelope_with_direct_nets(
    spec: &DeclarativeComponentSpec,
    detail: &SymbolDetail,
    angle: f64,
    direct_wire_nets: Option<&BTreeSet<String>>,
) -> ComponentEnvelope {
    let mirror = spec.mirror.as_deref();
    let pins = compute_world_pins(&detail.pins, 0.0, 0.0, angle, mirror);
    let mut b_min_x = f64::INFINITY;
    let mut b_max_x = f64::NEG_INFINITY;
    let mut b_min_y = f64::INFINITY;
    let mut b_max_y = f64::NEG_INFINITY;

    for raw_entry in &detail.raw_lib_symbols_entries {
        if let Ok(val) = lexpr::from_str(raw_entry) {
            if let Some(RectBox {
                min_x,
                min_y,
                max_x,
                max_y,
            }) = drawn_body(&val, 1, 0.0, 0.0, angle, mirror)
            {
                b_min_x = b_min_x.min(min_x);
                b_max_x = b_max_x.max(max_x);
                b_min_y = b_min_y.min(min_y);
                b_max_y = b_max_y.max(max_y);
            }
        }
    }

    for p in &pins {
        b_min_x = b_min_x.min(p.x);
        b_max_x = b_max_x.max(p.x);
        b_min_y = b_min_y.min(p.y);
        b_max_y = b_max_y.max(p.y);
    }

    if !b_min_x.is_finite() {
        b_min_x = -2.54;
        b_max_x = 2.54;
        b_min_y = -2.54;
        b_max_y = 2.54;
    }

    let max_text_chars = spec
        .reference
        .chars()
        .count()
        .max(spec.value.chars().count()) as f64;
    let text_half_w = (max_text_chars * 0.58 + 1.27).clamp(2.54, 12.7);
    let mut c_min_x = b_min_x.min(-text_half_w) - COMPONENT_GAP_MM;
    let mut c_max_x = b_max_x.max(text_half_w) + COMPONENT_GAP_MM;
    let mut c_min_y = b_min_y - 3.81;
    let mut c_max_y = b_max_y + 3.81;

    let mut left_pins = 0usize;
    let mut right_pins = 0usize;
    let mut top_pins = 0usize;
    let mut bot_pins = 0usize;
    for p in &pins {
        let net = pin_mapped_net(spec, &p.pin_number, &p.pin_name);
        if net.is_empty() || net.eq_ignore_ascii_case("NC") {
            continue;
        }
        let is_power = is_rail(net);
        let is_direct_wire = direct_wire_nets.is_some_and(|set| set.contains(net));
        let reach = if is_power {
            6.35
        } else if is_direct_wire {
            5.08
        } else {
            super::sch_block_batches::label_component_span_mm(net)
        };
        if p.outward_dx < -0.5 {
            left_pins += 1;
            let stagger = if left_pins > 2 && !is_power { 2.54 } else { 0.0 };
            c_min_x = c_min_x.min(p.x - reach - stagger);
        } else if p.outward_dx > 0.5 {
            right_pins += 1;
            let stagger = if right_pins > 2 && !is_power { 2.54 } else { 0.0 };
            c_max_x = c_max_x.max(p.x + reach + stagger);
        } else if p.outward_dy < -0.5 {
            top_pins += 1;
            let stair = (top_pins.min(4) as f64) * 2.54;
            c_min_y = c_min_y.min(p.y - (if is_power { 5.08 } else { 3.81 + stair }));
        } else if p.outward_dy > 0.5 {
            bot_pins += 1;
            let stair = (bot_pins.min(4) as f64) * 2.54;
            c_max_y = c_max_y.max(p.y + (if is_power { 5.08 } else { 3.81 + stair }));
        }
    }

    // 3-sided and 4-sided ICs need dedicated multi-side corridors so adjacent bundles
    // and rail rows never collide with top/bottom/side pin fanouts or stair labels.
    let profile = analyze_symbol_profile(detail, angle, mirror);
    if profile.is_four_sided() {
        c_min_x -= KICAD_GRID_MM;
        c_max_x += KICAD_GRID_MM;
        c_min_y -= KICAD_GRID_MM * 2.0;
        c_max_y += KICAD_GRID_MM * 2.0;
    } else if profile.active_sides == 3 && profile.has_vertical_pins() {
        if profile.top_count > 0 {
            c_min_y -= KICAD_GRID_MM;
        }
        if profile.bottom_count > 0 {
            c_max_y += KICAD_GRID_MM;
        }
    }

    ComponentEnvelope {
        body_min_x: b_min_x,
        body_max_x: b_max_x,
        body_min_y: b_min_y,
        body_max_y: b_max_y,
        clear_min_x: c_min_x,
        clear_max_x: c_max_x,
        clear_min_y: c_min_y,
        clear_max_y: c_max_y,
    }
}

/// Deterministic `2.54 mm`-grid non-overlapping position finder.
/// Guarantees that the candidate's body+gap NEVER overlaps any already-placed component,
/// first preferring full wire/label clearance separation, then falling back to strict
/// body + `COMPONENT_GAP_MM` separation inside `[ax1, ay1, ax2, ay2]`.
pub(super) fn find_non_overlapping_pos(
    preferred_x: f64,
    preferred_y: f64,
    env: ComponentEnvelope,
    placed_bodies: &[Bounds],
    placed_clearances: &[Bounds],
    allowed: [f64; 4],
) -> Option<[f64; 2]> {
    find_non_overlapping_pos_with_p2p(
        preferred_x,
        preferred_y,
        env,
        placed_bodies,
        placed_clearances,
        allowed,
        None,
    )
}

/// Non-overlapping 2.54 mm grid finder that also enforces minimum point-to-point grid wire
/// separation (`MIN_P2P_WIRE_MM` / `MIN_VERTICAL_P2P_MM`) against connected same-net pins.
#[allow(clippy::too_many_arguments)]
pub(super) fn find_non_overlapping_pos_with_p2p(
    preferred_x: f64,
    preferred_y: f64,
    env: ComponentEnvelope,
    placed_bodies: &[Bounds],
    placed_clearances: &[Bounds],
    allowed: [f64; 4],
    p2p_ctx: Option<(&DeclarativeComponentSpec, &SymbolDetail, f64, &[ConnectedPinAnchor])>,
) -> Option<[f64; 2]> {
    let [ax1, ay1, ax2, ay2] = allowed;
    let min_cx = ceil_grid(ax1 - env.body_min_x + COMPONENT_GAP_MM);
    let max_cx = floor_grid(ax2 - env.body_max_x - COMPONENT_GAP_MM);
    let min_cy = ceil_grid(ay1 - env.body_min_y + COMPONENT_GAP_MM);
    let max_cy = floor_grid(ay2 - env.body_max_y - COMPONENT_GAP_MM);
    if min_cx > max_cx || min_cy > max_cy {
        return None;
    }

    let start_x = snap_grid(preferred_x.clamp(min_cx, max_cx)).clamp(min_cx, max_cx);
    let start_y = snap_grid(preferred_y.clamp(min_cy, max_cy)).clamp(min_cy, max_cy);

    let check = |cx: f64, cy: f64, strict_clearance: bool, enforce_p2p: bool| -> bool {
        if cx < min_cx - 0.01 || cx > max_cx + 0.01 || cy < min_cy - 0.01 || cy > max_cy + 0.01 {
            return false;
        }
        let body = env.body_aabb_at(cx, cy);
        if placed_bodies
            .iter()
            .any(|&other| bounds_overlaps(body, other, COMPONENT_GAP_MM))
        {
            return false;
        }
        if enforce_p2p {
            if let Some((spec, detail, angle, anchors)) = p2p_ctx {
                if violates_min_p2p_spacing(spec, detail, cx, cy, angle, anchors) {
                    return false;
                }
            }
        }
        if strict_clearance {
            let clear = env.clearance_aabb_at(cx, cy);
            if placed_clearances
                .iter()
                .any(|&other| bounds_overlaps(clear, other, 0.25))
            {
                return false;
            }
        }
        true
    };

    for (strict, enforce_p2p) in [(true, true), (false, true), (false, false)] {
        if check(start_x, start_y, strict, enforce_p2p) {
            return Some([start_x, start_y]);
        }
        // 1. Pure vertical shifts along the column (preserving exact X alignment)
        // so multi-component columns in a lane never zigzag or wander sideways.
        for step in 1_i32..=24 {
            let delta = step as f64 * KICAD_GRID_MM;
            for cy in [snap_grid(start_y + delta), snap_grid(start_y - delta)] {
                if check(start_x, cy, strict, enforce_p2p) {
                    return Some([start_x, cy]);
                }
            }
        }
        // 2. Pure horizontal shifts along the row (preserving exact Y alignment)
        // so components along a common rail or stage datum stay collinear.
        for step in 1_i32..=24 {
            let delta = step as f64 * KICAD_GRID_MM;
            for cx in [snap_grid(start_x + delta), snap_grid(start_x - delta)] {
                if check(cx, start_y, strict, enforce_p2p) {
                    return Some([cx, start_y]);
                }
            }
        }
        // 3. Diagonal / off-axis shifts as a strict fallback only.
        for radius in 1_i32..=40 {
            for dx in -radius..=radius {
                let rem = radius - dx.abs();
                let dy_list: &[i32] = if rem == 0 { &[0] } else { &[-rem, rem] };
                for &dy in dy_list {
                    let cx = snap_grid(start_x + dx as f64 * KICAD_GRID_MM);
                    let cy = snap_grid(start_y + dy as f64 * KICAD_GRID_MM);
                    if check(cx, cy, strict, enforce_p2p) {
                        return Some([cx, cy]);
                    }
                }
            }
        }
    }
    None
}

/// Computes centered left-to-right stage column X coordinates accounting for every
/// component's exact body size, wire-stub & net-label length, and inter-column gap.
pub(super) fn compute_stage_columns(
    active_stages: &[(BlockLane, &[&ClassifiedComponent<'_>])],
    upstream_nets: &BTreeSet<String>,
    downstream_nets: &BTreeSet<String>,
    mid_x: f64,
    inner_w: f64,
) -> BTreeMap<BlockLane, f64> {
    compute_stage_columns_with_direct_nets(active_stages, upstream_nets, downstream_nets, mid_x, inner_w, None)
}

/// Wire-vs-label-aware stage column solver: adjacent directly-wired columns pack cleanly without
/// reserving redundant net-label widths on internal wires.
pub(super) fn compute_stage_columns_with_direct_nets(
    active_stages: &[(BlockLane, &[&ClassifiedComponent<'_>])],
    upstream_nets: &BTreeSet<String>,
    downstream_nets: &BTreeSet<String>,
    mid_x: f64,
    inner_w: f64,
    direct_wire_nets: Option<&BTreeSet<String>>,
) -> BTreeMap<BlockLane, f64> {
    let mut stage_xs = BTreeMap::new();
    let n = active_stages.len();
    if n == 0 {
        return stage_xs;
    }
    if n == 1 {
        stage_xs.insert(active_stages[0].0, mid_x);
        return stage_xs;
    }
    let reaches: Vec<(f64, f64, f64, f64)> = active_stages
        .iter()
        .map(|(lane, items)| {
            let mut max_l = 5.08_f64;
            let mut max_r = 5.08_f64;
            let mut body_l = 2.54_f64;
            let mut body_r = 2.54_f64;
            for item in *items {
                let ang = solve_component_angle(
                    item.spec,
                    &item.detail,
                    *lane,
                    upstream_nets,
                    downstream_nets,
                );
                let env = compute_component_envelope_with_direct_nets(item.spec, &item.detail, ang, direct_wire_nets);
                max_l = max_l.max(env.left_reach());
                max_r = max_r.max(env.right_reach());
                body_l = body_l.max((-env.body_min_x).max(KICAD_GRID_MM));
                body_r = body_r.max(env.body_max_x.max(KICAD_GRID_MM));
            }
            (max_l, max_r, body_l, body_r)
        })
        .collect();
    let mut rel_x = vec![0.0_f64; n];
    let mut min_p2p_rel = vec![0.0_f64; n];
    for i in 1..n {
        let min_gap = reaches[i - 1].1 + reaches[i].0 + MIN_P2P_WIRE_MM.max(COMPONENT_GAP_MM);
        let floor_p2p = reaches[i - 1].3 + reaches[i].2 + MIN_P2P_WIRE_MM;
        rel_x[i] = rel_x[i - 1] + ceil_grid(min_gap.max(15.24));
        min_p2p_rel[i] = min_p2p_rel[i - 1] + ceil_grid(floor_p2p.max(12.7));
    }
    let natural_span = rel_x[n - 1].max(1.0);
    let floor_span = min_p2p_rel[n - 1].max(1.0);
    let target_span = natural_span.min(inner_w.max(floor_span));
    let scale = if natural_span > target_span {
        target_span / natural_span
    } else {
        1.0
    };
    let start_x = snap_grid(mid_x - target_span * 0.5);
    let mut prev_x = f64::NEG_INFINITY;
    for (idx, (lane, _)) in active_stages.iter().enumerate() {
        let mut cx = snap_grid(start_x + rel_x[idx] * scale);
        if idx > 0 {
            let min_allowed = ceil_grid(prev_x + reaches[idx - 1].3 + reaches[idx].2 + MIN_P2P_WIRE_MM);
            cx = cx.max(min_allowed);
        }
        prev_x = cx;
        stage_xs.insert(*lane, cx);
    }
    stage_xs
}

/// Clamps a component's preferred X coordinate so every connected horizontal pin plus
/// its net-label lane fits strictly inside `[bx1, bx2]` on the 2.54 mm grid.
pub(super) fn clamp_x_for_pins(
    c: &DeclarativeComponentSpec,
    detail: &SymbolDetail,
    angle: f64,
    preferred_x: f64,
    bx1: f64,
    bx2: f64,
) -> Result<f64, String> {
    let mut min_x = bx1 + 3.81;
    let mut max_x = bx2 - 3.81;
    for pin in compute_world_pins(&detail.pins, 0.0, 0.0, angle, c.mirror.as_deref()) {
        let net = pin_mapped_net(c, &pin.pin_number, &pin.pin_name);
        if net.is_empty() || net.eq_ignore_ascii_case("NC") {
            continue;
        }
        let lane_w = 11.43 + net_label_width_mm(net);
        if pin.outward_dx < -0.5 {
            min_x = min_x.max(bx1 + 2.54 + lane_w - pin.x);
        } else if pin.outward_dx > 0.5 {
            max_x = max_x.min(bx2 - 2.54 - lane_w - pin.x);
        }
    }
    let min_x = ceil_grid(min_x);
    let max_x = floor_grid(max_x);
    if min_x > max_x {
        return Err(format!("{} needs more horizontal routing space.", c.reference));
    }
    Ok(snap_grid(preferred_x.clamp(min_x, max_x)).clamp(min_x, max_x))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn non_overlapping_pos_steps_off_occupied_body() {
        let env = ComponentEnvelope {
            body_min_x: -5.08,
            body_max_x: 5.08,
            body_min_y: -5.08,
            body_max_y: 5.08,
            clear_min_x: -10.16,
            clear_max_x: 10.16,
            clear_min_y: -7.62,
            clear_max_y: 7.62,
        };
        let occupied = vec![(44.92, 44.92, 55.08, 55.08)];
        let placed = find_non_overlapping_pos(
            50.8,
            50.8,
            env,
            &occupied,
            &occupied,
            [12.7, 12.7, 149.86, 101.6],
        )
        .expect("should find clear grid slot");
        let new_body = env.body_aabb_at(placed[0], placed[1]);
        assert!(!bounds_overlaps(new_body, occupied[0], COMPONENT_GAP_MM - 0.01));
    }
}

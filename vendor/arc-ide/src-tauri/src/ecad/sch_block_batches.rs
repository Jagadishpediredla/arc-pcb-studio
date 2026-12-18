//! Wire-connected batch partitioning, net-label footprint accounting, and strict
//! X-line / Y-line grid alignment for intra-block KiCad schematic synthesis.
//!
//! Treats every labeled boundary net (chevron label + stub) as a first-class grid
//! element alongside physical symbols while keeping directly wire-connected components
//! compactly snapped onto shared horizontal Y-lines and vertical X-lines.

use super::sch_ast::{compute_world_pins, PlacedComponentInfo};
use super::sch_block_classify::{
    is_ground_rail, is_rail, is_supply_rail, pin_mapped_net, BlockLane, ClassifiedComponent,
};
use super::sch_block_engine::DeclarativeComponentSpec;
use super::sch_block_geometry::{ComponentEnvelope, COMPONENT_GAP_MM};
use super::sch_block_grid::{ceil_grid, snap_grid, symbol_extents_at_angle, KICAD_GRID_MM};
use super::sch_block_orient::solve_component_angle;
use super::sch_block_topology::{ConnectedPinAnchor, MIN_P2P_WIRE_MM, MIN_VERTICAL_P2P_MM};
use super::sch_label_router::net_label_width_mm;
use super::sch_layout::{overlaps as bounds_overlaps, Bounds};
use super::sym_lib::SymbolDetail;
use std::collections::{BTreeMap, BTreeSet, VecDeque};

/// A vertical 2-part micro-batch sharing one internal signal node (e.g. `R + LED -> GND`,
/// `R_pullup + SW -> GND`, `R + C -> GND`) locked onto a single crisp X-line.
#[derive(Debug, Clone)]
pub(super) struct VerticalMicroBatch<'a> {
    pub top: &'a ClassifiedComponent<'a>,
    pub bot: &'a ClassifiedComponent<'a>,
    pub shared_net: String,
    pub top_lane: BlockLane,
    pub bot_lane: BlockLane,
}

/// A wire-connected sub-circuit inside a schematic block (parts linked directly by internal
/// signal wires, separated from other batches by net labels or power rails).
#[derive(Debug, Clone)]
#[allow(dead_code)]
pub(super) struct WireBatch {
    pub batch_id: usize,
    pub member_refs: Vec<String>,
    pub internal_wire_nets: BTreeSet<String>,
    pub boundary_label_nets: BTreeSet<String>,
    pub has_main_anchor: bool,
}

/// Complete intra-block batch analysis feeding `sch_block_placer`.
#[allow(dead_code)]
pub(super) struct BlockBatchPlan<'a> {
    /// Strictly internal 2..=3-pin signal nets routed as direct orthogonal wires
    /// (never bloated with fake net-label widths during stage/column spacing).
    pub direct_wire_nets: BTreeSet<String>,
    /// Partitioned wire-connected batches (primary anchor batch first, then label-separated).
    pub batches: Vec<WireBatch>,
    /// Component reference -> deterministic batch index for clean batch ordering.
    pub ref_to_batch: BTreeMap<String, usize>,
    /// Vertical 2-part micro-batches not already claimed by dividers/crystals/reset ladders.
    pub vertical_batches: Vec<VerticalMicroBatch<'a>>,
    /// References claimed by `vertical_batches` so generic lane loops don't scatter them.
    pub claimed_refs: BTreeSet<String>,
}

fn two_pin_active_nets<'a>(spec: &'a DeclarativeComponentSpec) -> Option<(&'a str, &'a str)> {
    let nets: Vec<&str> = spec
        .pins
        .values()
        .map(|s| s.trim())
        .filter(|n| !n.is_empty() && !n.eq_ignore_ascii_case("NC"))
        .collect();
    if nets.len() == 2 { Some((nets[0], nets[1])) } else { None }
}

fn is_led_or_diode(spec: &DeclarativeComponentSpec) -> bool {
    let r = spec.reference.trim().to_ascii_uppercase();
    let lib = spec.lib_id.to_ascii_lowercase();
    r.starts_with("LED") || r.starts_with('D') || lib.contains("led") || lib.contains(":d_") || lib.ends_with(":d")
}

fn is_switch_like(spec: &DeclarativeComponentSpec) -> bool {
    let r = spec.reference.trim().to_ascii_uppercase();
    let lib = spec.lib_id.to_ascii_lowercase();
    r.starts_with("SW") || r.starts_with("BTN") || lib.contains("switch") || lib.contains("sw_")
}

fn is_passive_top(spec: &DeclarativeComponentSpec) -> bool {
    let r = spec.reference.trim().to_ascii_uppercase();
    let lib = spec.lib_id.to_ascii_lowercase();
    r.starts_with('R') || r.starts_with("FB") || r.starts_with('L') || r.starts_with('F')
        || lib.ends_with(":r") || lib.ends_with(":r_small") || lib.ends_with(":r_us") || lib.ends_with(":l")
}

fn is_cap_like(spec: &DeclarativeComponentSpec) -> bool {
    let r = spec.reference.trim().to_ascii_uppercase();
    let lib = spec.lib_id.to_ascii_lowercase();
    r.starts_with('C') || lib.ends_with(":c") || lib.ends_with(":c_small") || lib.contains(":c_polarized")
}

/// Rendered horizontal grid footprint of a label-terminated pin (chevron label treated as a
/// first-class component block on the 2.54 mm grid).
pub(super) fn label_component_span_mm(net: &str) -> f64 {
    ceil_grid(3.81 + net_label_width_mm(net).min(17.78) + KICAD_GRID_MM)
}

/// Partitions a schematic block into wire-connected batches (separated by net labels / rails)
/// and extracts vertical 2-part micro-batches (`R+LED`, `R+SW`, `R+C`) locked onto shared X-lines.
pub(super) fn partition_wire_batches<'a>(
    classified: &'a [ClassifiedComponent<'a>],
    cross_block_nets: Option<&BTreeSet<String>>,
    already_claimed: &BTreeSet<String>,
) -> BlockBatchPlan<'a> {
    let n = classified.len();
    let mut net_members: BTreeMap<String, Vec<usize>> = BTreeMap::new();
    let mut net_pin_deg: BTreeMap<String, usize> = BTreeMap::new();

    for (idx, item) in classified.iter().enumerate() {
        for raw in item.spec.pins.values() {
            let t = raw.trim();
            if t.is_empty() || t.eq_ignore_ascii_case("NC") || is_rail(t) {
                continue;
            }
            *net_pin_deg.entry(t.to_string()).or_default() += 1;
            let entry = net_members.entry(t.to_string()).or_default();
            if entry.last().copied() != Some(idx) {
                entry.push(idx);
            }
        }
    }

    let mut direct_wire_nets = BTreeSet::new();
    for (net, members) in &net_members {
        let deg = net_pin_deg.get(net).copied().unwrap_or(0);
        let is_cross = cross_block_nets.is_some_and(|ext| ext.contains(net));
        if members.len() >= 2 && (2..=3).contains(&deg) && !is_cross {
            direct_wire_nets.insert(net.clone());
        }
    }

    let mut adj: Vec<Vec<usize>> = vec![Vec::new(); n];
    for (net, members) in &net_members {
        let deg = net_pin_deg.get(net).copied().unwrap_or(0);
        if members.len() < 2 || deg > 4 || (!direct_wire_nets.contains(net) && members.len() > 2) {
            continue;
        }
        for i in 0..members.len() {
            for j in (i + 1)..members.len() {
                adj[members[i]].push(members[j]);
                adj[members[j]].push(members[i]);
            }
        }
    }

    let mut visited = vec![false; n];
    let mut raw_batches: Vec<(bool, usize, Vec<usize>)> = Vec::new();
    for start in 0..n {
        if visited[start] { continue; }
        let mut q = VecDeque::from([start]);
        let mut comp = Vec::new();
        visited[start] = true;
        while let Some(u) = q.pop_front() {
            comp.push(u);
            for &v in &adj[u] {
                if !visited[v] {
                    visited[v] = true;
                    q.push_back(v);
                }
            }
        }
        comp.sort_unstable();
        let has_anchor = comp.iter().any(|&i| {
            matches!(classified[i].lane, BlockLane::MainIc | BlockLane::Input | BlockLane::Output)
        });
        raw_batches.push((has_anchor, comp.len(), comp));
    }

    raw_batches.sort_by(|a, b| {
        b.0.cmp(&a.0).then_with(|| b.1.cmp(&a.1)).then_with(|| a.2.first().cmp(&b.2.first()))
    });

    let mut batches = Vec::with_capacity(raw_batches.len());
    let mut ref_to_batch = BTreeMap::new();
    for (batch_id, (has_main_anchor, _, members)) in raw_batches.into_iter().enumerate() {
        let mut internal_wire_nets = BTreeSet::new();
        let mut boundary_label_nets = BTreeSet::new();
        let mut member_refs = Vec::with_capacity(members.len());
        for &idx in &members {
            let r = classified[idx].spec.reference.clone();
            ref_to_batch.insert(r.clone(), batch_id);
            member_refs.push(r);
            for raw in classified[idx].spec.pins.values() {
                let net = raw.trim();
                if net.is_empty() || net.eq_ignore_ascii_case("NC") || is_rail(net) { continue; }
                if direct_wire_nets.contains(net) {
                    internal_wire_nets.insert(net.to_string());
                } else {
                    boundary_label_nets.insert(net.to_string());
                }
            }
        }
        batches.push(WireBatch {
            batch_id,
            member_refs,
            internal_wire_nets,
            boundary_label_nets,
            has_main_anchor,
        });
    }

    // Detect vertical 2-part micro-batches: R/L/F -> shared_net -> LED/D/SW/C -> GND.
    let mut claimed_refs = BTreeSet::new();
    let mut vertical_batches = Vec::new();
    for top in classified {
        if already_claimed.contains(&top.spec.reference)
            || claimed_refs.contains(&top.spec.reference)
            || top.spec.at_mm.is_some()
            || top.spec.grid_col.is_some()
            || top.detail.pins.len() != 2
            || !is_passive_top(top.spec)
        {
            continue;
        }
        let Some((na, nb)) = two_pin_active_nets(top.spec) else { continue };
        if is_ground_rail(na) || is_ground_rail(nb) { continue; }
        for (shared_net, top_is_supply) in [(nb, is_supply_rail(na)), (na, is_supply_rail(nb))] {
            if is_rail(shared_net) { continue; }
            let deg = net_pin_deg.get(shared_net).copied().unwrap_or(0);
            if !(2..=3).contains(&deg) { continue; }
            let bot = classified.iter().find(|c| {
                c.spec.reference != top.spec.reference
                    && !already_claimed.contains(&c.spec.reference)
                    && !claimed_refs.contains(&c.spec.reference)
                    && c.spec.at_mm.is_none()
                    && c.spec.grid_col.is_none()
                    && c.detail.pins.len() == 2
                    && (is_led_or_diode(c.spec) || is_switch_like(c.spec) || (top_is_supply && is_cap_like(c.spec)))
                    && two_pin_active_nets(c.spec).is_some_and(|(ca, cb)| {
                        (ca == shared_net && is_ground_rail(cb)) || (cb == shared_net && is_ground_rail(ca))
                    })
            });
            if let Some(bot) = bot {
                claimed_refs.insert(top.spec.reference.clone());
                claimed_refs.insert(bot.spec.reference.clone());
                vertical_batches.push(VerticalMicroBatch {
                    top,
                    bot,
                    shared_net: shared_net.to_string(),
                    top_lane: if top_is_supply { BlockLane::PullUp } else { BlockLane::Shunt },
                    bot_lane: BlockLane::Shunt,
                });
                break;
            }
        }
    }

    BlockBatchPlan {
        direct_wire_nets,
        batches,
        ref_to_batch,
        vertical_batches,
        claimed_refs,
    }
}

/// Computes grid-snapped `(x, top_cy, bot_cy, top_ang, bot_ang)` for a vertical 2-part
/// micro-batch, locking both symbols onto an exact shared X-line beside any driving pin.
/// Computes grid-snapped horizontal pitch for a label-separated vertical micro-batch,
/// treating any external net labels on its top/bottom parts as real layout components.
pub(super) fn vertical_batch_pitch_mm(batch: &VerticalMicroBatch<'_>, direct_wire_nets: &BTreeSet<String>) -> f64 {
    let mut max_label_span = 0.0_f64;
    for spec in [batch.top.spec, batch.bot.spec] {
        for raw in spec.pins.values() {
            let n = raw.trim();
            if !n.is_empty() && !n.eq_ignore_ascii_case("NC") && !is_rail(n) && !direct_wire_nets.contains(n) {
                max_label_span = max_label_span.max(label_component_span_mm(n));
            }
        }
    }
    ceil_grid((12.7 + max_label_span).clamp(15.24, 30.48))
}

pub(super) fn plan_vertical_batch_geometry(
    batch: &VerticalMicroBatch<'_>,
    placed_parts: &[(&DeclarativeComponentSpec, PlacedComponentInfo, BlockLane)],
    upstream_nets: &BTreeSet<String>,
    downstream_nets: &BTreeSet<String>,
    fallback_x: f64,
    fallback_mid_y: f64,
) -> (f64, f64, f64, f64, f64) {
    let top_ang = solve_component_angle(batch.top.spec, &batch.top.detail, batch.top_lane, upstream_nets, downstream_nets);
    let bot_ang = solve_component_angle(batch.bot.spec, &batch.bot.detail, batch.bot_lane, upstream_nets, downstream_nets);
    let top_ext = symbol_extents_at_angle(&batch.top.detail, top_ang);
    let bot_ext = symbol_extents_at_angle(&batch.bot.detail, bot_ang);

    let top_drive_net = batch.top.spec.pins.values().map(|s| s.trim()).find(|&n| {
        !n.is_empty() && !n.eq_ignore_ascii_case("NC") && !is_rail(n) && n != batch.shared_net
    });

    let mut target_x = snap_grid(fallback_x);
    let mut mid_y = snap_grid(fallback_mid_y);
    'outer: for (p_spec, p_info, _) in placed_parts {
        for pin in &p_info.pins {
            let pnet = pin_mapped_net(p_spec, &pin.pin_number, &pin.pin_name);
            if pnet == batch.shared_net || top_drive_net.is_some_and(|dn| dn == pnet) {
                let dir = if pin.outward_dx < -0.5 { -1.0 } else { 1.0 };
                target_x = snap_grid(pin.x + dir * (MIN_P2P_WIRE_MM + KICAD_GRID_MM * 2.0));
                mid_y = snap_grid(pin.y);
                break 'outer;
            }
        }
    }

    let half_gap = snap_grid(MIN_VERTICAL_P2P_MM * 0.5).max(KICAD_GRID_MM);
    let top_cy = snap_grid(mid_y - half_gap - top_ext.max_y);
    let bot_cy = snap_grid(mid_y + half_gap - bot_ext.min_y);
    (target_x, top_cy, bot_cy, top_ang, bot_ang)
}

/// Snaps a 2-pin series passive directly onto the connected anchor pin's exact Y-line and tightest
/// clear X-line (`5.08..=12.70 mm` straight horizontal wire), checking full outer label clearance.
#[allow(clippy::too_many_arguments)]
pub(super) fn snap_series_to_pin_line(
    spec_c: &DeclarativeComponentSpec,
    detail: &SymbolDetail,
    ang: f64,
    env: ComponentEnvelope,
    auto_x: f64,
    auto_y: f64,
    anchors: &[ConnectedPinAnchor],
    placed_bodies: &[Bounds],
    placed_clearances: &[Bounds],
    safe_zone: [f64; 4],
) -> [f64; 2] {
    if detail.pins.len() != 2 || anchors.is_empty() {
        return [auto_x, auto_y];
    }
    let pins = compute_world_pins(&detail.pins, 0.0, 0.0, ang, spec_c.mirror.as_deref());
    let pairs: Vec<_> = pins
        .iter()
        .flat_map(|pin| {
            let net = pin_mapped_net(spec_c, &pin.pin_number, &pin.pin_name);
            anchors.iter().filter(move |a| a.net == net).map(move |a| (pin, a))
        })
        .collect();
    if pairs.is_empty() {
        return [auto_x, auto_y];
    }

    let score = |x: f64, y: f64| -> f64 {
        let mut cost = 0.25 * (x - auto_x).abs() + 0.15 * (y - auto_y).abs();
        for (pin, anchor) in &pairs {
            let dx = x + pin.x - anchor.x;
            let dy = y + pin.y - anchor.y;
            cost += 2.0 * (dx.abs() + dy.abs());
            if dy.abs() > 0.05 { cost += 10.16; }
            if dx * anchor.outward_dx + dy * anchor.outward_dy < MIN_P2P_WIRE_MM - 0.05 {
                cost += 25.4;
            }
        }
        cost
    };

    let mut best_pos = [auto_x, auto_y];
    let mut best_cost = score(auto_x, auto_y);
    for (pin, anchor) in &pairs {
        let target_y = snap_grid(anchor.y - pin.y);
        let mut candidate_xs = Vec::with_capacity(6);
        if anchor.outward_dx.abs() > 0.5 {
            for wire_len in [5.08_f64, 7.62, 10.16, 12.70] {
                candidate_xs.push(snap_grid(anchor.x + anchor.outward_dx * wire_len - pin.x));
            }
            candidate_xs.push(snap_grid(auto_x));
            candidate_xs.push(snap_grid((anchor.x + auto_x) * 0.5));
        } else {
            candidate_xs.push(snap_grid(auto_x));
        }
        for cx in candidate_xs {
            let clear_rect = env.clearance_aabb_at(cx, target_y);
            let body_rect = env.body_aabb_at(cx, target_y);
            if clear_rect.0 < safe_zone[0] || clear_rect.1 < safe_zone[1]
                || clear_rect.2 > safe_zone[2] || clear_rect.3 > safe_zone[3]
            {
                continue;
            }
            if placed_bodies.iter().any(|&o| bounds_overlaps(body_rect, o, COMPONENT_GAP_MM))
                || placed_clearances.iter().any(|&o| bounds_overlaps(clear_rect, o, 0.25))
            {
                continue;
            }
            let c = score(cx, target_y);
            if c + 0.01 < best_cost {
                best_cost = c;
                best_pos = [cx, target_y];
            }
        }
    }
    best_pos
}

#[cfg(test)]
mod tests {
    use super::*;
    use super::super::sch_block_classify::classify_block_components;
    use super::super::sym_lib::SymbolPinDef;

    fn mk_pin(num: &str, rx: f64, ry: f64, ang: f64) -> SymbolPinDef {
        SymbolPinDef {
            number: num.into(), name: "~".into(), electrical_type: "passive".into(),
            rel_x: rx, rel_y: ry, angle: ang, length: 2.54,
        }
    }

    fn mk_2pin(lib: &str, horiz: bool) -> SymbolDetail {
        let pins = if horiz {
            vec![mk_pin("1", -3.81, 0.0, 0.0), mk_pin("2", 3.81, 0.0, 180.0)]
        } else {
            vec![mk_pin("1", 0.0, 3.81, 270.0), mk_pin("2", 0.0, -3.81, 90.0)]
        };
        SymbolDetail {
            lib_id: lib.into(), library: "Device".into(), name: "Part".into(),
            properties: BTreeMap::new(), pins, raw_lib_symbols_entries: vec![],
        }
    }

    fn mk_spec(ref_des: &str, lib: &str, pins: &[(&str, &str)]) -> DeclarativeComponentSpec {
        DeclarativeComponentSpec {
            reference: ref_des.into(), uuid: None, lib_id: lib.into(), value: "1k".into(),
            footprint: None, role: None, angle: None, mirror: None, at_mm: None,
            grid_col: None, grid_row: None, unit: None, dnp: None,
            pins: pins.iter().map(|(k, v)| ((*k).into(), (*v).into())).collect(),
            fields: BTreeMap::new(),
        }
    }

    #[test]
    fn separates_wire_connected_batches_and_detects_vertical_led_chain() {
        let specs = vec![
            mk_spec("R1", "Device:R", &[("1", "LED_DRV"), ("2", "LED1_A")]),
            mk_spec("D1", "Device:LED", &[("1", "LED1_A"), ("2", "GND")]),
            mk_spec("C1", "Device:C", &[("1", "+3V3"), ("2", "GND")]),
        ];
        let details = vec![mk_2pin("Device:R", false), mk_2pin("Device:LED", false), mk_2pin("Device:C", false)];
        let classified = classify_block_components(&specs, details);
        let plan = partition_wire_batches(&classified, None, &BTreeSet::new());
        assert!(plan.direct_wire_nets.contains("LED1_A"));
        assert!(!plan.direct_wire_nets.contains("LED_DRV"));
        assert_eq!(plan.batches.len(), 2);
        assert_eq!(plan.vertical_batches.len(), 1);
        assert_eq!(plan.vertical_batches[0].top.spec.reference, "R1");
        assert_eq!(plan.vertical_batches[0].bot.spec.reference, "D1");
    }

    #[test]
    fn snaps_series_passive_tightly_onto_anchor_pin_y_line() {
        let res = mk_2pin("Device:R", true);
        let spec = mk_spec("R10", "Device:R", &[("1", "MCU_TX"), ("2", "UART_TX")]);
        let env = ComponentEnvelope {
            body_min_x: -3.81, body_max_x: 3.81, body_min_y: -1.27, body_max_y: 1.27,
            clear_min_x: -6.35, clear_max_x: 15.24, clear_min_y: -3.81, clear_max_y: 3.81,
        };
        let anchor = vec![ConnectedPinAnchor {
            net: "MCU_TX".into(), x: 50.8, y: 63.5, outward_dx: 1.0, outward_dy: 0.0,
        }];
        let [px, py] = snap_series_to_pin_line(
            &spec, &res, 0.0, env, 88.9, 76.2, &anchor, &[], &[], [12.7, 12.7, 160.0, 120.0],
        );
        assert!((py - 63.5).abs() < 0.01);
        assert!(px < 66.0);
    }
}

//! Structured sub-circuit bundle detection and aligned bank layout inside a schematic block.
//!
//! Recognizes repeating/paired electrical structures so they lay out cleanly like
//! production engineering schematics instead of scattering individually:
//! - Voltage divider pairs (`R_top` + `R_bot` stacked vertically on the exact same X column)
//! - Crystal + dual load capacitor triplets (`Y1` horizontal with `C_a`/`C_b` aligned beneath its pins)
//! - Aligned decoupling/pull-up/shunt banks (identical-signature parallel passives arranged on a
//!   single clean Y baseline with uniform grid pitch centered on their affinity X).

use super::sch_ast::{compute_world_pins, PlacedComponentInfo};
use super::sch_block_classify::{
    is_ground_rail, is_rail, is_supply_rail, pin_mapped_net, BlockLane, ClassifiedComponent,
};
use super::sch_block_engine::DeclarativeComponentSpec;
use super::sch_block_geometry::{compute_component_envelope, COMPONENT_GAP_MM};
use super::sch_block_grid::{ceil_grid, snap_grid, symbol_extents_at_angle, KICAD_GRID_MM};
use super::sch_block_orient::solve_component_angle;
use super::sch_block_topology::{MIN_P2P_WIRE_MM, MIN_VERTICAL_P2P_MM};
use std::collections::{BTreeMap, BTreeSet};

/// A detected vertical voltage divider (`top_ref` above `bot_ref` sharing `mid_net`).
#[derive(Debug, Clone)]
pub(super) struct VoltageDividerPair<'a> {
    pub top: &'a ClassifiedComponent<'a>,
    pub bot: &'a ClassifiedComponent<'a>,
    pub mid_net: String,
}

/// A detected crystal + dual grounded load capacitor triplet.
#[derive(Debug, Clone)]
pub(super) struct CrystalLoadTriplet<'a> {
    pub xtal: &'a ClassifiedComponent<'a>,
    pub cap_a: &'a ClassifiedComponent<'a>,
    pub cap_b: &'a ClassifiedComponent<'a>,
    pub net_a: String,
    pub net_b: String,
}

/// A detected RC reset ladder (R_pullup + C_filter sharing an NRST/RESET pin).
#[derive(Debug, Clone)]
pub(super) struct RcResetLadder<'a> {
    pub res: &'a ClassifiedComponent<'a>,
    pub cap: &'a ClassifiedComponent<'a>,
    pub rst_net: String,
}

/// All structured mini-bundles detected inside a block, plus refs claimed by those bundles
/// so standard lane loops don't place them a second time.
pub(super) struct DetectedBlockBundles<'a> {
    pub dividers: Vec<VoltageDividerPair<'a>>,
    pub crystals: Vec<CrystalLoadTriplet<'a>>,
    pub reset_ladders: Vec<RcResetLadder<'a>>,
    pub claimed_refs: BTreeSet<String>,
}

fn is_resistor_like(spec: &DeclarativeComponentSpec) -> bool {
    let r = spec.reference.trim().to_ascii_uppercase();
    let lib = spec.lib_id.to_ascii_lowercase();
    r.starts_with('R') || lib.ends_with(":r") || lib.ends_with(":r_small") || lib.ends_with(":r_us")
}

fn is_cap_like(spec: &DeclarativeComponentSpec) -> bool {
    let r = spec.reference.trim().to_ascii_uppercase();
    let lib = spec.lib_id.to_ascii_lowercase();
    r.starts_with('C') || lib.ends_with(":c") || lib.ends_with(":c_small") || lib.contains(":c_polarized")
}

fn is_crystal_like(spec: &DeclarativeComponentSpec) -> bool {
    let r = spec.reference.trim().to_ascii_uppercase();
    let lib = spec.lib_id.to_ascii_lowercase();
    r.starts_with('Y') || r.starts_with("XTAL") || lib.contains("crystal") || lib.contains("resonator")
}

fn two_pin_nets<'a>(spec: &'a DeclarativeComponentSpec) -> Option<(&'a str, &'a str)> {
    let nets: Vec<&str> = spec
        .pins
        .values()
        .map(|s| s.trim())
        .filter(|n| !n.is_empty() && !n.eq_ignore_ascii_case("NC"))
        .collect();
    if nets.len() == 2 {
        Some((nets[0], nets[1]))
    } else {
        None
    }
}

/// Scans classified block components to detect voltage dividers and crystal+load-cap triplets.
/// Skips components with explicit user `at_mm` or `grid_col`/`grid_row` overrides.
pub(super) fn detect_block_bundles<'a>(
    classified: &'a [ClassifiedComponent<'a>],
) -> DetectedBlockBundles<'a> {
    let mut claimed_refs = BTreeSet::new();
    let mut dividers = Vec::new();
    let mut crystals = Vec::new();

    // 1. Crystal + dual load capacitors (Y* sharing 2 non-rail signal nets with two grounded caps).
    for item in classified {
        if item.spec.at_mm.is_some() || item.spec.grid_col.is_some() || !is_crystal_like(item.spec) {
            continue;
        }
        let sig_nets: Vec<String> = item
            .spec
            .pins
            .values()
            .map(|s| s.trim().to_string())
            .filter(|n| !n.is_empty() && !n.eq_ignore_ascii_case("NC") && !is_rail(n))
            .collect::<BTreeSet<_>>()
            .into_iter()
            .collect();
        if sig_nets.len() != 2 {
            continue;
        }
        let find_load_cap = |target_net: &str, exclude: &BTreeSet<String>| -> Option<&ClassifiedComponent<'a>> {
            classified.iter().find(|c| {
                !exclude.contains(&c.spec.reference)
                    && c.spec.at_mm.is_none()
                    && c.spec.grid_col.is_none()
                    && c.detail.pins.len() == 2
                    && is_cap_like(c.spec)
                    && two_pin_nets(c.spec).is_some_and(|(a, b)| {
                        (a == target_net && is_ground_rail(b)) || (b == target_net && is_ground_rail(a))
                    })
            })
        };
        if let Some(cap_a) = find_load_cap(&sig_nets[0], &claimed_refs) {
            let mut tmp_excl = claimed_refs.clone();
            tmp_excl.insert(cap_a.spec.reference.clone());
            if let Some(cap_b) = find_load_cap(&sig_nets[1], &tmp_excl) {
                claimed_refs.insert(item.spec.reference.clone());
                claimed_refs.insert(cap_a.spec.reference.clone());
                claimed_refs.insert(cap_b.spec.reference.clone());
                crystals.push(CrystalLoadTriplet {
                    xtal: item,
                    cap_a,
                    cap_b,
                    net_a: sig_nets[0].clone(),
                    net_b: sig_nets[1].clone(),
                });
            }
        }
    }

    // 2. Voltage dividers: R_top (supply or signal -> mid_net) + R_bot (mid_net -> GND).
    let mut mid_net_deg: BTreeMap<&str, usize> = BTreeMap::new();
    for item in classified {
        for net in item.spec.pins.values() {
            let t = net.trim();
            if !t.is_empty() && !t.eq_ignore_ascii_case("NC") && !is_rail(t) {
                *mid_net_deg.entry(t).or_default() += 1;
            }
        }
    }

    for top in classified {
        if claimed_refs.contains(&top.spec.reference)
            || top.spec.at_mm.is_some()
            || top.spec.grid_col.is_some()
            || top.detail.pins.len() != 2
            || !is_resistor_like(top.spec)
        {
            continue;
        }
        let Some((na, nb)) = two_pin_nets(top.spec) else {
            continue;
        };
        // Top resistor must connect one pin to a supply rail (or upstream non-GND net) and one pin to a non-rail midpoint.
        let mid_candidate = if is_supply_rail(na) && !is_rail(nb) {
            Some(nb)
        } else if is_supply_rail(nb) && !is_rail(na) {
            Some(na)
        } else {
            None
        };
        let Some(mid_net) = mid_candidate else {
            continue;
        };
        // Only treat as a dedicated divider when midpoint has 2..=4 pins (R_top, R_bot, IC FB/ADC pin, optional filter cap).
        if mid_net_deg.get(mid_net).copied().unwrap_or(0) > 4 {
            continue;
        }
        let bot = classified.iter().find(|c| {
            c.spec.reference != top.spec.reference
                && !claimed_refs.contains(&c.spec.reference)
                && c.spec.at_mm.is_none()
                && c.spec.grid_col.is_none()
                && c.detail.pins.len() == 2
                && is_resistor_like(c.spec)
                && two_pin_nets(c.spec).is_some_and(|(a, b)| {
                    (a == mid_net && is_ground_rail(b)) || (b == mid_net && is_ground_rail(a))
                })
        });
        if let Some(bot) = bot {
            claimed_refs.insert(top.spec.reference.clone());
            claimed_refs.insert(bot.spec.reference.clone());
            dividers.push(VoltageDividerPair {
                top,
                bot,
                mid_net: mid_net.to_string(),
            });
        }
    }

    // 3. Reset RC ladders: R_rst (supply -> reset_net) + C_rst (reset_net -> GND).
    let mut reset_ladders = Vec::new();
    for res in classified {
        if claimed_refs.contains(&res.spec.reference)
            || res.spec.at_mm.is_some()
            || res.spec.grid_col.is_some()
            || res.detail.pins.len() != 2
            || !is_resistor_like(res.spec)
        {
            continue;
        }
        let Some((na, nb)) = two_pin_nets(res.spec) else {
            continue;
        };
        let (sup_rail, rst_cand) = if is_supply_rail(na) && !is_rail(nb) {
            (na, nb)
        } else if is_supply_rail(nb) && !is_rail(na) {
            (nb, na)
        } else {
            continue;
        };
        let _ = sup_rail;
        let u_cand = rst_cand.to_ascii_uppercase();
        if !u_cand.contains("RST") && !u_cand.contains("RESET") && !u_cand.contains("_EN") {
            continue;
        }
        let cap = classified.iter().find(|c| {
            c.spec.reference != res.spec.reference
                && !claimed_refs.contains(&c.spec.reference)
                && c.spec.at_mm.is_none()
                && c.spec.grid_col.is_none()
                && c.detail.pins.len() == 2
                && is_cap_like(c.spec)
                && two_pin_nets(c.spec).is_some_and(|(ca, cb)| {
                    (ca == rst_cand && is_ground_rail(cb)) || (cb == rst_cand && is_ground_rail(ca))
                })
        });
        if let Some(cap) = cap {
            claimed_refs.insert(res.spec.reference.clone());
            claimed_refs.insert(cap.spec.reference.clone());
            reset_ladders.push(RcResetLadder {
                res,
                cap,
                rst_net: rst_cand.to_string(),
            });
        }
    }

    DetectedBlockBundles {
        dividers,
        crystals,
        reset_ladders,
        claimed_refs,
    }
}

/// Computes target `(x, top_y, bot_y, top_angle, bot_angle)` for a vertically stacked RC reset ladder,
/// aligned beside the connected anchor pin on `rst_net`.
pub(super) fn plan_reset_ladder_geometry(
    ladder: &RcResetLadder<'_>,
    placed_parts: &[(&DeclarativeComponentSpec, PlacedComponentInfo, BlockLane)],
    upstream_nets: &BTreeSet<String>,
    downstream_nets: &BTreeSet<String>,
    fallback_x: f64,
    fallback_mid_y: f64,
) -> (f64, f64, f64, f64, f64) {
    let top_ang = solve_component_angle(ladder.res.spec, &ladder.res.detail, BlockLane::PullUp, upstream_nets, downstream_nets);
    let bot_ang = solve_component_angle(ladder.cap.spec, &ladder.cap.detail, BlockLane::Shunt, upstream_nets, downstream_nets);
    let top_ext = symbol_extents_at_angle(&ladder.res.detail, top_ang);
    let bot_ext = symbol_extents_at_angle(&ladder.cap.detail, bot_ang);

    let mut target_x = fallback_x;
    let mut mid_y = fallback_mid_y;
    for (p_spec, p_info, _) in placed_parts {
        for pin in &p_info.pins {
            if pin_mapped_net(p_spec, &pin.pin_number, &pin.pin_name) == ladder.rst_net {
                let side_offset = if pin.outward_dx < -0.5 {
                    -(MIN_P2P_WIRE_MM + 10.16)
                } else {
                    MIN_P2P_WIRE_MM + 10.16
                };
                target_x = snap_grid(pin.x + side_offset);
                mid_y = snap_grid(pin.y);
                break;
            }
        }
    }

    let half_gap = snap_grid(MIN_VERTICAL_P2P_MM * 0.5).max(KICAD_GRID_MM);
    let top_cy = snap_grid(mid_y - half_gap - top_ext.max_y);
    let bot_cy = snap_grid(mid_y + half_gap - bot_ext.min_y);
    (target_x, top_cy, bot_cy, top_ang, bot_ang)
}

/// Computes target `(x, top_y, bot_y, top_angle, bot_angle)` for a vertically stacked voltage divider,
/// aligned beside the connected anchor pin on `mid_net` with `MIN_VERTICAL_P2P_MM` between pins.
pub(super) fn plan_voltage_divider_geometry(
    pair: &VoltageDividerPair<'_>,
    placed_parts: &[(&DeclarativeComponentSpec, PlacedComponentInfo, BlockLane)],
    upstream_nets: &BTreeSet<String>,
    downstream_nets: &BTreeSet<String>,
    fallback_x: f64,
    fallback_mid_y: f64,
) -> (f64, f64, f64, f64, f64) {
    let top_ang = solve_component_angle(pair.top.spec, &pair.top.detail, BlockLane::PullUp, upstream_nets, downstream_nets);
    let bot_ang = solve_component_angle(pair.bot.spec, &pair.bot.detail, BlockLane::Shunt, upstream_nets, downstream_nets);
    let top_ext = symbol_extents_at_angle(&pair.top.detail, top_ang);
    let bot_ext = symbol_extents_at_angle(&pair.bot.detail, bot_ang);

    let mut target_x = fallback_x;
    let mut mid_y = fallback_mid_y;
    for (p_spec, p_info, _) in placed_parts {
        for pin in &p_info.pins {
            if pin_mapped_net(p_spec, &pin.pin_number, &pin.pin_name) == pair.mid_net {
                let side_offset = if pin.outward_dx < -0.5 {
                    -(MIN_P2P_WIRE_MM + 5.08)
                } else {
                    MIN_P2P_WIRE_MM + 5.08
                };
                target_x = snap_grid(pin.x + side_offset);
                mid_y = snap_grid(pin.y);
                break;
            }
        }
    }

    let half_gap = snap_grid(MIN_VERTICAL_P2P_MM * 0.5).max(KICAD_GRID_MM);
    let top_cy = snap_grid(mid_y - half_gap - top_ext.max_y);
    let bot_cy = snap_grid(mid_y + half_gap - bot_ext.min_y);
    (target_x, top_cy, bot_cy, top_ang, bot_ang)
}

/// Computes `(xtal_x, xtal_y, xtal_ang, cap_a_pos, cap_b_pos, cap_a_ang, cap_b_ang)` so the crystal
/// sits horizontally near its MCU pins and its two grounded load caps sit symmetrically underneath
/// its two crystal pins on the exact same bottom Y baseline.
pub(super) fn plan_crystal_triplet_geometry(
    triplet: &CrystalLoadTriplet<'_>,
    placed_parts: &[(&DeclarativeComponentSpec, PlacedComponentInfo, BlockLane)],
    upstream_nets: &BTreeSet<String>,
    downstream_nets: &BTreeSet<String>,
    fallback_x: f64,
    fallback_y: f64,
) -> (f64, f64, f64, [f64; 2], [f64; 2], f64, f64) {
    // Prefer horizontal crystal orientation so load caps drop cleanly down from left/right pins.
    let xtal_ang = triplet.xtal.spec.angle.unwrap_or_else(|| {
        let p0 = compute_world_pins(&triplet.xtal.detail.pins, 0.0, 0.0, 0.0, None);
        let dx0 = p0.iter().map(|p| p.x).fold(f64::NEG_INFINITY, f64::max)
            - p0.iter().map(|p| p.x).fold(f64::INFINITY, f64::min);
        let dy0 = p0.iter().map(|p| p.y).fold(f64::NEG_INFINITY, f64::max)
            - p0.iter().map(|p| p.y).fold(f64::INFINITY, f64::min);
        if dx0 >= dy0 { 0.0 } else { 90.0 }
    });
    let cap_a_ang = solve_component_angle(triplet.cap_a.spec, &triplet.cap_a.detail, BlockLane::Shunt, upstream_nets, downstream_nets);
    let cap_b_ang = solve_component_angle(triplet.cap_b.spec, &triplet.cap_b.detail, BlockLane::Shunt, upstream_nets, downstream_nets);

    let mut xtal_x = fallback_x;
    let mut xtal_y = fallback_y;
    let mut pin_ys = Vec::new();
    let mut pin_xs = Vec::new();
    let mut side_dir = -1.0_f64;
    for (p_spec, p_info, _) in placed_parts {
        for pin in &p_info.pins {
            let n = pin_mapped_net(p_spec, &pin.pin_number, &pin.pin_name);
            if n == triplet.net_a || n == triplet.net_b {
                pin_ys.push(pin.y);
                pin_xs.push(pin.x);
                if pin.outward_dx > 0.5 {
                    side_dir = 1.0;
                }
            }
        }
    }
    if !pin_ys.is_empty() {
        let avg_y = pin_ys.iter().sum::<f64>() / pin_ys.len() as f64;
        let edge_x = if side_dir < 0.0 {
            pin_xs.iter().copied().fold(f64::INFINITY, f64::min)
        } else {
            pin_xs.iter().copied().fold(f64::NEG_INFINITY, f64::max)
        };
        let xtal_env = compute_component_envelope(triplet.xtal.spec, &triplet.xtal.detail, xtal_ang);
        let half_w = if side_dir < 0.0 { xtal_env.right_reach() } else { xtal_env.left_reach() };
        xtal_x = snap_grid(edge_x + side_dir * (MIN_P2P_WIRE_MM + half_w + KICAD_GRID_MM));
        xtal_y = snap_grid(avg_y);
    }

    let xtal_pins = compute_world_pins(&triplet.xtal.detail.pins, xtal_x, xtal_y, xtal_ang, None);
    let xtal_ext = symbol_extents_at_angle(&triplet.xtal.detail, xtal_ang);
    let cap_a_ext = symbol_extents_at_angle(&triplet.cap_a.detail, cap_a_ang);
    let cap_b_ext = symbol_extents_at_angle(&triplet.cap_b.detail, cap_b_ang);

    let find_xtal_pin_x = |target: &str, fallback: f64| -> f64 {
        xtal_pins
            .iter()
            .find(|p| pin_mapped_net(triplet.xtal.spec, &p.pin_number, &p.pin_name) == target)
            .map(|p| snap_grid(p.x))
            .unwrap_or(fallback)
    };
    let mut xa = find_xtal_pin_x(&triplet.net_a, snap_grid(xtal_x - 5.08));
    let mut xb = find_xtal_pin_x(&triplet.net_b, snap_grid(xtal_x + 5.08));
    if (xa - xb).abs() < 10.16 {
        xa = snap_grid(xtal_x - 5.08);
        xb = snap_grid(xtal_x + 5.08);
    }
    let cap_top_y = snap_grid(xtal_y + xtal_ext.max_y + MIN_VERTICAL_P2P_MM + KICAD_GRID_MM);
    let ya = snap_grid(cap_top_y - cap_a_ext.min_y);
    let yb = snap_grid(cap_top_y - cap_b_ext.min_y);
    (xtal_x, xtal_y, xtal_ang, [xa, ya], [xb, yb], cap_a_ang, cap_b_ang)
}

/// Horizontal center spacing required by a bank of rotated symbols and their fields.
pub(super) fn bank_pitch(items: &[&ClassifiedComponent<'_>], lane: BlockLane,
    upstream: &BTreeSet<String>, downstream: &BTreeSet<String>) -> f64 {
    items.iter().map(|item| {
        let angle = solve_component_angle(item.spec, &item.detail, lane, upstream, downstream);
        let env = compute_component_envelope(item.spec, &item.detail, angle);
        let chars = item.spec.reference.chars().count().max(item.spec.value.chars().count());
        let field_width = chars as f64 * 1.27 * 0.92;
        // Copperhead tight decoupling bank packing: measured text width + single 2.54 mm grid air gap.
        ceil_grid(env.body_max_x - env.body_min_x + field_width.max(5.08) + COMPONENT_GAP_MM)
    }).fold(12.7, f64::max)
}

/// Computes evenly spaced, horizontally aligned X targets for a rail row (`PullUp` or `Shunt`).
/// Identical-signature parallel bundles (e.g. decoupling cap bank sharing `(+3V3, GND)`) get
/// uniform grid pitch centered on their shared affinity X instead of staggering asymmetrically.
pub(super) fn compute_aligned_bank_targets(
    items: &[(&ClassifiedComponent<'_>, f64)],
    inner_left: f64,
    inner_right: f64,
    pitch: f64,
) -> (Vec<f64>, f64) {
    if items.is_empty() {
        return (Vec::new(), pitch);
    }
    let inner_w = (inner_right - inner_left).max(0.0);
    // Group consecutive items with identical affinity X (e.g., 4 decoupling caps on same supply rail)
    // into uniformly pitched centered banks.
    let mut targets = vec![0.0_f64; items.len()];
    let mut idx = 0usize;
    while idx < items.len() {
        let base_ax = items[idx].1;
        let mut end = idx + 1;
        while end < items.len() && (items[end].1 - base_ax).abs() < 0.05 {
            end += 1;
        }
        let count = end - idx;
        if count > 1 {
            let bank_span = ((count - 1) as f64 * pitch).min(inner_w);
            let center = base_ax.clamp(inner_left + bank_span * 0.5, inner_right - bank_span * 0.5);
            let start = snap_grid(center - bank_span * 0.5);
            for k in 0..count {
                targets[idx + k] = snap_grid((start + k as f64 * pitch).clamp(inner_left, inner_right));
            }
        } else {
            targets[idx] = snap_grid(base_ax.clamp(inner_left, inner_right));
        }
        idx = end;
    }
    (targets, pitch)
}

#[cfg(test)]
mod tests {
    use super::*;
    use super::super::sch_block_classify::classify_block_components;
    use super::super::sym_lib::{SymbolDetail, SymbolPinDef};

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
        SymbolDetail { lib_id: lib.into(), library: "Device".into(), name: "P".into(), properties: BTreeMap::new(), pins, raw_lib_symbols_entries: vec![] }
    }

    fn mk_spec(ref_des: &str, lib: &str, pins: &[(&str, &str)]) -> DeclarativeComponentSpec {
        DeclarativeComponentSpec {
            reference: ref_des.into(), uuid: None, lib_id: lib.into(), value: "10k".into(),
            footprint: None, role: None, angle: None, mirror: None, at_mm: None,
            grid_col: None, grid_row: None, unit: None, dnp: None,
            pins: pins.iter().map(|(k, v)| ((*k).into(), (*v).into())).collect(),
            fields: BTreeMap::new(),
        }
    }

    #[test]
    fn detects_voltage_divider_and_crystal_triplet_bundles() {
        let specs = vec![
            mk_spec("R1", "Device:R", &[("1", "+5V"), ("2", "FB_DIV")]),
            mk_spec("R2", "Device:R", &[("1", "FB_DIV"), ("2", "GND")]),
            mk_spec("Y1", "Device:Crystal", &[("1", "XTAL_IN"), ("2", "XTAL_OUT")]),
            mk_spec("C1", "Device:C", &[("1", "XTAL_IN"), ("2", "GND")]),
            mk_spec("C2", "Device:C", &[("1", "XTAL_OUT"), ("2", "GND")]),
        ];
        let details = vec![
            mk_2pin("Device:R", false),
            mk_2pin("Device:R", false),
            mk_2pin("Device:Crystal", true),
            mk_2pin("Device:C", false),
            mk_2pin("Device:C", false),
        ];
        let classified = classify_block_components(&specs, details);
        let bundles = detect_block_bundles(&classified);
        assert_eq!(bundles.dividers.len(), 1);
        assert_eq!(bundles.dividers[0].top.spec.reference, "R1");
        assert_eq!(bundles.dividers[0].bot.spec.reference, "R2");
        assert_eq!(bundles.crystals.len(), 1);
        assert_eq!(bundles.crystals[0].xtal.spec.reference, "Y1");
    }

    #[test]
    fn detects_rc_reset_ladder() {
        let specs = vec![
            mk_spec("R_RST", "Device:R", &[("1", "+3V3"), ("2", "NRST")]),
            mk_spec("C_RST", "Device:C", &[("1", "NRST"), ("2", "GND")]),
        ];
        let details = vec![mk_2pin("Device:R", false), mk_2pin("Device:C", false)];
        let classified = classify_block_components(&specs, details);
        let bundles = detect_block_bundles(&classified);
        assert_eq!(bundles.reset_ladders.len(), 1);
        assert_eq!(bundles.reset_ladders[0].res.spec.reference, "R_RST");
        assert_eq!(bundles.reset_ladders[0].cap.spec.reference, "C_RST");
        assert_eq!(bundles.reset_ladders[0].rst_net, "NRST");
    }

    #[test]
    fn aligned_bank_spaces_identical_affinity_decoupling_caps_uniformly() {
        let specs = vec![
            mk_spec("C1", "Device:C", &[("1", "+3V3"), ("2", "GND")]),
            mk_spec("C2", "Device:C", &[("1", "+3V3"), ("2", "GND")]),
            mk_spec("C3", "Device:C", &[("1", "+3V3"), ("2", "GND")]),
        ];
        let details = vec![mk_2pin("Device:C", false), mk_2pin("Device:C", false), mk_2pin("Device:C", false)];
        let classified = classify_block_components(&specs, details);
        let keyed: Vec<_> = classified.iter().map(|c| (c, 76.2)).collect();
        let (xs, pitch) = compute_aligned_bank_targets(&keyed, 25.4, 127.0, 12.7);
        assert_eq!(xs.len(), 3);
        assert!((xs[1] - xs[0] - pitch).abs() < 0.05);
        assert!((xs[2] - xs[1] - pitch).abs() < 0.05);
    }
}

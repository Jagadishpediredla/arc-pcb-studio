//! Pin-shape topology analysis, minimum point-to-point grid wire clearance,
//! connector-to-IC Y-alignment, and mixed-size multi-IC spacing for schematic blocks.

use super::sch_ast::{compute_world_pins, PlacedComponentInfo};
use super::sch_block_classify::{is_rail, pin_mapped_net, BlockLane, ClassifiedComponent};
use super::sch_block_engine::DeclarativeComponentSpec;
use super::sch_block_geometry::{compute_component_envelope, COMPONENT_GAP_MM};
use super::sch_block_grid::{ceil_grid, snap_grid, KICAD_GRID_MM};
use super::sch_block_orient::solve_component_angle;
use super::sym_lib::SymbolDetail;
use std::collections::BTreeSet;

/// Minimum straight horizontal wire length between two connected point-to-point pins
/// on the same net (`3 x 2.54 mm = 7.62 mm`) so bodies, pin names, and labels never collide.
pub(super) const MIN_P2P_WIRE_MM: f64 = KICAD_GRID_MM * 3.0;

/// Minimum vertical wire length between stacked connected pins on the same net
/// (e.g. voltage divider `R_top -> R_bot` or crystal -> load cap: `2 x 2.54 mm = 5.08 mm`).
pub(super) const MIN_VERTICAL_P2P_MM: f64 = KICAD_GRID_MM * 2.0;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum PinSide {
    Left,
    Right,
    Top,
    Bottom,
}

/// Geometric pin-configuration shape derived directly from a KiCad symbol's real pins.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum ComponentShape {
    /// 1-pin testpoint, flag, or mounting hole.
    SinglePin,
    /// 2-pin passive (R, C, L, D, LED, Fuse, Crystal, Switch).
    TwoPinAxial { native_horizontal: bool },
    /// Connector or header with all pins exiting a single side.
    OneSidedConnector { native_side: PinSide },
    /// 3-pin T-shaped transistor, LDO, MOSFET, or sensor.
    ThreePinTShape,
    /// Standard 2-sided IC or dual-row header (Left + Right pins).
    TwoSidedIc,
    /// 3-sided IC (Left + Right + Top or Bottom pins).
    ThreeSidedIc,
    /// Large 4-sided IC/MCU/FPGA with pins on Left, Right, Top, AND Bottom.
    FourSidedIc,
}

/// Pin distribution profile of a symbol at a specific rotation angle.
#[derive(Debug, Clone, Copy)]
pub(super) struct SymbolPinProfile {
    pub shape: ComponentShape,
    pub left_count: usize,
    pub right_count: usize,
    pub top_count: usize,
    pub bottom_count: usize,
    pub active_sides: usize,
    pub is_horizontal_2pin: bool,
}

impl SymbolPinProfile {
    pub(super) fn is_four_sided(&self) -> bool {
        matches!(self.shape, ComponentShape::FourSidedIc)
    }

    pub(super) fn has_vertical_pins(&self) -> bool {
        self.top_count > 0 || self.bottom_count > 0
    }
}

/// Inspects actual rotated KiCad library pin vectors to classify a component's shape
/// (2-pin vertical/horizontal, 1-sided connector, 3-pin T, 2-sided/3-sided/4-sided IC).
pub(super) fn analyze_symbol_profile(
    detail: &SymbolDetail,
    angle: f64,
    mirror: Option<&str>,
) -> SymbolPinProfile {
    let pins = compute_world_pins(&detail.pins, 0.0, 0.0, angle, mirror);
    let (mut left, mut right, mut top, mut bottom) = (0usize, 0usize, 0usize, 0usize);
    let (mut min_x, mut max_x, mut min_y, mut max_y) =
        (f64::INFINITY, f64::NEG_INFINITY, f64::INFINITY, f64::NEG_INFINITY);

    for p in &pins {
        min_x = min_x.min(p.x);
        max_x = max_x.max(p.x);
        min_y = min_y.min(p.y);
        max_y = max_y.max(p.y);
        if p.outward_dx < -0.5 {
            left += 1;
        } else if p.outward_dx > 0.5 {
            right += 1;
        } else if p.outward_dy < -0.5 {
            top += 1;
        } else if p.outward_dy > 0.5 {
            bottom += 1;
        }
    }

    let active_sides = [left > 0, right > 0, top > 0, bottom > 0]
        .into_iter()
        .filter(|&b| b)
        .count();
    let is_horizontal_2pin = pins.len() == 2 && (max_x - min_x) > (max_y - min_y) + 0.01;

    let shape = if pins.len() <= 1 {
        ComponentShape::SinglePin
    } else if pins.len() == 2 && active_sides >= 2 {
        let native_pins = compute_world_pins(&detail.pins, 0.0, 0.0, 0.0, None);
        let nx = native_pins.iter().map(|p| p.x).fold(f64::NEG_INFINITY, f64::max)
            - native_pins.iter().map(|p| p.x).fold(f64::INFINITY, f64::min);
        let ny = native_pins.iter().map(|p| p.y).fold(f64::NEG_INFINITY, f64::max)
            - native_pins.iter().map(|p| p.y).fold(f64::INFINITY, f64::min);
        ComponentShape::TwoPinAxial {
            native_horizontal: nx > ny + 0.01,
        }
    } else if active_sides == 1 {
        let native_side = if right > 0 {
            PinSide::Right
        } else if left > 0 {
            PinSide::Left
        } else if top > 0 {
            PinSide::Top
        } else {
            PinSide::Bottom
        };
        ComponentShape::OneSidedConnector { native_side }
    } else if pins.len() == 3 {
        ComponentShape::ThreePinTShape
    } else if active_sides >= 4 {
        ComponentShape::FourSidedIc
    } else if active_sides == 3 {
        ComponentShape::ThreeSidedIc
    } else {
        ComponentShape::TwoSidedIc
    };

    SymbolPinProfile {
        shape,
        left_count: left,
        right_count: right,
        top_count: top,
        bottom_count: bottom,
        active_sides,
        is_horizontal_2pin,
    }
}

/// An already-placed pin sharing a non-rail signal net with the component being placed.
#[derive(Debug, Clone)]
pub(super) struct ConnectedPinAnchor {
    pub net: String,
    pub x: f64,
    pub y: f64,
    pub outward_dx: f64,
    pub outward_dy: f64,
}

/// Collects world coordinates and outward directions of already-placed pins that share a
/// non-rail signal net with `spec`, used to enforce minimum point-to-point grid wire length.
pub(super) fn collect_same_net_anchors(
    spec: &DeclarativeComponentSpec,
    placed_parts: &[(&DeclarativeComponentSpec, PlacedComponentInfo, BlockLane)],
) -> Vec<ConnectedPinAnchor> {
    let my_nets: BTreeSet<&str> = spec
        .pins
        .values()
        .map(|s| s.trim())
        .filter(|n| !n.is_empty() && !n.eq_ignore_ascii_case("NC") && !is_rail(n))
        .collect();
    if my_nets.is_empty() {
        return Vec::new();
    }
    let mut anchors = Vec::new();
    for (p_spec, p_info, _) in placed_parts {
        for pin in &p_info.pins {
            let net = pin_mapped_net(p_spec, &pin.pin_number, &pin.pin_name);
            if my_nets.contains(net) {
                anchors.push(ConnectedPinAnchor {
                    net: net.to_string(),
                    x: pin.x,
                    y: pin.y,
                    outward_dx: pin.outward_dx,
                    outward_dy: pin.outward_dy,
                });
            }
        }
    }
    anchors
}

/// Returns `true` if placing `spec` at `(cx, cy, angle)` puts any signal pin closer than the
/// mandatory minimum point-to-point grid wire length to a connected same-net anchor pin.
pub(super) fn violates_min_p2p_spacing(
    spec: &DeclarativeComponentSpec,
    detail: &SymbolDetail,
    cx: f64,
    cy: f64,
    angle: f64,
    anchors: &[ConnectedPinAnchor],
) -> bool {
    if anchors.is_empty() {
        return false;
    }
    let world_pins = compute_world_pins(&detail.pins, cx, cy, angle, spec.mirror.as_deref());
    for pin in &world_pins {
        let net = pin_mapped_net(spec, &pin.pin_number, &pin.pin_name);
        if net.is_empty() || net.eq_ignore_ascii_case("NC") || is_rail(net) {
            continue;
        }
        for anchor in anchors {
            if anchor.net != net {
                continue;
            }
            let dx = (pin.x - anchor.x).abs();
            let dy = (pin.y - anchor.y).abs();
            let manhattan = dx + dy;
            // Forbid pin-tip-to-pin-tip contact or stub-less zero-wire touching.
            if manhattan < MIN_VERTICAL_P2P_MM - 0.05 {
                return true;
            }
            // Facing horizontal pins on same Y need at least 3 grid units (7.62mm) of clear wire.
            let horizontal_facing = dy < 0.05
                && pin.outward_dx.abs() > 0.5
                && anchor.outward_dx.abs() > 0.5
                && (pin.outward_dx * anchor.outward_dx) < -0.5;
            if horizontal_facing && dx < MIN_P2P_WIRE_MM - 0.05 {
                return true;
            }
            // Facing vertical pins on same X need at least 2 grid units (5.08mm) of clear wire.
            let vertical_facing = dx < 0.05
                && pin.outward_dy.abs() > 0.5
                && anchor.outward_dy.abs() > 0.5
                && (pin.outward_dy * anchor.outward_dy) < -0.5;
            if vertical_facing && dy < MIN_VERTICAL_P2P_MM - 0.05 {
                return true;
            }
        }
    }
    false
}

/// Computes the optimal 2.54 mm grid Y center for an Input/Output connector so its connected
/// pins align directly with the median Y of matching pins on already-placed `MainIc` anchors.
pub(super) fn compute_connector_aligned_y(
    spec: &DeclarativeComponentSpec,
    detail: &SymbolDetail,
    angle: f64,
    placed_parts: &[(&DeclarativeComponentSpec, PlacedComponentInfo, BlockLane)],
    fallback_y: f64,
    min_y: f64,
    max_y: f64,
) -> f64 {
    let local_pins = compute_world_pins(&detail.pins, 0.0, 0.0, angle, spec.mirror.as_deref());
    let mut ideal_centers = Vec::new();

    for lpin in &local_pins {
        let net = pin_mapped_net(spec, &lpin.pin_number, &lpin.pin_name);
        if net.is_empty() || net.eq_ignore_ascii_case("NC") || is_rail(net) {
            continue;
        }
        for (p_spec, p_info, lane) in placed_parts {
            if *lane != BlockLane::MainIc {
                continue;
            }
            for apin in &p_info.pins {
                if pin_mapped_net(p_spec, &apin.pin_number, &apin.pin_name) == net {
                    ideal_centers.push(apin.y - lpin.y);
                }
            }
        }
    }
    if ideal_centers.is_empty() {
        return fallback_y;
    }
    ideal_centers.sort_by(|a, b| a.total_cmp(b));
    let median = ideal_centers[ideal_centers.len() / 2];
    snap_grid(median.clamp(min_y, max_y))
}

/// Computes extra top/bottom routing corridor heights needed by 3-sided and 4-sided `MainIc`
/// symbols so `PullUp` and `Shunt` rows never crowd top/bottom IC pins or stair-stepped labels.
pub(super) fn compute_four_sided_band_margins(
    main_ics: &[&ClassifiedComponent<'_>],
    upstream_nets: &BTreeSet<String>,
    downstream_nets: &BTreeSet<String>,
) -> (f64, f64) {
    let mut extra_top = 0.0_f64;
    let mut extra_bot = 0.0_f64;
    for item in main_ics {
        let ang = solve_component_angle(
            item.spec,
            &item.detail,
            BlockLane::MainIc,
            upstream_nets,
            downstream_nets,
        );
        let prof = analyze_symbol_profile(&item.detail, ang, item.spec.mirror.as_deref());
        if prof.top_count > 0 {
            let stair = (prof.top_count.min(6) as f64) * KICAD_GRID_MM + KICAD_GRID_MM * 2.0;
            extra_top = extra_top.max(ceil_grid(stair));
        }
        if prof.bottom_count > 0 {
            let stair = (prof.bottom_count.min(6) as f64) * KICAD_GRID_MM + KICAD_GRID_MM * 2.0;
            extra_bot = extra_bot.max(ceil_grid(stair));
        }
    }
    (extra_top, extra_bot)
}

/// Computes exact horizontal X centers for multiple `MainIc` components of mixed sizes inside a
/// block, guaranteeing `env[i-1].right_reach() + env[i].left_reach() + MIN_P2P_WIRE_MM` clearance.
pub(super) fn compute_multi_ic_xs(
    main_ics: &[&ClassifiedComponent<'_>],
    upstream_nets: &BTreeSet<String>,
    downstream_nets: &BTreeSet<String>,
    mid_x: f64,
) -> Vec<(f64, f64)> {
    let mut angles_envs = Vec::with_capacity(main_ics.len());
    for item in main_ics {
        let ang = solve_component_angle(
            item.spec,
            &item.detail,
            BlockLane::MainIc,
            upstream_nets,
            downstream_nets,
        );
        let env = compute_component_envelope(item.spec, &item.detail, ang);
        angles_envs.push((ang, env));
    }
    if angles_envs.is_empty() {
        return Vec::new();
    }
    let mut rel_xs = vec![0.0_f64; angles_envs.len()];
    for i in 1..angles_envs.len() {
        let min_step = ceil_grid(
            angles_envs[i - 1].1.right_reach()
                + angles_envs[i].1.left_reach()
                + MIN_P2P_WIRE_MM.max(COMPONENT_GAP_MM * 2.0),
        );
        rel_xs[i] = rel_xs[i - 1] + min_step;
    }
    let span = rel_xs.last().copied().unwrap_or(0.0);
    let start_x = snap_grid(mid_x - span * 0.5);
    angles_envs
        .into_iter()
        .enumerate()
        .map(|(i, (ang, _))| (snap_grid(start_x + rel_xs[i]), ang))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use super::super::sym_lib::SymbolPinDef;
    use std::collections::BTreeMap;

    fn mk_pin(num: &str, name: &str, rx: f64, ry: f64, angle: f64) -> SymbolPinDef {
        SymbolPinDef {
            number: num.into(),
            name: name.into(),
            electrical_type: "passive".into(),
            rel_x: rx,
            rel_y: ry,
            angle,
            length: 2.54,
        }
    }

    fn mk_detail(lib_id: &str, pins: Vec<SymbolPinDef>) -> SymbolDetail {
        SymbolDetail {
            lib_id: lib_id.into(),
            library: "Device".into(),
            name: "Part".into(),
            properties: BTreeMap::new(),
            pins,
            raw_lib_symbols_entries: vec![],
        }
    }

    #[test]
    fn classifies_2pin_vertical_horizontal_1sided_connector_and_4sided_ic() {
        let res = mk_detail("Device:R", vec![mk_pin("1", "~", 0.0, 3.81, 270.0), mk_pin("2", "~", 0.0, -3.81, 90.0)]);
        assert_eq!(analyze_symbol_profile(&res, 0.0, None).shape, ComponentShape::TwoPinAxial { native_horizontal: false });
        assert!(analyze_symbol_profile(&res, 90.0, None).is_horizontal_2pin);

        let diode = mk_detail("Device:D", vec![mk_pin("1", "K", -3.81, 0.0, 0.0), mk_pin("2", "A", 3.81, 0.0, 180.0)]);
        assert_eq!(analyze_symbol_profile(&diode, 0.0, None).shape, ComponentShape::TwoPinAxial { native_horizontal: true });
        assert!(analyze_symbol_profile(&diode, 0.0, None).is_horizontal_2pin);

        let conn = mk_detail("Connector:Conn_01x03", vec![
            mk_pin("1", "P1", -5.08, 2.54, 0.0),
            mk_pin("2", "P2", -5.08, 0.0, 0.0),
            mk_pin("3", "P3", -5.08, -2.54, 0.0),
        ]);
        assert!(matches!(analyze_symbol_profile(&conn, 0.0, None).shape, ComponentShape::OneSidedConnector { .. }));

        let mcu = mk_detail("MCU:QFP48", vec![
            mk_pin("1", "PA0", -12.7, 0.0, 0.0),
            mk_pin("2", "PB0", 12.7, 0.0, 180.0),
            mk_pin("3", "VDD", 0.0, 12.7, 270.0),
            mk_pin("4", "GND", 0.0, -12.7, 90.0),
        ]);
        assert!(analyze_symbol_profile(&mcu, 0.0, None).is_four_sided());
    }

    #[test]
    fn enforces_min_point_to_point_grid_wire_length_between_facing_pins() {
        let res = mk_detail("Device:R", vec![mk_pin("1", "~", 0.0, 3.81, 270.0), mk_pin("2", "~", 0.0, -3.81, 90.0)]);
        let mut pins = BTreeMap::new();
        pins.insert("1".into(), "SIG_A".into());
        pins.insert("2".into(), "SIG_B".into());
        let spec = DeclarativeComponentSpec {
            reference: "R1".into(), uuid: None, lib_id: "Device:R".into(), value: "10k".into(),
            footprint: None, role: None, angle: Some(90.0), mirror: None, at_mm: None,
            grid_col: None, grid_row: None, unit: None, dnp: None, pins, fields: BTreeMap::new(),
        };
        // Anchor faces RIGHT (+X) at x=50.8, y=50.8. At cx=57.15, R1's left pin sits at 53.34 (only 2.54mm away -> too close!)
        let anchor = vec![ConnectedPinAnchor { net: "SIG_A".into(), x: 50.8, y: 50.8, outward_dx: 1.0, outward_dy: 0.0 }];
        assert!(violates_min_p2p_spacing(&spec, &res, 57.15, 50.8, 90.0, &anchor));
        // At cx=62.23, left pin sits at 58.42 (7.62mm = 3 grid units away -> clean!)
        assert!(!violates_min_p2p_spacing(&spec, &res, 62.23, 50.8, 90.0, &anchor));
    }
}

//! Polarity- and signal-flow-driven component orientation solver.
//! Evaluates all 4 cardinal angles against real KiCad world pin transforms so
//! supply pins face UP, ground pins face DOWN, connectors face inward, and
//! series passives/diodes flow left-to-right.

use super::sch_ast::{compute_world_pins, PlacedPinWorld};
use super::sch_block_classify::{is_ground_rail, is_supply_rail, pin_mapped_net, BlockLane};
use super::sch_block_engine::DeclarativeComponentSpec;
use super::sch_block_topology::{analyze_symbol_profile, ComponentShape};
use super::sym_lib::SymbolDetail;
use std::collections::BTreeSet;

fn is_anode_pin(pin: &PlacedPinWorld) -> bool {
    let n = pin.pin_name.trim().to_uppercase();
    n == "A" || n == "ANODE" || n == "+" || n == "IN" || n == "VI" || n == "VIN" || n == "VBUS"
}

fn is_cathode_pin(pin: &PlacedPinWorld) -> bool {
    let n = pin.pin_name.trim().to_uppercase();
    n == "K" || n == "CATHODE" || n == "-" || n == "OUT" || n == "VO" || n == "VOUT" || n == "SW" || n == "LX"
}

fn is_transistor_like(spec: &DeclarativeComponentSpec) -> bool {
    let lib = spec.lib_id.to_ascii_lowercase();
    let r = spec.reference.trim().to_ascii_uppercase();
    r.starts_with('Q')
        || lib.contains("transistor")
        || lib.contains(":q_")
        || lib.contains("mosfet")
}

fn is_regulator_like(spec: &DeclarativeComponentSpec) -> bool {
    let lib = spec.lib_id.to_ascii_lowercase();
    lib.contains("regulator")
        || lib.contains("ldo")
        || lib.contains("ams1117")
        || lib.contains("lm78")
        || lib.contains("ap2112")
        || lib.contains("buck")
        || lib.contains("boost")
}

fn is_gate_or_base(pin: &PlacedPinWorld) -> bool {
    let n = pin.pin_name.trim().to_ascii_uppercase();
    matches!(n.as_str(), "G" | "GATE" | "B" | "BASE")
}

fn is_drain_or_collector(pin: &PlacedPinWorld) -> bool {
    let n = pin.pin_name.trim().to_ascii_uppercase();
    matches!(n.as_str(), "D" | "DRAIN" | "C" | "COLLECTOR")
}

fn is_source_or_emitter(pin: &PlacedPinWorld) -> bool {
    let n = pin.pin_name.trim().to_ascii_uppercase();
    matches!(n.as_str(), "S" | "SOURCE" | "E" | "EMITTER")
}

/// Evaluates `[0, 90, 180, 270]` against real KiCad world pin transforms to guarantee
/// electrically upright, non-inverted component placement.
pub(super) fn solve_component_angle(
    spec: &DeclarativeComponentSpec,
    detail: &SymbolDetail,
    lane: BlockLane,
    upstream_nets: &BTreeSet<String>,
    downstream_nets: &BTreeSet<String>,
) -> f64 {
    if let Some(explicit) = spec.angle {
        return explicit;
    }
    let candidates = [0.0_f64, 90.0, 180.0, 270.0];
    let mut best_angle = 0.0;
    let mut best_score = f64::NEG_INFINITY;
    let mirror = spec.mirror.as_deref();
    let is_transistor = is_transistor_like(spec);
    let is_regulator = is_regulator_like(spec);

    for &ang in &candidates {
        let pins = compute_world_pins(&detail.pins, 0.0, 0.0, ang, mirror);
        let mut score = match ang as i32 {
            0 => 0.4,
            90 => 0.3,
            180 => 0.2,
            _ => 0.1,
        };

        if is_transistor && pins.len() <= 4 {
            score += if (ang - 0.0).abs() < 0.01 { 8.0 } else { 0.0 };
            for pin in &pins {
                let net = pin_mapped_net(spec, &pin.pin_number, &pin.pin_name);
                if is_gate_or_base(pin) {
                    score += if pin.outward_dx < -0.5 { 36.0 } else { -18.0 };
                } else if is_supply_rail(net) {
                    score += if pin.outward_dy < -0.5 { 44.0 } else { -30.0 };
                } else if is_ground_rail(net) {
                    score += if pin.outward_dy > 0.5 { 44.0 } else { -30.0 };
                } else if is_drain_or_collector(pin) {
                    score += if pin.outward_dy < -0.5 { 24.0 } else if pin.outward_dy > 0.5 { 8.0 } else { -14.0 };
                } else if is_source_or_emitter(pin) {
                    score += if pin.outward_dy > 0.5 { 24.0 } else if pin.outward_dy < -0.5 { 8.0 } else { -14.0 };
                }
            }
            if score > best_score {
                best_score = score;
                best_angle = ang;
            }
            continue;
        }

        match lane {
            BlockLane::Shunt | BlockLane::PullUp => {
                for pin in &pins {
                    let net = pin_mapped_net(spec, &pin.pin_number, &pin.pin_name);
                    score += if pin.outward_dy.abs() > 0.5 { 18.0 } else { -18.0 };
                    if is_supply_rail(net) {
                        score += if pin.outward_dy < -0.5 { 45.0 } else { -45.0 };
                    } else if is_ground_rail(net) {
                        score += if pin.outward_dy > 0.5 { 45.0 } else { -45.0 };
                    } else if !net.is_empty() && !net.eq_ignore_ascii_case("NC") {
                        if lane == BlockLane::PullUp {
                            score += if pin.outward_dy > 0.5 { 22.0 } else { -12.0 };
                        } else {
                            score += if pin.outward_dy < -0.5 { 22.0 } else { -12.0 };
                        }
                    }
                    // Polarized diode/LED/cap checks: LED anode UP / cathode DOWN; TVS/Zener cathode UP / anode DOWN
                    let lib_lower = spec.lib_id.to_ascii_lowercase();
                    let is_led = lib_lower.contains("led") || spec.reference.to_ascii_uppercase().starts_with("LED");
                    if is_led {
                        if is_anode_pin(pin) && pin.outward_dy < -0.5 {
                            score += 14.0;
                        }
                        if is_cathode_pin(pin) && pin.outward_dy > 0.5 {
                            score += 14.0;
                        }
                    } else {
                        if is_cathode_pin(pin) && pin.outward_dy < -0.5 {
                            score += 8.0;
                        }
                        if is_anode_pin(pin) && pin.outward_dy > 0.5 {
                            score += 8.0;
                        }
                    }
                }
            }
            BlockLane::InputSeries | BlockLane::OutputSeries => {
                for pin in &pins {
                    let net = pin_mapped_net(spec, &pin.pin_number, &pin.pin_name);
                    score += if pin.outward_dx.abs() > 0.5 { 20.0 } else { -20.0 };
                    if !net.is_empty() {
                        let is_up = upstream_nets.contains(net);
                        let is_down = downstream_nets.contains(net);
                        if is_up && !is_down {
                            score += if pin.outward_dx < -0.5 { 32.0 } else { -24.0 };
                        } else if is_down && !is_up {
                            score += if pin.outward_dx > 0.5 { 32.0 } else { -24.0 };
                        }
                    }
                    if is_anode_pin(pin) {
                        score += if pin.outward_dx < -0.5 { 28.0 } else { -28.0 };
                    }
                    if is_cathode_pin(pin) {
                        score += if pin.outward_dx > 0.5 { 28.0 } else { -28.0 };
                    }
                }
            }
            BlockLane::Input | BlockLane::Output => {
                let want_right = lane == BlockLane::Input;
                let (mut sup_y, mut sup_n, mut gnd_y, mut gnd_n) = (0.0, 0.0, 0.0, 0.0);
                for pin in &pins {
                    let inward = if want_right {
                        pin.outward_dx > 0.5
                    } else {
                        pin.outward_dx < -0.5
                    };
                    let outward = if want_right {
                        pin.outward_dx < -0.5
                    } else {
                        pin.outward_dx > 0.5
                    };
                    if inward {
                        score += 24.0;
                    } else if outward {
                        score -= 24.0;
                    }
                    let net = pin_mapped_net(spec, &pin.pin_number, &pin.pin_name);
                    if is_supply_rail(net) {
                        sup_y += pin.y;
                        sup_n += 1.0;
                    } else if is_ground_rail(net) {
                        gnd_y += pin.y;
                        gnd_n += 1.0;
                    }
                }
                if sup_n > 0.0 && gnd_n > 0.0 && (sup_y / sup_n) < (gnd_y / gnd_n) {
                    score += 14.0;
                }
            }
            BlockLane::MainIc => {
                let profile = analyze_symbol_profile(detail, ang, mirror);
                // 1-sided connectors placed as block anchors (e.g., USB-C or Header block):
                // orient pins horizontally inward (toward downstream/right by default) with supply pins above GND.
                if matches!(profile.shape, ComponentShape::OneSidedConnector { .. }) {
                    let (mut sup_y, mut sup_n, mut gnd_y, mut gnd_n) = (0.0, 0.0, 0.0, 0.0);
                    for pin in &pins {
                        score += if pin.outward_dx > 0.5 {
                            22.0
                        } else if pin.outward_dx < -0.5 {
                            12.0
                        } else {
                            -20.0
                        };
                        let net = pin_mapped_net(spec, &pin.pin_number, &pin.pin_name);
                        if is_supply_rail(net) {
                            sup_y += pin.y;
                            sup_n += 1.0;
                        } else if is_ground_rail(net) {
                            gnd_y += pin.y;
                            gnd_n += 1.0;
                        }
                    }
                    if sup_n > 0.0 && gnd_n > 0.0 && (sup_y / sup_n) < (gnd_y / gnd_n) {
                        score += 18.0;
                    }
                } else {
                    // 4-sided ICs stay strictly upright (0 deg); compact 3-6 pin regulators may orient cleanly for IN->OUT flow.
                    let upright_bonus = if profile.is_four_sided() {
                        90.0
                    } else if is_regulator && pins.len() <= 6 {
                        18.0
                    } else {
                        60.0
                    };
                    score += if (ang - 0.0).abs() < 0.01 {
                        upright_bonus
                    } else if (ang - 180.0).abs() < 0.01 {
                        10.0
                    } else {
                        -45.0
                    };
                    for pin in &pins {
                        let net = pin_mapped_net(spec, &pin.pin_number, &pin.pin_name);
                        if is_regulator {
                            if is_anode_pin(pin) {
                                score += if pin.outward_dx < -0.5 { 28.0 } else if pin.outward_dx > 0.5 { -22.0 } else { 0.0 };
                            }
                            if is_cathode_pin(pin) {
                                score += if pin.outward_dx > 0.5 { 28.0 } else if pin.outward_dx < -0.5 { -22.0 } else { 0.0 };
                            }
                        }
                        if is_supply_rail(net) {
                            if pin.outward_dy < -0.5 {
                                score += 30.0;
                            } else if pin.outward_dy > 0.5 {
                                score -= 30.0;
                            }
                        }
                        if is_ground_rail(net) {
                            if pin.outward_dy > 0.5 {
                                score += 34.0;
                            } else if pin.outward_dy < -0.5 {
                                score -= 34.0;
                            }
                        }
                    }
                }
            }
            BlockLane::TestPoint => {
                for pin in &pins {
                    if pin.outward_dy > 0.5 {
                        score += 16.0;
                    } else if pin.outward_dx < -0.5 {
                        score += 10.0;
                    }
                }
            }
        }

        if score > best_score {
            best_score = score;
            best_angle = ang;
        }
    }
    best_angle
}

#[cfg(test)]
mod tests {
    use super::*;
    use super::super::sym_lib::SymbolPinDef;
    use std::collections::BTreeMap;

    fn make_pin(num: &str, name: &str, rx: f64, ry: f64, angle: f64) -> SymbolPinDef {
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

    fn make_detail(lib_id: &str, pins: Vec<SymbolPinDef>) -> SymbolDetail {
        SymbolDetail {
            lib_id: lib_id.into(),
            library: "Device".into(),
            name: "Part".into(),
            properties: BTreeMap::new(),
            pins,
            raw_lib_symbols_entries: vec![],
        }
    }

    fn make_spec(ref_des: &str, lib_id: &str, pins: &[(&str, &str)]) -> DeclarativeComponentSpec {
        DeclarativeComponentSpec {
            reference: ref_des.into(),
            uuid: None,
            lib_id: lib_id.into(),
            value: "100nF".into(),
            footprint: None,
            role: None,
            angle: None,
            mirror: None,
            at_mm: None,
            grid_col: None,
            grid_row: None,
            unit: None,
            dnp: None,
            pins: pins.iter().map(|(k, v)| ((*k).into(), (*v).into())).collect(),
            fields: BTreeMap::new(),
        }
    }

    #[test]
    fn decoupling_cap_flips_180_when_pin1_is_gnd_and_pin2_is_supply() {
        let cap = make_detail(
            "Device:C",
            vec![
                make_pin("1", "~", 0.0, 3.81, 270.0),
                make_pin("2", "~", 0.0, -3.81, 90.0),
            ],
        );
        let spec = make_spec("C1", "Device:C", &[("1", "GND"), ("2", "+3V3")]);
        let ang = solve_component_angle(&spec, &cap, BlockLane::Shunt, &BTreeSet::new(), &BTreeSet::new());
        assert_eq!(ang, 180.0);
        let world = compute_world_pins(&cap.pins, 0.0, 0.0, ang, None);
        assert!(world.iter().find(|p| p.pin_number == "1").unwrap().outward_dy > 0.5);
        assert!(world.iter().find(|p| p.pin_number == "2").unwrap().outward_dy < -0.5);
    }

    #[test]
    fn series_diode_orients_anode_left_and_cathode_right() {
        let diode = make_detail(
            "Device:D",
            vec![
                make_pin("1", "K", -3.81, 0.0, 0.0),
                make_pin("2", "A", 3.81, 0.0, 180.0),
            ],
        );
        let spec = make_spec("D1", "Device:D", &[("1", "VBUS_PROT"), ("2", "VBUS")]);
        let ang = solve_component_angle(&spec, &diode, BlockLane::InputSeries, &BTreeSet::new(), &BTreeSet::new());
        assert_eq!(ang, 180.0);
    }

    #[test]
    fn input_connector_flips_rightward_into_block() {
        let conn = make_detail(
            "Connector_Generic:Conn_01x02",
            vec![
                make_pin("1", "Pin_1", -5.08, 0.0, 0.0),
                make_pin("2", "Pin_2", -5.08, -2.54, 0.0),
            ],
        );
        let spec = make_spec("J1", "Connector_Generic:Conn_01x02", &[("1", "+5V"), ("2", "GND")]);
        let ang = solve_component_angle(&spec, &conn, BlockLane::Input, &BTreeSet::new(), &BTreeSet::new());
        assert_eq!(ang, 180.0);
    }

    #[test]
    fn nmos_orients_gate_left_drain_up_source_down() {
        let nmos = make_detail(
            "Device:Q_NMOS_GDS",
            vec![
                make_pin("1", "G", -5.08, 0.0, 0.0),
                make_pin("2", "D", 2.54, 5.08, 270.0),
                make_pin("3", "S", 2.54, -5.08, 90.0),
            ],
        );
        let spec = make_spec("Q1", "Device:Q_NMOS_GDS", &[("1", "PWM_DRV"), ("2", "MOTOR_NEG"), ("3", "GND")]);
        let ang = solve_component_angle(&spec, &nmos, BlockLane::MainIc, &BTreeSet::new(), &BTreeSet::new());
        assert_eq!(ang, 0.0);
    }

    #[test]
    fn ldo_regulator_keeps_vi_left_vo_right_gnd_down() {
        let ldo = make_detail(
            "Regulator_Linear:AMS1117-3.3",
            vec![
                make_pin("1", "GND", 0.0, -5.08, 90.0),
                make_pin("2", "VO", 7.62, 0.0, 180.0),
                make_pin("3", "VI", -7.62, 0.0, 0.0),
            ],
        );
        let spec = make_spec("U1", "Regulator_Linear:AMS1117-3.3", &[("1", "GND"), ("2", "+3V3"), ("3", "+5V")]);
        let ang = solve_component_angle(&spec, &ldo, BlockLane::MainIc, &BTreeSet::new(), &BTreeSet::new());
        assert_eq!(ang, 0.0);
    }
}

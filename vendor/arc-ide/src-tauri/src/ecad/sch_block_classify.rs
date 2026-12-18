//! Connectivity-aware block lane classification and power-rail helpers
//! for declarative KiCad schematic synthesis.

use super::sch_block_engine::DeclarativeComponentSpec;
use super::sym_lib::SymbolDetail;
use std::collections::BTreeSet;

/// Functional signal-flow lane inside a schematic block (left -> right + top/bottom rail rows).
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub(super) enum BlockLane {
    Input,
    InputSeries,
    MainIc,
    OutputSeries,
    Output,
    PullUp,
    Shunt,
    TestPoint,
}

#[derive(Debug, Clone)]
pub(super) struct ClassifiedComponent<'a> {
    pub spec: &'a DeclarativeComponentSpec,
    pub detail: SymbolDetail,
    pub lane: BlockLane,
    pub affinity_x: f64,
}

pub(super) fn is_ground_rail(net: &str) -> bool {
    matches!(
        net.trim().to_uppercase().as_str(),
        "GND" | "GNDA" | "AGND" | "VSS" | "VSSA" | "PGND" | "DGND" | "GND_PWR" | "GNDD" | "COM"
    )
}

pub(super) fn is_supply_rail(net: &str) -> bool {
    let u = net.trim().to_uppercase();
    if (u.starts_with('+') || u.starts_with('-')) && u.ends_with('V') {
        return true;
    }
    if u.starts_with("+3V")
        || u.starts_with("+5V")
        || u.starts_with("+1V")
        || u.starts_with("+2V")
        || u.starts_with("+12V")
        || u.starts_with("+24V")
        || u.starts_with("+9V")
        || u.starts_with("+15V")
        || u.starts_with("-5V")
        || u.starts_with("-12V")
    {
        return true;
    }
    matches!(
        u.as_str(),
        "VCC"
            | "VDD"
            | "VDDA"
            | "VDDD"
            | "VBUS"
            | "VIN"
            | "VEE"
            | "VM"
            | "VBAT"
            | "AVDD"
            | "DVDD"
            | "VREF"
            | "VDDIO"
    )
}

pub(super) fn is_rail(net: &str) -> bool {
    is_ground_rail(net) || is_supply_rail(net)
}

pub(super) fn power_symbol_id(rail: &str) -> String {
    format!(
        "power:{}",
        if rail.eq_ignore_ascii_case("AGND") {
            "GNDA"
        } else {
            rail
        }
    )
}

pub(super) fn pin_mapped_net<'a>(
    spec: &'a DeclarativeComponentSpec,
    pin_number: &str,
    pin_name: &str,
) -> &'a str {
    spec.pins
        .get(pin_number)
        .or_else(|| spec.pins.get(pin_name))
        .map(|s| s.trim())
        .unwrap_or("")
}

fn is_connector_like(spec: &DeclarativeComponentSpec) -> bool {
    spec.lib_id.starts_with("Connector")
        || spec.reference.starts_with("BT")
        || spec.reference.starts_with('J')
        || spec.reference.starts_with('P')
}

fn looks_like_output_connector(spec: &DeclarativeComponentSpec) -> bool {
    let val = spec.value.to_uppercase();
    let has_out_hint = val.contains("OUT")
        || val.contains("LOAD")
        || val.contains("MOTOR")
        || val.contains("SERVO")
        || val.contains("HEADER")
        || val.contains("DEBUG")
        || val.contains("SWD")
        || val.contains("UART");
    let has_in_hint = val.contains("USB")
        || val.contains("PWR")
        || val.contains("POWER")
        || val.contains("BAT")
        || val.contains("DC_IN")
        || val.contains("VIN")
        || spec.reference.starts_with("BT");
    has_out_hint && !has_in_hint
}

fn is_series_power_part(spec: &DeclarativeComponentSpec) -> bool {
    let r = spec.reference.to_uppercase();
    r.starts_with('F') || r.starts_with("FB") || r.starts_with('L') || r.starts_with('D')
}

fn natural_ref_key(reference: &str) -> (String, u32) {
    let prefix: String = reference
        .chars()
        .take_while(|c| !c.is_ascii_digit())
        .collect();
    let num = reference
        .chars()
        .skip_while(|c| !c.is_ascii_digit())
        .collect::<String>()
        .parse::<u32>()
        .unwrap_or(0);
    (prefix, num)
}

/// Classifies all components in a block into left-to-right signal-flow lanes and
/// upper/lower rail rows, using explicit `role` hints plus net-graph topology.
pub(super) fn classify_block_components<'a>(
    components: &'a [DeclarativeComponentSpec],
    details: Vec<SymbolDetail>,
) -> Vec<ClassifiedComponent<'a>> {
    let mut initial_lanes: Vec<BlockLane> = Vec::with_capacity(components.len());
    let has_explicit_input = components.iter().any(|c| {
        c.role
            .as_deref()
            .is_some_and(|r| r.eq_ignore_ascii_case("input"))
            || c.reference.starts_with("BT")
    });

    for (spec, detail) in components.iter().zip(&details) {
        let role = spec.role.as_deref().unwrap_or("").trim().to_lowercase();
        let lane = match role.as_str() {
            "input" | "power_input" | "switch" | "button" => BlockLane::Input,
            "input_series" | "protection" => BlockLane::InputSeries,
            "main_ic" | "ic" | "mcu" | "sensor" | "power" | "ldo" | "regulator" | "driver" => BlockLane::MainIc,
            "series" => BlockLane::OutputSeries,
            "output" => BlockLane::Output,
            "pullup" | "pull_up" => BlockLane::PullUp,
            "shunt" | "pulldown" | "pull_down" | "cc_sink" | "decoupling" | "bypass" | "filter" | "vcap" | "crystal_load" => BlockLane::Shunt,
            "testpoint" | "test_point" => BlockLane::TestPoint,
            _ => {
                if detail.pins.len() == 1 {
                    BlockLane::TestPoint
                } else if is_connector_like(spec) && detail.pins.len() <= 16 {
                    if looks_like_output_connector(spec) && has_explicit_input {
                        BlockLane::Output
                    } else if spec.reference.starts_with("BT")
                        || spec.reference.starts_with('J')
                        || detail.pins.len() <= 6
                    {
                        BlockLane::Input
                    } else {
                        BlockLane::MainIc
                    }
                } else if detail.pins.len() == 2 {
                    let nets: Vec<&str> = spec
                        .pins
                        .values()
                        .map(|n| n.trim())
                        .filter(|n| !n.is_empty() && !n.eq_ignore_ascii_case("NC"))
                        .collect();
                    let has_gnd = nets.iter().any(|n| is_ground_rail(n));
                    let has_sup = nets.iter().any(|n| is_supply_rail(n));
                    let has_sig = nets.iter().any(|n| !is_rail(n));
                    if has_gnd {
                        BlockLane::Shunt
                    } else if has_sup && has_sig && !is_series_power_part(spec) {
                        BlockLane::PullUp
                    } else {
                        BlockLane::OutputSeries
                    }
                } else {
                    BlockLane::MainIc
                }
            }
        };
        initial_lanes.push(lane);
    }

    let mut input_nets: BTreeSet<String> = BTreeSet::new();
    let mut ic_nets: BTreeSet<String> = BTreeSet::new();
    let mut output_nets: BTreeSet<String> = BTreeSet::new();
    let has_main_ic = initial_lanes.iter().any(|&l| l == BlockLane::MainIc);

    for (spec, &lane) in components.iter().zip(&initial_lanes) {
        let target = match lane {
            BlockLane::Input => &mut input_nets,
            BlockLane::MainIc => &mut ic_nets,
            BlockLane::Output => &mut output_nets,
            _ => continue,
        };
        for net in spec.pins.values() {
            let trimmed = net.trim();
            if !trimmed.is_empty() && !trimmed.eq_ignore_ascii_case("NC") && !is_ground_rail(trimmed) {
                target.insert(trimmed.to_string());
            }
        }
    }

    for (idx, spec) in components.iter().enumerate() {
        if initial_lanes[idx] != BlockLane::OutputSeries || !has_main_ic {
            continue;
        }
        let touches_input = spec.pins.values().any(|n| input_nets.contains(n.trim()));
        let touches_output = spec.pins.values().any(|n| output_nets.contains(n.trim()));
        if touches_input && !touches_output {
            initial_lanes[idx] = BlockLane::InputSeries;
        }
    }

    let mut out: Vec<ClassifiedComponent<'a>> = components
        .iter()
        .zip(details)
        .zip(initial_lanes)
        .map(|((spec, detail), lane)| {
            let affinity_x = match lane {
                BlockLane::Input => 0.0,
                BlockLane::InputSeries => 0.25,
                BlockLane::MainIc => 0.5,
                BlockLane::OutputSeries => 0.75,
                BlockLane::Output => 1.0,
                BlockLane::TestPoint => 0.9,
                BlockLane::PullUp | BlockLane::Shunt => {
                    let (mut sum, mut count) = (0.0, 0.0);
                    for net in spec.pins.values() {
                        let t = net.trim();
                        if t.is_empty() || is_ground_rail(t) {
                            continue;
                        }
                        if input_nets.contains(t) && !output_nets.contains(t) {
                            sum += 0.15;
                            count += 1.0;
                        } else if output_nets.contains(t) && !input_nets.contains(t) {
                            sum += 0.85;
                            count += 1.0;
                        } else if ic_nets.contains(t) {
                            sum += 0.5;
                            count += 1.0;
                        }
                    }
                    if count > 0.0 { sum / count } else { 0.5 }
                }
            };
            ClassifiedComponent { spec, detail, lane, affinity_x }
        })
        .collect();

    out.sort_by(|a, b| {
        a.lane
            .cmp(&b.lane)
            .then_with(|| a.affinity_x.total_cmp(&b.affinity_x))
            .then_with(|| natural_ref_key(&a.spec.reference).cmp(&natural_ref_key(&b.spec.reference)))
    });
    out
}

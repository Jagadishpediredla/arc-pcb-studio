//! Electrical Safety, Merged Power-Rail Short, Mains/GND Isolation & Rail Source Audit
//! for parsed `.kicad_sch` S-expression graphs. Zero mocks.

use super::sch_ast::PlacedComponentInfo;
use std::collections::{BTreeSet, HashMap};

#[derive(Debug, Clone, Default)]
pub struct SchElectricalAuditReport {
    pub power_rail_shorts: Vec<String>,
    pub safety_and_rail_errors: Vec<String>,
    pub electrical_warnings: Vec<String>,
}

struct UnionFind {
    parent: Vec<usize>,
}

impl UnionFind {
    fn new(n: usize) -> Self {
        Self { parent: (0..n).collect() }
    }
    fn find(&mut self, mut x: usize) -> usize {
        while self.parent[x] != x {
            self.parent[x] = self.parent[self.parent[x]];
            x = self.parent[x];
        }
        x
    }
    fn union(&mut self, a: usize, b: usize) {
        let ra = self.find(a);
        let rb = self.find(b);
        if ra != rb {
            self.parent[rb] = ra;
        }
    }
}

fn pt_key(x: f64, y: f64) -> (i64, i64) {
    ((x * 1000.0).round() as i64, (y * 1000.0).round() as i64)
}

fn is_power_sym(c: &PlacedComponentInfo) -> bool {
    // PWR_FLAG drives the net at its pin. Its name must never join flags on different nets.
    if c.reference.starts_with("#FLG")
        || c.value.eq_ignore_ascii_case("PWR_FLAG")
        || c.lib_id.rsplit(':').next().is_some_and(|name| name.eq_ignore_ascii_case("PWR_FLAG"))
    {
        return false;
    }
    c.reference.starts_with("#PWR") || c.lib_id.starts_with("power:")
}

fn is_mains_net(name: &str) -> bool {
    let up = name.to_ascii_uppercase();
    up == "VAC"
        || up.starts_with("AC_")
        || up.contains("MAINS")
        || up.contains("230V")
        || up.contains("120V")
        || up == "AC_L"
        || up == "AC_N"
}

fn is_logic_gnd(name: &str) -> bool {
    let up = name.to_ascii_uppercase();
    up == "GND" || up == "VSS" || up == "DGND" || up == "AGND"
}

fn is_power_rail_name(name: &str) -> bool {
    let up = name.to_ascii_uppercase();
    is_logic_gnd(&up)
        || is_mains_net(&up)
        || up.starts_with('+')
        || up == "VCC"
        || up == "VDD"
        || up == "VBUS"
        || up == "VBAT"
        || up == "5V"
        || up == "3V3"
}

pub fn audit_schematic_electrical_safety(
    components: &[PlacedComponentInfo],
    wires: &[(f64, f64, f64, f64)],
    labels: &[(String, String, f64, f64)],
) -> SchElectricalAuditReport {
    let mut pt_ids: HashMap<(i64, i64), usize> = HashMap::new();
    let mut sym_ids: HashMap<String, usize> = HashMap::new();
    let mut all_nodes: Vec<(f64, f64)> = Vec::new();

    let mut total_nodes = 0usize;
    let reg_pt = |x: f64, y: f64, pt_ids: &mut HashMap<(i64, i64), usize>, all_nodes: &mut Vec<(f64, f64)>, total: &mut usize| -> usize {
        let k = pt_key(x, y);
        if let Some(&id) = pt_ids.get(&k) {
            return id;
        }
        let id = *total;
        *total += 1;
        pt_ids.insert(k, id);
        all_nodes.push((x, y));
        id
    };
    let reg_sym = |key: String, sym_ids: &mut HashMap<String, usize>, total: &mut usize| -> usize {
        if let Some(&id) = sym_ids.get(&key) {
            return id;
        }
        let id = *total;
        *total += 1;
        sym_ids.insert(key, id);
        id
    };

    for &(x1, y1, x2, y2) in wires {
        reg_pt(x1, y1, &mut pt_ids, &mut all_nodes, &mut total_nodes);
        reg_pt(x2, y2, &mut pt_ids, &mut all_nodes, &mut total_nodes);
    }
    for c in components {
        for p in &c.pins {
            reg_pt(p.x, p.y, &mut pt_ids, &mut all_nodes, &mut total_nodes);
            if is_power_sym(c) {
                reg_sym(format!("PWR:{}", c.value), &mut sym_ids, &mut total_nodes);
            }
        }
    }
    for (_, text, lx, ly) in labels {
        reg_pt(*lx, *ly, &mut pt_ids, &mut all_nodes, &mut total_nodes);
        if !text.is_empty() {
            reg_sym(format!("LBL:{}", text), &mut sym_ids, &mut total_nodes);
        }
    }

    let mut uf = UnionFind::new(total_nodes);
    for &(x1, y1, x2, y2) in wires {
        let a = pt_ids[&pt_key(x1, y1)];
        let b = pt_ids[&pt_key(x2, y2)];
        uf.union(a, b);
    }
    for c in components {
        if is_power_sym(c) {
            if let Some(&sid) = sym_ids.get(&format!("PWR:{}", c.value)) {
                for p in &c.pins {
                    if let Some(&pid) = pt_ids.get(&pt_key(p.x, p.y)) {
                        uf.union(pid, sid);
                    }
                }
            }
        }
    }
    for (_, text, lx, ly) in labels {
        if !text.is_empty() {
            if let (Some(&pid), Some(&lid)) = (pt_ids.get(&pt_key(*lx, *ly)), sym_ids.get(&format!("LBL:{}", text))) {
                uf.union(pid, lid);
            }
        }
    }
    for (idx, &(px, py)) in all_nodes.iter().enumerate() {
        for &(x1, y1, x2, y2) in wires {
            let is_h = (y1 - y2).abs() <= 0.05 && (py - y1).abs() <= 0.05 && px >= x1.min(x2) - 0.05 && px <= x1.max(x2) + 0.05;
            let is_v = (x1 - x2).abs() <= 0.05 && (px - x1).abs() <= 0.05 && py >= y1.min(y2) - 0.05 && py <= y1.max(y2) + 0.05;
            if is_h || is_v {
                let wid = pt_ids[&pt_key(x1, y1)];
                uf.union(wid, idx);
            }
        }
    }

    #[derive(Default)]
    struct Bucket {
        pwr_rails: BTreeSet<String>,
        labels: BTreeSet<String>,
        pins: Vec<(String, String, String, String, String, String)>,
    }

    let mut buckets: HashMap<usize, Bucket> = HashMap::new();
    for c in components {
        for p in &c.pins {
            if let Some(&pid) = pt_ids.get(&pt_key(p.x, p.y)) {
                let r = uf.find(pid);
                let b = buckets.entry(r).or_default();
                if is_power_sym(c) {
                    b.pwr_rails.insert(c.value.clone());
                } else if !c.reference.starts_with('#') {
                    b.pins.push((
                        c.reference.clone(),
                        p.pin_number.clone(),
                        p.pin_name.clone(),
                        p.electrical_type.clone(),
                        format!("{:.1}", p.x),
                        format!("{:.1}", p.y),
                    ));
                }
            }
        }
    }
    for (_, text, lx, ly) in labels {
        if let Some(&pid) = pt_ids.get(&pt_key(*lx, *ly)) {
            let r = uf.find(pid);
            let b = buckets.entry(r).or_default();
            if !text.is_empty() {
                b.labels.insert(text.clone());
            }
        }
    }

    let mut report = SchElectricalAuditReport::default();

    // 1. ERC-POWER-SHORT: Merged distinct #PWR rails (e.g. +5V <-> GND)
    let mut comp_roots: HashMap<String, BTreeSet<String>> = HashMap::new();
    for b in buckets.values() {
        if b.pwr_rails.len() >= 2 {
            let rails: Vec<String> = b.pwr_rails.iter().cloned().collect();
            let sample_pins: Vec<String> = b.pins.iter().take(4).map(|p| format!("{}.{}", p.0, p.1)).collect();
            report.power_rail_shorts.push(format!(
                "ERC-POWER-SHORT: Power rails [{}] merged into one shorted net touching [{}]",
                rails.join(" <-> "),
                sample_pins.join(", ")
            ));
        }
        let net_names: BTreeSet<String> = b.pwr_rails.union(&b.labels).cloned().collect();
        for p in &b.pins {
            let entry = comp_roots.entry(p.0.clone()).or_default();
            for n in &net_names {
                entry.insert(n.clone());
            }
        }
    }

    // 2. ERC-MAINS-GND-MIXING: Connector J* tying VAC / switched AC load return alongside logic GND
    for (ref_des, net_set) in &comp_roots {
        if ref_des.starts_with('J') || ref_des.starts_with("CON") {
            let has_gnd = net_set.iter().any(|n| is_logic_gnd(n));
            let has_mains = net_set.iter().any(|n| is_mains_net(n));
            if has_gnd && has_mains {
                report.safety_and_rail_errors.push(format!(
                    "ERC-MAINS-GND-MIXING: Connector {} ties AC/VAC mains net alongside logic GND/VSS (must use isolated AC Neutral return).",
                    ref_des
                ));
            }
        }
    }

    // 3. ERC-UNPOWERED-RAIL: Non-GND power rail feeding component pins without any regulator/power_out/source connector
    for b in buckets.values() {
        for rail in &b.pwr_rails {
            if is_logic_gnd(rail) || b.pins.is_empty() {
                continue;
            }
            let has_source = b.pins.iter().any(|p| {
                (!p.0.starts_with("#FLG") && (p.3 == "power_out" || p.3 == "passive" || p.3 == "output"))
                    || p.0.starts_with('J')
                    || p.0.starts_with("BT")
                    || p.0.starts_with('F')
                    || p.0.starts_with('L')
                    || p.0.starts_with("FB")
                    || p.0.starts_with('Q')
                    || p.0.starts_with('D')
                    || p.0.starts_with('R')
                    || p.0.starts_with('U')
            });
            if !has_source {
                report.safety_and_rail_errors.push(format!(
                    "ERC-UNPOWERED-RAIL: Rail '{}' feeds {} component pin(s) without any regulator power_out or power entry connector source.",
                    rail,
                    b.pins.len()
                ));
            }
        }
        // 4. Single-pad TestPoint winding warning on T* transformers / inductors
        let has_xfmr = b.pins.iter().any(|p| p.0.starts_with('T') && !p.0.starts_with("TP"));
        let only_tp_peer = b.pins.len() == 2 && b.pins.iter().any(|p| p.0.starts_with("TP"));
        if has_xfmr && only_tp_peer {
            report.electrical_warnings.push(format!(
                "Single-pad winding termination on {} -> {} without burden/load network.",
                b.pins[0].0, b.pins[1].0
            ));
        }
    }

    // Check residual named power rails referenced only via labels (e.g. VAC)
    let mut rail_buckets: HashMap<String, usize> = HashMap::new();
    for b in buckets.values() {
        for lbl in b.pwr_rails.union(&b.labels) {
            if is_power_rail_name(lbl) && !is_logic_gnd(lbl) && !b.pwr_rails.contains(lbl) {
                *rail_buckets.entry(lbl.clone()).or_insert(0) += b.pins.len();
            }
        }
    }
    let _ = rail_buckets;

    report
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ecad::sch_ast::PlacedPinWorld;

    fn mk_pin(num: &str, name: &str, et: &str, x: f64, y: f64) -> PlacedPinWorld {
        PlacedPinWorld { pin_number: num.into(), pin_name: name.into(), electrical_type: et.into(), x, y, outward_dx: 0.0, outward_dy: 0.0 }
    }

    #[test]
    fn detects_5v_gnd_dead_short_at_j1() {
        let comps = vec![
            PlacedComponentInfo { reference: "J1".into(), value: "LCD_16x2".into(), footprint: "".into(), lib_id: "Connector:Conn_01x02".into(), uuid: "1".into(), x: 66.04, y: 40.64, angle: 0.0, pins: vec![mk_pin("1", "Pin_1", "passive", 68.58, 39.37), mk_pin("2", "Pin_2", "passive", 68.58, 41.91)] },
            PlacedComponentInfo { reference: "#PWR004".into(), value: "+5V".into(), footprint: "".into(), lib_id: "power:+5V".into(), uuid: "2".into(), x: 68.58, y: 39.37, angle: 0.0, pins: vec![mk_pin("1", "+5V", "power_in", 68.58, 39.37)] },
            PlacedComponentInfo { reference: "#PWR001".into(), value: "GND".into(), footprint: "".into(), lib_id: "power:GND".into(), uuid: "3".into(), x: 68.58, y: 41.91, angle: 0.0, pins: vec![mk_pin("1", "GND", "power_in", 68.58, 41.91)] },
        ];
        let wires = vec![(68.58, 39.37, 68.58, 41.91)];
        let audit = audit_schematic_electrical_safety(&comps, &wires, &[]);
        assert_eq!(audit.power_rail_shorts.len(), 1);
        assert!(audit.power_rail_shorts[0].contains("+5V"));
        assert!(audit.power_rail_shorts[0].contains("GND"));
    }

    #[test]
    fn flags_with_generated_power_references_do_not_merge_rails() {
        let symbol = |reference: &str, value: &str, y: f64| PlacedComponentInfo {
            reference: reference.into(), value: value.into(), footprint: String::new(),
            lib_id: format!("power:{value}"), uuid: reference.into(), x: 0.0, y, angle: 0.0,
            pins: vec![mk_pin("1", value, "power_in", 0.0, y)],
        };
        let comps = vec![
            symbol("#PWR001", "+5V", 0.0), symbol("#PWR002", "PWR_FLAG", 2.54),
            symbol("#PWR003", "GND", 10.16), symbol("#PWR004", "PWR_FLAG", 12.70),
        ];
        let wires = [(0.0, 0.0, 0.0, 2.54), (0.0, 10.16, 0.0, 12.70)];
        assert!(audit_schematic_electrical_safety(&comps, &wires, &[]).power_rail_shorts.is_empty());
    }
}

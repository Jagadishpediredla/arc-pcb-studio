//! Auto-Verification Engine: Schematic Net Integrity & Schematic<->PCB Topological Parity.
//!
//! Compares schematic S-expression net topology (including multi-sheet hierarchies) against
//! PCB `.kicad_pcb` pad nets and physical copper routing/zones (`IndependentConnectivityValidator`).

use super::net_types::{is_power_or_ground_kind, PcbNetGraph, SchematicNetGraph};
use serde_json::{json, Value};
use std::collections::{BTreeSet, HashMap};
use std::path::Path;

/// Auto-Verification 1: Schematic-only net health audit.
pub fn verify_schematic_nets(graph: &SchematicNetGraph) -> Value {
    let mut single_pin_nets = Vec::new();
    let mut power_missing_flag = Vec::new();

    for net in &graph.nets {
        if net.pins.len() == 1 && !net.pins[0].no_connect {
            let p = &net.pins[0];
            single_pin_nets.push(json!({
                "net": net.name,
                "pin": format!("{}.{}", p.reference, p.pin_number),
                "pin_name": p.pin_name,
            }));
        }
        if is_power_or_ground_kind(&net.kind) && net.pins.len() >= 2 && !net.has_pwr_flag {
            let has_power_out = net.pins.iter().any(|p| p.electrical_type == "power_out");
            if !has_power_out {
                power_missing_flag.push(net.name.clone());
            }
        }
    }

    let passed = single_pin_nets.is_empty();
    json!({
        "ok": true,
        "action": "verify_schematic",
        "passed": passed,
        "total_nets": graph.nets.len(),
        "single_pin_net_count": single_pin_nets.len(),
        "single_pin_nets": single_pin_nets,
        "power_rails_without_pwr_flag": power_missing_flag,
    })
}

/// Auto-Verification 2: Full Schematic <-> PCB Net Parity + Physical Copper Connectivity Audit.
pub fn verify_schematic_pcb_parity(sch_path: &Path, pcb_path: &Path) -> Result<Value, String> {
    let sch = SchematicNetGraph::from_schematic(sch_path)?;
    let pcb = PcbNetGraph::from_pcb(pcb_path)?;

    // 1. Compare physical components (ignore power symbols & #PWR/#FLG & fiducials/mounting holes without schematic symbols)
    let sch_refs: BTreeSet<String> = sch.comp_pins.keys().cloned().collect();
    let pcb_refs: BTreeSet<String> = pcb.footprints.iter().cloned().collect();

    let missing_on_pcb: Vec<String> = sch_refs.difference(&pcb_refs).cloned().collect();
    let extra_on_pcb: Vec<String> = pcb_refs
        .difference(&sch_refs)
        .filter(|r| !r.starts_with("MH") && !r.starts_with("FID") && !r.starts_with('H'))
        .cloned()
        .collect();

    // 2. Build canonical pin-group maps for true topological parity (independent of auto-generated Net-(...) names)
    let mut sch_groups: HashMap<usize, BTreeSet<(String, String)>> = HashMap::new();
    for (&(ref r, ref p), &nid) in &sch.pin_to_net {
        sch_groups.entry(nid).or_default().insert((r.clone(), p.clone()));
    }
    let is_shield_alias = |pin: &str| -> bool {
        matches!(
            pin.trim().to_ascii_uppercase().as_str(),
            "SH" | "S1" | "S2" | "S3" | "S4" | "MP" | "MP1" | "MP2" | "SHIELD" | "EP" | "PAD"
        )
    };
    let mut normalized_pcb_pad_to_net: HashMap<(String, String), String> = HashMap::new();
    for ((r, p), net_name) in &pcb.pad_to_net {
        let has_exact_in_sch = sch
            .comp_pins
            .get(r)
            .map(|pins| pins.iter().any(|ep| ep.pin_number == *p))
            .unwrap_or(false);
        if has_exact_in_sch || !is_shield_alias(p) {
            normalized_pcb_pad_to_net.insert((r.clone(), p.clone()), net_name.clone());
        } else if let Some(pins) = sch.comp_pins.get(r) {
            let mut mapped_any = false;
            for ep in pins {
                if is_shield_alias(&ep.pin_number) {
                    normalized_pcb_pad_to_net.insert((r.clone(), ep.pin_number.clone()), net_name.clone());
                    mapped_any = true;
                }
            }
            if !mapped_any {
                normalized_pcb_pad_to_net.insert((r.clone(), p.clone()), net_name.clone());
            }
        }
    }
    let mut pcb_groups: HashMap<String, BTreeSet<(String, String)>> = HashMap::new();
    for ((r, p), net_name) in &normalized_pcb_pad_to_net {
        pcb_groups.entry(net_name.clone()).or_default().insert((r.clone(), p.clone()));
    }

    let mut pin_mismatches = Vec::new();
    let mut matched_pins = 0usize;
    let mut total_checked_pins = 0usize;

    for (ref_u, pins) in &sch.comp_pins {
        if !pcb_refs.contains(ref_u) { continue; }
        for ep in pins {
            if ep.no_connect { continue; }
            total_checked_pins += 1;
            let key = (ref_u.clone(), ep.pin_number.clone());
            let sch_nid = sch.pin_to_net.get(&key).copied();
            let sch_net_name = sch_nid.map(|i| sch.nets[i].name.as_str()).unwrap_or("<unconnected>");
            let sch_peers: BTreeSet<(String, String)> = sch_nid
                .and_then(|i| sch_groups.get(&i))
                .map(|s| s.iter().filter(|(r, _)| pcb_refs.contains(r)).cloned().collect())
                .unwrap_or_default();

            let pcb_net_opt = normalized_pcb_pad_to_net.get(&key);
            let pcb_peers: BTreeSet<(String, String)> = pcb_net_opt
                .and_then(|nm| pcb_groups.get(nm))
                .map(|s| s.iter().filter(|(r, _)| sch_refs.contains(r)).cloned().collect())
                .unwrap_or_default();

            if sch_peers.len() <= 1 && pcb_peers.len() <= 1 {
                matched_pins += 1;
                continue;
            }
            if sch_peers == pcb_peers {
                matched_pins += 1;
            } else {
                let missing_peers: Vec<String> = sch_peers.difference(&pcb_peers).map(|(r, p)| format!("{}.{}", r, p)).collect();
                let extra_peers: Vec<String> = pcb_peers.difference(&sch_peers).map(|(r, p)| format!("{}.{}", r, p)).collect();
                pin_mismatches.push(json!({
                    "pin": format!("{}.{}", ep.reference, ep.pin_number),
                    "pin_name": ep.pin_name,
                    "schematic_net": sch_net_name,
                    "pcb_net": pcb_net_opt.map(String::as_str).unwrap_or("<unconnected>"),
                    "missing_in_pcb": missing_peers,
                    "extra_in_pcb_short": extra_peers,
                }));
            }
        }
    }

    let unrouted_nets: Vec<String> = pcb
        .nets
        .iter()
        .filter(|n| !n.routed_complete)
        .map(|n| n.name.clone())
        .collect();
    let short_count = pcb.connectivity.short_circuits.len();
    let parity_passed = missing_on_pcb.is_empty()
        && pin_mismatches.is_empty()
        && unrouted_nets.is_empty()
        && short_count == 0;

    let mut hints = Vec::new();
    if !missing_on_pcb.is_empty() {
        hints.push(format!("Re-run sync_from_schematic to import {} missing component(s): {:?}", missing_on_pcb.len(), missing_on_pcb));
    }
    if !pin_mismatches.is_empty() {
        hints.push(format!("Resolve {} pin-to-net mismatch(es) by re-syncing schematic netlist into PCB.", pin_mismatches.len()));
    }
    if !unrouted_nets.is_empty() {
        hints.push(format!("{} PCB net(s) are not physically copper-routed yet ({:?}) — run autoroute + fill_zones.", unrouted_nets.len(), unrouted_nets));
    }
    if short_count > 0 {
        hints.push(format!("Fix {} physical copper short circuit(s) on PCB before export.", short_count));
    }

    Ok(json!({
        "ok": true,
        "action": "verify_parity",
        "parity_passed": parity_passed,
        "schematic_file": sch.root_file,
        "pcb_file": pcb.file,
        "summary": {
            "schematic_components": sch_refs.len(),
            "pcb_footprints": pcb_refs.len(),
            "pins_checked": total_checked_pins,
            "pins_matched": matched_pins,
            "pin_mismatch_count": pin_mismatches.len(),
            "missing_components_on_pcb": missing_on_pcb.len(),
            "unrouted_pcb_net_count": unrouted_nets.len(),
            "pcb_short_circuit_count": short_count,
        },
        "missing_components_on_pcb": missing_on_pcb,
        "extra_components_on_pcb": extra_on_pcb,
        "pin_net_mismatches": pin_mismatches.into_iter().take(40).collect::<Vec<_>>(),
        "unrouted_pcb_nets": unrouted_nets,
        "unrouted_airwires": pcb.connectivity.unrouted_airwires.into_iter().take(25).collect::<Vec<_>>(),
        "pcb_short_circuits": pcb.connectivity.short_circuits.into_iter().take(25).collect::<Vec<_>>(),
        "repair_hints": hints,
    }))
}

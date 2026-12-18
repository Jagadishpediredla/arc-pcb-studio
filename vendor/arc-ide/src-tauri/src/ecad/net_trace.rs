//! Component-Level & Two-Component End-to-End Net Tracing Engine.
//!
//! - `query_schematic_component`:
//!     * `depth: "direct"` -> first-hop electrical neighbors only (stops at first wire/net)
//!     * `depth: "full"`   -> end-to-end trace through 2-pin passives to power/GND/IC terminals
//!                            plus automatic detection of shunt/grounded branch components
//! - `query_schematic_between`:
//!     * Traces exact pin-to-pin signal paths between two components (`from_ref` <-> `to_ref`),
//!       reporting intermediate series components, shunt/grounded branch components, and shared rails
//! - `query_pcb_component`:
//!     * Reports PCB pad-to-net connections, routing completeness, and direct neighbors on `.kicad_pcb`

use super::net_query::{detect_shunt_branches, other_pin_of_2pin};
use super::net_types::*;
use serde_json::{json, Value};
use std::collections::{HashSet, VecDeque};

pub fn query_schematic_component(graph: &SchematicNetGraph, params: &Value) -> Result<Value, String> {
    let raw_ref = params
        .get("ref")
        .or_else(|| params.get("component"))
        .and_then(Value::as_str)
        .ok_or_else(|| "component query requires 'ref' (e.g. \"U1\")".to_string())?;
    let ref_u = raw_ref.trim().to_uppercase();
    let pin_filter = params.get("pin").and_then(Value::as_str).map(|s| s.trim().to_uppercase());
    let depth = params.get("depth").and_then(Value::as_str).unwrap_or("direct").trim().to_lowercase();
    let max_hops = params.get("max_hops").and_then(Value::as_u64).unwrap_or(6).clamp(1, 16) as usize;

    let pins = graph
        .comp_pins
        .get(&ref_u)
        .ok_or_else(|| format!("Component '{}' not found in schematic '{}'", raw_ref, graph.root_file))?;

    let mut pin_reports = Vec::new();
    for ep in pins {
        if let Some(pf) = &pin_filter {
            if ep.pin_number.to_uppercase() != *pf && ep.pin_name.to_uppercase() != *pf {
                continue;
            }
        }
        let Some(&net_idx) = graph.pin_to_net.get(&(ref_u.clone(), ep.pin_number.clone())) else {
            pin_reports.push(json!({
                "pin": ep.pin_number, "pin_name": ep.pin_name, "electrical_type": ep.electrical_type,
                "net": null, "no_connect": ep.no_connect, "direct_neighbors": [],
            }));
            continue;
        };
        let net = &graph.nets[net_idx];
        let direct_neighbors: Vec<Value> = net
            .pins
            .iter()
            .filter(|p| !(p.reference.eq_ignore_ascii_case(&ref_u) && p.pin_number == ep.pin_number))
            .map(|p| json!({
                "ref": p.reference, "value": p.value, "pin": p.pin_number,
                "pin_name": p.pin_name, "electrical_type": p.electrical_type,
            }))
            .collect();

        if depth != "full" {
            pin_reports.push(json!({
                "pin": ep.pin_number, "pin_name": ep.pin_name, "electrical_type": ep.electrical_type,
                "net": net.name, "net_kind": net.kind, "no_connect": ep.no_connect,
                "direct_neighbors": direct_neighbors,
            }));
            continue;
        }

        let mut traces = Vec::new();
        if is_power_or_ground_kind(&net.kind) {
            traces.push(json!({
                "series_hops": [], "shunt_branches": [],
                "terminal": { "kind": net.kind, "target": net.name },
            }));
        } else {
            let mut queue: VecDeque<(usize, HashSet<usize>, HashSet<String>, Vec<Value>, Vec<Value>)> =
                VecDeque::new();
            let mut init_nets = HashSet::new();
            init_nets.insert(net_idx);
            let mut init_refs = HashSet::new();
            init_refs.insert(ref_u.clone());
            queue.push_back((net_idx, init_nets, init_refs, Vec::new(), Vec::new()));

            while let Some((cur_net_idx, vis_nets, vis_refs, hops, mut shunts)) = queue.pop_front() {
                let cur_net = &graph.nets[cur_net_idx];
                for sh in detect_shunt_branches(graph, cur_net_idx, &vis_refs) {
                    if !shunts.iter().any(|x| x["ref"] == sh["ref"] && x["on_net"] == sh["on_net"]) {
                        shunts.push(sh);
                    }
                }
                let mut extended = false;
                for peer in &cur_net.pins {
                    let pu = peer.reference.to_uppercase();
                    if vis_refs.contains(&pu) { continue; }
                    let pcnt = graph.comp_pins.get(&pu).map(|v| v.len()).unwrap_or(0);
                    if is_pass_through_passive(&peer.lib_id, &peer.reference, pcnt) && hops.len() < max_hops {
                        if let Some(other) = other_pin_of_2pin(graph, &pu, &peer.pin_number) {
                            if let Some(&next_net_idx) = graph.pin_to_net.get(&(pu.clone(), other.pin_number.clone())) {
                                let next_net = &graph.nets[next_net_idx];
                                let mut next_hops = hops.clone();
                                next_hops.push(json!({
                                    "ref": peer.reference, "value": peer.value,
                                    "in_pin": peer.pin_number, "out_pin": other.pin_number,
                                    "via_net": cur_net.name, "next_net": next_net.name,
                                }));
                                if is_power_or_ground_kind(&next_net.kind) {
                                    traces.push(json!({
                                        "series_hops": next_hops,
                                        "shunt_branches": shunts,
                                        "terminal": { "kind": next_net.kind, "target": next_net.name },
                                    }));
                                    extended = true;
                                } else if !vis_nets.contains(&next_net_idx) {
                                    let mut n_nets = vis_nets.clone();
                                    n_nets.insert(next_net_idx);
                                    let mut n_refs = vis_refs.clone();
                                    n_refs.insert(pu);
                                    queue.push_back((next_net_idx, n_nets, n_refs, next_hops, shunts.clone()));
                                    extended = true;
                                }
                            }
                        }
                    } else {
                        traces.push(json!({
                            "series_hops": hops,
                            "shunt_branches": shunts,
                            "terminal": {
                                "kind": "component", "ref": peer.reference, "value": peer.value,
                                "pin": peer.pin_number, "pin_name": peer.pin_name, "net": cur_net.name,
                            },
                        }));
                        extended = true;
                    }
                }
                if !extended && traces.is_empty() {
                    traces.push(json!({
                        "series_hops": hops, "shunt_branches": shunts,
                        "terminal": { "kind": if ep.no_connect { "no_connect" } else { "dangling" }, "net": cur_net.name },
                    }));
                }
                if traces.len() >= 16 { break; }
            }
        }

        pin_reports.push(json!({
            "pin": ep.pin_number, "pin_name": ep.pin_name, "electrical_type": ep.electrical_type,
            "net": net.name, "net_kind": net.kind, "no_connect": ep.no_connect,
            "direct_neighbors": direct_neighbors, "full_traces": traces,
        }));
    }

    let first = &pins[0];
    Ok(json!({
        "ok": true, "domain": "schematic", "action": "component", "depth": depth,
        "ref": first.reference, "value": first.value, "lib_id": first.lib_id,
        "pin_count": pins.len(), "returned_pins": pin_reports.len(), "pins": pin_reports,
    }))
}

pub fn query_schematic_between(graph: &SchematicNetGraph, params: &Value) -> Result<Value, String> {
    let from_raw = params.get("from_ref").and_then(Value::as_str)
        .ok_or_else(|| "between query requires 'from_ref' and 'to_ref'".to_string())?;
    let to_raw = params.get("to_ref").and_then(Value::as_str)
        .ok_or_else(|| "between query requires 'from_ref' and 'to_ref'".to_string())?;
    let from_u = from_raw.trim().to_uppercase();
    let to_u = to_raw.trim().to_uppercase();
    let max_hops = params.get("max_hops").and_then(Value::as_u64).unwrap_or(5).clamp(1, 12) as usize;

    let from_pins = graph.comp_pins.get(&from_u)
        .ok_or_else(|| format!("Component '{}' not found in schematic", from_raw))?;
    if !graph.comp_pins.contains_key(&to_u) {
        return Err(format!("Component '{}' not found in schematic", to_raw));
    }

    let mut shared_power_rails = Vec::new();
    let mut seen_pwr = HashSet::new();
    let mut paths = Vec::new();

    for start_ep in from_pins {
        let Some(&start_net_idx) = graph.pin_to_net.get(&(from_u.clone(), start_ep.pin_number.clone())) else { continue; };
        let start_net = &graph.nets[start_net_idx];
        if is_power_or_ground_kind(&start_net.kind) {
            if start_net.pins.iter().any(|p| p.reference.eq_ignore_ascii_case(&to_u)) && seen_pwr.insert(start_net.name.clone()) {
                shared_power_rails.push(start_net.name.clone());
            }
            continue;
        }

        let mut queue: VecDeque<(usize, HashSet<usize>, HashSet<String>, Vec<String>, Vec<Value>, Vec<Value>)> =
            VecDeque::new();
        let mut vn = HashSet::new();
        vn.insert(start_net_idx);
        let mut vr = HashSet::new();
        vr.insert(from_u.clone());
        queue.push_back((start_net_idx, vn, vr, vec![start_net.name.clone()], Vec::new(), Vec::new()));

        while let Some((cur_net_idx, vis_nets, vis_refs, net_trail, inter_comps, mut shunts)) = queue.pop_front() {
            let cur_net = &graph.nets[cur_net_idx];
            let mut excl = vis_refs.clone();
            excl.insert(to_u.clone());
            for sh in detect_shunt_branches(graph, cur_net_idx, &excl) {
                if !shunts.iter().any(|x| x["ref"] == sh["ref"] && x["on_net"] == sh["on_net"]) {
                    shunts.push(sh);
                }
            }
            for peer in &cur_net.pins {
                let pu = peer.reference.to_uppercase();
                if pu == to_u {
                    paths.push(json!({
                        "from_pin": { "pin": start_ep.pin_number, "name": start_ep.pin_name },
                        "to_pin": { "pin": peer.pin_number, "name": peer.pin_name },
                        "direct": inter_comps.is_empty(),
                        "hop_count": inter_comps.len(),
                        "nets": net_trail,
                        "intermediate_components": inter_comps,
                        "shunt_components": shunts,
                    }));
                    continue;
                }
                if vis_refs.contains(&pu) || inter_comps.len() >= max_hops { continue; }
                let pcnt = graph.comp_pins.get(&pu).map(|v| v.len()).unwrap_or(0);
                if !is_pass_through_passive(&peer.lib_id, &peer.reference, pcnt) { continue; }
                if let Some(other) = other_pin_of_2pin(graph, &pu, &peer.pin_number) {
                    if let Some(&next_net_idx) = graph.pin_to_net.get(&(pu.clone(), other.pin_number.clone())) {
                        let next_net = &graph.nets[next_net_idx];
                        if is_power_or_ground_kind(&next_net.kind) || vis_nets.contains(&next_net_idx) { continue; }
                        let mut nn = vis_nets.clone();
                        nn.insert(next_net_idx);
                        let mut nr = vis_refs.clone();
                        nr.insert(pu);
                        let mut nt = net_trail.clone();
                        nt.push(next_net.name.clone());
                        let mut ic = inter_comps.clone();
                        ic.push(json!({
                            "ref": peer.reference, "value": peer.value,
                            "in_pin": peer.pin_number, "out_pin": other.pin_number,
                        }));
                        queue.push_back((next_net_idx, nn, nr, nt, ic, shunts.clone()));
                    }
                }
            }
        }
    }

    Ok(json!({
        "ok": true, "domain": "schematic", "action": "between",
        "from_ref": from_raw, "to_ref": to_raw,
        "signal_path_count": paths.len(), "signal_paths": paths,
        "shared_power_rails": shared_power_rails,
    }))
}

/// PCB-side single-component pad-to-net + routing completeness query.
pub fn query_pcb_component(pcb: &PcbNetGraph, params: &Value) -> Result<Value, String> {
    let raw_ref = params
        .get("ref")
        .or_else(|| params.get("component"))
        .and_then(Value::as_str)
        .ok_or_else(|| "component query requires 'ref'".to_string())?;
    let ref_u = raw_ref.trim().to_uppercase();
    if !pcb.footprints.contains(&ref_u) {
        return Err(format!("Footprint '{}' not found in PCB '{}'", raw_ref, pcb.file));
    }
    let mut pads_out = Vec::new();
    for net in &pcb.nets {
        for pad in &net.pads {
            if pad.reference.eq_ignore_ascii_case(&ref_u) {
                let peers: Vec<String> = net
                    .pads
                    .iter()
                    .filter(|p| !(p.reference.eq_ignore_ascii_case(&ref_u) && p.pad_number == pad.pad_number))
                    .map(|p| format!("{}.{}", p.reference, p.pad_number))
                    .collect();
                pads_out.push(json!({
                    "pad": pad.pad_number,
                    "net": net.name,
                    "net_kind": net.kind,
                    "routed_complete": net.routed_complete,
                    "has_copper_zone": net.has_copper_zone,
                    "peers": peers,
                }));
            }
        }
    }
    Ok(json!({
        "ok": true, "domain": "pcb", "action": "component", "ref": raw_ref,
        "pad_count": pads_out.len(), "pads": pads_out,
    }))
}

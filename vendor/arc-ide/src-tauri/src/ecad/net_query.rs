//! Generalized Filterable Net Overview & Node/Point/Junction Queries (Schematic & PCB).

use super::net_types::*;
use serde_json::{json, Value};
use std::collections::{HashSet, VecDeque};

pub fn other_pin_of_2pin<'a>(
    graph: &'a SchematicNetGraph,
    ref_upper: &str,
    entry_pin_num: &str,
) -> Option<&'a NetPinEndpoint> {
    let pins = graph.comp_pins.get(ref_upper)?;
    if pins.len() != 2 {
        return None;
    }
    pins.iter().find(|p| p.pin_number != entry_pin_num)
}

/// Detect shunt/branch components hanging off `net_idx` (e.g., C4 -> GND, R3 -> +3V3, TVS -> GND).
pub fn detect_shunt_branches(
    graph: &SchematicNetGraph,
    net_idx: usize,
    exclude_refs: &HashSet<String>,
) -> Vec<Value> {
    let mut shunts = Vec::new();
    let mut seen_refs = HashSet::new();
    let net = &graph.nets[net_idx];
    for ep in &net.pins {
        let ru = ep.reference.to_uppercase();
        if exclude_refs.contains(&ru) || seen_refs.contains(&ru) {
            continue;
        }
        let pin_cnt = graph.comp_pins.get(&ru).map(|v| v.len()).unwrap_or(0);
        if !is_pass_through_passive(&ep.lib_id, &ep.reference, pin_cnt) {
            continue;
        }
        if let Some(other) = other_pin_of_2pin(graph, &ru, &ep.pin_number) {
            if let Some(&other_net_idx) = graph.pin_to_net.get(&(ru.clone(), other.pin_number.clone())) {
                if other_net_idx == net_idx {
                    continue;
                }
                let other_net = &graph.nets[other_net_idx];
                if is_power_or_ground_kind(&other_net.kind) {
                    seen_refs.insert(ru);
                    shunts.push(json!({
                        "ref": ep.reference,
                        "value": ep.value,
                        "on_net": net.name,
                        "from_pin": ep.pin_number,
                        "to_pin": other.pin_number,
                        "terminates_at": other_net.name,
                        "termination_kind": other_net.kind,
                    }));
                }
            }
        }
    }
    shunts
}

fn net_matches_filters(
    name: &str,
    kind: &str,
    pin_count: usize,
    refs: &[&str],
    params: &Value,
) -> bool {
    if let Some(k) = params.get("kind").and_then(Value::as_str).map(|s| s.trim().to_lowercase()) {
        if !k.is_empty() && k != "all" && kind != k {
            return false;
        }
    }
    if params.get("power_only").and_then(Value::as_bool).unwrap_or(false) && !is_power_or_ground_kind(kind) {
        return false;
    }
    if params.get("signal_only").and_then(Value::as_bool).unwrap_or(false) && kind != "signal" {
        return false;
    }
    if params.get("single_pin_only").and_then(Value::as_bool).unwrap_or(false) && pin_count != 1 {
        return false;
    }
    if let Some(nf) = params.get("net_filter").and_then(Value::as_str).map(str::trim) {
        if !nf.is_empty() {
            let nu = name.to_uppercase();
            let tokens: Vec<String> = nf
                .split(',')
                .map(|s| s.trim().to_uppercase())
                .filter(|s| !s.is_empty())
                .collect();
            if !tokens.iter().any(|t| nu.contains(t)) {
                return false;
            }
        }
    }
    if let Some(rf) = params.get("ref_filter").and_then(Value::as_str).map(str::trim) {
        if !rf.is_empty() {
            let ru = rf.to_uppercase();
            if !refs.iter().any(|r| r.to_uppercase() == ru || r.to_uppercase().starts_with(&ru)) {
                return false;
            }
        }
    }
    true
}

/// Filterable Overview of all schematic nets.
pub fn query_schematic_overview(graph: &SchematicNetGraph, params: &Value) -> Value {
    let limit = params.get("limit").and_then(Value::as_u64).unwrap_or(80) as usize;
    let include_geom = params.get("include_geometry").and_then(Value::as_bool).unwrap_or(false);
    let mut matched = Vec::new();
    let (mut power_cnt, mut ground_cnt, mut signal_cnt, mut single_pin_cnt) = (0usize, 0usize, 0usize, 0usize);

    for net in &graph.nets {
        match net.kind.as_str() {
            "power" => power_cnt += 1,
            "ground" => ground_cnt += 1,
            "signal" => signal_cnt += 1,
            _ => {}
        }
        if net.pins.len() == 1 && !net.pins[0].no_connect { single_pin_cnt += 1; }
        let refs: Vec<&str> = net.pins.iter().map(|p| p.reference.as_str()).collect();
        if !net_matches_filters(&net.name, &net.kind, net.pins.len(), &refs, params) { continue; }
        if matched.len() < limit {
            let endpoints: Vec<String> = net.pins.iter().map(|p| {
                if p.pin_name.is_empty() || p.pin_name == "~" || p.pin_name == p.pin_number {
                    format!("{}.{}", p.reference, p.pin_number)
                } else {
                    format!("{}.{}({})", p.reference, p.pin_number, p.pin_name)
                }
            }).collect();
            let mut item = json!({
                "name": net.name,
                "kind": net.kind,
                "pin_count": net.pins.len(),
                "wire_count": net.wires.len(),
                "junction_count": net.junctions.len(),
                "has_pwr_flag": net.has_pwr_flag,
                "endpoints": endpoints,
            });
            if include_geom {
                item["junctions"] = json!(net.junctions);
                item["labels"] = json!(net.labels);
            }
            matched.push(item);
        }
    }

    json!({
        "ok": true,
        "domain": "schematic",
        "action": "overview",
        "file": graph.root_file,
        "sheet_count": graph.sheet_files.len(),
        "total_nets": graph.nets.len(),
        "counts": {
            "power": power_cnt,
            "ground": ground_cnt,
            "signal": signal_cnt,
            "single_pin_nets": single_pin_cnt,
        },
        "returned": matched.len(),
        "nets": matched,
    })
}

/// Filterable Overview of all PCB nets (including physical copper routing completeness).
pub fn query_pcb_overview(pcb: &PcbNetGraph, params: &Value) -> Value {
    let limit = params.get("limit").and_then(Value::as_u64).unwrap_or(80) as usize;
    let unrouted_only = params.get("unrouted_only").and_then(Value::as_bool).unwrap_or(false);
    let mut matched = Vec::new();
    let mut unrouted_nets = 0usize;

    for net in &pcb.nets {
        if !net.routed_complete { unrouted_nets += 1; }
        if unrouted_only && net.routed_complete { continue; }
        let refs: Vec<&str> = net.pads.iter().map(|p| p.reference.as_str()).collect();
        if !net_matches_filters(&net.name, &net.kind, net.pads.len(), &refs, params) { continue; }
        if matched.len() < limit {
            let pads: Vec<String> = net.pads.iter().map(|p| format!("{}.{}", p.reference, p.pad_number)).collect();
            matched.push(json!({
                "net_id": net.net_id,
                "name": net.name,
                "kind": net.kind,
                "pad_count": net.pads.len(),
                "track_count": net.track_count,
                "via_count": net.via_count,
                "has_copper_zone": net.has_copper_zone,
                "routed_complete": net.routed_complete,
                "pads": pads,
            }));
        }
    }

    json!({
        "ok": true,
        "domain": "pcb",
        "action": "overview",
        "file": pcb.file,
        "total_nets": pcb.nets.len(),
        "unrouted_net_count": unrouted_nets,
        "short_circuit_count": pcb.connectivity.short_circuits.len(),
        "returned": matched.len(),
        "nets": matched,
    })
}

fn find_net_near_point(graph: &SchematicNetGraph, pt: [f64; 2], tol: f64) -> Option<(usize, f64, &'static str)> {
    let mut best: Option<(usize, f64, &'static str)> = None;
    let mut consider = |idx: usize, d: f64, kind: &'static str| {
        if d <= tol && best.map(|b| d < b.1).unwrap_or(true) {
            best = Some((idx, d, kind));
        }
    };
    for (idx, net) in graph.nets.iter().enumerate() {
        for j in &net.junctions { consider(idx, (j.x - pt[0]).hypot(j.y - pt[1]), "junction"); }
        for p in &net.pins { consider(idx, (p.x - pt[0]).hypot(p.y - pt[1]), "pin"); }
        for l in &net.labels { consider(idx, (l.x - pt[0]).hypot(l.y - pt[1]), "label"); }
        for w in &net.wires {
            consider(idx, (w.x1 - pt[0]).hypot(w.y1 - pt[1]), "wire_end");
            consider(idx, (w.x2 - pt[0]).hypot(w.y2 - pt[1]), "wire_end");
        }
    }
    best
}

fn parse_point_param(params: &Value, key: &str) -> Option<[f64; 2]> {
    let arr = params.get(key)?.as_array()?;
    if arr.len() >= 2 { Some([arr[0].as_f64()?, arr[1].as_f64()?]) } else { None }
}

/// Junction-to-Junction / Point-to-Point / Named-Net Node Query.
pub fn query_schematic_node(graph: &SchematicNetGraph, params: &Value) -> Result<Value, String> {
    let tol = params.get("tolerance_mm").and_then(Value::as_f64).unwrap_or(2.54).max(0.1);
    let from_pt = parse_point_param(params, "point_mm").or_else(|| parse_point_param(params, "from_point_mm"));
    let to_pt = parse_point_param(params, "to_point_mm");
    let net_name = params.get("net_name").or_else(|| params.get("net")).and_then(Value::as_str);

    let (start_idx, matched_by) = if let Some(pt) = from_pt {
        let (idx, dist, kind) = find_net_near_point(graph, pt, tol)
            .ok_or_else(|| format!("No electrical node found within {:.2}mm of [{:.2}, {:.2}]", tol, pt[0], pt[1]))?;
        (idx, format!("{} (dist={:.2}mm)", kind, dist))
    } else if let Some(nm) = net_name {
        let idx = graph.nets.iter().position(|n| n.name.eq_ignore_ascii_case(nm.trim()))
            .ok_or_else(|| format!("Net '{}' not found in schematic", nm))?;
        (idx, "net_name".to_string())
    } else {
        return Err("node query requires 'net_name' or 'point_mm' ([x, y])".into());
    };

    let start_net = &graph.nets[start_idx];
    let shunts = detect_shunt_branches(graph, start_idx, &HashSet::new());

    let mut point_to_point: Option<Value> = None;
    if let Some(tpt) = to_pt {
        if let Some((end_idx, end_dist, end_kind)) = find_net_near_point(graph, tpt, tol) {
            if end_idx == start_idx {
                point_to_point = Some(json!({
                    "same_electrical_node": true,
                    "target_net": graph.nets[end_idx].name,
                    "target_matched_by": format!("{} (dist={:.2}mm)", end_kind, end_dist),
                    "bridging_components": [],
                }));
            } else {
                let mut q: VecDeque<(usize, HashSet<usize>, Vec<Value>)> = VecDeque::new();
                let mut vis = HashSet::new();
                vis.insert(start_idx);
                q.push_back((start_idx, vis, Vec::new()));
                let mut found: Option<Vec<Value>> = None;
                while let Some((ci, vn, hops)) = q.pop_front() {
                    if ci == end_idx { found = Some(hops); break; }
                    if hops.len() >= 6 { continue; }
                    for ep in &graph.nets[ci].pins {
                        let ru = ep.reference.to_uppercase();
                        let pc = graph.comp_pins.get(&ru).map(|v| v.len()).unwrap_or(0);
                        if !is_pass_through_passive(&ep.lib_id, &ep.reference, pc) { continue; }
                        if let Some(other) = other_pin_of_2pin(graph, &ru, &ep.pin_number) {
                            if let Some(&ni) = graph.pin_to_net.get(&(ru.clone(), other.pin_number.clone())) {
                                if !vn.contains(&ni) {
                                    let mut nvn = vn.clone();
                                    nvn.insert(ni);
                                    let mut nh = hops.clone();
                                    nh.push(json!({
                                        "ref": ep.reference, "value": ep.value,
                                        "from_net": graph.nets[ci].name, "to_net": graph.nets[ni].name,
                                    }));
                                    q.push_back((ni, nvn, nh));
                                }
                            }
                        }
                    }
                }
                point_to_point = Some(json!({
                    "same_electrical_node": false,
                    "connected_via_passives": found.is_some(),
                    "target_net": graph.nets[end_idx].name,
                    "target_matched_by": format!("{} (dist={:.2}mm)", end_kind, end_dist),
                    "bridging_components": found.unwrap_or_default(),
                }));
            }
        } else {
            point_to_point = Some(json!({
                "same_electrical_node": false,
                "error": format!("No electrical node found within {:.2}mm of to_point_mm [{:.2}, {:.2}]", tol, tpt[0], tpt[1]),
            }));
        }
    }

    Ok(json!({
        "ok": true,
        "domain": "schematic",
        "action": "node",
        "matched_by": matched_by,
        "net": {
            "name": start_net.name,
            "kind": start_net.kind,
            "has_pwr_flag": start_net.has_pwr_flag,
            "pins": start_net.pins,
            "junctions": start_net.junctions,
            "labels": start_net.labels,
            "wires": start_net.wires,
            "shunt_branches": shunts,
        },
        "point_to_point": point_to_point,
    }))
}

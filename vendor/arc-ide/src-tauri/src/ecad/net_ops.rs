//! Generalized Net Write Operations, Schematic<->PCB Parity Auto-Verification, and Unified `ecad_nets` Dispatcher.

use super::net_graph::parse_child_sheets;
use super::net_query::{query_pcb_overview, query_schematic_node, query_schematic_overview};
use super::net_trace::{query_pcb_component, query_schematic_between, query_schematic_component};
use super::net_types::*;
use super::sch_ast::{
    connect_pin_to_net_label, connect_pins_orthogonal,
    get_schematic_ast, no_connect_sexpr, parse_wire_segment, pt_near, pt_on_segment,
    publish_schematic_ast, snap_127, write_ast,
};
use super::sym_lib::{arg_str, as_f64, head_name, nth_val};
use serde_json::{json, Value};
use super::net_parity::{verify_schematic_nets, verify_schematic_pcb_parity};
use std::fs;
use std::path::{Path, PathBuf};

fn split_ref_pin(spec: &str) -> Option<(String, String)> {
    let trimmed = spec.trim();
    let (r, p) = trimmed.split_once('.').or_else(|| trimmed.split_once(':'))?;
    let r = r.trim();
    let p = p.trim();
    if r.is_empty() || p.is_empty() { None } else { Some((r.to_string(), p.to_string())) }
}

/// Write op: connect two component pins, or connect a component pin to a named net label.
fn op_connect_schematic(sch_path: &Path, params: &Value) -> Result<Value, String> {
    let from_spec = params.get("from").and_then(Value::as_str);
    let to_spec = params.get("to").and_then(Value::as_str);
    let net_name = params.get("net_name").or_else(|| params.get("net")).and_then(Value::as_str);
    let label_type = params.get("label_type").and_then(Value::as_str).unwrap_or("global");

    let (from_ref, from_pin) = if let Some(spec) = from_spec.and_then(split_ref_pin) {
        spec
    } else if let (Some(r), Some(p)) = (
        params.get("from_ref").or_else(|| params.get("ref")).and_then(Value::as_str),
        params.get("from_pin").or_else(|| params.get("pin")).and_then(Value::as_str),
    ) {
        (r.trim().to_string(), p.trim().to_string())
    } else {
        return Err("connect requires 'from' (\"U1.5\") or ('from_ref' + 'from_pin')".into());
    };

    if let Some((to_ref, to_pin)) = to_spec.and_then(split_ref_pin).or_else(|| {
        match (
            params.get("to_ref").and_then(Value::as_str),
            params.get("to_pin").and_then(Value::as_str),
        ) {
            (Some(r), Some(p)) => Some((r.trim().to_string(), p.trim().to_string())),
            _ => None,
        }
    }) {
        let pts = connect_pins_orthogonal(sch_path, &from_ref, &from_pin, &to_ref, &to_pin, net_name)?;
        return Ok(json!({
            "ok": true,
            "action": "connect",
            "mode": "pin_to_pin_wire",
            "from": format!("{}.{}", from_ref, from_pin),
            "to": format!("{}.{}", to_ref, to_pin),
            "net_name": net_name,
            "wire_points": pts,
        }));
    }

    let target_net = net_name
        .or(to_spec)
        .filter(|s| !s.trim().is_empty())
        .ok_or_else(|| "connect requires either 'to' (\"R1.1\") or 'net_name'".to_string())?;
    let (lx, ly) = connect_pin_to_net_label(sch_path, &from_ref, &from_pin, target_net.trim(), label_type)?;
    Ok(json!({
        "ok": true,
        "action": "connect",
        "mode": "pin_to_label",
        "from": format!("{}.{}", from_ref, from_pin),
        "net_name": target_net.trim(),
        "label_type": label_type,
        "label_pos": [lx, ly],
    }))
}

/// Write op: atomically rename a net across root + child `.kicad_sch` files (and/or `.kicad_pcb`).
fn op_rename_net(sch_path: Option<&Path>, pcb_path: Option<&Path>, params: &Value) -> Result<Value, String> {
    let old_name = params.get("old_name").or_else(|| params.get("net_name")).and_then(Value::as_str)
        .map(str::trim).filter(|s| !s.is_empty())
        .ok_or_else(|| "rename_net requires 'old_name' and 'new_name'".to_string())?;
    let new_name = params.get("new_name").and_then(Value::as_str)
        .map(str::trim).filter(|s| !s.is_empty())
        .ok_or_else(|| "rename_net requires 'old_name' and 'new_name'".to_string())?;

    let mut files_updated = Vec::new();
    let mut total_replacements = 0usize;

    if let Some(root) = sch_path {
        let mut paths = vec![root.to_path_buf()];
        for ch in parse_child_sheets(root) {
            paths.push(ch.file_path);
        }
        let patterns = [
            (format!("(label \"{}\"", old_name), format!("(label \"{}\"", new_name)),
            (format!("(global_label \"{}\"", old_name), format!("(global_label \"{}\"", new_name)),
            (format!("(hierarchical_label \"{}\"", old_name), format!("(hierarchical_label \"{}\"", new_name)),
            (format!("(pin \"{}\"", old_name), format!("(pin \"{}\"", new_name)),
        ];
        for p in paths {
            let Ok(mut raw) = fs::read_to_string(&p) else { continue; };
            let mut count = 0usize;
            for (pat, rep) in &patterns {
                let c = raw.matches(pat.as_str()).count();
                if c > 0 {
                    raw = raw.replace(pat.as_str(), rep.as_str());
                    count += c;
                }
            }
            if count > 0 {
                fs::write(&p, raw).map_err(|e| format!("Failed writing {}: {}", p.display(), e))?;
                total_replacements += count;
                files_updated.push(p.to_string_lossy().to_string());
            }
        }
    }

    if let Some(pcb) = pcb_path {
        let mut raw = fs::read_to_string(pcb)
            .map_err(|e| format!("Failed reading {}: {}", pcb.display(), e))?;
        let bare_old = old_name.trim_start_matches('/');
        let bare_new = new_name.trim_start_matches('/');
        let pairs = [
            (format!(" \"{}\")", bare_old), format!(" \"{}\")", bare_new)),
            (format!(" \"/{}\")", bare_old), format!(" \"/{}\")", bare_new)),
        ];
        let mut c_total = 0usize;
        for (needle, repl) in &pairs {
            let c = raw.matches(needle.as_str()).count();
            if c > 0 {
                raw = raw.replace(needle.as_str(), repl.as_str());
                c_total += c;
            }
        }
        if c_total > 0 {
            fs::write(pcb, raw).map_err(|e| format!("Failed writing {}: {}", pcb.display(), e))?;
            total_replacements += c_total;
            files_updated.push(pcb.to_string_lossy().to_string());
        }
    }

    Ok(json!({
        "ok": true,
        "action": "rename_net",
        "old_name": old_name,
        "new_name": new_name,
        "replacements": total_replacements,
        "files_updated": files_updated,
    }))
}

/// Write op: disconnect a component pin (removes attached label or marks no_connect).
fn op_disconnect_schematic(sch_path: &Path, params: &Value) -> Result<Value, String> {
    let (ref_des, pin_str) = params.get("target").or_else(|| params.get("from")).and_then(Value::as_str)
        .and_then(split_ref_pin)
        .or_else(|| match (params.get("ref").and_then(Value::as_str), params.get("pin").and_then(Value::as_str)) {
            (Some(r), Some(p)) => Some((r.trim().to_string(), p.trim().to_string())),
            _ => None,
        })
        .ok_or_else(|| "disconnect requires 'target' (\"U1.5\") or ('ref' + 'pin')".to_string())?;
    let mark_nc = params.get("mark_no_connect").and_then(Value::as_bool).unwrap_or(false);

    let ast = get_schematic_ast(sch_path)?;
    let comp = ast.components.iter().find(|c| c.reference.eq_ignore_ascii_case(&ref_des))
        .ok_or_else(|| format!("Component '{}' not found", ref_des))?;
    let pin = comp.pins.iter().find(|p| p.pin_number == pin_str || p.pin_name.eq_ignore_ascii_case(&pin_str))
        .ok_or_else(|| format!("Pin '{}' not found on '{}'", pin_str, ref_des))?;

    let point = (pin.x, pin.y);
    let raw = fs::read_to_string(sch_path).map_err(|e| e.to_string())?;
    let root = lexpr::from_str(&raw).map_err(|e| e.to_string())?;
    let mut nodes: Vec<_> = root.list_iter().ok_or("Malformed schematic root")?.cloned().collect();
    let wires: Vec<_> = nodes.iter().enumerate().filter_map(|(index, node)| {
        parse_wire_segment(node).map(|wire| (index, wire))
    }).collect();
    let attached: Vec<_> = wires.iter().filter(|(_, wire)| pt_on_segment(point, *wire)).copied().collect();
    let (tip, stub_index) = match attached.as_slice() {
        [] => (point, None),
        [(index, (x1, y1, x2, y2))] if pt_near(point, (*x1, *y1)) => ((*x2, *y2), Some(*index)),
        [(index, (x1, y1, x2, y2))] if pt_near(point, (*x2, *y2)) => ((*x1, *y1), Some(*index)),
        _ => return Err("Pin is on a shared wire or junction; isolate its branch before disconnecting.".into()),
    };
    let foreign_pins = ast.components.iter().flat_map(|component| component.pins.iter())
        .filter(|candidate| !std::ptr::eq(*candidate, pin));
    if let Some((_, stub)) = attached.first() {
        let shared_wire = wires.iter().any(|(index, wire)| Some(*index) != stub_index
            && (pt_on_segment(tip, *wire) || pt_on_segment(point, *wire)
                || pt_on_segment((wire.0, wire.1), *stub) || pt_on_segment((wire.2, wire.3), *stub)));
        if shared_wire || ast.junctions.iter().any(|p| pt_on_segment((p[0], p[1]), *stub))
            || foreign_pins.into_iter().any(|other| pt_on_segment((other.x, other.y), *stub)) {
            return Err("Pin stub is shared with another wire, junction, or pin; no changes made.".into());
        }
    } else if foreign_pins.into_iter().any(|other| pt_near((other.x, other.y), point)) {
        return Err("Pin shares its position with another pin; no changes made.".into());
    }
    let expected = params.get("net_name").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty());
    let labels: Vec<_> = nodes.iter().enumerate().filter_map(|(index, node)| {
        if !matches!(head_name(node), Some("label" | "global_label" | "hierarchical_label")) { return None; }
        let at = node.list_iter()?.find(|item| head_name(item) == Some("at"))?;
        let anchor = (nth_val(at, 1).and_then(as_f64)?, nth_val(at, 2).and_then(as_f64)?);
        (pt_near(anchor, point) || pt_near(anchor, tip)).then(|| (index, arg_str(node, 1).unwrap_or("")))
    }).collect();
    if labels.len() > 1 || matches!(labels.as_slice(), [(_, name)] if expected.is_some_and(|wanted| wanted != *name)) {
        return Err("Pin labels are ambiguous or do not match net_name; no changes made.".into());
    }
    let label_index = labels.first().map(|(index, _)| *index);
    if stub_index.is_some() && label_index.is_none() {
        return Err("Pin wire has no identifiable local label; no changes made.".into());
    }
    if label_index.is_none() && expected.is_some() { return Err("Requested label is not attached to this pin.".into()); }
    nodes = nodes.into_iter().enumerate().filter_map(|(index, node)| {
        (Some(index) != label_index && Some(index) != stub_index).then_some(node)
    }).collect();
    let add_nc = mark_nc && !ast.no_connects.iter().any(|p| pt_near((p[0], p[1]), point));
    if add_nc {
        nodes.push(lexpr::from_str(&no_connect_sexpr(pin.x, pin.y)).map_err(|e| e.to_string())?);
    }
    if label_index.is_some() || add_nc {
        write_ast(sch_path, &nodes)?;
    }

    Ok(json!({
        "ok": true,
        "action": "disconnect",
        "target": format!("{}.{}", ref_des, pin_str),
        "pin_pos": [pin.x, pin.y],
        "removed_labels": usize::from(label_index.is_some()),
        "removed_stubs": usize::from(stub_index.is_some()),
        "no_connect_added": add_nc,
    }))
}

/// Write op: attach a KiCad power symbol (e.g. `+3V3`, `GND`) directly onto a component pin.
fn op_attach_power(sch_path: &Path, symbols_dir: Option<&Path>, params: &Value) -> Result<Value, String> {
    let rail = params.get("rail").or_else(|| params.get("net_name")).and_then(Value::as_str)
        .map(str::trim).filter(|s| !s.is_empty())
        .ok_or_else(|| "attach_power requires 'rail' (e.g. \"+3V3\" or \"GND\")".to_string())?;
    let (ref_des, pin_str) = params.get("target").or_else(|| params.get("from")).and_then(Value::as_str)
        .and_then(split_ref_pin)
        .or_else(|| match (params.get("ref").and_then(Value::as_str), params.get("pin").and_then(Value::as_str)) {
            (Some(r), Some(p)) => Some((r.trim().to_string(), p.trim().to_string())),
            _ => None,
        })
        .ok_or_else(|| "attach_power requires 'target' (\"U1.8\") or ('ref' + 'pin')".to_string())?;

    if let Some(sdir) = symbols_dir {
        let graph = SchematicNetGraph::from_schematic(sch_path)?;
        let ast = get_schematic_ast(sch_path)?;
        let comp = ast.components.iter().find(|c| c.reference.eq_ignore_ascii_case(&ref_des))
            .ok_or_else(|| format!("Component '{}' not found", ref_des))?;
        let pin = comp.pins.iter().find(|p| p.pin_number == pin_str || p.pin_name.eq_ignore_ascii_case(&pin_str))
            .ok_or_else(|| format!("Pin '{}' not found on '{}'", pin_str, ref_des))?;
        let rail_name = rail.strip_prefix("power:").unwrap_or(rail);
        if rail_name.eq_ignore_ascii_case("PWR_FLAG") {
            let target = format!("{}.{}", ref_des, pin.pin_number);
            let net = graph.pin_to_net.get(&(ref_des.to_ascii_uppercase(), pin.pin_number.clone()))
                .and_then(|index| graph.nets.get(*index))
                .ok_or_else(|| format!("{} has no net to flag.", target))?;
            if net.has_pwr_flag {
                return Ok(json!({"ok": true, "action": "attach_power", "target": target,
                    "mode": "existing_power_flag", "net": net.name}));
            }
            if !pt_near((pin.x, pin.y), (snap_127(pin.x), snap_127(pin.y))) {
                return Err(format!("{} is off the schematic grid; align it before placing a power flag.", target));
            }
            let raw = fs::read_to_string(sch_path).map_err(|e| e.to_string())?;
            let root = lexpr::from_str(&raw).map_err(|e| e.to_string())?;
            let mut items: Vec<_> = root.list_iter().ok_or("Malformed schematic root")?.cloned().collect();
            let reference = (101..).map(|index| format!("#FLG{:03}", index))
                .find(|candidate| !ast.components.iter().any(|part| part.reference == *candidate))
                .ok_or("No available power flag reference.")?;
            let placed = super::sch_block_engine::ensure_and_insert_symbol(
                &mut items, sdir, "power:PWR_FLAG", &reference, "PWR_FLAG", pin.x, pin.y, 0.0, "",
            )?;
            publish_schematic_ast(sch_path, &items, Some(&raw))?;
            return Ok(json!({"ok": true, "action": "attach_power", "target": target,
                "mode": "power_flag", "net": net.name, "placed_ref": placed.reference,
                "pos": [placed.x, placed.y]}));
        }
        let target = format!("{}.{}", ref_des, pin.pin_number);
        if let Some(net) = graph.pin_to_net.get(&(ref_des.to_ascii_uppercase(), pin.pin_number.clone()))
            .and_then(|index| graph.nets.get(*index))
        {
            let current = net.name.trim_start_matches('/');
            if current.eq_ignore_ascii_case(rail_name) {
                return Ok(json!({"ok": true, "action": "attach_power", "mode": "already_on_rail",
                    "target": target, "rail": rail_name, "has_pwr_flag": net.has_pwr_flag}));
            }
            if !current.starts_with("Net-(") && !current.starts_with("unconnected-(") {
                return Err(format!("{target} is already on '{current}'. Attaching '{rail_name}' would merge nets."));
            }
        }
        if !pt_near((pin.x, pin.y), (snap_127(pin.x), snap_127(pin.y)))
            || ast.no_connects.iter().any(|point| pt_near((pin.x, pin.y), (point[0], point[1])))
        {
            return Err(format!("{target} is off-grid or marked no-connect. Resolve that before attaching a power symbol."));
        }
        let lib_id = if rail.starts_with("power:") { rail.to_string() } else { format!("power:{}", rail) };
        let raw = fs::read_to_string(sch_path).map_err(|e| e.to_string())?;
        let root = lexpr::from_str(&raw).map_err(|e| e.to_string())?;
        let mut items: Vec<_> = root.list_iter().ok_or("Malformed schematic root")?.cloned().collect();
        let pwr_ref = (101..).map(|index| format!("#PWR{index:03}"))
            .find(|candidate| !ast.components.iter().any(|part| part.reference == *candidate))
            .ok_or("No available power reference.")?;
        if let Ok(placed) = super::sch_block_engine::ensure_and_insert_symbol(
            &mut items, sdir, &lib_id, &pwr_ref, rail_name, pin.x, pin.y, 0.0, "",
        ) {
            publish_schematic_ast(sch_path, &items, Some(&raw))?;
            return Ok(json!({
                "ok": true,
                "action": "attach_power",
                "mode": "power_symbol",
                "target": format!("{}.{}", ref_des, pin_str),
                "rail": rail,
                "placed_ref": placed.reference,
                "pos": [placed.x, placed.y],
            }));
        }
    }
    // Clean fallback: attach global power label if symbol dir unavailable
    let (lx, ly) = connect_pin_to_net_label(sch_path, &ref_des, &pin_str, rail, "global")?;
    Ok(json!({
        "ok": true,
        "action": "attach_power",
        "mode": "global_power_label",
        "target": format!("{}.{}", ref_des, pin_str),
        "rail": rail,
        "pos": [lx, ly],
    }))
}

/// Unified entry point for the `ecad_nets` tool (Tauri IPC & MCP).
pub fn execute_ecad_nets(params: &Value, symbols_dir: Option<&Path>) -> Result<Value, String> {
    let sch_path = params
        .get("sch_path")
        .or_else(|| params.get("file"))
        .and_then(Value::as_str)
        .filter(|s| s.ends_with(".kicad_sch"))
        .map(PathBuf::from);
    let pcb_path = params
        .get("pcb_path")
        .or_else(|| params.get("file"))
        .and_then(Value::as_str)
        .filter(|s| s.ends_with(".kicad_pcb"))
        .map(PathBuf::from);

    // Infer action smoothly when agent omits explicit `action`
    let action = params
        .get("action")
        .and_then(Value::as_str)
        .map(|s| s.trim().to_lowercase())
        .unwrap_or_else(|| {
            if params.get("operations").or_else(|| params.get("ops")).is_some() {
                "batch".into()
            } else if sch_path.is_some() && pcb_path.is_some() {
                "verify_parity".into()
            } else if params.get("from_ref").is_some() && params.get("to_ref").is_some() {
                "between".into()
            } else if params.get("ref").is_some() || params.get("refs").is_some() || params.get("component").is_some() {
                "component".into()
            } else if params.get("point_mm").is_some() || params.get("from_point_mm").is_some() || params.get("net_name").is_some() {
                "node".into()
            } else {
                "overview".into()
            }
        });

    match action.as_str() {
        "overview" | "list" => {
            if let Some(p) = &pcb_path {
                if sch_path.is_none() || params.get("domain").and_then(Value::as_str) == Some("pcb") {
                    let g = PcbNetGraph::from_pcb(p)?;
                    return Ok(query_pcb_overview(&g, params));
                }
            }
            let s = sch_path.as_deref().ok_or_else(|| "overview requires 'sch_path' or 'pcb_path'".to_string())?;
            let g = SchematicNetGraph::from_schematic(s)?;
            Ok(query_schematic_overview(&g, params))
        }
        "component" => {
            if let Some(refs_arr) = params.get("refs").and_then(Value::as_array).filter(|a| !a.is_empty()) {
                let mut results = Vec::with_capacity(refs_arr.len());
                for r in refs_arr.iter().take(24) {
                    if let Some(ref_str) = r.as_str().map(str::trim).filter(|s| !s.is_empty()) {
                        let mut sub = params.clone();
                        if let Some(obj) = sub.as_object_mut() {
                            obj.remove("refs");
                            obj.insert("ref".to_string(), json!(ref_str));
                        }
                        match execute_ecad_nets(&sub, symbols_dir) {
                            Ok(v) => results.push(v),
                            Err(e) => results.push(json!({ "ok": false, "ref": ref_str, "error": e })),
                        }
                    }
                }
                return Ok(json!({ "ok": true, "action": "component", "count": results.len(), "components": results }));
            }
            if let Some(p) = &pcb_path {
                if sch_path.is_none() || params.get("domain").and_then(Value::as_str) == Some("pcb") {
                    let g = PcbNetGraph::from_pcb(p)?;
                    return query_pcb_component(&g, params);
                }
            }
            let s = sch_path.as_deref().ok_or_else(|| "component query requires 'sch_path' or 'pcb_path'".to_string())?;
            let g = SchematicNetGraph::from_schematic(s)?;
            query_schematic_component(&g, params)
        }
        "between" => {
            let s = sch_path.as_deref().ok_or_else(|| "between query requires 'sch_path'".to_string())?;
            let g = SchematicNetGraph::from_schematic(s)?;
            query_schematic_between(&g, params)
        }
        "node" | "point" | "junction" => {
            let s = sch_path.as_deref().ok_or_else(|| "node query requires 'sch_path'".to_string())?;
            let g = SchematicNetGraph::from_schematic(s)?;
            query_schematic_node(&g, params)
        }
        "connect" => {
            let s = sch_path.as_deref().ok_or_else(|| "connect requires 'sch_path'".to_string())?;
            op_connect_schematic(s, params)
        }
        "rename_net" => op_rename_net(sch_path.as_deref(), pcb_path.as_deref(), params),
        "disconnect" => {
            let s = sch_path.as_deref().ok_or_else(|| "disconnect requires 'sch_path'".to_string())?;
            op_disconnect_schematic(s, params)
        }
        "attach_power" => {
            let s = sch_path.as_deref().ok_or_else(|| "attach_power requires 'sch_path'".to_string())?;
            op_attach_power(s, symbols_dir, params)
        }
        "verify_schematic" => {
            let s = sch_path.as_deref().ok_or_else(|| "verify_schematic requires 'sch_path'".to_string())?;
            let g = SchematicNetGraph::from_schematic(s)?;
            Ok(verify_schematic_nets(&g))
        }
        "verify_parity" => {
            let s = sch_path.as_deref().ok_or_else(|| "verify_parity requires BOTH 'sch_path' and 'pcb_path'".to_string())?;
            let p = pcb_path.as_deref().ok_or_else(|| "verify_parity requires BOTH 'sch_path' and 'pcb_path'".to_string())?;
            verify_schematic_pcb_parity(s, p)
        }
        "batch" => {
            let ops = params
                .get("operations")
                .or_else(|| params.get("ops"))
                .and_then(Value::as_array)
                .ok_or_else(|| "batch requires a non-empty 'operations' array.".to_string())?;
            if ops.is_empty() || ops.len() > 32 {
                return Err("batch 'operations' must contain 1..32 items.".to_string());
            }
            let mut results = Vec::with_capacity(ops.len());
            let mut failures = 0usize;
            for (idx, op) in ops.iter().enumerate() {
                let mut merged = op.clone();
                if let Some(obj) = merged.as_object_mut() {
                    if !obj.contains_key("sch_path") {
                        if let Some(s) = &sch_path {
                            obj.insert("sch_path".to_string(), json!(s.to_string_lossy()));
                        }
                    }
                    if !obj.contains_key("pcb_path") {
                        if let Some(p) = &pcb_path {
                            obj.insert("pcb_path".to_string(), json!(p.to_string_lossy()));
                        }
                    }
                    if !obj.contains_key("domain") {
                        if let Some(d) = params.get("domain") {
                            obj.insert("domain".to_string(), d.clone());
                        }
                    }
                }
                match execute_ecad_nets(&merged, symbols_dir) {
                    Ok(v) => results.push(v),
                    Err(e) => {
                        failures += 1;
                        results.push(json!({ "ok": false, "index": idx, "error": e }));
                    }
                }
            }
            Ok(json!({
                "ok": failures == 0,
                "action": "batch",
                "total": results.len(),
                "succeeded": results.len() - failures,
                "failed": failures,
                "results": results,
            }))
        }
        other => Err(format!(
            "Unknown ecad_nets action '{}'. Valid: overview, component, between, node, connect, rename_net, disconnect, attach_power, verify_schematic, verify_parity, batch.",
            other
        )),
    }
}

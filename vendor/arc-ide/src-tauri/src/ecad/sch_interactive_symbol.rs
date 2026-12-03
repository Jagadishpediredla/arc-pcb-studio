//! Symbol pose, pin world transform, and property manipulation for interactive KiCad editing.

use super::sch_ast::{compute_world_pins, fmt_f};
use super::sym_lib::{
    arg_str, as_f64, extract_pins_with_units, extract_properties, find_extends, head_name,
    list_items, nth_val, SymbolPinDef,
};
use lexpr::Value;
use std::collections::HashMap;

pub(super) fn extract_lib_pin_defs(nodes: &[Value]) -> HashMap<String, Vec<(u32, SymbolPinDef)>> {
    let mut raw_map: HashMap<String, &Value> = HashMap::new();
    for node in nodes {
        if head_name(node) == Some("lib_symbols") {
            if let Some(syms) = list_items(node) {
                for sym in &syms[1..] {
                    if head_name(sym) == Some("symbol") {
                        if let Some(id) = arg_str(sym, 1) {
                            raw_map.insert(id.to_string(), *sym);
                        }
                    }
                }
            }
        }
    }
    let mut pin_map = HashMap::new();
    for (id, sym) in &raw_map {
        let mut pins = extract_pins_with_units(sym);
        if pins.is_empty() {
            if let Some(parent_id) = find_extends(sym) {
                let prefix = id.split(':').next().unwrap_or("");
                let qual = if parent_id.contains(':') {
                    parent_id.to_string()
                } else {
                    format!("{prefix}:{parent_id}")
                };
                if let Some(pnode) = raw_map.get(parent_id).or_else(|| raw_map.get(&qual)) {
                    pins = extract_pins_with_units(pnode);
                }
            }
        }
        pin_map.insert(id.clone(), pins);
    }
    pin_map
}

pub(super) fn symbol_pose_and_pins(
    node: &Value,
    lib_pins: &HashMap<String, Vec<(u32, SymbolPinDef)>>,
) -> Option<(f64, f64, f64, Option<String>, Vec<(f64, f64)>)> {
    let items = list_items(node)?;
    let mut lib_id = String::new();
    let mut x = 0.0;
    let mut y = 0.0;
    let mut angle = 0.0;
    let mut unit = 1u32;
    let mut mirror: Option<String> = None;
    for child in &items {
        match head_name(child) {
            Some("lib_id") => lib_id = arg_str(child, 1).unwrap_or("").to_string(),
            Some("at") => {
                x = nth_val(child, 1).and_then(as_f64).unwrap_or(0.0);
                y = nth_val(child, 2).and_then(as_f64).unwrap_or(0.0);
                angle = nth_val(child, 3).and_then(as_f64).unwrap_or(0.0);
            }
            Some("unit") => {
                unit = nth_val(child, 1)
                    .and_then(as_f64)
                    .map(|v| v.round() as u32)
                    .unwrap_or(1)
            }
            Some("mirror") => {
                mirror = nth_val(child, 1)
                    .and_then(|v| v.as_symbol())
                    .map(|s| s.to_string())
            }
            _ => {}
        }
    }
    let raw_pins: Vec<SymbolPinDef> = lib_pins
        .get(&lib_id)
        .map(|list| {
            let f: Vec<SymbolPinDef> = list
                .iter()
                .filter(|(u, _)| *u == 0 || *u == unit)
                .map(|(_, p)| p.clone())
                .collect();
            if f.is_empty() && unit == 1 {
                list.iter().map(|(_, p)| p.clone()).collect()
            } else {
                f
            }
        })
        .unwrap_or_default();
    let world_pins = compute_world_pins(&raw_pins, x, y, angle, mirror.as_deref())
        .into_iter()
        .map(|p| (p.x, p.y))
        .collect();
    Some((x, y, angle, mirror, world_pins))
}

pub(super) fn find_symbol_indices(nodes: &[Value], reference: &str) -> Vec<usize> {
    nodes
        .iter()
        .enumerate()
        .filter_map(|(idx, n)| {
            if head_name(n) != Some("symbol") {
                return None;
            }
            let props = extract_properties(n);
            props
                .get("Reference")
                .is_some_and(|r| r.eq_ignore_ascii_case(reference))
                .then_some(idx)
        })
        .collect()
}

pub(super) fn mutate_symbol_pose(
    node: &Value,
    new_angle: Option<f64>,
    toggle_mirror_axis: Option<&str>,
) -> Result<Value, String> {
    let items = list_items(node).ok_or("Malformed symbol S-expression")?;
    let mut out: Vec<Value> = Vec::with_capacity(items.len() + 1);
    let mut handled_mirror = false;

    for child in items {
        match head_name(child) {
            Some("at") => {
                let cx = nth_val(child, 1).and_then(as_f64).unwrap_or(0.0);
                let cy = nth_val(child, 2).and_then(as_f64).unwrap_or(0.0);
                let ca = new_angle
                    .unwrap_or_else(|| nth_val(child, 3).and_then(as_f64).unwrap_or(0.0));
                out.push(
                    lexpr::from_str(&format!("(at {} {} {})", fmt_f(cx), fmt_f(cy), fmt_f(ca)))
                        .map_err(|e| e.to_string())?,
                );
            }
            Some("mirror") => {
                handled_mirror = true;
                if let Some(axis) = toggle_mirror_axis {
                    let cur = nth_val(child, 1).and_then(|v| v.as_symbol()).unwrap_or("");
                    if !cur.eq_ignore_ascii_case(axis) {
                        out.push(
                            lexpr::from_str(&format!("(mirror {axis})"))
                                .map_err(|e| e.to_string())?,
                        );
                    }
                } else {
                    out.push(child.clone());
                }
            }
            _ => out.push(child.clone()),
        }
    }
    if !handled_mirror {
        if let Some(axis) = toggle_mirror_axis {
            let insert_pos = out
                .iter()
                .position(|c| head_name(c) == Some("unit"))
                .unwrap_or(2);
            out.insert(
                insert_pos,
                lexpr::from_str(&format!("(mirror {axis})")).map_err(|e| e.to_string())?,
            );
        }
    }
    Ok(Value::list(out))
}

pub(super) fn move_symbol_property_at(
    node: &Value,
    field: &str,
    to_x: f64,
    to_y: f64,
    angle: Option<f64>,
) -> Result<Value, String> {
    let items = list_items(node).ok_or("Malformed symbol")?;
    let mut out = Vec::with_capacity(items.len());
    for child in items {
        if head_name(child) == Some("property")
            && arg_str(child, 1).is_some_and(|k| k.eq_ignore_ascii_case(field))
        {
            let p_items = list_items(child).ok_or("Malformed property")?;
            let mut p_out = Vec::with_capacity(p_items.len());
            for pf in p_items {
                if head_name(pf) == Some("at") {
                    let cur_ang = angle
                        .unwrap_or_else(|| nth_val(pf, 3).and_then(as_f64).unwrap_or(0.0));
                    p_out.push(
                        lexpr::from_str(&format!(
                            "(at {} {} {})",
                            fmt_f(to_x),
                            fmt_f(to_y),
                            fmt_f(cur_ang)
                        ))
                        .map_err(|e| e.to_string())?,
                    );
                } else {
                    p_out.push(pf.clone());
                }
            }
            out.push(Value::list(p_out));
        } else {
            out.push(child.clone());
        }
    }
    Ok(Value::list(out))
}

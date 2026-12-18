//! Low-level KiCad S-expression symbol property writer with automatic `kicad.json` reverse sync.

use super::component_ops::{
    collect_project_sch_files, fetch_component_properties, parse_bool_flag, parse_property_node,
    symbol_matches_target, ComponentFullDetails, ComponentWritePatch,
};
use super::decompiler::decompile_schematic_to_kicad_json;
use super::schema::{resolve_kicad_json_path, sha256_hex};
use super::SyncHashRegistry;
use crate::ecad::sch_ast::{escape_str, fmt_f, publish_schematic_text, snap_127};
use crate::ecad::sym_lib::{as_f64, head_name, nth_val};
use lexpr::Value;
use std::fs;
use std::path::Path;

fn build_property_sexpr(
    key: &str,
    value: &str,
    at_mm: [f64; 2],
    angle: f64,
    hidden: bool,
    font_size_mm: [f64; 2],
) -> Result<Value, String> {
    let hide_clause = if hidden { " (hide yes)" } else { "" };
    let s = format!(
        "(property \"{}\" \"{}\" (at {} {} {}) (effects (font (size {} {})){}))",
        escape_str(key),
        escape_str(value),
        fmt_f(at_mm[0]),
        fmt_f(at_mm[1]),
        fmt_f(angle),
        fmt_f(font_size_mm[0]),
        fmt_f(font_size_mm[1]),
        hide_clause
    );
    lexpr::from_str(&s).map_err(|e| format!("Invalid property S-expr: {}", e))
}

fn bool_node(tag: &str, val: bool) -> Result<Value, String> {
    lexpr::from_str(&format!("({} {})", tag, if val { "yes" } else { "no" }))
        .map_err(|e| e.to_string())
}

fn apply_patch_to_symbol_node(sym: &Value, patch: &ComponentWritePatch) -> Result<Value, String> {
    let items: Vec<Value> = sym
        .list_iter()
        .map(|it| it.cloned().collect())
        .ok_or("Malformed symbol S-expression")?;

    let mut prop_patches = patch.properties.clone();
    let mut insert_std = |key: &str, val: &Option<String>| {
        if let Some(v) = val {
            prop_patches
                .entry(key.to_string())
                .or_default()
                .value = Some(v.clone());
        }
    };
    insert_std("Reference", &patch.reference);
    insert_std("Value", &patch.value);
    insert_std("Footprint", &patch.footprint);
    insert_std("Datasheet", &patch.datasheet);
    insert_std("Description", &patch.description);

    let mut cur_pos = [0.0, 0.0];
    let mut cur_angle = 0.0;
    for ch in &items {
        if head_name(ch) == Some("at") {
            cur_pos = [
                nth_val(ch, 1).and_then(as_f64).unwrap_or(0.0),
                nth_val(ch, 2).and_then(as_f64).unwrap_or(0.0),
            ];
            cur_angle = nth_val(ch, 3).and_then(as_f64).unwrap_or(0.0);
            break;
        }
    }
    let shift_x = patch.dx_mm.unwrap_or(0.0) + patch.dx_grid.map(|g| g as f64 * 1.27).unwrap_or(0.0);
    let shift_y = patch.dy_mm.unwrap_or(0.0) + patch.dy_grid.map(|g| g as f64 * 1.27).unwrap_or(0.0);
    let next_pos = patch
        .at_mm
        .map(|[x, y]| [snap_127(x), snap_127(y)])
        .unwrap_or([snap_127(cur_pos[0] + shift_x), snap_127(cur_pos[1] + shift_y)]);
    let dx = next_pos[0] - cur_pos[0];
    let dy = next_pos[1] - cur_pos[1];
    let next_angle = patch
        .angle
        .or_else(|| patch.rotate_deg.map(|r| (cur_angle + r).rem_euclid(360.0)))
        .unwrap_or(cur_angle);

    let mut handled_mirror = false;
    let mut handled_unit = false;
    let mut handled_in_bom = false;
    let mut handled_on_board = false;
    let mut handled_dnp = false;
    let mut handled_sim = false;
    let mut handled_auto = false;
    let mut updated_prop_keys: Vec<String> = Vec::new();
    let mut out: Vec<Value> = Vec::with_capacity(items.len() + 4);

    for ch in items {
        match head_name(&ch) {
            Some("at") => {
                out.push(
                    lexpr::from_str(&format!(
                        "(at {} {} {})",
                        fmt_f(next_pos[0]),
                        fmt_f(next_pos[1]),
                        fmt_f(next_angle)
                    ))
                    .map_err(|e| e.to_string())?,
                );
            }
            Some("mirror") => {
                handled_mirror = true;
                if let Some(ref m) = patch.mirror {
                    let ml = m.trim().to_ascii_lowercase();
                    if ml == "x" || ml == "y" {
                        out.push(lexpr::from_str(&format!("(mirror {})", ml)).map_err(|e| e.to_string())?);
                    }
                } else {
                    out.push(ch);
                }
            }
            Some("unit") => {
                handled_unit = true;
                let u = patch
                    .unit
                    .unwrap_or_else(|| nth_val(&ch, 1).and_then(as_f64).map(|v| v.round() as u32).unwrap_or(1));
                out.push(lexpr::from_str(&format!("(unit {})", u)).map_err(|e| e.to_string())?);
            }
            Some("in_bom") => {
                handled_in_bom = true;
                out.push(bool_node("in_bom", patch.in_bom.unwrap_or_else(|| parse_bool_flag(&ch, true)))?);
            }
            Some("on_board") => {
                handled_on_board = true;
                out.push(bool_node("on_board", patch.on_board.unwrap_or_else(|| parse_bool_flag(&ch, true)))?);
            }
            Some("dnp") => {
                handled_dnp = true;
                out.push(bool_node("dnp", patch.dnp.unwrap_or_else(|| parse_bool_flag(&ch, false)))?);
            }
            Some("exclude_from_sim") => {
                handled_sim = true;
                out.push(bool_node(
                    "exclude_from_sim",
                    patch.exclude_from_sim.unwrap_or_else(|| parse_bool_flag(&ch, false)),
                )?);
            }
            Some("fields_autoplaced") => {
                handled_auto = true;
                out.push(bool_node(
                    "fields_autoplaced",
                    patch.fields_autoplaced.unwrap_or_else(|| parse_bool_flag(&ch, true)),
                )?);
            }
            Some("property") => {
                if let Some(pf) = parse_property_node(&ch) {
                    let matched_key = prop_patches
                        .keys()
                        .find(|k| k.eq_ignore_ascii_case(&pf.key))
                        .cloned();
                    if let Some(mk) = matched_key {
                        updated_prop_keys.push(mk.clone());
                        let pp = &prop_patches[&mk];
                        if pp.remove == Some(true) {
                            continue;
                        }
                        out.push(build_property_sexpr(
                            &pf.key,
                            pp.value.as_deref().unwrap_or(&pf.value),
                            pp.at_mm.unwrap_or([pf.at_mm[0] + dx, pf.at_mm[1] + dy]),
                            pp.angle.unwrap_or(pf.angle),
                            pp.hidden.unwrap_or(pf.hidden),
                            pp.font_size_mm.unwrap_or(pf.font_size_mm),
                        )?);
                    } else if dx.abs() > 1e-6 || dy.abs() > 1e-6 {
                        out.push(build_property_sexpr(
                            &pf.key,
                            &pf.value,
                            [pf.at_mm[0] + dx, pf.at_mm[1] + dy],
                            pf.angle,
                            pf.hidden,
                            pf.font_size_mm,
                        )?);
                    } else {
                        out.push(ch);
                    }
                } else {
                    out.push(ch);
                }
            }
            _ => out.push(ch),
        }
    }

    let insert_idx = out.iter().position(|n| head_name(n) == Some("property")).unwrap_or(out.len());
    let mut extras: Vec<Value> = Vec::new();
    if !handled_mirror {
        if let Some(ref m) = patch.mirror {
            let ml = m.trim().to_ascii_lowercase();
            if ml == "x" || ml == "y" {
                extras.push(lexpr::from_str(&format!("(mirror {})", ml)).map_err(|e| e.to_string())?);
            }
        }
    }
    if !handled_unit {
        if let Some(u) = patch.unit {
            extras.push(lexpr::from_str(&format!("(unit {})", u)).map_err(|e| e.to_string())?);
        }
    }
    if !handled_in_bom {
        if let Some(b) = patch.in_bom {
            extras.push(bool_node("in_bom", b)?);
        }
    }
    if !handled_on_board {
        if let Some(b) = patch.on_board {
            extras.push(bool_node("on_board", b)?);
        }
    }
    if !handled_dnp {
        if let Some(b) = patch.dnp {
            extras.push(bool_node("dnp", b)?);
        }
    }
    if !handled_sim {
        if let Some(b) = patch.exclude_from_sim {
            extras.push(bool_node("exclude_from_sim", b)?);
        }
    }
    if !handled_auto {
        if let Some(b) = patch.fields_autoplaced {
            extras.push(bool_node("fields_autoplaced", b)?);
        }
    }
    for (offset, extra) in extras.into_iter().enumerate() {
        out.insert(insert_idx + offset, extra);
    }

    for (k, pp) in &prop_patches {
        if pp.remove == Some(true) || updated_prop_keys.iter().any(|u| u.eq_ignore_ascii_case(k)) {
            continue;
        }
        out.push(build_property_sexpr(
            k,
            pp.value.as_deref().unwrap_or(""),
            pp.at_mm.unwrap_or([next_pos[0], next_pos[1] + 5.08]),
            pp.angle.unwrap_or(0.0),
            pp.hidden.unwrap_or(true),
            pp.font_size_mm.unwrap_or([1.27, 1.27]),
        )?);
    }

    Ok(Value::list(out))
}

/// Directly writes property overrides onto the target symbol S-expression in `.kicad_sch`
/// and immediately reverse-syncs `kicad.json` so both stay 100% consistent.
pub fn write_component_properties(
    entry_path: &Path,
    target: &str,
    patch: &ComponentWritePatch,
    registry: &SyncHashRegistry,
) -> Result<ComponentFullDetails, String> {
    let files = collect_project_sch_files(entry_path);
    if files.is_empty() {
        return Err(format!("No .kicad_sch files found for '{}'", entry_path.display()));
    }
    let root_sch = files[0].clone();

    for sch in &files {
        let raw = fs::read_to_string(sch)
            .map_err(|e| format!("Failed reading {}: {}", sch.display(), e))?;
        let ast = lexpr::from_str(&raw)
            .map_err(|e| format!("S-expression parse error in {}: {}", sch.display(), e))?;
        let mut nodes: Vec<Value> = ast
            .list_iter()
            .map(|it| it.cloned().collect())
            .ok_or("Invalid .kicad_sch root S-expression")?;

        let Some(idx) = nodes
            .iter()
            .position(|node| head_name(node) == Some("symbol") && symbol_matches_target(node, target))
        else {
            continue;
        };

        let mut old_pos = [0.0, 0.0];
        if let Some(items) = crate::ecad::sym_lib::list_items(&nodes[idx]) {
            for ch in items {
                if head_name(ch) == Some("at") {
                    old_pos = [
                        nth_val(ch, 1).and_then(as_f64).unwrap_or(0.0),
                        nth_val(ch, 2).and_then(as_f64).unwrap_or(0.0),
                    ];
                    break;
                }
            }
        }

        nodes[idx] = apply_patch_to_symbol_node(&nodes[idx], patch)?;

        let mut new_pos = old_pos;
        if let Some(items) = crate::ecad::sym_lib::list_items(&nodes[idx]) {
            for ch in items {
                if head_name(ch) == Some("at") {
                    new_pos = [
                        nth_val(ch, 1).and_then(as_f64).unwrap_or(0.0),
                        nth_val(ch, 2).and_then(as_f64).unwrap_or(0.0),
                    ];
                    break;
                }
            }
        }
        let dx = new_pos[0] - old_pos[0];
        let dy = new_pos[1] - old_pos[1];

        if patch.move_wires != Some(false) && (dx.abs() > 1e-4 || dy.abs() > 1e-4) {
            let bbox = [old_pos[0] - 12.7, old_pos[1] - 12.7, old_pos[0] + 12.7, old_pos[1] + 12.7];
            for (i, node) in nodes.iter_mut().enumerate() {
                if i == idx {
                    continue;
                }
                match head_name(node) {
                    Some("wire") => {
                        let (next_w, moved) = super::layout_ops::translate_wire_if_inside(node, dx, dy, bbox)?;
                        if moved {
                            *node = next_w;
                        }
                    }
                    Some("label" | "global_label" | "hierarchical_label" | "junction" | "no_connect") => {
                        let items: Vec<Value> = node.list_iter().map(|it| it.cloned().collect()).unwrap_or_default();
                        let mut inside = false;
                        for ch in &items {
                            if head_name(ch) == Some("at") {
                                let x = nth_val(ch, 1).and_then(as_f64).unwrap_or(0.0);
                                let y = nth_val(ch, 2).and_then(as_f64).unwrap_or(0.0);
                                inside = super::layout_ops::point_in_bbox(x, y, bbox);
                            }
                        }
                        if inside {
                            let mut out = Vec::with_capacity(items.len());
                            for ch in items {
                                if head_name(&ch) == Some("at") {
                                    out.push(super::layout_ops::translate_at_node(&ch, dx, dy)?);
                                } else {
                                    out.push(ch);
                                }
                            }
                            *node = Value::list(out);
                        }
                    }
                    _ => {}
                }
            }
        }

        let new_raw = format!("{}\n", Value::list(nodes));
        publish_schematic_text(sch, &new_raw, Some(&raw))?;
        registry.record_hash(sch, sha256_hex(new_raw.as_bytes()));

        let json_path = resolve_kicad_json_path(&root_sch);
        let _ = decompile_schematic_to_kicad_json(&root_sch, &json_path, registry);

        let next_target = patch.reference.as_deref().unwrap_or(target);
        return fetch_component_properties(sch, next_target);
    }

    Err(format!(
        "Component '{}' (ref or uuid) not found across {} schematic sheet(s).",
        target,
        files.len()
    ))
}

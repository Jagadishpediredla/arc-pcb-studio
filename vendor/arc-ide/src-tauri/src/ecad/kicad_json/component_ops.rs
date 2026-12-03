//! Low-level KiCad Component Properties Inspector & Deleter (`ecad_manage_component`).
//!
//! Fetches every editable parameter visible in KiCad's right-click Symbol Properties dialog
//! (pose, mirror, unit, BOM/Board/DNP/Sim flags, standard & custom properties with position/visibility/font,
//! plus live pin-to-net connectivity). S-expression mutation lives in `component_writer.rs`.

use super::decompiler::decompile_schematic_to_kicad_json;
use super::schema::{resolve_kicad_json_path, sha256_hex};
use super::SyncHashRegistry;
use crate::ecad::net_types::SchematicNetGraph;
use crate::ecad::sch_ast::publish_schematic_text;
use crate::ecad::sym_lib::{arg_str, as_f64, extract_properties, head_name, list_items, nth_val};
use lexpr::Value;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ComponentPropertyField {
    pub key: String,
    pub value: String,
    pub at_mm: [f64; 2],
    pub angle: f64,
    pub hidden: bool,
    pub font_size_mm: [f64; 2],
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ComponentPinConnectionInfo {
    pub number: String,
    pub name: String,
    pub electrical_type: String,
    pub world_mm: [f64; 2],
    pub grid_50mil: [i32; 2],
    pub net: String,
    pub no_connect: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ComponentFullDetails {
    pub sheet_file: String,
    pub uuid: String,
    #[serde(rename = "ref")]
    pub reference: String,
    pub lib_id: String,
    pub value: String,
    pub footprint: String,
    pub datasheet: String,
    pub description: String,
    pub at_mm: [f64; 2],
    pub grid_50mil: [i32; 2],
    pub grid_100mil: [i32; 2],
    pub angle: f64,
    pub mirror: Option<String>,
    pub unit: u32,
    pub in_bom: bool,
    pub on_board: bool,
    pub dnp: bool,
    pub exclude_from_sim: bool,
    pub fields_autoplaced: bool,
    pub properties: Vec<ComponentPropertyField>,
    pub pins: Vec<ComponentPinConnectionInfo>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct PropertyFieldPatch {
    pub value: Option<String>,
    pub at_mm: Option<[f64; 2]>,
    pub angle: Option<f64>,
    pub hidden: Option<bool>,
    pub font_size_mm: Option<[f64; 2]>,
    pub remove: Option<bool>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct ComponentWritePatch {
    #[serde(rename = "ref", alias = "new_ref")]
    pub reference: Option<String>,
    pub value: Option<String>,
    pub footprint: Option<String>,
    pub datasheet: Option<String>,
    pub description: Option<String>,
    pub at_mm: Option<[f64; 2]>,
    /// Relative horizontal shift in 50-mil grid increments (1 grid = 1.27 mm).
    pub dx_grid: Option<i32>,
    /// Relative vertical shift in 50-mil grid increments (1 grid = 1.27 mm).
    pub dy_grid: Option<i32>,
    /// Relative horizontal shift in mm.
    pub dx_mm: Option<f64>,
    /// Relative vertical shift in mm.
    pub dy_mm: Option<f64>,
    /// Absolute symbol rotation in degrees (0, 90, 180, 270).
    pub angle: Option<f64>,
    /// Relative rotation delta in degrees (e.g. +90, +180, -90).
    pub rotate_deg: Option<f64>,
    /// `Some("x")`, `Some("y")`, or `Some("none")` to clear mirror.
    pub mirror: Option<String>,
    pub unit: Option<u32>,
    pub in_bom: Option<bool>,
    pub on_board: Option<bool>,
    pub dnp: Option<bool>,
    pub exclude_from_sim: Option<bool>,
    pub fields_autoplaced: Option<bool>,
    /// Whether to also translate attached wires and pin labels (defaults to true on relative move).
    pub move_wires: Option<bool>,
    /// Arbitrary custom or standard property overrides keyed by property name.
    #[serde(default)]
    pub properties: BTreeMap<String, PropertyFieldPatch>,
}

pub(super) fn collect_project_sch_files(entry: &Path) -> Vec<PathBuf> {
    let mut out = Vec::new();
    let root_sch = if entry.extension().and_then(|s| s.to_str()) == Some("kicad_sch") {
        entry.to_path_buf()
    } else if entry.is_dir() {
        let mut found = None;
        if let Ok(rd) = fs::read_dir(entry) {
            for e in rd.flatten() {
                let p = e.path();
                if p.extension().and_then(|s| s.to_str()) == Some("kicad_sch") {
                    found = Some(p);
                    break;
                }
            }
        }
        match found {
            Some(p) => p,
            None => return out,
        }
    } else {
        let dir = entry.parent().unwrap_or_else(|| Path::new("."));
        return collect_project_sch_files(dir);
    };

    out.push(root_sch.clone());
    if let Ok(raw) = fs::read_to_string(&root_sch) {
        if let Ok(ast) = lexpr::from_str(&raw) {
            if let Some(items) = list_items(&ast) {
                let parent = root_sch.parent().unwrap_or_else(|| Path::new("."));
                for node in items {
                    if head_name(node) == Some("sheet") {
                        if let Some(children) = list_items(node) {
                            for sub in children {
                                if head_name(sub) == Some("property")
                                    && arg_str(sub, 1) == Some("Sheetfile")
                                {
                                    if let Some(sf) = arg_str(sub, 2) {
                                        let cp = parent.join(sf);
                                        if cp.is_file() && !out.contains(&cp) {
                                            out.push(cp);
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }
    out
}

pub(super) fn symbol_matches_target(sym: &Value, target: &str) -> bool {
    let t = target.trim();
    if t.is_empty() {
        return false;
    }
    let Some(items) = list_items(sym) else {
        return false;
    };
    for child in &items {
        if head_name(child) == Some("uuid")
            && arg_str(child, 1).is_some_and(|u| u.eq_ignore_ascii_case(t))
        {
            return true;
        }
    }
    let props = extract_properties(sym);
    props
        .get("Reference")
        .is_some_and(|r| r.eq_ignore_ascii_case(t))
}

pub(super) fn parse_bool_flag(node: &Value, default_val: bool) -> bool {
    nth_val(node, 1)
        .and_then(|v| v.as_symbol().or_else(|| v.as_str()))
        .map(|s| s.eq_ignore_ascii_case("yes") || s.eq_ignore_ascii_case("true"))
        .unwrap_or(default_val)
}

pub(super) fn parse_property_node(prop: &Value) -> Option<ComponentPropertyField> {
    let key = arg_str(prop, 1)?.to_string();
    let value = arg_str(prop, 2).unwrap_or("").to_string();
    let mut at_mm = [0.0, 0.0];
    let mut angle = 0.0;
    let mut hidden = false;
    let mut font_size_mm = [1.27, 1.27];

    if let Some(children) = list_items(prop) {
        for ch in children.iter().skip(3) {
            match head_name(ch) {
                Some("at") => {
                    at_mm = [
                        nth_val(ch, 1).and_then(as_f64).unwrap_or(0.0),
                        nth_val(ch, 2).and_then(as_f64).unwrap_or(0.0),
                    ];
                    angle = nth_val(ch, 3).and_then(as_f64).unwrap_or(0.0);
                }
                Some("effects") => {
                    if let Some(eff_items) = list_items(ch) {
                        for ef in eff_items.iter().skip(1) {
                            match head_name(ef) {
                                Some("hide") => {
                                    hidden = nth_val(ef, 1)
                                        .and_then(|v| v.as_symbol().or_else(|| v.as_str()))
                                        .map(|s| !s.eq_ignore_ascii_case("no"))
                                        .unwrap_or(true);
                                }
                                Some("font") => {
                                    if let Some(fitems) = list_items(ef) {
                                        for fi in fitems.iter().skip(1) {
                                            if head_name(fi) == Some("size") {
                                                let w = nth_val(fi, 1).and_then(as_f64).unwrap_or(1.27);
                                                let h = nth_val(fi, 2).and_then(as_f64).unwrap_or(w);
                                                font_size_mm = [w, h];
                                            }
                                        }
                                    }
                                }
                                _ => {
                                    if ef.as_symbol() == Some("hide") {
                                        hidden = true;
                                    }
                                }
                            }
                        }
                    }
                }
                _ => {}
            }
        }
    }

    Some(ComponentPropertyField {
        key,
        value,
        at_mm,
        angle,
        hidden,
        font_size_mm,
    })
}

fn extract_component_details(
    sch_path: &Path,
    sym: &Value,
    net_graph: Option<&SchematicNetGraph>,
) -> ComponentFullDetails {
    let mut uuid = String::new();
    let mut lib_id = String::new();
    let mut at_mm = [0.0, 0.0];
    let mut angle = 0.0;
    let mut mirror: Option<String> = None;
    let mut unit = 1u32;
    let mut in_bom = true;
    let mut on_board = true;
    let mut dnp = false;
    let mut exclude_from_sim = false;
    let mut fields_autoplaced = false;
    let mut properties = Vec::new();

    if let Some(children) = list_items(sym) {
        for ch in children.iter().skip(1) {
            match head_name(ch) {
                Some("uuid") => uuid = arg_str(ch, 1).unwrap_or("").to_string(),
                Some("lib_id") => lib_id = arg_str(ch, 1).unwrap_or("").to_string(),
                Some("at") => {
                    at_mm = [
                        nth_val(ch, 1).and_then(as_f64).unwrap_or(0.0),
                        nth_val(ch, 2).and_then(as_f64).unwrap_or(0.0),
                    ];
                    angle = nth_val(ch, 3).and_then(as_f64).unwrap_or(0.0);
                }
                Some("mirror") => {
                    mirror = nth_val(ch, 1)
                        .and_then(|v| v.as_symbol().or_else(|| v.as_str()))
                        .map(|s| s.to_string());
                }
                Some("unit") => {
                    unit = nth_val(ch, 1)
                        .and_then(as_f64)
                        .map(|v| v.round() as u32)
                        .unwrap_or(1);
                }
                Some("in_bom") => in_bom = parse_bool_flag(ch, true),
                Some("on_board") => on_board = parse_bool_flag(ch, true),
                Some("dnp") => dnp = parse_bool_flag(ch, false),
                Some("exclude_from_sim") => exclude_from_sim = parse_bool_flag(ch, false),
                Some("fields_autoplaced") => fields_autoplaced = parse_bool_flag(ch, true),
                Some("property") => {
                    if let Some(pf) = parse_property_node(ch) {
                        properties.push(pf);
                    }
                }
                _ => {}
            }
        }
    }

    let get_prop = |k: &str| {
        properties
            .iter()
            .find(|p| p.key.eq_ignore_ascii_case(k))
            .map(|p| p.value.clone())
            .unwrap_or_default()
    };
    let reference = get_prop("Reference");
    let ref_upper = reference.to_ascii_uppercase();

    let mut pins = Vec::new();
    if let Some(graph) = net_graph {
        if let Some(endpoints) = graph.comp_pins.get(&ref_upper) {
            for ep in endpoints {
                let net = if ep.no_connect {
                    "NC".to_string()
                } else {
                    graph
                        .pin_to_net
                        .get(&(ref_upper.clone(), ep.pin_number.clone()))
                        .and_then(|&nid| graph.nets.get(nid))
                        .map(|n| n.name.clone())
                        .unwrap_or_else(|| "UNCONNECTED".to_string())
                };
                let pin_grid = [
                    (ep.x / 1.27).round() as i32,
                    (ep.y / 1.27).round() as i32,
                ];
                pins.push(ComponentPinConnectionInfo {
                    number: ep.pin_number.clone(),
                    name: ep.pin_name.clone(),
                    electrical_type: ep.electrical_type.clone(),
                    world_mm: [
                        (ep.x * 100.0).round() / 100.0,
                        (ep.y * 100.0).round() / 100.0,
                    ],
                    grid_50mil: pin_grid,
                    net,
                    no_connect: ep.no_connect,
                });
            }
        }
    }

    let grid_50mil = [
        (at_mm[0] / 1.27).round() as i32,
        (at_mm[1] / 1.27).round() as i32,
    ];
    let grid_100mil = [
        (at_mm[0] / 2.54).round() as i32,
        (at_mm[1] / 2.54).round() as i32,
    ];

    ComponentFullDetails {
        sheet_file: sch_path.to_string_lossy().to_string(),
        uuid,
        reference,
        lib_id,
        value: get_prop("Value"),
        footprint: get_prop("Footprint"),
        datasheet: get_prop("Datasheet"),
        description: get_prop("Description"),
        at_mm,
        grid_50mil,
        grid_100mil,
        angle,
        mirror,
        unit,
        in_bom,
        on_board,
        dnp,
        exclude_from_sim,
        fields_autoplaced,
        properties,
        pins,
    }
}

/// Fetches every editable KiCad property & live pin connectivity for a component by `ref` or `uuid`.
pub fn fetch_component_properties(
    entry_path: &Path,
    target: &str,
) -> Result<ComponentFullDetails, String> {
    let files = collect_project_sch_files(entry_path);
    if files.is_empty() {
        return Err(format!("No .kicad_sch files found for '{}'", entry_path.display()));
    }
    for sch in &files {
        let Ok(raw) = fs::read_to_string(sch) else {
            continue;
        };
        let Ok(ast) = lexpr::from_str(&raw) else {
            continue;
        };
        let Some(items) = list_items(&ast) else {
            continue;
        };
        for node in items {
            if head_name(node) == Some("symbol") && symbol_matches_target(node, target) {
                let net_graph = SchematicNetGraph::from_schematic(sch).ok();
                return Ok(extract_component_details(sch, node, net_graph.as_ref()));
            }
        }
    }
    Err(format!(
        "Component '{}' (ref or uuid) not found across {} schematic sheet(s).",
        target,
        files.len()
    ))
}

/// Deletes a component by `ref` or `uuid` directly from `.kicad_sch` and reverse-syncs `kicad.json`.
pub fn delete_component_from_schematic(
    entry_path: &Path,
    target: &str,
    registry: &SyncHashRegistry,
) -> Result<String, String> {
    let files = collect_project_sch_files(entry_path);
    if files.is_empty() {
        return Err(format!("No .kicad_sch files found for '{}'", entry_path.display()));
    }
    let root_sch = files[0].clone();

    for sch in &files {
        let raw = fs::read_to_string(sch).map_err(|e| e.to_string())?;
        let ast = lexpr::from_str(&raw).map_err(|e| e.to_string())?;
        let mut nodes: Vec<Value> = ast
            .list_iter()
            .map(|it| it.cloned().collect())
            .ok_or("Invalid .kicad_sch root S-expression")?;
        let before = nodes.len();
        nodes.retain(|n| !(head_name(n) == Some("symbol") && symbol_matches_target(n, target)));
        if nodes.len() < before {
            let new_raw = format!("{}\n", Value::list(nodes));
            publish_schematic_text(sch, &new_raw, Some(&raw))?;
            registry.record_hash(sch, sha256_hex(new_raw.as_bytes()));
            let json_path = resolve_kicad_json_path(&root_sch);
            let _ = decompile_schematic_to_kicad_json(&root_sch, &json_path, registry);
            return Ok(sch.to_string_lossy().to_string());
        }
    }
    Err(format!("Component '{}' not found in project schematics.", target))
}

//! Native `lexpr` S-expression AST reader & writer for KiCad `.kicad_sch` files.

use super::sym_lib::{
    arg_str, as_f64, extract_pins_with_units, extract_properties, find_extends, get_symbol_detail,
    head_name, list_items, new_uuid, nth_val, SymbolPinDef,
};
use lexpr::Value;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap};
use std::fs;
use std::path::Path;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PlacedPinWorld {
    pub pin_number: String,
    pub pin_name: String,
    pub electrical_type: String,
    pub x: f64,
    pub y: f64,
    pub outward_dx: f64,
    pub outward_dy: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PlacedComponentInfo {
    pub reference: String,
    pub value: String,
    pub footprint: String,
    pub lib_id: String,
    pub uuid: String,
    pub x: f64,
    pub y: f64,
    pub angle: f64,
    pub pins: Vec<PlacedPinWorld>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SchematicLayoutInfo {
    /// Bounding box `[min_x, min_y, max_x, max_y]` in mm.
    pub bounds_mm: [f64; 4],
    /// Recommended 1.27mm-aligned `[x, y]` origin for the next functional block without overlap.
    pub suggested_next_block: [f64; 2],
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SchematicHealthDigest {
    pub unannotated_refs: Vec<String>,
    pub floating_pins_count: usize,
    pub floating_pins: Vec<String>,
    pub dangling_wires_count: usize,
    pub dangling_wires: Vec<[f64; 2]>,
    pub single_pin_labels_count: usize,
    pub single_pin_labels: Vec<String>,
    #[serde(default)]
    pub overlapping_components: Vec<String>,
    #[serde(default)]
    pub power_rail_shorts: Vec<String>,
    #[serde(default)]
    pub safety_and_rail_errors: Vec<String>,
    #[serde(default)]
    pub electrical_warnings: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SchematicSummary {
    pub file: String,
    pub component_count: usize,
    pub wire_count: usize,
    pub label_count: usize,
    pub junction_count: usize,
    pub no_connect_count: usize,
    pub layout: SchematicLayoutInfo,
    pub health: SchematicHealthDigest,
    pub components: Vec<PlacedComponentInfo>,
}

pub(super) const SCHEMATIC_CONNECTION_GRID_MM: f64 = 1.27;

pub fn snap_127(v: f64) -> f64 {
    let step = SCHEMATIC_CONNECTION_GRID_MM;
    ((v / step).round() * step * 100.0).round() / 100.0
}

pub fn create_schematic_with_uuid(
    file_path: &Path,
    paper: &str,
    overwrite: bool,
) -> Result<(String, String), String> {
    if file_path.exists() && !overwrite {
        return Err(format!("Schematic file already exists: {}", file_path.display()));
    }
    if let Some(parent) = file_path.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let sheet_uuid = new_uuid();
    let paper_sz = if paper.trim().is_empty() { "A3" } else { paper.trim() };
    let title_stem = file_path.file_stem().and_then(|s| s.to_str()).unwrap_or("Schematic");
    let content = format!(
        "(kicad_sch\n  (version 20250114)\n  (generator \"arc_kicad_mcp\")\n  (generator_version \"9.0\")\n  (uuid \"{}\")\n  (paper \"{}\")\n  (title_block (title \"{}\") (rev \"A\"))\n  (lib_symbols)\n  (sheet_instances\n    (path \"/\" (page \"1\"))\n  )\n)\n",
        sheet_uuid, paper_sz, escape_str(title_stem)
    );
    fs::write(file_path, content).map_err(|e| format!("Failed writing schematic: {}", e))?;
    Ok((file_path.to_string_lossy().to_string(), sheet_uuid))
}

pub fn create_schematic_file(
    file_path: &Path,
    paper: &str,
    overwrite: bool,
) -> Result<String, String> {
    let (path, _) = create_schematic_with_uuid(file_path, paper, overwrite)?;
    Ok(path)
}

/// Writes a valid KiCad 9.0 `.kicad_pro` companion project file if missing (or `overwrite = true`).
pub fn create_kicad_pro_file(
    pro_path: &Path,
    root_sheet_uuid: &str,
    overwrite: bool,
) -> Result<String, String> {
    if pro_path.exists() && !overwrite {
        return Ok(pro_path.to_string_lossy().to_string());
    }
    if let Some(parent) = pro_path.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let filename = pro_path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("project.kicad_pro");
    let sheet_uuid = if root_sheet_uuid.trim().is_empty() {
        new_uuid()
    } else {
        root_sheet_uuid.to_string()
    };
    let mut json_doc = serde_json::json!({
        "board": {
            "design_settings": {
                "rules": {
                    "min_clearance": 0.2,
                    "min_track_width": 0.2,
                    "min_via_diameter": 0.6,
                    "min_via_drill": 0.3,
                    "min_microvia_diameter": 0.2,
                    "min_microvia_drill": 0.1
                }
            }
        },
        "meta": {
            "filename": filename,
            "version": 3
        },
        "net_settings": {
            "meta": { "version": 4 }
        },
        "schematic": {
            "meta": { "version": 1 }
        },
        "sheets": [[sheet_uuid, "Root"]],
        "text_variables": {}
    });
    let base_profile = crate::pcb::netclass_rules::build_default_profile();
    let merged_profile = crate::pcb::netclass_rules::merge_profile_with_kicad_pro(
        &base_profile,
        Some(&json_doc),
        None,
    );
    crate::pcb::netclass_pro_sync::merge_net_settings_into_kicad_pro_json(
        &mut json_doc,
        &merged_profile,
        None,
        &std::collections::HashSet::new(),
    );
    let pretty = serde_json::to_string_pretty(&json_doc)
        .map_err(|e| format!("Failed serializing .kicad_pro: {}", e))?;
    fs::write(pro_path, format!("{}\n", pretty))
        .map_err(|e| format!("Failed writing .kicad_pro: {}", e))?;
    Ok(pro_path.to_string_lossy().to_string())
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SchematicWireSegmentAst {
    pub x1: f64,
    pub y1: f64,
    pub x2: f64,
    pub y2: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SchematicLabelAst {
    pub kind: String,
    pub text: String,
    pub x: f64,
    pub y: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ParsedSchematicAst {
    pub components: Vec<PlacedComponentInfo>,
    pub wires: Vec<SchematicWireSegmentAst>,
    pub labels: Vec<SchematicLabelAst>,
    pub junctions: Vec<[f64; 2]>,
    pub no_connects: Vec<[f64; 2]>,
}

pub fn get_schematic_ast(sch_path: &Path) -> Result<ParsedSchematicAst, String> {
    let raw = load_schematic_ast(sch_path)?;
    schematic_ast_from_items(&list_items(&raw).ok_or("Invalid .kicad_sch root S-expression")?)
}

pub(super) fn schematic_ast_from_items(items: &[&Value]) -> Result<ParsedSchematicAst, String> {
    let raw = parse_schematic_items_from_nodes(items)?;
    Ok(ParsedSchematicAst {
        components: raw.components,
        wires: raw
            .wires
            .into_iter()
            .map(|(x1, y1, x2, y2)| SchematicWireSegmentAst { x1, y1, x2, y2 })
            .collect(),
        labels: raw
            .labels
            .into_iter()
            .map(|(kind, text, x, y)| SchematicLabelAst { kind, text, x, y })
            .collect(),
        junctions: raw.junctions.into_iter().map(|(x, y)| [x, y]).collect(),
        no_connects: raw.no_connects.into_iter().map(|(x, y)| [x, y]).collect(),
    })
}

struct ParsedSchematicItems {
    components: Vec<PlacedComponentInfo>,
    placement_bounds: Vec<super::sch_layout::Bounds>,
    text_bounds: Vec<super::sch_layout::Bounds>,
    label_bounds: Vec<((f64, f64), super::sch_layout::Bounds)>,
    wires: Vec<(f64, f64, f64, f64)>,
    labels: Vec<(String, String, f64, f64)>,
    junctions: Vec<(f64, f64)>,
    no_connects: Vec<(f64, f64)>,
}

fn load_schematic_ast(sch_path: &Path) -> Result<Value, String> {
    let raw = fs::read_to_string(sch_path)
        .map_err(|e| format!("Failed reading {}: {}", sch_path.display(), e))?;
    lexpr::from_str(&raw)
        .map_err(|e| format!("S-expression parse error in {}: {}", sch_path.display(), e))
}

fn parse_schematic_items(sch_path: &Path) -> Result<ParsedSchematicItems, String> {
    let ast = load_schematic_ast(sch_path)?;
    parse_schematic_items_from_nodes(&list_items(&ast).ok_or("Invalid .kicad_sch root S-expression")?)
}

fn parse_schematic_items_from_nodes(items: &[&Value]) -> Result<ParsedSchematicItems, String> {
    let mut lib_raw_map: HashMap<String, &Value> = HashMap::new();
    let mut lib_pin_map: HashMap<String, Vec<(u32, SymbolPinDef)>> = HashMap::new();
    let mut lib_footprint_map: HashMap<String, String> = HashMap::new();
    let mut components = Vec::new();
    let mut placement_bounds = Vec::new();
    let mut text_bounds = Vec::new();
    let mut label_bounds = Vec::new();
    let mut wires: Vec<(f64, f64, f64, f64)> = Vec::new();
    let mut labels: Vec<(String, String, f64, f64)> = Vec::new();
    let mut junctions: Vec<(f64, f64)> = Vec::new();
    let mut no_connects: Vec<(f64, f64)> = Vec::new();

    for node in items {
        if head_name(node) == Some("lib_symbols") {
            if let Some(syms) = list_items(node) {
                for sym in &syms[1..] {
                    if head_name(sym) == Some("symbol") {
                        if let Some(id) = arg_str(sym, 1) {
                            lib_raw_map.insert(id.to_string(), *sym);
                        }
                    }
                }
            }
        }
    }
    for (id, sym) in &lib_raw_map {
        let mut pins = extract_pins_with_units(sym);
        if pins.is_empty() {
            if let Some(parent_id) = find_extends(sym) {
                let lib_prefix = id.split(':').next().unwrap_or("");
                let qualified_parent = if parent_id.contains(':') {
                    parent_id.to_string()
                } else {
                    format!("{}:{}", lib_prefix, parent_id)
                };
                if let Some(parent_node) = lib_raw_map
                    .get(parent_id)
                    .or_else(|| lib_raw_map.get(&qualified_parent))
                {
                    pins = extract_pins_with_units(parent_node);
                }
            }
        }
        let lib_props = extract_properties(sym);
        let mut lib_fp = lib_props
            .get("Footprint")
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_default();
        if lib_fp.is_empty() {
            if let Some(parent_id) = find_extends(sym) {
                let lib_prefix = id.split(':').next().unwrap_or("");
                let qualified_parent = if parent_id.contains(':') {
                    parent_id.to_string()
                } else {
                    format!("{}:{}", lib_prefix, parent_id)
                };
                if let Some(parent_node) = lib_raw_map
                    .get(parent_id)
                    .or_else(|| lib_raw_map.get(&qualified_parent))
                {
                    lib_fp = extract_properties(parent_node)
                        .get("Footprint")
                        .map(|s| s.trim().to_string())
                        .filter(|s| !s.is_empty())
                        .unwrap_or_default();
                }
            }
        }
        if !lib_fp.is_empty() {
            lib_footprint_map.insert(id.clone(), lib_fp);
        }
        lib_pin_map.insert(id.clone(), pins);
    }

    for node in items {
        match head_name(node) {
            Some("symbol") => {
                if let Some(comp) = parse_placed_component(node, &lib_pin_map, &lib_footprint_map) {
                    let fields = super::sch_layout::annotations(node);
                    placement_bounds.push(super::sch_layout::symbol_bounds(&comp, &fields));
                    text_bounds.extend(fields);
                    components.push(comp);
                }
            }
            Some("wire") => {
                if let Some(seg) = parse_wire_segment(node) {
                    wires.push(seg);
                }
            }
            Some("label") | Some("global_label") | Some("hierarchical_label") => {
                let kind = head_name(node).unwrap_or("label").to_string();
                let text = arg_str(node, 1).unwrap_or("").to_string();
                if let Some((lx, ly)) = parse_at_xy(node) {
                    let visible_bounds = if matches!(kind.as_str(), "global_label" | "hierarchical_label") {
                        let angle = list_items(node).and_then(|fields| fields.into_iter().find(|field| head_name(field) == Some("at")))
                            .and_then(|at| nth_val(at, 3)).and_then(as_f64).unwrap_or(0.0);
                        let visual_angle = net_label_visual_angle(node, angle);
                        Some(super::sch_label_optimizer::rendered_net_label_bounds(&text, lx, ly, visual_angle))
                    } else {
                        super::sch_layout::annotation(node)
                    };
                    if let Some(bounds) = visible_bounds {
                        label_bounds.push(((lx, ly), bounds));
                        text_bounds.push(bounds);
                    }
                    labels.push((kind, text, lx, ly));
                }
            }
            Some("text") => text_bounds.extend(super::sch_layout::annotation(node)),
            Some("junction") => {
                if let Some(pt) = parse_at_xy(node) {
                    junctions.push(pt);
                }
            }
            Some("no_connect") => {
                if let Some(pt) = parse_at_xy(node) {
                    no_connects.push(pt);
                }
            }
            _ => {}
        }
    }

    Ok(ParsedSchematicItems {
        components,
        placement_bounds,
        text_bounds,
        label_bounds,
        wires,
        labels,
        junctions,
        no_connects,
    })
}

pub fn inspect_schematic(sch_path: &Path) -> Result<SchematicSummary, String> {
    let parsed = parse_schematic_items(sch_path)?;
    let (layout, mut health) = compute_layout_and_health(
        &parsed.components,
        &parsed.wires,
        &parsed.labels,
        &parsed.junctions,
        &parsed.no_connects,
    );
    if health.single_pin_labels_count > 0 {
        let graph = super::net_types::SchematicNetGraph::from_schematic(sch_path)?;
        let mut single_labels: Vec<_> = graph.nets.iter()
            .filter(|net| net.pins.iter().filter(|pin| !pin.no_connect).count() < 2)
            .flat_map(|net| &net.labels)
            .filter(|label| label.sheet == "Root" && label.kind == "label" && !label.text.is_empty())
            .map(|label| label.text.clone())
            .collect();
        single_labels.sort_unstable();
        single_labels.dedup();
        health.single_pin_labels_count = single_labels.len();
        health.single_pin_labels = single_labels.into_iter().take(15).collect();
    }

    Ok(SchematicSummary {
        file: sch_path.to_string_lossy().to_string(),
        component_count: parsed.components.len(),
        wire_count: parsed.wires.len(),
        label_count: parsed.labels.len(),
        junction_count: parsed.junctions.len(),
        no_connect_count: parsed.no_connects.len(),
        layout,
        health,
        components: parsed.components,
    })
}

/// Remove excess space between occupied bands. A monotone, grid-aligned map
/// translates every symbol rigidly and shortens only straight wire spans.
pub(super) fn compact_block_tracks(
    items: &mut [Value],
    frame: [f64; 4],
    new_refs: &std::collections::BTreeSet<&str>,
) -> Result<(), String> {
    let parsed = parse_schematic_items_from_nodes(&items.iter().collect::<Vec<_>>())?;
    let inside = |x: f64, y: f64| x > frame[0] && x < frame[2] && y > frame[1] && y < frame[3];
    let mut boxes = Vec::new();
    for (part, bounds) in parsed.components.iter().zip(parsed.placement_bounds) {
        if inside(part.x, part.y) {
            if !part.reference.starts_with('#') && !new_refs.contains(part.reference.as_str()) {
                return Ok(());
            }
            boxes.push(bounds);
        }
    }
    for ((x, y), bounds) in parsed.label_bounds {
        if inside(x, y) {
            boxes.push(bounds);
        }
    }
    for (x, y) in parsed.junctions.into_iter().chain(parsed.no_connects) {
        if inside(x, y) {
            boxes.push((x, y, x, y));
        }
    }
    for (x, y, u, v) in parsed.wires {
        if inside(x, y) != inside(u, v) {
            return Ok(());
        }
        if inside(x, y) {
            boxes.push((x, y, x, y));
            boxes.push((u, v, u, v));
            if (x - u).abs() > 0.01 && (y - v).abs() > 0.01 {
                boxes.push(super::sch_layout::segment_bounds((x, y), (u, v)));
            }
        }
    }
    let cuts = |horizontal: bool| {
        let mut bands: Vec<_> = boxes
            .iter()
            .map(|&(l, t, r, b)| if horizontal { (l, r) } else { (t, b) })
            .collect();
        bands.sort_by(|a, b| a.0.total_cmp(&b.0));
        let mut end = None::<f64>;
        let mut result = Vec::new();
        for (lo, hi) in bands {
            if let Some(last) = end {
                let excess = lo - last - 7.62;
                if excess >= 2.54 {
                    result.push((lo, (excess / 2.54).floor() * 2.54));
                }
            }
            end = Some(end.map_or(hi, |last| last.max(hi)));
        }
        result
    };
    let xs = cuts(true);
    let ys = cuts(false);
    if xs.is_empty() && ys.is_empty() {
        return Ok(());
    }
    let offset = |v: f64, cuts: &[(f64, f64)]| {
        -cuts
            .iter()
            .filter(|(lo, _)| v >= lo - 0.001)
            .map(|(_, n)| n)
            .sum::<f64>()
    };
    for node in items {
        match head_name(node) {
            Some("wire") => {
                if let Some((x, y, u, v)) = parse_wire_segment(node) {
                    if inside(x, y) && inside(u, v) {
                        let pts = lexpr::from_str(&format!(
                            "(pts (xy {} {}) (xy {} {}))",
                            fmt_f(x + offset(x, &xs)),
                            fmt_f(y + offset(y, &ys)),
                            fmt_f(u + offset(u, &xs)),
                            fmt_f(v + offset(v, &ys))
                        ))
                        .map_err(|e| e.to_string())?;
                        *node = Value::list(node.list_iter().into_iter().flatten().map(|c| {
                            if head_name(c) == Some("pts") {
                                pts.clone()
                            } else {
                                c.clone()
                            }
                        }));
                    }
                }
            }
            Some(
                "symbol" | "label" | "global_label" | "hierarchical_label" | "junction"
                | "no_connect",
            ) => {
                if let Some((x, y)) = parse_at_xy(node) {
                    if inside(x, y) {
                        *node =
                            super::sch_layout::shift_symbol(node, offset(x, &xs), offset(y, &ys));
                    }
                }
            }
            _ => {}
        }
    }
    Ok(())
}

pub(super) fn block_content_bounds(items: &[&Value], frame: [f64; 4]) -> Result<Option<[f64; 4]>, String> {
    use super::sch_layout::{segment_bounds, union};
    let [left, top, right, bottom] = frame;
    let inside = |x, y| x > left && x < right && y > top && y < bottom;
    let parsed = parse_schematic_items_from_nodes(items)?;
    let symbols = items.iter().filter(|node| head_name(node) == Some("symbol"));
    let members = parsed.components.iter().zip(symbols).filter(|(component, _)| inside(component.x, component.y));
    let Some(mut extent) = members.map(|(component, node)| {
        let geometry = component.pins.iter().fold(component_body_aabb(component), |body, pin| {
            union(body, segment_bounds((pin.x, pin.y), (pin.x, pin.y)))
        });
        super::sch_layout::annotations(node).into_iter().fold(geometry, union)
    }).reduce(union) else { return Ok(None); };
    for (point, bounds) in parsed.label_bounds {
        if inside(point.0, point.1) { extent = union(extent, bounds); }
    }
    for (x1, y1, x2, y2) in parsed.wires {
        if inside(x1, y1) && inside(x2, y2) {
            extent = union(extent, segment_bounds((x1, y1), (x2, y2)));
        }
    }
    Ok(Some([extent.0, extent.1, extent.2, extent.3]))
}

pub fn add_component(
    sch_path: &Path,
    symbols_dir: &Path,
    lib_id: &str,
    ref_des: &str,
    value: &str,
    x: f64,
    y: f64,
    angle: f64,
    footprint: Option<&str>,
) -> Result<PlacedComponentInfo, String> {
    if !x.is_finite() || !y.is_finite() || !angle.is_finite() || (angle / 90.0).fract() != 0.0 {
        return Err("Schematic placement needs finite coordinates and a cardinal symbol angle".into());
    }
    let detail = get_symbol_detail(symbols_dir, lib_id)?;
    let raw = fs::read_to_string(sch_path)
        .map_err(|e| format!("Failed reading {}: {}", sch_path.display(), e))?;
    let ast = lexpr::from_str(&raw)
        .map_err(|e| format!("S-expression parse error: {}", e))?;
    let mut top_items: Vec<Value> = ast
        .list_iter()
        .map(|it| it.cloned().collect())
        .ok_or("Malformed schematic root")?;

    // Ensure embedded entries exist inside (lib_symbols ...)
    let mut lib_syms_idx: Option<usize> = None;
    for (idx, node) in top_items.iter().enumerate() {
        if head_name(node) == Some("lib_symbols") {
            lib_syms_idx = Some(idx);
            break;
        }
    }
    if let Some(idx) = lib_syms_idx {
        let mut ls_items: Vec<Value> = top_items[idx]
            .list_iter()
            .map(|it| it.cloned().collect())
            .unwrap_or_else(|| vec![Value::symbol("lib_symbols")]);
        for entry_str in &detail.raw_lib_symbols_entries {
            if let Ok(entry_val) = lexpr::from_str(entry_str) {
                let entry_name = arg_str(&entry_val, 1).unwrap_or("").to_string();
                let already = ls_items[1..]
                    .iter()
                    .any(|n| head_name(n) == Some("symbol") && arg_str(n, 1) == Some(entry_name.as_str()));
                if !already {
                    ls_items.push(entry_val);
                }
            }
        }
        top_items[idx] = Value::list(ls_items);
    }

    let sx = snap_127(x);
    let sy = snap_127(y);
    let fp = footprint
        .filter(|s| !s.trim().is_empty())
        .map(|s| s.to_string())
        .or_else(|| detail.properties.get("Footprint").cloned())
        .unwrap_or_default();
    let sym_uuid = new_uuid();
    let root_uuid = top_items
        .iter()
        .find(|n| head_name(n) == Some("uuid"))
        .and_then(|n| arg_str(n, 1))
        .unwrap_or("");
    let inst_path = if root_uuid.is_empty() {
        "/".to_string()
    } else {
        format!("/{}", root_uuid)
    };
    let pins_sexpr: String = detail
        .pins
        .iter()
        .map(|p| format!("\n    (pin \"{}\" (uuid \"{}\"))", escape_str(&p.number), new_uuid()))
        .collect();

    let mut reference_pos = super::sch_fields::field_position(&detail.raw_lib_symbols_entries, "Reference", sx, sy, angle);
    let mut value_pos = super::sch_fields::field_position(&detail.raw_lib_symbols_entries, "Value", sx, sy, angle);
    // Two-pin device values must not be drawn at the library's body-center anchor.
    if detail.pins.len() == 2 && !ref_des.starts_with('#') {
        let odd_rot = ((angle.round() as i32).rem_euclid(180)) == 90;
        if odd_rot {
            reference_pos = (sx, snap_127(sy - 3.81));
            value_pos = (sx, snap_127(sy + 3.81));
        } else {
            reference_pos = (snap_127(sx + 3.81), snap_127(sy - 1.27));
            value_pos = (snap_127(sx + 3.81), snap_127(sy + 1.27));
        }
    }
    let sym_sexpr = format!(
        "(symbol (lib_id \"{}\") (at {} {} {}) (unit 1)\n    (exclude_from_sim no) (in_bom yes) (on_board yes) (dnp no)\n    (uuid \"{}\")\n    (property \"Reference\" \"{}\" (at {} {} 0) (effects (font (size 1.27 1.27))))\n    (property \"Value\" \"{}\" (at {} {} 0) (effects (font (size 1.27 1.27))))\n    (property \"Footprint\" \"{}\" (at {} {} 0) (effects (font (size 1.27 1.27)) (hide yes)))\n    (property \"Datasheet\" \"~\" (at {} {} 0) (effects (font (size 1.27 1.27)) (hide yes))){}\n    (instances (project \"\" (path \"{}\" (reference \"{}\") (unit 1))))\n  )",
        escape_str(lib_id),
        fmt_f(sx),
        fmt_f(sy),
        fmt_f(angle),
        sym_uuid,
        escape_str(ref_des),
        fmt_f(reference_pos.0),
        fmt_f(reference_pos.1),
        escape_str(value),
        fmt_f(value_pos.0),
        fmt_f(value_pos.1),
        escape_str(&fp),
        fmt_f(sx),
        fmt_f(sy),
        fmt_f(sx),
        fmt_f(sy),
        pins_sexpr,
        escape_str(&inst_path),
        escape_str(ref_des),
    );
    let mut sym_val = lexpr::from_str(&sym_sexpr).map_err(|e| format!("Symbol build error: {}", e))?;
    sym_val = super::sch_fields::apply_justification(&sym_val, &detail.raw_lib_symbols_entries);
    if ref_des.starts_with('#') { sym_val = super::sch_fields::hide_power_annotations(&sym_val); }

    let occupied = parse_schematic_items(sch_path)?;
    let mut component = PlacedComponentInfo {
        reference: ref_des.to_string(),
        value: value.to_string(),
        footprint: fp,
        lib_id: lib_id.to_string(),
        uuid: sym_uuid,
        x: sx,
        y: sy,
        angle,
        pins: compute_world_pins(&detail.pins, sx, sy, angle, None),
    };
    use super::sch_layout::{annotations, find_placement, shift_symbol, symbol_bounds};
    let mut bounds = occupied.placement_bounds;
    bounds.extend(occupied.text_bounds);
    bounds.extend(occupied.wires);
    bounds.extend(occupied.no_connects.into_iter().map(|(x,y)| (x,y,x,y)));
    let (x, y) = find_placement((sx, sy), symbol_bounds(&component, &annotations(&sym_val)), &bounds)?;
    if (x, y) != (sx, sy) {
        sym_val = shift_symbol(&sym_val, x - sx, y - sy);
        component.x = x;
        component.y = y;
        component.pins = compute_world_pins(&detail.pins, x, y, angle, None);
    }
    // Insert before (sheet_instances ...) if present, else append
    let insert_pos = top_items
        .iter()
        .position(|n| head_name(n) == Some("sheet_instances"))
        .unwrap_or(top_items.len());
    top_items.insert(insert_pos, sym_val);

    write_ast(sch_path, &top_items)?;

    Ok(component)
}

pub fn edit_component(
    sch_path: &Path,
    ref_des: &str,
    action: &str,
    x: Option<f64>,
    y: Option<f64>,
    angle: Option<f64>,
    value: Option<&str>,
    footprint: Option<&str>,
    new_ref: Option<&str>,
) -> Result<String, String> {
    let raw = fs::read_to_string(sch_path).map_err(|e| e.to_string())?;
    let ast = lexpr::from_str(&raw).map_err(|e| e.to_string())?;
    let mut top_items: Vec<Value> = ast
        .list_iter()
        .map(|it| it.cloned().collect())
        .ok_or("Malformed schematic AST")?;

    let target_idx = top_items
        .iter()
        .position(|n| {
            head_name(n) == Some("symbol")
                && extract_properties(n).get("Reference").map(|s| s.as_str()) == Some(ref_des)
        })
        .ok_or_else(|| format!("Component '{}' not found in {}", ref_des, sch_path.display()))?;

    if action == "delete" {
        top_items.remove(target_idx);
        write_ast(sch_path, &top_items)?;
        return Ok(format!("Deleted component '{}'", ref_des));
    }

    let mut comp_items: Vec<Value> = top_items[target_idx]
        .list_iter()
        .map(|it| it.cloned().collect())
        .ok_or("Malformed symbol node")?;

    for child in &mut comp_items {
        match head_name(child) {
            Some("at") => {
                let cx = x.map(snap_127).unwrap_or_else(|| nth_val(child, 1).and_then(as_f64).unwrap_or(0.0));
                let cy = y.map(snap_127).unwrap_or_else(|| nth_val(child, 2).and_then(as_f64).unwrap_or(0.0));
                let ca = angle.unwrap_or_else(|| nth_val(child, 3).and_then(as_f64).unwrap_or(0.0));
                *child = lexpr::from_str(&format!("(at {} {} {})", fmt_f(cx), fmt_f(cy), fmt_f(ca)))
                    .map_err(|e| e.to_string())?;
            }
            Some("property") => {
                let key = arg_str(child, 1).unwrap_or("").to_string();
                let mut prop_vec: Vec<Value> = child
                    .list_iter()
                    .map(|it| it.cloned().collect())
                    .unwrap_or_default();
                if prop_vec.len() > 2 {
                    match key.as_str() {
                        "Reference" => {
                            if let Some(nr) = new_ref {
                                prop_vec[2] = Value::string(nr);
                            }
                        }
                        "Value" => {
                            if let Some(nv) = value {
                                prop_vec[2] = Value::string(nv);
                            }
                        }
                        "Footprint" => {
                            if let Some(nf) = footprint {
                                prop_vec[2] = Value::string(nf);
                            }
                        }
                        _ => {}
                    }
                    *child = Value::list(prop_vec);
                }
            }
            _ => {}
        }
    }

    top_items[target_idx] = Value::list(comp_items);
    write_ast(sch_path, &top_items)?;
    Ok(format!("Updated component '{}'", new_ref.unwrap_or(ref_des)))
}

pub fn connect_pins_orthogonal(
    sch_path: &Path,
    from_ref: &str,
    from_pin: &str,
    to_ref: &str,
    to_pin: &str,
    net_name: Option<&str>,
) -> Result<Vec<(f64, f64)>, String> {
    let parsed = parse_schematic_items(sch_path)?;
    let p1 = find_component_pin(&parsed.components, from_ref, from_pin)?;
    let p2 = find_component_pin(&parsed.components, to_ref, to_pin)?;

    let mut obstacles: Vec<(f64, f64, f64, f64)> = parsed
        .components
        .iter()
        .filter(|c| !c.reference.starts_with('#') && !c.lib_id.starts_with("power:"))
        .map(component_body_aabb)
        .collect();
    obstacles.extend(parsed.text_bounds.iter().copied());

    let foreign_pins: Vec<(f64, f64)> = parsed
        .components
        .iter()
        .flat_map(|c| c.pins.iter().map(|p| (p.x, p.y)))
        .filter(|&pt| !pt_near(pt, (p1.x, p1.y)) && !pt_near(pt, (p2.x, p2.y)))
        .collect();

    if parsed.no_connects.iter().any(|&point| pt_near(point, (p1.x, p1.y)) || pt_near(point, (p2.x, p2.y))) {
        return Err("Remove the no-connect marker before wiring this pin".into());
    }
    let pts = super::sch_router::route_orthogonal_astar(p1, p2, &obstacles, &parsed.wires, &foreign_pins)?;
    let mut nodes_to_add = Vec::new();
    for seg in pts.windows(2) {
        let (x1, y1) = seg[0];
        let (x2, y2) = seg[1];
        if (x1 - x2).abs() > 0.01 || (y1 - y2).abs() > 0.01 {
            nodes_to_add.push(wire_sexpr(x1, y1, x2, y2));
        }
    }

    if let Some(label) = net_name.filter(|s| !s.trim().is_empty()) {
        let (lx, ly) = pts.last().copied().unwrap_or((p2.x, p2.y));
        let angle = super::sch_router::outward_label_angle_deg(p2.outward_dx, p2.outward_dy);
        nodes_to_add.push(label_sexpr("local", label, lx, ly, angle));
    }

    append_schematic_nodes(sch_path, &nodes_to_add)?;
    Ok(pts)
}

pub fn connect_pin_to_net_label(
    sch_path: &Path,
    ref_des: &str,
    pin: &str,
    net_name: &str,
    label_type: &str,
) -> Result<(f64, f64), String> {
    let parsed = parse_schematic_items(sch_path)?;
    let p = find_component_pin(&parsed.components, ref_des, pin)?;
    let all_pins: Vec<(f64, f64)> = parsed
        .components
        .iter()
        .flat_map(|c| c.pins.iter().map(|pin_pt| (pin_pt.x, pin_pt.y)))
        .collect();
    if net_name.trim().is_empty() {
        return Err("A net label needs a non-empty name".into());
    }
    if parsed.no_connects.iter().any(|&point| pt_near(point, (p.x, p.y))) {
        return Err("Remove the no-connect marker before labeling this pin".into());
    }
    let bodies: Vec<_> = parsed.components.iter()
        .filter(|component| !component.reference.eq_ignore_ascii_case(ref_des))
        .map(component_body_aabb).collect();
    let (tip_x, tip_y) = super::sch_router::select_clear_stub_tip(
        p, &all_pins, &parsed.wires, &bodies, &parsed.text_bounds, net_name,
    )?;
    let angle = super::sch_router::outward_label_angle_deg(p.outward_dx, p.outward_dy);

    let nodes = vec![
        wire_sexpr(p.x, p.y, tip_x, tip_y),
        label_sexpr(label_type, net_name, tip_x, tip_y, angle),
    ];
    append_schematic_nodes(sch_path, &nodes)?;
    Ok((tip_x, tip_y))
}

pub fn frame_functional_block(sch_path: &Path, name: &str, refs: &[&str]) -> Result<[f64; 4], String> {
    use super::sch_layout::{overlaps, segment_bounds, union};
    if name.trim().is_empty() || name.contains(['\r', '\n']) || refs.is_empty() {
        return Err("A functional block needs a single-line heading and at least one reference".into());
    }
    let parsed = parse_schematic_items(sch_path)?;
    let is_member = |reference: &str| refs.iter().any(|member| member.eq_ignore_ascii_case(reference));
    for reference in refs {
        if !parsed.components.iter().any(|component| component.reference.eq_ignore_ascii_case(reference)) {
            return Err(format!("Functional block reference {reference} was not found"));
        }
    }
    let mut bounds = None;
    for (component, &envelope) in parsed.components.iter().zip(&parsed.placement_bounds) {
        if !is_member(&component.reference) { continue; }
        let mut member = envelope;
        for pin in &component.pins {
            let point = (pin.x, pin.y);
            for &(x1, y1, x2, y2) in &parsed.wires {
                let (start, end) = ((x1, y1), (x2, y2));
                let tip = if pt_near(point, start) { end } else if pt_near(point, end) { start } else { continue };
                for &(anchor, label) in &parsed.label_bounds {
                    if pt_near(tip, anchor) {
                        member = union(union(member, segment_bounds(point, tip)), label);
                    }
                }
            }
        }
        bounds = Some(bounds.map_or(member, |combined| union(combined, member)));
    }
    let (left, top, right, bottom) = bounds.ok_or("No functional block members were found")?;
    let width = f64::max(right - left + 5.08, name.chars().count() as f64 * 1.65 + 5.08);
    let center = (left + right) / 2.0;
    let frame = (center - width / 2.0, top - 7.62, center + width / 2.0, bottom + 2.54);
    if parsed.components.iter().zip(&parsed.placement_bounds)
        .any(|(component, &envelope)| !is_member(&component.reference) && overlaps(frame, envelope, 0.5)) {
        return Err("Functional block would enclose an unrelated symbol or cross its pin space".into());
    }
    let heading = (frame.0, frame.1, frame.2, frame.1 + 4.0);
    if parsed.text_bounds.iter().any(|&text| overlaps(heading, text, 0.2)) {
        return Err("Functional block heading would overlap a schematic annotation".into());
    }
    let (x1, y1, x2, y2) = frame;
    append_schematic_nodes(sch_path, &[
        rect_box_sexpr(x1, y1, x2, y2),
        text_sexpr(name, snap_127(x1 + 3.81), snap_127(y1 + 5.08), 0.0, 1.778),
    ])?;
    Ok([x1, y1, x2, y2])
}

pub fn append_schematic_nodes(sch_path: &Path, sexprs: &[String]) -> Result<(), String> {
    let raw = fs::read_to_string(sch_path).map_err(|e| e.to_string())?;
    let ast = lexpr::from_str(&raw).map_err(|e| e.to_string())?;
    let mut top_items: Vec<Value> = ast
        .list_iter()
        .map(|it| it.cloned().collect())
        .ok_or("Malformed schematic AST")?;
    insert_schematic_nodes(&mut top_items, sexprs)?;
    write_ast(sch_path, &top_items)
}

pub(super) fn insert_schematic_nodes(top_items: &mut Vec<Value>, sexprs: &[String]) -> Result<(), String> {
    let mut insert_pos = top_items
        .iter()
        .position(|n| head_name(n) == Some("sheet_instances"))
        .unwrap_or(top_items.len());
    for s in sexprs {
        let v = lexpr::from_str(s).map_err(|e| format!("Invalid S-expression node: {}", e))?;
        top_items.insert(insert_pos, v);
        insert_pos += 1;
    }
    Ok(())
}

pub fn wire_sexpr(x1: f64, y1: f64, x2: f64, y2: f64) -> String {
    format!(
        "(wire (pts (xy {} {}) (xy {} {})) (stroke (width 0) (type default)) (uuid \"{}\"))",
        fmt_f(x1),
        fmt_f(y1),
        fmt_f(x2),
        fmt_f(y2),
        new_uuid()
    )
}

pub fn label_sexpr(label_type: &str, text: &str, x: f64, y: f64, angle: f64) -> String {
    let norm_ang = (angle.round() as i32).rem_euclid(360);
    // KiCad SPIN_STYLE maps (at x y angle) + (justify ...):
    //   0 deg (right/+X) and 90 deg (up/-Y) -> (justify left)
    //   180 deg (left/-X) and 270 deg (down/+Y) -> (justify right)
    let justify_right = matches!(norm_ang, 180 | 270);
    match label_type {
        "global" => {
            let just = if justify_right { "(justify right)" } else { "(justify left)" };
            format!(
                "(global_label \"{}\" (shape passive) (at {} {} {}) (fields_autoplaced yes) (effects (font (size 1.27 1.27)) {}) (uuid \"{}\"))",
                escape_str(text), fmt_f(x), fmt_f(y), fmt_f(angle), just, new_uuid()
            )
        }
        "hierarchical" => {
            let just = if justify_right { "(justify right)" } else { "(justify left)" };
            format!(
                "(hierarchical_label \"{}\" (shape passive) (at {} {} {}) (fields_autoplaced yes) (effects (font (size 1.27 1.27)) {}) (uuid \"{}\"))",
                escape_str(text), fmt_f(x), fmt_f(y), fmt_f(angle), just, new_uuid()
            )
        }
        _ => {
            let just = if justify_right { "(justify right bottom)" } else { "(justify left bottom)" };
            format!(
                "(label \"{}\" (at {} {} {}) (fields_autoplaced yes) (effects (font (size 1.27 1.27)) {}) (uuid \"{}\"))",
                escape_str(text), fmt_f(x), fmt_f(y), fmt_f(angle), just, new_uuid()
            )
        }
    }
}

pub(super) fn net_label_visual_angle(node: &Value, angle: f64) -> f64 {
    if !matches!(head_name(node), Some("label" | "global_label" | "hierarchical_label")) {
        return angle;
    }
    let norm = (angle.round() as i32).rem_euclid(360);
    let mut has_left = false;
    let mut has_right = false;
    for effects in node
        .list_iter()
        .into_iter()
        .flatten()
        .filter(|item| head_name(item) == Some("effects"))
    {
        for item in effects
            .list_iter()
            .into_iter()
            .flatten()
            .filter(|item| head_name(item) == Some("justify"))
        {
            for sym in item
                .list_iter()
                .into_iter()
                .flatten()
                .skip(1)
                .filter_map(Value::as_symbol)
            {
                if sym == "left" {
                    has_left = true;
                } else if sym == "right" {
                    has_right = true;
                }
            }
        }
    }
    match norm {
        // KiCad KeepUpright folds 270->90 and 180->0; H-justify selects projection direction:
        // vertical (90/270): left = UP (-Y -> 90), right = DOWN (+Y -> 270)
        // horizontal (0/180): left = RIGHT (+X -> 0), right = LEFT (-X -> 180)
        90 | 270 => {
            if has_right { 270.0 } else if has_left { 90.0 } else { norm as f64 }
        }
        0 | 180 => {
            if has_right { 180.0 } else if has_left { 0.0 } else { norm as f64 }
        }
        _ => angle,
    }
}

pub fn junction_sexpr(x: f64, y: f64) -> String {
    format!(
        "(junction (at {} {}) (diameter 0) (color 0 0 0 0) (uuid \"{}\"))",
        fmt_f(x),
        fmt_f(y),
        new_uuid()
    )
}

pub fn no_connect_sexpr(x: f64, y: f64) -> String {
    format!(
        "(no_connect (at {} {}) (uuid \"{}\"))",
        fmt_f(x),
        fmt_f(y),
        new_uuid()
    )
}

pub fn text_sexpr(text: &str, x: f64, y: f64, angle: f64, size: f64) -> String {
    let sz = if size > 0.2 { size } else { 1.778 };
    format!(
        "(text \"{}\" (exclude_from_sim no) (at {} {} {}) (effects (font (size {} {}) (bold yes)) (justify left)) (uuid \"{}\"))",
        escape_str(text),
        fmt_f(x),
        fmt_f(y),
        fmt_f(angle),
        fmt_f(sz),
        fmt_f(sz),
        new_uuid()
    )
}

pub fn note_sexpr(text: &str, x: f64, y: f64, size: f64) -> String {
    let sz = if size > 0.2 { size } else { 1.27 };
    format!(
        "(text \"{}\" (exclude_from_sim no) (at {} {} 0) (effects (font (size {} {})) (justify left)) (uuid \"{}\"))",
        escape_str(text),
        fmt_f(x),
        fmt_f(y),
        fmt_f(sz),
        fmt_f(sz),
        new_uuid()
    )
}

pub fn rect_box_sexpr(x1: f64, y1: f64, x2: f64, y2: f64) -> String {
    format!(
        "(rectangle (start {} {}) (end {} {}) (stroke (width 0.2) (type dash) (color 37 99 235 1)) (fill (type none)) (uuid \"{}\"))",
        fmt_f(x1),
        fmt_f(y1),
        fmt_f(x2),
        fmt_f(y2),
        new_uuid()
    )
}

fn parse_at_xy(node: &Value) -> Option<(f64, f64)> {
    for child in list_items(node)? {
        if head_name(child) == Some("at") {
            let x = nth_val(child, 1).and_then(as_f64)?;
            let y = nth_val(child, 2).and_then(as_f64)?;
            return Some((x, y));
        }
    }
    None
}

pub(super) fn parse_wire_segment(node: &Value) -> Option<(f64, f64, f64, f64)> {
    for child in list_items(node)? {
        if head_name(child) == Some("pts") {
            let pts_items = list_items(child)?;
            let mut coords = Vec::new();
            for p in pts_items {
                if head_name(p) == Some("xy") {
                    if let (Some(x), Some(y)) = (nth_val(p, 1).and_then(as_f64), nth_val(p, 2).and_then(as_f64)) {
                        coords.push((x, y));
                    }
                }
            }
            if coords.len() >= 2 {
                return Some((coords[0].0, coords[0].1, coords[1].0, coords[1].1));
            }
        }
    }
    None
}

pub(crate) fn pt_near(a: (f64, f64), b: (f64, f64)) -> bool {
    (a.0 - b.0).abs() <= 0.06 && (a.1 - b.1).abs() <= 0.06
}

pub(crate) fn pt_on_segment(p: (f64, f64), s: (f64, f64, f64, f64)) -> bool {
    if pt_near(p, (s.0, s.1)) || pt_near(p, (s.2, s.3)) {
        return true;
    }
    let min_x = s.0.min(s.2) - 0.06;
    let max_x = s.0.max(s.2) + 0.06;
    let min_y = s.1.min(s.3) - 0.06;
    let max_y = s.1.max(s.3) + 0.06;
    if p.0 < min_x || p.0 > max_x || p.1 < min_y || p.1 > max_y {
        return false;
    }
    if (s.0 - s.2).abs() <= 0.06 || (s.1 - s.3).abs() <= 0.06 {
        return true;
    }
    false
}

fn compute_layout_and_health(
    components: &[PlacedComponentInfo],
    wires: &[(f64, f64, f64, f64)],
    labels: &[(String, String, f64, f64)],
    junctions: &[(f64, f64)],
    no_connects: &[(f64, f64)],
) -> (SchematicLayoutInfo, SchematicHealthDigest) {
    let mut min_x = f64::INFINITY;
    let mut min_y = f64::INFINITY;
    let mut max_x = f64::NEG_INFINITY;
    let mut max_y = f64::NEG_INFINITY;
    let mut push_pt = |x: f64, y: f64| {
        if x < min_x { min_x = x; }
        if y < min_y { min_y = y; }
        if x > max_x { max_x = x; }
        if y > max_y { max_y = y; }
    };

    for c in components {
        push_pt(c.x, c.y);
        for p in &c.pins {
            push_pt(p.x, p.y);
        }
    }
    for &(x1, y1, x2, y2) in wires {
        push_pt(x1, y1);
        push_pt(x2, y2);
    }

    let layout = if !min_x.is_finite() {
        SchematicLayoutInfo {
            bounds_mm: [0.0, 0.0, 0.0, 0.0],
            suggested_next_block: [60.96, 50.8],
        }
    } else {
        let next = if max_x + 30.48 <= 240.0 {
            [snap_127(max_x + 30.48), snap_127(min_y.max(38.1))]
        } else {
            [snap_127(min_x.max(38.1)), snap_127(max_y + 35.56)]
        };
        SchematicLayoutInfo {
            bounds_mm: [snap_127(min_x), snap_127(min_y), snap_127(max_x), snap_127(max_y)],
            suggested_next_block: next,
        }
    };

    let mut unannotated_refs = Vec::new();
    let mut floating_all = Vec::new();
    let mut all_pin_pts: Vec<(f64, f64)> = Vec::new();

    for c in components {
        let is_power_sym = c.reference.starts_with('#') || c.lib_id.starts_with("power:");
        if !is_power_sym && c.reference.contains('?') {
            unannotated_refs.push(c.reference.clone());
        }
        for p in &c.pins {
            all_pin_pts.push((p.x, p.y));
        }
    }

    for c in components {
        let is_power_sym = c.reference.starts_with('#') || c.lib_id.starts_with("power:");
        if is_power_sym {
            continue;
        }
        for p in &c.pins {
            let pt = (p.x, p.y);
            let pin_abutment = all_pin_pts.iter().filter(|&&pp| pt_near(pt, pp)).count() >= 2;
            let touched = pin_abutment
                || no_connects.iter().any(|&nc| pt_near(pt, nc))
                || labels.iter().any(|&(_, _, lx, ly)| pt_near(pt, (lx, ly)))
                || wires.iter().any(|&w| pt_on_segment(pt, w));
            if !touched {
                floating_all.push(format!("{}.{}({})@[{},{}]", c.reference, p.pin_number, p.pin_name, fmt_f(p.x), fmt_f(p.y)));
            }
        }
    }

    let mut dangling_all = Vec::new();
    for (idx, &(x1, y1, x2, y2)) in wires.iter().enumerate() {
        for pt in [(x1, y1), (x2, y2)] {
            let touches_pin = all_pin_pts.iter().any(|&pp| pt_near(pt, pp));
            let touches_label = labels.iter().any(|&(_, _, lx, ly)| pt_near(pt, (lx, ly)));
            let touches_junc = junctions.iter().any(|&j| pt_near(pt, j));
            let touches_nc = no_connects.iter().any(|&nc| pt_near(pt, nc));
            let touches_other_wire = wires.iter().enumerate().any(|(j, &w)| j != idx && pt_on_segment(pt, w));
            if !touches_pin && !touches_label && !touches_junc && !touches_nc && !touches_other_wire {
                dangling_all.push([snap_127(pt.0), snap_127(pt.1)]);
            }
        }
    }

    let mut local_counts: HashMap<&str, usize> = HashMap::new();
    for (kind, text, _, _) in labels {
        if kind == "label" && !text.is_empty() {
            *local_counts.entry(text.as_str()).or_insert(0) += 1;
        }
    }
    let mut single_labels: Vec<String> = local_counts
        .into_iter()
        .filter(|&(_, cnt)| cnt == 1)
        .map(|(name, _)| name.to_string())
        .collect();
    single_labels.sort();

    let mut overlapping_components = Vec::new();
    for i in 0..components.len() {
        let a = &components[i];
        if a.reference.starts_with('#') || a.lib_id.starts_with("power:") || a.pins.is_empty() {
            continue;
        }
        let (ax0, ay0, ax1, ay1) = component_body_aabb(a);
        for j in (i + 1)..components.len() {
            let b = &components[j];
            if b.reference.starts_with('#') || b.lib_id.starts_with("power:") || b.pins.is_empty() {
                continue;
            }
            let (bx0, by0, bx1, by1) = component_body_aabb(b);
            let overlap_x = ax0.max(bx0) < ax1.min(bx1) - 0.1;
            let overlap_y = ay0.max(by0) < ay1.min(by1) - 0.1;
            if overlap_x && overlap_y {
                overlapping_components.push(format!(
                    "{}<->{} (@[{},{}] vs [{},{}])",
                    a.reference,
                    b.reference,
                    fmt_f(a.x),
                    fmt_f(a.y),
                    fmt_f(b.x),
                    fmt_f(b.y)
                ));
            }
        }
    }

    let safety_audit = super::sch_electrical_audit::audit_schematic_electrical_safety(components, wires, labels);
    let health = SchematicHealthDigest {
        unannotated_refs,
        floating_pins_count: floating_all.len(),
        floating_pins: floating_all.into_iter().take(20).collect(),
        dangling_wires_count: dangling_all.len(),
        dangling_wires: dangling_all.into_iter().take(15).collect(),
        single_pin_labels_count: single_labels.len(),
        single_pin_labels: single_labels.into_iter().take(15).collect(),
        overlapping_components: overlapping_components.into_iter().take(10).collect(),
        power_rail_shorts: safety_audit.power_rail_shorts,
        safety_and_rail_errors: safety_audit.safety_and_rail_errors,
        electrical_warnings: safety_audit.electrical_warnings,
    };

    (layout, health)
}

pub(crate) fn component_body_aabb(c: &PlacedComponentInfo) -> (f64, f64, f64, f64) {
    let mut min_px = c.x;
    let mut max_px = c.x;
    let mut min_py = c.y;
    let mut max_py = c.y;
    for p in &c.pins {
        if p.x < min_px { min_px = p.x; }
        if p.x > max_px { max_px = p.x; }
        if p.y < min_py { min_py = p.y; }
        if p.y > max_py { max_py = p.y; }
    }
    // Trim outer pin stems inward by 1.27 mm so valid pin-to-pin abutments never false-trigger,
    // while keeping 2-pin passives at narrow +/- 1.27 mm orthogonal body width (standard 150-mil spacing = 3.81 mm).
    let min_half = if c.pins.len() <= 2 { 1.27 } else { 2.54 };
    let bx0 = (min_px + 1.27).min(c.x - min_half);
    let bx1 = (max_px - 1.27).max(c.x + min_half);
    let by0 = (min_py + 1.27).min(c.y - min_half);
    let by1 = (max_py - 1.27).max(c.y + min_half);
    (bx0, by0, bx1, by1)
}

fn find_component_pin<'a>(
    comps: &'a [PlacedComponentInfo],
    ref_des: &str,
    pin_query: &str,
) -> Result<&'a PlacedPinWorld, String> {
    let comp = comps
        .iter()
        .find(|c| c.reference.eq_ignore_ascii_case(ref_des))
        .ok_or_else(|| format!("Component '{}' not found in schematic", ref_des))?;
    comp.pins
        .iter()
        .find(|p| p.pin_number == pin_query || p.pin_name.eq_ignore_ascii_case(pin_query))
        .ok_or_else(|| format!("Pin '{}' not found on '{}'", pin_query, ref_des))
}

fn parse_placed_component(
    node: &Value,
    lib_pin_map: &HashMap<String, Vec<(u32, SymbolPinDef)>>,
    lib_footprint_map: &HashMap<String, String>,
) -> Option<PlacedComponentInfo> {
    let items = list_items(node)?;
    let mut lib_id = String::new();
    let mut x = 0.0;
    let mut y = 0.0;
    let mut angle = 0.0;
    let mut unit: u32 = 1;
    let mut mirror: Option<String> = None;
    let mut uuid = String::new();

    for child in &items {
        match head_name(child) {
            Some("lib_id") => lib_id = arg_str(child, 1).unwrap_or("").to_string(),
            Some("at") => {
                x = nth_val(child, 1).and_then(as_f64).unwrap_or(0.0);
                y = nth_val(child, 2).and_then(as_f64).unwrap_or(0.0);
                angle = nth_val(child, 3).and_then(as_f64).unwrap_or(0.0);
            }
            Some("unit") => unit = nth_val(child, 1).and_then(as_f64).map(|v| v.round() as u32).unwrap_or(1),
            Some("mirror") => mirror = nth_val(child, 1).and_then(|v| v.as_symbol()).map(|s| s.to_string()),
            Some("uuid") => uuid = arg_str(child, 1).unwrap_or("").to_string(),
            _ => {}
        }
    }
    if lib_id.is_empty() {
        return None;
    }
    let props: BTreeMap<String, String> = extract_properties(node);
    let reference = props.get("Reference").cloned().unwrap_or_default();
    let value = props.get("Value").cloned().unwrap_or_default();
    let footprint = props
        .get("Footprint")
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .or_else(|| lib_footprint_map.get(&lib_id).cloned())
        .unwrap_or_default();
    let raw_pins: Vec<SymbolPinDef> = lib_pin_map
        .get(&lib_id)
        .map(|list| {
            let filtered: Vec<SymbolPinDef> = list
                .iter()
                .filter(|(u, _)| *u == 0 || *u == unit)
                .map(|(_, p)| p.clone())
                .collect();
            if filtered.is_empty() && unit == 1 {
                list.iter().map(|(_, p)| p.clone()).collect()
            } else {
                filtered
            }
        })
        .unwrap_or_default();
    let pins = compute_world_pins(&raw_pins, x, y, angle, mirror.as_deref());

    Some(PlacedComponentInfo {
        reference,
        value,
        footprint,
        lib_id,
        uuid,
        x,
        y,
        angle,
        pins,
    })
}

pub(crate) fn compute_world_pins(
    pins: &[SymbolPinDef],
    cx: f64,
    cy: f64,
    comp_angle_deg: f64,
    mirror: Option<&str>,
) -> Vec<PlacedPinWorld> {
    let rad = comp_angle_deg.to_radians();
    let cos_a = rad.cos();
    let sin_a = rad.sin();

    pins.iter()
        .map(|p| {
            let mut rx = p.rel_x * cos_a - p.rel_y * sin_a;
            let mut ry = p.rel_x * sin_a + p.rel_y * cos_a;
            if mirror == Some("x") {
                ry = -ry;
            } else if mirror == Some("y") {
                rx = -rx;
            }
            let wx = ((cx + rx) * 100.0).round() / 100.0;
            let wy = ((cy - ry) * 100.0).round() / 100.0;

            // Pin angle points inward into symbol body; outward vector is opposite direction
            let p_rad = p.angle.to_radians();
            let sx = -p_rad.cos();
            let sy = -p_rad.sin();
            let mut odx = sx * cos_a - sy * sin_a;
            let mut ody = sx * sin_a + sy * cos_a;
            if mirror == Some("x") {
                ody = -ody;
            } else if mirror == Some("y") {
                odx = -odx;
            }

            PlacedPinWorld {
                pin_number: p.number.clone(),
                pin_name: p.name.clone(),
                electrical_type: p.electrical_type.clone(),
                x: wx,
                y: wy,
                outward_dx: odx.round(),
                outward_dy: (-ody).round(),
            }
        })
        .collect()
}

pub(crate) fn write_ast(path: &Path, top_items: &[Value]) -> Result<(), String> {
    publish_schematic_ast(path, top_items, None)
}

pub(super) fn publish_schematic_ast(path: &Path, top_items: &[Value], original: Option<&str>) -> Result<(), String> {
    publish_schematic_text(path, &serialize_schematic_ast(top_items), original)
}

pub(super) fn serialize_schematic_ast(top_items: &[Value]) -> String {
    let mut out = String::from("(");
    for (idx, item) in top_items.iter().enumerate() {
        if idx == 0 {
            out.push_str(&item.to_string());
        } else {
            out.push_str("\n  ");
            out.push_str(&item.to_string());
        }
    }
    out.push_str("\n)\n");
    out
}

pub(super) fn publish_schematic_text(path: &Path, out: &str, original: Option<&str>) -> Result<(), String> {
    use std::io::Write;
    let directory = path.parent().filter(|parent| !parent.as_os_str().is_empty()).unwrap_or(Path::new("."));
    let write = || -> std::io::Result<()> {
        let mut draft = tempfile::NamedTempFile::new_in(directory)?;
        draft.write_all(out.as_bytes())?;
        draft.as_file().sync_all()?;
        for attempt in 0..7 {
            if let Some(original) = original {
                if fs::read_to_string(path)? != original {
                    return Err(std::io::Error::other("The schematic changed during planning. Re-read it and retry."));
                }
            }
            match draft.persist(path) {
                Ok(_) => return Ok(()),
                Err(err) if cfg!(windows) && attempt < 6 && matches!(err.error.raw_os_error(), Some(5 | 32 | 33)) => {
                    draft = err.file;
                    std::thread::sleep(std::time::Duration::from_millis(25 * (attempt + 1)));
                }
                Err(err) => return Err(err.error),
            }
        }
        unreachable!("The final replacement attempt returns its result")
    };
    write().map_err(|e| format!("Failed publishing {}: {}", path.display(), e))
}

pub(crate) fn fmt_f(v: f64) -> String {
    let rounded = (v * 100.0).round() / 100.0;
    if (rounded.fract()).abs() < 1e-6 {
        format!("{}", rounded as i64)
    } else {
        format!("{:.2}", rounded)
            .trim_end_matches('0')
            .trim_end_matches('.')
            .to_string()
    }
}

pub(crate) fn escape_str(s: &str) -> String {
    s.replace('\\', "\\\\").replace('"', "\\\"")
}

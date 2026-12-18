//! Reverse decompiler: extracts KiCad 9 `.kicad_sch` (single-sheet or multi-sheet) S-expressions
//! into clean, token-efficient `kicad.json` (`arc-kicad-v2`), preserving component UUIDs,
//! lib_ids, footprints, coordinates, rotations, mirror flags, custom fields, and pin-to-net maps.

use super::schema::{
    sha256_hex, KicadJsonBlock, KicadJsonComponent, KicadJsonDoc, KicadJsonPort, KicadJsonSheet,
    KICAD_JSON_SCHEMA_ID,
};
use super::SyncHashRegistry;
use crate::ecad::net_types::SchematicNetGraph;
use crate::ecad::sch_ast::{inspect_schematic, PlacedComponentInfo};
use crate::ecad::sch_sheet_planner::inspect_snip_target;
use crate::ecad::sym_lib::{arg_str, as_f64, extract_properties, head_name, list_items, nth_val};
use lexpr::Value;
use std::collections::{BTreeMap, HashMap};
use std::fs;
use std::path::Path;

struct ExtraSymbolMeta {
    mirror: Option<String>,
    unit: Option<u32>,
    dnp: Option<bool>,
    fields: BTreeMap<String, String>,
}

struct ParsedSheetHeader {
    paper: Option<String>,
    title: Option<String>,
    child_sheets: Vec<(String, String, Vec<KicadJsonPort>)>,
    extra_by_uuid: HashMap<String, ExtraSymbolMeta>,
    power_flag_nets: Vec<String>,
}

fn parse_sheet_header_and_extras(sch_path: &Path) -> Result<ParsedSheetHeader, String> {
    let raw = fs::read_to_string(sch_path)
        .map_err(|e| format!("Failed reading {}: {}", sch_path.display(), e))?;
    let ast = lexpr::from_str(&raw)
        .map_err(|e| format!("S-expression parse error in {}: {}", sch_path.display(), e))?;
    let items = list_items(&ast).ok_or("Invalid .kicad_sch root S-expression")?;

    let mut paper: Option<String> = None;
    let mut title: Option<String> = None;
    let mut child_sheets: Vec<(String, String, Vec<KicadJsonPort>)> = Vec::new();
    let mut extra_by_uuid: HashMap<String, ExtraSymbolMeta> = HashMap::new();

    for node in items {
        match head_name(node) {
            Some("paper") => {
                paper = arg_str(node, 1).map(|s| s.to_string());
            }
            Some("title_block") => {
                if let Some(children) = list_items(node) {
                    for sub in children {
                        if head_name(sub) == Some("title") {
                            title = arg_str(sub, 1)
                                .map(|s| s.trim().to_string())
                                .filter(|s| !s.is_empty());
                        }
                    }
                }
            }
            Some("sheet") => {
                if let Some(children) = list_items(node) {
                    let mut sheet_name = String::new();
                    let mut sheet_file = String::new();
                    let mut ports: Vec<KicadJsonPort> = Vec::new();
                    for sub in children {
                        match head_name(sub) {
                            Some("property") => {
                                let k = arg_str(sub, 1).unwrap_or("");
                                let v = arg_str(sub, 2).unwrap_or("");
                                if k.eq_ignore_ascii_case("Sheetname") {
                                    sheet_name = v.to_string();
                                } else if k.eq_ignore_ascii_case("Sheetfile") {
                                    sheet_file = v.to_string();
                                }
                            }
                            Some("pin") => {
                                if let Some(pname) = arg_str(sub, 1) {
                                    let pdir = nth_val(sub, 2)
                                        .and_then(|v| v.as_symbol().or_else(|| v.as_str()))
                                        .unwrap_or("bidirectional")
                                        .to_string();
                                    ports.push(KicadJsonPort {
                                        name: pname.to_string(),
                                        port_type: pdir,
                                        side: None,
                                    });
                                }
                            }
                            _ => {}
                        }
                    }
                    if !sheet_file.is_empty() {
                        child_sheets.push((sheet_name, sheet_file, ports));
                    }
                }
            }
            Some("symbol") => {
                if let Some(children) = list_items(node) {
                    let mut uuid = String::new();
                    let mut mirror: Option<String> = None;
                    let mut unit: Option<u32> = None;
                    let mut dnp: Option<bool> = None;
                    for sub in &children {
                        match head_name(sub) {
                            Some("uuid") => uuid = arg_str(sub, 1).unwrap_or("").to_string(),
                            Some("mirror") => {
                                mirror = nth_val(sub, 1)
                                    .and_then(|v| v.as_symbol().or_else(|| v.as_str()))
                                    .map(|s| s.to_string());
                            }
                            Some("unit") => {
                                unit = nth_val(sub, 1)
                                    .and_then(as_f64)
                                    .map(|v| v.round() as u32)
                                    .filter(|&u| u > 1);
                            }
                            Some("dnp") => {
                                let is_dnp = nth_val(sub, 1)
                                    .and_then(|v| v.as_symbol().or_else(|| v.as_str()))
                                    .is_some_and(|s| s.eq_ignore_ascii_case("yes"));
                                if is_dnp {
                                    dnp = Some(true);
                                }
                            }
                            _ => {}
                        }
                    }
                    let mut fields = BTreeMap::new();
                    for (k, v) in extract_properties(node) {
                        let vt = v.trim();
                        if vt.is_empty() || vt == "~" {
                            continue;
                        }
                        if matches!(
                            k.as_str(),
                            "Reference" | "Value" | "Footprint" | "ki_keywords" | "ki_fp_filters"
                        ) {
                            continue;
                        }
                        fields.insert(k, vt.to_string());
                    }
                    if !uuid.is_empty() {
                        extra_by_uuid.insert(
                            uuid,
                            ExtraSymbolMeta {
                                mirror,
                                unit,
                                dnp,
                                fields,
                            },
                        );
                    }
                }
            }
            _ => {}
        }
    }

    Ok(ParsedSheetHeader {
        paper,
        title,
        child_sheets,
        extra_by_uuid,
        power_flag_nets: Vec::new(),
    })
}

fn is_power_symbol(c: &PlacedComponentInfo) -> bool {
    c.reference.trim().starts_with('#') || c.lib_id.starts_with("power:")
}

fn build_pin_net_map(
    comp: &PlacedComponentInfo,
    net_graph: Option<&SchematicNetGraph>,
) -> BTreeMap<String, String> {
    let mut pins = BTreeMap::new();
    let ref_upper = comp.reference.to_ascii_uppercase();

    if let Some(graph) = net_graph {
        if let Some(endpoints) = graph.comp_pins.get(&ref_upper) {
            for ep in endpoints {
                if ep.no_connect {
                    pins.insert(ep.pin_number.clone(), "NC".to_string());
                } else if let Some(&net_id) = graph
                    .pin_to_net
                    .get(&(ref_upper.clone(), ep.pin_number.clone()))
                {
                    if let Some(net) = graph.nets.get(net_id) {
                        let net_name = net.name.trim();
                        if !net_name.is_empty() && !net_name.starts_with("unconnected-(") {
                            pins.insert(ep.pin_number.clone(), net_name.to_string());
                            continue;
                        }
                    }
                    pins.insert(ep.pin_number.clone(), "NC".to_string());
                }
            }
            return pins;
        }
    }

    for p in &comp.pins {
        pins.insert(p.pin_number.clone(), "NC".to_string());
    }
    pins
}

fn sanitize_block_id(title: &str, idx: usize) -> String {
    let mut out = String::new();
    for ch in title.chars() {
        if ch.is_ascii_alphanumeric() {
            out.push(ch.to_ascii_uppercase());
        } else if (ch == ' ' || ch == '-' || ch == '_') && !out.ends_with('_') && !out.is_empty() {
            out.push('_');
        }
        if out.len() >= 18 {
            break;
        }
    }
    let trimmed = out.trim_matches('_');
    if trimmed.len() >= 2 {
        trimmed.to_string()
    } else {
        format!("BLOCK_{}", idx + 1)
    }
}

fn decompile_single_sheet_blocks(
    sch_path: &Path,
    header: &ParsedSheetHeader,
    net_graph: Option<&SchematicNetGraph>,
    prev_roles: &HashMap<String, String>,
) -> Result<Vec<KicadJsonBlock>, String> {
    let summary = inspect_schematic(sch_path)?;
    let frames = inspect_snip_target(sch_path, None, None, None)
        .map(|r| r.available_blocks)
        .unwrap_or_default();

    let mut power_flags: Vec<String> = header.power_flag_nets.clone();
    if let Some(graph) = net_graph {
        for net in &graph.nets {
            if net.has_pwr_flag && !power_flags.contains(&net.name) {
                power_flags.push(net.name.clone());
            }
        }
    }

    // Build block buckets from visual schematic frames (or a single MAIN block if unframed)
    let mut blocks: Vec<KicadJsonBlock> = frames
        .iter()
        .enumerate()
        .map(|(idx, f)| KicadJsonBlock {
            id: sanitize_block_id(&f.title, idx),
            title: f.title.clone(),
            row: None,
            weight: None,
            bounds: Some(f.bounds_mm),
            power_flags: Vec::new(),
            hierarchical_nets: Vec::new(),
            components: Vec::new(),
            notes: Vec::new(),
        })
        .collect();

    let mut unframed: Vec<KicadJsonComponent> = Vec::new();

    for comp in &summary.components {
        if is_power_symbol(comp) {
            continue;
        }
        let extra = header.extra_by_uuid.get(&comp.uuid);
        let pins = build_pin_net_map(comp, net_graph);
        let kj_comp = KicadJsonComponent {
            reference: comp.reference.clone(),
            id: Some(comp.uuid.clone()),
            lib: comp.lib_id.clone(),
            val: Some(comp.value.clone()).filter(|s| !s.trim().is_empty()),
            fp: Some(comp.footprint.clone()).filter(|s| !s.trim().is_empty()),
            role: prev_roles.get(&comp.reference.to_ascii_uppercase()).cloned(),
            angle: if comp.angle.abs() > 0.01 {
                Some(comp.angle)
            } else {
                None
            },
            mirror: extra.and_then(|e| e.mirror.clone()),
            at_mm: Some([
                (comp.x * 100.0).round() / 100.0,
                (comp.y * 100.0).round() / 100.0,
            ]),
            grid_col: None,
            grid_row: None,
            dx_grid: None,
            dy_grid: None,
            dx_mm: None,
            dy_mm: None,
            unit: extra.and_then(|e| e.unit),
            dnp: extra.and_then(|e| e.dnp),
            pins,
            fields: extra.map(|e| e.fields.clone()).unwrap_or_default(),
        };

        let mut placed_in_frame = false;
        for blk in &mut blocks {
            if let Some([x1, y1, x2, y2]) = blk.bounds {
                if comp.x >= x1 - 2.0 && comp.x <= x2 + 2.0 && comp.y >= y1 - 2.0 && comp.y <= y2 + 2.0 {
                    blk.components.push(kj_comp.clone());
                    placed_in_frame = true;
                    break;
                }
            }
        }
        if !placed_in_frame {
            unframed.push(kj_comp);
        }
    }

    blocks.retain(|b| !b.components.is_empty());
    if !unframed.is_empty() {
        blocks.push(KicadJsonBlock {
            id: "MAIN".to_string(),
            title: "Main Circuit".to_string(),
            row: Some(1),
            weight: None,
            bounds: None,
            power_flags: Vec::new(),
            hierarchical_nets: Vec::new(),
            components: unframed,
            notes: Vec::new(),
        });
    }

    if let Some(first) = blocks.first_mut() {
        first.power_flags = power_flags;
    }

    Ok(blocks)
}

fn extract_existing_roles(json_path: &Path) -> HashMap<String, String> {
    let mut map = HashMap::new();
    let Ok(raw) = fs::read_to_string(json_path) else {
        return map;
    };
    let Ok(doc) = serde_json::from_str::<KicadJsonDoc>(&raw) else {
        return map;
    };
    for blk in doc
        .blocks
        .iter()
        .chain(doc.sheets.iter().flat_map(|s| s.blocks.iter()))
    {
        for c in &blk.components {
            if let Some(ref role) = c.role {
                map.insert(c.reference.to_ascii_uppercase(), role.clone());
            }
        }
    }
    map
}

/// Decompiles a KiCad 9 `.kicad_sch` (and any hierarchical child sheets) into `kicad.json`.
pub fn decompile_schematic_to_kicad_json(
    root_sch_path: &Path,
    json_path: &Path,
    registry: &SyncHashRegistry,
) -> Result<KicadJsonDoc, String> {
    let dir_lock = registry.lock_for_dir(json_path);
    let _guard = dir_lock.lock().unwrap_or_else(|e| e.into_inner());
    if !root_sch_path.is_file() {
        return Err(format!("Schematic file not found: {}", root_sch_path.display()));
    }

    let header = parse_sheet_header_and_extras(root_sch_path)?;
    let net_graph = SchematicNetGraph::from_schematic(root_sch_path).ok();
    let prev_roles = extract_existing_roles(json_path);

    let project_name = root_sch_path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("Schematic")
        .to_string();
    let sch_filename = root_sch_path
        .file_name()
        .and_then(|s| s.to_str())
        .map(str::to_string);

    let root_blocks =
        decompile_single_sheet_blocks(root_sch_path, &header, net_graph.as_ref(), &prev_roles)?;

    let sch_dir = root_sch_path.parent().unwrap_or_else(|| Path::new("."));
    let mut sheets: Vec<KicadJsonSheet> = Vec::new();
    for (idx, (sname, sfile, ports)) in header.child_sheets.iter().enumerate() {
        let child_path = sch_dir.join(sfile);
        let (child_paper, child_blocks) = if child_path.is_file() {
            let ch_hdr = parse_sheet_header_and_extras(&child_path)?;
            let ch_graph = SchematicNetGraph::from_schematic(&child_path).ok();
            let blks = decompile_single_sheet_blocks(
                &child_path,
                &ch_hdr,
                ch_graph.as_ref(),
                &prev_roles,
            )?;
            (ch_hdr.paper, blks)
        } else {
            (None, Vec::new())
        };
        let sheet_id = sanitize_block_id(
            if sname.trim().is_empty() { sfile } else { sname },
            idx,
        )
        .to_ascii_lowercase();
        sheets.push(KicadJsonSheet {
            sheet_id,
            filename: sfile.clone(),
            title: if sname.trim().is_empty() {
                sfile.clone()
            } else {
                sname.clone()
            },
            paper: child_paper,
            row: None,
            ports: ports.clone(),
            blocks: child_blocks,
        });
    }

    let doc = KicadJsonDoc {
        schema: KICAD_JSON_SCHEMA_ID.to_string(),
        project: project_name.clone(),
        title: header.title.or(Some(project_name)),
        paper: header.paper.or_else(|| Some("A3".to_string())),
        sch_file: sch_filename,
        blocks: root_blocks,
        sheets,
        inter_sheet_connections: Vec::new(),
        proof_tests: fs::read_to_string(json_path)
            .ok()
            .and_then(|s| serde_json::from_str::<KicadJsonDoc>(&s).ok())
            .and_then(|d| d.proof_tests),
    };

    if let Some(parent) = json_path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    let pretty = serde_json::to_string_pretty(&doc)
        .map_err(|e| format!("Failed serializing kicad.json: {}", e))?;
    let out = format!("{}\n", pretty);

    if let Ok(sch_bytes) = fs::read(root_sch_path) {
        registry.record_hash(root_sch_path, sha256_hex(&sch_bytes));
    }
    for sh in &doc.sheets {
        let child_path = sch_dir.join(&sh.filename);
        if let Ok(child_bytes) = fs::read(&child_path) {
            registry.record_hash(&child_path, sha256_hex(&child_bytes));
        }
    }
    registry.record_hash(json_path, sha256_hex(out.as_bytes()));
    fs::write(json_path, out)
        .map_err(|e| format!("Failed writing {}: {}", json_path.display(), e))?;

    Ok(doc)
}

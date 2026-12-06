//! Native S-expression `.kicad_sym` symbol & `.pretty` footprint library search and pinout parser.

use lexpr::Value;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use uuid::Uuid;
use walkdir::WalkDir;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SymbolPinDef {
    pub number: String,
    pub name: String,
    pub electrical_type: String,
    pub rel_x: f64,
    pub rel_y: f64,
    pub angle: f64,
    pub length: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SymbolSearchMatch {
    pub lib_id: String,
    pub library: String,
    pub name: String,
    pub reference_prefix: String,
    pub footprint: String,
    pub description: String,
    pub pin_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SymbolDetail {
    pub lib_id: String,
    pub library: String,
    pub name: String,
    pub properties: BTreeMap<String, String>,
    pub pins: Vec<SymbolPinDef>,
    pub raw_lib_symbols_entries: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FootprintMatch {
    pub footprint_id: String,
    pub library: String,
    pub name: String,
    pub path: String,
}

pub fn search_symbols(
    symbols_dir: &Path,
    query: &str,
    category: Option<&str>,
    max_results: usize,
) -> Result<Vec<SymbolSearchMatch>, String> {
    if !symbols_dir.is_dir() {
        return Err(format!("KiCad symbols directory not found: {}", symbols_dir.display()));
    }
    let q = query.trim().to_lowercase();
    let q_terms: Vec<&str> = q.split_whitespace().collect();
    let cat = category.map(|s| s.trim().to_lowercase()).filter(|s| !s.is_empty());
    let limit = max_results.clamp(1, 50);
    let mut matches: Vec<(i32, SymbolSearchMatch)> = Vec::new();

    for (lib_name, p) in super::sym_lib_cache::get_or_list_symbol_files(symbols_dir) {
        if let Some(ref c) = cat {
            let lib_lower = lib_name.to_lowercase();
            if !lib_lower.contains(c) && !category_lib_hint(c).iter().any(|h| lib_lower.contains(h)) {
                continue;
            }
        }
        let entries = super::sym_lib_cache::get_or_load_symbol_file_entries(&p, &lib_name);
        for m in entries {
            if !q_terms.is_empty() {
                let hay = format!("{} {} {}", m.library, m.name, m.description).to_lowercase();
                if !q_terms.iter().all(|term| hay.contains(term)) {
                    continue;
                }
            }
            let score = score_symbol(&m.library, &m.name, &m.description, &q);
            matches.push((score, m));
        }
    }

    if matches.is_empty() && q_terms.len() > 1 {
        const NOISE: &[&str] = &[
            "sensor", "module", "ic", "driver", "controller", "chip", "protection", "array",
            "addressable", "resettable", "regulator", "converter", "transceiver", "connector",
            "header", "display", "digital", "ambient", "environmental", "gas", "particulate",
            "passive", "piezo", "buzzer", "isolated", "industrial", "channel", "brushless",
            "motor", "fan", "speed", "low", "drop", "ldo",
        ];
        let core_terms: Vec<&str> = q_terms
            .iter()
            .copied()
            .filter(|t| t.len() >= 2 && !NOISE.contains(t))
            .collect();
        if !core_terms.is_empty() && core_terms.len() < q_terms.len() {
            for (lib_name, p) in super::sym_lib_cache::get_or_list_symbol_files(symbols_dir) {
                let entries = super::sym_lib_cache::get_or_load_symbol_file_entries(&p, &lib_name);
                for m in entries {
                    let hay = format!("{} {} {}", m.library, m.name, m.description).to_lowercase();
                    if core_terms.iter().any(|term| hay.contains(term)) {
                        let score = score_symbol(&m.library, &m.name, &m.description, core_terms[0]);
                        matches.push((score, m));
                    }
                }
            }
        }
    }

    matches.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.lib_id.cmp(&b.1.lib_id)));
    Ok(matches.into_iter().take(limit).map(|(_, m)| m).collect())
}

pub fn get_symbol_detail(symbols_dir: &Path, lib_id: &str) -> Result<SymbolDetail, String> {
    let (lib_name, sym_name) = lib_id
        .split_once(':')
        .ok_or_else(|| format!("Invalid lib_id '{}': expected 'Library:Symbol'", lib_id))?;

    let sym_file = super::sym_lib_cache::resolve_cached_lib_file(
        symbols_dir,
        lib_name,
        find_symbol_library_file,
    )
    .or_else(|| {
        let cdn_dir = super::cdn_libs::cdn_symbols_dir();
        if cdn_dir != symbols_dir && cdn_dir.is_dir() {
            super::sym_lib_cache::resolve_cached_lib_file(
                &cdn_dir,
                lib_name,
                find_symbol_library_file,
            )
        } else {
            None
        }
    })
    .ok_or_else(|| {
        format!(
            "Symbol library '{}.kicad_sym' not found under {} or CDN cache",
            lib_name,
            symbols_dir.display()
        )
    })?;

    super::sym_lib_cache::get_or_load_symbol_detail(&sym_file, lib_id, |file| {
        load_symbol_detail_uncached(file, lib_id, lib_name, sym_name)
    })
}

fn load_symbol_detail_uncached(
    sym_file: &Path,
    lib_id: &str,
    lib_name: &str,
    sym_name: &str,
) -> Result<SymbolDetail, String> {
    let raw = fs::read_to_string(sym_file)
        .map_err(|e| format!("Failed reading {}: {}", sym_file.display(), e))?;
    let ast = lexpr::from_str(&raw)
        .map_err(|e| format!("S-expression parse error in {}: {}", sym_file.display(), e))?;

    let top_items = list_items(&ast).ok_or("Malformed .kicad_sym root")?;
    let sym_node = top_items
        .iter()
        .find(|n| head_name(n) == Some("symbol") && arg_str(n, 1) == Some(sym_name))
        .ok_or_else(|| format!("Symbol '{}' not found in library '{}'", sym_name, lib_name))?;

    let mut props = BTreeMap::new();
    let mut pins = Vec::new();
    let mut raw_entries = Vec::new();

    if let Some(parent_name) = find_extends(sym_node) {
        if let Some(parent_node) = top_items
            .iter()
            .find(|n| head_name(n) == Some("symbol") && arg_str(n, 1) == Some(parent_name))
        {
            props.extend(extract_properties(parent_node));
            pins.extend(extract_pins(parent_node));
            raw_entries.push(flatten_extended_symbol_for_embed(
                parent_node,
                sym_node,
                lib_id,
                parent_name,
                sym_name,
            ));
        } else {
            raw_entries.push(rewrite_symbol_for_embed(sym_node, lib_id, None));
        }
    } else {
        raw_entries.push(rewrite_symbol_for_embed(sym_node, lib_id, None));
    }

    props.extend(extract_properties(sym_node));
    let own_pins = extract_pins(sym_node);
    if !own_pins.is_empty() {
        pins = own_pins;
    }

    Ok(SymbolDetail {
        lib_id: lib_id.to_string(),
        library: lib_name.to_string(),
        name: sym_name.to_string(),
        properties: props,
        pins,
        raw_lib_symbols_entries: raw_entries,
    })
}

pub fn search_footprints(
    footprints_dir: &Path,
    query: &str,
    max_results: usize,
) -> Result<Vec<FootprintMatch>, String> {
    if !footprints_dir.is_dir() {
        return Err(format!("KiCad footprints directory not found: {}", footprints_dir.display()));
    }
    let q = query.trim().to_lowercase();
    let terms: Vec<&str> = q.split_whitespace().collect();
    let limit = max_results.clamp(1, 50);
    let mut out = Vec::new();

    let all_indexed = super::sym_lib_cache::get_or_load_footprint_index(footprints_dir);
    for indexed in &all_indexed {
        if !terms.is_empty() && !terms.iter().all(|t| indexed.lower_full.contains(t)) {
            continue;
        }
        out.push(indexed.item.clone());
        if out.len() >= limit {
            break;
        }
    }
    if out.is_empty() && terms.len() > 1 {
        let core_terms: Vec<&str> = terms
            .iter()
            .copied()
            .filter(|t| t.len() >= 3 && !matches!(*t, "footprint" | "package" | "smd" | "tht" | "metric" | "vertical" | "horizontal"))
            .collect();
        if !core_terms.is_empty() {
            for indexed in &all_indexed {
                if core_terms.iter().any(|t| indexed.lower_full.contains(t)) {
                    out.push(indexed.item.clone());
                    if out.len() >= limit {
                        break;
                    }
                }
            }
        }
    }
    Ok(out)
}

fn find_symbol_library_file(dir: &Path, lib_name: &str) -> Option<PathBuf> {
    let exact = dir.join(format!("{}.kicad_sym", lib_name));
    if exact.is_file() {
        return Some(exact);
    }
    for entry in WalkDir::new(dir).max_depth(2).into_iter().flatten() {
        let p = entry.path();
        if p.is_file()
            && p.file_stem().and_then(|s| s.to_str()).map(|s| s.eq_ignore_ascii_case(lib_name)).unwrap_or(false)
            && p.extension().and_then(|e| e.to_str()) == Some("kicad_sym")
        {
            return Some(p.to_path_buf());
        }
    }
    None
}

fn flatten_extended_symbol_for_embed(
    parent_node: &Value,
    child_node: &Value,
    lib_id: &str,
    parent_name: &str,
    sym_name: &str,
) -> String {
    let parent_items: Vec<Value> = parent_node
        .list_iter()
        .map(|it| it.cloned().collect())
        .unwrap_or_default();
    let child_items: Vec<Value> = child_node
        .list_iter()
        .map(|it| it.cloned().collect())
        .unwrap_or_default();

    let mut child_props: Vec<(String, Value)> = Vec::new();
    let mut child_flags: Vec<(String, Value)> = Vec::new();
    for ch in child_items.into_iter().skip(2) {
        match head_name(&ch) {
            Some("extends") => {}
            Some("property") => {
                if let Some(k) = arg_str(&ch, 1) {
                    child_props.push((k.to_string(), ch));
                }
            }
            Some(flag @ ("pin_numbers" | "pin_names" | "exclude_from_sim" | "in_bom" | "on_board" | "embedded_fonts")) => {
                child_flags.push((flag.to_string(), ch));
            }
            _ => {}
        }
    }

    let mut used_props = Vec::new();
    let mut out_items: Vec<Value> = Vec::new();
    let mut inserted_extra_props = false;
    let parent_sub_prefix = format!("{}_", parent_name);

    for (idx, mut item) in parent_items.into_iter().enumerate() {
        if idx == 1 {
            out_items.push(Value::string(lib_id));
            continue;
        }
        match head_name(&item) {
            Some("extends") => continue,
            Some("property") => {
                if let Some(k) = arg_str(&item, 1).map(|s| s.to_string()) {
                    if let Some((_, replacement)) = child_props.iter().find(|(ck, _)| ck == &k) {
                        item = replacement.clone();
                        used_props.push(k);
                    }
                }
                out_items.push(item);
            }
            Some(flag @ ("pin_numbers" | "pin_names" | "exclude_from_sim" | "in_bom" | "on_board" | "embedded_fonts")) => {
                if let Some((_, replacement)) = child_flags.iter().find(|(fk, _)| fk == flag) {
                    out_items.push(replacement.clone());
                } else {
                    out_items.push(item);
                }
            }
            Some("symbol") => {
                if !inserted_extra_props {
                    inserted_extra_props = true;
                    for (ck, cv) in &child_props {
                        if !used_props.contains(ck) {
                            out_items.push(cv.clone());
                        }
                    }
                }
                if let Some(sub_name) = arg_str(&item, 1).map(|s| s.to_string()) {
                    if let Some(rest) = sub_name.strip_prefix(&parent_sub_prefix) {
                        if let Some(mut sub_vec) = item.list_iter().map(|it| it.cloned().collect::<Vec<_>>()) {
                            if sub_vec.len() > 1 {
                                sub_vec[1] = Value::string(format!("{}_{}", sym_name, rest));
                                item = Value::list(sub_vec);
                            }
                        }
                    }
                }
                out_items.push(item);
            }
            _ => out_items.push(item),
        }
    }
    if !inserted_extra_props {
        for (ck, cv) in &child_props {
            if !used_props.contains(ck) {
                out_items.push(cv.clone());
            }
        }
    }
    Value::list(out_items).to_string()
}

fn rewrite_symbol_for_embed(sym_node: &Value, new_name: &str, new_extends: Option<&str>) -> String {
    let mut items: Vec<Value> = sym_node
        .list_iter()
        .map(|it| it.cloned().collect())
        .unwrap_or_default();
    if items.len() > 1 {
        items[1] = Value::string(new_name);
    }
    if let Some(ext_val) = new_extends {
        for child in &mut items {
            if head_name(child) == Some("extends") {
                if let Some(mut ext_vec) = child.list_iter().map(|it| it.cloned().collect::<Vec<_>>()) {
                    if ext_vec.len() > 1 {
                        ext_vec[1] = Value::string(ext_val);
                        *child = Value::list(ext_vec);
                    }
                }
            }
        }
    }
    Value::list(items).to_string()
}

pub fn find_extends(sym_node: &Value) -> Option<&str> {
    for child in list_items(sym_node)? {
        if head_name(child) == Some("extends") {
            return arg_str(child, 1);
        }
    }
    None
}

pub fn list_items(val: &Value) -> Option<Vec<&Value>> {
    val.list_iter().map(|it| it.collect())
}

pub fn head_name(val: &Value) -> Option<&str> {
    val.as_cons().and_then(|c| c.car().as_symbol())
}

pub fn nth_val(val: &Value, idx: usize) -> Option<&Value> {
    val.list_iter().and_then(|mut it| it.nth(idx))
}

pub fn arg_str(val: &Value, idx: usize) -> Option<&str> {
    nth_val(val, idx).and_then(|v| v.as_str())
}

pub fn extract_properties(node: &Value) -> BTreeMap<String, String> {
    let mut map = BTreeMap::new();
    let Some(items) = list_items(node) else {
        return map;
    };
    for child in items {
        if head_name(child) == Some("property") {
            if let (Some(k), Some(v)) = (arg_str(child, 1), arg_str(child, 2)) {
                map.insert(k.to_string(), v.to_string());
            }
        }
    }
    map
}

pub fn extract_pins(sym_node: &Value) -> Vec<SymbolPinDef> {
    extract_pins_with_units(sym_node)
        .into_iter()
        .map(|(_, p)| p)
        .collect()
}

pub fn extract_pins_with_units(sym_node: &Value) -> Vec<(u32, SymbolPinDef)> {
    let mut pins = Vec::new();
    collect_pins_recursive(sym_node, 0, &mut pins);
    pins
}

fn parse_subsymbol_unit(sym_node: &Value, fallback_unit: u32) -> u32 {
    let Some(name) = arg_str(sym_node, 1) else {
        return fallback_unit;
    };
    let mut parts = name.rsplit('_');
    let _style = parts.next();
    parts
        .next()
        .and_then(|s| s.parse::<u32>().ok())
        .unwrap_or(fallback_unit)
}

fn collect_pins_recursive(node: &Value, current_unit: u32, out: &mut Vec<(u32, SymbolPinDef)>) {
    let Some(items) = list_items(node) else {
        return;
    };
    for child in items {
        match head_name(child) {
            Some("pin") => {
                if let Some(pin) = parse_pin_node(child) {
                    out.push((current_unit, pin));
                }
            }
            Some("symbol") => {
                let u = parse_subsymbol_unit(child, current_unit);
                collect_pins_recursive(child, u, out);
            }
            _ => {}
        }
    }
}

fn parse_pin_node(pin_node: &Value) -> Option<SymbolPinDef> {
    let items = list_items(pin_node)?;
    let electrical_type = items
        .get(1)
        .and_then(|v| v.as_symbol())
        .unwrap_or("passive")
        .to_string();
    let mut rel_x = 0.0;
    let mut rel_y = 0.0;
    let mut angle = 0.0;
    let mut length = 2.54;
    let mut name = String::new();
    let mut number = String::new();

    for child in items {
        match head_name(child) {
            Some("at") => {
                rel_x = nth_val(child, 1).and_then(as_f64).unwrap_or(0.0);
                rel_y = nth_val(child, 2).and_then(as_f64).unwrap_or(0.0);
                angle = nth_val(child, 3).and_then(as_f64).unwrap_or(0.0);
            }
            Some("length") => {
                length = nth_val(child, 1).and_then(as_f64).unwrap_or(2.54);
            }
            Some("name") => {
                name = arg_str(child, 1).unwrap_or("").to_string();
            }
            Some("number") => {
                number = arg_str(child, 1).unwrap_or("").to_string();
            }
            _ => {}
        }
    }
    if number.is_empty() && name.is_empty() {
        return None;
    }
    Some(SymbolPinDef {
        number,
        name,
        electrical_type,
        rel_x,
        rel_y,
        angle,
        length,
    })
}

pub fn as_f64(v: &Value) -> Option<f64> {
    v.as_f64().or_else(|| v.as_i64().map(|n| n as f64))
}

pub fn new_uuid() -> String {
    Uuid::new_v4().to_string()
}

fn score_symbol(lib: &str, name: &str, desc: &str, q: &str) -> i32 {
    if q.is_empty() {
        return 0;
    }
    let nl = name.to_lowercase();
    let ll = lib.to_lowercase();
    let mut score = 0;
    if nl == q {
        score += 200;
    } else if nl.starts_with(q) {
        score += 100;
    } else if nl.contains(q) {
        score += 60;
    }
    if ll == "device" && nl.len() <= 4 {
        score += 30;
    }
    if desc.to_lowercase().contains(q) {
        score += 20;
    }
    score
}

fn category_lib_hint(cat: &str) -> &'static [&'static str] {
    match cat {
        "resistor" | "capacitor" | "inductor" | "diode" | "transistor" | "crystal" | "fet" => &["device"],
        "connector" => &["connector"],
        "regulator" | "power" => &["regulator", "power"],
        "mcu" | "ic" => &["mcu_", "rf_module", "interface", "logic", "analog"],
        "sensor" => &["sensor"],
        _ => &[],
    }
}

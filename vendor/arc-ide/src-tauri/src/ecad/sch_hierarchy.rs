//! KiCad 9 Multi-Sheet Hierarchical Schematic Planner & Parity Auditor.
//!
//! Creates clean top-left grid-aligned hierarchical `(sheet ...)` boxes on a root
//! `.kicad_sch`, initializes child `.kicad_sch` files with matching `(hierarchical_label ...)`
//! ports, maintains KiCad 9 `(sheet_instances (path "/..." (page "N")))`, and audits
//! parent-sheet pin <-> child hierarchical_label parity.

use super::sch_ast::{
    append_schematic_nodes, create_schematic_with_uuid, escape_str, fmt_f, label_sexpr,
    snap_127, wire_sexpr, write_ast,
};
use super::sym_lib::{arg_str, head_name, list_items, new_uuid};
use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;
use std::fs;
use std::path::Path;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HierarchicalPortSpec {
    pub name: String,
    #[serde(default = "default_port_dir")]
    pub direction: String,
    #[serde(default)]
    pub side: Option<String>,
}

fn default_port_dir() -> String {
    "bidirectional".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HierarchicalSheetSpec {
    pub name: String,
    #[serde(default)]
    pub filename: String,
    #[serde(default)]
    pub row: Option<u8>,
    #[serde(default)]
    pub ports: Vec<HierarchicalPortSpec>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PlannedHierarchicalSheet {
    pub name: String,
    pub filename: String,
    pub child_path: String,
    pub sheet_uuid: String,
    pub page: usize,
    pub bounds_mm: [f64; 4],
    pub ports: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HierarchicalPlanResult {
    pub ok: bool,
    pub root_file: String,
    pub paper: String,
    pub sheets: Vec<PlannedHierarchicalSheet>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HierarchicalParityIssue {
    pub sheet_name: String,
    pub child_file: String,
    pub issue: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HierarchicalParityReport {
    pub ok: bool,
    pub sheet_count: usize,
    pub issues: Vec<HierarchicalParityIssue>,
}

fn normalize_dir(dir: &str) -> &'static str {
    match dir.trim().to_lowercase().as_str() {
        "input" | "in" => "input",
        "output" | "out" => "output",
        "tri_state" | "tristate" => "tri_state",
        "passive" => "passive",
        _ => "bidirectional",
    }
}

fn port_side(p: &HierarchicalPortSpec) -> &'static str {
    if let Some(s) = &p.side {
        if s.trim().eq_ignore_ascii_case("left") {
            return "left";
        }
        if s.trim().eq_ignore_ascii_case("right") {
            return "right";
        }
    }
    match normalize_dir(&p.direction) {
        "input" => "left",
        _ => "right",
    }
}

fn sanitize_filename(name: &str, raw_filename: &str) -> String {
    let trimmed = raw_filename.trim();
    if trimmed.is_empty() {
        let slug: String = name
            .to_lowercase()
            .chars()
            .map(|c| if c.is_ascii_alphanumeric() { c } else { '_' })
            .collect();
        format!("{}.kicad_sch", slug.trim_matches('_'))
    } else if trimmed.ends_with(".kicad_sch") {
        trimmed.to_string()
    } else {
        format!("{}.kicad_sch", trimmed)
    }
}

fn sheet_sexpr(
    uuid: &str,
    name: &str,
    filename: &str,
    x: f64,
    y: f64,
    w: f64,
    h: f64,
    ports: &[HierarchicalPortSpec],
) -> (String, Vec<String>) {
    let mut left_ports: Vec<&HierarchicalPortSpec> = Vec::new();
    let mut right_ports: Vec<&HierarchicalPortSpec> = Vec::new();
    for p in ports {
        if port_side(p) == "left" {
            left_ports.push(p);
        } else {
            right_ports.push(p);
        }
    }

    let mut pins_str = String::new();
    let mut external_nodes: Vec<String> = Vec::new();

    for (idx, p) in left_ports.iter().enumerate() {
        let py = snap_127(y + 5.08 + idx as f64 * 5.08);
        let dir = normalize_dir(&p.direction);
        pins_str.push_str(&format!(
            "\n    (pin \"{}\" {} (at {} {} 180) (effects (font (size 1.27 1.27)) (justify left)) (uuid \"{}\"))",
            escape_str(&p.name), dir, fmt_f(x), fmt_f(py), new_uuid()
        ));
        let ex = snap_127(x - 5.08);
        external_nodes.push(wire_sexpr(x, py, ex, py));
        external_nodes.push(label_sexpr("global", &p.name, ex, py, 180.0));
    }

    for (idx, p) in right_ports.iter().enumerate() {
        let py = snap_127(y + 5.08 + idx as f64 * 5.08);
        let dir = normalize_dir(&p.direction);
        let rx = snap_127(x + w);
        pins_str.push_str(&format!(
            "\n    (pin \"{}\" {} (at {} {} 0) (effects (font (size 1.27 1.27)) (justify right)) (uuid \"{}\"))",
            escape_str(&p.name), dir, fmt_f(rx), fmt_f(py), new_uuid()
        ));
        let ex = snap_127(rx + 5.08);
        external_nodes.push(wire_sexpr(rx, py, ex, py));
        external_nodes.push(label_sexpr("global", &p.name, ex, py, 0.0));
    }

    let sheet_node = format!(
        "  (sheet (at {} {}) (size {} {}) (exclude_from_sim no) (in_bom yes) (on_board yes) (dnp no)\n\
         \x20   (stroke (width 0.254) (type solid) (color 37 99 235 1))\n\
         \x20   (fill (color 239 246 255 0.35))\n\
         \x20   (uuid \"{}\")\n\
         \x20   (property \"Sheetname\" \"{}\" (at {} {} 0) (effects (font (size 1.524 1.524) (bold yes)) (justify left bottom)))\n\
         \x20   (property \"Sheetfile\" \"{}\" (at {} {} 0) (effects (font (size 1.143 1.143)) (justify left top))){}\n\
         \x20 )",
        fmt_f(x), fmt_f(y), fmt_f(w), fmt_f(h), uuid,
        escape_str(name), fmt_f(x), fmt_f(snap_127(y - 1.27)),
        escape_str(filename), fmt_f(x), fmt_f(snap_127(y + h + 1.27)),
        pins_str
    );

    (sheet_node, external_nodes)
}

fn update_root_sheet_instances(root_sch_path: &Path, sheet_entries: &[(String, usize)]) -> Result<(), String> {
    let content = fs::read_to_string(root_sch_path)
        .map_err(|e| format!("Failed reading {}: {}", root_sch_path.display(), e))?;
    let ast = lexpr::from_str(&content)
        .map_err(|e| format!("Failed parsing {}: {}", root_sch_path.display(), e))?;
    let mut top_items: Vec<lexpr::Value> = ast.list_iter().ok_or("Invalid root schematic S-expression")?.cloned().collect();

    let mut path_nodes = vec!["(path \"/\" (page \"1\"))".to_string()];
    for (uuid, page) in sheet_entries {
        path_nodes.push(format!("(path \"/{}\" (page \"{}\"))", uuid, page));
    }
    let si_str = format!("(sheet_instances\n    {}\n  )", path_nodes.join("\n    "));
    let si_val = lexpr::from_str(&si_str).map_err(|e| format!("Failed building sheet_instances: {}", e))?;

    if let Some(pos) = top_items.iter().position(|it| head_name(it) == Some("sheet_instances")) {
        top_items[pos] = si_val;
    } else {
        top_items.push(si_val);
    }

    write_ast(root_sch_path, &top_items)
}

pub fn plan_hierarchical_sheets(
    root_sch_path: &Path,
    paper: Option<&str>,
    title: Option<&str>,
    sheets: &[HierarchicalSheetSpec],
) -> Result<HierarchicalPlanResult, String> {
    if sheets.is_empty() {
        return Err("sheets array must contain at least one hierarchical sheet".to_string());
    }
    let paper_name = paper.unwrap_or("A3").trim();
    let paper_eff = if paper_name.is_empty() { "A3" } else { paper_name };

    if !root_sch_path.exists() {
        create_schematic_with_uuid(root_sch_path, paper_eff, false)?;
    }

    let root_dir = root_sch_path
        .parent()
        .ok_or("Root schematic path has no parent directory")?;

    let mut nodes_to_append: Vec<String> = Vec::new();
    let mut planned: Vec<PlannedHierarchicalSheet> = Vec::new();
    let mut instance_entries: Vec<(String, usize)> = Vec::new();

    if let Some(t) = title {
        let content = fs::read_to_string(root_sch_path).map_err(|e| e.to_string())?;
        let ast = lexpr::from_str(&content).map_err(|e| e.to_string())?;
        let mut top_items: Vec<lexpr::Value> = ast.list_iter().ok_or("Invalid root schematic S-expression")?.cloned().collect();
        if let Ok(tb) = lexpr::from_str(&format!("(title_block (title \"{}\") (rev \"A\"))", escape_str(t))) {
            if let Some(pos) = top_items.iter().position(|it| head_name(it) == Some("title_block")) {
                top_items[pos] = tb;
            } else {
                top_items.insert(4.min(top_items.len()), tb);
            }
            write_ast(root_sch_path, &top_items)?;
        }
    }

    let max_cols: usize = if paper_eff.eq_ignore_ascii_case("A4") { 2 } else { 3 };
    let box_w = 60.96;
    let col_pitch = 101.6;
    let start_x = 30.48;
    let start_y = 25.4;
    let row_pitch = 71.12;

    for (idx, s) in sheets.iter().enumerate() {
        let col = idx % max_cols;
        let row = s.row.map(|r| r.saturating_sub(1) as usize).unwrap_or(idx / max_cols);
        let x = snap_127(start_x + col as f64 * col_pitch);
        let y = snap_127(start_y + row as f64 * row_pitch);

        let left_cnt = s.ports.iter().filter(|p| port_side(p) == "left").count();
        let right_cnt = s.ports.len().saturating_sub(left_cnt);
        let max_side = left_cnt.max(right_cnt).max(3);
        let box_h = snap_127(((max_side as f64 + 1.0) * 5.08).max(30.48));

        let sheet_uuid = new_uuid();
        let filename = sanitize_filename(&s.name, &s.filename);
        let child_path = root_dir.join(&filename);
        let page_num = idx + 2;

        let (s_node, ext_nodes) = sheet_sexpr(&sheet_uuid, &s.name, &filename, x, y, box_w, box_h, &s.ports);
        nodes_to_append.push(s_node);
        nodes_to_append.extend(ext_nodes);

        if !child_path.exists() {
            create_schematic_with_uuid(&child_path, paper_eff, false)?;
            if !s.ports.is_empty() {
                let mut child_port_nodes: Vec<String> = Vec::new();
                for (pidx, p) in s.ports.iter().enumerate() {
                    let is_left = port_side(p) == "left";
                    let px = if is_left { 20.32 } else { 386.08 };
                    let py = snap_127(25.4 + pidx as f64 * 5.08);
                    let shape = normalize_dir(&p.direction);
                    let ang = if is_left { 180.0 } else { 0.0 };
                    let just = if is_left { "right" } else { "left" };
                    child_port_nodes.push(format!(
                        "  (hierarchical_label \"{}\" (shape {}) (at {} {} {}) (fields_autoplaced yes) (effects (font (size 1.27 1.27)) (justify {})) (uuid \"{}\"))",
                        escape_str(&p.name), shape, fmt_f(px), fmt_f(py), fmt_f(ang), just, new_uuid()
                    ));
                }
                append_schematic_nodes(&child_path, &child_port_nodes)?;
            }
        }

        instance_entries.push((sheet_uuid.clone(), page_num));
        planned.push(PlannedHierarchicalSheet {
            name: s.name.clone(),
            filename,
            child_path: child_path.to_string_lossy().to_string(),
            sheet_uuid,
            page: page_num,
            bounds_mm: [x, y, snap_127(x + box_w), snap_127(y + box_h)],
            ports: s.ports.iter().map(|p| p.name.clone()).collect(),
        });
    }

    append_schematic_nodes(root_sch_path, &nodes_to_append)?;
    update_root_sheet_instances(root_sch_path, &instance_entries)?;

    Ok(HierarchicalPlanResult {
        ok: true,
        root_file: root_sch_path.to_string_lossy().to_string(),
        paper: paper_eff.to_string(),
        sheets: planned,
    })
}

pub fn audit_hierarchical_parity(root_sch_path: &Path) -> Result<HierarchicalParityReport, String> {
    let content = fs::read_to_string(root_sch_path)
        .map_err(|e| format!("Failed reading {}: {}", root_sch_path.display(), e))?;
    let ast = lexpr::from_str(&content)
        .map_err(|e| format!("Failed parsing {}: {}", root_sch_path.display(), e))?;
    let top_items = list_items(&ast).ok_or("Invalid root schematic S-expression")?;
    let root_dir = root_sch_path.parent().unwrap_or_else(|| Path::new("."));

    let mut sheet_count = 0usize;
    let mut issues: Vec<HierarchicalParityIssue> = Vec::new();

    for item in &top_items {
        if head_name(item) != Some("sheet") {
            continue;
        }
        sheet_count += 1;
        let parts = match list_items(item) {
            Some(v) => v,
            None => continue,
        };
        let mut sname = String::new();
        let mut sfile = String::new();
        let mut parent_pins: BTreeSet<String> = BTreeSet::new();

        for sub in &parts {
            match head_name(sub) {
                Some("property") => {
                    let k = arg_str(sub, 1).unwrap_or_default();
                    let v = arg_str(sub, 2).unwrap_or_default();
                    if k == "Sheetname" { sname = v.to_string(); }
                    if k == "Sheetfile" { sfile = v.to_string(); }
                }
                Some("pin") => {
                    if let Some(pn) = arg_str(sub, 1) {
                        parent_pins.insert(pn.to_string());
                    }
                }
                _ => {}
            }
        }

        let child_path = root_dir.join(&sfile);
        if !child_path.exists() {
            issues.push(HierarchicalParityIssue {
                sheet_name: sname.clone(),
                child_file: sfile.clone(),
                issue: format!("Referenced child sheet '{}' does not exist.", sfile),
            });
            continue;
        }

        if let Ok(child_txt) = fs::read_to_string(&child_path) {
            if let Ok(child_ast) = lexpr::from_str(&child_txt) {
                let mut child_labels: BTreeSet<String> = BTreeSet::new();
                if let Some(citems) = list_items(&child_ast) {
                    for ci in &citems {
                        if head_name(ci) == Some("hierarchical_label") {
                            if let Some(ln) = arg_str(ci, 1) {
                                child_labels.insert(ln.to_string());
                            }
                        }
                    }
                }
                for pin in &parent_pins {
                    if !child_labels.contains(pin) {
                        issues.push(HierarchicalParityIssue {
                            sheet_name: sname.clone(),
                            child_file: sfile.clone(),
                            issue: format!("Parent sheet pin '{}' missing matching (hierarchical_label \"{}\") in child.", pin, pin),
                        });
                    }
                }
                for lbl in &child_labels {
                    if !parent_pins.contains(lbl) {
                        issues.push(HierarchicalParityIssue {
                            sheet_name: sname.clone(),
                            child_file: sfile.clone(),
                            issue: format!("Child hierarchical_label '{}' has no matching (pin \"{}\") on parent sheet block.", lbl, lbl),
                        });
                    }
                }
            }
        }
    }

    Ok(HierarchicalParityReport {
        ok: issues.is_empty(),
        sheet_count,
        issues,
    })
}

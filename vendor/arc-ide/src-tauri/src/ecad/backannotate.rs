//! PCB -> Schematic Footprint Back-Annotation Engine.
//! Syncs footprint updates made in .kicad_pcb (ref -> lib:fp) back into sibling .kicad_sch
//! files (and sibling kicad.json if present) cleanly while preserving S-expression structure.

use crate::ecad::kicad_json::schema::{resolve_kicad_json_path, KicadJsonDoc};
use crate::ecad::sch_ast::write_ast;
use crate::ecad::sch_label_fields::get_prop_str;
use crate::ecad::sym_lib::{head_name, list_items};
use crate::pcb::model::PcbBoard;
use crate::pcb::sexpr::parse_sexpr;
use lexpr::Value;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BackannotateEntry {
    pub reference: String,
    pub old_footprint: String,
    pub new_footprint: String,
    pub file: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BackannotateReport {
    pub updated_count: usize,
    pub unchanged_count: usize,
    pub skipped_in_pcb_count: usize,
    pub updated_files: Vec<String>,
    pub changes: Vec<BackannotateEntry>,
}

fn collect_sch_files(pcb_path: &Path) -> Vec<PathBuf> {
    let Some(dir) = pcb_path.parent() else {
        return Vec::new();
    };
    let stem = pcb_path.file_stem().and_then(|s| s.to_str()).unwrap_or("");
    let mut files = Vec::new();
    let root_candidate = dir.join(format!("{}.kicad_sch", stem));
    if root_candidate.is_file() {
        files.push(root_candidate);
    }
    if let Ok(entries) = fs::read_dir(dir) {
        for ent in entries.flatten() {
            let p = ent.path();
            if p.extension().and_then(|s| s.to_str()) == Some("kicad_sch") && !files.contains(&p) {
                files.push(p);
            }
        }
    }
    files
}

fn update_footprint_prop_in_symbol(sym_node: &Value, new_fp: &str) -> Value {
    let Some(items) = list_items(sym_node) else {
        return sym_node.clone();
    };
    let mut updated = Vec::with_capacity(items.len());
    for item in items {
        if head_name(item) == Some("property") {
            if let Some(children) = list_items(item) {
                if children.get(1).and_then(|v| v.as_str()) == Some("Footprint") {
                    let mut nc: Vec<Value> = children.into_iter().cloned().collect();
                    if nc.len() >= 3 {
                        nc[2] = Value::string(new_fp);
                    }
                    updated.push(Value::list(nc));
                    continue;
                }
            }
        }
        updated.push(item.clone());
    }
    Value::list(updated)
}

pub fn backannotate_footprints_from_pcb(pcb_path: &Path, dry_run: bool) -> Result<BackannotateReport, String> {
    let raw_pcb = fs::read_to_string(pcb_path)
        .map_err(|e| format!("Failed reading {}: {}", pcb_path.display(), e))?;
    let ast = parse_sexpr(&raw_pcb).map_err(|e| e.to_string())?;
    let board = PcbBoard::from_ast(&ast)?;

    let mut pcb_fps: BTreeMap<String, String> = BTreeMap::new();
    for fp in &board.footprints {
        let r = fp.reference.trim().to_ascii_uppercase();
        if !r.is_empty() && !fp.library_link.trim().is_empty() {
            pcb_fps.insert(r, fp.library_link.trim().to_string());
        }
    }

    let sch_files = collect_sch_files(pcb_path);
    if sch_files.is_empty() {
        return Err("No sibling .kicad_sch files found for back-annotation.".to_string());
    }

    let mut changes = Vec::new();
    let mut unchanged = 0usize;
    let mut matched_refs = BTreeSet::new();
    let mut updated_files = Vec::new();

    for sch in &sch_files {
        let raw_sch = match fs::read_to_string(sch) {
            Ok(s) => s,
            Err(_) => continue,
        };
        let parsed = match lexpr::from_str(&raw_sch) {
            Ok(v) => v,
            Err(_) => continue,
        };
        let mut top_items: Vec<Value> = match parsed.list_iter() {
            Some(it) => it.cloned().collect(),
            None => continue,
        };
        let mut file_dirty = false;
        for item in top_items.iter_mut() {
            if head_name(item) == Some("symbol") {
                if let Some(ref_des) = get_prop_str(item, "Reference") {
                    let ru = ref_des.trim().to_ascii_uppercase();
                    if let Some(new_fp) = pcb_fps.get(&ru) {
                        matched_refs.insert(ru);
                        let old_fp = get_prop_str(item, "Footprint").unwrap_or_default();
                        if old_fp.trim() != new_fp.as_str() {
                            changes.push(BackannotateEntry {
                                reference: ref_des,
                                old_footprint: old_fp,
                                new_footprint: new_fp.clone(),
                                file: sch.to_string_lossy().to_string(),
                            });
                            *item = update_footprint_prop_in_symbol(item, new_fp);
                            file_dirty = true;
                        } else {
                            unchanged += 1;
                        }
                    }
                }
            }
        }
        if file_dirty && !dry_run {
            write_ast(sch, &top_items)?;
            updated_files.push(sch.to_string_lossy().to_string());
        }
    }

    let json_path = resolve_kicad_json_path(pcb_path);
    if json_path.is_file() && !dry_run && !changes.is_empty() {
        if let Ok(raw_j) = fs::read_to_string(&json_path) {
            if let Ok(mut doc) = serde_json::from_str::<KicadJsonDoc>(&raw_j) {
                let mut touched = false;
                for blk in doc.blocks.iter_mut().chain(doc.sheets.iter_mut().flat_map(|s| s.blocks.iter_mut())) {
                    for c in blk.components.iter_mut() {
                        if let Some(new_fp) = pcb_fps.get(&c.reference.trim().to_ascii_uppercase()) {
                            if c.fp.as_deref() != Some(new_fp.as_str()) {
                                c.fp = Some(new_fp.clone());
                                touched = true;
                            }
                        }
                    }
                }
                if touched {
                    if let Ok(pretty) = serde_json::to_string_pretty(&doc) {
                        let _ = fs::write(&json_path, format!("{}\n", pretty));
                        updated_files.push(json_path.to_string_lossy().to_string());
                    }
                }
            }
        }
    }

    let skipped_in_pcb = pcb_fps.keys().filter(|k| !matched_refs.contains(*k)).count();
    Ok(BackannotateReport {
        updated_count: changes.len(),
        unchanged_count: unchanged,
        skipped_in_pcb_count: skipped_in_pcb,
        updated_files,
        changes,
    })
}

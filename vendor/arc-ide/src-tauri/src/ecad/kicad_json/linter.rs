//! Pre-compile linter entry point for `kicad.json` (`LINT_KJ_001`, `LINT_KJ_002`, `LINT_KJ_006`).
//! Delegates block, component, disk symbol, pin, footprint, and power-flag rules to `linter_rules`.

use super::linter_rules::lint_block_list;
use super::schema::KicadJsonDoc;
use crate::ecad::sym_lib::SymbolDetail;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::path::Path;
use std::time::Instant;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ValidPinHint {
    pub num: String,
    pub name: String,
    #[serde(rename = "type")]
    pub electrical_type: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct KicadJsonLintIssue {
    pub rule_id: String,
    /// `"error"` or `"warning"`
    pub severity: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub location: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub component: Option<String>,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub remediation: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub valid_pins: Vec<ValidPinHint>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub suggestions: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct KicadJsonLintReport {
    /// `"LINT_OK"` or `"LINT_REJECTED"`
    pub status: String,
    pub ok: bool,
    pub file: String,
    pub error_count: usize,
    pub warning_count: usize,
    pub elapsed_ms: u64,
    pub component_count: usize,
    pub block_count: usize,
    pub sheet_count: usize,
    pub issues: Vec<KicadJsonLintIssue>,
}

pub(super) fn push_err(
    issues: &mut Vec<KicadJsonLintIssue>,
    rule_id: &str,
    location: Option<String>,
    component: Option<String>,
    message: String,
    remediation: Option<String>,
) {
    issues.push(KicadJsonLintIssue {
        rule_id: rule_id.to_string(),
        severity: "error".to_string(),
        location,
        component,
        message,
        remediation,
        valid_pins: Vec::new(),
        suggestions: Vec::new(),
    });
}

pub(super) fn push_warn(
    issues: &mut Vec<KicadJsonLintIssue>,
    rule_id: &str,
    location: Option<String>,
    component: Option<String>,
    message: String,
    remediation: Option<String>,
    suggestions: Vec<String>,
) {
    issues.push(KicadJsonLintIssue {
        rule_id: rule_id.to_string(),
        severity: "warning".to_string(),
        location,
        component,
        message,
        remediation,
        valid_pins: Vec::new(),
        suggestions,
    });
}

/// Runs all `LINT_KJ_001`..`LINT_KJ_008` checks on raw `kicad.json` text.
/// Returns `(report, Some(parsed_doc))` when JSON parsed cleanly.
pub fn lint_kicad_json(
    file_label: &str,
    raw_json: &str,
    symbols_dir: Option<&Path>,
    footprints_dir: Option<&Path>,
) -> (KicadJsonLintReport, Option<KicadJsonDoc>) {
    let started = Instant::now();
    let mut issues: Vec<KicadJsonLintIssue> = Vec::new();

    // LINT_KJ_001: Strict JSON syntax check
    let raw_val: serde_json::Value = match serde_json::from_str(raw_json) {
        Ok(v) => v,
        Err(err) => {
            push_err(
                &mut issues,
                "LINT_KJ_001",
                Some(format!("line {}, col {}", err.line(), err.column())),
                None,
                format!("JSON syntax error: {}", err),
                Some("Fix JSON braces, quotes, or trailing commas with edit_file.".to_string()),
            );
            return (finalize_report(file_label, issues, 0, 0, 0, started), None);
        }
    };

    // LINT_KJ_002: Schema deserialization
    let doc: KicadJsonDoc = match serde_json::from_value(raw_val) {
        Ok(d) => d,
        Err(err) => {
            push_err(
                &mut issues,
                "LINT_KJ_002",
                None,
                None,
                format!("Schema mismatch for arc-kicad-v2: {}", err),
                Some("Ensure required fields: project, blocks[] or sheets[], and component ref/lib/pins.".to_string()),
            );
            return (finalize_report(file_label, issues, 0, 0, 0, started), None);
        }
    };

    if doc.project.trim().is_empty() {
        push_err(
            &mut issues,
            "LINT_KJ_002",
            Some("project".to_string()),
            None,
            "Root field 'project' must be a non-empty string.".to_string(),
            Some("Set \"project\": \"<ProjectName>\" at root of kicad.json.".to_string()),
        );
    }

    if let Some(ref paper) = doc.paper {
        let p = paper.trim().to_ascii_uppercase();
        if !matches!(p.as_str(), "A4" | "A3" | "A2" | "A1" | "A0" | "USLETTER" | "USLEGAL") {
            push_warn(
                &mut issues,
                "LINT_KJ_002",
                Some("paper".to_string()),
                None,
                format!("Unusual paper size '{}'; expected A4, A3, A2, A1, or A0.", paper),
                Some("Use \"A3\" (default) or \"A4\".".to_string()),
                Vec::new(),
            );
        }
    }

    let mut seen_refs: HashMap<String, String> = HashMap::new();
    let mut seen_uuids: HashMap<String, String> = HashMap::new();
    let mut sym_cache: HashMap<String, Result<SymbolDetail, String>> = HashMap::new();
    let mut fp_exists_cache: HashMap<String, bool> = HashMap::new();

    lint_block_list(
        "root",
        &doc.blocks,
        symbols_dir,
        footprints_dir,
        &mut seen_refs,
        &mut seen_uuids,
        &mut sym_cache,
        &mut fp_exists_cache,
        &mut issues,
    );

    // Multi-sheet validation + LINT_KJ_006 port-to-net & inter-sheet parity
    let mut seen_sheet_ids: BTreeSet<String> = BTreeSet::new();
    let mut sheet_ports_map: BTreeMap<String, BTreeSet<String>> = BTreeMap::new();

    for (si, sheet) in doc.sheets.iter().enumerate() {
        let s_loc = format!("sheets[{}]({})", si, sheet.sheet_id);
        if sheet.sheet_id.trim().is_empty() {
            push_err(
                &mut issues,
                "LINT_KJ_002",
                Some(s_loc.clone()),
                None,
                "Sheet 'sheet_id' must be non-empty.".to_string(),
                Some("Assign a snake_case sheet_id (e.g. \"power_subsystem\").".to_string()),
            );
        } else if !seen_sheet_ids.insert(sheet.sheet_id.clone()) {
            push_err(
                &mut issues,
                "LINT_KJ_006",
                Some(s_loc.clone()),
                None,
                format!("Duplicate sheet_id '{}'.", sheet.sheet_id),
                Some("Give each sheet in sheets[] a unique sheet_id.".to_string()),
            );
        }
        if !sheet.filename.trim().ends_with(".kicad_sch") {
            push_err(
                &mut issues,
                "LINT_KJ_002",
                Some(s_loc.clone()),
                None,
                format!("Sheet '{}' filename '{}' must end with '.kicad_sch'.", sheet.sheet_id, sheet.filename),
                Some(format!("Set \"filename\": \"{}.kicad_sch\".", sheet.sheet_id)),
            );
        }

        lint_block_list(
            &s_loc,
            &sheet.blocks,
            symbols_dir,
            footprints_dir,
            &mut seen_refs,
            &mut seen_uuids,
            &mut sym_cache,
            &mut fp_exists_cache,
            &mut issues,
        );

        let mut sheet_nets: BTreeSet<String> = BTreeSet::new();
        for blk in &sheet.blocks {
            for h in &blk.hierarchical_nets {
                sheet_nets.insert(h.trim().to_string());
            }
            for c in &blk.components {
                for net in c.pins.values() {
                    let n = net.trim();
                    if !n.is_empty() && !n.eq_ignore_ascii_case("NC") {
                        sheet_nets.insert(n.to_string());
                    }
                }
            }
        }

        let mut declared_ports: BTreeSet<String> = BTreeSet::new();
        for port in &sheet.ports {
            let pname = port.name.trim().to_string();
            if pname.is_empty() {
                continue;
            }
            declared_ports.insert(pname.clone());
            if !sheet.blocks.is_empty() && !sheet_nets.contains(&pname) {
                push_err(
                    &mut issues,
                    "LINT_KJ_006",
                    Some(s_loc.clone()),
                    None,
                    format!(
                        "Sheet '{}' declares port '{}' but no pin or hierarchical_net in its blocks references '{}'.",
                        sheet.sheet_id, pname, pname
                    ),
                    Some(format!(
                        "Connect a component pin in '{}' to '{}' or remove unused port '{}'.",
                        sheet.sheet_id, pname, pname
                    )),
                );
            }
        }
        sheet_ports_map.insert(sheet.sheet_id.clone(), declared_ports);
    }

    for (ci, conn) in doc.inter_sheet_connections.iter().enumerate() {
        for (side_label, endpoint) in [("from", &conn.from), ("to", &conn.to)] {
            let Some((sid, pname)) = endpoint.trim().split_once('.') else {
                push_err(
                    &mut issues,
                    "LINT_KJ_006",
                    Some(format!("inter_sheet_connections[{}].{}", ci, side_label)),
                    None,
                    format!("Invalid inter-sheet endpoint '{}'; expected 'sheet_id.port_name'.", endpoint),
                    Some("Format endpoints as '<sheet_id>.<port_name>'.".to_string()),
                );
                continue;
            };
            match sheet_ports_map.get(sid) {
                None => push_err(
                    &mut issues,
                    "LINT_KJ_006",
                    Some(format!("inter_sheet_connections[{}].{}", ci, side_label)),
                    None,
                    format!("Unknown sheet_id '{}' in inter-sheet connection '{}'.", sid, endpoint),
                    Some("Ensure sheet_id matches an entry in sheets[].".to_string()),
                ),
                Some(ports) if !ports.contains(pname) => push_err(
                    &mut issues,
                    "LINT_KJ_006",
                    Some(format!("inter_sheet_connections[{}].{}", ci, side_label)),
                    None,
                    format!("Sheet '{}' does not declare port '{}' referenced in inter_sheet_connections.", sid, pname),
                    Some(format!("Add {{ \"name\": \"{}\", \"type\": \"bidirectional\" }} to sheets['{}'].ports.", pname, sid)),
                ),
                _ => {}
            }
        }
    }

    let comp_count = doc.total_component_count();
    let block_count = doc.blocks.len() + doc.sheets.iter().map(|s| s.blocks.len()).sum::<usize>();
    let sheet_count = if doc.sheets.is_empty() { 1 } else { doc.sheets.len() };
    super::linter_erc::run_schematic_erc_matrix(&doc, &sym_cache, &mut issues);
    (
        finalize_report(file_label, issues, comp_count, block_count, sheet_count, started),
        Some(doc),
    )
}

fn finalize_report(
    file_label: &str,
    issues: Vec<KicadJsonLintIssue>,
    component_count: usize,
    block_count: usize,
    sheet_count: usize,
    started: Instant,
) -> KicadJsonLintReport {
    let error_count = issues.iter().filter(|i| i.severity == "error").count();
    let warning_count = issues.iter().filter(|i| i.severity == "warning").count();
    let elapsed_ms = started.elapsed().as_millis() as u64;
    KicadJsonLintReport {
        status: if error_count == 0 {
            "LINT_OK".to_string()
        } else {
            "LINT_REJECTED".to_string()
        },
        ok: error_count == 0,
        file: file_label.to_string(),
        error_count,
        warning_count,
        elapsed_ms,
        component_count,
        block_count,
        sheet_count,
        issues,
    }
}

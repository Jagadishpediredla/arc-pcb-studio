//! Official KiCad ERC (`sch erc`) & DRC (`pcb drc`) JSON runner and normalizer.

use super::cache::project_cache_dir;
use super::cli::run_kicad_cli;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::fs;
use std::path::Path;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EcadViolationItem {
    pub description: String,
    pub pos_x: Option<f64>,
    pub pos_y: Option<f64>,
    pub uuid: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EcadViolation {
    pub severity: String,
    pub rule_type: String,
    pub description: String,
    pub excluded: bool,
    pub items: Vec<EcadViolationItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EcadValidationReport {
    pub kind: String, // "erc" | "drc"
    pub target_path: String,
    pub passed: bool,
    pub error_count: usize,
    pub warning_count: usize,
    pub exclusion_count: usize,
    pub violations: Vec<EcadViolation>,
    pub raw_report_path: String,
}

pub async fn run_erc(
    cli_path: &str,
    project_root: &Path,
    sch_path: &Path,
) -> Result<EcadValidationReport, String> {
    let cache_dir = project_cache_dir(project_root)?;
    let out_json = cache_dir.join(format!("erc_{}.json", uuid::Uuid::new_v4()));
    let out_str = out_json.to_string_lossy().to_string();
    let sch_str = sch_path.to_string_lossy().to_string();

    let res = run_kicad_cli(
        cli_path,
        &[
            "sch",
            "erc",
            "--output",
            &out_str,
            "--format",
            "json",
            "--units",
            "mm",
            "--severity-all",
            &sch_str,
        ],
        sch_path.parent(),
        60,
    )
    .await?;

    if !out_json.is_file() || (res.exit_code != 0 && res.exit_code != 5) {
        return Err(format!("kicad-cli sch erc failed ({}): {}", res.exit_code, res.stderr));
    }
    let raw = fs::read_to_string(&out_json).map_err(|e| format!("Failed reading ERC JSON: {}", e))?;
    parse_kicad_report("erc", &sch_str, &out_str, &raw)
}

pub async fn run_drc(
    cli_path: &str,
    project_root: &Path,
    pcb_path: &Path,
    schematic_parity: bool,
) -> Result<EcadValidationReport, String> {
    let cache_dir = project_cache_dir(project_root)?;
    let out_json = cache_dir.join(format!("drc_{}.json", uuid::Uuid::new_v4()));
    let out_str = out_json.to_string_lossy().to_string();
    let pcb_str = pcb_path.to_string_lossy().to_string();

    let mut args = vec![
        "pcb".to_string(),
        "drc".to_string(),
        "--output".to_string(),
        out_str.clone(),
        "--format".to_string(),
        "json".to_string(),
        "--units".to_string(),
        "mm".to_string(),
        "--severity-all".to_string(),
    ];
    if schematic_parity {
        args.push("--schematic-parity".to_string());
    }
    args.push(pcb_str.clone());

    let res = super::cli::run_kicad_cli_owned(cli_path, &args, pcb_path.parent(), 90).await?;
    if !out_json.is_file() || (res.exit_code != 0 && res.exit_code != 5) {
        return Err(format!("kicad-cli pcb drc failed ({}): {}", res.exit_code, res.stderr));
    }
    let raw = fs::read_to_string(&out_json).map_err(|e| format!("Failed reading DRC JSON: {}", e))?;
    parse_kicad_report("drc", &pcb_str, &out_str, &raw)
}

/// Normalizes KiCad ERC (`sheets[].violations[]`) and DRC (`violations[]` + `unconnected_items[]` + `schematic_parity[]`) JSON.
pub fn parse_kicad_report(
    kind: &str,
    target_path: &str,
    raw_report_path: &str,
    raw_json: &str,
) -> Result<EcadValidationReport, String> {
    let val: Value = serde_json::from_str(raw_json)
        .map_err(|e| format!("Invalid KiCad {} JSON report: {}", kind, e))?;
    let valid_shape = match kind {
        "erc" => val.get("sheets").and_then(Value::as_array).is_some_and(|sheets| {
            !sheets.is_empty() && sheets.iter().all(|sheet| sheet.get("violations").is_some_and(Value::is_array))
        }),
        "drc" => ["violations", "unconnected_items", "schematic_parity"]
            .iter().all(|key| val.get(*key).and_then(Value::as_array).is_some()),
        _ => false,
    };
    if !valid_shape { return Err(format!("Incomplete KiCad {kind} report; validation was not established")); }

    let mut violations = Vec::new();
    let mut push_group = |arr: Option<&Vec<Value>>| {
        if let Some(items) = arr {
            for v in items {
                // Missing/unknown severity must never turn a violation into a pass.
                let severity = match v.get("severity").and_then(Value::as_str) {
                    Some("warning") => "warning",
                    _ => "error",
                }.to_string();
                let rule_type = v.get("type").and_then(|s| s.as_str()).unwrap_or(kind).to_string();
                let description = v.get("description").and_then(|s| s.as_str()).unwrap_or("").to_string();
                let excluded = v.get("excluded").and_then(|b| b.as_bool()).unwrap_or(false);
                let mut sub_items = Vec::new();
                if let Some(arr_items) = v.get("items").and_then(|i| i.as_array()) {
                    for it in arr_items {
                        let pos = it.get("pos");
                        sub_items.push(EcadViolationItem {
                            description: it.get("description").and_then(|s| s.as_str()).unwrap_or("").to_string(),
                            pos_x: pos.and_then(|p| p.get("x")).and_then(|x| x.as_f64()),
                            pos_y: pos.and_then(|p| p.get("y")).and_then(|y| y.as_f64()),
                            uuid: it.get("uuid").and_then(|u| u.as_str()).map(|s| s.to_string()),
                        });
                    }
                }
                violations.push(EcadViolation {
                    severity,
                    rule_type,
                    description,
                    excluded,
                    items: sub_items,
                });
            }
        }
    };

    if let Some(sheets) = val.get("sheets").and_then(|s| s.as_array()) {
        for sheet in sheets {
            push_group(sheet.get("violations").and_then(|v| v.as_array()));
        }
    }
    push_group(val.get("violations").and_then(|v| v.as_array()));
    push_group(val.get("unconnected_items").and_then(|v| v.as_array()));
    push_group(val.get("schematic_parity").and_then(|v| v.as_array()));

    let exclusion_count = violations.iter().filter(|v| v.excluded).count();
    let error_count = violations.iter().filter(|v| !v.excluded && v.severity == "error").count();
    let warning_count = violations.iter().filter(|v| !v.excluded && v.severity == "warning").count();

    Ok(EcadValidationReport {
        kind: kind.to_string(),
        target_path: target_path.to_string(),
        passed: error_count == 0,
        error_count,
        warning_count,
        exclusion_count,
        violations,
        raw_report_path: raw_report_path.to_string(),
    })
}

/// Compact, deduplicated validation serializer for token-efficient agent responses.
/// Preserves all active errors while grouping repeated warning rules by `(rule_type, description)`.
pub fn compact_validation_json(report: &EcadValidationReport, level: &str) -> Value {
    if level == "full" {
        return serde_json::to_value(report).unwrap_or_else(|_| serde_json::json!({}));
    }

    let file_name = Path::new(&report.target_path)
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or(&report.target_path)
        .to_string();

    if level == "summary" {
        return serde_json::json!({
            "kind": report.kind,
            "target": file_name,
            "passed": report.passed,
            "errors": report.error_count,
            "warnings": report.warning_count,
            "exclusions": report.exclusion_count
        });
    }

    let mut errors = Vec::new();
    let mut warn_groups: std::collections::BTreeMap<(String, String), (usize, Vec<String>)> =
        std::collections::BTreeMap::new();

    for v in report.violations.iter().filter(|v| !v.excluded) {
        if v.severity == "error" {
            let locs: Vec<String> = v
                .items
                .iter()
                .take(4)
                .map(|it| match (it.pos_x, it.pos_y) {
                    (Some(x), Some(y)) => format!("{}@[{:.1},{:.1}]", it.description, x, y),
                    _ => it.description.clone(),
                })
                .collect();
            errors.push(serde_json::json!({
                "rule": v.rule_type,
                "desc": v.description,
                "items": locs
            }));
        } else {
            let key = (v.rule_type.clone(), v.description.clone());
            let entry = warn_groups.entry(key).or_insert((0, Vec::new()));
            entry.0 += 1;
            if entry.1.len() < 3 {
                if let Some(first) = v.items.first() {
                    let s = match (first.pos_x, first.pos_y) {
                        (Some(x), Some(y)) => format!("{}@[{:.1},{:.1}]", first.description, x, y),
                        _ => first.description.clone(),
                    };
                    if !s.is_empty() && !entry.1.contains(&s) {
                        entry.1.push(s);
                    }
                }
            }
        }
    }

    let warning_summary: Vec<Value> = warn_groups
        .into_iter()
        .map(|((rule, desc), (count, samples))| {
            serde_json::json!({
                "rule": rule,
                "desc": desc,
                "count": count,
                "samples": samples
            })
        })
        .collect();

    serde_json::json!({
        "kind": report.kind,
        "target": file_name,
        "passed": report.passed,
        "errors": report.error_count,
        "warnings": report.warning_count,
        "exclusions": report.exclusion_count,
        "error_details": errors,
        "warning_groups": warning_summary
    })
}

pub fn merge_custom_violations(report: &mut EcadValidationReport, extra: Vec<EcadViolation>) {
    for v in extra {
        let dup = report.violations.iter().any(|e| e.rule_type == v.rule_type && e.description == v.description);
        if !dup {
            if !v.excluded {
                if v.severity == "error" { report.error_count += 1; }
                else if v.severity == "warning" { report.warning_count += 1; }
            }
            report.violations.push(v);
        }
    }
    report.passed = report.error_count == 0;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn incomplete_or_unknown_reports_cannot_pass() {
        for raw in ["{}", "null", r#"{"violations":[]}"#] {
            assert!(parse_kicad_report("drc", "board", "report", raw).is_err());
        }
        for raw in [r#"{"sheets":[]}"#, r#"{"sheets":[{}]}"#] {
            assert!(parse_kicad_report("erc", "schematic", "report", raw).is_err());
        }
        let raw = r#"{"violations":[],"unconnected_items":[{"description":"open net"}],"schematic_parity":[]}"#;
        let report = parse_kicad_report("drc", "board", "report", raw).unwrap();
        assert!(!report.passed);
        assert_eq!(report.error_count, 1);
    }

    #[test]
    fn normalizes_erc_report_counts() {
        let sample = r#"{
          "sheets": [{
            "path": "/",
            "violations": [
              {"severity": "error", "type": "pin_not_connected", "description": "Pin unconnected", "excluded": false, "items": [{"description": "Pin 1 of R1", "pos": {"x": 10.0, "y": 20.5}}]},
              {"severity": "warning", "type": "power_pin_not_driven", "description": "No power flag", "excluded": false, "items": []},
              {"severity": "error", "type": "ignored_rule", "description": "Ignored", "excluded": true, "items": []}
            ]
          }]
        }"#;
        let report = parse_kicad_report("erc", "main.kicad_sch", "erc.json", sample).unwrap();
        assert!(!report.passed);
        assert_eq!(report.error_count, 1);
        assert_eq!(report.warning_count, 1);
        assert_eq!(report.exclusion_count, 1);
        assert_eq!(report.violations[0].items[0].pos_x, Some(10.0));
    }
}

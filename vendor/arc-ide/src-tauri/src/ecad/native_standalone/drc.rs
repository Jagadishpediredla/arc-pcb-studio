//! Pure-Rust PCB Design Rules Check (DRC) Engine.
//! Zero `kicad-cli` dependency — runs Arc's independent geometry, connectivity,
//! copper clearance, DFM, and schematic parity validators directly on `.kicad_pcb`.

use super::super::cache::project_cache_dir;
use super::super::custom_validation;
use super::super::project::discover_project;
use super::super::validation::{
    merge_custom_violations, EcadValidationReport, EcadViolation, EcadViolationItem,
};
use super::netlist_erc::extract_netlist_native;
use crate::pcb::constraints::EngineeringConstraintsProfile;
use crate::pcb::model::PcbBoard;
use crate::pcb::sexpr::parse_sexpr;
use crate::pcb::sexpr_linter_copper::verify_board_copper_integrity_with_conn;
use crate::pcb::stackup::BoardStackupConfig;
use crate::pcb::validator_connectivity::IndependentConnectivityValidator;
use crate::pcb::validator_dfm::ManufacturingDfmValidator;
use crate::pcb::validator_geometry::IndependentGeometryValidator;
use std::collections::HashSet;
use std::fs;
use std::path::Path;

pub fn run_drc_native(
    project_root: &Path,
    pcb_path: &Path,
    schematic_parity: bool,
) -> Result<EcadValidationReport, String> {
    let t_total = std::time::Instant::now();
    if !pcb_path.is_file() {
        return Err(format!("PCB file not found: {}", pcb_path.display()));
    }

    let t_parse = std::time::Instant::now();
    let raw = fs::read_to_string(pcb_path)
        .map_err(|e| format!("Failed reading PCB {}: {}", pcb_path.display(), e))?;
    let ast = parse_sexpr(&raw).map_err(|e| format!("Failed parsing PCB S-expr: {}", e))?;
    let board = PcbBoard::from_ast(&ast)?;
    let parse_ms = t_parse.elapsed().as_millis();

    let mut violations: Vec<EcadViolation> = Vec::new();
    let mut seen_keys: HashSet<String> = HashSet::new();
    let mut push_unique = |v: EcadViolation| {
        let key = format!("{}|{}|{}", v.severity, v.rule_type, v.description);
        if seen_keys.insert(key) {
            violations.push(v);
        }
    };

    // 1 & 2. Run IndependentConnectivityValidator ONCE and share across copper integrity & airwires.
    let t_conn = std::time::Instant::now();
    let conn = IndependentConnectivityValidator::validate(&board);
    let conn_ms = t_conn.elapsed().as_millis();

    let t_copper = std::time::Instant::now();
    let copper = verify_board_copper_integrity_with_conn(&board, None, Some(&conn));
    let copper_ms = t_copper.elapsed().as_millis();
    for cv in &copper.violations {
        let severity = if cv.kind.contains("short") || cv.kind.contains("overlap") {
            "error"
        } else {
            "error"
        };
        push_unique(EcadViolation {
            severity: severity.to_string(),
            rule_type: cv.kind.clone(),
            description: cv.message.clone(),
            excluded: false,
            items: vec![EcadViolationItem {
                description: format!("{} ({} vs {})", cv.layer, cv.net_a, cv.net_b),
                pos_x: Some(cv.x_mm),
                pos_y: Some(cv.y_mm),
                uuid: None,
            }],
        });
    }
    for sc in &conn.short_circuits {
        push_unique(EcadViolation {
            severity: "error".to_string(),
            rule_type: "shorting_items".to_string(),
            description: sc.description.clone(),
            excluded: false,
            items: vec![EcadViolationItem {
                description: format!("Layer {} net {} vs net {}", sc.layer, sc.net_a, sc.net_b),
                pos_x: Some(sc.pos.x),
                pos_y: Some(sc.pos.y),
                uuid: None,
            }],
        });
    }
    for aw in &conn.unrouted_airwires {
        push_unique(EcadViolation {
            severity: "error".to_string(),
            rule_type: "unconnected_items".to_string(),
            description: format!(
                "Unrouted net '{}': {} to {}",
                aw.net_name, aw.from_ref_pad, aw.to_ref_pad
            ),
            excluded: false,
            items: vec![
                EcadViolationItem {
                    description: aw.from_ref_pad.clone(),
                    pos_x: Some(aw.from_pos.x),
                    pos_y: Some(aw.from_pos.y),
                    uuid: None,
                },
                EcadViolationItem {
                    description: aw.to_ref_pad.clone(),
                    pos_x: Some(aw.to_pos.x),
                    pos_y: Some(aw.to_pos.y),
                    uuid: None,
                },
            ],
        });
    }

    // 3. Geometry & Manufacturing DFM (stackup-aware constraints)
    let copper_layer_count = board
        .layers
        .iter()
        .filter(|l| l.canonical_name.ends_with(".Cu"))
        .count()
        .max(2);
    let stackup = BoardStackupConfig::from_pcb_raw(&raw, copper_layer_count);
    let constraints = EngineeringConstraintsProfile::standard_production_profile(&stackup);
    let t_geom = std::time::Instant::now();
    let geom = IndependentGeometryValidator::validate(&board, &constraints);
    let geom_ms = t_geom.elapsed().as_millis();
    for gv in &geom.violations {
        push_unique(EcadViolation {
            severity: if gv.severity.eq_ignore_ascii_case("error") {
                "error".to_string()
            } else {
                "warning".to_string()
            },
            rule_type: gv.code.to_lowercase(),
            description: gv.message.clone(),
            excluded: false,
            items: vec![EcadViolationItem {
                description: if gv.affected_items.is_empty() {
                    gv.layer.clone()
                } else {
                    gv.affected_items.join(", ")
                },
                pos_x: Some(gv.pos.x),
                pos_y: Some(gv.pos.y),
                uuid: None,
            }],
        });
    }

    // 4. Manufacturing DFM (track width, drill diameter, annular ring, acid traps)
    let t_dfm = std::time::Instant::now();
    let dfm = ManufacturingDfmValidator::validate(&board, &stackup);
    let dfm_ms = t_dfm.elapsed().as_millis();
    for dv in &dfm.violations {
        push_unique(EcadViolation {
            severity: if dv.severity.eq_ignore_ascii_case("error") {
                "error".to_string()
            } else {
                "warning".to_string()
            },
            rule_type: dv.code.to_lowercase(),
            description: dv.message.clone(),
            excluded: false,
            items: vec![EcadViolationItem {
                description: dv.layer.clone(),
                pos_x: Some(dv.pos.x),
                pos_y: Some(dv.pos.y),
                uuid: None,
            }],
        });
    }

    // 5. Optional Schematic-to-PCB Parity check
    let t_parity = std::time::Instant::now();
    if schematic_parity {
        let sibling_sch = pcb_path.with_extension("kicad_sch");
        let resolved_sch: Option<std::path::PathBuf> = if sibling_sch.is_file() {
            Some(sibling_sch)
        } else {
            let eff_root = pcb_path.parent().filter(|p| p.is_dir()).unwrap_or(project_root);
            discover_project(eff_root)
                .ok()
                .and_then(|p| p.root_sch_path.map(std::path::PathBuf::from))
                .or_else(|| {
                    discover_project(project_root)
                        .ok()
                        .and_then(|p| p.root_sch_path.map(std::path::PathBuf::from))
                })
        };
        if let Some(root_sch) = resolved_sch {
            if true {
                if let Ok(sch_netlist) = extract_netlist_native(&root_sch) {
                    let pcb_refs: HashSet<String> = board
                        .footprints
                        .iter()
                        .map(|f| f.reference.trim().to_ascii_uppercase())
                        .collect();
                    for comp in &sch_netlist.components {
                        let up = comp.reference.trim().to_ascii_uppercase();
                        if !up.is_empty() && !up.starts_with('#') && !pcb_refs.contains(&up) {
                            push_unique(EcadViolation {
                                severity: "warning".to_string(),
                                rule_type: "missing_footprint".to_string(),
                                description: format!(
                                    "Schematic component '{}' ({}) is missing from PCB.",
                                    comp.reference, comp.value
                                ),
                                excluded: false,
                                items: vec![EcadViolationItem {
                                    description: comp.reference.clone(),
                                    pos_x: None,
                                    pos_y: None,
                                    uuid: None,
                                }],
                            });
                        }
                    }
                }
            }
        }
    }

    let parity_ms = t_parity.elapsed().as_millis();
    let error_count = violations
        .iter()
        .filter(|v| !v.excluded && v.severity == "error")
        .count();
    let warning_count = violations
        .iter()
        .filter(|v| !v.excluded && v.severity == "warning")
        .count();

    let cache_dir = project_cache_dir(project_root)?;
    let out_json = cache_dir.join(format!("drc_native_{}.json", uuid::Uuid::new_v4()));
    let out_str = out_json.to_string_lossy().to_string();

    let mut report = EcadValidationReport {
        kind: "drc".to_string(),
        target_path: pcb_path.to_string_lossy().to_string(),
        passed: error_count == 0,
        error_count,
        warning_count,
        exclusion_count: 0,
        violations,
        raw_report_path: out_str,
    };

    let t_lint = std::time::Instant::now();
    if let Ok(extra) = custom_validation::pcb_violations_with_board(&raw, &board, false) {
        merge_custom_violations(&mut report, extra);
    }
    let lint_ms = t_lint.elapsed().as_millis();
    eprintln!(
        "[DRC] total={}ms parse={}ms conn={}ms copper={}ms geom={}ms dfm={}ms parity={}ms lint={}ms",
        t_total.elapsed().as_millis(),
        parse_ms,
        conn_ms,
        copper_ms,
        geom_ms,
        dfm_ms,
        parity_ms,
        lint_ms,
    );

    if let Ok(serialized) = serde_json::to_string_pretty(&report) {
        let _ = fs::write(&out_json, serialized);
    }

    Ok(report)
}

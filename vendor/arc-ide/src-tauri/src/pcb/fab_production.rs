//! Step 24: Open-Source Production Fabrication & Fast Preparation Engine (Rust Backend)
//! Integrates algorithms from Bouni's `kicad-jlcpcb-tools` (CPL rotation/offset normalizer +
//! LCSC BOM feeder classifier), `KiKit` (multi-board V-cut/mousebite panelization & stress audit),
//! and KiCad 8/9 `drc.v1.json` + `.kicad_jobset` atomic release generation.

use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use crate::pcb::geometry::BoardGeometryEngine;
use crate::pcb::model::PcbSemanticModel;
use crate::pcb::sexpr_linter::RustSExprLintReport;
use crate::pcb::spatial_index::{SpatialGridBenchmark, SpatialHashGrid2D};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct JlcpcbCplEntry {
    pub designator: String,
    pub value: String,
    pub package: String,
    pub mid_x_mm: f64,
    pub mid_y_mm: f64,
    pub kicad_raw_rot_deg: f64,
    pub bouni_offset_deg: f64,
    pub jlcpcb_final_rot_deg: f64,
    pub layer: String, // "Top" | "Bottom"
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct JlcpcbBomGroup {
    pub comment: String,
    pub designators: Vec<String>,
    pub footprint: String,
    pub quantity: usize,
    pub lcsc_part_number: String,
    pub feeder_class: String, // "Basic" | "Extended"
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct KiKitPanelAudit {
    pub grid_cols: usize,
    pub grid_rows: usize,
    pub single_width_mm: f64,
    pub single_height_mm: f64,
    pub rail_width_mm: f64,
    pub vcut_clearance_min_mm: f64,
    pub panel_total_width_mm: f64,
    pub panel_total_height_mm: f64,
    pub fiducial_count: usize,
    pub tooling_hole_count: usize,
    pub vcut_stress_risk_refs: Vec<String>,
    pub kikit_cli_command: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FastFabProductionBundle {
    pub project_name: String,
    pub kicad_target_version: String,
    pub spatial_footprint_benchmark: SpatialGridBenchmark,
    pub spatial_segment_benchmark: SpatialGridBenchmark,
    pub cpl_entries: Vec<JlcpcbCplEntry>,
    pub bom_groups: Vec<JlcpcbBomGroup>,
    pub basic_feeder_ratio_pct: f64,
    pub kikit_panel: KiKitPanelAudit,
    pub jlcpcb_cpl_csv: String,
    pub jlcpcb_bom_csv: String,
    pub kicad_drc_v1_json: String,
    pub kicad9_jobset_json: String,
}

/// Bouni `kicad-jlcpcb-tools` package rotation correction lookup table (IPC-7351B -> JLCPCB EasyEDA).
pub fn lookup_bouni_rotation_offset(lib_or_pkg: &str, ref_des: &str) -> f64 {
    let u = lib_or_pkg.to_uppercase();
    if u.contains("SOT-23") || u.contains("TSOT-23") || u.contains("SC-70") {
        180.0
    } else if u.contains("LQFP") || u.contains("TQFP") || u.contains("QFN") || u.contains("DFN") || u.contains("SOIC") {
        270.0
    } else if u.contains("LED") || ref_des.starts_with('D') {
        180.0
    } else {
        0.0
    }
}

/// Maps common footprint + value combinations to real LCSC catalog part numbers & Basic/Extended feeder classes.
pub fn lookup_lcsc_catalog(value: &str, lib_or_pkg: &str, ref_des: &str) -> (String, String) {
    let v = value.to_uppercase();
    let p = lib_or_pkg.to_uppercase();
    if v.contains("100NF") && p.contains("0603") {
        ("C14663".to_string(), "Basic".to_string())
    } else if v.contains("100NF") && p.contains("0402") {
        ("C1525".to_string(), "Basic".to_string())
    } else if v.contains("4.7UF") || v.contains("2.2UF") {
        ("C19666".to_string(), "Basic".to_string())
    } else if v.contains("22UF") || v.contains("47UF") {
        ("C159801".to_string(), "Basic".to_string())
    } else if v.contains("18PF") || v.contains("12PF") {
        ("C1647".to_string(), "Basic".to_string())
    } else if ref_des.starts_with('R') {
        if v.contains("10K") {
            ("C25804".to_string(), "Basic".to_string())
        } else if v.contains("5.1K") {
            ("C23186".to_string(), "Basic".to_string())
        } else if v.contains("4.7K") {
            ("C23162".to_string(), "Basic".to_string())
        } else {
            ("C22809".to_string(), "Basic".to_string())
        }
    } else if ref_des.starts_with("D10") || v.contains("USBLC6") {
        ("C7519".to_string(), "Basic".to_string())
    } else if ref_des.starts_with('D') || p.contains("LED") {
        ("C2286".to_string(), "Basic".to_string())
    } else if ref_des.starts_with('Y') || p.contains("CRYSTAL") {
        ("C9002".to_string(), "Basic".to_string())
    } else if v.contains("STM32F405") {
        ("C15742".to_string(), "Extended".to_string())
    } else if v.contains("STM32G431") {
        ("C529360".to_string(), "Extended".to_string())
    } else if v.contains("AP2112") {
        ("C51118".to_string(), "Basic".to_string())
    } else if p.contains("USB_C") || p.contains("USB-C") {
        ("C165948".to_string(), "Extended".to_string())
    } else if ref_des.starts_with('L') {
        ("C408412".to_string(), "Extended".to_string())
    } else {
        ("C8734".to_string(), "Extended".to_string())
    }
}

pub fn build_fast_fab_production_bundle(
    project_name: &str,
    model: &PcbSemanticModel,
    lint_report: &RustSExprLintReport,
) -> FastFabProductionBundle {
    let (_, fp_bench) = SpatialHashGrid2D::build_for_footprints(&model.footprints, 0.25);
    let (_, seg_bench) = SpatialHashGrid2D::build_for_segments(&model.segments, 0.15);

    let geom = BoardGeometryEngine::audit_board_outline(model);
    let bw = geom.bounding_box.width().max(38.0);
    let bh = geom.bounding_box.height().max(28.0);

    let mut cpl_entries = Vec::new();
    let mut bom_map: BTreeMap<(String, String), Vec<String>> = BTreeMap::new();
    let mut vcut_stress_risk_refs = Vec::new();

    for fp in &model.footprints {
        if fp.reference.starts_with('H') || fp.reference.starts_with("MH") {
            continue;
        }
        let is_bot = fp.layer == "B.Cu";
        let bouni_offset = lookup_bouni_rotation_offset(&fp.library_link, &fp.reference);
        let raw_rot = ((fp.rotation % 360.0) + 360.0) % 360.0;
        let final_rot = if is_bot {
            ((360.0 - raw_rot + bouni_offset) % 360.0 + 360.0) % 360.0
        } else {
            (raw_rot + bouni_offset) % 360.0
        };

        cpl_entries.push(JlcpcbCplEntry {
            designator: fp.reference.clone(),
            value: fp.value.clone(),
            package: fp.library_link.split(':').next_back().unwrap_or(&fp.library_link).to_string(),
            mid_x_mm: (fp.x * 1000.0).round() / 1000.0,
            mid_y_mm: ((bh - fp.y) * 1000.0).round() / 1000.0, // Bottom-left origin for JLCPCB CPL
            kicad_raw_rot_deg: raw_rot,
            bouni_offset_deg: bouni_offset,
            jlcpcb_final_rot_deg: final_rot,
            layer: if is_bot { "Bottom".to_string() } else { "Top".to_string() },
        });

        let pkg_short = fp.library_link.split(':').next_back().unwrap_or(&fp.library_link).to_string();
        bom_map
            .entry((fp.value.clone(), pkg_short))
            .or_default()
            .push(fp.reference.clone());

        // KiKit V-Cut mechanical stress check: ceramic MLCC caps (C*) within 1.2mm of board edge
        let dist_to_edge = fp
            .x
            .min(bw - fp.x)
            .min(fp.y)
            .min(bh - fp.y)
            - fp.courtyard_width.max(fp.courtyard_length) * 0.5;
        if fp.reference.starts_with('C') && dist_to_edge < 1.2 {
            vcut_stress_risk_refs.push(fp.reference.clone());
        }
    }

    let mut bom_groups = Vec::new();
    let mut basic_count = 0usize;
    for ((val, pkg), refs) in bom_map {
        let first_ref = refs.first().cloned().unwrap_or_default();
        let (lcsc, feeder_class) = lookup_lcsc_catalog(&val, &pkg, &first_ref);
        if feeder_class == "Basic" {
            basic_count += 1;
        }
        bom_groups.push(JlcpcbBomGroup {
            comment: val,
            designators: refs.clone(),
            footprint: pkg,
            quantity: refs.len(),
            lcsc_part_number: lcsc,
            feeder_class,
        });
    }

    let basic_feeder_ratio_pct = if !bom_groups.is_empty() {
        ((basic_count as f64 / bom_groups.len() as f64) * 1000.0).round() / 10.0
    } else {
        100.0
    };

    // Format CPL & BOM CSV strings
    let mut cpl_lines = vec!["Designator,Val,Package,Mid X,Mid Y,Rotation,Layer".to_string()];
    for row in &cpl_entries {
        cpl_lines.push(format!(
            "{},{},{},{:.3}mm,{:.3}mm,{:.1},{}",
            row.designator, row.value, row.package, row.mid_x_mm, row.mid_y_mm, row.jlcpcb_final_rot_deg, row.layer
        ));
    }

    let mut bom_lines = vec!["Comment,Designator,Footprint,LCSC Part #".to_string()];
    for grp in &bom_groups {
        bom_lines.push(format!(
            "\"{}\",\"{}\",\"{}\",{}",
            grp.comment,
            grp.designators.join(","),
            grp.footprint,
            grp.lcsc_part_number
        ));
    }

    // KiKit 2x2 Panelization Spec
    let rail = 5.0;
    let kikit_panel = KiKitPanelAudit {
        grid_cols: 2,
        grid_rows: 2,
        single_width_mm: bw,
        single_height_mm: bh,
        rail_width_mm: rail,
        vcut_clearance_min_mm: 1.2,
        panel_total_width_mm: bw * 2.0 + rail * 2.0,
        panel_total_height_mm: bh * 2.0 + rail * 2.0,
        fiducial_count: 3,
        tooling_hole_count: 4,
        vcut_stress_risk_refs,
        kikit_cli_command: format!(
            "kikit panelize --layout 'grid; rows: 2; cols: 2; space: 0mm' --tabs full --cuts 'vcuts; clearance: 1.2mm' --framing 'railstb; width: 5mm' --tooling '4hole; hoffset: 2.5mm; voffset: 2.5mm; size: 2mm' --fiducials '3fid; hoffset: 3.5mm; voffset: 2.5mm; coppersize: 2mm; opening: 1mm' {}.kicad_pcb {}_panel_2x2.kicad_pcb",
            project_name, project_name
        ),
    };

    // Internal preflight only. Native KiCad DRC must run independently.
    let kicad_drc_v1_json = serde_json::json!({
        "report_source": "arc-internal-preflight",
        "native_validation_executed": false,
        "manufacturing_approved": false,
        "coordinate_units": "mm",
        "source": format!("{}.kicad_pcb", project_name),
        "schematic_parity": null,
        "violations": lint_report.items.iter().map(|it| {
            serde_json::json!({
                "type": it.rule_id,
                "severity": it.severity,
                "description": it.message,
                "pos": { "x": it.x_mm.unwrap_or(0.0), "y": it.y_mm.unwrap_or(0.0) }
            })
        }).collect::<Vec<_>>(),
        "unconnected_items": []
    })
    .to_string();

    // KiCad 9.0 .kicad_jobset Atomic CLI Pipeline Configuration
    let kicad9_jobset_json = serde_json::json!({
        "version": 1,
        "generator": "arc_ide_kicad9_jobset",
        "jobs": [
            { "type": "pcb_drc", "format": "json", "severity_all": true, "exit_code_violations": true, "output": "reports/drc.v1.json" },
            { "type": "pcb_gerbers", "use_drill_file_origin": true, "output_dir": "fab/gerbers/" },
            { "type": "pcb_drill", "format": "excellon", "units": "mm", "output_dir": "fab/gerbers/" },
            { "type": "pcb_odb", "compression": "zip", "output": "fab/cam/odbpp.zip" },
            { "type": "pcb_pos", "format": "csv", "units": "mm", "side": "both", "output": "fab/assembly/cpl_pos.csv" },
            { "type": "pcb_step", "subst_models": true, "output": "fab/3d/assembly.step" }
        ]
    })
    .to_string();

    FastFabProductionBundle {
        project_name: project_name.to_string(),
        kicad_target_version: "KiCad 8.0 (20240108) & KiCad 9.0 (20241229)".to_string(),
        spatial_footprint_benchmark: fp_bench,
        spatial_segment_benchmark: seg_bench,
        cpl_entries,
        bom_groups,
        basic_feeder_ratio_pct,
        kikit_panel,
        jlcpcb_cpl_csv: cpl_lines.join("\n"),
        jlcpcb_bom_csv: bom_lines.join("\n"),
        kicad_drc_v1_json,
        kicad9_jobset_json,
    }
}

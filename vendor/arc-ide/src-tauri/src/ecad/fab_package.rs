//! Complete PCB Fabrication & Assembly Export Package builder.
//!
//! Generates a single manufacturer-ready ZIP archive containing:
//! - RS-274X Gerber files (all copper, mask, paste, silkscreen, Edge.Cuts) + Excellon Drills
//! - Ready-to-upload flat inner `<stem>_gerbers_and_drill.zip` for JLCPCB / PCBWay / OSH Park
//! - Pick-and-Place centroid (`<stem>_CPL_POS.csv` + JLCPCB-formatted `<stem>_CPL_JLCPCB.csv`)
//! - Bill of Materials (`<stem>_BOM.csv` + grouped fab-ready `<stem>_BOM_Grouped.csv`)
//! - Engineering PDF drawings (Schematic, Top/Bottom Assembly, PCB Layers)
//! - 3D STEP mechanical model (`<stem>.step`, best-effort)
//! - `FAB_README.txt` with real board dimensions, layer stackup, and upload manifest

use super::cli::{run_kicad_cli, run_kicad_cli_owned};
use super::fab_package_csv::{
    build_grouped_fab_bom, collect_files_recursive, convert_kicad_pos_to_jlcpcb_cpl,
    resolve_silk_name, sanitize_stem, select_fab_layers, zip_directory_contents,
};
use super::pcb_geometry::parse_pcb_footprints_and_bounds;
use super::project::parse_pcb_layers;
use chrono::Utc;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use uuid::Uuid;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FabPackageExportResult {
    pub zip_path: String,
    pub zip_file_name: String,
    pub file_count: usize,
    pub gerber_file_count: usize,
    pub copper_layers: usize,
    pub board_width_mm: Option<f64>,
    pub board_height_mm: Option<f64>,
    pub component_count: usize,
    pub included_files: Vec<String>,
    pub warnings: Vec<String>,
}

struct StagingDirGuard(PathBuf);

impl Drop for StagingDirGuard {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

/// Runs real `kicad-cli` exporters and packages a complete PCB manufacturing archive.
pub async fn export_fabrication_package(
    cli_path: &str,
    kicad_version: &str,
    project_root: &Path,
    pcb_path: &Path,
    sch_path: Option<&Path>,
    output_dir_opt: Option<&Path>,
) -> Result<FabPackageExportResult, String> {
    if !pcb_path.is_file() {
        return Err(format!(
            "PCB file not found at {}. Generate or save the PCB layout before exporting.",
            pcb_path.display()
        ));
    }

    let raw_stem = pcb_path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("Circuit");
    let stem = sanitize_stem(raw_stem);
    let pcb_str = pcb_path.to_string_lossy().to_string();
    let pcb_cwd = pcb_path.parent();

    let staging_root = project_root
        .join(".arc-ecad")
        .join(format!("fab-staging-{}", Uuid::new_v4()));
    let gerber_dir = staging_root.join("gerbers");
    let assembly_dir = staging_root.join("assembly");
    let drawings_dir = staging_root.join("drawings");
    let model3d_dir = staging_root.join("3d");
    for d in [&gerber_dir, &assembly_dir, &drawings_dir, &model3d_dir] {
        fs::create_dir_all(d)
            .map_err(|e| format!("Failed creating staging dir {}: {}", d.display(), e))?;
    }
    let _cleanup_guard = StagingDirGuard(staging_root.clone());

    let parsed_layers = parse_pcb_layers(pcb_path);
    let fab_layers = select_fab_layers(&parsed_layers);
    let copper_layers = fab_layers
        .iter()
        .filter(|l| l.ends_with(".Cu"))
        .count()
        .max(2);
    let (footprints, bounds_opt) = parse_pcb_footprints_and_bounds(pcb_path);
    let (board_width_mm, board_height_mm) = match bounds_opt {
        Some(b) => {
            let w = ((b.max_x - b.min_x).abs() * 100.0).round() / 100.0;
            let h = ((b.max_y - b.min_y).abs() * 100.0).round() / 100.0;
            if w > 0.0 && h > 0.0 {
                (Some(w), Some(h))
            } else {
                (None, None)
            }
        }
        None => (None, None),
    };

    let mut warnings: Vec<String> = Vec::new();

    // 1. REQUIRED: RS-274X Gerbers
    let gerber_dir_str = format!(
        "{}/",
        gerber_dir.to_string_lossy().trim_end_matches(['/', '\\'])
    );
    let layers_csv = fab_layers.join(",");
    let gerber_args_primary = vec![
        "pcb".to_string(),
        "export".to_string(),
        "gerbers".to_string(),
        "--output".to_string(),
        gerber_dir_str.clone(),
        "--layers".to_string(),
        layers_csv.clone(),
        "--subtract-soldermask".to_string(),
        pcb_str.clone(),
    ];
    let mut gerber_res = run_kicad_cli_owned(cli_path, &gerber_args_primary, pcb_cwd, 90).await?;
    if gerber_res.exit_code != 0 {
        let gerber_args_fallback = vec![
            "pcb".to_string(),
            "export".to_string(),
            "gerbers".to_string(),
            "--output".to_string(),
            gerber_dir_str.clone(),
            "--layers".to_string(),
            layers_csv.clone(),
            pcb_str.clone(),
        ];
        gerber_res = run_kicad_cli_owned(cli_path, &gerber_args_fallback, pcb_cwd, 90).await?;
    }
    if gerber_res.exit_code != 0 {
        return Err(format!(
            "Gerber export failed (kicad-cli exit {}): {}",
            gerber_res.exit_code,
            gerber_res.stderr.trim()
        ));
    }

    // 2. REQUIRED: Excellon Drill Files + Drill Map
    let drill_primary = run_kicad_cli(
        cli_path,
        &[
            "pcb", "export", "drill",
            "--output", &gerber_dir_str,
            "--format", "excellon",
            "--excellon-units", "mm",
            "--generate-map",
            "--map-format", "gerberx2",
            &pcb_str,
        ],
        pcb_cwd,
        90,
    )
    .await?;
    if drill_primary.exit_code != 0 {
        let drill_fallback = run_kicad_cli(
            cli_path,
            &[
                "pcb", "export", "drill",
                "--output", &gerber_dir_str,
                "--format", "excellon",
                "--map-format", "gerberx2",
                &pcb_str,
            ],
            pcb_cwd,
            90,
        )
        .await?;
        if drill_fallback.exit_code != 0 {
            return Err(format!(
                "Excellon drill export failed (kicad-cli exit {}): {}",
                drill_fallback.exit_code,
                drill_fallback.stderr.trim()
            ));
        }
    }

    // Pack flat inner Gerber+Drill ZIP ready for direct drag-and-drop upload
    let inner_gerber_zip = staging_root.join(format!("{}_gerbers_and_drill.zip", stem));
    let gerber_files = zip_directory_contents(&gerber_dir, &inner_gerber_zip)?;
    let gerber_file_count = gerber_files.len();
    if gerber_file_count == 0 {
        return Err("kicad-cli produced zero Gerber/Drill files.".to_string());
    }

    // 3. Pick-and-Place Centroid (KiCad POS CSV + JLCPCB-formatted CPL CSV)
    let pos_csv_path = assembly_dir.join(format!("{}_CPL_POS.csv", stem));
    let pos_csv_str = pos_csv_path.to_string_lossy().to_string();
    let mut pos_res = run_kicad_cli(
        cli_path,
        &[
            "pcb", "export", "pos",
            "--output", &pos_csv_str,
            "--format", "csv",
            "--units", "mm",
            "--side", "both",
            &pcb_str,
        ],
        pcb_cwd,
        60,
    )
    .await?;
    if pos_res.exit_code != 0 || !pos_csv_path.is_file() {
        pos_res = run_kicad_cli(
            cli_path,
            &[
                "pcb", "export", "pos",
                "--output", &pos_csv_str,
                "--format", "csv",
                "--units", "mm",
                &pcb_str,
            ],
            pcb_cwd,
            60,
        )
        .await?;
    }

    let mut pos_raw_text: Option<String> = None;
    let mut cpl_count = 0usize;
    if pos_res.exit_code == 0 && pos_csv_path.is_file() {
        if let Ok(raw) = fs::read_to_string(&pos_csv_path) {
            if let Some((jlcpcb_csv, count)) = convert_kicad_pos_to_jlcpcb_cpl(&raw) {
                let jlcpcb_path = assembly_dir.join(format!("{}_CPL_JLCPCB.csv", stem));
                let _ = fs::write(&jlcpcb_path, jlcpcb_csv);
                cpl_count = count;
            }
            pos_raw_text = Some(raw);
        }
    } else {
        warnings.push(format!(
            "Pick-and-Place (POS/CPL) export failed: {}",
            pos_res.stderr.trim()
        ));
    }

    // 4. Bill of Materials (KiCad BOM CSV + Grouped Fab-Ready BOM)
    let mut grouped_bom_written = false;
    if let Some(sch) = sch_path.filter(|p| p.is_file()) {
        let sch_str = sch.to_string_lossy().to_string();
        let bom_path = assembly_dir.join(format!("{}_BOM.csv", stem));
        let bom_str = bom_path.to_string_lossy().to_string();
        match run_kicad_cli(
            cli_path,
            &["sch", "export", "bom", "--output", &bom_str, &sch_str],
            sch.parent(),
            60,
        )
        .await
        {
            Ok(res) if res.exit_code == 0 && bom_path.is_file() => {
                if let Ok(raw_bom) = fs::read_to_string(&bom_path) {
                    if let Some(grouped) = build_grouped_fab_bom(&raw_bom) {
                        let grouped_path = assembly_dir.join(format!("{}_BOM_Grouped.csv", stem));
                        if fs::write(&grouped_path, grouped).is_ok() {
                            grouped_bom_written = true;
                        }
                    }
                }
            }
            Ok(res) => warnings.push(format!("Schematic BOM export failed: {}", res.stderr.trim())),
            Err(e) => warnings.push(format!("Schematic BOM export error: {}", e)),
        }
    }
    if !grouped_bom_written {
        if let Some(ref raw_pos) = pos_raw_text {
            if let Some(grouped) = build_grouped_fab_bom(raw_pos) {
                let grouped_path = assembly_dir.join(format!("{}_BOM_Grouped.csv", stem));
                let _ = fs::write(&grouped_path, grouped);
            }
        }
    }

    // 5. Engineering Drawings (Schematic PDF, Top/Bottom Assembly PDFs, Copper Layers PDF)
    if let Some(sch) = sch_path.filter(|p| p.is_file()) {
        let sch_pdf = drawings_dir.join(format!("{}_Schematic.pdf", stem));
        let sch_pdf_str = sch_pdf.to_string_lossy().to_string();
        let sch_str = sch.to_string_lossy().to_string();
        match run_kicad_cli(
            cli_path,
            &["sch", "export", "pdf", "--output", &sch_pdf_str, &sch_str],
            sch.parent(),
            60,
        )
        .await
        {
            Ok(r) if r.exit_code == 0 => {}
            Ok(r) => warnings.push(format!("Schematic PDF skipped: {}", r.stderr.trim())),
            Err(e) => warnings.push(format!("Schematic PDF skipped: {}", e)),
        }
    }

    let f_silk = resolve_silk_name(&parsed_layers, true);
    let b_silk = resolve_silk_name(&parsed_layers, false);
    let top_assy_layers = format!("F.Fab,{},F.Courtyard,Edge.Cuts", f_silk);
    let bot_assy_layers = format!("B.Fab,{},B.Courtyard,Edge.Cuts", b_silk);
    let top_pdf = drawings_dir.join(format!("{}_PCB_Assembly_Top.pdf", stem));
    let bot_pdf = drawings_dir.join(format!("{}_PCB_Assembly_Bottom.pdf", stem));
    let layers_pdf = drawings_dir.join(format!("{}_PCB_Layers.pdf", stem));

    let drawing_jobs: Vec<(Vec<String>, &str)> = vec![
        (
            vec![
                "pcb".into(), "export".into(), "pdf".into(),
                "--output".into(), top_pdf.to_string_lossy().to_string(),
                "--layers".into(), top_assy_layers,
                pcb_str.clone(),
            ],
            "Top Assembly PDF",
        ),
        (
            vec![
                "pcb".into(), "export".into(), "pdf".into(),
                "--output".into(), bot_pdf.to_string_lossy().to_string(),
                "--layers".into(), bot_assy_layers,
                "--mirror".into(),
                pcb_str.clone(),
            ],
            "Bottom Assembly PDF",
        ),
        (
            vec![
                "pcb".into(), "export".into(), "pdf".into(),
                "--output".into(), layers_pdf.to_string_lossy().to_string(),
                "--layers".into(), layers_csv.clone(),
                pcb_str.clone(),
            ],
            "PCB Layers PDF",
        ),
    ];
    for (args, label) in drawing_jobs {
        match run_kicad_cli_owned(cli_path, &args, pcb_cwd, 60).await {
            Ok(r) if r.exit_code == 0 => {}
            Ok(r) => warnings.push(format!("{} skipped: {}", label, r.stderr.trim())),
            Err(e) => warnings.push(format!("{} skipped: {}", label, e)),
        }
    }

    // 6. 3D STEP Mechanical Model (best-effort)
    let step_path = model3d_dir.join(format!("{}.step", stem));
    let step_str = step_path.to_string_lossy().to_string();
    match run_kicad_cli(
        cli_path,
        &["pcb", "export", "step", "--output", &step_str, "--subst-models", &pcb_str],
        pcb_cwd,
        90,
    )
    .await
    {
        Ok(r) if r.exit_code == 0 && step_path.is_file() => {}
        Ok(r) => warnings.push(format!("3D STEP model skipped: {}", r.stderr.trim())),
        Err(e) => warnings.push(format!("3D STEP model skipped: {}", e)),
    }

    // Remove empty optional subdirectories so the ZIP stays crisp
    for opt_dir in [&assembly_dir, &drawings_dir, &model3d_dir] {
        let is_empty = fs::read_dir(opt_dir)
            .map(|mut it| it.next().is_none())
            .unwrap_or(true);
        if is_empty {
            let _ = fs::remove_dir(opt_dir);
        }
    }

    let component_count = if !footprints.is_empty() {
        footprints.len()
    } else {
        cpl_count
    };

    // 7. Write FAB_README.txt manifest & manufacturer upload instructions
    let dims_str = match (board_width_mm, board_height_mm) {
        (Some(w), Some(h)) => format!("{:.2} mm x {:.2} mm", w, h),
        _ => "See Edge.Cuts Gerber".to_string(),
    };
    let mut preview_files = Vec::new();
    let _ = collect_files_recursive(&staging_root, &staging_root, &mut preview_files);
    let manifest_lines: String = preview_files
        .iter()
        .map(|(rel, _)| format!("  - {}", rel))
        .collect::<Vec<_>>()
        .join("\n");
    let warning_section = if warnings.is_empty() {
        String::new()
    } else {
        format!(
            "\nNotes / Optional Exports Skipped:\n{}\n",
            warnings
                .iter()
                .map(|w| format!("  * {}", w))
                .collect::<Vec<_>>()
                .join("\n")
        )
    };
    let readme = format!(
        "PCB FABRICATION & ASSEMBLY PACKAGE\n\
        ==================================\n\
        Project:         {stem}\n\
        Generated (UTC): {ts}\n\
        KiCad CLI:       {kicad_version}\n\
        Copper Layers:   {copper_layers}\n\
        Board Size:      {dims_str}\n\
        Components:      {component_count}\n\
        Exported Layers: {layers_csv}\n\n\
        HOW TO ORDER FROM A PCB MANUFACTURER (JLCPCB, PCBWay, OSH Park, Eurocircuits, DigiKey):\n\
        1. Bare PCB Fabrication: Upload `{stem}_gerbers_and_drill.zip` directly.\n\
           (Individual RS-274X Gerbers and Excellon drill files are also inside `gerbers/`.)\n\
        2. SMT / Turnkey Assembly:\n\
           - BOM: upload `assembly/{stem}_BOM_Grouped.csv` (or raw `assembly/{stem}_BOM.csv`).\n\
           - Pick & Place: upload `assembly/{stem}_CPL_JLCPCB.csv` (or `assembly/{stem}_CPL_POS.csv`).\n\
        3. Reference Drawings & 3D Check: inspect `drawings/*.pdf` and `3d/{stem}.step`.\n\n\
        PACKAGE CONTENTS:\n\
        {manifest_lines}\n\
        {warning_section}",
        ts = Utc::now().format("%Y-%m-%d %H:%M:%S UTC"),
    );
    fs::write(staging_root.join("FAB_README.txt"), readme)
        .map_err(|e| format!("Failed writing FAB_README.txt: {}", e))?;

    // 8. Package final archive to user-selected output_dir (Downloads) or <project_root>/fab_export
    let out_dir = match output_dir_opt {
        Some(dir) if !dir.as_os_str().is_empty() => dir.to_path_buf(),
        _ => project_root.join("fab_export"),
    };
    let zip_file_name = format!("{}_PCB_Fab_Package.zip", stem);
    let zip_path = out_dir.join(&zip_file_name);
    let included_files = zip_directory_contents(&staging_root, &zip_path)?;

    Ok(FabPackageExportResult {
        zip_path: zip_path.to_string_lossy().to_string(),
        zip_file_name,
        file_count: included_files.len(),
        gerber_file_count,
        copper_layers,
        board_width_mm,
        board_height_mm,
        component_count,
        included_files,
        warnings,
    })
}

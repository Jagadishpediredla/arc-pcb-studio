//! Pure-Rust RS-274X Gerber, Excellon 2 Drill, Pick-and-Place CPL, BOM, & ZIP Exporter.
//! Zero `kicad-cli` dependency — produces JLCPCB / PCBWay / OSH Park ready fabrication packages.

use super::super::fab_package::FabPackageExportResult;
use super::super::fab_package_csv::{
    build_grouped_fab_bom, collect_files_recursive, convert_kicad_pos_to_jlcpcb_cpl, csv_escape,
    sanitize_stem, zip_directory_contents,
};
use super::NATIVE_ENGINE_VERSION;
use crate::pcb::model::PcbBoard;
use crate::pcb::sexpr::parse_sexpr;
use chrono::Utc;
use std::collections::BTreeMap;
use std::fmt::Write as _;
use std::fs;
use std::path::{Path, PathBuf};
use uuid::Uuid;

struct StagingDirGuard(PathBuf);
impl Drop for StagingDirGuard {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn mm_to_gerber(v: f64) -> i64 {
    // FSLAX46Y46 -> 6 decimal places in mm (nanometers)
    (v * 1_000_000.0).round() as i64
}

fn gerber_ext(layer: &str) -> &'static str {
    match layer {
        "F.Cu" => "gtl",
        "B.Cu" => "gbl",
        "In1.Cu" => "g1",
        "In2.Cu" => "g2",
        "In3.Cu" => "g3",
        "In4.Cu" => "g4",
        "F.Mask" => "gts",
        "B.Mask" => "gbs",
        "F.Silkscreen" | "F.SilkS" => "gto",
        "B.Silkscreen" | "B.SilkS" => "gbo",
        "F.Paste" => "gtp",
        "B.Paste" => "gbp",
        "Edge.Cuts" => "gm1",
        _ => "gbr",
    }
}

fn pad_on_layer(layers: &[String], target: &str) -> bool {
    for l in layers {
        if l == target {
            return true;
        }
        if l == "*.Cu" && target.ends_with(".Cu") {
            return true;
        }
        if l == "*.Mask" && target.ends_with(".Mask") {
            return true;
        }
        if l == "*.Paste" && target.ends_with(".Paste") {
            return true;
        }
    }
    false
}

fn write_rs274x_layer(board: &PcbBoard, layer: &str) -> String {
    let mut apertures: BTreeMap<String, usize> = BTreeMap::new();
    let mut ap_defs: Vec<String> = Vec::new();
    let mut body = String::with_capacity(16 * 1024);

    let mut get_ap = |def_key: String, def_spec: String| -> usize {
        if let Some(&code) = apertures.get(&def_key) {
            return code;
        }
        let code = 10 + ap_defs.len();
        apertures.insert(def_key, code);
        ap_defs.push(format!("%ADD{}{}*%", code, def_spec));
        code
    };

    let is_cu = layer.ends_with(".Cu");

    // Note: Gerber Y axis is UP (opposite of KiCad Y-down); negate Y consistently.
    if layer == "Edge.Cuts" {
        for e in &board.edge_cuts {
            let sw = e.stroke_width.max(0.15);
            let ap = get_ap(format!("C_{:.4}", sw), format!("C,{:.6}", sw));
            let _ = writeln!(body, "D{}*", ap);
            if e.kind == "rect" {
                let x0 = mm_to_gerber(e.start.x);
                let y0 = mm_to_gerber(-e.start.y);
                let x1 = mm_to_gerber(e.end.x);
                let y1 = mm_to_gerber(-e.end.y);
                let _ = writeln!(body, "X{}Y{}D02*", x0, y0);
                let _ = writeln!(body, "X{}Y{}D01*", x1, y0);
                let _ = writeln!(body, "X{}Y{}D01*", x1, y1);
                let _ = writeln!(body, "X{}Y{}D01*", x0, y1);
                let _ = writeln!(body, "X{}Y{}D01*", x0, y0);
            } else {
                let _ = writeln!(body, "X{}Y{}D02*", mm_to_gerber(e.start.x), mm_to_gerber(-e.start.y));
                let _ = writeln!(body, "X{}Y{}D01*", mm_to_gerber(e.end.x), mm_to_gerber(-e.end.y));
            }
        }
    }

    if is_cu {
        // Copper Zones (G36..G37 filled regions)
        for z in &board.zones {
            if z.layer != layer || z.is_keepout {
                continue;
            }
            for poly in &z.filled_polygons {
                if poly.len() < 3 {
                    continue;
                }
                body.push_str("G36*\n");
                let first = poly[0];
                let _ = writeln!(body, "X{}Y{}D02*", mm_to_gerber(first.x), mm_to_gerber(-first.y));
                for p in poly.iter().skip(1) {
                    let _ = writeln!(body, "X{}Y{}D01*", mm_to_gerber(p.x), mm_to_gerber(-p.y));
                }
                let _ = writeln!(body, "X{}Y{}D01*", mm_to_gerber(first.x), mm_to_gerber(-first.y));
                body.push_str("G37*\n");
            }
        }

        // Tracks
        for seg in &board.segments {
            if seg.layer != layer {
                continue;
            }
            let w = seg.width.max(0.10);
            let ap = get_ap(format!("C_{:.4}", w), format!("C,{:.6}", w));
            let _ = writeln!(body, "D{}*", ap);
            let _ = writeln!(
                body,
                "X{}Y{}D02*\nX{}Y{}D01*",
                mm_to_gerber(seg.start.x),
                mm_to_gerber(-seg.start.y),
                mm_to_gerber(seg.end.x),
                mm_to_gerber(-seg.end.y)
            );
        }

        // Vias
        for v in &board.vias {
            let sz = v.size.max(0.30);
            let ap = get_ap(format!("C_{:.4}", sz), format!("C,{:.6}", sz));
            let _ = writeln!(body, "D{}*", ap);
            let _ = writeln!(
                body,
                "X{}Y{}D03*",
                mm_to_gerber(v.pos.x),
                mm_to_gerber(-v.pos.y)
            );
        }
    }

    // Pads on copper / mask / paste
    if is_cu || layer.ends_with(".Mask") || layer.ends_with(".Paste") {
        let swell = if layer.ends_with(".Mask") { 0.08 } else { 0.0 };
        for fp in &board.footprints {
            for pad in &fp.pads {
                if !pad_on_layer(&pad.layers, layer) {
                    continue;
                }
                let wc = fp.world_pad_center(pad);
                let total_rot = (fp.rotation + pad.rotation).rem_euclid(180.0);
                let swapped = (total_rot - 90.0).abs() < 45.0;
                let (pw, ph) = if swapped {
                    (pad.height + swell, pad.width + swell)
                } else {
                    (pad.width + swell, pad.height + swell)
                };
                let (key, spec) = if pad.shape == "circle" {
                    (format!("C_{:.4}", pw), format!("C,{:.6}", pw))
                } else if pad.shape == "oval" {
                    (format!("O_{:.4}x{:.4}", pw, ph), format!("O,{:.6}X{:.6}", pw, ph))
                } else {
                    (format!("R_{:.4}x{:.4}", pw, ph), format!("R,{:.6}X{:.6}", pw, ph))
                };
                let ap = get_ap(key, spec);
                let _ = writeln!(body, "D{}*", ap);
                let _ = writeln!(
                    body,
                    "X{}Y{}D03*",
                    mm_to_gerber(wc.x),
                    mm_to_gerber(-wc.y)
                );
            }
        }
    }

    // Silkscreen outlines
    if layer == "F.Silkscreen" || layer == "B.Silkscreen" || layer == "F.SilkS" || layer == "B.SilkS" {
        let want_front = layer.starts_with('F');
        let ap = get_ap("C_0.1500".into(), "C,0.150000".into());
        let _ = writeln!(body, "D{}*", ap);
        for fp in &board.footprints {
            let is_front = fp.layer != "B.Cu";
            if is_front != want_front {
                continue;
            }
            let hw = (fp.body_width.max(fp.courtyard_width * 0.85).max(0.8)) * 0.5;
            let hh = (fp.body_length.max(fp.courtyard_length * 0.85).max(0.8)) * 0.5;
            let c = [
                fp.world_point(fp.body_offset_x - hw, fp.body_offset_y - hh),
                fp.world_point(fp.body_offset_x + hw, fp.body_offset_y - hh),
                fp.world_point(fp.body_offset_x + hw, fp.body_offset_y + hh),
                fp.world_point(fp.body_offset_x - hw, fp.body_offset_y + hh),
            ];
            let _ = writeln!(body, "X{}Y{}D02*", mm_to_gerber(c[0].x), mm_to_gerber(-c[0].y));
            for p in [&c[1], &c[2], &c[3], &c[0]] {
                let _ = writeln!(body, "X{}Y{}D01*", mm_to_gerber(p.x), mm_to_gerber(-p.y));
            }
        }
    }

    let mut out = String::with_capacity(body.len() + 512);
    let _ = writeln!(out, "G04 ARC PCB Studio {} RS-274X Layer {}*", NATIVE_ENGINE_VERSION, layer);
    out.push_str("%FSLAX46Y46*%\n");
    out.push_str("%MOMM*%\n");
    out.push_str("%LPD*%\n");
    for def in ap_defs {
        out.push_str(&def);
        out.push('\n');
    }
    out.push_str("G01*\n");
    out.push_str(&body);
    out.push_str("M02*\n");
    out
}

fn write_excellon_drill(hits: &[(f64, f64, f64)], title: &str) -> String {
    let mut by_dia: BTreeMap<i64, Vec<(f64, f64)>> = BTreeMap::new();
    for &(x, y, d) in hits {
        let key = (d * 1000.0).round() as i64;
        if key <= 0 {
            continue;
        }
        by_dia.entry(key).or_default().push((x, y));
    }

    let mut out = String::new();
    out.push_str("M48\n");
    let _ = writeln!(out, "; {} ({})", title, NATIVE_ENGINE_VERSION);
    out.push_str("FMAT,2\n");
    out.push_str("METRIC,TZ\n");
    for (idx, (&dia_um, _)) in by_dia.iter().enumerate() {
        let _ = writeln!(out, "T{}C{:.4}", idx + 1, dia_um as f64 / 1000.0);
    }
    out.push_str("%\nG90\nG05\n");
    for (idx, (_, pts)) in by_dia.iter().enumerate() {
        let _ = writeln!(out, "T{}", idx + 1);
        for &(x, y) in pts {
            let _ = writeln!(out, "X{:.4}Y{:.4}", x, -y);
        }
    }
    out.push_str("T0\nM30\n");
    out
}

pub fn export_fabrication_package_native(
    project_root: &Path,
    pcb_path: &Path,
    _sch_path: Option<&Path>,
    output_dir_opt: Option<&Path>,
) -> Result<FabPackageExportResult, String> {
    if !pcb_path.is_file() {
        return Err(format!(
            "PCB file not found at {}. Generate or save the PCB layout before exporting.",
            pcb_path.display()
        ));
    }

    let raw = fs::read_to_string(pcb_path)
        .map_err(|e| format!("Failed reading PCB {}: {}", pcb_path.display(), e))?;
    let ast = parse_sexpr(&raw).map_err(|e| format!("Failed parsing PCB S-expr: {}", e))?;
    let board = PcbBoard::from_ast(&ast)?;

    let raw_stem = pcb_path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("pcb_project");
    let stem = sanitize_stem(raw_stem);

    let export_dir = output_dir_opt
        .map(PathBuf::from)
        .unwrap_or_else(|| project_root.join("fab_exports"));
    fs::create_dir_all(&export_dir)
        .map_err(|e| format!("Failed creating export directory {}: {}", export_dir.display(), e))?;

    let staging_dir = std::env::temp_dir().join(format!("arc_fab_native_{}", Uuid::new_v4()));
    let gerbers_dir = staging_dir.join("Gerbers_and_Drill");
    let assembly_dir = staging_dir.join("Assembly");
    let bom_dir = staging_dir.join("BOM");
    for d in [&gerbers_dir, &assembly_dir, &bom_dir] {
        fs::create_dir_all(d)
            .map_err(|e| format!("Failed creating staging dir {}: {}", d.display(), e))?;
    }
    let _guard = StagingDirGuard(staging_dir.clone());

    let mut copper_layers_list: Vec<String> = board
        .layers
        .iter()
        .filter(|l| l.canonical_name.ends_with(".Cu"))
        .map(|l| l.canonical_name.clone())
        .collect();
    if copper_layers_list.is_empty() {
        copper_layers_list = vec!["F.Cu".into(), "B.Cu".into()];
    }
    let copper_layers = copper_layers_list.len();

    let mut fab_layers = copper_layers_list;
    for l in ["F.Mask", "B.Mask", "F.Silkscreen", "B.Silkscreen", "F.Paste", "B.Paste", "Edge.Cuts"] {
        fab_layers.push(l.to_string());
    }

    for layer in &fab_layers {
        let content = write_rs274x_layer(&board, layer);
        let fname = format!("{}-{}.{}", stem, layer.replace('.', "_"), gerber_ext(layer));
        fs::write(gerbers_dir.join(fname), content)
            .map_err(|e| format!("Failed writing Gerber layer {}: {}", layer, e))?;
    }

    // Excellon PTH & NPTH drill files
    let mut pth_hits: Vec<(f64, f64, f64)> = Vec::new();
    let mut npth_hits: Vec<(f64, f64, f64)> = Vec::new();
    for v in &board.vias {
        if v.drill > 0.01 {
            pth_hits.push((v.pos.x, v.pos.y, v.drill));
        }
    }
    for fp in &board.footprints {
        for pad in &fp.pads {
            if let Some(d) = pad.drill_diameter {
                if d > 0.01 {
                    let wc = fp.world_pad_center(pad);
                    if pad.pad_type == "np_thru_hole" {
                        npth_hits.push((wc.x, wc.y, d));
                    } else {
                        pth_hits.push((wc.x, wc.y, d));
                    }
                }
            }
        }
    }
    fs::write(
        gerbers_dir.join(format!("{}-PTH.drl", stem)),
        write_excellon_drill(&pth_hits, "PTH Plated Drill"),
    )
    .map_err(|e| format!("Failed writing PTH drill file: {}", e))?;
    if !npth_hits.is_empty() {
        fs::write(
            gerbers_dir.join(format!("{}-NPTH.drl", stem)),
            write_excellon_drill(&npth_hits, "NPTH Non-Plated Drill"),
        )
        .map_err(|e| format!("Failed writing NPTH drill file: {}", e))?;
    }

    let mut gerber_list = Vec::new();
    let _ = collect_files_recursive(&gerbers_dir, &gerbers_dir, &mut gerber_list);
    let gerber_file_count = gerber_list.len();

    // Inner ready-to-upload flat Gerbers+Drill ZIP
    let inner_zip = staging_dir.join(format!("{}_gerbers_and_drill.zip", stem));
    let _ = zip_directory_contents(&gerbers_dir, &inner_zip);

    // Pick-and-Place CSV + JLCPCB CPL CSV
    let mut pos_csv = String::from("Ref,Val,Package,PosX,PosY,Rot,Side\n");
    let mut bom_csv = String::from("Reference,Value,Footprint,Layer\n");
    let mut comp_count = 0usize;
    for fp in &board.footprints {
        if fp.exclude_from_pos_or_bom || fp.reference.trim().is_empty() || fp.reference.starts_with('#') {
            continue;
        }
        comp_count += 1;
        let side = if fp.layer == "B.Cu" { "bottom" } else { "top" };
        let _ = writeln!(
            pos_csv,
            "{},{},{},{:.4},{:.4},{:.2},{}",
            csv_escape(&fp.reference),
            csv_escape(&fp.value),
            csv_escape(&fp.library_link),
            fp.x,
            -fp.y,
            fp.kicad_ccw_rotation_deg(),
            side
        );
        let _ = writeln!(
            bom_csv,
            "{},{},{},{}",
            csv_escape(&fp.reference),
            csv_escape(&fp.value),
            csv_escape(&fp.library_link),
            side
        );
    }

    fs::write(assembly_dir.join(format!("{}_CPL_POS.csv", stem)), &pos_csv)
        .map_err(|e| format!("Failed writing CPL POS CSV: {}", e))?;
    if let Some((jlcpcb_cpl, _)) = convert_kicad_pos_to_jlcpcb_cpl(&pos_csv) {
        let _ = fs::write(assembly_dir.join(format!("{}_CPL_JLCPCB.csv", stem)), jlcpcb_cpl);
    }

    fs::write(bom_dir.join(format!("{}_BOM.csv", stem)), &bom_csv)
        .map_err(|e| format!("Failed writing BOM CSV: {}", e))?;
    if let Some(grouped) = build_grouped_fab_bom(&bom_csv) {
        let _ = fs::write(bom_dir.join(format!("{}_BOM_Grouped.csv", stem)), grouped);
    }

    let bw = board.board_width_mm();
    let bh = board.board_height_mm();
    let readme = format!(
        "ARC PCB Studio — Standalone Fabrication & Assembly Package\n\
         ==========================================================\n\
         Project:          {}\n\
         Exported (UTC):   {}\n\
         Generator:        {} (Zero external CLI dependencies)\n\
         Copper Layers:    {}\n\
         Board Size:       {:.2} mm x {:.2} mm\n\
         Components:       {}\n\
         Gerber/Drill:     {} files (also bundled flat in {}_gerbers_and_drill.zip)\n",
        stem,
        Utc::now().to_rfc3339(),
        NATIVE_ENGINE_VERSION,
        copper_layers,
        bw,
        bh,
        comp_count,
        gerber_file_count,
        stem
    );
    let _ = fs::write(staging_dir.join("FAB_README.txt"), readme);

    let stamp = Utc::now().format("%Y%m%d_%H%M%S");
    let zip_file_name = format!("{}_fab_package_{}.zip", stem, stamp);
    let zip_path = export_dir.join(&zip_file_name);
    let included_files = zip_directory_contents(&staging_dir, &zip_path)?;

    Ok(FabPackageExportResult {
        zip_path: zip_path.to_string_lossy().to_string(),
        zip_file_name,
        file_count: included_files.len(),
        gerber_file_count,
        copper_layers,
        board_width_mm: if bw > 0.0 { Some(bw) } else { None },
        board_height_mm: if bh > 0.0 { Some(bh) } else { None },
        component_count: comp_count,
        included_files,
        warnings: Vec::new(),
    })
}

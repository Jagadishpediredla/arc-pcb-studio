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
fn load_pcb_board(pcb_path: &Path) -> Result<(PcbBoard, String), String> {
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
    Ok((board, sanitize_stem(raw_stem)))
}

fn collect_drill_hits(board: &PcbBoard) -> (Vec<(f64, f64, f64)>, Vec<(f64, f64, f64)>) {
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
    (pth_hits, npth_hits)
}

/// Pure-Rust standalone RS-274X Gerber export for individual `ecad_export` (`target: "gerbers"`).
pub fn export_gerbers_native(
    pcb_path: &Path,
    out_dir: &Path,
    requested_layers: &[String],
) -> Result<Vec<String>, String> {
    let (board, stem) = load_pcb_board(pcb_path)?;
    fs::create_dir_all(out_dir)
        .map_err(|e| format!("Failed creating gerber output dir {}: {}", out_dir.display(), e))?;

    let layers: Vec<String> = if !requested_layers.is_empty() {
        requested_layers.to_vec()
    } else {
        let mut copper_layers: Vec<String> = board
            .layers
            .iter()
            .filter(|l| l.canonical_name.ends_with(".Cu"))
            .map(|l| l.canonical_name.clone())
            .collect();
        if copper_layers.is_empty() {
            copper_layers = vec!["F.Cu".into(), "B.Cu".into()];
        }
        for l in [
            "F.Mask",
            "B.Mask",
            "F.Silkscreen",
            "B.Silkscreen",
            "F.Paste",
            "B.Paste",
            "Edge.Cuts",
        ] {
            copper_layers.push(l.to_string());
        }
        copper_layers
    };

    let mut files = Vec::with_capacity(layers.len());
    for layer in &layers {
        let content = write_rs274x_layer(&board, layer);
        let fname = format!("{}-{}.{}", stem, layer.replace('.', "_"), gerber_ext(layer));
        let path = out_dir.join(fname);
        fs::write(&path, content)
            .map_err(|e| format!("Failed writing Gerber layer {}: {}", layer, e))?;
        files.push(path.to_string_lossy().to_string());
    }
    Ok(files)
}

/// Pure-Rust standalone Excellon 2 drill export for `ecad_export` (`target: "drill"`).
pub fn export_drill_native(pcb_path: &Path, out_dir: &Path) -> Result<Vec<String>, String> {
    let (board, stem) = load_pcb_board(pcb_path)?;
    fs::create_dir_all(out_dir)
        .map_err(|e| format!("Failed creating drill output dir {}: {}", out_dir.display(), e))?;

    let (pth_hits, npth_hits) = collect_drill_hits(&board);
    let mut files = Vec::new();

    let pth_path = out_dir.join(format!("{}-PTH.drl", stem));
    fs::write(&pth_path, write_excellon_drill(&pth_hits, "PTH Plated Drill"))
        .map_err(|e| format!("Failed writing PTH drill file: {}", e))?;
    files.push(pth_path.to_string_lossy().to_string());

    if !npth_hits.is_empty() {
        let npth_path = out_dir.join(format!("{}-NPTH.drl", stem));
        fs::write(&npth_path, write_excellon_drill(&npth_hits, "NPTH Non-Plated Drill"))
            .map_err(|e| format!("Failed writing NPTH drill file: {}", e))?;
        files.push(npth_path.to_string_lossy().to_string());
    }
    Ok(files)
}

/// Pure-Rust standalone Pick-and-Place CSV + JLCPCB CPL export for `ecad_export` (`target: "pos_csv"`).
pub fn export_pos_csv_native(pcb_path: &Path, out_dir: &Path) -> Result<Vec<String>, String> {
    let (board, _stem) = load_pcb_board(pcb_path)?;
    fs::create_dir_all(out_dir)
        .map_err(|e| format!("Failed creating POS output dir {}: {}", out_dir.display(), e))?;

    let mut pos_csv = String::from("Ref,Val,Package,PosX,PosY,Rot,Side\n");
    for fp in &board.footprints {
        if fp.exclude_from_pos_or_bom
            || fp.reference.trim().is_empty()
            || fp.reference.starts_with('#')
        {
            continue;
        }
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
    }

    let pos_path = out_dir.join("positions.csv");
    fs::write(&pos_path, &pos_csv).map_err(|e| format!("Failed writing positions.csv: {}", e))?;
    let mut files = vec![pos_path.to_string_lossy().to_string()];

    if let Some((jlcpcb_cpl, _)) = convert_kicad_pos_to_jlcpcb_cpl(&pos_csv) {
        let jlc_path = out_dir.join("positions_jlcpcb.csv");
        if fs::write(&jlc_path, jlcpcb_cpl).is_ok() {
            files.push(jlc_path.to_string_lossy().to_string());
        }
    }
    Ok(files)
}

/// Pure-Rust standalone BOM CSV + Grouped BOM export for `ecad_export` (`target: "bom_csv"`).
pub fn export_bom_csv_native(
    sch_path: Option<&Path>,
    pcb_path: Option<&Path>,
    out_dir: &Path,
) -> Result<Vec<String>, String> {
    fs::create_dir_all(out_dir)
        .map_err(|e| format!("Failed creating BOM output dir {}: {}", out_dir.display(), e))?;

    let mut bom_csv = String::new();
    let mut row_count = 0usize;

    if let Some(sch) = sch_path {
        if sch.is_file() {
            if let Ok(netlist) = super::netlist_erc::extract_netlist_native(sch) {
                bom_csv.push_str("Reference,Value,Footprint,LibId,Sheet\n");
                for c in &netlist.components {
                    let rf = c.reference.trim();
                    if rf.is_empty() || rf.starts_with('#') {
                        continue;
                    }
                    let _ = writeln!(
                        bom_csv,
                        "{},{},{},{},{}",
                        csv_escape(rf),
                        csv_escape(&c.value),
                        csv_escape(&c.footprint),
                        csv_escape(&c.lib_id),
                        csv_escape(&c.sheet_path)
                    );
                    row_count += 1;
                }
            }
        }
    }

    if row_count == 0 {
        if let Some(pcb) = pcb_path {
            if let Ok((board, _)) = load_pcb_board(pcb) {
                bom_csv.clear();
                bom_csv.push_str("Reference,Value,Footprint,Layer\n");
                for fp in &board.footprints {
                    if fp.exclude_from_pos_or_bom
                        || fp.reference.trim().is_empty()
                        || fp.reference.starts_with('#')
                    {
                        continue;
                    }
                    let side = if fp.layer == "B.Cu" { "bottom" } else { "top" };
                    let _ = writeln!(
                        bom_csv,
                        "{},{},{},{}",
                        csv_escape(&fp.reference),
                        csv_escape(&fp.value),
                        csv_escape(&fp.library_link),
                        side
                    );
                    row_count += 1;
                }
            }
        }
    }

    if row_count == 0 {
        return Err("No bill-of-materials components found in schematic or PCB".to_string());
    }

    let bom_path = out_dir.join("bom.csv");
    fs::write(&bom_path, &bom_csv).map_err(|e| format!("Failed writing bom.csv: {}", e))?;
    let mut files = vec![bom_path.to_string_lossy().to_string()];

    if let Some(grouped) = build_grouped_fab_bom(&bom_csv) {
        let grp_path = out_dir.join("bom_grouped.csv");
        if fs::write(&grp_path, grouped).is_ok() {
            files.push(grp_path.to_string_lossy().to_string());
        }
    }
    Ok(files)
}

struct StepWriter {
    next_id: usize,
    data: String,
    solid_ids: Vec<usize>,
}

impl StepWriter {
    fn new() -> Self {
        Self {
            next_id: 1,
            data: String::with_capacity(64 * 1024),
            solid_ids: Vec::new(),
        }
    }

    fn emit(&mut self, body: &str) -> usize {
        let id = self.next_id;
        self.next_id += 1;
        let _ = writeln!(self.data, "#{}={};", id, body);
        id
    }

    fn clean_str(raw: &str) -> String {
        raw.chars()
            .filter(|c| c.is_ascii() && !c.is_control())
            .map(|c| if c == '\'' { '_' } else { c })
            .collect()
    }

    fn add_oriented_box(
        &mut self,
        name: &str,
        cx: f64,
        cy: f64,
        z0: f64,
        z1: f64,
        width: f64,
        length: f64,
        rot_ccw_rad: f64,
    ) {
        let hw = (width * 0.5).max(0.15);
        let hl = (length * 0.5).max(0.15);
        let z_lo = z0.min(z1);
        let z_hi = z0.max(z1).max(z_lo + 0.1);
        let ca = rot_ccw_rad.cos();
        let sa = rot_ccw_rad.sin();

        let ux = (ca, sa, 0.0_f64);
        let uy = (-sa, ca, 0.0_f64);
        let uz = (0.0_f64, 0.0_f64, 1.0_f64);

        let pt = |lx: f64, ly: f64, z: f64| -> (f64, f64, f64) {
            (cx + lx * ca - ly * sa, cy + lx * sa + ly * ca, z)
        };

        let coords = [
            pt(-hw, -hl, z_lo), // 0
            pt(hw, -hl, z_lo),  // 1
            pt(hw, hl, z_lo),   // 2
            pt(-hw, hl, z_lo),  // 3
            pt(-hw, -hl, z_hi), // 4
            pt(hw, -hl, z_hi),  // 5
            pt(hw, hl, z_hi),   // 6
            pt(-hw, hl, z_hi),  // 7
        ];

        let mut cp_ids = [0usize; 8];
        let mut vp_ids = [0usize; 8];
        for i in 0..8 {
            let (x, y, z) = coords[i];
            cp_ids[i] = self.emit(&format!("CARTESIAN_POINT('',({:.4},{:.4},{:.4}))", x, y, z));
            vp_ids[i] = self.emit(&format!("VERTEX_POINT('',#{})", cp_ids[i]));
        }

        let edge_pairs: [(usize, usize); 12] = [
            (0, 1),
            (1, 2),
            (2, 3),
            (3, 0),
            (4, 5),
            (5, 6),
            (6, 7),
            (7, 4),
            (0, 4),
            (1, 5),
            (2, 6),
            (3, 7),
        ];

        let mut ec_ids = [0usize; 12];
        for (idx, &(a, b)) in edge_pairs.iter().enumerate() {
            let pa = coords[a];
            let pb = coords[b];
            let dx = pb.0 - pa.0;
            let dy = pb.1 - pa.1;
            let dz = pb.2 - pa.2;
            let len = (dx * dx + dy * dy + dz * dz).sqrt().max(1e-6);
            let dir_id = self.emit(&format!(
                "DIRECTION('',({:.6},{:.6},{:.6}))",
                dx / len,
                dy / len,
                dz / len
            ));
            let vec_id = self.emit(&format!("VECTOR('',#{},{:.4})", dir_id, len));
            let line_id = self.emit(&format!("LINE('',#{},#{})", cp_ids[a], vec_id));
            ec_ids[idx] = self.emit(&format!(
                "EDGE_CURVE('',#{},#{},#{},.T.)",
                vp_ids[a], vp_ids[b], line_id
            ));
        }

        let faces: [(usize, (f64, f64, f64), (f64, f64, f64), [(usize, bool); 4]); 6] = [
            // Bottom (-Z): 0->3->2->1->0
            (0, (0.0, 0.0, -1.0), ux, [(3, false), (2, false), (1, false), (0, false)]),
            // Top (+Z): 4->5->6->7->4
            (4, uz, ux, [(4, true), (5, true), (6, true), (7, true)]),
            // Front (-uy): 0->1->5->4->0
            (0, (-uy.0, -uy.1, 0.0), ux, [(0, true), (9, true), (4, false), (8, false)]),
            // Right (+ux): 1->2->6->5->1
            (1, ux, uy, [(1, true), (10, true), (5, false), (9, false)]),
            // Back (+uy): 2->3->7->6->2
            (2, uy, (-ux.0, -ux.1, 0.0), [(2, true), (11, true), (6, false), (10, false)]),
            // Left (-ux): 3->0->4->7->3
            (3, (-ux.0, -ux.1, 0.0), (-uy.0, -uy.1, 0.0), [(3, true), (8, true), (7, false), (11, false)]),
        ];

        let mut face_ids = Vec::with_capacity(6);
        for (orig_v, norm, refd, loop_edges) in faces {
            let n_id = self.emit(&format!("DIRECTION('',({:.6},{:.6},{:.6}))", norm.0, norm.1, norm.2));
            let r_id = self.emit(&format!("DIRECTION('',({:.6},{:.6},{:.6}))", refd.0, refd.1, refd.2));
            let ax_id = self.emit(&format!(
                "AXIS2_PLACEMENT_3D('',#{},#{},#{})",
                cp_ids[orig_v], n_id, r_id
            ));
            let pl_id = self.emit(&format!("PLANE('',#{})", ax_id));
            let mut oe_list = Vec::with_capacity(4);
            for (e_idx, fwd) in loop_edges {
                let flag = if fwd { ".T." } else { ".F." };
                let oe_id = self.emit(&format!("ORIENTED_EDGE('',*,*,#{},{})", ec_ids[e_idx], flag));
                oe_list.push(format!("#{}", oe_id));
            }
            let el_id = self.emit(&format!("EDGE_LOOP('',({}))", oe_list.join(",")));
            let fb_id = self.emit(&format!("FACE_OUTER_BOUND('',#{},.T.)", el_id));
            let af_id = self.emit(&format!("ADVANCED_FACE('',(#{}),#{},.T.)", fb_id, pl_id));
            face_ids.push(format!("#{}", af_id));
        }

        let shell_id = self.emit(&format!("CLOSED_SHELL('',({}))", face_ids.join(",")));
        let clean_name = Self::clean_str(name);
        let solid_id = self.emit(&format!("MANIFOLD_SOLID_BREP('{}',#{})", clean_name, shell_id));
        self.solid_ids.push(solid_id);
    }

    fn finish(mut self, project_name: &str) -> String {
        let clean_proj = Self::clean_str(project_name);
        let origin = self.emit("CARTESIAN_POINT('',(0.0,0.0,0.0))");
        let dir_z = self.emit("DIRECTION('',(0.0,0.0,1.0))");
        let dir_x = self.emit("DIRECTION('',(1.0,0.0,0.0))");
        let axis_w = self.emit(&format!("AXIS2_PLACEMENT_3D('',#{},#{},#{})", origin, dir_z, dir_x));

        let app_ctx = self.emit("APPLICATION_CONTEXT('automotive design')");
        let _app_proto = self.emit(&format!(
            "APPLICATION_PROTOCOL_DEFINITION('international standard','automotive_design',2000,#{})",
            app_ctx
        ));
        let prod_ctx = self.emit(&format!("PRODUCT_CONTEXT('',#{},'mechanical')", app_ctx));
        let prod = self.emit(&format!(
            "PRODUCT('{}','{}','',(#{}))",
            clean_proj, clean_proj, prod_ctx
        ));
        let pdf = self.emit(&format!("PRODUCT_DEFINITION_FORMATION('','',#{})", prod));
        let pdc = self.emit(&format!(
            "PRODUCT_DEFINITION_CONTEXT('part definition',#{},'design')",
            app_ctx
        ));
        let pd = self.emit(&format!("PRODUCT_DEFINITION('design','',#{},#{})", pdf, pdc));
        let pds = self.emit(&format!("PRODUCT_DEFINITION_SHAPE('','',#{})", pd));

        let u_len = self.emit("(LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT(.MILLI.,.METRE.))");
        let u_ang = self.emit("(NAMED_UNIT(*)PLANE_ANGLE_UNIT()SI_UNIT($,.RADIAN.))");
        let u_sa = self.emit("(NAMED_UNIT(*)SI_UNIT($,.STERADIAN.)SOLID_ANGLE_UNIT())");
        let unc = self.emit(&format!(
            "UNCERTAINTY_MEASURE_WITH_UNIT(LENGTH_MEASURE(0.01),#{},'distance_accuracy_value','confusion accuracy')",
            u_len
        ));
        let ctx = self.emit(&format!(
            "(GEOMETRIC_REPRESENTATION_CONTEXT(3)GLOBAL_UNCERTAINTY_ASSIGNED_CONTEXT((#{}))GLOBAL_UNIT_ASSIGNED_CONTEXT((#{},#{},#{}))REPRESENTATION_CONTEXT('Context #1','3D Context with UNIT and UNCERTAINTY'))",
            unc, u_len, u_ang, u_sa
        ));

        let mut rep_items = vec![format!("#{}", axis_w)];
        for sid in &self.solid_ids {
            rep_items.push(format!("#{}", sid));
        }
        let abrep = self.emit(&format!(
            "ADVANCED_BREP_SHAPE_REPRESENTATION('{}',({}),#{})",
            clean_proj,
            rep_items.join(","),
            ctx
        ));
        let _sdr = self.emit(&format!("SHAPE_DEFINITION_REPRESENTATION(#{},#{})", pds, abrep));

        let ts = Utc::now().format("%Y-%m-%dT%H:%M:%S");
        format!(
            "ISO-10303-21;\n\
             HEADER;\n\
             FILE_DESCRIPTION(('ARC PCB Studio Standalone 3D STEP Export'),'2;1');\n\
             FILE_NAME('{}.step','{}',('ARC PCB Studio'),('ARC ECAD'),'{}','','');\n\
             FILE_SCHEMA(('AUTOMOTIVE_DESIGN {{ 1 0 10303 214 1 1 1 1 }}'));\n\
             ENDSEC;\n\
             DATA;\n\
             {}\
             ENDSEC;\n\
             END-ISO-10303-21;\n",
            clean_proj, ts, NATIVE_ENGINE_VERSION, self.data
        )
    }
}

/// Pure-Rust standalone ISO-10303-21 STEP AP214 mechanical 3D export (`target: "step"`).
pub fn export_step_native(pcb_path: &Path, out_dir: &Path) -> Result<Vec<String>, String> {
    let (board, stem) = load_pcb_board(pcb_path)?;
    fs::create_dir_all(out_dir)
        .map_err(|e| format!("Failed creating STEP output dir {}: {}", out_dir.display(), e))?;

    let mut min_x = f64::INFINITY;
    let mut max_x = f64::NEG_INFINITY;
    let mut min_y = f64::INFINITY;
    let mut max_y = f64::NEG_INFINITY;
    for e in &board.edge_cuts {
        min_x = min_x.min(e.start.x).min(e.end.x);
        max_x = max_x.max(e.start.x).max(e.end.x);
        min_y = min_y.min(e.start.y).min(e.end.y);
        max_y = max_y.max(e.start.y).max(e.end.y);
    }
    if min_x.is_infinite() || max_x.is_infinite() || min_y.is_infinite() || max_y.is_infinite() {
        min_x = 0.0;
        max_x = board.board_width_mm().max(10.0);
        min_y = 0.0;
        max_y = board.board_height_mm().max(10.0);
    }

    let bw = (max_x - min_x).abs().max(5.0);
    let bh = (max_y - min_y).abs().max(5.0);
    let board_cx = (min_x + max_x) * 0.5;
    let board_cy_cad = -((min_y + max_y) * 0.5);
    let thickness = if board.board_thickness_mm > 0.1 {
        board.board_thickness_mm
    } else {
        1.6
    };

    let mut writer = StepWriter::new();
    // PCB FR-4 Substrate solid
    writer.add_oriented_box(
        &format!("{}_PCB_Substrate", stem),
        board_cx,
        board_cy_cad,
        0.0,
        thickness,
        bw,
        bh,
        0.0,
    );

    // Placed component mechanical envelopes
    for fp in &board.footprints {
        if fp.exclude_from_pos_or_bom
            || fp.reference.trim().is_empty()
            || fp.reference.starts_with('#')
        {
            continue;
        }
        let comp_w = fp.body_width.max(fp.courtyard_width * 0.8).max(0.8);
        let comp_l = fp.body_length.max(fp.courtyard_length * 0.8).max(0.8);
        let comp_h = if fp.body_height > 0.15 {
            fp.body_height
        } else {
            1.2
        };
        let wc = fp.world_point(fp.body_offset_x, fp.body_offset_y);
        let is_bottom = fp.layer == "B.Cu";
        let (z0, z1) = if is_bottom {
            (-comp_h, 0.0)
        } else {
            (thickness, thickness + comp_h)
        };
        // KiCad Y-down CW rotation `fp.rotation` corresponds to CCW rotation `fp.rotation` in Y-up CAD
        let rot_ccw_rad = (-fp.rotation).to_radians();
        let label = format!("{}_{}", fp.reference, fp.value);
        writer.add_oriented_box(&label, wc.x, -wc.y, z0, z1, comp_w, comp_l, rot_ccw_rad);
    }

    let step_content = writer.finish(&stem);
    let out_step = out_dir.join(format!("{}.step", stem));
    fs::write(&out_step, step_content)
        .map_err(|e| format!("Failed writing STEP file {}: {}", out_step.display(), e))?;
    Ok(vec![out_step.to_string_lossy().to_string()])
}

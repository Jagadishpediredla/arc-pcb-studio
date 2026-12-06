//! Pure-Rust Schematic SVG & Multi-Layer PCB 2D SVG Renderers.
//! Zero `kicad-cli` dependency — renders crisp KiCad-grade SVGs directly from
//! `.kicad_sch` and `.kicad_pcb` S-expressions in milliseconds.

use super::super::cache::{check_cached_artifacts, compute_revision_hash, write_manifest};
use super::super::render::EcadRenderResult;
use super::super::sym_lib::{arg_str, as_f64, head_name, list_items, nth_val};
use super::NATIVE_ENGINE_VERSION;
use crate::pcb::model::{FootprintSemantic, PcbBoard};
use crate::pcb::sexpr::parse_sexpr;
use lexpr::Value;
use std::collections::{BTreeMap, HashMap};
use std::fmt::Write as _;
use std::fs;
use std::path::{Path, PathBuf};

fn xml_escape(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&apos;")
}

// ============================================================================
// 1. PURE-RUST SCHEMATIC SVG RENDERER
// ============================================================================

#[derive(Clone, Default)]
struct LibSymbolGraphics {
    rects: Vec<(f64, f64, f64, f64, bool)>,
    polylines: Vec<(Vec<(f64, f64)>, bool)>,
    circles: Vec<(f64, f64, f64, bool)>,
    arcs: Vec<((f64, f64), (f64, f64), (f64, f64))>,
    pins: Vec<LibPin>,
}

#[derive(Clone)]
struct LibPin {
    x: f64,
    y: f64,
    angle: f64,
    length: f64,
    name: String,
    number: String,
    hide: bool,
}

fn parse_pts(node: &Value) -> Vec<(f64, f64)> {
    let mut out = Vec::new();
    if let Some(items) = list_items(node) {
        for it in items.iter().skip(1) {
            if head_name(it) == Some("xy") {
                if let (Some(x), Some(y)) = (nth_val(it, 1).and_then(as_f64), nth_val(it, 2).and_then(as_f64)) {
                    out.push((x, y));
                }
            }
        }
    }
    out
}

fn has_fill_bg(node: &Value) -> bool {
    if let Some(items) = list_items(node) {
        for it in items.iter().skip(1) {
            if head_name(it) == Some("fill") {
                if let Some(fi) = list_items(it) {
                    for sub in fi.iter().skip(1) {
                        if head_name(sub) == Some("type") {
                            if let Some(t) = arg_str(sub, 1) {
                                return t == "background" || t == "outline" || t == "color";
                            }
                        }
                    }
                }
            }
        }
    }
    false
}

fn collect_lib_symbol_graphics(sym_node: &Value, out: &mut LibSymbolGraphics) {
    let Some(items) = list_items(sym_node) else {
        return;
    };
    for child in items.iter().skip(1) {
        match head_name(child) {
            Some("symbol") => collect_lib_symbol_graphics(child, out),
            Some("rectangle") => {
                let mut sx = 0.0;
                let mut sy = 0.0;
                let mut ex = 0.0;
                let mut ey = 0.0;
                if let Some(ri) = list_items(child) {
                    for sub in ri.iter().skip(1) {
                        if head_name(sub) == Some("start") {
                            sx = nth_val(sub, 1).and_then(as_f64).unwrap_or(0.0);
                            sy = nth_val(sub, 2).and_then(as_f64).unwrap_or(0.0);
                        } else if head_name(sub) == Some("end") {
                            ex = nth_val(sub, 1).and_then(as_f64).unwrap_or(0.0);
                            ey = nth_val(sub, 2).and_then(as_f64).unwrap_or(0.0);
                        }
                    }
                }
                out.rects.push((sx, sy, ex, ey, has_fill_bg(child)));
            }
            Some("polyline") => {
                if let Some(pi) = list_items(child) {
                    for sub in pi.iter().skip(1) {
                        if head_name(sub) == Some("pts") {
                            let pts = parse_pts(sub);
                            if pts.len() >= 2 {
                                out.polylines.push((pts, has_fill_bg(child)));
                            }
                        }
                    }
                }
            }
            Some("circle") => {
                let mut cx = 0.0;
                let mut cy = 0.0;
                let mut r = 0.0;
                if let Some(ci) = list_items(child) {
                    for sub in ci.iter().skip(1) {
                        if head_name(sub) == Some("center") {
                            cx = nth_val(sub, 1).and_then(as_f64).unwrap_or(0.0);
                            cy = nth_val(sub, 2).and_then(as_f64).unwrap_or(0.0);
                        } else if head_name(sub) == Some("radius") {
                            r = nth_val(sub, 1).and_then(as_f64).unwrap_or(0.0);
                        }
                    }
                }
                if r > 0.0 {
                    out.circles.push((cx, cy, r, has_fill_bg(child)));
                }
            }
            Some("arc") => {
                let mut s = (0.0, 0.0);
                let mut m = (0.0, 0.0);
                let mut e = (0.0, 0.0);
                if let Some(ai) = list_items(child) {
                    for sub in ai.iter().skip(1) {
                        if head_name(sub) == Some("start") {
                            s = (
                                nth_val(sub, 1).and_then(as_f64).unwrap_or(0.0),
                                nth_val(sub, 2).and_then(as_f64).unwrap_or(0.0),
                            );
                        } else if head_name(sub) == Some("mid") {
                            m = (
                                nth_val(sub, 1).and_then(as_f64).unwrap_or(0.0),
                                nth_val(sub, 2).and_then(as_f64).unwrap_or(0.0),
                            );
                        } else if head_name(sub) == Some("end") {
                            e = (
                                nth_val(sub, 1).and_then(as_f64).unwrap_or(0.0),
                                nth_val(sub, 2).and_then(as_f64).unwrap_or(0.0),
                            );
                        }
                    }
                }
                out.arcs.push((s, m, e));
            }
            Some("pin") => {
                let mut x = 0.0;
                let mut y = 0.0;
                let mut angle = 0.0;
                let mut length = 2.54;
                let mut name = String::new();
                let mut number = String::new();
                let mut hide = false;
                if let Some(pi) = list_items(child) {
                    for sub in pi.iter().skip(1) {
                        match head_name(sub) {
                            Some("at") => {
                                x = nth_val(sub, 1).and_then(as_f64).unwrap_or(0.0);
                                y = nth_val(sub, 2).and_then(as_f64).unwrap_or(0.0);
                                angle = nth_val(sub, 3).and_then(as_f64).unwrap_or(0.0);
                            }
                            Some("length") => {
                                length = nth_val(sub, 1).and_then(as_f64).unwrap_or(2.54);
                            }
                            Some("name") => {
                                name = arg_str(sub, 1).unwrap_or("").to_string();
                            }
                            Some("number") => {
                                number = arg_str(sub, 1).unwrap_or("").to_string();
                            }
                            Some("hide") => {
                                if arg_str(sub, 1).map(|v| v != "no").unwrap_or(true) {
                                    hide = true;
                                }
                            }
                            _ => {
                                if sub.as_symbol() == Some("hide") {
                                    hide = true;
                                }
                            }
                        }
                    }
                }
                out.pins.push(LibPin {
                    x,
                    y,
                    angle,
                    length,
                    name,
                    number,
                    hide,
                });
            }
            _ => {}
        }
    }
}

fn paper_size_mm(paper: &str) -> (f64, f64) {
    match paper.trim() {
        "A4" => (297.0, 210.0),
        "A3" => (420.0, 297.0),
        "A2" => (594.0, 420.0),
        "A1" => (841.0, 594.0),
        "A" | "USLetter" => (279.4, 215.9),
        "B" | "USLedger" => (431.8, 279.4),
        _ => (297.0, 210.0),
    }
}

/// Transforms a KiCad lib_symbol local point (Y-up) into schematic sheet space (Y-down).
fn transform_lib_pt(
    lx: f64,
    ly: f64,
    sx: f64,
    sy: f64,
    angle_deg: f64,
    mirror_x: bool,
    mirror_y: bool,
) -> (f64, f64) {
    // KiCad lib_symbols use Y-up; schematic coordinates are Y-down
    let mut px = lx;
    let mut py = -ly;
    if mirror_x {
        py = -py;
    }
    if mirror_y {
        px = -px;
    }
    // KiCad symbol rotation is CCW in schematic screen coordinates -> standard -angle in Y-down
    let rad = (-angle_deg).to_radians();
    let cos = rad.cos();
    let sin = rad.sin();
    let rx = px * cos - py * sin;
    let ry = px * sin + py * cos;
    (sx + rx, sy + ry)
}

fn render_single_schematic_svg(
    sch_path: &Path,
    theme: Option<&str>,
    exclude_drawing_sheet: bool,
    transparent_background: bool,
) -> Result<String, String> {
    let raw = fs::read_to_string(sch_path)
        .map_err(|e| format!("Failed reading schematic {}: {}", sch_path.display(), e))?;
    let ast: Value = lexpr::from_str(&raw)
        .map_err(|e| format!("Failed parsing schematic S-expr {}: {}", sch_path.display(), e))?;
    let items = list_items(&ast).ok_or("Invalid .kicad_sch root S-expression")?;

    let is_dark = theme
        .map(|t| t.to_ascii_lowercase().contains("dark") || t.to_ascii_lowercase().contains("arc"))
        .unwrap_or(false);

    let bg_color = if is_dark { "#12151D" } else { "#FFFFFF" };
    let body_fill = if is_dark { "#1C2331" } else { "#FFFFC2" };
    let body_stroke = if is_dark { "#E87D7D" } else { "#840000" };
    let pin_color = if is_dark { "#F87171" } else { "#840000" };
    let wire_color = if is_dark { "#34D399" } else { "#008400" };
    let bus_color = if is_dark { "#60A5FA" } else { "#000084" };
    let label_color = if is_dark { "#93C5FD" } else { "#000084" };
    let ref_color = if is_dark { "#38BDF8" } else { "#006464" };
    let val_color = if is_dark { "#CBD5E1" } else { "#004080" };
    let sheet_border = if is_dark { "#334155" } else { "#840000" };
    let nc_color = if is_dark { "#F59E0B" } else { "#000084" };

    let mut paper = "A4".to_string();
    let file_name = sch_path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("schematic.kicad_sch")
        .to_string();
    let mut title = sch_path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("Schematic")
        .to_string();
    let mut tb_date = String::new();
    let mut tb_rev = String::new();
    let mut tb_company = String::new();
    let mut lib_map: HashMap<String, LibSymbolGraphics> = HashMap::new();

    for node in items.iter().skip(1) {
        match head_name(node) {
            Some("paper") => {
                if let Some(p) = arg_str(node, 1) {
                    paper = p.to_string();
                }
            }
            Some("title_block") => {
                if let Some(ti) = list_items(node) {
                    for sub in ti.iter().skip(1) {
                        match head_name(sub) {
                            Some("title") => {
                                if let Some(t) = arg_str(sub, 1) {
                                    if !t.trim().is_empty() {
                                        title = t.to_string();
                                    }
                                }
                            }
                            Some("date") => {
                                if let Some(v) = arg_str(sub, 1) {
                                    tb_date = v.to_string();
                                }
                            }
                            Some("rev") => {
                                if let Some(v) = arg_str(sub, 1) {
                                    tb_rev = v.to_string();
                                }
                            }
                            Some("company") => {
                                if let Some(v) = arg_str(sub, 1) {
                                    tb_company = v.to_string();
                                }
                            }
                            _ => {}
                        }
                    }
                }
            }
            Some("lib_symbols") => {
                if let Some(ls) = list_items(node) {
                    for sym in ls.iter().skip(1) {
                        if head_name(sym) == Some("symbol") {
                            if let Some(id) = arg_str(sym, 1) {
                                let mut g = LibSymbolGraphics::default();
                                collect_lib_symbol_graphics(sym, &mut g);
                                lib_map.insert(id.to_string(), g);
                            }
                        }
                    }
                }
            }
            _ => {}
        }
    }

    let (pw, ph) = paper_size_mm(&paper);
    let mut svg = String::with_capacity(64 * 1024);
    let _ = writeln!(
        svg,
        r#"<?xml version="1.0" encoding="UTF-8" standalone="no"?>
<svg xmlns="http://www.w3.org/2000/svg" version="1.1" width="{pw:.3}mm" height="{ph:.3}mm" viewBox="0 0 {pw:.3} {ph:.3}">
<title>{}</title>"#,
        xml_escape(&title)
    );

    if !transparent_background {
        let _ = writeln!(
            svg,
            r#"<rect x="0" y="0" width="{pw:.3}" height="{ph:.3}" fill="{bg_color}"/>"#
        );
    }

    if !exclude_drawing_sheet {
        let m = 10.0;
        let inner = 12.0;
        let ow = pw - 2.0 * m;
        let oh = ph - 2.0 * m;
        let iw = pw - 2.0 * inner;
        let ih = ph - 2.0 * inner;
        let tb_w = 110.0_f64.min(iw * 0.42);
        let tb_h = 28.0_f64;
        let tb_x = pw - inner - tb_w;
        let tb_y = ph - inner - tb_h;
        let _ = writeln!(
            svg,
            r#"<g stroke="{sheet_border}" stroke-width="0.20" fill="none">"#
        );
        let _ = writeln!(
            svg,
            r#"<rect x="{m:.2}" y="{m:.2}" width="{ow:.2}" height="{oh:.2}" stroke-width="0.25"/>"#
        );
        let _ = writeln!(
            svg,
            r#"<rect x="{inner:.2}" y="{inner:.2}" width="{iw:.2}" height="{ih:.2}" stroke-width="0.20"/>"#
        );
        // KiCad-style coordinate reference grid ticks & labels (1..N horizontal, A..Z vertical)
        let h_cols = ((iw / 50.0).round() as usize).clamp(4, 12);
        let v_rows = ((ih / 50.0).round() as usize).clamp(4, 8);
        let col_w = iw / (h_cols as f64);
        let row_h = ih / (v_rows as f64);
        for c in 0..h_cols {
            let x_tick = inner + (c as f64) * col_w;
            if c > 0 {
                let _ = writeln!(
                    svg,
                    r#"<line x1="{x_tick:.2}" y1="{m:.2}" x2="{x_tick:.2}" y2="{inner:.2}"/><line x1="{x_tick:.2}" y1="{:.2}" x2="{x_tick:.2}" y2="{:.2}"/>"#,
                    ph - inner,
                    ph - m
                );
            }
            let cx = x_tick + col_w * 0.5;
            let num = c + 1;
            let _ = writeln!(
                svg,
                r#"<text x="{cx:.2}" y="{:.2}" text-anchor="middle" fill="{sheet_border}" stroke="none" font-family="monospace" font-size="1.4">{num}</text><text x="{cx:.2}" y="{:.2}" text-anchor="middle" fill="{sheet_border}" stroke="none" font-family="monospace" font-size="1.4">{num}</text>"#,
                m + 1.5,
                ph - m - 0.5
            );
        }
        for r in 0..v_rows {
            let y_tick = inner + (r as f64) * row_h;
            if r > 0 {
                let _ = writeln!(
                    svg,
                    r#"<line x1="{m:.2}" y1="{y_tick:.2}" x2="{inner:.2}" y2="{y_tick:.2}"/><line x1="{:.2}" y1="{y_tick:.2}" x2="{:.2}" y2="{y_tick:.2}"/>"#,
                    pw - inner,
                    pw - m
                );
            }
            let cy = y_tick + row_h * 0.5 + 0.5;
            let letter = (b'A' + (r as u8)) as char;
            let _ = writeln!(
                svg,
                r#"<text x="{:.2}" y="{cy:.2}" text-anchor="middle" fill="{sheet_border}" stroke="none" font-family="monospace" font-size="1.4">{letter}</text><text x="{:.2}" y="{cy:.2}" text-anchor="middle" fill="{sheet_border}" stroke="none" font-family="monospace" font-size="1.4">{letter}</text>"#,
                m + 1.0,
                pw - m - 1.0
            );
        }
        // Standard KiCad bottom-right Title Block table
        let _ = writeln!(
            svg,
            r#"<rect x="{tb_x:.2}" y="{tb_y:.2}" width="{tb_w:.2}" height="{tb_h:.2}" stroke-width="0.25"/>"#
        );
        let r1 = tb_y + 7.5;
        let r2 = tb_y + 15.0;
        let r3 = tb_y + 21.5;
        let _ = writeln!(
            svg,
            r#"<line x1="{tb_x:.2}" y1="{r1:.2}" x2="{:.2}" y2="{r1:.2}"/><line x1="{tb_x:.2}" y1="{r2:.2}" x2="{:.2}" y2="{r2:.2}"/><line x1="{tb_x:.2}" y1="{r3:.2}" x2="{:.2}" y2="{r3:.2}"/>"#,
            tb_x + tb_w,
            tb_x + tb_w,
            tb_x + tb_w
        );
        let c1 = tb_x + 22.0;
        let c2 = tb_x + tb_w - 28.0;
        let _ = writeln!(
            svg,
            r#"<line x1="{c1:.2}" y1="{r2:.2}" x2="{c1:.2}" y2="{r3:.2}"/><line x1="{c2:.2}" y1="{r2:.2}" x2="{c2:.2}" y2="{:.2}"/>"#,
            tb_y + tb_h
        );
        let rev_disp = if tb_rev.trim().is_empty() { "A" } else { tb_rev.trim() };
        let date_disp = tb_date.trim();
        let comp_disp = tb_company.trim();
        let _ = writeln!(
            svg,
            r#"<text x="{:.2}" y="{:.2}" fill="{sheet_border}" stroke="none" font-family="monospace" font-size="1.6">Title: {}</text>"#,
            tb_x + 2.0,
            tb_y + 5.0,
            xml_escape(&title)
        );
        let _ = writeln!(
            svg,
            r#"<text x="{:.2}" y="{:.2}" fill="{sheet_border}" stroke="none" font-family="monospace" font-size="1.4">File: {}</text>"#,
            tb_x + 2.0,
            r1 + 4.8,
            xml_escape(&file_name)
        );
        let _ = writeln!(
            svg,
            r#"<text x="{:.2}" y="{:.2}" fill="{sheet_border}" stroke="none" font-family="monospace" font-size="1.4">Size: {}</text><text x="{:.2}" y="{:.2}" fill="{sheet_border}" stroke="none" font-family="monospace" font-size="1.4">Date: {}</text><text x="{:.2}" y="{:.2}" fill="{sheet_border}" stroke="none" font-family="monospace" font-size="1.4">Rev: {}</text>"#,
            tb_x + 2.0,
            r2 + 4.4,
            xml_escape(&paper),
            c1 + 2.0,
            r2 + 4.4,
            xml_escape(date_disp),
            c2 + 2.0,
            r2 + 4.4,
            xml_escape(rev_disp)
        );
        let _ = writeln!(
            svg,
            r#"<text x="{:.2}" y="{:.2}" fill="{sheet_border}" stroke="none" font-family="monospace" font-size="1.35">{}</text><text x="{:.2}" y="{:.2}" fill="{sheet_border}" stroke="none" font-family="monospace" font-size="1.35">KiCad E.D.A.</text>"#,
            tb_x + 2.0,
            r3 + 4.5,
            xml_escape(if comp_disp.is_empty() { "Sheet: /" } else { comp_disp }),
            c2 + 2.0,
            r3 + 4.5
        );
        let _ = writeln!(svg, "</g>");
    }

    // Draw sheets (hierarchical boxes)
    let mut g_sheets = String::new();
    let mut g_symbols = String::new();
    let mut g_wires = String::new();
    let mut g_labels = String::new();

    for node in items.iter().skip(1) {
        match head_name(node) {
            Some("rectangle") => {
                let mut x1 = 0.0;
                let mut y1 = 0.0;
                let mut x2 = 0.0;
                let mut y2 = 0.0;
                let mut sw = 0.20;
                let mut dashed = false;
                if let Some(ri) = list_items(node) {
                    for sub in ri.iter().skip(1) {
                        match head_name(sub) {
                            Some("start") => {
                                x1 = nth_val(sub, 1).and_then(as_f64).unwrap_or(0.0);
                                y1 = nth_val(sub, 2).and_then(as_f64).unwrap_or(0.0);
                            }
                            Some("end") => {
                                x2 = nth_val(sub, 1).and_then(as_f64).unwrap_or(0.0);
                                y2 = nth_val(sub, 2).and_then(as_f64).unwrap_or(0.0);
                            }
                            Some("stroke") => {
                                if let Some(sti) = list_items(sub) {
                                    for ss in sti.iter().skip(1) {
                                        if head_name(ss) == Some("width") {
                                            sw = nth_val(ss, 1).and_then(as_f64).unwrap_or(0.20).max(0.12);
                                        } else if head_name(ss) == Some("type") {
                                            if matches!(arg_str(ss, 1), Some("dash" | "dot" | "dash_dot" | "dash_dot_dot")) {
                                                dashed = true;
                                            }
                                        }
                                    }
                                }
                            }
                            _ => {}
                        }
                    }
                }
                let rx = x1.min(x2);
                let ry = y1.min(y2);
                let rw = (x2 - x1).abs();
                let rh = (y2 - y1).abs();
                if rw > 0.01 && rh > 0.01 {
                    let dash_attr = if dashed { r#" stroke-dasharray="1.5,1.0""# } else { "" };
                    let _ = writeln!(
                        g_sheets,
                        r#"<rect x="{rx:.3}" y="{ry:.3}" width="{rw:.3}" height="{rh:.3}" fill="none" stroke="{bus_color}" stroke-width="{sw:.2}"{dash_attr}/>"#
                    );
                }
            }
            Some("polyline") => {
                if let Some(pi) = list_items(node) {
                    for sub in pi.iter().skip(1) {
                        if head_name(sub) == Some("pts") {
                            let pts = parse_pts(sub);
                            if pts.len() >= 2 {
                                let d: String = pts
                                    .iter()
                                    .enumerate()
                                    .map(|(i, (px, py))| {
                                        if i == 0 {
                                            format!("M{px:.3},{py:.3}")
                                        } else {
                                            format!("L{px:.3},{py:.3}")
                                        }
                                    })
                                    .collect::<Vec<_>>()
                                    .join(" ");
                                let _ = writeln!(
                                    g_sheets,
                                    r#"<path d="{d}" fill="none" stroke="{bus_color}" stroke-width="0.22"/>"#
                                );
                            }
                        }
                    }
                }
            }
            Some("bus_entry") => {
                let mut x = 0.0;
                let mut y = 0.0;
                let mut dx = 2.54;
                let mut dy = 2.54;
                if let Some(bi) = list_items(node) {
                    for sub in bi.iter().skip(1) {
                        if head_name(sub) == Some("at") {
                            x = nth_val(sub, 1).and_then(as_f64).unwrap_or(0.0);
                            y = nth_val(sub, 2).and_then(as_f64).unwrap_or(0.0);
                        } else if head_name(sub) == Some("size") {
                            dx = nth_val(sub, 1).and_then(as_f64).unwrap_or(2.54);
                            dy = nth_val(sub, 2).and_then(as_f64).unwrap_or(2.54);
                        }
                    }
                }
                let _ = writeln!(
                    g_wires,
                    r#"<line x1="{x:.3}" y1="{y:.3}" x2="{:.3}" y2="{:.3}" stroke="{bus_color}" stroke-width="0.35"/>"#,
                    x + dx,
                    y + dy
                );
            }
            Some("sheet") => {
                let mut x = 0.0;
                let mut y = 0.0;
                let mut w = 25.4;
                let mut h = 15.24;
                let mut sname = String::new();
                if let Some(si) = list_items(node) {
                    for sub in si.iter().skip(1) {
                        match head_name(sub) {
                            Some("at") => {
                                x = nth_val(sub, 1).and_then(as_f64).unwrap_or(0.0);
                                y = nth_val(sub, 2).and_then(as_f64).unwrap_or(0.0);
                            }
                            Some("size") => {
                                w = nth_val(sub, 1).and_then(as_f64).unwrap_or(25.4);
                                h = nth_val(sub, 2).and_then(as_f64).unwrap_or(15.24);
                            }
                            Some("property") if arg_str(sub, 1) == Some("Sheetname") => {
                                sname = arg_str(sub, 2).unwrap_or("").to_string();
                            }
                            _ => {}
                        }
                    }
                }
                let _ = writeln!(
                    g_sheets,
                    r#"<rect x="{x:.3}" y="{y:.3}" width="{w:.3}" height="{h:.3}" fill="{body_fill}" stroke="{body_stroke}" stroke-width="0.25"/>
<text x="{x:.3}" y="{:.3}" fill="{ref_color}" font-family="sans-serif" font-size="2.0">{}</text>"#,
                    y - 1.2,
                    xml_escape(&sname)
                );
            }
            Some("wire") => {
                if let Some(wi) = list_items(node) {
                    for sub in wi.iter().skip(1) {
                        if head_name(sub) == Some("pts") {
                            let pts = parse_pts(sub);
                            if pts.len() >= 2 {
                                let d: String = pts
                                    .iter()
                                    .enumerate()
                                    .map(|(i, (px, py))| {
                                        if i == 0 {
                                            format!("M{px:.3},{py:.3}")
                                        } else {
                                            format!("L{px:.3},{py:.3}")
                                        }
                                    })
                                    .collect::<Vec<_>>()
                                    .join(" ");
                                let _ = writeln!(
                                    g_wires,
                                    r#"<path d="{d}" fill="none" stroke="{wire_color}" stroke-width="0.25" stroke-linecap="round"/>"#
                                );
                            }
                        }
                    }
                }
            }
            Some("bus") => {
                if let Some(bi) = list_items(node) {
                    for sub in bi.iter().skip(1) {
                        if head_name(sub) == Some("pts") {
                            let pts = parse_pts(sub);
                            if pts.len() >= 2 {
                                let d: String = pts
                                    .iter()
                                    .enumerate()
                                    .map(|(i, (px, py))| {
                                        if i == 0 {
                                            format!("M{px:.3},{py:.3}")
                                        } else {
                                            format!("L{px:.3},{py:.3}")
                                        }
                                    })
                                    .collect::<Vec<_>>()
                                    .join(" ");
                                let _ = writeln!(
                                    g_wires,
                                    r#"<path d="{d}" fill="none" stroke="{bus_color}" stroke-width="0.5" stroke-linecap="round"/>"#
                                );
                            }
                        }
                    }
                }
            }
            Some("junction") => {
                if let Some(ji) = list_items(node) {
                    for sub in ji.iter().skip(1) {
                        if head_name(sub) == Some("at") {
                            let x = nth_val(sub, 1).and_then(as_f64).unwrap_or(0.0);
                            let y = nth_val(sub, 2).and_then(as_f64).unwrap_or(0.0);
                            let _ = writeln!(
                                g_wires,
                                r#"<circle cx="{x:.3}" cy="{y:.3}" r="0.55" fill="{wire_color}"/>"#
                            );
                        }
                    }
                }
            }
            Some("no_connect") => {
                if let Some(ni) = list_items(node) {
                    for sub in ni.iter().skip(1) {
                        if head_name(sub) == Some("at") {
                            let x = nth_val(sub, 1).and_then(as_f64).unwrap_or(0.0);
                            let y = nth_val(sub, 2).and_then(as_f64).unwrap_or(0.0);
                            let s = 0.65;
                            let _ = writeln!(
                                g_wires,
                                r#"<path d="M{:.3},{:.3} L{:.3},{:.3} M{:.3},{:.3} L{:.3},{:.3}" stroke="{nc_color}" stroke-width="0.22"/>"#,
                                x - s, y - s, x + s, y + s, x - s, y + s, x + s, y - s
                            );
                        }
                    }
                }
            }
            Some("label") | Some("global_label") | Some("hierarchical_label") | Some("text") => {
                let kind = head_name(node).unwrap_or("label");
                let text = arg_str(node, 1).unwrap_or("");
                let mut x = 0.0;
                let mut y = 0.0;
                let mut angle = 0.0;
                if let Some(li) = list_items(node) {
                    for sub in li.iter().skip(1) {
                        if head_name(sub) == Some("at") {
                            x = nth_val(sub, 1).and_then(as_f64).unwrap_or(0.0);
                            y = nth_val(sub, 2).and_then(as_f64).unwrap_or(0.0);
                            angle = nth_val(sub, 3).and_then(as_f64).unwrap_or(0.0);
                        }
                    }
                }
                let visual_angle = if kind == "text" {
                    angle
                } else {
                    super::super::sch_ast::net_label_visual_angle(node, angle)
                };
                let norm_vis = (visual_angle.round() as i32).rem_euclid(360);
                let is_vert = matches!(norm_vis, 90 | 270);
                let rot_open = if is_vert {
                    format!(r#"<g transform="rotate(-90 {x:.3} {y:.3})">"#)
                } else {
                    String::new()
                };
                let rot_close = if is_vert { "</g>" } else { "" };
                let right_just = matches!(norm_vis, 180 | 270);
                if kind == "global_label" || kind == "hierarchical_label" {
                    let fs = 1.27_f64;
                    let char_cnt = text.chars().count().max(1) as f64;
                    let text_w = char_cnt * fs * 0.94;
                    let bw = (fs * 2.4).max(text_w + fs * 0.78);
                    let bh = fs * 2.0;
                    let rx = if right_just { x - bw } else { x };
                    let ry = y - bh * 0.5;
                    let cx = rx + bw * 0.5;
                    let esc = xml_escape(text);
                    let _ = writeln!(
                        g_labels,
                        r#"<g>{rot_open}<rect x="{rx:.3}" y="{ry:.3}" width="{bw:.3}" height="{bh:.3}" fill="none" stroke="{body_stroke}" stroke-width="0.18"/><g class="stroked-text"><desc>{esc}</desc></g><text x="{cx:.3}" y="{y:.3}" text-anchor="middle" dominant-baseline="central" fill="{body_stroke}" font-family="monospace" font-size="1.38" font-weight="500">{esc}</text>{rot_close}</g>"#
                    );
                } else {
                    let fs = 1.27_f64;
                    let char_cnt = text.chars().count().max(1) as f64;
                    let bw = (fs * 1.4).max(char_cnt * fs * 0.94 + fs * 0.25);
                    let bh = fs * 1.25;
                    let rx = if right_just { x - bw } else { x };
                    let ry = y - bh;
                    let anchor = if right_just { "end" } else { "start" };
                    let tx = if right_just { x - 0.2 } else { x + 0.2 };
                    let esc = xml_escape(text);
                    let _ = writeln!(
                        g_labels,
                        r#"<g>{rot_open}<g class="stroked-text"><desc>{esc}</desc><path d="M {rx:.3} {ry:.3} L {:.3} {:.3}" fill="none" stroke="none"/></g><text x="{tx:.3}" y="{:.3}" text-anchor="{anchor}" fill="{label_color}" font-family="monospace" font-size="1.38" font-weight="500">{esc}</text>{rot_close}</g>"#,
                        rx + bw,
                        ry + bh,
                        y - 0.35
                    );
                }
            }
            Some("symbol") => {
                let mut lib_id = String::new();
                let mut sx = 0.0;
                let mut sy = 0.0;
                let mut angle = 0.0;
                let mut mirror_x = false;
                let mut mirror_y = false;
                let mut ref_prop: Option<(String, f64, f64, bool)> = None;
                let mut val_prop: Option<(String, f64, f64, bool)> = None;

                if let Some(si) = list_items(node) {
                    for sub in si.iter().skip(1) {
                        match head_name(sub) {
                            Some("lib_id") => {
                                lib_id = arg_str(sub, 1).unwrap_or("").to_string();
                            }
                            Some("at") => {
                                sx = nth_val(sub, 1).and_then(as_f64).unwrap_or(0.0);
                                sy = nth_val(sub, 2).and_then(as_f64).unwrap_or(0.0);
                                angle = nth_val(sub, 3).and_then(as_f64).unwrap_or(0.0);
                            }
                            Some("mirror") => {
                                match arg_str(sub, 1) {
                                    Some("x") => mirror_x = true,
                                    Some("y") => mirror_y = true,
                                    _ => {}
                                }
                            }
                            Some("property") => {
                                let pname = arg_str(sub, 1).unwrap_or("");
                                let pval = arg_str(sub, 2).unwrap_or("").to_string();
                                let mut px = sx;
                                let mut py = sy;
                                let mut hidden = false;
                                if let Some(pi) = list_items(sub) {
                                    for ps in pi.iter().skip(1) {
                                        if head_name(ps) == Some("at") {
                                            px = nth_val(ps, 1).and_then(as_f64).unwrap_or(sx);
                                            py = nth_val(ps, 2).and_then(as_f64).unwrap_or(sy);
                                        } else if head_name(ps) == Some("effects") {
                                            let s = format!("{}", ps);
                                            if s.contains("(hide yes)") || s.contains(" hide)") || s.contains("(hide)") {
                                                hidden = true;
                                            }
                                        }
                                    }
                                }
                                if pname == "Reference" {
                                    ref_prop = Some((pval, px, py, hidden));
                                } else if pname == "Value" {
                                    val_prop = Some((pval, px, py, hidden));
                                }
                            }
                            _ => {}
                        }
                    }
                }

                if let Some(gfx) = lib_map.get(&lib_id) {
                    for &(x1, y1, x2, y2, filled) in &gfx.rects {
                        let c0 = transform_lib_pt(x1, y1, sx, sy, angle, mirror_x, mirror_y);
                        let c1 = transform_lib_pt(x2, y1, sx, sy, angle, mirror_x, mirror_y);
                        let c2 = transform_lib_pt(x2, y2, sx, sy, angle, mirror_x, mirror_y);
                        let c3 = transform_lib_pt(x1, y2, sx, sy, angle, mirror_x, mirror_y);
                        let fill = if filled { body_fill } else { "none" };
                        let _ = writeln!(
                            g_symbols,
                            r#"<polygon points="{:.3},{:.3} {:.3},{:.3} {:.3},{:.3} {:.3},{:.3}" fill="{fill}" stroke="{body_stroke}" stroke-width="0.25"/>"#,
                            c0.0, c0.1, c1.0, c1.1, c2.0, c2.1, c3.0, c3.1
                        );
                    }
                    for (pts, filled) in &gfx.polylines {
                        let d: String = pts
                            .iter()
                            .enumerate()
                            .map(|(i, &(lx, ly))| {
                                let (wx, wy) = transform_lib_pt(lx, ly, sx, sy, angle, mirror_x, mirror_y);
                                if i == 0 {
                                    format!("M{wx:.3},{wy:.3}")
                                } else {
                                    format!("L{wx:.3},{wy:.3}")
                                }
                            })
                            .collect::<Vec<_>>()
                            .join(" ");
                        let fill = if *filled { body_fill } else { "none" };
                        let _ = writeln!(
                            g_symbols,
                            r#"<path d="{d}" fill="{fill}" stroke="{body_stroke}" stroke-width="0.25" stroke-linejoin="round"/>"#
                        );
                    }
                    for &(cx, cy, r, filled) in &gfx.circles {
                        let (wx, wy) = transform_lib_pt(cx, cy, sx, sy, angle, mirror_x, mirror_y);
                        let fill = if filled { body_fill } else { "none" };
                        let _ = writeln!(
                            g_symbols,
                            r#"<circle cx="{wx:.3}" cy="{wy:.3}" r="{r:.3}" fill="{fill}" stroke="{body_stroke}" stroke-width="0.25"/>"#
                        );
                    }
                    for &(s, m, e) in &gfx.arcs {
                        let ws = transform_lib_pt(s.0, s.1, sx, sy, angle, mirror_x, mirror_y);
                        let wm = transform_lib_pt(m.0, m.1, sx, sy, angle, mirror_x, mirror_y);
                        let we = transform_lib_pt(e.0, e.1, sx, sy, angle, mirror_x, mirror_y);
                        let _ = writeln!(
                            g_symbols,
                            r#"<path d="M{:.3},{:.3} Q{:.3},{:.3} {:.3},{:.3}" fill="none" stroke="{body_stroke}" stroke-width="0.25"/>"#,
                            ws.0, ws.1, wm.0, wm.1, we.0, we.1
                        );
                    }
                    for pin in &gfx.pins {
                        if pin.hide {
                            continue;
                        }
                        let rad = pin.angle.to_radians();
                        let ex = pin.x + pin.length * rad.cos();
                        let ey = pin.y + pin.length * rad.sin();
                        let p0 = transform_lib_pt(pin.x, pin.y, sx, sy, angle, mirror_x, mirror_y);
                        let p1 = transform_lib_pt(ex, ey, sx, sy, angle, mirror_x, mirror_y);
                        let _ = writeln!(
                            g_symbols,
                            r#"<line x1="{:.3}" y1="{:.3}" x2="{:.3}" y2="{:.3}" stroke="{pin_color}" stroke-width="0.22"/>
<circle cx="{:.3}" cy="{:.3}" r="0.25" fill="none" stroke="{pin_color}" stroke-width="0.14"/>"#,
                            p0.0, p0.1, p1.0, p1.1, p0.0, p0.1
                        );
                        if !pin.number.is_empty() && pin.number != "~" {
                            let mx = (p0.0 + p1.0) * 0.5;
                            let my = (p0.1 + p1.1) * 0.5 - 0.45;
                            let _ = writeln!(
                                g_symbols,
                                r#"<text x="{mx:.3}" y="{my:.3}" text-anchor="middle" fill="{pin_color}" font-family="sans-serif" font-size="1.1">{}</text>"#,
                                xml_escape(&pin.number)
                            );
                        }
                        if !pin.name.is_empty() && pin.name != "~" {
                            let dx = p1.0 - p0.0;
                            let dy = p1.1 - p0.1;
                            let len = dx.hypot(dy).max(0.01);
                            let nx = p1.0 + (dx / len) * 1.1;
                            let ny = p1.1 + (dy / len) * 1.1 + 0.45;
                            let _ = writeln!(
                                g_symbols,
                                r#"<text x="{nx:.3}" y="{ny:.3}" text-anchor="middle" fill="{ref_color}" font-family="sans-serif" font-size="1.15">{}</text>"#,
                                xml_escape(&pin.name)
                            );
                        }
                    }
                } else {
                    let _ = writeln!(
                        g_symbols,
                        r#"<rect x="{:.3}" y="{:.3}" width="6" height="4" fill="{body_fill}" stroke="{body_stroke}" stroke-width="0.25"/>"#,
                        sx - 3.0,
                        sy - 2.0
                    );
                }

                if let Some((r, rx, ry, hidden)) = ref_prop {
                    if !hidden && !r.starts_with('#') {
                        let _ = writeln!(
                            g_labels,
                            r#"<text x="{rx:.3}" y="{ry:.3}" text-anchor="middle" fill="{ref_color}" font-family="sans-serif" font-size="1.7" font-weight="600">{}</text>"#,
                            xml_escape(&r)
                        );
                    }
                }
                if let Some((v, vx, vy, hidden)) = val_prop {
                    if !hidden && !v.is_empty() {
                        let _ = writeln!(
                            g_labels,
                            r#"<text x="{vx:.3}" y="{vy:.3}" text-anchor="middle" fill="{val_color}" font-family="sans-serif" font-size="1.55">{}</text>"#,
                            xml_escape(&v)
                        );
                    }
                }
            }
            _ => {}
        }
    }

    svg.push_str(&g_sheets);
    svg.push_str(&g_symbols);
    svg.push_str(&g_wires);
    svg.push_str(&g_labels);
    svg.push_str("</svg>\n");
    Ok(svg)
}

pub fn render_schematic_svg_native(
    project_root: &Path,
    root_sch_path: &Path,
    all_sheets: &[String],
    theme: Option<&str>,
    exclude_drawing_sheet: bool,
    transparent_background: bool,
    force: bool,
) -> Result<EcadRenderResult, String> {
    let input_files: Vec<PathBuf> = if all_sheets.is_empty() {
        vec![root_sch_path.to_path_buf()]
    } else {
        all_sheets.iter().map(PathBuf::from).collect()
    };
    let opt_key = format!(
        "native_sch_v2;theme={};no_sheet={};transparent={}",
        theme.unwrap_or("default"),
        exclude_drawing_sheet,
        transparent_background
    );
    let rev = compute_revision_hash(&input_files, NATIVE_ENGINE_VERSION, "sch_svg", &opt_key);
    let lookup = check_cached_artifacts(project_root, "sch_svg", &rev)?;
    if !force && lookup.hit {
        return Ok(EcadRenderResult {
            kind: "sch_svg".to_string(),
            revision_hash: rev,
            cache_hit: true,
            artifact_paths: lookup.artifacts,
            named_layers: BTreeMap::new(),
        });
    }

    let mut svgs = Vec::with_capacity(input_files.len());
    for sheet in &input_files {
        if !sheet.is_file() {
            continue;
        }
        let content = render_single_schematic_svg(
            sheet,
            theme,
            exclude_drawing_sheet,
            transparent_background,
        )?;
        let stem = sheet
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("sheet");
        let out_path = lookup.cache_dir.join(format!("{}.svg", stem));
        fs::write(&out_path, content)
            .map_err(|e| format!("Failed writing schematic SVG {}: {}", out_path.display(), e))?;
        svgs.push(out_path.to_string_lossy().to_string());
    }
    svgs.sort();
    if svgs.is_empty() {
        return Err("Native schematic renderer produced no SVG files.".to_string());
    }
    write_manifest(&lookup.cache_dir, &svgs)?;
    Ok(EcadRenderResult {
        kind: "sch_svg".to_string(),
        revision_hash: rev,
        cache_hit: false,
        artifact_paths: svgs,
        named_layers: BTreeMap::new(),
    })
}

// ============================================================================
// 2. PURE-RUST MULTI-LAYER PCB 2D SVG RENDERER
// ============================================================================

fn layer_color(layer: &str) -> &'static str {
    match layer {
        "F.Cu" => "#E03E3E",
        "B.Cu" => "#3B82F6",
        "In1.Cu" => "#F59E0B",
        "In2.Cu" => "#A855F7",
        "In3.Cu" => "#06B6D4",
        "In4.Cu" => "#EC4899",
        "F.Silkscreen" | "F.SilkS" => "#F8FAFC",
        "B.Silkscreen" | "B.SilkS" => "#94A3B8",
        "F.Mask" => "#10B981",
        "B.Mask" => "#059669",
        "F.Paste" => "#CBD5E1",
        "B.Paste" => "#94A3B8",
        "F.Fab" => "#94A3B8",
        "B.Fab" => "#64748B",
        "F.CrtYd" => "#EAB308",
        "B.CrtYd" => "#CA8A04",
        "Edge.Cuts" => "#FACC15",
        _ => "#CBD5E1",
    }
}

fn pad_matches_layer(pad_layers: &[String], target: &str) -> bool {
    for l in pad_layers {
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
        if (l == "F.SilkS" && target == "F.Silkscreen")
            || (l == "B.SilkS" && target == "B.Silkscreen")
        {
            return true;
        }
    }
    false
}

fn board_bounds_mm(board: &PcbBoard) -> (f64, f64, f64, f64) {
    let mut min_x = f64::INFINITY;
    let mut min_y = f64::INFINITY;
    let mut max_x = f64::NEG_INFINITY;
    let mut max_y = f64::NEG_INFINITY;

    for e in &board.edge_cuts {
        min_x = min_x.min(e.start.x).min(e.end.x);
        max_x = max_x.max(e.start.x).max(e.end.x);
        min_y = min_y.min(e.start.y).min(e.end.y);
        max_y = max_y.max(e.start.y).max(e.end.y);
        if let Some(m) = &e.mid {
            min_x = min_x.min(m.x);
            max_x = max_x.max(m.x);
            min_y = min_y.min(m.y);
            max_y = max_y.max(m.y);
        }
    }
    if !min_x.is_finite() || max_x <= min_x || max_y <= min_y {
        for fp in &board.footprints {
            let hw = (fp.courtyard_width * 0.5).max(1.5);
            let hh = (fp.courtyard_length * 0.5).max(1.5);
            min_x = min_x.min(fp.x - hw);
            max_x = max_x.max(fp.x + hw);
            min_y = min_y.min(fp.y - hh);
            max_y = max_y.max(fp.y + hh);
        }
        for s in &board.segments {
            min_x = min_x.min(s.start.x).min(s.end.x);
            max_x = max_x.max(s.start.x).max(s.end.x);
            min_y = min_y.min(s.start.y).min(s.end.y);
            max_y = max_y.max(s.start.y).max(s.end.y);
        }
        if !min_x.is_finite() {
            return (0.0, 0.0, 100.0, 80.0);
        }
        min_x -= 3.0;
        min_y -= 3.0;
        max_x += 3.0;
        max_y += 3.0;
    }
    (min_x, min_y, max_x, max_y)
}

fn render_footprint_box_svg(fp: &FootprintSemantic, is_courtyard: bool, color: &str, out: &mut String) {
    let (w, h, ox, oy) = if is_courtyard {
        (
            fp.courtyard_width.max(1.0),
            fp.courtyard_length.max(1.0),
            fp.courtyard_offset_x,
            fp.courtyard_offset_y,
        )
    } else {
        (
            fp.body_width.max(fp.courtyard_width * 0.8).max(0.8),
            fp.body_length.max(fp.courtyard_length * 0.8).max(0.8),
            fp.body_offset_x,
            fp.body_offset_y,
        )
    };
    let c = fp.world_point(ox, oy);
    let sw = if is_courtyard { 0.08 } else { 0.14 };
    let _ = writeln!(
        out,
        r#"<g transform="translate({:.4},{:.4}) rotate({:.2})"><rect x="{:.4}" y="{:.4}" width="{w:.4}" height="{h:.4}" fill="none" stroke="{color}" stroke-width="{sw}"/></g>"#,
        c.x,
        c.y,
        fp.rotation,
        -w * 0.5,
        -h * 0.5
    );
}

fn render_single_pcb_layer_svg(
    board: &PcbBoard,
    layer: &str,
    bounds: (f64, f64, f64, f64),
    mirror: bool,
) -> String {
    let (min_x, min_y, max_x, max_y) = bounds;
    let w = (max_x - min_x).max(1.0);
    let h = (max_y - min_y).max(1.0);
    let color = layer_color(layer);
    let is_cu = layer.ends_with(".Cu");

    let mut svg = String::with_capacity(32 * 1024);
    let _ = writeln!(
        svg,
        r#"<?xml version="1.0" encoding="UTF-8" standalone="no"?>
<svg xmlns="http://www.w3.org/2000/svg" version="1.1" width="{w:.4}mm" height="{h:.4}mm" viewBox="{min_x:.4} {min_y:.4} {w:.4} {h:.4}">
<title>{layer}</title>"#
    );

    if mirror {
        let cx = (min_x + max_x) * 0.5;
        let _ = writeln!(
            svg,
            r#"<g transform="translate({:.4},0) scale(-1,1) translate({:.4},0)">"#,
            cx, -cx
        );
    } else {
        svg.push_str("<g>\n");
    }

    // 1. Edge.Cuts
    if layer == "Edge.Cuts" {
        for e in &board.edge_cuts {
            let sw = e.stroke_width.max(0.15);
            if e.kind == "rect" {
                let rx = e.start.x.min(e.end.x);
                let ry = e.start.y.min(e.end.y);
                let rw = (e.end.x - e.start.x).abs();
                let rh = (e.end.y - e.start.y).abs();
                let _ = writeln!(
                    svg,
                    r#"<rect x="{rx:.4}" y="{ry:.4}" width="{rw:.4}" height="{rh:.4}" fill="none" stroke="{color}" stroke-width="{sw:.3}"/>"#
                );
            } else if e.kind == "circle" {
                let r = e.start.dist(e.end);
                let _ = writeln!(
                    svg,
                    r#"<circle cx="{:.4}" cy="{:.4}" r="{r:.4}" fill="none" stroke="{color}" stroke-width="{sw:.3}"/>"#,
                    e.start.x, e.start.y
                );
            } else if let Some(m) = &e.mid {
                let _ = writeln!(
                    svg,
                    r#"<path d="M{:.4},{:.4} Q{:.4},{:.4} {:.4},{:.4}" fill="none" stroke="{color}" stroke-width="{sw:.3}" stroke-linecap="round"/>"#,
                    e.start.x, e.start.y, m.x, m.y, e.end.x, e.end.y
                );
            } else {
                let _ = writeln!(
                    svg,
                    r#"<line x1="{:.4}" y1="{:.4}" x2="{:.4}" y2="{:.4}" stroke="{color}" stroke-width="{sw:.3}" stroke-linecap="round"/>"#,
                    e.start.x, e.start.y, e.end.x, e.end.y
                );
            }
        }
    }

    // 2. Copper zones
    if is_cu {
        for z in &board.zones {
            if z.layer != layer || z.is_keepout {
                continue;
            }
            let polys = if !z.filled_polygons.is_empty() {
                &z.filled_polygons
            } else {
                continue;
            };
            for poly in polys {
                if poly.len() < 3 {
                    continue;
                }
                let pts: String = poly
                    .iter()
                    .map(|p| format!("{:.4},{:.4}", p.x, p.y))
                    .collect::<Vec<_>>()
                    .join(" ");
                let _ = writeln!(
                    svg,
                    r#"<polygon points="{pts}" fill="{color}" fill-opacity="0.32" stroke="{color}" stroke-width="0.1"/>"#
                );
            }
        }
    }

    // 3. Copper track segments (chained into continuous mitered paths with zero overlapping caps)
    if is_cu {
        let layer_segs: Vec<crate::ecad::render_pcb_glb_traces::TraceSegInput> = board
            .segments
            .iter()
            .filter(|seg| seg.layer == layer)
            .map(|seg| crate::ecad::render_pcb_glb_traces::TraceSegInput {
                x1: seg.start.x,
                y1: seg.start.y,
                x2: seg.end.x,
                y2: seg.end.y,
                width: seg.width.max(0.1),
            })
            .collect();
        for chain in crate::ecad::render_pcb_glb_traces::chain_copper_segments(&layer_segs) {
            if chain.points_mm.len() < 2 {
                continue;
            }
            let mut d = format!("M{:.4},{:.4}", chain.points_mm[0].0, chain.points_mm[0].1);
            for pt in &chain.points_mm[1..] {
                let _ = write!(d, " L{:.4},{:.4}", pt.0, pt.1);
            }
            if chain.closed {
                d.push_str(" Z");
            }
            let _ = writeln!(
                svg,
                r#"<path d="{d}" fill="none" stroke="{color}" stroke-width="{:.4}" stroke-linecap="butt" stroke-linejoin="miter" stroke-miterlimit="2"/>"#,
                chain.width_mm.max(0.1)
            );
        }
    }

    // 4. Vias on copper & mask layers
    if is_cu {
        for v in &board.vias {
            let r = (v.size * 0.5).max(0.15);
            let dr = (v.drill * 0.5).max(0.08);
            let _ = writeln!(
                svg,
                r##"<circle cx="{:.4}" cy="{:.4}" r="{r:.4}" fill="{color}"/>
<circle cx="{:.4}" cy="{:.4}" r="{dr:.4}" fill="#0F172A"/>"##,
                v.pos.x, v.pos.y, v.pos.x, v.pos.y
            );
        }
    }

    // 5. Pads on copper / mask / paste
    for fp in &board.footprints {
        for pad in &fp.pads {
            if !pad_matches_layer(&pad.layers, layer) {
                continue;
            }
            let wc = fp.world_pad_center(pad);
            let total_rot = fp.rotation + pad.rotation;
            let pw = pad.width.max(0.1);
            let ph = pad.height.max(0.1);
            if pad.shape == "circle" {
                let _ = writeln!(
                    svg,
                    r#"<circle cx="{:.4}" cy="{:.4}" r="{:.4}" fill="{color}"/>"#,
                    wc.x,
                    wc.y,
                    pw * 0.5
                );
            } else {
                let rx = if pad.shape == "oval" {
                    pw.min(ph) * 0.5
                } else if pad.shape == "roundrect" {
                    pw.min(ph) * 0.22
                } else {
                    0.0
                };
                let _ = writeln!(
                    svg,
                    r#"<g transform="translate({:.4},{:.4}) rotate({:.2})"><rect x="{:.4}" y="{:.4}" width="{pw:.4}" height="{ph:.4}" rx="{rx:.4}" fill="{color}"/></g>"#,
                    wc.x,
                    wc.y,
                    total_rot,
                    -pw * 0.5,
                    -ph * 0.5
                );
            }
            if let Some(drill) = pad.drill_diameter {
                if drill > 0.01 {
                    let _ = writeln!(
                        svg,
                        r##"<circle cx="{:.4}" cy="{:.4}" r="{:.4}" fill="#0F172A"/>"##,
                        wc.x,
                        wc.y,
                        drill * 0.5
                    );
                }
            }
        }
    }

    // 6. Silkscreen / Fab / Courtyard outlines & labels
    let is_f_silk = layer == "F.Silkscreen" || layer == "F.SilkS";
    let is_b_silk = layer == "B.Silkscreen" || layer == "B.SilkS";
    let is_f_fab = layer == "F.Fab";
    let is_b_fab = layer == "B.Fab";
    let is_f_crtyd = layer == "F.CrtYd";
    let is_b_crtyd = layer == "B.CrtYd";

    if is_f_silk || is_b_silk || is_f_fab || is_b_fab || is_f_crtyd || is_b_crtyd {
        let want_front = is_f_silk || is_f_fab || is_f_crtyd;
        for fp in &board.footprints {
            let fp_front = fp.layer != "B.Cu";
            if fp_front != want_front {
                continue;
            }
            render_footprint_box_svg(fp, is_f_crtyd || is_b_crtyd, color, &mut svg);
            if is_f_crtyd || is_b_crtyd {
                let c = fp.world_point(fp.courtyard_offset_x, fp.courtyard_offset_y);
                let label_mm = (fp.courtyard_width.min(fp.courtyard_length) * 0.34).clamp(0.55, 1.5);
                let _ = writeln!(
                    svg,
                    r#"<text x="{:.4}" y="{:.4}" text-anchor="middle" dominant-baseline="central" fill="{color}" font-family="monospace" font-size="{label_mm:.3}">{}</text>"#,
                    c.x,
                    c.y,
                    xml_escape(&fp.reference)
                );
            }
        }
    }

    if is_f_silk || is_b_silk {
        for st in &board.silk_texts {
            if st.hidden {
                continue;
            }
            let matches = (is_f_silk && (st.layer == "F.SilkS" || st.layer == "F.Silkscreen"))
                || (is_b_silk && (st.layer == "B.SilkS" || st.layer == "B.Silkscreen"));
            if !matches {
                continue;
            }
            let fs_mm = st.height.clamp(0.65, 2.2);
            let _ = writeln!(
                svg,
                r#"<text x="{:.4}" y="{:.4}" text-anchor="middle" dominant-baseline="central" fill="{color}" font-family="monospace" font-size="{fs_mm:.3}" transform="rotate({:.2} {:.4} {:.4})">{}</text>"#,
                st.x,
                st.y,
                st.rotation,
                st.x,
                st.y,
                xml_escape(&st.text)
            );
        }
    }

    svg.push_str("</g>\n</svg>\n");
    svg
}

pub fn render_pcb_2d_svg_native(
    project_root: &Path,
    pcb_path: &Path,
    layers: &[String],
    mirror: bool,
    theme: Option<&str>,
    force: bool,
) -> Result<EcadRenderResult, String> {
    if !pcb_path.is_file() {
        return Err(format!("PCB file not found: {}", pcb_path.display()));
    }
    let default_layers = vec![
        "F.Cu".to_string(),
        "B.Cu".to_string(),
        "F.Silkscreen".to_string(),
        "B.Silkscreen".to_string(),
        "F.CrtYd".to_string(),
        "B.CrtYd".to_string(),
        "F.Mask".to_string(),
        "B.Mask".to_string(),
        "Edge.Cuts".to_string(),
    ];
    let active_layers = if layers.is_empty() {
        &default_layers
    } else {
        layers
    };
    let layers_csv = active_layers.join(",");
    let opt_key = format!(
        "native_pcb2d_v1;layers={};mirror={};theme={}",
        layers_csv,
        mirror,
        theme.unwrap_or("default")
    );
    let rev = compute_revision_hash(
        &[pcb_path.to_path_buf()],
        NATIVE_ENGINE_VERSION,
        "pcb_svg",
        &opt_key,
    );
    let lookup = check_cached_artifacts(project_root, "pcb_svg", &rev)?;
    let named_manifest = lookup.cache_dir.join("named_layers.json");

    if !force && lookup.hit {
        let mut named = BTreeMap::new();
        if let Ok(raw) = fs::read_to_string(&named_manifest) {
            if let Ok(parsed) = serde_json::from_str::<BTreeMap<String, String>>(&raw) {
                for (k, v) in parsed {
                    if Path::new(&v).is_file() {
                        named.insert(k, v);
                    }
                }
            }
        }
        return Ok(EcadRenderResult {
            kind: "pcb_svg".to_string(),
            revision_hash: rev,
            cache_hit: true,
            artifact_paths: lookup.artifacts,
            named_layers: named,
        });
    }

    let raw = fs::read_to_string(pcb_path)
        .map_err(|e| format!("Failed reading PCB {}: {}", pcb_path.display(), e))?;
    let ast = parse_sexpr(&raw).map_err(|e| format!("Failed parsing PCB S-expr: {}", e))?;
    let board = PcbBoard::from_ast(&ast)?;
    let bounds = board_bounds_mm(&board);
    let pcb_stem = pcb_path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("board");

    let mut artifacts = Vec::with_capacity(active_layers.len());
    let mut named = BTreeMap::new();
    for layer in active_layers {
        let svg_content = render_single_pcb_layer_svg(&board, layer, bounds, mirror);
        let safe_layer = layer.replace('.', "_");
        let out_file = lookup
            .cache_dir
            .join(format!("{}-{}.svg", pcb_stem, safe_layer));
        fs::write(&out_file, svg_content)
            .map_err(|e| format!("Failed writing PCB layer SVG {}: {}", out_file.display(), e))?;
        let path_str = out_file.to_string_lossy().to_string();
        named.insert(layer.clone(), path_str.clone());
        artifacts.push(path_str);
    }

    if let Ok(named_json) = serde_json::to_string_pretty(&named) {
        let _ = fs::write(&named_manifest, named_json);
    }
    write_manifest(&lookup.cache_dir, &artifacts)?;

    Ok(EcadRenderResult {
        kind: "pcb_svg".to_string(),
        revision_hash: rev,
        cache_hit: false,
        artifact_paths: artifacts,
        named_layers: named,
    })
}

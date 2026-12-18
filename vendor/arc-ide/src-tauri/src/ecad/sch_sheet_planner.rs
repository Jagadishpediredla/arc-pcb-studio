//! Deterministic top-left Row 1..3 KiCad schematic sheet grid allocator,
//! Title-Block Keep-Out enforcer, red dashed section border + bold heading drawer,
//! and block-bounds lookup by block ID or heading title.

use super::sch_ast::{append_schematic_nodes, escape_str, rect_box_sexpr, snap_127, text_sexpr, write_ast};
use super::sym_lib::{arg_str, as_f64, head_name, list_items, nth_val};
use lexpr::Value;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::Path;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SheetBlockRequest {
    pub id: String,
    pub title: String,
    #[serde(default)]
    pub row: Option<u8>,
    #[serde(default)]
    pub weight: Option<f64>,
    #[serde(default)]
    pub min_height_mm: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AllocatedBlockRect {
    pub block_number: usize,
    pub id: String,
    pub title: String,
    pub row: u8,
    pub x1: f64,
    pub y1: f64,
    pub x2: f64,
    pub y2: f64,
    pub header_band_bottom_y: f64,
    pub center_x: f64,
    pub center_y: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SheetPlanResult {
    pub file: String,
    pub paper: String,
    pub title: String,
    pub blocks: Vec<AllocatedBlockRect>,
}

pub(super) fn wrap_block_heading(title: &str, frame_width: f64) -> (String, f64) {
    let longest_word = title.split_whitespace().map(|word| word.chars().count()).max().unwrap_or(1);
    let available = (frame_width - 10.16).max(8.0);
    let size = 1.778_f64.min(available * 3.0 / (title.chars().count().max(1) as f64 * 0.95))
        .min(available / (longest_word as f64 * 0.95));
    let line_width = (((frame_width - 10.16).max(8.0) / (size * 0.95)).floor() as usize).max(6);
    let mut lines = Vec::new();
    let mut line = String::new();
    for word in title.split_whitespace() {
        if !line.is_empty() && line.chars().count() + word.chars().count() + 1 > line_width {
            lines.push(std::mem::take(&mut line));
        }
        if !line.is_empty() { line.push(' '); }
        line.push_str(word);
    }
    if !line.is_empty() { lines.push(line); }
    (lines.join("\n"), size)
}

pub(super) fn heading_key(title: &str) -> String {
    title.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn has_block_number_prefix(title: &str) -> bool {
    let mut chars = title.chars().peekable();
    let mut saw_digit = false;
    while chars.peek().is_some_and(|c| c.is_ascii_digit()) {
        saw_digit = true;
        chars.next();
    }
    saw_digit
        && matches!(chars.next(), Some('.' | ')'))
        && chars.peek().is_some_and(|c| c.is_whitespace())
}

pub(super) fn format_block_heading(idx: usize, raw_title: &str) -> String {
    let t = raw_title.trim();
    if t.is_empty() {
        format!("Block {}", idx + 1)
    } else if has_block_number_prefix(t) {
        t.to_string()
    } else {
        format!("{}. {}", idx + 1, t.to_uppercase())
    }
}

pub(super) fn set_sheet_paper_and_title(
    sch_path: &Path,
    paper: &str,
    title: Option<&str>,
) -> Result<(), String> {
    let raw = fs::read_to_string(sch_path).map_err(|e| format!("Failed reading {}: {}", sch_path.display(), e))?;
    let ast = lexpr::from_str(&raw).map_err(|e| format!("S-expression parse error: {}", e))?;
    let mut top_items: Vec<Value> = ast.list_iter().map(|it| it.cloned().collect()).ok_or("Malformed schematic root")?;

    let mut has_paper = false;
    let mut has_title_block = false;
    for node in &mut top_items {
        if head_name(node) == Some("paper") {
            has_paper = true;
            *node = lexpr::from_str(&format!("(paper \"{}\")", escape_str(paper))).unwrap_or_else(|_| node.clone());
        } else if head_name(node) == Some("title_block") {
            has_title_block = true;
            if let Some(t) = title.filter(|s| !s.trim().is_empty()) {
                *node = lexpr::from_str(&format!("(title_block (title \"{}\") (rev \"A\"))", escape_str(t)))
                    .unwrap_or_else(|_| node.clone());
            }
        }
    }
    if !has_paper {
        let insert_at = top_items.iter().position(|n| head_name(n) == Some("lib_symbols")).unwrap_or(1);
        if let Ok(pnode) = lexpr::from_str(&format!("(paper \"{}\")", escape_str(paper))) {
            top_items.insert(insert_at, pnode);
        }
    }
    if !has_title_block {
        if let Some(t) = title.filter(|s| !s.trim().is_empty()) {
            let insert_at = top_items.iter().position(|n| head_name(n) == Some("lib_symbols")).unwrap_or(1);
            if let Ok(tb) = lexpr::from_str(&format!("(title_block (title \"{}\") (rev \"A\"))", escape_str(t))) {
                top_items.insert(insert_at, tb);
            }
        }
    }
    write_ast(sch_path, &top_items)
}

pub(super) fn draw_block_frame(
    sch_path: &Path,
    bounds: [f64; 4],
    heading: &str,
) -> Result<(), String> {
    let [x1, y1, x2, y2] = bounds;
    let (wrapped, font) = wrap_block_heading(heading, x2 - x1);
    let nodes = vec![
        rect_box_sexpr(x1, y1, x2, y2),
        text_sexpr(&wrapped, snap_127(x1 + 3.81), snap_127(y1 + 5.08), 0.0, font),
    ];
    append_schematic_nodes(sch_path, &nodes)
}

fn infer_row(req: &SheetBlockRequest, idx: usize, total: usize, max_cols_per_row: usize) -> u8 {
    if total > 9 {
        let cols = max_cols_per_row.max(2);
        return ((idx / cols) + 1).min(250) as u8;
    }
    if let Some(r) = req.row {
        return r.clamp(1, 3);
    }
    let t = format!("{} {}", req.id, req.title).to_lowercase();
    if t.contains("power") || t.contains("supply") || t.contains("usb") || t.contains("battery") || t.contains("input") {
        return 1;
    }
    if t.contains("mcu") || t.contains("cpu") || t.contains("core") || t.contains("afe") || t.contains("sensor") || t.contains("control") {
        return 2;
    }
    if total <= 2 { 1 } else if idx < (total + 1) / 2 { 1 } else { 2 }
}

/// Computes non-overlapping 50-mil aligned row bands starting at top-left (12.7, 12.7),
/// enforcing 5.08 mm gutters and the KiCad bottom-right Title-Block Keep-Out for any block count.
pub fn allocate_sheet_grid(requests: &[SheetBlockRequest], paper: &str) -> Vec<AllocatedBlockRect> {
    let is_a4 = paper.eq_ignore_ascii_case("A4");
    let margin_x = 12.7;
    let [page_width, page_height] = paper_size_mm(paper);
    let max_x = snap_127(page_width - 12.7);
    let keepout_x = snap_127(page_width - 136.0);
    let gutter = 5.08;
    let min_block_w = 53.34_f64;
    let usable_w = (max_x - margin_x).max(min_block_w);
    let max_fit_cols = ((usable_w + gutter) / (min_block_w + gutter)).floor().max(1.0) as usize;
    let target_cols = if requests.len() > 9 {
        let sqrt_cols = (requests.len() as f64).sqrt().ceil() as usize;
        sqrt_cols.clamp(3, max_fit_cols.max(3))
    } else {
        max_fit_cols.max(3)
    };

    let total = requests.len();
    let mut assigned: Vec<(u8, f64, &SheetBlockRequest)> = requests
        .iter()
        .enumerate()
        .map(|(i, r)| (infer_row(r, i, total, target_cols), r.weight.unwrap_or(1.0).max(0.4), r))
        .collect();

    // Auto-rebalance if any semantic row overflows horizontal capacity on the chosen paper.
    let mut row_counts: std::collections::BTreeMap<u8, usize> = std::collections::BTreeMap::new();
    for (r, _, _) in &assigned {
        *row_counts.entry(*r).or_insert(0) += 1;
    }
    if row_counts.values().any(|&c| c > max_fit_cols) {
        let cols = max_fit_cols.max(2);
        for (i, item) in assigned.iter_mut().enumerate() {
            item.0 = ((i / cols) + 1).min(250) as u8;
        }
    }

    let mut active_rows_set = std::collections::BTreeSet::new();
    for (r, _, _) in &assigned {
        active_rows_set.insert(*r);
    }
    let active_rows: Vec<u8> = active_rows_set.into_iter().collect();
    let keepout_row: u8 = if is_a4 { 2 } else { (*active_rows.last().unwrap_or(&3)).max(3) };

    let mut sized_bands = std::collections::BTreeMap::new();
    if active_rows.len() > 3 || requests.iter().any(|req| req.min_height_mm.is_some()) {
        let minimums: Vec<_> = active_rows.iter().map(|row| {
            assigned.iter().filter(|(r, _, _)| r == row)
                .filter_map(|(_, _, req)| req.min_height_mm)
                .fold(50.80, f64::max)
        }).collect();
        let total: f64 = minimums.iter().sum();
        let bottom_margin = if !is_a4 && active_rows.len() <= 2 { 50.8 } else { 12.7 };
        let max_bottom = snap_127(page_height - bottom_margin);
        let available = page_height - 12.7 - bottom_margin - gutter * active_rows.len().saturating_sub(1) as f64;
        let scale = (available / total).min(1.0);
        let extra = ((available - total) / active_rows.len() as f64).max(0.0);
        let mut top = 12.7;
        for (&row, height) in active_rows.iter().zip(minimums) {
            let bottom = snap_127(top + (height * scale + extra).max(50.80));
            sized_bands.insert(row, (top, bottom.min(max_bottom)));
            top = snap_127(bottom + gutter);
        }
    }
    let row_band = |row: u8| -> (f64, f64) {
        if let Some(&band) = sized_bands.get(&row) { return band; }
        if is_a4 {
            match row {
                1 if active_rows.len() == 1 => (12.7, 152.4),
                1 => (12.7, 101.6),
                _ => (106.68, 196.85),
            }
        } else if active_rows.len() == 1 {
            (12.7, 190.5)
        } else if active_rows.len() == 2 {
            if row == active_rows[0] { (12.7, 127.0) } else { (132.08, 246.38) }
        } else {
            match row {
                1 => (12.7, 86.36),
                2 => (91.44, 205.74),
                _ => (210.82, 284.48),
            }
        }
    };

    let mut out = Vec::new();
    let mut num = 1usize;
    for &row in &active_rows {
        let items: Vec<(f64, &SheetBlockRequest)> = assigned
            .iter()
            .filter(|(r, _, _)| *r == row)
            .map(|(_, w, req)| (*w, *req))
            .collect();
        let (y1, y2) = row_band(row);
        let hits_title_keepout = y2 > page_height - 49.0 || (row >= keepout_row && (active_rows.len() >= 3 || is_a4));
        let row_max_x = if hits_title_keepout {
            snap_127(keepout_x - gutter)
        } else {
            max_x
        };
        let min_block_w = 53.34_f64;
        let sum_w: f64 = items.iter().map(|(w, _)| *w).sum();
        let avail_w = row_max_x - margin_x - gutter * (items.len().saturating_sub(1) as f64);
        let mut cx = margin_x;

        for (i, (w, req)) in items.iter().enumerate() {
            let remaining_min_w = (items.len() - 1 - i) as f64 * (min_block_w + gutter);
            let max_for_this = (row_max_x - cx - remaining_min_w).max(min_block_w);
            let bw = if i + 1 == items.len() {
                snap_127((row_max_x - cx).max(min_block_w))
            } else {
                snap_127((avail_w * (*w / sum_w)).max(min_block_w).min(max_for_this))
            };
            let x1 = snap_127(cx);
            let x2 = snap_127(x1 + bw);
            let heading = if has_block_number_prefix(req.title.trim()) {
                req.title.trim().to_string()
            } else {
                format!("{}. {}", num, req.title.trim().to_uppercase())
            };
            out.push(AllocatedBlockRect {
                block_number: num,
                id: req.id.clone(),
                title: heading,
                row,
                x1,
                y1,
                x2,
                y2,
                header_band_bottom_y: snap_127(y1 + 10.16),
                center_x: snap_127((x1 + x2) * 0.5),
                center_y: snap_127((y1 + 10.16 + y2) * 0.5),
            });
            num += 1;
            cx = snap_127(x2 + gutter);
        }
    }
    out
}

/// Allocates top-left-to-bottom-right red dashed block boxes + bold section headings
/// directly into `sch_path`.
pub fn plan_and_draw_sheet_blocks(
    sch_path: &Path,
    paper: Option<&str>,
    title: Option<&str>,
    requests: &[SheetBlockRequest],
) -> Result<SheetPlanResult, String> {
    if requests.is_empty() {
        return Err("ecad_plan_schematic_sheet requires at least one block".into());
    }
    let chosen_paper = paper.filter(|s| !s.trim().is_empty()).unwrap_or(if requests.len() <= 2 {
        "A4"
    } else if requests.len() <= 9 {
        "A3"
    } else if requests.len() <= 16 {
        "A2"
    } else if requests.len() <= 25 {
        "A1"
    } else {
        "A0"
    });
    let blocks = allocate_sheet_grid(requests, chosen_paper);

    let raw = fs::read_to_string(sch_path).map_err(|e| format!("Failed reading {}: {}", sch_path.display(), e))?;
    let ast = lexpr::from_str(&raw).map_err(|e| format!("S-expression parse error: {}", e))?;
    let mut top_items: Vec<Value> = ast.list_iter().map(|it| it.cloned().collect()).ok_or("Malformed schematic root")?;

    let mut has_title_block = false;
    for node in &mut top_items {
        if head_name(node) == Some("paper") {
            *node = lexpr::from_str(&format!("(paper \"{}\")", escape_str(chosen_paper))).unwrap_or_else(|_| node.clone());
        } else if head_name(node) == Some("title_block") {
            has_title_block = true;
            if let Some(t) = title.filter(|s| !s.trim().is_empty()) {
                *node = lexpr::from_str(&format!("(title_block (title \"{}\") (rev \"A\"))", escape_str(t)))
                    .unwrap_or_else(|_| node.clone());
            }
        }
    }
    if !has_title_block {
        if let Some(t) = title.filter(|s| !s.trim().is_empty()) {
            let insert_at = top_items.iter().position(|n| head_name(n) == Some("lib_symbols")).unwrap_or(1);
            if let Ok(tb) = lexpr::from_str(&format!("(title_block (title \"{}\") (rev \"A\"))", escape_str(t))) {
                top_items.insert(insert_at, tb);
            }
        }
    }
    write_ast(sch_path, &top_items)?;

    let mut nodes = Vec::new();
    for b in &blocks {
        nodes.push(rect_box_sexpr(b.x1, b.y1, b.x2, b.y2));
        let (heading, font) = wrap_block_heading(&b.title, b.x2 - b.x1);
        nodes.push(text_sexpr(&heading, snap_127(b.x1 + 3.81), snap_127(b.y1 + 5.08), 0.0, font));
    }
    append_schematic_nodes(sch_path, &nodes)?;

    Ok(SheetPlanResult {
        file: sch_path.to_string_lossy().to_string(),
        paper: chosen_paper.to_string(),
        title: title.unwrap_or("Schematic").to_string(),
        blocks,
    })
}

/// Finds an already-drawn red section box in `sch_path` by block ID, number, or heading substring.
pub fn find_existing_block_bounds(sch_path: &Path, query: &str) -> Option<(String, [f64; 4])> {
    find_matching_block_bounds(sch_path, query, true)
}

pub(super) fn find_existing_block_bounds_exact(sch_path: &Path, query: &str) -> Option<(String, [f64; 4])> {
    find_matching_block_bounds(sch_path, query, false)
}

fn find_matching_block_bounds(sch_path: &Path, query: &str, allow_fuzzy: bool) -> Option<(String, [f64; 4])> {
    let raw = fs::read_to_string(sch_path).ok()?;
    let ast = lexpr::from_str(&raw).ok()?;
    let items = list_items(&ast)?;
    let mut rects: Vec<[f64; 4]> = Vec::new();
    let mut texts: Vec<(String, f64, f64)> = Vec::new();
    for node in items {
        if head_name(node) == Some("rectangle") {
            let st = list_items(node)?.into_iter().find(|c| head_name(c) == Some("start"))?;
            let en = list_items(node)?.into_iter().find(|c| head_name(c) == Some("end"))?;
            let (x1, y1) = (nth_val(st, 1).and_then(as_f64)?, nth_val(st, 2).and_then(as_f64)?);
            let (x2, y2) = (nth_val(en, 1).and_then(as_f64)?, nth_val(en, 2).and_then(as_f64)?);
            rects.push([x1.min(x2), y1.min(y2), x1.max(x2), y1.max(y2)]);
        } else if head_name(node) == Some("text") {
            if let (Some(txt), Some(at)) = (arg_str(node, 1), list_items(node)?.into_iter().find(|c| head_name(c) == Some("at"))) {
                if let (Some(x), Some(y)) = (nth_val(at, 1).and_then(as_f64), nth_val(at, 2).and_then(as_f64)) {
                    texts.push((heading_key(txt), x, y));
                }
            }
        }
    }
    let q = heading_key(query).to_lowercase();
    if q.is_empty() { return None; }
    let q_norm = q.replace(['.', '_', '-', ' '], "");
    let mut exact = None;
    let mut fuzzy = None;
    for r in &rects {
        for (txt, tx, ty) in &texts {
            if *tx >= r[0] && *tx <= r[2] && *ty >= r[1] && *ty <= r[1] + 12.0 {
                let tl = txt.to_lowercase();
                let numbered = tl.split_once(". ").filter(|(prefix, _)| prefix.parse::<usize>().is_ok());
                if tl == q || numbered.is_some_and(|(number, title)| title == q || number == q) {
                    if exact.is_some() { return None; }
                    exact = Some((txt.clone(), *r));
                    continue;
                }
                let t_norm = tl.replace(['.', '_', '-', ' '], "");
                if allow_fuzzy && fuzzy.is_none()
                    && (tl.contains(&q) || q.contains(&tl) || (!q_norm.is_empty() && (t_norm.contains(&q_norm) || q_norm.contains(&t_norm))))
                {
                    fuzzy = Some((txt.clone(), *r));
                }
            }
        }
    }
    exact.or(fuzzy)
}

pub(super) use super::sch_sheet_pack::fit_built_frames;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DetectedBlockInfo {
    pub title: String,
    pub kind: String,
    pub bounds_mm: [f64; 4],
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SnipTargetResolution {
    pub ok: bool,
    pub file: String,
    pub paper: String,
    pub paper_mm: [f64; 2],
    pub matched_label: Option<String>,
    pub resolved_bounds_mm: Option<[f64; 4]>,
    pub available_blocks: Vec<DetectedBlockInfo>,
}

pub(super) fn paper_size_mm(paper: &str) -> [f64; 2] {
    match paper.trim().to_uppercase().as_str() {
        "A4" => [297.0, 210.0],
        "A2" => [594.0, 420.0],
        "A1" => [841.0, 594.0],
        "A0" => [1189.0, 841.0],
        "USLETTER" | "A" => [279.4, 215.9],
        "USLEGAL" => [355.6, 215.9],
        "USLEDGER" | "B" => [431.8, 279.4],
        _ => [420.0, 297.0], // A3 default
    }
}

/// Inspects any `.kicad_sch` (newly created or user-uploaded) to list functional block frames
/// & hierarchical sheets and resolve exact `[minX, minY, maxX, maxY]` mm bounds for a requested
/// `block` name/number OR `component_ref` (with configurable surrounding radius in mm).
pub fn inspect_snip_target(
    sch_path: &Path,
    block_query: Option<&str>,
    component_ref: Option<&str>,
    surroundings_mm: Option<f64>,
) -> Result<SnipTargetResolution, String> {
    let content = fs::read_to_string(sch_path)
        .map_err(|e| format!("Failed reading {}: {}", sch_path.display(), e))?;
    let ast = lexpr::from_str(&content)
        .map_err(|e| format!("Failed parsing {}: {}", sch_path.display(), e))?;
    let top_items = list_items(&ast).ok_or("Invalid schematic S-expression")?;

    let mut paper = "A3".to_string();
    let mut rects: Vec<[f64; 4]> = Vec::new();
    let mut texts: Vec<(String, f64, f64)> = Vec::new();
    let mut blocks: Vec<DetectedBlockInfo> = Vec::new();
    let mut comp_pos: Option<(String, f64, f64)> = None;
    let mut comp_positions: Vec<(f64, f64)> = Vec::new();
    let ref_q = component_ref.map(|r| r.trim().to_uppercase()).unwrap_or_default();

    for item in &top_items {
        match head_name(item) {
            Some("paper") => {
                if let Some(pstr) = arg_str(item, 1) {
                    paper = pstr.to_string();
                }
            }
            Some("rectangle") => {
                let mut s_xy: Option<(f64, f64)> = None;
                let mut e_xy: Option<(f64, f64)> = None;
                if let Some(parts) = list_items(item) {
                    for sub in parts {
                        if head_name(sub) == Some("start") {
                            if let (Some(x), Some(y)) = (nth_val(sub, 1).and_then(as_f64), nth_val(sub, 2).and_then(as_f64)) {
                                s_xy = Some((x, y));
                            }
                        } else if head_name(sub) == Some("end") {
                            if let (Some(x), Some(y)) = (nth_val(sub, 1).and_then(as_f64), nth_val(sub, 2).and_then(as_f64)) {
                                e_xy = Some((x, y));
                            }
                        }
                    }
                }
                if let (Some((x1, y1)), Some((x2, y2))) = (s_xy, e_xy) {
                    let b = [x1.min(x2), y1.min(y2), x1.max(x2), y1.max(y2)];
                    if (b[2] - b[0]) >= 25.0 && (b[3] - b[1]) >= 20.0 {
                        rects.push(b);
                    }
                }
            }
            Some("text") => {
                if let Some(txt) = arg_str(item, 1) {
                    if let Some(parts) = list_items(item) {
                        for sub in parts {
                            if head_name(sub) == Some("at") {
                                if let (Some(x), Some(y)) = (nth_val(sub, 1).and_then(as_f64), nth_val(sub, 2).and_then(as_f64)) {
                                    texts.push((heading_key(txt), x, y));
                                }
                            }
                        }
                    }
                }
            }
            Some("sheet") => {
                let mut at_xy: Option<(f64, f64)> = None;
                let mut sz_wh: Option<(f64, f64)> = None;
                let mut sname = "Sheet".to_string();
                if let Some(parts) = list_items(item) {
                    for sub in parts {
                        match head_name(sub) {
                            Some("at") => {
                                if let (Some(x), Some(y)) = (nth_val(sub, 1).and_then(as_f64), nth_val(sub, 2).and_then(as_f64)) {
                                    at_xy = Some((x, y));
                                }
                            }
                            Some("size") => {
                                if let (Some(w), Some(h)) = (nth_val(sub, 1).and_then(as_f64), nth_val(sub, 2).and_then(as_f64)) {
                                    sz_wh = Some((w, h));
                                }
                            }
                            Some("property") => {
                                if arg_str(sub, 1) == Some("Sheetname") {
                                    if let Some(v) = arg_str(sub, 2) { sname = v.to_string(); }
                                }
                            }
                            _ => {}
                        }
                    }
                }
                if let (Some((x, y)), Some((w, h))) = (at_xy, sz_wh) {
                    blocks.push(DetectedBlockInfo {
                        title: sname,
                        kind: "hierarchical_sheet".to_string(),
                        bounds_mm: [x - 10.0, y - 6.0, x + w + 10.0, y + h + 6.0],
                    });
                }
            }
            Some("symbol") => {
                let mut sym_ref = String::new();
                let mut sym_xy: Option<(f64, f64)> = None;
                if let Some(parts) = list_items(item) {
                    for sub in parts {
                        if head_name(sub) == Some("at") {
                            if let (Some(x), Some(y)) = (nth_val(sub, 1).and_then(as_f64), nth_val(sub, 2).and_then(as_f64)) {
                                sym_xy = Some((x, y));
                            }
                        } else if head_name(sub) == Some("property") && arg_str(sub, 1) == Some("Reference") {
                            if let Some(v) = arg_str(sub, 2) { sym_ref = v.to_string(); }
                        }
                    }
                }
                if let Some((x, y)) = sym_xy {
                    comp_positions.push((x, y));
                    if !ref_q.is_empty() && sym_ref.to_uppercase() == ref_q {
                        comp_pos = Some((sym_ref, x, y));
                    }
                }
            }
            _ => {}
        }
    }

    for (idx, b) in rects.iter().enumerate() {
        let bw = (b[2] - b[0]).abs();
        let bh = (b[3] - b[1]).abs();
        let has_component = comp_positions
            .iter()
            .any(|(cx, cy)| *cx >= b[0] && *cx <= b[2] && *cy >= b[1] && *cy <= b[3]);
        if bw < 35.0 || bh < 25.0 || !has_component {
            continue;
        }
        let heading = texts
            .iter()
            .filter(|(_, tx, ty)| *tx >= b[0] && *tx <= b[2] && *ty >= b[1] && *ty <= b[1] + 14.0)
            .min_by(|a, c| {
                (a.2 - (b[1] + 5.08))
                    .abs()
                    .total_cmp(&(c.2 - (b[1] + 5.08)).abs())
            })
            .or_else(|| {
                texts
                    .iter()
                    .filter(|(_, tx, ty)| {
                        *tx >= b[0] - 2.0 && *tx <= b[2] + 2.0 && *ty >= b[1] - 4.0 && *ty <= b[1] + 18.0
                    })
                    .min_by(|a, c| (a.2 - b[1]).abs().total_cmp(&(c.2 - b[1]).abs()))
            })
            .map(|(t, _, _)| t.clone())
            .unwrap_or_else(|| format!("Block {}", idx + 1));
        blocks.push(DetectedBlockInfo {
            title: heading,
            kind: "section_block".to_string(),
            bounds_mm: *b,
        });
    }

    let p_mm = paper_size_mm(&paper);
    let mut matched_label: Option<String> = None;
    let mut resolved_bounds_mm: Option<[f64; 4]> = None;

    if let Some(bq) = block_query.map(|s| s.trim()).filter(|s| !s.is_empty()) {
        let low = bq.to_lowercase();
        let by_idx = bq.parse::<usize>().ok().and_then(|n| if n >= 1 { blocks.get(n - 1) } else { None });
        let found = by_idx.or_else(|| {
            blocks.iter().find(|blk| {
                let tl = blk.title.to_lowercase();
                tl == low || tl.contains(&low) || low.contains(&tl)
            })
        });
        if let Some(blk) = found {
            matched_label = Some(blk.title.clone());
            let pad = surroundings_mm.unwrap_or(4.0).clamp(2.54, 20.32);
            let bounds = if surroundings_mm.is_some() && blk.kind == "section_block" {
                super::sch_ast::block_content_bounds(&top_items, blk.bounds_mm)?.unwrap_or(blk.bounds_mm)
            } else {
                blk.bounds_mm
            };
            resolved_bounds_mm = Some([
                (bounds[0] - pad).max(0.0),
                (bounds[1] - pad).max(0.0),
                (bounds[2] + pad).min(p_mm[0]),
                (bounds[3] + pad).min(p_mm[1]),
            ]);
        }
    } else if let Some((sref, cx, cy)) = comp_pos {
        let rad = surroundings_mm.unwrap_or(34.0).clamp(12.0, 120.0);
        matched_label = Some(sref);
        resolved_bounds_mm = Some([
            (cx - rad * 1.25).max(0.0),
            (cy - rad).max(0.0),
            (cx + rad * 1.25).min(p_mm[0]),
            (cy + rad).min(p_mm[1]),
        ]);
    }

    Ok(SnipTargetResolution {
        ok: true,
        file: sch_path.to_string_lossy().to_string(),
        paper,
        paper_mm: p_mm,
        matched_label,
        resolved_bounds_mm,
        available_blocks: blocks,
    })
}

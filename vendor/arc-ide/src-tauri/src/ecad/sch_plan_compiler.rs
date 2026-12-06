//! One-shot declarative schematic compiler: creates missing `.kicad_sch`/`.kicad_pro`,
//! allocates Row 1..3 functional frames or hierarchical child sheets, delegates 2.54mm block
//! placement + routing, runs label optimization, and asserts net connectivity checks.

use super::sch_block_engine::{
    build_block_with_fallback, BlockBuildResult, BlockBuildSpec, HierarchicalSheetBuildSpec,
    SchematicCompileOptions, SchematicConnectionCheck,
};
use super::sch_sheet_planner::find_existing_block_bounds_exact;
use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::Path;

fn collect_cross_block_nets(blocks: &[BlockBuildSpec]) -> BTreeSet<String> {
    let mut net_block_count: BTreeMap<String, usize> = BTreeMap::new();
    let mut cross_block_nets: BTreeSet<String> = BTreeSet::new();
    for block in blocks {
        let mut block_nets = BTreeSet::new();
        for c in &block.components {
            for net in c.pins.values() {
                let n = net.trim();
                if !n.is_empty() && !n.eq_ignore_ascii_case("NC") {
                    block_nets.insert(n.to_string());
                }
            }
        }
        for n in &block.hierarchical_nets {
            cross_block_nets.insert(n.trim().to_string());
        }
        for n in &block.power_flag_nets {
            cross_block_nets.insert(n.trim().to_string());
        }
        for n in block_nets {
            let count = net_block_count.entry(n.clone()).or_insert(0);
            *count += 1;
            if *count >= 2 {
                cross_block_nets.insert(n);
            }
        }
    }
    cross_block_nets
}

fn sanitize_child_filename(name: &str, raw_filename: &str) -> String {
    let trimmed = raw_filename.trim();
    if trimmed.is_empty() {
        let slug: String = name
            .to_lowercase()
            .chars()
            .map(|c| if c.is_ascii_alphanumeric() { c } else { '_' })
            .collect();
        format!("{}.kicad_sch", slug.trim_matches('_'))
    } else if trimmed.ends_with(".kicad_sch") {
        trimmed.to_string()
    } else {
        format!("{}.kicad_sch", trimmed)
    }
}

fn extract_schematic_uuid(raw: &str) -> Option<String> {
    let ast = lexpr::from_str(raw).ok()?;
    for node in super::sym_lib::list_items(&ast)? {
        if super::sym_lib::head_name(node) == Some("uuid") {
            if let Some(u) = super::sym_lib::arg_str(node, 1) {
                return Some(u.to_string());
            }
        }
    }
    None
}

fn has_existing_frames(sch_path: &Path) -> bool {
    let Ok(raw) = fs::read_to_string(sch_path) else {
        return false;
    };
    let Ok(ast) = lexpr::from_str(&raw) else {
        return false;
    };
    let Some(items) = super::sym_lib::list_items(&ast) else {
        return false;
    };
    items
        .iter()
        .any(|node| super::sym_lib::head_name(node) == Some("rectangle"))
}

fn rect_exists_near(sch_path: &Path, bounds: [f64; 4]) -> bool {
    let Ok(raw) = fs::read_to_string(sch_path) else {
        return false;
    };
    let Ok(ast) = lexpr::from_str(&raw) else {
        return false;
    };
    let Some(items) = super::sym_lib::list_items(&ast) else {
        return false;
    };
    for node in items {
        if super::sym_lib::head_name(node) == Some("rectangle") {
            let Some(children) = super::sym_lib::list_items(node) else { continue; };
            let Some(st) = children.iter().find(|c| super::sym_lib::head_name(c) == Some("start")) else { continue; };
            let Some(en) = children.iter().find(|c| super::sym_lib::head_name(c) == Some("end")) else { continue; };
            let (Some(sx), Some(sy)) = (
                super::sym_lib::nth_val(st, 1).and_then(super::sym_lib::as_f64),
                super::sym_lib::nth_val(st, 2).and_then(super::sym_lib::as_f64),
            ) else { continue; };
            let (Some(ex), Some(ey)) = (
                super::sym_lib::nth_val(en, 1).and_then(super::sym_lib::as_f64),
                super::sym_lib::nth_val(en, 2).and_then(super::sym_lib::as_f64),
            ) else { continue; };
            let rx1 = sx.min(ex);
            let ry1 = sy.min(ey);
            let rx2 = sx.max(ex);
            let ry2 = sy.max(ey);
            if (rx1 - bounds[0]).abs() < 1.5
                && (ry1 - bounds[1]).abs() < 1.5
                && (rx2 - bounds[2]).abs() < 1.5
                && (ry2 - bounds[3]).abs() < 1.5
            {
                return true;
            }
        }
    }
    false
}

fn existing_sheet_files(sch_path: &Path) -> BTreeSet<String> {
    let mut out = BTreeSet::new();
    let Ok(raw) = fs::read_to_string(sch_path) else {
        return out;
    };
    let Ok(ast) = lexpr::from_str(&raw) else {
        return out;
    };
    let Some(items) = super::sym_lib::list_items(&ast) else {
        return out;
    };
    for node in items {
        if super::sym_lib::head_name(node) == Some("sheet") {
            if let Some(children) = super::sym_lib::list_items(node) {
                for sub in children {
                    if super::sym_lib::head_name(sub) == Some("property")
                        && super::sym_lib::arg_str(sub, 1) == Some("Sheetfile")
                    {
                        if let Some(v) = super::sym_lib::arg_str(sub, 2) {
                            out.insert(v.to_string());
                        }
                    }
                }
            }
        }
    }
    out
}

fn ensure_companion_pro(sch_path: &Path, sch_text: &str) {
    let pro_path = sch_path.with_extension("kicad_pro");
    if !pro_path.exists() {
        let root_uuid = extract_schematic_uuid(sch_text).unwrap_or_default();
        let _ = super::sch_ast::create_kicad_pro_file(&pro_path, &root_uuid, false);
    }
}

fn auto_populate_power_flags(symbols: &Path, blocks: &mut [BlockBuildSpec]) {
    let mut rail_in: BTreeSet<String> = BTreeSet::new();
    let mut rail_out: BTreeSet<String> = BTreeSet::new();
    let mut already_flagged: BTreeSet<String> = BTreeSet::new();
    let mut rail_first_block: BTreeMap<String, usize> = BTreeMap::new();

    for (bi, block) in blocks.iter().enumerate() {
        for flag in &block.power_flag_nets {
            let clean = flag.trim().trim_start_matches('/').to_string();
            if !clean.is_empty() {
                already_flagged.insert(clean);
            }
        }
        for comp in &block.components {
            let Ok(detail) = super::sym_lib::get_symbol_detail(symbols, &comp.lib_id) else {
                continue;
            };
            for pin in &detail.pins {
                let net = super::sch_block_classify::pin_mapped_net(comp, &pin.number, &pin.name).trim();
                if net.is_empty()
                    || net.eq_ignore_ascii_case("NC")
                    || !super::sch_block_classify::is_rail(net)
                {
                    continue;
                }
                let et = pin.electrical_type.trim().to_ascii_lowercase();
                if et == "power_out" {
                    rail_out.insert(net.to_string());
                } else if et == "power_in" {
                    rail_in.insert(net.to_string());
                    rail_first_block.entry(net.to_string()).or_insert(bi);
                }
            }
        }
    }

    for rail in rail_in {
        if !rail_out.contains(&rail) && !already_flagged.contains(&rail) {
            if let Some(&bi) = rail_first_block.get(&rail) {
                if blocks[bi].power_flag_nets.len() < 4 {
                    blocks[bi].power_flag_nets.push(rail);
                }
            }
        }
    }
}

fn compile_single_sheet_plan(
    path: &Path,
    symbols: &Path,
    blocks_input: &[BlockBuildSpec],
    paper: Option<&str>,
    title: Option<&str>,
    compact_frames: bool,
    checks: &[SchematicConnectionCheck],
    create_pro: bool,
    allow_row_retry: bool,
) -> Result<Vec<BlockBuildResult>, String> {
    if blocks_input.is_empty() {
        return Err("Provide at least one block in one schematic plan.".into());
    }
    // Pre-warm unique symbols in parallel so block planning + placement hits DashMap cache instantaneously.
    let mut unique_libs: BTreeSet<String> = BTreeSet::new();
    for b in blocks_input {
        for part in &b.components {
            if !part.lib_id.trim().is_empty() {
                unique_libs.insert(part.lib_id.trim().to_string());
            }
        }
    }
    if unique_libs.len() > 1 {
        let lib_vec: Vec<String> = unique_libs.into_iter().collect();
        std::thread::scope(|s| {
            let workers = lib_vec.len().min(8);
            let chunk_size = (lib_vec.len() + workers - 1) / workers;
            for chunk in lib_vec.chunks(chunk_size.max(1)) {
                s.spawn(move || {
                    for lib_id in chunk {
                        let _ = super::sym_lib::get_symbol_detail(symbols, lib_id);
                    }
                });
            }
        });
    }
    let mut blocks_owned = blocks_input.to_vec();
    auto_populate_power_flags(symbols, &mut blocks_owned);
    let blocks = blocks_owned.as_slice();
    let folder = path.parent().ok_or("Missing project directory.")?;
    if !folder.exists() {
        fs::create_dir_all(folder).map_err(|error| error.to_string())?;
    }

    let total_parts: usize = blocks.iter().map(|b| b.components.len()).sum();
    let max_block_parts: usize = blocks.iter().map(|b| b.components.len()).max().unwrap_or(0);
    let chosen_paper = paper
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(if blocks.len() > 25 || total_parts > 220 {
            "A0"
        } else if blocks.len() > 16 || total_parts > 140 || max_block_parts >= 42 {
            "A1"
        } else if blocks.len() > 9 || total_parts > 75 || max_block_parts >= 22 {
            "A2"
        } else if blocks.len() > 2 || total_parts > 28 {
            "A3"
        } else {
            "A4"
        });
    let effective_title = title
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .or_else(|| path.file_stem().and_then(|s| s.to_str()));

    let scratch = tempfile::Builder::new()
        .prefix(".arc-plan-")
        .suffix(".kicad_sch")
        .tempfile_in(folder)
        .map_err(|error| error.to_string())?
        .into_temp_path();
    let draft: &Path = scratch.as_ref();

    let original_source = if path.exists() {
        let s = fs::read_to_string(path).map_err(|error| error.to_string())?;
        fs::write(draft, &s).map_err(|error| error.to_string())?;
        Some(s)
    } else {
        super::sch_ast::create_schematic_with_uuid(draft, chosen_paper, true)?;
        None
    };

    // Always stamp paper and real title on the draft so `.arc-plan-XXXXXX` never leaks
    // into `(title_block ...)` even when all blocks specify explicit `bounds`.
    super::sch_sheet_planner::set_sheet_paper_and_title(draft, chosen_paper, effective_title)?;

    let mut needs_frame_indices = Vec::new();
    for (idx, block) in blocks.iter().enumerate() {
        if block.bounds.is_some() {
            continue;
        }
        let lookup = block.title.as_deref().or(block.block_id.as_deref()).unwrap_or("");
        if lookup.is_empty() || find_existing_block_bounds_exact(draft, lookup).is_none() {
            needs_frame_indices.push(idx);
        }
    }

    let mut planned_frames = None;
    if !needs_frame_indices.is_empty() && !has_existing_frames(draft) {
        let requests: Vec<super::sch_sheet_planner::SheetBlockRequest> = needs_frame_indices
            .iter()
            .map(|&idx| {
                let b = &blocks[idx];
                let title_str = b
                    .title
                    .as_deref()
                    .or(b.block_id.as_deref())
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_string)
                    .unwrap_or_else(|| format!("Block {}", idx + 1));
                let id_str = b
                    .block_id
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_string)
                    .unwrap_or_else(|| format!("blk_{}", idx + 1));
                let n_parts = b.components.len();
                let total_pins: usize = b.components.iter().map(|p| p.pins.len()).sum();
                let est_weight = b
                    .weight
                    .unwrap_or_else(|| ((n_parts.max(2) as f64) * (1.0 + total_pins as f64 * 0.018)).sqrt());
                let tallest_symbol = b.components.iter().filter_map(|part| {
                    let detail = super::sym_lib::get_symbol_detail(symbols, &part.lib_id).ok()?;
                    Some(super::sch_block_grid::symbol_extents_at_angle(
                        &detail, part.angle.unwrap_or(0.0)
                    ).height())
                }).fold(0.0, f64::max);
                let passive_headroom = if n_parts >= 6 {
                    15.24 + ((n_parts - 6) as f64 / 8.0).floor().clamp(0.0, 8.0) * 10.16
                } else {
                    0.0
                };
                let pin_headroom = ((total_pins.saturating_sub(24) as f64) / 18.0).floor().clamp(0.0, 6.0) * 5.08;
                super::sch_sheet_planner::SheetBlockRequest {
                    id: id_str,
                    title: title_str,
                    row: b.row,
                    weight: Some(est_weight),
                    min_height_mm: Some(tallest_symbol + 45.72 + passive_headroom + pin_headroom),
                }
            })
            .collect();
        let plan = super::sch_sheet_planner::plan_and_draw_sheet_blocks(
            draft, Some(chosen_paper), effective_title, &requests,
        )?;
        planned_frames = Some(plan.blocks);
    }

    let cross_block_nets = collect_cross_block_nets(blocks);
    let mut receipts = Vec::with_capacity(blocks.len());
    for (idx, block) in blocks.iter().enumerate() {
        let fallback_name = format!("Block {}", idx + 1);
        let name = block
            .title
            .as_deref()
            .or(block.block_id.as_deref())
            .unwrap_or(&fallback_name);
        let mut spec = block.clone();
        if let Some(mut explicit_bounds) = spec.bounds {
            let [pw, ph] = super::sch_sheet_planner::paper_size_mm(chosen_paper);
            if !chosen_paper.eq_ignore_ascii_case("A4")
                && explicit_bounds[2] > pw - 131.0
                && explicit_bounds[3] > ph - 49.0
                && explicit_bounds[1] < ph - 110.0
            {
                let safe_y2 = super::sch_ast::snap_127(ph - 50.8);
                if safe_y2 - explicit_bounds[1] >= 50.8 {
                    explicit_bounds[3] = safe_y2;
                    spec.bounds = Some(explicit_bounds);
                }
            }
            let heading = super::sch_sheet_planner::format_block_heading(idx, name);
            spec.title = Some(heading.clone());
            if !rect_exists_near(draft, explicit_bounds) {
                super::sch_sheet_planner::draw_block_frame(draft, explicit_bounds, &heading)?;
            }
        } else {
            let frame = if let Some(frames) = &planned_frames {
                let generated_id = format!("blk_{}", idx + 1);
                let id = block.block_id.as_deref().map(str::trim)
                    .filter(|id| !id.is_empty()).unwrap_or(&generated_id);
                let frame = frames.iter().find(|frame| frame.id == id)
                    .ok_or_else(|| format!("Missing allocated schematic frame for block '{id}'."))?;
                Some((frame.title.clone(), [frame.x1, frame.y1, frame.x2, frame.y2]))
            } else {
                find_existing_block_bounds_exact(draft, name)
            };
            if let Some((heading, bounds)) = frame {
                spec.title = Some(heading);
                spec.bounds = Some(bounds);
            } else {
                spec.title = Some(super::sch_sheet_planner::format_block_heading(idx, name));
            }
        }
        let mut receipt = match build_block_with_fallback(draft, symbols, &spec, Some(&cross_block_nets)) {
            Err(error) if allow_row_retry
                && planned_frames.is_some()
                && block.row.is_some()
                && (error.starts_with("No clear wire and label lane")
                    || error.starts_with("Passive bank needs more vertical routing space")
                    || error.contains("does not fit within")
                    || error.contains("has no clear rail track")
                    || error.starts_with("Block '") && error.contains("too little space"))
                && blocks.iter().all(|block| {
                    block.bounds.is_none()
                        && !block.preserve_layout
                        && block.components.iter().all(|part| part.at_mm.is_none())
                }) =>
            {
                let mut retry = blocks_input.to_vec();
                retry[idx].row = None;
                return compile_single_sheet_plan(
                    path, symbols, &retry, paper, title, compact_frames, checks, create_pro, false,
                )
                .map(|mut receipts| {
                    receipts[idx].warnings.push(
                        "Used automatic row placement to provide enough room for wiring.".into(),
                    );
                    receipts
                })
                .map_err(|retry_error| format!("{error} Automatic row placement: {retry_error}"));
            }
            result => result?,
        };
        receipt.file = path.to_string_lossy().into_owned();
        receipts.push(receipt);
    }

    if compact_frames {
        super::sch_sheet_planner::fit_built_frames(draft, &mut receipts)?;
    }

    if !checks.is_empty() {
        let graph = super::net_types::SchematicNetGraph::from_schematic(draft)?;
        let net_of = |endpoint: &str| -> Result<usize, String> {
            let (component, pin) = endpoint
                .trim()
                .split_once('.')
                .ok_or_else(|| format!("Invalid endpoint '{endpoint}'; use ref.pin."))?;
            graph
                .pin_to_net
                .get(&(component.to_ascii_uppercase(), pin.to_string()))
                .copied()
                .ok_or_else(|| {
                    format!("No pin '{endpoint}' in the candidate schematic. No changes saved.")
                })
        };
        for check in checks {
            let from = net_of(&check.from)?;
            let to = net_of(&check.to)?;
            if (from != to) != check.different_nets {
                let condition = if check.different_nets { "separate" } else { "shared" };
                return Err(format!(
                    "{} ({}) and {} ({}) must have {condition} connectivity. No changes saved.",
                    check.from, graph.nets[from].name, check.to, graph.nets[to].name
                ));
            }
        }
    }

    let result = fs::read_to_string(draft).map_err(|error| error.to_string())?;
    super::sch_ast::publish_schematic_text(path, &result, original_source.as_deref())?;
    if create_pro {
        ensure_companion_pro(path, &result);
    }
    Ok(receipts)
}

fn auto_paginate_blocks_into_sheets(
    blocks: &[BlockBuildSpec],
    paper: Option<&str>,
    has_checks: bool,
    path_exists: bool,
) -> Option<Vec<HierarchicalSheetBuildSpec>> {
    if has_checks || path_exists || blocks.len() < 2 {
        return None;
    }
    let trimmed_paper = paper.map(str::trim).filter(|s| !s.is_empty());
    if let Some(p) = trimmed_paper {
        if p.eq_ignore_ascii_case("A2")
            || p.eq_ignore_ascii_case("A1")
            || p.eq_ignore_ascii_case("A0")
        {
            return None;
        }
    }
    let has_manual_layout = blocks.iter().any(|b| {
        b.bounds.is_some()
            || b.preserve_layout
            || b.components.iter().any(|c| c.at_mm.is_some())
    });
    if has_manual_layout {
        return None;
    }
    let is_a4 = trimmed_paper
        .map(|p| p.eq_ignore_ascii_case("A4"))
        .unwrap_or(false);
    let max_blocks_per_sheet: usize = if is_a4 { 2 } else { 6 };
    let max_comps_per_sheet: usize = if is_a4 { 18 } else { 42 };
    let total_comps: usize = blocks.iter().map(|b| b.components.len()).sum();
    if blocks.len() <= max_blocks_per_sheet && total_comps <= max_comps_per_sheet {
        return None;
    }

    let mut pages: Vec<Vec<BlockBuildSpec>> = Vec::new();
    let mut cur_page: Vec<BlockBuildSpec> = Vec::new();
    let mut cur_comps: usize = 0;

    for blk in blocks {
        let c_cnt = blk.components.len();
        let would_overflow = !cur_page.is_empty()
            && (cur_page.len() >= max_blocks_per_sheet || cur_comps + c_cnt > max_comps_per_sheet);
        if would_overflow {
            pages.push(std::mem::take(&mut cur_page));
            cur_comps = 0;
        }
        let mut cloned = blk.clone();
        cloned.row = None;
        cur_page.push(cloned);
        cur_comps += c_cnt;
    }
    if !cur_page.is_empty() {
        pages.push(cur_page);
    }
    if pages.len() < 2 {
        return None;
    }

    let sheet_paper = if is_a4 { "A4" } else { "A3" }.to_string();
    let mut out_sheets = Vec::with_capacity(pages.len());
    for (idx, page_blocks) in pages.into_iter().enumerate() {
        let lead = page_blocks
            .first()
            .and_then(|b| b.title.as_deref().or(b.block_id.as_deref()))
            .map(str::trim)
            .filter(|t| !t.is_empty())
            .unwrap_or("Circuit");
        let slug: String = lead
            .to_lowercase()
            .chars()
            .map(|c| if c.is_ascii_alphanumeric() { c } else { '_' })
            .collect::<String>()
            .trim_matches('_')
            .chars()
            .take(28)
            .collect();
        let slug_clean = if slug.is_empty() {
            "page".to_string()
        } else {
            slug
        };
        let sheet_name = format!("Sheet {} - {}", idx + 1, lead);
        let filename = format!("sheet_{}_{}.kicad_sch", idx + 1, slug_clean);
        out_sheets.push(HierarchicalSheetBuildSpec {
            name: sheet_name,
            filename,
            row: None,
            paper: Some(sheet_paper.clone()),
            ports: Vec::new(),
            blocks: page_blocks,
        });
    }
    Some(out_sheets)
}

pub(super) fn compile_schematic_plan_impl(
    path: &Path,
    symbols: &Path,
    opts: &SchematicCompileOptions,
) -> Result<Vec<BlockBuildResult>, String> {
    if opts.blocks.is_empty() && opts.sheets.is_empty() {
        return Err("Provide at least one block or hierarchical sheet in one schematic plan.".into());
    }

    if opts.sheets.is_empty() {
        if let Some(auto_sheets) = auto_paginate_blocks_into_sheets(
            &opts.blocks,
            opts.paper.as_deref(),
            !opts.checks.is_empty(),
            path.exists(),
        ) {
            let root_paper = opts
                .paper
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or("A3")
                .to_string();
            let paginated_opts = SchematicCompileOptions {
                paper: Some(root_paper),
                title: opts.title.clone(),
                blocks: Vec::new(),
                sheets: auto_sheets,
                compact_frames: opts.compact_frames,
                checks: Vec::new(),
            };
            return compile_schematic_plan_impl(path, symbols, &paginated_opts);
        }
        return compile_single_sheet_plan(
            path,
            symbols,
            &opts.blocks,
            opts.paper.as_deref(),
            opts.title.as_deref(),
            opts.compact_frames,
            &opts.checks,
            true,
            true,
        );
    }

    let folder = path.parent().ok_or("Missing project directory.")?;
    if !folder.exists() {
        fs::create_dir_all(folder).map_err(|error| error.to_string())?;
    }
    let chosen_paper = opts
        .paper
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("A3");
    if !path.exists() {
        let (_, root_uuid) = super::sch_ast::create_schematic_with_uuid(path, chosen_paper, false)?;
        let pro_path = path.with_extension("kicad_pro");
        if !pro_path.exists() {
            let _ = super::sch_ast::create_kicad_pro_file(&pro_path, &root_uuid, false);
        }
    } else if let Ok(raw) = fs::read_to_string(path) {
        ensure_companion_pro(path, &raw);
    }

    let existing_files = existing_sheet_files(path);
    let to_plan: Vec<super::sch_hierarchy::HierarchicalSheetSpec> = opts
        .sheets
        .iter()
        .filter(|s| !existing_files.contains(&sanitize_child_filename(&s.name, &s.filename)))
        .map(|s| super::sch_hierarchy::HierarchicalSheetSpec {
            name: s.name.clone(),
            filename: s.filename.clone(),
            row: s.row,
            ports: s.ports.clone(),
        })
        .collect();

    if !to_plan.is_empty() {
        super::sch_hierarchy::plan_hierarchical_sheets(
            path,
            Some(chosen_paper),
            opts.title.as_deref(),
            &to_plan,
        )?;
    }

    let mut all_receipts = Vec::new();
    if !opts.blocks.is_empty() {
        let root_receipts = compile_single_sheet_plan(
            path,
            symbols,
            &opts.blocks,
            Some(chosen_paper),
            opts.title.as_deref(),
            opts.compact_frames,
            &opts.checks,
            true,
            true,
        )?;
        all_receipts.extend(root_receipts);
    }

    let active_sheets: Vec<(std::path::PathBuf, &HierarchicalSheetBuildSpec)> = opts
        .sheets
        .iter()
        .filter(|sheet| !sheet.blocks.is_empty())
        .map(|sheet| {
            let child_file = sanitize_child_filename(&sheet.name, &sheet.filename);
            (folder.join(child_file), sheet)
        })
        .collect();
    let unique_targets: BTreeSet<&Path> = active_sheets.iter().map(|(p, _)| p.as_path()).collect();
    if active_sheets.len() > 1 && unique_targets.len() == active_sheets.len() {
        let results: Vec<Result<Vec<BlockBuildResult>, String>> = std::thread::scope(|s| {
            let handles: Vec<_> = active_sheets
                .iter()
                .map(|(child_path, sheet)| {
                    s.spawn(move || {
                        compile_single_sheet_plan(
                            child_path,
                            symbols,
                            &sheet.blocks,
                            sheet.paper.as_deref().or(Some(chosen_paper)),
                            Some(&sheet.name),
                            opts.compact_frames,
                            &[],
                            false,
                            true,
                        )
                    })
                })
                .collect();
            handles
                .into_iter()
                .map(|h| h.join().unwrap_or_else(|_| Err("Child sheet compiler thread panicked".into())))
                .collect()
        });
        for res in results {
            all_receipts.extend(res?);
        }
    } else {
        for (child_path, sheet) in active_sheets {
            let child_receipts = compile_single_sheet_plan(
                &child_path,
                symbols,
                &sheet.blocks,
                sheet.paper.as_deref().or(Some(chosen_paper)),
                Some(&sheet.name),
                opts.compact_frames,
                &[],
                false,
                true,
            )?;
            all_receipts.extend(child_receipts);
        }
    }

    Ok(all_receipts)
}

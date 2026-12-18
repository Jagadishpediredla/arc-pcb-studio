//! KiCad 2.54 mm grid-aligned functional block placement synthesizer.
//! Places anchors with shared top/right/left edge datums, snaps series parts
//! directly onto connected pin Y lines, aligns PullUp top pins and Shunt bottom
//! pins on exact horizontal rail datums, wires rails & nets, and verifies draft parity.

use super::sch_ast::{
    component_body_aabb, insert_schematic_nodes, note_sexpr, publish_schematic_ast,
    rect_box_sexpr, snap_127, text_sexpr, PlacedComponentInfo,
};
use super::sch_block_affinity::{
    collect_existing_sheet_bodies, legalize_non_overlapping_pos_with_p2p,
    order_series_by_connected_y, rebalance_series_by_ic_side, sort_rail_row_by_affinity,
};
use super::sch_block_batches::{
    partition_wire_batches, plan_vertical_batch_geometry, snap_series_to_pin_line, vertical_batch_pitch_mm,
};
use super::sch_block_bundles::{
    bank_pitch, compute_aligned_bank_targets, detect_block_bundles, plan_crystal_triplet_geometry,
    plan_reset_ladder_geometry, plan_voltage_divider_geometry,
};
use super::sch_block_classify::{
    classify_block_components, is_supply_rail, BlockLane, ClassifiedComponent,
};
use super::sch_block_contain::{
    center_and_contain_block, remove_duplicate_block_wires, update_rect_and_heading,
    verify_block_geometry, verify_draft_pin_parity,
};
use super::sch_block_engine::{BlockBuildResult, BlockBuildSpec, DeclarativeComponentSpec};
use super::sch_block_geometry::{
    clamp_x_for_pins, compute_component_envelope_with_direct_nets,
    compute_stage_columns_with_direct_nets, BLOCK_HEADER_MARGIN_MM, BLOCK_SIDE_MARGIN_MM,
    COMPONENT_GAP_MM,
};
use super::sch_block_grid::{
    align_bottom_to, align_left_to, align_right_to, align_top_to, ceil_grid, find_connected_pin_y,
    floor_grid, resolve_grid_cell, snap_grid, symbol_extents_at_angle,
};
use super::sch_block_orient::solve_component_angle;
use super::sch_block_symbols::ensure_and_insert_symbol_spec;
use super::sch_block_topology::{
    collect_same_net_anchors, compute_connector_aligned_y, compute_four_sided_band_margins,
    compute_multi_ic_xs,
};
use super::sch_block_wiring::wire_block_components;
use super::sch_label_fields::{drawn_body, find_child, get_prop_str};
use super::sch_label_optimizer::{optimize_schematic_fields, BlockLayout};
use super::sch_layout::{overlaps as bounds_overlaps, shift_symbol, Bounds};
use super::sch_sheet_planner::find_existing_block_bounds;
use super::sym_lib::{arg_str, as_f64, get_symbol_detail, head_name, list_items, nth_val, SymbolDetail};
use lexpr::Value;
use std::collections::{BTreeSet, HashMap};
use std::fs;
use std::path::Path;

pub(super) fn build_block_candidate(
    sch_path: &Path,
    sym_dir: &Path,
    spec: &BlockBuildSpec,
    cross_block_nets: Option<&BTreeSet<String>>,
    lane_offset: f64,
) -> Result<BlockBuildResult, String> {
    if spec.components.is_empty() {
        return Err("ecad_build_schematic_block requires at least one component".into());
    }
    let query = spec.title.as_deref().or(spec.block_id.as_deref()).unwrap_or("BLOCK");
    let (resolved_title, orig_bounds, mut auto_draw_box) = if let Some(b) = spec.bounds {
        let has_existing_box = find_existing_block_bounds(sch_path, query).is_some();
        (spec.title.clone().unwrap_or_else(|| query.to_string()), b, !has_existing_box)
    } else if let Some((t, b)) = find_existing_block_bounds(sch_path, query) {
        (t, b, false)
    } else {
        (spec.title.clone().unwrap_or_else(|| query.to_string()), [12.7, 12.7, 149.86, 101.6], true)
    };

    let auto_placed_block = spec
        .components
        .iter()
        .all(|p| p.at_mm.is_none() && p.grid_col.is_none() && p.grid_row.is_none());
    let can_expand_frame = !spec.preserve_layout && auto_placed_block;
    let mut bounds = orig_bounds;
    let [bx1, by1, mut bx2, mut by2] = bounds;
    let inner_top = ceil_grid(by1 + 17.78);
    let mut inner_bot = floor_grid(by2 - 12.7);

    let mut details = Vec::with_capacity(spec.components.len());
    for c in &spec.components {
        if c.at_mm.is_some_and(|[x, y]| !x.is_finite() || !y.is_finite()) {
            return Err(format!("{} has an invalid position.", c.reference));
        }
        let detail = get_symbol_detail(sym_dir, &c.lib_id)?;
        if let Some(pin) = c
            .pins
            .keys()
            .find(|key| !detail.pins.iter().any(|pin| pin.number == **key || pin.name == **key))
        {
            return Err(format!(
                "{} uses unknown pin '{}' on {}. No changes saved.",
                c.reference, pin, c.lib_id
            ));
        }
        details.push(detail);
    }

    let classified = classify_block_components(&spec.components, details);
    let bundles = detect_block_bundles(&classified);
    let batch_plan = partition_wire_batches(&classified, cross_block_nets, &bundles.claimed_refs);
    let by_lane = |lane: BlockLane| -> Vec<&ClassifiedComponent<'_>> {
        let mut items: Vec<&ClassifiedComponent<'_>> = classified
            .iter()
            .filter(|item| {
                item.lane == lane
                    && !bundles.claimed_refs.contains(&item.spec.reference)
                    && !batch_plan.claimed_refs.contains(&item.spec.reference)
            })
            .collect();
        items.sort_by_key(|item| {
            batch_plan
                .ref_to_batch
                .get(&item.spec.reference)
                .copied()
                .unwrap_or(usize::MAX)
        });
        items
    };
    let inputs = by_lane(BlockLane::Input);
    let in_series = by_lane(BlockLane::InputSeries);
    let main_ics = by_lane(BlockLane::MainIc);
    let out_series = by_lane(BlockLane::OutputSeries);
    let outputs = by_lane(BlockLane::Output);
    let pullups = by_lane(BlockLane::PullUp);
    let shunts = by_lane(BlockLane::Shunt);
    let testpoints = by_lane(BlockLane::TestPoint);

    let mut upstream_nets: BTreeSet<String> = BTreeSet::new();
    let mut downstream_nets: BTreeSet<String> = BTreeSet::new();
    for item in inputs.iter().chain(&in_series) {
        for n in item.spec.pins.values() {
            let t = n.trim();
            if !t.is_empty() && !t.eq_ignore_ascii_case("NC") {
                upstream_nets.insert(t.to_string());
            }
        }
    }
    for item in outputs.iter().chain(&main_ics) {
        for n in item.spec.pins.values() {
            let t = n.trim();
            if !t.is_empty() && !t.eq_ignore_ascii_case("NC") {
                if is_supply_rail(t) {
                    upstream_nets.insert(t.to_string());
                } else {
                    downstream_nets.insert(t.to_string());
                }
            }
        }
    }

    let half_pin_span = spec
        .components
        .iter()
        .flat_map(|part| part.pins.values())
        .map(|net| net.chars().count() as f64 * 0.90 + 6.35)
        .fold(17.78_f64, f64::max);
    let anchor_reach = main_ics
        .iter()
        .chain(&inputs)
        .chain(&outputs)
        .flat_map(|item| item.detail.pins.iter())
        .map(|pin| pin.rel_x.abs().max(pin.rel_y.abs()))
        .fold(0.0_f64, f64::max);
    let active_cols_count = [
        !inputs.is_empty(),
        !in_series.is_empty(),
        !main_ics.is_empty(),
        !out_series.is_empty(),
        !outputs.is_empty(),
    ]
    .into_iter()
    .filter(|&b| b)
    .count();
    let shunt_pitch = bank_pitch(&shunts, BlockLane::Shunt, &upstream_nets, &downstream_nets);
    let pullup_pitch = bank_pitch(&pullups, BlockLane::PullUp, &upstream_nets, &downstream_nets);
    if auto_placed_block {
        let min_frame_w = ceil_grid((half_pin_span * 2.0 + anchor_reach * 2.0 + 25.4).max(58.42));
        if bx2 - bx1 < min_frame_w {
            bx2 = ceil_grid(bx1 + min_frame_w);
        }
        if inner_top + 12.7 > inner_bot {
            by2 = ceil_grid(inner_top + 25.4);
            inner_bot = floor_grid(by2 - 12.7);
        }
        bounds = [bx1, by1, bx2, by2];
    }
    let mid_x = snap_grid((bx1 + bx2) * 0.5);
    let usable_half = ((bx2 - bx1) * 0.5 - half_pin_span).max(0.0);
    let cluster_half = f64::max(25.4, anchor_reach + 17.78)
        .max(active_cols_count.saturating_sub(1) as f64 * 17.78)
        .max(main_ics.len().saturating_sub(1) as f64 * (anchor_reach + 12.7))
        .max(shunts.len().saturating_sub(1) as f64 * shunt_pitch * 0.5 + 2.54)
        .max(pullups.len().saturating_sub(1) as f64 * pullup_pitch * 0.5 + 2.54)
        .min(usable_half);
    let inner_left = snap_grid(mid_x - cluster_half);
    let inner_right = snap_grid(mid_x + cluster_half);
    let inner_w = inner_right - inner_left;
    if inner_top + 12.7 > inner_bot || inner_w < 12.7 {
        return Err(format!(
            "Block '{}' has too little space for a readable layout. Resize the frame first.",
            resolved_title
        ));
    }

    let raw = fs::read_to_string(sch_path)
        .map_err(|e| format!("Failed reading {}: {}", sch_path.display(), e))?;
    let ast = lexpr::from_str(&raw).map_err(|e| format!("S-expression parse error: {}", e))?;
    let mut top_items: Vec<Value> = ast
        .list_iter()
        .map(|it| it.cloned().collect())
        .ok_or("Malformed schematic root")?;
    let mut references: BTreeSet<String> = top_items
        .iter()
        .filter(|item| head_name(item) == Some("symbol"))
        .filter_map(|item| {
            item.list_iter()?.find(|field| {
                head_name(field) == Some("property") && arg_str(field, 1) == Some("Reference")
            })
        })
        .filter_map(|field| arg_str(field, 2).map(str::to_ascii_uppercase))
        .collect();
    for part in &spec.components {
        let reference = part.reference.trim();
        if reference.is_empty() || !references.insert(reference.to_ascii_uppercase()) {
            return Err(format!(
                "Reference '{}' is empty or already exists. Use the component or net edit tool to modify a built block.",
                reference
            ));
        }
    }

    let mut nodes: Vec<String> = Vec::new();
    // If spec.bounds came from a fresh kicad.json without an existing rectangle in `top_items`,
    // double check `top_items` directly to avoid duplicating a pre-drawn compiler frame.
    if auto_draw_box {
        let already_in_ast = top_items.iter().any(|n| {
            head_name(n) == Some("rectangle")
                && n.list_iter().into_iter().flatten().any(|c| head_name(c) == Some("start"))
                && super::sch_sheet_planner::find_existing_block_bounds(sch_path, &resolved_title).is_some()
        });
        if already_in_ast {
            auto_draw_box = false;
        }
    }

    let (ic_extra_top, ic_extra_bot) = compute_four_sided_band_margins(&main_ics, &upstream_nets, &downstream_nets);
    let pullup_top_rail_y = snap_grid(inner_top + 2.54);
    let signal_top = if pullups.is_empty() { snap_grid(inner_top + ic_extra_top * 0.5) } else { snap_grid(pullup_top_rail_y + 17.78 + ic_extra_top * 0.5) };
    // Anchor small blocks to their component envelope, not the provisional shelf height.
    // Keep the full area available to complex blocks and to routing retries.
    let signal_floor = if !spec.preserve_layout && lane_offset.abs() <= 5.08 {
        let stack_height = |parts: &[&ClassifiedComponent<'_>]| parts.iter().map(|item| {
            let angle = solve_component_angle(item.spec, &item.detail, item.lane, &upstream_nets, &downstream_nets);
            symbol_extents_at_angle(&item.detail, angle).height() + 7.62
        }).sum::<f64>();
        let signal_height = [&inputs, &in_series, &main_ics, &out_series, &outputs]
            .into_iter().map(|items| stack_height(items)).fold(0.0, f64::max);
        let shunt_space = if shunts.is_empty() { 0.0 } else { 17.78 };
        inner_bot.min(signal_top + signal_height + ic_extra_bot * 0.5 + shunt_space + 15.24)
    } else {
        inner_bot
    };
    let signal_bot = if shunts.is_empty() { snap_grid((signal_floor - ic_extra_bot * 0.5).max(signal_top + 12.7)) } else { snap_grid((signal_floor - 17.78 - ic_extra_bot * 0.5).max(signal_top + 12.7)) };
    let signal_mid_y = snap_grid((signal_top + signal_bot) * 0.5);

    let active_stages: Vec<(BlockLane, &[&ClassifiedComponent<'_>])> = [
        (BlockLane::Input, inputs.as_slice()),
        (BlockLane::InputSeries, in_series.as_slice()),
        (BlockLane::MainIc, main_ics.as_slice()),
        (BlockLane::OutputSeries, out_series.as_slice()),
        (BlockLane::Output, outputs.as_slice()),
    ]
    .into_iter()
    .filter(|(_, items)| !items.is_empty())
    .collect();

    let stage_xs = compute_stage_columns_with_direct_nets(
        &active_stages,
        &upstream_nets,
        &downstream_nets,
        mid_x,
        inner_w,
        Some(&batch_plan.direct_wire_nets),
    );

    let anchor_max_h = main_ics
        .iter()
        .chain(&inputs)
        .map(|item| {
            let ang = solve_component_angle(item.spec, &item.detail, item.lane, &upstream_nets, &downstream_nets);
            symbol_extents_at_angle(&item.detail, ang).height()
        })
        .fold(10.16_f64, f64::max);
    let common_top_datum_y = snap_grid((signal_mid_y - anchor_max_h * 0.5).max(signal_top));

    let mut placed_parts: Vec<(&DeclarativeComponentSpec, PlacedComponentInfo, BlockLane)> = Vec::new();
    let mut placed_body_aabbs: Vec<Bounds> = collect_existing_sheet_bodies(&top_items, bounds);
    let mut placed_clear_aabbs: Vec<Bounds> = placed_body_aabbs.clone();
    let mut active_inner_bot = inner_bot;
    let make_safe_zone = |b: [f64; 4]| [
        b[0] + BLOCK_SIDE_MARGIN_MM,
        b[1] + BLOCK_HEADER_MARGIN_MM,
        b[2] - BLOCK_SIDE_MARGIN_MM,
        b[3] - BLOCK_SIDE_MARGIN_MM,
    ];
    let mut resolve_safe_pos = |spec_c: &DeclarativeComponentSpec, detail: &SymbolDetail, ang: f64, auto_x: f64, auto_y: f64, keep_rail_y: bool, placed: &[(&DeclarativeComponentSpec, PlacedComponentInfo, BlockLane)], cur_bounds: [f64; 4], cur_inner_bot: f64| -> [f64; 2] {
        let safe_zone = make_safe_zone(cur_bounds);
        let env = compute_component_envelope_with_direct_nets(spec_c, detail, ang, Some(&batch_plan.direct_wire_nets));
        let anchors = collect_same_net_anchors(spec_c, placed);
        let p2p = Some((spec_c, detail, ang, anchors.as_slice()));
        let connector = spec_c.lib_id.starts_with("Connector");
        let (auto_x, auto_y) = if keep_rail_y {
            (auto_x, auto_y + lane_offset)
        } else if connector {
            (auto_x + lane_offset, auto_y - lane_offset)
        } else {
            (auto_x - lane_offset, auto_y)
        };
        // Snap directly-wired 2-pin series passives onto the exact connected pin Y-line and
        // tightest clear grid X-line while preserving outer net-label footprint clearance.
        let [auto_x, auto_y] = if detail.pins.len() == 2 && !keep_rail_y && !anchors.is_empty()
            && !spec.preserve_layout && lane_offset == 0.0 && spec_c.at_mm.is_none()
            && spec_c.grid_col.is_none() && spec_c.grid_row.is_none()
        {
            snap_series_to_pin_line(
                spec_c, detail, ang, env, auto_x, auto_y, &anchors,
                &placed_body_aabbs, &placed_clear_aabbs, safe_zone,
            )
        } else {
            [auto_x, auto_y]
        };
        let [px, py] = if let Some([x, y]) = spec_c.at_mm {
            let (sx, sy) = (snap_127(x), snap_127(y));
            if placed_body_aabbs.iter().all(|&b| !bounds_overlaps(env.body_aabb_at(sx, sy), b, COMPONENT_GAP_MM * 0.5)) {
                [sx, sy]
            } else {
                legalize_non_overlapping_pos_with_p2p(sx, sy, env, &placed_body_aabbs, &placed_clear_aabbs, safe_zone, p2p)
            }
        } else if let Some(cell) = resolve_grid_cell(spec_c.grid_col, spec_c.grid_row, inner_left, inner_top, inner_right, cur_inner_bot) {
            legalize_non_overlapping_pos_with_p2p(cell[0], cell[1], env, &placed_body_aabbs, &placed_clear_aabbs, safe_zone, p2p)
        } else if keep_rail_y && lane_offset == 0.0
            && placed_body_aabbs.iter().all(|&b| !bounds_overlaps(env.body_aabb_at(auto_x, auto_y), b, COMPONENT_GAP_MM)) {
            [snap_grid(auto_x), snap_grid(auto_y)]
        } else {
            legalize_non_overlapping_pos_with_p2p(auto_x, auto_y, env, &placed_body_aabbs, &placed_clear_aabbs, safe_zone, p2p)
        };
        placed_body_aabbs.push(env.body_aabb_at(px, py));
        placed_clear_aabbs.push(env.clearance_aabb_at(px, py));
        [px, py]
    };

    for (lane, items) in [(BlockLane::MainIc, &main_ics), (BlockLane::Input, &inputs), (BlockLane::Output, &outputs)] {
        if items.is_empty() { continue; }
        let col_x = *stage_xs.get(&lane).unwrap_or(&mid_x);
        if lane == BlockLane::MainIc && items.len() > 1 {
            let single_row = compute_multi_ic_xs(items, &upstream_nets, &downstream_nets, col_x);
            let overflows_row = items.iter().zip(single_row.iter()).any(|(item, &(pref_x, ang))| {
                match clamp_x_for_pins(item.spec, &item.detail, ang, pref_x, bx1, bx2) {
                    Ok(clamped) => (clamped - pref_x).abs() > 2.54,
                    Err(_) => true,
                }
            });
            let sub_rows: Vec<&[&ClassifiedComponent<'_>]> = if overflows_row && items.len() >= 3 {
                let split = (items.len() + 1) / 2;
                vec![&items[..split], &items[split..]]
            } else {
                vec![items.as_slice()]
            };
            let mut row_top_y = common_top_datum_y;
            for sub in sub_rows {
                let xs = compute_multi_ic_xs(sub, &upstream_nets, &downstream_nets, col_x);
                let mut row_max_h = 10.16_f64;
                for (item, (pref_x, ang)) in sub.iter().zip(xs) {
                    let ext = symbol_extents_at_angle(&item.detail, ang);
                    row_max_h = row_max_h.max(ext.height());
                    let cx = clamp_x_for_pins(item.spec, &item.detail, ang, pref_x, bx1, bx2).unwrap_or(pref_x);
                    let [x, y] = resolve_safe_pos(item.spec, &item.detail, ang, cx, align_top_to(ext, row_top_y), false, &placed_parts, bounds, active_inner_bot);
                    let p = ensure_and_insert_symbol_spec(&mut top_items, sym_dir, item.spec, x, y, ang)?;
                    placed_parts.push((item.spec, p, lane));
                }
                row_top_y = snap_grid(row_top_y + row_max_h + 15.24);
            }
            continue;
        }
        let mut cursor_top_y = common_top_datum_y;
        let max_half_w = items.iter().map(|item| {
            let ang = solve_component_angle(item.spec, &item.detail, lane, &upstream_nets, &downstream_nets);
            symbol_extents_at_angle(&item.detail, ang).width() * 0.5
        }).fold(2.54_f64, f64::max);
        let (right_edge_datum, left_edge_datum) = (snap_grid(col_x + max_half_w), snap_grid(col_x - max_half_w));
        for item in items.iter() {
            let ang = solve_component_angle(item.spec, &item.detail, lane, &upstream_nets, &downstream_nets);
            let ext = symbol_extents_at_angle(&item.detail, ang);
            let edge_x = match lane {
                BlockLane::Input => align_right_to(ext, right_edge_datum),
                BlockLane::Output => align_left_to(ext, left_edge_datum),
                _ => col_x,
            };
            let cx = if matches!(lane, BlockLane::Input | BlockLane::Output) {
                match clamp_x_for_pins(item.spec, &item.detail, ang, edge_x, bx1, bx2) {
                    Ok(v) => v,
                    Err(e) if auto_placed_block => {
                        let mut resolved = None;
                        for _ in 0..4 {
                            bx2 = ceil_grid(bx2 + 40.64);
                            bounds = [bx1, by1, bx2, by2];
                            if let Ok(v) = clamp_x_for_pins(item.spec, &item.detail, ang, edge_x, bx1, bx2) {
                                resolved = Some(v);
                                break;
                            }
                        }
                        resolved.unwrap_or(edge_x)
                    }
                    Err(e) => return Err(format!("{e} in '{}'. No changes saved.", resolved_title)),
                }
            } else {
                clamp_x_for_pins(item.spec, &item.detail, ang, edge_x, bx1, bx2).unwrap_or(edge_x)
            };
            let min_cy = ceil_grid(by1 + BLOCK_HEADER_MARGIN_MM - ext.min_y);
            let max_cy = floor_grid(by2 - BLOCK_SIDE_MARGIN_MM - ext.max_y);
            let default_cy = if min_cy <= max_cy {
                align_top_to(ext, cursor_top_y).clamp(min_cy, max_cy)
            } else {
                align_top_to(ext, cursor_top_y)
            };
            let cy = if matches!(lane, BlockLane::Input | BlockLane::Output) {
                compute_connector_aligned_y(item.spec, &item.detail, ang, &placed_parts, default_cy, min_cy, max_cy.max(min_cy))
            } else {
                default_cy
            };
            let [x, y] = resolve_safe_pos(item.spec, &item.detail, ang, cx, cy, false, &placed_parts, bounds, active_inner_bot);
            let p = ensure_and_insert_symbol_spec(&mut top_items, sym_dir, item.spec, x, y, ang)?;
            cursor_top_y = ceil_grid(y + ext.max_y + 10.16);
            placed_parts.push((item.spec, p, lane));
        }
    }

    // Place detected structured bundles (vertical voltage dividers & crystal + dual load caps) aligned to anchors.
    for pair in &bundles.dividers {
        let fb_x = *stage_xs.get(&BlockLane::OutputSeries).unwrap_or(&snap_grid(mid_x + 25.4));
        let (dx, top_y, bot_y, top_ang, bot_ang) = plan_voltage_divider_geometry(pair, &placed_parts, &upstream_nets, &downstream_nets, fb_x, signal_mid_y);
        let [tx, ty] = resolve_safe_pos(pair.top.spec, &pair.top.detail, top_ang, dx, top_y, false, &placed_parts, bounds, active_inner_bot);
        let pt = ensure_and_insert_symbol_spec(&mut top_items, sym_dir, pair.top.spec, tx, ty, top_ang)?;
        placed_parts.push((pair.top.spec, pt, BlockLane::PullUp));
        let [bx, by] = resolve_safe_pos(pair.bot.spec, &pair.bot.detail, bot_ang, tx, bot_y, false, &placed_parts, bounds, active_inner_bot);
        let pb = ensure_and_insert_symbol_spec(&mut top_items, sym_dir, pair.bot.spec, bx, by, bot_ang)?;
        placed_parts.push((pair.bot.spec, pb, BlockLane::Shunt));
    }
    for tri in &bundles.crystals {
        let fb_x = *stage_xs.get(&BlockLane::InputSeries).unwrap_or(&snap_grid(mid_x - 25.4));
        let (xx, xy, xang, ca, cb, caa, cba) = plan_crystal_triplet_geometry(tri, &placed_parts, &upstream_nets, &downstream_nets, fb_x, signal_mid_y);
        let [px, py] = resolve_safe_pos(tri.xtal.spec, &tri.xtal.detail, xang, xx, xy, false, &placed_parts, bounds, active_inner_bot);
        let px_info = ensure_and_insert_symbol_spec(&mut top_items, sym_dir, tri.xtal.spec, px, py, xang)?;
        placed_parts.push((tri.xtal.spec, px_info, BlockLane::InputSeries));
        let (dx_shift, dy_shift) = (px - xx, py - xy);
        let [ax, ay] = resolve_safe_pos(tri.cap_a.spec, &tri.cap_a.detail, caa, ca[0] + dx_shift, ca[1] + dy_shift, true, &placed_parts, bounds, active_inner_bot);
        let pa = ensure_and_insert_symbol_spec(&mut top_items, sym_dir, tri.cap_a.spec, ax, ay, caa)?;
        placed_parts.push((tri.cap_a.spec, pa, BlockLane::Shunt));
        let [bx, by] = resolve_safe_pos(tri.cap_b.spec, &tri.cap_b.detail, cba, cb[0] + dx_shift, ay, true, &placed_parts, bounds, active_inner_bot);
        let pb = ensure_and_insert_symbol_spec(&mut top_items, sym_dir, tri.cap_b.spec, bx, by, cba)?;
        placed_parts.push((tri.cap_b.spec, pb, BlockLane::Shunt));
    }

    for rst in &bundles.reset_ladders {
        let fb_x = *stage_xs.get(&BlockLane::InputSeries).unwrap_or(&snap_grid(mid_x - 25.4));
        let (dx, top_y, bot_y, top_ang, bot_ang) = plan_reset_ladder_geometry(rst, &placed_parts, &upstream_nets, &downstream_nets, fb_x, signal_mid_y);
        let [tx, ty] = resolve_safe_pos(rst.res.spec, &rst.res.detail, top_ang, dx, top_y, false, &placed_parts, bounds, active_inner_bot);
        let pt = ensure_and_insert_symbol_spec(&mut top_items, sym_dir, rst.res.spec, tx, ty, top_ang)?;
        placed_parts.push((rst.res.spec, pt, BlockLane::PullUp));
        let [bx, by] = resolve_safe_pos(rst.cap.spec, &rst.cap.detail, bot_ang, tx, bot_y, false, &placed_parts, bounds, active_inner_bot);
        let pb = ensure_and_insert_symbol_spec(&mut top_items, sym_dir, rst.cap.spec, bx, by, bot_ang)?;
        placed_parts.push((rst.cap.spec, pb, BlockLane::Shunt));
    }

    let mut vbatch_cursor_x = *stage_xs.get(&BlockLane::OutputSeries).unwrap_or(&snap_grid(mid_x + 20.32));
    for vbatch in &batch_plan.vertical_batches {
        let fb_x = snap_grid(vbatch_cursor_x);
        vbatch_cursor_x = snap_grid(vbatch_cursor_x + vertical_batch_pitch_mm(vbatch, &batch_plan.direct_wire_nets));
        let (dx, top_y, bot_y, top_ang, bot_ang) = plan_vertical_batch_geometry(
            vbatch, &placed_parts, &upstream_nets, &downstream_nets, fb_x, signal_mid_y,
        );
        let [tx, ty] = resolve_safe_pos(vbatch.top.spec, &vbatch.top.detail, top_ang, dx, top_y, false, &placed_parts, bounds, active_inner_bot);
        let pt = ensure_and_insert_symbol_spec(&mut top_items, sym_dir, vbatch.top.spec, tx, ty, top_ang)?;
        placed_parts.push((vbatch.top.spec, pt, vbatch.top_lane));
        let [bx, by] = resolve_safe_pos(vbatch.bot.spec, &vbatch.bot.detail, bot_ang, tx, bot_y, false, &placed_parts, bounds, active_inner_bot);
        let pb = ensure_and_insert_symbol_spec(&mut top_items, sym_dir, vbatch.bot.spec, bx, by, bot_ang)?;
        placed_parts.push((vbatch.bot.spec, pb, vbatch.bot_lane));
    }

    let (bal_in_series, bal_out_series) = rebalance_series_by_ic_side(&in_series, &out_series, &placed_parts);
    for (lane, raw_items) in [(BlockLane::InputSeries, &bal_in_series), (BlockLane::OutputSeries, &bal_out_series)] {
        if raw_items.is_empty() { continue; }
        let items = order_series_by_connected_y(raw_items, &placed_parts);
        let col_x = *stage_xs.get(&lane).unwrap_or(&mid_x);
        let snapshot: Vec<_> = placed_parts.iter().map(|(s, p, _)| (*s, p.clone())).collect();
        let mut used_ys = Vec::new();
        let mut fallback_y = snap_grid(common_top_datum_y + 2.54);
        for item in items.iter() {
            let ang = solve_component_angle(item.spec, &item.detail, lane, &upstream_nets, &downstream_nets);
            let cx = clamp_x_for_pins(item.spec, &item.detail, ang, col_x, bx1, bx2).unwrap_or(col_x);
            let cy = find_connected_pin_y(item.spec, &snapshot, &used_ys, signal_top + 2.54, signal_bot - 2.54)
                .unwrap_or_else(|| {
                    while used_ys.iter().any(|&uy| (uy - fallback_y).abs() < 7.60) && fallback_y + 10.16 <= signal_bot - 2.54 {
                        fallback_y = snap_grid(fallback_y + 10.16);
                    }
                    let y = fallback_y.clamp(signal_top + 2.54, (signal_bot - 2.54).max(signal_top + 2.54));
                    fallback_y = snap_grid(fallback_y + 12.7);
                    y
                });
            used_ys.push(cy);
            let [x, y] = resolve_safe_pos(item.spec, &item.detail, ang, cx, cy, false, &placed_parts, bounds, active_inner_bot);
            let p = ensure_and_insert_symbol_spec(&mut top_items, sym_dir, item.spec, x, y, ang)?;
            placed_parts.push((item.spec, p, lane));
        }
    }

    let reserved_v: Vec<_> = placed_parts.iter().flat_map(|(_, p, _)| p.pins.iter())
        .filter(|pin| pin.outward_dy.abs() > 0.5)
        .map(|pin| {
            let end = pin.y + pin.outward_dy * 12.7;
            (pin.x, pin.y.min(end), pin.y.max(end))
        }).collect();
    let placed_bodies: Vec<_> = placed_parts.iter().map(|(_, c, _)| component_body_aabb(c)).collect();

    let mut rail_rows: Vec<(Vec<(&ClassifiedComponent, f64)>, BlockLane, f64)> = Vec::new();
    if !pullups.is_empty() {
        let sorted = sort_rail_row_by_affinity(&pullups, &placed_parts, mid_x);
        let capacity = ((inner_w + 0.01) / pullup_pitch).floor() as usize + 1;
        for (row, bank) in sorted.chunks(capacity).enumerate() {
            rail_rows.push((bank.to_vec(), BlockLane::PullUp, pullup_top_rail_y + row as f64 * 20.32));
        }
    }
    if !shunts.is_empty() {
        let sorted_shunts = sort_rail_row_by_affinity(&shunts, &placed_parts, mid_x);
        let mut shunt_row_y = signal_mid_y + anchor_reach.max(10.16) + 10.16 + ic_extra_bot * 0.5;
        if main_ics.is_empty() && shunts.len() > 3 {
            // Keep dense passive banks below the actual connector pin fanout.
            for (_, connector, _) in placed_parts.iter().filter(|(part, _, _)| part.lib_id.starts_with("Connector")) {
                for pin in &connector.pins {
                    shunt_row_y = shunt_row_y.max(pin.y + 22.86);
                }
            }
        }
        let bot_rail_pin_y = snap_grid(shunt_row_y.min(inner_bot - 2.54));
        // Reserve the same track pitch used by the bank placer. Leave one free
        // track for a blocked pin corridor and start a new row before saturation.
        let tracks = ((inner_w + 0.01) / shunt_pitch).floor() as usize + 1;
        let distinct_targets = sorted_shunts.windows(2).any(|pair| (pair[0].1 - pair[1].1).abs() > 0.05);
        let max_per_row = tracks.saturating_sub(usize::from(distinct_targets)).max(1);
        let rows = sorted_shunts.len().div_ceil(max_per_row);
        let row_step = if bot_rail_pin_y - (rows.saturating_sub(1) as f64 * 20.32) < inner_top {
            15.24
        } else {
            20.32
        };
        let total_span = rows.saturating_sub(1) as f64 * row_step;
        if auto_placed_block && inner_top + total_span + 2.54 > active_inner_bot {
            by2 = ceil_grid(inner_top + total_span + 17.78);
            active_inner_bot = floor_grid(by2 - 12.7);
            bounds = [bx1, by1, bx2, by2];
        }
        let bot_rail_pin_y = snap_grid(shunt_row_y.min(active_inner_bot - 2.54));
        let first = bot_rail_pin_y.min(active_inner_bot - 2.54 - total_span).max(inner_top);
        for (row, bank) in sorted_shunts.chunks(max_per_row).enumerate() {
            let y = snap_grid(first + row as f64 * row_step);
            if y < inner_top || y > active_inner_bot {
                return Err(format!("Passive bank needs more vertical routing space in '{resolved_title}'."));
            }
            rail_rows.push((bank.to_vec(), BlockLane::Shunt, y));
        }
    }
    for (items, lane, rail_pin_y) in rail_rows {
        if items.is_empty() { continue; }
        // A header and its support passives can share a horizontal band. Keep the
        // passives facing the header's pins so their signals can be wired directly.
        let header = if main_ics.is_empty() && lane_offset == 0.0 && !spec.preserve_layout
            && items.len() <= 3 {
            placed_parts.iter().filter(|(part, _, _)| part.lib_id.starts_with("Connector"))
                .map(|(_, part, _)| (part.x, part.y, part.pins.iter().map(|pin| pin.outward_dx).sum::<f64>()))
                .next().filter(|(_, _, dx)| dx.abs() > 0.5)
        } else { None };
        let header_gap = if items.len() == 1 { 17.78 } else { 25.4 };
        let row_center = header.filter(|(x, y, dx)| {
            let bank_end = *x + dx.signum() * (header_gap + (items.len()-1) as f64 * 12.7);
            bank_end >= bx1 + 15.24 && bank_end <= bx2 - 15.24
                && *y >= by1 + 30.48 && *y <= by2 - 20.32
        });
        let pitch = if lane == BlockLane::PullUp { pullup_pitch } else { shunt_pitch };
        let (bank_xs, spacing) = compute_aligned_bank_targets(&items, inner_left, inner_right, pitch);
        let mut occupied = Vec::<f64>::new();
        let mut last_supply = None;
        for (i, (item, _)) in items.iter().enumerate() {
            let ang = solve_component_angle(item.spec, &item.detail, lane, &upstream_nets, &downstream_nets);
            let ext = symbol_extents_at_angle(&item.detail, ang);
            let (row_cy, mut preferred, left, right) = if let Some((x, y, dx)) = row_center {
                (snap_grid(y), snap_grid(x + dx.signum() * (header_gap + i as f64 * 12.7)),
                    bx1 + 15.24, bx2 - 15.24)
            } else {
                let y = if lane == BlockLane::PullUp { align_top_to(ext, rail_pin_y) } else { align_bottom_to(ext, rail_pin_y) };
                (y, bank_xs[i], inner_left, inner_right)
            };
            let supply = item.spec.pins.values().find(|net| is_supply_rail(net));
            if lane == BlockLane::Shunt && lane_offset == 0.0 && row_center.is_none() && !main_ics.is_empty() {
                if let (Some(rail), Some((prev_rail, prev_x))) = (supply, last_supply) {
                    if prev_rail == rail {
                        let outward = if prev_x < mid_x { -1.0 } else { 1.0 };
                        let neighbor = prev_x + outward * spacing;
                        if neighbor >= left && neighbor <= right {
                            preferred = neighbor;
                        }
                    }
                }
            }
            let steps = ((right - left) / 1.27).ceil() as usize;
            let find_clear_x = |cy_try: f64, sp_try: f64, occ_list: &[f64]| -> Option<f64> {
                (0..=steps)
                    .flat_map(|step| [preferred - step as f64 * 1.27, preferred + step as f64 * 1.27])
                    .map(snap_grid)
                    .find(|x| *x >= left && *x <= right
                        && reserved_v.iter().all(|(rx, lo, hi)| {
                            (x - rx).abs() >= 7.62
                                || cy_try + ext.max_y + 7.62 < *lo
                                || cy_try + ext.min_y - 7.62 > *hi
                        })
                        && placed_bodies.iter().all(|b| cy_try + 7.62 < b.1 || cy_try - 7.62 > b.3 || *x < b.0 - 2.54 || *x > b.2 + 2.54)
                        && occ_list.iter().all(|occ| (x - occ).abs() >= sp_try - 0.01))
            };
            let mut chosen_cy = row_cy;
            let mut chosen_sx = find_clear_x(row_cy, spacing, &occupied);
            if chosen_sx.is_none() {
                'spill_search: for sp_try in [spacing, (spacing * 0.72).max(10.16)] {
                    for row_off in 0i32..=10 {
                        if row_off == 0 && (sp_try - spacing).abs() < 0.05 { continue; }
                        let cy_try = if lane == BlockLane::PullUp {
                            if row_off <= 4 {
                                snap_grid((row_cy - row_off as f64 * 15.24).max(inner_top))
                            } else {
                                snap_grid(row_cy + (row_off - 4) as f64 * 15.24)
                            }
                        } else {
                            snap_grid(row_cy + row_off as f64 * 15.24)
                        };
                        let mut occupied_other_rows: Vec<f64> = placed_parts.iter()
                            .filter(|(_, p, _)| (p.y - cy_try).abs() < 12.7)
                            .map(|(_, p, _)| p.x)
                            .collect();
                        if (cy_try - row_cy).abs() < 0.05 {
                            occupied_other_rows.extend_from_slice(&occupied);
                        }
                        if let Some(cx_ok) = find_clear_x(cy_try, sp_try, &occupied_other_rows) {
                            chosen_cy = cy_try;
                            chosen_sx = Some(cx_ok);
                            if auto_placed_block && cy_try + ext.max_y + 5.08 > active_inner_bot {
                                by2 = ceil_grid(cy_try + ext.max_y + 15.24);
                                active_inner_bot = floor_grid(by2 - 12.7);
                                bounds = [bx1, by1, bx2, by2];
                            }
                            break 'spill_search;
                        }
                    }
                }
            }
            let sx = match chosen_sx {
                Some(v) => v,
                None if auto_placed_block => {
                    let max_y_so_far = placed_parts
                        .iter()
                        .map(|(_, p, _)| component_body_aabb(p).3)
                        .fold(active_inner_bot, f64::max);
                    chosen_cy = ceil_grid(max_y_so_far + 15.24 - ext.min_y);
                    by2 = ceil_grid(by2.max(chosen_cy + ext.max_y + 15.24));
                    active_inner_bot = floor_grid(by2 - 12.7);
                    bounds = [bx1, by1, bx2, by2];
                    snap_grid(preferred.clamp(left, right))
                }
                None => {
                    return Err(format!(
                        "{} has no clear rail track in '{}'; enlarge or split the block.",
                        item.spec.reference, resolved_title
                    ));
                }
            };
            if (chosen_cy - row_cy).abs() < 0.05 {
                occupied.push(sx);
            }
            let [x, y] = resolve_safe_pos(item.spec, &item.detail, ang, sx, chosen_cy, true, &placed_parts, bounds, active_inner_bot);
            last_supply = supply.map(|rail| (rail, x));
            let p = ensure_and_insert_symbol_spec(&mut top_items, sym_dir, item.spec, x, y, ang)?;
            placed_parts.push((item.spec, p, lane));
        }
    }

    for (i, item) in testpoints.iter().enumerate() {
        let ang = solve_component_angle(item.spec, &item.detail, BlockLane::TestPoint, &upstream_nets, &downstream_nets);
        let ext = symbol_extents_at_angle(&item.detail, ang);
        let [x, y] = resolve_safe_pos(item.spec, &item.detail, ang, align_right_to(ext, snap_grid((inner_right - i as f64 * 12.7).max(inner_left))), align_top_to(ext, inner_top), false, &placed_parts, bounds, active_inner_bot);
        let p = ensure_and_insert_symbol_spec(&mut top_items, sym_dir, item.spec, x, y, ang)?;
        placed_parts.push((item.spec, p, BlockLane::TestPoint));
    }

    // Ensure every placed component's true drawn_body + pin AABB strictly fits inside
    // bounds (matching sch_label_optimizer's containment check) BEFORE wiring and label
    // routing so no valid block is ever rejected with "does not fit within".
    bounds = ensure_placed_bodies_fit_bounds(
        &mut top_items,
        &mut placed_parts,
        bounds,
        can_expand_frame,
        auto_placed_block,
    );

    let mut wired = wire_block_components(sch_path, sym_dir, spec, &resolved_title, bounds, auto_placed_block || can_expand_frame, &placed_parts, cross_block_nets, &mut top_items, &mut nodes)?;
    bounds = wired.updated_bounds;
    let [bx1, by1, bx2, by2] = bounds;
    let frame_resized = (bounds[0] - orig_bounds[0]).abs() > 0.01
        || (bounds[1] - orig_bounds[1]).abs() > 0.01
        || (bounds[2] - orig_bounds[2]).abs() > 0.01
        || (bounds[3] - orig_bounds[3]).abs() > 0.01;
    if auto_draw_box {
        nodes.push(rect_box_sexpr(bx1, by1, bx2, by2));
        let (heading, font) = super::sch_sheet_planner::wrap_block_heading(&resolved_title, bx2 - bx1);
        nodes.push(text_sexpr(&heading, snap_127(bx1 + 3.81), snap_127(by1 + 5.08), 0.0, font));
    } else if frame_resized {
        update_rect_and_heading(&mut top_items, orig_bounds, bounds, &resolved_title);
    }

    insert_schematic_nodes(&mut top_items, &nodes)?;
    let new_refs = placed_parts.iter().map(|(_, component, _)| component.reference.as_str()).collect();
    let opt = optimize_schematic_fields(sch_path, &mut top_items, Some(BlockLayout {
        title: &resolved_title, bounds, new_refs: &new_refs, labels: &wired.routed_labels,
    }))?;

    if can_expand_frame {
        super::sch_ast::compact_block_tracks(&mut top_items, bounds, &new_refs)?;
    }
    let final_bounds = center_and_contain_block(
        &mut top_items,
        bounds,
        &new_refs,
        &resolved_title,
        auto_draw_box || can_expand_frame || frame_resized,
        spec.notes.iter().take(2).filter(|n| !n.trim().is_empty()).count(),
        spec.preserve_layout,
    )?;
    let mut note_nodes: Vec<String> = Vec::new();
    let note_font = 1.15;
    let max_note_chars = ((final_bounds[2] - final_bounds[0] - 7.62) / note_font).floor().max(1.0) as usize;
    for (i, note) in spec.notes.iter().take(2).enumerate() {
        let collapsed = note.split_whitespace().collect::<Vec<_>>().join(" ");
        let mut clipped = collapsed.chars().take(max_note_chars.saturating_sub(1)).collect::<String>();
        if clipped.chars().count() < collapsed.chars().count() {
            clipped.push('…');
            wired.warnings.push("Long block note shortened to fit the frame.".into());
        }
        if !clipped.is_empty() {
            note_nodes.push(note_sexpr(
                &clipped,
                snap_127(final_bounds[0] + 3.81),
                snap_127(final_bounds[3] - 3.81 - i as f64 * 2.54),
                note_font,
            ));
        }
    }
    if !note_nodes.is_empty() {
        insert_schematic_nodes(&mut top_items, &note_nodes)?;
    }
    // Two route builders can emit the same edge in opposite directions. Fold
    // these before checking the draft, without merging any partial overlaps.
    remove_duplicate_block_wires(&mut top_items, final_bounds);
    let geom_warnings = verify_block_geometry(&top_items, final_bounds, &resolved_title)?;
    wired.warnings.extend(geom_warnings);

    verify_draft_pin_parity(sch_path, &top_items, &wired.expected_pins, &resolved_title)?;

    publish_schematic_ast(sch_path, &top_items, Some(&raw))?;
    if opt.residual_collisions > 0 {
        wired.warnings.push(format!("{} symbol field group(s) still collide on this sheet; inspect the layout before advancing.", opt.residual_collisions));
    }
    Ok(BlockBuildResult {
        ok: true,
        file: sch_path.to_string_lossy().to_string(),
        block_title: resolved_title,
        bounds_mm: final_bounds,
        placed_refs: placed_parts.iter().map(|(_, p, _)| p.reference.clone()).collect(),
        wired_nets: wired.wired_nets.into_iter().collect(),
        no_connect_count: wired.nc_count,
        labels_adjusted: opt.adjusted_count,
        label_collision_refs: opt.residual_refs,
        warnings: wired.warnings,
    })
}

/// Verifies that every newly placed symbol's true drawn outline (union pin AABB) fits strictly
/// inside the block frame margins required by `optimize_schematic_fields`.
/// If a component protrudes past the left/top margin (e.g. when `bx1`/`by1` hits the 10.16 mm
/// sheet margin or a preserved frame edge), shifts the placed symbols right/down on the 2.54 mm
/// grid BEFORE wiring and expands `bx2`/`by2` outward so nothing is ever rejected.
fn ensure_placed_bodies_fit_bounds(
    top_items: &mut [Value],
    placed_parts: &mut [(&DeclarativeComponentSpec, PlacedComponentInfo, BlockLane)],
    bounds: [f64; 4],
    can_expand_origin: bool,
    allow_shift: bool,
) -> [f64; 4] {
    if placed_parts.is_empty() {
        return bounds;
    }
    let [mut bx1, mut by1, mut bx2, mut by2] = bounds;
    let new_refs: BTreeSet<String> = placed_parts
        .iter()
        .map(|(_, c, _)| c.reference.clone())
        .collect();

    let (mut min_x, mut min_y, mut max_x, mut max_y) =
        (f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY);
    {
        let mut lib_drawings: HashMap<&str, &Value> = HashMap::new();
        for node in top_items.iter() {
            if head_name(node) == Some("lib_symbols") {
                if let Some(children) = list_items(node) {
                    for sym in children.into_iter().skip(1) {
                        if head_name(sym) == Some("symbol") {
                            if let Some(id) = arg_str(sym, 1) {
                                lib_drawings.insert(id, sym);
                            }
                        }
                    }
                }
            }
        }
        let mut sym_meta: HashMap<String, (u32, Option<String>)> = HashMap::new();
        for node in top_items.iter() {
            if head_name(node) == Some("symbol") {
                if let Some(r) = get_prop_str(node, "Reference") {
                    if new_refs.contains(&r) {
                        let unit = find_child(node, "unit")
                            .and_then(|u| nth_val(u, 1))
                            .and_then(as_f64)
                            .unwrap_or(1.0) as u32;
                        let mirror = find_child(node, "mirror")
                            .and_then(|m| nth_val(m, 1))
                            .and_then(Value::as_symbol)
                            .map(str::to_string);
                        sym_meta.insert(r, (unit, mirror));
                    }
                }
            }
        }
        for (_, comp, _) in placed_parts.iter() {
            let (a0, a1, a2, a3) = component_body_aabb(comp);
            let (mut c_min_x, mut c_min_y, mut c_max_x, mut c_max_y) = (a0, a1, a2, a3);
            let (unit, mirror) = sym_meta
                .get(&comp.reference)
                .map(|(u, m)| (*u, m.as_deref()))
                .unwrap_or((1, None));
            if let Some(sym) = lib_drawings.get(comp.lib_id.as_str()) {
                if let Some(db) = drawn_body(sym, unit, comp.x, comp.y, comp.angle, mirror) {
                    c_min_x = c_min_x.min(db.min_x);
                    c_min_y = c_min_y.min(db.min_y);
                    c_max_x = c_max_x.max(db.max_x);
                    c_max_y = c_max_y.max(db.max_y);
                }
            }
            min_x = min_x.min(c_min_x);
            min_y = min_y.min(c_min_y);
            max_x = max_x.max(c_max_x);
            max_y = max_y.max(c_max_y);
        }
    }

    if !min_x.is_finite() || !min_y.is_finite() {
        return bounds;
    }

    // Matches sch_label_optimizer.rs: clearance 0.65 + (left + 2.54, top + 10.16, right - 2.54, bottom - 5.08)
    let mut shift_dx = 0.0_f64;
    let mut shift_dy = 0.0_f64;

    if min_x < bx1 + 3.81 {
        if can_expand_origin {
            let expanded_left = floor_grid(min_x - 5.08).max(10.16);
            if expanded_left < bx1 {
                bx1 = expanded_left;
            }
        }
        if min_x < bx1 + 3.81 && allow_shift {
            shift_dx = ceil_grid((bx1 + 5.08) - min_x);
        } else if min_x < bx1 + 3.81 {
            let expanded_left = floor_grid(min_x - 5.08).max(2.54);
            if expanded_left < bx1 {
                bx1 = expanded_left;
            }
        }
    }

    if min_y < by1 + 11.43 {
        if can_expand_origin {
            let expanded_top = floor_grid(min_y - 12.7).max(10.16);
            if expanded_top < by1 {
                by1 = expanded_top;
            }
        }
        if min_y < by1 + 11.43 && allow_shift {
            shift_dy = ceil_grid((by1 + 12.7) - min_y);
        } else if min_y < by1 + 11.43 {
            let expanded_top = floor_grid(min_y - 12.7).max(2.54);
            if expanded_top < by1 {
                by1 = expanded_top;
            }
        }
    }

    if shift_dx.abs() > 0.01 || shift_dy.abs() > 0.01 {
        for node in top_items.iter_mut() {
            if head_name(node) == Some("symbol") {
                if let Some(r) = get_prop_str(node, "Reference") {
                    if new_refs.contains(&r) {
                        *node = shift_symbol(node, shift_dx, shift_dy);
                    }
                }
            }
        }
        for (_, comp, _) in placed_parts.iter_mut() {
            comp.x = snap_127(comp.x + shift_dx);
            comp.y = snap_127(comp.y + shift_dy);
            for pin in &mut comp.pins {
                pin.x = snap_127(pin.x + shift_dx);
                pin.y = snap_127(pin.y + shift_dy);
            }
        }
        max_x += shift_dx;
        max_y += shift_dy;
    }

    if max_x > bx2 - 3.81 {
        bx2 = ceil_grid(max_x + 5.08);
    }
    if max_y > by2 - 6.35 {
        by2 = ceil_grid(max_y + 7.62);
    }
    [bx1, by1, bx2, by2]
}

//! OBB SAT Slide-Off Legalizer, Multi-Seed Energy Objective & Collision-Free Slot Solver.
//! Extracted from `placement.rs` to keep placement orchestration and geometric legalization cleanly modular.

use crate::pcb::geometry::{check_obb_sat_overlap, BoundingBox2D};
use crate::pcb::model::{FootprintSemantic, PcbSemanticModel, Point2D};
use crate::pcb::placement_connectors::find_free_perimeter_slot;
use crate::pcb::placement_rules::{
    clamp_origin_to_board, clamp_origin_to_board_on_layer, classify_footprint, courtyard_box,
    courtyard_box_on_layer, courtyard_sub_boxes_on_layer_inflated, footprint_fits_board_bounds,
    infer_perimeter_edge, inflated_box, is_footprint_on_board_edge, is_gnd_pour_net,
    is_low_profile_smd_passive, is_perimeter_component, is_power_rail_net,
    is_sensitive_analog_net, is_switching_noise_net, label_unit_inflated_box,
    label_unit_sub_boxes_on_layer_inflated, net_hpwl_weight, normalize_cardinal,
    pad_copper_box_on_layer, rotated_courtyard_center, snap, snap_inside,
    strict_board_origin_bounds, FloorplanBlock, FunctionalCluster, ProximityClaim,
};
use std::collections::HashMap;

#[derive(Clone)]
pub(crate) struct PlacedState {
    pub fp_idx: usize,
    pub cluster: FunctionalCluster,
    pub x: f64,
    pub y: f64,
    pub rot: f64,
    pub layer: String,
    pub locked: bool,
    pub rot_locked: bool,
    pub edge_locked: bool,
    pub side_locked: bool,
    pub has_tht: bool,
    pub reason: String,
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn legalize_strict(
    model: &PcbSemanticModel,
    states: &mut [PlacedState],
    bbox: &BoundingBox2D,
    margin: f64,
    grid: f64,
    gap: f64,
    allow_double_sided: bool,
    keepouts: &[BoundingBox2D],
) -> Vec<String> {
    // Phase 1: Iterative OBB SAT MTV slide-off with O(1) SpatialGrid2D broad-phase (scales linearly to 10,000+ parts!)
    let pad_aabb = gap + 0.10;
    let mut aabbs: Vec<BoundingBox2D> = states
        .iter()
        .map(|s| inflated_box(s.x, s.y, s.rot, &model.footprints[s.fp_idx], pad_aabb))
        .collect();
    let mut sp_grid = crate::pcb::placement_spatial_grid::SpatialGrid2D::from_boxes(aabbs.clone(), bbox, 8.0);
    let mut nbr_buf: Vec<usize> = Vec::with_capacity(16);
    for _ in 0..28 {
        let mut moved_any = false;
        for i in 0..states.len() {
            sp_grid.query_overlapping_indices(&aabbs[i], &mut nbr_buf);
            for k_idx in 0..nbr_buf.len() {
                let j = nbr_buf[k_idx];
                if j <= i {
                    continue;
                }
                if states[i].layer != states[j].layer && !states[i].has_tht && !states[j].has_tht {
                    continue;
                }
                if aabbs[i].max_x <= aabbs[j].min_x || aabbs[j].max_x <= aabbs[i].min_x
                    || aabbs[i].max_y <= aabbs[j].min_y || aabbs[j].max_y <= aabbs[i].min_y
                {
                    continue;
                }
                let mut fa = model.footprints[states[i].fp_idx].clone();
                fa.x = states[i].x; fa.y = states[i].y; fa.rotation = states[i].rot;
                fa.courtyard_width += gap; fa.courtyard_length += gap;
                let mut fb = model.footprints[states[j].fp_idx].clone();
                fb.x = states[j].x; fb.y = states[j].y; fb.rotation = states[j].rot;
                fb.courtyard_width += gap; fb.courtyard_length += gap;

                if let Some((pen, mtv)) = check_obb_sat_overlap(&fa, &fb) {
                    if pen <= 0.01 { continue; }
                    let shift = pen + 0.25;
                    let fix_i = states[i].locked || states[i].edge_locked || is_perimeter_component(states[i].cluster);
                    let fix_j = states[j].locked || states[j].edge_locked || is_perimeter_component(states[j].cluster);
                    match (fix_i, fix_j) {
                        (false, false) => {
                            let (ax, ay) = clamp_origin_to_board(states[i].x - mtv.x * shift * 0.5, states[i].y - mtv.y * shift * 0.5, states[i].rot, &model.footprints[states[i].fp_idx], bbox, margin);
                            let (bx, by) = clamp_origin_to_board(states[j].x + mtv.x * shift * 0.5, states[j].y + mtv.y * shift * 0.5, states[j].rot, &model.footprints[states[j].fp_idx], bbox, margin);
                            states[i].x = snap(ax, grid); states[i].y = snap(ay, grid);
                            states[j].x = snap(bx, grid); states[j].y = snap(by, grid);
                            aabbs[i] = inflated_box(states[i].x, states[i].y, states[i].rot, &model.footprints[states[i].fp_idx], pad_aabb);
                            sp_grid.update(i, aabbs[i]);
                            aabbs[j] = inflated_box(states[j].x, states[j].y, states[j].rot, &model.footprints[states[j].fp_idx], pad_aabb);
                            sp_grid.update(j, aabbs[j]);
                            moved_any = true;
                        }
                        (true, false) => {
                            let (bx, by) = clamp_origin_to_board(states[j].x + mtv.x * shift, states[j].y + mtv.y * shift, states[j].rot, &model.footprints[states[j].fp_idx], bbox, margin);
                            states[j].x = snap(bx, grid); states[j].y = snap(by, grid);
                            aabbs[j] = inflated_box(states[j].x, states[j].y, states[j].rot, &model.footprints[states[j].fp_idx], pad_aabb);
                            sp_grid.update(j, aabbs[j]);
                            moved_any = true;
                        }
                        (false, true) => {
                            let (ax, ay) = clamp_origin_to_board(states[i].x - mtv.x * shift, states[i].y - mtv.y * shift, states[i].rot, &model.footprints[states[i].fp_idx], bbox, margin);
                            states[i].x = snap(ax, grid); states[i].y = snap(ay, grid);
                            aabbs[i] = inflated_box(states[i].x, states[i].y, states[i].rot, &model.footprints[states[i].fp_idx], pad_aabb);
                            sp_grid.update(i, aabbs[i]);
                            moved_any = true;
                        }
                        (true, true) => {}
                    }
                }
            }
        }
        if !moved_any { break; }
    }

    // Phase 2: Resolve any remaining colliding or out-of-bounds components cleanly
    let mut unplaced = Vec::new();
    for idx in 0..states.len() {
        if states[idx].locked { continue; }
        let fp = &model.footprints[states[idx].fp_idx];
        if is_state_legal(model, &states[idx], idx, states, bbox, margin, gap, keepouts) {
            continue;
        }
        let others: Vec<PlacedState> = states.iter().enumerate().filter(|(k, _)| *k != idx).map(|(_, s)| s.clone()).collect();
        let mut found = None;
        let strict_edge_only = matches!(
            states[idx].cluster,
            FunctionalCluster::EdgeConnector | FunctionalCluster::RfWirelessModule
        );
        if is_perimeter_component(states[idx].cluster) {
            let locked_edge: Option<&str> = if states[idx].edge_locked {
                Some(infer_perimeter_edge(
                    fp, states[idx].cluster, states[idx].x, states[idx].y, states[idx].rot, &states[idx].layer, bbox,
                ))
            } else {
                None
            };
            if let Some((px, py, pr)) = find_free_perimeter_slot(
                model, fp, states[idx].cluster, &states[idx].layer, states[idx].has_tht,
                None, states, Some(idx), bbox, margin, gap, grid, keepouts, locked_edge, idx,
            ) {
                found = Some((px, py, pr, states[idx].layer.clone()));
            } else if locked_edge.is_some() && states[idx].cluster == FunctionalCluster::EdgeConnector {
                if let Some((px, py, pr)) = find_free_perimeter_slot(
                    model, fp, states[idx].cluster, &states[idx].layer, states[idx].has_tht,
                    None, states, Some(idx), bbox, margin, gap, grid, keepouts, None, idx,
                ) {
                    found = Some((px, py, pr, states[idx].layer.clone()));
                }
            }
        }
        if found.is_none() && !strict_edge_only {
            let cand_rots: Vec<f64> = if states[idx].rot_locked {
                vec![states[idx].rot]
            } else {
                vec![
                    states[idx].rot,
                    normalize_cardinal(states[idx].rot + 90.0),
                    normalize_cardinal(states[idx].rot + 180.0),
                    normalize_cardinal(states[idx].rot + 270.0),
                ]
            };
            for cand_rot in cand_rots {
                if let Some((nx, ny)) = find_free_slot(model, fp, states[idx].x, states[idx].y, cand_rot, &states[idx].layer, states[idx].has_tht, &others, bbox, margin, gap, grid, keepouts) {
                    found = Some((nx, ny, cand_rot, states[idx].layer.clone()));
                    break;
                }
            }
        }
        if found.is_none() && allow_double_sided && !states[idx].side_locked && states[idx].layer == "F.Cu" && is_low_profile_smd_passive(fp) {
            if let Some((nx, ny)) = find_free_slot(model, fp, states[idx].x, states[idx].y, states[idx].rot, "B.Cu", false, &others, bbox, margin, gap, grid, keepouts) {
                found = Some((nx, ny, states[idx].rot, "B.Cu".to_string()));
            }
        }
        if let Some((nx, ny, nr, nl)) = found {
            states[idx].x = nx;
            states[idx].y = ny;
            states[idx].rot = nr;
            states[idx].layer = nl;
        } else {
            if !states[idx].edge_locked {
                let safe_m = margin.max(0.85);
                let (cx, cy) = clamp_origin_to_board_on_layer(states[idx].x, states[idx].y, states[idx].rot, &states[idx].layer, fp, bbox, safe_m);
                let (min_ox, max_ox, min_oy, max_oy) = strict_board_origin_bounds(states[idx].rot, &states[idx].layer, fp, states[idx].cluster, bbox, safe_m);
                states[idx].x = snap_inside(cx, min_ox, max_ox, grid);
                states[idx].y = snap_inside(cy, min_oy, max_oy, grid);
            }
            if !is_physical_state_legal(model, &states[idx], idx, states, bbox, margin, gap.min(0.20), keepouts) {
                unplaced.push(fp.reference.clone());
            }
        }
    }
    unplaced
}

#[inline]
fn any_sub_box_overlaps(a: &[BoundingBox2D], b: &[BoundingBox2D]) -> bool {
    for ba in a {
        for bb in b {
            if bb_overlaps(ba, bb) {
                return true;
            }
        }
    }
    false
}

fn sub_boxes_pair_overlap_area(
    a_fp: &FootprintSemantic,
    a_st: &PlacedState,
    b_fp: &FootprintSemantic,
    b_st: &PlacedState,
    gap: f64,
    a_single: &BoundingBox2D,
    b_single: &BoundingBox2D,
) -> f64 {
    let (_, _, raw_area) = a_single.overlap_area(b_single);
    if raw_area <= 0.0 || (a_fp.courtyard_sub_boxes.len() < 2 && b_fp.courtyard_sub_boxes.len() < 2) {
        return raw_area;
    }
    let ab = courtyard_sub_boxes_on_layer_inflated(a_st.x, a_st.y, a_st.rot, &a_st.layer, a_fp, gap);
    let bb = courtyard_sub_boxes_on_layer_inflated(b_st.x, b_st.y, b_st.rot, &b_st.layer, b_fp, gap);
    let mut sum = 0.0;
    for ba in &ab {
        for bbb in &bb {
            sum += ba.overlap_area(bbb).2;
        }
    }
    sum
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn is_state_legal(
    model: &PcbSemanticModel,
    st: &PlacedState,
    skip_idx: usize,
    all: &[PlacedState],
    bbox: &BoundingBox2D,
    margin: f64,
    gap: f64,
    keepouts: &[BoundingBox2D],
) -> bool {
    let fp = &model.footprints[st.fp_idx];
    if !is_footprint_on_board_edge(fp, st.cluster, st.x, st.y, st.rot, &st.layer, bbox, margin) {
        return false;
    }
    let st_compound = fp.courtyard_sub_boxes.len() >= 2;
    if !keepouts.is_empty() {
        if st_compound {
            let subs = fp.world_sub_courtyard_boxes_on_layer(st.x, st.y, st.rot, &st.layer);
            if subs.iter().any(|sb| keepouts.iter().any(|k| sb.overlap_area(k).2 > 0.01)) {
                return false;
            }
        } else {
            let raw = courtyard_box(st.x, st.y, st.rot, fp);
            if keepouts.iter().any(|k| raw.overlap_area(k).2 > 0.01) {
                return false;
            }
        }
    }
    let st_tht_or_perim = st.has_tht || is_perimeter_component(st.cluster);
    let big_gap = gap.max(0.85);
    let eff_gap = if st_tht_or_perim { big_gap } else { gap };
    let st_lbl_eff = label_unit_inflated_box(st.x, st.y, st.rot, &st.layer, fp, eff_gap);
    let st_lbl_big = if (big_gap - eff_gap).abs() > 1e-6 {
        label_unit_inflated_box(st.x, st.y, st.rot, &st.layer, fp, big_gap)
    } else {
        st_lbl_eff
    };
    let st_phys_eff = inflated_box(st.x, st.y, st.rot, fp, eff_gap);
    let st_phys_big = if (big_gap - eff_gap).abs() > 1e-6 {
        inflated_box(st.x, st.y, st.rot, fp, big_gap)
    } else {
        st_phys_eff
    };
    let st_reach = 0.72 * fp.courtyard_width.max(fp.courtyard_length).max(1.0)
        + fp.courtyard_offset_x.abs()
        + fp.courtyard_offset_y.abs()
        + big_gap
        + 1.8;

    !all.iter().enumerate().any(|(k, ex)| {
        if k == skip_idx { return false; }
        let same_side = ex.layer == st.layer;
        if !same_side && !ex.has_tht && !st.has_tht { return false; }
        let ex_fp = &model.footprints[ex.fp_idx];
        let ex_reach = 0.72 * ex_fp.courtyard_width.max(ex_fp.courtyard_length).max(1.0)
            + ex_fp.courtyard_offset_x.abs()
            + ex_fp.courtyard_offset_y.abs()
            + 1.8;
        let max_d = st_reach + ex_reach;
        if (st.x - ex.x).abs() > max_d || (st.y - ex.y).abs() > max_d {
            return false;
        }
        let ex_big = ex.has_tht || is_perimeter_component(ex.cluster);
        let pair_gap = if st_tht_or_perim || ex_big { big_gap } else { eff_gap };
        let (padded_a, padded_b) = if same_side {
            let a = if ex_big && !st_tht_or_perim { st_lbl_big } else { st_lbl_eff };
            (a, label_unit_inflated_box(ex.x, ex.y, ex.rot, &ex.layer, ex_fp, pair_gap))
        } else {
            let a = if ex_big && !st_tht_or_perim { st_phys_big } else { st_phys_eff };
            (a, inflated_box(ex.x, ex.y, ex.rot, ex_fp, pair_gap))
        };
        if !bb_overlaps(&padded_a, &padded_b) {
            return false;
        }
        if !st_compound && ex_fp.courtyard_sub_boxes.len() < 2 {
            return true;
        }
        let (subs_a, subs_b) = if same_side {
            (
                label_unit_sub_boxes_on_layer_inflated(st.x, st.y, st.rot, &st.layer, fp, pair_gap),
                label_unit_sub_boxes_on_layer_inflated(ex.x, ex.y, ex.rot, &ex.layer, ex_fp, pair_gap),
            )
        } else {
            (
                courtyard_sub_boxes_on_layer_inflated(st.x, st.y, st.rot, &st.layer, fp, pair_gap),
                courtyard_sub_boxes_on_layer_inflated(ex.x, ex.y, ex.rot, &ex.layer, ex_fp, pair_gap),
            )
        };
        any_sub_box_overlaps(&subs_a, &subs_b)
    })
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn is_physical_state_legal(
    model: &PcbSemanticModel,
    st: &PlacedState,
    skip_idx: usize,
    all: &[PlacedState],
    bbox: &BoundingBox2D,
    margin: f64,
    gap: f64,
    keepouts: &[BoundingBox2D],
) -> bool {
    let fp = &model.footprints[st.fp_idx];
    if !is_footprint_on_board_edge(fp, st.cluster, st.x, st.y, st.rot, &st.layer, bbox, margin) {
        return false;
    }
    let st_compound = fp.courtyard_sub_boxes.len() >= 2;
    if !keepouts.is_empty() {
        if st_compound {
            let subs = fp.world_sub_courtyard_boxes_on_layer(st.x, st.y, st.rot, &st.layer);
            if subs.iter().any(|sb| keepouts.iter().any(|k| sb.overlap_area(k).2 > 0.01)) {
                return false;
            }
        } else {
            let raw = courtyard_box(st.x, st.y, st.rot, fp);
            if keepouts.iter().any(|k| raw.overlap_area(k).2 > 0.01) {
                return false;
            }
        }
    }
    let st_box = inflated_box(st.x, st.y, st.rot, fp, gap);
    let st_reach = 0.72 * fp.courtyard_width.max(fp.courtyard_length).max(1.0)
        + fp.courtyard_offset_x.abs()
        + fp.courtyard_offset_y.abs()
        + gap
        + 0.8;
    !all.iter().enumerate().any(|(k, ex)| {
        if k == skip_idx { return false; }
        let shares = ex.layer == st.layer || ex.has_tht || st.has_tht;
        if !shares { return false; }
        let ex_fp = &model.footprints[ex.fp_idx];
        let ex_reach = 0.72 * ex_fp.courtyard_width.max(ex_fp.courtyard_length).max(1.0)
            + ex_fp.courtyard_offset_x.abs()
            + ex_fp.courtyard_offset_y.abs()
            + 0.8;
        let max_d = st_reach + ex_reach;
        if (st.x - ex.x).abs() > max_d || (st.y - ex.y).abs() > max_d {
            return false;
        }
        if !bb_overlaps(&st_box, &inflated_box(ex.x, ex.y, ex.rot, ex_fp, gap)) {
            return false;
        }
        if !st_compound && ex_fp.courtyard_sub_boxes.len() < 2 {
            return true;
        }
        let subs_a = courtyard_sub_boxes_on_layer_inflated(st.x, st.y, st.rot, &st.layer, fp, gap);
        let subs_b = courtyard_sub_boxes_on_layer_inflated(ex.x, ex.y, ex.rot, &ex.layer, ex_fp, gap);
        any_sub_box_overlaps(&subs_a, &subs_b)
    })
}

#[inline]
fn shift_bb(b: BoundingBox2D, dx: f64, dy: f64) -> BoundingBox2D {
    BoundingBox2D {
        min_x: b.min_x + dx,
        max_x: b.max_x + dx,
        min_y: b.min_y + dy,
        max_y: b.max_y + dy,
    }
}

#[inline]
fn bb_overlaps(a: &BoundingBox2D, b: &BoundingBox2D) -> bool {
    let ow = a.max_x.min(b.max_x) - a.min_x.max(b.min_x);
    if ow <= 0.002 {
        return false;
    }
    let oh = a.max_y.min(b.max_y) - a.min_y.max(b.min_y);
    ow > 0.002 && oh > 0.002 && (ow * oh) > 0.005
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn find_free_slot(
    model: &PcbSemanticModel,
    fp: &FootprintSemantic,
    start_x: f64,
    start_y: f64,
    rot: f64,
    layer: &str,
    has_tht: bool,
    others: &[PlacedState],
    bbox: &BoundingBox2D,
    margin: f64,
    gap: f64,
    grid: f64,
    keepouts: &[BoundingBox2D],
) -> Option<(f64, f64)> {
    let cl = classify_footprint(fp);
    let eff_gap = if has_tht { gap.max(1.0) } else { gap };
    let tight_margin = margin.min(0.85).max(0.75);
    let tight_gap = gap.min(0.25).max(0.15);

    // Precompute origin safety bounds once (enforces body >= 0.70mm, courtyard, AND copper pads >= 0.85mm)
    let (s_min_ox, s_max_ox, s_min_oy, s_max_oy) =
        strict_board_origin_bounds(rot, layer, fp, cl, bbox, margin);
    let (t_min_ox, t_max_ox, t_min_oy, t_max_oy) =
        strict_board_origin_bounds(rot, layer, fp, cl, bbox, tight_margin);

    // Precompute candidate local boxes around origin (0, 0) once — zero per-probe trig or allocation!
    let fp_compound = fp.courtyard_sub_boxes.len() >= 2;
    let rel_raw = courtyard_box_on_layer(0.0, 0.0, rot, layer, fp);
    let rel_lbl_base = label_unit_inflated_box(0.0, 0.0, rot, layer, fp, eff_gap);
    let rel_lbl_tht = label_unit_inflated_box(0.0, 0.0, rot, layer, fp, eff_gap.max(1.0));
    let rel_phys_base = inflated_box(0.0, 0.0, rot, fp, eff_gap);
    let rel_phys_tht = inflated_box(0.0, 0.0, rot, fp, eff_gap.max(1.0));
    let rel_tight = inflated_box(0.0, 0.0, rot, fp, tight_gap);

    let rel_sub_lbl_base = fp_compound.then(|| label_unit_sub_boxes_on_layer_inflated(0.0, 0.0, rot, layer, fp, eff_gap));
    let rel_sub_lbl_tht = fp_compound.then(|| label_unit_sub_boxes_on_layer_inflated(0.0, 0.0, rot, layer, fp, eff_gap.max(1.0)));
    let rel_sub_phys_base = fp_compound.then(|| courtyard_sub_boxes_on_layer_inflated(0.0, 0.0, rot, layer, fp, eff_gap));
    let rel_sub_phys_tht = fp_compound.then(|| courtyard_sub_boxes_on_layer_inflated(0.0, 0.0, rot, layer, fp, eff_gap.max(1.0)));
    let rel_sub_tight = fp_compound.then(|| courtyard_sub_boxes_on_layer_inflated(0.0, 0.0, rot, layer, fp, tight_gap));

    struct PrecompNeighbor {
        same_side: bool,
        ex_tht: bool,
        box_tier1: BoundingBox2D,
        box_tight: BoundingBox2D,
        sub_tier1: Option<Vec<BoundingBox2D>>,
        sub_tight: Option<Vec<BoundingBox2D>>,
    }
    let mut pre: Vec<PrecompNeighbor> = Vec::with_capacity(others.len());
    for ex in others {
        let same_side = ex.layer == layer;
        if !same_side && !ex.has_tht && !has_tht {
            continue;
        }
        let ex_fp = &model.footprints[ex.fp_idx];
        let ex_compound = ex_fp.courtyard_sub_boxes.len() >= 2;
        let pair_gap = eff_gap.max(if ex.has_tht { 1.0 } else { gap });
        let box_tier1 = if same_side {
            label_unit_inflated_box(ex.x, ex.y, ex.rot, &ex.layer, ex_fp, pair_gap)
        } else {
            inflated_box(ex.x, ex.y, ex.rot, ex_fp, pair_gap)
        };
        let box_tight = inflated_box(ex.x, ex.y, ex.rot, ex_fp, tight_gap);
        let sub_tier1 = if ex_compound {
            Some(if same_side {
                label_unit_sub_boxes_on_layer_inflated(ex.x, ex.y, ex.rot, &ex.layer, ex_fp, pair_gap)
            } else {
                courtyard_sub_boxes_on_layer_inflated(ex.x, ex.y, ex.rot, &ex.layer, ex_fp, pair_gap)
            })
        } else {
            None
        };
        let sub_tight = ex_compound.then(|| {
            courtyard_sub_boxes_on_layer_inflated(ex.x, ex.y, ex.rot, &ex.layer, ex_fp, tight_gap)
        });
        pre.push(PrecompNeighbor {
            same_side,
            ex_tht: ex.has_tht,
            box_tier1,
            box_tight,
            sub_tier1,
            sub_tight,
        });
    }

    let fits = |sx: f64, sy: f64| -> bool {
        if sx < s_min_ox - 1e-4 || sx > s_max_ox + 1e-4 || sy < s_min_oy - 1e-4 || sy > s_max_oy + 1e-4 {
            return false;
        }
        let raw = shift_bb(rel_raw, sx, sy);
        if !keepouts.is_empty() && keepouts.iter().any(|k| bb_overlaps(&raw, k)) {
            return false;
        }
        let a_lbl_base = shift_bb(rel_lbl_base, sx, sy);
        let a_lbl_tht = shift_bb(rel_lbl_tht, sx, sy);
        let a_phys_base = shift_bb(rel_phys_base, sx, sy);
        let a_phys_tht = shift_bb(rel_phys_tht, sx, sy);
        for ex in &pre {
            let a = match (ex.same_side, ex.ex_tht) {
                (true, true) => &a_lbl_tht,
                (true, false) => &a_lbl_base,
                (false, true) => &a_phys_tht,
                (false, false) => &a_phys_base,
            };
            if !bb_overlaps(a, &ex.box_tier1) {
                continue;
            }
            if !fp_compound && ex.sub_tier1.is_none() {
                return false;
            }
            let a_subs_opt = match (ex.same_side, ex.ex_tht) {
                (true, true) => rel_sub_lbl_tht.as_deref(),
                (true, false) => rel_sub_lbl_base.as_deref(),
                (false, true) => rel_sub_phys_tht.as_deref(),
                (false, false) => rel_sub_phys_base.as_deref(),
            };
            let b_subs: &[BoundingBox2D] = ex.sub_tier1.as_deref().unwrap_or(std::slice::from_ref(&ex.box_tier1));
            if let Some(a_subs) = a_subs_opt {
                for sa in a_subs {
                    let ssa = shift_bb(*sa, sx, sy);
                    if b_subs.iter().any(|sb| bb_overlaps(&ssa, sb)) {
                        return false;
                    }
                }
            } else if b_subs.iter().any(|sb| bb_overlaps(a, sb)) {
                return false;
            }
        }
        footprint_fits_board_bounds(fp, cl, sx, sy, rot, layer, bbox, margin)
    };

    let step_grid = grid.clamp(0.25, 1.0);
    let max_steps = ((bbox.width().max(bbox.height()) / step_grid).ceil() as usize).clamp(24, 64);
    let mut row_forbid: Vec<(f64, f64)> = Vec::with_capacity(24);
    if s_min_ox <= s_max_ox && s_min_oy <= s_max_oy {
        let mut probed: std::collections::HashSet<(i32, i32)> = std::collections::HashSet::with_capacity(128);
        for step in 0..max_steps {
            let r = (step as f64) * step_grid;
            let mut any_new = false;
            for (cx, cy) in [
                (start_x, start_y - r), (start_x + r, start_y), (start_x, start_y + r), (start_x - r, start_y),
                (start_x + r, start_y - r), (start_x - r, start_y + r), (start_x + r, start_y + r), (start_x - r, start_y - r),
            ] {
                let sx = snap_inside(cx, s_min_ox, s_max_ox, step_grid);
                let sy = snap_inside(cy, s_min_oy, s_max_oy, step_grid);
                let key = ((sx * 100.0).round() as i32, (sy * 100.0).round() as i32);
                if !probed.insert(key) {
                    continue;
                }
                any_new = true;
                if fits(sx, sy) {
                    return Some((sx, sy));
                }
            }
            if !any_new {
                break;
            }
        }
        // Row-filtered X-interval jump-ahead sweep: skips occupied ICs in O(1) instead of O(W*H*N)
        let sweep = step_grid.max(if pre.len() >= 60 { 1.35 } else if pre.len() >= 30 { 0.95 } else { 0.65 });
        let mut y = snap_inside(s_min_oy, s_min_oy, s_max_oy, sweep);
        while y <= s_max_oy + 1e-4 {
            row_forbid.clear();
            for ko in keepouts {
                if y + rel_raw.max_y > ko.min_y + 0.08 && y + rel_raw.min_y < ko.max_y - 0.08 {
                    row_forbid.push((ko.min_x - rel_raw.max_x, ko.max_x - rel_raw.min_x));
                }
            }
            for ex in &pre {
                let rel_a = match (ex.same_side, ex.ex_tht) {
                    (true, true) => &rel_lbl_tht,
                    (true, false) => &rel_lbl_base,
                    (false, true) => &rel_phys_tht,
                    (false, false) => &rel_phys_base,
                };
                let rel_subs_opt = match (ex.same_side, ex.ex_tht) {
                    (true, true) => rel_sub_lbl_tht.as_deref(),
                    (true, false) => rel_sub_lbl_base.as_deref(),
                    (false, true) => rel_sub_phys_tht.as_deref(),
                    (false, false) => rel_sub_phys_base.as_deref(),
                };
                if let (None, None) = (rel_subs_opt, ex.sub_tier1.as_deref()) {
                    if y + rel_a.max_y > ex.box_tier1.min_y + 0.08 && y + rel_a.min_y < ex.box_tier1.max_y - 0.08 {
                        row_forbid.push((ex.box_tier1.min_x - rel_a.max_x, ex.box_tier1.max_x - rel_a.min_x));
                    }
                } else {
                    let a_subs = rel_subs_opt.unwrap_or(std::slice::from_ref(rel_a));
                    let b_subs = ex.sub_tier1.as_deref().unwrap_or(std::slice::from_ref(&ex.box_tier1));
                    for sa in a_subs {
                        for sb in b_subs {
                            if y + sa.max_y > sb.min_y + 0.08 && y + sa.min_y < sb.max_y - 0.08 {
                                row_forbid.push((sb.min_x - sa.max_x, sb.max_x - sa.min_x));
                            }
                        }
                    }
                }
            }
            row_forbid.sort_by(|a, b| a.0.total_cmp(&b.0));
            let mut x = snap_inside(s_min_ox, s_min_ox, s_max_ox, sweep);
            let mut bi = 0usize;
            while x <= s_max_ox + 1e-4 {
                let mut jumped = false;
                while bi < row_forbid.len() && row_forbid[bi].1 <= x - 1e-4 {
                    bi += 1;
                }
                let mut k = bi;
                while k < row_forbid.len() && row_forbid[k].0 < x - 0.08 {
                    if row_forbid[k].1 > x + 0.08 {
                        let next_x = (((row_forbid[k].1 + 1e-3 - s_min_ox) / sweep).ceil() * sweep + s_min_ox).max(x + sweep);
                        x = next_x;
                        jumped = true;
                        break;
                    }
                    k += 1;
                }
                if jumped {
                    continue;
                }
                if fits(x, y) {
                    return Some((x, y));
                }
                x += sweep;
            }
            y += sweep;
        }
    }

    // Second-tier compact interior pass: tighten courtyard gap slightly while STILL strictly enforcing the board perimeter safety margin!
    let tight_fits = |sx: f64, sy: f64| -> bool {
        if sx < t_min_ox - 1e-4 || sx > t_max_ox + 1e-4 || sy < t_min_oy - 1e-4 || sy > t_max_oy + 1e-4 {
            return false;
        }
        let raw = shift_bb(rel_raw, sx, sy);
        if !keepouts.is_empty() && keepouts.iter().any(|k| bb_overlaps(&raw, k)) {
            return false;
        }
        let padded = shift_bb(rel_tight, sx, sy);
        for ex in &pre {
            if !bb_overlaps(&padded, &ex.box_tight) {
                continue;
            }
            if !fp_compound && ex.sub_tight.is_none() {
                return false;
            }
            let b_subs = ex.sub_tight.as_deref().unwrap_or(std::slice::from_ref(&ex.box_tight));
            if let Some(ref a_subs) = rel_sub_tight {
                for sa in a_subs {
                    let ssa = shift_bb(*sa, sx, sy);
                    if b_subs.iter().any(|sb| bb_overlaps(&ssa, sb)) {
                        return false;
                    }
                }
            } else if b_subs.iter().any(|sb| bb_overlaps(&padded, sb)) {
                return false;
            }
        }
        footprint_fits_board_bounds(fp, cl, sx, sy, rot, layer, bbox, tight_margin)
    };

    if t_min_ox <= t_max_ox && t_min_oy <= t_max_oy {
        let tight_sweep = if pre.len() >= 60 {
            1.15_f64.max(step_grid)
        } else if bbox.width() * bbox.height() < 1800.0 {
            0.45_f64.max(step_grid)
        } else {
            0.75_f64.max(step_grid)
        };
        let mut ty = snap_inside(t_min_oy, t_min_oy, t_max_oy, tight_sweep);
        while ty <= t_max_oy + 1e-4 {
            row_forbid.clear();
            for ko in keepouts {
                if ty + rel_raw.max_y > ko.min_y + 0.08 && ty + rel_raw.min_y < ko.max_y - 0.08 {
                    row_forbid.push((ko.min_x - rel_raw.max_x, ko.max_x - rel_raw.min_x));
                }
            }
            for ex in &pre {
                if rel_sub_tight.is_none() && ex.sub_tight.is_none() {
                    if ty + rel_tight.max_y > ex.box_tight.min_y + 0.08 && ty + rel_tight.min_y < ex.box_tight.max_y - 0.08 {
                        row_forbid.push((ex.box_tight.min_x - rel_tight.max_x, ex.box_tight.max_x - rel_tight.min_x));
                    }
                } else {
                    let a_subs = rel_sub_tight.as_deref().unwrap_or(std::slice::from_ref(&rel_tight));
                    let b_subs = ex.sub_tight.as_deref().unwrap_or(std::slice::from_ref(&ex.box_tight));
                    for sa in a_subs {
                        for sb in b_subs {
                            if ty + sa.max_y > sb.min_y + 0.08 && ty + sa.min_y < sb.max_y - 0.08 {
                                row_forbid.push((sb.min_x - sa.max_x, sb.max_x - sa.min_x));
                            }
                        }
                    }
                }
            }
            row_forbid.sort_by(|a, b| a.0.total_cmp(&b.0));
            let mut tx = snap_inside(t_min_ox, t_min_ox, t_max_ox, tight_sweep);
            let mut bi = 0usize;
            while tx <= t_max_ox + 1e-4 {
                let mut jumped = false;
                while bi < row_forbid.len() && row_forbid[bi].1 <= tx - 1e-4 {
                    bi += 1;
                }
                let mut k = bi;
                while k < row_forbid.len() && row_forbid[k].0 < tx - 0.08 {
                    if row_forbid[k].1 > tx + 0.08 {
                        let next_x = (((row_forbid[k].1 + 1e-3 - t_min_ox) / tight_sweep).ceil() * tight_sweep + t_min_ox).max(tx + tight_sweep);
                        tx = next_x;
                        jumped = true;
                        break;
                    }
                    k += 1;
                }
                if jumped {
                    continue;
                }
                if tight_fits(tx, ty) {
                    return Some((tx, ty));
                }
                tx += tight_sweep;
            }
            ty += tight_sweep;
        }
    }
    None
}

/// Auto-synthesized pin-level proximity target (Pillar 3):
/// Measures exact rotated pad-to-pad distance between critical pairs
/// (decoupling cap -> IC power pad, ESD diode -> connector pin, XTAL -> MCU OSC pin, pull-up -> IC/bus pin).
#[derive(Clone, Debug)]
pub(crate) struct PinProximityPair {
    pub si_a: usize,
    pub pad_a: usize,
    pub si_b: usize,
    pub pad_b: usize,
    pub max_dist_mm: f64,
    pub weight: f64,
}

/// Precomputed placement energy context shared across all Two-Stage SA iterations (zero per-step allocations).
#[derive(Clone, Debug)]
pub(crate) struct PlacementEnergyContext {
    pub community_ids: Vec<usize>,
    pub pin_pairs: Vec<PinProximityPair>,
    pub switching_nodes: Vec<usize>,
    pub sensitive_nodes: Vec<usize>,
}

/// Stage weights for Two-Stage "Expand -> Shrink" Simulated Annealing (Pillar 4).
#[derive(Clone, Copy, Debug)]
pub(crate) struct EnergyStageWeights {
    pub w_block: f64,
    pub w_overlap: f64,
    pub w_oob: f64,
    pub w_noise: f64,
    pub w_compact: f64,
}

impl Default for EnergyStageWeights {
    fn default() -> Self {
        Self {
            w_block: 1.0,
            w_overlap: 42.0,
            w_oob: 60.0,
            w_noise: 3.5,
            w_compact: 0.22,
        }
    }
}

/// Pillar-5 closed-loop quantitative verification summary.
#[derive(Clone, Debug)]
pub(crate) struct PlacementVerificationMetrics {
    pub signal_hpwl_excl_gnd_mm: f64,
    pub min_component_clearance_mm: f64,
    pub min_edge_pad_clearance_mm: f64,
    pub block_spread_mm: f64,
    pub mechanical_sanity_flags: Vec<String>,
}

#[inline]
fn world_pad_xy(fp: &FootprintSemantic, st: &PlacedState, pad_idx: usize) -> Point2D {
    let pad = &fp.pads[pad_idx];
    let rad = st.rot.to_radians();
    let (cos, sin) = (rad.cos(), rad.sin());
    Point2D {
        x: st.x + pad.rel_x * cos - pad.rel_y * sin,
        y: st.y + pad.rel_x * sin + pad.rel_y * cos,
    }
}

/// Builds the Pillar-3 context once per placement run:
/// - Louvain functional communities (for block cohesion even when schematic block hints are absent)
/// - Pin-level proximity pairs (decaps, ESD, crystals, pull-up/series resistors)
/// - Switching vs sensitive analog/RF node sets (for noise isolation)
pub(crate) fn build_energy_context(model: &PcbSemanticModel, states: &[PlacedState]) -> PlacementEnergyContext {
    let (community_ids, _) = crate::pcb::placement_bank_align::compute_louvain_communities(model, states);

    // Map net_id -> list of (state_idx, pad_idx)
    let mut net_pads: HashMap<u32, Vec<(usize, usize)>> = HashMap::new();
    let mut switching_nodes = Vec::new();
    let mut sensitive_nodes = Vec::new();

    for (si, st) in states.iter().enumerate() {
        let fp = &model.footprints[st.fp_idx];
        let mut has_sw = false;
        let mut has_sens = false;
        for (pi, pad) in fp.pads.iter().enumerate() {
            if pad.net_id == 0 { continue; }
            net_pads.entry(pad.net_id).or_default().push((si, pi));
            if is_switching_noise_net(&pad.net_name) { has_sw = true; }
            if is_sensitive_analog_net(&pad.net_name) { has_sens = true; }
        }
        if has_sw { switching_nodes.push(si); }
        if has_sens || matches!(st.cluster, FunctionalCluster::AnalogSensorRf | FunctionalCluster::RfWirelessModule) {
            if !has_sw { sensitive_nodes.push(si); }
        }
    }

    let mut pin_pairs: Vec<PinProximityPair> = Vec::new();
    for (si, st) in states.iter().enumerate() {
        let fp = &model.footprints[st.fp_idx];
        let ref_u = fp.reference.to_uppercase();
        let is_cap = ref_u.starts_with('C') && fp.pads.len() == 2;
        let is_res = ref_u.starts_with('R') && fp.pads.len() == 2;
        let is_xtal = (ref_u.starts_with('Y') || ref_u.starts_with('X')) && fp.pads.len() <= 4;
        let is_esd = st.cluster == FunctionalCluster::EsdProtection;

        if is_cap {
            // Decoupling cap: bridges a power rail and GND -> pin to nearest active IC's matching power pad
            let pwr_pad = fp.pads.iter().enumerate().find(|(_, p)| p.net_id > 0 && is_power_rail_net(&p.net_name));
            let has_gnd = fp.pads.iter().any(|p| p.net_id > 0 && is_gnd_pour_net(&p.net_name));
            if let (Some((pi_a, pwr)), true) = (pwr_pad, has_gnd) {
                if let Some(peers) = net_pads.get(&pwr.net_id) {
                    let cap_c = rotated_courtyard_center(st.x, st.y, st.rot, fp);
                    let best_ic = peers
                        .iter()
                        .filter(|&&(oj, _)| {
                            oj != si
                                && model.footprints[states[oj].fp_idx].pads.len() >= 4
                                && !is_perimeter_component(states[oj].cluster)
                        })
                        .min_by(|&&(oa, pa), &&(ob, pb)| {
                            let da = world_pad_xy(&model.footprints[states[oa].fp_idx], &states[oa], pa).dist(cap_c);
                            let db = world_pad_xy(&model.footprints[states[ob].fp_idx], &states[ob], pb).dist(cap_c);
                            da.total_cmp(&db)
                        });
                    if let Some(&(si_b, pad_b)) = best_ic {
                        pin_pairs.push(PinProximityPair {
                            si_a: si, pad_a: pi_a, si_b, pad_b, max_dist_mm: 3.5, weight: 3.2,
                        });
                    }
                }
            }
        } else if is_esd {
            // ESD protection -> pin to edge connector matching signal pad
            for (pi_a, pad) in fp.pads.iter().enumerate() {
                if pad.net_id == 0 || is_gnd_pour_net(&pad.net_name) { continue; }
                if let Some(peers) = net_pads.get(&pad.net_id) {
                    if let Some(&(si_b, pad_b)) = peers
                        .iter()
                        .find(|&&(oj, _)| oj != si && states[oj].cluster == FunctionalCluster::EdgeConnector)
                    {
                        pin_pairs.push(PinProximityPair {
                            si_a: si, pad_a: pi_a, si_b, pad_b, max_dist_mm: 4.5, weight: 3.0,
                        });
                        break;
                    }
                }
            }
        } else if is_xtal {
            // Crystal / oscillator -> pin to MCU matching XTAL/OSC pad
            for (pi_a, pad) in fp.pads.iter().enumerate() {
                if pad.net_id == 0 || is_gnd_pour_net(&pad.net_name) { continue; }
                if let Some(peers) = net_pads.get(&pad.net_id) {
                    if let Some(&(si_b, pad_b)) = peers
                        .iter()
                        .find(|&&(oj, _)| oj != si && model.footprints[states[oj].fp_idx].pads.len() >= 6)
                    {
                        pin_pairs.push(PinProximityPair {
                            si_a: si, pad_a: pi_a, si_b, pad_b, max_dist_mm: 4.0, weight: 4.0,
                        });
                        break;
                    }
                }
            }
        } else if is_res {
            // Series / pull-up resistor on a dedicated 2-4 pad signal net -> pin to its anchor IC/connector pad
            for (pi_a, pad) in fp.pads.iter().enumerate() {
                if pad.net_id == 0 || is_gnd_pour_net(&pad.net_name) || is_power_rail_net(&pad.net_name) {
                    continue;
                }
                if let Some(peers) = net_pads.get(&pad.net_id) {
                    if peers.len() <= 5 {
                        if let Some(&(si_b, pad_b)) = peers
                            .iter()
                            .find(|&&(oj, _)| oj != si && model.footprints[states[oj].fp_idx].pads.len() >= 4)
                        {
                            pin_pairs.push(PinProximityPair {
                                si_a: si, pad_a: pi_a, si_b, pad_b, max_dist_mm: 5.5, weight: 1.5,
                            });
                            break;
                        }
                    }
                }
            }
        }
    }

    PlacementEnergyContext {
        community_ids,
        pin_pairs,
        switching_nodes,
        sensitive_nodes,
    }
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn evaluate_energy(
    model: &PcbSemanticModel,
    states: &[PlacedState],
    bbox: &BoundingBox2D,
    margin: f64,
    gap: f64,
    keepouts: &[BoundingBox2D],
    proximity: &[ProximityClaim],
    block_map: &HashMap<String, &FloorplanBlock>,
) -> f64 {
    let ctx = build_energy_context(model, states);
    evaluate_energy_staged(
        model,
        states,
        bbox,
        margin,
        gap,
        keepouts,
        proximity,
        block_map,
        &ctx,
        EnergyStageWeights::default(),
    )
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn evaluate_energy_staged(
    model: &PcbSemanticModel,
    states: &[PlacedState],
    bbox: &BoundingBox2D,
    margin: f64,
    gap: f64,
    keepouts: &[BoundingBox2D],
    proximity: &[ProximityClaim],
    block_map: &HashMap<String, &FloorplanBlock>,
    ctx: &PlacementEnergyContext,
    weights: EnergyStageWeights,
) -> f64 {
    let (hpwl, crossings) = compute_hpwl_and_crossings(model, states);
    let mut overlap_pen = 0.0;
    let mut oob_pen = 0.0;
    let mut keepout_pen = 0.0;
    let mut block_pen = 0.0;
    let boxes: Vec<BoundingBox2D> = states
        .iter()
        .map(|s| inflated_box(s.x, s.y, s.rot, &model.footprints[s.fp_idx], gap))
        .collect();
    let mut occ_x0 = f64::INFINITY;
    let mut occ_x1 = f64::NEG_INFINITY;
    let mut occ_y0 = f64::INFINITY;
    let mut occ_y1 = f64::NEG_INFINITY;
    let mut interior_cnt = 0usize;
    let mut centers: Vec<Point2D> = Vec::with_capacity(states.len());
    // Track per-Louvain-community bounding boxes for Pillar-3 functional block cohesion
    let mut comm_boxes: HashMap<usize, (f64, f64, f64, f64, usize)> = HashMap::new();

    for i in 0..states.len() {
        let fp = &model.footprints[states[i].fp_idx];
        let raw = courtyard_box(states[i].x, states[i].y, states[i].rot, fp);
        let c = rotated_courtyard_center(states[i].x, states[i].y, states[i].rot, fp);
        centers.push(c);
        if !footprint_fits_board_bounds(fp, states[i].cluster, states[i].x, states[i].y, states[i].rot, &states[i].layer, bbox, margin) {
            oob_pen += weights.w_oob;
        }
        for k in keepouts { keepout_pen += raw.overlap_area(k).2 * 12.0; }
        if let Some(blk) = block_map.get(&fp.reference.to_uppercase()) {
            let b_box = BoundingBox2D {
                min_x: blk.region_x_mm, min_y: blk.region_y_mm,
                max_x: blk.region_x_mm + blk.width_mm, max_y: blk.region_y_mm + blk.height_mm,
            };
            block_pen += b_box.point_distance(c) * 14.0 * weights.w_block;
        }
        if !is_perimeter_component(states[i].cluster) && states[i].cluster != FunctionalCluster::MechanicalLocked {
            occ_x0 = occ_x0.min(raw.min_x);
            occ_x1 = occ_x1.max(raw.max_x);
            occ_y0 = occ_y0.min(raw.min_y);
            occ_y1 = occ_y1.max(raw.max_y);
            interior_cnt += 1;
            if let Some(&cid) = ctx.community_ids.get(i) {
                let e = comm_boxes.entry(cid).or_insert((c.x, c.y, c.x, c.y, 0));
                e.0 = e.0.min(c.x); e.1 = e.1.min(c.y); e.2 = e.2.max(c.x); e.3 = e.3.max(c.y); e.4 += 1;
            }
        }
    }

    // Functional block cohesion spread (Pillar 3): penalize bounding-box half-perimeter of each Louvain subcircuit
    let mut cohesion_pen = 0.0;
    for (_cid, &(x0, y0, x1, y1, cnt)) in &comm_boxes {
        if cnt >= 2 {
            cohesion_pen += ((x1 - x0) + (y1 - y0)) * 0.48 * weights.w_block;
        }
    }

    // Switching-vs-Analog/RF Noise Isolation repulsion (Pillar 3)
    let mut noise_pen = 0.0;
    if weights.w_noise > 0.0 && !ctx.switching_nodes.is_empty() && !ctx.sensitive_nodes.is_empty() {
        for &si in &ctx.switching_nodes {
            for &sj in &ctx.sensitive_nodes {
                if si == sj { continue; }
                let d = centers[si].dist(centers[sj]);
                if d < 6.0 {
                    noise_pen += (6.0 - d) * weights.w_noise;
                }
            }
        }
    }

    // Spatial-hash accelerated overlap detection for O(N) scaling on 500-2000+ part boards
    if states.len() <= 64 {
        for i in 0..states.len() {
            for j in (i + 1)..states.len() {
                if states[i].layer == states[j].layer || states[i].has_tht || states[j].has_tht {
                    overlap_pen += sub_boxes_pair_overlap_area(
                        &model.footprints[states[i].fp_idx],
                        &states[i],
                        &model.footprints[states[j].fp_idx],
                        &states[j],
                        gap,
                        &boxes[i],
                        &boxes[j],
                    ) * weights.w_overlap;
                }
            }
        }
    } else {
        let cell = 10.0_f64;
        let mut grid_cells: HashMap<(i32, i32), Vec<usize>> = HashMap::with_capacity(states.len() * 2);
        for (i, b) in boxes.iter().enumerate() {
            let cx0 = (b.min_x / cell).floor() as i32;
            let cx1 = (b.max_x / cell).floor() as i32;
            let cy0 = (b.min_y / cell).floor() as i32;
            let cy1 = (b.max_y / cell).floor() as i32;
            for gx in cx0..=cx1 {
                for gy in cy0..=cy1 {
                    grid_cells.entry((gx, gy)).or_default().push(i);
                }
            }
        }
        let mut seen_pairs: HashMap<(usize, usize), ()> = HashMap::new();
        for bucket in grid_cells.values() {
            for a in 0..bucket.len() {
                for b in (a + 1)..bucket.len() {
                    let (i, j) = if bucket[a] < bucket[b] { (bucket[a], bucket[b]) } else { (bucket[b], bucket[a]) };
                    if seen_pairs.insert((i, j), ()).is_some() { continue; }
                    if states[i].layer == states[j].layer || states[i].has_tht || states[j].has_tht {
                        overlap_pen += sub_boxes_pair_overlap_area(
                            &model.footprints[states[i].fp_idx],
                            &states[i],
                            &model.footprints[states[j].fp_idx],
                            &states[j],
                            gap,
                            &boxes[i],
                            &boxes[j],
                        ) * weights.w_overlap;
                    }
                }
            }
        }
    }

    // Gentle compactness + passive alignment rail bias (keeps electrical HPWL primary while guiding order)
    let compact_pen = if interior_cnt >= 3 && occ_x1 > occ_x0 && occ_y1 > occ_y0 {
        ((occ_x1 - occ_x0) + (occ_y1 - occ_y0)) * weights.w_compact
    } else {
        0.0
    };
    // Post-compaction `align_passive_banks_post_compaction` handles crisp 2D passive row/col alignment
    // deterministically, avoiding an O(N^2) inner SA energy scan per move.
    let align_pen = 0.0;

    // Auto-synthesized pin-level pad-to-pad proximity pairs (Pillar 3)
    let mut prox_pen = 0.0;
    for pair in &ctx.pin_pairs {
        let pa = world_pad_xy(&model.footprints[states[pair.si_a].fp_idx], &states[pair.si_a], pair.pad_a);
        let pb = world_pad_xy(&model.footprints[states[pair.si_b].fp_idx], &states[pair.si_b], pair.pad_b);
        let d = pa.dist(pb);
        if d > pair.max_dist_mm {
            prox_pen += (d - pair.max_dist_mm) * pair.weight;
        }
    }
    if !proximity.is_empty() {
        let mut pos_by_ref: HashMap<String, Point2D> = HashMap::new();
        for (i, s) in states.iter().enumerate() {
            let fp = &model.footprints[s.fp_idx];
            pos_by_ref.insert(fp.reference.to_uppercase(), centers[i]);
        }
        for claim in proximity {
            if let (Some(a), Some(b)) = (pos_by_ref.get(&claim.ref_a.to_uppercase()), pos_by_ref.get(&claim.ref_b.to_uppercase())) {
                let d = a.dist(*b);
                if d > claim.max_dist_mm { prox_pen += (d - claim.max_dist_mm) * claim.weight; }
            }
        }
    }
    hpwl + (crossings as f64) * 1.8 + overlap_pen + oob_pen + keepout_pen + prox_pen + block_pen + cohesion_pen + noise_pen + compact_pen + align_pen
}

/// Signal-weighted pad-level HPWL (Pillar 3):
/// Excludes GND pour nets (weight 0.0), weights critical switching/analog/RF/diff-pair nets high (2.5-3.0x),
/// keeps global power rails low (0.28x), and uses exact rotated pad coordinates!
pub(crate) fn compute_hpwl_and_crossings(model: &PcbSemanticModel, states: &[PlacedState]) -> (f64, usize) {
    let mut net_boxes: HashMap<u32, (f64, f64, f64, f64, usize, f64)> = HashMap::new();
    for st in states {
        let fp = &model.footprints[st.fp_idx];
        let rad = st.rot.to_radians();
        let (cos, sin) = (rad.cos(), rad.sin());
        for pad in &fp.pads {
            if pad.net_id == 0 { continue; }
            let w = net_hpwl_weight(&pad.net_name);
            if w <= 0.0 { continue; }
            let px = st.x + pad.rel_x * cos - pad.rel_y * sin;
            let py = st.y + pad.rel_x * sin + pad.rel_y * cos;
            let e = net_boxes.entry(pad.net_id).or_insert((px, py, px, py, 0, w));
            e.0 = e.0.min(px); e.1 = e.1.min(py); e.2 = e.2.max(px); e.3 = e.3.max(py); e.4 += 1;
        }
    }
    let mut hpwl = 0.0;
    let mut rects: Vec<BoundingBox2D> = Vec::new();
    for (_net_id, &(x0, y0, x1, y1, cnt, weight)) in &net_boxes {
        if cnt < 2 { continue; }
        hpwl += ((x1 - x0) + (y1 - y0)) * weight;
        if weight >= 0.8 && cnt <= 8 {
            rects.push(BoundingBox2D { min_x: x0, min_y: y0, max_x: x1, max_y: y1 });
        }
    }
    let mut crossings = 0usize;
    for i in 0..rects.len().min(64) {
        for j in (i + 1)..rects.len().min(64) {
            if rects[i].overlap_area(&rects[j]).2 > 0.5 { crossings += 1; }
        }
    }
    (hpwl, crossings)
}

/// Pillar-5 Closed-Loop Verification:
/// Re-computes rotated pad coordinates, minimum inter-component clearance, minimum edge-pad clearance,
/// signal HPWL (excluding GND), Louvain functional block spread, and mechanical orientation sanity flags.
pub(crate) fn verify_placement_sync_and_metrics(
    model: &PcbSemanticModel,
    states: &[PlacedState],
    bbox: &BoundingBox2D,
) -> PlacementVerificationMetrics {
    let (signal_hpwl_excl_gnd_mm, _) = compute_hpwl_and_crossings(model, states);
    let boxes: Vec<BoundingBox2D> = states
        .iter()
        .map(|s| courtyard_box(s.x, s.y, s.rot, &model.footprints[s.fp_idx]))
        .collect();

    let mut min_component_clearance_mm = f64::INFINITY;
    for i in 0..states.len() {
        if states[i].cluster == FunctionalCluster::MechanicalLocked { continue; }
        for j in (i + 1)..states.len() {
            if states[j].cluster == FunctionalCluster::MechanicalLocked { continue; }
            if states[i].layer != states[j].layer && !states[i].has_tht && !states[j].has_tht {
                continue;
            }
            let dx = (boxes[i].min_x - boxes[j].max_x).max(boxes[j].min_x - boxes[i].max_x).max(0.0);
            let dy = (boxes[i].min_y - boxes[j].max_y).max(boxes[j].min_y - boxes[i].max_y).max(0.0);
            let gap_ij = dx.hypot(dy);
            min_component_clearance_mm = min_component_clearance_mm.min(gap_ij);
        }
    }
    if !min_component_clearance_mm.is_finite() { min_component_clearance_mm = 0.0; }

    let mut min_edge_pad_clearance_mm = f64::INFINITY;
    let mut mechanical_sanity_flags = Vec::new();
    for st in states {
        let fp = &model.footprints[st.fp_idx];
        if !fp.is_board_edge_cutout && st.cluster != FunctionalCluster::MechanicalLocked {
            if let Some(pb) = pad_copper_box_on_layer(st.x, st.y, st.rot, &st.layer, fp) {
                let d_edge = (pb.min_x - bbox.min_x)
                    .min(bbox.max_x - pb.max_x)
                    .min(pb.min_y - bbox.min_y)
                    .min(bbox.max_y - pb.max_y);
                min_edge_pad_clearance_mm = min_edge_pad_clearance_mm.min(d_edge);
                if d_edge < 0.70 {
                    mechanical_sanity_flags.push(format!(
                        "{} pad within {:.2}mm of Edge.Cuts (<0.70mm)",
                        fp.reference, d_edge
                    ));
                }
            }
        }
        if matches!(st.cluster, FunctionalCluster::EdgeConnector | FunctionalCluster::RfWirelessModule) {
            mechanical_sanity_flags.push(format!(
                "{} ({}) @ ({:.1}, {:.1}) rot={:.0}deg",
                fp.reference, st.layer, st.x, st.y, st.rot
            ));
        }
    }
    if !min_edge_pad_clearance_mm.is_finite() { min_edge_pad_clearance_mm = 0.0; }

    let (comm_ids, _) = crate::pcb::placement_bank_align::compute_louvain_communities(model, states);
    let mut comm_boxes: HashMap<usize, (f64, f64, f64, f64, usize)> = HashMap::new();
    for (i, st) in states.iter().enumerate() {
        if is_perimeter_component(st.cluster) || st.cluster == FunctionalCluster::MechanicalLocked { continue; }
        let c = rotated_courtyard_center(st.x, st.y, st.rot, &model.footprints[st.fp_idx]);
        let e = comm_boxes.entry(comm_ids[i]).or_insert((c.x, c.y, c.x, c.y, 0));
        e.0 = e.0.min(c.x); e.1 = e.1.min(c.y); e.2 = e.2.max(c.x); e.3 = e.3.max(c.y); e.4 += 1;
    }
    let block_spread_mm: f64 = comm_boxes
        .values()
        .filter(|v| v.4 >= 2)
        .map(|&(x0, y0, x1, y1, _)| (x1 - x0) + (y1 - y0))
        .sum();

    PlacementVerificationMetrics {
        signal_hpwl_excl_gnd_mm,
        min_component_clearance_mm,
        min_edge_pad_clearance_mm,
        block_spread_mm,
        mechanical_sanity_flags,
    }
}

pub(crate) fn count_obb_collisions(model: &PcbSemanticModel, states: &[PlacedState], min_pen: f64) -> usize {
    let boxes: Vec<BoundingBox2D> = states
        .iter()
        .map(|s| courtyard_box(s.x, s.y, s.rot, &model.footprints[s.fp_idx]))
        .collect();
    let thresh = min_pen.max(0.05);
    let mut count = 0usize;
    for i in 0..states.len() {
        for j in (i + 1)..states.len() {
            if states[i].layer != states[j].layer && !states[i].has_tht && !states[j].has_tht {
                continue;
            }
            if boxes[i].max_x <= boxes[j].min_x || boxes[j].max_x <= boxes[i].min_x
                || boxes[i].max_y <= boxes[j].min_y || boxes[j].max_y <= boxes[i].min_y
            {
                continue;
            }
            let mut fa = model.footprints[states[i].fp_idx].clone();
            fa.x = states[i].x; fa.y = states[i].y; fa.rotation = states[i].rot;
            let mut fb = model.footprints[states[j].fp_idx].clone();
            fb.x = states[j].x; fb.y = states[j].y; fb.rotation = states[j].rot;
            if let Some((pen, _)) = check_obb_sat_overlap(&fa, &fb) {
                if pen > thresh { count += 1; }
            }
        }
    }
    count
}

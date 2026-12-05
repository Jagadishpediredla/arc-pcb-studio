//! Studio Multi-Tier Horizontal Rail Organizer.
//!
//! Generalizable, refdes-agnostic architectural placement pass:
//! - Preserves perimeter connectors, mounting holes, and dominant top MCU/RF modules.
//! - Delegates optional top-side USB/power connector sub-columns to `placement_power_subcol`.
//! - Places every tier atomically against the `claimed` set so unmoved baseline parts never
//!   block clean horizontal studio rails, then runs exact Branch-and-Bound LNS optimization
//!   (`placement_lns_row`) on each cohesive family run once all parts sit in legal rails.

use std::collections::HashSet;

use crate::pcb::geometry::BoundingBox2D;
use crate::pcb::model::PcbSemanticModel;
use crate::pcb::placement_grid_aligner::{is_alignable_passive, passive_family, PassiveFamily};
use crate::pcb::placement_legalizer::{count_obb_collisions, find_free_slot, is_state_legal, legalize_strict, PlacedState};
use crate::pcb::placement_rudy::evaluate_layout_routability;
use crate::pcb::placement_lns_row::{optimize_row_slots_branch_and_bound, RowSlotSpec};
use crate::pcb::placement_power_subcol::{
    barycenter_x, compute_horizontal_row_slots, horizontal_long_axis_rotation,
    organize_power_connector_subcolumn, rotated_size, shared_count, signal_nets,
    try_place_against_claimed,
};
use crate::pcb::placement_rules::{courtyard_box, footprint_fits_board_bounds, is_perimeter_component, FunctionalCluster};

#[derive(Debug, Clone, Default)]
pub(crate) struct TieredRailReport {
    pub tiers_formed: usize,
    pub parts_organized: usize,
    pub power_column_parts: usize,
    pub lns_rows_optimized: usize,
}

#[allow(clippy::too_many_arguments)]
fn optimize_cohesive_passive_runs(
    model: &PcbSemanticModel,
    work: &mut [PlacedState],
    placed_in_tier: &[usize],
    placed_slots: &[RowSlotSpec],
    bbox: &BoundingBox2D,
    margin: f64,
    grid: f64,
    gap: f64,
    keepouts: &[BoundingBox2D],
) -> usize {
    let mut hits = 0usize;
    let mut run_idx: Vec<usize> = Vec::new();
    let mut run_slots: Vec<RowSlotSpec> = Vec::new();
    let mut run_family: Option<PassiveFamily> = None;

    let flush = |work: &mut [PlacedState], idx: &mut Vec<usize>, sl: &mut Vec<RowSlotSpec>| -> usize {
        let mut h = 0usize;
        if idx.len() >= 2
            && optimize_row_slots_branch_and_bound(model, work, idx, sl, bbox, margin, grid, gap, keepouts)
        {
            h = 1;
        }
        idx.clear();
        sl.clear();
        h
    };

    for (&si, &slot) in placed_in_tier.iter().zip(placed_slots.iter()) {
        let fp = &model.footprints[work[si].fp_idx];
        if !is_alignable_passive(fp) {
            hits += flush(work, &mut run_idx, &mut run_slots);
            run_family = None;
            continue;
        }
        let fam = passive_family(fp);
        if run_family.map_or(false, |rf| rf != fam) {
            hits += flush(work, &mut run_idx, &mut run_slots);
        }
        run_family = Some(fam);
        run_idx.push(si);
        run_slots.push(slot);
    }
    hits += flush(work, &mut run_idx, &mut run_slots);
    hits
}

/// Organizes interior unlocked components into clean horizontal studio rails and runs
/// exact Branch-and-Bound LNS optimization on every cohesive row once all tiers are seated.
#[allow(clippy::too_many_arguments)]
pub(crate) fn organize_studio_tiered_rails(
    model: &PcbSemanticModel,
    states: &mut [PlacedState],
    bbox: &BoundingBox2D,
    margin: f64,
    grid: f64,
    gap: f64,
    keepouts: &[BoundingBox2D],
) -> TieredRailReport {
    let mut report = TieredRailReport::default();
    if states.len() < 6 || bbox.width() < 20.0 || bbox.height() < 18.0 {
        return report;
    }

    let mut anchor_set: HashSet<usize> = HashSet::new();
    let mut dom_idx: Option<usize> = None;
    let mut dom_area = 0.0_f64;

    for (si, st) in states.iter().enumerate() {
        let fp = &model.footprints[st.fp_idx];
        let cbox = courtyard_box(st.x, st.y, st.rot, fp);
        let area = cbox.width() * cbox.height();
        let is_dom = matches!(
            st.cluster,
            FunctionalCluster::RfWirelessModule | FunctionalCluster::CoreDigitalMcu
        ) && area >= 40.0
            && (cbox.min_y + cbox.max_y) * 0.5 <= bbox.min_y + bbox.height() * 0.65;
        if is_dom && area > dom_area {
            dom_area = area;
            dom_idx = Some(si);
        }
        if st.locked
            || st.edge_locked
            || st.layer != "F.Cu"
            || is_perimeter_component(st.cluster)
            || st.cluster == FunctionalCluster::MechanicalLocked
            || st.cluster == FunctionalCluster::RfWirelessModule
        {
            anchor_set.insert(si);
        }
    }
    if let Some(di) = dom_idx {
        anchor_set.insert(di);
    }

    let dom_box = dom_idx.map(|di| {
        let st = &states[di];
        courtyard_box(st.x, st.y, st.rot, &model.footprints[st.fp_idx])
    });
    let mut work = states.to_vec();
    let mut claimed: HashSet<usize> = anchor_set.clone();

    let pwr_res = organize_power_connector_subcolumn(
        model, &mut work, &mut claimed, dom_box, bbox, margin, grid, gap, keepouts,
    );
    let power_col_box = pwr_res.col_box;
    report.power_column_parts = pwr_res.parts_placed;

    // Safe interior horizontal & vertical bounds below dominant module.
    let mut x_min_full = bbox.min_x + margin + 1.2;
    let mut x_max_full = bbox.max_x - margin - 1.2;
    let y_band_top = dom_box.map(|db| db.max_y + 1.10).unwrap_or(bbox.min_y + margin + 1.35);
    let mut hole_bottom_ys: Vec<f64> = Vec::new();

    for &ai in &anchor_set {
        let cb = courtyard_box(work[ai].x, work[ai].y, work[ai].rot, &model.footprints[work[ai].fp_idx]);
        let (cx, cy) = ((cb.min_x + cb.max_x) * 0.5, (cb.min_y + cb.max_y) * 0.5);
        if work[ai].cluster == FunctionalCluster::MechanicalLocked && cy > bbox.min_y + bbox.height() * 0.65 {
            hole_bottom_ys.push(cy);
        }
        if work[ai].cluster == FunctionalCluster::EdgeConnector && cb.max_y > y_band_top - 4.0 {
            if cx < bbox.min_x + bbox.width() * 0.28 {
                x_min_full = x_min_full.max(cb.max_x + 2.2);
            } else if cx > bbox.max_x - bbox.width() * 0.28 {
                x_max_full = x_max_full.min(cb.min_x - 2.2);
            }
        }
    }
    let (mut x_min_trim, mut x_max_trim) = (x_min_full, x_max_full);
    if let Some(pcol) = power_col_box {
        let pcol_cx = (pcol.min_x + pcol.max_x) * 0.5;
        if pcol_cx > bbox.min_x + bbox.width() * 0.55 && (pcol.min_x - 2.0 - x_min_full) >= 18.0 {
            x_max_trim = x_max_trim.min(pcol.min_x - 2.0);
        } else if pcol_cx < bbox.min_x + bbox.width() * 0.45 && (x_max_full - (pcol.max_x + 2.0)) >= 18.0 {
            x_min_trim = x_min_trim.max(pcol.max_x + 2.0);
        }
    }
    let target_cx = dom_box
        .map(|db| ((db.min_x + db.max_x) * 0.5).clamp(x_min_trim + 6.0, (x_max_trim - 6.0).max(x_min_trim + 6.0)))
        .unwrap_or((x_min_trim + x_max_trim) * 0.5);

    // Bucket remaining interior unlocked components by functional class.
    let (mut tier_buttons, mut tier_aux_ics, mut tier_caps, mut tier_leds, mut all_res) =
        (Vec::new(), Vec::new(), Vec::new(), Vec::new(), Vec::new());
    for (si, st) in work.iter().enumerate() {
        if claimed.contains(&si) { continue; }
        let fp = &model.footprints[st.fp_idx];
        if st.cluster == FunctionalCluster::UserButton {
            tier_buttons.push(si);
        } else if st.cluster == FunctionalCluster::IndicatorLed || passive_family(fp) == PassiveFamily::Led {
            tier_leds.push(si);
        } else if is_alignable_passive(fp) && passive_family(fp) == PassiveFamily::Capacitor {
            tier_caps.push(si);
        } else if is_alignable_passive(fp) {
            all_res.push(si);
        } else {
            tier_aux_ics.push(si);
        }
    }

    // Track placed rows for post-seating Branch-and-Bound LNS optimization.
    let mut pending_lns_rows: Vec<(Vec<usize>, Vec<RowSlotSpec>, bool)> = Vec::new();
    if pwr_res.lns_resistors.len() >= 2 {
        pending_lns_rows.push((pwr_res.lns_resistors, pwr_res.lns_slots, false));
    }

    // Tier 4: Symmetrically centered user switches along bottom interior rail.
    let mut y_band_bottom = bbox.max_y - margin - 1.5;
    if !tier_buttons.is_empty() {
        tier_buttons.sort_by(|&a, &b| {
            barycenter_x(model, &work, a, &claimed).total_cmp(&barycenter_x(model, &work, b, &claimed))
        });
        let btn_rots: Vec<f64> = tier_buttons
            .iter()
            .map(|&si| if work[si].rot_locked { work[si].rot } else { horizontal_long_axis_rotation(&model.footprints[work[si].fp_idx]) })
            .collect();
        let max_btn_h = tier_buttons
            .iter()
            .zip(btn_rots.iter())
            .map(|(&si, &r)| rotated_size(&model.footprints[work[si].fp_idx], r).1)
            .fold(3.0_f64, f64::max);
        let btn_y = if !hole_bottom_ys.is_empty() {
            (hole_bottom_ys.iter().sum::<f64>() / (hole_bottom_ys.len() as f64))
                .min(bbox.max_y - margin - max_btn_h * 0.5 - 0.6)
        } else {
            bbox.max_y - margin - max_btn_h * 0.5 - 1.0
        };
        if let Some(slots) = compute_horizontal_row_slots(
            model, &work, &tier_buttons, &btn_rots, btn_y, x_min_full, x_max_full, target_cx, 4.2, true,
        ) {
            let (mut placed_btns, mut placed_slots) = (Vec::new(), Vec::new());
            for (&si, &slot) in tier_buttons.iter().zip(slots.iter()) {
                if try_place_against_claimed(
                    model, &mut work, &claimed, si, slot.cx, slot.cy, slot.base_rot,
                    bbox, margin, grid, gap, keepouts, "studio_tier4_buttons",
                ) {
                    claimed.insert(si);
                    placed_btns.push(si);
                    placed_slots.push(slot);
                    report.parts_organized += 1;
                }
            }
            if !placed_btns.is_empty() {
                report.tiers_formed += 1;
                y_band_bottom = btn_y - max_btn_h * 0.5 - 2.4;
                if placed_btns.len() >= 2 {
                    pending_lns_rows.push((placed_btns, placed_slots, false));
                }
            }
        }
    }

    // Split signal/pull-up resistors onto Tier 1 with aux ICs; remaining resistors + LEDs onto Tier 3.
    let mut upper_nets: HashSet<u32> = HashSet::new();
    if let Some(di) = dom_idx {
        upper_nets.extend(signal_nets(model, &model.footprints[work[di].fp_idx]));
    }
    for &ic in &tier_aux_ics {
        upper_nets.extend(signal_nets(model, &model.footprints[work[ic].fp_idx]));
    }
    let mut led_nets: HashSet<u32> = HashSet::new();
    for &li in &tier_leds {
        led_nets.extend(signal_nets(model, &model.footprints[work[li].fp_idx]));
    }

    let mut tier1_parts = tier_aux_ics.clone();
    let mut tier3_res: Vec<usize> = Vec::new();
    let max_t1_res = if tier_aux_ics.is_empty() { 0 } else { (all_res.len() / 2 + 1).min(4) };
    let mut t1_added = 0usize;
    for si in all_res {
        let rs = signal_nets(model, &model.footprints[work[si].fp_idx]);
        if shared_count(&rs, &led_nets) == 0 && shared_count(&rs, &upper_nets) > 0 && t1_added < max_t1_res {
            tier1_parts.push(si);
            t1_added += 1;
        } else {
            tier3_res.push(si);
        }
    }

    for list in [&mut tier1_parts, &mut tier_caps, &mut tier3_res, &mut tier_leds] {
        list.sort_by(|&a, &b| {
            barycenter_x(model, &work, a, &claimed).total_cmp(&barycenter_x(model, &work, b, &claimed))
        });
    }
    let mut tier3_parts = tier3_res;
    tier3_parts.extend(tier_leds);

    let active_tiers: Vec<(&str, Vec<usize>, bool)> = vec![
        ("studio_tier1_ic_signal", tier1_parts, false),
        ("studio_tier2_cap_bank", tier_caps, true),
        ("studio_tier3_res_led", tier3_parts, true),
    ]
    .into_iter()
    .filter(|(_, v, _)| !v.is_empty())
    .collect();

    if !active_tiers.is_empty() && y_band_bottom > y_band_top + 3.0 {
        let tier_heights: Vec<f64> = active_tiers
            .iter()
            .map(|(_, parts, _)| {
                parts
                    .iter()
                    .map(|&si| {
                        let fp = &model.footprints[work[si].fp_idx];
                        rotated_size(fp, horizontal_long_axis_rotation(fp)).1
                    })
                    .fold(1.4_f64, f64::max)
            })
            .collect();
        let sum_h: f64 = tier_heights.iter().sum();
        let avail_h = (y_band_bottom - y_band_top).max(sum_h);
        let _ = avail_h;
        let row_gap = if active_tiers.len() > 1 {
            (gap + 0.55).clamp(0.90, 1.35)
        } else {
            0.0
        };
        let mut cursor_y = y_band_top;

        for (ti, (tag, parts, eq_pitch)) in active_tiers.iter().enumerate() {
            let cy = cursor_y + tier_heights[ti] * 0.5;
            cursor_y += tier_heights[ti] + row_gap;
            let rots: Vec<f64> = parts
                .iter()
                .map(|&si| {
                    if work[si].rot_locked { work[si].rot } else { horizontal_long_axis_rotation(&model.footprints[work[si].fp_idx]) }
                })
                .collect();
            let overlaps_pcol = power_col_box
                .map(|pb| cy - tier_heights[ti] * 0.5 < pb.max_y + 1.4)
                .unwrap_or(false);
            let (rx_min, rx_max) = if overlaps_pcol { (x_min_trim, x_max_trim) } else { (x_min_full, x_max_full) };

            let slots_opt = compute_horizontal_row_slots(
                model, &work, parts, &rots, cy, rx_min, rx_max, target_cx, 1.00, *eq_pitch,
            )
            .or_else(|| {
                compute_horizontal_row_slots(
                    model, &work, parts, &rots, cy, x_min_full, x_max_full, target_cx, 0.78, *eq_pitch,
                )
            });

            if let Some(slots) = slots_opt {
                let (mut placed_in_tier, mut placed_slots) = (Vec::new(), Vec::new());
                for (&si, &slot) in parts.iter().zip(slots.iter()) {
                    if try_place_against_claimed(
                        model, &mut work, &claimed, si, slot.cx, slot.cy, slot.base_rot,
                        bbox, margin, grid, gap, keepouts, tag,
                    ) {
                        claimed.insert(si);
                        placed_in_tier.push(si);
                        placed_slots.push(slot);
                        report.parts_organized += 1;
                    }
                }
                if !placed_in_tier.is_empty() {
                    report.tiers_formed += 1;
                    pending_lns_rows.push((placed_in_tier, placed_slots, true));
                }
            }
        }
    }

    // Relocate any remaining unclaimed part cleanly against `claimed` before LNS polish.
    let mut active: Vec<PlacedState> = work
        .iter()
        .enumerate()
        .filter(|(k, _)| claimed.contains(k))
        .map(|(_, s)| s.clone())
        .collect();
    for si in 0..work.len() {
        if claimed.contains(&si) { continue; }
        let self_i = active.len();
        if is_state_legal(model, &work[si], self_i, &active, bbox, margin, gap, keepouts) {
            claimed.insert(si);
            active.push(work[si].clone());
            continue;
        }
        let fp = &model.footprints[work[si].fp_idx];
        if let Some((nx, ny)) = find_free_slot(
            model, fp, work[si].x, work[si].y, work[si].rot, &work[si].layer,
            work[si].has_tht, &active, bbox, margin, gap, grid, keepouts,
        ) {
            work[si].x = nx;
            work[si].y = ny;
            claimed.insert(si);
            active.push(work[si].clone());
        } else {
            return TieredRailReport::default();
        }
    }

    // Now that all components sit cleanly in non-overlapping rails, run Branch-and-Bound LNS!
    for (row_parts, row_slots, cohesive_only) in pending_lns_rows {
        if cohesive_only {
            report.lns_rows_optimized += optimize_cohesive_passive_runs(
                model, &mut work, &row_parts, &row_slots, bbox, margin, grid, gap, keepouts,
            );
        } else if row_parts.len() >= 2
            && optimize_row_slots_branch_and_bound(
                model, &mut work, &row_parts, &row_slots, bbox, margin, grid, gap, keepouts,
            )
        {
            report.lns_rows_optimized += 1;
        }
    }

    if report.parts_organized > 0 || report.power_column_parts > 0 {
        states.clone_from_slice(&work);
    }
    report
}

/// Candidate Tournament with Never-Regress Legality & RUDY Routability Gate.
/// Evaluates the studio tiered-rail candidate against the legalized baseline placement
/// and commits it only when legality is preserved and routing congestion/HPWL stay bounded.
#[allow(clippy::too_many_arguments)]
pub(crate) fn select_best_studio_candidate(
    model: &PcbSemanticModel,
    baseline: &mut [PlacedState],
    bbox: &BoundingBox2D,
    margin: f64,
    grid: f64,
    gap: f64,
    allow_double_sided: bool,
    keepouts: &[BoundingBox2D],
) -> TieredRailReport {
    let mut tiered = baseline.to_vec();
    let rep = organize_studio_tiered_rails(model, &mut tiered, bbox, margin, grid, gap, keepouts);
    if rep.tiers_formed == 0 && rep.power_column_parts == 0 {
        return TieredRailReport::default();
    }
    let tiered_needs_leg = tiered.iter().any(|st| {
        !footprint_fits_board_bounds(&model.footprints[st.fp_idx], st.cluster, st.x, st.y, st.rot, &st.layer, bbox, margin)
    }) || count_obb_collisions(model, &tiered, 0.05) > 0;
    if tiered_needs_leg {
        let tiered_unplaced = legalize_strict(
            model, &mut tiered, bbox, margin, grid, gap, allow_double_sided, keepouts,
        );
        if !tiered_unplaced.is_empty() {
            return TieredRailReport::default();
        }
    }
    let base_col = count_obb_collisions(model, baseline, 0.05);
    let tier_col = count_obb_collisions(model, &tiered, 0.05);
    let base_oob = baseline
        .iter()
        .filter(|st| !footprint_fits_board_bounds(&model.footprints[st.fp_idx], st.cluster, st.x, st.y, st.rot, &st.layer, bbox, margin))
        .count();
    let tier_oob = tiered
        .iter()
        .filter(|st| !footprint_fits_board_bounds(&model.footprints[st.fp_idx], st.cluster, st.x, st.y, st.rot, &st.layer, bbox, margin))
        .count();
    if tier_col > base_col || tier_oob > base_oob {
        return TieredRailReport::default();
    }
    let base_rout = evaluate_layout_routability(model, baseline, bbox);
    let tier_rout = evaluate_layout_routability(model, &tiered, bbox);
    let routability_ok = tier_rout.rudy_overflow_mm <= base_rout.rudy_overflow_mm + 0.5
        && tier_rout.weighted_hpwl_mm <= base_rout.weighted_hpwl_mm * 1.02 + 1.0
        && tier_rout.mst_crossings <= base_rout.mst_crossings;
    if !routability_ok {
        return TieredRailReport::default();
    }
    baseline.clone_from_slice(&tiered);
    rep
}

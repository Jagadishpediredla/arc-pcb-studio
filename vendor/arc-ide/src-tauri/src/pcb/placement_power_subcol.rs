//! Power/USB Top-Connector Sub-Column Organizer & Shared Studio Rail Primitives.
//!
//! Provides horizontal/vertical body-axis orientation helpers, equal-pitch row slot
//! generation, claimed-set atomic placement checks (so unmoved parts never block new rails),
//! and top-side power/USB sub-column placement (auxiliary IC + horizontal bias R + vertical diode).

use std::collections::HashSet;

use crate::pcb::geometry::BoundingBox2D;
use crate::pcb::model::{FootprintSemantic, PcbSemanticModel};
use crate::pcb::placement_grid_aligner::{
    is_alignable_passive, origin_for_courtyard_center, passive_family, PassiveFamily,
};
use crate::pcb::placement_legalizer::{is_state_legal, PlacedState};
use crate::pcb::placement_lns_row::RowSlotSpec;
use crate::pcb::placement_rudy::{is_power_or_gnd_net, rotated_pad_world};
use crate::pcb::placement_rules::{
    courtyard_box, normalize_cardinal, rotated_courtyard_center, snap, FunctionalCluster,
};

/// Cardinal rotation (`0°` or `90°`) placing a footprint's LONG axis HORIZONTALLY.
pub(crate) fn horizontal_long_axis_rotation(fp: &FootprintSemantic) -> f64 {
    let (mut sx, mut sy) = (fp.courtyard_width, fp.courtyard_length);
    if (sx - sy).abs() < 0.15 && fp.pads.len() >= 2 {
        let (mut x0, mut x1, mut y0, mut y1) = (f64::INFINITY, f64::NEG_INFINITY, f64::INFINITY, f64::NEG_INFINITY);
        for p in &fp.pads {
            x0 = x0.min(p.rel_x); x1 = x1.max(p.rel_x);
            y0 = y0.min(p.rel_y); y1 = y1.max(p.rel_y);
        }
        sx = (x1 - x0).max(sx);
        sy = (y1 - y0).max(sy);
    }
    if sx >= sy { 0.0 } else { 90.0 }
}

/// Cardinal rotation putting a footprint's LONG axis VERTICALLY (e.g. protection diode).
pub(crate) fn vertical_long_axis_rotation(fp: &FootprintSemantic) -> f64 {
    normalize_cardinal(horizontal_long_axis_rotation(fp) + 90.0)
}

pub(crate) fn rotated_size(fp: &FootprintSemantic, rot: f64) -> (f64, f64) {
    let b = courtyard_box(0.0, 0.0, rot, fp);
    (b.width().max(0.8), b.height().max(0.8))
}

pub(crate) fn non_zero_nets(fp: &FootprintSemantic) -> HashSet<u32> {
    fp.pads.iter().filter(|p| p.net_id > 0).map(|p| p.net_id).collect()
}

pub(crate) fn signal_nets(model: &PcbSemanticModel, fp: &FootprintSemantic) -> HashSet<u32> {
    fp.pads
        .iter()
        .filter(|p| p.net_id > 0 && !is_power_or_gnd_net(model, p.net_id, &p.net_name))
        .map(|p| p.net_id)
        .collect()
}

pub(crate) fn shared_count(a: &HashSet<u32>, b: &HashSet<u32>) -> usize {
    a.iter().filter(|nid| b.contains(nid)).count()
}

pub(crate) fn barycenter_x(
    model: &PcbSemanticModel,
    states: &[PlacedState],
    si: usize,
    ref_set: &HashSet<usize>,
) -> f64 {
    let fp = &model.footprints[states[si].fp_idx];
    let sigs = signal_nets(model, fp);
    let (mut sum_x, mut sum_w) = (0.0, 0.0);
    for &ai in ref_set {
        let ast = &states[ai];
        let afp = &model.footprints[ast.fp_idx];
        for pad in &afp.pads {
            if pad.net_id == 0 { continue; }
            let w = if sigs.contains(&pad.net_id) {
                3.0
            } else if fp.pads.iter().any(|p| p.net_id == pad.net_id) {
                0.35
            } else {
                0.0
            };
            if w > 0.0 {
                let wp = rotated_pad_world(ast.x, ast.y, ast.rot, pad.rel_x, pad.rel_y);
                sum_x += wp.x * w;
                sum_w += w;
            }
        }
    }
    if sum_w > 0.0 {
        sum_x / sum_w
    } else {
        rotated_courtyard_center(states[si].x, states[si].y, states[si].rot, fp).x
    }
}

/// Places `si` at `(cx, cy, rot)` if legal against all already-`claimed` footprints (anchors +
/// already-committed tiers), so unmoved old baseline footprints never block clean studio rails.
#[allow(clippy::too_many_arguments)]
pub(crate) fn try_place_against_claimed(
    model: &PcbSemanticModel,
    states: &mut [PlacedState],
    claimed: &HashSet<usize>,
    si: usize,
    cx: f64,
    cy: f64,
    rot: f64,
    bbox: &BoundingBox2D,
    margin: f64,
    grid: f64,
    gap: f64,
    keepouts: &[BoundingBox2D],
    tag: &str,
) -> bool {
    let fp = &model.footprints[states[si].fp_idx];
    let eff_rot = if states[si].rot_locked { states[si].rot } else { normalize_cardinal(rot) };
    let (ox, oy) = origin_for_courtyard_center(cx, cy, eff_rot, fp);
    let mut cand = states[si].clone();
    cand.x = snap(ox, grid);
    cand.y = snap(oy, grid);
    cand.rot = eff_rot;
    cand.reason = tag.to_string();

    let mut active: Vec<PlacedState> = states
        .iter()
        .enumerate()
        .filter(|(k, _)| *k != si && claimed.contains(k))
        .map(|(_, s)| s.clone())
        .collect();
    let self_idx = active.len();
    active.push(cand.clone());
    if is_state_legal(model, &active[self_idx], self_idx, &active, bbox, margin, gap, keepouts) {
        states[si] = cand;
        true
    } else {
        false
    }
}

/// Computes uniform-gap or equal-pitch center X slots across `[x_min, x_max]`.
#[allow(clippy::too_many_arguments)]
pub(crate) fn compute_horizontal_row_slots(
    model: &PcbSemanticModel,
    states: &[PlacedState],
    indices: &[usize],
    rots: &[f64],
    cy: f64,
    x_min: f64,
    x_max: f64,
    target_cx: f64,
    desired_gap: f64,
    equal_pitch: bool,
) -> Option<Vec<RowSlotSpec>> {
    let n = indices.len();
    if n == 0 { return None; }
    let widths: Vec<f64> = indices
        .iter()
        .zip(rots.iter())
        .map(|(&si, &r)| rotated_size(&model.footprints[states[si].fp_idx], r).0)
        .collect();
    let avail = (x_max - x_min).max(1.0);
    let mut slots = Vec::with_capacity(n);

    if n == 1 {
        let half = widths[0] * 0.5;
        let cx = target_cx.clamp(x_min + half, (x_max - half).max(x_min + half));
        slots.push(RowSlotSpec { cx, cy, base_rot: rots[0] });
        return Some(slots);
    }

    if equal_pitch {
        let max_w = widths.iter().copied().fold(0.8_f64, f64::max);
        let max_pitch = ((avail - max_w) / ((n - 1) as f64)).max(0.0);
        if max_pitch + 0.05 < max_w + 0.65 { return None; }
        let pitch = (max_w + desired_gap).max(3.65).min(max_pitch);
        let span = pitch * ((n - 1) as f64);
        let start_x = (target_cx - span * 0.5)
            .clamp(x_min + max_w * 0.5, (x_max - max_w * 0.5 - span).max(x_min + max_w * 0.5));
        for (k, &r) in rots.iter().enumerate() {
            slots.push(RowSlotSpec { cx: start_x + (k as f64) * pitch, cy, base_rot: r });
        }
        Some(slots)
    } else {
        let total_w: f64 = widths.iter().sum();
        let max_gap = ((avail - total_w) / ((n - 1) as f64)).max(0.0);
        if max_gap < 0.55 { return None; }
        let eff_gap = desired_gap.min(max_gap);
        let row_w = total_w + eff_gap * ((n - 1) as f64);
        let mut cursor = (target_cx - row_w * 0.5).clamp(x_min, (x_max - row_w).max(x_min));
        for (k, (&w, &r)) in widths.iter().zip(rots.iter()).enumerate() {
            slots.push(RowSlotSpec { cx: cursor + w * 0.5, cy, base_rot: r });
            cursor += w + if k + 1 < n { eff_gap } else { 0.0 };
        }
        Some(slots)
    }
}

/// Result of organizing a top-side power/USB connector sub-column.
pub(crate) struct PowerSubColumnResult {
    pub col_box: Option<BoundingBox2D>,
    pub parts_placed: usize,
    pub lns_resistors: Vec<usize>,
    pub lns_slots: Vec<RowSlotSpec>,
}

/// Organizes an optional power/USB sub-column beneath a top-side EdgeConnector
/// (auxiliary power/ESD IC + aligned horizontal bias resistors + centered vertical diode).
#[allow(clippy::too_many_arguments)]
pub(crate) fn organize_power_connector_subcolumn(
    model: &PcbSemanticModel,
    work: &mut [PlacedState],
    claimed: &mut HashSet<usize>,
    dom_box: Option<BoundingBox2D>,
    bbox: &BoundingBox2D,
    margin: f64,
    grid: f64,
    gap: f64,
    keepouts: &[BoundingBox2D],
) -> PowerSubColumnResult {
    let empty = PowerSubColumnResult {
        col_box: None, parts_placed: 0, lns_resistors: Vec::new(), lns_slots: Vec::new(),
    };
    let top_conn = (0..work.len())
        .filter(|&si| work[si].cluster == FunctionalCluster::EdgeConnector && work[si].layer == "F.Cu")
        .find(|&si| {
            let cb = courtyard_box(work[si].x, work[si].y, work[si].rot, &model.footprints[work[si].fp_idx]);
            let is_top = (cb.min_y + cb.max_y) * 0.5 < bbox.min_y + bbox.height() * 0.36;
            let clear_of_dom = dom_box
                .map(|db| cb.min_x >= db.max_x + 1.5 || cb.max_x <= db.min_x - 1.5)
                .unwrap_or(true);
            is_top && clear_of_dom
        });
    let Some(ci) = top_conn else { return empty; };

    let conn_fp = &model.footprints[work[ci].fp_idx];
    let conn_box = courtyard_box(work[ci].x, work[ci].y, work[ci].rot, conn_fp);
    let conn_nets = non_zero_nets(conn_fp);
    let conn_sigs = signal_nets(model, conn_fp);
    let conn_cx = (conn_box.min_x + conn_box.max_x) * 0.5;

    let pwr_ic = (0..work.len())
        .filter(|&si| !claimed.contains(&si))
        .filter(|&si| {
            let fp = &model.footprints[work[si].fp_idx];
            (3..=10).contains(&fp.pads.len())
                && fp.courtyard_width.max(fp.courtyard_length) <= 6.8
                && !matches!(work[si].cluster, FunctionalCluster::UserButton | FunctionalCluster::IndicatorLed)
        })
        .filter_map(|si| {
            let fp = &model.footprints[work[si].fp_idx];
            let score = shared_count(&signal_nets(model, fp), &conn_sigs) * 4
                + shared_count(&non_zero_nets(fp), &conn_nets);
            if score > 0 { Some((si, score)) } else { None }
        })
        .max_by_key(|&(_, sc)| sc)
        .map(|(si, _)| si);
    let Some(ic_i) = pwr_ic else { return empty; };

    let ic_fp = &model.footprints[work[ic_i].fp_idx];
    let ic_sigs = signal_nets(model, ic_fp);
    let mut sub_res: Vec<usize> = (0..work.len())
        .filter(|&si| !claimed.contains(&si) && si != ic_i)
        .filter(|&si| {
            let fp = &model.footprints[work[si].fp_idx];
            is_alignable_passive(fp) && passive_family(fp) == PassiveFamily::Resistor
        })
        .filter(|&si| {
            let rs = signal_nets(model, &model.footprints[work[si].fp_idx]);
            shared_count(&rs, &conn_sigs) > 0 || shared_count(&rs, &ic_sigs) > 0
        })
        .take(3)
        .collect();
    sub_res.sort_by_key(|&si| work[si].fp_idx);

    let pwr_diode = (0..work.len())
        .filter(|&si| !claimed.contains(&si) && si != ic_i && !sub_res.contains(&si))
        .find(|&si| {
            let fp = &model.footprints[work[si].fp_idx];
            passive_family(fp) == PassiveFamily::DiodeSod
                && fp.courtyard_width.max(fp.courtyard_length) >= 3.0
                && (shared_count(&non_zero_nets(fp), &conn_nets) > 0
                    || shared_count(&non_zero_nets(fp), &non_zero_nets(ic_fp)) > 0)
        });

    let ic_rot = if work[ic_i].rot_locked { work[ic_i].rot } else { horizontal_long_axis_rotation(ic_fp) };
    let (ic_w, ic_h) = rotated_size(ic_fp, ic_rot);
    let row_y = conn_box.max_y + ic_h * 0.5 + 2.8;
    let mut row_parts = vec![ic_i];
    row_parts.extend(sub_res.iter().copied());
    let row_rots: Vec<f64> = row_parts
        .iter()
        .map(|&si| if si == ic_i { ic_rot } else { horizontal_long_axis_rotation(&model.footprints[work[si].fp_idx]) })
        .collect();

    let col_min_x = dom_box
        .map(|db| if conn_cx > db.max_x { db.max_x + 2.4 } else { bbox.min_x + margin + 1.0 })
        .unwrap_or(bbox.min_x + margin + 1.0);
    let col_max_x = dom_box
        .map(|db| if conn_cx < db.min_x { db.min_x - 2.4 } else { bbox.max_x - margin - 1.0 })
        .unwrap_or(bbox.max_x - margin - 1.0);

    let Some(slots) = compute_horizontal_row_slots(
        model, work, &row_parts, &row_rots, row_y, col_min_x, col_max_x, conn_cx, 1.85, false,
    ) else {
        return empty;
    };

    let mut placed = 0usize;
    let mut col_bb = BoundingBox2D {
        min_x: f64::INFINITY, min_y: f64::INFINITY,
        max_x: f64::NEG_INFINITY, max_y: f64::NEG_INFINITY,
    };
    let mut lns_resistors = Vec::new();
    let mut lns_slots = Vec::new();

    for (k, (&si, &slot)) in row_parts.iter().zip(slots.iter()).enumerate() {
        if try_place_against_claimed(
            model, work, claimed, si, slot.cx, slot.cy, slot.base_rot,
            bbox, margin, grid, gap, keepouts, "studio_power_subcol",
        ) {
            claimed.insert(si);
            placed += 1;
            if k > 0 {
                lns_resistors.push(si);
                lns_slots.push(slot);
            }
            let b = courtyard_box(work[si].x, work[si].y, work[si].rot, &model.footprints[work[si].fp_idx]);
            col_bb.min_x = col_bb.min_x.min(b.min_x); col_bb.min_y = col_bb.min_y.min(b.min_y);
            col_bb.max_x = col_bb.max_x.max(b.max_x); col_bb.max_y = col_bb.max_y.max(b.max_y);
        }
    }
    if let Some(di) = pwr_diode {
        let dfp = &model.footprints[work[di].fp_idx];
        let drot = vertical_long_axis_rotation(dfp);
        let (_, dh) = rotated_size(dfp, drot);
        let ic_cx = rotated_courtyard_center(work[ic_i].x, work[ic_i].y, work[ic_i].rot, ic_fp).x;
        let dy = row_y + ic_h.max(ic_w * 0.5) * 0.5 + dh * 0.5 + 1.9;
        if try_place_against_claimed(
            model, work, claimed, di, ic_cx, dy, drot,
            bbox, margin, grid, gap, keepouts, "studio_power_diode",
        ) {
            claimed.insert(di);
            placed += 1;
            let b = courtyard_box(work[di].x, work[di].y, work[di].rot, dfp);
            col_bb.min_x = col_bb.min_x.min(b.min_x); col_bb.min_y = col_bb.min_y.min(b.min_y);
            col_bb.max_x = col_bb.max_x.max(b.max_x); col_bb.max_y = col_bb.max_y.max(b.max_y);
        }
    }

    PowerSubColumnResult {
        col_box: if col_bb.min_x.is_finite() { Some(col_bb) } else { None },
        parts_placed: placed,
        lns_resistors,
        lns_slots,
    }
}

//! Global Big-IC X-Line & Y-Line Pin/Center Rail Alignment.
//!
//! Keeps every multi-pin IC in its optimal routing neighborhood across the board, while snapping
//! off-rail ICs onto shared global X-columns and Y-rows (testing center & pin-line datums) so
//! top and bottom ICs align cleanly on common X/Y lines without random offsets.

use std::time::Instant;

use crate::pcb::geometry::BoundingBox2D;
use crate::pcb::model::PcbSemanticModel;
use crate::pcb::placement_legalizer::{find_free_slot, is_state_legal, PlacedState};
use crate::pcb::placement_rules::{
    clamp_origin_to_board, courtyard_box_on_layer, is_low_profile_smd_passive,
    is_perimeter_component, label_unit_inflated_box, snap, FunctionalCluster,
};

/// Phase 0E: Aligns interior multi-pin ICs across the board onto shared X-lines and Y-lines.
#[allow(clippy::too_many_arguments)]
pub(crate) fn align_ic_xy_pin_rails(
    model: &PcbSemanticModel,
    states: &mut [PlacedState],
    bbox: &BoundingBox2D,
    margin: f64,
    grid: f64,
    gap: f64,
    keepouts: &[BoundingBox2D],
) -> usize {
    let t0 = Instant::now();
    let step = grid.clamp(0.25, 0.5);
    let mut moved = 0usize;

    for layer_name in ["F.Cu", "B.Cu"] {
        let mut ics: Vec<usize> = (0..states.len())
            .filter(|&i| {
                let st = &states[i];
                if st.layer != layer_name || st.locked || st.edge_locked || is_perimeter_component(st.cluster) {
                    return false;
                }
                if matches!(
                    st.cluster,
                    FunctionalCluster::RfWirelessModule
                        | FunctionalCluster::EdgeConnector
                        | FunctionalCluster::MechanicalLocked
                        | FunctionalCluster::UserButton
                ) {
                    return false;
                }
                let fp = &model.footprints[st.fp_idx];
                let r = fp.reference.trim().to_ascii_uppercase();
                fp.pads.len() >= 4
                    && !r.starts_with('K')
                    && !r.starts_with("RLY")
                    && (r.starts_with('U') || r.starts_with("IC") || r.starts_with("VR"))
            })
            .collect();
        if ics.len() < 2 {
            continue;
        }
        // Largest multi-pin ICs anchor global X/Y datums first
        ics.sort_by(|&a, &b| {
            let fa = &model.footprints[states[a].fp_idx];
            let fb = &model.footprints[states[b].fp_idx];
            fb.pads.len().cmp(&fa.pads.len()).then_with(|| fa.reference.cmp(&fb.reference))
        });

        let center_of = |st: &PlacedState| -> (f64, f64) {
            let cb = courtyard_box_on_layer(st.x, st.y, st.rot, &st.layer, &model.footprints[st.fp_idx]);
            ((cb.min_x + cb.max_x) * 0.5, (cb.min_y + cb.max_y) * 0.5)
        };
        let try_snap = |states: &mut [PlacedState], si: usize, tx: f64, ty: f64| -> bool {
            let fp = &model.footprints[states[si].fp_idx];
            let cb0 = courtyard_box_on_layer(0.0, 0.0, states[si].rot, &states[si].layer, fp);
            let rel_cx = (cb0.min_x + cb0.max_x) * 0.5;
            let rel_cy = (cb0.min_y + cb0.max_y) * 0.5;
            let mut cand = states[si].clone();
            cand.x = snap(tx - rel_cx, step);
            cand.y = snap(ty - rel_cy, step);
            if is_state_legal(model, &cand, si, states, bbox, margin, gap, keepouts) {
                states[si] = cand;
                return true;
            }
            let eff_g = if cand.has_tht || is_perimeter_component(cand.cluster) { gap.max(0.85) } else { gap };
            let mut work = states.to_vec();
            let mut displaced = Vec::new();
            for (oi, ost) in work.iter().enumerate() {
                if oi == si || ost.locked || ost.layer != cand.layer {
                    continue;
                }
                let ofp = &model.footprints[ost.fp_idx];
                let pg = eff_g.max(if ost.has_tht || is_perimeter_component(ost.cluster) { gap.max(0.85) } else { gap });
                let a_box = label_unit_inflated_box(cand.x, cand.y, cand.rot, &cand.layer, fp, pg);
                let b_box = label_unit_inflated_box(ost.x, ost.y, ost.rot, &ost.layer, ofp, pg);
                if a_box.overlap_area(&b_box).2 > 0.005 {
                    if !is_low_profile_smd_passive(ofp) {
                        return false;
                    }
                    displaced.push(oi);
                }
            }
            if displaced.is_empty() || displaced.len() > 14 {
                return false;
            }
            for &di in &displaced {
                work[di].x = -9999.0;
                work[di].y = -9999.0;
            }
            if !is_state_legal(model, &cand, si, &work, bbox, margin, gap, keepouts) {
                return false;
            }
            work[si] = cand;
            for &di in &displaced {
                let dfp = &model.footprints[states[di].fp_idx];
                let others: Vec<PlacedState> = work
                    .iter()
                    .enumerate()
                    .filter(|(k, s)| *k != di && s.x > -5000.0)
                    .map(|(_, s)| s.clone())
                    .collect();
                let (cx0, cy0) = clamp_origin_to_board(states[di].x, states[di].y, states[di].rot, dfp, bbox, margin);
                let Some((rx, ry)) = find_free_slot(
                    model, dfp, cx0, cy0, states[di].rot, &states[di].layer, states[di].has_tht,
                    &others, bbox, margin, gap, step, keepouts,
                ) else {
                    return false;
                };
                if (rx - states[di].x).hypot(ry - states[di].y) > 10.0 {
                    return false;
                }
                let mut rst = states[di].clone();
                rst.x = rx;
                rst.y = ry;
                work[di] = rst;
            }
            states.clone_from_slice(&work);
            true
        };

        // Pass 1: Snap off-rail ICs to dominant global X-columns (within <= 7.5mm)
        for &si in &ics {
            if t0.elapsed().as_millis() > 220 {
                break;
            }
            let (cur_cx, cur_cy) = center_of(&states[si]);
            let mut cands: Vec<f64> = ics
                .iter()
                .filter(|&&oj| oj != si)
                .map(|&oj| snap(center_of(&states[oj]).0, step))
                .collect();
            cands.sort_by(|a, b| (a - cur_cx).abs().total_cmp(&(b - cur_cx).abs()));
            cands.dedup_by(|a, b| (*a - *b).abs() < 0.25);
            for rx in cands {
                let d = (rx - cur_cx).abs();
                if d < 0.20 {
                    break;
                }
                if d > 7.5 {
                    continue;
                }
                let mut snapped = false;
                for &dy in &[0.0_f64, 0.5, -0.5, 1.0, -1.0, 2.0, -2.0] {
                    if try_snap(states, si, rx, cur_cy + dy) {
                        moved += 1;
                        snapped = true;
                        break;
                    }
                }
                if snapped {
                    break;
                }
            }
        }

        // Pass 2: Snap off-rail ICs to dominant global Y-rows (within <= 6.5mm, preserving shared X-columns!)
        for &si in &ics {
            if t0.elapsed().as_millis() > 220 {
                break;
            }
            let (cur_cx, cur_cy) = center_of(&states[si]);
            let shares_x = ics.iter().any(|&oj| oj != si && (center_of(&states[oj]).0 - cur_cx).abs() <= 0.35);
            let dx_steps: &[f64] = if shares_x { &[0.0] } else { &[0.0, 0.5, -0.5, 1.0, -1.0] };
            let mut cands: Vec<f64> = ics
                .iter()
                .filter(|&&oj| oj != si)
                .map(|&oj| snap(center_of(&states[oj]).1, step))
                .collect();
            cands.sort_by(|a, b| (a - cur_cy).abs().total_cmp(&(b - cur_cy).abs()));
            cands.dedup_by(|a, b| (*a - *b).abs() < 0.25);
            for ry in cands {
                let d = (ry - cur_cy).abs();
                if d < 0.20 {
                    break;
                }
                if d > 6.5 {
                    continue;
                }
                let mut snapped = false;
                for &dx in dx_steps {
                    if try_snap(states, si, cur_cx + dx, ry) {
                        moved += 1;
                        snapped = true;
                        break;
                    }
                }
                if snapped {
                    break;
                }
            }
        }
    }
    moved
}

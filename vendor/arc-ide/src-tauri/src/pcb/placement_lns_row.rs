//! Exact Branch-and-Bound + 2-opt LNS Row Slot & Polarity Optimizer.
//!
//! Optimizes component-to-slot assignment and 0°/180° polarity along fixed geometric
//! horizontal/vertical studio rails so rows stay strictly straight, uniformly oriented,
//! equally spaced, and 100% legal while minimizing `wHPWL + MST crossings + RUDY overflow`.

use std::collections::{HashMap, HashSet};

use crate::pcb::geometry::BoundingBox2D;
use crate::pcb::model::{FootprintSemantic, PcbSemanticModel, Point2D};
use crate::pcb::placement_grid_aligner::origin_for_courtyard_center;
use crate::pcb::placement_legalizer::{is_state_legal, PlacedState};
use crate::pcb::placement_rudy::{
    evaluate_layout_routability, is_power_or_gnd_net, rotated_pad_world,
};
use crate::pcb::placement_rules::{normalize_cardinal, rotated_courtyard_center, snap};

/// Fixed geometric slot on a horizontal or vertical studio alignment rail.
#[derive(Debug, Clone, Copy)]
pub(crate) struct RowSlotSpec {
    pub cx: f64,
    pub cy: f64,
    /// Cardinal base rotation (0° or 90°) putting the component's long axis along the rail.
    pub base_rot: f64,
}

fn external_slot_cost(
    fp: &FootprintSemantic,
    ox: f64,
    oy: f64,
    rot: f64,
    external_anchors: &HashMap<u32, (bool, Vec<Point2D>)>,
) -> f64 {
    let mut sum = 0.0_f64;
    for pad in &fp.pads {
        if let Some((is_pwr, targets)) = external_anchors.get(&pad.net_id) {
            if targets.is_empty() { continue; }
            let wp = rotated_pad_world(ox, oy, rot, pad.rel_x, pad.rel_y);
            let best_d = targets
                .iter()
                .map(|t| (wp.x - t.x).abs() + (wp.y - t.y).abs())
                .fold(f64::INFINITY, f64::min);
            sum += best_d * if *is_pwr { 0.2 } else { 1.0 };
        }
    }
    sum
}

#[allow(clippy::too_many_arguments)]
fn dfs_bnb(
    depth: usize,
    k: usize,
    acc_cost: f64,
    matrix: &[Vec<(f64, f64, f64, f64)>],
    suffix_lb: &[f64],
    used: &mut [bool],
    current: &mut [usize],
    top_perms: &mut Vec<(f64, Vec<usize>)>,
    max_keep: usize,
) {
    if top_perms.len() >= max_keep {
        let worst = top_perms.last().map(|x| x.0).unwrap_or(f64::INFINITY);
        if acc_cost + suffix_lb[depth] >= worst + 1.5 {
            return;
        }
    }
    if depth == k {
        top_perms.push((acc_cost, current.to_vec()));
        top_perms.sort_by(|a, b| a.0.total_cmp(&b.0));
        if top_perms.len() > max_keep {
            top_perms.truncate(max_keep);
        }
        return;
    }
    for sj in 0..k {
        if !used[sj] {
            used[sj] = true;
            current[depth] = sj;
            dfs_bnb(
                depth + 1, k, acc_cost + matrix[depth][sj].3,
                matrix, suffix_lb, used, current, top_perms, max_keep,
            );
            used[sj] = false;
        }
    }
}

/// Reorders `part_indices` across `slots` and optimizes each part's `base_rot` vs
/// `base_rot + 180°` polarity while preserving strict legality (`is_state_legal`).
#[allow(clippy::too_many_arguments)]
pub(crate) fn optimize_row_slots_branch_and_bound(
    model: &PcbSemanticModel,
    states: &mut [PlacedState],
    part_indices: &[usize],
    slots: &[RowSlotSpec],
    bbox: &BoundingBox2D,
    margin: f64,
    grid: f64,
    gap: f64,
    keepouts: &[BoundingBox2D],
) -> bool {
    let k = part_indices.len();
    if k < 2 || slots.len() != k {
        return false;
    }

    let in_window: HashSet<usize> = part_indices.iter().copied().collect();
    let mut external_anchors: HashMap<u32, (bool, Vec<Point2D>)> = HashMap::new();
    for (si, st) in states.iter().enumerate() {
        if in_window.contains(&si) { continue; }
        let fp = &model.footprints[st.fp_idx];
        for pad in &fp.pads {
            if pad.net_id == 0 { continue; }
            let wp = rotated_pad_world(st.x, st.y, st.rot, pad.rel_x, pad.rel_y);
            let is_pwr = is_power_or_gnd_net(model, pad.net_id, &pad.net_name);
            external_anchors.entry(pad.net_id).or_insert_with(|| (is_pwr, Vec::new())).1.push(wp);
        }
    }

    // Precompute best 0°/180° polarity & external anchor cost for every (part, slot) pair.
    let mut matrix: Vec<Vec<(f64, f64, f64, f64)>> = vec![vec![(0.0, 0.0, 0.0, 0.0); k]; k];
    for (pi, &si) in part_indices.iter().enumerate() {
        let fp = &model.footprints[states[si].fp_idx];
        let rot_locked = states[si].rot_locked;
        for (sj, slot) in slots.iter().enumerate() {
            let r0 = if rot_locked { states[si].rot } else { normalize_cardinal(slot.base_rot) };
            let r1 = if rot_locked { states[si].rot } else { normalize_cardinal(slot.base_rot + 180.0) };
            let (ox0, oy0) = origin_for_courtyard_center(slot.cx, slot.cy, r0, fp);
            let (sx0, sy0) = (snap(ox0, grid), snap(oy0, grid));
            let c0 = external_slot_cost(fp, sx0, sy0, r0, &external_anchors);

            let (ox1, oy1) = origin_for_courtyard_center(slot.cx, slot.cy, r1, fp);
            let (sx1, sy1) = (snap(ox1, grid), snap(oy1, grid));
            let c1 = external_slot_cost(fp, sx1, sy1, r1, &external_anchors);

            matrix[pi][sj] = if c1 + 0.05 < c0 { (r1, sx1, sy1, c1) } else { (r0, sx0, sy0, c0) };
        }
    }

    let mut best_states = states.to_vec();
    let mut best_cost = evaluate_layout_routability(model, states, bbox).composite_cost;
    let mut improved = false;

    if k <= 6 {
        let mut suffix_lb = vec![0.0_f64; k + 1];
        for pi in (0..k).rev() {
            let min_c = matrix[pi].iter().map(|m| m.3).fold(f64::INFINITY, f64::min);
            suffix_lb[pi] = suffix_lb[pi + 1] + min_c;
        }
        let mut top_perms: Vec<(f64, Vec<usize>)> = Vec::new();
        let mut current = vec![0usize; k];
        let mut used = vec![false; k];
        dfs_bnb(0, k, 0.0, &matrix, &suffix_lb, &mut used, &mut current, &mut top_perms, 16);

        // Evaluate top Branch-and-Bound permutation candidates in parallel across CPU cores
        // with deterministic index tie-breaking (zero race conditions, reproducible results).
        let states_ro: &[PlacedState] = states;
        let eval_one = |perm: &[usize]| -> Option<(f64, Vec<PlacedState>)> {
            let mut trial = states_ro.to_vec();
            for (pi, &si) in part_indices.iter().enumerate() {
                let (rot, ox, oy, _) = matrix[pi][perm[pi]];
                trial[si].x = ox; trial[si].y = oy; trial[si].rot = rot;
            }
            if !part_indices.iter().all(|&si| is_state_legal(model, &trial[si], si, &trial, bbox, margin, gap, keepouts)) {
                return None;
            }
            let m = evaluate_layout_routability(model, &trial, bbox);
            Some((m.composite_cost, trial))
        };
        let scored: Vec<(usize, f64, Vec<PlacedState>)> = if top_perms.len() >= 4 {
            let workers = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(2).clamp(2, 4);
            let chunk = (top_perms.len() + workers - 1) / workers;
            std::thread::scope(|scope| {
                let handles: Vec<_> = top_perms
                    .chunks(chunk)
                    .enumerate()
                    .map(|(ci, slice)| {
                        let base = ci * chunk;
                        let f = &eval_one;
                        scope.spawn(move || {
                            let mut local = Vec::new();
                            for (off, (_, perm)) in slice.iter().enumerate() {
                                if let Some((cost, st)) = f(perm) {
                                    local.push((base + off, cost, st));
                                }
                            }
                            local
                        })
                    })
                    .collect();
                let mut out = Vec::new();
                for h in handles {
                    if let Ok(v) = h.join() { out.extend(v); }
                }
                out
            })
        } else {
            top_perms
                .iter()
                .enumerate()
                .filter_map(|(idx, (_, perm))| eval_one(perm).map(|(c, st)| (idx, c, st)))
                .collect()
        };
        let mut sorted = scored;
        sorted.sort_by(|a, b| a.0.cmp(&b.0));
        for (_, cost, trial) in sorted {
            if cost + 0.05 < best_cost {
                best_cost = cost;
                best_states = trial;
                improved = true;
            }
        }
    } else {
        let mut perm: Vec<usize> = (0..k).collect();
        for _pass in 0..3 {
            let mut pass_improved = false;
            for a in 0..k {
                for b in (a + 1)..k {
                    perm.swap(a, b);
                    let mut cand = best_states.clone();
                    for (pi, &si) in part_indices.iter().enumerate() {
                        let (rot, ox, oy, _) = matrix[pi][perm[pi]];
                        cand[si].x = ox; cand[si].y = oy; cand[si].rot = rot;
                    }
                    let ok = part_indices.iter().all(|&si| {
                        is_state_legal(model, &cand[si], si, &cand, bbox, margin, gap, keepouts)
                    });
                    if ok {
                        let m = evaluate_layout_routability(model, &cand, bbox);
                        if m.composite_cost + 0.05 < best_cost {
                            best_cost = m.composite_cost;
                            best_states = cand;
                            improved = true;
                            pass_improved = true;
                            continue;
                        }
                    }
                    perm.swap(a, b);
                }
            }
            if !pass_improved { break; }
        }
    }

    // Final per-part 180° polarity polish against full MST + RUDY (untangles inter-row nets).
    for (pi, &si) in part_indices.iter().enumerate() {
        if best_states[si].rot_locked { continue; }
        let cur_rot = best_states[si].rot;
        let flipped = normalize_cardinal(cur_rot + 180.0);
        let fp = &model.footprints[best_states[si].fp_idx];
        let cur_c = rotated_courtyard_center(best_states[si].x, best_states[si].y, cur_rot, fp);
        let slot = slots
            .iter()
            .min_by(|a, b| (a.cx - cur_c.x).hypot(a.cy - cur_c.y).total_cmp(&(b.cx - cur_c.x).hypot(b.cy - cur_c.y)))
            .copied()
            .unwrap_or(slots[pi]);
        let (ox, oy) = origin_for_courtyard_center(slot.cx, slot.cy, flipped, fp);
        let mut cand = best_states.clone();
        cand[si].x = snap(ox, grid);
        cand[si].y = snap(oy, grid);
        cand[si].rot = flipped;
        if is_state_legal(model, &cand[si], si, &cand, bbox, margin, gap, keepouts) {
            let m = evaluate_layout_routability(model, &cand, bbox);
            if m.composite_cost + 0.05 < best_cost {
                best_cost = m.composite_cost;
                best_states = cand;
                improved = true;
            }
        }
    }

    if improved {
        states.clone_from_slice(&best_states);
    }
    improved
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::pcb::model::{LayerDef, NetDef, PadSemantic};
    use crate::pcb::placement_rules::FunctionalCluster;

    fn mk_fp(reference: &str, cw: f64, cl: f64, pads: Vec<(f64, f64, u32, &str)>) -> FootprintSemantic {
        FootprintSemantic {
            reference: reference.into(), value: "10k".into(),
            library_link: "Resistor_SMD:R_0603_1608Metric".into(), layer: "F.Cu".into(),
            x: 0.0, y: 0.0, rotation: 0.0, locked: false,
            courtyard_width: cw, courtyard_length: cl, courtyard_offset_x: 0.0, courtyard_offset_y: 0.0,
            body_width: (cw - 0.3).max(0.5), body_length: (cl - 0.3).max(0.5),
            body_offset_x: 0.0, body_offset_y: 0.0, body_height: 0.6,
            has_polarity_mark: false, has_3d_model: false, exclude_from_pos_or_bom: false,
            is_board_edge_cutout: false, model_offset_z_mm: 0.0, mating_outward_local_deg: None,
            courtyard_sub_boxes: Vec::new(),
            pads: pads.into_iter().enumerate().map(|(i, (rx, ry, nid, nname))| PadSemantic {
                number: (i + 1).to_string(), pad_type: "smd".into(), shape: "rect".into(),
                rel_x: rx, rel_y: ry, rotation: 0.0, width: 0.6, height: 0.6,
                drill_diameter: None, layers: vec!["F.Cu".into()], net_id: nid, net_name: nname.into(),
            }).collect(),
        }
    }

    #[test]
    fn branch_and_bound_untangles_crossed_passive_row() {
        let mut nets = HashMap::new();
        nets.insert(2, NetDef { id: 2, name: "SIG_L".into(), is_power: false, is_diff_pair: false, net_class: "Default".into() });
        nets.insert(3, NetDef { id: 3, name: "SIG_R".into(), is_power: false, is_diff_pair: false, net_class: "Default".into() });
        let model = PcbSemanticModel {
            version: 20240108, generator: "test".into(), board_thickness_mm: 1.6,
            layers: vec![
                LayerDef { ordinal: 0, canonical_name: "F.Cu".into(), layer_type: "signal".into() },
                LayerDef { ordinal: 31, canonical_name: "B.Cu".into(), layer_type: "signal".into() },
            ],
            nets, edge_cuts: vec![], segments: vec![], vias: vec![], zones: vec![], silk_texts: vec![],
            footprints: vec![
                mk_fp("U1", 10.0, 6.0, vec![(-4.0, 2.0, 2, "SIG_L"), (4.0, 2.0, 3, "SIG_R")]),
                mk_fp("R1", 2.4, 1.3, vec![(-0.8, 0.0, 2, "SIG_L"), (0.8, 0.0, 1, "GND")]),
                mk_fp("R2", 2.4, 1.3, vec![(-0.8, 0.0, 3, "SIG_R"), (0.8, 0.0, 1, "GND")]),
            ],
        };
        let bbox = BoundingBox2D { min_x: 0.0, min_y: 0.0, max_x: 40.0, max_y: 30.0 };
        let mut states = vec![
            PlacedState { fp_idx: 0, cluster: FunctionalCluster::CoreDigitalMcu, x: 20.0, y: 10.0, rot: 0.0, layer: "F.Cu".into(), locked: true, rot_locked: true, edge_locked: false, side_locked: true, has_tht: false, reason: "anchor".into() },
            PlacedState { fp_idx: 1, cluster: FunctionalCluster::GeneralPassive, x: 25.0, y: 20.0, rot: 0.0, layer: "F.Cu".into(), locked: false, rot_locked: false, edge_locked: false, side_locked: false, has_tht: false, reason: "r1".into() },
            PlacedState { fp_idx: 2, cluster: FunctionalCluster::GeneralPassive, x: 15.0, y: 20.0, rot: 0.0, layer: "F.Cu".into(), locked: false, rot_locked: false, edge_locked: false, side_locked: false, has_tht: false, reason: "r2".into() },
        ];
        let before = evaluate_layout_routability(&model, &states, &bbox);
        assert_eq!(before.mst_crossings, 1);

        let slots = vec![
            RowSlotSpec { cx: 15.0, cy: 20.0, base_rot: 0.0 },
            RowSlotSpec { cx: 25.0, cy: 20.0, base_rot: 0.0 },
        ];
        assert!(optimize_row_slots_branch_and_bound(&model, &mut states, &[1, 2], &slots, &bbox, 1.0, 0.25, 0.45, &[]));
        let after = evaluate_layout_routability(&model, &states, &bbox);
        assert_eq!(after.mst_crossings, 0);
        assert!(after.weighted_hpwl_mm < before.weighted_hpwl_mm);
        assert!(states[1].x < states[2].x);
    }
}

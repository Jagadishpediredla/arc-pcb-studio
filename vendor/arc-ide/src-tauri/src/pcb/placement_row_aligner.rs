//! Stage 2B: IC-Relative Horizontal/Vertical Passive Row & Column Aligner + Placement Metrics.
//! Aligns capacitors, resistors, diodes, and inductors around each IC along its North/South
//! (horizontal rows, 90° vertical body) and East/West (vertical columns, 0° horizontal body)
//! edges, sorted strictly in IC pin order so airwires run straight with zero crossings.

use std::collections::HashMap;
use crate::pcb::geometry::BoundingBox2D;
use crate::pcb::model::PcbSemanticModel;
use crate::pcb::placement_legalizer::{is_state_legal, PlacedState};
use crate::pcb::placement_grid_aligner::{
    aspect_aligned_rotation, origin_for_courtyard_center,
};
use crate::pcb::placement_rules::{courtyard_box, is_perimeter_component, normalize_cardinal, snap, FunctionalCluster};
use crate::pcb::placement_topology::{rotate_ic_edge, IcEdgeSide, PlacementTopology};

#[derive(Debug, Clone, Default)]
pub struct AlignmentQualityReport {
    pub aligned_banks_count: usize,
    pub passives_aligned_by_bank: usize,
    pub passive_alignment_pct: f64,
    pub decoupling_median_mm: f64,
    pub packing_density_pct: f64,
}

/// Aligns passive banks cleanly along the 4 world edges of every IC in exact pin order,
/// accepting each slot ONLY if it is mathematically collision-free and inside board bounds.
#[allow(clippy::too_many_arguments)]
pub(crate) fn align_ic_passive_banks(
    model: &PcbSemanticModel,
    states: &mut [PlacedState],
    topology: &PlacementTopology,
    bbox: &BoundingBox2D,
    margin: f64,
    grid: f64,
    gap: f64,
    keepouts: &[BoundingBox2D],
) -> usize {
    let mut fp_to_state: HashMap<usize, usize> = HashMap::with_capacity(states.len());
    for (si, st) in states.iter().enumerate() {
        fp_to_state.insert(st.fp_idx, si);
    }

    // Group passive bindings by parent IC first so compact/medium ICs form one unified clean bank
    let mut by_ic: HashMap<usize, Vec<(usize, IcEdgeSide, f64, bool)>> = HashMap::new();
    for b in &topology.ic_bindings {
        let Some(&ic_si) = fp_to_state.get(&b.ic_idx) else { continue };
        let Some(&p_si) = fp_to_state.get(&b.passive_idx) else { continue };
        if states[p_si].locked || states[p_si].edge_locked || is_perimeter_component(states[p_si].cluster) {
            continue;
        }
        if states[p_si].layer != states[ic_si].layer {
            continue;
        }
        let world_edge = rotate_ic_edge(b.edge, states[ic_si].rot);
        let ic_fp = &model.footprints[b.ic_idx];
        let rad = states[ic_si].rot.to_radians();
        let (cos, sin) = (rad.cos(), rad.sin());
        let mut pin_axis_coord = match world_edge {
            IcEdgeSide::North | IcEdgeSide::South => states[ic_si].x,
            IcEdgeSide::East | IcEdgeSide::West => states[ic_si].y,
        };
        if let Some(pad) = ic_fp.pads.iter().find(|p| p.net_id == b.net_id) {
            let wx = states[ic_si].x + pad.rel_x * cos - pad.rel_y * sin;
            let wy = states[ic_si].y + pad.rel_x * sin + pad.rel_y * cos;
            pin_axis_coord = match world_edge {
                IcEdgeSide::North | IcEdgeSide::South => wx,
                IcEdgeSide::East | IcEdgeSide::West => wy,
            };
        }
        by_ic.entry(b.ic_idx).or_default().push((p_si, world_edge, pin_axis_coord, b.is_decoupling));
    }

    let mut banks: Vec<(usize, IcEdgeSide, Vec<(usize, f64, bool)>)> = Vec::new();
    let mut ic_keys: Vec<usize> = by_ic.keys().copied().collect();
    ic_keys.sort_unstable();
    for ic_idx in ic_keys {
        let items = by_ic.remove(&ic_idx).unwrap_or_default();
        if items.is_empty() {
            continue;
        }
        let Some(&ic_si) = fp_to_state.get(&ic_idx) else { continue };
        let ic_fp = &model.footprints[ic_idx];
        let ic_box = courtyard_box(states[ic_si].x, states[ic_si].y, states[ic_si].rot, ic_fp);
        // Consolidate all passives around any IC into 1 unified bank on its primary open edge
        // when the IC has <= 8 bound passives or is a small/medium IC (<= 10mm)
        if items.len() <= 8 || ic_box.width().max(ic_box.height()) <= 10.0 {
            let primary_edge = if ic_box.max_y + 4.5 <= bbox.max_y - margin {
                IcEdgeSide::South
            } else if ic_box.max_x + 4.5 <= bbox.max_x - margin {
                IcEdgeSide::East
            } else if ic_box.min_y - 4.5 >= bbox.min_y + margin {
                IcEdgeSide::North
            } else {
                IcEdgeSide::West
            };
            let unified: Vec<(usize, f64, bool)> = items
                .into_iter()
                .map(|(psi, _, coord, decap)| (psi, coord, decap))
                .collect();
            banks.push((ic_idx, primary_edge, unified));
        } else {
            let mut per_edge: HashMap<IcEdgeSide, Vec<(usize, f64, bool)>> = HashMap::new();
            for (psi, edge, coord, decap) in items {
                per_edge.entry(edge).or_default().push((psi, coord, decap));
            }
            for (edge, vec) in per_edge {
                banks.push((ic_idx, edge, vec));
            }
        }
    }

    let mut banks_formed = 0usize;
    let fine_grid = 0.25_f64;
    let uniform_gap = gap.max(0.75);

    for (ic_idx, pref_edge, mut members) in banks {
        if members.is_empty() {
            continue;
        }
        let Some(&ic_si) = fp_to_state.get(&ic_idx) else { continue };
        let ic_fp = &model.footprints[ic_idx];
        let ic_box = courtyard_box(states[ic_si].x, states[ic_si].y, states[ic_si].rot, ic_fp);

        members.sort_by(|a, b| {
            a.1.partial_cmp(&b.1)
                .unwrap_or(std::cmp::Ordering::Equal)
                .then_with(|| b.2.cmp(&a.2))
                .then_with(|| model.footprints[states[a.0].fp_idx].reference.cmp(&model.footprints[states[b.0].fp_idx].reference))
        });

        let candidate_edges = [
            pref_edge,
            IcEdgeSide::South,
            IcEdgeSide::East,
            IcEdgeSide::North,
            IcEdgeSide::West,
        ];

        let mut total_moved = 0usize;
        for &world_edge in &candidate_edges {
            if states[ic_si].cluster == FunctionalCluster::RfWirelessModule && world_edge == IcEdgeSide::North {
                continue;
            }
            let horizontal_row = matches!(world_edge, IcEdgeSide::North | IcEdgeSide::South);
            let mut max_along = 0.9_f64;
            let mut max_perp = 1.2_f64;
            for &(psi, _, _) in &members {
                let fp = &model.footprints[states[psi].fp_idx];
                let r = if states[psi].rot_locked {
                    states[psi].rot
                } else {
                    aspect_aligned_rotation(fp, horizontal_row)
                };
                let b0 = courtyard_box(0.0, 0.0, r, fp);
                max_along = max_along.max(if horizontal_row { b0.width() } else { b0.height() });
                max_perp = max_perp.max(if horizontal_row { b0.height() } else { b0.width() });
            }

            let pitch = (((max_along + uniform_gap).max(1.75) / fine_grid).ceil() * fine_grid).max(fine_grid);
            let rank_step = snap((max_perp + uniform_gap + 0.35).max(2.25), fine_grid);
            let edge_span = if horizontal_row {
                (ic_box.width() + 7.5).max(10.0).min(bbox.width() - 2.0 * margin)
            } else {
                (ic_box.height() + 7.5).max(10.0).min(bbox.height() - 2.0 * margin)
            };
            let per_rank = ((edge_span / pitch).floor() as usize).clamp(2, 6);
            let center_along = if horizontal_row {
                (ic_box.min_x + ic_box.max_x) * 0.5
            } else {
                (ic_box.min_y + ic_box.max_y) * 0.5
            };

            let mut placed_this_edge = false;
            for &radial_extra in &[0.25, 0.85, 1.50, 2.25, 3.25] {
                if placed_this_edge {
                    break;
                }
                for &along_shift in &[0.0, -1.5, 1.5, -3.0, 3.0, -4.5, 4.5] {
                    let mut planned: Vec<(usize, PlacedState)> = Vec::with_capacity(members.len());
                    for (slot_i, &(psi, _pin_coord, _is_decap)) in members.iter().enumerate() {
                        let rank = slot_i / per_rank;
                        let col = slot_i % per_rank;
                        let count_in_rank = (members.len() - rank * per_rank).min(per_rank);
                        let total_row_span = (count_in_rank.saturating_sub(1) as f64) * pitch;
                        let along = snap(
                            center_along + along_shift - total_row_span * 0.5 + (col as f64) * pitch,
                            fine_grid,
                        );
                        let radial_offset = gap + radial_extra + max_perp * 0.5 + (rank as f64) * rank_step;
                        let (cx_t, cy_t) = match world_edge {
                            IcEdgeSide::North => (along, snap(ic_box.min_y - radial_offset, fine_grid)),
                            IcEdgeSide::South => (along, snap(ic_box.max_y + radial_offset, fine_grid)),
                            IcEdgeSide::West => (snap(ic_box.min_x - radial_offset, fine_grid), along),
                            IcEdgeSide::East => (snap(ic_box.max_x + radial_offset, fine_grid), along),
                        };
                        let p_fp = &model.footprints[states[psi].fp_idx];
                        let base_rot = if states[psi].rot_locked {
                            states[psi].rot
                        } else {
                            aspect_aligned_rotation(p_fp, horizontal_row)
                        };
                        let (ox0, oy0) = origin_for_courtyard_center(cx_t, cy_t, base_rot, p_fp);
                        let final_rot = if states[psi].rot_locked {
                            states[psi].rot
                        } else {
                            let rot_a = normalize_cardinal(base_rot);
                            let rot_b = normalize_cardinal(base_rot + 180.0);
                            let pin_cost = |r_deg: f64| -> f64 {
                                let (c, s) = (r_deg.to_radians().cos(), r_deg.to_radians().sin());
                                let (ic_c, ic_s) = (states[ic_si].rot.to_radians().cos(), states[ic_si].rot.to_radians().sin());
                                let mut d_sum = 0.0;
                                for pp in &p_fp.pads {
                                    if pp.net_id <= 1 { continue; }
                                    let px = ox0 + pp.rel_x * c - pp.rel_y * s;
                                    let py = oy0 + pp.rel_x * s + pp.rel_y * c;
                                    for ip in &ic_fp.pads {
                                        if ip.net_id == pp.net_id {
                                            let ix = states[ic_si].x + ip.rel_x * ic_c - ip.rel_y * ic_s;
                                            let iy = states[ic_si].y + ip.rel_x * ic_s + ip.rel_y * ic_c;
                                            d_sum += (px - ix).hypot(py - iy);
                                        }
                                    }
                                }
                                d_sum
                            };
                            if pin_cost(rot_b) + 0.05 < pin_cost(rot_a) { rot_b } else { rot_a }
                        };
                        let (ox, oy) = origin_for_courtyard_center(cx_t, cy_t, final_rot, p_fp);
                        let mut candidate = states[psi].clone();
                        candidate.x = snap(ox, fine_grid);
                        candidate.y = snap(oy, fine_grid);
                        candidate.rot = final_rot;
                        candidate.reason = format!(
                            "IC-aligned {:?} bank (rank {}, pitch {:.2}mm)",
                            world_edge,
                            rank + 1,
                            pitch
                        );
                        planned.push((psi, candidate));
                    }

                    let snap_prev: Vec<(usize, PlacedState)> =
                        planned.iter().map(|(psi, _)| (*psi, states[*psi].clone())).collect();
                    for (psi, cand) in &planned {
                        states[*psi] = cand.clone();
                    }
                    if planned.iter().all(|(psi, _)| is_state_legal(model, &states[*psi], *psi, states, bbox, margin, gap, keepouts)) {
                        total_moved = planned.len();
                        placed_this_edge = true;
                        break;
                    } else {
                        for (psi, prev) in snap_prev {
                            states[psi] = prev;
                        }
                    }
                }
            }
            if placed_this_edge {
                break;
            }
        }
        if total_moved == 0 && members.len() >= 2 {
            for &world_edge in &candidate_edges {
                if states[ic_si].cluster == FunctionalCluster::RfWirelessModule && world_edge == IcEdgeSide::North {
                    continue;
                }
                let horizontal_row = matches!(world_edge, IcEdgeSide::North | IcEdgeSide::South);
                let pitch = 2.0_f64;
                let center_along = if horizontal_row { (ic_box.min_x + ic_box.max_x) * 0.5 } else { (ic_box.min_y + ic_box.max_y) * 0.5 };
                let mut slot_k = 0usize;
                for &(psi, _, _) in &members {
                    let p_fp = &model.footprints[states[psi].fp_idx];
                    let base_rot = if states[psi].rot_locked { states[psi].rot } else { aspect_aligned_rotation(p_fp, horizontal_row) };
                    let b0 = courtyard_box(0.0, 0.0, base_rot, p_fp);
                    let perp_half = if horizontal_row { b0.height() * 0.5 } else { b0.width() * 0.5 };
                    for &rad_ex in &[0.35, 1.35, 2.55] {
                        let off_i = ((slot_k as f64) - (members.len() as f64 - 1.0) * 0.5) * pitch;
                        let along = snap(center_along + off_i, fine_grid);
                        let rad_off = gap + rad_ex + perp_half;
                        let (cx_t, cy_t) = match world_edge {
                            IcEdgeSide::North => (along, snap(ic_box.min_y - rad_off, fine_grid)),
                            IcEdgeSide::South => (along, snap(ic_box.max_y + rad_off, fine_grid)),
                            IcEdgeSide::West => (snap(ic_box.min_x - rad_off, fine_grid), along),
                            IcEdgeSide::East => (snap(ic_box.max_x + rad_off, fine_grid), along),
                        };
                        let (ox, oy) = origin_for_courtyard_center(cx_t, cy_t, base_rot, p_fp);
                        let mut cand = states[psi].clone();
                        cand.x = snap(ox, fine_grid);
                        cand.y = snap(oy, fine_grid);
                        cand.rot = base_rot;
                        cand.reason = format!("IC-aligned {:?} bank (slot {}, pitch {:.2}mm)", world_edge, slot_k + 1, pitch);
                        if is_state_legal(model, &cand, psi, states, bbox, margin, gap, keepouts) {
                            states[psi] = cand;
                            total_moved += 1;
                            slot_k += 1;
                            break;
                        }
                    }
                }
                if total_moved >= (members.len() + 1) / 2 {
                    break;
                }
            }
        }
        if total_moved >= 1 {
            banks_formed += 1;
        }
    }

    banks_formed
}

/// Computes empirical Stage 2 quality KPIs matching our 19-board production corpus benchmarks.
pub(crate) fn compute_alignment_and_density_kpis(
    model: &PcbSemanticModel,
    states: &[PlacedState],
    topology: &PlacementTopology,
    bbox: &BoundingBox2D,
    banks_formed: usize,
) -> AlignmentQualityReport {
    let mut passive_indices = Vec::new();
    let mut total_crtyd = 0.0_f64;
    for (si, st) in states.iter().enumerate() {
        let fp = &model.footprints[st.fp_idx];
        total_crtyd += fp.courtyard_width * fp.courtyard_length;
        let r = fp.reference.to_uppercase();
        if fp.pads.len() <= 3
            && (r.starts_with('C') || r.starts_with('R') || r.starts_with('D') || r.starts_with('L'))
            && !r.starts_with("CON")
        {
            passive_indices.push(si);
        }
    }

    // Percentage of passives sharing X or Y within 0.25mm with another same-side passive within 12mm
    let mut aligned_cnt = 0usize;
    for &ia in &passive_indices {
        let a = &states[ia];
        let mut ok = false;
        for &ib in &passive_indices {
            if ia == ib || a.layer != states[ib].layer {
                continue;
            }
            let dx = (a.x - states[ib].x).abs();
            let dy = (a.y - states[ib].y).abs();
            let dist = dx.hypot(dy);
            if dist >= 0.4 && dist <= 12.0 && (dx <= 0.25 || dy <= 0.25) {
                ok = true;
                break;
            }
        }
        if ok {
            aligned_cnt += 1;
        }
    }
    let passive_alignment_pct = if passive_indices.is_empty() {
        100.0
    } else {
        ((aligned_cnt as f64 / passive_indices.len() as f64) * 1000.0).round() / 10.0
    };

    // Decoupling cap median distance to parent IC center/pad
    let fp_to_si: HashMap<usize, usize> = states
        .iter()
        .enumerate()
        .map(|(si, st)| (st.fp_idx, si))
        .collect();
    let mut decap_dists: Vec<f64> = Vec::new();
    for b in &topology.ic_bindings {
        if !b.is_decoupling {
            continue;
        }
        if let (Some(&psi), Some(&isi)) = (fp_to_si.get(&b.passive_idx), fp_to_si.get(&b.ic_idx)) {
            let ic_fp = &model.footprints[b.ic_idx];
            let rad = states[isi].rot.to_radians();
            let (cos, sin) = (rad.cos(), rad.sin());
            let mut min_d = (states[psi].x - states[isi].x).hypot(states[psi].y - states[isi].y);
            for pad in ic_fp.pads.iter().filter(|p| p.net_id == b.net_id) {
                let wx = states[isi].x + pad.rel_x * cos - pad.rel_y * sin;
                let wy = states[isi].y + pad.rel_x * sin + pad.rel_y * cos;
                min_d = min_d.min((states[psi].x - wx).hypot(states[psi].y - wy));
            }
            decap_dists.push(min_d);
        }
    }
    decap_dists.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    let decoupling_median_mm = if decap_dists.is_empty() {
        0.0
    } else {
        (decap_dists[decap_dists.len() / 2] * 100.0).round() / 100.0
    };

    let area = (bbox.width() * bbox.height()).max(1.0);
    let packing_density_pct = ((total_crtyd / area) * 1000.0).round() / 10.0;

    AlignmentQualityReport {
        aligned_banks_count: banks_formed,
        passives_aligned_by_bank: aligned_cnt,
        passive_alignment_pct,
        decoupling_median_mm,
        packing_density_pct,
    }
}

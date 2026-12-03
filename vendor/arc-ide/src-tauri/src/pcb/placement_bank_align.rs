//! Louvain-Inspired Functional Subcircuit Cohesion & Post-Compaction Passive Bank Alignment.
//!
//! Generalized EDA placement refinement built on two literature-proven pillars:
//! 1. **Louvain Modularity Subcircuit Clustering**: partitions the non-global signal netlist into
//!    tightly coupled functional islands (MCU + decaps + pull-ups, USB + ESD + CC, LDO + Cin/Cout,
//!    or multiple independent MCU/QFP islands) so compaction pulls cohesive subcircuits together.
//! 2. **Post-Compaction Passive Bank Rail & Orientation Alignment**: runs AFTER gap compaction to
//!    snap nearby 2-pin SMD passives (`R*`, `C*`, `L*`, small `D*`) onto shared grid rails with
//!    uniform IPC/SMT pick-and-place orientation and density-calibrated pitch while strictly
//!    preserving legality (`is_state_legal`) and pin-to-pin wirelength.

use crate::pcb::geometry::BoundingBox2D;
use crate::pcb::model::{FootprintSemantic, PcbSemanticModel, Point2D};
use crate::pcb::placement_legalizer::{find_free_slot, is_state_legal, PlacedState};
use crate::pcb::placement_profile::PlacementDensityMode;
use crate::pcb::placement_rules::{
    best_edge_parallel_rotation, compute_flush_edge_axis_coord, courtyard_box_on_layer,
    is_decoupling_bypass_capacitor, rotated_courtyard_center, snap, FunctionalCluster,
};
use std::collections::HashMap;

fn is_global_rail(name: &str) -> bool {
    let u = name.trim().to_ascii_uppercase();
    u.is_empty()
        || matches!(u.as_str(), "GND" | "AGND" | "DGND" | "PGND" | "VSS" | "NC")
        || u.starts_with("UNCONNECTED")
}

fn is_power_rail(name: &str) -> bool {
    let u = name.trim().to_ascii_uppercase();
    ["VCC", "VDD", "3V3", "3.3V", "5V", "VBUS", "VIN", "VBAT", "+3V3", "+5V"]
        .iter()
        .any(|k| u.contains(k))
}

fn normalize_cardinal(rot: f64) -> f64 {
    let mut r = (rot / 90.0).round() * 90.0;
    while r < 0.0 { r += 360.0; }
    while r >= 360.0 { r -= 360.0; }
    r
}

fn world_pad(fp: &FootprintSemantic, st: &PlacedState, pad_idx: usize) -> Point2D {
    let p = &fp.pads[pad_idx];
    let (c, s) = (st.rot.to_radians().cos(), st.rot.to_radians().sin());
    Point2D { x: st.x + p.rel_x * c - p.rel_y * s, y: st.y + p.rel_x * s + p.rel_y * c }
}

/// Computes functional subcircuit communities via greedy Louvain modularity optimization
/// over the weighted signal-net graph, returning per-state community IDs and community centroids.
pub(crate) fn compute_louvain_communities(
    model: &PcbSemanticModel,
    states: &[PlacedState],
) -> (Vec<usize>, HashMap<usize, Point2D>) {
    let n = states.len();
    let mut comm: Vec<usize> = (0..n).collect();
    if n < 3 {
        return (comm, HashMap::new());
    }

    let mut net_members: HashMap<u32, Vec<usize>> = HashMap::new();
    let mut net_is_pwr: HashMap<u32, bool> = HashMap::new();
    for (si, st) in states.iter().enumerate() {
        if st.cluster == FunctionalCluster::MechanicalLocked { continue; }
        let fp = &model.footprints[st.fp_idx];
        let mut seen = Vec::new();
        for p in &fp.pads {
            if p.net_id == 0 || is_global_rail(&p.net_name) || seen.contains(&p.net_id) { continue; }
            seen.push(p.net_id);
            net_members.entry(p.net_id).or_default().push(si);
            net_is_pwr.entry(p.net_id).or_insert_with(|| is_power_rail(&p.net_name));
        }
    }

    let mut adj: Vec<HashMap<usize, f64>> = vec![HashMap::new(); n];
    let mut deg: Vec<f64> = vec![0.0; n];
    let mut total_m2 = 0.0_f64;

    for (net_id, members) in &net_members {
        let k = members.len();
        if k < 2 || k > 12 { continue; }
        let base_w = if *net_is_pwr.get(net_id).unwrap_or(&false) {
            0.35 / ((k - 1) as f64)
        } else if k == 2 {
            2.4
        } else {
            1.4 / ((k - 1) as f64)
        };
        for a in 0..k {
            for b in (a + 1)..k {
                let (u, v) = (members[a], members[b]);
                *adj[u].entry(v).or_insert(0.0) += base_w;
                *adj[v].entry(u).or_insert(0.0) += base_w;
                deg[u] += base_w;
                deg[v] += base_w;
                total_m2 += 2.0 * base_w;
            }
        }
    }
    if total_m2 <= 1e-6 {
        return (comm, HashMap::new());
    }

    let mut sigma_tot: Vec<f64> = deg.clone();
    for _ in 0..5 {
        let mut changed = false;
        for u in 0..n {
            if adj[u].is_empty() { continue; }
            let cur_c = comm[u];
            let ki = deg[u];
            let mut c_weights: HashMap<usize, f64> = HashMap::new();
            for (&v, &w) in &adj[u] {
                *c_weights.entry(comm[v]).or_insert(0.0) += w;
            }
            let ki_in_cur = *c_weights.get(&cur_c).unwrap_or(&0.0);
            let mut best_c = cur_c;
            let mut best_gain = 1e-6;
            let base_rem = ki_in_cur - ki * (sigma_tot[cur_c] - ki) / total_m2;
            for (&cand_c, &ki_in) in &c_weights {
                if cand_c == cur_c { continue; }
                let gain = (ki_in - ki * sigma_tot[cand_c] / total_m2) - base_rem;
                if gain > best_gain {
                    best_gain = gain;
                    best_c = cand_c;
                }
            }
            if best_c != cur_c {
                sigma_tot[cur_c] -= ki;
                sigma_tot[best_c] += ki;
                comm[u] = best_c;
                changed = true;
            }
        }
        if !changed { break; }
    }

    let mut accum: HashMap<usize, (f64, f64, f64)> = HashMap::new();
    for (si, st) in states.iter().enumerate() {
        let fp = &model.footprints[st.fp_idx];
        let w = match st.cluster {
            FunctionalCluster::RfWirelessModule | FunctionalCluster::CoreDigitalMcu => 3.0,
            FunctionalCluster::PowerRegulation | FunctionalCluster::EdgeConnector => 2.0,
            FunctionalCluster::AnalogSensorRf | FunctionalCluster::EsdProtection => 1.8,
            _ => 1.0,
        };
        let c = rotated_courtyard_center(st.x, st.y, st.rot, fp);
        let e = accum.entry(comm[si]).or_insert((0.0, 0.0, 0.0));
        e.0 += c.x * w;
        e.1 += c.y * w;
        e.2 += w;
    }
    let centroids = accum
        .into_iter()
        .filter(|(_, (_, _, w))| *w > 1.5)
        .map(|(cid, (sx, sy, sw))| (cid, Point2D { x: sx / sw, y: sy / sw }))
        .collect();
    (comm, centroids)
}

fn is_polarized_2pin_fp(fp: &FootprintSemantic) -> bool {
    let r = fp.reference.trim().to_ascii_uppercase();
    let lib = fp.library_link.trim().to_ascii_uppercase();
    r.starts_with('D')
        || r.starts_with("LED")
        || r.starts_with("BT")
        || r.starts_with("CP")
        || lib.contains("DIODE")
        || lib.contains("LED")
        || lib.contains("CP_")
        || lib.contains("POLARIZED")
        || lib.contains("TANTALUM")
}

fn is_alignable_smd_passive(fp: &FootprintSemantic, st: &PlacedState) -> bool {
    if st.locked || st.rot_locked || st.edge_locked || st.has_tht { return false; }
    if fp.exclude_from_pos_or_bom || fp.pads.len() != 2 { return false; }
    if is_decoupling_bypass_capacitor(fp, st.cluster) { return false; }
    let r = fp.reference.trim().to_ascii_uppercase();
    let is_passive_ref = r.starts_with('R') || r.starts_with('C') || r.starts_with('L')
        || (r.starts_with('D') && fp.courtyard_width.max(fp.courtyard_length) <= 4.2);
    if !is_passive_ref { return false; }
    let max_dim = fp.courtyard_width.max(fp.courtyard_length);
    max_dim >= 0.8 && max_dim <= 4.6
}

fn passive_hpwl(model: &PcbSemanticModel, states: &[PlacedState], si: usize, cand: &PlacedState) -> f64 {
    let fp = &model.footprints[cand.fp_idx];
    let mut total = 0.0;
    for (pi, p) in fp.pads.iter().enumerate() {
        if p.net_id == 0 || is_global_rail(&p.net_name) { continue; }
        let wp = world_pad(fp, cand, pi);
        let mut best_d = f64::INFINITY;
        for (oi, ost) in states.iter().enumerate() {
            if oi == si { continue; }
            let ofp = &model.footprints[ost.fp_idx];
            for (opi, op) in ofp.pads.iter().enumerate() {
                if op.net_id == p.net_id {
                    let owp = world_pad(ofp, ost, opi);
                    let d = (wp.x - owp.x).abs() + (wp.y - owp.y).abs();
                    if d < best_d { best_d = d; }
                }
            }
        }
        if best_d.is_finite() { total += best_d; }
    }
    total
}

/// Snaps nearby 2-pin SMD passives into crisp, pick-and-place-grade horizontal rows and vertical
/// columns with uniform orientation and density-calibrated pitch AFTER gap compaction.
/// Enforces I/O connector, button, and repeating family (LED/relay/IC) bank grouping FIRST —
/// strictly preceding individual 2-terminal passive & decoupling pin-lock passes.
#[allow(clippy::too_many_arguments)]
pub(crate) fn enforce_io_and_family_banks(
    model: &PcbSemanticModel,
    states: &mut [PlacedState],
    bbox: &BoundingBox2D,
    margin: f64,
    grid: f64,
    gap: f64,
    keepouts: &[BoundingBox2D],
    density: PlacementDensityMode,
) -> usize {
    let mut moved = 0usize;
    moved += crate::pcb::placement_perimeter_banks::organize_perimeter_connector_banks(
        model, states, bbox, margin, grid, gap, keepouts, density,
    );
    moved += crate::pcb::placement_group_banks::group_buttons_and_end_connectors(
        model, states, bbox, margin, grid, gap, keepouts, density,
    );
    moved += co_locate_button_bank(model, states, bbox, margin, grid, gap, keepouts, density);
    moved += co_locate_io_connector_banks(model, states, bbox, margin, grid, gap, keepouts, density);
    moved += align_repeating_component_families(model, states, bbox, margin, grid, gap, keepouts, density);
    moved
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn align_passive_banks_post_compaction(
    model: &PcbSemanticModel,
    states: &mut [PlacedState],
    bbox: &BoundingBox2D,
    margin: f64,
    grid: f64,
    gap: f64,
    keepouts: &[BoundingBox2D],
    density: PlacementDensityMode,
) -> usize {
    align_passive_banks_impl(model, states, bbox, margin, grid, gap, keepouts, density, true)
}

/// Lightweight grid & passive-rail polish pass that skips re-running perimeter/button I/O bank
/// seating when `enforce_io_and_family_banks` has already run immediately beforehand.
#[allow(clippy::too_many_arguments)]
pub(crate) fn polish_passive_and_ic_grid_alignment(
    model: &PcbSemanticModel,
    states: &mut [PlacedState],
    bbox: &BoundingBox2D,
    margin: f64,
    grid: f64,
    gap: f64,
    keepouts: &[BoundingBox2D],
    density: PlacementDensityMode,
) -> usize {
    align_passive_banks_impl(model, states, bbox, margin, grid, gap, keepouts, density, false)
}

#[allow(clippy::too_many_arguments)]
fn align_passive_banks_impl(
    model: &PcbSemanticModel,
    states: &mut [PlacedState],
    bbox: &BoundingBox2D,
    margin: f64,
    grid: f64,
    gap: f64,
    keepouts: &[BoundingBox2D],
    density: PlacementDensityMode,
    run_io_banks: bool,
) -> usize {
    let step = grid.clamp(0.25, 0.5);
    let band_tol = match density {
        PlacementDensityMode::Compact => 1.55,
        PlacementDensityMode::Balanced => 1.85,
        PlacementDensityMode::Relaxed => 2.15,
    };
    let max_span_gap = match density {
        PlacementDensityMode::Compact => 4.2,
        PlacementDensityMode::Balanced => 5.2,
        PlacementDensityMode::Relaxed => 6.4,
    };
    let target_pitch_gap = match density {
        PlacementDensityMode::Compact => (gap + 0.14).max(0.45),
        PlacementDensityMode::Balanced => (gap + 0.30).max(0.68),
        PlacementDensityMode::Relaxed => (gap + 0.72).max(1.20),
    };

    let mut aligned_count = 0usize;
    if run_io_banks {
        // Phase 0A: Group perimeter connector banks (PinHeaders on 1 edge, Power-In on power edge, Output Terminals on 1 edge)
        aligned_count += crate::pcb::placement_perimeter_banks::organize_perimeter_connector_banks(
            model, states, bbox, margin, grid, gap, keepouts, density,
        );
        // Phase 0B: Reunite repeating UserButtons & end-connectors (affinity-ordered, up to 16 passive rescues, 2+2 fallback)
        let grp_btn_moves = crate::pcb::placement_group_banks::group_buttons_and_end_connectors(
            model, states, bbox, margin, grid, gap, keepouts, density,
        );
        aligned_count += grp_btn_moves;
        // Always verify & reunite any remaining split button or I/O connector banks unconditionally!
        aligned_count += co_locate_button_bank(model, states, bbox, margin, grid, gap, keepouts, density);
        aligned_count += co_locate_io_connector_banks(model, states, bbox, margin, grid, gap, keepouts, density);
    }
    // Phase 0C: Anchor PowerRegulation ICs (LDOs/bucks) into a clean Power Corridor near power entry
    aligned_count += crate::pcb::placement_perimeter_banks::anchor_power_regulators_near_entry(
        model, states, bbox, margin, grid, gap, keepouts, density,
    );
    // Phase 0D: Enforce Board North-Pole canonical orientation & global X/Y rail alignment for repeating ICs/relays
    aligned_count += crate::pcb::placement_north_pole::enforce_north_pole_repeating_families(
        model, states, bbox, margin, grid, gap, keepouts, density,
    );
    // Phase 0E: Global Big-IC X-Line & Y-Line Pin/Center Rail Alignment (preserves routing locality)
    aligned_count += crate::pcb::placement_ic_pin_rails::align_ic_xy_pin_rails(
        model, states, bbox, margin, grid, gap, keepouts,
    );
    let mut visited = vec![false; states.len()];
    // Phase 1: Auto-communicate nearby small passive clouds into crisp 2D R x C grids with Label-Unit pitch
    aligned_count += form_passive_cloud_grids(model, states, bbox, margin, grid, gap, keepouts, density, &mut visited);

    for layer_name in ["F.Cu", "B.Cu"] {
        let mut indices: Vec<usize> = (0..states.len())
            .filter(|&i| states[i].layer == layer_name && is_alignable_smd_passive(&model.footprints[states[i].fp_idx], &states[i]))
            .collect();
        if indices.len() < 2 { continue; }

        indices.sort_by(|&a, &b| states[a].y.total_cmp(&states[b].y).then_with(|| states[a].x.total_cmp(&states[b].x)));
        let mut row_groups: Vec<Vec<usize>> = Vec::new();
        for &si in &indices {
            if visited[si] { continue; }
            let mut placed_in = false;
            for g in &mut row_groups {
                let mean_y = g.iter().map(|&idx| states[idx].y).sum::<f64>() / (g.len() as f64);
                let min_dx = g.iter().map(|&idx| (states[idx].x - states[si].x).abs()).fold(f64::INFINITY, f64::min);
                if (states[si].y - mean_y).abs() <= band_tol && min_dx <= max_span_gap {
                    g.push(si);
                    placed_in = true;
                    break;
                }
            }
            if !placed_in {
                row_groups.push(vec![si]);
            }
        }

        for mut g in row_groups {
            if g.len() < 2 { continue; }
            g.sort_by(|&a, &b| states[a].x.total_cmp(&states[b].x));
            let ys: Vec<f64> = g.iter().map(|&i| states[i].y).collect();
            let rail_y = snap(ys[ys.len() / 2], step);

            let mut bank_ok = 0usize;
            for &si in &g {
                let fp = &model.footprints[states[si].fp_idx];
                let base_hpwl = passive_hpwl(model, states, si, &states[si]);
                let want_horiz = fp.courtyard_width >= fp.courtyard_length;
                let pol = is_polarized_2pin_fp(fp);
                let horiz_rots: &[f64] = if want_horiz {
                    if pol { &[0.0, 180.0] } else { &[0.0] }
                } else if pol {
                    &[90.0, 270.0]
                } else {
                    &[90.0]
                };
                let vert_rots: &[f64] = if want_horiz {
                    if pol { &[90.0, 270.0] } else { &[90.0] }
                } else if pol {
                    &[0.0, 180.0]
                } else {
                    &[0.0]
                };
                let mut best: Option<(f64, PlacedState)> = None;
                for (pen, rots) in [(0.0_f64, horiz_rots), (3.2_f64, vert_rots)] {
                    for &r in rots {
                        let mut cand = states[si].clone();
                        cand.y = rail_y;
                        cand.rot = normalize_cardinal(r);
                        if !is_state_legal(model, &cand, si, states, bbox, margin, gap, keepouts) { continue; }
                        let h = passive_hpwl(model, states, si, &cand) + pen;
                        if h <= base_hpwl + 1.0 + pen && best.as_ref().map_or(true, |(bh, _)| h < *bh) {
                            best = Some((h, cand));
                        }
                    }
                    if best.is_some() && pen == 0.0 { break; }
                }
                if best.is_none() {
                    let mut cand = states[si].clone();
                    cand.y = rail_y;
                    if is_state_legal(model, &cand, si, states, bbox, margin, gap, keepouts) {
                        let h = passive_hpwl(model, states, si, &cand);
                        if h <= base_hpwl + 1.10 {
                            best = Some((h, cand));
                        }
                    }
                }
                if let Some((_, win)) = best {
                    states[si] = win;
                    visited[si] = true;
                    aligned_count += 1;
                    bank_ok += 1;
                }
            }

            if bank_ok >= 2 {
                g.sort_by(|&a, &b| states[a].x.total_cmp(&states[b].x));
                for k in 1..g.len() {
                    let prev = g[k - 1];
                    let cur = g[k];
                    let prev_cb = courtyard_box_on_layer(states[prev].x, states[prev].y, states[prev].rot, &states[prev].layer, &model.footprints[states[prev].fp_idx]);
                    let cur_cb = courtyard_box_on_layer(states[cur].x, states[cur].y, states[cur].rot, &states[cur].layer, &model.footprints[states[cur].fp_idx]);
                    let cur_gap = cur_cb.min_x - prev_cb.max_x;
                    if cur_gap > target_pitch_gap + 0.45 && cur_gap < max_span_gap {
                        let shift = -(cur_gap - target_pitch_gap);
                        let mut cand = states[cur].clone();
                        cand.x = snap(states[cur].x + shift, step);
                        let base_h = passive_hpwl(model, states, cur, &states[cur]);
                        if is_state_legal(model, &cand, cur, states, bbox, margin, gap, keepouts)
                            && passive_hpwl(model, states, cur, &cand) <= base_h + 1.0
                        {
                            states[cur] = cand;
                        }
                    }
                }
            }
        }

        let rem: Vec<usize> = indices.into_iter().filter(|&i| !visited[i]).collect();
        let mut col_groups: Vec<Vec<usize>> = Vec::new();
        for &si in &rem {
            let mut placed_in = false;
            for g in &mut col_groups {
                let mean_x = g.iter().map(|&idx| states[idx].x).sum::<f64>() / (g.len() as f64);
                let min_dy = g.iter().map(|&idx| (states[idx].y - states[si].y).abs()).fold(f64::INFINITY, f64::min);
                if (states[si].x - mean_x).abs() <= band_tol && min_dy <= max_span_gap {
                    g.push(si);
                    placed_in = true;
                    break;
                }
            }
            if !placed_in {
                col_groups.push(vec![si]);
            }
        }
        for g in col_groups {
            if g.len() < 2 { continue; }
            let xs: Vec<f64> = g.iter().map(|&i| states[i].x).collect();
            let rail_x = snap(xs[xs.len() / 2], step);
            for &si in &g {
                let fp = &model.footprints[states[si].fp_idx];
                let base_hpwl = passive_hpwl(model, states, si, &states[si]);
                let want_horizontal = fp.courtyard_width >= fp.courtyard_length;
                let pol = is_polarized_2pin_fp(fp);
                let pref_rots: &[f64] = if want_horizontal {
                    if pol { &[0.0, 180.0] } else { &[0.0] }
                } else if pol {
                    &[90.0, 270.0]
                } else {
                    &[90.0]
                };
                let mut best: Option<(f64, PlacedState)> = None;
                for &r in pref_rots {
                    let mut cand = states[si].clone();
                    cand.x = rail_x;
                    cand.rot = normalize_cardinal(r);
                    if !is_state_legal(model, &cand, si, states, bbox, margin, gap, keepouts) { continue; }
                    let h = passive_hpwl(model, states, si, &cand);
                    if h <= base_hpwl + 0.85 && best.as_ref().map_or(true, |(bh, _)| h < *bh) {
                        best = Some((h, cand));
                    }
                }
                if best.is_none() {
                    let mut cand = states[si].clone();
                    cand.x = rail_x;
                    if is_state_legal(model, &cand, si, states, bbox, margin, gap, keepouts)
                        && passive_hpwl(model, states, si, &cand) <= base_hpwl + 1.10
                    {
                        best = Some((0.0, cand));
                    }
                }
                if let Some((_, win)) = best {
                    states[si] = win;
                    visited[si] = true;
                    aligned_count += 1;
                }
            }
        }
    }
    aligned_count += align_repeating_component_families(model, states, bbox, margin, grid, gap, keepouts, density);
    // Phase 3: Unify remaining standalone SMD passives toward North-Pole horizontal 0 deg orientation
    aligned_count += crate::pcb::placement_north_pole::unify_orphan_passive_orientations(
        model, states, &visited, bbox, margin, grid, gap, keepouts,
    );
    // Phase 4: Global minimal-axis 2D grid convergence across same-package ICs/SOTs and same-size R/C/D passives
    aligned_count += crate::pcb::placement_ic_grid::align_similar_ics_2d_grid(
        model, states, bbox, margin, grid, gap, keepouts,
    );
    aligned_count += crate::pcb::placement_ic_grid::snap_passives_to_global_grid(
        model, states, bbox, margin, grid, gap, keepouts,
    );
    aligned_count
}

fn repeating_family_key(fp: &FootprintSemantic, st: &PlacedState) -> Option<String> {
    if st.locked || st.edge_locked || fp.exclude_from_pos_or_bom { return None; }
    let r = fp.reference.trim().to_ascii_uppercase();
    let lib = fp.library_link.trim().to_ascii_uppercase();
    if st.cluster == FunctionalCluster::IndicatorLed || r.starts_with("LED") || lib.contains("LED_") {
        return Some(format!("LED|{}|{}", st.layer, lib));
    }
    if r.starts_with('K') || r.starts_with("RLY") || lib.contains("RELAY") {
        return Some(format!("RELAY|{}|{}", st.layer, lib));
    }
    if r.starts_with('Q') {
        return Some(format!("TRANS|{}|{}", st.layer, lib));
    }
    if r.starts_with('U') && fp.pads.len() >= 3 && fp.pads.len() <= 24 && st.cluster != FunctionalCluster::RfWirelessModule {
        return Some(format!("IC|{}|{}", st.layer, lib));
    }
    None
}

/// Aligns repeating non-passive functional families (indicator LEDs, relays, MOSFETs/transistors,
/// identical op-amps / driver ICs) onto shared datum rails with uniform orientation and compact
/// grouping so repeated parts read as intentional, symmetric hardware banks instead of scattered outliers.
#[allow(clippy::too_many_arguments)]
fn align_repeating_component_families(
    model: &PcbSemanticModel,
    states: &mut [PlacedState],
    bbox: &BoundingBox2D,
    margin: f64,
    grid: f64,
    gap: f64,
    keepouts: &[BoundingBox2D],
    density: PlacementDensityMode,
) -> usize {
    let step = grid.clamp(0.25, 0.5);
    let family_gap = match density {
        PlacementDensityMode::Compact => (gap + 0.35).max(0.65),
        PlacementDensityMode::Balanced => (gap + 0.65).max(1.00),
        PlacementDensityMode::Relaxed => (gap + 1.25).max(1.75),
    };
    let mut families: HashMap<String, Vec<usize>> = HashMap::new();
    for (si, st) in states.iter().enumerate() {
        if let Some(key) = repeating_family_key(&model.footprints[st.fp_idx], st) {
            families.entry(key).or_default().push(si);
        }
    }

    let mut moved = 0usize;
    for (key, mut members) in families {
        if members.len() < 2 { continue; }
        let is_led = key.starts_with("LED|");
        // Sort deterministically by refdes so D2,D3 or K1,K2,K3 or U1,U2 order cleanly left-to-right / top-to-bottom
        members.sort_by(|&a, &b| model.footprints[states[a].fp_idx].reference.cmp(&model.footprints[states[b].fp_idx].reference));

        let xs: Vec<f64> = members.iter().map(|&i| states[i].x).collect();
        let ys: Vec<f64> = members.iter().map(|&i| states[i].y).collect();
        let x_span = xs.iter().cloned().fold(f64::NEG_INFINITY, f64::max) - xs.iter().cloned().fold(f64::INFINITY, f64::min);
        let y_span = ys.iter().cloned().fold(f64::NEG_INFINITY, f64::max) - ys.iter().cloned().fold(f64::INFINITY, f64::min);

        // Co-locate status LED banks neatly side-by-side around their median member (reuniting any stranded outlier!)
        let med_x = { let mut v = xs.clone(); v.sort_by(|a, b| a.total_cmp(b)); v[v.len() / 2] };
        let med_y = { let mut v = ys.clone(); v.sort_by(|a, b| a.total_cmp(b)); v[v.len() / 2] };
        let anchor_idx = *members
            .iter()
            .min_by(|&&a, &&b| {
                (states[a].x - med_x).hypot(states[a].y - med_y)
                    .total_cmp(&(states[b].x - med_x).hypot(states[b].y - med_y))
            })
            .unwrap_or(&members[0]);
        let anchor_rot = states[anchor_idx].rot;
        if is_led && members.len() <= 8 {
            let afp = &model.footprints[states[anchor_idx].fp_idx];
            let acb = courtyard_box_on_layer(states[anchor_idx].x, states[anchor_idx].y, anchor_rot, &states[anchor_idx].layer, afp);
            let step_x = acb.width() + family_gap;
            let step_y = acb.height() + family_gap;
            for &si in &members {
                if si == anchor_idx { continue; }
                let d_cur = (states[si].x - states[anchor_idx].x).hypot(states[si].y - states[anchor_idx].y);
                if d_cur <= step_x.max(step_y) + 0.4 { continue; }
                let base_h = passive_hpwl(model, states, si, &states[si]);
                let h_slack = if d_cur > 14.0 { 45.0 } else { 8.5 };
                let mut best: Option<(f64, PlacedState)> = None;
                for m_idx in 1..=(members.len() as i32) {
                    let kk = m_idx as f64;
                    let slots = [
                        (states[anchor_idx].x + kk * step_x, states[anchor_idx].y),
                        (states[anchor_idx].x - kk * step_x, states[anchor_idx].y),
                        (states[anchor_idx].x, states[anchor_idx].y + kk * step_y),
                        (states[anchor_idx].x, states[anchor_idx].y - kk * step_y),
                        (states[anchor_idx].x + step_x, states[anchor_idx].y + kk * step_y),
                        (states[anchor_idx].x - step_x, states[anchor_idx].y + kk * step_y),
                        (states[anchor_idx].x + kk * step_x, states[anchor_idx].y + step_y),
                        (states[anchor_idx].x + kk * step_x, states[anchor_idx].y - step_y),
                    ];
                    for (sx, sy) in slots {
                        let mut cand = states[si].clone();
                        cand.x = snap(sx, step);
                        cand.y = snap(sy, step);
                        if !cand.rot_locked { cand.rot = anchor_rot; }
                        if !is_state_legal(model, &cand, si, states, bbox, margin, gap, keepouts) { continue; }
                        let h = passive_hpwl(model, states, si, &cand);
                        let score = h + (cand.x - states[anchor_idx].x).hypot(cand.y - states[anchor_idx].y) * 0.4;
                        if h <= base_h + h_slack && best.as_ref().map_or(true, |(bh, _)| score < *bh) {
                            best = Some((score, cand));
                        }
                    }
                    if best.is_some() { break; }
                }
                if let Some((_, win)) = best {
                    states[si] = win;
                    moved += 1;
                }
            }
        }

        // Snap members within the same visual band onto a shared horizontal Y rail or vertical X rail with matching rotation
        let horizontal_rail = x_span >= y_span;
        let rail_coord = if horizontal_rail {
            let mut s = members.iter().map(|&i| states[i].y).collect::<Vec<_>>();
            s.sort_by(|a, b| a.total_cmp(b));
            snap(s[s.len() / 2], step)
        } else {
            let mut s = members.iter().map(|&i| states[i].x).collect::<Vec<_>>();
            s.sort_by(|a, b| a.total_cmp(b));
            snap(s[s.len() / 2], step)
        };
        let band_limit = if is_led { 5.5 } else { 4.2 };
        for &si in &members {
            let off = if horizontal_rail { (states[si].y - rail_coord).abs() } else { (states[si].x - rail_coord).abs() };
            if off > band_limit { continue; }
            let base_h = passive_hpwl(model, states, si, &states[si]);
            let mut cand = states[si].clone();
            if horizontal_rail { cand.y = rail_coord; } else { cand.x = rail_coord; }
            if !cand.rot_locked { cand.rot = anchor_rot; }
            if is_state_legal(model, &cand, si, states, bbox, margin, gap, keepouts)
                && passive_hpwl(model, states, si, &cand) <= base_h + 3.0
            {
                states[si] = cand;
                moved += 1;
            } else {
                // Keep existing rotation if rotation conflicted, still align datum rail
                let mut cand2 = states[si].clone();
                if horizontal_rail { cand2.y = rail_coord; } else { cand2.x = rail_coord; }
                if is_state_legal(model, &cand2, si, states, bbox, margin, gap, keepouts)
                    && passive_hpwl(model, states, si, &cand2) <= base_h + 2.5
                {
                    states[si] = cand2;
                    moved += 1;
                }
            }
        }
    }
    moved
}


/// Local Passive-Cloud 2D Grid Lattice Formation:
/// Nearby small 2-pin SMD passives (`R*`, `C*`, `L*`, small `D*`) of compatible footprint size
/// within a communication radius `R_comm` auto-group into spatial clouds, count `N` members,
/// pick a clean `rows x cols` grid (e.g., 2x2, 2x3, 3x2, 1x4, 3x3), unify their orientation
/// axis (all horizontal 0/180 or all vertical 90/270), and assign parts to exact grid slots
/// minimizing wirelength + displacement with strict atomic legality against all obstacles.
#[allow(clippy::too_many_arguments)]
fn form_passive_cloud_grids(
    model: &PcbSemanticModel,
    states: &mut [PlacedState],
    bbox: &BoundingBox2D,
    margin: f64,
    grid: f64,
    gap: f64,
    keepouts: &[BoundingBox2D],
    density: PlacementDensityMode,
    visited: &mut [bool],
) -> usize {
    let step = grid.clamp(0.25, 0.5);
    let comm_radius = match density {
        PlacementDensityMode::Compact => 9.0,
        PlacementDensityMode::Balanced => 11.5,
        PlacementDensityMode::Relaxed => 14.0,
    };
    let cell_gap = match density {
        PlacementDensityMode::Compact => (gap + 0.30).max(0.62),
        PlacementDensityMode::Balanced => (gap + 0.48).max(0.90),
        PlacementDensityMode::Relaxed => (gap + 0.88).max(1.40),
    };
    // Explicit Label-as-a-Part-Unit strip height reserved inside passive grids so
    // every resistor/capacitor has a guaranteed clean North-Pole silkscreen slot directly above it!
    let label_unit_row_pad = match density {
        PlacementDensityMode::Compact => 1.45,
        PlacementDensityMode::Balanced => 1.70,
        PlacementDensityMode::Relaxed => 1.95,
    };

    let mut total_gridded = 0usize;
    let t_grid = std::time::Instant::now();
    let grid_budget = std::time::Duration::from_millis(400);
    for layer_name in ["F.Cu", "B.Cu"] {
        if t_grid.elapsed() >= grid_budget { break; }
        let candidates: Vec<usize> = (0..states.len())
            .filter(|&i| {
                !visited[i]
                    && states[i].layer == layer_name
                    && is_alignable_smd_passive(&model.footprints[states[i].fp_idx], &states[i])
            })
            .collect();
        if candidates.len() < 2 { continue; }

        // Build connected spatial clouds within comm_radius for size-compatible passives
        let mut seen_local = vec![false; candidates.len()];
        let mut clouds: Vec<Vec<usize>> = Vec::new();
        for start in 0..candidates.len() {
            if seen_local[start] { continue; }
            let mut queue = vec![start];
            seen_local[start] = true;
            let mut cloud = Vec::new();
            while let Some(ci) = queue.pop() {
                let si = candidates[ci];
                cloud.push(si);
                let fp_a = &model.footprints[states[si].fp_idx];
                let dim_a = fp_a.courtyard_width.max(fp_a.courtyard_length);
                // Collect nearest obstacle-clear neighbors first so clouds stay compact (max 6 parts = 2x3 / 2x2 / 1x4)
                let mut nbrs: Vec<(f64, usize)> = Vec::new();
                for nj in 0..candidates.len() {
                    if seen_local[nj] { continue; }
                    let sj = candidates[nj];
                    let fp_b = &model.footprints[states[sj].fp_idx];
                    let dim_b = fp_b.courtyard_width.max(fp_b.courtyard_length);
                    if (dim_a - dim_b).abs() > 2.35 { continue; }
                    let d = (states[si].x - states[sj].x).hypot(states[si].y - states[sj].y);
                    if d > comm_radius { continue; }
                    // Do not chain two passives across an intervening active IC / large diode / connector body
                    let mx = 0.5 * (states[si].x + states[sj].x);
                    let my = 0.5 * (states[si].y + states[sj].y);
                    let blocked_by_ic = states.iter().enumerate().any(|(oi, ost)| {
                        if oi == si || oi == sj || ost.layer != layer_name { return false; }
                        let ofp = &model.footprints[ost.fp_idx];
                        if is_alignable_smd_passive(ofp, ost) { return false; }
                        let cb = courtyard_box_on_layer(ost.x, ost.y, ost.rot, &ost.layer, ofp);
                        mx >= cb.min_x && mx <= cb.max_x && my >= cb.min_y && my <= cb.max_y
                    });
                    if !blocked_by_ic {
                        nbrs.push((d, nj));
                    }
                }
                nbrs.sort_by(|a, b| a.0.total_cmp(&b.0));
                for (_, nj) in nbrs {
                    if cloud.len() >= 12 { break; }
                    if !seen_local[nj] {
                        seen_local[nj] = true;
                        queue.push(nj);
                    }
                }
            }
            if cloud.len() >= 2 {
                clouds.push(cloud);
            }
        }

        for cloud in clouds {
            let n = cloud.len();
            let cloud_set: std::collections::HashSet<usize> = cloud.iter().copied().collect();
            let cx = cloud.iter().map(|&i| states[i].x).sum::<f64>() / (n as f64);
            let cy = cloud.iter().map(|&i| states[i].y).sum::<f64>() / (n as f64);
            let min_x = cloud.iter().map(|&i| states[i].x).fold(f64::INFINITY, f64::min);
            let max_x = cloud.iter().map(|&i| states[i].x).fold(f64::NEG_INFINITY, f64::max);
            let min_y = cloud.iter().map(|&i| states[i].y).fold(f64::INFINITY, f64::min);
            let max_y = cloud.iter().map(|&i| states[i].y).fold(f64::NEG_INFINITY, f64::max);
            let span_x = (max_x - min_x).max(2.0);
            let span_y = (max_y - min_y).max(2.0);

            let orig_hpwl: f64 = cloud.iter().map(|&si| passive_hpwl(model, states, si, &states[si])).sum();

            // Candidate (rows, cols) grid shapes for count N (include +1 padded lattices so an obstacle
            // occupying one corner still leaves >= N crisp lattice slots!)
            let mut shapes: Vec<(usize, usize)> = match n {
                2 => vec![(1, 2), (2, 1)],
                3 => vec![(1, 3), (3, 1), (2, 2)],
                4 => vec![(2, 2), (1, 4), (4, 1), (2, 3), (3, 2)],
                5 => vec![(2, 3), (3, 2), (1, 5), (2, 4), (4, 2)],
                6 => vec![(2, 3), (3, 2), (2, 4), (4, 2), (3, 3)],
                7 | 8 => vec![(2, 4), (4, 2), (3, 3)],
                9 => vec![(3, 3), (2, 5), (5, 2)],
                10 => vec![(2, 5), (5, 2), (3, 4), (4, 3)],
                _ => vec![(3, 4), (4, 3), (2, 6), (6, 2)],
            };
            // Prefer shape matching cloud's natural aspect ratio first
            shapes.sort_by(|&(r1, c1), &(r2, c2)| {
                let ar = span_x / span_y;
                let e1 = ((c1 as f64 / r1 as f64) - ar).abs();
                let e2 = ((c2 as f64 / r2 as f64) - ar).abs();
                e1.total_cmp(&e2)
            });

            // Build non-cloud fixed obstacle slice by cloning states and moving cloud items off-board during slot search
            let mut trial_states = states.to_vec();
            for &si in &cloud {
                trial_states[si].x = -9999.0;
                trial_states[si].y = -9999.0;
            }

            let mut best_plan: Option<(f64, Vec<(usize, PlacedState)>)> = None;

            // Try both uniform orientations: horizontal (0/180) vs vertical (90/270)
            for &vertical_parts in &[false, true] {
                let mut max_w = 0.0_f64;
                let mut max_h = 0.0_f64;
                for &si in &cloud {
                    let fp = &model.footprints[states[si].fp_idx];
                    let test_rot = if vertical_parts {
                        if fp.courtyard_width >= fp.courtyard_length { 90.0 } else { 0.0 }
                    } else if fp.courtyard_width >= fp.courtyard_length {
                        0.0
                    } else {
                        90.0
                    };
                    let cb = courtyard_box_on_layer(0.0, 0.0, test_rot, layer_name, fp);
                    max_w = max_w.max(cb.width());
                    max_h = max_h.max(cb.height());
                }
                // Allocate explicit North-Pole label lane in Y and upright label width in X so component + label act as a single unit!
                let pitch_x = ((max_w.max(2.55) + cell_gap) / step).ceil() * step;
                let pitch_y = ((max_h + cell_gap.max(label_unit_row_pad)) / step).ceil() * step;

                for &(rows, cols) in &shapes {
                    if t_grid.elapsed() >= grid_budget { break; }
                    let grid_w = (cols.saturating_sub(1) as f64) * pitch_x;
                    let grid_h = (rows.saturating_sub(1) as f64) * pitch_y;

                    // Test fine + diagonal anchor offsets around cloud centroid so nearby ICs/diodes never block the grid
                    for &(ox, oy) in &[
                        (0.0, 0.0),
                        (-0.75, 0.0), (0.75, 0.0), (0.0, -0.75), (0.0, 0.75),
                        (-1.5, 0.0), (1.5, 0.0), (0.0, -1.5), (0.0, 1.5),
                        (-1.5, -1.5), (1.5, -1.5), (-1.5, 1.5), (1.5, 1.5),
                        (-3.0, 0.0), (3.0, 0.0), (0.0, -3.0), (0.0, 3.0),
                    ] {
                        let origin_x = snap(cx + ox - grid_w * 0.5, step);
                        let origin_y = snap(cy + oy - grid_h * 0.5, step);

                        let mut slots: Vec<(f64, f64)> = Vec::with_capacity(rows * cols);
                        for r in 0..rows {
                            for c in 0..cols {
                                slots.push((
                                    snap(origin_x + (c as f64) * pitch_x, step),
                                    snap(origin_y + (r as f64) * pitch_y, step),
                                ));
                            }
                        }

                        // Filter slots that are strictly legal against ALL non-cloud obstacles
                        let mut legal_slots: Vec<(f64, f64)> = Vec::new();
                        let probe_si = cloud[0];
                        let probe_fp = &model.footprints[states[probe_si].fp_idx];
                        let probe_rot = if vertical_parts {
                            if probe_fp.courtyard_width >= probe_fp.courtyard_length { 90.0 } else { 0.0 }
                        } else if probe_fp.courtyard_width >= probe_fp.courtyard_length {
                            0.0
                        } else {
                            90.0
                        };
                        for &(sx, sy) in &slots {
                            let mut probe = states[probe_si].clone();
                            probe.x = sx; probe.y = sy; probe.rot = probe_rot;
                            if is_state_legal(model, &probe, probe_si, &trial_states, bbox, margin, gap, keepouts) {
                                legal_slots.push((sx, sy));
                            }
                        }
                        let min_need = if n == 2 { 2 } else { n.min(3) };
                        if legal_slots.len() < min_need { continue; }

                        // Restore non-assigned members to original positions when partial sub-grid packing (k < n)
                        let mut used_slot = vec![false; legal_slots.len()];
                        let mut assigned: Vec<(usize, PlacedState)> = Vec::with_capacity(n);
                        let mut work = trial_states.clone();

                        // Order cloud members closest to grid centroid first so core cluster packs cleanly
                        let mut ordered_cloud = cloud.clone();
                        ordered_cloud.sort_by(|&a, &b| {
                            let da = (states[a].x - (cx + ox)).hypot(states[a].y - (cy + oy));
                            let db = (states[b].x - (cx + ox)).hypot(states[b].y - (cy + oy));
                            da.total_cmp(&db)
                        });

                        let mut unplaced_in_cloud = Vec::new();
                        for &si in &ordered_cloud {
                            let fp = &model.footprints[states[si].fp_idx];
                            let pol = is_polarized_2pin_fp(fp);
                            let rot_pair: &[f64] = if vertical_parts {
                                if fp.courtyard_width >= fp.courtyard_length {
                                    if pol { &[90.0, 270.0] } else { &[90.0] }
                                } else if pol {
                                    &[0.0, 180.0]
                                } else {
                                    &[0.0]
                                }
                            } else if fp.courtyard_width >= fp.courtyard_length {
                                if pol { &[0.0, 180.0] } else { &[0.0] }
                            } else if pol {
                                &[90.0, 270.0]
                            } else {
                                &[90.0]
                            };
                            let mut best_slot: Option<(f64, usize, PlacedState)> = None;
                            for (sidx, &(sx, sy)) in legal_slots.iter().enumerate() {
                                if used_slot[sidx] { continue; }
                                for &r in rot_pair {
                                    let mut cand = states[si].clone();
                                    cand.x = sx;
                                    cand.y = sy;
                                    cand.rot = normalize_cardinal(r);
                                    if !is_state_legal(model, &cand, si, &work, bbox, margin, gap, keepouts) {
                                        continue;
                                    }
                                    let h = passive_hpwl(model, states, si, &cand);
                                    let disp = (sx - states[si].x).hypot(sy - states[si].y);
                                    let rot_flip_pen = if (cand.rot - rot_pair[0]).abs() < 1.0 { 0.0 } else { 1.15 };
                                    let cost = h * 0.65 + disp * 0.45 + rot_flip_pen;
                                    if best_slot.as_ref().map_or(true, |(bc, _, _)| cost < *bc) {
                                        best_slot = Some((cost, sidx, cand));
                                    }
                                }
                            }
                            if let Some((_, sidx, win)) = best_slot {
                                used_slot[sidx] = true;
                                work[si] = win.clone();
                                assigned.push((si, win));
                            } else {
                                unplaced_in_cloud.push(si);
                            }
                        }

                        // Restore unassigned members to original spots; if a restored member overlaps the crisp new grid,
                        // rescue it to the nearest collision-free slot within 4.5mm instead of discarding the entire grid!
                        let mut rescued: Vec<(usize, PlacedState)> = Vec::new();
                        let mut rescue_ok = true;
                        for &si in &unplaced_in_cloud {
                            work[si] = states[si].clone();
                            if !is_state_legal(model, &work[si], si, &work, bbox, margin, gap, keepouts) {
                                let others: Vec<PlacedState> = work
                                    .iter()
                                    .enumerate()
                                    .filter(|(k, _)| *k != si)
                                    .map(|(_, s)| s.clone())
                                    .collect();
                                let fp = &model.footprints[states[si].fp_idx];
                                if let Some((rx, ry)) = find_free_slot(
                                    model, fp, states[si].x, states[si].y, states[si].rot,
                                    &states[si].layer, states[si].has_tht, &others, bbox, margin, gap, step, keepouts,
                                ) {
                                    if (rx - states[si].x).hypot(ry - states[si].y) <= 4.5 {
                                        let mut r_st = states[si].clone();
                                        r_st.x = rx;
                                        r_st.y = ry;
                                        work[si] = r_st.clone();
                                        rescued.push((si, r_st));
                                    } else {
                                        rescue_ok = false;
                                        break;
                                    }
                                } else {
                                    rescue_ok = false;
                                    break;
                                }
                            }
                        }
                        if !rescue_ok || assigned.len() < min_need { continue; }

                        let mut legal_all = true;
                        for &si in &cloud {
                            if !is_state_legal(model, &work[si], si, &work, bbox, margin, gap, keepouts) {
                                legal_all = false;
                                break;
                            }
                        }
                        if !legal_all { continue; }

                        let sub_orig_hpwl: f64 = assigned.iter().map(|(si, _)| passive_hpwl(model, states, *si, &states[*si])).sum();
                        let new_hpwl: f64 = assigned.iter().map(|(si, st_new)| passive_hpwl(model, &work, *si, st_new)).sum();
                        if new_hpwl > sub_orig_hpwl * 1.85 + (assigned.len() as f64) * 5.0 {
                            continue;
                        }
                        let disp_sum: f64 = assigned.iter().map(|(si, st_new)| (st_new.x - states[*si].x).hypot(st_new.y - states[*si].y)).sum();
                        let missing_pen = (n - assigned.len()) as f64 * 8.5;
                        let linear_pen = if n >= 4 && (rows < 2 || cols < 2) { 1.4 } else { 0.0 };
                        // Prefer horizontal North-Pole passive grids (uniform 0 deg with crisp top label lane)
                        let orient_pen = if vertical_parts { 24.0 } else { 0.0 };
                        let total_score = new_hpwl * 0.72 + disp_sum * 0.25 + missing_pen + linear_pen + orient_pen + (rows * cols).saturating_sub(assigned.len()) as f64 * 0.6;
                        if best_plan.as_ref().map_or(true, |(bs, _)| total_score < *bs) {
                            let mut full_plan = assigned;
                            full_plan.extend(rescued);
                            best_plan = Some((total_score, full_plan));
                        }
                    }
                }
            }

            if let Some((_, plan)) = best_plan {
                let _ = cloud_set;
                for (si, win) in plan {
                    states[si] = win;
                    visited[si] = true;
                    total_gridded += 1;
                }
            }
        }
    }
    total_gridded
}


/// Reunites unlocked repeating `UserButton` components (SW1, SW2, SW3...) onto ONE shared
/// perimeter edge with uniform orientation and symmetrical pitch whenever initial placement
/// or compaction split them across different edges.
#[allow(clippy::too_many_arguments)]
fn co_locate_button_bank(
    model: &PcbSemanticModel,
    states: &mut [PlacedState],
    bbox: &BoundingBox2D,
    margin: f64,
    grid: f64,
    gap: f64,
    keepouts: &[BoundingBox2D],
    density: PlacementDensityMode,
) -> usize {
    let step = grid.clamp(0.25, 0.5);
    // Engine-placed buttons carry `edge_locked = true`; only respect explicit user `locked` so split button banks reunite!
    let mut btns: Vec<usize> = (0..states.len())
        .filter(|&i| states[i].cluster == FunctionalCluster::UserButton && !states[i].locked)
        .collect();
    if btns.len() < 2 { return 0; }
    btns.sort_by(|&a, &b| model.footprints[states[a].fp_idx].reference.cmp(&model.footprints[states[b].fp_idx].reference));

    let edge_of = |si: usize| -> &'static str {
        let c = rotated_courtyard_center(states[si].x, states[si].y, states[si].rot, &model.footprints[states[si].fp_idx]);
        let (dt, db, dl, dr) = ((c.y - bbox.min_y).abs(), (bbox.max_y - c.y).abs(), (c.x - bbox.min_x).abs(), (bbox.max_x - c.x).abs());
        let m = dt.min(db).min(dl).min(dr);
        if (m - db).abs() < 0.05 { "bottom" }
        else if (m - dr).abs() < 0.05 { "right" }
        else if (m - dl).abs() < 0.05 { "left" }
        else { "top" }
    };

    let btn_gap = match density {
        PlacementDensityMode::Compact => (gap + 1.0).max(1.5),
        PlacementDensityMode::Balanced => (gap + 1.6).max(2.2),
        PlacementDensityMode::Relaxed => (gap + 2.4).max(3.0),
    };
    let on_edge_rail = |si: usize, edge: &str| -> bool {
        let fp = &model.footprints[states[si].fp_idx];
        let cb = courtyard_box_on_layer(states[si].x, states[si].y, states[si].rot, &states[si].layer, fp);
        let wall_d = match edge {
            "bottom" => (bbox.max_y - cb.max_y).abs(),
            "top" => (cb.min_y - bbox.min_y).abs(),
            "right" => (bbox.max_x - cb.max_x).abs(),
            _ => (cb.min_x - bbox.min_x).abs(),
        };
        wall_d <= margin + 3.0
    };
    let first_edge = edge_of(btns[0]);
    let mut all_same_edge = btns.iter().all(|&i| edge_of(i) == first_edge && on_edge_rail(i, first_edge));
    if all_same_edge {
        let horizontal = first_edge == "bottom" || first_edge == "top";
        let mut coords_g: Vec<(f64, usize)> = btns.iter().map(|&i| (if horizontal { states[i].x } else { states[i].y }, i)).collect();
        coords_g.sort_by(|a, b| a.0.total_cmp(&b.0));
        for w in coords_g.windows(2) {
            let ca = courtyard_box_on_layer(states[w[0].1].x, states[w[0].1].y, states[w[0].1].rot, &states[w[0].1].layer, &model.footprints[states[w[0].1].fp_idx]);
            let cb = courtyard_box_on_layer(states[w[1].1].x, states[w[1].1].y, states[w[1].1].rot, &states[w[1].1].layer, &model.footprints[states[w[1].1].fp_idx]);
            let g = if horizontal { cb.min_x - ca.max_x } else { cb.min_y - ca.max_y };
            if g > btn_gap * 3.0 + 1.5 {
                all_same_edge = false;
                break;
            }
        }
    }
    if all_same_edge {
        // Already contiguously seated on the same edge rail — order strictly sequentially (SW1, SW2, ...) along ascending slots!
        let horizontal = first_edge == "bottom" || first_edge == "top";
        let anchor_rot = states[btns[0]].rot;
        let rail = if horizontal {
            snap(btns.iter().map(|&i| states[i].y).sum::<f64>() / (btns.len() as f64), step)
        } else {
            snap(btns.iter().map(|&i| states[i].x).sum::<f64>() / (btns.len() as f64), step)
        };
        let mut raw_coords: Vec<f64> = btns.iter().map(|&i| if horizontal { states[i].x } else { states[i].y }).collect();
        raw_coords.sort_by(|a, b| a.total_cmp(b));
        let fp_b0 = &model.footprints[states[btns[0]].fp_idx];
        let cb_b0 = courtyard_box_on_layer(0.0, 0.0, anchor_rot, &states[btns[0]].layer, fp_b0);
        let btn_span = if horizontal { cb_b0.width() } else { cb_b0.height() };
        let eq_pitch = snap(btn_span + btn_gap, step);
        let mid = raw_coords.iter().sum::<f64>() / (raw_coords.len() as f64);
        let total_w = eq_pitch * ((btns.len().saturating_sub(1)) as f64);
        let eq_start = snap(mid - total_w * 0.5, step);
        let eq_coords: Vec<f64> = (0..btns.len()).map(|k| snap(eq_start + (k as f64) * eq_pitch, step)).collect();
        for slot_coords in [eq_coords, raw_coords] {
        let mut work = states.to_vec();
        for &si in &btns { work[si].x = -9999.0; work[si].y = -9999.0; }
        let mut ok = true;
        for (k, &si) in btns.iter().enumerate() {
            let mut cand = states[si].clone();
            if horizontal { cand.x = snap(slot_coords[k], step); cand.y = rail; }
            else { cand.x = rail; cand.y = snap(slot_coords[k], step); }
            if !cand.rot_locked { cand.rot = anchor_rot; }
            if !is_state_legal(model, &cand, si, &work, bbox, margin, gap, keepouts) {
                ok = false; break;
            }
            work[si] = cand;
        }
        if ok {
            states.clone_from_slice(&work);
            return btns.len();
        }
        }
        return 0;
    }

    // Buttons were split across different edges! Test seating ALL buttons together on each edge.
    let btn_gap = match density {
        PlacementDensityMode::Compact => (gap + 1.4).max(1.8),
        PlacementDensityMode::Balanced => (gap + 2.0).max(2.6),
        PlacementDensityMode::Relaxed => (gap + 3.0).max(3.8),
    };
    let mut trial_base = states.to_vec();
    for &si in &btns {
        trial_base[si].x = -9999.0;
        trial_base[si].y = -9999.0;
    }

    let mut best_bank: Option<(f64, Vec<(usize, PlacedState)>)> = None;
    for allow_displace_passives in [false, true] {
        if allow_displace_passives && best_bank.is_some() {
            break;
        }
        for &(edge, pref_pen) in &[("bottom", 0.0_f64), ("right", 1.2_f64), ("left", 2.0_f64), ("top", 6.0_f64)] {
            let horizontal = edge == "bottom" || edge == "top";
            let rot_choices: [f64; 4] = if horizontal {
                [0.0, 180.0, 90.0, 270.0]
            } else {
                [270.0, 90.0, 0.0, 180.0]
            };
            for (ri, &rot) in rot_choices.iter().enumerate() {
                let mut spans = Vec::with_capacity(btns.len());
                let mut max_depth = 0.0_f64;
                for &si in &btns {
                    let cb = courtyard_box_on_layer(0.0, 0.0, rot, &states[si].layer, &model.footprints[states[si].fp_idx]);
                    spans.push(if horizontal { cb.width() } else { cb.height() });
                    max_depth = max_depth.max(if horizontal { cb.height() } else { cb.width() });
                }
                let total_span = spans.iter().sum::<f64>() + btn_gap * ((btns.len() - 1) as f64);
                let (a_min, a_max) = if horizontal {
                    (bbox.min_x + margin + 4.5, bbox.max_x - margin - 4.5)
                } else {
                    (bbox.min_y + margin + 4.5, bbox.max_y - margin - 4.5)
                };
                if a_max - a_min < total_span { continue; }

                for &extra_inset in &[0.0_f64, 0.35_f64, 0.85_f64, 1.35_f64] {
                    let inset = margin.max(0.85) + max_depth * 0.5 + extra_inset;
                    let rail = match edge {
                        "bottom" => snap(bbox.max_y - inset, step),
                        "top" => snap(bbox.min_y + inset, step),
                        "left" => snap(bbox.min_x + inset, step),
                        _ => snap(bbox.max_x - inset, step),
                    };
                    let steps = (((a_max - a_min - total_span) / 0.75).ceil() as usize).clamp(5, 28);
                    for k in 0..=steps {
                        let start = a_min + (a_max - a_min - total_span) * (k as f64 / steps as f64);
                        let mut work = trial_base.clone();
                        let mut placed = Vec::with_capacity(btns.len());
                        let mut displaced_passives: Vec<usize> = Vec::new();
                        let mut cursor = start;
                        let mut ok = true;
                        for (bi, &si) in btns.iter().enumerate() {
                            let pos_along = snap(cursor + spans[bi] * 0.5, step);
                            cursor += spans[bi] + btn_gap;
                            let mut cand = states[si].clone();
                            if horizontal { cand.x = pos_along; cand.y = rail; } else { cand.x = rail; cand.y = pos_along; }
                            cand.rot = rot;
                            if is_state_legal(model, &cand, si, &work, bbox, margin, gap, keepouts) {
                                work[si] = cand.clone();
                                placed.push((si, cand));
                            } else if allow_displace_passives {
                                let cand_cb = courtyard_box_on_layer(cand.x, cand.y, cand.rot, &cand.layer, &model.footprints[cand.fp_idx]);
                                let mut blockers = Vec::new();
                                let mut hard_blocked = false;
                                for (oi, ost) in work.iter().enumerate() {
                                    if oi == si || ost.x < -5000.0 || ost.layer != cand.layer { continue; }
                                    let ocb = courtyard_box_on_layer(ost.x, ost.y, ost.rot, &ost.layer, &model.footprints[ost.fp_idx]);
                                    let sep_x = (cand_cb.min_x - ocb.max_x).max(ocb.min_x - cand_cb.max_x);
                                    let sep_y = (cand_cb.min_y - ocb.max_y).max(ocb.min_y - cand_cb.max_y);
                                    if sep_x < gap - 0.02 && sep_y < gap - 0.02 {
                                        if !ost.locked
                                            && !ost.edge_locked
                                            && matches!(ost.cluster, FunctionalCluster::GeneralPassive | FunctionalCluster::DecouplingBypass | FunctionalCluster::IndicatorLed)
                                        {
                                            blockers.push(oi);
                                        } else {
                                            hard_blocked = true;
                                            break;
                                        }
                                    }
                                }
                                if hard_blocked || blockers.is_empty() || displaced_passives.len() + blockers.len() > 14 {
                                    ok = false;
                                    break;
                                }
                                for &bi_blk in &blockers {
                                    work[bi_blk].x = -9999.0;
                                    work[bi_blk].y = -9999.0;
                                    displaced_passives.push(bi_blk);
                                }
                                if is_state_legal(model, &cand, si, &work, bbox, margin, gap, keepouts) {
                                    work[si] = cand.clone();
                                    placed.push((si, cand));
                                } else {
                                    ok = false;
                                    break;
                                }
                            } else {
                                ok = false;
                                break;
                            }
                        }
                        if !ok { continue; }
                        for &pi_blk in &displaced_passives {
                            let orig = &states[pi_blk];
                            let pfp = &model.footprints[orig.fp_idx];
                            let others: Vec<PlacedState> = work.iter().enumerate().filter(|(k2, _)| *k2 != pi_blk).map(|(_, s)| s.clone()).collect();
                            if let Some((nx, ny)) = find_free_slot(
                                model, pfp, orig.x, orig.y, orig.rot, &orig.layer, orig.has_tht, &others, bbox, margin, gap, step, keepouts,
                            ) {
                                let mut nst = orig.clone();
                                nst.x = nx;
                                nst.y = ny;
                                work[pi_blk] = nst.clone();
                                placed.push((pi_blk, nst));
                            } else {
                                ok = false;
                                break;
                            }
                        }
                        if !ok { continue; }
                        let hpwl: f64 = placed.iter().map(|(si, st_new)| passive_hpwl(model, &work, *si, st_new)).sum();
                        let center_bias = ((start + total_span * 0.5) - (a_min + a_max) * 0.5).abs() * 0.12;
                        let disp_pen = (displaced_passives.len() as f64) * 3.5;
                        let score = hpwl * 0.25 + center_bias + pref_pen + ((ri / 2) as f64) * 0.6 + extra_inset * 0.5 + disp_pen;
                        if best_bank.as_ref().map_or(true, |(bs, _)| score < *bs) {
                            best_bank = Some((score, placed));
                        }
                    }
                }
            }
        }
    }

    if let Some((_, win)) = best_bank {
        let count = win.len();
        for (si, st_new) in win {
            states[si] = st_new;
        }
        count
    } else {
        0
    }
}

/// Reunites split or loosely scattered perimeter I/O connector families (PinHeaders/Jumpers,
/// TerminalBlocks) onto ONE shared perimeter edge in a crisp, evenly pitched bank —
/// I/O grouping priority strictly precedes individual component proximity.
#[allow(clippy::too_many_arguments)]
fn co_locate_io_connector_banks(
    model: &PcbSemanticModel,
    states: &mut [PlacedState],
    bbox: &BoundingBox2D,
    margin: f64,
    grid: f64,
    gap: f64,
    keepouts: &[BoundingBox2D],
    density: PlacementDensityMode,
) -> usize {
    let step = grid.clamp(0.25, 0.5);
    let io_fam = |fp: &FootprintSemantic, st: &PlacedState| -> Option<&'static str> {
        if st.locked || st.cluster != FunctionalCluster::EdgeConnector {
            return None;
        }
        let u = format!("{} {}", fp.library_link, fp.value).to_ascii_uppercase();
        if u.contains("PINHEADER") || u.contains("PINSOCKET") || u.contains("SOCKETSTRIP")
            || u.contains("JUMPER") || u.contains("CONN_01X") || u.contains("CONN_02X")
            || u.contains("HEADER")
        {
            Some("PIN_HEADER")
        } else if u.contains("TERMINALBLOCK") || u.contains("PHOENIX") || u.contains("SCREW")
            || u.contains("TERMINAL")
        {
            Some("TERMINAL_BLOCK")
        } else {
            None
        }
    };

    let mut groups: HashMap<&'static str, Vec<usize>> = HashMap::new();
    for (si, st) in states.iter().enumerate() {
        if let Some(k) = io_fam(&model.footprints[st.fp_idx], st) {
            groups.entry(k).or_default().push(si);
        }
    }

    let edge_of = |st: &PlacedState, fp: &FootprintSemantic| -> &'static str {
        let c = rotated_courtyard_center(st.x, st.y, st.rot, fp);
        let (dt, db, dl, dr) = (
            (c.y - bbox.min_y).abs(),
            (bbox.max_y - c.y).abs(),
            (c.x - bbox.min_x).abs(),
            (bbox.max_x - c.x).abs(),
        );
        let m = dt.min(db).min(dl).min(dr);
        if (m - db).abs() < 0.05 { "bottom" }
        else if (m - dr).abs() < 0.05 { "right" }
        else if (m - dl).abs() < 0.05 { "left" }
        else { "top" }
    };

    let mut total_moved = 0usize;
    let bank_gap = match density {
        PlacementDensityMode::Compact => (gap + 1.0).max(1.5),
        PlacementDensityMode::Balanced => (gap + 1.5).max(2.0),
        PlacementDensityMode::Relaxed => (gap + 2.2).max(2.8),
    };

    for (_fam, mut members) in groups {
        if members.len() < 2 { continue; }
        members.sort_by(|&a, &b| {
            let ra = &model.footprints[states[a].fp_idx].reference;
            let rb = &model.footprints[states[b].fp_idx].reference;
            let na: u32 = ra.chars().filter(|c| c.is_ascii_digit()).collect::<String>().parse().unwrap_or(0);
            let nb: u32 = rb.chars().filter(|c| c.is_ascii_digit()).collect::<String>().parse().unwrap_or(0);
            na.cmp(&nb).then_with(|| ra.cmp(rb))
        });

        let io_on_rail = |st: &PlacedState, fp: &FootprintSemantic, edge: &str| -> bool {
            let cb = courtyard_box_on_layer(st.x, st.y, st.rot, &st.layer, fp);
            let wall_d = match edge {
                "bottom" => (bbox.max_y - cb.max_y).abs(),
                "top" => (cb.min_y - bbox.min_y).abs(),
                "right" => (bbox.max_x - cb.max_x).abs(),
                _ => (cb.min_x - bbox.min_x).abs(),
            };
            wall_d <= margin + 3.0
        };
        let first_edge = edge_of(&states[members[0]], &model.footprints[states[members[0]].fp_idx]);
        let all_same_edge = members
            .iter()
            .all(|&si| {
                let fp = &model.footprints[states[si].fp_idx];
                edge_of(&states[si], fp) == first_edge && io_on_rail(&states[si], fp, first_edge)
            });
        if all_same_edge {
            let horiz = first_edge == "bottom" || first_edge == "top";
            let mut coords: Vec<(f64, usize)> = members
                .iter()
                .map(|&si| (if horiz { states[si].x } else { states[si].y }, si))
                .collect();
            coords.sort_by(|a, b| a.0.total_cmp(&b.0));
            let mut max_gap = 0.0_f64;
            for w in coords.windows(2) {
                let fp_a = &model.footprints[states[w[0].1].fp_idx];
                let fp_b = &model.footprints[states[w[1].1].fp_idx];
                let ca = courtyard_box_on_layer(states[w[0].1].x, states[w[0].1].y, states[w[0].1].rot, &states[w[0].1].layer, fp_a);
                let cb = courtyard_box_on_layer(states[w[1].1].x, states[w[1].1].y, states[w[1].1].rot, &states[w[1].1].layer, fp_b);
                let g = if horiz { cb.min_x - ca.max_x } else { cb.min_y - ca.max_y };
                if g > max_gap { max_gap = g; }
            }
            if max_gap <= 6.5 {
                continue;
            }
        }

        let mut edge_counts: HashMap<&'static str, usize> = HashMap::new();
        for &si in &members {
            *edge_counts.entry(edge_of(&states[si], &model.footprints[states[si].fp_idx])).or_insert(0) += 1;
        }
        let mut edge_order = vec!["bottom", "right", "left", "top"];
        edge_order.sort_by(|a, b| edge_counts.get(b).unwrap_or(&0).cmp(edge_counts.get(a).unwrap_or(&0)));

        let mut base = states.to_vec();
        for &si in &members {
            base[si].x = -9999.0;
            base[si].y = -9999.0;
        }

        'edge_loop: for allow_displace in [false, true] {
            for &edge in &edge_order {
                let horiz = edge == "bottom" || edge == "top";
                let rots: Vec<f64> = members
                    .iter()
                    .map(|&si| {
                        let st = &states[si];
                        if st.rot_locked {
                            st.rot
                        } else {
                            normalize_cardinal(best_edge_parallel_rotation(edge, &model.footprints[st.fp_idx]))
                        }
                    })
                    .collect();
                let spans: Vec<f64> = members
                    .iter()
                    .enumerate()
                    .map(|(k, &si)| {
                        let fp = &model.footprints[states[si].fp_idx];
                        let cb = courtyard_box_on_layer(0.0, 0.0, rots[k], &states[si].layer, fp);
                        if horiz { cb.width() } else { cb.height() }
                    })
                    .collect();
                let total_span: f64 = spans.iter().sum::<f64>() + bank_gap * ((members.len().saturating_sub(1)) as f64);
                let axis_min = if horiz { bbox.min_x + margin } else { bbox.min_y + margin };
                let axis_max = if horiz { bbox.max_x - margin } else { bbox.max_y - margin };
                if total_span > (axis_max - axis_min) {
                    continue;
                }

                let mut cur = axis_min;
                while cur + total_span <= axis_max + 0.05 {
                    let mut work = base.clone();
                    let mut displaced_passives: Vec<usize> = Vec::new();
                    let mut offset = cur;
                    let mut ok = true;
                    for (k, &si) in members.iter().enumerate() {
                        let fp = &model.footprints[states[si].fp_idx];
                        let mut cand = states[si].clone();
                        cand.rot = rots[k];
                        let cb0 = courtyard_box_on_layer(0.0, 0.0, cand.rot, &cand.layer, fp);
                        let along_pos = offset + spans[k] * 0.5 - 0.5 * (if horiz { cb0.min_x + cb0.max_x } else { cb0.min_y + cb0.max_y });
                        let flush_cross = compute_flush_edge_axis_coord(
                            edge, bbox, cand.rot, &cand.layer, fp, cand.cluster, margin,
                        );
                        let fallback_cross = match edge {
                            "bottom" => bbox.max_y - margin - cb0.max_y,
                            "top" => bbox.min_y + margin - cb0.min_y,
                            "right" => bbox.max_x - margin - cb0.max_x,
                            _ => bbox.min_x + margin - cb0.min_x,
                        };
                        let cross_pos = if flush_cross.is_finite() { flush_cross } else { fallback_cross };
                        if horiz {
                            cand.x = snap(along_pos, step);
                            cand.y = snap(cross_pos, step);
                        } else {
                            cand.x = snap(cross_pos, step);
                            cand.y = snap(along_pos, step);
                        }
                        if is_state_legal(model, &cand, si, &work, bbox, margin, gap, keepouts) {
                            cand.reason = "Grouped tightly in cohesive perimeter I/O connector bank.".into();
                            work[si] = cand;
                        } else if allow_displace {
                            let cand_cb = courtyard_box_on_layer(cand.x, cand.y, cand.rot, &cand.layer, fp);
                            let mut blockers = Vec::new();
                            let mut hard_blocked = false;
                            for (oi, ost) in work.iter().enumerate() {
                                if oi == si || ost.x < -5000.0 || (ost.layer != cand.layer && !ost.has_tht && !cand.has_tht) {
                                    continue;
                                }
                                let ocb = courtyard_box_on_layer(ost.x, ost.y, ost.rot, &ost.layer, &model.footprints[ost.fp_idx]);
                                let sep_x = (cand_cb.min_x - ocb.max_x).max(ocb.min_x - cand_cb.max_x);
                                let sep_y = (cand_cb.min_y - ocb.max_y).max(ocb.min_y - cand_cb.max_y);
                                if sep_x < gap - 0.02 && sep_y < gap - 0.02 {
                                    if !ost.locked
                                        && !ost.edge_locked
                                        && matches!(ost.cluster, FunctionalCluster::GeneralPassive | FunctionalCluster::DecouplingBypass | FunctionalCluster::IndicatorLed)
                                    {
                                        blockers.push(oi);
                                    } else {
                                        hard_blocked = true;
                                        break;
                                    }
                                }
                            }
                            if hard_blocked || blockers.is_empty() || displaced_passives.len() + blockers.len() > 12 {
                                ok = false;
                                break;
                            }
                            for &bi_blk in &blockers {
                                work[bi_blk].x = -9999.0;
                                work[bi_blk].y = -9999.0;
                                displaced_passives.push(bi_blk);
                            }
                            if is_state_legal(model, &cand, si, &work, bbox, margin, gap, keepouts) {
                                cand.reason = "Grouped tightly in cohesive perimeter I/O connector bank.".into();
                                work[si] = cand;
                            } else {
                                ok = false;
                                break;
                            }
                        } else {
                            ok = false;
                            break;
                        }
                        offset += spans[k] + bank_gap;
                    }
                    if ok && !displaced_passives.is_empty() {
                        for &pi_blk in &displaced_passives {
                            let orig = &states[pi_blk];
                            let pfp = &model.footprints[orig.fp_idx];
                            let others: Vec<PlacedState> = work.iter().enumerate().filter(|(k2, _)| *k2 != pi_blk).map(|(_, s)| s.clone()).collect();
                            if let Some((nx, ny)) = find_free_slot(
                                model, pfp, orig.x, orig.y, orig.rot, &orig.layer, orig.has_tht, &others, bbox, margin, gap, step, keepouts,
                            ) {
                                let mut nst = orig.clone();
                                nst.x = nx;
                                nst.y = ny;
                                work[pi_blk] = nst;
                            } else {
                                ok = false;
                                break;
                            }
                        }
                    }
                    if ok {
                        states.clone_from_slice(&work);
                        total_moved += members.len() + displaced_passives.len();
                        break 'edge_loop;
                    }
                    cur += 1.0;
                }
            }
        }
    }
    total_moved
}

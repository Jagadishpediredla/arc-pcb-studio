//! Priority-Based Dual-Side Allocation Engine (Top-Side Priority 1..10 & Scenarios A–D).
//!
//! Top (`F.Cu`) is always the primary functional side:
//! - Priority 1–5 (connectors, buttons, switches, displays, MCU/FPGA, power ICs, RF/crystals,
//!   analog front-ends, and Scenario A coupled large IC pairs) stay strictly on Top (`F.Cu`).
//! - Priority 6 (decoupling caps) stay Top near parent IC pins unless Compact + Dual-Side top is saturated.
//! - Priority 8–10 (low-profile non-critical SMD passives/support) move to `B.Cu` ONLY when
//!   dual-side mode is enabled AND doing so measurably improves congestion, wirelength, or area.

use crate::pcb::geometry::BoundingBox2D;
use crate::pcb::model::{FootprintSemantic, PcbSemanticModel};
use crate::pcb::placement_legalizer::{find_free_slot, is_state_legal, PlacedState};
use crate::pcb::placement_profile::{
    score_candidate_with_profile, PlacementBehaviorProfile, PlacementDensityMode,
};
use crate::pcb::placement_rudy::is_power_or_gnd_net;
use crate::pcb::placement_rules::{
    courtyard_box, is_low_profile_smd_passive, is_perimeter_component, snap, FunctionalCluster,
};
use crate::pcb::placement_topology::PlacementTopology;
use std::collections::{HashMap, HashSet};

/// 10-level Top-Side Priority (1 = strictly locked Top / edge; 9-10 = eligible for Bottom when beneficial).
pub fn classify_top_side_priority(
    fp: &FootprintSemantic,
    cluster: FunctionalCluster,
    has_tht: bool,
    is_coupled_large_ic: bool,
) -> u8 {
    let lib = fp.library_link.to_ascii_uppercase();
    let val = fp.value.to_ascii_uppercase();
    let r = fp.reference.trim().to_ascii_uppercase();
    let is_user_or_mech_interface = has_tht
        || is_perimeter_component(cluster)
        || lib.contains("USB")
        || lib.contains("BARREL")
        || lib.contains("JST")
        || lib.contains("TERMINAL")
        || lib.contains("PINHEADER")
        || lib.contains("FPC")
        || lib.contains("SD_CARD")
        || lib.contains("MICROSD")
        || lib.contains("DISPLAY")
        || lib.contains("OLED")
        || lib.contains("LCD")
        || val.contains("SWITCH")
        || val.contains("BUTTON")
        || r.starts_with("TP")
        || r.starts_with("SW")
        || r.starts_with("BTN");

    if is_user_or_mech_interface { return 1; }
    if cluster == FunctionalCluster::CoreDigitalMcu || is_coupled_large_ic { return 2; }
    if cluster == FunctionalCluster::PowerRegulation { return 3; }
    if matches!(cluster, FunctionalCluster::RfWirelessModule | FunctionalCluster::ClockCrystal) { return 4; }
    if cluster == FunctionalCluster::AnalogSensorRf { return 5; }
    if cluster == FunctionalCluster::DecouplingBypass { return 6; }
    if matches!(cluster, FunctionalCluster::EsdProtection | FunctionalCluster::IndicatorLed) { return 7; }
    if is_low_profile_smd_passive(fp) && (fp.body_height <= 2.2 || fp.body_height <= 0.01) {
        return if r.starts_with('R') || r.starts_with('C') || r.starts_with("FB") { 9 } else { 8 };
    }
    8
}

/// Scenario A: Identifies pairs of major ICs directly connected by >= 2 non-power signal nets
/// so tightly coupled IC circuits are never split across opposite sides of the board.
pub fn find_coupled_large_ics(model: &PcbSemanticModel, states: &[PlacedState]) -> HashSet<usize> {
    let is_large_ic = |st: &PlacedState| {
        let fp = &model.footprints[st.fp_idx];
        matches!(
            st.cluster,
            FunctionalCluster::CoreDigitalMcu
                | FunctionalCluster::PowerRegulation
                | FunctionalCluster::RfWirelessModule
                | FunctionalCluster::AnalogSensorRf
        ) || fp.pads.len() >= 8
    };

    let mut net_to_ics: HashMap<u32, Vec<usize>> = HashMap::new();
    for (si, st) in states.iter().enumerate() {
        if !is_large_ic(st) { continue; }
        let fp = &model.footprints[st.fp_idx];
        let mut seen = HashSet::new();
        for pad in &fp.pads {
            if pad.net_id == 0 || !seen.insert(pad.net_id) { continue; }
            if is_power_or_gnd_net(model, pad.net_id, &pad.net_name) { continue; }
            net_to_ics.entry(pad.net_id).or_default().push(si);
        }
    }

    let mut pair_counts: HashMap<(usize, usize), usize> = HashMap::new();
    for ics in net_to_ics.values() {
        for i in 0..ics.len() {
            for j in (i + 1)..ics.len() {
                let key = (ics[i].min(ics[j]), ics[i].max(ics[j]));
                *pair_counts.entry(key).or_insert(0) += 1;
            }
        }
    }

    let mut coupled = HashSet::new();
    for ((a, b), cnt) in pair_counts {
        if cnt >= 2 {
            coupled.insert(a);
            coupled.insert(b);
        }
    }
    coupled
}

/// Returns true when an SMD IC/chip is low-profile and suitable to move onto `B.Cu`
/// together with its companion decoupling capacitors and resistors as an atomic functional set.
pub fn is_bottom_cluster_eligible_ic(
    fp: &FootprintSemantic,
    cluster: FunctionalCluster,
    has_tht: bool,
) -> bool {
    if has_tht || is_perimeter_component(cluster) {
        return false;
    }
    if matches!(
        cluster,
        FunctionalCluster::EdgeConnector
            | FunctionalCluster::RfWirelessModule
            | FunctionalCluster::UserButton
            | FunctionalCluster::IndicatorLed
            | FunctionalCluster::MechanicalLocked
            | FunctionalCluster::ClockCrystal
    ) {
        return false;
    }
    let prio = classify_top_side_priority(fp, cluster, has_tht, false);
    if prio == 1 {
        return false;
    }
    // Flat SMD ICs/drivers/regulators/FET packages with >= 6 pins and low body height (<= 2.6mm)
    let low_profile = fp.body_height <= 2.6 || fp.body_height <= 0.01;
    low_profile && fp.pads.len() >= 6
}

/// Collects all low-profile SMD passives/support parts belonging to `ic_si` (bound via
/// `topology.ic_bindings` or directly sharing a non-power signal net with `ic_si`) so the
/// entire IC + capacitor + resistor sub-circuit moves together onto `B.Cu`.
fn collect_ic_companion_passives(
    model: &PcbSemanticModel,
    topology: &PlacementTopology,
    states: &[PlacedState],
    fp_to_si: &HashMap<usize, usize>,
    ic_si: usize,
) -> Vec<usize> {
    let ic_fp_idx = states[ic_si].fp_idx;
    let mut members: HashSet<usize> = HashSet::new();

    for b in &topology.ic_bindings {
        if b.ic_idx == ic_fp_idx {
            if let Some(&psi) = fp_to_si.get(&b.passive_idx) {
                let pst = &states[psi];
                let pfp = &model.footprints[pst.fp_idx];
                if psi != ic_si
                    && pst.layer != "B.Cu"
                    && !pst.side_locked
                    && !pst.edge_locked
                    && !pst.has_tht
                    && pst.cluster != FunctionalCluster::IndicatorLed
                    && is_low_profile_smd_passive(pfp)
                {
                    members.insert(psi);
                }
            }
        }
    }

    let mut ic_sig_nets: HashSet<u32> = HashSet::new();
    for pad in &model.footprints[ic_fp_idx].pads {
        if pad.net_id > 0 && !is_power_or_gnd_net(model, pad.net_id, &pad.net_name) {
            ic_sig_nets.insert(pad.net_id);
        }
    }
    if !ic_sig_nets.is_empty() {
        for (psi, pst) in states.iter().enumerate() {
            if psi == ic_si || members.contains(&psi) { continue; }
            if pst.layer == "B.Cu" || pst.side_locked || pst.edge_locked || pst.has_tht { continue; }
            if pst.cluster == FunctionalCluster::IndicatorLed { continue; }
            let pfp = &model.footprints[pst.fp_idx];
            if !is_low_profile_smd_passive(pfp) { continue; }
            if let Some(&bi) = topology.binding_by_passive.get(&pst.fp_idx) {
                if topology.ic_bindings[bi].ic_idx != ic_fp_idx {
                    continue;
                }
            }
            if pfp.pads.iter().any(|p| p.net_id > 0 && ic_sig_nets.contains(&p.net_id)) {
                members.insert(psi);
            }
        }
    }

    let ic_x = states[ic_si].x;
    let ic_y = states[ic_si].y;
    let mut out: Vec<usize> = members.into_iter().collect();
    out.sort_by(|&a, &b| {
        let da = (states[a].x - ic_x).hypot(states[a].y - ic_y);
        let db = (states[b].x - ic_x).hypot(states[b].y - ic_y);
        da.total_cmp(&db).then_with(|| a.cmp(&b))
    });
    out
}

/// Whole-cluster + passive dual-side allocation for Top + Bottom (`double_sided`) mode:
/// - Phase A: Moves entire low-profile multi-pin IC sub-circuits (chip + its bound/connected
///   decoupling capacitors & resistors) atomically to `B.Cu` to balance area & shorten routes.
/// - Phase B: Offloads remaining unattached low-profile SMD passives only when top remains dense.
#[allow(clippy::too_many_arguments)]
pub(crate) fn allocate_dual_side_intelligently(
    model: &PcbSemanticModel,
    topology: &PlacementTopology,
    states: &mut [PlacedState],
    bbox: &BoundingBox2D,
    margin: f64,
    grid: f64,
    profile: &PlacementBehaviorProfile,
    allow_double_sided: bool,
    keepouts: &[BoundingBox2D],
) -> usize {
    if !allow_double_sided || states.len() < 4 {
        return 0;
    }
    let coupled_ics = find_coupled_large_ics(model, states);
    let state_area = |st: &PlacedState| -> f64 {
        let cb = courtyard_box(st.x, st.y, st.rot, &model.footprints[st.fp_idx]);
        cb.width() * cb.height()
    };
    let total_smd_area: f64 = states
        .iter()
        .filter(|s| !s.has_tht)
        .map(state_area)
        .sum::<f64>()
        .max(1.0);
    let mut bot_area: f64 = states
        .iter()
        .filter(|s| s.layer == "B.Cu")
        .map(state_area)
        .sum();
    let target_bot_ratio = match profile.density_mode {
        PlacementDensityMode::Compact => 0.48,
        PlacementDensityMode::Balanced => 0.42,
        PlacementDensityMode::Relaxed => 0.34,
    };
    let target_bot_area = total_smd_area * target_bot_ratio;

    let fp_to_si: HashMap<usize, usize> = states.iter().enumerate().map(|(si, st)| (st.fp_idx, si)).collect();
    let mut moved_to_bottom = 0usize;

    // Phase A: Atomic IC + companion capacitor/resistor cluster offload to B.Cu.
    let core_ic_si = topology.core_ic_idx.and_then(|fp_i| fp_to_si.get(&fp_i).copied());
    let mut ic_candidates: Vec<(bool, usize, f64, usize)> = Vec::new();
    for (si, st) in states.iter().enumerate() {
        if st.layer == "B.Cu" || st.side_locked || st.edge_locked || st.has_tht { continue; }
        let fp = &model.footprints[st.fp_idx];
        if !is_bottom_cluster_eligible_ic(fp, st.cluster, st.has_tht) { continue; }
        let is_primary_mcu = core_ic_si == Some(si) || st.cluster == FunctionalCluster::CoreDigitalMcu;
        ic_candidates.push((is_primary_mcu, fp.pads.len(), state_area(st), si));
    }
    // Prioritize high-pin-count, low-profile ICs (largest pad count & area first) so whole
    // IC + companion capacitor/resistor sub-circuits move together to B.Cu to shrink the board.
    ic_candidates.sort_by(|a, b| {
        b.1.cmp(&a.1)
            .then_with(|| b.2.total_cmp(&a.2))
            .then_with(|| a.0.cmp(&b.0))
            .then_with(|| a.3.cmp(&b.3))
    });

    for (is_primary_mcu, pad_cnt, ic_area, ic_si) in ic_candidates {
        if bot_area >= target_bot_area { break; }
        let ic_fp_chk = &model.footprints[states[ic_si].fp_idx];
        let is_flat_high_pin = (ic_fp_chk.body_height <= 1.8 || ic_fp_chk.body_height <= 0.01) && pad_cnt >= 20;
        if is_primary_mcu && !is_flat_high_pin && pad_cnt < 16 { continue; }

        let companions = collect_ic_companion_passives(model, topology, states, &fp_to_si, ic_si);
        let snap_states = states.to_vec();
        let ic_fp = &model.footprints[states[ic_si].fp_idx];
        let orig_ic_x = states[ic_si].x;
        let orig_ic_y = states[ic_si].y;
        let orig_ic_rot = states[ic_si].rot;

        let others_ic: Vec<PlacedState> = states
            .iter()
            .enumerate()
            .filter_map(|(k, s)| if k == ic_si { None } else { Some(s.clone()) })
            .collect();
        let mut ic_placed: Option<(f64, f64, f64)> = None;
        for &d_rot in &[0.0_f64, 90.0, 180.0, 270.0] {
            let try_rot = (orig_ic_rot + d_rot).rem_euclid(360.0);
            if let Some((bx, by)) = find_free_slot(
                model, ic_fp, orig_ic_x, orig_ic_y, try_rot, "B.Cu", false, &others_ic,
                bbox, margin, profile.target_gap_mm, grid, keepouts,
            ) {
                states[ic_si].x = bx;
                states[ic_si].y = by;
                states[ic_si].rot = try_rot;
                states[ic_si].layer = "B.Cu".to_string();
                if is_state_legal(model, &states[ic_si], ic_si, states, bbox, margin, profile.target_gap_mm, keepouts) {
                    ic_placed = Some((bx, by, try_rot));
                    break;
                }
            }
        }
        let Some((bx, by, _)) = ic_placed else {
            states.clone_from_slice(&snap_states);
            continue;
        };

        let shift_x = bx - orig_ic_x;
        let shift_y = by - orig_ic_y;
        let mut moved_cluster_area = ic_area;
        let mut moved_companions = 0usize;
        let mut all_companions_ok = true;
        for &psi in &companions {
            let pfp = &model.footprints[states[psi].fp_idx];
            let target_x = snap(states[psi].x + shift_x, grid);
            let target_y = snap(states[psi].y + shift_y, grid);
            let prot = states[psi].rot;
            let others_p: Vec<PlacedState> = states
                .iter()
                .enumerate()
                .filter_map(|(k, s)| if k == psi { None } else { Some(s.clone()) })
                .collect();
            let mut placed_p = false;
            for &d_rot in &[0.0_f64, 90.0, 180.0, 270.0] {
                let try_rot = (prot + d_rot).rem_euclid(360.0);
                if let Some((px, py)) = find_free_slot(
                    model, pfp, target_x, target_y, try_rot, "B.Cu", false, &others_p,
                    bbox, margin, profile.target_gap_mm, grid, keepouts,
                ) {
                    states[psi].x = px;
                    states[psi].y = py;
                    states[psi].rot = try_rot;
                    states[psi].layer = "B.Cu".to_string();
                    if is_state_legal(model, &states[psi], psi, states, bbox, margin, profile.target_gap_mm, keepouts) {
                        states[psi].reason = format!(
                            "Dual-side cluster moved to B.Cu with parent IC {}",
                            ic_fp.reference
                        );
                        moved_cluster_area += state_area(&states[psi]);
                        moved_companions += 1;
                        placed_p = true;
                        break;
                    }
                }
            }
            if !placed_p {
                all_companions_ok = false;
                break;
            }
        }

        if all_companions_ok {
            states[ic_si].reason = format!(
                "Dual-side ({}) low-profile {}p IC + {} companion parts moved to B.Cu",
                profile.density_mode.as_str(), pad_cnt, moved_companions
            );
            bot_area += moved_cluster_area;
            moved_to_bottom += 1 + moved_companions;
        } else {
            states.clone_from_slice(&snap_states);
        }
    }

    // Phase B: Balance any remaining unattached low-profile passives if B.Cu is still under budget
    let top_density: f64 = states
        .iter()
        .filter(|s| s.layer != "B.Cu")
        .map(state_area)
        .sum::<f64>()
        / (bbox.width() * bbox.height()).max(1.0);

    let mut candidates: Vec<(u8, usize)> = Vec::new();
    for (si, st) in states.iter().enumerate() {
        if st.layer == "B.Cu" || st.side_locked || st.edge_locked || st.has_tht { continue; }
        let fp = &model.footprints[st.fp_idx];
        if let Some(&bi) = topology.binding_by_passive.get(&st.fp_idx) {
            let ic_fp = topology.ic_bindings[bi].ic_idx;
            if let Some(&ic_si) = fp_to_si.get(&ic_fp) {
                if states[ic_si].layer != "B.Cu"
                    && !(profile.density_mode == PlacementDensityMode::Compact && top_density > 0.40)
                {
                    continue;
                }
            }
        }
        let prio = classify_top_side_priority(fp, st.cluster, st.has_tht, coupled_ics.contains(&si));
        let eligible = prio >= 8
            || (prio == 6 && profile.density_mode == PlacementDensityMode::Compact && top_density > 0.36);
        if eligible && is_low_profile_smd_passive(fp) {
            candidates.push((prio, si));
        }
    }
    candidates.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.cmp(&b.1)));

    let max_bottom = match profile.density_mode {
        PlacementDensityMode::Compact => (states.len() * 3 / 5).max(2),
        PlacementDensityMode::Balanced => (states.len() / 2).max(2),
        PlacementDensityMode::Relaxed => (states.len() / 3).max(1),
    };
    let mut cur_score = score_candidate_with_profile(model, states, bbox, profile);

    for (prio, si) in candidates {
        if moved_to_bottom >= max_bottom || bot_area >= target_bot_area { break; }
        let fp_idx = states[si].fp_idx;
        let fp = &model.footprints[fp_idx];
        let orig = states[si].clone();

        let (ax, ay) = if let Some(&bi) = topology.binding_by_passive.get(&fp_idx) {
            let ic_fp = topology.ic_bindings[bi].ic_idx;
            if let Some(&ic_si) = fp_to_si.get(&ic_fp) {
                (snap(states[ic_si].x, grid), snap(states[ic_si].y, grid))
            } else {
                (orig.x, orig.y)
            }
        } else {
            (orig.x, orig.y)
        };

        let others: Vec<PlacedState> = states
            .iter()
            .enumerate()
            .filter_map(|(k, s)| if k == si { None } else { Some(s.clone()) })
            .collect();

        let Some((bx, by)) = find_free_slot(
            model, fp, ax, ay, orig.rot, "B.Cu", false, &others,
            bbox, margin, profile.target_gap_mm, grid, keepouts,
        ) else { continue };

        states[si].x = bx;
        states[si].y = by;
        states[si].layer = "B.Cu".to_string();
        if !is_state_legal(model, &states[si], si, states, bbox, margin, profile.target_gap_mm, keepouts) {
            states[si] = orig;
            continue;
        }

        let next_score = score_candidate_with_profile(model, states, bbox, profile);
        let gain = (cur_score - next_score) / cur_score.abs().max(1.0);
        if gain >= profile.bottom_benefit_threshold {
            states[si].reason = format!(
                "Dual-side ({}, priority {}) moved to B.Cu (gain {:.1}%)",
                profile.density_mode.as_str(), prio, gain * 100.0
            );
            bot_area += state_area(&states[si]);
            cur_score = next_score;
            moved_to_bottom += 1;
        } else {
            states[si] = orig;
        }
    }
    moved_to_bottom
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::pcb::model::{FootprintSemantic, PadSemantic};
    use crate::pcb::placement_rules::PlacementSideMode;

    fn dummy_fp(ref_des: &str, lib: &str, val: &str, w: f64, h: f64, pads: Vec<PadSemantic>) -> FootprintSemantic {
        FootprintSemantic {
            reference: ref_des.into(), value: val.into(), library_link: lib.into(),
            layer: "F.Cu".into(), x: 10.0, y: 10.0, rotation: 0.0, locked: false,
            courtyard_width: w, courtyard_length: h, courtyard_offset_x: 0.0, courtyard_offset_y: 0.0,
            body_width: w * 0.9, body_length: h * 0.9, body_offset_x: 0.0, body_offset_y: 0.0,
            body_height: 1.0, has_polarity_mark: false, has_3d_model: false,
            exclude_from_pos_or_bom: false, is_board_edge_cutout: false,
            model_offset_z_mm: 0.0, mating_outward_local_deg: None,
            courtyard_sub_boxes: Vec::new(), pads,
        }
    }

    #[test]
    fn test_behavior_profile_modes_are_distinct_and_respect_drc_floor() {
        let c = PlacementBehaviorProfile::from_modes(PlacementSideMode::TopOnly, PlacementDensityMode::Compact, 0.45);
        let b = PlacementBehaviorProfile::from_modes(PlacementSideMode::TopOnly, PlacementDensityMode::Balanced, 0.45);
        let r = PlacementBehaviorProfile::from_modes(PlacementSideMode::TopOnly, PlacementDensityMode::Relaxed, 0.45);
        assert!(c.target_gap_mm >= 0.30);
        assert!(c.target_gap_mm < b.target_gap_mm && b.target_gap_mm < r.target_gap_mm);
        assert!(c.board_area_weight > b.board_area_weight && b.board_area_weight > r.board_area_weight);
        assert!(r.corridor_weight > b.corridor_weight && b.corridor_weight > c.corridor_weight);
        assert!(c.compaction_passes > b.compaction_passes && b.compaction_passes > r.compaction_passes);
        assert!(c.bottom_benefit_threshold < b.bottom_benefit_threshold && b.bottom_benefit_threshold < r.bottom_benefit_threshold);
    }

    #[test]
    fn test_top_side_priority_locks_interfaces_and_coupled_ics() {
        let usb = dummy_fp("J1", "Connector_USB:USB_C_Receptacle", "USB_C", 9.0, 7.0, vec![]);
        let mcu = dummy_fp("U1", "Package_QFP:LQFP-48", "STM32", 9.0, 9.0, vec![]);
        let res = dummy_fp("R1", "Resistor_SMD:R_0603", "10k", 2.4, 1.4, vec![]);
        assert_eq!(classify_top_side_priority(&usb, FunctionalCluster::EdgeConnector, false, false), 1);
        assert_eq!(classify_top_side_priority(&mcu, FunctionalCluster::CoreDigitalMcu, false, true), 2);
        assert_eq!(classify_top_side_priority(&res, FunctionalCluster::GeneralPassive, false, false), 9);
    }
}

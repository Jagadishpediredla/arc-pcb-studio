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

/// Benefit-gated dual-side allocation honoring Scenarios A–D and Top-Side Priority 1..10.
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
    let top_density: f64 = states
        .iter()
        .filter(|s| s.layer != "B.Cu")
        .map(|s| {
            let cb = courtyard_box(s.x, s.y, s.rot, &model.footprints[s.fp_idx]);
            cb.width() * cb.height()
        })
        .sum::<f64>()
        / (bbox.width() * bbox.height()).max(1.0);

    let fp_to_si: HashMap<usize, usize> = states.iter().enumerate().map(|(si, st)| (st.fp_idx, si)).collect();

    let mut candidates: Vec<(u8, usize)> = Vec::new();
    for (si, st) in states.iter().enumerate() {
        if st.layer == "B.Cu" || st.side_locked || st.edge_locked || st.has_tht { continue; }
        let fp = &model.footprints[st.fp_idx];
        let prio = classify_top_side_priority(fp, st.cluster, st.has_tht, coupled_ics.contains(&si));
        let eligible = prio >= 8
            || (prio == 6 && profile.density_mode == PlacementDensityMode::Compact && top_density > 0.36);
        if eligible && is_low_profile_smd_passive(fp) {
            candidates.push((prio, si));
        }
    }
    candidates.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.cmp(&b.1)));

    let max_bottom = match profile.density_mode {
        PlacementDensityMode::Compact => (states.len() / 2).max(2),
        PlacementDensityMode::Balanced => (states.len() / 3).max(1),
        PlacementDensityMode::Relaxed => (states.len() / 5).max(1),
    };

    let mut moved_to_bottom = 0usize;
    let mut cur_score = score_candidate_with_profile(model, states, bbox, profile);

    for (prio, si) in candidates {
        if moved_to_bottom >= max_bottom { break; }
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
            model_offset_z_mm: 0.0, mating_outward_local_deg: None, pads,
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

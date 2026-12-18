//! Hierarchical Functional Macro-Block Partitioning & Section Synthesis.
//!
//! Partitions flat multi-component netlists into domain-coherent functional macro-blocks
//! (`SEC_POWER`, `SEC_MCU_CORE`, `SEC_RF_WIRELESS`, `SEC_TIMING_XTAL`, `SEC_SENSOR_*`,
//! `SEC_UI_INDICATORS`, `SEC_IO_PERIMETER`) so placement packs each subsystem into clean
//! non-overlapping zones and AI agents can inspect/route huge boards one section at a time.

use crate::pcb::geometry::BoundingBox2D;
use crate::pcb::model::{FootprintSemantic, PcbSemanticModel};
use crate::pcb::placement_legalizer::{count_obb_collisions, PlacedState};
use crate::pcb::placement_rules::{
    classify_footprint, courtyard_box, round3, FloorplanBlock, FunctionalCluster,
};
use crate::pcb::placement_topology::PlacementTopology;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet, HashMap};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BoardSectionSummary {
    pub section_id: String,
    pub label: String,
    pub flow_rank: u8,
    pub anchor_ref: Option<String>,
    pub refs: Vec<String>,
    pub footprint_count: usize,
    pub pad_count: usize,
    pub bounds_mm: [f64; 4],
    pub center_mm: [f64; 2],
    pub courtyard_area_mm2: f64,
    pub packing_density_pct: f64,
    pub internal_nets_count: usize,
    pub interface_nets: Vec<String>,
    pub collision_count: usize,
}

#[derive(Debug, Clone)]
pub struct PartitionedSection {
    pub section_id: String,
    pub label: String,
    pub flow_rank: u8,
    pub anchor_fp_idx: Option<usize>,
    pub fp_indices: Vec<usize>,
}

fn is_global_rail(net_name: &str) -> bool {
    let u = net_name.trim().to_ascii_uppercase();
    u.is_empty()
        || u.contains("GND")
        || u == "VSS"
        || u == "AGND"
        || u == "DGND"
        || u == "PGND"
        || u == "NC"
        || u.starts_with("UNCONNECTED")
}

fn section_meta_for_cluster(
    cluster: FunctionalCluster,
    fp: &FootprintSemantic,
    is_core_ic: bool,
) -> (String, String, u8) {
    match cluster {
        FunctionalCluster::RfWirelessModule => (
            "SEC_RF_WIRELESS".to_string(),
            "RF & Wireless Stage".to_string(),
            2,
        ),
        FunctionalCluster::PowerRegulation => (
            "SEC_POWER".to_string(),
            "Power Input & Regulation".to_string(),
            1,
        ),
        FunctionalCluster::CoreDigitalMcu => (
            "SEC_MCU_CORE".to_string(),
            "Core Compute & Control".to_string(),
            2,
        ),
        FunctionalCluster::ClockCrystal => (
            "SEC_TIMING_XTAL".to_string(),
            "Clock & Oscillator".to_string(),
            3,
        ),
        FunctionalCluster::AnalogSensorRf => (
            format!("SEC_SENSOR_{}", fp.reference.to_uppercase()),
            format!("Sensor / Analog ({})", fp.reference),
            3,
        ),
        FunctionalCluster::EdgeConnector | FunctionalCluster::EsdProtection => (
            "SEC_IO_PERIMETER".to_string(),
            "Perimeter Connectors & ESD".to_string(),
            4,
        ),
        FunctionalCluster::IndicatorLed | FunctionalCluster::UserButton => (
            "SEC_UI_INDICATORS".to_string(),
            "User Controls & LEDs".to_string(),
            4,
        ),
        FunctionalCluster::MechanicalLocked => (
            "SEC_MECHANICAL".to_string(),
            "Mechanical & Fiducials".to_string(),
            4,
        ),
        _ if is_core_ic => (
            "SEC_MCU_CORE".to_string(),
            "Core Compute & Control".to_string(),
            2,
        ),
        _ if fp.pads.len() >= 4 => (
            format!("SEC_SUB_{}", fp.reference.to_uppercase()),
            format!("Subsystem ({})", fp.reference),
            3,
        ),
        _ => (
            "SEC_SUPPORT".to_string(),
            "Support & General Passives".to_string(),
            3,
        ),
    }
}

/// Clusters footprints into semantic macro-blocks using topology bindings + non-global signal edges.
pub fn partition_board_sections(
    model: &PcbSemanticModel,
    topology: &PlacementTopology,
) -> Vec<PartitionedSection> {
    let n = model.footprints.len();
    if n == 0 {
        return Vec::new();
    }

    let mut owner_section: Vec<Option<usize>> = vec![None; n];
    let mut sections: Vec<PartitionedSection> = Vec::new();
    let mut by_id: HashMap<String, usize> = HashMap::new();

    // Pass 1: Assign primary hubs, ICs, RF modules, connectors, UI, and mechanical parts.
    for (idx, fp) in model.footprints.iter().enumerate() {
        let cluster = classify_footprint(fp);
        let is_core = topology.core_ic_idx == Some(idx);
        let is_anchor = is_core
            || fp.pads.len() >= 4
            || matches!(
                cluster,
                FunctionalCluster::RfWirelessModule
                    | FunctionalCluster::PowerRegulation
                    | FunctionalCluster::CoreDigitalMcu
                    | FunctionalCluster::EdgeConnector
                    | FunctionalCluster::EsdProtection
                    | FunctionalCluster::ClockCrystal
                    | FunctionalCluster::AnalogSensorRf
                    | FunctionalCluster::IndicatorLed
                    | FunctionalCluster::UserButton
                    | FunctionalCluster::MechanicalLocked
            );
        if !is_anchor {
            continue;
        }
        let (sec_id, label, rank) = section_meta_for_cluster(cluster, fp, is_core);
        let sec_idx = if let Some(&existing) = by_id.get(&sec_id) {
            existing
        } else {
            let new_idx = sections.len();
            by_id.insert(sec_id.clone(), new_idx);
            sections.push(PartitionedSection {
                section_id: sec_id,
                label,
                flow_rank: rank,
                anchor_fp_idx: None,
                fp_indices: Vec::new(),
            });
            new_idx
        };
        owner_section[idx] = Some(sec_idx);
        sections[sec_idx].fp_indices.push(idx);
        let replace_anchor = match sections[sec_idx].anchor_fp_idx {
            None => true,
            Some(prev) => fp.pads.len() > model.footprints[prev].pads.len(),
        };
        if replace_anchor {
            sections[sec_idx].anchor_fp_idx = Some(idx);
        }
    }

    // Pass 2: Pull passives strictly bound to an IC via `PlacementTopology` into the parent IC section.
    for binding in &topology.ic_bindings {
        if owner_section[binding.passive_idx].is_none() {
            if let Some(sec_idx) = owner_section[binding.ic_idx] {
                owner_section[binding.passive_idx] = Some(sec_idx);
                sections[sec_idx].fp_indices.push(binding.passive_idx);
            }
        }
    }

    // Pass 3: Affinity-propagate any remaining passives along dedicated non-global signal nets.
    let mut net_to_fps: HashMap<u32, Vec<usize>> = HashMap::new();
    for (idx, fp) in model.footprints.iter().enumerate() {
        for pad in &fp.pads {
            if pad.net_id > 0 && !is_global_rail(&pad.net_name) {
                net_to_fps.entry(pad.net_id).or_default().push(idx);
            }
        }
    }

    for idx in 0..n {
        if owner_section[idx].is_some() {
            continue;
        }
        let mut votes: HashMap<usize, usize> = HashMap::new();
        for pad in &model.footprints[idx].pads {
            if pad.net_id == 0 || is_global_rail(&pad.net_name) {
                continue;
            }
            if let Some(peers) = net_to_fps.get(&pad.net_id) {
                let weight = if peers.len() <= 3 { 10 } else { 2 };
                for &peer in peers {
                    if let Some(sec_idx) = owner_section[peer] {
                        *votes.entry(sec_idx).or_insert(0) += weight;
                    }
                }
            }
        }
        if let Some((&best_sec, _)) = votes
            .iter()
            .max_by(|a, b| a.1.cmp(b.1).then_with(|| b.0.cmp(a.0)))
        {
            owner_section[idx] = Some(best_sec);
            sections[best_sec].fp_indices.push(idx);
            continue;
        }

        let fp = &model.footprints[idx];
        let (sec_id, label, rank) =
            section_meta_for_cluster(classify_footprint(fp), fp, false);
        let sec_idx = if let Some(&existing) = by_id.get(&sec_id) {
            existing
        } else {
            let new_idx = sections.len();
            by_id.insert(sec_id.clone(), new_idx);
            sections.push(PartitionedSection {
                section_id: sec_id,
                label,
                flow_rank: rank,
                anchor_fp_idx: Some(idx),
                fp_indices: Vec::new(),
            });
            new_idx
        };
        owner_section[idx] = Some(sec_idx);
        sections[sec_idx].fp_indices.push(idx);
    }

    sections.sort_by(|a, b| {
        a.flow_rank
            .cmp(&b.flow_rank)
            .then_with(|| a.section_id.cmp(&b.section_id))
    });
    for sec in &mut sections {
        sec.fp_indices.sort_unstable();
    }
    sections
}

/// Synthesizes clean interior regional `FloorplanBlock` zones via universal area-proportional BSP.
pub fn synthesize_auto_floorplan_blocks(
    model: &PcbSemanticModel,
    topology: &PlacementTopology,
    bbox: &BoundingBox2D,
    margin: f64,
) -> Vec<FloorplanBlock> {
    crate::pcb::placement_bsp_floorplan::synthesize_auto_floorplan_blocks_with_anchors(
        model,
        topology,
        &[],
        bbox,
        margin,
    )
}

/// Computes post-placement geometric bounds, packing density, internal/interface net cuts,
/// and collision metrics for every discovered section.
pub fn summarize_sections_from_positions(
    model: &PcbSemanticModel,
    topology: &PlacementTopology,
    positions: Option<&[PlacedState]>,
) -> Vec<BoardSectionSummary> {
    let raw_sections = partition_board_sections(model, topology);
    if raw_sections.is_empty() {
        return Vec::new();
    }

    let mut pos_by_fp: HashMap<usize, (f64, f64, f64, String)> = HashMap::new();
    if let Some(states) = positions {
        for st in states {
            pos_by_fp.insert(st.fp_idx, (st.x, st.y, st.rot, st.layer.clone()));
        }
    } else {
        for (i, fp) in model.footprints.iter().enumerate() {
            pos_by_fp.insert(i, (fp.x, fp.y, fp.rotation, fp.layer.clone()));
        }
    }

    // Track which sections each non-global net touches so we can report cut/interface nets accurately.
    let mut fp_to_sec: HashMap<usize, usize> = HashMap::new();
    for (si, sec) in raw_sections.iter().enumerate() {
        for &fi in &sec.fp_indices {
            fp_to_sec.insert(fi, si);
        }
    }
    let mut net_sections: HashMap<u32, BTreeSet<usize>> = HashMap::new();
    for (fi, fp) in model.footprints.iter().enumerate() {
        if let Some(&si) = fp_to_sec.get(&fi) {
            for p in &fp.pads {
                if p.net_id > 0 && !is_global_rail(&p.net_name) {
                    net_sections.entry(p.net_id).or_default().insert(si);
                }
            }
        }
    }

    let full_collisions = positions
        .map(|states| count_obb_collisions(model, states, 0.05))
        .unwrap_or(0);

    let mut summaries = Vec::with_capacity(raw_sections.len());
    for (si, sec) in raw_sections.iter().enumerate() {
        let mut min_x = f64::INFINITY;
        let mut min_y = f64::INFINITY;
        let mut max_x = f64::NEG_INFINITY;
        let mut max_y = f64::NEG_INFINITY;
        let mut area_sum = 0.0;
        let mut pad_count = 0usize;
        let mut refs = Vec::with_capacity(sec.fp_indices.len());
        let mut sec_nets: BTreeSet<u32> = BTreeSet::new();

        for &fi in &sec.fp_indices {
            let fp = &model.footprints[fi];
            refs.push(fp.reference.clone());
            pad_count += fp.pads.len();
            for p in &fp.pads {
                if p.net_id > 0 && !is_global_rail(&p.net_name) {
                    sec_nets.insert(p.net_id);
                }
            }
            let (px, py, prot, _) = pos_by_fp
                .get(&fi)
                .cloned()
                .unwrap_or((fp.x, fp.y, fp.rotation, fp.layer.clone()));
            let box2d = courtyard_box(px, py, prot, fp);
            min_x = min_x.min(box2d.min_x);
            min_y = min_y.min(box2d.min_y);
            max_x = max_x.max(box2d.max_x);
            max_y = max_y.max(box2d.max_y);
            area_sum += box2d.width() * box2d.height();
        }

        let box_area = ((max_x - min_x).max(0.5) * (max_y - min_y).max(0.5)).max(1.0);
        let mut internal_nets_count = 0usize;
        let mut interface_nets = Vec::new();
        for nid in sec_nets {
            let owners = net_sections.get(&nid);
            let touches_others = owners.map(|s| s.len() > 1).unwrap_or(false);
            if touches_others {
                if let Some(nd) = model.nets.get(&nid) {
                    interface_nets.push(nd.name.clone());
                }
            } else {
                internal_nets_count += 1;
            }
        }
        interface_nets.sort();
        interface_nets.truncate(12);

        let local_collisions = if let Some(states) = positions {
            let sub_states: Vec<PlacedState> = states
                .iter()
                .filter(|st| sec.fp_indices.contains(&st.fp_idx))
                .cloned()
                .collect();
            count_obb_collisions(model, &sub_states, 0.05)
        } else {
            let _ = full_collisions;
            0
        };
        let _ = si;

        summaries.push(BoardSectionSummary {
            section_id: sec.section_id.clone(),
            label: sec.label.clone(),
            flow_rank: sec.flow_rank,
            anchor_ref: sec
                .anchor_fp_idx
                .map(|i| model.footprints[i].reference.clone()),
            refs,
            footprint_count: sec.fp_indices.len(),
            pad_count,
            bounds_mm: [round3(min_x), round3(min_y), round3(max_x), round3(max_y)],
            center_mm: [round3((min_x + max_x) * 0.5), round3((min_y + max_y) * 0.5)],
            courtyard_area_mm2: round3(area_sum),
            packing_density_pct: round3(((area_sum / box_area) * 100.0).min(100.0)),
            internal_nets_count,
            interface_nets,
            collision_count: local_collisions,
        });
    }

    summaries
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::pcb::placement_topology::analyze_placement_topology;
    use crate::pcb::sexpr::parse_sexpr;

    #[test]
    fn partitions_multi_domain_board_into_coherent_sections() {
        let pcb = r#"(kicad_pcb (version 20240108)
          (general (thickness 1.6)) (layers (0 "F.Cu" signal) (31 "B.Cu" signal))
          (gr_rect (start 0 0) (end 80 60) (layer "Edge.Cuts"))
          (net 0 "") (net 1 "GND") (net 2 "+3V3") (net 3 "VBUS") (net 4 "SW_OUT") (net 5 "USB_DM")
          (footprint "Connector_USB:USB_C" (layer "F.Cu") (at 5 30 0)
            (property "Reference" "J1") (property "Value" "USB_C")
            (pad "1" smd rect (at 0 0) (size 1 1) (layers "F.Cu") (net 3 "VBUS"))
            (pad "2" smd rect (at 1 0) (size 0.5 1) (layers "F.Cu") (net 5 "USB_DM"))
          )
          (footprint "Regulator_Switching:TPS62" (layer "F.Cu") (at 20 15 0)
            (property "Reference" "U2") (property "Value" "AMS1117-3.3")
            (pad "1" smd rect (at -1 0) (size 1 1) (layers "F.Cu") (net 3 "VBUS"))
            (pad "2" smd rect (at 0 1) (size 1 1) (layers "F.Cu") (net 1 "GND"))
            (pad "3" smd rect (at 1 0) (size 1 1) (layers "F.Cu") (net 4 "SW_OUT"))
            (pad "4" smd rect (at 1 1) (size 1 1) (layers "F.Cu") (net 2 "+3V3"))
          )
          (footprint "Inductor_SMD:L_0805" (layer "F.Cu") (at 25 15 0)
            (property "Reference" "L1") (property "Value" "4.7uH")
            (pad "1" smd rect (at -1 0) (size 1 1) (layers "F.Cu") (net 4 "SW_OUT"))
            (pad "2" smd rect (at 1 0) (size 1 1) (layers "F.Cu") (net 2 "+3V3"))
          )
          (footprint "Package_QFP:LQFP-32" (layer "F.Cu") (at 45 30 0)
            (property "Reference" "U1") (property "Value" "STM32F411")
            (pad "1" smd rect (at -3 -3) (size 0.5 0.5) (layers "F.Cu") (net 2 "+3V3"))
            (pad "2" smd rect (at -3 0) (size 0.5 0.5) (layers "F.Cu") (net 5 "USB_DM"))
            (pad "3" smd rect (at 3 -3) (size 0.5 0.5) (layers "F.Cu") (net 1 "GND"))
            (pad "4" smd rect (at 3 3) (size 0.5 0.5) (layers "F.Cu") (net 1 "GND"))
          )
        )"#;
        let model = PcbSemanticModel::from_ast(&parse_sexpr(pcb).unwrap()).unwrap();
        let topo = analyze_placement_topology(&model);
        let bbox = BoundingBox2D { min_x: 0.0, min_y: 0.0, max_x: 80.0, max_y: 60.0 };
        let sections = summarize_sections_from_positions(&model, &topo, None);
        assert!(sections.iter().any(|s| s.section_id == "SEC_POWER" && s.refs.contains(&"L1".to_string())));
        assert!(sections.iter().any(|s| s.section_id == "SEC_MCU_CORE" && s.refs.contains(&"U1".to_string())));
        assert!(sections.iter().any(|s| s.section_id == "SEC_IO_PERIMETER" && s.refs.contains(&"J1".to_string())));
        let auto_blocks = synthesize_auto_floorplan_blocks(&model, &topo, &bbox, 1.5);
        assert!(auto_blocks.iter().any(|b| b.name == "SEC_POWER"));
        assert!(auto_blocks.iter().any(|b| b.name == "SEC_MCU_CORE"));
    }
}

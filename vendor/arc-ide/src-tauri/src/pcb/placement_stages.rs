//! Explicit 7-Stage Professional PCB Placement Pipeline & KiCad Component Taxonomy.
//!
//! Replaces flat/randomized ordering with the industry-standard constraint-driven sequence
//! ("least placement freedom first, highest placement freedom last"), augmented with
//! dependency-aware priority overrides (RF antenna edge priority, coupled switching-regulator
//! current loops, and pin-critical supporting circuits) and per-stage debug traceability:
//!   Stage 1: Board Outline & Mechanical Constraints (H*, MH*, FID*, locked)
//!   Stage 2: Edge Connectors & External Interfaces (J*, P*, CON*, BT*, USB, side switches)
//!   Stage 3: Power Circuitry & Switching Loops (F*, VR*, L*, power U*/Q*/D*, bulk C*, T*, K*)
//!   Stage 4: Critical ICs & Core Devices (RF modules, MCU/FPGA/SoC, memory, bridges)
//!   Stage 5: Critical Supporting Circuits (Y*/X* crystals + load caps, ESD/TVS, decoupling, FB*, reset/boot)
//!   Stage 6: Functional Blocks (sensors, analog front-ends, drivers, buttons SW*, buzzers, pots)
//!   Stage 7: Remaining Passives, LEDs, Test Points & Studio Rail Cleanup (R*, LED*, TP*, JP*)

use std::collections::{HashMap, HashSet};
use serde::{Deserialize, Serialize};

use crate::pcb::geometry::BoundingBox2D;
use crate::pcb::model::{FootprintSemantic, PcbSemanticModel};
use crate::pcb::placement_legalizer::{count_obb_collisions, PlacedState};
use crate::pcb::placement_rudy::evaluate_layout_routability;
use crate::pcb::placement_rules::{classify_footprint, round3, FunctionalCluster};
use crate::pcb::placement_topology::PlacementTopology;

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PlacementStageId {
    Stage1MechanicalOutline,
    Stage2ConnectorsInterfaces,
    Stage3PowerCircuitry,
    Stage4CriticalCoreIcs,
    Stage5CriticalSupporting,
    Stage6FunctionalBlocks,
    Stage7RemainingPassivesCleanup,
}

impl PlacementStageId {
    pub fn index(self) -> u8 {
        match self {
            Self::Stage1MechanicalOutline => 1,
            Self::Stage2ConnectorsInterfaces => 2,
            Self::Stage3PowerCircuitry => 3,
            Self::Stage4CriticalCoreIcs => 4,
            Self::Stage5CriticalSupporting => 5,
            Self::Stage6FunctionalBlocks => 6,
            Self::Stage7RemainingPassivesCleanup => 7,
        }
    }

    pub fn display_name(self) -> &'static str {
        match self {
            Self::Stage1MechanicalOutline => "Stage 1: Board Outline & Mechanical Constraints",
            Self::Stage2ConnectorsInterfaces => "Stage 2: Connectors & External Interfaces",
            Self::Stage3PowerCircuitry => "Stage 3: Power Circuitry & Current Flow",
            Self::Stage4CriticalCoreIcs => "Stage 4: Critical ICs & Core Devices",
            Self::Stage5CriticalSupporting => "Stage 5: Critical Supporting Components",
            Self::Stage6FunctionalBlocks => "Stage 6: Functional Blocks & Interfaces",
            Self::Stage7RemainingPassivesCleanup => "Stage 7: Remaining Passives, Studio Rails & Cleanup",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PlacementFreedom {
    VeryLow,
    Low,
    LowToMedium,
    Medium,
    High,
    Highest,
}

/// Complete KiCad engineering classification for one footprint.
#[allow(dead_code)]
#[derive(Debug, Clone)]
pub(crate) struct KiCadPartTaxonomy {
    pub stage: PlacementStageId,
    pub freedom: PlacementFreedom,
    pub sub_rank: u8,
    pub role_label: &'static str,
}

/// Per-stage debug telemetry captured during staged PCB placement.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PlacementStageTrace {
    pub stage_index: u8,
    pub stage_id: PlacementStageId,
    pub stage_name: String,
    pub freedom: PlacementFreedom,
    pub part_count: usize,
    pub refs_placed: Vec<String>,
    pub hpwl_mm: f64,
    pub mst_crossings: usize,
    pub rudy_overflow_mm: f64,
    pub collision_count: usize,
    #[serde(default)]
    pub duration_us: u64,
    pub notes: String,
}

fn is_bulk_cap_value(val_upper: &str, lib_upper: &str) -> bool {
    lib_upper.contains("CP_")
        || lib_upper.contains("TANTALUM")
        || lib_upper.contains("ELEC")
        || ["10U", "22U", "47U", "100U", "220U", "330U", "470U", "1000U"]
            .iter()
            .any(|tok| val_upper.contains(tok))
}

fn is_crystal_load_cap(fp: &FootprintSemantic, val_upper: &str) -> bool {
    let small_pf = val_upper.ends_with("PF") || val_upper.contains("PF");
    let xtal_net = fp.pads.iter().any(|p| {
        let u = p.net_name.to_ascii_uppercase();
        u.contains("XTAL") || u.contains("OSC") || u.contains("XIN") || u.contains("XOUT") || u.contains("CLK")
    });
    small_pf && xtal_net
}

fn touches_critical_control_net(fp: &FootprintSemantic) -> bool {
    const TOKENS: &[&str] = &["RESET", "NRST", "RST", "BOOT", "EN", "FB", "VFB", "CC1", "CC2", "D+", "D-", "USB_D", "XTAL", "OSC"];
    fp.pads.iter().any(|p| { let u = p.net_name.to_ascii_uppercase(); TOKENS.iter().any(|t| u.contains(t)) })
}

fn touches_power_rail(fp: &FootprintSemantic) -> bool {
    const TOKENS: &[&str] = &["VBUS", "VIN", "VBAT", "+5V", "+12V", "+24V", "+3V3", "3V3", "VCC", "VDD"];
    fp.pads.iter().any(|p| { let u = p.net_name.to_ascii_uppercase(); TOKENS.iter().any(|t| u.contains(t)) })
}

fn is_power_input_connector(fp: &FootprintSemantic) -> bool {
    let v = fp.value.to_ascii_uppercase();
    let l = fp.library_link.to_ascii_uppercase();
    v.contains("USB")
        || l.contains("USB")
        || l.contains("BARREL")
        || l.contains("BATTERY")
        || fp.reference.to_ascii_uppercase().starts_with("BT")
        || fp.pads.iter().any(|p| {
            let u = p.net_name.to_ascii_uppercase();
            u.contains("VBUS") || u.contains("VIN") || u.contains("VBAT")
        })
}

/// Classifies any KiCad footprint into its exact professional placement stage, freedom
/// class, and sub-stage current/signal-flow rank using RefDes, library, value, and nets.
pub(crate) fn classify_kicad_part_stage(
    fp: &FootprintSemantic,
    cluster: FunctionalCluster,
) -> KiCadPartTaxonomy {
    let r = fp.reference.to_ascii_uppercase();
    let v = fp.value.to_ascii_uppercase();
    let l = fp.library_link.to_ascii_uppercase();

    // Test points have the highest placement freedom (Stage 7) unless explicitly locked.
    if !fp.locked && (r.starts_with("TP") || l.contains("TESTPOINT")) {
        return KiCadPartTaxonomy {
            stage: PlacementStageId::Stage7RemainingPassivesCleanup,
            freedom: PlacementFreedom::Highest,
            sub_rank: 9,
            role_label: "test_point",
        };
    }

    match cluster {
        FunctionalCluster::MechanicalLocked => KiCadPartTaxonomy {
            stage: PlacementStageId::Stage1MechanicalOutline,
            freedom: PlacementFreedom::VeryLow,
            sub_rank: if fp.locked { 0 } else { 1 },
            role_label: "mechanical_anchor",
        },
        FunctionalCluster::EdgeConnector => KiCadPartTaxonomy {
            stage: PlacementStageId::Stage2ConnectorsInterfaces,
            freedom: PlacementFreedom::VeryLow,
            sub_rank: if is_power_input_connector(fp) { 0 } else { 2 },
            role_label: if is_power_input_connector(fp) { "power_usb_connector" } else { "io_connector" },
        },
        FunctionalCluster::RfWirelessModule => KiCadPartTaxonomy {
            stage: PlacementStageId::Stage4CriticalCoreIcs,
            freedom: PlacementFreedom::VeryLow,
            sub_rank: 0,
            role_label: "rf_wireless_module",
        },
        FunctionalCluster::CoreDigitalMcu => KiCadPartTaxonomy {
            stage: PlacementStageId::Stage4CriticalCoreIcs,
            freedom: PlacementFreedom::Low,
            sub_rank: 1,
            role_label: "core_mcu_soc",
        },
        FunctionalCluster::PowerRegulation => {
            let sub = if r.starts_with('F') || l.contains("FUSE") {
                0
            } else if r.starts_with('D') {
                1
            } else if r.starts_with('U') || r.starts_with("VR") || r.starts_with("IC") {
                2
            } else if r.starts_with('L') || r.starts_with('T') {
                3
            } else if r.starts_with('Q') || r.starts_with('K') {
                4
            } else {
                5
            };
            KiCadPartTaxonomy {
                stage: PlacementStageId::Stage3PowerCircuitry,
                freedom: PlacementFreedom::Low,
                sub_rank: sub,
                role_label: "power_stage",
            }
        }
        FunctionalCluster::EsdProtection => KiCadPartTaxonomy {
            stage: PlacementStageId::Stage5CriticalSupporting,
            freedom: PlacementFreedom::Low,
            sub_rank: 0,
            role_label: "esd_protection",
        },
        FunctionalCluster::ClockCrystal => KiCadPartTaxonomy {
            stage: PlacementStageId::Stage5CriticalSupporting,
            freedom: PlacementFreedom::Low,
            sub_rank: 1,
            role_label: "clock_crystal",
        },
        FunctionalCluster::DecouplingBypass => {
            if is_bulk_cap_value(&v, &l) && touches_power_rail(fp) {
                KiCadPartTaxonomy {
                    stage: PlacementStageId::Stage3PowerCircuitry,
                    freedom: PlacementFreedom::Low,
                    sub_rank: 5,
                    role_label: "power_bulk_cap",
                }
            } else {
                KiCadPartTaxonomy {
                    stage: PlacementStageId::Stage5CriticalSupporting,
                    freedom: PlacementFreedom::LowToMedium,
                    sub_rank: 2,
                    role_label: "decoupling_cap",
                }
            }
        }
        FunctionalCluster::AnalogSensorRf => KiCadPartTaxonomy {
            stage: PlacementStageId::Stage6FunctionalBlocks,
            freedom: PlacementFreedom::Medium,
            sub_rank: 0,
            role_label: "functional_ic_sensor",
        },
        FunctionalCluster::UserButton => {
            let side_mount = l.contains("HORIZONTAL") || l.contains("RIGHTANGLE") || l.contains("SIDE") || l.contains("SLIDE");
            KiCadPartTaxonomy {
                stage: PlacementStageId::Stage2ConnectorsInterfaces,
                freedom: PlacementFreedom::VeryLow,
                sub_rank: 3,
                role_label: if side_mount { "edge_switch" } else { "user_button" },
            }
        }
        FunctionalCluster::IndicatorLed => KiCadPartTaxonomy {
            stage: PlacementStageId::Stage7RemainingPassivesCleanup,
            freedom: PlacementFreedom::High,
            sub_rank: 2,
            role_label: "indicator_led",
        },
        FunctionalCluster::GeneralPassive => {
            if r.starts_with('C') && is_bulk_cap_value(&v, &l) && touches_power_rail(fp) {
                KiCadPartTaxonomy {
                    stage: PlacementStageId::Stage3PowerCircuitry,
                    freedom: PlacementFreedom::Low,
                    sub_rank: 5,
                    role_label: "power_bulk_cap",
                }
            } else if r.starts_with('C') && is_crystal_load_cap(fp, &v) {
                KiCadPartTaxonomy {
                    stage: PlacementStageId::Stage5CriticalSupporting,
                    freedom: PlacementFreedom::LowToMedium,
                    sub_rank: 2,
                    role_label: "crystal_load_cap",
                }
            } else if r.starts_with("FB") || l.contains("FERRITE") {
                KiCadPartTaxonomy {
                    stage: PlacementStageId::Stage5CriticalSupporting,
                    freedom: PlacementFreedom::LowToMedium,
                    sub_rank: 3,
                    role_label: "ferrite_filter",
                }
            } else if r.starts_with('R') && touches_critical_control_net(fp) {
                KiCadPartTaxonomy {
                    stage: PlacementStageId::Stage5CriticalSupporting,
                    freedom: PlacementFreedom::LowToMedium,
                    sub_rank: 4,
                    role_label: "critical_control_resistor",
                }
            } else if r.starts_with("JP") || l.contains("SOLDERJUMPER") {
                KiCadPartTaxonomy {
                    stage: PlacementStageId::Stage7RemainingPassivesCleanup,
                    freedom: PlacementFreedom::Highest,
                    sub_rank: 8,
                    role_label: "jumper",
                }
            } else {
                KiCadPartTaxonomy {
                    stage: PlacementStageId::Stage7RemainingPassivesCleanup,
                    freedom: PlacementFreedom::High,
                    sub_rank: if r.starts_with('R') || r.starts_with("RN") { 0 } else { 1 },
                    role_label: "general_passive",
                }
            }
        }
    }
}

/// Computes the deterministic, dependency-aware 7-stage placement order for all footprints.
///
/// Honors real-world engineering overrides:
/// - RF wireless modules claim antenna keepout edges immediately after Stage 1 Mechanical.
/// - Dominant multi-pin MCUs (when no RF module exists) anchor after power connectors and
///   before I/O pin-headers so I/O connectors orient toward matching MCU pin banks.
/// - Switching regulator blocks (IC + shared switching-node inductor + bulk caps) stay grouped.
pub(crate) fn compute_professional_stage_order(
    model: &PcbSemanticModel,
    topology: &PlacementTopology,
) -> Vec<(usize, FunctionalCluster, KiCadPartTaxonomy)> {
    let mut items: Vec<(usize, FunctionalCluster, KiCadPartTaxonomy)> = model
        .footprints
        .iter()
        .enumerate()
        .map(|(i, fp)| {
            let cl = classify_footprint(fp);
            let tax = classify_kicad_part_stage(fp, cl);
            (i, cl, tax)
        })
        .collect();

    let has_rf = items.iter().any(|(_, cl, _)| *cl == FunctionalCluster::RfWirelessModule);
    let dominant_mcu_idx = if !has_rf {
        items
            .iter()
            .filter(|(i, cl, _)| *cl == FunctionalCluster::CoreDigitalMcu && model.footprints[*i].pads.len() >= 24)
            .max_by_key(|(i, _, _)| model.footprints[*i].pads.len())
            .map(|(i, _, _)| *i)
    } else {
        None
    };

    // Detect coupled switching-regulator nets (power IC <-> inductor) to keep them atomic in Stage 3.
    let mut power_ic_nets: HashSet<u32> = HashSet::new();
    for (i, cl, _) in &items {
        if *cl == FunctionalCluster::PowerRegulation && model.footprints[*i].pads.len() >= 3 {
            for p in &model.footprints[*i].pads {
                if p.net_id > 1 {
                    power_ic_nets.insert(p.net_id);
                }
            }
        }
    }

    let eff_wave = |fp_idx: usize, cl: FunctionalCluster, tax: &KiCadPartTaxonomy| -> (u8, u8, u8, u8) {
        let wave: u8 = match tax.stage {
            PlacementStageId::Stage1MechanicalOutline => 0,
            PlacementStageId::Stage2ConnectorsInterfaces => {
                if dominant_mcu_idx.is_some() && tax.sub_rank > 0 { 3 } else { 2 }
            }
            PlacementStageId::Stage3PowerCircuitry => 4,
            PlacementStageId::Stage4CriticalCoreIcs => {
                if cl == FunctionalCluster::RfWirelessModule {
                    1 // RF antenna edge dominates board perimeter before connectors
                } else if dominant_mcu_idx == Some(fp_idx) {
                    2 // Dominant MCU anchors right after power connector, before I/O headers
                } else {
                    5
                }
            }
            PlacementStageId::Stage5CriticalSupporting => 6,
            PlacementStageId::Stage6FunctionalBlocks => 7,
            PlacementStageId::Stage7RemainingPassivesCleanup => 8,
        };
        let coupled_bonus: u8 = if tax.stage == PlacementStageId::Stage3PowerCircuitry
            && model.footprints[fp_idx].pads.iter().any(|p| power_ic_nets.contains(&p.net_id))
        {
            0
        } else {
            1
        };
        let topo_wave = topology.ripple_wave.get(fp_idx).copied().unwrap_or(4).min(9) as u8;
        (wave, coupled_bonus, tax.sub_rank, topo_wave)
    };

    items.sort_by(|(ia, ca, ta), (ib, cb, tb)| {
        eff_wave(*ia, *ca, ta)
            .cmp(&eff_wave(*ib, *cb, tb))
            .then_with(|| ta.freedom.cmp(&tb.freedom))
            .then_with(|| {
                let aa = model.footprints[*ia].courtyard_width * model.footprints[*ia].courtyard_length;
                let ab = model.footprints[*ib].courtyard_width * model.footprints[*ib].courtyard_length;
                ab.total_cmp(&aa)
            })
            .then_with(|| model.footprints[*ia].reference.cmp(&model.footprints[*ib].reference))
    });
    items
}

/// Builds a 7-stage professional placement trace summary in parallel across all 7 stage
/// prefix snapshots using `std::thread::scope`, preserving exact stage order 1..=7.
pub(crate) fn build_stage_traces(
    model: &PcbSemanticModel,
    ordered: &[(usize, FunctionalCluster, KiCadPartTaxonomy)],
    final_states: &[PlacedState],
    bbox: &BoundingBox2D,
    studio_tiers_formed: usize,
    lns_rows_optimized: usize,
    stage_durations_us: &[u64; 7],
) -> Vec<PlacementStageTrace> {
    let mut by_stage: HashMap<PlacementStageId, (PlacementFreedom, Vec<String>, Vec<usize>)> =
        HashMap::new();
    for (fp_idx, _, tax) in ordered {
        let entry = by_stage
            .entry(tax.stage)
            .or_insert_with(|| (tax.freedom, Vec::new(), Vec::new()));
        if tax.freedom < entry.0 {
            entry.0 = tax.freedom;
        }
        entry.1.push(model.footprints[*fp_idx].reference.clone());
        entry.2.push(*fp_idx);
    }

    let state_by_fp: HashMap<usize, &PlacedState> =
        final_states.iter().map(|s| (s.fp_idx, s)).collect();
    let all_stages = [
        PlacementStageId::Stage1MechanicalOutline,
        PlacementStageId::Stage2ConnectorsInterfaces,
        PlacementStageId::Stage3PowerCircuitry,
        PlacementStageId::Stage4CriticalCoreIcs,
        PlacementStageId::Stage5CriticalSupporting,
        PlacementStageId::Stage6FunctionalBlocks,
        PlacementStageId::Stage7RemainingPassivesCleanup,
    ];

    let mut cumulative: Vec<PlacedState> = Vec::with_capacity(final_states.len());
    let mut jobs: Vec<(usize, PlacementStageId, PlacementFreedom, Vec<String>, Vec<PlacedState>)> =
        Vec::with_capacity(7);
    for (idx, stage) in all_stages.into_iter().enumerate() {
        let (freedom, refs_placed, fp_indices) = by_stage
            .remove(&stage)
            .unwrap_or((PlacementFreedom::High, Vec::new(), Vec::new()));
        for fp_idx in fp_indices {
            if let Some(st) = state_by_fp.get(&fp_idx) {
                cumulative.push((*st).clone());
            }
        }
        jobs.push((idx, stage, freedom, refs_placed, cumulative.clone()));
    }

    let mut indexed: Vec<(usize, PlacementStageTrace)> = std::thread::scope(|scope| {
        let handles: Vec<_> = jobs
            .into_iter()
            .map(|(idx, stage, freedom, refs_placed, snap)| {
                let dur_us = stage_durations_us[idx];
                scope.spawn(move || {
                    let rout = evaluate_layout_routability(model, &snap, bbox);
                    let collisions = count_obb_collisions(model, &snap, 0.05);
                    let notes = match stage {
                        PlacementStageId::Stage7RemainingPassivesCleanup if studio_tiers_formed > 0 => format!(
                            "Aligned {} studio horizontal rails with {} parallel B&B LNS row passes",
                            studio_tiers_formed, lns_rows_optimized
                        ),
                        _ if refs_placed.is_empty() => "No components in this stage".to_string(),
                        _ => format!("Placed {} components deterministically", refs_placed.len()),
                    };
                    (idx, PlacementStageTrace {
                        stage_index: stage.index(),
                        stage_id: stage,
                        stage_name: stage.display_name().to_string(),
                        freedom,
                        part_count: refs_placed.len(),
                        refs_placed,
                        hpwl_mm: round3(rout.weighted_hpwl_mm),
                        mst_crossings: rout.mst_crossings,
                        rudy_overflow_mm: round3(rout.rudy_overflow_mm),
                        collision_count: collisions,
                        duration_us: dur_us,
                        notes,
                    })
                })
            })
            .collect();
        handles.into_iter().filter_map(|h| h.join().ok()).collect()
    });
    indexed.sort_by_key(|(idx, _)| *idx);
    indexed.into_iter().map(|(_, t)| t).collect()
}

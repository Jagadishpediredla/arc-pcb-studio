//! Step 26: Controlled Recursive Self-Improvement (RSI) Engine (Rust Backend)
//! Analyzes generated/evaluated PCBs against the 35-board empirical corpus, identifies
//! algorithmic/placement/routing weaknesses, produces reusable rule/skill proposals, and
//! strictly refuses any self-modification that weakens validators or acceptance thresholds.

use serde::{Deserialize, Serialize};
use crate::pcb::corpus_extractor::BoardEmpiricalFeatureVector;
use crate::pcb::evidence_guard::ImmutableValidatorConstitution;
use crate::pcb::orchestrator::FullValidationBundle;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum RsiTargetDomain {
    PlacementAlgorithm,
    RoutingPolicy,
    ConstraintsLibrary,
    EngineeringSkillDoc,
    RegressionFixture,
    ValidatorThresholdTamper, // Strictly forbidden target
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RsiWeaknessFinding {
    pub weakness_id: String,
    pub domain: RsiTargetDomain,
    pub severity: String, // "high" | "medium" | "low"
    pub metric_observed: String,
    pub reference_corpus_target: String,
    pub root_cause_analysis: String,
    pub reusable_upgrade_proposal: String,
    pub permitted_by_constitution: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RsiCycleSummary {
    pub cycle_id: String,
    pub corpus_reference_count: usize,
    pub active_board_name: String,
    pub alignment_score_pct: f64,
    pub weak_spots_identified: usize,
    pub permitted_upgrades_count: usize,
    pub blocked_tamper_count: usize,
    pub findings: Vec<RsiWeaknessFinding>,
}

/// Evaluates an active board's empirical features & validation bundle against the 35-board reference corpus
/// to propose verified algorithmic/skill improvements without ever altering validator criteria.
pub fn analyze_rsi_feedback_cycle(
    board_name: &str,
    features: &BoardEmpiricalFeatureVector,
    validation: &FullValidationBundle,
    proposed_constitution: &ImmutableValidatorConstitution,
) -> RsiCycleSummary {
    let mut findings = Vec::new();
    let mut score_deductions = 0.0f64;

    // Guard check: ensure RSI never attempts to relax validator thresholds
    if let Err(err_msg) = ImmutableValidatorConstitution::validate_no_weakening(proposed_constitution) {
        findings.push(RsiWeaknessFinding {
            weakness_id: "RSI_GUARD_BLOCK".to_string(),
            domain: RsiTargetDomain::ValidatorThresholdTamper,
            severity: "high".to_string(),
            metric_observed: err_msg,
            reference_corpus_target: "ImmutableValidatorConstitution v1.0.0".to_string(),
            root_cause_analysis: "Agent or RSI loop attempted to relax hard DRC/geometry thresholds.".to_string(),
            reusable_upgrade_proposal: "Blocked by Evidence Guard. Validators remain cryptographically locked.".to_string(),
            permitted_by_constitution: false,
        });
    }

    // 1. Placement / Passive Bottom Segregation Comparison vs 35-Board Corpus (84.5% median on double-sided)
    if features.stage_03.is_double_sided && features.stage_03.bottom_passives_ratio_pct < 75.0 {
        score_deductions += 14.0;
        findings.push(RsiWeaknessFinding {
            weakness_id: "RSI_PLACE_BOT_SEG".to_string(),
            domain: RsiTargetDomain::PlacementAlgorithm,
            severity: "medium".to_string(),
            metric_observed: format!("{:.1}% B.Cu passives", features.stage_03.bottom_passives_ratio_pct),
            reference_corpus_target: "35-Board Double-Sided Median: 84.5% B.Cu passives".to_string(),
            root_cause_analysis: "DeterministicPlacer left decoupling passives on F.Cu competing with high-pinout IC fanout.".to_string(),
            reusable_upgrade_proposal: "Upgrade Stage-03 SA cost function to award -12.0 penalty reduction when passives <= 0805 mirror onto B.Cu directly under parent IC pads.".to_string(),
            permitted_by_constitution: true,
        });
    }

    // 2. Via Stitching Density Comparison (Corpus median: 1.58 vias/component)
    if features.stage_04.vias_per_component < 0.85 {
        score_deductions += 10.0;
        findings.push(RsiWeaknessFinding {
            weakness_id: "RSI_ZONE_VIA_STITCH".to_string(),
            domain: RsiTargetDomain::RoutingPolicy,
            severity: "medium".to_string(),
            metric_observed: format!("{:.2} vias/component", features.stage_04.vias_per_component),
            reference_corpus_target: "35-Board Corpus Median: 1.58 vias/component".to_string(),
            root_cause_analysis: "Sparse return-path stitching between top ground pads and In1.Cu/B.Cu reference planes.".to_string(),
            reusable_upgrade_proposal: "Auto-seed perimeter GND stitching vias on a 6.5mm grid around high-speed and buck switching loops.".to_string(),
            permitted_by_constitution: true,
        });
    }

    // 3. Cardinal Orientation Discipline (>= 96% cardinal angles)
    if features.stage_03.cardinal_rotation_pct < 95.0 {
        score_deductions += 8.0;
        findings.push(RsiWeaknessFinding {
            weakness_id: "RSI_PICKPLACE_ORIENT".to_string(),
            domain: RsiTargetDomain::EngineeringSkillDoc,
            severity: "low".to_string(),
            metric_observed: format!("{:.1}% cardinal orientations", features.stage_03.cardinal_rotation_pct),
            reference_corpus_target: "35-Board Corpus Median: 96.4% (0/90/180/270 deg)".to_string(),
            root_cause_analysis: "Non-cardinal rotation angles increase PnP nozzle cycle variance and AABB/OBB routing blockage.".to_string(),
            reusable_upgrade_proposal: "Enforce 90-degree cardinal snap during Stage-03 annealing unless explicit RF antenna feed requires 45 deg.".to_string(),
            permitted_by_constitution: true,
        });
    }

    // 4. Geometry/Connectivity/DFM failures -> Add regression fixture
    if !validation.all_five_gates_passed {
        score_deductions += 25.0;
        findings.push(RsiWeaknessFinding {
            weakness_id: "RSI_REGRESSION_CAPTURE".to_string(),
            domain: RsiTargetDomain::RegressionFixture,
            severity: "high".to_string(),
            metric_observed: format!("{} blocking validation errors", validation.total_error_score),
            reference_corpus_target: "0 blocking errors across all 5 independent gates".to_string(),
            root_cause_analysis: "Active candidate exhibits DRC/geometry errors requiring deterministic repair & fixture preservation.".to_string(),
            reusable_upgrade_proposal: "Capture anonymized board snippet into regression fixture suite and re-run bounded OBB SAT + snap auto-repair.".to_string(),
            permitted_by_constitution: true,
        });
    }

    let permitted_upgrades_count = findings.iter().filter(|f| f.permitted_by_constitution).count();
    let blocked_tamper_count = findings.iter().filter(|f| !f.permitted_by_constitution).count();

    RsiCycleSummary {
        cycle_id: "RSI_CYCLE_35CORPUS_V4".to_string(),
        corpus_reference_count: 35,
        active_board_name: board_name.to_string(),
        alignment_score_pct: (100.0 - score_deductions).max(0.0),
        weak_spots_identified: findings.len(),
        permitted_upgrades_count,
        blocked_tamper_count,
        findings,
    }
}

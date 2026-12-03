//! Step 16: High-Token-Efficiency Agentic Orchestrator
//! Implements deterministic lifecycle state machine, compact token digests (< 350 tokens),
//! structured agent proposals, bounded auto-repair retries, cancellation, and strict validation gates.
//! Core Principle: AI proposes; deterministic systems execute and verify.

use serde::{Deserialize, Serialize};
use crate::pcb::model::PcbBoard;
use crate::pcb::footprint_verifier::{FootprintVerifier, FootprintVerificationReport};
use crate::pcb::validator_geometry::{IndependentGeometryValidator, GeometryValidationReport};
use crate::pcb::validator_connectivity::{IndependentConnectivityValidator, ConnectivityValidationReport};
use crate::pcb::validator_electrical::{ElectricalValidator, ElectricalValidationReport};
use crate::pcb::validator_dfm::{ManufacturingDfmValidator, DfmValidationReport};
use crate::pcb::stackup::BoardStackupConfig;
use crate::pcb::constraints::EngineeringConstraintsProfile;
use crate::pcb::repair::{synthesize_repair_plan, apply_repair_plan, CandidateRepairPlan};
use crate::pcb::revision::RevisionLedger;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum OrchestrationStage {
    Stage01SyncFootprints,
    Stage02BoardOutlineStackup,
    Stage03ConstraintsNetClasses,
    Stage04DeterministicPlacement,
    Stage05AutorouteKeepouts,
    Stage06CopperZonesViaStitching,
    Stage07SilkscreenPolarities,
    Stage08FinalDrcManufacturingGate,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CompactAgentDigest {
    pub current_stage: OrchestrationStage,
    pub revision_hash: String,
    pub footprint_verified_ratio: String,
    pub unrouted_nets_count: usize,
    pub short_circuits_count: usize,
    pub geometry_errors: usize,
    pub electrical_errors: usize,
    pub dfm_errors: usize,
    pub top_actionable_blockers: Vec<String>,
    pub estimated_token_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AgentSemanticProposal {
    pub target_stage: OrchestrationStage,
    pub locked_refs: Vec<String>,
    pub component_region_overrides: Vec<(String, f64, f64, f64)>,
    pub net_class_width_overrides: Vec<(String, f64)>,
    pub rationale: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FullValidationBundle {
    pub footprint_audit: FootprintVerificationReport,
    pub geometry: GeometryValidationReport,
    pub connectivity: ConnectivityValidationReport,
    pub electrical: ElectricalValidationReport,
    pub dfm: DfmValidationReport,
    pub all_five_gates_passed: bool,
    pub total_error_score: usize,
}

pub struct PcbOrchestrator {
    pub stage: OrchestrationStage,
    pub stackup: BoardStackupConfig,
    pub constraints: EngineeringConstraintsProfile,
    pub max_auto_repair_passes: u32,
    pub cancelled: bool,
}

impl PcbOrchestrator {
    pub fn new(stackup: BoardStackupConfig, constraints: EngineeringConstraintsProfile) -> Self {
        Self {
            stage: OrchestrationStage::Stage01SyncFootprints,
            stackup,
            constraints,
            max_auto_repair_passes: 5,
            cancelled: false,
        }
    }

    pub fn cancel(&mut self) {
        self.cancelled = true;
    }

    /// Runs all 5 deterministic validators on a board state. Zero AI self-certification.
    pub fn evaluate_board(&self, board: &PcbBoard) -> FullValidationBundle {
        let footprint_audit = FootprintVerifier::verify_all(board);
        let geometry = IndependentGeometryValidator::validate(board, &self.constraints);
        let connectivity = IndependentConnectivityValidator::validate(board);
        let electrical = ElectricalValidator::validate(board, &self.constraints);
        let dfm = ManufacturingDfmValidator::validate(board, &self.stackup);

        let geom_errs = geometry.violations.iter().filter(|v| v.severity.eq_ignore_ascii_case("error")).count();
        let elec_errs = electrical.violations.iter().filter(|v| v.severity.eq_ignore_ascii_case("error")).count();
        let dfm_errs = dfm.violations.iter().filter(|v| v.severity.eq_ignore_ascii_case("error")).count();
        let conn_errs = connectivity.unrouted_airwires.len() + connectivity.short_circuits.len();
        let fp_errs = footprint_audit.unverified_refs.len();

        let total_error_score = geom_errs + elec_errs + dfm_errs + conn_errs + fp_errs;
        let all_five_gates_passed = footprint_audit.all_verified
            && geometry.passed
            && connectivity.passed
            && electrical.passed
            && dfm.passed;

        FullValidationBundle {
            footprint_audit,
            geometry,
            connectivity,
            electrical,
            dfm,
            all_five_gates_passed,
            total_error_score,
        }
    }

    /// Generates an ultra-compact (< 350 tokens) delta digest for the LLM agent.
    pub fn build_compact_agent_digest(
        &self,
        revision_hash: &str,
        bundle: &FullValidationBundle,
    ) -> CompactAgentDigest {
        let mut blockers = Vec::new();

        for r in bundle.footprint_audit.unverified_refs.iter().take(3) {
            blockers.push(format!("FP_UNVERIFIED:{}", r));
        }
        for v in bundle.geometry.violations.iter().take(4) {
            blockers.push(format!("{}:{}", v.code, v.message));
        }
        for u in bundle.connectivity.unrouted_airwires.iter().take(3) {
            blockers.push(format!("UNROUTED:{}:{}->{}", u.net_name, u.from_ref_pad, u.to_ref_pad));
        }
        for v in bundle.electrical.violations.iter().take(3) {
            blockers.push(format!("{}:{}", v.code, v.message));
        }
        for v in bundle.dfm.violations.iter().take(3) {
            blockers.push(format!("{}:{}", v.code, v.message));
        }

        let estimated_tokens = 65 + blockers.iter().map(|b| b.len() / 4).sum::<usize>();

        CompactAgentDigest {
            current_stage: self.stage,
            revision_hash: revision_hash.to_string(),
            footprint_verified_ratio: format!(
                "{}/{}",
                bundle.footprint_audit.verified_refs.len(),
                bundle.footprint_audit.total_footprints
            ),
            unrouted_nets_count: bundle.connectivity.unrouted_airwires.len(),
            short_circuits_count: bundle.connectivity.short_circuits.len(),
            geometry_errors: bundle.geometry.violations.len(),
            electrical_errors: bundle.electrical.violations.len(),
            dfm_errors: bundle.dfm.violations.len(),
            top_actionable_blockers: blockers,
            estimated_token_count: estimated_tokens,
        }
    }

    /// Executes bounded deterministic auto-repair passes inside isolated candidate revisions.
    pub fn run_bounded_auto_repair(
        &self,
        ledger: &mut RevisionLedger,
    ) -> Result<(FullValidationBundle, Vec<CandidateRepairPlan>), String> {
        let mut plans = Vec::new();

        for pass in 1..=self.max_auto_repair_passes {
            if self.cancelled {
                return Err("Orchestration cancelled by user".to_string());
            }

            let current_board = ledger.latest_accepted_board().clone();
            let baseline_eval = self.evaluate_board(&current_board);

            if baseline_eval.all_five_gates_passed {
                return Ok((baseline_eval, plans));
            }

            let plan = synthesize_repair_plan(
                &current_board,
                pass,
                &baseline_eval.geometry,
                &baseline_eval.connectivity,
                &baseline_eval.electrical,
                &baseline_eval.dfm,
            );

            if plan.actions.is_empty() {
                return Ok((baseline_eval, plans));
            }

            let mut candidate_board = current_board.clone();
            let applied = apply_repair_plan(&mut candidate_board, &plan);
            plans.push(plan);

            if applied == 0 {
                return Ok((baseline_eval, plans));
            }

            let candidate_eval = self.evaluate_board(&candidate_board);
            if candidate_eval.total_error_score < baseline_eval.total_error_score {
                ledger.commit_candidate(
                    candidate_board,
                    format!("Auto-Repair Pass #{} ({} fixes applied)", pass, applied),
                    candidate_eval.total_error_score,
                    candidate_eval.all_five_gates_passed,
                );
            } else {
                ledger.record_rejected_candidate(
                    format!(
                        "Rejected Auto-Repair Pass #{}: score {} vs baseline {}",
                        pass, candidate_eval.total_error_score, baseline_eval.total_error_score
                    ),
                    candidate_eval.total_error_score,
                );
                break;
            }
        }

        let final_eval = self.evaluate_board(ledger.latest_accepted_board());
        Ok((final_eval, plans))
    }
}

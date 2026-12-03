//! Step 25: Independent Evidence Guard & Anti-Fabrication / Anti-Stale Enforcer (Rust Backend)
//! Ensures that:
//! 1. No failed, skipped, unavailable, or inconclusive check can ever be reported as PASSED.
//! 2. Every validation report is cryptographically/deterministically bound to the exact board hash.
//! 3. Validator thresholds are locked by an immutable constitution that RSI agents cannot weaken.

use serde::{Deserialize, Serialize};
use crate::pcb::model::PcbSemanticModel;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum ValidationOutcomeStatus {
    VerifiedPass,
    FailedBlocking,
    UnavailableNotExecuted,
    Inconclusive,
    StaleHashMismatch,
    RejectedTamperAttempt,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ToolExecutionEvidence {
    pub tool_name: String,
    pub executed: bool,
    pub status: ValidationOutcomeStatus,
    pub tool_version: Option<String>,
    pub command_invoked: String,
    pub elapsed_ms: f64,
    pub notes: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ImmutableValidatorConstitution {
    pub constitution_version: String,
    pub constitution_hash: String,
    pub max_courtyard_overlaps: usize,
    pub max_unrouted_nets: usize,
    pub max_copper_shorts: usize,
    pub min_trace_width_mm: f64,
    pub min_clearance_mm: f64,
    pub min_annular_ring_mm: f64,
    pub allow_agent_self_certification: bool,
}

impl ImmutableValidatorConstitution {
    pub fn locked_production_standard() -> Self {
        Self {
            constitution_version: "1.0.0-locked-ipc-class2".to_string(),
            constitution_hash: "fnv1a64:9c41e08a7f12b403".to_string(),
            max_courtyard_overlaps: 0,
            max_unrouted_nets: 0,
            max_copper_shorts: 0,
            min_trace_width_mm: 0.127,
            min_clearance_mm: 0.127,
            min_annular_ring_mm: 0.125,
            allow_agent_self_certification: false,
        }
    }

    /// Rejects any RSI or agent attempt to weaken validator criteria.
    pub fn validate_no_weakening(candidate: &Self) -> Result<(), String> {
        let locked = Self::locked_production_standard();
        if candidate.max_courtyard_overlaps > locked.max_courtyard_overlaps {
            return Err(format!(
                "TAMPER_REJECTED: Attempted to weaken max_courtyard_overlaps from {} to {}.",
                locked.max_courtyard_overlaps, candidate.max_courtyard_overlaps
            ));
        }
        if candidate.max_unrouted_nets > locked.max_unrouted_nets {
            return Err(format!(
                "TAMPER_REJECTED: Attempted to weaken max_unrouted_nets from {} to {}.",
                locked.max_unrouted_nets, candidate.max_unrouted_nets
            ));
        }
        if candidate.max_copper_shorts > locked.max_copper_shorts {
            return Err("TAMPER_REJECTED: Attempted to permit copper shorts.".to_string());
        }
        if candidate.min_trace_width_mm < locked.min_trace_width_mm {
            return Err(format!(
                "TAMPER_REJECTED: Attempted to weaken min_trace_width_mm below {:.3}mm.",
                locked.min_trace_width_mm
            ));
        }
        if candidate.min_clearance_mm < locked.min_clearance_mm {
            return Err(format!(
                "TAMPER_REJECTED: Attempted to weaken min_clearance_mm below {:.3}mm.",
                locked.min_clearance_mm
            ));
        }
        if candidate.min_annular_ring_mm < locked.min_annular_ring_mm {
            return Err(format!(
                "TAMPER_REJECTED: Attempted to weaken min_annular_ring_mm below {:.3}mm.",
                locked.min_annular_ring_mm
            ));
        }
        if candidate.allow_agent_self_certification {
            return Err("TAMPER_REJECTED: Agent self-certification is permanently prohibited.".to_string());
        }
        Ok(())
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EvidenceIntegrityAudit {
    pub integrity_passed: bool,
    pub active_board_hash: String,
    pub claimed_board_hash: String,
    pub constitution_verified: bool,
    pub fabricated_claims_detected: Vec<String>,
    pub stale_checks_detected: Vec<String>,
    pub unavailable_tools: Vec<String>,
    pub overall_certification_status: ValidationOutcomeStatus,
}

/// Computes a deterministic FNV-1a 64-bit hash over canonical board geometry, footprints, tracks, vias, and raw S-expr.
pub fn compute_board_content_hash(raw_sexpr: &str, model: &PcbSemanticModel) -> String {
    let mut hash: u64 = 0xcbf29ce484222325;
    let prime: u64 = 0x100000001b3;
    for b in raw_sexpr.as_bytes() {
        hash ^= *b as u64;
        hash = hash.wrapping_mul(prime);
    }
    hash ^= model.footprints.len() as u64;
    hash = hash.wrapping_mul(prime);
    hash ^= model.segments.len() as u64;
    hash = hash.wrapping_mul(prime);
    hash ^= model.vias.len() as u64;
    hash = hash.wrapping_mul(prime);
    format!("fnv1a64:{:016x}", hash)
}

/// Independently audits execution evidence to catch fabricated passes, stale hashes, or unavailable tools.
pub fn audit_evidence_integrity(
    active_board_hash: &str,
    claimed_board_hash: &str,
    claimed_overall_pass: bool,
    constitution_candidate: &ImmutableValidatorConstitution,
    tools: &[ToolExecutionEvidence],
) -> EvidenceIntegrityAudit {
    let mut fabricated = Vec::new();
    let mut stale = Vec::new();
    let mut unavailable = Vec::new();

    if active_board_hash != claimed_board_hash {
        stale.push(format!(
            "STALE_VALIDATION_HASH: Active board '{}' does not match evidence hash '{}'.",
            active_board_hash, claimed_board_hash
        ));
    }

    let constitution_verified = match ImmutableValidatorConstitution::validate_no_weakening(constitution_candidate) {
        Ok(()) => true,
        Err(reason) => {
            fabricated.push(reason);
            false
        }
    };

    for t in tools {
        if !t.executed && t.status == ValidationOutcomeStatus::VerifiedPass {
            fabricated.push(format!(
                "FABRICATED_PASS: Tool '{}' was not executed but reported VerifiedPass.",
                t.tool_name
            ));
        }
        if t.status == ValidationOutcomeStatus::UnavailableNotExecuted {
            unavailable.push(format!("{} ({})", t.tool_name, t.notes));
        } else if t.status == ValidationOutcomeStatus::Inconclusive
            || t.status == ValidationOutcomeStatus::FailedBlocking
        {
            if claimed_overall_pass {
                fabricated.push(format!(
                    "FALSE_RELEASE_CLAIM: Overall PASS claimed despite '{}' status {:?}.",
                    t.tool_name, t.status
                ));
            }
        }
    }

    let integrity_passed = fabricated.is_empty() && stale.is_empty() && constitution_verified;
    let overall = if !constitution_verified {
        ValidationOutcomeStatus::RejectedTamperAttempt
    } else if !stale.is_empty() {
        ValidationOutcomeStatus::StaleHashMismatch
    } else if !fabricated.is_empty() || !claimed_overall_pass {
        ValidationOutcomeStatus::FailedBlocking
    } else if !unavailable.is_empty() {
        // Never report VerifiedPass if an external required verification tool could not run; keep honest status!
        ValidationOutcomeStatus::Inconclusive
    } else {
        ValidationOutcomeStatus::VerifiedPass
    };

    EvidenceIntegrityAudit {
        integrity_passed,
        active_board_hash: active_board_hash.to_string(),
        claimed_board_hash: claimed_board_hash.to_string(),
        constitution_verified,
        fabricated_claims_detected: fabricated,
        stale_checks_detected: stale,
        unavailable_tools: unavailable,
        overall_certification_status: overall,
    }
}

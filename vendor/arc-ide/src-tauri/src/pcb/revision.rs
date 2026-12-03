//! Step 17: Immutable Revision & Recovery Checkpoint System
//! Maintains an append-only ledger of AcceptedRevisions, evaluates CandidateRevisions
//! in isolation, and rolls back automatically on regression.

use serde::{Deserialize, Serialize};
use crate::pcb::model::PcbBoard;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RevisionMetadata {
    pub revision_id: String,
    pub parent_revision_id: Option<String>,
    pub content_hash: String,
    pub description: String,
    pub total_error_score: usize,
    pub all_gates_passed: bool,
    pub status: String, // "ACCEPTED" | "REJECTED_ROLLBACK"
}

pub struct RevisionLedger {
    accepted_snapshots: Vec<(RevisionMetadata, PcbBoard)>,
    audit_log: Vec<RevisionMetadata>,
}

impl RevisionLedger {
    pub fn new(initial_board: PcbBoard, initial_score: usize, all_passed: bool) -> Self {
        let hash = compute_board_fingerprint(&initial_board);
        let meta = RevisionMetadata {
            revision_id: "rev_000_baseline".to_string(),
            parent_revision_id: None,
            content_hash: hash,
            description: "Initial board state loaded into ARC Orchestrator".to_string(),
            total_error_score: initial_score,
            all_gates_passed: all_passed,
            status: "ACCEPTED".to_string(),
        };
        Self {
            accepted_snapshots: vec![(meta.clone(), initial_board)],
            audit_log: vec![meta],
        }
    }

    pub fn latest_accepted_board(&self) -> &PcbBoard {
        &self.accepted_snapshots.last().expect("At least one baseline revision exists").1
    }

    pub fn latest_metadata(&self) -> &RevisionMetadata {
        &self.accepted_snapshots.last().expect("At least one baseline revision exists").0
    }

    pub fn commit_candidate(
        &mut self,
        candidate: PcbBoard,
        description: String,
        error_score: usize,
        all_passed: bool,
    ) -> RevisionMetadata {
        let parent_id = self.latest_metadata().revision_id.clone();
        let next_idx = self.accepted_snapshots.len();
        let hash = compute_board_fingerprint(&candidate);
        let meta = RevisionMetadata {
            revision_id: format!("rev_{:03}_accepted", next_idx),
            parent_revision_id: Some(parent_id),
            content_hash: hash,
            description,
            total_error_score: error_score,
            all_gates_passed: all_passed,
            status: "ACCEPTED".to_string(),
        };
        self.accepted_snapshots.push((meta.clone(), candidate));
        self.audit_log.push(meta.clone());
        meta
    }

    pub fn record_rejected_candidate(&mut self, reason: String, error_score: usize) -> RevisionMetadata {
        let parent_id = self.latest_metadata().revision_id.clone();
        let next_idx = self.audit_log.len();
        let meta = RevisionMetadata {
            revision_id: format!("cand_{:03}_rolled_back", next_idx),
            parent_revision_id: Some(parent_id),
            content_hash: "ROLLED_BACK".to_string(),
            description: reason,
            total_error_score: error_score,
            all_gates_passed: false,
            status: "REJECTED_ROLLBACK".to_string(),
        };
        self.audit_log.push(meta.clone());
        meta
    }

    /// Explicitly rolls back the active state to a known accepted revision ID.
    pub fn rollback_to(&mut self, revision_id: &str) -> Result<&PcbBoard, String> {
        if let Some(pos) = self
            .accepted_snapshots
            .iter()
            .position(|(m, _)| m.revision_id == revision_id)
        {
            self.accepted_snapshots.truncate(pos + 1);
            Ok(self.latest_accepted_board())
        } else {
            Err(format!("Accepted revision {} not found in ledger", revision_id))
        }
    }

    pub fn audit_history(&self) -> &[RevisionMetadata] {
        &self.audit_log
    }
}

/// Deterministic FNV-1a 64-bit fingerprint over board geometry and routing state.
pub fn compute_board_fingerprint(board: &PcbBoard) -> String {
    let mut hash: u64 = 0xcbf29ce484222325;
    let prime: u64 = 0x100000001b3;

    let mut feed_f64 = |val: f64| {
        for b in val.to_bits().to_le_bytes() {
            hash ^= b as u64;
            hash = hash.wrapping_mul(prime);
        }
    };

    for fp in &board.footprints {
        feed_f64(fp.x);
        feed_f64(fp.y);
        feed_f64(fp.rotation);
    }
    for s in &board.silk_texts {
        feed_f64(s.height);
        feed_f64(s.thickness);
    }
    for t in &board.segments {
        feed_f64(t.start.x);
        feed_f64(t.start.y);
        feed_f64(t.end.x);
        feed_f64(t.end.y);
        feed_f64(t.width);
    }
    for v in &board.vias {
        feed_f64(v.pos.x);
        feed_f64(v.pos.y);
        feed_f64(v.size);
        feed_f64(v.drill);
    }

    format!("fnv64:{:016x}", hash)
}

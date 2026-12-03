//! Behavioral Density Engine, Multi-Objective Scorer & Whitespace Chamber Compaction.
//!
//! Translates the user's `(PlacementSideMode, PlacementDensityMode)` pair into a cohesive
//! behavioral optimization profile (role-aware spacing, board-area pressure, whitespace
//! chamber compaction, routing-corridor preservation, alignment, and SA refinement budget).

use crate::pcb::geometry::BoundingBox2D;
use crate::pcb::model::PcbSemanticModel;
use crate::pcb::placement_legalizer::{is_state_legal, PlacedState};
use crate::pcb::placement_rudy::evaluate_layout_routability;
use crate::pcb::placement_rules::{
    courtyard_box, is_decoupling_bypass_capacitor, is_perimeter_component, snap, FunctionalCluster,
    PlacementSideMode,
};
use serde::{Deserialize, Serialize};
use std::collections::VecDeque;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PlacementDensityMode {
    Compact,
    Balanced,
    Relaxed,
}

impl Default for PlacementDensityMode {
    fn default() -> Self {
        Self::Balanced
    }
}

impl PlacementDensityMode {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Compact => "compact",
            Self::Balanced => "balanced",
            Self::Relaxed => "relaxed",
        }
    }

    pub fn from_str_loose(raw: &str) -> Self {
        match raw.trim().to_ascii_lowercase().as_str() {
            "compact" | "dense" | "high_density" | "tight" => Self::Compact,
            "relaxed" | "spacious" | "loose" | "proto" | "prototype" => Self::Relaxed,
            _ => Self::Balanced,
        }
    }
}

pub fn parse_side_mode_loose(raw: &str) -> PlacementSideMode {
    match raw.trim().to_ascii_lowercase().as_str() {
        "top_only" | "top" | "single" | "single_side" | "front" => PlacementSideMode::TopOnly,
        "double_sided" | "dual" | "dual_side" | "top_bottom" | "both" => PlacementSideMode::DoubleSided,
        _ => PlacementSideMode::Auto,
    }
}

/// Behavioral optimization profile derived from `(PlacementSideMode, PlacementDensityMode)`.
#[derive(Debug, Clone, Copy)]
pub struct PlacementBehaviorProfile {
    pub side_mode: PlacementSideMode,
    pub density_mode: PlacementDensityMode,
    /// Role-derived target courtyard gap for interior passives (always >= 0.30mm hard floor).
    pub target_gap_mm: f64,
    /// Role-derived clearance for connectors, buttons, switches, and test points.
    pub accessibility_gap_mm: f64,
    /// Preferred separation between distinct functional blocks.
    pub block_gap_mm: f64,
    pub board_area_weight: f64,
    pub whitespace_weight: f64,
    pub corridor_weight: f64,
    pub alignment_weight: f64,
    pub compaction_passes: usize,
    /// Minimum normalized net improvement required before flipping an eligible SMD part to `B.Cu`.
    pub bottom_benefit_threshold: f64,
    pub sa_seed_multiplier: f64,
}

impl PlacementBehaviorProfile {
    pub fn from_modes(
        side_mode: PlacementSideMode,
        density_mode: PlacementDensityMode,
        base_courtyard_gap_mm: f64,
    ) -> Self {
        let base = base_courtyard_gap_mm.clamp(0.30, 2.50);
        match density_mode {
            PlacementDensityMode::Compact => Self {
                side_mode,
                density_mode,
                target_gap_mm: (base * 0.78).clamp(0.30, 0.40),
                accessibility_gap_mm: 0.48_f64.max(base),
                block_gap_mm: 0.48,
                board_area_weight: 2.6,
                whitespace_weight: 2.4,
                corridor_weight: 0.95,
                alignment_weight: 1.8,
                compaction_passes: 4,
                bottom_benefit_threshold: 0.03,
                sa_seed_multiplier: 1.25,
            },
            PlacementDensityMode::Balanced => Self {
                side_mode,
                density_mode,
                target_gap_mm: (base * 0.95).clamp(0.42, 0.60),
                accessibility_gap_mm: 0.70_f64.max(base * 1.25),
                block_gap_mm: 0.95,
                board_area_weight: 1.85,
                whitespace_weight: 1.75,
                corridor_weight: 1.45,
                alignment_weight: 1.9,
                compaction_passes: 3,
                bottom_benefit_threshold: 0.12,
                sa_seed_multiplier: 1.0,
            },
            PlacementDensityMode::Relaxed => Self {
                side_mode,
                density_mode,
                target_gap_mm: (base * 1.28).clamp(0.75, 1.20),
                accessibility_gap_mm: 1.25_f64.max(base * 1.55),
                block_gap_mm: 2.20,
                board_area_weight: 0.85,
                whitespace_weight: 0.85,
                corridor_weight: 2.2,
                alignment_weight: 1.8,
                compaction_passes: 1,
                bottom_benefit_threshold: 0.28,
                sa_seed_multiplier: 0.75,
            },
        }
    }
}

#[derive(Debug, Clone, Copy, Default)]
pub struct WhitespaceMetrics {
    pub active_bbox_area_mm2: f64,
    pub board_area_mm2: f64,
    pub whitespace_fragmentation_pct: f64,
    pub largest_empty_chamber_mm2: f64,
}

/// Fast 2D grid whitespace chamber & active bounding-box analyzer on `F.Cu`.
pub fn analyze_whitespace(
    model: &PcbSemanticModel,
    states: &[PlacedState],
    bbox: &BoundingBox2D,
) -> WhitespaceMetrics {
    let bw = bbox.width().max(1.0);
    let bh = bbox.height().max(1.0);
    let board_area = bw * bh;
    let (mut min_x, mut min_y) = (f64::INFINITY, f64::INFINITY);
    let (mut max_x, mut max_y) = (f64::NEG_INFINITY, f64::NEG_INFINITY);

    let cols = ((bw / 1.5).ceil() as usize).clamp(8, 96);
    let rows = ((bh / 1.5).ceil() as usize).clamp(8, 96);
    let cell_w = bw / cols as f64;
    let cell_h = bh / rows as f64;
    let mut occ = vec![false; cols * rows];

    for st in states {
        if st.layer == "B.Cu" { continue; }
        let cb = courtyard_box(st.x, st.y, st.rot, &model.footprints[st.fp_idx]);
        min_x = min_x.min(cb.min_x);
        min_y = min_y.min(cb.min_y);
        max_x = max_x.max(cb.max_x);
        max_y = max_y.max(cb.max_y);
        let c0 = (((cb.min_x - bbox.min_x) / cell_w).floor() as isize).clamp(0, cols as isize - 1) as usize;
        let c1 = (((cb.max_x - bbox.min_x) / cell_w).floor() as isize).clamp(0, cols as isize - 1) as usize;
        let r0 = (((cb.min_y - bbox.min_y) / cell_h).floor() as isize).clamp(0, rows as isize - 1) as usize;
        let r1 = (((cb.max_y - bbox.min_y) / cell_h).floor() as isize).clamp(0, rows as isize - 1) as usize;
        for r in r0..=r1 {
            for c in c0..=c1 { occ[r * cols + c] = true; }
        }
    }

    let active_area = if min_x.is_finite() && max_x > min_x && max_y > min_y {
        (max_x - min_x) * (max_y - min_y)
    } else {
        0.0
    };

    let mut visited = vec![false; cols * rows];
    let (mut empty_cells, mut largest_chamber, mut chamber_count) = (0usize, 0usize, 0usize);
    let mut q = VecDeque::new();
    for r in 0..rows {
        for c in 0..cols {
            let idx = r * cols + c;
            if occ[idx] || visited[idx] { continue; }
            chamber_count += 1;
            visited[idx] = true;
            q.push_back((r, c));
            let mut sz = 0usize;
            while let Some((cr, cc)) = q.pop_front() {
                sz += 1;
                for (dr, dc) in [(-1isize, 0), (1, 0), (0, -1), (0, 1)] {
                    let (nr, nc) = (cr as isize + dr, cc as isize + dc);
                    if nr >= 0 && nr < rows as isize && nc >= 0 && nc < cols as isize {
                        let ni = nr as usize * cols + nc as usize;
                        if !occ[ni] && !visited[ni] {
                            visited[ni] = true;
                            q.push_back((nr as usize, nc as usize));
                        }
                    }
                }
            }
            empty_cells += sz;
            largest_chamber = largest_chamber.max(sz);
        }
    }

    let cell_area = cell_w * cell_h;
    let empty_ratio = empty_cells as f64 / (cols * rows).max(1) as f64;
    let frag_factor = if chamber_count <= 1 {
        empty_ratio * 0.55
    } else {
        empty_ratio * (0.55 + 0.12 * (chamber_count.min(8) as f64 - 1.0))
    };

    WhitespaceMetrics {
        active_bbox_area_mm2: (active_area * 100.0).round() / 100.0,
        board_area_mm2: (board_area * 100.0).round() / 100.0,
        whitespace_fragmentation_pct: ((frag_factor * 100.0).clamp(0.0, 100.0) * 10.0).round() / 10.0,
        largest_empty_chamber_mm2: (largest_chamber as f64 * cell_area * 100.0).round() / 100.0,
    }
}

/// Unified multi-objective score driven by `PlacementBehaviorProfile`.
pub fn score_candidate_with_profile(
    model: &PcbSemanticModel,
    states: &[PlacedState],
    bbox: &BoundingBox2D,
    profile: &PlacementBehaviorProfile,
) -> f64 {
    let rout = evaluate_layout_routability(model, states, bbox);
    let ws = analyze_whitespace(model, states, bbox);
    let area_ratio = ws.active_bbox_area_mm2 / ws.board_area_mm2.max(1.0);
    let frag_ratio = ws.whitespace_fragmentation_pct / 100.0;
    let mut aligned_pairs = 0usize;
    for i in 0..states.len() {
        for j in (i + 1)..states.len() {
            if states[i].layer == states[j].layer
                && ((states[i].x - states[j].x).abs() <= 0.35 || (states[i].y - states[j].y).abs() <= 0.35)
            {
                aligned_pairs += 1;
            }
        }
    }
    let align_norm = (aligned_pairs as f64) / (states.len().max(1) as f64);
    rout.composite_cost
        + profile.board_area_weight * area_ratio * 35.0
        + profile.whitespace_weight * frag_ratio * 28.0
        + profile.corridor_weight * rout.rudy_overflow_mm * 8.0
        - profile.alignment_weight * align_norm * 4.5
}

/// Targeted whitespace chamber compaction honoring `PlacementBehaviorProfile` spacing & corridors.
#[allow(clippy::too_many_arguments)]
pub(crate) fn compact_whitespace_with_profile(
    model: &PcbSemanticModel,
    states: &mut [PlacedState],
    bbox: &BoundingBox2D,
    margin: f64,
    grid: f64,
    profile: &PlacementBehaviorProfile,
    keepouts: &[BoundingBox2D],
) -> WhitespaceMetrics {
    if states.len() < 3 || profile.compaction_passes == 0 {
        return analyze_whitespace(model, states, bbox);
    }
    let (mut cx_sum, mut cy_sum, mut w_sum) = (0.0, 0.0, 0.0);
    for st in states.iter() {
        let w = match st.cluster {
            FunctionalCluster::CoreDigitalMcu => 4.0,
            FunctionalCluster::PowerRegulation | FunctionalCluster::RfWirelessModule => 2.5,
            FunctionalCluster::EdgeConnector => 1.5,
            _ => 0.4,
        };
        cx_sum += st.x * w; cy_sum += st.y * w; w_sum += w;
    }
    let target_cx = if w_sum > 0.0 { cx_sum / w_sum } else { (bbox.min_x + bbox.max_x) * 0.5 };
    let target_cy = if w_sum > 0.0 { cy_sum / w_sum } else { (bbox.min_y + bbox.max_y) * 0.5 };
    let step_frac = match profile.density_mode {
        PlacementDensityMode::Compact => 0.35,
        PlacementDensityMode::Balanced => 0.22,
        PlacementDensityMode::Relaxed => 0.10,
    };

    let mut cur_score = score_candidate_with_profile(model, states, bbox, profile);
    for _ in 0..profile.compaction_passes {
        let mut improved = false;
        for si in 0..states.len() {
            if states[si].edge_locked
                || states[si].cluster == FunctionalCluster::MechanicalLocked
                || is_perimeter_component(states[si].cluster)
                || is_decoupling_bypass_capacitor(&model.footprints[states[si].fp_idx], states[si].cluster)
            {
                continue;
            }
            let (dx, dy) = (target_cx - states[si].x, target_cy - states[si].y);
            if dx.hypot(dy) < grid * 2.0 { continue; }
            let nx = snap(states[si].x + dx * step_frac, grid);
            let ny = snap(states[si].y + dy * step_frac, grid);
            if (nx - states[si].x).abs() < 1e-3 && (ny - states[si].y).abs() < 1e-3 { continue; }
            let gap_req = if states[si].has_tht || states[si].cluster == FunctionalCluster::UserButton {
                profile.accessibility_gap_mm
            } else {
                profile.target_gap_mm
            };
            let (ox, oy) = (states[si].x, states[si].y);
            states[si].x = nx;
            states[si].y = ny;
            if is_state_legal(model, &states[si], si, states, bbox, margin, gap_req, keepouts) {
                let next_score = score_candidate_with_profile(model, states, bbox, profile);
                if next_score + 0.05 < cur_score {
                    cur_score = next_score;
                    improved = true;
                    continue;
                }
            }
            states[si].x = ox;
            states[si].y = oy;
        }
        if !improved { break; }
    }
    analyze_whitespace(model, states, bbox)
}

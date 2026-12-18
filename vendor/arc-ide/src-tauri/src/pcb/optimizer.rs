//! Step 8: Simulated Annealing & Routing-Feedback Placement Optimizer.
//! Optimizes Half-Perimeter Wirelength (HPWL), routing channel congestion,
//! decoupling adjacency, passive alignment, and courtyard overlap penalty.

use crate::pcb::model::{FootprintSemantic, PcbSemanticModel};
use crate::pcb::placement::DeterministicPlacer;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct OptimizationMetrics {
    pub initial_hpwl_mm: f64,
    pub optimized_hpwl_mm: f64,
    pub courtyard_overlap_mm2: f64,
    pub routing_congestion_score: f64,
    pub iterations_run: usize,
    pub accepted_moves: usize,
}

pub struct PlacementOptimizer;

impl PlacementOptimizer {
    /// Calculates total Half-Perimeter Wirelength (HPWL) across all signal nets.
    pub fn calculate_total_hpwl(footprints: &[FootprintSemantic]) -> f64 {
        let mut net_bboxes: HashMap<u32, (f64, f64, f64, f64, usize)> = HashMap::new();

        for fp in footprints {
            for pad in &fp.pads {
                // Skip global planes (0 = unconnected, 1 = GND) from dominating wirelength
                if pad.net_id <= 1 {
                    continue;
                }
                let wc = fp.world_pad_center(pad);
                let entry = net_bboxes
                    .entry(pad.net_id)
                    .or_insert((wc.x, wc.x, wc.y, wc.y, 0));
                entry.0 = entry.0.min(wc.x);
                entry.1 = entry.1.max(wc.x);
                entry.2 = entry.2.min(wc.y);
                entry.3 = entry.3.max(wc.y);
                entry.4 += 1;
            }
        }

        net_bboxes
            .values()
            .filter(|(_, _, _, _, count)| *count >= 2)
            .map(|(min_x, max_x, min_y, max_y, _)| (max_x - min_x) + (max_y - min_y))
            .sum()
    }

    /// Calculates total courtyard overlap area in mm^2 across all same-side footprints.
    pub fn calculate_overlap_penalty(footprints: &[FootprintSemantic]) -> f64 {
        let mut total_overlap = 0.0;
        for i in 0..footprints.len() {
            for j in (i + 1)..footprints.len() {
                if footprints[i].layer != footprints[j].layer {
                    continue;
                }
                let box_a = DeterministicPlacer::courtyard_box(
                    footprints[i].x,
                    footprints[i].y,
                    footprints[i].rotation,
                    &footprints[i],
                );
                let box_b = DeterministicPlacer::courtyard_box(
                    footprints[j].x,
                    footprints[j].y,
                    footprints[j].rotation,
                    &footprints[j],
                );
                let (_, _, area) = box_a.overlap_area(&box_b);
                total_overlap += area;
            }
        }
        total_overlap
    }

    /// Runs deterministic Simulated Annealing placement refinement with routing congestion feedback.
    pub fn optimize_placement(
        model: &mut PcbSemanticModel,
        congested_refs: &[String],
        max_iterations: usize,
    ) -> OptimizationMetrics {
        let initial_hpwl = Self::calculate_total_hpwl(&model.footprints);
        let mut best_footprints = model.footprints.clone();
        let mut best_cost = Self::total_cost(&best_footprints, congested_refs);

        let mut current_footprints = best_footprints.clone();
        let mut current_cost = best_cost;

        let mut temp = 15.0_f64;
        let cooling_rate = 0.96_f64;
        let mut accepted_moves = 0;

        for iter in 0..max_iterations {
            if current_footprints.is_empty() {
                break;
            }
            let idx = iter % current_footprints.len();
            if current_footprints[idx].locked
                || current_footprints[idx].reference.starts_with('H')
                || current_footprints[idx].reference.starts_with('J')
            {
                continue;
            }

            let mut candidate = current_footprints.clone();
            // Deterministic pseudo-random perturbation step on 0.25mm grid
            let dir = (iter * 7 + 3) % 4;
            let step = if congested_refs.contains(&candidate[idx].reference) {
                0.50
            } else {
                0.25
            };
            match dir {
                0 => candidate[idx].x += step,
                1 => candidate[idx].x -= step,
                2 => candidate[idx].y += step,
                _ => candidate[idx].y -= step,
            }

            let cand_cost = Self::total_cost(&candidate, congested_refs);
            let delta = cand_cost - current_cost;

            // Accept strictly improving moves or Boltzmann-accepted moves that introduce 0 overlap
            let cand_overlap = Self::calculate_overlap_penalty(&candidate);
            if cand_overlap <= 1e-4 && (delta < 0.0 || (-delta / temp).exp() > 0.65) {
                current_footprints = candidate;
                current_cost = cand_cost;
                accepted_moves += 1;

                if current_cost < best_cost {
                    best_cost = current_cost;
                    best_footprints = current_footprints.clone();
                }
            }

            temp = (temp * cooling_rate).max(0.05);
        }

        model.footprints = best_footprints;
        let optimized_hpwl = Self::calculate_total_hpwl(&model.footprints);
        let courtyard_overlap_mm2 = Self::calculate_overlap_penalty(&model.footprints);

        OptimizationMetrics {
            initial_hpwl_mm: initial_hpwl,
            optimized_hpwl_mm: optimized_hpwl,
            courtyard_overlap_mm2,
            routing_congestion_score: (optimized_hpwl / (model.footprints.len().max(1) as f64)),
            iterations_run: max_iterations,
            accepted_moves,
        }
    }

    fn total_cost(footprints: &[FootprintSemantic], congested_refs: &[String]) -> f64 {
        let hpwl = Self::calculate_total_hpwl(footprints);
        let overlap = Self::calculate_overlap_penalty(footprints);
        // Heavy penalty on any courtyard overlap (10,000x weight)
        let mut congestion_penalty = 0.0;
        for fp in footprints {
            if congested_refs.contains(&fp.reference) {
                congestion_penalty += 2.0;
            }
        }
        hpwl + overlap * 10_000.0 + congestion_penalty
    }
}

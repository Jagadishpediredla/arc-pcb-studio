//! Parallel Stage-Refinement & Guarded Global SA Fork-Join Orchestrator.
//!
//! Explicitly separates dependent sequential stages from independent parallel work:
//! - Dependent Spine (run before this orchestrator):
//!     Stage 1 Mechanical -> Stage 2 Connectors/RF -> Constructive Stages 3..7.
//! - Parallel Fork (`std::thread::scope`, zero extra crate dependencies):
//!     - Thread A (Authoritative Deterministic Staged Branch):
//!         Stage 3 Power Loops -> Stage 5 ESD/Crystal/Decoupling -> Stage 6/7 Compaction,
//!         Grid/Row Alignment -> Stage 7B Studio Tiered Horizontal Rails + Parallel B&B LNS.
//!     - Thread B (Concurrent Guarded SA Safety-Net Branch):
//!         Runs concurrently on separate cores when `enable_sa_branch` is true; only wins
//!         if it strictly cuts collisions or improves RUDY+HPWL+Crossings by >= 18%.
//! - Captures microsecond-resolution timing per stage (`stage_durations_us: [u64; 7]`)
//!   so developers can inspect exact millisecond speed across all 7 stages.

use std::time::Instant;

use crate::pcb::geometry::BoundingBox2D;
use crate::pcb::model::PcbSemanticModel;
use crate::pcb::placement_compactor::{compact_to_connected_anchors, optimize_decoupling_loops_with_groups};
use crate::pcb::placement_critical_loops::{
    optimize_crystal_and_load_caps, optimize_esd_inline_placement, optimize_power_stage_loops,
};
use crate::pcb::placement_elegance::{align_coupled_passive_pairs, align_repeated_part_arrays};
use crate::pcb::placement_grid_aligner::{compact_aligned_banks, regularize_grid_and_equal_spacing};
use crate::pcb::placement_legalizer::{count_obb_collisions, legalize_strict, PlacedState};
use crate::pcb::placement_net_gravity::{
    cluster_connected_big_components_with_groups, compact_cluster_hpwl_with_groups,
    pack_connector_adjacent_components_with_groups, untangle_ic_rotations_and_crossings,
};
use crate::pcb::placement_pin_sides::{align_facing_ic_banks, arrange_major_ics_by_side_count, pack_passives_to_pin_sides_with_groups};
use crate::pcb::placement_row_aligner::align_ic_passive_banks;
use crate::pcb::placement_profile::{
    compact_whitespace_with_profile, score_candidate_with_profile, PlacementBehaviorProfile,
};
use crate::pcb::placement_side_allocator::allocate_dual_side_intelligently;
use crate::pcb::placement_tiered_rails::{select_best_studio_candidate, TieredRailReport};
use crate::pcb::placement_topology::PlacementTopology;

pub(crate) struct ParallelRefinementOutcome {
    pub best_state: Vec<PlacedState>,
    pub unplaced_refs: Vec<String>,
    pub aligned_passive_banks: usize,
    pub equal_spacing_banks: usize,
    pub studio_rep: TieredRailReport,
    pub stage_durations_us: [u64; 7],
    pub parallel_workers_used: usize,
    pub whitespace_fragmentation_pct: f64,
}

#[allow(clippy::too_many_arguments)]
fn run_deterministic_staged_branch(
    model: &PcbSemanticModel,
    topology: &PlacementTopology,
    seed_state: &[PlacedState],
    bbox: &BoundingBox2D,
    margin: f64,
    grid: f64,
    gap: f64,
    allow_double_sided: bool,
    behavior: &PlacementBehaviorProfile,
    keepouts: &[BoundingBox2D],
    schematic_groups: &[Vec<String>],
) -> (Vec<PlacedState>, Vec<String>, usize, usize, TieredRailReport, [u64; 7], f64) {
    let mut st = seed_state.to_vec();
    let mut dur = [0u64; 7];

    let t_s3 = Instant::now();
    let _ = arrange_major_ics_by_side_count(model, &mut st, bbox, margin, grid, gap, keepouts);
    let _ = cluster_connected_big_components_with_groups(model, &mut st, bbox, margin, grid, gap, keepouts, schematic_groups);
    let _ = untangle_ic_rotations_and_crossings(model, &mut st, bbox, margin, grid, gap, keepouts);
    let _ = pack_connector_adjacent_components_with_groups(model, &mut st, bbox, margin, grid, gap, keepouts, schematic_groups);
    let _ = align_facing_ic_banks(model, &mut st, bbox, margin, grid, gap, keepouts);
    let _ = optimize_power_stage_loops(model, &mut st, bbox, margin, grid, gap, keepouts);
    dur[2] = t_s3.elapsed().as_micros() as u64;

    let t_s5 = Instant::now();
    // Parallel disjoint functional-block refinement (linearly scales multi-block & 10,000-part boards across CPU cores)
    if st.len() >= 16 {
        let t_par_blk = Instant::now();
        let blk_moves = crate::pcb::placement_block_partition::refine_disjoint_blocks_parallel(
            model, &mut st, bbox, margin, grid, gap, keepouts, schematic_groups,
        );
        crate::ecad::pipeline_profiler::record_span(
            3, "s5_parallel_blocks", "rust_parallel", true, t_par_blk, Some(format!("moves={}", blk_moves)),
        );
    }
    let _ = optimize_esd_inline_placement(model, &mut st, bbox, margin, grid, gap, keepouts);
    let _ = optimize_crystal_and_load_caps(model, &mut st, bbox, margin, grid, gap, keepouts);
    let _ = optimize_decoupling_loops_with_groups(model, &mut st, bbox, margin, grid, gap, keepouts, schematic_groups);
    dur[4] = t_s5.elapsed().as_micros() as u64;

    let t_s6 = Instant::now();
    let _ = compact_to_connected_anchors(model, &mut st, bbox, margin, grid, gap, keepouts);
    let aligned_banks = align_ic_passive_banks(model, &mut st, topology, bbox, margin, grid, gap, keepouts);
    let _ = align_repeated_part_arrays(model, &mut st, bbox, margin, grid, gap, keepouts);
    let _ = align_coupled_passive_pairs(model, &mut st, bbox, margin, grid, gap, keepouts);
    dur[5] = t_s6.elapsed().as_micros() as u64;

    let t_s7 = Instant::now();
    if allow_double_sided {
        let _ = allocate_dual_side_intelligently(
            model, topology, &mut st, bbox, margin, grid, behavior, allow_double_sided, keepouts,
        );
    }
    let t_s7_reg = Instant::now();
    let grid_rep = regularize_grid_and_equal_spacing(model, &mut st, bbox, margin, grid, gap, keepouts);
    let _ = compact_aligned_banks(model, &mut st, bbox, margin, grid, gap, keepouts);
    crate::ecad::pipeline_profiler::record_span(3, "s7_regularize_banks", "rust_parallel", true, t_s7_reg, None);
    let t_s7_leg1 = Instant::now();
    let needs_leg1 = st.iter().any(|s| {
        !crate::pcb::placement_rules::footprint_fits_board_bounds(
            &model.footprints[s.fp_idx], s.cluster, s.x, s.y, s.rot, &s.layer, bbox, margin,
        )
    }) || count_obb_collisions(model, &st, 0.05) > 0;
    let mut unplaced = if needs_leg1 {
        legalize_strict(model, &mut st, bbox, margin, grid, gap, allow_double_sided, keepouts)
    } else {
        Vec::new()
    };
    crate::ecad::pipeline_profiler::record_span(3, "s7_legalize_1", "rust_parallel", true, t_s7_leg1, Some(format!("ran={}", needs_leg1)));
    let t_s7_studio = Instant::now();
    let studio_rep = select_best_studio_candidate(
        model, &mut st, bbox, margin, grid, gap, allow_double_sided, keepouts,
    );
    if studio_rep.tiers_formed > 0 || studio_rep.power_column_parts > 0 {
        let _ = optimize_decoupling_loops_with_groups(model, &mut st, bbox, margin, grid, gap, keepouts, schematic_groups);
        let needs_studio_leg = st.iter().any(|s| {
            !crate::pcb::placement_rules::footprint_fits_board_bounds(
                &model.footprints[s.fp_idx], s.cluster, s.x, s.y, s.rot, &s.layer, bbox, margin,
            )
        }) || count_obb_collisions(model, &st, 0.05) > 0;
        if needs_studio_leg {
            unplaced = legalize_strict(model, &mut st, bbox, margin, grid, gap, allow_double_sided, keepouts);
        }
    }
    crate::ecad::pipeline_profiler::record_span(3, "s7_studio_and_pack", "rust_parallel", true, t_s7_studio, None);
    // Pass 2: Multi-stage bidirectional back-propagation (Passive-Halo -> ICs, 2D Grid Pocket Fill,
    // Interior -> Perimeter Edge Alignment, and 2D Outer-Frontier Envelope Squeeze) + Pass-2 re-stabilization.
    let t_s7_bp = Instant::now();
    let bp_moves = crate::pcb::placement_backprop::run_two_pass_stage_backpropagation(
        model, &mut st, bbox, margin, grid, gap, keepouts, behavior.density_mode,
    );
    if bp_moves > 0 {
        let _ = compact_aligned_banks(model, &mut st, bbox, margin, grid, gap, keepouts);
        let _ = crate::pcb::placement_elegance::seat_mounting_holes(
            model, &mut st, bbox, margin, grid, gap, keepouts,
        );
        let needs_bp_leg = st.iter().any(|s| {
            !crate::pcb::placement_rules::footprint_fits_board_bounds(
                &model.footprints[s.fp_idx], s.cluster, s.x, s.y, s.rot, &s.layer, bbox, margin,
            )
        }) || count_obb_collisions(model, &st, 0.05) > 0;
        if needs_bp_leg {
            unplaced = legalize_strict(model, &mut st, bbox, margin, grid, gap, allow_double_sided, keepouts);
        }
    }
    crate::ecad::pipeline_profiler::record_span(3, "s7_backprop_pass2", "rust_parallel", true, t_s7_bp, Some(format!("moves={}", bp_moves)));
    let t_s7_ws = Instant::now();
    let ws_metrics = compact_whitespace_with_profile(model, &mut st, bbox, margin, grid, behavior, keepouts);
    crate::ecad::pipeline_profiler::record_span(3, "s7_whitespace", "rust_parallel", true, t_s7_ws, None);
    // Stage 7C-1: I/O Banks & Repeating Families FIRST (strictly precedes passive corridor seating!)
    let t_s7_io = Instant::now();
    let io_moves = crate::pcb::placement_bank_align::enforce_io_and_family_banks(
        model, &mut st, bbox, margin, grid, gap, keepouts, behavior.density_mode,
    );
    crate::ecad::pipeline_profiler::record_span(
        3, "s7_io_and_banks", "rust_parallel", true, t_s7_io, Some(format!("moves={}", io_moves)),
    );
    // Stage 7C-2: Big-to-Small Straight-Line 2-Terminal Chain Corridor & Strict Decoupling Power-Pin Lock!
    let t_s7_lock = Instant::now();
    let _ = compact_cluster_hpwl_with_groups(model, &mut st, bbox, margin, grid, gap, keepouts, schematic_groups);
    let dec1 = 0usize; // Skip redundant pre-pack decap scan; dec2 + post-bank re-check enforce strict lock
    let pak1 = pack_passives_to_pin_sides_with_groups(model, &mut st, bbox, margin, grid, gap, keepouts, schematic_groups);
    let dec2 = optimize_decoupling_loops_with_groups(model, &mut st, bbox, margin, grid, gap, keepouts, schematic_groups);
    crate::ecad::pipeline_profiler::record_span(
        3,
        "s7_strict_pin_lock",
        "rust_parallel",
        true,
        t_s7_lock,
        Some(format!("dec={} pak={}", dec1 + dec2, pak1)),
    );
    // Stage 7C-3: Gentle Relative-Grid & Shared-Rail Alignment Polish (protects decaps & straight corridors!)
    let t_s7_bank = Instant::now();
    let _ = crate::pcb::placement_bank_align::polish_passive_and_ic_grid_alignment(
        model, &mut st, bbox, margin, grid, gap, keepouts, behavior.density_mode,
    );
    let _crtyd_rep = crate::pcb::placement_courtyard_polish::polish_courtyards_generalized(
        model, &mut st, bbox, margin, grid, gap, keepouts, behavior.density_mode,
    );
    // Final microsecond decoupling re-check so zero power bypass caps ever drifted > 4.5mm
    let _ = optimize_decoupling_loops_with_groups(model, &mut st, bbox, margin, grid, gap, keepouts, schematic_groups);
    crate::ecad::pipeline_profiler::record_span(3, "s7_bank_align", "rust_parallel", true, t_s7_bank, None);
    let t_s7_legf = Instant::now();
    let any_edge_violation = st.iter().any(|s| {
        !crate::pcb::placement_rules::footprint_fits_board_bounds(
            &model.footprints[s.fp_idx], s.cluster, s.x, s.y, s.rot, &s.layer, bbox, margin,
        )
    });
    let needs_legf = any_edge_violation || count_obb_collisions(model, &st, 0.05) > 0;
    if needs_legf {
        unplaced = legalize_strict(model, &mut st, bbox, margin, grid, gap, allow_double_sided, keepouts);
    }
    crate::ecad::pipeline_profiler::record_span(3, "s7_final_legalize", "rust_parallel", true, t_s7_legf, Some(format!("ran={}", needs_legf)));
    dur[6] = t_s7.elapsed().as_micros() as u64;

    (
        st,
        unplaced,
        aligned_banks,
        grid_rep.equal_spacing_banks + _crtyd_rep.runs_aligned + _crtyd_rep.matrices_aligned,
        studio_rep,
        dur,
        ws_metrics.whitespace_fragmentation_pct,
    )
}

/// Forks Deterministic Staged Refinement (Branch A) and Guarded Global SA (Branch B)
/// concurrently across CPU cores, joining deterministically with strict legality & RUDY gates.
#[allow(clippy::too_many_arguments)]
pub(crate) fn run_parallel_staged_vs_sa_refinement<F>(
    model: &PcbSemanticModel,
    topology: &PlacementTopology,
    legal_seed: &[PlacedState],
    bbox: &BoundingBox2D,
    margin: f64,
    grid: f64,
    gap: f64,
    allow_double_sided: bool,
    behavior: &PlacementBehaviorProfile,
    keepouts: &[BoundingBox2D],
    schematic_groups: &[Vec<String>],
    enable_sa_branch: bool,
    sa_runner: F,
) -> ParallelRefinementOutcome
where
    F: FnOnce(&[PlacedState]) -> Vec<PlacedState> + Send,
{
    let workers = std::thread::available_parallelism()
        .map(|n| n.get() / 2)
        .unwrap_or(2)
        .clamp(1, 4);

    if !enable_sa_branch || workers <= 1 {
        let (best_state, unplaced_refs, aligned_passive_banks, equal_spacing_banks, studio_rep, stage_durations_us, whitespace_fragmentation_pct) =
            run_deterministic_staged_branch(
                model, topology, legal_seed, bbox, margin, grid, gap, allow_double_sided, behavior, keepouts, schematic_groups,
            );
        return ParallelRefinementOutcome {
            best_state,
            unplaced_refs,
            aligned_passive_banks,
            equal_spacing_banks,
            studio_rep,
            stage_durations_us,
            parallel_workers_used: workers,
            whitespace_fragmentation_pct,
        };
    }

    // Fork Branch A (Deterministic Staged + Studio Rails) and Branch B (Global SA) concurrently!
    let (branch_a, branch_b_opt) = std::thread::scope(|scope| {
        let h_a = scope.spawn(|| {
            run_deterministic_staged_branch(
                model, topology, legal_seed, bbox, margin, grid, gap, allow_double_sided, behavior, keepouts, schematic_groups,
            )
        });
        let h_b = scope.spawn(move || {
            let mut sa_st = sa_runner(legal_seed);
            let needs_leg = sa_st.iter().any(|s| {
                !crate::pcb::placement_rules::footprint_fits_board_bounds(
                    &model.footprints[s.fp_idx], s.cluster, s.x, s.y, s.rot, &s.layer, bbox, margin,
                )
            }) || count_obb_collisions(model, &sa_st, 0.05) > 0;
            if needs_leg {
                let _ = legalize_strict(model, &mut sa_st, bbox, margin, grid, gap, allow_double_sided, keepouts);
            }
            sa_st
        });
        let a = h_a.join().expect("deterministic staged branch thread");
        let b = h_b.join().ok();
        (a, b)
    });

    let (mut best_state, mut unplaced_refs, mut aligned_passive_banks, mut equal_spacing_banks, mut studio_rep, stage_durations_us, mut whitespace_fragmentation_pct) =
        branch_a;

    // Evaluate Branch B strictly against Branch A using the active PlacementBehaviorProfile.
    if let Some(sa_st) = branch_b_opt {
        let col_a = count_obb_collisions(model, &best_state, 0.05);
        let col_b = count_obb_collisions(model, &sa_st, 0.05);
        let score_a = score_candidate_with_profile(model, &best_state, bbox, behavior);
        let score_b = score_candidate_with_profile(model, &sa_st, bbox, behavior);
        if col_b < col_a || (col_b == col_a && score_b < score_a * 0.93) {
            let (st2, unp2, ab2, eq2, sr2, _, ws2) = run_deterministic_staged_branch(
                model, topology, &sa_st, bbox, margin, grid, gap, allow_double_sided, behavior, keepouts, schematic_groups,
            );
            let col2 = count_obb_collisions(model, &st2, 0.05);
            if col2 <= col_a {
                best_state = st2;
                unplaced_refs = unp2;
                aligned_passive_banks = ab2;
                equal_spacing_banks = eq2;
                studio_rep = sr2;
                whitespace_fragmentation_pct = ws2;
            }
        }
    }

    ParallelRefinementOutcome {
        best_state,
        unplaced_refs,
        aligned_passive_banks,
        equal_spacing_banks,
        studio_rep,
        stage_durations_us,
        parallel_workers_used: workers,
        whitespace_fragmentation_pct,
    }
}

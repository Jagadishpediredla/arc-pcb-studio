//! Step 7: Multi-Seed Simulated Annealing + OBB SAT Legalized PCB Placement Solver.
//!
//! Combines constructive functional clustering, 4-cardinal orientation optimization,
//! multi-seed Simulated Annealing (HPWL + Crossings + Proximity + Keepout + Overlap),
//! and an exact OBB SAT MTV slide-off legalizer (`placement_legalizer.rs`) with zero silent stacking.

use crate::pcb::geometry::{BoardGeometryEngine, BoundingBox2D};
use crate::pcb::model::{FootprintSemantic, PcbSemanticModel, Point2D};
use crate::pcb::placement_compactor::compute_rf_antenna_keepout_box;
use crate::pcb::placement_connectors::find_free_perimeter_slot;
use crate::pcb::placement_elegance::{evaluate_board_elegance, seat_mounting_holes};
use crate::pcb::placement_bsp_floorplan::synthesize_auto_floorplan_blocks_with_anchors;
use crate::pcb::placement_macro_blocks::summarize_sections_from_positions;
use crate::pcb::placement_parallel::run_parallel_staged_vs_sa_refinement;
use crate::pcb::placement_row_aligner::compute_alignment_and_density_kpis;
use crate::pcb::placement_stages::{build_stage_traces, compute_professional_stage_order};
use std::time::Instant;
use crate::pcb::placement_topology::analyze_placement_topology;
use crate::pcb::placement_legalizer::{
    build_energy_context, compute_hpwl_and_crossings, count_obb_collisions, evaluate_energy_staged,
    find_free_slot, legalize_strict, verify_placement_sync_and_metrics, EnergyStageWeights, PlacedState,
};
pub use crate::pcb::placement_rules::{
    best_edge_parallel_rotation, clamp_origin_to_board, clamp_origin_to_board_on_layer,
    classify_footprint, cluster_priority, compute_flush_edge_axis_coord, courtyard_box,
    cw_to_kicad_ccw_deg, edge_anchor, perimeter_outward_inset, snap_inside,
    strict_board_origin_bounds,
    footprint_fits_board_bounds, has_tht_pad, infer_perimeter_edge, inflated_box,
    is_footprint_on_board_edge, is_gnd_pour_net, is_low_profile_smd_passive,
    is_perimeter_component, is_power_rail_net, net_hpwl_weight, normalize_cardinal,
    rotated_courtyard_center, round3, snap, FloorplanBlock, FloorplanKeepout, FunctionalCluster,
    PlacementConstraint, PlacementMove, PlacementOptions, PlacementPlanSummary, PlacementSideMode,
    ProximityClaim,
};
use std::collections::HashMap;

struct Rng64(u64);
impl Rng64 {
    fn next_u64(&mut self) -> u64 {
        let mut x = self.0;
        x ^= x << 13;
        x ^= x >> 7;
        x ^= x << 17;
        self.0 = x;
        x
    }
    fn next_f64(&mut self) -> f64 {
        (self.next_u64() as f64) / (u64::MAX as f64)
    }
    fn gen_range(&mut self, upper: usize) -> usize {
        if upper == 0 { 0 } else { (self.next_u64() as usize) % upper }
    }
}

pub struct DeterministicPlacer;

impl DeterministicPlacer {
    pub fn classify_footprint(fp: &FootprintSemantic) -> FunctionalCluster {
        classify_footprint(fp)
    }

    pub fn courtyard_box(x: f64, y: f64, rot_deg: f64, fp: &FootprintSemantic) -> BoundingBox2D {
        courtyard_box(x, y, rot_deg, fp)
    }

    pub fn compute_initial_placement(
        model: &PcbSemanticModel,
        edge_margin_mm: f64,
        grid_step_mm: f64,
    ) -> Vec<PlacementMove> {
        let opts = PlacementOptions {
            edge_margin_mm: edge_margin_mm.max(0.5),
            grid_step_mm: grid_step_mm.max(0.01),
            ..PlacementOptions::default()
        };
        Self::compute_placement_with_options(model, &opts).moves
    }

    pub fn compute_placement_with_options(
        model: &PcbSemanticModel,
        opts: &PlacementOptions,
    ) -> PlacementPlanSummary {
        let t_total = Instant::now();
        let geom = BoardGeometryEngine::audit_board_outline(model);
        let bbox = if geom.bounding_box.width() > 2.0 && geom.bounding_box.height() > 2.0 {
            geom.bounding_box
        } else {
            BoundingBox2D { min_x: 0.0, min_y: 0.0, max_x: 100.0, max_y: 80.0 }
        };
        let behavior = crate::pcb::placement_profile::PlacementBehaviorProfile::from_modes(
            opts.side_mode,
            opts.density_mode,
            opts.courtyard_gap_mm,
        );
        let margin = opts.edge_margin_mm.clamp(0.8, 6.0);
        let grid = opts.grid_step_mm.clamp(0.01, 2.0);
        let gap = behavior.target_gap_mm;

        let total_crtyd_area: f64 = model
            .footprints
            .iter()
            .map(|fp| (fp.courtyard_width.max(1.0) + gap) * (fp.courtyard_length.max(1.0) + gap))
            .sum();
        let board_area = (bbox.width() * bbox.height()).max(1.0);
        let recommended_min_board_area_mm2 = round3(total_crtyd_area * 2.15);
        let allow_double_sided = match opts.side_mode {
            PlacementSideMode::TopOnly => false,
            PlacementSideMode::DoubleSided => true,
            PlacementSideMode::Auto => (total_crtyd_area / board_area) > 0.58,
        };
        let side_mode_used = if allow_double_sided { "double_sided" } else { "top_only" }.to_string();

        let mut constraint_map: HashMap<String, &PlacementConstraint> = HashMap::new();
        for c in &opts.constraints {
            constraint_map.insert(c.reference.to_uppercase(), c);
        }
        let topology = analyze_placement_topology(model);
        let use_auto_bsp = opts.blocks.is_empty();
        let mut dynamic_blocks: Vec<FloorplanBlock> = Vec::new();
        let mut explicit_block_map: HashMap<String, FloorplanBlock> = HashMap::new();
        for blk in &opts.blocks {
            for r in &blk.refs {
                explicit_block_map.insert(r.to_uppercase(), blk.clone());
            }
        }
        let mut keepouts: Vec<BoundingBox2D> = opts
            .keepouts
            .iter()
            .map(|k| BoundingBox2D {
                min_x: k.x_min_mm.min(k.x_max_mm), min_y: k.y_min_mm.min(k.y_max_mm),
                max_x: k.x_min_mm.max(k.x_max_mm), max_y: k.y_min_mm.max(k.y_max_mm),
            })
            .collect();
        for z in model.zones.iter().filter(|z| z.is_keepout && !z.uuid.starts_with("fp_keepout_") && z.outline_pts.len() >= 3) {
            let (mut x0, mut y0, mut x1, mut y1) = (f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY);
            for p in &z.outline_pts {
                x0 = x0.min(p.x); y0 = y0.min(p.y); x1 = x1.max(p.x); y1 = y1.max(p.y);
            }
            if x1 > x0 && y1 > y0 {
                keepouts.push(BoundingBox2D { min_x: x0, min_y: y0, max_x: x1, max_y: y1 });
            }
        }

        // Explicit 7-Stage Professional PCB Placement Order (least freedom -> highest freedom,
        // with dependency overrides for RF antenna edge, dominant MCU, and coupled switching loops).
        let staged_order = compute_professional_stage_order(model, &topology);
        let order: Vec<(usize, FunctionalCluster)> =
            staged_order.iter().map(|&(i, cl, _)| (i, cl)).collect();

        let mut rf_keepout_notes = Vec::new();
        let t_prof_seed = Instant::now();
        let mut base_state = Self::build_constructive_seed(
            model, &topology, &order, &bbox, margin, grid, gap, allow_double_sided,
            &constraint_map, &mut explicit_block_map, use_auto_bsp, &mut dynamic_blocks,
            &keepouts, &mut rf_keepout_notes,
        );
        crate::ecad::live_build_events::emit_placement_state_snapshot(
            "placement_init",
            "Placing Components",
            model,
            &base_state,
        );
        let active_blocks: &[FloorplanBlock] = if use_auto_bsp {
            &dynamic_blocks
        } else {
            &opts.blocks
        };
        let mut block_map: HashMap<String, &FloorplanBlock> = HashMap::new();
        for blk in active_blocks {
            for r in &blk.refs {
                block_map.insert(r.to_uppercase(), blk);
            }
        }
        // Stage 1 finish: seat unlocked mounting holes symmetrically at board corners.
        let t_seed_done = Instant::now();
        let _ = seat_mounting_holes(
            model, &mut base_state, &bbox, margin, grid, gap, &keepouts,
        );
        let _ = legalize_strict(
            model, &mut base_state, &bbox, margin, grid, gap, allow_double_sided, &keepouts,
        );
        crate::ecad::live_build_events::emit_placement_state_snapshot(
            "placement_refine",
            "Seating & Legalizing Components",
            model,
            &base_state,
        );
        let seed_us = t_total.elapsed().as_micros() as u64;
        let hole_us = t_seed_done.elapsed().as_micros() as u64;

        // Fork Branch A (Deterministic Staged + Studio Rails + Parallel B&B LNS) and
        // Branch B (Concurrent Guarded Multi-Seed SA) across CPU cores via std::thread::scope.
        let seeds = ((opts.anneal_seeds as f64 * behavior.sa_seed_multiplier).round() as usize).clamp(1, 6);
        let enable_sa = opts.anneal_seeds > 0 && base_state.len() >= 8;
        crate::ecad::pipeline_profiler::record_span(
            3,
            "placement_seed_and_legalize",
            "rust_native",
            false,
            t_prof_seed,
            Some(format!("parts={} seed_ms={} hole_legal_ms={}", base_state.len(), seed_us / 1000, hole_us / 1000)),
        );
        let t_prof_par = Instant::now();
        let par_out = run_parallel_staged_vs_sa_refinement(
            model, &topology, &base_state, &bbox, margin, grid, gap, allow_double_sided, &behavior, &keepouts,
            &opts.schematic_groups, enable_sa,
            |seed_slice| {
                let t_sa = Instant::now();
                let sa_res = Self::run_multi_seed_sa(
                    model, seed_slice, &bbox, margin, grid, gap, seeds,
                    &keepouts, &opts.proximity_claims, &block_map,
                );
                crate::ecad::pipeline_profiler::record_span(
                    3,
                    "placement_branch_b_sa",
                    "rust_parallel",
                    true,
                    t_sa,
                    Some(format!("seeds={} parts={}", seeds, seed_slice.len())),
                );
                sa_res
            },
        );
        let st_us = par_out.stage_durations_us;
        crate::ecad::pipeline_profiler::record_span(
            3,
            "placement_parallel_branch_join",
            "rust_parallel",
            false,
            t_prof_par,
            Some(format!(
                "sa_on={} s3={}ms s5={}ms s6={}ms s7={}ms",
                enable_sa,
                st_us[2] / 1000,
                st_us[4] / 1000,
                st_us[5] / 1000,
                st_us[6] / 1000,
            )),
        );
        let mut best_state = par_out.best_state;
        let mut adjusted_boundary = false;
        for st in &mut best_state {
            if st.locked { continue; }
            let fp = &model.footprints[st.fp_idx];
            if !is_footprint_on_board_edge(fp, st.cluster, st.x, st.y, st.rot, &st.layer, &bbox, margin) {
                adjusted_boundary = true;
                if st.cluster == FunctionalCluster::EdgeConnector {
                    let edge = infer_perimeter_edge(fp, st.cluster, st.x, st.y, st.rot, &st.layer, &bbox);
                    st.rot = best_edge_parallel_rotation(edge, fp);
                    let axis = compute_flush_edge_axis_coord(edge, &bbox, st.rot, &st.layer, fp, st.cluster, margin);
                    let safe_m = perimeter_outward_inset(fp, st.cluster, margin);
                    let (cx, cy) = clamp_origin_to_board_on_layer(st.x, st.y, st.rot, &st.layer, fp, &bbox, safe_m);
                    let (min_ox, max_ox, min_oy, max_oy) =
                        strict_board_origin_bounds(st.rot, &st.layer, fp, st.cluster, &bbox, safe_m);
                    if matches!(edge, "top" | "bottom") {
                        st.x = snap_inside(cx, min_ox, max_ox, grid);
                        st.y = axis;
                    } else {
                        st.x = axis;
                        st.y = snap_inside(cy, min_oy, max_oy, grid);
                    }
                } else {
                    let safe_m = if is_perimeter_component(st.cluster) {
                        perimeter_outward_inset(fp, st.cluster, margin)
                    } else {
                        margin.max(0.85)
                    };
                    let (cx, cy) = clamp_origin_to_board_on_layer(st.x, st.y, st.rot, &st.layer, fp, &bbox, safe_m);
                    let (min_ox, max_ox, min_oy, max_oy) =
                        strict_board_origin_bounds(st.rot, &st.layer, fp, st.cluster, &bbox, safe_m);
                    st.x = snap_inside(cx, min_ox, max_ox, grid);
                    st.y = snap_inside(cy, min_oy, max_oy, grid);
                }
            }
        }
        let mut unplaced_refs = par_out.unplaced_refs;
        if adjusted_boundary || count_obb_collisions(model, &best_state, 0.05) > 0 {
            let re_unplaced = legalize_strict(
                model, &mut best_state, &bbox, margin, grid, gap, allow_double_sided, &keepouts,
            );
            if re_unplaced.len() < unplaced_refs.len() || adjusted_boundary {
                unplaced_refs = re_unplaced;
            }
        }
        crate::ecad::live_build_events::emit_placement_state_snapshot(
            "placement_refine",
            "Optimized Component Placement",
            model,
            &best_state,
        );
        let studio_rep = par_out.studio_rep;
        let mut stage_durations_us = par_out.stage_durations_us;
        stage_durations_us[0] = hole_us;
        stage_durations_us[1] = seed_us / 3;
        stage_durations_us[3] = seed_us / 3;

        for st in &best_state {
            if st.cluster == FunctionalCluster::RfWirelessModule {
                let fp = &model.footprints[st.fp_idx];
                if let Some(ko) = compute_rf_antenna_keepout_box(fp, st, &bbox) {
                    rf_keepout_notes.push(format!(
                        "{} corner antenna keepout zone: [{:.2}, {:.2}]..[{:.2}, {:.2}] mm",
                        fp.reference, ko.x_min_mm, ko.y_min_mm, ko.x_max_mm, ko.y_max_mm
                    ));
                }
            }
        }
        let kpis = compute_alignment_and_density_kpis(
            model, &best_state, &topology, &bbox, par_out.aligned_passive_banks + studio_rep.tiers_formed,
        );
        let sections = summarize_sections_from_positions(model, &topology, Some(&best_state));
        let (hpwl_mm, crossings_estimate) = compute_hpwl_and_crossings(model, &best_state);
        let collision_count = count_obb_collisions(model, &best_state, 0.05);
        let verify = verify_placement_sync_and_metrics(model, &best_state, &bbox);
        rf_keepout_notes.push(format!(
            "P5 Verify: signal_hpwl(excl GND)={:.1}mm | min_gap={:.2}mm | min_edge_pad={:.2}mm | block_spread={:.1}mm",
            verify.signal_hpwl_excl_gnd_mm,
            verify.min_component_clearance_mm,
            verify.min_edge_pad_clearance_mm,
            verify.block_spread_mm
        ));

        let mut moves = Vec::with_capacity(best_state.len());
        let mut out_of_board_count = 0usize;
        for st in &best_state {
            let fp = &model.footprints[st.fp_idx];
            if !footprint_fits_board_bounds(fp, st.cluster, st.x, st.y, st.rot, &st.layer, &bbox, margin) {
                out_of_board_count += 1;
            }
            moves.push(PlacementMove {
                reference: fp.reference.clone(),
                cluster: st.cluster,
                x: round3(st.x),
                y: round3(st.y),
                rotation: round3(st.rot),
                kicad_rotation_deg: cw_to_kicad_ccw_deg(st.rot),
                layer: st.layer.clone(),
                reason: st.reason.clone(),
            });
        }
        let elegance = evaluate_board_elegance(
            model,
            &best_state,
            &bbox,
            grid,
            collision_count,
            out_of_board_count,
            kpis.passive_alignment_pct,
            kpis.decoupling_median_mm,
            kpis.packing_density_pct,
        );
        let top_count = moves.iter().filter(|m| m.layer != "B.Cu").count();
        let bottom_count = moves.len().saturating_sub(top_count);

        PlacementPlanSummary {
            moves,
            board_bounds_mm: [bbox.min_x, bbox.min_y, bbox.max_x, bbox.max_y],
            side_mode_used,
            density_mode_used: behavior.density_mode.as_str().to_string(),
            whitespace_fragmentation_pct: par_out.whitespace_fragmentation_pct,
            top_count,
            bottom_count,
            out_of_board_count,
            collision_count,
            unplaced_refs,
            hpwl_mm: round3(hpwl_mm),
            crossings_estimate,
            seeds_evaluated: seeds,
            recommended_min_board_area_mm2,
            passive_alignment_pct: kpis.passive_alignment_pct,
            decoupling_median_mm: kpis.decoupling_median_mm,
            packing_density_pct: kpis.packing_density_pct,
            aligned_passive_banks: kpis.aligned_banks_count,
            equal_spacing_banks: par_out.equal_spacing_banks + studio_rep.tiers_formed,
            elegance_score: elegance.score,
            elegance_findings: elegance.worst_findings,
            star_junctions_detected: topology.star_junctions.len(),
            sections,
            rf_keepout_notes,
            stage_traces: build_stage_traces(
                model,
                &staged_order,
                &best_state,
                &bbox,
                studio_rep.tiers_formed,
                studio_rep.lns_rows_optimized,
                &stage_durations_us,
            ),
            signal_hpwl_excl_gnd_mm: round3(verify.signal_hpwl_excl_gnd_mm),
            min_component_clearance_mm: round3(verify.min_component_clearance_mm),
            min_edge_pad_clearance_mm: round3(verify.min_edge_pad_clearance_mm),
            block_spread_mm: round3(verify.block_spread_mm),
            mechanical_sanity_flags: verify.mechanical_sanity_flags,
            total_placement_ms: round3(t_total.elapsed().as_secs_f64() * 1000.0),
            parallel_workers_used: par_out.parallel_workers_used,
        }
    }

    /// Pillar-4 Two-Stage "Expand -> Shrink" Multi-Seed Simulated Annealing:
    /// - Stage 1 (0..45%): Oversized virtual board (1.28x), high functional-block cohesion (2.2x),
    ///   softer overlap stiffness (14.0), wider moves + cross-cluster swaps so Louvain blocks untangle cleanly.
    /// - Stage 2 (45%..100%): Smoothly shrinks virtual board 1.28x -> 1.00x target bbox, ramps overlap
    ///   stiffness 14.0 -> 55.0 + strict >= 0.30mm clearance, fine nudges + 90/180 rotations + same-family swaps.
    #[allow(clippy::too_many_arguments)]
    fn run_multi_seed_sa(
        model: &PcbSemanticModel,
        base_state: &[PlacedState],
        bbox: &BoundingBox2D,
        margin: f64,
        grid: f64,
        gap: f64,
        seeds: usize,
        keepouts: &[BoundingBox2D],
        proximity: &[ProximityClaim],
        block_map: &HashMap<String, &FloorplanBlock>,
    ) -> Vec<PlacedState> {
        let ctx = build_energy_context(model, base_state);
        let final_weights = EnergyStageWeights::default();
        let mut best_state = base_state.to_vec();
        let mut best_energy = evaluate_energy_staged(
            model, &best_state, bbox, margin, gap, keepouts, proximity, block_map, &ctx, final_weights,
        );
        let movable: Vec<usize> = best_state
            .iter()
            .enumerate()
            .filter(|(_, s)| {
                !s.locked
                    && !s.edge_locked
                    && s.cluster != FunctionalCluster::MechanicalLocked
                    && !is_perimeter_component(s.cluster)
            })
            .map(|(i, _)| i)
            .collect();
        if movable.len() < 2 {
            return best_state;
        }
        let steps = (movable.len() * 44).clamp(140, 620);
        let stage1_end = (steps * 45) / 100;
        let expand_bbox = |scale: f64| -> BoundingBox2D {
            let cx = (bbox.min_x + bbox.max_x) * 0.5;
            let cy = (bbox.min_y + bbox.max_y) * 0.5;
            let hw = bbox.width() * 0.5 * scale;
            let hh = bbox.height() * 0.5 * scale;
            BoundingBox2D { min_x: cx - hw, min_y: cy - hh, max_x: cx + hw, max_y: cy + hh }
        };

        let run_one_seed = |seed_idx: usize| -> (f64, Vec<PlacedState>) {
            let mut cur = base_state.to_vec();
            let raw_seed = 0x9E37_79B9_7F4A_7C15u64 ^ (seed_idx as u64).wrapping_add(1).wrapping_mul(0xBF58_476D_1CE4_E5B9);
            let mut rng = Rng64(if raw_seed == 0 { 1 } else { raw_seed });
            let expanded_box = expand_bbox(1.28);
            if seed_idx > 0 {
                for &mi in &movable {
                    if !matches!(cur[mi].cluster, FunctionalCluster::EdgeConnector | FunctionalCluster::RfWirelessModule) {
                        let fp = &model.footprints[cur[mi].fp_idx];
                        let (nx, ny) = clamp_origin_to_board(
                            cur[mi].x + (rng.next_f64() - 0.5) * 8.0,
                            cur[mi].y + (rng.next_f64() - 0.5) * 8.0,
                            cur[mi].rot, fp, &expanded_box, margin,
                        );
                        cur[mi].x = snap(nx, grid);
                        cur[mi].y = snap(ny, grid);
                    }
                }
            }
            let stage1_weights = EnergyStageWeights {
                w_block: 2.2,
                w_overlap: 14.0,
                w_oob: 28.0,
                w_noise: 4.5,
                w_compact: 0.12,
            };
            let mut cur_e = evaluate_energy_staged(
                model, &cur, &expanded_box, margin, gap, keepouts, proximity, block_map, &ctx, stage1_weights,
            );
            let mut seed_best = cur.clone();
            let mut seed_best_e = evaluate_energy_staged(
                model, &cur, bbox, margin, gap, keepouts, proximity, block_map, &ctx, final_weights,
            );
            let t_sa_seed = Instant::now();
            let sa_seed_budget = std::time::Duration::from_millis(2200);
            for step in 0..steps {
                if step >= 80 && step % 16 == 0 && t_sa_seed.elapsed() >= sa_seed_budget {
                    break;
                }
                let in_stage1 = step < stage1_end;
                let (active_bbox, active_w, frac, temp) = if in_stage1 {
                    let s1_frac = 1.0 - (step as f64 / stage1_end.max(1) as f64);
                    (expanded_box, stage1_weights, s1_frac, (16.0 * s1_frac + 2.5).max(1.0))
                } else {
                    let s2_t = ((step - stage1_end) as f64 / (steps - stage1_end).max(1) as f64).clamp(0.0, 1.0);
                    let shrink_scale = 1.28 - 0.28 * s2_t;
                    let w = EnergyStageWeights {
                        w_block: 2.2 - 1.2 * s2_t,
                        w_overlap: 14.0 + 41.0 * s2_t,
                        w_oob: 28.0 + 44.0 * s2_t,
                        w_noise: 3.5,
                        w_compact: 0.12 + 0.16 * s2_t,
                    };
                    let s2_frac = 1.0 - s2_t;
                    (expand_bbox(shrink_scale), w, s2_frac, (6.0 * s2_frac * s2_frac).max(0.04))
                };
                if step == stage1_end {
                    for &mi in &movable {
                        let fp = &model.footprints[cur[mi].fp_idx];
                        let (nx, ny) = clamp_origin_to_board(cur[mi].x, cur[mi].y, cur[mi].rot, fp, &active_bbox, margin);
                        cur[mi].x = snap(nx, grid);
                        cur[mi].y = snap(ny, grid);
                    }
                    cur_e = evaluate_energy_staged(
                        model, &cur, &active_bbox, margin, gap, keepouts, proximity, block_map, &ctx, active_w,
                    );
                }

                let mi = movable[rng.gen_range(movable.len())];
                let prev = cur[mi].clone();
                let fp = &model.footprints[prev.fp_idx];
                let roll = rng.next_f64();
                let mut swapped_j: Option<(usize, PlacedState)> = None;
                if roll < 0.28 && !prev.rot_locked {
                    let nr = normalize_cardinal(prev.rot + 90.0 * ((rng.gen_range(3) + 1) as f64));
                    let (nx, ny) = clamp_origin_to_board(prev.x, prev.y, nr, fp, &active_bbox, margin);
                    cur[mi].rot = nr; cur[mi].x = snap(nx, grid); cur[mi].y = snap(ny, grid);
                } else if roll < 0.82 {
                    let base_span = if in_stage1 { 0.26 } else { 0.14 };
                    let span = (active_bbox.width().max(active_bbox.height()) * base_span * frac).max(grid * 2.0);
                    let (nx, ny) = clamp_origin_to_board(
                        prev.x + (rng.next_f64() * 2.0 - 1.0) * span,
                        prev.y + (rng.next_f64() * 2.0 - 1.0) * span,
                        prev.rot, fp, &active_bbox, margin,
                    );
                    cur[mi].x = snap(nx, grid); cur[mi].y = snap(ny, grid);
                } else {
                    let mj = movable[rng.gen_range(movable.len())];
                    let swap_allowed = mi != mj
                        && cur[mi].layer == cur[mj].layer
                        && (in_stage1 || cur[mi].cluster == cur[mj].cluster);
                    if swap_allowed {
                        let prev_j = cur[mj].clone();
                        let fp_j = &model.footprints[prev_j.fp_idx];
                        let (ax, ay) = clamp_origin_to_board(prev_j.x, prev_j.y, prev.rot, fp, &active_bbox, margin);
                        let (bx, by) = clamp_origin_to_board(prev.x, prev.y, prev_j.rot, fp_j, &active_bbox, margin);
                        cur[mi].x = snap(ax, grid); cur[mi].y = snap(ay, grid);
                        cur[mj].x = snap(bx, grid); cur[mj].y = snap(by, grid);
                        swapped_j = Some((mj, prev_j));
                    }
                }
                let next_e = evaluate_energy_staged(
                    model, &cur, &active_bbox, margin, gap, keepouts, proximity, block_map, &ctx, active_w,
                );
                if next_e <= cur_e || rng.next_f64() < (-(next_e - cur_e) / temp).exp() {
                    cur_e = next_e;
                    if !in_stage1 && step >= (steps * 75) / 100 {
                        let target_e = evaluate_energy_staged(
                            model, &cur, bbox, margin, gap, keepouts, proximity, block_map, &ctx, final_weights,
                        );
                        if target_e < seed_best_e {
                            seed_best_e = target_e;
                            seed_best = cur.clone();
                        }
                    }
                } else {
                    cur[mi] = prev;
                    if let Some((mj, prev_j)) = swapped_j { cur[mj] = prev_j; }
                }
            }
            for &mi in &movable {
                let fp = &model.footprints[cur[mi].fp_idx];
                let (nx, ny) = clamp_origin_to_board(cur[mi].x, cur[mi].y, cur[mi].rot, fp, bbox, margin);
                cur[mi].x = snap(nx, grid);
                cur[mi].y = snap(ny, grid);
            }
            let end_e = evaluate_energy_staged(
                model, &cur, bbox, margin, gap, keepouts, proximity, block_map, &ctx, final_weights,
            );
            if end_e < seed_best_e {
                seed_best_e = end_e;
                seed_best = cur;
            }
            (seed_best_e, seed_best)
        };

        let results: Vec<(f64, Vec<PlacedState>)> = if seeds <= 1 {
            (0..seeds).map(&run_one_seed).collect()
        } else {
            std::thread::scope(|s| {
                let handles: Vec<_> = (0..seeds)
                    .map(|seed_idx| {
                        let runner = &run_one_seed;
                        s.spawn(move || runner(seed_idx))
                    })
                    .collect();
                handles
                    .into_iter()
                    .filter_map(|h| h.join().ok())
                    .collect()
            })
        };
        for (seed_best_e, seed_best) in results {
            if seed_best_e < best_energy {
                best_energy = seed_best_e;
                best_state = seed_best;
            }
        }
        best_state
    }

    #[allow(clippy::too_many_arguments)]
    fn build_constructive_seed(
        model: &PcbSemanticModel,
        topology: &crate::pcb::placement_topology::PlacementTopology,
        order: &[(usize, FunctionalCluster)],
        bbox: &BoundingBox2D,
        margin: f64,
        grid: f64,
        gap: f64,
        allow_double_sided: bool,
        constraint_map: &HashMap<String, &PlacementConstraint>,
        block_map: &mut HashMap<String, FloorplanBlock>,
        use_auto_bsp: bool,
        dynamic_blocks: &mut Vec<FloorplanBlock>,
        keepouts: &[BoundingBox2D],
        rf_keepout_notes: &mut Vec<String>,
    ) -> Vec<PlacedState> {
        let cx = (bbox.min_x + bbox.max_x) * 0.5;
        let cy = (bbox.min_y + bbox.max_y) * 0.5;
        let mut states: Vec<PlacedState> = Vec::with_capacity(order.len());
        let mut placed_pads: HashMap<u32, Vec<(String, Point2D)>> = HashMap::new();
        let (mut conn_idx, mut led_idx, mut btn_idx) = (0usize, 0usize, 0usize);
        let mut bsp_synthesized = !use_auto_bsp;
        for &(fp_idx, cluster) in order {
            if !bsp_synthesized
                && !matches!(
                    cluster,
                    FunctionalCluster::MechanicalLocked
                        | FunctionalCluster::RfWirelessModule
                        | FunctionalCluster::EdgeConnector
                )
            {
                let blocks = synthesize_auto_floorplan_blocks_with_anchors(
                    model, topology, &states, bbox, margin,
                );
                for blk in &blocks {
                    for r in &blk.refs {
                        block_map.insert(r.to_uppercase(), blk.clone());
                    }
                }
                *dynamic_blocks = blocks;
                bsp_synthesized = true;
            }
            let fp = &model.footprints[fp_idx];
            let fp_has_tht = has_tht_pad(fp);
            let ref_u = fp.reference.to_uppercase();
            let c_opt = constraint_map.get(&ref_u).copied();

            if cluster == FunctionalCluster::MechanicalLocked {
                let is_hole = ref_u.starts_with('H') || ref_u.starts_with("MH") || fp.library_link.to_uppercase().contains("HOLE");
                if fp.locked || is_hole {
                    let explicit_xy = c_opt.filter(|c| c.x_mm.is_some() && c.y_mm.is_some());
                    let preserve_locked = fp.locked || explicit_xy.is_some();
                    let (rx, ry) = if let Some(c) = explicit_xy {
                        (c.x_mm.unwrap(), c.y_mm.unwrap())
                    } else {
                        clamp_origin_to_board(fp.x, fp.y, fp.rotation, fp, bbox, margin)
                    };
                    Self::record_pads(fp, rx, ry, fp.rotation, &mut placed_pads);
                    states.push(PlacedState {
                        fp_idx, cluster, x: rx, y: ry, rot: fp.rotation,
                        layer: fp.layer.clone(), locked: preserve_locked, rot_locked: preserve_locked,
                        edge_locked: preserve_locked, side_locked: true, has_tht: fp_has_tht || is_hole,
                        reason: if preserve_locked {
                            "Locked mechanical/mounting reference preserved.".to_string()
                        } else {
                            "Mounting hole queued for symmetric corner datum seating.".to_string()
                        },
                    });
                    // As soon as all MechanicalLocked items in Wave 0 are added, seat & lock mounting holes at the 4 symmetric corners!
                    let next_is_mech = order
                        .iter()
                        .skip(states.len())
                        .next()
                        .map_or(false, |(_, nc)| *nc == FunctionalCluster::MechanicalLocked);
                    if !next_is_mech {
                        let _ = seat_mounting_holes(model, &mut states, bbox, margin, grid, gap, keepouts);
                    }
                    continue;
                }
            }

            let mut target_layer = match c_opt.and_then(|c| c.side.as_deref()) {
                Some("bottom") | Some("B.Cu") if !fp_has_tht => "B.Cu".to_string(),
                Some("top") | Some("F.Cu") => "F.Cu".to_string(),
                _ if allow_double_sided && cluster == FunctionalCluster::DecouplingBypass && is_low_profile_smd_passive(fp) => "B.Cu".to_string(),
                _ => "F.Cu".to_string(),
            };
            let mut rot = c_opt.and_then(|c| c.rotation_deg).map(|d| normalize_cardinal(-d)).unwrap_or(0.0);
            let mut perimeter_resolved: Option<(f64, f64, f64, String)> = None;

            let (raw_x, raw_y, reason) = if let Some(c) = c_opt.filter(|c| c.x_mm.is_some() && c.y_mm.is_some()) {
                (c.x_mm.unwrap(), c.y_mm.unwrap(), "Explicit coordinate constraint applied.".to_string())
            } else if let Some(edge) = c_opt.and_then(|c| c.edge.as_deref()) {
                if let Some((px, py, pr)) = find_free_perimeter_slot(
                    model, fp, cluster, &target_layer, fp_has_tht, Some(&placed_pads),
                    &states, None, bbox, margin, gap, grid, keepouts, Some(edge), conn_idx,
                ) {
                    if c_opt.and_then(|c| c.rotation_deg).is_none() { rot = pr; }
                    perimeter_resolved = Some((px, py, rot, format!("Anchored cleanly to '{}' perimeter/corner.", edge)));
                }
                let (ex, ey, erot) = edge_anchor(edge, bbox, fp, margin);
                if c_opt.and_then(|c| c.rotation_deg).is_none() && perimeter_resolved.is_none() { rot = erot; }
                (ex, ey, format!("Anchored to '{}' edge per floorplan constraint.", edge))
            } else if let Some(blk) = block_map.get(&ref_u) {
                (blk.region_x_mm + blk.width_mm * 0.5, blk.region_y_mm + blk.height_mm * 0.5, format!("Assigned to functional block '{}'.", blk.name))
            } else {
                match cluster {
                    FunctionalCluster::RfWirelessModule => {
                        if let Some((px, py, pr)) = find_free_perimeter_slot(
                            model, fp, cluster, &target_layer, fp_has_tht, Some(&placed_pads),
                            &states, None, bbox, margin, gap, grid, keepouts, Some("top"), 0,
                        ) {
                            rot = pr;
                            perimeter_resolved = Some((px, py, pr, "RF module anchored to perimeter corner for antenna clearance.".to_string()));
                        }
                        let (ex, ey, erot) = edge_anchor("top", bbox, fp, 0.8);
                        if perimeter_resolved.is_none() { rot = erot; }
                        rf_keepout_notes.push(format!("{} anchored to board perimeter; keep copper clear under antenna.", fp.reference));
                        (ex, ey, "RF module anchored to board perimeter for antenna clearance.".to_string())
                    }
                    FunctionalCluster::EdgeConnector => {
                        if fp.is_board_edge_cutout {
                            target_layer = "B.Cu".to_string();
                        }
                        let mut probe_fp = fp.clone();
                        probe_fp.layer = target_layer.clone();
                        // Choose preferred edge from connected IC pin centroid relative to board center
                        let cent = Self::net_centroid(&probe_fp, &placed_pads, false, Point2D { x: cx, y: cy });
                        let dx = cent.x - cx;
                        let dy = cent.y - cy;
                        let edge = if dx.abs() < 0.5 && dy.abs() < 0.5 {
                            ["left", "right", "bottom", "top"][conn_idx % 4]
                        } else if (dx / bbox.width().max(1.0)).abs() >= (dy / bbox.height().max(1.0)).abs() {
                            if dx < 0.0 { "left" } else { "right" }
                        } else if dy < 0.0 {
                            "top"
                        } else {
                            "bottom"
                        };
                        if let Some((px, py, pr)) = find_free_perimeter_slot(
                            model, &probe_fp, cluster, &target_layer, fp_has_tht, Some(&placed_pads),
                            &states, None, bbox, margin, gap, grid, keepouts, Some(edge), conn_idx,
                        ) {
                            rot = pr;
                            perimeter_resolved = Some((px, py, pr, format!("Connector placed at pin-affinity {} perimeter slot.", edge)));
                        }
                        conn_idx += 1;
                        let (ex, ey, erot) = edge_anchor(edge, bbox, &probe_fp, margin);
                        if perimeter_resolved.is_none() { rot = erot; }
                        (ex, ey, format!("Edge connector anchored to {} perimeter edge.", edge))
                    }
                    FunctionalCluster::CoreDigitalMcu => (cx, cy, "Core MCU centered for balanced radial fanout.".to_string()),
                    FunctionalCluster::UserButton => {
                        let cent = Self::net_centroid(fp, &placed_pads, false, Point2D { x: cx, y: cy + 8.0 });
                        let off = ((btn_idx as f64) - 1.5) * (fp.courtyard_width.max(4.0) + 1.8);
                        btn_idx += 1;
                        let ideal_y = (cent.y + fp.courtyard_length * 0.5 + 4.0)
                            .min(bbox.max_y - margin - fp.courtyard_length * 0.5 - 0.8);
                        (snap(cent.x + off * 0.45, grid), snap(ideal_y, grid), "User switch placed near connected driver cluster.".to_string())
                    }
                    FunctionalCluster::IndicatorLed => {
                        let cent = Self::net_centroid(fp, &placed_pads, false, Point2D { x: cx, y: bbox.min_y + margin + 3.0 });
                        let off = ((led_idx as f64) - 1.0) * (fp.courtyard_width.max(2.0) + 1.0);
                        led_idx += 1;
                        (snap(cent.x + off * 0.35, grid), snap(cent.y, grid), "Indicator LED placed on grid near driving net.".to_string())
                    }
                    _ => {
                        let cent = Self::net_centroid(fp, &placed_pads, cluster == FunctionalCluster::DecouplingBypass, Point2D { x: cx, y: cy });
                        (cent.x, cent.y, "Connectivity-weighted constructive placement.".to_string())
                    }
                }
            };

            let rf_perimeter_ok = perimeter_resolved.is_some();
            let (fx, fy, final_reason) = if let Some((px, py, pr, pr_reason)) = perimeter_resolved {
                rot = pr;
                (px, py, pr_reason)
            } else if matches!(cluster, FunctionalCluster::EdgeConnector | FunctionalCluster::RfWirelessModule) {
                // External I/O connectors & RF modules must stay strictly anchored on the board perimeter
                // (never fallback into board interior find_free_slot); legalizer/expansion handles any tight edges.
                (raw_x, raw_y, reason)
            } else {
                if c_opt.and_then(|c| c.rotation_deg).is_none() && !is_perimeter_component(cluster) {
                    let mut best_r = rot;
                    let mut best_c = f64::INFINITY;
                    for &cand_r in &[0.0, 90.0, 180.0, 270.0] {
                        let c = Self::local_pad_hpwl(fp, raw_x, raw_y, cand_r, &placed_pads);
                        if c < best_c { best_c = c; best_r = cand_r; }
                    }
                    rot = best_r;
                }
                let (cx0, cy0) = clamp_origin_to_board(raw_x, raw_y, rot, fp, bbox, margin);
                let mut slot = find_free_slot(model, fp, cx0, cy0, rot, &target_layer, fp_has_tht, &states, bbox, margin, gap, grid, keepouts);
                if slot.is_none() && allow_double_sided && target_layer == "F.Cu" && is_low_profile_smd_passive(fp) {
                    if let Some(bs) = find_free_slot(model, fp, cx0, cy0, rot, "B.Cu", false, &states, bbox, margin, gap, grid, keepouts) {
                        target_layer = "B.Cu".to_string();
                        slot = Some(bs);
                    }
                }
                let (sx, sy) = slot.unwrap_or((snap(cx0, grid), snap(cy0, grid)));
                (sx, sy, reason)
            };
            Self::record_pads(fp, fx, fy, rot, &mut placed_pads);
            states.push(PlacedState {
                fp_idx, cluster, x: fx, y: fy, rot,
                layer: target_layer,
                locked: c_opt.map_or(false, |c| c.x_mm.is_some() && c.y_mm.is_some()),
                rot_locked: c_opt.and_then(|c| c.rotation_deg).is_some()
                    || cluster == FunctionalCluster::RfWirelessModule,
                edge_locked: c_opt.and_then(|c| c.edge.as_deref()).is_some()
                    || (cluster == FunctionalCluster::RfWirelessModule && rf_perimeter_ok),
                side_locked: c_opt.and_then(|c| c.side.as_deref()).is_some(),
                has_tht: fp_has_tht, reason: final_reason,
            });
        }
        states
    }

    fn local_pad_hpwl(fp: &FootprintSemantic, rx: f64, ry: f64, rot: f64, placed: &HashMap<u32, Vec<(String, Point2D)>>) -> f64 {
        let rad = rot.to_radians();
        let (cos, sin) = (rad.cos(), rad.sin());
        let mut cost = 0.0;
        for pad in &fp.pads {
            if pad.net_id == 0 { continue; }
            let w = net_hpwl_weight(&pad.net_name);
            if w <= 0.0 { continue; }
            let p = Point2D { x: rx + pad.rel_x * cos - pad.rel_y * sin, y: ry + pad.rel_x * sin + pad.rel_y * cos };
            if let Some(targets) = placed.get(&pad.net_id) {
                for (_, tp) in targets { cost += ((p.x - tp.x).abs() + (p.y - tp.y).abs()) * w; }
            }
        }
        cost
    }

    fn net_centroid(fp: &FootprintSemantic, placed: &HashMap<u32, Vec<(String, Point2D)>>, is_decap: bool, fallback: Point2D) -> Point2D {
        if is_decap {
            let mut pwr_pt: Option<(String, Point2D)> = None;
            let mut gnd_net_id: Option<u32> = None;
            for pad in &fp.pads {
                if pad.net_id == 0 { continue; }
                if is_gnd_pour_net(&pad.net_name) {
                    gnd_net_id = Some(pad.net_id);
                } else if pwr_pt.is_none() && (is_power_rail_net(&pad.net_name) || !is_gnd_pour_net(&pad.net_name)) {
                    if let Some(targets) = placed.get(&pad.net_id) {
                        if let Some((ic_ref, pt)) = targets.iter().find(|(r, _)| r.starts_with('U')) {
                            pwr_pt = Some((ic_ref.clone(), *pt));
                        }
                    }
                }
            }
            if let Some((ic_ref, p_pt)) = pwr_pt {
                if let Some(gid) = gnd_net_id {
                    if let Some(gnd_targets) = placed.get(&gid) {
                        if let Some((_, g_pt)) = gnd_targets
                            .iter()
                            .filter(|(r, _)| r == &ic_ref)
                            .min_by(|a, b| p_pt.dist(a.1).total_cmp(&p_pt.dist(b.1)))
                        {
                            return Point2D {
                                x: (p_pt.x + g_pt.x) * 0.5,
                                y: (p_pt.y + g_pt.y) * 0.5,
                            };
                        }
                    }
                }
                return p_pt;
            }
        }
        let (mut sx, mut sy, mut ws) = (0.0, 0.0, 0.0);
        for pad in &fp.pads {
            if pad.net_id == 0 { continue; }
            let w = net_hpwl_weight(&pad.net_name);
            if w <= 0.0 { continue; }
            if let Some(targets) = placed.get(&pad.net_id) {
                for (_, pt) in targets { sx += pt.x * w; sy += pt.y * w; ws += w; }
            }
        }
        if ws > 0.05 { Point2D { x: sx / ws, y: sy / ws } } else { fallback }
    }

    fn record_pads(fp: &FootprintSemantic, rx: f64, ry: f64, rot: f64, map: &mut HashMap<u32, Vec<(String, Point2D)>>) {
        let rad = rot.to_radians();
        let (cos, sin) = (rad.cos(), rad.sin());
        for pad in &fp.pads {
            if pad.net_id > 0 {
                map.entry(pad.net_id).or_default().push((
                    fp.reference.clone(),
                    Point2D { x: rx + pad.rel_x * cos - pad.rel_y * sin, y: ry + pad.rel_x * sin + pad.rel_y * cos },
                ));
            }
        }
    }
}

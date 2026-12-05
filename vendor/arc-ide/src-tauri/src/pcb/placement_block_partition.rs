//! Generalized Functional-Block Spatial Partitioning & Parallel Section Refinement.
//!
//! Scales PCB placement linearly to large multi-block designs (500 to 10,000+ components)
//! with zero hardcoded component or net rules:
//! 1. Groups components into functional sections from `schematic_groups` (or automatic
//!    non-power signal-net connected components when no explicit groups exist).
//! 2. Computes each section's spatial bounding box and schedules non-overlapping sections
//!    into parallel waves using greedy interval/box coloring.
//! 3. Refines each wave's disjoint sections concurrently across CPU cores via
//!    `std::thread::scope`, strictly bounded within each section's private sub-box so
//!    parallel workers are mathematically collision-free and merge deterministically.

use std::collections::{HashMap, HashSet};

use crate::pcb::geometry::BoundingBox2D;
use crate::pcb::model::PcbSemanticModel;
use crate::pcb::placement_compactor::optimize_decoupling_loops_with_groups;
use crate::pcb::placement_legalizer::{is_state_legal, PlacedState};
use crate::pcb::placement_pin_sides::pack_passives_to_pin_sides_with_groups;
use crate::pcb::placement_rules::{
    courtyard_box, is_gnd_pour_net, is_perimeter_component, is_power_rail_net, FunctionalCluster,
};

struct SectionBlock {
    members: Vec<usize>,
    sub_bbox: BoundingBox2D,
    refs: Vec<String>,
}

fn boxes_disjoint(a: &BoundingBox2D, b: &BoundingBox2D, pad: f64) -> bool {
    a.max_x + pad <= b.min_x
        || b.max_x + pad <= a.min_x
        || a.max_y + pad <= b.min_y
        || b.max_y + pad <= a.min_y
}

/// Builds functional sections from explicit `schematic_groups` or automatic signal-net connectivity.
fn build_functional_sections(
    model: &PcbSemanticModel,
    states: &[PlacedState],
    bbox: &BoundingBox2D,
    schematic_groups: &[Vec<String>],
) -> Vec<SectionBlock> {
    let n = states.len();
    let mut raw_groups: Vec<Vec<usize>> = Vec::new();

    if !schematic_groups.is_empty() {
        let mut ref_to_si: HashMap<String, usize> = HashMap::with_capacity(n);
        for (si, st) in states.iter().enumerate() {
            ref_to_si.insert(
                model.footprints[st.fp_idx].reference.trim().to_ascii_uppercase(),
                si,
            );
        }
        let mut assigned = vec![false; n];
        for grp in schematic_groups {
            let mut members = Vec::new();
            for r in grp {
                if let Some(&si) = ref_to_si.get(&r.trim().to_ascii_uppercase()) {
                    if !assigned[si] && states[si].cluster != FunctionalCluster::MechanicalLocked {
                        assigned[si] = true;
                        members.push(si);
                    }
                }
            }
            if members.len() >= 3 {
                raw_groups.push(members);
            }
        }
    } else {
        // Automatic graph-based partitioning over dedicated signal nets (ignoring global power/GND)
        let mut net_members: HashMap<u32, Vec<usize>> = HashMap::new();
        for (si, st) in states.iter().enumerate() {
            if st.cluster == FunctionalCluster::MechanicalLocked {
                continue;
            }
            let fp = &model.footprints[st.fp_idx];
            let mut seen = HashSet::new();
            for p in &fp.pads {
                if p.net_id > 1
                    && !is_gnd_pour_net(&p.net_name)
                    && !is_power_rail_net(&p.net_name)
                    && seen.insert(p.net_id)
                {
                    net_members.entry(p.net_id).or_default().push(si);
                }
            }
        }
        let mut adj: Vec<Vec<usize>> = vec![Vec::new(); n];
        for members in net_members.values() {
            if members.len() < 2 || members.len() > 8 {
                continue;
            }
            for &a in members {
                for &b in members {
                    if a != b {
                        adj[a].push(b);
                    }
                }
            }
        }
        let mut visited = vec![false; n];
        for start in 0..n {
            if visited[start] || adj[start].is_empty() {
                continue;
            }
            let mut stack = vec![start];
            visited[start] = true;
            let mut comp = Vec::new();
            while let Some(u) = stack.pop() {
                comp.push(u);
                if comp.len() >= 48 {
                    break;
                }
                for &v in &adj[u] {
                    if !visited[v] {
                        visited[v] = true;
                        stack.push(v);
                    }
                }
            }
            if comp.len() >= 3 {
                raw_groups.push(comp);
            }
        }
    }

    let mut sections = Vec::with_capacity(raw_groups.len());
    for members in raw_groups {
        let mut min_x = f64::INFINITY;
        let mut max_x = f64::NEG_INFINITY;
        let mut min_y = f64::INFINITY;
        let mut max_y = f64::NEG_INFINITY;
        let mut refs = Vec::with_capacity(members.len());
        for &si in &members {
            let fp = &model.footprints[states[si].fp_idx];
            let cb = courtyard_box(states[si].x, states[si].y, states[si].rot, fp);
            min_x = min_x.min(cb.min_x);
            max_x = max_x.max(cb.max_x);
            min_y = min_y.min(cb.min_y);
            max_y = max_y.max(cb.max_y);
            refs.push(fp.reference.trim().to_ascii_uppercase());
        }
        if !min_x.is_finite() {
            continue;
        }
        let sub_bbox = BoundingBox2D {
            min_x: (min_x - 1.5).max(bbox.min_x),
            max_x: (max_x + 1.5).min(bbox.max_x),
            min_y: (min_y - 1.5).max(bbox.min_y),
            max_y: (max_y + 1.5).min(bbox.max_y),
        };
        sections.push(SectionBlock {
            members,
            sub_bbox,
            refs,
        });
    }
    sections
}

/// Refines spatially disjoint functional blocks concurrently across CPU cores.
/// Each thread operates exclusively on its section's movable interior members while treating
/// all external components as immutable obstacles, guaranteeing zero collisions on merge.
#[allow(clippy::too_many_arguments)]
pub(crate) fn refine_disjoint_blocks_parallel(
    model: &PcbSemanticModel,
    states: &mut [PlacedState],
    bbox: &BoundingBox2D,
    margin: f64,
    grid: f64,
    gap: f64,
    keepouts: &[BoundingBox2D],
    schematic_groups: &[Vec<String>],
) -> usize {
    let workers = std::thread::available_parallelism()
        .map(|n| n.get() / 2)
        .unwrap_or(2)
        .clamp(1, 4);
    if workers <= 1 || states.len() < 16 {
        return 0;
    }

    let sections = build_functional_sections(model, states, bbox, schematic_groups);
    if sections.len() < 2 {
        return 0;
    }

    // Greedy graph-coloring into waves of mutually spatially disjoint section blocks
    let mut waves: Vec<Vec<usize>> = Vec::new();
    let sep_pad = gap.max(0.5) + 1.25;
    for (idx, sec) in sections.iter().enumerate() {
        let mut placed_wave = false;
        for wave in &mut waves {
            let disjoint = wave
                .iter()
                .all(|&other| boxes_disjoint(&sec.sub_bbox, &sections[other].sub_bbox, sep_pad));
            if disjoint {
                wave.push(idx);
                placed_wave = true;
                break;
            }
        }
        if !placed_wave {
            waves.push(vec![idx]);
        }
    }

    let mut total_moves = 0usize;
    for wave in waves {
        // Only fork threads when the wave actually has >= 2 disjoint blocks to run in parallel
        if wave.len() < 2 {
            continue;
        }
        let snapshot: Vec<PlacedState> = states.to_vec();
        let wave_updates: Vec<(usize, PlacedState)> = std::thread::scope(|scope| {
            let mut handles = Vec::with_capacity(wave.len());
            for sec_idx in wave {
                let sec = &sections[sec_idx];
                let snap_ref = &snapshot;
                handles.push(scope.spawn(move || {
                    let member_set: HashSet<usize> = sec.members.iter().copied().collect();
                    let mut local_states = snap_ref.to_vec();
                    // Lock every component outside this section so the worker only refines its own block
                    for (si, st) in local_states.iter_mut().enumerate() {
                        if !member_set.contains(&si) || is_perimeter_component(st.cluster) {
                            st.locked = true;
                        }
                    }
                    let local_groups = vec![sec.refs.clone()];
                    let _ = optimize_decoupling_loops_with_groups(
                        model,
                        &mut local_states,
                        &sec.sub_bbox,
                        0.2,
                        grid,
                        gap,
                        keepouts,
                        &local_groups,
                    );
                    let _ = pack_passives_to_pin_sides_with_groups(
                        model,
                        &mut local_states,
                        &sec.sub_bbox,
                        0.2,
                        grid,
                        gap,
                        keepouts,
                        &local_groups,
                    );
                    let mut diffs = Vec::new();
                    for &si in &sec.members {
                        let orig = &snap_ref[si];
                        let next = &local_states[si];
                        if !orig.locked
                            && ((next.x - orig.x).abs() > 0.05
                                || (next.y - orig.y).abs() > 0.05
                                || (next.rot - orig.rot).abs() > 0.5)
                        {
                            let mut restored = next.clone();
                            restored.locked = orig.locked;
                            diffs.push((si, restored));
                        }
                    }
                    diffs
                }));
            }
            let mut merged = Vec::new();
            for h in handles {
                if let Ok(diffs) = h.join() {
                    merged.extend(diffs);
                }
            }
            merged
        });

        // Deterministic guarded commit back to global `states`
        for (si, cand) in wave_updates {
            if is_state_legal(model, &cand, si, states, bbox, margin, gap, keepouts) {
                states[si] = cand;
                total_moves += 1;
            }
        }
    }
    total_moves
}

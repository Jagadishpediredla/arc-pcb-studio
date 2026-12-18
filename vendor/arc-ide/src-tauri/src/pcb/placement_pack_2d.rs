//! Generalized 2D Rectangle Frontier Compression & Tight Space-Optimized Board Sizing.
//! Operates strictly on arbitrary schematics/PCBs with zero circuit-specific rules:
//! compacts movable interior courtyard rectangles toward top-left & core gravity while
//! protecting perimeter UI/IO banks, decoupling loops, and mechanical mounting holes.

use crate::pcb::geometry::{BoardGeometryEngine, BoundingBox2D};
use crate::pcb::model::{FootprintSemantic, PcbSemanticModel, Point2D};
use crate::pcb::placement_legalizer::{is_state_legal, PlacedState};
use crate::pcb::placement_profile::PlacementDensityMode;
use crate::pcb::placement_rules::{
    body_box, classify_footprint, courtyard_box, infer_perimeter_edge,
    is_decoupling_bypass_capacitor, is_perimeter_component, snap, FunctionalCluster,
};
use std::collections::HashMap;
use std::time::{Duration, Instant};

fn is_signal_net(name: &str) -> bool {
    let u = name.trim().to_ascii_uppercase();
    !u.is_empty()
        && !matches!(u.as_str(), "GND" | "AGND" | "DGND" | "PGND" | "VSS" | "NC")
        && !u.starts_with("UNCONNECTED")
}

fn world_pad_xy(fp: &FootprintSemantic, st: &PlacedState, pad_idx: usize) -> Point2D {
    let p = &fp.pads[pad_idx];
    let rad = (-st.rot).to_radians();
    let (c, s) = (rad.cos(), rad.sin());
    Point2D {
        x: st.x + p.rel_x * c - p.rel_y * s,
        y: st.y + p.rel_x * s + p.rel_y * c,
    }
}

fn build_signal_net_index(model: &PcbSemanticModel, states: &[PlacedState]) -> HashMap<u32, Vec<(usize, usize)>> {
    let mut idx: HashMap<u32, Vec<(usize, usize)>> = HashMap::new();
    for (si, st) in states.iter().enumerate() {
        for (pi, p) in model.footprints[st.fp_idx].pads.iter().enumerate() {
            if p.net_id > 0 && is_signal_net(&p.net_name) {
                idx.entry(p.net_id).or_default().push((si, pi));
            }
        }
    }
    idx
}

fn eval_local_hpwl(
    model: &PcbSemanticModel,
    states: &[PlacedState],
    net_index: &HashMap<u32, Vec<(usize, usize)>>,
    si: usize,
    cand: &PlacedState,
) -> (Point2D, f64, f64) {
    let fp = &model.footprints[cand.fp_idx];
    let (mut sx, mut sy, mut sw, mut hpwl) = (0.0_f64, 0.0_f64, 0.0_f64, 0.0_f64);
    for (pi, p) in fp.pads.iter().enumerate() {
        if p.net_id == 0 || !is_signal_net(&p.net_name) {
            continue;
        }
        let Some(peers) = net_index.get(&p.net_id) else { continue; };
        if peers.len() < 2 {
            continue;
        }
        let wp = world_pad_xy(fp, cand, pi);
        let (mut bx0, mut by0, mut bx1, mut by1) = (wp.x, wp.y, wp.x, wp.y);
        let (mut px, mut py, mut pc) = (0.0_f64, 0.0_f64, 0.0_f64);
        for &(oi, opi) in peers {
            if oi == si {
                continue;
            }
            let op = world_pad_xy(&model.footprints[states[oi].fp_idx], &states[oi], opi);
            bx0 = bx0.min(op.x);
            by0 = by0.min(op.y);
            bx1 = bx1.max(op.x);
            by1 = by1.max(op.y);
            px += op.x;
            py += op.y;
            pc += 1.0;
        }
        if pc > 0.0 {
            let weight = if peers.len() <= 3 { 1.35 } else { 0.7 };
            hpwl += ((bx1 - bx0) + (by1 - by0)) * weight;
            sx += (px / pc) * weight;
            sy += (py / pc) * weight;
            sw += weight;
        }
    }
    let anchor = if sw > 0.05 {
        Point2D { x: sx / sw, y: sy / sw }
    } else {
        Point2D { x: cand.x, y: cand.y }
    };
    (anchor, sw, hpwl)
}

fn can_compact_interior(fp: &FootprintSemantic, st: &PlacedState) -> bool {
    !st.locked
        && !st.edge_locked
        && !is_perimeter_component(st.cluster)
        && st.cluster != FunctionalCluster::MechanicalLocked
        && !is_decoupling_bypass_capacitor(fp, st.cluster)
}

/// 2D Rectangle Frontier Compression: sweeps movable interior components tightly toward
/// core gravity and net anchors so dead whitespace collapses without disturbing perimeter banks.
#[allow(clippy::too_many_arguments)]
pub(crate) fn compact_interior_rectangles_2d(
    model: &PcbSemanticModel,
    states: &mut [PlacedState],
    bbox: &BoundingBox2D,
    margin: f64,
    grid: f64,
    gap: f64,
    keepouts: &[BoundingBox2D],
    density: PlacementDensityMode,
) -> usize {
    if density == PlacementDensityMode::Relaxed || states.len() < 4 {
        return 0;
    }
    let step = grid.clamp(0.25, 0.5);
    let t0 = Instant::now();
    let budget = Duration::from_millis(320);
    let mut moved = 0usize;

    for pass in 0..2 {
        if t0.elapsed() >= budget {
            break;
        }
        let (mut cx_sum, mut cy_sum, mut cw) = (0.0_f64, 0.0_f64, 0.0_f64);
        let mut int_min_x = f64::INFINITY;
        let mut int_min_y = f64::INFINITY;
        for st in states.iter() {
            if is_perimeter_component(st.cluster) || st.cluster == FunctionalCluster::MechanicalLocked {
                continue;
            }
            let cb = courtyard_box(st.x, st.y, st.rot, &model.footprints[st.fp_idx]);
            int_min_x = int_min_x.min(cb.min_x);
            int_min_y = int_min_y.min(cb.min_y);
            let w = if st.cluster == FunctionalCluster::CoreDigitalMcu || st.cluster == FunctionalCluster::PowerRegulation {
                2.5
            } else {
                1.0
            };
            cx_sum += ((cb.min_x + cb.max_x) * 0.5) * w;
            cy_sum += ((cb.min_y + cb.max_y) * 0.5) * w;
            cw += w;
        }
        let core = if cw > 0.1 {
            Point2D { x: cx_sum / cw, y: cy_sum / cw }
        } else {
            Point2D { x: bbox.min_x + bbox.width() * 0.5, y: bbox.min_y + bbox.height() * 0.5 }
        };
        let tl_origin = Point2D {
            x: if int_min_x.is_finite() { int_min_x } else { bbox.min_x + margin + 4.0 },
            y: if int_min_y.is_finite() { int_min_y } else { bbox.min_y + margin + 4.0 },
        };

        let net_index = build_signal_net_index(model, states);
        let mut order: Vec<(usize, f64)> = (0..states.len())
            .filter(|&i| can_compact_interior(&model.footprints[states[i].fp_idx], &states[i]))
            .map(|i| {
                let cb = courtyard_box(states[i].x, states[i].y, states[i].rot, &model.footprints[states[i].fp_idx]);
                let key = if pass == 0 {
                    // Top-left skyline order first
                    (cb.min_y - tl_origin.y) * 1.2 + (cb.min_x - tl_origin.x) * 0.8
                } else {
                    // Outer frontier compression descending from bottom-right corners
                    -(cb.max_y - tl_origin.y) - 0.85 * (cb.max_x - tl_origin.x)
                };
                (i, key)
            })
            .collect();
        order.sort_by(|a, b| a.1.total_cmp(&b.1));

        let mut pass_moves = 0usize;
        for (si, _) in order {
            if t0.elapsed() >= budget {
                break;
            }
            let fp = &model.footprints[states[si].fp_idx];
            if states[si].cluster == FunctionalCluster::CoreDigitalMcu && fp.pads.len() >= 16 {
                continue;
            }
            let (anchor, sw, cur_hpwl) = eval_local_hpwl(model, states, &net_index, si, &states[si]);
            let target = if pass == 0 {
                if sw > 0.05 {
                    Point2D { x: anchor.x * 0.65 + tl_origin.x * 0.35, y: anchor.y * 0.65 + tl_origin.y * 0.35 }
                } else {
                    tl_origin
                }
            } else if sw > 0.05 {
                Point2D { x: anchor.x * 0.72 + core.x * 0.28, y: anchor.y * 0.72 + core.y * 0.28 }
            } else {
                core
            };

            let dx_tot = target.x - states[si].x;
            let dy_tot = target.y - states[si].y;
            if dx_tot.hypot(dy_tot) < step * 1.2 {
                continue;
            }

            let cur_dist = dx_tot.hypot(dy_tot);
            let mut best_cand: Option<(f64, PlacedState)> = None;
            let rots: &[f64] = if states[si].rot_locked || pass == 0 || fp.pads.len() > 8 {
                &[states[si].rot]
            } else {
                &[states[si].rot, 0.0, 90.0, 180.0, 270.0]
            };

            'search: for &frac in &[0.85_f64, 0.60, 0.40, 0.25] {
                let dx = snap((dx_tot * frac).clamp(-10.0, 10.0), step);
                let dy = snap((dy_tot * frac).clamp(-10.0, 10.0), step);
                for (px, py) in [(dx, dy), (0.0, dy), (dx, 0.0)] {
                    if px.abs() < step * 0.5 && py.abs() < step * 0.5 {
                        continue;
                    }
                    for &rot in rots {
                        let mut cand = states[si].clone();
                        cand.x = snap(states[si].x + px, step);
                        cand.y = snap(states[si].y + py, step);
                        cand.rot = rot;
                        let nd = (target.x - cand.x).hypot(target.y - cand.y);
                        if nd + step * 0.35 >= cur_dist {
                            continue;
                        }
                        if sw > 0.05 {
                            let (_, _, ch) = eval_local_hpwl(model, states, &net_index, si, &cand);
                            if ch > cur_hpwl + 0.35 {
                                continue;
                            }
                            if !is_state_legal(model, &cand, si, states, bbox, margin, gap, keepouts) {
                                continue;
                            }
                            let score = nd + (ch - cur_hpwl) * 0.45;
                            if best_cand.as_ref().map_or(true, |(bs, _)| score < *bs) {
                                best_cand = Some((score, cand));
                                if ch <= cur_hpwl && rot == states[si].rot && frac >= 0.60 {
                                    break 'search;
                                }
                            }
                        } else if is_state_legal(model, &cand, si, states, bbox, margin, gap, keepouts) {
                            best_cand = Some((nd, cand));
                            break 'search;
                        }
                    }
                }
            }
            if let Some((_, win)) = best_cand {
                states[si] = win;
                moved += 1;
                pass_moves += 1;
            }
        }
        if pass_moves == 0 {
            break;
        }
    }
    moved
}

/// Computes minimal packable `(tight_w, tight_h)` directly from compacted interior courtyard rectangle
/// plus required perimeter connector/button/RF depth and corner mounting-hole clearance.
pub(crate) fn compute_tight_rectangle_packed_board_size(
    model: &PcbSemanticModel,
    margin: f64,
    gap: f64,
    density: PlacementDensityMode,
) -> Option<(f64, f64)> {
    let bb = BoardGeometryEngine::audit_board_outline(model).bounding_box;
    let cur_w = bb.width();
    let cur_h = bb.height();
    if cur_w < 16.0 || cur_h < 14.0 || model.footprints.is_empty() {
        return None;
    }

    let mut int_min_x = f64::INFINITY;
    let mut int_max_x = f64::NEG_INFINITY;
    let mut int_min_y = f64::INFINITY;
    let mut int_max_y = f64::NEG_INFINITY;
    let mut top_span = 0.0_f64;
    let mut bot_span = 0.0_f64;
    let mut left_span = 0.0_f64;
    let mut right_span = 0.0_f64;
    let mut top_band = 0.0_f64;
    let mut bot_band = 0.0_f64;
    let mut left_band = 0.0_f64;
    let mut right_band = 0.0_f64;
    let mut hole_dia = 0.0_f64;
    let mut hole_count = 0usize;

    for fp in &model.footprints {
        if fp.exclude_from_pos_or_bom {
            continue;
        }
        let cl = classify_footprint(fp);
        let cb = courtyard_box(fp.x, fp.y, fp.rotation, fp);
        match cl {
            FunctionalCluster::MechanicalLocked => {
                hole_dia = hole_dia.max(cb.width().max(cb.height()));
                hole_count += 1;
            }
            FunctionalCluster::RfWirelessModule => {
                let pb = body_box(fp.x, fp.y, fp.rotation, fp);
                top_span += pb.width() + gap + 0.5;
                int_min_x = int_min_x.min(pb.min_x.max(bb.min_x));
                int_max_x = int_max_x.max(pb.max_x.min(bb.max_x));
                int_min_y = int_min_y.min(pb.min_y.max(bb.min_y));
                int_max_y = int_max_y.max(pb.max_y);
            }
            FunctionalCluster::UserButton => {
                bot_span += cb.width() + gap + 0.8;
                bot_band = bot_band.max(cb.height());
            }
            FunctionalCluster::EdgeConnector => {
                match infer_perimeter_edge(fp, cl, fp.x, fp.y, fp.rotation, &fp.layer, &bb) {
                    "top" => {
                        top_span += cb.width() + gap + 0.8;
                        top_band = top_band.max(cb.height());
                    }
                    "bottom" => {
                        bot_span += cb.width() + gap + 0.8;
                        bot_band = bot_band.max(cb.height());
                    }
                    "left" => {
                        left_span += cb.height() + gap + 0.8;
                        left_band = left_band.max(cb.width());
                    }
                    _ => {
                        right_span += cb.height() + gap + 0.8;
                        right_band = right_band.max(cb.width());
                    }
                }
            }
            _ => {
                int_min_x = int_min_x.min(cb.min_x);
                int_max_x = int_max_x.max(cb.max_x);
                int_min_y = int_min_y.min(cb.min_y);
                int_max_y = int_max_y.max(cb.max_y);
            }
        }
    }

    if !int_min_x.is_finite() || !int_min_y.is_finite() {
        return None;
    }

    let total_pads: usize = model.footprints.iter().map(|f| f.pads.len()).sum();
    let via_extra = if model.footprints.len() >= 75 || total_pads >= 240 {
        4.5
    } else if model.footprints.len() >= 45 || total_pads >= 140 {
        2.0
    } else {
        0.0
    };
    let (slack_w, slack_h) = match density {
        PlacementDensityMode::Compact => (1.5 + via_extra, 1.5 + via_extra),
        PlacementDensityMode::Balanced => (2.5 + via_extra, 2.5 + via_extra),
        PlacementDensityMode::Relaxed => (5.0 + via_extra, 5.0 + via_extra),
    };
    let corner_keep = if hole_count > 0 { (hole_dia + margin + 0.5).max(5.5) } else { margin + 0.8 };
    let occ_w = (int_max_x - int_min_x).max(12.0);
    let occ_h = (int_max_y - int_min_y).max(12.0);

    let l_pad = if left_band > 0.0 { left_band + gap + margin + 0.8 } else { margin + 1.0 };
    let r_pad = if right_band > 0.0 { right_band + gap + margin + 0.8 } else { margin + 1.0 };
    let t_pad = if top_band > 0.0 { top_band + gap + margin + 0.8 } else { (int_min_y - bb.min_y).clamp(margin + 0.4, margin + 1.5) };
    let b_pad = if bot_band > 0.0 { bot_band + gap + margin + 0.8 } else { margin + 1.0 };

    let req_w = ((occ_w + l_pad + r_pad + slack_w)
        .max(2.0 * corner_keep + top_span + 1.0)
        .max(2.0 * corner_keep + bot_span + 1.0)
        * 2.0)
        .ceil()
        * 0.5;
    let req_h = ((occ_h + t_pad + b_pad + slack_h)
        .max(2.0 * corner_keep + left_span + 1.0)
        .max(2.0 * corner_keep + right_span + 1.0)
        * 2.0)
        .ceil()
        * 0.5;

    let tight_w = req_w.clamp(18.0, cur_w);
    let tight_h = req_h.clamp(16.0, cur_h);
    if (tight_w * tight_h) < (cur_w * cur_h) * 0.95 || (cur_w - tight_w) >= 3.0 || (cur_h - tight_h) >= 3.0 {
        Some((tight_w, tight_h))
    } else {
        None
    }
}

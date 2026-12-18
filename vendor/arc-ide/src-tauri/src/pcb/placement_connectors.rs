//! Corner & Perimeter Slot Placer for Edge Connectors, Headers, Switches, and RF Modules.
//! Guarantees that all connectors, pin headers, buttons, and RF antennas stay strictly along
//! board corners and perimeter edges (never floating into the interior) with zero overlaps.

use crate::pcb::geometry::BoundingBox2D;
use crate::pcb::model::{FootprintSemantic, PcbSemanticModel, Point2D};
use crate::pcb::placement_legalizer::PlacedState;
use crate::pcb::placement_rules::{
    best_edge_parallel_rotation, body_box, classify_footprint, compute_flush_edge_axis_coord,
    courtyard_box, courtyard_box_on_layer, footprint_fits_board_bounds, normalize_cardinal,
    perimeter_outward_inset, rotated_courtyard_center, round3, snap_inside,
    strict_board_origin_bounds, uses_body_flush_edge_alignment, FunctionalCluster,
};
use std::collections::HashMap;

#[derive(Clone, Copy)]
struct PerimeterCandidate {
    x: f64,
    y: f64,
    rot: f64,
    corner_bonus: f64,
    edge_pen: f64,
}

#[derive(Clone, Copy)]
struct PrecompPerimNeighbor {
    is_rf_mech: bool,
    box_inflated: BoundingBox2D,
}

#[allow(clippy::too_many_arguments)]
fn slot_fits_cleanly_precomp(
    fp: &FootprintSemantic,
    cl: FunctionalCluster,
    x: f64,
    y: f64,
    rot: f64,
    layer: &str,
    pre: &[PrecompPerimNeighbor],
    bbox: &BoundingBox2D,
    margin: f64,
    gap: f64,
    rf_mech_gap: f64,
    keepouts: &[BoundingBox2D],
) -> bool {
    if !footprint_fits_board_bounds(fp, cl, x, y, rot, layer, bbox, margin) {
        return false;
    }
    let raw = courtyard_box_on_layer(x, y, rot, layer, fp);
    if !keepouts.is_empty() && keepouts.iter().any(|k| raw.overlap_area(k).2 > 0.01) {
        return false;
    }
    let inflate_bb = |mut b: BoundingBox2D, pad: f64| -> BoundingBox2D {
        let h = pad * 0.5;
        b.min_x -= h;
        b.max_x += h;
        b.min_y -= h;
        b.max_y += h;
        b
    };
    let padded_base = inflate_bb(raw, gap);
    let padded_rf_mech = if cl == FunctionalCluster::RfWirelessModule {
        inflate_bb(raw, rf_mech_gap)
    } else {
        padded_base
    };
    for ex in pre {
        let padded = if ex.is_rf_mech { &padded_rf_mech } else { &padded_base };
        if padded.overlap_area(&ex.box_inflated).2 > 0.005 {
            return false;
        }
    }
    true
}

fn generate_perimeter_candidates(
    fp: &FootprintSemantic,
    bbox: &BoundingBox2D,
    margin: f64,
    grid: f64,
    preferred_edge: Option<&str>,
    prefer_corners: bool,
    dense_fallback: bool,
    allow_perpendicular: bool,
) -> Vec<PerimeterCandidate> {
    let cl = classify_footprint(fp);
    let body_flush = uses_body_flush_edge_alignment(fp, cl);
    let along_inset = if cl == FunctionalCluster::RfWirelessModule {
        let corner_clear = (margin + 0.5).max(2.35);
        let max_safe = (bbox.width().min(bbox.height()) * 0.35).max(0.8);
        corner_clear.min(max_safe)
    } else if dense_fallback {
        0.45_f64
    } else if cl == FunctionalCluster::EdgeConnector {
        1.5_f64.min((bbox.width().min(bbox.height()) * 0.12).max(0.8))
    } else {
        0.8_f64
    };
    let fine_step = if dense_fallback { grid.clamp(0.1, 0.25) } else { grid.clamp(0.25, 0.5) };
    let normal_snap = if cl == FunctionalCluster::EdgeConnector { grid.clamp(0.1, 0.25) } else { fine_step };
    let mut out = Vec::new();
    let edges: Vec<&str> = match preferred_edge.map(|s| s.trim().to_lowercase()).as_deref() {
        Some("left") => vec!["left", "top", "bottom", "right"],
        Some("right") => vec!["right", "bottom", "top", "left"],
        Some("top") => vec!["top", "left", "right", "bottom"],
        Some("bottom") => vec!["bottom", "left", "right", "top"],
        _ => vec!["left", "right", "top", "bottom"],
    };

    for (edge_idx, edge) in edges.into_iter().enumerate() {
        let edge_pen = if preferred_edge.is_some() && edge_idx > 0 { 1000.0 * (edge_idx as f64) } else { 0.0 };
        let r0 = best_edge_parallel_rotation(edge, fp);
        let mut rots: Vec<f64> = if fp.effective_mating_outward_local_deg().is_some() {
            vec![r0]
        } else {
            vec![r0, normalize_cardinal(r0 + 180.0)]
        };
        if allow_perpendicular && fp.effective_mating_outward_local_deg().is_none() {
            rots.push(normalize_cardinal(r0 + 90.0));
            rots.push(normalize_cardinal(r0 + 270.0));
        }

        for (ri, &rot) in rots.iter().enumerate() {
            let eff_inset = perimeter_outward_inset(fp, cl, margin);
            let (s_min_ox, s_max_ox, s_min_oy, s_max_oy) =
                strict_board_origin_bounds(rot, &fp.layer, fp, cl, bbox, eff_inset);
            let rel_along = if body_flush {
                body_box(0.0, 0.0, rot, fp)
            } else {
                courtyard_box(0.0, 0.0, rot, fp)
            };
            let rot_pen = if ri == 0 { 0.0 } else if ri == 1 { 0.35 } else { 4.5 };

            match edge {
                "left" | "right" => {
                    let fx = compute_flush_edge_axis_coord(edge, bbox, rot, &fp.layer, fp, cl, margin);
                    let snapped_fx = if body_flush { round3(fx) } else { snap_inside(fx, s_min_ox, s_max_ox, normal_snap) };
                    let min_oy = (bbox.min_y + along_inset - rel_along.min_y).max(s_min_oy);
                    let max_oy = (bbox.max_y - along_inset - rel_along.max_y).min(s_max_oy);
                    let y0 = min_oy.min(max_oy);
                    let y1 = min_oy.max(max_oy);
                    let span = (y1 - y0).max(0.0);
                    let steps = if dense_fallback {
                        ((span / 0.5).ceil() as usize).clamp(10, 64)
                    } else {
                        ((span / 1.0).ceil() as usize).clamp(6, 36)
                    };
                    for k in 0..=steps {
                        let t = k as f64 / (steps as f64);
                        let raw_y = y0 + span * t;
                        let bonus = if prefer_corners {
                            t.min(1.0 - t) * 2.2
                        } else {
                            (t - 0.5).abs() * 0.8
                        };
                        out.push(PerimeterCandidate {
                            x: snapped_fx,
                            y: snap_inside(raw_y, y0, y1, fine_step),
                            rot,
                            corner_bonus: bonus + rot_pen,
                            edge_pen,
                        });
                    }
                }
                _ => {
                    let fy = compute_flush_edge_axis_coord(edge, bbox, rot, &fp.layer, fp, cl, margin);
                    let snapped_fy = if body_flush { round3(fy) } else { snap_inside(fy, s_min_oy, s_max_oy, normal_snap) };
                    let min_ox = (bbox.min_x + along_inset - rel_along.min_x).max(s_min_ox);
                    let max_ox = (bbox.max_x - along_inset - rel_along.max_x).min(s_max_ox);
                    let x0 = min_ox.min(max_ox);
                    let x1 = min_ox.max(max_ox);
                    let span = (x1 - x0).max(0.0);
                    let steps = if dense_fallback {
                        ((span / 0.5).ceil() as usize).clamp(10, 64)
                    } else {
                        ((span / 1.0).ceil() as usize).clamp(6, 36)
                    };
                    for k in 0..=steps {
                        let t = k as f64 / (steps as f64);
                        let raw_x = x0 + span * t;
                        let bonus = if prefer_corners {
                            t.min(1.0 - t) * 2.2
                        } else {
                            (t - 0.5).abs() * 0.8
                        };
                        out.push(PerimeterCandidate {
                            x: snap_inside(raw_x, x0, x1, fine_step),
                            y: snapped_fy,
                            rot,
                            corner_bonus: bonus + rot_pen,
                            edge_pen,
                        });
                    }
                }
            }
        }
    }
    out
}

/// Finds the lowest-cost collision-free corner/perimeter slot for a connector, RF module, or button.
#[allow(clippy::too_many_arguments)]
pub(crate) fn find_free_perimeter_slot(
    model: &PcbSemanticModel,
    fp: &FootprintSemantic,
    cluster: FunctionalCluster,
    layer: &str,
    has_tht: bool,
    placed_pads: Option<&HashMap<u32, Vec<(String, Point2D)>>>,
    existing: &[PlacedState],
    skip_idx: Option<usize>,
    bbox: &BoundingBox2D,
    margin: f64,
    gap: f64,
    grid: f64,
    keepouts: &[BoundingBox2D],
    preferred_edge: Option<&str>,
    slot_seed_idx: usize,
) -> Option<(f64, f64, f64)> {
    // Detect if a sibling button or identical-footprint perimeter component is already placed
    // so repeating perimeter families (SW1/SW2/SW3, identical terminal blocks/connectors) stay
    // grouped on the SAME board edge with matching orientation instead of scattering around corners.
    let io_family_key = |f: &FootprintSemantic, cl: FunctionalCluster| -> Option<&'static str> {
        if cl == FunctionalCluster::UserButton {
            return Some("BUTTON");
        }
        if cl != FunctionalCluster::EdgeConnector {
            return None;
        }
        let u = format!("{} {}", f.library_link, f.value).to_ascii_uppercase();
        if u.contains("PINHEADER") || u.contains("PINSOCKET") || u.contains("SOCKETSTRIP")
            || u.contains("JUMPER") || u.contains("CONN_01X") || u.contains("CONN_02X")
            || u.contains("HEADER")
        {
            Some("PIN_HEADER")
        } else if u.contains("TERMINALBLOCK") || u.contains("PHOENIX") || u.contains("SCREW")
            || u.contains("TERMINAL")
        {
            Some("TERMINAL_BLOCK")
        } else if u.contains("JST") || u.contains("MOLEX") || u.contains("XH_") || u.contains("PH_") {
            Some("WIRE_BOARD_CONN")
        } else {
            None
        }
    };
    let my_io_fam = io_family_key(fp, cluster);
    let sibling_edge: Option<&'static str> = existing.iter().enumerate().find_map(|(i, ex)| {
        if skip_idx == Some(i) { return None; }
        let ex_fp = &model.footprints[ex.fp_idx];
        let ex_io_fam = io_family_key(ex_fp, ex.cluster);
        let same_family = (my_io_fam.is_some() && my_io_fam == ex_io_fam)
            || (cluster == FunctionalCluster::EdgeConnector
                && ex.cluster == FunctionalCluster::EdgeConnector
                && ex_fp.library_link == fp.library_link);
        if !same_family { return None; }
        let c = rotated_courtyard_center(ex.x, ex.y, ex.rot, ex_fp);
        let d_top = (c.y - bbox.min_y).abs();
        let d_bot = (bbox.max_y - c.y).abs();
        let d_left = (c.x - bbox.min_x).abs();
        let d_right = (bbox.max_x - c.x).abs();
        let m = d_top.min(d_bot).min(d_left).min(d_right);
        if (m - d_bot).abs() < 0.05 { Some("bottom") }
        else if (m - d_top).abs() < 0.05 { Some("top") }
        else if (m - d_left).abs() < 0.05 { Some("left") }
        else { Some("right") }
    });
    let default_edges = match cluster {
        FunctionalCluster::RfWirelessModule => ["top", "right", "left", "bottom"],
        FunctionalCluster::UserButton => ["bottom", "bottom", "bottom", "right"],
        _ => ["left", "right", "bottom", "top"],
    };
    // Sibling perimeter families (identical PinHeaders, TerminalBlocks, UserButtons) stay grouped on the SAME edge!
    let edge_hint = sibling_edge
        .or(preferred_edge)
        .or_else(|| Some(default_edges[slot_seed_idx % default_edges.len()]));
    let prefer_corners = matches!(cluster, FunctionalCluster::RfWirelessModule);
    let cx = (bbox.min_x + bbox.max_x) * 0.5;
    let cy = (bbox.min_y + bbox.max_y) * 0.5;
    let tiers: [(f64, bool, bool); 3] = [
        (gap.max(0.85), false, false),
        (gap.clamp(0.35, 0.55), true, false),
        (gap.clamp(0.30, 0.45), true, true),
    ];

    let cl_fp = classify_footprint(fp);
    for (tier_gap, dense_fallback, allow_perp) in tiers {
        let rf_mech_gap = tier_gap.clamp(0.25, 0.50);
        let mut pre_neighbors: Vec<PrecompPerimNeighbor> = Vec::with_capacity(existing.len());
        for (idx, ex) in existing.iter().enumerate() {
            if skip_idx == Some(idx) {
                continue;
            }
            if !(ex.layer == layer || ex.has_tht || has_tht) {
                continue;
            }
            let ex_fp = &model.footprints[ex.fp_idx];
            let is_rf_mech = cl_fp == FunctionalCluster::RfWirelessModule
                && ex.cluster == FunctionalCluster::MechanicalLocked;
            let pair_gap = if is_rf_mech { rf_mech_gap } else { tier_gap };
            let mut ex_bb = courtyard_box_on_layer(ex.x, ex.y, ex.rot, &ex.layer, ex_fp);
            let half_p = pair_gap * 0.5;
            ex_bb.min_x -= half_p;
            ex_bb.max_x += half_p;
            ex_bb.min_y -= half_p;
            ex_bb.max_y += half_p;
            pre_neighbors.push(PrecompPerimNeighbor {
                is_rf_mech,
                box_inflated: ex_bb,
            });
        }
        let cands = generate_perimeter_candidates(
            fp, bbox, margin, grid, edge_hint, prefer_corners, dense_fallback, allow_perp,
        );
        let mut best: Option<(f64, f64, f64, f64)> = None;
        for cand in cands {
            if !slot_fits_cleanly_precomp(
                fp, cl_fp, cand.x, cand.y, cand.rot, layer,
                &pre_neighbors, bbox, margin, tier_gap, rf_mech_gap, keepouts,
            ) {
                continue;
            }
            let mut hpwl = 0.0;
            if let Some(pads_map) = placed_pads {
                let rad = cand.rot.to_radians();
                let (cos, sin) = (rad.cos(), rad.sin());
                for pad in &fp.pads {
                    if pad.net_id <= 1 {
                        continue;
                    }
                    let px = cand.x + pad.rel_x * cos - pad.rel_y * sin;
                    let py = cand.y + pad.rel_x * sin + pad.rel_y * cos;
                    if let Some(targets) = pads_map.get(&pad.net_id) {
                        for (_, tp) in targets {
                            hpwl += (px - tp.x).abs() + (py - tp.y).abs();
                        }
                    }
                }
            }
            let mut crowd_pen = 0.0;
            let mut same_lib_align_bonus = 0.0;
            let cc = rotated_courtyard_center(cand.x, cand.y, cand.rot, fp);
            let min_sep = (fp.courtyard_width.max(fp.courtyard_length) + gap + 0.5).max(4.5);
            for (i, ex) in existing.iter().enumerate() {
                if skip_idx == Some(i) {
                    continue;
                }
                let ex_fp = &model.footprints[ex.fp_idx];
                if matches!(ex.cluster, FunctionalCluster::EdgeConnector | FunctionalCluster::UserButton) {
                    let ex_c = rotated_courtyard_center(ex.x, ex.y, ex.rot, ex_fp);
                    let d = cc.dist(ex_c);
                    if d < min_sep {
                        crowd_pen += (min_sep - d) * 1.2;
                    }
                    let ex_io_fam = io_family_key(ex_fp, ex.cluster);
                    let is_family_sibling = (my_io_fam.is_some() && my_io_fam == ex_io_fam)
                        || ex_fp.library_link == fp.library_link;
                    if is_family_sibling {
                        let collinear = (cc.x - ex_c.x).abs() < 0.25 || (cc.y - ex_c.y).abs() < 0.25;
                        let same_rot = ((cand.rot - ex.rot).abs() % 360.0) < 1.0;
                        if collinear {
                            // I/O bank cohesion strictly precedes individual net-pull scatter:
                            // keeps all PinHeaders/Jumpers, TerminalBlocks, and Buttons grouped tightly!
                            same_lib_align_bonus -= 36.0;
                            if same_rot {
                                same_lib_align_bonus -= 6.0;
                            }
                            let ideal_span = min_sep + 2.0;
                            if d >= min_sep - 0.1 && d <= ideal_span + 12.0 {
                                same_lib_align_bonus -= 14.0 / (1.0 + (d - ideal_span).abs() * 0.25);
                            } else if d > ideal_span + 12.0 {
                                same_lib_align_bonus += (d - ideal_span - 12.0) * 0.65;
                            }
                        } else {
                            // Penalize splitting a connector/jumper/button family onto a different edge!
                            same_lib_align_bonus += 24.0;
                        }
                    }
                }
            }
            let corner_weight = if cluster == FunctionalCluster::RfWirelessModule {
                7.5
            } else {
                1.4
            };
            let edge_match_pen = if preferred_edge.is_none() && hpwl < 1.0 {
                let d_mid = ((cand.x - cx).abs() + (cand.y - cy).abs()) * 0.02;
                cand.corner_bonus * (corner_weight + 0.4) - d_mid
            } else {
                cand.corner_bonus * corner_weight
            };
            let score = hpwl * 0.22 + crowd_pen + edge_match_pen + cand.edge_pen + same_lib_align_bonus;
            if best.map(|b| score < b.0).unwrap_or(true) {
                best = Some((score, cand.x, cand.y, cand.rot));
            }
        }
        if let Some((_, x, y, r)) = best {
            return Some((x, y, r));
        }
    }
    None
}

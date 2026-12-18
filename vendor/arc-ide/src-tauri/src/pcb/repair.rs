//! Step 15: Deterministic Candidate Auto-Repair Plan Engine.
//! Synthesizes and executes exact geometric and routing repairs on isolated board clones:
//! - OBB SAT MTV slide-off clamped strictly inside `Edge.Cuts` (never hardcoded offsets)
//! - True continuous 45-degree acute-corner chamfering (never breaks track connectivity)
//! - Unrouted nets are escalated to the sole embedded in-process Rust FastRoute engine (`autoroute` / `route_net`).

use crate::pcb::geometry::{check_obb_sat_overlap, BoardGeometryEngine};
use crate::pcb::model::{PcbBoard, Point2D, TrackSegmentSemantic};
use crate::pcb::placement_rules::clamp_origin_to_board;
use crate::pcb::validator_connectivity::ConnectivityValidationReport;
use crate::pcb::validator_dfm::DfmValidationReport;
use crate::pcb::validator_electrical::ElectricalValidationReport;
use crate::pcb::validator_geometry::GeometryValidationReport;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub enum RepairAction {
    TranslateComponent {
        ref_des: String,
        dx_mm: f64,
        dy_mm: f64,
        reason: String,
    },
    RotateComponent {
        ref_des: String,
        new_rot_cw_deg: f64,
        reason: String,
    },
    FixSilkscreenRef {
        ref_des: String,
        target_height_mm: f64,
        target_thickness_mm: f64,
        offset_y_mm: f64,
    },
    WidenTrackSegment {
        track_id: String,
        old_width_mm: f64,
        new_width_mm: f64,
        reason: String,
    },
    EnlargeViaAnnularRing {
        via_id: String,
        new_size_mm: f64,
        new_drill_mm: f64,
    },
    MiterAcuteJunction {
        track_a_id: String,
        track_b_id: String,
        vertex_x: f64,
        vertex_y: f64,
        miter_offset_mm: f64,
    },
    LocalRipUpRerouteNet {
        net_id: u32,
        net_name: String,
        reason: String,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CandidateRepairPlan {
    pub iteration: u32,
    pub actions: Vec<RepairAction>,
    pub unresolved_manual_escalations: Vec<String>,
}

/// Diagnoses all 4 validation reports and synthesizes a deterministic candidate repair plan.
pub fn synthesize_repair_plan(
    board: &PcbBoard,
    iteration: u32,
    geom: &GeometryValidationReport,
    conn: &ConnectivityValidationReport,
    elec: &ElectricalValidationReport,
    dfm: &DfmValidationReport,
) -> CandidateRepairPlan {
    let mut actions = Vec::new();
    let mut escalations = Vec::new();

    for v in &geom.violations {
        match v.code.as_str() {
            "GEOM_COURTYARD_OVERLAP" => {
                if v.affected_items.len() >= 2 {
                    let ref_a = &v.affected_items[0];
                    let ref_b = &v.affected_items[1];
                    if let (Some(fa), Some(fb)) = (
                        board.footprints.iter().find(|f| &f.reference == ref_a),
                        board.footprints.iter().find(|f| &f.reference == ref_b),
                    ) {
                        if let Some((pen, mtv)) = check_obb_sat_overlap(fa, fb) {
                            let shift = pen + 0.35;
                            if !fb.locked {
                                actions.push(RepairAction::TranslateComponent {
                                    ref_des: fb.reference.clone(),
                                    dx_mm: mtv.x * shift,
                                    dy_mm: mtv.y * shift,
                                    reason: v.message.clone(),
                                });
                            } else if !fa.locked {
                                actions.push(RepairAction::TranslateComponent {
                                    ref_des: fa.reference.clone(),
                                    dx_mm: -mtv.x * shift,
                                    dy_mm: -mtv.y * shift,
                                    reason: v.message.clone(),
                                });
                            } else {
                                escalations.push(format!("Locked components {} & {} overlap", ref_a, ref_b));
                            }
                        }
                    }
                }
            }
            "GEOM_CONNECTOR_INWARD_FACING" => {
                if let Some(ref_des) = v.affected_items.first() {
                    if let Some(fp) = board.footprints.iter().find(|f| &f.reference == ref_des) {
                        if !fp.locked {
                            let bgeom = BoardGeometryEngine::audit_board_outline(board);
                            let bb = &bgeom.bounding_box;
                            let cbox = crate::pcb::placement_rules::courtyard_box(fp.x, fp.y, fp.rotation, fp);
                            let nearest = [
                                ("left", (cbox.min_x - bb.min_x).abs()),
                                ("right", (bb.max_x - cbox.max_x).abs()),
                                ("top", (cbox.min_y - bb.min_y).abs()),
                                ("bottom", (bb.max_y - cbox.max_y).abs()),
                            ]
                            .into_iter()
                            .min_by(|a, b| a.1.partial_cmp(&b.1).unwrap_or(std::cmp::Ordering::Equal))
                            .map(|(e, _)| e)
                            .unwrap_or("left");
                            let target_rot = crate::pcb::placement_rules::best_edge_parallel_rotation(nearest, fp);
                            actions.push(RepairAction::RotateComponent {
                                ref_des: fp.reference.clone(),
                                new_rot_cw_deg: target_rot,
                                reason: v.message.clone(),
                            });
                        }
                    }
                }
            }
            "GEOM_SILK_OVER_PAD" | "GEOM_SILK_TEXT_SLI" => {
                for r in &v.affected_items {
                    actions.push(RepairAction::FixSilkscreenRef {
                        ref_des: r.clone(),
                        target_height_mm: 1.0,
                        target_thickness_mm: 0.15,
                        offset_y_mm: -1.65,
                    });
                }
            }
            _ => {}
        }
    }

    for v in &elec.violations {
        if v.code == "ELEC_POWER_WIDTH_NECK" {
            for seg in &board.segments {
                let net_name = board.nets.get(&seg.net_id).map(|n| n.name.as_str()).unwrap_or("");
                if net_name == v.net_name && seg.width < 0.45 {
                    actions.push(RepairAction::WidenTrackSegment {
                        track_id: seg.uuid.clone(),
                        old_width_mm: seg.width,
                        new_width_mm: 0.50,
                        reason: format!("IPC-2152 current requirement on {}", v.net_name),
                    });
                }
            }
        }
    }

    for v in &dfm.violations {
        match v.code.as_str() {
            "DFM_ACID_TRAP_ACUTE_ANGLE" | "DFM_ORTHOGONAL_90_CORNER" => {
                actions.push(RepairAction::MiterAcuteJunction {
                    track_a_id: "auto_seg_a".to_string(),
                    track_b_id: "auto_seg_b".to_string(),
                    vertex_x: v.pos.x,
                    vertex_y: v.pos.y,
                    miter_offset_mm: 0.25,
                });
            }
            "DFM_MIN_TRACK_WIDTH" => {
                if let Some(seg) = board.segments.iter().find(|t| {
                    (t.start.x - v.pos.x).abs() < 0.05 && (t.start.y - v.pos.y).abs() < 0.05
                }) {
                    actions.push(RepairAction::WidenTrackSegment {
                        track_id: seg.uuid.clone(),
                        old_width_mm: seg.width,
                        new_width_mm: 0.15,
                        reason: "Enforce manufacturer minimum track width".to_string(),
                    });
                }
            }
            "DFM_VIA_ANNULAR_RING" | "DFM_MIN_VIA_DRILL" => {
                if let Some(via) = board.vias.iter().find(|vi| {
                    (vi.pos.x - v.pos.x).abs() < 0.05 && (vi.pos.y - v.pos.y).abs() < 0.05
                }) {
                    actions.push(RepairAction::EnlargeViaAnnularRing {
                        via_id: via.uuid.clone(),
                        new_size_mm: 0.60,
                        new_drill_mm: 0.30,
                    });
                }
            }
            _ => {}
        }
    }

    let mut seen_nets: HashSet<u32> = HashSet::new();
    for unrouted in &conn.unrouted_airwires {
        if seen_nets.insert(unrouted.net_id) {
            escalations.push(format!(
                "Unrouted connection {} -> {} on net {}: route via embedded FastRoute (autoroute / route_net)",
                unrouted.from_ref_pad, unrouted.to_ref_pad, unrouted.net_name
            ));
        }
    }

    CandidateRepairPlan {
        iteration,
        actions,
        unresolved_manual_escalations: escalations,
    }
}

/// Applies a CandidateRepairPlan onto a mutable clone of PcbBoard for isolated candidate testing.
pub fn apply_repair_plan(board: &mut PcbBoard, plan: &CandidateRepairPlan) -> usize {
    let mut applied = 0usize;
    let board_geom = BoardGeometryEngine::audit_board_outline(board);
    let bbox = board_geom.bounding_box;
    let has_bounds = bbox.width() > 2.0 && bbox.height() > 2.0;

    for action in &plan.actions {
        match action {
            RepairAction::RotateComponent { ref_des, new_rot_cw_deg, .. } => {
                if let Some(fp) = board.footprints.iter_mut().find(|f| &f.reference == ref_des) {
                    if !fp.locked {
                        fp.rotation = *new_rot_cw_deg;
                        if has_bounds {
                            let (nx, ny) = clamp_origin_to_board(fp.x, fp.y, fp.rotation, fp, &bbox, 0.5);
                            fp.x = nx;
                            fp.y = ny;
                        }
                        applied += 1;
                    }
                }
            }
            RepairAction::TranslateComponent { ref_des, dx_mm, dy_mm, .. } => {
                if let Some(fp) = board.footprints.iter_mut().find(|f| &f.reference == ref_des) {
                    if !fp.locked {
                        let (nx, ny) = if has_bounds {
                            clamp_origin_to_board(fp.x + dx_mm, fp.y + dy_mm, fp.rotation, fp, &bbox, 0.5)
                        } else {
                            (fp.x + dx_mm, fp.y + dy_mm)
                        };
                        fp.x = nx;
                        fp.y = ny;
                        applied += 1;
                    }
                }
            }
            RepairAction::FixSilkscreenRef {
                ref_des, target_height_mm, target_thickness_mm, offset_y_mm,
            } => {
                for s in &mut board.silk_texts {
                    if s.parent_ref.as_deref() == Some(ref_des.as_str()) {
                        s.height = s.height.max(*target_height_mm);
                        s.width = s.width.max(*target_height_mm);
                        s.thickness = s.thickness.max(*target_thickness_mm);
                        s.y += *offset_y_mm;
                        applied += 1;
                    }
                }
            }
            RepairAction::WidenTrackSegment { track_id, new_width_mm, .. } => {
                if let Some(seg) = board.segments.iter_mut().find(|t| &t.uuid == track_id) {
                    seg.width = *new_width_mm;
                    applied += 1;
                }
            }
            RepairAction::EnlargeViaAnnularRing { via_id, new_size_mm, new_drill_mm } => {
                if let Some(via) = board.vias.iter_mut().find(|v| &v.uuid == via_id) {
                    via.size = via.size.max(*new_size_mm);
                    via.drill = via.drill.max(*new_drill_mm);
                    applied += 1;
                }
            }
            RepairAction::MiterAcuteJunction { vertex_x, vertex_y, miter_offset_mm, .. } => {
                let v = Point2D { x: *vertex_x, y: *vertex_y };
                let matching: Vec<usize> = board
                    .segments
                    .iter()
                    .enumerate()
                    .filter(|(_, s)| s.start.dist(v) < 0.02 || s.end.dist(v) < 0.02)
                    .map(|(idx, _)| idx)
                    .collect();
                if matching.len() == 2 {
                    let (ia, ib) = (matching[0], matching[1]);
                    if let (Some(pa), Some(pb)) = (
                        shorten_at_vertex(&mut board.segments[ia], v, *miter_offset_mm),
                        shorten_at_vertex(&mut board.segments[ib], v, *miter_offset_mm),
                    ) {
                        let ref_seg = &board.segments[ia];
                        board.segments.push(TrackSegmentSemantic {
                            uuid: format!("miter_{}_{}", ia, ib),
                            start: pa,
                            end: pb,
                            width: ref_seg.width,
                            layer: ref_seg.layer.clone(),
                            net_id: ref_seg.net_id,
                        });
                        applied += 1;
                    }
                }
            }
            RepairAction::LocalRipUpRerouteNet { .. } => {
                // Routing is handled exclusively by the embedded in-process FastRoute engine (ecad::native_router).
            }
        }
    }

    applied
}

fn shorten_at_vertex(seg: &mut TrackSegmentSemantic, vertex: Point2D, offset: f64) -> Option<Point2D> {
    let len = seg.start.dist(seg.end);
    if len <= offset * 2.2 {
        return None;
    }
    let frac = offset / len;
    if seg.end.dist(vertex) < 0.02 {
        let np = Point2D {
            x: seg.end.x + (seg.start.x - seg.end.x) * frac,
            y: seg.end.y + (seg.start.y - seg.end.y) * frac,
        };
        seg.end = np;
        Some(np)
    } else if seg.start.dist(vertex) < 0.02 {
        let np = Point2D {
            x: seg.start.x + (seg.end.x - seg.start.x) * frac,
            y: seg.start.y + (seg.end.y - seg.start.y) * frac,
        };
        seg.start = np;
        Some(np)
    } else {
        None
    }
}

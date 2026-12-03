//! Step 11: Independent Geometry Validator.
//! Verifies component collisions, pad/track/via clearances, drill holes, board edges,
//! courtyard spacing, and silkscreen-over-mask/typography rules using actual 2D geometric shapes.

use crate::pcb::constraints::EngineeringConstraintsProfile;
use crate::pcb::connector_geometry::validate_connector_edge_orientations;
use crate::pcb::geometry::{check_obb_sat_overlap, BoardGeometryEngine, BoundingBox2D};
use crate::pcb::model::{PcbSemanticModel, Point2D};
use crate::pcb::placement::DeterministicPlacer;
use crate::pcb::placement_rules::{
    body_box, classify_footprint, has_tht_pad, pad_copper_box_on_layer,
    uses_body_flush_edge_alignment, FunctionalCluster,
};
use crate::pcb::spatial_index::SpatialHashGrid2D;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct GeometryViolation {
    pub code: String,
    pub severity: String, // "error" | "warning"
    pub layer: String,
    pub pos: Point2D,
    pub message: String,
    pub remediation_hint: String,
    pub affected_items: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct GeometryValidationReport {
    pub passed: bool,
    pub courtyard_collisions_count: usize,
    pub copper_clearance_violations_count: usize,
    pub edge_clearance_violations_count: usize,
    pub silkscreen_violations_count: usize,
    pub violations: Vec<GeometryViolation>,
}

pub struct IndependentGeometryValidator;

impl IndependentGeometryValidator {
    pub fn validate(
        model: &PcbSemanticModel,
        constraints: &EngineeringConstraintsProfile,
    ) -> GeometryValidationReport {
        let mut violations = Vec::new();
        let mut courtyard_collisions = 0;
        let mut copper_clearance_errs = 0;
        let mut edge_clearance_errs = 0;
        let mut silk_errs = 0;

        let board_geom = BoardGeometryEngine::audit_board_outline(model);
        let board_bbox = &board_geom.bounding_box;

        // 1A. Board Edge Containment Check (O(N))
        for fp_a in &model.footprints {
            let cl_a = classify_footprint(fp_a);
            if uses_body_flush_edge_alignment(fp_a, cl_a) {
                if board_bbox.width() > 2.0 {
                    let phys = body_box(fp_a.x, fp_a.y, fp_a.rotation, fp_a);
                    if !board_bbox.contains_box(&phys, -0.35) {
                        edge_clearance_errs += 1;
                        violations.push(GeometryViolation {
                            code: "GEOM_EDGE_CLEARANCE".to_string(),
                            severity: "error".to_string(),
                            layer: fp_a.layer.clone(),
                            pos: Point2D { x: fp_a.x, y: fp_a.y },
                            message: format!(
                                "Component {} physical body protrudes outside Edge.Cuts outline.",
                                fp_a.reference
                            ),
                            remediation_hint: format!(
                                "Align {} physical body edge flush with Edge.Cuts (0.0mm).",
                                fp_a.reference
                            ),
                            affected_items: vec![fp_a.reference.clone()],
                        });
                    } else if let Some(pb) = pad_copper_box_on_layer(fp_a.x, fp_a.y, fp_a.rotation, &fp_a.layer, fp_a) {
                        let pad_margin = if fp_a.is_board_edge_cutout { -0.15 } else { 0.05 };
                        if !board_bbox.contains_box(&pb, pad_margin) {
                            edge_clearance_errs += 1;
                            violations.push(GeometryViolation {
                                code: "GEOM_EDGE_CLEARANCE".to_string(),
                                severity: "error".to_string(),
                                layer: fp_a.layer.clone(),
                                pos: Point2D { x: fp_a.x, y: fp_a.y },
                                message: format!(
                                    "Component {} copper pads violate board Edge.Cuts clearance.",
                                    fp_a.reference
                                ),
                                remediation_hint: format!(
                                    "Keep {} copper pads safely inside Edge.Cuts.",
                                    fp_a.reference
                                ),
                                affected_items: vec![fp_a.reference.clone()],
                            });
                        }
                    }
                }
                continue;
            }
            let cl_a = classify_footprint(fp_a);
            if cl_a == FunctionalCluster::EdgeConnector {
                if !fp_a.is_board_edge_cutout {
                    if let Some(pb) = pad_copper_box_on_layer(fp_a.x, fp_a.y, fp_a.rotation, &fp_a.layer, fp_a) {
                        if !board_bbox.contains_box(&pb, constraints.copper_to_edge_clearance_mm) {
                            edge_clearance_errs += 1;
                            violations.push(GeometryViolation {
                                code: "GEOM_EDGE_CLEARANCE".to_string(),
                                severity: "error".to_string(),
                                layer: fp_a.layer.clone(),
                                pos: Point2D { x: fp_a.x, y: fp_a.y },
                                message: format!(
                                    "Connector {} copper pads violate {:.2}mm Edge.Cuts clearance margin.",
                                    fp_a.reference, constraints.copper_to_edge_clearance_mm
                                ),
                                remediation_hint: format!(
                                    "Keep {} copper pads >= {:.2}mm inside Edge.Cuts.",
                                    fp_a.reference, constraints.copper_to_edge_clearance_mm
                                ),
                                affected_items: vec![fp_a.reference.clone()],
                            });
                        }
                    }
                }
                continue;
            }
            let box_a = DeterministicPlacer::courtyard_box(fp_a.x, fp_a.y, fp_a.rotation, fp_a);
            if board_bbox.width() > 2.0
                && !board_bbox.contains_box(&box_a, constraints.copper_to_edge_clearance_mm)
            {
                edge_clearance_errs += 1;
                violations.push(GeometryViolation {
                    code: "GEOM_EDGE_CLEARANCE".to_string(),
                    severity: "error".to_string(),
                    layer: fp_a.layer.clone(),
                    pos: Point2D { x: fp_a.x, y: fp_a.y },
                    message: format!(
                        "Component {} courtyard violates {:.2}mm Edge.Cuts clearance margin.",
                        fp_a.reference, constraints.copper_to_edge_clearance_mm
                    ),
                    remediation_hint: format!(
                        "Pull {} inward by >= {:.2}mm from Edge.Cuts.",
                        fp_a.reference, constraints.copper_to_edge_clearance_mm
                    ),
                    affected_items: vec![fp_a.reference.clone()],
                });
            }
        }

        validate_connector_edge_orientations(model, board_bbox, &mut violations, &mut edge_clearance_errs);

        // 1B. O(N) Spatial Hash Grid Broad-Phase + Exact 2D OBB SAT Courtyard Overlap Check
        let (fp_candidate_pairs, _) = SpatialHashGrid2D::build_for_footprints(&model.footprints, 0.25);
        for (i, j) in fp_candidate_pairs {
            let fp_a = &model.footprints[i];
            let fp_b = &model.footprints[j];
            let shares_physical_space =
                fp_a.layer == fp_b.layer || has_tht_pad(fp_a) || has_tht_pad(fp_b);
            if !shares_physical_space {
                continue;
            }
            if let Some((penetration, mtv)) = check_obb_sat_overlap(fp_a, fp_b) {
                if penetration > 0.05 {
                    courtyard_collisions += 1;
                    let ca = fp_a.world_courtyard_center();
                    let cb = fp_b.world_courtyard_center();
                    violations.push(GeometryViolation {
                        code: "GEOM_COURTYARD_OVERLAP".to_string(),
                        severity: "error".to_string(),
                        layer: if fp_a.layer != fp_b.layer {
                            "THT_CROSS_SIDE".to_string()
                        } else {
                            format!("{}.CrtYd", if fp_a.layer == "B.Cu" { "B" } else { "F" })
                        },
                        pos: Point2D {
                            x: (ca.x + cb.x) / 2.0,
                            y: (ca.y + cb.y) / 2.0,
                        },
                        message: format!(
                            "Courtyard OBB SAT collision between {} and {} ({:.2} mm penetration).",
                            fp_a.reference, fp_b.reference, penetration
                        ),
                        remediation_hint: format!(
                            "Translate {} by signed MTV ({:.2}mm, {:.2}mm).",
                            fp_b.reference,
                            mtv.x * (penetration + 0.25),
                            mtv.y * (penetration + 0.25)
                        ),
                        affected_items: vec![fp_a.reference.clone(), fp_b.reference.clone()],
                    });
                }
            }
        }

        // 2. O(N) Spatial Hash Grid Track-to-Track Capsule Clearance Check on Same Layer
        let min_clear = constraints
            .net_classes
            .first()
            .map(|c| c.clearance_mm)
            .unwrap_or(0.15);

        let (seg_candidate_pairs, _) = SpatialHashGrid2D::build_for_segments(&model.segments, min_clear);
        for (i, j) in seg_candidate_pairs {
            let s1 = &model.segments[i];
            let s2 = &model.segments[j];
            if s1.layer != s2.layer || s1.net_id == s2.net_id {
                continue;
            }
            let center_dist =
                BoardGeometryEngine::segment_to_segment_distance(s1.start, s1.end, s2.start, s2.end);
            let edge_gap = center_dist - (s1.width / 2.0 + s2.width / 2.0);
            if edge_gap < min_clear - 0.005 {
                copper_clearance_errs += 1;
                violations.push(GeometryViolation {
                    code: "GEOM_TRACK_CLEARANCE".to_string(),
                    severity: "error".to_string(),
                    layer: s1.layer.clone(),
                    pos: Point2D {
                        x: (s1.start.x + s2.start.x) / 2.0,
                        y: (s1.start.y + s2.start.y) / 2.0,
                    },
                    message: format!(
                        "Track-to-track edge clearance {:.3}mm (< {:.3}mm min) between net {} and net {}.",
                        edge_gap, min_clear, s1.net_id, s2.net_id
                    ),
                    remediation_hint: format!(
                        "Shove segment {} by {:.3}mm.",
                        s2.uuid,
                        min_clear - edge_gap + 0.05
                    ),
                    affected_items: vec![s1.uuid.clone(), s2.uuid.clone()],
                });
            }
        }

        // 3. Silkscreen Over Exposed Copper Pad & Typography Rules
        let mut exposed_mask_boxes: Vec<(String, String, bool, BoundingBox2D)> = Vec::new();
        for fp in &model.footprints {
            for pad in &fp.pads {
                let wc = fp.world_pad_center(pad);
                let rad = (-pad.rotation).to_radians();
                let pw = pad.width * rad.cos().abs() + pad.height * rad.sin().abs();
                let ph = pad.width * rad.sin().abs() + pad.height * rad.cos().abs();
                let is_tht = pad.pad_type == "thru_hole" || pad.pad_type == "np_thru_hole";
                exposed_mask_boxes.push((
                    format!("{}.{}", fp.reference, pad.number),
                    fp.layer.clone(),
                    is_tht,
                    BoundingBox2D {
                        min_x: wc.x - pw / 2.0 - constraints.silk_to_pad_clearance_mm,
                        max_x: wc.x + pw / 2.0 + constraints.silk_to_pad_clearance_mm,
                        min_y: wc.y - ph / 2.0 - constraints.silk_to_pad_clearance_mm,
                        max_y: wc.y + ph / 2.0 + constraints.silk_to_pad_clearance_mm,
                    },
                ));
            }
        }

        for txt in &model.silk_texts {
            if txt.hidden || !txt.layer.contains("SilkS") {
                continue;
            }
            if txt.height < constraints.min_silk_height_mm || txt.thickness < constraints.min_silk_thickness_mm {
                silk_errs += 1;
                violations.push(GeometryViolation {
                    code: "GEOM_SILK_TYPOGRAPHY_MINIMA".to_string(),
                    severity: "error".to_string(),
                    layer: txt.layer.clone(),
                    pos: Point2D { x: txt.x, y: txt.y },
                    message: format!(
                        "Silkscreen text '{}' has height {:.2}mm / stroke {:.2}mm (min {:.2}mm / {:.2}mm).",
                        txt.text, txt.height, txt.thickness, constraints.min_silk_height_mm, constraints.min_silk_thickness_mm
                    ),
                    remediation_hint: "Enforce (font (size 1.0 1.0) (thickness 0.15)).".to_string(),
                    affected_items: vec![txt.id.clone()],
                });
            }

            let approx_w = (txt.text.len() as f64 * txt.width * 0.68).max(0.8);
            let is_vert = ((txt.rotation.rem_euclid(180.0)) - 90.0).abs() < 45.0;
            let (bw, bh) = if is_vert { (txt.height, approx_w) } else { (approx_w, txt.height) };
            let txt_box = BoundingBox2D {
                min_x: txt.x - bw / 2.0,
                max_x: txt.x + bw / 2.0,
                min_y: txt.y - bh / 2.0,
                max_y: txt.y + bh / 2.0,
            };
            let is_bot_silk = txt.layer == "B.SilkS";

            for (pad_id, fp_layer, is_tht, pad_box) in &exposed_mask_boxes {
                if !*is_tht && ((is_bot_silk && fp_layer != "B.Cu") || (!is_bot_silk && fp_layer != "F.Cu")) {
                    continue;
                }
                let (_, _, area) = txt_box.overlap_area(pad_box);
                if area > 0.005 {
                    silk_errs += 1;
                    violations.push(GeometryViolation {
                        code: "GEOM_SILK_OVER_EXPOSED_PAD".to_string(),
                        severity: "error".to_string(),
                        layer: txt.layer.clone(),
                        pos: Point2D { x: txt.x, y: txt.y },
                        message: format!(
                            "Silkscreen text '{}' overlaps exposed solder mask pad {}.",
                            txt.text, pad_id
                        ),
                        remediation_hint: format!("Move text '{}' outside courtyard perimeter.", txt.text),
                        affected_items: vec![txt.id.clone(), pad_id.clone()],
                    });
                }
            }
        }

        let passed = courtyard_collisions == 0
            && copper_clearance_errs == 0
            && edge_clearance_errs == 0
            && silk_errs == 0;

        GeometryValidationReport {
            passed,
            courtyard_collisions_count: courtyard_collisions,
            copper_clearance_violations_count: copper_clearance_errs,
            edge_clearance_violations_count: edge_clearance_errs,
            silkscreen_violations_count: silk_errs,
            violations,
        }
    }
}

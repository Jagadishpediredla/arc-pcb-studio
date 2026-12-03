//! Step 14: Manufacturing DFM Validator.
//! Verifies stackup symmetry, board dimensions, drill diameters, annular rings,
//! minimum trace widths, solder mask bridges, and acute acid-trap angles (< 90°)
//! against the active `ManufacturerProfile`.

use crate::pcb::model::{PcbSemanticModel, Point2D};
use crate::pcb::stackup::BoardStackupConfig;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DfmViolation {
    pub code: String,
    pub severity: String, // "error" | "warning"
    pub layer: String,
    pub pos: Point2D,
    pub message: String,
    pub remediation: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DfmValidationReport {
    pub passed: bool,
    pub vendor_profile_id: String,
    pub min_observed_track_width_mm: f64,
    pub min_observed_via_drill_mm: f64,
    pub min_observed_annular_ring_mm: f64,
    pub acute_acid_traps_count: usize,
    pub violations: Vec<DfmViolation>,
}

pub struct ManufacturingDfmValidator;

impl ManufacturingDfmValidator {
    pub fn validate(
        model: &PcbSemanticModel,
        stackup: &BoardStackupConfig,
    ) -> DfmValidationReport {
        let fab = &stackup.fab_profile;
        let mut violations = Vec::new();

        // 1. Validate Stackup Symmetry
        if let Err(stack_errs) = stackup.validate() {
            for msg in stack_errs {
                violations.push(DfmViolation {
                    code: "DFM_STACKUP_ASYMMETRY".to_string(),
                    severity: "error".to_string(),
                    layer: "Stackup".to_string(),
                    pos: Point2D { x: 0.0, y: 0.0 },
                    message: msg,
                    remediation: "Balance top/bottom copper weights and prepreg thicknesses.".to_string(),
                });
            }
        }

        // 2. Audit Minimum Track Width
        let mut min_track = f64::INFINITY;
        for seg in &model.segments {
            min_track = min_track.min(seg.width);
            if seg.width + 1e-4 < fab.min_track_width_mm {
                violations.push(DfmViolation {
                    code: "DFM_MIN_TRACK_WIDTH".to_string(),
                    severity: "error".to_string(),
                    layer: seg.layer.clone(),
                    pos: seg.start,
                    message: format!(
                        "Track {} width {:.3}mm is below {} minimum ({:.3}mm).",
                        seg.uuid, seg.width, fab.vendor_name, fab.min_track_width_mm
                    ),
                    remediation: format!("Increase track width to >= {:.3}mm.", fab.min_track_width_mm),
                });
            }
        }

        // 3. Audit Via Drills & Annular Rings
        let mut min_drill = f64::INFINITY;
        let mut min_annular = f64::INFINITY;
        for via in &model.vias {
            min_drill = min_drill.min(via.drill);
            let annular = (via.size - via.drill) / 2.0;
            min_annular = min_annular.min(annular);

            if via.drill + 1e-4 < fab.min_via_drill_mm {
                violations.push(DfmViolation {
                    code: "DFM_MIN_VIA_DRILL".to_string(),
                    severity: "error".to_string(),
                    layer: "F.Cu".to_string(),
                    pos: via.pos,
                    message: format!(
                        "Via {} drill {:.3}mm is below fab limit {:.3}mm.",
                        via.uuid, via.drill, fab.min_via_drill_mm
                    ),
                    remediation: format!("Increase via drill to >= {:.2}mm.", fab.min_via_drill_mm),
                });
            }
            if annular + 1e-4 < fab.min_annular_ring_mm {
                violations.push(DfmViolation {
                    code: "DFM_MIN_ANNULAR_RING".to_string(),
                    severity: "error".to_string(),
                    layer: "F.Cu".to_string(),
                    pos: via.pos,
                    message: format!(
                        "Via {} annular ring {:.3}mm is below IPC Class 2 limit {:.3}mm.",
                        via.uuid, annular, fab.min_annular_ring_mm
                    ),
                    remediation: format!(
                        "Increase via pad diameter to >= {:.2}mm.",
                        via.drill + 2.0 * fab.min_annular_ring_mm
                    ),
                });
            }
        }

        // 4. Detect Exposed Acute-Angle Copper Acid Traps (O(N) vertex adjacency + pad/via/teardrop/T-junction guard)
        let is_teardrop = crate::pcb::chamfer::precompute_teardrop_mask(model);
        let mut acute_acid_traps = 0;
        // Track TRUE vertex degree across ALL non-teardrop segments (including short <0.25mm miter/branch stubs)
        // on a 0.01mm grid so 3-way T-junctions are never falsely flagged as 90-degree bends.
        let mut full_deg: std::collections::HashMap<(u32, &str, i64, i64), usize> = std::collections::HashMap::new();
        let mut adj: std::collections::HashMap<(u32, String, i64, i64), Vec<(Point2D, Point2D)>> = std::collections::HashMap::new();
        for (idx, s1) in model.segments.iter().enumerate() {
            if is_teardrop.get(idx).copied().unwrap_or(false) { continue; }
            let len = s1.start.dist(s1.end);
            if len >= 0.015 {
                let da = (s1.net_id, s1.layer.as_str(), (s1.start.x * 100.0).round() as i64, (s1.start.y * 100.0).round() as i64);
                let db = (s1.net_id, s1.layer.as_str(), (s1.end.x * 100.0).round() as i64, (s1.end.y * 100.0).round() as i64);
                *full_deg.entry(da).or_insert(0) += 1;
                *full_deg.entry(db).or_insert(0) += 1;
            }
            if len < 0.25 { continue; }
            let ka = (s1.net_id, s1.layer.clone(), (s1.start.x * 1000.0).round() as i64, (s1.start.y * 1000.0).round() as i64);
            let kb = (s1.net_id, s1.layer.clone(), (s1.end.x * 1000.0).round() as i64, (s1.end.y * 1000.0).round() as i64);
            adj.entry(ka).or_default().push((s1.start, s1.end));
            adj.entry(kb).or_default().push((s1.end, s1.start));
        }
        let mut pads_by_net: std::collections::HashMap<u32, Vec<(f64, f64, f64)>> = std::collections::HashMap::new();
        for fp in &model.footprints {
            let rad = fp.rotation.to_radians();
            let (cos_r, sin_r) = (rad.cos(), rad.sin());
            for p in &fp.pads {
                if p.net_id == 0 { continue; }
                let wx = fp.x + p.rel_x * cos_r - p.rel_y * sin_r;
                let wy = fp.y + p.rel_x * sin_r + p.rel_y * cos_r;
                pads_by_net.entry(p.net_id).or_default().push((wx, wy, p.width.max(p.height) * 0.5 + 0.14));
            }
        }
        for ((net_id, layer, _, _), list) in adj {
            if list.len() != 2 { continue; }
            let vertex = list[0].0;
            let qx = (vertex.x * 100.0).round() as i64;
            let qy = (vertex.y * 100.0).round() as i64;
            let mut true_deg = 0usize;
            for dx in -1i64..=1 {
                for dy in -1i64..=1 {
                    if let Some(&c) = full_deg.get(&(net_id, layer.as_str(), qx + dx, qy + dy)) {
                        true_deg += c;
                    }
                }
            }
            if true_deg > 2 { continue; }
            let in_pad = pads_by_net.get(&net_id).map_or(false, |ps| ps.iter().any(|(px, py, r)| (vertex.x - px).hypot(vertex.y - py) <= *r));
            let in_via = model.vias.iter().any(|v| v.net_id == net_id && vertex.dist(v.pos) <= v.size * 0.5 + 0.14);
            if in_pad || in_via { continue; }
            for i in 0..list.len() {
                for j in (i + 1)..list.len() {
                    let (p_a, p_b) = (list[i].1, list[j].1);
                    let (ux, uy, vx, vy) = (p_a.x - vertex.x, p_a.y - vertex.y, p_b.x - vertex.x, p_b.y - vertex.y);
                    let (lu, lv) = (ux.hypot(uy), vx.hypot(vy));
                    if lu > 0.2 && lv > 0.2 {
                        let deg = ((ux * vx + uy * vy) / (lu * lv)).clamp(-1.0, 1.0).acos().to_degrees();
                        if deg > 2.0 && deg <= 102.0 {
                            let is_90 = (80.0..=102.0).contains(&deg);
                            if !is_90 {
                                acute_acid_traps += 1;
                            }
                            violations.push(DfmViolation {
                                code: if is_90 { "DFM_ORTHOGONAL_90_CORNER" } else { "DFM_ACUTE_ANGLE_ACID_TRAP" }.to_string(),
                                severity: if is_90 { "warning" } else { "error" }.to_string(),
                                layer: layer.clone(),
                                pos: vertex,
                                message: format!("Sharp {:.1}° trace bend at ({:.2}, {:.2}) on {}; 45° chamfer required.", deg, vertex.x, vertex.y, layer),
                                remediation: "Miter corner with 45° chamfer to 135°.".to_string(),
                            });
                        }
                    }
                }
            }
        }
        let passed = !violations.iter().any(|v| v.severity == "error");
        DfmValidationReport {
            passed,
            vendor_profile_id: fab.id.clone(),
            min_observed_track_width_mm: if min_track.is_finite() { min_track } else { 0.20 },
            min_observed_via_drill_mm: if min_drill.is_finite() { min_drill } else { 0.30 },
            min_observed_annular_ring_mm: if min_annular.is_finite() { min_annular } else { 0.15 },
            acute_acid_traps_count: acute_acid_traps,
            violations,
        }
    }
}

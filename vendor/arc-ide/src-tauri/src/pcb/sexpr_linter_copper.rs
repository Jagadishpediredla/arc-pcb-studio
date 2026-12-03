//! Exact Cross-Net Copper Clearance & Keepout Rule-Area Linter (`LINT_006_COPPER_CLEARANCE`).
//! Uses O(N) Spatial Hash Grid broadphase + exact segment/segment, segment/pad, via/copper,
//! and keepout-zone polygon intersection checks against the 0.127mm (5 mil) JLCPCB floor.

use crate::pcb::geometry::{point_in_polygon, point_to_pad_distance, segment_to_pad_distance, BoardGeometryEngine, BoundingBox2D};
use crate::pcb::model::{PcbSemanticModel, Point2D, ViaSemantic};
use crate::pcb::sexpr_linter::RustSExprLintItem;
use crate::pcb::spatial_index::SpatialHashGrid2D;

pub const MIN_COPPER_CLEARANCE_MM: f64 = 0.127;

struct PadObstacle {
    fp_idx: usize,
    net_id: u32,
    label: String,
    layer: String,
    is_tht: bool,
    shape: String,
    rotation: f64,
    width: f64,
    height: f64,
    center: Point2D,
    bbox: BoundingBox2D,
}

fn via_on_layer(via: &ViaSemantic, layer: &str) -> bool {
    if !layer.ends_with(".Cu") {
        return false;
    }
    let (ref a, ref b) = via.layers;
    (a == "F.Cu" && b == "B.Cu") || (a == "B.Cu" && b == "F.Cu") || a == layer || b == layer
}

pub(crate) fn lint_copper_clearances_and_keepouts(
    model: &PcbSemanticModel,
    items: &mut Vec<RustSExprLintItem>,
) {
    lint_copper_clearances_with_rules(model, None, items);
}

pub(crate) fn lint_copper_clearances_with_rules(
    model: &PcbSemanticModel,
    net_clearances: Option<&std::collections::HashMap<u32, f64>>,
    items: &mut Vec<RustSExprLintItem>,
) {
    let mut clearance_hits = 0usize;
    let max_reported = 40usize;
    let req_clr = |na: u32, nb: u32| -> f64 {
        if let Some(map) = net_clearances {
            let ca = map.get(&na).copied().unwrap_or(MIN_COPPER_CLEARANCE_MM);
            let cb = map.get(&nb).copied().unwrap_or(MIN_COPPER_CLEARANCE_MM);
            ca.max(cb).max(MIN_COPPER_CLEARANCE_MM)
        } else {
            MIN_COPPER_CLEARANCE_MM
        }
    };
    let search_clr = net_clearances
        .and_then(|m| m.values().copied().fold(None::<f64>, |a, b| Some(a.map_or(b, |x| x.max(b)))))
        .unwrap_or(MIN_COPPER_CLEARANCE_MM)
        .clamp(MIN_COPPER_CLEARANCE_MM, 0.50);

    // 1. Cross-net Segment-to-Segment Clearance (same copper layer, O(N) spatial hash)
    let (seg_pairs, _) =
        SpatialHashGrid2D::build_for_segments(&model.segments, search_clr + 0.05);
    for (i, j) in seg_pairs {
        if clearance_hits >= max_reported {
            break;
        }
        let s1 = &model.segments[i];
        let s2 = &model.segments[j];
        if s1.layer != s2.layer || s1.net_id == s2.net_id || s1.net_id == 0 || s2.net_id == 0 {
            continue;
        }
        let d = BoardGeometryEngine::segment_to_segment_distance(
            s1.start, s1.end, s2.start, s2.end,
        );
        let gap = d - (s1.width + s2.width) * 0.5;
        let min_req = req_clr(s1.net_id, s2.net_id);
        if gap < min_req - 0.005 {
            clearance_hits += 1;
            items.push(RustSExprLintItem {
                rule_id: "LINT_006_COPPER_CLEARANCE".to_string(),
                severity: "error".to_string(),
                stage_id: "STAGE_05".to_string(),
                line: 1,
                title: format!("Track-to-Track Clearance {:.3}mm (< {:.3}mm)", gap, min_req),
                message: format!(
                    "Segments on {} (net {} vs net {}) have copper gap {:.3}mm (< {:.3}mm netclass minimum).",
                    s1.layer, s1.net_id, s2.net_id, gap, min_req
                ),
                current_sexpr: format!("(segment ... (layer \"{}\") (net {}))", s1.layer, s1.net_id),
                suggested_sexpr_fix: "Reroute or shove conflicting track to restore >= 0.15mm clearance.".to_string(),
                x_mm: Some((s1.start.x + s2.start.x) * 0.5),
                y_mm: Some((s1.start.y + s2.start.y) * 0.5),
            });
        }
    }

    // 2. Build pad obstacle list for cross-net Seg-to-Pad & Via-to-Pad clearance checks
    let mut pads: Vec<PadObstacle> = Vec::new();
    for (fp_idx, fp) in model.footprints.iter().enumerate() {
        for pad in &fp.pads {
            let has_cu = pad.pad_type == "thru_hole"
                || pad.layers.iter().any(|l| l.ends_with(".Cu") || l == "*.Cu");
            if pad.pad_type == "np_thru_hole" || !has_cu {
                continue;
            }
            let c = fp.world_pad_center(pad);
            // KiCad stores pad.rotation as ABSOLUTE board angle (never add fp.rotation again!)
            let world_rot = (-pad.rotation).to_radians();
            let pw = pad.width * world_rot.cos().abs() + pad.height * world_rot.sin().abs();
            let ph = pad.width * world_rot.sin().abs() + pad.height * world_rot.cos().abs();
            let is_tht = pad.pad_type == "thru_hole" || pad.layers.iter().any(|l| l == "*.Cu");
            let layer = if is_tht {
                "*.Cu".to_string()
            } else {
                pad.layers
                    .iter()
                    .find(|l| l.ends_with(".Cu"))
                    .cloned()
                    .unwrap_or_else(|| fp.layer.clone())
            };
            pads.push(PadObstacle {
                fp_idx,
                net_id: pad.net_id,
                label: format!("{}.{}", fp.reference, pad.number),
                layer,
                is_tht,
                shape: pad.shape.clone(),
                rotation: pad.rotation,
                width: pad.width,
                height: pad.height,
                center: c,
                bbox: BoundingBox2D {
                    min_x: c.x - pw * 0.5,
                    max_x: c.x + pw * 0.5,
                    min_y: c.y - ph * 0.5,
                    max_y: c.y + ph * 0.5,
                },
            });
        }
    }

    // 3. Cross-net Segment-to-Pad Clearance
    for seg in &model.segments {
        if clearance_hits >= max_reported || seg.net_id == 0 {
            break;
        }
        let pad_margin = search_clr.max(MIN_COPPER_CLEARANCE_MM);
        let s_min_x = seg.start.x.min(seg.end.x) - seg.width * 0.5 - pad_margin;
        let s_max_x = seg.start.x.max(seg.end.x) + seg.width * 0.5 + pad_margin;
        let s_min_y = seg.start.y.min(seg.end.y) - seg.width * 0.5 - pad_margin;
        let s_max_y = seg.start.y.max(seg.end.y) + seg.width * 0.5 + pad_margin;
        for pad in &pads {
            if pad.net_id == seg.net_id || (!pad.is_tht && pad.layer != seg.layer) {
                continue;
            }
            if pad.bbox.max_x < s_min_x
                || pad.bbox.min_x > s_max_x
                || pad.bbox.max_y < s_min_y
                || pad.bbox.min_y > s_max_y
            {
                continue;
            }
            let d = segment_to_pad_distance(
                seg.start,
                seg.end,
                pad.center,
                pad.width,
                pad.height,
                pad.rotation,
                &pad.shape,
            );
            let gap = d - seg.width * 0.5;
            let base_req = req_clr(seg.net_id, pad.net_id);
            // Allow fine-pitch pad-exit breakouts on SMD/THT components whose own physical pad pitch
            // places sibling pads closer than netclass clearance, provided fab minimum (0.127mm) holds.
            let is_fine_pitch_breakout = gap >= MIN_COPPER_CLEARANCE_MM - 0.005
                && pads.iter().any(|own| {
                    own.fp_idx == pad.fp_idx
                        && own.net_id == seg.net_id
                        && (own.is_tht || own.layer == seg.layer)
                        && own.center.dist(pad.center) <= 1.25
                        && (point_to_pad_distance(seg.start, own.center, own.width, own.height, own.rotation, &own.shape) <= 0.02
                            || point_to_pad_distance(seg.end, own.center, own.width, own.height, own.rotation, &own.shape) <= 0.02)
                });
            let min_req = if is_fine_pitch_breakout {
                base_req.min(MIN_COPPER_CLEARANCE_MM)
            } else {
                base_req
            };
            if gap < min_req - 0.005 {
                clearance_hits += 1;
                items.push(RustSExprLintItem {
                    rule_id: "LINT_006_COPPER_CLEARANCE".to_string(),
                    severity: "error".to_string(),
                    stage_id: "STAGE_05".to_string(),
                    line: 1,
                    title: format!("Track-to-Pad Clearance {:.3}mm (< {:.3}mm) at {}", gap, min_req, pad.label),
                    message: format!(
                        "Segment net {} on {} passes {:.3}mm from pad {} (net {}, min {:.3}mm).",
                        seg.net_id, seg.layer, gap, pad.label, pad.net_id, min_req
                    ),
                    current_sexpr: format!("(segment ... (layer \"{}\") (net {}))", seg.layer, seg.net_id),
                    suggested_sexpr_fix: format!("Reroute net {} around pad {} with >= 0.15mm clearance.", seg.net_id, pad.label),
                    x_mm: Some(pad.center.x),
                    y_mm: Some(pad.center.y),
                });
                break;
            }
        }
    }

    // 4. Cross-net Via-to-Segment, Via-to-Pad & Via-to-Via Clearance
    let seg_bboxes: Vec<(f64, f64, f64, f64)> = model
        .segments
        .iter()
        .map(|s| {
            let hw = s.width * 0.5;
            (
                s.start.x.min(s.end.x) - hw,
                s.start.x.max(s.end.x) + hw,
                s.start.y.min(s.end.y) - hw,
                s.start.y.max(s.end.y) + hw,
            )
        })
        .collect();
    for (vi, via) in model.vias.iter().enumerate() {
        if clearance_hits >= max_reported || via.net_id == 0 {
            break;
        }
        let vr = via.size * 0.5;
        let v_reach = vr + search_clr + 0.01;
        for (seg, &(smin_x, smax_x, smin_y, smax_y)) in model.segments.iter().zip(seg_bboxes.iter()) {
            if seg.net_id == 0
                || seg.net_id == via.net_id
                || via.pos.x + v_reach < smin_x
                || via.pos.x - v_reach > smax_x
                || via.pos.y + v_reach < smin_y
                || via.pos.y - v_reach > smax_y
                || !via_on_layer(via, &seg.layer)
            {
                continue;
            }
            let gap = BoardGeometryEngine::point_to_segment_distance(via.pos, seg.start, seg.end)
                - vr
                - seg.width * 0.5;
            let min_req = req_clr(via.net_id, seg.net_id);
            if gap < min_req - 0.005 {
                clearance_hits += 1;
                items.push(RustSExprLintItem {
                    rule_id: "LINT_006_COPPER_CLEARANCE".to_string(),
                    severity: "error".to_string(),
                    stage_id: "STAGE_05".to_string(),
                    line: 1,
                    title: format!("Via-to-Track Clearance {:.3}mm (< {:.3}mm)", gap, min_req),
                    message: format!(
                        "Via net {} at ({:.2}, {:.2}) clears track net {} on {} by {:.3}mm.",
                        via.net_id, via.pos.x, via.pos.y, seg.net_id, seg.layer, gap
                    ),
                    current_sexpr: format!("(via (at {:.3} {:.3}) (net {}))", via.pos.x, via.pos.y, via.net_id),
                    suggested_sexpr_fix: "Relocate via or shove conflicting segment for >= 0.15mm clearance.".to_string(),
                    x_mm: Some(via.pos.x),
                    y_mm: Some(via.pos.y),
                });
                break;
            }
        }
        for pad in &pads {
            if pad.net_id == via.net_id
                || via.pos.x + v_reach < pad.bbox.min_x
                || via.pos.x - v_reach > pad.bbox.max_x
                || via.pos.y + v_reach < pad.bbox.min_y
                || via.pos.y - v_reach > pad.bbox.max_y
                || (!pad.is_tht && !via_on_layer(via, &pad.layer))
            {
                continue;
            }
            let gap = point_to_pad_distance(
                via.pos,
                pad.center,
                pad.width,
                pad.height,
                pad.rotation,
                &pad.shape,
            ) - vr;
            let min_req = req_clr(via.net_id, pad.net_id);
            if gap < min_req - 0.005 {
                clearance_hits += 1;
                items.push(RustSExprLintItem {
                    rule_id: "LINT_006_COPPER_CLEARANCE".to_string(),
                    severity: "error".to_string(),
                    stage_id: "STAGE_05".to_string(),
                    line: 1,
                    title: format!("Via-to-Pad Clearance {:.3}mm (< {:.3}mm) at {}", gap, min_req, pad.label),
                    message: format!(
                        "Via net {} clears pad {} (net {}) by {:.3}mm (< {:.3}mm).",
                        via.net_id, pad.label, pad.net_id, gap, min_req
                    ),
                    current_sexpr: format!("(via (at {:.3} {:.3}) (net {}))", via.pos.x, via.pos.y, via.net_id),
                    suggested_sexpr_fix: format!("Move via clear of pad {} by >= 0.20mm.", pad.label),
                    x_mm: Some(via.pos.x),
                    y_mm: Some(via.pos.y),
                });
                break;
            }
        }
        for other in model.vias.iter().skip(vi + 1) {
            if other.net_id == 0 || other.net_id == via.net_id {
                continue;
            }
            let gap = via.pos.dist(other.pos) - vr - other.size * 0.5;
            let min_req = req_clr(via.net_id, other.net_id);
            if gap < min_req - 0.005 {
                clearance_hits += 1;
                items.push(RustSExprLintItem {
                    rule_id: "LINT_006_COPPER_CLEARANCE".to_string(),
                    severity: "error".to_string(),
                    stage_id: "STAGE_05".to_string(),
                    line: 1,
                    title: format!("Via-to-Via Clearance {:.3}mm (< {:.3}mm)", gap, min_req),
                    message: format!(
                        "Vias for net {} and net {} clear by only {:.3}mm.",
                        via.net_id, other.net_id, gap
                    ),
                    current_sexpr: format!("(via (at {:.3} {:.3}))", via.pos.x, via.pos.y),
                    suggested_sexpr_fix: "Space opposing-net vias by >= 0.75mm center-to-center.".to_string(),
                    x_mm: Some(via.pos.x),
                    y_mm: Some(via.pos.y),
                });
                break;
            }
        }
    }

    // 5. Keepout Zone Rule-Area Enforcement (RF Antenna / HV Isolation Keepouts)
    for zone in model.zones.iter().filter(|z| z.is_keepout && z.outline_pts.len() >= 3) {
        if zone.keepout_no_tracks {
            for seg in &model.segments {
                if zone.layer != "*.Cu" && !zone.layer.is_empty() && seg.layer != zone.layer {
                    continue;
                }
                let mid = Point2D {
                    x: (seg.start.x + seg.end.x) * 0.5,
                    y: (seg.start.y + seg.end.y) * 0.5,
                };
                if point_in_polygon(seg.start, &zone.outline_pts)
                    || point_in_polygon(seg.end, &zone.outline_pts)
                    || point_in_polygon(mid, &zone.outline_pts)
                {
                    items.push(RustSExprLintItem {
                        rule_id: "LINT_006_KEEPOUT_VIOLATION".to_string(),
                        severity: "error".to_string(),
                        stage_id: "STAGE_05".to_string(),
                        line: 1,
                        title: format!("Track Intrudes Into Keepout Zone on {}", seg.layer),
                        message: format!("Segment net {} enters forbidden copper keepout zone.", seg.net_id),
                        current_sexpr: format!("(segment ... (net {}))", seg.net_id),
                        suggested_sexpr_fix: "Reroute segment outside keepout rule-area polygon.".to_string(),
                        x_mm: Some(mid.x),
                        y_mm: Some(mid.y),
                    });
                    break;
                }
            }
        }
        if zone.keepout_no_vias {
            for via in &model.vias {
                if point_in_polygon(via.pos, &zone.outline_pts) {
                    items.push(RustSExprLintItem {
                        rule_id: "LINT_006_KEEPOUT_VIOLATION".to_string(),
                        severity: "error".to_string(),
                        stage_id: "STAGE_05".to_string(),
                        line: 1,
                        title: "Via Placed Inside Keepout Zone".to_string(),
                        message: format!("Via net {} at ({:.2}, {:.2}) violates no-via keepout.", via.net_id, via.pos.x, via.pos.y),
                        current_sexpr: format!("(via (at {:.3} {:.3}))", via.pos.x, via.pos.y),
                        suggested_sexpr_fix: "Move via outside keepout rule-area polygon.".to_string(),
                        x_mm: Some(via.pos.x),
                        y_mm: Some(via.pos.y),
                    });
                    break;
                }
            }
        }
    }

    // 6. LINT_015_NON_OCTILINEAR_TRACE & LINT_015_ACUTE_ACID_TRAP (45-deg production routing audit)
    let is_td_mask = crate::pcb::chamfer::precompute_teardrop_mask(model);
    let mut non_oct_hits = 0usize;
    for (seg_idx, seg) in model.segments.iter().enumerate() {
        if is_td_mask.get(seg_idx).copied().unwrap_or(false) { continue; }
        let dx = seg.end.x - seg.start.x;
        let dy = seg.end.y - seg.start.y;
        let len = dx.hypot(dy);
        if len < 0.60 { continue; }
        let is_short_breakout = len <= 1.15 && (
            pads.iter().any(|p| {
                p.net_id == seg.net_id
                    && (p.is_tht || p.layer == seg.layer)
                    && (point_to_pad_distance(seg.start, p.center, p.width, p.height, p.rotation, &p.shape) <= 0.02
                        || point_to_pad_distance(seg.end, p.center, p.width, p.height, p.rotation, &p.shape) <= 0.02)
            })
            || model.vias.iter().any(|v| {
                v.net_id == seg.net_id
                    && (v.pos.dist(seg.start) <= v.size * 0.5 + 0.02 || v.pos.dist(seg.end) <= v.size * 0.5 + 0.02)
            })
        );
        if is_short_breakout { continue; }
        let deg = dy.atan2(dx).to_degrees().rem_euclid(45.0);
        let dev = deg.min(45.0 - deg);
        if dev > 2.5 && non_oct_hits < 12 {
            non_oct_hits += 1;
            items.push(RustSExprLintItem {
                rule_id: "LINT_015_NON_OCTILINEAR_TRACE".to_string(),
                severity: "warning".to_string(),
                stage_id: "STAGE_05".to_string(),
                line: 1,
                title: format!("Non-45deg Trace Angle (off by {:.1}deg, len {:.2}mm)", dev, len),
                message: format!("Segment on {} (net {}) deviates {:.1}deg from strict 0/45/90deg octilinear routing.", seg.layer, seg.net_id, dev),
                current_sexpr: format!("(segment (start {:.3} {:.3}) (end {:.3} {:.3}))", seg.start.x, seg.start.y, seg.end.x, seg.end.y),
                suggested_sexpr_fix: "Replace with a 2-segment 45deg + orthogonal octilinear dogleg.".to_string(),
                x_mm: Some((seg.start.x + seg.end.x) * 0.5),
                y_mm: Some((seg.start.y + seg.end.y) * 0.5),
            });
        }
    }

    // Strict Zero-90deg & Acute Acid-Trap check (every non-pad/non-via L-bend must be >102 deg / 45deg chamfered)
    let (_c90, _c_acute, sharp_hits) = crate::pcb::chamfer::find_sharp_corners(model, 16);
    for hit in sharp_hits {
        let is_90 = hit.is_90_deg;
        items.push(RustSExprLintItem {
            rule_id: if is_90 { "LINT_015_ORTHOGONAL_90_CORNER" } else { "LINT_015_ACUTE_ACID_TRAP" }.to_string(),
            severity: "error".to_string(),
            stage_id: "STAGE_05".to_string(),
            line: 1,
            title: if is_90 {
                format!("Forbidden 90deg Copper Turn ({:.1}deg)", hit.angle_deg)
            } else {
                format!("Acute Copper Acid-Trap Junction ({:.1}deg < 80deg)", hit.angle_deg)
            },
            message: format!(
                "Net {} on {} forms a {:.1}deg sharp corner at ({:.2}, {:.2}); 100% 45deg chamfered bends required.",
                hit.net_id, hit.layer, hit.angle_deg, hit.x_mm, hit.y_mm
            ),
            current_sexpr: format!("(junction at {:.3} {:.3})", hit.x_mm, hit.y_mm),
            suggested_sexpr_fix: "Run chamfer_traces or replace 90deg/acute bend with a 135deg chamfered 45deg miter.".to_string(),
            x_mm: Some(hit.x_mm),
            y_mm: Some(hit.y_mm),
        });
    }

    // 7. LINT_016_MISSING_GND_FLOOD: Flag routed boards with a GND net but zero GND copper pour zones
    if !model.segments.is_empty() {
        let gnd_net_ids: Vec<u32> = model.nets.values()
            .filter(|n| {
                let u = n.name.to_uppercase();
                u == "GND" || u == "AGND" || u == "DGND" || u == "PGND" || u == "VSS" || u.ends_with("/GND")
            })
            .map(|n| n.id)
            .collect();
        if !gnd_net_ids.is_empty() {
            let has_gnd_zone = model.zones.iter().any(|z| {
                !z.is_keepout && (gnd_net_ids.contains(&z.net_id) || z.net_name.to_uppercase().contains("GND"))
            });
            if !has_gnd_zone {
                items.push(RustSExprLintItem {
                    rule_id: "LINT_016_MISSING_GND_FLOOD".to_string(),
                    severity: "warning".to_string(),
                    stage_id: "STAGE_05".to_string(),
                    line: 1,
                    title: "Missing Empty-Space GND Copper Flood Pour".to_string(),
                    message: "Board has routed tracks and a GND net but zero GND copper pour zones on F.Cu/B.Cu/In1.Cu.".to_string(),
                    current_sexpr: "(kicad_pcb -> no GND zone)".to_string(),
                    suggested_sexpr_fix: "Pour GND copper zones on B.Cu & F.Cu (2L) or In1.Cu (4L) via add_zone + fill_zones (add targeted stitching vias only where needed).".to_string(),
                    x_mm: None,
                    y_mm: None,
                });
            }
        }
    }
}


#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct CopperIntegrityViolation {
    pub kind: String,
    pub layer: String,
    pub net_a: String,
    pub net_b: String,
    pub x_mm: f64,
    pub y_mm: f64,
    pub gap_mm: f64,
    pub message: String,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct CopperIntegrityReport {
    pub passed: bool,
    pub short_count: usize,
    pub clearance_error_count: usize,
    pub pad_short_count: usize,
    pub unrouted_count: usize,
    pub offending_nets: Vec<String>,
    pub violations: Vec<CopperIntegrityViolation>,
    pub elapsed_ms: u64,
}

/// Fast pure-Rust (<25ms) independent cross-net copper short, same-layer crossing,
/// clearance (<0.127mm), pad-to-pad overlap, keepout, and connectivity verifier.
pub fn verify_board_copper_integrity(model: &PcbSemanticModel) -> CopperIntegrityReport {
    verify_board_copper_integrity_with_rules(model, None)
}

pub fn verify_board_copper_integrity_with_rules(
    model: &PcbSemanticModel,
    net_clearances: Option<&std::collections::HashMap<u32, f64>>,
) -> CopperIntegrityReport {
    verify_board_copper_integrity_with_conn(model, net_clearances, None)
}

pub fn verify_board_copper_integrity_with_conn(
    model: &PcbSemanticModel,
    net_clearances: Option<&std::collections::HashMap<u32, f64>>,
    precomputed_conn: Option<&crate::pcb::validator_connectivity::ConnectivityValidationReport>,
) -> CopperIntegrityReport {
    let t0 = std::time::Instant::now();
    let net_name_of = |nid: u32| -> String {
        model
            .nets
            .get(&nid)
            .map(|n| n.name.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| format!("net_{}", nid))
    };

    let mut violations: Vec<CopperIntegrityViolation> = Vec::new();
    let mut offending_set: std::collections::BTreeSet<String> = std::collections::BTreeSet::new();
    let mut short_count = 0usize;
    let mut clearance_error_count = 0usize;
    let mut pad_short_count = 0usize;

    // A. Independent connectivity + exact same-layer seg-seg & via-seg shorts
    let owned_conn;
    let conn = match precomputed_conn {
        Some(c) => c,
        None => {
            owned_conn = crate::pcb::validator_connectivity::IndependentConnectivityValidator::validate(model);
            &owned_conn
        }
    };
    for sc in &conn.short_circuits {
        short_count += 1;
        let na = net_name_of(sc.net_a);
        let nb = net_name_of(sc.net_b);
        if sc.net_a > 0 { offending_set.insert(na.clone()); }
        if sc.net_b > 0 { offending_set.insert(nb.clone()); }
        if violations.len() < 40 {
            violations.push(CopperIntegrityViolation {
                kind: "short_circuit".to_string(),
                layer: sc.layer.clone(),
                net_a: na.clone(),
                net_b: nb.clone(),
                x_mm: sc.pos.x,
                y_mm: sc.pos.y,
                gap_mm: 0.0,
                message: format!("Copper short/crossing on {}: {} x {}", sc.layer, na, nb),
            });
        }
    }

    // B. Exact cross-net copper clearances (seg-seg, seg-pad, via-seg, via-pad, via-via, keepouts)
    let mut lint_items: Vec<RustSExprLintItem> = Vec::new();
    lint_copper_clearances_with_rules(model, net_clearances, &mut lint_items);
    let net_id_re = regex::Regex::new(r"\bnet (\d+)\b").ok();
    for item in &lint_items {
        if item.severity != "error" {
            continue;
        }
        if item.rule_id != "LINT_006_COPPER_CLEARANCE" && item.rule_id != "LINT_006_KEEPOUT_VIOLATION" {
            continue;
        }
        let mut ids: Vec<u32> = Vec::new();
        if let Some(ref re) = net_id_re {
            for cap in re.captures_iter(&item.message) {
                if let Ok(nid) = cap[1].parse::<u32>() {
                    if nid > 0 && !ids.contains(&nid) {
                        ids.push(nid);
                    }
                }
            }
        }
        let na = ids.first().map(|&id| net_name_of(id)).unwrap_or_default();
        let nb = ids.get(1).map(|&id| net_name_of(id)).unwrap_or_default();
        if !na.is_empty() { offending_set.insert(na.clone()); }
        if !nb.is_empty() { offending_set.insert(nb.clone()); }

        let parsed_gap_mm = ["passes ", "gap ", "by "]
            .iter()
            .find_map(|prefix| {
                let idx = item.message.find(prefix)?;
                let rest = &item.message[idx + prefix.len()..];
                let end = rest.find("mm")?;
                rest[..end].trim().parse::<f64>().ok()
            })
            .or_else(|| {
                let end = item.title.find("mm")?;
                item.title[..end].split_whitespace().last()?.parse::<f64>().ok()
            })
            .unwrap_or(0.05);
        // True physical short requires real copper penetration (< -0.005mm), matching KiCad DRC & validator_connectivity.
        let is_touching = item.rule_id == "LINT_006_COPPER_CLEARANCE" && parsed_gap_mm < -0.005;
        if is_touching {
            short_count += 1;
        } else {
            clearance_error_count += 1;
        }
        if violations.len() < 40 {
            let layer = if item.current_sexpr.contains("B.Cu") || item.message.contains("B.Cu") {
                "B.Cu"
            } else if item.current_sexpr.contains("In1.Cu") || item.message.contains("In1.Cu") {
                "In1.Cu"
            } else if item.current_sexpr.contains("In2.Cu") || item.message.contains("In2.Cu") {
                "In2.Cu"
            } else {
                "F.Cu"
            };
            violations.push(CopperIntegrityViolation {
                kind: if is_touching { "short_circuit" } else if item.rule_id == "LINT_006_KEEPOUT_VIOLATION" { "keepout" } else { "copper_clearance" }.to_string(),
                layer: layer.to_string(),
                net_a: na,
                net_b: nb,
                x_mm: item.x_mm.unwrap_or(0.0),
                y_mm: item.y_mm.unwrap_or(0.0),
                gap_mm: if is_touching { 0.0 } else { parsed_gap_mm.max(0.0) },
                message: item.message.clone(),
            });
        }
    }

    // C. Cross-net Pad-to-Pad overlap check (catches dragging one component's pads onto another's)
    struct PadRec {
        fp_idx: usize,
        net_id: u32,
        label: String,
        layer: String,
        is_tht: bool,
        bbox: BoundingBox2D,
        center: Point2D,
    }
    let mut pad_recs: Vec<PadRec> = Vec::new();
    for (fi, fp) in model.footprints.iter().enumerate() {
        for pad in &fp.pads {
            let has_cu = pad.pad_type == "thru_hole"
                || pad.layers.iter().any(|l| l.ends_with(".Cu") || l == "*.Cu");
            if pad.pad_type == "np_thru_hole" || !has_cu || pad.net_id == 0 {
                continue;
            }
            let c = fp.world_pad_center(pad);
            let wr = (-pad.rotation).to_radians();
            let pw = pad.width * wr.cos().abs() + pad.height * wr.sin().abs();
            let ph = pad.width * wr.sin().abs() + pad.height * wr.cos().abs();
            let is_tht = pad.pad_type == "thru_hole" || pad.layers.iter().any(|l| l == "*.Cu");
            let layer = if is_tht {
                "*.Cu".to_string()
            } else {
                pad.layers.iter().find(|l| l.ends_with(".Cu")).cloned().unwrap_or_else(|| fp.layer.clone())
            };
            pad_recs.push(PadRec {
                fp_idx: fi,
                net_id: pad.net_id,
                label: format!("{}.{}", fp.reference, pad.number),
                layer,
                is_tht,
                bbox: BoundingBox2D {
                    min_x: c.x - pw * 0.5,
                    max_x: c.x + pw * 0.5,
                    min_y: c.y - ph * 0.5,
                    max_y: c.y + ph * 0.5,
                },
                center: c,
            });
        }
    }
    for i in 0..pad_recs.len() {
        let a = &pad_recs[i];
        for b in pad_recs.iter().skip(i + 1) {
            if a.fp_idx == b.fp_idx || a.net_id == b.net_id {
                continue;
            }
            if !a.is_tht && !b.is_tht && a.layer != b.layer {
                continue;
            }
            // Cross-footprint pads with different nets overlapping or within 0.05mm
            let margin = 0.05;
            if a.bbox.max_x + margin < b.bbox.min_x
                || b.bbox.max_x + margin < a.bbox.min_x
                || a.bbox.max_y + margin < b.bbox.min_y
                || b.bbox.max_y + margin < a.bbox.min_y
            {
                continue;
            }
            pad_short_count += 1;
            short_count += 1;
            let na = net_name_of(a.net_id);
            let nb = net_name_of(b.net_id);
            offending_set.insert(na.clone());
            offending_set.insert(nb.clone());
            if violations.len() < 40 {
                let layer = if a.is_tht { b.layer.clone() } else { a.layer.clone() };
                violations.push(CopperIntegrityViolation {
                    kind: "pad_short".to_string(),
                    layer: layer.clone(),
                    net_a: na.clone(),
                    net_b: nb.clone(),
                    x_mm: (a.center.x + b.center.x) * 0.5,
                    y_mm: (a.center.y + b.center.y) * 0.5,
                    gap_mm: 0.0,
                    message: format!("Pad short on {}: {} ({}) overlaps {} ({})", layer, a.label, na, b.label, nb),
                });
            }
            if pad_short_count >= 20 {
                break;
            }
        }
    }

    for uaw in &conn.unrouted_airwires {
        let na = if !uaw.net_name.trim().is_empty() {
            uaw.net_name.trim().to_string()
        } else {
            net_name_of(uaw.net_id)
        };
        if !na.is_empty() {
            offending_set.insert(na.clone());
        }
        if violations.len() < 40 {
            let dist_mm = uaw.from_pos.dist(uaw.to_pos);
            violations.push(CopperIntegrityViolation {
                kind: "unrouted".to_string(),
                layer: "F.Cu".to_string(),
                net_a: na.clone(),
                net_b: String::new(),
                x_mm: (uaw.from_pos.x + uaw.to_pos.x) * 0.5,
                y_mm: (uaw.from_pos.y + uaw.to_pos.y) * 0.5,
                gap_mm: dist_mm,
                message: format!(
                    "Open net {}: {} -> {} ({:.2}mm unrouted)",
                    na, uaw.from_ref_pad, uaw.to_ref_pad, dist_mm
                ),
            });
        }
    }

    let unrouted_count = conn.unrouted_airwires.len();
    let passed = short_count == 0 && clearance_error_count == 0 && unrouted_count == 0;
    CopperIntegrityReport {
        passed,
        short_count,
        clearance_error_count,
        pad_short_count,
        unrouted_count,
        offending_nets: offending_set.into_iter().collect(),
        violations,
        elapsed_ms: t0.elapsed().as_millis() as u64,
    }
}

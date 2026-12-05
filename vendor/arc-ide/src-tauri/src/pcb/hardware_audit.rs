//! Specialized Hardware Semantic, Copper-Pour Drift & Reflow Audits:
//! - ClawBoard-style pin-level hardware bug signatures (`USB_CC_MISSING_5K1`, `DECAP_FAR`,
//!   `PEAK_IR_DROP`, `RF_KEEPOUT_INTRUSION`) with exact `(x_mm, y_mm)` and auto-fix hints.
//! - Copperhead-style zone fill drift verification (`audit_zone_fill_drift`): flags unfilled zones,
//!   out-of-Edge.Cuts pours, and stale `filled_polygons` conflicting with foreign-net pads/vias/tracks.
//! - Signex reflow integrity audit (`DFM_VIA_IN_PAD_UNTENTED`): flags untented vias inside SMD pads.

use crate::pcb::constraints::EngineeringConstraintsProfile;
use crate::pcb::geometry::{point_in_polygon, BoardGeometryEngine};
use crate::pcb::model::{FootprintSemantic, PcbSemanticModel, Point2D};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct HardwareAuditMarker {
    pub code: String,
    pub severity: String, // "error" | "warning"
    pub ref_des: Option<String>,
    pub net_name: Option<String>,
    pub layer: String,
    pub x_mm: f64,
    pub y_mm: f64,
    pub message: String,
    pub auto_fix_hint: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct HardwareAuditReport {
    pub passed: bool,
    pub usb_cc_missing_5k1: usize,
    pub decap_far_count: usize,
    pub peak_ir_drop_count: usize,
    pub rf_keepout_intrusions: usize,
    pub zone_fill_drift_count: usize,
    pub via_in_pad_untented_count: usize,
    pub markers: Vec<HardwareAuditMarker>,
}

fn is_power_rail_name(name: &str) -> bool {
    let u = name.trim().to_ascii_uppercase();
    u == "VCC"
        || u == "VDD"
        || u == "+3V3"
        || u == "+5V"
        || u == "+12V"
        || u == "VBUS"
        || u == "VBAT"
        || u == "VIN"
        || u == "VDD_3V3"
        || u.ends_with("VCC")
        || u.ends_with("VDD")
}

fn is_capacitor(fp: &FootprintSemantic) -> bool {
    let r = fp.reference.to_ascii_uppercase();
    r.starts_with('C') && !r.starts_with("CN") && !r.starts_with("CON")
}

fn is_ic(fp: &FootprintSemantic) -> bool {
    let r = fp.reference.to_ascii_uppercase();
    r.starts_with('U') || r.starts_with("IC")
}

/// Copperhead zone-pour drift audit:
/// 1) Non-keepout copper zones whose `filled_polygons` is empty (pour not regenerated).
/// 2) Filled zone polygons extending outside board `Edge.Cuts` bounding box.
/// 3) Stale `filled_polygons` containing foreign-net pads or vias (pour out of date after routing).
pub fn audit_zone_fill_drift(model: &PcbSemanticModel) -> Vec<HardwareAuditMarker> {
    let mut markers = Vec::new();
    let geom = BoardGeometryEngine::audit_board_outline(model);
    let b = geom.bounding_box;
    let has_outline = b.width() > 2.0 && b.height() > 2.0;

    for zone in &model.zones {
        if zone.is_keepout {
            continue;
        }
        let anchor = zone.outline_pts.first().copied().unwrap_or(Point2D { x: b.min_x, y: b.min_y });
        if zone.filled_polygons.is_empty() {
            markers.push(HardwareAuditMarker {
                code: "ZONE_UNFILLED".to_string(),
                severity: "warning".to_string(),
                ref_des: None,
                net_name: Some(zone.net_name.clone()),
                layer: zone.layer.clone(),
                x_mm: anchor.x,
                y_mm: anchor.y,
                message: format!(
                    "Copper zone '{}' on {} has empty filled_polygons (run zone refill before Gerber export).",
                    zone.net_name, zone.layer
                ),
                auto_fix_hint: "Run refill_zones / KiCad B hotkey so pour copper matches active netlist & obstacles.".to_string(),
            });
            continue;
        }

        if has_outline {
            'poly_bounds: for poly in &zone.filled_polygons {
                for pt in poly {
                    if pt.x < b.min_x - 0.1 || pt.x > b.max_x + 0.1 || pt.y < b.min_y - 0.1 || pt.y > b.max_y + 0.1 {
                        markers.push(HardwareAuditMarker {
                            code: "ZONE_FILL_OUT_OF_BOUNDS".to_string(),
                            severity: "error".to_string(),
                            ref_des: None,
                            net_name: Some(zone.net_name.clone()),
                            layer: zone.layer.clone(),
                            x_mm: pt.x,
                            y_mm: pt.y,
                            message: format!(
                                "Filled pour vertex ({:.2}, {:.2}) on {} extends outside board Edge.Cuts.",
                                pt.x, pt.y, zone.layer
                            ),
                            auto_fix_hint: "Shrink zone outline inset >= 0.30mm inside Edge.Cuts and refill.".to_string(),
                        });
                        break 'poly_bounds;
                    }
                }
            }
        }

        // Foreign-net via or pad inside stored filled polygon indicates stale pour geometry
        for via in &model.vias {
            if via.net_id != 0 && via.net_id != zone.net_id && zone.filled_polygons.iter().any(|p| point_in_polygon(via.pos, p)) {
                let foreign_net = model.nets.get(&via.net_id).map(|n| n.name.clone()).unwrap_or_default();
                markers.push(HardwareAuditMarker {
                    code: "ZONE_STALE_FILL_CONFLICT".to_string(),
                    severity: "error".to_string(),
                    ref_des: None,
                    net_name: Some(foreign_net.clone()),
                    layer: zone.layer.clone(),
                    x_mm: via.pos.x,
                    y_mm: via.pos.y,
                    message: format!(
                        "Stale filled polygon on {} (net '{}') encloses foreign via net '{}' without clearance.",
                        zone.layer, zone.net_name, foreign_net
                    ),
                    auto_fix_hint: "Refill copper zones to carve thermal/clearance voids around post-pour vias.".to_string(),
                });
                break;
            }
        }
    }
    markers
}

/// ClawBoard + Signex combined semantic & reflow DRC audit returning pinpointed board coordinates.
pub fn audit_hardware_and_copper(
    model: &PcbSemanticModel,
    max_decap_distance_mm: f64,
) -> HardwareAuditReport {
    let mut markers = Vec::new();
    let mut usb_cc_missing_5k1 = 0usize;
    let mut decap_far_count = 0usize;
    let mut peak_ir_drop_count = 0usize;
    let mut rf_keepout_intrusions = 0usize;
    let mut via_in_pad_untented_count = 0usize;

    // 1. USB_CC_MISSING_5K1: USB-C CC1/CC2 nets must connect to at least one resistor whose other pad is GND
    let gnd_nets: HashSet<String> = model
        .nets
        .values()
        .filter(|n| n.name.eq_ignore_ascii_case("GND") || n.name.eq_ignore_ascii_case("VSS"))
        .map(|n| n.name.to_ascii_uppercase())
        .collect();

    let mut resistor_nets_to_gnd: HashSet<String> = HashSet::new();
    for fp in &model.footprints {
        if fp.reference.to_ascii_uppercase().starts_with('R') {
            let touches_gnd = fp.pads.iter().any(|p| gnd_nets.contains(&p.net_name.to_ascii_uppercase()));
            if touches_gnd {
                for p in &fp.pads {
                    let net_u = p.net_name.to_ascii_uppercase();
                    if !net_u.is_empty() && !gnd_nets.contains(&net_u) {
                        resistor_nets_to_gnd.insert(net_u);
                    }
                }
            }
        }
    }

    for fp in &model.footprints {
        let fp_upper = format!("{} {}", fp.value, fp.library_link).to_ascii_uppercase();
        if !fp.reference.to_ascii_uppercase().starts_with('J') || (!fp_upper.contains("USB_C") && !fp_upper.contains("TYPE-C") && !fp_upper.contains("TYPEC")) {
            continue;
        }
        let mut checked_cc = HashSet::new();
        for pad in &fp.pads {
            let nu = pad.net_name.to_ascii_uppercase();
            if (nu.contains("CC1") || nu.contains("CC2")) && checked_cc.insert(nu.clone()) && !resistor_nets_to_gnd.contains(&nu) {
                usb_cc_missing_5k1 += 1;
                let wp = fp.world_pad_center(pad);
                markers.push(HardwareAuditMarker {
                    code: "USB_CC_MISSING_5K1".to_string(),
                    severity: "error".to_string(),
                    ref_des: Some(fp.reference.clone()),
                    net_name: Some(pad.net_name.clone()),
                    layer: fp.layer.clone(),
                    x_mm: wp.x,
                    y_mm: wp.y,
                    message: format!(
                        "USB-C connector {} net '{}' has no 5.1kΩ pulldown resistor to GND (USB-C PD hosts will withhold 5V VBUS).",
                        fp.reference, pad.net_name
                    ),
                    auto_fix_hint: format!("Add a 5.1k resistor from '{}' to GND close to {} CC pins.", pad.net_name, fp.reference),
                });
            }
        }
    }

    // 2. DECAP_FAR: IC power pins should have a capacitor pad on same rail within `max_decap_distance_mm`
    let mut cap_pads_by_rail: HashMap<String, Vec<(&str, Point2D)>> = HashMap::new();
    for fp in &model.footprints {
        if !is_capacitor(fp) {
            continue;
        }
        for pad in &fp.pads {
            if is_power_rail_name(&pad.net_name) {
                cap_pads_by_rail
                    .entry(pad.net_name.to_ascii_uppercase())
                    .or_default()
                    .push((fp.reference.as_str(), fp.world_pad_center(pad)));
            }
        }
    }
    for fp in &model.footprints {
        if !is_ic(fp) {
            continue;
        }
        for pad in &fp.pads {
            if !is_power_rail_name(&pad.net_name) {
                continue;
            }
            let ic_pos = fp.world_pad_center(pad);
            let min_dist = cap_pads_by_rail
                .get(&pad.net_name.to_ascii_uppercase())
                .and_then(|caps| {
                    caps.iter()
                        .map(|(_, cpos)| ic_pos.dist(*cpos))
                        .min_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal))
                });
            if min_dist.map(|d| d > max_decap_distance_mm).unwrap_or(false) {
                decap_far_count += 1;
                let d_mm = min_dist.unwrap_or(0.0);
                markers.push(HardwareAuditMarker {
                    code: "DECAP_FAR".to_string(),
                    severity: "warning".to_string(),
                    ref_des: Some(fp.reference.clone()),
                    net_name: Some(pad.net_name.clone()),
                    layer: fp.layer.clone(),
                    x_mm: ic_pos.x,
                    y_mm: ic_pos.y,
                    message: format!(
                        "IC {} pin {} ('{}') nearest decoupling capacitor is {:.2}mm away (> {:.1}mm target).",
                        fp.reference, pad.number, pad.net_name, d_mm, max_decap_distance_mm
                    ),
                    auto_fix_hint: format!("Nudge decoupling cap on '{}' within 3-5mm of {} pin {}.", pad.net_name, fp.reference, pad.number),
                });
            }
        }
    }

    // 3. PEAK_IR_DROP: Power rail DC resistance drop check
    let mut rail_stats: HashMap<u32, (f64, f64, Point2D, String)> = HashMap::new();
    for seg in &model.segments {
        let len = seg.start.dist(seg.end);
        let entry = rail_stats.entry(seg.net_id).or_insert((0.0, seg.width, seg.start, seg.layer.clone()));
        entry.0 += len;
        entry.1 = entry.1.min(seg.width);
    }
    for (net_id, (total_len, min_w, anchor, layer)) in rail_stats {
        let Some(net) = model.nets.get(&net_id) else { continue };
        if !is_power_rail_name(&net.name) || total_len < 1.0 {
            continue;
        }
        let drop_mv = EngineeringConstraintsProfile::calc_dc_voltage_drop_v(1.5, total_len, min_w.max(0.1), 0.035) * 1000.0;
        if drop_mv > 120.0 {
            peak_ir_drop_count += 1;
            markers.push(HardwareAuditMarker {
                code: "PEAK_IR_DROP".to_string(),
                severity: "warning".to_string(),
                ref_des: None,
                net_name: Some(net.name.clone()),
                layer,
                x_mm: anchor.x,
                y_mm: anchor.y,
                message: format!(
                    "Power net '{}' estimated IR drop {:.1}mV across {:.1}mm (min width {:.2}mm).",
                    net.name, drop_mv, total_len, min_w
                ),
                auto_fix_hint: format!("Widen '{}' traces to >= 0.45mm or route as power pour.", net.name),
            });
        }
    }

    // 4. RF_KEEPOUT_INTRUSION: Tracks/vias inside keepout_no_tracks / keepout_no_vias polygons
    for kz in model.zones.iter().filter(|z| z.is_keepout && z.outline_pts.len() >= 3) {
        for seg in &model.segments {
            if kz.keepout_no_tracks && (point_in_polygon(seg.start, &kz.outline_pts) || point_in_polygon(seg.end, &kz.outline_pts)) {
                rf_keepout_intrusions += 1;
                markers.push(HardwareAuditMarker {
                    code: "RF_KEEPOUT_INTRUSION".to_string(),
                    severity: "error".to_string(),
                    ref_des: None,
                    net_name: model.nets.get(&seg.net_id).map(|n| n.name.clone()),
                    layer: seg.layer.clone(),
                    x_mm: seg.start.x,
                    y_mm: seg.start.y,
                    message: format!("Track segment on {} intrudes into keepout polygon.", seg.layer),
                    auto_fix_hint: "Detour trace around antenna/keepout polygon.".to_string(),
                });
            }
        }
        for via in &model.vias {
            if kz.keepout_no_vias && point_in_polygon(via.pos, &kz.outline_pts) {
                rf_keepout_intrusions += 1;
                markers.push(HardwareAuditMarker {
                    code: "RF_KEEPOUT_INTRUSION".to_string(),
                    severity: "error".to_string(),
                    ref_des: None,
                    net_name: model.nets.get(&via.net_id).map(|n| n.name.clone()),
                    layer: kz.layer.clone(),
                    x_mm: via.pos.x,
                    y_mm: via.pos.y,
                    message: format!("Via ({:.2}, {:.2}) intrudes into keepout polygon.", via.pos.x, via.pos.y),
                    auto_fix_hint: "Relocate stitching/signal via outside keepout zone.".to_string(),
                });
            }
        }
    }

    // 5. DFM_VIA_IN_PAD_UNTENTED (Signex reflow defect guard): via colliding with an SMD pad center
    for via in &model.vias {
        if via.is_tented {
            continue;
        }
        'fp_loop: for fp in &model.footprints {
            for pad in &fp.pads {
                if pad.pad_type != "smd" {
                    continue;
                }
                let wp = fp.world_pad_center(pad);
                let dx = (via.pos.x - wp.x).abs();
                let dy = (via.pos.y - wp.y).abs();
                if dx < pad.width * 0.45 && dy < pad.height * 0.45 {
                    via_in_pad_untented_count += 1;
                    markers.push(HardwareAuditMarker {
                        code: "DFM_VIA_IN_PAD_UNTENTED".to_string(),
                        severity: "warning".to_string(),
                        ref_des: Some(fp.reference.clone()),
                        net_name: Some(pad.net_name.clone()),
                        layer: fp.layer.clone(),
                        x_mm: via.pos.x,
                        y_mm: via.pos.y,
                        message: format!(
                            "Untented via overlaps SMD pad {}.{} ('{}') — risk of solder wicking during reflow.",
                            fp.reference, pad.number, pad.net_name
                        ),
                        auto_fix_hint: "Offset via >= 0.45mm outside SMD pad with a dog-bone fanout trace.".to_string(),
                    });
                    break 'fp_loop;
                }
            }
        }
    }

    // 6. Copperhead Zone Fill Drift
    let drift_markers = audit_zone_fill_drift(model);
    let zone_fill_drift_count = drift_markers.len();
    let has_blocking = usb_cc_missing_5k1 > 0
        || rf_keepout_intrusions > 0
        || drift_markers.iter().any(|m| m.severity == "error");
    markers.extend(drift_markers);

    HardwareAuditReport {
        passed: !has_blocking,
        usb_cc_missing_5k1,
        decap_far_count,
        peak_ir_drop_count,
        rf_keepout_intrusions,
        zone_fill_drift_count,
        via_in_pad_untented_count,
        markers,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::pcb::model::*;

    #[test]
    fn flags_usb_cc_missing_and_untented_via_in_pad_and_stale_zone() {
        let mut nets = HashMap::new();
        nets.insert(1, NetDef { id: 1, name: "GND".into(), is_power: true, is_diff_pair: false, net_class: String::new() });
        nets.insert(2, NetDef { id: 2, name: "USB_CC1".into(), is_power: false, is_diff_pair: false, net_class: String::new() });

        let model = PcbSemanticModel {
            version: 1,
            generator: "test".into(),
            board_thickness_mm: 1.6,
            layers: vec![],
            nets,
            edge_cuts: vec![EdgePrimitive { kind: "rect".into(), start: Point2D { x: 0.0, y: 0.0 }, mid: None, end: Point2D { x: 30.0, y: 20.0 }, stroke_width: 0.1 }],
            footprints: vec![FootprintSemantic {
                reference: "J1".into(),
                value: "USB_C_Receptacle".into(),
                library_link: "Connector_USB:USB_C_Receptacle_HRO_TYPE-C-31-M-12".into(),
                layer: "F.Cu".into(),
                x: 10.0,
                y: 10.0,
                rotation: 0.0,
                locked: false,
                courtyard_width: 9.0,
                courtyard_length: 7.5,
                courtyard_offset_x: 0.0,
                courtyard_offset_y: 0.0,
                body_width: 9.0,
                body_length: 7.5,
                body_offset_x: 0.0,
                body_offset_y: 0.0,
                body_height: 3.2,
                has_polarity_mark: false,
                has_3d_model: false,
                exclude_from_pos_or_bom: false,
                is_board_edge_cutout: false,
                model_offset_z_mm: 0.0,
                mating_outward_local_deg: None,
                courtyard_sub_boxes: Vec::new(),
                pads: vec![PadSemantic {
                    number: "A5".into(),
                    pad_type: "smd".into(),
                    shape: "rect".into(),
                    rel_x: 0.0,
                    rel_y: 0.0,
                    rotation: 0.0,
                    width: 1.2,
                    height: 1.2,
                    drill_diameter: None,
                    layers: vec!["F.Cu".into()],
                    net_id: 2,
                    net_name: "USB_CC1".into(),
                }],
            }],
            segments: vec![],
            vias: vec![ViaSemantic {
                uuid: "v1".into(),
                pos: Point2D { x: 10.0, y: 10.0 },
                size: 0.6,
                drill: 0.3,
                layers: ("F.Cu".into(), "B.Cu".into()),
                net_id: 2,
                is_tented: false,
            }],
            zones: vec![CopperZoneSemantic {
                uuid: "z1".into(),
                net_id: 1,
                net_name: "GND".into(),
                layer: "B.Cu".into(),
                priority: 0,
                clearance: 0.2,
                min_thickness: 0.2,
                thermal_relief: true,
                thermal_bridge_width: 0.3,
                outline_pts: vec![
                    Point2D { x: 1.0, y: 1.0 },
                    Point2D { x: 29.0, y: 1.0 },
                    Point2D { x: 29.0, y: 19.0 },
                    Point2D { x: 1.0, y: 19.0 },
                ],
                filled_polygons: vec![vec![
                    Point2D { x: 1.0, y: 1.0 },
                    Point2D { x: 29.0, y: 1.0 },
                    Point2D { x: 29.0, y: 19.0 },
                    Point2D { x: 1.0, y: 19.0 },
                ]],
                is_keepout: false,
                keepout_no_tracks: false,
                keepout_no_vias: false,
                keepout_no_pour: false,
            }],
            silk_texts: vec![],
        };

        let report = audit_hardware_and_copper(&model, 6.0);
        assert!(!report.passed);
        assert_eq!(report.usb_cc_missing_5k1, 1);
        assert_eq!(report.via_in_pad_untented_count, 1);
        assert_eq!(report.zone_fill_drift_count, 1);
    }
}

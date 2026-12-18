//! Stage 4: Automatic Empty-Space GND Copper Flood, Power Planes & Collision-Safe Stitching Vias.
//! Pours GND copper across all empty board space (F.Cu + B.Cu on 2-layer; In1.Cu/In2.Cu + outer
//! pours on 4-layer) and places Faraday perimeter + interior GND stitching vias (>= 1.2 vias/cm2)
//! strictly clear of pads, non-GND tracks, existing vias, and RF/HV keepout polygons.

use crate::pcb::geometry::{BoardGeometryEngine, BoundingBox2D};
use crate::pcb::model::{CopperZoneSemantic, PcbSemanticModel, Point2D, ViaSemantic};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ZoneAndStitchSummary {
    pub zones_configured: usize,
    pub perimeter_stitch_vias_added: usize,
    pub interior_stitch_vias_added: usize,
    pub thermal_vias_added: usize,
    pub gnd_stitch_density_per_cm2: f64,
    pub unreferenced_layer_transitions: Vec<Point2D>,
}

pub struct CopperZoneEngine;

impl CopperZoneEngine {
    /// Backwards-compatible wrapper defaulting to 4-layer stackup when layer_count >= 4, else 2-layer.
    pub fn build_planes_and_stitching(
        model: &mut PcbSemanticModel,
        gnd_net_id: u32,
        pwr_net_id: u32,
        edge_inset_mm: f64,
        stitch_pitch_mm: f64,
    ) -> ZoneAndStitchSummary {
        let inferred_layers = if model.zones.iter().any(|z| z.layer.starts_with("In")) { 4 } else { 2 };
        Self::build_empty_space_gnd_flood(
            model,
            gnd_net_id,
            pwr_net_id,
            inferred_layers,
            edge_inset_mm,
            stitch_pitch_mm,
        )
    }

    /// Stage 4 production flood: fills empty copper space with GND zones and optional collision-safe stitching vias.
    pub fn build_empty_space_gnd_flood(
        model: &mut PcbSemanticModel,
        gnd_net_id: u32,
        pwr_net_id: u32,
        layer_count: u8,
        edge_inset_mm: f64,
        stitch_pitch_mm: f64,
    ) -> ZoneAndStitchSummary {
        Self::build_empty_space_gnd_flood_with_options(
            model,
            gnd_net_id,
            pwr_net_id,
            layer_count,
            edge_inset_mm,
            stitch_pitch_mm,
            true,
        )
    }

    pub fn build_empty_space_gnd_flood_with_options(
        model: &mut PcbSemanticModel,
        gnd_net_id: u32,
        pwr_net_id: u32,
        layer_count: u8,
        edge_inset_mm: f64,
        stitch_pitch_mm: f64,
        stitch_vias: bool,
    ) -> ZoneAndStitchSummary {
        let geom = BoardGeometryEngine::audit_board_outline(model);
        let b = geom.bounding_box;
        let inset = edge_inset_mm.max(0.30);
        let outline = vec![
            Point2D { x: b.min_x + inset, y: b.min_y + inset },
            Point2D { x: b.max_x - inset, y: b.min_y + inset },
            Point2D { x: b.max_x - inset, y: b.max_y - inset },
            Point2D { x: b.min_x + inset, y: b.max_y - inset },
        ];

        let gnd_name = model
            .nets
            .get(&gnd_net_id)
            .map(|n| n.name.clone())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "GND".to_string());
        let pwr_name = model
            .nets
            .get(&pwr_net_id)
            .map(|n| n.name.clone())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "+3V3".to_string());

        let has_non_keepout_on = |zones: &[CopperZoneSemantic], layer: &str| -> bool {
            zones.iter().any(|z| !z.is_keepout && z.layer == layer)
        };

        if b.width() > 5.0 && b.height() > 5.0 {
            let mut push_zone = |id: &str, net_id: u32, net_name: &str, layer: &str, priority: u32| {
                if !has_non_keepout_on(&model.zones, layer) {
                    model.zones.push(CopperZoneSemantic {
                        uuid: id.to_string(),
                        net_id,
                        net_name: net_name.to_string(),
                        layer: layer.to_string(),
                        priority,
                        clearance: 0.20,
                        min_thickness: 0.20,
                        thermal_relief: true,
                        thermal_bridge_width: 0.30,
                        outline_pts: outline.clone(),
                        filled_polygons: vec![outline.clone()],
                        is_keepout: false,
                        keepout_no_tracks: false,
                        keepout_no_vias: false,
                        keepout_no_pour: false,
                    });
                }
            };

            if layer_count >= 4 {
                push_zone("zone_in1_gnd", gnd_net_id, &gnd_name, "In1.Cu", 1);
                if pwr_net_id > 0 && pwr_net_id != gnd_net_id {
                    push_zone("zone_in2_pwr", pwr_net_id, &pwr_name, "In2.Cu", 1);
                } else {
                    push_zone("zone_in2_gnd", gnd_net_id, &gnd_name, "In2.Cu", 1);
                }
                push_zone("zone_fcu_gnd_flood", gnd_net_id, &gnd_name, "F.Cu", 0);
                push_zone("zone_bcu_gnd_flood", gnd_net_id, &gnd_name, "B.Cu", 0);
            } else {
                // 2-layer production standard: continuous B.Cu GND plane + F.Cu empty-space GND flood
                push_zone("zone_bcu_gnd_flood", gnd_net_id, &gnd_name, "B.Cu", 1);
                push_zone("zone_fcu_gnd_flood", gnd_net_id, &gnd_name, "F.Cu", 0);
            }
        }

        let via_size = 0.60;
        let via_drill = 0.30;
        let clearance_mm = 0.25;
        let pitch = stitch_pitch_mm.clamp(3.0, 8.0);
        let mut perim_added = 0usize;
        let mut interior_added = 0usize;

        // Only place automatic stitching via arrays when explicitly requested (`stitch_vias = true`).
        if stitch_vias && b.width() > 8.0 && b.height() > 8.0 {
            let edge_off = 1.60;
            let mut x = b.min_x + 2.5;
            while x <= b.max_x - 2.5 {
                for &y in &[b.min_y + edge_off, b.max_y - edge_off] {
                    let c = Point2D { x, y };
                    if is_via_site_clear(model, &b, c, via_size, clearance_mm, gnd_net_id) {
                        perim_added += 1;
                        model.vias.push(ViaSemantic {
                            uuid: format!("via_stitch_perim_{}", perim_added),
                            pos: c,
                            size: via_size,
                            drill: via_drill,
                            layers: ("F.Cu".to_string(), "B.Cu".to_string()),
                            net_id: gnd_net_id,
                            is_tented: true,
                        });
                    }
                }
                x += pitch;
            }
            let mut y = b.min_y + 2.5 + pitch;
            while y <= b.max_y - 2.5 - pitch {
                for &px in &[b.min_x + edge_off, b.max_x - edge_off] {
                    let c = Point2D { x: px, y };
                    if is_via_site_clear(model, &b, c, via_size, clearance_mm, gnd_net_id) {
                        perim_added += 1;
                        model.vias.push(ViaSemantic {
                            uuid: format!("via_stitch_perim_{}", perim_added),
                            pos: c,
                            size: via_size,
                            drill: via_drill,
                            layers: ("F.Cu".to_string(), "B.Cu".to_string()),
                            net_id: gnd_net_id,
                            is_tented: true,
                        });
                    }
                }
                y += pitch;
            }

            let grid_step = (pitch * 1.1).clamp(3.5, 7.0);
            let mut gx = b.min_x + 3.0;
            while gx <= b.max_x - 3.0 {
                let mut gy = b.min_y + 3.0;
                while gy <= b.max_y - 3.0 {
                    let c = Point2D { x: gx, y: gy };
                    if is_via_site_clear(model, &b, c, via_size, clearance_mm, gnd_net_id) {
                        interior_added += 1;
                        model.vias.push(ViaSemantic {
                            uuid: format!("via_stitch_int_{}", interior_added),
                            pos: c,
                            size: via_size,
                            drill: via_drill,
                            layers: ("F.Cu".to_string(), "B.Cu".to_string()),
                            net_id: gnd_net_id,
                            is_tented: true,
                        });
                    }
                    gy += grid_step;
                }
                gx += grid_step;
            }
        }

        // 3. Audit high-speed/signal vias for nearby GND return-path stitching vias (<= 3.5mm)
        let gnd_via_positions: Vec<Point2D> = model
            .vias
            .iter()
            .filter(|v| v.net_id == gnd_net_id)
            .map(|v| v.pos)
            .collect();
        let mut unreferenced_layer_transitions = Vec::new();
        for via in &model.vias {
            if via.net_id != gnd_net_id && via.net_id != pwr_net_id && via.net_id > 0 {
                let has_return_via = gnd_via_positions.iter().any(|gp| gp.dist(via.pos) <= 3.5);
                if !has_return_via && !gnd_via_positions.is_empty() {
                    unreferenced_layer_transitions.push(via.pos);
                }
            }
        }

        let area_cm2 = (b.width() * b.height() / 100.0).max(0.01);
        let gnd_stitch_density_per_cm2 = (gnd_via_positions.len() as f64) / area_cm2;

        ZoneAndStitchSummary {
            zones_configured: model.zones.iter().filter(|z| !z.is_keepout).count(),
            perimeter_stitch_vias_added: perim_added,
            interior_stitch_vias_added: interior_added,
            thermal_vias_added: 0,
            gnd_stitch_density_per_cm2,
            unreferenced_layer_transitions,
        }
    }
}

fn is_via_site_clear(
    model: &PcbSemanticModel,
    board_bbox: &BoundingBox2D,
    pos: Point2D,
    via_size: f64,
    clearance_mm: f64,
    gnd_net_id: u32,
) -> bool {
    let vr = via_size * 0.5;
    let edge_margin = 1.50_f64.max(vr + 0.50);
    if pos.x < board_bbox.min_x + edge_margin
        || pos.x > board_bbox.max_x - edge_margin
        || pos.y < board_bbox.min_y + edge_margin
        || pos.y > board_bbox.max_y - edge_margin
    {
        return false;
    }
    // Check footprint courtyards so stitching vias never punch inside IC/connector/THT bodies
    for fp in &model.footprints {
        if fp.courtyard_width > 0.0 && fp.courtyard_length > 0.0 {
            let rad = (-fp.rotation).to_radians();
            let dx = pos.x - fp.x;
            let dy = pos.y - fp.y;
            let lx = dx * rad.cos() - dy * rad.sin();
            let ly = dx * rad.sin() + dy * rad.cos();
            let pad_margin = vr + clearance_mm + 0.15;
            if (lx - fp.courtyard_offset_x).abs() < fp.courtyard_width * 0.5 + pad_margin
                && (ly - fp.courtyard_offset_y).abs() < fp.courtyard_length * 0.5 + pad_margin
            {
                return false;
            }
        }
    }
    // Check existing vias
    for v in &model.vias {
        let min_d = if v.net_id == gnd_net_id { 1.40 } else { vr + v.size * 0.5 + clearance_mm };
        if v.pos.dist(pos) < min_d {
            return false;
        }
    }
    // Check all pads on all layers
    for fp in &model.footprints {
        for pad in &fp.pads {
            let wp = fp.world_pad_center(pad);
            let pr = pad.width.max(pad.height) * 0.5;
            if pos.dist(wp) < vr + pr + clearance_mm + 0.10 {
                return false;
            }
        }
    }
    // Check all non-GND tracks
    for seg in &model.segments {
        if seg.net_id == gnd_net_id {
            continue;
        }
        let d = point_to_segment_dist(pos, seg.start, seg.end);
        if d < vr + seg.width * 0.5 + clearance_mm {
            return false;
        }
    }
    // Check keepout zones
    for z in model.zones.iter().filter(|z| z.is_keepout && (z.keepout_no_vias || z.keepout_no_pour)) {
        if point_in_poly(pos, &z.outline_pts) {
            return false;
        }
    }
    true
}

fn point_to_segment_dist(p: Point2D, a: Point2D, b: Point2D) -> f64 {
    let dx = b.x - a.x;
    let dy = b.y - a.y;
    let l2 = dx * dx + dy * dy;
    if l2 < 1e-12 {
        return p.dist(a);
    }
    let t = (((p.x - a.x) * dx + (p.y - a.y) * dy) / l2).clamp(0.0, 1.0);
    p.dist(Point2D { x: a.x + t * dx, y: a.y + t * dy })
}

fn point_in_poly(p: Point2D, poly: &[Point2D]) -> bool {
    if poly.len() < 3 {
        return false;
    }
    let mut inside = false;
    let mut j = poly.len() - 1;
    for i in 0..poly.len() {
        let (xi, yi) = (poly[i].x, poly[i].y);
        let (xj, yj) = (poly[j].x, poly[j].y);
        if ((yi > p.y) != (yj > p.y)) && (p.x < (xj - xi) * (p.y - yi) / (yj - yi + 1e-12) + xi) {
            inside = !inside;
        }
        j = i;
    }
    inside
}

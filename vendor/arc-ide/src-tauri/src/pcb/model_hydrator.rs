//! Step 1B: KiCad 8/9 S-Expression AST -> `PcbSemanticModel` Hydrator.
//! Accurately parses `Edge.Cuts` (`gr_rect`/`gr_line`/`gr_arc`/`gr_poly`),
//! asymmetric footprint courtyards (`fp_line`/`fp_rect`/`fp_poly`/`fp_circle`/`fp_arc`),
//! rotated silkscreen positions, tracks, vias, and copper/keepout `(zone ...)` blocks.

use crate::pcb::model::{
    CopperZoneSemantic, EdgePrimitive, FootprintSemantic, LayerDef, NetDef, PadSemantic,
    PcbSemanticModel, Point2D, SilkTextSemantic, TrackSegmentSemantic, ViaSemantic,
};
use crate::pcb::connector_geometry::extract_connector_mating_local_deg;
use crate::pcb::model_hydrator_helpers::{
    extract_at, extract_courtyard_bounds, extract_courtyard_sub_boxes, extract_font_effects,
    extract_layer, extract_layer_or, extract_physical_body_bounds,
    extract_zone_layer,
    extract_net, extract_pts, extract_xy, is_hidden_node,
};
use crate::pcb::sexpr::SExprNode;
use std::collections::HashMap;

fn local_to_world(fx: f64, fy: f64, rot_cw_deg: f64, lx: f64, ly: f64) -> Point2D {
    let rad = rot_cw_deg.to_radians();
    let cos = rad.cos();
    let sin = rad.sin();
    Point2D {
        x: fx + lx * cos - ly * sin,
        y: fy + lx * sin + ly * cos,
    }
}

impl PcbSemanticModel {
    /// Hydrates a complete `PcbSemanticModel` directly from raw S-expression string.
    pub fn from_raw(raw: &str) -> Result<Self, String> {
        let ast = crate::pcb::sexpr::parse_sexpr(raw)?;
        Self::from_ast(&ast)
    }

    /// Hydrates a complete `PcbSemanticModel` from a parsed KiCad 8/9 `.kicad_pcb` S-expression AST.
    pub fn from_ast(root: &SExprNode) -> Result<Self, String> {
        if root.tag() != Some("kicad_pcb") {
            return Err("Root S-expression tag must be 'kicad_pcb'".to_string());
        }
        let version = root
            .find_child("version")
            .and_then(|v| v.children().get(1))
            .and_then(|n| n.as_i64())
            .unwrap_or(20240108) as u32;
        let generator = root
            .find_child("generator")
            .and_then(|g| g.children().get(1))
            .and_then(|n| n.as_str())
            .unwrap_or("pcbnew")
            .to_string();
        let board_thickness_mm = root
            .find_child("general")
            .and_then(|g| g.find_child("thickness"))
            .and_then(|t| t.children().get(1))
            .and_then(|n| n.as_f64())
            .unwrap_or(1.6);

        let mut layers = Vec::new();
        if let Some(layers_node) = root.find_child("layers") {
            for l in layers_node.children().iter().skip(1) {
                let c = l.children();
                if c.len() >= 3 {
                    layers.push(LayerDef {
                        ordinal: c[0].as_i64().unwrap_or(0) as i32,
                        canonical_name: c[1].as_str().unwrap_or("").to_string(),
                        layer_type: c[2].as_str().unwrap_or("signal").to_string(),
                    });
                }
            }
        }

        let mut nets = HashMap::new();
        let mut net_name_to_id: HashMap<String, u32> = HashMap::new();
        for net_node in root.find_children("net") {
            let c = net_node.children();
            if c.len() >= 3 {
                let id = c[1].as_i64().unwrap_or(0) as u32;
                let name = c[2].as_str().unwrap_or("").to_string();
                let is_power = name.starts_with('+') || name == "GND" || name.starts_with("VCC") || name.starts_with("VDD");
                nets.insert(id, NetDef {
                    id,
                    name: name.clone(),
                    is_power,
                    is_diff_pair: false,
                    net_class: if is_power { "Power".to_string() } else { "Default".to_string() },
                });
            }
        }

        let mut edge_cuts = Vec::new();
        for tag in ["gr_rect", "gr_line", "gr_arc"] {
            for node in root.find_children(tag) {
                let layer = extract_layer(node);
                if layer == "Edge.Cuts" {
                    let start = extract_xy(node.find_child("start"));
                    let end = extract_xy(node.find_child("end"));
                    let mid = node.find_child("mid").map(|m| extract_xy(Some(m)));
                    edge_cuts.push(EdgePrimitive {
                        kind: tag.replace("gr_", ""),
                        start,
                        mid,
                        end,
                        stroke_width: 0.1,
                    });
                }
            }
        }
        for poly in root.find_children("gr_poly") {
            if extract_layer(poly) == "Edge.Cuts" {
                let pts = extract_pts(poly.find_child("pts"));
                for w in 0..pts.len() {
                    let next = (w + 1) % pts.len();
                    if pts[w].dist(pts[next]) > 1e-4 {
                        edge_cuts.push(EdgePrimitive {
                            kind: "line".to_string(),
                            start: pts[w],
                            mid: None,
                            end: pts[next],
                            stroke_width: 0.1,
                        });
                    }
                }
            }
        }

        let mut footprints = Vec::new();
        let mut silk_texts = Vec::new();
        let fp_nodes: Vec<&SExprNode> = root.find_children("footprint").chain(root.find_children("module")).collect();
        for (idx, fp_node) in fp_nodes.into_iter().enumerate() {
            let lib_link = fp_node
                .children()
                .get(1)
                .and_then(|s| s.as_str())
                .unwrap_or("Unknown:Footprint")
                .to_string();
            let layer = extract_layer_or(fp_node, "F.Cu");
            let (x, y, raw_rot) = extract_at(fp_node.find_child("at"));
            // Convert KiCad S-expression CCW angle to unified Y-down CW angle
            let rotation = -raw_rot;
            let locked = fp_node.find_child("locked").is_some();

            let mut reference = format!("U{}", idx + 1);
            let mut value = "VALUE".to_string();
            let mut pending_silk: Vec<(String, String, String, String, f64, f64, f64, f64, f64, f64, bool, bool)> =
                Vec::new();
            let default_silk_layer = if layer == "B.Cu" { "B.SilkS" } else { "F.SilkS" };

            for prop_node in fp_node.find_children("property") {
                let c = prop_node.children();
                if c.len() >= 3 {
                    let prop_key = c[1].as_str().unwrap_or("");
                    let prop_val = c[2].as_str().unwrap_or("").to_string();
                    if prop_key == "Reference" && !prop_val.is_empty() {
                        reference = prop_val.clone();
                    } else if prop_key == "Value" && !prop_val.is_empty() {
                        value = prop_val.clone();
                    }
                    let hidden = is_hidden_node(prop_node);
                    let txt_layer = extract_layer_or(prop_node, default_silk_layer);
                    if (prop_key == "Reference" || prop_key == "Value") && !hidden {
                        let (rel_tx, rel_ty, txt_rot) = extract_at(prop_node.find_child("at"));
                        let (h, w, t, mirrored) = extract_font_effects(prop_node.find_child("effects"));
                        pending_silk.push((
                            format!("fp_prop_{}_{}", idx, prop_key),
                            prop_val,
                            prop_key.to_lowercase(),
                            txt_layer,
                            rel_tx,
                            rel_ty,
                            txt_rot,
                            h,
                            w,
                            t,
                            mirrored,
                            hidden,
                        ));
                    }
                }
            }

            for txt_node in fp_node.find_children("fp_text") {
                let c = txt_node.children();
                if c.len() >= 3 {
                    let kind = c[1].as_str().unwrap_or("user");
                    let content = c[2].as_str().unwrap_or("").to_string();
                    if kind == "reference" && content != "REF**" {
                        reference = content.clone();
                    } else if kind == "value" {
                        value = content.clone();
                    }
                    let hidden = is_hidden_node(txt_node);
                    let txt_layer = extract_layer_or(txt_node, default_silk_layer);
                    let (rel_tx, rel_ty, txt_rot) = extract_at(txt_node.find_child("at"));
                    let (h, w, t, mirrored) = extract_font_effects(txt_node.find_child("effects"));
                    pending_silk.push((
                        format!("fp_txt_{}_{}", idx, kind),
                        content,
                        kind.to_string(),
                        txt_layer,
                        rel_tx,
                        rel_ty,
                        txt_rot,
                        h,
                        w,
                        t,
                        mirrored,
                        hidden,
                    ));
                }
            }

            for (id, text, category, txt_layer, rel_tx, rel_ty, txt_rot, h, w, t, mirrored, hidden) in pending_silk {
                let wp = local_to_world(x, y, rotation, rel_tx, rel_ty);
                silk_texts.push(SilkTextSemantic {
                    id,
                    text,
                    category,
                    layer: txt_layer,
                    x: wp.x,
                    y: wp.y,
                    rotation: txt_rot,
                    height: h,
                    width: w,
                    thickness: t,
                    mirrored,
                    hidden,
                    parent_ref: Some(reference.clone()),
                });
            }

            let mut pads = Vec::new();
            for pad_node in fp_node.find_children("pad") {
                let pc = pad_node.children();
                if pc.len() >= 4 {
                    let number = pc[1].as_str().unwrap_or("1").to_string();
                    let pad_type = pc[2].as_str().unwrap_or("smd").to_string();
                    let shape = pc[3].as_str().unwrap_or("roundrect").to_string();
                    let (rel_x, rel_y, pad_rot) = extract_at(pad_node.find_child("at"));
                    let size = extract_xy(pad_node.find_child("size"));
                    let drill = pad_node
                        .find_child("drill")
                        .and_then(|d| {
                            d.children()
                                .iter()
                                .skip(1)
                                .find_map(|v| v.as_f64())
                        });
                    let (net_id, net_name) = extract_net(pad_node.find_child("net"), &mut nets, &mut net_name_to_id);
                    let pad_layers = pad_node
                        .find_child("layers")
                        .map(|l| {
                            l.children()
                                .iter()
                                .skip(1)
                                .filter_map(|s| s.as_str().map(|v| v.to_string()))
                                .collect::<Vec<_>>()
                        })
                        .unwrap_or_else(|| vec!["F.Cu".to_string(), "F.Mask".to_string()]);
                    let has_copper = pad_layers.iter().any(|l| l.ends_with(".Cu") || l == "*.Cu");
                    if !has_copper && number.trim().is_empty() && net_id == 0 && drill.unwrap_or(0.0) <= 0.0 && pad_type != "np_thru_hole" {
                        continue;
                    }
                    pads.push(PadSemantic {
                        number,
                        pad_type,
                        shape,
                        rel_x,
                        rel_y,
                        rotation: pad_rot,
                        width: size.x.max(0.2),
                        height: size.y.max(0.2),
                        drill_diameter: drill,
                        layers: pad_layers,
                        net_id,
                        net_name,
                    });
                }
            }

            let (cw, cl, off_x, off_y) = extract_courtyard_bounds(fp_node, &pads, x, y, raw_rot);
            let courtyard_sub_boxes = extract_courtyard_sub_boxes(fp_node, &pads, x, y, raw_rot, cw, cl);
            let (bw, bl, body_off_x, body_off_y) = extract_physical_body_bounds(fp_node, &pads, raw_rot, cw, cl, off_x, off_y);
            let mating_outward_local_deg = extract_connector_mating_local_deg(fp_node, &pads, cw, cl, off_x, off_y);
            let attr_tokens: Vec<String> = fp_node
                .find_child("attr")
                .map(|a| {
                    a.children()
                        .iter()
                        .skip(1)
                        .filter_map(|c| c.as_str().map(|s| s.to_lowercase()))
                        .collect()
                })
                .unwrap_or_default();
            let mut exclude_from_pos_or_bom = attr_tokens
                .iter()
                .any(|t| t == "exclude_from_pos_files" || t == "exclude_from_bom" || t == "dnp" || t == "board_only");
            for prop_node in fp_node.find_children("property") {
                let c = prop_node.children();
                if c.len() >= 3 {
                    let pk = c[1].as_str().unwrap_or("");
                    let pv = c[2].as_str().unwrap_or("");
                    if pk.eq_ignore_ascii_case("exclude_from_bom")
                        || pk.eq_ignore_ascii_case("dnp")
                        || pv.to_uppercase().contains("NOT POPULATED")
                        || pv.eq_ignore_ascii_case("DNP")
                    {
                        exclude_from_pos_or_bom = true;
                    }
                }
            }
            let mut model_offset_z_mm = 0.0_f64;
            let mut model_rot_x_deg = 0.0_f64;
            for mnode in fp_node.find_children("model") {
                if super::model_hydrator_helpers::is_hidden_node(mnode) {
                    continue;
                }
                if let Some(off) = mnode.find_child("offset").and_then(|o| o.find_child("xyz")) {
                    let oc = off.children();
                    if oc.len() >= 4 {
                        model_offset_z_mm = oc[3].as_f64().unwrap_or(0.0);
                    }
                }
                if let Some(rot_n) = mnode.find_child("rotate").and_then(|r| r.find_child("xyz")) {
                    let rc = rot_n.children();
                    if rc.len() >= 4 {
                        model_rot_x_deg = rc[1].as_f64().unwrap_or(0.0);
                    }
                }
                break;
            }
            let lib_up = lib_link.to_uppercase();
            let is_board_edge_cutout = lib_up.contains("BOARD_EDGE")
                || lib_up.contains("_CUTOUT")
                || lib_up.contains("EDGE_MOUNT")
                || (exclude_from_pos_or_bom
                    && (lib_up.contains("CP_ELEC") || lib_up.contains("RADIAL"))
                    && (model_rot_x_deg.abs() - 90.0).abs() < 5.0
                    && model_offset_z_mm.abs() < 1.5);

            footprints.push(FootprintSemantic {
                reference,
                value,
                library_link: lib_link,
                layer,
                x,
                y,
                rotation,
                locked,
                courtyard_width: cw,
                courtyard_length: cl,
                courtyard_offset_x: off_x,
                courtyard_offset_y: off_y,
                body_width: bw,
                body_length: bl,
                body_offset_x: body_off_x,
                body_offset_y: body_off_y,
                body_height: 1.2,
                has_polarity_mark: true,
                has_3d_model: fp_node.find_child("model").is_some(),
                exclude_from_pos_or_bom,
                is_board_edge_cutout,
                model_offset_z_mm,
                mating_outward_local_deg,
                courtyard_sub_boxes,
                pads,
            });
        }

        // Board-level graphic text on SilkS
        for (idx, txt_node) in root.find_children("gr_text").enumerate() {
            let txt_layer = extract_layer(txt_node);
            if !txt_layer.contains("SilkS") {
                continue;
            }
            let content = txt_node.children().get(1).and_then(|s| s.as_str()).unwrap_or("").to_string();
            let (tx, ty, trot) = extract_at(txt_node.find_child("at"));
            let (h, w, t, mirrored) = extract_font_effects(txt_node.find_child("effects"));
            silk_texts.push(SilkTextSemantic {
                id: format!("gr_txt_{}", idx),
                text: content,
                category: "user".to_string(),
                layer: txt_layer,
                x: tx,
                y: ty,
                rotation: trot,
                height: h,
                width: w,
                thickness: t,
                mirrored,
                hidden: is_hidden_node(txt_node),
                parent_ref: None,
            });
        }

        let mut segments = Vec::new();
        for (idx, seg_node) in root.find_children("segment").enumerate() {
            let start = extract_xy(seg_node.find_child("start"));
            let end = extract_xy(seg_node.find_child("end"));
            let width = seg_node
                .find_child("width")
                .and_then(|w| w.children().get(1))
                .and_then(|v| v.as_f64())
                .unwrap_or(0.2);
            let layer = extract_layer_or(seg_node, "F.Cu");
            let (net_id, _) = extract_net(seg_node.find_child("net"), &mut nets, &mut net_name_to_id);
            segments.push(TrackSegmentSemantic {
                uuid: format!("seg_{}", idx + 1),
                start,
                end,
                width,
                layer,
                net_id,
            });
        }

        let mut vias = Vec::new();
        for (idx, via_node) in root.find_children("via").enumerate() {
            let (vx, vy, _) = extract_at(via_node.find_child("at"));
            let size = via_node
                .find_child("size")
                .and_then(|s| s.children().get(1))
                .and_then(|v| v.as_f64())
                .unwrap_or(0.6);
            let drill = via_node
                .find_child("drill")
                .and_then(|d| d.children().get(1))
                .and_then(|v| v.as_f64())
                .unwrap_or(0.3);
            let (net_id, _) = extract_net(via_node.find_child("net"), &mut nets, &mut net_name_to_id);
            vias.push(ViaSemantic {
                uuid: format!("via_{}", idx + 1),
                pos: Point2D { x: vx, y: vy },
                size,
                drill,
                layers: ("F.Cu".to_string(), "B.Cu".to_string()),
                net_id,
                is_tented: false,
            });
        }

        let mut zones = Vec::new();
        // Hydrate footprint-embedded keepout zones (e.g. RF antenna keepouts) so routers,
        // chamferers, and copper clearance linters automatically honor them on all layers.
        for (fp_idx, fp_node) in root.find_children("footprint").enumerate() {
            let mut fp_ref = format!("FP{}", fp_idx + 1);
            for prop_node in fp_node.find_children("property") {
                let c = prop_node.children();
                if c.len() >= 3 && c[1].as_str() == Some("Reference") {
                    if let Some(rv) = c[2].as_str().filter(|s| !s.is_empty()) {
                        fp_ref = rv.to_string();
                    }
                }
            }
            for (k_idx, z_node) in fp_node.find_children("zone").enumerate() {
                let Some(keepout_node) = z_node.find_child("keepout") else { continue; };
                let outline_pts = z_node
                    .find_child("polygon")
                    .map(|p| extract_pts(p.find_child("pts")))
                    .unwrap_or_default();
                if outline_pts.len() < 3 { continue; }
                let keepout_rule = |key: &str| -> bool {
                    keepout_node
                        .find_child(key)
                        .and_then(|n| n.children().get(1))
                        .and_then(|s| s.as_str())
                        .map(|v| v == "not_allowed")
                        .unwrap_or(false)
                };
                zones.push(CopperZoneSemantic {
                    uuid: format!("fp_keepout_{}_{}", fp_ref, k_idx),
                    net_id: 0,
                    net_name: String::new(),
                    layer: extract_zone_layer(z_node, "*.Cu"),
                    priority: 0,
                    clearance: 0.25,
                    min_thickness: 0.20,
                    thermal_relief: false,
                    thermal_bridge_width: 0.30,
                    outline_pts,
                    filled_polygons: Vec::new(),
                    is_keepout: true,
                    keepout_no_tracks: keepout_rule("tracks"),
                    keepout_no_vias: keepout_rule("vias"),
                    keepout_no_pour: keepout_rule("copperpour"),
                });
            }
        }
        for (idx, z_node) in root.find_children("zone").enumerate() {
            let net_id = z_node
                .find_child("net")
                .and_then(|n| n.children().get(1))
                .and_then(|v| v.as_i64())
                .unwrap_or(0) as u32;
            let net_name = z_node
                .find_child("net_name")
                .and_then(|n| n.children().get(1))
                .and_then(|s| s.as_str())
                .map(|s| s.to_string())
                .or_else(|| nets.get(&net_id).map(|nd| nd.name.clone()))
                .unwrap_or_default();
            let layer = extract_zone_layer(z_node, "B.Cu");
            let priority = z_node
                .find_child("priority")
                .and_then(|p| p.children().get(1))
                .and_then(|v| v.as_i64())
                .unwrap_or(0) as u32;
            let clearance = z_node
                .find_child("connect_pads")
                .and_then(|cp| cp.find_child("clearance"))
                .and_then(|c| c.children().get(1))
                .and_then(|v| v.as_f64())
                .unwrap_or(0.25);
            let min_thickness = z_node
                .find_child("min_thickness")
                .and_then(|m| m.children().get(1))
                .and_then(|v| v.as_f64())
                .unwrap_or(0.20);
            let outline_pts = z_node
                .find_child("polygon")
                .map(|p| extract_pts(p.find_child("pts")))
                .unwrap_or_default();
            let mut filled_polygons = Vec::new();
            for fp_poly in z_node.find_children("filled_polygon") {
                let pts = extract_pts(fp_poly.find_child("pts"));
                if pts.len() >= 3 {
                    filled_polygons.push(pts);
                }
            }
            let keepout_node = z_node.find_child("keepout");
            let is_keepout = keepout_node.is_some();
            let keepout_rule = |key: &str| -> bool {
                keepout_node
                    .and_then(|k| k.find_child(key))
                    .and_then(|n| n.children().get(1))
                    .and_then(|s| s.as_str())
                    .map(|v| v == "not_allowed")
                    .unwrap_or(false)
            };
            zones.push(CopperZoneSemantic {
                uuid: format!("zone_{}", idx + 1),
                net_id,
                net_name,
                layer,
                priority,
                clearance,
                min_thickness,
                thermal_relief: true,
                thermal_bridge_width: 0.30,
                outline_pts,
                filled_polygons,
                is_keepout,
                keepout_no_tracks: keepout_rule("tracks"),
                keepout_no_vias: keepout_rule("vias"),
                keepout_no_pour: keepout_rule("copperpour"),
            });
        }

        Ok(Self {
            version,
            generator,
            board_thickness_mm,
            layers,
            nets,
            edge_cuts,
            footprints,
            segments,
            vias,
            zones,
            silk_texts,
        })
    }
}

pub fn hydrate_pcb_model(raw: &str) -> Result<PcbSemanticModel, String> {
    PcbSemanticModel::from_raw(raw)
}

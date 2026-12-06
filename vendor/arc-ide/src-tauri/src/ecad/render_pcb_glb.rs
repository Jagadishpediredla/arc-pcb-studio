//! Pure-Rust + cached-3D-model PCB GLB exporter (`render_native_pcb_glb`).
//!
//! Builds exact KiCad stackup meshes (`_PCB`, `_copper`, `_pad`, `_via`, `_soldermask`,
//! `_silkscreen`) cleanly in ~50–150 ms and instances cached per-footprint STEP/WRL GLB meshes.

use super::render_glb_binary::{ExtractedPrimitive, GlbWriter};
use super::render_glb_earcut::{clip_rect_to_convex_poly, simplify_zone_poly, subtract_rects_from_bounds, MeshBuilder};
use super::render_pcb_glb_traces::{push_continuous_copper_traces, TraceSegInput};
use super::render_glb_models::{extract_footprint_instances, load_or_build_model_assets};
use crate::pcb::model::PcbSemanticModel;
use crate::pcb::sexpr::{parse_sexpr, SExprNode};
use serde_json::json;
use std::collections::HashMap;
use std::fs;
use std::path::Path;

pub async fn render_native_pcb_glb(cli_path: &str, pcb_path: &Path, out_glb: &Path) -> Result<(), String> {
    let t_parse = std::time::Instant::now();
    let raw = fs::read_to_string(pcb_path).map_err(|e| format!("Read PCB failed: {e}"))?;
    let ast = parse_sexpr(&raw).map_err(|e| format!("Parse PCB AST failed: {e}"))?;
    let model = PcbSemanticModel::from_ast(&ast)?;
    super::pipeline_profiler::record_span(8, "glb_parse_pcb", "rust_native", false, t_parse, Some(format!("bytes={}", raw.len())));

    let t_models = std::time::Instant::now();
    let instances = extract_footprint_instances(&ast, pcb_path.parent());
    let model_assets = load_or_build_model_assets(cli_path, &instances).await?;
    super::pipeline_profiler::record_span(
        8,
        "glb_load_or_build_models",
        "rust_parallel",
        false,
        t_models,
        Some(format!("instances={} unique_assets={}", instances.len(), model_assets.len())),
    );
    let t_mesh = std::time::Instant::now();

    let stem = pcb_path.file_stem().and_then(|s| s.to_str()).unwrap_or("board");
    let thickness_mm = if model.board_thickness_mm > 0.2 { model.board_thickness_mm } else { 1.6 };
    let core_top = ((thickness_mm - 0.09).max(0.25) * 0.001) as f32;
    let cu_h = 0.000035_f32;
    let pad_h = 0.000040_f32;
    let top_mask_y = core_top + 0.000050;
    let bot_mask_y = -0.000050_f32;
    let top_silk_y = core_top + 0.000095;
    let bot_silk_y = -0.000095_f32;
    let top_comp_y = (core_top + 0.000105) as f64;
    let bot_comp_y = -0.000105_f64;

    let outline = extract_board_outline_poly(&model);
    let (bx0, by0, bx1, by1) = poly_bbox(&outline);

    let mut fr4_mesh = MeshBuilder::default();
    fr4_mesh.push_prism(&outline, 0.0, core_top, true, true, true);

    let mut copper_mesh = MeshBuilder::default();
    let mut f_cu_segs: Vec<TraceSegInput> = Vec::new();
    let mut b_cu_segs: Vec<TraceSegInput> = Vec::new();
    for seg in &model.segments {
        let item = TraceSegInput {
            x1: seg.start.x,
            y1: seg.start.y,
            x2: seg.end.x,
            y2: seg.end.y,
            width: seg.width,
        };
        if seg.layer == "B.Cu" {
            b_cu_segs.push(item);
        } else if seg.layer == "F.Cu" {
            f_cu_segs.push(item);
        }
    }
    for arc in ast.find_children("arc") {
        let layer = child_str(arc, "layer").unwrap_or("F.Cu");
        let is_bot = layer == "B.Cu";
        if !is_bot && layer != "F.Cu" {
            continue;
        }
        let width = child_f64(arc, "width").unwrap_or(0.25);
        let p0 = child_xy(arc, "start");
        let pm = child_xy(arc, "mid");
        let p1 = child_xy(arc, "end");
        let pts = sample_arc_3pt(p0, pm, p1, 10);
        let target = if is_bot { &mut b_cu_segs } else { &mut f_cu_segs };
        for w in pts.windows(2) {
            target.push(TraceSegInput { x1: w[0].0, y1: w[0].1, x2: w[1].0, y2: w[1].1, width });
        }
    }
    push_continuous_copper_traces(&mut copper_mesh, &f_cu_segs, core_top, core_top + cu_h);
    push_continuous_copper_traces(&mut copper_mesh, &b_cu_segs, -cu_h, 0.0);
    for z in model.zones.iter().filter(|z| !z.is_keepout) {
        let is_bot = z.layer == "B.Cu";
        if !is_bot && z.layer != "F.Cu" {
            continue;
        }
        let (y0, y1) = if is_bot { (-cu_h, 0.0) } else { (core_top, core_top + cu_h) };
        for fp_poly in &z.filled_polygons {
            if fp_poly.len() < 3 {
                continue;
            }
            let raw_pts: Vec<(f64, f64)> = fp_poly.iter().map(|p| (p.x, p.y)).collect();
            let pts = simplify_zone_poly(&raw_pts, 0.08);
            if pts.len() >= 3 {
                copper_mesh.push_prism(&pts, y0, y1, !is_bot, is_bot, false);
            }
        }
    }

    let mut pad_mesh = MeshBuilder::default();
    let mut via_mesh = MeshBuilder::default();
    let mut fmask_holes = Vec::new();
    let mut bmask_holes = Vec::new();

    for fp in &model.footprints {
        for p in &fp.pads {
            let wp = fp.world_pad_center(p);
            if p.pad_type == "np_thru_hole" {
                continue;
            }
            let is_tht = p.pad_type == "thru_hole";
            let on_top = is_tht || p.layers.iter().any(|l| l == "F.Cu" || l == "*.Cu");
            let on_bot = is_tht || p.layers.iter().any(|l| l == "B.Cu" || l == "*.Cu");
            let drill = p.drill_diameter.unwrap_or(0.0);
            if on_top {
                emit_pad_shape(&mut pad_mesh, wp.x, wp.y, p.width, p.height, p.rotation, &p.shape, drill, core_top, core_top + pad_h);
            }
            if on_bot {
                emit_pad_shape(&mut pad_mesh, wp.x, wp.y, p.width, p.height, p.rotation, &p.shape, drill, -pad_h, 0.0);
            }
            if is_tht && drill > 0.05 {
                let r_in = drill * 0.5;
                let r_out = (r_in + 0.04).min(p.width.min(p.height) * 0.5).max(r_in + 0.01);
                pad_mesh.push_annulus_prism(wp.x, wp.y, r_out, r_out, 0.0, r_in, -pad_h, core_top + pad_h, 12, true);
            }
            let rad = (-p.rotation).to_radians();
            let aw = (p.width * rad.cos().abs() + p.height * rad.sin().abs()) * 0.5 + 0.05;
            let ah = (p.width * rad.sin().abs() + p.height * rad.cos().abs()) * 0.5 + 0.05;
            let hbox = (wp.x - aw, wp.y - ah, wp.x + aw, wp.y + ah);
            if is_tht || p.layers.iter().any(|l| l == "F.Mask" || l == "*.Mask") {
                fmask_holes.push(hbox);
            }
            if is_tht || p.layers.iter().any(|l| l == "B.Mask" || l == "*.Mask") {
                bmask_holes.push(hbox);
            }
        }
    }

    for v in &model.vias {
        let r_out = (v.size * 0.5).max(0.15);
        let r_in = (v.drill * 0.5).min(r_out - 0.04).max(0.05);
        via_mesh.push_annulus_prism(v.pos.x, v.pos.y, r_out, r_out, 0.0, r_in, -cu_h, core_top + cu_h, 12, true);
    }

    let outline_convex = is_convex_poly(&outline);
    let mut mask_mesh = MeshBuilder::default();
    for strip in subtract_rects_from_bounds(bx0, by0, bx1, by1, &fmask_holes) {
        let clipped = if outline_convex {
            clip_rect_to_convex_poly(strip, &outline)
        } else {
            vec![(strip.0, strip.1), (strip.2, strip.1), (strip.2, strip.3), (strip.0, strip.3)]
        };
        if clipped.len() >= 3 {
            mask_mesh.push_flat_poly_y(&clipped, top_mask_y, 1.0);
        }
    }
    for strip in subtract_rects_from_bounds(bx0, by0, bx1, by1, &bmask_holes) {
        let clipped = if outline_convex {
            clip_rect_to_convex_poly(strip, &outline)
        } else {
            vec![(strip.0, strip.1), (strip.2, strip.1), (strip.2, strip.3), (strip.0, strip.3)]
        };
        if clipped.len() >= 3 {
            mask_mesh.push_flat_poly_y(&clipped, bot_mask_y, -1.0);
        }
    }

    let mut silk_mesh = MeshBuilder::default();
    let mut comp_silk: HashMap<String, MeshBuilder> = HashMap::new();
    emit_ast_silkscreen(&ast, &model, &mut silk_mesh, &mut comp_silk, top_silk_y, bot_silk_y);

    super::pipeline_profiler::record_span(8, "glb_build_board_meshes", "rust_native", false, t_mesh, None);
    let t_write = std::time::Instant::now();
    let mut writer = GlbWriter::default();
    writer.nodes.push(json!({ "name": stem, "children": [] }));
    let mut root_children: Vec<usize> = Vec::new();

    // Emit unique cached 3D model meshes ONCE, then instance per footprint
    let mut mesh_by_key: HashMap<String, usize> = HashMap::new();
    for (key, asset) in model_assets {
        let mi = writer.add_mesh_from_primitives(&format!("model_{key}"), &asset.primitives);
        mesh_by_key.insert(key, mi);
    }
    let fp_by_ref: HashMap<String, &crate::pcb::model::FootprintSemantic> = model
        .footprints
        .iter()
        .map(|f| (f.reference.trim().to_string(), f))
        .collect();
    let mat_fallback_pkg = json!({ "pbrMetallicRoughness": { "baseColorFactor": [0.11, 0.11, 0.13, 1.0], "metallicFactor": 0.08, "roughnessFactor": 0.52 } });
    for inst in &instances {
        if inst.ref_des.is_empty() {
            continue;
        }
        let resolved_meshes: Vec<usize> = inst.models.iter().filter_map(|m| mesh_by_key.get(&m.cache_key).copied()).collect();
        if resolved_meshes.is_empty() {
            // Never silently drop a physical component with pads if its STEP/WRL failed to load:
            // synthesize an accurate dark-epoxy procedural body prism from its footprint body dimensions.
            if let Some(fp) = fp_by_ref.get(inst.ref_des.trim()) {
                let ref_u = fp.reference.trim().to_ascii_uppercase();
                let is_mech = fp.pads.is_empty()
                    || ref_u.starts_with("H")
                    || ref_u.starts_with("MH")
                    || ref_u.starts_with("FID")
                    || ref_u.starts_with("TP");
                if !is_mech {
                    let bw = (fp.body_width.max(fp.courtyard_width * 0.72)).clamp(1.0, 40.0);
                    let bl = (fp.body_length.max(fp.courtyard_length * 0.72)).clamp(1.0, 40.0);
                    let bh_mm = if fp.pads.len() >= 16 { 1.85 } else if fp.pads.len() >= 4 { 1.45 } else { 0.65 };
                    let is_bot = inst.layer == "B.Cu";
                    let (y0, y1) = if is_bot {
                        ((bot_comp_y as f32) - (bh_mm * 0.001) as f32, bot_comp_y as f32)
                    } else {
                        (top_comp_y as f32, (top_comp_y as f32) + (bh_mm * 0.001) as f32)
                    };
                    let mut fb_mb = MeshBuilder::default();
                    let (hw, hl) = (bw * 0.5, bl * 0.5);
                    let rad = (-inst.rot_ccw_deg).to_radians();
                    let (cr, sr) = (rad.cos(), rad.sin());
                    let (ox, oy) = (fp.body_offset_x, fp.body_offset_y);
                    let poly: Vec<(f64, f64)> = [(-hw + ox, -hl + oy), (hw + ox, -hl + oy), (hw + ox, hl + oy), (-hw + ox, hl + oy)]
                        .into_iter()
                        .map(|(lx, ly)| (inst.x_mm + lx * cr - ly * sr, inst.y_mm + lx * sr + ly * cr))
                        .collect();
                    fb_mb.push_prism(&poly, y0, y1, true, true, true);
                    if !fb_mb.pos.is_empty() && !fb_mb.idx.is_empty() {
                        let mi = writer.add_mesh_from_primitives(
                            &format!("fallback_{}", inst.ref_des),
                            &[ExtractedPrimitive { pos: fb_mb.pos, norm: fb_mb.norm, color0: None, idx: fb_mb.idx, material: mat_fallback_pkg.clone() }],
                        );
                        let ni = writer.nodes.len();
                        writer.nodes.push(json!({ "name": inst.ref_des, "mesh": mi }));
                        root_children.push(ni);
                    }
                }
            }
            continue;
        }
        let is_bot = inst.layer == "B.Cu";
        let surf_y = if is_bot { bot_comp_y } else { top_comp_y };
        let half = inst.rot_ccw_deg.to_radians() * 0.5;
        let (s, c) = (half.sin(), half.cos());
        let rot = if is_bot { [c, 0.0, -s, 0.0] } else { [0.0, s, 0.0, c] };
        let trans = [inst.x_mm * 0.001, surf_y, inst.y_mm * 0.001];

        let ni = writer.nodes.len();
        if resolved_meshes.len() == 1 {
            writer.nodes.push(json!({ "name": inst.ref_des, "translation": trans, "rotation": rot, "mesh": resolved_meshes[0] }));
        } else {
            let base = writer.nodes.len() + 1;
            let sub_children: Vec<usize> = (0..resolved_meshes.len()).map(|k| base + k).collect();
            writer.nodes.push(json!({ "name": inst.ref_des, "translation": trans, "rotation": rot, "children": sub_children }));
            for (k, &mi) in resolved_meshes.iter().enumerate() {
                writer.nodes.push(json!({ "name": format!("{}_m{}", inst.ref_des, k), "mesh": mi }));
            }
        }
        root_children.push(ni);
    }

    let mat_fr4 = json!({ "pbrMetallicRoughness": { "baseColorFactor": [0.3, 0.3, 0.3, 1.0], "metallicFactor": 0.0, "roughnessFactor": 0.8 } });
    let mat_cu = json!({ "pbrMetallicRoughness": { "baseColorFactor": [0.70, 0.61, 0.0, 1.0], "metallicFactor": 1.0, "roughnessFactor": 0.4 } });
    let mat_pad = json!({ "pbrMetallicRoughness": { "baseColorFactor": [0.5, 0.5, 0.5, 1.0], "metallicFactor": 1.0, "roughnessFactor": 0.4 } });
    let mat_mask = json!({ "alphaMode": "BLEND", "pbrMetallicRoughness": { "baseColorFactor": [0.08, 0.20, 0.14, 0.83], "metallicFactor": 0.0, "roughnessFactor": 0.6 } });
    let mat_silk = json!({ "alphaMode": "OPAQUE", "pbrMetallicRoughness": { "baseColorFactor": [0.98, 0.98, 0.96, 1.0], "metallicFactor": 0.0, "roughnessFactor": 0.55 }, "emissiveFactor": [0.08, 0.08, 0.08] });

    for (ref_key, mb) in comp_silk {
        if mb.pos.is_empty() || mb.idx.is_empty() { continue; }
        let mname = format!("{ref_key}_silk");
        let mi = writer.add_mesh_from_primitives(&mname, &[ExtractedPrimitive { pos: mb.pos, norm: mb.norm, color0: None, idx: mb.idx, material: mat_silk.clone() }]);
        let ni = writer.nodes.len();
        writer.nodes.push(json!({ "name": mname, "mesh": mi }));
        root_children.push(ni);
    }
    for (suffix, mb, mat) in [
        ("PCB", fr4_mesh, mat_fr4),
        ("copper", copper_mesh, mat_cu.clone()),
        ("pad", pad_mesh, mat_pad),
        ("via", via_mesh, mat_cu),
        ("soldermask", mask_mesh, mat_mask),
        ("silkscreen", silk_mesh, mat_silk),
    ] {
        if mb.pos.is_empty() || mb.idx.is_empty() { continue; }
        let mname = format!("{stem}_{suffix}");
        let mi = writer.add_mesh_from_primitives(&mname, &[ExtractedPrimitive { pos: mb.pos, norm: mb.norm, color0: None, idx: mb.idx, material: mat }]);
        let ni = writer.nodes.len();
        writer.nodes.push(json!({ "name": mname, "mesh": mi }));
        root_children.push(ni);
    }

    let res = writer.write_glb_atomic(out_glb, &root_children);
    super::pipeline_profiler::record_span(8, "glb_assemble_and_write", "rust_native", false, t_write, None);
    res
}

fn emit_pad_shape(
    mb: &mut MeshBuilder,
    cx: f64,
    cy: f64,
    w: f64,
    h: f64,
    rot_ccw: f64,
    shape: &str,
    drill: f64,
    y0: f32,
    y1: f32,
) {
    if shape == "circle" {
        let r = (w.max(h) * 0.5).max(0.08);
        mb.push_annulus_prism(cx, cy, r, r, rot_ccw, if drill > 0.05 { drill * 0.5 } else { 0.0 }, y0, y1, 12, false);
        return;
    }
    if shape == "oval" {
        let rad = (-rot_ccw).to_radians();
        let (cr, sr) = (rad.cos(), rad.sin());
        let (dx, dy) = if w >= h {
            ((w - h) * 0.5 * cr, (w - h) * 0.5 * sr)
        } else {
            (-(h - w) * 0.5 * sr, (h - w) * 0.5 * cr)
        };
        mb.push_capsule(cx - dx, cy - dy, cx + dx, cy + dy, w.min(h), y0, y1, None);
        return;
    }
    let hw = w * 0.5;
    let hh = h * 0.5;
    let local_pts = if shape == "roundrect" {
        let r = (w.min(h) * 0.22).min(0.25);
        if r > 0.03 {
            vec![
                (-hw + r, -hh), (hw - r, -hh), (hw, -hh + r), (hw, hh - r),
                (hw - r, hh), (-hw + r, hh), (-hw, hh - r), (-hw, -hh + r),
            ]
        } else {
            vec![(-hw, -hh), (hw, -hh), (hw, hh), (-hw, hh)]
        }
    } else {
        vec![(-hw, -hh), (hw, -hh), (hw, hh), (-hw, hh)]
    };
    let rad = (-rot_ccw).to_radians();
    let (cr, sr) = (rad.cos(), rad.sin());
    let poly: Vec<(f64, f64)> = local_pts.into_iter().map(|(lx, ly)| (cx + lx * cr - ly * sr, cy + lx * sr + ly * cr)).collect();
    mb.push_prism(&poly, y0, y1, true, true, true);
}

fn emit_ast_silkscreen(
    ast: &SExprNode,
    model: &PcbSemanticModel,
    silk: &mut MeshBuilder,
    comp_silk: &mut HashMap<String, MeshBuilder>,
    top_y: f32,
    bot_y: f32,
) {
    let emit_prim = |node: &SExprNode, tag: &str, xform: &dyn Fn(f64, f64) -> (f64, f64), out: &mut MeshBuilder| {
        let layer = child_str(node, "layer").unwrap_or("");
        let fy = if layer.starts_with("F.Silk") { top_y } else if layer.starts_with("B.Silk") { bot_y } else { return; };
        let w = node.find_child("stroke").and_then(|st| child_f64(st, "width")).or_else(|| child_f64(node, "width")).unwrap_or(0.12).clamp(0.06, 0.45);
        match tag {
            "fp_line" | "gr_line" => {
                let ((x1, y1), (x2, y2)) = (xform(child_xy(node, "start").0, child_xy(node, "start").1), xform(child_xy(node, "end").0, child_xy(node, "end").1));
                out.push_capsule(x1, y1, x2, y2, w, fy, fy, Some(fy));
            }
            "fp_rect" | "gr_rect" => {
                let (a, b) = (child_xy(node, "start"), child_xy(node, "end"));
                let corners = [(a.0, a.1), (b.0, a.1), (b.0, b.1), (a.0, b.1)];
                for i in 0..4 {
                    let (p0, p1) = (xform(corners[i].0, corners[i].1), xform(corners[(i + 1) % 4].0, corners[(i + 1) % 4].1));
                    out.push_capsule(p0.0, p0.1, p1.0, p1.1, w, fy, fy, Some(fy));
                }
            }
            "fp_circle" | "gr_circle" => {
                let (c, e) = (child_xy(node, "center"), child_xy(node, "end"));
                let r = (e.0 - c.0).hypot(e.1 - c.1);
                if r > 0.04 {
                    for i in 0..16 {
                        let (a0, a1) = ((i as f64) * std::f64::consts::TAU / 16.0, ((i + 1) as f64) * std::f64::consts::TAU / 16.0);
                        let (p0, p1) = (xform(c.0 + r * a0.cos(), c.1 + r * a0.sin()), xform(c.0 + r * a1.cos(), c.1 + r * a1.sin()));
                        out.push_capsule(p0.0, p0.1, p1.0, p1.1, w, fy, fy, Some(fy));
                    }
                }
            }
            "fp_arc" | "gr_arc" => {
                let pts = sample_arc_3pt(child_xy(node, "start"), child_xy(node, "mid"), child_xy(node, "end"), 10);
                for win in pts.windows(2) {
                    let (p0, p1) = (xform(win[0].0, win[0].1), xform(win[1].0, win[1].1));
                    out.push_capsule(p0.0, p0.1, p1.0, p1.1, w, fy, fy, Some(fy));
                }
            }
            "fp_poly" | "gr_poly" => {
                if let Some(pts_n) = node.find_child("pts") {
                    let pts: Vec<(f64, f64)> = pts_n.find_children("xy").filter_map(|xy| {
                        let c = xy.children();
                        (c.len() >= 3).then(|| xform(c[1].as_f64().unwrap_or(0.0), c[2].as_f64().unwrap_or(0.0)))
                    }).collect();
                    if pts.len() >= 3 { out.push_flat_poly_y(&pts, fy, if fy >= 0.0 { 1.0 } else { -1.0 }); }
                }
            }
            _ => {}
        }
    };

    let known_refs: std::collections::HashSet<String> = model.footprints.iter().map(|f| f.reference.trim().to_uppercase()).collect();
    for tag in ["gr_line", "gr_rect", "gr_circle", "gr_arc", "gr_poly"] {
        for n in ast.find_children(tag) { emit_prim(n, tag, &|x, y| (x, y), silk); }
    }
    for fp_node in ast.find_children("footprint").chain(ast.find_children("module")) {
        let fp_ref = fp_node.find_children("property")
            .find(|p| p.children().get(1).and_then(|v| v.as_str()) == Some("Reference"))
            .and_then(|p| p.children().get(2)).and_then(|v| v.as_str())
            .or_else(|| fp_node.find_children("fp_text").find(|t| t.children().get(1).and_then(|v| v.as_str()) == Some("reference")).and_then(|t| t.children().get(2)).and_then(|v| v.as_str()))
            .unwrap_or("").trim().to_uppercase();
        let (fx, fy, frot_ccw) = fp_node.find_child("at").map(|at| {
            let c = at.children();
            (c.get(1).and_then(|v| v.as_f64()).unwrap_or(0.0), c.get(2).and_then(|v| v.as_f64()).unwrap_or(0.0), c.get(3).and_then(|v| v.as_f64()).unwrap_or(0.0))
        }).unwrap_or((0.0, 0.0, 0.0));
        let rad = (-frot_ccw).to_radians();
        let (cr, sr) = (rad.cos(), rad.sin());
        let xform = move |lx: f64, ly: f64| -> (f64, f64) { (fx + lx * cr - ly * sr, fy + lx * sr + ly * cr) };
        let dst = if !fp_ref.is_empty() { comp_silk.entry(fp_ref).or_default() } else { &mut *silk };
        for tag in ["fp_line", "fp_rect", "fp_circle", "fp_arc", "fp_poly"] {
            for n in fp_node.find_children(tag) { emit_prim(n, tag, &xform, dst); }
        }
    }
    for txt in &model.silk_texts {
        if txt.hidden || txt.text.trim().is_empty() { continue; }
        let fy = if txt.layer.starts_with("F.Silk") { top_y } else if txt.layer.starts_with("B.Silk") { bot_y } else { continue; };
        let key = txt.text.trim().to_uppercase();
        let dst = if known_refs.contains(&key) { comp_silk.entry(key).or_default() } else { &mut *silk };
        dst.push_stroke_text(&txt.text, txt.x, txt.y, txt.rotation, txt.height, txt.thickness, txt.mirrored, fy);
    }
}

fn extract_board_outline_poly(model: &PcbSemanticModel) -> Vec<(f64, f64)> {
    for e in &model.edge_cuts {
        if e.kind == "rect" {
            let x0 = e.start.x.min(e.end.x);
            let y0 = e.start.y.min(e.end.y);
            let x1 = e.start.x.max(e.end.x);
            let y1 = e.start.y.max(e.end.y);
            return vec![(x0, y0), (x1, y0), (x1, y1), (x0, y1)];
        }
        if e.kind == "circle" {
            let r = e.start.dist(e.end).max(1.0);
            return (0..36)
                .map(|i| {
                    let a = (i as f64) * std::f64::consts::TAU / 36.0;
                    (e.start.x + r * a.cos(), e.start.y + r * a.sin())
                })
                .collect();
        }
    }
    let mut segs: Vec<((f64, f64), (f64, f64))> = Vec::new();
    for e in &model.edge_cuts {
        if e.kind == "arc" {
            if let Some(m) = e.mid {
                let pts = sample_arc_3pt((e.start.x, e.start.y), (m.x, m.y), (e.end.x, e.end.y), 8);
                for w in pts.windows(2) {
                    segs.push((w[0], w[1]));
                }
                continue;
            }
        }
        segs.push(((e.start.x, e.start.y), (e.end.x, e.end.y)));
    }
    if segs.is_empty() {
        return vec![(0.0, 0.0), (model.board_width_mm(), 0.0), (model.board_width_mm(), model.board_height_mm()), (0.0, model.board_height_mm())];
    }
    let mut poly = vec![segs[0].0, segs[0].1];
    let mut used = vec![false; segs.len()];
    used[0] = true;
    for _ in 1..segs.len() {
        let tail = *poly.last().unwrap();
        let mut best: Option<(usize, bool, f64)> = None;
        for (i, &(a, b)) in segs.iter().enumerate() {
            if used[i] { continue; }
            let d0 = (a.0 - tail.0).hypot(a.1 - tail.1);
            let d1 = (b.0 - tail.0).hypot(b.1 - tail.1);
            let (flip, d) = if d0 <= d1 { (false, d0) } else { (true, d1) };
            if best.map_or(true, |b_cur| d < b_cur.2) {
                best = Some((i, flip, d));
            }
        }
        if let Some((bi, flip, d)) = best {
            if d < 0.25 {
                used[bi] = true;
                let next_pt = if flip { segs[bi].0 } else { segs[bi].1 };
                if (next_pt.0 - poly[0].0).hypot(next_pt.1 - poly[0].1) > 0.02 {
                    poly.push(next_pt);
                }
            } else {
                break;
            }
        }
    }
    if poly.len() >= 3 { poly } else { vec![(0.0, 0.0), (model.board_width_mm(), 0.0), (model.board_width_mm(), model.board_height_mm()), (0.0, model.board_height_mm())] }
}

fn poly_bbox(pts: &[(f64, f64)]) -> (f64, f64, f64, f64) {
    let (mut x0, mut y0, mut x1, mut y1) = (f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY);
    for &(x, y) in pts {
        x0 = x0.min(x); y0 = y0.min(y); x1 = x1.max(x); y1 = y1.max(y);
    }
    (x0, y0, x1, y1)
}

fn sample_arc_3pt(s: (f64, f64), m: (f64, f64), e: (f64, f64), steps: usize) -> Vec<(f64, f64)> {
    let d = 2.0 * (s.0 * (m.1 - e.1) + m.0 * (e.1 - s.1) + e.0 * (s.1 - m.1));
    if d.abs() < 1e-9 {
        return vec![s, e];
    }
    let s2 = s.0 * s.0 + s.1 * s.1;
    let m2 = m.0 * m.0 + m.1 * m.1;
    let e2 = e.0 * e.0 + e.1 * e.1;
    let cx = (s2 * (m.1 - e.1) + m2 * (e.1 - s.1) + e2 * (s.1 - m.1)) / d;
    let cy = (s2 * (e.0 - m.0) + m2 * (s.0 - e.0) + e2 * (m.0 - s.0)) / d;
    let r = (s.0 - cx).hypot(s.1 - cy);
    let a0 = (s.1 - cy).atan2(s.0 - cx);
    let am = (m.1 - cy).atan2(m.0 - cx);
    let a1 = (e.1 - cy).atan2(e.0 - cx);
    let norm_pos = |a: f64| a.rem_euclid(std::f64::consts::TAU);
    let dm = norm_pos(am - a0);
    let d1 = norm_pos(a1 - a0);
    let sweep = if dm <= d1 { d1 } else { d1 - std::f64::consts::TAU };
    (0..=steps)
        .map(|i| {
            let a = a0 + sweep * (i as f64 / steps as f64);
            (cx + r * a.cos(), cy + r * a.sin())
        })
        .collect()
}

fn child_str<'a>(n: &'a SExprNode, key: &str) -> Option<&'a str> { n.find_child(key).and_then(|c| c.children().get(1)).and_then(|v| v.as_str()) }
fn child_f64(n: &SExprNode, key: &str) -> Option<f64> { n.find_child(key).and_then(|c| c.children().get(1)).and_then(|v| v.as_f64()) }

fn child_xy(n: &SExprNode, key: &str) -> (f64, f64) {
    n.find_child(key)
        .map(|c| (c.children().get(1).and_then(|v| v.as_f64()).unwrap_or(0.0), c.children().get(2).and_then(|v| v.as_f64()).unwrap_or(0.0)))
        .unwrap_or((0.0, 0.0))
}

fn is_convex_poly(pts: &[(f64, f64)]) -> bool {
    if pts.len() < 3 { return false; }
    let (mut sign, n) = (0.0_f64, pts.len());
    for i in 0..n {
        let ((x0, y0), (x1, y1), (x2, y2)) = (pts[i], pts[(i + 1) % n], pts[(i + 2) % n]);
        let cross = (x1 - x0) * (y2 - y1) - (y1 - y0) * (x2 - x1);
        if cross.abs() > 1e-6 { if sign == 0.0 { sign = cross; } else if sign * cross < 0.0 { return false; } }
    }
    true
}

//! Step 21: Complete 14-Rule KiCad S-Expression AST & Geometric Linter (Rust Backend)
//! Performs raw S-expression lexical/AST inspection + 2D OBB SAT courtyard collision +
//! pad-center snap + silkscreen-over-pad + Python layer-flip verification in native Rust.

use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use crate::pcb::model::{FootprintSemantic, PcbSemanticModel, Point2D};
use crate::pcb::geometry::{check_obb_sat_overlap, BoardGeometryEngine, BoundingBox2D};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RustSExprLintItem {
    pub rule_id: String,
    pub severity: String, // "error" | "warning" | "suggestion"
    pub stage_id: String,
    pub line: usize,
    pub title: String,
    pub message: String,
    pub current_sexpr: String,
    pub suggested_sexpr_fix: String,
    pub x_mm: Option<f64>,
    pub y_mm: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RustSExprLintReport {
    pub valid_syntax: bool,
    pub total_lines: usize,
    pub error_count: usize,
    pub warning_count: usize,
    pub suggestion_count: usize,
    pub score_out_of_100: i32,
    pub items: Vec<RustSExprLintItem>,
}

fn find_line_containing(lines: &[(usize, &str)], needle: &str) -> usize {
    for &(line_num, line) in lines {
        if line.contains(needle) {
            return line_num;
        }
    }
    1
}

fn is_non_colliding_mechanical(fp: &FootprintSemantic) -> bool {
    let r = fp.reference.to_uppercase();
    if r.starts_with('H') || r.starts_with("MH") || r.starts_with("TP") || r.starts_with("FID") || r.starts_with(" LOGO") {
        return true;
    }
    let min_dim = fp.courtyard_width.min(fp.courtyard_length);
    let max_dim = fp.courtyard_width.max(fp.courtyard_length);
    min_dim >= 14.0 && max_dim >= 22.0
}

pub fn lint_raw_and_semantic_pcb(
    raw_source: &str,
    model: &PcbSemanticModel,
) -> RustSExprLintReport {
    lint_raw_and_semantic_pcb_with_opts(raw_source, model, true)
}

pub fn lint_raw_and_semantic_pcb_with_opts(
    raw_source: &str,
    model: &PcbSemanticModel,
    include_copper_clearance: bool,
) -> RustSExprLintReport {
    let mut items = Vec::new();
    let raw_lines: Vec<&str> = raw_source.lines().collect();
    // Skip high-volume `(xy ...)` zone-fill vertices when scanning for line numbers.
    let lines: Vec<(usize, &str)> = raw_lines
        .iter()
        .enumerate()
        .filter(|(_, l)| !l.trim_start().starts_with("(xy "))
        .map(|(i, &l)| (i + 1, l))
        .collect();

    // 1. LINT_001: Check balanced parentheses in raw text
    let mut depth: i32 = 0;
    let mut in_quotes = false;
    let mut prev_char = '\0';
    let mut line_num = 1usize;
    let mut last_open_line = 1usize;

    for ch in raw_source.chars() {
        if ch == '\n' {
            line_num += 1;
        }
        if ch == '"' && prev_char != '\\' {
            in_quotes = !in_quotes;
        } else if !in_quotes {
            if ch == '(' {
                depth += 1;
                last_open_line = line_num;
            } else if ch == ')' {
                depth -= 1;
                if depth < 0 {
                    items.push(RustSExprLintItem {
                        rule_id: "LINT_001_PAREN_BALANCE".to_string(),
                        severity: "error".to_string(),
                        stage_id: "STAGE_01".to_string(),
                        line: line_num,
                        title: "Extra Closing Parenthesis \")\" in S-Expression".to_string(),
                        message: format!("Unmatched ')' at line {}.", line_num),
                        current_sexpr: raw_lines.get(line_num.saturating_sub(1)).unwrap_or(&")").trim().to_string(),
                        suggested_sexpr_fix: ";; Remove unmatched ')' token".to_string(),
                        x_mm: None,
                        y_mm: None,
                    });
                    depth = 0;
                }
            }
        }
        prev_char = ch;
    }

    if depth > 0 {
        items.push(RustSExprLintItem {
            rule_id: "LINT_001_PAREN_BALANCE".to_string(),
            severity: "error".to_string(),
            stage_id: "STAGE_01".to_string(),
            line: last_open_line,
            title: format!("Unclosed S-Expression ({} missing ')')", depth),
            message: format!("Raw edit left {} unclosed '(' starting near line {}.", depth, last_open_line),
            current_sexpr: raw_lines.get(last_open_line.saturating_sub(1)).unwrap_or(&"(").trim().to_string(),
            suggested_sexpr_fix: ")".repeat(depth as usize),
            x_mm: None,
            y_mm: None,
        });
    }

    // 2. LINT_002: Root Header Check
    if !raw_source.trim_start().starts_with("(kicad_pcb") {
        items.push(RustSExprLintItem {
            rule_id: "LINT_002_ROOT_HEADER".to_string(),
            severity: "error".to_string(),
            stage_id: "STAGE_01".to_string(),
            line: 1,
            title: "Missing (kicad_pcb ...) Root S-Expression Header".to_string(),
            message: "Valid KiCad PCB files must open with (kicad_pcb (version 20240108) ...).".to_string(),
            current_sexpr: raw_lines.first().copied().unwrap_or("").to_string(),
            suggested_sexpr_fix: "(kicad_pcb (version 20240108) (generator \"arc_ide_pcb_orchestrator\")".to_string(),
            x_mm: None,
            y_mm: None,
        });
    }

    // 3. LINT_005 & LINT_013: Raw Line Checks (Float Precision Noise & Unmirrored B.SilkS)
    let mut float_noise_count = 0usize;
    for &(line_no, line) in &lines {
        if float_noise_count < 3 && (line.contains("(at ") || line.contains("(start ") || line.contains("(end ")) {
            for token in line.split(|c: char| c.is_whitespace() || c == '(' || c == ')') {
                if let Some(dot_pos) = token.find('.') {
                    let decimals = token.len() - dot_pos - 1;
                    if decimals >= 6 && token.parse::<f64>().is_ok() {
                        float_noise_count += 1;
                        items.push(RustSExprLintItem {
                            rule_id: "LINT_005_FLOAT_NOISE".to_string(),
                            severity: "suggestion".to_string(),
                            stage_id: "STAGE_01".to_string(),
                            line: line_no,
                            title: "IEEE-754 Floating-Point Precision Artifact".to_string(),
                            message: format!("Coordinate '{}' has {} decimal places; round to 0.001mm.", token, decimals),
                            current_sexpr: line.trim().to_string(),
                            suggested_sexpr_fix: ";; Round coordinates to 3 decimal places (0.001 mm)".to_string(),
                            x_mm: None,
                            y_mm: None,
                        });
                        break;
                    }
                }
            }
        }
        if (line.contains("\"B.SilkS\"") || line.contains("\"B.Silkscreen\"")) && line.contains("property \"Reference\"") && !line.contains("mirror") {
            items.push(RustSExprLintItem {
                rule_id: "LINT_013_UNMIRRORED_BSILK".to_string(),
                severity: "warning".to_string(),
                stage_id: "STAGE_07".to_string(),
                line: line_no,
                title: "Bottom Silkscreen Reference Missing (justify mirror)".to_string(),
                message: "Text on B.SilkS must include (justify mirror) so bottom legend reads properly.".to_string(),
                current_sexpr: line.trim().to_string(),
                suggested_sexpr_fix: "(effects (font (size 1 1) (thickness 0.16)) (justify mirror))".to_string(),
                x_mm: None,
                y_mm: None,
            });
        }
    }

    // 4. LINT_007: Edge.Cuts Watertight Manifold Check
    let edge_report = BoardGeometryEngine::audit_board_outline(model);
    if !edge_report.is_closed_watertight {
        items.push(RustSExprLintItem {
            rule_id: "LINT_007_WATER_TIGHT_EDGE".to_string(),
            severity: "error".to_string(),
            stage_id: "STAGE_03".to_string(),
            line: find_line_containing(&lines, "Edge.Cuts"),
            title: "Unclosed or Missing Edge.Cuts Board Perimeter".to_string(),
            message: format!(
                "Edge.Cuts has {} open endpoints and {} self-intersections.",
                edge_report.open_gap_endpoints.len(),
                edge_report.self_intersection_points.len()
            ),
            current_sexpr: "(layer \"Edge.Cuts\")".to_string(),
            suggested_sexpr_fix: "(gr_rect (start 0 0) (end 50 40) (layer \"Edge.Cuts\") (width 0.1))".to_string(),
            x_mm: None,
            y_mm: None,
        });
    }

    // 5. LINT_003, LINT_008, LINT_014: Footprint Duplicate RefDes, Python Layer-Flip, & Side Segregation
    let mut seen_refs: HashMap<String, usize> = HashMap::new();
    let declared_nets: HashSet<u32> = model.nets.keys().copied().chain(std::iter::once(0)).collect();
    let mut world_pads: Vec<(u32, String, Point2D, f64, f64, f64, String, String, bool)> = Vec::new();

    for fp in &model.footprints {
        let fp_line_lazy = || find_line_containing(&lines, &format!("\"{}\"", fp.reference));
        let is_graphic_ref = fp.pads.is_empty()
            || is_non_colliding_mechanical(fp)
            || fp.reference.eq_ignore_ascii_case("svg2mod")
            || fp.reference.starts_with("G*");
        if !is_graphic_ref && !fp.reference.is_empty() && fp.reference != "REF**" && !fp.reference.ends_with('*') {
            let count = seen_refs.entry(fp.reference.clone()).or_insert(0);
            *count += 1;
            if *count == 2 {
                items.push(RustSExprLintItem {
                    rule_id: "LINT_003_DUPLICATE_REFDES".to_string(),
                    severity: "error".to_string(),
                    stage_id: "STAGE_01".to_string(),
                    line: fp_line_lazy(),
                    title: format!("Duplicate Reference Designator \"{}\"", fp.reference),
                    message: format!("Footprint {} is instantiated multiple times.", fp.reference),
                    current_sexpr: format!("(property \"Reference\" \"{}\")", fp.reference),
                    suggested_sexpr_fix: format!("(property \"Reference\" \"{}_ALT\")", fp.reference),
                    x_mm: Some(fp.x),
                    y_mm: Some(fp.y),
                });
            }
        }

        if fp.layer == "B.Cu" && fp.pads.len() >= 16 && fp.reference.starts_with('U') {
            items.push(RustSExprLintItem {
                rule_id: "LINT_014_DOUBLE_SIDED_ACTIVE_IC".to_string(),
                severity: "suggestion".to_string(),
                stage_id: "STAGE_04".to_string(),
                line: fp_line_lazy(),
                title: format!("High-Pin-Count IC {} Placed on Bottom Side (B.Cu)", fp.reference),
                message: "35-Board Corpus Prior: Keep primary active ICs on F.Cu and segregate decoupling passives to B.Cu.".to_string(),
                current_sexpr: format!("(footprint \"{}\" (layer \"B.Cu\"))", fp.library_link),
                suggested_sexpr_fix: format!("(footprint \"{}\" (layer \"F.Cu\"))", fp.library_link),
                x_mm: Some(fp.x),
                y_mm: Some(fp.y),
            });
        }

        for pad in &fp.pads {
            let wp = fp.world_pad_center(pad);
            let is_tht = pad.pad_type == "thru_hole" || pad.pad_type == "np_thru_hole";
            world_pads.push((
                pad.net_id,
                format!("{}.{}", fp.reference, pad.number),
                wp,
                pad.width,
                pad.height,
                pad.rotation,
                pad.shape.clone(),
                fp.layer.clone(),
                is_tht,
            ));

            if pad.pad_type == "smd"
                && fp.layer == "B.Cu"
                && pad.layers.iter().any(|l| l == "F.Cu")
                && !pad.layers.iter().any(|l| l == "B.Cu")
            {
                items.push(RustSExprLintItem {
                    rule_id: "LINT_008_PAD_SIDE_MISMATCH".to_string(),
                    severity: "error".to_string(),
                    stage_id: "STAGE_01".to_string(),
                    line: fp_line_lazy(),
                    title: format!("Python Layer-Flip Bug on {}.{}", fp.reference, pad.number),
                    message: format!("Footprint {} is on B.Cu but SMD pad {} still references F.Cu.", fp.reference, pad.number),
                    current_sexpr: format!("(pad \"{}\" smd {} (layers \"F.Cu\" \"F.Mask\"))", pad.number, pad.shape),
                    suggested_sexpr_fix: format!("(pad \"{}\" smd {} (layers \"B.Cu\" \"B.Paste\" \"B.Mask\"))", pad.number, pad.shape),
                    x_mm: Some(wp.x),
                    y_mm: Some(wp.y),
                });
                break;
            }
        }
    }

    // 6. LINT_011: O(N) Spatial Hash Grid + 2D OBB SAT Courtyard Overlap Check
    let (candidate_pairs, _) = crate::pcb::spatial_index::SpatialHashGrid2D::build_for_footprints(&model.footprints, 0.15);
    for (i, j) in candidate_pairs {
        let a = &model.footprints[i];
        let b = &model.footprints[j];
        let shares_space = a.layer == b.layer
            || crate::pcb::placement_rules::has_tht_pad(a)
            || crate::pcb::placement_rules::has_tht_pad(b);
        if !shares_space || is_non_colliding_mechanical(a) || is_non_colliding_mechanical(b) {
            continue;
        }
        if let Some((penetration, mtv)) = check_obb_sat_overlap(a, b) {
            if penetration > 0.05 {
                let fix_x = b.x + mtv.x * (penetration + 0.25);
                let fix_y = b.y + mtv.y * (penetration + 0.25);
                items.push(RustSExprLintItem {
                    rule_id: "LINT_011_COURTYARD_OBB_SAT".to_string(),
                    severity: "error".to_string(),
                    stage_id: "STAGE_04".to_string(),
                    line: find_line_containing(&lines, &format!("\"{}\"", b.reference)),
                    title: format!("Courtyard OBB SAT Overlap: {} vs {} ({:.2}mm)", a.reference, b.reference, penetration),
                    message: format!("Same-side ({}) courtyards of {} and {} intersect by {:.2}mm.", a.layer, a.reference, b.reference, penetration),
                    current_sexpr: format!("(at {:.3} {:.3} {:.1})", b.x, b.y, b.rotation),
                    suggested_sexpr_fix: format!("(at {:.3} {:.3} {:.1})", fix_x, fix_y, b.rotation),
                    x_mm: Some((a.x + b.x) * 0.5),
                    y_mm: Some((a.y + b.y) * 0.5),
                });
            }
        }
    }

    // 7. LINT_004, LINT_006, LINT_009, LINT_010: Segment Checks + Endpoint Snapping
    let mut seg_vertex_degree: std::collections::HashMap<(u32, String, i64, i64), usize> = std::collections::HashMap::new();
    for seg in &model.segments {
        for pt in [seg.start, seg.end] {
            let key = (seg.net_id, seg.layer.clone(), (pt.x * 100.0).round() as i64, (pt.y * 100.0).round() as i64);
            *seg_vertex_degree.entry(key).or_insert(0) += 1;
        }
    }
    let is_td_mask = crate::pcb::chamfer::precompute_teardrop_mask(model);
    let mut unsnapped_count = 0usize;
    for (seg_idx, seg) in model.segments.iter().enumerate() {
        let len = seg.start.dist(seg.end);
        let seg_line_lazy = || find_line_containing(&lines, &format!("(start {:.3}", seg.start.x));
        if len < 0.005 {
            items.push(RustSExprLintItem {
                rule_id: "LINT_006_ZERO_LEN_SEGMENT".to_string(),
                severity: "warning".to_string(),
                stage_id: "STAGE_05".to_string(),
                line: seg_line_lazy(),
                title: format!("Degenerate Zero-Length Segment ({:.4}mm)", len),
                message: format!("Segment {} has start == end at ({:.2}, {:.2}).", seg.uuid, seg.start.x, seg.start.y),
                current_sexpr: format!("(segment (start {:.3} {:.3}) (end {:.3} {:.3}))", seg.start.x, seg.start.y, seg.end.x, seg.end.y),
                suggested_sexpr_fix: ";; Remove degenerate (segment ...)".to_string(),
                x_mm: Some(seg.start.x),
                y_mm: Some(seg.start.y),
            });
        }
        if seg.width < 0.12 {
            items.push(RustSExprLintItem {
                rule_id: "LINT_009_SUB_FAB_GEOMETRY".to_string(),
                severity: "error".to_string(),
                stage_id: "STAGE_05".to_string(),
                line: seg_line_lazy(),
                title: format!("Sub-Fab Track Width ({:.3}mm < 0.127mm)", seg.width),
                message: format!("Segment {} violates minimum trace width.", seg.uuid),
                current_sexpr: format!("(width {:.3})", seg.width),
                suggested_sexpr_fix: "(width 0.150)".to_string(),
                x_mm: Some(seg.start.x),
                y_mm: Some(seg.start.y),
            });
        }
        if !declared_nets.contains(&seg.net_id) {
            items.push(RustSExprLintItem {
                rule_id: "LINT_004_ORPHAN_NET_ID".to_string(),
                severity: "error".to_string(),
                stage_id: "STAGE_01".to_string(),
                line: seg_line_lazy(),
                title: format!("Orphan Net ID (net {})", seg.net_id),
                message: format!("Segment {} references undeclared net ID {}.", seg.uuid, seg.net_id),
                current_sexpr: format!("(net {})", seg.net_id),
                suggested_sexpr_fix: format!("(net {} \"NET_{}\")", seg.net_id, seg.net_id),
                x_mm: Some(seg.start.x),
                y_mm: Some(seg.start.y),
            });
        }
        let start_key = (seg.net_id, seg.layer.clone(), (seg.start.x * 100.0).round() as i64, (seg.start.y * 100.0).round() as i64);
        let is_elbow = seg_vertex_degree.get(&start_key).copied().unwrap_or(1) >= 2;
        let is_td = is_td_mask.get(seg_idx).copied().unwrap_or(false);
        if unsnapped_count < 3 && !is_elbow && !is_td {
            for (p_net, p_label, p_pt, pw, ph, prot, pshape, p_layer, p_is_tht) in &world_pads {
                if *p_net == seg.net_id && (*p_is_tht || *p_layer == seg.layer) {
                    let edge_d = crate::pcb::geometry::point_to_pad_distance(
                        seg.start, *p_pt, *pw, *ph, *prot, pshape,
                    );
                    if edge_d <= 0.01 {
                        // Endpoint is already cleanly inside pad copper (valid off-center entry / teardrop anchor).
                        continue;
                    }
                    let d = seg.start.dist(*p_pt);
                    if d > 0.01 && d < 0.25 {
                        unsnapped_count += 1;
                        items.push(RustSExprLintItem {
                            rule_id: "LINT_010_UNSNAPPED_TRACK".to_string(),
                            severity: "warning".to_string(),
                            stage_id: "STAGE_05".to_string(),
                            line: seg_line_lazy(),
                            title: format!("Track Endpoint {:.3}mm Off Pad Center {}", d, p_label),
                            message: format!("Segment start ({:.3}, {:.3}) misses pad {} center ({:.3}, {:.3}).", seg.start.x, seg.start.y, p_label, p_pt.x, p_pt.y),
                            current_sexpr: format!("(start {:.3} {:.3})", seg.start.x, seg.start.y),
                            suggested_sexpr_fix: format!("(start {:.3} {:.3})", p_pt.x, p_pt.y),
                            x_mm: Some(p_pt.x),
                            y_mm: Some(p_pt.y),
                        });
                        break;
                    }
                }
            }
        }
    }

    // 7b. LINT_004 & LINT_009 on Vias: Annular Ring & Orphan Net ID Check
    for via in &model.vias {
        let via_line_lazy = || find_line_containing(&lines, &format!("(via (at {:.2}", via.pos.x));
        let annular_ring = (via.size - via.drill) * 0.5;
        if via.drill <= 0.12 || via.size <= via.drill || annular_ring < 0.12 {
            items.push(RustSExprLintItem {
                rule_id: "LINT_009_VIA_ANNULAR_RING".to_string(),
                severity: if via.drill <= 0.12 || via.size <= via.drill || annular_ring < 0.075 { "error" } else { "warning" }.to_string(),
                stage_id: "STAGE_05".to_string(),
                line: via_line_lazy(),
                title: format!("Sub-Manufacturable Via Annular Ring ({:.3}mm < 0.125mm)", annular_ring),
                message: format!(
                    "Via {} at ({:.2}, {:.2}) has size={:.3}mm and drill={:.3}mm (annular ring {:.3}mm).",
                    via.uuid, via.pos.x, via.pos.y, via.size, via.drill, annular_ring
                ),
                current_sexpr: format!("(via (at {:.3} {:.3}) (size {:.3}) (drill {:.3}))", via.pos.x, via.pos.y, via.size, via.drill),
                suggested_sexpr_fix: format!(
                    "(via (at {:.3} {:.3}) (size {:.3}) (drill {:.3}))",
                    via.pos.x,
                    via.pos.y,
                    (via.drill + 0.30).max(0.60),
                    via.drill.max(0.30)
                ),
                x_mm: Some(via.pos.x),
                y_mm: Some(via.pos.y),
            });
        }
        if !declared_nets.contains(&via.net_id) {
            items.push(RustSExprLintItem {
                rule_id: "LINT_004_ORPHAN_NET_ID".to_string(),
                severity: "error".to_string(),
                stage_id: "STAGE_01".to_string(),
                line: via_line_lazy(),
                title: format!("Orphan Net ID in Via (net {})", via.net_id),
                message: format!("Via {} references undeclared net ID {}.", via.uuid, via.net_id),
                current_sexpr: format!("(net {})", via.net_id),
                suggested_sexpr_fix: format!("(net {} \"NET_{}\")", via.net_id, via.net_id),
                x_mm: Some(via.pos.x),
                y_mm: Some(via.pos.y),
            });
        }
    }

    // 7c. LINT_006_COPPER_CLEARANCE: Exact Cross-Net Copper & Keepout Rule-Area Audit
    if include_copper_clearance {
        crate::pcb::sexpr_linter_copper::lint_copper_clearances_and_keepouts(model, &mut items);
    }

    // 8. LINT_012: Silkscreen Reference Overlapping Exposed Copper Pad on Same Side
    for txt in &model.silk_texts {
        if txt.hidden || !txt.layer.contains("SilkS") {
            continue;
        }
        let is_bot_silk = txt.layer == "B.SilkS";
        let approx_w = (txt.text.len() as f64 * txt.width * 0.65).max(0.8);
        let is_vert = ((txt.rotation.rem_euclid(180.0)) - 90.0).abs() < 45.0;
        let (bw, bh) = if is_vert { (txt.height, approx_w) } else { (approx_w, txt.height) };
        let txt_box = BoundingBox2D {
            min_x: txt.x - bw * 0.5,
            max_x: txt.x + bw * 0.5,
            min_y: txt.y - bh * 0.5,
            max_y: txt.y + bh * 0.5,
        };
        for (_, p_label, p_pt, raw_pw, raw_ph, prot, _, fp_layer, is_tht) in &world_pads {
            if !*is_tht && ((is_bot_silk && fp_layer != "B.Cu") || (!is_bot_silk && fp_layer != "F.Cu")) {
                continue;
            }
            let rad = (-*prot).to_radians();
            let pw = raw_pw * rad.cos().abs() + raw_ph * rad.sin().abs();
            let ph = raw_pw * rad.sin().abs() + raw_ph * rad.cos().abs();
            let pad_box = BoundingBox2D {
                min_x: p_pt.x - pw * 0.5 - 0.1,
                max_x: p_pt.x + pw * 0.5 + 0.1,
                min_y: p_pt.y - ph * 0.5 - 0.1,
                max_y: p_pt.y + ph * 0.5 + 0.1,
            };
            let (_, _, area) = txt_box.overlap_area(&pad_box);
            if area > 0.01 {
                items.push(RustSExprLintItem {
                    rule_id: "LINT_012_SILK_OVER_PAD".to_string(),
                    severity: "error".to_string(),
                    stage_id: "STAGE_07".to_string(),
                    line: find_line_containing(&lines, &format!("\"{}\"", txt.text)),
                    title: format!("Silkscreen \"{}\" Overlaps Exposed Pad {}", txt.text, p_label),
                    message: format!("Silkscreen text \"{}\" on {} overlaps solder mask opening of {}.", txt.text, txt.layer, p_label),
                    current_sexpr: format!("(property \"Reference\" \"{}\" (at {:.2} {:.2} 0))", txt.text, txt.x, txt.y),
                    suggested_sexpr_fix: format!("(property \"Reference\" \"{}\" (at {:.2} {:.2} 0))", txt.text, txt.x, txt.y - 1.35),
                    x_mm: Some(txt.x),
                    y_mm: Some(txt.y),
                });
                break;
            }
        }
    }

    crate::pcb::silkscreen_engine::lint_silkscreen_production_rules(&model, &mut items);
    let error_count = items.iter().filter(|i| i.severity == "error").count();
    let warning_count = items.iter().filter(|i| i.severity == "warning").count();
    let suggestion_count = items.iter().filter(|i| i.severity == "suggestion").count();
    let score = (100 - (error_count as i32 * 15) - (warning_count as i32 * 4) - (suggestion_count as i32)).max(0);

    RustSExprLintReport {
        valid_syntax: depth == 0,
        total_lines: raw_lines.len(),
        error_count,
        warning_count,
        suggestion_count,
        score_out_of_100: score,
        items,
    }
}

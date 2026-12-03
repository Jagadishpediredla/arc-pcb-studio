//! 2D/3D Spatial Occupancy Visualization, Neighbor Clearance Matrix & Shrink Compaction Engine.
//!
//! Gives AI agents true 2D top/bottom spatial perception (ASCII maps, free rectangular pockets,
//! edge-to-edge component gaps, 3D stackup Z-envelope, and dead-space Edge.Cuts shrinking)
//! completely natively in Rust with zero desktop KiCad dependency.

use crate::pcb::geometry::BoardGeometryEngine;
use crate::pcb::model::{PcbBoard, PcbSemanticModel};
use crate::pcb::placement_rules::{courtyard_box, has_tht_pad, round3};
use crate::pcb::sexpr::{parse_sexpr, SExprNode};
use crate::pcb::silkscreen_engine::audit_3d_mechanical_clearance;
use serde_json::{json, Value};
use std::fs;
use std::io::Write;
use std::path::Path;

fn rasterize_side_ascii(
    model: &PcbSemanticModel,
    layer: &str,
    min_x: f64,
    min_y: f64,
    cols: usize,
    rows: usize,
    step: f64,
) -> (Vec<String>, Vec<Value>) {
    let mut grid = vec![vec!['.'; cols]; rows];

    // Keepout zones first
    for z in model.zones.iter().filter(|z| z.is_keepout && z.outline_pts.len() >= 3) {
        let (mut kx0, mut ky0, mut kx1, mut ky1) =
            (f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY);
        for p in &z.outline_pts {
            kx0 = kx0.min(p.x);
            ky0 = ky0.min(p.y);
            kx1 = kx1.max(p.x);
            ky1 = ky1.max(p.y);
        }
        let c0 = ((kx0 - min_x) / step).floor().max(0.0) as usize;
        let c1 = (((kx1 - min_x) / step).floor() as usize).min(cols.saturating_sub(1));
        let r0 = ((ky0 - min_y) / step).floor().max(0.0) as usize;
        let r1 = (((ky1 - min_y) / step).floor() as usize).min(rows.saturating_sub(1));
        for row in grid.iter_mut().take(r1 + 1).skip(r0) {
            for cell in row.iter_mut().take(c1 + 1).skip(c0) {
                *cell = 'K';
            }
        }
    }

    // Track copper
    for s in model.segments.iter().filter(|s| s.layer == layer) {
        let steps = ((s.start.dist(s.end) / (step * 0.5)).ceil() as usize).max(2);
        for k in 0..=steps {
            let t = k as f64 / steps as f64;
            let px = s.start.x + (s.end.x - s.start.x) * t;
            let py = s.start.y + (s.end.y - s.start.y) * t;
            let c = (((px - min_x) / step).floor() as isize).clamp(0, cols as isize - 1) as usize;
            let r = (((py - min_y) / step).floor() as isize).clamp(0, rows as isize - 1) as usize;
            if grid[r][c] == '.' {
                grid[r][c] = '*';
            }
        }
    }

    // Footprints (THT parts project across BOTH F.Cu & B.Cu!)
    for fp in &model.footprints {
        let tht = has_tht_pad(fp);
        if !tht && fp.layer != layer {
            continue;
        }
        let cb = courtyard_box(fp.x, fp.y, fp.rotation, fp);
        let ch = if tht {
            'T'
        } else {
            let ru = fp.reference.to_ascii_uppercase();
            if ru.starts_with('U') {
                'U'
            } else if ru.starts_with('J') || ru.starts_with('P') {
                'J'
            } else {
                'R'
            }
        };
        let c0 = ((cb.min_x - min_x) / step).floor().max(0.0) as usize;
        let c1 = (((cb.max_x - min_x) / step).floor() as usize).min(cols.saturating_sub(1));
        let r0 = ((cb.min_y - min_y) / step).floor().max(0.0) as usize;
        let r1 = (((cb.max_y - min_y) / step).floor() as usize).min(rows.saturating_sub(1));
        for row in grid.iter_mut().take(r1 + 1).skip(r0) {
            for cell in row.iter_mut().take(c1 + 1).skip(c0) {
                if matches!(*cell, 'U' | 'J' | 'R' | 'T') && *cell != ch {
                    *cell = '!';
                } else {
                    *cell = ch;
                }
            }
        }
    }

    // Silkscreen text presence marker 'S' in open cells
    for st in model.silk_texts.iter().filter(|t| {
        (layer == "F.Cu" && t.layer == "F.SilkS") || (layer == "B.Cu" && t.layer == "B.SilkS")
    }) {
        let c = (((st.x - min_x) / step).floor() as isize).clamp(0, cols as isize - 1) as usize;
        let r = (((st.y - min_y) / step).floor() as isize).clamp(0, rows as isize - 1) as usize;
        if grid[r][c] == '.' {
            grid[r][c] = 'S';
        }
    }

    // Detect largest maximal free rectangular pockets via histogram-stack sweep
    let mut heights = vec![0usize; cols];
    let mut pockets: Vec<(f64, [f64; 4])> = Vec::new();
    for r in 0..rows {
        for c in 0..cols {
            heights[c] = if grid[r][c] == '.' { heights[c] + 1 } else { 0 };
        }
        for c0 in 0..cols {
            if heights[c0] == 0 {
                continue;
            }
            let mut min_h = heights[c0];
            for c1 in c0..cols {
                if heights[c1] == 0 {
                    break;
                }
                min_h = min_h.min(heights[c1]);
                let area_cells = (c1 - c0 + 1) * min_h;
                if area_cells >= 4 {
                    let area_mm2 = (area_cells as f64) * step * step;
                    let r0 = r + 1 - min_h;
                    pockets.push((
                        area_mm2,
                        [
                            round3(min_x + c0 as f64 * step),
                            round3(min_y + r0 as f64 * step),
                            round3(min_x + (c1 + 1) as f64 * step),
                            round3(min_y + (r + 1) as f64 * step),
                        ],
                    ));
                }
            }
        }
    }
    pockets.sort_by(|a, b| b.0.total_cmp(&a.0));
    let mut picked: Vec<Value> = Vec::new();
    let mut seen_boxes: Vec<[f64; 4]> = Vec::new();
    for (area, bb) in pockets {
        let dup = seen_boxes
            .iter()
            .any(|o| bb[0] < o[2] && bb[2] > o[0] && bb[1] < o[3] && bb[3] > o[1]);
        if dup {
            continue;
        }
        seen_boxes.push(bb);
        picked.push(json!({ "bounds_mm": bb, "area_mm2": round3(area) }));
        if picked.len() >= 5 {
            break;
        }
    }

    let lines = grid
        .into_iter()
        .map(|row| row.into_iter().collect::<String>())
        .collect();
    (lines, picked)
}

/// Computes compact Top & Bottom 2D spatial occupancy maps, free pockets, tightest neighbor
/// edge-to-edge clearances, and 3D stackup Z-envelope telemetry.
pub fn inspect_spatial_map(board: &PcbBoard, step_mm: f64, radius_mm: f64) -> Value {
    let geom = BoardGeometryEngine::audit_board_outline(board);
    let bb = geom.bounding_box;
    let w = bb.width().max(4.0);
    let h = bb.height().max(4.0);
    let step = step_mm.clamp(0.5, 5.0);
    let cols = ((w / step).ceil() as usize).clamp(4, 64);
    let rows = ((h / step).ceil() as usize).clamp(4, 48);

    let (top_ascii, top_pockets) = rasterize_side_ascii(board, "F.Cu", bb.min_x, bb.min_y, cols, rows, step);
    let (bot_ascii, bot_pockets) = rasterize_side_ascii(board, "B.Cu", bb.min_x, bb.min_y, cols, rows, step);

    // Pairwise tightest edge-to-edge gaps on matching mechanical side
    let mut boxes = Vec::with_capacity(board.footprints.len());
    for fp in &board.footprints {
        boxes.push((
            fp.reference.as_str(),
            fp.layer.as_str(),
            has_tht_pad(fp),
            courtyard_box(fp.x, fp.y, fp.rotation, fp),
        ));
    }
    let mut gaps: Vec<(f64, Value)> = Vec::new();
    for i in 0..boxes.len() {
        for j in (i + 1)..boxes.len() {
            if boxes[i].1 != boxes[j].1 && !boxes[i].2 && !boxes[j].2 {
                continue;
            }
            let a = &boxes[i].3;
            let b = &boxes[j].3;
            let dx = (a.min_x - b.max_x).max(b.min_x - a.max_x).max(0.0);
            let dy = (a.min_y - b.max_y).max(b.min_y - a.max_y).max(0.0);
            let gap = dx.hypot(dy);
            if gap <= radius_mm {
                gaps.push((
                    gap,
                    json!({
                        "ref_a": boxes[i].0,
                        "ref_b": boxes[j].0,
                        "gap_mm": round3(gap),
                        "dx_mm": round3(dx),
                        "dy_mm": round3(dy),
                        "overlaps": dx == 0.0 && dy == 0.0,
                    }),
                ));
            }
        }
    }
    gaps.sort_by(|a, b| a.0.total_cmp(&b.0));

    let mech3d = audit_3d_mechanical_clearance(board, None);
    let top_crtyd: f64 = boxes
        .iter()
        .filter(|b| b.1 != "B.Cu")
        .map(|b| b.3.width() * b.3.height())
        .sum();
    let bot_crtyd: f64 = boxes
        .iter()
        .filter(|b| b.1 == "B.Cu")
        .map(|b| b.3.width() * b.3.height())
        .sum();
    let area = (w * h).max(1.0);

    json!({
        "board_bounds_mm": [round3(bb.min_x), round3(bb.min_y), round3(bb.max_x), round3(bb.max_y)],
        "board_size_mm": [round3(w), round3(h)],
        "grid_step_mm": step,
        "legend": ".=free U=IC J=Connector R=Discrete T=THT(both) *=Track K=Keepout S=Silk !=Collision",
        "top_utilization_pct": round3((top_crtyd / area) * 100.0),
        "bottom_utilization_pct": round3((bot_crtyd / area) * 100.0),
        "top_ascii": top_ascii,
        "bottom_ascii": bot_ascii,
        "free_pockets_top": top_pockets,
        "free_pockets_bottom": bot_pockets,
        "tightest_neighbor_gaps": gaps.into_iter().take(20).map(|(_, v)| v).collect::<Vec<_>>(),
        "mechanical_3d": mech3d,
    })
}

fn update_rect_edge_cuts(ast: &mut SExprNode, x0: f64, y0: f64, x1: f64, y1: f64) -> bool {
    let Some(children) = ast.children_mut() else {
        return false;
    };
    let mut updated = false;
    for ch in children.iter_mut() {
        if ch.tag_name() != Some("gr_rect") {
            continue;
        }
        let is_edge = ch
            .find_child("layer")
            .and_then(|l| l.children().get(1))
            .and_then(|s| s.as_str())
            .is_some_and(|l| l == "Edge.Cuts");
        if !is_edge {
            continue;
        }
        if let Some(sub_items) = ch.children_mut() {
            for sub in sub_items.iter_mut() {
                if sub.tag_name() == Some("start") {
                    *sub = SExprNode::List(vec![
                        SExprNode::Atom("start".into()),
                        SExprNode::Atom(format!("{x0:.3}")),
                        SExprNode::Atom(format!("{y0:.3}")),
                    ]);
                    updated = true;
                } else if sub.tag_name() == Some("end") {
                    *sub = SExprNode::List(vec![
                        SExprNode::Atom("end".into()),
                        SExprNode::Atom(format!("{x1:.3}")),
                        SExprNode::Atom(format!("{y1:.3}")),
                    ]);
                }
            }
        }
    }
    updated
}

/// Tightens dead board perimeter space around existing placed courtyards (`Edge.Cuts`)
/// when `gr_rect` is used, reducing manufactured PCB area cleanly with safety margin.
pub fn shrink_board_outline(pcb_path: &Path, margin_mm: f64, apply: bool) -> Result<Value, String> {
    let raw = fs::read_to_string(pcb_path).map_err(|e| format!("Failed reading PCB: {e}"))?;
    let mut ast = parse_sexpr(&raw).map_err(|e| e.to_string())?;
    let model = PcbSemanticModel::from_ast(&ast)?;
    let geom = BoardGeometryEngine::audit_board_outline(&model);
    let old_bb = geom.bounding_box;
    if model.footprints.is_empty() {
        return Err("Cannot shrink outline: board has 0 footprints.".to_string());
    }

    let safe_margin = margin_mm.clamp(1.0, 5.0);
    let mut min_x = f64::INFINITY;
    let mut min_y = f64::INFINITY;
    let mut max_x = f64::NEG_INFINITY;
    let mut max_y = f64::NEG_INFINITY;
    for fp in &model.footprints {
        let cb = courtyard_box(fp.x, fp.y, fp.rotation, fp);
        min_x = min_x.min(cb.min_x);
        min_y = min_y.min(cb.min_y);
        max_x = max_x.max(cb.max_x);
        max_y = max_y.max(cb.max_y);
    }

    let nx0 = round3((min_x - safe_margin).floor() * 1.0);
    let ny0 = round3((min_y - safe_margin).floor() * 1.0);
    let nx1 = round3((max_x + safe_margin).ceil() * 1.0);
    let ny1 = round3((max_y + safe_margin).ceil() * 1.0);

    let old_area = (old_bb.width() * old_bb.height()).max(1.0);
    let new_area = ((nx1 - nx0) * (ny1 - ny0)).max(1.0);
    let savings_pct = round3(((old_area - new_area) / old_area) * 100.0);

    let mut applied = false;
    if apply && update_rect_edge_cuts(&mut ast, nx0, ny0, nx1, ny1) {
        let serialized = ast.serialize_pretty(0);
        let parent = pcb_path.parent().unwrap_or_else(|| Path::new("."));
        let mut tmp = tempfile::NamedTempFile::new_in(parent).map_err(|e| e.to_string())?;
        tmp.write_all(serialized.as_bytes()).map_err(|e| e.to_string())?;
        tmp.as_file().sync_all().map_err(|e| e.to_string())?;
        tmp.persist(pcb_path).map_err(|e| e.to_string())?;
        applied = true;
    }

    Ok(json!({
        "applied": applied,
        "old_size_mm": [round3(old_bb.width()), round3(old_bb.height())],
        "new_size_mm": [round3(nx1 - nx0), round3(ny1 - ny0)],
        "old_bounds_mm": [round3(old_bb.min_x), round3(old_bb.min_y), round3(old_bb.max_x), round3(old_bb.max_y)],
        "new_bounds_mm": [nx0, ny0, nx1, ny1],
        "area_reduction_pct": savings_pct,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn spatial_map_finds_free_pockets_and_edge_gaps() {
        let pcb = r#"(kicad_pcb (version 20240108)
          (general (thickness 1.6)) (layers (0 "F.Cu" signal) (31 "B.Cu" signal))
          (gr_rect (start 0 0) (end 40 30) (layer "Edge.Cuts"))
          (net 0 "") (net 1 "SIG")
          (footprint "R" (layer "F.Cu") (at 6 6 0)
            (property "Reference" "R1") (property "Value" "10k")
            (pad "1" smd rect (at -1 0) (size 1 1) (layers "F.Cu") (net 1 "SIG"))
            (pad "2" smd rect (at 1 0) (size 1 1) (layers "F.Cu"))
          )
          (footprint "R" (layer "F.Cu") (at 12 6 0)
            (property "Reference" "R2") (property "Value" "10k")
            (pad "1" smd rect (at -1 0) (size 1 1) (layers "F.Cu") (net 1 "SIG"))
            (pad "2" smd rect (at 1 0) (size 1 1) (layers "F.Cu"))
          )
        )"#;
        let board = PcbBoard::from_ast(&parse_sexpr(pcb).unwrap()).unwrap();
        let report = inspect_spatial_map(&board, 2.0, 8.0);
        assert!(!report["free_pockets_top"].as_array().unwrap().is_empty());
        let gaps = report["tightest_neighbor_gaps"].as_array().unwrap();
        assert_eq!(gaps.len(), 1);
        assert!(gaps[0]["gap_mm"].as_f64().unwrap() > 1.0);
    }
}

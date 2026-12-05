//! Stage 2D: Size-Bucketed Grid Alignment, Equal-Pitch Spacing & Rigid-Bank Space Compactor.
//!
//! Groups same-type / same-length SMD passives (0402/0603/0805/1206 caps & resistors, SOD diodes,
//! ferrite beads, LEDs) by physical package dimensions, aligns them with true aspect-ratio orientation
//! and strictly equal edge-to-edge spacing on shared grid datums, and slides aligned banks as rigid
//! units toward connected anchors to reclaim dead whitespace without breaking alignment.

use std::collections::{BTreeMap, HashMap};
use crate::pcb::geometry::BoundingBox2D;
use crate::pcb::model::{FootprintSemantic, PcbSemanticModel, Point2D};
use crate::pcb::placement_legalizer::{is_state_legal, PlacedState};
use crate::pcb::placement_rules::{
    courtyard_box, is_perimeter_component, normalize_cardinal, rotated_courtyard_center, snap,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub(crate) enum PassiveFamily {
    Capacitor,
    Resistor,
    DiodeSod,
    InductorBead,
    Led,
    OtherPassive,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub(crate) struct PassiveSizeKey {
    pub family: PassiveFamily,
    pub long_bucket: i32,
    pub short_bucket: i32,
}

#[derive(Debug, Clone, Default)]
pub(crate) struct GridRegularizationReport {
    pub equal_spacing_banks: usize,
    pub passives_regularized: usize,
    pub rigid_banks_compacted: usize,
}

pub(crate) fn is_alignable_passive(fp: &FootprintSemantic) -> bool {
    if fp.pads.is_empty() || fp.pads.len() > 3 {
        return false;
    }
    let r = fp.reference.to_ascii_uppercase();
    if ["CON", "CN", "JP", "TP", "MH", "FID", "SW"].iter().any(|p| r.starts_with(p))
        || matches!(r.as_bytes().first(), Some(b'J' | b'H' | b'U' | b'Q' | b'Y'))
    {
        return false;
    }
    r.starts_with("FB")
        || r.starts_with("LED")
        || matches!(r.as_bytes().first(), Some(b'C' | b'R' | b'D' | b'L'))
}

pub(crate) fn passive_family(fp: &FootprintSemantic) -> PassiveFamily {
    let r = fp.reference.to_ascii_uppercase();
    if r.starts_with("LED") || fp.library_link.to_ascii_uppercase().contains("LED") {
        PassiveFamily::Led
    } else if r.starts_with("FB") || r.starts_with('L') {
        PassiveFamily::InductorBead
    } else if r.starts_with('D') {
        PassiveFamily::DiodeSod
    } else if r.starts_with('C') {
        PassiveFamily::Capacitor
    } else if r.starts_with('R') {
        PassiveFamily::Resistor
    } else {
        PassiveFamily::OtherPassive
    }
}

/// Quantized `(family, long_bucket, short_bucket)` in 0.45mm bins so same-length packages group cleanly.
pub(crate) fn passive_size_key(fp: &FootprintSemantic) -> PassiveSizeKey {
    let (w, l) = (fp.courtyard_width.max(0.6), fp.courtyard_length.max(0.6));
    PassiveSizeKey {
        family: passive_family(fp),
        long_bucket: (w.max(l) / 0.45).round() as i32,
        short_bucket: (w.min(l) / 0.45).round() as i32,
    }
}

pub(crate) fn dimension_bucket_key(fp: &FootprintSemantic) -> (i32, i32) {
    let (w, l) = (fp.courtyard_width.max(0.6), fp.courtyard_length.max(0.6));
    ((w.max(l) / 0.45).round() as i32, (w.min(l) / 0.45).round() as i32)
}

/// True cardinal base rotation (`0.0` or `90.0`) putting the component's LONG axis vertical
/// (`want_long_vertical = true`, for horizontal rows) or horizontal (`false`, for vertical columns).
pub(crate) fn aspect_aligned_rotation(fp: &FootprintSemantic, want_long_vertical: bool) -> f64 {
    let (mut sx, mut sy) = (fp.courtyard_width, fp.courtyard_length);
    if (sx - sy).abs() < 0.15 && fp.pads.len() >= 2 {
        let (mut x0, mut x1, mut y0, mut y1) = (f64::INFINITY, f64::NEG_INFINITY, f64::INFINITY, f64::NEG_INFINITY);
        for p in &fp.pads {
            x0 = x0.min(p.rel_x); x1 = x1.max(p.rel_x);
            y0 = y0.min(p.rel_y); y1 = y1.max(p.rel_y);
        }
        sx = (x1 - x0).max(sx);
        sy = (y1 - y0).max(sy);
    }
    let nat_horiz = sx >= sy;
    if want_long_vertical {
        if nat_horiz { 90.0 } else { 0.0 }
    } else if nat_horiz {
        0.0
    } else {
        90.0
    }
}

/// World origin `(x, y)` placing the rotated courtyard center exactly on `(cx, cy)`.
pub(crate) fn origin_for_courtyard_center(cx: f64, cy: f64, rot_deg: f64, fp: &FootprintSemantic) -> (f64, f64) {
    let c0 = rotated_courtyard_center(0.0, 0.0, rot_deg, fp);
    (cx - c0.x, cy - c0.y)
}

/// Picks between `base_rot` and `base_rot + 180°` for shortest pad-to-neighbor wirelength.
pub(crate) fn best_polarity_rotation(
    model: &PcbSemanticModel,
    states: &[PlacedState],
    self_si: usize,
    cand_x: f64,
    cand_y: f64,
    base_rot: f64,
) -> f64 {
    let fp = &model.footprints[states[self_si].fp_idx];
    let (rot_a, rot_b) = (normalize_cardinal(base_rot), normalize_cardinal(base_rot + 180.0));
    let mut net_targets: HashMap<u32, Vec<Point2D>> = HashMap::new();
    for p in &fp.pads {
        if p.net_id > 1 { net_targets.entry(p.net_id).or_default(); }
    }
    if net_targets.is_empty() {
        return rot_a;
    }
    for (oi, ost) in states.iter().enumerate() {
        if oi == self_si { continue; }
        let ofp = &model.footprints[ost.fp_idx];
        let (c, s) = (ost.rot.to_radians().cos(), ost.rot.to_radians().sin());
        for op in &ofp.pads {
            if let Some(vec) = net_targets.get_mut(&op.net_id) {
                vec.push(Point2D { x: ost.x + op.rel_x * c - op.rel_y * s, y: ost.y + op.rel_x * s + op.rel_y * c });
            }
        }
    }
    let cost = |r_deg: f64| -> f64 {
        let (c, s) = (r_deg.to_radians().cos(), r_deg.to_radians().sin());
        fp.pads.iter().filter_map(|pp| {
            let targets = net_targets.get(&pp.net_id)?;
            let (px, py) = (cand_x + pp.rel_x * c - pp.rel_y * s, cand_y + pp.rel_x * s + pp.rel_y * c);
            Some(targets.iter().map(|tp| (px - tp.x).hypot(py - tp.y)).sum::<f64>())
        }).sum()
    };
    let r = fp.reference.trim().to_ascii_uppercase();
    let lib = fp.library_link.trim().to_ascii_uppercase();
    let is_pol = r.starts_with('D') || r.starts_with("LED") || r.starts_with("BT") || r.starts_with("CP")
        || lib.contains("DIODE") || lib.contains("LED") || lib.contains("CP_") || lib.contains("POLARIZED");
    let min_gain = if is_pol { 0.05 } else { 1.50 };
    if cost(rot_b) + min_gain < cost(rot_a) { rot_b } else { rot_a }
}

fn state_center(model: &PcbSemanticModel, st: &PlacedState) -> Point2D {
    rotated_courtyard_center(st.x, st.y, st.rot, &model.footprints[st.fp_idx])
}

/// Snaps nearby same-size passives onto shared grid-aligned rows/columns with strictly equal pitch.
#[allow(clippy::too_many_arguments)]
pub(crate) fn regularize_grid_and_equal_spacing(
    model: &PcbSemanticModel,
    states: &mut [PlacedState],
    bbox: &BoundingBox2D,
    margin: f64,
    grid: f64,
    gap: f64,
    keepouts: &[BoundingBox2D],
) -> GridRegularizationReport {
    let mut report = GridRegularizationReport::default();
    let fine_grid = grid.clamp(0.125, 0.25);
    let uniform_gap = gap.max(0.75);
    let mut visited = vec![false; states.len()];

    for pass in 0..2 {
        let mut buckets: BTreeMap<(String, i32, i32, i32), Vec<usize>> = BTreeMap::new();
        for (si, st) in states.iter().enumerate() {
            if visited[si] || st.locked || st.edge_locked || is_perimeter_component(st.cluster) {
                continue;
            }
            let fp = &model.footprints[st.fp_idx];
            if !is_alignable_passive(fp) { continue; }
            let sk = passive_size_key(fp);
            let fam_tag = if pass == 0 { sk.family as i32 } else { 0 };
            buckets.entry((st.layer.clone(), fam_tag, sk.long_bucket, sk.short_bucket)).or_default().push(si);
        }

        for (_key, members) in buckets {
            if members.len() < 2 { continue; }
            let mut used = vec![false; members.len()];
            for start in 0..members.len() {
                if used[start] { continue; }
                let mut cluster = vec![members[start]];
                used[start] = true;
                let mut head = 0;
                while head < cluster.len() {
                    let cur_c = state_center(model, &states[cluster[head]]);
                    head += 1;
                    for (k, &cand_si) in members.iter().enumerate() {
                        if used[k] { continue; }
                        let cc = state_center(model, &states[cand_si]);
                        let (dx, dy) = ((cur_c.x - cc.x).abs(), (cur_c.y - cc.y).abs());
                        if (dy <= 5.5 && dx <= 16.0) || (dx <= 5.5 && dy <= 16.0) {
                            used[k] = true;
                            cluster.push(cand_si);
                        }
                    }
                }
                if cluster.len() < 2 || cluster.len() > 16 { continue; }

                let centers: Vec<Point2D> = cluster.iter().map(|&si| state_center(model, &states[si])).collect();
                let (mut x0, mut x1, mut y0, mut y1, mut sx, mut sy) =
                    (f64::INFINITY, f64::NEG_INFINITY, f64::INFINITY, f64::NEG_INFINITY, 0.0, 0.0);
                for c in &centers {
                    x0 = x0.min(c.x); x1 = x1.max(c.x); y0 = y0.min(c.y); y1 = y1.max(c.y);
                    sx += c.x; sy += c.y;
                }
                let horizontal_row = (x1 - x0) >= (y1 - y0);
                let (mean_x, mean_y) = (sx / cluster.len() as f64, sy / cluster.len() as f64);

                cluster.sort_by(|&a, &b| {
                    let (ca, cb) = (state_center(model, &states[a]), state_center(model, &states[b]));
                    let (va, vb) = if horizontal_row { (ca.x, cb.x) } else { (ca.y, cb.y) };
                    va.partial_cmp(&vb).unwrap_or(std::cmp::Ordering::Equal)
                });

                let mut max_body_along = 0.8_f64;
                let target_rots: Vec<f64> = cluster.iter().map(|&si| {
                    let fp = &model.footprints[states[si].fp_idx];
                    let r = if states[si].rot_locked { states[si].rot } else { aspect_aligned_rotation(fp, horizontal_row) };
                    let b0 = courtyard_box(0.0, 0.0, r, fp);
                    max_body_along = max_body_along.max(if horizontal_row { b0.width() } else { b0.height() });
                    r
                }).collect();

                let pitch = (((max_body_along + uniform_gap).max(1.75) / fine_grid).ceil() * fine_grid).max(fine_grid);
                let total_span = ((cluster.len() - 1) as f64) * pitch;
                let base_datum = snap(if horizontal_row { mean_y } else { mean_x }, grid.min(0.5));
                let along_center = snap(if horizontal_row { mean_x } else { mean_y }, fine_grid);

                let mut applied = false;
                for &off in &[0.0, 0.5, -0.5, 1.0, -1.0, 1.5, -1.5, 2.25, -2.25, 3.0, -3.0] {
                    let datum = snap(base_datum + off, fine_grid);
                    let snap_prev: Vec<(usize, PlacedState)> = cluster.iter().map(|&si| (si, states[si].clone())).collect();
                    // Apply all candidate slots atomically first so cluster members never falsely block each other's old spots
                    for (idx_in_row, &si) in cluster.iter().enumerate() {
                        let fp = &model.footprints[states[si].fp_idx];
                        let along = snap(along_center - total_span * 0.5 + (idx_in_row as f64) * pitch, fine_grid);
                        let (cx_t, cy_t) = if horizontal_row { (along, datum) } else { (datum, along) };
                        let base_r = target_rots[idx_in_row];
                        let (ox0, oy0) = origin_for_courtyard_center(cx_t, cy_t, base_r, fp);
                        let final_r = if states[si].rot_locked {
                            states[si].rot
                        } else {
                            best_polarity_rotation(model, states, si, ox0, oy0, base_r)
                        };
                        let (ox, oy) = origin_for_courtyard_center(cx_t, cy_t, final_r, fp);
                        states[si].x = snap(ox, fine_grid);
                        states[si].y = snap(oy, fine_grid);
                        states[si].rot = final_r;
                        states[si].reason = format!(
                            "Grid-aligned equal-pitch {} ({:.2}mm)",
                            if horizontal_row { "row" } else { "column" },
                            pitch
                        );
                    }
                    let all_ok = cluster.iter().all(|&si| {
                        is_state_legal(model, &states[si], si, states, bbox, margin, gap, keepouts)
                    });
                    if all_ok { applied = true; break; }
                    for (si, prev) in snap_prev { states[si] = prev; }
                }
                if applied {
                    report.equal_spacing_banks += 1;
                    report.passives_regularized += cluster.len();
                    for &si in &cluster { visited[si] = true; }
                }
            }
        }
    }
    // Harmonize orientation of any remaining lone passives to match their nearest aligned passive neighbor
    for si in 0..states.len() {
        if visited[si] || states[si].locked || states[si].rot_locked || states[si].edge_locked || is_perimeter_component(states[si].cluster) {
            continue;
        }
        let fp = &model.footprints[states[si].fp_idx];
        if !is_alignable_passive(fp) { continue; }
        let ci = state_center(model, &states[si]);
        let mut best_neighbor: Option<(f64, bool)> = None;
        for sj in 0..states.len() {
            if sj == si || states[sj].layer != states[si].layer { continue; }
            let fpj = &model.footprints[states[sj].fp_idx];
            if !is_alignable_passive(fpj) { continue; }
            let cj = state_center(model, &states[sj]);
            let d = ci.dist(cj);
            if d < 10.0 && best_neighbor.map_or(true, |(bd, _)| d < bd) {
                let bj = courtyard_box(0.0, 0.0, states[sj].rot, fpj);
                best_neighbor = Some((d, bj.height() > bj.width()));
            }
        }
        if let Some((_, want_vert)) = best_neighbor {
            let target_base = aspect_aligned_rotation(fp, want_vert);
            let final_r = best_polarity_rotation(model, states, si, states[si].x, states[si].y, target_base);
            if (final_r - states[si].rot).abs() > 1.0 {
                let mut cand = states[si].clone();
                cand.rot = final_r;
                if is_state_legal(model, &cand, si, states, bbox, margin, gap, keepouts) {
                    states[si] = cand;
                    report.passives_regularized += 1;
                }
            }
        }
    }
    report
}

/// Slides aligned passive banks as rigid units toward connected anchors to reclaim whitespace
/// while preserving shared X/Y datums and strictly equal spacing.
#[allow(clippy::too_many_arguments)]
pub(crate) fn compact_aligned_banks(
    model: &PcbSemanticModel,
    states: &mut [PlacedState],
    bbox: &BoundingBox2D,
    margin: f64,
    grid: f64,
    gap: f64,
    keepouts: &[BoundingBox2D],
) -> usize {
    let step = grid.clamp(0.25, 0.5);
    let mut visited = vec![false; states.len()];
    let mut banks: Vec<Vec<usize>> = Vec::new();

    for i in 0..states.len() {
        if visited[i] || states[i].locked || states[i].edge_locked
            || is_perimeter_component(states[i].cluster)
            || states[i].cluster == crate::pcb::placement_rules::FunctionalCluster::MechanicalLocked
            || states[i].cluster == crate::pcb::placement_rules::FunctionalCluster::RfWirelessModule
        {
            continue;
        }
        let ci = state_center(model, &states[i]);
        let (mut row_g, mut col_g) = (vec![i], vec![i]);
        for j in (i + 1)..states.len() {
            if visited[j] || states[j].locked || states[j].edge_locked
                || states[j].layer != states[i].layer
                || is_perimeter_component(states[j].cluster)
                || states[j].cluster == crate::pcb::placement_rules::FunctionalCluster::MechanicalLocked
                || states[j].cluster == crate::pcb::placement_rules::FunctionalCluster::RfWirelessModule
            {
                continue;
            }
            let cj = state_center(model, &states[j]);
            if (ci.y - cj.y).abs() <= 0.12 && (ci.x - cj.x).abs() <= 14.0 { row_g.push(j); }
            if (ci.x - cj.x).abs() <= 0.12 && (ci.y - cj.y).abs() <= 14.0 { col_g.push(j); }
        }
        let chosen = if row_g.len() >= col_g.len() { row_g } else { col_g };
        if chosen.len() >= 2 {
            for &si in &chosen { visited[si] = true; }
            banks.push(chosen);
        }
    }

    let mut moved_banks = 0usize;
    for bank in banks {
        let mut bank_nets: HashMap<u32, f64> = HashMap::new();
        let (mut bx, mut by) = (0.0, 0.0);
        for &si in &bank {
            let c = state_center(model, &states[si]);
            bx += c.x; by += c.y;
            for p in &model.footprints[states[si].fp_idx].pads {
                if p.net_id > 1 { bank_nets.insert(p.net_id, 1.0); }
            }
        }
        let bank_center = Point2D { x: bx / bank.len() as f64, y: by / bank.len() as f64 };
        let (mut ax, mut ay, mut aw) = (0.0, 0.0, 0.0);
        for (oi, ost) in states.iter().enumerate() {
            if bank.contains(&oi) { continue; }
            let ofp = &model.footprints[ost.fp_idx];
            let (c, s) = (ost.rot.to_radians().cos(), ost.rot.to_radians().sin());
            for op in &ofp.pads {
                if let Some(&w) = bank_nets.get(&op.net_id) {
                    ax += (ost.x + op.rel_x * c - op.rel_y * s) * w;
                    ay += (ost.y + op.rel_x * s + op.rel_y * c) * w;
                    aw += w;
                }
            }
        }
        if aw < 0.05 { continue; }
        let anchor = Point2D { x: ax / aw, y: ay / aw };
        let (vx, vy) = (anchor.x - bank_center.x, anchor.y - bank_center.y);
        if vx.hypot(vy) < step * 1.5 { continue; }

        let mut shifted = false;
        for frac in [0.55, 0.35, 0.20, 0.10] {
            let (dx_f, dy_f) = (snap(vx * frac, step), snap(vy * frac, step));
            for (dx, dy) in [(dx_f, dy_f), (dx_f, 0.0), (0.0, dy_f)] {
                if dx.abs() < 0.05 && dy.abs() < 0.05 { continue; }
                let nc = Point2D { x: bank_center.x + dx, y: bank_center.y + dy };
                if nc.dist(anchor) + 0.15 >= bank_center.dist(anchor) { continue; }
                let prev: Vec<(usize, PlacedState)> = bank.iter().map(|&si| (si, states[si].clone())).collect();
                for &si in &bank { states[si].x += dx; states[si].y += dy; }
                if bank.iter().all(|&si| is_state_legal(model, &states[si], si, states, bbox, margin, gap, keepouts)) {
                    shifted = true;
                    break;
                }
                for (si, st) in prev { states[si] = st; }
            }
            if shifted { moved_banks += 1; break; }
        }
    }
    moved_banks
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::pcb::model::{EdgePrimitive, NetDef, PadSemantic};
    use crate::pcb::placement_rules::FunctionalCluster;

    fn make_sod(reference: &str, x: f64, y: f64, rot: f64, net_a: u32) -> FootprintSemantic {
        FootprintSemantic {
            reference: reference.into(), value: "1N4148W".into(),
            library_link: "Diode_SMD:D_SOD-123".into(), layer: "F.Cu".into(),
            x, y, rotation: rot, locked: false,
            courtyard_width: 4.1, courtyard_length: 1.9, courtyard_offset_x: 0.0, courtyard_offset_y: 0.0,
            body_width: 3.7, body_length: 1.6, body_offset_x: 0.0, body_offset_y: 0.0, body_height: 1.1,
            has_polarity_mark: true, has_3d_model: false, exclude_from_pos_or_bom: false,
            is_board_edge_cutout: false, model_offset_z_mm: 0.0, mating_outward_local_deg: None,
            courtyard_sub_boxes: Vec::new(),
            pads: vec![
                PadSemantic {
                    number: "1".into(), pad_type: "smd".into(), shape: "rect".into(),
                    rel_x: -1.65, rel_y: 0.0, rotation: 0.0, width: 0.9, height: 1.2,
                    drill_diameter: None, layers: vec!["F.Cu".into()], net_id: net_a, net_name: format!("S{net_a}"),
                },
                PadSemantic {
                    number: "2".into(), pad_type: "smd".into(), shape: "rect".into(),
                    rel_x: 1.65, rel_y: 0.0, rotation: 0.0, width: 0.9, height: 1.2,
                    drill_diameter: None, layers: vec!["F.Cu".into()], net_id: 1, net_name: "GND".into(),
                },
            ],
        }
    }

    fn mk_state(fp_idx: usize, fp: &FootprintSemantic, rot_locked: bool) -> PlacedState {
        PlacedState {
            fp_idx, cluster: FunctionalCluster::GeneralPassive, x: fp.x, y: fp.y, rot: fp.rotation,
            layer: "F.Cu".into(), locked: false, rot_locked, edge_locked: false, side_locked: false,
            has_tht: false, reason: "init".into(),
        }
    }

    #[test]
    fn sod_diodes_align_with_strictly_equal_spacing() {
        let fps = vec![make_sod("D1", 18.0, 20.4, 0.0, 2), make_sod("D2", 21.8, 19.3, 180.0, 3), make_sod("D3", 25.9, 20.8, 90.0, 4)];
        let mut states: Vec<PlacedState> = fps.iter().enumerate().map(|(i, f)| mk_state(i, f, false)).collect();
        let model = PcbSemanticModel {
            version: 20241229, generator: "test".into(), board_thickness_mm: 1.6, layers: Vec::new(),
            nets: HashMap::from([(1, NetDef { id: 1, name: "GND".into(), is_power: true, is_diff_pair: false, net_class: "Default".into() })]),
            edge_cuts: vec![EdgePrimitive { kind: "rect".into(), start: Point2D { x: 0.0, y: 0.0 }, mid: None, end: Point2D { x: 60.0, y: 40.0 }, stroke_width: 0.1 }],
            footprints: fps, segments: Vec::new(), vias: Vec::new(), zones: Vec::new(), silk_texts: Vec::new(),
        };
        let bbox = BoundingBox2D { min_x: 0.0, min_y: 0.0, max_x: 60.0, max_y: 40.0 };
        let rep = regularize_grid_and_equal_spacing(&model, &mut states, &bbox, 1.5, 0.5, 0.45, &[]);
        assert_eq!(rep.equal_spacing_banks, 1);
        assert!((states[0].y - states[1].y).abs() < 1e-6 && (states[1].y - states[2].y).abs() < 1e-6);
        let (p01, p12) = ((states[1].x - states[0].x).abs(), (states[2].x - states[1].x).abs());
        assert!((p01 - p12).abs() < 1e-6, "pitches differ: {p01} vs {p12}");
        for st in &states {
            assert!((st.rot - 90.0).abs() < 1e-3 || (st.rot - 270.0).abs() < 1e-3);
        }
    }

    #[test]
    fn rot_locked_constraint_is_preserved() {
        let fps = vec![make_sod("D1", 20.0, 20.0, 0.0, 2), make_sod("D2", 25.0, 20.5, 0.0, 3)];
        let mut states = vec![mk_state(0, &fps[0], true), mk_state(1, &fps[1], false)];
        let model = PcbSemanticModel {
            version: 20241229, generator: "test".into(), board_thickness_mm: 1.6, layers: Vec::new(),
            nets: HashMap::new(), edge_cuts: Vec::new(), footprints: fps,
            segments: Vec::new(), vias: Vec::new(), zones: Vec::new(), silk_texts: Vec::new(),
        };
        let bbox = BoundingBox2D { min_x: 0.0, min_y: 0.0, max_x: 60.0, max_y: 40.0 };
        let _ = regularize_grid_and_equal_spacing(&model, &mut states, &bbox, 1.5, 0.5, 0.45, &[]);
        assert!((states[0].rot - 0.0).abs() < 1e-6);
    }
}

//! Specctra DSN Preprocessor for embedded in-process Rust FastRoute (`fast-router-rs`).
//! Ensures FastRoute honors selective net routing, Edge.Cuts mounting cutouts with grown margin,
//! multi-polygon rule-area keepouts, inner-plane protection (`-dr` active off), and balanced S-exprs.

use crate::pcb::model::PcbBoard;
use std::collections::{HashMap, HashSet};

#[derive(Debug, Clone, Default)]
pub struct DsnPatchOptions {
    pub route_nets: Vec<String>,
    pub exclude_nets: Vec<String>,
    /// Optional per-layer trace cost multiplier (e.g. ("B.Cu", 2.5)).
    pub layer_trace_costs: Vec<(String, f64)>,
    /// Expand circular Edge.Cuts mounting-hole keepouts by this margin in mm (default 0.30mm).
    pub hole_keepout_margin_mm: f64,
}

pub fn validate_sexpr_parens(raw: &str) -> Result<(), String> {
    let mut depth: i64 = 0;
    let mut in_str = false;
    let mut escape = false;
    for (line_no, line) in raw.lines().enumerate() {
        let trimmed = line.trim_start();
        if !in_str && trimmed.starts_with('#') {
            continue;
        }
        let bytes = line.as_bytes();
        let mut idx = 0usize;
        while idx < bytes.len() {
            // Specctra DSN header defines the quote delimiter via `(string_quote ")` or `(string_quote ')`.
            // Skip that directive atomically so the bare quote token does not toggle string mode.
            if !in_str && line[idx..].starts_with("(string_quote ") {
                if let Some(rel_end) = line[idx..].find(')') {
                    idx += rel_end + 1;
                    continue;
                }
            }
            let ch = line[idx..].chars().next().unwrap_or(' ');
            idx += ch.len_utf8();
            if escape {
                escape = false;
                continue;
            }
            if ch == '\\' && in_str {
                escape = true;
                continue;
            }
            if ch == '"' {
                in_str = !in_str;
                continue;
            }
            if !in_str {
                if ch == '(' {
                    depth += 1;
                } else if ch == ')' {
                    depth -= 1;
                    if depth < 0 {
                        return Err(format!("Unexpected closing ')' at line {}", line_no + 1));
                    }
                }
            }
        }
    }
    if in_str {
        return Err("Unclosed string literal in S-expression".to_string());
    }
    if depth != 0 {
        return Err(format!("Unbalanced parentheses in S-expression (net depth {})", depth));
    }
    Ok(())
}

/// Enlarges circular polygon keepouts (e.g. KiCad Edge.Cuts mounting holes) by `grow_mm`.
pub fn grow_dsn_hole_keepouts(dsn_raw: &str, grow_mm: f64) -> String {
    if grow_mm <= 0.0 || !grow_mm.is_finite() {
        return dsn_raw.to_string();
    }
    let grow_um = grow_mm * 1000.0;
    let mut out = String::with_capacity(dsn_raw.len() + 256);
    for line in dsn_raw.split_inclusive('\n') {
        let trimmed = line.trim_start();
        if trimmed.contains("(keepout ") && trimmed.contains("(polygon signal 0 ") {
            if let Some(poly_start) = line.find("(polygon signal 0 ") {
                let coords_start = poly_start + "(polygon signal 0 ".len();
                if let Some(poly_end_rel) = line[coords_start..].find(')') {
                    let coords_str = &line[coords_start..coords_start + poly_end_rel];
                    let nums: Vec<f64> = coords_str
                        .split_whitespace()
                        .filter_map(|t| t.parse::<f64>().ok())
                        .collect();
                    if nums.len() >= 24 && nums.len() % 2 == 0 {
                        let pts: Vec<(f64, f64)> = nums.chunks_exact(2).map(|c| (c[0], c[1])).collect();
                        let min_x = pts.iter().map(|p| p.0).fold(f64::INFINITY, f64::min);
                        let max_x = pts.iter().map(|p| p.0).fold(f64::NEG_INFINITY, f64::max);
                        let min_y = pts.iter().map(|p| p.1).fold(f64::INFINITY, f64::min);
                        let max_y = pts.iter().map(|p| p.1).fold(f64::NEG_INFINITY, f64::max);
                        let cx = (min_x + max_x) * 0.5;
                        let cy = (min_y + max_y) * 0.5;
                        let radii: Vec<f64> = pts.iter().map(|(x, y)| (x - cx).hypot(y - cy)).collect();
                        let r_min = radii.iter().copied().fold(f64::INFINITY, f64::min);
                        let r_max = radii.iter().copied().fold(0.0_f64, f64::max);
                        if r_min > 0.0 && (r_max / r_min) <= 1.05 {
                            let r_avg = radii.iter().sum::<f64>() / radii.len() as f64;
                            let n_verts = (pts.len() - if pts.first() == pts.last() { 1 } else { 0 }).max(12) as f64;
                            let scale_k = (r_avg + grow_um) / (std::f64::consts::PI / n_verts).cos() / r_avg;
                            let grown: Vec<String> = pts
                                .iter()
                                .map(|(x, y)| format!("{:.1} {:.1}", cx + (x - cx) * scale_k, cy + (y - cy) * scale_k))
                                .collect();
                            out.push_str(&line[..coords_start]);
                            out.push_str(&grown.join("  "));
                            out.push_str(&line[coords_start + poly_end_rel..]);
                            continue;
                        }
                    }
                }
            }
        }
        out.push_str(line);
    }
    out
}

/// Result of surgical graph-topological dangling-branch & pad-collision blast-radius analysis.
#[derive(Debug, Clone, Default)]
pub struct IncrementalCopperBlastPlan {
    pub is_incremental: bool,
    pub already_clean_noop: bool,
    pub changed_refs: Vec<String>,
    pub dirty_nets: Vec<String>,
    pub frozen_nets: Vec<String>,
    pub collided_nets: Vec<String>,
    pub surviving_segments: Vec<crate::pcb::model::TrackSegmentSemantic>,
    pub surviving_vias: Vec<crate::pcb::model::ViaSemantic>,
    pub frozen_segments: Vec<crate::pcb::model::TrackSegmentSemantic>,
    pub frozen_vias: Vec<crate::pcb::model::ViaSemantic>,
    pub pruned_segments_count: usize,
    pub pruned_vias_count: usize,
}

#[derive(Debug, Clone)]
struct WorldPadAabb {
    fp_ref_upper: String,
    pad_num: String,
    net_id: u32,
    net_upper: String,
    wx: f64,
    wy: f64,
    min_x: f64,
    min_y: f64,
    max_x: f64,
    max_y: f64,
    layers: Vec<String>,
    is_changed_fp: bool,
}

impl WorldPadAabb {
    fn matches_layer(&self, layer: &str) -> bool {
        self.layers.iter().any(|l| l == layer || l == "*.Cu" || l == "F&B.Cu")
    }

    fn contains_point(&self, x: f64, y: f64, margin: f64) -> bool {
        x >= self.min_x - margin
            && x <= self.max_x + margin
            && y >= self.min_y - margin
            && y <= self.max_y + margin
    }

    fn intersects_segment(&self, x1: f64, y1: f64, x2: f64, y2: f64, margin: f64) -> bool {
        let bx1 = self.min_x - margin;
        let by1 = self.min_y - margin;
        let bx2 = self.max_x + margin;
        let by2 = self.max_y + margin;
        if x1.min(x2) > bx2 || x1.max(x2) < bx1 || y1.min(y2) > by2 || y1.max(y2) < by1 {
            return false;
        }
        let cx = (self.min_x + self.max_x) * 0.5;
        let cy = (self.min_y + self.max_y) * 0.5;
        let hx = (self.max_x - self.min_x) * 0.5 + margin;
        let hy = (self.max_y - self.min_y) * 0.5 + margin;
        let dx = x2 - x1;
        let dy = y2 - y1;
        let len_sq = dx * dx + dy * dy;
        let t = if len_sq <= 1e-12 {
            0.0
        } else {
            (((cx - x1) * dx + (cy - y1) * dy) / len_sq).clamp(0.0, 1.0)
        };
        let px = x1 + t * dx;
        let py = y1 + t * dy;
        (px - cx).abs() <= hx && (py - cy).abs() <= hy
    }
}

fn build_world_pad_aabbs(
    board: &PcbBoard,
    changed_refs_set: &HashSet<String>,
) -> Vec<WorldPadAabb> {
    let mut out = Vec::new();
    for fp in &board.footprints {
        let ref_u = fp.reference.trim().to_ascii_uppercase();
        let is_changed = changed_refs_set.contains(&ref_u);
        for pad in &fp.pads {
            let wc = fp.world_pad_center(pad);
            let rad = (-pad.rotation).to_radians();
            let c = rad.cos().abs();
            let s = rad.sin().abs();
            let rot_w = pad.width * c + pad.height * s;
            let rot_h = pad.width * s + pad.height * c;
            let net_name = if !pad.net_name.trim().is_empty() {
                pad.net_name.trim().to_string()
            } else {
                board.nets.get(&pad.net_id).map(|n| n.name.trim().to_string()).unwrap_or_default()
            };
            out.push(WorldPadAabb {
                fp_ref_upper: ref_u.clone(),
                pad_num: pad.number.trim().to_string(),
                net_id: pad.net_id,
                net_upper: net_name.to_ascii_uppercase(),
                wx: wc.x,
                wy: wc.y,
                min_x: wc.x - rot_w * 0.5,
                min_y: wc.y - rot_h * 0.5,
                max_x: wc.x + rot_w * 0.5,
                max_y: wc.y + rot_h * 0.5,
                layers: pad.layers.clone(),
                is_changed_fp: is_changed,
            });
        }
    }
    out
}

fn point_to_seg_dist(px: f64, py: f64, x1: f64, y1: f64, x2: f64, y2: f64) -> f64 {
    let dx = x2 - x1;
    let dy = y2 - y1;
    let l2 = dx * dx + dy * dy;
    let t = if l2 <= 1e-12 {
        0.0
    } else {
        (((px - x1) * dx + (py - y1) * dy) / l2).clamp(0.0, 1.0)
    };
    (px - (x1 + t * dx)).hypot(py - (y1 + t * dy))
}

/// Computes the exact incremental blast radius (changed footprints, pruned dangling/collided
/// branches, surviving pre-routed copper subtrees, dirty nets, and frozen nets).
pub fn compute_incremental_copper_blast_plan(
    before_board: Option<&PcbBoard>,
    after_board: &PcbBoard,
    explicit_changed_refs: &[String],
    explicit_route_nets: &[String],
    explicit_exclude_nets: &[String],
    clearance_mm: f64,
) -> IncrementalCopperBlastPlan {
    if after_board.segments.is_empty() && after_board.vias.is_empty() {
        return IncrementalCopperBlastPlan::default();
    }

    let mut changed_refs_set: HashSet<String> = explicit_changed_refs
        .iter()
        .map(|r| r.trim().to_ascii_uppercase())
        .filter(|r| !r.is_empty())
        .collect();
    let mut dirty_nets_set: HashSet<String> = explicit_route_nets
        .iter()
        .map(|n| n.trim().to_ascii_uppercase())
        .filter(|n| !n.is_empty())
        .collect();
    let exclude_set: HashSet<String> = explicit_exclude_nets
        .iter()
        .map(|n| n.trim().to_ascii_uppercase())
        .filter(|n| !n.is_empty())
        .collect();
    let mut collided_nets_set: HashSet<String> = HashSet::new();
    let mut old_moved_pad_positions: HashMap<u32, Vec<(f64, f64)>> = HashMap::new();

    if let Some(before) = before_board {
        let mut before_fps: HashMap<String, &crate::pcb::model::FootprintSemantic> = HashMap::new();
        for fp in &before.footprints {
            before_fps.insert(fp.reference.trim().to_ascii_uppercase(), fp);
        }
        let mut after_fps: HashMap<String, &crate::pcb::model::FootprintSemantic> = HashMap::new();
        for fp in &after_board.footprints {
            after_fps.insert(fp.reference.trim().to_ascii_uppercase(), fp);
        }

        for (ref_u, afp) in &after_fps {
            match before_fps.get(ref_u) {
                None => {
                    changed_refs_set.insert(ref_u.clone());
                }
                Some(bfp) => {
                    let pos_moved = (bfp.x - afp.x).abs() > 0.005 || (bfp.y - afp.y).abs() > 0.005;
                    let drot = (bfp.rotation - afp.rotation).rem_euclid(360.0);
                    let rot_changed = drot > 0.05 && (360.0 - drot) > 0.05;
                    let layer_changed = bfp.layer != afp.layer;
                    let pkg_changed = bfp.library_link != afp.library_link || bfp.pads.len() != afp.pads.len();
                    if pos_moved || rot_changed || layer_changed || pkg_changed {
                        changed_refs_set.insert(ref_u.clone());
                    }
                }
            }
        }
        for (ref_u, bfp) in &before_fps {
            if !after_fps.contains_key(ref_u) {
                changed_refs_set.insert(ref_u.clone());
                for pad in &bfp.pads {
                    let nname = if !pad.net_name.trim().is_empty() {
                        pad.net_name.trim().to_ascii_uppercase()
                    } else {
                        before.nets.get(&pad.net_id).map(|n| n.name.trim().to_ascii_uppercase()).unwrap_or_default()
                    };
                    if !nname.is_empty() {
                        dirty_nets_set.insert(nname);
                    }
                }
            }
        }

        for (ref_u, bfp) in &before_fps {
            if changed_refs_set.contains(ref_u) {
                for pad in &bfp.pads {
                    let wc = bfp.world_pad_center(pad);
                    let nname = if !pad.net_name.trim().is_empty() {
                        pad.net_name.trim().to_ascii_uppercase()
                    } else {
                        before.nets.get(&pad.net_id).map(|n| n.name.trim().to_ascii_uppercase()).unwrap_or_default()
                    };
                    if let Some((&after_nid, _)) = after_board
                        .nets
                        .iter()
                        .find(|(_, nd)| nd.name.trim().eq_ignore_ascii_case(&nname))
                    {
                        old_moved_pad_positions.entry(after_nid).or_default().push((wc.x, wc.y));
                    }
                    if !nname.is_empty() {
                        dirty_nets_set.insert(nname);
                    }
                }
            }
        }
    }

    let pads = build_world_pad_aabbs(after_board, &changed_refs_set);
    for p in &pads {
        if p.is_changed_fp && !p.net_upper.is_empty() {
            dirty_nets_set.insert(p.net_upper.clone());
        }
    }

    let eff_clr = clearance_mm.max(0.15);
    let n_segs = after_board.segments.len();
    let n_vias = after_board.vias.len();
    let mut bad_seg = vec![false; n_segs];
    let mut bad_via = vec![false; n_vias];

    for (idx, seg) in after_board.segments.iter().enumerate() {
        if seg.net_id == 0 || seg.start.dist(seg.end) < 1e-4 {
            bad_seg[idx] = true;
            continue;
        }
        let seg_net_upper = after_board
            .nets
            .get(&seg.net_id)
            .map(|n| n.name.trim().to_ascii_uppercase())
            .unwrap_or_default();
        if seg_net_upper.is_empty() {
            bad_seg[idx] = true;
            continue;
        }
        let hw = seg.width * 0.5;
        for p in &pads {
            if !p.matches_layer(&seg.layer) {
                continue;
            }
            if p.net_id == seg.net_id {
                if p.is_changed_fp && p.intersects_segment(seg.start.x, seg.start.y, seg.end.x, seg.end.y, hw + 0.08) {
                    bad_seg[idx] = true;
                    break;
                }
            } else {
                let margin = if p.is_changed_fp { hw + eff_clr + 0.25 } else { hw + 0.02 };
                if p.intersects_segment(seg.start.x, seg.start.y, seg.end.x, seg.end.y, margin) {
                    bad_seg[idx] = true;
                    collided_nets_set.insert(seg_net_upper.clone());
                    dirty_nets_set.insert(seg_net_upper.clone());
                    break;
                }
            }
        }
        if !bad_seg[idx] {
            if let Some(old_pts) = old_moved_pad_positions.get(&seg.net_id) {
                for &(ox, oy) in old_pts {
                    if seg.start.dist(crate::pcb::model::Point2D { x: ox, y: oy }) <= hw + 0.12
                        || seg.end.dist(crate::pcb::model::Point2D { x: ox, y: oy }) <= hw + 0.12
                    {
                        bad_seg[idx] = true;
                        break;
                    }
                }
            }
        }
    }

    for (idx, via) in after_board.vias.iter().enumerate() {
        if via.net_id == 0 {
            bad_via[idx] = true;
            continue;
        }
        let via_net_upper = after_board
            .nets
            .get(&via.net_id)
            .map(|n| n.name.trim().to_ascii_uppercase())
            .unwrap_or_default();
        if via_net_upper.is_empty() {
            bad_via[idx] = true;
            continue;
        }
        let vr = via.size * 0.5;
        for p in &pads {
            if p.net_id == via.net_id {
                if p.is_changed_fp && p.contains_point(via.pos.x, via.pos.y, vr + 0.08) {
                    bad_via[idx] = true;
                    break;
                }
            } else {
                let margin = if p.is_changed_fp { vr + eff_clr + 0.25 } else { vr + 0.02 };
                if p.contains_point(via.pos.x, via.pos.y, margin) {
                    bad_via[idx] = true;
                    collided_nets_set.insert(via_net_upper.clone());
                    dirty_nets_set.insert(via_net_upper.clone());
                    break;
                }
            }
        }
    }

    let mut net_ids: Vec<u32> = after_board.nets.keys().copied().filter(|&id| id > 0).collect();
    net_ids.sort_unstable();

    let mut keep_seg = vec![false; n_segs];
    let mut keep_via = vec![false; n_vias];

    for net_id in net_ids {
        let net_name = after_board.nets.get(&net_id).map(|n| n.name.trim()).unwrap_or("");
        let net_upper = net_name.to_ascii_uppercase();
        if net_upper.is_empty() {
            continue;
        }
        let stationary_pads: Vec<&WorldPadAabb> = pads
            .iter()
            .filter(|p| p.net_id == net_id && !p.is_changed_fp)
            .collect();
        let total_net_pads = pads.iter().filter(|p| p.net_id == net_id).count();
        let mut active_segs: Vec<usize> = (0..n_segs)
            .filter(|&i| !bad_seg[i] && after_board.segments[i].net_id == net_id)
            .collect();
        let mut active_vias: Vec<usize> = (0..n_vias)
            .filter(|&i| !bad_via[i] && after_board.vias[i].net_id == net_id)
            .collect();

        if active_segs.is_empty() && active_vias.is_empty() {
            continue;
        }
        let has_changed_pad = stationary_pads.len() < total_net_pads;
        let has_copper_zone = after_board
            .zones
            .iter()
            .any(|z| !z.is_keepout && z.net_id == net_id);
        // On interactive 3D move / Auto Arrange (`explicit_changed_refs` supplied), rip up small signal
        // nets (<= 6 pads, no copper pours) attached to moved parts so FastRoute computes crisp fresh
        // topology instead of keeping stretched detour segments from pre-move coordinates.
        if !explicit_changed_refs.is_empty()
            && has_changed_pad
            && total_net_pads <= 6
            && !has_copper_zone
            && !exclude_set.contains(&net_upper)
        {
            dirty_nets_set.insert(net_upper);
            continue;
        }
        if stationary_pads.len() < 2 {
            dirty_nets_set.insert(net_upper);
            continue;
        }

        let old_pts = old_moved_pad_positions.get(&net_id);
        let is_on_stationary_pad = |x: f64, y: f64, layer: &str, margin: f64| -> Option<usize> {
            if let Some(opts) = old_pts {
                if opts.iter().any(|&(ox, oy)| (x - ox).hypot(y - oy) <= 0.08) {
                    return None;
                }
            }
            stationary_pads
                .iter()
                .position(|p| p.matches_layer(layer) && p.contains_point(x, y, margin))
        };

        loop {
            let mut changed = false;
            let cur_segs = active_segs.clone();
            let cur_vias = active_vias.clone();

            active_segs.retain(|&si| {
                let s = &after_board.segments[si];
                let hw = s.width * 0.5;
                let end_anchored = |px: f64, py: f64| -> bool {
                    if is_on_stationary_pad(px, py, &s.layer, hw + 0.06).is_some() {
                        return true;
                    }
                    if cur_vias.iter().any(|&vi| {
                        let v = &after_board.vias[vi];
                        (px - v.pos.x).hypot(py - v.pos.y) <= (v.size * 0.5).max(hw) + 0.06
                    }) {
                        return true;
                    }
                    cur_segs.iter().any(|&oj| {
                        if oj == si {
                            return false;
                        }
                        let o = &after_board.segments[oj];
                        if o.layer != s.layer {
                            return false;
                        }
                        let tol = hw.max(o.width * 0.5) + 0.05;
                        point_to_seg_dist(px, py, o.start.x, o.start.y, o.end.x, o.end.y) <= tol
                    })
                };
                let ok = end_anchored(s.start.x, s.start.y) && end_anchored(s.end.x, s.end.y);
                if !ok {
                    changed = true;
                }
                ok
            });

            let cur_segs_after = active_segs.clone();
            active_vias.retain(|&vi| {
                let v = &after_board.vias[vi];
                let vr = v.size * 0.5;
                let on_pad = stationary_pads.iter().any(|p| p.contains_point(v.pos.x, v.pos.y, vr + 0.06));
                let mut touched_layers: HashSet<&str> = HashSet::new();
                for &si in &cur_segs_after {
                    let s = &after_board.segments[si];
                    if point_to_seg_dist(v.pos.x, v.pos.y, s.start.x, s.start.y, s.end.x, s.end.y) <= vr + s.width * 0.5 + 0.06 {
                        touched_layers.insert(s.layer.as_str());
                    }
                }
                let ok = (on_pad && !touched_layers.is_empty()) || touched_layers.len() >= 2;
                if !ok {
                    changed = true;
                }
                ok
            });

            if !changed {
                break;
            }
        }

        let ns = active_segs.len();
        let nv = active_vias.len();
        let total_items = ns + nv;
        if total_items > 0 {
            let mut visited = vec![false; total_items];
            for start_node in 0..total_items {
                if visited[start_node] {
                    continue;
                }
                let mut comp = Vec::new();
                let mut q = std::collections::VecDeque::new();
                visited[start_node] = true;
                q.push_back(start_node);
                while let Some(u) = q.pop_front() {
                    comp.push(u);
                    for w in 0..total_items {
                        if visited[w] {
                            continue;
                        }
                        let connected = match (u < ns, w < ns) {
                            (true, true) => {
                                let s1 = &after_board.segments[active_segs[u]];
                                let s2 = &after_board.segments[active_segs[w]];
                                let tol = s1.width.max(s2.width) * 0.5 + 0.05;
                                (s1.layer == s2.layer && (
                                    point_to_seg_dist(s1.start.x, s1.start.y, s2.start.x, s2.start.y, s2.end.x, s2.end.y) <= tol
                                    || point_to_seg_dist(s1.end.x, s1.end.y, s2.start.x, s2.start.y, s2.end.x, s2.end.y) <= tol
                                    || point_to_seg_dist(s2.start.x, s2.start.y, s1.start.x, s1.start.y, s1.end.x, s1.end.y) <= tol
                                    || point_to_seg_dist(s2.end.x, s2.end.y, s1.start.x, s1.start.y, s1.end.x, s1.end.y) <= tol
                                )) || stationary_pads.iter().any(|p| {
                                    p.matches_layer(&s1.layer)
                                        && p.matches_layer(&s2.layer)
                                        && p.intersects_segment(s1.start.x, s1.start.y, s1.end.x, s1.end.y, s1.width * 0.5 + 0.05)
                                        && p.intersects_segment(s2.start.x, s2.start.y, s2.end.x, s2.end.y, s2.width * 0.5 + 0.05)
                                })
                            }
                            (true, false) => {
                                let s = &after_board.segments[active_segs[u]];
                                let v = &after_board.vias[active_vias[w - ns]];
                                point_to_seg_dist(v.pos.x, v.pos.y, s.start.x, s.start.y, s.end.x, s.end.y) <= v.size * 0.5 + s.width * 0.5 + 0.06
                            }
                            (false, true) => {
                                let v = &after_board.vias[active_vias[u - ns]];
                                let s = &after_board.segments[active_segs[w]];
                                point_to_seg_dist(v.pos.x, v.pos.y, s.start.x, s.start.y, s.end.x, s.end.y) <= v.size * 0.5 + s.width * 0.5 + 0.06
                            }
                            (false, false) => {
                                let v1 = &after_board.vias[active_vias[u - ns]];
                                let v2 = &after_board.vias[active_vias[w - ns]];
                                v1.pos.dist(v2.pos) <= (v1.size + v2.size) * 0.5 + 0.05
                            }
                        };
                        if connected {
                            visited[w] = true;
                            q.push_back(w);
                        }
                    }
                }

                let mut touched_pads: HashSet<usize> = HashSet::new();
                for &node in &comp {
                    if node < ns {
                        let s = &after_board.segments[active_segs[node]];
                        for (pi, p) in stationary_pads.iter().enumerate() {
                            if p.matches_layer(&s.layer)
                                && p.intersects_segment(s.start.x, s.start.y, s.end.x, s.end.y, s.width * 0.5 + 0.06)
                            {
                                touched_pads.insert(pi);
                            }
                        }
                    } else {
                        let v = &after_board.vias[active_vias[node - ns]];
                        for (pi, p) in stationary_pads.iter().enumerate() {
                            if p.contains_point(v.pos.x, v.pos.y, v.size * 0.5 + 0.06) {
                                touched_pads.insert(pi);
                            }
                        }
                    }
                }

                if touched_pads.len() >= 2 {
                    for &node in &comp {
                        if node < ns {
                            keep_seg[active_segs[node]] = true;
                        } else {
                            keep_via[active_vias[node - ns]] = true;
                        }
                    }
                }
            }
        }

        let orig_net_segs = after_board.segments.iter().filter(|s| s.net_id == net_id).count();
        let kept_net_segs = (0..n_segs).filter(|&i| keep_seg[i] && after_board.segments[i].net_id == net_id).count();
        if kept_net_segs < orig_net_segs || stationary_pads.len() < total_net_pads {
            dirty_nets_set.insert(net_upper);
        }
    }

    let surviving_segments: Vec<crate::pcb::model::TrackSegmentSemantic> = after_board
        .segments
        .iter()
        .enumerate()
        .filter(|&(i, _)| keep_seg[i])
        .map(|(_, s)| s.clone())
        .collect();
    let surviving_vias: Vec<crate::pcb::model::ViaSemantic> = after_board
        .vias
        .iter()
        .enumerate()
        .filter(|&(i, _)| keep_via[i])
        .map(|(_, v)| v.clone())
        .collect();

    let mut pruned_board = after_board.clone();
    pruned_board.segments = surviving_segments.clone();
    pruned_board.vias = surviving_vias.clone();
    let conn = crate::pcb::validator_connectivity::IndependentConnectivityValidator::validate(&pruned_board);
    for u in &conn.unrouted_airwires {
        let nu = u.net_name.trim().to_ascii_uppercase();
        if !nu.is_empty() && !exclude_set.contains(&nu) {
            dirty_nets_set.insert(nu);
        }
    }
    for sc in &conn.short_circuits {
        if let Some(na) = after_board.nets.get(&sc.net_a).map(|n| n.name.trim().to_ascii_uppercase()).filter(|s| !s.is_empty()) {
            dirty_nets_set.insert(na);
        }
        if let Some(nb) = after_board.nets.get(&sc.net_b).map(|n| n.name.trim().to_ascii_uppercase()).filter(|s| !s.is_empty()) {
            dirty_nets_set.insert(nb);
        }
    }
    for ex in &exclude_set {
        dirty_nets_set.remove(ex);
    }

    let mut dirty_nets = Vec::new();
    let mut frozen_nets = Vec::new();
    let mut net_pad_counts: HashMap<u32, usize> = HashMap::new();
    for p in &pads {
        if p.net_id > 0 {
            *net_pad_counts.entry(p.net_id).or_insert(0) += 1;
        }
    }
    for (&nid, nd) in &after_board.nets {
        let nname = nd.name.trim();
        if nid == 0 || nname.is_empty() || nname.to_ascii_lowercase().starts_with("unconnected-") {
            continue;
        }
        if net_pad_counts.get(&nid).copied().unwrap_or(0) < 2 {
            continue;
        }
        let nu = nname.to_ascii_uppercase();
        if dirty_nets_set.contains(&nu) {
            dirty_nets.push(nname.to_string());
        } else {
            frozen_nets.push(nname.to_string());
        }
    }
    dirty_nets.sort();
    frozen_nets.sort();

    let frozen_upper_set: HashSet<String> = frozen_nets.iter().map(|s| s.to_ascii_uppercase()).collect();
    let frozen_segments: Vec<crate::pcb::model::TrackSegmentSemantic> = surviving_segments
        .iter()
        .filter(|s| {
            after_board
                .nets
                .get(&s.net_id)
                .map(|n| frozen_upper_set.contains(&n.name.trim().to_ascii_uppercase()))
                .unwrap_or(false)
        })
        .cloned()
        .collect();
    let frozen_vias: Vec<crate::pcb::model::ViaSemantic> = surviving_vias
        .iter()
        .filter(|v| {
            after_board
                .nets
                .get(&v.net_id)
                .map(|n| frozen_upper_set.contains(&n.name.trim().to_ascii_uppercase()))
                .unwrap_or(false)
        })
        .cloned()
        .collect();

    let mut changed_refs: Vec<String> = changed_refs_set.into_iter().collect();
    changed_refs.sort();
    let mut collided_nets: Vec<String> = collided_nets_set.into_iter().collect();
    collided_nets.sort();

    let pruned_segments_count = n_segs.saturating_sub(surviving_segments.len());
    let pruned_vias_count = n_vias.saturating_sub(surviving_vias.len());
    let already_clean_noop = dirty_nets.is_empty() && conn.unrouted_airwires.is_empty() && conn.short_circuits.is_empty();
    let is_incremental = !frozen_nets.is_empty() && (!surviving_segments.is_empty() || !surviving_vias.is_empty());

    IncrementalCopperBlastPlan {
        is_incremental,
        already_clean_noop,
        changed_refs,
        dirty_nets,
        frozen_nets,
        collided_nets,
        surviving_segments,
        surviving_vias,
        frozen_segments,
        frozen_vias,
        pruned_segments_count,
        pruned_vias_count,
    }
}

#[inline]
fn is_dsn_delim(b: u8) -> bool {
    b.is_ascii_whitespace() || b == b'(' || b == b')'
}

fn detect_dsn_string_quote(s: &str) -> u8 {
    let bytes = s.as_bytes();
    if let Some(pos) = s.find("(string_quote") {
        let mut i = pos + "(string_quote".len();
        while i < bytes.len() && bytes[i].is_ascii_whitespace() {
            i += 1;
        }
        if let Some(&q) = bytes.get(i) {
            if !is_dsn_delim(q) {
                return q;
            }
        }
    }
    b'"'
}

/// Validates Specctra DSN parentheses and quoted strings using Specctra lexer rules:
/// `(string_quote <q>)` sets the quote delimiter, backslashes are literal characters,
/// doubled quotes inside a string represent literal quotes, and `"quoted"suffix` atoms are supported.
pub fn validate_specctra_dsn_parens(raw: &str) -> Result<(), String> {
    let bytes = raw.as_bytes();
    let mut quote = b'"';
    let mut depth: i64 = 0;
    let mut i = 0usize;
    let mut line: usize = 1;

    while i < bytes.len() {
        let b = bytes[i];
        if b == b'\n' {
            line += 1;
            i += 1;
            continue;
        }
        if b.is_ascii_whitespace() {
            i += 1;
            continue;
        }
        if b == b'#' {
            while i < bytes.len() && bytes[i] != b'\n' {
                i += 1;
            }
            continue;
        }
        if b == b'(' {
            if raw[i..].starts_with("(string_quote") {
                let after = bytes.get(i + "(string_quote".len()).copied();
                if after.is_some_and(|c| c.is_ascii_whitespace()) {
                    let mut j = i + "(string_quote".len();
                    while j < bytes.len() && bytes[j].is_ascii_whitespace() {
                        if bytes[j] == b'\n' {
                            line += 1;
                        }
                        j += 1;
                    }
                    if let Some(&q) = bytes.get(j) {
                        if !is_dsn_delim(q) {
                            quote = q;
                            j += 1;
                            while j < bytes.len() && bytes[j].is_ascii_whitespace() {
                                if bytes[j] == b'\n' {
                                    line += 1;
                                }
                                j += 1;
                            }
                            if bytes.get(j) == Some(&b')') {
                                i = j + 1;
                                continue;
                            }
                        }
                    }
                }
            }
            depth += 1;
            i += 1;
            continue;
        }
        if b == b')' {
            depth -= 1;
            if depth < 0 {
                return Err(format!("Unexpected closing ')' at line {line}"));
            }
            i += 1;
            continue;
        }
        if b == quote {
            let start_line = line;
            i += 1;
            loop {
                let Some(&c) = bytes.get(i) else {
                    return Err(format!("Unclosed string literal in S-expression (started line {start_line})"));
                };
                i += 1;
                if c != quote {
                    if c == b'\n' {
                        line += 1;
                    }
                    continue;
                }
                match bytes.get(i) {
                    Some(&n) if n == quote => {
                        // Doubled quote literal; next iteration sees the second quote
                        continue;
                    }
                    Some(&n) if !is_dsn_delim(n) => {
                        // `"quoted"suffix` composite atom
                        while let Some(&sc) = bytes.get(i) {
                            if is_dsn_delim(sc) {
                                break;
                            }
                            i += 1;
                            if sc == quote {
                                while let Some(&inner_c) = bytes.get(i) {
                                    i += 1;
                                    if inner_c == quote {
                                        break;
                                    }
                                    if inner_c == b'\n' {
                                        line += 1;
                                    }
                                }
                            }
                        }
                        break;
                    }
                    _ => break,
                }
            }
            continue;
        }
        // Bare atom (quotes inside bare atoms are literal)
        while i < bytes.len() && !is_dsn_delim(bytes[i]) {
            i += 1;
        }
    }
    if depth != 0 {
        return Err(format!("Unclosed '(' in S-expression (remaining depth {})", depth));
    }
    Ok(())
}

/// Scans an S-expression string using Specctra quoting rules (no `\` escape, `(string_quote <q>)` respected),
/// invoking `on_outer(byte_idx, byte_val, depth)` for characters outside quoted strings.
fn scan_specctra_outer<F>(s: &str, quote: u8, mut on_outer: F)
where
    F: FnMut(usize, u8, i64) -> bool,
{
    let bytes = s.as_bytes();
    let mut depth = 0i64;
    let mut i = 0usize;
    while i < bytes.len() {
        let b = bytes[i];
        if b.is_ascii_whitespace() {
            i += 1;
            continue;
        }
        if b == b'(' {
            if s[i..].starts_with("(string_quote")
                && bytes.get(i + "(string_quote".len()).is_some_and(|c| c.is_ascii_whitespace())
            {
                let mut j = i + "(string_quote".len();
                while j < bytes.len() && bytes[j].is_ascii_whitespace() {
                    j += 1;
                }
                if bytes.get(j).is_some_and(|&q| !is_dsn_delim(q)) {
                    j += 1;
                    while j < bytes.len() && bytes[j].is_ascii_whitespace() {
                        j += 1;
                    }
                    if bytes.get(j) == Some(&b')') {
                        i = j + 1;
                        continue;
                    }
                }
            }
            depth += 1;
            if !on_outer(i, b, depth) {
                return;
            }
            i += 1;
            continue;
        }
        if b == b')' {
            depth -= 1;
            if !on_outer(i, b, depth) {
                return;
            }
            i += 1;
            continue;
        }
        if b == quote {
            i += 1;
            while i < bytes.len() {
                let c = bytes[i];
                i += 1;
                if c != quote {
                    continue;
                }
                match bytes.get(i) {
                    Some(&n) if n == quote => continue,
                    Some(&n) if !is_dsn_delim(n) => {
                        while let Some(&sc) = bytes.get(i) {
                            if is_dsn_delim(sc) {
                                break;
                            }
                            i += 1;
                            if sc == quote {
                                while let Some(&ic) = bytes.get(i) {
                                    i += 1;
                                    if ic == quote {
                                        break;
                                    }
                                }
                            }
                        }
                        break;
                    }
                    _ => break,
                }
            }
            continue;
        }
        while i < bytes.len() && !is_dsn_delim(bytes[i]) {
            i += 1;
        }
    }
}

fn find_matching_close_paren(s: &str, open_idx: usize) -> Option<usize> {
    if s.as_bytes().get(open_idx) != Some(&b'(') {
        return None;
    }
    let quote = detect_dsn_string_quote(s);
    let mut found = None;
    scan_specctra_outer(&s[open_idx..], quote, |rel_idx, ch, depth| {
        if ch == b')' && depth == 0 {
            found = Some(open_idx + rel_idx);
            return false;
        }
        true
    });
    found
}

fn find_form_outside_strings(s: &str, kw: &str, quote: u8, from_end: bool) -> Option<usize> {
    let kw = kw.trim_start_matches('(');
    let bytes = s.as_bytes();
    let mut found = None;
    scan_specctra_outer(s, quote, |idx, ch, _depth| {
        if ch == b'(' && s[idx + 1..].starts_with(kw) {
            let after = bytes.get(idx + 1 + kw.len()).copied();
            if after.is_some_and(|c| c.is_ascii_whitespace() || c == b'(' || c == b')') {
                found = Some(idx);
                if !from_end {
                    return false;
                }
            }
        }
        true
    });
    found
}

fn find_first_open_paren_outside_strings(s: &str, quote: u8) -> Option<usize> {
    let mut found = None;
    scan_specctra_outer(s, quote, |idx, ch, _depth| {
        if ch == b'(' {
            found = Some(idx);
            return false;
        }
        true
    });
    found
}

fn tokenize_dsn_atoms(s: &str) -> Vec<String> {
    let bytes = s.as_bytes();
    let quote = b'"';
    let mut tokens = Vec::new();
    let mut i = 0usize;
    while i < bytes.len() {
        while i < bytes.len() && bytes[i].is_ascii_whitespace() {
            i += 1;
        }
        if i >= bytes.len() {
            break;
        }
        let start = i;
        if bytes[i] == quote {
            i += 1;
            while i < bytes.len() {
                let c = bytes[i];
                i += 1;
                if c != quote {
                    continue;
                }
                match bytes.get(i) {
                    Some(&n) if n == quote => continue,
                    Some(&n) if !is_dsn_delim(n) => {
                        while let Some(&sc) = bytes.get(i) {
                            if is_dsn_delim(sc) {
                                break;
                            }
                            i += 1;
                            if sc == quote {
                                while let Some(&ic) = bytes.get(i) {
                                    i += 1;
                                    if ic == quote {
                                        break;
                                    }
                                }
                            }
                        }
                        break;
                    }
                    _ => break,
                }
            }
            tokens.push(s[start..i].to_string());
        } else {
            while i < bytes.len() && !is_dsn_delim(bytes[i]) {
                i += 1;
            }
            if i == start {
                i += 1;
            }
            tokens.push(s[start..i].to_string());
        }
    }
    tokens
}

fn unquote_dsn_token(tok: &str) -> String {
    let t = tok.trim();
    if t.len() >= 2 && t.starts_with('"') && t.ends_with('"') {
        t[1..t.len() - 1].to_string()
    } else {
        t.to_string()
    }
}

/// Partitions `(class ...)` declarations inside `(network ...)` so that excluded/frozen nets
/// are moved into `(class __ARC_FROZEN ...)` (ignored by `fastroute` via `--router.autorouter.ignore_net_classes=__ARC_FROZEN`),
/// and marks existing `(wiring ...)` items as `(type protect)` so pre-routed copper is never ripped up.
fn apply_selective_net_freezing_to_dsn(
    dsn: &str,
    include_set: &HashSet<String>,
    exclude_set: &HashSet<String>,
) -> String {
    if include_set.is_empty() && exclude_set.is_empty() {
        return dsn.to_string();
    }
    let quote = detect_dsn_string_quote(dsn);
    let mut out = dsn.to_string();

    if let Some(w_start) = find_form_outside_strings(&out, "wiring", quote, true) {
        if let Some(w_end) = find_matching_close_paren(&out, w_start) {
            let wiring_block = out[w_start..=w_end].replace("(type route)", "(type protect)");
            out.replace_range(w_start..=w_end, &wiring_block);
        }
    }

    let Some(net_start) = find_form_outside_strings(&out, "network", quote, false) else {
        return out;
    };
    let Some(net_end) = find_matching_close_paren(&out, net_start) else {
        return out;
    };
    let net_block = &out[net_start..=net_end];
    let mut frozen_tokens: Vec<String> = Vec::new();
    let mut frozen_seen: HashSet<String> = HashSet::new();
    let mut first_class_tail: Option<String> = None;
    let mut new_net_block = String::with_capacity(net_block.len() + 256);
    let mut cursor = 0usize;

    while cursor < net_block.len() {
        if let Some(rel_cls) = find_form_outside_strings(&net_block[cursor..], "class", quote, false) {
            let cls_start = cursor + rel_cls;
            new_net_block.push_str(&net_block[cursor..cls_start]);
            if let Some(cls_end) = find_matching_close_paren(net_block, cls_start) {
                let cls_str = &net_block[cls_start..=cls_end];
                let head_end = "(".len() + "class".len();
                let inner = cls_str[head_end..cls_str.len() - 1].trim_start();
                let child_pos = find_first_open_paren_outside_strings(inner, quote).unwrap_or(inner.len());
                let header_part = &inner[..child_pos];
                let tail_part = &inner[child_pos..];
                let atoms = tokenize_dsn_atoms(header_part);
                if let Some(class_name_tok) = atoms.first() {
                    if first_class_tail.is_none() && !tail_part.trim().is_empty() {
                        first_class_tail = Some(tail_part.to_string());
                    }
                    let mut active_toks = Vec::new();
                    for tok in atoms.iter().skip(1) {
                        let raw_upper = unquote_dsn_token(tok).trim().to_ascii_uppercase();
                        let bare_upper = raw_upper.trim_start_matches('/').to_string();
                        let in_inc = include_set.contains(&raw_upper) || include_set.contains(&bare_upper);
                        let in_exc = exclude_set.contains(&raw_upper) || exclude_set.contains(&bare_upper);
                        let is_frozen = (!include_set.is_empty() && !in_inc) || in_exc;
                        if is_frozen {
                            if frozen_seen.insert(raw_upper) {
                                frozen_tokens.push(tok.clone());
                            }
                        } else {
                            active_toks.push(tok.clone());
                        }
                    }
                    if !active_toks.is_empty() {
                        new_net_block.push_str(&format!(
                            "(class {} {}\n      {})",
                            class_name_tok,
                            active_toks.join(" "),
                            tail_part.trim_start()
                        ));
                    }
                } else {
                    new_net_block.push_str(cls_str);
                }
                cursor = cls_end + 1;
                continue;
            }
        }
        new_net_block.push_str(&net_block[cursor..]);
        break;
    }

    if !frozen_tokens.is_empty() {
        let default_tail = first_class_tail.unwrap_or_else(|| {
            "(circuit (use_via \"Via[0-1]_600:300_um\")) (rule (width 200) (clearance 200))".to_string()
        });
        let frozen_cls = format!(
            "\n    (class __ARC_FROZEN {}\n      {}\n    )",
            frozen_tokens.join(" "),
            default_tail.trim()
        );
        if let Some(last_close) = new_net_block.rfind(')') {
            new_net_block.insert_str(last_close, &frozen_cls);
        }
    }

    out.replace_range(net_start..=net_end, &new_net_block);
    out
}

/// Freezes excluded/untouched net tracks as `(type protect)` in `(wiring ...)` and partitions
/// frozen nets into `(class __ARC_FROZEN ...)`, grows circular mounting-hole keepouts,
/// and emits keepout rule areas & Edge.Cuts circle keepouts before running embedded `fastroute`.
/// Splits fine-pitch power nets (nets touching pads with pitch < 1.30mm / edge gap < 0.30mm)
/// out of wide `Power_Rail` / `Power_HighCurrent` Specctra DSN `(class ...)` blocks into a
/// pad-safe `Power_FinePitch` class (width 250um, clearance 150um). Without this, a 600um-800um
/// wide trace with 200um-250um clearance physically cannot exit a 0.50mm-pitch QFN/LQFP pad.
fn apply_fine_pitch_power_dsn_patch(dsn_raw: &str, board: &PcbBoard) -> String {
    let profile = crate::pcb::netclass_rules::build_default_profile();
    let empty_diff = std::collections::HashSet::new();
    let rules = crate::pcb::netclass_rules::resolve_board_net_rules(board, &profile, None, &empty_diff);
    let mut fp_nets_upper: std::collections::HashSet<String> = std::collections::HashSet::new();
    let mut min_w_um: f64 = 250.0;
    let mut min_clr_um: f64 = 150.0;
    for r in rules.values() {
        if r.class_name == crate::pcb::netclass_rules::CLASS_POWER_FINE_PITCH {
            let u = r.net_name.trim().to_ascii_uppercase();
            if !u.is_empty() {
                fp_nets_upper.insert(u.clone());
                fp_nets_upper.insert(u.trim_start_matches('/').to_string());
                min_w_um = min_w_um.min((r.neckdown_width_mm * 1000.0).clamp(180.0, 260.0));
                min_clr_um = min_clr_um.min((r.clearance_mm * 1000.0).clamp(150.0, 160.0));
            }
        }
    }
    if fp_nets_upper.is_empty() {
        return dsn_raw.to_string();
    }
    let Some(net_pos) = dsn_raw.find("(network") else {
        return dsn_raw.to_string();
    };
    let net_end = find_matching_close_paren(dsn_raw, net_pos).map(|i| i + 1).unwrap_or(dsn_raw.len());
    let net_sec = &dsn_raw[net_pos..net_end];

    // Pick the smallest already-declared via padstack name from `(structure ... (via "..."))`
    let mut fallback_via = String::new();
    if let Some(sp) = dsn_raw.find("(structure") {
        let se = find_matching_close_paren(dsn_raw, sp).map(|i| i + 1).unwrap_or(dsn_raw.len());
        let ssec = &dsn_raw[sp..se];
        if let Some(vp) = ssec.find("(via ") {
            let ve = find_matching_close_paren(ssec, vp).map(|i| i + 1).unwrap_or(ssec.len());
            let vline = &ssec[vp + 5..ve.saturating_sub(1)];
            let mut best_um = f64::INFINITY;
            for tok in vline.split_whitespace() {
                let clean = tok.trim_matches('"');
                if clean.is_empty() { continue; }
                let dia = clean
                    .split('_')
                    .find_map(|part| part.split(':').next()?.parse::<f64>().ok())
                    .unwrap_or(9999.0);
                if dia >= 500.0 && dia < best_um {
                    best_um = dia;
                    fallback_via = clean.to_string();
                } else if fallback_via.is_empty() {
                    fallback_via = clean.to_string();
                }
            }
        }
    }

    let mut moved_tokens: Vec<String> = Vec::new();
    let mut moved_upper: std::collections::HashSet<String> = std::collections::HashSet::new();
    let mut rebuilt_net = String::with_capacity(net_sec.len() + 256);
    let mut cursor = 0usize;
    let bytes = net_sec.as_bytes();

    while cursor < net_sec.len() {
        if let Some(rel_cls) = net_sec[cursor..].find("(class ") {
            let cls_start = cursor + rel_cls;
            let Some(cls_end) = find_matching_close_paren(net_sec, cls_start).map(|i| i + 1) else {
                rebuilt_net.push_str(&net_sec[cursor..]);
                cursor = net_sec.len();
                break;
            };
            rebuilt_net.push_str(&net_sec[cursor..cls_start]);
            let cls_block = &net_sec[cls_start..cls_end];
            // Parse class header tokens until first nested '(' (circuit/rule)
            let after_kw = cls_start + "(class ".len();
            let first_sub_rel = cls_block["(class ".len()..].find('(');
            let header_end_in_block = first_sub_rel
                .map(|r| "(class ".len() + r)
                .unwrap_or(cls_block.len().saturating_sub(1));
            let header_str = &cls_block["(class ".len()..header_end_in_block];
            // Tokenize respecting double quotes
            let mut toks: Vec<String> = Vec::new();
            let mut i = 0usize;
            let hb = header_str.as_bytes();
            while i < hb.len() {
                while i < hb.len() && hb[i].is_ascii_whitespace() { i += 1; }
                if i >= hb.len() { break; }
                if hb[i] == b'"' {
                    let st = i;
                    i += 1;
                    while i < hb.len() && hb[i] != b'"' { i += 1; }
                    if i < hb.len() { i += 1; }
                    toks.push(header_str[st..i].to_string());
                } else {
                    let st = i;
                    while i < hb.len() && !hb[i].is_ascii_whitespace() { i += 1; }
                    toks.push(header_str[st..i].to_string());
                }
            }
            let cls_name = toks.first().map(|s| s.trim_matches('"')).unwrap_or("");
            let is_wide_power = cls_name.eq_ignore_ascii_case("Power_Rail")
                || cls_name.eq_ignore_ascii_case("Power_HighCurrent");
            if is_wide_power && toks.len() > 1 {
                let mut kept: Vec<String> = vec![toks[0].clone()];
                let mut removed_any = false;
                for tok in toks.iter().skip(1) {
                    let unq = tok.trim_matches('"').trim();
                    let u = unq.to_ascii_uppercase();
                    let b = u.trim_start_matches('/').to_string();
                    if fp_nets_upper.contains(&u) || fp_nets_upper.contains(&b) {
                        removed_any = true;
                        if moved_upper.insert(u) {
                            moved_tokens.push(tok.clone());
                        }
                    } else {
                        kept.push(tok.clone());
                    }
                }
                if removed_any {
                    if kept.len() > 1 {
                        rebuilt_net.push_str("(class ");
                        rebuilt_net.push_str(&kept.join(" "));
                        rebuilt_net.push('\n');
                        rebuilt_net.push_str("      ");
                        rebuilt_net.push_str(&cls_block[header_end_in_block..]);
                    }
                } else {
                    rebuilt_net.push_str(cls_block);
                }
            } else {
                let _ = after_kw;
                rebuilt_net.push_str(cls_block);
            }
            cursor = cls_end;
        } else {
            rebuilt_net.push_str(&net_sec[cursor..]);
            cursor = net_sec.len();
        }
    }
    let _ = bytes;
    if moved_tokens.is_empty() {
        return dsn_raw.to_string();
    }
    // Insert new `(class Power_FinePitch ...)` just before closing `)` of `(network ...)`
    if let Some(close_idx) = rebuilt_net.rfind(')') {
        let mut fp_cls = format!("\n    (class Power_FinePitch {}", moved_tokens.join(" "));
        if !fallback_via.is_empty() {
            fp_cls.push_str(&format!("\n      (circuit\n        (use_via \"{}\")\n      )", fallback_via));
        }
        fp_cls.push_str(&format!(
            "\n      (rule\n        (width {:.0})\n        (clearance {:.0})\n      )\n    )\n  ",
            min_w_um.round(),
            min_clr_um.round()
        ));
        rebuilt_net.insert_str(close_idx, &fp_cls);
    }
    let mut final_dsn = String::with_capacity(dsn_raw.len() + 256);
    final_dsn.push_str(&dsn_raw[..net_pos]);
    final_dsn.push_str(&rebuilt_net);
    final_dsn.push_str(&dsn_raw[net_end..]);
    final_dsn
}


fn promote_gnd_internal_plane_layer(dsn_raw: &str, board: &PcbBoard) -> String {
    let cu_count = board
        .layers
        .iter()
        .filter(|l| l.canonical_name.ends_with(".Cu"))
        .count();
    if cu_count < 4 {
        return dsn_raw.to_string();
    }
    // Preserve signal routing on In1.Cu if an existing board already has tracks routed there.
    if board.segments.iter().any(|s| s.layer == "In1.Cu") {
        return dsn_raw.to_string();
    }
    let quote = detect_dsn_string_quote(dsn_raw);
    let Some(struct_pos) = find_form_outside_strings(dsn_raw, "structure", quote, false) else {
        return dsn_raw.to_string();
    };
    let Some(struct_end) = find_matching_close_paren(dsn_raw, struct_pos) else {
        return dsn_raw.to_string();
    };
    let struct_sec = &dsn_raw[struct_pos..struct_end];
    if struct_sec.contains("(type power)") || struct_sec.contains("(plane ") {
        return dsn_raw.to_string();
    }

    // Count pads per net so we only bind a real primary ground net (>= 4 pads) to In1.Cu.
    let mut net_pads: HashMap<u32, usize> = HashMap::new();
    for fp in &board.footprints {
        for pad in &fp.pads {
            if pad.net_id > 0 {
                *net_pads.entry(pad.net_id).or_insert(0) += 1;
            }
        }
    }
    let mut best_gnd: Option<(u8, usize, String)> = None;
    for (nid, &cnt) in &net_pads {
        if cnt < 4 {
            continue;
        }
        let Some(net) = board.nets.get(nid) else { continue };
        let canon = net.name.trim().trim_start_matches('/').to_ascii_uppercase();
        let prio = match canon.as_str() {
            "GND" => 3,
            "DGND" | "AGND" | "PGND" => 2,
            "VSS" => 1,
            _ => 0,
        };
        if prio == 0 {
            continue;
        }
        if best_gnd.as_ref().map_or(true, |&(bp, bc, _)| (prio, cnt) > (bp, bc)) {
            best_gnd = Some((prio, cnt, net.name.trim().to_string()));
        }
    }
    let Some((_, _, gnd_board_name)) = best_gnd else {
        return dsn_raw.to_string();
    };

    // Match the exact net atom as exported in (network (net ...)) so fr-dsn matches identically.
    let mut gnd_dsn_tok = if gnd_board_name.chars().any(|c| c.is_ascii_whitespace() || matches!(c, '/' | '+' | '-' | '(' | ')')) {
        format!(r#""{}""#, gnd_board_name.replace('"', r#"\""#))
    } else {
        gnd_board_name.clone()
    };
    if let Some(net_sec_pos) = find_form_outside_strings(dsn_raw, "network", quote, false) {
        if let Some(net_sec_end) = find_matching_close_paren(dsn_raw, net_sec_pos) {
            let net_sec = &dsn_raw[net_sec_pos..net_sec_end];
            let target_canon = gnd_board_name.trim_start_matches('/').to_ascii_uppercase();
            let mut cursor = 0usize;
            while let Some(rel) = net_sec[cursor..].find("(net ") {
                let p = cursor + rel + 5;
                let rest = net_sec[p..].trim_start();
                let tok = if let Some(after_q) = rest.strip_prefix('"') {
                    after_q.find('"').map(|e| format!(r#""{}""#, &after_q[..e]))
                } else {
                    let e = rest.find(|c: char| c.is_ascii_whitespace() || c == '(' || c == ')').unwrap_or(rest.len());
                    (e > 0).then(|| rest[..e].to_string())
                };
                if let Some(t) = tok {
                    let unq = t.trim_matches('"').trim_start_matches('/').to_ascii_uppercase();
                    if unq == target_canon {
                        gnd_dsn_tok = t;
                        break;
                    }
                }
                cursor = p;
            }
        }
    }

    let layer_needle = if struct_sec.contains("(layer In1.Cu") {
        "(layer In1.Cu"
    } else if struct_sec.contains(r#"(layer "In1.Cu""#) {
        r#"(layer "In1.Cu""#
    } else {
        return dsn_raw.to_string();
    };
    let Some(l_rel) = struct_sec.find(layer_needle) else {
        return dsn_raw.to_string();
    };
    let l_abs = struct_pos + l_rel;
    let Some(l_end) = find_matching_close_paren(dsn_raw, l_abs) else {
        return dsn_raw.to_string();
    };
    let l_block = &dsn_raw[l_abs..l_end];
    if !l_block.contains("(type signal)") {
        return dsn_raw.to_string();
    }
    let replaced_layer = l_block.replacen(
        "(type signal)",
        &format!("(type power)\n      (use_net {})", gnd_dsn_tok),
        1,
    );
    let mut out = String::with_capacity(dsn_raw.len() + 64);
    out.push_str(&dsn_raw[..l_abs]);
    out.push_str(&replaced_layer);
    out.push_str(&dsn_raw[l_end..]);
    out
}

pub fn preprocess_specctra_dsn(
    dsn_raw: &str,
    board: &PcbBoard,
    opts: &DsnPatchOptions,
) -> Result<String, String> {
    validate_specctra_dsn_parens(dsn_raw)?;
    let has_circle_cuts = board.edge_cuts.iter().any(|e| e.kind == "circle");
    let has_keepout_zones = board.zones.iter().any(|z| z.is_keepout && z.outline_pts.len() >= 3);
    let mut out = if opts.hole_keepout_margin_mm > 0.0 {
        grow_dsn_hole_keepouts(dsn_raw, opts.hole_keepout_margin_mm)
    } else {
        dsn_raw.to_string()
    };
    out = apply_fine_pitch_power_dsn_patch(&out, board);
    out = promote_gnd_internal_plane_layer(&out, board);

    let mut include_set: HashSet<String> = HashSet::new();
    for s in &opts.route_nets {
        let u = s.trim().to_ascii_uppercase();
        if !u.is_empty() {
            let b = u.trim_start_matches('/').to_string();
            include_set.insert(u);
            include_set.insert(b);
        }
    }
    let mut exclude_set: HashSet<String> = HashSet::new();
    for s in &opts.exclude_nets {
        let u = s.trim().to_ascii_uppercase();
        if !u.is_empty() {
            let b = u.trim_start_matches('/').to_string();
            exclude_set.insert(u);
            exclude_set.insert(b);
        }
    }
    let mut frozen_keepouts = String::new();

    if !include_set.is_empty() || !exclude_set.is_empty() {
        out = apply_selective_net_freezing_to_dsn(&out, &include_set, &exclude_set);
    }
    if has_circle_cuts {
        for e in &board.edge_cuts {
            if e.kind == "circle" {
                let r = e.start.dist(e.end).max(0.5);
                let cx = e.start.x * 1000.0;
                let cy = -e.start.y * 1000.0;
                let rad_um = (r + opts.hole_keepout_margin_mm.max(0.3)) * 1000.0;
                frozen_keepouts.push_str(&format!(
                    "    (keepout (circle signal {:.0} {:.0} {:.0}))\n",
                    rad_um * 2.0, cx, cy
                ));
            }
        }
    }
    if has_keepout_zones {
        let mut board_copper_layers: Vec<String> = board
            .layers
            .iter()
            .map(|l| l.canonical_name.clone())
            .filter(|ln| ln.ends_with(".Cu"))
            .collect();
        if board_copper_layers.is_empty() {
            board_copper_layers = vec!["F.Cu".to_string(), "B.Cu".to_string()];
        }
        for z in board.zones.iter().filter(|z| {
            z.is_keepout && z.outline_pts.len() >= 3 && !z.uuid.starts_with("fp_keepout_")
        }) {
            let kind = if z.keepout_no_tracks && !z.keepout_no_vias {
                "wire_keepout"
            } else if z.keepout_no_vias && !z.keepout_no_tracks {
                "via_keepout"
            } else {
                "keepout"
            };
            let coords: String = z
                .outline_pts
                .iter()
                .map(|p| format!("{:.0} {:.0}", p.x * 1000.0, -p.y * 1000.0))
                .collect::<Vec<_>>()
                .join(" ");
            let target_layers: Vec<String> = match z.layer.trim() {
                "" | "*.Cu" | "signal" => board_copper_layers.clone(),
                "F&B.Cu" => vec!["F.Cu".to_string(), "B.Cu".to_string()],
                other => vec![other.to_string()],
            };
            for layer_name in target_layers {
                frozen_keepouts.push_str(&format!(
                    "    ({} \"\" (polygon {} 0 {}))\n",
                    kind, layer_name, coords
                ));
            }
        }
    }

    if !frozen_keepouts.is_empty() {
        if let Some(pos) = out.find("(structure") {
            if let Some(nl) = out[pos..].find('\n') {
                out.insert_str(pos + nl + 1, &frozen_keepouts);
            }
        }
    }
    validate_specctra_dsn_parens(&out)?;
    Ok(out)
}

fn dsn_quote_token(s: &str) -> String {
    if s.is_empty()
        || s.chars().any(|c| {
            c.is_ascii_whitespace()
                || matches!(c, '(' | ')' | '"' | '/' | '+' | '-' | ';' | '~' | '{' | '}' | ':' | '[' | ']')
        })
    {
        format!("\"{}\"", s.replace('"', "\"\""))
    } else {
        s.to_string()
    }
}

fn dsn_sanitize_pin_name(raw: &str, pad_idx: usize) -> String {
    let mut s: String = raw
        .trim()
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '_' { c } else { '_' })
        .collect();
    if s.is_empty() {
        s = format!("P{}", pad_idx + 1);
    }
    s
}

fn dsn_pin_ref_token(fp_ref: &str, pin_name: &str) -> String {
    let needs_quote = fp_ref.is_empty()
        || fp_ref.chars().any(|c| {
            c.is_ascii_whitespace()
                || matches!(c, '-' | '(' | ')' | '"' | '/' | '+' | ';')
        });
    if needs_quote {
        format!("\"{}\"-{}", fp_ref.replace('"', "\"\""), pin_name)
    } else {
        format!("{}-{}", fp_ref, pin_name)
    }
}

/// Pure-Rust Specctra DSN exporter for standalone mode (zero KiCad/Python dependency).
pub fn export_specctra_dsn_pure_rust(
    pcb_path: &std::path::Path,
    dsn_path: &std::path::Path,
) -> Result<(), String> {
    let raw = std::fs::read_to_string(pcb_path)
        .map_err(|e| format!("Failed reading PCB {}: {e}", pcb_path.display()))?;
    let ast = crate::pcb::sexpr::parse_sexpr(&raw).map_err(|e| e.to_string())?;
    let board = PcbBoard::from_ast(&ast).map_err(|e| e.to_string())?;

    let mut copper_layers: Vec<(i32, String)> = board
        .layers
        .iter()
        .filter(|l| l.canonical_name.ends_with(".Cu"))
        .map(|l| (l.ordinal, l.canonical_name.clone()))
        .collect();
    copper_layers.sort_by_key(|(ord, _)| *ord);
    let copper_names: Vec<String> = if copper_layers.is_empty() {
        vec!["F.Cu".to_string(), "B.Cu".to_string()]
    } else {
        copper_layers.into_iter().map(|(_, n)| n).collect()
    };
    let last_cu_idx = copper_names.len().saturating_sub(1);
    let via_ps = format!("Via[0-{last_cu_idx}]_600:300_um");

    let outline_audit = crate::pcb::geometry::BoardGeometryEngine::audit_board_outline(&board);
    let bb = outline_audit.bounding_box;
    let (min_x, min_y, max_x, max_y) = if bb.max_x.is_finite() && bb.min_x.is_finite() && bb.max_x > bb.min_x + 1.0 && bb.max_y > bb.min_y + 1.0 {
        (bb.min_x, bb.min_y, bb.max_x, bb.max_y)
    } else {
        let mut x0 = f64::INFINITY;
        let mut y0 = f64::INFINITY;
        let mut x1 = f64::NEG_INFINITY;
        let mut y1 = f64::NEG_INFINITY;
        for fp in &board.footprints {
            x0 = x0.min(fp.x - 5.0);
            y0 = y0.min(fp.y - 5.0);
            x1 = x1.max(fp.x + 5.0);
            y1 = y1.max(fp.y + 5.0);
        }
        if x0.is_finite() && x1 > x0 + 1.0 && y1 > y0 + 1.0 {
            (x0, y0, x1, y1)
        } else {
            (0.0, 0.0, 60.0, 45.0)
        }
    };

    let mut dsn = String::with_capacity(64 * 1024);
    dsn.push_str("(pcb \"board.dsn\"\n");
    dsn.push_str("  (parser\n    (string_quote \")\n    (space_in_quoted_tokens on)\n    (host_cad \"KiCad's Pcbnew\")\n    (host_version \"8.0\")\n  )\n");
    dsn.push_str("  (resolution um 10)\n  (unit um)\n");

    dsn.push_str("  (structure\n");
    for (idx, lname) in copper_names.iter().enumerate() {
        dsn.push_str(&format!(
            "    (layer {lname}\n      (type signal)\n      (property\n        (index {idx})\n      )\n    )\n"
        ));
    }
    let (bx1, by1, bx2, by2) = (min_x * 1000.0, -min_y * 1000.0, max_x * 1000.0, -max_y * 1000.0);
    dsn.push_str(&format!(
        "    (boundary\n      (path pcb 0 {bx1:.1} {by1:.1} {bx2:.1} {by1:.1} {bx2:.1} {by2:.1} {bx1:.1} {by2:.1} {bx1:.1} {by1:.1})\n    )\n"
    ));

    for fp in &board.footprints {
        for pad in &fp.pads {
            if pad.pad_type == "np_thru_hole" {
                let wc = fp.world_pad_center(pad);
                let diam_mm = pad.drill_diameter.unwrap_or_else(|| pad.width.max(pad.height)).max(0.5);
                let diam_um = (diam_mm + 0.40) * 1000.0;
                dsn.push_str(&format!(
                    "    (keepout \"\" (circle signal {diam_um:.1} {:.1} {:.1}))\n",
                    wc.x * 1000.0, -wc.y * 1000.0
                ));
            }
        }
    }

    for z in board.zones.iter().filter(|z| {
        z.is_keepout && z.outline_pts.len() >= 3 && z.uuid.starts_with("fp_keepout_")
    }) {
        let kind = if z.keepout_no_tracks && !z.keepout_no_vias {
            "wire_keepout"
        } else if z.keepout_no_vias && !z.keepout_no_tracks {
            "via_keepout"
        } else {
            "keepout"
        };
        let coords: String = z
            .outline_pts
            .iter()
            .map(|p| format!("{:.0} {:.0}", p.x * 1000.0, -p.y * 1000.0))
            .collect::<Vec<_>>()
            .join(" ");
        let target_layers: Vec<String> = match z.layer.trim() {
            "" | "*.Cu" | "signal" => copper_names.clone(),
            "F&B.Cu" => vec!["F.Cu".to_string(), "B.Cu".to_string()],
            other => vec![other.to_string()],
        };
        for layer_name in target_layers {
            dsn.push_str(&format!(
                "    ({kind} \"\" (polygon {layer_name} 0 {coords}))\n"
            ));
        }
    }

    dsn.push_str(&format!("    (via \"{via_ps}\")\n    (control\n      (via_at_smd on)\n    )\n"));
    dsn.push_str("    (rule\n      (width 200)\n      (clearance 200)\n      (clearance 100 (type smd_smd))\n      (clearance 50 (type smd_to_turn_gap))\n    )\n  )\n");

    let mut fp_entries: Vec<(usize, String, &crate::pcb::model::FootprintSemantic)> = Vec::new();
    let mut used_refs: HashSet<String> = HashSet::new();
    for (idx, fp) in board.footprints.iter().enumerate() {
        let base_ref = fp.reference.trim();
        let ref_name = if base_ref.is_empty() {
            format!("REF_{idx}")
        } else if used_refs.contains(base_ref) {
            format!("{base_ref}__{idx}")
        } else {
            base_ref.to_string()
        };
        used_refs.insert(ref_name.clone());
        fp_entries.push((idx, ref_name, fp));
    }

    dsn.push_str("  (placement\n");
    for (idx, ref_name, _) in &fp_entries {
        dsn.push_str(&format!(
            "    (component \"IMG_{idx}\"\n      (place {} 0 0 front 0)\n    )\n",
            dsn_quote_token(ref_name)
        ));
    }
    dsn.push_str("  )\n");

    let mut net_pins: HashMap<u32, Vec<String>> = HashMap::new();
    let mut padstacks_buf = String::with_capacity(32 * 1024);

    dsn.push_str("  (library\n");
    for (fp_idx, ref_name, fp) in &fp_entries {
        dsn.push_str(&format!("    (image \"IMG_{fp_idx}\"\n"));
        let mut seen_pins: HashSet<String> = HashSet::new();
        for (pad_idx, pad) in fp.pads.iter().enumerate() {
            if pad.pad_type == "np_thru_hole" { continue; }
            let base_pin = dsn_sanitize_pin_name(&pad.number, pad_idx);
            let pin_name = if seen_pins.contains(&base_pin) {
                format!("{base_pin}__{pad_idx}")
            } else {
                base_pin
            };
            seen_pins.insert(pin_name.clone());

            let wc = fp.world_pad_center(pad);
            let ps_name = format!("PS_{fp_idx}_{pad_idx}");
            dsn.push_str(&format!(
                "      (pin \"{ps_name}\" {pin_name} {:.1} {:.1})\n",
                wc.x * 1000.0, -wc.y * 1000.0
            ));
            if pad.net_id > 0 {
                net_pins.entry(pad.net_id).or_default().push(dsn_pin_ref_token(ref_name, &pin_name));
            }

            let pad_cu_layers: Vec<&str> = if pad.pad_type == "thru_hole" || pad.layers.iter().any(|l| l == "*.Cu") {
                copper_names.iter().map(|s| s.as_str()).collect()
            } else if pad.layers.iter().any(|l| l == "F&B.Cu") {
                vec!["F.Cu", "B.Cu"]
            } else {
                let matched: Vec<&str> = pad.layers.iter().filter(|l| copper_names.iter().any(|cn| cn == *l)).map(|s| s.as_str()).collect();
                if matched.is_empty() {
                    if fp.layer == "B.Cu" { vec!["B.Cu"] } else { vec!["F.Cu"] }
                } else {
                    matched
                }
            };

            let rad = (-pad.rotation).to_radians();
            let (c, s) = (rad.cos().abs(), rad.sin().abs());
            let rot_w = (pad.width * c + pad.height * s).max(0.10);
            let rot_h = (pad.width * s + pad.height * c).max(0.10);
            let is_circle = pad.shape == "circle" && (rot_w - rot_h).abs() < 0.05;

            padstacks_buf.push_str(&format!("    (padstack \"{ps_name}\"\n"));
            for &layer in &pad_cu_layers {
                if is_circle {
                    let diam_um = (rot_w.max(rot_h) * 1000.0).max(100.0);
                    padstacks_buf.push_str(&format!("      (shape (circle {layer} {diam_um:.1}))\n"));
                } else {
                    let (hw, hh) = ((rot_w * 500.0).max(50.0), (rot_h * 500.0).max(50.0));
                    padstacks_buf.push_str(&format!("      (shape (rect {layer} {:.1} {:.1} {:.1} {:.1}))\n", -hw, -hh, hw, hh));
                }
            }
            padstacks_buf.push_str("      (attach off)\n    )\n");
        }
        dsn.push_str("    )\n");
    }

    dsn.push_str(&padstacks_buf);
    dsn.push_str(&format!("    (padstack \"{via_ps}\"\n"));
    for lname in &copper_names {
        dsn.push_str(&format!("      (shape (circle {lname} 600))\n"));
    }
    dsn.push_str("      (attach off)\n    )\n  )\n");

    dsn.push_str("  (network\n");
    let profile = crate::pcb::netclass_rules::build_default_profile();
    let empty_diff: HashSet<String> = HashSet::new();
    let net_rules = crate::pcb::netclass_rules::resolve_board_net_rules(&board, &profile, None, &empty_diff);

    let mut net_ids: Vec<u32> = board.nets.keys().copied().filter(|&id| id > 0).collect();
    net_ids.sort_unstable();

    let mut class_map: HashMap<String, (f64, f64, Vec<String>)> = HashMap::new();
    for nid in net_ids {
        let Some(ndef) = board.nets.get(&nid) else { continue };
        let nname = ndef.name.trim();
        if nname.is_empty() { continue; }
        let Some(pins) = net_pins.get(&nid) else { continue };
        if pins.len() < 2 { continue; }
        let net_tok = dsn_quote_token(nname);
        dsn.push_str(&format!("    (net {net_tok}\n      (pins {})\n    )\n", pins.join(" ")));

        let (cls_name, w_um, clr_um) = if let Some(rule) = net_rules.get(&nid) {
            let cname = if rule.class_name.eq_ignore_ascii_case("Default") {
                "kicad_default".to_string()
            } else {
                rule.class_name.clone()
            };
            ((cname), (rule.track_width_mm * 1000.0).clamp(180.0, 500.0), (rule.clearance_mm * 1000.0).clamp(150.0, 200.0))
        } else {
            ("kicad_default".to_string(), 200.0, 200.0)
        };
        class_map.entry(cls_name).or_insert_with(|| (w_um, clr_um, Vec::new())).2.push(net_tok);
    }

    dsn.push_str(&format!("    (via \"{via_ps}\" \"{via_ps}\" default)\n"));
    let mut class_keys: Vec<String> = class_map.keys().cloned().collect();
    class_keys.sort();
    for cls_name in class_keys {
        if let Some((w_um, clr_um, ntoks)) = class_map.get(&cls_name) {
            if ntoks.is_empty() { continue; }
            dsn.push_str(&format!(
                "    (class {} {}\n      (circuit\n        (use_via \"{via_ps}\")\n      )\n      (rule\n        (width {:.0})\n        (clearance {:.0})\n      )\n    )\n",
                dsn_quote_token(&cls_name), ntoks.join(" "), w_um.round(), clr_um.round()
            ));
        }
    }
    dsn.push_str("  )\n  (wiring\n");
    for seg in &board.segments {
        if seg.net_id == 0 { continue; }
        let Some(ndef) = board.nets.get(&seg.net_id) else { continue };
        let nname = ndef.name.trim();
        if nname.is_empty() { continue; }
        let w_um = (seg.width * 1000.0).clamp(150.0, 2500.0);
        dsn.push_str(&format!(
            "    (wire\n      (path {} {:.0} {:.1} {:.1} {:.1} {:.1})\n      (net {})\n      (type route)\n    )\n",
            seg.layer, w_um, seg.start.x * 1000.0, -seg.start.y * 1000.0, seg.end.x * 1000.0, -seg.end.y * 1000.0, dsn_quote_token(nname)
        ));
    }
    for via in &board.vias {
        if via.net_id == 0 { continue; }
        let Some(ndef) = board.nets.get(&via.net_id) else { continue };
        let nname = ndef.name.trim();
        if nname.is_empty() { continue; }
        dsn.push_str(&format!(
            "    (via \"{via_ps}\" {:.1} {:.1}\n      (net {})\n      (type route)\n    )\n",
            via.pos.x * 1000.0, -via.pos.y * 1000.0, dsn_quote_token(nname)
        ));
    }
    dsn.push_str("  )\n)\n");

    if let Some(parent) = dsn_path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    std::fs::write(dsn_path, dsn).map_err(|e| format!("Failed writing DSN {}: {e}", dsn_path.display()))
}

/// Pure-Rust Specctra SES importer for standalone mode (zero KiCad/Python dependency).
pub fn import_specctra_ses_pure_rust(
    pcb_path: &std::path::Path,
    ses_path: &std::path::Path,
    output_pcb_path: &std::path::Path,
) -> Result<serde_json::Value, String> {
    use crate::pcb::model::{Point2D, TrackSegmentSemantic, ViaSemantic};
    use fr_dsn::sexpr::Sexpr;

    let raw_pcb = std::fs::read_to_string(pcb_path)
        .map_err(|e| format!("Failed reading PCB {}: {e}", pcb_path.display()))?;
    let ast = crate::pcb::sexpr::parse_sexpr(&raw_pcb).map_err(|e| e.to_string())?;
    let board = PcbBoard::from_ast(&ast).map_err(|e| e.to_string())?;

    let mut copper_layers: Vec<(i32, String)> = board
        .layers
        .iter()
        .filter(|l| l.canonical_name.ends_with(".Cu"))
        .map(|l| (l.ordinal, l.canonical_name.clone()))
        .collect();
    copper_layers.sort_by_key(|(ord, _)| *ord);
    let first_cu = copper_layers.first().map(|(_, n)| n.clone()).unwrap_or_else(|| "F.Cu".to_string());
    let last_cu = copper_layers.last().map(|(_, n)| n.clone()).unwrap_or_else(|| "B.Cu".to_string());

    let mut net_exact: HashMap<String, u32> = HashMap::new();
    let mut net_upper: HashMap<String, u32> = HashMap::new();
    let mut net_bare: HashMap<String, u32> = HashMap::new();
    for (&nid, ndef) in &board.nets {
        if nid == 0 { continue; }
        let nm = ndef.name.trim();
        if nm.is_empty() { continue; }
        net_exact.insert(nm.to_string(), nid);
        let up = nm.to_ascii_uppercase();
        net_upper.insert(up.clone(), nid);
        net_bare.entry(up.trim_start_matches('/').to_string()).or_insert(nid);
    }

    let ses_bytes = std::fs::read(ses_path).map_err(|e| format!("Failed reading SES {}: {e}", ses_path.display()))?;
    let top = fr_dsn::sexpr::parse(&ses_bytes).map_err(|e| format!("Failed parsing SES {}: {e}", ses_path.display()))?;
    let session = top.first().and_then(Sexpr::as_list).filter(|l| l.is("session"))
        .ok_or_else(|| "SES file missing (session ...) root".to_string())?;
    let routes = session.find("routes").ok_or_else(|| "SES file missing (routes ...) section".to_string())?;

    let mut units_per_mm = 10_000.0_f64;
    if let Some(res_list) = routes.find("resolution") {
        let atoms: Vec<_> = res_list.args().iter().filter_map(Sexpr::as_atom).collect();
        if let (Some(u_atom), Some(r_atom)) = (atoms.first(), atoms.get(1)) {
            if let Some(res_val) = r_atom.as_num() {
                let unit_mult = match u_atom.text.to_ascii_lowercase().as_str() {
                    "um" => 1000.0,
                    "mm" => 1.0,
                    "mil" => 1000.0 / 25.4,
                    "inch" => 1.0 / 25.4,
                    _ => 1000.0,
                };
                if res_val > 0.0 { units_per_mm = unit_mult * res_val; }
            }
        }
    }

    let mut segments: Vec<TrackSegmentSemantic> = Vec::new();
    let mut vias: Vec<ViaSemantic> = Vec::new();
    let mut seen_vias: HashSet<(i64, i64, u32)> = HashSet::new();
    let mut seen_segs: HashSet<((i64, i64), (i64, i64), String, u32)> = HashSet::new();

    if let Some(net_out) = routes.find("network_out") {
        for net_list in net_out.sublists() {
            if !net_list.is("net") { continue; }
            let Some(net_name_atom) = net_list.args().first().and_then(Sexpr::as_atom) else { continue };
            let raw_name = net_name_atom.text.trim();
            let up = raw_name.to_ascii_uppercase();
            let bare = up.trim_start_matches('/');
            let Some(&net_id) = net_exact.get(raw_name).or_else(|| net_upper.get(&up)).or_else(|| net_bare.get(bare)) else {
                continue;
            };

            for item in net_list.sublists() {
                if item.is("wire") {
                    for sub in item.sublists() {
                        if !sub.is("path") { continue; }
                        let atoms: Vec<_> = sub.args().iter().filter_map(Sexpr::as_atom).collect();
                        if atoms.len() < 6 { continue; }
                        let layer = atoms[0].text.clone();
                        let width_mm = atoms[1].as_num().map(|w| (w / units_per_mm).clamp(0.15, 2.5)).unwrap_or(0.20);
                        let coords: Vec<f64> = atoms[2..].iter().filter_map(|a| a.as_num()).collect();
                        let pts: Vec<Point2D> = coords.chunks_exact(2).map(|c| Point2D { x: c[0] / units_per_mm, y: -c[1] / units_per_mm }).collect();
                        for pair in pts.windows(2) {
                            let (p1, p2) = (pair[0], pair[1]);
                            if p1.dist(p2) < 0.002 { continue; }
                            let k1 = ((p1.x * 1000.0).round() as i64, (p1.y * 1000.0).round() as i64);
                            let k2 = ((p2.x * 1000.0).round() as i64, (p2.y * 1000.0).round() as i64);
                            let skey = if k1 <= k2 { (k1, k2, layer.clone(), net_id) } else { (k2, k1, layer.clone(), net_id) };
                            if seen_segs.insert(skey) {
                                segments.push(TrackSegmentSemantic {
                                    uuid: uuid::Uuid::new_v4().to_string(),
                                    start: p1, end: p2, width: width_mm, layer: layer.clone(), net_id,
                                });
                            }
                        }
                    }
                } else if item.is("via") {
                    let atoms: Vec<_> = item.args().iter().filter_map(Sexpr::as_atom).collect();
                    if atoms.len() < 3 { continue; }
                    let ps_name = &atoms[0].text;
                    let (Some(vx), Some(vy)) = (atoms[1].as_num(), atoms[2].as_num()) else { continue };
                    let (mx, my) = (vx / units_per_mm, -vy / units_per_mm);
                    let vkey = ((mx * 1000.0).round() as i64, (my * 1000.0).round() as i64, net_id);
                    if !seen_vias.insert(vkey) { continue; }
                    let (mut size_mm, mut drill_mm) = (0.60_f64, 0.30_f64);
                    if let Some(spec) = ps_name.split('_').find(|part| part.contains(':')) {
                        if let Some((d_str, h_str)) = spec.split_once(':') {
                            if let (Ok(d_um), Ok(h_um)) = (d_str.parse::<f64>(), h_str.parse::<f64>()) {
                                if (300.0..=3000.0).contains(&d_um) { size_mm = (d_um / 1000.0).max(0.45); }
                                if (150.0..=2000.0).contains(&h_um) { drill_mm = (h_um / 1000.0).max(0.20).min(size_mm - 0.15); }
                            }
                        }
                    }
                    vias.push(ViaSemantic {
                        uuid: uuid::Uuid::new_v4().to_string(),
                        pos: Point2D { x: mx, y: my },
                        size: size_mm, drill: drill_mm,
                        layers: (first_cu.clone(), last_cu.clone()),
                        net_id, is_tented: false,
                    });
                }
            }
        }
    }

    if pcb_path != output_pcb_path {
        if let Some(parent) = output_pcb_path.parent() { let _ = std::fs::create_dir_all(parent); }
        std::fs::copy(pcb_path, output_pcb_path).map_err(|e| format!("Failed copying PCB: {e}"))?;
    }
    let _ = super::native_router::write_segments_and_vias_to_sexpr(output_pcb_path, &segments, &vias, true, None)?;
    Ok(serde_json::json!({
        "ok": true,
        "data": {
            "pcb_path": output_pcb_path.to_string_lossy(),
            "imported": true,
            "track_count": segments.len() + vias.len(),
            "segments_imported": segments.len(),
            "vias_imported": vias.len(),
            "backend": "pure_rust_ses",
            "requires_independent_drc": true
        }
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_validate_sexpr_parens_and_rules_generation() {
        assert!(validate_sexpr_parens("(pcb \"board.dsn\"\n  (parser\n    (string_quote \")\n    (space_in_quoted_tokens on)\n  )\n  (rule \"OK\" (constraint clearance (min 0.2mm)))\n)").is_ok());
        assert!(validate_sexpr_parens("(version 1)\n(rule \"BAD\" (constraint clearance (min 0.2mm))").is_err());
    }

    #[test]
    fn test_grow_hole_keepouts_expands_circle_radius() {
        let mut pts = Vec::new();
        for i in 0..16 {
            let a = (i as f64) * std::f64::consts::TAU / 16.0;
            pts.push(format!("{:.1} {:.1}", 10000.0 + 1600.0 * a.cos(), -10000.0 + 1600.0 * a.sin()));
        }
        let dsn = format!("  (keepout \"\" (polygon signal 0 {}))\n", pts.join(" "));
        let grown = grow_dsn_hole_keepouts(&dsn, 0.30);
        assert_ne!(grown, dsn);
        assert!(validate_sexpr_parens(&grown).is_ok());
    }

    #[test]
    fn test_selective_freezing_preserves_quoted_parens_and_backslashes() {
        let dsn = concat!(
            "(pcb \"C:\\work\\board\\\"\n",
            "  (parser (string_quote \") (space_in_quoted_tokens on))\n",
            "  (network\n",
            "    (net \"unconnected-(U1-Pad1)\" (pins U1-1))\n",
            "    (net \"SIG_A\" (pins U1-2 R1-1))\n",
            "    (net \"+3V3\" (pins U1-3 C1-1))\n",
            "    (class kicad_default \"unconnected-(U1-Pad1)\" SIG_A \"+3V3\"\n",
            "      (circuit (use_via \"Via[0-1]_600:300_um\")) (rule (width 200) (clearance 200))\n",
            "    )\n",
            "  )\n",
            "  (wiring (wire (path F.Cu 200 1000 1000 2000 1000) (net \"+3V3\") (type route)))\n",
            ")"
        );
        assert!(validate_specctra_dsn_parens(dsn).is_ok());
        let inc: HashSet<String> = ["SIG_A".to_string()].into_iter().collect();
        let exc = HashSet::new();
        let frozen = apply_selective_net_freezing_to_dsn(dsn, &inc, &exc);
        assert!(validate_specctra_dsn_parens(&frozen).is_ok());
        assert!(frozen.contains("(class kicad_default SIG_A"));
        assert!(frozen.contains("__ARC_FROZEN"));
        assert!(frozen.contains("\"unconnected-(U1-Pad1)\""));
        assert!(frozen.contains("(type protect)"));
    }
}

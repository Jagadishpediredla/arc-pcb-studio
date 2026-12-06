//! Pure-Rust Sub-Millisecond Incremental Copper Router for 3D Component Moves.
//! Routes small incremental net batches (1-24 dirty nets) directly on the KiCad S-expression board
//! using clearance-checked 45-degree octilinear doglegs + multi-layer A* search, gated by
//! `IndependentConnectivityValidator` and `verify_board_copper_integrity_with_rules`.
//! Falls back cleanly (`Ok(None)`) to FastRoute on congested multi-net layouts.

use super::incremental_astar::{route_astar_pair, AStarRouteConfig, ForeignPad, ObstacleView};
use crate::pcb::geometry::{point_in_polygon, BoardGeometryEngine, BoundingBox2D};
use crate::pcb::model::{
    FootprintSemantic, PadSemantic, PcbBoard, Point2D, TrackSegmentSemantic, ViaSemantic,
};
use crate::pcb::netclass_pro_sync::load_merged_profile_for_board;
use crate::pcb::netclass_rules::resolve_board_net_rules;
use crate::pcb::sexpr::{parse_sexpr, SExprNode};
use crate::pcb::sexpr_linter_copper::{
    verify_board_copper_integrity_with_rules, MIN_COPPER_CLEARANCE_MM,
};
use crate::pcb::validator_connectivity::IndependentConnectivityValidator;
use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::Write;
use std::path::Path;
use std::time::Instant;

#[derive(Debug, Clone)]
pub struct PureRustIncrementalResult {
    pub routed_segments: usize,
    pub routed_vias: usize,
    pub routed_nets: Vec<String>,
    pub elapsed_ms: u64,
}

#[derive(Clone)]
struct Anchor {
    pos: Point2D,
    layers: Vec<String>,
}

struct DisjointSet {
    parent: Vec<usize>,
}

impl DisjointSet {
    fn new(n: usize) -> Self { Self { parent: (0..n).collect() } }
    fn find(&mut self, mut x: usize) -> usize {
        while self.parent[x] != x {
            self.parent[x] = self.parent[self.parent[x]];
            x = self.parent[x];
        }
        x
    }
    fn union(&mut self, a: usize, b: usize) {
        let ra = self.find(a);
        let rb = self.find(b);
        if ra != rb { self.parent[ra] = rb; }
    }
}

fn canonical_net_upper(s: &str) -> String {
    s.trim().trim_start_matches('/').to_ascii_uppercase()
}

fn collect_copper_layers(board: &PcbBoard) -> Vec<String> {
    let mut layers: Vec<(i32, String)> = board
        .layers
        .iter()
        .filter(|l| l.canonical_name.ends_with(".Cu"))
        .map(|l| (l.ordinal, l.canonical_name.clone()))
        .collect();
    layers.sort_by_key(|(ord, name)| {
        let rank = if name == "F.Cu" { -100 } else if name == "B.Cu" { 10_000 } else { *ord };
        (rank, name.clone())
    });
    let mut out: Vec<String> = Vec::new();
    for (_, name) in layers {
        if !out.contains(&name) { out.push(name); }
    }
    if out.is_empty() { vec!["F.Cu".to_string(), "B.Cu".to_string()] } else { out }
}

fn pad_copper_layers(pad: &PadSemantic, fp: &FootprintSemantic, board_layers: &[String]) -> Vec<String> {
    if pad.pad_type == "thru_hole" || pad.layers.iter().any(|l| l == "*.Cu") {
        return board_layers.to_vec();
    }
    let mut out: Vec<String> = pad.layers.iter().filter(|l| l.ends_with(".Cu")).cloned().collect();
    if out.is_empty() { out.push(fp.layer.clone()); }
    out
}

fn board_routing_bounds(board: &PcbBoard) -> BoundingBox2D {
    let audit = BoardGeometryEngine::audit_board_outline(board);
    if audit.bounding_box.width() > 2.0 && audit.bounding_box.height() > 2.0 {
        return BoundingBox2D {
            min_x: audit.bounding_box.min_x + 0.30,
            min_y: audit.bounding_box.min_y + 0.30,
            max_x: audit.bounding_box.max_x - 0.30,
            max_y: audit.bounding_box.max_y - 0.30,
        };
    }
    let (mut x0, mut y0, mut x1, mut y1) = (f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY);
    for fp in &board.footprints {
        x0 = x0.min(fp.x - 5.0);
        y0 = y0.min(fp.y - 5.0);
        x1 = x1.max(fp.x + 5.0);
        y1 = y1.max(fp.y + 5.0);
    }
    if x0.is_finite() {
        BoundingBox2D { min_x: x0, min_y: y0, max_x: x1, max_y: y1 }
    } else {
        BoundingBox2D { min_x: -100.0, min_y: -100.0, max_x: 200.0, max_y: 200.0 }
    }
}

fn append_copper_sexpr(ast: &mut SExprNode, segments: &[TrackSegmentSemantic], vias: &[ViaSemantic]) -> Result<(), String> {
    let items = ast.children_mut().ok_or_else(|| "PCB root is not an S-expression list".to_string())?;
    for seg in segments {
        items.push(SExprNode::List(vec![
            SExprNode::Atom("segment".into()),
            SExprNode::List(vec![SExprNode::Atom("start".into()), SExprNode::Atom(format!("{:.4}", seg.start.x)), SExprNode::Atom(format!("{:.4}", seg.start.y))]),
            SExprNode::List(vec![SExprNode::Atom("end".into()), SExprNode::Atom(format!("{:.4}", seg.end.x)), SExprNode::Atom(format!("{:.4}", seg.end.y))]),
            SExprNode::List(vec![SExprNode::Atom("width".into()), SExprNode::Atom(format!("{:.4}", seg.width))]),
            SExprNode::List(vec![SExprNode::Atom("layer".into()), SExprNode::Quoted(seg.layer.clone())]),
            SExprNode::List(vec![SExprNode::Atom("net".into()), SExprNode::Atom(seg.net_id.to_string())]),
            SExprNode::List(vec![SExprNode::Atom("uuid".into()), SExprNode::Quoted(seg.uuid.clone())]),
        ]));
    }
    for via in vias {
        items.push(SExprNode::List(vec![
            SExprNode::Atom("via".into()),
            SExprNode::List(vec![SExprNode::Atom("at".into()), SExprNode::Atom(format!("{:.4}", via.pos.x)), SExprNode::Atom(format!("{:.4}", via.pos.y))]),
            SExprNode::List(vec![SExprNode::Atom("size".into()), SExprNode::Atom(format!("{:.4}", via.size))]),
            SExprNode::List(vec![SExprNode::Atom("drill".into()), SExprNode::Atom(format!("{:.4}", via.drill))]),
            SExprNode::List(vec![SExprNode::Atom("layers".into()), SExprNode::Quoted(via.layers.0.clone()), SExprNode::Quoted(via.layers.1.clone())]),
            SExprNode::List(vec![SExprNode::Atom("net".into()), SExprNode::Atom(via.net_id.to_string())]),
            SExprNode::List(vec![SExprNode::Atom("uuid".into()), SExprNode::Quoted(via.uuid.clone())]),
        ]));
    }
    Ok(())
}

/// Attempts pure-Rust sub-millisecond incremental copper routing for small dirty-net sets.
/// Returns `Ok(Some(res))` only after full `IndependentConnectivityValidator` +
/// `verify_board_copper_integrity_with_rules` verification passes; otherwise returns `Ok(None)`
/// without modifying `board_path` so caller cleanly falls back to FastRoute.
pub fn try_route_incremental_board_file(
    board_path: &Path,
    source_for_rules: &Path,
    route_nets: &[String],
    eff_clearance_mm: f64,
) -> Result<Option<PureRustIncrementalResult>, String> {
    if route_nets.is_empty() || route_nets.len() > 24 {
        return Ok(None);
    }
    let t0 = Instant::now();
    let raw = fs::read_to_string(board_path).map_err(|e| format!("Read PCB failed: {e}"))?;
    let mut ast = parse_sexpr(&raw).map_err(|e| format!("Parse PCB failed: {e}"))?;
    let mut board = PcbBoard::from_ast(&ast)?;

    let dirty_set: HashSet<String> = route_nets.iter().map(|s| canonical_net_upper(s)).filter(|s| !s.is_empty()).collect();
    if dirty_set.is_empty() { return Ok(None); }

    let (profile, pro_json) = load_merged_profile_for_board(source_for_rules, None);
    let empty_diff = HashSet::new();
    let net_rules = resolve_board_net_rules(&board, &profile, pro_json.as_ref(), &empty_diff);
    let mut net_clr_map: HashMap<u32, f64> = HashMap::with_capacity(net_rules.len());
    for (&nid, rule) in &net_rules {
        net_clr_map.insert(nid, rule.clearance_mm.clamp(MIN_COPPER_CLEARANCE_MM, 0.50));
    }

    let board_layers = collect_copper_layers(&board);
    let board_bounds = board_routing_bounds(&board);

    let mut all_foreign_pads: Vec<ForeignPad> = Vec::new();
    for fp in &board.footprints {
        for pad in &fp.pads {
            if pad.pad_type == "np_thru_hole" { continue; }
            let c = fp.world_pad_center(pad);
            let rad = (-pad.rotation).to_radians();
            let pw = pad.width * rad.cos().abs() + pad.height * rad.sin().abs();
            let ph = pad.width * rad.sin().abs() + pad.height * rad.cos().abs();
            let is_tht = pad.pad_type == "thru_hole" || pad.layers.iter().any(|l| l == "*.Cu");
            all_foreign_pads.push(ForeignPad {
                net_id: pad.net_id, center: c, width: pad.width, height: pad.height,
                rotation: pad.rotation, shape: pad.shape.clone(), is_tht,
                layers: pad_copper_layers(pad, fp, &board_layers),
                bbox: BoundingBox2D { min_x: c.x - pw * 0.5, max_x: c.x + pw * 0.5, min_y: c.y - ph * 0.5, max_y: c.y + ph * 0.5 },
            });
        }
    }

    let mut target_nets: Vec<(u32, String)> = board.nets.iter()
        .filter_map(|(&nid, nd)| (nid > 0 && dirty_set.contains(&canonical_net_upper(&nd.name))).then(|| (nid, nd.name.clone())))
        .collect();
    target_nets.sort_by_key(|(nid, _)| *nid);

    let mut new_segments: Vec<TrackSegmentSemantic> = Vec::new();
    let mut new_vias: Vec<ViaSemantic> = Vec::new();
    let mut routed_net_names: Vec<String> = Vec::new();

    let inc_deadline = Some(t0 + std::time::Duration::from_millis(2500));
    for (net_id, net_name) in target_nets {
        let Some((net_segs, net_vias)) = route_single_net_adaptive(
            &mut board,
            net_id,
            &board_layers,
            board_bounds,
            &all_foreign_pads,
            net_rules.get(&net_id),
            net_clr_map.get(&net_id).copied().unwrap_or(eff_clearance_mm),
            false,
            inc_deadline,
        ) else {
            return Ok(None);
        };
        if !net_segs.is_empty() || !net_vias.is_empty() {
            new_segments.extend(net_segs);
            new_vias.extend(net_vias);
            routed_net_names.push(net_name);
        }
    }

    let conn = IndependentConnectivityValidator::validate(&board);
    if conn.unrouted_airwires.iter().any(|u| dirty_set.contains(&canonical_net_upper(&u.net_name))) {
        return Ok(None);
    }
    let audit = verify_board_copper_integrity_with_rules(&board, Some(&net_clr_map));
    let dirty_short_or_fault = audit.violations.iter().any(|v| {
        let touches_dirty = dirty_set.contains(&canonical_net_upper(&v.net_a))
            || dirty_set.contains(&canonical_net_upper(&v.net_b));
        if !touches_dirty { return false; }
        v.kind == "short_circuit" || v.kind == "keepout" || v.kind == "clearance"
    });
    if dirty_short_or_fault { return Ok(None); }

    append_copper_sexpr(&mut ast, &new_segments, &new_vias)?;
    let parent = board_path.parent().unwrap_or_else(|| Path::new("."));
    let mut tmp = tempfile::NamedTempFile::new_in(parent).map_err(|e| e.to_string())?;
    tmp.write_all(ast.serialize_pretty(0).as_bytes()).map_err(|e| e.to_string())?;
    tmp.as_file().sync_all().map_err(|e| e.to_string())?;
    tmp.persist(board_path).map_err(|e| e.to_string())?;

    Ok(Some(PureRustIncrementalResult {
        routed_segments: new_segments.len(),
        routed_vias: new_vias.len(),
        routed_nets: routed_net_names,
        elapsed_ms: t0.elapsed().as_millis() as u64,
    }))
}

/// Routes all disconnected clusters of a single net using our 3-tier adaptive multi-layer A* ladder
/// (standard -> fine-pitch neck-down + aggressive layer hopping -> full-board 0.15mm escape)
/// with Steiner-tree anchor growth so multi-pin nets tap cleanly into existing trunks.
fn route_single_net_adaptive(
    board: &mut PcbBoard,
    net_id: u32,
    board_layers: &[String],
    board_bounds: BoundingBox2D,
    all_foreign_pads: &[ForeignPad],
    rule: Option<&crate::pcb::netclass_rules::ResolvedNetRule>,
    base_clearance: f64,
    allow_partial_commit: bool,
    deadline: Option<Instant>,
) -> Option<(Vec<TrackSegmentSemantic>, Vec<ViaSemantic>)> {
    let mut anchors: Vec<Anchor> = Vec::new();
    let mut pad_reaches: Vec<f64> = Vec::new();
    let mut min_pad_span = f64::INFINITY;

    for fp in &board.footprints {
        for pad in &fp.pads {
            if pad.net_id != net_id || pad.pad_type == "np_thru_hole" { continue; }
            min_pad_span = min_pad_span.min(pad.width.min(pad.height));
            pad_reaches.push(pad.width.max(pad.height) * 0.5 + 0.04);
            anchors.push(Anchor { pos: fp.world_pad_center(pad), layers: pad_copper_layers(pad, fp, board_layers) });
        }
    }
    if anchors.len() < 2 { return Some((Vec::new(), Vec::new())); }
    let n_pads = anchors.len();

    let mut net_seg_pairs: Vec<(usize, usize)> = Vec::new();
    for s in board.segments.iter().filter(|s| s.net_id == net_id) {
        let i0 = anchors.len();
        anchors.push(Anchor { pos: s.start, layers: vec![s.layer.clone()] });
        pad_reaches.push(s.width * 0.5 + 0.03);
        let i1 = anchors.len();
        anchors.push(Anchor { pos: s.end, layers: vec![s.layer.clone()] });
        pad_reaches.push(s.width * 0.5 + 0.03);
        net_seg_pairs.push((i0, i1));
    }
    for v in board.vias.iter().filter(|v| v.net_id == net_id) {
        anchors.push(Anchor { pos: v.pos, layers: board_layers.to_vec() });
        pad_reaches.push(v.size * 0.5 + 0.03);
    }
    let mut dsu = DisjointSet::new(anchors.len());
    for (a, b) in net_seg_pairs { dsu.union(a, b); }
    for i in 0..anchors.len() {
        for j in (i + 1)..anchors.len() {
            if dsu.find(i) == dsu.find(j) { continue; }
            let share = anchors[i].layers.iter().any(|li| anchors[j].layers.iter().any(|lj| li == lj));
            if share && anchors[i].pos.dist(anchors[j].pos) <= pad_reaches[i].max(pad_reaches[j]) {
                dsu.union(i, j);
            }
        }
    }
    for z in board.zones.iter().filter(|z| !z.is_keepout && z.net_id == net_id && !z.filled_polygons.is_empty()) {
        for poly in &z.filled_polygons {
            let mut first_hit: Option<usize> = None;
            for (ai, anc) in anchors.iter().enumerate() {
                if anc.layers.iter().any(|l| l == &z.layer) && point_in_polygon(anc.pos, poly) {
                    if let Some(fh) = first_hit { dsu.union(fh, ai); } else { first_hit = Some(ai); }
                }
            }
        }
    }

    let raw_width = rule.map(|r| r.track_width_mm).unwrap_or(0.20);
    let neck_width = rule.map(|r| r.neckdown_width_mm).unwrap_or(0.18);
    let max_safe_w = if min_pad_span.is_finite() { min_pad_span.max(0.15) } else { 0.35 };
    let trace_width = raw_width.clamp(0.15, max_safe_w.min(0.45));
    let clearance = base_clearance.max(MIN_COPPER_CLEARANCE_MM + 0.008);
    let via_size = rule.map(|r| r.via_diameter_mm).unwrap_or(0.60).clamp(0.55, 0.70);
    let via_drill = rule.map(|r| r.via_drill_mm).unwrap_or(0.30).clamp(0.30, 0.35);

    let tiers: [(f64, f64, f64, f64, f64, AStarRouteConfig); 4] = [
        (
            trace_width,
            via_size,
            via_drill,
            clearance,
            16.0,
            AStarRouteConfig { step_mm: 0.35, allow_vias: board_layers.len() > 1, max_expansions: 12_000, allow_90_turns: false, via_cost_mm: 1.4, deadline },
        ),
        (
            neck_width.min(0.18).max(0.15),
            0.55,
            0.30,
            clearance.min(0.150).max(0.140),
            32.0,
            AStarRouteConfig { step_mm: 0.20, allow_vias: board_layers.len() > 1, max_expansions: 25_000, allow_90_turns: true, via_cost_mm: 0.95, deadline },
        ),
        (
            0.15,
            0.50,
            0.25,
            0.140,
            1_000.0, // full board multi-layer detour aligned to 0.50mm/4 = 0.125mm QFN/USB-C pitch
            AStarRouteConfig { step_mm: 0.125, allow_vias: board_layers.len() > 1, max_expansions: 60_000, allow_90_turns: true, via_cost_mm: 0.65, deadline },
        ),
        (
            0.135,
            0.45,
            0.25,
            0.132,
            1_000.0, // full board fine-pitch QFN/USB-C neck-down + outer-corner & micro-via escape
            AStarRouteConfig { step_mm: 0.10, allow_vias: board_layers.len() > 1, max_expansions: 95_000, allow_90_turns: true, via_cost_mm: 0.45, deadline },
        ),
    ];

    let mut net_segs: Vec<TrackSegmentSemantic> = Vec::new();
    let mut net_vias: Vec<ViaSemantic> = Vec::new();
    let mut failed_pairs: HashSet<(usize, usize)> = HashSet::new();

    loop {
        let mut clusters: HashMap<usize, Vec<usize>> = HashMap::new();
        for pi in 0..n_pads { clusters.entry(dsu.find(pi)).or_default().push(pi); }
        if clusters.len() <= 1 { break; }
        let mut full_clusters: HashMap<usize, Vec<usize>> = clusters.keys().map(|&r| (r, Vec::new())).collect();
        for ai in 0..anchors.len() {
            if let Some(vec) = full_clusters.get_mut(&dsu.find(ai)) { vec.push(ai); }
        }
        let roots: Vec<usize> = full_clusters.keys().copied().collect();
        let mut cand_pairs: Vec<(f64, usize, usize, usize, usize)> = Vec::new();
        for i in 0..roots.len() {
            for j in (i + 1)..roots.len() {
                let (ri, rj) = (roots[i], roots[j]);
                if failed_pairs.contains(&(ri.min(rj), ri.max(rj))) { continue; }
                let mut local_best: Option<(f64, usize, usize)> = None;
                for &a1 in &full_clusters[&ri] {
                    for &a2 in &full_clusters[&rj] {
                        let same_l = anchors[a1].layers.iter().any(|l| anchors[a2].layers.contains(l));
                        let d = anchors[a1].pos.dist(anchors[a2].pos) + if same_l { 0.0 } else { 1.5 };
                        if local_best.map_or(true, |(bd, ..)| d < bd) {
                            local_best = Some((d, a1, a2));
                        }
                    }
                }
                if let Some((d, a1, a2)) = local_best {
                    cand_pairs.push((d, ri, rj, a1, a2));
                }
            }
        }
        if cand_pairs.is_empty() {
            return if allow_partial_commit { Some((net_segs, net_vias)) } else { None };
        }
        cand_pairs.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap_or(std::cmp::Ordering::Equal));

        let mut connected_any = false;
        'cand_loop: for &(_, r_a, r_b, idx_a, idx_b) in cand_pairs.iter().take(6) {
            // Collect up to 3 alternative anchor pairs between these two clusters
            let mut alt_pairs: Vec<(f64, usize, usize)> = vec![(0.0, idx_a, idx_b)];
            for &a1 in full_clusters[&r_a].iter().take(12) {
                for &a2 in full_clusters[&r_b].iter().take(12) {
                    if a1 == idx_a && a2 == idx_b { continue; }
                    alt_pairs.push((anchors[a1].pos.dist(anchors[a2].pos), a1, a2));
                }
            }
            alt_pairs[1..].sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap_or(std::cmp::Ordering::Equal));
            alt_pairs.truncate(3);

            for (tier_i, &(tw, vs, vd, clr, pad_win, mut cfg)) in tiers.iter().enumerate() {
                if let Some(dl) = deadline {
                    let now = Instant::now();
                    if now >= dl { break 'cand_loop; }
                    let rem_tiers = (tiers.len() - tier_i) as u32;
                    let slice = dl.saturating_duration_since(now) / rem_tiers.max(1);
                    cfg.deadline = Some((now + slice.max(std::time::Duration::from_millis(120))).min(dl));
                }
                if let Some(dl) = deadline {
                    if Instant::now() >= dl { break 'cand_loop; }
                }
                for &(_, a1, a2) in &alt_pairs {
                    if let Some(dl) = deadline {
                        if Instant::now() >= dl { break 'cand_loop; }
                    }
                    let (pa, pb) = (anchors[a1].pos, anchors[a2].pos);
                    let window = if pad_win >= 500.0 {
                        board_bounds
                    } else {
                        BoundingBox2D {
                            min_x: pa.x.min(pb.x) - pad_win, min_y: pa.y.min(pb.y) - pad_win,
                            max_x: pa.x.max(pb.x) + pad_win, max_y: pa.y.max(pb.y) + pad_win,
                        }
                    };
                    let obs = ObstacleView::build(board_bounds, window, net_id, all_foreign_pads, &board.segments, &board.vias, board);
                    if let Some((segs, via_pts)) = route_astar_pair(
                        pa, pb, &anchors[a1].layers, &anchors[a2].layers, board_layers,
                        tw, vs, clr, cfg, &obs,
                    ) {
                        for (s_p0, s_p1, layer) in segs {
                            if s_p0.dist(s_p1) < 0.002 { continue; }
                            let seg = TrackSegmentSemantic {
                                uuid: uuid::Uuid::new_v4().to_string(),
                                start: s_p0, end: s_p1, width: tw, layer: layer.clone(), net_id,
                            };
                            board.segments.push(seg.clone());
                            net_segs.push(seg);
                            // Grow Steiner anchors so subsequent pins can tap directly into this trunk
                            let new_idx = anchors.len();
                            anchors.push(Anchor { pos: s_p1, layers: vec![layer] });
                            dsu.parent.push(new_idx);
                            dsu.union(r_a, new_idx);
                        }
                        for vp in via_pts {
                            let via = ViaSemantic {
                                uuid: uuid::Uuid::new_v4().to_string(),
                                pos: vp, size: vs, drill: vd,
                                layers: ("F.Cu".to_string(), "B.Cu".to_string()),
                                net_id, is_tented: false,
                            };
                            board.vias.push(via.clone());
                            net_vias.push(via);
                            let new_idx = anchors.len();
                            anchors.push(Anchor { pos: vp, layers: board_layers.to_vec() });
                            dsu.parent.push(new_idx);
                            dsu.union(r_a, new_idx);
                        }
                        dsu.union(r_a, r_b);
                        connected_any = true;
                        break 'cand_loop;
                    }
                }
            }
            failed_pairs.insert((r_a.min(r_b), r_a.max(r_b)));
        }
        if !connected_any {
            return if allow_partial_commit { Some((net_segs, net_vias)) } else { None };
        }
    }
    Some((net_segs, net_vias))
}

/// Pure-Rust adaptive multi-layer A* airwire rescue pass.
/// Discovers all remaining unrouted airwires on `board_path`, sorts shortest-first, and routes
/// each net with atomic per-net short/clearance verification (never discarding valid routes if
/// another net still requires ECO relief).
pub fn rescue_unrouted_airwires_on_board_file(
    board_path: &Path,
    source_for_rules: &Path,
    eff_clearance_mm: f64,
) -> Result<Option<PureRustIncrementalResult>, String> {
    let t0 = Instant::now();
    let raw = fs::read_to_string(board_path).map_err(|e| format!("Read PCB failed: {e}"))?;
    let mut ast = parse_sexpr(&raw).map_err(|e| format!("Parse PCB failed: {e}"))?;
    let mut board = PcbBoard::from_ast(&ast)?;

    let init_conn = IndependentConnectivityValidator::validate(&board);
    if init_conn.unrouted_airwires.is_empty() {
        return Ok(None);
    }

    // Group unrouted nets and sort shortest-airwire-first
    let mut net_min_dist: HashMap<u32, (f64, String)> = HashMap::new();
    for aw in &init_conn.unrouted_airwires {
        let d = aw.from_pos.dist(aw.to_pos);
        let entry = net_min_dist.entry(aw.net_id).or_insert((d, aw.net_name.clone()));
        if d < entry.0 { entry.0 = d; }
    }
    let board_cu_count = board.layers.iter().filter(|l| l.canonical_name.ends_with(".Cu")).count();
    let has_filled_zones = board.zones.iter().any(|z| !z.is_keepout && !z.filled_polygons.is_empty());
    let mut target_nets: Vec<(f64, u32, String)> = net_min_dist
        .into_iter()
        .filter(|(nid, (_, name))| {
            if *nid == 0 { return false; }
            let nu = canonical_net_upper(name);
            // Before Stage 6 copper flood on 4L+ boards, GND will be flooded by solid plane pours;
            // skip A*-routing 40+ GND pads pre-flood so rescue budget focuses on signal & power nets.
            if board_cu_count >= 4 && !has_filled_zones && (nu == "GND" || nu == "DGND" || nu == "AGND" || nu == "PGND") {
                return false;
            }
            true
        })
        .map(|(nid, (d, name))| (d, nid, name))
        .collect();
    target_nets.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap_or(std::cmp::Ordering::Equal));

    let (profile, pro_json) = load_merged_profile_for_board(source_for_rules, None);
    let empty_diff = HashSet::new();
    let net_rules = resolve_board_net_rules(&board, &profile, pro_json.as_ref(), &empty_diff);
    let mut net_clr_map: HashMap<u32, f64> = HashMap::with_capacity(net_rules.len());
    for (&nid, rule) in &net_rules {
        net_clr_map.insert(nid, rule.clearance_mm.clamp(MIN_COPPER_CLEARANCE_MM, 0.50));
    }

    let board_layers = collect_copper_layers(&board);
    let board_bounds = board_routing_bounds(&board);
    let mut all_foreign_pads: Vec<ForeignPad> = Vec::new();
    for fp in &board.footprints {
        for pad in &fp.pads {
            if pad.pad_type == "np_thru_hole" { continue; }
            let c = fp.world_pad_center(pad);
            let rad = (-pad.rotation).to_radians();
            let pw = pad.width * rad.cos().abs() + pad.height * rad.sin().abs();
            let ph = pad.width * rad.sin().abs() + pad.height * rad.cos().abs();
            let is_tht = pad.pad_type == "thru_hole" || pad.layers.iter().any(|l| l == "*.Cu");
            all_foreign_pads.push(ForeignPad {
                net_id: pad.net_id, center: c, width: pad.width, height: pad.height,
                rotation: pad.rotation, shape: pad.shape.clone(), is_tht,
                layers: pad_copper_layers(pad, fp, &board_layers),
                bbox: BoundingBox2D { min_x: c.x - pw * 0.5, max_x: c.x + pw * 0.5, min_y: c.y - ph * 0.5, max_y: c.y + ph * 0.5 },
            });
        }
    }

    let mut committed_segs: Vec<TrackSegmentSemantic> = Vec::new();
    let mut committed_vias: Vec<ViaSemantic> = Vec::new();
    let mut routed_net_names: Vec<String> = Vec::new();
    let mut ripped_any_existing = false;
    let budget = std::time::Duration::from_millis(((target_nets.len() as u64) * 2400).clamp(18_000, 38_000));
    let global_deadline = t0 + budget;

    let net_has_hard_fault = |b: &PcbBoard, nu: &str| -> bool {
        let audit = verify_board_copper_integrity_with_rules(b, Some(&net_clr_map));
        audit.short_count > 0
            || audit.pad_short_count > 0
            || audit.violations.iter().any(|v| {
                let touches = canonical_net_upper(&v.net_a) == nu || canonical_net_upper(&v.net_b) == nu;
                touches && (v.kind == "short_circuit" || v.kind == "keepout" || v.gap_mm < MIN_COPPER_CLEARANCE_MM - 0.003)
            })
    };

    for (_, net_id, net_name) in target_nets {
        if Instant::now() >= global_deadline { break; }
        let per_net_deadline = Some((Instant::now() + std::time::Duration::from_millis(2200)).min(global_deadline));
        let segs_mark = board.segments.len();
        let vias_mark = board.vias.len();
        let nu = canonical_net_upper(&net_name);
        let mut routed_ok = false;

        if let Some((n_segs, n_vias)) = route_single_net_adaptive(
            &mut board,
            net_id,
            &board_layers,
            board_bounds,
            &all_foreign_pads,
            net_rules.get(&net_id),
            net_clr_map.get(&net_id).copied().unwrap_or(eff_clearance_mm),
            true,
            per_net_deadline,
        ) {
            if (!n_segs.is_empty() || !n_vias.is_empty()) && !net_has_hard_fault(&board, &nu) {
                committed_segs.extend(n_segs);
                committed_vias.extend(n_vias);
                routed_net_names.push(net_name.clone());
                routed_ok = true;
            }
        }
        if !routed_ok {
            board.segments.truncate(segs_mark);
            board.vias.truncate(vias_mark);
            // Tier-4 Local Blocker Rip-and-Reroute: if foreign F.Cu traces hem in this unrouted net's pads,
            // temporarily rip up to 2 nearby foreign signal nets, route `net_id`, and reroute the ripped nets.
            if Instant::now() + std::time::Duration::from_millis(350) < global_deadline {
                let mut target_pads: Vec<Point2D> = Vec::new();
                for fp in &board.footprints {
                    for pad in &fp.pads {
                        if pad.net_id == net_id && pad.pad_type != "np_thru_hole" {
                            target_pads.push(fp.world_pad_center(pad));
                        }
                    }
                }
                let mut net_seg_counts: HashMap<u32, usize> = HashMap::new();
                for s in &board.segments {
                    *net_seg_counts.entry(s.net_id).or_insert(0) += 1;
                }
                // Collect closest blocking foreign nets near target pads (INCLUDING GND/power on 2L boards!)
                let mut local_blocker_dists: HashMap<u32, f64> = HashMap::new();
                for s in &board.segments {
                    if s.net_id == 0 || s.net_id == net_id { continue; }
                    if board_cu_count >= 4 {
                        if let Some(bn) = board.nets.get(&s.net_id) {
                            let bnu = canonical_net_upper(&bn.name);
                            if bnu == "GND" || bnu == "DGND" || bnu == "AGND" || bnu == "PGND" { continue; }
                        }
                    }
                    let layer_bias = if s.layer == "F.Cu" { 0.0 } else { 0.40 };
                    for &tp in &target_pads {
                        let d = BoardGeometryEngine::point_to_segment_distance(tp, s.start, s.end) + layer_bias;
                        if d <= 3.20 {
                            let e = local_blocker_dists.entry(s.net_id).or_insert(d);
                            if d < *e { *e = d; }
                        }
                    }
                }
                for v in &board.vias {
                    if v.net_id == 0 || v.net_id == net_id { continue; }
                    for &tp in &target_pads {
                        let d = tp.dist(v.pos);
                        if d <= 3.20 {
                            let e = local_blocker_dists.entry(v.net_id).or_insert(d);
                            if d < *e { *e = d; }
                        }
                    }
                }
                let mut ranked_blockers: Vec<(f64, u32)> = local_blocker_dists.into_iter().map(|(id, d)| (d, id)).collect();
                ranked_blockers.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap_or(std::cmp::Ordering::Equal));
                ranked_blockers.truncate(4);
                let pre_unr = IndependentConnectivityValidator::validate(&board).unrouted_airwires.len();
                let mut rescued_by_rip = false;
                // Phase A: TRUE Surgical Local-Segment Clip & Bridge (keeps 95%+ of blocking net intact!)
                // Clips ONLY segments/vias within 3.2mm of target_pads for k=1..=3 closest blockers,
                // routes target net out via B.Cu/escape, then bridges just the tiny local gap in each blocker.
                for &k in &[1usize, 2, 3] {
                    if rescued_by_rip || ranked_blockers.len() < k || Instant::now() + std::time::Duration::from_millis(250) >= global_deadline {
                        break;
                    }
                    let chosen: Vec<u32> = ranked_blockers.iter().take(k).map(|(_, id)| *id).collect();
                    let chosen_set: HashSet<u32> = chosen.iter().copied().collect();
                    let snap_segs = board.segments.clone();
                    let snap_vias = board.vias.clone();
                    let clip_r = 3.20_f64;
                    board.segments.retain(|s| {
                        if !chosen_set.contains(&s.net_id) { return true; }
                        !target_pads.iter().any(|&tp| BoardGeometryEngine::point_to_segment_distance(tp, s.start, s.end) <= clip_r)
                    });
                    board.vias.retain(|v| {
                        if !chosen_set.contains(&v.net_id) { return true; }
                        !target_pads.iter().any(|&tp| tp.dist(v.pos) <= clip_r)
                    });
                    let rip_dl = Some((Instant::now() + std::time::Duration::from_millis(2800)).min(global_deadline));
                    let mut all_ok = false;
                    if let Some((t_segs, t_vias)) = route_single_net_adaptive(
                        &mut board,
                        net_id,
                        &board_layers,
                        board_bounds,
                        &all_foreign_pads,
                        net_rules.get(&net_id),
                        net_clr_map.get(&net_id).copied().unwrap_or(eff_clearance_mm),
                        false,
                        rip_dl,
                    ) {
                        if !t_segs.is_empty() || !t_vias.is_empty() {
                            all_ok = true;
                            for &bid in &chosen {
                                if route_single_net_adaptive(
                                    &mut board,
                                    bid,
                                    &board_layers,
                                    board_bounds,
                                    &all_foreign_pads,
                                    net_rules.get(&bid),
                                    net_clr_map.get(&bid).copied().unwrap_or(eff_clearance_mm),
                                    false,
                                    rip_dl,
                                ).is_none() {
                                    all_ok = false;
                                    break;
                                }
                            }
                        }
                    }
                    let post_unr = if all_ok {
                        IndependentConnectivityValidator::validate(&board).unrouted_airwires.len()
                    } else {
                        usize::MAX
                    };
                    if all_ok && post_unr < pre_unr && !net_has_hard_fault(&board, &nu) {
                        ripped_any_existing = true;
                        routed_net_names.push(net_name.clone());
                        rescued_by_rip = true;
                        break;
                    } else {
                        board.segments = snap_segs;
                        board.vias = snap_vias;
                    }
                }
                // Phase B: Progressive Whole-Net Rip-Up for small signal blockers (<= 45 segments, k=1..=3)
                if !rescued_by_rip {
                    let small_blockers: Vec<u32> = ranked_blockers
                        .iter()
                        .map(|(_, id)| *id)
                        .filter(|id| net_seg_counts.get(id).copied().unwrap_or(0) <= 45)
                        .take(3)
                        .collect();
                    for &k in &[1usize, 2, 3] {
                        if small_blockers.len() < k || Instant::now() + std::time::Duration::from_millis(250) >= global_deadline {
                            break;
                        }
                        let chosen: Vec<u32> = small_blockers.iter().take(k).copied().collect();
                        let chosen_set: HashSet<u32> = chosen.iter().copied().collect();
                        let snap_segs = board.segments.clone();
                        let snap_vias = board.vias.clone();
                        board.segments.retain(|s| !chosen_set.contains(&s.net_id));
                        board.vias.retain(|v| !chosen_set.contains(&v.net_id));
                        let rip_dl = Some((Instant::now() + std::time::Duration::from_millis(3200)).min(global_deadline));
                        let mut all_ok = false;
                        if let Some((t_segs, t_vias)) = route_single_net_adaptive(
                            &mut board,
                            net_id,
                            &board_layers,
                            board_bounds,
                            &all_foreign_pads,
                            net_rules.get(&net_id),
                            net_clr_map.get(&net_id).copied().unwrap_or(eff_clearance_mm),
                            false,
                            rip_dl,
                        ) {
                            if !t_segs.is_empty() || !t_vias.is_empty() {
                                all_ok = true;
                                for &bid in &chosen {
                                    if route_single_net_adaptive(
                                        &mut board,
                                        bid,
                                        &board_layers,
                                        board_bounds,
                                        &all_foreign_pads,
                                        net_rules.get(&bid),
                                        net_clr_map.get(&bid).copied().unwrap_or(eff_clearance_mm),
                                        false,
                                        rip_dl,
                                    ).is_none() {
                                        all_ok = false;
                                        break;
                                    }
                                }
                            }
                        }
                        let post_unr = if all_ok {
                            IndependentConnectivityValidator::validate(&board).unrouted_airwires.len()
                        } else {
                            usize::MAX
                        };
                        if all_ok && post_unr < pre_unr && !net_has_hard_fault(&board, &nu) {
                            ripped_any_existing = true;
                            routed_net_names.push(net_name.clone());
                            break;
                        } else {
                            board.segments = snap_segs;
                            board.vias = snap_vias;
                        }
                    }
                }
            }
        }
    }

    if committed_segs.is_empty() && committed_vias.is_empty() && !ripped_any_existing {
        return Ok(None);
    }

    if ripped_any_existing {
        if let Some(items) = ast.children_mut() {
            items.retain(|n| !matches!(n.tag(), Some("segment" | "via")));
        }
        append_copper_sexpr(&mut ast, &board.segments, &board.vias)?;
    } else {
        append_copper_sexpr(&mut ast, &committed_segs, &committed_vias)?;
    }
    let parent = board_path.parent().unwrap_or_else(|| Path::new("."));
    let mut tmp = tempfile::NamedTempFile::new_in(parent).map_err(|e| e.to_string())?;
    tmp.write_all(ast.serialize_pretty(0).as_bytes()).map_err(|e| e.to_string())?;
    tmp.as_file().sync_all().map_err(|e| e.to_string())?;
    tmp.persist(board_path).map_err(|e| e.to_string())?;

    Ok(Some(PureRustIncrementalResult {
        routed_segments: committed_segs.len(),
        routed_vias: committed_vias.len(),
        routed_nets: routed_net_names,
        elapsed_ms: t0.elapsed().as_millis() as u64,
    }))
}

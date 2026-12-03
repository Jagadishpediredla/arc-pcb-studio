//! Pure-Rust Sub-Millisecond Incremental Copper Router for 3D Component Moves.
//! Routes small incremental net batches (1-24 dirty nets) directly on the KiCad S-expression board
//! using clearance-checked 45-degree octilinear doglegs + multi-layer A* search, gated by
//! `IndependentConnectivityValidator` and `verify_board_copper_integrity_with_rules`.
//! Falls back cleanly (`Ok(None)`) to FastRoute on congested multi-net layouts.

use super::incremental_astar::{route_astar_pair, ForeignPad, ObstacleView};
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

    for (net_id, net_name) in target_nets {
        let mut anchors: Vec<Anchor> = Vec::new();
        let mut pad_reaches: Vec<f64> = Vec::new();
        let mut min_pad_span = f64::INFINITY;

        for fp in &board.footprints {
            for pad in &fp.pads {
                if pad.net_id != net_id || pad.pad_type == "np_thru_hole" { continue; }
                min_pad_span = min_pad_span.min(pad.width.min(pad.height));
                pad_reaches.push(pad.width.max(pad.height) * 0.5 + 0.04);
                anchors.push(Anchor { pos: fp.world_pad_center(pad), layers: pad_copper_layers(pad, fp, &board_layers) });
            }
        }
        if anchors.len() < 2 { continue; }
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
            anchors.push(Anchor { pos: v.pos, layers: board_layers.clone() });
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

        let rule = net_rules.get(&net_id);
        let raw_width = rule.map(|r| r.track_width_mm).unwrap_or(0.20);
        let max_safe_w = if min_pad_span.is_finite() { min_pad_span.max(0.15) } else { 0.35 };
        let trace_width = raw_width.clamp(0.15, max_safe_w.min(0.45));
        let clearance = net_clr_map.get(&net_id).copied().unwrap_or(eff_clearance_mm).max(MIN_COPPER_CLEARANCE_MM + 0.01);
        let via_size = rule.map(|r| r.via_diameter_mm).unwrap_or(0.55).clamp(0.45, 0.75);
        let via_drill = rule.map(|r| r.via_drill_mm).unwrap_or(0.30).clamp(0.20, 0.40);

        let mut net_routed_any = false;
        loop {
            let mut clusters: HashMap<usize, Vec<usize>> = HashMap::new();
            for pi in 0..n_pads { clusters.entry(dsu.find(pi)).or_default().push(pi); }
            if clusters.len() <= 1 { break; }
            let mut full_clusters: HashMap<usize, Vec<usize>> = clusters.keys().map(|&r| (r, Vec::new())).collect();
            for ai in 0..anchors.len() {
                if let Some(vec) = full_clusters.get_mut(&dsu.find(ai)) { vec.push(ai); }
            }
            let roots: Vec<usize> = full_clusters.keys().copied().collect();
            let mut best_pair: Option<(f64, usize, usize, usize, usize)> = None;
            for i in 0..roots.len() {
                for j in (i + 1)..roots.len() {
                    for &a1 in &full_clusters[&roots[i]] {
                        for &a2 in &full_clusters[&roots[j]] {
                            let same_l = anchors[a1].layers.iter().any(|l| anchors[a2].layers.contains(l));
                            let d = anchors[a1].pos.dist(anchors[a2].pos) + if same_l { 0.0 } else { 2.0 };
                            if best_pair.map_or(true, |(bd, ..)| d < bd) {
                                best_pair = Some((d, roots[i], roots[j], a1, a2));
                            }
                        }
                    }
                }
            }
            let Some((_, r_a, r_b, idx_a, idx_b)) = best_pair else { return Ok(None); };
            let (pa, pb) = (anchors[idx_a].pos, anchors[idx_b].pos);
            let window = BoundingBox2D {
                min_x: pa.x.min(pb.x) - 8.0, min_y: pa.y.min(pb.y) - 8.0,
                max_x: pa.x.max(pb.x) + 8.0, max_y: pa.y.max(pb.y) + 8.0,
            };
            let obs = ObstacleView::build(board_bounds, window, net_id, &all_foreign_pads, &board.segments, &board.vias, &board);
            let routed = route_astar_pair(pa, pb, &anchors[idx_a].layers, &anchors[idx_b].layers, &board_layers, trace_width, via_size, clearance, 0.20, board_layers.len() > 1, &obs)
                .or_else(|| route_astar_pair(pa, pb, &anchors[idx_a].layers, &anchors[idx_b].layers, &board_layers, trace_width, via_size, clearance, 0.10, board_layers.len() > 1, &obs));
            let Some((segs, via_pts)) = routed else { return Ok(None); };

            for (s_p0, s_p1, layer) in segs {
                let seg = TrackSegmentSemantic { uuid: uuid::Uuid::new_v4().to_string(), start: s_p0, end: s_p1, width: trace_width, layer, net_id };
                board.segments.push(seg.clone());
                new_segments.push(seg);
            }
            for vp in via_pts {
                let via = ViaSemantic { uuid: uuid::Uuid::new_v4().to_string(), pos: vp, size: via_size, drill: via_drill, layers: ("F.Cu".to_string(), "B.Cu".to_string()), net_id, is_tented: false };
                board.vias.push(via.clone());
                new_vias.push(via);
            }
            dsu.union(r_a, r_b);
            net_routed_any = true;
        }
        if net_routed_any { routed_net_names.push(net_name); }
    }

    let conn = IndependentConnectivityValidator::validate(&board);
    if conn.unrouted_airwires.iter().any(|u| dirty_set.contains(&canonical_net_upper(&u.net_name))) {
        return Ok(None);
    }
    let audit = verify_board_copper_integrity_with_rules(&board, Some(&net_clr_map));
    if audit.short_count > 0 || audit.pad_short_count > 0 { return Ok(None); }
    let dirty_fault = audit.violations.iter().any(|v| {
        v.kind == "keepout" || (v.kind != "unrouted" && (dirty_set.contains(&canonical_net_upper(&v.net_a)) || dirty_set.contains(&canonical_net_upper(&v.net_b))))
    });
    if dirty_fault { return Ok(None); }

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

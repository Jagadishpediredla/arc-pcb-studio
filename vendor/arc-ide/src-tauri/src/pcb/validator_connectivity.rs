//! Step 12: Independent Electrical Connectivity & Netlist Validator.
//! Reconstructs strictly layer-aware physical copper graphs from pads, track segments,
//! vias, and non-keepout copper zones to independently detect unrouted nets, shorts,
//! and dangling tracks without bypassing power or ground nets.

use crate::pcb::geometry::{point_in_polygon, BoardGeometryEngine};
use crate::pcb::model::{CopperZoneSemantic, PcbSemanticModel, Point2D, ViaSemantic};
use crate::pcb::spatial_index::SpatialHashGrid2D;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct UnroutedAirwire {
    pub net_id: u32,
    pub net_name: String,
    pub from_ref_pad: String,
    pub from_pos: Point2D,
    pub to_ref_pad: String,
    pub to_pos: Point2D,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ShortCircuitFault {
    pub net_a: u32,
    pub net_b: u32,
    pub layer: String,
    pub pos: Point2D,
    pub description: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ConnectivityValidationReport {
    pub passed: bool,
    pub total_nets_audited: usize,
    pub unrouted_airwires: Vec<UnroutedAirwire>,
    pub short_circuits: Vec<ShortCircuitFault>,
    pub dangling_segments: Vec<String>,
}

struct DisjointSet {
    parent: Vec<usize>,
}

impl DisjointSet {
    fn new(n: usize) -> Self {
        Self { parent: (0..n).collect() }
    }

    fn find(&mut self, i: usize) -> usize {
        if self.parent[i] == i {
            i
        } else {
            let root = self.find(self.parent[i]);
            self.parent[i] = root;
            root
        }
    }

    fn union(&mut self, i: usize, j: usize) {
        let ri = self.find(i);
        let rj = self.find(j);
        if ri != rj {
            self.parent[ri] = rj;
        }
    }
}

struct PadNode {
    label: String,
    pos: Point2D,
    reach: f64,
    half_w: f64,
    half_h: f64,
    is_tht: bool,
    layer: String,
}

fn via_touches_layer(via: &ViaSemantic, layer: &str) -> bool {
    if !layer.ends_with(".Cu") {
        return false;
    }
    let (ref a, ref b) = via.layers;
    if (a == "F.Cu" && b == "B.Cu") || (a == "B.Cu" && b == "F.Cu") {
        return true;
    }
    a == layer || b == layer
}

struct IndexedPoly {
    min_x: f64,
    max_x: f64,
    min_y: f64,
    inv_slab_h: f64,
    buckets: Vec<Vec<(f64, f64, f64, f64, f64)>>,
}

impl IndexedPoly {
    fn from_pts(pts: &[Point2D]) -> Option<Self> {
        if pts.len() < 3 {
            return None;
        }
        let (mut min_x, mut max_x) = (f64::INFINITY, f64::NEG_INFINITY);
        let (mut min_y, mut max_y) = (f64::INFINITY, f64::NEG_INFINITY);
        for p in pts {
            min_x = min_x.min(p.x);
            max_x = max_x.max(p.x);
            min_y = min_y.min(p.y);
            max_y = max_y.max(p.y);
        }
        let span_y = (max_y - min_y).max(1e-6);
        const SLABS: usize = 64;
        let inv_slab_h = (SLABS as f64) / span_y;
        let mut buckets = vec![Vec::new(); SLABS];
        let mut j = pts.len() - 1;
        for i in 0..pts.len() {
            let pi = pts[i];
            let pj = pts[j];
            j = i;
            let dy = pj.y - pi.y;
            if dy.abs() < 1e-12 {
                continue;
            }
            let (y_lo, y_hi) = if pi.y < pj.y { (pi.y, pj.y) } else { (pj.y, pi.y) };
            let slope = (pj.x - pi.x) / dy;
            let b0 = (((y_lo - min_y) * inv_slab_h).floor() as isize).clamp(0, (SLABS - 1) as isize) as usize;
            let b1 = (((y_hi - min_y) * inv_slab_h).floor() as isize).clamp(0, (SLABS - 1) as isize) as usize;
            let edge = (y_lo, y_hi, pi.x, pi.y, slope);
            for bucket in &mut buckets[b0..=b1] {
                bucket.push(edge);
            }
        }
        Some(Self { min_x, max_x, min_y, inv_slab_h, buckets })
    }

    #[inline]
    fn contains(&self, p: Point2D) -> bool {
        if p.x < self.min_x || p.x > self.max_x || p.y < self.min_y {
            return false;
        }
        let b = ((p.y - self.min_y) * self.inv_slab_h).floor() as isize;
        if b < 0 || b >= self.buckets.len() as isize {
            return false;
        }
        let mut inside = false;
        for &(y_lo, y_hi, pi_x, pi_y, slope) in &self.buckets[b as usize] {
            if p.y >= y_lo && p.y < y_hi && p.x < slope * (p.y - pi_y) + pi_x {
                inside = !inside;
            }
        }
        inside
    }
}

struct IndexedZone<'a> {
    zone: &'a CopperZoneSemantic,
    polys: Vec<IndexedPoly>,
}

impl<'a> IndexedZone<'a> {
    fn new(zone: &'a CopperZoneSemantic) -> Self {
        let polys = if !zone.filled_polygons.is_empty() {
            zone.filled_polygons.iter().filter_map(|p| IndexedPoly::from_pts(p)).collect()
        } else {
            IndexedPoly::from_pts(&zone.outline_pts).into_iter().collect()
        };
        Self { zone, polys }
    }

    #[inline]
    fn contains(&self, p: Point2D) -> bool {
        self.polys.iter().any(|poly| poly.contains(p))
    }
}

#[allow(dead_code)]
fn point_in_zone(p: Point2D, zone: &CopperZoneSemantic) -> bool {
    if !zone.filled_polygons.is_empty() {
        return zone.filled_polygons.iter().any(|poly| point_in_polygon(p, poly));
    }
    point_in_polygon(p, &zone.outline_pts)
}

pub struct IndependentConnectivityValidator;

impl IndependentConnectivityValidator {
    pub fn validate(model: &PcbSemanticModel) -> ConnectivityValidationReport {
        let mut unrouted_airwires = Vec::new();
        let mut short_circuits = Vec::new();
        let mut dangling_segments = Vec::new();

        // 1. O(N) Spatial Hash Grid Copper Short Circuit Detection (seg-seg & via-seg)
        let (seg_pairs, _) = SpatialHashGrid2D::build_for_segments(&model.segments, 0.05);
        for (i, j) in seg_pairs {
            let s1 = &model.segments[i];
            let s2 = &model.segments[j];
            if s1.layer != s2.layer || s1.net_id == s2.net_id || s1.net_id == 0 || s2.net_id == 0 {
                continue;
            }
            let dist = BoardGeometryEngine::segment_to_segment_distance(
                s1.start, s1.end, s2.start, s2.end,
            );
            let touch_radius = (s1.width + s2.width) * 0.5;
            if dist < touch_radius - 0.005 {
                short_circuits.push(ShortCircuitFault {
                    net_a: s1.net_id,
                    net_b: s2.net_id,
                    layer: s1.layer.clone(),
                    pos: Point2D {
                        x: (s1.start.x + s2.start.x) * 0.5,
                        y: (s1.start.y + s2.start.y) * 0.5,
                    },
                    description: format!(
                        "Copper short between net {} and net {} on {}.",
                        s1.net_id, s2.net_id, s1.layer
                    ),
                });
            }
        }

        let seg_bboxes: Vec<(f64, f64, f64, f64)> = model
            .segments
            .iter()
            .map(|s| {
                let hw = s.width * 0.5;
                (
                    s.start.x.min(s.end.x) - hw,
                    s.start.x.max(s.end.x) + hw,
                    s.start.y.min(s.end.y) - hw,
                    s.start.y.max(s.end.y) + hw,
                )
            })
            .collect();
        for via in &model.vias {
            if via.net_id == 0 {
                continue;
            }
            let vr = via.size * 0.5;
            for (seg, &(smin_x, smax_x, smin_y, smax_y)) in model.segments.iter().zip(seg_bboxes.iter()) {
                if seg.net_id == 0
                    || seg.net_id == via.net_id
                    || via.pos.x + vr < smin_x
                    || via.pos.x - vr > smax_x
                    || via.pos.y + vr < smin_y
                    || via.pos.y - vr > smax_y
                    || !via_touches_layer(via, &seg.layer)
                {
                    continue;
                }
                let d = BoardGeometryEngine::point_to_segment_distance(via.pos, seg.start, seg.end);
                if d < (via.size + seg.width) * 0.5 - 0.005 {
                    short_circuits.push(ShortCircuitFault {
                        net_a: via.net_id,
                        net_b: seg.net_id,
                        layer: seg.layer.clone(),
                        pos: via.pos,
                        description: format!(
                            "Via net {} shorts to segment net {} on {}.",
                            via.net_id, seg.net_id, seg.layer
                        ),
                    });
                }
            }
        }

        // 2. Group all pads by net_id and verify strictly layer-aware copper + via + zone graph
        let mut pads_by_net: HashMap<u32, Vec<PadNode>> = HashMap::new();
        for fp in &model.footprints {
            for pad in &fp.pads {
                if pad.net_id == 0 || pad.pad_type == "np_thru_hole" {
                    continue;
                }
                let has_copper = pad.pad_type == "thru_hole"
                    || pad.layers.iter().any(|l| l.ends_with(".Cu") || l == "*.Cu");
                if !has_copper {
                    continue;
                }
                let is_tht = pad.pad_type == "thru_hole"
                    || pad.layers.iter().any(|l| l == "*.Cu");
                let layer = if is_tht {
                    "*.Cu".to_string()
                } else {
                    pad.layers
                        .iter()
                        .find(|l| l.ends_with(".Cu"))
                        .cloned()
                        .unwrap_or_else(|| fp.layer.clone())
                };
                let wr = (-pad.rotation).to_radians();
                let half_w = (pad.width * wr.cos().abs() + pad.height * wr.sin().abs()) * 0.5;
                let half_h = (pad.width * wr.sin().abs() + pad.height * wr.cos().abs()) * 0.5;
                pads_by_net.entry(pad.net_id).or_default().push(PadNode {
                    label: format!("{}.{}", fp.reference, pad.number),
                    pos: fp.world_pad_center(pad),
                    reach: pad.width.max(pad.height) * 0.5 + 0.15,
                    half_w,
                    half_h,
                    is_tht,
                    layer,
                });
            }
        }

        for (net_id, pad_list) in &pads_by_net {
            if pad_list.len() < 2 {
                continue;
            }
            let net_segs: Vec<_> = model.segments.iter().filter(|s| s.net_id == *net_id).collect();
            let net_vias: Vec<_> = model.vias.iter().filter(|v| v.net_id == *net_id).collect();
            let net_zones: Vec<IndexedZone<'_>> = model
                .zones
                .iter()
                .filter(|z| !z.is_keepout && z.net_id == *net_id && (!z.filled_polygons.is_empty() || z.outline_pts.len() >= 3))
                .map(IndexedZone::new)
                .collect();
            let net_seg_boxes: Vec<(f64, f64, f64, f64)> = net_segs
                .iter()
                .map(|s| {
                    let hw = s.width * 0.5 + 0.05;
                    (
                        s.start.x.min(s.end.x) - hw,
                        s.start.x.max(s.end.x) + hw,
                        s.start.y.min(s.end.y) - hw,
                        s.start.y.max(s.end.y) + hw,
                    )
                })
                .collect();

            let p_cnt = pad_list.len();
            let s_cnt = net_segs.len();
            let v_cnt = net_vias.len();
            let z_cnt = net_zones.len();
            let seg_off = p_cnt;
            let via_off = seg_off + s_cnt;
            let zone_off = via_off + v_cnt;
            let mut dsu = DisjointSet::new(zone_off + z_cnt);

            // Pad <-> Pad physical copper contact on shared layer (e.g. exposed thermal SMD pad
            // overlapping thermal stitching THT vias, or co-located stacked connector pads)
            for i in 0..p_cnt {
                let pa = &pad_list[i];
                for j in (i + 1)..p_cnt {
                    let pb = &pad_list[j];
                    let shared_layer = pa.is_tht || pb.is_tht || pa.layer == pb.layer;
                    if !shared_layer {
                        continue;
                    }
                    let dx = (pa.pos.x - pb.pos.x).abs();
                    let dy = (pa.pos.y - pb.pos.y).abs();
                    if dx <= pa.half_w + pb.half_w + 0.02 && dy <= pa.half_h + pb.half_h + 0.02 {
                        dsu.union(i, j);
                    }
                }
            }

            // Pad <-> Segment (same copper layer or THT pad)
            for (pi, pad) in pad_list.iter().enumerate() {
                for (si, seg) in net_segs.iter().enumerate() {
                    let (smin_x, smax_x, smin_y, smax_y) = net_seg_boxes[si];
                    if pad.pos.x + pad.reach < smin_x
                        || pad.pos.x - pad.reach > smax_x
                        || pad.pos.y + pad.reach < smin_y
                        || pad.pos.y - pad.reach > smax_y
                        || (!pad.is_tht && pad.layer != seg.layer)
                    {
                        continue;
                    }
                    let d = BoardGeometryEngine::point_to_segment_distance(pad.pos, seg.start, seg.end);
                    if d <= pad.reach + seg.width * 0.5 {
                        dsu.union(pi, seg_off + si);
                    }
                }
                // Pad <-> Via
                for (vi, via) in net_vias.iter().enumerate() {
                    let lim = pad.reach + via.size * 0.5;
                    if (pad.pos.x - via.pos.x).abs() > lim || (pad.pos.y - via.pos.y).abs() > lim {
                        continue;
                    }
                    if !pad.is_tht && !via_touches_layer(via, &pad.layer) {
                        continue;
                    }
                    if pad.pos.dist(via.pos) <= lim {
                        dsu.union(pi, via_off + vi);
                    }
                }
                // Pad <-> Copper Zone (THT pads or same-layer SMD pads inside zone polygon,
                // including thermal-relief spokes where the center drill/void is carved out).
                for (zi, iz) in net_zones.iter().enumerate() {
                    if !(pad.is_tht || pad.layer == iz.zone.layer) {
                        continue;
                    }
                    let hw = pad.half_w;
                    let hh = pad.half_h;
                    let probe = 0.08_f64;
                    let hits_zone = iz.contains(pad.pos)
                        || iz.contains(Point2D { x: pad.pos.x + hw + probe, y: pad.pos.y })
                        || iz.contains(Point2D { x: pad.pos.x - hw - probe, y: pad.pos.y })
                        || iz.contains(Point2D { x: pad.pos.x, y: pad.pos.y + hh + probe })
                        || iz.contains(Point2D { x: pad.pos.x, y: pad.pos.y - hh - probe })
                        || iz.contains(Point2D { x: pad.pos.x + hw, y: pad.pos.y })
                        || iz.contains(Point2D { x: pad.pos.x - hw, y: pad.pos.y })
                        || iz.contains(Point2D { x: pad.pos.x, y: pad.pos.y + hh })
                        || iz.contains(Point2D { x: pad.pos.x, y: pad.pos.y - hh });
                    if hits_zone {
                        dsu.union(pi, zone_off + zi);
                    }
                }
            }

            // Segment <-> Segment (strictly SAME layer)
            for i in 0..s_cnt {
                let (ax0, ax1, ay0, ay1) = net_seg_boxes[i];
                for j in (i + 1)..s_cnt {
                    let (bx0, bx1, by0, by1) = net_seg_boxes[j];
                    if ax1 < bx0 || bx1 < ax0 || ay1 < by0 || by1 < ay0 || net_segs[i].layer != net_segs[j].layer {
                        continue;
                    }
                    let d = BoardGeometryEngine::segment_to_segment_distance(
                        net_segs[i].start,
                        net_segs[i].end,
                        net_segs[j].start,
                        net_segs[j].end,
                    );
                    if d <= (net_segs[i].width + net_segs[j].width) * 0.5 + 0.05 {
                        dsu.union(seg_off + i, seg_off + j);
                    }
                }
            }

            // Via <-> Segment and Via <-> Copper Zone
            for (vi, via) in net_vias.iter().enumerate() {
                let vr = via.size * 0.5;
                for (si, seg) in net_segs.iter().enumerate() {
                    let (smin_x, smax_x, smin_y, smax_y) = net_seg_boxes[si];
                    if via.pos.x + vr < smin_x
                        || via.pos.x - vr > smax_x
                        || via.pos.y + vr < smin_y
                        || via.pos.y - vr > smax_y
                        || !via_touches_layer(via, &seg.layer)
                    {
                        continue;
                    }
                    let d = BoardGeometryEngine::point_to_segment_distance(via.pos, seg.start, seg.end);
                    if d <= vr + seg.width * 0.5 + 0.05 {
                        dsu.union(via_off + vi, seg_off + si);
                    }
                }
                for (zi, iz) in net_zones.iter().enumerate() {
                    if via_touches_layer(via, &iz.zone.layer) && iz.contains(via.pos) {
                        dsu.union(via_off + vi, zone_off + zi);
                    }
                }
            }

            // Segment <-> Copper Zone on same layer
            for (si, seg) in net_segs.iter().enumerate() {
                for (zi, iz) in net_zones.iter().enumerate() {
                    if seg.layer == iz.zone.layer
                        && (iz.contains(seg.start) || iz.contains(seg.end))
                    {
                        dsu.union(seg_off + si, zone_off + zi);
                    }
                }
            }

            // Verify every pad on this net belongs to the same electrical component
            let root0 = dsu.find(0);
            for i in 1..p_cnt {
                if dsu.find(i) != root0 {
                    let net_name = model
                        .nets
                        .get(net_id)
                        .map(|n| n.name.clone())
                        .unwrap_or_else(|| format!("NET_{}", net_id));
                    unrouted_airwires.push(UnroutedAirwire {
                        net_id: *net_id,
                        net_name,
                        from_ref_pad: pad_list[0].label.clone(),
                        from_pos: pad_list[0].pos,
                        to_ref_pad: pad_list[i].label.clone(),
                        to_pos: pad_list[i].pos,
                    });
                }
            }
        }

        // 3. Detect zero-length / degenerate track stubs
        for seg in &model.segments {
            if seg.start.dist(seg.end) < 0.02 {
                dangling_segments.push(seg.uuid.clone());
            }
        }

        let passed = unrouted_airwires.is_empty()
            && short_circuits.is_empty()
            && dangling_segments.is_empty();

        ConnectivityValidationReport {
            passed,
            total_nets_audited: pads_by_net.len(),
            unrouted_airwires,
            short_circuits,
            dangling_segments,
        }
    }
}

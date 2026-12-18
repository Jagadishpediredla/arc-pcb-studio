//! Compact Copper & Via Board Census for low-token AI PCB inspection.
//! Summarizes per-net copper length, layer distribution, width range, via groups, and orphan vias
//! without dumping thousands of raw segments into agent context.

use crate::pcb::model::PcbBoard;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashSet};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NetCopperSummary {
    pub net_id: u32,
    pub net_name: String,
    pub segment_count: usize,
    pub total_length_mm: f64,
    pub min_width_mm: f64,
    pub max_width_mm: f64,
    pub layers: BTreeMap<String, usize>,
    pub via_count: usize,
    pub zone_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ViaGroupSummary {
    pub size_mm: f64,
    pub drill_mm: f64,
    pub layers: String,
    pub count: usize,
    pub nets_sample: Vec<String>,
}

pub fn summarize_net_copper(board: &PcbBoard, filter_nets: Option<&[String]>) -> Value {
    let filter: HashSet<String> = filter_nets
        .unwrap_or(&[])
        .iter()
        .map(|s| s.trim().to_ascii_uppercase())
        .collect();

    let mut seg_map: BTreeMap<u32, Vec<&crate::pcb::model::TrackSegmentSemantic>> = BTreeMap::new();
    for s in &board.segments {
        seg_map.entry(s.net_id).or_default().push(s);
    }
    let mut via_counts: BTreeMap<u32, usize> = BTreeMap::new();
    for v in &board.vias {
        *via_counts.entry(v.net_id).or_insert(0) += 1;
    }
    let mut zone_counts: BTreeMap<u32, usize> = BTreeMap::new();
    for z in &board.zones {
        if !z.is_keepout {
            *zone_counts.entry(z.net_id).or_insert(0) += 1;
        }
    }

    let mut items: Vec<NetCopperSummary> = Vec::new();
    let mut net_ids: BTreeMap<u32, String> = BTreeMap::new();
    for (id, nd) in &board.nets {
        net_ids.insert(*id, nd.name.clone());
    }
    for id in seg_map.keys().chain(via_counts.keys()).chain(zone_counts.keys()) {
        net_ids.entry(*id).or_default();
    }

    for (nid, nname) in net_ids {
        if nid == 0 && !seg_map.contains_key(&0) && !via_counts.contains_key(&0) {
            continue;
        }
        if !filter.is_empty() && !filter.contains(&nname.to_ascii_uppercase()) {
            continue;
        }
        let segs = seg_map.get(&nid).map(Vec::as_slice).unwrap_or(&[]);
        let vias = *via_counts.get(&nid).unwrap_or(&0);
        let zones = *zone_counts.get(&nid).unwrap_or(&0);
        if segs.is_empty() && vias == 0 && zones == 0 {
            continue;
        }
        let mut total_len = 0.0;
        let mut min_w = f64::INFINITY;
        let mut max_w = 0.0f64;
        let mut layers: BTreeMap<String, usize> = BTreeMap::new();
        for s in segs {
            total_len += s.start.dist(s.end);
            min_w = min_w.min(s.width);
            max_w = max_w.max(s.width);
            *layers.entry(s.layer.clone()).or_insert(0) += 1;
        }
        items.push(NetCopperSummary {
            net_id: nid,
            net_name: nname,
            segment_count: segs.len(),
            total_length_mm: (total_len * 1000.0).round() / 1000.0,
            min_width_mm: if min_w.is_finite() { min_w } else { 0.0 },
            max_width_mm: max_w,
            layers,
            via_count: vias,
            zone_count: zones,
        });
    }
    items.sort_by(|a, b| b.total_length_mm.partial_cmp(&a.total_length_mm).unwrap_or(std::cmp::Ordering::Equal));
    json!({
        "net_copper_count": items.len(),
        "total_segments": board.segments.len(),
        "total_vias": board.vias.len(),
        "nets": items,
    })
}

pub fn summarize_vias(board: &PcbBoard) -> Value {
    let mut groups: BTreeMap<(i64, i64, String), (usize, Vec<String>)> = BTreeMap::new();
    let mut unassigned_vias = 0usize;
    for v in &board.vias {
        if v.net_id == 0 {
            unassigned_vias += 1;
        }
        let key = (
            (v.size * 1000.0).round() as i64,
            (v.drill * 1000.0).round() as i64,
            format!("{}-{}", v.layers.0, v.layers.1),
        );
        let entry = groups.entry(key).or_insert_with(|| (0, Vec::new()));
        entry.0 += 1;
        let nname = board.nets.get(&v.net_id).map(|n| n.name.clone()).unwrap_or_default();
        if !nname.is_empty() && entry.1.len() < 8 && !entry.1.contains(&nname) {
            entry.1.push(nname);
        }
    }
    let summary: Vec<ViaGroupSummary> = groups
        .into_iter()
        .map(|((s_um, d_um, layers), (count, nets_sample))| ViaGroupSummary {
            size_mm: s_um as f64 / 1000.0,
            drill_mm: d_um as f64 / 1000.0,
            layers,
            count,
            nets_sample,
        })
        .collect();
    json!({
        "total_vias": board.vias.len(),
        "unassigned_net0_vias": unassigned_vias,
        "groups": summary,
    })
}


#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AirwireEdge {
    pub net_name: String,
    pub from_ref_pad: String,
    pub to_ref_pad: String,
    pub from_mm: [f64; 2],
    pub to_mm: [f64; 2],
    pub length_mm: f64,
}

fn find_root(parent: &mut [usize], mut i: usize) -> usize {
    while parent[i] != i {
        parent[i] = parent[parent[i]];
        i = parent[i];
    }
    i
}

fn union_roots(parent: &mut [usize], a: usize, b: usize) {
    let ra = find_root(parent, a);
    let rb = find_root(parent, b);
    if ra != rb {
        parent[rb] = ra;
    }
}

/// Computes exact MST per-net unrouted airwires using copper tracks + vias to detect already-connected islands.
pub fn summarize_ratsnest(board: &PcbBoard, filter_nets: Option<&[String]>) -> Value {
    use crate::pcb::model::Point2D;
    let filter: HashSet<String> = filter_nets
        .unwrap_or(&[])
        .iter()
        .map(|s| s.trim().to_ascii_uppercase())
        .collect();

    #[derive(Clone)]
    struct PadNode {
        label: String,
        pos: Point2D,
        layer: String,
        is_th: bool,
    }

    let mut net_pads: BTreeMap<u32, Vec<PadNode>> = BTreeMap::new();
    for fp in &board.footprints {
        for pad in &fp.pads {
            if pad.net_id == 0 {
                continue;
            }
            let pos = fp.world_pad_center(pad);
            let is_th = pad.pad_type != "smd";
            net_pads.entry(pad.net_id).or_default().push(PadNode {
                label: format!("{}.{}", fp.reference, pad.number),
                pos,
                layer: fp.layer.clone(),
                is_th,
            });
        }
    }

    let mut airwires: Vec<AirwireEdge> = Vec::new();
    let mut unrouted_nets: Vec<String> = Vec::new();
    let mut total_len = 0.0f64;

    for (nid, pads) in net_pads {
        if pads.len() < 2 {
            continue;
        }
        let nname = board.nets.get(&nid).map(|n| n.name.clone()).unwrap_or_default();
        if !filter.is_empty() && !filter.contains(&nname.to_ascii_uppercase()) {
            continue;
        }
        // Build copper graph vertices: 0..N pads, followed by track endpoints and vias on this net
        let mut pts: Vec<(Point2D, String, bool)> = pads
            .iter()
            .map(|p| (p.pos, p.layer.clone(), p.is_th))
            .collect();
        let pad_count = pts.len();
        let mut edges_cu: Vec<(usize, usize)> = Vec::new();

        for seg in board.segments.iter().filter(|s| s.net_id == nid) {
            let i0 = pts.len();
            pts.push((seg.start, seg.layer.clone(), false));
            let i1 = pts.len();
            pts.push((seg.end, seg.layer.clone(), false));
            edges_cu.push((i0, i1));
        }
        for via in board.vias.iter().filter(|v| v.net_id == nid) {
            pts.push((via.pos, "ANY".to_string(), true));
        }

        let mut parent: Vec<usize> = (0..pts.len()).collect();
        for (a, b) in edges_cu {
            union_roots(&mut parent, a, b);
        }
        // Connect coincident vertices within 0.20mm on compatible layers
        for i in 0..pts.len() {
            for j in (i + 1)..pts.len() {
                if find_root(&mut parent, i) == find_root(&mut parent, j) {
                    continue;
                }
                let layer_ok = pts[i].2 || pts[j].2 || pts[i].1 == pts[j].1;
                if layer_ok && pts[i].0.dist(pts[j].0) <= 0.20 {
                    union_roots(&mut parent, i, j);
                }
            }
        }

        // Kruskal MST among pad nodes across distinct copper components
        let mut cand: Vec<(f64, usize, usize)> = Vec::new();
        for i in 0..pad_count {
            for j in (i + 1)..pad_count {
                if find_root(&mut parent, i) != find_root(&mut parent, j) {
                    cand.push((pads[i].pos.dist(pads[j].pos), i, j));
                }
            }
        }
        cand.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap_or(std::cmp::Ordering::Equal));
        let mut net_has_airwire = false;
        for (d, i, j) in cand {
            if find_root(&mut parent, i) != find_root(&mut parent, j) {
                union_roots(&mut parent, i, j);
                net_has_airwire = true;
                total_len += d;
                airwires.push(AirwireEdge {
                    net_name: nname.clone(),
                    from_ref_pad: pads[i].label.clone(),
                    to_ref_pad: pads[j].label.clone(),
                    from_mm: [(pads[i].pos.x * 1000.0).round() / 1000.0, (pads[i].pos.y * 1000.0).round() / 1000.0],
                    to_mm: [(pads[j].pos.x * 1000.0).round() / 1000.0, (pads[j].pos.y * 1000.0).round() / 1000.0],
                    length_mm: (d * 1000.0).round() / 1000.0,
                });
            }
        }
        if net_has_airwire {
            unrouted_nets.push(nname);
        }
    }

    airwires.sort_by(|a, b| b.length_mm.partial_cmp(&a.length_mm).unwrap_or(std::cmp::Ordering::Equal));
    let total_airwires = airwires.len();
    json!({
        "unrouted_net_count": unrouted_nets.len(),
        "unrouted_nets": unrouted_nets,
        "total_airwires": total_airwires,
        "total_airwire_length_mm": (total_len * 1000.0).round() / 1000.0,
        "airwires": airwires.into_iter().take(60).collect::<Vec<_>>(),
    })
}

/// Queries PCB track segments filtered by net name, layer, and/or bounding box.
pub fn query_traces(
    board: &PcbBoard,
    net_filter: Option<&str>,
    layer_filter: Option<&str>,
    bbox_mm: Option<[f64; 4]>,
    limit: usize,
) -> Value {
    let net_u = net_filter.map(|s| s.trim().to_ascii_uppercase());
    let layer_u = layer_filter.map(|s| s.trim().to_ascii_uppercase());
    let norm_box = bbox_mm.map(|b| [b[0].min(b[2]), b[1].min(b[3]), b[0].max(b[2]), b[1].max(b[3])]);

    let mut matched = Vec::new();
    let mut total_len = 0.0f64;
    for seg in &board.segments {
        let nname = board.nets.get(&seg.net_id).map(|n| n.name.as_str()).unwrap_or("");
        if let Some(ref nu) = net_u {
            if !nname.eq_ignore_ascii_case(nu) {
                continue;
            }
        }
        if let Some(ref lu) = layer_u {
            if !seg.layer.eq_ignore_ascii_case(lu) {
                continue;
            }
        }
        if let Some(bb) = norm_box {
            let in_s = seg.start.x >= bb[0] && seg.start.x <= bb[2] && seg.start.y >= bb[1] && seg.start.y <= bb[3];
            let in_e = seg.end.x >= bb[0] && seg.end.x <= bb[2] && seg.end.y >= bb[1] && seg.end.y <= bb[3];
            if !in_s && !in_e {
                continue;
            }
        }
        let len = seg.start.dist(seg.end);
        total_len += len;
        if matched.len() < limit.clamp(1, 200) {
            matched.push(json!({
                "uuid": seg.uuid,
                "net": nname,
                "layer": seg.layer,
                "width_mm": seg.width,
                "length_mm": (len * 1000.0).round() / 1000.0,
                "start_mm": [seg.start.x, seg.start.y],
                "end_mm": [seg.end.x, seg.end.y],
            }));
        }
    }
    json!({
        "matched_count": matched.len(),
        "total_length_mm": (total_len * 1000.0).round() / 1000.0,
        "traces": matched,
    })
}

fn resolve_item_aabb(board: &PcbBoard, spec: &Value) -> Result<[f64; 4], String> {
    if let Some(ref_des) = spec.get("ref").or_else(|| spec.get("reference")).and_then(Value::as_str) {
        let fp = board
            .footprints
            .iter()
            .find(|f| f.reference.eq_ignore_ascii_case(ref_des.trim()))
            .ok_or_else(|| format!("Footprint '{}' not found.", ref_des))?;
        if let Some(pad_num) = spec.get("pad").and_then(Value::as_str) {
            let pad = fp
                .pads
                .iter()
                .find(|p| p.number.eq_ignore_ascii_case(pad_num.trim()))
                .ok_or_else(|| format!("Pad '{}.{}' not found.", fp.reference, pad_num))?;
            let c = fp.world_pad_center(pad);
            let r = fp.rotation.to_radians();
            let (ca, sa) = (r.cos().abs(), r.sin().abs());
            let hw = (pad.width * ca + pad.height * sa) * 0.5;
            let hh = (pad.width * sa + pad.height * ca) * 0.5;
            return Ok([c.x - hw, c.y - hh, c.x + hw, c.y + hh]);
        }
        let bb = crate::pcb::placement_rules::courtyard_box(fp.x, fp.y, fp.rotation, fp);
        return Ok([bb.min_x, bb.min_y, bb.max_x, bb.max_y]);
    }
    if let Some(uid) = spec.get("uuid").and_then(Value::as_str) {
        if let Some(seg) = board.segments.iter().find(|s| s.uuid == uid) {
            let r = seg.width * 0.5;
            return Ok([
                seg.start.x.min(seg.end.x) - r,
                seg.start.y.min(seg.end.y) - r,
                seg.start.x.max(seg.end.x) + r,
                seg.start.y.max(seg.end.y) + r,
            ]);
        }
        if let Some(via) = board.vias.iter().find(|v| v.uuid == uid) {
            let r = via.size * 0.5;
            return Ok([via.pos.x - r, via.pos.y - r, via.pos.x + r, via.pos.y + r]);
        }
        return Err(format!("Track/via UUID '{}' not found.", uid));
    }
    Err("Item spec requires { ref, pad? } or { uuid }.".to_string())
}

/// Summarizes the PCB into functional macro-block sections (`SEC_POWER`, `SEC_MCU_CORE`,
/// `SEC_RF_WIRELESS`, `SEC_SENSOR_*`, `SEC_IO_PERIMETER`, etc.) so AI agents can inspect,
/// route, and verify large multi-domain boards one section at a time without context clutter.
pub fn summarize_board_sections(board: &PcbBoard, section_filter: Option<&str>) -> Value {
    let topology = crate::pcb::placement_topology::analyze_placement_topology(board);
    let sections = crate::pcb::placement_macro_blocks::summarize_sections_from_positions(board, &topology, None);
    let rats = summarize_ratsnest(board, None);
    let airwires = rats["airwires"].as_array().cloned().unwrap_or_default();

    let mut ref_to_sec: BTreeMap<String, String> = BTreeMap::new();
    for s in &sections {
        for r in &s.refs {
            ref_to_sec.insert(r.to_ascii_uppercase(), s.section_id.clone());
        }
    }

    let pad_ref = |rp: &str| -> String {
        rp.split('.').next().unwrap_or("").trim().to_ascii_uppercase()
    };

    if let Some(target_raw) = section_filter.map(str::trim).filter(|s| !s.is_empty()) {
        let target_u = target_raw.to_ascii_uppercase();
        let Some(sec) = sections.iter().find(|s| s.section_id.eq_ignore_ascii_case(&target_u)) else {
            return json!({
                "ok": false,
                "error": format!("Section '{}' not found.", target_raw),
                "available_sections": sections.iter().map(|s| &s.section_id).collect::<Vec<_>>(),
            });
        };
        let sec_refs: HashSet<String> = sec.refs.iter().map(|r| r.to_ascii_uppercase()).collect();
        let footprints: Vec<Value> = board
            .footprints
            .iter()
            .filter(|fp| sec_refs.contains(&fp.reference.to_ascii_uppercase()))
            .map(|fp| {
                json!({
                    "ref": fp.reference,
                    "value": fp.value,
                    "x_mm": (fp.x * 1000.0).round() / 1000.0,
                    "y_mm": (fp.y * 1000.0).round() / 1000.0,
                    "rotation_deg": fp.rotation,
                    "layer": fp.layer,
                    "pad_count": fp.pads.len(),
                })
            })
            .collect();
        let mut internal_airwires = Vec::new();
        let mut interface_airwires = Vec::new();
        for aw in &airwires {
            let fa = ref_to_sec.get(&pad_ref(aw["from_ref_pad"].as_str().unwrap_or("")));
            let fb = ref_to_sec.get(&pad_ref(aw["to_ref_pad"].as_str().unwrap_or("")));
            let a_in = fa.map(|s| s == &sec.section_id).unwrap_or(false);
            let b_in = fb.map(|s| s == &sec.section_id).unwrap_or(false);
            if a_in && b_in {
                internal_airwires.push(aw.clone());
            } else if a_in || b_in {
                interface_airwires.push(aw.clone());
            }
        }
        return json!({
            "mode": "section_detail",
            "section": sec,
            "footprints": footprints,
            "internal_unrouted_count": internal_airwires.len(),
            "interface_unrouted_count": interface_airwires.len(),
            "internal_airwires": internal_airwires,
            "interface_airwires": interface_airwires,
        });
    }

    let section_rows: Vec<Value> = sections
        .iter()
        .map(|sec| {
            let mut internal_unrouted = 0usize;
            let mut interface_unrouted = 0usize;
            for aw in &airwires {
                let fa = ref_to_sec.get(&pad_ref(aw["from_ref_pad"].as_str().unwrap_or("")));
                let fb = ref_to_sec.get(&pad_ref(aw["to_ref_pad"].as_str().unwrap_or("")));
                let a_in = fa.map(|s| s == &sec.section_id).unwrap_or(false);
                let b_in = fb.map(|s| s == &sec.section_id).unwrap_or(false);
                if a_in && b_in {
                    internal_unrouted += 1;
                } else if a_in || b_in {
                    interface_unrouted += 1;
                }
            }
            json!({
                "section_id": sec.section_id,
                "label": sec.label,
                "flow_rank": sec.flow_rank,
                "anchor_ref": sec.anchor_ref,
                "footprint_count": sec.footprint_count,
                "refs": sec.refs,
                "bounds_mm": sec.bounds_mm,
                "packing_density_pct": sec.packing_density_pct,
                "internal_nets_count": sec.internal_nets_count,
                "interface_nets": sec.interface_nets,
                "internal_unrouted_count": internal_unrouted,
                "interface_unrouted_count": interface_unrouted,
            })
        })
        .collect();

    json!({
        "mode": "overview",
        "section_count": section_rows.len(),
        "total_footprints": board.footprints.len(),
        "total_airwires": rats["total_airwires"],
        "sections": section_rows,
    })
}

/// Checks edge-to-edge clearance gap between two PCB items (`{ ref, pad? }` or `{ uuid }`).
pub fn check_item_clearance(
    board: &PcbBoard,
    item1: &Value,
    item2: &Value,
    min_clearance_mm: f64,
) -> Result<Value, String> {
    let b1 = resolve_item_aabb(board, item1)?;
    let b2 = resolve_item_aabb(board, item2)?;
    let dx = (b1[0] - b2[2]).max(b2[0] - b1[2]).max(0.0);
    let dy = (b1[1] - b2[3]).max(b2[1] - b1[3]).max(0.0);
    let gap_mm = (dx.hypot(dy) * 1000.0).round() / 1000.0;
    Ok(json!({
        "actual_clearance_mm": gap_mm,
        "required_clearance_mm": min_clearance_mm,
        "meets_requirement": gap_mm >= min_clearance_mm,
        "item1_bbox_mm": b1,
        "item2_bbox_mm": b2,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::pcb::sexpr::parse_sexpr;

    #[test]
    fn test_ratsnest_query_and_clearance() {
        let pcb = r#"(kicad_pcb (version 20240108)
          (general (thickness 1.6)) (layers (0 "F.Cu" signal) (31 "B.Cu" signal))
          (net 0 "") (net 1 "SIG")
          (footprint "R" (layer "F.Cu") (at 10 10 0)
            (property "Reference" "R1") (property "Value" "10k")
            (pad "1" smd rect (at 0 0) (size 1 1) (layers "F.Cu") (net 1 "SIG"))
          )
          (footprint "R" (layer "F.Cu") (at 20 10 0)
            (property "Reference" "R2") (property "Value" "10k")
            (pad "1" smd rect (at 0 0) (size 1 1) (layers "F.Cu") (net 1 "SIG"))
          )
        )"#;
        let board = PcbBoard::from_ast(&parse_sexpr(pcb).unwrap()).unwrap();
        let rn = summarize_ratsnest(&board, None);
        assert_eq!(rn["total_airwires"].as_u64(), Some(1));
        assert!((rn["total_airwire_length_mm"].as_f64().unwrap() - 10.0).abs() < 0.05);
        let clr = check_item_clearance(&board, &json!({"ref": "R1", "pad": "1"}), &json!({"ref": "R2", "pad": "1"}), 0.2).unwrap();
        assert_eq!(clr["meets_requirement"].as_bool(), Some(true));
        assert!((clr["actual_clearance_mm"].as_f64().unwrap() - 9.0).abs() < 0.05);

        let sec_ov = summarize_board_sections(&board, None);
        assert_eq!(sec_ov["mode"].as_str(), Some("overview"));
        assert!(sec_ov["section_count"].as_u64().unwrap_or(0) >= 1);
        let first_id = sec_ov["sections"][0]["section_id"].as_str().unwrap();
        let sec_det = summarize_board_sections(&board, Some(first_id));
        assert_eq!(sec_det["mode"].as_str(), Some("section_detail"));
        assert_eq!(sec_det["internal_unrouted_count"].as_u64(), Some(1));
    }
}

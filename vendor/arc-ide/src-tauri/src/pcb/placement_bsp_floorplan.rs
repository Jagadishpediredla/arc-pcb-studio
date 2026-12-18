//! Universal Area-Proportional BSP Interior Floorplan Synthesizer.
//!
//! Subtracts actual placed Wave 0 large perimeter obstacles (RF modules, large ports)
//! and partitions 100% of remaining interior space proportionally across all functional
//! sections sorted by electrical pull toward connected perimeter anchors.

use crate::pcb::geometry::BoundingBox2D;
use crate::pcb::model::PcbSemanticModel;
use crate::pcb::placement_legalizer::PlacedState;
use crate::pcb::placement_macro_blocks::partition_board_sections;
use crate::pcb::placement_rules::{
    classify_footprint, courtyard_box, round3, FloorplanBlock, FunctionalCluster,
};
use crate::pcb::placement_topology::PlacementTopology;
use std::collections::HashMap;

#[derive(Clone)]
struct BspSectionItem {
    section_id: String,
    refs: Vec<String>,
    weight: f64,
    pull_x: f64,
    pull_y: f64,
}

fn is_global_rail_net(net_name: &str) -> bool {
    let u = net_name.trim().to_ascii_uppercase();
    u.is_empty()
        || u.contains("GND")
        || u == "VSS"
        || u == "AGND"
        || u == "DGND"
        || u == "PGND"
        || u == "NC"
        || u.starts_with("UNCONNECTED")
}

fn split_free_regions_around_obstacle(
    inner: BoundingBox2D,
    obs: &BoundingBox2D,
) -> Vec<BoundingBox2D> {
    let pad = 1.25;
    let ox0 = (obs.min_x - pad).max(inner.min_x);
    let oy0 = (obs.min_y - pad).max(inner.min_y);
    let ox1 = (obs.max_x + pad).min(inner.max_x);
    let oy1 = (obs.max_y + pad).min(inner.max_y);
    if ox1 <= ox0 + 1.0 || oy1 <= oy0 + 1.0 {
        return vec![inner];
    }
    let min_side = 8.0;
    let mut best_pair: Vec<BoundingBox2D> = Vec::new();
    let mut best_area = 0.0;

    let mut cand_a = Vec::new();
    let right_w = inner.max_x - ox1;
    let left_w = ox0 - inner.min_x;
    if right_w >= min_side {
        cand_a.push(BoundingBox2D { min_x: ox1, min_y: oy0, max_x: inner.max_x, max_y: oy1 });
    }
    if left_w >= min_side {
        cand_a.push(BoundingBox2D { min_x: inner.min_x, min_y: oy0, max_x: ox0, max_y: oy1 });
    }
    if inner.max_y - oy1 >= min_side {
        cand_a.push(BoundingBox2D { min_x: inner.min_x, min_y: oy1, max_x: inner.max_x, max_y: inner.max_y });
    }
    if oy0 - inner.min_y >= min_side {
        cand_a.push(BoundingBox2D { min_x: inner.min_x, min_y: inner.min_y, max_x: inner.max_x, max_y: oy0 });
    }
    let area_a: f64 = cand_a.iter().map(|r| r.width() * r.height()).sum();
    if area_a > best_area {
        best_area = area_a;
        best_pair = cand_a;
    }

    let mut cand_b = Vec::new();
    if right_w >= min_side {
        cand_b.push(BoundingBox2D { min_x: ox1, min_y: inner.min_y, max_x: inner.max_x, max_y: inner.max_y });
    }
    if left_w >= min_side {
        cand_b.push(BoundingBox2D { min_x: inner.min_x, min_y: inner.min_y, max_x: ox0, max_y: inner.max_y });
    }
    if inner.max_y - oy1 >= min_side && (ox1 - ox0) >= min_side {
        cand_b.push(BoundingBox2D { min_x: ox0, min_y: oy1, max_x: ox1, max_y: inner.max_y });
    }
    if oy0 - inner.min_y >= min_side && (ox1 - ox0) >= min_side {
        cand_b.push(BoundingBox2D { min_x: ox0, min_y: inner.min_y, max_x: ox1, max_y: oy0 });
    }
    let area_b: f64 = cand_b.iter().map(|r| r.width() * r.height()).sum();
    if area_b > best_area {
        best_pair = cand_b;
    }

    if best_pair.is_empty() { vec![inner] } else { best_pair }
}

fn bsp_partition_region(
    rect: BoundingBox2D,
    mut items: Vec<BspSectionItem>,
    out: &mut Vec<FloorplanBlock>,
) {
    if items.is_empty() {
        return;
    }
    if items.len() == 1 {
        let it = items.remove(0);
        out.push(FloorplanBlock {
            name: it.section_id,
            refs: it.refs,
            region_x_mm: round3(rect.min_x),
            region_y_mm: round3(rect.min_y),
            width_mm: round3(rect.width().max(6.0)),
            height_mm: round3(rect.height().max(6.0)),
        });
        return;
    }
    let split_x = rect.width() >= rect.height();
    items.sort_by(|a, b| {
        let ka = if split_x { a.pull_x } else { a.pull_y };
        let kb = if split_x { b.pull_x } else { b.pull_y };
        ka.partial_cmp(&kb)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| a.section_id.cmp(&b.section_id))
    });
    let total_w: f64 = items.iter().map(|i| i.weight).sum::<f64>().max(1.0);
    let mut acc = 0.0;
    let mut split_idx = 1usize;
    let mut best_diff = f64::INFINITY;
    for (i, it) in items.iter().enumerate() {
        if i + 1 == items.len() {
            break;
        }
        acc += it.weight;
        let diff = (acc - total_w * 0.5).abs();
        if diff < best_diff {
            best_diff = diff;
            split_idx = i + 1;
        }
    }
    let right_items = items.split_off(split_idx);
    let left_w: f64 = items.iter().map(|i| i.weight).sum::<f64>().max(1.0);
    let frac = (left_w / total_w).clamp(0.24, 0.76);
    let (r_left, r_right) = if split_x {
        let mx = rect.min_x + rect.width() * frac;
        (
            BoundingBox2D { min_x: rect.min_x, min_y: rect.min_y, max_x: mx, max_y: rect.max_y },
            BoundingBox2D { min_x: mx, min_y: rect.min_y, max_x: rect.max_x, max_y: rect.max_y },
        )
    } else {
        let my = rect.min_y + rect.height() * frac;
        (
            BoundingBox2D { min_x: rect.min_x, min_y: rect.min_y, max_x: rect.max_x, max_y: my },
            BoundingBox2D { min_x: rect.min_x, min_y: my, max_x: rect.max_x, max_y: rect.max_y },
        )
    };
    bsp_partition_region(r_left, items, out);
    bsp_partition_region(r_right, right_items, out);
}

pub(crate) fn synthesize_auto_floorplan_blocks_with_anchors(
    model: &PcbSemanticModel,
    topology: &PlacementTopology,
    placed_anchors: &[PlacedState],
    bbox: &BoundingBox2D,
    margin: f64,
) -> Vec<FloorplanBlock> {
    let sections = partition_board_sections(model, topology);
    let inset = margin + 2.5;
    let inner = BoundingBox2D {
        min_x: bbox.min_x + inset,
        min_y: bbox.min_y + inset,
        max_x: (bbox.max_x - inset).max(bbox.min_x + inset + 12.0),
        max_y: (bbox.max_y - inset).max(bbox.min_y + inset + 12.0),
    };
    let cx = (inner.min_x + inner.max_x) * 0.5;
    let cy = (inner.min_y + inner.max_y) * 0.5;

    let mut anchor_net_pts: HashMap<u32, Vec<(f64, f64)>> = HashMap::new();
    let mut obstacles: Vec<BoundingBox2D> = Vec::new();
    for st in placed_anchors {
        let fp = &model.footprints[st.fp_idx];
        let rad = st.rot.to_radians();
        let (c, s_rad) = (rad.cos(), rad.sin());
        for p in &fp.pads {
            if p.net_id > 0 && !is_global_rail_net(&p.net_name) {
                let wx = st.x + p.rel_x * c - p.rel_y * s_rad;
                let wy = st.y + p.rel_x * s_rad + p.rel_y * c;
                anchor_net_pts.entry(p.net_id).or_default().push((wx, wy));
            }
        }
        let eff_area = fp.effective_courtyard_area();
        if st.cluster == FunctionalCluster::RfWirelessModule || eff_area >= 120.0 {
            for sb in fp.world_sub_courtyard_boxes_on_layer(st.x, st.y, st.rot, &st.layer) {
                let clipped = BoundingBox2D {
                    min_x: sb.min_x.max(inner.min_x),
                    min_y: sb.min_y.max(inner.min_y),
                    max_x: sb.max_x.min(inner.max_x),
                    max_y: sb.max_y.min(inner.max_y),
                };
                if clipped.width() >= 2.0 && clipped.height() >= 2.0 {
                    obstacles.push(clipped);
                }
            }
        }
    }

    let mut regions: Vec<BoundingBox2D> = vec![inner];
    for obs in &obstacles {
        let mut next_regions = Vec::new();
        for reg in &regions {
            if reg.overlap_area(obs).2 > 2.0 {
                for sub in split_free_regions_around_obstacle(reg.clone(), obs) {
                    if sub.width() >= 6.0 && sub.height() >= 6.0 {
                        next_regions.push(sub);
                    }
                }
            } else {
                next_regions.push(reg.clone());
            }
        }
        if !next_regions.is_empty() {
            regions = next_regions;
        }
    }

    let mut items: Vec<BspSectionItem> = Vec::new();
    for (sec_ord, sec) in sections.into_iter().enumerate() {
        if sec.section_id == "SEC_MECHANICAL" {
            continue;
        }
        let mut refs = Vec::new();
        let mut area_sum = 0.0;
        let mut px_sum = 0.0;
        let mut py_sum = 0.0;
        let mut pw_sum = 0.0;
        for &i in &sec.fp_indices {
            let fp = &model.footprints[i];
            let cl = classify_footprint(fp);
            if matches!(
                cl,
                FunctionalCluster::EdgeConnector
                    | FunctionalCluster::RfWirelessModule
                    | FunctionalCluster::MechanicalLocked
                    | FunctionalCluster::UserButton
            ) {
                continue;
            }
            refs.push(fp.reference.clone());
            area_sum += fp.effective_courtyard_area();
            for p in &fp.pads {
                if let Some(pts) = anchor_net_pts.get(&p.net_id) {
                    let w = if p.net_name.starts_with('+') || p.net_name.to_uppercase().contains("VBUS") {
                        0.6
                    } else {
                        1.4
                    };
                    for &(ax, ay) in pts {
                        px_sum += ax * w;
                        py_sum += ay * w;
                        pw_sum += w;
                    }
                }
            }
        }
        if refs.is_empty() {
            continue;
        }
        let (pull_x, pull_y) = if pw_sum > 0.05 {
            (px_sum / pw_sum, py_sum / pw_sum)
        } else {
            let angle = (sec_ord as f64) * 2.399963;
            (cx + inner.width() * 0.25 * angle.cos(), cy + inner.height() * 0.25 * angle.sin())
        };
        items.push(BspSectionItem {
            section_id: sec.section_id,
            refs,
            weight: (area_sum * 2.0 + 28.0).max(32.0),
            pull_x,
            pull_y,
        });
    }

    if items.is_empty() {
        return Vec::new();
    }

    let mut region_buckets: Vec<Vec<BspSectionItem>> = vec![Vec::new(); regions.len()];
    if regions.len() == 1 {
        region_buckets[0] = items;
    } else {
        let total_reg_area: f64 = regions.iter().map(|r| r.width() * r.height()).sum::<f64>().max(1.0);
        let total_item_w: f64 = items.iter().map(|it| it.weight).sum::<f64>().max(1.0);
        let target_w: Vec<f64> = regions
            .iter()
            .map(|r| (r.width() * r.height() / total_reg_area) * total_item_w)
            .collect();
        let mut used_w = vec![0.0_f64; regions.len()];
        items.sort_by(|a, b| b.weight.partial_cmp(&a.weight).unwrap_or(std::cmp::Ordering::Equal));
        for it in items {
            let mut best_ri = 0usize;
            let mut best_cost = f64::INFINITY;
            for (ri, reg) in regions.iter().enumerate() {
                let rcx = (reg.min_x + reg.max_x) * 0.5;
                let rcy = (reg.min_y + reg.max_y) * 0.5;
                let dist = (it.pull_x - rcx).hypot(it.pull_y - rcy);
                let fill_ratio = used_w[ri] / target_w[ri].max(1.0);
                let empty_bonus = if region_buckets[ri].is_empty() { -4.0 } else { 0.0 };
                let overfill_pen = (fill_ratio * 24.0).max(0.0);
                let cost = dist + overfill_pen + empty_bonus;
                if cost < best_cost {
                    best_cost = cost;
                    best_ri = ri;
                }
            }
            used_w[best_ri] += it.weight;
            region_buckets[best_ri].push(it);
        }
    }

    let mut out = Vec::new();
    for (reg, bucket) in regions.into_iter().zip(region_buckets.into_iter()) {
        bsp_partition_region(reg, bucket, &mut out);
    }
    out
}

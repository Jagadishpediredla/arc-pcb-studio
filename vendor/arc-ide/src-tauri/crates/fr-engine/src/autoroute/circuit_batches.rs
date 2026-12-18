//! Circuit-Aware Hierarchical Routing Batch Classifier & 3-Level Escalating Corridors.
//!
//! Classifies unrouted connections by electrical role (`Plane`, `Critical`,
//! `LocalShort`, `InterBlock`, `PowerRail`), orders Pass 1 so critical & short
//! local connections route first inside tight Level-0 micro-windows (`±2.0 mm`)
//! before inter-block trunks (`Level-1` global corridors) and power rails, while
//! Pass 2+ automatically escalates to full-board search (`Level-2`).

use fr_geom::int_box::IntBox;

use crate::autoroute::global_router::GlobalGuideMap;
use crate::board::{ItemKey, RoutingBoard};

#[derive(Copy, Clone, Eq, PartialEq, Ord, PartialOrd, Debug)]
pub enum BatchTier {
    Plane = 0,
    Critical = 1,
    IcEscape = 2,
    LocalShort = 3,
    InterBlock = 4,
    PowerRail = 5,
}

fn classify_net_name(name: &str) -> BatchTier {
    let u = name.trim().to_ascii_uppercase();
    if u.contains("CLK")
        || u.contains("XTAL")
        || u.contains("OSC")
        || u.ends_with("_P")
        || u.ends_with("_N")
        || u.ends_with('+')
        || u.ends_with('-')
    {
        return BatchTier::Critical;
    }
    if u == "GND"
        || u == "AGND"
        || u == "DGND"
        || u == "PGND"
        || u == "VSS"
        || u.contains("VCC")
        || u.contains("VDD")
        || u.contains("3V3")
        || u.contains("5V")
        || u.contains("VBUS")
        || u.contains("VBAT")
        || u.contains("VIN")
    {
        return BatchTier::PowerRail;
    }
    BatchTier::InterBlock
}

/// Orders `items` by circuit-aware batch tier and applies Level-0 micro-windows
/// (`±2.0 mm`) for short local connections in `guides.corridors`.
pub fn apply_circuit_batches_and_corridors(
    board: &RoutingBoard,
    items: &mut Vec<ItemKey>,
    guides: &mut GlobalGuideMap,
) {
    let bb = board.bounding_box;
    let units_per_mm = board.communication.get_resolution(crate::structure::Unit::Mm).max(1.0);
    let short_thresh_mm = 8.0;
    let micro_pad = (2.5 * units_per_mm).round() as i32;

    // Identify dense multi-pin ICs/QFNs/connectors (>= 12 pins) and all nets connected to them
    // so fine-pitch IC signal pins escape FIRST before surrounding passives fence their perimeter.
    let mut comp_pin_counts: std::collections::HashMap<i32, usize> = std::collections::HashMap::new();
    for p in board.get_pins() {
        let cno = board.item(p).component_no();
        if cno > 0 {
            *comp_pin_counts.entry(cno).or_insert(0) += 1;
        }
    }
    let mut dense_ic_nets: std::collections::HashSet<i32> = std::collections::HashSet::new();
    for p in board.get_pins() {
        let it = board.item(p);
        let cno = it.component_no();
        if cno > 0 && comp_pin_counts.get(&cno).copied().unwrap_or(0) >= 12 {
            for &n in it.net_numbers() {
                if n > 0 {
                    dense_ic_nets.insert(n);
                }
            }
        }
    }

    let mut keyed: Vec<(BatchTier, i64, ItemKey)> = Vec::with_capacity(items.len());
    for &k in items.iter() {
        let it = board.item(k);
        let id = it.id().0;
        let mut tier = BatchTier::InterBlock;
        let mut is_plane = false;
        let mut is_two_pin_net = false;
        let mut touches_dense_ic = false;
        if it.net_count() > 0 {
            let net_no = it.net_number(0);
            is_two_pin_net = board.connectable_item_count(net_no) <= 2;
            touches_dense_ic = dense_ic_nets.contains(&net_no);
            if let Some(net) = board.rules.nets.get(net_no) {
                if net.contains_plane() {
                    is_plane = true;
                    tier = BatchTier::Plane;
                } else {
                    tier = classify_net_name(&net.name);
                }
            }
        }
        if !is_plane && tier == BatchTier::InterBlock && touches_dense_ic {
            tier = BatchTier::IcEscape;
        }
        let span_sq = if let Some(&cbox) = guides.conn_boxes.get(&id) {
            let w = (cbox.ur.x as i64 - cbox.ll.x as i64).abs();
            let h = (cbox.ur.y as i64 - cbox.ll.y as i64).abs();
            let span_mm = ((w + h) as f64) / units_per_mm;
            if !is_plane && tier == BatchTier::InterBlock && span_mm <= short_thresh_mm {
                tier = BatchTier::LocalShort;
                // Only apply Level-0 micro-window to 2-pin non-IC passives; buses/IC pins need open escape.
                if is_two_pin_net {
                    let micro = IntBox::new(
                        cbox.ll.x.saturating_sub(micro_pad).max(bb.ll.x),
                        cbox.ll.y.saturating_sub(micro_pad).max(bb.ll.y),
                        cbox.ur.x.saturating_add(micro_pad).min(bb.ur.x),
                        cbox.ur.y.saturating_add(micro_pad).min(bb.ur.y),
                    );
                    guides.corridors.insert(id, micro);
                }
            }
            w.saturating_mul(w).saturating_add(h.saturating_mul(h))
        } else {
            i64::MAX
        };
        keyed.push((tier, span_sq, k));
    }

    keyed.sort_by_key(|&(t, d2, _)| (t, d2));
    items.clear();
    items.extend(keyed.into_iter().map(|(_, _, k)| k));
}

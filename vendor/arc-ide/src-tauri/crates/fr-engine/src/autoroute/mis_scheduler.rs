//! Maximum Independent Set (MIS) Conflict-Graph Wave Scheduler.
//!
//! Partitions connections into disjoint waves where no two connections in the
//! same wave share a net or have overlapping padded bounding boxes, enabling
//! conflict-free parallel routing in `autoroute_pass_parallel`.

use std::collections::{HashMap, HashSet};

use fr_geom::int_box::IntBox;

use crate::board::{ItemKey, RoutingBoard};
use crate::ids::ItemId;

#[derive(Clone, Copy)]
struct ConnNode {
    id: ItemId,
    net: i32,
    ll_x: i64,
    ll_y: i64,
    ur_x: i64,
    ur_y: i64,
}

/// Orders `items` into greedy Maximum Independent Set (MIS) waves so that
/// consecutive connections in each wave are spatially disjoint and net-disjoint.
pub fn order_into_mis_waves(
    board: &RoutingBoard,
    items: &[ItemKey],
    conn_boxes: &HashMap<i32, IntBox>,
    margin: i64,
) -> Vec<ItemId> {
    if items.len() <= 4 {
        return items.iter().map(|&k| board.item(k).id()).collect();
    }

    let mut nodes: Vec<ConnNode> = Vec::with_capacity(items.len());
    for &k in items {
        let it = board.item(k);
        let id = it.id();
        let net = if it.net_count() == 1 { it.net_number(0) } else { -1 };
        let bb = conn_boxes
            .get(&id.0)
            .copied()
            .unwrap_or_else(|| it.bounding_box(board));
        nodes.push(ConnNode {
            id,
            net,
            ll_x: bb.ll.x as i64 - margin,
            ll_y: bb.ll.y as i64 - margin,
            ur_x: bb.ur.x as i64 + margin,
            ur_y: bb.ur.y as i64 + margin,
        });
    }

    let mut assigned = vec![false; nodes.len()];
    let mut ordered = Vec::with_capacity(nodes.len());
    let mut remaining = nodes.len();

    while remaining > 0 {
        let mut wave_rects: Vec<(i64, i64, i64, i64)> = Vec::new();
        let mut wave_nets: HashSet<i32> = HashSet::new();

        for (i, n) in nodes.iter().enumerate() {
            if assigned[i] {
                continue;
            }
            if n.net > 0 && wave_nets.contains(&n.net) {
                continue;
            }
            let conflicts = wave_rects.iter().any(|&(ax0, ay0, ax1, ay1)| {
                ax0 <= n.ur_x && n.ll_x <= ax1 && ay0 <= n.ur_y && n.ll_y <= ay1
            });
            if !conflicts {
                assigned[i] = true;
                remaining -= 1;
                if n.net > 0 {
                    wave_nets.insert(n.net);
                }
                wave_rects.push((n.ll_x, n.ll_y, n.ur_x, n.ur_y));
                ordered.push(n.id);
            }
        }
    }

    ordered
}

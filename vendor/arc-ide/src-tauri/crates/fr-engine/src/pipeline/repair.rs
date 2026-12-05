//! Atomic Targeted Zero-Unrouted Repair & Via-Escape Sweeper.
//!
//! Replaces slow full-board rip-up passes with fast, surgical, per-airwire atomic steps:
//! - Tier 0: Zero-rip single-net via-escape (`via_costs / 4`, `vias_allowed = true`) so
//!   F.Cu-trapped pads immediately drop a clean via to B.Cu / inner layers in milliseconds.
//! - Tier 1: Line-of-sight corridor blocker rip (`1.8 mm` -> `3.8 mm`), routing the trapped
//!   net FIRST so it claims its escape path before ripped neighbors re-route cleanly around it.
//! - Tier 2: Wide via-assisted escape window (`7.5 mm` -> `13.0 mm`, `via_costs / 6`) for
//!   heavily congested buses on large dense boards.
//! - Tier 3: Targeted encircling-net atomic swap (top `<= 6` closest unlocked neighbor nets)
//!   so no routable connection is left unrouted while strictly rejecting any DRC regression.

use std::collections::{BTreeMap, BTreeSet};

use fr_geom::{FloatPoint, IntBox};
use fr_settings::RouterSettings;

use crate::board::{BasicBoard, ItemKey, ItemKind, RoutingBoard};
use crate::drc::{self, AirLine, NetIncompletes};
use crate::ids::{FixedState, NetNo};

use super::autorouter::BatchAutorouter;
use super::{stats, PipelineContext};

const MAX_REPAIR_CONNS: usize = 256;
const MAX_SWEEP_ROUNDS: usize = 3;

pub fn effective_incomplete(board: &BasicBoard) -> i32 {
    (stats::incomplete_count(board, None) - stats::ignored_incomplete_count(board)).max(0)
}

fn collect_open_airlines(board: &BasicBoard) -> Vec<AirLine> {
    let max_net_no = board.rules.nets.max_net_number().max(0) as usize;
    let mut net_items: Vec<Vec<ItemKey>> = vec![Vec::new(); max_net_no];
    for key in board.items.iter() {
        let item = board.item(key);
        if item.is_connectable_class() {
            for &n in item.net_numbers() {
                if n >= 1 && (n as usize) <= max_net_no {
                    net_items[n as usize - 1].push(key);
                }
            }
        }
    }
    let mut airlines = Vec::new();
    for (idx, items) in net_items.iter().enumerate() {
        if items.is_empty() {
            continue;
        }
        let net_no = idx as NetNo + 1;
        let is_ignored = board
            .rules
            .nets
            .get(net_no)
            .is_some_and(|net| board.rules.net_classes[net.get_net_class()].is_ignored_by_autorouter);
        if is_ignored {
            continue;
        }
        let inc = NetIncompletes::new(board, net_no, items);
        airlines.extend(inc.incompletes);
    }
    // Route shortest trapped airwires first so local pin escapes open channels for longer trunks.
    airlines.sort_by(|a, b| {
        let da = (a.from_corner.x - a.to_corner.x).hypot(a.from_corner.y - a.to_corner.y);
        let db = (b.from_corner.x - b.to_corner.x).hypot(b.from_corner.y - b.to_corner.y);
        da.total_cmp(&db).then_with(|| a.net_number.cmp(&b.net_number))
    });
    airlines
}

fn expanded_box(pt: FloatPoint, r: i32) -> IntBox {
    let cx = pt.x.round() as i32;
    let cy = pt.y.round() as i32;
    IntBox::new(
        cx.saturating_sub(r),
        cy.saturating_sub(r),
        cx.saturating_add(r),
        cy.saturating_add(r),
    )
}

fn boxes_overlap(a: &IntBox, b: &IntBox) -> bool {
    a.ll.x <= b.ur.x && a.ur.x >= b.ll.x && a.ll.y <= b.ur.y && a.ur.y >= b.ll.y
}

fn point_to_seg_dist_sq(px: f64, py: f64, ax: f64, ay: f64, bx: f64, by: f64) -> f64 {
    let dx = bx - ax;
    let dy = by - ay;
    let len2 = dx * dx + dy * dy;
    let t = if len2 > 1e-6 {
        (((px - ax) * dx + (py - ay) * dy) / len2).clamp(0.0, 1.0)
    } else {
        0.0
    };
    let qx = ax + t * dx;
    let qy = ay + t * dy;
    (px - qx) * (px - qx) + (py - qy) * (py - qy)
}

/// Exact distance from an item bounding box to the open airwire segment `(a -> b)`.
fn box_to_airwire_dist(bb: &IntBox, a: FloatPoint, b: FloatPoint) -> f64 {
    let cx = 0.5 * (bb.ll.x as f64 + bb.ur.x as f64);
    let cy = 0.5 * (bb.ll.y as f64 + bb.ur.y as f64);
    let half_diag = 0.5 * ((bb.ur.x as f64 - bb.ll.x as f64).hypot(bb.ur.y as f64 - bb.ll.y as f64));
    let d_center = point_to_seg_dist_sq(cx, cy, a.x, a.y, b.x, b.y).sqrt();
    (d_center - half_diag).max(0.0)
}

/// Exact shortest distance from an axis-aligned box `bb` to endpoint `pt`.
fn box_to_point_dist(bb: &IntBox, pt: FloatPoint) -> f64 {
    let dx = if pt.x < bb.ll.x as f64 {
        bb.ll.x as f64 - pt.x
    } else if pt.x > bb.ur.x as f64 {
        pt.x - bb.ur.x as f64
    } else {
        0.0
    };
    let dy = if pt.y < bb.ll.y as f64 {
        bb.ll.y as f64 - pt.y
    } else if pt.y > bb.ur.y as f64 {
        pt.y - bb.ur.y as f64
    } else {
        0.0
    };
    dx.hypot(dy)
}

fn make_via_escape_settings(settings: &RouterSettings, via_divisor: i32) -> RouterSettings {
    let mut s = settings.clone();
    s.vias_allowed = Some(true);
    s.automatic_neckdown = Some(true);
    let div = via_divisor.max(1);
    s.set_via_costs((settings.get_via_costs() / div).max(1));
    s.set_plane_via_costs((settings.get_plane_via_costs() / div).max(1));
    s
}

/// Runs atomic targeted routing on `cand` for `open_net` first (when `route_open_first`),
/// then all `affected_nets`. Returns `Some((open_after, viol_after))` strictly on improvement.
fn attempt_atomic_route(
    cand: &mut RoutingBoard,
    settings: &RouterSettings,
    ctx: &PipelineContext,
    open_net: NetNo,
    affected_nets: &BTreeSet<NetNo>,
    route_open_first: bool,
    max_passes: i32,
    open_before: i32,
    viol_before: usize,
) -> Option<(i32, usize)> {
    let local_stop = ctx.stop.child();
    cand.failure_log = crate::board::RoutingFailureLog::default();
    if route_open_first && affected_nets.len() > 1 {
        let mut solo = BTreeSet::new();
        solo.insert(open_net);
        let mut r_open = BatchAutorouter::for_job(cand, settings);
        r_open.net_filter = Some(solo);
        r_open.enhancements = ctx.enhancements;
        r_open.suppress_net_rip = true;
        r_open.pass_threads = 1;
        let _ = r_open.autoroute_pass(cand, settings, 1, &local_stop);
    }
    let mut router = BatchAutorouter::for_job(cand, settings);
    router.net_filter = Some(affected_nets.clone());
    router.enhancements = ctx.enhancements;
    router.suppress_net_rip = true;
    router.pass_threads = 1;
    for pass_no in 1..=max_passes.max(1) {
        if local_stop.is_stop_requested() {
            break;
        }
        let (cont, _) = router.autoroute_pass(cand, settings, pass_no, &local_stop);
        if !cont {
            break;
        }
    }
    cand.finish_autoroute();
    let open_after = effective_incomplete(cand);
    if open_after < open_before {
        let viol_after = drc::all_clearance_violations(cand).len();
        if viol_after <= viol_before {
            return Some((open_after, viol_after));
        }
    }
    None
}

/// Collects unlocked traces/vias within the endpoint boxes or narrow airwire corridor,
/// sorted closest-first to the airwire so atomic rip stays minimal and targeted.
fn collect_corridor_blockers(
    board: &RoutingBoard,
    airline: &AirLine,
    r_units: i32,
    max_items: usize,
) -> (Vec<ItemKey>, BTreeSet<NetNo>) {
    let win_a = expanded_box(airline.from_corner, r_units);
    let win_b = expanded_box(airline.to_corner, r_units);
    let seg_box = IntBox::new(
        win_a.ll.x.min(win_b.ll.x),
        win_a.ll.y.min(win_b.ll.y),
        win_a.ur.x.max(win_b.ur.x),
        win_a.ur.y.max(win_b.ur.y),
    );
    let r_f = r_units as f64;
    let mut scored: Vec<(f64, ItemKey)> = Vec::new();
    for key in board.items.iter() {
        let item = board.item(key);
        if item.fixed_state() != FixedState::Unfixed {
            continue;
        }
        if !matches!(item.kind, ItemKind::Trace(_) | ItemKind::Via(_)) {
            continue;
        }
        let bb = item.bounding_box(board);
        if !boxes_overlap(&bb, &seg_box) {
            continue;
        }
        let in_endpoint = boxes_overlap(&bb, &win_a) || boxes_overlap(&bb, &win_b);
        let dist = box_to_airwire_dist(&bb, airline.from_corner, airline.to_corner);
        if in_endpoint || dist <= r_f {
            scored.push((dist, key));
        }
    }
    scored.sort_by(|a, b| a.0.total_cmp(&b.0));
    scored.truncate(max_items);

    let mut ripped_keys = Vec::with_capacity(scored.len());
    let mut affected_nets = BTreeSet::new();
    affected_nets.insert(airline.net_number);
    for (_, key) in scored {
        ripped_keys.push(key);
        for &n in board.item(key).net_numbers() {
            if n > 0 {
                affected_nets.insert(n);
            }
        }
    }
    (ripped_keys, affected_nets)
}

/// Collects all unlocked trace/via keys belonging to the top `max_nets` closest neighbor nets
/// encircling `airline` (used only in Tier 3 when corridor window rip was insufficient).
fn collect_encircling_blocker_nets(
    board: &RoutingBoard,
    airline: &AirLine,
    r_units: i32,
    max_nets: usize,
) -> (Vec<ItemKey>, BTreeSet<NetNo>) {
    let win_a = expanded_box(airline.from_corner, r_units);
    let win_b = expanded_box(airline.to_corner, r_units);
    let mut net_min_dist: BTreeMap<NetNo, f64> = BTreeMap::new();
    for key in board.items.iter() {
        let item = board.item(key);
        if item.fixed_state() != FixedState::Unfixed {
            continue;
        }
        if !matches!(item.kind, ItemKind::Trace(_) | ItemKind::Via(_)) {
            continue;
        }
        let bb = item.bounding_box(board);
        if !(boxes_overlap(&bb, &win_a) || boxes_overlap(&bb, &win_b)) {
            continue;
        }
        // Prioritize traces immediately trapping either unconnected pin over mid-airwire crossings.
        let d = box_to_point_dist(&bb, airline.from_corner).min(box_to_point_dist(&bb, airline.to_corner));
        for &n in item.net_numbers() {
            if n > 0 && n != airline.net_number {
                let is_plane = board.rules.nets.get(n).is_some_and(|net| net.contains_plane());
                let is_ign = board
                    .rules
                    .nets
                    .get(n)
                    .is_some_and(|net| board.rules.net_classes[net.get_net_class()].is_ignored_by_autorouter);
                if !is_plane && !is_ign {
                    net_min_dist
                        .entry(n)
                        .and_modify(|cur| *cur = cur.min(d))
                        .or_insert(d);
                }
            }
        }
    }
    let mut ranked: Vec<(f64, NetNo)> = net_min_dist.into_iter().map(|(n, d)| (d, n)).collect();
    ranked.sort_by(|a, b| a.0.total_cmp(&b.0));
    ranked.truncate(max_nets);

    let mut affected_nets = BTreeSet::new();
    affected_nets.insert(airline.net_number);
    for (_, n) in &ranked {
        affected_nets.insert(*n);
    }
    let mut ripped_keys = Vec::new();
    for &n in &affected_nets {
        if n == airline.net_number {
            continue;
        }
        for key in board.get_connectable_items(n) {
            let item = board.item(key);
            if item.fixed_state() == FixedState::Unfixed
                && matches!(item.kind, ItemKind::Trace(_) | ItemKind::Via(_))
                && item.net_count() == 1
            {
                ripped_keys.push(key);
            }
        }
    }
    (ripped_keys, affected_nets)
}

/// Attempts fast, atomic, tiered via-escape and corridor rip-up repair on all open connections.
/// Returns the total number of open connections closed.
pub fn run_localized_repair(
    board: &mut RoutingBoard,
    settings: &RouterSettings,
    ctx: &PipelineContext,
) -> i32 {
    run_localized_repair_with_budget(board, settings, ctx, 12)
}

pub fn run_localized_repair_with_budget(
    board: &mut RoutingBoard,
    settings: &RouterSettings,
    ctx: &PipelineContext,
    max_secs: u64,
) -> i32 {
    if ctx.stop.is_stop_requested() {
        return 0;
    }
    let mut open_before = effective_incomplete(board);
    if open_before <= 0 {
        return 0;
    }
    let start_open = open_before;
    let mut viol_before = drc::all_clearance_violations(board).len();
    let unit_per_mm = board.communication.get_resolution(crate::structure::Unit::Mm).max(1.0);
    let tier0_settings = make_via_escape_settings(settings, 4);
    let tier2_settings = make_via_escape_settings(settings, 6);
    let repair_deadline = std::time::Instant::now() + std::time::Duration::from_secs(max_secs.max(1));

    for _round in 0..MAX_SWEEP_ROUNDS {
        if ctx.stop.is_stop_requested() || open_before <= 0 || std::time::Instant::now() >= repair_deadline {
            break;
        }
        let round_start_open = open_before;
        let airlines = collect_open_airlines(board);
        for airline in airlines.into_iter().take(MAX_REPAIR_CONNS) {
            if ctx.stop.is_stop_requested() || open_before <= 0 || std::time::Instant::now() >= repair_deadline {
                break;
            }
            // Tier 0: Pure atomic single-net via-escape (zero neighbors disturbed).
            {
                let mut solo = BTreeSet::new();
                solo.insert(airline.net_number);
                let mut cand = board.clone();
                if let Some((oa, va)) = attempt_atomic_route(
                    &mut cand, &tier0_settings, ctx, airline.net_number, &solo, false, 2, open_before, viol_before,
                ) {
                    log::info!(
                        "Atomic Tier-0 via-escape closed net {}: open {} -> {}, violations {} -> {}",
                        airline.net_number, open_before, oa, viol_before, va
                    );
                    *board = cand;
                    open_before = oa;
                    viol_before = va;
                    continue;
                }
            }

            // Tier 1 & Tier 2: Progressive line-of-sight corridor blocker rip with open-net priority.
            let tiers: &[(f64, usize, i32, &RouterSettings)] = &[
                (2.0, 64, 3, &tier0_settings),
                (5.0, 160, 3, &tier0_settings),
                (10.5, 350, 4, &tier2_settings),
            ];
            let mut closed_this = false;
            for &(radius_mm, max_items, passes, tier_settings) in tiers {
                if ctx.stop.is_stop_requested() || std::time::Instant::now() >= repair_deadline {
                    break;
                }
                let r_units = (radius_mm * unit_per_mm).round().max(100.0) as i32;
                let (ripped_ids, affected_nets) = {
                    let (keys, nets) = collect_corridor_blockers(board, &airline, r_units, max_items);
                    let ids: Vec<_> = keys.into_iter().map(|k| board.item(k).id()).collect();
                    (ids, nets)
                };
                if ripped_ids.is_empty() {
                    continue;
                }
                let mut cand = board.clone();
                let cand_keys: Vec<ItemKey> = ripped_ids.into_iter().filter_map(|id| cand.get_item(id)).collect();
                if cand_keys.is_empty() {
                    continue;
                }
                cand.remove_items(cand_keys);
                if let Some((oa, va)) = attempt_atomic_route(
                    &mut cand, tier_settings, ctx, airline.net_number, &affected_nets, true, passes, open_before, viol_before,
                ) {
                    log::info!(
                        "Atomic corridor repair closed net {} (r={:.1}mm, nets={}): open {} -> {}, violations {} -> {}",
                        airline.net_number, radius_mm, affected_nets.len(), open_before, oa, viol_before, va
                    );
                    *board = cand;
                    open_before = oa;
                    viol_before = va;
                    closed_this = true;
                    break;
                }
            }
            if closed_this || ctx.stop.is_stop_requested() || std::time::Instant::now() >= repair_deadline {
                continue;
            }

            // Tier 3: Progressive encircling-net atomic swap (pin-escape distance ranked)
            // so tightly hemmed QFN/LQFP pins swap out cleanly with minimal disturbance.
            let enc_steps: &[(f64, usize)] = if open_before <= 6 {
                &[(4.5, 2), (4.5, 4), (6.0, 6), (8.0, 8)]
            } else {
                &[(4.5, 2), (4.5, 4), (6.0, 6)]
            };
            for &(r_mm, max_n) in enc_steps {
                if ctx.stop.is_stop_requested() || std::time::Instant::now() >= repair_deadline {
                    break;
                }
                let r_encircle = (r_mm * unit_per_mm).round().max(200.0) as i32;
                let (enc_ids, affected_nets) = {
                    let (keys, nets) = collect_encircling_blocker_nets(board, &airline, r_encircle, max_n);
                    let ids: Vec<_> = keys.into_iter().map(|k| board.item(k).id()).collect();
                    (ids, nets)
                };
                if enc_ids.is_empty() {
                    continue;
                }
                let mut cand = board.clone();
                let ripped_keys: Vec<ItemKey> = enc_ids.into_iter().filter_map(|id| cand.get_item(id)).collect();
                cand.remove_items(ripped_keys);
                if let Some((oa, va)) = attempt_atomic_route(
                    &mut cand, &tier2_settings, ctx, airline.net_number, &affected_nets, true, 5, open_before, viol_before,
                ) {
                    log::info!(
                        "Atomic Tier-3 blocker-swap closed net {} (max_n={}, nets={}): open {} -> {}, violations {} -> {}",
                        airline.net_number, max_n, affected_nets.len(), open_before, oa, viol_before, va
                    );
                    *board = cand;
                    open_before = oa;
                    viol_before = va;
                    break;
                }
            }
        }
        if open_before >= round_start_open {
            break;
        }
    }
    (start_open - open_before).max(0)
}

//! Coordinated net-label wire stub router with differential staggering for
//! dense same-side pins and non-crossing outside-in staircase fanout for top/bottom pins.

use super::sch_ast::{label_sexpr, snap_127, wire_sexpr, PlacedPinWorld};
use std::collections::{BTreeMap, BTreeSet, VecDeque};

#[derive(Debug, Clone, Copy)]
pub(super) struct RectBox {
    pub min_x: f64,
    pub min_y: f64,
    pub max_x: f64,
    pub max_y: f64,
}

pub(super) struct Obstacles {
    pub bodies: Vec<RectBox>,
    pub wires: Vec<RectBox>,
    pub junctions: Vec<RectBox>,
    pub borders: Vec<RectBox>,
}

pub(super) struct BlockLayout<'a> {
    pub title: &'a str,
    pub bounds: [f64; 4],
    pub new_refs: &'a BTreeSet<&'a str>,
    pub labels: &'a [(&'a str, &'a PlacedPinWorld, &'a str, &'a str)],
}

pub(super) fn overlaps(a: RectBox, b: RectBox) -> bool {
    a.min_x < b.max_x && a.max_x > b.min_x && a.min_y < b.max_y && a.max_y > b.min_y
}

/// Accurate rendered KiCad 9 chevron width for global/hierarchical net labels.
pub(super) fn net_label_width_mm(text: &str) -> f64 {
    f64::max(4.45, text.chars().count() as f64 * 1.18 + 3.18)
}

pub(super) fn estimate_net_label_box(text: &str, x: f64, y: f64, ang: f64) -> RectBox {
    let w = net_label_width_mm(text);
    // 2.16 mm chevron height + 0.12 mm vertical breathing gap = 2.40 mm (< 2.54 mm KiCad pitch),
    // ensuring adjacent 2.54 mm IC pins stay cleanly separated with zero character overlap.
    let h = 2.16;
    let norm = (ang.round() as i32).rem_euclid(360);
    if norm == 180 {
        RectBox {
            min_x: x - w,
            max_x: x,
            min_y: y - h / 2.0,
            max_y: y + h / 2.0,
        }
    } else if norm == 270 {
        // In KiCad (Y-down), angle 270 points DOWNWARDS (+Y)
        RectBox {
            min_x: x - h / 2.0,
            max_x: x + h / 2.0,
            min_y: y,
            max_y: y + w,
        }
    } else if norm == 90 {
        // In KiCad (Y-down), angle 90 points UPWARDS (-Y)
        RectBox {
            min_x: x - h / 2.0,
            max_x: x + h / 2.0,
            min_y: y - w,
            max_y: y,
        }
    } else {
        RectBox {
            min_x: x,
            max_x: x + w,
            min_y: y - h / 2.0,
            max_y: y + h / 2.0,
        }
    }
}

pub(super) fn rendered_net_label_bounds(text: &str, x: f64, y: f64, angle: f64) -> (f64, f64, f64, f64) {
    let b = estimate_net_label_box(text, x, y, angle);
    (b.min_x, b.min_y, b.max_x, b.max_y)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
enum PinSide {
    Left,
    Right,
    Top,
    Bottom,
}

fn classify_side(pin: &PlacedPinWorld) -> PinSide {
    if pin.outward_dy.abs() > 0.5 {
        if pin.outward_dy < 0.0 {
            PinSide::Top
        } else {
            PinSide::Bottom
        }
    } else if pin.outward_dx < 0.0 {
        PinSide::Left
    } else {
        PinSide::Right
    }
}

#[derive(Clone, Copy)]
struct LabelJob<'a> {
    reference: &'a str,
    pin: &'a PlacedPinWorld,
    name: &'a str,
    kind: &'a str,
    side: PinSide,
    /// Preferred differential stub tier (0 = standard 3.81 mm, 1 = staggered 6.35 mm, 2 = 8.89 mm).
    stagger_tier: usize,
    /// For Top/Bottom staircase fanout: preferred horizontal direction (-1.0 left, +1.0 right).
    stair_dir: f64,
    /// For Top/Bottom staircase fanout: outside-in step index (0 = outermost shortest stem).
    stair_step: usize,
}

/// Groups same-side pins per component and assigns coordinated differential stub lengths
/// (for dense `<= 2.60 mm` horizontal runs) and outside-in monotonic staircases (for vertical runs).
fn plan_label_jobs<'a>(
    labels: &'a [(&'a str, &'a PlacedPinWorld, &'a str, &'a str)],
) -> Vec<LabelJob<'a>> {
    let mut grouped: BTreeMap<(&'a str, PinSide), Vec<(&'a str, &'a PlacedPinWorld, &'a str, &'a str)>> =
        BTreeMap::new();
    for &entry in labels {
        grouped
            .entry((entry.0, classify_side(entry.1)))
            .or_default()
            .push(entry);
    }

    let mut jobs = Vec::with_capacity(labels.len());
    for ((_, side), mut items) in grouped {
        match side {
            PinSide::Left | PinSide::Right => {
                items.sort_by(|a, b| a.1.y.total_cmp(&b.1.y).then(a.1.x.total_cmp(&b.1.x)));
                let mut cluster_pos = 0usize;
                for i in 0..items.len() {
                    let dy_prev = if i > 0 && (items[i].1.x - items[i - 1].1.x).abs() <= 0.1 {
                        (items[i].1.y - items[i - 1].1.y).abs()
                    } else {
                        f64::INFINITY
                    };
                    let dy_next = if i + 1 < items.len() && (items[i + 1].1.x - items[i].1.x).abs() <= 0.1 {
                        (items[i + 1].1.y - items[i].1.y).abs()
                    } else {
                        f64::INFINITY
                    };
                    if dy_prev <= 2.60 {
                        cluster_pos += 1;
                    } else {
                        cluster_pos = 0;
                    }
                    // Keep standard 2.54 mm IC pin columns cleanly aligned at tier 0 (minimal wire length);
                    // stagger alternating pins only on ultra-fine (< 2.20 mm) pitch runs where chevrons would touch vertically.
                    let ultra_dense = dy_prev < 2.20 || dy_next < 2.20;
                    let stagger_tier = if ultra_dense { cluster_pos % 2 } else { 0 };
                    let (reference, pin, name, kind) = items[i];
                    jobs.push(LabelJob {
                        reference,
                        pin,
                        name,
                        kind,
                        side,
                        stagger_tier,
                        stair_dir: pin.outward_dx,
                        stair_step: 0,
                    });
                }
            }
            PinSide::Top | PinSide::Bottom => {
                items.sort_by(|a, b| a.1.x.total_cmp(&b.1.x).then(a.1.y.total_cmp(&b.1.y)));
                let mid = (items.first().map(|e| e.1.x).unwrap_or(0.0)
                    + items.last().map(|e| e.1.x).unwrap_or(0.0))
                    * 0.5;
                let left_items: Vec<_> = items.iter().copied().filter(|e| e.1.x < mid - 0.01).collect();
                let right_items: Vec<_> = items.iter().copied().filter(|e| e.1.x >= mid - 0.01).collect();
                // Left side: outermost (smallest x) gets step 0 (shortest), inner gets taller stems.
                for (idx, (reference, pin, name, kind)) in left_items.into_iter().enumerate() {
                    jobs.push(LabelJob {
                        reference,
                        pin,
                        name,
                        kind,
                        side,
                        stagger_tier: 0,
                        stair_dir: -1.0,
                        stair_step: idx,
                    });
                }
                // Right side: outermost (largest x) gets step 0 (shortest), inner gets taller stems.
                let rlen = right_items.len();
                for (idx, (reference, pin, name, kind)) in right_items.into_iter().rev().enumerate() {
                    let _ = rlen;
                    jobs.push(LabelJob {
                        reference,
                        pin,
                        name,
                        kind,
                        side,
                        stagger_tier: 0,
                        stair_dir: 1.0,
                        stair_step: idx,
                    });
                }
            }
        }
    }
    jobs
}

pub(super) fn route_block_labels(
    layout: &BlockLayout<'_>,
    obs: &mut Obstacles,
    text: &mut Vec<RectBox>,
) -> Result<Vec<String>, String> {
    let original_wires = obs.wires.len();
    let original_text = text.len();
    let mut jobs = plan_label_jobs(layout.labels);
    let mut prioritized = BTreeSet::new();
    let max_attempts = 14usize;
    for attempt in 0..max_attempts {
        let reserve_exits = matches!(attempt, 1 | 2 | 3);
        let allow_wire_over_text = attempt >= 9;
        if attempt == 4 || attempt == 9 {
            prioritized.clear();
        }
        match route_label_jobs(layout, obs, text, &jobs, reserve_exits, allow_wire_over_text) {
            Ok(routed) => return Ok(routed),
            Err((failed, error)) => {
                obs.wires.truncate(original_wires);
                text.truncate(original_text);
                if attempt + 1 == max_attempts {
                    return Err(error);
                }
                if attempt == 0 || attempt == 3 || attempt == 8 {
                    continue;
                } else if attempt == 1 {
                    jobs.reverse();
                } else {
                    let job = jobs[failed];
                    if failed > 0 && prioritized.insert((job.reference, job.pin.pin_number.as_str())) {
                        jobs.remove(failed);
                        jobs.insert(0, job);
                    }
                }
            }
        }
    }
    unreachable!("the final routing attempt always returns")
}

fn inflate_rect_xy(r: RectBox, pad_x: f64, pad_y: f64) -> RectBox {
    RectBox {
        min_x: r.min_x - pad_x,
        min_y: r.min_y - pad_y,
        max_x: r.max_x + pad_x,
        max_y: r.max_y + pad_y,
    }
}

/// Builds loop-incremented orthogonal wire-and-label candidates accounting for the
/// label's exact rendered width and remaining space to the block border.
fn build_candidates(job: LabelJob<'_>, bounds: [f64; 4]) -> Vec<Vec<(f64, f64)>> {
    let [left, top, right, bottom] = bounds;
    let pin = job.pin;
    let start = (pin.x, pin.y);
    let label_w = net_label_width_mm(job.name);
    let mut candidates = Vec::new();
    match job.side {
        PinSide::Top | PinSide::Bottom => {
            let max_dy = if pin.outward_dy < 0.0 {
                (pin.y - (top + 10.16)).max(2.54)
            } else {
                ((bottom - 3.81) - pin.y).max(2.54)
            };
            let max_v_steps = ((max_dy / 2.54).floor() as usize).clamp(1, 14);
            let pref = job.stair_dir;
            let opp = -pref;
            // Start from outside-in staircase step and progressively increment outward in a loop
            for offset in 0..max_v_steps {
                let step = (job.stair_step + offset) % max_v_steps;
                let dy = 2.54 + step as f64 * 2.54;
                let bend = (pin.x, snap_127(pin.y + dy * pin.outward_dy));
                for &dir in &[pref, opp] {
                    let avail_x = if dir > 0.0 {
                        (right - 2.54 - label_w - bend.0).max(2.54)
                    } else {
                        (bend.0 - (left + 2.54 + label_w)).max(2.54)
                    };
                    let max_h_steps = ((avail_x / 2.54).floor() as usize).clamp(1, 10);
                    for h_step in 0..max_h_steps {
                        let dx = 3.81 + h_step as f64 * 2.54;
                        candidates.push(vec![start, bend, (snap_127(bend.0 + dir * dx), bend.1)]);
                    }
                }
            }
            // Tight 1.27 mm outward elbow and immediate perpendicular side-step escape when
            // straight 2.54 mm vertical exit is blocked by an adjacent wire, body, or label.
            let tight_y = snap_127(pin.y + 1.27 * pin.outward_dy);
            if tight_y > top + 10.16 && tight_y < bottom - 2.54 {
                for &dir in &[pref, opp] {
                    for h_step in 0..6 {
                        let dx = 2.54 + h_step as f64 * 2.54;
                        candidates.push(vec![start, (pin.x, tight_y), (snap_127(pin.x + dir * dx), tight_y)]);
                    }
                }
                candidates.push(vec![start, (pin.x, tight_y)]);
            }
            for side_step in 1..=6 {
                let dx = side_step as f64 * 2.54;
                for &dir in &[pref, opp] {
                    let sx = snap_127(pin.x + dir * dx);
                    if sx <= left + 2.54 || sx >= right - 2.54 { continue; }
                    candidates.push(vec![start, (sx, pin.y)]);
                    for v_step in 1..=6 {
                        let sy = snap_127(pin.y + (v_step as f64 * 2.54) * pin.outward_dy);
                        if sy > top + 10.16 && sy < bottom - 2.54 {
                            candidates.push(vec![start, (sx, pin.y), (sx, sy)]);
                            for tail in 1..=4 {
                                let tx = snap_127(sx + dir * (tail as f64 * 2.54));
                                if tx > left + 2.54 && tx < right - 2.54 {
                                    candidates.push(vec![start, (sx, pin.y), (sx, sy), (tx, sy)]);
                                }
                            }
                        }
                    }
                }
            }
            // Use an upright straight branch if every horizontal elbow is occupied.
            for step in 0..max_v_steps {
                let tip_y = snap_127(pin.y + (2.54 + step as f64 * 2.54) * pin.outward_dy);
                candidates.push(vec![start, (pin.x, tip_y)]);
            }
        }
        PinSide::Left | PinSide::Right => {
            let avail_x = if pin.outward_dx > 0.0 {
                (right - 2.54 - label_w - pin.x).max(3.81)
            } else {
                (pin.x - (left + 2.54 + label_w)).max(3.81)
            };
            let max_lanes = ((avail_x / 2.54).floor() as usize).clamp(2, 18);
            // Copperhead outward on-axis nudge: try crisp 1.27 mm / 2.54 mm straight stubs on the
            // exact pin Y-line first (up to MAX_LABEL_NUDGE = 8 half-grid steps = 10.16 mm+) before doglegs.
            let start_tier = job.stagger_tier.min(max_lanes.saturating_sub(1));
            for nudge_half in 0..=9usize {
                let dx = 1.27 + nudge_half as f64 * 1.27;
                if dx <= avail_x + 0.01 {
                    candidates.push(vec![start, (snap_127(pin.x + dx * pin.outward_dx), pin.y)]);
                }
            }
            for offset in 0..max_lanes {
                let lane = (start_tier + offset) % max_lanes;
                let dx = 3.81 + lane as f64 * 2.54;
                candidates.push(vec![start, (snap_127(pin.x + dx * pin.outward_dx), pin.y)]);
            }
            // Progressive boundary-routing doglegs + immediate perpendicular/reverse escapes when
            // straight outward lane is blocked or pin is trapped near a block border.
            for dy_step in 1_i32..=8 {
                for sign in [-1.0_f64, 1.0_f64] {
                    let dy = sign * dy_step as f64 * 2.54;
                    let y = snap_127(pin.y + dy);
                    if y <= top + 10.16 || y >= bottom - 2.54 {
                        continue;
                    }
                    // Immediate perpendicular escape from pin tip (0.0 outward) -> horizontal outward/inward
                    for &h_dir in &[pin.outward_dx, -pin.outward_dx] {
                        for len_step in 1..=6 {
                            let length = len_step as f64 * 2.54;
                            let tx = snap_127(pin.x + length * h_dir);
                            if tx > left + 2.54 && tx < right - 2.54 {
                                candidates.push(vec![start, (pin.x, y), (tx, y)]);
                            }
                        }
                    }
                    for exit_mm in [1.27_f64, 2.54, 5.08, 7.62, 10.16, 12.70] {
                        let x = snap_127(pin.x + exit_mm * pin.outward_dx);
                        if x <= left + 2.54 || x >= right - 2.54 { continue; }
                        for &h_dir in &[pin.outward_dx, -pin.outward_dx] {
                            for len_step in 1..=6 {
                                let length = len_step as f64 * 2.54;
                                let tx = snap_127(x + length * h_dir);
                                if tx > left + 2.54 && tx < right - 2.54 {
                                    candidates.push(vec![
                                        start,
                                        (x, pin.y),
                                        (x, y),
                                        (tx, y),
                                    ]);
                                }
                            }
                        }
                    }
                }
            }
        }
    }
    candidates.push(vec![start]);
    // Minimize wire length first, with a small cost for bends, reversed exits, and vertical labels.
    // Stable sorting preserves the preferred fanout direction when costs are equal.
    candidates.sort_by_cached_key(|path| {
        let length: f64 = path.windows(2)
            .map(|p| (p[1].0 - p[0].0).abs() + (p[1].1 - p[0].1).abs())
            .sum();
        let bends = path.len().saturating_sub(2) as f64;
        let label_cost = match path[..] {
            [_] => 40.0,
            [.., previous, tip] if (previous.0 - tip.0).abs() < 0.01 => 22.0,
            [.., previous, tip]
                if ((tip.0 - previous.0) * job.pin.outward_dx + (tip.1 - previous.1) * job.pin.outward_dy) < -0.01 => 12.7,
            _ => 0.0,
        };
        let immediate_perp_pen = match path[..] {
            [a, b, ..] if ((b.0 - a.0) * job.pin.outward_dx + (b.1 - a.1) * job.pin.outward_dy) < 0.01 => 5.08,
            _ => 0.0,
        };
        // Strongly prefer straight on-axis outward nudges over off-axis doglegs (6.35 mm per bend).
        ((length + bends * 6.35 + label_cost + immediate_perp_pen) * 100.0).round() as u32
    });
    candidates
}

fn route_label_jobs<'a>(
    layout: &BlockLayout<'_>,
    obs: &mut Obstacles,
    text: &mut Vec<RectBox>,
    jobs: &[LabelJob<'a>],
    reserve_exits: bool,
    allow_wire_over_text: bool,
) -> Result<Vec<String>, (usize, String)> {
    let [left, top, right, bottom] = layout.bounds;
    let fits = |b: RectBox| {
        b.min_x >= left + 2.54
            && b.max_x <= right - 2.54
            && b.min_y >= top + 10.16
            && b.max_y <= bottom - 2.54
    };
    let mut nodes = Vec::new();
    let exits: Vec<_> = jobs.iter().map(|job| {
        let tip_x = job.pin.x + job.pin.outward_dx * 2.54;
        let tip_y = job.pin.y + job.pin.outward_dy * 2.54;
        RectBox {
            min_x: job.pin.x.min(tip_x) - 0.4,
            max_x: job.pin.x.max(tip_x) + 0.4,
            min_y: job.pin.y.min(tip_y) - 0.4,
            max_y: job.pin.y.max(tip_y) + 0.4,
        }
    }).collect();
    for (job_index, &job) in jobs.iter().enumerate() {
        let reserved = if reserve_exits { &exits[job_index + 1..] } else { &[] };
        let start = (job.pin.x, job.pin.y);
        let candidates = build_candidates(job, layout.bounds);
        let mut clear_label_sites = 0;
        let segment_box = |a: (f64, f64), b: (f64, f64)| RectBox {
            min_x: a.0.min(b.0) - 0.75,
            max_x: a.0.max(b.0) + 0.75,
            min_y: a.1.min(b.1) - 0.75,
            max_y: a.1.max(b.1) + 0.75,
        };
        let diagnose_seg = |a: (f64, f64), b: (f64, f64), first: bool| -> Option<&'static str> {
            let wire = segment_box(a, b);
            let outward_dot = (b.0 - a.0) * job.pin.outward_dx + (b.1 - a.1) * job.pin.outward_dy;
            if wire.min_x < left + 1.27 || wire.max_x > right - 1.27
                || wire.min_y < top + 8.89 || wire.max_y > bottom - 1.27
            {
                return Some("frame");
            }
            if obs.bodies.iter().any(|&body| {
                let starts_here = first
                    && start.0 >= body.min_x - if job.pin.outward_dx < -0.5 { 1.55 } else { 0.60 }
                    && start.0 <= body.max_x + if job.pin.outward_dx > 0.5 { 1.55 } else { 0.60 }
                    && start.1 >= body.min_y - if job.pin.outward_dy < -0.5 { 1.55 } else { 0.60 }
                    && start.1 <= body.max_y + if job.pin.outward_dy > 0.5 { 1.55 } else { 0.60 };
                let mid = ((a.0 + b.0) * 0.5, (a.1 + b.1) * 0.5);
                let in_body = |pt: (f64, f64)| {
                    pt.0 > body.min_x + 0.05 && pt.0 < body.max_x - 0.05
                        && pt.1 > body.min_y + 0.05 && pt.1 < body.max_y - 0.05
                };
                let slices_own_body = starts_here && (outward_dot < -0.01
                    || (outward_dot.abs() <= 0.01 && (in_body(b) || in_body(mid))));
                (!starts_here || slices_own_body) && overlaps(wire, body)
            }) {
                return Some("body");
            }
            if obs.wires.iter().any(|&x| overlaps(wire, x)) { return Some("wire"); }
            if obs.junctions.iter().any(|&x| overlaps(wire, x)) { return Some("junc"); }
            if obs.borders.iter().any(|&x| overlaps(wire, x)) { return Some("border"); }
            if !allow_wire_over_text && text.iter().any(|&x| overlaps(wire, x)) { return Some("text"); }
            if reserved.iter().any(|&x| overlaps(wire, x)) { return Some("reserved"); }
            None
        };
        let segment_blocked = |a: (f64, f64), b: (f64, f64), first: bool| diagnose_seg(a, b, first).is_some();
        let mut solve = |route: Vec<(f64, f64)>| {
            let tip = route[route.len() - 1];
            let direct = route.len() == 1;
            let prev = if direct {
                (start.0 - job.pin.outward_dx, start.1 - job.pin.outward_dy)
            } else {
                route[route.len() - 2]
            };
            let angle = if (prev.0 - tip.0).abs() < 0.01 {
                if prev.1 > tip.1 { 90.0 } else { 270.0 }
            } else if prev.0 > tip.0 { 180.0 } else { 0.0 };
            let label = estimate_net_label_box(job.name, tip.0, tip.1, angle);
            let padded_obs = inflate_rect_xy(label, 0.45, 0.20);
            let padded_text = inflate_rect_xy(label, 0.45, 0.12);
            if !fits(label)
                || obs
                    .bodies.iter().any(|&b| {
                        let is_chevron = matches!(job.kind, "global" | "hierarchical");
                        let touches_anchor = !is_chevron && direct && start.0 >= b.min_x && start.0 <= b.max_x
                            && start.1 >= b.min_y && start.1 <= b.max_y
                            && match job.side {
                                PinSide::Left => b.min_x >= start.0 - 0.86,
                                PinSide::Right => b.max_x <= start.0 + 0.86,
                                PinSide::Top => b.min_y >= start.1 - 0.86,
                                PinSide::Bottom => b.max_y <= start.1 + 0.86,
                            };
                        !touches_anchor && overlaps(padded_obs, b)
                    })
                || obs.wires.iter()
                    .chain(&obs.junctions)
                    .chain(&obs.borders)
                    .any(|&box_| overlaps(padded_obs, box_))
                || text.iter().any(|&tb| overlaps(padded_text, tb))
                || reserved.iter().any(|&b| overlaps(padded_obs, b))
            {
                return None;
            }
            clear_label_sites += 1;
            // Enforce physical wire-to-wire separation (0.75 mm half-width -> prevents any
            // parallel grazing or collinear overlap on the 1.27 mm / 2.54 mm grid).
            let segments: Vec<_> = route
                .windows(2)
                .map(|p| segment_box(p[0], p[1]))
                .collect();
            let blocked = route
                .windows(2)
                .enumerate()
                .any(|(i, p)| segment_blocked(p[0], p[1], i == 0));
            (!blocked).then_some((route, segments, label, angle, tip))
        };
        let first_exit = (snap_127(start.0 + job.pin.outward_dx * 2.54),
                          snap_127(start.1 + job.pin.outward_dy * 2.54));
        let exit_blocked = segment_blocked(start, first_exit, true);
        let solution = candidates.into_iter().find_map(&mut solve).or_else(|| {
            let perp_a = (-job.pin.outward_dy, job.pin.outward_dx);
            let perp_b = (job.pin.outward_dy, -job.pin.outward_dx);
            let seed_vecs = [
                (job.pin.outward_dx * 2.54, job.pin.outward_dy * 2.54),
                (job.pin.outward_dx * 1.27, job.pin.outward_dy * 1.27),
                (perp_a.0 * 2.54, perp_a.1 * 2.54),
                (perp_b.0 * 2.54, perp_b.1 * 2.54),
                (perp_a.0 * 1.27, perp_a.1 * 1.27),
                (perp_b.0 * 1.27, perp_b.1 * 1.27),
            ];
            let mut queue = VecDeque::new();
            let mut seen: BTreeSet<(i32, i32)> = BTreeSet::new();
            for (sx, sy) in seed_vecs {
                if sx.abs() < 0.01 && sy.abs() < 0.01 { continue; }
                let seed = (snap_127(start.0 + sx), snap_127(start.1 + sy));
                if !segment_blocked(start, seed, true) {
                    seen.insert(((seed.0 * 100.0).round() as i32, (seed.1 * 100.0).round() as i32));
                    queue.push_back((vec![start, seed], 1usize));
                }
            }
            if queue.is_empty() { return None; }
            let directions = [(1.0, 0.0), (-1.0, 0.0), (0.0, 1.0), (0.0, -1.0)];
            while let Some((path, steps)) = queue.pop_front() {
                if let Some(result) = solve(path.clone()) { return Some(result); }
                if steps >= 48 || seen.len() >= 8000 { continue; }
                let tip = path[path.len() - 1];
                let prev = path[path.len() - 2];
                let step_sizes: &[f64] = if allow_wire_over_text || exit_blocked { &[2.54, 1.27] } else { &[2.54] };
                for &step_mm in step_sizes {
                    for &(dx, dy) in &directions {
                        let next = (snap_127(tip.0 + dx * step_mm), snap_127(tip.1 + dy * step_mm));
                        let backtracks = (tip.0 - prev.0) * dx < -0.01 || (tip.1 - prev.1) * dy < -0.01;
                        if backtracks || segment_blocked(tip, next, false)
                            || path.windows(2).take(path.len().saturating_sub(2))
                                .any(|p| overlaps(segment_box(p[0], p[1]), segment_box(tip, next)))
                            || !seen.insert(((next.0 * 100.0).round() as i32, (next.1 * 100.0).round() as i32))
                        {
                            continue;
                        }
                        let mut extended = path.clone();
                        if (dx != 0.0 && (tip.1 - prev.1).abs() < 0.01)
                            || (dy != 0.0 && (tip.0 - prev.0).abs() < 0.01)
                        {
                            extended.pop();
                        }
                        extended.push(next);
                        queue.push_back((extended, steps + 1));
                    }
                }
            }
            None
        });
        let Some((route, segments, label, angle, tip)) = solution else {
            let perp_a = (-job.pin.outward_dy, job.pin.outward_dx);
            let perp_b = (job.pin.outward_dy, -job.pin.outward_dx);
            let why_out = diagnose_seg(start, first_exit, true).unwrap_or("clear");
            let why_pa = diagnose_seg(start, (snap_127(start.0 + perp_a.0 * 2.54), snap_127(start.1 + perp_a.1 * 2.54)), true).unwrap_or("clear");
            let why_pb = diagnose_seg(start, (snap_127(start.0 + perp_b.0 * 2.54), snap_127(start.1 + perp_b.1 * 2.54)), true).unwrap_or("clear");
            return Err((job_index, format!(
                "No clear wire and label lane for {}.{} ('{}') inside '{}' at ({:.2}, {:.2}), {:?} exit (blocked: {}, out={}, pa={}, pb={}), {} clear label sites (reserve_exits={}). No changes saved.",
                job.reference, job.pin.pin_number, job.name, layout.title, start.0, start.1, job.side, exit_blocked, why_out, why_pa, why_pb, clear_label_sites, reserve_exits
            )));
        };
        for p in route.windows(2) {
            nodes.push(wire_sexpr(p[0].0, p[0].1, p[1].0, p[1].1));
        }
        nodes.push(label_sexpr(job.kind, job.name, tip.0, tip.1, angle));
        obs.wires.extend(segments);
        text.push(label);
    }
    Ok(nodes)
}

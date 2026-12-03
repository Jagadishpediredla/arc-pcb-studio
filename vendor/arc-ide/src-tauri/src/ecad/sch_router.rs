//! Native 1.27 mm-Grid Orthogonal A* Schematic Wire Router & Outward Label Placer.
//!
//! Ensures pin-to-pin wires exit pins cleanly along outward vectors, avoid cutting
//! across placed component bodies, avoid unrelated pins (preventing unintended net shorts),
//! minimize 90-degree corners, and orient net labels outward away from symbols.

use super::sch_ast::{snap_127, PlacedPinWorld, pt_near, pt_on_segment, SCHEMATIC_CONNECTION_GRID_MM as GRID_MM};
use std::cmp::Ordering;
use std::collections::{BinaryHeap, HashMap, HashSet};

const SEARCH_PAD_CELLS: i32 = 22;
const MAX_EXPANSIONS: usize = 20_000;

#[derive(Copy, Clone, Eq, PartialEq, Hash, Debug)]
struct GridPt(i32, i32);

#[derive(Copy, Clone, Eq, PartialEq, Hash, Debug)]
enum Dir {
    None,
    PosX,
    NegX,
    PosY,
    NegY,
}

#[derive(Copy, Clone, Eq, PartialEq)]
struct OpenNode {
    f_score: i32,
    g_score: i32,
    pt: GridPt,
    dir: Dir,
}

impl Ord for OpenNode {
    fn cmp(&self, other: &Self) -> Ordering {
        other
            .f_score
            .cmp(&self.f_score)
            .then_with(|| other.g_score.cmp(&self.g_score))
    }
}

impl PartialOrd for OpenNode {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

#[inline]
fn to_grid(v_mm: f64) -> i32 {
    (snap_127(v_mm) / GRID_MM).round() as i32
}

#[inline]
fn to_mm(g: i32) -> f64 {
    ((g as f64) * GRID_MM * 100.0).round() / 100.0
}

#[inline]
fn pt_to_grid(x: f64, y: f64) -> GridPt {
    GridPt(to_grid(x), to_grid(y))
}

#[inline]
fn manhattan(a: GridPt, b: GridPt) -> i32 {
    (a.0 - b.0).abs() + (a.1 - b.1).abs()
}

/// Maps a pin's outward normal `(outward_dx, outward_dy)` to the KiCad schematic label angle
/// so label text projects outward from the component rather than overlapping the body.
pub(crate) fn outward_label_angle_deg(dx: f64, dy: f64) -> f64 {
    if dx.abs() >= dy.abs() {
        if dx >= 0.0 {
            0.0
        } else {
            180.0
        }
    } else if dy < 0.0 {
        90.0
    } else {
        270.0
    }
}

/// Choose a clear stub in a progressive loop (incrementing by 1.27 mm / 2.54 mm)
/// accounting for exact wire length, net label width, body clearance, and wire exclusivity.
pub(crate) fn select_clear_stub_tip(
    pin: &PlacedPinWorld,
    existing_pins: &[(f64, f64)],
    existing_wires: &[(f64, f64, f64, f64)],
    bodies: &[super::sch_layout::Bounds],
    annotations: &[super::sch_layout::Bounds],
    net_name: &str,
) -> Result<(f64, f64), String> {
    use super::sch_layout::{label_bounds, overlaps, segment_bounds};
    let start = (pin.x, pin.y);
    let direction = (pin.outward_dx, pin.outward_dy);
    let angle = outward_label_angle_deg(direction.0, direction.1);
    for cells in 2..=24 {
        let length = f64::from(cells) * GRID_MM;
        let tip = (
            snap_127(start.0 + length * direction.0),
            snap_127(start.1 + length * direction.1),
        );
        if pt_near(start, tip) { break; }
        let segment = (start.0, start.1, tip.0, tip.1);
        let wire = segment_bounds(start, tip);
        let text = label_bounds(net_name, tip, angle, 1.27);
        if existing_pins.iter().any(|&point| !pt_near(point, start) && pt_on_segment(point, segment))
            || existing_wires.iter().any(|&other| wire_contact(start, tip, other, &[]))
            || bodies.iter().any(|&body| overlaps(wire, body, 0.25) || overlaps(text, body, 0.65))
            || annotations.iter().any(|&other| overlaps(text, other, 0.50) || overlaps(wire, other, 0.35))
        {
            continue;
        }
        return Ok(tip);
    }
    Err(format!("No clear outward wire and label space for net {net_name}"))
}

fn step_dir(dx: i32, dy: i32) -> Dir {
    match (dx, dy) {
        (1, 0) => Dir::PosX,
        (-1, 0) => Dir::NegX,
        (0, 1) => Dir::PosY,
        (0, -1) => Dir::NegY,
        _ => Dir::None,
    }
}

#[cfg(test)]
fn point_inside_box(x: f64, y: f64, b: (f64, f64, f64, f64)) -> bool {
    x > b.0 + 0.05 && x < b.2 - 0.05 && y > b.1 + 0.05 && y < b.3 - 0.05
}

fn wire_contact(
    start: (f64, f64),
    end: (f64, f64),
    wire: (f64, f64, f64, f64),
    allowed: &[(f64, f64)],
) -> bool {
    let left = start.0.min(end.0).max(wire.0.min(wire.2));
    let right = start.0.max(end.0).min(wire.0.max(wire.2));
    let top = start.1.min(end.1).max(wire.1.min(wire.3));
    let bottom = start.1.max(end.1).min(wire.1.max(wire.3));
    if left > right + 0.01 || top > bottom + 0.01 { return false; }
    // Allow contact only at the selected pin, never overlap a foreign segment.
    right - left > 0.01 || bottom - top > 0.01
        || !allowed.iter().any(|&point| pt_near(point, (left, top))
            && (pt_near(point, (wire.0, wire.1)) || pt_near(point, (wire.2, wire.3))))
}

/// Simplifies consecutive collinear grid points into minimal Manhattan corner vertices.
fn compress_collinear(path: Vec<GridPt>) -> Vec<(f64, f64)> {
    if path.len() <= 2 {
        return path.into_iter().map(|p| (to_mm(p.0), to_mm(p.1))).collect();
    }
    let mut out = Vec::with_capacity(path.len());
    out.push(path[0]);
    for i in 1..(path.len() - 1) {
        let prev = *out.last().unwrap();
        let curr = path[i];
        let next = path[i + 1];
        let same_x = prev.0 == curr.0 && curr.0 == next.0;
        let same_y = prev.1 == curr.1 && curr.1 == next.1;
        if !same_x && !same_y {
            out.push(curr);
        }
    }
    out.push(*path.last().unwrap());
    out.into_iter().map(|p| (to_mm(p.0), to_mm(p.1))).collect()
}

fn canonical_edge(a: GridPt, b: GridPt) -> (GridPt, GridPt) {
    if (a.0, a.1) <= (b.0, b.1) { (a, b) } else { (b, a) }
}

/// Builds a grid-edge & interior-node reservation table from all existing wires so
/// collinear overlap or parallel grazing is physically impossible during A* routing.
fn build_wire_occupancy(
    wires: &[(f64, f64, f64, f64)],
) -> (HashSet<(GridPt, GridPt)>, HashSet<GridPt>) {
    let mut edges = HashSet::new();
    let mut nodes = HashSet::new();
    for &(x1, y1, x2, y2) in wires {
        let a = pt_to_grid(x1, y1);
        let b = pt_to_grid(x2, y2);
        if a.0 == b.0 {
            let (lo, hi) = (a.1.min(b.1), a.1.max(b.1));
            for y in lo..hi {
                let p0 = GridPt(a.0, y);
                let p1 = GridPt(a.0, y + 1);
                edges.insert(canonical_edge(p0, p1));
                nodes.insert(p0);
                nodes.insert(p1);
            }
        } else if a.1 == b.1 {
            let (lo, hi) = (a.0.min(b.0), a.0.max(b.0));
            for x in lo..hi {
                let p0 = GridPt(x, a.1);
                let p1 = GridPt(x + 1, a.1);
                edges.insert(canonical_edge(p0, p1));
                nodes.insert(p0);
                nodes.insert(p1);
            }
        }
    }
    (edges, nodes)
}

/// Finds an obstacle-avoiding orthogonal path on the `1.27 mm` KiCad grid between two pins.
/// Routes cleanly around component boundaries with gap clearance while making collinear
/// overlap with any existing wire physically impossible.
pub(crate) fn route_orthogonal_astar(
    p1: &PlacedPinWorld,
    p2: &PlacedPinWorld,
    obstacles: &[(f64, f64, f64, f64)],
    wires: &[(f64, f64, f64, f64)],
    foreign_pins: &[(f64, f64)],
) -> Result<Vec<(f64, f64)>, String> {
    let start = pt_to_grid(p1.x, p1.y);
    let goal = pt_to_grid(p2.x, p2.y);

    if !pt_near((p1.x, p1.y), (to_mm(start.0), to_mm(start.1)))
        || !pt_near((p2.x, p2.y), (to_mm(goal.0), to_mm(goal.1))) {
        return Err("Pin-to-pin routing requires both pins on the schematic grid".into());
    }
    if start == goal {
        return Err("Pins share a location; separate the symbols before routing".into());
    }
    let endpoints = [(p1.x, p1.y), (p2.x, p2.y)];
    let (occupied_edges, occupied_nodes) = build_wire_occupancy(wires);

    let min_x = start.0.min(goal.0) - SEARCH_PAD_CELLS;
    let max_x = start.0.max(goal.0) + SEARCH_PAD_CELLS;
    let min_y = start.1.min(goal.1) - SEARCH_PAD_CELLS;
    let max_y = start.1.max(goal.1) + SEARCH_PAD_CELLS;

    let prefer_start_dir = step_dir(p1.outward_dx.round() as i32, p1.outward_dy.round() as i32);
    let prefer_goal_in_dir = step_dir(-(p2.outward_dx.round() as i32), -(p2.outward_dy.round() as i32));

    // Spatial relativity approach portal: wire MUST approach from in front of the goal pin,
    // not from behind the component.
    let goal_approach_pt = match prefer_goal_in_dir {
        Dir::PosX => GridPt(goal.0 - 1, goal.1),
        Dir::NegX => GridPt(goal.0 + 1, goal.1),
        Dir::PosY => GridPt(goal.0, goal.1 - 1),
        Dir::NegY => GridPt(goal.0, goal.1 + 1),
        Dir::None => goal,
    };
    let h_score = |pt: GridPt| -> i32 {
        if pt == goal {
            0
        } else if prefer_goal_in_dir != Dir::None {
            manhattan(pt, goal_approach_pt) + 1
        } else {
            manhattan(pt, goal)
        }
    };

    let mut open = BinaryHeap::new();
    let mut g_best: HashMap<(GridPt, Dir), i32> = HashMap::new();
    let mut parent: HashMap<(GridPt, Dir), (GridPt, Dir)> = HashMap::new();

    open.push(OpenNode {
        f_score: h_score(start),
        g_score: 0,
        pt: start,
        dir: Dir::None,
    });
    g_best.insert((start, Dir::None), 0);

    let mut expansions = 0usize;
    let mut goal_state: Option<(GridPt, Dir)> = None;

    const DIRS: [(i32, i32); 4] = [(1, 0), (-1, 0), (0, 1), (0, -1)];

    while let Some(cur) = open.pop() {
        if cur.pt == goal {
            goal_state = Some((cur.pt, cur.dir));
            break;
        }
        expansions += 1;
        if expansions > MAX_EXPANSIONS {
            break;
        }
        if cur.g_score > *g_best.get(&(cur.pt, cur.dir)).unwrap_or(&i32::MAX) {
            continue;
        }

        let cur_mm = (to_mm(cur.pt.0), to_mm(cur.pt.1));

        for &(dx, dy) in &DIRS {
            let nx = cur.pt.0 + dx;
            let ny = cur.pt.1 + dy;
            if nx < min_x || nx > max_x || ny < min_y || ny > max_y {
                continue;
            }
            let next_pt = GridPt(nx, ny);
            let next_mm = (to_mm(nx), to_mm(ny));
            let next_dir = step_dir(dx, dy);

            // Physical wire-exclusivity gate: never reuse an occupied grid edge or land on a foreign wire node.
            if occupied_edges.contains(&canonical_edge(cur.pt, next_pt))
                || (next_pt != goal && occupied_nodes.contains(&next_pt))
            {
                continue;
            }

            // A step starting exactly on the inflated boundary still intersects it.
            // Keep the exit open along the pin's outward ray until the wire has
            // cleared the owning box, including its final boundary-touching step.
            let step = super::sch_layout::segment_bounds(cur_mm, next_mm);
            let on_ray = |point: GridPt, origin: GridPt, dir: Dir| match dir {
                Dir::PosX => point.1 == origin.1 && point.0 >= origin.0,
                Dir::NegX => point.1 == origin.1 && point.0 <= origin.0,
                Dir::PosY => point.0 == origin.0 && point.1 >= origin.1,
                Dir::NegY => point.0 == origin.0 && point.1 <= origin.1,
                Dir::None => false,
            };
            let start_portal = next_dir == prefer_start_dir && on_ray(cur.pt, start, prefer_start_dir);
            let goal_out = step_dir(p2.outward_dx.round() as i32, p2.outward_dy.round() as i32);
            let goal_portal = next_dir == prefer_goal_in_dir && on_ray(next_pt, goal, goal_out);
            let blocked_by_body = obstacles.iter().any(|&obstacle| {
                let owns_start = p1.x >= obstacle.0 - 0.05 && p1.x <= obstacle.2 + 0.05
                    && p1.y >= obstacle.1 - 0.05 && p1.y <= obstacle.3 + 0.05;
                let owns_goal = p2.x >= obstacle.0 - 0.05 && p2.x <= obstacle.2 + 0.05
                    && p2.y >= obstacle.1 - 0.05 && p2.y <= obstacle.3 + 0.05;
                if (start_portal && owns_start) || (goal_portal && owns_goal) {
                    return false;
                }
                super::sch_layout::overlaps(step, obstacle, 0.05)
            });
            if blocked_by_body {
                continue;
            }

            // Exiting the start pin MUST exit in the pin's outward facing direction (never backwards into the symbol).
            if cur.pt == start && prefer_start_dir != Dir::None && next_dir != prefer_start_dir {
                continue;
            }

            // Entering the goal pin MUST arrive from the goal pin's outward approach vector (never through the symbol body).
            if next_pt == goal && prefer_goal_in_dir != Dir::None && next_dir != prefer_goal_in_dir {
                continue;
            }

            let mut step_cost = 1;
            // Higher corner penalty ensures minimal clean orthogonal routes (L, Z, or clean U-turns) instead of meandering snake turns.
            if cur.dir != Dir::None && cur.dir != next_dir {
                step_cost += 10;
            }
            // Encourage >= 2.54 mm separation from adjacent parallel wires
            if next_pt != goal {
                let near_wire = DIRS.iter().any(|&(ox, oy)| {
                    occupied_nodes.contains(&GridPt(next_pt.0 + ox, next_pt.1 + oy))
                });
                if near_wire {
                    step_cost += 3;
                }
            }

            let segment = (cur_mm.0, cur_mm.1, next_mm.0, next_mm.1);
            if foreign_pins.iter().any(|&pin| pt_on_segment(pin, segment))
                || wires.iter().any(|&wire| wire_contact(cur_mm, next_mm, wire, &endpoints))
            {
                continue;
            }

            let tent_g = cur.g_score + step_cost;
            let state = (next_pt, next_dir);
            if tent_g < *g_best.get(&state).unwrap_or(&i32::MAX) {
                g_best.insert(state, tent_g);
                parent.insert(state, (cur.pt, cur.dir));
                open.push(OpenNode {
                    f_score: tent_g + h_score(next_pt),
                    g_score: tent_g,
                    pt: next_pt,
                    dir: next_dir,
                });
            }
        }
    }

    if let Some(mut cursor) = goal_state {
        let mut rev = vec![cursor.0];
        while let Some(&prev) = parent.get(&cursor) {
            rev.push(prev.0);
            cursor = prev;
        }
        rev.reverse();
        return Ok(compress_collinear(rev));
    }
    Err("No collision-free orthogonal route found; use net labels or increase spacing".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pin(x: f64, y: f64, odx: f64, ody: f64) -> PlacedPinWorld {
        PlacedPinWorld {
            pin_number: "1".to_string(),
            pin_name: "P".to_string(),
            electrical_type: "passive".to_string(),
            x,
            y,
            outward_dx: odx,
            outward_dy: ody,
        }
    }

    #[test]
    fn outward_label_angles_match_kicad_directions() {
        assert_eq!(outward_label_angle_deg(1.0, 0.0), 0.0);
        assert_eq!(outward_label_angle_deg(-1.0, 0.0), 180.0);
        assert_eq!(outward_label_angle_deg(0.0, -1.0), 90.0);
        assert_eq!(outward_label_angle_deg(0.0, 1.0), 270.0);
    }

    #[test]
    fn astar_routes_around_blocking_ic_body() {
        let p1 = pin(50.8, 50.8, 1.0, 0.0);
        let p2 = pin(76.2, 50.8, -1.0, 0.0);
        // Obstacle directly across y = 50.8 between x = 55..72
        let obstacles = vec![(55.0, 44.0, 72.0, 58.0)];
        let pts = route_orthogonal_astar(&p1, &p2, &obstacles, &[], &[]).unwrap();
        assert!(pts.len() >= 4, "expected detour vertices around obstacle, got {:?}", pts);
        for &(x, y) in &pts {
            assert!(
                !point_inside_box(x, y, obstacles[0]),
                "vertex ({}, {}) landed inside obstacle",
                x,
                y
            );
        }
        assert!((pts.first().unwrap().0 - 50.8).abs() < 0.05);
        assert!((pts.last().unwrap().0 - 76.2).abs() < 0.05);
    }

    #[test]
    fn stub_cannot_cross_a_foreign_pin() {
        let p = pin(25.4, 25.4, 1.0, 0.0);
        let occupied = vec![(27.94, 25.4)];
        assert!(select_clear_stub_tip(&p, &occupied, &[], &[], &[], "SIG").is_err());
    }

    #[test]
    fn astar_routes_clean_u_turn_when_destination_is_opposite_facing_direction() {
        // p1 faces DOWN at y = 50.8, with its component body directly ABOVE it at y = 35..50.
        // p2 is at y = 25.4 (above p1) facing UP (odx = 0, ody = -1).
        let p1 = pin(50.8, 50.8, 0.0, 1.0);
        let p2 = pin(50.8, 25.4, 0.0, -1.0);
        let obstacles = vec![(45.0, 35.0, 56.6, 50.8)]; // Comp 1 body sits above p1
        let pts = route_orthogonal_astar(&p1, &p2, &obstacles, &[], &[]).unwrap();
        assert!(pts.len() >= 4, "expected U-turn orthogonal vertices, got {:?}", pts);
        // Step 1 MUST go down in outward direction (y > 50.8)
        assert!(pts[1].1 > 50.8, "first step must head downward along pin orientation");
        // Final step MUST arrive from above (y < 25.4) into p2
        let n = pts.len();
        assert!(pts[n - 2].1 < 25.4, "final step must arrive into p2 from its outward orientation");
        // Verify no vertex penetrates the obstacle body
        for &(x, y) in &pts {
            assert!(
                !point_inside_box(x, y, (45.1, 35.1, 56.5, 50.7)),
                "vertex ({}, {}) penetrated symbol body",
                x,
                y
            );
        }
    }

    #[test]
    fn astar_relative_lateral_routing_follows_target_position() {
        let p1 = pin(50.8, 50.8, 0.0, 1.0); // Faces DOWN at (50.8, 50.8)
        let obstacles = vec![(45.0, 35.0, 56.6, 50.8)]; // Comp 1 body sits above p1

        // Target to the RIGHT and ABOVE: p2 at (76.2, 25.4), facing UP (ody = -1.0)
        let p2_right = pin(76.2, 25.4, 0.0, -1.0);
        let pts_right = route_orthogonal_astar(&p1, &p2_right, &obstacles, &[], &[]).unwrap();
        // The lateral turn must jog to the RIGHT (x >= 50.8) towards the target
        for &(x, _) in &pts_right {
            assert!(x >= 50.8 - 0.01, "expected wire to jog RIGHT towards target, got x={}", x);
        }

        // Target to the LEFT and ABOVE: p3 at (25.4, 25.4), facing UP (ody = -1.0)
        let p3_left = pin(25.4, 25.4, 0.0, -1.0);
        let pts_left = route_orthogonal_astar(&p1, &p3_left, &obstacles, &[], &[]).unwrap();
        // The lateral turn must jog to the LEFT (x <= 50.8) towards the target
        for &(x, _) in &pts_left {
            assert!(x <= 50.8 + 0.01, "expected wire to jog LEFT towards target, got x={}", x);
        }
    }
}

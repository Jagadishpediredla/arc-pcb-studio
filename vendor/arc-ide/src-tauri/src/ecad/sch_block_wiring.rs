//! Deterministic block rail bus construction, staggered side power glyph routing,
//! no-connect generation, PWR_FLAG placement, and net-label queueing.

use super::sch_ast::{
    component_body_aabb, junction_sexpr, label_sexpr, no_connect_sexpr, snap_127, wire_sexpr,
    PlacedComponentInfo, PlacedPinWorld,
};
use super::sch_block_classify::{
    is_ground_rail, is_rail, is_supply_rail, pin_mapped_net, power_symbol_id, BlockLane,
};
use super::sch_block_engine::{BlockBuildSpec, DeclarativeComponentSpec};
use super::sch_block_contain::wires_collinear_overlap;
use super::sch_block_symbols::{place_power_symbol, route_direct_internal_nets};
use super::sch_layout::{overlaps as aabb_overlaps, segment_bounds, union, Bounds};
use super::sch_power_router::{
    power_glyph_bounds, route_natural_power_bus, route_opposite_side_power_escape, route_side_power_bus,
    route_side_power_elbow,
};
use super::sym_lib::get_symbol_detail;
use lexpr::Value;
use std::collections::{BTreeMap, BTreeSet};
use std::path::Path;

pub(super) struct WiredBlockOutput<'a> {
    pub wired_nets: BTreeSet<String>,
    pub nc_count: usize,
    pub warnings: Vec<String>,
    pub expected_pins: Vec<(&'a str, &'a str, &'a str)>,
    pub routed_labels: Vec<(&'a str, &'a PlacedPinWorld, &'a str, &'a str)>,
    pub updated_bounds: [f64; 4],
}

/// Emits shared horizontal supply/GND rail buses across aligned Shunt/PullUp rows,
/// directly routes short intra-block 2-pin nets with orthogonal A*, places staggered
/// side power glyphs, emits `PWR_FLAG` drivers, and queues remaining signal pins.
#[allow(clippy::too_many_arguments)]
pub(super) fn wire_block_components<'a>(
    sch_path: &Path,
    sym_dir: &Path,
    spec: &'a BlockBuildSpec,
    resolved_title: &str,
    bounds: [f64; 4],
    can_expand_frame: bool,
    placed_parts: &'a [(&'a DeclarativeComponentSpec, PlacedComponentInfo, BlockLane)],
    cross_block_nets: Option<&BTreeSet<String>>,
    top_items: &mut Vec<Value>,
    nodes: &mut Vec<String>,
) -> Result<WiredBlockOutput<'a>, String> {
    let [bx1, by1, mut bx2, mut by2] = bounds;
    let mut wired_nets = BTreeSet::new();
    let hier_set: BTreeSet<String> = spec
        .hierarchical_nets
        .iter()
        .map(|s| s.trim().to_string())
        .collect();
    let mut nc_count = 0usize;
    let mut warnings = Vec::new();
    let mut expected_pins = Vec::new();
    let mut routed_labels = Vec::new();
    let mut pwr_ctr = 1usize;
    let mut prewired_pins: BTreeSet<(String, String)> = BTreeSet::new();
    let mut existing_wires: Vec<(f64, f64, f64, f64)> = Vec::new();
    let mut power_obstacles: Vec<Bounds> = Vec::new();

    let requested_rails: BTreeSet<&str> = spec
        .components
        .iter()
        .flat_map(|component| component.pins.values())
        .map(|net| net.trim())
        .filter(|net| is_rail(net))
        .collect();
    let library_rails: BTreeSet<&str> = requested_rails
        .into_iter()
        .filter(|net| get_symbol_detail(sym_dir, &power_symbol_id(net)).is_ok())
        .collect();

    // 1. Shared horizontal rail buses across aligned Shunt & PullUp rows (>= 2 pins on same pin.y rail datum).
    let mut row_gnd_buses: BTreeMap<(i64, String), Vec<(f64, f64, String, String)>> = BTreeMap::new();
    let mut row_sup_buses: BTreeMap<(i64, String), Vec<(f64, f64, String, String)>> = BTreeMap::new();
    for (spec_c, comp, lane) in placed_parts {
        if !matches!(lane, BlockLane::Shunt | BlockLane::PullUp) {
            continue;
        }
        for pin in &comp.pins {
            let mapped = pin_mapped_net(spec_c, &pin.pin_number, &pin.pin_name);
            if !library_rails.contains(mapped) {
                continue;
            }
            let pin_row_key = (pin.y * 10.0).round() as i64;
            if is_ground_rail(mapped) && pin.outward_dy > 0.5 {
                row_gnd_buses
                    .entry((pin_row_key, mapped.to_string()))
                    .or_default()
                    .push((pin.x, pin.y, comp.reference.clone(), pin.pin_number.clone()));
            } else if is_supply_rail(mapped) && pin.outward_dy < -0.5 {
                row_sup_buses
                    .entry((pin_row_key, mapped.to_string()))
                    .or_default()
                    .push((pin.x, pin.y, comp.reference.clone(), pin.pin_number.clone()));
            }
        }
    }
    let bus_fits = |pts: &[(f64, f64, String, String)], bus_y: f64, glyph: Bounds, existing: &[(f64, f64, f64, f64)]| {
        if placed_parts.iter().any(|(_, part, _)| aabb_overlaps(glyph, component_body_aabb(part), 0.55)) {
            return false;
        }
        let avoids_wires = |segment| existing.iter().all(|&other| !wires_collinear_overlap(segment, other));
        pts.iter().all(|(x, y, _, _)| avoids_wires((*x, *y, *x, bus_y))) && pts.windows(2).all(|pair| {
            let left = pair[0].0;
            let right = pair[1].0;
            right - left <= 25.4 + 0.01 && avoids_wires((left, bus_y, right, bus_y)) && placed_parts.iter().all(|(_, part, _)| {
                !aabb_overlaps(
                    segment_bounds((left, bus_y), (right, bus_y)),
                    component_body_aabb(part),
                    0.55,
                )
            })
        })
    };

    for ((_, rail), mut pts) in row_gnd_buses {
        if pts.len() < 2 {
            continue;
        }
        pts.sort_by(|a, b| a.0.total_cmp(&b.0));
        let bus_y = snap_127(pts.iter().map(|p| p.1).fold(f64::NEG_INFINITY, f64::max) + 2.54);
        let glyph = power_glyph_bounds(&rail, pts[pts.len()/2].0, snap_127(bus_y + 2.54));
        if bus_y + 5.08 >= by2 || !bus_fits(&pts, bus_y, glyph, &existing_wires) {
            continue;
        }
        for (_, _, r, pn) in &pts {
            prewired_pins.insert((r.clone(), pn.clone()));
        }
        pts.dedup_by(|a, b| (a.0 - b.0).abs() < 0.01 && (a.1 - b.1).abs() < 0.01);
        for (px, py, _, _) in &pts {
            nodes.push(wire_sexpr(*px, *py, *px, bus_y));
            existing_wires.push((*px, *py, *px, bus_y));
        }
        for i in 0..pts.len().saturating_sub(1) {
            nodes.push(wire_sexpr(pts[i].0, bus_y, pts[i + 1].0, bus_y));
            existing_wires.push((pts[i].0, bus_y, pts[i + 1].0, bus_y));
            if i > 0 {
                nodes.push(junction_sexpr(pts[i].0, bus_y));
            }
        }
        let fx = pts[pts.len() / 2].0;
        let fy = snap_127(bus_y + 2.54);
        nodes.push(wire_sexpr(fx, bus_y, fx, fy));
        existing_wires.push((fx, bus_y, fx, fy));
        nodes.push(junction_sexpr(fx, bus_y));
        place_power_symbol(top_items, sym_dir, &rail, fx, fy, &mut pwr_ctr)?;
        power_obstacles.push(power_glyph_bounds(&rail, fx, fy));
        wired_nets.insert(rail);
    }

    for ((_, rail), mut pts) in row_sup_buses {
        if pts.len() < 2 {
            continue;
        }
        pts.sort_by(|a, b| a.0.total_cmp(&b.0));
        let bus_y = snap_127(pts.iter().map(|p| p.1).fold(f64::INFINITY, f64::min) - 2.54);
        let glyph = power_glyph_bounds(&rail, pts[pts.len()/2].0, snap_127(bus_y - 2.54));
        if bus_y - 5.08 <= by1 + 10.16 || !bus_fits(&pts, bus_y, glyph, &existing_wires) {
            continue;
        }
        for (_, _, r, pn) in &pts {
            prewired_pins.insert((r.clone(), pn.clone()));
        }
        pts.dedup_by(|a, b| (a.0 - b.0).abs() < 0.01 && (a.1 - b.1).abs() < 0.01);
        for (px, py, _, _) in &pts {
            nodes.push(wire_sexpr(*px, *py, *px, bus_y));
            existing_wires.push((*px, *py, *px, bus_y));
        }
        for i in 0..pts.len().saturating_sub(1) {
            nodes.push(wire_sexpr(pts[i].0, bus_y, pts[i + 1].0, bus_y));
            existing_wires.push((pts[i].0, bus_y, pts[i + 1].0, bus_y));
            if i > 0 {
                nodes.push(junction_sexpr(pts[i].0, bus_y));
            }
        }
        let fx = pts[pts.len() / 2].0;
        let fy = snap_127(bus_y - 2.54);
        nodes.push(wire_sexpr(fx, bus_y, fx, fy));
        existing_wires.push((fx, bus_y, fx, fy));
        nodes.push(junction_sexpr(fx, bus_y));
        place_power_symbol(top_items, sym_dir, &rail, fx, fy, &mut pwr_ctr)?;
        power_obstacles.push(power_glyph_bounds(&rail, fx, fy));
        wired_nets.insert(rail);
    }

    // 2. Direct orthogonal A* wiring for strictly intra-block 2-pin signal nets.
    if let Some(external_nets) = cross_block_nets {
        route_direct_internal_nets(
            bounds,
            placed_parts,
            &hier_set,
            external_nets,
            &mut existing_wires,
            &mut prewired_pins,
            &mut wired_nets,
            nodes,
        );
    }

    // 3. Per-component pin-side-aware power trunks, L-elbows, opposite-side escapes, and signal queueing.
    for (spec_c, comp, _) in placed_parts {
        let mut natural_rails: BTreeMap<&str, Vec<&PlacedPinWorld>> = BTreeMap::new();
        let mut visited: BTreeSet<(i64, i64)> = BTreeSet::new();
        let pin_net = |pin: &PlacedPinWorld| pin_mapped_net(spec_c, &pin.pin_number, &pin.pin_name);
        let mut side_bus_pins = BTreeSet::new();

        for direction in [-1.0, 1.0] {
            let mut side: Vec<_> = comp
                .pins
                .iter()
                .filter(|pin| {
                    pin.outward_dx == direction
                        && !prewired_pins.contains(&(comp.reference.clone(), pin.pin_number.clone()))
                })
                .collect();
            side.sort_by(|a, b| a.y.total_cmp(&b.y).then(a.x.total_cmp(&b.x)));
            side.dedup_by(|a, b| {
                (a.x - b.x).abs() < 0.01 && (a.y - b.y).abs() < 0.01 && pin_net(a) == pin_net(b)
            });
            let groups = side.chunk_by(|a, b| {
                (a.x - b.x).abs() < 0.01 && (a.y - b.y).abs() <= 5.09 && pin_net(a) == pin_net(b)
            });
            for pins in groups.filter(|pins| pins.len() > 1) {
                let rail = pin_net(pins[0]);
                if !library_rails.contains(rail) {
                    continue;
                }
                if route_side_power_bus(
                    top_items,
                    sym_dir,
                    bounds,
                    comp,
                    pins,
                    rail,
                    direction,
                    placed_parts,
                    &mut existing_wires,
                    &mut power_obstacles,
                    nodes,
                    &mut pwr_ctr,
                )? {
                    for pin in pins {
                        side_bus_pins.insert(pin.pin_number.as_str());
                    }
                }
            }
        }

        for pin in &comp.pins {
            let mapped = pin_net(pin);
            if !mapped.is_empty() {
                expected_pins.push((comp.reference.as_str(), pin.pin_number.as_str(), mapped));
            }
            let key = ((pin.x * 100.0).round() as i64, (pin.y * 100.0).round() as i64);
            if !visited.insert(key) {
                continue;
            }
            if mapped.is_empty() || mapped.eq_ignore_ascii_case("NC") {
                nodes.push(no_connect_sexpr(pin.x, pin.y));
                nc_count += 1;
                continue;
            }
            wired_nets.insert(mapped.to_string());
            if prewired_pins.contains(&(comp.reference.clone(), pin.pin_number.clone()))
                || side_bus_pins.contains(pin.pin_number.as_str())
            {
                continue;
            }

            let (is_top, is_bot) = (pin.outward_dy < -0.5, pin.outward_dy > 0.5);
            if library_rails.contains(mapped) && pin.outward_dx.abs() > 0.5 {
                // LEFT/RIGHT side power/GND pin -> ALWAYS stepped horizontal stub + vertical UP (supply) or DOWN (GND) elbow.
                let routed = route_side_power_elbow(
                    top_items,
                    sym_dir,
                    bounds,
                    comp,
                    pin,
                    mapped,
                    placed_parts,
                    &mut existing_wires,
                    &mut power_obstacles,
                    nodes,
                    &mut pwr_ctr,
                )?;
                if !routed {
                    routed_labels.push((comp.reference.as_str(), pin, mapped, "global"));
                }
            } else if library_rails.contains(mapped) && is_ground_rail(mapped) {
                if is_bot {
                    natural_rails.entry(mapped).or_default().push(pin);
                } else {
                    // GND on TOP pin -> clean escape jog clear of body, then DOWN with upright GND glyph.
                    let routed = route_opposite_side_power_escape(
                        top_items,
                        sym_dir,
                        bounds,
                        comp,
                        pin,
                        mapped,
                        placed_parts,
                        &mut existing_wires,
                        &mut power_obstacles,
                        nodes,
                        &mut pwr_ctr,
                    )?;
                    if !routed {
                        routed_labels.push((comp.reference.as_str(), pin, mapped, "global"));
                    }
                }
            } else if library_rails.contains(mapped) && is_supply_rail(mapped) {
                if is_top {
                    natural_rails.entry(mapped).or_default().push(pin);
                } else {
                    // Supply on BOTTOM pin -> clean escape jog clear of body, then UP with upright VCC/+rail glyph.
                    let routed = route_opposite_side_power_escape(
                        top_items,
                        sym_dir,
                        bounds,
                        comp,
                        pin,
                        mapped,
                        placed_parts,
                        &mut existing_wires,
                        &mut power_obstacles,
                        nodes,
                        &mut pwr_ctr,
                    )?;
                    if !routed {
                        routed_labels.push((comp.reference.as_str(), pin, mapped, "global"));
                    }
                }
            } else {
                let lkind = if hier_set.contains(mapped) { "hierarchical" } else { "global" };
                routed_labels.push((comp.reference.as_str(), pin, mapped, lkind));
            }
        }

        for (rail, mut pins) in natural_rails {
            if !route_natural_power_bus(
                top_items, sym_dir, bounds, comp, &mut pins, rail, placed_parts,
                &mut existing_wires, &mut power_obstacles, nodes, &mut pwr_ctr,
            )? {
                for pin in pins {
                    routed_labels.push((comp.reference.as_str(), pin, rail, "global"));
                }
            }
        }

        if comp.x < bx1 + 5.08 || comp.x > bx2 - 5.08 || comp.y < by1 + 10.16 || comp.y > by2 - 5.08 {
            warnings.push(format!("{} near border of block '{}'", comp.reference, resolved_title));
        }
    }

    // 4. Emit one PWR_FLAG driver per externally powered net in clear bottom-right whitespace.
    let mut flagged_rails = BTreeSet::new();
    if !spec.power_flag_nets.is_empty() {
        let graph = super::net_types::SchematicNetGraph::from_schematic(sch_path)?;
        flagged_rails.extend(
            graph
                .nets
                .into_iter()
                .filter(|net| net.has_pwr_flag)
                .map(|net| net.name.trim_start_matches('/').to_string()),
        );
    }
    let part_boxes: Vec<(f64, f64, f64, f64)> = placed_parts
        .iter()
        .map(|(_, c, _)| component_body_aabb(c))
        .collect();
    let mut flag_zones = Vec::new();
    for rail in &spec.power_flag_nets {
        let r = rail.trim();
        if r.is_empty() || !flagged_rails.insert(r.trim_start_matches('/').to_string()) {
            continue;
        }
        // Put both glyphs outside the connecting segment: the flag on the left and the
        // rail on the right, with enough room for either glyph's visible field.
        let preferred = placed_parts.iter().find(|(part, _, _)| part.lib_id.starts_with("Connector"))
            .map(|(_, part, _)| (part.x, part.y));
        // Build a fine 2.54mm interior grid fallback so dense power/regulator blocks
        // cleanly find any collision-free whitespace pocket before expanding the frame.
        let mut grid_candidates: Vec<(f64, f64)> = Vec::new();
        let mut gy = snap_127(by2 - 7.62);
        while gy >= by1 + 15.24 {
            let mut gx = snap_127(bx2 - 5.08);
            while gx >= bx1 + 17.78 {
                grid_candidates.push((gx, gy));
                gx -= 2.54;
            }
            gy -= 2.54;
        }
        let pref_candidates: Vec<(f64, f64)> = preferred.into_iter().flat_map(|(x, y)| {
            [0.0, 15.24, -15.24, 30.48, -30.48].into_iter().flat_map(move |dy| {
                [25.4, 50.8, 76.2, -25.4, -50.8].into_iter()
                    .map(move |dx| (snap_127(x + dx), snap_127(y + dy)))
            })
        }).collect();
        let cluster = part_boxes.iter().chain(&power_obstacles).chain(&flag_zones)
            .copied().reduce(union);
        let search_interior = |span: f64| {
            pref_candidates.iter().copied().chain(grid_candidates.iter().copied()).filter_map(|(cand, fy)| {
                let zone = (cand - span - 5.08, fy - 6.35, cand + 3.81, fy + 5.08);
                if zone.0 < bx1 + 2.54 || zone.2 > bx2 - 2.54
                    || zone.1 < by1 + 10.16 || zone.3 > by2 - 2.54 {
                    return None;
                }
                let clear_of_wires = existing_wires.iter().all(|&(wx1, wy1, wx2, wy2)| {
                    !aabb_overlaps(zone, segment_bounds((wx1, wy1), (wx2, wy2)), 0.4)
                });
                let clear = part_boxes.iter().all(|&b| !aabb_overlaps(zone, b, 0.4))
                    && power_obstacles.iter().all(|&b| !aabb_overlaps(zone, b, 0.4))
                    && flag_zones.iter().all(|&b| !aabb_overlaps(zone, b, 0.4))
                    && clear_of_wires;
                let extent = cluster.map_or(zone, |b| union(b, zone));
                let area = (extent.2 - extent.0) * (extent.3 - extent.1);
                clear.then_some((cand, fy, span, zone, area))
            }).min_by(|a, b| a.4.total_cmp(&b.4))
        };
        let chosen = search_interior(12.7).or_else(|| search_interior(10.16));
        let (fx, fy, span, zone) = if let Some((fx, fy, span, zone, _)) = chosen {
            (fx, fy, span, zone)
        } else if can_expand_frame {
            // Allocate a dedicated clean bottom strip inside the frame for PWR_FLAG pairs.
            let span = 12.7;
            let strip_y = snap_127(by2 + 5.08);
            by2 = snap_127(by2 + 12.7);
            let slot_x = snap_127(bx1 + 22.86 + (flag_zones.len() as f64) * 25.4);
            if slot_x + 5.08 > bx2 - 2.54 {
                bx2 = snap_127(slot_x + 7.62);
            }
            let zone = (slot_x - span - 5.08, strip_y - 6.35, slot_x + 3.81, strip_y + 5.08);
            (slot_x, strip_y, span, zone)
        } else {
            return Err(format!("Block '{}' has no clear space for its requested power flags.", resolved_title));
        };
        flag_zones.push(zone);
        nodes.push(wire_sexpr(fx - span, fy, fx, fy));
        existing_wires.push((fx - span, fy, fx, fy));
        if library_rails.contains(r) {
            place_power_symbol(top_items, sym_dir, r, fx, fy, &mut pwr_ctr)?;
        } else {
            nodes.push(label_sexpr("global", r, fx, fy, 0.0));
        }
        place_power_symbol(top_items, sym_dir, "PWR_FLAG", fx - span, fy, &mut pwr_ctr)?;
        wired_nets.insert(r.to_string());
    }

    Ok(WiredBlockOutput {
        wired_nets,
        nc_count,
        warnings,
        expected_pins,
        routed_labels,
        updated_bounds: [bx1, by1, bx2, by2],
    })
}

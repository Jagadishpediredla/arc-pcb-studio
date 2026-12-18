//! Symbol AST insertion, power-symbol allocation, and direct intra-block
//! orthogonal A* routing for strictly local 2-pin signal nets.

use super::sch_ast::{
    component_body_aabb, compute_world_pins, escape_str, fmt_f, junction_sexpr, label_sexpr,
    snap_127, wire_sexpr, PlacedComponentInfo, PlacedPinWorld,
};
use super::sch_block_classify::{is_rail, pin_mapped_net, power_symbol_id, BlockLane};
use super::sch_block_engine::DeclarativeComponentSpec;
use super::sch_block_geometry::{BLOCK_HEADER_MARGIN_MM, BLOCK_SIDE_MARGIN_MM, WIRE_BODY_GAP_MM};
use super::sch_layout::{overlaps as aabb_overlaps, segment_bounds};
use super::sch_router::route_orthogonal_astar;
use super::sym_lib::{arg_str, get_symbol_detail, head_name, list_items, new_uuid};
use lexpr::Value;
use std::collections::{BTreeMap, BTreeSet};
use std::path::Path;

pub(super) struct SymbolInsertMeta<'a> {
    pub uuid: Option<&'a str>,
    pub mirror: Option<&'a str>,
    pub dnp: bool,
    pub unit: u32,
    pub fields: Option<&'a BTreeMap<String, String>>,
}

impl Default for SymbolInsertMeta<'_> {
    fn default() -> Self {
        Self {
            uuid: None,
            mirror: None,
            dnp: false,
            unit: 1,
            fields: None,
        }
    }
}

pub(super) fn ensure_and_insert_symbol(
    top_items: &mut Vec<Value>,
    sym_dir: &Path,
    lib_id: &str,
    ref_des: &str,
    value: &str,
    x: f64,
    y: f64,
    angle: f64,
    footprint: &str,
) -> Result<PlacedComponentInfo, String> {
    insert_symbol_full(
        top_items,
        sym_dir,
        lib_id,
        ref_des,
        value,
        x,
        y,
        angle,
        footprint,
        SymbolInsertMeta::default(),
    )
}

pub(crate) fn fallback_default_footprint_for_symbol(lib_id: &str, value: &str) -> Option<&'static str> {
    let lib_lower = lib_id.trim().to_ascii_lowercase();
    let val_lower = value.trim().to_ascii_lowercase();
    match lib_lower.as_str() {
        "device:l" | "device:l_small" | "device:l_core_ferrite" | "device:l_ferrite" => {
            if val_lower.contains("0603") {
                Some("Inductor_SMD:L_0603_1608Metric")
            } else if val_lower.contains("0805") {
                Some("Inductor_SMD:L_0805_2012Metric")
            } else if val_lower.contains("1210") {
                Some("Inductor_SMD:L_1210_3225Metric")
            } else {
                Some("Inductor_SMD:L_Bourns-SRN4018")
            }
        }
        "device:ferritebead" | "device:ferritebead_small" => Some("Inductor_SMD:L_0603_1608Metric"),
        "device:buzzer" | "device:speaker" => Some("Buzzer_Beeper:Buzzer_12x9.5RM7.6"),
        "device:fuse" | "device:polyfuse" | "device:polyfuse_small" => Some("Fuse:Fuse_1206_3216Metric"),
        "device:r" | "device:r_small" => Some("Resistor_SMD:R_0603_1608Metric"),
        "device:c" | "device:c_small" => Some("Capacitor_SMD:C_0603_1608Metric"),
        "device:c_polarized" | "device:c_polarized_small" => Some("Capacitor_SMD:CP_Elec_6.3x7.7"),
        "device:led" | "device:led_small" => Some("LED_SMD:LED_0603_1608Metric"),
        "device:crystal" | "device:crystal_small" => Some("Crystal:Crystal_SMD_3225-4Pin_3.2x2.5mm"),
        _ => None,
    }
}

pub(super) fn ensure_and_insert_symbol_spec(
    top_items: &mut Vec<Value>,
    sym_dir: &Path,
    spec: &DeclarativeComponentSpec,
    x: f64,
    y: f64,
    angle: f64,
) -> Result<PlacedComponentInfo, String> {
    insert_symbol_full(
        top_items,
        sym_dir,
        &spec.lib_id,
        &spec.reference,
        &spec.value,
        x,
        y,
        angle,
        spec.footprint.as_deref().unwrap_or(""),
        SymbolInsertMeta {
            uuid: spec.uuid.as_deref(),
            mirror: spec.mirror.as_deref(),
            dnp: spec.dnp.unwrap_or(false),
            unit: spec.unit.unwrap_or(1).max(1),
            fields: if spec.fields.is_empty() {
                None
            } else {
                Some(&spec.fields)
            },
        },
    )
}

#[allow(clippy::too_many_arguments)]
fn insert_symbol_full(
    top_items: &mut Vec<Value>,
    sym_dir: &Path,
    lib_id: &str,
    ref_des: &str,
    value: &str,
    x: f64,
    y: f64,
    angle: f64,
    footprint: &str,
    meta: SymbolInsertMeta<'_>,
) -> Result<PlacedComponentInfo, String> {
    let detail = get_symbol_detail(sym_dir, lib_id)?;
    if let Some(idx) = top_items.iter().position(|n| head_name(n) == Some("lib_symbols")) {
        let mut ls: Vec<Value> = top_items[idx]
            .list_iter()
            .map(|it| it.cloned().collect())
            .unwrap_or_else(|| vec![Value::symbol("lib_symbols")]);
        for entry in &detail.raw_lib_symbols_entries {
            if let Ok(ev) = lexpr::from_str(entry) {
                let name = arg_str(&ev, 1).unwrap_or("").to_string();
                if !ls[1..].iter().any(|n| {
                    head_name(n) == Some("symbol") && arg_str(n, 1) == Some(name.as_str())
                }) {
                    ls.push(ev);
                }
            }
        }
        top_items[idx] = Value::list(ls);
    }
    let sx = snap_127(x);
    let sy = snap_127(y);
    let is_pwr = ref_des.starts_with('#') || lib_id.starts_with("power:");
    let fp = if !footprint.trim().is_empty() {
        footprint.trim().to_string()
    } else {
        detail
            .properties
            .get("Footprint")
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .or_else(|| fallback_default_footprint_for_symbol(lib_id, value).map(str::to_string))
            .unwrap_or_default()
    };
    let root_uuid = top_items
        .iter()
        .find(|n| head_name(n) == Some("uuid"))
        .and_then(|n| arg_str(n, 1))
        .unwrap_or("");
    let inst_path = if root_uuid.is_empty() {
        "/".to_string()
    } else {
        format!("/{}", root_uuid)
    };
    let sym_uuid = meta
        .uuid
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .unwrap_or_else(new_uuid);
    let mirror_clean = meta.mirror.map(str::trim).and_then(|m| {
        if m.eq_ignore_ascii_case("x") {
            Some("x")
        } else if m.eq_ignore_ascii_case("y") {
            Some("y")
        } else {
            None
        }
    });
    let mirror_clause = mirror_clean
        .map(|m| format!(" (mirror {})", m))
        .unwrap_or_default();
    let unit = meta.unit.max(1);
    let dnp_str = if meta.dnp { "yes" } else { "no" };
    let world_pins = compute_world_pins(&detail.pins, sx, sy, angle, mirror_clean);
    let pins_s: String = detail
        .pins
        .iter()
        .map(|p| format!("\n    (pin \"{}\" (uuid \"{}\"))", escape_str(&p.number), new_uuid()))
        .collect();
    let ref_hide = if is_pwr { " (hide yes)" } else { "" };
    let in_bom = if is_pwr { "no" } else { "yes" };
    let (rx, ry, vx, vy) = if is_pwr {
        let down = value.to_uppercase().contains("GND") || value.to_uppercase().contains("VSS");
        (sx, if down { sy + 5.08 } else { sy - 5.08 }, sx, if down { sy + 3.81 } else { sy - 3.81 })
    } else if detail.pins.len() <= 2 {
        // Use actual rotated world pin span so native-horizontal parts (D, LED, Crystal, Switch)
        // never place Ref/Value text over their pins/wires.
        let px_span = world_pins.iter().map(|p| p.x).fold(f64::NEG_INFINITY, f64::max)
            - world_pins.iter().map(|p| p.x).fold(f64::INFINITY, f64::min);
        let py_span = world_pins.iter().map(|p| p.y).fold(f64::NEG_INFINITY, f64::max)
            - world_pins.iter().map(|p| p.y).fold(f64::INFINITY, f64::min);
        if px_span > py_span + 0.01 {
            (sx, snap_127(sy - 3.81), sx, snap_127(sy + 3.81))
        } else {
            (snap_127(sx + 3.81), snap_127(sy - 1.27), snap_127(sx + 3.81), snap_127(sy + 1.27))
        }
    } else {
        let min_pin_y = world_pins.iter().map(|p| p.y).fold(sy - 5.08, f64::min);
        let top_base = snap_127((min_pin_y - 2.54).min(sy - 7.62));
        (sx, snap_127(top_base - 2.54), sx, top_base)
    };
    let datasheet = meta
        .fields
        .and_then(|f| f.get("Datasheet"))
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .or_else(|| detail.properties.get("Datasheet").map(String::as_str))
        .unwrap_or("~");
    let mut extra_props = String::new();
    if let Some(fields) = meta.fields {
        for (k, v) in fields {
            let key = k.trim();
            if key.is_empty()
                || matches!(key, "Reference" | "Value" | "Footprint" | "Datasheet")
            {
                continue;
            }
            extra_props.push_str(&format!(
                "\n    (property \"{}\" \"{}\" (at {} {} 0) (effects (font (size 1.27 1.27)) (hide yes)))",
                escape_str(key),
                escape_str(v.trim()),
                fmt_f(sx),
                fmt_f(sy)
            ));
        }
    }

    let sexpr = format!(
        "(symbol (lib_id \"{}\") (at {} {} {}){} (unit {})\n    (exclude_from_sim no) (in_bom {}) (on_board {}) (dnp {})\n    (uuid \"{}\")\n    (property \"Reference\" \"{}\" (at {} {} 0) (effects (font (size 1.27 1.27)){}))\n    (property \"Value\" \"{}\" (at {} {} 0) (effects (font (size 1.27 1.27))))\n    (property \"Footprint\" \"{}\" (at {} {} 0) (effects (font (size 1.27 1.27)) (hide yes)))\n    (property \"Datasheet\" \"{}\" (at {} {} 0) (effects (font (size 1.27 1.27)) (hide yes))){}{}\n    (instances (project \"\" (path \"{}\" (reference \"{}\") (unit {}))))\n  )",
        escape_str(lib_id), fmt_f(sx), fmt_f(sy), fmt_f(angle), mirror_clause, unit, in_bom, in_bom, dnp_str, sym_uuid,
        escape_str(ref_des), fmt_f(rx), fmt_f(ry), ref_hide,
        escape_str(value), fmt_f(vx), fmt_f(vy),
        escape_str(&fp), fmt_f(sx), fmt_f(sy),
        escape_str(datasheet), fmt_f(sx), fmt_f(sy),
        extra_props, pins_s, escape_str(&inst_path), escape_str(ref_des), unit
    );
    let val = lexpr::from_str(&sexpr).map_err(|e| format!("Symbol build error: {}", e))?;
    let pos = top_items
        .iter()
        .position(|n| head_name(n) == Some("sheet_instances"))
        .unwrap_or(top_items.len());
    top_items.insert(pos, val);
    Ok(PlacedComponentInfo {
        reference: ref_des.to_string(),
        value: value.to_string(),
        footprint: fp,
        lib_id: lib_id.to_string(),
        uuid: sym_uuid,
        x: sx,
        y: sy,
        angle,
        pins: world_pins,
    })
}

fn next_pwr_ref(top_items: &[Value], counter: &mut usize) -> String {
    loop {
        let cand = format!("#PWR{:03}", *counter);
        *counter += 1;
        let exists = top_items.iter().any(|n| {
            head_name(n) == Some("symbol")
                && list_items(n).into_iter().flatten().any(|c| {
                    head_name(c) == Some("property")
                        && arg_str(c, 1) == Some("Reference")
                        && arg_str(c, 2) == Some(cand.as_str())
                })
        });
        if !exists {
            return cand;
        }
    }
}

pub(super) fn place_power_symbol(
    top_items: &mut Vec<Value>,
    sym_dir: &Path,
    rail: &str,
    x: f64,
    y: f64,
    pwr_ctr: &mut usize,
) -> Result<(), String> {
    let pref = next_pwr_ref(top_items, pwr_ctr);
    ensure_and_insert_symbol(
        top_items,
        sym_dir,
        &power_symbol_id(rail),
        &pref,
        rail,
        x,
        y,
        0.0,
        "",
    )?;
    Ok(())
}

/// Directly wires strictly intra-block 2-pin non-rail nets with orthogonal A* and attaches
/// one clean `local` label so short internal paths avoid redundant floating global chevrons.
#[allow(clippy::too_many_arguments)]
pub(super) fn route_direct_internal_nets<'a>(
    bounds: [f64; 4],
    placed_parts: &'a [(&'a DeclarativeComponentSpec, PlacedComponentInfo, BlockLane)],
    hier_set: &BTreeSet<String>,
    external_nets: &BTreeSet<String>,
    existing_wires: &mut Vec<(f64, f64, f64, f64)>,
    prewired_pins: &mut BTreeSet<(String, String)>,
    wired_nets: &mut BTreeSet<String>,
    nodes: &mut Vec<String>,
) {
    let [bx1, by1, bx2, by2] = bounds;
    let mut net_endpoints: BTreeMap<&str, Vec<(&str, &PlacedPinWorld)>> = BTreeMap::new();
    for (spec_c, comp, _) in placed_parts {
        for pin in &comp.pins {
            let mapped = pin_mapped_net(spec_c, &pin.pin_number, &pin.pin_name);
            if mapped.is_empty()
                || mapped.eq_ignore_ascii_case("NC")
                || is_rail(mapped)
                || hier_set.contains(mapped)
            {
                continue;
            }
            net_endpoints
                .entry(mapped)
                .or_default()
                .push((comp.reference.as_str(), pin));
        }
    }
    let bodies: Vec<(f64, f64, f64, f64)> = placed_parts
        .iter()
        .map(|(_, c, _)| {
            let (x0, y0, x1, y1) = component_body_aabb(c);
            (
                x0 - WIRE_BODY_GAP_MM,
                y0 - WIRE_BODY_GAP_MM,
                x1 + WIRE_BODY_GAP_MM,
                y1 + WIRE_BODY_GAP_MM,
            )
        })
        .collect();
    let all_pins: Vec<(f64, f64)> = placed_parts
        .iter()
        .flat_map(|(_, c, _)| c.pins.iter().map(|p| (p.x, p.y)))
        .collect();
    let mut placed_labels: Vec<(f64, f64, f64, f64)> = Vec::new();

    // On a high-fanout signal, route nearby pairs as short named branches.
    // A global label on each pair joins the branches and any remaining pins.
    let mut branches = Vec::new();
    for (net_name, endpoints) in net_endpoints {
        if endpoints.len() <= 3 {
            branches.push((net_name, endpoints, external_nets.contains(net_name)));
            continue;
        }
        let mut candidates = Vec::new();
        for (i, (reference, pin)) in endpoints.iter().enumerate() {
            for (j, (other_ref, other)) in endpoints.iter().enumerate().skip(i + 1) {
                let distance = (pin.x - other.x).abs() + (pin.y - other.y).abs();
                if reference != other_ref && (2.54..=50.8).contains(&distance) {
                    candidates.push((distance, i, j));
                }
            }
        }
        candidates.sort_by(|a, b| a.0.total_cmp(&b.0).then(a.1.cmp(&b.1)).then(a.2.cmp(&b.2)));
        let mut used = vec![false; endpoints.len()];
        for (_, i, j) in candidates {
            if !used[i] && !used[j] {
                branches.push((net_name, vec![endpoints[i], endpoints[j]], true));
                used[i] = true;
                used[j] = true;
            }
        }
    }
    for (net_name, endpoints, shared) in branches {
        if endpoints.len() < 2 {
            continue;
        }
        let (ref_a, pin_a) = endpoints[0];
        let (ref_b, pin_b) = endpoints[1];
        if ref_a == ref_b {
            continue;
        }
        // Copperhead MAX_WIRE_SPAN = 50.8 mm: longer spans use aligned net labels instead of sprawling wires.
        let dist = (pin_a.x - pin_b.x).abs() + (pin_a.y - pin_b.y).abs();
        if dist < 2.54 || dist > 50.8 {
            continue;
        }
        let is_multi_pin_ic = |ref_des: &str| -> bool {
            placed_parts.iter().any(|(_, comp, _)| comp.reference == ref_des && comp.pins.len() >= 4)
        };
        // For IC signal pins connecting to distant components or other ICs, prefer clean stub-and-label wiring
        // over long cross-block A* maze traces (which cause crossing wires and visual clutter).
        if (is_multi_pin_ic(ref_a) && dist > 25.4) || (is_multi_pin_ic(ref_b) && dist > 25.4) {
            continue;
        }
        let endpoint_coords: Vec<(f64, f64)> = endpoints.iter().map(|(_, p)| (p.x, p.y)).collect();
        let foreign_pins: Vec<(f64, f64)> = all_pins
            .iter()
            .copied()
            .filter(|&(x, y)| {
                endpoint_coords
                    .iter()
                    .all(|&(ex, ey)| !((x - ex).abs() < 0.05 && (y - ey).abs() < 0.05))
            })
            .collect();
        let Ok(pts) = route_orthogonal_astar(pin_a, pin_b, &bodies, existing_wires, &foreign_pins) else {
            continue;
        };
        let inside_pts = |path: &[(f64, f64)]| -> bool {
            let total_len: f64 = path
                .windows(2)
                .map(|p| (p[0].0 - p[1].0).abs() + (p[0].1 - p[1].1).abs())
                .sum();
            // Max 2 bends (4 vertices: straight, L-bend, or single Z-jog) and <= 50.8 mm total span.
            path.len() >= 2
                && path.len() <= 4
                && total_len <= 50.8 + 0.01
                && path.windows(2).all(|p| {
                    (p[0].0 - p[1].0).abs() + (p[0].1 - p[1].1).abs() <= 38.1 + 0.01
                })
                && path.iter().all(|&(x, y)| {
                    x >= bx1 + BLOCK_SIDE_MARGIN_MM
                        && x <= bx2 - BLOCK_SIDE_MARGIN_MM
                        && y >= by1 + BLOCK_HEADER_MARGIN_MM
                        && y <= by2 - BLOCK_SIDE_MARGIN_MM
                })
        };
        if !inside_pts(&pts) {
            continue;
        }

        // For 3-pin intra-block T-nets (e.g. voltage divider midpoint or crystal+load-cap),
        // route the 3rd pin cleanly to the closer of pin_a/pin_b with a KiCad T-junction dot.
        let mut branch_pts: Option<(Vec<(f64, f64)>, (f64, f64))> = None;
        if endpoints.len() == 3 {
            let (ref_c, pin_c) = endpoints[2];
            if ref_c == ref_a || ref_c == ref_b {
                continue;
            }
            let d_ac = (pin_a.x - pin_c.x).abs() + (pin_a.y - pin_c.y).abs();
            let d_bc = (pin_b.x - pin_c.x).abs() + (pin_b.y - pin_c.y).abs();
            let target_pin = if d_ac <= d_bc { pin_a } else { pin_b };
            if d_ac.min(d_bc) < 2.54 || d_ac.min(d_bc) > 76.2 {
                continue;
            }
            let mut combined_wires = existing_wires.clone();
            for seg in pts.windows(2) {
                combined_wires.push((seg[0].0, seg[0].1, seg[1].0, seg[1].1));
            }
            let Ok(b_pts) = route_orthogonal_astar(pin_c, target_pin, &bodies, &combined_wires, &foreign_pins) else {
                continue;
            };
            if !inside_pts(&b_pts) {
                continue;
            }
            branch_pts = Some((b_pts, (target_pin.x, target_pin.y)));
        }

        // A signal can leave the block and still have a readable local wire.
        // Put its global label on a route vertex, pointing away from the copper.
        let global_spot = if shared {
            pts.iter().find_map(|&(x, y)| {
                [0.0, 180.0].into_iter().find_map(|angle| {
                    let b = super::sch_label_router::rendered_net_label_bounds(net_name, x, y, angle);
                    let mut ink = b;
                    if angle == 0.0 { ink.0 += 1.27; } else { ink.2 -= 1.27; }
                    let hits_path = |path: &[(f64, f64)]| path.windows(2)
                        .any(|w| aabb_overlaps(ink, segment_bounds(w[0], w[1]), 0.25));
                    (b.0 >= bx1 + BLOCK_SIDE_MARGIN_MM && b.2 <= bx2 - BLOCK_SIDE_MARGIN_MM
                        && b.1 >= by1 + BLOCK_HEADER_MARGIN_MM && b.3 <= by2 - BLOCK_SIDE_MARGIN_MM
                        && !hits_path(&pts)
                        && !branch_pts.as_ref().is_some_and(|(path, _)| hits_path(path))
                        && !bodies.iter().chain(&placed_labels).any(|&other| aabb_overlaps(b, other, 0.45))
                        && !existing_wires.iter().any(|&(x1,y1,x2,y2)| aabb_overlaps(b, segment_bounds((x1,y1),(x2,y2)), 0.35))
                        && !foreign_pins.iter().any(|&(px,py)| aabb_overlaps(b,(px,py,px,py),0.45)))
                        .then_some((x,y,angle,b))
                })
            })
        } else { None };
        if shared && global_spot.is_none() { continue; }

        let label_spot = pts
            .windows(2)
            .filter(|w| (w[0].1 - w[1].1).abs() < 0.01 && (w[0].0 - w[1].0).abs() >= 5.08)
            .filter_map(|w| {
                let lx = snap_127((w[0].0 + w[1].0) * 0.5);
                let ly = w[0].1;
                let width = f64::max(3.81, net_name.chars().count() as f64 * 1.15);
                let b = (lx - 0.64, ly - 2.30, lx + width + 0.64, ly + 0.35);
                (b.0 >= bx1 + 2.54
                    && b.2 <= bx2 - 2.54
                    && b.1 >= by1 + 10.16
                    && b.3 <= by2 - 2.54
                    && !bodies.iter().any(|&body| aabb_overlaps(b, body, 0.45))
                    && !placed_labels.iter().any(|&text| aabb_overlaps(b, text, 0.55))
                    && !existing_wires.iter().any(|&(x1, y1, x2, y2)| {
                        aabb_overlaps(b, segment_bounds((x1, y1), (x2, y2)), 0.35)
                    }))
                    .then_some((lx, ly, b))
            })
            .next();
        let generated_name = endpoints.iter().any(|(reference, pin)| {
            net_name == format!("Net-({reference}-Pad{})", pin.pin_number)
        });
        // An unlabeled wire would silently change the name of an explicitly named net.
        // Leave those pins for the regular label router when no inline label fits.
        if !shared && label_spot.is_none() && !generated_name {
            continue;
        }

        // Commit the physical orthogonal wire(s) connecting the local net.
        for seg in pts.windows(2) {
            nodes.push(wire_sexpr(seg[0].0, seg[0].1, seg[1].0, seg[1].1));
            existing_wires.push((seg[0].0, seg[0].1, seg[1].0, seg[1].1));
        }
        prewired_pins.insert((ref_a.to_string(), pin_a.pin_number.clone()));
        prewired_pins.insert((ref_b.to_string(), pin_b.pin_number.clone()));
        if let Some((b_pts, j_pt)) = branch_pts {
            let (ref_c, pin_c) = endpoints[2];
            for seg in b_pts.windows(2) {
                nodes.push(wire_sexpr(seg[0].0, seg[0].1, seg[1].0, seg[1].1));
                existing_wires.push((seg[0].0, seg[0].1, seg[1].0, seg[1].1));
            }
            nodes.push(junction_sexpr(j_pt.0, j_pt.1));
            prewired_pins.insert((ref_c.to_string(), pin_c.pin_number.clone()));
        }
        wired_nets.insert(net_name.to_string());

        if let Some((x, y, angle, bounds)) = global_spot {
            nodes.push(label_sexpr("global", net_name, x, y, angle));
            placed_labels.push(bounds);
        } else if let Some((lx, ly, label_box)) = label_spot {
            nodes.push(label_sexpr("local", net_name, lx, ly, 0.0));
            placed_labels.push(label_box);
        }
    }
}

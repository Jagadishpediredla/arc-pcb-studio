//! KiCad 2.54 mm (100-mil) schematic alignment grid and edge-datum solver.
//! Ensures small and large components align cleanly on shared top/bottom/left/right
//! grid lines and direct pin-aligned horizontal tracks rather than free-floating centers.

use super::sch_ast::{compute_world_pins, PlacedComponentInfo, SCHEMATIC_CONNECTION_GRID_MM};
use super::sch_block_classify::{is_rail, pin_mapped_net};
use super::sch_block_engine::DeclarativeComponentSpec;
use super::sym_lib::SymbolDetail;

/// Standard KiCad schematic 100-mil (2.54 mm) alignment grid.
pub(super) const KICAD_GRID_MM: f64 = 2.0 * SCHEMATIC_CONNECTION_GRID_MM;

#[inline]
pub(super) fn snap_grid(v: f64) -> f64 {
    ((v / KICAD_GRID_MM).round() * KICAD_GRID_MM * 100.0).round() / 100.0
}

#[inline]
pub(super) fn ceil_grid(v: f64) -> f64 {
    ((v / KICAD_GRID_MM).ceil() * KICAD_GRID_MM * 100.0).round() / 100.0
}

#[inline]
pub(super) fn floor_grid(v: f64) -> f64 {
    ((v / KICAD_GRID_MM).floor() * KICAD_GRID_MM * 100.0).round() / 100.0
}

/// Local pin-tip bounding box of a symbol placed at `(0, 0)` with rotation `angle`.
#[derive(Debug, Clone, Copy)]
pub(super) struct SymbolExtents {
    pub min_x: f64,
    pub max_x: f64,
    pub min_y: f64,
    pub max_y: f64,
}

impl SymbolExtents {
    pub(super) fn width(&self) -> f64 {
        (self.max_x - self.min_x).max(KICAD_GRID_MM)
    }

    pub(super) fn height(&self) -> f64 {
        (self.max_y - self.min_y).max(KICAD_GRID_MM)
    }
}

/// Computes exact local pin extents for `detail` at `angle` degrees.
pub(super) fn symbol_extents_at_angle(detail: &SymbolDetail, angle: f64) -> SymbolExtents {
    let pins = compute_world_pins(&detail.pins, 0.0, 0.0, angle, None);
    if pins.is_empty() {
        return SymbolExtents {
            min_x: -2.54,
            max_x: 2.54,
            min_y: -2.54,
            max_y: 2.54,
        };
    }
    let mut min_x = f64::INFINITY;
    let mut max_x = f64::NEG_INFINITY;
    let mut min_y = f64::INFINITY;
    let mut max_y = f64::NEG_INFINITY;
    for p in &pins {
        min_x = min_x.min(p.x);
        max_x = max_x.max(p.x);
        min_y = min_y.min(p.y);
        max_y = max_y.max(p.y);
    }
    SymbolExtents {
        min_x,
        max_x,
        min_y,
        max_y,
    }
}

/// Returns a `2.54 mm`-snapped center `y` so the symbol's top-most pin sits on `target_top_y`.
pub(super) fn align_top_to(ext: SymbolExtents, target_top_y: f64) -> f64 {
    snap_grid(target_top_y - ext.min_y)
}

/// Returns a `2.54 mm`-snapped center `y` so the symbol's bottom-most pin sits on `target_bot_y`.
pub(super) fn align_bottom_to(ext: SymbolExtents, target_bot_y: f64) -> f64 {
    snap_grid(target_bot_y - ext.max_y)
}

/// Returns a `2.54 mm`-snapped center `x` so the symbol's right-most pin sits on `target_right_x`.
pub(super) fn align_right_to(ext: SymbolExtents, target_right_x: f64) -> f64 {
    snap_grid(target_right_x - ext.max_x)
}

/// Returns a `2.54 mm`-snapped center `x` so the symbol's left-most pin sits on `target_left_x`.
pub(super) fn align_left_to(ext: SymbolExtents, target_left_x: f64) -> f64 {
    snap_grid(target_left_x - ext.min_x)
}

/// Finds a connected pin's exact `y` grid line on already-placed components so a series
/// passive (`R`, `F`, `L`, `D`) aligns dead-straight horizontally with its parent pin.
pub(super) fn find_connected_pin_y(
    spec: &DeclarativeComponentSpec,
    placed: &[(&DeclarativeComponentSpec, PlacedComponentInfo)],
    used_ys: &[f64],
    min_y: f64,
    max_y: f64,
) -> Option<f64> {
    let part_nets: Vec<&str> = spec
        .pins
        .values()
        .map(|s| s.trim())
        .filter(|n| !n.is_empty() && !n.eq_ignore_ascii_case("NC") && !is_rail(n))
        .collect();
    if part_nets.is_empty() {
        return None;
    }
    for (other_spec, other_comp) in placed {
        for pin in &other_comp.pins {
            let net = pin_mapped_net(other_spec, &pin.pin_number, &pin.pin_name);
            if part_nets.contains(&net) {
                let cand = snap_grid(pin.y);
                let clear = cand >= min_y
                    && cand <= max_y
                    && used_ys.iter().all(|&uy| (uy - cand).abs() >= 7.60);
                if clear {
                    return Some(cand);
                }
            }
        }
    }
    None
}

/// Resolves an optional explicit `(grid_col, grid_row)` inside block bounds to `(x, y)` on
/// the `2.54 mm` KiCad grid (`1 grid cell = 15.24 mm = 6 x 2.54 mm` pitch).
pub(super) fn resolve_grid_cell(
    grid_col: Option<u32>,
    grid_row: Option<u32>,
    inner_left: f64,
    inner_top: f64,
    inner_right: f64,
    inner_bot: f64,
) -> Option<[f64; 2]> {
    let (col, row) = (grid_col?, grid_row?);
    const CELL_X: f64 = 17.78; // 7 * 2.54 mm
    const CELL_Y: f64 = 15.24; // 6 * 2.54 mm
    let x = snap_grid((inner_left + col as f64 * CELL_X).clamp(inner_left, inner_right));
    let y = snap_grid((inner_top + row as f64 * CELL_Y).clamp(inner_top, inner_bot));
    Some([x, y])
}

#[cfg(test)]
mod tests {
    use super::*;
    use super::super::sym_lib::SymbolPinDef;
    use std::collections::BTreeMap;

    fn detail_with_pins(pins: Vec<(f64, f64)>) -> SymbolDetail {
        SymbolDetail {
            lib_id: "Device:Test".into(),
            library: "Device".into(),
            name: "Test".into(),
            properties: BTreeMap::new(),
            pins: pins
                .into_iter()
                .enumerate()
                .map(|(i, (rx, ry))| SymbolPinDef {
                    number: (i + 1).to_string(),
                    name: "~".into(),
                    electrical_type: "passive".into(),
                    rel_x: rx,
                    rel_y: ry,
                    angle: 0.0,
                    length: 2.54,
                })
                .collect(),
            raw_lib_symbols_entries: vec![],
        }
    }

    #[test]
    fn small_and_tall_components_align_to_exact_same_top_and_bottom_grid_lines() {
        let small = detail_with_pins(vec![(0.0, 2.54), (0.0, -2.54)]);
        let tall = detail_with_pins(vec![(0.0, 5.08), (0.0, -5.08)]);
        let ext_s = symbol_extents_at_angle(&small, 0.0);
        let ext_t = symbol_extents_at_angle(&tall, 0.0);

        let target_top = 30.48; // 12 * 2.54
        let cy_s = align_top_to(ext_s, target_top);
        let cy_t = align_top_to(ext_t, target_top);
        assert!(((cy_s + ext_s.min_y) - target_top).abs() < 0.01);
        assert!(((cy_t + ext_t.min_y) - target_top).abs() < 0.01);

        let target_bot = 81.28; // 32 * 2.54
        let by_s = align_bottom_to(ext_s, target_bot);
        let by_t = align_bottom_to(ext_t, target_bot);
        assert!(((by_s + ext_s.max_y) - target_bot).abs() < 0.01);
        assert!(((by_t + ext_t.max_y) - target_bot).abs() < 0.01);
    }

    #[test]
    fn narrow_and_wide_components_align_right_edges_on_grid() {
        let narrow = detail_with_pins(vec![(-2.54, 0.0), (2.54, 0.0)]);
        let wide = detail_with_pins(vec![(-7.62, 0.0), (7.62, 0.0)]);
        let ext_n = symbol_extents_at_angle(&narrow, 0.0);
        let ext_w = symbol_extents_at_angle(&wide, 0.0);

        let target_right = 101.6;
        let cx_n = align_right_to(ext_n, target_right);
        let cx_w = align_right_to(ext_w, target_right);
        assert!(((cx_n + ext_n.max_x) - target_right).abs() < 0.01);
        assert!(((cx_w + ext_w.max_x) - target_right).abs() < 0.01);
    }
}

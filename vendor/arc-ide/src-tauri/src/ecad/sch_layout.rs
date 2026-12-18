//! Shared geometry for schematic placement and connection tools.
use super::sch_ast::{component_body_aabb, snap_127, PlacedComponentInfo};
use lexpr::Value;

pub(super) type Bounds = (f64, f64, f64, f64);
pub(super) type Point = (f64, f64);

fn tagged<'a>(node: &'a Value, tag: &'a str) -> impl Iterator<Item = &'a Value> {
    node.list_iter().into_iter().flatten().filter(move |child| {
        child
            .list_iter()
            .and_then(|mut items| items.next())
            .and_then(Value::as_symbol)
            == Some(tag)
    })
}

pub(super) fn overlaps(a: Bounds, b: Bounds, gap: f64) -> bool {
    a.0 < b.2 + gap && a.2 > b.0 - gap && a.1 < b.3 + gap && a.3 > b.1 - gap
}

pub(super) fn segment_bounds(a: Point, b: Point) -> Bounds {
    (a.0.min(b.0), a.1.min(b.1), a.0.max(b.0), a.1.max(b.1))
}

fn translate(b: Bounds, dx: f64, dy: f64) -> Bounds {
    (b.0 + dx, b.1 + dy, b.2 + dx, b.3 + dy)
}

fn text_bounds(node: &Value, property: bool) -> Option<Bounds> {
    let text = node
        .list_iter()?
        .nth(if property { 2 } else { 1 })?
        .as_str()?;
    if text.is_empty() {
        return None;
    }
    let at = tagged(node, "at").next()?;
    let mut coordinates = at.list_iter()?.skip(1).filter_map(Value::as_f64);
    let anchor = (coordinates.next()?, coordinates.next()?);
    let angle = coordinates.next().unwrap_or(0.0);
    let effects = tagged(node, "effects").next()?;
    if let Some(hide) = tagged(effects, "hide").next() {
        if hide.list_iter()?.nth(1).and_then(Value::as_symbol) != Some("no") {
            return None;
        }
    }
    if effects.list_iter()?.any(|v| v.as_symbol() == Some("hide")) {
        return None;
    }
    let size = tagged(effects, "font")
        .next()
        .and_then(|font| tagged(font, "size").next());
    let font = size
        .and_then(|size| size.list_iter()?.nth(1)?.as_f64())
        .unwrap_or(1.27);
    let justify = tagged(effects, "justify").next();
    let has = |word| {
        justify
            .and_then(Value::list_iter)
            .is_some_and(|mut it| it.any(|v| v.as_symbol() == Some(word)))
    };
    let width = font * 0.8 * text.lines().map(|line| line.chars().count()).max().unwrap_or_default() as f64;
    let height = font * (1.0 + 1.3 * text.lines().count().saturating_sub(1) as f64);
    let left = if has("left") {
        0.0
    } else if has("right") {
        -width
    } else {
        -width / 2.0
    };
    if !property && justify.is_none() {
        return Some(label_bounds(text, anchor, angle, font));
    }
    let top = if has("top") {
        0.0
    } else if has("bottom") {
        -height
    } else {
        -height / 2.0
    };
    // KiCad KeepUpright folds 180 -> 0 and 270 -> 90 before rotation.
    let norm_ang = (angle.round() as i32).rem_euclid(360);
    let draw_angle = match norm_ang {
        180 => 0.0,
        270 => 90.0,
        _ => angle,
    };
    let (sin, cos) = draw_angle.to_radians().sin_cos();
    [
        (left, top),
        (left + width, top),
        (left, top + height),
        (left + width, top + height),
    ]
    .into_iter()
    .map(|(x, y)| (anchor.0 + x * cos + y * sin, anchor.1 - x * sin + y * cos))
    .map(|point| segment_bounds(point, point))
    .reduce(union)
}

pub(super) fn label_bounds(text: &str, anchor: Point, angle: f64, font: f64) -> Bounds {
    // Reserve room on either side of the anchor for KiCad's readable text orientation.
    let width = font * 0.8 * text.chars().count() as f64;
    let (x, y) = if angle.rem_euclid(180.0).abs() < 0.1 {
        (width, font * 0.55)
    } else {
        (font * 0.55, width)
    };
    (anchor.0 - x, anchor.1 - y, anchor.0 + x, anchor.1 + y)
}

pub(super) fn union(a: Bounds, b: Bounds) -> Bounds {
    (a.0.min(b.0), a.1.min(b.1), a.2.max(b.2), a.3.max(b.3))
}

pub(super) fn annotations(node: &Value) -> Vec<Bounds> {
    tagged(node, "property")
        .filter_map(|field| text_bounds(field, true))
        .collect()
}

pub(super) fn annotation(node: &Value) -> Option<Bounds> {
    text_bounds(node, false)
}

pub(super) fn symbol_bounds(component: &PlacedComponentInfo, fields: &[Bounds]) -> Bounds {
    // Leave room beyond the shortest stub for a short net label and its clearance.
    const PIN_EXIT_MM: f64 = 7.62;
    let mut bounds = component_body_aabb(component);
    for pin in &component.pins {
        bounds = union(
            bounds,
            segment_bounds(
                (pin.x, pin.y),
                (pin.x + pin.outward_dx * PIN_EXIT_MM, pin.y + pin.outward_dy * PIN_EXIT_MM),
            ),
        );
    }
    fields.iter().copied().fold(bounds, union)
}

pub(super) fn find_placement(
    origin: Point,
    symbol: Bounds,
    occupied: &[Bounds],
) -> Result<Point, String> {
    for radius in 0_i32..=40 {
        for dx in -radius..=radius {
            let dy = radius - dx.abs();
            for dy in [dy, -dy] {
                let offset = (f64::from(dx) * 1.27, f64::from(dy) * 1.27);
                let candidate = translate(symbol, offset.0, offset.1);
                if candidate.0 >= 0.0
                    && candidate.1 >= 0.0
                    && occupied
                        .iter()
                        .all(|&other| !overlaps(candidate, other, 1.27))
                {
                    return Ok((snap_127(origin.0 + offset.0), snap_127(origin.1 + offset.1)));
                }
            }
        }
    }
    Err("No clear schematic placement within 50.8 mm of the requested position".into())
}

pub(super) fn shift_symbol(node: &Value, dx: f64, dy: f64) -> Value {
    fn shift_at(node: &Value, dx: f64, dy: f64) -> Value {
        let mut values: Vec<Value> = node.list_iter().unwrap().cloned().collect();
        values[1] = Value::from(values[1].as_f64().unwrap() + dx);
        values[2] = Value::from(values[2].as_f64().unwrap() + dy);
        Value::list(values)
    }
    fn head(node: &Value) -> Option<&str> {
        node.list_iter()?.next()?.as_symbol()
    }
    Value::list(node.list_iter().unwrap().map(|child| match head(child) {
        Some("at") => shift_at(child, dx, dy),
        Some("property") => Value::list(child.list_iter().unwrap().map(|field| {
            if head(field) == Some("at") {
                shift_at(field, dx, dy)
            } else {
                field.clone()
            }
        })),
        _ => child.clone(),
    }))
}

//! S-expression body extraction, text bounding-box estimation, property mutation,
//! and collision scoring helpers for schematic label optimization.

use super::sch_ast::fmt_f;
use super::sch_label_router::{overlaps, Obstacles, RectBox};
use super::sym_lib::{arg_str, as_f64, head_name, list_items, nth_val};
use lexpr::Value;

pub(super) fn find_child<'a>(node: &'a Value, tag: &str) -> Option<&'a Value> {
    list_items(node)?
        .into_iter()
        .find(|c| head_name(c) == Some(tag))
}

pub(super) fn parse_at_xy_ang(node: &Value) -> Option<(f64, f64, f64)> {
    let at = find_child(node, "at")?;
    let x = nth_val(at, 1).and_then(as_f64)?;
    let y = nth_val(at, 2).and_then(as_f64)?;
    let a = nth_val(at, 3).and_then(as_f64).unwrap_or(0.0);
    Some((x, y, a))
}

pub(crate) fn get_prop_str(sym: &Value, key: &str) -> Option<String> {
    for c in list_items(sym)? {
        if head_name(c) == Some("property") && arg_str(c, 1) == Some(key) {
            return arg_str(c, 2).map(|s| s.to_string());
        }
    }
    None
}

pub(super) fn get_prop_pos(sym: &Value, key: &str) -> Option<(f64, f64, f64)> {
    for c in list_items(sym)? {
        if head_name(c) == Some("property") && arg_str(c, 1) == Some(key) {
            return parse_at_xy_ang(c);
        }
    }
    None
}

pub(super) fn drawn_body(
    symbol: &Value,
    unit: u32,
    x: f64,
    y: f64,
    angle: f64,
    mirror: Option<&str>,
) -> Option<RectBox> {
    let mut points = Vec::new();
    for definition in list_items(symbol)?
        .into_iter()
        .filter(|n| head_name(n) == Some("symbol"))
    {
        let mut suffix = arg_str(definition, 1).unwrap_or("").rsplit('_');
        let style = suffix.next().and_then(|s| s.parse::<u32>().ok()).unwrap_or(0);
        let drawing_unit = suffix.next().and_then(|s| s.parse::<u32>().ok()).unwrap_or(0);
        if (drawing_unit != 0 && drawing_unit != unit) || style > 1 {
            continue;
        }
        for graphic in list_items(definition).unwrap_or_default() {
            let coords = |p: &Value| {
                Some((
                    nth_val(p, 1).and_then(as_f64)?,
                    nth_val(p, 2).and_then(as_f64)?,
                ))
            };
            match head_name(graphic) {
                Some("rectangle") => {
                    if let (Some((x0, y0)), Some((x1, y1))) = (
                        find_child(graphic, "start").and_then(coords),
                        find_child(graphic, "end").and_then(coords),
                    ) {
                        points.extend([(x0, y0), (x0, y1), (x1, y0), (x1, y1)]);
                    }
                }
                Some("polyline") => {
                    if let Some(vertices) = find_child(graphic, "pts").and_then(list_items) {
                        points.extend(vertices.into_iter().skip(1).filter_map(coords));
                    }
                }
                Some("circle") => {
                    if let (Some((cx, cy)), Some(radius)) = (
                        find_child(graphic, "center").and_then(coords),
                        find_child(graphic, "radius")
                            .and_then(|n| nth_val(n, 1))
                            .and_then(as_f64),
                    ) {
                        points.extend([(cx - radius, cy - radius), (cx + radius, cy + radius)]);
                    }
                }
                _ => {}
            }
        }
    }
    let (sin, cos) = angle.to_radians().sin_cos();
    let mut world = points.into_iter().map(|(px, py)| {
        let rx = px * cos - py * sin;
        let ry = px * sin + py * cos;
        (
            x + if mirror == Some("y") { -rx } else { rx },
            y - if mirror == Some("x") { -ry } else { ry },
        )
    });
    let (first_x, first_y) = world.next()?;
    Some(world.fold(
        RectBox {
            min_x: first_x,
            min_y: first_y,
            max_x: first_x,
            max_y: first_y,
        },
        |b, (wx, wy)| RectBox {
            min_x: b.min_x.min(wx),
            min_y: b.min_y.min(wy),
            max_x: b.max_x.max(wx),
            max_y: b.max_y.max(wy),
        },
    ))
}

pub(super) fn estimate_text_box(
    text: &str,
    x: f64,
    y: f64,
    sym_ang: f64,
    prop_ang: f64,
    justify: Option<&str>,
    font: f64,
) -> RectBox {
    let odd_sym = ((sym_ang.round() as i32).rem_euclid(180)) == 90;
    let odd_prop = ((prop_ang.round() as i32).rem_euclid(180)) == 90;
    let vertical = if odd_sym { !odd_prop } else { odd_prop };
    let text_w = f64::max(1.8, text.chars().count() as f64 * font * 0.92);
    let text_h = font * 1.38;
    if vertical {
        return RectBox {
            min_x: x - text_h / 2.0,
            max_x: x + text_h / 2.0,
            min_y: y - text_w / 2.0,
            max_y: y + text_w / 2.0,
        };
    }
    match justify {
        Some("left") => RectBox {
            min_x: x,
            max_x: x + text_w,
            min_y: y - text_h / 2.0,
            max_y: y + text_h / 2.0,
        },
        Some("right") => RectBox {
            min_x: x - text_w,
            max_x: x,
            min_y: y - text_h / 2.0,
            max_y: y + text_h / 2.0,
        },
        _ => RectBox {
            min_x: x - text_w / 2.0,
            max_x: x + text_w / 2.0,
            min_y: y - text_h / 2.0,
            max_y: y + text_h / 2.0,
        },
    }
}

pub(super) fn update_prop_pos(
    sym: &Value,
    key: &str,
    nx: f64,
    ny: f64,
    nang: f64,
    justify: Option<&str>,
) -> Value {
    let items: Vec<Value> = sym
        .list_iter()
        .map(|it| it.cloned().collect())
        .unwrap_or_default();
    let updated: Vec<Value> = items
        .into_iter()
        .map(|child| {
            if head_name(&child) == Some("property") && arg_str(&child, 1) == Some(key) {
                let p_items: Vec<Value> = child
                    .list_iter()
                    .map(|it| it.cloned().collect())
                    .unwrap_or_default();
                let new_p: Vec<Value> = p_items
                    .into_iter()
                    .map(|sub| {
                        if head_name(&sub) == Some("at") {
                            lexpr::from_str(&format!("(at {} {} {})", fmt_f(nx), fmt_f(ny), fmt_f(nang)))
                                .unwrap_or(sub)
                        } else if head_name(&sub) == Some("effects") {
                            let hidden = sub.list_iter().into_iter().flatten().any(|v| {
                                v.as_symbol() == Some("hide")
                                    || (head_name(v) == Some("hide")
                                        && nth_val(v, 1).and_then(Value::as_symbol) != Some("no"))
                            });
                            let hide_s = if hidden { " (hide yes)" } else { "" };
                            let just_s = justify.map(|j| format!(" (justify {})", j)).unwrap_or_default();
                            lexpr::from_str(&format!("(effects (font (size 1.27 1.27)){}{})", just_s, hide_s))
                                .unwrap_or(sub)
                        } else {
                            sub
                        }
                    })
                    .collect();
                Value::list(new_p)
            } else {
                child
            }
        })
        .collect();
    Value::list(updated)
}

pub(super) fn score_boxes(cands: &[RectBox], ax: f64, ay: f64, obs: &Obstacles, placed: &[RectBox]) -> f64 {
    let mut pen = 0.0;
    for &cb in cands {
        let cx = (cb.min_x + cb.max_x) * 0.5;
        let cy = (cb.min_y + cb.max_y) * 0.5;
        pen += (cx - ax).hypot(cy - ay) * 0.25;
        for &b in &obs.bodies { if overlaps(cb, b) { pen += 1000.0; } }
        for &w in &obs.wires { if overlaps(cb, w) { pen += 800.0; } }
        for &j in &obs.junctions { if overlaps(cb, j) { pen += 900.0; } }
        for &br in &obs.borders { if overlaps(cb, br) { pen += 700.0; } }
        for &pt in placed { if overlaps(cb, pt) { pen += 950.0; } }
    }
    pen
}

pub(super) fn net_label_has_spin_mismatch(node: &Value, angle: f64) -> bool {
    let norm = (angle.round() as i32).rem_euclid(360);
    let expected_right = matches!(norm, 180 | 270);
    let mut has_left = false;
    let mut has_right = false;
    if let Some(eff) = find_child(node, "effects") {
        if let Some(j) = find_child(eff, "justify") {
            for sym in j.list_iter().into_iter().flatten().skip(1).filter_map(Value::as_symbol) {
                if sym == "left" {
                    has_left = true;
                } else if sym == "right" {
                    has_right = true;
                }
            }
        }
    }
    if expected_right {
        !has_right || has_left
    } else {
        has_right
    }
}

pub(super) fn update_net_label_pose(node: &Value, nx: f64, ny: f64, angle: f64) -> Value {
    let kind = head_name(node).unwrap_or("global_label");
    let norm = (angle.round() as i32).rem_euclid(360);
    let justify_right = matches!(norm, 180 | 270);
    let just_str = if kind == "label" {
        if justify_right { "(justify right bottom)" } else { "(justify left bottom)" }
    } else if justify_right {
        "(justify right)"
    } else {
        "(justify left)"
    };
    let just_node = lexpr::from_str(just_str).unwrap_or(Value::Nil);

    let items: Vec<Value> = node.list_iter().map(|it| it.cloned().collect()).unwrap_or_default();
    let mut saw_effects = false;
    let mut updated: Vec<Value> = items
        .into_iter()
        .map(|child| {
            if head_name(&child) == Some("at") {
                lexpr::from_str(&format!("(at {} {} {})", fmt_f(nx), fmt_f(ny), fmt_f(angle)))
                    .unwrap_or(child)
            } else if head_name(&child) == Some("effects") {
                saw_effects = true;
                let mut eff_items: Vec<Value> = child
                    .list_iter()
                    .map(|it| it.cloned().collect())
                    .unwrap_or_default();
                let mut replaced = false;
                for sub in eff_items.iter_mut() {
                    if head_name(sub) == Some("justify") {
                        *sub = just_node.clone();
                        replaced = true;
                    }
                }
                if !replaced {
                    eff_items.push(just_node.clone());
                }
                Value::list(eff_items)
            } else {
                child
            }
        })
        .collect();
    if !saw_effects {
        if let Ok(eff) = lexpr::from_str(&format!("(effects (font (size 1.27 1.27)) {})", just_str)) {
            updated.push(eff);
        }
    }
    Value::list(updated)
}

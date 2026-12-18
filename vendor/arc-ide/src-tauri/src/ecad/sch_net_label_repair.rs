//! Repairs existing schematic net labels whose KiCad `SPIN_STYLE` `(justify ...)` or
//! orientation causes the label box to project backward into its wire or symbol body,
//! or collide with neighboring components, wires, and labels.

use super::sch_ast::{
    fmt_f, insert_schematic_nodes, net_label_visual_angle, snap_127, wire_sexpr,
    PlacedComponentInfo,
};
use super::sch_label_fields::{
    net_label_has_spin_mismatch, parse_at_xy_ang, update_net_label_pose,
};
use super::sch_label_router::{estimate_net_label_box, overlaps, Obstacles, RectBox};
use super::sym_lib::{arg_str, head_name};
use lexpr::Value;

const EPS: f64 = 0.05;

fn pt_near(a: (f64, f64), b: (f64, f64)) -> bool {
    (a.0 - b.0).abs() <= EPS && (a.1 - b.1).abs() <= EPS
}

fn pt_on_segment_interior(pt: (f64, f64), a: (f64, f64), b: (f64, f64)) -> bool {
    if pt_near(pt, a) || pt_near(pt, b) {
        return false;
    }
    let min_x = a.0.min(b.0) - EPS;
    let max_x = a.0.max(b.0) + EPS;
    let min_y = a.1.min(b.1) - EPS;
    let max_y = a.1.max(b.1) + EPS;
    if pt.0 < min_x || pt.0 > max_x || pt.1 < min_y || pt.1 > max_y {
        return false;
    }
    let dx = b.0 - a.0;
    let dy = b.1 - a.1;
    let len = dx.hypot(dy);
    if len < EPS {
        return false;
    }
    let cross = ((pt.0 - a.0) * dy - (pt.1 - a.1) * dx).abs() / len;
    cross <= EPS
}

fn dir_vec(angle: f64) -> (f64, f64) {
    match (angle.round() as i32).rem_euclid(360) {
        90 => (0.0, -1.0),
        180 => (-1.0, 0.0),
        270 => (0.0, 1.0),
        _ => (1.0, 0.0),
    }
}

fn vec_to_angle(dx: f64, dy: f64) -> f64 {
    if dx.abs() >= dy.abs() {
        if dx < 0.0 { 180.0 } else { 0.0 }
    } else if dy < 0.0 {
        90.0
    } else {
        270.0
    }
}

fn trim_anchor_end(box_r: RectBox, angle: f64, trim: f64) -> RectBox {
    match (angle.round() as i32).rem_euclid(360) {
        90 => RectBox { max_y: (box_r.max_y - trim).max(box_r.min_y), ..box_r },
        180 => RectBox { max_x: (box_r.max_x - trim).max(box_r.min_x), ..box_r },
        270 => RectBox { min_y: (box_r.min_y + trim).min(box_r.max_y), ..box_r },
        _ => RectBox { min_x: (box_r.min_x + trim).min(box_r.max_x), ..box_r },
    }
}

fn seg_box(a: (f64, f64), b: (f64, f64)) -> RectBox {
    RectBox {
        min_x: a.0.min(b.0) - 0.65,
        max_x: a.0.max(b.0) + 0.65,
        min_y: a.1.min(b.1) - 0.65,
        max_y: a.1.max(b.1) + 0.65,
    }
}

pub(super) fn repair_existing_net_labels(
    top_items: &mut Vec<Value>,
    obs: &mut Obstacles,
    placed_text: &mut Vec<RectBox>,
    sym_indices: &[(usize, PlacedComponentInfo, bool, RectBox)],
    wire_segs: &[((f64, f64), (f64, f64))],
) -> usize {
    let drawn_bodies: Vec<RectBox> = sym_indices
        .iter()
        .filter(|(_, _, is_pwr, _)| !*is_pwr)
        .map(|(_, _, _, body)| RectBox {
            min_x: body.min_x - 0.25,
            min_y: body.min_y - 0.25,
            max_x: body.max_x + 0.25,
            max_y: body.max_y + 0.25,
        })
        .collect();

    let mut adjusted = 0usize;
    let mut new_wire_nodes = Vec::new();
    let mut accepted_boxes: Vec<RectBox> = Vec::new();

    for idx in 0..top_items.len() {
        let is_net_lbl = matches!(
            head_name(&top_items[idx]),
            Some("label" | "global_label" | "hierarchical_label")
        );
        if !is_net_lbl {
            continue;
        }
        let Some(txt) = arg_str(&top_items[idx], 1).map(|s| s.to_string()) else {
            continue;
        };
        let Some((lx, ly, cur_ang)) = parse_at_xy_ang(&top_items[idx]) else {
            continue;
        };

        let mut touching_wires = Vec::new();
        for &(a, b) in wire_segs {
            if pt_near((lx, ly), a) {
                touching_wires.push(b);
            } else if pt_near((lx, ly), b) {
                touching_wires.push(a);
            }
        }
        let on_mid_wire = wire_segs
            .iter()
            .any(|&(a, b)| pt_on_segment_interior((lx, ly), a, b));

        let mut pin_match: Option<(f64, f64)> = None;
        for (_, comp, _, _) in sym_indices {
            for pin in &comp.pins {
                if pt_near((lx, ly), (pin.x, pin.y)) {
                    pin_match = Some((pin.outward_dx, pin.outward_dy));
                    break;
                }
            }
            if pin_match.is_some() {
                break;
            }
        }

        let out_dir: Option<(f64, f64)> = if touching_wires.len() == 1 && !on_mid_wire {
            let other = touching_wires[0];
            let dx = lx - other.0;
            let dy = ly - other.1;
            if dx.abs() >= dy.abs() {
                Some((if dx >= 0.0 { 1.0 } else { -1.0 }, 0.0))
            } else {
                Some((0.0, if dy >= 0.0 { 1.0 } else { -1.0 }))
            }
        } else {
            pin_match
        };

        let cur_vis = net_label_visual_angle(&top_items[idx], cur_ang);
        let is_clear = |x: f64, y: f64, ang: f64, accepted: &[RectBox], obs_ref: &Obstacles, placed_ref: &[RectBox]| -> bool {
            let b = estimate_net_label_box(&txt, x, y, ang);
            let ink = trim_anchor_end(b, ang, 0.95);
            if drawn_bodies.iter().any(|&db| overlaps(b, db)) {
                return false;
            }
            if obs_ref.bodies.iter().any(|&ob| overlaps(ink, ob)) {
                return false;
            }
            if obs_ref.wires.iter().chain(&obs_ref.junctions).chain(&obs_ref.borders).any(|&ow| overlaps(ink, ow)) {
                return false;
            }
            let pad = RectBox {
                min_x: b.min_x - 0.25,
                max_x: b.max_x + 0.25,
                min_y: b.min_y - 0.25,
                max_y: b.max_y + 0.25,
            };
            !accepted.iter().chain(placed_ref).any(|&ab| overlaps(pad, ab))
        };

        let spin_bad = net_label_has_spin_mismatch(&top_items[idx], cur_ang);
        let backward = out_dir.is_some_and(|(ox, oy)| {
            let (vx, vy) = dir_vec(cur_vis);
            vx * ox + vy * oy < -0.5
        });
        let collides = !is_clear(lx, ly, cur_vis, &accepted_boxes, obs, placed_text);

        if !spin_bad && !backward && !collides {
            accepted_boxes.push(estimate_net_label_box(&txt, lx, ly, cur_vis));
            continue;
        }

        let mut cand_angles: Vec<f64> = Vec::new();
        if let Some((ox, oy)) = out_dir {
            cand_angles.push(vec_to_angle(ox, oy));
        }
        for a in [0.0, 180.0, 90.0, 270.0] {
            if !cand_angles.iter().any(|&c| (c - a).abs() < 1.0) {
                cand_angles.push(a);
            }
        }
        // Never project straight back into the connected wire or pin stem if avoidable.
        let forward_angles: Vec<f64> = cand_angles
            .iter()
            .copied()
            .filter(|&a| {
                out_dir.is_none_or(|(ox, oy)| {
                    let (vx, vy) = dir_vec(a);
                    vx * ox + vy * oy >= -0.5
                })
            })
            .collect();

        let in_place = forward_angles
            .iter()
            .copied()
            .find(|&a| is_clear(lx, ly, a, &accepted_boxes, obs, placed_text));

        if let Some(best_ang) = in_place {
            let final_box = estimate_net_label_box(&txt, lx, ly, best_ang);
            top_items[idx] = update_net_label_pose(&top_items[idx], lx, ly, best_ang);
            accepted_boxes.push(final_box);
            adjusted += 1;
            continue;
        }

        // If pinned on a symbol pin or blocked in place and it's a leaf anchor,
        // extend a clean outward wire stub / L-elbow into open whitespace.
        let is_leaf = !on_mid_wire && touching_wires.len() <= 1;
        let mut stub_solved = None;
        if is_leaf {
            let (ox, oy) = out_dir.unwrap_or_else(|| dir_vec(cur_vis));
            let mut routes: Vec<(Vec<(f64, f64)>, f64)> = Vec::new();
            for step in [2.54_f64, 3.81, 5.08, 6.35] {
                let tx = snap_127(lx + ox * step);
                let ty = snap_127(ly + oy * step);
                routes.push((vec![(lx, ly), (tx, ty)], vec_to_angle(ox, oy)));
                // If outgoing wire was vertical, try clean horizontal L-elbows too.
                if ox.abs() < 0.1 {
                    for h_dir in [1.0_f64, -1.0] {
                        for hx in [2.54_f64, 3.81, 5.08] {
                            let ex = snap_127(lx + h_dir * hx);
                            routes.push((
                                vec![(lx, ly), (lx, ty), (ex, ty)],
                                if h_dir > 0.0 { 0.0 } else { 180.0 },
                            ));
                        }
                    }
                }
            }
            for (route, end_ang) in routes {
                let wire_ok = route.windows(2).enumerate().all(|(seg_i, p)| {
                    let sb = seg_box(p[0], p[1]);
                    let trimmed = if seg_i == 0 {
                        trim_anchor_end(sb, vec_to_angle(p[1].0 - p[0].0, p[1].1 - p[0].1), 0.85)
                    } else {
                        sb
                    };
                    !drawn_bodies.iter().any(|&db| overlaps(trimmed, db))
                        && !accepted_boxes.iter().any(|&ab| overlaps(sb, ab))
                });
                if !wire_ok {
                    continue;
                }
                let tip = route[route.len() - 1];
                if is_clear(tip.0, tip.1, end_ang, &accepted_boxes, obs, placed_text) {
                    stub_solved = Some((route, tip, end_ang));
                    break;
                }
            }
        }

        if let Some((route, tip, best_ang)) = stub_solved {
            for p in route.windows(2) {
                new_wire_nodes.push(wire_sexpr(p[0].0, p[0].1, p[1].0, p[1].1));
                obs.wires.push(seg_box(p[0], p[1]));
            }
            let final_box = estimate_net_label_box(&txt, tip.0, tip.1, best_ang);
            top_items[idx] = update_net_label_pose(&top_items[idx], tip.0, tip.1, best_ang);
            accepted_boxes.push(final_box);
            adjusted += 1;
        } else {
            let fallback_ang = forward_angles.first().copied().unwrap_or(cur_vis);
            if spin_bad || backward || (fallback_ang - cur_ang).abs() > 0.5 {
                top_items[idx] = update_net_label_pose(&top_items[idx], lx, ly, fallback_ang);
                adjusted += 1;
            }
            accepted_boxes.push(estimate_net_label_box(&txt, lx, ly, fallback_ang));
        }
    }

    if !new_wire_nodes.is_empty() {
        let _ = insert_schematic_nodes(top_items, &new_wire_nodes);
    }
    for b in accepted_boxes {
        placed_text.push(RectBox {
            min_x: b.min_x - 0.35,
            min_y: b.min_y - 0.35,
            max_x: b.max_x + 0.35,
            max_y: b.max_y + 0.35,
        });
    }
    let _ = fmt_f;
    adjusted
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ecad::sch_ast::{net_label_visual_angle, PlacedPinWorld};
    use crate::ecad::sch_label_fields::net_label_has_spin_mismatch;

    fn resistor_comp(reference: &str, x: f64, y: f64) -> PlacedComponentInfo {
        PlacedComponentInfo {
            reference: reference.into(),
            value: "10k".into(),
            footprint: String::new(),
            lib_id: "Device:R".into(),
            uuid: String::new(),
            x,
            y,
            angle: 0.0,
            pins: vec![
                PlacedPinWorld {
                    pin_number: "1".into(),
                    pin_name: "~".into(),
                    electrical_type: "passive".into(),
                    x,
                    y: y - 3.81,
                    outward_dx: 0.0,
                    outward_dy: -1.0,
                },
                PlacedPinWorld {
                    pin_number: "2".into(),
                    pin_name: "~".into(),
                    electrical_type: "passive".into(),
                    x,
                    y: y + 3.81,
                    outward_dx: 0.0,
                    outward_dy: 1.0,
                },
            ],
        }
    }

    #[test]
    fn repairs_inverted_spin_style_global_labels_on_vertical_pins() {
        let sch = r#"(kicad_sch
          (global_label "I2C_SDA" (shape passive) (at 50 53.81 270) (fields_autoplaced yes) (effects (font (size 1.27 1.27)) (justify left)) (uuid "u1"))
          (global_label "LOAD2_OUT" (shape passive) (at 80 46.19 90) (fields_autoplaced yes) (effects (font (size 1.27 1.27)) (justify right)) (uuid "u2"))
          (sheet_instances (path "/" (page "1")))
        )"#;
        let ast = lexpr::from_str(sch).unwrap();
        let mut items: Vec<Value> = ast.list_iter().unwrap().cloned().collect();
        let mut obs = Obstacles { bodies: vec![], wires: vec![], junctions: vec![], borders: vec![] };
        let mut placed = vec![];
        let syms = vec![
            (0, resistor_comp("R9", 50.0, 50.0), false, RectBox { min_x: 49.0, min_y: 47.46, max_x: 51.0, max_y: 52.54 }),
            (1, resistor_comp("Q2", 80.0, 50.0), false, RectBox { min_x: 79.0, min_y: 47.46, max_x: 81.0, max_y: 52.54 }),
        ];
        let fixed = repair_existing_net_labels(&mut items, &mut obs, &mut placed, &syms, &[]);
        assert_eq!(fixed, 2);
        let n1 = &items[1];
        let n2 = &items[2];
        assert!(!net_label_has_spin_mismatch(n1, 270.0));
        assert_eq!(net_label_visual_angle(n1, 270.0), 270.0);
        assert!(!net_label_has_spin_mismatch(n2, 90.0));
        assert_eq!(net_label_visual_angle(n2, 90.0), 90.0);
    }

    #[test]
    fn flips_backward_wire_label_to_outward_direction() {
        let sch = r#"(kicad_sch
          (global_label "NET_A" (shape passive) (at 50 56.35 90) (fields_autoplaced yes) (effects (font (size 1.27 1.27)) (justify left)) (uuid "u1"))
          (sheet_instances (path "/" (page "1")))
        )"#;
        let ast = lexpr::from_str(sch).unwrap();
        let mut items: Vec<Value> = ast.list_iter().unwrap().cloned().collect();
        let mut obs = Obstacles { bodies: vec![], wires: vec![], junctions: vec![], borders: vec![] };
        let mut placed = vec![];
        let wires = vec![((50.0, 51.27), (50.0, 56.35))];
        obs.wires.push(seg_box((50.0, 51.27), (50.0, 56.35)));
        let fixed = repair_existing_net_labels(&mut items, &mut obs, &mut placed, &[], &wires);
        assert_eq!(fixed, 1);
        assert_eq!(net_label_visual_angle(&items[1], 270.0), 270.0);
        assert!(!net_label_has_spin_mismatch(&items[1], 270.0));
    }
}

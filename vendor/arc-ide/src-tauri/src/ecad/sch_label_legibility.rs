//! Schematic Text Legibility & Net-Label Declutter Audit Engine.
//! Normalizes upside-down (180/270 deg) text to legible 0/90 deg and audits labels/text
//! for wire-through-text, overlapping labels, and title-block collisions without moving wire anchors.

use super::sch_label_fields::{find_child, parse_at_xy_ang, update_prop_pos};
use super::sch_label_router::{estimate_net_label_box, overlaps, Obstacles, RectBox};
use super::sym_lib::{arg_str, as_f64, head_name, list_items, nth_val};
use lexpr::Value;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LegibilityIssue {
    pub code: String,
    pub message: String,
    pub pos_mm: [f64; 2],
}

fn flip_angle_0_or_90(ang: f64) -> f64 {
    let q = (ang.round() as i32).rem_euclid(360);
    match q {
        180 => 0.0,
        270 => 90.0,
        _ => ang,
    }
}

pub(super) fn normalize_and_audit_legibility(
    top_items: &mut [Value],
    obs: &Obstacles,
    paper: Option<&str>,
) -> (usize, Vec<LegibilityIssue>) {
    let mut fixed = 0usize;
    let mut issues = Vec::new();

    let title_box = match paper.unwrap_or("A3").to_ascii_uppercase().as_str() {
        "A4" => RectBox { min_x: 185.0, max_x: 297.0, min_y: 165.0, max_y: 210.0 },
        _ => RectBox { min_x: 300.0, max_x: 420.0, min_y: 245.0, max_y: 297.0 },
    };

    for item in top_items.iter_mut() {
        if head_name(item) == Some("symbol") {
            for key in ["Reference", "Value"] {
                let cur_pos = list_items(item).and_then(|c| {
                    c.iter().find_map(|p| {
                        if head_name(p) == Some("property")
                            && list_items(p).and_then(|pc| pc.get(1).and_then(|v| v.as_str())) == Some(key)
                        {
                            find_child(p, "at").and_then(|_| parse_at_xy_ang(p))
                        } else {
                            None
                        }
                    })
                });
                if let Some((px, py, pang)) = cur_pos {
                    let norm = flip_angle_0_or_90(pang);
                    if (norm - pang).abs() > 0.5 {
                        *item = update_prop_pos(item, key, px, py, norm, None);
                        fixed += 1;
                    }
                }
            }
        }
    }

    let mut seen_label_boxes: Vec<RectBox> = Vec::new();
    for item in top_items.iter() {
        match head_name(item) {
            Some("label") | Some("global_label") | Some("hierarchical_label") => {
                if let (Some(txt), Some((x, y, ang))) = (arg_str(item, 1), parse_at_xy_ang(item)) {
                    let visual_a = super::sch_ast::net_label_visual_angle(item, ang);
                    let lb = estimate_net_label_box(txt, x, y, visual_a);
                    if overlaps(lb, title_box) {
                        issues.push(LegibilityIssue {
                            code: "SCH_TEXT_IN_TITLE_BLOCK".to_string(),
                            message: format!("Net label '{}' at ({:.1}, {:.1}) overlaps title-block zone.", txt, x, y),
                            pos_mm: [x, y],
                        });
                    }
                    if obs.wires.iter().any(|w| {
                        let anchor_touches = (x >= w.min_x && x <= w.max_x) && (y >= w.min_y && y <= w.max_y);
                        !anchor_touches && overlaps(lb, *w)
                    }) {
                        issues.push(LegibilityIssue {
                            code: "SCH_WIRE_THROUGH_TEXT".to_string(),
                            message: format!("Net label '{}' body at ({:.1}, {:.1}) crosses an unrelated wire.", txt, x, y),
                            pos_mm: [x, y],
                        });
                    }
                    if super::sch_label_fields::net_label_has_spin_mismatch(item, ang) {
                        issues.push(LegibilityIssue {
                            code: "SCH_LABEL_SPIN_MISMATCH".to_string(),
                            message: format!("Net label '{}' at ({:.1}, {:.1}) has mismatched KiCad SPIN_STYLE justify.", txt, x, y),
                            pos_mm: [x, y],
                        });
                    }
                    let ink = match (visual_a.round() as i32).rem_euclid(360) {
                        90 => RectBox { max_y: (lb.max_y - 0.95).max(lb.min_y), ..lb },
                        180 => RectBox { max_x: (lb.max_x - 0.95).max(lb.min_x), ..lb },
                        270 => RectBox { min_y: (lb.min_y + 0.95).min(lb.max_y), ..lb },
                        _ => RectBox { min_x: (lb.min_x + 0.95).min(lb.max_x), ..lb },
                    };
                    if obs.bodies.iter().any(|b| overlaps(ink, *b)) {
                        issues.push(LegibilityIssue {
                            code: "SCH_LABEL_ON_BODY".to_string(),
                            message: format!("Net label '{}' at ({:.1}, {:.1}) overlaps a component symbol body.", txt, x, y),
                            pos_mm: [x, y],
                        });
                    }
                    if seen_label_boxes.iter().any(|prev| overlaps(lb, *prev)) {
                        issues.push(LegibilityIssue {
                            code: "SCH_LABEL_OVERLAP".to_string(),
                            message: format!("Net label '{}' at ({:.1}, {:.1}) overlaps an adjacent net label.", txt, x, y),
                            pos_mm: [x, y],
                        });
                    }
                    seen_label_boxes.push(lb);
                }
            }
            Some("text") => {
                if let (Some(txt), Some((x, y, ang))) = (arg_str(item, 1), parse_at_xy_ang(item)) {
                    let q = (ang.round() as i32).rem_euclid(360);
                    if q == 180 || q == 270 {
                        issues.push(LegibilityIssue {
                            code: "SCH_TEXT_UPSIDE_DOWN".to_string(),
                            message: format!("Schematic text '{}' has upside-down rotation {} deg.", txt, q),
                            pos_mm: [x, y],
                        });
                    }
                }
            }
            _ => {}
        }
    }
    let _ = (nth_val, as_f64);
    (fixed, issues)
}

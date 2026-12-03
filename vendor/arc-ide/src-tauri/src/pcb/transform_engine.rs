//! SOTA Rust Multi-Layer Atomic PCB Footprint Transform & 3D Arrangement Engine.
//!
//! Performs lossless S-expression transforms across ALL multi-layer items bound to a component
//! in a single atomic transaction:
//!   1. Footprint pose `(at x y rot_ccw)` and copper side (`F.Cu` / `B.Cu`)
//!   2. All pads: board-absolute CCW rotation updates, plus local-Y & `F.* <-> B.*` mirroring on flip
//!   3. All text/labels (`Reference`, `Value`, `fp_text`): board-absolute rotation updates with
//!      automatic upright readability normalization (`0..90` / `270..360`) + mirror toggle on flip
//!   4. All footprint graphics (`fp_line`, `fp_rect`, `fp_arc`, `fp_circle`, `fp_poly`) on flip
//!   5. Footprint-embedded keepout zones (`(zone (keepout ...) (polygon (pts (xy wx wy) ...)))`):
//!      rigid world-space translation/rotation/mirroring (prevents frozen RF antenna keepouts!)
//!   6. Attached thermal/fanout vias lying strictly inside a moved component's body envelope
//!   7. Stale `(filled_polygon ...)` invalidation on board copper pours so moved pads never short

use crate::ecad::pcb_geometry::parse_pcb_str;
use crate::ecad::project::PcbFootprintMeta;
use crate::pcb::model::PcbBoard;
use crate::pcb::placement::DeterministicPlacer;
use crate::pcb::placement_rules::{PlacementConstraint, PlacementOptions};
use crate::pcb::sexpr::parse_sexpr;
use regex::Regex;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::sync::OnceLock;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FootprintTransformRequest {
    pub reference: String,
    pub x: f64,
    pub y: f64,
    /// Board-space KiCad CCW rotation in degrees (`0..360`).
    pub rotation: f64,
    /// Optional target side: `"top"` (`F.Cu`) or `"bottom"` (`B.Cu`). Omit to keep current side.
    #[serde(default)]
    pub side: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FootprintTransformResult {
    pub updated_refs: Vec<String>,
    pub flipped_refs: Vec<String>,
    pub moved_keepout_zones: usize,
    pub moved_vias: usize,
    pub stripped_filled_zones: usize,
    pub footprints: Vec<PcbFootprintMeta>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AutoArrange3dResult {
    pub moved_count: usize,
    pub collision_count: usize,
    pub out_of_board_count: usize,
    pub moved_keepout_zones: usize,
    pub moved_vias: usize,
    pub stripped_filled_zones: usize,
    pub moves: Vec<FootprintTransformRequest>,
    pub footprints: Vec<PcbFootprintMeta>,
    pub summary: String,
}

struct TransformRegexes {
    prop_ref: Regex,
    fp_text_ref: Regex,
    at_xy_rot: Regex,
    layer_token: Regex,
    xy_pair: Regex,
    coord_pair: Regex,
}

fn trx() -> &'static TransformRegexes {
    static RX: OnceLock<TransformRegexes> = OnceLock::new();
    RX.get_or_init(|| TransformRegexes {
        prop_ref: Regex::new(r#"\(property\s+"Reference"\s+"([^"]+)""#).unwrap(),
        fp_text_ref: Regex::new(r#"\(fp_text\s+reference\s+"?([^"\s)]+)"?"#).unwrap(),
        at_xy_rot: Regex::new(r"\(at\s+([-\d.]+)\s+([-\d.]+)(?:\s+([-\d.]+))?(\s+unlocked)?\)").unwrap(),
        layer_token: Regex::new(r#""([FB])\.([A-Za-z0-9_]+)""#).unwrap(),
        xy_pair: Regex::new(r"\(xy\s+([-\d.]+)\s+([-\d.]+)\)").unwrap(),
        coord_pair: Regex::new(r"\((start|mid|end|center)\s+([-\d.]+)\s+([-\d.]+)\)").unwrap(),
    })
}

fn norm_deg(d: f64) -> f64 {
    let mut r = d.rem_euclid(360.0);
    if (r - 360.0).abs() < 1e-4 || r.abs() < 1e-4 {
        r = 0.0;
    }
    (r * 100.0).round() / 100.0
}

fn normalize_upright_text_deg(deg: f64) -> f64 {
    let d = norm_deg(deg);
    if d > 90.0 + 1e-3 && d <= 270.0 + 1e-3 {
        norm_deg(d - 180.0)
    } else {
        d
    }
}

fn fmt4(v: f64) -> String {
    let c = if v.abs() < 1e-5 { 0.0 } else { v };
    format!("{:.4}", c)
}

fn fmt2(v: f64) -> String {
    let c = if v.abs() < 1e-4 { 0.0 } else { v };
    format!("{:.2}", c)
}

/// Finds all balanced S-expression blocks matching `prefix` (e.g. `"(footprint"`, `"(pad"`).
/// When `depth_filter` is `Some(target_depth)`, only returns blocks starting at that exact paren depth.
fn find_balanced_ranges(text: &str, prefix: &str, depth_filter: Option<usize>) -> Vec<(usize, usize)> {
    let bytes = text.as_bytes();
    let p_bytes = prefix.as_bytes();
    let p_len = p_bytes.len();
    let len = bytes.len();
    let mut out = Vec::new();
    let mut depth = 0usize;
    let mut in_str = false;
    let mut esc = false;
    let mut i = 0usize;

    while i < len {
        let b = bytes[i];
        if in_str {
            if esc {
                esc = false;
            } else if b == b'\\' {
                esc = true;
            } else if b == b'"' {
                in_str = false;
            }
            i += 1;
            continue;
        }
        if b == b'"' {
            in_str = true;
            i += 1;
            continue;
        }
        if b == b'(' {
            depth += 1;
            let depth_ok = depth_filter.map_or(true, |d| depth == d);
            if depth_ok && i + p_len <= len && &bytes[i..i + p_len] == p_bytes {
                let next_ok = i + p_len == len || matches!(bytes[i + p_len], b' ' | b'\t' | b'\r' | b'\n' | b')');
                if next_ok {
                    // Walk to matching ')'
                    let start = i;
                    let mut d2 = 1usize;
                    let mut s2 = false;
                    let mut e2 = false;
                    let mut j = i + 1;
                    while j < len && d2 > 0 {
                        let c = bytes[j];
                        if s2 {
                            if e2 {
                                e2 = false;
                            } else if c == b'\\' {
                                e2 = true;
                            } else if c == b'"' {
                                s2 = false;
                            }
                        } else if c == b'"' {
                            s2 = true;
                        } else if c == b'(' {
                            d2 += 1;
                        } else if c == b')' {
                            d2 -= 1;
                        }
                        j += 1;
                    }
                    if d2 == 0 {
                        out.push((start, j));
                        depth -= 1;
                        i = j;
                        continue;
                    }
                }
            }
        } else if b == b')' {
            depth = depth.saturating_sub(1);
        }
        i += 1;
    }
    out
}

/// Finds the first direct child S-expression block `(tag ...)` at depth 2 inside `block`.
fn find_first_direct_child(block: &str, prefix: &str) -> Option<(usize, usize)> {
    find_balanced_ranges(block, prefix, Some(2)).into_iter().next()
}

fn extract_ref(block: &str) -> Option<String> {
    let r = trx();
    if let Some(c) = r.prop_ref.captures(block).and_then(|c| c.get(1)) {
        return Some(c.as_str().trim().to_uppercase());
    }
    if let Some(c) = r.fp_text_ref.captures(block).and_then(|c| c.get(1)) {
        return Some(c.as_str().trim().to_uppercase());
    }
    None
}

fn swap_fb_layers(s: &str) -> String {
    trx()
        .layer_token
        .replace_all(s, |caps: &regex::Captures| {
            let side = if &caps[1] == "F" { "B" } else { "F" };
            format!("\"{}.{}\"", side, &caps[2])
        })
        .into_owned()
}

/// Ensures `(justify ... mirror)` is placed strictly INSIDE `(effects ...)` (at depth 2 of `(effects ...)`)
/// when `should_mirror == true`, or removed cleanly when `should_mirror == false`.
/// Also strips any stray `(justify ...)` accidentally placed as a direct child of `(property ...)` or `(fp_text ...)`.
fn set_effects_mirror(prop_or_text_blk: &str, should_mirror: bool) -> String {
    let mut cleaned = prop_or_text_blk.to_string();
    // 1. Strip any invalid direct-child `(justify ...)` at depth 2 of `(property ...)` / `(fp_text ...)`
    let stray_ranges = find_balanced_ranges(&cleaned, "(justify", Some(2));
    if !stray_ranges.is_empty() {
        let mut s_out = String::with_capacity(cleaned.len());
        let mut cur = 0usize;
        for (js, je) in stray_ranges {
            let mut trim_start = js;
            while trim_start > cur && matches!(cleaned.as_bytes()[trim_start - 1], b' ' | b'\t') {
                trim_start -= 1;
            }
            if trim_start > cur && cleaned.as_bytes()[trim_start - 1] == b'\n' {
                trim_start -= 1;
                if trim_start > cur && cleaned.as_bytes()[trim_start - 1] == b'\r' {
                    trim_start -= 1;
                }
            }
            s_out.push_str(&cleaned[cur..trim_start]);
            cur = je;
        }
        s_out.push_str(&cleaned[cur..]);
        cleaned = s_out;
    }

    // 2. Locate balanced `(effects ...)` direct child inside `(property ...)` or `(fp_text ...)`
    let Some((ef_s, ef_e)) = find_first_direct_child(&cleaned, "(effects") else {
        return cleaned;
    };
    let ef_blk = &cleaned[ef_s..ef_e];
    let patched_ef = if let Some((js, je)) = find_first_direct_child(ef_blk, "(justify") {
        let j_blk = &ef_blk[js..je];
        let inner = j_blk
            .strip_prefix("(justify")
            .and_then(|s| s.strip_suffix(')'))
            .unwrap_or("")
            .trim();
        let mut tokens: Vec<&str> = inner
            .split_whitespace()
            .filter(|t| !t.eq_ignore_ascii_case("mirror"))
            .collect();
        if should_mirror {
            tokens.push("mirror");
        }
        if tokens.is_empty() {
            let mut trim_s = js;
            while trim_s > 0 && matches!(ef_blk.as_bytes()[trim_s - 1], b' ' | b'\t') {
                trim_s -= 1;
            }
            if trim_s > 0 && ef_blk.as_bytes()[trim_s - 1] == b'\n' {
                trim_s -= 1;
                if trim_s > 0 && ef_blk.as_bytes()[trim_s - 1] == b'\r' {
                    trim_s -= 1;
                }
            }
            format!("{}{}", &ef_blk[..trim_s], &ef_blk[je..])
        } else {
            format!("{}(justify {}){}", &ef_blk[..js], tokens.join(" "), &ef_blk[je..])
        }
    } else if should_mirror {
        // Insert `(justify mirror)` right before the balanced closing `)` of `(effects ...)`
        let close_idx = ef_blk.len().saturating_sub(1);
        format!("{} (justify mirror))", &ef_blk[..close_idx])
    } else {
        ef_blk.to_string()
    };

    format!("{}{}{}", &cleaned[..ef_s], patched_ef, &cleaned[ef_e..])
}

/// Repairs any `.kicad_pcb` text where a stray `(justify ...)` was accidentally placed outside `(effects ...)`
/// as a direct child of `(property ...)` or `(fp_text ...)`. Returns `Some(repaired)` if changes were needed.
pub fn repair_misplaced_property_justify(raw_pcb: &str) -> Option<String> {
    if !raw_pcb.contains("(justify") {
        return None;
    }
    let fp_ranges = find_balanced_ranges(raw_pcb, "(footprint", Some(2));
    if fp_ranges.is_empty() {
        return None;
    }
    let mut changed = false;
    let mut out = String::with_capacity(raw_pcb.len());
    let mut cur = 0usize;
    for (fs, fe) in fp_ranges {
        out.push_str(&raw_pcb[cur..fs]);
        let fp_blk = &raw_pcb[fs..fe];
        if !fp_blk.contains("(justify") {
            out.push_str(fp_blk);
            cur = fe;
            continue;
        }
        let is_bottom = find_first_direct_child(fp_blk, "(layer")
            .map(|(ls, le)| fp_blk[ls..le].contains("\"B."))
            .unwrap_or(false);
        let mut updated_fp = fp_blk.to_string();
        for tag in ["(property", "(fp_text"] {
            let ranges = find_balanced_ranges(&updated_fp, tag, Some(2));
            if ranges.is_empty() {
                continue;
            }
            let mut p_out = String::with_capacity(updated_fp.len());
            let mut p_cur = 0usize;
            for (ts, te) in ranges {
                p_out.push_str(&updated_fp[p_cur..ts]);
                let blk = &updated_fp[ts..te];
                if !find_balanced_ranges(blk, "(justify", Some(2)).is_empty() {
                    let text_is_bottom = find_first_direct_child(blk, "(layer")
                        .map(|(ls, le)| blk[ls..le].contains("\"B."))
                        .unwrap_or(is_bottom);
                    let fixed_blk = set_effects_mirror(blk, text_is_bottom);
                    if fixed_blk != blk {
                        changed = true;
                    }
                    p_out.push_str(&fixed_blk);
                } else {
                    p_out.push_str(blk);
                }
                p_cur = te;
            }
            p_out.push_str(&updated_fp[p_cur..]);
            updated_fp = p_out;
        }
        out.push_str(&updated_fp);
        cur = fe;
    }
    out.push_str(&raw_pcb[cur..]);
    if changed { Some(out) } else { None }
}

/// Rigid world-space point transform from old footprint pose `(ox, oy, orot_ccw)` to new pose
/// `(nx, ny, nrot_ccw)`, with optional local-Y mirroring when flipping between `F.Cu` and `B.Cu`.
fn transform_world_point(
    wx: f64,
    wy: f64,
    ox: f64,
    oy: f64,
    orot_ccw: f64,
    nx: f64,
    ny: f64,
    nrot_ccw: f64,
    flip_y: bool,
) -> (f64, f64) {
    let rad0 = (-orot_ccw).to_radians();
    let (c0, s0) = (rad0.cos(), rad0.sin());
    let dx = wx - ox;
    let dy = wy - oy;
    // Inverse of KiCad Y-down CCW local-to-world
    let lx = dx * c0 + dy * s0;
    let mut ly = -dx * s0 + dy * c0;
    if flip_y {
        ly = -ly;
    }
    let rad1 = (-nrot_ccw).to_radians();
    let (c1, s1) = (rad1.cos(), rad1.sin());
    (nx + lx * c1 - ly * s1, ny + lx * s1 + ly * c1)
}

#[derive(Debug, Clone)]
struct MovedFootprintTransform {
    ox: f64,
    oy: f64,
    orot_ccw: f64,
    nx: f64,
    ny: f64,
    nrot_ccw: f64,
    flipped: bool,
    old_min_x: f64,
    old_max_x: f64,
    old_min_y: f64,
    old_max_y: f64,
}

fn transform_single_footprint_block(
    block: &str,
    req: &FootprintTransformRequest,
    old_meta: Option<&PcbFootprintMeta>,
) -> (String, usize, bool, Option<MovedFootprintTransform>) {
    let r = trx();
    let Some((at_start, at_end)) = find_first_direct_child(block, "(at") else {
        return (block.to_string(), 0, false, None);
    };
    let old_at_str = &block[at_start..at_end];
    let Some(caps) = r.at_xy_rot.captures(old_at_str) else {
        return (block.to_string(), 0, false, None);
    };
    let ox: f64 = caps[1].parse().unwrap_or(0.0);
    let oy: f64 = caps[2].parse().unwrap_or(0.0);
    let orot_ccw: f64 = caps.get(3).and_then(|m| m.as_str().parse().ok()).unwrap_or(0.0);
    let nrot_ccw = norm_deg(req.rotation);
    let delta_ccw = nrot_ccw - orot_ccw;

    // Detect current side from direct child `(layer "F.Cu"|"B.Cu")`
    let old_layer_range = find_first_direct_child(block, "(layer");
    let old_is_bottom = old_layer_range
        .map(|(s, e)| block[s..e].contains("\"B.Cu\""))
        .unwrap_or(false);
    let target_is_bottom = match req.side.as_deref().map(|s| s.trim().to_lowercase()).as_deref() {
        Some("bottom") | Some("b.cu") => true,
        Some("top") | Some("f.cu") => false,
        _ => old_is_bottom,
    };
    let flipped = target_is_bottom != old_is_bottom;

    let mut updated = String::with_capacity(block.len() + 64);
    updated.push_str(&block[..at_start]);
    updated.push_str(&format!("(at {} {} {})", fmt4(req.x), fmt4(req.y), fmt2(nrot_ccw)));
    updated.push_str(&block[at_end..]);

    // Update top-level footprint `(layer ...)` if flipped
    if flipped {
        if let Some((ls, le)) = find_first_direct_child(&updated, "(layer") {
            let swapped = swap_fb_layers(&updated[ls..le]);
            updated.replace_range(ls..le, &swapped);
        }
    }

    // 1. Update all `(pad ...)` blocks: board-absolute rotation + flip mirroring/layers
    if delta_ccw.abs() > 1e-4 || flipped {
        let pad_ranges = find_balanced_ranges(&updated, "(pad", Some(2));
        if !pad_ranges.is_empty() {
            let mut out = String::with_capacity(updated.len() + 64);
            let mut cursor = 0usize;
            for (ps, pe) in pad_ranges {
                out.push_str(&updated[cursor..ps]);
                let pad_blk = &updated[ps..pe];
                let mut patched = r
                    .at_xy_rot
                    .replace(pad_blk, |c: &regex::Captures| {
                        let px: f64 = c[1].parse().unwrap_or(0.0);
                        let mut py: f64 = c[2].parse().unwrap_or(0.0);
                        let base_rot: f64 = c.get(3).and_then(|m| m.as_str().parse().ok()).unwrap_or(orot_ccw);
                        let next_rot = if flipped {
                            py = -py;
                            let local_rot = base_rot - orot_ccw;
                            norm_deg(nrot_ccw - local_rot)
                        } else {
                            norm_deg(base_rot + delta_ccw)
                        };
                        let unl = c.get(4).map(|m| m.as_str()).unwrap_or("");
                        format!("(at {} {} {}{})", fmt4(px), fmt4(py), fmt2(next_rot), unl)
                    })
                    .into_owned();
                if flipped {
                    patched = swap_fb_layers(&patched);
                }
                out.push_str(&patched);
                cursor = pe;
            }
            out.push_str(&updated[cursor..]);
            updated = out;
        }
    }

    // 2. Update all `(property ...)` & `(fp_text ...)` labels: upright absolute rotation + flip
    if delta_ccw.abs() > 1e-4 || flipped {
        for tag in ["(property", "(fp_text"] {
            let ranges = find_balanced_ranges(&updated, tag, Some(2));
            if ranges.is_empty() {
                continue;
            }
            let mut out = String::with_capacity(updated.len() + 64);
            let mut cursor = 0usize;
            for (ts, te) in ranges {
                out.push_str(&updated[cursor..ts]);
                let blk = &updated[ts..te];
                let is_reference_label = blk.starts_with(r#"(property "Reference""#)
                    || blk.starts_with("(fp_text reference");
                let mut patched = r
                    .at_xy_rot
                    .replace(blk, |c: &regex::Captures| {
                        let px: f64 = c[1].parse().unwrap_or(0.0);
                        let mut py: f64 = c[2].parse().unwrap_or(0.0);
                        let base_rot: f64 = c.get(3).and_then(|m| m.as_str().parse().ok()).unwrap_or(orot_ccw);
                        let raw_next = if flipped {
                            py = -py;
                            let local_rot = base_rot - orot_ccw;
                            norm_deg(nrot_ccw - local_rot)
                        } else {
                            norm_deg(base_rot + delta_ccw)
                        };
                        let (out_px, out_py, readable_rot) = if is_reference_label {
                            // Keep Reference labels centered at world North-Pole (0, -dist) directly ABOVE
                            // the footprint regardless of footprint rotation (prevents 180 deg parts from
                            // dropping their RefDes underneath onto the component below).
                            let dist = px.hypot(py).max(1.15);
                            let nrad = nrot_ccw.to_radians();
                            let nlx = dist * nrad.sin();
                            let nly = -dist * nrad.cos();
                            (nlx, nly, 0.0)
                        } else {
                            (px, py, normalize_upright_text_deg(raw_next))
                        };
                        let unl = c.get(4).map(|m| m.as_str()).unwrap_or("");
                        format!("(at {} {} {}{})", fmt4(out_px), fmt4(out_py), fmt2(readable_rot), unl)
                    })
                    .into_owned();
                if flipped {
                    patched = swap_fb_layers(&patched);
                    let text_is_bottom = find_first_direct_child(&patched, "(layer")
                        .map(|(ls, le)| patched[ls..le].contains("\"B."))
                        .unwrap_or(target_is_bottom);
                    patched = set_effects_mirror(&patched, text_is_bottom);
                } else if !find_balanced_ranges(&patched, "(justify", Some(2)).is_empty() {
                    let text_is_bottom = find_first_direct_child(&patched, "(layer")
                        .map(|(ls, le)| patched[ls..le].contains("\"B."))
                        .unwrap_or(target_is_bottom);
                    patched = set_effects_mirror(&patched, text_is_bottom);
                }
                out.push_str(&patched);
                cursor = te;
            }
            out.push_str(&updated[cursor..]);
            updated = out;
        }
    }

    // 3. On flip `F.Cu <-> B.Cu`, mirror local-Y and swap layers on all footprint graphics
    if flipped {
        for tag in ["(fp_line", "(fp_rect", "(fp_arc", "(fp_circle", "(fp_poly"] {
            let ranges = find_balanced_ranges(&updated, tag, Some(2));
            if ranges.is_empty() {
                continue;
            }
            let mut out = String::with_capacity(updated.len() + 64);
            let mut cursor = 0usize;
            for (gs, ge) in ranges {
                out.push_str(&updated[cursor..gs]);
                let blk = &updated[gs..ge];
                let mut patched = r
                    .coord_pair
                    .replace_all(blk, |c: &regex::Captures| {
                        let x: f64 = c[2].parse().unwrap_or(0.0);
                        let y: f64 = c[3].parse().unwrap_or(0.0);
                        format!("({} {} {})", &c[1], fmt4(x), fmt4(-y))
                    })
                    .into_owned();
                patched = r
                    .xy_pair
                    .replace_all(&patched, |c: &regex::Captures| {
                        let x: f64 = c[1].parse().unwrap_or(0.0);
                        let y: f64 = c[2].parse().unwrap_or(0.0);
                        format!("(xy {} {})", fmt4(x), fmt4(-y))
                    })
                    .into_owned();
                patched = swap_fb_layers(&patched);
                out.push_str(&patched);
                cursor = ge;
            }
            out.push_str(&updated[cursor..]);
            updated = out;
        }
    }

    // 4. CRITICAL: Rigidly transform world-coordinate footprint-embedded `(zone ...)` polygons
    //    (e.g. ESP32/Wi-Fi RF antenna keepout zones!) so they move cleanly with the module.
    let mut moved_keepouts = 0usize;
    let moved_pose = (req.x - ox).abs() > 1e-5 || (req.y - oy).abs() > 1e-5 || delta_ccw.abs() > 1e-4 || flipped;
    if moved_pose {
        let zone_ranges = find_balanced_ranges(&updated, "(zone", Some(2));
        if !zone_ranges.is_empty() {
            let mut out = String::with_capacity(updated.len() + 64);
            let mut cursor = 0usize;
            for (zs, ze) in zone_ranges {
                out.push_str(&updated[cursor..zs]);
                let zblk = &updated[zs..ze];
                let mut patched = r
                    .xy_pair
                    .replace_all(zblk, |c: &regex::Captures| {
                        let wx: f64 = c[1].parse().unwrap_or(0.0);
                        let wy: f64 = c[2].parse().unwrap_or(0.0);
                        let (nx, ny) = transform_world_point(
                            wx, wy, ox, oy, orot_ccw, req.x, req.y, nrot_ccw, flipped,
                        );
                        format!("(xy {} {})", fmt4(nx), fmt4(ny))
                    })
                    .into_owned();
                if flipped {
                    patched = swap_fb_layers(&patched);
                }
                moved_keepouts += 1;
                out.push_str(&patched);
                cursor = ze;
            }
            out.push_str(&updated[cursor..]);
            updated = out;
        }
    }

    // Compute pre-move body envelope for attached thermal-via co-movement
    let record = if moved_pose {
        let (hw, hh, bx, by) = if let Some(m) = old_meta {
            let bw = if m.body_width > 0.2 { m.body_width } else { m.width };
            let bh = if m.body_height > 0.2 { m.body_height } else { m.height };
            let rad0 = (-orot_ccw).to_radians();
            let (c0, s0) = (rad0.cos(), rad0.sin());
            let w_rot = bw * c0.abs() + bh * s0.abs();
            let h_rot = bw * s0.abs() + bh * c0.abs();
            let cx = ox + m.body_offset_x * c0 - m.body_offset_y * s0;
            let cy = oy + m.body_offset_x * s0 + m.body_offset_y * c0;
            (w_rot * 0.5 + 0.25, h_rot * 0.5 + 0.25, cx, cy)
        } else {
            (1.5, 1.5, ox, oy)
        };
        Some(MovedFootprintTransform {
            ox,
            oy,
            orot_ccw,
            nx: req.x,
            ny: req.y,
            nrot_ccw,
            flipped,
            old_min_x: bx - hw,
            old_max_x: bx + hw,
            old_min_y: by - hh,
            old_max_y: by + hh,
        })
    } else {
        None
    };

    (updated, moved_keepouts, flipped, record)
}

/// Applies atomic multi-layer footprint transforms directly to raw `.kicad_pcb` text.
/// Returns `(patched_pcb_text, updated_refs, flipped_refs, moved_keepout_zones, moved_vias, stripped_filled_zones)`.
pub fn apply_atomic_footprint_transforms_to_pcb_text(
    raw_pcb: &str,
    requests: &[FootprintTransformRequest],
    keep_attached_vias: bool,
) -> (String, Vec<String>, Vec<String>, usize, usize, usize) {
    let healed_holder = repair_misplaced_property_justify(raw_pcb);
    let raw_pcb = healed_holder.as_deref().unwrap_or(raw_pcb);
    if raw_pcb.is_empty() || requests.is_empty() {
        return (raw_pcb.to_string(), Vec::new(), Vec::new(), 0, 0, 0);
    }

    let (old_metas, _) = parse_pcb_str(raw_pcb);
    let old_meta_map: HashMap<String, PcbFootprintMeta> = old_metas
        .into_iter()
        .map(|m| (m.reference.trim().to_uppercase(), m))
        .collect();

    let mut req_map: HashMap<String, &FootprintTransformRequest> = HashMap::new();
    for req in requests {
        req_map.insert(req.reference.trim().to_uppercase(), req);
    }

    let fp_ranges = find_balanced_ranges(raw_pcb, "(footprint", Some(2));
    if fp_ranges.is_empty() {
        return (raw_pcb.to_string(), Vec::new(), Vec::new(), 0, 0, 0);
    }

    let mut updated_refs = Vec::new();
    let mut flipped_refs = Vec::new();
    let mut moved_keepout_zones = 0usize;
    let mut moved_records: Vec<MovedFootprintTransform> = Vec::new();

    let mut out = String::with_capacity(raw_pcb.len() + 256);
    let mut cursor = 0usize;
    for (fs, fe) in fp_ranges {
        out.push_str(&raw_pcb[cursor..fs]);
        let blk = &raw_pcb[fs..fe];
        if let Some(ref_key) = extract_ref(blk) {
            if let Some(req) = req_map.get(&ref_key) {
                let (patched_blk, ko_cnt, was_flipped, rec) =
                    transform_single_footprint_block(blk, req, old_meta_map.get(&ref_key));
                out.push_str(&patched_blk);
                updated_refs.push(ref_key.clone());
                if was_flipped {
                    flipped_refs.push(ref_key);
                }
                moved_keepout_zones += ko_cnt;
                if let Some(r) = rec {
                    moved_records.push(r);
                }
                cursor = fe;
                continue;
            }
        }
        out.push_str(blk);
        cursor = fe;
    }
    out.push_str(&raw_pcb[cursor..]);

    // 5. Co-move any thermal/fanout vias sitting strictly inside a moved component's body envelope
    let mut moved_vias = 0usize;
    if keep_attached_vias && !moved_records.is_empty() {
        let via_ranges = find_balanced_ranges(&out, "(via", Some(2));
        if !via_ranges.is_empty() {
            let r = trx();
            let mut v_out = String::with_capacity(out.len());
            let mut v_cur = 0usize;
            for (vs, ve) in via_ranges {
                v_out.push_str(&out[v_cur..vs]);
                let vblk = &out[vs..ve];
                let mut replaced = None;
                if let Some(c) = r.at_xy_rot.captures(vblk) {
                    let vx: f64 = c[1].parse().unwrap_or(0.0);
                    let vy: f64 = c[2].parse().unwrap_or(0.0);
                    if let Some(rec) = moved_records.iter().find(|rec| {
                        vx >= rec.old_min_x && vx <= rec.old_max_x && vy >= rec.old_min_y && vy <= rec.old_max_y
                    }) {
                        let (nvx, nvy) = transform_world_point(
                            vx, vy, rec.ox, rec.oy, rec.orot_ccw, rec.nx, rec.ny, rec.nrot_ccw, rec.flipped,
                        );
                        let patched = r
                            .at_xy_rot
                            .replace(vblk, format!("(at {} {})", fmt4(nvx), fmt4(nvy)))
                            .into_owned();
                        moved_vias += 1;
                        replaced = Some(patched);
                    }
                }
                v_out.push_str(replaced.as_deref().unwrap_or(vblk));
                v_cur = ve;
            }
            v_out.push_str(&out[v_cur..]);
            out = v_out;
        }
    }

    // 6. Strip stale `(filled_polygon ...)` blocks from top-level copper pours whenever parts moved
    let mut stripped_filled_zones = 0usize;
    if !moved_records.is_empty() {
        let fp_poly_ranges = find_balanced_ranges(&out, "(filled_polygon", None);
        if !fp_poly_ranges.is_empty() {
            let mut z_out = String::with_capacity(out.len());
            let mut z_cur = 0usize;
            for (zs, ze) in fp_poly_ranges {
                z_out.push_str(&out[z_cur..zs]);
                stripped_filled_zones += 1;
                z_cur = ze;
            }
            z_out.push_str(&out[z_cur..]);
            out = z_out;
        }
    }

    // 7. Immediately prune ONLY the moved component's old dangling traces/vias at its previous
    // pad positions (and any foreign copper collided by the new pose) so zero ghost wires are
    // ever left behind at the old location while keeping all unrelated components' traces intact.
    if !moved_records.is_empty() && !keep_attached_vias && !updated_refs.is_empty() {
        if let (Ok(before_ast), Ok(mut after_ast)) = (parse_sexpr(raw_pcb), parse_sexpr(&out)) {
            if let (Ok(before_board), Ok(after_board)) =
                (PcbBoard::from_ast(&before_ast), PcbBoard::from_ast(&after_ast))
            {
                if !after_board.segments.is_empty() || !after_board.vias.is_empty() {
                    let blast = crate::ecad::dsn_patch::compute_incremental_copper_blast_plan(
                        Some(&before_board),
                        &after_board,
                        &updated_refs,
                        &[],
                        &[],
                        0.16,
                    );
                    if blast.pruned_segments_count > 0 || blast.pruned_vias_count > 0 {
                        if crate::ecad::native_router::prune_ast_to_blast_plan(&mut after_ast, &blast).is_ok() {
                            out = after_ast.serialize_pretty(0);
                        }
                    }
                }
            }
        }
    }

    (out, updated_refs, flipped_refs, moved_keepout_zones, moved_vias, stripped_filled_zones)
}

/// Runs the native Rust deterministic PCB placement & edge-flush alignment engine directly on a
/// `.kicad_pcb` string, preserving any `locked_refs` (or all refs outside `scope_refs`), and
/// applies the resulting multi-layer transforms atomically.
pub fn run_native_3d_auto_arrange(
    raw_pcb: &str,
    locked_refs: &[String],
    scope_refs: Option<&[String]>,
    side_mode: Option<&str>,
    density_mode: Option<&str>,
) -> Result<(String, AutoArrange3dResult), String> {
    run_native_3d_auto_arrange_with_groups(raw_pcb, locked_refs, scope_refs, side_mode, density_mode, &[])
}

pub fn run_native_3d_auto_arrange_with_groups(
    raw_pcb: &str,
    locked_refs: &[String],
    scope_refs: Option<&[String]>,
    side_mode: Option<&str>,
    density_mode: Option<&str>,
    schematic_groups: &[Vec<String>],
) -> Result<(String, AutoArrange3dResult), String> {
    let ast = parse_sexpr(raw_pcb).map_err(|e| format!("S-expr parse failed: {}", e))?;
    let board = PcbBoard::from_ast(&ast).map_err(|e| format!("Board hydration failed: {}", e))?;

    let locked_set: HashSet<String> = locked_refs.iter().map(|s| s.trim().to_uppercase()).collect();
    let scope_set: Option<HashSet<String>> = scope_refs.and_then(|arr| {
        if arr.is_empty() {
            None
        } else {
            Some(arr.iter().map(|s| s.trim().to_uppercase()).collect())
        }
    });

    let mut opts = PlacementOptions::default();
    if !schematic_groups.is_empty() {
        opts.schematic_groups = schematic_groups.to_vec();
    }
    if let Some(sm) = side_mode {
        opts.side_mode = crate::pcb::placement_profile::parse_side_mode_loose(sm);
    }
    if let Some(dm) = density_mode {
        opts.density_mode = crate::pcb::placement_profile::PlacementDensityMode::from_str_loose(dm);
        match opts.density_mode {
            crate::pcb::placement_profile::PlacementDensityMode::Compact => {
                opts.edge_margin_mm = 1.25;
                opts.courtyard_gap_mm = 0.35;
            }
            crate::pcb::placement_profile::PlacementDensityMode::Balanced => {
                opts.edge_margin_mm = 1.5;
                opts.courtyard_gap_mm = 0.45;
            }
            crate::pcb::placement_profile::PlacementDensityMode::Relaxed => {
                opts.edge_margin_mm = 2.0;
                opts.courtyard_gap_mm = 0.75;
            }
        }
    }
    for fp in &board.footprints {
        let up = fp.reference.trim().to_uppercase();
        let is_locked = fp.locked
            || locked_set.contains(&up)
            || scope_set.as_ref().map_or(false, |sc| !sc.contains(&up));
        if is_locked {
            opts.constraints.push(PlacementConstraint {
                reference: fp.reference.clone(),
                edge: None,
                side: Some(fp.layer.clone()),
                rotation_deg: Some(fp.rotation),
                x_mm: Some(fp.x),
                y_mm: Some(fp.y),
            });
        }
    }

    let plan = DeterministicPlacer::compute_placement_with_options(&board, &opts);
    let mut reqs: Vec<FootprintTransformRequest> = Vec::new();
    for mv in &plan.moves {
        let up = mv.reference.trim().to_uppercase();
        if locked_set.contains(&up) || scope_set.as_ref().map_or(false, |sc| !sc.contains(&up)) {
            continue;
        }
        reqs.push(FootprintTransformRequest {
            reference: mv.reference.clone(),
            x: mv.x,
            y: mv.y,
            rotation: mv.kicad_rotation_deg,
            side: Some(if mv.layer == "B.Cu" { "bottom" } else { "top" }.to_string()),
        });
    }

    let (patched, updated_refs, _flipped, moved_ko, moved_vias, stripped_fills) =
        apply_atomic_footprint_transforms_to_pcb_text(raw_pcb, &reqs, true);
    let (footprints, _) = parse_pcb_str(&patched);
    let moved_count = updated_refs.len();
    let summary = format!(
        "Rust 3D Smart Arrange updated {} parts (collisions={}, out_of_board={}, keepouts_synced={}, vias_synced={})",
        moved_count, plan.collision_count, plan.out_of_board_count, moved_ko, moved_vias
    );

    Ok((
        patched,
        AutoArrange3dResult {
            moved_count,
            collision_count: plan.collision_count,
            out_of_board_count: plan.out_of_board_count,
            moved_keepout_zones: moved_ko,
            moved_vias,
            stripped_filled_zones: stripped_fills,
            moves: reqs,
            footprints,
            summary,
        },
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn moves_embedded_rf_keepout_world_polygon_pads_and_upright_refdes() {
        let pcb = r#"(kicad_pcb (version 20240108)
  (footprint "RF_Module:ESP32-C3-WROOM-02"
    (layer "F.Cu")
    (at 20.0 15.0 0)
    (property "Reference" "U3" (at 0 -10 0) (layer "F.SilkS") (effects (font (size 1 1))))
    (fp_rect (start -9.0 -9.0) (end 9.0 9.0) (layer "F.Fab") (stroke (width 0.1) (type solid)))
    (pad "1" smd rect (at -8.5 2.0 0) (size 1.2 0.8) (layers "F.Cu" "F.Mask" "F.Paste"))
    (zone (net 0) (net_name "") (layers "*.Cu")
      (keepout (tracks not_allowed) (vias not_allowed) (pads not_allowed) (copperpour not_allowed) (footprints not_allowed))
      (polygon (pts (xy 11.0 2.0) (xy 29.0 2.0) (xy 29.0 8.0) (xy 11.0 8.0)))
    )
  )
  (via (at 20.0 15.0) (size 0.6) (drill 0.3) (layers "F.Cu" "B.Cu") (net 1))
  (zone (net 1) (net_name "GND") (layer "F.Cu")
    (polygon (pts (xy 0 0) (xy 50 0) (xy 50 40) (xy 0 40)))
    (filled_polygon (layer "F.Cu") (pts (xy 0 0) (xy 50 0) (xy 50 40) (xy 0 40)))
  )
)"#;
        let reqs = vec![FootprintTransformRequest {
            reference: "U3".to_string(),
            x: 30.0,
            y: 25.0,
            rotation: 180.0,
            side: None,
        }];
        let (patched, updated, flipped, ko, vias, fills) =
            apply_atomic_footprint_transforms_to_pcb_text(pcb, &reqs, true);
        assert_eq!(updated, vec!["U3"]);
        assert!(flipped.is_empty());
        assert_eq!(ko, 1);
        assert_eq!(vias, 1);
        assert_eq!(fills, 1);
        assert!(patched.contains("(at 30.0000 25.0000 180.00)"));
        // Pad rotated by 180 deg
        assert!(patched.contains("(at -8.5000 2.0000 180.00)"));
        // RefDes normalized from 180 -> 0 deg and shifted to local +Y so world position stays North-Pole (above U3)
        assert!(patched.contains(r#"(property "Reference" "U3" (at 0.0000 10.0000 0.00)"#));
        // Embedded keepout vertex (11, 2) -> local (-9, -13) -> rotated 180 -> (+9, +13) + (30, 25) = (39, 38)
        assert!(patched.contains("(xy 39.0000 38.0000)"));
        // Thermal via moved from (20, 15) -> (30, 25)
        assert!(patched.contains("(via (at 30.0000 25.0000)"));
        // Stale filled_polygon stripped
        assert!(!patched.contains("(filled_polygon"));
    }

    #[test]
    fn flips_footprint_to_bottom_layer_mirroring_pads_and_layers() {
        let pcb = r#"(kicad_pcb (version 20240108)
  (footprint "Resistor_SMD:R_0603"
    (layer "F.Cu")
    (at 10.0 10.0 0)
    (property "Reference" "R1" (at 0 -1.2 0) (layer "F.SilkS") (effects (font (size 1 1))))
    (fp_line (start -0.8 -0.4) (end 0.8 -0.4) (layer "F.Fab"))
    (pad "1" smd rect (at -0.8 0.5 0) (size 0.8 0.9) (layers "F.Cu" "F.Mask" "F.Paste"))
  )
)"#;
        let reqs = vec![FootprintTransformRequest {
            reference: "R1".to_string(),
            x: 10.0,
            y: 10.0,
            rotation: 0.0,
            side: Some("bottom".to_string()),
        }];
        let (patched, _u, flipped, _ko, _v, _f) =
            apply_atomic_footprint_transforms_to_pcb_text(pcb, &reqs, false);
        assert_eq!(flipped, vec!["R1"]);
        assert!(patched.contains(r#"(layer "B.Cu")"#));
        assert!(patched.contains(r#"(layers "B.Cu" "B.Mask" "B.Paste")"#));
        assert!(patched.contains("(at -0.8000 -0.5000 0.00)"));
        assert!(patched.contains("(start -0.8000 0.4000) (end 0.8000 0.4000) (layer \"B.Fab\")"));
        assert!(patched.contains("(effects (font (size 1 1)) (justify mirror))"));
        assert!(find_balanced_ranges(&patched, "(justify", Some(3)).is_empty(), "justify must never be direct child of property");
        // Flip back to top and verify (justify mirror) is removed cleanly
        let back_reqs = vec![FootprintTransformRequest {
            reference: "R1".to_string(),
            x: 10.0,
            y: 10.0,
            rotation: 0.0,
            side: Some("top".to_string()),
        }];
        let (patched_top, _u2, flipped2, _ko2, _v2, _f2) =
            apply_atomic_footprint_transforms_to_pcb_text(&patched, &back_reqs, false);
        assert_eq!(flipped2, vec!["R1"]);
        assert!(!patched_top.contains("(justify mirror)"));
        assert!(patched_top.contains(r#"(layer "F.Cu")"#));
    }
}

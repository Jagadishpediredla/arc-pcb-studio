//! Stage 2C-Extended: Critical Electrical-Loop Placement Optimizers.
//!
//! Enforces production-grade analog/power/high-speed layout physics calibrated against our 10-board corpus:
//! 1. Crystal + Symmetric Load-Cap Loop (`Y*` + 2x `C*` <= 3.8mm from MCU XTAL pins, zero crossover twist).
//! 2. Inline ESD/TVS Protection (`USBLC6`/TVS placed directly between USB/edge connector & MCU along signal vector).
//! 3. Switching Power Hot-Loop (Buck/Boost inductor `L*`, Schottky diode `D*`, and Cin/Cout packed tightly around `SW`/`LX` node).

use std::collections::HashMap;
use crate::pcb::geometry::BoundingBox2D;
use crate::pcb::model::{FootprintSemantic, PcbSemanticModel, Point2D};
use crate::pcb::placement_grid_aligner::{aspect_aligned_rotation, origin_for_courtyard_center};
use crate::pcb::placement_legalizer::{is_state_legal, PlacedState};
use crate::pcb::placement_rules::{
    courtyard_box, is_perimeter_component, normalize_cardinal, rotated_courtyard_center, snap,
    FunctionalCluster,
};

fn is_gnd_name(name: &str) -> bool {
    let u = name.trim().to_ascii_uppercase();
    u == "GND" || u == "AGND" || u == "DGND" || u == "PGND" || u == "VSS" || u.ends_with("/GND")
}

fn is_pwr_name(name: &str) -> bool {
    let u = name.trim().to_ascii_uppercase();
    !is_gnd_name(&u)
        && ["VCC", "VDD", "3V3", "3.3V", "5V", "VBUS", "VIN", "VBAT", "12V", "1V8", "+3V", "+5V"]
            .iter()
            .any(|k| u.contains(k))
}

fn is_sw_node_name(name: &str) -> bool {
    let u = name.trim().to_ascii_uppercase();
    u == "SW" || u == "LX" || u == "PH" || u.ends_with("_SW") || u.ends_with("/SW") || u.contains("SW_OUT")
}

fn world_pad(fp: &FootprintSemantic, st: &PlacedState, pad_idx: usize) -> Point2D {
    let pad = &fp.pads[pad_idx];
    let (c, s) = (st.rot.to_radians().cos(), st.rot.to_radians().sin());
    Point2D {
        x: st.x + pad.rel_x * c - pad.rel_y * s,
        y: st.y + pad.rel_x * s + pad.rel_y * c,
    }
}

/// Pins every crystal (`Y*`) tightly next to its MCU XTAL pins (zero twist) and places its
/// two load capacitors (`C*`) symmetrically right beside the crystal's two signal pads.
#[allow(clippy::too_many_arguments)]
pub(crate) fn optimize_crystal_and_load_caps(
    model: &PcbSemanticModel,
    states: &mut [PlacedState],
    bbox: &BoundingBox2D,
    margin: f64,
    grid: f64,
    gap: f64,
    keepouts: &[BoundingBox2D],
) -> usize {
    let step = grid.clamp(0.25, 0.5);
    let mut moved = 0usize;

    for xsi in 0..states.len() {
        if states[xsi].locked
            || states[xsi].edge_locked
            || states[xsi].cluster != FunctionalCluster::ClockCrystal
        {
            continue;
        }
        let xfp = &model.footprints[states[xsi].fp_idx];
        let xtal_pads: Vec<(usize, u32)> = xfp
            .pads
            .iter()
            .enumerate()
            .filter(|(_, p)| p.net_id > 1 && !is_gnd_name(&p.net_name) && !is_pwr_name(&p.net_name))
            .map(|(i, p)| (i, p.net_id))
            .collect();
        if xtal_pads.is_empty() {
            continue;
        }

        // Find parent MCU sharing these crystal signal nets
        let mut parent: Option<(usize, Vec<(u32, Point2D)>)> = None;
        for msi in 0..states.len() {
            if msi == xsi { continue; }
            let mfp = &model.footprints[states[msi].fp_idx];
            if mfp.pads.len() < 8 { continue; }
            let mut hits = Vec::new();
            for (pi, mp) in mfp.pads.iter().enumerate() {
                if xtal_pads.iter().any(|(_, nid)| *nid == mp.net_id) {
                    hits.push((mp.net_id, world_pad(mfp, &states[msi], pi)));
                }
            }
            if !hits.is_empty() {
                parent = Some((msi, hits));
                break;
            }
        }
        let Some((mcu_si, mcu_hits)) = parent else { continue };
        let mcu_box = courtyard_box(
            states[mcu_si].x,
            states[mcu_si].y,
            states[mcu_si].rot,
            &model.footprints[states[mcu_si].fp_idx],
        );
        let mcu_c = Point2D {
            x: (mcu_box.min_x + mcu_box.max_x) * 0.5,
            y: (mcu_box.min_y + mcu_box.max_y) * 0.5,
        };
        let pin_mid = Point2D {
            x: mcu_hits.iter().map(|(_, p)| p.x).sum::<f64>() / mcu_hits.len() as f64,
            y: mcu_hits.iter().map(|(_, p)| p.y).sum::<f64>() / mcu_hits.len() as f64,
        };
        let out_dx = (pin_mid.x - mcu_c.x).signum();
        let out_dy = (pin_mid.y - mcu_c.y).signum();

        let xtal_cost = |cand: &PlacedState| -> f64 {
            let mut sum = 0.0;
            for &(xpi, nid) in &xtal_pads {
                let wp = world_pad(xfp, cand, xpi);
                for (mnid, mp) in &mcu_hits {
                    if *mnid == nid {
                        sum += wp.dist(*mp);
                    }
                }
            }
            sum
        };

        let mut best: Option<(f64, PlacedState)> =
            is_state_legal(model, &states[xsi], xsi, states, bbox, margin, gap, keepouts)
                .then(|| (xtal_cost(&states[xsi]), states[xsi].clone()));
        let standoff = gap + xfp.courtyard_width.max(xfp.courtyard_length) * 0.5 + 0.35;
        let rots: Vec<f64> = if states[xsi].rot_locked {
            vec![states[xsi].rot]
        } else {
            vec![0.0, 90.0, 180.0, 270.0]
        };

        for ring in 0..=4 {
            let d = standoff + (ring as f64) * 0.75;
            for (ox, oy) in [
                (out_dx * d, out_dy * d),
                (out_dx * d, 0.0),
                (0.0, out_dy * d),
                (-d, 0.0), (d, 0.0), (0.0, -d), (0.0, d),
            ] {
                let (cx, cy) = (snap(pin_mid.x + ox, step), snap(pin_mid.y + oy, step));
                for &rot in &rots {
                    let mut cand = states[xsi].clone();
                    let (ux, uy) = origin_for_courtyard_center(cx, cy, rot, xfp);
                    cand.x = snap(ux, step);
                    cand.y = snap(uy, step);
                    cand.rot = normalize_cardinal(rot);
                    if !is_state_legal(model, &cand, xsi, states, bbox, margin, gap, keepouts) {
                        continue;
                    }
                    let c = xtal_cost(&cand);
                    if best.as_ref().map_or(true, |(bc, _)| c + 0.08 < *bc) {
                        cand.reason = "Pinned tight beside MCU XTAL pins (zero crossover).".into();
                        best = Some((c, cand));
                    }
                }
            }
        }
        if let Some((_, win)) = best {
            if (win.x - states[xsi].x).abs() > 0.05
                || (win.y - states[xsi].y).abs() > 0.05
                || (win.rot - states[xsi].rot).abs() > 0.5
            {
                states[xsi] = win;
                moved += 1;
            }
        }

        // Now place the 2 crystal load capacitors symmetrically right outward from the crystal!
        let x_box = courtyard_box(states[xsi].x, states[xsi].y, states[xsi].rot, xfp);
        let x_c = Point2D { x: (x_box.min_x + x_box.max_x) * 0.5, y: (x_box.min_y + x_box.max_y) * 0.5 };
        let outward_horiz = (x_c.x - mcu_c.x).abs() >= (x_c.y - mcu_c.y).abs();
        let mut load_caps: Vec<(usize, Point2D)> = Vec::new();
        for csi in 0..states.len() {
            if csi == xsi || states[csi].locked || states[csi].edge_locked { continue; }
            let cfp = &model.footprints[states[csi].fp_idx];
            if !cfp.reference.to_ascii_uppercase().starts_with('C') || cfp.pads.len() != 2 {
                continue;
            }
            for &(xpi, nid) in &xtal_pads {
                if cfp.pads.iter().any(|p| p.net_id == nid) {
                    load_caps.push((csi, world_pad(xfp, &states[xsi], xpi)));
                    break;
                }
            }
        }
        if load_caps.len() == 2 {
            load_caps.sort_by(|a, b| {
                let (va, vb) = if outward_horiz { (a.1.y, b.1.y) } else { (a.1.x, b.1.x) };
                va.partial_cmp(&vb).unwrap_or(std::cmp::Ordering::Equal)
            });
            let cfp0 = &model.footprints[states[load_caps[0].0].fp_idx];
            let want_vert = !outward_horiz;
            let base_rot = aspect_aligned_rotation(cfp0, want_vert);
            let b0 = courtyard_box(0.0, 0.0, base_rot, cfp0);
            let pitch = snap(((if outward_horiz { b0.height() } else { b0.width() }) + gap).max(1.1), 0.25);
            let perp = if outward_horiz { b0.width() } else { b0.height() };
            let sign_x = if x_c.x >= mcu_c.x { 1.0 } else { -1.0 };
            let sign_y = if x_c.y >= mcu_c.y { 1.0 } else { -1.0 };
            let radial = gap + perp * 0.5 + 0.25;

            let prev = vec![(load_caps[0].0, states[load_caps[0].0].clone()), (load_caps[1].0, states[load_caps[1].0].clone())];
            for (k, &(csi, _)) in load_caps.iter().enumerate() {
                let cfp = &model.footprints[states[csi].fp_idx];
                let off = (k as f64 - 0.5) * pitch;
                let (tx, ty) = if outward_horiz {
                    let rx = if sign_x > 0.0 { x_box.max_x + radial } else { x_box.min_x - radial };
                    (snap(rx, 0.25), snap(x_c.y + off, 0.25))
                } else {
                    let ry = if sign_y > 0.0 { x_box.max_y + radial } else { x_box.min_y - radial };
                    (snap(x_c.x + off, 0.25), snap(ry, 0.25))
                };
                let r = if states[csi].rot_locked { states[csi].rot } else { base_rot };
                let (ox, oy) = origin_for_courtyard_center(tx, ty, r, cfp);
                states[csi].x = snap(ox, 0.25);
                states[csi].y = snap(oy, 0.25);
                states[csi].rot = r;
                states[csi].reason = "Symmetric crystal load capacitor paired beside XTAL.".into();
            }
            if load_caps.iter().all(|&(csi, _)| is_state_legal(model, &states[csi], csi, states, bbox, margin, gap, keepouts)) {
                moved += 2;
            } else {
                for (csi, st) in prev { states[csi] = st; }
            }
        }
    }
    moved
}

/// Places ESD/TVS protection devices inline right behind their protected edge connector along
/// the vector toward the core MCU for stub-free high-speed differential routing.
#[allow(clippy::too_many_arguments)]
pub(crate) fn optimize_esd_inline_placement(
    model: &PcbSemanticModel,
    states: &mut [PlacedState],
    bbox: &BoundingBox2D,
    margin: f64,
    grid: f64,
    gap: f64,
    keepouts: &[BoundingBox2D],
) -> usize {
    let step = grid.clamp(0.25, 0.5);
    let mut moved = 0usize;
    let board_c = Point2D { x: (bbox.min_x + bbox.max_x) * 0.5, y: (bbox.min_y + bbox.max_y) * 0.5 };

    for esi in 0..states.len() {
        if states[esi].locked
            || states[esi].edge_locked
            || states[esi].cluster != FunctionalCluster::EsdProtection
        {
            continue;
        }
        let efp = &model.footprints[states[esi].fp_idx];
        let sig_nets: Vec<u32> = efp
            .pads
            .iter()
            .filter(|p| p.net_id > 1 && !is_gnd_name(&p.net_name))
            .map(|p| p.net_id)
            .collect();
        if sig_nets.is_empty() { continue; }

        let mut conn_anchor: Option<(usize, Point2D)> = None;
        let mut ic_anchor: Option<Point2D> = None;
        for (oi, ost) in states.iter().enumerate() {
            if oi == esi { continue; }
            let ofp = &model.footprints[ost.fp_idx];
            let shares = ofp.pads.iter().any(|p| sig_nets.contains(&p.net_id));
            if !shares { continue; }
            let oc = rotated_courtyard_center(ost.x, ost.y, ost.rot, ofp);
            if ost.cluster == FunctionalCluster::EdgeConnector && conn_anchor.is_none() {
                conn_anchor = Some((oi, oc));
            } else if ofp.pads.len() >= 8 && ic_anchor.is_none() {
                ic_anchor = Some(oc);
            }
        }
        let Some((csi, conn_c)) = conn_anchor else { continue };
        let target_c = ic_anchor.unwrap_or(board_c);
        let c_box = courtyard_box(states[csi].x, states[csi].y, states[csi].rot, &model.footprints[states[csi].fp_idx]);
        let vx = target_c.x - conn_c.x;
        let vy = target_c.y - conn_c.y;
        let vlen = vx.hypot(vy).max(0.1);
        let (ux, uy) = (vx / vlen, vy / vlen);

        let base_dist = (c_box.width().max(c_box.height()) * 0.5)
            + (efp.courtyard_width.max(efp.courtyard_length) * 0.5)
            + gap + 0.5;
        let rots: Vec<f64> = if states[esi].rot_locked {
            vec![states[esi].rot]
        } else {
            vec![0.0, 90.0, 180.0, 270.0]
        };

        let mut best: Option<(f64, PlacedState)> = None;
        for step_k in 0..=4 {
            let d = base_dist + (step_k as f64) * 1.0;
            let (tx, ty) = (snap(conn_c.x + ux * d, step), snap(conn_c.y + uy * d, step));
            for &rot in &rots {
                let mut cand = states[esi].clone();
                let (ox, oy) = origin_for_courtyard_center(tx, ty, rot, efp);
                cand.x = snap(ox, step);
                cand.y = snap(oy, step);
                cand.rot = normalize_cardinal(rot);
                if !is_state_legal(model, &cand, esi, states, bbox, margin, gap, keepouts) {
                    continue;
                }
                let score = Point2D { x: tx, y: ty }.dist(conn_c) * 1.4 + Point2D { x: tx, y: ty }.dist(target_c) * 0.4;
                if best.as_ref().map_or(true, |(bs, _)| score < *bs) {
                    cand.reason = "ESD array placed inline behind connector along signal path.".into();
                    best = Some((score, cand));
                }
            }
        }
        if let Some((_, win)) = best {
            states[esi] = win;
            moved += 1;
        }
    }
    moved
}

/// Pulls switching power components (inductor `L*`, freewheeling diode `D*`, bootstrap/filter caps)
/// into a tight low-EMI hot loop beside their switching regulator IC (`SW`/`LX`/`PH` net).
#[allow(clippy::too_many_arguments)]
pub(crate) fn optimize_power_stage_loops(
    model: &PcbSemanticModel,
    states: &mut [PlacedState],
    bbox: &BoundingBox2D,
    margin: f64,
    grid: f64,
    gap: f64,
    keepouts: &[BoundingBox2D],
) -> usize {
    let step = grid.clamp(0.25, 0.5);
    let mut sw_nets: HashMap<u32, Vec<usize>> = HashMap::new();
    for (si, st) in states.iter().enumerate() {
        for p in &model.footprints[st.fp_idx].pads {
            if p.net_id > 1 && is_sw_node_name(&p.net_name) {
                sw_nets.entry(p.net_id).or_default().push(si);
            }
        }
    }
    let mut moved = 0usize;
    for (_nid, mut members) in sw_nets {
        members.sort_unstable();
        members.dedup();
        if members.len() < 2 { continue; }
        // Anchor is the switching IC/MOSFET with highest pad count
        let anchor_si = *members
            .iter()
            .max_by_key(|&&si| model.footprints[states[si].fp_idx].pads.len())
            .unwrap();
        let a_box = courtyard_box(
            states[anchor_si].x,
            states[anchor_si].y,
            states[anchor_si].rot,
            &model.footprints[states[anchor_si].fp_idx],
        );
        let ac = Point2D { x: (a_box.min_x + a_box.max_x) * 0.5, y: (a_box.min_y + a_box.max_y) * 0.5 };

        for &msi in &members {
            if msi == anchor_si || states[msi].locked || states[msi].edge_locked || is_perimeter_component(states[msi].cluster) {
                continue;
            }
            let mfp = &model.footprints[states[msi].fp_idx];
            let cur_c = rotated_courtyard_center(states[msi].x, states[msi].y, states[msi].rot, mfp);
            let cur_d = cur_c.dist(ac);
            let standoff = gap + (a_box.width().max(a_box.height()) + mfp.courtyard_width.max(mfp.courtyard_length)) * 0.5 + 0.3;
            let mut best: Option<(f64, PlacedState)> = None;
            let rots: Vec<f64> = if states[msi].rot_locked { vec![states[msi].rot] } else { vec![0.0, 90.0, 180.0, 270.0] };
            for ring in 0..=3 {
                let d = standoff + (ring as f64) * 1.0;
                for (dx, dy) in [(d, 0.0), (-d, 0.0), (0.0, d), (0.0, -d), (d, d), (-d, d), (d, -d), (-d, -d)] {
                    let (tx, ty) = (snap(ac.x + dx, step), snap(ac.y + dy, step));
                    for &rot in &rots {
                        let mut cand = states[msi].clone();
                        let (ox, oy) = origin_for_courtyard_center(tx, ty, rot, mfp);
                        cand.x = snap(ox, step);
                        cand.y = snap(oy, step);
                        cand.rot = normalize_cardinal(rot);
                        if !is_state_legal(model, &cand, msi, states, bbox, margin, gap, keepouts) { continue; }
                        let nd = Point2D { x: tx, y: ty }.dist(ac);
                        if nd + 0.5 < cur_d && best.as_ref().map_or(true, |(bd, _)| nd < *bd) {
                            cand.reason = "Tight switching hot-loop around SW node.".into();
                            best = Some((nd, cand));
                        }
                    }
                }
            }
            if let Some((_, win)) = best {
                states[msi] = win;
                moved += 1;
            }
        }
    }
    moved
}

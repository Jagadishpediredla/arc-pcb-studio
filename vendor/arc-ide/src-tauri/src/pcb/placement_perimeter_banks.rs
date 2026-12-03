//! Structured Perimeter Bank Organizer & Power-Entry Corridor Anchoring.
//!
//! Groups repeating perimeter families (Pin Headers, Output Screw Terminals, Power Entry
//! Terminals, USB Ports) onto dedicated contiguous board edges with uniform compact pitch,
//! preserving outward-facing connector rotations from `placement_rules`/`connector_geometry`.
//! Also anchors `PowerRegulation` ICs (LDOs, buck converters, SOT-223/DPAK) into a clean,
//! uniformly oriented Power Corridor immediately inboard of the power entry connector.

use std::collections::HashSet;

use crate::pcb::geometry::BoundingBox2D;
use crate::pcb::model::{FootprintSemantic, PcbSemanticModel};
use crate::pcb::placement_legalizer::{find_free_slot, is_state_legal, PlacedState};
use crate::pcb::placement_profile::PlacementDensityMode;
use crate::pcb::placement_rules::{
    best_edge_parallel_rotation, clamp_origin_to_board, compute_flush_edge_axis_coord,
    courtyard_box_on_layer, is_gnd_pour_net, is_low_profile_smd_passive, normalize_cardinal,
    rotated_courtyard_center, snap, FunctionalCluster,
};

fn is_pin_header_fp(fp: &FootprintSemantic) -> bool {
    let lib = fp.library_link.to_ascii_uppercase();
    lib.contains("PINHEADER") || lib.contains("PINSOCKET") || lib.contains("HEADER")
        || lib.contains("CONN_01X") || lib.contains("CONN_02X")
}

fn is_terminal_block_fp(fp: &FootprintSemantic) -> bool {
    let lib = fp.library_link.to_ascii_uppercase();
    lib.contains("TERMINALBLOCK") || lib.contains("PHOENIX") || lib.contains("SCREW")
}

fn is_usb_or_barrel_power_fp(fp: &FootprintSemantic) -> bool {
    let lib = fp.library_link.to_ascii_uppercase();
    let val = fp.value.to_ascii_uppercase();
    lib.contains("USB") || lib.contains("BARRELJACK") || lib.contains("DC_JACK") || val.contains("USB")
}

fn is_power_input_terminal(fp: &FootprintSemantic) -> bool {
    if !is_terminal_block_fp(fp) { return false; }
    let val = fp.value.to_ascii_uppercase();
    if (val.contains("IN") || val.contains("PWR") || val.contains("VIN") || val.contains("5V")
        || val.contains("12V") || val.contains("24V") || val.contains("DC") || val.contains("SUPPLY"))
        && !val.contains("OUT") && !val.contains("RELAY") && !val.contains("LOAD")
    {
        return true;
    }
    fp.pads.iter().any(|p| {
        let n = p.net_name.to_ascii_uppercase();
        n.contains("VIN") || n.contains("VBUS") || n.contains("5V_IN") || n.contains("AUX_5V") || n.contains("PWR_IN")
    })
}

fn edge_of_state(model: &PcbSemanticModel, st: &PlacedState, bbox: &BoundingBox2D) -> &'static str {
    let c = rotated_courtyard_center(st.x, st.y, st.rot, &model.footprints[st.fp_idx]);
    let (dt, db, dl, dr) = ((c.y - bbox.min_y).abs(), (bbox.max_y - c.y).abs(), (c.x - bbox.min_x).abs(), (bbox.max_x - c.x).abs());
    let m = dt.min(db).min(dl).min(dr);
    if (m - dl).abs() < 0.05 { "left" } else if (m - dr).abs() < 0.05 { "right" }
    else if (m - dt).abs() < 0.05 { "top" } else { "bottom" }
}

fn net_centroid_for_group(model: &PcbSemanticModel, states: &[PlacedState], group: &[usize]) -> (f64, f64) {
    let group_set: HashSet<usize> = group.iter().copied().collect();
    let mut group_nets: HashSet<u32> = HashSet::new();
    for &si in group {
        for p in &model.footprints[states[si].fp_idx].pads {
            if p.net_id > 0 && !is_gnd_pour_net(&p.net_name) { group_nets.insert(p.net_id); }
        }
    }
    let (mut sx, mut sy, mut cnt) = (0.0, 0.0, 0.0);
    for (oi, ost) in states.iter().enumerate() {
        if group_set.contains(&oi) { continue; }
        let ofp = &model.footprints[ost.fp_idx];
        let shared = ofp.pads.iter().filter(|p| group_nets.contains(&p.net_id)).count();
        if shared > 0 {
            let c = rotated_courtyard_center(ost.x, ost.y, ost.rot, ofp);
            let w = shared as f64;
            sx += c.x * w; sy += c.y * w; cnt += w;
        }
    }
    if cnt > 0.0 { (sx / cnt, sy / cnt) } else {
        let n = group.len().max(1) as f64;
        (group.iter().map(|&i| states[i].x).sum::<f64>() / n, group.iter().map(|&i| states[i].y).sum::<f64>() / n)
    }
}

fn collect_and_hide_overlapping_passives(
    model: &PcbSemanticModel,
    work: &mut [PlacedState],
    skip_set: &HashSet<usize>,
    cand_box: &BoundingBox2D,
    gap: f64,
    displaced: &mut Vec<usize>,
) {
    let padded = BoundingBox2D {
        min_x: cand_box.min_x - gap - 0.15, min_y: cand_box.min_y - gap - 0.15,
        max_x: cand_box.max_x + gap + 0.15, max_y: cand_box.max_y + gap + 0.15,
    };
    for (oi, ost) in work.iter().enumerate() {
        if skip_set.contains(&oi) || ost.x < -5000.0 || ost.locked { continue; }
        let ofp = &model.footprints[ost.fp_idx];
        if !is_low_profile_smd_passive(ofp) { continue; }
        let obox = courtyard_box_on_layer(ost.x, ost.y, ost.rot, &ost.layer, ofp);
        if padded.overlap_area(&obox).2 > 0.01 { displaced.push(oi); }
    }
    for &di in displaced.iter() {
        work[di].x = -9999.0;
        work[di].y = -9999.0;
    }
}

#[allow(clippy::too_many_arguments)]
fn rescue_displaced_passives(
    model: &PcbSemanticModel,
    orig_states: &[PlacedState],
    work: &mut [PlacedState],
    displaced: &[usize],
    bbox: &BoundingBox2D,
    margin: f64,
    step: f64,
    gap: f64,
    keepouts: &[BoundingBox2D],
) -> bool {
    for &di in displaced {
        let dfp = &model.footprints[orig_states[di].fp_idx];
        let others: Vec<PlacedState> = work
            .iter().enumerate()
            .filter(|(k, s)| *k != di && s.x > -5000.0)
            .map(|(_, s)| s.clone()).collect();
        let (cx0, cy0) = clamp_origin_to_board(orig_states[di].x, orig_states[di].y, orig_states[di].rot, dfp, bbox, margin);
        if let Some((rx, ry)) = find_free_slot(
            model, dfp, cx0, cy0, orig_states[di].rot, &orig_states[di].layer, orig_states[di].has_tht,
            &others, bbox, margin, gap, step, keepouts,
        ) {
            let mut rst = orig_states[di].clone();
            rst.x = rx; rst.y = ry;
            work[di] = rst;
        } else {
            return false;
        }
    }
    true
}

#[allow(clippy::too_many_arguments)]
fn try_seat_connector_bank_on_edge(
    model: &PcbSemanticModel,
    states: &[PlacedState],
    members: &[usize],
    edge: &str,
    bbox: &BoundingBox2D,
    margin: f64,
    grid: f64,
    gap: f64,
    bank_gap: f64,
    keepouts: &[BoundingBox2D],
    allow_displace_passives: bool,
) -> Option<(f64, Vec<PlacedState>)> {
    let step = grid.clamp(0.25, 0.5);
    let horizontal = edge == "top" || edge == "bottom";
    let (target_x, target_y) = net_centroid_for_group(model, states, members);
    let target_along = if horizontal { target_x } else { target_y };

    let mut rots = Vec::with_capacity(members.len());
    let mut spans = Vec::with_capacity(members.len());
    let mut axis_coords = Vec::with_capacity(members.len());
    for &si in members {
        let fp = &model.footprints[states[si].fp_idx];
        let rot = best_edge_parallel_rotation(edge, fp);
        let cb = courtyard_box_on_layer(0.0, 0.0, rot, &states[si].layer, fp);
        rots.push(rot);
        spans.push(if horizontal { cb.width() } else { cb.height() });
        axis_coords.push(compute_flush_edge_axis_coord(edge, bbox, rot, &states[si].layer, fp, states[si].cluster, margin));
    }

    let total_span: f64 = spans.iter().sum::<f64>() + bank_gap * (members.len().saturating_sub(1) as f64);
    let (a_min, a_max) = if horizontal {
        (bbox.min_x + margin + 2.5, bbox.max_x - margin - 2.5)
    } else {
        (bbox.min_y + margin + 2.5, bbox.max_y - margin - 2.5)
    };
    if a_max - a_min < total_span + 0.2 { return None; }

    let mut base_trial = states.to_vec();
    let member_set: HashSet<usize> = members.iter().copied().collect();
    for &si in members { base_trial[si].x = -9999.0; base_trial[si].y = -9999.0; }

    let mut best: Option<(f64, Vec<PlacedState>)> = None;
    let mut start = a_min;
    while start + total_span <= a_max + 0.05 {
        let mut work = base_trial.clone();
        let mut displaced: Vec<usize> = Vec::new();
        let mut cursor = start;
        let mut bank_ok = true;

        for (k, &si) in members.iter().enumerate() {
            let fp = &model.footprints[states[si].fp_idx];
            let rot = rots[k];
            let cb0 = courtyard_box_on_layer(0.0, 0.0, rot, &states[si].layer, fp);
            let along_center = cursor + spans[k] * 0.5;
            let mut cand = states[si].clone();
            cand.rot = rot;
            if horizontal {
                cand.x = snap(along_center - (cb0.min_x + cb0.max_x) * 0.5, step);
                cand.y = axis_coords[k];
            } else {
                cand.x = axis_coords[k];
                cand.y = snap(along_center - (cb0.min_y + cb0.max_y) * 0.5, step);
            }
            if allow_displace_passives {
                let cbox = courtyard_box_on_layer(cand.x, cand.y, cand.rot, &cand.layer, fp);
                collect_and_hide_overlapping_passives(model, &mut work, &member_set, &cbox, gap, &mut displaced);
            }
            if !is_state_legal(model, &cand, si, &work, bbox, margin, gap, keepouts) {
                bank_ok = false;
                break;
            }
            work[si] = cand;
            cursor += spans[k] + bank_gap;
        }

        if bank_ok && rescue_displaced_passives(model, states, &mut work, &displaced, bbox, margin, step, gap, keepouts) {
            let bank_mid = start + total_span * 0.5;
            let score = (bank_mid - target_along).abs() * 0.35 + (displaced.len() as f64) * 1.4;
            if best.as_ref().map_or(true, |(bs, _)| score < *bs) {
                best = Some((score, work));
            }
        }
        start += 2.0;
    }
    best
}

/// Groups Pin Header banks (`J3, J4, J5...`) onto ONE contiguous board edge and Output Screw
/// Terminal banks (`J6, J7, J8...`) onto ONE contiguous output edge, while keeping Power-Input
/// Terminals aligned with the Power Entry edge. Preserves `connector_geometry` outward rotations.
#[allow(clippy::too_many_arguments)]
fn natural_ref_key(r: &str) -> (String, u32, String) {
    let prefix: String = r.chars().take_while(|c| !c.is_ascii_digit()).collect();
    let num: u32 = r[prefix.len()..].chars().take_while(|c| c.is_ascii_digit()).collect::<String>().parse().unwrap_or(0);
    (prefix.to_ascii_uppercase(), num, r.to_string())
}

pub(crate) fn organize_perimeter_connector_banks(
    model: &PcbSemanticModel,
    states: &mut [PlacedState],
    bbox: &BoundingBox2D,
    margin: f64,
    grid: f64,
    gap: f64,
    keepouts: &[BoundingBox2D],
    density: PlacementDensityMode,
) -> usize {
    let mut moved = 0usize;
    let header_gap = match density {
        PlacementDensityMode::Compact => (gap + 0.8).max(1.2),
        PlacementDensityMode::Balanced => (gap + 1.2).max(1.8),
        PlacementDensityMode::Relaxed => (gap + 1.8).max(2.6),
    };
    let term_gap = match density {
        PlacementDensityMode::Compact => (gap + 1.0).max(1.5),
        PlacementDensityMode::Balanced => (gap + 1.6).max(2.2),
        PlacementDensityMode::Relaxed => (gap + 2.4).max(3.2),
    };

    let usb_edge: Option<&'static str> = states
        .iter()
        .find(|st| st.cluster == FunctionalCluster::EdgeConnector && is_usb_or_barrel_power_fp(&model.footprints[st.fp_idx]))
        .map(|st| edge_of_state(model, st, bbox));

    // 1. ALL Screw Terminals / Terminal Blocks: unite EVERY terminal block (power-in AND load-out!)
    //    onto ONE single contiguous edge — NEVER split green terminals across opposite sides!
    let mut all_terms: Vec<usize> = (0..states.len())
        .filter(|&i| !states[i].locked && states[i].cluster == FunctionalCluster::EdgeConnector && is_terminal_block_fp(&model.footprints[states[i].fp_idx]))
        .collect();
    let mut term_edge_chosen: Option<&'static str> = None;
    if all_terms.len() >= 2 {
        all_terms.sort_by(|&a, &b| {
            let pa = if is_power_input_terminal(&model.footprints[states[a].fp_idx]) { 0u8 } else { 1u8 };
            let pb = if is_power_input_terminal(&model.footprints[states[b].fp_idx]) { 0u8 } else { 1u8 };
            pa.cmp(&pb).then_with(|| natural_ref_key(&model.footprints[states[a].fp_idx].reference)
                .cmp(&natural_ref_key(&model.footprints[states[b].fp_idx].reference)))
        });
        let term_edges = match usb_edge {
            Some("left") => ["right", "bottom", "top", "left"],
            Some("right") => ["left", "bottom", "top", "right"],
            Some("top") => ["bottom", "right", "left", "top"],
            Some("bottom") => ["top", "right", "left", "bottom"],
            _ => ["right", "bottom", "top", "left"],
        };
        let mut best_term: Option<(f64, &'static str, Vec<PlacedState>)> = None;
        for allow_disp in [false, true] {
            if allow_disp && best_term.is_some() { break; }
            for (ei, &edge) in term_edges.iter().enumerate() {
                if let Some((score, next_st)) = try_seat_connector_bank_on_edge(
                    model, states, &all_terms, edge, bbox, margin, grid, gap, term_gap, keepouts, allow_disp,
                ) {
                    let adj = score + (ei as f64) * 4.0;
                    if best_term.as_ref().map_or(true, |(bs, _, _)| adj < *bs) {
                        best_term = Some((adj, edge, next_st));
                    }
                }
            }
        }
        if let Some((_, edge, next_st)) = best_term {
            states.clone_from_slice(&next_st);
            term_edge_chosen = Some(edge);
            moved += all_terms.len();
        }
    }

    // 2. Pin Header Bank: unite onto ONE contiguous wall edge with pins strictly PARALLEL to the edge!
    //    Prefer a clean adjacent edge NOT already occupied by the Terminal Blocks so both banks read cleanly.
    let mut pin_headers: Vec<usize> = (0..states.len())
        .filter(|&i| !states[i].locked && states[i].cluster == FunctionalCluster::EdgeConnector && is_pin_header_fp(&model.footprints[states[i].fp_idx]))
        .collect();
    if pin_headers.len() >= 2 {
        pin_headers.sort_by(|&a, &b| natural_ref_key(&model.footprints[states[a].fp_idx].reference)
            .cmp(&natural_ref_key(&model.footprints[states[b].fp_idx].reference)));
        let mut hdr_edges: Vec<&'static str> = vec!["top", "bottom", "left", "right"];
        hdr_edges.sort_by_key(|&e| {
            let on_term = if Some(e) == term_edge_chosen { 2 } else { 0 };
            let on_usb = if Some(e) == usb_edge { 1 } else { 0 };
            let pref = match e { "top" => 0, "bottom" => 1, "right" => 2, _ => 3 };
            (on_term, on_usb, pref)
        });
        let mut best_hdr: Option<(f64, Vec<PlacedState>)> = None;
        for allow_disp in [false, true] {
            if allow_disp && best_hdr.is_some() { break; }
            for (ei, &edge) in hdr_edges.iter().enumerate() {
                if let Some((score, next_st)) = try_seat_connector_bank_on_edge(
                    model, states, &pin_headers, edge, bbox, margin, grid, gap, header_gap, keepouts, allow_disp,
                ) {
                    let adj = score + (ei as f64) * 4.5;
                    if best_hdr.as_ref().map_or(true, |(bs, _)| adj < *bs) { best_hdr = Some((adj, next_st)); }
                }
            }
        }
        if let Some((_, next_st)) = best_hdr {
            states.clone_from_slice(&next_st);
            moved += pin_headers.len();
        }
    }
    moved
}

/// Anchors `PowerRegulation` ICs (AMS1117, LDOs, buck converters) in a unified, identically
/// oriented Power Corridor immediately inboard of the board's Power Entry connector (USB /
/// VIN terminal), rather than letting global 5V/3V3 nets pull them into the middle of the board.
#[allow(clippy::too_many_arguments)]
pub(crate) fn anchor_power_regulators_near_entry(
    model: &PcbSemanticModel,
    states: &mut [PlacedState],
    bbox: &BoundingBox2D,
    margin: f64,
    grid: f64,
    gap: f64,
    keepouts: &[BoundingBox2D],
    density: PlacementDensityMode,
) -> usize {
    let step = grid.clamp(0.25, 0.5);
    let is_explicit_reg_ic = |fp: &crate::pcb::model::FootprintSemantic| -> bool {
        let r = fp.reference.trim().to_ascii_uppercase();
        let v = fp.value.trim().to_ascii_uppercase();
        let lib = fp.library_link.trim().to_ascii_uppercase();
        if !(r.starts_with('U') || r.starts_with("VR") || r.starts_with("IC")) {
            return false;
        }
        if lib.contains("RELAY") || v.contains("PC817") || v.contains("EL817")
            || v.contains("LTV-817") || v.contains("OPTO") || v.contains("MOSFET")
        {
            return false;
        }
        r.starts_with("VR")
            || v.contains("AMS1117") || v.contains("LM1117") || v.contains("AP2112")
            || v.contains("XC62") || v.contains("ME62") || v.contains("MCP17")
            || v.contains("TLV7") || v.contains("RT90") || v.contains("TPS")
            || v.contains("SY80") || v.contains("MP23") || v.contains("LM2596")
            || v.contains("MT3608") || v.contains("TP4056") || v.contains("BQ24")
            || v.contains("MCP738") || v.contains("LDO") || v.contains("BUCK")
            || v.contains("BOOST") || v.contains("PMIC") || v.contains("7805")
            || v.contains("78L") || v.contains("LM317") || v.contains("LM78")
            || lib.contains("REGULATOR") || lib.contains("CONVERTER")
    };
    let mut regs: Vec<usize> = (0..states.len())
        .filter(|&i| !states[i].locked && !states[i].edge_locked
            && states[i].cluster == FunctionalCluster::PowerRegulation
            && model.footprints[states[i].fp_idx].pads.len() >= 3
            && model.footprints[states[i].fp_idx].pads.len() <= 24
            && is_explicit_reg_ic(&model.footprints[states[i].fp_idx]))
        .collect();
    if regs.is_empty() {
        regs = (0..states.len())
            .filter(|&i| {
                let fp = &model.footprints[states[i].fp_idx];
                let r = fp.reference.trim().to_ascii_uppercase();
                let lib = fp.library_link.trim().to_ascii_uppercase();
                !states[i].locked && !states[i].edge_locked
                    && states[i].cluster == FunctionalCluster::PowerRegulation
                    && (r.starts_with('U') || r.starts_with("VR") || r.starts_with("IC"))
                    && !lib.contains("RELAY")
                    && fp.pads.len() >= 3 && fp.pads.len() <= 8
            })
            .collect();
    }
    if regs.is_empty() { return 0; }
    regs.sort_by(|&a, &b| model.footprints[states[a].fp_idx].reference.cmp(&model.footprints[states[b].fp_idx].reference));

    let Some(eidx) = states.iter().enumerate()
        .find(|(_, st)| st.cluster == FunctionalCluster::EdgeConnector && is_usb_or_barrel_power_fp(&model.footprints[st.fp_idx]))
        .or_else(|| states.iter().enumerate().find(|(_, st)| st.cluster == FunctionalCluster::EdgeConnector && is_power_input_terminal(&model.footprints[st.fp_idx])))
        .map(|(i, _)| i)
    else { return 0; };

    let efp = &model.footprints[states[eidx].fp_idx];
    let ebox = courtyard_box_on_layer(states[eidx].x, states[eidx].y, states[eidx].rot, &states[eidx].layer, efp);
    let edge = edge_of_state(model, &states[eidx], bbox);
    let reg_gap = match density {
        PlacementDensityMode::Compact => (gap + 1.0).max(1.4),
        PlacementDensityMode::Balanced => (gap + 1.5).max(2.0),
        PlacementDensityMode::Relaxed => (gap + 2.2).max(2.8),
    };
    let (base_x, base_y, stack_vertical) = match edge {
        "left" => (ebox.max_x + 5.5, (ebox.min_y + ebox.max_y) * 0.5, true),
        "right" => (ebox.min_x - 5.5, (ebox.min_y + ebox.max_y) * 0.5, true),
        "top" => ((ebox.min_x + ebox.max_x) * 0.5, ebox.max_y + 5.5, false),
        _ => ((ebox.min_x + ebox.max_x) * 0.5, ebox.min_y - 5.5, false),
    };
    let reg_set: HashSet<usize> = regs.iter().copied().collect();
    let mut best_work: Option<(f64, Vec<PlacedState>)> = None;

    for try_vert in [stack_vertical, !stack_vertical] {
    for (ox, oy) in [
        (0.0, 0.0), (0.0, 4.0), (0.0, -4.0), (4.0, 0.0), (0.0, 8.0), (0.0, -8.0),
        (4.0, 4.0), (4.0, -4.0), (8.0, 0.0), (8.0, 4.0), (8.0, -4.0),
        (0.0, 12.0), (0.0, -12.0), (12.0, 0.0), (12.0, 4.0), (12.0, -4.0),
        (16.0, 0.0), (16.0, 4.0), (16.0, -4.0), (0.0, 16.0), (0.0, -16.0),
        (-4.0, 0.0), (-4.0, 4.0),
    ] {
        let stack_vertical = try_vert;
        let mut work = states.to_vec();
        for &si in &regs { work[si].x = -9999.0; work[si].y = -9999.0; }
        let mut displaced: Vec<usize> = Vec::new();
        let mut all_ok = true;
        let mut cursor = 0.0_f64;

        for (k, &si) in regs.iter().enumerate() {
            let fp = &model.footprints[states[si].fp_idx];
            let rot = if states[si].rot_locked { states[si].rot } else { normalize_cardinal(0.0) };
            let cb0 = courtyard_box_on_layer(0.0, 0.0, rot, &states[si].layer, fp);
            let span = if stack_vertical { cb0.height() } else { cb0.width() };
            let (tx, ty) = if stack_vertical {
                (base_x + ox, base_y + oy + cursor + if k > 0 { span * 0.5 } else { 0.0 })
            } else {
                (base_x + ox + cursor + if k > 0 { span * 0.5 } else { 0.0 }, base_y + oy)
            };
            let mut cand = states[si].clone();
            cand.rot = rot;
            cand.x = snap(tx - (cb0.min_x + cb0.max_x) * 0.5, step);
            cand.y = snap(ty - (cb0.min_y + cb0.max_y) * 0.5, step);
            let cbox = courtyard_box_on_layer(cand.x, cand.y, cand.rot, &cand.layer, fp);
            let padded = BoundingBox2D { min_x: cbox.min_x - gap - 0.1, min_y: cbox.min_y - gap - 0.1, max_x: cbox.max_x + gap + 0.1, max_y: cbox.max_y + gap + 0.1 };
            let mut disp_small_ics = 0usize;
            for oi in 0..work.len() {
                if reg_set.contains(&oi) || work[oi].x < -5000.0 || work[oi].locked || work[oi].edge_locked { continue; }
                let ofp = &model.footprints[work[oi].fp_idx];
                let obox = courtyard_box_on_layer(work[oi].x, work[oi].y, work[oi].rot, &work[oi].layer, ofp);
                if padded.overlap_area(&obox).2 > 0.01 {
                    let tiny_ic = ofp.pads.len() <= 8 && obox.width() <= 6.5 && obox.height() <= 6.5
                        && work[oi].cluster != FunctionalCluster::RfWirelessModule
                        && work[oi].cluster != FunctionalCluster::EdgeConnector;
                    if is_low_profile_smd_passive(ofp) {
                        if !displaced.contains(&oi) { displaced.push(oi); }
                        work[oi].x = -9999.0; work[oi].y = -9999.0;
                    } else if tiny_ic && disp_small_ics < 2 {
                        if !displaced.contains(&oi) { displaced.push(oi); disp_small_ics += 1; }
                        work[oi].x = -9999.0; work[oi].y = -9999.0;
                    }
                }
            }
            if !is_state_legal(model, &cand, si, &work, bbox, margin, gap, keepouts) {
                all_ok = false;
                break;
            }
            work[si] = cand;
            cursor += if k == 0 { span * 0.5 + reg_gap } else { span + reg_gap };
        }
        if all_ok && rescue_displaced_passives(model, states, &mut work, &displaced, bbox, margin, step, gap, keepouts) {
            let dist = ox.hypot(oy) + (displaced.len() as f64) * 1.2;
            if best_work.as_ref().map_or(true, |(bd, _)| dist < *bd) { best_work = Some((dist, work)); }
        }
    }
    }
    if let Some((_, next_st)) = best_work {
        states.clone_from_slice(&next_st);
        return regs.len();
    }
    0
}

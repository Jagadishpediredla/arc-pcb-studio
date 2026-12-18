//! Unified Multi-Width Net-Class & Design-Rule Resolver for ARC IDE.
//!
//! Single source of truth that losslessly merges:
//! - ARC's `EngineeringConstraintsProfile` (IPC-2152, fab floor, diff pairs, HV creepage)
//! - Project `.kicad_pro` (`board.design_settings.rules` + `net_settings.classes/patterns/assignments`)
//! - `pcb.json` / caller `params` overrides (`track_width_mm`, `power_track_width_mm`, `clearance_mm`, `diff_pairs`)
//! - Pad-level fine-pitch geometry from `PcbSemanticModel`

use crate::pcb::constraints::{EngineeringConstraintsProfile, NetClassConstraint};
use crate::pcb::model::PcbSemanticModel;
use crate::pcb::stackup::BoardStackupConfig;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{HashMap, HashSet};

pub const CLASS_DEFAULT: &str = "Default";
pub const CLASS_POWER_RAIL: &str = "Power_Rail";
pub const CLASS_POWER_HIGH_CURRENT: &str = "Power_HighCurrent";
pub const CLASS_POWER_FINE_PITCH: &str = "Power_FinePitch";
pub const CLASS_USB_DIFF_90R: &str = "USB_Diff_90R";
pub const CLASS_HIGH_VOLTAGE: &str = "High_Voltage_Creepage";

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ResolvedNetRule {
    pub net_id: u32,
    pub net_name: String,
    pub class_name: String,
    pub track_width_mm: f64,
    pub neckdown_width_mm: f64,
    pub clearance_mm: f64,
    pub via_diameter_mm: f64,
    pub via_drill_mm: f64,
    pub diff_pair_width_mm: Option<f64>,
    pub diff_pair_gap_mm: Option<f64>,
    pub diff_pair_max_skew_mm: Option<f64>,
    pub max_current_amps: f64,
    pub is_power: bool,
    pub is_diff_pair: bool,
    pub is_high_voltage: bool,
    pub fine_pitch_necked: bool,
}

#[derive(Debug, Clone, Copy)]
pub struct BoardRuleFloors {
    pub min_track_width_mm: f64,
    pub min_clearance_mm: f64,
    pub min_via_diameter_mm: f64,
    pub min_via_drill_mm: f64,
}

impl Default for BoardRuleFloors {
    fn default() -> Self {
        Self {
            min_track_width_mm: 0.15,
            min_clearance_mm: 0.15,
            min_via_diameter_mm: 0.50,
            min_via_drill_mm: 0.25,
        }
    }
}

/// Case-insensitive wildcard matcher (`*` and `?`) matching both full hierarchical KiCad net names
/// (e.g. `"/Power/+3V3"`) and their leaf segment (`"+3V3"`).
pub fn wildcard_matches(pattern: &str, net_name: &str) -> bool {
    let pat = pattern.trim();
    if pat.is_empty() { return false; }
    if pat == "*" { return true; }
    let pat_u: Vec<char> = pat.to_ascii_uppercase().chars().collect();
    let full = net_name.trim();
    if glob_match_chars(&pat_u, &full.to_ascii_uppercase().chars().collect::<Vec<_>>()) {
        return true;
    }
    if let Some(tail) = full.rsplit('/').next() {
        if tail != full && !tail.is_empty() {
            return glob_match_chars(&pat_u, &tail.to_ascii_uppercase().chars().collect::<Vec<_>>());
        }
    }
    false
}

fn glob_match_chars(pat: &[char], text: &[char]) -> bool {
    let (mut pi, mut ti, mut star_idx, mut match_idx) = (0usize, 0usize, None::<usize>, 0usize);
    while ti < text.len() {
        if pi < pat.len() && (pat[pi] == '?' || pat[pi] == text[ti]) {
            pi += 1; ti += 1;
        } else if pi < pat.len() && pat[pi] == '*' {
            star_idx = Some(pi); match_idx = ti; pi += 1;
        } else if let Some(si) = star_idx {
            pi = si + 1; match_idx += 1; ti = match_idx;
        } else {
            return false;
        }
    }
    while pi < pat.len() && pat[pi] == '*' { pi += 1; }
    pi == pat.len()
}

pub fn extract_explicit_diff_nets(params: Option<&Value>) -> HashSet<String> {
    let mut set = HashSet::new();
    let Some(pairs) = params.and_then(|p| p.get("diff_pairs")).and_then(Value::as_array) else {
        return set;
    };
    for pair in pairs {
        for key in ["pos", "neg"] {
            if let Some(n) = pair.get(key).and_then(Value::as_str).map(str::trim) {
                if !n.is_empty() { set.insert(n.to_ascii_uppercase()); }
            }
        }
    }
    set
}

pub fn extract_board_floors(
    base: &EngineeringConstraintsProfile,
    pro_json: Option<&Value>,
    params: Option<&Value>,
) -> BoardRuleFloors {
    let base_def = base.net_classes.first();
    let mut floors = BoardRuleFloors {
        min_track_width_mm: base_def.map(|c| c.track_width_mm.min(0.20)).unwrap_or(0.15),
        min_clearance_mm: base_def.map(|c| c.clearance_mm).unwrap_or(0.15),
        min_via_diameter_mm: base_def.map(|c| c.via_diameter_mm).unwrap_or(0.60),
        min_via_drill_mm: base_def.map(|c| c.via_drill_mm).unwrap_or(0.30),
    };
    if let Some(pro) = pro_json {
        let pos = |ptr: &str| pro.pointer(ptr).and_then(Value::as_f64).filter(|v| *v > 0.0 && v.is_finite());
        if let Some(v) = pos("/board/design_settings/rules/min_track_width") {
            floors.min_track_width_mm = floors.min_track_width_mm.max(v);
        }
        if let Some(v) = pos("/board/design_settings/rules/min_clearance") {
            floors.min_clearance_mm = floors.min_clearance_mm.max(v);
        }
        if let Some(v) = pos("/board/design_settings/rules/min_via_diameter") {
            floors.min_via_diameter_mm = floors.min_via_diameter_mm.max(v);
        }
        if let Some(v) = pos("/board/design_settings/rules/min_via_drill") {
            floors.min_via_drill_mm = floors.min_via_drill_mm.max(v);
        }
        if let Some(v) = pos("/board/design_settings/rules/min_through_hole_diameter") {
            floors.min_via_drill_mm = floors.min_via_drill_mm.max(v);
        }
    }
    if let Some(v) = params.and_then(|p| p.get("clearance_mm")).and_then(Value::as_f64) {
        if v > 0.0 && v.is_finite() { floors.min_clearance_mm = floors.min_clearance_mm.max(v); }
    }
    floors
}

/// Losslessly merges `.kicad_pro` net classes/patterns and caller `params` overrides with ARC's
/// `EngineeringConstraintsProfile`. Existing project/user classes always take priority on name
/// collision; missing ARC standard classes are added cleanly and clamped to board DFM floors.
pub fn merge_profile_with_kicad_pro(
    base: &EngineeringConstraintsProfile,
    pro_json: Option<&Value>,
    params: Option<&Value>,
) -> EngineeringConstraintsProfile {
    let floors = extract_board_floors(base, pro_json, params);
    let mut merged = base.clone();
    let mut by_name: HashMap<String, usize> = merged
        .net_classes
        .iter()
        .enumerate()
        .map(|(i, nc)| (nc.name.to_ascii_uppercase(), i))
        .collect();

    let mut pro_patterns: HashMap<String, Vec<String>> = HashMap::new();
    if let Some(pro) = pro_json {
        for ptr in ["/net_settings/netclass_patterns", "/board/design_settings/netclass_patterns"] {
            if let Some(arr) = pro.pointer(ptr).and_then(Value::as_array) {
                for entry in arr {
                    let pat = entry.get("pattern").and_then(Value::as_str).map(str::trim).unwrap_or("");
                    let cls = entry.get("netclass").and_then(Value::as_str).map(str::trim).unwrap_or("");
                    if !pat.is_empty() && !cls.is_empty() {
                        let list = pro_patterns.entry(cls.to_ascii_uppercase()).or_default();
                        if !list.iter().any(|p| p.eq_ignore_ascii_case(pat)) {
                            list.push(pat.to_string());
                        }
                    }
                }
            }
        }
    }

    if let Some(classes) = pro_json.and_then(|p| p.pointer("/net_settings/classes")).and_then(Value::as_array) {
        for cls in classes {
            let Some(name) = cls.get("name").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) else {
                continue;
            };
            let key = name.to_ascii_uppercase();
            let pos_f64 = |k: &str| cls.get(k).and_then(Value::as_f64).filter(|v| *v > 0.0 && v.is_finite());
            let (tw, clr, vd, vdr, dpw, dpg) = (
                pos_f64("track_width"), pos_f64("clearance"), pos_f64("via_diameter"),
                pos_f64("via_drill"), pos_f64("diff_pair_width"), pos_f64("diff_pair_gap"),
            );
            let is_diff_class_key = key.contains("DIFF") || key.contains("USB") || key.contains("LVDS") || key.contains("ETH") || key.contains("HDMI");
            if let Some(&idx) = by_name.get(&key) {
                let t = &mut merged.net_classes[idx];
                if let Some(v) = tw { t.track_width_mm = v; }
                if let Some(v) = clr { t.clearance_mm = v; }
                if let Some(v) = vd { t.via_diameter_mm = v; }
                if let Some(v) = vdr { t.via_drill_mm = v; }
                if is_diff_class_key || t.diff_pair_gap_mm.is_some() {
                    if let Some(v) = dpw { t.diff_pair_width_mm = Some(v); }
                    if let Some(v) = dpg { t.diff_pair_gap_mm = Some(v); }
                }
                if let Some(extra) = pro_patterns.get(&key) {
                    for p in extra {
                        if !t.assigned_net_patterns.iter().any(|x| x.eq_ignore_ascii_case(p)) {
                            t.assigned_net_patterns.push(p.clone());
                        }
                    }
                }
            } else {
                by_name.insert(key.clone(), merged.net_classes.len());
                merged.net_classes.push(NetClassConstraint {
                    name: name.to_string(),
                    description: format!("Project custom net class '{}'", name),
                    track_width_mm: tw.unwrap_or(floors.min_track_width_mm.max(0.20)),
                    clearance_mm: clr.unwrap_or(floors.min_clearance_mm),
                    via_diameter_mm: vd.unwrap_or(floors.min_via_diameter_mm),
                    via_drill_mm: vdr.unwrap_or(floors.min_via_drill_mm),
                    diff_pair_width_mm: is_diff_class_key.then_some(dpw).flatten(),
                    diff_pair_gap_mm: is_diff_class_key.then_some(dpg).flatten(),
                    diff_pair_max_skew_mm: is_diff_class_key.then(|| dpg.map(|_| 0.15)).flatten(),
                    max_current_amps: 1.0,
                    max_voltage_volts: 24.0,
                    assigned_net_patterns: pro_patterns.get(&key).cloned().unwrap_or_default(),
                });
            }
        }
    }

    if let Some(p) = params {
        let sig_w = p.get("signal_width_mm").or_else(|| p.get("track_width_mm"))
            .and_then(Value::as_f64).filter(|v| *v > 0.0 && v.is_finite());
        let pwr_w = p.get("power_width_mm").or_else(|| p.get("power_track_width_mm"))
            .and_then(Value::as_f64).filter(|v| *v > 0.0 && v.is_finite());
        if let (Some(sw), Some(&idx)) = (sig_w, by_name.get("DEFAULT")) {
            merged.net_classes[idx].track_width_mm = sw;
        }
        if let (Some(pw), Some(&idx)) = (pwr_w, by_name.get("POWER_RAIL")) {
            merged.net_classes[idx].track_width_mm = pw;
        }
    }

    for nc in &mut merged.net_classes {
        nc.track_width_mm = round3(nc.track_width_mm.max(floors.min_track_width_mm));
        nc.clearance_mm = round3(nc.clearance_mm.max(floors.min_clearance_mm));
        nc.via_diameter_mm = round3(nc.via_diameter_mm.max(floors.min_via_diameter_mm));
        nc.via_drill_mm = round3(nc.via_drill_mm.max(floors.min_via_drill_mm));
        if let Some(w) = nc.diff_pair_width_mm {
            nc.diff_pair_width_mm = Some(round3(w.max(floors.min_track_width_mm)));
        }
    }
    merged
}

pub(crate) fn class_priority(nc: &NetClassConstraint) -> u8 {
    let n = nc.name.as_str();
    if n.eq_ignore_ascii_case(CLASS_HIGH_VOLTAGE) { 1 }
    else if n.eq_ignore_ascii_case(CLASS_USB_DIFF_90R) { 2 }
    else if n.eq_ignore_ascii_case(CLASS_POWER_HIGH_CURRENT) { 3 }
    else if n.eq_ignore_ascii_case(CLASS_POWER_RAIL) { 4 }
    else if n.eq_ignore_ascii_case(CLASS_POWER_FINE_PITCH) { 5 }
    else if n.eq_ignore_ascii_case(CLASS_DEFAULT) { 9 }
    else { 0 } // User-defined custom classes always evaluate before built-ins
}

/// Resolves the highest-priority `NetClassConstraint` for a net name.
pub fn resolve_net_class_for_name<'a>(
    net_name: &str,
    profile: &'a EngineeringConstraintsProfile,
    explicit_assignments: &HashMap<String, String>,
    explicit_diff_nets: &HashSet<String>,
) -> &'a NetClassConstraint {
    let name_trim = net_name.trim();
    if let Some(assigned) = explicit_assignments.get(name_trim).or_else(|| {
        explicit_assignments.iter().find(|(k, _)| k.eq_ignore_ascii_case(name_trim)).map(|(_, v)| v)
    }) {
        if let Some(nc) = profile.net_classes.iter().find(|c| c.name.eq_ignore_ascii_case(assigned)) {
            return nc;
        }
    }
    if explicit_diff_nets.contains(&name_trim.to_ascii_uppercase()) {
        if let Some(nc) = profile.net_classes.iter().find(|c| {
            c.name.eq_ignore_ascii_case(CLASS_USB_DIFF_90R) || c.diff_pair_gap_mm.is_some()
        }) {
            return nc;
        }
    }
    let mut ranked: Vec<&NetClassConstraint> = profile
        .net_classes
        .iter()
        .filter(|c| !c.name.eq_ignore_ascii_case(CLASS_DEFAULT))
        .collect();
    ranked.sort_by_key(|c| class_priority(c));
    for nc in ranked {
        if nc.assigned_net_patterns.iter().any(|p| p != "*" && wildcard_matches(p, name_trim)) {
            return nc;
        }
    }
    profile
        .net_classes
        .iter()
        .find(|c| c.name.eq_ignore_ascii_case(CLASS_DEFAULT))
        .unwrap_or(&profile.net_classes[0])
}

fn pad_is_copper(pad: &crate::pcb::model::PadSemantic) -> bool {
    pad.layers.is_empty() || pad.layers.iter().any(|l| l.ends_with(".Cu") || l == "*.Cu")
}

fn pad_half_extents(pad: &crate::pcb::model::PadSemantic) -> (f64, f64) {
    let rad = pad.rotation.to_radians();
    let (c, s) = (rad.cos().abs(), rad.sin().abs());
    (0.5 * (pad.width * c + pad.height * s), 0.5 * (pad.width * s + pad.height * c))
}

fn pad_edge_gap_world_mm(
    fp: &crate::pcb::model::FootprintSemantic,
    a: &crate::pcb::model::PadSemantic,
    b: &crate::pcb::model::PadSemantic,
) -> f64 {
    let ca = fp.world_pad_center(a);
    let cb = fp.world_pad_center(b);
    let (hwa, hha) = pad_half_extents(a);
    let (hwb, hhb) = pad_half_extents(b);
    let dx = ((ca.x - cb.x).abs() - (hwa + hwb)).max(0.0);
    let dy = ((ca.y - cb.y).abs() - (hha + hhb)).max(0.0);
    dx.hypot(dy)
}

/// Returns the tightest edge-to-edge copper gap between different-net pads across all footprints on the board.
pub fn board_min_copper_pad_edge_gap_mm(board: &PcbSemanticModel) -> f64 {
    let mut best = f64::INFINITY;
    for fp in &board.footprints {
        for (i, a) in fp.pads.iter().enumerate() {
            if !pad_is_copper(a) { continue; }
            for (_j, b) in fp.pads.iter().enumerate().skip(i + 1) {
                if !pad_is_copper(b) { continue; }
                if a.net_id != 0 && a.net_id == b.net_id { continue; }
                let g = pad_edge_gap_world_mm(fp, a, b);
                if g > 1e-4 && g < best {
                    best = g;
                }
            }
        }
    }
    best
}

fn compute_net_pad_geometry(board: &PcbSemanticModel) -> HashMap<u32, (f64, f64, f64)> {
    let mut stats: HashMap<u32, (f64, f64, f64)> = HashMap::new();
    for fp in &board.footprints {
        for (i, pad) in fp.pads.iter().enumerate() {
            if pad.net_id == 0 || !pad_is_copper(pad) { continue; }
            let cp = fp.world_pad_center(pad);
            let dim = pad.width.min(pad.height).max(0.05);
            let mut min_pitch = f64::INFINITY;
            let mut min_edge_gap = f64::INFINITY;
            for (j, other) in fp.pads.iter().enumerate() {
                if i == j || other.net_id == pad.net_id || !pad_is_copper(other) { continue; }
                let co = fp.world_pad_center(other);
                let d = cp.dist(co);
                if d > 1e-4 && d < min_pitch { min_pitch = d; }
                let g = pad_edge_gap_world_mm(fp, pad, other);
                if g > 1e-4 && g < min_edge_gap { min_edge_gap = g; }
            }
            let e = stats.entry(pad.net_id).or_insert((f64::INFINITY, f64::INFINITY, f64::INFINITY));
            e.0 = e.0.min(dim);
            e.1 = e.1.min(min_pitch);
            e.2 = e.2.min(min_edge_gap);
        }
    }
    stats
}

fn extract_pro_assignments(pro_json: Option<&Value>) -> HashMap<String, String> {
    let mut map = HashMap::new();
    if let Some(obj) = pro_json.and_then(|p| p.pointer("/net_settings/netclass_assignments")).and_then(Value::as_object) {
        for (net, cls) in obj {
            if let Some(c) = cls.as_str().map(str::trim).filter(|s| !s.is_empty()) {
                map.insert(net.clone(), c.to_string());
            } else if let Some(arr) = cls.as_array() {
                if let Some(c) = arr.iter().filter_map(Value::as_str).map(str::trim).find(|s| !s.is_empty()) {
                    map.insert(net.clone(), c.to_string());
                }
            }
        }
    }
    if let Some(obj) = pro_json.and_then(|p| p.pointer("/net_settings/net_assignments")).and_then(Value::as_object) {
        for (net, cls) in obj {
            if let Some(c) = cls.as_str().map(str::trim).filter(|s| !s.is_empty()) {
                map.entry(net.clone()).or_insert_with(|| c.to_string());
            }
        }
    }
    map
}

/// Resolves exact per-net trace width, fine-pitch neck-down, clearance, and via rules for every net
/// on the board, combining ARC's `EngineeringConstraintsProfile`, `.kicad_pro`, IPC-2152, and pad geometry.
pub fn resolve_board_net_rules(
    board: &PcbSemanticModel,
    profile: &EngineeringConstraintsProfile,
    pro_json: Option<&Value>,
    explicit_diff_nets: &HashSet<String>,
) -> HashMap<u32, ResolvedNetRule> {
    let assignments = extract_pro_assignments(pro_json);
    let pad_geom = compute_net_pad_geometry(board);
    let floors = extract_board_floors(profile, pro_json, None);
    let mut out = HashMap::new();

    for (&net_id, net) in &board.nets {
        if net_id == 0 || net.name.trim().is_empty() { continue; }
        let nc = resolve_net_class_for_name(&net.name, profile, &assignments, explicit_diff_nets);
        let is_hv = nc.name.eq_ignore_ascii_case(CLASS_HIGH_VOLTAGE) || nc.max_voltage_volts >= 60.0;
        let is_diff = nc.name.eq_ignore_ascii_case(CLASS_USB_DIFF_90R)
            || nc.name.to_ascii_uppercase().contains("DIFF")
            || explicit_diff_nets.contains(&net.name.trim().to_ascii_uppercase());
        let is_power = !is_hv && !is_diff && (
            nc.name.eq_ignore_ascii_case(CLASS_POWER_RAIL)
            || nc.name.eq_ignore_ascii_case(CLASS_POWER_HIGH_CURRENT)
            || nc.name.eq_ignore_ascii_case(CLASS_POWER_FINE_PITCH)
            || nc.max_current_amps >= 1.5
        );

        let mut target_w = nc.track_width_mm;
        if is_power {
            let u = net.name.to_ascii_uppercase();
            let req_amps = if u.contains("BUCK_SW") || u.contains("VBUS") || u.contains("MOTOR") {
                1.8
            } else if u.contains("3V3") || u.contains("5V") || u.contains("12V") || u.contains("24V") {
                1.2
            } else {
                0.0
            };
            if req_amps > 0.0 {
                let ipc_min = EngineeringConstraintsProfile::calc_ipc2152_min_width_mm(req_amps, 0.035, 20.0, false);
                target_w = target_w.max(ipc_min);
            }
        }

        let (min_pad_dim, min_pitch, min_edge_gap) = pad_geom
            .get(&net_id)
            .copied()
            .unwrap_or((f64::INFINITY, f64::INFINITY, f64::INFINITY));
        let base_clr = nc.clearance_mm.max(floors.min_clearance_mm);
        // If a footprint's physical pad-to-pad or pad-to-thermal-pad edge gap is tighter than
        // the netclass clearance (e.g. 0.5mm-pitch QFN-48 with 0.20mm pad-to-EP gap), adapt the
        // effective clearance down to stay strictly manufacturable (>= 0.127mm) without locking out pins.
        let eff_clr = if min_edge_gap.is_finite() && min_edge_gap < base_clr + 0.025 {
            (min_edge_gap - 0.05).clamp(0.15, base_clr)
        } else {
            base_clr
        };
        // Geometric max track width that can exit a pad of width `min_pad_dim` at center-to-center
        // `min_pitch` without violating `eff_clr` against the nearest neighboring different-net pad.
        let max_clearance_safe_w = if min_pitch.is_finite() && min_pad_dim.is_finite() {
            2.0 * (min_pitch - eff_clr - 0.5 * min_pad_dim)
        } else {
            f64::INFINITY
        };
        let min_safe_floor = floors.min_track_width_mm.max(0.20);
        let ultra_fine_pitch = is_power
            && target_w > min_safe_floor
            && (max_clearance_safe_w < target_w + 0.05
                || (min_pad_dim < 0.65 && min_pitch < 1.30)
                || (min_edge_gap.is_finite() && min_edge_gap < 0.30));
        let needs_neckdown = min_pad_dim < 0.55 && target_w > min_safe_floor;
        let neck_w = if ultra_fine_pitch {
            max_clearance_safe_w
                .min(min_pad_dim.max(min_safe_floor))
                .clamp(floors.min_track_width_mm, 0.30)
        } else if needs_neckdown {
            target_w.min(0.25).max(floors.min_track_width_mm)
        } else {
            target_w
        };

        let explicit_non_power = assignments.get(&net.name).map_or(false, |c| {
            !c.eq_ignore_ascii_case(CLASS_POWER_RAIL)
                && !c.eq_ignore_ascii_case(CLASS_POWER_HIGH_CURRENT)
                && !c.eq_ignore_ascii_case(CLASS_POWER_FINE_PITCH)
        });
        let effective_class = if ultra_fine_pitch && !explicit_non_power {
            CLASS_POWER_FINE_PITCH.to_string()
        } else {
            nc.name.clone()
        };

        out.insert(net_id, ResolvedNetRule {
            net_id,
            net_name: net.name.clone(),
            class_name: effective_class,
            track_width_mm: round3(target_w.max(floors.min_track_width_mm)),
            neckdown_width_mm: round3(neck_w),
            clearance_mm: round3(eff_clr),
            via_diameter_mm: round3(if ultra_fine_pitch {
                nc.via_diameter_mm.min(0.55).max(floors.min_via_diameter_mm)
            } else {
                nc.via_diameter_mm.max(floors.min_via_diameter_mm)
            }),
            via_drill_mm: round3(if ultra_fine_pitch {
                nc.via_drill_mm.min(0.30).max(floors.min_via_drill_mm)
            } else {
                nc.via_drill_mm.max(floors.min_via_drill_mm)
            }),
            diff_pair_width_mm: nc.diff_pair_width_mm,
            diff_pair_gap_mm: nc.diff_pair_gap_mm,
            diff_pair_max_skew_mm: nc.diff_pair_max_skew_mm,
            max_current_amps: nc.max_current_amps,
            is_power,
            is_diff_pair: is_diff,
            is_high_voltage: is_hv,
            fine_pitch_necked: ultra_fine_pitch || needs_neckdown,
        });
    }
    out
}

pub fn build_default_profile() -> EngineeringConstraintsProfile {
    let stackup = BoardStackupConfig::canonical_4_layer_jlc7628();
    EngineeringConstraintsProfile::standard_production_profile(&stackup)
}

pub(crate) fn round3(v: f64) -> f64 {
    (v * 1000.0).round() / 1000.0
}

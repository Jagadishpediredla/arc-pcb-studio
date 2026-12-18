use std::collections::{HashMap, HashSet};

use kisi_pi::board::Board;
use kisi_pi::geom::BBox;
use kisi_pi::losses::CompLoss;
use kisi_pi::pi::{
    is_ground_name, power_nets, voltage_from_name, LoadSpec, RailSetup, SourceSpec,
};

use super::power_thermal_types::RailOverrideInput;

pub(super) fn r2(v: f64) -> f64 {
    (v * 100.0).round() / 100.0 + 0.0
}

pub(super) fn r3(v: f64) -> f64 {
    (v * 1000.0).round() / 1000.0 + 0.0
}

pub(super) fn footprint_center(board: &Board, refdes: &str) -> Option<[f64; 2]> {
    let idx = board.footprints.iter().position(|f| f.reference == refdes)?;
    let mut bb = BBox::empty();
    for pad in board.pads.iter().filter(|p| p.fp as usize == idx) {
        bb.add(pad.at);
    }
    if bb.is_valid() {
        Some([(bb.min[0] + bb.max[0]) * 0.5, (bb.min[1] + bb.max[1]) * 0.5])
    } else {
        Some(board.footprints[idx].at)
    }
}

fn infer_rail_voltage(net_name: &str) -> Option<f64> {
    if let Some(v) = voltage_from_name(net_name) {
        return Some(v.abs().max(0.5));
    }
    let up = net_name.trim().to_uppercase();
    if up.contains("VBUS") || up.contains("5V") {
        Some(5.0)
    } else if up.contains("VBAT") || up.contains("LIPO") {
        Some(3.7)
    } else if up.contains("VCC") || up.contains("VDD") || up.contains("3V3") {
        Some(3.3)
    } else if up.contains("VIN") || up.contains("12V") {
        Some(12.0)
    } else {
        None
    }
}

fn default_load_for_rail(voltage: f64, net_name: &str) -> f64 {
    let up = net_name.to_uppercase();
    if up.contains("VBUS") || voltage >= 4.8 {
        0.75
    } else if voltage >= 3.0 {
        0.45
    } else {
        0.25
    }
}

fn is_passive_ref(refdes: &str) -> bool {
    let up = refdes.trim().to_uppercase();
    up.starts_with('C')
        || up.starts_with('R')
        || up.starts_with('L')
        || up.starts_with("FB")
        || up.starts_with("TP")
        || up.starts_with("FID")
        || up.starts_with('H')
}

fn source_score(refdes: &str, value: &str, net_name: &str) -> i32 {
    let r = refdes.trim().to_uppercase();
    let v = value.trim().to_uppercase();
    let n = net_name.trim().to_uppercase();
    let is_reg = v.contains("1117")
        || v.contains("LDO")
        || v.contains("BUCK")
        || v.contains("TPS")
        || v.contains("AP2112")
        || v.contains("ME6211")
        || v.contains("XC6206")
        || v.contains("SY8")
        || v.contains("MP158")
        || v.contains("LM")
        || v.contains("REG");
    let is_conn = r.starts_with('J')
        || r.starts_with("USB")
        || r.starts_with("PWR")
        || r.starts_with('X')
        || v.contains("USB")
        || v.contains("CONN");
    let is_vbus = n.contains("VBUS") || n.contains("VIN") || n.contains("5V");

    if is_vbus {
        if is_conn {
            100
        } else if is_reg {
            60
        } else if r.starts_with('F') || r.starts_with('D') {
            45
        } else if r.starts_with('U') {
            30
        } else {
            10
        }
    } else if is_reg {
        100
    } else if is_conn {
        80
    } else if r.starts_with('U') {
        40
    } else if !is_passive_ref(&r) {
        20
    } else {
        1
    }
}

pub(super) fn build_inferred_setups(
    board: &Board,
    overrides: &[RailOverrideInput],
) -> (Vec<RailSetup>, Vec<CompLoss>, Vec<String>) {
    let mut warnings = Vec::new();
    let mut setups = Vec::new();
    let mut comp_losses: HashMap<String, CompLoss> = HashMap::new();

    // Group footprints attached to each net id
    let mut net_fps: HashMap<u32, Vec<usize>> = HashMap::new();
    for pad in &board.pads {
        if pad.net == 0 {
            continue;
        }
        let fi = pad.fp as usize;
        if fi >= board.footprints.len() || board.footprints[fi].dnp {
            continue;
        }
        let entry = net_fps.entry(pad.net).or_default();
        if !entry.contains(&fi) {
            entry.push(fi);
        }
    }

    let pnets = power_nets(board);
    let mut candidate_nets: Vec<(u32, String, f64)> = Vec::new();
    let mut seen_nets = HashSet::new();
    for pn in pnets {
        if pn.ground {
            continue;
        }
        let v = pn.voltage.map(|x| x.abs()).or_else(|| infer_rail_voltage(&pn.name));
        if let Some(volt) = v {
            seen_nets.insert(pn.net);
            candidate_nets.push((pn.net, pn.name, volt));
        }
    }
    for (idx, name) in board.nets.iter().enumerate() {
        let id = idx as u32;
        if id == 0 || seen_nets.contains(&id) || is_ground_name(name) {
            continue;
        }
        if let Some(volt) = infer_rail_voltage(name) {
            if net_fps.get(&id).is_some_and(|v| v.len() >= 2) {
                seen_nets.insert(id);
                candidate_nets.push((id, name.clone(), volt));
            }
        }
    }

    // Track primary source & active loads for optional ground return synthesis
    let mut ground_sources: Vec<String> = Vec::new();
    let mut ground_load_currents: HashMap<String, f64> = HashMap::new();

    for (net_id, net_name, voltage) in candidate_nets.into_iter().take(6) {
        let Some(fps) = net_fps.get(&net_id) else {
            continue;
        };
        if fps.len() < 2 {
            continue;
        }

        let ov = overrides.iter().find(|o| o.net.eq_ignore_ascii_case(&net_name));
        let mut ranked: Vec<(i32, usize)> = fps
            .iter()
            .map(|&fi| {
                let fp = &board.footprints[fi];
                (source_score(&fp.reference, &fp.value, &net_name), fi)
            })
            .collect();
        ranked.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| board.footprints[a.1].reference.cmp(&board.footprints[b.1].reference)));

        let src_fi = ov
            .and_then(|o| o.source_ref.as_deref())
            .and_then(|sr| fps.iter().copied().find(|&fi| board.footprints[fi].reference.eq_ignore_ascii_case(sr)))
            .unwrap_or(ranked[0].1);

        let src_ref = board.footprints[src_fi].reference.clone();
        if !ground_sources.contains(&src_ref) {
            ground_sources.push(src_ref.clone());
        }

        let mut load_fis: Vec<usize> = fps
            .iter()
            .copied()
            .filter(|&fi| fi != src_fi && !is_passive_ref(&board.footprints[fi].reference))
            .collect();
        if load_fis.is_empty() {
            load_fis = fps.iter().copied().filter(|&fi| fi != src_fi).collect();
        }
        if load_fis.is_empty() {
            continue;
        }

        let total_a = ov
            .and_then(|o| o.total_load_a)
            .filter(|&x| x.is_finite() && x > 0.001)
            .unwrap_or_else(|| default_load_for_rail(voltage, &net_name));

        // Weight U* / active ICs higher than misc diodes/resistors
        let weights: Vec<f64> = load_fis
            .iter()
            .map(|&fi| {
                let r = board.footprints[fi].reference.to_uppercase();
                if r.starts_with('U') {
                    3.0
                } else if r.starts_with('M') || r.starts_with('Q') {
                    2.0
                } else if r.starts_with('D') {
                    1.2
                } else {
                    0.5
                }
            })
            .collect();
        let w_sum: f64 = weights.iter().sum::<f64>().max(1e-6);

        let mut loads = Vec::new();
        for (i, &fi) in load_fis.iter().enumerate() {
            let fp = &board.footprints[fi];
            let current = total_a * (weights[i] / w_sum);
            loads.push(LoadSpec {
                refdes: fp.reference.clone(),
                current,
                pads: Vec::new(),
                origin: "inferred".into(),
            });
            *ground_load_currents.entry(fp.reference.clone()).or_insert(0.0) += current;

            let heat_w = (voltage * current * 0.45).clamp(0.02, 2.5);
            let at = footprint_center(board, &fp.reference);
            comp_losses
                .entry(fp.reference.clone())
                .and_modify(|c| c.w += heat_w)
                .or_insert_with(|| CompLoss {
                    refdes: fp.reference.clone(),
                    part: fp.part_label(),
                    w: heat_w,
                    role: "load".into(),
                    at,
                });
        }

        // Account for regulator dissipation if source is a regulator (U*)
        if board.footprints[src_fi].reference.to_uppercase().starts_with('U') {
            let drop_v = if voltage < 4.5 { 5.0 - voltage } else { 0.8 };
            let reg_heat = (drop_v * total_a * 0.65).clamp(0.05, 3.0);
            let fp = &board.footprints[src_fi];
            let at = footprint_center(board, &fp.reference);
            comp_losses
                .entry(fp.reference.clone())
                .and_modify(|c| c.w += reg_heat)
                .or_insert_with(|| CompLoss {
                    refdes: fp.reference.clone(),
                    part: fp.part_label(),
                    w: reg_heat,
                    role: "regulator".into(),
                    at,
                });
        }

        setups.push(RailSetup {
            net: net_name,
            voltage,
            sources: vec![SourceSpec { refdes: src_ref, pads: Vec::new() }],
            loads,
            ground: false,
        });
    }

    // Add primary ground return rail if a GND net exists with valid pads
    if !setups.is_empty() {
        if let Some((g_id, g_name)) = board
            .nets
            .iter()
            .enumerate()
            .skip(1)
            .find(|(id, name)| is_ground_name(name) && net_fps.get(&(*id as u32)).is_some_and(|v| v.len() >= 2))
        {
            let g_fps = &net_fps[&(g_id as u32)];
            let g_ov = overrides.iter().find(|o| o.net.eq_ignore_ascii_case(g_name));
            let src_ref = g_ov
                .and_then(|o| o.source_ref.clone())
                .filter(|sr| g_fps.iter().any(|&fi| board.footprints[fi].reference.eq_ignore_ascii_case(sr)))
                .or_else(|| {
                    ground_sources
                        .into_iter()
                        .find(|sr| g_fps.iter().any(|&fi| board.footprints[fi].reference == *sr))
                });

            if let Some(src) = src_ref {
                let loads: Vec<LoadSpec> = g_fps
                    .iter()
                    .filter_map(|&fi| {
                        let refdes = &board.footprints[fi].reference;
                        if refdes == &src {
                            return None;
                        }
                        let cur = ground_load_currents.get(refdes).copied().unwrap_or(0.0);
                        if cur <= 1e-4 {
                            return None;
                        }
                        Some(LoadSpec {
                            refdes: refdes.clone(),
                            current: -cur,
                            pads: Vec::new(),
                            origin: "return".into(),
                        })
                    })
                    .collect();

                if !loads.is_empty() {
                    setups.push(RailSetup {
                        net: g_name.clone(),
                        voltage: 0.0,
                        sources: vec![SourceSpec { refdes: src, pads: Vec::new() }],
                        loads,
                        ground: true,
                    });
                }
            }
        }
    }

    if setups.is_empty() {
        warnings.push("No power rails with >=2 connected parts found; thermal solve uses board copper only.".into());
    }
    (setups, comp_losses.into_values().collect(), warnings)
}

pub(super) fn apply_overrides_to_setups(setups: &mut [RailSetup], overrides: &[RailOverrideInput]) -> bool {
    let mut changed = false;
    for s in setups.iter_mut() {
        let Some(ov) = overrides.iter().find(|o| o.net.eq_ignore_ascii_case(&s.net)) else {
            continue;
        };
        if let Some(sr) = ov.source_ref.as_deref() {
            if !sr.trim().is_empty() {
                s.sources = vec![SourceSpec { refdes: sr.trim().to_string(), pads: Vec::new() }];
                changed = true;
            }
        }
        if let Some(target_a) = ov.total_load_a {
            if target_a.is_finite() && target_a > 0.001 && !s.loads.is_empty() {
                let cur_sum: f64 = s.loads.iter().map(|l| l.current.abs()).sum();
                if cur_sum > 1e-6 {
                    let ratio = target_a / cur_sum;
                    for l in &mut s.loads {
                        l.current *= ratio;
                    }
                } else {
                    let each = if s.ground { -target_a } else { target_a } / s.loads.len() as f64;
                    for l in &mut s.loads {
                        l.current = each;
                    }
                }
                changed = true;
            }
        }
    }
    changed
}


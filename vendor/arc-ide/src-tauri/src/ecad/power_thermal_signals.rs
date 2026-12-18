use std::collections::{HashMap, HashSet};

use kisi_pi::board::Board;
use kisi_pi::pi::is_ground_name;

use super::power_thermal_infer::{footprint_center, r2, r3};
use super::power_thermal_crosstalk::detect_diff_and_crosstalk;
use super::power_thermal_types::{
    SimCrosstalkPair, SimDiffPairSummary, SimSignalNetSummary, SimSignalSegment,
};

const MAX_SIGNAL_NETS: usize = 120;
const MAX_SEGMENTS_PER_NET: usize = 320;

fn is_connector_fp(reference: &str, value: &str, lib: &str) -> bool {
    let r = reference.trim().to_uppercase();
    let v = value.trim().to_uppercase();
    let l = lib.trim().to_uppercase();
    r.starts_with('J')
        || r.starts_with('P')
        || r.starts_with("CN")
        || r.starts_with('X')
        || r.starts_with("HDR")
        || r.starts_with("TERM")
        || r.starts_with("USB")
        || v.contains("CONN")
        || v.contains("HEADER")
        || v.contains("USB")
        || v.contains("TERMINAL")
        || l.contains("CONNECTOR")
        || l.contains("PINHEADER")
        || l.contains("TERMINALBLOCK")
}

fn is_power_like_name(name: &str) -> bool {
    let up = name.trim().to_uppercase();
    if is_ground_name(&up) {
        return true;
    }
    up.starts_with('+')
        || up.starts_with("VCC")
        || up.starts_with("VDD")
        || up.starts_with("VBUS")
        || up.starts_with("VIN")
        || up.starts_with("VBAT")
        || up.starts_with("VSYS")
        || up == "5V"
        || up == "3V3"
        || up == "3.3V"
        || up == "12V"
}

fn has_any(hay: &str, needles: &[&str]) -> bool {
    needles.iter().any(|n| hay.contains(n))
}

fn classify_signal(net_name: &str, pin_funcs: &[String], touches_connector: bool) -> (&'static str, &'static str) {
    let mut tokens = net_name.trim().to_uppercase();
    for pf in pin_funcs {
        let up = pf.trim().to_uppercase();
        if !up.is_empty() && up != "~" {
            tokens.push(' ');
            tokens.push_str(&up);
        }
    }
    if has_any(&tokens, &["USB", "D_P", "D_N", "DP", "DM", "D+", "D-", "CC1", "CC2"]) {
        return ("comm", "USB");
    }
    if has_any(&tokens, &["I2C", "SDA", "SCL", "TWI"]) {
        return ("comm", "I2C");
    }
    if has_any(&tokens, &["SPI", "MOSI", "MISO", "SCLK", "SCK", "QSPI", "SDIO", "_CS"]) || tokens.ends_with("CS") {
        return ("comm", "SPI");
    }
    if has_any(&tokens, &["UART", "USART", "TXD", "RXD", "_TX", "_RX", "RS485", "RS232"]) || tokens.starts_with("TX") || tokens.starts_with("RX") {
        return ("comm", "UART");
    }
    if has_any(&tokens, &["CANH", "CANL", "CAN_H", "CAN_L", "CAN_"]) {
        return ("comm", "CAN");
    }
    if has_any(&tokens, &["I2S", "MCLK", "BCLK", "LRCLK"]) {
        return ("comm", "I2S");
    }
    if has_any(&tokens, &["CLK", "XTAL", "OSC", "SWCLK", "SWDIO", "SWD", "JTAG", "TCK", "TMS"]) {
        return ("comm", "Clock");
    }
    if has_any(&tokens, &["ADC", "DAC", "AIN", "SENSE", "VREF", "NTC", "THERM", "TEMP", "MIC", "ANALOG", "SHUNT"]) {
        let proto = if has_any(&tokens, &["ADC", "AIN"]) {
            "ADC"
        } else if has_any(&tokens, &["SENSE", "NTC", "TEMP"]) {
            "Sense"
        } else {
            "Analog"
        };
        return ("analog", proto);
    }
    if touches_connector {
        return ("connector", "Connector");
    }
    if has_any(&tokens, &["RST", "EN", "INT", "BTN", "SW", "BUZZ", "LED", "WS2812", "PWM", "MODE"]) {
        return ("digital", "Control");
    }
    ("digital", "GPIO")
}

pub(super) fn nearest_ref_plane(board: &Board, layer_idx: usize) -> Option<(usize, f64, f64)> {
    let su = board.stackup();
    let n = su.copper.len();
    if n < 2 || su.dielectrics.len() + 1 < n || layer_idx >= n {
        return None;
    }
    let plane_layers: Vec<bool> = (0..n)
        .map(|li| {
            board.zones.iter().any(|z| {
                z.layer as usize == li
                    && (board.plane_net.get(z.net as usize).copied().unwrap_or(false)
                        || is_ground_name(board.net_name(z.net)))
            })
        })
        .collect();

    let mut best_plane: Option<(usize, f64, f64)> = None;
    for j in 0..n {
        if j == layer_idx || !plane_layers[j] {
            continue;
        }
        let h = su.gap_between(layer_idx, j);
        let er = su.er_between(layer_idx, j);
        if h > 0.0 && best_plane.map_or(true, |b| h < b.1) {
            best_plane = Some((j, h, er));
        }
    }
    if best_plane.is_some() {
        return best_plane;
    }
    // Fall back to adjacent copper layer geometry if explicit plane zones were not poured yet
    let adj = if layer_idx + 1 < n {
        layer_idx + 1
    } else {
        layer_idx.saturating_sub(1)
    };
    if adj != layer_idx {
        let h = su.gap_between(layer_idx, adj);
        let er = su.er_between(layer_idx, adj);
        if h > 0.0 {
            return Some((adj, h, er));
        }
    }
    None
}

fn calc_z0_and_er_eff(board: &Board, layer_idx: usize, width_mm: f64) -> Option<(f64, f64, bool)> {
    let su = board.stackup();
    let n = su.copper.len();
    if n < 2 || su.dielectrics.len() + 1 < n || layer_idx >= n {
        return None;
    }
    let has_explicit_plane = board.zones.iter().any(|z| {
        z.layer as usize != layer_idx
            && (board.plane_net.get(z.net as usize).copied().unwrap_or(false)
                || is_ground_name(board.net_name(z.net)))
    });
    let (_, h, er) = nearest_ref_plane(board, layer_idx)?;
    let t = su.copper.get(layer_idx).map(|c| c.thickness).unwrap_or(0.035).max(0.008);
    let w = width_mm.max(0.05);
    let is_outer = layer_idx == 0 || layer_idx + 1 == n;

    if is_outer {
        let w_eff = w + (1.25 * t / std::f64::consts::PI) * (1.0 + (2.0 * h / t).ln().max(0.0));
        let ratio = (12.0 * h / w_eff.max(0.02)).max(0.01);
        let er_eff = 0.5 * (er + 1.0) + 0.5 * (er - 1.0) / (1.0 + ratio).sqrt();
        let arg = ((5.98 * h) / (0.8 * w + t)).max(1.05);
        let z0 = (87.0 / (er + 1.41).sqrt()) * arg.ln();
        Some((z0.clamp(18.0, 180.0), er_eff.max(1.0), has_explicit_plane))
    } else {
        let h_above = if layer_idx > 0 { su.gap_between(layer_idx - 1, layer_idx) } else { h };
        let h_below = if layer_idx + 1 < n { su.gap_between(layer_idx, layer_idx + 1) } else { h };
        let b = (h_above + h_below + t).max(0.08);
        let arg = ((1.9 * b) / (0.8 * w + t)).max(1.05);
        let z0 = (60.0 / er.sqrt()) * arg.ln();
        Some((z0.clamp(15.0, 150.0), er.max(1.0), has_explicit_plane))
    }
}

fn orient_segments_from_driver(segs: &mut Vec<SimSignalSegment>, origin: Option<[f64; 2]>) {
    let Some(org) = origin else { return };
    if segs.is_empty() {
        return;
    }
    let mut remaining = std::mem::take(segs);
    let mut ordered = Vec::with_capacity(remaining.len());
    let mut frontier: Vec<[f64; 2]> = vec![org];

    while !remaining.is_empty() {
        let mut best_i = 0usize;
        let mut best_d2 = f64::INFINITY;
        let mut flip = false;
        for (idx, s) in remaining.iter().enumerate() {
            for &pt in &frontier {
                let da = (s.x1 - pt[0]).powi(2) + (s.y1 - pt[1]).powi(2);
                if da < best_d2 {
                    best_d2 = da;
                    best_i = idx;
                    flip = false;
                }
                let db = (s.x2 - pt[0]).powi(2) + (s.y2 - pt[1]).powi(2);
                if db < best_d2 {
                    best_d2 = db;
                    best_i = idx;
                    flip = true;
                }
            }
        }
        let mut chosen = remaining.swap_remove(best_i);
        if flip {
            std::mem::swap(&mut chosen.x1, &mut chosen.x2);
            std::mem::swap(&mut chosen.y1, &mut chosen.y2);
        }
        frontier.push([chosen.x2, chosen.y2]);
        if frontier.len() > 24 {
            frontier.remove(0);
        }
        ordered.push(chosen);
    }
    *segs = ordered;
}

pub(super) fn analyze_board_signals(
    board: &Board,
    power_rail_nets: &HashSet<String>,
) -> (
    Vec<SimSignalNetSummary>,
    Vec<SimDiffPairSummary>,
    Vec<SimCrosstalkPair>,
) {
    let su = board.stackup();
    let lname = |l: u16| -> String {
        su.copper
            .get(l as usize)
            .map(|c| c.name.clone())
            .unwrap_or_else(|| format!("Layer{l}"))
    };

    // Map footprint index -> attached power net for pull-up detection
    let mut fp_nets: HashMap<u32, Vec<u32>> = HashMap::new();
    let mut net_pads: HashMap<u32, Vec<&kisi_pi::board::Pad>> = HashMap::new();
    for pad in &board.pads {
        if pad.net == 0 {
            continue;
        }
        let fi = pad.fp as usize;
        if fi >= board.footprints.len() || board.footprints[fi].dnp {
            continue;
        }
        fp_nets.entry(pad.fp).or_default().push(pad.net);
        net_pads.entry(pad.net).or_default().push(pad);
    }

    let mut signals: Vec<SimSignalNetSummary> = Vec::new();
    let mut signal_net_ids: HashSet<u32> = HashSet::new();

    for (idx, net_name) in board.nets.iter().enumerate() {
        let net_id = idx as u32;
        if net_id == 0 || net_name.trim().is_empty() {
            continue;
        }
        let norm_up = net_name.trim().to_uppercase();
        if norm_up.starts_with("UNCONNECTED-") || power_rail_nets.contains(&norm_up) || is_power_like_name(net_name) {
            continue;
        }

        let pads = net_pads.get(&net_id);
        let tracks: Vec<&kisi_pi::board::Track> = board
            .tracks
            .iter()
            .filter(|t| t.net == net_id && !t.pad)
            .collect();
        if tracks.is_empty() && pads.map_or(0, |p| p.len()) < 2 {
            continue;
        }

        let mut refs: Vec<String> = Vec::new();
        let mut pin_funcs: Vec<String> = Vec::new();
        let mut touches_connector = false;
        let mut driver_refs: Vec<String> = Vec::new();
        let mut has_pullup = false;
        let mut has_esd = false;

        if let Some(plist) = pads {
            for pad in plist {
                let fp = &board.footprints[pad.fp as usize];
                if !refs.contains(&fp.reference) {
                    refs.push(fp.reference.clone());
                }
                if !pad.pinfunction.is_empty() {
                    pin_funcs.push(pad.pinfunction.clone());
                }
                if is_connector_fp(&fp.reference, &fp.value, &fp.lib) {
                    touches_connector = true;
                }
                let ref_up = fp.reference.trim().to_uppercase();
                let val_up = fp.value.trim().to_uppercase();
                let pt_up = pad.pintype.trim().to_uppercase();
                if ref_up.starts_with('U') || ref_up.starts_with('Y') || pt_up.contains("OUTPUT") {
                    if !driver_refs.contains(&fp.reference) {
                        driver_refs.push(fp.reference.clone());
                    }
                }
                if ref_up.starts_with('D') || val_up.contains("TVS") || val_up.contains("ESD") || val_up.contains("USBLC") {
                    has_esd = true;
                }
                if ref_up.starts_with('R') {
                    if let Some(other_nets) = fp_nets.get(&pad.fp) {
                        for &on in other_nets {
                            if on != net_id && on != 0 {
                                let oname = board.net_name(on);
                                let oup = oname.trim().to_uppercase();
                                if !is_ground_name(oname)
                                    && (power_rail_nets.contains(&oup) || is_power_like_name(oname))
                                {
                                    has_pullup = true;
                                }
                            }
                        }
                    }
                }
            }
        }

        let (role, protocol) = classify_signal(net_name, &pin_funcs, touches_connector);

        let mut total_len = 0.0f64;
        let mut min_w = f64::INFINITY;
        let mut w_len_sum = 0.0f64;
        let mut r_dc = 0.0f64;
        let mut z0_len_sum = 0.0f64;
        let mut z0_weight_sum = 0.0f64;
        let mut delay_ps = 0.0f64;
        let mut any_explicit_plane = false;
        let mut layers: Vec<String> = Vec::new();
        let mut segs: Vec<SimSignalSegment> = Vec::with_capacity(tracks.len().min(MAX_SEGMENTS_PER_NET));

        for t in &tracks {
            let len = ((t.b[0] - t.a[0]).powi(2) + (t.b[1] - t.a[1]).powi(2)).sqrt();
            if len < 0.01 {
                continue;
            }
            let w = t.width.max(0.05);
            let cu_t = su
                .copper
                .get(t.layer as usize)
                .map(|c| c.thickness)
                .unwrap_or(0.035)
                .max(0.008);
            total_len += len;
            min_w = min_w.min(w);
            w_len_sum += w * len;
            r_dc += 1.724e-5 * len / (w * cu_t);

            let ln = lname(t.layer);
            if !layers.contains(&ln) {
                layers.push(ln.clone());
            }

            if let Some((z0, er_eff, exp_plane)) = calc_z0_and_er_eff(board, t.layer as usize, w) {
                z0_len_sum += z0 * len;
                z0_weight_sum += len;
                delay_ps += len * (er_eff.sqrt() / 0.299_792_458);
                if exp_plane {
                    any_explicit_plane = true;
                }
            } else {
                delay_ps += len * (3.6f64.sqrt() / 0.299_792_458);
            }

            if segs.len() < MAX_SEGMENTS_PER_NET {
                segs.push(SimSignalSegment {
                    x1: r3(t.a[0]),
                    y1: r3(t.a[1]),
                    x2: r3(t.b[0]),
                    y2: r3(t.b[1]),
                    layer_name: ln,
                    width_mm: r3(w),
                });
            }
        }

        let via_count = board.vias.iter().filter(|v| v.net == net_id).count();
        r_dc += (via_count as f64) * 0.001;

        let driver_pos = driver_refs
            .first()
            .or_else(|| refs.first())
            .and_then(|r| footprint_center(board, r));
        orient_segments_from_driver(&mut segs, driver_pos);

        let avg_w = if total_len > 0.0 { w_len_sum / total_len } else { 0.0 };
        let z0_opt = (z0_weight_sum > 0.0).then(|| r2(z0_len_sum / z0_weight_sum));

        let mut checks: Vec<String> = Vec::new();
        if protocol == "I2C" && !has_pullup && total_len > 0.0 {
            checks.push("No I2C pull-up resistor detected".into());
        }
        if touches_connector && !has_esd && (role == "comm" || role == "analog") {
            checks.push("External connector I/O without TVS/ESD diode".into());
        }
        if !any_explicit_plane && total_len > 5.0 && role == "comm" {
            checks.push("No poured reference plane zone".into());
        }
        if via_count >= 4 {
            checks.push(format!("{via_count} via layer transitions"));
        }

        signal_net_ids.insert(net_id);
        signals.push(SimSignalNetSummary {
            net: net_name.clone(),
            role: role.into(),
            protocol: protocol.into(),
            touches_connector,
            has_ref_plane: any_explicit_plane,
            length_mm: r2(total_len),
            via_count,
            min_width_mm: if min_w.is_finite() { r3(min_w) } else { 0.0 },
            avg_width_mm: r3(avg_w),
            z0_ohm: z0_opt,
            r_dc_ohm: r3(r_dc),
            delay_ps: r2(delay_ps),
            layers,
            refs,
            driver_refs,
            checks,
            segments: segs,
        });
    }

    // Sort: comm first, then analog, connector, digital, longest trace first
    let role_rank = |r: &str| match r {
        "comm" => 0,
        "analog" => 1,
        "connector" => 2,
        _ => 3,
    };
    signals.sort_by(|a, b| {
        role_rank(&a.role)
            .cmp(&role_rank(&b.role))
            .then_with(|| b.length_mm.total_cmp(&a.length_mm))
            .then_with(|| a.net.cmp(&b.net))
    });
    signals.truncate(MAX_SIGNAL_NETS);

    let (diff_pairs, crosstalk_pairs) = detect_diff_and_crosstalk(board, &signals, &signal_net_ids);

    (signals, diff_pairs, crosstalk_pairs)
}

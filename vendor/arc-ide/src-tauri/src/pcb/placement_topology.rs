//! Stage 2A: S-Expression Net-Flow DAG, Star-Junction Hub & IC-Edge Pin-Side Topology Analyzer.
//! Extracts electrical hierarchy directly from `.kicad_pcb` nets and pad coordinates so placement
//! follows true signal flow (Power In -> Regulator -> Core MCU -> Drivers -> Output I/O) and binds
//! every passive (C/R/D/L/FB) to the exact IC edge (N/S/E/W) and pin coordinate it connects to.

use std::collections::HashMap;
use crate::pcb::model::{FootprintSemantic, PcbSemanticModel};
use crate::pcb::placement_rules::{classify_footprint, FunctionalCluster};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum IcEdgeSide {
    North,
    South,
    East,
    West,
}

#[derive(Debug, Clone)]
pub struct IcPassiveBinding {
    pub passive_idx: usize,
    pub ic_idx: usize,
    pub edge: IcEdgeSide,
    /// Local coordinate along the IC edge (X for North/South, Y for East/West) for pin-order sorting.
    pub pin_coord_along_edge: f64,
    pub net_id: u32,
    pub is_decoupling: bool,
    pub is_crystal_cap: bool,
}

#[derive(Debug, Clone)]
pub struct StarJunctionHub {
    pub net_id: u32,
    pub net_name: String,
    pub hub_fp_idx: usize,
    pub member_fp_indices: Vec<usize>,
}

#[derive(Debug, Clone)]
pub struct PlacementTopology {
    /// Signal-flow DAG rank per footprint index:
    /// 0 = Power Input Connector, 1 = Power Regulator/Protection, 2 = Core MCU/SoC (Center),
    /// 3 = Interface Drivers/Sensors/Crystal, 4 = Output Connectors / User I/O (Perimeter).
    pub flow_rank: Vec<u8>,
    /// Concentric ripple-layer depth from major anchors via non-GND net BFS:
    /// 0 = Fixed/Perimeter/Core MCU, 1 = Secondary ICs/Regulators, 2 = 1-hop satellites, 3+ = outward waves.
    pub ripple_wave: Vec<u8>,
    pub core_ic_idx: Option<usize>,
    pub ic_bindings: Vec<IcPassiveBinding>,
    pub binding_by_passive: HashMap<usize, usize>,
    pub star_junctions: Vec<StarJunctionHub>,
}

fn is_gnd_name(name: &str) -> bool {
    let u = name.to_uppercase();
    u.contains("GND") || u == "VSS" || u == "AGND" || u == "DGND" || u == "PGND"
}

fn is_power_rail_name(name: &str) -> bool {
    let u = name.to_uppercase();
    !is_gnd_name(name)
        && (u.contains("VCC")
            || u.contains("VDD")
            || u.contains("3V3")
            || u.contains("3.3V")
            || u.contains("5V")
            || u.contains("VBUS")
            || u.contains("VIN")
            || u.contains("VBAT")
            || u.contains("12V")
            || u.contains("+3V")
            || u.contains("+5V"))
}

fn is_passive_ref(fp: &FootprintSemantic) -> bool {
    let r = fp.reference.to_uppercase();
    fp.pads.len() <= 3
        && (r.starts_with('C')
            || r.starts_with('R')
            || r.starts_with('D')
            || r.starts_with('L')
            || r.starts_with("FB"))
        && !r.starts_with("CON")
        && !r.starts_with("CN")
}

fn is_ic_candidate(fp: &FootprintSemantic) -> bool {
    let r = fp.reference.to_uppercase();
    if (r.starts_with('U') || r.starts_with("IC") || r.starts_with("VR") || r.starts_with('Q'))
        && fp.pads.len() >= 3
    {
        return true;
    }
    (r.starts_with('J') || r.starts_with("CON")) && fp.pads.len() >= 4
}

/// Classifies an IC local pad `(lx, ly)` to its physical IC edge (`North`/`South`/`East`/`West`)
/// and returns its coordinate along that edge for zero-crossing pin-order sorting.
pub fn classify_local_pad_edge(
    lx: f64,
    ly: f64,
    half_w: f64,
    half_h: f64,
) -> (IcEdgeSide, f64) {
    let nx = lx / half_w.max(0.5);
    let ny = ly / half_h.max(0.5);
    if ny.abs() >= nx.abs() {
        if ny < 0.0 {
            (IcEdgeSide::North, lx)
        } else {
            (IcEdgeSide::South, lx)
        }
    } else if nx < 0.0 {
        (IcEdgeSide::West, ly)
    } else {
        (IcEdgeSide::East, ly)
    }
}

/// Maps a local IC edge into world-space edge after rotating by `rot_cw_deg` (Y-down CW degrees).
pub fn rotate_ic_edge(edge: IcEdgeSide, rot_cw_deg: f64) -> IcEdgeSide {
    let steps = (((rot_cw_deg / 90.0).round() as i32) % 4 + 4) % 4;
    let mut e = edge;
    for _ in 0..steps {
        e = match e {
            IcEdgeSide::North => IcEdgeSide::East,
            IcEdgeSide::East => IcEdgeSide::South,
            IcEdgeSide::South => IcEdgeSide::West,
            IcEdgeSide::West => IcEdgeSide::North,
        };
    }
    e
}

pub fn analyze_placement_topology(model: &PcbSemanticModel) -> PlacementTopology {
    let n = model.footprints.len();
    let mut flow_rank = vec![3u8; n];
    let mut net_to_fps: HashMap<u32, Vec<(usize, usize)>> = HashMap::new(); // net_id -> [(fp_idx, pad_idx)]

    let mut core_ic_idx: Option<usize> = None;
    let mut max_ic_pads = 0usize;

    for (i, fp) in model.footprints.iter().enumerate() {
        let cluster = classify_footprint(fp);
        for (pi, p) in fp.pads.iter().enumerate() {
            if p.net_id > 0 {
                net_to_fps.entry(p.net_id).or_default().push((i, pi));
            }
        }
        let has_pwr_in = fp.pads.iter().any(|p| {
            let u = p.net_name.to_uppercase();
            u.contains("VBUS") || u.contains("VIN") || u.contains("VBAT") || u.contains("12V")
        });

        flow_rank[i] = match cluster {
            FunctionalCluster::EdgeConnector => {
                if has_pwr_in || fp.library_link.to_uppercase().contains("USB") {
                    0
                } else {
                    4
                }
            }
            FunctionalCluster::PowerRegulation => 1,
            FunctionalCluster::CoreDigitalMcu | FunctionalCluster::RfWirelessModule => {
                if fp.pads.len() > max_ic_pads {
                    max_ic_pads = fp.pads.len();
                    core_ic_idx = Some(i);
                }
                2
            }
            FunctionalCluster::ClockCrystal | FunctionalCluster::AnalogSensorRf => 3,
            FunctionalCluster::UserButton | FunctionalCluster::IndicatorLed => 4,
            _ => {
                if is_ic_candidate(fp) {
                    if fp.pads.len() > max_ic_pads {
                        max_ic_pads = fp.pads.len();
                        core_ic_idx = Some(i);
                    }
                    2
                } else {
                    3
                }
            }
        };
    }

    // Detect Star-Junction Hubs (non-GND nets connecting >= 4 distinct footprints)
    let mut star_junctions: Vec<StarJunctionHub> = Vec::new();
    for (&net_id, pairs) in &net_to_fps {
        let net_name = model
            .nets
            .get(&net_id)
            .map(|nd| nd.name.clone())
            .unwrap_or_default();
        if is_gnd_name(&net_name) {
            continue;
        }
        let mut unique_fps: Vec<usize> = pairs.iter().map(|(fi, _)| *fi).collect();
        unique_fps.sort_unstable();
        unique_fps.dedup();
        if unique_fps.len() >= 4 {
            // Choose highest-pad-count IC/connector in the net as the star hub
            let hub = unique_fps
                .iter()
                .copied()
                .max_by_key(|&fi| model.footprints[fi].pads.len())
                .unwrap_or(unique_fps[0]);
            star_junctions.push(StarJunctionHub {
                net_id,
                net_name,
                hub_fp_idx: hub,
                member_fp_indices: unique_fps,
            });
        }
    }

    // Identify crystal nets so load caps bind tightly to the crystal/MCU pair
    let mut crystal_nets: HashMap<u32, usize> = HashMap::new();
    for (i, fp) in model.footprints.iter().enumerate() {
        if matches!(classify_footprint(fp), FunctionalCluster::ClockCrystal) {
            for p in &fp.pads {
                if p.net_id > 0 && !is_gnd_name(&p.net_name) {
                    crystal_nets.insert(p.net_id, i);
                }
            }
        }
    }

    // Bind every 2/3-pin passive (C/R/D/L/FB) to its primary connected IC + exact IC pad edge
    let mut ic_bindings: Vec<IcPassiveBinding> = Vec::new();
    let mut binding_by_passive: HashMap<usize, usize> = HashMap::new();
    let mut caps_bound_per_ic: HashMap<usize, usize> = HashMap::new();

    for (pi, fp) in model.footprints.iter().enumerate() {
        if !is_passive_ref(fp) {
            continue;
        }
        // Keep LED current-limiting resistors and switch pull-ups paired with their LED/switch in SEC_UI_INDICATORS
        let coupled_to_led_or_btn = fp.pads.iter().any(|p| {
            if p.net_id == 0 || is_gnd_name(&p.net_name) || is_power_rail_name(&p.net_name) {
                return false;
            }
            if let Some(peers) = net_to_fps.get(&p.net_id) {
                if peers.len() == 2 {
                    return peers.iter().any(|&(pfi, _)| {
                        pfi != pi
                            && matches!(
                                classify_footprint(&model.footprints[pfi]),
                                FunctionalCluster::IndicatorLed | FunctionalCluster::UserButton
                            )
                    });
                }
            }
            false
        });
        if coupled_to_led_or_btn {
            continue;
        }

        let has_gnd = fp.pads.iter().any(|p| is_gnd_name(&p.net_name));
        let has_pwr = fp.pads.iter().any(|p| is_power_rail_name(&p.net_name));
        let is_cap = fp.reference.to_uppercase().starts_with('C');
        let is_decoupling = is_cap && has_gnd && has_pwr;
        let is_crystal_cap = is_cap && fp.pads.iter().any(|p| crystal_nets.contains_key(&p.net_id));

        // Prefer dedicated satellite subsystems & load-balanced power rails so core MCU does not steal satellite passives
        let mut best: Option<(usize, usize, u32, i64)> = None; // (ic_idx, ic_pad_idx, net_id, score)
        for p in &fp.pads {
            if p.net_id == 0 || is_gnd_name(&p.net_name) {
                continue;
            }
            let peers = match net_to_fps.get(&p.net_id) {
                Some(v) => v,
                None => continue,
            };
            let fanout = peers.len();
            let is_pwr_net = is_power_rail_name(&p.net_name);

            for &(peer_fp_idx, peer_pad_idx) in peers {
                if peer_fp_idx == pi {
                    continue;
                }
                let peer_fp = &model.footprints[peer_fp_idx];
                if !is_ic_candidate(peer_fp) {
                    continue;
                }
                let peer_cl = classify_footprint(peer_fp);
                let peer_ref_u = peer_fp.reference.to_uppercase();
                let is_conn_peer = peer_ref_u.starts_with('J') || peer_ref_u.starts_with("CON");
                let mut score: i64 = if is_conn_peer {
                    (peer_fp.pads.len() as i64) * 4
                } else {
                    (peer_fp.pads.len().min(14) as i64) * 10 + 250
                };
                if !is_pwr_net {
                    score += 5000i64.saturating_sub((fanout as i64) * 50);
                    if Some(peer_fp_idx) != core_ic_idx
                        && !is_conn_peer
                        && matches!(
                            peer_cl,
                            FunctionalCluster::AnalogSensorRf
                                | FunctionalCluster::PowerRegulation
                                | FunctionalCluster::EsdProtection
                                | FunctionalCluster::ClockCrystal
                        )
                    {
                        score += 650;
                    }
                } else if is_decoupling || is_cap {
                    score += 2000;
                    let already = caps_bound_per_ic.get(&peer_fp_idx).copied().unwrap_or(0) as i64;
                    score -= already * 480;
                    if peer_cl == FunctionalCluster::PowerRegulation {
                        score += 380;
                    } else if peer_cl == FunctionalCluster::AnalogSensorRf {
                        score += 300;
                    }
                }
                if is_crystal_cap {
                    score += 3000;
                }

                if best.map_or(true, |b| score > b.3) {
                    best = Some((peer_fp_idx, peer_pad_idx, p.net_id, score));
                }
            }
        }

        if let Some((ic_idx, ic_pad_idx, net_id, _)) = best {
            if is_cap {
                *caps_bound_per_ic.entry(ic_idx).or_insert(0) += 1;
            }
            let ic_fp = &model.footprints[ic_idx];
            let ic_pad = &ic_fp.pads[ic_pad_idx];
            let (mut p_min_x, mut p_max_x, mut p_min_y, mut p_max_y) =
                (f64::INFINITY, f64::NEG_INFINITY, f64::INFINITY, f64::NEG_INFINITY);
            for ip in &ic_fp.pads {
                p_min_x = p_min_x.min(ip.rel_x);
                p_max_x = p_max_x.max(ip.rel_x);
                p_min_y = p_min_y.min(ip.rel_y);
                p_max_y = p_max_y.max(ip.rel_y);
            }
            let (pad_cx, pad_cy, half_w, half_h) = if p_min_x.is_finite() && p_max_x > p_min_x {
                (
                    (p_min_x + p_max_x) * 0.5,
                    (p_min_y + p_max_y) * 0.5,
                    ((p_max_x - p_min_x) * 0.5).max(0.6),
                    ((p_max_y - p_min_y) * 0.5).max(0.6),
                )
            } else {
                (
                    ic_fp.courtyard_offset_x,
                    ic_fp.courtyard_offset_y,
                    ic_fp.courtyard_width * 0.5,
                    ic_fp.courtyard_length * 0.5,
                )
            };
            let (mut edge, pin_coord) = classify_local_pad_edge(
                ic_pad.rel_x - pad_cx,
                ic_pad.rel_y - pad_cy,
                half_w,
                half_h,
            );
            if classify_footprint(ic_fp) == FunctionalCluster::RfWirelessModule && edge == IcEdgeSide::North {
                edge = if ic_pad.rel_x < pad_cx { IcEdgeSide::West } else { IcEdgeSide::East };
            }
            let b_idx = ic_bindings.len();
            ic_bindings.push(IcPassiveBinding {
                passive_idx: pi,
                ic_idx,
                edge,
                pin_coord_along_edge: pin_coord,
                net_id,
                is_decoupling,
                is_crystal_cap,
            });
            binding_by_passive.insert(pi, b_idx);
            flow_rank[pi] = flow_rank[ic_idx];
        }
    }

    // Compute concentric ripple-layer wave depth via multi-source BFS from major anchors along non-GND nets
    let mut ripple_wave = vec![6u8; n];
    let mut queue = std::collections::VecDeque::new();
    for (i, fp) in model.footprints.iter().enumerate() {
        let cl = classify_footprint(fp);
        let wave = match cl {
            FunctionalCluster::MechanicalLocked
            | FunctionalCluster::RfWirelessModule
            | FunctionalCluster::CoreDigitalMcu
            | FunctionalCluster::EdgeConnector => Some(0u8),
            FunctionalCluster::PowerRegulation | FunctionalCluster::AnalogSensorRf => Some(1u8),
            _ if fp.pads.len() >= 6 => Some(1u8),
            _ => None,
        };
        if let Some(w) = wave {
            ripple_wave[i] = w;
            queue.push_back(i);
        }
    }
    let mut adj: Vec<Vec<usize>> = vec![Vec::new(); n];
    for (&net_id, pairs) in &net_to_fps {
        let net_name = model.nets.get(&net_id).map(|nd| nd.name.as_str()).unwrap_or("");
        if is_gnd_name(net_name) || pairs.len() > 24 {
            continue;
        }
        let mut uniq: Vec<usize> = pairs.iter().map(|(fi, _)| *fi).collect();
        uniq.sort_unstable();
        uniq.dedup();
        for a in 0..uniq.len() {
            for b in (a + 1)..uniq.len() {
                adj[uniq[a]].push(uniq[b]);
                adj[uniq[b]].push(uniq[a]);
            }
        }
    }
    while let Some(u) = queue.pop_front() {
        let next_w = ripple_wave[u].saturating_add(1).min(6);
        for &v in &adj[u] {
            if next_w < ripple_wave[v] {
                ripple_wave[v] = next_w;
                queue.push_back(v);
            }
        }
    }

    PlacementTopology {
        flow_rank,
        ripple_wave,
        core_ic_idx,
        ic_bindings,
        binding_by_passive,
        star_junctions,
    }
}

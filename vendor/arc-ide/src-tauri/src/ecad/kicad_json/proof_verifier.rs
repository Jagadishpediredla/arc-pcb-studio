//! Electrical & Topological Self-Test Proof Engine for kicad.json (arc-kicad-v2).
//! Evaluates AI-authored proof assertions (expected nets, isolated net pairs, voltage divider
//! math ratios, IC decoupling capacitors, multi-hop connectivity paths) and extracts per-block
//! schematic bounding boxes so the AI can visually confirm every functional block.

use super::schema::{KicadJsonBlock, KicadJsonComponent, KicadJsonDoc, KicadJsonProofTests};
use crate::ecad::sch_sheet_planner::find_existing_block_bounds_exact;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet, HashMap, VecDeque};
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProofFailure {
    pub code: String,
    pub category: String,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProofEvaluationReport {
    pub total_checks: usize,
    pub passed_checks: usize,
    pub failed_checks: usize,
    pub passed: bool,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub failures: Vec<ProofFailure>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BlockSnipTarget {
    pub block_id: String,
    pub title: String,
    pub sheet_file: String,
    pub bounds_mm: [f64; 4],
    pub component_count: usize,
}

/// Parses standard electronics resistor values like "10k", "4k7", "2M2", "470R", "0R", "1.5kOhm".
pub fn parse_ohms(raw: &str) -> Option<f64> {
    let mut s = raw.trim().replace("Ω", "").replace("ohm", "").replace("OHM", "").replace("Ohm", "");
    s = s.trim().to_string();
    if s.is_empty() {
        return None;
    }
    let mul_map = |ch: char| -> Option<f64> {
        match ch {
            'R' | 'r' => Some(1.0),
            'k' | 'K' => Some(1e3),
            'M' => Some(1e6),
            'G' | 'g' => Some(1e9),
            'm' => Some(1e-3),
            _ => None,
        }
    };
    // European infix notation e.g. 4k7, 2M2, 0R1, 47R
    for (idx, ch) in s.char_indices() {
        if idx > 0 {
            if let Some(mult) = mul_map(ch) {
                let left = &s[..idx];
                let right: String = s[idx + ch.len_utf8()..]
                    .chars()
                    .take_while(|c| c.is_ascii_digit())
                    .collect();
                let combined = if right.is_empty() {
                    left.to_string()
                } else {
                    format!("{}.{}", left, right)
                };
                if let Ok(v) = combined.parse::<f64>() {
                    if v.is_finite() && v >= 0.0 {
                        return Some(v * mult);
                    }
                }
            }
        }
    }
    s.parse::<f64>().ok().filter(|v| v.is_finite() && *v >= 0.0)
}

/// Parses capacitor values into microfarads (uF), e.g. "100nF" -> 0.1, "10u" -> 10.0, "4u7" -> 4.7.
pub fn parse_farads_uf(raw: &str) -> Option<f64> {
    let s = raw.trim().trim_end_matches('F').trim_end_matches('f').trim();
    if s.is_empty() {
        return None;
    }
    let unit_to_uf = |u: &str| -> Option<f64> {
        match u {
            "p" | "P" => Some(1e-6),
            "n" | "N" => Some(1e-3),
            "u" | "U" | "µ" | "μ" => Some(1.0),
            "m" | "M" => Some(1e3),
            _ => None,
        }
    };
    for (idx, ch) in s.char_indices() {
        if idx > 0 {
            let mut buf = [0u8; 4];
            let cs = ch.encode_utf8(&mut buf);
            if let Some(mult) = unit_to_uf(cs) {
                let left = &s[..idx];
                let right: String = s[idx + ch.len_utf8()..]
                    .chars()
                    .take_while(|c| c.is_ascii_digit())
                    .collect();
                let combined = if right.is_empty() {
                    left.to_string()
                } else {
                    format!("{}.{}", left, right)
                };
                if let Ok(v) = combined.parse::<f64>() {
                    if v.is_finite() && v >= 0.0 {
                        return Some(v * mult);
                    }
                }
            }
        }
    }
    s.parse::<f64>().ok().filter(|v| v.is_finite() && *v >= 0.0)
}

fn norm_net(net: &str) -> String {
    net.trim().to_ascii_uppercase()
}

fn collect_all_components(doc: &KicadJsonDoc) -> Vec<&KicadJsonComponent> {
    let mut out = Vec::new();
    for b in &doc.blocks {
        out.extend(b.components.iter());
    }
    for s in &doc.sheets {
        for b in &s.blocks {
            out.extend(b.components.iter());
        }
    }
    out
}

/// Union-find style canonical net resolution including inter_sheet_connections aliases.
fn build_net_alias_map(doc: &KicadJsonDoc) -> HashMap<String, String> {
    let mut parent: HashMap<String, String> = HashMap::new();
    fn find(p: &mut HashMap<String, String>, x: &str) -> String {
        let cur = p.entry(x.to_string()).or_insert_with(|| x.to_string()).clone();
        if cur != x {
            let root = find(p, &cur);
            p.insert(x.to_string(), root.clone());
            root
        } else {
            cur
        }
    }
    for link in &doc.inter_sheet_connections {
        let a_net = link.from.rsplit('.').next().unwrap_or(&link.from);
        let b_net = link.to.rsplit('.').next().unwrap_or(&link.to);
        let ra = find(&mut parent, &norm_net(a_net));
        let rb = find(&mut parent, &norm_net(b_net));
        if ra != rb {
            parent.insert(rb, ra);
        }
    }
    let keys: Vec<String> = parent.keys().cloned().collect();
    for k in keys {
        let _ = find(&mut parent, &k);
    }
    parent
}

fn canonical_net(aliases: &HashMap<String, String>, net: &str) -> String {
    let n = norm_net(net);
    aliases.get(&n).cloned().unwrap_or(n)
}

pub fn evaluate_proof_tests(doc: &KicadJsonDoc) -> Option<ProofEvaluationReport> {
    let tests: &KicadJsonProofTests = doc.proof_tests.as_ref()?;
    let components = collect_all_components(doc);
    let aliases = build_net_alias_map(doc);

    // Build pin->net, comp->nets, net->comps indices
    let mut by_ref: BTreeMap<String, &KicadJsonComponent> = BTreeMap::new();
    let mut comp_nets: HashMap<String, BTreeSet<String>> = HashMap::new();
    let mut net_comps: HashMap<String, Vec<String>> = HashMap::new();

    for c in &components {
        let r = c.reference.trim().to_ascii_uppercase();
        by_ref.insert(r.clone(), *c);
        for net_raw in c.pins.values() {
            let nt = net_raw.trim();
            if nt.is_empty() || nt.eq_ignore_ascii_case("NC") {
                continue;
            }
            let cn = canonical_net(&aliases, nt);
            comp_nets.entry(r.clone()).or_default().insert(cn.clone());
            net_comps.entry(cn).or_default().push(r.clone());
        }
    }

    let mut total = 0usize;
    let mut failures: Vec<ProofFailure> = Vec::new();

    // 1. Expected pin -> net memberships
    for item in &tests.expected_nets {
        total += 1;
        let parts: Vec<&str> = item.pin.trim().splitn(2, '.').collect();
        if parts.len() != 2 {
            failures.push(ProofFailure {
                code: "PROOF_EXPECTED_NET_SYNTAX".to_string(),
                category: "expected_nets".to_string(),
                message: format!("Invalid pin spec '{}' (expected REF.PIN).", item.pin),
            });
            continue;
        }
        let r = parts[0].trim().to_ascii_uppercase();
        let p = parts[1].trim();
        let expected_cn = canonical_net(&aliases, &item.net);
        match by_ref.get(&r).and_then(|c| c.pins.get(p)) {
            Some(actual) if canonical_net(&aliases, actual) == expected_cn => {}
            Some(actual) => failures.push(ProofFailure {
                code: "PROOF_EXPECTED_NET_MISMATCH".to_string(),
                category: "expected_nets".to_string(),
                message: format!("Pin {}.{} connects to '{}' instead of expected '{}'.", r, p, actual, item.net),
            }),
            None => failures.push(ProofFailure {
                code: "PROOF_EXPECTED_PIN_MISSING".to_string(),
                category: "expected_nets".to_string(),
                message: format!("Component/pin '{}.{}' not found in kicad.json.", r, p),
            }),
        }
    }

    // 2. Isolated net pairs (verify not merged via alias or equal name)
    for pair in &tests.isolated_net_pairs {
        total += 1;
        let na = canonical_net(&aliases, &pair[0]);
        let nb = canonical_net(&aliases, &pair[1]);
        if na == nb && !na.is_empty() {
            failures.push(ProofFailure {
                code: "PROOF_NET_SHORT_VIOLATION".to_string(),
                category: "isolated_net_pairs".to_string(),
                message: format!("Nets '{}' and '{}' must remain electrically isolated but resolve to the same net '{}'.", pair[0], pair[1], na),
            });
        }
    }

    // 3. Voltage dividers
    for vd in &tests.voltage_dividers {
        total += 1;
        let r_top = by_ref.get(&vd.r_top.trim().to_ascii_uppercase());
        let r_bot = by_ref.get(&vd.r_bottom.trim().to_ascii_uppercase());
        match (r_top, r_bot) {
            (Some(rt), Some(rb)) => {
                let ohms_t = rt.val.as_deref().and_then(parse_ohms);
                let ohms_b = rb.val.as_deref().and_then(parse_ohms);
                match (ohms_t, ohms_b) {
                    (Some(rv_t), Some(rv_b)) if (rv_t + rv_b) > 0.0 => {
                        let nets_t = comp_nets.get(&rt.reference.trim().to_ascii_uppercase()).cloned().unwrap_or_default();
                        let nets_b = comp_nets.get(&rb.reference.trim().to_ascii_uppercase()).cloned().unwrap_or_default();
                        let shared: BTreeSet<String> = nets_t.intersection(&nets_b).cloned().collect();
                        let computed = vd.v_in * rv_b / (rv_t + rv_b);
                        let err_pct = if vd.expected_v_out.abs() > 1e-6 {
                            ((computed - vd.expected_v_out).abs() / vd.expected_v_out.abs()) * 100.0
                        } else {
                            (computed - vd.expected_v_out).abs() * 100.0
                        };
                        if let Some(ref exp_out) = vd.out_net {
                            let target_cn = canonical_net(&aliases, exp_out);
                            if !shared.contains(&target_cn) {
                                failures.push(ProofFailure {
                                    code: "PROOF_DIVIDER_TOPOLOGY_MISMATCH".to_string(),
                                    category: "voltage_dividers".to_string(),
                                    message: format!(
                                        "Divider {}/{} does not share expected midpoint net '{}'.",
                                        vd.r_top, vd.r_bottom, exp_out
                                    ),
                                });
                                continue;
                            }
                        } else if shared.is_empty() {
                            failures.push(ProofFailure {
                                code: "PROOF_DIVIDER_DISCONNECTED".to_string(),
                                category: "voltage_dividers".to_string(),
                                message: format!("Divider resistors {} and {} share no midpoint net.", vd.r_top, vd.r_bottom),
                            });
                            continue;
                        }
                        if err_pct > vd.tolerance_pct.max(0.01) {
                            failures.push(ProofFailure {
                                code: "PROOF_DIVIDER_RATIO_ERROR".to_string(),
                                category: "voltage_dividers".to_string(),
                                message: format!(
                                    "Divider {}/{} yields {:.4}V (expected {:.4}V +- {:.1}%, error {:.2}%).",
                                    vd.r_top, vd.r_bottom, computed, vd.expected_v_out, vd.tolerance_pct, err_pct
                                ),
                            });
                        }
                    }
                    _ => failures.push(ProofFailure {
                        code: "PROOF_DIVIDER_VALUE_UNPARSEABLE".to_string(),
                        category: "voltage_dividers".to_string(),
                        message: format!("Could not parse resistor values for {}/{}.", vd.r_top, vd.r_bottom),
                    }),
                }
            }
            _ => failures.push(ProofFailure {
                code: "PROOF_DIVIDER_COMPONENT_MISSING".to_string(),
                category: "voltage_dividers".to_string(),
                message: format!("Divider resistor '{}' or '{}' missing from kicad.json.", vd.r_top, vd.r_bottom),
            }),
        }
    }

    // 4. Required decoupling capacitors
    for dec in &tests.required_decoupling {
        total += 1;
        let ic_key = dec.ic_ref.trim().to_ascii_uppercase();
        let rail_cn = canonical_net(&aliases, &dec.rail_net);
        let gnd_cn = canonical_net(&aliases, dec.ground_net.as_deref().unwrap_or("GND"));
        let ic_has_rail = comp_nets.get(&ic_key).map(|s| s.contains(&rail_cn)).unwrap_or(false);
        if !ic_has_rail {
            failures.push(ProofFailure {
                code: "PROOF_DECOUPLING_IC_NOT_ON_RAIL".to_string(),
                category: "required_decoupling".to_string(),
                message: format!("IC '{}' has no pin connected to rail '{}'.", dec.ic_ref, dec.rail_net),
            });
            continue;
        }
        let mut cap_count = 0usize;
        let mut total_uf = 0.0f64;
        for (cref, c) in &by_ref {
            if !cref.starts_with('C') {
                continue;
            }
            if let Some(nets) = comp_nets.get(cref) {
                if nets.contains(&rail_cn) && nets.contains(&gnd_cn) {
                    cap_count += 1;
                    if let Some(uf) = c.val.as_deref().and_then(parse_farads_uf) {
                        total_uf += uf;
                    }
                }
            }
        }
        let min_c = dec.min_caps.unwrap_or(1);
        let min_u = dec.min_total_uf.unwrap_or(0.0);
        if cap_count < min_c || total_uf + 1e-6 < min_u {
            failures.push(ProofFailure {
                code: "PROOF_DECOUPLING_MISSING".to_string(),
                category: "required_decoupling".to_string(),
                message: format!(
                    "IC '{}' rail '{}' -> '{}' has {} cap(s) ({:.3}uF); requires >= {} cap(s) and >= {:.3}uF.",
                    dec.ic_ref, dec.rail_net, gnd_cn, cap_count, total_uf, min_c, min_u
                ),
            });
        }
    }

    // 5. Multi-hop connectivity path checks via component-net bipartite BFS
    for path_req in &tests.connectivity_paths {
        total += 1;
        let start_ref = path_req.from.split('.').next().unwrap_or("").trim().to_ascii_uppercase();
        let end_ref = path_req.to.split('.').next().unwrap_or("").trim().to_ascii_uppercase();
        if !by_ref.contains_key(&start_ref) || !by_ref.contains_key(&end_ref) {
            failures.push(ProofFailure {
                code: "PROOF_PATH_ENDPOINT_MISSING".to_string(),
                category: "connectivity_paths".to_string(),
                message: format!("Connectivity path endpoint '{}' -> '{}' not found.", path_req.from, path_req.to),
            });
            continue;
        }
        let mut visited_comps: BTreeSet<String> = BTreeSet::new();
        let mut visited_nets: BTreeSet<String> = BTreeSet::new();
        let mut q: VecDeque<String> = VecDeque::new();
        visited_comps.insert(start_ref.clone());
        q.push_back(start_ref);
        let mut reached = false;
        while let Some(cur) = q.pop_front() {
            if cur == end_ref {
                reached = true;
                break;
            }
            if let Some(nets) = comp_nets.get(&cur) {
                for n in nets {
                    if !visited_nets.insert(n.clone()) {
                        continue;
                    }
                    if let Some(neighbors) = net_comps.get(n) {
                        for nb in neighbors {
                            if visited_comps.insert(nb.clone()) {
                                q.push_back(nb.clone());
                            }
                        }
                    }
                }
            }
        }
        let missing_via = path_req
            .via_nets
            .iter()
            .find(|vn| !visited_nets.contains(&canonical_net(&aliases, vn)));
        if !reached || missing_via.is_some() {
            failures.push(ProofFailure {
                code: "PROOF_PATH_DISCONNECTED".to_string(),
                category: "connectivity_paths".to_string(),
                message: if let Some(mv) = missing_via {
                    format!("Path '{}' -> '{}' did not traverse required net '{}'.", path_req.from, path_req.to, mv)
                } else {
                    format!("No electrical path connects '{}' to '{}'.", path_req.from, path_req.to)
                },
            });
        }
    }

    let failed_checks = failures.len();
    let passed_checks = total.saturating_sub(failed_checks);
    Some(ProofEvaluationReport {
        total_checks: total,
        passed_checks,
        failed_checks,
        passed: failed_checks == 0,
        failures,
    })
}

/// Extracts exact compiled schematic bounding boxes for each block so the AI can
/// visually verify every single functional block via ecad_visual_snip(bounds_mm).
pub fn extract_block_snip_targets(
    doc: &KicadJsonDoc,
    root_sch: &Path,
) -> Vec<BlockSnipTarget> {
    let mut targets = Vec::new();
    let sch_dir = root_sch.parent().unwrap_or_else(|| Path::new("."));
    let root_name = root_sch.file_name().and_then(|s| s.to_str()).unwrap_or("root.kicad_sch").to_string();

    let mut collect_for = |blocks: &[KicadJsonBlock], sch_path: &Path, sch_label: &str| {
        if !sch_path.is_file() {
            return;
        }
        for blk in blocks {
            let query = if !blk.title.trim().is_empty() { blk.title.trim() } else { blk.id.trim() };
            let resolved = find_existing_block_bounds_exact(sch_path, query)
                .or_else(|| find_existing_block_bounds_exact(sch_path, blk.id.trim()))
                .map(|(_, b)| b)
                .or(blk.bounds);
            if let Some(bounds_mm) = resolved {
                targets.push(BlockSnipTarget {
                    block_id: blk.id.clone(),
                    title: if blk.title.trim().is_empty() { blk.id.clone() } else { blk.title.clone() },
                    sheet_file: sch_label.to_string(),
                    bounds_mm,
                    component_count: blk.components.len(),
                });
            }
        }
    };

    collect_for(&doc.blocks, root_sch, &root_name);
    for sh in &doc.sheets {
        let sp: PathBuf = sch_dir.join(&sh.filename);
        collect_for(&sh.blocks, &sp, &sh.filename);
    }
    targets
}

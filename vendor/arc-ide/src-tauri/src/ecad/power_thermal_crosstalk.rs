use std::collections::{HashMap, HashSet};

use kisi_pi::board::Board;

use super::power_thermal_infer::{r2, r3};
use super::power_thermal_signals::nearest_ref_plane;
use super::power_thermal_types::{SimCrosstalkPair, SimDiffPairSummary, SimSignalNetSummary};

const MAX_CROSSTALK_PAIRS: usize = 24;

fn parse_diff_pair_base(net_name: &str) -> Option<(String, bool)> {
    let up = net_name.trim().to_uppercase();
    for (suf, pos) in [
        ("_DP", true),
        ("_DM", false),
        ("_D_P", true),
        ("_D_N", false),
        ("D+", true),
        ("D-", false),
        ("_P", true),
        ("_N", false),
        ("+", true),
        ("-", false),
        ("CANH", true),
        ("CANL", false),
    ] {
        if up.ends_with(suf) && up.len() > suf.len() {
            let base = net_name[..net_name.len() - suf.len()]
                .trim_end_matches('_')
                .to_string();
            return Some((base, pos));
        }
    }
    None
}

fn point_to_seg_dist(p: [f64; 2], a: [f64; 2], b: [f64; 2]) -> f64 {
    let vx = b[0] - a[0];
    let vy = b[1] - a[1];
    let l2 = vx * vx + vy * vy;
    if l2 <= 1e-12 {
        return ((p[0] - a[0]).powi(2) + (p[1] - a[1]).powi(2)).sqrt();
    }
    let t = (((p[0] - a[0]) * vx + (p[1] - a[1]) * vy) / l2).clamp(0.0, 1.0);
    let qx = a[0] + t * vx;
    let qy = a[1] + t * vy;
    ((p[0] - qx).powi(2) + (p[1] - qy).powi(2)).sqrt()
}

pub(super) fn detect_diff_and_crosstalk(
    board: &Board,
    signals: &[SimSignalNetSummary],
    signal_net_ids: &HashSet<u32>,
) -> (Vec<SimDiffPairSummary>, Vec<SimCrosstalkPair>) {
    let su = board.stackup();
    let lname = |l: u16| -> String {
        su.copper
            .get(l as usize)
            .map(|c| c.name.clone())
            .unwrap_or_else(|| format!("Layer{l}"))
    };

    let mut pair_buckets: HashMap<String, (Option<&SimSignalNetSummary>, Option<&SimSignalNetSummary>)> =
        HashMap::new();
    for s in signals {
        if let Some((base, is_pos)) = parse_diff_pair_base(&s.net) {
            let entry = pair_buckets.entry(base).or_insert((None, None));
            if is_pos {
                entry.0 = Some(s);
            } else {
                entry.1 = Some(s);
            }
        }
    }

    let mut diff_pairs: Vec<SimDiffPairSummary> = Vec::new();
    let mut diff_mate_pairs: HashSet<(String, String)> = HashSet::new();
    for (base, (pos_opt, neg_opt)) in pair_buckets {
        if let (Some(pos), Some(neg)) = (pos_opt, neg_opt) {
            let skew_mm = (pos.length_mm - neg.length_mm).abs();
            let skew_ps = (pos.delay_ps - neg.delay_ps).abs();
            let z_diff = match (pos.z0_ohm, neg.z0_ohm) {
                (Some(za), Some(zb)) => Some(r2((za + zb) * 0.92)),
                _ => None,
            };
            diff_mate_pairs.insert((pos.net.clone(), neg.net.clone()));
            diff_mate_pairs.insert((neg.net.clone(), pos.net.clone()));
            diff_pairs.push(SimDiffPairSummary {
                base_name: base,
                pos_net: pos.net.clone(),
                neg_net: neg.net.clone(),
                protocol: pos.protocol.clone(),
                length_pos_mm: pos.length_mm,
                length_neg_mm: neg.length_mm,
                skew_mm: r2(skew_mm),
                skew_ps: r2(skew_ps),
                z_diff_ohm: z_diff,
            });
        }
    }
    diff_pairs.sort_by(|a, b| b.skew_mm.total_cmp(&a.skew_mm));

    let mut by_layer: HashMap<u16, Vec<&kisi_pi::board::Track>> = HashMap::new();
    for t in &board.tracks {
        if !t.pad && signal_net_ids.contains(&t.net) {
            let len = ((t.b[0] - t.a[0]).powi(2) + (t.b[1] - t.a[1]).powi(2)).sqrt();
            if len >= 0.4 {
                by_layer.entry(t.layer).or_default().push(t);
            }
        }
    }

    let mut pair_map: HashMap<(String, String, String), (f64, f64, f64, [f64; 2])> = HashMap::new();
    for (layer_idx, trks) in by_layer {
        let ln = lname(layer_idx);
        let h = nearest_ref_plane(board, layer_idx as usize)
            .map(|x| x.1)
            .unwrap_or(0.2)
            .max(0.06);
        for i in 0..trks.len() {
            let ta = trks[i];
            let dax = ta.b[0] - ta.a[0];
            let day = ta.b[1] - ta.a[1];
            let la = (dax * dax + day * day).sqrt().max(1e-6);
            for j in (i + 1)..trks.len() {
                let tb = trks[j];
                if ta.net == tb.net {
                    continue;
                }
                let na = board.net_name(ta.net);
                let nb = board.net_name(tb.net);
                if diff_mate_pairs.contains(&(na.to_string(), nb.to_string())) {
                    continue;
                }
                let dbx = tb.b[0] - tb.a[0];
                let dby = tb.b[1] - tb.a[1];
                let lb = (dbx * dbx + dby * dby).sqrt().max(1e-6);
                let cos_t = ((dax * dbx + day * dby) / (la * lb)).abs();
                if cos_t < 0.85 {
                    continue;
                }

                let ux = dax / la;
                let uy = day / la;
                let p0 = (tb.a[0] - ta.a[0]) * ux + (tb.a[1] - ta.a[1]) * uy;
                let p1 = (tb.b[0] - ta.a[0]) * ux + (tb.b[1] - ta.a[1]) * uy;
                let ov_lo = p0.min(p1).max(0.0);
                let ov_hi = p0.max(p1).min(la);
                let overlap = ov_hi - ov_lo;
                if overlap < 0.5 {
                    continue;
                }

                let mid_b = [(tb.a[0] + tb.b[0]) * 0.5, (tb.a[1] + tb.b[1]) * 0.5];
                let mid_a = [(ta.a[0] + ta.b[0]) * 0.5, (ta.a[1] + ta.b[1]) * 0.5];
                let center_dist = point_to_seg_dist(mid_b, ta.a, ta.b)
                    .min(point_to_seg_dist(mid_a, tb.a, tb.b))
                    .min(point_to_seg_dist(tb.a, ta.a, ta.b))
                    .min(point_to_seg_dist(tb.b, ta.a, ta.b));
                let gap = (center_dist - 0.5 * (ta.width + tb.width)).max(0.02);
                let three_w = 3.0 * ta.width.max(tb.width).max(0.15);
                if gap >= three_w && gap >= 2.2 * h {
                    continue;
                }

                let kb_factor = 1.0 / (1.0 + (gap / h).powi(2));
                let len_scale = (overlap / 8.0).clamp(0.15, 1.0);
                let coupling_pct = (kb_factor * len_scale * 24.0).clamp(0.5, 45.0);

                let (k1, k2) = if na <= nb {
                    (na.to_string(), nb.to_string())
                } else {
                    (nb.to_string(), na.to_string())
                };
                let spot = [
                    r2((mid_a[0] + mid_b[0]) * 0.5),
                    r2((mid_a[1] + mid_b[1]) * 0.5),
                ];
                let entry = pair_map
                    .entry((k1, k2, ln.clone()))
                    .or_insert((gap, 0.0, coupling_pct, spot));
                if gap < entry.0 {
                    entry.0 = gap;
                    entry.3 = spot;
                }
                entry.1 += overlap;
                if coupling_pct > entry.2 {
                    entry.2 = coupling_pct;
                }
            }
        }
    }

    let mut crosstalk_pairs: Vec<SimCrosstalkPair> = pair_map
        .into_iter()
        .map(|((net_a, net_b, layer), (min_gap, parallel_mm, coupling_pct, at))| {
            let severity = if coupling_pct >= 12.0 || min_gap < 0.16 {
                "high"
            } else if coupling_pct >= 5.0 {
                "warn"
            } else {
                "ok"
            };
            SimCrosstalkPair {
                net_a,
                net_b,
                layer,
                min_gap_mm: r3(min_gap),
                parallel_mm: r2(parallel_mm),
                coupling_pct: r2(coupling_pct),
                severity: severity.into(),
                at,
            }
        })
        .collect();
    crosstalk_pairs.sort_by(|a, b| b.coupling_pct.total_cmp(&a.coupling_pct));
    crosstalk_pairs.truncate(MAX_CROSSTALK_PAIRS);

    (diff_pairs, crosstalk_pairs)
}

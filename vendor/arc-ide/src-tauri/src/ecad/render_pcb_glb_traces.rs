//! Continuous mitered copper trace chain builder & 3D ribbon extruder.
//! Eliminates overlapping per-segment rounded caps and z-fighting joints in PCB GLBs & SVGs.

use super::render_glb_earcut::MeshBuilder;
use std::collections::HashMap;

#[derive(Clone, Copy)]
pub struct TraceSegInput {
    pub x1: f64,
    pub y1: f64,
    pub x2: f64,
    pub y2: f64,
    pub width: f64,
}

pub struct ChainedTracePolyline {
    pub width_mm: f64,
    pub closed: bool,
    pub points_mm: Vec<(f64, f64)>,
}

fn snap_pt_key(x: f64, y: f64) -> (i64, i64) {
    ((x * 200.0).round() as i64, (y * 200.0).round() as i64)
}

fn simplify_collinear(pts: &[(f64, f64)], closed: bool) -> Vec<(f64, f64)> {
    if pts.len() <= 2 {
        return pts.to_vec();
    }
    let mut deduped: Vec<(f64, f64)> = Vec::with_capacity(pts.len());
    deduped.push(pts[0]);
    for &p in &pts[1..] {
        let prev = *deduped.last().unwrap();
        if (p.0 - prev.0).hypot(p.1 - prev.1) > 1e-4 {
            deduped.push(p);
        }
    }
    if closed && deduped.len() > 2 {
        let first = deduped[0];
        let last = *deduped.last().unwrap();
        if (last.0 - first.0).hypot(last.1 - first.1) <= 1e-4 {
            deduped.pop();
        }
    }
    if deduped.len() <= 2 {
        return deduped;
    }

    let n = deduped.len();
    let mut out = Vec::with_capacity(n);
    for i in 0..n {
        if !closed && (i == 0 || i == n - 1) {
            out.push(deduped[i]);
            continue;
        }
        let prev = deduped[(i + n - 1) % n];
        let cur = deduped[i];
        let next = deduped[(i + 1) % n];
        let dx1 = cur.0 - prev.0;
        let dy1 = cur.1 - prev.1;
        let dx2 = next.0 - cur.0;
        let dy2 = next.1 - cur.1;
        let l1 = dx1.hypot(dy1);
        let l2 = dx2.hypot(dy2);
        if l1 <= 1e-5 || l2 <= 1e-5 {
            continue;
        }
        let dot = (dx1 * dx2 + dy1 * dy2) / (l1 * l2);
        let cross = (dx1 * dy2 - dy1 * dx2).abs() / (l1 + l2).max(1e-5);
        if dot > 0.9997 && cross < 0.0015 {
            continue;
        }
        out.push(cur);
    }
    if out.len() >= 2 { out } else { deduped }
}

pub fn chain_copper_segments(segments: &[TraceSegInput]) -> Vec<ChainedTracePolyline> {
    let mut by_width: HashMap<i64, (f64, Vec<TraceSegInput>)> = HashMap::new();
    for &s in segments {
        if !s.x1.is_finite() || !s.y1.is_finite() || !s.x2.is_finite() || !s.y2.is_finite() {
            continue;
        }
        if (s.x2 - s.x1).hypot(s.y2 - s.y1) <= 1e-4 {
            continue;
        }
        let w = if s.width.is_finite() { s.width.max(0.05) } else { 0.2 };
        let w_key = (w * 200.0).round() as i64;
        let entry = by_width.entry(w_key).or_insert_with(|| (w, Vec::new()));
        entry.1.push(s);
    }

    let mut out = Vec::new();
    for (_, (width_mm, segs)) in by_width {
        let mut adj: HashMap<(i64, i64), Vec<usize>> = HashMap::new();
        let mut skeys = Vec::with_capacity(segs.len());
        let mut ekeys = Vec::with_capacity(segs.len());
        for (i, s) in segs.iter().enumerate() {
            let sk = snap_pt_key(s.x1, s.y1);
            let ek = snap_pt_key(s.x2, s.y2);
            skeys.push(sk);
            ekeys.push(ek);
            adj.entry(sk).or_default().push(i);
            adj.entry(ek).or_default().push(i);
        }

        let mut used = vec![false; segs.len()];
        let mut walk_chain = |start_idx: usize, from_start: bool| {
            if used[start_idx] {
                return;
            }
            used[start_idx] = true;
            let s0 = segs[start_idx];
            let mut pts = if from_start {
                vec![(s0.x1, s0.y1), (s0.x2, s0.y2)]
            } else {
                vec![(s0.x2, s0.y2), (s0.x1, s0.y1)]
            };
            let origin_key = if from_start { skeys[start_idx] } else { ekeys[start_idx] };
            let mut cur_key = if from_start { ekeys[start_idx] } else { skeys[start_idx] };
            let mut closed = false;

            for _ in 0..(segs.len() + 2) {
                if cur_key == origin_key && pts.len() >= 4 {
                    closed = true;
                    break;
                }
                let Some(incident) = adj.get(&cur_key) else {
                    break;
                };
                let p_prev = pts[pts.len() - 2];
                let p_cur = pts[pts.len() - 1];
                let in_dx = p_cur.0 - p_prev.0;
                let in_dy = p_cur.1 - p_prev.1;
                let in_len = in_dx.hypot(in_dy).max(1e-6);
                let (in_ux, in_uy) = (in_dx / in_len, in_dy / in_len);

                let mut best_idx: Option<usize> = None;
                let mut best_dot = -2.0_f64;
                let mut best_next_is_end = true;
                for &idx in incident {
                    if used[idx] {
                        continue;
                    }
                    let cand = segs[idx];
                    let at_start = skeys[idx] == cur_key;
                    let (nx, ny) = if at_start { (cand.x2, cand.y2) } else { (cand.x1, cand.y1) };
                    let (odx, ody) = (nx - p_cur.0, ny - p_cur.1);
                    let olen = odx.hypot(ody).max(1e-6);
                    let dot = (in_ux * odx + in_uy * ody) / olen;
                    if dot > best_dot {
                        best_dot = dot;
                        best_idx = Some(idx);
                        best_next_is_end = at_start;
                    }
                }
                let Some(chosen_idx) = best_idx else {
                    break;
                };
                if incident.len() >= 3 && best_dot < 0.5 {
                    break;
                }
                used[chosen_idx] = true;
                let chosen = segs[chosen_idx];
                if best_next_is_end {
                    pts.push((chosen.x2, chosen.y2));
                    cur_key = ekeys[chosen_idx];
                } else {
                    pts.push((chosen.x1, chosen.y1));
                    cur_key = skeys[chosen_idx];
                }
            }

            let simplified = simplify_collinear(&pts, closed);
            if simplified.len() >= 2 {
                out.push(ChainedTracePolyline {
                    width_mm,
                    closed: closed && simplified.len() >= 3,
                    points_mm: simplified,
                });
            }
        };

        let mut degree_non2: Vec<((i64, i64), Vec<usize>)> = adj
            .iter()
            .filter(|(_, inc)| inc.len() != 2)
            .map(|(k, inc)| (*k, inc.clone()))
            .collect();
        degree_non2.sort_by_key(|(k, _)| *k);

        for (vkey, incident) in degree_non2 {
            for seg_idx in incident {
                let from_start = skeys[seg_idx] == vkey;
                walk_chain(seg_idx, from_start);
            }
        }
        for i in 0..segs.len() {
            walk_chain(i, true);
        }
    }
    out
}

pub fn push_continuous_copper_traces(
    mb: &mut MeshBuilder,
    segments: &[TraceSegInput],
    y0_m: f32,
    y1_m: f32,
) {
    let chains = chain_copper_segments(segments);
    for poly in chains {
        let n = poly.points_mm.len();
        if n < 2 {
            continue;
        }
        let hw = (poly.width_mm * 0.5).max(0.025);
        let seg_count = if poly.closed { n } else { n - 1 };
        let mut dirs: Vec<(f64, f64, f64)> = Vec::with_capacity(seg_count);
        for i in 0..seg_count {
            let a = poly.points_mm[i];
            let b = poly.points_mm[(i + 1) % n];
            let dx = b.0 - a.0;
            let dz = b.1 - a.1;
            let len = dx.hypot(dz).max(1e-6);
            dirs.push((dx / len, dz / len, len));
        }

        let mut left: Vec<(f64, f64)> = Vec::with_capacity(n + 4);
        let mut right: Vec<(f64, f64)> = Vec::with_capacity(n + 4);

        let push_end = |p: (f64, f64), ux: f64, uz: f64, l: &mut Vec<(f64, f64)>, r: &mut Vec<(f64, f64)>| {
            let (nx, nz) = (uz, -ux);
            l.push((p.0 + nx * hw, p.1 + nz * hw));
            r.push((p.0 - nx * hw, p.1 - nz * hw));
        };

        let push_corner = |p: (f64, f64), d0: (f64, f64, f64), d1: (f64, f64, f64), l: &mut Vec<(f64, f64)>, r: &mut Vec<(f64, f64)>| {
            let (n0x, n0z) = (d0.1, -d0.0);
            let (n1x, n1z) = (d1.1, -d1.0);
            let dot = d0.0 * d1.0 + d0.1 * d1.1;
            if dot > 0.999 {
                l.push((p.0 + n0x * hw, p.1 + n0z * hw));
                r.push((p.0 - n0x * hw, p.1 - n0z * hw));
                return;
            }
            let (mx, mz) = (n0x + n1x, n0z + n1z);
            let mlen = mx.hypot(mz);
            let adj_min = d0.2.min(d1.2);
            let max_inner = (hw * 1.85).min(adj_min * 0.9 + hw * 0.45);
            let cross = d0.0 * d1.1 - d0.1 * d1.0;

            if mlen < 1e-4 {
                l.push((p.0 + n0x * hw, p.1 + n0z * hw));
                r.push((p.0 - n0x * hw, p.1 - n0z * hw));
                l.push((p.0 + n1x * hw, p.1 + n1z * hw));
                r.push((p.0 - n1x * hw, p.1 - n1z * hw));
                return;
            }

            let (bx, bz) = (mx / mlen, mz / mlen);
            let denom = (bx * n0x + bz * n0z).max(0.12);
            let miter_len = hw / denom;

            if miter_len <= hw * 1.85 {
                let inner_clamped = miter_len.min(max_inner);
                let l_len = if cross > 0.0 { miter_len } else { inner_clamped };
                let r_len = if cross < 0.0 { miter_len } else { inner_clamped };
                l.push((p.0 + bx * l_len, p.1 + bz * l_len));
                r.push((p.0 - bx * r_len, p.1 - bz * r_len));
                return;
            }

            let inner_clamped = miter_len.min(max_inner);
            if cross >= 0.0 {
                let inner_pt = (p.0 - bx * inner_clamped, p.1 - bz * inner_clamped);
                l.push((p.0 + n0x * hw, p.1 + n0z * hw));
                r.push(inner_pt);
                l.push((p.0 + n1x * hw, p.1 + n1z * hw));
                r.push(inner_pt);
            } else {
                let inner_pt = (p.0 + bx * inner_clamped, p.1 + bz * inner_clamped);
                l.push(inner_pt);
                r.push((p.0 - n0x * hw, p.1 - n0z * hw));
                l.push(inner_pt);
                r.push((p.0 - n1x * hw, p.1 - n1z * hw));
            }
        };

        if poly.closed {
            for i in 0..n {
                push_corner(poly.points_mm[i], dirs[(i + n - 1) % n], dirs[i], &mut left, &mut right);
            }
            if !left.is_empty() {
                left.push(left[0]);
                right.push(right[0]);
            }
        } else {
            push_end(poly.points_mm[0], dirs[0].0, dirs[0].1, &mut left, &mut right);
            for i in 1..(n - 1) {
                push_corner(poly.points_mm[i], dirs[i - 1], dirs[i], &mut left, &mut right);
            }
            let ld = *dirs.last().unwrap();
            push_end(poly.points_mm[n - 1], ld.0, ld.1, &mut left, &mut right);
        }

        let to_m = |pt: (f64, f64), y: f32| [(pt.0 * 0.001) as f32, y, (pt.1 * 0.001) as f32];
        for i in 0..left.len().saturating_sub(1) {
            let (l0, l1) = (left[i], left[i + 1]);
            let (r0, r1) = (right[i], right[i + 1]);
            let lt0 = to_m(l0, y1_m);
            let lt1 = to_m(l1, y1_m);
            let rt0 = to_m(r0, y1_m);
            let rt1 = to_m(r1, y1_m);
            let lb0 = to_m(l0, y0_m);
            let lb1 = to_m(l1, y0_m);
            let rb0 = to_m(r0, y0_m);
            let rb1 = to_m(r1, y0_m);

            if (l0.0 - l1.0).hypot(l0.1 - l1.1) > 1e-6 && (r0.0 - r1.0).hypot(r0.1 - r1.1) > 1e-6 {
                mb.push_quad_checked(lt0, rt0, rt1, lt1, [0.0, 1.0, 0.0]);
                mb.push_quad_checked(lb0, lb1, rb1, rb0, [0.0, -1.0, 0.0]);
            } else if (l0.0 - l1.0).hypot(l0.1 - l1.1) > 1e-6 {
                mb.push_tri_checked(lt0, rt0, lt1, [0.0, 1.0, 0.0]);
                mb.push_tri_checked(lb0, lb1, rb0, [0.0, -1.0, 0.0]);
            } else if (r0.0 - r1.0).hypot(r0.1 - r1.1) > 1e-6 {
                mb.push_tri_checked(lt0, rt0, rt1, [0.0, 1.0, 0.0]);
                mb.push_tri_checked(lb0, rb1, rb0, [0.0, -1.0, 0.0]);
            }

            let ldx = l1.0 - l0.0;
            let ldz = l1.1 - l0.1;
            let llen = ldx.hypot(ldz);
            if llen > 1e-5 {
                mb.push_quad_checked(lt0, lt1, lb1, lb0, [(ldz / llen) as f32, 0.0, (-ldx / llen) as f32]);
            }
            let rdx = r1.0 - r0.0;
            let rdz = r1.1 - r0.1;
            let rlen = rdx.hypot(rdz);
            if rlen > 1e-5 {
                mb.push_quad_checked(rt0, rb0, rb1, rt1, [(-rdz / rlen) as f32, 0.0, (rdx / rlen) as f32]);
            }
        }

        if !poly.closed && !left.is_empty() {
            let (sl, sr) = (left[0], right[0]);
            let sdx = sr.0 - sl.0;
            let sdz = sr.1 - sl.1;
            let slen = sdx.hypot(sdz);
            if slen > 1e-5 {
                mb.push_quad_checked(
                    to_m(sl, y1_m),
                    to_m(sl, y0_m),
                    to_m(sr, y0_m),
                    to_m(sr, y1_m),
                    [(-sdz / slen) as f32, 0.0, (sdx / slen) as f32],
                );
            }
            let (el, er) = (*left.last().unwrap(), *right.last().unwrap());
            let edx = er.0 - el.0;
            let edz = er.1 - el.1;
            let elen = edx.hypot(edz);
            if elen > 1e-5 {
                mb.push_quad_checked(
                    to_m(el, y1_m),
                    to_m(er, y1_m),
                    to_m(er, y0_m),
                    to_m(el, y0_m),
                    [(edz / elen) as f32, 0.0, (-edx / elen) as f32],
                );
            }
        }
    }
}

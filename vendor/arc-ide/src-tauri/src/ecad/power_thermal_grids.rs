use kisi_pi::board::Board;
use kisi_pi::geom::BBox;
use kisi_pi::pi::{self, PiResult};
use kisi_pi::thermal::{self, ThermalResult};

use super::power_thermal_infer::{r2, r3};
use super::power_thermal_types::{SimFlowSegment, SimLayerFieldGrid, SimThermalGrid};

const MAX_GRID_DIM: usize = 104;
const MAX_FLOW_SEGMENTS_PER_RAIL: usize = 420;

fn sample_pi_voltage(res: &PiResult, layer: u16, p: [f64; 2]) -> Option<f64> {
    let g = res.layers.iter().find(|lg| lg.layer == layer)?;
    let i = ((p[0] - g.x0) / res.cell).floor() as isize;
    let j = ((p[1] - g.y0) / res.cell).floor() as isize;
    if i < 0 || j < 0 || i as usize >= g.nx || j as usize >= g.ny {
        return None;
    }
    let idx = g.offset + j as usize * g.nx + i as usize;
    let v = res.v.get(idx).copied()?;
    v.is_finite().then_some(v as f64)
}

pub(super) fn downsample_pi_grids(board: &Board, res: &PiResult) -> Vec<SimLayerFieldGrid> {
    let su = board.stackup();
    let v_ref = if res.ground { 0.0 } else { res.voltage.abs() };
    let max_drop_global = res.max_drop_mv.unwrap_or(0.0).max(0.01);
    let max_j_global = res.max_j.max(0.01);

    res.layers
        .iter()
        .filter_map(|lg| {
            if lg.nx == 0 || lg.ny == 0 {
                return None;
            }
            let step = (lg.nx.max(lg.ny) as f64 / MAX_GRID_DIM as f64).ceil().max(1.0) as usize;
            let nx = lg.nx.div_ceil(step);
            let ny = lg.ny.div_ceil(step);
            let mut drop_norm = vec![0u8; nx * ny];
            let mut j_norm = vec![0u8; nx * ny];
            let mut layer_copper = false;

            for oy in 0..ny {
                for ox in 0..nx {
                    let mut best_drop = -1.0f64;
                    let mut best_j = -1.0f64;
                    let mut has_cu = false;
                    for sy in 0..step {
                        let y = oy * step + sy;
                        if y >= lg.ny {
                            break;
                        }
                        for sx in 0..step {
                            let x = ox * step + sx;
                            if x >= lg.nx {
                                break;
                            }
                            let idx = lg.offset + y * lg.nx + x;
                            let v = res.v[idx];
                            if v.is_finite() {
                                has_cu = true;
                                let drop_mv = if res.ground {
                                    (v as f64).abs() * 1000.0
                                } else {
                                    (v_ref - (v as f64).abs()).max(0.0) * 1000.0
                                };
                                best_drop = best_drop.max(drop_mv);
                                let jv = res.j[idx];
                                if jv.is_finite() {
                                    best_j = best_j.max(jv as f64);
                                }
                            }
                        }
                    }
                    if has_cu {
                        layer_copper = true;
                        let out_idx = oy * nx + ox;
                        let dn = ((best_drop.max(0.0) / max_drop_global) * 254.0).round().clamp(0.0, 254.0) as u8;
                        let jn = ((best_j.max(0.0) / max_j_global) * 254.0).round().clamp(0.0, 254.0) as u8;
                        drop_norm[out_idx] = dn.saturating_add(1);
                        j_norm[out_idx] = jn.saturating_add(1);
                    }
                }
            }

            if !layer_copper {
                return None;
            }
            let layer_name = su
                .copper
                .get(lg.layer as usize)
                .map(|c| c.name.clone())
                .unwrap_or_else(|| format!("Layer{}", lg.layer));
            Some(SimLayerFieldGrid {
                layer_name,
                x0: lg.x0,
                y0: lg.y0,
                cell_mm: res.cell * step as f64,
                nx,
                ny,
                drop_mv_max: r3(max_drop_global),
                j_max: r2(max_j_global),
                drop_norm,
                j_norm,
            })
        })
        .collect()
}

pub(super) fn build_flow_segments(board: &Board, res: &PiResult) -> Vec<SimFlowSegment> {
    let Some(net_id) = pi::find_net(board, &res.net) else {
        return Vec::new();
    };
    let su = board.stackup();
    let mut segs: Vec<(f64, SimFlowSegment)> = Vec::new();

    for t in board.tracks.iter().filter(|t| t.net == net_id && !t.pad) {
        let len = ((t.b[0] - t.a[0]).powi(2) + (t.b[1] - t.a[1]).powi(2)).sqrt();
        if len < 0.02 {
            continue;
        }
        let va = sample_pi_voltage(res, t.layer, t.a);
        let vb = sample_pi_voltage(res, t.layer, t.b);
        let (x1, y1, x2, y2, grad) = match (va, vb) {
            (Some(a), Some(b)) => {
                // Conventional current flows from higher voltage to lower voltage
                let dv = a.abs() - b.abs();
                let grad = (dv.abs() / len) * t.width.max(0.1);
                if dv >= 0.0 {
                    (t.a[0], t.a[1], t.b[0], t.b[1], grad)
                } else {
                    (t.b[0], t.b[1], t.a[0], t.a[1], grad)
                }
            }
            _ => (t.a[0], t.a[1], t.b[0], t.b[1], t.width * 1e-4),
        };
        let layer_name = su
            .copper
            .get(t.layer as usize)
            .map(|c| c.name.clone())
            .unwrap_or_else(|| "F.Cu".into());
        segs.push((
            grad,
            SimFlowSegment {
                x1,
                y1,
                x2,
                y2,
                layer_name,
                width_mm: t.width,
                current_norm: grad as f32,
            },
        ));
    }

    segs.sort_by(|a, b| b.0.total_cmp(&a.0));
    segs.truncate(MAX_FLOW_SEGMENTS_PER_RAIL);
    let max_g = segs.first().map(|x| x.0).unwrap_or(1e-6).max(1e-9);
    segs.into_iter()
        .map(|(g, mut seg)| {
            seg.current_norm = (g / max_g).clamp(0.08, 1.0) as f32;
            seg
        })
        .collect()
}

pub(super) fn downsample_thermal_grid(th: &ThermalResult) -> Option<SimThermalGrid> {
    if th.nx == 0 || th.ny == 0 || th.layers.is_empty() {
        return None;
    }
    let step = (th.nx.max(th.ny) as f64 / MAX_GRID_DIM as f64).ceil().max(1.0) as usize;
    let nx = th.nx.div_ceil(step);
    let ny = th.ny.div_ceil(step);
    let plane_len = th.nx * th.ny;
    let top_off = 0usize;
    let bot_off = (th.layers.len().saturating_sub(1)) * plane_len;

    let mut t_min = f64::INFINITY;
    let mut t_max = f64::NEG_INFINITY;
    for &t in &th.t {
        if t.is_finite() {
            t_min = t_min.min(t as f64);
            t_max = t_max.max(t as f64);
        }
    }
    if !t_min.is_finite() {
        t_min = th.ambient_c;
        t_max = th.ambient_c + 1.0;
    }
    let span = (t_max - t_min).max(0.25);

    let sample_plane = |plane_off: usize| -> Vec<u8> {
        let mut out = vec![0u8; nx * ny];
        for oy in 0..ny {
            for ox in 0..nx {
                let mut sum = 0.0f64;
                let mut cnt = 0usize;
                for sy in 0..step {
                    let y = oy * step + sy;
                    if y >= th.ny {
                        break;
                    }
                    for sx in 0..step {
                        let x = ox * step + sx;
                        if x >= th.nx {
                            break;
                        }
                        let v = th.t[plane_off + y * th.nx + x];
                        if v.is_finite() {
                            sum += v as f64;
                            cnt += 1;
                        }
                    }
                }
                if cnt > 0 {
                    let avg = sum / cnt as f64;
                    let norm = (((avg - t_min) / span) * 254.0).round().clamp(0.0, 254.0) as u8;
                    out[oy * nx + ox] = norm.saturating_add(1);
                }
            }
        }
        out
    };

    Some(SimThermalGrid {
        x0: th.x0,
        y0: th.y0,
        cell_mm: th.cell * step as f64,
        nx,
        ny,
        t_min_c: r2(t_min),
        t_max_c: r2(t_max),
        top_norm: sample_plane(top_off),
        bottom_norm: sample_plane(bot_off),
    })
}

pub(super) fn ensure_outline_for_thermal(board: &mut Board) {
    if !thermal::outline_loops(board).is_empty() {
        return;
    }
    let mut bb = board.bbox.unwrap_or_else(BBox::empty);
    if !bb.is_valid() {
        for pad in &board.pads {
            bb.add(pad.at);
        }
        for tr in &board.tracks {
            bb.add(tr.a);
            bb.add(tr.b);
        }
    }
    if bb.is_valid() {
        let min_x = bb.min[0] - 2.0;
        let max_x = bb.max[0] + 2.0;
        let min_y = bb.min[1] - 2.0;
        let max_y = bb.max[1] + 2.0;
        board.outline.push(vec![
            [min_x, min_y],
            [max_x, min_y],
            [max_x, max_y],
            [min_x, max_y],
        ]);
    }
}


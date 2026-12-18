//! Pure-Rust polygon Earcut triangulator, sweep-line soldermask cutout generator,
//! 3D mesh extrusion builder, and stroke font renderer for `render_pcb_glb.rs`.

#[derive(Default, Clone)]
pub struct MeshBuilder {
    pub pos: Vec<f32>,
    pub norm: Vec<f32>,
    pub idx: Vec<u32>,
}

impl MeshBuilder {
    pub fn push_tri_checked(&mut self, a: [f32; 3], mut b: [f32; 3], mut c: [f32; 3], desired_n: [f32; 3]) {
        let ux = b[0] - a[0];
        let uy = b[1] - a[1];
        let uz = b[2] - a[2];
        let vx = c[0] - a[0];
        let vy = c[1] - a[1];
        let vz = c[2] - a[2];
        let cx = uy * vz - uz * vy;
        let cy = uz * vx - ux * vz;
        let cz = ux * vy - uy * vx;
        if cx * desired_n[0] + cy * desired_n[1] + cz * desired_n[2] < 0.0 {
            std::mem::swap(&mut b, &mut c);
        }
        let base = (self.pos.len() / 3) as u32;
        for p in [a, b, c] {
            self.pos.extend_from_slice(&p);
            self.norm.extend_from_slice(&desired_n);
        }
        self.idx.extend_from_slice(&[base, base + 1, base + 2]);
    }

    pub fn push_quad_checked(&mut self, p0: [f32; 3], p1: [f32; 3], p2: [f32; 3], p3: [f32; 3], n: [f32; 3]) {
        self.push_tri_checked(p0, p1, p2, n);
        self.push_tri_checked(p0, p2, p3, n);
    }

    pub fn push_flat_poly_y(&mut self, poly_mm: &[(f64, f64)], y_m: f32, ny: f32) {
        if poly_mm.len() < 3 {
            return;
        }
        let tris = earcut_triangulate(poly_mm);
        let n = [0.0, ny, 0.0];
        let base = (self.pos.len() / 3) as u32;
        let want_pos_y = ny >= 0.0;
        for &(x, z) in poly_mm {
            self.pos.extend_from_slice(&[(x * 0.001) as f32, y_m, (z * 0.001) as f32]);
            self.norm.extend_from_slice(&n);
        }
        for [i0, mut i1, mut i2] in tris {
            let (ax, az) = poly_mm[i0];
            let (bx, bz) = poly_mm[i1];
            let (cx, cz) = poly_mm[i2];
            // Cross product Y of (B-A) x (C-A) in (X, Z) = (bz-az)*(cx-ax) - (bx-ax)*(cz-az)
            let cy = (bz - az) * (cx - ax) - (bx - ax) * (cz - az);
            if (cy >= 0.0) != want_pos_y {
                std::mem::swap(&mut i1, &mut i2);
            }
            self.idx.extend_from_slice(&[base + i0 as u32, base + i1 as u32, base + i2 as u32]);
        }
    }

    pub fn push_prism(&mut self, poly_mm: &[(f64, f64)], y0_m: f32, y1_m: f32, top: bool, bot: bool, walls: bool) {
        if poly_mm.len() < 3 {
            return;
        }
        let area2 = signed_area_2(poly_mm);
        if area2.abs() < 1e-8 {
            return;
        }
        if top {
            self.push_flat_poly_y(poly_mm, y1_m, 1.0);
        }
        if bot {
            self.push_flat_poly_y(poly_mm, y0_m, -1.0);
        }
        if walls {
            let sign = if area2 > 0.0 { 1.0 } else { -1.0 };
            let n = poly_mm.len();
            for i in 0..n {
                let (x0, z0) = poly_mm[i];
                let (x1, z1) = poly_mm[(i + 1) % n];
                let dx = x1 - x0;
                let dz = z1 - z0;
                let len = dx.hypot(dz);
                if len < 1e-6 {
                    continue;
                }
                // Outward normal for CCW polygon (signed_area > 0 in Y-down) is (dz, -dx)
                let nx = ((dz / len) * sign) as f32;
                let nz = ((-dx / len) * sign) as f32;
                let p0 = [(x0 * 0.001) as f32, y0_m, (z0 * 0.001) as f32];
                let p1 = [(x1 * 0.001) as f32, y0_m, (z1 * 0.001) as f32];
                let p2 = [(x1 * 0.001) as f32, y1_m, (z1 * 0.001) as f32];
                let p3 = [(x0 * 0.001) as f32, y1_m, (z0 * 0.001) as f32];
                self.push_quad_checked(p0, p1, p2, p3, [nx, 0.0, nz]);
            }
        }
    }

    pub fn push_capsule(&mut self, x1: f64, z1: f64, x2: f64, z2: f64, width: f64, y0_m: f32, y1_m: f32, flat_y: Option<f32>) {
        let r = (width * 0.5).max(0.015);
        let dx = x2 - x1;
        let dz = z2 - z1;
        let len = dx.hypot(dz);
        let mut poly = Vec::with_capacity(14);
        if len < 1e-4 {
            for k in 0..10 {
                let a = (k as f64) * std::f64::consts::TAU / 10.0;
                poly.push((x1 + r * a.cos(), z1 + r * a.sin()));
            }
        } else {
            let base_ang = dz.atan2(dx);
            let steps = 5;
            for k in 0..=steps {
                let a = base_ang - std::f64::consts::FRAC_PI_2 + (k as f64 / steps as f64) * std::f64::consts::PI;
                poly.push((x2 + r * a.cos(), z2 + r * a.sin()));
            }
            for k in 0..=steps {
                let a = base_ang + std::f64::consts::FRAC_PI_2 + (k as f64 / steps as f64) * std::f64::consts::PI;
                poly.push((x1 + r * a.cos(), z1 + r * a.sin()));
            }
        }
        if let Some(fy) = flat_y {
            self.push_flat_poly_y(&poly, fy, if fy >= 0.0 { 1.0 } else { -1.0 });
        } else {
            self.push_prism(&poly, y0_m, y1_m, true, true, true);
        }
    }

    pub fn push_annulus_prism(
        &mut self,
        cx: f64,
        cz: f64,
        outer_rx: f64,
        outer_rz: f64,
        rot_deg: f64,
        inner_r: f64,
        y0_m: f32,
        y1_m: f32,
        segs: usize,
        inner_barrel: bool,
    ) {
        let n = segs.max(10);
        let rad = (-rot_deg).to_radians();
        let (cr, sr) = (rad.cos(), rad.sin());
        let xform = |lx: f64, lz: f64| -> (f64, f64) {
            (cx + lx * cr - lz * sr, cz + lx * sr + lz * cr)
        };
        let mut outer = Vec::with_capacity(n);
        for i in 0..n {
            let a = (i as f64) * std::f64::consts::TAU / (n as f64);
            outer.push(xform(outer_rx * a.cos(), outer_rz * a.sin()));
        }
        if inner_r <= 0.02 || inner_r >= outer_rx.min(outer_rz) - 0.01 {
            self.push_prism(&outer, y0_m, y1_m, true, true, true);
            return;
        }
        let mut inner = Vec::with_capacity(n);
        for i in 0..n {
            let a = (i as f64) * std::f64::consts::TAU / (n as f64);
            inner.push(xform(inner_r * a.cos(), inner_r * a.sin()));
        }
        for i in 0..n {
            let ni = (i + 1) % n;
            let o0 = [(outer[i].0 * 0.001) as f32, y1_m, (outer[i].1 * 0.001) as f32];
            let o1 = [(outer[ni].0 * 0.001) as f32, y1_m, (outer[ni].1 * 0.001) as f32];
            let i0 = [(inner[i].0 * 0.001) as f32, y1_m, (inner[i].1 * 0.001) as f32];
            let i1 = [(inner[ni].0 * 0.001) as f32, y1_m, (inner[ni].1 * 0.001) as f32];
            self.push_quad_checked(o0, o1, i1, i0, [0.0, 1.0, 0.0]);

            let bo0 = [o0[0], y0_m, o0[2]];
            let bo1 = [o1[0], y0_m, o1[2]];
            let bi0 = [i0[0], y0_m, i0[2]];
            let bi1 = [i1[0], y0_m, i1[2]];
            self.push_quad_checked(bo0, bi0, bi1, bo1, [0.0, -1.0, 0.0]);

            if inner_barrel {
                let mid_a = ((i as f64) + 0.5) * std::f64::consts::TAU / (n as f64);
                let inx = -((mid_a.cos() * cr - mid_a.sin() * sr) as f32);
                let inz = -((mid_a.cos() * sr + mid_a.sin() * cr) as f32);
                self.push_quad_checked(bi0, bi1, i1, i0, [inx, 0.0, inz]);
            }
        }
    }

    pub fn push_stroke_text(
        &mut self,
        text: &str,
        cx_mm: f64,
        cz_mm: f64,
        rot_ccw_deg: f64,
        height_mm: f64,
        stroke_mm: f64,
        mirrored: bool,
        y_m: f32,
    ) {
        let chars: Vec<char> = text.chars().filter(|c| !c.is_control()).collect();
        if chars.is_empty() {
            return;
        }
        let h = height_mm.clamp(0.35, 3.0);
        let cw = h * 0.62;
        let advance = h * 0.86;
        let sw = stroke_mm.clamp(0.06, 0.30);
        let total_w = (chars.len() as f64 - 1.0) * advance + cw;
        let rad = (-rot_ccw_deg).to_radians();
        let (cr, sr) = (rad.cos(), rad.sin());
        let xsign = if mirrored { -1.0 } else { 1.0 };
        for (idx, ch) in chars.iter().enumerate() {
            let x0 = (-total_w * 0.5 + (idx as f64) * advance) * xsign;
            for &(ax, ay, bx, by) in glyph_segments(*ch) {
                let lx0 = x0 + ax * cw * xsign;
                let ly0 = (0.5 - ay) * h;
                let lx1 = x0 + bx * cw * xsign;
                let ly1 = (0.5 - by) * h;
                let wx0 = cx_mm + lx0 * cr - ly0 * sr;
                let wz0 = cz_mm + lx0 * sr + ly0 * cr;
                let wx1 = cx_mm + lx1 * cr - ly1 * sr;
                let wz1 = cz_mm + lx1 * sr + ly1 * cr;
                self.push_capsule(wx0, wz0, wx1, wz1, sw, y_m, y_m, Some(y_m));
            }
        }
    }
}

pub fn signed_area_2(pts: &[(f64, f64)]) -> f64 {
    let n = pts.len();
    let mut sum = 0.0;
    for i in 0..n {
        let (x1, y1) = pts[i];
        let (x2, y2) = pts[(i + 1) % n];
        sum += x1 * y2 - x2 * y1;
    }
    sum
}

/// Simplifies dense KiCad copper zone polygons by dropping near-duplicate and collinear points.
pub fn simplify_zone_poly(pts: &[(f64, f64)], min_chord: f64) -> Vec<(f64, f64)> {
    if pts.len() <= 4 {
        return pts.to_vec();
    }
    let min_d2 = min_chord * min_chord;
    let mut dedup: Vec<(f64, f64)> = Vec::with_capacity(pts.len());
    for &p in pts {
        if let Some(&last) = dedup.last() {
            let dx = p.0 - last.0;
            let dy = p.1 - last.1;
            if dx * dx + dy * dy < min_d2 {
                continue;
            }
        }
        dedup.push(p);
    }
    while dedup.len() > 3 {
        let a = dedup[0];
        let b = *dedup.last().unwrap();
        if (a.0 - b.0).powi(2) + (a.1 - b.1).powi(2) < min_d2 {
            dedup.pop();
        } else {
            break;
        }
    }
    if dedup.len() <= 4 {
        return dedup;
    }
    let mut out = Vec::with_capacity(dedup.len());
    let n = dedup.len();
    for i in 0..n {
        let a = dedup[(i + n - 1) % n];
        let b = dedup[i];
        let c = dedup[(i + 1) % n];
        let cross = (b.0 - a.0) * (c.1 - a.1) - (b.1 - a.1) * (c.0 - a.0);
        let dot = (b.0 - a.0) * (c.0 - b.0) + (b.1 - a.1) * (c.1 - b.1);
        if cross.abs() < 1e-4 && dot >= 0.0 {
            continue;
        }
        out.push(b);
    }
    if out.len() >= 3 { out } else { dedup }
}

pub fn earcut_triangulate(pts: &[(f64, f64)]) -> Vec<[usize; 3]> {
    let n = pts.len();
    if n < 3 {
        return Vec::new();
    }
    if n == 3 {
        return vec![[0, 1, 2]];
    }
    let ccw = signed_area_2(pts) >= 0.0;
    let raw: Vec<usize> = if ccw { (0..n).collect() } else { (0..n).rev().collect() };
    let mut ring: Vec<usize> = Vec::with_capacity(raw.len());
    for idx in raw {
        if let Some(&prev) = ring.last() {
            let (dx, dy) = (pts[idx].0 - pts[prev].0, pts[idx].1 - pts[prev].1);
            if dx * dx + dy * dy < 1e-10 {
                continue;
            }
        }
        ring.push(idx);
    }
    while ring.len() > 3 {
        let a = pts[ring[0]];
        let b = pts[*ring.last().unwrap()];
        if (a.0 - b.0).powi(2) + (a.1 - b.1).powi(2) < 1e-10 {
            ring.pop();
        } else {
            break;
        }
    }
    let m = ring.len();
    if m < 3 {
        return Vec::new();
    }
    if m == 3 {
        return vec![[ring[0], ring[1], ring[2]]];
    }

    // O(N) convex fast-path (pads, rounded rects, outlines without notches)
    let mut any_reflex = false;
    let mut min_x = f64::INFINITY;
    let mut min_y = f64::INFINITY;
    let mut max_x = f64::NEG_INFINITY;
    let mut max_y = f64::NEG_INFINITY;
    for k in 0..m {
        let p = pts[ring[k]];
        min_x = min_x.min(p.0);
        min_y = min_y.min(p.1);
        max_x = max_x.max(p.0);
        max_y = max_y.max(p.1);
        let a = pts[ring[(k + m - 1) % m]];
        let c = pts[ring[(k + 1) % m]];
        if (p.0 - a.0) * (c.1 - a.1) - (p.1 - a.1) * (c.0 - a.0) < -1e-10 {
            any_reflex = true;
        }
    }
    if !any_reflex {
        let mut out = Vec::with_capacity(m - 2);
        for k in 1..(m - 1) {
            out.push([ring[0], ring[k], ring[k + 1]]);
        }
        return out;
    }

    // Doubly-linked vertex ring + uniform 2D spatial grid indexing ONLY reflex vertices
    const G: usize = 32;
    let span_x = (max_x - min_x).max(1e-6);
    let span_y = (max_y - min_y).max(1e-6);
    let cell_x = |x: f64| -> usize { (((x - min_x) / span_x) * (G as f64)).clamp(0.0, (G - 1) as f64) as usize };
    let cell_y = |y: f64| -> usize { (((y - min_y) / span_y) * (G as f64)).clamp(0.0, (G - 1) as f64) as usize };

    let mut prev: Vec<usize> = (0..m).map(|i| (i + m - 1) % m).collect();
    let mut next: Vec<usize> = (0..m).map(|i| (i + 1) % m).collect();
    let mut alive = vec![true; m];
    let mut is_reflex = vec![false; m];
    let mut buckets: Vec<Vec<usize>> = vec![Vec::new(); G * G];

    for k in 0..m {
        let a = pts[ring[prev[k]]];
        let b = pts[ring[k]];
        let c = pts[ring[next[k]]];
        if (b.0 - a.0) * (c.1 - a.1) - (b.1 - a.1) * (c.0 - a.0) <= 1e-10 {
            is_reflex[k] = true;
            let idx = cell_y(b.1) * G + cell_x(b.0);
            buckets[idx].push(k);
        }
    }

    let mut out = Vec::with_capacity(m - 2);
    let mut remaining = m;
    let mut cur = 0usize;
    let mut no_progress = 0usize;
    let mut pass = 0u8;

    while remaining > 3 {
        let k0 = prev[cur];
        let k1 = cur;
        let k2 = next[cur];
        let a = pts[ring[k0]];
        let b = pts[ring[k1]];
        let c = pts[ring[k2]];
        let cross = (b.0 - a.0) * (c.1 - a.1) - (b.1 - a.1) * (c.0 - a.0);
        let ear_ok = if pass == 0 {
            cross > 1e-10
        } else {
            cross >= -1e-9
        };
        if ear_ok {
            let tmin_x = a.0.min(b.0).min(c.0);
            let tmax_x = a.0.max(b.0).max(c.0);
            let tmin_y = a.1.min(b.1).min(c.1);
            let tmax_y = a.1.max(b.1).max(c.1);
            let gx0 = cell_x(tmin_x);
            let gx1 = cell_x(tmax_x);
            let gy0 = cell_y(tmin_y);
            let gy1 = cell_y(tmax_y);
            let mut has_inside = false;
            'grid: for gy in gy0..=gy1 {
                let row = gy * G;
                for gx in gx0..=gx1 {
                    for &rk in &buckets[row + gx] {
                        if !alive[rk] || !is_reflex[rk] || rk == k0 || rk == k1 || rk == k2 {
                            continue;
                        }
                        let p = pts[ring[rk]];
                        if p.0 < tmin_x - 1e-9 || p.0 > tmax_x + 1e-9 || p.1 < tmin_y - 1e-9 || p.1 > tmax_y + 1e-9 {
                            continue;
                        }
                        if point_in_tri(p, a, b, c) {
                            has_inside = true;
                            break 'grid;
                        }
                    }
                }
            }
            if !has_inside {
                if cross > 1e-11 {
                    out.push([ring[k0], ring[k1], ring[k2]]);
                }
                alive[k1] = false;
                next[k0] = k2;
                prev[k2] = k0;
                remaining -= 1;
                no_progress = 0;
                pass = 0;
                for &nb in &[k0, k2] {
                    if is_reflex[nb] {
                        let na = pts[ring[prev[nb]]];
                        let nb_p = pts[ring[nb]];
                        let nc = pts[ring[next[nb]]];
                        if (nb_p.0 - na.0) * (nc.1 - na.1) - (nb_p.1 - na.1) * (nc.0 - na.0) > 1e-10 {
                            is_reflex[nb] = false;
                        }
                    }
                }
                cur = k2;
                continue;
            }
        }
        cur = next[cur];
        no_progress += 1;
        if no_progress >= remaining {
            if pass == 0 {
                pass = 1;
                no_progress = 0;
            } else {
                break;
            }
        }
    }

    if remaining == 3 {
        let k0 = prev[cur];
        let k1 = cur;
        let k2 = next[cur];
        out.push([ring[k0], ring[k1], ring[k2]]);
    } else if remaining > 3 && remaining <= 128 {
        let mut tail = Vec::with_capacity(remaining);
        let start = cur;
        let mut v = start;
        for _ in 0..remaining {
            tail.push(ring[v]);
            v = next[v];
            if v == start {
                break;
            }
        }
        for k in 1..tail.len().saturating_sub(1) {
            out.push([tail[0], tail[k], tail[k + 1]]);
        }
    }
    out
}

fn point_in_tri(p: (f64, f64), a: (f64, f64), b: (f64, f64), c: (f64, f64)) -> bool {
    let c1 = (b.0 - a.0) * (p.1 - a.1) - (b.1 - a.1) * (p.0 - a.0);
    let c2 = (c.0 - b.0) * (p.1 - b.1) - (c.1 - b.1) * (p.0 - b.0);
    let c3 = (a.0 - c.0) * (p.1 - c.1) - (a.1 - c.1) * (p.0 - c.0);
    c1 >= -1e-9 && c2 >= -1e-9 && c3 >= -1e-9
}

/// Fast sweep-line rectangle complement for soldermask pad openings: returns non-overlapping
/// `(x0, y0, x1, y1)` strips covering `[bx0..bx1] x [by0..by1]` minus all `holes`.
pub fn subtract_rects_from_bounds(
    bx0: f64,
    by0: f64,
    bx1: f64,
    by1: f64,
    holes: &[(f64, f64, f64, f64)],
) -> Vec<(f64, f64, f64, f64)> {
    let mut ys = vec![by0, by1];
    for &(_, hy0, _, hy1) in holes {
        let c0 = hy0.clamp(by0, by1);
        let c1 = hy1.clamp(by0, by1);
        if c1 > c0 + 1e-4 {
            ys.push(c0);
            ys.push(c1);
        }
    }
    ys.sort_by(|a, b| a.total_cmp(b));
    ys.dedup_by(|a, b| (*a - *b).abs() < 1e-4);

    let mut out = Vec::new();
    for w in ys.windows(2) {
        let (y0, y1) = (w[0], w[1]);
        if y1 - y0 < 1e-4 {
            continue;
        }
        let ym = 0.5 * (y0 + y1);
        let mut x_ints: Vec<(f64, f64)> = holes
            .iter()
            .filter(|&&(hx0, hy0, hx1, hy1)| hy0 < ym && ym < hy1 && hx1 > bx0 && hx0 < bx1)
            .map(|&(hx0, _, hx1, _)| (hx0.max(bx0), hx1.min(bx1)))
            .collect();
        x_ints.sort_by(|a, b| a.0.total_cmp(&b.0));
        let mut cur_x = bx0;
        for (hx0, hx1) in x_ints {
            if hx0 > cur_x + 1e-4 {
                out.push((cur_x, y0, hx0, y1));
            }
            if hx1 > cur_x {
                cur_x = hx1;
            }
        }
        if bx1 > cur_x + 1e-4 {
            out.push((cur_x, y0, bx1, y1));
        }
    }
    out
}

/// Clips a convex/rect soldermask strip against a convex PCB outline polygon using Sutherland-Hodgman.
pub fn clip_rect_to_convex_poly(rect: (f64, f64, f64, f64), poly: &[(f64, f64)]) -> Vec<(f64, f64)> {
    let (rx0, ry0, rx1, ry1) = rect;
    let mut subject = vec![(rx0, ry0), (rx1, ry0), (rx1, ry1), (rx0, ry1)];
    if poly.len() < 3 {
        return subject;
    }
    let ccw = signed_area_2(poly) >= 0.0;
    let n = poly.len();
    for i in 0..n {
        let a = poly[i];
        let b = poly[(i + 1) % n];
        let (ea, eb) = if ccw { (a, b) } else { (b, a) };
        let inside = |p: (f64, f64)| -> bool {
            (eb.0 - ea.0) * (p.1 - ea.1) - (eb.1 - ea.1) * (p.0 - ea.0) >= -1e-7
        };
        let intersect = |p1: (f64, f64), p2: (f64, f64)| -> (f64, f64) {
            let dx1 = p2.0 - p1.0;
            let dy1 = p2.1 - p1.1;
            let dx2 = eb.0 - ea.0;
            let dy2 = eb.1 - ea.1;
            let denom = dx1 * dy2 - dy1 * dx2;
            if denom.abs() < 1e-12 {
                return p1;
            }
            let t = ((ea.0 - p1.0) * dy2 - (ea.1 - p1.1) * dx2) / denom;
            (p1.0 + t * dx1, p1.1 + t * dy1)
        };
        let mut next = Vec::with_capacity(subject.len() + 2);
        if subject.is_empty() {
            return next;
        }
        let mut prev = *subject.last().unwrap();
        for &cur in &subject {
            if inside(cur) {
                if !inside(prev) {
                    next.push(intersect(prev, cur));
                }
                next.push(cur);
            } else if inside(prev) {
                next.push(intersect(prev, cur));
            }
            prev = cur;
        }
        subject = next;
    }
    subject
}

fn glyph_segments(ch: char) -> &'static [(f64, f64, f64, f64)] {
    match ch.to_ascii_uppercase() {
        'A' => &[(0.0,0.0,0.5,1.0),(0.5,1.0,1.0,0.0),(0.2,0.4,0.8,0.4)],
        'B' => &[(0.0,0.0,0.0,1.0),(0.0,1.0,0.75,1.0),(0.75,1.0,1.0,0.78),(1.0,0.78,0.75,0.52),(0.0,0.52,0.8,0.52),(0.8,0.52,1.0,0.25),(1.0,0.25,0.75,0.0),(0.75,0.0,0.0,0.0)],
        'C' => &[(1.0,0.8,0.7,1.0),(0.7,1.0,0.25,1.0),(0.25,1.0,0.0,0.75),(0.0,0.75,0.0,0.25),(0.0,0.25,0.25,0.0),(0.25,0.0,0.7,0.0),(0.7,0.0,1.0,0.2)],
        'D' => &[(0.0,0.0,0.0,1.0),(0.0,1.0,0.65,1.0),(0.65,1.0,1.0,0.75),(1.0,0.75,1.0,0.25),(1.0,0.25,0.65,0.0),(0.65,0.0,0.0,0.0)],
        'E' => &[(1.0,1.0,0.0,1.0),(0.0,1.0,0.0,0.0),(0.0,0.0,1.0,0.0),(0.0,0.52,0.75,0.52)],
        'F' => &[(1.0,1.0,0.0,1.0),(0.0,1.0,0.0,0.0),(0.0,0.52,0.75,0.52)],
        'G' => &[(1.0,0.8,0.7,1.0),(0.7,1.0,0.25,1.0),(0.25,1.0,0.0,0.75),(0.0,0.75,0.0,0.25),(0.0,0.25,0.25,0.0),(0.25,0.0,0.85,0.0),(0.85,0.0,1.0,0.45),(1.0,0.45,0.55,0.45)],
        'H' => &[(0.0,0.0,0.0,1.0),(1.0,0.0,1.0,1.0),(0.0,0.5,1.0,0.5)],
        'I' => &[(0.2,1.0,0.8,1.0),(0.5,1.0,0.5,0.0),(0.2,0.0,0.8,0.0)],
        'J' => &[(0.9,1.0,0.9,0.25),(0.9,0.25,0.65,0.0),(0.65,0.0,0.25,0.0),(0.25,0.0,0.0,0.25)],
        'K' => &[(0.0,0.0,0.0,1.0),(1.0,1.0,0.0,0.45),(0.25,0.58,1.0,0.0)],
        'L' => &[(0.0,1.0,0.0,0.0),(0.0,0.0,1.0,0.0)],
        'M' => &[(0.0,0.0,0.0,1.0),(0.0,1.0,0.5,0.45),(0.5,0.45,1.0,1.0),(1.0,1.0,1.0,0.0)],
        'N' => &[(0.0,0.0,0.0,1.0),(0.0,1.0,1.0,0.0),(1.0,0.0,1.0,1.0)],
        'O' | '0' => &[(0.25,0.0,0.75,0.0),(0.75,0.0,1.0,0.25),(1.0,0.25,1.0,0.75),(1.0,0.75,0.75,1.0),(0.75,1.0,0.25,1.0),(0.25,1.0,0.0,0.75),(0.0,0.75,0.0,0.25),(0.0,0.25,0.25,0.0)],
        'P' => &[(0.0,0.0,0.0,1.0),(0.0,1.0,0.75,1.0),(0.75,1.0,1.0,0.75),(1.0,0.75,0.75,0.5),(0.75,0.5,0.0,0.5)],
        'Q' => &[(0.25,0.0,0.75,0.0),(0.75,0.0,1.0,0.25),(1.0,0.25,1.0,0.75),(1.0,0.75,0.75,1.0),(0.75,1.0,0.25,1.0),(0.25,1.0,0.0,0.75),(0.0,0.75,0.0,0.25),(0.0,0.25,0.25,0.0),(0.55,0.3,1.0,-0.05)],
        'R' => &[(0.0,0.0,0.0,1.0),(0.0,1.0,0.75,1.0),(0.75,1.0,1.0,0.75),(1.0,0.75,0.75,0.5),(0.75,0.5,0.0,0.5),(0.45,0.5,1.0,0.0)],
        'S' => &[(0.95,0.85,0.7,1.0),(0.7,1.0,0.25,1.0),(0.25,1.0,0.0,0.78),(0.0,0.78,0.2,0.55),(0.2,0.55,0.8,0.45),(0.8,0.45,1.0,0.22),(1.0,0.22,0.75,0.0),(0.75,0.0,0.25,0.0),(0.25,0.0,0.0,0.18)],
        'T' => &[(0.0,1.0,1.0,1.0),(0.5,1.0,0.5,0.0)],
        'U' => &[(0.0,1.0,0.0,0.25),(0.0,0.25,0.25,0.0),(0.25,0.0,0.75,0.0),(0.75,0.0,1.0,0.25),(1.0,0.25,1.0,1.0)],
        'V' => &[(0.0,1.0,0.5,0.0),(0.5,0.0,1.0,1.0)],
        'W' => &[(0.0,1.0,0.25,0.0),(0.25,0.0,0.5,0.55),(0.5,0.55,0.75,0.0),(0.75,0.0,1.0,1.0)],
        'X' => &[(0.0,0.0,1.0,1.0),(0.0,1.0,1.0,0.0)],
        'Y' => &[(0.0,1.0,0.5,0.5),(1.0,1.0,0.5,0.5),(0.5,0.5,0.5,0.0)],
        'Z' => &[(0.0,1.0,1.0,1.0),(1.0,1.0,0.0,0.0),(0.0,0.0,1.0,0.0)],
        '1' => &[(0.2,0.75,0.55,1.0),(0.55,1.0,0.55,0.0),(0.2,0.0,0.9,0.0)],
        '2' => &[(0.0,0.78,0.25,1.0),(0.25,1.0,0.75,1.0),(0.75,1.0,1.0,0.75),(1.0,0.75,0.0,0.0),(0.0,0.0,1.0,0.0)],
        '3' => &[(0.0,0.82,0.25,1.0),(0.25,1.0,0.75,1.0),(0.75,1.0,1.0,0.75),(1.0,0.75,0.75,0.5),(0.35,0.5,0.75,0.5),(0.75,0.5,1.0,0.25),(1.0,0.25,0.75,0.0),(0.75,0.0,0.2,0.0),(0.2,0.0,0.0,0.18)],
        '4' => &[(0.78,0.0,0.78,1.0),(0.78,1.0,0.0,0.35),(0.0,0.35,1.0,0.35)],
        '5' => &[(1.0,1.0,0.0,1.0),(0.0,1.0,0.0,0.55),(0.0,0.55,0.75,0.55),(0.75,0.55,1.0,0.32),(1.0,0.32,0.75,0.0),(0.75,0.0,0.2,0.0),(0.2,0.0,0.0,0.18)],
        '6' => &[(0.85,0.9,0.6,1.0),(0.6,1.0,0.2,1.0),(0.2,1.0,0.0,0.7),(0.0,0.7,0.0,0.2),(0.0,0.2,0.25,0.0),(0.25,0.0,0.75,0.0),(0.75,0.0,1.0,0.25),(1.0,0.25,0.75,0.5),(0.75,0.5,0.0,0.5)],
        '7' => &[(0.0,1.0,1.0,1.0),(1.0,1.0,0.3,0.0)],
        '8' => &[(0.25,0.5,0.75,0.5),(0.75,0.5,1.0,0.75),(1.0,0.75,0.75,1.0),(0.75,1.0,0.25,1.0),(0.25,1.0,0.0,0.75),(0.0,0.75,0.25,0.5),(0.25,0.5,0.0,0.25),(0.0,0.25,0.25,0.0),(0.25,0.0,0.75,0.0),(0.75,0.0,1.0,0.25),(1.0,0.25,0.75,0.5)],
        '9' => &[(1.0,0.5,0.25,0.5),(0.25,0.5,0.0,0.75),(0.0,0.75,0.25,1.0),(0.25,1.0,0.75,1.0),(0.75,1.0,1.0,0.75),(1.0,0.75,1.0,0.2),(1.0,0.2,0.75,0.0),(0.75,0.0,0.2,0.0)],
        '-' => &[(0.15,0.5,0.85,0.5)],
        '_' => &[(0.0,0.0,1.0,0.0)],
        '+' => &[(0.15,0.5,0.85,0.5),(0.5,0.2,0.5,0.8)],
        '.' => &[(0.45,0.0,0.55,0.12)],
        '/' => &[(0.1,0.0,0.9,1.0)],
        '*' => &[(0.1,0.2,0.9,0.8),(0.1,0.8,0.9,0.2),(0.5,0.1,0.5,0.9)],
        _ => &[],
    }
}

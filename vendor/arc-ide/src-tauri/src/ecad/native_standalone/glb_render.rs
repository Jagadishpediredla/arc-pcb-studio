//! Pure-Rust Binary glTF 2.0 (`.glb`) 3D PCB Generator.
//! Zero `kicad-cli` dependency — compiles `.kicad_pcb` directly into a standards-compliant
//! PBR `.glb` with FR4 substrate, translucent soldermask, multi-layer copper traces & zones,
//! ENIG gold pads & vias, silkscreen markings, and procedural 3D component packages named by
//! reference designator so `Pcb3DViewer` picking, Edit Mode, X-ray, and choreography work
//! identically to native KiCad 3D exports.

use super::super::cache::{check_cached_artifacts, compute_revision_hash, write_manifest};
use super::super::render::EcadRenderResult;
use super::NATIVE_ENGINE_VERSION;
use crate::pcb::model::{FootprintSemantic, PcbBoard};
use crate::pcb::sexpr::parse_sexpr;
use serde_json::json;
use std::collections::BTreeMap;
use std::f32::consts::PI;
use std::fs;
use std::path::Path;

const MM_TO_M: f32 = 0.001;

#[derive(Default)]
struct MeshBuf {
    positions: Vec<[f32; 3]>,
    normals: Vec<[f32; 3]>,
    indices: Vec<u32>,
}

impl MeshBuf {
    fn is_empty(&self) -> bool {
        self.indices.is_empty()
    }

    fn push_quad(&mut self, p0: [f32; 3], p1: [f32; 3], p2: [f32; 3], p3: [f32; 3], n: [f32; 3]) {
        let base = self.positions.len() as u32;
        self.positions.extend_from_slice(&[p0, p1, p2, p3]);
        self.normals.extend_from_slice(&[n, n, n, n]);
        self.indices
            .extend_from_slice(&[base, base + 1, base + 2, base, base + 2, base + 3]);
    }

    /// Adds an axis-aligned box rotated around Y by `rot_rad` centered at `(cx, cy, cz)` with full dims `(sx, sy, sz)`.
    fn add_oriented_box(
        &mut self,
        cx: f32,
        cy: f32,
        cz: f32,
        sx: f32,
        sy: f32,
        sz: f32,
        rot_rad: f32,
    ) {
        let hx = sx * 0.5;
        let hy = sy * 0.5;
        let hz = sz * 0.5;
        if hx <= 1e-7 || hy <= 1e-7 || hz <= 1e-7 {
            return;
        }
        let cos = rot_rad.cos();
        let sin = rot_rad.sin();
        let xform = |lx: f32, ly: f32, lz: f32| -> [f32; 3] {
            [cx + lx * cos - lz * sin, cy + ly, cz + lx * sin + lz * cos]
        };
        let nform = |nx: f32, ny: f32, nz: f32| -> [f32; 3] {
            [nx * cos - nz * sin, ny, nx * sin + nz * cos]
        };

        // +Y (top)
        self.push_quad(
            xform(-hx, hy, hz),
            xform(hx, hy, hz),
            xform(hx, hy, -hz),
            xform(-hx, hy, -hz),
            [0.0, 1.0, 0.0],
        );
        // -Y (bottom)
        self.push_quad(
            xform(-hx, -hy, -hz),
            xform(hx, -hy, -hz),
            xform(hx, -hy, hz),
            xform(-hx, -hy, hz),
            [0.0, -1.0, 0.0],
        );
        // +Z
        self.push_quad(
            xform(-hx, -hy, hz),
            xform(hx, -hy, hz),
            xform(hx, hy, hz),
            xform(-hx, hy, hz),
            nform(0.0, 0.0, 1.0),
        );
        // -Z
        self.push_quad(
            xform(hx, -hy, -hz),
            xform(-hx, -hy, -hz),
            xform(-hx, hy, -hz),
            xform(hx, hy, -hz),
            nform(0.0, 0.0, -1.0),
        );
        // +X
        self.push_quad(
            xform(hx, -hy, hz),
            xform(hx, -hy, -hz),
            xform(hx, hy, -hz),
            xform(hx, hy, hz),
            nform(1.0, 0.0, 0.0),
        );
        // -X
        self.push_quad(
            xform(-hx, -hy, -hz),
            xform(-hx, -hy, hz),
            xform(-hx, hy, hz),
            xform(-hx, hy, -hz),
            nform(-1.0, 0.0, 0.0),
        );
    }

    /// Adds a vertical cylinder centered at `(cx, cy, cz)` with radius `r`, height `h`, and `segs` sides.
    fn add_cylinder(&mut self, cx: f32, cy: f32, cz: f32, r: f32, h: f32, segs: usize) {
        if r <= 1e-7 || h <= 1e-7 || segs < 6 {
            return;
        }
        let hy = h * 0.5;
        let top_y = cy + hy;
        let bot_y = cy - hy;

        // Side wall
        for i in 0..segs {
            let a0 = (i as f32 / segs as f32) * 2.0 * PI;
            let a1 = ((i + 1) as f32 / segs as f32) * 2.0 * PI;
            let (c0, s0) = (a0.cos(), a0.sin());
            let (c1, s1) = (a1.cos(), a1.sin());
            let nx = ((c0 + c1) * 0.5);
            let nz = ((s0 + s1) * 0.5);
            let nlen = (nx * nx + nz * nz).sqrt().max(1e-5);
            let n = [nx / nlen, 0.0, nz / nlen];
            self.push_quad(
                [cx + r * c0, bot_y, cz + r * s0],
                [cx + r * c1, bot_y, cz + r * s1],
                [cx + r * c1, top_y, cz + r * s1],
                [cx + r * c0, top_y, cz + r * s0],
                n,
            );
        }

        // Top & bottom caps
        let top_center = self.positions.len() as u32;
        self.positions.push([cx, top_y, cz]);
        self.normals.push([0.0, 1.0, 0.0]);
        for i in 0..segs {
            let a = (i as f32 / segs as f32) * 2.0 * PI;
            self.positions.push([cx + r * a.cos(), top_y, cz + r * a.sin()]);
            self.normals.push([0.0, 1.0, 0.0]);
        }
        for i in 0..segs as u32 {
            let next = (i + 1) % segs as u32;
            self.indices
                .extend_from_slice(&[top_center, top_center + 1 + next, top_center + 1 + i]);
        }

        let bot_center = self.positions.len() as u32;
        self.positions.push([cx, bot_y, cz]);
        self.normals.push([0.0, -1.0, 0.0]);
        for i in 0..segs {
            let a = (i as f32 / segs as f32) * 2.0 * PI;
            self.positions.push([cx + r * a.cos(), bot_y, cz + r * a.sin()]);
            self.normals.push([0.0, -1.0, 0.0]);
        }
        for i in 0..segs as u32 {
            let next = (i + 1) % segs as u32;
            self.indices
                .extend_from_slice(&[bot_center, bot_center + 1 + i, bot_center + 1 + next]);
        }
    }

    /// Adds a horizontal track segment from `(x1, z1)` to `(x2, z2)` at elevation `cy` with width `w` and thickness `t`.
    fn add_track_segment(&mut self, x1: f32, z1: f32, x2: f32, z2: f32, cy: f32, w: f32, t: f32) {
        let dx = x2 - x1;
        let dz = z2 - z1;
        let len = dx.hypot(dz);
        if len < 1e-6 {
            self.add_cylinder(x1, cy, z1, w * 0.5, t, 8);
            return;
        }
        let mx = (x1 + x2) * 0.5;
        let mz = (z1 + z2) * 0.5;
        let rot = dz.atan2(dx);
        self.add_oriented_box(mx, cy, mz, len + w * 0.5, t, w, rot);
    }

    /// Adds a thin horizontal polygon slab (triangle fan around centroid; convex/near-convex pours).
    fn add_polygon_slab(&mut self, pts: &[(f32, f32)], cy: f32, t: f32) {
        if pts.len() < 3 {
            return;
        }
        let mut cx = 0.0f32;
        let mut cz = 0.0f32;
        for &(x, z) in pts {
            cx += x;
            cz += z;
        }
        cx /= pts.len() as f32;
        cz /= pts.len() as f32;
        let top_y = cy + t * 0.5;
        let base = self.positions.len() as u32;
        self.positions.push([cx, top_y, cz]);
        self.normals.push([0.0, 1.0, 0.0]);
        for &(x, z) in pts {
            self.positions.push([x, top_y, z]);
            self.normals.push([0.0, 1.0, 0.0]);
        }
        let n = pts.len() as u32;
        for i in 0..n {
            let next = (i + 1) % n;
            self.indices
                .extend_from_slice(&[base, base + 1 + next, base + 1 + i]);
        }
    }
}

struct GlbMaterial {
    name: String,
    base_color: [f32; 4],
    metallic: f32,
    roughness: f32,
    alpha_blend: bool,
}

struct GlbNodeSpec {
    name: String,
    primitives: Vec<(usize, MeshBuf)>, // (material_idx, geometry)
}

fn pack_glb(materials: &[GlbMaterial], nodes: &[GlbNodeSpec]) -> Result<Vec<u8>, String> {
    let mut bin: Vec<u8> = Vec::with_capacity(256 * 1024);
    let mut buffer_views = Vec::new();
    let mut accessors = Vec::new();
    let mut gltf_meshes = Vec::new();
    let mut gltf_nodes = Vec::new();
    let mut scene_nodes = Vec::new();

    let push_bytes = |bin: &mut Vec<u8>, bytes: &[u8]| -> (usize, usize) {
        while bin.len() % 4 != 0 {
            bin.push(0);
        }
        let offset = bin.len();
        bin.extend_from_slice(bytes);
        (offset, bytes.len())
    };

    for node in nodes {
        let mut prim_json = Vec::new();
        for (mat_idx, mesh) in &node.primitives {
            if mesh.is_empty() {
                continue;
            }
            // Positions
            let mut min_p = [f32::INFINITY; 3];
            let mut max_p = [f32::NEG_INFINITY; 3];
            let mut pos_bytes = Vec::with_capacity(mesh.positions.len() * 12);
            for p in &mesh.positions {
                for k in 0..3 {
                    min_p[k] = min_p[k].min(p[k]);
                    max_p[k] = max_p[k].max(p[k]);
                    pos_bytes.extend_from_slice(&p[k].to_le_bytes());
                }
            }
            let (pos_off, pos_len) = push_bytes(&mut bin, &pos_bytes);
            let pos_bv = buffer_views.len();
            buffer_views.push(json!({
                "buffer": 0,
                "byteOffset": pos_off,
                "byteLength": pos_len,
                "target": 34962
            }));
            let pos_acc = accessors.len();
            accessors.push(json!({
                "bufferView": pos_bv,
                "componentType": 5126,
                "count": mesh.positions.len(),
                "type": "VEC3",
                "min": min_p,
                "max": max_p
            }));

            // Normals
            let mut norm_bytes = Vec::with_capacity(mesh.normals.len() * 12);
            for n in &mesh.normals {
                for k in 0..3 {
                    norm_bytes.extend_from_slice(&n[k].to_le_bytes());
                }
            }
            let (norm_off, norm_len) = push_bytes(&mut bin, &norm_bytes);
            let norm_bv = buffer_views.len();
            buffer_views.push(json!({
                "buffer": 0,
                "byteOffset": norm_off,
                "byteLength": norm_len,
                "target": 34962
            }));
            let norm_acc = accessors.len();
            accessors.push(json!({
                "bufferView": norm_bv,
                "componentType": 5126,
                "count": mesh.normals.len(),
                "type": "VEC3"
            }));

            // Indices (u32 = componentType 5125)
            let mut idx_bytes = Vec::with_capacity(mesh.indices.len() * 4);
            for &idx in &mesh.indices {
                idx_bytes.extend_from_slice(&idx.to_le_bytes());
            }
            let (idx_off, idx_len) = push_bytes(&mut bin, &idx_bytes);
            let idx_bv = buffer_views.len();
            buffer_views.push(json!({
                "buffer": 0,
                "byteOffset": idx_off,
                "byteLength": idx_len,
                "target": 34963
            }));
            let idx_acc = accessors.len();
            accessors.push(json!({
                "bufferView": idx_bv,
                "componentType": 5125,
                "count": mesh.indices.len(),
                "type": "SCALAR"
            }));

            prim_json.push(json!({
                "attributes": {
                    "POSITION": pos_acc,
                    "NORMAL": norm_acc
                },
                "indices": idx_acc,
                "material": mat_idx
            }));
        }

        if prim_json.is_empty() {
            continue;
        }
        let mesh_idx = gltf_meshes.len();
        gltf_meshes.push(json!({
            "name": node.name,
            "primitives": prim_json
        }));
        let node_idx = gltf_nodes.len();
        gltf_nodes.push(json!({
            "name": node.name,
            "mesh": mesh_idx
        }));
        scene_nodes.push(node_idx);
    }

    while bin.len() % 4 != 0 {
        bin.push(0);
    }

    let mat_json: Vec<_> = materials
        .iter()
        .map(|m| {
            let mut obj = json!({
                "name": m.name,
                "pbrMetallicRoughness": {
                    "baseColorFactor": m.base_color,
                    "metallicFactor": m.metallic,
                    "roughnessFactor": m.roughness
                },
                "doubleSided": false
            });
            if m.alpha_blend {
                obj["alphaMode"] = json!("BLEND");
            }
            obj
        })
        .collect();

    let gltf = json!({
        "asset": {
            "version": "2.0",
            "generator": format!("ARC PCB Studio {}", NATIVE_ENGINE_VERSION)
        },
        "scene": 0,
        "scenes": [{ "name": "PCB_Scene", "nodes": scene_nodes }],
        "nodes": gltf_nodes,
        "meshes": gltf_meshes,
        "materials": mat_json,
        "buffers": [{ "byteLength": bin.len() }],
        "bufferViews": buffer_views,
        "accessors": accessors
    });

    let mut json_bytes = serde_json::to_vec(&gltf).map_err(|e| e.to_string())?;
    while json_bytes.len() % 4 != 0 {
        json_bytes.push(b' ');
    }

    let total_len = 12 + 8 + json_bytes.len() + 8 + bin.len();
    let mut out = Vec::with_capacity(total_len);
    // GLB Header
    out.extend_from_slice(&0x46546C67u32.to_le_bytes()); // "glTF"
    out.extend_from_slice(&2u32.to_le_bytes()); // version 2
    out.extend_from_slice(&(total_len as u32).to_le_bytes());
    // JSON Chunk
    out.extend_from_slice(&(json_bytes.len() as u32).to_le_bytes());
    out.extend_from_slice(&0x4E4F534Au32.to_le_bytes()); // "JSON"
    out.extend_from_slice(&json_bytes);
    // BIN Chunk
    out.extend_from_slice(&(bin.len() as u32).to_le_bytes());
    out.extend_from_slice(&0x004E4942u32.to_le_bytes()); // "BIN\0"
    out.extend_from_slice(&bin);
    Ok(out)
}

fn board_bounds(board: &PcbBoard) -> (f64, f64, f64, f64) {
    let mut min_x = f64::INFINITY;
    let mut min_y = f64::INFINITY;
    let mut max_x = f64::NEG_INFINITY;
    let mut max_y = f64::NEG_INFINITY;
    for e in &board.edge_cuts {
        min_x = min_x.min(e.start.x).min(e.end.x);
        max_x = max_x.max(e.start.x).max(e.end.x);
        min_y = min_y.min(e.start.y).min(e.end.y);
        max_y = max_y.max(e.start.y).max(e.end.y);
    }
    if !min_x.is_finite() || max_x <= min_x || max_y <= min_y {
        for fp in &board.footprints {
            let hw = (fp.courtyard_width * 0.5).max(2.0);
            let hh = (fp.courtyard_length * 0.5).max(2.0);
            min_x = min_x.min(fp.x - hw);
            max_x = max_x.max(fp.x + hw);
            min_y = min_y.min(fp.y - hh);
            max_y = max_y.max(fp.y + hh);
        }
        if !min_x.is_finite() {
            return (0.0, 0.0, 60.0, 40.0);
        }
        min_x -= 3.0;
        min_y -= 3.0;
        max_x += 3.0;
        max_y += 3.0;
    }
    (min_x, min_y, max_x, max_y)
}

fn build_component_node(
    fp: &FootprintSemantic,
    cx_mm: f64,
    cy_mm: f64,
    half_t: f32,
    mat_ic: usize,
    mat_res: usize,
    mat_cap: usize,
    mat_metal: usize,
    mat_gold: usize,
    mat_led: usize,
    mat_silk: usize,
    mat_header: usize,
) -> GlbNodeSpec {
    let is_bottom = fp.layer == "B.Cu";
    let dir: f32 = if is_bottom { -1.0 } else { 1.0 };
    let base_y = dir * (half_t + 0.04 * MM_TO_M);
    let rot_rad = (fp.rotation as f32).to_radians();

    let body_center = fp.world_body_center();
    let bx = ((body_center.x - cx_mm) as f32) * MM_TO_M;
    let bz = ((body_center.y - cy_mm) as f32) * MM_TO_M;

    let bw_mm = fp.body_width.max(fp.courtyard_width * 0.72).clamp(0.6, 45.0) as f32;
    let bl_mm = fp.body_length.max(fp.courtyard_length * 0.72).clamp(0.4, 45.0) as f32;

    let ref_up = fp.reference.to_ascii_uppercase();
    let lib_lo = fp.library_link.to_ascii_lowercase();
    let val_lo = fp.value.to_ascii_lowercase();

    let mut body_mesh = MeshBuf::default();
    let mut metal_mesh = MeshBuf::default();
    let mut accent_mesh = MeshBuf::default();

    let is_usb = lib_lo.contains("usb") || val_lo.contains("usb");
    let is_header = lib_lo.contains("pinheader")
        || lib_lo.contains("pinsocket")
        || lib_lo.contains("conn_")
        || lib_lo.contains("terminal")
        || ref_up.starts_with('J')
        || ref_up.starts_with('P');
    let is_electrolytic = (ref_up.starts_with('C') && (lib_lo.contains("cp_") || lib_lo.contains("radial") || lib_lo.contains("elec")));
    let is_led = ref_up.starts_with("LED")
        || (ref_up.starts_with('D') && (lib_lo.contains("led") || val_lo.contains("led")));
    let is_crystal = ref_up.starts_with('Y') || ref_up.starts_with('X') || lib_lo.contains("crystal");
    let is_switch = ref_up.starts_with("SW") || lib_lo.contains("switch") || lib_lo.contains("button");
    let is_res = ref_up.starts_with('R') || ref_up.starts_with("RN");
    let is_cap = ref_up.starts_with('C');
    let is_ind = ref_up.starts_with('L') || ref_up.starts_with("FB");

    let primary_mat = if is_usb || is_crystal {
        let h_mm = fp.body_height.clamp(1.2, 4.0) as f32;
        let h = h_mm * MM_TO_M;
        metal_mesh.add_oriented_box(bx, base_y + dir * h * 0.5, bz, bw_mm * MM_TO_M, h, bl_mm * MM_TO_M, rot_rad);
        if is_usb {
            // Inner dark port cavity face
            body_mesh.add_oriented_box(
                bx,
                base_y + dir * h * 0.5,
                bz,
                (bw_mm * 0.72) * MM_TO_M,
                h * 0.55,
                (bl_mm * 0.92) * MM_TO_M,
                rot_rad,
            );
        }
        mat_ic
    } else if is_electrolytic {
        let r = (bw_mm.min(bl_mm) * 0.45).max(1.2) * MM_TO_M;
        let h = (fp.body_height.clamp(3.5, 9.0) as f32) * MM_TO_M;
        metal_mesh.add_cylinder(bx, base_y + dir * h * 0.5, bz, r, h, 18);
        body_mesh.add_oriented_box(bx, base_y + dir * 0.35 * MM_TO_M, bz, bw_mm * MM_TO_M, 0.7 * MM_TO_M, bl_mm * MM_TO_M, rot_rad);
        mat_ic
    } else if is_header {
        let shroud_h = (fp.body_height.clamp(2.2, 5.5) as f32).min(3.0) * MM_TO_M;
        body_mesh.add_oriented_box(
            bx,
            base_y + dir * shroud_h * 0.5,
            bz,
            bw_mm * MM_TO_M,
            shroud_h,
            bl_mm * MM_TO_M,
            rot_rad,
        );
        // Protruding gold header pins at each pad
        for pad in &fp.pads {
            let wc = fp.world_pad_center(pad);
            let px = ((wc.x - cx_mm) as f32) * MM_TO_M;
            let pz = ((wc.y - cy_mm) as f32) * MM_TO_M;
            let pin_h = (shroud_h + 3.2 * MM_TO_M);
            accent_mesh.add_oriented_box(
                px,
                base_y + dir * pin_h * 0.5,
                pz,
                0.64 * MM_TO_M,
                pin_h,
                0.64 * MM_TO_M,
                rot_rad,
            );
        }
        mat_header
    } else if is_led {
        let h = (fp.body_height.clamp(0.7, 2.2) as f32) * MM_TO_M;
        body_mesh.add_oriented_box(
            bx,
            base_y + dir * (h * 0.25),
            bz,
            bw_mm * MM_TO_M,
            h * 0.5,
            bl_mm * MM_TO_M,
            rot_rad,
        );
        accent_mesh.add_cylinder(
            bx,
            base_y + dir * (h * 0.75),
            bz,
            (bw_mm.min(bl_mm) * 0.36) * MM_TO_M,
            h * 0.65,
            14,
        );
        mat_silk
    } else if is_switch {
        let h = (fp.body_height.clamp(1.6, 3.8) as f32) * MM_TO_M;
        metal_mesh.add_oriented_box(
            bx,
            base_y + dir * (h * 0.35),
            bz,
            bw_mm * MM_TO_M,
            h * 0.7,
            bl_mm * MM_TO_M,
            rot_rad,
        );
        body_mesh.add_cylinder(
            bx,
            base_y + dir * (h * 0.85),
            bz,
            (bw_mm.min(bl_mm) * 0.28) * MM_TO_M,
            h * 0.55,
            14,
        );
        mat_ic
    } else if is_res || is_cap || is_ind {
        // Two-terminal SMD chip passive: center body + metallic end terminations
        let h = (fp.body_height.clamp(0.45, 2.0) as f32) * MM_TO_M;
        let sx = (bw_mm * 0.68).max(0.45) * MM_TO_M;
        let sz = (bl_mm * 0.85).max(0.35) * MM_TO_M;
        body_mesh.add_oriented_box(bx, base_y + dir * h * 0.5, bz, sx, h, sz, rot_rad);
        let cap_w = (bw_mm * 0.22).max(0.2) * MM_TO_M;
        let off = (bw_mm * 0.38) * MM_TO_M;
        let cos = rot_rad.cos();
        let sin = rot_rad.sin();
        metal_mesh.add_oriented_box(
            bx + off * cos,
            base_y + dir * h * 0.5,
            bz + off * sin,
            cap_w,
            h * 1.02,
            sz * 1.02,
            rot_rad,
        );
        metal_mesh.add_oriented_box(
            bx - off * cos,
            base_y + dir * h * 0.5,
            bz - off * sin,
            cap_w,
            h * 1.02,
            sz * 1.02,
            rot_rad,
        );
        if is_cap {
            mat_cap
        } else {
            mat_res
        }
    } else {
        // IC / MCU / Regulator / Diode / Transistor package
        let h = (fp.body_height.clamp(0.85, 3.2) as f32) * MM_TO_M;
        let pkg_w = (bw_mm * 0.78).max(1.0) * MM_TO_M;
        let pkg_l = (bl_mm * 0.78).max(1.0) * MM_TO_M;
        body_mesh.add_oriented_box(
            bx,
            base_y + dir * (h * 0.5 + 0.08 * MM_TO_M),
            bz,
            pkg_w,
            h,
            pkg_l,
            rot_rad,
        );
        // Pin-1 white index dot on package top
        let dot_off_x = -pkg_w * 0.32;
        let dot_off_z = -pkg_l * 0.32;
        let cos = rot_rad.cos();
        let sin = rot_rad.sin();
        accent_mesh.add_cylinder(
            bx + dot_off_x * cos - dot_off_z * sin,
            base_y + dir * (h + 0.11 * MM_TO_M),
            bz + dot_off_x * sin + dot_off_z * cos,
            (pkg_w.min(pkg_l) * 0.09).clamp(0.15 * MM_TO_M, 0.55 * MM_TO_M),
            0.05 * MM_TO_M,
            10,
        );
        // Metallic leads connecting pads up into package sides
        for pad in &fp.pads {
            if pad.pad_type == "np_thru_hole" {
                continue;
            }
            let wc = fp.world_pad_center(pad);
            let px = ((wc.x - cx_mm) as f32) * MM_TO_M;
            let pz = ((wc.y - cy_mm) as f32) * MM_TO_M;
            let lw = (pad.width.min(pad.height) * 0.65).clamp(0.18, 0.8) as f32 * MM_TO_M;
            let lh = (h * 0.48).max(0.25 * MM_TO_M);
            metal_mesh.add_oriented_box(
                px,
                base_y + dir * lh * 0.5,
                pz,
                lw,
                lh,
                lw,
                rot_rad,
            );
        }
        mat_ic
    };

    let accent_mat = if is_header {
        mat_gold
    } else if is_led {
        mat_led
    } else {
        mat_silk
    };

    let mut primitives = Vec::new();
    if !body_mesh.is_empty() {
        primitives.push((primary_mat, body_mesh));
    }
    if !metal_mesh.is_empty() {
        primitives.push((mat_metal, metal_mesh));
    }
    if !accent_mesh.is_empty() {
        primitives.push((accent_mat, accent_mesh));
    }

    GlbNodeSpec {
        name: fp.reference.clone(),
        primitives,
    }
}

pub fn render_pcb_3d_glb_native(
    project_root: &Path,
    pcb_path: &Path,
    force: bool,
) -> Result<EcadRenderResult, String> {
    if !pcb_path.is_file() {
        return Err(format!("PCB file not found: {}", pcb_path.display()));
    }
    let rev = compute_revision_hash(
        &[pcb_path.to_path_buf()],
        NATIVE_ENGINE_VERSION,
        "pcb_glb",
        "native_glb_v1",
    );
    let lookup = check_cached_artifacts(project_root, "pcb_glb", &rev)?;
    if !force && lookup.hit {
        return Ok(EcadRenderResult {
            kind: "pcb_glb".to_string(),
            revision_hash: rev,
            cache_hit: true,
            artifact_paths: lookup.artifacts,
            named_layers: BTreeMap::new(),
        });
    }

    let raw = fs::read_to_string(pcb_path)
        .map_err(|e| format!("Failed reading PCB {}: {}", pcb_path.display(), e))?;
    let ast = parse_sexpr(&raw).map_err(|e| format!("Failed parsing PCB S-expr: {}", e))?;
    let board = PcbBoard::from_ast(&ast)?;

    let (min_x, min_y, max_x, max_y) = board_bounds(&board);
    let cx_mm = (min_x + max_x) * 0.5;
    let cy_mm = (min_y + max_y) * 0.5;
    let bw_m = ((max_x - min_x).max(5.0) as f32) * MM_TO_M;
    let bh_m = ((max_y - min_y).max(5.0) as f32) * MM_TO_M;
    let board_t_m = (board.board_thickness_mm.clamp(0.6, 3.2) as f32) * MM_TO_M;
    let half_t = board_t_m * 0.5;

    // Materials table
    let materials = vec![
        // 0: FR4 substrate core
        GlbMaterial {
            name: "FR4_Core".into(),
            base_color: [0.025, 0.21, 0.13, 1.0],
            metallic: 0.04,
            roughness: 0.65,
            alpha_blend: false,
        },
        // 1: Emerald soldermask (translucent so copper traces shine cleanly underneath)
        GlbMaterial {
            name: "Soldermask_Green".into(),
            base_color: [0.045, 0.39, 0.235, 0.78],
            metallic: 0.05,
            roughness: 0.32,
            alpha_blend: true,
        },
        // 2: Outer Copper (warm copper)
        GlbMaterial {
            name: "Copper_Trace".into(),
            base_color: [0.82, 0.56, 0.28, 1.0],
            metallic: 0.88,
            roughness: 0.26,
            alpha_blend: false,
        },
        // 3: ENIG Gold Pads & Vias
        GlbMaterial {
            name: "ENIG_Gold".into(),
            base_color: [0.88, 0.72, 0.32, 1.0],
            metallic: 0.92,
            roughness: 0.22,
            alpha_blend: false,
        },
        // 4: Crisp White Silkscreen
        GlbMaterial {
            name: "Silkscreen_White".into(),
            base_color: [0.96, 0.98, 0.99, 1.0],
            metallic: 0.0,
            roughness: 0.55,
            alpha_blend: false,
        },
        // 5: IC Epoxy Body (matte charcoal)
        GlbMaterial {
            name: "IC_Epoxy".into(),
            base_color: [0.11, 0.12, 0.14, 1.0],
            metallic: 0.06,
            roughness: 0.46,
            alpha_blend: false,
        },
        // 6: Resistor Dark Ceramic
        GlbMaterial {
            name: "Resistor_Body".into(),
            base_color: [0.15, 0.17, 0.21, 1.0],
            metallic: 0.05,
            roughness: 0.42,
            alpha_blend: false,
        },
        // 7: MLCC Tan Ceramic
        GlbMaterial {
            name: "MLCC_Tan".into(),
            base_color: [0.68, 0.52, 0.33, 1.0],
            metallic: 0.06,
            roughness: 0.34,
            alpha_blend: false,
        },
        // 8: Brushed Tin / Silver Leads & Shields
        GlbMaterial {
            name: "Tin_Silver".into(),
            base_color: [0.80, 0.83, 0.86, 1.0],
            metallic: 0.92,
            roughness: 0.24,
            alpha_blend: false,
        },
        // 9: LED Amber/Emerald Lens
        GlbMaterial {
            name: "LED_Lens".into(),
            base_color: [0.18, 0.88, 0.52, 0.92],
            metallic: 0.05,
            roughness: 0.16,
            alpha_blend: true,
        },
        // 10: Pin Header Shroud
        GlbMaterial {
            name: "Header_Plastic".into(),
            base_color: [0.09, 0.10, 0.12, 1.0],
            metallic: 0.02,
            roughness: 0.52,
            alpha_blend: false,
        },
    ];

    let mut nodes: Vec<GlbNodeSpec> = Vec::new();

    // 1. FR4 Board Substrate (`BOARD_PCB`)
    let mut fr4 = MeshBuf::default();
    fr4.add_oriented_box(0.0, 0.0, 0.0, bw_m, board_t_m, bh_m, 0.0);
    nodes.push(GlbNodeSpec {
        name: "BOARD_PCB".into(),
        primitives: vec![(0, fr4)],
    });

    // 2. Top & Bottom Soldermask (`TOP_SOLDERMASK`, `BOT_SOLDERMASK`)
    let mask_t = 0.014 * MM_TO_M;
    let mut top_mask = MeshBuf::default();
    top_mask.add_oriented_box(0.0, half_t + 0.022 * MM_TO_M, 0.0, bw_m, mask_t, bh_m, 0.0);
    nodes.push(GlbNodeSpec {
        name: "TOP_SOLDERMASK".into(),
        primitives: vec![(1, top_mask)],
    });
    let mut bot_mask = MeshBuf::default();
    bot_mask.add_oriented_box(0.0, -(half_t + 0.022 * MM_TO_M), 0.0, bw_m, mask_t, bh_m, 0.0);
    nodes.push(GlbNodeSpec {
        name: "BOT_SOLDERMASK".into(),
        primitives: vec![(1, bot_mask)],
    });

    // 3. Copper Traces & Zones (`F_CU_TRACES`, `B_CU_TRACES`, `IN1_CU_TRACES`, ...)
    let cu_t = 0.035 * MM_TO_M;
    let mut f_cu = MeshBuf::default();
    let mut b_cu = MeshBuf::default();
    let mut in_cu = MeshBuf::default();

    for seg in &board.segments {
        let x1 = ((seg.start.x - cx_mm) as f32) * MM_TO_M;
        let z1 = ((seg.start.y - cy_mm) as f32) * MM_TO_M;
        let x2 = ((seg.end.x - cx_mm) as f32) * MM_TO_M;
        let z2 = ((seg.end.y - cy_mm) as f32) * MM_TO_M;
        let w = (seg.width.max(0.12) as f32) * MM_TO_M;
        if seg.layer == "F.Cu" {
            f_cu.add_track_segment(x1, z1, x2, z2, half_t + 0.015 * MM_TO_M, w, cu_t);
        } else if seg.layer == "B.Cu" {
            b_cu.add_track_segment(x1, z1, x2, z2, -(half_t + 0.015 * MM_TO_M), w, cu_t);
        } else if seg.layer.ends_with(".Cu") {
            let y_in = if seg.layer.contains("1") {
                half_t * 0.35
            } else {
                -half_t * 0.35
            };
            in_cu.add_track_segment(x1, z1, x2, z2, y_in, w, cu_t);
        }
    }

    for zone in &board.zones {
        if zone.is_keepout {
            continue;
        }
        let target = if zone.layer == "F.Cu" {
            (&mut f_cu, half_t + 0.010 * MM_TO_M)
        } else if zone.layer == "B.Cu" {
            (&mut b_cu, -(half_t + 0.010 * MM_TO_M))
        } else {
            continue;
        };
        for poly in &zone.filled_polygons {
            if poly.len() < 3 {
                continue;
            }
            let pts: Vec<(f32, f32)> = poly
                .iter()
                .map(|p| (((p.x - cx_mm) as f32) * MM_TO_M, ((p.y - cy_mm) as f32) * MM_TO_M))
                .collect();
            target.0.add_polygon_slab(&pts, target.1, 0.018 * MM_TO_M);
        }
    }

    if !f_cu.is_empty() {
        nodes.push(GlbNodeSpec {
            name: "F_CU_TRACES".into(),
            primitives: vec![(2, f_cu)],
        });
    }
    if !b_cu.is_empty() {
        nodes.push(GlbNodeSpec {
            name: "B_CU_TRACES".into(),
            primitives: vec![(2, b_cu)],
        });
    }
    if !in_cu.is_empty() {
        nodes.push(GlbNodeSpec {
            name: "IN1_CU_TRACES".into(),
            primitives: vec![(2, in_cu)],
        });
    }

    // 4. ENIG Gold Pads (`F_CU_PAD`, `B_CU_PAD`) & Plated Vias (`PTH_VIA`)
    let mut f_pads = MeshBuf::default();
    let mut b_pads = MeshBuf::default();
    let mut vias_mesh = MeshBuf::default();

    for fp in &board.footprints {
        for pad in &fp.pads {
            if pad.pad_type == "np_thru_hole" {
                continue;
            }
            let wc = fp.world_pad_center(pad);
            let px = ((wc.x - cx_mm) as f32) * MM_TO_M;
            let pz = ((wc.y - cy_mm) as f32) * MM_TO_M;
            let pw = (pad.width.max(0.18) as f32) * MM_TO_M;
            let ph = (pad.height.max(0.18) as f32) * MM_TO_M;
            let rot = ((fp.rotation + pad.rotation) as f32).to_radians();

            let on_top = pad.layers.iter().any(|l| l == "F.Cu" || l == "*.Cu");
            let on_bot = pad.layers.iter().any(|l| l == "B.Cu" || l == "*.Cu");
            let pad_t = 0.042 * MM_TO_M;

            if on_top {
                let py = half_t + 0.032 * MM_TO_M;
                if pad.shape == "circle" {
                    f_pads.add_cylinder(px, py, pz, pw * 0.5, pad_t, 12);
                } else {
                    f_pads.add_oriented_box(px, py, pz, pw, pad_t, ph, rot);
                }
            }
            if on_bot {
                let py = -(half_t + 0.032 * MM_TO_M);
                if pad.shape == "circle" {
                    b_pads.add_cylinder(px, py, pz, pw * 0.5, pad_t, 12);
                } else {
                    b_pads.add_oriented_box(px, py, pz, pw, pad_t, ph, rot);
                }
            }
            if pad.pad_type == "thru_hole" {
                let r = (pad.drill_diameter.unwrap_or(0.8) as f32 * 0.52) * MM_TO_M;
                vias_mesh.add_cylinder(px, 0.0, pz, r, board_t_m + 0.06 * MM_TO_M, 10);
            }
        }
    }

    for via in &board.vias {
        let vx = ((via.pos.x - cx_mm) as f32) * MM_TO_M;
        let vz = ((via.pos.y - cy_mm) as f32) * MM_TO_M;
        let r = (via.size.max(0.35) as f32 * 0.5) * MM_TO_M;
        vias_mesh.add_cylinder(vx, 0.0, vz, r, board_t_m + 0.07 * MM_TO_M, 10);
    }

    if !f_pads.is_empty() {
        nodes.push(GlbNodeSpec {
            name: "F_CU_PAD".into(),
            primitives: vec![(3, f_pads)],
        });
    }
    if !b_pads.is_empty() {
        nodes.push(GlbNodeSpec {
            name: "B_CU_PAD".into(),
            primitives: vec![(3, b_pads)],
        });
    }
    if !vias_mesh.is_empty() {
        nodes.push(GlbNodeSpec {
            name: "PTH_VIA".into(),
            primitives: vec![(3, vias_mesh)],
        });
    }

    // 5. Crisp White Silkscreen Component Outlines (`TOP_SILKSCREEN`, `BOT_SILKSCREEN`)
    let mut top_silk = MeshBuf::default();
    let mut bot_silk = MeshBuf::default();
    let silk_w = 0.14 * MM_TO_M;
    let silk_t = 0.012 * MM_TO_M;

    for fp in &board.footprints {
        let is_bot = fp.layer == "B.Cu";
        let sy = if is_bot {
            -(half_t + 0.046 * MM_TO_M)
        } else {
            half_t + 0.046 * MM_TO_M
        };
        let target = if is_bot { &mut bot_silk } else { &mut top_silk };
        let hw = (fp.body_width.max(fp.courtyard_width * 0.85).max(0.8) * 0.5) as f64;
        let hh = (fp.body_length.max(fp.courtyard_length * 0.85).max(0.8) * 0.5) as f64;
        let ox = fp.body_offset_x;
        let oy = fp.body_offset_y;
        let corners = [
            fp.world_point(ox - hw, oy - hh),
            fp.world_point(ox + hw, oy - hh),
            fp.world_point(ox + hw, oy + hh),
            fp.world_point(ox - hw, oy + hh),
        ];
        for i in 0..4 {
            let a = corners[i];
            let b = corners[(i + 1) % 4];
            target.add_track_segment(
                ((a.x - cx_mm) as f32) * MM_TO_M,
                ((a.y - cy_mm) as f32) * MM_TO_M,
                ((b.x - cx_mm) as f32) * MM_TO_M,
                ((b.y - cy_mm) as f32) * MM_TO_M,
                sy,
                silk_w,
                silk_t,
            );
        }
    }

    if !top_silk.is_empty() {
        nodes.push(GlbNodeSpec {
            name: "TOP_SILKSCREEN".into(),
            primitives: vec![(4, top_silk)],
        });
    }
    if !bot_silk.is_empty() {
        nodes.push(GlbNodeSpec {
            name: "BOT_SILKSCREEN".into(),
            primitives: vec![(4, bot_silk)],
        });
    }

    // 6. Named 3D Component Packages (`<REF>`)
    for fp in &board.footprints {
        if fp.reference.trim().is_empty() || fp.is_board_edge_cutout {
            continue;
        }
        let node = build_component_node(
            fp, cx_mm, cy_mm, half_t, 5, 6, 7, 8, 3, 9, 4, 10,
        );
        if !node.primitives.is_empty() {
            nodes.push(node);
        }
    }

    let glb_bytes = pack_glb(&materials, &nodes)?;
    let out_glb = lookup.cache_dir.join("board.glb");
    fs::write(&out_glb, &glb_bytes)
        .map_err(|e| format!("Failed writing native GLB {}: {}", out_glb.display(), e))?;
    let artifacts = vec![out_glb.to_string_lossy().to_string()];
    write_manifest(&lookup.cache_dir, &artifacts)?;

    Ok(EcadRenderResult {
        kind: "pcb_glb".to_string(),
        revision_hash: rev,
        cache_hit: false,
        artifact_paths: artifacts,
        named_layers: BTreeMap::new(),
    })
}

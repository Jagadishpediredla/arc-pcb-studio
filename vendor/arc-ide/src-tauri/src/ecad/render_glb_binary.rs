//! Minimal, zero-dependency glTF 2.0 `.glb` binary reader & writer helpers.

use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::Write;
use std::path::Path;

#[derive(Debug, Clone)]
pub struct ExtractedPrimitive {
    pub pos: Vec<f32>,
    pub norm: Vec<f32>,
    pub color0: Option<Vec<f32>>,
    pub idx: Vec<u32>,
    pub material: Value,
}

#[derive(Debug, Clone)]
pub struct ParsedModelAsset {
    pub primitives: Vec<ExtractedPrimitive>,
}

fn is_board_stackup_mesh_name(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    lower.ends_with("_pcb")
        || lower.ends_with("_copper")
        || lower.ends_with("_pad")
        || lower.ends_with("_via")
        || lower.ends_with("_soldermask")
        || lower.ends_with("_silkscreen")
}

pub fn parse_single_model_glb(data: &[u8]) -> Result<ParsedModelAsset, String> {
    parse_single_model_glb_checked(data, None)
}

/// Parses a single-footprint cached GLB and verifies it belongs to `expected_key`
/// (rejecting cross-contaminated `<other_key>_PCB` exports or empty meshes).
pub fn parse_single_model_glb_checked(data: &[u8], expected_key: Option<&str>) -> Result<ParsedModelAsset, String> {
    if data.len() < 28 || &data[0..4] != b"glTF" {
        return Err("Invalid GLB header".into());
    }
    let json_len = u32::from_le_bytes(data[12..16].try_into().unwrap()) as usize;
    let json_end = 20usize.checked_add(json_len).ok_or("GLB JSON length overflow")?;
    let bin_start = json_end.checked_add(8).ok_or("GLB BIN header overflow")?;
    if data.len() < bin_start {
        return Err("Truncated GLB".into());
    }
    let gltf: Value = serde_json::from_slice(&data[20..json_end]).map_err(|e| e.to_string())?;
    let bin_len = u32::from_le_bytes(data[json_end..json_end + 4].try_into().unwrap()) as usize;
    let bin_type = u32::from_le_bytes(data[json_end + 4..json_end + 8].try_into().unwrap());
    let bin_end = bin_start.checked_add(bin_len).ok_or("GLB BIN length overflow")?;
    if bin_type != 0x004E4942 || data.len() < bin_end {
        return Err(format!("Truncated or invalid GLB BIN chunk (expected {} bytes, have {})", bin_len, data.len().saturating_sub(bin_start)));
    }
    let bin = &data[bin_start..bin_end];

    let nodes = gltf.get("nodes").and_then(Value::as_array).ok_or("Missing nodes")?;
    let meshes = gltf.get("meshes").and_then(Value::as_array).ok_or("Missing meshes")?;
    let accessors = gltf.get("accessors").and_then(Value::as_array).ok_or("Missing accessors")?;
    let bvs = gltf.get("bufferViews").and_then(Value::as_array).ok_or("Missing bufferViews")?;
    let materials = gltf.get("materials").and_then(Value::as_array).cloned().unwrap_or_default();

    if let Some(exp_key) = expected_key {
        let exp_pcb = format!("{}_pcb", exp_key.to_ascii_lowercase());
        let mut saw_pcb_mesh = false;
        let mut matched_pcb = false;
        for m in meshes {
            let mname = m.get("name").and_then(Value::as_str).unwrap_or("").to_ascii_lowercase();
            if mname.ends_with("_pcb") {
                saw_pcb_mesh = true;
                if mname == exp_pcb {
                    matched_pcb = true;
                }
            }
        }
        if saw_pcb_mesh && !matched_pcb {
            return Err(format!("Cross-contaminated model GLB cache for key {}", exp_key));
        }
    }

    let mut target_node_idx: Option<usize> = nodes.iter().position(|n| n.get("name").and_then(Value::as_str) == Some("M1"));
    if target_node_idx.is_none() {
        for (i, n) in nodes.iter().enumerate() {
            if let Some(mi) = n.get("mesh").and_then(Value::as_u64).map(|v| v as usize) {
                let mname = meshes.get(mi).and_then(|m| m.get("name")).and_then(Value::as_str).unwrap_or("");
                if !is_board_stackup_mesh_name(mname) {
                    target_node_idx = Some(i);
                    break;
                }
            }
        }
    }
    let Some(root_ni) = target_node_idx else {
        return Ok(ParsedModelAsset { primitives: Vec::new() });
    };

    let mut primitives = Vec::new();
    let mut visited = HashSet::new();
    let ident = [1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0];
    collect_node_primitives(root_ni, true, ident, nodes, meshes, accessors, bvs, &materials, bin, &mut visited, &mut primitives);
    if primitives.is_empty() {
        return Err("Model GLB yielded zero primitives".into());
    }
    Ok(ParsedModelAsset { primitives })
}

#[allow(clippy::too_many_arguments)]
fn collect_node_primitives(
    ni: usize,
    is_target_root: bool,
    parent_mat: [f64; 16],
    nodes: &[Value],
    meshes: &[Value],
    accessors: &[Value],
    bvs: &[Value],
    materials: &[Value],
    bin: &[u8],
    visited: &mut HashSet<usize>,
    out: &mut Vec<ExtractedPrimitive>,
) {
    if !visited.insert(ni) || ni >= nodes.len() {
        return;
    }
    let n = &nodes[ni];
    let world_mat = if is_target_root { parent_mat } else { mat4_mul(&parent_mat, &node_local_matrix(n)) };
    if let Some(mi) = n.get("mesh").and_then(Value::as_u64).map(|v| v as usize) {
        if let Some(prims) = meshes.get(mi).and_then(|m| m.get("primitives")).and_then(Value::as_array) {
            for pr in prims {
                if pr.get("mode").and_then(Value::as_u64).unwrap_or(4) != 4 {
                    continue;
                }
                if let Some(ep) = extract_primitive(pr, &world_mat, accessors, bvs, materials, bin) {
                    out.push(ep);
                }
            }
        }
    }
    if let Some(children) = n.get("children").and_then(Value::as_array) {
        for ch in children {
            if let Some(ci) = ch.as_u64().map(|v| v as usize) {
                collect_node_primitives(ci, false, world_mat, nodes, meshes, accessors, bvs, materials, bin, visited, out);
            }
        }
    }
}

fn extract_primitive(pr: &Value, mat4: &[f64; 16], accessors: &[Value], bvs: &[Value], materials: &[Value], bin: &[u8]) -> Option<ExtractedPrimitive> {
    let attrs = pr.get("attributes")?.as_object()?;
    let pos_idx = attrs.get("POSITION")?.as_u64()? as usize;
    let raw_pos = read_vec_f32(pos_idx, 3, accessors, bvs, bin)?;
    let count = raw_pos.len() / 3;
    let raw_norm = attrs.get("NORMAL").and_then(Value::as_u64).and_then(|i| read_vec_f32(i as usize, 3, accessors, bvs, bin));
    let color0 = attrs.get("COLOR_0").and_then(Value::as_u64).and_then(|i| read_color_f32(i as usize, accessors, bvs, bin));
    let idx = if let Some(ii) = pr.get("indices").and_then(Value::as_u64) {
        read_indices_u32(ii as usize, accessors, bvs, bin)?
    } else {
        (0..count as u32).collect()
    };

    let mut pos = Vec::with_capacity(raw_pos.len());
    for k in 0..count {
        let (x, y, z) = (raw_pos[k * 3] as f64, raw_pos[k * 3 + 1] as f64, raw_pos[k * 3 + 2] as f64);
        pos.extend_from_slice(&[
            (mat4[0] * x + mat4[4] * y + mat4[8] * z + mat4[12]) as f32,
            (mat4[1] * x + mat4[5] * y + mat4[9] * z + mat4[13]) as f32,
            (mat4[2] * x + mat4[6] * y + mat4[10] * z + mat4[14]) as f32,
        ]);
    }
    let norm = if let Some(rn) = raw_norm {
        let mut out_n = Vec::with_capacity(rn.len());
        for k in 0..count {
            let (nx, ny, nz) = (rn[k * 3] as f64, rn[k * 3 + 1] as f64, rn[k * 3 + 2] as f64);
            let tx = mat4[0] * nx + mat4[4] * ny + mat4[8] * nz;
            let ty = mat4[1] * nx + mat4[5] * ny + mat4[9] * nz;
            let tz = mat4[2] * nx + mat4[6] * ny + mat4[10] * nz;
            let len = (tx * tx + ty * ty + tz * tz).sqrt().max(1e-8);
            out_n.extend_from_slice(&[(tx / len) as f32, (ty / len) as f32, (tz / len) as f32]);
        }
        out_n
    } else {
        vec![0.0, 1.0, 0.0].repeat(count)
    };
    let mat = pr
        .get("material")
        .and_then(Value::as_u64)
        .and_then(|mi| materials.get(mi as usize))
        .cloned()
        .unwrap_or_else(|| json!({ "pbrMetallicRoughness": { "baseColorFactor": [0.6, 0.6, 0.6, 1.0], "metallicFactor": 0.2, "roughnessFactor": 0.6 } }));
    Some(ExtractedPrimitive { pos, norm, color0, idx, material: mat })
}

fn accessor_slice<'a>(acc_idx: usize, accessors: &'a [Value], bvs: &[Value], bin: &'a [u8]) -> Option<(&'a Value, &'a [u8], usize, usize)> {
    let acc = accessors.get(acc_idx)?;
    let bv = bvs.get(acc.get("bufferView")?.as_u64()? as usize)?;
    let start = bv.get("byteOffset").and_then(Value::as_u64).unwrap_or(0) as usize
        + acc.get("byteOffset").and_then(Value::as_u64).unwrap_or(0) as usize;
    let count = acc.get("count")?.as_u64()? as usize;
    let stride = bv.get("byteStride").and_then(Value::as_u64).unwrap_or(0) as usize;
    bin.get(start..).map(|slice| (acc, slice, count, stride))
}

fn read_vec_f32(acc_idx: usize, comps: usize, accessors: &[Value], bvs: &[Value], bin: &[u8]) -> Option<Vec<f32>> {
    let (acc, slice, count, stride) = accessor_slice(acc_idx, accessors, bvs, bin)?;
    if acc.get("componentType").and_then(Value::as_u64) != Some(5126) { return None; }
    let step = stride.max(comps * 4);
    let mut out = Vec::with_capacity(count * comps);
    for i in 0..count {
        let base = i * step;
        if base + comps * 4 > slice.len() { return None; }
        for c in 0..comps {
            let off = base + c * 4;
            out.push(f32::from_le_bytes(slice[off..off + 4].try_into().unwrap()));
        }
    }
    Some(out)
}

fn read_color_f32(acc_idx: usize, accessors: &[Value], bvs: &[Value], bin: &[u8]) -> Option<Vec<f32>> {
    let (acc, slice, count, stride) = accessor_slice(acc_idx, accessors, bvs, bin)?;
    let ct = acc.get("componentType")?.as_u64()?;
    let comps = match acc.get("type")?.as_str()? { "VEC4" => 4, "VEC3" => 3, _ => return None };
    let eb = match ct { 5126 => 4, 5123 => 2, 5121 => 1, _ => return None };
    let step = stride.max(comps * eb);
    let mut out = Vec::with_capacity(count * 4);
    for i in 0..count {
        let base = i * step;
        if base + comps * eb > slice.len() { return None; }
        for c in 0..comps {
            let off = base + c * eb;
            out.push(match ct {
                5126 => f32::from_le_bytes(slice[off..off + 4].try_into().unwrap()),
                5123 => u16::from_le_bytes(slice[off..off + 2].try_into().unwrap()) as f32 / 65535.0,
                _ => slice[off] as f32 / 255.0,
            });
        }
        if comps == 3 { out.push(1.0); }
    }
    Some(out)
}

fn read_indices_u32(acc_idx: usize, accessors: &[Value], bvs: &[Value], bin: &[u8]) -> Option<Vec<u32>> {
    let (acc, slice, count, stride) = accessor_slice(acc_idx, accessors, bvs, bin)?;
    let ct = acc.get("componentType")?.as_u64()?;
    let eb = match ct { 5125 => 4, 5123 => 2, 5121 => 1, _ => return None };
    let step = stride.max(eb);
    let mut out = Vec::with_capacity(count);
    for i in 0..count {
        let off = i * step;
        if off + eb > slice.len() { return None; }
        out.push(match ct {
            5125 => u32::from_le_bytes(slice[off..off + 4].try_into().unwrap()),
            5123 => u16::from_le_bytes(slice[off..off + 2].try_into().unwrap()) as u32,
            _ => slice[off] as u32,
        });
    }
    Some(out)
}

fn node_local_matrix(n: &Value) -> [f64; 16] {
    if let Some(m) = n.get("matrix").and_then(Value::as_array).filter(|a| a.len() == 16) {
        let mut out = [0.0; 16];
        for (i, v) in m.iter().enumerate() { out[i] = v.as_f64().unwrap_or(0.0); }
        return out;
    }
    let get3 = |k: &str, d: f64| -> [f64; 3] {
        let a = n.get(k).and_then(Value::as_array);
        [a.and_then(|x| x.first()).and_then(Value::as_f64).unwrap_or(d), a.and_then(|x| x.get(1)).and_then(Value::as_f64).unwrap_or(d), a.and_then(|x| x.get(2)).and_then(Value::as_f64).unwrap_or(d)]
    };
    let [tx, ty, tz] = get3("translation", 0.0);
    let r = n.get("rotation").and_then(Value::as_array);
    let [x, y, z, w] = [
        r.and_then(|a| a.first()).and_then(Value::as_f64).unwrap_or(0.0),
        r.and_then(|a| a.get(1)).and_then(Value::as_f64).unwrap_or(0.0),
        r.and_then(|a| a.get(2)).and_then(Value::as_f64).unwrap_or(0.0),
        r.and_then(|a| a.get(3)).and_then(Value::as_f64).unwrap_or(1.0),
    ];
    let [sx, sy, sz] = get3("scale", 1.0);
    let (x2, y2, z2) = (x + x, y + y, z + z);
    let (xx, xy, xz, yy, yz, zz, wx, wy, wz) = (x * x2, x * y2, x * z2, y * y2, y * z2, z * z2, w * x2, w * y2, w * z2);
    [
        (1.0 - (yy + zz)) * sx, (xy + wz) * sx, (xz - wy) * sx, 0.0,
        (xy - wz) * sy, (1.0 - (xx + zz)) * sy, (yz + wx) * sy, 0.0,
        (xz + wy) * sz, (yz - wx) * sz, (1.0 - (xx + yy)) * sz, 0.0,
        tx, ty, tz, 1.0,
    ]
}

fn mat4_mul(a: &[f64; 16], b: &[f64; 16]) -> [f64; 16] {
    let mut c = [0.0; 16];
    for col in 0..4 {
        for row in 0..4 {
            c[col * 4 + row] = a[row] * b[col * 4] + a[4 + row] * b[col * 4 + 1] + a[8 + row] * b[col * 4 + 2] + a[12 + row] * b[col * 4 + 3];
        }
    }
    c
}

#[derive(Default)]
pub struct GlbWriter {
    pub bin: Vec<u8>,
    pub buffer_views: Vec<Value>,
    pub accessors: Vec<Value>,
    pub materials: Vec<Value>,
    mat_dedup: HashMap<String, usize>,
    pub meshes: Vec<Value>,
    pub nodes: Vec<Value>,
}

impl GlbWriter {
    pub fn add_material(&mut self, mat: Value) -> usize {
        let key = serde_json::to_string(&mat).unwrap_or_default();
        if let Some(&idx) = self.mat_dedup.get(&key) {
            return idx;
        }
        let idx = self.materials.len();
        self.materials.push(mat);
        self.mat_dedup.insert(key, idx);
        idx
    }

    fn push_bytes(&mut self, bytes: &[u8], target: u32) -> (usize, usize) {
        while self.bin.len() % 4 != 0 {
            self.bin.push(0);
        }
        let off = self.bin.len();
        self.bin.extend_from_slice(bytes);
        let len = bytes.len();
        let bv_idx = self.buffer_views.len();
        self.buffer_views.push(json!({ "buffer": 0, "byteOffset": off, "byteLength": len, "target": target }));
        (bv_idx, len)
    }

    pub fn push_vec3_f32(&mut self, data: &[f32], with_minmax: bool) -> usize {
        let mut raw = Vec::with_capacity(data.len() * 4);
        let mut mn = [f32::INFINITY; 3];
        let mut mx = [f32::NEG_INFINITY; 3];
        for chunk in data.chunks_exact(3) {
            for c in 0..3 {
                mn[c] = mn[c].min(chunk[c]);
                mx[c] = mx[c].max(chunk[c]);
                raw.extend_from_slice(&chunk[c].to_le_bytes());
            }
        }
        let (bv, _) = self.push_bytes(&raw, 34962);
        let idx = self.accessors.len();
        let count = data.len() / 3;
        let acc = if with_minmax && count > 0 {
            json!({ "bufferView": bv, "componentType": 5126, "count": count, "type": "VEC3", "min": mn, "max": mx })
        } else {
            json!({ "bufferView": bv, "componentType": 5126, "count": count, "type": "VEC3" })
        };
        self.accessors.push(acc);
        idx
    }

    pub fn push_vec4_f32(&mut self, data: &[f32]) -> usize {
        let mut raw = Vec::with_capacity(data.len() * 4);
        for &v in data { raw.extend_from_slice(&v.to_le_bytes()); }
        let (bv, _) = self.push_bytes(&raw, 34962);
        let idx = self.accessors.len();
        self.accessors.push(json!({ "bufferView": bv, "componentType": 5126, "count": data.len() / 4, "type": "VEC4" }));
        idx
    }

    pub fn push_u32_indices(&mut self, data: &[u32]) -> usize {
        let mut raw = Vec::with_capacity(data.len() * 4);
        for &v in data { raw.extend_from_slice(&v.to_le_bytes()); }
        let (bv, _) = self.push_bytes(&raw, 34963);
        let idx = self.accessors.len();
        self.accessors.push(json!({ "bufferView": bv, "componentType": 5125, "count": data.len(), "type": "SCALAR" }));
        idx
    }

    pub fn add_mesh_from_primitives(&mut self, name: &str, prims: &[ExtractedPrimitive]) -> usize {
        let mut json_prims = Vec::with_capacity(prims.len());
        for p in prims {
            if p.pos.is_empty() || p.idx.is_empty() {
                continue;
            }
            let pos_acc = self.push_vec3_f32(&p.pos, true);
            let norm_acc = self.push_vec3_f32(&p.norm, false);
            let idx_acc = self.push_u32_indices(&p.idx);
            let mat_idx = self.add_material(p.material.clone());
            let mut attrs = serde_json::Map::new();
            attrs.insert("POSITION".into(), json!(pos_acc));
            attrs.insert("NORMAL".into(), json!(norm_acc));
            if let Some(ref c0) = p.color0 {
                if c0.len() / 4 == p.pos.len() / 3 {
                    attrs.insert("COLOR_0".into(), json!(self.push_vec4_f32(c0)));
                }
            }
            json_prims.push(json!({ "attributes": attrs, "indices": idx_acc, "material": mat_idx, "mode": 4 }));
        }
        let mi = self.meshes.len();
        self.meshes.push(json!({ "name": name, "primitives": json_prims }));
        mi
    }

    pub fn write_glb_atomic(&mut self, out_path: &Path, root_children: &[usize]) -> Result<(), String> {
        while self.bin.len() % 4 != 0 {
            self.bin.push(0);
        }
        // Prepend/insert root node? Caller reserves node 0 as root, so we update nodes[0]!
        if let Some(root) = self.nodes.get_mut(0) {
            if let Some(obj) = root.as_object_mut() {
                obj.insert("children".into(), json!(root_children));
            }
        }
        let gltf = json!({
            "asset": { "version": "2.0", "generator": "ARC Native PCB GLB Exporter" },
            "scene": 0,
            "scenes": [{ "nodes": [0] }],
            "nodes": self.nodes,
            "meshes": self.meshes,
            "materials": self.materials,
            "accessors": self.accessors,
            "bufferViews": self.buffer_views,
            "buffers": [{ "byteLength": self.bin.len() }]
        });
        let mut json_bytes = serde_json::to_vec(&gltf).map_err(|e| e.to_string())?;
        while json_bytes.len() % 4 != 0 {
            json_bytes.push(0x20);
        }
        let total_len = 12 + 8 + json_bytes.len() + 8 + self.bin.len();
        let parent = out_path.parent().unwrap_or_else(|| Path::new("."));
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        let mut tmp = tempfile::NamedTempFile::new_in(parent).map_err(|e| e.to_string())?;
        tmp.write_all(b"glTF").map_err(|e| e.to_string())?;
        tmp.write_all(&2u32.to_le_bytes()).map_err(|e| e.to_string())?;
        tmp.write_all(&(total_len as u32).to_le_bytes()).map_err(|e| e.to_string())?;
        tmp.write_all(&(json_bytes.len() as u32).to_le_bytes()).map_err(|e| e.to_string())?;
        tmp.write_all(&0x4E4F534Au32.to_le_bytes()).map_err(|e| e.to_string())?;
        tmp.write_all(&json_bytes).map_err(|e| e.to_string())?;
        tmp.write_all(&(self.bin.len() as u32).to_le_bytes()).map_err(|e| e.to_string())?;
        tmp.write_all(&0x004E4942u32.to_le_bytes()).map_err(|e| e.to_string())?;
        tmp.write_all(&self.bin).map_err(|e| e.to_string())?;
        tmp.flush().map_err(|e| e.to_string())?;
        tmp.persist(out_path).map_err(|e| e.to_string())?;
        Ok(())
    }
}

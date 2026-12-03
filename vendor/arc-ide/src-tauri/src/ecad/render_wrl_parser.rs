//! Pure-Rust VRML 2.0 (`.wrl`) parser for KiCad 3D component models.
//!
//! Converts KiCad `.wrl` meshes (`Transform`, `Group`, `Switch`, `DEF`/`USE`,
//! `Shape`, `Material`, `IndexedFaceSet`) directly into glTF 2.0 `ParsedModelAsset`
//! primitives without requiring `kicad-cli` or OpenCASCADE.

use super::render_glb_binary::{ExtractedPrimitive, ParsedModelAsset};
use serde_json::json;
use std::collections::HashMap;
use std::fs;
use std::path::Path;

const KICAD_WRL_TO_MM: f64 = 2.54;
const MM_TO_M: f64 = 0.001;

#[derive(Clone, Debug)]
struct WrlMaterial {
    diffuse: [f32; 3],
    specular: [f32; 3],
    shininess: f32,
    transparency: f32,
}

impl Default for WrlMaterial {
    fn default() -> Self {
        Self {
            diffuse: [0.65, 0.65, 0.68],
            specular: [0.15, 0.15, 0.15],
            shininess: 0.2,
            transparency: 0.0,
        }
    }
}

#[derive(Clone, Debug)]
struct WrlGeom {
    coords: Vec<[f64; 3]>,
    coord_index: Vec<i32>,
    solid: bool,
    ccw: bool,
}

#[derive(Clone, Debug)]
enum WrlNode {
    Group(Vec<WrlNode>),
    Transform {
        mat: [f64; 16],
        children: Vec<WrlNode>,
    },
    Shape {
        material: WrlMaterial,
        geom: Option<WrlGeom>,
    },
}

#[derive(Clone, PartialEq, Eq, Hash)]
struct MatKey {
    rgba: [u16; 4],
    rough: u16,
    metal: u16,
    double_sided: bool,
}

struct Parser<'a> {
    src: &'a [u8],
    pos: usize,
    defs_node: HashMap<String, WrlNode>,
    defs_mat: HashMap<String, WrlMaterial>,
    defs_geom: HashMap<String, WrlGeom>,
    defs_coord: HashMap<String, Vec<[f64; 3]>>,
}

impl<'a> Parser<'a> {
    fn new(src: &'a str) -> Self {
        Self {
            src: src.as_bytes(),
            pos: 0,
            defs_node: HashMap::new(),
            defs_mat: HashMap::new(),
            defs_geom: HashMap::new(),
            defs_coord: HashMap::new(),
        }
    }

    fn skip_ws_and_comments(&mut self) {
        while self.pos < self.src.len() {
            let b = self.src[self.pos];
            if b == b' ' || b == b'\t' || b == b'\r' || b == b'\n' || b == b',' {
                self.pos += 1;
            } else if b == b'#' {
                while self.pos < self.src.len() && self.src[self.pos] != b'\n' {
                    self.pos += 1;
                }
            } else {
                break;
            }
        }
    }

    fn peek_byte(&mut self) -> Option<u8> {
        self.skip_ws_and_comments();
        self.src.get(self.pos).copied()
    }

    fn next_token(&mut self) -> Option<String> {
        self.skip_ws_and_comments();
        if self.pos >= self.src.len() {
            return None;
        }
        let b = self.src[self.pos];
        if matches!(b, b'{' | b'}' | b'[' | b']') {
            self.pos += 1;
            return Some((b as char).to_string());
        }
        if b == b'"' {
            self.pos += 1;
            let start = self.pos;
            while self.pos < self.src.len() {
                if self.src[self.pos] == b'\\' && self.pos + 1 < self.src.len() {
                    self.pos += 2;
                    continue;
                }
                if self.src[self.pos] == b'"' {
                    let s = String::from_utf8_lossy(&self.src[start..self.pos]).to_string();
                    self.pos += 1;
                    return Some(s);
                }
                self.pos += 1;
            }
            return Some(String::from_utf8_lossy(&self.src[start..]).to_string());
        }
        let start = self.pos;
        while self.pos < self.src.len() {
            let c = self.src[self.pos];
            if c.is_ascii_whitespace() || matches!(c, b',' | b'{' | b'}' | b'[' | b']' | b'#' | b'"') {
                break;
            }
            self.pos += 1;
        }
        Some(String::from_utf8_lossy(&self.src[start..self.pos]).to_string())
    }

    fn next_f64(&mut self) -> Option<f64> {
        self.next_token()?.parse::<f64>().ok()
    }

    fn next_i32(&mut self) -> Option<i32> {
        let tok = self.next_token()?;
        if let Some(hex) = tok.strip_prefix("0x").or_else(|| tok.strip_prefix("0X")) {
            i32::from_str_radix(hex, 16).ok()
        } else {
            tok.parse::<i32>().ok()
        }
    }

    fn expect_char(&mut self, ch: char) -> bool {
        if self.peek_byte() == Some(ch as u8) {
            self.pos += 1;
            true
        } else {
            false
        }
    }

    fn skip_braced(&mut self, open: u8, close: u8) {
        let mut depth = 0i32;
        while let Some(tok) = self.next_token() {
            if tok.len() == 1 && tok.as_bytes()[0] == open {
                depth += 1;
            } else if tok.len() == 1 && tok.as_bytes()[0] == close {
                depth -= 1;
                if depth <= 0 {
                    break;
                }
            }
        }
    }

    fn skip_unknown_value(&mut self) {
        let Some(b) = self.peek_byte() else { return; };
        if b == b'[' {
            self.skip_braced(b'[', b']');
            return;
        }
        if b == b'{' {
            self.skip_braced(b'{', b'}');
            return;
        }
        // Single node / DEF / USE or scalar value(s) up to next known structural token
        if let Some(tok) = self.next_token() {
            if tok == "USE" {
                let _name = self.next_token();
                return;
            }
            if tok == "DEF" {
                let _name = self.next_token();
                self.skip_unknown_value();
                return;
            }
            if matches!(
                tok.as_str(),
                "Transform" | "Group" | "Shape" | "Appearance" | "Material" | "IndexedFaceSet" | "Coordinate" | "Normal" | "Color" | "Switch" | "Box" | "Cylinder" | "Sphere"
            ) && self.peek_byte() == Some(b'{')
            {
                self.skip_braced(b'{', b'}');
            }
        }
    }

    fn parse_node_list(&mut self) -> Vec<WrlNode> {
        let mut nodes = Vec::new();
        if self.peek_byte() == Some(b'[') {
            self.pos += 1;
            while let Some(b) = self.peek_byte() {
                if b == b']' {
                    self.pos += 1;
                    break;
                }
                if let Some(n) = self.parse_node() {
                    nodes.push(n);
                }
            }
        } else if let Some(n) = self.parse_node() {
            nodes.push(n);
        }
        nodes
    }

    fn parse_node(&mut self) -> Option<WrlNode> {
        let tok = self.next_token()?;
        if tok == "]" || tok == "}" {
            return None;
        }
        if tok == "DEF" {
            let def_name = self.next_token()?;
            let node = self.parse_node()?;
            self.defs_node.insert(def_name, node.clone());
            return Some(node);
        }
        if tok == "USE" {
            let use_name = self.next_token()?;
            return self.defs_node.get(&use_name).cloned();
        }
        if tok == "PROTO" || tok == "EXTERNPROTO" {
            let _name = self.next_token();
            if self.peek_byte() == Some(b'[') {
                self.skip_braced(b'[', b']');
            }
            if self.peek_byte() == Some(b'{') {
                self.skip_braced(b'{', b'}');
            }
            return None;
        }
        match tok.as_str() {
            "Transform" => self.parse_transform(),
            "Group" | "Collision" | "Anchor" | "Billboard" => self.parse_group(),
            "Switch" => self.parse_switch(),
            "Shape" => self.parse_shape(),
            _ => {
                if self.peek_byte() == Some(b'{') {
                    self.skip_braced(b'{', b'}');
                }
                None
            }
        }
    }

    fn parse_group(&mut self) -> Option<WrlNode> {
        if !self.expect_char('{') {
            return None;
        }
        let mut children = Vec::new();
        while let Some(tok) = self.next_token() {
            if tok == "}" {
                break;
            }
            if tok == "children" {
                children.extend(self.parse_node_list());
            } else {
                self.skip_unknown_value();
            }
        }
        Some(WrlNode::Group(children))
    }

    fn parse_switch(&mut self) -> Option<WrlNode> {
        if !self.expect_char('{') {
            return None;
        }
        let mut which = -1i32;
        let mut choices = Vec::new();
        while let Some(tok) = self.next_token() {
            if tok == "}" {
                break;
            }
            if tok == "whichChoice" {
                which = self.next_i32().unwrap_or(-1);
            } else if tok == "choice" || tok == "children" {
                choices = self.parse_node_list();
            } else {
                self.skip_unknown_value();
            }
        }
        if which >= 0 && (which as usize) < choices.len() {
            Some(choices.swap_remove(which as usize))
        } else {
            None
        }
    }

    fn parse_transform(&mut self) -> Option<WrlNode> {
        if !self.expect_char('{') {
            return None;
        }
        let mut trans = [0.0, 0.0, 0.0];
        let mut rot = [0.0, 0.0, 1.0, 0.0];
        let mut scale = [1.0, 1.0, 1.0];
        let mut scale_ori = [0.0, 0.0, 1.0, 0.0];
        let mut center = [0.0, 0.0, 0.0];
        let mut children = Vec::new();
        while let Some(tok) = self.next_token() {
            if tok == "}" {
                break;
            }
            match tok.as_str() {
                "translation" => {
                    trans = [
                        self.next_f64().unwrap_or(0.0),
                        self.next_f64().unwrap_or(0.0),
                        self.next_f64().unwrap_or(0.0),
                    ];
                }
                "center" => {
                    center = [
                        self.next_f64().unwrap_or(0.0),
                        self.next_f64().unwrap_or(0.0),
                        self.next_f64().unwrap_or(0.0),
                    ];
                }
                "rotation" => {
                    rot = [
                        self.next_f64().unwrap_or(0.0),
                        self.next_f64().unwrap_or(0.0),
                        self.next_f64().unwrap_or(1.0),
                        self.next_f64().unwrap_or(0.0),
                    ];
                }
                "scale" => {
                    scale = [
                        self.next_f64().unwrap_or(1.0),
                        self.next_f64().unwrap_or(1.0),
                        self.next_f64().unwrap_or(1.0),
                    ];
                }
                "scaleOrientation" => {
                    scale_ori = [
                        self.next_f64().unwrap_or(0.0),
                        self.next_f64().unwrap_or(0.0),
                        self.next_f64().unwrap_or(1.0),
                        self.next_f64().unwrap_or(0.0),
                    ];
                }
                "children" => {
                    children.extend(self.parse_node_list());
                }
                _ => self.skip_unknown_value(),
            }
        }
        // VRML Transform: T * C * R * SR * S * (-SR) * (-C)
        let m = mat4_mul(
            &mat4_translate(trans[0] + center[0], trans[1] + center[1], trans[2] + center[2]),
            &mat4_mul(
                &mat4_axis_angle(rot[0], rot[1], rot[2], rot[3]),
                &mat4_mul(
                    &mat4_axis_angle(scale_ori[0], scale_ori[1], scale_ori[2], scale_ori[3]),
                    &mat4_mul(
                        &mat4_scale(scale[0], scale[1], scale[2]),
                        &mat4_mul(
                            &mat4_axis_angle(scale_ori[0], scale_ori[1], scale_ori[2], -scale_ori[3]),
                            &mat4_translate(-center[0], -center[1], -center[2]),
                        ),
                    ),
                ),
            ),
        );
        Some(WrlNode::Transform { mat: m, children })
    }

    fn parse_shape(&mut self) -> Option<WrlNode> {
        if !self.expect_char('{') {
            return None;
        }
        let mut material = WrlMaterial::default();
        let mut geom = None;
        while let Some(tok) = self.next_token() {
            if tok == "}" {
                break;
            }
            if tok == "appearance" {
                material = self.parse_appearance();
            } else if tok == "geometry" {
                geom = self.parse_geometry();
            } else {
                self.skip_unknown_value();
            }
        }
        Some(WrlNode::Shape { material, geom })
    }

    fn parse_appearance(&mut self) -> WrlMaterial {
        let Some(tok) = self.next_token() else { return WrlMaterial::default(); };
        if tok == "DEF" {
            let name = self.next_token().unwrap_or_default();
            let mat = self.parse_appearance();
            if !name.is_empty() {
                self.defs_mat.insert(name, mat.clone());
            }
            return mat;
        }
        if tok == "USE" {
            let name = self.next_token().unwrap_or_default();
            return self.defs_mat.get(&name).cloned().unwrap_or_default();
        }
        if tok != "Appearance" || !self.expect_char('{') {
            if self.peek_byte() == Some(b'{') {
                self.skip_braced(b'{', b'}');
            }
            return WrlMaterial::default();
        }
        let mut mat = WrlMaterial::default();
        while let Some(k) = self.next_token() {
            if k == "}" {
                break;
            }
            if k == "material" {
                mat = self.parse_material();
            } else {
                self.skip_unknown_value();
            }
        }
        mat
    }

    fn parse_material(&mut self) -> WrlMaterial {
        let Some(tok) = self.next_token() else { return WrlMaterial::default(); };
        if tok == "DEF" {
            let name = self.next_token().unwrap_or_default();
            let mat = self.parse_material();
            if !name.is_empty() {
                self.defs_mat.insert(name, mat.clone());
            }
            return mat;
        }
        if tok == "USE" {
            let name = self.next_token().unwrap_or_default();
            return self.defs_mat.get(&name).cloned().unwrap_or_default();
        }
        if tok != "Material" || !self.expect_char('{') {
            if self.peek_byte() == Some(b'{') {
                self.skip_braced(b'{', b'}');
            }
            return WrlMaterial::default();
        }
        let mut mat = WrlMaterial::default();
        while let Some(k) = self.next_token() {
            if k == "}" {
                break;
            }
            match k.as_str() {
                "diffuseColor" => {
                    mat.diffuse = [
                        self.next_f64().unwrap_or(0.65) as f32,
                        self.next_f64().unwrap_or(0.65) as f32,
                        self.next_f64().unwrap_or(0.68) as f32,
                    ];
                }
                "specularColor" => {
                    mat.specular = [
                        self.next_f64().unwrap_or(0.15) as f32,
                        self.next_f64().unwrap_or(0.15) as f32,
                        self.next_f64().unwrap_or(0.15) as f32,
                    ];
                }
                "shininess" => {
                    mat.shininess = self.next_f64().unwrap_or(0.2) as f32;
                }
                "transparency" => {
                    mat.transparency = self.next_f64().unwrap_or(0.0) as f32;
                }
                "emissiveColor" => {
                    let _ = (self.next_f64(), self.next_f64(), self.next_f64());
                }
                "ambientIntensity" => {
                    let _ = self.next_f64();
                }
                _ => {
                    self.skip_unknown_value();
                }
            }
        }
        mat
    }

    fn parse_geometry(&mut self) -> Option<WrlGeom> {
        let tok = self.next_token()?;
        if tok == "DEF" {
            let name = self.next_token()?;
            let g = self.parse_geometry()?;
            self.defs_geom.insert(name, g.clone());
            return Some(g);
        }
        if tok == "USE" {
            let name = self.next_token()?;
            return self.defs_geom.get(&name).cloned();
        }
        if tok != "IndexedFaceSet" || !self.expect_char('{') {
            if self.peek_byte() == Some(b'{') {
                self.skip_braced(b'{', b'}');
            }
            return None;
        }
        let mut coords = Vec::new();
        let mut coord_index = Vec::new();
        let mut solid = true;
        let mut ccw = true;
        while let Some(k) = self.next_token() {
            if k == "}" {
                break;
            }
            match k.as_str() {
                "coord" => coords = self.parse_coordinate(),
                "coordIndex" => {
                    if self.expect_char('[') {
                        while let Some(b) = self.peek_byte() {
                            if b == b']' {
                                self.pos += 1;
                                break;
                            }
                            if let Some(v) = self.next_i32() {
                                coord_index.push(v);
                            } else {
                                break;
                            }
                        }
                    }
                }
                "solid" => {
                    solid = self.next_token().as_deref() != Some("FALSE");
                }
                "ccw" => {
                    ccw = self.next_token().as_deref() != Some("FALSE");
                }
                "creaseAngle" => {
                    let _ = self.next_f64();
                }
                "colorPerVertex" | "normalPerVertex" | "convex" => {
                    let _ = self.next_token();
                }
                _ => self.skip_unknown_value(),
            }
        }
        if coords.is_empty() || coord_index.is_empty() {
            None
        } else {
            Some(WrlGeom { coords, coord_index, solid, ccw })
        }
    }

    fn parse_coordinate(&mut self) -> Vec<[f64; 3]> {
        let Some(tok) = self.next_token() else { return Vec::new(); };
        if tok == "DEF" {
            let name = self.next_token().unwrap_or_default();
            let c = self.parse_coordinate();
            if !name.is_empty() {
                self.defs_coord.insert(name, c.clone());
            }
            return c;
        }
        if tok == "USE" {
            let name = self.next_token().unwrap_or_default();
            return self.defs_coord.get(&name).cloned().unwrap_or_default();
        }
        if tok != "Coordinate" || !self.expect_char('{') {
            if self.peek_byte() == Some(b'{') {
                self.skip_braced(b'{', b'}');
            }
            return Vec::new();
        }
        let mut pts = Vec::new();
        while let Some(k) = self.next_token() {
            if k == "}" {
                break;
            }
            if k == "point" && self.expect_char('[') {
                while let Some(b) = self.peek_byte() {
                    if b == b']' {
                        self.pos += 1;
                        break;
                    }
                    let Some(x) = self.next_f64() else { break; };
                    let Some(y) = self.next_f64() else { break; };
                    let Some(z) = self.next_f64() else { break; };
                    pts.push([x, y, z]);
                }
            } else {
                self.skip_unknown_value();
            }
        }
        pts
    }
}

pub fn parse_wrl_to_model_asset(
    wrl_path: &Path,
    offset_mm: [f64; 3],
    scale_xyz: [f64; 3],
    rotate_deg: [f64; 3],
) -> Result<ParsedModelAsset, String> {
    let text = fs::read_to_string(wrl_path).map_err(|e| format!("Read WRL failed: {e}"))?;
    let mut parser = Parser::new(&text);
    let mut roots = Vec::new();
    while parser.peek_byte().is_some() {
        let before = parser.pos;
        if let Some(n) = parser.parse_node() {
            roots.push(n);
        } else if parser.pos == before {
            break;
        }
    }
    if roots.is_empty() {
        return Err("WRL contained zero shape nodes".into());
    }

    // KiCad model transform matrix in mm (Z-up, +Y math north)
    let kicad_model_mat = mat4_mul(
        &mat4_translate(offset_mm[0], offset_mm[1], offset_mm[2]),
        &mat4_mul(
            &mat4_axis_angle(0.0, 0.0, 1.0, rotate_deg[2].to_radians()),
            &mat4_mul(
                &mat4_axis_angle(0.0, 1.0, 0.0, rotate_deg[1].to_radians()),
                &mat4_mul(
                    &mat4_axis_angle(1.0, 0.0, 0.0, rotate_deg[0].to_radians()),
                    &mat4_scale(
                        scale_xyz[0] * KICAD_WRL_TO_MM,
                        scale_xyz[1] * KICAD_WRL_TO_MM,
                        scale_xyz[2] * KICAD_WRL_TO_MM,
                    ),
                ),
            ),
        ),
    );

    let mut buckets: HashMap<MatKey, (serde_json::Value, Vec<f32>, Vec<f32>, Vec<u32>)> = HashMap::new();
    for node in &roots {
        emit_node(node, &kicad_model_mat, &mut buckets);
    }

    let primitives: Vec<ExtractedPrimitive> = buckets
        .into_values()
        .filter(|(_, pos, _, idx)| !pos.is_empty() && !idx.is_empty())
        .map(|(material, pos, norm, idx)| ExtractedPrimitive {
            pos,
            norm,
            color0: None,
            idx,
            material,
        })
        .collect();

    if primitives.is_empty() {
        return Err("WRL emitted zero triangle primitives".into());
    }
    Ok(ParsedModelAsset { primitives })
}

fn emit_node(
    node: &WrlNode,
    parent_mat: &[f64; 16],
    buckets: &mut HashMap<MatKey, (serde_json::Value, Vec<f32>, Vec<f32>, Vec<u32>)>,
) {
    match node {
        WrlNode::Group(children) => {
            for ch in children {
                emit_node(ch, parent_mat, buckets);
            }
        }
        WrlNode::Transform { mat, children } => {
            let m = mat4_mul(parent_mat, mat);
            for ch in children {
                emit_node(ch, &m, buckets);
            }
        }
        WrlNode::Shape { material, geom } => {
            let Some(g) = geom else { return; };
            let transformed: Vec<[f64; 3]> = g
                .coords
                .iter()
                .map(|&p| {
                    let km = mat4_mul_pt(parent_mat, p);
                    // Convert KiCad 3D (x, y_up, z_height) mm -> glTF (x, z_height, -y_up) m
                    [km[0] * MM_TO_M, km[2] * MM_TO_M, -km[1] * MM_TO_M]
                })
                .collect();

            let spec_avg = (material.specular[0] + material.specular[1] + material.specular[2]) / 3.0;
            let metallic = if spec_avg > 0.45 && material.shininess > 0.25 {
                0.85_f32
            } else if spec_avg > 0.30 {
                0.45_f32
            } else {
                0.06_f32
            };
            let roughness = (1.0 - material.shininess.clamp(0.05, 0.9)).clamp(0.18, 0.85);
            let alpha = (1.0 - material.transparency).clamp(0.05, 1.0);
            let key = MatKey {
                rgba: [
                    (material.diffuse[0].clamp(0.0, 1.0) * 255.0).round() as u16,
                    (material.diffuse[1].clamp(0.0, 1.0) * 255.0).round() as u16,
                    (material.diffuse[2].clamp(0.0, 1.0) * 255.0).round() as u16,
                    (alpha * 255.0).round() as u16,
                ],
                rough: (roughness * 100.0).round() as u16,
                metal: (metallic * 100.0).round() as u16,
                double_sided: !g.solid,
            };
            let mat_json = if alpha < 0.98 {
                json!({
                    "alphaMode": "BLEND",
                    "doubleSided": !g.solid,
                    "pbrMetallicRoughness": {
                        "baseColorFactor": [material.diffuse[0], material.diffuse[1], material.diffuse[2], alpha],
                        "metallicFactor": metallic,
                        "roughnessFactor": roughness
                    }
                })
            } else {
                json!({
                    "doubleSided": !g.solid,
                    "pbrMetallicRoughness": {
                        "baseColorFactor": [material.diffuse[0], material.diffuse[1], material.diffuse[2], 1.0],
                        "metallicFactor": metallic,
                        "roughnessFactor": roughness
                    }
                })
            };

            let entry = buckets.entry(key).or_insert_with(|| (mat_json, Vec::new(), Vec::new(), Vec::new()));
            let (_, ref mut pos, ref mut norm, ref mut idx) = *entry;

            let mut face: Vec<usize> = Vec::with_capacity(8);
            for &ci in &g.coord_index {
                if ci < 0 {
                    emit_face(&transformed, &face, g.ccw, pos, norm, idx);
                    face.clear();
                } else {
                    let u = ci as usize;
                    if u < transformed.len() {
                        face.push(u);
                    }
                }
            }
            if !face.is_empty() {
                emit_face(&transformed, &face, g.ccw, pos, norm, idx);
            }
        }
    }
}

fn emit_face(
    pts: &[[f64; 3]],
    face: &[usize],
    ccw: bool,
    pos: &mut Vec<f32>,
    norm: &mut Vec<f32>,
    idx: &mut Vec<u32>,
) {
    if face.len() < 3 {
        return;
    }
    // Newell normal for polygon
    let mut nx = 0.0;
    let mut ny = 0.0;
    let mut nz = 0.0;
    for i in 0..face.len() {
        let a = pts[face[i]];
        let b = pts[face[(i + 1) % face.len()]];
        nx += (a[1] - b[1]) * (a[2] + b[2]);
        ny += (a[2] - b[2]) * (a[0] + b[0]);
        nz += (a[0] - b[0]) * (a[1] + b[1]);
    }
    let len = (nx * nx + ny * ny + nz * nz).sqrt();
    if len < 1e-12 {
        return;
    }
    let sign = if ccw { 1.0 } else { -1.0 };
    let n = [(nx / len * sign) as f32, (ny / len * sign) as f32, (nz / len * sign) as f32];

    let push_tri = |a: [f64; 3], b: [f64; 3], c: [f64; 3], pos: &mut Vec<f32>, norm: &mut Vec<f32>, idx: &mut Vec<u32>| {
        let base = (pos.len() / 3) as u32;
        let ordered = if ccw { [a, b, c] } else { [a, c, b] };
        for v in ordered {
            pos.push(v[0] as f32);
            pos.push(v[1] as f32);
            pos.push(v[2] as f32);
            norm.extend_from_slice(&n);
        }
        idx.push(base);
        idx.push(base + 1);
        idx.push(base + 2);
    };

    if face.len() == 3 {
        push_tri(pts[face[0]], pts[face[1]], pts[face[2]], pos, norm, idx);
        return;
    }
    for i in 1..(face.len() - 1) {
        push_tri(pts[face[0]], pts[face[i]], pts[face[i + 1]], pos, norm, idx);
    }
}

fn mat4_translate(x: f64, y: f64, z: f64) -> [f64; 16] {
    [1.0, 0.0, 0.0, x, 0.0, 1.0, 0.0, y, 0.0, 0.0, 1.0, z, 0.0, 0.0, 0.0, 1.0]
}

fn mat4_scale(x: f64, y: f64, z: f64) -> [f64; 16] {
    [x, 0.0, 0.0, 0.0, 0.0, y, 0.0, 0.0, 0.0, 0.0, z, 0.0, 0.0, 0.0, 0.0, 1.0]
}

fn mat4_axis_angle(ax: f64, ay: f64, az: f64, angle: f64) -> [f64; 16] {
    if angle.abs() < 1e-12 {
        return [1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0];
    }
    let len = (ax * ax + ay * ay + az * az).sqrt().max(1e-12);
    let (x, y, z) = (ax / len, ay / len, az / len);
    let c = angle.cos();
    let s = angle.sin();
    let t = 1.0 - c;
    [
        t * x * x + c,     t * x * y - z * s, t * x * z + y * s, 0.0,
        t * x * y + z * s, t * y * y + c,     t * y * z - x * s, 0.0,
        t * x * z - y * s, t * y * z + x * s, t * z * z + c,     0.0,
        0.0,               0.0,               0.0,               1.0,
    ]
}

fn mat4_mul(a: &[f64; 16], b: &[f64; 16]) -> [f64; 16] {
    let mut o = [0.0; 16];
    for r in 0..4 {
        for c in 0..4 {
            o[r * 4 + c] =
                a[r * 4] * b[c] + a[r * 4 + 1] * b[4 + c] + a[r * 4 + 2] * b[8 + c] + a[r * 4 + 3] * b[12 + c];
        }
    }
    o
}

fn mat4_mul_pt(m: &[f64; 16], p: [f64; 3]) -> [f64; 3] {
    [
        m[0] * p[0] + m[1] * p[1] + m[2] * p[2] + m[3],
        m[4] * p[0] + m[5] * p[1] + m[6] * p[2] + m[7],
        m[8] * p[0] + m[9] * p[1] + m[10] * p[2] + m[11],
    ]
}

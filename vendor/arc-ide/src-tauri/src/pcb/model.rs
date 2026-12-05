//! Step 1: Canonical Semantic PCB Domain Model (`PcbSemanticModel`)
//! Serves as the single source of truth across placement, routing, copper zones,
//! verification validators, and KiCad S-expression hydration.

use serde::{Deserialize, Serialize};
use std::collections::HashMap;

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct Point2D {
    pub x: f64,
    pub y: f64,
}

impl Point2D {
    pub fn dist(&self, other: Point2D) -> f64 {
        (self.x - other.x).hypot(self.y - other.y)
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct LayerDef {
    pub ordinal: i32,
    pub canonical_name: String,
    pub layer_type: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct NetDef {
    pub id: u32,
    pub name: String,
    #[serde(default)]
    pub is_power: bool,
    #[serde(default)]
    pub is_diff_pair: bool,
    #[serde(default)]
    pub net_class: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PadSemantic {
    pub number: String,
    pub pad_type: String, // "smd", "thru_hole", "np_thru_hole"
    pub shape: String,    // "rect", "roundrect", "circle", "oval"
    pub rel_x: f64,
    pub rel_y: f64,
    pub rotation: f64,
    pub width: f64,
    pub height: f64,
    pub drill_diameter: Option<f64>,
    pub layers: Vec<String>,
    pub net_id: u32,
    pub net_name: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SilkTextSemantic {
    pub id: String,
    pub text: String,
    pub category: String, // "reference", "value", "user"
    pub layer: String,
    pub x: f64,
    pub y: f64,
    pub rotation: f64,
    pub height: f64,
    pub width: f64,
    pub thickness: f64,
    pub mirrored: bool,
    pub hidden: bool,
    pub parent_ref: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct FootprintSemantic {
    pub reference: String,
    pub value: String,
    pub library_link: String,
    pub layer: String, // "F.Cu" or "B.Cu"
    pub x: f64,
    pub y: f64,
    /// Unified Y-down clockwise rotation in degrees (`-kicad_ccw_deg`).
    pub rotation: f64,
    pub locked: bool,
    pub courtyard_width: f64,
    pub courtyard_length: f64,
    /// Footprint-local offset from `(0, 0)` origin (often Pin 1 in KiCad `.pretty`)
    /// to the true geometric center of the courtyard bounding box.
    #[serde(default)]
    pub courtyard_offset_x: f64,
    #[serde(default)]
    pub courtyard_offset_y: f64,
    pub body_width: f64,
    pub body_length: f64,
    /// Footprint-local offset from `(0, 0)` origin to the true geometric center of the physical body (`F.Fab`/`B.Fab`).
    #[serde(default)]
    pub body_offset_x: f64,
    #[serde(default)]
    pub body_offset_y: f64,
    pub body_height: f64,
    pub has_polarity_mark: bool,
    pub has_3d_model: bool,
    #[serde(default)]
    pub exclude_from_pos_or_bom: bool,
    #[serde(default)]
    pub is_board_edge_cutout: bool,
    #[serde(default)]
    pub model_offset_z_mm: f64,
    #[serde(default)]
    pub mating_outward_local_deg: Option<f64>,
    /// Minimal non-overlapping local sub-rectangles representing non-convex (T/L/U) courtyards.
    /// Empty when a single AABB already covers >=88% of union area (fast zero-alloc path).
    #[serde(default)]
    pub courtyard_sub_boxes: Vec<crate::pcb::geometry::BoundingBox2D>,
    pub pads: Vec<PadSemantic>,
}

impl FootprintSemantic {
    /// Transforms a footprint-local point `(lx, ly)` into board world space (Y-down).
    pub fn world_point(&self, lx: f64, ly: f64) -> Point2D {
        let rad = self.rotation.to_radians();
        let cos = rad.cos();
        let sin = rad.sin();
        Point2D {
            x: self.x + lx * cos - ly * sin,
            y: self.y + lx * sin + ly * cos,
        }
    }

    pub fn world_pad_center(&self, pad: &PadSemantic) -> Point2D {
        self.world_point(pad.rel_x, pad.rel_y)
    }

    /// World-space center of the footprint's true courtyard (handles asymmetric Pin-1 origins).
    pub fn world_courtyard_center(&self) -> Point2D {
        self.world_point(self.courtyard_offset_x, self.courtyard_offset_y)
    }

    /// World-space center of the footprint's physical mechanical body (`F.Fab`/`B.Fab`).
    pub fn world_body_center(&self) -> Point2D {
        self.world_point(self.body_offset_x, self.body_offset_y)
    }

    /// True courtyard union area (`mm^2`), respecting decomposed sub-rectangles on T/L footprints.
    pub fn effective_courtyard_area(&self) -> f64 {
        if self.courtyard_sub_boxes.len() >= 2 {
            self.courtyard_sub_boxes
                .iter()
                .map(|b| b.width() * b.height())
                .sum::<f64>()
                .max(0.1)
        } else {
            self.courtyard_width.max(0.1) * self.courtyard_length.max(0.1)
        }
    }

    /// World-space AABBs for each sub-courtyard rectangle on `layer`.
    /// Falls back to the single rotated courtyard AABB when `courtyard_sub_boxes` has < 2 boxes.
    pub fn world_sub_courtyard_boxes_on_layer(
        &self,
        x: f64,
        y: f64,
        rot_deg: f64,
        layer: &str,
    ) -> Vec<crate::pcb::geometry::BoundingBox2D> {
        let rad = rot_deg.to_radians();
        let cos_a = rad.cos().abs();
        let sin_a = rad.sin().abs();
        let cos_r = rad.cos();
        let sin_r = rad.sin();
        let flip_sign = if (layer == "B.Cu") != (self.layer == "B.Cu") { -1.0 } else { 1.0 };

        if self.courtyard_sub_boxes.len() < 2 {
            let w = self.courtyard_width.max(1.0) * cos_a + self.courtyard_length.max(1.0) * sin_a;
            let h = self.courtyard_width.max(1.0) * sin_a + self.courtyard_length.max(1.0) * cos_a;
            let ox = self.courtyard_offset_x;
            let oy = self.courtyard_offset_y * flip_sign;
            let cx = x + ox * cos_r - oy * sin_r;
            let cy = y + ox * sin_r + oy * cos_r;
            return vec![crate::pcb::geometry::BoundingBox2D {
                min_x: cx - w * 0.5,
                max_x: cx + w * 0.5,
                min_y: cy - h * 0.5,
                max_y: cy + h * 0.5,
            }];
        }

        self.courtyard_sub_boxes
            .iter()
            .map(|sb| {
                let l_min_y = (sb.min_y * flip_sign).min(sb.max_y * flip_sign);
                let l_max_y = (sb.min_y * flip_sign).max(sb.max_y * flip_sign);
                let lcx = (sb.min_x + sb.max_x) * 0.5;
                let lcy = (l_min_y + l_max_y) * 0.5;
                let lw = sb.width().max(0.2);
                let lh = (l_max_y - l_min_y).max(0.2);
                let w = lw * cos_a + lh * sin_a;
                let h = lw * sin_a + lh * cos_a;
                let cx = x + lcx * cos_r - lcy * sin_r;
                let cy = y + lcx * sin_r + lcy * cos_r;
                crate::pcb::geometry::BoundingBox2D {
                    min_x: cx - w * 0.5,
                    max_x: cx + w * 0.5,
                    min_y: cy - h * 0.5,
                    max_y: cy + h * 0.5,
                }
            })
            .collect()
    }

    /// Converts internal Y-down CW `rotation` back to KiCad CCW degrees (`SetOrientationDegrees`).
    pub fn kicad_ccw_rotation_deg(&self) -> f64 {
        (-self.rotation).rem_euclid(360.0)
    }

    pub fn effective_mating_outward_local_deg(&self) -> Option<f64> {
        self.mating_outward_local_deg
            .or_else(|| crate::pcb::connector_geometry::infer_mating_local_deg_from_semantic(self))
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TrackSegmentSemantic {
    pub uuid: String,
    pub start: Point2D,
    pub end: Point2D,
    pub width: f64,
    pub layer: String,
    pub net_id: u32,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ViaSemantic {
    pub uuid: String,
    pub pos: Point2D,
    pub size: f64,
    pub drill: f64,
    pub layers: (String, String),
    pub net_id: u32,
    pub is_tented: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CopperZoneSemantic {
    pub uuid: String,
    pub net_id: u32,
    pub net_name: String,
    pub layer: String,
    pub priority: u32,
    pub clearance: f64,
    pub min_thickness: f64,
    pub thermal_relief: bool,
    pub thermal_bridge_width: f64,
    pub outline_pts: Vec<Point2D>,
    pub filled_polygons: Vec<Vec<Point2D>>,
    #[serde(default)]
    pub is_keepout: bool,
    #[serde(default)]
    pub keepout_no_tracks: bool,
    #[serde(default)]
    pub keepout_no_vias: bool,
    #[serde(default)]
    pub keepout_no_pour: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct EdgePrimitive {
    pub kind: String, // "line", "rect", "arc", "circle"
    pub start: Point2D,
    pub mid: Option<Point2D>,
    pub end: Point2D,
    pub stroke_width: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PcbSemanticModel {
    pub version: u32,
    pub generator: String,
    pub board_thickness_mm: f64,
    pub layers: Vec<LayerDef>,
    pub nets: HashMap<u32, NetDef>,
    pub edge_cuts: Vec<EdgePrimitive>,
    pub footprints: Vec<FootprintSemantic>,
    pub segments: Vec<TrackSegmentSemantic>,
    pub vias: Vec<ViaSemantic>,
    pub zones: Vec<CopperZoneSemantic>,
    pub silk_texts: Vec<SilkTextSemantic>,
}

impl PcbSemanticModel {
    pub fn board_width_mm(&self) -> f64 {
        if self.edge_cuts.is_empty() {
            return 100.0;
        }
        let mut min_x = f64::INFINITY;
        let mut max_x = f64::NEG_INFINITY;
        for e in &self.edge_cuts {
            min_x = min_x.min(e.start.x).min(e.end.x);
            max_x = max_x.max(e.start.x).max(e.end.x);
        }
        if min_x.is_infinite() || max_x.is_infinite() {
            100.0
        } else {
            (max_x - min_x).abs().max(1.0)
        }
    }

    pub fn board_height_mm(&self) -> f64 {
        if self.edge_cuts.is_empty() {
            return 100.0;
        }
        let mut min_y = f64::INFINITY;
        let mut max_y = f64::NEG_INFINITY;
        for e in &self.edge_cuts {
            min_y = min_y.min(e.start.y).min(e.end.y);
            max_y = max_y.max(e.start.y).max(e.end.y);
        }
        if min_y.is_infinite() || max_y.is_infinite() {
            100.0
        } else {
            (max_y - min_y).abs().max(1.0)
        }
    }
}

pub type PcbBoard = PcbSemanticModel;

//! Strict `arc-pcb-v1` intermediate JSON schema for bidirectional agent-editable PCB layout (`pcb.json`).
//!
//! Mirrors `kicad.json` (`arc-kicad-v2`) for schematics so AI agents can inspect, edit, constrain,
//! auto-place, autoroute (embedded in-process Rust `fastroute`), and verify (`lamina` +
//! Rust OBB/DFM) any PCB through a compact, human-readable JSON file.

use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

pub const PCB_JSON_SCHEMA_ID: &str = "arc-pcb-v1";
pub const PCB_JSON_FILENAME: &str = "pcb.json";

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PcbJsonDoc {
    #[serde(rename = "$schema", default = "default_pcb_schema")]
    pub schema: String,
    pub project: String,
    /// Sibling `.kicad_pcb` filename (defaults to `<project>.kicad_pcb`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pcb_file: Option<String>,
    /// Sibling root `.kicad_sch` filename for netlist parity and autoroute checks.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sch_file: Option<String>,
    pub board: PcbBoardSpec,
    #[serde(default)]
    pub rules: PcbRulesSpec,
    #[serde(default)]
    pub routing: PcbRoutingSpec,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub islands: Vec<PcbIslandSpec>,
    #[serde(default)]
    pub components: Vec<PcbComponentSpec>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub zones: Vec<PcbZoneSpec>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub silkscreen: Vec<PcbSilkTextSpec>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stats: Option<PcbStatsSummary>,
}

fn default_pcb_schema() -> String {
    PCB_JSON_SCHEMA_ID.to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PcbBoardSpec {
    pub width_mm: f64,
    pub height_mm: f64,
    #[serde(default = "default_layers")]
    pub layers: u32,
    #[serde(default = "default_thickness_mm")]
    pub thickness_mm: f64,
    #[serde(default = "default_corner_radius_mm")]
    pub corner_radius_mm: f64,
    #[serde(default)]
    pub mounting_holes: bool,
}

fn default_layers() -> u32 { 2 }
fn default_thickness_mm() -> f64 { 1.6 }
fn default_corner_radius_mm() -> f64 { 2.0 }

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PcbRulesSpec {
    #[serde(default = "default_clearance_mm")]
    pub clearance_mm: f64,
    #[serde(default = "default_track_mm")]
    pub track_width_mm: f64,
    #[serde(default = "default_power_track_mm")]
    pub power_track_width_mm: f64,
    #[serde(default = "default_via_size_mm")]
    pub via_size_mm: f64,
    #[serde(default = "default_via_drill_mm")]
    pub via_drill_mm: f64,
    #[serde(default = "default_edge_margin_mm")]
    pub edge_margin_mm: f64,
    #[serde(default = "default_courtyard_gap_mm")]
    pub courtyard_gap_mm: f64,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub diff_pairs: Vec<PcbDiffPairRule>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub length_groups: Vec<PcbLengthGroupRule>,
}

fn default_clearance_mm() -> f64 { 0.2 }
fn default_track_mm() -> f64 { 0.25 }
fn default_power_track_mm() -> f64 { 0.5 }
fn default_via_size_mm() -> f64 { 0.6 }
fn default_via_drill_mm() -> f64 { 0.3 }
fn default_edge_margin_mm() -> f64 { 1.5 }
fn default_courtyard_gap_mm() -> f64 { 0.45 }

impl Default for PcbRulesSpec {
    fn default() -> Self {
        Self {
            clearance_mm: default_clearance_mm(),
            track_width_mm: default_track_mm(),
            power_track_width_mm: default_power_track_mm(),
            via_size_mm: default_via_size_mm(),
            via_drill_mm: default_via_drill_mm(),
            edge_margin_mm: default_edge_margin_mm(),
            courtyard_gap_mm: default_courtyard_gap_mm(),
            diff_pairs: Vec::new(),
            length_groups: Vec::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PcbDiffPairRule {
    pub pos: String,
    pub neg: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub gap_mm: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub skew_mm: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PcbLengthGroupRule {
    pub name: String,
    pub nets: Vec<String>,
    #[serde(default = "default_length_tol_mm")]
    pub tolerance_mm: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target_mm: Option<f64>,
}

fn default_length_tol_mm() -> f64 { 0.5 }

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PcbRoutingSpec {
    /// Sole embedded in-process Rust autorouter engine (`"fastroute"`).
    #[serde(default = "default_router_engine")]
    pub engine: String,
    #[serde(default = "default_max_passes")]
    pub max_passes: u32,
    #[serde(default = "default_multi_start")]
    pub multi_start: u32,
    #[serde(default = "default_anneal_seeds")]
    pub anneal_seeds: u32,
    #[serde(default = "default_side_mode")]
    pub side_mode: String,
    #[serde(default = "default_density_mode")]
    pub density_mode: String,
}

fn default_router_engine() -> String { "fastroute".to_string() }
fn default_max_passes() -> u32 { 20 }
fn default_multi_start() -> u32 { 4 }
fn default_anneal_seeds() -> u32 { 8 }
fn default_side_mode() -> String { "top_only".to_string() }
fn default_density_mode() -> String { "balanced".to_string() }

impl Default for PcbRoutingSpec {
    fn default() -> Self {
        Self {
            engine: default_router_engine(),
            max_passes: default_max_passes(),
            multi_start: default_multi_start(),
            anneal_seeds: default_anneal_seeds(),
            side_mode: default_side_mode(),
            density_mode: default_density_mode(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PcbIslandSpec {
    pub id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub edge: Option<String>,
    #[serde(default)]
    pub refs: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PcbComponentSpec {
    #[serde(rename = "ref")]
    pub reference: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub val: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fp: Option<String>,
    pub x: f64,
    pub y: f64,
    /// KiCad CCW orientation in degrees (`0`, `90`, `180`, `270`).
    #[serde(default)]
    pub rot: f64,
    #[serde(default = "default_top_layer")]
    pub layer: String,
    #[serde(default, skip_serializing_if = "is_false")]
    pub locked: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub island: Option<String>,
    /// Courtyard/body width in mm (read-only hint populated on decompile).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub w_mm: Option<f64>,
    /// Courtyard/body height in mm (read-only hint populated on decompile).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub h_mm: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PcbSilkTextSpec {
    pub text: String,
    pub x: f64,
    pub y: f64,
    #[serde(default)]
    pub rot: f64,
    #[serde(default = "default_silk_layer")]
    pub layer: String,
    #[serde(default = "default_silk_size_mm")]
    pub size_mm: f64,
}
fn default_silk_layer() -> String { "F.SilkS".to_string() }
fn default_silk_size_mm() -> f64 { 1.2 }

fn default_top_layer() -> String { "F.Cu".to_string() }
fn is_false(v: &bool) -> bool { !*v }

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PcbZoneSpec {
    pub net: String,
    pub layer: String,
    #[serde(default = "default_zone_clearance_mm")]
    pub clearance_mm: f64,
    #[serde(default)]
    pub priority: u32,
    #[serde(default, skip_serializing_if = "is_false")]
    pub keepout: bool,
}

fn default_zone_clearance_mm() -> f64 { 0.25 }

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PcbStatsSummary {
    pub footprint_count: usize,
    pub net_count: usize,
    pub track_segments: usize,
    pub vias: usize,
    pub zones: usize,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub router_engine: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sexpr_lint_score: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PcbJsonDiagnostic {
    pub severity: String,
    pub code: String,
    pub message: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PcbJsonSyncResult {
    pub status: String,
    pub json_path: String,
    pub pcb_path: String,
    pub errors: Vec<PcbJsonDiagnostic>,
    pub warnings: Vec<PcbJsonDiagnostic>,
    pub applied_moves: usize,
    pub board_resized: bool,
    pub auto_placed: bool,
    pub autorouted: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub router_engine: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unrouted_nets: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub lamina_check: Option<serde_json::Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stats: Option<PcbStatsSummary>,
}

pub fn pcb_json_path_for_pcb(pcb_path: &Path) -> PathBuf {
    pcb_path
        .parent()
        .map(|p| p.join(PCB_JSON_FILENAME))
        .unwrap_or_else(|| PathBuf::from(PCB_JSON_FILENAME))
}

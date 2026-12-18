use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct RailOverrideInput {
    pub net: String,
    pub total_load_a: Option<f64>,
    pub source_ref: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct PowerThermalRequest {
    pub pcb_path: String,
    pub ambient_c: Option<f64>,
    pub airflow_m_s: Option<f64>,
    pub vertical: Option<bool>,
    pub rail_overrides: Vec<RailOverrideInput>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SimBounds {
    pub min_x: f64,
    pub max_x: f64,
    pub min_y: f64,
    pub max_y: f64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SimViaHotspot {
    pub at: [f64; 2],
    pub from_layer: String,
    pub to_layer: String,
    pub drill_mm: f64,
    pub current_a: f64,
    pub j_a_mm2: f64,
    pub capacity_a: f64,
    pub over_capacity: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SimLoadPoint {
    pub refdes: String,
    pub current_a: f64,
    pub v_mean: Option<f64>,
    pub drop_mv: Option<f64>,
    pub at: Option<[f64; 2]>,
    pub connected: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SimLayerFieldGrid {
    pub layer_name: String,
    pub x0: f64,
    pub y0: f64,
    pub cell_mm: f64,
    pub nx: usize,
    pub ny: usize,
    pub drop_mv_max: f64,
    pub j_max: f64,
    /// 0 = no copper on this net/layer; 1..=255 = linearly normalized 0..drop_mv_max
    pub drop_norm: Vec<u8>,
    /// 0 = no copper on this net/layer; 1..=255 = linearly normalized 0..j_max
    pub j_norm: Vec<u8>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SimFlowSegment {
    pub x1: f64,
    pub y1: f64,
    pub x2: f64,
    pub y2: f64,
    pub layer_name: String,
    pub width_mm: f64,
    pub current_norm: f32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SimRailSummary {
    pub net: String,
    pub voltage: f64,
    pub ground: bool,
    pub total_load_a: f64,
    pub source_refs: Vec<String>,
    pub max_drop_mv: f64,
    pub max_drop_mv_hot: Option<f64>,
    pub v_min: Option<f64>,
    pub max_j_amm2: f64,
    pub max_j_at: Option<[f64; 2]>,
    pub power_loss_w: f64,
    pub copper_t_max_c: Option<f64>,
    pub top_vias: Vec<SimViaHotspot>,
    pub loads: Vec<SimLoadPoint>,
    pub layer_fields: Vec<SimLayerFieldGrid>,
    pub flow_segments: Vec<SimFlowSegment>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SimHotSpot {
    pub t_c: f64,
    pub layer: String,
    pub at: [f64; 2],
    pub near: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SimPartThermal {
    pub refdes: String,
    pub value: String,
    pub side: String,
    pub at: Option<[f64; 2]>,
    pub heat_w: f64,
    pub t_board_c: f64,
    pub tj_c: f64,
    pub tj_max_c: f64,
    pub margin_k: f64,
    pub status: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SimThermalGrid {
    pub x0: f64,
    pub y0: f64,
    pub cell_mm: f64,
    pub nx: usize,
    pub ny: usize,
    pub t_min_c: f64,
    pub t_max_c: f64,
    /// 0 = outside board; 1..=255 = mapped t_min_c..t_max_c on top copper
    pub top_norm: Vec<u8>,
    /// 0 = outside board; 1..=255 = mapped t_min_c..t_max_c on bottom copper
    pub bottom_norm: Vec<u8>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SimThermalSummary {
    pub ambient_c: f64,
    pub t_min_c: f64,
    pub t_max_c: f64,
    pub t_max_at: Option<[f64; 2]>,
    pub t_max_layer: String,
    pub parts_w: f64,
    pub copper_w: f64,
    pub hot_spots: Vec<SimHotSpot>,
    pub parts: Vec<SimPartThermal>,
    pub grid: Option<SimThermalGrid>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SimSignalSegment {
    pub x1: f64,
    pub y1: f64,
    pub x2: f64,
    pub y2: f64,
    pub layer_name: String,
    pub width_mm: f64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SimSignalNetSummary {
    pub net: String,
    pub role: String,
    pub protocol: String,
    pub touches_connector: bool,
    pub has_ref_plane: bool,
    pub length_mm: f64,
    pub via_count: usize,
    pub min_width_mm: f64,
    pub avg_width_mm: f64,
    pub z0_ohm: Option<f64>,
    pub r_dc_ohm: f64,
    pub delay_ps: f64,
    pub layers: Vec<String>,
    pub refs: Vec<String>,
    pub driver_refs: Vec<String>,
    pub checks: Vec<String>,
    pub segments: Vec<SimSignalSegment>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SimDiffPairSummary {
    pub base_name: String,
    pub pos_net: String,
    pub neg_net: String,
    pub protocol: String,
    pub length_pos_mm: f64,
    pub length_neg_mm: f64,
    pub skew_mm: f64,
    pub skew_ps: f64,
    pub z_diff_ohm: Option<f64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SimCrosstalkPair {
    pub net_a: String,
    pub net_b: String,
    pub layer: String,
    pub min_gap_mm: f64,
    pub parallel_mm: f64,
    pub coupling_pct: f64,
    pub severity: String,
    pub at: [f64; 2],
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PowerThermalSimResult {
    pub board_bounds: SimBounds,
    pub stackup_layers: Vec<String>,
    pub source_mode: String,
    pub ambient_c: f64,
    pub airflow_m_s: f64,
    pub rails: Vec<SimRailSummary>,
    pub thermal: SimThermalSummary,
    pub signals: Vec<SimSignalNetSummary>,
    pub diff_pairs: Vec<SimDiffPairSummary>,
    pub crosstalk_pairs: Vec<SimCrosstalkPair>,
    pub warnings: Vec<String>,
}


//! Corpus-Calibrated PCB Placement Rules, Declarative Floorplan Intent & Asymmetric Courtyard Geometry.
//!
//! Extracted from 47 production KiCad boards + IPC-7351B / SA-PCB best practices.
//! Properly handles asymmetric Pin-1-origin KiCad footprints (`courtyard_offset_x/y`),
//! declarative keepouts/proximity claims/blocks, and CW-to-KiCad-CCW rotation conversion.

use crate::pcb::geometry::BoundingBox2D;
use crate::pcb::model::{FootprintSemantic, Point2D};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum FunctionalCluster {
    MechanicalLocked,
    RfWirelessModule,
    EdgeConnector,
    EsdProtection,
    PowerRegulation,
    CoreDigitalMcu,
    ClockCrystal,
    DecouplingBypass,
    IndicatorLed,
    UserButton,
    AnalogSensorRf,
    GeneralPassive,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PlacementSideMode {
    Auto,
    TopOnly,
    DoubleSided,
}

impl Default for PlacementSideMode {
    fn default() -> Self {
        Self::Auto
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PlacementConstraint {
    #[serde(rename = "ref")]
    pub reference: String,
    #[serde(default)]
    pub edge: Option<String>,
    #[serde(default)]
    pub side: Option<String>,
    #[serde(default)]
    pub rotation_deg: Option<f64>,
    #[serde(default)]
    pub x_mm: Option<f64>,
    #[serde(default)]
    pub y_mm: Option<f64>,
}

/// Declarative keepout rectangle (RF antenna, HV isolation barrier, mechanical clearance).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FloorplanKeepout {
    pub x_min_mm: f64,
    pub y_min_mm: f64,
    pub x_max_mm: f64,
    pub y_max_mm: f64,
    #[serde(default)]
    pub layers: Vec<String>,
    #[serde(default)]
    pub reason: String,
}

/// Declarative proximity claim (e.g., decoupling cap <= 2.5mm from IC VDD, crystal <= 5mm from MCU).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProximityClaim {
    pub ref_a: String,
    pub ref_b: String,
    #[serde(default = "default_proximity_max")]
    pub max_dist_mm: f64,
    #[serde(default = "default_proximity_weight")]
    pub weight: f64,
}

fn default_proximity_max() -> f64 { 4.0 }
fn default_proximity_weight() -> f64 { 3.0 }

/// Declarative functional block region (e.g., power supply zone, analog front-end, motor driver).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FloorplanBlock {
    pub name: String,
    #[serde(default)]
    pub refs: Vec<String>,
    pub region_x_mm: f64,
    pub region_y_mm: f64,
    pub width_mm: f64,
    pub height_mm: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PlacementOptions {
    #[serde(default)]
    pub side_mode: PlacementSideMode,
    #[serde(default)]
    pub density_mode: crate::pcb::placement_profile::PlacementDensityMode,
    #[serde(default = "default_edge_margin")]
    pub edge_margin_mm: f64,
    #[serde(default = "default_courtyard_gap")]
    pub courtyard_gap_mm: f64,
    #[serde(default = "default_grid_step")]
    pub grid_step_mm: f64,
    #[serde(default)]
    pub constraints: Vec<PlacementConstraint>,
    #[serde(default)]
    pub keepouts: Vec<FloorplanKeepout>,
    #[serde(default)]
    pub proximity_claims: Vec<ProximityClaim>,
    #[serde(default)]
    pub blocks: Vec<FloorplanBlock>,
    /// Schematic functional block groups (each inner Vec holds member RefDes, e.g. from `kicad.json`).
    #[serde(default)]
    pub schematic_groups: Vec<Vec<String>>,
    #[serde(default = "default_anneal_seeds")]
    pub anneal_seeds: usize,
}

fn default_edge_margin() -> f64 { 1.5 }
fn default_courtyard_gap() -> f64 { 0.45 }
fn default_grid_step() -> f64 { 0.5 }
fn default_anneal_seeds() -> usize { 4 }

impl Default for PlacementOptions {
    fn default() -> Self {
        Self {
            side_mode: PlacementSideMode::Auto,
            density_mode: crate::pcb::placement_profile::PlacementDensityMode::Balanced,
            edge_margin_mm: default_edge_margin(),
            courtyard_gap_mm: default_courtyard_gap(),
            grid_step_mm: default_grid_step(),
            constraints: Vec::new(),
            keepouts: Vec::new(),
            proximity_claims: Vec::new(),
            blocks: Vec::new(),
            schematic_groups: Vec::new(),
            anneal_seeds: default_anneal_seeds(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PlacementMove {
    pub reference: String,
    pub cluster: FunctionalCluster,
    pub x: f64,
    pub y: f64,
    /// Internal Y-down CW rotation in degrees.
    pub rotation: f64,
    /// KiCad CCW orientation degrees (`SetOrientationDegrees`) = `(-rotation).rem_euclid(360.0)`.
    #[serde(default)]
    pub kicad_rotation_deg: f64,
    pub layer: String,
    pub reason: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PlacementPlanSummary {
    pub moves: Vec<PlacementMove>,
    pub board_bounds_mm: [f64; 4],
    pub side_mode_used: String,
    #[serde(default)]
    pub density_mode_used: String,
    #[serde(default)]
    pub whitespace_fragmentation_pct: f64,
    pub top_count: usize,
    pub bottom_count: usize,
    pub out_of_board_count: usize,
    #[serde(default)]
    pub collision_count: usize,
    #[serde(default)]
    pub unplaced_refs: Vec<String>,
    #[serde(default)]
    pub hpwl_mm: f64,
    #[serde(default)]
    pub crossings_estimate: usize,
    #[serde(default)]
    pub seeds_evaluated: usize,
    #[serde(default)]
    pub recommended_min_board_area_mm2: f64,
    #[serde(default)]
    pub passive_alignment_pct: f64,
    #[serde(default)]
    pub decoupling_median_mm: f64,
    #[serde(default)]
    pub packing_density_pct: f64,
    #[serde(default)]
    pub aligned_passive_banks: usize,
    #[serde(default)]
    pub equal_spacing_banks: usize,
    #[serde(default)]
    pub elegance_score: f64,
    #[serde(default)]
    pub elegance_findings: Vec<String>,
    #[serde(default)]
    pub star_junctions_detected: usize,
    #[serde(default)]
    pub sections: Vec<crate::pcb::placement_macro_blocks::BoardSectionSummary>,
    pub rf_keepout_notes: Vec<String>,
    #[serde(default)]
    pub stage_traces: Vec<crate::pcb::placement_stages::PlacementStageTrace>,
    #[serde(default)]
    pub signal_hpwl_excl_gnd_mm: f64,
    #[serde(default)]
    pub min_component_clearance_mm: f64,
    #[serde(default)]
    pub min_edge_pad_clearance_mm: f64,
    #[serde(default)]
    pub block_spread_mm: f64,
    #[serde(default)]
    pub mechanical_sanity_flags: Vec<String>,
    #[serde(default)]
    pub total_placement_ms: f64,
    #[serde(default)]
    pub parallel_workers_used: usize,
}

/// Classify a footprint into its real-world functional placement priority group.
pub fn classify_footprint(fp: &FootprintSemantic) -> FunctionalCluster {
    let r = fp.reference.to_uppercase();
    let v = fp.value.to_uppercase();
    let lib = fp.library_link.to_uppercase();
    if fp.locked
        || r.starts_with('H')
        || r.starts_with("MH")
        || r.starts_with("FID")
        || r.starts_with("LOGO")
        || lib.contains("MOUNTINGHOLE")
        || lib.contains("FIDUCIAL")
        || lib.contains("CREATIVE_COMMONS")
        || lib.contains("PLAIN_HOLE")
    {
        return FunctionalCluster::MechanicalLocked;
    }
    // Single-pad or tiny solder-jumper pads (1P-1.5x1.5, JP-2_1.5x1.5) are board pads/jumpers, not bulky edge connectors
    if (r.starts_with('J') || r.starts_with("JP"))
        && (fp.pads.len() <= 1 || lib.contains("1P-") || lib.contains("JP-") || lib.contains("SOLDERJUMPER"))
    {
        return FunctionalCluster::GeneralPassive;
    }
    // Horizontal board-edge cutout components (e.g. CP_Elec_*_Board_Edge_Mirrored) must sit on the board perimeter
    if fp.is_board_edge_cutout || lib.contains("BOARD_EDGE") || lib.contains("_CUTOUT") {
        return FunctionalCluster::EdgeConnector;
    }
    if v.contains("ESP32")
        || v.contains("WROOM")
        || v.contains("WROVER")
        || v.contains("ESP8266")
        || v.contains("ESP-12")
        || v.contains("ESP-07")
        || v.contains("ESP-01")
        || v.contains("NRF52")
        || v.contains("NRF53")
        || v.contains("NRF91")
        || v.contains("STM32WB")
        || v.contains("CC264")
        || v.contains("CC265")
        || v.contains("CC135")
        || v.contains("RFM9")
        || v.contains("SX126")
        || v.contains("SX127")
        || v.contains("LORA")
        || v.contains("GNSS")
        || v.contains("WIFI")
        || v.contains("WI-FI")
        || v.contains("ZIGBEE")
        || v.contains("XBEE")
        || v.contains("RAK31")
        || v.contains("RAK46")
        || v.contains("ANTENNA")
        || lib.contains("RF_MODULE")
        || lib.contains("RF_GPS")
        || lib.contains("RF_ANTENNA")
        || lib.contains("ESP32")
        || lib.contains("ESP8266")
        || lib.contains("WROOM")
        || lib.contains("ANTENNA")
        || r.starts_with("ANT")
    {
        return FunctionalCluster::RfWirelessModule;
    }
    if r.starts_with('J')
        || (r.starts_with('P') && r[1..].chars().next().map_or(false, |c| c.is_ascii_digit()) && fp.pads.len() >= 2)
        || r.starts_with("CON")
        || r.starts_with("CN")
        || r.starts_with("BT")
        || lib.contains("BATTERY")
        || lib.contains("RJ45")
        || lib.contains("SD_CARD")
        || lib.contains("MICROSD")
        || lib.contains("HDMI")
        || lib.contains("COAX")
        || lib.contains("DISPLAY")
        || lib.contains("CONNECTOR")
        || lib.contains("USB")
        || lib.contains("PINHEADER")
        || lib.contains("PINSOCKET")
        || lib.contains("TERMINALBLOCK")
        || lib.contains("TERMINAL")
        || lib.contains("BARREL")
        || lib.contains("JACK")
        || lib.contains("JST")
        || lib.contains("HEADER")
        || lib.contains("MOLEX")
        || v.contains("ISP")
        || v.contains("HEADER")
    {
        return FunctionalCluster::EdgeConnector;
    }
    if r.starts_with("SW") || r.starts_with("BTN") || lib.contains("BUTTON") || lib.contains("SWITCH") || lib.contains("TACT") {
        return FunctionalCluster::UserButton;
    }
    if r.starts_with("LED") || (r.starts_with('D') && (lib.contains("LED") || v.contains("LED"))) {
        return FunctionalCluster::IndicatorLed;
    }
    if v.contains("USBLC6") || v.contains("TVS") || v.contains("ESD") || v.contains("PESD")
        || v.contains("PRTR") || v.contains("TPD2E") || v.contains("TPD4E") || v.contains("SRV05")
        || v.contains("SMBJ") || v.contains("SMAJ") || lib.contains("TVS") || lib.contains("ESD")
    {
        return FunctionalCluster::EsdProtection;
    }
    if r.starts_with('Y') || r.starts_with('X') || lib.contains("CRYSTAL") || lib.contains("OSCILLATOR") {
        return FunctionalCluster::ClockCrystal;
    }
    let is_power_rail_token = |name: &str| -> bool {
        let u = name.trim().to_ascii_uppercase();
        if u.is_empty() || u.contains("GND") || u == "VSS" || u == "AGND" || u == "DGND" || u == "PGND" {
            return false;
        }
        u.starts_with('+')
            || u.contains("VBUS")
            || u.contains("VIN")
            || u.contains("VBAT")
            || u.contains("VCC")
            || u.contains("VDD")
            || u.contains("3V3")
            || u.contains("3.3V")
            || u.contains("5V")
            || u.contains("12V")
            || u.contains("24V")
            || u.contains("1V8")
    };
    let distinct_pwr_rails = if (r.starts_with('U') || r.starts_with("VR") || r.starts_with("IC")) && fp.pads.len() >= 3 && fp.pads.len() <= 20 {
        let mut rails: Vec<&str> = fp.pads.iter().map(|p| p.net_name.as_str()).filter(|n| is_power_rail_token(n)).collect();
        rails.sort_unstable();
        rails.dedup();
        rails.len()
    } else {
        0
    };
    let is_pwr_diode = r.starts_with('D')
        && (v.contains("SS14") || v.contains("SS24") || v.contains("SS34") || v.contains("SS54")
            || v.contains("MBR") || v.contains("B5819") || v.contains("1N58") || v.contains("SCHOTTKY")
            || lib.contains("D_SMA") || lib.contains("D_SMB") || lib.contains("D_SMC"));
    let is_pwr_mosfet = r.starts_with('Q')
        && (v.contains("AO34") || v.contains("SI23") || v.contains("DMG") || v.contains("IRLZ")
            || v.contains("IRF") || lib.contains("MOSFET")
            || fp.pads.iter().any(|p| is_power_rail_token(&p.net_name)));
    if (r.starts_with('L') && !r.starts_with("LS") && !r.starts_with("LED"))
        || (r.starts_with('F') && !r.starts_with("FB") && !r.starts_with("FID"))
        || r.starts_with("VR")
        || r.starts_with('T') && !r.starts_with("TP") && !r.starts_with("TH")
        || r.starts_with('K')
        || is_pwr_diode
        || is_pwr_mosfet
        || v.contains("TP4056")
        || v.contains("BQ24")
        || v.contains("MCP738")
        || v.contains("SY80")
        || v.contains("MT3608")
        || v.contains("LM2596")
        || distinct_pwr_rails >= 2
        || lib.contains("INDUCTOR")
        || lib.contains("REGULATOR")
        || lib.contains("CONVERTER")
        || v.contains("LDO")
        || v.contains("BUCK")
        || v.contains("BOOST")
        || v.contains("PMIC")
        || v.contains("REG")
        || v.contains("MP23")
        || v.contains("AMS1117")
        || v.contains("LM1117")
        || v.contains("AP2112")
        || v.contains("XC62")
        || v.contains("ME62")
        || v.contains("MCP17")
        || v.contains("TLV7")
        || v.contains("RT90")
        || v.contains("TPS")
    {
        return FunctionalCluster::PowerRegulation;
    }
    if (r.starts_with('U') || r.starts_with("IC"))
        && (fp.pads.len() >= 16
            || v.contains("ATTINY") || v.contains("ATMEGA") || v.contains("STM32")
            || v.contains("RP2040") || v.contains("RP2350") || v.contains("PIC")
            || v.contains("MCU") || v.contains("SAMD") || v.contains("FPGA")
            || v.contains("CH340") || v.contains("CP210") || v.contains("FT232")
            || v.contains("W25Q") || v.contains("W5500") || v.contains("LAN8720"))
    {
        return FunctionalCluster::CoreDigitalMcu;
    }
    if r.starts_with('U') || r.starts_with("IC") || r.starts_with('Q')
        || r.starts_with("BZ") || r.starts_with("LS") || r.starts_with("MK") || r.starts_with("RV")
    {
        return FunctionalCluster::AnalogSensorRf;
    }
    if r.starts_with('C')
        && (v.contains("100N") || v.contains("0.1U") || v.contains("1U") || v.contains("10N"))
    {
        return FunctionalCluster::DecouplingBypass;
    }
    FunctionalCluster::GeneralPassive
}

pub fn is_perimeter_component(c: FunctionalCluster) -> bool {
    matches!(
        c,
        FunctionalCluster::EdgeConnector
            | FunctionalCluster::RfWirelessModule
            | FunctionalCluster::UserButton
    )
}

pub fn cluster_priority(c: FunctionalCluster) -> u8 {
    // Place CoreDigitalMcu BEFORE EdgeConnectors so edge connectors can inspect the MCU's
    // connected pin directions and group on the matching board edges with minimal wire crossings!
    match c {
        FunctionalCluster::MechanicalLocked => 0,
        FunctionalCluster::RfWirelessModule => 1,
        FunctionalCluster::CoreDigitalMcu => 2,
        FunctionalCluster::EdgeConnector => 3,
        FunctionalCluster::EsdProtection => 4,
        FunctionalCluster::ClockCrystal => 5,
        FunctionalCluster::PowerRegulation => 6,
        FunctionalCluster::AnalogSensorRf => 7,
        FunctionalCluster::UserButton => 8,
        FunctionalCluster::IndicatorLed => 9,
        FunctionalCluster::DecouplingBypass => 10,
        FunctionalCluster::GeneralPassive => 11,
    }
}

pub fn has_tht_pad(fp: &FootprintSemantic) -> bool {
    fp.pads
        .iter()
        .any(|p| p.pad_type == "thru_hole" || p.pad_type == "np_thru_hole")
}

pub fn is_low_profile_smd_passive(fp: &FootprintSemantic) -> bool {
    let r = fp.reference.to_ascii_uppercase();
    !has_tht_pad(fp)
        && fp.courtyard_width <= 4.5
        && fp.courtyard_length <= 4.5
        && (r.starts_with('C') || r.starts_with('R') || r.starts_with('D') || r.starts_with("FB"))
}

pub fn normalize_cardinal(rot: f64) -> f64 {
    let q = (rot / 90.0).round() * 90.0;
    ((q % 360.0) + 360.0) % 360.0
}

/// Converts internal Y-down CW rotation to KiCad CCW degrees (`SetOrientationDegrees`).
pub fn cw_to_kicad_ccw_deg(rot_cw_deg: f64) -> f64 {
    let deg = (-rot_cw_deg).rem_euclid(360.0);
    if (deg - 360.0).abs() < 1e-6 || deg.abs() < 1e-6 { 0.0 } else { round3(deg) }
}

/// Computes the world-space courtyard center when footprint origin `(0,0)` is at `(x, y)` rotated CW.
pub fn rotated_courtyard_center(x: f64, y: f64, rot_deg: f64, fp: &FootprintSemantic) -> Point2D {
    rotated_courtyard_center_on_layer(x, y, rot_deg, &fp.layer, fp)
}

pub fn rotated_courtyard_center_on_layer(x: f64, y: f64, rot_deg: f64, layer: &str, fp: &FootprintSemantic) -> Point2D {
    let rad = rot_deg.to_radians();
    let cos = rad.cos();
    let sin = rad.sin();
    let flip_sign = if (layer == "B.Cu") != (fp.layer == "B.Cu") { -1.0 } else { 1.0 };
    let ox = fp.courtyard_offset_x;
    let oy = fp.courtyard_offset_y * flip_sign;
    Point2D {
        x: x + ox * cos - oy * sin,
        y: y + ox * sin + oy * cos,
    }
}

/// Exact world-space AABB of the footprint's courtyard (respecting asymmetric Pin-1 origins!).
pub fn courtyard_box(x: f64, y: f64, rot_deg: f64, fp: &FootprintSemantic) -> BoundingBox2D {
    courtyard_box_on_layer(x, y, rot_deg, &fp.layer, fp)
}

pub fn courtyard_box_on_layer(x: f64, y: f64, rot_deg: f64, layer: &str, fp: &FootprintSemantic) -> BoundingBox2D {
    let rad = rot_deg.to_radians();
    let cos = rad.cos().abs();
    let sin = rad.sin().abs();
    let w = fp.courtyard_width.max(1.0) * cos + fp.courtyard_length.max(1.0) * sin;
    let h = fp.courtyard_width.max(1.0) * sin + fp.courtyard_length.max(1.0) * cos;
    let c = rotated_courtyard_center_on_layer(x, y, rot_deg, layer, fp);
    BoundingBox2D {
        min_x: c.x - w * 0.5,
        max_x: c.x + w * 0.5,
        min_y: c.y - h * 0.5,
        max_y: c.y + h * 0.5,
    }
}

pub fn inflated_box(x: f64, y: f64, rot: f64, fp: &FootprintSemantic, pad: f64) -> BoundingBox2D {
    let mut b = courtyard_box(x, y, rot, fp);
    let half = pad * 0.5;
    b.min_x -= half;
    b.max_x += half;
    b.min_y -= half;
    b.max_y += half;
    b
}

/// Inflated world-space sub-boxes for compound T/L courtyards on `layer`.
pub fn courtyard_sub_boxes_on_layer_inflated(
    x: f64,
    y: f64,
    rot_deg: f64,
    layer: &str,
    fp: &FootprintSemantic,
    pad: f64,
) -> Vec<BoundingBox2D> {
    let half = pad * 0.5;
    let mut subs = fp.world_sub_courtyard_boxes_on_layer(x, y, rot_deg, layer);
    for b in &mut subs {
        b.min_x -= half;
        b.max_x += half;
        b.min_y -= half;
        b.max_y += half;
    }
    subs
}

/// Compound label-unit inflated sub-boxes respecting RefDes clearance on normal parts
/// while preserving hollow pockets beside T/L RF modules and notched connectors.
pub fn label_unit_sub_boxes_on_layer_inflated(
    x: f64,
    y: f64,
    rot_deg: f64,
    layer: &str,
    fp: &FootprintSemantic,
    pad: f64,
) -> Vec<BoundingBox2D> {
    if fp.courtyard_sub_boxes.len() < 2 {
        let b = label_unit_inflated_box(x, y, rot_deg, layer, fp, pad);
        return vec![b];
    }
    let half = pad * 0.5;
    let mut subs = fp.world_sub_courtyard_boxes_on_layer(x, y, rot_deg, layer);
    let r = fp.reference.trim().as_bytes();
    let b0 = r.first().map(|c| c.to_ascii_uppercase()).unwrap_or(0);
    let b1 = r.get(1).map(|c| c.to_ascii_uppercase()).unwrap_or(0);
    let is_mech = fp.exclude_from_pos_or_bom
        || r.is_empty()
        || b0 == b'H'
        || (b0 == b'M' && b1 == b'H')
        || (b0 == b'F' && b1 == b'I')
        || (b0 == b'T' && b1 == b'P')
        || fp.reference.trim().eq_ignore_ascii_case("REF**");
    let max_dim = fp.courtyard_width.max(fp.courtyard_length);
    if !is_mech && max_dim <= 22.0 {
        let bc = rotated_body_center_on_layer(x, y, rot_deg, layer, fp);
        let mut target_idx = 0usize;
        let mut best_d = f64::INFINITY;
        for (idx, sb) in subs.iter().enumerate() {
            let d = sb.point_distance(bc);
            if d < best_d {
                best_d = d;
                target_idx = idx;
            }
        }
        subs[target_idx].min_y -= 1.22;
    }
    for b in &mut subs {
        b.min_x -= half;
        b.max_x += half;
        b.min_y -= half;
        b.max_y += half;
    }
    subs
}

/// Unified Component + RefDes Label entity bounding envelope for same-layer separation.
/// Reserves each visible component's North-Pole (-Y) silkscreen label band directly attached
/// to its courtyard so adjacent rows never collapse their RefDes labels onto each other.
pub fn label_unit_inflated_box(
    x: f64,
    y: f64,
    rot: f64,
    layer: &str,
    fp: &FootprintSemantic,
    pad: f64,
) -> BoundingBox2D {
    let mut b = courtyard_box_on_layer(x, y, rot, layer, fp);
    let r = fp.reference.trim().as_bytes();
    let b0 = r.first().map(|c| c.to_ascii_uppercase()).unwrap_or(0);
    let b1 = r.get(1).map(|c| c.to_ascii_uppercase()).unwrap_or(0);
    let is_mech = fp.exclude_from_pos_or_bom
        || r.is_empty()
        || b0 == b'H'
        || (b0 == b'M' && b1 == b'H')
        || (b0 == b'F' && b1 == b'I')
        || (b0 == b'T' && b1 == b'P')
        || fp.reference.trim().eq_ignore_ascii_case("REF**");
    let max_dim = fp.courtyard_width.max(fp.courtyard_length);
    if !is_mech && max_dim <= 22.0 {
        let is_small_passive = fp.pads.len() <= 2
            && max_dim <= 4.8
            && (matches!(b0, b'R' | b'C' | b'D' | b'L') || (b0 == b'F' && b1 == b'B'));
        // Reserve real physical North-Pole (-Y) band for an upright 0.80mm RefDes + clearance
        // directly attached to the component courtyard as a single atomic placement unit.
        let north_headroom = if is_small_passive { 1.12 } else { 1.22 };
        b.min_y -= north_headroom;
        // Ensure narrow/vertical footprints also reserve centered horizontal width for upright 0 deg text.
        let ref_chars = r.len().clamp(2, 5) as f64;
        let min_w = if is_small_passive {
            (ref_chars * 0.66 + 0.18).min(2.60)
        } else {
            (ref_chars * 0.68 + 0.20).min(3.10)
        };
        let cur_w = b.max_x - b.min_x;
        if cur_w < min_w {
            let extra = (min_w - cur_w) * 0.5;
            b.min_x -= extra;
            b.max_x += extra;
        }
    }
    let half = pad * 0.5;
    b.min_x -= half;
    b.max_x += half;
    b.min_y -= half;
    b.max_y += half;
    b
}

/// World-space center of the footprint's physical mechanical body (`F.Fab`/`B.Fab`),
/// respecting asymmetric origins and B.Cu mirroring.
pub fn rotated_body_center_on_layer(x: f64, y: f64, rot_deg: f64, layer: &str, fp: &FootprintSemantic) -> Point2D {
    let rad = rot_deg.to_radians();
    let cos = rad.cos();
    let sin = rad.sin();
    let flip_sign = if (layer == "B.Cu") != (fp.layer == "B.Cu") { -1.0 } else { 1.0 };
    let ox = fp.body_offset_x;
    let oy = fp.body_offset_y * flip_sign;
    Point2D {
        x: x + ox * cos - oy * sin,
        y: y + ox * sin + oy * cos,
    }
}

/// Exact world-space AABB of the footprint's physical body (`F.Fab`/`B.Fab` metal shell or module PCB),
/// excluding invisible `F.CrtYd` margins and RF air-keepout polygons.
pub fn body_box(x: f64, y: f64, rot_deg: f64, fp: &FootprintSemantic) -> BoundingBox2D {
    body_box_on_layer(x, y, rot_deg, &fp.layer, fp)
}

pub fn body_box_on_layer(x: f64, y: f64, rot_deg: f64, layer: &str, fp: &FootprintSemantic) -> BoundingBox2D {
    let rad = rot_deg.to_radians();
    let cos = rad.cos().abs();
    let sin = rad.sin().abs();
    let bw = if fp.body_width > 0.1 { fp.body_width } else { fp.courtyard_width.max(1.0) };
    let bl = if fp.body_length > 0.1 { fp.body_length } else { fp.courtyard_length.max(1.0) };
    let w = bw * cos + bl * sin;
    let h = bw * sin + bl * cos;
    let c = rotated_body_center_on_layer(x, y, rot_deg, layer, fp);
    BoundingBox2D {
        min_x: c.x - w * 0.5,
        max_x: c.x + w * 0.5,
        min_y: c.y - h * 0.5,
        max_y: c.y + h * 0.5,
    }
}

/// Exact world-space AABB of all non-NPTH copper pads on the footprint.
pub fn pad_copper_box_on_layer(x: f64, y: f64, rot_deg: f64, layer: &str, fp: &FootprintSemantic) -> Option<BoundingBox2D> {
    let rad = rot_deg.to_radians();
    let cos = rad.cos();
    let sin = rad.sin();
    let flip_sign = if (layer == "B.Cu") != (fp.layer == "B.Cu") { -1.0 } else { 1.0 };
    let mut min_x = f64::INFINITY;
    let mut max_x = f64::NEG_INFINITY;
    let mut min_y = f64::INFINITY;
    let mut max_y = f64::NEG_INFINITY;
    let mut any = false;
    for p in &fp.pads {
        if p.pad_type == "np_thru_hole" {
            continue;
        }
        let lx = p.rel_x;
        let ly = p.rel_y * flip_sign;
        let wx = x + lx * cos - ly * sin;
        let wy = y + lx * sin + ly * cos;
        let pad_world_rad = (rot_deg - fp.rotation - p.rotation).to_radians();
        let p_cos = pad_world_rad.cos().abs();
        let p_sin = pad_world_rad.sin().abs();
        let hw = (p.width * p_cos + p.height * p_sin) * 0.5;
        let hh = (p.width * p_sin + p.height * p_cos) * 0.5;
        min_x = min_x.min(wx - hw);
        max_x = max_x.max(wx + hw);
        min_y = min_y.min(wy - hh);
        max_y = max_y.max(wy + hh);
        any = true;
    }
    if any && min_x.is_finite() {
        Some(BoundingBox2D { min_x, max_x, min_y, max_y })
    } else {
        None
    }
}

/// Chooses a cardinal CW rotation aligning the footprint's longest dimension parallel to `edge`.
pub fn best_edge_parallel_rotation(edge: &str, fp: &FootprintSemantic) -> f64 {
    let u = format!("{} {}", fp.library_link, fp.value).to_ascii_uppercase();
    let is_vert_pin_header = (u.contains("PINHEADER") || u.contains("PINSOCKET"))
        && !u.contains("HORIZONTAL")
        && !u.contains("RIGHTANGLE")
        && !u.contains("RIGHT_ANGLE")
        && !u.contains("SIDE_ENTRY")
        && !u.contains("EDGE_MOUNT");
    if is_vert_pin_header {
        // Straight vertical pin headers MUST run their long pin strip strictly PARALLEL to the board edge like a wall.
        let e = edge.trim().to_ascii_lowercase();
        let horizontal_edge = matches!(e.as_str(), "top" | "bottom");
        let cw = fp.courtyard_width.max(0.8);
        let cl = fp.courtyard_length.max(0.8);
        return if horizontal_edge {
            if cw >= cl { 0.0 } else { 90.0 }
        } else if cl >= cw {
            0.0
        } else {
            90.0
        };
    }
    if let Some(local_deg) = fp.effective_mating_outward_local_deg() {
        let target_world = crate::pcb::connector_geometry::edge_outward_deg(edge);
        return normalize_cardinal(target_world - local_deg);
    }
    let e = edge.trim().to_lowercase();
    let horizontal_edge = matches!(e.as_str(), "top" | "bottom");
    let cw = fp.courtyard_width.max(0.8);
    let cl = fp.courtyard_length.max(0.8);
    // Universal outward-facing fallback (KLC F5.1 convention):
    // When cw >= cl (pins along X), local +Y (90 deg) is the mating face -> rotate +Y toward outward edge normal.
    // When cl > cw (pins along Y), local +X (0 deg) is the mating face -> rotate +X toward outward edge normal.
    if horizontal_edge {
        if cw >= cl {
            if e == "bottom" { 0.0 } else { 180.0 }
        } else {
            if e == "bottom" { 90.0 } else { 270.0 }
        }
    } else if cl >= cw {
        if e == "right" { 0.0 } else { 180.0 }
    } else if e == "right" {
        270.0
    } else {
        90.0
    }
}

/// Returns true for ALL board-edge / side-entry connectors whose physical metal/plastic body
/// front face MUST sit flush (`0.0mm`) with the board outline — neither recessed inside nor
/// protruding outside the board — regardless of internal pad/pin positions.
pub fn is_flush_outer_edge_connector(fp: &FootprintSemantic) -> bool {
    let u = format!("{} {}", fp.library_link, fp.value).to_uppercase();
    // Vertical straight pin headers/sockets have pins going up through the board and THT copper
    // annular rings right at the body edge, so they stay safely inset unless explicitly horizontal.
    let is_vertical_header = (u.contains("PINHEADER") || u.contains("PINSOCKET"))
        && !u.contains("HORIZONTAL")
        && !u.contains("RIGHTANGLE")
        && !u.contains("RIGHT_ANGLE")
        && !u.contains("SIDE_ENTRY")
        && !u.contains("EDGE_MOUNT");
    if is_vertical_header
        || u.contains("DIODE")
        || u.contains("D_SMA")
        || u.contains("D_SMB")
        || u.contains("D_SMC")
        || u.contains("SMAJ")
        || u.contains("SMBJ")
    {
        return false;
    }
    if fp.effective_mating_outward_local_deg().is_some() {
        return true;
    }
    u.contains("USB")
        || u.contains("TYPE-C")
        || u.contains("TYPE_C")
        || u.contains("USBC")
        || u.contains("RECEPTACLE")
        || u.contains("BARREL")
        || u.contains("JACK")
        || u.contains("RJ45")
        || u.contains("RJ11")
        || u.contains("RJ12")
        || u.contains("ETHERNET")
        || u.contains("HDMI")
        || u.contains("DISPLAYPORT")
        || u.contains("VGA")
        || u.contains("DSUB")
        || u.contains("D-SUB")
        || u.contains("SD_CARD")
        || u.contains("MICROSD")
        || u.contains("TF_CARD")
        || u.contains("CARD_HOLDER")
        || u.contains("SIM_")
        || u.contains("NANOSIM")
        || u.contains("MICROSIM")
        || u.contains("SMA_")
        || u.contains("BNC")
        || u.contains("COAX")
        || u.contains("U.FL")
        || u.contains("UFL")
        || u.contains("IPEX")
        || u.contains("AUDIO")
        || u.contains("TOSLINK")
        || u.contains("RCA")
        || u.contains("XLR")
        || u.contains("DIN_")
        || u.contains("FPC")
        || u.contains("FFC")
        || u.contains("HORIZONTAL")
        || u.contains("RIGHTANGLE")
        || u.contains("RIGHT_ANGLE")
        || u.contains("SIDE_ENTRY")
        || u.contains("EDGE_MOUNT")
        || u.contains("SHROUDED")
}

/// True when the component must align its **physical body (`F.Fab`)** flush (`0.0mm`) to the board edge:
/// 1. All edge-mating connectors (USB-C, USB, HDMI, RJ45, Barrel/Audio Jack, SD, SMA, horizontal JST, etc.)
/// 2. All RF / Wi-Fi / BLE / LoRa / GNSS antenna modules (ESP32, WROOM, nRF52, LoRa, PCB/chip antennas)
pub fn uses_body_flush_edge_alignment(fp: &FootprintSemantic, cluster: FunctionalCluster) -> bool {
    matches!(cluster, FunctionalCluster::RfWirelessModule)
        || (cluster == FunctionalCluster::EdgeConnector && is_flush_outer_edge_connector(fp))
}

pub fn perimeter_outward_inset(fp: &FootprintSemantic, cluster: FunctionalCluster, _margin: f64) -> f64 {
    if fp.is_board_edge_cutout {
        return 0.0;
    }
    match cluster {
        FunctionalCluster::RfWirelessModule => 1.15,
        FunctionalCluster::EdgeConnector if is_flush_outer_edge_connector(fp) => 0.90,
        FunctionalCluster::EdgeConnector => (_margin * 0.78).clamp(0.95, 1.40),
        FunctionalCluster::UserButton => (_margin * 0.78).clamp(0.95, 1.40),
        _ => _margin.clamp(0.95, 1.60),
    }
}

/// Computes the exact strict safe origin bounds `(min_ox, max_ox, min_oy, max_oy)` for a footprint
/// enforcing courtayrd, physical body (`>=0.70mm`), and copper pad (`>=0.85mm`) board-edge margins
/// simultaneously so pins, connectors, and bodies can NEVER protrude outside `Edge.Cuts`.
pub fn strict_board_origin_bounds(
    rot: f64,
    layer: &str,
    fp: &FootprintSemantic,
    cluster: FunctionalCluster,
    bbox: &BoundingBox2D,
    margin: f64,
) -> (f64, f64, f64, f64) {
    let flush = uses_body_flush_edge_alignment(fp, cluster);
    let cy_inset = if fp.is_board_edge_cutout {
        0.0
    } else if flush {
        if cluster == FunctionalCluster::RfWirelessModule { 1.15 } else { 0.90 }
    } else if matches!(cluster, FunctionalCluster::EdgeConnector | FunctionalCluster::UserButton) {
        margin.clamp(0.85, 1.35)
    } else {
        margin.clamp(0.75, 1.45)
    };
    let rel_cy = if flush {
        body_box_on_layer(0.0, 0.0, rot, layer, fp)
    } else {
        courtyard_box_on_layer(0.0, 0.0, rot, layer, fp)
    };
    let mut min_ox = bbox.min_x + cy_inset - rel_cy.min_x;
    let mut max_ox = bbox.max_x - cy_inset - rel_cy.max_x;
    let mut min_oy = bbox.min_y + cy_inset - rel_cy.min_y;
    let mut max_oy = bbox.max_y - cy_inset - rel_cy.max_y;

    if !fp.is_board_edge_cutout {
        let body_inset = if cluster == FunctionalCluster::RfWirelessModule {
            1.15
        } else if cluster == FunctionalCluster::EdgeConnector {
            0.90
        } else {
            0.75
        };
        let rel_body = body_box_on_layer(0.0, 0.0, rot, layer, fp);
        min_ox = min_ox.max(bbox.min_x + body_inset - rel_body.min_x);
        max_ox = max_ox.min(bbox.max_x - body_inset - rel_body.max_x);
        min_oy = min_oy.max(bbox.min_y + body_inset - rel_body.min_y);
        max_oy = max_oy.min(bbox.max_y - body_inset - rel_body.max_y);

        if let Some(pb) = pad_copper_box_on_layer(0.0, 0.0, rot, layer, fp) {
            let pad_inset = 0.85;
            min_ox = min_ox.max(bbox.min_x + pad_inset - pb.min_x);
            max_ox = max_ox.min(bbox.max_x - pad_inset - pb.max_x);
            min_oy = min_oy.max(bbox.min_y + pad_inset - pb.min_y);
            max_oy = max_oy.min(bbox.max_y - pad_inset - pb.max_y);
        }
    }
    (min_ox, max_ox, min_oy, max_oy)
}

/// Computes the exact normal-axis origin coordinate (`x` for left/right edges, `y` for top/bottom edges)
/// maintaining the strict perimeter safety margin on physical body, courtyard, and all copper pads so
/// pins and receptacle shields NEVER protrude outside the board outline.
pub fn compute_flush_edge_axis_coord(
    edge: &str,
    bbox: &BoundingBox2D,
    rot: f64,
    layer: &str,
    fp: &FootprintSemantic,
    cluster: FunctionalCluster,
    margin: f64,
) -> f64 {
    let e = edge.trim().to_lowercase();
    let eff_inset = perimeter_outward_inset(fp, cluster, margin);
    let (min_ox, max_ox, min_oy, max_oy) = strict_board_origin_bounds(rot, layer, fp, cluster, bbox, eff_inset);
    let coord = match e.as_str() {
        "left" => if min_ox <= max_ox { min_ox } else { (min_ox + max_ox) * 0.5 },
        "right" => if min_ox <= max_ox { max_ox } else { (min_ox + max_ox) * 0.5 },
        "top" => if min_oy <= max_oy { min_oy } else { (min_oy + max_oy) * 0.5 },
        _ => if min_oy <= max_oy { max_oy } else { (min_oy + max_oy) * 0.5 },
    };
    round3(coord)
}

pub fn infer_perimeter_edge(
    fp: &FootprintSemantic,
    cluster: FunctionalCluster,
    x: f64,
    y: f64,
    rot: f64,
    layer: &str,
    bbox: &BoundingBox2D,
) -> &'static str {
    let b = if uses_body_flush_edge_alignment(fp, cluster) {
        body_box_on_layer(x, y, rot, layer, fp)
    } else {
        courtyard_box_on_layer(x, y, rot, layer, fp)
    };
    let d_left = (b.min_x - bbox.min_x).abs();
    let d_right = (bbox.max_x - b.max_x).abs();
    let d_top = (b.min_y - bbox.min_y).abs();
    let d_bottom = (bbox.max_y - b.max_y).abs();
    let edges = [("left", d_left), ("right", d_right), ("top", d_top), ("bottom", d_bottom)];
    let min_d = d_left.min(d_right).min(d_top).min(d_bottom);

    let (bw, bh) = (b.width(), b.height());
    edges
        .into_iter()
        .min_by(|a, b_edge| {
            let a_tie = (a.1 - min_d) <= 0.85;
            let b_tie = (b_edge.1 - min_d) <= 0.85;
            if a_tie && b_tie {
                if let Some(local_deg) = fp.effective_mating_outward_local_deg() {
                    let rad = (local_deg + rot).rem_euclid(360.0).to_radians();
                    let (wx, wy) = (rad.cos(), rad.sin());
                    let unit = |e: &str| -> (f64, f64) {
                        match e {
                            "right" => (1.0, 0.0),
                            "bottom" => (0.0, 1.0),
                            "left" => (-1.0, 0.0),
                            _ => (0.0, -1.0),
                        }
                    };
                    let (ax, ay) = unit(a.0);
                    let (bx, by) = unit(b_edge.0);
                    let da = wx * ax + wy * ay;
                    let db = wx * bx + wy * by;
                    if (da - db).abs() > 0.25 {
                        return db.total_cmp(&da);
                    }
                }
                let a_horiz = matches!(a.0, "top" | "bottom");
                let b_horiz = matches!(b_edge.0, "top" | "bottom");
                if a_horiz != b_horiz {
                    if bh > bw * 1.15 {
                        return a_horiz.cmp(&b_horiz);
                    } else if bw > bh * 1.15 {
                        return b_horiz.cmp(&a_horiz);
                    }
                }
            }
            a.1.total_cmp(&b_edge.1)
        })
        .map(|(e, _)| e)
        .unwrap_or("left")
}

/// Hard perimeter enforcement predicate: returns true iff an `EdgeConnector` sits strictly along
/// a board perimeter edge rather than drifting into the board interior.
pub fn is_footprint_on_board_edge(
    fp: &FootprintSemantic,
    cluster: FunctionalCluster,
    x: f64,
    y: f64,
    rot: f64,
    layer: &str,
    bbox: &BoundingBox2D,
    margin: f64,
) -> bool {
    if !footprint_fits_board_bounds(fp, cluster, x, y, rot, layer, bbox, margin) {
        return false;
    }
    if cluster != FunctionalCluster::EdgeConnector {
        return true;
    }
    let edge = infer_perimeter_edge(fp, cluster, x, y, rot, layer, bbox);
    if uses_body_flush_edge_alignment(fp, cluster) {
        let phys = body_box_on_layer(x, y, rot, layer, fp);
        let d_edge = match edge {
            "left" => (phys.min_x - bbox.min_x).abs(),
            "right" => (bbox.max_x - phys.max_x).abs(),
            "top" => (phys.min_y - bbox.min_y).abs(),
            _ => (bbox.max_y - phys.max_y).abs(),
        };
        if d_edge > 2.00 {
            return false;
        }
        if let Some(local_deg) = fp.effective_mating_outward_local_deg() {
            let rad = (local_deg + rot).rem_euclid(360.0).to_radians();
            let (wx, wy) = (rad.cos(), rad.sin());
            let (ex, ey) = match edge {
                "right" => (1.0, 0.0),
                "bottom" => (0.0, 1.0),
                "left" => (-1.0, 0.0),
                _ => (0.0, -1.0),
            };
            if wx * ex + wy * ey < 0.707 {
                return false;
            }
        }
        return true;
    }
    let cb = courtyard_box_on_layer(x, y, rot, layer, fp);
    let d_edge = match edge {
        "left" => (cb.min_x - bbox.min_x).abs(),
        "right" => (bbox.max_x - cb.max_x).abs(),
        "top" => (cb.min_y - bbox.min_y).abs(),
        _ => (bbox.max_y - cb.max_y).abs(),
    };
    d_edge <= (margin * 1.40).clamp(1.65, 2.50)
}

/// Single strict perimeter boundary check: validates physical body (`>=0.65mm`), courtyard,
/// and all copper pads (`>=0.78mm`) so nothing protrudes into or outside the safety perimeter.
pub fn footprint_fits_board_bounds(
    fp: &FootprintSemantic,
    cluster: FunctionalCluster,
    x: f64,
    y: f64,
    rot: f64,
    layer: &str,
    bbox: &BoundingBox2D,
    margin: f64,
) -> bool {
    let phys = body_box_on_layer(x, y, rot, layer, fp);
    let body_tol = if fp.is_board_edge_cutout {
        -0.005
    } else if cluster == FunctionalCluster::RfWirelessModule {
        1.05
    } else if cluster == FunctionalCluster::EdgeConnector {
        0.80
    } else {
        0.65
    };
    if !bbox.contains_box(&phys, body_tol) {
        return false;
    }
    if !uses_body_flush_edge_alignment(fp, cluster) {
        let raw = courtyard_box_on_layer(x, y, rot, layer, fp);
        let edge_tol = if matches!(cluster, FunctionalCluster::EdgeConnector | FunctionalCluster::UserButton) {
            (margin * 0.55).clamp(0.65, 1.15)
        } else {
            (margin * 0.55).clamp(0.62, 1.25)
        };
        if !bbox.contains_box(&raw, edge_tol) {
            return false;
        }
    }
    if let Some(pb) = pad_copper_box_on_layer(x, y, rot, layer, fp) {
        let min_pad_edge = if fp.is_board_edge_cutout { 0.0 } else { 0.78 };
        if !bbox.contains_box(&pb, min_pad_edge) {
            return false;
        }
    }
    true
}

pub fn edge_anchor(edge: &str, bbox: &BoundingBox2D, fp: &FootprintSemantic, margin: f64) -> (f64, f64, f64) {
    let cx = (bbox.min_x + bbox.max_x) * 0.5;
    let cy = (bbox.min_y + bbox.max_y) * 0.5;
    let rot = best_edge_parallel_rotation(edge, fp);
    let cl = classify_footprint(fp);
    let rel = if uses_body_flush_edge_alignment(fp, cl) {
        body_box(0.0, 0.0, rot, fp)
    } else {
        courtyard_box(0.0, 0.0, rot, fp)
    };
    let (ox, oy) = match edge.trim().to_lowercase().as_str() {
        "left" => (
            compute_flush_edge_axis_coord("left", bbox, rot, &fp.layer, fp, cl, margin),
            cy - (rel.min_y + rel.max_y) * 0.5,
        ),
        "right" => (
            compute_flush_edge_axis_coord("right", bbox, rot, &fp.layer, fp, cl, margin),
            cy - (rel.min_y + rel.max_y) * 0.5,
        ),
        "top" => (
            cx - (rel.min_x + rel.max_x) * 0.5,
            compute_flush_edge_axis_coord("top", bbox, rot, &fp.layer, fp, cl, margin),
        ),
        "bottom" => (
            cx - (rel.min_x + rel.max_x) * 0.5,
            compute_flush_edge_axis_coord("bottom", bbox, rot, &fp.layer, fp, cl, margin),
        ),
        "corner" => (
            compute_flush_edge_axis_coord("left", bbox, rot, &fp.layer, fp, cl, margin),
            compute_flush_edge_axis_coord("top", bbox, rot, &fp.layer, fp, cl, margin),
        ),
        _ => (cx - (rel.min_x + rel.max_x) * 0.5, cy - (rel.min_y + rel.max_y) * 0.5),
    };
    (ox, oy, rot)
}

/// Clamps footprint origin `(x, y)` strictly inside `bbox` respecting courtyard, body, and copper pad margins.
pub fn clamp_origin_to_board_on_layer(
    x: f64,
    y: f64,
    rot: f64,
    layer: &str,
    fp: &FootprintSemantic,
    bbox: &BoundingBox2D,
    margin: f64,
) -> (f64, f64) {
    let cl = classify_footprint(fp);
    let (min_ox, max_ox, min_oy, max_oy) = strict_board_origin_bounds(rot, layer, fp, cl, bbox, margin);
    let cx = if min_ox <= max_ox { x.clamp(min_ox, max_ox) } else { (min_ox + max_ox) * 0.5 };
    let cy = if min_oy <= max_oy { y.clamp(min_oy, max_oy) } else { (min_oy + max_oy) * 0.5 };
    (cx, cy)
}

pub fn clamp_origin_to_board(
    x: f64,
    y: f64,
    rot: f64,
    fp: &FootprintSemantic,
    bbox: &BoundingBox2D,
    margin: f64,
) -> (f64, f64) {
    clamp_origin_to_board_on_layer(x, y, rot, &fp.layer, fp, bbox, margin)
}

/// Snaps `val` to `grid` while clamping strictly inside `[lo, hi]` so grid rounding never pushes a part into the edge margin.
pub fn snap_inside(val: f64, lo: f64, hi: f64, grid: f64) -> f64 {
    let snapped = snap(val, grid);
    if lo <= hi {
        if snapped < lo {
            let g = grid.max(0.05);
            let s = (lo / g).ceil() * g;
            if s <= hi { s } else { lo }
        } else if snapped > hi {
            let g = grid.max(0.05);
            let s = (hi / g).floor() * g;
            if s >= lo { s } else { hi }
        } else {
            snapped
        }
    } else {
        (lo + hi) * 0.5
    }
}

pub fn snap(val: f64, grid: f64) -> f64 {
    let g = grid.max(0.05);
    (val / g).round() * g
}

pub fn round3(v: f64) -> f64 {
    (v * 1000.0).round() / 1000.0
}

/// True when a net is a ground / copper-pour return net (weight 0.0 in signal HPWL).
pub fn is_gnd_pour_net(name: &str) -> bool {
    let u = name.trim().to_uppercase();
    u.is_empty()
        || u == "GND"
        || u == "AGND"
        || u == "DGND"
        || u == "PGND"
        || u == "GNDA"
        || u == "GNDD"
        || u == "VSS"
        || u == "EARTH"
        || u == "SHIELD"
        || u == "NC"
        || u.ends_with("/GND")
        || u.ends_with("_GND")
        || u.starts_with("UNCONNECTED-")
}

/// True when a net is a global DC power distribution rail (low HPWL weight; decoupling uses pin-level proximity).
pub fn is_power_rail_net(name: &str) -> bool {
    if is_gnd_pour_net(name) { return false; }
    let u = name.trim().to_uppercase();
    u.starts_with("+3V")
        || u.starts_with("+5V")
        || u.starts_with("+12V")
        || u.starts_with("+24V")
        || u.starts_with("+1V")
        || u.starts_with("+2V")
        || u.starts_with("3V3")
        || u.starts_with("5V")
        || matches!(u.as_str(), "VCC" | "VDD" | "VBUS" | "VIN" | "VBAT" | "VSYS" | "VREF" | "AVDD" | "DVDD" | "V3V3" | "V5V")
        || u.ends_with("_VCC")
        || u.ends_with("_VDD")
        || u.ends_with("/VCC")
        || u.ends_with("/VDD")
        || u.ends_with("/3V3")
        || u.ends_with("/5V")
}

/// True when a 2-pin capacitor serves as a local IC/regulator supply decoupling or LDO bypass capacitor
/// (one pad on GND, the other on a DC power rail or internal VREF/V3/VREG supply pin).
pub fn is_decoupling_bypass_capacitor(fp: &FootprintSemantic, cluster: FunctionalCluster) -> bool {
    if fp.pads.len() != 2 {
        return false;
    }
    let r = fp.reference.trim().to_ascii_uppercase();
    if !r.starts_with('C') {
        return false;
    }
    let has_gnd = fp.pads.iter().any(|p| p.net_id > 0 && is_gnd_pour_net(&p.net_name));
    if !has_gnd {
        return false;
    }
    if cluster == FunctionalCluster::DecouplingBypass {
        return true;
    }
    fp.pads.iter().any(|p| {
        if p.net_id <= 1 || is_gnd_pour_net(&p.net_name) {
            return false;
        }
        let u = p.net_name.trim().to_ascii_uppercase();
        is_power_rail_net(&u)
            || u.ends_with("_V3")
            || u.ends_with("_VREF")
            || u.ends_with("_VREG")
            || u.contains("V3V3")
            || u.contains("AVCC")
            || u.contains("DVCC")
            || u.contains("LDO")
    })
}

/// True when a net carries high-di/dt switching current (switching node, inductor, bootstrap).
pub fn is_switching_noise_net(name: &str) -> bool {
    let u = name.trim().to_uppercase();
    u == "SW"
        || u == "LX"
        || u == "PH"
        || u == "PHASE"
        || u == "BOOT"
        || u == "BST"
        || u == "VIN_B"
        || u.ends_with("_SW")
        || u.ends_with("/SW")
        || u.ends_with("_LX")
        || u.ends_with("_BOOT")
        || u.contains("BUCK_SW")
        || u.contains("BOOST_SW")
        || u.contains("PWM_DRV")
}

/// True when a net carries sensitive analog, feedback, RF, crystal, or high-speed differential signals.
pub fn is_sensitive_analog_net(name: &str) -> bool {
    let u = name.trim().to_uppercase();
    u == "FB"
        || u == "SENSE"
        || u == "COMP"
        || u == "INV"
        || u == "VREF"
        || u == "AREF"
        || u.ends_with("_FB")
        || u.ends_with("/FB")
        || u.contains("SENSE")
        || u.contains("AIN")
        || u.contains("ADC")
        || u.contains("XTAL")
        || u.contains("OSC")
        || u.contains("RF_")
        || u.contains("ANT")
}

/// Composite Pillar-3 HPWL weight for any net name:
/// - GND / pour nets -> 0.0 (connected via pours + stitching vias; never distorts signal placement)
/// - High-di/dt switching & sensitive analog / RF / XTAL / USB diff-pair nets -> 2.4 - 3.0
/// - High-speed bus signals (I2C/SPI/UART/CAN/USB CC) -> 1.35
/// - Global power rails -> 0.28 (handled by pin-level decoupling pairs)
/// - Regular signals -> 1.0
pub fn net_hpwl_weight(name: &str) -> f64 {
    if is_gnd_pour_net(name) {
        return 0.0;
    }
    if is_switching_noise_net(name) {
        return 3.0;
    }
    if is_sensitive_analog_net(name) {
        return 2.6;
    }
    let u = name.trim().to_uppercase();
    if u.contains("USB_D") || u.ends_with("D+") || u.ends_with("D-") || u.ends_with("_DP") || u.ends_with("_DM") {
        return 2.5;
    }
    if is_power_rail_net(name) {
        return 0.28;
    }
    if u.contains("SDA") || u.contains("SCL") || u.contains("SPI") || u.contains("MOSI")
        || u.contains("MISO") || u.contains("SCK") || u.contains("SCLK")
        || u.contains("UART") || u.contains("TX") || u.contains("RX") || u.contains("CAN")
    {
        return 1.35;
    }
    1.0
}

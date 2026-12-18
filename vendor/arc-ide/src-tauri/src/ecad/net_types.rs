//! Shared data structures and electrical classifiers for the Unified Nets Engine.

use super::sch_ast::PlacedComponentInfo;
use crate::pcb::validator_connectivity::ConnectivityValidationReport;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NetPinEndpoint {
    pub reference: String,
    pub value: String,
    pub lib_id: String,
    pub pin_number: String,
    pub pin_name: String,
    pub electrical_type: String,
    pub x: f64,
    pub y: f64,
    pub sheet: String,
    pub no_connect: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NetPoint {
    pub x: f64,
    pub y: f64,
    pub sheet: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NetWireSeg {
    pub x1: f64,
    pub y1: f64,
    pub x2: f64,
    pub y2: f64,
    pub sheet: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NetLabelInfo {
    pub kind: String,
    pub text: String,
    pub x: f64,
    pub y: f64,
    pub sheet: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NetRecord {
    pub id: usize,
    pub name: String,
    pub kind: String, // "ground" | "power" | "signal" | "unconnected"
    pub pins: Vec<NetPinEndpoint>,
    pub junctions: Vec<NetPoint>,
    pub wires: Vec<NetWireSeg>,
    pub labels: Vec<NetLabelInfo>,
    pub has_pwr_flag: bool,
}

#[derive(Debug, Clone)]
pub struct SchematicNetGraph {
    pub root_file: String,
    pub sheet_files: Vec<String>,
    pub components: Vec<(String, PlacedComponentInfo)>,
    pub nets: Vec<NetRecord>,
    pub pin_to_net: HashMap<(String, String), usize>,
    pub comp_pins: HashMap<String, Vec<NetPinEndpoint>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PcbPadEndpoint {
    pub reference: String,
    pub value: String,
    pub pad_number: String,
    pub x: f64,
    pub y: f64,
    pub layer: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PcbNetRecord {
    pub net_id: u32,
    pub name: String,
    pub kind: String,
    pub pads: Vec<PcbPadEndpoint>,
    pub track_count: usize,
    pub via_count: usize,
    pub has_copper_zone: bool,
    pub routed_complete: bool,
}

#[derive(Debug, Clone)]
pub struct PcbNetGraph {
    pub file: String,
    pub nets: Vec<PcbNetRecord>,
    pub pad_to_net: HashMap<(String, String), String>,
    pub footprints: HashSet<String>,
    pub connectivity: ConnectivityValidationReport,
}

pub fn quant_key(x: f64, y: f64) -> (i64, i64) {
    // The 1.27 mm KiCad grid landed on rounding boundaries when keyed in
    // 0.02 mm steps. A translated pin and its label could get different keys
    // from floating-point noise even though they occupy the same grid point.
    ((x * 100.0).round() as i64, (y * 100.0).round() as i64)
}

#[cfg(test)]
mod coordinate_tests {
    use super::quant_key;

    #[test]
    fn grid_points_match_after_translation_and_pin_rotation() {
        let rounded = 203.23_f64;
        let pin = f64::from_bits(rounded.to_bits() - 1);
        let label = f64::from_bits(rounded.to_bits() + 1);
        assert_eq!(quant_key(pin, label), quant_key(rounded, rounded));
    }
}

pub fn classify_net_kind(name: &str, pin_count: usize, has_power_sym: bool) -> String {
    let u = name.trim().trim_start_matches('/').to_uppercase();
    if u == "GND"
        || u == "AGND"
        || u == "DGND"
        || u == "PGND"
        || u == "GNDA"
        || u == "GNDD"
        || u == "VSS"
        || u == "EARTH"
        || u.ends_with("_GND")
        || u.starts_with("GND_")
    {
        return "ground".into();
    }
    if has_power_sym
        || u.starts_with('+')
        || u.starts_with('-')
        || u == "VCC"
        || u == "VDD"
        || u == "VBUS"
        || u == "VIN"
        || u == "VBAT"
        || u == "VSYS"
        || u == "AVDD"
        || u == "DVDD"
        || u == "VREF"
        || u == "3V3"
        || u == "5V"
        || u == "12V"
        || u.starts_with("VCC_")
        || u.starts_with("VDD_")
    {
        return "power".into();
    }
    if pin_count == 0 {
        return "unconnected".into();
    }
    "signal".into()
}

pub fn is_power_symbol_comp(c: &PlacedComponentInfo) -> bool {
    c.lib_id.to_lowercase().contains("power:") || c.reference.starts_with('#')
}

pub fn is_pass_through_passive(lib_id: &str, reference: &str, pin_count: usize) -> bool {
    if pin_count != 2 {
        return false;
    }
    let r = reference.trim().to_uppercase();
    let lib = lib_id.trim().to_uppercase();
    if r.starts_with('#') || lib.starts_with("POWER:") || r.starts_with('J') || r.starts_with("TP") {
        return false;
    }
    r.starts_with('R')
        || r.starts_with('L')
        || r.starts_with("FB")
        || r.starts_with('F')
        || r.starts_with('D')
        || r.starts_with('C')
        || r.starts_with("JP")
        || lib.contains(":R")
        || lib.contains(":L")
        || lib.contains(":C")
        || lib.contains("FERRITE")
        || lib.contains("FUSE")
        || lib.contains("DIODE")
}

pub fn is_power_or_ground_kind(kind: &str) -> bool {
    kind == "power" || kind == "ground"
}

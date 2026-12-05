//! Strict `arc-kicad-v2` intermediate JSON schema for bidirectional KiCad 9 schematics (`kicad.json`).
//!
//! Designed for maximum LLM token efficiency while preserving 1:1 KiCad frontend UUIDs,
//! official KiCad library symbol IDs, footprints, pin-to-net mappings, and multi-sheet hierarchies.

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

pub const KICAD_JSON_SCHEMA_ID: &str = "arc-kicad-v2";
pub const KICAD_JSON_FILENAME: &str = "kicad.json";

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct KicadJsonDoc {
    #[serde(rename = "$schema", default = "default_schema")]
    pub schema: String,
    pub project: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub paper: Option<String>,
    /// Root `.kicad_sch` filename (defaults to `<project>.kicad_sch` if omitted).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sch_file: Option<String>,
    /// Single-sheet functional blocks (or root sheet blocks in multi-sheet projects).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub blocks: Vec<KicadJsonBlock>,
    /// Multi-sheet hierarchical child sheets.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub sheets: Vec<KicadJsonSheet>,
    /// Explicit inter-sheet port wiring (`sheet_id.port_name` -> `sheet_id.port_name`).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub inter_sheet_connections: Vec<InterSheetConnection>,
    /// Optional AI self-verification proofs (expected nets, isolated pairs, divider math, decoupling, paths).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub proof_tests: Option<KicadJsonProofTests>,
}

fn default_schema() -> String {
    KICAD_JSON_SCHEMA_ID.to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct KicadJsonSheet {
    pub sheet_id: String,
    pub filename: String,
    #[serde(default)]
    pub title: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub paper: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub row: Option<u8>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub ports: Vec<KicadJsonPort>,
    #[serde(default)]
    pub blocks: Vec<KicadJsonBlock>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct KicadJsonPort {
    pub name: String,
    #[serde(rename = "type", alias = "direction", default = "default_port_type")]
    pub port_type: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub side: Option<String>,
}

fn default_port_type() -> String {
    "bidirectional".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct KicadJsonBlock {
    #[serde(alias = "block_id")]
    pub id: String,
    #[serde(default)]
    pub title: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub row: Option<u8>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub weight: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bounds: Option<[f64; 4]>,
    #[serde(default, alias = "power_flag_nets", skip_serializing_if = "Vec::is_empty")]
    pub power_flags: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub hierarchical_nets: Vec<String>,
    #[serde(default)]
    pub components: Vec<KicadJsonComponent>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub notes: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct KicadJsonComponent {
    /// Unique schematic reference designator (e.g. `U1`, `R12`, `C4`).
    #[serde(rename = "ref")]
    pub reference: String,
    /// Persistent KiCad frontend component UUID linking JSON 1:1 with `(symbol (uuid "..."))`.
    #[serde(default, alias = "uuid", skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    /// Official KiCad symbol identifier (`Library:Symbol`, e.g. `Regulator_Linear:AP2112K-3.3`).
    #[serde(alias = "lib_id")]
    pub lib: String,
    /// Displayed component value (defaults to symbol name when omitted).
    #[serde(default, alias = "value", skip_serializing_if = "Option::is_none")]
    pub val: Option<String>,
    /// Official KiCad footprint (`Lib:Footprint`, e.g. `Package_TO_SOT_SMD:SOT-23-5`).
    #[serde(default, alias = "footprint", skip_serializing_if = "Option::is_none")]
    pub fp: Option<String>,
    /// Semantic placement hint (`main_ic`, `input`, `shunt`, `pullup`, `pulldown`, `series`, `output`, `testpoint`, `led_indicator`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub role: Option<String>,
    /// Symbol rotation in degrees (`0`, `90`, `180`, `270`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub angle: Option<f64>,
    /// Optional mirror axis (`"x"` or `"y"`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mirror: Option<String>,
    /// Manual position override `[x, y]` in mm (snapped to 1.27 mm grid).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub at_mm: Option<[f64; 2]>,
    /// Optional 0-based KiCad alignment grid column (17.78 mm = 7 x 2.54 mm pitch).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub grid_col: Option<u32>,
    /// Optional 0-based KiCad alignment grid row (15.24 mm = 6 x 2.54 mm pitch).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub grid_row: Option<u32>,
    /// Relative horizontal shift in 50-mil grid increments (1 grid = 1.27 mm).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dx_grid: Option<i32>,
    /// Relative vertical shift in 50-mil grid increments (1 grid = 1.27 mm).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dy_grid: Option<i32>,
    /// Relative horizontal shift in mm.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dx_mm: Option<f64>,
    /// Relative vertical shift in mm.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dy_mm: Option<f64>,
    /// Multi-unit symbol unit index (`>= 1`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unit: Option<u32>,
    /// Do Not Populate flag.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dnp: Option<bool>,
    /// Pin-number -> Net-name connectivity map (`"NC"` for explicit No-Connect).
    #[serde(default)]
    pub pins: BTreeMap<String, String>,
    /// Optional extra KiCad properties (e.g. `Datasheet`, `Description`, `MPN`, `LCSC`).
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub fields: BTreeMap<String, String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProofExpectedNet {
    pub pin: String,
    pub net: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub block: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProofVoltageDivider {
    pub r_top: String,
    pub r_bottom: String,
    pub v_in: f64,
    pub expected_v_out: f64,
    #[serde(default = "default_tol_pct")]
    pub tolerance_pct: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub out_net: Option<String>,
}

fn default_tol_pct() -> f64 {
    5.0
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProofDecouplingRule {
    pub ic_ref: String,
    pub rail_net: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ground_net: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub min_caps: Option<usize>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub min_total_uf: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProofConnectivityPath {
    pub from: String,
    pub to: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub via_nets: Vec<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct KicadJsonProofTests {
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub expected_nets: Vec<ProofExpectedNet>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub isolated_net_pairs: Vec<[String; 2]>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub voltage_dividers: Vec<ProofVoltageDivider>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub required_decoupling: Vec<ProofDecouplingRule>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub connectivity_paths: Vec<ProofConnectivityPath>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct InterSheetConnection {
    pub from: String,
    pub to: String,
}

impl KicadJsonDoc {
    pub fn starter(project_name: &str, sch_filename: Option<&str>) -> Self {
        let clean_name = project_name.trim();
        let proj = if clean_name.is_empty() {
            "UntitledProject".to_string()
        } else {
            clean_name.to_string()
        };
        let sch = sch_filename
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| format!("{}.kicad_sch", proj));
        Self {
            schema: KICAD_JSON_SCHEMA_ID.to_string(),
            project: proj.clone(),
            title: Some(proj),
            paper: Some("A3".to_string()),
            sch_file: Some(sch),
            blocks: Vec::new(),
            sheets: Vec::new(),
            inter_sheet_connections: Vec::new(),
            proof_tests: None,
        }
    }

    pub fn effective_sch_filename(&self) -> String {
        if let Some(ref f) = self.sch_file {
            let t = f.trim();
            if !t.is_empty() {
                return if t.ends_with(".kicad_sch") {
                    t.to_string()
                } else {
                    format!("{}.kicad_sch", t)
                };
            }
        }
        let stem = self.project.trim();
        let safe = if stem.is_empty() { "schematic" } else { stem };
        format!("{}.kicad_sch", safe)
    }

    pub fn total_component_count(&self) -> usize {
        let root_n: usize = self.blocks.iter().map(|b| b.components.len()).sum();
        let sheet_n: usize = self
            .sheets
            .iter()
            .flat_map(|s| s.blocks.iter())
            .map(|b| b.components.len())
            .sum();
        root_n + sheet_n
    }
}

/// Checks whether a path points to a managed `kicad.json` (or `*.kicad.json`) file.
pub fn is_kicad_json_file(path: &Path) -> bool {
    let Some(name) = path.file_name().and_then(|s| s.to_str()) else {
        return false;
    };
    let lower = name.to_ascii_lowercase();
    lower == KICAD_JSON_FILENAME || lower.ends_with(".kicad.json")
}

/// Resolves the canonical `kicad.json` path next to a `.kicad_sch`/`.kicad_pro` file or inside a circuit directory.
pub fn resolve_kicad_json_path(project_or_sch: &Path) -> PathBuf {
    if is_kicad_json_file(project_or_sch) {
        return project_or_sch.to_path_buf();
    }
    if project_or_sch.is_dir() {
        let circuit_sub = project_or_sch.join("others").join("circuit");
        if circuit_sub.is_dir() {
            return circuit_sub.join(KICAD_JSON_FILENAME);
        }
        return project_or_sch.join(KICAD_JSON_FILENAME);
    }
    if let Some(parent) = project_or_sch.parent() {
        return parent.join(KICAD_JSON_FILENAME);
    }
    PathBuf::from(KICAD_JSON_FILENAME)
}

/// Resolves the root `.kicad_sch` target path for a given `kicad.json` file and parsed doc.
pub fn resolve_root_sch_for_json(json_path: &Path, doc: &KicadJsonDoc) -> PathBuf {
    let dir = json_path.parent().unwrap_or_else(|| Path::new("."));
    dir.join(doc.effective_sch_filename())
}

pub fn sha256_hex(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    hex::encode(hasher.finalize())
}

pub fn valid_roles() -> &'static [&'static str] {
    &[
        "main_ic",
        "ic",
        "mcu",
        "sensor",
        "input",
        "power_input",
        "input_series",
        "shunt",
        "decoupling",
        "bypass",
        "filter",
        "vcap",
        "crystal_load",
        "pullup",
        "pull_up",
        "pulldown",
        "pull_down",
        "cc_sink",
        "series",
        "output",
        "testpoint",
        "test_point",
        "led_indicator",
        "power",
        "ldo",
        "regulator",
        "connector",
        "protection",
        "crystal",
        "hse_crystal",
        "driver",
        "switch",
        "button",
        "passive",
        "resistor",
        "capacitor",
        "inductor",
        "diode",
        "led",
        "mosfet",
        "transistor",
        "bjt",
        "fet",
        "fuse",
        "ferrite",
        "ferrite_bead",
        "oscillator",
        "relay",
        "header",
        "esd",
        "tvs",
        "transceiver",
        "amplifier",
        "opamp",
        "comparator",
        "converter",
        "buck",
        "boost",
        "pmic",
        "gate_driver",
        "snubber",
        "pullup_i2c",
        "rc_filter",
        "mounting",
        "fiducial",
    ]
}

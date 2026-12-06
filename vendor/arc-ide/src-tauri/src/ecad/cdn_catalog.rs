//! Tiny Local Catalog Index (`index/catalog_index.json`) & keyword-to-library inference
//! for sub-5 ms symbol/footprint discovery backed by GitHub/jsDelivr Fast-CDN.

use super::cdn_libs::{atomic_write_bytes, cdn_index_path};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::fs;
use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

pub const COMMON_SYMBOL_LIBS: &[&str] = &[
    "Device",
    "power",
    "Connector",
    "Connector_Generic",
    "Regulator_Linear",
    "Regulator_Switching",
    "Switch",
    "Diode",
    "Transistor_FET",
    "MCU_Espressif",
    "Interface_USB",
];

pub const COMMON_FOOTPRINTS: &[&str] = &[
    "Resistor_SMD:R_0402_1005Metric",
    "Resistor_SMD:R_0603_1608Metric",
    "Resistor_SMD:R_0805_2012Metric",
    "Capacitor_SMD:C_0402_1005Metric",
    "Capacitor_SMD:C_0603_1608Metric",
    "Capacitor_SMD:C_0805_2012Metric",
    "LED_SMD:LED_0603_1608Metric",
    "Package_SO:SOIC-8_3.9x4.9mm_P1.27mm",
    "Package_TO_SOT_SMD:SOT-23-5",
    "Package_TO_SOT_SMD:SOT-23",
    "Package_TO_SOT_SMD:SOT-223-3_TabPin2",
    "Connector_PinHeader_2.54mm:PinHeader_1x04_P2.54mm_Vertical",
    "Connector_PinHeader_2.54mm:PinHeader_1x02_P2.54mm_Vertical",
    "Connector_PinHeader_2.54mm:PinHeader_1x03_P2.54mm_Vertical",
    "Buzzer_Beeper:Buzzer_12x9.5RM7.6",
    "Optocoupler:PC817",
    "Package_DIP:DIP-4_W7.62mm",
    "Relay_THT:Relay_SPDT_SANYOU_SRD_Series_Form_C",
];

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CatalogSymbolEntry {
    pub lib_id: String,
    pub library: String,
    pub name: String,
    pub description: String,
    pub keywords: String,
    pub pin_count: usize,
    pub default_fp: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CatalogFootprintEntry {
    pub footprint_id: String,
    pub library: String,
    pub name: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct LocalCatalogIndex {
    pub version: u32,
    pub updated_at_secs: u64,
    pub sym_libs: Vec<String>,
    pub fp_libs: Vec<String>,
    pub symbols: Vec<CatalogSymbolEntry>,
    pub footprints: Vec<CatalogFootprintEntry>,
}

fn now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

pub(crate) fn seed_default_catalog_if_missing(idx_path: &Path) {
    if idx_path.is_file() {
        return;
    }
    let idx = LocalCatalogIndex {
        version: 1,
        updated_at_secs: now_secs(),
        sym_libs: COMMON_SYMBOL_LIBS.iter().map(|s| s.to_string()).collect(),
        fp_libs: vec![
            "Resistor_SMD".into(),
            "Capacitor_SMD".into(),
            "LED_SMD".into(),
            "Diode_SMD".into(),
            "Package_SO".into(),
            "Package_QFP".into(),
            "Package_DFN_QFN".into(),
            "Package_TO_SOT_SMD".into(),
            "Connector_USB".into(),
            "Connector_PinHeader_2.54mm".into(),
            "RF_Module".into(),
        ],
        symbols: Vec::new(),
        footprints: COMMON_FOOTPRINTS
            .iter()
            .filter_map(|id| id.split_once(':'))
            .map(|(lib, name)| CatalogFootprintEntry {
                footprint_id: format!("{}:{}", lib, name),
                library: lib.to_string(),
                name: name.to_string(),
            })
            .collect(),
    };
    let _ = save_catalog_index(&idx);
}

pub fn load_catalog_index() -> LocalCatalogIndex {
    let p = cdn_index_path();
    fs::read_to_string(&p)
        .ok()
        .and_then(|raw| serde_json::from_str::<LocalCatalogIndex>(&raw).ok())
        .unwrap_or_default()
}

pub fn save_catalog_index(idx: &LocalCatalogIndex) -> Result<(), String> {
    let p = cdn_index_path();
    if let Some(parent) = p.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let json = serde_json::to_string(idx).map_err(|e| e.to_string())?;
    atomic_write_bytes(&p, json.as_bytes())
}

/// Maps free-text engineering queries to the most likely official KiCad `.kicad_sym` libraries
/// for parallel CDN hydration on local misses.
pub fn infer_candidate_symbol_libs(query: &str, category: Option<&str>) -> Vec<String> {
    let mut libs = Vec::new();
    if let Some(cat) = category {
        let c = cat.trim().trim_end_matches(".kicad_sym");
        if !c.is_empty() {
            libs.push(c.to_string());
        }
    }
    let q = query.trim().to_ascii_lowercase();
    if let Some((lib_part, _)) = query.split_once(':') {
        let l = lib_part.trim();
        if !l.is_empty() {
            libs.push(l.to_string());
        }
    }
    let kw_map: &[(&[&str], &[&str])] = &[
        (&["esp32", "esp-wroom", "esp-c3", "esp-s3"], &["MCU_Espressif", "RF_Module"]),
        (&["stm32f1", "stm32f4", "stm32g0", "stm32"], &["MCU_ST_STM32F1", "MCU_ST_STM32F4", "MCU_ST_STM32G0"]),
        (&["atmega", "attiny", "avr", "arduino"], &["MCU_Microchip_ATmega", "MCU_Microchip_ATtiny"]),
        (&["rp2040", "pico"], &["MCU_RaspberryPi"]),
        (&["usb", "ch340", "cp210", "ft232", "uart"], &["Interface_USB", "Interface_UART", "Connector"]),
        (&["ams1117", "ap2112", "ldo", "7805", "3.3v", "reg"], &["Regulator_Linear", "Regulator_Switching"]),
        (&["buck", "boost", "lm2596", "tps", "mp1584"], &["Regulator_Switching"]),
        (&["gnd", "vcc", "3v3", "+5v", "vbus", "pwr"], &["power"]),
        (&["conn", "header", "jst", "usb_c", "jack", "terminal"], &["Connector", "Connector_Generic"]),
        (&["res", "cap", "inductor", "led", "diode", "xtal", "crystal", "mosfet", "fuse"], &["Device", "Diode", "Transistor_FET"]),
        (&["sensor", "bme", "bmp", "imu", "mpu", "temp", "sht"], &["Sensor", "Sensor_Temperature", "Sensor_Motion", "Sensor_Pressure"]),
        (&["opamp", "lm358", "tl072", "ina"], &["Amplifier_Operational", "Amplifier_Current"]),
        (&["can", "tja", "mcp2551", "rs485", "max485"], &["Interface_CAN_LIN", "Interface_UART"]),
        (&["oled", "ssd1306", "display", "lcd"], &["Display_Graphic", "Display_Character", "Connector_Generic"]),
        (&["ws2812", "sk6812", "neopixel", "rgb"], &["LED", "Device"]),
        (&["usblc6", "tvs", "esd", "prtr5v", "ptc", "polyfuse"], &["Power_Protection", "Device", "Diode"]),
        (&["buzzer", "beeper", "piezo", "speaker"], &["Device"]),
        (&["optocoupler", "isolator", "pc817", "tlp", "6n137", "adum"], &["Isolator"]),
        (&["relay", "srd", "omron", "g5v", "contactor"], &["Relay"]),
        (&["motor", "bldc", "drv", "fan", "pwm", "l298", "tmc", "a4988"], &["Driver_Motor", "Driver_FET", "Transistor_FET"]),
        (&["uln2003", "uln2803", "darlington"], &["Transistor_Array"]),
        (&["switch", "button", "tact", "slide"], &["Switch"]),
        (&["555", "ne555", "timer"], &["Timer"]),
    ];
    for (needles, targets) in kw_map {
        if needles.iter().any(|n| q.contains(n)) {
            for t in *targets {
                libs.push((*t).to_string());
            }
        }
    }
    for base in ["Device", "power", "Connector_Generic"] {
        libs.push(base.to_string());
    }
    let mut deduped = Vec::new();
    let mut seen = HashSet::new();
    for l in libs {
        if seen.insert(l.to_ascii_lowercase()) {
            deduped.push(l);
        }
    }
    deduped
}

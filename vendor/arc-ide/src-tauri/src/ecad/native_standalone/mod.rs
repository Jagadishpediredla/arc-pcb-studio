//! Pure-Rust Standalone ECAD Engine (Zero `kicad-cli` / Zero External Binary Dependency).
//!
//! Powers Schematic Netlist, ERC, DRC, Schematic SVG, PCB 2D SVG, PCB 3D GLB (glTF 2.0),
//! and RS-274X Gerber / Excellon / CPL / BOM Fabrication Export completely in-process
//! for both `arc-ide` and standalone `arc-pcb-studio`.

pub mod drc;
pub mod fab_export;
pub mod glb_render;
pub mod netlist_erc;
pub mod svg_render;

pub const NATIVE_ENGINE_VERSION: &str = "arc-native-standalone-v3";

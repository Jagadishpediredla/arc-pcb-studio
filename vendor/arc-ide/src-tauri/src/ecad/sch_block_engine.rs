//! Semantic declarative functional block and atomic multi-block plan API.
//! Delegates grid-aligned placement to `sch_block_placer` and symbol AST insertion
//! to `sch_block_symbols`.

pub(super) use super::sch_block_symbols::ensure_and_insert_symbol;
use super::sch_block_placer::build_block_candidate;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use std::path::Path;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DeclarativeComponentSpec {
    #[serde(rename = "ref")]
    pub reference: String,
    #[serde(default)]
    pub uuid: Option<String>,
    pub lib_id: String,
    pub value: String,
    #[serde(default)]
    pub footprint: Option<String>,
    #[serde(default)]
    pub role: Option<String>,
    #[serde(default)]
    pub angle: Option<f64>,
    #[serde(default)]
    pub mirror: Option<String>,
    #[serde(default)]
    pub at_mm: Option<[f64; 2]>,
    #[serde(default)]
    pub grid_col: Option<u32>,
    #[serde(default)]
    pub grid_row: Option<u32>,
    #[serde(default)]
    pub unit: Option<u32>,
    #[serde(default)]
    pub dnp: Option<bool>,
    #[serde(default)]
    pub pins: BTreeMap<String, String>,
    #[serde(default)]
    pub fields: BTreeMap<String, String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BlockBuildSpec {
    #[serde(default)]
    pub block_id: Option<String>,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub row: Option<u8>,
    #[serde(default)]
    pub weight: Option<f64>,
    #[serde(default)]
    pub bounds: Option<[f64; 4]>,
    pub components: Vec<DeclarativeComponentSpec>,
    #[serde(default)]
    pub unconnected_policy: Option<String>,
    /// Power rails requiring an explicit power:PWR_FLAG (e.g. ["+5V", "GND"]) so KiCad 9 ERC passes.
    #[serde(default)]
    pub power_flag_nets: Vec<String>,
    /// Net names emitted as KiCad hierarchical_label (for multi-sheet sub-sheets).
    #[serde(default)]
    pub hierarchical_nets: Vec<String>,
    #[serde(default)]
    pub notes: Vec<String>,
    /// When true (incremental update/removal), preserves existing block bounds and component
    /// positions without re-centering or shrinking untouched layout.
    #[serde(default)]
    pub preserve_layout: bool,
}

#[derive(Debug, Clone, Deserialize)]
pub struct SchematicConnectionCheck {
    pub from: String,
    pub to: String,
    #[serde(default)]
    pub different_nets: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HierarchicalSheetBuildSpec {
    pub name: String,
    #[serde(default)]
    pub filename: String,
    #[serde(default)]
    pub row: Option<u8>,
    #[serde(default)]
    pub paper: Option<String>,
    #[serde(default)]
    pub ports: Vec<super::sch_hierarchy::HierarchicalPortSpec>,
    #[serde(default)]
    pub blocks: Vec<BlockBuildSpec>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct SchematicCompileOptions {
    #[serde(default)]
    pub paper: Option<String>,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub blocks: Vec<BlockBuildSpec>,
    #[serde(default)]
    pub sheets: Vec<HierarchicalSheetBuildSpec>,
    #[serde(default = "default_compact_frames")]
    pub compact_frames: bool,
    #[serde(default)]
    pub checks: Vec<SchematicConnectionCheck>,
}

fn default_compact_frames() -> bool {
    false
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BlockBuildResult {
    pub ok: bool,
    pub file: String,
    pub block_title: String,
    pub bounds_mm: [f64; 4],
    pub placed_refs: Vec<String>,
    pub wired_nets: Vec<String>,
    pub no_connect_count: usize,
    pub labels_adjusted: usize,
    pub label_collision_refs: Vec<String>,
    pub warnings: Vec<String>,
}

/// Deterministically places and wires an entire functional block on the 2.54 mm KiCad
/// alignment grid with polarity-verified orientation, shared rail buses, differential
/// staggered labels, and post-layout Ref/Value collision optimization.
pub fn build_functional_block(
    sch_path: &Path,
    sym_dir: &Path,
    spec: &BlockBuildSpec,
) -> Result<BlockBuildResult, String> {
    build_block_with_fallback(sch_path, sym_dir, spec, None)
}

pub(super) fn build_block_with_fallback(
    sch_path: &Path,
    sym_dir: &Path,
    spec: &BlockBuildSpec,
    cross_block_nets: Option<&BTreeSet<String>>,
) -> Result<BlockBuildResult, String> {
    let failure = match build_block_candidate(sch_path, sym_dir, spec, cross_block_nets, 0.0) {
        Err(error) if error.starts_with("No clear wire and label lane")
            || error.starts_with("Collinear overlapping wires detected inside block")
            || error.starts_with("Passive bank needs more vertical routing space")
            || (cross_block_nets.is_some()
                && error.starts_with("Block '")
                && error.contains(" connects ")
                && error.contains(" instead of ")) => error,
        result => return result,
    };
    // Try physical connections at each nearby placement before simplifying the block to labels.
    let offsets: &[f64] = if spec.preserve_layout { &[0.0] } else {
        &[0.0, -5.08, 5.08, 10.16, -10.16, 15.24]
    };
    for nets in [cross_block_nets, None] {
        for &offset in offsets {
            if nets.is_some() == cross_block_nets.is_some() && offset == 0.0 { continue; }
            if let Ok(mut result) = build_block_candidate(sch_path, sym_dir, spec, nets, offset) {
                if offset != 0.0 {
                    result.warnings.push("Repositioned automatic component lanes to keep pin exits clear.".into());
                }
                if nets.is_none() && cross_block_nets.is_some() {
                    result.warnings.push("Used labeled connections to preserve pin access and named nets.".into());
                }
                return Ok(result);
            }
        }
        if cross_block_nets.is_none() { break; }
    }
    let mut alternate = spec.clone();
    let mut rotated = Vec::new();
    for part in &mut alternate.components {
        let input = part
            .role
            .as_deref()
            .is_some_and(|role| role.eq_ignore_ascii_case("input"))
            || part.lib_id.starts_with("Connector");
        if input && part.angle.is_none() {
            part.angle = Some(0.0);
            rotated.push(part.reference.clone());
        }
    }
    if rotated.is_empty() {
        return Err(failure);
    }
    let mut result = build_block_candidate(sch_path, sym_dir, &alternate, None, 0.0)
        .map_err(|error| format!("{} Alternate connector orientation: {}", failure, error))?;
    result
        .warnings
        .push(format!("Adjusted {} orientation to clear routing lane.", rotated.join(", ")));
    Ok(result)
}

pub fn compile_schematic_plan(
    path: &Path,
    symbols: &Path,
    opts: &SchematicCompileOptions,
) -> Result<Vec<BlockBuildResult>, String> {
    super::sch_plan_compiler::compile_schematic_plan_impl(path, symbols, opts)
}

pub fn build_schematic_plan(
    path: &Path,
    symbols: &Path,
    blocks: &[BlockBuildSpec],
    compact_frames: bool,
    checks: &[SchematicConnectionCheck],
) -> Result<Vec<BlockBuildResult>, String> {
    compile_schematic_plan(
        path,
        symbols,
        &SchematicCompileOptions {
            paper: None,
            title: None,
            blocks: blocks.to_vec(),
            sheets: Vec::new(),
            compact_frames,
            checks: checks.to_vec(),
        },
    )
}

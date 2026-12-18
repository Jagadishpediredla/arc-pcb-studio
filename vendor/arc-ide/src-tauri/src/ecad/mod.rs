//! Native KiCad ECAD subsystem for ARC IDE.
//!
//! Coordinates installation/dependency verification, `kicad-cli` execution,
//! SHA-256 render caching, XML netlist parsing, official ERC/DRC reports,
//! debounced project watching, and companion `arc-kicad-mcp` bridging.

pub mod cache;
pub mod cli;
pub mod commands;
pub mod custom_validation;
pub mod export_gate;
pub mod fab_package;
pub mod fab_package_csv;
pub mod fastroute_bridge;
mod incremental_astar;
pub mod incremental_router;
pub mod live_build_events;
pub mod sch_fields;
mod sch_layout;
pub mod companion_families;
pub mod companion_research;
pub mod engineering;
pub mod install;
pub mod jobs;
pub mod kicad_json;
pub mod mcp_bridge;
pub mod mcp_catalog;
pub mod mcp_pcb;
pub mod pcb_json;
pub mod mcp_pcb_production;
pub mod mcp_pcb_script;
pub mod mcp_pcb_sexpr_ops;
pub mod native_router;
pub mod net_types;
pub mod net_graph;
pub mod net_query;
pub mod net_trace;
pub mod net_parity;
pub mod net_ops;
#[cfg(test)]
mod net_tests;
pub mod pcb_auto_pipeline;
pub mod pipeline_profiler;
pub mod pure_rust_sync;
mod pure_rust_sync_fp;
mod pure_rust_sync_netlist;
pub mod pcb_geometry;
mod power_thermal_grids;
mod power_thermal_infer;
mod power_thermal_crosstalk;
mod power_thermal_signals;
pub mod power_thermal_types;
pub mod power_thermal;
pub mod project;
pub mod render;
pub mod render_export;
pub mod render_glb_binary;
pub mod render_glb_earcut;
pub mod render_glb_models;
pub mod render_pcb_glb;
pub mod render_pcb_glb_traces;
pub mod render_wrl_parser;
pub mod sch_ast;
mod sch_block_affinity;
mod sch_block_batches;
mod sch_block_bundles;
mod sch_block_classify;
mod sch_block_contain;
pub mod sch_block_engine;
mod sch_block_geometry;
mod sch_block_grid;
mod sch_block_orient;
mod sch_block_placer;
mod sch_block_symbols;
mod sch_block_topology;
mod sch_block_wiring;
mod sch_power_router;
mod sch_label_fields;
pub mod sch_label_optimizer;
mod sch_label_router;
pub mod sch_hierarchy;
pub mod sch_interactive_ops;
mod sch_interactive_symbol;
mod sch_interactive_wires;
mod sch_plan_compiler;
mod sch_sheet_pack;
pub mod sch_sheet_planner;
pub mod sch_electrical_audit;
mod sch_sexpr_edit;
pub mod sch_router;
pub mod sym_lib;
mod sym_lib_cache;
pub mod cdn_catalog;
pub mod cdn_libs;
pub mod backannotate;
pub mod dsn_patch;
pub mod sch_label_legibility;
mod sch_net_label_repair;
pub mod native_standalone;
pub mod validation;
pub mod vcs;
pub mod via_audit;
pub mod watcher;

use dashmap::DashMap;
use notify::RecommendedWatcher;
use serde::{Deserialize, Serialize};
use std::sync::Arc;
use tokio::sync::{Mutex, Semaphore};

/// Shared runtime state managed by Tauri for non-blocking ECAD operations.
pub struct EcadState {
    /// Limits concurrent `kicad-cli` spawns to prevent CPU/I-O exhaustion.
    pub cli_semaphore: Arc<Semaphore>,
    /// Tracks active and recently completed render/validation jobs by ID.
    pub jobs: Arc<DashMap<String, jobs::EcadJobStatus>>,
    /// Cached KiCad installation metadata from the most recent probe.
    pub cached_install: Arc<Mutex<Option<install::KiCadInstallation>>>,
    /// Active filesystem watcher for the currently open KiCad project directory.
    pub watcher: Arc<Mutex<Option<ActiveProjectWatcher>>>,
    /// SHA-256 hash registry preventing bidirectional `kicad.json` <-> `.kicad_sch` sync loops.
    pub kicad_json_sync: Arc<kicad_json::SyncHashRegistry>,
}

pub struct ActiveProjectWatcher {
    pub project_root: String,
    pub _watcher: RecommendedWatcher,
    pub stop_tx: tokio::sync::watch::Sender<bool>,
}

impl EcadState {
    pub fn new() -> Self {
        Self {
            cli_semaphore: Arc::new(Semaphore::new(2)),
            jobs: Arc::new(DashMap::new()),
            cached_install: Arc::new(Mutex::new(None)),
            watcher: Arc::new(Mutex::new(None)),
            kicad_json_sync: Arc::new(kicad_json::SyncHashRegistry::new()),
        }
    }
}

impl Default for EcadState {
    fn default() -> Self {
        Self::new()
    }
}

/// Signals and drops any active KiCad project filesystem watcher so OS directory
/// handles are released deterministically on project switch or app shutdown.
pub async fn stop_active_watcher(watcher_slot: &Arc<Mutex<Option<ActiveProjectWatcher>>>) {
    let active = {
        let mut guard = watcher_slot.lock().await;
        guard.take()
    };
    if let Some(w) = active {
        let _ = w.stop_tx.send(true);
        drop(w);
    }
}

/// Persisted user override settings in `~/.arc/ecad_config.json`.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct EcadUserConfig {
    pub custom_kicad_cli_path: Option<String>,
    pub slim_no_3d_models: Option<bool>,
}

//! End-to-End Automatic PCB Generation, Sizing, Placement, Silkscreen & Routing Pipeline.
//! Ensures every board created or auto-laid-out from a schematic starts with:
//! - Validated schematic netlist & footprints
//! - Breathable optimal board size (and automatic 1.25x expansion retry if needed)
//! - Corner/edge-locked connectors & switches + zero-overlap OBB SAT legalization
//! - Collision-free silkscreen RefDes labels + automatic multi-net routing & GND pour.

use serde::Serialize;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::time::Instant;
use tauri::{AppHandle, Emitter};

pub const AUTO_PIPELINE_TOTAL_STAGES: u32 = 8;

#[derive(Debug, Clone, Serialize)]
pub struct PcbAutoPipelineProgress {
    pub stage: u32,
    pub total_stages: u32,
    pub label: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub elapsed_ms: Option<u64>,
}

fn emit_pipeline_stage(app: Option<&AppHandle>, stage: u32, label: &str) {
    eprintln!(
        "[AutoLayout][Stage {}/{}] {}",
        stage, AUTO_PIPELINE_TOTAL_STAGES, label
    );
    if let Some(handle) = app {
        let _ = handle.emit(
            "ecad-auto-layout-progress",
            PcbAutoPipelineProgress {
                stage,
                total_stages: AUTO_PIPELINE_TOTAL_STAGES,
                label: label.to_string(),
                elapsed_ms: None,
            },
        );
    }
}

fn resolve_pipeline_placement_modes(
    side_mode: Option<&str>,
    density_mode: Option<&str>,
) -> (&'static str, &'static str, f64, f64, f64) {
    let side = side_mode
        .map(crate::pcb::placement_profile::parse_side_mode_loose)
        .unwrap_or(crate::pcb::placement_rules::PlacementSideMode::TopOnly);
    let density = density_mode
        .map(crate::pcb::placement_profile::PlacementDensityMode::from_str_loose)
        .unwrap_or(crate::pcb::placement_profile::PlacementDensityMode::Balanced);
    let side_str = match side {
        crate::pcb::placement_rules::PlacementSideMode::DoubleSided => "double_sided",
        crate::pcb::placement_rules::PlacementSideMode::Auto
        | crate::pcb::placement_rules::PlacementSideMode::TopOnly => "top_only",
    };
    let (target_density, edge_margin_mm, courtyard_gap_mm) = match density {
        crate::pcb::placement_profile::PlacementDensityMode::Compact => (0.64_f64, 1.15_f64, 0.32_f64),
        crate::pcb::placement_profile::PlacementDensityMode::Balanced => (0.50_f64, 1.40_f64, 0.48_f64),
        crate::pcb::placement_profile::PlacementDensityMode::Relaxed => (0.34_f64, 2.00_f64, 0.85_f64),
    };
    (side_str, density.as_str(), target_density, edge_margin_mm, courtyard_gap_mm)
}

fn try_run_auto_place_with_expansion(
    target: &Path,
    init_w: f64,
    init_h: f64,
    side_mode: &str,
    density_mode: &str,
    edge_margin_mm: f64,
    courtyard_gap_mm: f64,
) {
    let mut w = init_w.max(30.0);
    let mut h = init_h.max(24.0);

    for attempt in 0..6 {
        let force_apply = attempt == 5;
        if attempt > 0 {
            w = (w + (w * 0.06).max(4.0)).ceil();
            h = (h + (h * 0.06).max(4.0)).ceil();
            let _ = super::mcp_pcb::pcb_edit(
                target,
                "set_board_size",
                &json!({ "width_mm": w, "height_mm": h, "corner_radius_mm": 2.0 }),
            );
        }
        let t_att = Instant::now();
        let Ok(res) = super::mcp_pcb::pcb_edit(
            target,
            "auto_place_board",
            &json!({
                "side_mode": side_mode,
                "density_mode": density_mode,
                "edge_margin_mm": edge_margin_mm,
                "courtyard_gap_mm": courtyard_gap_mm,
                "grid_step_mm": 0.1,
                "anneal_seeds": 1,
                "apply": true,
                "force_apply": force_apply
            }),
        ) else {
            break;
        };
        let collisions = res.get("collision_count").and_then(|v| v.as_u64()).unwrap_or(0);
        let oob = res.get("out_of_board_count").and_then(|v| v.as_u64()).unwrap_or(0);
        let unplaced = res
            .get("unplaced_refs")
            .and_then(|v| v.as_array())
            .map(|a| a.len())
            .unwrap_or(0);
        super::pipeline_profiler::record_span(
            3,
            &format!("place_expansion_attempt_{}", attempt + 1),
            "rust_native",
            false,
            t_att,
            Some(format!("board={:.0}x{:.0} col={} oob={} unp={}", w, h, collisions, oob, unplaced)),
        );
        if collisions == 0 && oob == 0 && unplaced == 0 {
            break;
        }
    }
}

pub fn run_full_pcb_auto_pipeline(
    project_root: &Path,
    root_sch_path: &Path,
    pcb_path: Option<String>,
    resync_schematic: bool,
    incremental: bool,
    side_mode: Option<&str>,
    density_mode: Option<&str>,
) -> Result<String, String> {
    run_full_pcb_auto_pipeline_with_sync_mode(
        project_root,
        root_sch_path,
        pcb_path,
        resync_schematic,
        incremental,
        false,
        side_mode,
        density_mode,
    )
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum CopperLayersPreference {
    Explicit(usize),
    Auto,
}

fn parse_copper_layers_preference(raw: Option<&str>) -> CopperLayersPreference {
    match raw.map(|s| s.trim().to_ascii_lowercase()).as_deref() {
        Some("2") | Some("2l") => CopperLayersPreference::Explicit(2),
        Some("4") | Some("4l") => CopperLayersPreference::Explicit(4),
        Some("6") | Some("6l") => CopperLayersPreference::Explicit(6),
        Some("8") | Some("8l") => CopperLayersPreference::Explicit(8),
        _ => CopperLayersPreference::Auto,
    }
}

pub fn run_full_pcb_auto_pipeline_with_sync_mode(
    project_root: &Path,
    root_sch_path: &Path,
    pcb_path: Option<String>,
    resync_schematic: bool,
    incremental: bool,
    sync_only: bool,
    side_mode: Option<&str>,
    density_mode: Option<&str>,
) -> Result<String, String> {
    run_full_pcb_auto_pipeline_with_options(
        project_root,
        root_sch_path,
        pcb_path,
        resync_schematic,
        incremental,
        sync_only,
        side_mode,
        density_mode,
        None,
        None,
    )
}

pub fn run_full_pcb_auto_pipeline_with_progress(
    project_root: &Path,
    root_sch_path: &Path,
    pcb_path: Option<String>,
    resync_schematic: bool,
    incremental: bool,
    sync_only: bool,
    side_mode: Option<&str>,
    density_mode: Option<&str>,
    app: Option<&AppHandle>,
) -> Result<String, String> {
    run_full_pcb_auto_pipeline_with_options(
        project_root,
        root_sch_path,
        pcb_path,
        resync_schematic,
        incremental,
        sync_only,
        side_mode,
        density_mode,
        None,
        app,
    )
}

pub fn run_full_pcb_auto_pipeline_with_options(
    project_root: &Path,
    root_sch_path: &Path,
    pcb_path: Option<String>,
    resync_schematic: bool,
    incremental: bool,
    sync_only: bool,
    side_mode: Option<&str>,
    density_mode: Option<&str>,
    copper_layers_mode: Option<&str>,
    app: Option<&AppHandle>,
) -> Result<String, String> {
    let t_pipeline_start = Instant::now();
    struct AutoLayoutProfileFlushGuard {
        active: bool,
        start: Instant,
        board_w: f64,
        board_h: f64,
        parts: usize,
        nets: usize,
        eco: u32,
        flushed: bool,
    }
    impl Drop for AutoLayoutProfileFlushGuard {
        fn drop(&mut self) {
            if self.active && !self.flushed {
                super::pipeline_profiler::flush_backend_profile(
                    self.start.elapsed().as_millis() as u64,
                    self.board_w,
                    self.board_h,
                    self.parts,
                    self.nets,
                    self.eco,
                );
            }
        }
    }
    if !sync_only {
        super::pipeline_profiler::begin_session(project_root);
    }
    let mut profile_guard = AutoLayoutProfileFlushGuard {
        active: !sync_only,
        start: t_pipeline_start,
        board_w: 0.0,
        board_h: 0.0,
        parts: 0,
        nets: 0,
        eco: 0,
        flushed: false,
    };
    let mut sync_ms: u64 = 0;
    let mut sizing_ms: u64 = 0;
    let mut placement_ms: u64 = 0;
    let mut routing_ms: u64 = 0;
    let mut polish_ms: u64 = 0;
    let mut flood_silk_ms: u64 = 0;
    let mut save_ms: u64 = 0;
    let mut eco_retries: u32 = 0;
    let mut eco_place_ms: u64 = 0;
    let _live_scope = if sync_only {
        super::live_build_events::LiveBuildScope::enter(None)
    } else {
        super::live_build_events::LiveBuildScope::enter(app)
    };
    let (resolved_side, resolved_density, mut target_density, edge_margin_mm, mut courtyard_gap_mm) =
        resolve_pipeline_placement_modes(side_mode, density_mode);
    let layer_pref = parse_copper_layers_preference(copper_layers_mode);
    let mut layer_warning: Option<super::live_build_events::LayerCongestionWarning> = None;
    let stem = root_sch_path
        .file_stem()
        .and_then(|s| s.to_str())
        .filter(|s| !s.is_empty())
        .unwrap_or("board");
    let target: PathBuf = pcb_path
        .filter(|p| !p.trim().is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| project_root.join(format!("{stem}.kicad_pcb")));

    // Full Auto Layout clean recreation: remove older pcb.json and .kicad_pcb files so
    // the board, footprint coordinates, net table, stackup, and pcb.json are recreated fresh from scratch.
    if !incremental && !sync_only {
        let pcb_json_path = project_root.join("pcb.json");
        let default_pcb_path = project_root.join(format!("{stem}.kicad_pcb"));
        let stage_tmp_path = target.with_extension("bp_stage.kicad_pcb");
        if pcb_json_path.is_file() {
            let _ = std::fs::remove_file(&pcb_json_path);
        }
        if target.is_file() {
            let _ = std::fs::remove_file(&target);
        }
        if default_pcb_path != target && default_pcb_path.is_file() {
            let _ = std::fs::remove_file(&default_pcb_path);
        }
        if stage_tmp_path.is_file() {
            let _ = std::fs::remove_file(&stage_tmp_path);
        }
        super::vcs::reset_domain_history(project_root, super::vcs::EcadVcsDomain::Pcb);
        eprintln!(
            "[AutoLayout][CleanRecreate] Removed existing pcb.json, {} and reset PCB git history to v1",
            target.display()
        );
    }

    let existed_before = target.is_file();
    let before_raw_opt = if existed_before {
        std::fs::read_to_string(&target).ok()
    } else {
        None
    };
    let before_board = before_raw_opt
        .as_deref()
        .and_then(|raw| crate::pcb::sexpr::parse_sexpr(raw).ok())
        .and_then(|ast| crate::pcb::model::PcbSemanticModel::from_ast(&ast).ok());
    let had_routed_copper_before = before_board
        .as_ref()
        .map(|b| !b.segments.is_empty() || !b.vias.is_empty())
        .unwrap_or(false);
    let before_refs: std::collections::HashSet<String> = if let Some(ref b) = before_board {
        b.footprints
            .iter()
            .map(|f| f.reference.trim().to_uppercase())
            .filter(|r| !r.is_empty())
            .collect()
    } else if let Some(ref raw) = before_raw_opt {
        super::pcb_geometry::parse_pcb_str(raw)
            .0
            .into_iter()
            .map(|f| f.reference.trim().to_uppercase())
            .filter(|r| !r.is_empty())
            .collect()
    } else {
        std::collections::HashSet::new()
    };
    let had_fps_before = if !before_refs.is_empty() {
        true
    } else if existed_before {
        super::mcp_pcb::pcb_get_board_info(&target)
            .ok()
            .and_then(|v| v.get("data")?.get("footprint_count")?.as_u64())
            .unwrap_or(0)
            > 0
    } else {
        false
    };

    let t_sync_stage = Instant::now();
    if !sync_only {
        emit_pipeline_stage(app, 1, "Syncing Schematic & Footprints");
    }
    if !existed_before {
        let t_cb = Instant::now();
        super::mcp_pcb::pcb_edit(
            &target,
            "create_board",
            &json!({ "width_mm": 80.0, "height_mm": 60.0, "corner_radius_mm": 2.0 }),
        )?;
        super::pipeline_profiler::record_span(1, "create_board", "rust_native", false, t_cb, None);
    }

    if (resync_schematic || !existed_before) && root_sch_path.is_file() {
        let _kicad_json_fresh = root_sch_path
            .parent()
            .map(|dir| {
                let kj = dir.join("kicad.json");
                if !kj.is_file() {
                    return false;
                }
                match (
                    kj.metadata().and_then(|m| m.modified()),
                    root_sch_path.metadata().and_then(|m| m.modified()),
                ) {
                    (Ok(kj_t), Ok(sch_t)) => {
                        kj_t >= sch_t
                            || sch_t
                                .duration_since(kj_t)
                                .map(|d| d.as_secs() <= 2)
                                .unwrap_or(false)
                    }
                    _ => false,
                }
            })
            .unwrap_or(false);
        let t_sync_call = Instant::now();
        let sync_res = super::mcp_pcb::pcb_edit(
            &target,
            "sync_from_schematic",
            &json!({
                "sch_path": root_sch_path.to_string_lossy(),
                "skip_erc": true,
                "use_kicad_json": false,
                "replace_changed_footprints": true,
                "remove_orphans": had_fps_before
            }),
        );
        match &sync_res {
            Ok(val) => {
                let data = val.get("data").unwrap_or(val);
                let py_t = data.get("timings_ms");
                let detail = py_t.map(|pt| {
                    format!(
                        "src={} netlist={}ms load_b={}ms fps={}ms({}/{}) nets={}ms save={}ms",
                        data.get("source").and_then(|v| v.as_str()).unwrap_or("?"),
                        pt.get("netlist_ms").and_then(|v| v.as_u64()).unwrap_or(0),
                        pt.get("load_board_ms").and_then(|v| v.as_u64()).unwrap_or(0),
                        pt.get("load_footprints_ms").and_then(|v| v.as_u64()).unwrap_or(0),
                        pt.get("unique_fps").and_then(|v| v.as_u64()).unwrap_or(0),
                        pt.get("total_fps").and_then(|v| v.as_u64()).unwrap_or(0),
                        pt.get("bind_nets_ms").and_then(|v| v.as_u64()).unwrap_or(0),
                        pt.get("save_board_ms").and_then(|v| v.as_u64()).unwrap_or(0),
                    )
                });
                let sync_eng = val.get("engine").and_then(|v| v.as_str()).unwrap_or("python_pcbnew");
                super::pipeline_profiler::record_span(
                    1,
                    "sync_from_schematic",
                    sync_eng,
                    false,
                    t_sync_call,
                    detail,
                );
            }
            Err(err) => {
                super::pipeline_profiler::record_span(
                    1,
                    "sync_from_schematic_err",
                    "python_pcbnew",
                    false,
                    t_sync_call,
                    Some(err.clone()),
                );
                if !had_fps_before {
                    return Err(err.clone());
                }
            }
        }
        // Cross-Stage 1 -> Stage 8 Parallelization:
        // All footprint 3D (model ...) references are fixed right after Stage 1 sync.
        // Pre-warm CDN 3D models & per-model GLB tessellation cache in parallel while Stages 2-7 run!
        if !sync_only && target.is_file() {
            super::pipeline_profiler::start_stage8_3d_prewarm(&target);
        }
        if !sync_only {
            let t_snap = Instant::now();
            super::live_build_events::emit_board_snapshot_from_file(
                app,
                "outline",
                1,
                "Syncing Schematic & Footprints",
                &target,
                false,
            );
            super::pipeline_profiler::record_span(1, "stage1_live_snapshot", "rust_native", false, t_snap, None);
        }
    }

    if sync_only {
        if !had_fps_before {
            if let Ok(sz) = super::mcp_pcb::pcb_edit(
                &target,
                "compute_optimal_board_size",
                &json!({
                    "side_mode": resolved_side,
                    "target_density_top_only": target_density,
                    "edge_margin_mm": edge_margin_mm,
                    "courtyard_gap_mm": courtyard_gap_mm,
                    "preferred_aspect_ratio": 1.35
                }),
            ) {
                if let Some(d) = sz.get("data") {
                    let rw = d.get("recommended_width_mm").and_then(|v| v.as_f64()).unwrap_or(60.0).max(30.0);
                    let rh = d.get("recommended_height_mm").and_then(|v| v.as_f64()).unwrap_or(45.0).max(24.0);
                    let _ = super::mcp_pcb::pcb_edit(
                        &target,
                        "set_board_size",
                        &json!({ "width_mm": rw, "height_mm": rh, "corner_radius_mm": 2.0 }),
                    );
                }
            }
        }
        let _ = super::pcb_json::decompile_pcb_to_pcb_json(&target);
        let _ = super::vcs::record_domain_snapshot(project_root, super::vcs::EcadVcsDomain::Pcb, "Synced PCB from schematic");
        return Ok(target.to_string_lossy().to_string());
    }

    // Fast incremental path: when updating an already-placed board after schematic edits,
    // keep existing board bounds & placed parts untouched, arrange only new parts, then route only affected nets.
    let preserve_existing_layout = incremental && had_fps_before;
    let mut incremental_changed_refs: Vec<String> = Vec::new();
    let mut incremental_dirty_nets: Vec<String> = Vec::new();
    let mut incremental_copper_mode = false;

    if preserve_existing_layout {
        emit_pipeline_stage(app, 3, "Placing Delta Components");
        let t_place_inc = Instant::now();
        if let Ok(raw_after_sync) = std::fs::read_to_string(&target) {
            let (fps_after, _) = super::pcb_geometry::parse_pcb_str(&raw_after_sync);
            let before_pkg_map: std::collections::HashMap<String, (String, usize)> = before_board
                .as_ref()
                .map(|b| {
                    b.footprints
                        .iter()
                        .map(|f| (f.reference.trim().to_uppercase(), (f.library_link.clone(), f.pads.len())))
                        .collect()
                })
                .unwrap_or_default();
            let after_pkg_map: std::collections::HashMap<String, (String, usize)> = crate::pcb::sexpr::parse_sexpr(&raw_after_sync)
                .ok()
                .and_then(|ast| crate::pcb::model::PcbSemanticModel::from_ast(&ast).ok())
                .map(|b| {
                    b.footprints
                        .iter()
                        .map(|f| (f.reference.trim().to_uppercase(), (f.library_link.clone(), f.pads.len())))
                        .collect()
                })
                .unwrap_or_default();

            let mut delta_refs: Vec<String> = Vec::new();
            let mut after_refs_set: std::collections::HashSet<String> = std::collections::HashSet::new();
            for f in &fps_after {
                let r = f.reference.trim().to_uppercase();
                if r.is_empty() { continue; }
                after_refs_set.insert(r.clone());
                let is_new = !before_refs.contains(&r);
                let is_pkg_changed = match (before_pkg_map.get(&r), after_pkg_map.get(&r)) {
                    (Some((bl, bp)), Some((al, ap))) => bl != al || bp != ap,
                    _ => false,
                };
                if is_new || is_pkg_changed {
                    delta_refs.push(r);
                }
            }
            let has_removed_refs = before_refs.iter().any(|r| !after_refs_set.contains(r));

            if !delta_refs.is_empty() {
                let delta_set: std::collections::HashSet<String> = delta_refs.iter().cloned().collect();
                let locked_existing: Vec<String> = after_refs_set
                    .iter()
                    .filter(|r| !delta_set.contains(*r))
                    .cloned()
                    .collect();
                let mut need_elastic_backprop = true;
                if let Ok((patched_pcb, res)) = crate::pcb::transform_engine::run_native_3d_auto_arrange(
                    &raw_after_sync,
                    &locked_existing,
                    Some(&delta_refs),
                    Some(resolved_side),
                    Some(resolved_density),
                ) {
                    let _ = std::fs::write(&target, &patched_pcb);
                    need_elastic_backprop = res.collision_count > 0 || res.out_of_board_count > 0;
                }
                // Pass-2 Mid-Project Elastic Back-Propagation: if new components/sections collide or overflow
                // when existing neighbors are frozen, unlock 1-hop connected passives/aux ICs to shift on the grid.
                if need_elastic_backprop {
                    if let Ok(ast_sync) = crate::pcb::sexpr::parse_sexpr(&raw_after_sync) {
                        if let Ok(model_sync) = crate::pcb::model::PcbSemanticModel::from_ast(&ast_sync) {
                            let elastic_scope = crate::pcb::placement_backprop::expand_elastic_neighborhood_for_delta(
                                &model_sync,
                                &delta_refs,
                            );
                            let elastic_set: std::collections::HashSet<String> = elastic_scope.iter().cloned().collect();
                            let elastic_locked: Vec<String> = after_refs_set
                                .iter()
                                .filter(|r| !elastic_set.contains(*r))
                                .cloned()
                                .collect();
                            if let Ok((patched_el, res_el)) = crate::pcb::transform_engine::run_native_3d_auto_arrange(
                                &raw_after_sync,
                                &elastic_locked,
                                Some(&elastic_scope),
                                Some(resolved_side),
                                Some(resolved_density),
                            ) {
                                let _ = std::fs::write(&target, &patched_el);
                                delta_refs = elastic_scope;
                                if res_el.collision_count > 0 || res_el.out_of_board_count > 0 {
                                    let geom = crate::pcb::geometry::BoardGeometryEngine::audit_board_outline(&model_sync);
                                    let nw = (geom.bounding_box.width() * 1.12).ceil().max(30.0);
                                    let nh = (geom.bounding_box.height() * 1.12).ceil().max(24.0);
                                    let _ = super::mcp_pcb::pcb_edit(
                                        &target,
                                        "set_board_size",
                                        &json!({ "width_mm": nw, "height_mm": nh, "corner_radius_mm": 2.0 }),
                                    );
                                    if let Ok(raw_exp) = std::fs::read_to_string(&target) {
                                        if let Ok((patched_exp, _)) = crate::pcb::transform_engine::run_native_3d_auto_arrange(
                                            &raw_exp,
                                            &elastic_locked,
                                            Some(&delta_refs),
                                            Some(resolved_side),
                                            Some(resolved_density),
                                        ) {
                                            let _ = std::fs::write(&target, patched_exp);
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
            placement_ms = placement_ms.saturating_add(t_place_inc.elapsed().as_millis() as u64);
            super::live_build_events::emit_board_snapshot_from_file(
                app,
                "placement_refine",
                3,
                "Delta Placement Complete",
                &target,
                false,
            );

            if had_routed_copper_before {
                if let Ok(raw_placed) = std::fs::read_to_string(&target) {
                    if let Ok(ast_placed) = crate::pcb::sexpr::parse_sexpr(&raw_placed) {
                        if let Ok(after_board) = crate::pcb::model::PcbSemanticModel::from_ast(&ast_placed) {
                            let blast = super::dsn_patch::compute_incremental_copper_blast_plan(
                                before_board.as_ref(),
                                &after_board,
                                &delta_refs,
                                &[],
                                &[],
                                0.20,
                            );
                            if blast.already_clean_noop && delta_refs.is_empty() && !has_removed_refs && blast.changed_refs.is_empty() {
                                let _ = super::pcb_json::decompile_pcb_to_pcb_json(&target);
                                let total_ms = t_pipeline_start.elapsed().as_millis() as u64;
                                super::live_build_events::emit_timings(app, placement_ms, 0, total_ms);
                                return Ok(target.to_string_lossy().to_string());
                            }
                            incremental_changed_refs = blast.changed_refs;
                            incremental_dirty_nets = blast.dirty_nets;
                            incremental_copper_mode = blast.is_incremental || !incremental_dirty_nets.is_empty();
                        }
                    }
                }
            }
        }
    }
    if !preserve_existing_layout {
    // 0. Full recreate: strip old routed copper (segments, trace arcs, vias) and copper pour zones
    //    while preserving rule/keepout zones so placement and FastRoute start from a clean slate.
    let _ = super::native_router::strip_routed_copper_from_pcb_file(&target, true);
    sync_ms = t_sync_stage.elapsed().as_millis() as u64;
    // Honor explicit copper layer choice (2L / 4L / 6L) before sizing/placement so dense 2L designs
    // get breathable trace channels without needlessly inflating 4L boards.
    if let CopperLayersPreference::Explicit(req_layers) = layer_pref {
        if let Ok(raw_chk) = std::fs::read_to_string(&target) {
            if let Ok(ast_chk) = crate::pcb::sexpr::parse_sexpr(&raw_chk) {
                if let Ok(m_chk) = crate::pcb::model::PcbSemanticModel::from_ast(&ast_chk) {
                    let cur_cu = m_chk.layers.iter().filter(|l| l.canonical_name.ends_with(".Cu")).count().max(2);
                    if cur_cu != req_layers {
                        let _ = super::mcp_pcb::pcb_edit(&target, "set_copper_layers", &json!({ "layers": req_layers }));
                    }
                    if req_layers == 2 && (m_chk.footprints.len() >= 42 || m_chk.nets.len() >= 32) {
                        target_density = (target_density * 0.90).max(0.32);
                        courtyard_gap_mm = (courtyard_gap_mm + 0.08).min(0.62);
                    }
                }
            }
        }
    }

    // 1. Optimal compact sizing calibrated to production corpus (~48% top density, 0.45mm courtyard gap)
    let t_sizing_stage = Instant::now();
    emit_pipeline_stage(app, 2, "Sizing Board Outline");
    let mut target_w = 60.0_f64;
    let mut target_h = 45.0_f64;
    let target_density_ds = (target_density * 1.26).clamp(0.46, 0.82);
    if let Ok(sz) = super::mcp_pcb::pcb_edit(
        &target,
        "compute_optimal_board_size",
        &json!({
            "side_mode": resolved_side,
            "target_density_top_only": target_density,
            "target_density_double_sided": target_density_ds,
            "edge_margin_mm": edge_margin_mm,
            "courtyard_gap_mm": courtyard_gap_mm,
            "preferred_aspect_ratio": 1.35
        }),
    ) {
        if let Some(d) = sz.get("data") {
            let rw = d.get("recommended_width_mm").and_then(|v| v.as_f64()).unwrap_or(60.0);
            let rh = d.get("recommended_height_mm").and_then(|v| v.as_f64()).unwrap_or(45.0);
            target_w = rw.max(30.0);
            target_h = rh.max(24.0);
            let _ = super::mcp_pcb::pcb_edit(
                &target,
                "set_board_size",
                &json!({ "width_mm": target_w, "height_mm": target_h, "corner_radius_mm": 2.0 }),
            );
        }
    }

    // 2. Deterministic zero-overlap placement with Atomic Density-Calibrated Back-Propagation
    // Run initial expansion and backprop shrink trials off-screen on a staging file so components
    // NEVER visually pop outside Edge.Cuts during intermediate resize passes.
    sizing_ms = t_sizing_stage.elapsed().as_millis() as u64;
    emit_pipeline_stage(app, 3, "Auto-Placing Components");
    let t_place = Instant::now();
    {
        let _quiet_init = super::live_build_events::LiveBuildScope::enter(None);
        try_run_auto_place_with_expansion(&target, target_w, target_h, resolved_side, resolved_density, edge_margin_mm, courtyard_gap_mm);
    }
    super::live_build_events::emit_board_snapshot_from_file(
        app,
        "placement_init",
        3,
        "Initial Placement Seated",
        &target,
        false,
    );

    let density_enum = crate::pcb::placement_profile::PlacementDensityMode::from_str_loose(resolved_density);
    let max_bp_rounds = match density_enum {
        crate::pcb::placement_profile::PlacementDensityMode::Compact => 3usize,
        crate::pcb::placement_profile::PlacementDensityMode::Balanced => 3usize,
        crate::pcb::placement_profile::PlacementDensityMode::Relaxed => 1usize,
    };
    let stage_path = target.with_extension("bp_stage.kicad_pcb");
    for bp_round in 0..max_bp_rounds {
        let Ok(prev_bytes) = std::fs::read(&target) else { break };
        let Ok(prev_raw) = std::str::from_utf8(&prev_bytes) else { break };
        let Ok(ast_cur) = crate::pcb::sexpr::parse_sexpr(prev_raw) else { break };
        let Ok(model_cur) = crate::pcb::model::PcbSemanticModel::from_ast(&ast_cur) else { break };
        let is_large_board = model_cur.footprints.len() >= 60;
        let is_very_large_board = model_cur.footprints.len() >= 80;
        if model_cur.footprints.len() >= 120 || (is_very_large_board && bp_round >= 1) || (is_large_board && bp_round >= 2) {
            break;
        }
        let bb_cur = crate::pcb::geometry::BoardGeometryEngine::audit_board_outline(&model_cur).bounding_box;
        let cur_w = bb_cur.width();
        let cur_h = bb_cur.height();
        let Some((tight_w, tight_h)) = crate::pcb::placement_backprop::compute_post_placement_backprop_board_size(
            &model_cur,
            edge_margin_mm,
            courtyard_gap_mm,
            density_enum,
        ) else {
            break;
        };
        // Trigger second-pass shrink whenever compacted rectangle trims >= 6% board area.
        if (tight_w * tight_h) >= (cur_w * cur_h) * 0.94 {
            break;
        }
        let mid_w = (((cur_w + tight_w) * 0.5) * 2.0).ceil() * 0.5;
        let mid_h = (((cur_h + tight_h) * 0.5) * 2.0).ceil() * 0.5;
        let raw_cands = [
            (tight_w, tight_h),
            (tight_w, cur_h),
            (cur_w, tight_h),
            (mid_w, cur_h),
            (mid_w, mid_h),
        ];
        let mut cands: Vec<(f64, f64)> = Vec::with_capacity(raw_cands.len());
        let max_cands = if is_very_large_board { 1usize } else if is_large_board { 2usize } else { raw_cands.len() };
        for (cw, ch) in raw_cands {
            if cw >= cur_w - 1.0 && ch >= cur_h - 1.0 {
                continue;
            }
            if !cands.iter().any(|&(ew, eh)| (ew - cw).abs() < 0.25 && (eh - ch).abs() < 0.25) {
                cands.push((cw, ch));
                if cands.len() >= max_cands {
                    break;
                }
            }
        }
        let mut shrunk_ok = false;
        for (cw, ch) in cands {
            if cw >= cur_w - 1.0 && ch >= cur_h - 1.0 {
                continue;
            }
            if std::fs::write(&stage_path, &prev_bytes).is_err() {
                continue;
            }
            let _quiet_bp = super::live_build_events::LiveBuildScope::enter(None);
            let _ = super::mcp_pcb::pcb_edit(
                &stage_path,
                "set_board_size",
                &json!({ "width_mm": cw, "height_mm": ch, "corner_radius_mm": 2.0 }),
            );
            let t_bp_cand = Instant::now();
            if let Ok(res_bp) = super::mcp_pcb::pcb_edit(
                &stage_path,
                "auto_place_board",
                &json!({
                    "side_mode": resolved_side,
                    "density_mode": resolved_density,
                    "edge_margin_mm": edge_margin_mm,
                    "courtyard_gap_mm": courtyard_gap_mm,
                    "grid_step_mm": if model_cur.footprints.len() >= 45 { 0.25 } else { 0.1 },
                    "anneal_seeds": 1,
                    "apply": true,
                    "force_apply": false
                }),
            ) {
                let col = res_bp.get("collision_count").and_then(|v| v.as_u64()).unwrap_or(1);
                let oob = res_bp.get("out_of_board_count").and_then(|v| v.as_u64()).unwrap_or(1);
                let unp = res_bp.get("unplaced_refs").and_then(|v| v.as_array()).map(|a| a.len()).unwrap_or(1);
                super::pipeline_profiler::record_span(
                    3,
                    "place_shrink_candidate",
                    "rust_native",
                    false,
                    t_bp_cand,
                    Some(format!("cand={:.0}x{:.0} col={} oob={} unp={}", cw, ch, col, oob, unp)),
                );
                if col == 0 && oob == 0 && unp == 0 {
                    if let Ok(ok_bytes) = std::fs::read(&stage_path) {
                        let _ = std::fs::write(&target, ok_bytes);
                        shrunk_ok = true;
                        break;
                    }
                }
            }
        }
        let _ = std::fs::remove_file(&stage_path);
        if !shrunk_ok {
            break;
        }
    }
    // Post-placement strict perimeter, overlap & corner-congestion relief guard:
    // If any pin/body/courtyard infringes Edge.Cuts safety margin, overlaps a neighbor, or crowds
    // corner mounting holes, increment board width/height slightly and re-seat corners cleanly.
    for relief in 0..3 {
        let Ok(cur_bytes) = std::fs::read(&target) else { break };
        let Ok(cur_raw) = std::str::from_utf8(&cur_bytes) else { break };
        let Ok(ast_cur) = crate::pcb::sexpr::parse_sexpr(cur_raw) else { break };
        let Ok(model_cur) = crate::pcb::model::PcbSemanticModel::from_ast(&ast_cur) else { break };
        let bb_cur = crate::pcb::geometry::BoardGeometryEngine::audit_board_outline(&model_cur).bounding_box;
        let mut needs_relief = false;
        for (i, fp) in model_cur.footprints.iter().enumerate() {
            let cl = crate::pcb::placement_rules::classify_footprint(fp);
            if !fp.locked
                && !crate::pcb::placement_rules::footprint_fits_board_bounds(
                    fp, cl, fp.x, fp.y, fp.rotation, &fp.layer, &bb_cur, edge_margin_mm,
                )
            {
                needs_relief = true;
                break;
            }
            let tht_i = crate::pcb::placement_rules::has_tht_pad(fp);
            for (j, other) in model_cur.footprints.iter().enumerate().skip(i + 1) {
                let tht_j = crate::pcb::placement_rules::has_tht_pad(other);
                if fp.layer != other.layer && !tht_i && !tht_j {
                    continue;
                }
                if let Some((pen, _)) = crate::pcb::geometry::check_obb_sat_overlap(fp, other) {
                    if pen > 0.05 {
                        needs_relief = true;
                        break;
                    }
                }
            }
            if needs_relief {
                break;
            }
        }
        if !needs_relief {
            break;
        }
        let nw = (bb_cur.width() + 4.5).ceil();
        let nh = (bb_cur.height() + 4.5).ceil();
        if std::fs::write(&stage_path, &cur_bytes).is_err() {
            break;
        }
        let _quiet_rel = super::live_build_events::LiveBuildScope::enter(None);
        let _ = super::mcp_pcb::pcb_edit(
            &stage_path,
            "set_board_size",
            &json!({ "width_mm": nw, "height_mm": nh, "corner_radius_mm": 2.0 }),
        );
        if let Ok(res_rel) = super::mcp_pcb::pcb_edit(
            &stage_path,
            "auto_place_board",
            &json!({
                "side_mode": resolved_side,
                "density_mode": resolved_density,
                "edge_margin_mm": edge_margin_mm,
                "courtyard_gap_mm": courtyard_gap_mm,
                "grid_step_mm": 0.1,
                "anneal_seeds": 1,
                "apply": true,
                "force_apply": relief == 2
            }),
        ) {
            let col = res_rel.get("collision_count").and_then(|v| v.as_u64()).unwrap_or(1);
            let oob = res_rel.get("out_of_board_count").and_then(|v| v.as_u64()).unwrap_or(1);
            let unp = res_rel.get("unplaced_refs").and_then(|v| v.as_array()).map(|a| a.len()).unwrap_or(1);
            if let Ok(ok_bytes) = std::fs::read(&stage_path) {
                if (col == 0 && oob == 0 && unp == 0) || relief == 2 {
                    let _ = std::fs::write(&target, ok_bytes);
                }
            }
            if col == 0 && oob == 0 && unp == 0 {
                let _ = std::fs::remove_file(&stage_path);
                break;
            }
        }
        let _ = std::fs::remove_file(&stage_path);
    }
    // Silkscreen RefDes placement runs once in Stage 6 after routing/vias so it avoids traces & vias;
    // skipping duplicate Stage 3 silkscreen saves ~1.6s without affecting layout or routing.
    placement_ms = placement_ms.saturating_add(t_place.elapsed().as_millis() as u64);
    super::live_build_events::emit_board_snapshot_from_file(
        app,
        "placement_refine",
        3,
        "Placement Complete",
        &target,
        false,
    );
    }

    // 3. Autoroute nets via the embedded in-process Rust FastRoute engine
    let inspect_stackup = |pcb_file: &Path| -> (usize, usize, usize, usize) {
        std::fs::read_to_string(pcb_file)
            .ok()
            .and_then(|raw| crate::pcb::sexpr::parse_sexpr(&raw).ok())
            .and_then(|ast| crate::pcb::model::PcbSemanticModel::from_ast(&ast).ok())
            .map(|m| {
                let cu_layers = m.layers.iter().filter(|l| l.canonical_name.ends_with(".Cu")).count().max(2);
                let fp_cnt = m.footprints.len();
                let max_pads = m.footprints.iter().map(|f| f.pads.len()).max().unwrap_or(0);
                let mut net_pad_counts: std::collections::HashMap<u32, usize> = std::collections::HashMap::new();
                for f in &m.footprints {
                    for p in &f.pads {
                        if p.net_id > 0 {
                            *net_pad_counts.entry(p.net_id).or_insert(0) += 1;
                        }
                    }
                }
                let routable_nets = net_pad_counts.values().filter(|&&c| c >= 2).count();
                (cu_layers, fp_cnt, routable_nets, max_pads)
            })
            .unwrap_or((2, 0, 0, 0))
    };
    let (mut active_cu_layers, pre_fp_cnt, pre_routable_nets, pre_max_pads) = inspect_stackup(&target);
    let allow_layer_auto_escalation = matches!(layer_pref, CopperLayersPreference::Auto);
    if !preserve_existing_layout && !incremental_copper_mode {
        match layer_pref {
            CopperLayersPreference::Explicit(req_layers) if active_cu_layers != req_layers => {
                emit_pipeline_stage(app, 4, &format!("{}-Layer Stackup", req_layers));
                if super::mcp_pcb::pcb_edit(&target, "set_copper_layers", &json!({ "layers": req_layers })).is_ok() {
                    active_cu_layers = req_layers;
                }
            }
            CopperLayersPreference::Auto if active_cu_layers < 4 && (pre_max_pads >= 40 || pre_fp_cnt >= 75 || pre_routable_nets >= 55) => {
                // Dense or high pin-density IC designs (>=40-pin QFN/LQFP or >=75 footprints) start directly
                // on 4L in Auto mode so we do not waste time running a 2L trial; smaller boards attempt 2L first.
                emit_pipeline_stage(app, 4, "4-Layer Stackup (High Pin-Density IC)");
                if super::mcp_pcb::pcb_edit(&target, "set_copper_layers", &json!({ "layers": 4 })).is_ok() {
                    active_cu_layers = 4;
                }
            }
            _ => {}
        }
    }

    emit_pipeline_stage(
        app,
        4,
        &format!("FastRoute {}-Layer Autorouting", active_cu_layers),
    );
    let t_route_block = Instant::now();
    let mut polish_detail_str: Option<String> = None;
    let mut final_cu_layers = active_cu_layers;
    if root_sch_path.is_file() {
        let mega_board = pre_fp_cnt >= 160 || pre_routable_nets >= 120;
        let very_dense_board = pre_fp_cnt >= 75 || pre_routable_nets >= 55;
        let dense_board = pre_fp_cnt >= 42 || pre_routable_nets >= 30;
        let autoroute_params = if incremental_copper_mode {
            json!({
                "sch_path": root_sch_path.to_string_lossy(),
                "engine": "fastroute",
                "apply": true,
                "best_effort_apply": true,
                "incremental": true,
                "moved_refs": incremental_changed_refs,
                "route_nets": incremental_dirty_nets,
                "skip_post_sync": true,
                "max_passes": 10,
                "multi_start": 1,
                "timeout_secs": 12
            })
        } else if allow_layer_auto_escalation && active_cu_layers < 4 && dense_board {
            // In Auto mode on dense boards, run a fast 2L trial first; if clean, stay 2L!
            // If 2L hits congestion, reactive 4L promotion triggers right below.
            json!({
                "sch_path": root_sch_path.to_string_lossy(),
                "engine": "fastroute",
                "apply": true,
                "best_effort_apply": true,
                "skip_external_drc": true,
                "skip_post_chamfer": true,
                "skip_post_sync": true,
                "max_passes": 8,
                "multi_start": 1,
                "timeout_secs": 10
            })
        } else {
            json!({
                "sch_path": root_sch_path.to_string_lossy(),
                "engine": "fastroute",
                "apply": true,
                "best_effort_apply": true,
                "skip_external_drc": true,
                "skip_post_chamfer": true,
                "skip_post_sync": true,
                "max_passes": if mega_board { 20 } else if very_dense_board { 16 } else if dense_board { 12 } else { 8 },
                "multi_start": 1,
                "timeout_secs": if mega_board { 44 } else if very_dense_board { 30 } else if dense_board { 20 } else { 14 }
            })
        };
        let route_res = super::mcp_pcb::pcb_edit(
            &target,
            "autoroute",
            &autoroute_params,
        )?;
        let mut applied = route_res.get("applied").and_then(|v| v.as_bool()).unwrap_or(false);
        let extract_congestion = |res: &Value| -> (u64, u64) {
            let fr_unrouted = res
                .get("fastroute_stats")
                .and_then(|s| s.get("unrouted"))
                .and_then(|v| v.as_u64())
                .unwrap_or(0);
            let unrouted_drc = res
                .get("unrouted_nets_count")
                .and_then(|v| v.as_u64())
                .unwrap_or(fr_unrouted);
            let fr_viol = res
                .get("fastroute_stats")
                .and_then(|s| s.get("violations"))
                .and_then(|v| v.as_u64())
                .unwrap_or(0);
            (unrouted_drc, fr_viol)
        };
        let (mut route_unrouted, mut route_fr_viol) = extract_congestion(&route_res);
        let initial_congested = !applied || route_unrouted > 0 || route_fr_viol > 0;
        let mut expanded_for_current_layers = false;
        let mut last_hint = route_res
            .get("backprop_hint")
            .and_then(|v| v.as_str())
            .unwrap_or("Autoroute failed to apply copper traces")
            .to_string();
        // Reactive Auto-Upgrade ONLY when layer mode is Auto (never override explicit 2L selection!).
        if allow_layer_auto_escalation
            && !incremental_copper_mode
            && active_cu_layers < 4
            && (!applied || route_unrouted > 0 || route_fr_viol > 0)
        {
            emit_pipeline_stage(app, 4, "4-Layer Auto-Upgrade (Congestion Relief)");
            let _ = super::native_router::strip_routed_copper_from_pcb_file(&target, true);
            if super::mcp_pcb::pcb_edit(&target, "set_copper_layers", &json!({ "layers": 4 })).is_ok() {
                active_cu_layers = 4;
                if let Ok(four_res) = super::mcp_pcb::pcb_edit(
                    &target,
                    "autoroute",
                    &json!({
                        "sch_path": root_sch_path.to_string_lossy(),
                        "engine": "fastroute",
                        "apply": true,
                        "best_effort_apply": true,
                        "skip_external_drc": true,
                        "skip_post_chamfer": true,
                        "skip_post_sync": true,
                        "max_passes": if very_dense_board { 16 } else { 12 },
                        "multi_start": 1,
                        "timeout_secs": if very_dense_board { 30 } else { 20 }
                    }),
                ) {
                    applied = four_res.get("applied").and_then(|v| v.as_bool()).unwrap_or(false);
                    let (u4, v4) = extract_congestion(&four_res);
                    route_unrouted = u4;
                    route_fr_viol = v4;
                    if let Some(h) = four_res.get("backprop_hint").and_then(|v| v.as_str()) {
                        last_hint = h.to_string();
                    }
                }
            }
        }
        if (!applied || route_unrouted > 0) && preserve_existing_layout && incremental_copper_mode {
            if let Ok(retry_inc) = super::mcp_pcb::pcb_edit(
                &target,
                "autoroute",
                &json!({
                    "sch_path": root_sch_path.to_string_lossy(),
                    "engine": "fastroute",
                    "apply": true,
                    "best_effort_apply": true,
                    "incremental": true,
                    "moved_refs": incremental_changed_refs,
                    "route_nets": incremental_dirty_nets,
                    "skip_post_sync": true,
                    "max_passes": 14,
                    "multi_start": 1,
                    "timeout_secs": 14
                }),
            ) {
                applied = retry_inc.get("applied").and_then(|v| v.as_bool()).unwrap_or(false);
                let (ui, vi) = extract_congestion(&retry_inc);
                route_unrouted = ui;
                route_fr_viol = vi;
                if let Some(h) = retry_inc.get("backprop_hint").and_then(|v| v.as_str()) {
                    last_hint = h.to_string();
                }
            }
        }
        // Incremental Lock-and-Conquer Completion FIRST (before ever wiping copper or re-placing!):
        // Preserve all already-routed clean nets and focus strictly on remaining unrouted airwires
        // using multi-layer A* + local blocker rip-up.
        if applied && route_unrouted > 0 && !preserve_existing_layout {
            emit_pipeline_stage(
                app,
                4,
                &format!("Incremental Finish ({} Left · Keeping Routed Nets)", route_unrouted),
            );
            if let Ok(Some(_)) = super::incremental_router::rescue_unrouted_airwires_on_board_file(&target, &target, 0.15) {
                if let Ok(raw_after) = std::fs::read_to_string(&target) {
                    if let Ok(ast_after) = crate::pcb::sexpr::parse_sexpr(&raw_after) {
                        if let Ok(b_after) = crate::pcb::model::PcbBoard::from_ast(&ast_after) {
                            let conn_after = crate::pcb::validator_connectivity::IndependentConnectivityValidator::validate(&b_after);
                            route_unrouted = conn_after.unrouted_airwires.len() as u64;
                        }
                    }
                }
            }
        }
        // Smart Single-Shot ECO Relief (ONLY if incremental completion still left unrouted nets!):
        // Never thrash through multiple full-board wipe-and-replace loops. In Explicit layer mode
        // (e.g. 2L), perform at most 1 well-sized expansion when needed; in Auto mode, allow layer
        // escalation (4L -> 6L) once and at most 1 expansion.
        let max_eco_tiers: usize = if allow_layer_auto_escalation { 2 } else { 1 };
        let mut tried_6l_without_expand = false;
        for eco_tier in 1..=max_eco_tiers {
            if (applied && route_unrouted == 0) || preserve_existing_layout {
                break;
            }
            let pre_eco_backup = if applied { std::fs::read(&target).ok() } else { None };
            let pre_eco_layers = active_cu_layers;
            let prev_unrouted = route_unrouted;
            eco_retries += 1;
            profile_guard.eco = eco_retries;
            let _ = super::native_router::strip_routed_copper_from_pcb_file(&target, true);
            emit_pipeline_stage(
                app,
                4,
                &format!("ECO Tier {} Congestion Relief & Re-Route ({}L)", eco_tier, active_cu_layers),
            );
            let t_eco_p = Instant::now();
            let mut promoted_layers = false;
            if allow_layer_auto_escalation {
                if active_cu_layers < 4 {
                    if super::mcp_pcb::pcb_edit(&target, "set_copper_layers", &json!({ "layers": 4 })).is_ok() {
                        active_cu_layers = 4;
                        promoted_layers = true;
                    }
                } else if active_cu_layers < 6 {
                    if super::mcp_pcb::pcb_edit(&target, "set_copper_layers", &json!({ "layers": 6 })).is_ok() {
                        active_cu_layers = 6;
                        promoted_layers = !tried_6l_without_expand;
                        tried_6l_without_expand = true;
                    }
                }
            }
            // When promoting 4L -> 6L with >= 4 unrouted nets, F.Cu fine-pitch pin congestion
            // needs gentle channel widening alongside the extra inner layers so we solve in 1 ECO pass.
            let should_expand = !promoted_layers || (active_cu_layers >= 6 && prev_unrouted >= 4);
            if should_expand {
                expanded_for_current_layers = true;
                if let Ok(info) = super::mcp_pcb::pcb_get_board_info(&target) {
                    let bw = info.get("data").and_then(|d| d.get("width_mm")).and_then(|v| v.as_f64()).unwrap_or(60.0);
                    let bh = info.get("data").and_then(|d| d.get("height_mm")).and_then(|v| v.as_f64()).unwrap_or(45.0);
                    let eco_scale = if prev_unrouted >= 18 {
                        1.18
                    } else if prev_unrouted >= 8 {
                        1.14
                    } else {
                        1.09
                    };
                    let nw = (bw * eco_scale).ceil();
                    let nh = (bh * eco_scale).ceil();
                    let _ = super::mcp_pcb::pcb_edit(&target, "set_board_size", &json!({ "width_mm": nw, "height_mm": nh, "corner_radius_mm": 2.0 }));
                }
                let eco_gap = (courtyard_gap_mm + 0.09 * eco_tier as f64).min(0.75);
                let _ = super::mcp_pcb::pcb_edit(
                    &target,
                    "auto_place_board",
                    &json!({
                        "side_mode": resolved_side,
                        "density_mode": resolved_density,
                        "edge_margin_mm": edge_margin_mm,
                        "courtyard_gap_mm": eco_gap,
                        "grid_step_mm": 0.1,
                        "anneal_seeds": 1,
                        "apply": true,
                        "force_apply": true
                    }),
                );
                let d_eco = t_eco_p.elapsed().as_millis() as u64;
                super::pipeline_profiler::record_span(3, "eco_re_place", "rust_native", false, t_eco_p, Some(format!("eco_tier={} layers={}", eco_tier, active_cu_layers)));
                eco_place_ms = eco_place_ms.saturating_add(d_eco);
                placement_ms = placement_ms.saturating_add(d_eco);
                super::live_build_events::emit_board_snapshot_from_file(
                    app, "placement_refine", 4, "ECO Placement Updated", &target, false,
                );
            }
            emit_pipeline_stage(
                app,
                4,
                &format!("FastRoute {}L Autorouting (ECO {})", active_cu_layers, eco_tier),
            );
            let eco_passes = if mega_board { 20 } else if very_dense_board { 16 } else if eco_tier == 1 { 12 } else { 16 };
            let eco_timeout = if mega_board { 40 } else if very_dense_board { 30 } else if eco_tier == 1 { 20 } else { 26 };
            if let Ok(eco_res) = super::mcp_pcb::pcb_edit(
                &target,
                "autoroute",
                &json!({
                    "sch_path": root_sch_path.to_string_lossy(),
                    "engine": "fastroute",
                    "apply": true,
                    "best_effort_apply": true,
                    "skip_external_drc": true,
                    "skip_post_chamfer": true,
                    "skip_post_sync": true,
                    "max_passes": eco_passes,
                    "multi_start": 1,
                    "timeout_secs": eco_timeout
                }),
            ) {
                let eco_applied = eco_res.get("applied").and_then(|v| v.as_bool()).unwrap_or(false);
                if eco_applied {
                    let (ue, ve) = extract_congestion(&eco_res);
                    if !applied || ue <= prev_unrouted {
                        applied = true;
                        route_unrouted = ue;
                        route_fr_viol = ve;
                        if let Some(h) = eco_res.get("backprop_hint").and_then(|v| v.as_str()) {
                            last_hint = h.to_string();
                        }
                    } else if let Some(ref backup_bytes) = pre_eco_backup {
                        let _ = std::fs::write(&target, backup_bytes);
                        active_cu_layers = pre_eco_layers;
                    }
                } else if let Some(ref backup_bytes) = pre_eco_backup {
                    let _ = std::fs::write(&target, backup_bytes);
                    active_cu_layers = pre_eco_layers;
                }
            } else if let Some(ref backup_bytes) = pre_eco_backup {
                let _ = std::fs::write(&target, backup_bytes);
                active_cu_layers = pre_eco_layers;
            }
        }
        final_cu_layers = active_cu_layers;
        if let CopperLayersPreference::Explicit(req_layers) = layer_pref {
            if req_layers == 2 && (initial_congested || expanded_for_current_layers || route_unrouted > 0 || route_fr_viol > 0) {
                let reason = if route_unrouted > 0 {
                    format!("2-layer routing is congested ({} unrouted). Switch to 4 layers for cleaner routing.", route_unrouted)
                } else if expanded_for_current_layers {
                    "2-layer routing required board expansion due to congestion. Switch to 4 layers for a more compact board.".to_string()
                } else {
                    "2-layer routing encountered high trace congestion. Switching to 4 layers is recommended.".to_string()
                };
                layer_warning = Some(super::live_build_events::LayerCongestionWarning {
                    current_layers: 2,
                    recommended_layers: 4,
                    reason,
                    unrouted_count: route_unrouted,
                    violations_count: route_fr_viol,
                    expanded_for_current_layers,
                });
            }
        }
        let _ = route_fr_viol;
        if !applied {
            return Err(last_hint);
        }
        routing_ms = routing_ms.saturating_add((t_route_block.elapsed().as_millis() as u64).saturating_sub(eco_place_ms));
        // 3b. Unified single-parse IN-MEMORY copper polish: gloss -> 45-deg chamfer -> teardrops
        let t_polish_stage = Instant::now();
        if !incremental_copper_mode {
            emit_pipeline_stage(app, 5, "Copper Polish & Chamfer");
            if let Ok(pt) = super::native_router::run_in_memory_copper_polish(&target, 0.55) {
                let d = format!(
                    "gloss {}ms · chamfer {}ms · td {}ms",
                    pt.gloss_ms, pt.chamfer_ms, pt.teardrops_ms
                );
                super::pipeline_profiler::record_span(5, "copper_polish", "rust_native", false, t_polish_stage, Some(d.clone()));
                polish_detail_str = Some(d);
            }
        }
        polish_ms = t_polish_stage.elapsed().as_millis() as u64;
    }

    // 4. Empty-space GND copper flood (auto-detects GND net & stackup) + zone refill
    let t_flood_silk = Instant::now();
    emit_pipeline_stage(app, 6, "Ground Flood & Silkscreen");
    let t_flood = Instant::now();
    let has_copper_zones = if preserve_existing_layout {
        before_board
            .as_ref()
            .map(|b| b.zones.iter().any(|z| !z.is_keepout && z.net_id > 0))
            .unwrap_or(false)
    } else {
        // Fast O(N) string scan (<0.5ms) instead of redundant full S-expr AST + semantic model parse!
        std::fs::read_to_string(&target)
            .ok()
            .map(|raw| {
                let bytes = raw.as_bytes();
                raw.match_indices("(zone").any(|(idx, _)| {
                    if !bytes.get(idx + 5).is_some_and(|b| b.is_ascii_whitespace()) {
                        return false;
                    }
                    let chunk = &raw[idx + 5..];
                    let head = &chunk[..chunk.len().min(600)];
                    !head.contains("(keepout")
                        && head.contains("(net ")
                        && !head.contains("(net 0)")
                })
            })
            .unwrap_or(false)
    };
    // Stage 6 Parallel Execution: silkscreen depends ONLY on footprint bodies, pads, vias & Edge.Cuts
    // (NOT on GND pour polygons), so compute silkscreen in Rust CONCURRENTLY while Python pcbnew floods GND!
    let need_silk = !incremental_copper_mode || !incremental_changed_refs.is_empty();
    let pre_flood_raw = if need_silk {
        std::fs::read_to_string(&target).ok()
    } else {
        None
    };

    let (flood_res, precomputed_silk) = std::thread::scope(|scope| {
        let silk_handle = scope.spawn(|| {
            let raw_snap = pre_flood_raw.as_deref()?;
            let t_silk_bg = Instant::now();
            let ast_pre = crate::pcb::sexpr::parse_sexpr(raw_snap).ok()?;
            let board_pre = crate::pcb::model::PcbBoard::from_ast(&ast_pre).ok()?;
            let silk = crate::pcb::silkscreen_engine::auto_place_production_silkscreen_with_ast(
                &board_pre,
                Some(&ast_pre),
            );
            super::pipeline_profiler::record_span(
                6,
                "precompute_silkscreen_parallel",
                "rust_parallel",
                true,
                t_silk_bg,
                Some(format!("labels={}", silk.labels.len())),
            );
            Some(silk)
        });

        let f_res = if !has_copper_zones {
            let r = super::mcp_pcb::pcb_edit(
                &target,
                "pour_empty_space_gnd_flood",
                &json!({ "clearance_mm": 0.25, "stitch_vias": false }),
            );
            super::pipeline_profiler::record_span(6, "pour_empty_space_gnd_flood", "python_pcbnew", false, t_flood, None);
            r
        } else {
            let r = super::mcp_pcb::pcb_edit(&target, "fill_zones", &json!({}));
            super::pipeline_profiler::record_span(6, "fill_zones", "python_pcbnew", false, t_flood, None);
            r
        };
        let silk_opt = silk_handle.join().ok().flatten();
        (f_res, silk_opt)
    });
    flood_res?;
    // Post-flood connectivity guarantee: if any pin (including an isolated GND/power pad) is still
    // disconnected after Stage 6 copper pour, run a bounded pure-Rust A* rescue and refill zones.
    if let Ok(Some(resc)) = super::incremental_router::rescue_unrouted_airwires_on_board_file(&target, &target, 0.15) {
        if resc.routed_segments > 0 || resc.routed_vias > 0 {
            let _ = super::mcp_pcb::pcb_edit(&target, "fill_zones", &json!({}));
        }
    }
    let gnd_flood_ms = t_flood.elapsed().as_millis() as u64;

    // 5. Single-parse Stage 6 apply + Stage 7 model extraction (eliminates 2 redundant disk reads & AST parses!)
    let t_silk = Instant::now();
    let mut reused_final: Option<(String, crate::pcb::model::PcbBoard)> = None;
    if need_silk {
        if let Some(silk) = precomputed_silk {
            if let Ok(flooded_raw) = std::fs::read_to_string(&target) {
                if let Ok(mut flooded_ast) = crate::pcb::sexpr::parse_sexpr(&flooded_raw) {
                    if crate::pcb::silkscreen_engine::apply_silkscreen_to_ast_and_write(
                        &target,
                        &mut flooded_ast,
                        &silk,
                        false,
                    )
                    .is_ok()
                    {
                        if let Ok(final_board) = crate::pcb::model::PcbBoard::from_ast(&flooded_ast) {
                            let final_raw = flooded_ast.serialize_pretty(0);
                            reused_final = Some((final_raw, final_board));
                        }
                    } else {
                        let _ = super::mcp_pcb::pcb_edit(&target, "place_silkscreen_refs", &json!({}));
                    }
                } else {
                    let _ = super::mcp_pcb::pcb_edit(&target, "place_silkscreen_refs", &json!({}));
                }
            }
        } else {
            let _ = super::mcp_pcb::pcb_edit(&target, "place_silkscreen_refs", &json!({}));
        }
        super::pipeline_profiler::record_span(
            6,
            "apply_silkscreen_refs",
            "rust_native",
            false,
            t_silk,
            Some(format!("reused_ast={}", reused_final.is_some())),
        );
    }
    let silkscreen_ms = t_silk.elapsed().as_millis() as u64;
    flood_silk_ms = t_flood_silk.elapsed().as_millis() as u64;

    // 6. Stage 7: reuse already-parsed final board model (0ms!) and offload BOTH pcb.json + git VCS async!
    let t_save_stage = Instant::now();
    emit_pipeline_stage(app, 7, "Saving Board Model");
    let t_parse = Instant::now();
    let parsed_final = reused_final.or_else(|| {
        std::fs::read_to_string(&target).ok().and_then(|raw| {
            let ast = crate::pcb::sexpr::parse_sexpr(&raw).ok()?;
            let board = crate::pcb::model::PcbBoard::from_ast(&ast).ok()?;
            Some((raw, board))
        })
    });
    let parse_ms = t_parse.elapsed().as_millis() as u64;
    super::pipeline_profiler::record_span(7, "parse_final_board", "rust_native", false, t_parse, None);
    let (board_w, board_h, parts_cnt, nets_cnt) = if let Some((_, ref board)) = parsed_final {
        (
            board.board_width_mm(),
            board.board_height_mm(),
            board.footprints.len(),
            board.nets.len(),
        )
    } else {
        (0.0, 0.0, 0, 0)
    };
    let pcb_json_ms: u64 = 0;
    let vcs_root = project_root.to_path_buf();
    let bg_target = target.clone();
    let vcs_msg = if incremental_copper_mode {
        format!("Incremental layout & route ({} parts)", incremental_changed_refs.len())
    } else {
        "Auto layout & route completed".to_string()
    };
    // Offload pcb.json decompile + git VCS snapshot to a background thread so Stage 8 3D render starts immediately!
    let _ = std::thread::Builder::new()
        .name("ecad-pcbjson-vcs-bg".into())
        .spawn(move || {
            let t_bg_json = Instant::now();
            let _ = final_cu_layers;
        if let Some((raw, board)) = parsed_final {
                let _ = super::pcb_json::decompile_pcb_to_pcb_json_with_board(&bg_target, &raw, &board, Some("fastroute"));
            } else {
                let _ = super::pcb_json::decompile_pcb_to_pcb_json(&bg_target);
            }
            super::pipeline_profiler::record_span(7, "pcb_json_decompile_bg", "rust_parallel", true, t_bg_json, None);
            let t_bg_vcs = Instant::now();
            let _ = super::vcs::record_domain_snapshot(&vcs_root, super::vcs::EcadVcsDomain::Pcb, &vcs_msg);
            super::pipeline_profiler::record_span(7, "vcs_snapshot_bg", "rust_parallel", true, t_bg_vcs, None);
        });
    save_ms = t_save_stage.elapsed().as_millis() as u64;
    let total_ms = t_pipeline_start.elapsed().as_millis() as u64;
    let fmt_sub = |ms: u64| -> String {
        if ms >= 1000 { format!("{:.1}s", ms as f64 / 1000.0) } else { format!("{}ms", ms) }
    };
    let timings_payload = super::live_build_events::PcbPipelineTimings {
        placement_ms,
        routing_ms,
        total_ms,
        eco_retries,
        board_width_mm: board_w,
        board_height_mm: board_h,
        parts_count: parts_cnt,
        nets_count: nets_cnt,
        copper_layers: final_cu_layers,
        layer_warning,
        stages: vec![
            super::live_build_events::PipelineStageTiming { stage: 1, label: "Sync Schematic & Footprints".into(), duration_ms: sync_ms, detail: None },
            super::live_build_events::PipelineStageTiming { stage: 2, label: "Size Board Outline".into(), duration_ms: sizing_ms, detail: None },
            super::live_build_events::PipelineStageTiming { stage: 3, label: "Auto-Place Components".into(), duration_ms: placement_ms, detail: if eco_retries > 0 { Some(format!("{} ECO", eco_retries)) } else { None } },
            super::live_build_events::PipelineStageTiming { stage: 4, label: "FastRoute Autorouting".into(), duration_ms: routing_ms, detail: if eco_retries > 0 { Some(format!("{} retries", eco_retries)) } else { None } },
            super::live_build_events::PipelineStageTiming { stage: 5, label: "Copper Polish & Chamfer".into(), duration_ms: polish_ms, detail: polish_detail_str },
            super::live_build_events::PipelineStageTiming { stage: 6, label: "Ground Flood & Silkscreen".into(), duration_ms: flood_silk_ms, detail: Some(format!("flood {} · silk {}", fmt_sub(gnd_flood_ms), fmt_sub(silkscreen_ms))) },
            super::live_build_events::PipelineStageTiming { stage: 7, label: "Save Board & VCS".into(), duration_ms: save_ms, detail: Some(format!("parse {} · pcb.json {} · vcs bg", fmt_sub(parse_ms), fmt_sub(pcb_json_ms))) },
        ],
    };
    let sum_1_7_ms = sync_ms + sizing_ms + placement_ms + routing_ms + polish_ms + flood_silk_ms + save_ms;
    let gap_1_7_ms = total_ms.saturating_sub(sum_1_7_ms);
    eprintln!(
        "[AutoLayout][Report] Total={:.2}s | Sum(1-7)={:.2}s (gap={}ms) | S1 Sync={:.2}s | S2 Size={:.2}s | S3 Place={:.2}s | S4 Route={:.2}s | S5 Polish={:.2}s | S6 Flood+Silk={:.2}s | S7 Save={:.2}s | Board={:.1}x{:.1}mm {}P/{}N ECO={}",
        total_ms as f64 / 1000.0,
        sum_1_7_ms as f64 / 1000.0,
        gap_1_7_ms,
        sync_ms as f64 / 1000.0,
        sizing_ms as f64 / 1000.0,
        placement_ms as f64 / 1000.0,
        routing_ms as f64 / 1000.0,
        polish_ms as f64 / 1000.0,
        flood_silk_ms as f64 / 1000.0,
        save_ms as f64 / 1000.0,
        board_w, board_h, parts_cnt, nets_cnt, eco_retries
    );
    if let Ok(report_json) = serde_json::to_string_pretty(&timings_payload) {
        let _ = std::fs::write(project_root.join(".arc_auto_layout_timings.json"), report_json);
    }
    profile_guard.flushed = true;
    super::pipeline_profiler::flush_backend_profile(
        total_ms,
        board_w,
        board_h,
        parts_cnt,
        nets_cnt,
        eco_retries,
    );
    super::live_build_events::emit_timings_detailed(app, timings_payload);

    Ok(target.to_string_lossy().to_string())
}

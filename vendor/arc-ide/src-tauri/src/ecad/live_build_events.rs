//! Real-time 3D staged build telemetry for first-time PCB creation, placement, and FastRoute.
//! Emits actual board outlines, real placement-stage states, live FastRoute copper snapshots,
//! and exact wall-clock placement/routing/total timings over Tauri events with zero engine slowdown.

use std::cell::RefCell;
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use fr_engine::board::{ItemKind, RoutingBoard};
use fr_engine::pipeline::{LiveEvent, Observer};
use fr_engine::structure::Unit;
use serde::Serialize;
use tauri::{AppHandle, Emitter};

use crate::pcb::geometry::BoardGeometryEngine;
use crate::pcb::model::PcbSemanticModel;
use crate::pcb::placement_legalizer::PlacedState;
use crate::pcb::placement_rules::classify_footprint;

pub const LIVE_SCENE_EVENT: &str = "ecad-auto-layout-scene";
pub const LIVE_PROGRESS_EVENT: &str = "ecad-auto-layout-progress";
pub const LIVE_TIMINGS_EVENT: &str = "ecad-auto-layout-timings";
pub const PIPELINE_TOTAL_STAGES: u32 = 8;

#[derive(Debug, Clone, Serialize)]
pub struct LiveBoardRect {
    pub min_x: f64,
    pub min_y: f64,
    pub max_x: f64,
    pub max_y: f64,
    pub corner_radius: f64,
}

#[derive(Debug, Clone, Serialize)]
pub struct LiveFootprintItem {
    pub reference: String,
    pub x: f64,
    pub y: f64,
    pub origin_x: f64,
    pub origin_y: f64,
    pub rotation_deg: f64,
    pub width: f64,
    pub height: f64,
    pub body_height: f64,
    pub layer: String,
    pub cluster: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct LiveTraceItem {
    pub layer: String,
    pub width: f64,
    pub pts: Vec<[f64; 2]>,
}

#[derive(Debug, Clone, Serialize)]
pub struct LiveRouterStats {
    pub router_stage: String,
    pub pass_no: i32,
    pub done: usize,
    pub total: usize,
    pub incomplete: i32,
    pub violations: i32,
}

#[derive(Debug, Clone, Serialize)]
pub struct PcbLiveBuildSnapshot {
    pub phase: String,
    pub stage: u32,
    pub total_stages: u32,
    pub label: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub board: Option<LiveBoardRect>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub footprints: Option<Vec<LiveFootprintItem>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub traces: Option<Vec<LiveTraceItem>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub vias: Option<Vec<[f64; 2]>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub router_stats: Option<LiveRouterStats>,
}

#[derive(Debug, Clone, Serialize)]
pub struct PipelineStageTiming {
    pub stage: u32,
    pub label: String,
    pub duration_ms: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct LayerCongestionWarning {
    pub current_layers: usize,
    pub recommended_layers: usize,
    pub reason: String,
    pub unrouted_count: u64,
    pub violations_count: u64,
    pub expanded_for_current_layers: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct PcbPipelineTimings {
    pub placement_ms: u64,
    pub routing_ms: u64,
    pub total_ms: u64,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub stages: Vec<PipelineStageTiming>,
    #[serde(default)]
    pub eco_retries: u32,
    #[serde(default)]
    pub board_width_mm: f64,
    #[serde(default)]
    pub board_height_mm: f64,
    #[serde(default)]
    pub parts_count: usize,
    #[serde(default)]
    pub nets_count: usize,
    #[serde(default)]
    pub copper_layers: usize,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub layer_warning: Option<LayerCongestionWarning>,
}

#[derive(Debug, Clone, Serialize)]
struct ProgressPayload {
    stage: u32,
    total_stages: u32,
    label: String,
}

thread_local! {
    static ACTIVE_APP_HANDLE: RefCell<Option<AppHandle>> = const { RefCell::new(None) };
}

static LAST_LIVE_BOARD_STATE: Mutex<(Option<LiveBoardRect>, Option<Vec<LiveFootprintItem>>)> =
    Mutex::new((None, None));

pub struct LiveBuildScope {
    prev: Option<AppHandle>,
}

impl LiveBuildScope {
    pub fn enter(app: Option<&AppHandle>) -> Self {
        let prev = ACTIVE_APP_HANDLE.with(|cell| cell.replace(app.cloned()));
        Self { prev }
    }
}

impl Drop for LiveBuildScope {
    fn drop(&mut self) {
        let prev = self.prev.take();
        ACTIVE_APP_HANDLE.with(|cell| { cell.replace(prev); });
    }
}

pub fn current_app_handle() -> Option<AppHandle> {
    ACTIVE_APP_HANDLE.with(|cell| cell.borrow().clone())
}

pub fn emit_progress(app: Option<&AppHandle>, stage: u32, label: &str) {
    if let Some(handle) = app {
        let _ = handle.emit(LIVE_PROGRESS_EVENT, ProgressPayload {
            stage,
            total_stages: PIPELINE_TOTAL_STAGES,
            label: label.to_string(),
        });
    }
}

pub fn emit_timings(app: Option<&AppHandle>, placement_ms: u64, routing_ms: u64, total_ms: u64) {
    emit_timings_detailed(app, PcbPipelineTimings {
        placement_ms,
        routing_ms,
        total_ms,
        stages: Vec::new(),
        eco_retries: 0,
        board_width_mm: 0.0,
        board_height_mm: 0.0,
        parts_count: 0,
        nets_count: 0,
        copper_layers: 2,
        layer_warning: None,
    });
}

pub fn emit_timings_detailed(app: Option<&AppHandle>, payload: PcbPipelineTimings) {
    if let Some(handle) = app {
        let _ = handle.emit(LIVE_TIMINGS_EVENT, payload);
    }
}

fn board_rect_from_model(model: &PcbSemanticModel) -> LiveBoardRect {
    let geom = BoardGeometryEngine::audit_board_outline(model);
    let bb = geom.bounding_box;
    if bb.width() > 2.0 && bb.height() > 2.0 {
        LiveBoardRect { min_x: bb.min_x, min_y: bb.min_y, max_x: bb.max_x, max_y: bb.max_y, corner_radius: 2.0 }
    } else {
        LiveBoardRect {
            min_x: 0.0,
            min_y: 0.0,
            max_x: model.board_width_mm().max(30.0),
            max_y: model.board_height_mm().max(24.0),
            corner_radius: 2.0,
        }
    }
}

fn rotated_body_center(x: f64, y: f64, rot_cw_deg: f64, ox: f64, oy: f64) -> (f64, f64) {
    if ox.abs() < 1e-6 && oy.abs() < 1e-6 { return (x, y); }
    let (s, c) = rot_cw_deg.to_radians().sin_cos();
    (x + ox * c - oy * s, y + ox * s + oy * c)
}

fn estimate_body_height_mm(cluster: &str, w: f64, h: f64, raw_h: f64) -> f64 {
    if raw_h > 0.25 && raw_h < 30.0 { return raw_h; }
    let max_dim = w.max(h);
    match cluster {
        "EdgeConnector" => (max_dim * 0.45).clamp(2.8, 7.5),
        "RfWirelessModule" => 3.2,
        "CoreDigitalMcu" => 1.6,
        "UserButton" => 2.2,
        "MechanicalLocked" => 0.2,
        "PowerRegulation" => 1.8,
        "ClockCrystal" => 1.1,
        "IndicatorLed" => 0.9,
        _ => if max_dim > 8.0 { 2.2 } else { 0.85 },
    }
}

fn make_live_fp(fp: &crate::pcb::model::FootprintSemantic, x: f64, y: f64, rot: f64, layer: &str, cluster: String) -> LiveFootprintItem {
    let w = if fp.body_width > 0.35 { fp.body_width } else { fp.courtyard_width.max(1.2) };
    let h = if fp.body_length > 0.35 { fp.body_length } else { fp.courtyard_length.max(1.2) };
    let ox = if fp.body_width > 0.35 { fp.body_offset_x } else { fp.courtyard_offset_x };
    let oy = if fp.body_length > 0.35 { fp.body_offset_y } else { fp.courtyard_offset_y };
    let (cx, cy) = rotated_body_center(x, y, rot, ox, oy);
    LiveFootprintItem {
        reference: fp.reference.clone(),
        x: cx,
        y: cy,
        origin_x: x,
        origin_y: y,
        // LiveFootprintItem.rotation_deg uses KiCad CCW degrees to match PcbFootprintMeta.rotation
        // and Three.js +Y rotation across all 3D viewers/animators (internal `rot` is Y-down CW).
        rotation_deg: (-rot).rem_euclid(360.0),
        width: w,
        height: h,
        body_height: estimate_body_height_mm(&cluster, w, h, fp.body_height),
        layer: layer.to_string(),
        cluster,
    }
}

/// Emits a real board/footprint/copper snapshot parsed directly from `pcb_path`.
pub fn emit_board_snapshot_from_file(
    app: Option<&AppHandle>,
    phase: &str,
    stage: u32,
    label: &str,
    pcb_path: &Path,
    include_traces: bool,
) {
    let Some(handle) = app else { return };
    let Ok(raw) = std::fs::read_to_string(pcb_path) else { return };
    let Ok(ast) = crate::pcb::sexpr::parse_sexpr(&raw) else { return };
    let Ok(model) = PcbSemanticModel::from_ast(&ast) else { return };

    let footprints: Vec<LiveFootprintItem> = model
        .footprints
        .iter()
        .map(|fp| {
            // `fp.rotation` in PcbSemanticModel is KiCad CCW degrees, whereas `make_live_fp`
            // expects Y-down CW degrees (matching `PlacedState.rot`).
            let rot_cw = (-fp.rotation).rem_euclid(360.0);
            make_live_fp(fp, fp.x, fp.y, rot_cw, &fp.layer, format!("{:?}", classify_footprint(fp)))
        })
        .collect();

    let (traces, vias) = if include_traces {
        let tr = model.segments.iter().take(2500).map(|s| LiveTraceItem {
            layer: s.layer.clone(),
            width: s.width.max(0.12),
            pts: vec![[s.start.x, s.start.y], [s.end.x, s.end.y]],
        }).collect();
        let vs = model.vias.iter().take(600).map(|v| [v.pos.x, v.pos.y]).collect();
        (Some(tr), Some(vs))
    } else {
        (None, None)
    };

    let board_rect = board_rect_from_model(&model);
    if let Ok(mut st) = LAST_LIVE_BOARD_STATE.lock() {
        *st = (Some(board_rect.clone()), Some(footprints.clone()));
    }
    let _ = handle.emit(LIVE_SCENE_EVENT, PcbLiveBuildSnapshot {
        phase: phase.to_string(),
        stage,
        total_stages: PIPELINE_TOTAL_STAGES,
        label: label.to_string(),
        board: Some(board_rect),
        footprints: Some(footprints),
        traces,
        vias,
        router_stats: None,
    });
}

/// Called directly from `DeterministicPlacer::compute_placement_with_options` at each real phase.
pub(crate) fn emit_placement_state_snapshot(
    phase: &str,
    label: &str,
    model: &PcbSemanticModel,
    states: &[PlacedState],
) {
    let Some(handle) = current_app_handle() else { return };
    let footprints: Vec<LiveFootprintItem> = states
        .iter()
        .filter_map(|st| {
            let fp = model.footprints.get(st.fp_idx)?;
            Some(make_live_fp(fp, st.x, st.y, st.rot, &st.layer, format!("{:?}", st.cluster)))
        })
        .collect();

    emit_progress(Some(&handle), 3, label);
    let board_rect = board_rect_from_model(model);
    if let Ok(mut st) = LAST_LIVE_BOARD_STATE.lock() {
        *st = (Some(board_rect.clone()), Some(footprints.clone()));
    }
    let _ = handle.emit(LIVE_SCENE_EVENT, PcbLiveBuildSnapshot {
        phase: phase.to_string(),
        stage: 3,
        total_stages: PIPELINE_TOTAL_STAGES,
        label: label.to_string(),
        board: Some(board_rect),
        footprints: Some(footprints),
        traces: None,
        vias: None,
        router_stats: None,
    });
}

fn extract_fastroute_copper(board: &RoutingBoard) -> (Vec<LiveTraceItem>, Vec<[f64; 2]>) {
    let ct = &board.communication.coordinate_transform;
    let res = board.communication.resolution.max(1) as f64;
    let unit = board.communication.unit;
    let negate_y = board.communication.host_cad_is_kicad();
    let to_mm = |p: [f64; 2]| -> [f64; 2] {
        let x = Unit::scale(p[0], unit, Unit::Mm);
        let y_raw = Unit::scale(p[1], unit, Unit::Mm);
        [x, if negate_y { -y_raw } else { y_raw }]
    };

    let mut traces = Vec::new();
    let mut vias = Vec::new();
    for key in board.get_items() {
        let it = board.item(key);
        match &it.kind {
            ItemKind::Trace(t) if traces.len() < 1200 => {
                let layer_name = board.layer_structure.layers
                    .get(t.layer() as usize)
                    .map(|l| l.name.clone())
                    .unwrap_or_else(|| "F.Cu".to_string());
                let dsn_w = ct.board_to_dsn((2 * t.half_width()) as f64);
                let width_mm = Unit::scale(dsn_w, unit, Unit::Mm).clamp(0.12, 3.0);
                let corners = t.polyline().corners();
                if corners.len() >= 2 {
                    let pts = corners.iter().map(|c| to_mm(ct.board_to_dsn_point(&c.to_float()))).collect();
                    traces.push(LiveTraceItem { layer: layer_name, width: width_mm, pts });
                }
            }
            ItemKind::Via(_) if vias.len() < 600 => {
                let center = it.center(board).to_float();
                vias.push(to_mm(ct.board_to_dsn_point(&center)));
            }
            _ => {}
        }
    }
    (traces, vias)
}

/// Builds a thread-safe `fr_engine::pipeline::Observer` when a live build scope is active.
pub fn current_fastroute_observer() -> Option<Observer> {
    let handle = current_app_handle()?;
    let last_scene_emit = Arc::new(Mutex::new(Instant::now() - Duration::from_secs(1)));
    let last_progress_emit = Arc::new(Mutex::new(Instant::now() - Duration::from_secs(1)));
    let current_stage = Arc::new(Mutex::new("FastRoute".to_string()));

    let cb: Observer = Arc::new(move |board: &RoutingBoard, event: &LiveEvent| {
        let (is_boundary, label, stats) = match *event {
            LiveEvent::Stage(name) => {
                let pretty = match name {
                    "fanout" => "FastRoute · Fanout",
                    "autorouter" => "FastRoute · Autorouting",
                    "multi-start" => "FastRoute · Multi-Start",
                    "atomic-repair" => "FastRoute · Atomic Repair",
                    "optimizer" => "FastRoute · Optimizer",
                    other => other,
                };
                if let Ok(mut s) = current_stage.lock() { *s = pretty.to_string(); }
                (true, pretty.to_string(), LiveRouterStats {
                    router_stage: pretty.to_string(), pass_no: 0, done: 0, total: 0, incomplete: -1, violations: 0,
                })
            }
            LiveEvent::Fanout { pass_no, done, total, .. } => {
                let stg = current_stage.lock().map(|s| s.clone()).unwrap_or_else(|_| "FastRoute · Fanout".to_string());
                (false, format!("FastRoute · Fanout ({}/{})", done.max(0), total.max(0)), LiveRouterStats {
                    router_stage: stg, pass_no, done: done.max(0) as usize, total: total.max(0) as usize, incomplete: -1, violations: 0,
                })
            }
            LiveEvent::Connection { pass_no, done, total, .. } => {
                let stg = current_stage.lock().map(|s| s.clone()).unwrap_or_else(|_| "FastRoute · Autorouting".to_string());
                (false, format!("FastRoute · Pass {} ({}/{})", pass_no, done, total), LiveRouterStats {
                    router_stage: stg, pass_no, done, total, incomplete: -1, violations: 0,
                })
            }
            LiveEvent::RouterPass { pass_no, incomplete, violations, .. } => {
                let lbl = if incomplete == 0 {
                    format!("FastRoute · Pass {} (All Routed)", pass_no)
                } else {
                    format!("FastRoute · Pass {} ({} Left)", pass_no, incomplete)
                };
                (true, lbl, LiveRouterStats {
                    router_stage: "FastRoute · Autorouting".to_string(), pass_no, done: 0, total: 0, incomplete, violations,
                })
            }
            LiveEvent::OptimizerPass { pass_no, incomplete, violations, .. } => (
                true,
                format!("FastRoute · Optimizer Pass {}", pass_no),
                LiveRouterStats {
                    router_stage: "FastRoute · Optimizer".to_string(), pass_no, done: 0, total: 0, incomplete, violations,
                },
            ),
        };

        let should_emit_scene = if is_boundary {
            if let Ok(mut prev) = last_scene_emit.lock() { *prev = Instant::now(); }
            if let Ok(mut prev) = last_progress_emit.lock() { *prev = Instant::now(); }
            true
        } else {
            let scene_due = last_scene_emit
                .lock()
                .map(|mut prev| {
                    if prev.elapsed() >= Duration::from_millis(1200) {
                        *prev = Instant::now();
                        true
                    } else {
                        false
                    }
                })
                .unwrap_or(false);
            if !scene_due {
                let prog_due = last_progress_emit
                    .lock()
                    .map(|mut prev| {
                        if prev.elapsed() >= Duration::from_millis(300) {
                            *prev = Instant::now();
                            true
                        } else {
                            false
                        }
                    })
                    .unwrap_or(false);
                if prog_due {
                    emit_progress(Some(&handle), 4, &label);
                }
                return;
            }
            if let Ok(mut prev) = last_progress_emit.lock() { *prev = Instant::now(); }
            true
        };
        let _ = should_emit_scene;

        let (traces, vias) = extract_fastroute_copper(board);
        let (cached_board, cached_fps) = LAST_LIVE_BOARD_STATE
            .lock()
            .map(|st| (st.0.clone(), if is_boundary { st.1.clone() } else { None }))
            .unwrap_or((None, None));
        emit_progress(Some(&handle), 4, &label);
        let _ = handle.emit(LIVE_SCENE_EVENT, PcbLiveBuildSnapshot {
            phase: if is_boundary { "routing_stage" } else { "routing_pass" }.to_string(),
            stage: 4,
            total_stages: PIPELINE_TOTAL_STAGES,
            label,
            board: cached_board,
            footprints: cached_fps,
            traces: Some(traces),
            vias: Some(vias),
            router_stats: Some(stats),
        });
    });

    Some(cb)
}

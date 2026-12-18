//! In-process FastRoute autorouter bridge (uses embedded `crates/fr-*` directly, zero subprocesses).
//! Single authoritative routing engine for both full-board `autoroute` and selective/single-net `route_net`.

use std::collections::HashSet;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use fr_engine::board::{TimeLimitMode, TimeLimitPolicy};
use fr_engine::datastructures::StopToken;
use fr_engine::ids::{FixedState, NetNo};
use fr_engine::pipeline::{self, OptimizerMode, PipelineContext};
use fr_settings::{
    available_processors, headless_merger, CliSettings, DsnFileSettings, EnvironmentSettings,
};
use serde::Serialize;

#[derive(Debug, Clone, Serialize)]
pub struct FastRouteRunStats {
    pub elapsed_ms: u128,
    pub layers: usize,
    pub components: usize,
    pub nets: usize,
    pub unrouted: usize,
    pub violations: usize,
    pub multi_start_requested: usize,
}

/// Locks non-selected / excluded nets in-process so FastRoute's autorouter and optimizer
/// route only the target nets while preserving all existing copper on untouched nets.
fn canonical_net_key(s: &str) -> String {
    s.trim().trim_start_matches('/').to_ascii_uppercase()
}

fn apply_net_selection_filter(
    board: &mut fr_engine::board::RoutingBoard,
    route_nets: &[String],
    exclude_nets: &[String],
) {
    if route_nets.is_empty() && exclude_nets.is_empty() {
        return;
    }
    let include_set: HashSet<String> = route_nets
        .iter()
        .map(|s| canonical_net_key(s))
        .filter(|s| !s.is_empty())
        .collect();
    let exclude_set: HashSet<String> = exclude_nets
        .iter()
        .map(|s| canonical_net_key(s))
        .filter(|s| !s.is_empty())
        .collect();

    if include_set.is_empty() && exclude_set.is_empty() {
        return;
    }

    let max_net = board.rules.nets.max_net_number();
    let mut ignored_net_nos: HashSet<NetNo> = HashSet::new();
    let mut active_net_nos: HashSet<NetNo> = HashSet::new();
    for n in 1..=max_net {
        if let Some(net) = board.rules.nets.get(n) {
            let nu = canonical_net_key(&net.name);
            let skip = (!include_set.is_empty() && !include_set.contains(&nu))
                || exclude_set.contains(&nu);
            if skip {
                ignored_net_nos.insert(n);
            } else {
                active_net_nos.insert(n);
            }
        }
    }
    if ignored_net_nos.is_empty() && active_net_nos.is_empty() {
        return;
    }

    if !ignored_net_nos.is_empty() {
        let layer_structure = board.layer_structure.clone();
        let rules = board.rules_mut();
        let frozen_cls = rules
            .net_classes
            .append("__arc_frozen_nets__", &layer_structure, true);
        rules.net_classes[frozen_cls].set_shove_fixed(true);
        rules.net_classes[frozen_cls].set_pull_tight(false);
        rules.net_classes[frozen_cls].is_ignored_by_autorouter = true;

        for &net_no in &ignored_net_nos {
            if let Some(net) = rules.nets.get_mut(net_no) {
                net.set_class(frozen_cls);
            }
        }
    }

    for key in board.get_items() {
        let (lock_frozen, unlock_active) = {
            let it = board.item(key);
            if it.is_trace() || it.is_via() {
                let is_ignored = it.net_numbers().iter().any(|n| ignored_net_nos.contains(n));
                let is_active = it.net_numbers().iter().any(|n| active_net_nos.contains(n));
                (is_ignored, !is_ignored && is_active)
            } else {
                (false, false)
            }
        };
        if lock_frozen {
            board.item_mut(key).set_fixed_state(FixedState::UserFixed);
        } else if unlock_active {
            board.item_mut(key).set_fixed_state(FixedState::Unfixed);
        }
    }
}

/// Returns true only when the board actually contains a true area-array BGA package
/// (>= 49 SMD pins with interior pins strictly inside the outer perimeter ring).
/// Perimeter-pin SMD packages (QFN, LQFP, SOIC, TSSOP, modules) route 5-10x faster directly
/// in the multi-threaded autorouter without running the single-threaded fanout pre-stage.
fn board_has_bga_array_package(board: &fr_engine::board::RoutingBoard) -> bool {
    let mut pins_by_comp: std::collections::HashMap<i32, Vec<(f64, f64)>> =
        std::collections::HashMap::new();
    for key in board.get_smd_pins() {
        let it = board.item(key);
        let comp = it.component_no();
        if comp > 0 && it.net_count() > 0 {
            let c = it.center(board).to_float();
            pins_by_comp.entry(comp).or_default().push((c.x, c.y));
        }
    }
    for pts in pins_by_comp.values() {
        if pts.len() < 49 {
            continue;
        }
        let mut min_x = f64::INFINITY;
        let mut max_x = f64::NEG_INFINITY;
        let mut min_y = f64::INFINITY;
        let mut max_y = f64::NEG_INFINITY;
        for &(x, y) in pts {
            min_x = min_x.min(x);
            max_x = max_x.max(x);
            min_y = min_y.min(y);
            max_y = max_y.max(y);
        }
        let span_x = (max_x - min_x).max(1.0);
        let span_y = (max_y - min_y).max(1.0);
        let margin_x = span_x / 6.0;
        let margin_y = span_y / 6.0;
        let interior = pts
            .iter()
            .filter(|&&(x, y)| {
                x > min_x + margin_x
                    && x < max_x - margin_x
                    && y > min_y + margin_y
                    && y < max_y - margin_y
            })
            .count();
        if interior >= 8 {
            return true;
        }
    }
    false
}

/// Runs the embedded FastRoute engine in-process on `dsn_path` and writes Specctra `ses_path`.
pub fn run_fastroute_inprocess(
    dsn_path: &Path,
    ses_path: &Path,
    passes: u32,
    multi_start: usize,
    threads: usize,
    max_time_sec: u64,
    route_nets: &[String],
    exclude_nets: &[String],
    optimize: bool,
) -> Result<FastRouteRunStats, String> {
    let t_start = Instant::now();
    let data = std::fs::read(dsn_path)
        .map_err(|e| format!("Failed to read DSN {}: {}", dsn_path.display(), e))?;
    let dsn = fr_dsn::Dsn::parse(&data)
        .map_err(|e| format!("Failed to parse DSN {}: {}", dsn_path.display(), e))?;

    let layers_count = dsn.structure.layers.len();
    let components_count: usize = dsn.placement.iter().map(|c| c.places.len()).sum();
    let nets_count = dsn.network.nets.len();
    let effective_multi_start = multi_start.max(1);

    let mut cli_args = vec![
        "-mp".to_string(),
        passes.max(1).to_string(),
        format!("--router.autorouter.max_threads={}", threads.max(1)),
        format!("--router.optimizer.max_threads={}", threads.max(1)),
    ];
    if !route_nets.is_empty() || !exclude_nets.is_empty() {
        cli_args.push("--router.autorouter.ignore_net_classes=__ARC_FROZEN,__arc_frozen_nets__".to_string());
    }
    if !optimize {
        cli_args.push("--router.optimizer.enabled=false".to_string());
    }
    if effective_multi_start > 1 {
        cli_args.push(format!("--multi-start={}", effective_multi_start));
    }
    let cli = CliSettings::parse(&cli_args);
    let env = EnvironmentSettings::from_process_env();
    let procs = available_processors();
    let dsn_settings = DsnFileSettings::from_dsn(&dsn);
    let mut settings = headless_merger(&cli, &env, Some(&dsn_settings), None, procs).merge(procs);
    // Never allow FastRoute neck-down or minimum trace width below 150um (0.15mm > 0.127mm fab limit LINT_009)
    if settings.get_neck_width_um() < 150.0 {
        settings.neck_width_um = Some(150.0);
    }
    if settings.get_min_trace_width_um() < 150.0 {
        settings.min_trace_width_um = Some(150.0);
    }

    let mut board = fr_io::post_load::load_from_specctra_dsn(&data, &mut settings)
        .map_err(|e| format!("Failed to load DSN into FastRoute board: {:?}", e))?;
    let _ = fr_io::network::extend_class_pair_clearances(&mut board, &dsn);
    let _ = fr_io::post_load::prepare_for_routing(&mut board, &mut settings, None);
    // Disable single-threaded fanout on non-BGA boards so perimeter SMD packages (QFN/LQFP/SOIC)
    // go straight into the multi-threaded autorouter instead of burning the routing budget in fanout.
    if board_has_bga_array_package(&board) {
        let fanout_secs = (max_time_sec / 6).clamp(2, 4);
        settings.fanout.enabled = Some(true);
        settings.fanout.max_passes = Some(2);
        settings.fanout.max_milliseconds_per_pin = Some(250);
        settings.fanout.min_escape_length_mm = Some(0.35);
        settings.fanout.max_escape_length_mm = Some(3.0);
        settings.fanout.timeout_string = Some(format!("00:00:{:02}", fanout_secs));
    } else {
        settings.fanout.enabled = Some(false);
    }
    // Unlock B.Cu & inner signal layers on ALL multi-layer boards (including 2L!):
    // remove the excessive outer/solder-side penalty on B.Cu, balance preferred/undesired costs,
    // and cap via costs so dense 2L boards freely route across both F.Cu and B.Cu instead of
    // gridlocking on F.Cu alone.
    if layers_count > 1 {
        if let (Some(pref), Some(undesired)) = (
            settings.scoring.preferred_direction_trace_cost.as_mut(),
            settings.scoring.undesired_direction_trace_cost.as_mut(),
        ) {
            let n = pref.len().min(undesired.len());
            if n == 2 {
                pref[0] = 1.0;
                pref[1] = 1.0;
            } else if n > 2 {
                pref[0] = 1.12;
                pref[n - 1] = 1.0;
                for i in 1..(n - 1) {
                    pref[i] = 1.0;
                }
            }
            for i in 0..n {
                undesired[i] = (pref[i] + 0.35).min(undesired[i]);
            }
        }
        let max_via = if layers_count == 2 { 22 } else { 28 };
        if settings.get_via_costs() > max_via {
            settings.set_via_costs(max_via);
        }
        settings.populate_effective_layer_costs();
    }
    let _ = board.keep_wiring_inside_outline();
    pipeline::deferred_post_load_processing(&mut board);
    board.fallback_vias_own_class = true;
    board.set_overlap_contacts(true);
    apply_net_selection_filter(&mut board, route_nets, exclude_nets);
    let _ = board.mark_stitching_vias();
    let _ = board.bridge_trace_ends_to_drill_centers();

    let fired = Arc::new(AtomicBool::new(false));
    board.time_limits = TimeLimitPolicy {
        mode: TimeLimitMode::WallClock,
        fired: Some(fired),
    };

    let stop = StopToken::new();
    let done_flag = Arc::new(AtomicBool::new(false));
    if max_time_sec > 0 {
        let stop_timer = stop.clone();
        let done_timer = done_flag.clone();
        std::thread::spawn(move || {
            let t0 = Instant::now();
            // Reserve tail seconds for post-loop atomic pin-escape repair so global passes
            // never starve surgical repair when hitting the wall budget.
            let repair_reserve = if max_time_sec >= 24 {
                10
            } else if max_time_sec >= 14 {
                7
            } else if max_time_sec >= 8 {
                4
            } else {
                0
            };
            let autoroute_deadline = t0 + Duration::from_secs(max_time_sec.saturating_sub(repair_reserve));
            let hard_deadline = t0 + Duration::from_secs(max_time_sec.saturating_add(4));
            let mut soft_sent = false;
            while Instant::now() < hard_deadline {
                if done_timer.load(Ordering::Relaxed) {
                    return;
                }
                if !soft_sent && repair_reserve > 0 && Instant::now() >= autoroute_deadline {
                    stop_timer.request_stop_autorouter();
                    soft_sent = true;
                }
                std::thread::sleep(Duration::from_millis(150));
            }
            if !done_timer.load(Ordering::Relaxed) {
                stop_timer.request_stop();
            }
        });
    }

    let opt_threads = threads.max(1);
    let ctx = PipelineContext {
        stop: stop.clone(),
        wall_clock_limits: true,
        optimizer_mode: if opt_threads > 1 {
            OptimizerMode::Parallel { threads: opt_threads }
        } else {
            OptimizerMode::JavaCompat
        },
        enhancements: true,
        multi_start: effective_multi_start,
        checkpoint: None,
        observer: super::live_build_events::current_fastroute_observer(),
    };

    pipeline::run_pipeline(&mut board, &mut settings, &ctx);
    done_flag.store(true, Ordering::Relaxed);

    let total_incomplete = fr_engine::pipeline::stats::incomplete_count(&board, None);
    let ignored_incomplete = fr_engine::pipeline::stats::ignored_incomplete_count(&board);
    let unrouted = (total_incomplete - ignored_incomplete).max(0) as usize;
    let violations = fr_engine::drc::all_clearance_violations(&board).len();

    let design_name = dsn_path
        .file_stem()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_else(|| dsn.name.clone());
    let bytes = fr_io::ses_writer::ses_bytes(&board, &design_name);
    let tmp = ses_path.with_extension("ses.tmp");
    std::fs::write(&tmp, &bytes).map_err(|e| format!("Failed to write SES tmp: {}", e))?;
    std::fs::rename(&tmp, ses_path).map_err(|e| format!("Failed to rename SES: {}", e))?;

    Ok(FastRouteRunStats {
        elapsed_ms: t_start.elapsed().as_millis(),
        layers: layers_count,
        components: components_count,
        nets: nets_count,
        unrouted,
        violations,
        multi_start_requested: effective_multi_start,
    })
}

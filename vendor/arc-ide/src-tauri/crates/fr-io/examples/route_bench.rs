//! Release benchmark for the embedded FastRoute (`fr-engine`) router.
//! Usage: cargo run --release -p fr-io --example route_bench -- <board1.dsn> [board2.dsn ...]
use std::sync::atomic::AtomicBool;
use std::sync::Arc;
use std::time::Instant;

use fr_engine::board::{TimeLimitMode, TimeLimitPolicy};
use fr_engine::pipeline::{self, OptimizerMode, PipelineContext};
use fr_engine::datastructures::StopToken;
use fr_settings::{available_processors, headless_merger, CliSettings, DsnFileSettings, EnvironmentSettings};

fn bench_dsn(path: &std::path::Path) {
    let t0 = Instant::now();
    let data = std::fs::read(path).expect("read dsn");
    let dsn = fr_dsn::Dsn::parse(&data).expect("parse dsn");
    let layers = dsn.structure.layers.len();
    let comps: usize = dsn.placement.iter().map(|c| c.places.len()).sum();
    let nets = dsn.network.nets.len();

    let procs = available_processors();
    let cli = CliSettings::parse(&[
        "-mp".to_string(),
        "4".to_string(),
        format!("--router.autorouter.max_threads={}", procs),
        format!("--router.optimizer.max_threads={}", procs),
    ]);
    let env = EnvironmentSettings::from_process_env();
    let dsn_settings = DsnFileSettings::from_dsn(&dsn);
    let mut settings = headless_merger(&cli, &env, Some(&dsn_settings), None, procs).merge(procs);

    let mut board = fr_io::post_load::load_from_specctra_dsn(&data, &mut settings).expect("load board");
    let _ = fr_io::network::extend_class_pair_clearances(&mut board, &dsn);
    let _ = fr_io::post_load::prepare_for_routing(&mut board, &mut settings, None);
    let _ = board.keep_wiring_inside_outline();
    pipeline::deferred_post_load_processing(&mut board);
    board.fallback_vias_own_class = true;
    board.set_overlap_contacts(true);
    let _ = board.mark_stitching_vias();
    let _ = board.bridge_trace_ends_to_drill_centers();

    board.time_limits = TimeLimitPolicy {
        mode: TimeLimitMode::WallClock,
        fired: Some(Arc::new(AtomicBool::new(false))),
    };

    let ctx = PipelineContext {
        stop: StopToken::new(),
        wall_clock_limits: true,
        optimizer_mode: if procs > 1 {
            OptimizerMode::Parallel { threads: procs.max(1) as usize }
        } else {
            OptimizerMode::JavaCompat
        },
        enhancements: true,
        multi_start: 1,
        checkpoint: None,
        observer: None,
    };

    let t_route = Instant::now();
    pipeline::run_pipeline(&mut board, &mut settings, &ctx);
    let route_ms = t_route.elapsed().as_secs_f64() * 1000.0;
    let total_ms = t0.elapsed().as_secs_f64() * 1000.0;

    let total_inc = fr_engine::pipeline::stats::incomplete_count(&board, None);
    let ign_inc = fr_engine::pipeline::stats::ignored_incomplete_count(&board);
    let unrouted = (total_inc - ign_inc).max(0);
    let violations = fr_engine::drc::all_clearance_violations(&board).len();

    let name = path.file_name().unwrap().to_string_lossy();
    println!(
        "{name} | comps={comps} | layers={layers} | nets={nets} | route_ms={route_ms:.1} | total_ms={total_ms:.1} | unrouted={unrouted} | violations={violations}"
    );
}

fn main() {
    for arg in std::env::args().skip(1) {
        bench_dsn(std::path::Path::new(&arg));
    }
}

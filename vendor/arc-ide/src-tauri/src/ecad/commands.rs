//! Tauri IPC commands for ARC IDE's native KiCad ECAD subsystem.

use super::install::{
    check_all_dependencies, detect_kicad_installations, install_kicad_windows, load_user_config,
    save_user_config, DependencyReport, KiCadInstallation,
};
use super::jobs::{complete_job_err, complete_job_ok, create_job, EcadJobStatus};
use super::mcp_bridge::{prepare_kicad_mcp_env, KiCadMcpEnvSpec};
use super::native_router::{check_autorouter_status, AutorouterStatus};
use super::project::{discover_project, extract_netlist, EcadNetlistData, EcadProjectInfo};
use super::render::{
    render_pcb_2d_svg_with_options, render_pcb_glb_with_options, render_schematic_svg_with_options,
    try_cached_pcb_2d_svg, try_cached_pcb_3d_glb, try_cached_schematic_svg, EcadRenderResult,
};
use super::engineering::{
    calculate_power_envelope, evaluate_schematic_gate, generate_kicad_dru, write_kicad_dru_atomic,
    GateDecision, PowerEnvelopeInput, PowerEnvelopeSizing,
};
use super::sch_ast::{get_schematic_ast, inspect_schematic, ParsedSchematicAst, SchematicSummary};
use super::validation::{run_drc, run_erc, EcadValidationReport};
use super::watcher::start_watching_project;
use super::EcadState;
use std::path::Path;
use tauri::{command, AppHandle, State};

async fn resolve_active_install(state: &EcadState) -> Result<KiCadInstallation, String> {
    if let Some(cached) = state.cached_install.lock().await.clone() {
        if Path::new(&cached.kicad_cli_path).is_file() {
            return Ok(cached);
        }
    }
    let installs = tokio::task::spawn_blocking(detect_kicad_installations)
        .await
        .map_err(|e| e.to_string())?;
    let first = installs
        .into_iter()
        .next()
        .ok_or_else(|| "KiCad CLI was not detected. Enable Pico setup in Settings to install.".to_string())?;
    *state.cached_install.lock().await = Some(first.clone());
    Ok(first)
}

#[command]
pub async fn ecad_check_dependencies(state: State<'_, EcadState>) -> Result<DependencyReport, String> {
    let report = tokio::task::spawn_blocking(check_all_dependencies)
        .await
        .map_err(|e| e.to_string())?;
    if let Some(ref k) = report.kicad {
        *state.cached_install.lock().await = Some(k.clone());
    }
    Ok(report)
}

#[command]
pub async fn ecad_detect_kicad(state: State<'_, EcadState>) -> Result<Vec<KiCadInstallation>, String> {
    let installs = tokio::task::spawn_blocking(detect_kicad_installations)
        .await
        .map_err(|e| e.to_string())?;
    if let Some(first) = installs.first() {
        *state.cached_install.lock().await = Some(first.clone());
    }
    Ok(installs)
}

#[command]
pub async fn ecad_set_kicad_path(
    state: State<'_, EcadState>,
    cli_path: String,
) -> Result<DependencyReport, String> {
    let mut cfg = load_user_config();
    cfg.custom_kicad_cli_path = if cli_path.trim().is_empty() {
        None
    } else {
        Some(cli_path.trim().to_string())
    };
    save_user_config(&cfg)?;
    *state.cached_install.lock().await = None;
    ecad_check_dependencies(state).await
}

#[command]
pub async fn ecad_install_kicad(
    app: AppHandle,
    state: State<'_, EcadState>,
    slim_no_3d_models: Option<bool>,
) -> Result<DependencyReport, String> {
    let report = install_kicad_windows(&app, slim_no_3d_models.unwrap_or(false)).await?;
    if let Some(ref k) = report.kicad {
        *state.cached_install.lock().await = Some(k.clone());
    }
    Ok(report)
}

#[command]
pub async fn ecad_prepare_kicad_mcp_env() -> Result<KiCadMcpEnvSpec, String> {
    tokio::task::spawn_blocking(prepare_kicad_mcp_env)
        .await
        .map_err(|e| e.to_string())?
}

#[command]
pub async fn ecad_check_autorouter() -> Result<AutorouterStatus, String> {
    tokio::task::spawn_blocking(check_autorouter_status)
        .await
        .map_err(|e| e.to_string())
}

#[command]
pub async fn ecad_open_project(
    app: AppHandle,
    state: State<'_, EcadState>,
    path: String,
    refresh_only: Option<bool>,
) -> Result<EcadProjectInfo, String> {
    let p_clone = path.clone();
    let info = tokio::task::spawn_blocking(move || discover_project(Path::new(&p_clone)))
        .await
        .map_err(|e| e.to_string())??;

    if refresh_only.unwrap_or(false) {
        return Ok(info);
    }

    // Auto-extract existing `.kicad_sch` into `kicad.json` (or initialize starter `kicad.json`)
    let sync_target = info
        .root_sch_path
        .clone()
        .unwrap_or_else(|| info.project_root.clone());
    let project_name_hint = info.name.clone();
    let sync_reg = state.kicad_json_sync.clone();
    let _ = tokio::task::spawn_blocking(move || {
        let _ = super::kicad_json::ensure_kicad_json_for_path(
            Path::new(&sync_target),
            Some(&project_name_hint),
            &sync_reg,
        );
    })
    .await;

    // Reuse active OS file watcher if already watching the exact same project root
    let mut guard = state.watcher.lock().await;
    let already_watching = guard.as_ref().is_some_and(|w| {
        let a = std::fs::canonicalize(&w.project_root)
            .unwrap_or_else(|_| std::path::PathBuf::from(&w.project_root));
        let b = std::fs::canonicalize(&info.project_root)
            .unwrap_or_else(|_| std::path::PathBuf::from(&info.project_root));
        a == b
    });
    if !already_watching {
        let watcher_handle = start_watching_project(
            app,
            Path::new(&info.project_root),
            state.kicad_json_sync.clone(),
            state.cached_install.clone(),
        )?;
        if let Some(prev) = guard.take() {
            let _ = prev.stop_tx.send(true);
        }
        *guard = Some(watcher_handle);
    }

    Ok(info)
}

#[command]
pub async fn ecad_stop_watch_project(state: State<'_, EcadState>) -> Result<(), String> {
    let mut guard = state.watcher.lock().await;
    if let Some(prev) = guard.take() {
        let _ = prev.stop_tx.send(true);
    }
    Ok(())
}

#[command]
pub async fn ecad_open_in_kicad(
    state: State<'_, EcadState>,
    path: String,
    target: Option<String>,
) -> Result<(), String> {
    let install = resolve_active_install(&state)
        .await
        .map_err(|_| "KiCad not found or not installed on this system.".to_string())?;

    let cli_dir = Path::new(&install.kicad_cli_path)
        .parent()
        .ok_or_else(|| "KiCad installation directory not found.".to_string())?;

    #[cfg(target_os = "windows")]
    let preferred_exe = match target.as_deref() {
        Some("schematic") => "eeschema.exe",
        Some("pcb") | Some("3d") => "pcbnew.exe",
        _ => "kicad.exe",
    };

    #[cfg(not(target_os = "windows"))]
    let preferred_exe = match target.as_deref() {
        Some("schematic") => "eeschema",
        Some("pcb") | Some("3d") => "pcbnew",
        _ => "kicad",
    };

    let target_file = cli_dir.join(preferred_exe);
    let run_exe = if target_file.is_file() {
        target_file
    } else {
        #[cfg(target_os = "windows")]
        let fallback = cli_dir.join("kicad.exe");
        #[cfg(not(target_os = "windows"))]
        let fallback = cli_dir.join("kicad");
        if fallback.is_file() {
            fallback
        } else {
            return Err("KiCad not found or not installed on this system.".to_string());
        }
    };

    std::process::Command::new(&run_exe)
        .arg(&path)
        .spawn()
        .map_err(|e| format!("Failed launching KiCad ({}): {}", run_exe.display(), e))?;

    Ok(())
}

#[command]
pub async fn ecad_render_schematic(
    app: AppHandle,
    state: State<'_, EcadState>,
    project_root: String,
    root_sch_path: String,
    sheets: Vec<String>,
    theme: Option<String>,
    exclude_drawing_sheet: Option<bool>,
    force: Option<bool>,
) -> Result<EcadRenderResult, String> {
    let install_opt = resolve_active_install(&state).await.ok();
    let eds = exclude_drawing_sheet.unwrap_or(false);
    let frc = force.unwrap_or(false);

    if let Some(ref install) = install_opt {
        if !frc {
            let ver = install.version.clone();
            let pr = project_root.clone();
            let rsch = root_sch_path.clone();
            let sh = sheets.clone();
            let th = theme.clone();
            if let Ok(Ok(Some(hit))) = tokio::task::spawn_blocking(move || {
                try_cached_schematic_svg(&ver, Path::new(&pr), Path::new(&rsch), &sh, th.as_deref(), eds, true)
            })
            .await
            {
                return Ok(hit);
            }
        }
    }

    let job = create_job(&state.jobs, &app, "sch_svg", &root_sch_path, "");
    let result = if let Some(install) = install_opt {
        let _permit = state
            .cli_semaphore
            .acquire()
            .await
            .map_err(|e| e.to_string())?;
        render_schematic_svg_with_options(
            &install.kicad_cli_path,
            &install.version,
            Path::new(&project_root),
            Path::new(&root_sch_path),
            &sheets,
            theme.as_deref(),
            eds,
            true,
            frc,
        )
        .await
    } else {
        let pr = project_root.clone();
        let rsch = root_sch_path.clone();
        let sh = sheets.clone();
        let th = theme.clone();
        tokio::task::spawn_blocking(move || {
            super::native_standalone::svg_render::render_schematic_svg_native(
                Path::new(&pr),
                Path::new(&rsch),
                &sh,
                th.as_deref(),
                eds,
                true,
                frc,
            )
        })
        .await
        .map_err(|e| e.to_string())?
    };

    match &result {
        Ok(r) => { let _ = complete_job_ok(&state.jobs, &app, &job.job_id, r.artifact_paths.clone()); }
        Err(e) => { let _ = complete_job_err(&state.jobs, &app, &job.job_id, e.clone()); }
    }
    result
}

#[command]
pub async fn ecad_render_pcb_2d(
    app: AppHandle,
    state: State<'_, EcadState>,
    project_root: String,
    pcb_path: String,
    layers: Vec<String>,
    mirror: Option<bool>,
    theme: Option<String>,
    force: Option<bool>,
) -> Result<EcadRenderResult, String> {
    let install_opt = resolve_active_install(&state).await.ok();
    let mir = mirror.unwrap_or(false);
    let frc = force.unwrap_or(false);

    if let Some(ref install) = install_opt {
        if !frc {
            let ver = install.version.clone();
            let pr = project_root.clone();
            let pp = pcb_path.clone();
            let ly = layers.clone();
            let th = theme.clone();
            if let Ok(Ok(Some(hit))) = tokio::task::spawn_blocking(move || {
                try_cached_pcb_2d_svg(&ver, Path::new(&pr), Path::new(&pp), &ly, mir, th.as_deref())
            })
            .await
            {
                return Ok(hit);
            }
        }
    }

    let job = create_job(&state.jobs, &app, "pcb_svg", &pcb_path, "");
    let result = if let Some(install) = install_opt {
        let _permit = state
            .cli_semaphore
            .acquire()
            .await
            .map_err(|e| e.to_string())?;
        render_pcb_2d_svg_with_options(
            &install.kicad_cli_path,
            &install.version,
            Path::new(&project_root),
            Path::new(&pcb_path),
            &layers,
            mir,
            theme.as_deref(),
            frc,
        )
        .await
    } else {
        let pr = project_root.clone();
        let pp = pcb_path.clone();
        let ly = layers.clone();
        let th = theme.clone();
        tokio::task::spawn_blocking(move || {
            super::native_standalone::svg_render::render_pcb_2d_svg_native(
                Path::new(&pr),
                Path::new(&pp),
                &ly,
                mir,
                th.as_deref(),
                frc,
            )
        })
        .await
        .map_err(|e| e.to_string())?
    };

    match &result {
        Ok(r) => { let _ = complete_job_ok(&state.jobs, &app, &job.job_id, r.artifact_paths.clone()); }
        Err(e) => { let _ = complete_job_err(&state.jobs, &app, &job.job_id, e.clone()); }
    }
    result
}

#[command]
pub async fn ecad_render_pcb_3d(
    app: AppHandle,
    state: State<'_, EcadState>,
    project_root: String,
    pcb_path: String,
    force: Option<bool>,
) -> Result<EcadRenderResult, String> {
    let install_opt = resolve_active_install(&state).await.ok();
    let cli_path = install_opt
        .as_ref()
        .map(|i| i.kicad_cli_path.as_str())
        .unwrap_or("")
        .to_string();
    let ver = install_opt
        .as_ref()
        .map(|i| i.version.as_str())
        .unwrap_or("native-v1")
        .to_string();

    if !force.unwrap_or(false) {
        let ver_c = ver.clone();
        let pr = project_root.clone();
        let pp = pcb_path.clone();
        if let Ok(Ok(Some(hit))) = tokio::task::spawn_blocking(move || {
            try_cached_pcb_3d_glb(&ver_c, Path::new(&pr), Path::new(&pp))
        })
        .await
        {
            if let Some(first_glb) = hit.artifact_paths.first().cloned() {
                tokio::task::spawn_blocking(move || {
                    let _ = read_ecad_binary_cached(Path::new(&first_glb));
                });
            }
            return Ok(hit);
        }
    }

    let job = create_job(&state.jobs, &app, "pcb_glb", &pcb_path, "");
    let _permit = if !cli_path.is_empty() {
        Some(state.cli_semaphore.acquire().await.map_err(|e| e.to_string())?)
    } else {
        None
    };

    let result = render_pcb_glb_with_options(
        &cli_path,
        &ver,
        Path::new(&project_root),
        Path::new(&pcb_path),
        force.unwrap_or(false),
    )
    .await;
    match &result {
        Ok(r) => {
            if let Some(warm_glb_path) = r.artifact_paths.first().cloned() {
                tokio::task::spawn_blocking(move || {
                    let _ = read_ecad_binary_cached(Path::new(&warm_glb_path));
                });
            }
            complete_job_ok(&state.jobs, &app, &job.job_id, r.artifact_paths.clone());
        }
        Err(e) => {
            let _ = complete_job_err(&state.jobs, &app, &job.job_id, e.clone());
        }
    }
    result
}

#[command]
pub async fn ecad_get_components_and_nets(
    state: State<'_, EcadState>,
    project_root: String,
    root_sch_path: String,
) -> Result<EcadNetlistData, String> {
    if let Ok(install) = resolve_active_install(&state).await {
        let _permit = state
            .cli_semaphore
            .acquire()
            .await
            .map_err(|e| e.to_string())?;
        let cache_dir = super::cache::project_cache_dir(Path::new(&project_root))?;
        let xml_path = cache_dir.join("netlist_latest.xml");
        if let Ok(nl) = extract_netlist(&install.kicad_cli_path, Path::new(&root_sch_path), &xml_path).await {
            return Ok(nl);
        }
    }
    tokio::task::spawn_blocking(move || {
        super::native_standalone::netlist_erc::extract_netlist_native(Path::new(&root_sch_path))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[command]
pub async fn ecad_get_schematic_ast(
    sch_path: String,
) -> Result<ParsedSchematicAst, String> {
    tokio::task::spawn_blocking(move || {
        get_schematic_ast(Path::new(&sch_path))
    })
    .await
    .map_err(|e| e.to_string())?
}

fn aggregate_hierarchical_root_summary(root_path: &Path, mut root: SchematicSummary) -> SchematicSummary {
    if !root.components.is_empty() || root.wire_count > 0 {
        return root;
    }
    let Some(parent) = root_path.parent() else {
        return root;
    };
    let Ok(info) = super::project::discover_project(parent) else {
        return root;
    };
    if info.sheets.len() <= 1 {
        return root;
    }
    let is_root = info
        .root_sch_path
        .as_deref()
        .is_some_and(|rp| Path::new(rp) == root_path)
        || info.sheets.first().is_some_and(|first| Path::new(first) == root_path);
    if !is_root {
        return root;
    }
    let mut min_x = f64::INFINITY;
    let mut min_y = f64::INFINITY;
    let mut max_x = f64::NEG_INFINITY;
    let mut max_y = f64::NEG_INFINITY;
    for sheet_str in &info.sheets {
        let sp = Path::new(sheet_str);
        if sp == root_path || !sp.is_file() {
            continue;
        }
        let Ok(child) = inspect_schematic(sp) else {
            continue;
        };
        root.component_count += child.component_count;
        root.wire_count += child.wire_count;
        root.label_count += child.label_count;
        root.junction_count += child.junction_count;
        root.no_connect_count += child.no_connect_count;
        root.components.extend(child.components);
        let b = child.layout.bounds_mm;
        if b[2] > b[0] || b[3] > b[1] {
            min_x = min_x.min(b[0]);
            min_y = min_y.min(b[1]);
            max_x = max_x.max(b[2]);
            max_y = max_y.max(b[3]);
        }
        root.health.unannotated_refs.extend(child.health.unannotated_refs);
        root.health.floating_pins_count += child.health.floating_pins_count;
        root.health.floating_pins.extend(child.health.floating_pins);
        root.health.dangling_wires_count += child.health.dangling_wires_count;
        root.health.dangling_wires.extend(child.health.dangling_wires);
        root.health.single_pin_labels_count += child.health.single_pin_labels_count;
        root.health.single_pin_labels.extend(child.health.single_pin_labels);
        root.health.overlapping_components.extend(child.health.overlapping_components);
        root.health.power_rail_shorts.extend(child.health.power_rail_shorts);
        root.health.safety_and_rail_errors.extend(child.health.safety_and_rail_errors);
        root.health.electrical_warnings.extend(child.health.electrical_warnings);
    }
    if min_x.is_finite() && max_x.is_finite() {
        root.layout.bounds_mm = [min_x, min_y, max_x, max_y];
    }
    root
}

#[command]
pub async fn ecad_inspect_schematic(
    sch_path: String,
) -> Result<SchematicSummary, String> {
    tokio::task::spawn_blocking(move || {
        let p = Path::new(&sch_path);
        let root = inspect_schematic(p)?;
        Ok(aggregate_hierarchical_root_summary(p, root))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[command]
pub async fn ecad_run_erc(
    app: AppHandle,
    state: State<'_, EcadState>,
    project_root: String,
    sch_path: String,
) -> Result<EcadValidationReport, String> {
    let job = create_job(&state.jobs, &app, "erc", &sch_path, "");
    let pr = project_root.clone();
    let sp = sch_path.clone();
    let result = tokio::task::spawn_blocking(move || {
        super::native_standalone::netlist_erc::run_erc_native(Path::new(&pr), Path::new(&sp))
    })
    .await
    .map_err(|e| e.to_string())?;
    let report = match result {
        Ok(report) => report,
        Err(error) => {
            complete_job_err(&state.jobs, &app, &job.job_id, error.clone());
            return Err(error);
        }
    };
    complete_job_ok(&state.jobs, &app, &job.job_id, vec![report.raw_report_path.clone()]);
    Ok(report)
}

#[command]
pub async fn ecad_run_drc(
    app: AppHandle,
    state: State<'_, EcadState>,
    project_root: String,
    pcb_path: String,
    schematic_parity: Option<bool>,
) -> Result<EcadValidationReport, String> {
    let job = create_job(&state.jobs, &app, "drc", &pcb_path, "");
    let pr = project_root.clone();
    let pp = pcb_path.clone();
    let parity = schematic_parity.unwrap_or(true);
    let result = tokio::task::spawn_blocking(move || {
        super::native_standalone::drc::run_drc_native(Path::new(&pr), Path::new(&pp), parity)
    })
    .await
    .map_err(|e| e.to_string())?;
    let report = match result {
        Ok(report) => report,
        Err(error) => {
            complete_job_err(&state.jobs, &app, &job.job_id, error.clone());
            return Err(error);
        }
    };
    complete_job_ok(&state.jobs, &app, &job.job_id, vec![report.raw_report_path.clone()]);
    Ok(report)
}

#[command]
pub async fn ecad_get_job_status(
    state: State<'_, EcadState>,
    job_id: String,
) -> Result<Option<EcadJobStatus>, String> {
    Ok(state.jobs.get(&job_id).map(|entry| entry.clone()))
}

fn validate_ecad_artifact_path(path: &Path, expected_ext: &str) -> Result<std::path::PathBuf, String> {
    let canonical = std::fs::canonicalize(path)
        .map_err(|e| format!("Artifact unavailable ({}): {}", path.display(), e))?;
    let ext_ok = canonical
        .extension()
        .and_then(|s| s.to_str())
        .map(|s| s.eq_ignore_ascii_case(expected_ext))
        .unwrap_or(false);
    if !ext_ok || !canonical.is_file() {
        return Err(format!("Invalid ECAD {} artifact path: {}", expected_ext, path.display()));
    }
    Ok(canonical)
}

static ECAD_TEXT_RAM_CACHE: once_cell::sync::Lazy<std::sync::Mutex<EcadBinaryRamCache>> =
    once_cell::sync::Lazy::new(|| std::sync::Mutex::new(EcadBinaryRamCache::new(32 * 1024 * 1024)));

fn read_ecad_text_cached(canonical: &Path) -> Option<String> {
    let meta = std::fs::metadata(canonical).ok()?;
    let size = meta.len();
    let mtime_ms = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
    if let Ok(mut cache) = ECAD_TEXT_RAM_CACHE.lock() {
        if let Some(hit) = cache.get_if_fresh(canonical, size, mtime_ms) {
            if let Ok(s) = String::from_utf8(hit) {
                return Some(s);
            }
        }
    }
    let text = std::fs::read_to_string(canonical).ok()?;
    if let Ok(mut cache) = ECAD_TEXT_RAM_CACHE.lock() {
        cache.put(canonical.to_path_buf(), size, mtime_ms, text.as_bytes().to_vec());
    }
    Some(text)
}

fn read_ecad_text_files_parallel(paths: Vec<String>, required_ext: &str) -> Vec<Option<String>> {
    let total = paths.len();
    if total == 0 {
        return Vec::new();
    }
    if total <= 2 {
        return paths
            .into_iter()
            .map(|raw| {
                let p = validate_ecad_artifact_path(Path::new(&raw), required_ext).ok()?;
                read_ecad_text_cached(&p)
            })
            .collect();
    }
    let workers = total.min(8);
    let chunk_size = (total + workers - 1) / workers;
    let mut results: Vec<Option<String>> = vec![None; total];
    std::thread::scope(|scope| {
        let mut handles = Vec::with_capacity(workers);
        for (chunk_idx, chunk) in paths.chunks(chunk_size).enumerate() {
            let offset = chunk_idx * chunk_size;
            let ext = required_ext;
            handles.push(scope.spawn(move || {
                chunk
                    .iter()
                    .enumerate()
                    .map(|(i, raw)| {
                        let val = validate_ecad_artifact_path(Path::new(raw), ext)
                            .ok()
                            .and_then(|p| read_ecad_text_cached(&p));
                        (offset + i, val)
                    })
                    .collect::<Vec<_>>()
            }));
        }
        for handle in handles {
            if let Ok(entries) = handle.join() {
                for (idx, val) in entries {
                    results[idx] = val;
                }
            }
        }
    });
    results
}

#[command]
pub async fn ecad_read_svg_files(paths: Vec<String>) -> Result<Vec<Option<String>>, String> {
    tokio::task::spawn_blocking(move || read_ecad_text_files_parallel(paths, "svg"))
        .await
        .map_err(|e| e.to_string())
}

#[command]
pub async fn ecad_read_sch_files(paths: Vec<String>) -> Result<Vec<Option<String>>, String> {
    tokio::task::spawn_blocking(move || read_ecad_text_files_parallel(paths, "kicad_sch"))
        .await
        .map_err(|e| e.to_string())
}

struct CachedBinaryEntry {
    size: u64,
    mtime_ms: u64,
    last_used_seq: u64,
    bytes: Vec<u8>,
}

struct EcadBinaryRamCache {
    max_bytes: usize,
    total_bytes: usize,
    seq: u64,
    entries: std::collections::HashMap<std::path::PathBuf, CachedBinaryEntry>,
}

impl EcadBinaryRamCache {
    fn new(max_bytes: usize) -> Self {
        Self {
            max_bytes,
            total_bytes: 0,
            seq: 0,
            entries: std::collections::HashMap::new(),
        }
    }

    fn get_if_fresh(&mut self, canonical: &Path, size: u64, mtime_ms: u64) -> Option<Vec<u8>> {
        self.seq = self.seq.wrapping_add(1);
        let seq = self.seq;
        if let Some(entry) = self.entries.get_mut(canonical) {
            if entry.size == size && entry.mtime_ms == mtime_ms {
                entry.last_used_seq = seq;
                return Some(entry.bytes.clone());
            }
        }
        None
    }

    fn put(&mut self, canonical: std::path::PathBuf, size: u64, mtime_ms: u64, bytes: Vec<u8>) {
        let len = bytes.len();
        if len > self.max_bytes {
            return;
        }
        if let Some(old) = self.entries.remove(&canonical) {
            self.total_bytes = self.total_bytes.saturating_sub(old.bytes.len());
        }
        while self.total_bytes + len > self.max_bytes && !self.entries.is_empty() {
            let lru_key = self
                .entries
                .iter()
                .min_by_key(|(_, e)| e.last_used_seq)
                .map(|(k, _)| k.clone());
            if let Some(k) = lru_key {
                if let Some(removed) = self.entries.remove(&k) {
                    self.total_bytes = self.total_bytes.saturating_sub(removed.bytes.len());
                }
            } else {
                break;
            }
        }
        self.seq = self.seq.wrapping_add(1);
        self.total_bytes += len;
        self.entries.insert(
            canonical,
            CachedBinaryEntry {
                size,
                mtime_ms,
                last_used_seq: self.seq,
                bytes,
            },
        );
    }
}

static ECAD_BINARY_RAM_CACHE: once_cell::sync::Lazy<std::sync::Mutex<EcadBinaryRamCache>> =
    once_cell::sync::Lazy::new(|| std::sync::Mutex::new(EcadBinaryRamCache::new(96 * 1024 * 1024)));

fn read_ecad_binary_cached(canonical: &Path) -> Result<Vec<u8>, String> {
    let meta = std::fs::metadata(canonical)
        .map_err(|e| format!("Failed stating ECAD binary {}: {}", canonical.display(), e))?;
    let size = meta.len();
    let mtime_ms = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);

    if let Ok(mut cache) = ECAD_BINARY_RAM_CACHE.lock() {
        if let Some(hit) = cache.get_if_fresh(canonical, size, mtime_ms) {
            return Ok(hit);
        }
    }

    let bytes = std::fs::read(canonical)
        .map_err(|e| format!("Failed reading ECAD binary {}: {}", canonical.display(), e))?;
    if let Ok(mut cache) = ECAD_BINARY_RAM_CACHE.lock() {
        cache.put(canonical.to_path_buf(), size, mtime_ms, bytes.clone());
    }
    Ok(bytes)
}

#[command]
pub async fn ecad_read_binary_file(path: String) -> Result<tauri::ipc::Response, String> {
    let bytes = tokio::task::spawn_blocking(move || {
        let canonical = validate_ecad_artifact_path(Path::new(&path), "glb")
            .or_else(|_| validate_ecad_artifact_path(Path::new(&path), "gltf"))?;
        read_ecad_binary_cached(&canonical)
    })
    .await
    .map_err(|e| e.to_string())??;
    Ok(tauri::ipc::Response::new(bytes))
}

fn copy_dir_all(src: &Path, dst: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(dst)?;
    for entry in std::fs::read_dir(src)? {
        let entry = entry?;
        let file_type = entry.file_type()?;
        if file_type.is_dir() {
            copy_dir_all(&entry.path(), &dst.join(entry.file_name()))?;
        } else {
            std::fs::copy(entry.path(), dst.join(entry.file_name()))?;
        }
    }
    Ok(())
}

#[command]
pub async fn ecad_load_sample_project(
    app: AppHandle,
    sample_name: Option<String>,
) -> Result<String, String> {
    use tauri::Manager;
    let name = sample_name.unwrap_or_else(|| "StickHub".to_string());
    let pro_file_name = format!("{}.kicad_pro", name);

    let mut candidates: Vec<std::path::PathBuf> = Vec::new();

    // 1. Dev / current working directory candidates
    candidates.push(std::path::PathBuf::from("examples").join(&name).join(&pro_file_name));
    candidates.push(std::path::PathBuf::from("../examples").join(&name).join(&pro_file_name));
    candidates.push(std::path::PathBuf::from("c:/work/arc-ide/examples").join(&name).join(&pro_file_name));

    // 2. Tauri resource directory (installed app bundle)
    if let Ok(res_dir) = app.path().resource_dir() {
        candidates.push(res_dir.join("examples").join(&name).join(&pro_file_name));
        candidates.push(res_dir.join("_up_").join("examples").join(&name).join(&pro_file_name));
        candidates.push(res_dir.join(&name).join(&pro_file_name));
    }

    // 3. Executable parent directory (shipped with desktop binary)
    if let Ok(exe_path) = std::env::current_exe() {
        if let Some(exe_dir) = exe_path.parent() {
            candidates.push(exe_dir.join("examples").join(&name).join(&pro_file_name));
            candidates.push(exe_dir.join("resources").join("examples").join(&name).join(&pro_file_name));
            candidates.push(exe_dir.join("resources").join(&name).join(&pro_file_name));
        }
    }

    // 4. User ~/.arc directory
    if let Some(home) = dirs::home_dir() {
        candidates.push(home.join(".arc").join("examples").join(&name).join(&pro_file_name));
    }

    // 5. User %LOCALAPPDATA% directory
    if let Some(local_app) = dirs::data_local_dir() {
        candidates.push(local_app.join("arc-ide").join("examples").join(&name).join(&pro_file_name));
    }

    // If already exists in any candidate location, return it immediately
    for cand in candidates {
        if cand.is_file() {
            if let Ok(canonical) = std::fs::canonicalize(&cand) {
                return Ok(canonical.to_string_lossy().to_string());
            }
            return Ok(cand.to_string_lossy().to_string());
        }
    }

    // 6. Not found locally: download from Git repository into user ~/.arc/examples directory
    let target_dir = if let Some(home) = dirs::home_dir() {
        home.join(".arc").join("examples").join(&name)
    } else if let Some(local_app) = dirs::data_local_dir() {
        local_app.join("arc-ide").join("examples").join(&name)
    } else {
        std::path::PathBuf::from("examples").join(&name)
    };

    let _ = tokio::fs::create_dir_all(&target_dir).await;
    let final_pro_path = target_dir.join(&pro_file_name);

    let repo_url = "https://github.com/Jagadishpediredla/ard-ide.git";
    let temp_clone_dir = std::env::temp_dir().join(format!("arc_sample_{}_{}", name, std::process::id()));

    // Attempt shallow sparse clone via git CLI
    let git_clone_res = tokio::process::Command::new("git")
        .args(&[
            "clone",
            "--depth",
            "1",
            "--branch",
            "master",
            "--filter=blob:none",
            "--sparse",
            repo_url,
        ])
        .arg(&temp_clone_dir)
        .output()
        .await;

    if let Ok(output) = git_clone_res {
        if output.status.success() {
            let _ = tokio::process::Command::new("git")
                .current_dir(&temp_clone_dir)
                .args(&["sparse-checkout", "set", &format!("examples/{}", name)])
                .output()
                .await;

            let source_dir = temp_clone_dir.join("examples").join(&name);
            if source_dir.is_dir() {
                let _ = copy_dir_all(&source_dir, &target_dir);
            }
            let _ = tokio::fs::remove_dir_all(&temp_clone_dir).await;
        }
    }

    // If still missing, attempt full shallow clone
    if !final_pro_path.is_file() {
        let full_clone = tokio::process::Command::new("git")
            .args(&[
                "clone",
                "--depth",
                "1",
                "--branch",
                "master",
                repo_url,
            ])
            .arg(&temp_clone_dir)
            .output()
            .await;

        if let Ok(out) = full_clone {
            if out.status.success() {
                let source_dir = temp_clone_dir.join("examples").join(&name);
                if source_dir.is_dir() {
                    let _ = copy_dir_all(&source_dir, &target_dir);
                }
                let _ = tokio::fs::remove_dir_all(&temp_clone_dir).await;
            }
        }
    }

    if final_pro_path.is_file() {
        if let Ok(canonical) = std::fs::canonicalize(&final_pro_path) {
            return Ok(canonical.to_string_lossy().to_string());
        }
        return Ok(final_pro_path.to_string_lossy().to_string());
    }

    Err(format!(
        "Sample project '{}' was not found locally and could not be downloaded from repository.",
        name
    ))
}

#[command]
pub async fn ecad_calculate_power_envelope(
    input: PowerEnvelopeInput,
) -> Result<PowerEnvelopeSizing, String> {
    Ok(calculate_power_envelope(&input))
}

#[command]
pub async fn ecad_research_supporting_components(
    input: super::companion_research::ResearchRequirementsInput,
) -> Result<super::companion_research::ComponentResearchReport, String> {
    super::companion_research::research_supporting_components(&input)
}

#[command]
pub async fn ecad_generate_dfm_dru(
    profile: String,
    write_to_path: Option<String>,
    sch_path_for_gate: Option<String>,
) -> Result<serde_json::Value, String> {
    let dru = generate_kicad_dru(&profile);
    let written_path = if let Some(ref target) = write_to_path {
        if !target.trim().is_empty() {
            Some(write_kicad_dru_atomic(Path::new(target.trim()), &dru)?)
        } else {
            None
        }
    } else {
        None
    };
    let gate: Option<GateDecision> = if let Some(ref sp) = sch_path_for_gate {
        if !sp.trim().is_empty() {
            inspect_schematic(Path::new(sp.trim()))
                .ok()
                .map(|sum| evaluate_schematic_gate(&sum.health, 0))
        } else {
            None
        }
    } else {
        None
    };
    Ok(serde_json::json!({
        "profile": profile,
        "dru_content": dru,
        "written_path": written_path,
        "schematic_gate": gate,
    }))
}


#[command]
pub async fn ecad_plan_schematic_sheet(
    file: String,
    paper: Option<String>,
    title: Option<String>,
    blocks: Vec<super::sch_sheet_planner::SheetBlockRequest>,
) -> Result<super::sch_sheet_planner::SheetPlanResult, String> {
    super::sch_sheet_planner::plan_and_draw_sheet_blocks(
        Path::new(&file),
        paper.as_deref(),
        title.as_deref(),
        &blocks,
    )
}

#[command]
pub async fn ecad_build_schematic_block(
    state: State<'_, EcadState>,
    file: String,
    spec: super::sch_block_engine::BlockBuildSpec,
) -> Result<super::sch_block_engine::BlockBuildResult, String> {
    let install = resolve_active_install(&state).await?;
    let sym_dir = install
        .symbols_dir
        .ok_or_else(|| "KiCad official symbols directory not detected".to_string())?;
    super::sch_block_engine::build_functional_block(Path::new(&file), Path::new(&sym_dir), &spec)
}

#[command]
pub async fn ecad_apply_schematic_plan(
    state: State<'_, EcadState>,
    file: String,
    paper: Option<String>,
    title: Option<String>,
    blocks: Option<Vec<super::sch_block_engine::BlockBuildSpec>>,
    sheets: Option<Vec<super::sch_block_engine::HierarchicalSheetBuildSpec>>,
    compact_frames: Option<bool>,
    checks: Option<Vec<super::sch_block_engine::SchematicConnectionCheck>>,
) -> Result<Vec<super::sch_block_engine::BlockBuildResult>, String> {
    let install = resolve_active_install(&state).await?;
    let symbols = install.symbols_dir.ok_or("KiCad official symbols directory not detected")?;
    let opts = super::sch_block_engine::SchematicCompileOptions {
        paper,
        title,
        blocks: blocks.unwrap_or_default(),
        sheets: sheets.unwrap_or_default(),
        compact_frames: compact_frames.unwrap_or(false),
        checks: checks.unwrap_or_default(),
    };
    tokio::task::spawn_blocking(move || {
        super::sch_block_engine::compile_schematic_plan(
            Path::new(&file), Path::new(&symbols), &opts,
        )
    }).await.map_err(|err| err.to_string())?
}

#[command]
pub async fn ecad_optimize_schematic_labels(
    file: String,
) -> Result<super::sch_label_optimizer::LabelOptimizationResult, String> {
    super::sch_label_optimizer::optimize_schematic_labels(Path::new(&file))
}

#[command]
pub async fn ecad_edit_schematic_sexpr(
    state: State<'_, EcadState>,
    file: String,
    mode: String,
    edits: Option<Vec<super::sch_sexpr_edit::SchematicEdit>>,
    expected_revision: Option<String>,
    proposed_revision: Option<String>,
    undo_token: Option<String>,
    allow_net_changes: Option<bool>,
    reference: Option<String>,
) -> Result<serde_json::Value, String> {
    let file = Path::new(&file);
    let edits = edits.as_deref().unwrap_or_default();
    if mode == "apply" {
        let preview = super::sch_sexpr_edit::edit(file, "preview", edits, None, None, None)?;
        if preview["revision"].as_str() != expected_revision.as_deref() {
            return Err("The schematic changed after preview. Preview the edits again.".into());
        }
        if preview["proposed_revision"].as_str() != proposed_revision.as_deref() {
            return Err("These edits differ from the reviewed draft. Preview them again.".into());
        }
        let draft_txt = preview["draft"].as_str().ok_or("Missing draft snapshot.")?;
        lexpr::from_str(draft_txt)
            .map_err(|e| format!("Edited schematic S-expression syntax check failed: {}", e))?;
    }
    super::sch_sexpr_edit::edit(file, &mode, edits, expected_revision.as_deref(), undo_token.as_deref(), reference.as_deref())
}


#[tauri::command]
pub async fn ecad_plan_hierarchical_sheets(
    file: String,
    paper: Option<String>,
    title: Option<String>,
    sheets: Vec<super::sch_hierarchy::HierarchicalSheetSpec>,
) -> Result<super::sch_hierarchy::HierarchicalPlanResult, String> {
    tokio::task::spawn_blocking(move || {
        super::sch_hierarchy::plan_hierarchical_sheets(
            Path::new(&file),
            paper.as_deref(),
            title.as_deref(),
            &sheets,
        )
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn ecad_audit_hierarchical_sheets(
    file: String,
) -> Result<super::sch_hierarchy::HierarchicalParityReport, String> {
    tokio::task::spawn_blocking(move || {
        super::sch_hierarchy::audit_hierarchical_parity(Path::new(&file))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn ecad_inspect_snip_target(
    file: String,
    block: Option<String>,
    component_ref: Option<String>,
    surroundings_mm: Option<f64>,
) -> Result<super::sch_sheet_planner::SnipTargetResolution, String> {
    tokio::task::spawn_blocking(move || {
        super::sch_sheet_planner::inspect_snip_target(
            Path::new(&file),
            block.as_deref(),
            component_ref.as_deref(),
            surroundings_mm,
        )
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn ecad_nets_query_or_edit(
    params: serde_json::Value,
) -> Result<serde_json::Value, String> {
    tokio::task::spawn_blocking(move || {
        let cdn_dir = super::cdn_libs::resolve_symbols_dir_with_cdn();
        let sym_dir = if cdn_dir.is_dir() { Some(cdn_dir.as_path()) } else { None };
        super::net_ops::execute_ecad_nets(&params, sym_dir)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn ecad_create_pcb_from_schematic(
    app: AppHandle,
    project_root: String,
    root_sch_path: String,
    pcb_path: Option<String>,
    incremental: Option<bool>,
    sync_only: Option<bool>,
    side_mode: Option<String>,
    density_mode: Option<String>,
    copper_layers_mode: Option<String>,
) -> Result<String, String> {
    let inc = incremental.unwrap_or(false);
    let sync_only_flag = sync_only.unwrap_or(false);
    tokio::task::spawn_blocking(move || {
        super::pcb_auto_pipeline::run_full_pcb_auto_pipeline_with_options(
            Path::new(&project_root),
            Path::new(&root_sch_path),
            pcb_path,
            true,
            inc,
            sync_only_flag,
            side_mode.as_deref(),
            density_mode.as_deref(),
            copper_layers_mode.as_deref(),
            Some(&app),
        )
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn ecad_auto_layout_and_route(
    app: AppHandle,
    project_root: String,
    root_sch_path: String,
    pcb_path: Option<String>,
    resync_schematic: Option<bool>,
    incremental: Option<bool>,
    side_mode: Option<String>,
    density_mode: Option<String>,
    copper_layers_mode: Option<String>,
) -> Result<String, String> {
    let resync = resync_schematic.unwrap_or(false);
    let inc = incremental.unwrap_or(false);
    tokio::task::spawn_blocking(move || {
        super::pcb_auto_pipeline::run_full_pcb_auto_pipeline_with_options(
            Path::new(&project_root),
            Path::new(&root_sch_path),
            pcb_path,
            resync,
            inc,
            false,
            side_mode.as_deref(),
            density_mode.as_deref(),
            copper_layers_mode.as_deref(),
            Some(&app),
        )
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn ecad_get_pcb_engines() -> Result<super::native_router::PcbEngineSuiteStatus, String> {
    tokio::task::spawn_blocking(super::native_router::check_pcb_engines_status)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn ecad_decompile_pcb_json(
    pcb_path: String,
) -> Result<super::pcb_json::schema::PcbJsonDoc, String> {
    tokio::task::spawn_blocking(move || super::pcb_json::decompile_pcb_to_pcb_json(Path::new(&pcb_path)))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn ecad_lint_and_sync_pcb_json(
    json_path: String,
    auto_place: Option<bool>,
    autoroute: Option<bool>,
    run_verify: Option<bool>,
) -> Result<super::pcb_json::schema::PcbJsonSyncResult, String> {
    let ap = auto_place.unwrap_or(false);
    let ar = autoroute.unwrap_or(false);
    let rv = run_verify.unwrap_or(false);
    tokio::task::spawn_blocking(move || {
        let p = Path::new(&json_path);
        let res = super::pcb_json::lint_and_sync_pcb_json(p, ap, ar, rv)?;
        let proj_dir = if p.is_dir() { Some(p) } else { p.parent() };
        if let Some(dir) = proj_dir {
            let _ = super::vcs::record_domain_snapshot(
                dir,
                super::vcs::EcadVcsDomain::Pcb,
                "Synced PCB & pcb.json",
            );
        }
        Ok(res)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn ecad_transform_pcb_footprints(
    pcb_path: String,
    moves: Vec<crate::pcb::transform_engine::FootprintTransformRequest>,
    keep_attached_vias: Option<bool>,
    skip_post_sync: Option<bool>,
) -> Result<crate::pcb::transform_engine::FootprintTransformResult, String> {
    let keep_vias = keep_attached_vias.unwrap_or(false);
    let skip_sync = skip_post_sync.unwrap_or(false);
    tokio::task::spawn_blocking(move || {
        let p = Path::new(&pcb_path);
        let raw = std::fs::read_to_string(p).map_err(|e| format!("Failed to read PCB: {}", e))?;
        let (patched, updated_refs, flipped_refs, moved_keepout_zones, moved_vias, stripped_filled_zones) =
            crate::pcb::transform_engine::apply_atomic_footprint_transforms_to_pcb_text(&raw, &moves, keep_vias);
        if patched != raw {
            std::fs::write(p, &patched).map_err(|e| format!("Failed to write PCB: {}", e))?;
            if !skip_sync {
                let _ = super::pcb_json::decompile_pcb_to_pcb_json(p);
                if let Some(proj_root) = p.parent() {
                    let summary = if !flipped_refs.is_empty() {
                        format!("Flipped {}", flipped_refs.join(", "))
                    } else if updated_refs.len() == 1 {
                        if let Some(req) = moves.first() {
                            format!("Moved {} to ({:.1}, {:.1}) · {:.0}°", updated_refs[0], req.x, req.y, req.rotation)
                        } else {
                            format!("Updated {}", updated_refs[0])
                        }
                    } else {
                        format!("Updated {} components ({})", updated_refs.len(), updated_refs.iter().take(4).cloned().collect::<Vec<_>>().join(", "))
                    };
                    let _ = super::vcs::record_domain_snapshot(proj_root, super::vcs::EcadVcsDomain::Pcb, &summary);
                }
            }
        }
        let (footprints, _) = super::pcb_geometry::parse_pcb_str(&patched);
        Ok(crate::pcb::transform_engine::FootprintTransformResult {
            updated_refs,
            flipped_refs,
            moved_keepout_zones,
            moved_vias,
            stripped_filled_zones,
            footprints,
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn ecad_auto_arrange_pcb_3d(
    pcb_path: String,
    locked_refs: Option<Vec<String>>,
    scope_refs: Option<Vec<String>>,
    side_mode: Option<String>,
    density_mode: Option<String>,
) -> Result<crate::pcb::transform_engine::AutoArrange3dResult, String> {
    let locked = locked_refs.unwrap_or_default();
    tokio::task::spawn_blocking(move || {
        let p = Path::new(&pcb_path);
        let raw = std::fs::read_to_string(p).map_err(|e| format!("Failed to read PCB: {}", e))?;
        let sch_groups = super::mcp_pcb::load_schematic_groups_for_pcb(p);
        let (patched, result) = crate::pcb::transform_engine::run_native_3d_auto_arrange_with_groups(
            &raw,
            &locked,
            scope_refs.as_deref(),
            side_mode.as_deref(),
            density_mode.as_deref(),
            &sch_groups,
        )?;
        if patched != raw {
            std::fs::write(p, &patched).map_err(|e| format!("Failed to write PCB: {}", e))?;
            let _ = super::pcb_json::decompile_pcb_to_pcb_json(p);
            if let Some(proj_root) = p.parent() {
                let msg = format!("Smart arranged {} components", result.moved_count);
                let _ = super::vcs::record_domain_snapshot(proj_root, super::vcs::EcadVcsDomain::Pcb, &msg);
            }
        }
        Ok(result)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn ecad_lamina_check(
    pcb_path: String,
    mode: Option<String>,
) -> Result<serde_json::Value, String> {
    let m = mode.unwrap_or_else(|| "check".to_string());
    tokio::task::spawn_blocking(move || super::native_router::run_lamina_cli_check(Path::new(&pcb_path), &m))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn ecad_git_history(
    project_root: String,
    domain: String,
    record_if_dirty: Option<bool>,
    summary: Option<String>,
) -> Result<super::vcs::EcadGitHistoryState, String> {
    let rec = record_if_dirty.unwrap_or(true);
    tokio::task::spawn_blocking(move || {
        let dom = super::vcs::EcadVcsDomain::parse(&domain)?;
        super::vcs::get_domain_history(Path::new(&project_root), dom, rec, summary.as_deref())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn ecad_git_commit(
    project_root: String,
    domain: String,
    summary: String,
) -> Result<super::vcs::EcadGitHistoryState, String> {
    tokio::task::spawn_blocking(move || {
        let dom = super::vcs::EcadVcsDomain::parse(&domain)?;
        super::vcs::record_domain_snapshot(Path::new(&project_root), dom, &summary)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn ecad_git_undo(
    project_root: String,
    domain: String,
) -> Result<super::vcs::EcadGitHistoryState, String> {
    tokio::task::spawn_blocking(move || {
        let dom = super::vcs::EcadVcsDomain::parse(&domain)?;
        super::vcs::undo_domain(Path::new(&project_root), dom)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn ecad_git_redo(
    project_root: String,
    domain: String,
) -> Result<super::vcs::EcadGitHistoryState, String> {
    tokio::task::spawn_blocking(move || {
        let dom = super::vcs::EcadVcsDomain::parse(&domain)?;
        super::vcs::redo_domain(Path::new(&project_root), dom)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn ecad_git_checkout_version(
    project_root: String,
    domain: String,
    commit_hash: String,
) -> Result<super::vcs::EcadGitHistoryState, String> {
    tokio::task::spawn_blocking(move || {
        let dom = super::vcs::EcadVcsDomain::parse(&domain)?;
        super::vcs::checkout_domain_version(Path::new(&project_root), dom, &commit_hash)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn ecad_git_export_version_copy(
    project_root: String,
    domain: String,
    commit_hash: String,
    target_dir: String,
) -> Result<super::vcs::EcadGitExportResult, String> {
    tokio::task::spawn_blocking(move || {
        let dom = super::vcs::EcadVcsDomain::parse(&domain)?;
        super::vcs::export_domain_version_copy(
            Path::new(&project_root),
            dom,
            &commit_hash,
            Path::new(&target_dir),
        )
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn ecad_verify_pcb_copper_drc(
    pcb_path: String,
) -> Result<crate::pcb::sexpr_linter_copper::CopperIntegrityReport, String> {
    tokio::task::spawn_blocking(move || {
        let raw = std::fs::read_to_string(&pcb_path)
            .map_err(|e| format!("Failed reading PCB {}: {}", pcb_path, e))?;
        let ast = crate::pcb::sexpr::parse_sexpr(&raw).map_err(|e| e.to_string())?;
        let board = crate::pcb::model::PcbBoard::from_ast(&ast)?;
        Ok(crate::pcb::sexpr_linter_copper::verify_board_copper_integrity(&board))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct NudgeOverlapsResult {
    pub nudged_refs: Vec<String>,
    pub footprints: Vec<super::project::PcbFootprintMeta>,
}

/// Deterministically nudges moved footprints whose copper pads physically overlap another
/// component's pads (<0.25mm) outward by the exact minimum separation vector + 0.35mm margin,
/// clamped inside the board outline. Strictly bounded (max 6 micro-steps) so it never loops.
#[tauri::command]
pub async fn ecad_nudge_overlapping_footprints(
    pcb_path: String,
    moved_refs: Vec<String>,
) -> Result<NudgeOverlapsResult, String> {
    tokio::task::spawn_blocking(move || {
        let raw = std::fs::read_to_string(&pcb_path)
            .map_err(|e| format!("Failed reading PCB {}: {}", pcb_path, e))?;
        let ast = crate::pcb::sexpr::parse_sexpr(&raw).map_err(|e| e.to_string())?;
        let mut board = crate::pcb::model::PcbBoard::from_ast(&ast)?;

        let moved_set: std::collections::HashSet<String> = moved_refs
            .iter()
            .map(|r| r.trim().to_ascii_uppercase())
            .filter(|r| !r.is_empty())
            .collect();

        // Compute board bounds from edge_cuts
        let (mut bmin_x, mut bmax_x, mut bmin_y, mut bmax_y) = (f64::INFINITY, f64::NEG_INFINITY, f64::INFINITY, f64::NEG_INFINITY);
        for e in &board.edge_cuts {
            bmin_x = bmin_x.min(e.start.x).min(e.end.x);
            bmax_x = bmax_x.max(e.start.x).max(e.end.x);
            bmin_y = bmin_y.min(e.start.y).min(e.end.y);
            bmax_y = bmax_y.max(e.start.y).max(e.end.y);
        }
        let has_bounds = bmin_x.is_finite() && bmax_x > bmin_x + 2.0 && bmax_y > bmin_y + 2.0;

        let fp_pad_bbox = |fp: &crate::pcb::model::FootprintSemantic| -> (f64, f64, f64, f64, bool, String) {
            let (mut x0, mut x1, mut y0, mut y1) = (f64::INFINITY, f64::NEG_INFINITY, f64::INFINITY, f64::NEG_INFINITY);
            let mut has_tht = false;
            for pad in &fp.pads {
                if pad.pad_type == "np_thru_hole" {
                    continue;
                }
                if pad.pad_type == "thru_hole" || pad.layers.iter().any(|l| l == "*.Cu") {
                    has_tht = true;
                }
                let c = fp.world_pad_center(pad);
                let wr = (-pad.rotation).to_radians();
                let pw = pad.width * wr.cos().abs() + pad.height * wr.sin().abs();
                let ph = pad.width * wr.sin().abs() + pad.height * wr.cos().abs();
                x0 = x0.min(c.x - pw * 0.5);
                x1 = x1.max(c.x + pw * 0.5);
                y0 = y0.min(c.y - ph * 0.5);
                y1 = y1.max(c.y + ph * 0.5);
            }
            if !x0.is_finite() {
                (fp.x - 0.5, fp.x + 0.5, fp.y - 0.5, fp.y + 0.5, has_tht, fp.layer.clone())
            } else {
                (x0, x1, y0, y1, has_tht, fp.layer.clone())
            }
        };

        let mut nudged_indices: std::collections::BTreeSet<usize> = std::collections::BTreeSet::new();
        let target_indices: Vec<usize> = board
            .footprints
            .iter()
            .enumerate()
            .filter(|(_, fp)| {
                moved_set.is_empty() || moved_set.contains(&fp.reference.trim().to_ascii_uppercase())
            })
            .map(|(i, _)| i)
            .collect();

        // Strictly bounded: max 6 micro-separation iterations
        for _step in 0..6 {
            let mut any_moved = false;
            for &ti in &target_indices {
                let (ax0, ax1, ay0, ay1, a_tht, a_layer) = fp_pad_bbox(&board.footprints[ti]);
                let mut push_x = 0.0_f64;
                let mut push_y = 0.0_f64;
                let margin = 0.35_f64;
                for (oi, other) in board.footprints.iter().enumerate() {
                    if oi == ti {
                        continue;
                    }
                    let (bx0, bx1, by0, by1, b_tht, b_layer) = fp_pad_bbox(other);
                    if !a_tht && !b_tht && a_layer != b_layer {
                        continue;
                    }
                    let ox = (ax1.min(bx1) - ax0.max(bx0)) + margin;
                    let oy = (ay1.min(by1) - ay0.max(by0)) + margin;
                    if ox > 0.0 && oy > 0.0 {
                        let acx = (ax0 + ax1) * 0.5;
                        let acy = (ay0 + ay1) * 0.5;
                        let bcx = (bx0 + bx1) * 0.5;
                        let bcy = (by0 + by1) * 0.5;
                        if ox <= oy {
                            let dir = if acx >= bcx { 1.0 } else { -1.0 };
                            push_x += dir * (ox + 0.05);
                        } else {
                            let dir = if acy >= bcy { 1.0 } else { -1.0 };
                            push_y += dir * (oy + 0.05);
                        }
                    }
                }
                for pad in &board.footprints[ti].pads {
                    if pad.pad_type == "np_thru_hole" || pad.net_id == 0 {
                        continue;
                    }
                    let c = board.footprints[ti].world_pad_center(pad);
                    let wr = (-pad.rotation).to_radians();
                    let pw = pad.width * wr.cos().abs() + pad.height * wr.sin().abs();
                    let ph = pad.width * wr.sin().abs() + pad.height * wr.cos().abs();
                    let pr = pw.max(ph) * 0.5;
                    let is_tht = pad.pad_type == "thru_hole" || pad.layers.iter().any(|l| l == "*.Cu");
                    for via in &board.vias {
                        if via.net_id == 0 || via.net_id == pad.net_id {
                            continue;
                        }
                        let req = pr + via.size * 0.5 + 0.25;
                        let dx = c.x - via.pos.x;
                        let dy = c.y - via.pos.y;
                        let d = dx.hypot(dy);
                        if d < req {
                            let (ux, uy) = if d > 1e-4 { (dx / d, dy / d) } else { (1.0, 0.0) };
                            push_x += ux * (req - d + 0.10);
                            push_y += uy * (req - d + 0.10);
                        }
                    }
                    for seg in &board.segments {
                        if seg.net_id == 0 || seg.net_id == pad.net_id {
                            continue;
                        }
                        if !is_tht && !pad.layers.iter().any(|l| l == &seg.layer || l == "*.Cu") && board.footprints[ti].layer != seg.layer {
                            continue;
                        }
                        let sdx = seg.end.x - seg.start.x;
                        let sdy = seg.end.y - seg.start.y;
                        let l2 = sdx * sdx + sdy * sdy;
                        let t = if l2 <= 1e-12 { 0.0 } else { (((c.x - seg.start.x) * sdx + (c.y - seg.start.y) * sdy) / l2).clamp(0.0, 1.0) };
                        let px = seg.start.x + t * sdx;
                        let py = seg.start.y + t * sdy;
                        let dx = c.x - px;
                        let dy = c.y - py;
                        let d = dx.hypot(dy);
                        let req = pr + seg.width * 0.5 + 0.22;
                        if d < req {
                            let (ux, uy) = if d > 1e-4 {
                                (dx / d, dy / d)
                            } else if l2 > 1e-9 {
                                let sl = l2.sqrt();
                                (-sdy / sl, sdx / sl)
                            } else {
                                (0.0, 1.0)
                            };
                            push_x += ux * (req - d + 0.10);
                            push_y += uy * (req - d + 0.10);
                        }
                    }
                }
                if push_x.abs() > 1e-3 || push_y.abs() > 1e-3 {
                    let mut nx = board.footprints[ti].x + push_x.clamp(-4.0, 4.0);
                    let mut ny = board.footprints[ti].y + push_y.clamp(-4.0, 4.0);
                    if has_bounds {
                        nx = nx.clamp(bmin_x + 1.5, bmax_x - 1.5);
                        ny = ny.clamp(bmin_y + 1.5, bmax_y - 1.5);
                    }
                    board.footprints[ti].x = (nx * 100.0).round() / 100.0;
                    board.footprints[ti].y = (ny * 100.0).round() / 100.0;
                    nudged_indices.insert(ti);
                    any_moved = true;
                }
            }
            if !any_moved {
                break;
            }
        }

        if nudged_indices.is_empty() {
            let (footprints, _) = super::pcb_geometry::parse_pcb_str(&raw);
            return Ok(NudgeOverlapsResult { nudged_refs: Vec::new(), footprints });
        }

        let moves: Vec<crate::pcb::transform_engine::FootprintTransformRequest> = nudged_indices
            .iter()
            .map(|&i| {
                let fp = &board.footprints[i];
                crate::pcb::transform_engine::FootprintTransformRequest {
                    reference: fp.reference.clone(),
                    x: fp.x,
                    y: fp.y,
                    rotation: fp.rotation,
                    side: Some(if fp.layer == "B.Cu" { "bottom".to_string() } else { "top".to_string() }),
                }
            })
            .collect();
        let nudged_refs: Vec<String> = moves.iter().map(|m| m.reference.clone()).collect();
        let (updated_text, _, _, _, _, _) = crate::pcb::transform_engine::apply_atomic_footprint_transforms_to_pcb_text(&raw, &moves, false);
        std::fs::write(&pcb_path, &updated_text)
            .map_err(|e| format!("Failed writing nudged PCB {}: {}", pcb_path, e))?;
        let (footprints, _) = super::pcb_geometry::parse_pcb_str(&updated_text);
        Ok(NudgeOverlapsResult { nudged_refs, footprints })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[command]
pub async fn ecad_export_fab_package(
    _state: State<'_, EcadState>,
    project_root: String,
    pcb_path: String,
    sch_path: Option<String>,
    output_dir: Option<String>,
) -> Result<super::fab_package::FabPackageExportResult, String> {
    let sch_buf = sch_path
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(std::path::PathBuf::from);
    let out_buf = output_dir
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(std::path::PathBuf::from);
    tokio::task::spawn_blocking(move || {
        super::native_standalone::fab_export::export_fabrication_package_native(
            Path::new(&project_root),
            Path::new(&pcb_path),
            sch_buf.as_deref(),
            out_buf.as_deref(),
        )
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod ecad_binary_cache_tests {
    use super::*;

    #[test]
    fn binary_ram_cache_validates_mtime_and_evicts_lru() {
        let mut cache = EcadBinaryRamCache::new(10);
        let p1 = std::path::PathBuf::from("/tmp/a.glb");
        let p2 = std::path::PathBuf::from("/tmp/b.glb");
        let p3 = std::path::PathBuf::from("/tmp/c.glb");

        cache.put(p1.clone(), 4, 100, vec![1, 2, 3, 4]);
        cache.put(p2.clone(), 4, 200, vec![5, 6, 7, 8]);
        assert_eq!(cache.get_if_fresh(&p1, 4, 100), Some(vec![1, 2, 3, 4]));
        // Stale mtime misses cleanly
        assert_eq!(cache.get_if_fresh(&p1, 4, 101), None);

        // Adding 4 bytes exceeds 10-byte cap -> p2 (least recently used) must be evicted, p1 retained
        cache.put(p3.clone(), 4, 300, vec![9, 10, 11, 12]);
        assert!(cache.get_if_fresh(&p2, 4, 200).is_none());
        assert_eq!(cache.get_if_fresh(&p1, 4, 100), Some(vec![1, 2, 3, 4]));
        assert_eq!(cache.get_if_fresh(&p3, 4, 300), Some(vec![9, 10, 11, 12]));
        assert!(cache.total_bytes <= 10);
    }

    #[test]
    fn parallel_ecad_text_reader_preserves_order_and_caches_by_mtime() {
        let dir = std::env::temp_dir().join(format!("arc_ecad_par_test_{}", std::process::id()));
        let _ = std::fs::create_dir_all(&dir);
        let mut paths = Vec::new();
        for i in 0..6 {
            let f = dir.join(format!("layer_{}.svg", i));
            std::fs::write(&f, format!("<svg id='{}'/>", i)).unwrap();
            paths.push(f.to_string_lossy().to_string());
        }
        // Include an invalid extension that must return None without failing batch
        let bad = dir.join("not_svg.txt");
        std::fs::write(&bad, "nope").unwrap();
        paths.push(bad.to_string_lossy().to_string());

        let first = read_ecad_text_files_parallel(paths.clone(), "svg");
        assert_eq!(first.len(), 7);
        for i in 0..6 {
            assert_eq!(first[i].as_deref(), Some(format!("<svg id='{}'/>", i).as_str()));
        }
        assert!(first[6].is_none());

        // Second pass hits ECAD_TEXT_RAM_CACHE and still preserves exact order
        let second = read_ecad_text_files_parallel(paths.clone(), "svg");
        assert_eq!(second, first);

        // Mutating file size invalidates cache cleanly
        let f0 = dir.join("layer_0.svg");
        std::fs::write(&f0, "<svg id='0' updated='true'/>").unwrap();
        let third = read_ecad_text_files_parallel(vec![f0.to_string_lossy().to_string()], "svg");
        assert_eq!(third[0].as_deref(), Some("<svg id='0' updated='true'/>"));

        let _ = std::fs::remove_dir_all(&dir);
    }
}

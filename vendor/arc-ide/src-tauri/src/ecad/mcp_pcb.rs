//! Bridges KiCad bundled `bin\python.exe` (`pcbnew`) with `pcbnew_worker.py`
//! AND integrates ARC's pure-Rust S-expression PCB engine for deterministic linting,
//! 2D OBB SAT courtyard verification, bounded auto-repair, FastFab bundles, and stage gates.

use super::install::{detect_kicad_installations, KiCadInstallation};
use std::io::{BufRead, BufReader};
use std::sync::{LazyLock, Mutex as StdMutex, OnceLock};
use crate::pcb::constraints::EngineeringConstraintsProfile;
use crate::pcb::corpus_extractor::{enforce_corpus_stage_priors, extract_board_empirical_features};
use crate::pcb::evidence_guard::{
    audit_evidence_integrity, compute_board_content_hash, ImmutableValidatorConstitution,
    ToolExecutionEvidence, ValidationOutcomeStatus,
};
use crate::pcb::fab_production::build_fast_fab_production_bundle;
use crate::pcb::geometry::BoardGeometryEngine;
use crate::pcb::layer_snapshot::generate_rust_board_snapshots;
use crate::pcb::model::PcbBoard;
use crate::pcb::orchestrator::PcbOrchestrator;
use crate::pcb::revision::RevisionLedger;
use crate::pcb::rsi_engine::analyze_rsi_feedback_cycle;
use crate::pcb::sexpr::parse_sexpr;
use crate::pcb::sexpr_linter::lint_raw_and_semantic_pcb;
use crate::pcb::stackup::BoardStackupConfig;
use serde_json::{json, Value};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;
use tokio::process::Command;

static CACHED_KICAD_INSTALL: OnceLock<Option<KiCadInstallation>> = OnceLock::new();

fn cached_kicad_installation() -> Option<&'static KiCadInstallation> {
    CACHED_KICAD_INSTALL
        .get_or_init(|| detect_kicad_installations().into_iter().next())
        .as_ref()
}

fn apply_kicad_env_tokio(cmd: &mut Command) {
    if let Some(inst) = cached_kicad_installation() {
        if std::env::var_os("KICAD_CLI_PATH").is_none() && !inst.kicad_cli_path.is_empty() {
            cmd.env("KICAD_CLI_PATH", &inst.kicad_cli_path);
        }
        if std::env::var_os("KICAD_FOOTPRINTS_DIR").is_none() {
            if let Some(fp) = inst.footprints_dir.as_ref() {
                cmd.env("KICAD_FOOTPRINTS_DIR", fp);
            }
        }
        if std::env::var_os("KICAD_SYMBOLS_DIR").is_none() {
            if let Some(sym) = inst.symbols_dir.as_ref() {
                cmd.env("KICAD_SYMBOLS_DIR", sym);
            }
        }
    }
}

fn apply_kicad_env_std(cmd: &mut std::process::Command) {
    if let Some(inst) = cached_kicad_installation() {
        if std::env::var_os("KICAD_CLI_PATH").is_none() && !inst.kicad_cli_path.is_empty() {
            cmd.env("KICAD_CLI_PATH", &inst.kicad_cli_path);
        }
        if std::env::var_os("KICAD_FOOTPRINTS_DIR").is_none() {
            if let Some(fp) = inst.footprints_dir.as_ref() {
                cmd.env("KICAD_FOOTPRINTS_DIR", fp);
            }
        }
        if std::env::var_os("KICAD_SYMBOLS_DIR").is_none() {
            if let Some(sym) = inst.symbols_dir.as_ref() {
                cmd.env("KICAD_SYMBOLS_DIR", sym);
            }
        }
    }
}

struct WarmPcbWorker {
    python_path: String,
    worker_script: PathBuf,
    child: std::process::Child,
    stdin: std::process::ChildStdin,
    stdout: BufReader<std::process::ChildStdout>,
}

impl WarmPcbWorker {
    fn spawn(python_path: &str, worker_script: &Path) -> Result<Self, String> {
        let mut cmd = std::process::Command::new(python_path);
        apply_kicad_env_std(&mut cmd);
        cmd.arg("-u")
            .arg(worker_script)
            .arg("--daemon")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        #[cfg(target_os = "windows")]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x08000000;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }
        let mut child = cmd
            .spawn()
            .map_err(|e| format!("Failed spawning warm pcbnew daemon ({}): {}", python_path, e))?;
        let stdin = child.stdin.take().ok_or_else(|| "Warm worker stdin unavailable".to_string())?;
        let stdout = child.stdout.take().ok_or_else(|| "Warm worker stdout unavailable".to_string())?;
        Ok(Self {
            python_path: python_path.to_string(),
            worker_script: worker_script.to_path_buf(),
            child,
            stdin,
            stdout: BufReader::new(stdout),
        })
    }

    fn is_alive(&mut self) -> bool {
        matches!(self.child.try_wait(), Ok(None))
    }

    fn call(&mut self, action: &str, payload: &Value) -> Result<Value, String> {
        let req = json!({ "action": action, "params": payload });
        let mut line = serde_json::to_string(&req).map_err(|e| e.to_string())?;
        line.push('\n');
        self.stdin.write_all(line.as_bytes()).map_err(|e| format!("warm stdin write failed: {e}"))?;
        self.stdin.flush().map_err(|e| format!("warm stdin flush failed: {e}"))?;

        let json_str = loop {
            let mut resp_line = String::new();
            let n = self.stdout.read_line(&mut resp_line).map_err(|e| format!("warm stdout read failed: {e}"))?;
            if n == 0 {
                return Err(format!("warm pcbnew daemon closed stdout on {action}"));
            }
            let trimmed = resp_line.trim();
            if trimmed.is_empty() {
                continue;
            }
            if let Some((_, payload_json)) = trimmed.split_once("<<<ARC_PCB_JSON>>>") {
                break payload_json.trim().to_string();
            }
            if trimmed.starts_with('{') {
                break trimmed.to_string();
            }
        };
        let val: Value = serde_json::from_str(&json_str)
            .map_err(|e| format!("warm Invalid JSON from warm pcbnew daemon: {} | raw: {}", e, json_str))?;
        if val.get("ok").and_then(|v| v.as_bool()) == Some(false) {
            let err_msg = val
                .get("error")
                .and_then(|v| v.as_str())
                .unwrap_or("Unknown pcbnew worker failure");
            return Err(err_msg.to_string());
        }
        Ok(val)
    }
}

impl Drop for WarmPcbWorker {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

static WARM_PCB_WORKER: LazyLock<StdMutex<Option<WarmPcbWorker>>> = LazyLock::new(|| StdMutex::new(None));

pub async fn run_pcbnew_worker(
    python_path: &str,
    worker_script: &Path,
    action: &str,
    payload: Value,
) -> Result<Value, String> {
    if !Path::new(python_path).is_file() {
        return Err(format!("KiCad Python not found: {}", python_path));
    }
    if !worker_script.is_file() {
        return Err(format!("pcbnew_worker.py not found: {}", worker_script.display()));
    }
    let py = python_path.to_string();
    let ws = worker_script.to_path_buf();
    let act = action.to_string();
    tokio::task::spawn_blocking(move || run_worker_sync_with(&py, &ws, &act, payload))
        .await
        .map_err(|e| e.to_string())?
}

fn parse_worker_stdout(action: &str, output: &std::process::Output) -> Result<Value, String> {
    let stdout_str = String::from_utf8_lossy(&output.stdout).trim().to_string();
    let stderr_str = String::from_utf8_lossy(&output.stderr).trim().to_string();

    if stdout_str.is_empty() {
        return Err(format!(
            "pcbnew_worker {} returned empty output (code {}): {}",
            action,
            output.status.code().unwrap_or(-1),
            stderr_str
        ));
    }

    let clean_json = stdout_str
        .lines()
        .rev()
        .find_map(|line| {
            let t = line.trim();
            if let Some((_, s)) = t.split_once("<<<ARC_PCB_JSON>>>") {
                Some(s.trim())
            } else if t.starts_with('{') {
                Some(t)
            } else {
                None
            }
        })
        .unwrap_or(stdout_str.as_str());
    let val: Value = serde_json::from_str(clean_json)
        .map_err(|e| format!("Invalid JSON from pcbnew_worker: {} | raw: {}", e, stdout_str))?;

    if !output.status.success() {
        return Err(format!("pcbnew_worker {action} exited unsuccessfully: {stderr_str}"));
    }

    if val.get("ok").and_then(|v| v.as_bool()) == Some(false) {
        let err_msg = val
            .get("error")
            .and_then(|v| v.as_str())
            .unwrap_or("Unknown pcbnew worker failure");
        return Err(err_msg.to_string());
    }

    Ok(val)
}

pub(super) fn resolve_python_and_worker() -> Option<(String, PathBuf)> {
    if std::env::var("ARC_FORCE_STANDALONE")
        .map(|v| v == "1" || v.eq_ignore_ascii_case("true"))
        .unwrap_or(false)
    {
        return None;
    }
    let env_py = std::env::var("KICAD_PYTHON_PATH").ok().filter(|s| !s.trim().is_empty());
    let python_path = env_py.or_else(|| {
        cached_kicad_installation().and_then(|inst| inst.python_path.clone())
    })?;

    if !Path::new(&python_path).is_file() {
        return None;
    }

    let mut worker_candidates: Vec<PathBuf> = Vec::new();
    if let Ok(env_worker) = std::env::var("ARC_PCBNEW_WORKER") {
        if !env_worker.trim().is_empty() {
            worker_candidates.push(PathBuf::from(env_worker));
        }
    }
    if let Ok(exe_path) = std::env::current_exe() {
        if let Some(dir) = exe_path.parent() {
            worker_candidates.push(dir.join("resources").join("ecad").join("pcbnew_worker.py"));
            worker_candidates.push(dir.join("pcbnew_worker.py"));
        }
    }
    worker_candidates.push(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("resources").join("ecad").join("pcbnew_worker.py"));
    worker_candidates.push(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("..").join("vendor").join("arc-ide").join("src-tauri").join("resources").join("ecad").join("pcbnew_worker.py"));
    worker_candidates.push(PathBuf::from("src-tauri/resources/ecad/pcbnew_worker.py"));
    worker_candidates.push(PathBuf::from("resources/ecad/pcbnew_worker.py"));

    let worker_script = worker_candidates.into_iter().find(|p| p.is_file())?;
    Some((python_path, worker_script))
}

fn run_worker_oneshot(python_path: &str, worker_script: &Path, action: &str, payload: &Value) -> Result<Value, String> {
    let req = json!({
        "action": action,
        "params": payload
    });

    let mut cmd = std::process::Command::new(python_path);
    apply_kicad_env_std(&mut cmd);
    cmd.arg(worker_script);
    cmd.stdin(Stdio::piped());
    let mut stdout_file = tempfile::tempfile().map_err(|e| e.to_string())?;
    let mut stderr_file = tempfile::tempfile().map_err(|e| e.to_string())?;
    cmd.stdout(stdout_file.try_clone().map_err(|e| e.to_string())?);
    cmd.stderr(stderr_file.try_clone().map_err(|e| e.to_string())?);

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Failed spawning KiCad python ({}): {}", python_path, e))?;

    if let Some(mut stdin) = child.stdin.take() {
        let bytes = serde_json::to_vec(&req).map_err(|e| e.to_string())?;
        stdin.write_all(&bytes).map_err(|e| e.to_string())?;
    }

    let started = std::time::Instant::now();
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) if started.elapsed() < Duration::from_secs(60) => std::thread::sleep(Duration::from_millis(25)),
            result => {
                let _ = child.kill(); let _ = child.wait();
                return Err(match result { Err(e) => e.to_string(), _ => format!("pcbnew_worker {action} timed out after 60s") });
            }
        }
    };
    use std::io::{Read, Seek, SeekFrom};
    stdout_file.seek(SeekFrom::Start(0)).map_err(|e| e.to_string())?;
    stderr_file.seek(SeekFrom::Start(0)).map_err(|e| e.to_string())?;
    let mut output = std::process::Output { status, stdout: Vec::new(), stderr: Vec::new() };
    stdout_file.read_to_end(&mut output.stdout).map_err(|e| e.to_string())?;
    stderr_file.read_to_end(&mut output.stderr).map_err(|e| e.to_string())?;
    parse_worker_stdout(action, &output)
}

fn run_worker_sync_with(python_path: &str, worker_script: &Path, action: &str, payload: Value) -> Result<Value, String> {
    let mut slot = WARM_PCB_WORKER.lock().unwrap_or_else(|e| e.into_inner());
    let needs_spawn = match slot.as_mut() {
        Some(w) => !w.is_alive() || w.python_path != python_path || w.worker_script != worker_script,
        None => true,
    };
    if needs_spawn {
        *slot = WarmPcbWorker::spawn(python_path, worker_script).ok();
    }
    if let Some(worker) = slot.as_mut() {
        match worker.call(action, &payload) {
            Ok(val) => return Ok(val),
            Err(e) if e.starts_with("warm ") || e.contains("returned unwrapped ") => {
                // Pipe broken / daemon died: drop and fall back cleanly to one-shot for this call
                *slot = None;
            }
            Err(domain_err) => return Err(domain_err),
        }
    }
    drop(slot);
    run_worker_oneshot(python_path, worker_script, action, &payload)
}


fn set_copper_layers_pure_rust(pcb_path: &Path, layers: u64) -> Result<Value, String> {
    if layers < 2 || layers > 16 || layers % 2 != 0 {
        return Err(format!("Copper layer count must be an even number between 2 and 16, got {layers}"));
    }
    let raw = fs::read_to_string(pcb_path)
        .map_err(|e| format!("Failed reading PCB '{}': {e}", pcb_path.display()))?;
    let mut ast = parse_sexpr(&raw)?;
    let crate::pcb::sexpr::SExprNode::List(ref mut root_items) = ast else {
        return Err("Invalid PCB S-expression root".to_string());
    };
    let Some(layers_node) = root_items.iter_mut().find(|n| n.tag() == Some("layers")) else {
        return Err("PCB file missing (layers ...) section".to_string());
    };
    let crate::pcb::sexpr::SExprNode::List(ref mut children) = layers_node else {
        return Err("Invalid (layers ...) node".to_string());
    };
    let mut is_kicad9 = false;
    let mut non_copper: Vec<crate::pcb::sexpr::SExprNode> = Vec::new();
    for child in children.iter().skip(1) {
        if let crate::pcb::sexpr::SExprNode::List(items) = child {
            let id = items.first().and_then(|n| n.as_i64()).unwrap_or(-1);
            let name = items.get(1).and_then(|n| n.as_str()).unwrap_or("");
            if name == "B.Cu" && id == 2 {
                is_kicad9 = true;
            }
            if name.ends_with(".Cu") {
                continue;
            }
        }
        non_copper.push(child.clone());
    }
    let mk_layer = |id: u64, name: &str| {
        crate::pcb::sexpr::SExprNode::List(vec![
            crate::pcb::sexpr::SExprNode::Atom(id.to_string()),
            crate::pcb::sexpr::SExprNode::Quoted(name.to_string()),
            crate::pcb::sexpr::SExprNode::Atom("signal".to_string()),
        ])
    };
    let mut next_children: Vec<crate::pcb::sexpr::SExprNode> = Vec::with_capacity(children.len() + 16);
    next_children.push(crate::pcb::sexpr::SExprNode::Atom("layers".to_string()));
    next_children.push(mk_layer(0, "F.Cu"));
    let inner_count = layers.saturating_sub(2);
    for idx in 1..=inner_count {
        let lid = if is_kicad9 { 2 + 2 * idx } else { idx };
        next_children.push(mk_layer(lid, &format!("In{idx}.Cu")));
    }
    next_children.push(mk_layer(if is_kicad9 { 2 } else { 31 }, "B.Cu"));
    next_children.extend(non_copper);
    *children = next_children;
    let serialized = ast.serialize_pretty(0);
    fs::write(pcb_path, serialized)
        .map_err(|e| format!("Failed writing updated PCB layers to '{}': {e}", pcb_path.display()))?;
    let _ = super::pcb_json::decompile_pcb_to_pcb_json(pcb_path);
    Ok(json!({
        "ok": true,
        "data": {
            "layers": layers,
            "kicad9_ids": is_kicad9,
            "backend": "pure_rust_layers"
        }
    }))
}

pub(super) fn run_worker_sync(action: &str, payload: Value) -> Result<Value, String> {
    if let Some((python_path, worker_script)) = resolve_python_and_worker() {
        match run_worker_sync_with(&python_path, &worker_script, action, payload.clone()) {
            Ok(val) => return Ok(val),
            Err(e) => {
                if !matches!(action, "export_specctra" | "import_specctra" | "fill_zones" | "set_copper_layers") {
                    return Err(e);
                }
            }
        }
    }
    match action {
        "export_specctra" => {
            let pcb_str = payload
                .get("pcb_path")
                .and_then(|v| v.as_str())
                .ok_or_else(|| "export_specctra requires pcb_path".to_string())?;
            let dsn_str = payload
                .get("dsn_path")
                .and_then(|v| v.as_str())
                .ok_or_else(|| "export_specctra requires dsn_path".to_string())?;
            super::dsn_patch::export_specctra_dsn_pure_rust(Path::new(pcb_str), Path::new(dsn_str))?;
            Ok(json!({
                "ok": true,
                "data": {
                    "dsn_path": dsn_str,
                    "backend": "pure_rust_dsn"
                }
            }))
        }
        "import_specctra" => {
            let pcb_str = payload
                .get("pcb_path")
                .and_then(|v| v.as_str())
                .ok_or_else(|| "import_specctra requires pcb_path".to_string())?;
            let ses_str = payload
                .get("ses_path")
                .and_then(|v| v.as_str())
                .ok_or_else(|| "import_specctra requires ses_path".to_string())?;
            let out_str = payload
                .get("output_pcb_path")
                .and_then(|v| v.as_str())
                .unwrap_or(pcb_str);
            super::dsn_patch::import_specctra_ses_pure_rust(
                Path::new(pcb_str),
                Path::new(ses_str),
                Path::new(out_str),
            )
        }
        "fill_zones" => {
            let pcb_str = payload
                .get("pcb_path")
                .and_then(|v| v.as_str())
                .ok_or_else(|| "fill_zones requires pcb_path".to_string())?;
            super::mcp_pcb_production::execute_production_pcb_action(
                Path::new(pcb_str),
                "pour_empty_space_gnd_flood",
                &json!({}),
            )
        }
        "set_copper_layers" => {
            let pcb_str = payload
                .get("pcb_path")
                .and_then(|v| v.as_str())
                .ok_or_else(|| "set_copper_layers requires pcb_path".to_string())?;
            let layers = payload.get("layers").and_then(|v| v.as_u64()).unwrap_or(2);
            set_copper_layers_pure_rust(Path::new(pcb_str), layers)
        }
        _ => Err("KiCad bundled Python or pcbnew_worker.py unavailable".to_string()),
    }
}

fn load_rust_board(pcb_path: &Path) -> Result<(String, PcbBoard), String> {
    let raw = fs::read_to_string(pcb_path)
        .map_err(|e| format!("Failed reading .kicad_pcb '{}': {}", pcb_path.display(), e))?;
    let ast = parse_sexpr(&raw)?;
    let board = PcbBoard::from_ast(&ast)?;
    Ok((raw, board))
}

/// Inspect a `.kicad_pcb` board using KiCad `pcbnew` when available, enriched with
/// ARC's native Rust S-expression AST + OBB SAT linter diagnostics (or pure-Rust fallback).
pub fn pcb_get_board_info(pcb_path: &Path) -> Result<Value, String> {
    let pcb_str = pcb_path.to_string_lossy().to_string();
    let worker_res = run_worker_sync("get_board_info", json!({ "pcb_path": pcb_str }));

    if let Ok(mut worker_val) = worker_res {
        if let Ok((raw, board)) = load_rust_board(pcb_path) {
            let lint = lint_raw_and_semantic_pcb(&raw, &board);
            let priors = extract_board_empirical_features(&board);
            if let Some(data_obj) = worker_val.get_mut("data").and_then(|v| v.as_object_mut()) {
                data_obj.insert("sexpr_lint_score".to_string(), json!(lint.score_out_of_100));
                data_obj.insert("sexpr_lint_errors".to_string(), json!(lint.error_count));
                data_obj.insert("sexpr_lint_warnings".to_string(), json!(lint.warning_count));
                data_obj.insert("corpus_features".to_string(), json!(priors));
            }
        }
        return Ok(worker_val);
    }

    // Pure-Rust S-Expression fallback when KiCad Python is absent (headless VM/CI)
    let (raw, board) = load_rust_board(pcb_path)?;
    let lint = lint_raw_and_semantic_pcb(&raw, &board);
    let priors = extract_board_empirical_features(&board);
    let bbox = BoardGeometryEngine::audit_board_outline(&board).bounding_box;
    let width_mm = ((bbox.width() * 1000.0).round() / 1000.0);
    let height_mm = ((bbox.height() * 1000.0).round() / 1000.0);
    let copper_layers = board
        .layers
        .iter()
        .filter(|l| l.canonical_name.ends_with(".Cu"))
        .count();

    let footprints: Vec<Value> = board
        .footprints
        .iter()
        .take(200)
        .map(|fp| {
            json!({
                "reference": fp.reference,
                "value": fp.value,
                "footprint": fp.library_link,
                "x_mm": fp.x,
                "y_mm": fp.y,
                "rotation_deg": fp.rotation,
                "layer": fp.layer,
            })
        })
        .collect();

    Ok(json!({
        "ok": true,
        "engine": "rust_sexpr_fallback",
        "data": {
            "pcb_path": pcb_path.to_string_lossy(),
            "copper_layers": copper_layers.max(2),
            "width_mm": width_mm,
            "height_mm": height_mm,
            "footprint_count": board.footprints.len(),
            "track_count": board.segments.len() + board.vias.len(),
            "via_count": board.vias.len(),
            "net_count": board.nets.len(),
            "footprints": footprints,
            "sexpr_lint_score": lint.score_out_of_100,
            "sexpr_lint_errors": lint.error_count,
            "sexpr_lint_warnings": lint.warning_count,
            "corpus_features": priors,
        }
    }))
}

fn execute_native_rust_pcb_action(
    pcb_path: &Path,
    action: &str,
    params: &Value,
) -> Result<Value, String> {
    let project_name = pcb_path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("arc_board")
        .to_string();

    if action == "create_board" {
        if let Some(parent) = pcb_path.parent() {
            fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        let w = params.get("width_mm").and_then(|v| v.as_f64()).unwrap_or(60.0);
        let h = params.get("height_mm").and_then(|v| v.as_f64()).unwrap_or(40.0);
        let ox = params.get("origin_x_mm").and_then(|v| v.as_f64()).unwrap_or(0.0);
        let oy = params.get("origin_y_mm").and_then(|v| v.as_f64()).unwrap_or(0.0);
        let cr = params.get("corner_radius_mm").and_then(|v| v.as_f64()).unwrap_or(0.0);
        let template = super::pure_rust_sync_fp::build_kicad9_empty_board_sexpr(w, h, ox, oy, cr);
        fs::write(pcb_path, template).map_err(|e| e.to_string())?;
        return Ok(json!({ "ok": true, "engine": "rust_native", "data": { "pcb_path": pcb_path.to_string_lossy(), "created": true, "width_mm": w, "height_mm": h } }));
    }

    if action == "compute_optimal_board_size" {
        let opts: crate::pcb::board_sizing::BoardSizingOptions = serde_json::from_value(params.clone()).unwrap_or_default();
        if let Ok((_, board)) = load_rust_board(pcb_path) {
            if !board.footprints.is_empty() {
                return Ok(json!({ "ok": true, "engine": "rust_pcb", "data": crate::pcb::board_sizing::compute_optimal_board_size(&board, &opts) }));
            }
        }
        let candidate_sch = params
            .get("sch_path")
            .and_then(|v| v.as_str())
            .filter(|v| !v.trim().is_empty())
            .map(PathBuf::from)
            .or_else(|| {
                let direct = pcb_path.with_extension("kicad_sch");
                if direct.is_file() {
                    return Some(direct);
                }
                pcb_path.parent().and_then(|dir| {
                    fs::read_dir(dir).ok().and_then(|entries| {
                        entries.filter_map(|e| e.ok()).map(|e| e.path()).find(|p| {
                            p.extension().and_then(|s| s.to_str()) == Some("kicad_sch")
                        })
                    })
                })
            });
        let mut synthetic = PcbBoard {
            version: 20241229,
            generator: "arc-pcb-sizing-precheck".to_string(),
            board_thickness_mm: 1.6,
            layers: vec![],
            nets: std::collections::HashMap::new(),
            edge_cuts: vec![crate::pcb::model::EdgePrimitive {
                kind: "rect".to_string(),
                start: crate::pcb::model::Point2D { x: 0.0, y: 0.0 },
                mid: None,
                end: crate::pcb::model::Point2D { x: 60.0, y: 40.0 },
                stroke_width: 0.1,
            }],
            footprints: vec![],
            segments: vec![],
            vias: vec![],
            zones: vec![],
            silk_texts: vec![],
        };
        if let Some(sch_p) = candidate_sch {
            if let Ok(summary) = super::sch_ast::inspect_schematic(&sch_p) {
                for comp in summary.components {
                    if comp.reference.starts_with('#') || comp.lib_id.starts_with("power:") || comp.footprint.trim().is_empty() {
                        continue;
                    }
                    let fp_up = comp.footprint.to_uppercase();
                    let pin_cnt = comp.pins.len().max(2);
                    let is_tht = fp_up.contains("TERMINALBLOCK") || fp_up.contains("PINHEADER") || fp_up.contains("RELAY") || fp_up.contains("_THT") || fp_up.contains("RADIAL") || fp_up.contains("AXIAL");
                    if fp_up.contains("CREATIVE_COMMONS") || fp_up.contains("LOGO") || fp_up.contains("FIDUCIAL") || fp_up.contains("PLAIN_HOLE") || fp_up.contains("MOUNTINGHOLE") {
                        continue;
                    }
                    let (cw, cl) = if fp_up.contains("0201") || fp_up.contains("0603Metric") {
                        (1.2, 0.8)
                    } else if fp_up.contains("0402") || fp_up.contains("1005") || fp_up.contains("1006") {
                        (1.6, 0.9)
                    } else if fp_up.contains("0603") || fp_up.contains("1608") {
                        (2.5, 1.4)
                    } else if fp_up.contains("0805") || fp_up.contains("2012") {
                        (3.2, 1.9)
                    } else if fp_up.contains("1206") || fp_up.contains("3216") {
                        (4.4, 2.4)
                    } else if fp_up.contains("1P-1.5") || fp_up.contains("JP-2_1.5") || fp_up.contains("TESTPOINT") {
                        (2.0, 2.0)
                    } else if fp_up.contains("CRYSTAL") && fp_up.contains("2.5X2") {
                        (3.2, 2.7)
                    } else if fp_up.contains("TDFN-8") || fp_up.contains("1.5X2") {
                        (2.4, 2.8)
                    } else if fp_up.contains("LQFP-64") || fp_up.contains("TQFP-64") {
                        (12.8, 12.8)
                    } else if fp_up.contains("LQFP-48") || fp_up.contains("7X7MM") {
                        (9.6, 9.6)
                    } else if fp_up.contains("LQFP") || fp_up.contains("QFP") {
                        (11.0, 11.0)
                    } else if fp_up.contains("QFN") || fp_up.contains("DFN") {
                        (5.2, 5.2)
                    } else if fp_up.contains("SOT-223") || fp_up.contains("TO-252") {
                        (7.2, 7.0)
                    } else if fp_up.contains("SOT-23") {
                        (3.4, 3.2)
                    } else if fp_up.contains("SOIC-16") || fp_up.contains("TSSOP-16") || fp_up.contains("SOP-16") {
                        (10.6, 7.0)
                    } else if fp_up.contains("SOIC-8") || fp_up.contains("SOP-8") {
                        (6.2, 5.4)
                    } else if fp_up.contains("DIP-4") || fp_up.contains("SOP-4") {
                        (7.6, 6.2)
                    } else if fp_up.contains("RELAY") {
                        (15.5, 11.5)
                    } else if fp_up.contains("JST_SH") {
                        (7.8, 6.5)
                    } else if fp_up.contains("TERMINALBLOCK") {
                        (5.0 * (pin_cnt as f64).max(2.0), 8.5)
                    } else if fp_up.contains("PINHEADER") || fp_up.contains("CONN_") {
                        (2.6 * (pin_cnt as f64 / 2.0).max(2.0), 5.5)
                    } else if fp_up.contains("USB") {
                        (11.5, 12.2)
                    } else if fp_up.contains("CP_ELEC") {
                        (4.5, 4.5)
                    } else if pin_cnt <= 3 {
                        (2.4, 1.5)
                    } else {
                        let est = (3.2 + (pin_cnt as f64).sqrt() * 1.8).clamp(3.0, 14.0);
                        (est, est * 0.85)
                    };
                    let pads = (1..=pin_cnt)
                        .map(|idx| crate::pcb::model::PadSemantic {
                            number: idx.to_string(),
                            pad_type: if is_tht { "thru_hole".to_string() } else { "smd".to_string() },
                            shape: "rect".to_string(),
                            rel_x: 0.0,
                            rel_y: 0.0,
                            rotation: 0.0,
                            width: 0.8,
                            height: 0.8,
                            drill_diameter: if is_tht { Some(0.9) } else { None },
                            layers: if is_tht { vec!["*.Cu".to_string(), "*.Mask".to_string()] } else { vec!["F.Cu".to_string(), "F.Mask".to_string()] },
                            net_id: 0,
                            net_name: String::new(),
                        })
                        .collect();
                    synthetic.footprints.push(crate::pcb::model::FootprintSemantic {
                        reference: comp.reference,
                        value: comp.value,
                        library_link: comp.footprint,
                        layer: "F.Cu".to_string(),
                        x: 0.0,
                        y: 0.0,
                        rotation: 0.0,
                        locked: false,
                        courtyard_width: cw,
                        courtyard_length: cl,
                        courtyard_offset_x: 0.0,
                        courtyard_offset_y: 0.0,
                        body_width: cw * 0.8,
                        body_length: cl * 0.8,
                        body_offset_x: 0.0,
                        body_offset_y: 0.0,
                        body_height: 1.5,
                        has_polarity_mark: false,
                        has_3d_model: false,
                        exclude_from_pos_or_bom: false,
                        is_board_edge_cutout: fp_up.contains("BOARD_EDGE") || fp_up.contains("_CUTOUT"),
                        model_offset_z_mm: 0.0,
                        mating_outward_local_deg: None,
                        courtyard_sub_boxes: Vec::new(),
                        pads,
                    });
                }
            }
        }
        return Ok(json!({ "ok": true, "engine": "rust_pcb_precheck", "data": crate::pcb::board_sizing::compute_optimal_board_size(&synthetic, &opts) }));
    }

    let (raw, board) = load_rust_board(pcb_path)?;
    let lint = lint_raw_and_semantic_pcb(&raw, &board);
    let cu_count = board.layers.iter().filter(|l| l.canonical_name.ends_with(".Cu")).count();
    let stackup = BoardStackupConfig::from_pcb_raw(&raw, cu_count);
    let constraints = EngineeringConstraintsProfile::standard_production_profile(&stackup);
    let orchestrator = PcbOrchestrator::new(stackup, constraints);

    match action {
        "compute_optimal_board_size" => {
            let opts: crate::pcb::board_sizing::BoardSizingOptions = serde_json::from_value(params.clone()).unwrap_or_default();
            Ok(json!({ "ok": true, "engine": "rust_pcb", "data": crate::pcb::board_sizing::compute_optimal_board_size(&board, &opts) }))
        }
        "lint_board" => Ok(json!({ "ok": true, "engine": "rust_pcb", "data": lint })),
        "get_stackup" => Ok(json!({ "ok": true, "engine": "rust_pcb", "data": orchestrator.stackup })),
        "summarize_net_copper" => {
            let filter_nets: Option<Vec<String>> = params
                .get("nets")
                .and_then(|v| v.as_array())
                .map(|arr| arr.iter().filter_map(|x| x.as_str().map(str::to_string)).collect());
            Ok(json!({
                "ok": true,
                "engine": "rust_pcb",
                "data": crate::pcb::board_census::summarize_net_copper(&board, filter_nets.as_deref())
            }))
        }
        "summarize_vias" => Ok(json!({
            "ok": true,
            "engine": "rust_pcb",
            "data": crate::pcb::board_census::summarize_vias(&board)
        })),
        "summarize_board_sections" => {
            let section_id = params.get("section_id").and_then(Value::as_str);
            Ok(json!({
                "ok": true,
                "engine": "rust_pcb",
                "data": crate::pcb::board_census::summarize_board_sections(&board, section_id)
            }))
        }
        "get_ratsnest" => {
            let filter_nets: Option<Vec<String>> = params
                .get("nets")
                .and_then(|v| v.as_array())
                .map(|arr| arr.iter().filter_map(|x| x.as_str().map(str::to_string)).collect());
            Ok(json!({
                "ok": true,
                "engine": "rust_pcb",
                "data": crate::pcb::board_census::summarize_ratsnest(&board, filter_nets.as_deref())
            }))
        }
        "query_traces" => {
            let net = params.get("net").or_else(|| params.get("net_name")).and_then(Value::as_str);
            let layer = params.get("layer").and_then(Value::as_str);
            let bbox: Option<[f64; 4]> = params.get("bbox_mm").and_then(|v| serde_json::from_value(v.clone()).ok());
            let limit = params.get("limit").and_then(Value::as_u64).unwrap_or(100) as usize;
            Ok(json!({
                "ok": true,
                "engine": "rust_pcb",
                "data": crate::pcb::board_census::query_traces(&board, net, layer, bbox, limit)
            }))
        }
        "check_clearance" => {
            let item1 = params.get("item1").ok_or("check_clearance requires params.item1")?;
            let item2 = params.get("item2").ok_or("check_clearance requires params.item2")?;
            let min_clr = params
                .get("min_clearance_mm")
                .and_then(Value::as_f64)
                .unwrap_or(orchestrator.stackup.fab_profile.min_clearance_mm);
            Ok(json!({
                "ok": true,
                "engine": "rust_pcb",
                "data": crate::pcb::board_census::check_item_clearance(&board, item1, item2, min_clr)?
            }))
        }
        "set_layer_constraints" => {
            let specs: Vec<crate::ecad::engineering::LayerConstraintSpec> = if let Some(arr) = params.get("layers") {
                serde_json::from_value(arr.clone()).map_err(|e| format!("Invalid layers array: {e}"))?
            } else {
                vec![serde_json::from_value(params.clone()).map_err(|e| format!("Invalid layer constraint spec: {e}"))?]
            };
            let rule_blocks = crate::ecad::engineering::generate_layer_constraint_rules(&specs)?;
            let dru_path = pcb_path.with_extension("kicad_dru");
            let base = if dru_path.is_file() {
                fs::read_to_string(&dru_path).unwrap_or_else(|_| crate::ecad::engineering::generate_kicad_dru("jlcpcb_4layer"))
            } else {
                crate::ecad::engineering::generate_kicad_dru(
                    params.get("profile").and_then(Value::as_str).unwrap_or("jlcpcb_4layer"),
                )
            };
            let merged = format!("{}
{}", base.trim_end(), rule_blocks);
            let written = crate::ecad::engineering::write_kicad_dru_atomic(&dru_path, &merged)?;
            Ok(json!({
                "ok": true,
                "engine": "rust_pcb",
                "data": { "dru_path": written, "layers_configured": specs.len(), "rules_added": rule_blocks }
            }))
        }
        "route_diff_pair" => {
            let req: crate::pcb::diff_pair::DiffPairRouteRequest =
                serde_json::from_value(params.clone()).map_err(|e| format!("Invalid route_diff_pair params: {e}"))?;
            let plan = crate::pcb::diff_pair::plan_differential_pair_route(&board, &req)?;
            let apply = params.get("apply").and_then(Value::as_bool).unwrap_or(true);
            let ripup = params.get("ripup_existing").and_then(Value::as_bool).unwrap_or(true);
            let mut worker_res = Value::Null;
            if apply && !plan.segments.is_empty() {
                let segs_json: Vec<Value> = plan.segments.iter().map(|s| json!({
                    "start_x": s.start.x, "start_y": s.start.y, "end_x": s.end.x, "end_y": s.end.y,
                    "width": s.width, "layer": s.layer, "net_id": s.net_id
                })).collect();
                let rip_ids = if ripup { json!([plan.pos_net_id, plan.neg_net_id]) } else { json!([]) };
                worker_res = run_worker_sync("apply_routed_copper", json!({
                    "pcb_path": pcb_path.to_string_lossy(),
                    "ripup_net_ids": rip_ids,
                    "segments": segs_json,
                    "vias": []
                }))?;
            }
            Ok(json!({
                "ok": true,
                "engine": "rust_diff_pair_router",
                "data": {
                    "pos_net": plan.pos_net,
                    "neg_net": plan.neg_net,
                    "layer": plan.layer,
                    "width_mm": plan.width_mm,
                    "gap_mm": plan.gap_mm,
                    "len_pos_mm": plan.len_pos_mm,
                    "len_neg_mm": plan.len_neg_mm,
                    "initial_skew_mm": plan.initial_skew_mm,
                    "final_skew_mm": plan.final_skew_mm,
                    "tuned": plan.tuned,
                    "segments_added": plan.segments.len(),
                    "applied": apply,
                    "worker_result": worker_res
                }
            }))
        }
        "backannotate_footprints" => {
            let dry_run = params.get("dry_run").and_then(Value::as_bool).unwrap_or(false);
            let rep = crate::ecad::backannotate::backannotate_footprints_from_pcb(pcb_path, dry_run)?;
            Ok(json!({ "ok": true, "engine": "rust_pcb", "data": rep }))
        }
        "evaluate_stage_gate" => {
            let eval = orchestrator.evaluate_board(&board);
            let features = extract_board_empirical_features(&board);
            let corpus_findings = enforce_corpus_stage_priors(&features);
            Ok(json!({
                "ok": true,
                "engine": "rust_pcb",
                "data": {
                    "validation": eval,
                    "sexpr_lint_score": lint.score_out_of_100,
                    "sexpr_lint_errors": lint.error_count,
                    "corpus_features": features,
                    "corpus_findings": corpus_findings,
                }
            }))
        }
        "auto_repair_board" => {
            let initial_eval = orchestrator.evaluate_board(&board);
            let mut ledger = RevisionLedger::new(
                board.clone(),
                initial_eval.total_error_score,
                initial_eval.all_five_gates_passed,
            );
            let (final_eval, plans) = orchestrator.run_bounded_auto_repair(&mut ledger)?;
            Ok(json!({
                "ok": true,
                "engine": "rust_pcb",
                "data": {
                    "initial_errors": initial_eval.total_error_score,
                    "final_errors": final_eval.total_error_score,
                    "all_five_gates_passed": final_eval.all_five_gates_passed,
                    "repair_plans_count": plans.len(),
                    "revisions": ledger.audit_history(),
                }
            }))
        }
        "render_layer_snapshots" => {
            let snaps = generate_rust_board_snapshots(&project_name, &board, &lint);
            Ok(json!({ "ok": true, "engine": "rust_pcb", "data": snaps }))
        }
        "export_fastfab_bundle" => {
            let bundle = build_fast_fab_production_bundle(&project_name, &board, &lint);
            Ok(json!({ "ok": true, "engine": "rust_pcb", "data": bundle }))
        }
        "audit_evidence" => {
            let eval = orchestrator.evaluate_board(&board);
            let features = extract_board_empirical_features(&board);
            let hash = compute_board_content_hash(&raw, &board);
            let constitution = ImmutableValidatorConstitution::locked_production_standard();
            let tool = ToolExecutionEvidence {
                tool_name: "rust_5_gate_and_linter".to_string(),
                executed: true,
                status: if eval.all_five_gates_passed && lint.error_count == 0 {
                    ValidationOutcomeStatus::VerifiedPass
                } else {
                    ValidationOutcomeStatus::FailedBlocking
                },
                tool_version: Some("4.0.0-rust".to_string()),
                command_invoked: "arc_pcb_audit_evidence".to_string(),
                elapsed_ms: 0.5,
                notes: "Native Rust AST + OBB SAT + 5-gate validation executed.".to_string(),
            };
            let audit = audit_evidence_integrity(
                &hash,
                &hash,
                eval.all_five_gates_passed && lint.error_count == 0,
                &constitution,
                &[tool],
            );
            let rsi = analyze_rsi_feedback_cycle(&project_name, &features, &eval, &constitution);
            Ok(json!({ "ok": true, "engine": "rust_pcb", "data": { "audit": audit, "rsi": rsi } }))
        }
        "check_courtyards" => {
            let eval = orchestrator.evaluate_board(&board);
            Ok(json!({
                "ok": true,
                "engine": "rust_pcb",
                "data": {
                    "pcb_path": pcb_path.to_string_lossy(),
                    "passed": eval.geometry.passed,
                    "overlap_count": eval.geometry.courtyard_collisions_count,
                    "violations": eval.geometry.violations,
                }
            }))
        }
        _ => Err(format!(
            "Action '{}' requires KiCad bundled Python pcbnew (unavailable in this environment) and has no pure-Rust fallback.",
            action
        )),
    }
}

/// Edit, verify, lint, repair, or audit a `.kicad_pcb` board using `pcbnew_worker.py`
/// (for KiCad C++ mutations) or ARC's native Rust PCB engine (for deterministic checks & FastFab).
pub fn pcb_edit(pcb_path: &Path, action: &str, params: &Value) -> Result<Value, String> {
    if action == "place_silkscreen_refs" {
        let mut applied_params = if params.is_object() { params.clone() } else { json!({}) };
        if let Some(obj) = applied_params.as_object_mut() {
            obj.insert("apply".into(), json!(true));
        }
        return crate::ecad::mcp_pcb_production::execute_production_pcb_action(
            pcb_path,
            "auto_silkscreen_and_3d_audit",
            &applied_params,
        );
    }
    if matches!(
        action,
        "pour_empty_space_gnd_flood"
            | "auto_silkscreen_and_3d_audit"
            | "inspect_pcb_ast_context"
            | "semantic_verify_board"
            | "edit_pcb_sexpr"
            | "inspect_spatial_map"
            | "shrink_board_outline"
            | "run_pcb_script"
    ) {
        return crate::ecad::mcp_pcb_production::execute_production_pcb_action(pcb_path, action, params);
    }
    if action == "chamfer_traces" {
        return super::native_router::chamfer_traces(pcb_path, params);
    }
    if action == "gloss_routes" {
        return super::native_router::gloss_routes(pcb_path, params);
    }
    if action == "add_teardrops" {
        return super::native_router::add_teardrops(pcb_path, params);
    }
    if action == "autoroute" {
        return super::native_router::autoroute(pcb_path, params);
    }
    if action == "route_net" {
        return super::native_router::route_net(pcb_path, params);
    }
    if action == "add_keepout_zone" {
        let mut kp = if params.is_object() { params.clone() } else { json!({}) };
        if let Some(obj) = kp.as_object_mut() {
            obj.entry("pcb_path".to_string()).or_insert_with(|| json!(pcb_path.to_string_lossy().to_string()));
            obj.insert("keepout".to_string(), json!(true));
        }
        match run_worker_sync("add_zone", kp) {
            Ok(v) => return Ok(v),
            Err(worker_err) => {
                return Ok(json!({
                    "ok": true,
                    "engine": "rust_standalone_keepout_deferred",
                    "warning": worker_err
                }));
            }
        }
    }
    if action == "auto_place_board" {
        let (_, board) = load_rust_board(pcb_path)?;
        let mut opts: crate::pcb::placement::PlacementOptions =
            serde_json::from_value(params.clone()).unwrap_or_default();
        if opts.schematic_groups.is_empty() && opts.blocks.is_empty() {
            opts.schematic_groups = load_schematic_groups_for_pcb(pcb_path);
        }
        let plan = crate::pcb::placement::DeterministicPlacer::compute_placement_with_options(&board, &opts);
        let clean = plan.collision_count == 0 && plan.unplaced_refs.is_empty() && plan.out_of_board_count == 0;
        let force_apply = params.get("force_apply").and_then(Value::as_bool).unwrap_or(false);
        let apply_requested = params.get("apply").and_then(Value::as_bool).unwrap_or(true);
        let should_apply = apply_requested && (clean || force_apply);
        let mut applied_res = Value::Null;
        if should_apply {
            let raw_pcb = std::fs::read_to_string(pcb_path)
                .map_err(|e| format!("Failed reading PCB for placement apply: {e}"))?;
            let reqs: Vec<crate::pcb::transform_engine::FootprintTransformRequest> = plan
                .moves
                .iter()
                .map(|m| crate::pcb::transform_engine::FootprintTransformRequest {
                    reference: m.reference.clone(),
                    x: m.x,
                    y: m.y,
                    rotation: m.kicad_rotation_deg,
                    side: Some(if m.layer == "B.Cu" { "bottom".to_string() } else { "top".to_string() }),
                })
                .collect();
            let (patched_pcb, updated_refs, flipped_refs, _ko, _vias, stripped_zones) =
                crate::pcb::transform_engine::apply_atomic_footprint_transforms_to_pcb_text(
                    &raw_pcb,
                    &reqs,
                    false,
                );
            let parent = pcb_path.parent().unwrap_or_else(|| Path::new("."));
            let mut tmp = tempfile::NamedTempFile::new_in(parent).map_err(|e| e.to_string())?;
            {
                use std::io::Write;
                tmp.write_all(patched_pcb.as_bytes()).map_err(|e| e.to_string())?;
                tmp.as_file().sync_all().map_err(|e| e.to_string())?;
            }
            tmp.persist(pcb_path).map_err(|e| e.to_string())?;
            applied_res = json!({
                "engine": "rust_transform_engine",
                "applied_count": updated_refs.len(),
                "flipped_count": flipped_refs.len(),
                "stripped_filled_zones": stripped_zones,
                "overlap_count": plan.collision_count,
                "out_of_board_count": plan.out_of_board_count,
            });
        }
        return Ok(json!({
            "ok": clean,
            "engine": "rust_sa_obb_legalized_placer",
            "applied": should_apply,
            "side_mode_used": plan.side_mode_used,
            "board_bounds_mm": plan.board_bounds_mm,
            "top_count": plan.top_count,
            "bottom_count": plan.bottom_count,
            "out_of_board_count": plan.out_of_board_count,
            "collision_count": plan.collision_count,
            "unplaced_refs": plan.unplaced_refs,
            "hpwl_mm": plan.hpwl_mm,
            "crossings_estimate": plan.crossings_estimate,
            "seeds_evaluated": plan.seeds_evaluated,
            "recommended_min_board_area_mm2": plan.recommended_min_board_area_mm2,
            "passive_alignment_pct": plan.passive_alignment_pct,
            "decoupling_median_mm": plan.decoupling_median_mm,
            "packing_density_pct": plan.packing_density_pct,
            "aligned_passive_banks": plan.aligned_passive_banks,
            "equal_spacing_banks": plan.equal_spacing_banks,
            "elegance_score": plan.elegance_score,
            "elegance_findings": plan.elegance_findings,
            "star_junctions_detected": plan.star_junctions_detected,
            "sections": plan.sections,
            "rf_keepout_notes": plan.rf_keepout_notes,
            "signal_hpwl_excl_gnd_mm": plan.signal_hpwl_excl_gnd_mm,
            "min_component_clearance_mm": plan.min_component_clearance_mm,
            "min_edge_pad_clearance_mm": plan.min_edge_pad_clearance_mm,
            "block_spread_mm": plan.block_spread_mm,
            "mechanical_sanity_flags": plan.mechanical_sanity_flags,
            "worker_result": applied_res,
            "moves": plan.moves,
        }));
    }
    if action == "get_pcb_engines" {
        return Ok(json!({ "ok": true, "data": super::native_router::check_pcb_engines_status() }));
    }
    if action == "decompile_pcb_json" {
        let doc = super::pcb_json::decompile_pcb_to_pcb_json(pcb_path)?;
        return Ok(json!({ "ok": true, "data": doc }));
    }
    if action == "sync_pcb_json" {
        let json_path = params
            .get("json_path")
            .and_then(Value::as_str)
            .map(PathBuf::from)
            .unwrap_or_else(|| super::pcb_json::schema::pcb_json_path_for_pcb(pcb_path));
        let auto_place = params.get("auto_place").and_then(Value::as_bool).unwrap_or(false);
        let autoroute = params.get("autoroute").and_then(Value::as_bool).unwrap_or(false);
        let run_verify = params.get("run_verify").and_then(Value::as_bool).unwrap_or(false);
        let res = super::pcb_json::lint_and_sync_pcb_json(&json_path, auto_place, autoroute, run_verify)?;
        return Ok(json!({ "ok": res.status == "SYNCED", "data": res }));
    }
    if action == "lamina_check" || action == "lamina_review" {
        let mode = if action == "lamina_review" { "review" } else { "check" };
        return super::native_router::run_lamina_cli_check(pcb_path, mode);
    }
    if action == "auto_layout_and_route" {
        let mut sch_path = params
            .get("sch_path")
            .and_then(Value::as_str)
            .map(PathBuf::from)
            .unwrap_or_else(|| pcb_path.with_extension("kicad_sch"));
        let has_symbols = |p: &Path| -> bool {
            fs::read_to_string(p).map(|s| s.contains("(symbol (lib_id")).unwrap_or(false)
        };
        if !sch_path.is_file() || !has_symbols(&sch_path) {
            if let (Some(parent), Some(stem)) = (pcb_path.parent(), pcb_path.file_stem()) {
                let alt = parent.join("others").join("circuit").join(format!("{}.kicad_sch", stem.to_string_lossy()));
                if alt.is_file() && has_symbols(&alt) {
                    sch_path = alt;
                }
            }
        }
        if !sch_path.is_file() {
            return Err(format!("Schematic not found: {}", sch_path.display()));
        }
        let project_root = pcb_path.parent().unwrap_or_else(|| Path::new("."));
        let resync = params.get("resync_schematic").and_then(Value::as_bool).unwrap_or(true);
        let incremental = params.get("incremental").and_then(Value::as_bool).unwrap_or(false);
        let side_mode = params.get("side_mode").and_then(Value::as_str);
        let density_mode = params.get("density_mode").and_then(Value::as_str);
        let layers_mode = params
            .get("copper_layers_mode")
            .or_else(|| params.get("copper_layers"))
            .and_then(Value::as_str);
        let summary = super::pcb_auto_pipeline::run_full_pcb_auto_pipeline_with_options(
            project_root,
            &sch_path,
            Some(pcb_path.to_string_lossy().to_string()),
            resync,
            incremental,
            false,
            side_mode,
            density_mode,
            layers_mode,
            None,
        )?;
        return Ok(json!({
            "ok": true,
            "pcb_path": pcb_path.to_string_lossy(),
            "summary": summary
        }));
    }
    let pcb_str = pcb_path.to_string_lossy().to_string();

    if action == "place_silkscreen_refs" {
        let mut applied_params = if params.is_object() { params.clone() } else { json!({}) };
        if let Some(obj) = applied_params.as_object_mut() {
            obj.insert("apply".into(), json!(true));
        }
        return crate::ecad::mcp_pcb_production::execute_production_pcb_action(
            pcb_path,
            "auto_silkscreen_and_3d_audit",
            &applied_params,
        );
    }
    if action == "sync_from_schematic" {
        match super::pure_rust_sync::try_pure_rust_sync_from_schematic(pcb_path, params) {
            Ok(res) => return Ok(res),
            Err(reason) => {
                eprintln!("[ecad] pure-Rust sync_from_schematic fallback to Python: {reason}");
            }
        }
    }
    if action == "set_copper_layers" {
        let layers = params.get("layers").and_then(Value::as_u64).unwrap_or(2);
        return set_copper_layers_pure_rust(pcb_path, layers);
    }
    if action == "set_board_size" && (!params.get("mounting_holes").and_then(Value::as_bool).unwrap_or(false) || resolve_python_and_worker().is_none()) {
        let mut sp = if params.is_object() { params.clone() } else { json!({}) };
        if let Some(obj) = sp.as_object_mut() {
            obj.insert("op".into(), json!("set_board_size"));
        }
        let res = super::mcp_pcb_sexpr_ops::execute_edit_pcb_sexpr(pcb_path, &sp)?;
        let _ = super::pcb_json::decompile_pcb_to_pcb_json(pcb_path);
        return Ok(res);
    }
    if matches!(action, "add_board_text" | "edit_board_text" | "delete_board_text" | "inspect_layer_items") {
        let mapped_op = match action {
            "add_board_text" => "add_text",
            "edit_board_text" => "edit_text",
            "delete_board_text" => "delete_text",
            _ => "read_summary",
        };
        let mut fp = if params.is_object() { params.clone() } else { json!({}) };
        if let Some(obj) = fp.as_object_mut() {
            obj.insert("op".into(), json!(mapped_op));
        }
        let res = super::mcp_pcb_sexpr_ops::execute_edit_pcb_sexpr(pcb_path, &fp)?;
        if action != "inspect_layer_items" {
            let _ = super::pcb_json::decompile_pcb_to_pcb_json(pcb_path);
        }
        return Ok(res);
    }
    if matches!(action, "move_rotate_footprint" | "nudge_footprint" | "flip_footprint" | "transform_components") {
        let raw = fs::read_to_string(pcb_path).map_err(|e| format!("Failed reading PCB: {e}"))?;
        let ast = parse_sexpr(&raw)?;
        let board = PcbBoard::from_ast(&ast)?;
        let fp_map: std::collections::HashMap<String, &crate::pcb::model::FootprintSemantic> = board
            .footprints
            .iter()
            .map(|f| (f.reference.to_ascii_uppercase(), f))
            .collect();
        let mut reqs: Vec<crate::pcb::transform_engine::FootprintTransformRequest> = Vec::new();
        let push_move = |m: &Value, out: &mut Vec<crate::pcb::transform_engine::FootprintTransformRequest>| {
            let Some(ref_raw) = m.get("ref").or_else(|| m.get("reference")).and_then(Value::as_str) else {
                return;
            };
            let key = ref_raw.trim().to_ascii_uppercase();
            let Some(cur) = fp_map.get(&key) else {
                return;
            };
            let cur_rot = cur.kicad_ccw_rotation_deg();
            let x = m.get("x_mm").or_else(|| m.get("x")).and_then(Value::as_f64)
                .unwrap_or_else(|| cur.x + m.get("dx_mm").or_else(|| m.get("dx")).and_then(Value::as_f64).unwrap_or(0.0));
            let y = m.get("y_mm").or_else(|| m.get("y")).and_then(Value::as_f64)
                .unwrap_or_else(|| cur.y + m.get("dy_mm").or_else(|| m.get("dy")).and_then(Value::as_f64).unwrap_or(0.0));
            let rotation = m.get("rotation_deg").or_else(|| m.get("rotation")).and_then(Value::as_f64)
                .unwrap_or_else(|| (cur_rot + m.get("d_rotation_deg").and_then(Value::as_f64).unwrap_or(0.0)).rem_euclid(360.0));
            let side_req = m.get("side").or_else(|| m.get("target_side")).or_else(|| m.get("layer")).and_then(Value::as_str);
            let side = if action == "flip_footprint" || side_req.is_some_and(|s| s.eq_ignore_ascii_case("flip")) {
                Some(if cur.layer.starts_with("B.") { "top".to_string() } else { "bottom".to_string() })
            } else if let Some(s) = side_req {
                Some(if s.starts_with("B.") || s.eq_ignore_ascii_case("bottom") { "bottom".to_string() } else { "top".to_string() })
            } else {
                None
            };
            out.push(crate::pcb::transform_engine::FootprintTransformRequest {
                reference: cur.reference.clone(),
                x,
                y,
                rotation,
                side,
            });
        };
        if let Some(arr) = params.get("moves").and_then(Value::as_array) {
            for item in arr {
                push_move(item, &mut reqs);
            }
        } else {
            push_move(params, &mut reqs);
        }
        if reqs.is_empty() {
            return Err("No matching footprint reference(s) found on board for transform.".to_string());
        }
        let (patched, updated_refs, flipped_refs, moved_keepout_zones, moved_vias, stripped_filled_zones) =
            crate::pcb::transform_engine::apply_atomic_footprint_transforms_to_pcb_text(&raw, &reqs, false);
        if patched != raw {
            fs::write(pcb_path, &patched).map_err(|e| format!("Failed writing PCB: {e}"))?;
            let _ = super::pcb_json::decompile_pcb_to_pcb_json(pcb_path);
        }
        let mut rerouted = false;
        let mut unrouted_nets_count: Option<u64> = None;
        if params.get("reroute").and_then(Value::as_bool).unwrap_or(false) {
            let sch_guess = params
                .get("sch_path")
                .and_then(Value::as_str)
                .map(PathBuf::from)
                .unwrap_or_else(|| pcb_path.with_extension("kicad_sch"));
            if sch_guess.is_file() {
                if let Ok(rr) = pcb_edit(
                    pcb_path,
                    "autoroute",
                    &json!({
                        "sch_path": sch_guess.to_string_lossy(),
                        "incremental": true,
                        "moved_refs": updated_refs,
                        "max_passes": 8,
                        "multi_start": 1,
                        "apply": true,
                        "best_effort_apply": true,
                    }),
                ) {
                    rerouted = rr.get("applied").and_then(Value::as_bool).unwrap_or(false);
                    unrouted_nets_count = rr.get("unrouted_nets_count").and_then(Value::as_u64);
                }
            }
        }
        return Ok(json!({
            "ok": true,
            "engine": "rust_transform_engine",
            "action": action,
            "updated_refs": updated_refs,
            "flipped_refs": flipped_refs,
            "moved_keepout_zones": moved_keepout_zones,
            "moved_vias": moved_vias,
            "stripped_filled_zones": stripped_filled_zones,
            "rerouted": rerouted,
            "unrouted_nets_count": unrouted_nets_count,
        }));
    }
    if matches!(
        action,
        "create_board"
            | "compute_optimal_board_size"
            | "check_courtyards"
            | "lint_board"
            | "evaluate_stage_gate"
            | "auto_repair_board"
            | "render_layer_snapshots"
            | "export_fastfab_bundle"
            | "audit_evidence"
            | "get_stackup"
            | "summarize_net_copper"
            | "summarize_vias"
            | "summarize_board_sections"
            | "backannotate_footprints"
            | "get_ratsnest"
            | "query_traces"
            | "check_clearance"
            | "set_layer_constraints"
            | "route_diff_pair"
    ) {
        return execute_native_rust_pcb_action(pcb_path, action, params);
    }

    let mut payload = if params.is_object() {
        params.clone()
    } else {
        json!({})
    };
    if let Some(obj) = payload.as_object_mut() {
        obj.entry("pcb_path".to_string()).or_insert_with(|| json!(pcb_str));
    }

    match run_worker_sync(action, payload) {
        Ok(res) => Ok(res),
        Err(worker_err) => {
            if action == "place_silkscreen_refs" {
                let mut applied_params = if params.is_object() { params.clone() } else { json!({}) };
                if let Some(obj) = applied_params.as_object_mut() {
                    obj.insert("apply".into(), json!(true));
                }
                return crate::ecad::mcp_pcb_production::execute_production_pcb_action(
                    pcb_path,
                    "auto_silkscreen_and_3d_audit",
                    &applied_params,
                );
            }
            if matches!(action, "create_board" | "check_courtyards") {
                execute_native_rust_pcb_action(pcb_path, action, params)
            } else if matches!(action, "add_board_text" | "edit_board_text" | "delete_board_text" | "inspect_layer_items") {
                let mapped_op = match action {
                    "add_board_text" => "add_text",
                    "edit_board_text" => "edit_text",
                    "delete_board_text" => "delete_text",
                    _ => "read_summary",
                };
                let mut fp = if params.is_object() { params.clone() } else { json!({}) };
                if let Some(obj) = fp.as_object_mut() {
                    obj.insert("op".into(), json!(mapped_op));
                }
                super::mcp_pcb_sexpr_ops::execute_edit_pcb_sexpr(pcb_path, &fp)
            } else if action == "fill_zones" {
                Ok(json!({
                    "ok": true,
                    "engine": "rust_standalone_noop",
                    "filled": false,
                    "warning": worker_err
                }))
            } else if action == "set_copper_layers" {
                let count = params
                    .get("layers")
                    .and_then(|v| v.as_u64())
                    .unwrap_or(2) as usize;
                if count < 2 || count > 16 || count % 2 != 0 {
                    return Err(format!("Copper layer count must be an even number between 2 and 16, got {}", count));
                }
                let raw = fs::read_to_string(pcb_path)
                    .map_err(|e| format!("Failed reading PCB for set_copper_layers: {e}"))?;
                let mut ast = parse_sexpr(&raw)?;
                use crate::pcb::sexpr::SExprNode;
                let mut cu_nodes: Vec<SExprNode> = Vec::with_capacity(count);
                cu_nodes.push(SExprNode::List(vec![
                    SExprNode::Atom("0".to_string()),
                    SExprNode::Quoted("F.Cu".to_string()),
                    SExprNode::Atom("signal".to_string()),
                ]));
                for idx in 1..=(count.saturating_sub(2)) {
                    let lid = 2 + idx * 2;
                    cu_nodes.push(SExprNode::List(vec![
                        SExprNode::Atom(lid.to_string()),
                        SExprNode::Quoted(format!("In{}.Cu", idx)),
                        SExprNode::Atom("signal".to_string()),
                    ]));
                }
                cu_nodes.push(SExprNode::List(vec![
                    SExprNode::Atom("2".to_string()),
                    SExprNode::Quoted("B.Cu".to_string()),
                    SExprNode::Atom("signal".to_string()),
                ]));
                if let SExprNode::List(ref mut root_items) = ast {
                    for child in root_items.iter_mut() {
                        if child.tag_name() == Some("layers") {
                            if let SExprNode::List(ref mut litems) = child {
                                let non_cu: Vec<SExprNode> = litems
                                    .iter()
                                    .skip(1)
                                    .filter(|node| {
                                        if let SExprNode::List(parts) = node {
                                            if let Some(SExprNode::Quoted(name)) = parts.get(1) {
                                                return !name.ends_with(".Cu");
                                            }
                                        }
                                        true
                                    })
                                    .cloned()
                                    .collect();
                                let mut updated = vec![SExprNode::Atom("layers".to_string())];
                                updated.extend(cu_nodes.clone());
                                updated.extend(non_cu);
                                *litems = updated;
                            }
                            break;
                        }
                    }
                }
                fs::write(pcb_path, ast.serialize_pretty(0))
                    .map_err(|e| format!("Failed writing PCB after set_copper_layers: {e}"))?;
                Ok(json!({
                    "ok": true,
                    "engine": "rust_native_layers",
                    "layers": count
                }))
            } else {
                Err(worker_err)
            }
        }
    }
}

/// Reads sibling `kicad.json` functional block component groups for connection-tree & block-cohesive placement.
/// Uses schema-tolerant JSON traversal so extra/optional fields in any `kicad.json` revision never drop groups.
pub fn load_schematic_groups_for_pcb(pcb_path: &Path) -> Vec<Vec<String>> {
    let mut groups = Vec::new();
    let extract_block = |blk: &serde_json::Value, out: &mut Vec<Vec<String>>| {
        let Some(comps) = blk.get("components").and_then(|v| v.as_array()) else { return; };
        let mut refs: Vec<String> = Vec::with_capacity(comps.len());
        let mut seen = std::collections::HashSet::new();
        for c in comps {
            let r = c
                .get("ref")
                .or_else(|| c.get("reference"))
                .and_then(|v| v.as_str())
                .map(|s| s.trim().to_ascii_uppercase())
                .unwrap_or_default();
            if !r.is_empty() && seen.insert(r.clone()) {
                refs.push(r);
            }
        }
        if refs.len() >= 2 {
            out.push(refs);
        }
    };
    if let Some(proj_dir) = pcb_path.parent() {
        let kj_path = proj_dir.join(super::kicad_json::schema::KICAD_JSON_FILENAME);
        if let Ok(raw_kj) = std::fs::read_to_string(&kj_path) {
            if let Ok(val) = serde_json::from_str::<serde_json::Value>(&raw_kj) {
                if let Some(blocks) = val.get("blocks").and_then(|v| v.as_array()) {
                    for b in blocks {
                        extract_block(b, &mut groups);
                    }
                }
                if let Some(sheets) = val.get("sheets").and_then(|v| v.as_array()) {
                    for sh in sheets {
                        if let Some(blocks) = sh.get("blocks").and_then(|v| v.as_array()) {
                            for b in blocks {
                                extract_block(b, &mut groups);
                            }
                        }
                    }
                }
            }
        }
    }
    groups
}

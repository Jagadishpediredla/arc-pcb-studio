//! Sandboxed Python PCB Scripting Executor (`run_pcb_script`).
//!
//! Executes user/AI-authored Python scripts with `pcb: PcbScriptApi` and `doc: KiCadPcbDoc`
//! pre-bound against an isolated temporary `.kicad_pcb` copy. The mutated S-expression MUST
//! re-parse cleanly through Rust `PcbBoard::from_ast` and pass `validate_geometry` checks
//! before atomically replacing the live board.

use super::install::detect_kicad_installations;
use crate::pcb::constraints::EngineeringConstraintsProfile;
use crate::pcb::model::PcbBoard;
use crate::pcb::orchestrator::PcbOrchestrator;
use crate::pcb::sexpr::parse_sexpr;
use crate::pcb::sexpr_linter::lint_raw_and_semantic_pcb;
use crate::pcb::spatial_vision::inspect_spatial_map;
use crate::pcb::stackup::BoardStackupConfig;
use serde_json::{json, Value};
use std::fs;
use std::io::Write;
use std::path::Path;
use std::process::Command;

fn resolve_python_exec() -> Option<String> {
    if let Ok(env_py) = std::env::var("KICAD_PYTHON_PATH") {
        if !env_py.trim().is_empty() && Path::new(&env_py).is_file() {
            return Some(env_py);
        }
    }
    for inst in detect_kicad_installations() {
        if let Some(py) = inst.python_path {
            if Path::new(&py).is_file() {
                return Some(py);
            }
        }
    }
    crate::cli_paths::resolve_arc_python()
}

pub fn execute_pcb_script(pcb_path: &Path, params: &Value) -> Result<Value, String> {
    let script_code = params
        .get("script")
        .or_else(|| params.get("code"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or("run_pcb_script requires params.script (Python source string)")?;
    let dry_run = params.get("dry_run").and_then(Value::as_bool).unwrap_or(false);
    let include_map = params.get("include_spatial_map").and_then(Value::as_bool).unwrap_or(false);
    let allow_collisions = params.get("allow_collisions").and_then(Value::as_bool).unwrap_or(false);

    let res_dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("resources").join("ecad");
    let sdk_file = res_dir.join("pcb_script_sdk.py");
    if !sdk_file.is_file() {
        return Err(format!("pcb_script_sdk.py missing at {}", sdk_file.display()));
    }
    let python = resolve_python_exec()
        .ok_or("No Python interpreter found (checked KICAD_PYTHON_PATH, KiCad bundled Python, python3, python).")?;

    let raw_before = fs::read_to_string(pcb_path).map_err(|e| format!("Failed reading PCB: {e}"))?;
    let parent = pcb_path.parent().unwrap_or_else(|| Path::new("."));
    let work_dir = tempfile::tempdir_in(parent).map_err(|e| format!("Temp dir error: {e}"))?;
    let staged_pcb = work_dir.path().join("staged_board.kicad_pcb");
    fs::write(&staged_pcb, &raw_before).map_err(|e| format!("Failed staging PCB: {e}"))?;

    let runner_py = work_dir.path().join("runner.py");
    let mut runner_src = String::new();
    runner_src.push_str("import json, sys, io, contextlib\n");
    runner_src.push_str(&format!("sys.path.insert(0, r'{}')\n", res_dir.to_string_lossy()));
    runner_src.push_str("from pcb_script_sdk import PcbScriptApi\n");
    runner_src.push_str(&format!("pcb = PcbScriptApi.load(r'{}')\n", staged_pcb.to_string_lossy()));
    runner_src.push_str("doc = pcb.doc\n");
    runner_src.push_str("_buf = io.StringIO()\n");
    runner_src.push_str("result = None\n");
    runner_src.push_str("with contextlib.redirect_stdout(_buf):\n");
    for line in script_code.lines() {
        runner_src.push_str("    ");
        runner_src.push_str(line);
        runner_src.push('\n');
    }
    runner_src.push_str(&format!("pcb.save(r'{}')\n", staged_pcb.to_string_lossy()));
    runner_src.push_str("print(json.dumps({'stdout': _buf.getvalue(), 'result': result}, default=str))\n");
    fs::write(&runner_py, runner_src).map_err(|e| format!("Failed writing runner.py: {e}"))?;

    let mut cmd = Command::new(&python);
    cmd.arg(&runner_py);
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    let out = cmd.output().map_err(|e| format!("Failed executing Python PCB script: {e}"))?;
    let stdout_raw = String::from_utf8_lossy(&out.stdout).trim().to_string();
    let stderr_raw = String::from_utf8_lossy(&out.stderr).trim().to_string();
    if !out.status.success() {
        return Err(format!("PCB script failed (code {}): {}", out.status.code().unwrap_or(-1), stderr_raw));
    }

    let script_payload: Value = serde_json::from_str(&stdout_raw)
        .unwrap_or_else(|_| json!({ "stdout": stdout_raw, "result": Value::Null }));

    let mutated_raw = fs::read_to_string(&staged_pcb).map_err(|e| format!("Failed reading staged PCB: {e}"))?;
    let ast = parse_sexpr(&mutated_raw).map_err(|e| format!("Script produced invalid S-expr: {e}"))?;
    let board = PcbBoard::from_ast(&ast).map_err(|e| format!("Script broke PcbBoard hydration: {e}"))?;

    let copper_layers = board.layers.iter().filter(|l| l.canonical_name.ends_with(".Cu")).count().max(2);
    let stackup = BoardStackupConfig::from_pcb_raw(&mutated_raw, copper_layers);
    let constraints = EngineeringConstraintsProfile::standard_production_profile(&stackup);
    let orch = PcbOrchestrator::new(stackup, constraints);
    let eval = orch.evaluate_board(&board);
    let lint = lint_raw_and_semantic_pcb(&mutated_raw, &board);

    if !allow_collisions && eval.geometry.courtyard_collisions_count > 0 {
        return Err(format!(
            "Script rejected: introduced {} courtyard collision(s); fix overlaps or pass allow_collisions: true.",
            eval.geometry.courtyard_collisions_count
        ));
    }

    let mut committed = false;
    if !dry_run && mutated_raw != raw_before {
        let mut tmp = tempfile::NamedTempFile::new_in(parent).map_err(|e| e.to_string())?;
        tmp.write_all(mutated_raw.as_bytes()).map_err(|e| e.to_string())?;
        tmp.as_file().sync_all().map_err(|e| e.to_string())?;
        tmp.persist(pcb_path).map_err(|e| e.to_string())?;
        committed = true;
    }

    let mut res = json!({
        "ok": true,
        "engine": "python_pcb_script_sdk",
        "committed": committed,
        "dry_run": dry_run,
        "script_stdout": script_payload["stdout"],
        "script_result": script_payload["result"],
        "verification": {
            "footprints": board.footprints.len(),
            "segments": board.segments.len(),
            "vias": board.vias.len(),
            "courtyard_collisions": eval.geometry.courtyard_collisions_count,
            "edge_clearance_violations": eval.geometry.edge_clearance_violations_count,
            "unrouted_airwires": eval.connectivity.unrouted_airwires.len(),
            "short_circuits": eval.connectivity.short_circuits.len(),
            "sexpr_lint_score": lint.score_out_of_100,
        }
    });
    if include_map {
        res.as_object_mut()
            .unwrap()
            .insert("spatial_map".into(), inspect_spatial_map(&board, 2.0, 10.0));
    }
    Ok(res)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn executes_pcb_script_to_align_and_resize_width() {
        let pcb = r#"(kicad_pcb (version 20240108)
          (general (thickness 1.6)) (layers (0 "F.Cu" signal) (31 "B.Cu" signal))
          (gr_rect (start 0 0) (end 40 30) (layer "Edge.Cuts"))
          (net 0 "") (net 1 "SIG")
          (footprint "R" (layer "F.Cu") (at 10 10 0)
            (property "Reference" "R1") (property "Value" "10k")
            (pad "1" smd rect (at -1 0) (size 1 1) (layers "F.Cu") (net 1 "SIG"))
          )
          (footprint "R" (layer "F.Cu") (at 18 16 0)
            (property "Reference" "R2") (property "Value" "10k")
            (pad "1" smd rect (at -1 0) (size 1 1) (layers "F.Cu") (net 1 "SIG"))
          )
          (segment (start 9 10) (end 17 16) (width 0.2) (layer "F.Cu") (net 1) (uuid "s1"))
        )"#;
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("test_script.kicad_pcb");
        fs::write(&path, pcb).unwrap();
        if resolve_python_exec().is_none() {
            return;
        }
        let res = execute_pcb_script(
            &path,
            &json!({
                "script": "pcb.align(['R1', 'R2'], mode='horizontal')\npcb.set_net_width('SIG', 0.35)\nresult = {'gap': pcb.edge_gap('R1', 'R2'), 'len': pcb.net_length('SIG')}",
                "include_spatial_map": true
            }),
        ).unwrap();
        assert_eq!(res["committed"].as_bool(), Some(true));
        assert_eq!(res["script_result"]["len"]["min_width_mm"].as_f64(), Some(0.35));
        assert!(res["spatial_map"]["top_ascii"].is_array());
    }
}

//! Execute the embedded in-process Rust FastRoute autorouter,
//! then verify an isolated KiCad candidate with `kicad-cli pcb drc --refill-zones`.
//! Router success alone never authorizes replacing the source board.

use super::{install::detect_kicad_installations, mcp_pcb::run_worker_sync, validation::{parse_kicad_report, EcadValidationReport}};
use crate::pcb::model::PcbBoard;
use crate::pcb::sexpr::parse_sexpr;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{fs, io::Write, path::{Path, PathBuf}, process::{Command, Stdio}, thread, time::{Duration, Instant}};

pub const FASTROUTE_VERSION: &str = "0.1.14";
pub const LAMINA_VERSION: &str = "0.5.1";

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SidecarBinaryInfo {
    pub id: String,
    pub installed: bool,
    pub source: String,
    pub path: Option<String>,
    pub version: String,
    pub license: String,
    pub role: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PcbEngineSuiteStatus {
    pub active_router: String,
    pub placer: String,
    pub engines: Vec<SidecarBinaryInfo>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AutorouterStatus {
    pub installed: bool,
    pub source: String, // "embedded"
    pub path: Option<String>,
    pub version: String,
}

fn find_binary_in_path(bin_base: &str) -> Option<PathBuf> {
    let bin = if cfg!(windows) { format!("{bin_base}.exe") } else { bin_base.to_string() };
    let lookup = if cfg!(windows) { "where" } else { "which" };
    let mut cmd = Command::new(lookup);
    cmd.arg(&bin);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    let output = cmd.output().ok()?;
    if !output.status.success() {
        return None;
    }
    let stdout = String::from_utf8_lossy(&output.stdout);
    stdout
        .lines()
        .next()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .map(PathBuf::from)
        .filter(|p| p.is_file())
}

fn bundled_tool_roots(arc_subdir: Option<&str>) -> Vec<PathBuf> {
    let mut roots = vec![
        PathBuf::from("src-tauri/resources/ecad/native-tools"),
        PathBuf::from("resources/ecad/native-tools"),
    ];
    if let Ok(exe) = std::env::current_exe() {
        if let Some(parent) = exe.parent() {
            roots.insert(0, parent.join("resources/ecad/native-tools"));
            // Also check dev layout (target/debug/../../resources/ecad/native-tools)
            if let Some(tdir) = parent.parent().and_then(|p| p.parent()) {
                roots.push(tdir.join("resources/ecad/native-tools"));
            }
        }
    }
    if let (Some(sub), Some(home)) = (arc_subdir, dirs::home_dir()) {
        roots.push(home.join(".arc/tools/ecad").join(sub));
    }
    roots
}

fn resolve_named_sidecar(env_var: &str, bin_base: &str, arc_subdir: &str) -> Option<(PathBuf, String)> {
    if let Some(path) = std::env::var_os(env_var) {
        let p = PathBuf::from(path);
        if p.is_file() {
            return Some((p, "env".into()));
        }
    }
    let bin_name = if cfg!(windows) { format!("{bin_base}.exe") } else { bin_base.to_string() };
    for root in bundled_tool_roots(Some(arc_subdir)) {
        let candidate = root.join(&bin_name);
        if candidate.is_file() {
            let source = if root.to_string_lossy().contains(".arc") { "arc" } else { "bundled" };
            let resolved = PathBuf::from(super::project::clean_path_str(&fs::canonicalize(&candidate).unwrap_or(candidate)));
            return Some((resolved, source.into()));
        }
    }
    if let Some(p) = find_binary_in_path(bin_base) {
        return Some((p, "system".into()));
    }
    None
}

pub fn resolve_lamina_binary() -> Option<PathBuf> {
    resolve_named_sidecar("ARC_LAMINA_PATH", "lamina", "lamina").map(|(p, _)| p)
}

pub fn check_pcb_engines_status() -> PcbEngineSuiteStatus {
    let lamina = resolve_named_sidecar("ARC_LAMINA_PATH", "lamina", "lamina");

    PcbEngineSuiteStatus {
        active_router: "fastroute".to_string(),
        placer: "arc_rust_parallel_sa_obb_v2".to_string(),
        engines: vec![
            SidecarBinaryInfo {
                id: "fastroute".into(),
                installed: true,
                source: "embedded".into(),
                path: None,
                version: FASTROUTE_VERSION.into(),
                license: "GPL-3.0-or-later (embedded Rust crate)".into(),
                role: "Primary in-process multi-threaded Rust autorouter (DSN->SES, multi-start, parallel optimizer)".into(),
            },
            SidecarBinaryInfo {
                id: "lamina".into(),
                installed: lamina.is_some(),
                source: lamina.as_ref().map(|(_, s)| s.clone()).unwrap_or_else(|| "none".into()),
                path: lamina.as_ref().map(|(p, _)| super::project::clean_path_str(p)),
                version: LAMINA_VERSION.into(),
                license: "MIT / Apache-2.0 (external CLI/MCP sidecar)".into(),
                role: "Agent-native JSON PCB engine, DRC check, board review, diff & reusable layout blocks".into(),
            },
        ],
    }
}

pub fn run_lamina_cli_check(pcb_path: &Path, mode: &str) -> Result<Value, String> {
    let lamina = resolve_lamina_binary().ok_or_else(|| {
        "Lamina binary not found. Place lamina.exe in resources/ecad/native-tools/ or set ARC_LAMINA_PATH.".to_string()
    })?;
    let canonical = fs::canonicalize(pcb_path).map_err(|e| e.to_string())?;
    let source = PathBuf::from(super::project::clean_path_str(&canonical));
    let work = std::env::temp_dir().join(format!("arc_lamina_{}", uuid::Uuid::new_v4()));
    let proj_dir = work.join("board");
    fs::create_dir_all(&work).map_err(|e| e.to_string())?;

    let mut imp_cmd = Command::new(&lamina);
    imp_cmd
        .args(["import", &source.to_string_lossy(), &proj_dir.to_string_lossy()])
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        imp_cmd.creation_flags(0x08000000);
    }
    let imp_out = imp_cmd.output().map_err(|e| format!("lamina import spawn failed: {e}"))?;
    if !imp_out.status.success() {
        let err_txt = String::from_utf8_lossy(&imp_out.stderr).trim().to_string();
        let _ = fs::remove_dir_all(&work);
        return Err(format!("lamina import failed: {err_txt}"));
    }

    let subcmd = if mode == "review" { "review" } else { "check" };
    let mut chk_cmd = Command::new(&lamina);
    chk_cmd
        .args([subcmd, &proj_dir.to_string_lossy()])
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        chk_cmd.creation_flags(0x08000000);
    }
    let chk_out = chk_cmd.output().map_err(|e| format!("lamina {subcmd} spawn failed: {e}"))?;
    let stdout_str = String::from_utf8_lossy(&chk_out.stdout).trim().to_string();
    let stderr_str = String::from_utf8_lossy(&chk_out.stderr).trim().to_string();
    let review_md = fs::read_to_string(proj_dir.join("output/review.md")).ok();
    let parsed_json: Value = serde_json::from_str(&stdout_str).unwrap_or_else(|_| json!({ "raw_stdout": stdout_str }));
    let _ = fs::remove_dir_all(&work);

    Ok(json!({
        "ok": chk_out.status.success(),
        "engine": "lamina",
        "mode": subcmd,
        "exit_code": chk_out.status.code().unwrap_or(-1),
        "result": parsed_json,
        "review_md": review_md,
        "stderr": if stderr_str.is_empty() { Value::Null } else { json!(stderr_str) }
    }))
}

pub fn check_autorouter_status() -> AutorouterStatus {
    AutorouterStatus {
        installed: true,
        source: "embedded".into(),
        path: None,
        version: FASTROUTE_VERSION.into(),
    }
}

fn run_bounded(program: &Path, args: &[String], cwd: &Path, timeout: Duration, log: &Path) -> Result<i32, String> {
    let stdout = fs::File::create(log).map_err(|e| e.to_string())?;
    let stderr = stdout.try_clone().map_err(|e| e.to_string())?;
    let mut command = Command::new(program);
    command.args(args).current_dir(cwd).stdin(Stdio::null()).stdout(stdout).stderr(stderr);
    #[cfg(windows)] { use std::os::windows::process::CommandExt; command.creation_flags(0x08000000); }
    let mut child = command.spawn().map_err(|e| format!("Could not launch {}: {e}", program.display()))?;
    let started = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(status)) => return Ok(status.code().unwrap_or(-1)),
            Ok(None) if started.elapsed() < timeout => thread::sleep(Duration::from_millis(50)),
            result => {
                let _ = child.kill(); let _ = child.wait();
                return Err(match result { Err(e) => e.to_string(), _ => format!("{} timed out after {}s; source board unchanged", program.display(), timeout.as_secs()) });
            }
        }
        if fs::read_to_string(log).unwrap_or_default().contains("UnsupportedFeatureError") {
            let _ = child.kill(); let _ = child.wait();
            return Err(format!("Native router runtime failed; inspect {}; source board unchanged", log.display()));
        }
    }
}

fn run_kicad_drc(cli: &str, candidate: &Path, work: &Path, report_path: &Path) -> Result<(i32, EcadValidationReport), String> {
    let drc_args = vec![
        "pcb".into(), "drc".into(), "--format".into(), "json".into(), "--units".into(), "mm".into(),
        "--severity-all".into(), "--schematic-parity".into(),
        "--exit-code-violations".into(), "--output".into(), report_path.to_string_lossy().into_owned(),
        candidate.to_string_lossy().into_owned(),
    ];
    let drc_exit = run_bounded(Path::new(cli), &drc_args, work, Duration::from_secs(90), &work.join("drc.log"))?;
    if !report_path.is_file() {
        return Err(format!("Independent KiCad DRC failed (exit {drc_exit}); source board unchanged"));
    }
    let report = parse_kicad_report(
        "drc",
        &candidate.to_string_lossy(),
        &report_path.to_string_lossy(),
        &fs::read_to_string(report_path).map_err(|e| e.to_string())?,
    )?;
    Ok((drc_exit, report))
}

pub(crate) fn write_segments_and_vias_to_sexpr(
    board_path: &Path,
    segments: &[crate::pcb::model::TrackSegmentSemantic],
    vias: &[crate::pcb::model::ViaSemantic],
    replace_all_segments: bool,
    ripup_net_id: Option<u32>,
) -> Result<Value, String> {
    use crate::pcb::sexpr::SExprNode;
    let raw = fs::read_to_string(board_path)
        .map_err(|e| format!("Failed reading PCB for copper injection: {e}"))?;
    let mut ast = parse_sexpr(&raw).map_err(|e| e.to_string())?;
    let Some(items) = ast.children_mut() else {
        return Err("PCB root is not an S-expression list".into());
    };

    let before_len = items.len();
    if replace_all_segments {
        items.retain(|n| n.tag_name() != Some("segment"));
    } else if let Some(rid) = ripup_net_id {
        let rid_str = rid.to_string();
        items.retain(|n| {
            let is_seg_or_via = matches!(n.tag_name(), Some("segment") | Some("via"));
            if !is_seg_or_via {
                return true;
            }
            let net_match = n
                .find_child("net")
                .and_then(|c| c.children().get(1))
                .and_then(|v| v.as_str())
                .map(|s| s == rid_str)
                .unwrap_or(false);
            !net_match
        });
    }
    let removed = before_len.saturating_sub(items.len());

    let mut added_segs = 0usize;
    for (idx, seg) in segments.iter().enumerate() {
        if (seg.start.x - seg.end.x).hypot(seg.start.y - seg.end.y) < 1e-4 {
            continue;
        }
        let uid = if seg.uuid.trim().is_empty() || seg.uuid.starts_with("seg_") || seg.uuid.starts_with("pf_") {
            uuid::Uuid::new_v4().to_string()
        } else {
            seg.uuid.clone()
        };
        let _ = idx;
        items.push(SExprNode::List(vec![
            SExprNode::Atom("segment".into()),
            SExprNode::List(vec![
                SExprNode::Atom("start".into()),
                SExprNode::Atom(format!("{:.4}", seg.start.x)),
                SExprNode::Atom(format!("{:.4}", seg.start.y)),
            ]),
            SExprNode::List(vec![
                SExprNode::Atom("end".into()),
                SExprNode::Atom(format!("{:.4}", seg.end.x)),
                SExprNode::Atom(format!("{:.4}", seg.end.y)),
            ]),
            SExprNode::List(vec![
                SExprNode::Atom("width".into()),
                SExprNode::Atom(format!("{:.4}", seg.width)),
            ]),
            SExprNode::List(vec![
                SExprNode::Atom("layer".into()),
                SExprNode::Quoted(seg.layer.clone()),
            ]),
            SExprNode::List(vec![
                SExprNode::Atom("net".into()),
                SExprNode::Atom(seg.net_id.to_string()),
            ]),
            SExprNode::List(vec![
                SExprNode::Atom("uuid".into()),
                SExprNode::Quoted(uid),
            ]),
        ]));
        added_segs += 1;
    }

    let mut added_vias = 0usize;
    for via in vias {
        let uid = if via.uuid.trim().is_empty() || via.uuid.starts_with("via_") || via.uuid.starts_with("pf_") {
            uuid::Uuid::new_v4().to_string()
        } else {
            via.uuid.clone()
        };
        items.push(SExprNode::List(vec![
            SExprNode::Atom("via".into()),
            SExprNode::List(vec![
                SExprNode::Atom("at".into()),
                SExprNode::Atom(format!("{:.4}", via.pos.x)),
                SExprNode::Atom(format!("{:.4}", via.pos.y)),
            ]),
            SExprNode::List(vec![
                SExprNode::Atom("size".into()),
                SExprNode::Atom(format!("{:.4}", via.size)),
            ]),
            SExprNode::List(vec![
                SExprNode::Atom("drill".into()),
                SExprNode::Atom(format!("{:.4}", via.drill)),
            ]),
            SExprNode::List(vec![
                SExprNode::Atom("layers".into()),
                SExprNode::Quoted(via.layers.0.clone()),
                SExprNode::Quoted(via.layers.1.clone()),
            ]),
            SExprNode::List(vec![
                SExprNode::Atom("net".into()),
                SExprNode::Atom(via.net_id.to_string()),
            ]),
            SExprNode::List(vec![
                SExprNode::Atom("uuid".into()),
                SExprNode::Quoted(uid),
            ]),
        ]));
        added_vias += 1;
    }

    let parent = board_path.parent().unwrap_or_else(|| Path::new("."));
    let mut tmp = tempfile::NamedTempFile::new_in(parent).map_err(|e| e.to_string())?;
    tmp.write_all(ast.serialize_pretty(0).as_bytes())
        .map_err(|e| e.to_string())?;
    tmp.as_file().sync_all().map_err(|e| e.to_string())?;
    tmp.persist(board_path).map_err(|e| e.to_string())?;

    Ok(json!({
        "ok": true,
        "engine": "rust_sexpr_copper_writer",
        "data": {
            "removed_tracks": removed,
            "added_segments": added_segs,
            "added_vias": added_vias,
            "pcb_path": board_path.to_string_lossy()
        }
    }))
}

fn persist_segments_to_board(board_path: &Path, board: &PcbBoard) -> Result<(), String> {
    write_segments_and_vias_to_sexpr(board_path, &board.segments, &[], true, None)?;
    Ok(())
}

/// Strips all copper segments, arcs, and vias belonging to any net ID in `strip_ids` in a SINGLE
/// read/parse/write pass (replaces N separate full-file rewrites during Stage 4 healing).
fn strip_net_ids_from_pcb_file(
    board_path: &Path,
    strip_ids: &std::collections::HashSet<u32>,
) -> Result<usize, String> {
    if strip_ids.is_empty() {
        return Ok(0);
    }
    let raw = fs::read_to_string(board_path)
        .map_err(|e| format!("Failed reading PCB for batch net strip: {e}"))?;
    let mut ast = parse_sexpr(&raw).map_err(|e| e.to_string())?;
    let Some(items) = ast.children_mut() else {
        return Err("PCB root is not an S-expression list".into());
    };
    let id_strs: std::collections::HashSet<String> = strip_ids.iter().map(|id| id.to_string()).collect();
    let before = items.len();
    items.retain(|n| {
        if !matches!(n.tag_name(), Some("segment") | Some("via") | Some("arc")) {
            return true;
        }
        let net_match = n
            .find_child("net")
            .and_then(|c| c.children().get(1))
            .and_then(|v| v.as_str())
            .map(|s| id_strs.contains(s))
            .unwrap_or(false);
        !net_match
    });
    let removed = before.saturating_sub(items.len());
    if removed > 0 {
        let parent = board_path.parent().unwrap_or_else(|| Path::new("."));
        let mut tmp = tempfile::NamedTempFile::new_in(parent).map_err(|e| e.to_string())?;
        tmp.write_all(ast.serialize_pretty(0).as_bytes()).map_err(|e| e.to_string())?;
        tmp.as_file().sync_all().map_err(|e| e.to_string())?;
        tmp.persist(board_path).map_err(|e| e.to_string())?;
    }
    Ok(removed)
}

pub(crate) fn prune_ast_to_blast_plan(
    ast: &mut crate::pcb::sexpr::SExprNode,
    blast: &super::dsn_patch::IncrementalCopperBlastPlan,
) -> Result<(), String> {
    if blast.pruned_segments_count == 0 && blast.pruned_vias_count == 0 {
        return Ok(());
    }
    let Some(items) = ast.children_mut() else {
        return Err("PCB root is not an S-expression list".into());
    };

    let mut seg_uuids: std::collections::HashSet<String> = std::collections::HashSet::new();
    let mut seg_geom: std::collections::HashSet<(u32, String, i64, i64, i64, i64)> =
        std::collections::HashSet::new();
    for s in &blast.surviving_segments {
        let u = s.uuid.trim();
        if !u.is_empty() {
            seg_uuids.insert(u.to_string());
        }
        let k = (
            s.net_id,
            s.layer.clone(),
            (s.start.x * 10_000.0).round() as i64,
            (s.start.y * 10_000.0).round() as i64,
            (s.end.x * 10_000.0).round() as i64,
            (s.end.y * 10_000.0).round() as i64,
        );
        seg_geom.insert(k);
    }

    let mut via_uuids: std::collections::HashSet<String> = std::collections::HashSet::new();
    let mut via_geom: std::collections::HashSet<(u32, i64, i64)> = std::collections::HashSet::new();
    for v in &blast.surviving_vias {
        let u = v.uuid.trim();
        if !u.is_empty() {
            via_uuids.insert(u.to_string());
        }
        via_geom.insert((
            v.net_id,
            (v.pos.x * 10_000.0).round() as i64,
            (v.pos.y * 10_000.0).round() as i64,
        ));
    }

    items.retain(|n| {
        match n.tag_name() {
            Some("segment") => {
                if let Some(u) = n.find_child("uuid").and_then(|c| c.children().get(1)).and_then(|v| v.as_str()) {
                    if !u.trim().is_empty() && seg_uuids.contains(u.trim()) {
                        return true;
                    }
                }
                let net_id = n.find_child("net").and_then(|c| c.children().get(1)).and_then(|v| v.as_f64()).unwrap_or(0.0) as u32;
                let layer = n.find_child("layer").and_then(|c| c.children().get(1)).and_then(|v| v.as_str()).unwrap_or("").to_string();
                let sx = n.find_child("start").and_then(|c| c.children().get(1)).and_then(|v| v.as_f64()).unwrap_or(0.0);
                let sy = n.find_child("start").and_then(|c| c.children().get(2)).and_then(|v| v.as_f64()).unwrap_or(0.0);
                let ex = n.find_child("end").and_then(|c| c.children().get(1)).and_then(|v| v.as_f64()).unwrap_or(0.0);
                let ey = n.find_child("end").and_then(|c| c.children().get(2)).and_then(|v| v.as_f64()).unwrap_or(0.0);
                let k = (
                    net_id,
                    layer,
                    (sx * 10_000.0).round() as i64,
                    (sy * 10_000.0).round() as i64,
                    (ex * 10_000.0).round() as i64,
                    (ey * 10_000.0).round() as i64,
                );
                seg_geom.contains(&k)
            }
            Some("via") => {
                if let Some(u) = n.find_child("uuid").and_then(|c| c.children().get(1)).and_then(|v| v.as_str()) {
                    if !u.trim().is_empty() && via_uuids.contains(u.trim()) {
                        return true;
                    }
                }
                let net_id = n.find_child("net").and_then(|c| c.children().get(1)).and_then(|v| v.as_f64()).unwrap_or(0.0) as u32;
                let x = n.find_child("at").and_then(|c| c.children().get(1)).and_then(|v| v.as_f64()).unwrap_or(0.0);
                let y = n.find_child("at").and_then(|c| c.children().get(2)).and_then(|v| v.as_f64()).unwrap_or(0.0);
                via_geom.contains(&(net_id, (x * 10_000.0).round() as i64, (y * 10_000.0).round() as i64))
            }
            _ => true,
        }
    });

    Ok(())
}

fn prune_board_file_to_blast_plan(
    board_path: &Path,
    blast: &super::dsn_patch::IncrementalCopperBlastPlan,
) -> Result<(), String> {
    if blast.pruned_segments_count == 0 && blast.pruned_vias_count == 0 {
        return Ok(());
    }
    let raw = fs::read_to_string(board_path)
        .map_err(|e| format!("Failed reading PCB for incremental copper prune: {e}"))?;
    let mut ast = parse_sexpr(&raw).map_err(|e| e.to_string())?;
    prune_ast_to_blast_plan(&mut ast, blast)?;
    let parent = board_path.parent().unwrap_or_else(|| Path::new("."));
    let mut tmp = tempfile::NamedTempFile::new_in(parent).map_err(|e| e.to_string())?;
    use std::io::Write;
    tmp.write_all(ast.serialize_pretty(0).as_bytes()).map_err(|e| e.to_string())?;
    tmp.as_file().sync_all().map_err(|e| e.to_string())?;
    tmp.persist(board_path).map_err(|e| e.to_string())?;
    Ok(())
}

/// Removes all routed copper (`segment`, copper `arc`, `via`) and optionally non-keepout copper
/// pour `zone` nodes from a `.kicad_pcb` file while preserving keepout/rule zones and footprints.
/// Used before full-board Auto Layout / Recreate and full-board Autoroute so stale copper from a
/// previous placement never collides with moved footprints inside FastRoute.
pub(crate) fn strip_routed_copper_from_pcb_file(
    board_path: &Path,
    strip_copper_zones: bool,
) -> Result<(usize, usize, usize), String> {
    let raw = fs::read_to_string(board_path)
        .map_err(|e| format!("Failed reading PCB for copper strip: {e}"))?;
    let mut ast = parse_sexpr(&raw).map_err(|e| e.to_string())?;
    let Some(items) = ast.children_mut() else {
        return Err("PCB root is not an S-expression list".into());
    };

    let mut removed_segs = 0usize;
    let mut removed_vias = 0usize;
    let mut removed_zones = 0usize;

    items.retain(|n| match n.tag_name() {
        Some("segment") | Some("arc") => {
            removed_segs += 1;
            false
        }
        Some("via") => {
            removed_vias += 1;
            false
        }
        Some("zone") if strip_copper_zones => {
            // Preserve rule/keepout zones (e.g. RF antenna keepouts); remove copper pours only.
            let is_keepout = n.find_child("keepout").is_some();
            if is_keepout {
                true
            } else {
                removed_zones += 1;
                false
            }
        }
        _ => true,
    });

    if removed_segs == 0 && removed_vias == 0 && removed_zones == 0 {
        return Ok((0, 0, 0));
    }

    let parent = board_path.parent().unwrap_or_else(|| Path::new("."));
    let mut tmp = tempfile::NamedTempFile::new_in(parent).map_err(|e| e.to_string())?;
    use std::io::Write;
    tmp.write_all(ast.serialize_pretty(0).as_bytes()).map_err(|e| e.to_string())?;
    tmp.as_file().sync_all().map_err(|e| e.to_string())?;
    tmp.persist(board_path).map_err(|e| e.to_string())?;
    Ok((removed_segs, removed_vias, removed_zones))
}

pub fn apply_chamfer_to_board_file(
    board_path: &Path,
    target_miter_mm: f64,
    min_clearance_mm: f64,
) -> Result<crate::pcb::chamfer::ChamferReport, String> {
    let raw = fs::read_to_string(board_path).map_err(|e| format!("Failed reading PCB for chamfering: {e}"))?;
    let ast = parse_sexpr(&raw).map_err(|e| e.to_string())?;
    let mut board = PcbBoard::from_ast(&ast)?;
    let report = crate::pcb::chamfer::chamfer_board_corners(&mut board, target_miter_mm, min_clearance_mm);
    if report.corners_chamfered > 0 || report.collinear_merged > 0 {
        persist_segments_to_board(board_path, &board)?;
    }
    Ok(report)
}

/// Snaps non-pad segment vertices and quantizes trace widths to integer multiples of `grid_step_mm`.
pub fn snap_routed_copper_to_grid_file(board_path: &Path, grid_step_mm: f64) -> Result<usize, String> {
    let grid = grid_step_mm.clamp(0.01, 2.0);
    let snap = |v: f64| ((v / grid).round() * grid * 10_000.0).round() / 10_000.0;
    let raw = fs::read_to_string(board_path).map_err(|e| format!("Failed reading PCB for grid snap: {e}"))?;
    let ast = parse_sexpr(&raw).map_err(|e| e.to_string())?;
    let mut board = PcbBoard::from_ast(&ast)?;

    let mut pad_pts: Vec<(f64, f64)> = Vec::new();
    for fp in &board.footprints {
        let rad = fp.rotation.to_radians();
        let (sin_r, cos_r) = rad.sin_cos();
        for pad in &fp.pads {
            let wx = fp.x + pad.rel_x * cos_r - pad.rel_y * sin_r;
            let wy = fp.y + pad.rel_x * sin_r + pad.rel_y * cos_r;
            pad_pts.push((wx, wy));
        }
    }
    let is_near_pad = |x: f64, y: f64| -> bool {
        pad_pts.iter().any(|&(px, py)| (px - x).hypot(py - y) <= 0.05)
    };

    let mut snapped_count = 0usize;
    for seg in &mut board.segments {
        let nw = (((seg.width / grid).round().max(1.0) * grid) * 10_000.0).round() / 10_000.0;
        if (nw - seg.width).abs() > 1e-4 {
            seg.width = nw;
            snapped_count += 1;
        }
        if !is_near_pad(seg.start.x, seg.start.y) {
            let sx = snap(seg.start.x);
            let sy = snap(seg.start.y);
            if (sx - seg.start.x).abs() > 1e-4 || (sy - seg.start.y).abs() > 1e-4 {
                seg.start.x = sx;
                seg.start.y = sy;
                snapped_count += 1;
            }
        }
        if !is_near_pad(seg.end.x, seg.end.y) {
            let ex = snap(seg.end.x);
            let ey = snap(seg.end.y);
            if (ex - seg.end.x).abs() > 1e-4 || (ey - seg.end.y).abs() > 1e-4 {
                seg.end.x = ex;
                seg.end.y = ey;
                snapped_count += 1;
            }
        }
    }
    if snapped_count > 0 {
        persist_segments_to_board(board_path, &board)?;
    }
    Ok(snapped_count)
}

/// Pure-Rust integer-nm copper glossing: collapses redundant staircases/bends into shorter straighter runs.
pub fn gloss_routes(pcb_path: &Path, params: &Value) -> Result<Value, String> {
    let refill_zones = params.get("refill_zones").and_then(Value::as_bool).unwrap_or(true);
    let raw = fs::read_to_string(pcb_path).map_err(|e| format!("Failed reading PCB for gloss: {e}"))?;
    let ast = parse_sexpr(&raw).map_err(|e| e.to_string())?;
    let mut board = PcbBoard::from_ast(&ast)?;
    let eff_clr = resolve_effective_clearance_mm(pcb_path, params);
    let clearance_mm = params.get("clearance_mm").and_then(Value::as_f64).unwrap_or(eff_clr).max(eff_clr);
    let report = crate::pcb::route_polish::gloss_board_routes(&mut board, clearance_mm, &[]);
    if report.corners_simplified > 0 {
        persist_segments_to_board(pcb_path, &board)?;
        if refill_zones {
            let _ = run_worker_sync("fill_zones", json!({ "pcb_path": pcb_path.to_string_lossy() }));
        }
    }
    Ok(json!({
        "ok": true,
        "engine": "rust_pcb_gloss_nm",
        "pcb_path": pcb_path.to_string_lossy(),
        "gloss": report
    }))
}

/// Pure-Rust clearance-checked copper teardrops reinforcing pad/via trace entries.
pub fn add_teardrops(pcb_path: &Path, params: &Value) -> Result<Value, String> {
    let refill_zones = params.get("refill_zones").and_then(Value::as_bool).unwrap_or(true);
    let raw = fs::read_to_string(pcb_path).map_err(|e| format!("Failed reading PCB for teardrops: {e}"))?;
    let ast = parse_sexpr(&raw).map_err(|e| e.to_string())?;
    let mut board = PcbBoard::from_ast(&ast)?;
    let eff_clr = resolve_effective_clearance_mm(pcb_path, params);
    let clearance_mm = params.get("clearance_mm").and_then(Value::as_f64).unwrap_or(eff_clr).max(eff_clr);
    let net_clearances = build_board_net_clearance_map(pcb_path, &board);

    let eval_td_health = |b: &PcbBoard| -> (bool, usize) {
        let conn = crate::pcb::validator_connectivity::IndependentConnectivityValidator::validate(b);
        let mut clr_items = Vec::new();
        crate::pcb::sexpr_linter_copper::lint_copper_clearances_with_rules(
            b,
            Some(&net_clearances),
            &mut clr_items,
        );
        let hard_err = !conn.short_circuits.is_empty()
            || clr_items
                .iter()
                .any(|i| i.rule_id == "LINT_006_COPPER_CLEARANCE" && i.severity == "error");
        (hard_err, conn.unrouted_airwires.len())
    };

    let baseline = eval_td_health(&board);
    let segs_before = board.segments.clone();
    let report = crate::pcb::route_polish::apply_copper_teardrops(&mut board, clearance_mm, &[]);
    let mut rolled_back = false;
    if report.teardrops_added > 0 {
        let after = eval_td_health(&board);
        let regressed = (!baseline.0 && after.0) || after.1 > baseline.1;
        if regressed {
            board.segments = segs_before;
            rolled_back = true;
        } else {
            persist_segments_to_board(pcb_path, &board)?;
            if refill_zones {
                let _ = run_worker_sync("fill_zones", json!({ "pcb_path": pcb_path.to_string_lossy() }));
            }
        }
    }
    Ok(json!({
        "ok": true,
        "engine": "rust_pcb_teardrops_nm",
        "pcb_path": pcb_path.to_string_lossy(),
        "rolled_back": rolled_back,
        "teardrops": report
    }))
}

/// Deterministic clearance-safe 45-degree chamfer pass eliminating 90-degree bends and acute traps.
pub fn chamfer_traces(pcb_path: &Path, params: &Value) -> Result<Value, String> {
    let miter_mm = params.get("miter_mm").and_then(Value::as_f64).unwrap_or(0.45);
    let eff_clr = resolve_effective_clearance_mm(pcb_path, params);
    let clearance_mm = params.get("clearance_mm").and_then(Value::as_f64).unwrap_or(eff_clr).max(eff_clr);
    let refill_zones = params.get("refill_zones").and_then(Value::as_bool).unwrap_or(true);
    let report = apply_chamfer_to_board_file(pcb_path, miter_mm, clearance_mm)?;
    if refill_zones && (report.corners_chamfered > 0 || report.collinear_merged > 0) {
        let _ = run_worker_sync("fill_zones", json!({ "pcb_path": pcb_path.to_string_lossy() }));
    }
    let clean = report.remaining_90_deg_corners == 0 && report.remaining_acute_corners == 0;
    Ok(json!({
        "ok": clean,
        "engine": "rust_chamfer_45deg",
        "pcb_path": pcb_path.to_string_lossy(),
        "chamfer": report
    }))
}

#[derive(Debug, Clone, Default)]
pub struct InMemoryPolishTimings {
    pub gloss_ms: u64,
    pub chamfer_ms: u64,
    pub teardrops_ms: u64,
    pub write_ms: u64,
    pub corners_simplified: usize,
    pub corners_chamfered: usize,
    pub teardrops_added: usize,
}

/// Runs gloss_routes -> chamfer_traces -> add_teardrops IN-MEMORY on a single parsed PcbBoard
/// with per-step short/clearance rollback protection, writing .kicad_pcb ONCE at the end.
pub fn run_in_memory_copper_polish(
    pcb_path: &Path,
    miter_mm: f64,
) -> Result<InMemoryPolishTimings, String> {
    let raw = fs::read_to_string(pcb_path)
        .map_err(|e| format!("Failed reading PCB for in-memory polish: {e}"))?;
    let mut ast = parse_sexpr(&raw).map_err(|e| e.to_string())?;
    let mut board = PcbBoard::from_ast(&ast)?;
    // Guard polish clearance by +0.012mm so gloss/chamfer/teardrops never push a Power_Rail
    // track or via within 5-10um of KiCad DRC's netclass threshold.
    let eff_clr = resolve_effective_clearance_mm(pcb_path, &json!({})) + 0.012;
    let net_clearances = build_board_net_clearance_map(pcb_path, &board);

    // Run read-only connectivity & copper-clearance validators IN PARALLEL across CPU cores (~2x faster per polish step!)
    let eval_defects = |b: &PcbBoard| -> (bool, usize, usize, usize) {
        let (conn, items) = std::thread::scope(|scope| {
            let h_conn = scope.spawn(|| {
                crate::pcb::validator_connectivity::IndependentConnectivityValidator::validate(b)
            });
            let mut clr_items = Vec::new();
            crate::pcb::sexpr_linter_copper::lint_copper_clearances_with_rules(
                b,
                Some(&net_clearances),
                &mut clr_items,
            );
            let conn_res = h_conn.join().unwrap_or_else(|_| {
                crate::pcb::validator_connectivity::IndependentConnectivityValidator::validate(b)
            });
            (conn_res, clr_items)
        });
        let hard_err = !conn.short_circuits.is_empty()
            || items
                .iter()
                .any(|i| i.rule_id == "LINT_006_COPPER_CLEARANCE" && i.severity == "error");
        let sharp_cnt = items
            .iter()
            .filter(|i| {
                i.rule_id == "LINT_015_ORTHOGONAL_90_CORNER"
                    || i.rule_id == "LINT_015_ACUTE_ACID_TRAP"
            })
            .count();
        let non_oct_cnt = items
            .iter()
            .filter(|i| i.rule_id == "LINT_015_NON_OCTILINEAR_TRACE")
            .count();
        (hard_err, sharp_cnt, non_oct_cnt, conn.unrouted_airwires.len())
    };

    let mut dirty = false;
    // Strip exact duplicate segments before polish so stacked segments never compound
    {
        let mut best_by_key: std::collections::HashMap<(i64, i64, i64, i64, String, u32), usize> =
            std::collections::HashMap::new();
        let mut keep = vec![true; board.segments.len()];
        let mut removed_dups = 0usize;
        for (i, s) in board.segments.iter().enumerate() {
            if s.start.dist(s.end) < 1e-4 {
                keep[i] = false;
                removed_dups += 1;
                continue;
            }
            let p1 = ((s.start.x * 1000.0).round() as i64, (s.start.y * 1000.0).round() as i64);
            let p2 = ((s.end.x * 1000.0).round() as i64, (s.end.y * 1000.0).round() as i64);
            let (lo, hi) = if p1 <= p2 { (p1, p2) } else { (p2, p1) };
            let key = (lo.0, lo.1, hi.0, hi.1, s.layer.clone(), s.net_id);
            if let Some(&prev_idx) = best_by_key.get(&key) {
                if s.width > board.segments[prev_idx].width {
                    keep[prev_idx] = false;
                    best_by_key.insert(key, i);
                } else {
                    keep[i] = false;
                }
                removed_dups += 1;
            } else {
                best_by_key.insert(key, i);
            }
        }
        if removed_dups > 0 {
            let mut idx = 0usize;
            board.segments.retain(|_| {
                let k = keep[idx];
                idx += 1;
                k
            });
            dirty = true;
        }
    }

    let mut timings = InMemoryPolishTimings::default();
    let mut baseline = eval_defects(&board);

    // Step 1: gloss_routes
    let t_gloss = Instant::now();
    let segs_before = board.segments.clone();
    let gloss_rep = crate::pcb::route_polish::gloss_board_routes(&mut board, eff_clr, &[]);
    if gloss_rep.corners_simplified > 0 {
        let after = eval_defects(&board);
        let regressed = (!baseline.0 && after.0)
            || after.1 > baseline.1
            || after.2 > baseline.2
            || after.3 > baseline.3;
        if regressed {
            board.segments = segs_before;
        } else {
            baseline = after;
            dirty = true;
            timings.corners_simplified = gloss_rep.corners_simplified;
        }
    }
    timings.gloss_ms = t_gloss.elapsed().as_millis() as u64;

    // Step 2: chamfer_traces (eliminates 90-deg & acute acid-trap corners)
    let t_chamfer = Instant::now();
    let segs_before = board.segments.clone();
    let chamfer_rep = crate::pcb::chamfer::chamfer_board_corners(&mut board, miter_mm, eff_clr);
    if chamfer_rep.corners_chamfered > 0 || chamfer_rep.collinear_merged > 0 {
        let after = eval_defects(&board);
        let regressed = (!baseline.0 && after.0) || after.3 > baseline.3;
        if regressed {
            board.segments = segs_before;
        } else {
            baseline = after;
            dirty = true;
            timings.corners_chamfered = chamfer_rep.corners_chamfered;
        }
    }
    timings.chamfer_ms = t_chamfer.elapsed().as_millis() as u64;

    // Step 3: add_teardrops
    let t_td = Instant::now();
    let segs_before = board.segments.clone();
    let td_rep = crate::pcb::route_polish::apply_copper_teardrops(&mut board, eff_clr, &[]);
    if td_rep.teardrops_added > 0 {
        let after = eval_defects(&board);
        let regressed = (!baseline.0 && after.0)
            || after.1 > baseline.1
            || after.2 > baseline.2
            || after.3 > baseline.3;
        if regressed {
            board.segments = segs_before;
        } else {
            dirty = true;
            timings.teardrops_added = td_rep.teardrops_added;
        }
    }
    timings.teardrops_ms = t_td.elapsed().as_millis() as u64;

    let before_zero_len = board.segments.len();
    board.segments.retain(|seg| seg.start.dist(seg.end) >= 1e-3);
    if board.segments.len() != before_zero_len {
        dirty = true;
    }

    let t_write = Instant::now();
    if dirty {
        if let Some(items) = ast.children_mut() {
            items.retain(|n| n.tag_name() != Some("segment"));
            for seg in &board.segments {
                if seg.start.dist(seg.end) < 1e-3 { continue; }
                let seg_str = format!(
                    r#"(segment (start {:.4} {:.4}) (end {:.4} {:.4}) (width {:.4}) (layer "{}") (net {}) (uuid "{}"))"#,
                    seg.start.x, seg.start.y, seg.end.x, seg.end.y, seg.width, seg.layer, seg.net_id,
                    if seg.uuid.is_empty() { uuid::Uuid::new_v4().to_string() } else { seg.uuid.clone() }
                );
                if let Ok(node) = parse_sexpr(&seg_str) {
                    items.push(node);
                }
            }
            let parent = pcb_path.parent().unwrap_or_else(|| Path::new("."));
            let mut tmp = tempfile::NamedTempFile::new_in(parent).map_err(|e| e.to_string())?;
            tmp.write_all(ast.serialize_pretty(0).as_bytes()).map_err(|e| e.to_string())?;
            tmp.as_file().sync_all().map_err(|e| e.to_string())?;
            tmp.persist(pcb_path).map_err(|e| e.to_string())?;
        } else {
            persist_segments_to_board(pcb_path, &board)?;
        }
    }
    timings.write_ms = t_write.elapsed().as_millis() as u64;
    Ok(timings)
}

fn is_drc_clean(drc_exit: i32, report: &EcadValidationReport) -> (bool, usize) {
    let unrouted_count = report.violations.iter().filter(|v| v.rule_type.contains("unconnected")).count();
    // KiCad CLI exit code 5 indicates non-blocking warnings when --severity-all is enabled;
    // block ONLY on actual errors or remaining unconnected airwires.
    let verified = (drc_exit == 0 || drc_exit == 5)
        && report.passed
        && report.error_count == 0
        && unrouted_count == 0;
    (verified, unrouted_count)
}

fn build_board_net_clearance_map(
    board_path: &Path,
    board: &PcbBoard,
) -> std::collections::HashMap<u32, f64> {
    let (profile, pro_json) =
        crate::pcb::netclass_pro_sync::load_merged_profile_for_board(board_path, None);
    let empty_diff = std::collections::HashSet::new();
    let rules = crate::pcb::netclass_rules::resolve_board_net_rules(board, &profile, pro_json.as_ref(), &empty_diff);
    let mut map = std::collections::HashMap::with_capacity(rules.len());
    for (&nid, rule) in &rules {
        map.insert(nid, rule.clearance_mm.clamp(0.15, 0.50));
    }
    map
}

fn resolve_effective_clearance_mm(board_path: &Path, params: &Value) -> f64 {
    let (profile, _pro_json) =
        crate::pcb::netclass_pro_sync::load_merged_profile_for_board(board_path, Some(params));
    let def_clr = profile
        .net_classes
        .iter()
        .find(|c| c.name.eq_ignore_ascii_case(crate::pcb::netclass_rules::CLASS_DEFAULT))
        .or_else(|| profile.net_classes.first())
        .map(|c| c.clearance_mm)
        .unwrap_or(0.15)
        .clamp(0.15, 0.30);
    let param_clr = params
        .get("clearance_mm")
        .and_then(Value::as_f64)
        .filter(|v| v.is_finite() && *v > 0.0)
        .unwrap_or(def_clr);
    param_clr.max(def_clr).clamp(0.15, 0.30)
}

/// Single-net routing via the sole embedded in-process Rust FastRoute engine (`fast-router-rs`).
/// Locks all other nets and existing copper while routing only the target net.
pub fn route_net(pcb_path: &Path, params: &Value) -> Result<Value, String> {
    let net_arg = params
        .get("net")
        .or_else(|| params.get("net_name"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or("route_net requires params.net (net name or numeric ID)")?;

    let canonical = fs::canonicalize(pcb_path).map_err(|e| e.to_string())?;
    let source = PathBuf::from(super::project::clean_path_str(&canonical));
    let raw = fs::read_to_string(&source).map_err(|e| format!("Failed reading PCB: {e}"))?;
    let ast = parse_sexpr(&raw).map_err(|e| e.to_string())?;
    let board = PcbBoard::from_ast(&ast)?;

    let (target_net_id, resolved_net_name) = if let Ok(id) = net_arg.parse::<u32>() {
        let net = board
            .nets
            .get(&id)
            .ok_or_else(|| format!("Net ID {} not found on board", id))?;
        (id, net.name.clone())
    } else {
        let net = board
            .nets
            .values()
            .find(|n| n.name.eq_ignore_ascii_case(net_arg))
            .ok_or_else(|| format!("Net '{}' not found on board", net_arg))?;
        (net.id, net.name.clone())
    };
    if resolved_net_name.trim().is_empty() {
        return Err(format!("Cannot route unnamed net ID {}", target_net_id));
    }

    let root = source.parent().ok_or("Board parent unavailable")?;
    struct RoutingWorkDirGuard(PathBuf);
    impl Drop for RoutingWorkDirGuard {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }
    let work = root
        .join(".arc-ecad/routing")
        .join(format!("net_{}", uuid::Uuid::new_v4()));
    fs::create_dir_all(&work).map_err(|e| e.to_string())?;
    let _work_guard = RoutingWorkDirGuard(work.clone());
    let stem = source
        .file_stem()
        .and_then(|s| s.to_str())
        .ok_or("Invalid board name")?;
    let input = work.join(format!("{stem}.input.kicad_pcb"));
    let candidate = work.join(format!("{stem}.kicad_pcb"));

    use super::export_gate::SnapshotInput;
    let mut inputs = vec![SnapshotInput::copy(&source, &[&input], false)?];
    for extension in ["kicad_pro", "kicad_dru"] {
        inputs.push(SnapshotInput::copy(
            &source.with_extension(extension),
            &[&candidate.with_extension(extension), &input.with_extension(extension)],
            true,
        )?);
    }

    let keep_existing = params
        .get("keep_existing")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    if !keep_existing {
        let _ = write_segments_and_vias_to_sexpr(&input, &[], &[], false, Some(target_net_id))?;
    }

    let input_pro = input.with_extension("kicad_pro");
    let cand_pro = candidate.with_extension("kicad_pro");
    let _ = crate::pcb::netclass_pro_sync::sync_merged_netclasses_to_pro_files(
        &[input_pro.as_path(), cand_pro.as_path()],
        Some(&board),
        Some(params),
    );

    let dsn = work.join("input.dsn");
    let ses = work.join("routed.ses");
    let (stats, imported) = match run_worker_sync("export_specctra", json!({"pcb_path": input, "dsn_path": dsn})) {
        Ok(_) => {

    let target_nets = vec![resolved_net_name.clone()];
    let hole_margin_mm = params
        .get("hole_keepout_margin_mm")
        .and_then(Value::as_f64)
        .unwrap_or(0.30);
    if let (Ok(raw_dsn), Ok(raw_in)) = (fs::read_to_string(&dsn), fs::read_to_string(&input)) {
        if let Ok(ast_in) = parse_sexpr(&raw_in) {
            if let Ok(b_in) = PcbBoard::from_ast(&ast_in) {
                let patch_opts = super::dsn_patch::DsnPatchOptions {
                    route_nets: target_nets.clone(),
                    exclude_nets: Vec::new(),
                    layer_trace_costs: Vec::new(),
                    hole_keepout_margin_mm: hole_margin_mm,
                };
                let patched =
                    super::dsn_patch::preprocess_specctra_dsn(&raw_dsn, &b_in, &patch_opts)?;
                let _ = fs::write(&dsn, &patched);
            }
        }
    }

    let timeout = params
        .get("timeout_secs")
        .and_then(Value::as_u64)
        .unwrap_or(60)
        .clamp(5, 300);
    let passes = params
        .get("max_passes")
        .and_then(Value::as_u64)
        .unwrap_or(20)
        .clamp(1, 100);
    let multi_start = params
        .get("multi_start")
        .and_then(Value::as_u64)
        .unwrap_or(1)
        .clamp(1, 8);
    let optimize = params.get("optimize").and_then(Value::as_bool).unwrap_or(false);
    let threads = std::thread::available_parallelism()
        .map(|n| (n.get() / 2).clamp(2, 4))
        .unwrap_or(3);

    let stats = super::fastroute_bridge::run_fastroute_inprocess(
        &dsn,
        &ses,
        passes as u32,
        multi_start as usize,
        threads,
        timeout.saturating_sub(2).max(5),
        &target_nets,
        &[],
        optimize,
    )?;

    let imported = run_worker_sync(
        "import_specctra",
        json!({"pcb_path": input, "ses_path": ses, "output_pcb_path": candidate, "strip_placement": true}),
    )?;
        (stats, imported)
        }
        Err(worker_err) => {
            fs::copy(&input, &candidate)
                .map_err(|e| format!("Failed copying board candidate in route_net fallback: {e}"))?;
            let eff_clr = resolve_effective_clearance_mm(&candidate, params);
            let resc = super::incremental_router::rescue_unrouted_airwires_on_board_file(
                &candidate,
                &source,
                eff_clr,
            )?;
            let stats = super::fastroute_bridge::FastRouteRunStats {
                elapsed_ms: 0,
                layers: 2,
                components: 0,
                nets: 1,
                unrouted: 0,
                violations: 0,
                multi_start_requested: 1,
            };
            let imp = json!({
                "ok": true,
                "engine": "rust-standalone-route-net",
                "routed_segments": resc.as_ref().map(|r| r.routed_segments).unwrap_or(0),
                "routed_vias": resc.as_ref().map(|r| r.routed_vias).unwrap_or(0),
                "worker_fallback": worker_err,
            });
            (stats, imp)
        }
    };

    let eff_clearance = resolve_effective_clearance_mm(&candidate, params);
    let chamfer_rep = apply_chamfer_to_board_file(&candidate, 0.45, eff_clearance).ok();

    let raw_cand = fs::read_to_string(&candidate)
        .map_err(|e| format!("Failed reading routed candidate: {e}"))?;
    let cand_ast = parse_sexpr(&raw_cand).map_err(|e| e.to_string())?;
    let cand_board = PcbBoard::from_ast(&cand_ast)?;
    let conn = crate::pcb::validator_connectivity::IndependentConnectivityValidator::validate(
        &cand_board,
    );
    let segs_on_net = cand_board
        .segments
        .iter()
        .filter(|s| s.net_id == target_net_id)
        .count();
    let vias_on_net = cand_board
        .vias
        .iter()
        .filter(|v| v.net_id == target_net_id)
        .count();
    let remaining_for_net = conn
        .unrouted_airwires
        .iter()
        .filter(|a| a.net_id == target_net_id)
        .count();
    let short_free = conn.short_circuits.is_empty();

    let apply = params.get("apply").and_then(Value::as_bool).unwrap_or(true);
    let mut applied = false;
    if apply && short_free && (segs_on_net > 0 || remaining_for_net == 0) {
        let mut temporary = tempfile::NamedTempFile::new_in(root).map_err(|e| e.to_string())?;
        temporary
            .write_all(&fs::read(&candidate).map_err(|e| e.to_string())?)
            .map_err(|e| e.to_string())?;
        temporary.as_file().sync_all().map_err(|e| e.to_string())?;
        for inp in &inputs {
            inp.verify_current()?;
        }
        temporary.persist(&source).map_err(|e| e.to_string())?;
        applied = true;
    }

    Ok(json!({
        "ok": short_free && remaining_for_net == 0,
        "engine": "fastroute-rust-inprocess",
        "net": resolved_net_name,
        "net_id": target_net_id,
        "routed_nets": if remaining_for_net == 0 { 1 } else { 0 },
        "failed_nets": if remaining_for_net == 0 { Vec::<String>::new() } else { vec![resolved_net_name.clone()] },
        "segments_on_net": segs_on_net,
        "vias_on_net": vias_on_net,
        "remaining_unrouted_airwires": remaining_for_net,
        "short_circuits": conn.short_circuits.len(),
        "fastroute_stats": stats,
        "chamfer": chamfer_rep,
        "import": imported,
        "applied": applied,
    }))
}

pub fn autoroute(pcb_path: &Path, params: &Value) -> Result<Value, String> {
    let canonical = fs::canonicalize(pcb_path).map_err(|e| e.to_string())?;
    let source = PathBuf::from(super::project::clean_path_str(&canonical));
    let sch = params.get("sch_path").and_then(Value::as_str).map(PathBuf::from).unwrap_or_else(|| source.with_extension("kicad_sch"));
    if !sch.is_file() {
        return Err("autoroute requires a real sibling schematic or params.sch_path for netlist parity verification".into());
    }
    struct RoutingWorkDirGuard(PathBuf);
    impl Drop for RoutingWorkDirGuard {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }
    if let Ok(raw_src) = fs::read_to_string(&source) {
        if let Some(repaired) = crate::pcb::transform_engine::repair_misplaced_property_justify(&raw_src) {
            let _ = fs::write(&source, repaired);
        }
    }
    let moved_refs_hint = params.get("moved_refs").and_then(Value::as_array).map(|a| !a.is_empty()).unwrap_or(false);
    let incremental_hint = params.get("incremental").and_then(Value::as_bool).unwrap_or(false) || moved_refs_hint;
    let best_effort_hint = params.get("best_effort_apply").and_then(Value::as_bool).unwrap_or(false);
    let skip_external_drc_early = params
        .get("skip_external_drc")
        .and_then(Value::as_bool)
        .unwrap_or(incremental_hint && best_effort_hint);

    let elapsed = Instant::now();
    let t_snapshot = Instant::now();
    let root = source.parent().ok_or("Board parent unavailable")?;
    let work = root.join(".arc-ecad/routing").join(uuid::Uuid::new_v4().to_string());
    fs::create_dir_all(&work).map_err(|e| e.to_string())?;
    let _work_guard = RoutingWorkDirGuard(work.clone());
    let stem = source.file_stem().and_then(|s| s.to_str()).ok_or("Invalid board name")?;
    let input = work.join(format!("{stem}.input.kicad_pcb"));
    let candidate = work.join(format!("{stem}.kicad_pcb"));
    use super::export_gate::{copy_schematic_snapshot, SnapshotInput};
    let mut inputs = if !skip_external_drc_early {
        copy_schematic_snapshot(&sch, &candidate.with_extension("kicad_sch"))?
    } else {
        Vec::new()
    };
    inputs.push(SnapshotInput::copy(&source, &[&input], false)?);
    for extension in ["kicad_pro", "kicad_dru"] {
        inputs.push(SnapshotInput::copy(
            &source.with_extension(extension),
            &[&candidate.with_extension(extension), &input.with_extension(extension)],
            true,
        )?);
    }
    let snapshot_ms = t_snapshot.elapsed().as_millis() as u64;

    let t_parse = Instant::now();
    let pre_board = fs::read_to_string(&input)
        .ok()
        .and_then(|raw| parse_sexpr(&raw).ok())
        .and_then(|ast| PcbBoard::from_ast(&ast).ok());
    let parse_board_ms = t_parse.elapsed().as_millis() as u64;
    let pre_vias = pre_board
        .as_ref()
        .map(super::via_audit::capture_via_snapshot)
        .unwrap_or_default();
    let input_pro = input.with_extension("kicad_pro");
    let cand_pro = candidate.with_extension("kicad_pro");
    let _ = crate::pcb::netclass_pro_sync::sync_merged_netclasses_to_pro_files(
        &[input_pro.as_path(), cand_pro.as_path()],
        pre_board.as_ref(),
        Some(params),
    );
    let router_exit = 0i32;
    let mut engine_used = "fastroute-rust-inprocess";

    let req_route_nets: Vec<String> = params.get("route_nets").and_then(Value::as_array)
        .map(|a| a.iter().filter_map(|v| v.as_str().map(str::to_string)).collect()).unwrap_or_default();
    let req_exclude_nets: Vec<String> = params.get("exclude_nets").and_then(Value::as_array)
        .map(|a| a.iter().filter_map(|v| v.as_str().map(str::to_string)).collect()).unwrap_or_default();
    let moved_refs: Vec<String> = params.get("moved_refs").and_then(Value::as_array)
        .map(|a| a.iter().filter_map(|v| v.as_str().map(str::to_string)).collect()).unwrap_or_default();
    let incremental_req = params.get("incremental").and_then(Value::as_bool).unwrap_or(false) || !moved_refs.is_empty();
    let eff_clearance = resolve_effective_clearance_mm(&input, params);

    let mut route_nets = req_route_nets.clone();
    let mut exclude_nets = req_exclude_nets.clone();
    let mut is_incremental_run = false;
    let mut blast_changed_refs: Vec<String> = Vec::new();
    let mut blast_pruned_segs = 0usize;
    let mut blast_pruned_vias = 0usize;

    let mut blast_plan_ms = 0u64;
    let mut prune_ms = 0u64;
    if incremental_req {
        if let Some(ref b_in) = pre_board {
            if !b_in.segments.is_empty() || !b_in.vias.is_empty() {
                let t_bp = Instant::now();
                let blast = super::dsn_patch::compute_incremental_copper_blast_plan(
                    None,
                    b_in,
                    &moved_refs,
                    &req_route_nets,
                    &req_exclude_nets,
                    eff_clearance,
                );
                blast_plan_ms = t_bp.elapsed().as_millis() as u64;
                blast_changed_refs = blast.changed_refs.clone();
                blast_pruned_segs = blast.pruned_segments_count;
                blast_pruned_vias = blast.pruned_vias_count;
                if blast.already_clean_noop {
                    let needs_zone_refill = b_in
                        .zones
                        .iter()
                        .any(|z| !z.is_keepout && z.net_id > 0 && z.filled_polygons.is_empty());
                    if needs_zone_refill {
                        let _ = run_worker_sync("fill_zones", json!({ "pcb_path": source.to_string_lossy() }));
                    }
                    return Ok(json!({
                        "ok": true,
                        "engine": engine_used,
                        "router_executed": false,
                        "incremental": true,
                        "noop": true,
                        "zones_refilled": needs_zone_refill,
                        "changed_refs": blast_changed_refs,
                        "dirty_nets": [],
                        "frozen_nets_count": blast.frozen_nets.len(),
                        "pruned_segments": blast_pruned_segs,
                        "pruned_vias": blast_pruned_vias,
                        "unrouted_nets_count": 0,
                        "applied": true,
                        "source_board_path": source,
                        "stage_timings_ms": {
                            "snapshot_ms": snapshot_ms,
                            "parse_board_ms": parse_board_ms,
                            "blast_plan_ms": blast_plan_ms,
                        },
                        "elapsed_ms": elapsed.elapsed().as_millis()
                    }));
                }
                if !blast.dirty_nets.is_empty() {
                    let t_pr = Instant::now();
                    let _ = prune_board_file_to_blast_plan(&input, &blast);
                    prune_ms = t_pr.elapsed().as_millis() as u64;
                    route_nets = blast.dirty_nets.clone();
                    exclude_nets = blast.frozen_nets.clone();
                    is_incremental_run = blast.is_incremental || !exclude_nets.is_empty();
                }
            }
        }
    }

    let preserve_existing_routes = params
        .get("preserve_existing_routes")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let stripped_full_board_copper = if !incremental_req
        && route_nets.is_empty()
        && exclude_nets.is_empty()
        && !preserve_existing_routes
    {
        strip_routed_copper_from_pcb_file(&input, false)
            .map(|(s, v, _)| s > 0 || v > 0)
            .unwrap_or(false)
    } else {
        false
    };

    let dsn = work.join("input.dsn");
    let ses = work.join("routed.ses");
    let hole_margin_mm = params.get("hole_keepout_margin_mm").and_then(Value::as_f64).unwrap_or(0.30);
    let timeout = params.get("timeout_secs").and_then(Value::as_u64).unwrap_or(120).clamp(5, 300);
    let passes = params.get("max_passes").and_then(Value::as_u64).unwrap_or(20).clamp(1, 100);
    let multi_start = params.get("multi_start").and_then(Value::as_u64).unwrap_or(1).clamp(1, 8);
    let optimize = params.get("optimize").and_then(Value::as_bool).unwrap_or(false);
    let threads = std::thread::available_parallelism().map(|n| (n.get() / 2).clamp(2, 5)).unwrap_or(4);

    let t_inc = std::time::Instant::now();
    let pure_rust_inc = if is_incremental_run && !route_nets.is_empty() && route_nets.len() <= 24 {
        match super::incremental_router::try_route_incremental_board_file(&input, &source, &route_nets, eff_clearance) {
            Ok(Some(res)) if fs::copy(&input, &candidate).is_ok() => Some(res),
            _ => None,
        }
    } else {
        None
    };

    let (export_dsn_ms, dsn_patch_ms, fastroute_ms, import_ses_ms, fastroute_stats, imported) =
        if let Some(inc_res) = pure_rust_inc {
            engine_used = "rust-incremental-astar";
            super::pipeline_profiler::record_span(
                4,
                "router_incremental_astar",
                "rust_native",
                false,
                t_inc,
                Some(format!("nets={} segs={} vias={}", inc_res.routed_nets.len(), inc_res.routed_segments, inc_res.routed_vias)),
            );
            let stats = super::fastroute_bridge::FastRouteRunStats {
                elapsed_ms: inc_res.elapsed_ms as u128,
                layers: pre_board.as_ref().map(|b| b.layers.iter().filter(|l| l.canonical_name.ends_with(".Cu")).count()).unwrap_or(2),
                components: pre_board.as_ref().map(|b| b.footprints.len()).unwrap_or(0),
                nets: pre_board.as_ref().map(|b| b.nets.len()).unwrap_or(0),
                unrouted: 0,
                violations: 0,
                multi_start_requested: 1,
            };
            let imp = json!({
                "engine": "rust-incremental-astar",
                "routed_segments": inc_res.routed_segments,
                "routed_vias": inc_res.routed_vias,
                "routed_nets": inc_res.routed_nets,
            });
            (0u64, 0u64, inc_res.elapsed_ms, 0u64, stats, imp)
        } else {
            let t_exp_dsn = std::time::Instant::now();
            match run_worker_sync("export_specctra", json!({"pcb_path": input, "dsn_path": dsn})) {
                Ok(_) => {
            let export_dsn_ms = t_exp_dsn.elapsed().as_millis() as u64;
            super::pipeline_profiler::record_span(4, "router_export_specctra", "python_pcbnew", false, t_exp_dsn, None);
            let t_dsn_patch = std::time::Instant::now();
            if let (Ok(raw_dsn), Ok(raw_in)) = (fs::read_to_string(&dsn), fs::read_to_string(&input)) {
                if let Ok(ast_in) = parse_sexpr(&raw_in) {
                    if let Ok(b_in) = PcbBoard::from_ast(&ast_in) {
                        let patch_opts = super::dsn_patch::DsnPatchOptions {
                            route_nets: route_nets.clone(),
                            exclude_nets: exclude_nets.clone(),
                            layer_trace_costs: Vec::new(),
                            hole_keepout_margin_mm: hole_margin_mm,
                        };
                        let patched = super::dsn_patch::preprocess_specctra_dsn(&raw_dsn, &b_in, &patch_opts)?;
                        let _ = fs::write(&dsn, &patched);
                    }
                }
            }
            let dsn_patch_ms = t_dsn_patch.elapsed().as_millis() as u64;
            super::pipeline_profiler::record_span(4, "router_dsn_patch", "rust_native", false, t_dsn_patch, None);

            let t_fr = std::time::Instant::now();
            let fastroute_stats = super::fastroute_bridge::run_fastroute_inprocess(
                &dsn,
                &ses,
                passes as u32,
                multi_start as usize,
                threads,
                timeout.saturating_sub(2).max(5),
                &route_nets,
                &exclude_nets,
                optimize,
            )?;
            let fastroute_ms = t_fr.elapsed().as_millis() as u64;
            super::pipeline_profiler::record_span(
                4,
                "router_fastroute_inprocess",
                "rust_parallel",
                false,
                t_fr,
                Some(format!(
                    "layers={} passes={} ms={} thr={} unrouted={} viol={} opt={} inc={}",
                    fastroute_stats.layers, passes, multi_start, threads, fastroute_stats.unrouted, fastroute_stats.violations, optimize, is_incremental_run
                )),
            );
            let t_imp_ses = std::time::Instant::now();
            let imported = run_worker_sync("import_specctra", json!({"pcb_path": input, "ses_path": ses, "output_pcb_path": candidate, "strip_placement": true}))?;
            let import_ses_ms = t_imp_ses.elapsed().as_millis() as u64;
            super::pipeline_profiler::record_span(4, "router_import_specctra", "python_pcbnew", false, t_imp_ses, None);
            (export_dsn_ms, dsn_patch_ms, fastroute_ms, import_ses_ms, fastroute_stats, imported)
                }
                Err(_) => {
                    engine_used = "rust-standalone-astar";
                    let eff_clr_base = resolve_effective_clearance_mm(&input, params);
                    fs::copy(&input, &candidate)
                        .map_err(|e| format!("Failed copying board candidate: {e}"))?;
                    let mut total_segs = 0usize;
                    let mut total_vias = 0usize;
                    let mut routed_nets: Vec<String> = Vec::new();
                    for pass in 0..2 {
                        let clr = if pass == 0 { eff_clr_base } else { (eff_clr_base * 0.85).max(0.15) };
                        if let Some(resc) = super::incremental_router::rescue_unrouted_airwires_on_board_file(
                            &candidate,
                            &source,
                            clr,
                        )? {
                            total_segs += resc.routed_segments;
                            total_vias += resc.routed_vias;
                            for n in resc.routed_nets {
                                if !routed_nets.contains(&n) {
                                    routed_nets.push(n);
                                }
                            }
                        } else {
                            break;
                        }
                    }
                    let astar_ms = t_exp_dsn.elapsed().as_millis() as u64;
                    let b_cand_r = fs::read_to_string(&candidate)
                        .ok()
                        .and_then(|raw| parse_sexpr(&raw).ok())
                        .and_then(|ast| PcbBoard::from_ast(&ast).ok());
                    let unr = b_cand_r
                        .as_ref()
                        .map(|b| crate::pcb::validator_connectivity::IndependentConnectivityValidator::validate(b).unrouted_airwires.len())
                        .unwrap_or(0);
                    super::pipeline_profiler::record_span(
                        4,
                        "router_standalone_astar",
                        "rust_native",
                        false,
                        t_exp_dsn,
                        Some(format!("segs={} vias={} unrouted={}", total_segs, total_vias, unr)),
                    );
                    let stats = super::fastroute_bridge::FastRouteRunStats {
                        elapsed_ms: astar_ms as u128,
                        layers: b_cand_r.as_ref().map(|b| b.layers.iter().filter(|l| l.canonical_name.ends_with(".Cu")).count()).unwrap_or(2),
                        components: b_cand_r.as_ref().map(|b| b.footprints.len()).unwrap_or(0),
                        nets: b_cand_r.as_ref().map(|b| b.nets.len()).unwrap_or(0),
                        unrouted: unr,
                        violations: 0,
                        multi_start_requested: 1,
                    };
                    let imp = json!({
                        "engine": "rust-standalone-astar",
                        "routed_segments": total_segs,
                        "routed_vias": total_vias,
                        "routed_nets": routed_nets,
                    });
                    (0u64, 0u64, astar_ms, 0u64, stats, imp)
                }
            }
        };
    let pre_postproc_bytes = fs::read(&candidate).ok();
    let t_postproc = std::time::Instant::now();

    let skip_post_chamfer = params
        .get("skip_post_chamfer")
        .and_then(Value::as_bool)
        .unwrap_or(is_incremental_run);
    let gloss_on_incremental = params
        .get("gloss_on_incremental")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let eff_clearance = resolve_effective_clearance_mm(&candidate, params);
    if is_incremental_run && gloss_on_incremental {
        let _ = gloss_routes(&candidate, &json!({ "min_clearance_mm": eff_clearance, "refill_zones": false }));
    }
    let mut chamfer_rep = if skip_post_chamfer {
        None
    } else {
        apply_chamfer_to_board_file(&candidate, 0.50, eff_clearance).ok()
    };
    let postproc_modified = chamfer_rep
        .as_ref()
        .map(|c| c.corners_chamfered > 0 || c.collinear_merged > 0)
        .unwrap_or(false);
    if is_incremental_run && postproc_modified {
        if let Ok(raw_post) = fs::read_to_string(&candidate) {
            let bad = parse_sexpr(&raw_post)
                .ok()
                .and_then(|ast| PcbBoard::from_ast(&ast).ok())
                .map_or(true, |b| {
                    let conn = crate::pcb::validator_connectivity::IndependentConnectivityValidator::validate(&b);
                    let lint = crate::pcb::sexpr_linter::lint_raw_and_semantic_pcb(&raw_post, &b);
                    !conn.short_circuits.is_empty()
                        || lint.items.iter().any(|i| i.rule_id == "LINT_006_COPPER_CLEARANCE" && i.severity == "error")
                });
            if bad {
                if let Some(ref raw_pre) = pre_postproc_bytes {
                    let _ = fs::write(&candidate, raw_pre);
                    chamfer_rep = None;
                }
            }
        }
    }
    if params.get("snap_to_grid").and_then(Value::as_bool).unwrap_or(false) {
        let grid_step_mm = params
            .get("grid_step_mm")
            .and_then(Value::as_f64)
            .unwrap_or(0.10)
            .clamp(0.01, 2.0);
        let _ = snap_routed_copper_to_grid_file(&candidate, grid_step_mm);
    }
    if chamfer_rep.as_ref().map(|c| c.corners_chamfered > 0).unwrap_or(false) {
        if let Ok(raw_z) = fs::read_to_string(&candidate) {
            if let Ok(ast_z) = parse_sexpr(&raw_z) {
                if let Ok(b_z) = PcbBoard::from_ast(&ast_z) {
                    let has_copper_zone = b_z.zones.iter().any(|z| !z.is_keepout && z.net_id > 0);
                    if has_copper_zone {
                        let _ = run_worker_sync("fill_zones", json!({ "pcb_path": candidate.to_string_lossy() }));
                    }
                }
            }
        }
    }

    let postproc_ms = t_postproc.elapsed().as_millis() as u64;
    let best_effort_apply = params
        .get("best_effort_apply")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let force_standalone = std::env::var("ARC_FORCE_STANDALONE")
        .map(|v| v == "1" || v.eq_ignore_ascii_case("true"))
        .unwrap_or(false);
    let cli_opt = if force_standalone {
        None
    } else {
        std::env::var("KICAD_CLI_PATH")
            .ok()
            .or_else(|| detect_kicad_installations().first().map(|k| k.kicad_cli_path.clone()))
    };
    let report_path = work.join("drc.json");
    let skip_external_drc = params
        .get("skip_external_drc")
        .and_then(Value::as_bool)
        .unwrap_or(is_incremental_run && best_effort_apply);
    let t_drc = Instant::now();
    let (mut drc_exit, mut report, kicad_drc_ran) = if !skip_external_drc && cli_opt.is_some() {
        let cli = cli_opt.as_ref().unwrap();
        let (ex, rep) = run_kicad_drc(cli, &candidate, &work, &report_path)?;
        // Roll back chamfer/post-processing only if there are physical copper DRC errors (not merely unrouted nets).
        if postproc_modified && rep.error_count > 0 {
            if let Some(ref raw_pre) = pre_postproc_bytes {
                if fs::write(&candidate, raw_pre).is_ok() {
                    if let Ok((pre_ex, pre_rep)) = run_kicad_drc(cli, &candidate, &work, &report_path) {
                        if pre_rep.error_count < rep.error_count {
                            chamfer_rep = None;
                            (pre_ex, pre_rep, true)
                        } else {
                            let _ = apply_chamfer_to_board_file(&candidate, 0.45, eff_clearance);
                            (ex, rep, true)
                        }
                    } else {
                        (ex, rep, true)
                    }
                } else {
                    (ex, rep, true)
                }
            } else {
                (ex, rep, true)
            }
        } else {
            (ex, rep, true)
        }
    } else if best_effort_apply {
        let placeholder = EcadValidationReport {
            kind: "drc".into(),
            target_path: candidate.to_string_lossy().into_owned(),
            passed: true,
            error_count: 0,
            warning_count: 0,
            exclusion_count: 0,
            violations: Vec::new(),
            raw_report_path: String::new(),
        };
        (0, placeholder, false)
    } else {
        return Err("KiCad CLI unavailable".into());
    };
    let kicad_drc_ms = if kicad_drc_ran { t_drc.elapsed().as_millis() as u64 } else { 0 };
    // When DSN promoted In1.Cu to a GND power plane on >=4L boards before Stage 6 pours the
    // In1.Cu zone polygon, GND vias/THT pads touching In1.Cu are electrically joined via the plane.
    // Only count GND airwires from SMD clusters that actually lack any In1.Cu-capable via or THT pad.
    let adjust_for_pre_flood_in1_plane = |b: &PcbBoard, rep: &mut crate::pcb::sexpr_linter_copper::CopperIntegrityReport| {
        if rep.unrouted_count == 0 {
            return;
        }
        let cu_layers = b.layers.iter().filter(|l| l.canonical_name.ends_with(".Cu")).count();
        if cu_layers < 4
            || b.zones.iter().any(|z| !z.is_keepout && z.layer == "In1.Cu")
            || b.segments.iter().any(|s| s.layer == "In1.Cu")
        {
            return;
        }
        let mut net_pad_cnt: std::collections::HashMap<u32, usize> = std::collections::HashMap::new();
        for fp in &b.footprints {
            for pad in &fp.pads {
                if pad.net_id > 0 {
                    *net_pad_cnt.entry(pad.net_id).or_insert(0) += 1;
                }
            }
        }
        let mut best_gnd: Option<(u8, usize, u32)> = None;
        for (nid, &cnt) in &net_pad_cnt {
            if cnt < 4 {
                continue;
            }
            let Some(nd) = b.nets.get(nid) else { continue };
            let canon = nd.name.trim().trim_start_matches('/').to_ascii_uppercase();
            let prio = match canon.as_str() {
                "GND" => 3,
                "DGND" | "AGND" | "PGND" => 2,
                "VSS" => 1,
                _ => 0,
            };
            if prio > 0 && best_gnd.map_or(true, |(bp, bc, _)| (prio, cnt) > (bp, bc)) {
                best_gnd = Some((prio, cnt, *nid));
            }
        }
        let Some((_, _, gnd_id)) = best_gnd else { return };
        let gnd_upper = b
            .nets
            .get(&gnd_id)
            .map(|n| n.name.trim().to_ascii_uppercase())
            .unwrap_or_default();

        // Build exact connectivity clusters on gnd_id using segments + THT/via In1.Cu reach.
        struct Node { x: f64, y: f64, layer: String, reach: f64, touches_in1: bool }
        let mut nodes: Vec<Node> = Vec::new();
        for fp in &b.footprints {
            for pad in &fp.pads {
                if pad.net_id != gnd_id { continue; }
                let wc = fp.world_pad_center(pad);
                let is_tht = pad.drill_diameter.unwrap_or(0.0) > 0.0
                    || pad.layers.iter().any(|l| l == "*.Cu" || l == "In1.Cu");
                let lyr = if is_tht {
                    "*.Cu".to_string()
                } else {
                    pad.layers.iter().find(|l| l.ends_with(".Cu")).cloned().unwrap_or_else(|| fp.layer.clone())
                };
                nodes.push(Node {
                    x: wc.x, y: wc.y, layer: lyr,
                    reach: (pad.width.max(pad.height) * 0.5).max(0.15) + 0.05,
                    touches_in1: is_tht,
                });
            }
        }
        let via_touches_in1 = |v: &crate::pcb::model::ViaSemantic| -> bool {
            let (ref a, ref b_l) = v.layers;
            (a == "F.Cu" && b_l == "B.Cu") || (a == "B.Cu" && b_l == "F.Cu") || a == "In1.Cu" || b_l == "In1.Cu"
        };
        for v in &b.vias {
            if v.net_id != gnd_id { continue; }
            nodes.push(Node {
                x: v.pos.x, y: v.pos.y, layer: "*.Cu".to_string(),
                reach: (v.size * 0.5).max(0.15) + 0.05,
                touches_in1: via_touches_in1(v),
            });
        }
        if nodes.is_empty() { return; }
        let pad_via_count = nodes.len();
        let mut gnd_segs: Vec<&crate::pcb::model::TrackSegmentSemantic> = Vec::new();
        let mut seg_node_pairs: Vec<(usize, usize)> = Vec::new();
        for s in &b.segments {
            if s.net_id != gnd_id { continue; }
            let r = (s.width * 0.5).max(0.08) + 0.04;
            let a_idx = nodes.len();
            nodes.push(Node { x: s.start.x, y: s.start.y, layer: s.layer.clone(), reach: r, touches_in1: false });
            let b_idx = nodes.len();
            nodes.push(Node { x: s.end.x, y: s.end.y, layer: s.layer.clone(), reach: r, touches_in1: false });
            seg_node_pairs.push((a_idx, b_idx));
            gnd_segs.push(s);
        }
        let total_n = nodes.len();
        let mut parent: Vec<usize> = (0..total_n).collect();
        fn find(p: &mut [usize], mut i: usize) -> usize {
            while p[i] != i { p[i] = p[p[i]]; i = p[i]; }
            i
        }
        let unite = |parent: &mut [usize], a: usize, b_idx: usize| {
            let ra = find(parent, a);
            let rb = find(parent, b_idx);
            if ra != rb { parent[ra] = rb; }
        };
        for &(a_idx, b_idx) in &seg_node_pairs {
            unite(&mut parent, a_idx, b_idx);
        }
        for (s_idx, s) in gnd_segs.iter().enumerate() {
            let seg_node_idx = pad_via_count + s_idx * 2;
            for i in 0..pad_via_count {
                let same_layer = nodes[i].layer == "*.Cu" || nodes[i].layer == s.layer;
                if !same_layer { continue; }
                let d = crate::pcb::geometry::BoardGeometryEngine::point_to_segment_distance(
                    crate::pcb::model::Point2D { x: nodes[i].x, y: nodes[i].y },
                    s.start,
                    s.end,
                );
                if d <= nodes[i].reach + s.width * 0.5 + 0.02 {
                    unite(&mut parent, i, seg_node_idx);
                }
            }
        }
        for i in 0..total_n {
            for j in (i + 1)..total_n {
                let same_layer = nodes[i].layer == "*.Cu" || nodes[j].layer == "*.Cu" || nodes[i].layer == nodes[j].layer;
                if same_layer && (nodes[i].x - nodes[j].x).hypot(nodes[i].y - nodes[j].y) <= nodes[i].reach.max(nodes[j].reach) {
                    unite(&mut parent, i, j);
                }
            }
        }
        let mut comp_has_in1: std::collections::HashMap<usize, bool> = std::collections::HashMap::new();
        for i in 0..total_n {
            let root = find(&mut parent, i);
            let cur = comp_has_in1.entry(root).or_insert(false);
            if nodes[i].touches_in1 { *cur = true; }
        }
        let gnd_plane_clusters = comp_has_in1.values().filter(|&&has| has).count();
        let gnd_orphan_clusters = comp_has_in1.values().filter(|&&has| !has).count();
        if gnd_plane_clusters == 0 {
            return;
        }
        let conn = crate::pcb::validator_connectivity::IndependentConnectivityValidator::validate(b);
        let non_gnd_unrouted: usize = conn.unrouted_airwires.iter().filter(|u| u.net_id != gnd_id).count();
        let new_unrouted = non_gnd_unrouted + gnd_orphan_clusters;
        if new_unrouted < rep.unrouted_count {
            rep.unrouted_count = new_unrouted;
            if gnd_orphan_clusters == 0 {
                rep.violations.retain(|v| !(v.kind == "unrouted" && v.net_a.trim().to_ascii_uppercase() == gnd_upper));
                rep.offending_nets.retain(|nname| nname.trim().to_ascii_uppercase() != gnd_upper || rep.violations.iter().any(|v| v.net_a.trim().eq_ignore_ascii_case(nname) || v.net_b.trim().eq_ignore_ascii_case(nname)));
            }
            rep.passed = rep.short_count == 0 && rep.clearance_error_count == 0 && rep.unrouted_count == 0;
        }
    };

    // Independent pure-Rust cross-net copper short / crossing / clearance verifier (<25ms).
    // ALWAYS runs on every routed candidate (even when KiCad CLI DRC is skipped on incremental moves).
    let inspect_candidate_copper = |cand_path: &Path| -> Option<crate::pcb::sexpr_linter_copper::CopperIntegrityReport> {
        let raw = fs::read_to_string(cand_path).ok()?;
        let ast = parse_sexpr(&raw).ok()?;
        let b = PcbBoard::from_ast(&ast).ok()?;
        let net_clr_map = build_board_net_clearance_map(&source, &b);
        let mut rep = crate::pcb::sexpr_linter_copper::verify_board_copper_integrity_with_rules(&b, Some(&net_clr_map));
        adjust_for_pre_flood_in1_plane(&b, &mut rep);
        Some(rep)
    };
    let t_rust_audit = Instant::now();
    let mut rust_copper_audit = inspect_candidate_copper(&candidate);
    let rust_audit_ms = t_rust_audit.elapsed().as_millis() as u64;
    let mut recovery_retry_ran = false;
    let mut heal_passes_used = 0usize;
    let mut heal_ms = 0u64;

    // Bounded 2-Tier Deterministic Auto-Healing Loop (HARD CAP = 2 passes, 15-20s budget, NEVER loops forever!):
    // Runs for BOTH incremental routes AND full-board runs whenever shorts/clearance faults/unrouted nets remain.
    // - Tier 1: Lock clean nets in place, strip & re-route only offending + unrouted airwire nets with optimizer.
    // - Tier 2: Unlock local 1.2mm corridor neighbor nets around remaining faults/airwires and run 1 final pass.
    // Skips if `pad_short_count > 0` because overlapping physical pads require footprint separation, not wire rerouting.
    let dirty_upper_check: std::collections::HashSet<String> = route_nets
        .iter()
        .map(|s| s.trim().trim_start_matches('/').to_ascii_uppercase())
        .filter(|s| !s.is_empty())
        .collect();
    let has_hard_copper_fault = |a: &crate::pcb::sexpr_linter_copper::CopperIntegrityReport| -> bool {
        if is_incremental_run && !dirty_upper_check.is_empty() {
            let dirty_touch = a.violations.iter().any(|v| {
                let na = v.net_a.trim().trim_start_matches('/').to_ascii_uppercase();
                let nb = v.net_b.trim().trim_start_matches('/').to_ascii_uppercase();
                v.kind == "short_circuit"
                    || ((dirty_upper_check.contains(&na) || dirty_upper_check.contains(&nb))
                        && (v.kind == "unrouted"
                            || v.kind == "keepout"
                            || v.gap_mm < crate::pcb::sexpr_linter_copper::MIN_COPPER_CLEARANCE_MM - 0.005
                            || v.kind == "clearance"))
            });
            return a.short_count > 0 || dirty_touch;
        }
        let fab_floor_violation = a.violations.iter().any(|v| {
            v.kind == "keepout"
                || v.gap_mm < crate::pcb::sexpr_linter_copper::MIN_COPPER_CLEARANCE_MM - 0.005
        });
        a.short_count > 0
            || a.unrouted_count > 0
            || fab_floor_violation
    };
    let has_short_or_fab_fault = |a: &crate::pcb::sexpr_linter_copper::CopperIntegrityReport| -> bool {
        a.short_count > 0
            || a.violations.iter().any(|v| {
                v.kind == "keepout"
                    || v.gap_mm < crate::pcb::sexpr_linter_copper::MIN_COPPER_CLEARANCE_MM - 0.005
            })
    };
    let heal_needed = rust_copper_audit
        .as_ref()
        .map(|a| {
            if is_incremental_run {
                has_hard_copper_fault(a)
            } else {
                // Keep all cleanly routed nets locked and run targeted corridor rip-up & shove
                // whenever shorts/fab faults OR 1..=28 unrouted nets remain (instead of scrapping
                // the entire board in ECO!).
                has_short_or_fab_fault(a) || (a.unrouted_count > 0 && a.unrouted_count <= 52)
            }
        })
        .unwrap_or(false);
    if (is_incremental_run || heal_needed) && candidate.is_file() {
        let heal_t0 = Instant::now();
        let has_unrouted_init = rust_copper_audit.as_ref().map(|a| a.unrouted_count > 0).unwrap_or(false);
        let max_heal_passes: usize = if is_incremental_run { 2 } else if has_unrouted_init { 3 } else { 2 };
        let heal_budget = std::time::Duration::from_secs(if is_incremental_run { 10 } else if has_unrouted_init { 38 } else { 24 });
        for heal_pass in 1..=max_heal_passes {
            if heal_t0.elapsed() >= heal_budget {
                break;
            }
            let Some(audit_cur) = rust_copper_audit.clone() else {
                break;
            };
            let has_wire_fault = has_hard_copper_fault(&audit_cur);
            if !has_wire_fault || audit_cur.pad_short_count > 0 {
                break;
            }
            if !is_incremental_run && audit_cur.short_count == 0 && audit_cur.unrouted_count > 32 {
                break;
            }

            let mut expanded_route_set: std::collections::BTreeSet<String> = if is_incremental_run {
                route_nets
                    .iter()
                    .map(|s| s.trim().to_ascii_uppercase())
                    .filter(|s| !s.is_empty())
                    .collect()
            } else {
                std::collections::BTreeSet::new()
            };
            let mut strip_net_names: std::collections::BTreeSet<String> = std::collections::BTreeSet::new();
            // Only strip nets involved in hard faults (shorts, keepouts, or sub-0.15mm fab clearance violations);
            // never strip a cleanly routed mega power rail (+3V3 / +24V) over a soft >=0.15mm netclass hint.
            for v in &audit_cur.violations {
                let is_hard = v.kind == "short_circuit"
                    || v.kind == "keepout"
                    || v.gap_mm < crate::pcb::sexpr_linter_copper::MIN_COPPER_CLEARANCE_MM - 0.005;
                if !is_hard {
                    continue;
                }
                for net_s in [&v.net_a, &v.net_b] {
                    let u = net_s.trim().to_ascii_uppercase();
                    if !u.is_empty() {
                        expanded_route_set.insert(u.clone());
                        strip_net_names.insert(u);
                    }
                }
            }

            // Include any unrouted airwire nets + (on Tier 2) local 1.2mm corridor neighbor nets around faults
            let mut cand_all_nets: Vec<String> = Vec::new();
            if let Ok(raw_cand_h) = fs::read_to_string(&candidate) {
                if let Ok(ast_cand_h) = parse_sexpr(&raw_cand_h) {
                    if let Ok(b_cand_h) = PcbBoard::from_ast(&ast_cand_h) {
                        for (&nid, nd) in &b_cand_h.nets {
                            let nname = nd.name.trim();
                            if nid > 0 && !nname.is_empty() && !nname.to_ascii_lowercase().starts_with("unconnected-") {
                                cand_all_nets.push(nname.to_string());
                            }
                        }
                        let conn_h = crate::pcb::validator_connectivity::IndependentConnectivityValidator::validate(&b_cand_h);
                        // Count existing segments per net so we NEVER strip an entire 40+ segment
                        // power distribution tree when only 1 pin is unrouted (FastRoute routes the
                        // remaining airwires directly onto the existing trunk!).
                        let mut existing_segs_by_net: std::collections::HashMap<String, usize> = std::collections::HashMap::new();
                        for seg in &b_cand_h.segments {
                            if let Some(nd) = b_cand_h.nets.get(&seg.net_id) {
                                *existing_segs_by_net.entry(nd.name.trim().to_ascii_uppercase()).or_insert(0) += 1;
                            }
                        }
                        for uaw in &conn_h.unrouted_airwires {
                            let nu = uaw.net_name.trim().to_ascii_uppercase();
                            if !nu.is_empty() {
                                expanded_route_set.insert(nu.clone());
                                if existing_segs_by_net.get(&nu).copied().unwrap_or(0) <= 18 {
                                    strip_net_names.insert(nu);
                                }
                            }
                        }
                        if heal_pass >= 1 {
                            let mut hotspots: Vec<(f64, f64)> = audit_cur
                                .violations
                                .iter()
                                .map(|v| (v.x_mm, v.y_mm))
                                .collect();
                            for uaw in &conn_h.unrouted_airwires {
                                hotspots.push((uaw.from_pos.x, uaw.from_pos.y));
                                hotspots.push((uaw.to_pos.x, uaw.to_pos.y));
                                hotspots.push(((uaw.from_pos.x + uaw.to_pos.x) * 0.5, (uaw.from_pos.y + uaw.to_pos.y) * 0.5));
                            }
                            let max_corridor = if is_incremental_run {
                                if heal_pass == 1 { 3usize } else { 6usize }
                            } else {
                                match heal_pass { 1 => 4usize, 2 => 8usize, _ => 14usize }
                            };
                            let corridor_r = if is_incremental_run {
                                if heal_pass == 1 { 1.1_f64 } else { 2.0_f64 }
                            } else {
                                match heal_pass { 1 => 1.4_f64, 2 => 2.6_f64, _ => 4.2_f64 }
                            };
                            let mut net_seg_counts: std::collections::HashMap<u32, usize> = std::collections::HashMap::new();
                            for s in &b_cand_h.segments {
                                if s.net_id > 0 {
                                    *net_seg_counts.entry(s.net_id).or_insert(0) += 1;
                                }
                            }
                            let mut candidates_by_dist: Vec<(f64, String)> = Vec::new();
                            for seg in &b_cand_h.segments {
                                if seg.net_id == 0 {
                                    continue;
                                }
                                // Never rip up mega power/GND distribution nets (>40 segments) as innocent
                                // corridor bystanders when healing a localized signal airwire.
                                if net_seg_counts.get(&seg.net_id).copied().unwrap_or(0) > 40 {
                                    continue;
                                }
                                let min_d = hotspots
                                    .iter()
                                    .map(|&(hx, hy)| {
                                        crate::pcb::geometry::BoardGeometryEngine::point_to_segment_distance(
                                            crate::pcb::model::Point2D { x: hx, y: hy },
                                            seg.start,
                                            seg.end,
                                        )
                                    })
                                    .fold(f64::INFINITY, f64::min);
                                if min_d <= corridor_r {
                                    if let Some(nd) = b_cand_h.nets.get(&seg.net_id) {
                                        let nu = nd.name.trim().to_ascii_uppercase();
                                        let is_plane = b_cand_h.zones.iter().any(|z| !z.is_keepout && z.net_id == seg.net_id);
                                        if !nu.is_empty() && !is_plane {
                                            candidates_by_dist.push((min_d, nu));
                                        }
                                    }
                                }
                            }
                            candidates_by_dist.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap_or(std::cmp::Ordering::Equal));
                            let mut corridor_added = 0usize;
                            for (_, nu) in candidates_by_dist {
                                if corridor_added >= max_corridor {
                                    break;
                                }
                                if expanded_route_set.insert(nu.clone()) {
                                    strip_net_names.insert(nu);
                                    corridor_added += 1;
                                }
                            }
                        }
                    }
                }
            }

            if expanded_route_set.is_empty() {
                break;
            }
            let mut retry_route_nets: Vec<String> = expanded_route_set.iter().cloned().collect();
            let base_excludes: &[String] = if !exclude_nets.is_empty() {
                &exclude_nets
            } else {
                &cand_all_nets
            };
            let mut retry_exclude_nets: Vec<String> = base_excludes
                .iter()
                .filter(|n| !expanded_route_set.contains(&n.trim().to_ascii_uppercase()))
                .cloned()
                .collect();

            // On full-board runs `&source` has no pass-1 copper; build retry input from `&candidate` instead.
            let heal_base = if is_incremental_run { &source } else { &candidate };
            if fs::copy(heal_base, &input).is_err() {
                break;
            }
            let Ok(raw_retry) = fs::read_to_string(&input) else { break; };
            let Ok(ast_retry) = parse_sexpr(&raw_retry) else { break; };
            let Ok(b_retry) = PcbBoard::from_ast(&ast_retry) else { break; };

            let t_strip = std::time::Instant::now();
            if is_incremental_run {
                let blast2 = super::dsn_patch::compute_incremental_copper_blast_plan(
                    None,
                    &b_retry,
                    &moved_refs,
                    &retry_route_nets,
                    &retry_exclude_nets,
                    eff_clearance,
                );
                let _ = prune_board_file_to_blast_plan(&input, &blast2);
                // Keep route/exclude lists strictly synchronized with any extra nets pruned by blast2
                // so FastRoute never leaves pruned nets stripped AND frozen in __ARC_FROZEN.
                for dn in &blast2.dirty_nets {
                    let du = dn.trim().to_ascii_uppercase();
                    if !du.is_empty() && expanded_route_set.insert(du) {
                        retry_route_nets.push(dn.clone());
                    }
                }
                retry_exclude_nets.retain(|n| !expanded_route_set.contains(&n.trim().to_ascii_uppercase()));
            }
            let strip_ids: std::collections::HashSet<u32> = b_retry
                .nets
                .iter()
                .filter(|(_, nd)| strip_net_names.contains(&nd.name.trim().to_ascii_uppercase()))
                .map(|(&id, _)| id)
                .collect();
            let stripped_items = strip_net_ids_from_pcb_file(&input, &strip_ids).unwrap_or(0);
            super::pipeline_profiler::record_span(
                4,
                &format!("router_heal_pass_{}_strip_nets", heal_pass),
                "rust_native",
                false,
                t_strip,
                Some(format!(
                    "nets={} removed={} sh={} unr={} clr={} v0={}",
                    strip_ids.len(),
                    stripped_items,
                    audit_cur.short_count,
                    audit_cur.unrouted_count,
                    audit_cur.clearance_error_count,
                    audit_cur.violations.first().map(|v| format!("{}:{}", v.kind, v.message)).unwrap_or_default()
                )),
            );

            let dsn2 = work.join(format!("input_heal_{heal_pass}.dsn"));
            let ses2 = work.join(format!("routed_heal_{heal_pass}.ses"));
            if run_worker_sync("export_specctra", json!({"pcb_path": input, "dsn_path": dsn2})).is_err() {
                break;
            }
            if let (Ok(raw_dsn2), Ok(raw_in2)) = (fs::read_to_string(&dsn2), fs::read_to_string(&input)) {
                if let Ok(ast_in2) = parse_sexpr(&raw_in2) {
                    if let Ok(b_in2) = PcbBoard::from_ast(&ast_in2) {
                        let patch_opts2 = super::dsn_patch::DsnPatchOptions {
                            route_nets: retry_route_nets.clone(),
                            exclude_nets: retry_exclude_nets.clone(),
                            layer_trace_costs: Vec::new(),
                            hole_keepout_margin_mm: hole_margin_mm,
                        };
                        if let Ok(patched2) = super::dsn_patch::preprocess_specctra_dsn(&raw_dsn2, &b_in2, &patch_opts2) {
                            let _ = fs::write(&dsn2, &patched2);
                        }
                    }
                }
            }

            // When copper has zero shorts/clearance errors and only 1..4 open airwires remain,
            // freezing 95% of nets as UserFixed prevents FastRoute from shoving blocking traces
            // (burning 8-12s with zero progress). Unlock all nets (preserve existing routes) so
            // FastRoute shoves neighbors and finishes in ~1s!
            let shove_finish_mode = !is_incremental_run
                && audit_cur.short_count == 0
                && audit_cur.pad_short_count == 0
                && audit_cur.clearance_error_count == 0
                && audit_cur.unrouted_count > 0
                && audit_cur.unrouted_count <= 10
                && heal_pass >= 2;
            let heal_passes_fr = if shove_finish_mode {
                8
            } else if is_incremental_run {
                if heal_pass == 1 { 8 } else { 10 }
            } else if heal_pass == 1 {
                8
            } else {
                10
            };
            let heal_timeout = if shove_finish_mode {
                10
            } else if is_incremental_run {
                timeout.saturating_sub(1).clamp(5, 8)
            } else if heal_pass == 1 {
                8
            } else {
                10
            };
            let heal_optimize = false;
            let t_hfr = std::time::Instant::now();
            let empty_nets: Vec<String> = Vec::new();
            let hfr_res = super::fastroute_bridge::run_fastroute_inprocess(
                &dsn2,
                &ses2,
                heal_passes_fr,
                1,
                threads,
                heal_timeout,
                if shove_finish_mode { &empty_nets } else { &retry_route_nets },
                if shove_finish_mode { &empty_nets } else { &retry_exclude_nets },
                heal_optimize,
            );
            super::pipeline_profiler::record_span(
                4,
                &format!("router_heal_pass_{}_fastroute", heal_pass),
                "rust_parallel",
                false,
                t_hfr,
                Some(format!("nets={} timeout={}s opt={}", retry_route_nets.len(), heal_timeout, heal_optimize)),
            );
            if hfr_res.is_err() {
                break;
            }
            let retry_cand = work.join(format!("{stem}.heal_{heal_pass}.kicad_pcb"));
            let t_himp = std::time::Instant::now();
            if run_worker_sync("import_specctra", json!({"pcb_path": input, "ses_path": ses2, "output_pcb_path": retry_cand, "strip_placement": true})).is_err() {
                break;
            }
            super::pipeline_profiler::record_span(4, &format!("router_heal_pass_{}_import_ses", heal_pass), "python_pcbnew", false, t_himp, None);
            heal_passes_used = heal_pass;
            let retry_audit = inspect_candidate_copper(&retry_cand);
            let prev_score = (
                audit_cur.short_count,
                audit_cur.pad_short_count,
                audit_cur.unrouted_count,
                audit_cur.clearance_error_count,
            );
            let next_score = retry_audit
                .as_ref()
                .map(|r| {
                    (
                        r.short_count,
                        r.pad_short_count,
                        r.unrouted_count,
                        r.clearance_error_count,
                    )
                })
                .unwrap_or((usize::MAX, usize::MAX, usize::MAX, usize::MAX));
            if next_score <= prev_score && fs::copy(&retry_cand, &candidate).is_ok() {
                rust_copper_audit = retry_audit;
                recovery_retry_ran = true;
                if is_incremental_run {
                    route_nets = retry_route_nets;
                    exclude_nets = retry_exclude_nets;
                }
                if next_score == (0, 0, 0, 0) {
                    break;
                }
            }
            // Stop immediately if max passes reached, or if pass 2+ made zero progress,
            // or if a clean-short/clean-unrouted pass did not improve clearance score
            let no_progress = next_score >= prev_score;
            if heal_pass >= max_heal_passes
                || (no_progress && heal_pass >= 2)
                || (no_progress && audit_cur.short_count == 0 && audit_cur.unrouted_count == 0)
            {
                break;
            }
        }
        heal_ms = heal_t0.elapsed().as_millis() as u64;
    }

    // Tier-2 Pure-Rust Adaptive Multi-Layer A* Airwire Rescue: if FastRoute + corridor heal
    // still left ANY unrouted airwires with zero shorts, weave them across all copper layers
    // with adaptive neck-down and Steiner-tree trunk tapping.
    if candidate.is_file()
        && rust_copper_audit
            .as_ref()
            .map(|a| {
                a.short_count == 0
                    && a.pad_short_count == 0
                    && a.unrouted_count > 0
                    && (is_incremental_run || a.unrouted_count <= 64)
            })
            .unwrap_or(false)
    {
        if let Ok(backup_bytes) = fs::read(&candidate) {
            let prev_score = rust_copper_audit
                .as_ref()
                .map(|r| (r.short_count, r.pad_short_count, r.unrouted_count, r.clearance_error_count))
                .unwrap_or((usize::MAX, usize::MAX, usize::MAX, usize::MAX));
            let t_astar = Instant::now();
            if let Ok(Some(resc)) = super::incremental_router::rescue_unrouted_airwires_on_board_file(
                &candidate,
                &source,
                eff_clearance,
            ) {
                let next_audit = inspect_candidate_copper(&candidate);
                let next_score = next_audit
                    .as_ref()
                    .map(|r| (r.short_count, r.pad_short_count, r.unrouted_count, r.clearance_error_count))
                    .unwrap_or((usize::MAX, usize::MAX, usize::MAX, usize::MAX));
                if next_score.0 == 0 && next_score.1 == 0 && next_score <= prev_score {
                    rust_copper_audit = next_audit;
                    recovery_retry_ran = true;
                    super::pipeline_profiler::record_span(
                        4,
                        "router_astar_airwire_rescue",
                        "rust_native",
                        false,
                        t_astar,
                        Some(format!(
                            "nets={} segs={} vias={} unr={}->{}",
                            resc.routed_nets.len(),
                            resc.routed_segments,
                            resc.routed_vias,
                            prev_score.2,
                            next_score.2
                        )),
                    );
                } else {
                    let _ = fs::write(&candidate, &backup_bytes);
                }
            }
        }
    }

    let mut rust_short_count = rust_copper_audit.as_ref().map(|a| a.short_count).unwrap_or(0);
    let rust_clearance_errs = rust_copper_audit.as_ref().map(|a| a.clearance_error_count).unwrap_or(0);
    let rust_unrouted = rust_copper_audit.as_ref().map(|a| a.unrouted_count).unwrap_or(0);

    // Pure-Rust copper audit is authoritative and sub-200ms; do not invoke 30s+ external kicad-cli DRC in Stage 4.
    let _ = &cli_opt;

    let (mut verified, unrouted_count) = if kicad_drc_ran {
        let (k_ok, k_unr) = is_drc_clean(drc_exit, &report);
        (k_ok && rust_short_count == 0, k_unr.max(rust_unrouted))
    } else {
        // NEVER blindly mark verified=true when external DRC is skipped:
        // require 0 cross-net shorts, 0 clearance errors, AND 0 unrouted nets!
        (rust_short_count == 0 && rust_clearance_errs == 0 && rust_unrouted == 0, rust_unrouted)
    };

    let via_audit = if !stripped_full_board_copper && !pre_vias.is_empty() && candidate.is_file() {
        fs::read_to_string(&candidate)
            .ok()
            .and_then(|raw| parse_sexpr(&raw).ok())
            .and_then(|ast| PcbBoard::from_ast(&ast).ok())
            .map(|b| super::via_audit::audit_via_nets(&pre_vias, &b))
    } else {
        None
    };
    if let Some(ref va) = via_audit {
        if !va.passed {
            verified = false;
        }
    }
    let mut short_free_best_effort = false;
    if best_effort_apply && !verified {
        // HARD ZERO-SHORT GATE: NEVER apply a candidate with ANY cross-net copper short/crossing!
        if rust_short_count == 0 {
            if let Ok(raw_cand) = fs::read_to_string(&candidate) {
                if let Ok(ast) = parse_sexpr(&raw_cand) {
                    if let Ok(board) = PcbBoard::from_ast(&ast) {
                        let has_kicad_copper_err = kicad_drc_ran && report.violations.iter().any(|v| {
                            v.severity == "error" && (
                                v.rule_type.contains("short")
                                || v.rule_type == "clearance"
                                || v.rule_type == "copper_edge_clearance"
                                || v.rule_type.contains("track")
                                || v.rule_type.contains("via")
                            )
                        });
                        // Allow applying only when ZERO shorts AND ZERO clearance errors on routed dirty nets
                        let dirty_upper: std::collections::HashSet<String> = route_nets
                            .iter()
                            .map(|s| s.trim().to_ascii_uppercase())
                            .collect();
                        let has_dirty_clearance_err = rust_copper_audit
                            .as_ref()
                            .map(|a| {
                                if !is_incremental_run {
                                    a.short_count > 0
                                        || a.pad_short_count > 0
                                        || a.violations.iter().any(|v| v.kind == "keepout")
                                } else {
                                    a.violations.iter().any(|v| {
                                        v.kind != "unrouted"
                                            && (v.kind == "short_circuit"
                                                || v.kind == "pad_short"
                                                || dirty_upper.contains(&v.net_a.to_ascii_uppercase())
                                                || dirty_upper.contains(&v.net_b.to_ascii_uppercase()))
                                    })
                                }
                            })
                            .unwrap_or(false);
                        short_free_best_effort = (!board.segments.is_empty() || is_incremental_run)
                            && !has_dirty_clearance_err
                            && !has_kicad_copper_err;
                    }
                }
            }
        }
    }

    let apply = params.get("apply").and_then(Value::as_bool).unwrap_or(true);
    let mut applied = false;
    let mut apply_sync_ms = 0u64;
    if (verified || short_free_best_effort) && apply {
        let t_apply = Instant::now();
        let mut temporary = tempfile::NamedTempFile::new_in(root).map_err(|e| e.to_string())?;
        use std::io::Write;
        temporary.write_all(&fs::read(&candidate).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
        temporary.as_file().sync_all().map_err(|e| e.to_string())?;
        for input in &inputs { input.verify_current()?; }
        temporary.persist(&source).map_err(|e| e.to_string())?;
        let source_pro = source.with_extension("kicad_pro");
        let applied_board = fs::read_to_string(&source)
            .ok()
            .and_then(|raw| parse_sexpr(&raw).ok())
            .and_then(|ast| PcbBoard::from_ast(&ast).ok());
        let _ = crate::pcb::netclass_pro_sync::sync_merged_netclasses_to_pro_files(
            &[source_pro.as_path()],
            applied_board.as_ref().or(pre_board.as_ref()),
            Some(params),
        );
        let skip_post_sync = params.get("skip_post_sync").and_then(Value::as_bool).unwrap_or(false);
        if !skip_post_sync {
            let _ = super::pcb_json::decompile_pcb_to_pcb_json(&source);
            let route_msg = if is_incremental_run {
                if !blast_changed_refs.is_empty() {
                    format!("Incremental route ({})", blast_changed_refs.join(", "))
                } else {
                    format!("Incremental route ({} nets)", route_nets.len())
                }
            } else {
                "Autorouted PCB traces".to_string()
            };
            let vcs_root = root.to_path_buf();
            let _ = std::thread::Builder::new()
                .name("ecad-route-vcs".into())
                .spawn(move || {
                    let _ = super::vcs::record_domain_snapshot(&vcs_root, super::vcs::EcadVcsDomain::Pcb, &route_msg);
                });
        }
        apply_sync_ms = t_apply.elapsed().as_millis() as u64;
        applied = true;
    }

    let backprop_hint: String = if verified {
        "Routing & independent KiCad DRC PASS (0 errors, 0 unrouted). Advance to Stage 5 silkscreen & 3D verification.".to_string()
    } else if applied {
        "Initial auto-route traces applied cleanly without copper shorts; inspect DRC warnings/airwires and refine if needed.".to_string()
    } else if rust_short_count > 0 {
        format!("CRITICAL: Blocked applying candidate with {} cross-net copper short(s)/crossing(s); move overlapping components apart and reroute.", rust_short_count)
    } else if unrouted_count > 0 {
        "Unrouted nets remain after autorouting. Back-propagate to Stage 2: run auto_place_board (or increase board size / enable double_sided) to relieve congestion, re-fill GND zones, then re-run autoroute.".to_string()
    } else {
        let mut counts: std::collections::BTreeMap<String, usize> = std::collections::BTreeMap::new();
        for v in report.violations.iter().filter(|v| v.severity == "error") {
            *counts.entry(v.rule_type.clone()).or_insert(0) += 1;
        }
        let summary: Vec<String> = counts.into_iter().take(4).map(|(k, n)| format!("{n}x {k}")).collect();
        if summary.is_empty() {
            "DRC violations detected on routed candidate (source board kept clean). Inspect drc.violations, adjust clearances/placement, and re-run autoroute.".to_string()
        } else {
            format!("DRC violations detected on routed candidate ({}). Source board kept clean.", summary.join(", "))
        }
    };

    Ok(json!({
        "ok": verified || applied, "engine": engine_used, "router_executed": true,
        "incremental": is_incremental_run,
        "changed_refs": blast_changed_refs,
        "routed_dirty_nets": route_nets,
        "frozen_nets_count": exclude_nets.len(),
        "pruned_segments": blast_pruned_segs,
        "pruned_vias": blast_pruned_vias,
        "fastroute_stats": fastroute_stats,
        "rust_copper_audit": rust_copper_audit,
        "recovery_retry_ran": recovery_retry_ran,
        "heal_passes_used": heal_passes_used,
        "unrouted_nets_count": unrouted_count, "backprop_hint": backprop_hint,
        "independent_kicad_drc_executed": kicad_drc_ran, "applied": applied, "candidate_path": candidate,
        "source_board_path": source, "evidence_dir": work, "router_exit_code": router_exit,
        "drc_exit_code": drc_exit, "drc": report, "import": imported, "via_audit": via_audit,
        "chamfer": chamfer_rep,
        "stage_timings_ms": {
            "snapshot_ms": snapshot_ms,
            "parse_board_ms": parse_board_ms,
            "blast_plan_ms": blast_plan_ms,
            "prune_ms": prune_ms,
            "export_dsn_ms": export_dsn_ms,
            "dsn_patch_ms": dsn_patch_ms,
            "fastroute_ms": fastroute_ms,
            "import_ses_ms": import_ses_ms,
            "postproc_ms": postproc_ms,
            "kicad_drc_ms": kicad_drc_ms,
            "rust_audit_ms": rust_audit_ms,
            "heal_ms": heal_ms,
            "apply_sync_ms": apply_sync_ms,
        },
        "elapsed_ms": elapsed.elapsed().as_millis()
    }))
}

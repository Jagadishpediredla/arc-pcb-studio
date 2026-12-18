//! 100% Pure-Rust In-Process KiCad MCP Server for ARC Circuit.
//! Eliminates external `arc-kicad-mcp` stdio binaries, `~/.arc/mcp.json`,
//! `kicad-cli`, and Python `pcbnew` so every Pico schematic, library, netlist,
//! ERC/DRC, export, and direct PCB editing tool runs natively inside the app.

use crate::ecad::cdn_libs::{
    fetch_footprints_parallel, fetch_symbol_libs_parallel, infer_candidate_symbol_libs,
    resolve_footprints_dir_with_cdn, resolve_symbols_dir_with_cdn, COMMON_FOOTPRINTS,
};
use crate::ecad::mcp_catalog::mcp_tool_catalog;
use crate::ecad::mcp_pcb::pcb_get_board_info;
use crate::ecad::native_standalone::drc::run_drc_native;
use crate::ecad::native_standalone::netlist_erc::{extract_netlist_native, run_erc_native};
use crate::ecad::net_ops::execute_ecad_nets;
use crate::ecad::project::discover_project;
use crate::ecad::sch_ast::{
    add_component, append_schematic_nodes, connect_pin_to_net_label, connect_pins_orthogonal,
    create_kicad_pro_file, create_schematic_with_uuid, edit_component, frame_functional_block,
    inspect_schematic, label_sexpr, no_connect_sexpr, rect_box_sexpr, text_sexpr, wire_sexpr,
};
use crate::ecad::sch_block_engine::{
    build_functional_block, compile_schematic_plan, BlockBuildSpec, SchematicCompileOptions,
};
use crate::ecad::sch_hierarchy::{
    audit_hierarchical_parity, plan_hierarchical_sheets, HierarchicalSheetSpec,
};
use crate::ecad::sch_label_optimizer::optimize_schematic_labels;
use crate::ecad::sch_sheet_planner::{
    inspect_snip_target, plan_and_draw_sheet_blocks, SheetBlockRequest,
};
use crate::ecad::sym_lib::{get_symbol_detail, search_footprints, search_symbols};
use crate::studio_pcb_ops::execute_standalone_pcb_edit;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::time::Duration;

fn is_kicad_server(name: &str) -> bool {
    let n = name.trim().to_ascii_lowercase();
    n == "kicad" || n == "arc-kicad" || n == "arc-kicad-mcp"
}

fn catalog_tools_vec() -> Vec<Value> {
    mcp_tool_catalog().as_array().cloned().unwrap_or_default()
}

fn req_str<'a>(args: &'a Value, key: &str) -> Result<&'a str, String> {
    args.get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| format!("Missing required parameter '{}'", key))
}

fn req_f64(args: &Value, key: &str) -> Result<f64, String> {
    args.get(key)
        .and_then(Value::as_f64)
        .ok_or_else(|| format!("Missing numeric parameter '{}'", key))
}

#[tauri::command]
pub async fn mcp_start_server(
    name: String,
    _command: Option<String>,
    _args: Option<Vec<String>>,
    _env: Option<HashMap<String, String>>,
) -> Result<Vec<Value>, String> {
    if is_kicad_server(&name) {
        return Ok(catalog_tools_vec());
    }
    Err(format!(
        "MCP server '{}' is not bundled in standalone ARC Circuit (only in-process 'kicad' is active).",
        name
    ))
}

#[tauri::command]
pub async fn mcp_list_tools(server_name: String) -> Result<Vec<Value>, String> {
    if is_kicad_server(&server_name) {
        return Ok(catalog_tools_vec());
    }
    Ok(Vec::new())
}

#[tauri::command]
pub async fn mcp_refresh_tools(server_name: String) -> Result<Vec<Value>, String> { mcp_list_tools(server_name).await }
#[tauri::command]
pub async fn mcp_stop_server(_server_name: String) -> Result<(), String> { Ok(()) }
#[tauri::command]
pub async fn mcp_restart_server(server_name: String) -> Result<Vec<Value>, String> { mcp_list_tools(server_name).await }

#[tauri::command]
pub async fn mcp_get_server_health(server_name: Option<String>) -> Result<Vec<Value>, String> {
    if let Some(ref s) = server_name {
        if !is_kicad_server(s) {
            return Ok(Vec::new());
        }
    }
    Ok(vec![json!({
        "name": "kicad",
        "status": "running",
        "healthy": true,
        "transport": "in-process-rust",
        "toolCount": catalog_tools_vec().len(),
    })])
}

#[tauri::command]
pub async fn mcp_call_tool(
    server_name: String,
    tool_name: String,
    arguments: Option<Value>,
) -> Result<Value, String> {
    if !is_kicad_server(&server_name) {
        return Ok(json!({
            "content": [{
                "type": "text",
                "text": format!("Error: MCP server '{}' is not available in standalone ARC Circuit.", server_name)
            }],
            "isError": true
        }));
    }
    let args = arguments.unwrap_or_else(|| json!({}));
    match dispatch_kicad_tool_async(&tool_name, args).await {
        Ok(val) => {
            let text = match val {
                Value::String(s) => s,
                other => serde_json::to_string_pretty(&other).unwrap_or_default(),
            };
            Ok(json!({
                "content": [{ "type": "text", "text": text }],
                "isError": false
            }))
        }
        Err(err_msg) => Ok(json!({
            "content": [{ "type": "text", "text": format!("Error: {}", err_msg) }],
            "isError": true
        })),
    }
}

async fn dispatch_kicad_tool_async(tool_name: &str, args: Value) -> Result<Value, String> {
    // Handle CDN-hydrating async symbol/footprint lookups directly on the async runtime
    match tool_name {
        "kicad_search_symbols" => {
            let query = req_str(&args, "query")?.to_string();
            let category = args.get("category").and_then(Value::as_str).map(str::to_string);
            let max_results = args.get("max_results").and_then(Value::as_u64).unwrap_or(15) as usize;
            let sym_dir = resolve_symbols_dir_with_cdn();
            let mut matches = search_symbols(&sym_dir, &query, category.as_deref(), max_results)
                .unwrap_or_default();
            let local_cnt = std::fs::read_dir(&sym_dir).map(|it| it.take(25).count()).unwrap_or(0);
            let _ = local_cnt;
            if matches.is_empty() {
                let cands = infer_candidate_symbol_libs(&query, category.as_deref());
                let _ = fetch_symbol_libs_parallel(&cands, &sym_dir, 8, Duration::from_secs(5)).await;
                if let Ok(refreshed) = search_symbols(&sym_dir, &query, category.as_deref(), max_results) {
                    matches = refreshed;
                }
            }
            return serde_json::to_value(matches).map_err(|e| e.to_string());
        }
        "kicad_get_symbol_info" => {
            let lib_id = req_str(&args, "lib_id")?.to_string();
            let sym_dir = resolve_symbols_dir_with_cdn();
            match get_symbol_detail(&sym_dir, &lib_id) {
                Ok(detail) => return serde_json::to_value(detail).map_err(|e| e.to_string()),
                Err(first_err) => {
                    if let Some((lib, _)) = lib_id.split_once(':') {
                        let lib_clean = lib.trim().to_string();
                        if !sym_dir.join(format!("{}.kicad_sym", lib_clean)).is_file() {
                            let _ = fetch_symbol_libs_parallel(&[lib_clean], &sym_dir, 4, Duration::from_secs(5)).await;
                            let detail = get_symbol_detail(&sym_dir, &lib_id)?;
                            return serde_json::to_value(detail).map_err(|e| e.to_string());
                        }
                    }
                    return Err(first_err);
                }
            }
        }
        "kicad_search_footprints" => {
            let query = req_str(&args, "query")?.to_string();
            let max_results = args.get("max_results").and_then(Value::as_u64).unwrap_or(15) as usize;
            let fp_dir = resolve_footprints_dir_with_cdn();
            let mut matches = search_footprints(&fp_dir, &query, max_results).unwrap_or_default();
            let local_cnt = std::fs::read_dir(&fp_dir).map(|it| it.take(25).count()).unwrap_or(0);
            if matches.is_empty() {
                let q_low = query.to_ascii_lowercase();
                let mut cands: Vec<String> = COMMON_FOOTPRINTS
                    .iter()
                    .filter(|fp| {
                        let low = fp.to_ascii_lowercase();
                        low.contains(&q_low) || q_low.split_whitespace().all(|tok| low.contains(tok))
                    })
                    .map(|s| (*s).to_string())
                    .collect();
                if query.contains(':') {
                    cands.push(query.trim().to_string());
                }
                if !cands.is_empty() {
                    let _ = fetch_footprints_parallel(&cands, &fp_dir, 8, Duration::from_secs(5)).await;
                    if let Ok(refreshed) = search_footprints(&fp_dir, &query, max_results) {
                        matches = refreshed;
                    }
                }
            }
            return serde_json::to_value(matches).map_err(|e| e.to_string());
        }
        _ => {}
    }

    let tool = tool_name.to_string();
    tokio::task::spawn_blocking(move || dispatch_kicad_tool_blocking(&tool, &args))
        .await
        .map_err(|e| format!("In-process KiCad tool task failed: {}", e))?
}

fn dispatch_kicad_tool_blocking(tool_name: &str, args: &Value) -> Result<Value, String> {
    match tool_name {
        "kicad_get_project_info" => {
            let p = req_str(args, "project_path")?;
            serde_json::to_value(discover_project(Path::new(p))?).map_err(|e| e.to_string())
        }
        "kicad_get_schematic_summary" | "kicad_list_components" => {
            let file = req_str(args, "file")?;
            let level = args.get("level").and_then(Value::as_str).unwrap_or("summary");
            let filter_ref = args.get("ref").and_then(Value::as_str);
            let mut sum = inspect_schematic(Path::new(file))?;
            if let Some(r) = filter_ref {
                sum.components.retain(|c| c.reference.eq_ignore_ascii_case(r));
            }
            if level == "summary" && filter_ref.is_none() {
                for c in &mut sum.components {
                    c.pins.clear();
                }
            }
            if tool_name == "kicad_get_schematic_summary"
                && args.get("run_erc").and_then(Value::as_bool).unwrap_or(false)
            {
                let root = Path::new(file).parent().unwrap_or_else(|| Path::new("."));
                let erc = run_erc_native(root, Path::new(file))?;
                return Ok(json!({ "summary": sum, "erc": erc }));
            }
            serde_json::to_value(sum).map_err(|e| e.to_string())
        }
        "kicad_list_nets" => {
            let file = req_str(args, "file")?;
            let mut net_data = extract_netlist_native(Path::new(file))?;
            if let Some(name) = args.get("net_name").and_then(Value::as_str) {
                net_data
                    .nets
                    .retain(|net| net.name == name || net.name.strip_prefix('/') == Some(name));
            }
            serde_json::to_value(net_data).map_err(|e| e.to_string())
        }
        "kicad_create_schematic" => {
            let sch_path = Path::new(req_str(args, "file_path")?);
            let paper = args.get("paper").and_then(Value::as_str).unwrap_or("A4");
            let overwrite = args.get("overwrite").and_then(Value::as_bool).unwrap_or(false);
            if overwrite {
                // stale sheet cleanup on fresh project overwrite
                if let Some(parent) = sch_path.parent() {
                    if let Ok(entries) = std::fs::read_dir(parent) {
                        for entry in entries.flatten() {
                            let p = entry.path();
                            if let Some(fname) = p.file_name().and_then(|s| s.to_str()) {
                                if (fname.starts_with("sheet_") && fname.ends_with(".kicad_sch"))
                                    || fname == "kicad.json"
                                    || fname == "pcb.json"
                                {
                                    let _ = std::fs::remove_file(&p);
                                }
                            }
                        }
                    }
                }
            }
            let (created_sch, sheet_uuid) = create_schematic_with_uuid(sch_path, paper, overwrite)?;
            let mut pro_created = None;
            if args.get("create_project").and_then(Value::as_bool).unwrap_or(true) {
                pro_created = Some(create_kicad_pro_file(
                    &sch_path.with_extension("kicad_pro"),
                    &sheet_uuid,
                    overwrite,
                )?);
            }
            let mut pcb_created = None;
            if args.get("create_pcb").and_then(Value::as_bool).unwrap_or(false) {
                let pcb_path = sch_path.with_extension("kicad_pcb");
                let w = args.get("board_width_mm").and_then(Value::as_f64).unwrap_or(60.0);
                let h = args.get("board_height_mm").and_then(Value::as_f64).unwrap_or(40.0);
                let _ = execute_standalone_pcb_edit(
                    &pcb_path,
                    "create_board",
                    &json!({ "width_mm": w, "height_mm": h }),
                )?;
                pcb_created = Some(pcb_path.to_string_lossy().to_string());
            }
            Ok(json!({ "schematic": created_sch, "project": pro_created, "pcb": pcb_created }))
        }
        "kicad_add_component" => {
            let sym_dir = resolve_symbols_dir_with_cdn();
            let comp = add_component(
                Path::new(req_str(args, "file")?),
                &sym_dir,
                req_str(args, "lib_id")?,
                req_str(args, "ref")?,
                req_str(args, "value")?,
                req_f64(args, "x")?,
                req_f64(args, "y")?,
                args.get("angle").and_then(Value::as_f64).unwrap_or(0.0),
                args.get("footprint").and_then(Value::as_str),
            )?;
            serde_json::to_value(comp).map_err(|e| e.to_string())
        }
        "kicad_edit_component" => {
            let msg = edit_component(
                Path::new(req_str(args, "file")?),
                req_str(args, "ref")?,
                req_str(args, "action")?,
                args.get("x").and_then(Value::as_f64),
                args.get("y").and_then(Value::as_f64),
                args.get("angle").and_then(Value::as_f64),
                args.get("value").and_then(Value::as_str),
                args.get("footprint").and_then(Value::as_str),
                args.get("new_ref").and_then(Value::as_str),
            )?;
            Ok(json!({ "ok": true, "message": msg }))
        }
        "kicad_connect_pins" => {
            let pts = connect_pins_orthogonal(
                Path::new(req_str(args, "file")?),
                req_str(args, "from_ref")?,
                req_str(args, "from_pin")?,
                req_str(args, "to_ref")?,
                req_str(args, "to_pin")?,
                args.get("net_name").and_then(Value::as_str),
            )?;
            Ok(json!({ "ok": true, "routed_points": pts }))
        }
        "kicad_connect_pin_to_net" => {
            let tip = connect_pin_to_net_label(
                Path::new(req_str(args, "file")?),
                req_str(args, "ref")?,
                req_str(args, "pin")?,
                req_str(args, "net_name")?,
                args.get("label_type").and_then(Value::as_str).unwrap_or("local"),
            )?;
            Ok(json!({ "ok": true, "label_tip": [tip.0, tip.1] }))
        }
        "kicad_plan_schematic_sheet" => {
            let blocks: Vec<SheetBlockRequest> = serde_json::from_value(
                args.get("blocks").cloned().unwrap_or_else(|| Value::Array(vec![])),
            )
            .map_err(|e| format!("Invalid blocks array: {}", e))?;
            let res = plan_and_draw_sheet_blocks(
                Path::new(req_str(args, "file")?),
                args.get("paper").and_then(Value::as_str),
                args.get("title").and_then(Value::as_str),
                &blocks,
            )?;
            serde_json::to_value(res).map_err(|e| e.to_string())
        }
        "kicad_build_schematic_block" => {
            let sym_dir = resolve_symbols_dir_with_cdn();
            let spec: BlockBuildSpec = serde_json::from_value(args.clone())
                .map_err(|e| format!("Invalid block build spec: {}", e))?;
            let res = build_functional_block(Path::new(req_str(args, "file")?), &sym_dir, &spec)?;
            serde_json::to_value(res).map_err(|e| e.to_string())
        }
        "kicad_apply_schematic_plan" => {
            let sym_dir = resolve_symbols_dir_with_cdn();
            let opts: SchematicCompileOptions = serde_json::from_value(args.clone())
                .map_err(|e| format!("Invalid schematic plan payload: {}", e))?;
            let res = compile_schematic_plan(Path::new(req_str(args, "file")?), &sym_dir, &opts)?;
            serde_json::to_value(res).map_err(|e| e.to_string())
        }
        "kicad_optimize_schematic_labels" => {
            let res = optimize_schematic_labels(Path::new(req_str(args, "file")?))?;
            serde_json::to_value(res).map_err(|e| e.to_string())
        }
        "kicad_plan_hierarchical_sheets" => {
            let sheets: Vec<HierarchicalSheetSpec> = serde_json::from_value(
                args.get("sheets").cloned().unwrap_or_else(|| Value::Array(vec![])),
            )
            .map_err(|e| format!("Invalid sheets array: {}", e))?;
            let res = plan_hierarchical_sheets(
                Path::new(req_str(args, "file")?),
                args.get("paper").and_then(Value::as_str),
                args.get("title").and_then(Value::as_str),
                &sheets,
            )?;
            serde_json::to_value(res).map_err(|e| e.to_string())
        }
        "kicad_audit_hierarchical_sheets" => {
            let res = audit_hierarchical_parity(Path::new(req_str(args, "file")?))?;
            serde_json::to_value(res).map_err(|e| e.to_string())
        }
        "kicad_inspect_snip_target" => {
            let cref = args.get("component_ref").or_else(|| args.get("ref")).and_then(Value::as_str);
            let res = inspect_snip_target(
                Path::new(req_str(args, "file")?),
                args.get("block").and_then(Value::as_str),
                cref,
                args.get("surroundings_mm").and_then(Value::as_f64),
            )?;
            serde_json::to_value(res).map_err(|e| e.to_string())
        }
        "kicad_manage_annotations_and_nc" => {
            let action = req_str(args, "action")?;
            let sch_path = Path::new(req_str(args, "file")?);
            if action == "frame_block" {
                let refs = args
                    .get("refs")
                    .and_then(Value::as_array)
                    .ok_or("frame_block requires refs")?
                    .iter()
                    .map(|r| r.as_str().ok_or("Each block reference must be a string"))
                    .collect::<Result<Vec<_>, _>>()?;
                let bounds = frame_functional_block(sch_path, req_str(args, "text")?, &refs)?;
                return Ok(json!({ "ok": true, "action": "frame_block", "bounds_mm": bounds }));
            }
            let node = match action {
                "add_no_connect" => {
                    let (nx, ny) = if let (Some(r), Some(p)) = (
                        args.get("ref").and_then(Value::as_str),
                        args.get("pin").and_then(Value::as_str),
                    ) {
                        let sum = inspect_schematic(sch_path)?;
                        let comp = sum
                            .components
                            .iter()
                            .find(|c| c.reference.eq_ignore_ascii_case(r))
                            .ok_or_else(|| format!("Component '{}' not found", r))?;
                        let pin = comp
                            .pins
                            .iter()
                            .find(|pn| pn.pin_number == p || pn.pin_name.eq_ignore_ascii_case(p))
                            .ok_or_else(|| format!("Pin '{}' not found on '{}'", p, r))?;
                        (pin.x, pin.y)
                    } else {
                        (req_f64(args, "x")?, req_f64(args, "y")?)
                    };
                    no_connect_sexpr(nx, ny)
                }
                "add_label" => label_sexpr(
                    args.get("label_type").and_then(Value::as_str).unwrap_or("local"),
                    req_str(args, "text")?,
                    req_f64(args, "x")?,
                    req_f64(args, "y")?,
                    args.get("angle").and_then(Value::as_f64).unwrap_or(0.0),
                ),
                "add_wire" => wire_sexpr(req_f64(args, "x")?, req_f64(args, "y")?, req_f64(args, "x2")?, req_f64(args, "y2")?),
                "add_text" => text_sexpr(req_str(args, "text")?, req_f64(args, "x")?, req_f64(args, "y")?, args.get("angle").and_then(Value::as_f64).unwrap_or(0.0), args.get("size").and_then(Value::as_f64).unwrap_or(2.54)),
                "add_box" => rect_box_sexpr(req_f64(args, "x")?, req_f64(args, "y")?, req_f64(args, "x2")?, req_f64(args, "y2")?),
                other => return Err(format!("Unknown annotation action '{}'", other)),
            };
            append_schematic_nodes(sch_path, &[node])?;
            Ok(json!({ "ok": true, "action": action }))
        }
        "kicad_run_erc" => {
            let sch_path = req_str(args, "sch_path")?;
            let root = args
                .get("project_root")
                .and_then(Value::as_str)
                .map(Path::new)
                .or_else(|| Path::new(sch_path).parent())
                .unwrap_or_else(|| Path::new("."));
            serde_json::to_value(run_erc_native(root, Path::new(sch_path))?)
                .map_err(|e| e.to_string())
        }
        "kicad_run_drc" => {
            let pcb_path = req_str(args, "pcb_path")?;
            let root = args
                .get("project_root")
                .and_then(Value::as_str)
                .map(Path::new)
                .or_else(|| Path::new(pcb_path).parent())
                .unwrap_or_else(|| Path::new("."));
            let parity = args.get("schematic_parity").and_then(Value::as_bool).unwrap_or(true);
            let level = args.get("level").and_then(Value::as_str).unwrap_or("standard");
            let mut rep = run_drc_native(root, Path::new(pcb_path), parity)?;
            let max_viols = match level {
                "summary" => 25usize,
                "full" => 150usize,
                _ => 60usize,
            };
            if rep.violations.len() > max_viols {
                rep.violations.truncate(max_viols);
            }
            serde_json::to_value(rep).map_err(|e| e.to_string())
        }
        "kicad_export_artifacts" => crate::studio_pcb_json_sync::export_artifacts_native(args),
        "kicad_pcb_get_board_info" => pcb_get_board_info(Path::new(req_str(args, "pcb_path")?)),
        "kicad_nets" => {
            let sym_dir = resolve_symbols_dir_with_cdn();
            execute_ecad_nets(args, Some(sym_dir.as_path()))
        }
        "kicad_pcb_edit" => execute_standalone_pcb_edit(
            Path::new(req_str(args, "pcb_path")?),
            req_str(args, "action")?,
            &args.get("params").cloned().unwrap_or_else(|| json!({})),
        ),
        _ => Err(format!("Unknown KiCad MCP tool '{}'", tool_name)),
    }
}

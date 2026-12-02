//! `arc-kicad-mcp` — Standalone Native Rust Model Context Protocol (MCP) Stdio Server for KiCad 9.0+
//!
//! Implements the official MCP `2024-11-05` JSON-RPC 2.0 specification over `stdin`/`stdout`.
//! Can be inspected standalone via: `npx @modelcontextprotocol/inspector cargo run --bin arc-kicad-mcp`

use arc_pcb_studio::ecad::{
    cache::project_cache_dir,
    install::detect_kicad_installations,
    mcp_catalog::mcp_tool_catalog,
    mcp_pcb::{pcb_edit, pcb_get_board_info},
    project::{discover_project, extract_netlist},
    render_export::export_artifacts,
    sch_ast::{
        add_component, append_schematic_nodes, connect_pin_to_net_label, connect_pins_orthogonal,
        create_kicad_pro_file, create_schematic_with_uuid, edit_component, frame_functional_block, inspect_schematic,
        label_sexpr, no_connect_sexpr, rect_box_sexpr, text_sexpr, wire_sexpr,
    },
    sym_lib::{get_symbol_detail, search_footprints, search_symbols},
    validation::{run_drc, run_erc},
};
use serde_json::{json, Value};
use std::io::{self, BufRead, Write};
use std::path::{Path, PathBuf};
use tokio::runtime::Runtime;

const PROTOCOL_VERSION: &str = "2024-11-05";

fn main() {
    let rt = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .expect("Failed initializing Tokio runtime for arc-kicad-mcp");

    let stdin = io::stdin();
    let mut stdout = io::stdout();

    for line_res in stdin.lock().lines() {
        let line = match line_res {
            Ok(l) => l,
            Err(_) => break,
        };
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }

        let req: Value = match serde_json::from_str(trimmed) {
            Ok(v) => v,
            Err(e) => {
                let err_resp = json!({
                    "jsonrpc": "2.0",
                    "id": Value::Null,
                    "error": { "code": -32700, "message": format!("Parse error: {}", e) }
                });
                let _ = writeln!(stdout, "{}", err_resp);
                let _ = stdout.flush();
                continue;
            }
        };

        let method = req.get("method").and_then(|m| m.as_str()).unwrap_or("");
        let req_id = req.get("id").cloned();
        if req_id.is_none() || method.starts_with("notifications/") {
            continue;
        }

        let id = req_id.unwrap_or(Value::Null);
        let params = req.get("params").cloned().unwrap_or_else(|| json!({}));

        let response = match method {
            "initialize" => json!({
                "jsonrpc": "2.0",
                "id": id,
                "result": {
                    "protocolVersion": PROTOCOL_VERSION,
                    "capabilities": { "tools": { "listChanged": false } },
                    "serverInfo": { "name": "arc-kicad-mcp", "version": env!("CARGO_PKG_VERSION") }
                }
            }),
            "ping" => json!({ "jsonrpc": "2.0", "id": id, "result": {} }),
            "tools/list" => json!({
                "jsonrpc": "2.0",
                "id": id,
                "result": { "tools": mcp_tool_catalog() }
            }),
            "tools/call" => {
                let tool_name = params.get("name").and_then(|n| n.as_str()).unwrap_or("");
                let args = params.get("arguments").cloned().unwrap_or_else(|| json!({}));
                match dispatch_kicad_tool(&rt, tool_name, &args) {
                    Ok(val) => {
                        let text = match val {
                            Value::String(s) => s,
                            other => serde_json::to_string_pretty(&other).unwrap_or_default(),
                        };
                        json!({
                            "jsonrpc": "2.0",
                            "id": id,
                            "result": { "content": [{ "type": "text", "text": text }], "isError": false }
                        })
                    }
                    Err(err_msg) => json!({
                        "jsonrpc": "2.0",
                        "id": id,
                        "result": { "content": [{ "type": "text", "text": format!("Error: {}", err_msg) }], "isError": true }
                    }),
                }
            }
            _ => json!({
                "jsonrpc": "2.0",
                "id": id,
                "error": { "code": -32601, "message": format!("Method not found: {}", method) }
            }),
        };

        let _ = writeln!(stdout, "{}", response);
        let _ = stdout.flush();
    }
}

fn req_str<'a>(args: &'a Value, key: &str) -> Result<&'a str, String> {
    args.get(key)
        .and_then(|v| v.as_str())
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .ok_or_else(|| format!("Missing required parameter '{}'", key))
}

fn req_f64(args: &Value, key: &str) -> Result<f64, String> {
    args.get(key)
        .and_then(|v| v.as_f64())
        .ok_or_else(|| format!("Missing numeric parameter '{}'", key))
}

fn resolve_kicad_cli() -> String {
    if let Ok(cli) = std::env::var("KICAD_CLI_PATH") {
        if !cli.trim().is_empty() {
            return cli;
        }
    }
    detect_kicad_installations()
        .into_iter()
        .next()
        .map(|k| k.kicad_cli_path)
        .unwrap_or_else(|| "kicad-cli".to_string())
}

fn resolve_symbols_dir() -> Result<PathBuf, String> {
    Ok(arc_pcb_studio::ecad::cdn_libs::resolve_symbols_dir_with_cdn())
}

fn resolve_footprints_dir() -> Result<PathBuf, String> {
    Ok(arc_pcb_studio::ecad::cdn_libs::resolve_footprints_dir_with_cdn())
}

fn dispatch_kicad_tool(rt: &Runtime, tool_name: &str, args: &Value) -> Result<Value, String> {
    match tool_name {
        "kicad_get_project_info" => {
            let p = req_str(args, "project_path")?;
            serde_json::to_value(discover_project(Path::new(p))?).map_err(|e| e.to_string())
        }
        "kicad_search_symbols" => {
            let sym_dir = resolve_symbols_dir()?;
            let query = req_str(args, "query")?;
            let category = args.get("category").and_then(|v| v.as_str());
            let max_results = args.get("max_results").and_then(|v| v.as_u64()).unwrap_or(15) as usize;
            let mut matches = search_symbols(&sym_dir, query, category, max_results).unwrap_or_default();
            let local_lib_count = std::fs::read_dir(&sym_dir).map(|it| it.take(25).count()).unwrap_or(0);
            if matches.is_empty() && local_lib_count < 20 {
                let candidates = arc_pcb_studio::ecad::cdn_libs::infer_candidate_symbol_libs(query, category);
                let _ = rt.block_on(arc_pcb_studio::ecad::cdn_libs::fetch_symbol_libs_parallel(
                    &candidates,
                    &sym_dir,
                    8,
                    std::time::Duration::from_secs(4),
                ));
                if let Ok(refreshed) = search_symbols(&sym_dir, query, category, max_results) {
                    matches = refreshed;
                }
            }
            serde_json::to_value(matches).map_err(|e| e.to_string())
        }
        "kicad_get_symbol_info" => {
            let sym_dir = resolve_symbols_dir()?;
            let lib_id = req_str(args, "lib_id")?;
            let detail = match get_symbol_detail(&sym_dir, lib_id) {
                Ok(d) => d,
                Err(first_err) => {
                    if let Some((lib, _)) = lib_id.split_once(':') {
                        let lib_clean = lib.trim();
                        let local_file = sym_dir.join(format!("{}.kicad_sym", lib_clean));
                        if !local_file.is_file() {
                            let _ = rt.block_on(arc_pcb_studio::ecad::cdn_libs::fetch_symbol_libs_parallel(
                                &[lib_clean.to_string()],
                                &sym_dir,
                                4,
                                std::time::Duration::from_secs(4),
                            ));
                            return serde_json::to_value(get_symbol_detail(&sym_dir, lib_id)?).map_err(|e| e.to_string());
                        }
                    }
                    return Err(first_err);
                }
            };
            serde_json::to_value(detail).map_err(|e| e.to_string())
        }
        "kicad_search_footprints" => {
            let fp_dir = resolve_footprints_dir()?;
            let query = req_str(args, "query")?;
            let max_results = args.get("max_results").and_then(|v| v.as_u64()).unwrap_or(15) as usize;
            let mut matches = search_footprints(&fp_dir, query, max_results).unwrap_or_default();
            let local_fp_count = std::fs::read_dir(&fp_dir).map(|it| it.take(25).count()).unwrap_or(0);
            if matches.is_empty() && local_fp_count < 20 {
                let q_lower = query.to_ascii_lowercase();
                let mut candidates: Vec<String> = arc_pcb_studio::ecad::cdn_libs::COMMON_FOOTPRINTS
                    .iter()
                    .filter(|fp| {
                        fp.to_ascii_lowercase().contains(&q_lower)
                            || q_lower.split_whitespace().all(|tok| fp.to_ascii_lowercase().contains(tok))
                    })
                    .map(|s| s.to_string())
                    .collect();
                if query.contains(':') {
                    candidates.push(query.trim().to_string());
                }
                if !candidates.is_empty() {
                    let _ = rt.block_on(arc_pcb_studio::ecad::cdn_libs::fetch_footprints_parallel(
                        &candidates,
                        &fp_dir,
                        8,
                        std::time::Duration::from_secs(4),
                    ));
                    if let Ok(refreshed) = search_footprints(&fp_dir, query, max_results) {
                        matches = refreshed;
                    }
                }
            }
            serde_json::to_value(matches).map_err(|e| e.to_string())
        }
        "kicad_get_schematic_summary" | "kicad_list_components" => {
            let file = req_str(args, "file")?;
            let level = args.get("level").and_then(|v| v.as_str()).unwrap_or("summary");
            let filter_ref = args.get("ref").and_then(|v| v.as_str());
            let mut sum = inspect_schematic(Path::new(file))?;
            if let Some(r) = filter_ref {
                sum.components.retain(|c| c.reference.eq_ignore_ascii_case(r));
            }
            if level == "summary" && filter_ref.is_none() {
                for c in &mut sum.components {
                    c.pins.clear();
                }
            }
            if tool_name == "kicad_get_schematic_summary" && args.get("run_erc").and_then(|v| v.as_bool()).unwrap_or(false) {
                let cli = resolve_kicad_cli();
                let root = Path::new(file).parent().unwrap_or_else(|| Path::new("."));
                let erc = rt.block_on(run_erc(&cli, root, Path::new(file)))?;
                return Ok(json!({ "summary": sum, "erc": erc }));
            }
            serde_json::to_value(sum).map_err(|e| e.to_string())
        }
        "kicad_list_nets" => {
            let cli = resolve_kicad_cli();
            let file = req_str(args, "file")?;
            let root = Path::new(file).parent().unwrap_or_else(|| Path::new("."));
            let xml_path = project_cache_dir(root)?.join("netlist_latest.xml");
            let mut net_data = rt.block_on(extract_netlist(&cli, Path::new(file), &xml_path))?;
            if let Some(name) = args.get("net_name").and_then(Value::as_str) {
                net_data.nets.retain(|net| net.name == name || net.name.strip_prefix('/') == Some(name));
            }
            serde_json::to_value(net_data).map_err(|e| e.to_string())
        }
        "kicad_create_schematic" => {
            let sch_path = Path::new(req_str(args, "file_path")?);
            let paper = args.get("paper").and_then(|v| v.as_str()).unwrap_or("A4");
            let overwrite = args.get("overwrite").and_then(|v| v.as_bool()).unwrap_or(false);
            let (created_sch, sheet_uuid) = create_schematic_with_uuid(sch_path, paper, overwrite)?;
            let mut pro_created = None;
            if args.get("create_project").and_then(|v| v.as_bool()).unwrap_or(true) {
                pro_created = Some(create_kicad_pro_file(&sch_path.with_extension("kicad_pro"), &sheet_uuid, overwrite)?);
            }
            let mut pcb_created = None;
            if args.get("create_pcb").and_then(|v| v.as_bool()).unwrap_or(false) {
                let pcb_path = sch_path.with_extension("kicad_pcb");
                let w = args.get("board_width_mm").and_then(|v| v.as_f64()).unwrap_or(60.0);
                let h = args.get("board_height_mm").and_then(|v| v.as_f64()).unwrap_or(40.0);
                let _ = pcb_edit(&pcb_path, "create_board", &json!({ "width_mm": w, "height_mm": h }))?;
                pcb_created = Some(pcb_path.to_string_lossy().to_string());
            }
            Ok(json!({ "schematic": created_sch, "project": pro_created, "pcb": pcb_created }))
        }
        "kicad_add_component" => {
            let sym_dir = resolve_symbols_dir()?;
            let comp = add_component(
                Path::new(req_str(args, "file")?),
                &sym_dir,
                req_str(args, "lib_id")?,
                req_str(args, "ref")?,
                req_str(args, "value")?,
                req_f64(args, "x")?,
                req_f64(args, "y")?,
                args.get("angle").and_then(|v| v.as_f64()).unwrap_or(0.0),
                args.get("footprint").and_then(|v| v.as_str()),
            )?;
            serde_json::to_value(comp).map_err(|e| e.to_string())
        }
        "kicad_edit_component" => {
            let msg = edit_component(
                Path::new(req_str(args, "file")?),
                req_str(args, "ref")?,
                req_str(args, "action")?,
                args.get("x").and_then(|v| v.as_f64()),
                args.get("y").and_then(|v| v.as_f64()),
                args.get("angle").and_then(|v| v.as_f64()),
                args.get("value").and_then(|v| v.as_str()),
                args.get("footprint").and_then(|v| v.as_str()),
                args.get("new_ref").and_then(|v| v.as_str()),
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
                args.get("net_name").and_then(|v| v.as_str()),
            )?;
            Ok(json!({ "ok": true, "routed_points": pts }))
        }
        "kicad_connect_pin_to_net" => {
            let tip = connect_pin_to_net_label(
                Path::new(req_str(args, "file")?),
                req_str(args, "ref")?,
                req_str(args, "pin")?,
                req_str(args, "net_name")?,
                args.get("label_type").and_then(|v| v.as_str()).unwrap_or("local"),
            )?;
            Ok(json!({ "ok": true, "label_tip": [tip.0, tip.1] }))
        }
        "kicad_plan_schematic_sheet" => {
            let file = req_str(args, "file")?;
            let paper = args.get("paper").and_then(|v| v.as_str());
            let title = args.get("title").and_then(|v| v.as_str());
            let blocks: Vec<arc_pcb_studio::ecad::sch_sheet_planner::SheetBlockRequest> =
                serde_json::from_value(args.get("blocks").cloned().unwrap_or(Value::Array(vec![])))
                    .map_err(|e| format!("Invalid blocks array: {}", e))?;
            let res = arc_pcb_studio::ecad::sch_sheet_planner::plan_and_draw_sheet_blocks(
                Path::new(file), paper, title, &blocks,
            )?;
            serde_json::to_value(res).map_err(|e| e.to_string())
        }
        "kicad_build_schematic_block" => {
            let file = req_str(args, "file")?;
            let sym_dir = resolve_symbols_dir()?;
            let spec: arc_pcb_studio::ecad::sch_block_engine::BlockBuildSpec =
                serde_json::from_value(args.clone())
                    .map_err(|e| format!("Invalid block build spec: {}", e))?;
            let res = arc_pcb_studio::ecad::sch_block_engine::build_functional_block(
                Path::new(file), &sym_dir, &spec,
            )?;
            serde_json::to_value(res).map_err(|e| e.to_string())
        }
        "kicad_apply_schematic_plan" => {
            let file = req_str(args, "file")?;
            let sym_dir = resolve_symbols_dir()?;
            let opts: arc_pcb_studio::ecad::sch_block_engine::SchematicCompileOptions =
                serde_json::from_value(args.clone())
                    .map_err(|e| format!("Invalid schematic plan payload: {}", e))?;
            let res = arc_pcb_studio::ecad::sch_block_engine::compile_schematic_plan(
                Path::new(file), &sym_dir, &opts,
            )?;
            serde_json::to_value(res).map_err(|e| e.to_string())
        }
        "kicad_optimize_schematic_labels" => {
            let file = req_str(args, "file")?;
            let res = arc_pcb_studio::ecad::sch_label_optimizer::optimize_schematic_labels(Path::new(file))?;
            serde_json::to_value(res).map_err(|e| e.to_string())
        }
        "kicad_plan_hierarchical_sheets" => {
            let file = req_str(args, "file")?;
            let paper = args.get("paper").and_then(|v| v.as_str());
            let title = args.get("title").and_then(|v| v.as_str());
            let sheets: Vec<arc_pcb_studio::ecad::sch_hierarchy::HierarchicalSheetSpec> =
                serde_json::from_value(args.get("sheets").cloned().unwrap_or(Value::Array(vec![])))
                    .map_err(|e| format!("Invalid sheets array: {}", e))?;
            let res = arc_pcb_studio::ecad::sch_hierarchy::plan_hierarchical_sheets(
                Path::new(file), paper, title, &sheets,
            )?;
            serde_json::to_value(res).map_err(|e| e.to_string())
        }
        "kicad_audit_hierarchical_sheets" => {
            let file = req_str(args, "file")?;
            let res = arc_pcb_studio::ecad::sch_hierarchy::audit_hierarchical_parity(Path::new(file))?;
            serde_json::to_value(res).map_err(|e| e.to_string())
        }
        "kicad_inspect_snip_target" => {
            let file = req_str(args, "file")?;
            let block = args.get("block").and_then(|v| v.as_str());
            let cref = args.get("component_ref").or_else(|| args.get("ref")).and_then(|v| v.as_str());
            let surr = args.get("surroundings_mm").and_then(|v| v.as_f64());
            let res = arc_pcb_studio::ecad::sch_sheet_planner::inspect_snip_target(
                Path::new(file), block, cref, surr,
            )?;
            serde_json::to_value(res).map_err(|e| e.to_string())
        }
        "kicad_manage_annotations_and_nc" => {
            if req_str(args, "action")? == "frame_block" {
                let refs = args.get("refs").and_then(Value::as_array).ok_or("frame_block requires refs")?
                    .iter().map(|reference| reference.as_str().ok_or("Each block reference must be a string"))
                    .collect::<Result<Vec<_>, _>>()?;
                let bounds = frame_functional_block(Path::new(req_str(args, "file")?), req_str(args, "text")?, &refs)?;
                return Ok(json!({ "ok": true, "action": "frame_block", "bounds_mm": bounds }));
            }
            let sch_path = Path::new(req_str(args, "file")?);
            let action = req_str(args, "action")?;
            let node = match action {
                "add_no_connect" => {
                    let (nx, ny) = if let (Some(r), Some(p)) = (
                        args.get("ref").and_then(|v| v.as_str()),
                        args.get("pin").and_then(|v| v.as_str()),
                    ) {
                        let sum = inspect_schematic(sch_path)?;
                        let comp = sum.components.iter().find(|c| c.reference.eq_ignore_ascii_case(r))
                            .ok_or_else(|| format!("Component '{}' not found", r))?;
                        let pin = comp.pins.iter().find(|pn| pn.pin_number == p || pn.pin_name.eq_ignore_ascii_case(p))
                            .ok_or_else(|| format!("Pin '{}' not found on '{}'", p, r))?;
                        (pin.x, pin.y)
                    } else {
                        (req_f64(args, "x")?, req_f64(args, "y")?)
                    };
                    no_connect_sexpr(nx, ny)
                }
                "add_label" => label_sexpr(
                    args.get("label_type").and_then(|v| v.as_str()).unwrap_or("local"),
                    req_str(args, "text")?,
                    req_f64(args, "x")?,
                    req_f64(args, "y")?,
                    args.get("angle").and_then(|v| v.as_f64()).unwrap_or(0.0),
                ),
                "add_wire" => wire_sexpr(req_f64(args, "x")?, req_f64(args, "y")?, req_f64(args, "x2")?, req_f64(args, "y2")?),
                "add_text" => text_sexpr(
                    req_str(args, "text")?,
                    req_f64(args, "x")?,
                    req_f64(args, "y")?,
                    args.get("angle").and_then(|v| v.as_f64()).unwrap_or(0.0),
                    args.get("size").and_then(|v| v.as_f64()).unwrap_or(2.54),
                ),
                "add_box" => rect_box_sexpr(req_f64(args, "x")?, req_f64(args, "y")?, req_f64(args, "x2")?, req_f64(args, "y2")?),
                other => return Err(format!("Unknown annotation action '{}'", other)),
            };
            append_schematic_nodes(sch_path, &[node])?;
            Ok(json!({ "ok": true, "action": action }))
        }
        "kicad_run_erc" => {
            let cli = resolve_kicad_cli();
            let sch_path = req_str(args, "sch_path")?;
            let root = args.get("project_root").and_then(|v| v.as_str()).map(Path::new)
                .or_else(|| Path::new(sch_path).parent()).unwrap_or_else(|| Path::new("."));
            serde_json::to_value(rt.block_on(run_erc(&cli, root, Path::new(sch_path)))?).map_err(|e| e.to_string())
        }
        "kicad_run_drc" => {
            let cli = resolve_kicad_cli();
            let pcb_path = req_str(args, "pcb_path")?;
            let root = args.get("project_root").and_then(|v| v.as_str()).map(Path::new)
                .or_else(|| Path::new(pcb_path).parent()).unwrap_or_else(|| Path::new("."));
            let parity = args.get("schematic_parity").and_then(|v| v.as_bool()).unwrap_or(true);
            let level = args.get("level").and_then(|v| v.as_str()).unwrap_or("standard");
            let mut rep = rt.block_on(run_drc(&cli, root, Path::new(pcb_path), parity))?;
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
        "kicad_export_artifacts" => rt.block_on(export_artifacts(&resolve_kicad_cli(), args)),
        "kicad_pcb_get_board_info" => pcb_get_board_info(Path::new(req_str(args, "pcb_path")?)),
        "kicad_nets" => {
            let sym_dir = resolve_symbols_dir().ok();
            arc_pcb_studio::ecad::net_ops::execute_ecad_nets(args, sym_dir.as_deref())
        }
        "kicad_pcb_edit" => pcb_edit(
            Path::new(req_str(args, "pcb_path")?),
            req_str(args, "action")?,
            &args.get("params").cloned().unwrap_or_else(|| json!({})),
        ),
        _ => Err(format!("Unknown KiCad MCP tool '{}'", tool_name)),
    }
}

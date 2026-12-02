#![allow(clippy::all)]
#![allow(warnings)]
#![recursion_limit = "256"]

pub mod cli_paths;
#[path = "../../../arc-ide/src-tauri/src/ecad/mod.rs"]
pub mod ecad;
#[path = "../../../arc-ide/src-tauri/src/pcb/mod.rs"]
pub mod pcb;

use std::path::Path;

#[tauri::command]
fn read_file_binary_raw(path: String) -> Result<tauri::ipc::Response, String> {
    let bytes = std::fs::read(&path).map_err(|e| format!("Failed to read {}: {}", path, e))?;
    Ok(tauri::ipc::Response::new(bytes))
}

#[tauri::command]
fn read_file_binary(path: String) -> Result<Vec<u8>, String> {
    std::fs::read(&path).map_err(|e| format!("Failed to read {}: {}", path, e))
}

#[tauri::command]
fn write_file_binary_raw(request: tauri::ipc::Request<'_>) -> Result<(), String> {
    let path = request
        .headers()
        .get("x-file-path")
        .and_then(|v| v.to_str().ok())
        .ok_or_else(|| "Missing x-file-path header".to_string())?;
    let body = match request.body() {
        tauri::ipc::InvokeBody::Raw(bytes) => bytes.as_slice(),
        tauri::ipc::InvokeBody::Json(_) => return Err("Expected raw binary body".to_string()),
    };
    if let Some(parent) = Path::new(path).parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    std::fs::write(path, body).map_err(|e| format!("Failed to write {}: {}", path, e))
}

#[tauri::command]
fn write_file_binary(path: String, contents: Vec<u8>) -> Result<(), String> {
    if let Some(parent) = Path::new(&path).parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    std::fs::write(&path, contents).map_err(|e| format!("Failed to write {}: {}", path, e))
}

#[tauri::command]
fn read_file(path: String) -> Result<String, String> {
    std::fs::read_to_string(&path).map_err(|e| format!("Failed to read {}: {}", path, e))
}

#[tauri::command]
fn write_file(path: String, content: String) -> Result<(), String> {
    if let Some(parent) = Path::new(&path).parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    std::fs::write(&path, content).map_err(|e| format!("Failed to write {}: {}", path, e))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_process::init())
        .invoke_handler(tauri::generate_handler![
            read_file_binary_raw,
            read_file_binary,
            write_file_binary_raw,
            write_file_binary,
            read_file,
            write_file,
            ecad::commands::ecad_check_dependencies,
            ecad::commands::ecad_detect_kicad,
            ecad::commands::ecad_set_kicad_path,
            ecad::commands::ecad_install_kicad,
            ecad::commands::ecad_check_autorouter,
            ecad::commands::ecad_prepare_kicad_mcp_env,
            ecad::commands::ecad_open_project,
            ecad::commands::ecad_stop_watch_project,
            ecad::commands::ecad_open_in_kicad,
            ecad::commands::ecad_render_schematic,
            ecad::commands::ecad_render_pcb_2d,
            ecad::commands::ecad_render_pcb_3d,
            ecad::commands::ecad_get_components_and_nets,
            ecad::commands::ecad_get_schematic_ast,
            ecad::commands::ecad_inspect_schematic,
            ecad::commands::ecad_run_erc,
            ecad::commands::ecad_run_drc,
            ecad::commands::ecad_get_job_status,
            ecad::commands::ecad_read_svg_files,
            ecad::commands::ecad_read_sch_files,
            ecad::commands::ecad_read_binary_file,
            ecad::commands::ecad_load_sample_project,
            ecad::commands::ecad_calculate_power_envelope,
            ecad::commands::ecad_research_supporting_components,
            ecad::commands::ecad_plan_schematic_sheet,
            ecad::commands::ecad_build_schematic_block,
            ecad::commands::ecad_apply_schematic_plan,
            ecad::commands::ecad_optimize_schematic_labels,
            ecad::commands::ecad_edit_schematic_sexpr,
            ecad::sch_interactive_ops::ecad_interactive_sch_edit,
            ecad::commands::ecad_create_pcb_from_schematic,
            ecad::commands::ecad_auto_layout_and_route,
            ecad::commands::ecad_get_pcb_engines,
            ecad::commands::ecad_decompile_pcb_json,
            ecad::commands::ecad_transform_pcb_footprints,
            ecad::commands::ecad_verify_pcb_copper_drc,
            ecad::commands::ecad_nudge_overlapping_footprints,
            ecad::commands::ecad_auto_arrange_pcb_3d,
            ecad::commands::ecad_lint_and_sync_pcb_json,
            ecad::commands::ecad_lamina_check,
            ecad::commands::ecad_git_history,
            ecad::commands::ecad_git_commit,
            ecad::commands::ecad_git_undo,
            ecad::pipeline_profiler::ecad_write_auto_layout_ui_profile,
            ecad::pipeline_profiler::ecad_write_move_route_profile,
            ecad::commands::ecad_git_redo,
            ecad::commands::ecad_git_checkout_version,
            ecad::commands::ecad_git_export_version_copy,
            ecad::commands::ecad_plan_hierarchical_sheets,
            ecad::commands::ecad_audit_hierarchical_sheets,
            ecad::commands::ecad_inspect_snip_target,
            ecad::commands::ecad_nets_query_or_edit,
            ecad::commands::ecad_generate_dfm_dru,
            ecad::commands::ecad_export_fab_package,
            ecad::kicad_json::ecad_lint_and_sync_kicad_json,
            ecad::kicad_json::ecad_ensure_kicad_json,
            ecad::kicad_json::ecad_manage_component,
            ecad::kicad_json::ecad_manage_layout,
            pcb::arc_pcb_evaluate_and_orchestrate,
            pcb::arc_pcb_lint_and_snapshot_raw_sexpr,
            pcb::arc_pcb_get_board_info,
            pcb::arc_pcb_edit_and_verify,
        ])
        .run(tauri::generate_context!())
        .expect("error while running ARC PCB Studio");
}

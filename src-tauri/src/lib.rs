#![allow(clippy::all)]
#![allow(warnings)]
#![recursion_limit = "256"]

pub mod cli_paths;
pub mod studio_browser;
mod studio_commands;
pub mod studio_ecad_standalone;
pub mod studio_kicad_mcp;
pub mod studio_pcb_json_sync;
pub mod studio_pcb_ops;
pub mod studio_viewport_capture;
pub use studio_commands::file_tools;

#[path = "../../vendor/arc-ide/src-tauri/src/ecad/mod.rs"]
pub mod ecad;

#[path = "../../vendor/arc-ide/src-tauri/src/pcb/mod.rs"]
pub mod pcb;

#[path = "../../vendor/arc-ide/src-tauri/src/artifact_commands.rs"]
pub mod artifact_commands;

#[path = "../../vendor/arc-ide/src-tauri/src/project_memory/mod.rs"]
pub mod project_memory;

#[path = "../../vendor/arc-ide/src-tauri/src/app_migrations.rs"]
pub mod app_migrations;

#[path = "../../vendor/arc-ide/src-tauri/src/cdp_bridge.rs"]
pub mod cdp_bridge;

use std::path::{Path, PathBuf};

#[tauri::command]
fn read_file_binary_raw(path: String) -> Result<tauri::ipc::Response, String> {
    let bytes = std::fs::read(&path).map_err(|e| format!("Failed to read {}: {}", path, e))?;
    Ok(tauri::ipc::Response::new(bytes))
}

#[tauri::command]
fn read_file_binary(path: String) -> Result<Vec<u8>, String> {
    std::fs::read(&path).map_err(|e| format!("Failed to read {}: {}", path, e))
}

fn decode_header_path(raw: &str) -> String {
    let mut bytes = Vec::with_capacity(raw.len());
    let src = raw.as_bytes();
    let mut i = 0;
    while i < src.len() {
        if src[i] == b'%' && i + 2 < src.len() {
            if let Ok(hex) = std::str::from_utf8(&src[i + 1..i + 3]) {
                if let Ok(val) = u8::from_str_radix(hex, 16) {
                    bytes.push(val);
                    i += 3;
                    continue;
                }
            }
        }
        bytes.push(src[i]);
        i += 1;
    }
    String::from_utf8_lossy(&bytes).into_owned()
}

#[tauri::command]
fn write_file_binary_raw(request: tauri::ipc::Request<'_>) -> Result<(), String> {
    let raw_path = request
        .headers()
        .get("x-arc-file-path")
        .or_else(|| request.headers().get("x-file-path"))
        .and_then(|v| v.to_str().ok())
        .ok_or_else(|| "Missing x-arc-file-path / x-file-path header".to_string())?;
    let decoded_path = decode_header_path(raw_path);
    let body = match request.body() {
        tauri::ipc::InvokeBody::Raw(bytes) => bytes.as_slice(),
        tauri::ipc::InvokeBody::Json(_) => return Err("Expected raw binary body".to_string()),
    };
    file_tools::write_file_sync_atomic_bytes(Path::new(&decoded_path), body)
}

#[tauri::command]
fn write_file_binary(
    path: String,
    data: Option<Vec<u8>>,
    contents: Option<Vec<u8>>,
) -> Result<(), String> {
    let bytes = data
        .or(contents)
        .ok_or_else(|| "Missing binary data payload".to_string())?;
    file_tools::write_file_sync_atomic_bytes(Path::new(&path), &bytes)
}

#[tauri::command]
fn read_file(path: String) -> Result<String, String> {
    std::fs::read_to_string(&path).map_err(|e| format!("Failed to read {}: {}", path, e))
}

#[tauri::command]
fn read_file_text(path: String) -> Result<String, String> {
    std::fs::read_to_string(&path).map_err(|e| format!("Failed to read {}: {}", path, e))
}

#[tauri::command]
fn write_file(path: String, content: String) -> Result<(), String> {
    file_tools::write_file_sync_atomic_bytes(Path::new(&path), content.as_bytes())
}

#[tauri::command]
fn write_file_text(path: String, content: String) -> Result<(), String> {
    write_file(path, content)
}

#[tauri::command]
fn file_exists(path: String) -> bool {
    Path::new(&path).exists()
}

#[tauri::command]
fn get_home_dir() -> Result<String, String> {
    dirs::home_dir()
        .map(|p| p.to_string_lossy().to_string())
        .ok_or_else(|| "Unable to determine home directory".to_string())
}

#[tauri::command]
fn get_managed_projects_root() -> Result<String, String> {
    let base = dirs::home_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join(".arc")
        .join("projects");
    let _ = std::fs::create_dir_all(&base);
    Ok(base.to_string_lossy().to_string())
}

#[tauri::command]
fn create_directory(path: String) -> Result<(), String> {
    std::fs::create_dir_all(&path).map_err(|e| format!("Failed creating dir {}: {}", path, e))
}

#[tauri::command]
fn delete_file(path: String) -> Result<(), String> {
    let p = Path::new(&path);
    if !p.exists() {
        return Ok(());
    }
    if p.is_dir() {
        std::fs::remove_dir_all(p).map_err(|e| format!("Failed deleting dir {}: {}", path, e))
    } else {
        std::fs::remove_file(p).map_err(|e| format!("Failed deleting file {}: {}", path, e))
    }
}

#[tauri::command]
fn rename_path(old_path: String, new_path: String) -> Result<(), String> {
    if let Some(parent) = Path::new(&new_path).parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    std::fs::rename(&old_path, &new_path)
        .map_err(|e| format!("Failed renaming {} -> {}: {}", old_path, new_path, e))
}

#[tauri::command]
fn copy_path(src: String, dst: String) -> Result<(), String> {
    if let Some(parent) = Path::new(&dst).parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    std::fs::copy(&src, &dst)
        .map(|_| ())
        .map_err(|e| format!("Failed copying {} -> {}: {}", src, dst, e))
}

#[tauri::command]
fn list_directory(path: String) -> Result<Vec<serde_json::Value>, String> {
    studio_commands::read_directory(path)
}

#[tauri::command]
fn reveal_in_explorer(path: String) -> Result<(), String> {
    let p = Path::new(&path);
    #[cfg(target_os = "windows")]
    {
        if p.is_file() {
            let _ = std::process::Command::new("explorer")
                .arg(format!("/select,{}", path))
                .spawn();
        } else {
            let _ = std::process::Command::new("explorer").arg(&path).spawn();
        }
        return Ok(());
    }
    #[cfg(target_os = "macos")]
    {
        let _ = std::process::Command::new("open").arg("-R").arg(&path).spawn();
        return Ok(());
    }
    #[cfg(target_os = "linux")]
    {
        let target = if p.is_file() {
            p.parent().unwrap_or(p).to_string_lossy().to_string()
        } else {
            path
        };
        let _ = std::process::Command::new("xdg-open").arg(target).spawn();
        return Ok(());
    }
}

fn wrap_standalone_invoke_handler<F>(
    base_handler: F,
) -> impl Fn(tauri::ipc::Invoke<tauri::Wry>) -> bool + Send + Sync + 'static
where
    F: Fn(tauri::ipc::Invoke<tauri::Wry>) -> bool + Send + Sync + 'static,
{
    move |invoke: tauri::ipc::Invoke<tauri::Wry>| match studio_ecad_standalone::try_handle_invoke(invoke) {
        Ok(()) => true,
        Err(invoke) => base_handler(invoke),
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    studio_browser::prepare_webview2_cdp_env();
    tauri::Builder::default()
        .manage(ecad::EcadState::new())
        .setup(|app| {
            use tauri::Manager;
            if let Some(win) = app.get_webview_window("main") {
                if let Ok(Some(mon)) = win.current_monitor() {
                    let scale = mon.scale_factor().max(1.0);
                    let work = mon.work_area();
                    let max_w = ((work.size.width as f64) / scale - 48.0).max(900.0);
                    let max_h = ((work.size.height as f64) / scale - 48.0).max(600.0);
                    let target_w = 1240.0_f64.min(max_w);
                    let target_h = 740.0_f64.min(max_h);
                    let _ = win.set_size(tauri::LogicalSize::new(target_w, target_h));
                    let _ = win.center();
                }
                let _ = win.maximize();
            }
            Ok(())
        })
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_process::init())
        .plugin(
            tauri_plugin_sql::Builder::new()
                .add_migrations("sqlite:arduino_ide.db", app_migrations::sql_migrations())
                .build(),
        )
        .invoke_handler(wrap_standalone_invoke_handler(tauri::generate_handler![
            read_file_binary_raw,
            read_file_binary,
            write_file_binary_raw,
            write_file_binary,
            read_file,
            read_file_text,
            write_file,
            write_file_text,
            file_exists,
            get_home_dir,
            get_managed_projects_root,
            create_directory,
            delete_file,
            rename_path,
            copy_path,
            list_directory,
            reveal_in_explorer,
            studio_commands::read_file_legacy,
            studio_commands::write_file_legacy,
            studio_commands::write_file_atomic,
            studio_commands::create_dir,
            studio_commands::delete_directory,
            studio_commands::read_binary_file,
            studio_commands::write_binary_file,
            studio_commands::copy_file_to_downloads,
            studio_commands::read_directory,
            studio_commands::list_files,
            studio_commands::list_files_recursive,
            studio_commands::list_files_parallel,
            studio_commands::join_paths,
            studio_commands::read_file_smart,
            studio_commands::get_file_read_metadata,
            studio_commands::grep_search_structured,
            studio_commands::grep_search_v2,
            studio_commands::open_file_external,
            studio_commands::ping,
            studio_commands::get_system_info,
            studio_commands::exit_app,
            studio_commands::set_taskbar_progress,
            studio_commands::update_desktop_status,
            studio_commands::consume_pending_open_path,
            studio_commands::proxy_fetch,
            studio_commands::proxy_fetch_binary,
            studio_commands::proxy_fetch_post,
            studio_browser::embedded_browser_attach,
            studio_browser::embedded_browser_navigate,
            studio_browser::embedded_browser_get_url,
            studio_browser::embedded_browser_eval,
            studio_browser::embedded_browser_hide,
            studio_browser::embedded_browser_close,
            studio_browser::embedded_browser_close_tab,
            studio_browser::fetch_cdp_targets,
            cdp_bridge::cdp_send_command,
            studio_browser::probe_pdf_headers,
            studio_viewport_capture::capture_ide_viewport,
            studio_kicad_mcp::mcp_start_server,
            studio_kicad_mcp::mcp_stop_server,
            studio_kicad_mcp::mcp_list_tools,
            studio_kicad_mcp::mcp_refresh_tools,
            studio_kicad_mcp::mcp_restart_server,
            studio_kicad_mcp::mcp_get_server_health,
            studio_kicad_mcp::mcp_call_tool,
            artifact_commands::artifact_create_session,
            artifact_commands::artifact_list_sessions,
            artifact_commands::artifact_list,
            artifact_commands::artifact_get,
            artifact_commands::artifact_save,
            artifact_commands::artifact_delete,
            artifact_commands::artifact_delete_session,
            artifact_commands::artifact_get_session_dir,
            artifact_commands::session_set_name,
            artifact_commands::session_get_upload_dir,
            artifact_commands::session_get_logs_dir,
            artifact_commands::session_save_image,
            artifact_commands::session_save_messages,
            artifact_commands::session_read_messages,
            artifact_commands::artifact_get_current_session,
            artifact_commands::artifact_set_current_session,
            artifact_commands::artifact_list_versions,
            artifact_commands::artifact_get_version,
            artifact_commands::artifact_rollback,
            project_memory::project_memory_list,
            project_memory::project_memory_read,
            project_memory::project_memory_search,
            project_memory::project_memory_write_file,
            project_memory::project_memory_delete_file,
            ecad::commands::ecad_open_project,
            ecad::commands::ecad_stop_watch_project,
            ecad::commands::ecad_render_schematic,
            ecad::commands::ecad_render_pcb_2d,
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
            ecad::power_thermal::ecad_simulate_pcb_power_thermal,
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
            pcb::ecad_export_artifacts,
        ]))
        .run(tauri::generate_context!())
        .expect("error while running ARC Circuit");
}

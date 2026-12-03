use std::collections::HashMap;
use std::path::{Path, PathBuf};
use serde::Deserialize;
use tauri::Manager;
use tauri::ipc::{Invoke, InvokeBody, InvokeError};

use crate::ecad::install::{
    DependencyItemStatus, DependencyReport, KiCadCapabilities, KiCadInstallation,
};
use crate::ecad::mcp_bridge::KiCadMcpEnvSpec;
use crate::ecad::native_router::AutorouterStatus;
use crate::ecad::render::{render_pcb_glb_with_options, try_cached_pcb_3d_glb, EcadRenderResult};

fn build_standalone_installation() -> KiCadInstallation {
    KiCadInstallation {
        kicad_cli_path: "builtin://arc-native-ecad".to_string(),
        root_dir: String::new(),
        version: "ARC Native Engine (Standalone)".to_string(),
        python_path: None,
        python_version: None,
        pcbnew_available: false,
        symbols_dir: None,
        footprints_dir: None,
        models_3d_dir: None,
        capabilities: KiCadCapabilities {
            has_sch_svg: true,
            has_pcb_svg: true,
            has_pcb_glb: true,
            has_sch_netlist: true,
            has_sch_erc: true,
            has_pcb_drc: true,
        },
    }
}

fn build_standalone_report() -> DependencyReport {
    DependencyReport {
        all_required_verified: true,
        kicad: Some(build_standalone_installation()),
        mcp_binary_path: None,
        dependencies: vec![DependencyItemStatus {
            id: "arc_native_ecad".to_string(),
            label: "ARC Native Rust ECAD Engine".to_string(),
            required: true,
            status: "verified".to_string(),
            detected_path: Some("builtin://arc-native-ecad".to_string()),
            version: Some("Standalone".to_string()),
            size_hint_mb: 0,
            details: "Pure-Rust Schematic, 2D/3D PCB, ERC, DRC, Gerber/Drill Fab Export & Embedded FastRoute Autorouter (zero external KiCad CLI required).".to_string(),
        }],
    }
}

#[derive(Deserialize)]
struct OpenInKicadArgs {
    path: String,
}

#[derive(Deserialize)]
struct RenderPcb3dArgs {
    #[serde(alias = "project_root")]
    #[serde(rename = "projectRoot")]
    project_root: String,
    #[serde(alias = "pcb_path")]
    #[serde(rename = "pcbPath")]
    pcb_path: String,
    #[serde(default)]
    force: Option<bool>,
}

fn parse_json_args<T: for<'de> Deserialize<'de>>(body: &InvokeBody) -> Result<T, String> {
    match body {
        InvokeBody::Json(val) => serde_json::from_value(val.clone())
            .map_err(|e| format!("Invalid command arguments: {}", e)),
        InvokeBody::Raw(_) => Err("Expected JSON invoke arguments".to_string()),
    }
}

fn reveal_path_in_os(path: &str) -> Result<(), String> {
    let p = Path::new(path);
    if !p.exists() {
        return Err(format!("Path does not exist: {}", path));
    }
    #[cfg(target_os = "windows")]
    {
        let _ = std::process::Command::new("explorer")
            .arg(format!("/select,{}", path))
            .spawn();
        return Ok(());
    }
    #[cfg(target_os = "macos")]
    {
        let _ = std::process::Command::new("open").arg("-R").arg(path).spawn();
        return Ok(());
    }
    #[cfg(target_os = "linux")]
    {
        let dir = if p.is_file() {
            p.parent().unwrap_or(p).to_string_lossy().to_string()
        } else {
            path.to_string()
        };
        let _ = std::process::Command::new("xdg-open").arg(dir).spawn();
        return Ok(());
    }
}

async fn render_pcb_3d_standalone(
    project_root: String,
    pcb_path: String,
    force: Option<bool>,
) -> Result<EcadRenderResult, InvokeError> {
    let ver = "arc-native-standalone-v1".to_string();
    if !force.unwrap_or(false) {
        let ver_c = ver.clone();
        let pr = project_root.clone();
        let pp = pcb_path.clone();
        if let Ok(Ok(Some(hit))) = tokio::task::spawn_blocking(move || {
            try_cached_pcb_3d_glb(&ver_c, Path::new(&pr), Path::new(&pp))
        })
        .await
        {
            return Ok(hit);
        }
    }
    render_pcb_glb_with_options(
        "",
        &ver,
        Path::new(&project_root),
        Path::new(&pcb_path),
        force.unwrap_or(false),
    )
    .await
    .map_err(InvokeError::from)
}


#[derive(Deserialize)]
struct LintAndSyncPcbJsonArgs {
    #[serde(alias = "json_path", rename = "jsonPath")]
    json_path: String,
    #[serde(default, alias = "auto_place", rename = "autoPlace")]
    auto_place: Option<bool>,
    #[serde(default)]
    autoroute: Option<bool>,
    #[serde(default, alias = "run_verify", rename = "runVerify")]
    run_verify: Option<bool>,
}

#[derive(Deserialize, Default)]
struct LoadSampleProjectArgs {
    #[serde(default, alias = "sampleName", alias = "sample_name")]
    sample_name: Option<String>,
}

fn copy_dir_recursive(src: &Path, dst: &Path) -> Result<(), String> {
    std::fs::create_dir_all(dst)
        .map_err(|e| format!("Failed to create directory {}: {}", dst.display(), e))?;
    let entries = std::fs::read_dir(src)
        .map_err(|e| format!("Failed to read directory {}: {}", src.display(), e))?;
    for entry in entries.flatten() {
        let src_path = entry.path();
        let dst_path = dst.join(entry.file_name());
        if src_path.is_dir() {
            copy_dir_recursive(&src_path, &dst_path)?;
        } else if src_path.is_file() {
            std::fs::copy(&src_path, &dst_path).map_err(|e| {
                format!(
                    "Failed to copy {} to {}: {}",
                    src_path.display(),
                    dst_path.display(),
                    e
                )
            })?;
        }
    }
    Ok(())
}

/// Resolves a bundled read-only sample project and copies it into a writable user folder
/// (`~/.arc/pcb-studio-projects/<name>`) so installed apps under Program Files / /Applications
/// never fail with read-only Access Denied errors and never require external `git` CLI.
fn load_sample_project_standalone(
    resource_dir: Option<PathBuf>,
    sample_name: Option<String>,
) -> Result<String, String> {
    let raw_name = sample_name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("industrial_plc_hub");
    let safe_name: String = raw_name
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '-')
        .collect();
    if safe_name.is_empty() {
        return Err("Invalid sample project name".to_string());
    }
    let pro_file_name = format!("{}.kicad_pro", safe_name);

    let writable_root = dirs::home_dir()
        .map(|h| h.join(".arc").join("pcb-studio-projects").join(&safe_name))
        .or_else(|| dirs::data_local_dir().map(|d| d.join("arc-circuit").join("projects").join(&safe_name)))
        .ok_or_else(|| "Could not resolve writable user projects directory".to_string())?;
    let writable_pro = writable_root.join(&pro_file_name);

    let mut source_dirs: Vec<PathBuf> = Vec::new();
    if let Some(res_dir) = resource_dir {
        source_dirs.push(res_dir.join("_up_").join("examples").join(&safe_name));
        source_dirs.push(res_dir.join("examples").join(&safe_name));
        source_dirs.push(res_dir.join(&safe_name));
    }
    if let Ok(exe_path) = std::env::current_exe() {
        if let Some(exe_dir) = exe_path.parent() {
            source_dirs.push(exe_dir.join("_up_").join("examples").join(&safe_name));
            source_dirs.push(exe_dir.join("examples").join(&safe_name));
            source_dirs.push(exe_dir.join("resources").join("examples").join(&safe_name));
            source_dirs.push(exe_dir.join("resources").join(&safe_name));
        }
    }
    source_dirs.push(PathBuf::from("examples").join(&safe_name));
    source_dirs.push(PathBuf::from("../examples").join(&safe_name));
    if let Some(repo_root) = Path::new(env!("CARGO_MANIFEST_DIR")).parent() {
        source_dirs.push(repo_root.join("examples").join(&safe_name));
    }

    let is_stale_or_missing = |src_dir: &Path| -> bool {
        if !writable_pro.is_file() {
            return true;
        }
        let Ok(entries) = std::fs::read_dir(src_dir) else { return false; };
        for entry in entries.flatten() {
            let sp = entry.path();
            if !sp.is_file() { continue; }
            let dp = writable_root.join(entry.file_name());
            if !dp.is_file() {
                return true;
            }
            if let (Ok(sm), Ok(dm)) = (sp.metadata().and_then(|m| m.modified()), dp.metadata().and_then(|m| m.modified())) {
                if sm > dm {
                    return true;
                }
            }
        }
        false
    };
    for src_dir in source_dirs {
        if src_dir.join(&pro_file_name).is_file() {
            if is_stale_or_missing(&src_dir) {
                copy_dir_recursive(&src_dir, &writable_root)?;
            }
            if writable_pro.is_file() {
                return Ok(writable_pro.to_string_lossy().to_string());
            }
        }
    }
    if writable_pro.is_file() {
        return Ok(writable_pro.to_string_lossy().to_string());
    }

    Err(format!(
        "Bundled sample project '{}' not found in application resources.",
        safe_name
    ))
}

/// Intercepts KiCad-CLI-dependent ECAD commands at the Tauri IPC router boundary so
/// ARC Circuit runs 100% standalone using pure Rust without colliding with `ecad::commands`
/// `#[macro_export]` symbols in `arc-ide`.
pub fn try_handle_invoke(invoke: Invoke) -> Result<(), Invoke> {
    match invoke.message.command() {
        "ecad_check_dependencies" | "ecad_set_kicad_path" | "ecad_install_kicad" => {
            invoke.resolver.resolve(build_standalone_report());
            Ok(())
        }
        "ecad_detect_kicad" => {
            invoke.resolver.resolve(vec![build_standalone_installation()]);
            Ok(())
        }
        "ecad_check_autorouter" => {
            invoke.resolver.resolve(AutorouterStatus {
                installed: true,
                source: "embedded".to_string(),
                path: None,
                version: "ARC Embedded FastRoute (Rust)".to_string(),
            });
            Ok(())
        }
        "ecad_prepare_kicad_mcp_env" => {
            invoke.resolver.resolve(KiCadMcpEnvSpec {
                command: "builtin:arc-kicad-mcp".to_string(),
                args: Vec::new(),
                env: HashMap::new(),
                mcp_json_updated: true,
            });
            Ok(())
        }
        "ecad_open_in_kicad" => {
            match parse_json_args::<OpenInKicadArgs>(invoke.message.payload())
                .and_then(|args| reveal_path_in_os(&args.path))
            {
                Ok(()) => invoke.resolver.resolve(()),
                Err(err) => invoke.resolver.reject(err),
            }
            Ok(())
        }
        "ecad_load_sample_project" => {
            let resource_dir = invoke.message.webview().app_handle().path().resource_dir().ok();
            let sample_name = parse_json_args::<LoadSampleProjectArgs>(invoke.message.payload())
                .map(|a| a.sample_name)
                .unwrap_or(None);
            match load_sample_project_standalone(resource_dir, sample_name) {
                Ok(path) => invoke.resolver.resolve(path),
                Err(err) => invoke.resolver.reject(err),
            }
            Ok(())
        }
        "ecad_lint_and_sync_pcb_json" => {
            match parse_json_args::<LintAndSyncPcbJsonArgs>(invoke.message.payload()) {
                Ok(args) => {
                    let jp = args.json_path;
                    let ap = args.auto_place.unwrap_or(false);
                    let ar = args.autoroute.unwrap_or(false);
                    let rv = args.run_verify.unwrap_or(false);
                    invoke.resolver.respond_async(async move {
                        tokio::task::spawn_blocking(move || {
                            let p = Path::new(&jp);
                            let res = crate::studio_pcb_json_sync::sync_pcb_json_standalone(p, ap, ar, rv)?;
                            if let Some(dir) = if p.is_dir() { Some(p) } else { p.parent() } {
                                let _ = crate::ecad::vcs::record_domain_snapshot(dir, crate::ecad::vcs::EcadVcsDomain::Pcb, "Synced PCB & pcb.json");
                            }
                            Ok::<_, String>(res)
                        })
                        .await
                        .map_err(|e| InvokeError::from(e.to_string()))?
                        .map_err(InvokeError::from)
                    });
                }
                Err(err) => invoke.resolver.reject(err),
            }
            Ok(())
        }
        "ecad_render_pcb_3d" => {
            match parse_json_args::<RenderPcb3dArgs>(invoke.message.payload()) {
                Ok(args) => {
                    invoke.resolver.respond_async(render_pcb_3d_standalone(
                        args.project_root,
                        args.pcb_path,
                        args.force,
                    ));
                }
                Err(err) => invoke.resolver.reject(err),
            }
            Ok(())
        }
        _ => Err(invoke),
    }
}

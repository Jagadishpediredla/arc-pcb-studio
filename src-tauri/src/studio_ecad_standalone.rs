use std::collections::HashMap;
use std::path::Path;
use tauri::{AppHandle, State};

use crate::ecad::install::{
    DependencyItemStatus, DependencyReport, KiCadCapabilities, KiCadInstallation,
};
use crate::ecad::mcp_bridge::KiCadMcpEnvSpec;
use crate::ecad::native_router::AutorouterStatus;
use crate::ecad::render::{render_pcb_glb_with_options, try_cached_pcb_3d_glb};
use crate::ecad::{EcadRenderResult, EcadState};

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

/// Reports 100% verified standalone native Rust ECAD engine — suppresses all external KiCad CLI prompts.
#[tauri::command]
pub async fn ecad_check_dependencies(
    _state: State<'_, EcadState>,
) -> Result<DependencyReport, String> {
    Ok(build_standalone_report())
}

#[tauri::command]
pub async fn ecad_detect_kicad(
    _state: State<'_, EcadState>,
) -> Result<Vec<KiCadInstallation>, String> {
    Ok(vec![build_standalone_installation()])
}

#[tauri::command]
pub async fn ecad_set_kicad_path(
    _state: State<'_, EcadState>,
    _path: Option<String>,
) -> Result<DependencyReport, String> {
    Ok(build_standalone_report())
}

#[tauri::command]
pub async fn ecad_install_kicad(
    _app: AppHandle,
    _state: State<'_, EcadState>,
    _slim: Option<bool>,
) -> Result<DependencyReport, String> {
    Ok(build_standalone_report())
}

#[tauri::command]
pub async fn ecad_check_autorouter() -> Result<AutorouterStatus, String> {
    Ok(AutorouterStatus {
        installed: true,
        source: "embedded".to_string(),
        path: None,
        version: "ARC Embedded FastRoute (Rust)".to_string(),
    })
}

#[tauri::command]
pub async fn ecad_prepare_kicad_mcp_env() -> Result<KiCadMcpEnvSpec, String> {
    Ok(KiCadMcpEnvSpec {
        command: String::new(),
        args: Vec::new(),
        env: HashMap::new(),
        mcp_json_updated: false,
    })
}

/// Safely reveals the project or board file in OS Explorer instead of requiring external KiCad desktop app.
#[tauri::command]
pub async fn ecad_open_in_kicad(
    _state: State<'_, EcadState>,
    path: String,
    _target: Option<String>,
) -> Result<(), String> {
    let p = Path::new(&path);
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
        let _ = std::process::Command::new("open").arg("-R").arg(&path).spawn();
        return Ok(());
    }
    #[cfg(target_os = "linux")]
    {
        let dir = if p.is_file() {
            p.parent().unwrap_or(p).to_string_lossy().to_string()
        } else {
            path
        };
        let _ = std::process::Command::new("xdg-open").arg(dir).spawn();
        return Ok(());
    }
}

/// Pure-Rust standalone 3D PCB GLB render (never spawns external `kicad-cli`, hydrates CDN 3D models directly).
#[tauri::command]
pub async fn ecad_render_pcb_3d(
    _app: AppHandle,
    _state: State<'_, EcadState>,
    project_root: String,
    pcb_path: String,
    force: Option<bool>,
) -> Result<EcadRenderResult, String> {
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
}

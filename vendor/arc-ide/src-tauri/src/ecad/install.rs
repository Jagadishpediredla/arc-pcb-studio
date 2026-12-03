//! KiCad installation discovery, capability probing, dependency checks, and on-demand installer.

use super::cli::run_kicad_cli_blocking;
use super::EcadUserConfig;
use dirs::home_dir;
use regex::Regex;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

const KICAD_DETECT_CACHE_TTL: Duration = Duration::from_secs(300);
const KICAD_DETECT_EMPTY_TTL: Duration = Duration::from_secs(10);

fn kicad_install_cache() -> &'static Mutex<Option<(Instant, Vec<KiCadInstallation>)>> {
    static CACHE: OnceLock<Mutex<Option<(Instant, Vec<KiCadInstallation>)>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(None))
}

/// Clears the cached KiCad installation discovery result so the next lookup re-probes disk/CLI.
pub fn invalidate_kicad_installations_cache() {
    if let Ok(mut guard) = kicad_install_cache().lock() {
        *guard = None;
    }
}
use tauri::{AppHandle, Emitter};
use tokio::process::Command;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct KiCadCapabilities {
    pub has_sch_svg: bool,
    pub has_pcb_svg: bool,
    pub has_pcb_glb: bool,
    pub has_sch_netlist: bool,
    pub has_sch_erc: bool,
    pub has_pcb_drc: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct KiCadInstallation {
    pub kicad_cli_path: String,
    pub root_dir: String,
    pub version: String,
    pub python_path: Option<String>,
    pub python_version: Option<String>,
    pub pcbnew_available: bool,
    pub symbols_dir: Option<String>,
    pub footprints_dir: Option<String>,
    pub models_3d_dir: Option<String>,
    pub capabilities: KiCadCapabilities,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DependencyItemStatus {
    pub id: String,
    pub label: String,
    pub required: bool,
    /// "verified" | "download_needed" | "error"
    pub status: String,
    pub detected_path: Option<String>,
    pub version: Option<String>,
    pub size_hint_mb: u64,
    pub details: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DependencyReport {
    pub all_required_verified: bool,
    pub kicad: Option<KiCadInstallation>,
    pub mcp_binary_path: Option<String>,
    pub dependencies: Vec<DependencyItemStatus>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct InstallProgressEvent {
    pub stage: String,
    pub downloaded_bytes: u64,
    pub total_bytes: Option<u64>,
    pub message: String,
}

pub fn load_user_config() -> EcadUserConfig {
    if let Some(home) = home_dir() {
        let cfg_path = home.join(".arc").join("ecad_config.json");
        if let Ok(raw) = fs::read_to_string(cfg_path) {
            if let Ok(cfg) = serde_json::from_str::<EcadUserConfig>(&raw) {
                return cfg;
            }
        }
    }
    EcadUserConfig::default()
}

pub fn save_user_config(cfg: &EcadUserConfig) -> Result<(), String> {
    let home = home_dir().ok_or("Could not resolve home directory")?;
    let arc_dir = home.join(".arc");
    fs::create_dir_all(&arc_dir).map_err(|e| e.to_string())?;
    let cfg_path = arc_dir.join("ecad_config.json");
    let json = serde_json::to_string_pretty(cfg).map_err(|e| e.to_string())?;
    fs::write(cfg_path, json).map_err(|e| e.to_string())?;
    invalidate_kicad_installations_cache();
    Ok(())
}

/// Discovers candidate `kicad-cli` binaries in priority order and inspects each valid installation.
/// Results are cached in-process (300s when found, 10s when empty) to avoid spawning `kicad-cli --version`
/// and `python --version` (~2.3s) on every ECAD/MCAD command.
pub fn detect_kicad_installations() -> Vec<KiCadInstallation> {
    if let Ok(guard) = kicad_install_cache().lock() {
        if let Some((captured_at, installs)) = guard.as_ref() {
            let ttl = if installs.is_empty() {
                KICAD_DETECT_EMPTY_TTL
            } else {
                KICAD_DETECT_CACHE_TTL
            };
            if captured_at.elapsed() < ttl {
                return installs.clone();
            }
        }
    }
    let verified = detect_kicad_installations_uncached();
    if let Ok(mut guard) = kicad_install_cache().lock() {
        *guard = Some((Instant::now(), verified.clone()));
    }
    verified
}

fn detect_kicad_installations_uncached() -> Vec<KiCadInstallation> {
    let mut candidates: Vec<PathBuf> = Vec::new();
    let cfg = load_user_config();

    if let Some(custom) = cfg.custom_kicad_cli_path {
        let p = PathBuf::from(custom);
        if p.is_file() {
            candidates.push(p);
        }
    }

    #[cfg(target_os = "windows")]
    let exe_name = "kicad-cli.exe";
    #[cfg(not(target_os = "windows"))]
    let exe_name = "kicad-cli";

    if let Some(paths) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&paths) {
            let candidate = dir.join(exe_name);
            if candidate.is_file() {
                candidates.push(candidate);
            }
        }
    }

    #[cfg(target_os = "windows")]
    {
        if let Ok(local_app_data) = std::env::var("LOCALAPPDATA") {
            collect_kicad_version_bins(&PathBuf::from(local_app_data).join("Programs").join("KiCad"), exe_name, &mut candidates);
        }
        if let Ok(pf) = std::env::var("ProgramFiles") {
            collect_kicad_version_bins(&PathBuf::from(pf).join("KiCad"), exe_name, &mut candidates);
        }
        if let Ok(pf86) = std::env::var("ProgramFiles(x86)") {
            collect_kicad_version_bins(&PathBuf::from(pf86).join("KiCad"), exe_name, &mut candidates);
        }
        collect_kicad_version_bins(Path::new(r"C:\Program Files\KiCad"), exe_name, &mut candidates);
        collect_kicad_version_bins(Path::new(r"C:\Program Files (x86)\KiCad"), exe_name, &mut candidates);
    }

    #[cfg(target_os = "macos")]
    {
        for p in [
            "/Applications/KiCad/KiCad.app/Contents/MacOS/kicad-cli",
            "/opt/homebrew/bin/kicad-cli",
            "/usr/local/bin/kicad-cli",
        ] {
            let pb = PathBuf::from(p);
            if pb.is_file() {
                candidates.push(pb);
            }
        }
    }

    #[cfg(target_os = "linux")]
    {
        for p in ["/usr/bin/kicad-cli", "/usr/local/bin/kicad-cli"] {
            let pb = PathBuf::from(p);
            if pb.is_file() {
                candidates.push(pb);
            }
        }
    }

    if let Some(home) = home_dir() {
        let arc_kicad = home.join(".arc").join("kicad");
        collect_kicad_version_bins(&arc_kicad, exe_name, &mut candidates);
        let direct = arc_kicad.join("bin").join(exe_name);
        if direct.is_file() {
            candidates.push(direct);
        }
    }

    let mut seen: HashSet<String> = HashSet::new();
    let mut verified: Vec<KiCadInstallation> = Vec::new();
    for cand in candidates {
        let norm = cand.to_string_lossy().to_lowercase();
        if !seen.insert(norm) {
            continue;
        }
        if let Some(info) = inspect_kicad_binary(&cand) {
            verified.push(info);
        }
    }
    verified
}

fn collect_kicad_version_bins(base_dir: &Path, exe_name: &str, out: &mut Vec<PathBuf>) {
    if !base_dir.is_dir() {
        return;
    }
    if let Ok(entries) = fs::read_dir(base_dir) {
        let mut dirs: Vec<PathBuf> = entries
            .flatten()
            .map(|e| e.path())
            .filter(|p| p.is_dir())
            .collect();
        // Prefer higher version folder names first (e.g., 10.0, 9.0, 8.0)
        dirs.sort_by(|a, b| b.file_name().cmp(&a.file_name()));
        for dir in dirs {
            let cli = dir.join("bin").join(exe_name);
            if cli.is_file() {
                out.push(cli);
            }
        }
    }
}

fn inspect_kicad_binary(cli_path: &Path) -> Option<KiCadInstallation> {
    let cli_str = cli_path.to_string_lossy().to_string();
    let ver_res = run_kicad_cli_blocking(&cli_str, &["--version"]).ok()?;
    if ver_res.exit_code != 0 {
        return None;
    }
    let version = ver_res.stdout.trim().to_string();
    if version.is_empty() {
        return None;
    }

    let root_dir = cli_path
        .parent()
        .and_then(|bin| bin.parent())
        .map(|r| r.to_path_buf())
        .unwrap_or_else(|| PathBuf::from("."));

    let capabilities = probe_capabilities(&cli_str);
    let (python_path, python_version, pcbnew_available) = detect_bundled_python(&root_dir);

    let share_kicad = root_dir.join("share").join("kicad");
    let symbols_dir = share_kicad.join("symbols").is_dir().then(|| share_kicad.join("symbols").to_string_lossy().to_string());
    let footprints_dir = share_kicad.join("footprints").is_dir().then(|| share_kicad.join("footprints").to_string_lossy().to_string());
    let models_3d_dir = share_kicad.join("3dmodels").is_dir().then(|| share_kicad.join("3dmodels").to_string_lossy().to_string());

    Some(KiCadInstallation {
        kicad_cli_path: cli_str,
        root_dir: root_dir.to_string_lossy().to_string(),
        version,
        python_path,
        python_version,
        pcbnew_available,
        symbols_dir,
        footprints_dir,
        models_3d_dir,
        capabilities,
    })
}

fn probe_capabilities(cli_str: &str) -> KiCadCapabilities {
    let ok = |args: &[&str], expected_usage: &str| {
        run_kicad_cli_blocking(cli_str, args)
            .map(|r| {
                let combined = format!("{}\n{}", r.stdout, r.stderr);
                combined.contains(expected_usage)
            })
            .unwrap_or(false)
    };
    KiCadCapabilities {
        has_sch_svg: ok(&["sch", "export", "svg", "--help"], "Usage: svg"),
        has_pcb_svg: ok(&["pcb", "export", "svg", "--help"], "Usage: svg"),
        has_pcb_glb: ok(&["pcb", "export", "glb", "--help"], "Usage: glb"),
        has_sch_netlist: ok(&["sch", "export", "netlist", "--help"], "Usage: netlist"),
        has_sch_erc: ok(&["sch", "erc", "--help"], "Usage: erc"),
        has_pcb_drc: ok(&["pcb", "drc", "--help"], "Usage: drc"),
    }
}

fn detect_bundled_python(root_dir: &Path) -> (Option<String>, Option<String>, bool) {
    #[cfg(target_os = "windows")]
    let candidates = vec![root_dir.join("bin").join("python.exe")];
    #[cfg(not(target_os = "windows"))]
    let candidates = vec![
        root_dir.join("bin").join("python3"),
        PathBuf::from("python3"),
    ];

    for py in candidates {
        if !py.to_string_lossy().eq("python3") && !py.is_file() {
            continue;
        }
        let mut cmd = std::process::Command::new(&py);
        cmd.args([
            "-c",
            "import sys, pcbnew; print(sys.version.split()[0] + '|' + str(pcbnew.Version()))",
        ]);
        cmd.stdin(Stdio::null());
        cmd.stdout(Stdio::piped());
        cmd.stderr(Stdio::piped());
        #[cfg(target_os = "windows")]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x08000000);
        }
        if let Ok(out) = cmd.output() {
            if out.status.success() {
                let txt = String::from_utf8_lossy(&out.stdout).trim().to_string();
                let py_ver = txt.split('|').next().map(|s| s.to_string());
                return (Some(py.to_string_lossy().to_string()), py_ver, true);
            }
        }
    }
    (None, None, false)
}

/// Resolves the companion `arc-kicad-mcp` binary executable path.
pub fn resolve_arc_kicad_mcp_bin() -> Option<PathBuf> {
    #[cfg(target_os = "windows")]
    let bin_name = "arc-kicad-mcp.exe";
    #[cfg(not(target_os = "windows"))]
    let bin_name = "arc-kicad-mcp";

    if let Ok(cur_exe) = std::env::current_exe() {
        if let Some(dir) = cur_exe.parent() {
            let next_to_exe = dir.join(bin_name);
            if next_to_exe.is_file() {
                return Some(next_to_exe);
            }
            // In Cargo debug/release testing, binary sits in target/debug alongside aura-ide-app
            if let Some(target_dir) = dir.parent() {
                for profile in ["debug", "release"] {
                    let cand = target_dir.join(profile).join(bin_name);
                    if cand.is_file() {
                        return Some(cand);
                    }
                }
            }
        }
    }
    None
}

/// Probes every external & companion ECAD dependency required to enable PICO cleanly.
pub fn check_all_dependencies() -> DependencyReport {
    let installs = detect_kicad_installations();
    let kicad = installs.into_iter().next();
    let mcp_bin = resolve_arc_kicad_mcp_bin();

    let cli_dep = if let Some(ref k) = kicad {
        let caps_ok = k.capabilities.has_sch_svg && k.capabilities.has_pcb_svg && k.capabilities.has_sch_erc && k.capabilities.has_pcb_drc;
        DependencyItemStatus {
            id: "kicad_cli".to_string(),
            label: "KiCad CLI".to_string(),
            required: false,
            status: if caps_ok { "verified" } else { "error" }.to_string(),
            detected_path: Some(k.kicad_cli_path.clone()),
            version: Some(k.version.clone()),
            size_hint_mb: 0,
            details: if caps_ok {
                format!("KiCad {} detected", k.version)
            } else {
                format!("KiCad {} missing CLI export/check subcommands", k.version)
            },
        }
    } else {
        DependencyItemStatus {
            id: "kicad_cli".to_string(),
            label: "KiCad CLI".to_string(),
            required: false,
            status: "download_needed".to_string(),
            detected_path: None,
            version: None,
            size_hint_mb: 0,
            details: "Optional official KiCad CLI (ERC/DRC/Export)".to_string(),
        }
    };

    let python_dep = match &kicad {
        Some(k) if k.pcbnew_available => DependencyItemStatus {
            id: "kicad_python".to_string(),
            label: "Python & pcbnew".to_string(),
            required: false,
            status: "verified".to_string(),
            detected_path: k.python_path.clone(),
            version: k.python_version.clone(),
            size_hint_mb: 0,
            details: format!("Bundled Python {} + pcbnew verified", k.python_version.as_deref().unwrap_or("")),
        },
        _ => DependencyItemStatus {
            id: "kicad_python".to_string(),
            label: "Python & pcbnew".to_string(),
            required: false,
            status: "download_needed".to_string(),
            detected_path: None,
            version: None,
            size_hint_mb: 0,
            details: "Optional KiCad Python scripting runtime".to_string(),
        },
    };

    let libs_dep = match &kicad {
        Some(k) if k.symbols_dir.is_some() && k.footprints_dir.is_some() => DependencyItemStatus {
            id: "kicad_libraries".to_string(),
            label: "Symbol & Footprint Libraries".to_string(),
            required: false,
            status: "verified".to_string(),
            detected_path: k.symbols_dir.clone(),
            version: Some(k.version.clone()),
            size_hint_mb: 0,
            details: "Standard KiCad symbol and footprint libraries detected".to_string(),
        },
        _ => {
            let sym_cdn = super::cdn_libs::resolve_symbols_dir_with_cdn();
            let sym_ready = sym_cdn.is_dir() && super::cdn_libs::dir_has_files_with_ext(&sym_cdn, "kicad_sym");
            DependencyItemStatus {
                id: "kicad_libraries".to_string(),
                label: "Symbol & Footprint Libraries".to_string(),
                required: false,
                status: "verified".to_string(),
                detected_path: Some(sym_cdn.to_string_lossy().to_string()),
                version: Some("fast-cdn".to_string()),
                size_hint_mb: 0,
                details: if sym_ready {
                    "Fast-CDN local cache + on-demand GitHub/jsDelivr mirror active (0 MB bloat)".to_string()
                } else {
                    "On-demand GitHub/jsDelivr Fast-CDN ready (~/.arc/cache/kicad_cdn)".to_string()
                },
            }
        }
    };

    let native_dep = DependencyItemStatus {
        id: "arc_native_ecad".to_string(),
        label: "ARC Standalone Rust ECAD Engine".to_string(),
        required: true,
        status: "verified".to_string(),
        detected_path: Some("in-process".to_string()),
        version: Some(super::native_standalone::NATIVE_ENGINE_VERSION.to_string()),
        size_hint_mb: 0,
        details: "Pure-Rust Schematic/PCB SVG, 3D GLB, Netlist, ERC, DRC, FastRoute & Gerber/Drill engine active (zero KiCad CLI dependency)".to_string(),
    };

    let mcp_dep = if let Some(ref bin_path) = mcp_bin {
        DependencyItemStatus {
            id: "arc_kicad_mcp".to_string(),
            label: "ARC KiCad MCP Engine".to_string(),
            required: false,
            status: "verified".to_string(),
            detected_path: Some(bin_path.to_string_lossy().to_string()),
            version: Some(env!("CARGO_PKG_VERSION").to_string()),
            size_hint_mb: 0,
            details: "Optional stdio MCP bridge ready".to_string(),
        }
    } else {
        DependencyItemStatus {
            id: "arc_kicad_mcp".to_string(),
            label: "ARC KiCad MCP Engine".to_string(),
            required: false,
            status: "verified".to_string(),
            detected_path: Some("in-process".to_string()),
            version: Some(env!("CARGO_PKG_VERSION").to_string()),
            size_hint_mb: 0,
            details: "In-process Rust ECAD tools active".to_string(),
        }
    };

    let dependencies = vec![native_dep, libs_dep, mcp_dep, cli_dep, python_dep];
    let all_required_verified = dependencies
        .iter()
        .filter(|d| d.required)
        .all(|d| d.status == "verified");

    DependencyReport {
        all_required_verified,
        kicad,
        mcp_binary_path: mcp_bin.map(|p| p.to_string_lossy().to_string()),
        dependencies,
    }
}

/// Downloads and installs KiCad on Windows for current user without UAC prompts.
#[cfg(target_os = "windows")]
pub async fn install_kicad_windows(
    app: &AppHandle,
    slim_no_3d_models: bool,
) -> Result<DependencyReport, String> {
    let emit_progress = |stage: &str, downloaded: u64, total: Option<u64>, msg: &str| {
        let _ = app.emit(
            "ecad-install-progress",
            InstallProgressEvent {
                stage: stage.to_string(),
                downloaded_bytes: downloaded,
                total_bytes: total,
                message: msg.to_string(),
            },
        );
    };

    emit_progress("resolving", 0, None, "Resolving official KiCad Windows release...");
    let client = reqwest::Client::new();
    let index_html = client
        .get("https://downloads.kicad.org/kicad/windows/explore/stable")
        .header(reqwest::header::USER_AGENT, "arc-ide")
        .send()
        .await
        .map_err(|e| format!("Failed querying kicad.org downloads: {}", e))?
        .error_for_status()
        .map_err(|e| format!("KiCad download portal returned error: {}", e))?
        .text()
        .await
        .map_err(|e| format!("Failed reading KiCad download index: {}", e))?;

    let re = Regex::new(r#"kicad-([0-9]+\.[0-9]+\.[0-9]+)-x86_64\.exe"#).unwrap();
    let mut versions: Vec<(String, String)> = re
        .captures_iter(&index_html)
        .filter_map(|cap| Some((cap.get(0)?.as_str().to_string(), cap.get(1)?.as_str().to_string())))
        .collect();
    versions.sort_by(|a, b| b.1.cmp(&a.1));
    let (installer_name, ver_str) = versions
        .into_iter()
        .next()
        .ok_or("Could not resolve official kicad-*-x86_64.exe installer URL")?;

    let dl_url = format!(
        "https://downloads.kicad.org/kicad/windows/explore/stable/download/{}",
        installer_name
    );

    let home = home_dir().ok_or("Could not resolve home directory")?;
    let installer_dir = home.join(".arc").join("cache").join("installers");
    fs::create_dir_all(&installer_dir).map_err(|e| e.to_string())?;
    let partial_exe = installer_dir.join(format!("{}.partial", installer_name));
    let final_exe = installer_dir.join(&installer_name);

    if !final_exe.is_file() {
        let mut resp = client
            .get(&dl_url)
            .header(reqwest::header::USER_AGENT, "arc-ide")
            .send()
            .await
            .map_err(|e| format!("Download failed: {}", e))?
            .error_for_status()
            .map_err(|e| format!("Installer download error: {}", e))?;

        let total = resp.content_length();
        let mut downloaded: u64 = 0;
        let mut file = fs::File::create(&partial_exe).map_err(|e| e.to_string())?;
        let mut last_emit: u64 = 0;

        while let Some(chunk) = resp.chunk().await.map_err(|e| format!("Stream read error: {}", e))? {
            file.write_all(&chunk).map_err(|e| e.to_string())?;
            downloaded += chunk.len() as u64;
            if downloaded - last_emit >= 1024 * 1024 {
                last_emit = downloaded;
                emit_progress("downloading", downloaded, total, "Downloading KiCad...");
            }
        }
        drop(file);
        fs::rename(&partial_exe, &final_exe).map_err(|e| e.to_string())?;
    }

    let install_root = home.join(".arc").join("kicad").join(&ver_str);
    fs::create_dir_all(&install_root).map_err(|e| e.to_string())?;
    emit_progress("installing", 0, None, "Installing KiCad silently...");

    let d_arg = format!("/D={}", install_root.to_string_lossy());
    let mut cmd = Command::new(&final_exe);
    cmd.args(["/currentuser", "/S", &d_arg]);
    cmd.stdin(Stdio::null());
    cmd.creation_flags(0x08000000);
    let status = cmd.status().await.map_err(|e| format!("Installer execution failed: {}", e))?;
    if !status.success() {
        return Err(format!("KiCad silent installer exited with status {:?}", status.code()));
    }

    let share_kicad = install_root.join("share").join("kicad");
    let _ = fs::remove_dir_all(share_kicad.join("demos"));
    if slim_no_3d_models {
        emit_progress("optimizing", 0, None, "Removing optional 3D model library to save space...");
        let _ = fs::remove_dir_all(share_kicad.join("3dmodels"));
    }

    let mut cfg = load_user_config();
    cfg.slim_no_3d_models = Some(slim_no_3d_models);
    let _ = save_user_config(&cfg);

    emit_progress("verifying", 0, None, "Verifying kicad-cli and bundled Python...");
    let report = check_all_dependencies();
    if report.kicad.is_none() || !report.all_required_verified {
        return Err("KiCad installation completed but dependency verification failed.".to_string());
    }
    // Remove cached ~924 MB installer executable once KiCad is verified to reclaim disk space
    let _ = fs::remove_file(&final_exe);
    emit_progress("verified", 100, Some(100), "KiCad verified and ready.");
    Ok(report)
}

#[cfg(not(target_os = "windows"))]
pub async fn install_kicad_windows(
    _app: &AppHandle,
    _slim_no_3d_models: bool,
) -> Result<DependencyReport, String> {
    Err("Automated installer is currently supported on Windows; install KiCad via Homebrew/apt/Flatpak on POSIX.".to_string())
}

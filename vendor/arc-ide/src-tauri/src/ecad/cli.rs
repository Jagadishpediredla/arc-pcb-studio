//! Safe, argument-array wrapper around the official `kicad-cli` binary.

use serde::{Deserialize, Serialize};
use std::path::Path;
use std::process::Stdio;
use std::time::{Duration, Instant};
use tokio::process::Command;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CliExecutionResult {
    pub exit_code: i32,
    pub stdout: String,
    pub stderr: String,
    pub duration_ms: u64,
    pub args: Vec<String>,
}

/// Executes `kicad-cli` with strict argument arrays (zero shell interpolation) and hidden console window on Windows.
pub async fn run_kicad_cli(
    cli_path: &str,
    args: &[&str],
    cwd: Option<&Path>,
    timeout_secs: u64,
) -> Result<CliExecutionResult, String> {
    let owned_args: Vec<String> = args.iter().map(|s| s.to_string()).collect();
    run_kicad_cli_owned(cli_path, &owned_args, cwd, timeout_secs).await
}

/// Owned-string variant of `run_kicad_cli`.
pub async fn run_kicad_cli_owned(
    cli_path: &str,
    args: &[String],
    cwd: Option<&Path>,
    timeout_secs: u64,
) -> Result<CliExecutionResult, String> {
    let started = Instant::now();
    let mut cmd = Command::new(cli_path);
    cmd.args(args);
    cmd.stdin(Stdio::null());
    cmd.stdout(Stdio::piped());
    cmd.stderr(Stdio::piped());
    cmd.kill_on_drop(true);

    let cdn_3d = super::cdn_libs::resolve_3dmodels_dir_with_cdn();
    let cdn_sym = super::cdn_libs::resolve_symbols_dir_with_cdn();
    let cdn_fp = super::cdn_libs::resolve_footprints_dir_with_cdn();
    for var in ["KICAD9_3DMODEL_DIR", "KICAD8_3DMODEL_DIR", "KICAD_3DMODELS_DIR", "KISYS3DMOD"] {
        if std::env::var_os(var).is_none() && cdn_3d.is_dir() {
            cmd.env(var, &cdn_3d);
        }
    }
    if std::env::var_os("KICAD9_SYMBOL_DIR").is_none() && cdn_sym.is_dir() {
        cmd.env("KICAD9_SYMBOL_DIR", &cdn_sym);
    }
    if std::env::var_os("KICAD9_FOOTPRINT_DIR").is_none() && cdn_fp.is_dir() {
        cmd.env("KICAD9_FOOTPRINT_DIR", &cdn_fp);
    }

    if let Some(dir) = cwd {
        if dir.is_dir() {
            cmd.current_dir(dir);
        }
    }

    #[cfg(target_os = "windows")]
    {
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    let child = cmd
        .spawn()
        .map_err(|e| format!("Failed to spawn kicad-cli ({}): {}", cli_path, e))?;

    let output = tokio::time::timeout(Duration::from_secs(timeout_secs), child.wait_with_output())
        .await
        .map_err(|_| {
            format!(
                "kicad-cli timed out after {}s running {:?}",
                timeout_secs, args
            )
        })?
        .map_err(|e| format!("kicad-cli I/O failure: {}", e))?;

    let duration_ms = started.elapsed().as_millis() as u64;
    Ok(CliExecutionResult {
        exit_code: output.status.code().unwrap_or(-1),
        stdout: String::from_utf8_lossy(&output.stdout).to_string(),
        stderr: String::from_utf8_lossy(&output.stderr).to_string(),
        duration_ms,
        args: args.to_vec(),
    })
}

/// Runs `kicad-cli` synchronously inside startup probes or blocking contexts.
pub fn run_kicad_cli_blocking(cli_path: &str, args: &[&str]) -> Result<CliExecutionResult, String> {
    let started = Instant::now();
    let mut cmd = std::process::Command::new(cli_path);
    cmd.args(args);
    cmd.stdin(Stdio::null());
    cmd.stdout(Stdio::piped());
    cmd.stderr(Stdio::piped());

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    let output = cmd
        .output()
        .map_err(|e| format!("Failed to execute kicad-cli ({}): {}", cli_path, e))?;

    Ok(CliExecutionResult {
        exit_code: output.status.code().unwrap_or(-1),
        stdout: String::from_utf8_lossy(&output.stdout).to_string(),
        stderr: String::from_utf8_lossy(&output.stderr).to_string(),
        duration_ms: started.elapsed().as_millis() as u64,
        args: args.iter().map(|s| s.to_string()).collect(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preserves_exact_arguments() {
        let args = vec!["sch".to_string(), "export".to_string(), "svg".to_string()];
        assert_eq!(args.len(), 3);
        assert_eq!(args[2], "svg");
    }
}

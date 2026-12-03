//! Native `kicad-cli` manufacturing & visualization export runner for `arc-kicad-mcp`.

use super::cli::{run_kicad_cli, run_kicad_cli_owned};
use super::project::extract_netlist;
use super::render::{
    render_pcb_2d_svg_with_options, render_pcb_glb_with_options, render_schematic_svg_with_options,
};
use serde_json::{json, Value};
use std::fs;
use std::path::{Path, PathBuf};

fn req_str<'a>(args: &'a Value, key: &str) -> Result<&'a str, String> {
    args.get(key)
        .and_then(|v| v.as_str())
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .ok_or_else(|| format!("Missing required parameter '{}'", key))
}

fn opt_str<'a>(args: &'a Value, key: &str) -> Option<&'a str> {
    args.get(key)
        .and_then(|v| v.as_str())
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
}

fn resolve_root<'a>(args: &'a Value, fallback_file: Option<&'a str>) -> PathBuf {
    if let Some(r) = opt_str(args, "project_root") {
        return PathBuf::from(r);
    }
    if let Some(f) = fallback_file {
        if let Some(p) = Path::new(f).parent() {
            if !p.as_os_str().is_empty() {
                return p.to_path_buf();
            }
        }
    }
    PathBuf::from(".")
}

fn resolve_out_dir(args: &Value, root: &Path, sub: &str) -> Result<PathBuf, String> {
    let dir = match opt_str(args, "output_dir") {
        Some(custom) => PathBuf::from(custom),
        None => root.join(".arc-ecad").join("exports").join(sub).join(uuid::Uuid::new_v4().to_string()),
    };
    fs::create_dir_all(&dir).map_err(|e| format!("Failed creating output dir {}: {}", dir.display(), e))?;
    Ok(dir)
}

pub async fn export_artifacts(cli_path: &str, args: &Value) -> Result<Value, String> {
    let verified = super::export_gate::verified_export_args(cli_path, args).await?;
    let args = verified.as_ref().unwrap_or(args);
    let target = req_str(args, "target")?.to_lowercase();
    let sch_opt = opt_str(args, "sch_path").or_else(|| opt_str(args, "file"));
    let pcb_opt = opt_str(args, "pcb_path");
    let root = resolve_root(args, pcb_opt.or(sch_opt));

    match target.as_str() {
        "sch_svg" => {
            let sch = sch_opt.ok_or("Missing 'sch_path' for sch_svg export")?;
            let res = render_schematic_svg_with_options(
                cli_path,
                "kicad-cli",
                &root,
                Path::new(sch),
                &[],
                None,
                false,
                false,
                true,
            )
            .await?;
            serde_json::to_value(res).map_err(|e| e.to_string())
        }
        "sch_pdf" => {
            let sch = sch_opt.ok_or("Missing 'sch_path' for sch_pdf export")?;
            let out_dir = resolve_out_dir(args, &root, "sch_pdf")?;
            let stem = Path::new(sch).file_stem().and_then(|s| s.to_str()).unwrap_or("schematic");
            let out_pdf = out_dir.join(format!("{}.pdf", stem));
            let out_str = out_pdf.to_string_lossy().to_string();
            let res = run_kicad_cli(
                cli_path,
                &["sch", "export", "pdf", "--output", &out_str, sch],
                Path::new(sch).parent(),
                90,
            )
            .await?;
            if res.exit_code != 0 || !out_pdf.is_file() {
                return Err(format!("kicad-cli sch export pdf failed ({}): {}", res.exit_code, res.stderr));
            }
            Ok(json!({ "target": "sch_pdf", "artifact_paths": [out_str] }))
        }
        "netlist" => {
            let sch = sch_opt.ok_or("Missing 'sch_path' for netlist export")?;
            let out_dir = resolve_out_dir(args, &root, "netlist")?;
            let out_xml = out_dir.join("netlist.xml");
            let data = extract_netlist(cli_path, Path::new(sch), &out_xml).await?;
            Ok(json!({
                "target": "netlist",
                "artifact_paths": [out_xml.to_string_lossy()],
                "component_count": data.components.len(),
                "net_count": data.nets.len(),
            }))
        }
        "pcb_svg" => {
            let pcb = pcb_opt.ok_or("Missing 'pcb_path' for pcb_svg export")?;
            let layers: Vec<String> = args
                .get("layers")
                .and_then(|v| v.as_array())
                .map(|arr| arr.iter().filter_map(|x| x.as_str().map(String::from)).collect())
                .unwrap_or_default();
            let res = render_pcb_2d_svg_with_options(
                cli_path,
                "kicad-cli",
                &root,
                Path::new(pcb),
                &layers,
                false,
                None,
                true,
            )
            .await?;
            serde_json::to_value(res).map_err(|e| e.to_string())
        }
        "pcb_glb" => {
            let pcb = pcb_opt.ok_or("Missing 'pcb_path' for pcb_glb export")?;
            let res = render_pcb_glb_with_options(cli_path, "kicad-cli", &root, Path::new(pcb), true).await?;
            serde_json::to_value(res).map_err(|e| e.to_string())
        }
        "step" => {
            let pcb = pcb_opt.ok_or("Missing 'pcb_path' for step export")?;
            let out_dir = resolve_out_dir(args, &root, "step")?;
            let stem = Path::new(pcb).file_stem().and_then(|s| s.to_str()).unwrap_or("board");
            let out_step = out_dir.join(format!("{}.step", stem));
            let out_str = out_step.to_string_lossy().to_string();
            let res = run_kicad_cli(
                cli_path,
                &["pcb", "export", "step", "--output", &out_str, "--subst-models", pcb],
                Path::new(pcb).parent(),
                120,
            )
            .await?;
            if res.exit_code != 0 || !out_step.is_file() {
                return Err(format!("kicad-cli pcb export step failed ({}): {}", res.exit_code, res.stderr));
            }
            Ok(json!({ "target": "step", "artifact_paths": [out_str] }))
        }
        "bom_csv" => {
            let sch = sch_opt.ok_or("Missing 'sch_path' for bom_csv export")?;
            let out_dir = resolve_out_dir(args, &root, "bom")?;
            let out_csv = out_dir.join("bom.csv");
            let out_str = out_csv.to_string_lossy().to_string();
            let res = run_kicad_cli(
                cli_path,
                &["sch", "export", "bom", "--output", &out_str, sch],
                Path::new(sch).parent(),
                60,
            )
            .await?;
            if res.exit_code != 0 || !out_csv.is_file() {
                return Err(format!("kicad-cli sch export bom failed ({}): {}", res.exit_code, res.stderr));
            }
            Ok(json!({ "target": "bom_csv", "artifact_paths": [out_str] }))
        }
        "pos_csv" => {
            let pcb = pcb_opt.ok_or("Missing 'pcb_path' for pos_csv export")?;
            let out_dir = resolve_out_dir(args, &root, "pos")?;
            let out_csv = out_dir.join("positions.csv");
            let out_str = out_csv.to_string_lossy().to_string();
            let res = run_kicad_cli(
                cli_path,
                &["pcb", "export", "pos", "--output", &out_str, "--format", "csv", "--units", "mm", pcb],
                Path::new(pcb).parent(),
                60,
            )
            .await?;
            if res.exit_code != 0 || !out_csv.is_file() {
                return Err(format!("kicad-cli pcb export pos failed ({}): {}", res.exit_code, res.stderr));
            }
            Ok(json!({ "target": "pos_csv", "artifact_paths": [out_str] }))
        }
        "gerbers" => {
            let pcb = pcb_opt.ok_or("Missing 'pcb_path' for gerbers export")?;
            let out_dir = resolve_out_dir(args, &root, "gerbers")?;
            let mut cli_args = vec![
                "pcb".to_string(),
                "export".to_string(),
                "gerbers".to_string(),
                "--output".to_string(),
                out_dir.to_string_lossy().to_string(),
            ];
            let layers: Vec<String> = args.get("layers").and_then(Value::as_array)
                .map(|arr| arr.iter().filter_map(Value::as_str).map(String::from).collect())
                .filter(|layers: &Vec<String>| !layers.is_empty())
                .unwrap_or_else(|| super::project::parse_pcb_layers(Path::new(pcb)).into_iter()
                    .map(|layer| layer.canonical_name)
                    .filter(|name| name.ends_with(".Cu") || matches!(name.as_str(),
                        "F.Mask" | "B.Mask" | "F.Paste" | "B.Paste" | "F.SilkS" | "B.SilkS" | "F.Silkscreen" | "B.Silkscreen" | "Edge.Cuts"))
                    .collect());
            cli_args.push("--layers".to_string());
            cli_args.push(layers.join(","));
            cli_args.push(pcb.to_string());
            let res = run_kicad_cli_owned(cli_path, &cli_args, Path::new(pcb).parent(), 90).await?;
            if res.exit_code != 0 {
                return Err(format!("kicad-cli pcb export gerbers failed ({}): {}", res.exit_code, res.stderr));
            }
            let files: Vec<String> = fs::read_dir(&out_dir)
                .into_iter()
                .flatten()
                .flatten()
                .filter(|e| e.path().is_file())
                .map(|e| e.path().to_string_lossy().to_string())
                .collect();
            Ok(json!({ "target": "gerbers", "output_dir": out_dir.to_string_lossy(), "artifact_paths": files }))
        }
        "drill" => {
            let pcb = pcb_opt.ok_or("Missing 'pcb_path' for drill export")?;
            let out_dir = resolve_out_dir(args, &root, "gerbers")?;
            let out_str = format!("{}/", out_dir.to_string_lossy().trim_end_matches(['/', '\\']));
            let res = run_kicad_cli(
                cli_path,
                &["pcb", "export", "drill", "--output", &out_str, "--format", "excellon", "--map-format", "gerberx2", pcb],
                Path::new(pcb).parent(),
                90,
            )
            .await?;
            if res.exit_code != 0 {
                return Err(format!("kicad-cli pcb export drill failed ({}): {}", res.exit_code, res.stderr));
            }
            let files: Vec<String> = fs::read_dir(&out_dir)
                .into_iter()
                .flatten()
                .flatten()
                .filter(|e| e.path().is_file())
                .map(|e| e.path().to_string_lossy().to_string())
                .collect();
            Ok(json!({ "target": "drill", "output_dir": out_dir.to_string_lossy(), "artifact_paths": files }))
        }
        other => Err(format!("Unsupported export target '{}'", other)),
    }
}

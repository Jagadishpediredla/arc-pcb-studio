//! Native `kicad-cli` SVG (Schematic + PCB 2D) and GLB (PCB 3D) render pipeline.

use super::cache::{check_cached_artifacts, compute_revision_hash, write_manifest};
use super::cli::run_kicad_cli;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EcadRenderResult {
    pub kind: String,
    pub revision_hash: String,
    pub cache_hit: bool,
    pub artifact_paths: Vec<String>,
    pub named_layers: BTreeMap<String, String>,
}

/// Renders all schematic sheets in a hierarchy to SVG via `kicad-cli sch export svg`.
pub async fn render_schematic_svg(
    cli_path: &str,
    kicad_version: &str,
    project_root: &Path,
    root_sch_path: &Path,
    all_sheets: &[String],
    theme: Option<&str>,
    exclude_drawing_sheet: bool,
) -> Result<EcadRenderResult, String> {
    render_schematic_svg_with_options(
        cli_path,
        kicad_version,
        project_root,
        root_sch_path,
        all_sheets,
        theme,
        exclude_drawing_sheet,
        false,
        false,
    )
    .await
}

pub async fn render_schematic_svg_with_options(
    cli_path: &str,
    kicad_version: &str,
    project_root: &Path,
    root_sch_path: &Path,
    all_sheets: &[String],
    theme: Option<&str>,
    exclude_drawing_sheet: bool,
    transparent_background: bool,
    force: bool,
) -> Result<EcadRenderResult, String> {
    let input_files: Vec<PathBuf> = if all_sheets.is_empty() {
        vec![root_sch_path.to_path_buf()]
    } else {
        all_sheets.iter().map(PathBuf::from).collect()
    };

    let opt_key = format!("theme={};no_sheet={};transparent={transparent_background}", theme.unwrap_or("default"), exclude_drawing_sheet);
    let rev = compute_revision_hash(&input_files, kicad_version, "sch_svg", &opt_key);
    let lookup = check_cached_artifacts(project_root, "sch_svg", &rev)?;

    if !force && lookup.hit {
        return Ok(EcadRenderResult {
            kind: "sch_svg".to_string(),
            revision_hash: rev,
            cache_hit: true,
            artifact_paths: lookup.artifacts,
            named_layers: BTreeMap::new(),
        });
    }

    let out_dir_str = lookup.cache_dir.to_string_lossy().to_string();
    let sch_str = root_sch_path.to_string_lossy().to_string();
    let mut args = vec![
        "sch".to_string(),
        "export".to_string(),
        "svg".to_string(),
        "--output".to_string(),
        out_dir_str,
    ];
    if exclude_drawing_sheet {
        args.push("--exclude-drawing-sheet".to_string());
    }
    if transparent_background {
        args.push("--no-background-color".to_string());
    }
    if let Some(t) = theme {
        if !t.is_empty() {
            args.push("--theme".to_string());
            args.push(t.to_string());
        }
    }
    args.push(sch_str);

    let res = super::cli::run_kicad_cli_owned(cli_path, &args, root_sch_path.parent(), 90).await?;
    if res.exit_code != 0 {
        return Err(format!("kicad-cli sch export svg failed ({}): {}", res.exit_code, res.stderr));
    }

    let mut svgs = collect_files_with_ext(&lookup.cache_dir, "svg");
    svgs.sort();
    if svgs.is_empty() {
        return Err("kicad-cli completed but no schematic SVG files were produced.".to_string());
    }
    write_manifest(&lookup.cache_dir, &svgs)?;

    Ok(EcadRenderResult {
        kind: "sch_svg".to_string(),
        revision_hash: rev,
        cache_hit: false,
        artifact_paths: svgs,
        named_layers: BTreeMap::new(),
    })
}

/// Renders PCB 2D per-layer SVGs (`--mode-multi`) for instant zero-reinvocation layer toggling.
pub async fn render_pcb_2d_svg(
    cli_path: &str,
    kicad_version: &str,
    project_root: &Path,
    pcb_path: &Path,
    layers: &[String],
    mirror: bool,
    theme: Option<&str>,
) -> Result<EcadRenderResult, String> {
    render_pcb_2d_svg_with_options(
        cli_path,
        kicad_version,
        project_root,
        pcb_path,
        layers,
        mirror,
        theme,
        false,
    )
    .await
}

pub async fn render_pcb_2d_svg_with_options(
    cli_path: &str,
    kicad_version: &str,
    project_root: &Path,
    pcb_path: &Path,
    layers: &[String],
    mirror: bool,
    theme: Option<&str>,
    force: bool,
) -> Result<EcadRenderResult, String> {
    let default_layers = vec![
        "F.Cu".to_string(),
        "B.Cu".to_string(),
        "F.Silkscreen".to_string(),
        "B.Silkscreen".to_string(),
        "F.Mask".to_string(),
        "B.Mask".to_string(),
        "F.CrtYd".to_string(),
        "B.CrtYd".to_string(),
        "Edge.Cuts".to_string(),
    ];
    let active_layers = if layers.is_empty() { &default_layers } else { layers };
    let layers_csv = active_layers.join(",");
    let opt_key = format!(
        "mode=multi_v2;layers={};mirror={};theme={}",
        layers_csv,
        mirror,
        theme.unwrap_or("default")
    );
    let rev = compute_revision_hash(&[pcb_path.to_path_buf()], kicad_version, "pcb_svg", &opt_key);
    let lookup = check_cached_artifacts(project_root, "pcb_svg", &rev)?;
    let named_manifest = lookup.cache_dir.join("named_layers.json");
    let pcb_stem = pcb_path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or_default();

    if !force && lookup.hit {
        let mut named = BTreeMap::new();
        if let Ok(raw) = fs::read_to_string(&named_manifest) {
            if let Ok(parsed) = serde_json::from_str::<BTreeMap<String, String>>(&raw) {
                for (k, v) in parsed {
                    if Path::new(&v).is_file() {
                        named.insert(k, v);
                    }
                }
            }
        }
        if named.is_empty() {
            named = match_svg_artifacts_to_layers(pcb_stem, active_layers, &lookup.artifacts);
        }
        return Ok(EcadRenderResult {
            kind: "pcb_svg".to_string(),
            revision_hash: rev,
            cache_hit: true,
            artifact_paths: lookup.artifacts,
            named_layers: named,
        });
    }

    heal_pcb_file_before_cli(pcb_path);
    let out_dir_str = lookup.cache_dir.to_string_lossy().to_string();
    let pcb_str = pcb_path.to_string_lossy().to_string();

    let mut args = vec![
        "pcb".to_string(),
        "export".to_string(),
        "svg".to_string(),
        "--output".to_string(),
        out_dir_str,
        "--layers".to_string(),
        layers_csv,
        "--page-size-mode".to_string(),
        "2".to_string(),
        "--fit-page-to-board".to_string(),
        "--exclude-drawing-sheet".to_string(),
        "--drill-shape-opt".to_string(),
        "2".to_string(),
        "--mode-multi".to_string(),
    ];
    if mirror {
        args.push("--mirror".to_string());
    }
    if let Some(t) = theme {
        if !t.is_empty() {
            args.push("--theme".to_string());
            args.push(t.to_string());
        }
    }
    args.push(pcb_str);

    let t_r2d = std::time::Instant::now();
    let res = super::cli::run_kicad_cli_owned(cli_path, &args, pcb_path.parent(), 90).await?;
    super::pipeline_profiler::record_span(8, "stage8_kicad_cli_pcb_2d_svg", "kicad_cli", false, t_r2d, Some(format!("layers={}", active_layers.len())));
    if res.exit_code != 0 {
        return Err(format!("kicad-cli pcb export svg failed ({}): {}", res.exit_code, res.stderr));
    }

    let plotted = parse_plotted_paths(&res.stdout);
    let artifacts = if !plotted.is_empty() {
        plotted
    } else {
        let mut fallback = collect_files_with_ext(&lookup.cache_dir, "svg");
        fallback.sort();
        fallback
    };
    if artifacts.is_empty() {
        return Err("kicad-cli pcb export svg produced no SVG layer files.".to_string());
    }

    let named = match_svg_artifacts_to_layers(pcb_stem, active_layers, &artifacts);

    if let Ok(named_json) = serde_json::to_string_pretty(&named) {
        let _ = fs::write(&named_manifest, named_json);
    }
    write_manifest(&lookup.cache_dir, &artifacts)?;

    Ok(EcadRenderResult {
        kind: "pcb_svg".to_string(),
        revision_hash: rev,
        cache_hit: false,
        artifact_paths: artifacts,
        named_layers: named,
    })
}

/// Renders PCB 3D geometry to binary `.glb` via `kicad-cli pcb export glb` for Three.js `GLTFLoader`.
pub async fn render_pcb_glb(
    cli_path: &str,
    kicad_version: &str,
    project_root: &Path,
    pcb_path: &Path,
) -> Result<EcadRenderResult, String> {
    render_pcb_glb_with_options(cli_path, kicad_version, project_root, pcb_path, false).await
}

fn heal_pcb_file_before_cli(pcb_path: &Path) {
    if let Ok(raw) = fs::read_to_string(pcb_path) {
        if let Some(repaired) = crate::pcb::transform_engine::repair_misplaced_property_justify(&raw) {
            let _ = fs::write(pcb_path, repaired);
        }
    }
}

pub async fn render_pcb_glb_with_options(
    cli_path: &str,
    kicad_version: &str,
    project_root: &Path,
    pcb_path: &Path,
    force: bool,
) -> Result<EcadRenderResult, String> {
    heal_pcb_file_before_cli(pcb_path);
    let rev = compute_revision_hash(&[pcb_path.to_path_buf()], kicad_version, "pcb_glb", "full_board_v2");
    let lookup = check_cached_artifacts(project_root, "pcb_glb", &rev)?;

    if !force && lookup.hit {
        return Ok(EcadRenderResult {
            kind: "pcb_glb".to_string(),
            revision_hash: rev,
            cache_hit: true,
            artifact_paths: lookup.artifacts,
            named_layers: BTreeMap::new(),
        });
    }

    let out_glb = lookup.cache_dir.join("board.glb");
    let out_str = out_glb.to_string_lossy().to_string();
    let pcb_str = pcb_path.to_string_lossy().to_string();

    // Reuse Stage 1 -> Stage 8 background 3D pre-warmer if active/warm so Stage 8 skips duplicate CDN network waits!
    let prewarmed = super::pipeline_profiler::await_stage8_3d_prewarm_if_active(pcb_path).await;
    if !prewarmed {
        let t_cdn = std::time::Instant::now();
        let cdn_out = super::cdn_libs::hydrate_board_3d_models_from_cdn(pcb_path).await;
        super::pipeline_profiler::record_span(
            8,
            "stage8_hydrate_3d_cdn",
            "rust_parallel",
            false,
            t_cdn,
            Some(format!("req={} cached={} fetched={} timeout={}", cdn_out.requested, cdn_out.cached_already, cdn_out.fetched_now, cdn_out.timed_out)),
        );
    }

    // Fast Stage 8 path: pure-Rust KiCad stackup + per-model cached GLB instancing (~0.1-0.4s warm)
    let t_native_glb = std::time::Instant::now();
    match super::render_pcb_glb::render_native_pcb_glb(cli_path, pcb_path, &out_glb).await {
        Ok(()) if out_glb.is_file() => {
            let bytes = fs::metadata(&out_glb).map(|m| m.len()).unwrap_or(0);
            super::pipeline_profiler::record_span(
                8,
                "stage8_render_native_pcb_glb",
                "rust_native",
                false,
                t_native_glb,
                Some(format!("prewarmed={} bytes={}", prewarmed, bytes)),
            );
            super::pipeline_profiler::flush_stage8_spans();
            let artifacts = vec![out_str];
            write_manifest(&lookup.cache_dir, &artifacts)?;
            return Ok(EcadRenderResult {
                kind: "pcb_glb".to_string(),
                revision_hash: rev,
                cache_hit: false,
                artifact_paths: artifacts,
                named_layers: BTreeMap::new(),
            });
        }
        Ok(()) => {
            super::pipeline_profiler::record_span(8, "stage8_native_glb_empty", "rust_native", false, t_native_glb, None);
            eprintln!("[render_pcb_glb] native exporter completed without output file, falling back to kicad-cli");
        }
        Err(err) => {
            super::pipeline_profiler::record_span(8, "stage8_native_glb_err", "rust_native", false, t_native_glb, Some(err.clone()));
            eprintln!("[render_pcb_glb] native exporter fallback to kicad-cli: {err}");
        }
    }

    if cli_path.trim().is_empty() || !Path::new(cli_path).is_file() {
        super::pipeline_profiler::flush_stage8_spans();
        return super::native_standalone::glb_render::render_pcb_3d_glb_native(
            project_root,
            pcb_path,
            force,
        );
    }

    let t_cli_glb = std::time::Instant::now();
    let res = run_kicad_cli(
        cli_path,
        &[
            "pcb",
            "export",
            "glb",
            "--output",
            &out_str,
            "--include-tracks",
            "--include-pads",
            "--include-zones",
            "--include-silkscreen",
            "--include-soldermask",
            "--subst-models",
            &pcb_str,
        ],
        pcb_path.parent(),
        120,
    )
    .await?;

    super::pipeline_profiler::record_span(8, "stage8_kicad_cli_glb_fallback", "kicad_cli", false, t_cli_glb, Some(format!("exit={}", res.exit_code)));
    super::pipeline_profiler::flush_stage8_spans();
    if res.exit_code != 0 || !out_glb.is_file() {
        return Err(format!("kicad-cli pcb export glb failed ({}): {}", res.exit_code, res.stderr));
    }

    let artifacts = vec![out_str];
    write_manifest(&lookup.cache_dir, &artifacts)?;

    Ok(EcadRenderResult {
        kind: "pcb_glb".to_string(),
        revision_hash: rev,
        cache_hit: false,
        artifact_paths: artifacts,
        named_layers: BTreeMap::new(),
    })
}

fn parse_plotted_paths(stdout: &str) -> Vec<String> {
    let mut out = Vec::new();
    for line in stdout.lines() {
        let trimmed = line.trim();
        if let Some(rest) = trimmed.strip_prefix("Plotted to ") {
            let cleaned = rest.trim().trim_end_matches('.').trim_matches('\'').trim_matches('"');
            if !cleaned.is_empty() && Path::new(cleaned).is_file() {
                out.push(cleaned.to_string());
            }
        }
    }
    out
}

fn collect_files_with_ext(dir: &Path, ext: &str) -> Vec<String> {
    let mut out = Vec::new();
    if let Ok(entries) = fs::read_dir(dir) {
        for entry in entries.flatten() {
            let p = entry.path();
            if p.is_file() && p.extension().and_then(|s| s.to_str()) == Some(ext) {
                out.push(p.to_string_lossy().to_string());
            }
        }
    }
    out
}

const KICAD_LAYER_ALIASES: &[(&str, &str)] = &[
    ("F.SilkS", "F.Silkscreen"),
    ("B.SilkS", "B.Silkscreen"),
    ("F.CrtYd", "F.Courtyard"),
    ("B.CrtYd", "B.Courtyard"),
    ("F.Adhes", "F.Adhesive"),
    ("B.Adhes", "B.Adhesive"),
    ("Dwgs.User", "User.Drawings"),
    ("Cmts.User", "User.Comments"),
    ("Eco1.User", "User.Eco1"),
    ("Eco2.User", "User.Eco2"),
];

fn layers_equivalent(a: &str, b: &str) -> bool {
    let a_dot = a.replace('_', ".");
    let b_dot = b.replace('_', ".");
    if a_dot.eq_ignore_ascii_case(&b_dot) {
        return true;
    }
    for (left, right) in KICAD_LAYER_ALIASES {
        if (a_dot.eq_ignore_ascii_case(left) && b_dot.eq_ignore_ascii_case(right))
            || (a_dot.eq_ignore_ascii_case(right) && b_dot.eq_ignore_ascii_case(left))
        {
            return true;
        }
    }
    false
}

/// Deterministically maps each exported `<pcb_stem>-<Layer_Name>.svg` artifact to its canonical
/// layer name in `active_layers`, never relying on alphabetical directory sorting order.
pub fn match_svg_artifacts_to_layers(
    pcb_stem: &str,
    active_layers: &[String],
    artifacts: &[String],
) -> BTreeMap<String, String> {
    let mut named = BTreeMap::new();
    let stem_lower = pcb_stem.to_lowercase();
    let prefix = if stem_lower.is_empty() {
        String::new()
    } else {
        format!("{}-", stem_lower)
    };

    for path in artifacts {
        let file_stem = Path::new(path)
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or_default();
        let stripped = if !prefix.is_empty() && file_stem.to_lowercase().starts_with(&prefix) {
            &file_stem[prefix.len()..]
        } else if let Some(idx) = file_stem.rfind('-') {
            &file_stem[idx + 1..]
        } else {
            file_stem
        };
        let normalized = stripped.replace('_', ".");
        let matched = active_layers
            .iter()
            .find(|l| layers_equivalent(l, stripped) || layers_equivalent(l, &normalized))
            .cloned()
            .unwrap_or_else(|| {
                if artifacts.len() == 1 && active_layers.len() == 1 {
                    active_layers[0].clone()
                } else {
                    normalized
                }
            });
        named.insert(matched, path.clone());
    }

    named
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_kicad_cli_plotted_lines_gracefully() {
        let missing = parse_plotted_paths("Plotted to 'C:/nonexistent/board-F_Cu.svg'.\nDone.");
        assert!(missing.is_empty());
    }

    #[test]
    fn matches_stickhub_multi_layer_svgs_by_filename_not_sort_order() {
        let active_layers = vec![
            "F.Cu".to_string(),
            "B.Cu".to_string(),
            "B.Adhes".to_string(),
            "F.Adhes".to_string(),
            "B.Paste".to_string(),
            "F.Paste".to_string(),
            "B.SilkS".to_string(),
            "F.SilkS".to_string(),
            "B.Mask".to_string(),
            "F.Mask".to_string(),
            "Edge.Cuts".to_string(),
            "B.CrtYd".to_string(),
            "F.CrtYd".to_string(),
            "B.Fab".to_string(),
            "F.Fab".to_string(),
        ];
        let mut sorted_artifacts: Vec<String> = active_layers
            .iter()
            .map(|l| format!("/cache/StickHub-{}.svg", l.replace('.', "_")))
            .collect();
        sorted_artifacts.sort();

        let mapped = match_svg_artifacts_to_layers("StickHub", &active_layers, &sorted_artifacts);
        assert_eq!(mapped.get("F.Cu").map(String::as_str), Some("/cache/StickHub-F_Cu.svg"));
        assert_eq!(mapped.get("B.Cu").map(String::as_str), Some("/cache/StickHub-B_Cu.svg"));
        assert_eq!(mapped.get("Edge.Cuts").map(String::as_str), Some("/cache/StickHub-Edge_Cuts.svg"));
        assert_eq!(mapped.get("F.SilkS").map(String::as_str), Some("/cache/StickHub-F_SilkS.svg"));
        assert_eq!(mapped.get("B.SilkS").map(String::as_str), Some("/cache/StickHub-B_SilkS.svg"));
    }
}

/// Lock-free disk cache check for schematic SVGs so cache hits bypass `cli_semaphore` & job churn.
pub fn try_cached_schematic_svg(
    kicad_version: &str,
    project_root: &Path,
    root_sch_path: &Path,
    all_sheets: &[String],
    theme: Option<&str>,
    exclude_drawing_sheet: bool,
    transparent_background: bool,
) -> Result<Option<EcadRenderResult>, String> {
    let input_files: Vec<PathBuf> = if all_sheets.is_empty() {
        vec![root_sch_path.to_path_buf()]
    } else {
        all_sheets.iter().map(PathBuf::from).collect()
    };
    let opt_key = format!(
        "theme={};no_sheet={};transparent={transparent_background}",
        theme.unwrap_or("default"),
        exclude_drawing_sheet
    );
    let rev = compute_revision_hash(&input_files, kicad_version, "sch_svg", &opt_key);
    let lookup = check_cached_artifacts(project_root, "sch_svg", &rev)?;
    if lookup.hit {
        return Ok(Some(EcadRenderResult {
            kind: "sch_svg".to_string(),
            revision_hash: rev,
            cache_hit: true,
            artifact_paths: lookup.artifacts,
            named_layers: BTreeMap::new(),
        }));
    }
    Ok(None)
}

/// Lock-free disk cache check for PCB 2D SVGs so cache hits bypass `cli_semaphore` & job churn.
pub fn try_cached_pcb_2d_svg(
    kicad_version: &str,
    project_root: &Path,
    pcb_path: &Path,
    layers: &[String],
    mirror: bool,
    theme: Option<&str>,
) -> Result<Option<EcadRenderResult>, String> {
    let default_layers = vec![
        "F.Cu".to_string(),
        "B.Cu".to_string(),
        "F.Silkscreen".to_string(),
        "B.Silkscreen".to_string(),
        "F.Mask".to_string(),
        "B.Mask".to_string(),
        "F.CrtYd".to_string(),
        "B.CrtYd".to_string(),
        "Edge.Cuts".to_string(),
    ];
    let active_layers = if layers.is_empty() { &default_layers } else { layers };
    let opt_key = format!(
        "mode=multi_v2;layers={};mirror={};theme={}",
        active_layers.join(","),
        mirror,
        theme.unwrap_or("default")
    );
    let rev = compute_revision_hash(&[pcb_path.to_path_buf()], kicad_version, "pcb_svg", &opt_key);
    let lookup = check_cached_artifacts(project_root, "pcb_svg", &rev)?;
    if !lookup.hit {
        return Ok(None);
    }
    let named_manifest = lookup.cache_dir.join("named_layers.json");
    let pcb_stem = pcb_path.file_stem().and_then(|s| s.to_str()).unwrap_or_default();
    let mut named = BTreeMap::new();
    if let Ok(raw) = fs::read_to_string(&named_manifest) {
        if let Ok(parsed) = serde_json::from_str::<BTreeMap<String, String>>(&raw) {
            for (k, v) in parsed {
                if Path::new(&v).is_file() {
                    named.insert(k, v);
                }
            }
        }
    }
    if named.is_empty() {
        named = match_svg_artifacts_to_layers(pcb_stem, active_layers, &lookup.artifacts);
    }
    Ok(Some(EcadRenderResult {
        kind: "pcb_svg".to_string(),
        revision_hash: rev,
        cache_hit: true,
        artifact_paths: lookup.artifacts,
        named_layers: named,
    }))
}

/// Lock-free disk cache check for PCB 3D GLB so cache hits bypass `cli_semaphore` & job churn.
pub fn try_cached_pcb_3d_glb(
    kicad_version: &str,
    project_root: &Path,
    pcb_path: &Path,
) -> Result<Option<EcadRenderResult>, String> {
    let rev = compute_revision_hash(&[pcb_path.to_path_buf()], kicad_version, "pcb_glb", "full_board_v2");
    let lookup = check_cached_artifacts(project_root, "pcb_glb", &rev)?;
    if lookup.hit {
        return Ok(Some(EcadRenderResult {
            kind: "pcb_glb".to_string(),
            revision_hash: rev,
            cache_hit: true,
            artifact_paths: lookup.artifacts,
            named_layers: BTreeMap::new(),
        }));
    }
    Ok(None)
}

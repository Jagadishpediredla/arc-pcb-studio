//! Pure-Rust standalone `pcb.json` (`arc-pcb-v1`) linter and sync engine for ARC Circuit.
//! Mirrors `ecad::pcb_json::lint_and_sync_pcb_json` while guaranteeing zero fallback to
//! KiCad Python `pcbnew` for `set_board_size`, footprint transforms, or copper pours.

use crate::ecad::native_standalone::fab_export::export_fabrication_package_native;
use crate::ecad::native_standalone::glb_render::render_pcb_3d_glb_native;
use crate::ecad::native_standalone::netlist_erc::extract_netlist_native;
use crate::ecad::native_standalone::svg_render::{render_pcb_2d_svg_native, render_schematic_svg_native};

use crate::ecad::incremental_router::rescue_unrouted_airwires_on_board_file;
use crate::ecad::mcp_pcb::pcb_edit;
use crate::pcb::sexpr::parse_sexpr;
use crate::pcb::validator_connectivity::IndependentConnectivityValidator;
use crate::ecad::mcp_pcb_production::execute_production_pcb_action;
use crate::ecad::pcb_json::schema::{PcbJsonDoc, PcbJsonSyncResult};
use crate::ecad::pcb_json::{decompile_pcb_to_pcb_json_with_router, lint_pcb_json};
use crate::pcb::transform_engine::{
    apply_atomic_footprint_transforms_to_pcb_text, FootprintTransformRequest,
};
use crate::studio_pcb_ops::{
    atomic_write_text, load_board, normalize_side, set_board_size_native,
};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};

pub fn sync_pcb_json_standalone(
    json_path: &Path,
    auto_place: bool,
    autoroute: bool,
    run_verify: bool,
) -> Result<PcbJsonSyncResult, String> {
    let raw_json = fs::read_to_string(json_path)
        .map_err(|e| format!("Failed reading pcb.json '{}': {e}", json_path.display()))?;
    let doc: PcbJsonDoc =
        serde_json::from_str(&raw_json).map_err(|e| format!("Invalid pcb.json syntax: {e}"))?;
    let dir = json_path.parent().unwrap_or_else(|| Path::new("."));
    let pcb_path: PathBuf = doc
        .pcb_file
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .map(|f| dir.join(f))
        .unwrap_or_else(|| dir.join(format!("{}.kicad_pcb", doc.project)));
    let sch_path: PathBuf = doc
        .sch_file
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .map(|f| dir.join(f))
        .unwrap_or_else(|| pcb_path.with_extension("kicad_sch"));

    let existing_board = if pcb_path.is_file() {
        load_board(&pcb_path).ok().map(|(_, b)| b)
    } else {
        None
    };

    let (errors, warnings) = lint_pcb_json(&doc, existing_board.as_ref());
    if !errors.is_empty() {
        return Ok(PcbJsonSyncResult {
            status: "LINT_FAILED".into(),
            json_path: json_path.to_string_lossy().into_owned(),
            pcb_path: pcb_path.to_string_lossy().into_owned(),
            errors,
            warnings,
            applied_moves: 0,
            board_resized: false,
            auto_placed: false,
            autorouted: false,
            router_engine: None,
            unrouted_nets: None,
            lamina_check: None,
            stats: doc.stats,
        });
    }

    if !pcb_path.is_file() {
        pcb_edit(
            &pcb_path,
            "create_board",
            &json!({
                "width_mm": doc.board.width_mm,
                "height_mm": doc.board.height_mm,
                "corner_radius_mm": doc.board.corner_radius_mm,
            }),
        )?;
        if sch_path.is_file() {
            let _ = pcb_edit(
                &pcb_path,
                "sync_from_schematic",
                &json!({
                    "sch_path": sch_path.to_string_lossy(),
                    "skip_erc": true,
                    "use_kicad_json": true,
                    "replace_changed_footprints": true,
                }),
            );
        }
    }

    let mut board_resized = false;
    if let Some(ref b) = existing_board {
        if (b.board_width_mm() - doc.board.width_mm).abs() > 0.05
            || (b.board_height_mm() - doc.board.height_mm).abs() > 0.05
        {
            set_board_size_native(
                &pcb_path,
                &json!({
                    "width_mm": doc.board.width_mm,
                    "height_mm": doc.board.height_mm,
                    "corner_radius_mm": doc.board.corner_radius_mm,
                }),
            )?;
            board_resized = true;
        }
    }

    let (raw_after, current_board) = load_board(&pcb_path)?;
    let current_map: BTreeMap<String, (f64, f64, f64, String)> = current_board
        .footprints
        .iter()
        .map(|fp| {
            (
                fp.reference.clone(),
                (fp.x, fp.y, fp.kicad_ccw_rotation_deg(), fp.layer.clone()),
            )
        })
        .collect();

    let mut reqs: Vec<FootprintTransformRequest> = Vec::new();
    let mut moved_refs: Vec<String> = Vec::new();
    for c in &doc.components {
        let changed = match current_map.get(&c.reference) {
            Some((cx, cy, crot, clayer)) => {
                (cx - c.x).abs() > 0.01
                    || (cy - c.y).abs() > 0.01
                    || (crot - c.rot).abs() > 0.1
                    || clayer != &c.layer
            }
            None => false,
        };
        if changed {
            moved_refs.push(c.reference.clone());
            reqs.push(FootprintTransformRequest {
                reference: c.reference.clone(),
                x: c.x,
                y: c.y,
                rotation: c.rot,
                side: normalize_side(Some(&c.layer)),
            });
        }
    }
    let applied_moves = reqs.len();
    if !reqs.is_empty() {
        let (patched, _, _, _, _, _) =
            apply_atomic_footprint_transforms_to_pcb_text(&raw_after, &reqs, false);
        atomic_write_text(&pcb_path, &patched)?;
    }

    let mut auto_placed = false;
    if auto_place {
        let _ = pcb_edit(
            &pcb_path,
            "auto_place_board",
            &json!({
                "side_mode": doc.routing.side_mode,
                "density_mode": doc.routing.density_mode,
                "edge_margin_mm": doc.rules.edge_margin_mm,
                "courtyard_gap_mm": doc.rules.courtyard_gap_mm,
                "grid_step_mm": 0.5,
                "anneal_seeds": doc.routing.anneal_seeds.clamp(1, 16),
                "apply": true,
                "force_apply": true,
            }),
        )?;
        let _ = pcb_edit(&pcb_path, "place_silkscreen_refs", &json!({}));
        auto_placed = true;
    }

    let mut autorouted = false;
    let mut router_engine: Option<String> = None;
    let mut unrouted_nets: Option<u64> = None;
    if autoroute && sch_path.is_file() {
        let had_copper = !current_board.segments.is_empty() || !current_board.vias.is_empty();
        let use_inc = !auto_placed && !board_resized && had_copper;
        let route_res = pcb_edit(
            &pcb_path,
            "autoroute",
            &json!({
                "sch_path": sch_path.to_string_lossy(),
                "engine": doc.routing.engine,
                "incremental": use_inc,
                "moved_refs": moved_refs,
                "max_passes": if use_inc && !moved_refs.is_empty() { 8 } else { doc.routing.max_passes },
                "multi_start": if use_inc && !moved_refs.is_empty() { 1 } else { doc.routing.multi_start },
                "track_width_mm": doc.rules.track_width_mm,
                "power_track_width_mm": doc.rules.power_track_width_mm,
                "clearance_mm": doc.rules.clearance_mm,
                "diff_pairs": doc.rules.diff_pairs,
                "length_groups": doc.rules.length_groups,
                "apply": true,
                "best_effort_apply": true,
            }),
        )?;
        autorouted = route_res.get("applied").and_then(Value::as_bool).unwrap_or(false);
        router_engine = route_res.get("engine").and_then(Value::as_str).map(str::to_string);
        unrouted_nets = route_res.get("unrouted_nets_count").and_then(Value::as_u64);
    }

    if !doc.zones.is_empty() {
        let _ = execute_production_pcb_action(
            &pcb_path,
            "pour_empty_space_gnd_flood",
            &json!({ "apply": true }),
        );
    }

    let lamina_check = if run_verify {
        crate::ecad::native_router::run_lamina_cli_check(&pcb_path, "check").ok()
    } else {
        None
    };

    let refreshed = decompile_pcb_to_pcb_json_with_router(&pcb_path, router_engine.as_deref())?;
    Ok(PcbJsonSyncResult {
        status: "SYNCED".into(),
        json_path: json_path.to_string_lossy().into_owned(),
        pcb_path: pcb_path.to_string_lossy().into_owned(),
        errors,
        warnings,
        applied_moves,
        board_resized,
        auto_placed,
        autorouted,
        router_engine,
        unrouted_nets,
        lamina_check,
        stats: refreshed.stats,
    })
}

pub fn export_artifacts_native(args: &Value) -> Result<Value, String> {
    let target = args.get("target").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()).ok_or("Missing required parameter 'target'")?.to_ascii_lowercase();
    let sch_opt = args.get("sch_path").or_else(|| args.get("file")).and_then(Value::as_str);
    let pcb_opt = args.get("pcb_path").and_then(Value::as_str);
    let root: PathBuf = args
        .get("project_root")
        .and_then(Value::as_str)
        .map(PathBuf::from)
        .or_else(|| pcb_opt.or(sch_opt).and_then(|p| Path::new(p).parent().map(Path::to_path_buf)))
        .unwrap_or_else(|| PathBuf::from("."));

    match target.as_str() {
        "sch_svg" => {
            let sch = sch_opt.ok_or("Missing 'sch_path' for sch_svg export")?;
            let res = render_schematic_svg_native(&root, Path::new(sch), &[], None, false, false, true)?;
            serde_json::to_value(res).map_err(|e| e.to_string())
        }
        "pcb_svg" => {
            let pcb = pcb_opt.ok_or("Missing 'pcb_path' for pcb_svg export")?;
            let layers: Vec<String> = args
                .get("layers")
                .and_then(Value::as_array)
                .map(|arr| arr.iter().filter_map(|v| v.as_str().map(String::from)).collect())
                .unwrap_or_default();
            let res = render_pcb_2d_svg_native(&root, Path::new(pcb), &layers, false, None, true)?;
            serde_json::to_value(res).map_err(|e| e.to_string())
        }
        "pcb_3d" | "glb" | "pcb_glb" => {
            let pcb = pcb_opt.ok_or("Missing 'pcb_path' for pcb_3d export")?;
            let res = render_pcb_3d_glb_native(&root, Path::new(pcb), true)?;
            serde_json::to_value(res).map_err(|e| e.to_string())
        }
        "gerber" | "gerbers" | "drill" | "fab" | "fab_package" | "bom_csv" | "pos_csv" => {
            let pcb = pcb_opt.ok_or("Missing 'pcb_path' for Gerber/fab export")?;
            let out_dir = args.get("output_dir").and_then(Value::as_str).map(PathBuf::from);
            let res = export_fabrication_package_native(
                &root,
                Path::new(pcb),
                sch_opt.map(Path::new),
                out_dir.as_deref(),
            )?;
            serde_json::to_value(res).map_err(|e| e.to_string())
        }
        "netlist" => {
            let sch = sch_opt.ok_or("Missing 'sch_path' for netlist export")?;
            let data = extract_netlist_native(Path::new(sch))?;
            Ok(json!({
                "target": "netlist",
                "component_count": data.components.len(),
                "net_count": data.nets.len(),
                "nets": data.nets,
            }))
        }
        other => Err(format!(
            "Export target '{}' is not supported natively in standalone mode (supported: sch_svg, pcb_svg, pcb_3d, gerber, drill, fab, netlist).",
            other
        )),
    }
}


/// Pure-Rust standalone PCB autorouter for ARC Circuit (zero KiCad Python dependency).
/// Tries upstream `pcb_edit("autoroute")` first when KiCad is present, and seamlessly falls
/// back to ARC's in-process multi-layer adaptive A* router (`rescue_unrouted_airwires_on_board_file`)
/// with independent connectivity verification.
pub fn autoroute_standalone(pcb_path: &Path, params: &Value) -> Result<Value, String> {
    if let Ok(v) = pcb_edit(pcb_path, "autoroute", params) {
        return Ok(v);
    }
    let t0 = std::time::Instant::now();
    let preserve = params.get("preserve_existing_routes").and_then(Value::as_bool).unwrap_or(false);
    let clearance_mm = params.get("clearance_mm").and_then(Value::as_f64).unwrap_or(0.20).clamp(0.15, 0.50);

    if !preserve {
        let raw = fs::read_to_string(pcb_path)
            .map_err(|e| format!("Failed reading '{}': {e}", pcb_path.display()))?;
        let mut ast = parse_sexpr(&raw).map_err(|e| format!("Invalid .kicad_pcb S-expr: {e}"))?;
        if let Some(children) = ast.children_mut() {
            children.retain(|n| !matches!(n.tag_name().unwrap_or(""), "segment" | "arc" | "via"));
        }
        atomic_write_text(pcb_path, &ast.serialize_pretty(0))?;
    }

    let mut total_segs = 0usize;
    let mut total_vias = 0usize;
    let mut routed_nets: Vec<String> = Vec::new();
    for pass in 0..2 {
        let eff_clr = if pass == 0 { clearance_mm } else { (clearance_mm * 0.85).max(0.15) };
        match rescue_unrouted_airwires_on_board_file(pcb_path, pcb_path, eff_clr)? {
            Some(res) => {
                total_segs += res.routed_segments;
                total_vias += res.routed_vias;
                for n in res.routed_nets {
                    if !routed_nets.contains(&n) { routed_nets.push(n); }
                }
            }
            None => break,
        }
    }

    let (_, board) = load_board(pcb_path)?;
    let conn = IndependentConnectivityValidator::validate(&board);
    let unrouted = conn.unrouted_airwires.len();
    let json_path = crate::ecad::pcb_json::schema::pcb_json_path_for_pcb(pcb_path);
    if json_path.exists() {
        let _ = decompile_pcb_to_pcb_json_with_router(pcb_path, Some("rust-standalone-astar"));
    }

    Ok(json!({
        "ok": unrouted == 0,
        "engine": "rust-standalone-astar",
        "pcb_path": pcb_path.to_string_lossy(),
        "routed_segments": total_segs,
        "routed_vias": total_vias,
        "routed_nets": routed_nets,
        "unrouted_airwires": unrouted,
        "total_segments_on_board": board.segments.len(),
        "total_vias_on_board": board.vias.len(),
        "elapsed_ms": t0.elapsed().as_millis() as u64,
    }))
}

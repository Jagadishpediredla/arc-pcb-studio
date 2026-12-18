//! Bidirectional `pcb.json` (`arc-pcb-v1`) engine for AI-native PCB placement, routing, and verification.
//!
//! Workflow:
//! 1. `decompile_pcb_to_pcb_json(&pcb_path)`: extracts board outline, stackup, footprints (x/y/rot/layer/locked),
//!    zones, and schematic-block islands (from sibling `kicad.json`) into a concise, human-editable `pcb.json`.
//!    Preserves any agent-authored `rules`, `diff_pairs`, `length_groups`, `routing`, `islands`, and `locked` flags.
//! 2. `lint_and_sync_pcb_json(&json_path, auto_place, autoroute, run_verify)`: validates `pcb.json`, applies board
//!    resizing, explicit/locked component coordinates, and copper zones; optionally executes ARC's parallelized
//!    8-seed Rust SA+OBB placer, runs embedded in-process Rust `fastroute` autorouting
//!    with diff-pair & length-matching constraints, and verifies via Rust S-expr/OBB linter + `lamina check`.

pub mod schema;

use crate::pcb::model::PcbBoard;
use crate::pcb::sexpr::parse_sexpr;
use crate::pcb::sexpr_linter::lint_raw_and_semantic_pcb;
use schema::*;
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};

fn round3(v: f64) -> f64 {
    (v * 1000.0).round() / 1000.0
}

fn load_board_from_disk(pcb_path: &Path) -> Result<(String, PcbBoard), String> {
    let raw = fs::read_to_string(pcb_path)
        .map_err(|e| format!("Failed reading .kicad_pcb '{}': {}", pcb_path.display(), e))?;
    let ast = parse_sexpr(&raw)?;
    let board = PcbBoard::from_ast(&ast)?;
    Ok((raw, board))
}

/// Seed semantic placement islands directly from sibling `kicad.json` functional blocks when available.
fn load_default_islands_from_kicad_json(project_dir: &Path) -> Vec<PcbIslandSpec> {
    let kj_path = project_dir.join(super::kicad_json::schema::KICAD_JSON_FILENAME);
    let Ok(raw) = fs::read_to_string(&kj_path) else {
        return Vec::new();
    };
    let Ok(kj) = serde_json::from_str::<super::kicad_json::schema::KicadJsonDoc>(&raw) else {
        return Vec::new();
    };
    let mut islands = Vec::new();
    for b in &kj.blocks {
        let refs: Vec<String> = b.components.iter().map(|c| c.reference.clone()).collect();
        if !refs.is_empty() {
            islands.push(PcbIslandSpec {
                id: b.id.clone(),
                title: if b.title.is_empty() { None } else { Some(b.title.clone()) },
                edge: None,
                refs,
            });
        }
    }
    for s in &kj.sheets {
        for b in &s.blocks {
            let refs: Vec<String> = b.components.iter().map(|c| c.reference.clone()).collect();
            if !refs.is_empty() {
                islands.push(PcbIslandSpec {
                    id: format!("{}_{}", s.sheet_id, b.id),
                    title: if b.title.is_empty() { Some(s.title.clone()) } else { Some(b.title.clone()) },
                    edge: None,
                    refs,
                });
            }
        }
    }
    islands
}

/// Decompile a `.kicad_pcb` board into a clean, agent-editable sibling `pcb.json`,
/// preserving existing user/agent constraints (`rules`, `routing`, `islands`, `locked`) if `pcb.json` already exists.
pub fn decompile_pcb_to_pcb_json(pcb_path: &Path) -> Result<PcbJsonDoc, String> {
    decompile_pcb_to_pcb_json_with_router(pcb_path, None)
}

pub fn decompile_pcb_to_pcb_json_with_router(
    pcb_path: &Path,
    router_engine: Option<&str>,
) -> Result<PcbJsonDoc, String> {
    let (raw, board) = load_board_from_disk(pcb_path)?;
    decompile_pcb_to_pcb_json_with_board(pcb_path, &raw, &board, router_engine)
}

pub fn decompile_pcb_to_pcb_json_with_board(
    pcb_path: &Path,
    raw: &str,
    board: &PcbBoard,
    router_engine: Option<&str>,
) -> Result<PcbJsonDoc, String> {
    let lint = lint_raw_and_semantic_pcb(raw, board);
    let json_path = pcb_json_path_for_pcb(pcb_path);
    let project_dir = pcb_path.parent().unwrap_or_else(|| Path::new("."));

    let existing: Option<PcbJsonDoc> = fs::read_to_string(&json_path)
        .ok()
        .and_then(|s| serde_json::from_str::<PcbJsonDoc>(&s).ok());

    let stem = pcb_path
        .file_stem()
        .and_then(|s| s.to_str())
        .filter(|s| !s.is_empty())
        .unwrap_or("board")
        .to_string();
    let pcb_filename = pcb_path
        .file_name()
        .and_then(|s| s.to_str())
        .map(str::to_string);
    let sibling_sch = pcb_path.with_extension("kicad_sch");
    let sch_filename = if sibling_sch.is_file() {
        sibling_sch.file_name().and_then(|s| s.to_str()).map(str::to_string)
    } else {
        existing.as_ref().and_then(|e| e.sch_file.clone())
    };

    let copper_layers = board
        .layers
        .iter()
        .filter(|l| l.canonical_name.ends_with(".Cu"))
        .count()
        .max(2) as u32;

    let mut rules = existing.as_ref().map(|e| e.rules.clone()).unwrap_or_default();
    let routing = existing.as_ref().map(|e| e.routing.clone()).unwrap_or_default();
    let islands = existing
        .as_ref()
        .filter(|e| !e.islands.is_empty())
        .map(|e| e.islands.clone())
        .unwrap_or_else(|| load_default_islands_from_kicad_json(project_dir));

    let mut ref_to_island: HashMap<String, String> = HashMap::new();
    for isl in &islands {
        for r in &isl.refs {
            ref_to_island.insert(r.clone(), isl.id.clone());
        }
    }
    let existing_locked: HashMap<String, bool> = existing
        .as_ref()
        .map(|e| e.components.iter().map(|c| (c.reference.clone(), c.locked)).collect())
        .unwrap_or_default();

    // Auto-detect differential pairs (e.g., USB_D+/USB_D-, CAN_H/CAN_L) if none are explicitly configured yet
    if rules.diff_pairs.is_empty() {
        let net_names: HashSet<String> = board.nets.values().map(|n| n.name.clone()).collect();
        for name in &net_names {
            for (pos_sfx, neg_sfx) in [("_P", "_N"), ("+", "-"), ("_DP", "_DM"), ("_H", "_L")] {
                if let Some(prefix) = name.strip_suffix(pos_sfx) {
                    if !prefix.is_empty() {
                        let neg = format!("{prefix}{neg_sfx}");
                        if net_names.contains(&neg)
                            && !rules.diff_pairs.iter().any(|dp| dp.pos == *name && dp.neg == neg)
                        {
                            rules.diff_pairs.push(PcbDiffPairRule {
                                pos: name.clone(),
                                neg,
                                gap_mm: Some(0.2),
                                skew_mm: Some(0.25),
                            });
                        }
                    }
                }
            }
        }
    }

    let mut components: Vec<PcbComponentSpec> = board
        .footprints
        .iter()
        .filter(|fp| !fp.reference.trim().is_empty())
        .map(|fp| PcbComponentSpec {
            reference: fp.reference.clone(),
            val: if fp.value.is_empty() { None } else { Some(fp.value.clone()) },
            fp: if fp.library_link.is_empty() { None } else { Some(fp.library_link.clone()) },
            x: round3(fp.x),
            y: round3(fp.y),
            rot: round3(fp.kicad_ccw_rotation_deg()),
            layer: fp.layer.clone(),
            locked: fp.locked || existing_locked.get(&fp.reference).copied().unwrap_or(false),
            island: ref_to_island.get(&fp.reference).cloned(),
            w_mm: {
                let w = if fp.courtyard_width > 0.05 { fp.courtyard_width } else { fp.body_width };
                if w > 0.05 { Some(round3(w)) } else { None }
            },
            h_mm: {
                let h = if fp.courtyard_length > 0.05 { fp.courtyard_length } else { fp.body_length };
                if h > 0.05 { Some(round3(h)) } else { None }
            },
        })
        .collect();
    components.sort_by(|a, b| a.reference.cmp(&b.reference));

    let zones: Vec<PcbZoneSpec> = board
        .zones
        .iter()
        .map(|z| PcbZoneSpec {
            net: z.net_name.clone(),
            layer: z.layer.clone(),
            clearance_mm: round3(z.clearance),
            priority: z.priority,
            keepout: z.is_keepout,
        })
        .collect();

    let silkscreen: Vec<PcbSilkTextSpec> = board
        .silk_texts
        .iter()
        .filter(|t| {
            t.category == "user"
                && !t.text.trim().is_empty()
                && matches!(
                    t.layer.as_str(),
                    "F.SilkS" | "B.SilkS" | "F.Silkscreen" | "B.Silkscreen"
                )
        })
        .map(|t| PcbSilkTextSpec {
            text: t.text.clone(),
            x: round3(t.x),
            y: round3(t.y),
            rot: round3(t.rotation),
            layer: if t.layer.starts_with("B.") { "B.SilkS".to_string() } else { "F.SilkS".to_string() },
            size_mm: round3(t.height.max(0.4)),
        })
        .collect();

    let prev_router = router_engine
        .map(str::to_string)
        .or_else(|| existing.as_ref().and_then(|e| e.stats.as_ref()?.router_engine.clone()));

    let doc = PcbJsonDoc {
        schema: PCB_JSON_SCHEMA_ID.to_string(),
        project: existing.as_ref().map(|e| e.project.clone()).unwrap_or(stem),
        pcb_file: pcb_filename,
        sch_file: sch_filename,
        board: PcbBoardSpec {
            width_mm: round3(board.board_width_mm()),
            height_mm: round3(board.board_height_mm()),
            layers: copper_layers,
            thickness_mm: round3(board.board_thickness_mm.max(0.4)),
            corner_radius_mm: existing.as_ref().map(|e| e.board.corner_radius_mm).unwrap_or(2.0),
            mounting_holes: existing.as_ref().map(|e| e.board.mounting_holes).unwrap_or_else(|| {
                board.footprints.iter().any(|fp| {
                    let r = fp.reference.to_uppercase();
                    let lib = fp.library_link.to_uppercase();
                    lib.contains("MOUNTINGHOLE")
                        || r.starts_with("MH")
                        || (r.starts_with('H') && r.len() > 1 && r[1..].chars().all(|c| c.is_ascii_digit()))
                })
            }),
        },
        rules,
        routing,
        islands,
        components,
        zones,
        silkscreen,
        stats: Some(PcbStatsSummary {
            footprint_count: board.footprints.len(),
            net_count: board.nets.len(),
            track_segments: board.segments.len(),
            vias: board.vias.len(),
            zones: board.zones.len(),
            router_engine: prev_router,
            sexpr_lint_score: Some(lint.score_out_of_100 as f64),
        }),
    };

    let serialized = serde_json::to_string_pretty(&doc)
        .map_err(|e| format!("Failed serializing pcb.json: {e}"))?;
    fs::write(&json_path, serialized)
        .map_err(|e| format!("Failed writing '{}': {e}", json_path.display()))?;
    Ok(doc)
}

/// Deterministic structural & geometric lint for `pcb.json`.
pub fn lint_pcb_json(
    doc: &PcbJsonDoc,
    board: Option<&PcbBoard>,
) -> (Vec<PcbJsonDiagnostic>, Vec<PcbJsonDiagnostic>) {
    let mut errors = Vec::new();
    let mut warnings = Vec::new();

    if doc.board.width_mm < 10.0 || doc.board.height_mm < 10.0 {
        errors.push(PcbJsonDiagnostic {
            severity: "error".into(),
            code: "PCB_JSON_001".into(),
            message: format!(
                "Board dimensions ({:.2}x{:.2}mm) must be at least 10x10mm.",
                doc.board.width_mm, doc.board.height_mm
            ),
            target: Some("board".into()),
        });
    }
    if doc.rules.clearance_mm < 0.08 || doc.rules.track_width_mm < 0.08 {
        warnings.push(PcbJsonDiagnostic {
            severity: "warning".into(),
            code: "PCB_JSON_002".into(),
            message: format!(
                "Aggressive DFM rules (clearance={:.3}mm, track={:.3}mm) may require advanced fab process.",
                doc.rules.clearance_mm, doc.rules.track_width_mm
            ),
            target: Some("rules".into()),
        });
    }

    let mut seen_refs = HashSet::new();
    for c in &doc.components {
        if !seen_refs.insert(c.reference.clone()) {
            errors.push(PcbJsonDiagnostic {
                severity: "error".into(),
                code: "PCB_JSON_003".into(),
                message: format!("Duplicate component reference '{}' in pcb.json.", c.reference),
                target: Some(c.reference.clone()),
            });
        }
        if c.layer != "F.Cu" && c.layer != "B.Cu" {
            errors.push(PcbJsonDiagnostic {
                severity: "error".into(),
                code: "PCB_JSON_004".into(),
                message: format!(
                    "Component '{}' has invalid placement layer '{}' (expected F.Cu or B.Cu).",
                    c.reference, c.layer
                ),
                target: Some(c.reference.clone()),
            });
        }
        if c.locked
            && (c.x < 0.0 || c.y < 0.0 || c.x > doc.board.width_mm || c.y > doc.board.height_mm)
        {
            errors.push(PcbJsonDiagnostic {
                severity: "error".into(),
                code: "PCB_JSON_005".into(),
                message: format!(
                    "Locked component '{}' at ({:.2}, {:.2}) lies outside board {:.2}x{:.2}mm.",
                    c.reference, c.x, c.y, doc.board.width_mm, doc.board.height_mm
                ),
                target: Some(c.reference.clone()),
            });
        }
    }

    if let Some(b) = board {
        let board_nets: HashSet<&str> = b.nets.values().map(|n| n.name.as_str()).collect();
        for dp in &doc.rules.diff_pairs {
            if !board_nets.contains(dp.pos.as_str()) || !board_nets.contains(dp.neg.as_str()) {
                warnings.push(PcbJsonDiagnostic {
                    severity: "warning".into(),
                    code: "PCB_JSON_006".into(),
                    message: format!(
                        "Differential pair ({}, {}) references net(s) not currently on board.",
                        dp.pos, dp.neg
                    ),
                    target: Some("rules.diff_pairs".into()),
                });
            }
        }
    }

    (errors, warnings)
}

/// Lint `pcb.json` and synchronize edits back into the sibling `.kicad_pcb`, optionally running
/// parallelized Rust auto-placement, embedded in-process Rust `fastroute` autorouting,
/// and dual verification (Rust OBB/S-expr + `lamina check`).
pub fn lint_and_sync_pcb_json(
    json_path: &Path,
    auto_place: bool,
    autoroute: bool,
    run_verify: bool,
) -> Result<PcbJsonSyncResult, String> {
    let raw_json = fs::read_to_string(json_path)
        .map_err(|e| format!("Failed reading pcb.json '{}': {e}", json_path.display()))?;
    let doc: PcbJsonDoc = serde_json::from_str(&raw_json)
        .map_err(|e| format!("Invalid pcb.json syntax: {e}"))?;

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
        load_board_from_disk(&pcb_path).ok().map(|(_, b)| b)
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
        super::mcp_pcb::pcb_edit(
            &pcb_path,
            "create_board",
            &json!({
                "width_mm": doc.board.width_mm,
                "height_mm": doc.board.height_mm,
                "corner_radius_mm": doc.board.corner_radius_mm,
                "mounting_holes": doc.board.mounting_holes,
            }),
        )?;
        if sch_path.is_file() {
            let _ = super::mcp_pcb::pcb_edit(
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

    // 1. Resize board if requested dimensions changed
    let mut board_resized = false;
    if let Some(ref b) = existing_board {
        if (b.board_width_mm() - doc.board.width_mm).abs() > 0.05
            || (b.board_height_mm() - doc.board.height_mm).abs() > 0.05
        {
            super::mcp_pcb::pcb_edit(
                &pcb_path,
                "set_board_size",
                &json!({
                    "width_mm": doc.board.width_mm,
                    "height_mm": doc.board.height_mm,
                    "corner_radius_mm": doc.board.corner_radius_mm,
                    "mounting_holes": doc.board.mounting_holes,
                }),
            )?;
            board_resized = true;
        }
    }

    // 2. Apply component placement deltas from pcb.json
    let current_board = load_board_from_disk(&pcb_path).ok().map(|(_, b)| b);
    let current_map: BTreeMap<String, (f64, f64, f64, String)> = current_board
        .as_ref()
        .map(|b| {
            b.footprints
                .iter()
                .map(|fp| {
                    (
                        fp.reference.clone(),
                        (fp.x, fp.y, fp.kicad_ccw_rotation_deg(), fp.layer.clone()),
                    )
                })
                .collect()
        })
        .unwrap_or_default();

    let mut worker_moves: Vec<Value> = Vec::new();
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
            worker_moves.push(json!({
                "reference": c.reference,
                "x": c.x,
                "y": c.y,
                "rotation": c.rot,
                "layer": c.layer,
                "reason": "pcb_json_sync",
            }));
        }
    }
    let applied_moves = worker_moves.len();
    if !worker_moves.is_empty() {
        let raw_pcb = fs::read_to_string(&pcb_path)
            .map_err(|e| format!("Failed reading .kicad_pcb '{}': {e}", pcb_path.display()))?;
        let transforms: Vec<crate::pcb::transform_engine::FootprintTransformRequest> = worker_moves
            .iter()
            .filter_map(|m| {
                let reference = m.get("reference")?.as_str()?.to_string();
                let x = m.get("x")?.as_f64()?;
                let y = m.get("y")?.as_f64()?;
                let rotation = m.get("rotation").and_then(Value::as_f64).unwrap_or(0.0);
                let side = m.get("layer").and_then(Value::as_str).map(|l| {
                    if l.starts_with("B.") || l.eq_ignore_ascii_case("bottom") {
                        "bottom".to_string()
                    } else {
                        "top".to_string()
                    }
                });
                Some(crate::pcb::transform_engine::FootprintTransformRequest {
                    reference,
                    x,
                    y,
                    rotation,
                    side,
                })
            })
            .collect();
        let (patched, _, _, _, _, _) =
            crate::pcb::transform_engine::apply_atomic_footprint_transforms_to_pcb_text(
                &raw_pcb,
                &transforms,
                false,
            );
        if patched != raw_pcb {
            fs::write(&pcb_path, &patched)
                .map_err(|e| format!("Failed writing .kicad_pcb '{}': {e}", pcb_path.display()))?;
        }
    }

    // 2b. Sync silkscreen texts declared in pcb.json (adds any newly added silkscreen entries cleanly)
    if !doc.silkscreen.is_empty() {
        let existing_silks: HashSet<(String, String)> = current_board
            .as_ref()
            .map(|b| {
                b.silk_texts
                    .iter()
                    .filter(|t| t.category == "user")
                    .map(|t| {
                        let lay = if t.layer.starts_with("B.") { "B.SilkS" } else { "F.SilkS" };
                        (t.text.clone(), lay.to_string())
                    })
                    .collect()
            })
            .unwrap_or_default();
        for s in &doc.silkscreen {
            let lay = if s.layer.starts_with("B.") { "B.SilkS" } else { "F.SilkS" };
            if !s.text.trim().is_empty() && !existing_silks.contains(&(s.text.clone(), lay.to_string())) {
                let _ = super::mcp_pcb_sexpr_ops::execute_edit_pcb_sexpr(
                    &pcb_path,
                    &json!({
                        "op": "add_text",
                        "text": s.text,
                        "x_mm": s.x,
                        "y_mm": s.y,
                        "rotation_deg": s.rot,
                        "layer": lay,
                        "size_mm": s.size_mm,
                    }),
                );
            }
        }
    }

    // 3. Optional parallelized Rust SA + OBB auto-placement
    let mut auto_placed = false;
    if auto_place {
        let _ = super::mcp_pcb::pcb_edit(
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
        let _ = super::mcp_pcb::pcb_edit(&pcb_path, "place_silkscreen_refs", &json!({}));
        auto_placed = true;
    }

    // 4. Optional autorouting via embedded in-process Rust `fastroute`
    let mut autorouted = false;
    let mut router_engine: Option<String> = None;
    let mut unrouted_nets: Option<u64> = None;
    if autoroute && sch_path.is_file() {
        let moved_refs: Vec<String> = worker_moves
            .iter()
            .filter_map(|m| m.get("reference").and_then(Value::as_str).map(str::to_string))
            .collect();
        let had_existing_copper = current_board
            .as_ref()
            .map(|b| !b.segments.is_empty() || !b.vias.is_empty())
            .unwrap_or(false);
        let use_incremental_route = !auto_placed && !board_resized && had_existing_copper;
        let route_res = super::mcp_pcb::pcb_edit(
            &pcb_path,
            "autoroute",
            &json!({
                "sch_path": sch_path.to_string_lossy(),
                "engine": doc.routing.engine,
                "incremental": use_incremental_route,
                "moved_refs": moved_refs,
                "max_passes": if use_incremental_route && !worker_moves.is_empty() { 8 } else { doc.routing.max_passes },
                "multi_start": if use_incremental_route && !worker_moves.is_empty() { 1 } else { doc.routing.multi_start },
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

    // 5. Ensure requested copper zones exist & are filled
    if !doc.zones.is_empty() {
        let existing_zones: HashSet<(String, String)> = load_board_from_disk(&pcb_path)
            .ok()
            .map(|(_, b)| b.zones.into_iter().map(|z| (z.net_name, z.layer)).collect())
            .unwrap_or_default();
        for z in &doc.zones {
            if !z.keepout && !existing_zones.contains(&(z.net.clone(), z.layer.clone())) {
                let _ = super::mcp_pcb::pcb_edit(
                    &pcb_path,
                    "add_zone",
                    &json!({
                        "net_name": z.net,
                        "layer": z.layer,
                        "clearance_mm": z.clearance_mm,
                        "priority": z.priority,
                        "fill": true,
                    }),
                );
            }
        }
        let _ = super::mcp_pcb::pcb_edit(&pcb_path, "fill_zones", &json!({}));
    }

    // 6. Optional Lamina independent DRC/DFM verification
    let lamina_check = if run_verify {
        super::native_router::run_lamina_cli_check(&pcb_path, "check").ok()
    } else {
        None
    };

    // 7. Refresh pcb.json stats & final placed coordinates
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

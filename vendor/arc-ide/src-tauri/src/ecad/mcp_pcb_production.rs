//! Production Stage 3/4/5, Semantic Verification & AST Context Handlers for `ecad_edit_pcb`.

use super::install::detect_kicad_installations;
use super::mcp_pcb_sexpr_ops::{audit_ic_decoupling, build_rust_ast_context, execute_edit_pcb_sexpr};
use crate::pcb::chamfer::find_sharp_corners;
use crate::pcb::constraints::EngineeringConstraintsProfile;
use crate::pcb::geometry::BoardGeometryEngine;
use crate::pcb::model::PcbBoard;
use crate::pcb::orchestrator::PcbOrchestrator;
use crate::pcb::route_polish::audit_hole_and_mask_rules;
use crate::pcb::sexpr::parse_sexpr;
use crate::pcb::sexpr_linter::lint_raw_and_semantic_pcb;
use crate::pcb::stackup::BoardStackupConfig;
use crate::pcb::validator_connectivity::IndependentConnectivityValidator;
use crate::pcb::validator_electrical::ElectricalValidator;
use serde_json::{json, Value};
use std::path::Path;
use std::process::Command;

fn try_python_ast_context(pcb_path: &Path) -> Option<Value> {
    if std::env::var("ARC_FORCE_STANDALONE")
        .map(|v| v == "1" || v.eq_ignore_ascii_case("true"))
        .unwrap_or(false)
    {
        return None;
    }
    let script = Path::new(env!("CARGO_MANIFEST_DIR")).join("resources/ecad/kicad_pcb_ast.py");
    if !script.is_file() {
        return None;
    }
    let mut candidates: Vec<String> = Vec::new();
    if let Ok(env_py) = std::env::var("KICAD_PYTHON_PATH") {
        if !env_py.trim().is_empty() {
            candidates.push(env_py);
        }
    }
    for inst in detect_kicad_installations() {
        if let Some(py) = inst.python_path {
            candidates.push(py);
        }
    }
    if let Some(arc_py) = crate::cli_paths::resolve_arc_python() {
        candidates.push(arc_py);
    }
    for py in candidates {
        let mut cmd = Command::new(&py);
        cmd.arg(&script).arg(pcb_path);
        #[cfg(target_os = "windows")]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x08000000);
        }
        if let Ok(out) = cmd.output() {
            if out.status.success() {
                let s = String::from_utf8_lossy(&out.stdout);
                if let Ok(v) = serde_json::from_str::<Value>(s.trim()) {
                    return Some(v);
                }
            }
        }
    }
    None
}

pub fn execute_production_pcb_action(
    pcb_path: &Path,
    action: &str,
    params: &Value,
) -> Result<Value, String> {
    match action {
        "pour_empty_space_gnd_flood" => {
            let raw = std::fs::read_to_string(pcb_path)
                .map_err(|e| format!("Failed to read PCB file: {}", e))?;
            let mut model = crate::pcb::model_hydrator::hydrate_pcb_model(&raw)?;
            let prev_vias = model.vias.len();
            let (gnd_net_id, gnd_net_name) = model
                .nets
                .values()
                .find(|n| {
                    let u = n.name.to_uppercase();
                    u == "GND" || u == "AGND" || u == "DGND" || u == "VSS" || u.ends_with("/GND")
                })
                .map(|n| (n.id, n.name.clone()))
                .unwrap_or((1, "GND".to_string()));
            let pwr_net_id = model
                .nets
                .values()
                .find(|n| {
                    let u = n.name.to_uppercase();
                    u.contains("3V3") || u.contains("5V") || u == "VCC" || u == "VDD"
                })
                .map(|n| n.id)
                .unwrap_or(0);
            let detected_layers = model
                .layers
                .iter()
                .filter(|l| l.canonical_name.ends_with(".Cu"))
                .count()
                .max(2) as u8;
            let layers = params
                .get("layer_count")
                .and_then(|v| v.as_u64())
                .map(|v| v as u8)
                .unwrap_or(detected_layers);
            let inset = params.get("edge_inset_mm").and_then(|v| v.as_f64()).unwrap_or(0.35);
            let pitch = params.get("stitch_pitch_mm").and_then(|v| v.as_f64()).unwrap_or(4.5);
            let stitch_vias = params.get("stitch_vias").and_then(|v| v.as_bool()).unwrap_or(false);
            let summary = crate::pcb::zones::CopperZoneEngine::build_empty_space_gnd_flood_with_options(
                &mut model, gnd_net_id, pwr_net_id, layers, inset, pitch, stitch_vias,
            );
            // Persist GND copper zones & stitching vias to the physical .kicad_pcb via pcbnew_worker
            let geom = BoardGeometryEngine::audit_board_outline(&model);
            let bb = geom.bounding_box;
            if bb.width() > 4.0 && bb.height() > 4.0 {
                let pcb_str = pcb_path.to_string_lossy().to_string();
                let target_zone_layers: Vec<&str> = if layers >= 4 {
                    vec!["In1.Cu", "B.Cu", "F.Cu"]
                } else {
                    vec!["B.Cu", "F.Cu"]
                };
                let zones_spec: Vec<Value> = target_zone_layers
                    .iter()
                    .map(|zlayer| {
                        let is_inner_plane = zlayer.starts_with("In");
                        json!({
                            "layer": zlayer,
                            "net_name": gnd_net_name,
                            "x1_mm": bb.min_x + inset,
                            "y1_mm": bb.min_y + inset,
                            "x2_mm": bb.max_x - inset,
                            "y2_mm": bb.max_y - inset,
                            "clearance_mm": 0.20,
                            "min_width_mm": 0.18,
                            "min_thickness_mm": 0.18,
                            "thermal_gap_mm": 0.18,
                            "thermal_bridge_mm": 0.20,
                            "pad_connection": if is_inner_plane { "solid" } else { "tht_thermal" },
                        })
                    })
                    .collect();
                let vias_spec: Vec<Value> = model
                    .vias
                    .iter()
                    .skip(prev_vias)
                    .take(48)
                    .map(|v| {
                        json!({
                            "x_mm": v.pos.x,
                            "y_mm": v.pos.y,
                            "diameter_mm": v.size,
                            "drill_mm": v.drill,
                            "net_name": gnd_net_name,
                        })
                    })
                    .collect();
                match super::mcp_pcb::run_worker_sync(
                    "add_zones_and_fill",
                    json!({
                        "pcb_path": pcb_str,
                        "zones": zones_spec,
                        "vias": vias_spec,
                        "fill": true,
                    }),
                ) {
                    Ok(zfres) => {
                        if zfres.get("ok").and_then(|v| v.as_bool()) == Some(false) {
                            let msg = zfres.get("error").and_then(|v| v.as_str()).unwrap_or("add_zones_and_fill failed");
                            return Err(format!("GND zone pour & fill failed: {}", msg));
                        }
                    }
                    Err(_worker_err) => {
                        let zx1 = bb.min_x + inset;
                        let zy1 = bb.min_y + inset;
                        let zx2 = bb.max_x - inset;
                        let zy2 = bb.max_y - inset;
                        if zx2 > zx1 + 1.0 && zy2 > zy1 + 1.0 {
                            let mut filled_rects: Vec<(f64, f64, f64, f64)> = vec![(zx1, zy1, zx2, zy2)];
                            for via in &model.vias {
                                if via.net_id == 0 || via.net_id == gnd_net_id {
                                    continue;
                                }
                                let (vx, vy) = (via.pos.x, via.pos.y);
                                let r = (via.size * 0.5 + 0.25).max(0.55);
                                let (bx1, by1, bx2, by2) = (vx - r, vy - r, vx + r, vy + r);
                                let mut next_rects = Vec::with_capacity(filled_rects.len() + 3);
                                for (rx1, ry1, rx2, ry2) in filled_rects {
                                    if vx >= rx1 && vx <= rx2 && vy >= ry1 && vy <= ry2 {
                                        let (cx1, cx2) = (bx1.clamp(rx1, rx2), bx2.clamp(rx1, rx2));
                                        let (cy1, cy2) = (by1.clamp(ry1, ry2), by2.clamp(ry1, ry2));
                                        if cx1 > rx1 + 0.05 { next_rects.push((rx1, ry1, cx1, ry2)); }
                                        if rx2 > cx2 + 0.05 { next_rects.push((cx2, ry1, rx2, ry2)); }
                                        if cx2 > cx1 + 0.05 && cy1 > ry1 + 0.05 { next_rects.push((cx1, ry1, cx2, cy1)); }
                                        if cx2 > cx1 + 0.05 && ry2 > cy2 + 0.05 { next_rects.push((cx1, cy2, cx2, ry2)); }
                                    } else {
                                        next_rects.push((rx1, ry1, rx2, ry2));
                                    }
                                }
                                filled_rects = next_rects;
                            }

                            let mut append_sexpr = String::new();
                            for v in model.vias.iter().skip(prev_vias).take(48) {
                                append_sexpr.push_str(&format!(
                                    "\n  (via (at {:.4} {:.4}) (size {:.4}) (drill {:.4}) (layers \"F.Cu\" \"B.Cu\") (net {}) (uuid \"{}\"))",
                                    v.pos.x, v.pos.y, v.size, v.drill, gnd_net_id, uuid::Uuid::new_v4()
                                ));
                            }
                            let gnd_escaped = gnd_net_name.replace('"', "\\\"");
                            for zlayer in &target_zone_layers {
                                let prio = if *zlayer == "B.Cu" || zlayer.starts_with("In") { 1 } else { 0 };
                                let mut filled_str = String::new();
                                for (rx1, ry1, rx2, ry2) in &filled_rects {
                                    filled_str.push_str(&format!(
                                        "\n    (filled_polygon\n      (layer \"{zlayer}\")\n      (pts (xy {rx1:.4} {ry1:.4}) (xy {rx2:.4} {ry1:.4}) (xy {rx2:.4} {ry2:.4}) (xy {rx1:.4} {ry2:.4}))\n    )"
                                    ));
                                }
                                append_sexpr.push_str(&format!(
                                    "\n  (zone\n    (net {gnd_net_id})\n    (net_name \"{gnd_escaped}\")\n    (layer \"{zlayer}\")\n    (uuid \"{}\")\n    (priority {prio})\n    (hatch edge 0.5)\n    (connect_pads (clearance 0.2))\n    (min_thickness 0.18)\n    (fill yes (thermal_gap 0.18) (thermal_bridge_width 0.2))\n    (polygon\n      (pts (xy {zx1:.4} {zy1:.4}) (xy {zx2:.4} {zy1:.4}) (xy {zx2:.4} {zy2:.4}) (xy {zx1:.4} {zy2:.4}))\n    ){filled_str}\n  )",
                                    uuid::Uuid::new_v4()
                                ));
                            }
                            let current_raw = std::fs::read_to_string(pcb_path)
                                .map_err(|e| format!("Failed reading PCB for standalone zone pour: {e}"))?;
                            if let Some(rpos) = current_raw.rfind(')') {
                                let mut updated_pcb = String::with_capacity(current_raw.len() + append_sexpr.len() + 4);
                                updated_pcb.push_str(&current_raw[..rpos]);
                                updated_pcb.push_str(&append_sexpr);
                                updated_pcb.push_str("\n)\n");
                                std::fs::write(pcb_path, updated_pcb)
                                    .map_err(|e| format!("Failed writing standalone GND zone pour: {e}"))?;
                            }
                        }
                    }
                }
            }
            Ok(json!({ "ok": true, "engine": "rust_pcb_zones", "data": summary }))
        }
        "auto_silkscreen_and_3d_audit" => {
            let raw = std::fs::read_to_string(pcb_path)
                .map_err(|e| format!("Failed to read PCB file: {}", e))?;
            let mut ast = parse_sexpr(&raw).map_err(|e| e.to_string())?;
            let model = PcbBoard::from_ast(&ast)?;
            let max_z = params.get("max_enclosure_height_mm").and_then(|v| v.as_f64());
            let apply = params.get("apply").and_then(|v| v.as_bool()).unwrap_or(false);
            let silk = crate::pcb::silkscreen_engine::auto_place_production_silkscreen_with_ast(&model, Some(&ast));
            let applied_refs = if apply {
                crate::pcb::silkscreen_engine::apply_silkscreen_to_ast_and_write(pcb_path, &mut ast, &silk, false)?
            } else {
                0
            };
            let mech3d = crate::pcb::silkscreen_engine::audit_3d_mechanical_clearance(&model, max_z);
            Ok(json!({
                "ok": silk.zero_pad_overlap && silk.zero_silk_overlap && silk.zero_body_overlap && silk.zero_out_of_bounds,
                "engine": "rust_pcb_stage5",
                "applied": apply,
                "applied_refs_count": applied_refs,
                "silkscreen": silk,
                "mechanical_3d": mech3d
            }))
        }
        "inspect_spatial_map" => {
            let raw = std::fs::read_to_string(pcb_path)
                .map_err(|e| format!("Failed to read PCB file: {}", e))?;
            let ast = parse_sexpr(&raw).map_err(|e| e.to_string())?;
            let board = PcbBoard::from_ast(&ast)?;
            let step = params.get("step_mm").and_then(Value::as_f64).unwrap_or(2.0);
            let radius = params.get("radius_mm").and_then(Value::as_f64).unwrap_or(10.0);
            Ok(json!({
                "ok": true,
                "engine": "rust_spatial_vision",
                "data": crate::pcb::spatial_vision::inspect_spatial_map(&board, step, radius)
            }))
        }
        "shrink_board_outline" => {
            let margin = params.get("margin_mm").and_then(Value::as_f64).unwrap_or(1.5);
            let apply = params.get("apply").and_then(Value::as_bool).unwrap_or(true);
            let res = crate::pcb::spatial_vision::shrink_board_outline(pcb_path, margin, apply)?;
            Ok(json!({ "ok": true, "engine": "rust_spatial_compactor", "data": res }))
        }
        "run_pcb_script" => crate::ecad::mcp_pcb_script::execute_pcb_script(pcb_path, params),
        "inspect_pcb_ast_context" => {
            let mut ctx = try_python_ast_context(pcb_path);
            let mut engine = "python_sexpr_ast";
            if ctx.is_none() {
                ctx = Some(build_rust_ast_context(pcb_path)?);
                engine = "rust_sexpr_ast_fallback";
            } else if let Some(ref mut v) = ctx {
                // Enrich Python AST context with Rust sharp-corner & decoupling telemetry
                if let Ok(raw) = std::fs::read_to_string(pcb_path) {
                    if let Ok(ast) = parse_sexpr(&raw) {
                        if let Ok(board) = PcbBoard::from_ast(&ast) {
                            let (c90, c_acute, hits) = find_sharp_corners(&board, 30);
                            if let Some(counts) = v.get_mut("counts").and_then(Value::as_object_mut) {
                                counts.insert("ninety_deg_corners".into(), json!(c90));
                                counts.insert("acute_corners".into(), json!(c_acute));
                            }
                            if let Some(obj) = v.as_object_mut() {
                                obj.insert("sharp_corners".into(), json!(hits));
                                obj.insert("decap_audit".into(), audit_ic_decoupling(&board, 6.0));
                            }
                        }
                    }
                }
            }
            Ok(json!({ "ok": true, "engine": engine, "context": ctx.unwrap_or(Value::Null) }))
        }
        "semantic_verify_board" => {
            let raw = std::fs::read_to_string(pcb_path)
                .map_err(|e| format!("Failed reading PCB for semantic verify: {e}"))?;
            let ast = parse_sexpr(&raw).map_err(|e| e.to_string())?;
            let board = PcbBoard::from_ast(&ast)?;
            let copper_layers = board.layers.iter().filter(|l| l.canonical_name.ends_with(".Cu")).count();
            let stackup = if copper_layers >= 4 {
                BoardStackupConfig::canonical_4_layer_jlc7628()
            } else {
                BoardStackupConfig::from_pcb_raw(&raw, copper_layers.max(2))
            };
            let constraints = EngineeringConstraintsProfile::standard_production_profile(&stackup);
            let orch = PcbOrchestrator::new(stackup, constraints.clone());
            let eval = orch.evaluate_board(&board);
            let conn = IndependentConnectivityValidator::validate(&board);
            let elec = ElectricalValidator::validate(&board, &constraints);
            let lint = lint_raw_and_semantic_pcb(&raw, &board);
            let geom = BoardGeometryEngine::audit_board_outline(&board);
            let (c90, c_acute, sharp_hits) = find_sharp_corners(&board, 30);
            let max_decap_mm = params.get("max_decap_distance_mm").and_then(Value::as_f64).unwrap_or(6.0);
            let decap = audit_ic_decoupling(&board, max_decap_mm);
            let decap_issues = decap.get("missing_or_far_count").and_then(Value::as_u64).unwrap_or(0) as usize;
            let precision_audit = audit_hole_and_mask_rules(&board, 0.25, 0.08);
            let hw_audit = crate::pcb::hardware_audit::audit_hardware_and_copper(&board, max_decap_mm);

            let passed = geom.is_closed_watertight
                && eval.geometry.courtyard_collisions_count == 0
                && eval.geometry.edge_clearance_violations_count == 0
                && conn.short_circuits.is_empty()
                && conn.unrouted_airwires.is_empty()
                && c90 == 0
                && c_acute == 0
                && lint.error_count == 0
                && precision_audit.passed
                && hw_audit.passed;

            let mut remediation = Vec::new();
            if eval.geometry.courtyard_collisions_count > 0 || eval.geometry.edge_clearance_violations_count > 0 {
                remediation.push("Run auto_place_board or nudge_footprint / align_footprints to clear courtyard collisions and edge-cuts violations.");
            }
            if c90 > 0 || c_acute > 0 {
                remediation.push("Run chamfer_traces or gloss_routes to convert remaining 90-deg / acute trace corners into clean 45-deg miters.");
            }
            if !conn.unrouted_airwires.is_empty() {
                remediation.push("Run autoroute (or route_net) to eliminate remaining unrouted airwires.");
            }
            if decap_issues > 0 {
                remediation.push("Move decoupling capacitors within 4-6mm of IC power pins using nudge_footprint.");
            }
            if precision_audit.hole_to_hole_violations > 0 {
                remediation.push("Increase spacing between adjacent vias or THT drill holes (>= 0.25mm drill wall).");
            }
            if precision_audit.rf_keepout_intrusions > 0 {
                remediation.push("Reroute traces outside RF/antenna keepout zone.");
            }
            for m in &hw_audit.markers {
                if m.severity == "error" && remediation.len() < 12 {
                    remediation.push("Resolve hardware audit error (see hardware_audit.markers).");
                    break;
                }
            }

            Ok(json!({
                "ok": passed,
                "engine": "rust_semantic_verifier",
                "summary": {
                    "passed": passed,
                    "board_closed_watertight": geom.is_closed_watertight,
                    "courtyard_collisions": eval.geometry.courtyard_collisions_count,
                    "edge_clearance_violations": eval.geometry.edge_clearance_violations_count,
                    "short_circuits": conn.short_circuits.len(),
                    "unrouted_airwires": conn.unrouted_airwires.len(),
                    "ninety_deg_corners": c90,
                    "acute_corners": c_acute,
                    "sexpr_lint_score": lint.score_out_of_100,
                    "sexpr_lint_errors": lint.error_count,
                    "electrical_passed": elec.passed,
                    "decap_proximity_issues": decap_issues,
                    "hole_to_hole_violations": precision_audit.hole_to_hole_violations,
                    "mask_sliver_violations": precision_audit.mask_sliver_violations,
                    "rf_keepout_intrusions": precision_audit.rf_keepout_intrusions,
                    "usb_cc_missing_5k1": hw_audit.usb_cc_missing_5k1,
                    "zone_fill_drift_count": hw_audit.zone_fill_drift_count,
                    "via_in_pad_untented_count": hw_audit.via_in_pad_untented_count,
                    "peak_ir_drop_count": hw_audit.peak_ir_drop_count,
                },
                "precision_audit": precision_audit,
                "hardware_audit": hw_audit,
                "decap_audit": decap,
                "sharp_corners": sharp_hits,
                "connectivity": {
                    "unrouted_sample": conn.unrouted_airwires.iter().take(15).collect::<Vec<_>>(),
                    "shorts": conn.short_circuits,
                },
                "electrical_violations": elec.violations,
                "remediation": remediation,
            }))
        }
        "edit_pcb_sexpr" => execute_edit_pcb_sexpr(pcb_path, params),
        _ => Err(format!("Unknown production PCB action: {}", action)),
    }
}

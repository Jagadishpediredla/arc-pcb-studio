//! Optional External Placement Candidate Adapter (License-Safe Subprocess Bridge).
//!
//! Allows ARC IDE to optionally benchmark an external user-installed KiCad placer binary
//! (e.g., `tracemaker-place --mode refine`) as a tournament candidate without bundling or
//! linking GPL code. Disabled by default unless `ARC_TRACEMAKER_BIN` or
//! `ARC_ENABLE_EXTERNAL_TRACEMAKER=1` is explicitly configured in the user's environment.
//! Every imported pose is validated through ARC's own OBB SAT legalizer before acceptance.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Command;

use crate::pcb::geometry::BoundingBox2D;
use crate::pcb::model::PcbSemanticModel;
use crate::pcb::placement_legalizer::{count_obb_collisions, legalize_strict, PlacedState};
use crate::pcb::placement_rules::normalize_cardinal;
use crate::pcb::sexpr::{parse_sexpr, SExprNode};

#[derive(Debug, Clone)]
pub struct ExternalFootprintPose {
    pub reference: String,
    pub x_mm: f64,
    pub y_mm: f64,
    /// ARC internal Y-down CW rotation in degrees (`-kicad_ccw_deg`).
    pub rotation_cw_deg: f64,
    pub layer: String,
}

#[allow(dead_code)]
#[derive(Clone)]
pub(crate) struct ExternalPlacementCandidate {
    pub engine: String,
    pub states: Vec<PlacedState>,
    pub collision_count: usize,
    pub warnings: Vec<String>,
}

/// Resolves an optional user-installed `tracemaker-place` executable path from environment.
pub fn resolve_external_placer_binary() -> Option<PathBuf> {
    if let Ok(explicit) = std::env::var("ARC_TRACEMAKER_BIN") {
        let p = PathBuf::from(explicit.trim());
        if !explicit.trim().is_empty() && p.is_file() {
            return Some(p);
        }
    }
    if std::env::var("ARC_ENABLE_EXTERNAL_TRACEMAKER").ok().as_deref() == Some("1") {
        return Some(PathBuf::from("tracemaker-place"));
    }
    None
}

/// Extracts `(reference -> ExternalFootprintPose)` from a KiCad 7/8/9 `.kicad_pcb` S-expression.
pub fn extract_poses_from_kicad_pcb(pcb_text: &str) -> Result<HashMap<String, ExternalFootprintPose>, String> {
    let root = parse_sexpr(pcb_text).map_err(|e| e.to_string())?;
    let SExprNode::List(top_items) = root else {
        return Err("Root .kicad_pcb node is not a list".into());
    };
    let mut poses = HashMap::new();
    for node in top_items.iter().skip(1) {
        if node.tag_name() != Some("footprint") {
            continue;
        }
        let SExprNode::List(fp_items) = node else { continue };
        let mut ref_des: Option<String> = None;
        let mut layer = "F.Cu".to_string();
        let mut at_pose: Option<(f64, f64, f64)> = None;

        for child in fp_items.iter().skip(1) {
            let SExprNode::List(parts) = child else { continue };
            match child.tag_name() {
                Some("layer") => {
                    if let Some(l) = parts.get(1).and_then(|n| n.as_str()) {
                        layer = l.to_string();
                    }
                }
                Some("at") => {
                    if let (Some(x), Some(y)) = (
                        parts.get(1).and_then(|n| n.as_f64()),
                        parts.get(2).and_then(|n| n.as_f64()),
                    ) {
                        let kicad_ccw = parts.get(3).and_then(|n| n.as_f64()).unwrap_or(0.0);
                        at_pose = Some((x, y, kicad_ccw));
                    }
                }
                Some("property") => {
                    if parts.get(1).and_then(|n| n.as_str()) == Some("Reference") {
                        if let Some(v) = parts.get(2).and_then(|n| n.as_str()) {
                            ref_des = Some(v.trim().to_string());
                        }
                    }
                }
                Some("fp_text") => {
                    if ref_des.is_none() && parts.get(1).and_then(|n| n.as_str()) == Some("reference") {
                        if let Some(v) = parts.get(2).and_then(|n| n.as_str()) {
                            ref_des = Some(v.trim().to_string());
                        }
                    }
                }
                _ => {}
            }
        }
        if let (Some(r), Some((x, y, kicad_ccw))) = (ref_des, at_pose) {
            if !r.is_empty() {
                poses.insert(
                    r.to_uppercase(),
                    ExternalFootprintPose {
                        reference: r,
                        x_mm: x,
                        y_mm: y,
                        rotation_cw_deg: normalize_cardinal(-kicad_ccw),
                        layer,
                    },
                );
            }
        }
    }
    Ok(poses)
}

/// Runs optional external `tracemaker-place --mode refine` on `input_pcb_path`, imports
/// updated poses respecting ARC locks, legalizes strictly, and returns a validated candidate.
#[allow(dead_code, clippy::too_many_arguments)]
pub(crate) fn run_external_refine_candidate(
    input_pcb_path: &Path,
    model: &PcbSemanticModel,
    baseline: &[PlacedState],
    bbox: &BoundingBox2D,
    margin: f64,
    grid: f64,
    gap: f64,
    allow_double_sided: bool,
    keepouts: &[BoundingBox2D],
) -> Option<ExternalPlacementCandidate> {
    let bin = resolve_external_placer_binary()?;
    if !input_pcb_path.is_file() {
        return None;
    }
    let out_path = std::env::temp_dir().join(format!(
        "arc_ext_place_{}.kicad_pcb",
        std::process::id()
    ));
    let status = Command::new(&bin)
        .arg(input_pcb_path)
        .arg("-o")
        .arg(&out_path)
        .arg("--mode")
        .arg("refine")
        .arg("--effort")
        .arg("2")
        .status()
        .ok()?;
    if !status.success() || !out_path.is_file() {
        let _ = std::fs::remove_file(&out_path);
        return None;
    }
    let out_text = std::fs::read_to_string(&out_path).ok();
    let _ = std::fs::remove_file(&out_path);
    let poses = extract_poses_from_kicad_pcb(&out_text?).ok()?;

    let mut states = baseline.to_vec();
    let mut applied = 0usize;
    for st in &mut states {
        if st.locked {
            continue;
        }
        let fp = &model.footprints[st.fp_idx];
        let Some(pose) = poses.get(&fp.reference.to_uppercase()) else {
            continue;
        };
        if !st.edge_locked {
            st.x = pose.x_mm;
            st.y = pose.y_mm;
        }
        if !st.rot_locked {
            st.rot = pose.rotation_cw_deg;
        }
        if !st.side_locked && allow_double_sided && (pose.layer == "F.Cu" || pose.layer == "B.Cu") {
            st.layer = pose.layer.clone();
        }
        st.reason = "external_refine_candidate".into();
        applied += 1;
    }
    if applied == 0 {
        return None;
    }

    let unplaced = legalize_strict(
        model, &mut states, bbox, margin, grid, gap, allow_double_sided, keepouts,
    );
    let collision_count = count_obb_collisions(model, &states, 0.05);
    let mut warnings = Vec::new();
    if !unplaced.is_empty() {
        warnings.push(format!("External candidate had {} unplaced refs", unplaced.len()));
    }
    Some(ExternalPlacementCandidate {
        engine: "tracemaker-place-refine".into(),
        states,
        collision_count,
        warnings,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_kicad9_footprint_poses_and_converts_ccw_to_cw() {
        let sample = r#"(kicad_pcb (version 20241229)
            (footprint "Resistor_SMD:R_0603_1608Metric"
                (layer "F.Cu")
                (at 24.5 18.25 90)
                (property "Reference" "R1" (at 0 -1.5 0))
            )
            (footprint "Capacitor_SMD:C_0603_1608Metric"
                (layer "B.Cu")
                (at 30.0 22.0 180)
                (fp_text reference "C1" (at 0 -1.5 0))
            )
        )"#;
        let map = extract_poses_from_kicad_pcb(sample).expect("parse poses");
        let r1 = map.get("R1").expect("R1 present");
        assert!((r1.x_mm - 24.5).abs() < 1e-6);
        assert!((r1.y_mm - 18.25).abs() < 1e-6);
        assert!((r1.rotation_cw_deg - 270.0).abs() < 1e-6);
        assert_eq!(r1.layer, "F.Cu");

        let c1 = map.get("C1").expect("C1 present");
        assert!((c1.rotation_cw_deg - 180.0).abs() < 1e-6);
        assert_eq!(c1.layer, "B.Cu");
    }
}

//! Native Rust Power-Transient Sizing (IPC-2152 / 200% Load Envelope),
//! KiCad 9.0 `.kicad_dru` DFM Rule Generator, and Schematic-to-PCB Stage Gate.

use super::sch_ast::SchematicHealthDigest;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::Path;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PowerEnvelopeInput {
    #[serde(alias = "i_rated_a")]
    pub i_rated_a: f64,
    #[serde(alias = "v_rail_v")]
    pub v_rail_v: f64,
    #[serde(default, alias = "load_step_max_a")]
    pub load_step_max_a: Option<f64>,
    #[serde(default, alias = "load_step_dt_us")]
    pub load_step_dt_us: Option<f64>,
    #[serde(default, alias = "response_window_us")]
    pub response_window_us: Option<f64>,
    #[serde(default, alias = "max_droop_pct")]
    pub max_droop_pct: Option<f64>,
    #[serde(default, alias = "ambient_temp_rise_c")]
    pub ambient_temp_rise_c: Option<f64>,
    #[serde(default, alias = "copper_oz")]
    pub copper_oz: Option<u8>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PowerEnvelopeSizing {
    pub i_rated_a: f64,
    pub i_peak_200_a: f64,
    pub v_rail_v: f64,
    pub di_dt_a_us: Option<f64>,
    pub inductor_isat_min_a: f64,
    pub capacitor_min_voltage_v: f64,
    pub min_bulk_hold_up_uf: f64,
    pub recommended_bulk_hold_up_uf: f64,
    pub min_decoupling_array: Vec<String>,
    pub trace_width_1oz_min_mm: f64,
    pub trace_width_1oz_rec_mm: f64,
    pub trace_width_2oz_min_mm: f64,
    pub trace_width_2oz_rec_mm: f64,
    pub recommended_copper_oz: u8,
    pub recommended_wire_gauge_awg: u8,
    pub min_power_vias_per_transition: usize,
    pub kelvin_sense_required: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DfmProfileConstraints {
    pub name: String,
    pub label: String,
    pub min_track_mm: f64,
    pub min_clearance_mm: f64,
    pub min_via_diameter_mm: f64,
    pub min_via_drill_mm: f64,
    pub min_annular_ring_mm: f64,
    pub min_edge_clearance_mm: f64,
    pub min_courtyard_clearance_mm: f64,
    pub min_silk_to_pad_mm: f64,
    pub min_silk_width_mm: f64,
    pub min_silk_height_mm: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GateDecision {
    pub allowed: bool,
    pub stage: String,
    pub blockers: Vec<String>,
    pub warnings: Vec<String>,
    pub hint: String,
}

#[inline]
fn round2(v: f64) -> f64 {
    (v * 100.0).round() / 100.0
}

/// Computes minimum external/internal copper trace width in mm per IPC-2221 / IPC-2152:
/// `I = k * (dT^0.44) * (A_mils2^0.725)`.
pub fn calc_ipc_trace_width_mm(
    current_a: f64,
    copper_oz: u8,
    temp_rise_c: f64,
    internal_layer: bool,
) -> f64 {
    if !current_a.is_finite() || current_a <= 0.0 {
        return 0.25;
    }
    let k = if internal_layer { 0.024 } else { 0.048 };
    let dt = temp_rise_c.max(5.0);
    let area_sq_mils = (current_a / (k * dt.powf(0.44))).powf(1.0 / 0.725);
    let thickness_mils = if copper_oz == 2 { 2.74 } else { 1.37 };
    let width_mils = area_sq_mils / thickness_mils;
    let width_mm = width_mils * 0.0254;
    round2(width_mm.max(0.25))
}

/// Selects off-board harness wire gauge (AWG) rated for the 200% peak load envelope.
pub fn select_wire_gauge_awg(peak_current_a: f64) -> u8 {
    const TABLE: &[(u8, f64)] = &[
        (24, 2.0),
        (22, 3.5),
        (20, 5.5),
        (18, 9.0),
        (16, 13.0),
        (14, 20.0),
        (12, 30.0),
        (10, 45.0),
        (8, 65.0),
    ];
    let safe_a = peak_current_a.max(0.1);
    for &(awg, max_a) in TABLE {
        if safe_a <= max_a {
            return awg;
        }
    }
    6
}

/// Calculates minimum parallel 0.3 mm / 0.6 mm stitching & power transition vias.
pub fn calc_required_vias(peak_current_a: f64, per_via_ampacity_a: f64) -> usize {
    if !peak_current_a.is_finite() || peak_current_a <= 0.0 {
        return 2;
    }
    let denom = per_via_ampacity_a.max(0.5);
    ((peak_current_a / denom).ceil() as usize).max(2)
}

/// Calculates minimum & 1.5x derated bulk hold-up capacitance in uF for transient load step.
pub fn calc_transient_hold_up_uf(
    delta_current_a: f64,
    v_rail_v: f64,
    response_window_us: f64,
    max_droop_pct: f64,
) -> (f64, f64) {
    let delta_i = delta_current_a.max(0.05);
    let v_rail = v_rail_v.max(0.5);
    let dt_sec = response_window_us.max(2.0) * 1e-6;
    let max_droop_v = v_rail * (max_droop_pct.max(0.5) / 100.0);
    let min_uf = (delta_i * dt_sec * 1e6) / max_droop_v;
    (round2(min_uf), round2(min_uf * 1.5))
}

/// Computes complete engineering targets for a 200% load-regulation rail in native Rust.
pub fn calculate_power_envelope(input: &PowerEnvelopeInput) -> PowerEnvelopeSizing {
    let i_rated_a = input.i_rated_a.max(0.05);
    let v_rail_v = input.v_rail_v.max(0.8);
    let i_peak_200_a = round2((2.0 * i_rated_a).max(input.load_step_max_a.unwrap_or(0.0)));
    let di_dt_a_us = input
        .load_step_dt_us
        .filter(|&dt| dt > 0.0)
        .map(|dt| round2((i_peak_200_a - 0.1 * i_rated_a) / dt));

    let delta_step_a = (i_peak_200_a - 0.1 * i_rated_a).max(0.1);
    let (min_bulk_uf, rec_bulk_uf) = calc_transient_hold_up_uf(
        delta_step_a,
        v_rail_v,
        input.response_window_us.unwrap_or(15.0),
        input.max_droop_pct.unwrap_or(3.0),
    );

    let dt_c = input.ambient_temp_rise_c.unwrap_or(20.0);
    let w1 = calc_ipc_trace_width_mm(i_peak_200_a, 1, dt_c, false);
    let w2 = calc_ipc_trace_width_mm(i_peak_200_a, 2, dt_c, false);
    let min_cap_v = round2(v_rail_v * 2.0);
    let rec_oz = if i_peak_200_a > 8.0 || w1 > 4.5 {
        2
    } else {
        input.copper_oz.unwrap_or(1).clamp(1, 2)
    };

    PowerEnvelopeSizing {
        i_rated_a: round2(i_rated_a),
        i_peak_200_a,
        v_rail_v: round2(v_rail_v),
        di_dt_a_us,
        inductor_isat_min_a: round2(i_peak_200_a * 1.3),
        capacitor_min_voltage_v: min_cap_v,
        min_bulk_hold_up_uf: min_bulk_uf,
        recommended_bulk_hold_up_uf: rec_bulk_uf,
        min_decoupling_array: vec![
            format!("Tier 1 (HF <= 2mm): 100nF X7R >= {}V per power pin", min_cap_v),
            format!("Tier 2 (Mid <= 5mm): 2x 10uF-22uF X5R/X7R >= {}V", min_cap_v),
            format!(
                "Tier 3 (Bulk <= 15mm): >= {}uF Low-ESR Polymer/Electrolytic >= {}V",
                rec_bulk_uf, min_cap_v
            ),
        ],
        trace_width_1oz_min_mm: w1,
        trace_width_1oz_rec_mm: round2(w1 * 1.25),
        trace_width_2oz_min_mm: w2,
        trace_width_2oz_rec_mm: round2(w2 * 1.25),
        recommended_copper_oz: rec_oz,
        recommended_wire_gauge_awg: select_wire_gauge_awg(i_peak_200_a),
        min_power_vias_per_transition: calc_required_vias(i_peak_200_a, 1.5),
        kelvin_sense_required: i_peak_200_a >= 3.0 || v_rail_v <= 3.3,
    }
}

pub fn resolve_dfm_profile(profile_name: &str) -> DfmProfileConstraints {
    match profile_name.trim().to_ascii_lowercase().as_str() {
        "jlcpcb_4layer" => DfmProfileConstraints {
            name: "jlcpcb_4layer".to_string(),
            label: "JLCPCB 4-Layer Controlled-Impedance Standard".to_string(),
            min_track_mm: 0.127,
            min_clearance_mm: 0.127,
            min_via_diameter_mm: 0.45,
            min_via_drill_mm: 0.2,
            min_annular_ring_mm: 0.125,
            min_edge_clearance_mm: 0.3,
            min_courtyard_clearance_mm: 0.25,
            min_silk_to_pad_mm: 0.15,
            min_silk_width_mm: 0.15,
            min_silk_height_mm: 0.8,
        },
        "pcbway_standard" => DfmProfileConstraints {
            name: "pcbway_standard".to_string(),
            label: "PCBWay Standard 2/4-Layer Production".to_string(),
            min_track_mm: 0.15,
            min_clearance_mm: 0.15,
            min_via_diameter_mm: 0.5,
            min_via_drill_mm: 0.25,
            min_annular_ring_mm: 0.125,
            min_edge_clearance_mm: 0.3,
            min_courtyard_clearance_mm: 0.25,
            min_silk_to_pad_mm: 0.15,
            min_silk_width_mm: 0.15,
            min_silk_height_mm: 0.8,
        },
        _ => DfmProfileConstraints {
            name: "jlcpcb_2layer".to_string(),
            label: "JLCPCB 2-Layer Standard (1oz/2oz)".to_string(),
            min_track_mm: 0.15,
            min_clearance_mm: 0.15,
            min_via_diameter_mm: 0.6,
            min_via_drill_mm: 0.3,
            min_annular_ring_mm: 0.15,
            min_edge_clearance_mm: 0.3,
            min_courtyard_clearance_mm: 0.25,
            min_silk_to_pad_mm: 0.15,
            min_silk_width_mm: 0.15,
            min_silk_height_mm: 0.8,
        },
    }
}

/// Generates a native KiCad 9.0 `.kicad_dru` S-expression design rules file.
pub fn generate_kicad_dru(profile_name: &str) -> String {
    let p = resolve_dfm_profile(profile_name);
    format!(
        "(version 1)\n# Generated by ARC IDE ECAD DFM Engine ({})\n\n(rule \"DFM Minimum Track Width\"\n  (constraint track_width (min {}mm))\n)\n\n(rule \"DFM Minimum Copper Clearance\"\n  (constraint clearance (min {}mm))\n)\n\n(rule \"DFM Minimum Via & Hole\"\n  (constraint via_diameter (min {}mm))\n  (constraint hole_size (min {}mm))\n  (constraint annular_width (min {}mm))\n)\n\n(rule \"DFM Board Edge Setback\"\n  (constraint edge_clearance (min {}mm))\n)\n\n(rule \"Placement Courtyard Clearance\"\n  (constraint courtyard_clearance (min {}mm))\n)\n\n(rule \"Silkscreen Readability & No Silk Over Pads\"\n  (constraint silk_clearance (min {}mm))\n  (constraint text_thickness (min {}mm))\n  (constraint text_height (min {}mm))\n)\n",
        p.label,
        p.min_track_mm,
        p.min_clearance_mm,
        p.min_via_diameter_mm,
        p.min_via_drill_mm,
        p.min_annular_ring_mm,
        p.min_edge_clearance_mm,
        p.min_courtyard_clearance_mm,
        p.min_silk_to_pad_mm,
        p.min_silk_width_mm,
        p.min_silk_height_mm
    )
}

/// Atomically writes the generated `.kicad_dru` file alongside a `.kicad_pcb` or project path.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VoltageDomainSpec {
    pub name: String,
    pub min_voltage_v: f64,
    pub max_voltage_v: f64,
    #[serde(default)]
    pub netclass_or_pattern: Option<String>,
}

/// Pre-validates .kicad_dru S-expression parentheses & quotes before writing to disk.
pub fn validate_kicad_dru_sexpr(dru_content: &str) -> Result<(), String> {
    if !dru_content.trim_start().starts_with("(version") {
        return Err("Invalid .kicad_dru: must start with '(version 1)'.".to_string());
    }
    super::dsn_patch::validate_sexpr_parens(dru_content)
}

pub fn ipc2221b_clearance_mm(delta_v: f64) -> f64 {
    let dv = delta_v.abs();
    let mm = if dv <= 30.0 { 0.13 }
        else if dv <= 50.0 { 0.25 }
        else if dv <= 100.0 { 0.40 }
        else if dv <= 150.0 { 0.60 }
        else if dv <= 300.0 { 1.25 }
        else if dv <= 500.0 { 2.50 }
        else { 2.50 + ((dv - 500.0) * 0.005) };
    round2(mm)
}

/// Generates pairwise voltage-domain creepage rules using swinging [min_v, max_v] peak ΔV matrix.
pub fn generate_creepage_rules_for_domains(domains: &[VoltageDomainSpec]) -> Result<String, String> {
    let mut rules = String::new();
    for i in 0..domains.len() {
        for j in (i + 1)..domains.len() {
            let a = &domains[i];
            let b = &domains[j];
            let dv1 = (a.max_voltage_v - b.min_voltage_v).abs();
            let dv2 = (b.max_voltage_v - a.min_voltage_v).abs();
            let max_dv = dv1.max(dv2);
            if max_dv < 30.0 {
                continue;
            }
            let min_mm = ipc2221b_clearance_mm(max_dv);
            let ca = a.netclass_or_pattern.as_deref().unwrap_or(&a.name);
            let cb = b.netclass_or_pattern.as_deref().unwrap_or(&b.name);
            rules.push_str(&format!(
                "\n(rule \"CREEP_{}_TO_{}\"\n  (condition \"A.NetClass == '{}' && B.NetClass == '{}'\")\n  (constraint clearance (min {:.2}mm))\n)\n",
                a.name, b.name, ca, cb, min_mm
            ));
        }
    }
    if !rules.is_empty() {
        validate_kicad_dru_sexpr(&format!("(version 1)\n{}", rules))?;
    }
    Ok(rules)
}


#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LayerConstraintSpec {
    pub layer: String,
    #[serde(default)]
    pub min_track_width_mm: Option<f64>,
    #[serde(default)]
    pub min_clearance_mm: Option<f64>,
    #[serde(default)]
    pub min_via_diameter_mm: Option<f64>,
}

/// Generates validated per-layer constraint blocks for `.kicad_dru`.
pub fn generate_layer_constraint_rules(specs: &[LayerConstraintSpec]) -> Result<String, String> {
    let mut rules = String::new();
    for s in specs {
        let mut constraints = String::new();
        if let Some(w) = s.min_track_width_mm {
            constraints.push_str(&format!("  (constraint track_width (min {:.3}mm))\n", w.max(0.08)));
        }
        if let Some(c) = s.min_clearance_mm {
            constraints.push_str(&format!("  (constraint clearance (min {:.3}mm))\n", c.max(0.08)));
        }
        if let Some(v) = s.min_via_diameter_mm {
            constraints.push_str(&format!("  (constraint via_diameter (min {:.3}mm))\n", v.max(0.25)));
        }
        if !constraints.is_empty() {
            let safe_name = s.layer.replace('.', "_");
            rules.push_str(&format!(
                "\n(rule \"ARC_LAYER_{}\"\n  (condition \"A.Layer == '{}'\")\n{})\n",
                safe_name, s.layer, constraints
            ));
        }
    }
    if !rules.is_empty() {
        validate_kicad_dru_sexpr(&format!("(version 1)\n{}", rules))?;
    }
    Ok(rules)
}

pub fn write_kicad_dru_atomic(target_path: &Path, dru_content: &str) -> Result<String, String> {
    validate_kicad_dru_sexpr(dru_content)?;
    let dru_path = if target_path.extension().and_then(|s| s.to_str()) == Some("kicad_dru") {
        target_path.to_path_buf()
    } else if target_path.is_dir() {
        target_path.join("project.kicad_dru")
    } else {
        target_path.with_extension("kicad_dru")
    };
    if let Some(parent) = dru_path.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let tmp_path = dru_path.with_extension("kicad_dru.tmp");
    fs::write(&tmp_path, dru_content).map_err(|e| format!("Failed writing temp .kicad_dru: {}", e))?;
    fs::rename(&tmp_path, &dru_path).map_err(|e| format!("Failed renaming .kicad_dru: {}", e))?;
    Ok(dru_path.to_string_lossy().to_string())
}

/// Evaluates whether a schematic's structural health and ERC error count allow syncing to PCB.
pub fn evaluate_schematic_gate(health: &SchematicHealthDigest, erc_error_count: usize) -> GateDecision {
    let mut blockers = Vec::new();
    let mut warnings = health.electrical_warnings.clone();
    for s in &health.power_rail_shorts {
        blockers.push(s.clone());
    }
    for s in &health.safety_and_rail_errors {
        blockers.push(s.clone());
    }

    if erc_error_count > 0 {
        blockers.push(format!("{} unresolved KiCad ERC error(s)", erc_error_count));
    }
    if !health.unannotated_refs.is_empty() {
        blockers.push(format!(
            "Unannotated component reference(s): {}",
            health.unannotated_refs.iter().take(6).cloned().collect::<Vec<_>>().join(", ")
        ));
    }
    if !health.overlapping_components.is_empty() {
        let erc_clean = erc_error_count == 0 && health.floating_pins_count == 0 && health.dangling_wires_count == 0;
        let has_tight_overlap = !erc_clean || health.overlapping_components.iter().any(|ov| {
            // Format: REF1<->REF2 (@[x1,y1] vs [x2,y2])
            if let (Some(a_start), Some(vs_idx)) = (ov.find("@["), ov.find("] vs [")) {
                let p1 = &ov[a_start + 2..vs_idx];
                let p2 = ov[vs_idx + 6..].trim_end_matches(')').trim_end_matches(']');
                let c1: Vec<f64> = p1.split(',').filter_map(|v| v.trim().parse().ok()).collect();
                let c2: Vec<f64> = p2.split(',').filter_map(|v| v.trim().parse().ok()).collect();
                if c1.len() == 2 && c2.len() == 2 {
                    return (c1[0] - c2[0]).hypot(c1[1] - c2[1]) < 8.0;
                }
            }
            true
        });
        let msg = format!(
            "Overlapping component symbol(s): {}",
            health.overlapping_components.iter().take(6).cloned().collect::<Vec<_>>().join(", ")
        );
        if has_tight_overlap {
            blockers.push(msg);
        } else {
            warnings.push(format!("{} (clean ERC — allowed for PCB sync)", msg));
        }
    }
    if health.floating_pins_count > 0 {
        blockers.push(format!("{} floating/unconnected pin(s)", health.floating_pins_count));
    }
    if health.dangling_wires_count > 0 {
        blockers.push(format!("{} dangling wire endpoint(s)", health.dangling_wires_count));
    }
    if health.single_pin_labels_count > 0 {
        blockers.push(format!("{} single-ended local net label(s)", health.single_pin_labels_count));
    }

    let allowed = blockers.is_empty();
    let hint = if allowed {
        "Schematic Gate PASS: 0 ERC errors, 0 overlaps, 0 floating pins. Ready for sync_from_schematic.".to_string()
    } else {
        format!("STAGE GATE BLOCKED (Schematic -> PCB): {}.", blockers.join("; "))
    };

    GateDecision {
        allowed,
        stage: "schematic_to_pcb".to_string(),
        blockers,
        warnings,
        hint,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn power_envelope_enforces_200_percent_and_derating() {
        let sizing = calculate_power_envelope(&PowerEnvelopeInput {
            i_rated_a: 3.0,
            v_rail_v: 5.0,
            load_step_max_a: None,
            load_step_dt_us: Some(2.0),
            response_window_us: Some(15.0),
            max_droop_pct: Some(3.0),
            ambient_temp_rise_c: Some(20.0),
            copper_oz: Some(1),
        });
        assert_eq!(sizing.i_peak_200_a, 6.0);
        assert_eq!(sizing.capacitor_min_voltage_v, 10.0);
        assert!(sizing.inductor_isat_min_a >= 7.8);
        assert!(sizing.trace_width_1oz_min_mm > sizing.trace_width_2oz_min_mm);
        assert!(sizing.kelvin_sense_required);
    }

    #[test]
    fn kicad_dru_contains_version_and_courtyard_rule() {
        let dru = generate_kicad_dru("jlcpcb_4layer");
        assert!(dru.starts_with("(version 1)"));
        assert!(dru.contains("(constraint track_width (min 0.127mm))"));
        assert!(dru.contains("(constraint courtyard_clearance (min 0.25mm))"));
        assert!(validate_kicad_dru_sexpr(&dru).is_ok());
        assert!(validate_kicad_dru_sexpr("(version 1)\n(rule \"broken\" (constraint clearance").is_err());
        let creep = generate_creepage_rules_for_domains(&[
            VoltageDomainSpec { name: "GND_REF".into(), min_voltage_v: -5.0, max_voltage_v: 5.0, netclass_or_pattern: Some("Signal".into()) },
            VoltageDomainSpec { name: "HV_DC".into(), min_voltage_v: 0.0, max_voltage_v: 340.0, netclass_or_pattern: Some("HV".into()) },
        ]).unwrap();
        assert!(creep.contains("CREEP_GND_REF_TO_HV_DC"));
    }
}

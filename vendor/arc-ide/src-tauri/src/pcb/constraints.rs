//! Step 5: Engineering Constraints Engine & KiCad Native `.kicad_dru` Rule Generator.
//! Manages net classes, track widths, clearances, vias, IPC-2152 current capacity,
//! DC voltage drop, differential pair impedance, IEC-60664-1 high-voltage creepage,
//! edge clearance, and manufacturer limits.

use crate::pcb::stackup::BoardStackupConfig;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct NetClassConstraint {
    pub name: String,
    pub description: String,
    pub track_width_mm: f64,
    pub clearance_mm: f64,
    pub via_diameter_mm: f64,
    pub via_drill_mm: f64,
    pub diff_pair_width_mm: Option<f64>,
    pub diff_pair_gap_mm: Option<f64>,
    pub diff_pair_max_skew_mm: Option<f64>,
    pub max_current_amps: f64,
    pub max_voltage_volts: f64,
    pub assigned_net_patterns: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct EngineeringConstraintsProfile {
    pub net_classes: Vec<NetClassConstraint>,
    pub copper_to_edge_clearance_mm: f64,
    pub hole_to_hole_clearance_mm: f64,
    pub courtyard_to_courtyard_clearance_mm: f64,
    pub silk_to_pad_clearance_mm: f64,
    pub min_silk_height_mm: f64,
    pub min_silk_thickness_mm: f64,
}

impl EngineeringConstraintsProfile {
    pub fn standard_production_profile(stackup: &BoardStackupConfig) -> Self {
        let fab = &stackup.fab_profile;
        Self {
            net_classes: vec![
                NetClassConstraint {
                    name: "Default".to_string(),
                    description: "General digital CMOS signals (3.3V / 5V)".to_string(),
                    track_width_mm: 0.20_f64.max(fab.min_track_width_mm),
                    clearance_mm: 0.15_f64.max(fab.min_clearance_mm),
                    via_diameter_mm: 0.60_f64.max(fab.min_via_pad_mm),
                    via_drill_mm: 0.30_f64.max(fab.min_via_drill_mm),
                    diff_pair_width_mm: None,
                    diff_pair_gap_mm: None,
                    diff_pair_max_skew_mm: None,
                    max_current_amps: 0.5,
                    max_voltage_volts: 12.0,
                    assigned_net_patterns: vec!["*".to_string()],
                },
                NetClassConstraint {
                    name: "Power_Rail".to_string(),
                    description: "Primary DC power rails (+3V3, +5V, VBUS, VBAT, GND)".to_string(),
                    track_width_mm: 0.60,
                    clearance_mm: 0.20,
                    via_diameter_mm: 0.70,
                    via_drill_mm: 0.35,
                    diff_pair_width_mm: None,
                    diff_pair_gap_mm: None,
                    diff_pair_max_skew_mm: None,
                    max_current_amps: 2.5,
                    max_voltage_volts: 24.0,
                    assigned_net_patterns: vec![
                        "GND".to_string(),
                        "AGND".to_string(),
                        "DGND".to_string(),
                        "PGND".to_string(),
                        "VSS".to_string(),
                        "+1V8".to_string(),
                        "+3V3".to_string(),
                        "+3.3V".to_string(),
                        "+5V".to_string(),
                        "+5.0V".to_string(),
                        "+12V".to_string(),
                        "*3V3*".to_string(),
                        "*5V*".to_string(),
                        "*12V*".to_string(),
                        "VBUS".to_string(),
                        "*VBUS*".to_string(),
                        "VBAT".to_string(),
                        "*VBAT*".to_string(),
                        "VIN".to_string(),
                        "VSYS".to_string(),
                        "VCC".to_string(),
                        "*VCC*".to_string(),
                        "VDD*".to_string(),
                        "*VDD*".to_string(),
                    ],
                },
                NetClassConstraint {
                    name: "Power_HighCurrent".to_string(),
                    description: "High-current switching & motor/heater rails (IPC-2152 >= 0.80mm)".to_string(),
                    track_width_mm: 0.80,
                    clearance_mm: 0.25,
                    via_diameter_mm: 0.80,
                    via_drill_mm: 0.40,
                    diff_pair_width_mm: None,
                    diff_pair_gap_mm: None,
                    diff_pair_max_skew_mm: None,
                    max_current_amps: 3.5,
                    max_voltage_volts: 48.0,
                    assigned_net_patterns: vec![
                        "BUCK_SW".to_string(),
                        "*SW_NODE*".to_string(),
                        "*MOTOR*".to_string(),
                        "*HEATER*".to_string(),
                        "+24V".to_string(),
                        "*24V*".to_string(),
                    ],
                },
                NetClassConstraint {
                    name: "USB_Diff_90R".to_string(),
                    description: "90-Ohm Controlled Impedance USB High/Full-Speed Differential Pair".to_string(),
                    track_width_mm: 0.24,
                    clearance_mm: 0.16,
                    via_diameter_mm: 0.60,
                    via_drill_mm: 0.30,
                    diff_pair_width_mm: Some(0.24),
                    diff_pair_gap_mm: Some(0.16),
                    diff_pair_max_skew_mm: Some(0.15),
                    max_current_amps: 0.1,
                    max_voltage_volts: 5.0,
                    assigned_net_patterns: vec!["*USB_D*".to_string(), "*DP*".to_string(), "*DM*".to_string(), "*D+".to_string(), "*D-".to_string()],
                },
                NetClassConstraint {
                    name: "High_Voltage_Creepage".to_string(),
                    description: "IEC-60664-1 High Voltage Isolation (> 60V DC / Mains)".to_string(),
                    track_width_mm: 0.40,
                    clearance_mm: 1.50,
                    via_diameter_mm: 0.80,
                    via_drill_mm: 0.40,
                    diff_pair_width_mm: None,
                    diff_pair_gap_mm: None,
                    diff_pair_max_skew_mm: None,
                    max_current_amps: 1.0,
                    max_voltage_volts: 250.0,
                    assigned_net_patterns: vec!["*HV*".to_string(), "*MAINS*".to_string(), "*HT*".to_string(), "*AC_L*".to_string(), "*AC_N*".to_string()],
                },
            ],
            copper_to_edge_clearance_mm: fab.min_edge_clearance_mm.max(0.30),
            hole_to_hole_clearance_mm: 0.30,
            courtyard_to_courtyard_clearance_mm: 0.00,
            silk_to_pad_clearance_mm: 0.15,
            min_silk_height_mm: fab.min_silk_height_mm.max(0.80),
            min_silk_thickness_mm: fab.min_silk_stroke_mm.max(0.15),
        }
    }

    /// IPC-2152 Empirical Formula for Minimum Copper Trace Width (in mm) given current `amps`,
    /// copper thickness `cu_thickness_mm` (0.035mm = 1oz), and allowed temperature rise `delta_t_c`.
    pub fn calc_ipc2152_min_width_mm(
        current_amps: f64,
        cu_thickness_mm: f64,
        delta_t_c: f64,
        is_internal_layer: bool,
    ) -> f64 {
        let k = if is_internal_layer { 0.024 } else { 0.048 };
        let b = 0.44;
        let c = 0.725;
        // Cross-sectional area in square mils
        let area_sq_mils = (current_amps / (k * delta_t_c.max(5.0).powf(b))).powf(1.0 / c);
        let thickness_mils = (cu_thickness_mm / 0.0254).max(0.5);
        let width_mils = area_sq_mils / thickness_mils;
        (width_mils * 0.0254).max(0.15)
    }

    /// Calculates DC Voltage Drop (Volts) along a copper trace at 25°C.
    pub fn calc_dc_voltage_drop_v(
        current_amps: f64,
        length_mm: f64,
        width_mm: f64,
        cu_thickness_mm: f64,
    ) -> f64 {
        let rho_cu_ohm_mm = 1.724e-5; // Ohm * mm at 20-25C
        let cross_section_mm2 = (width_mm * cu_thickness_mm).max(1e-4);
        let resistance_ohms = rho_cu_ohm_mm * (length_mm / cross_section_mm2);
        current_amps * resistance_ohms
    }

    /// Generates native KiCad v8/v9 `.kicad_dru` custom design rules script.
    pub fn generate_kicad_dru_rules(&self) -> String {
        let mut lines = vec![
            "(version 1)".to_string(),
            format!(
                "(rule \"ARC_Board_Edge_Clearance\"\n  (constraint edge_clearance (min {:.3}mm))\n)",
                self.copper_to_edge_clearance_mm
            ),
            format!(
                "(rule \"ARC_Hole_To_Hole_Clearance\"\n  (constraint hole_clearance (min {:.3}mm))\n)",
                self.hole_to_hole_clearance_mm
            ),
            format!(
                "(rule \"ARC_Silk_To_Exposed_Copper\"\n  (constraint silk_clearance (min {:.3}mm))\n)",
                self.silk_to_pad_clearance_mm
            ),
            "(rule \"ARC_No_Courtyard_Overlap\"\n  (constraint courtyard_clearance (min 0.000mm))\n)"
                .to_string(),
        ];

        for nc in &self.net_classes {
            lines.push(format!(
                "(rule \"ARC_NetClass_{}\"\n  (condition \"A.NetClass == '{}'\"\n  )\n  (constraint track_width (min {:.3}mm))\n  (constraint clearance (min {:.3}mm))\n  (constraint via_diameter (min {:.3}mm))\n  (constraint via_drill (min {:.3}mm))\n)",
                nc.name, nc.name, nc.track_width_mm, nc.clearance_mm, nc.via_diameter_mm, nc.via_drill_mm
            ));
            if let (Some(dp_w), Some(dp_gap), Some(dp_skew)) = (
                nc.diff_pair_width_mm,
                nc.diff_pair_gap_mm,
                nc.diff_pair_max_skew_mm,
            ) {
                lines.push(format!(
                    "(rule \"ARC_DiffPair_{}\"\n  (condition \"A.NetClass == '{}'\"\n  )\n  (constraint diff_pair_gap (min {:.3}mm) (opt {:.3}mm) (max {:.3}mm))\n  (constraint skew (max {:.3}mm))\n)",
                    nc.name,
                    nc.name,
                    dp_gap - 0.02,
                    dp_gap,
                    dp_gap + 0.02,
                    dp_skew
                ));
                let _ = dp_w;
            }
        }

        lines.join("\n\n")
    }
}

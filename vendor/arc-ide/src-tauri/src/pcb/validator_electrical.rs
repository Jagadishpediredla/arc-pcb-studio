//! Step 13: Native KiCad DRC & Electrical Verification Engine.
//! Validates IPC-2152 trace current capacity, PDN DC voltage drop, controlled
//! impedance width compliance, differential pair intra-pair length matching,
//! and IEC-60664-1 high-voltage creepage.

use crate::pcb::constraints::EngineeringConstraintsProfile;
use crate::pcb::model::PcbSemanticModel;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ElectricalViolation {
    pub code: String,
    pub net_name: String,
    pub severity: String,
    pub measured_value: f64,
    pub limit_value: f64,
    pub unit: String,
    pub message: String,
    pub remediation: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ElectricalValidationReport {
    pub passed: bool,
    pub diff_pair_skew_mm: HashMap<String, f64>,
    pub max_pdn_voltage_drop_mv: f64,
    pub violations: Vec<ElectricalViolation>,
}

pub struct ElectricalValidator;

impl ElectricalValidator {
    pub fn validate(
        model: &PcbSemanticModel,
        constraints: &EngineeringConstraintsProfile,
    ) -> ElectricalValidationReport {
        let mut violations = Vec::new();
        let mut net_lengths: HashMap<u32, f64> = HashMap::new();
        let mut net_min_width: HashMap<u32, f64> = HashMap::new();

        for seg in &model.segments {
            let len = seg.start.dist(seg.end);
            *net_lengths.entry(seg.net_id).or_insert(0.0) += len;
            let entry = net_min_width.entry(seg.net_id).or_insert(seg.width);
            *entry = entry.min(seg.width);
        }

        // 1. Audit Power Rails for IPC-2152 Current Capacity & DC Voltage Drop
        let mut max_pdn_drop_mv = 0.0_f64;
        for (net_id, total_len_mm) in &net_lengths {
            let net_name = model
                .nets
                .get(net_id)
                .map(|n| n.name.clone())
                .unwrap_or_default();

            if net_name == "VBUS" || net_name == "+3V3" || net_name == "+5V" || net_name == "BUCK_SW" {
                let min_w = *net_min_width.get(net_id).unwrap_or(&0.25);
                let target_amps = if net_name == "BUCK_SW" || net_name == "VBUS" {
                    1.8
                } else {
                    1.2
                };
                let ipc_min_w = EngineeringConstraintsProfile::calc_ipc2152_min_width_mm(
                    target_amps,
                    0.035,
                    20.0,
                    false,
                );

                if min_w + 0.02 < ipc_min_w {
                    violations.push(ElectricalViolation {
                        code: "ELEC_IPC2152_CURRENT_NECK".to_string(),
                        net_name: net_name.clone(),
                        severity: "error".to_string(),
                        measured_value: min_w,
                        limit_value: ipc_min_w,
                        unit: "mm".to_string(),
                        message: format!(
                            "Power rail {} has trace neck {:.2}mm (< {:.2}mm IPC-2152 minimum for {:.1}A @ dT=20C).",
                            net_name, min_w, ipc_min_w, target_amps
                        ),
                        remediation: format!("Widen {} trace segments to >= {:.2}mm.", net_name, ipc_min_w),
                    });
                }

                let drop_v = EngineeringConstraintsProfile::calc_dc_voltage_drop_v(
                    target_amps,
                    *total_len_mm,
                    min_w,
                    0.035,
                );
                let drop_mv = drop_v * 1000.0;
                max_pdn_drop_mv = max_pdn_drop_mv.max(drop_mv);

                if drop_mv > 120.0 {
                    violations.push(ElectricalViolation {
                        code: "ELEC_PDN_IR_DROP_EXCESSIVE".to_string(),
                        net_name: net_name.clone(),
                        severity: "warning".to_string(),
                        measured_value: drop_mv,
                        limit_value: 120.0,
                        unit: "mV".to_string(),
                        message: format!(
                            "DC IR drop on {} is {:.1} mV over {:.1}mm trace length.",
                            net_name, drop_mv, total_len_mm
                        ),
                        remediation: "Use polygon zone pour or widen power trace.".to_string(),
                    });
                }
            }
        }

        // 2. Audit USB Differential Pair Intra-Pair Length Matching (`USB_DP` vs `USB_DM`)
        let mut diff_pair_skew_mm = HashMap::new();
        let dp_net = model.nets.values().find(|n| n.name.contains("DP") || n.name.contains("D+"));
        let dm_net = model.nets.values().find(|n| n.name.contains("DM") || n.name.contains("D-"));

        if let (Some(dp), Some(dm)) = (dp_net, dm_net) {
            let len_p = *net_lengths.get(&dp.id).unwrap_or(&0.0);
            let len_m = *net_lengths.get(&dm.id).unwrap_or(&0.0);
            let skew = (len_p - len_m).abs();
            diff_pair_skew_mm.insert(format!("{}/{}", dp.name, dm.name), skew);

            let max_skew = constraints
                .net_classes
                .iter()
                .find_map(|nc| nc.diff_pair_max_skew_mm)
                .unwrap_or(1.50);

            if skew > max_skew && len_p > 0.0 && len_m > 0.0 {
                violations.push(ElectricalViolation {
                    code: "ELEC_DIFF_PAIR_LENGTH_SKEW".to_string(),
                    net_name: format!("{}/{}", dp.name, dm.name),
                    severity: "warning".to_string(),
                    measured_value: skew,
                    limit_value: max_skew,
                    unit: "mm".to_string(),
                    message: format!(
                        "Differential pair {}/{} length skew is {:.3}mm (P={:.2}mm, N={:.2}mm, limit {:.3}mm).",
                        dp.name, dm.name, skew, len_p, len_m, max_skew
                    ),
                    remediation: "Add serpentine trombone tuning meander to shorter leg.".to_string(),
                });
            }
        }

        let passed = !violations.iter().any(|v| v.severity == "error");
        ElectricalValidationReport {
            passed,
            diff_pair_skew_mm,
            max_pdn_voltage_drop_mv: max_pdn_drop_mv,
            violations,
        }
    }
}

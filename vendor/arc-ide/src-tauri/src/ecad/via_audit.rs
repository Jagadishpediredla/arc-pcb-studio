//! Pre/Post Via Net Integrity Audit for Autorouting & KiCad CLI Refill.
//! Detects silent via net reassignment or orphaned net=0 vias introduced during SES import or refill.

use crate::pcb::model::PcbBoard;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ViaSnapshotRecord {
    pub uuid: String,
    pub x_mm: f64,
    pub y_mm: f64,
    pub net_id: u32,
    pub net_name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ViaNetDrift {
    pub uuid: String,
    pub x_mm: f64,
    pub y_mm: f64,
    pub before_net: String,
    pub after_net: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ViaAuditReport {
    pub total_before: usize,
    pub total_after: usize,
    pub drifted_count: usize,
    pub unassigned_after_count: usize,
    pub passed: bool,
    pub drifts: Vec<ViaNetDrift>,
}

pub fn capture_via_snapshot(board: &PcbBoard) -> Vec<ViaSnapshotRecord> {
    board
        .vias
        .iter()
        .map(|v| ViaSnapshotRecord {
            uuid: v.uuid.clone(),
            x_mm: v.pos.x,
            y_mm: v.pos.y,
            net_id: v.net_id,
            net_name: board
                .nets
                .get(&v.net_id)
                .map(|n| n.name.clone())
                .unwrap_or_default(),
        })
        .collect()
}

pub fn audit_via_nets(before: &[ViaSnapshotRecord], after: &PcbBoard) -> ViaAuditReport {
    let mut by_uuid: HashMap<&str, (&str, u32, f64, f64)> = HashMap::new();
    for v in &after.vias {
        let net_name = after.nets.get(&v.net_id).map(|n| n.name.as_str()).unwrap_or("");
        if !v.uuid.is_empty() {
            by_uuid.insert(v.uuid.as_str(), (net_name, v.net_id, v.pos.x, v.pos.y));
        }
    }

    let mut drifts = Vec::new();
    for b in before {
        if b.net_name.is_empty() && b.net_id == 0 {
            continue;
        }
        let matched = (!b.uuid.is_empty())
            .then(|| by_uuid.get(b.uuid.as_str()).copied())
            .flatten()
            .or_else(|| {
                after.vias.iter().find_map(|av| {
                    if (av.pos.x - b.x_mm).abs() <= 0.025 && (av.pos.y - b.y_mm).abs() <= 0.025 {
                        let an = after.nets.get(&av.net_id).map(|n| n.name.as_str()).unwrap_or("");
                        Some((an, av.net_id, av.pos.x, av.pos.y))
                    } else {
                        None
                    }
                })
            });

        if let Some((after_net, after_id, ax, ay)) = matched {
            let same_name = !b.net_name.is_empty() && after_net == b.net_name;
            let both_empty_same_id = b.net_name.is_empty() && after_net.is_empty() && after_id == b.net_id;
            if !same_name && !both_empty_same_id {
                drifts.push(ViaNetDrift {
                    uuid: b.uuid.clone(),
                    x_mm: ax,
                    y_mm: ay,
                    before_net: b.net_name.clone(),
                    after_net: after_net.to_string(),
                });
            }
        }
    }

    let unassigned_after_count = after.vias.iter().filter(|v| v.net_id == 0).count();
    let passed = drifts.is_empty();
    ViaAuditReport {
        total_before: before.len(),
        total_after: after.vias.len(),
        drifted_count: drifts.len(),
        unassigned_after_count,
        passed,
        drifts,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::pcb::sexpr::parse_sexpr;
    use crate::pcb::model::PcbBoard;

    #[test]
    fn test_via_audit_detects_silent_net_flip() {
        let base_pcb = r#"(kicad_pcb (version 20240108)
          (general (thickness 1.6)) (layers (0 "F.Cu" signal) (31 "B.Cu" signal))
          (net 0 "") (net 1 "GND") (net 2 "VCC")
          (via (at 10 10) (size 0.6) (drill 0.3) (layers "F.Cu" "B.Cu") (net 1) (uuid "v1"))
        )"#;
        let corrupted_pcb = r#"(kicad_pcb (version 20240108)
          (general (thickness 1.6)) (layers (0 "F.Cu" signal) (31 "B.Cu" signal))
          (net 0 "") (net 1 "GND") (net 2 "VCC")
          (via (at 10 10) (size 0.6) (drill 0.3) (layers "F.Cu" "B.Cu") (net 2) (uuid "v1"))
        )"#;
        let b1 = PcbBoard::from_ast(&parse_sexpr(base_pcb).unwrap()).unwrap();
        let b2 = PcbBoard::from_ast(&parse_sexpr(corrupted_pcb).unwrap()).unwrap();
        let snap = capture_via_snapshot(&b1);
        let rep = audit_via_nets(&snap, &b2);
        assert!(!rep.passed);
        assert_eq!(rep.drifted_count, 1);
        assert_eq!(rep.drifts[0].before_net, "GND");
        assert_eq!(rep.drifts[0].after_net, "VCC");
    }
}

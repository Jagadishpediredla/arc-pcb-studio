//! Schematic Net-Level ERC Pin-Matrix Linter (`ERC_PIN_DRIVER_CONFLICT`, `ERC_UNDRIVEN_INPUT_NET`,
//! `ERC_SINGLE_PIN_DANGLING_NET`), inspired by Rust EDA pin-relationship matrices.
//! Runs on `KicadJsonDoc` + loaded `SymbolDetail` pin metadata before slow CLI calls.

use super::linter::{push_err, push_warn, KicadJsonLintIssue};
use super::schema::{KicadJsonBlock, KicadJsonDoc};
use crate::ecad::sym_lib::SymbolDetail;
use std::collections::{BTreeMap, BTreeSet, HashMap};

#[derive(Debug, Clone)]
struct NetPinRef {
    loc: String,
    ref_des: String,
    pin_key: String,
    elec_type: String,
}

fn is_ground_net(name: &str) -> bool {
    let u = name.trim().to_ascii_uppercase();
    u == "GND" || u == "AGND" || u == "DGND" || u == "PGND" || u == "VSS" || u.starts_with("GND_")
}

fn is_single_pin_exempt(ref_des: &str, net: &str) -> bool {
    let r = ref_des.to_ascii_uppercase();
    r.starts_with("TP") || r.starts_with('J') || r.starts_with('H') || net.to_ascii_uppercase().contains("NC")
}

fn collect_block_net_pins(
    scope: &str,
    blocks: &[KicadJsonBlock],
    sym_cache: &HashMap<String, Result<SymbolDetail, String>>,
    net_pins: &mut BTreeMap<String, Vec<NetPinRef>>,
    power_flagged_nets: &mut BTreeSet<String>,
) {
    for blk in blocks {
        let loc = format!("{}.blocks({})", scope, blk.id);
        for pf in &blk.power_flags {
            let clean = pf.trim();
            if !clean.is_empty() {
                power_flagged_nets.insert(clean.to_ascii_uppercase());
            }
        }
        for comp in &blk.components {
            let ref_clean = comp.reference.trim();
            let detail = sym_cache.get(comp.lib.trim()).and_then(|r| r.as_ref().ok());
            for (pk, nv) in &comp.pins {
                let net_clean = nv.trim();
                if net_clean.is_empty() || net_clean.eq_ignore_ascii_case("NC") {
                    continue;
                }
                let elec_type = detail
                    .and_then(|d| {
                        d.pins
                            .iter()
                            .find(|p| p.number == pk.trim() || p.name.eq_ignore_ascii_case(pk.trim()))
                            .map(|p| p.electrical_type.to_ascii_lowercase())
                    })
                    .unwrap_or_else(|| "unspecified".to_string());
                net_pins
                    .entry(net_clean.to_string())
                    .or_default()
                    .push(NetPinRef {
                        loc: loc.clone(),
                        ref_des: ref_clean.to_string(),
                        pin_key: pk.trim().to_string(),
                        elec_type,
                    });
            }
        }
    }
}

/// Evaluates cross-component schematic pin electrical compatibility across all nets in `doc`.
pub(super) fn run_schematic_erc_matrix(
    doc: &KicadJsonDoc,
    sym_cache: &HashMap<String, Result<SymbolDetail, String>>,
    issues: &mut Vec<KicadJsonLintIssue>,
) {
    let mut net_pins: BTreeMap<String, Vec<NetPinRef>> = BTreeMap::new();
    let mut power_flagged: BTreeSet<String> = BTreeSet::new();

    collect_block_net_pins("root", &doc.blocks, sym_cache, &mut net_pins, &mut power_flagged);
    for sheet in &doc.sheets {
        let scope = format!("sheets({})", sheet.sheet_id);
        collect_block_net_pins(&scope, &sheet.blocks, sym_cache, &mut net_pins, &mut power_flagged);
        for port in &sheet.ports {
            let pt = port.port_type.to_ascii_lowercase();
            let pn = port.name.trim();
            if !pn.is_empty() {
                net_pins.entry(pn.to_string()).or_default().push(NetPinRef {
                    loc: scope.clone(),
                    ref_des: format!("PORT:{}", sheet.sheet_id),
                    pin_key: pn.to_string(),
                    elec_type: match pt.as_str() {
                        "output" => "output".to_string(),
                        "input" => "input".to_string(),
                        _ => "bidirectional".to_string(),
                    },
                });
            }
        }
    }

    for (net_name, pins) in &net_pins {
        let strong_outputs: Vec<&NetPinRef> = pins
            .iter()
            .filter(|p| p.elec_type == "output" || p.elec_type == "power_out")
            .collect();
        if strong_outputs.len() >= 2 {
            let names: Vec<String> = strong_outputs
                .iter()
                .map(|p| format!("{}.{} ({})", p.ref_des, p.pin_key, p.elec_type))
                .collect();
            push_err(
                issues,
                "ERC_PIN_DRIVER_CONFLICT",
                Some(strong_outputs[0].loc.clone()),
                Some(strong_outputs[0].ref_des.clone()),
                format!(
                    "Net '{}' has {} conflicting driver pins: {}.",
                    net_name,
                    strong_outputs.len(),
                    names.join(", ")
                ),
                Some("Resolve shorted output/power_out drivers or isolate rails with separate net names.".to_string()),
            );
        }

        let has_driver = pins.iter().any(|p| {
            matches!(
                p.elec_type.as_str(),
                "output"
                    | "power_out"
                    | "bidirectional"
                    | "tri_state"
                    | "passive"
                    | "open_collector"
                    | "open_emitter"
                    | "unspecified"
            )
        });
        let input_count = pins
            .iter()
            .filter(|p| p.elec_type == "input" || p.elec_type == "power_in")
            .count();

        if input_count > 0
            && !has_driver
            && !is_ground_net(net_name)
            && !power_flagged.contains(&net_name.to_ascii_uppercase())
        {
            let first = &pins[0];
            push_warn(
                issues,
                "ERC_UNDRIVEN_INPUT_NET",
                Some(first.loc.clone()),
                Some(first.ref_des.clone()),
                format!(
                    "Net '{}' connects only input/power_in pins ({}) with no driver or power_flag.",
                    net_name, input_count
                ),
                Some(format!(
                    "Drive '{}' from an output/passive/power_out pin or add '{}' to block power_flags.",
                    net_name, net_name
                )),
                Vec::new(),
            );
        }

        if pins.len() == 1
            && !is_ground_net(net_name)
            && !power_flagged.contains(&net_name.to_ascii_uppercase())
            && !is_single_pin_exempt(&pins[0].ref_des, net_name)
        {
            push_warn(
                issues,
                "ERC_SINGLE_PIN_DANGLING_NET",
                Some(pins[0].loc.clone()),
                Some(pins[0].ref_des.clone()),
                format!(
                    "Net '{}' is attached to only 1 pin ({}.{}); check for net-name typo or missing sink.",
                    net_name, pins[0].ref_des, pins[0].pin_key
                ),
                Some("Verify net spelling or mark intentional no-connect with \"NC\".".to_string()),
                Vec::new(),
            );
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ecad::kicad_json::linter::lint_kicad_json;
    use crate::ecad::sym_lib::SymbolPinDef;

    #[test]
    fn detects_output_driver_conflict_and_single_pin_net() {
        let doc_json = serde_json::json!({
            "project": "erc_test",
            "blocks": [{
                "id": "CORE",
                "components": [
                    { "ref": "U1", "lib": "Test:Gate", "pins": { "1": "OUT_SHORT", "2": "GND" } },
                    { "ref": "U2", "lib": "Test:Gate", "pins": { "1": "OUT_SHORT", "2": "TYPO_NET" } }
                ]
            }]
        });
        let doc: KicadJsonDoc = serde_json::from_value(doc_json).expect("doc");
        let mut sym_cache = HashMap::new();
        sym_cache.insert(
            "Test:Gate".to_string(),
            Ok(SymbolDetail {
                lib_id: "Test:Gate".to_string(),
                library: "Test".to_string(),
                name: "Gate".to_string(),
                properties: BTreeMap::new(),
                pins: vec![
                    SymbolPinDef {
                        number: "1".into(),
                        name: "Y".into(),
                        electrical_type: "output".into(),
                        rel_x: 0.0,
                        rel_y: 0.0,
                        angle: 0.0,
                        length: 2.54,
                    },
                    SymbolPinDef {
                        number: "2".into(),
                        name: "A".into(),
                        electrical_type: "input".into(),
                        rel_x: 0.0,
                        rel_y: 0.0,
                        angle: 0.0,
                        length: 2.54,
                    },
                ],
                raw_lib_symbols_entries: Vec::new(),
            }),
        );
        let mut issues = Vec::new();
        run_schematic_erc_matrix(&doc, &sym_cache, &mut issues);
        assert!(issues.iter().any(|i| i.rule_id == "ERC_PIN_DRIVER_CONFLICT"));
        assert!(issues.iter().any(|i| i.rule_id == "ERC_SINGLE_PIN_DANGLING_NET"));
        let (rep, _) = lint_kicad_json("test.json", "{\"project\":\"x\",\"blocks\":[]}", None, None);
        assert!(rep.ok);
    }
}

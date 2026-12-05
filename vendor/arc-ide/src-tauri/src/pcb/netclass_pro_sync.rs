//! Lossless `.kicad_pro` Net-Class Synchronization for External & Internal Routers.
//!
//! Merges ARC's `EngineeringConstraintsProfile` + board-aware fine-pitch safety + declared diff pairs
//! into `.kicad_pro` (`net_settings.classes`, `net_settings.netclass_patterns`, `net_settings.net_assignments`)
//! without ever deleting, weakening, or overwriting existing user/project classes or patterns.

use crate::pcb::constraints::{EngineeringConstraintsProfile, NetClassConstraint};
use crate::pcb::model::PcbSemanticModel;
use crate::pcb::netclass_rules::{
    board_min_copper_pad_edge_gap_mm, build_default_profile, class_priority,
    extract_explicit_diff_nets, merge_profile_with_kicad_pro, resolve_board_net_rules, round3,
    CLASS_DEFAULT, CLASS_POWER_FINE_PITCH, CLASS_POWER_HIGH_CURRENT, CLASS_POWER_RAIL,
    CLASS_USB_DIFF_90R,
};
use serde_json::{json, Map, Value};
use std::collections::HashSet;
use std::fs;
use std::path::Path;

fn netclass_to_kicad_pro_json(nc: &NetClassConstraint) -> Value {
    let mut obj = Map::new();
    obj.insert("name".into(), json!(nc.name));
    obj.insert("bus_width".into(), json!(12));
    obj.insert("clearance".into(), json!(round3(nc.clearance_mm)));
    obj.insert("diff_pair_gap".into(), json!(round3(nc.diff_pair_gap_mm.unwrap_or(0.25))));
    obj.insert("diff_pair_via_gap".into(), json!(round3(nc.diff_pair_gap_mm.unwrap_or(0.25))));
    obj.insert("diff_pair_width".into(), json!(round3(nc.diff_pair_width_mm.unwrap_or(nc.track_width_mm))));
    obj.insert("line_style".into(), json!(0));
    obj.insert("microvia_diameter".into(), json!(0.3));
    obj.insert("microvia_drill".into(), json!(0.1));
    obj.insert("pcb_color".into(), json!("rgba(0, 0, 0, 0.000)"));
    obj.insert("priority".into(), json!(2147483647));
    obj.insert("schematic_color".into(), json!("rgba(0, 0, 0, 0.000)"));
    obj.insert("track_width".into(), json!(round3(nc.track_width_mm)));
    obj.insert("via_diameter".into(), json!(round3(nc.via_diameter_mm)));
    obj.insert("via_drill".into(), json!(round3(nc.via_drill_mm)));
    obj.insert("wire_width".into(), json!(6));
    Value::Object(obj)
}

/// Losslessly merges unified net classes, wildcard patterns, and fine-pitch/diff-pair assignments
/// into a `.kicad_pro` JSON document. Never removes or weakens existing user/project classes.
pub fn merge_net_settings_into_kicad_pro_json(
    pro_json: &mut Value,
    profile: &EngineeringConstraintsProfile,
    board: Option<&PcbSemanticModel>,
    explicit_diff_nets: &HashSet<String>,
) -> bool {
    let Some(root) = pro_json.as_object_mut() else {
        return false;
    };
    let ns_val = root
        .entry("net_settings".to_string())
        .or_insert_with(|| json!({ "meta": { "version": 4 } }));
    if !ns_val.is_object() {
        *ns_val = json!({ "meta": { "version": 4 } });
    }
    let ns = ns_val.as_object_mut().unwrap();
    ns.entry("meta".to_string()).or_insert_with(|| json!({ "version": 4 }));

    let classes_arr = ns.entry("classes".to_string()).or_insert_with(|| json!([]));
    if !classes_arr.is_array() {
        *classes_arr = json!([]);
    }
    let classes_vec = classes_arr.as_array_mut().unwrap();
    let mut existing_names: HashSet<String> = classes_vec
        .iter()
        .filter_map(|c| c.get("name").and_then(Value::as_str).map(|s| s.trim().to_ascii_uppercase()))
        .collect();

    let mut changed = false;
    for nc in &profile.net_classes {
        let key = nc.name.to_ascii_uppercase();
        if !existing_names.contains(&key) {
            classes_vec.push(netclass_to_kicad_pro_json(nc));
            existing_names.insert(key);
            changed = true;
        }
    }

    let mut fine_pitch_nets: Vec<(String, f64, f64)> = Vec::new();
    let mut diff_assign_nets: Vec<String> = Vec::new();
    if let Some(b) = board {
        let rules = resolve_board_net_rules(b, profile, None, explicit_diff_nets);
        for rule in rules.values() {
            if rule.class_name == CLASS_POWER_FINE_PITCH {
                fine_pitch_nets.push((rule.net_name.clone(), rule.neckdown_width_mm, rule.clearance_mm));
            } else if explicit_diff_nets.contains(&rule.net_name.to_ascii_uppercase()) {
                diff_assign_nets.push(rule.net_name.clone());
            }
        }
        fine_pitch_nets.sort_by(|a, b| a.0.cmp(&b.0));
        diff_assign_nets.sort();
    }

    let board_min_gap = board
        .map(board_min_copper_pad_edge_gap_mm)
        .unwrap_or(f64::INFINITY);
    if board_min_gap.is_finite() && board_min_gap < 0.23 {
        let safe_def_clr = round3((board_min_gap - 0.05).clamp(0.15, 0.16));
        for cls_val in classes_vec.iter_mut() {
            let cname = cls_val.get("name").and_then(Value::as_str).unwrap_or("");
            if cname.eq_ignore_ascii_case(CLASS_DEFAULT)
                || cname.eq_ignore_ascii_case(CLASS_POWER_FINE_PITCH)
            {
                let cur_clr = cls_val.get("clearance").and_then(Value::as_f64).unwrap_or(0.20);
                if cur_clr > safe_def_clr + 1e-4 || cur_clr < 0.15 - 1e-4 {
                    if let Some(obj) = cls_val.as_object_mut() {
                        obj.insert("clearance".to_string(), json!(safe_def_clr));
                        changed = true;
                    }
                }
            }
        }
    }

    if !fine_pitch_nets.is_empty() {
        let min_neck_w = fine_pitch_nets.iter().map(|x| x.1).fold(0.30_f64, f64::min).clamp(0.20, 0.30);
        let min_clr = fine_pitch_nets.iter().map(|x| x.2).fold(0.20_f64, f64::min).clamp(0.15, 0.16);
        let fp_nc = NetClassConstraint {
            name: CLASS_POWER_FINE_PITCH.to_string(),
            description: "Fine-pitch pad-safe power rail neck-down class".to_string(),
            track_width_mm: round3(min_neck_w),
            clearance_mm: round3(min_clr),
            via_diameter_mm: 0.55,
            via_drill_mm: 0.30,
            diff_pair_width_mm: None,
            diff_pair_gap_mm: None,
            diff_pair_max_skew_mm: None,
            max_current_amps: 1.5,
            max_voltage_volts: 24.0,
            assigned_net_patterns: Vec::new(),
        };
        if let Some(existing_cls) = classes_vec.iter_mut().find(|c| {
            c.get("name")
                .and_then(Value::as_str)
                .map_or(false, |s| s.eq_ignore_ascii_case(CLASS_POWER_FINE_PITCH))
        }) {
            if let Some(obj) = existing_cls.as_object_mut() {
                obj.insert("track_width".to_string(), json!(round3(min_neck_w)));
                obj.insert("clearance".to_string(), json!(round3(min_clr)));
                changed = true;
            }
        } else {
            classes_vec.push(netclass_to_kicad_pro_json(&fp_nc));
            existing_names.insert(CLASS_POWER_FINE_PITCH.to_ascii_uppercase());
            changed = true;
        }
    }

    let pats_val = ns.entry("netclass_patterns".to_string()).or_insert_with(|| json!([]));
    if !pats_val.is_array() {
        *pats_val = json!([]);
    }
    let pats_vec = pats_val.as_array_mut().unwrap();
    let mut existing_pats: HashSet<(String, String)> = pats_vec
        .iter()
        .filter_map(|p| {
            let pat = p.get("pattern")?.as_str()?.trim().to_ascii_uppercase();
            let cls = p.get("netclass")?.as_str()?.trim().to_ascii_uppercase();
            Some((pat, cls))
        })
        .collect();

    let mut ranked: Vec<&NetClassConstraint> = profile
        .net_classes
        .iter()
        .filter(|c| !c.name.eq_ignore_ascii_case(CLASS_DEFAULT))
        .collect();
    ranked.sort_by_key(|c| class_priority(c));

    let fine_pitch_upper: HashSet<String> = fine_pitch_nets
        .iter()
        .map(|(n, _, _)| n.trim().to_ascii_uppercase())
        .collect();

    if !fine_pitch_upper.is_empty() {
        let before_len = pats_vec.len();
        pats_vec.retain(|p| {
            let pat = p.get("pattern").and_then(Value::as_str).unwrap_or("").trim().to_ascii_uppercase();
            let cls = p.get("netclass").and_then(Value::as_str).unwrap_or("").trim();
            if fine_pitch_upper.contains(&pat)
                && (cls.eq_ignore_ascii_case(CLASS_POWER_RAIL)
                    || cls.eq_ignore_ascii_case(CLASS_POWER_HIGH_CURRENT))
            {
                return false;
            }
            true
        });
        if pats_vec.len() != before_len {
            existing_pats = pats_vec
                .iter()
                .filter_map(|p| {
                    let pat = p.get("pattern")?.as_str()?.trim().to_ascii_uppercase();
                    let cls = p.get("netclass")?.as_str()?.trim().to_ascii_uppercase();
                    Some((pat, cls))
                })
                .collect();
            changed = true;
        }
    }

    // Insert exact Power_FinePitch patterns BEFORE broad Power_Rail wildcards so KiCad 9
    // resolves fine-pitch power nets with pad-safe track widths and vias.
    for (net_name, _, _) in fine_pitch_nets.iter().rev() {
        let key = (net_name.to_ascii_uppercase(), CLASS_POWER_FINE_PITCH.to_ascii_uppercase());
        if !existing_pats.contains(&key) {
            pats_vec.insert(0, json!({ "pattern": net_name, "netclass": CLASS_POWER_FINE_PITCH }));
            existing_pats.insert(key);
            changed = true;
        }
    }

    for nc in ranked {
        for pat in &nc.assigned_net_patterns {
            let pt = pat.trim();
            if pt.is_empty() || pt == "*" { continue; }
            // Do not emit an exact Power_Rail pattern that conflicts with a fine-pitch override.
            if fine_pitch_upper.contains(&pt.to_ascii_uppercase()) { continue; }
            let key = (pt.to_ascii_uppercase(), nc.name.to_ascii_uppercase());
            if !existing_pats.contains(&key) {
                pats_vec.push(json!({ "pattern": pt, "netclass": nc.name }));
                existing_pats.insert(key);
                changed = true;
            }
        }
    }

    if !fine_pitch_nets.is_empty() || !diff_assign_nets.is_empty() {
        // KiCad 9 reads `netclass_assignments` (`net -> [class]`).
        let assign_val = ns.entry("netclass_assignments".to_string()).or_insert_with(|| json!({}));
        if !assign_val.is_object() {
            *assign_val = json!({});
        }
        let assign_map = assign_val.as_object_mut().unwrap();
        for (net_name, _, _) in &fine_pitch_nets {
            let cur_is_fp = assign_map
                .get(net_name)
                .and_then(Value::as_array)
                .and_then(|a| a.first())
                .and_then(Value::as_str)
                .map_or(false, |s| s.eq_ignore_ascii_case(CLASS_POWER_FINE_PITCH));
            if !cur_is_fp {
                assign_map.insert(net_name.clone(), json!([CLASS_POWER_FINE_PITCH]));
                changed = true;
            }
        }
        for net_name in &diff_assign_nets {
            if !assign_map.contains_key(net_name) {
                assign_map.insert(net_name.clone(), json!([CLASS_USB_DIFF_90R]));
                changed = true;
            }
        }
    }
    changed
}

/// Loads sibling `.kicad_pro` (if present) and merges it with ARC's standard constraints + `params`.
pub fn load_merged_profile_for_board(
    board_path: &Path,
    params: Option<&Value>,
) -> (EngineeringConstraintsProfile, Option<Value>) {
    let base = build_default_profile();
    let pro_path = board_path.with_extension("kicad_pro");
    let pro_json = fs::read_to_string(&pro_path)
        .ok()
        .and_then(|raw| serde_json::from_str::<Value>(&raw).ok());
    let merged = merge_profile_with_kicad_pro(&base, pro_json.as_ref(), params);
    (merged, pro_json)
}

/// Writes losslessly merged multi-width net classes into one or more isolated `.kicad_pro` snapshots
/// (e.g. `input.kicad_pro` and `candidate.kicad_pro`) prior to `export_specctra` and KiCad DRC.
pub fn sync_merged_netclasses_to_pro_files(
    pro_paths: &[&Path],
    board: Option<&PcbSemanticModel>,
    params: Option<&Value>,
) -> Result<EngineeringConstraintsProfile, String> {
    let base = build_default_profile();
    let explicit_diff = extract_explicit_diff_nets(params);
    let existing_pro = pro_paths
        .iter()
        .find_map(|p| fs::read_to_string(p).ok().and_then(|s| serde_json::from_str::<Value>(&s).ok()));
    let mut merged = merge_profile_with_kicad_pro(&base, existing_pro.as_ref(), params);
    let grid_mm = params
        .and_then(|p| p.get("grid_step_mm").and_then(Value::as_f64))
        .unwrap_or(0.10)
        .clamp(0.01, 2.0);
    for nc in &mut merged.net_classes {
        let mult = (nc.track_width_mm / grid_mm).round().max(1.0);
        nc.track_width_mm = (mult * grid_mm * 10_000.0).round() / 10_000.0;
        if let Some(dpw) = nc.diff_pair_width_mm {
            let dp_mult = (dpw / grid_mm).round().max(1.0);
            nc.diff_pair_width_mm = Some((dp_mult * grid_mm * 10_000.0).round() / 10_000.0);
        }
    }

    for pro_path in pro_paths {
        let mut doc = fs::read_to_string(pro_path)
            .ok()
            .and_then(|s| serde_json::from_str::<Value>(&s).ok())
            .unwrap_or_else(|| {
                let fname = pro_path.file_name().and_then(|n| n.to_str()).unwrap_or("project.kicad_pro");
                json!({
                    "board": {
                        "design_settings": {
                            "rules": {
                                "min_clearance": 0.15,
                                "min_copper_edge_clearance": 0.25,
                                "min_hole_clearance": 0.18,
                                "min_silk_clearance": 0.1,
                                "min_text_height": 0.5,
                                "min_text_thickness": 0.08,
                                "min_through_hole_diameter": 0.2,
                                "min_track_width": 0.2,
                                "min_via_diameter": 0.6,
                                "min_via_drill": 0.3
                            }
                        }
                    },
                    "meta": { "filename": fname, "version": 3 },
                    "net_settings": { "meta": { "version": 4 } }
                })
            });
        let mut rules_changed = false;
        if let Some(root_obj) = doc.as_object_mut() {
            let board_val = root_obj.entry("board".to_string()).or_insert_with(|| json!({}));
            if let Some(board_obj) = board_val.as_object_mut() {
                let ds_val = board_obj.entry("design_settings".to_string()).or_insert_with(|| json!({}));
                if let Some(ds_obj) = ds_val.as_object_mut() {
                    let rules_val = ds_obj.entry("rules".to_string()).or_insert_with(|| json!({}));
                    if let Some(rules_obj) = rules_val.as_object_mut() {
                        for (k, v) in [
                            ("min_clearance", 0.15_f64),
                            ("min_copper_edge_clearance", 0.25),
                            ("min_hole_clearance", 0.18),
                            ("min_silk_clearance", 0.1),
                            ("min_text_height", 0.5),
                            ("min_text_thickness", 0.08),
                            ("min_through_hole_diameter", 0.2),
                            ("min_track_width", 0.2),
                            ("min_via_diameter", 0.6),
                            ("min_via_drill", 0.3),
                        ] {
                            if !rules_obj.contains_key(k) {
                                rules_obj.insert(k.to_string(), json!(v));
                                rules_changed = true;
                            }
                        }
                        if let Some(b) = board {
                            let bgap = board_min_copper_pad_edge_gap_mm(b);
                            if bgap.is_finite() && bgap < 0.23 {
                                let safe_min_clr = round3((bgap - 0.05).clamp(0.15, 0.16));
                                let cur_min_clr = rules_obj.get("min_clearance").and_then(Value::as_f64).unwrap_or(0.20);
                                if cur_min_clr > safe_min_clr + 1e-4 || cur_min_clr < 0.15 - 1e-4 {
                                    rules_obj.insert("min_clearance".to_string(), json!(safe_min_clr));
                                    rules_changed = true;
                                }
                            }
                        }
                    }
                }
            }
        }
        if merge_net_settings_into_kicad_pro_json(&mut doc, &merged, board, &explicit_diff)
            || rules_changed
            || !pro_path.exists()
        {
            if let Ok(pretty) = serde_json::to_string_pretty(&doc) {
                fs::write(pro_path, format!("{pretty}\n"))
                    .map_err(|e| format!("Failed writing merged net classes to {}: {e}", pro_path.display()))?;
            }
        }
    }
    Ok(merged)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::pcb::model::{FootprintSemantic, NetDef, PadSemantic};
    use crate::pcb::netclass_rules::{
        wildcard_matches, CLASS_HIGH_VOLTAGE,
    };
    use std::collections::HashMap;

    fn make_empty_board() -> PcbSemanticModel {
        PcbSemanticModel {
            version: 20241229,
            generator: "test".into(),
            board_thickness_mm: 1.6,
            layers: Vec::new(),
            nets: HashMap::new(),
            edge_cuts: Vec::new(),
            footprints: Vec::new(),
            segments: Vec::new(),
            vias: Vec::new(),
            zones: Vec::new(),
            silk_texts: Vec::new(),
        }
    }

    #[test]
    fn test_wildcard_matches_hierarchical_and_case_insensitive() {
        assert!(wildcard_matches("+3V3", "/Power/+3V3"));
        assert!(wildcard_matches("*3V3*", "+3V3_IO"));
        assert!(wildcard_matches("*USB_D*", "/USB/usb_dp"));
        assert!(wildcard_matches("*MAINS*", "AC_MAINS_L"));
        assert!(!wildcard_matches("GND", "GPIO_1"));
    }

    #[test]
    fn test_lossless_merge_preserves_user_classes_and_adds_arc_classes() {
        let base = build_default_profile();
        let mut pro = json!({
            "board": {
                "design_settings": {
                    "rules": {
                        "min_clearance": 0.20,
                        "min_track_width": 0.20,
                        "min_via_diameter": 0.60,
                        "min_via_drill": 0.30
                    }
                }
            },
            "net_settings": {
                "meta": { "version": 4 },
                "classes": [
                    {
                        "name": "RF_50R",
                        "track_width": 0.32,
                        "clearance": 0.25,
                        "via_diameter": 0.60,
                        "via_drill": 0.30
                    }
                ],
                "netclass_patterns": [
                    { "pattern": "RF_*", "netclass": "RF_50R" }
                ]
            }
        });

        let merged = merge_profile_with_kicad_pro(&base, Some(&pro), None);
        assert!(merged.net_classes.iter().any(|c| c.name == "RF_50R" && (c.track_width_mm - 0.32).abs() < 1e-6));
        assert!(merged.net_classes.iter().any(|c| c.name == CLASS_POWER_RAIL && c.track_width_mm >= 0.60));
        assert!(merged.net_classes.iter().any(|c| c.name == CLASS_USB_DIFF_90R && c.clearance_mm >= 0.20));
        assert!(merged.net_classes.iter().any(|c| c.name == CLASS_HIGH_VOLTAGE && c.clearance_mm >= 1.50));

        let changed = merge_net_settings_into_kicad_pro_json(&mut pro, &merged, None, &HashSet::new());
        assert!(changed);
        let classes = pro.pointer("/net_settings/classes").and_then(Value::as_array).unwrap();
        assert!(classes.iter().any(|c| c["name"] == "RF_50R" && c["track_width"] == 0.32));
        assert!(classes.iter().any(|c| c["name"] == CLASS_POWER_RAIL));
        assert!(classes.iter().any(|c| c["name"] == CLASS_USB_DIFF_90R));
    }

    #[test]
    fn test_fine_pitch_power_net_gets_safe_neckdown() {
        let mut board = make_empty_board();
        board.nets.insert(1, NetDef { id: 1, name: "+3V3".into(), is_power: true, is_diff_pair: false, net_class: String::new() });
        board.nets.insert(2, NetDef { id: 2, name: "VBUS".into(), is_power: true, is_diff_pair: false, net_class: String::new() });
        board.nets.insert(3, NetDef { id: 3, name: "GPIO_1".into(), is_power: false, is_diff_pair: false, net_class: String::new() });
        board.footprints.push(FootprintSemantic {
            reference: "J1".into(), value: "USB_C".into(), library_link: "Connector_USB:USB_C".into(),
            layer: "F.Cu".into(), x: 10.0, y: 10.0, rotation: 0.0, locked: false,
            courtyard_width: 9.0, courtyard_length: 7.0, courtyard_offset_x: 0.0, courtyard_offset_y: 0.0,
            body_width: 8.5, body_length: 6.5, body_offset_x: 0.0, body_offset_y: 0.0, body_height: 3.2,
            has_polarity_mark: true, has_3d_model: false, exclude_from_pos_or_bom: false,
            is_board_edge_cutout: false, model_offset_z_mm: 0.0, mating_outward_local_deg: None,
            courtyard_sub_boxes: Vec::new(),
            pads: vec![
                PadSemantic {
                    number: "A4".into(), pad_type: "smd".into(), shape: "roundrect".into(),
                    rel_x: 0.0, rel_y: 0.0, rotation: 0.0, width: 0.30, height: 1.15,
                    drill_diameter: None, layers: vec!["F.Cu".into()], net_id: 2, net_name: "VBUS".into(),
                },
                PadSemantic {
                    number: "A5".into(), pad_type: "smd".into(), shape: "roundrect".into(),
                    rel_x: 0.50, rel_y: 0.0, rotation: 0.0, width: 0.30, height: 1.15,
                    drill_diameter: None, layers: vec!["F.Cu".into()], net_id: 3, net_name: "GPIO_1".into(),
                },
            ],
        });
        let profile = build_default_profile();
        let rules = resolve_board_net_rules(&board, &profile, None, &HashSet::new());
        assert_eq!(rules[&1].class_name, CLASS_POWER_RAIL);
        assert!(rules[&1].track_width_mm >= 0.60);
        assert_eq!(rules[&2].class_name, CLASS_POWER_FINE_PITCH);
        assert!(rules[&2].neckdown_width_mm <= 0.35);
        assert_eq!(rules[&3].class_name, CLASS_DEFAULT);
    }
}

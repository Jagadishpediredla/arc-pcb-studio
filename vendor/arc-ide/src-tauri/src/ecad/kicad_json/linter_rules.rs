//! Block, component, symbol library, pin bounds, footprint, and power-flag lint rules (`LINT_KJ_003`..`008`).

use super::linter::{push_err, push_warn, KicadJsonLintIssue, ValidPinHint};
use super::schema::{valid_roles, KicadJsonBlock};
use crate::ecad::sym_lib::{get_symbol_detail, search_footprints, search_symbols, SymbolDetail};
use std::collections::{BTreeSet, HashMap};
use std::path::Path;

fn is_valid_ref(r: &str) -> bool {
    let trimmed = r.trim();
    if trimmed.is_empty() {
        return false;
    }
    if trimmed.starts_with('#') {
        return trimmed.len() >= 3;
    }
    let bytes = trimmed.as_bytes();
    let mut i = 0;
    while i < bytes.len() && bytes[i].is_ascii_alphabetic() {
        i += 1;
    }
    if i == 0 || i > 4 || i == bytes.len() {
        return false;
    }
    bytes[i..].iter().all(|b| b.is_ascii_digit())
}

fn is_valid_lib_id(lib: &str) -> bool {
    let Some((l, s)) = lib.trim().split_once(':') else {
        return false;
    };
    !l.trim().is_empty() && !s.trim().is_empty() && !s.contains(':')
}

fn is_valid_angle(a: f64) -> bool {
    let norm = ((a % 360.0) + 360.0) % 360.0;
    (norm - 0.0).abs() < 0.01
        || (norm - 90.0).abs() < 0.01
        || (norm - 180.0).abs() < 0.01
        || (norm - 270.0).abs() < 0.01
}

#[allow(clippy::too_many_arguments)]
pub(super) fn lint_block_list(
    scope: &str,
    blocks: &[KicadJsonBlock],
    symbols_dir: Option<&Path>,
    footprints_dir: Option<&Path>,
    seen_refs: &mut HashMap<String, String>,
    seen_uuids: &mut HashMap<String, String>,
    sym_cache: &mut HashMap<String, Result<SymbolDetail, String>>,
    fp_exists_cache: &mut HashMap<String, bool>,
    issues: &mut Vec<KicadJsonLintIssue>,
) {
    let mut power_out_nets: BTreeSet<String> = BTreeSet::new();
    let mut seen_block_ids: BTreeSet<String> = BTreeSet::new();

    for (bi, blk) in blocks.iter().enumerate() {
        let b_loc = format!("{}.blocks[{}]({})", scope, bi, blk.id);
        if blk.id.trim().is_empty() {
            push_err(
                issues,
                "LINT_KJ_002",
                Some(b_loc.clone()),
                None,
                "Block 'id' must be a non-empty identifier (e.g. 'PWR', 'MCU').".to_string(),
                Some("Set a short uppercase block id.".to_string()),
            );
        } else if !seen_block_ids.insert(blk.id.clone()) {
            push_warn(
                issues,
                "LINT_KJ_002",
                Some(b_loc.clone()),
                None,
                format!("Duplicate block id '{}' in {}.", blk.id, scope),
                Some("Use unique block ids per sheet.".to_string()),
                Vec::new(),
            );
        }
        if let Some(r) = blk.row {
            if !(1..=3).contains(&r) {
                push_warn(
                    issues,
                    "LINT_KJ_002",
                    Some(b_loc.clone()),
                    None,
                    format!("Block '{}' row '{}' clamped to 1..3 band (1=Power/Input, 2=MCU/Core, 3=Drivers/IO).", blk.id, r),
                    Some("Set row to 1 (Power/Input), 2 (MCU/Core), or 3 (Drivers/IO).".to_string()),
                    Vec::new(),
                );
            }
        }

        for comp in &blk.components {
            let ref_clean = comp.reference.trim();
            if !is_valid_ref(ref_clean) {
                push_err(
                    issues,
                    "LINT_KJ_002",
                    Some(b_loc.clone()),
                    Some(ref_clean.to_string()),
                    format!("Invalid component reference '{}' (expected e.g. U1, R12, C3).", ref_clean),
                    Some("Use standard KiCad reference format ^[A-Z]{1,4}[0-9]+$.".to_string()),
                );
            } else {
                let unit_num = comp.unit.unwrap_or(1);
                let key = format!("{}#{}", ref_clean.to_ascii_uppercase(), unit_num);
                if let Some(prev_loc) = seen_refs.insert(key, b_loc.clone()) {
                    push_err(
                        issues,
                        "LINT_KJ_005",
                        Some(b_loc.clone()),
                        Some(ref_clean.to_string()),
                        if comp.unit.is_some() {
                            format!("Duplicate reference designator '{}' unit {} (already defined in {}).", ref_clean, unit_num, prev_loc)
                        } else {
                            format!("Duplicate reference designator '{}' (already defined in {}).", ref_clean, prev_loc)
                        },
                        Some("Rename one of the duplicate references to a unique designator (or assign distinct 'unit' numbers for multi-unit ICs).".to_string()),
                    );
                }
            }

            if let Some(ref uid) = comp.id {
                let u = uid.trim();
                if !u.is_empty() {
                    if let Some(prev_ref) = seen_uuids.insert(u.to_string(), ref_clean.to_string()) {
                        push_err(
                            issues,
                            "LINT_KJ_005",
                            Some(b_loc.clone()),
                            Some(ref_clean.to_string()),
                            format!("Duplicate component id/uuid '{}' (already assigned to '{}').", u, prev_ref),
                            Some("Omit 'id' on newly added components so the compiler assigns a fresh UUID.".to_string()),
                        );
                    }
                }
            }

            if let Some(a) = comp.angle {
                if !is_valid_angle(a) {
                    push_err(
                        issues,
                        "LINT_KJ_002",
                        Some(b_loc.clone()),
                        Some(ref_clean.to_string()),
                        format!("Invalid rotation angle {}° on '{}'; expected 0, 90, 180, or 270.", a, ref_clean),
                        Some("Set angle to 0, 90, 180, or 270.".to_string()),
                    );
                }
            }
            if let Some(ref m) = comp.mirror {
                if !matches!(m.trim().to_ascii_lowercase().as_str(), "x" | "y" | "") {
                    push_err(
                        issues,
                        "LINT_KJ_002",
                        Some(b_loc.clone()),
                        Some(ref_clean.to_string()),
                        format!("Invalid mirror '{}' on '{}'; expected \"x\" or \"y\".", m, ref_clean),
                        Some("Set mirror to \"x\", \"y\", or omit.".to_string()),
                    );
                }
            }
            if let Some(ref role) = comp.role {
                let rl = role.trim().to_ascii_lowercase();
                if !rl.is_empty() && !valid_roles().contains(&rl.as_str()) {
                    push_warn(
                        issues,
                        "LINT_KJ_002",
                        Some(b_loc.clone()),
                        Some(ref_clean.to_string()),
                        format!("Unrecognized role '{}' on '{}'.", role, ref_clean),
                        Some(format!("Supported roles: {}.", valid_roles().join(", "))),
                        Vec::new(),
                    );
                }
            }

            let lib_clean = comp.lib.trim();
            if !is_valid_lib_id(lib_clean) {
                push_err(
                    issues,
                    "LINT_KJ_003",
                    Some(b_loc.clone()),
                    Some(ref_clean.to_string()),
                    format!("Invalid lib_id '{}' on '{}'; expected 'Library:Symbol' (e.g. 'Device:R').", lib_clean, ref_clean),
                    Some("Run ecad_lookup_library to obtain an official KiCad Library:Symbol ID.".to_string()),
                );
                continue;
            }

            if let Some(sdir) = symbols_dir {
                let detail_res = sym_cache
                    .entry(lib_clean.to_string())
                    .or_insert_with(|| get_symbol_detail(sdir, lib_clean));

                match detail_res {
                    Err(err_msg) => {
                        let query = lib_clean.split(':').nth(1).unwrap_or(lib_clean);
                        let suggestions: Vec<String> = search_symbols(sdir, query, None, 5)
                            .unwrap_or_default()
                            .into_iter()
                            .map(|m| m.lib_id)
                            .collect();
                        issues.push(KicadJsonLintIssue {
                            rule_id: "LINT_KJ_003".to_string(),
                            severity: "error".to_string(),
                            location: Some(b_loc.clone()),
                            component: Some(ref_clean.to_string()),
                            message: format!("Symbol '{}' not found on disk: {}", lib_clean, err_msg),
                            remediation: Some(if suggestions.is_empty() {
                                "Use ecad_lookup_library to pick a verified local KiCad symbol.".to_string()
                            } else {
                                format!("Replace '{}' with one of the suggested symbols.", lib_clean)
                            }),
                            valid_pins: Vec::new(),
                            suggestions,
                        });
                    }
                    Ok(detail) => {
                        let valid_pin_nums: BTreeSet<&str> =
                            detail.pins.iter().map(|p| p.number.as_str()).collect();
                        let valid_pin_names: BTreeSet<String> =
                            detail.pins.iter().map(|p| p.name.to_ascii_uppercase()).collect();

                        for (pin_key, net_val) in &comp.pins {
                            let pk = pin_key.trim();
                            let found = valid_pin_nums.contains(pk)
                                || valid_pin_names.contains(&pk.to_ascii_uppercase());
                            if !found {
                                let valid_pins: Vec<ValidPinHint> = detail
                                    .pins
                                    .iter()
                                    .take(64)
                                    .map(|p| ValidPinHint {
                                        num: p.number.clone(),
                                        name: p.name.clone(),
                                        electrical_type: p.electrical_type.clone(),
                                    })
                                    .collect();
                                issues.push(KicadJsonLintIssue {
                                    rule_id: "LINT_KJ_004".to_string(),
                                    severity: "error".to_string(),
                                    location: Some(b_loc.clone()),
                                    component: Some(ref_clean.to_string()),
                                    message: format!(
                                        "Symbol '{}' has {} pins, but '{}' defined invalid pin '{}'.",
                                        lib_clean,
                                        detail.pins.len(),
                                        ref_clean,
                                        pk
                                    ),
                                    remediation: Some(
                                        "Use edit_file to fix the pin number using valid_pins below.".to_string(),
                                    ),
                                    valid_pins,
                                    suggestions: Vec::new(),
                                });
                            } else if let Some(pin_def) = detail
                                .pins
                                .iter()
                                .find(|p| p.number == pk || p.name.eq_ignore_ascii_case(pk))
                            {
                                if pin_def.electrical_type.eq_ignore_ascii_case("power_out") {
                                    let nv = net_val.trim();
                                    if !nv.is_empty() && !nv.eq_ignore_ascii_case("NC") {
                                        power_out_nets.insert(nv.to_string());
                                    }
                                }
                            }
                        }
                    }
                }
            }

            if let (Some(fp_raw), Some(fdir)) = (comp.fp.as_deref(), footprints_dir) {
                let fp = fp_raw.trim();
                if !fp.is_empty() {
                    let exists = *fp_exists_cache.entry(fp.to_string()).or_insert_with(|| {
                        if let Some((lib, name)) = fp.split_once(':') {
                            let rel = std::path::PathBuf::from(format!("{}.pretty", lib))
                                .join(format!("{}.kicad_mod", name));
                            fdir.join(&rel).is_file()
                                || crate::ecad::cdn_libs::cdn_footprints_dir().join(&rel).is_file()
                        } else {
                            false
                        }
                    });
                    if !exists {
                        let q = fp.split(':').nth(1).unwrap_or(fp);
                        let mut suggestions: Vec<String> = search_footprints(fdir, q, 5)
                            .unwrap_or_default()
                            .into_iter()
                            .map(|f| f.footprint_id)
                            .collect();
                        if suggestions.is_empty() {
                            let lib_prefix = fp.split(':').next().unwrap_or("").to_ascii_lowercase();
                            let q_low = q.to_ascii_lowercase();
                            let tokens: Vec<&str> = q_low.split(|c: char| !c.is_ascii_alphanumeric()).filter(|t| t.len() >= 2).collect();
                            for cand in crate::ecad::cdn_libs::COMMON_FOOTPRINTS.iter() {
                                let cl = cand.to_ascii_lowercase();
                                if (!lib_prefix.is_empty() && cl.starts_with(&lib_prefix))
                                    || tokens.iter().any(|t| cl.contains(t))
                                {
                                    if !suggestions.iter().any(|s| s == cand) {
                                        suggestions.push((*cand).to_string());
                                        if suggestions.len() >= 5 { break; }
                                    }
                                }
                            }
                        }
                        issues.push(KicadJsonLintIssue {
                            rule_id: "LINT_KJ_008".to_string(),
                            severity: "error".to_string(),
                            location: Some(b_loc.clone()),
                            component: Some(ref_clean.to_string()),
                            message: format!(
                                "Footprint '{}' on '{}' was not found in local KiCad .pretty libraries or KiCad official CDN.",
                                fp, ref_clean
                            ),
                            remediation: Some(
                                "Fix footprint using ecad_lookup_library({ kind: 'footprint', query: ... }) or ecad_search_footprints before compiling.".to_string(),
                            ),
                            valid_pins: Vec::new(),
                            suggestions,
                        });
                    }
                }
            }
        }
    }

    for (bi, blk) in blocks.iter().enumerate() {
        for flag_net in &blk.power_flags {
            let fn_clean = flag_net.trim();
            if power_out_nets.contains(fn_clean) {
                push_warn(
                    issues,
                    "LINT_KJ_007",
                    Some(format!("{}.blocks[{}]({})", scope, bi, blk.id)),
                    None,
                    format!(
                        "power_flags includes '{}' which is already driven by a power_out pin (risk of KiCad power_pin_driving_power_out ERC error).",
                        fn_clean
                    ),
                    Some(format!(
                        "Remove '{}' from power_flags; only flag externally fed rails like +24V, VBUS, or GND.",
                        fn_clean
                    )),
                    Vec::new(),
                );
            }
        }
    }
}

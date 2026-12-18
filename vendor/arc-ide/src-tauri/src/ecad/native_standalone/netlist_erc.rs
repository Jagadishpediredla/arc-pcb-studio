//! Pure-Rust Schematic Netlist Extractor & Electrical Rules Check (ERC) Engine.
//! Zero `kicad-cli` dependency — operates directly on `.kicad_sch` S-expression AST.

use super::super::cache::project_cache_dir;
use super::super::custom_validation;
use super::super::project::{
    discover_project, EcadComponentSummary, EcadNetNode, EcadNetSummary, EcadNetlistData,
    EcadPinConnection,
};
use super::super::sch_ast::{get_schematic_ast, inspect_schematic, PlacedComponentInfo};
use super::super::sch_electrical_audit::audit_schematic_electrical_safety;
use super::super::validation::{
    merge_custom_violations, EcadValidationReport, EcadViolation, EcadViolationItem,
};
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::fs;
use std::path::{Path, PathBuf};

struct UnionFind {
    parent: Vec<usize>,
}

impl UnionFind {
    fn new(n: usize) -> Self {
        Self {
            parent: (0..n).collect(),
        }
    }
    fn find(&mut self, mut x: usize) -> usize {
        while self.parent[x] != x {
            self.parent[x] = self.parent[self.parent[x]];
            x = self.parent[x];
        }
        x
    }
    fn union(&mut self, a: usize, b: usize) {
        let ra = self.find(a);
        let rb = self.find(b);
        if ra != rb {
            self.parent[rb] = ra;
        }
    }
}

fn pt_key(x: f64, y: f64) -> (i64, i64) {
    // 0.05 mm quantization grid absorbs floating-point rounding between pin tips and wires
    ((x * 20.0).round() as i64, (y * 20.0).round() as i64)
}

fn point_on_segment(px: f64, py: f64, x1: f64, y1: f64, x2: f64, y2: f64, tol: f64) -> bool {
    let min_x = x1.min(x2) - tol;
    let max_x = x1.max(x2) + tol;
    let min_y = y1.min(y2) - tol;
    let max_y = y1.max(y2) + tol;
    if px < min_x || px > max_x || py < min_y || py > max_y {
        return false;
    }
    let dx = x2 - x1;
    let dy = y2 - y1;
    let len_sq = dx * dx + dy * dy;
    if len_sq < 1e-9 {
        return ((px - x1).hypot(py - y1)) <= tol;
    }
    let cross = ((px - x1) * dy - (py - y1) * dx).abs();
    (cross / len_sq.sqrt()) <= tol
}

fn is_power_flag(c: &PlacedComponentInfo) -> bool {
    c.reference.starts_with("#FLG")
        || c.value.eq_ignore_ascii_case("PWR_FLAG")
        || c.lib_id
            .rsplit(':')
            .next()
            .is_some_and(|n| n.eq_ignore_ascii_case("PWR_FLAG"))
}

fn is_power_symbol(c: &PlacedComponentInfo) -> bool {
    if is_power_flag(c) {
        return false;
    }
    c.reference.starts_with("#PWR") || c.lib_id.starts_with("power:")
}

fn is_virtual_symbol(c: &PlacedComponentInfo) -> bool {
    c.reference.starts_with('#') || is_power_symbol(c) || is_power_flag(c)
}

fn collect_sheet_paths(root_sch_path: &Path) -> Vec<PathBuf> {
    let mut sheets: Vec<PathBuf> = vec![root_sch_path.to_path_buf()];
    if let Some(parent) = root_sch_path.parent() {
        if let Ok(info) = discover_project(parent) {
            for s in info.sheets {
                let p = PathBuf::from(&s);
                if p.is_file() && !sheets.iter().any(|existing| existing == &p) {
                    sheets.push(p);
                }
            }
        }
    }
    sheets
}

/// Pure-Rust schematic netlist extraction across root + hierarchical sheets.
pub fn extract_netlist_native(root_sch_path: &Path) -> Result<EcadNetlistData, String> {
    if !root_sch_path.is_file() {
        return Err(format!(
            "Schematic file not found: {}",
            root_sch_path.display()
        ));
    }

    let sheet_paths = collect_sheet_paths(root_sch_path);

    struct NodeRegistry {
        pt_ids: HashMap<(usize, i64, i64), usize>,
        global_sym_ids: HashMap<String, usize>,
        local_sym_ids: HashMap<(usize, String), usize>,
        total_nodes: usize,
    }
    impl NodeRegistry {
        fn new() -> Self {
            Self {
                pt_ids: HashMap::new(),
                global_sym_ids: HashMap::new(),
                local_sym_ids: HashMap::new(),
                total_nodes: 0,
            }
        }
        fn reg_pt(&mut self, sheet_idx: usize, x: f64, y: f64, sp: &mut Vec<(f64, f64, usize)>) -> usize {
            let (kx, ky) = pt_key(x, y);
            if let Some(&id) = self.pt_ids.get(&(sheet_idx, kx, ky)) {
                return id;
            }
            let id = self.total_nodes;
            self.total_nodes += 1;
            self.pt_ids.insert((sheet_idx, kx, ky), id);
            sp.push((x, y, id));
            id
        }
        fn reg_global(&mut self, name: &str) -> usize {
            let key = name.trim().to_string();
            if let Some(&id) = self.global_sym_ids.get(&key) {
                return id;
            }
            let id = self.total_nodes;
            self.total_nodes += 1;
            self.global_sym_ids.insert(key, id);
            id
        }
        fn reg_local(&mut self, sheet_idx: usize, name: &str) -> usize {
            let key = (sheet_idx, name.trim().to_string());
            if let Some(&id) = self.local_sym_ids.get(&key) {
                return id;
            }
            let id = self.total_nodes;
            self.total_nodes += 1;
            self.local_sym_ids.insert(key, id);
            id
        }
    }
    let mut reg = NodeRegistry::new();
    let mut sheet_pts: Vec<Vec<(f64, f64, usize)>> = Vec::with_capacity(sheet_paths.len());

    struct PinEntry {
        node_id: usize,
        ref_des: String,
        pin_num: String,
        pin_name: String,
        pin_type: String,
    }

    let mut unions: Vec<(usize, usize)> = Vec::new();
    let mut label_priorities: Vec<(usize, u8, String)> = Vec::new();
    let mut all_components: BTreeMap<String, (PlacedComponentInfo, String, Vec<PinEntry>)> =
        BTreeMap::new();

    for (sheet_idx, sheet_path) in sheet_paths.iter().enumerate() {
        let ast = match get_schematic_ast(sheet_path) {
            Ok(a) => a,
            Err(_) => continue,
        };
        let sheet_name = sheet_path
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("/")
            .to_string();
        let mut sp: Vec<(f64, f64, usize)> = Vec::new();

        // 1. Register wires & union endpoints
        let mut wire_segs: Vec<(f64, f64, f64, f64, usize)> = Vec::with_capacity(ast.wires.len());
        for w in &ast.wires {
            let a = reg.reg_pt(sheet_idx, w.x1, w.y1, &mut sp);
            let b = reg.reg_pt(sheet_idx, w.x2, w.y2, &mut sp);
            unions.push((a, b));
            wire_segs.push((w.x1, w.y1, w.x2, w.y2, a));
        }

        // 2. Register junctions
        for j in &ast.junctions {
            reg.reg_pt(sheet_idx, j[0], j[1], &mut sp);
        }

        // 3. Register labels
        for lbl in &ast.labels {
            let p_id = reg.reg_pt(sheet_idx, lbl.x, lbl.y, &mut sp);
            let clean = lbl.text.trim().to_string();
            if clean.is_empty() {
                continue;
            }
            if lbl.kind == "global_label" {
                let g_id = reg.reg_global(&clean);
                unions.push((p_id, g_id));
                label_priorities.push((g_id, 2, clean));
            } else if lbl.kind == "hierarchical_label" {
                let g_id = reg.reg_global(&clean);
                unions.push((p_id, g_id));
                label_priorities.push((g_id, 3, clean));
            } else {
                let l_id = reg.reg_local(sheet_idx, &clean);
                unions.push((p_id, l_id));
                label_priorities.push((l_id, 4, clean));
            }
        }

        // 4. Register component pins & power symbols
        for comp in &ast.components {
            if is_power_symbol(comp) {
                let rail_name = comp.value.trim().to_string();
                if !rail_name.is_empty() {
                    let g_id = reg.reg_global(&rail_name);
                    label_priorities.push((g_id, 1, rail_name.clone()));
                    for pin in &comp.pins {
                        let p_id = reg.reg_pt(sheet_idx, pin.x, pin.y, &mut sp);
                        unions.push((p_id, g_id));
                    }
                }
                continue;
            }
            if is_power_flag(comp) {
                for pin in &comp.pins {
                    reg.reg_pt(sheet_idx, pin.x, pin.y, &mut sp);
                }
                continue;
            }
            if is_virtual_symbol(comp) {
                continue;
            }

            let mut pin_entries = Vec::with_capacity(comp.pins.len());
            for pin in &comp.pins {
                let p_id = reg.reg_pt(sheet_idx, pin.x, pin.y, &mut sp);
                pin_entries.push(PinEntry {
                    node_id: p_id,
                    ref_des: comp.reference.clone(),
                    pin_num: pin.pin_number.clone(),
                    pin_name: pin.pin_name.clone(),
                    pin_type: pin.electrical_type.clone(),
                });
            }

            let key = comp.reference.clone();
            if let Some((_, _, existing_pins)) = all_components.get_mut(&key) {
                // Multi-unit symbol: merge pins from additional units
                existing_pins.extend(pin_entries);
            } else {
                all_components.insert(key, (comp.clone(), format!("/{}", sheet_name), pin_entries));
            }
        }

        // 5. Connect any point (junction, pin, label, wire T-endpoint) lying directly on a wire segment
        for &(px, py, pid) in &sp {
            for &(x1, y1, x2, y2, wid) in &wire_segs {
                if pid != wid && point_on_segment(px, py, x1, y1, x2, y2, 0.08) {
                    unions.push((pid, wid));
                }
            }
        }

        sheet_pts.push(sp);
    }

    let mut uf = UnionFind::new(reg.total_nodes);
    for (a, b) in unions {
        uf.union(a, b);
    }

    // Choose best net name per connected component (lower priority number wins)
    let mut root_best_name: HashMap<usize, (u8, String)> = HashMap::new();
    for (node_id, prio, name) in label_priorities {
        let root = uf.find(node_id);
        match root_best_name.get(&root) {
            Some((cur_prio, cur_name)) if *cur_prio < prio || (*cur_prio == prio && cur_name <= &name) => {}
            _ => {
                root_best_name.insert(root, (prio, name));
            }
        }
    }

    // Collect pins per net root
    let mut root_nodes: BTreeMap<usize, Vec<EcadNetNode>> = BTreeMap::new();
    for (_ref_key, (_comp, _sheet, pins)) in &all_components {
        for p in pins {
            let root = uf.find(p.node_id);
            root_nodes.entry(root).or_default().push(EcadNetNode {
                ref_des: p.ref_des.clone(),
                pin: p.pin_num.clone(),
                pin_function: if p.pin_name.is_empty() || p.pin_name == "~" {
                    p.pin_type.clone()
                } else {
                    p.pin_name.clone()
                },
            });
        }
    }

    // Assign final names to every net root that has >= 1 pin (or explicit named net)
    let mut root_final_name: HashMap<usize, String> = HashMap::new();
    let mut used_names: BTreeSet<String> = BTreeSet::new();
    for (root, nodes) in &root_nodes {
        let named = root_best_name.get(root).map(|(_, n)| n.clone());
        let final_name = if let Some(n) = named {
            n
        } else if nodes.len() >= 2 {
            let first = &nodes[0];
            let candidate = format!("Net-({}-Pad{})", first.ref_des, first.pin);
            if used_names.contains(&candidate) {
                format!("{}_{}", candidate, root)
            } else {
                candidate
            }
        } else {
            // Single-pin unnamed net -> unconnected
            continue;
        };
        used_names.insert(final_name.clone());
        root_final_name.insert(*root, final_name);
    }

    // Build sorted EcadNetSummary list
    let mut nets_by_name: BTreeMap<String, Vec<EcadNetNode>> = BTreeMap::new();
    for (root, nodes) in root_nodes {
        if let Some(net_name) = root_final_name.get(&root) {
            nets_by_name
                .entry(net_name.clone())
                .or_default()
                .extend(nodes);
        }
    }

    let mut nets: Vec<EcadNetSummary> = Vec::with_capacity(nets_by_name.len());
    for (idx, (name, mut nodes)) in nets_by_name.into_iter().enumerate() {
        nodes.sort_by(|a, b| a.ref_des.cmp(&b.ref_des).then(a.pin.cmp(&b.pin)));
        nodes.dedup_by(|a, b| a.ref_des == b.ref_des && a.pin == b.pin);
        nets.push(EcadNetSummary {
            code: (idx + 1).to_string(),
            name,
            nodes,
        });
    }

    // Build EcadComponentSummary list
    let mut components: Vec<EcadComponentSummary> = Vec::with_capacity(all_components.len());
    for (_key, (comp, sheet_path, pins)) in all_components {
        let mut pin_conns: Vec<EcadPinConnection> = pins
            .into_iter()
            .map(|p| {
                let root = uf.find(p.node_id);
                EcadPinConnection {
                    pin_num: p.pin_num,
                    pin_name: p.pin_name,
                    pin_type: p.pin_type,
                    net_name: root_final_name.get(&root).cloned(),
                }
            })
            .collect();
        pin_conns.sort_by(|a, b| a.pin_num.cmp(&b.pin_num));
        components.push(EcadComponentSummary {
            reference: comp.reference,
            value: comp.value,
            footprint: comp.footprint,
            lib_id: comp.lib_id,
            sheet_path,
            pins: pin_conns,
        });
    }

    Ok(EcadNetlistData { components, nets })
}

/// Pure-Rust KiCad-compatible Electrical Rules Check (ERC) engine.
pub fn run_erc_native(
    project_root: &Path,
    sch_path: &Path,
) -> Result<EcadValidationReport, String> {
    if !sch_path.is_file() {
        return Err(format!("Schematic file not found: {}", sch_path.display()));
    }

    let ast = get_schematic_ast(sch_path)?;
    let summary = inspect_schematic(sch_path)?;
    let netlist = extract_netlist_native(sch_path)?;

    let mut violations: Vec<EcadViolation> = Vec::new();

    // 1. Unannotated references (e.g., R?, U?)
    for uref in &summary.health.unannotated_refs {
        let pos = ast
            .components
            .iter()
            .find(|c| &c.reference == uref)
            .map(|c| (c.x, c.y));
        violations.push(EcadViolation {
            severity: "error".to_string(),
            rule_type: "unannotated".to_string(),
            description: format!("Symbol '{}' is not annotated.", uref),
            excluded: false,
            items: vec![EcadViolationItem {
                description: format!("Symbol {} at schematic", uref),
                pos_x: pos.map(|p| p.0),
                pos_y: pos.map(|p| p.1),
                uuid: None,
            }],
        });
    }

    // 2. Duplicate reference designators (excluding multi-unit same-lib symbols)
    let mut ref_locations: HashMap<String, Vec<(String, f64, f64)>> = HashMap::new();
    for c in &ast.components {
        if is_virtual_symbol(c) || c.reference.ends_with('?') {
            continue;
        }
        ref_locations
            .entry(c.reference.clone())
            .or_default()
            .push((c.lib_id.clone(), c.x, c.y));
    }
    for (ref_des, locs) in &ref_locations {
        if locs.len() > 1 {
            let distinct_libs: BTreeSet<&str> = locs.iter().map(|(l, _, _)| l.as_str()).collect();
            if distinct_libs.len() > 1 {
                violations.push(EcadViolation {
                    severity: "error".to_string(),
                    rule_type: "duplicate_reference".to_string(),
                    description: format!(
                        "Duplicate reference designator '{}' used by different symbols ({}).",
                        ref_des,
                        distinct_libs.into_iter().collect::<Vec<_>>().join(", ")
                    ),
                    excluded: false,
                    items: locs
                        .iter()
                        .map(|(lib, x, y)| EcadViolationItem {
                            description: format!("{} ({})", ref_des, lib),
                            pos_x: Some(*x),
                            pos_y: Some(*y),
                            uuid: None,
                        })
                        .collect(),
                });
            }
        }
    }

    // 3. Electrical safety & power rail short audit
    let wire_tuples: Vec<(f64, f64, f64, f64)> =
        ast.wires.iter().map(|w| (w.x1, w.y1, w.x2, w.y2)).collect();
    let label_tuples: Vec<(String, String, f64, f64)> = ast
        .labels
        .iter()
        .map(|l| (l.kind.clone(), l.text.clone(), l.x, l.y))
        .collect();
    let safety = audit_schematic_electrical_safety(&ast.components, &wire_tuples, &label_tuples);

    for short_msg in safety.power_rail_shorts {
        violations.push(EcadViolation {
            severity: "error".to_string(),
            rule_type: "power_rail_short".to_string(),
            description: short_msg.clone(),
            excluded: false,
            items: vec![EcadViolationItem {
                description: short_msg,
                pos_x: None,
                pos_y: None,
                uuid: None,
            }],
        });
    }
    for err_msg in safety.safety_and_rail_errors {
        violations.push(EcadViolation {
            severity: "error".to_string(),
            rule_type: "electrical_safety".to_string(),
            description: err_msg.clone(),
            excluded: false,
            items: vec![EcadViolationItem {
                description: err_msg,
                pos_x: None,
                pos_y: None,
                uuid: None,
            }],
        });
    }
    for warn_msg in safety.electrical_warnings {
        violations.push(EcadViolation {
            severity: "warning".to_string(),
            rule_type: "electrical_warning".to_string(),
            description: warn_msg.clone(),
            excluded: false,
            items: vec![EcadViolationItem {
                description: warn_msg,
                pos_x: None,
                pos_y: None,
                uuid: None,
            }],
        });
    }

    // 4. Pin-to-pin electrical conflict matrix on each net (output/output, power_out/power_out)
    let mut pin_type_lookup: HashMap<(String, String), (String, f64, f64)> = HashMap::new();
    for c in &ast.components {
        for p in &c.pins {
            pin_type_lookup.insert(
                (c.reference.clone(), p.pin_number.clone()),
                (p.electrical_type.clone(), p.x, p.y),
            );
        }
    }

    for net in &netlist.nets {
        let mut outputs: Vec<(&EcadNetNode, f64, f64)> = Vec::new();
        let mut power_outs: Vec<(&EcadNetNode, f64, f64)> = Vec::new();
        for node in &net.nodes {
            if let Some((etype, px, py)) =
                pin_type_lookup.get(&(node.ref_des.clone(), node.pin.clone()))
            {
                if etype == "output" {
                    outputs.push((node, *px, *py));
                } else if etype == "power_out" {
                    power_outs.push((node, *px, *py));
                }
            }
        }
        if outputs.len() >= 2 {
            violations.push(EcadViolation {
                severity: "error".to_string(),
                rule_type: "pin_to_pin".to_string(),
                description: format!(
                    "Pins of type Output and Output are connected on net '{}'.",
                    net.name
                ),
                excluded: false,
                items: outputs
                    .iter()
                    .map(|(n, x, y)| EcadViolationItem {
                        description: format!("{} pin {} ({})", n.ref_des, n.pin, n.pin_function),
                        pos_x: Some(*x),
                        pos_y: Some(*y),
                        uuid: None,
                    })
                    .collect(),
            });
        }
        if power_outs.len() >= 2 {
            violations.push(EcadViolation {
                severity: "error".to_string(),
                rule_type: "pin_to_pin".to_string(),
                description: format!(
                    "Pins of type Power Output and Power Output are connected on net '{}'.",
                    net.name
                ),
                excluded: false,
                items: power_outs
                    .iter()
                    .map(|(n, x, y)| EcadViolationItem {
                        description: format!("{} pin {} ({})", n.ref_des, n.pin, n.pin_function),
                        pos_x: Some(*x),
                        pos_y: Some(*y),
                        uuid: None,
                    })
                    .collect(),
            });
        }
    }

    // 5. Floating unconnected pins (excluding no_connect markers)
    for fp in summary.health.floating_pins.iter().take(40) {
        violations.push(EcadViolation {
            severity: "warning".to_string(),
            rule_type: "pin_not_connected".to_string(),
            description: format!("Pin not connected: {}", fp),
            excluded: false,
            items: vec![EcadViolationItem {
                description: fp.clone(),
                pos_x: None,
                pos_y: None,
                uuid: None,
            }],
        });
    }

    // 6. Dangling wires & single-pin labels
    for dw in summary.health.dangling_wires.iter().take(25) {
        violations.push(EcadViolation {
            severity: "warning".to_string(),
            rule_type: "wire_dangling".to_string(),
            description: format!("Wire endpoint not connected at ({:.2}, {:.2}) mm.", dw[0], dw[1]),
            excluded: false,
            items: vec![EcadViolationItem {
                description: "Dangling wire end".to_string(),
                pos_x: Some(dw[0]),
                pos_y: Some(dw[1]),
                uuid: None,
            }],
        });
    }
    for sl in summary.health.single_pin_labels.iter().take(25) {
        violations.push(EcadViolation {
            severity: "warning".to_string(),
            rule_type: "label_dangling".to_string(),
            description: format!("Label '{}' is connected to only one point.", sl),
            excluded: false,
            items: vec![EcadViolationItem {
                description: format!("Label {}", sl),
                pos_x: None,
                pos_y: None,
                uuid: None,
            }],
        });
    }

    let error_count = violations
        .iter()
        .filter(|v| !v.excluded && v.severity == "error")
        .count();
    let warning_count = violations
        .iter()
        .filter(|v| !v.excluded && v.severity == "warning")
        .count();

    let cache_dir = project_cache_dir(project_root)?;
    let out_json = cache_dir.join(format!("erc_native_{}.json", uuid::Uuid::new_v4()));
    let out_str = out_json.to_string_lossy().to_string();

    let mut report = EcadValidationReport {
        kind: "erc".to_string(),
        target_path: sch_path.to_string_lossy().to_string(),
        passed: error_count == 0,
        error_count,
        warning_count,
        exclusion_count: 0,
        violations,
        raw_report_path: out_str.clone(),
    };

    if let Ok(extra) = custom_validation::schematic_violations(sch_path) {
        merge_custom_violations(&mut report, extra);
    }

    if let Ok(serialized) = serde_json::to_string_pretty(&report) {
        let _ = fs::write(&out_json, serialized);
    }

    Ok(report)
}

//! S-Expression Topological Net Graph Builder (Single/Multi-Sheet Schematic + PCB).
//!
//! Parses KiCad 9 `.kicad_sch` (recursively traversing child hierarchical sheets) and `.kicad_pcb`
//! into canonical union-find electrical node graphs with zero external dependencies.

use super::net_types::*;
use super::sch_ast::{get_schematic_ast, PlacedComponentInfo};
use super::sym_lib::{arg_str, as_f64, head_name, list_items};
use crate::pcb::model::PcbBoard;
use crate::pcb::sexpr::parse_sexpr;
use crate::pcb::validator_connectivity::IndependentConnectivityValidator;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone)]
pub struct SheetChildRef {
    pub sheet_name: String,
    pub file_path: PathBuf,
    pub pins: Vec<(String, f64, f64)>,
}

struct Dsu {
    parent: Vec<usize>,
}

impl Dsu {
    fn new(n: usize) -> Self {
        Self { parent: (0..n).collect() }
    }
    fn find(&mut self, i: usize) -> usize {
        if self.parent[i] == i {
            i
        } else {
            let r = self.find(self.parent[i]);
            self.parent[i] = r;
            r
        }
    }
    fn union(&mut self, a: usize, b: usize) {
        let ra = self.find(a);
        let rb = self.find(b);
        if ra != rb {
            self.parent[ra] = rb;
        }
    }
}

fn point_on_segment(px: f64, py: f64, x1: f64, y1: f64, x2: f64, y2: f64) -> bool {
    if px < x1.min(x2) - 0.05
        || px > x1.max(x2) + 0.05
        || py < y1.min(y2) - 0.05
        || py > y1.max(y2) + 0.05
    {
        return false;
    }
    let dx = x2 - x1;
    let dy = y2 - y1;
    let len2 = dx * dx + dy * dy;
    if len2 < 1e-6 {
        return (px - x1).hypot(py - y1) <= 0.05;
    }
    ((px - x1) * dy - (py - y1) * dx).abs() / len2.sqrt() <= 0.05
}

pub fn parse_child_sheets(sch_path: &Path) -> Vec<SheetChildRef> {
    let Ok(raw) = fs::read_to_string(sch_path) else { return Vec::new(); };
    let Ok(ast) = lexpr::from_str(&raw) else { return Vec::new(); };
    let parent_dir = sch_path.parent().unwrap_or_else(|| Path::new("."));
    let mut out = Vec::new();
    for item in list_items(&ast).unwrap_or_default() {
        if head_name(item) != Some("sheet") {
            continue;
        }
        let (mut sheet_name, mut sheet_file, mut pins) = (String::new(), String::new(), Vec::new());
        for ch in list_items(item).unwrap_or_default() {
            match head_name(ch) {
                Some("property") => {
                    let k = arg_str(ch, 1).unwrap_or_default();
                    let v = arg_str(ch, 2).unwrap_or_default().to_string();
                    if k.eq_ignore_ascii_case("Sheetname") { sheet_name = v; }
                    else if k.eq_ignore_ascii_case("Sheetfile") { sheet_file = v; }
                }
                Some("pin") => {
                    if let Some(pname) = arg_str(ch, 1) {
                        for sub in list_items(ch).unwrap_or_default() {
                            if head_name(sub) == Some("at") {
                                let items = list_items(sub).unwrap_or_default();
                                if let (Some(x), Some(y)) = (
                                    items.get(1).and_then(|v| as_f64(v)),
                                    items.get(2).and_then(|v| as_f64(v)),
                                ) {
                                    pins.push((pname.to_string(), x, y));
                                }
                            }
                        }
                    }
                }
                _ => {}
            }
        }
        if !sheet_file.is_empty() {
            let full = parent_dir.join(&sheet_file);
            if full.exists() {
                out.push(SheetChildRef {
                    sheet_name: if sheet_name.is_empty() { sheet_file } else { sheet_name },
                    file_path: full,
                    pins,
                });
            }
        }
    }
    out
}

#[derive(Clone)]
enum GraphNodeKind {
    Pin(NetPinEndpoint),
    PowerSym { rail: String, is_pwr_flag: bool, x: f64, y: f64, sheet: String },
    Junction(NetPoint),
    WireEnd(NetPoint),
    Label(NetLabelInfo),
    SheetPin { name: String },
}

impl SchematicNetGraph {
    pub fn from_schematic(root_path: &Path) -> Result<Self, String> {
        Self::from_schematic_with_draft(root_path, None)
    }

    pub(super) fn from_schematic_with_draft(
        root_path: &Path,
        mut draft: Option<super::sch_ast::ParsedSchematicAst>,
    ) -> Result<Self, String> {
        let mut queue: Vec<(String, PathBuf)> = vec![("Root".into(), root_path.to_path_buf())];
        let mut visited: HashSet<PathBuf> = HashSet::new();
        let mut sheets_loaded = Vec::new();
        while let Some((sname, spath)) = queue.pop() {
            let canon = fs::canonicalize(&spath).unwrap_or_else(|_| spath.clone());
            if !visited.insert(canon) { continue; }
            let ast = match draft.take() {
                Some(ast) => ast,
                None => get_schematic_ast(&spath)?,
            };
            let children = parse_child_sheets(&spath);
            for ch in &children {
                queue.push((ch.sheet_name.clone(), ch.file_path.clone()));
            }
            sheets_loaded.push((sname, spath, ast, children));
        }

        let mut nodes: Vec<GraphNodeKind> = Vec::new();
        let mut all_wires: Vec<(usize, NetWireSeg)> = Vec::new();
        let mut all_components: Vec<(String, PlacedComponentInfo)> = Vec::new();
        let mut sheet_files: Vec<String> = Vec::new();

        let mut sheet_coord_nodes: HashMap<(String, i64, i64), Vec<usize>> = HashMap::new();
        let mut sheet_local_labels: HashMap<(String, String), Vec<usize>> = HashMap::new();
        let mut global_labels: HashMap<String, Vec<usize>> = HashMap::new();
        let mut power_rails: HashMap<String, Vec<usize>> = HashMap::new();
        let mut hier_labels: HashMap<(String, String), Vec<usize>> = HashMap::new();
        let mut sheet_pins: HashMap<(String, String), Vec<usize>> = HashMap::new();
        let mut sheet_wires: HashMap<String, Vec<(usize, usize, NetWireSeg)>> = HashMap::new();

        for (sheet_name, spath, ast, children) in sheets_loaded {
            sheet_files.push(spath.to_string_lossy().to_string());
            let nc_set: HashSet<(i64, i64)> = ast.no_connects.iter().map(|p| quant_key(p[0], p[1])).collect();

            for comp in ast.components {
                let is_pwr = is_power_symbol_comp(&comp);
                let is_flag = comp.lib_id.to_uppercase().ends_with(":PWR_FLAG")
                    || comp.value.eq_ignore_ascii_case("PWR_FLAG");
                if is_pwr {
                    let rail: String = if is_flag {
                        "PWR_FLAG".into()
                    } else if !comp.value.trim().is_empty() {
                        comp.value.trim().into()
                    } else {
                        comp.lib_id.trim_start_matches("power:").into()
                    };
                    for pin in &comp.pins {
                        let idx = nodes.len();
                        nodes.push(GraphNodeKind::PowerSym { rail: rail.clone(), is_pwr_flag: is_flag, x: pin.x, y: pin.y, sheet: sheet_name.clone() });
                        let (qx, qy) = quant_key(pin.x, pin.y);
                        sheet_coord_nodes.entry((sheet_name.clone(), qx, qy)).or_default().push(idx);
                        if !is_flag { power_rails.entry(rail.clone()).or_default().push(idx); }
                    }
                } else {
                    for pin in &comp.pins {
                        let (qx, qy) = quant_key(pin.x, pin.y);
                        let ep = NetPinEndpoint {
                            reference: comp.reference.clone(),
                            value: comp.value.clone(),
                            lib_id: comp.lib_id.clone(),
                            pin_number: pin.pin_number.clone(),
                            pin_name: pin.pin_name.clone(),
                            electrical_type: pin.electrical_type.clone(),
                            x: pin.x,
                            y: pin.y,
                            sheet: sheet_name.clone(),
                            no_connect: nc_set.contains(&(qx, qy)),
                        };
                        let idx = nodes.len();
                        nodes.push(GraphNodeKind::Pin(ep));
                        sheet_coord_nodes.entry((sheet_name.clone(), qx, qy)).or_default().push(idx);
                    }
                    all_components.push((sheet_name.clone(), comp));
                }
            }

            for j in &ast.junctions {
                let idx = nodes.len();
                nodes.push(GraphNodeKind::Junction(NetPoint { x: j[0], y: j[1], sheet: sheet_name.clone() }));
                let (qx, qy) = quant_key(j[0], j[1]);
                sheet_coord_nodes.entry((sheet_name.clone(), qx, qy)).or_default().push(idx);
            }
            for lbl in &ast.labels {
                let idx = nodes.len();
                nodes.push(GraphNodeKind::Label(NetLabelInfo {
                    kind: lbl.kind.clone(), text: lbl.text.clone(), x: lbl.x, y: lbl.y, sheet: sheet_name.clone(),
                }));
                let (qx, qy) = quant_key(lbl.x, lbl.y);
                sheet_coord_nodes.entry((sheet_name.clone(), qx, qy)).or_default().push(idx);
                match lbl.kind.as_str() {
                    "global_label" | "global" => global_labels.entry(lbl.text.clone()).or_default().push(idx),
                    "hierarchical_label" | "hierarchical" => hier_labels.entry((sheet_name.clone(), lbl.text.clone())).or_default().push(idx),
                    _ => sheet_local_labels.entry((sheet_name.clone(), lbl.text.clone())).or_default().push(idx),
                }
            }
            for ch in &children {
                for (pname, px, py) in &ch.pins {
                    let idx = nodes.len();
                    nodes.push(GraphNodeKind::SheetPin { name: pname.clone() });
                    let (qx, qy) = quant_key(*px, *py);
                    sheet_coord_nodes.entry((sheet_name.clone(), qx, qy)).or_default().push(idx);
                    sheet_pins.entry((ch.sheet_name.clone(), pname.clone())).or_default().push(idx);
                }
            }
            for w in &ast.wires {
                let i1 = nodes.len();
                nodes.push(GraphNodeKind::WireEnd(NetPoint { x: w.x1, y: w.y1, sheet: sheet_name.clone() }));
                let i2 = nodes.len();
                nodes.push(GraphNodeKind::WireEnd(NetPoint { x: w.x2, y: w.y2, sheet: sheet_name.clone() }));
                let (q1x, q1y) = quant_key(w.x1, w.y1);
                let (q2x, q2y) = quant_key(w.x2, w.y2);
                sheet_coord_nodes.entry((sheet_name.clone(), q1x, q1y)).or_default().push(i1);
                sheet_coord_nodes.entry((sheet_name.clone(), q2x, q2y)).or_default().push(i2);
                let seg = NetWireSeg { x1: w.x1, y1: w.y1, x2: w.x2, y2: w.y2, sheet: sheet_name.clone() };
                all_wires.push((i1, seg.clone()));
                sheet_wires.entry(sheet_name.clone()).or_default().push((i1, i2, seg));
            }
        }

        let mut dsu = Dsu::new(nodes.len());
        for idxs in sheet_coord_nodes.values() {
            for w in idxs.windows(2) { dsu.union(w[0], w[1]); }
        }
        for (sheet_name, wlist) in &sheet_wires {
            for (i1, i2, seg) in wlist {
                dsu.union(*i1, *i2);
                for (n_idx, node) in nodes.iter().enumerate() {
                    let pt = match node {
                        GraphNodeKind::Junction(p) if &p.sheet == sheet_name => Some((p.x, p.y)),
                        GraphNodeKind::Pin(ep) if &ep.sheet == sheet_name => Some((ep.x, ep.y)),
                        GraphNodeKind::Label(l) if &l.sheet == sheet_name => Some((l.x, l.y)),
                        GraphNodeKind::PowerSym { x, y, sheet, .. } if sheet == sheet_name => Some((*x, *y)),
                        _ => None,
                    };
                    if let Some((px, py)) = pt {
                        if point_on_segment(px, py, seg.x1, seg.y1, seg.x2, seg.y2) {
                            dsu.union(*i1, n_idx);
                        }
                    }
                }
            }
        }
        for grp in sheet_local_labels.values() { for w in grp.windows(2) { dsu.union(w[0], w[1]); } }
        for grp in global_labels.values() { for w in grp.windows(2) { dsu.union(w[0], w[1]); } }
        for (rail, grp) in &power_rails {
            for w in grp.windows(2) { dsu.union(w[0], w[1]); }
            if let Some(g_idxs) = global_labels.get(rail) {
                if let (Some(&a), Some(&b)) = (grp.first(), g_idxs.first()) { dsu.union(a, b); }
            }
        }
        for (key, h_idxs) in &hier_labels {
            for w in h_idxs.windows(2) { dsu.union(w[0], w[1]); }
            if let Some(sp_idxs) = sheet_pins.get(key) {
                if let (Some(&a), Some(&b)) = (h_idxs.first(), sp_idxs.first()) { dsu.union(a, b); }
                for w in sp_idxs.windows(2) { dsu.union(w[0], w[1]); }
            }
        }

        let mut groups: BTreeMap<usize, Vec<usize>> = BTreeMap::new();
        for i in 0..nodes.len() { groups.entry(dsu.find(i)).or_default().push(i); }
        let mut wire_by_root: HashMap<usize, Vec<NetWireSeg>> = HashMap::new();
        for (i1, seg) in all_wires { wire_by_root.entry(dsu.find(i1)).or_default().push(seg); }

        let mut nets = Vec::new();
        let mut pin_to_net: HashMap<(String, String), usize> = HashMap::new();
        let mut comp_pins: HashMap<String, Vec<NetPinEndpoint>> = HashMap::new();

        for (root, member_idxs) in groups {
            let (mut pins, mut junctions, mut labels) = (Vec::new(), Vec::new(), Vec::new());
            let (mut pwr_name, mut global_name, mut hier_name, mut local_name) = (None, None, None, None);
            let mut has_pwr_flag = false;

            for idx in member_idxs {
                match &nodes[idx] {
                    GraphNodeKind::Pin(ep) => {
                        pins.push(ep.clone());
                        comp_pins.entry(ep.reference.to_uppercase()).or_default().push(ep.clone());
                    }
                    GraphNodeKind::PowerSym { rail, is_pwr_flag, .. } => {
                        if *is_pwr_flag { has_pwr_flag = true; } else if pwr_name.is_none() { pwr_name = Some(rail.clone()); }
                    }
                    GraphNodeKind::Junction(j) => junctions.push(j.clone()),
                    GraphNodeKind::Label(l) => {
                        if (l.kind == "global_label" || l.kind == "global") && global_name.is_none() { global_name = Some(l.text.clone()); }
                        else if (l.kind == "hierarchical_label" || l.kind == "hierarchical") && hier_name.is_none() { hier_name = Some(l.text.clone()); }
                        else if local_name.is_none() { local_name = Some(l.text.clone()); }
                        labels.push(l.clone());
                    }
                    GraphNodeKind::SheetPin { name } => { if hier_name.is_none() { hier_name = Some(name.clone()); } }
                    GraphNodeKind::WireEnd(_) => {}
                }
            }

            let wires = wire_by_root.remove(&root).unwrap_or_default();
            if pins.is_empty() && labels.is_empty() && pwr_name.is_none() && wires.is_empty() { continue; }
            pins.sort_by(|a, b| a.reference.cmp(&b.reference).then(a.pin_number.cmp(&b.pin_number)));
            let has_power_sym = pwr_name.is_some();
            let name = pwr_name.or(global_name).or(hier_name).or(local_name).unwrap_or_else(|| {
                pins.first()
                    .map(|f| format!("Net-({}-Pad{})", f.reference, f.pin_number))
                    .unwrap_or_else(|| format!("Net-Unconnected-{}", nets.len() + 1))
            });
            let kind = classify_net_kind(&name, pins.len(), has_power_sym);
            let net_idx = nets.len();
            for ep in &pins { pin_to_net.insert((ep.reference.to_uppercase(), ep.pin_number.clone()), net_idx); }
            nets.push(NetRecord { id: net_idx + 1, name, kind, pins, junctions, wires, labels, has_pwr_flag });
        }
        for plist in comp_pins.values_mut() { plist.sort_by(|a, b| a.pin_number.cmp(&b.pin_number)); }

        Ok(Self {
            root_file: root_path.to_string_lossy().to_string(),
            sheet_files,
            components: all_components,
            nets,
            pin_to_net,
            comp_pins,
        })
    }
}

impl PcbNetGraph {
    pub fn from_pcb(pcb_path: &Path) -> Result<Self, String> {
        let raw = fs::read_to_string(pcb_path)
            .map_err(|e| format!("Failed reading .kicad_pcb '{}': {}", pcb_path.display(), e))?;
        let ast = parse_sexpr(&raw)?;
        let board = PcbBoard::from_ast(&ast)?;
        let connectivity = IndependentConnectivityValidator::validate(&board);

        let unrouted_ids: HashSet<u32> = connectivity.unrouted_airwires.iter().map(|a| a.net_id).collect();
        let zone_ids: HashSet<u32> = board.zones.iter().map(|z| z.net_id).collect();
        let mut track_counts: HashMap<u32, usize> = HashMap::new();
        for seg in &board.segments { *track_counts.entry(seg.net_id).or_default() += 1; }
        let mut via_counts: HashMap<u32, usize> = HashMap::new();
        for v in &board.vias { *via_counts.entry(v.net_id).or_default() += 1; }

        let mut pads_by_net: BTreeMap<u32, Vec<PcbPadEndpoint>> = BTreeMap::new();
        let mut pad_to_net: HashMap<(String, String), String> = HashMap::new();
        let mut footprints: HashSet<String> = HashSet::new();

        for fp in &board.footprints {
            let ref_u = fp.reference.trim().to_uppercase();
            if !ref_u.is_empty() && !ref_u.starts_with('#') { footprints.insert(ref_u.clone()); }
            for pad in &fp.pads {
                let net_name = if pad.net_id == 0 {
                    String::new()
                } else if !pad.net_name.is_empty() {
                    pad.net_name.clone()
                } else {
                    board.nets.get(&pad.net_id).map(|n| n.name.clone()).unwrap_or_default()
                };
                if !net_name.is_empty() && !ref_u.is_empty() {
                    pad_to_net.insert((ref_u.clone(), pad.number.clone()), net_name);
                }
                if pad.net_id > 0 {
                    let wc = fp.world_pad_center(pad);
                    pads_by_net.entry(pad.net_id).or_default().push(PcbPadEndpoint {
                        reference: fp.reference.clone(),
                        value: fp.value.clone(),
                        pad_number: pad.number.clone(),
                        x: (wc.x * 1000.0).round() / 1000.0,
                        y: (wc.y * 1000.0).round() / 1000.0,
                        layer: fp.layer.clone(),
                    });
                }
            }
        }

        let mut nets = Vec::new();
        for (&nid, ndef) in &board.nets {
            if nid == 0 || ndef.name.trim().is_empty() { continue; }
            let pads = pads_by_net.remove(&nid).unwrap_or_default();
            let kind = classify_net_kind(&ndef.name, pads.len(), false);
            nets.push(PcbNetRecord {
                net_id: nid,
                name: ndef.name.clone(),
                kind,
                routed_complete: !unrouted_ids.contains(&nid),
                track_count: *track_counts.get(&nid).unwrap_or(&0),
                via_count: *via_counts.get(&nid).unwrap_or(&0),
                has_copper_zone: zone_ids.contains(&nid),
                pads,
            });
        }

        Ok(Self { file: pcb_path.to_string_lossy().to_string(), nets, pad_to_net, footprints, connectivity })
    }
}

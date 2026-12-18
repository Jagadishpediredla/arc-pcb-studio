//! Pure-Rust KiCad 9 board template builder, `.kicad_mod` library resolver,
//! and S-expression footprint AST instantiation helpers.

use std::collections::HashMap;
use std::fs;
use serde_json::Value;
use std::path::{Path, PathBuf};


use crate::pcb::sexpr::{parse_sexpr, SExprNode};

/// Generates a full KiCad 9 `.kicad_pcb` board template with standard layers, setup block,
/// and optional rounded `Edge.Cuts` outline — matching `pcbnew.BOARD()` without launching Python.
pub fn build_kicad9_empty_board_sexpr(w: f64, h: f64, ox: f64, oy: f64, corner_r: f64) -> String {
    let r = corner_r.clamp(0.0, (w.min(h) * 0.45).max(0.0));
    let x1 = ox;
    let y1 = oy;
    let x2 = ox + w;
    let y2 = oy + h;
    let edge_cuts = if r >= 0.1 {
        let diag = r * (1.0 - std::f64::consts::FRAC_1_SQRT_2);
        format!(
            concat!(
                "  (gr_line (start {x1r:.4} {y1:.4}) (end {x2r:.4} {y1:.4}) (stroke (width 0.1) (type default)) (layer \"Edge.Cuts\") (uuid \"{u1}\"))\n",
                "  (gr_arc (start {x2r:.4} {y1:.4}) (mid {x2d:.4} {y1d:.4}) (end {x2:.4} {y1r:.4}) (stroke (width 0.1) (type default)) (layer \"Edge.Cuts\") (uuid \"{u2}\"))\n",
                "  (gr_line (start {x2:.4} {y1r:.4}) (end {x2:.4} {y2r:.4}) (stroke (width 0.1) (type default)) (layer \"Edge.Cuts\") (uuid \"{u3}\"))\n",
                "  (gr_arc (start {x2:.4} {y2r:.4}) (mid {x2d:.4} {y2d:.4}) (end {x2r:.4} {y2:.4}) (stroke (width 0.1) (type default)) (layer \"Edge.Cuts\") (uuid \"{u4}\"))\n",
                "  (gr_line (start {x2r:.4} {y2:.4}) (end {x1r:.4} {y2:.4}) (stroke (width 0.1) (type default)) (layer \"Edge.Cuts\") (uuid \"{u5}\"))\n",
                "  (gr_arc (start {x1r:.4} {y2:.4}) (mid {x1d:.4} {y2d:.4}) (end {x1:.4} {y2r:.4}) (stroke (width 0.1) (type default)) (layer \"Edge.Cuts\") (uuid \"{u6}\"))\n",
                "  (gr_line (start {x1:.4} {y2r:.4}) (end {x1:.4} {y1r:.4}) (stroke (width 0.1) (type default)) (layer \"Edge.Cuts\") (uuid \"{u7}\"))\n",
                "  (gr_arc (start {x1:.4} {y1r:.4}) (mid {x1d:.4} {y1d:.4}) (end {x1r:.4} {y1:.4}) (stroke (width 0.1) (type default)) (layer \"Edge.Cuts\") (uuid \"{u8}\"))\n",
            ),
            x1 = x1, y1 = y1, x2 = x2, y2 = y2,
            x1r = x1 + r, x2r = x2 - r, y1r = y1 + r, y2r = y2 - r,
            x1d = x1 + diag, x2d = x2 - diag, y1d = y1 + diag, y2d = y2 - diag,
            u1 = uuid::Uuid::new_v4(), u2 = uuid::Uuid::new_v4(),
            u3 = uuid::Uuid::new_v4(), u4 = uuid::Uuid::new_v4(),
            u5 = uuid::Uuid::new_v4(), u6 = uuid::Uuid::new_v4(),
            u7 = uuid::Uuid::new_v4(), u8 = uuid::Uuid::new_v4(),
        )
    } else {
        format!(
            "  (gr_rect (start {x1:.4} {y1:.4}) (end {x2:.4} {y2:.4}) (stroke (width 0.1) (type default)) (fill no) (layer \"Edge.Cuts\") (uuid \"{u}\"))\n",
            u = uuid::Uuid::new_v4(),
        )
    };

    format!(
        concat!(
            "(kicad_pcb\n",
            "  (version 20241229)\n",
            "  (generator \"pcbnew\")\n",
            "  (generator_version \"9.0\")\n",
            "  (general (thickness 1.6) (legacy_teardrops no))\n",
            "  (paper \"A4\")\n",
            "  (layers\n",
            "    (0 \"F.Cu\" signal)\n",
            "    (2 \"B.Cu\" signal)\n",
            "    (9 \"F.Adhes\" user \"F.Adhesive\")\n",
            "    (11 \"B.Adhes\" user \"B.Adhesive\")\n",
            "    (13 \"F.Paste\" user)\n",
            "    (15 \"B.Paste\" user)\n",
            "    (5 \"F.SilkS\" user \"F.Silkscreen\")\n",
            "    (7 \"B.SilkS\" user \"B.Silkscreen\")\n",
            "    (1 \"F.Mask\" user)\n",
            "    (3 \"B.Mask\" user)\n",
            "    (17 \"Dwgs.User\" user \"User.Drawings\")\n",
            "    (19 \"Cmts.User\" user \"User.Comments\")\n",
            "    (21 \"Eco1.User\" user \"User.Eco1\")\n",
            "    (23 \"Eco2.User\" user \"User.Eco2\")\n",
            "    (25 \"Edge.Cuts\" user)\n",
            "    (27 \"Margin\" user)\n",
            "    (31 \"F.CrtYd\" user \"F.Courtyard\")\n",
            "    (29 \"B.CrtYd\" user \"B.Courtyard\")\n",
            "    (35 \"F.Fab\" user)\n",
            "    (33 \"B.Fab\" user)\n",
            "  )\n",
            "  (setup\n",
            "    (pad_to_mask_clearance 0)\n",
            "    (allow_soldermask_bridges_in_footprints no)\n",
            "    (tenting front back)\n",
            "  )\n",
            "  (net 0 \"\")\n",
            "{edge}",
            ")\n"
        ),
        edge = edge_cuts
    )
}

pub(crate) fn collect_footprint_search_roots(params: &Value) -> Vec<PathBuf> {
    let mut roots: Vec<PathBuf> = Vec::new();
    let mut push_unique = |p: PathBuf| {
        if p.is_dir() && !roots.iter().any(|e| e == &p) {
            roots.push(p);
        }
    };
    if let Some(s) = params
        .get("footprint_lib_dir")
        .or_else(|| params.get("footprints_dir"))
        .and_then(Value::as_str)
    {
        push_unique(PathBuf::from(s));
    }
    for k in super::install::detect_kicad_installations() {
        if let Some(fp) = k.footprints_dir {
            push_unique(PathBuf::from(fp));
        }
    }
    push_unique(super::cdn_libs::resolve_footprints_dir_with_cdn());
    push_unique(super::cdn_libs::cdn_footprints_dir());
    roots
}

fn expand_kicad_uri(uri: &str, project_dir: &Path, primary_fp_dir: &Path) -> PathBuf {
    let fp_str = primary_fp_dir.to_string_lossy();
    let proj_str = project_dir.to_string_lossy();
    let mut out = uri.trim().to_string();
    for (tok, val) in [
        ("${KIPRJMOD}", &*proj_str),
        ("${KICAD9_FOOTPRINT_DIR}", &*fp_str),
        ("${KICAD8_FOOTPRINT_DIR}", &*fp_str),
        ("${KICAD7_FOOTPRINT_DIR}", &*fp_str),
        ("${KICAD6_FOOTPRINT_DIR}", &*fp_str),
        ("${KICAD_FOOTPRINT_DIR}", &*fp_str),
    ] {
        if out.contains(tok) && !val.is_empty() {
            out = out.replace(tok, val);
        }
    }
    let p = PathBuf::from(&out);
    if p.is_absolute() {
        p
    } else {
        project_dir.join(p)
    }
}

pub(crate) fn parse_fp_lib_table(
    table_path: &Path,
    project_dir: &Path,
    primary_fp_dir: &Path,
) -> HashMap<String, PathBuf> {
    let mut map = HashMap::new();
    let Ok(raw) = fs::read_to_string(table_path) else { return map };
    let Ok(ast) = parse_sexpr(&raw) else { return map };
    for lib in ast.find_children("lib") {
        let name = lib
            .find_child("name")
            .and_then(|n| n.children().get(1))
            .and_then(|n| n.as_str())
            .map(str::trim)
            .unwrap_or("");
        let uri = lib
            .find_child("uri")
            .and_then(|n| n.children().get(1))
            .and_then(|n| n.as_str())
            .map(str::trim)
            .unwrap_or("");
        if !name.is_empty() && !uri.is_empty() {
            map.insert(name.to_string(), expand_kicad_uri(uri, project_dir, primary_fp_dir));
        }
    }
    map
}

fn find_mod_file_in_dir(root: &Path, fp_name: &str, max_depth: usize) -> Option<PathBuf> {
    if !root.is_dir() {
        return None;
    }
    let direct = root.join(format!("{fp_name}.kicad_mod"));
    if direct.is_file() {
        return Some(direct);
    }
    let target_lower = format!("{}.kicad_mod", fp_name.to_ascii_lowercase());
    for entry in walkdir::WalkDir::new(root)
        .max_depth(max_depth + 1)
        .into_iter()
        .flatten()
    {
        if entry.file_type().is_file() {
            if let Some(fname) = entry.file_name().to_str() {
                if fname.to_ascii_lowercase() == target_lower {
                    return Some(entry.into_path());
                }
            }
        }
    }
    None
}

pub(crate) fn resolve_kicad_mod_path(
    fp_id: &str,
    pcb_dir: &Path,
    fp_roots: &[PathBuf],
    lib_tables: &[(PathBuf, HashMap<String, PathBuf>)],
) -> Option<PathBuf> {
    let (lib_name, fp_name) = fp_id.split_once(':')?;
    let lib_name = lib_name.trim();
    let fp_name = fp_name.trim();
    if lib_name.is_empty() || fp_name.is_empty() {
        return None;
    }
    let pretty = if lib_name.ends_with(".pretty") {
        lib_name.to_string()
    } else {
        format!("{lib_name}.pretty")
    };

    let mod_filename = format!("{fp_name}.kicad_mod");
    for (_, table) in lib_tables {
        let uri = table.get(lib_name).or_else(|| {
            let low = lib_name.to_ascii_lowercase();
            table.iter().find(|(k, _)| k.to_ascii_lowercase() == low).map(|(_, v)| v)
        });
        if let Some(dir) = uri {
            let direct = dir.join(&mod_filename);
            if direct.is_file() {
                return Some(direct);
            }
            if let Some(found) = find_mod_file_in_dir(dir, fp_name, 2) {
                return Some(found);
            }
        }
    }

    for cand in [
        pcb_dir.join(&pretty),
        pcb_dir.join(lib_name),
        pcb_dir.join("library").join(&pretty),
        pcb_dir.join("library").join(lib_name),
        pcb_dir.join("footprints").join(&pretty),
    ] {
        let direct = cand.join(&mod_filename);
        if direct.is_file() {
            return Some(direct);
        }
    }
    for root in fp_roots {
        let direct = root.join(&pretty).join(&mod_filename);
        if direct.is_file() {
            return Some(direct);
        }
    }
    for sub in ["library", "footprints", "libs"] {
        if let Some(found) = find_mod_file_in_dir(&pcb_dir.join(sub), fp_name, 3) {
            return Some(found);
        }
    }
    let mut alt_names: Vec<String> = Vec::new();
    if let Some((base, _)) = fp_name.split_once("_P") {
        alt_names.push(base.to_string());
        if let Some(stripped) = base.strip_suffix("mm") {
            alt_names.push(stripped.to_string());
        }
    }
    if let Some(stripped) = fp_name.strip_suffix("mm") {
        alt_names.push(stripped.to_string());
    }
    for alt in &alt_names {
        for root in fp_roots {
            let lib_dir = root.join(&pretty);
            if let Some(found) = find_mod_file_in_dir(&lib_dir, alt, 1) {
                return Some(found);
            }
        }
    }
    None
}

fn refresh_uuids_recursive(node: &mut SExprNode) {
    if let SExprNode::List(items) = node {
        if items.first().and_then(|n| n.as_str()) == Some("uuid") && items.len() >= 2 {
            items[1] = SExprNode::Quoted(uuid::Uuid::new_v4().to_string());
            return;
        }
        for child in items.iter_mut().skip(1) {
            refresh_uuids_recursive(child);
        }
    }
}

/// KiCad `.kicad_mod` library templates store embedded keepout `(zone (pts (xy lx ly) ...))` in
/// footprint-local coordinates around (0,0), whereas `.kicad_pcb` stores those vertices in
/// board-world coordinates. Transforming them on instantiation prevents `lib_footprint_mismatch`.
fn transform_embedded_zones_to_world(node: &mut SExprNode, fx: f64, fy: f64, rot_ccw_deg: f64) {
    let rad = (-rot_ccw_deg).to_radians();
    let (c, s) = (rad.cos(), rad.sin());
    fn walk_zone(n: &mut SExprNode, fx: f64, fy: f64, c: f64, s: f64) {
        if let SExprNode::List(items) = n {
            if items.first().and_then(|k| k.as_str()) == Some("xy") && items.len() >= 3 {
                if let (Some(lx), Some(ly)) = (items[1].as_f64(), items[2].as_f64()) {
                    let wx = fx + lx * c - ly * s;
                    let wy = fy + lx * s + ly * c;
                    items[1] = SExprNode::Atom(format!("{wx:.4}"));
                    items[2] = SExprNode::Atom(format!("{wy:.4}"));
                }
                return;
            }
            for ch in items.iter_mut().skip(1) {
                walk_zone(ch, fx, fy, c, s);
            }
        }
    }
    if let Some(items) = node.children_mut() {
        for ch in items.iter_mut().skip(1) {
            if ch.tag_name() == Some("zone") {
                walk_zone(ch, fx, fy, c, s);
            }
        }
    }
}

pub(crate) fn get_fp_reference(fp: &SExprNode) -> String {
    for prop in fp.find_children("property") {
        if prop.children().get(1).and_then(|n| n.as_str()) == Some("Reference") {
            if let Some(v) = prop.children().get(2).and_then(|n| n.as_str()) {
                return v.trim().to_string();
            }
        }
    }
    for fpt in fp.find_children("fp_text") {
        if fpt.children().get(1).and_then(|n| n.as_str()) == Some("reference") {
            if let Some(v) = fpt.children().get(2).and_then(|n| n.as_str()) {
                return v.trim().to_string();
            }
        }
    }
    String::new()
}

pub(crate) fn get_fp_layer(fp: &SExprNode) -> String {
    fp.find_child("layer")
        .and_then(|n| n.children().get(1))
        .and_then(|n| n.as_str())
        .unwrap_or("F.Cu")
        .to_string()
}

pub(crate) fn is_board_only_or_mechanical(fp: &SExprNode) -> bool {
    let r = get_fp_reference(fp);
    if r.is_empty() {
        return true;
    }
    let ru = r.to_ascii_uppercase();
    if ru.starts_with("MH")
        || ru.starts_with("FID")
        || ru.starts_with("HOLE")
        || ru.starts_with("LOGO")
        || ru.starts_with("G*")
        || (ru.starts_with('H') && ru.len() <= 3 && ru[1..].chars().all(|c| c.is_ascii_digit()))
    {
        return true;
    }
    if let Some(attr) = fp.find_child("attr") {
        if attr.children().iter().skip(1).any(|n| n.as_str() == Some("board_only")) {
            return true;
        }
    }
    false
}

pub(crate) fn set_fp_property(
    fp: &mut SExprNode,
    prop_name: &str,
    legacy_kind: &str,
    new_val: &str,
    default_layer: &str,
) {
    let mut updated = false;
    if let Some(items) = fp.children_mut() {
        for child in items.iter_mut().skip(1) {
            if child.tag_name() == Some("property")
                && child.children().get(1).and_then(|n| n.as_str()) == Some(prop_name)
            {
                if let Some(c) = child.children_mut() {
                    if c.len() >= 3 {
                        c[2] = SExprNode::Quoted(new_val.to_string());
                        updated = true;
                    }
                }
            } else if child.tag_name() == Some("fp_text")
                && child.children().get(1).and_then(|n| n.as_str()) == Some(legacy_kind)
            {
                if let Some(c) = child.children_mut() {
                    if c.len() >= 3 {
                        c[2] = SExprNode::Quoted(new_val.to_string());
                        updated = true;
                    }
                }
            }
        }
        if !updated {
            items.push(SExprNode::List(vec![
                SExprNode::Atom("property".into()),
                SExprNode::Quoted(prop_name.into()),
                SExprNode::Quoted(new_val.into()),
                SExprNode::List(vec![
                    SExprNode::Atom("at".into()),
                    SExprNode::Atom("0".into()),
                    SExprNode::Atom("0".into()),
                    SExprNode::Atom("0".into()),
                ]),
                SExprNode::List(vec![
                    SExprNode::Atom("layer".into()),
                    SExprNode::Quoted(default_layer.into()),
                ]),
                SExprNode::List(vec![
                    SExprNode::Atom("uuid".into()),
                    SExprNode::Quoted(uuid::Uuid::new_v4().to_string()),
                ]),
                SExprNode::List(vec![
                    SExprNode::Atom("effects".into()),
                    SExprNode::List(vec![
                        SExprNode::Atom("font".into()),
                        SExprNode::List(vec![
                            SExprNode::Atom("size".into()),
                            SExprNode::Atom("1".into()),
                            SExprNode::Atom("1".into()),
                        ]),
                        SExprNode::List(vec![
                            SExprNode::Atom("thickness".into()),
                            SExprNode::Atom("0.15".into()),
                        ]),
                    ]),
                ]),
            ]));
        }
    }
}

pub(crate) fn set_fp_bom_dnp_attrs(
    fp: &mut SExprNode,
    exclude_from_bom: Option<bool>,
    is_dnp: Option<bool>,
) {
    if exclude_from_bom.is_none() && is_dnp.is_none() {
        return;
    }
    let Some(items) = fp.children_mut() else { return };
    let mut found = false;
    for child in items.iter_mut().skip(1) {
        if child.tag_name() == Some("attr") {
            if let Some(ac) = child.children_mut() {
                if let Some(ex) = exclude_from_bom {
                    ac.retain(|n| n.as_str() != Some("exclude_from_bom"));
                    if ex {
                        ac.push(SExprNode::Atom("exclude_from_bom".into()));
                    }
                }
                if let Some(dnp) = is_dnp {
                    ac.retain(|n| n.as_str() != Some("dnp"));
                    if dnp {
                        ac.push(SExprNode::Atom("dnp".into()));
                    }
                }
                found = true;
            }
            break;
        }
    }
    if !found && (exclude_from_bom == Some(true) || is_dnp == Some(true)) {
        let mut ac = vec![SExprNode::Atom("attr".into()), SExprNode::Atom("smd".into())];
        if exclude_from_bom == Some(true) {
            ac.push(SExprNode::Atom("exclude_from_bom".into()));
        }
        if is_dnp == Some(true) {
            ac.push(SExprNode::Atom("dnp".into()));
        }
        items.push(SExprNode::List(ac));
    }
}

pub(crate) fn instantiate_footprint_from_template(
    template: &SExprNode,
    fp_id: &str,
    reference: &str,
    value: &str,
    x: f64,
    y: f64,
    rot_deg: Option<f64>,
) -> SExprNode {
    let mut fp = template.clone();
    refresh_uuids_recursive(&mut fp);
    if let Some(items) = fp.children_mut() {
        if items.len() >= 2 {
            items[1] = SExprNode::Quoted(fp_id.to_string());
        } else {
            items.push(SExprNode::Quoted(fp_id.to_string()));
        }
        items.retain(|c| {
            !matches!(
                c.tag_name(),
                Some("version")
                    | Some("generator")
                    | Some("generator_version")
                    | Some("tedit")
                    | Some("at")
                    | Some("uuid")
            )
        });
        if !items.iter().skip(1).any(|c| c.tag_name() == Some("layer")) {
            items.insert(
                2,
                SExprNode::List(vec![
                    SExprNode::Atom("layer".into()),
                    SExprNode::Quoted("F.Cu".into()),
                ]),
            );
        }
        let insert_idx = items
            .iter()
            .position(|c| c.tag_name() == Some("layer"))
            .map(|i| i + 1)
            .unwrap_or(2);
        items.insert(
            insert_idx,
            SExprNode::List(vec![
                SExprNode::Atom("uuid".into()),
                SExprNode::Quoted(uuid::Uuid::new_v4().to_string()),
            ]),
        );
        let mut at_children = vec![
            SExprNode::Atom("at".into()),
            SExprNode::Atom(format!("{x:.4}")),
            SExprNode::Atom(format!("{y:.4}")),
        ];
        if let Some(r) = rot_deg {
            if r.abs() > 1e-4 {
                at_children.push(SExprNode::Atom(format!("{r:.2}")));
            }
        }
        items.insert(insert_idx + 1, SExprNode::List(at_children));
    }
    transform_embedded_zones_to_world(&mut fp, x, y, rot_deg.unwrap_or(0.0));
    set_fp_property(&mut fp, "Reference", "reference", reference, "F.SilkS");
    set_fp_property(&mut fp, "Value", "value", value, "F.Fab");
    fp
}

//! Native KiCad project discovery and `kicad-cli` XML netlist parsing.

use super::cli::run_kicad_cli;
use super::pcb_geometry::parse_pcb_footprints_and_bounds;
use quick_xml::events::Event;
use quick_xml::Reader;
use regex::Regex;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use walkdir::WalkDir;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EcadProjectInfo {
    pub project_root: String,
    pub name: String,
    pub pro_path: Option<String>,
    pub root_sch_path: Option<String>,
    pub sheets: Vec<String>,
    pub pcb_path: Option<String>,
    pub pcb_layers: Vec<PcbLayerMeta>,
    #[serde(default)]
    pub pcb_footprints: Vec<PcbFootprintMeta>,
    #[serde(default)]
    pub pcb_board_bounds: Option<PcbBoardBounds>,
    #[serde(default)]
    pub sch_symbols: Vec<SchematicSymbolMeta>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PcbLayerMeta {
    pub id: i32,
    pub canonical_name: String,
    pub layer_type: String,
    pub visible_default: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PcbFootprintPad {
    pub number: String,
    pub kind: String,
    pub shape: String,
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
    pub angle: f64,
    pub roundrect_ratio: f64,
    pub drill: f64,
    #[serde(default)]
    pub layers: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum PcbOutlinePrimitive {
    Line { x1: f64, y1: f64, x2: f64, y2: f64, layer: String },
    Circle { cx: f64, cy: f64, r: f64, layer: String },
    Arc { x1: f64, y1: f64, mx: f64, my: f64, x2: f64, y2: f64, layer: String },
    Poly { pts: Vec<[f64; 2]>, layer: String },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PcbBoardBounds {
    pub min_x: f64,
    pub min_y: f64,
    pub max_x: f64,
    pub max_y: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PcbFootprintMeta {
    pub reference: String,
    pub value: String,
    /// `"top"` (`F.Cu`) or `"bottom"` (`B.Cu`)
    pub side: String,
    pub layer: String,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    #[serde(default)]
    pub rotation: f64,
    #[serde(default)]
    pub pads: Vec<PcbFootprintPad>,
    #[serde(default)]
    pub outlines: Vec<PcbOutlinePrimitive>,
    #[serde(default)]
    pub courtyard_width: f64,
    #[serde(default)]
    pub courtyard_height: f64,
    #[serde(default)]
    pub courtyard_offset_x: f64,
    #[serde(default)]
    pub courtyard_offset_y: f64,
    #[serde(default)]
    pub body_width: f64,
    #[serde(default)]
    pub body_height: f64,
    #[serde(default)]
    pub body_offset_x: f64,
    #[serde(default)]
    pub body_offset_y: f64,
    #[serde(default)]
    pub is_edge_flush: bool,
    #[serde(default)]
    pub mating_outward_local_deg: Option<f64>,
    #[serde(default)]
    pub cluster: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SchematicSymbolMeta {
    pub reference: String,
    pub value: String,
    pub lib_id: String,
    pub sheet_index: usize,
    pub sheet_name: String,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EcadPinConnection {
    pub pin_num: String,
    pub pin_name: String,
    pub pin_type: String,
    pub net_name: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EcadComponentSummary {
    pub reference: String,
    pub value: String,
    pub footprint: String,
    pub lib_id: String,
    pub sheet_path: String,
    pub pins: Vec<EcadPinConnection>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EcadNetNode {
    pub ref_des: String,
    pub pin: String,
    pub pin_function: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EcadNetSummary {
    pub code: String,
    pub name: String,
    pub nodes: Vec<EcadNetNode>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EcadNetlistData {
    pub components: Vec<EcadComponentSummary>,
    pub nets: Vec<EcadNetSummary>,
}

pub(super) fn clean_path_str(p: &Path) -> String {
    let s = p.to_string_lossy().to_string();
    #[cfg(target_os = "windows")]
    if let Some(stripped) = s.strip_prefix(r"\\?\") {
        return stripped.to_string();
    }
    s
}

/// Resolves root `.kicad_pro`, root schematic, hierarchical sheets, `.kicad_pcb`, and PCB layers.
/// Climbs out of any internal `.arc-ecad` cache/scratch folder so scratch files
/// are never mistaken for the authoritative project root or `.kicad_pcb`.
fn strip_arc_ecad_scratch_ancestor(path: &Path) -> PathBuf {
    let mut cur = path;
    while let Some(parent) = cur.parent() {
        if cur.file_name().and_then(|n| n.to_str()) == Some(".arc-ecad") {
            return parent.to_path_buf();
        }
        cur = parent;
    }
    path.to_path_buf()
}

pub fn discover_project(input_path: &Path) -> Result<EcadProjectInfo, String> {
    let abs = fs::canonicalize(input_path).unwrap_or_else(|_| input_path.to_path_buf());
    let abs_clean = strip_arc_ecad_scratch_ancestor(&PathBuf::from(clean_path_str(&abs)));
    let (project_root, pro_path, initial_file, forced_sch, forced_pcb) = if abs_clean.is_dir() {
        let pro = find_first_with_ext(&abs_clean, "kicad_pro");
        let fallback_sch = if pro.is_none() {
            find_first_with_ext(&abs_clean, "kicad_sch")
        } else {
            None
        };
        let fallback_pcb = if pro.is_none() && fallback_sch.is_none() {
            find_first_with_ext(&abs_clean, "kicad_pcb")
        } else {
            None
        };
        let anchor = pro.as_ref().or(fallback_sch.as_ref()).or(fallback_pcb.as_ref());
        let root = anchor
            .and_then(|p| p.parent())
            .map(|p| p.to_path_buf())
            .unwrap_or_else(|| abs_clean.clone());
        let name = anchor
            .and_then(|p| p.file_stem())
            .and_then(|s| s.to_str())
            .map(|s| s.to_string());
        (root, pro, name, fallback_sch, fallback_pcb)
    } else {
        let root = abs_clean.parent().map(|p| p.to_path_buf()).unwrap_or_else(|| abs_clean.clone());
        let stem = abs_clean.file_stem().and_then(|s| s.to_str()).map(|s| s.to_string());
        let pro = if abs_clean.extension().and_then(|s| s.to_str()) == Some("kicad_pro") {
            Some(abs_clean.clone())
        } else {
            stem.as_ref()
                .map(|s| root.join(format!("{}.kicad_pro", s)))
                .filter(|p| p.is_file())
                .or_else(|| find_first_with_ext(&root, "kicad_pro"))
        };
        (root, pro, stem, None, None)
    };

    let name = pro_path
        .as_ref()
        .and_then(|p| p.file_stem())
        .and_then(|s| s.to_str())
        .or(initial_file.as_deref())
        .or_else(|| project_root.file_name().and_then(|s| s.to_str()))
        .unwrap_or("kicad_project")
        .to_string();

    let root_sch = if abs_clean.extension().and_then(|s| s.to_str()) == Some("kicad_sch") {
        let candidate = project_root.join(format!("{}.kicad_sch", name));
        if candidate.is_file() { Some(candidate) } else { Some(abs_clean.clone()) }
    } else if let Some(sch) = forced_sch {
        Some(sch)
    } else {
        let candidate = project_root.join(format!("{}.kicad_sch", name));
        if candidate.is_file() {
            Some(candidate)
        } else {
            find_first_with_ext(&project_root, "kicad_sch")
        }
    };

    let pcb_path = if abs_clean.extension().and_then(|s| s.to_str()) == Some("kicad_pcb") {
        Some(abs_clean.clone())
    } else if let Some(pcb) = forced_pcb {
        Some(pcb)
    } else {
        let candidate = project_root.join(format!("{}.kicad_pcb", name));
        if candidate.is_file() {
            Some(candidate)
        } else {
            find_first_with_ext(&project_root, "kicad_pcb")
        }
    };

    if pro_path.is_none() && root_sch.is_none() && pcb_path.is_none() {
        return Err(format!(
            "No KiCad files (.kicad_pro, .kicad_sch, .kicad_pcb) found in {}",
            abs_clean.display()
        ));
    }

    validate_supported_kicad_version(root_sch.as_deref(), pcb_path.as_deref())?;

    let mut sheets = Vec::new();
    if let Some(ref root_sch_path) = root_sch {
        let mut visited = HashSet::new();
        collect_sheets_recursive(root_sch_path, &mut visited, &mut sheets);
    }

    let pcb_layers = pcb_path
        .as_ref()
        .map(|p| parse_pcb_layers(p))
        .unwrap_or_default();

    let (pcb_footprints, pcb_board_bounds) = pcb_path
        .as_ref()
        .map(|p| parse_pcb_footprints_and_bounds(p))
        .unwrap_or_else(|| (Vec::new(), None));

    let sch_symbols = parse_schematic_symbols(&sheets);
    super::vcs::auto_sync_project_vcs(&project_root);

    Ok(EcadProjectInfo {
        project_root: clean_path_str(&project_root),
        name,
        pro_path: pro_path.map(|p| clean_path_str(&p)),
        root_sch_path: root_sch.map(|p| clean_path_str(&p)),
        sheets,
        pcb_path: pcb_path.map(|p| clean_path_str(&p)),
        pcb_layers,
        pcb_footprints,
        pcb_board_bounds,
        sch_symbols,
    })
}

fn validate_supported_kicad_version(root_sch: Option<&Path>, pcb_path: Option<&Path>) -> Result<(), String> {
    const MIN_KICAD_6_VERSION: u32 = 20210101;
    let extract_version = |p: &Path| -> Option<u32> {
        use std::io::Read;
        let mut f = fs::File::open(p).ok()?;
        let mut buf = [0u8; 512];
        let n = f.read(&mut buf).ok()?;
        let head = String::from_utf8_lossy(&buf[..n]);
        let idx = head.find("(version ")?;
        let rest = head[idx + 9..].trim_start();
        let digits: String = rest.chars().take_while(|c| c.is_ascii_digit()).collect();
        digits.parse::<u32>().ok()
    };

    for (label, opt_path) in [("schematic", root_sch), ("PCB", pcb_path)] {
        if let Some(p) = opt_path {
            if let Some(ver) = extract_version(p) {
                if ver < MIN_KICAD_6_VERSION {
                    return Err(format!(
                        "Unsupported KiCad {} version ({}). Arc IDE supports KiCad 6.0 through 9.x (.kicad_pro / .kicad_sch / .kicad_pcb).",
                        label, ver
                    ));
                }
            }
        }
    }
    Ok(())
}

fn find_first_with_ext(dir: &Path, ext: &str) -> Option<PathBuf> {
    let mut best: Option<(usize, PathBuf)> = None;
    let walker = WalkDir::new(dir)
        .max_depth(6)
        .into_iter()
        .filter_entry(|e| {
            if e.depth() == 0 {
                return true;
            }
            let Some(name) = e.file_name().to_str() else {
                return false;
            };
            if name.starts_with('.') {
                return false;
            }
            if e.file_type().is_dir() {
                let lower = name.to_ascii_lowercase();
                if lower == "node_modules" || lower == "autosave" || lower.ends_with("-backups") {
                    return false;
                }
            }
            true
        });
    for entry in walker.flatten() {
        let p = entry.path();
        if p.is_file() && p.extension().and_then(|s| s.to_str()) == Some(ext) {
            let fname = p.file_name().and_then(|n| n.to_str()).unwrap_or("").to_ascii_lowercase();
            if fname.starts_with('.')
                || fname.starts_with("_autosave")
                || fname.ends_with(".input.kicad_pcb")
                || fname.ends_with(".routed.kicad_pcb")
            {
                continue;
            }
            let s = p.to_string_lossy().to_lowercase();
            if !s.contains("-backups")
                && !s.contains("autosave")
                && !s.contains("node_modules")
                && !s.contains(".arc-ecad")
            {
                let depth = entry.depth();
                if best.as_ref().map_or(true, |(bd, _)| depth < *bd) {
                    best = Some((depth, p.to_path_buf()));
                    if depth <= 1 {
                        break;
                    }
                }
            }
        }
    }
    best.map(|(_, p)| p)
}

/// Recursively walks hierarchical `(sheet ... (property "Sheetfile" "..."))` declarations.
pub fn collect_sheets_recursive(
    sch_path: &Path,
    visited: &mut HashSet<PathBuf>,
    out: &mut Vec<String>,
) {
    let canonical = fs::canonicalize(sch_path).unwrap_or_else(|_| sch_path.to_path_buf());
    if !visited.insert(canonical.clone()) || !canonical.is_file() {
        return;
    }
    out.push(clean_path_str(&canonical));

    if let Ok(content) = fs::read_to_string(&canonical) {
        let parent = canonical.parent().unwrap_or_else(|| Path::new("."));
        let sheet_re = Regex::new(r#"\(property\s+"Sheetfile"\s+"([^"]+)""#).unwrap();
        let legacy_re = Regex::new(r#"\(fields\s+.*?\(sheetfile\s+"([^"]+)""#).unwrap();
        for cap in sheet_re.captures_iter(&content).chain(legacy_re.captures_iter(&content)) {
            if let Some(m) = cap.get(1) {
                let child = parent.join(m.as_str());
                collect_sheets_recursive(&child, visited, out);
            }
        }
    }
}

/// Reads PCB layer definitions directly from `.kicad_pcb` `(layers (...))` block.
pub fn parse_pcb_layers(pcb_path: &Path) -> Vec<PcbLayerMeta> {
    let mut layers = Vec::new();
    let Ok(raw) = fs::read_to_string(pcb_path) else {
        return default_2layer_list();
    };
    let line_re = Regex::new(r#"\(\s*(\d+)\s+"([^"]+)"\s+([a-zA-Z_]+)"#).unwrap();
    for cap in line_re.captures_iter(&raw) {
        if let (Some(id_m), Some(name_m), Some(kind_m)) = (cap.get(1), cap.get(2), cap.get(3)) {
            if let Ok(id) = id_m.as_str().parse::<i32>() {
                let cname = name_m.as_str().to_string();
                let visible_default = matches!(
                    cname.as_str(),
                    "F.Cu" | "B.Cu" | "F.SilkS" | "F.Silkscreen" | "B.SilkS" | "B.Silkscreen" | "Edge.Cuts" | "F.Mask"
                ) || cname.ends_with(".Cu");
                layers.push(PcbLayerMeta {
                    id,
                    canonical_name: cname,
                    layer_type: kind_m.as_str().to_string(),
                    visible_default,
                });
            }
        }
    }
    if layers.is_empty() {
        return default_2layer_list();
    }
    layers
}

/// Parses footprint placements (`reference`, `side`: `"top"`/`"bottom"`, pads, and outlines) from `.kicad_pcb`.
pub fn parse_pcb_footprints(pcb_path: &Path) -> Vec<PcbFootprintMeta> {
    parse_pcb_footprints_and_bounds(pcb_path).0
}

/// Parses placed schematic symbols (`(symbol (lib_id ...) (at x y ...))`) across all `.kicad_sch` sheets.
pub fn parse_schematic_symbols(sheets: &[String]) -> Vec<SchematicSymbolMeta> {
    let mut out = Vec::new();
    let lib_id_re = Regex::new(r#"\(lib_id\s+"([^"]+)""#).unwrap();
    let at_re = Regex::new(r#"\(at\s+([-\d.]+)\s+([-\d.]+)(?:\s+[-\d.]+)?\)"#).unwrap();
    let prop_ref_re = Regex::new(r#"\(property\s+"Reference"\s+"([^"]+)"\s*\(at\s+([-\d.]+)\s+([-\d.]+)"#).unwrap();
    let prop_ref_simple_re = Regex::new(r#"\(property\s+"Reference"\s+"([^"]+)""#).unwrap();
    let prop_val_re = Regex::new(r#"\(property\s+"Value"\s+"([^"]+)""#).unwrap();

    for (sheet_index, sheet_path_str) in sheets.iter().enumerate() {
        let path = Path::new(sheet_path_str);
        let Ok(raw) = fs::read_to_string(path) else {
            continue;
        };
        let sheet_name = path
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("Sheet")
            .to_string();

        let bytes = raw.as_bytes();
        let len = bytes.len();
        let mut i = 0;

        while i + 10 < len {
            // Skip `(lib_symbols ...)` library definitions block so we only visit placed symbols
            if bytes[i] == b'(' && raw[i..].starts_with("(lib_symbols") {
                let mut depth = 0i32;
                let mut in_quotes = false;
                let mut j = i;
                while j < len {
                    let c = bytes[j];
                    if c == b'"' && (j == 0 || bytes[j - 1] != b'\\') {
                        in_quotes = !in_quotes;
                    } else if !in_quotes {
                        if c == b'(' {
                            depth += 1;
                        } else if c == b')' {
                            depth -= 1;
                            if depth == 0 {
                                j += 1;
                                break;
                            }
                        }
                    }
                    j += 1;
                }
                i = j;
                continue;
            }

            if bytes[i] == b'(' && raw[i..].starts_with("(symbol") && raw[i + 7..].starts_with(|c: char| c.is_whitespace() || c == '(') {
                let start = i;
                let mut depth = 0i32;
                let mut in_quotes = false;
                let mut end = len;
                let mut j = i;
                while j < len {
                    let c = bytes[j];
                    if c == b'"' && (j == 0 || bytes[j - 1] != b'\\') {
                        in_quotes = !in_quotes;
                    } else if !in_quotes {
                        if c == b'(' {
                            depth += 1;
                        } else if c == b')' {
                            depth -= 1;
                            if depth == 0 {
                                end = j + 1;
                                break;
                            }
                        }
                    }
                    j += 1;
                }
                let block = &raw[start..end];
                i = end;

                let mut header_end = block.find("(property ").unwrap_or(block.len().min(320));
                while header_end > 0 && !block.is_char_boundary(header_end) {
                    header_end -= 1;
                }
                let header = &block[..header_end];
                let Some(lib_cap) = lib_id_re.captures(header) else {
                    continue;
                };
                let lib_id = lib_cap.get(1).map(|m| m.as_str().to_string()).unwrap_or_default();

                let Some(at_cap) = at_re.captures(header) else {
                    continue;
                };
                let sx = at_cap.get(1).and_then(|m| m.as_str().parse::<f64>().ok()).unwrap_or(0.0);
                let sy = at_cap.get(2).and_then(|m| m.as_str().parse::<f64>().ok()).unwrap_or(0.0);

                let (reference, rx_opt, ry_opt) = if let Some(rc) = prop_ref_re.captures(block) {
                    let r = rc.get(1).map(|m| m.as_str().trim().to_string()).unwrap_or_default();
                    let rx = rc.get(2).and_then(|m| m.as_str().parse::<f64>().ok());
                    let ry = rc.get(3).and_then(|m| m.as_str().parse::<f64>().ok());
                    (r, rx, ry)
                } else if let Some(rc) = prop_ref_simple_re.captures(block) {
                    (rc.get(1).map(|m| m.as_str().trim().to_string()).unwrap_or_default(), None, None)
                } else {
                    (String::new(), None, None)
                };

                if reference.is_empty() || reference.starts_with('#') || reference.contains('?') {
                    continue;
                }

                let value = prop_val_re
                    .captures(block)
                    .and_then(|c| c.get(1))
                    .map(|m| m.as_str().trim().to_string())
                    .unwrap_or_default();

                let is_ic_or_conn = reference.starts_with('U')
                    || reference.starts_with('J')
                    || reference.starts_with("IC")
                    || reference.starts_with("CN");
                let default_span = if is_ic_or_conn { 22.0 } else { 13.0 };
                let (width, height) = if let (Some(rx), Some(ry)) = (rx_opt, ry_opt) {
                    let dx = (rx - sx).abs();
                    let dy = (ry - sy).abs();
                    (
                        (dx * 2.2).clamp(default_span, 48.0),
                        (dy * 2.2).clamp(default_span, 48.0),
                    )
                } else {
                    (default_span, default_span)
                };

                out.push(SchematicSymbolMeta {
                    reference,
                    value,
                    lib_id,
                    sheet_index,
                    sheet_name: sheet_name.clone(),
                    x: sx,
                    y: sy,
                    width,
                    height,
                });
            } else {
                i += 1;
            }
        }
    }

    out
}

fn default_2layer_list() -> Vec<PcbLayerMeta> {
    [
        (0, "F.Cu", "signal", true),
        (31, "B.Cu", "signal", true),
        (37, "F.Silkscreen", "user", true),
        (36, "B.Silkscreen", "user", true),
        (39, "F.Mask", "user", true),
        (38, "B.Mask", "user", false),
        (44, "Edge.Cuts", "user", true),
    ]
    .into_iter()
    .map(|(id, canonical_name, layer_type, visible_default)| PcbLayerMeta {
        id,
        canonical_name: canonical_name.to_string(),
        layer_type: layer_type.to_string(),
        visible_default,
    })
    .collect()
}

/// Exports KiCad XML netlist via `kicad-cli` and parses structured components & nets using `quick-xml`.
pub async fn extract_netlist(
    cli_path: &str,
    root_sch_path: &Path,
    out_xml_path: &Path,
) -> Result<EcadNetlistData, String> {
    let out_str = out_xml_path.to_string_lossy().to_string();
    let sch_str = root_sch_path.to_string_lossy().to_string();
    let sexpr_out = out_xml_path.with_extension("net");
    let sexpr_str = sexpr_out.to_string_lossy().to_string();
    let res_sexpr = run_kicad_cli(
        cli_path,
        &["sch", "export", "netlist", "--output", &sexpr_str, "--format", "kicadsexpr", &sch_str],
        root_sch_path.parent(),
        60,
    )
    .await;
    if let Ok(r) = res_sexpr {
        if r.exit_code == 0 && sexpr_out.is_file() {
            if let Ok(raw_net) = fs::read_to_string(&sexpr_out) {
                if let Ok(parsed) = parse_kicad_sexpr_netlist(&raw_net) {
                    return Ok(parsed);
                }
            }
        }
    }

    let res = run_kicad_cli(
        cli_path,
        &["sch", "export", "netlist", "--output", &out_str, "--format", "kicadxml", &sch_str],
        root_sch_path.parent(),
        60,
    )
    .await?;

    if res.exit_code != 0 || !out_xml_path.is_file() {
        return Err(format!(
            "kicad-cli netlist export failed (code {}): {}",
            res.exit_code, res.stderr
        ));
    }

    let xml = fs::read_to_string(out_xml_path)
        .map_err(|e| format!("Failed reading generated netlist XML: {}", e))?;
    parse_kicad_xml_netlist(&xml)
}

/// Pure `quick-xml` parser over KiCad's `<export>` netlist XML.
pub fn parse_kicad_xml_netlist(xml: &str) -> Result<EcadNetlistData, String> {
    let mut reader = Reader::from_str(xml);
    reader.config_mut().trim_text(true);

    let mut components: BTreeMap<String, EcadComponentSummary> = BTreeMap::new();
    let mut nets: Vec<EcadNetSummary> = Vec::new();

    let mut cur_comp: Option<EcadComponentSummary> = None;
    let mut cur_net: Option<EcadNetSummary> = None;
    let mut in_tag = String::new();
    let mut buf = Vec::new();

    loop {
        match reader.read_event_into(&mut buf) {
            Ok(Event::Start(ref e)) => {
                let tag = String::from_utf8_lossy(e.name().as_ref()).to_string();
                match tag.as_str() {
                    "comp" => {
                        let ref_des = attr_val(e, "ref").unwrap_or_default();
                        cur_comp = Some(EcadComponentSummary {
                            reference: ref_des,
                            value: String::new(),
                            footprint: String::new(),
                            lib_id: String::new(),
                            sheet_path: String::new(),
                            pins: Vec::new(),
                        });
                    }
                    "net" => {
                        let code = attr_val(e, "code").unwrap_or_default();
                        let name = attr_val(e, "name").unwrap_or_default();
                        cur_net = Some(EcadNetSummary { code, name, nodes: Vec::new() });
                    }
                    _ => {}
                }
                in_tag = tag;
            }
            Ok(Event::Empty(ref e)) => {
                let tag = String::from_utf8_lossy(e.name().as_ref()).to_string();
                match tag.as_str() {
                    "libsource" => {
                        if let Some(ref mut comp) = cur_comp {
                            let lib = attr_val(e, "lib").unwrap_or_default();
                            let part = attr_val(e, "part").unwrap_or_default();
                            if !lib.is_empty() && !part.is_empty() {
                                comp.lib_id = format!("{}:{}", lib, part);
                            }
                        }
                    }
                    "sheetpath" => {
                        if let Some(ref mut comp) = cur_comp {
                            comp.sheet_path = attr_val(e, "names").unwrap_or_default();
                        }
                    }
                    "node" => {
                        if let Some(ref mut net) = cur_net {
                            let r = attr_val(e, "ref").unwrap_or_default();
                            let p = attr_val(e, "pin").unwrap_or_default();
                            let pf = attr_val(e, "pinfunction").unwrap_or_default();
                            let pt = attr_val(e, "pintype").unwrap_or_default();
                            if let Some(comp) = components.get_mut(&r) {
                                comp.pins.push(EcadPinConnection {
                                    pin_num: p.clone(),
                                    pin_name: pf.clone(),
                                    pin_type: pt,
                                    net_name: Some(net.name.clone()),
                                });
                            }
                            net.nodes.push(EcadNetNode { ref_des: r, pin: p, pin_function: pf });
                        }
                    }
                    _ => {}
                }
            }
            Ok(Event::Text(e)) => {
                if let Some(ref mut comp) = cur_comp {
                    let txt = e.unescape().map(|c| c.into_owned()).unwrap_or_default();
                    match in_tag.as_str() {
                        "value" => comp.value = txt,
                        "footprint" => comp.footprint = txt,
                        _ => {}
                    }
                }
            }
            Ok(Event::End(ref e)) => {
                let tag = String::from_utf8_lossy(e.name().as_ref()).to_string();
                match tag.as_str() {
                    "comp" => {
                        if let Some(comp) = cur_comp.take() {
                            if !comp.reference.is_empty() {
                                components.insert(comp.reference.clone(), comp);
                            }
                        }
                    }
                    "net" => {
                        if let Some(net) = cur_net.take() {
                            nets.push(net);
                        }
                    }
                    _ => {}
                }
                in_tag.clear();
            }
            Ok(Event::Eof) => break,
            Err(e) => return Err(format!("XML netlist parse error: {}", e)),
            _ => {}
        }
        buf.clear();
    }

    Ok(EcadNetlistData {
        components: components.into_values().collect(),
        nets,
    })
}

fn attr_val(e: &quick_xml::events::BytesStart<'_>, name: &str) -> Option<String> {
    let decoder = Reader::from_str("").decoder();
    e.attributes()
        .flatten()
        .find(|a| a.key.as_ref() == name.as_bytes())
        .and_then(|a| a.decode_and_unescape_value(decoder).ok().map(|s| s.into_owned()))
}

fn decode_kicad_slash(s: &str) -> String {
    s.replace("{slash}", "/")
}

/// Pure-Rust S-expression parser over KiCad kicadsexpr (.net) netlist files.
pub fn parse_kicad_sexpr_netlist(raw: &str) -> Result<EcadNetlistData, String> {
    let root = crate::pcb::sexpr::parse_sexpr(raw).map_err(|e| e.to_string())?;
    let mut components: BTreeMap<String, EcadComponentSummary> = BTreeMap::new();
    let mut nets: Vec<EcadNetSummary> = Vec::new();

    if let Some(comps_node) = root.find_child("components") {
        for comp in comps_node.find_children("comp") {
            let ref_des = comp
                .find_child("ref")
                .and_then(|n| n.children().get(1))
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            if ref_des.is_empty() {
                continue;
            }
            let value = comp.find_child("value").and_then(|n| n.children().get(1)).and_then(|v| v.as_str()).unwrap_or("").to_string();
            let footprint = comp.find_child("footprint").and_then(|n| n.children().get(1)).and_then(|v| v.as_str()).unwrap_or("").to_string();
            let lib_id = comp
                .find_child("libsource")
                .map(|ls| {
                    let lib = ls.find_child("lib").and_then(|n| n.children().get(1)).and_then(|v| v.as_str()).unwrap_or("");
                    let part = ls.find_child("part").and_then(|n| n.children().get(1)).and_then(|v| v.as_str()).unwrap_or("");
                    if !lib.is_empty() && !part.is_empty() { format!("{}:{}", lib, part) } else { String::new() }
                })
                .unwrap_or_default();
            let sheet_path = comp
                .find_child("sheetpath")
                .and_then(|sp| sp.find_child("names"))
                .and_then(|n| n.children().get(1))
                .and_then(|v| v.as_str())
                .unwrap_or("/")
                .to_string();
            components.insert(
                ref_des.clone(),
                EcadComponentSummary {
                    reference: ref_des,
                    value,
                    footprint,
                    lib_id,
                    sheet_path,
                    pins: Vec::new(),
                },
            );
        }
    }

    if let Some(nets_node) = root.find_child("nets") {
        for net_node in nets_node.find_children("net") {
            let code = net_node
                .find_child("code")
                .and_then(|n| n.children().get(1))
                .map(|v| v.as_str().map(|s| s.to_string()).or_else(|| v.as_i64().map(|i| i.to_string())).unwrap_or_default())
                .unwrap_or_default();
            let name = decode_kicad_slash(
                net_node
                    .find_child("name")
                    .and_then(|n| n.children().get(1))
                    .and_then(|v| v.as_str())
                    .unwrap_or(""),
            );
            let mut nodes = Vec::new();
            for node in net_node.find_children("node") {
                let r = node.find_child("ref").and_then(|n| n.children().get(1)).and_then(|v| v.as_str()).unwrap_or("").to_string();
                let p = node.find_child("pin").and_then(|n| n.children().get(1)).and_then(|v| v.as_str()).unwrap_or("").to_string();
                let pf = decode_kicad_slash(node.find_child("pinfunction").and_then(|n| n.children().get(1)).and_then(|v| v.as_str()).unwrap_or(""));
                let pt = node.find_child("pintype").and_then(|n| n.children().get(1)).and_then(|v| v.as_str()).unwrap_or("").to_string();
                if let Some(c) = components.get_mut(&r) {
                    c.pins.push(EcadPinConnection {
                        pin_num: p.clone(),
                        pin_name: pf.clone(),
                        pin_type: pt.clone(),
                        net_name: Some(name.clone()),
                    });
                }
                nodes.push(EcadNetNode { ref_des: r, pin: p, pin_function: pf });
            }
            nets.push(EcadNetSummary { code, name, nodes });
        }
    }

    Ok(EcadNetlistData {
        components: components.into_values().collect(),
        nets,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_minimal_kicad_xml_netlist() {
        let sample = r#"<?xml version="1.0" encoding="UTF-8"?>
<export version="E">
  <components>
    <comp ref="R1">
      <value>10k</value>
      <footprint>Resistor_SMD:R_0603_1608Metric</footprint>
      <libsource lib="Device" part="R"/>
      <sheetpath names="/" tstamps="/"/>
    </comp>
  </components>
  <nets>
    <net code="1" name="VCC">
      <node ref="R1" pin="1" pinfunction="1" pintype="passive"/>
    </net>
  </nets>
</export>"#;
        let parsed = parse_kicad_xml_netlist(sample).unwrap();
        assert_eq!(parsed.components.len(), 1);
        assert_eq!(parsed.components[0].reference, "R1");
        assert_eq!(parsed.components[0].lib_id, "Device:R");
        assert_eq!(parsed.nets.len(), 1);
        assert_eq!(parsed.nets[0].name, "VCC");
        assert_eq!(parsed.components[0].pins[0].net_name.as_deref(), Some("VCC"));
    }

    #[test]
    fn parses_kicad_sexpr_netlist_with_slash_escape() {
        let sexpr_net = r#"(export (version "E")
          (components
            (comp (ref "U1") (value "ATtiny85") (footprint "Package_SO:SOIC-8") (libsource (lib "MCU") (part "ATtiny85")))
          )
          (nets
            (net (code "1") (name "/ADC7{slash}PB6")
              (node (ref "U1") (pin "1") (pinfunction "ADC7{slash}PB6") (pintype "bidirectional"))
            )
          )
        )"#;
        let parsed = parse_kicad_sexpr_netlist(sexpr_net).unwrap();
        assert_eq!(parsed.nets[0].name, "/ADC7/PB6");
        assert_eq!(parsed.nets[0].nodes[0].pin_function, "ADC7/PB6");
    }
}

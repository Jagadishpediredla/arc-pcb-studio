//! Pure helpers for PCB Fabrication Package generation:
//! CSV parsing/escaping, KiCad POS -> JLCPCB CPL conversion, grouped BOM generation,
//! manufacturing layer selection, and recursive ZIP packaging.

use super::project::PcbLayerMeta;
use std::collections::BTreeMap;
use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use zip::write::FileOptions;
use zip::{CompressionMethod, ZipWriter};

pub fn sanitize_stem(raw: &str) -> String {
    let cleaned: String = raw
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '_' || c == '-' {
                c
            } else {
                '_'
            }
        })
        .collect();
    let trimmed = cleaned.trim_matches('_');
    if trimmed.is_empty() {
        "Circuit".to_string()
    } else {
        trimmed.to_string()
    }
}

pub fn select_fab_layers(layers: &[PcbLayerMeta]) -> Vec<String> {
    let selected: Vec<String> = layers
        .iter()
        .map(|l| l.canonical_name.clone())
        .filter(|name| {
            name.ends_with(".Cu")
                || matches!(
                    name.as_str(),
                    "F.Mask"
                        | "B.Mask"
                        | "F.Paste"
                        | "B.Paste"
                        | "F.SilkS"
                        | "B.SilkS"
                        | "F.Silkscreen"
                        | "B.Silkscreen"
                        | "Edge.Cuts"
                )
        })
        .collect();

    if selected.is_empty() {
        vec![
            "F.Cu", "B.Cu", "F.Mask", "B.Mask", "F.Paste", "B.Paste",
            "F.Silkscreen", "B.Silkscreen", "Edge.Cuts",
        ]
        .into_iter()
        .map(String::from)
        .collect()
    } else {
        selected
    }
}

pub fn resolve_silk_name(layers: &[PcbLayerMeta], front: bool) -> &'static str {
    let legacy = if front { "F.SilkS" } else { "B.SilkS" };
    if layers.iter().any(|l| l.canonical_name == legacy) {
        legacy
    } else if front {
        "F.Silkscreen"
    } else {
        "B.Silkscreen"
    }
}

pub fn parse_csv_line(line: &str) -> Vec<String> {
    let mut fields = Vec::new();
    let mut current = String::new();
    let mut in_quotes = false;
    let mut chars = line.chars().peekable();
    while let Some(c) = chars.next() {
        if in_quotes {
            if c == '"' {
                if chars.peek() == Some(&'"') {
                    chars.next();
                    current.push('"');
                } else {
                    in_quotes = false;
                }
            } else {
                current.push(c);
            }
        } else if c == '"' {
            in_quotes = true;
        } else if c == ',' {
            fields.push(current.trim().to_string());
            current.clear();
        } else {
            current.push(c);
        }
    }
    fields.push(current.trim().to_string());
    fields
}

pub fn csv_escape(val: &str) -> String {
    if val.contains(',') || val.contains('"') || val.contains('\n') || val.contains('\r') {
        format!("\"{}\"", val.replace('"', "\"\""))
    } else {
        val.to_string()
    }
}

fn natural_ref_key(r: &str) -> (String, u64, String) {
    let prefix: String = r.chars().take_while(|c| !c.is_ascii_digit()).collect();
    let rest: String = r.chars().skip(prefix.len()).collect();
    let num: u64 = rest
        .chars()
        .take_while(|c| c.is_ascii_digit())
        .collect::<String>()
        .parse()
        .unwrap_or(u64::MAX);
    (prefix, num, r.to_string())
}

/// Converts KiCad `pcb export pos --format csv --units mm` output into JLCPCB CPL format.
pub fn convert_kicad_pos_to_jlcpcb_cpl(raw_pos_csv: &str) -> Option<(String, usize)> {
    let mut lines = raw_pos_csv.lines().filter(|l| !l.trim().is_empty());
    let header_line = lines.next()?;
    let headers: Vec<String> = parse_csv_line(header_line)
        .into_iter()
        .map(|h| h.to_ascii_lowercase())
        .collect();

    let find_col = |names: &[&str]| -> Option<usize> {
        headers.iter().position(|h| names.iter().any(|n| h == n))
    };

    let i_ref = find_col(&["ref", "reference", "designator"])?;
    let i_val = find_col(&["val", "value", "comment"]).unwrap_or(1);
    let i_pkg = find_col(&["package", "footprint"]).unwrap_or(2);
    let i_x = find_col(&["posx", "mid x", "x"])?;
    let i_y = find_col(&["posy", "mid y", "y"])?;
    let i_rot = find_col(&["rot", "rotation"])?;
    let i_side = find_col(&["side", "layer"])?;

    let mut out = String::from("Designator,Val,Package,Mid X,Mid Y,Rotation,Layer\n");
    let mut count = 0usize;

    for line in lines {
        let cols = parse_csv_line(line);
        let get = |idx: usize| cols.get(idx).map(|s| s.as_str()).unwrap_or("");
        let designator = get(i_ref);
        if designator.is_empty() {
            continue;
        }
        let side_raw = get(i_side).to_ascii_lowercase();
        let layer = if side_raw.starts_with("bot") || side_raw == "b.cu" || side_raw == "back" {
            "Bottom"
        } else {
            "Top"
        };
        let row = [
            csv_escape(designator),
            csv_escape(get(i_val)),
            csv_escape(get(i_pkg)),
            csv_escape(get(i_x)),
            csv_escape(get(i_y)),
            csv_escape(get(i_rot)),
            layer.to_string(),
        ];
        out.push_str(&row.join(","));
        out.push('\n');
        count += 1;
    }

    Some((out, count))
}

/// Groups a KiCad BOM CSV (or POS CSV fallback) into a fab-ready grouped BOM CSV.
/// Never synthesizes fake MPN or LCSC part numbers — preserves real values from the source CSV.
pub fn build_grouped_fab_bom(raw_csv: &str) -> Option<String> {
    let mut lines = raw_csv.lines().filter(|l| !l.trim().is_empty());
    let header_line = lines.next()?;
    let headers: Vec<String> = parse_csv_line(header_line)
        .into_iter()
        .map(|h| h.to_ascii_lowercase())
        .collect();

    let find_col = |names: &[&str]| -> Option<usize> {
        headers.iter().position(|h| names.iter().any(|n| h == n || h.contains(n)))
    };

    let i_ref = find_col(&["refs", "reference", "designator", "ref"])?;
    let i_val = find_col(&["value", "comment", "val"])?;
    let i_fp = find_col(&["footprint", "package"])?;
    let i_mpn = find_col(&["mpn", "manufacturer part", "part number", "manf#"]);
    let i_lcsc = find_col(&["lcsc", "jlcpcb"]);
    let i_dnp = find_col(&["dnp", "exclude from bom"]);

    let mut groups: BTreeMap<(String, String, String, String), Vec<String>> = BTreeMap::new();

    for line in lines {
        let cols = parse_csv_line(line);
        let get = |idx: usize| cols.get(idx).map(|s| s.trim()).unwrap_or("");
        if let Some(dnp_idx) = i_dnp {
            let dnp_val = get(dnp_idx).to_ascii_lowercase();
            if matches!(dnp_val.as_str(), "dnp" | "true" | "1" | "yes") {
                continue;
            }
        }
        let raw_refs = get(i_ref);
        if raw_refs.is_empty() {
            continue;
        }
        let val = get(i_val).to_string();
        let fp = get(i_fp).to_string();
        let mpn = i_mpn.map(get).unwrap_or("").to_string();
        let lcsc = i_lcsc.map(get).unwrap_or("").to_string();

        let entry = groups.entry((val, fp, mpn, lcsc)).or_default();
        for token in raw_refs.split([',', ' ', ';']) {
            let t = token.trim();
            if !t.is_empty() && !entry.iter().any(|existing| existing == t) {
                entry.push(t.to_string());
            }
        }
    }

    if groups.is_empty() {
        return None;
    }

    let mut out = String::from("Comment,Designator,Footprint,Quantity,MPN,LCSC Part #\n");
    for ((val, fp, mpn, lcsc), mut refs) in groups {
        refs.sort_by_key(|r| natural_ref_key(r));
        let qty = refs.len().to_string();
        let designators = refs.join(", ");
        let row = [
            csv_escape(&val),
            csv_escape(&designators),
            csv_escape(&fp),
            qty,
            csv_escape(&mpn),
            csv_escape(&lcsc),
        ];
        out.push_str(&row.join(","));
        out.push('\n');
    }
    Some(out)
}

pub fn collect_files_recursive(
    root: &Path,
    dir: &Path,
    out: &mut Vec<(String, PathBuf)>,
) -> Result<(), String> {
    let entries = fs::read_dir(dir)
        .map_err(|e| format!("Failed to read directory {}: {}", dir.display(), e))?;
    let mut paths: Vec<PathBuf> = entries
        .filter_map(|e| e.ok().map(|entry| entry.path()))
        .collect();
    paths.sort();
    for path in paths {
        if path.is_dir() {
            collect_files_recursive(root, &path, out)?;
        } else if path.is_file() {
            let rel = path
                .strip_prefix(root)
                .map_err(|e| format!("Path strip error: {}", e))?
                .to_string_lossy()
                .replace('\\', "/");
            out.push((rel, path));
        }
    }
    Ok(())
}

pub fn zip_directory_contents(source_dir: &Path, dest_zip: &Path) -> Result<Vec<String>, String> {
    if let Some(parent) = dest_zip.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("Failed to create output directory {}: {}", parent.display(), e))?;
    }
    let mut files = Vec::new();
    collect_files_recursive(source_dir, source_dir, &mut files)?;
    if files.is_empty() {
        return Err(format!("No files available to package in {}", source_dir.display()));
    }

    let zip_file = File::create(dest_zip)
        .map_err(|e| format!("Failed to create ZIP archive {}: {}", dest_zip.display(), e))?;
    let mut zip = ZipWriter::new(zip_file);
    let opts = FileOptions::default()
        .compression_method(CompressionMethod::Deflated)
        .unix_permissions(0o644);

    let mut included = Vec::with_capacity(files.len());
    let mut buf = Vec::new();
    for (rel_name, abs_path) in files {
        zip.start_file(&rel_name, opts)
            .map_err(|e| format!("ZIP entry error for {}: {}", rel_name, e))?;
        buf.clear();
        File::open(&abs_path)
            .and_then(|mut f| f.read_to_end(&mut buf))
            .map_err(|e| format!("Failed reading {}: {}", abs_path.display(), e))?;
        zip.write_all(&buf)
            .map_err(|e| format!("Failed writing ZIP entry {}: {}", rel_name, e))?;
        included.push(rel_name);
    }
    zip.finish()
        .map_err(|e| format!("Failed finalizing ZIP archive {}: {}", dest_zip.display(), e))?;
    Ok(included)
}

#[cfg(test)]
mod tests {
    use super::*;
    use uuid::Uuid;

    #[test]
    fn converts_kicad_pos_csv_to_jlcpcb_cpl() {
        let raw = "Ref,Val,Package,PosX,PosY,Rot,Side\n\
\"R1\",\"10k\",\"R_0603_1608Metric\",12.5000,-8.2500,90.0000,top\n\
\"U1\",\"ESP32-S3\",\"QFN-56\",30.0000,-20.0000,0.0000,bottom\n";
        let (cpl, count) = convert_kicad_pos_to_jlcpcb_cpl(raw).expect("valid POS");
        assert_eq!(count, 2);
        let lines: Vec<&str> = cpl.lines().collect();
        assert_eq!(lines[0], "Designator,Val,Package,Mid X,Mid Y,Rotation,Layer");
        assert_eq!(lines[1], "R1,10k,R_0603_1608Metric,12.5000,-8.2500,90.0000,Top");
        assert_eq!(lines[2], "U1,ESP32-S3,QFN-56,30.0000,-20.0000,0.0000,Bottom");
    }

    #[test]
    fn groups_bom_naturally_and_skips_dnp() {
        let raw = "\"Refs\",\"Value\",\"Footprint\",\"MPN\",\"LCSC\",\"DNP\"\n\
\"R10, R2\",\"10k\",\"R_0603\",\"RC0603FR-0710KL\",\"C25804\",\"\"\n\
\"R1\",\"10k\",\"R_0603\",\"RC0603FR-0710KL\",\"C25804\",\"\"\n\
\"R99\",\"0R\",\"R_0603\",\"\",\"\",\"DNP\"\n";
        let grouped = build_grouped_fab_bom(raw).expect("grouped BOM");
        let lines: Vec<&str> = grouped.lines().collect();
        assert_eq!(lines.len(), 2);
        assert_eq!(lines[0], "Comment,Designator,Footprint,Quantity,MPN,LCSC Part #");
        assert_eq!(lines[1], "10k,\"R1, R2, R10\",R_0603,3,RC0603FR-0710KL,C25804");
    }

    #[test]
    fn selects_copper_and_manufacturing_layers_only() {
        let layers = vec![
            PcbLayerMeta { id: 0, canonical_name: "F.Cu".into(), layer_type: "signal".into(), visible_default: true },
            PcbLayerMeta { id: 1, canonical_name: "In1.Cu".into(), layer_type: "signal".into(), visible_default: true },
            PcbLayerMeta { id: 2, canonical_name: "In2.Cu".into(), layer_type: "signal".into(), visible_default: true },
            PcbLayerMeta { id: 31, canonical_name: "B.Cu".into(), layer_type: "signal".into(), visible_default: true },
            PcbLayerMeta { id: 37, canonical_name: "F.Silkscreen".into(), layer_type: "user".into(), visible_default: true },
            PcbLayerMeta { id: 38, canonical_name: "F.Mask".into(), layer_type: "user".into(), visible_default: true },
            PcbLayerMeta { id: 44, canonical_name: "Edge.Cuts".into(), layer_type: "user".into(), visible_default: true },
            PcbLayerMeta { id: 48, canonical_name: "User.Comments".into(), layer_type: "user".into(), visible_default: false },
        ];
        let picked = select_fab_layers(&layers);
        assert!(picked.contains(&"In1.Cu".to_string()));
        assert!(picked.contains(&"Edge.Cuts".to_string()));
        assert!(!picked.contains(&"User.Comments".to_string()));
    }

    #[test]
    fn zips_directory_recursively_with_unix_paths() {
        let base = std::env::temp_dir().join(format!("arc_fab_zip_test_{}", Uuid::new_v4()));
        let sub = base.join("gerbers");
        fs::create_dir_all(&sub).unwrap();
        fs::write(sub.join("board-F_Cu.gbr"), "G04 test*").unwrap();
        fs::write(base.join("FAB_README.txt"), "hello").unwrap();
        let out_zip = std::env::temp_dir().join(format!("arc_fab_out_{}.zip", Uuid::new_v4()));

        let included = zip_directory_contents(&base, &out_zip).unwrap();
        assert_eq!(included, vec!["FAB_README.txt", "gerbers/board-F_Cu.gbr"]);
        assert!(out_zip.is_file());

        let _ = fs::remove_dir_all(&base);
        let _ = fs::remove_file(&out_zip);
    }
}

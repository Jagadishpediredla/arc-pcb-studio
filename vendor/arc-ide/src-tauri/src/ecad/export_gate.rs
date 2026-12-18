//! Manufacturing exports consume an isolated, freshly validated design snapshot.
//! Frontend caches and agent-supplied bypass flags cannot authorize fabrication.
use super::validation::{run_drc, run_erc};
use serde_json::{json, Value};
use std::{collections::HashSet, fs, path::{Component, Path, PathBuf}};
use sha2::{Digest, Sha256};
use crate::pcb::sexpr::parse_sexpr;

#[derive(Debug)]
pub struct SnapshotInput {
    source: PathBuf,
    digest: Option<[u8; 32]>,
}

impl SnapshotInput {
    pub fn copy(source: &Path, destinations: &[&Path], optional: bool) -> Result<Self, String> {
        let bytes = match fs::read(source) {
            Ok(bytes) => bytes,
            Err(error) if optional && error.kind() == std::io::ErrorKind::NotFound => {
                return Ok(Self { source: source.into(), digest: None });
            }
            Err(error) => return Err(format!("Could not snapshot {}: {error}", source.display())),
        };
        for destination in destinations {
            use std::io::Write;
            fs::OpenOptions::new().write(true).create_new(true).open(destination)
                .and_then(|mut file| file.write_all(&bytes))
                .map_err(|error| format!("Could not write snapshot {}: {error}", destination.display()))?;
        }
        Ok(Self { source: source.into(), digest: Some(Sha256::digest(&bytes).into()) })
    }

    pub fn verify_current(&self) -> Result<(), String> {
        let current = match fs::read(&self.source) {
            Ok(bytes) => Some(Sha256::digest(bytes).into()),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => None,
            Err(error) => return Err(format!("Could not recheck {}: {error}", self.source.display())),
        };
        if current != self.digest {
            return Err(format!("Design changed during autorouting: {}. Candidate was retained and the source board was not replaced.", self.source.display()));
        }
        Ok(())
    }
}

pub fn copy_schematic_snapshot(source: &Path, destination: &Path) -> Result<Vec<SnapshotInput>, String> {
    let source = fs::canonicalize(source).map_err(|e| e.to_string())?;
    let root = source.parent().ok_or("Schematic parent unavailable")?;
    let target_root = destination.parent().ok_or("Snapshot parent unavailable")?;
    let root_name = PathBuf::from(source.file_name().ok_or("Schematic filename unavailable")?);
    let mut pending = vec![root_name.clone()];
    let mut visited = HashSet::new();
    let mut inputs = Vec::new();
    while let Some(relative) = pending.pop() {
        if !visited.insert(relative.clone()) { continue; }
        let path = root.join(&relative);
        let resolved = fs::canonicalize(&path).map_err(|e| format!("Missing schematic sheet {}: {e}", path.display()))?;
        if !resolved.starts_with(root) {
            return Err("Schematic dependency outside project directory".into());
        }
        let target = if relative == root_name { destination.to_path_buf() } else { target_root.join(&relative) };
        if target == destination && relative != root_name {
            return Err("Schematic sheet filename conflicts with snapshot root".into());
        }
        fs::create_dir_all(target.parent().ok_or("Invalid sheet path")?).map_err(|e| e.to_string())?;
        inputs.push(SnapshotInput::copy(&path, &[&target], false)?);
        let content = fs::read_to_string(&target).map_err(|e| e.to_string())?;
        let ast = parse_sexpr(&content).map_err(|e| format!("Invalid schematic sheet {}: {e}", path.display()))?;
        for sheet in ast.find_children("sheet") {
            let filename = sheet.find_children("property").find_map(|property| {
                let fields = property.children();
                let key = fields.get(1)?.as_str()?;
                if key.eq_ignore_ascii_case("sheetfile") || key.eq_ignore_ascii_case("sheet file") {
                    fields.get(2)?.as_str()
                } else { None }
            }).filter(|name| !name.is_empty()).ok_or("Hierarchical sheet is missing its filename")?;
            let mut child = relative.parent().unwrap_or(Path::new("")).to_path_buf();
            for part in Path::new(filename).components() {
                match part {
                    Component::Normal(name) => child.push(name),
                    Component::CurDir => {}
                    Component::ParentDir if child.pop() => {}
                    _ => return Err(format!("Schematic sheet path must stay inside the project: {filename}")),
                }
            }
            if !child.extension().is_some_and(|ext| ext.eq_ignore_ascii_case("kicad_sch")) {
                return Err(format!("Unsupported schematic sheet format: {filename}"));
            }
            pending.push(child);
        }
    }
    Ok(inputs)
}

pub async fn verified_export_args(cli: &str, args: &Value) -> Result<Option<Value>, String> {
    let target = args["target"].as_str().unwrap_or("").to_lowercase();
    let board_export = matches!(target.as_str(), "gerbers" | "drill" | "pos_csv" | "step");
    if !board_export && target != "bom_csv" { return Ok(None); }
    let key = if board_export { "pcb_path" } else { "sch_path" };
    let inferred_sch: Option<String> = if !board_export
        && args[key].as_str().map(str::trim).filter(|s| !s.is_empty()).is_none()
        && args["file"].as_str().map(str::trim).filter(|s| !s.is_empty()).is_none()
    {
        args["pcb_path"]
            .as_str()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .and_then(|pcb| {
                let candidate = Path::new(pcb).with_extension("kicad_sch");
                candidate.is_file().then(|| candidate.to_string_lossy().to_string())
            })
            .or_else(|| {
                args["project_root"]
                    .as_str()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .and_then(|pr| {
                        super::project::discover_project(Path::new(pr))
                            .ok()
                            .and_then(|p| p.root_sch_path)
                    })
            })
    } else {
        None
    };
    let source_str = args[key]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .or_else(|| (!board_export).then(|| args["file"].as_str().map(str::trim).filter(|s| !s.is_empty())).flatten())
        .or(inferred_sch.as_deref())
        .ok_or_else(|| format!("{target} requires {key}"))?;
    let source = Path::new(source_str);
    let root = source.parent().ok_or("Design parent unavailable")?;
    let snapshot = root.join(".arc-ecad/validated-exports").join(uuid::Uuid::new_v4().to_string());
    fs::create_dir_all(&snapshot).map_err(|e| e.to_string())?;
    let destination = snapshot.join(source.file_name().ok_or("Design filename unavailable")?);
    let sch_source = args["sch_path"].as_str().map(std::path::PathBuf::from)
        .unwrap_or_else(|| source.with_extension("kicad_sch"));
    let sch = destination.with_extension("kicad_sch");
    if board_export {
        SnapshotInput::copy(source, &[&destination], false)?;
        copy_schematic_snapshot(&sch_source, &sch)?;
    } else {
        copy_schematic_snapshot(source, &sch)?;
    }
    for extension in ["kicad_pro", "kicad_dru"] {
        let companion = source.with_extension(extension);
        SnapshotInput::copy(&companion, &[&destination.with_extension(extension)], true)?;
    }
    let erc = match super::native_standalone::netlist_erc::run_erc_native(&snapshot, &sch) {
        Ok(rep) => rep,
        Err(_) => run_erc(cli, &snapshot, &sch).await?,
    };
    if !erc.passed { return Err(format!("Manufacturing export blocked by {} fresh ERC errors; evidence: {}", erc.error_count, erc.raw_report_path)); }
    let drc = if board_export {
        let report = match super::native_standalone::drc::run_drc_native(&snapshot, &destination, true) {
            Ok(rep) => rep,
            Err(_) => run_drc(cli, &snapshot, &destination, true).await?,
        };
        if !report.passed { return Err(format!("Manufacturing export blocked by {} fresh DRC/parity errors; evidence: {}", report.error_count, report.raw_report_path)); }
        Some(report)
    } else { None };
    fs::write(snapshot.join("validation.json"), serde_json::to_vec_pretty(&json!({"erc": erc, "drc": drc})).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
    let mut prepared = args.clone();
    prepared[key] = json!(destination);
    prepared["sch_path"] = json!(sch);
    // Keep artifacts at the original project location, never in a temporary path.
    if prepared.get("project_root").is_none() { prepared["project_root"] = json!(root); }
    Ok(Some(prepared))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn snapshots_nested_sheets_and_detects_edits_to_children() {
        let source = tempfile::tempdir().unwrap();
        let snapshot = tempfile::tempdir().unwrap();
        let root = source.path().join("root.kicad_sch");
        let child = source.path().join("nested/child.kicad_sch");
        fs::create_dir(child.parent().unwrap()).unwrap();
        fs::write(&root, r#"(kicad_sch (sheet (property "Sheetfile" "nested/child.kicad_sch")))"#).unwrap();
        fs::write(&child, r#"(kicad_sch (sheet (property "Sheet file" "../shared.kicad_sch")))"#).unwrap();
        let shared = source.path().join("shared.kicad_sch");
        let destination = snapshot.path().join("renamed.kicad_sch");
        assert!(copy_schematic_snapshot(&root, &destination).unwrap_err().contains("Missing schematic sheet"));

        fs::write(&shared, "(kicad_sch)").unwrap();
        let destination = snapshot.path().join("retry/renamed.kicad_sch");
        let inputs = copy_schematic_snapshot(&root, &destination).unwrap();
        assert_eq!(inputs.len(), 3);
        assert!(snapshot.path().join("retry/nested/child.kicad_sch").is_file());
        assert!(inputs.iter().all(|input| input.verify_current().is_ok()));
        fs::write(&shared, "(kicad_sch (version 20250114))").unwrap();
        assert!(inputs.iter().any(|input| input.verify_current().is_err()));
    }
}

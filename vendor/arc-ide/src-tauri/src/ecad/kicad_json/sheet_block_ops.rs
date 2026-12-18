//! Full CRUD management for internal hierarchical sheets and functional blocks in `kicad.json`.
//!
//! Supported operations (usable standalone or inside `ecad_manage_layout` `batch`):
//! - Sheets: `add_sheet`, `edit_sheet`, `rename_sheet`, `delete_sheet`
//! - Blocks: `add_block`, `edit_block`, `rename_block`, `delete_block`, `move_block`

use super::compiler::{lint_and_compile_kicad_json, KicadJsonSyncResult};
use super::decompiler::decompile_schematic_to_kicad_json;
use super::schema::{
    resolve_kicad_json_path, resolve_root_sch_for_json, sha256_hex, KicadJsonBlock, KicadJsonDoc,
    KicadJsonPort, KicadJsonSheet,
};
use super::SyncHashRegistry;
use std::fs;
use std::path::{Path, PathBuf};

#[derive(Debug, Default, Clone)]
pub struct SheetBlockMutationArgs {
    pub sheet_id: Option<String>,
    pub new_sheet_id: Option<String>,
    pub target_sheet_id: Option<String>,
    pub title: Option<String>,
    pub filename: Option<String>,
    pub paper: Option<String>,
    pub row: Option<u8>,
    pub ports: Option<Vec<KicadJsonPort>>,
    pub add_ports: Vec<KicadJsonPort>,
    pub remove_ports: Vec<String>,
    pub block_id: Option<String>,
    pub new_block_id: Option<String>,
    pub bounds: Option<[f64; 4]>,
    pub power_flags: Option<Vec<String>>,
    pub notes: Option<Vec<String>>,
    pub move_blocks_to: Option<String>,
}

fn opt_trimmed(val: &Option<String>) -> Option<&str> {
    val.as_deref().map(str::trim).filter(|s| !s.is_empty())
}

fn req_trimmed<'a>(val: &'a Option<String>, err_msg: &str) -> Result<&'a str, String> {
    opt_trimmed(val).ok_or_else(|| err_msg.to_string())
}

fn normalize_sch_filename(raw: &str) -> String {
    let trimmed = raw.trim().replace('\\', "/");
    let leaf = trimmed.rsplit('/').next().unwrap_or("").trim();
    if leaf.is_empty() {
        return String::new();
    }
    if leaf.to_ascii_lowercase().ends_with(".kicad_sch") {
        leaf.to_string()
    } else {
        format!("{}.kicad_sch", leaf)
    }
}

fn filename_in_use(doc: &KicadJsonDoc, root_sch_name: &str, fname: &str, ignore_idx: Option<usize>) -> bool {
    fname.eq_ignore_ascii_case(root_sch_name)
        || doc.sheets.iter().enumerate().any(|(i, s)| Some(i) != ignore_idx && s.filename.eq_ignore_ascii_case(fname))
}

fn find_block_mut<'a>(doc: &'a mut KicadJsonDoc, block_id: &str) -> Option<&'a mut KicadJsonBlock> {
    if let Some(b) = doc.blocks.iter_mut().find(|b| b.id.eq_ignore_ascii_case(block_id)) {
        return Some(b);
    }
    doc.sheets.iter_mut().find_map(|s| s.blocks.iter_mut().find(|b| b.id.eq_ignore_ascii_case(block_id)))
}

fn block_id_exists(doc: &KicadJsonDoc, block_id: &str) -> bool {
    doc.blocks.iter().any(|b| b.id.eq_ignore_ascii_case(block_id))
        || doc.sheets.iter().any(|s| s.blocks.iter().any(|b| b.id.eq_ignore_ascii_case(block_id)))
}

fn remove_block_by_id(doc: &mut KicadJsonDoc, bid: &str) -> Option<KicadJsonBlock> {
    if let Some(pos) = doc.blocks.iter().position(|b| b.id.eq_ignore_ascii_case(bid)) {
        return Some(doc.blocks.remove(pos));
    }
    for s in &mut doc.sheets {
        if let Some(pos) = s.blocks.iter().position(|b| b.id.eq_ignore_ascii_case(bid)) {
            return Some(s.blocks.remove(pos));
        }
    }
    None
}

fn rewrite_endpoint(endpoint: &str, old_sid: &str, new_sid: &str) -> String {
    if let Some((prefix, rest)) = endpoint.split_once('.') {
        if prefix.trim().eq_ignore_ascii_case(old_sid) {
            return format!("{}.{}", new_sid, rest);
        }
    }
    endpoint.to_string()
}

fn endpoint_has_sheet(endpoint: &str, sid: &str) -> bool {
    endpoint.split_once('.').map(|(p, _)| p.trim().eq_ignore_ascii_case(sid)).unwrap_or(false)
}

fn endpoint_has_port(endpoint: &str, sid: &str, port: &str) -> bool {
    endpoint
        .split_once('.')
        .map(|(p, n)| p.trim().eq_ignore_ascii_case(sid) && n.trim().eq_ignore_ascii_case(port))
        .unwrap_or(false)
}

fn safe_remove_child_sch(project_dir: &Path, root_sch_file: &str, filename: &str) {
    let clean = normalize_sch_filename(filename);
    if clean.is_empty() || clean.eq_ignore_ascii_case(root_sch_file) {
        return;
    }
    let path = project_dir.join(&clean);
    if path.is_file() {
        let _ = fs::remove_file(&path);
    }
}

/// Executes full CRUD for hierarchical internal sheets and functional blocks in `kicad.json`
/// and recompiles the KiCad schematic hierarchy atomically.
pub fn manage_sheet_or_block_operation(
    entry_path: &Path,
    op: &str,
    args: &SheetBlockMutationArgs,
    symbols_dir: Option<&Path>,
    footprints_dir: Option<&Path>,
    registry: &SyncHashRegistry,
) -> Result<KicadJsonSyncResult, String> {
    let json_path = resolve_kicad_json_path(entry_path);
    if !json_path.is_file()
        && entry_path.is_file()
        && entry_path.extension().and_then(|e| e.to_str()) == Some("kicad_sch")
    {
        let _ = decompile_schematic_to_kicad_json(entry_path, &json_path, registry)?;
    }

    let dir_lock = registry.lock_for_dir(&json_path);
    let _guard = dir_lock.lock().unwrap_or_else(|e| e.into_inner());

    let raw = fs::read_to_string(&json_path)
        .map_err(|e| format!("Failed reading {}: {}", json_path.display(), e))?;
    let mut doc: KicadJsonDoc = serde_json::from_str(&raw)
        .map_err(|e| format!("Invalid kicad.json: {}", e))?;

    let root_sch_path = resolve_root_sch_for_json(&json_path, &doc);
    let project_dir: PathBuf = root_sch_path
        .parent()
        .map(Path::to_path_buf)
        .unwrap_or_else(|| json_path.parent().unwrap_or_else(|| Path::new(".")).to_path_buf());
    let root_sch_name = doc.effective_sch_filename();
    let mut files_to_cleanup: Vec<String> = Vec::new();

    match op.trim().to_ascii_lowercase().as_str() {
        "add_sheet" => {
            let sid = req_trimmed(&args.sheet_id, "add_sheet requires 'sheet_id'.")?;
            if sid.eq_ignore_ascii_case("root") {
                return Err("Sheet ID 'root' is reserved for the root schematic.".to_string());
            }
            if doc.sheets.iter().any(|s| s.sheet_id.eq_ignore_ascii_case(sid)) {
                return Err(format!("Sheet '{}' already exists.", sid));
            }
            let fname = opt_trimmed(&args.filename)
                .map(normalize_sch_filename)
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| normalize_sch_filename(sid));
            if filename_in_use(&doc, &root_sch_name, &fname, None) {
                return Err(format!("Sheet filename '{}' is already in use.", fname));
            }
            let mut ports = args.ports.clone().unwrap_or_default();
            for p in &args.add_ports {
                if !ports.iter().any(|x| x.name.eq_ignore_ascii_case(&p.name)) {
                    ports.push(p.clone());
                }
            }
            doc.sheets.push(KicadJsonSheet {
                sheet_id: sid.to_string(),
                filename: fname,
                title: opt_trimmed(&args.title).unwrap_or(sid).to_string(),
                paper: opt_trimmed(&args.paper).map(String::from).or_else(|| doc.paper.clone()),
                row: args.row,
                ports,
                blocks: Vec::new(),
            });
        }

        "edit_sheet" => {
            let sid = req_trimmed(&args.sheet_id, "edit_sheet requires 'sheet_id'.")?;
            let idx = doc
                .sheets
                .iter()
                .position(|s| s.sheet_id.eq_ignore_ascii_case(sid))
                .ok_or_else(|| format!("Sheet '{}' not found.", sid))?;

            if let Some(raw_fname) = args.filename.as_deref() {
                let new_fname = normalize_sch_filename(raw_fname);
                if new_fname.is_empty() {
                    return Err("edit_sheet received empty 'filename'.".to_string());
                }
                if !doc.sheets[idx].filename.eq_ignore_ascii_case(&new_fname) {
                    if filename_in_use(&doc, &root_sch_name, &new_fname, Some(idx)) {
                        return Err(format!("Sheet filename '{}' is already in use.", new_fname));
                    }
                    files_to_cleanup.push(doc.sheets[idx].filename.clone());
                    doc.sheets[idx].filename = new_fname;
                }
            }
            if let Some(t) = opt_trimmed(&args.title) {
                doc.sheets[idx].title = t.to_string();
            }
            if let Some(p) = opt_trimmed(&args.paper) {
                doc.sheets[idx].paper = Some(p.to_string());
            }
            if args.row.is_some() {
                doc.sheets[idx].row = args.row;
            }
            if let Some(ref replacement_ports) = args.ports {
                doc.sheets[idx].ports = replacement_ports.clone();
            }
            for p in &args.add_ports {
                if let Some(ex) = doc.sheets[idx].ports.iter_mut().find(|x| x.name.eq_ignore_ascii_case(&p.name)) {
                    *ex = p.clone();
                } else {
                    doc.sheets[idx].ports.push(p.clone());
                }
            }
            if !args.remove_ports.is_empty() {
                let target_sid = doc.sheets[idx].sheet_id.clone();
                doc.sheets[idx]
                    .ports
                    .retain(|p| !args.remove_ports.iter().any(|rm| p.name.eq_ignore_ascii_case(rm.trim())));
                doc.inter_sheet_connections.retain(|c| {
                    !args.remove_ports.iter().any(|rm| {
                        let r = rm.trim();
                        endpoint_has_port(&c.from, &target_sid, r) || endpoint_has_port(&c.to, &target_sid, r)
                    })
                });
            }
        }

        "rename_sheet" => {
            let old_sid = req_trimmed(&args.sheet_id, "rename_sheet requires 'sheet_id'.")?;
            let new_sid = opt_trimmed(&args.new_sheet_id)
                .or_else(|| opt_trimmed(&args.target_sheet_id))
                .ok_or_else(|| "rename_sheet requires 'new_sheet_id'.".to_string())?;
            if new_sid.eq_ignore_ascii_case("root") {
                return Err("Sheet ID 'root' is reserved for the root schematic.".to_string());
            }
            let idx = doc
                .sheets
                .iter()
                .position(|s| s.sheet_id.eq_ignore_ascii_case(old_sid))
                .ok_or_else(|| format!("Sheet '{}' not found.", old_sid))?;
            if doc.sheets.iter().enumerate().any(|(i, s)| i != idx && s.sheet_id.eq_ignore_ascii_case(new_sid)) {
                return Err(format!("Sheet '{}' already exists.", new_sid));
            }

            let actual_old_sid = doc.sheets[idx].sheet_id.clone();
            let old_fname = doc.sheets[idx].filename.clone();
            let desired_fname = if let Some(f) = opt_trimmed(&args.filename).map(normalize_sch_filename).filter(|s| !s.is_empty()) {
                f
            } else if old_fname.eq_ignore_ascii_case(&normalize_sch_filename(&actual_old_sid)) {
                normalize_sch_filename(new_sid)
            } else {
                old_fname.clone()
            };

            if !desired_fname.eq_ignore_ascii_case(&old_fname) {
                if filename_in_use(&doc, &root_sch_name, &desired_fname, Some(idx)) {
                    return Err(format!("Sheet filename '{}' is already in use.", desired_fname));
                }
                files_to_cleanup.push(old_fname);
                doc.sheets[idx].filename = desired_fname;
            }

            doc.sheets[idx].sheet_id = new_sid.to_string();
            if let Some(t) = opt_trimmed(&args.title) {
                doc.sheets[idx].title = t.to_string();
            } else if doc.sheets[idx].title.eq_ignore_ascii_case(&actual_old_sid) {
                doc.sheets[idx].title = new_sid.to_string();
            }
            for conn in &mut doc.inter_sheet_connections {
                conn.from = rewrite_endpoint(&conn.from, &actual_old_sid, new_sid);
                conn.to = rewrite_endpoint(&conn.to, &actual_old_sid, new_sid);
            }
        }

        "delete_sheet" => {
            let sid = req_trimmed(&args.sheet_id, "delete_sheet requires 'sheet_id'.")?;
            let idx = doc
                .sheets
                .iter()
                .position(|s| s.sheet_id.eq_ignore_ascii_case(sid))
                .ok_or_else(|| format!("Sheet '{}' not found.", sid))?;

            let removed = doc.sheets.remove(idx);
            files_to_cleanup.push(removed.filename.clone());

            if let Some(dst) = opt_trimmed(&args.move_blocks_to).or_else(|| opt_trimmed(&args.target_sheet_id)) {
                if dst.eq_ignore_ascii_case("root") {
                    doc.blocks.extend(removed.blocks);
                } else {
                    let target = doc
                        .sheets
                        .iter_mut()
                        .find(|s| s.sheet_id.eq_ignore_ascii_case(dst))
                        .ok_or_else(|| format!("move_blocks_to target sheet '{}' not found.", dst))?;
                    target.blocks.extend(removed.blocks);
                }
            }
            doc.inter_sheet_connections
                .retain(|c| !endpoint_has_sheet(&c.from, &removed.sheet_id) && !endpoint_has_sheet(&c.to, &removed.sheet_id));
        }

        "add_block" => {
            let bid = req_trimmed(&args.block_id, "add_block requires 'block_id'.")?;
            if block_id_exists(&doc, bid) {
                return Err(format!("Block '{}' already exists.", bid));
            }
            let new_block = KicadJsonBlock {
                id: bid.to_string(),
                title: opt_trimmed(&args.title).unwrap_or(bid).to_string(),
                row: args.row,
                weight: None,
                bounds: args.bounds,
                power_flags: args.power_flags.clone().unwrap_or_default(),
                hierarchical_nets: Vec::new(),
                components: Vec::new(),
                notes: args.notes.clone().unwrap_or_default(),
            };
            let dst = opt_trimmed(&args.target_sheet_id)
                .or_else(|| opt_trimmed(&args.sheet_id))
                .unwrap_or("root");
            if dst.eq_ignore_ascii_case("root") {
                doc.blocks.push(new_block);
            } else {
                let sheet = doc
                    .sheets
                    .iter_mut()
                    .find(|s| s.sheet_id.eq_ignore_ascii_case(dst))
                    .ok_or_else(|| format!("Target sheet '{}' not found.", dst))?;
                sheet.blocks.push(new_block);
            }
        }

        "edit_block" => {
            let bid = req_trimmed(&args.block_id, "edit_block requires 'block_id'.")?;
            let blk = find_block_mut(&mut doc, bid).ok_or_else(|| format!("Block '{}' not found.", bid))?;
            if let Some(t) = opt_trimmed(&args.title) {
                blk.title = t.to_string();
            }
            if args.row.is_some() {
                blk.row = args.row;
            }
            if args.bounds.is_some() {
                blk.bounds = args.bounds;
            }
            if let Some(ref pf) = args.power_flags {
                blk.power_flags = pf.clone();
            }
            if let Some(ref notes) = args.notes {
                blk.notes = notes.clone();
            }
        }

        "rename_block" => {
            let bid = req_trimmed(&args.block_id, "rename_block requires 'block_id'.")?;
            let new_bid = opt_trimmed(&args.new_block_id);
            let new_title = opt_trimmed(&args.title);
            if new_bid.is_none() && new_title.is_none() {
                return Err("rename_block requires 'new_block_id' and/or 'title'.".to_string());
            }
            if let Some(nb) = new_bid {
                if !nb.eq_ignore_ascii_case(bid) && block_id_exists(&doc, nb) {
                    return Err(format!("Block '{}' already exists.", nb));
                }
            }
            let blk = find_block_mut(&mut doc, bid).ok_or_else(|| format!("Block '{}' not found.", bid))?;
            let old_id = blk.id.clone();
            if let Some(nb) = new_bid {
                blk.id = nb.to_string();
                if new_title.is_none() && blk.title.eq_ignore_ascii_case(&old_id) {
                    blk.title = nb.to_string();
                }
            }
            if let Some(t) = new_title {
                blk.title = t.to_string();
            }
        }

        "delete_block" => {
            let bid = req_trimmed(&args.block_id, "delete_block requires 'block_id'.")?;
            if remove_block_by_id(&mut doc, bid).is_none() {
                return Err(format!("Block '{}' not found.", bid));
            }
        }

        "move_block" => {
            let bid = req_trimmed(&args.block_id, "move_block requires 'block_id'.")?;
            let dst = req_trimmed(&args.target_sheet_id, "move_block requires 'target_sheet_id' (or 'root').")?;
            let blk = remove_block_by_id(&mut doc, bid).ok_or_else(|| format!("Block '{}' not found.", bid))?;
            if dst.eq_ignore_ascii_case("root") {
                doc.blocks.push(blk);
            } else {
                let sheet = doc
                    .sheets
                    .iter_mut()
                    .find(|s| s.sheet_id.eq_ignore_ascii_case(dst))
                    .ok_or_else(|| format!("Target sheet '{}' not found.", dst))?;
                sheet.blocks.push(blk);
            }
        }

        other => {
            return Err(format!(
                "Unknown sheet/block operation '{}'; expected add_sheet, edit_sheet, rename_sheet, delete_sheet, add_block, edit_block, rename_block, delete_block, or move_block.",
                other
            ));
        }
    }

    let pretty = format!("{}\n", serde_json::to_string_pretty(&doc).map_err(|e| e.to_string())?);
    registry.record_hash(&json_path, sha256_hex(pretty.as_bytes()));
    fs::write(&json_path, pretty).map_err(|e| e.to_string())?;

    let result = lint_and_compile_kicad_json(&json_path, symbols_dir, footprints_dir, true, registry)?;
    if result.status == "COMPILED" {
        for old_fname in &files_to_cleanup {
            safe_remove_child_sch(&project_dir, &root_sch_name, old_fname);
        }
    }
    Ok(result)
}

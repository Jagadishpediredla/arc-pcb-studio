//! Standalone `git2` (vendored libgit2) Version Control & Infinite Undo/Redo Engine
//! for ECAD Schematic (`.kicad_sch` + `kicad.json`) and PCB 3D (`.kicad_pcb` + `pcb.json`).
//!
//! Features:
//! - Maintains a lightweight, self-contained relative bare Git repository per domain:
//!   - Schematic: `<project_root>/.arc-ecad/git/schematic.git`
//!   - PCB 3D:    `<project_root>/.arc-ecad/git/pcb.git`
//! - Auto-cleanup: when a domain's source files (`.kicad_pcb` + `pcb.json` or `.kicad_sch` + `kicad.json`)
//!   are deleted from `<project_root>`, its `.git` history folder is automatically deleted so nothing lingers.
//! - Content-addressed deduplication: compares the new `git2::Tree` OID against the active cursor and tip
//!   commit trees so saving unchanged files never creates duplicate commits.
//! - Formatted version labels (`YYYY MMM DD.<N> · v<N>`, e.g. `2026 Nov 28.1 · v1`, `2026 Nov 28.2 · v2`)
//!   with infinite Undo (`Ctrl+Z`), Redo (`Ctrl+Y`), random-access version checkout, and export-copy to any folder.

use chrono::{Local, TimeZone};
use git2::{ObjectType, Oid, Repository, Signature};
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};

const MAIN_REF: &str = "refs/heads/main";
const CURSOR_REF: &str = "refs/arc/cursor";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum EcadVcsDomain {
    Schematic,
    Pcb,
}

impl EcadVcsDomain {
    pub fn parse(raw: &str) -> Result<Self, String> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "schematic" | "sch" => Ok(Self::Schematic),
            "pcb" | "pcb_3d" | "pcb3d" | "pcb_2d" => Ok(Self::Pcb),
            other => Err(format!("Unknown ECAD VCS domain '{}'. Expected 'schematic' or 'pcb'.", other)),
        }
    }

    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Schematic => "schematic",
            Self::Pcb => "pcb",
        }
    }

    fn repo_folder_name(&self) -> &'static str {
        match self {
            Self::Schematic => "schematic.git",
            Self::Pcb => "pcb.git",
        }
    }

    fn default_initial_summary(&self) -> &'static str {
        match self {
            Self::Schematic => "Initial schematic created",
            Self::Pcb => "Initial PCB created",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EcadGitTrackedFileInfo {
    pub name: String,
    pub size_bytes: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EcadGitVersionEntry {
    pub version_number: usize,
    pub short_tag: String,
    /// e.g. `"2026 Nov 28.1 · v1"`
    pub date_version_label: String,
    pub commit_hash: String,
    pub short_hash: String,
    pub summary: String,
    pub timestamp_ms: i64,
    /// Exact local date and time down to seconds, e.g. `"2026-11-28 18:42:09"`
    pub exact_time_label: String,
    pub files: Vec<EcadGitTrackedFileInfo>,
    pub is_current: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EcadGitHistoryState {
    pub domain: String,
    pub project_root: String,
    pub git_dir: String,
    pub total_versions: usize,
    pub current_version: usize,
    pub current_tag: String,
    pub current_date_label: String,
    pub current_commit_hash: Option<String>,
    pub can_undo: bool,
    pub can_redo: bool,
    pub undo_target_tag: Option<String>,
    pub redo_target_tag: Option<String>,
    /// Chronological versions listed newest-first (`vN` down to `v1`) for the side panel
    pub versions: Vec<EcadGitVersionEntry>,
    /// Optional content of the primary `.kicad_sch` or `.kicad_pcb` after an Undo/Redo/Checkout
    pub restored_primary_file: Option<String>,
    pub restored_primary_text: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EcadGitExportResult {
    pub version_number: usize,
    pub date_version_label: String,
    pub target_dir: String,
    pub exported_files: Vec<String>,
}

fn resolve_domain_git_dir(project_root: &Path, domain: EcadVcsDomain) -> PathBuf {
    project_root
        .join(".arc-ecad")
        .join("git")
        .join(domain.repo_folder_name())
}

/// Discovers the existing tracked files in `project_root` for `domain`.
/// - `Schematic`: all `*.kicad_sch` files in `project_root` + `kicad.json`
/// - `Pcb`:       all `*.kicad_pcb` files in `project_root` + `pcb.json`
pub fn collect_domain_tracked_files(project_root: &Path, domain: EcadVcsDomain) -> Vec<PathBuf> {
    let mut files: Vec<PathBuf> = Vec::new();
    let Ok(entries) = fs::read_dir(project_root) else {
        return files;
    };
    for entry in entries.flatten() {
        let p = entry.path();
        if !p.is_file() {
            continue;
        }
        let Some(fname) = p.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        let lower = fname.to_ascii_lowercase();
        if lower.starts_with('.') || lower.starts_with("_autosave") || lower.ends_with(".bak") {
            continue;
        }
        match domain {
            EcadVcsDomain::Schematic => {
                if lower.ends_with(".kicad_sch") || lower == "kicad.json" {
                    files.push(p);
                }
            }
            EcadVcsDomain::Pcb => {
                if (lower.ends_with(".kicad_pcb")
                    && !lower.ends_with(".input.kicad_pcb")
                    && !lower.ends_with(".routed.kicad_pcb"))
                    || lower == "pcb.json"
                    || lower.ends_with(".pcb.json")
                {
                    files.push(p);
                }
            }
        }
    }
    files.sort_by(|a, b| a.file_name().cmp(&b.file_name()));
    files
}

fn empty_state(project_root: &Path, domain: EcadVcsDomain, git_dir: &Path) -> EcadGitHistoryState {
    EcadGitHistoryState {
        domain: domain.as_str().to_string(),
        project_root: super::project::clean_path_str(project_root),
        git_dir: super::project::clean_path_str(git_dir),
        total_versions: 0,
        current_version: 0,
        current_tag: String::new(),
        current_date_label: String::new(),
        current_commit_hash: None,
        can_undo: false,
        can_redo: false,
        undo_target_tag: None,
        redo_target_tag: None,
        versions: Vec::new(),
        restored_primary_file: None,
        restored_primary_text: None,
    }
}

/// Deletes the bare Git history folder for a single domain (e.g. `pcb.git`) without touching
/// the other domain (`schematic.git`), so recreated files start fresh from `v1`.
pub fn reset_domain_history(project_root: &Path, domain: EcadVcsDomain) {
    let git_dir = resolve_domain_git_dir(project_root, domain);
    if git_dir.exists() {
        let _ = fs::remove_dir_all(&git_dir);
    }
}

/// Automatically cleans up `.git` folders if their tracked files were deleted,
/// or ensures initial `v1` exists if the tracked files are present.
pub fn auto_sync_project_vcs(project_root: &Path) {
    for domain in [EcadVcsDomain::Schematic, EcadVcsDomain::Pcb] {
        let tracked = collect_domain_tracked_files(project_root, domain);
        let git_dir = resolve_domain_git_dir(project_root, domain);
        if tracked.is_empty() {
            if git_dir.exists() {
                let _ = fs::remove_dir_all(&git_dir);
            }
        } else if !git_dir.exists() {
            let _ = record_domain_snapshot(project_root, domain, domain.default_initial_summary());
        }
    }
}

fn open_or_init_bare_repo(git_dir: &Path) -> Result<Repository, String> {
    if git_dir.exists() {
        if let Ok(repo) = Repository::open_bare(git_dir) {
            return Ok(repo);
        }
    }
    if let Some(parent) = git_dir.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("Failed creating git parent dir: {e}"))?;
    }
    Repository::init_bare(git_dir).map_err(|e| format!("Failed initializing git2 bare repo: {e}"))
}

fn read_ref_oid(repo: &Repository, ref_name: &str) -> Option<Oid> {
    repo.find_reference(ref_name)
        .ok()
        .and_then(|r| r.peel_to_commit().ok())
        .map(|c| c.id())
}

fn set_ref_oid(repo: &Repository, ref_name: &str, oid: Oid, log_msg: &str) -> Result<(), String> {
    repo.reference(ref_name, oid, true, log_msg)
        .map(|_| ())
        .map_err(|e| format!("Failed updating ref {ref_name}: {e}"))
}

/// Walks the first-parent commit chain from `MAIN_REF` and returns commits ordered oldest-first (`v1 .. vN`).
fn load_chronological_commits(repo: &Repository) -> Vec<Oid> {
    let Some(tip_oid) = read_ref_oid(repo, MAIN_REF) else {
        return Vec::new();
    };
    let mut chain = Vec::new();
    let mut cur = Some(tip_oid);
    let mut guard = 0usize;
    while let Some(oid) = cur {
        chain.push(oid);
        guard += 1;
        if guard > 50_000 {
            break;
        }
        cur = repo
            .find_commit(oid)
            .ok()
            .and_then(|c| if c.parent_count() > 0 { c.parent_id(0).ok() } else { None });
    }
    chain.reverse();
    chain
}

fn format_commit_timestamps(epoch_secs: i64, version_number: usize) -> (String, String) {
    let dt = Local
        .timestamp_opt(epoch_secs, 0)
        .single()
        .unwrap_or_else(Local::now);
    let date_prefix = dt.format("%Y %b %d").to_string();
    let date_version_label = format!("{}.{} · v{}", date_prefix, version_number, version_number);
    let exact_time_label = dt.format("%Y-%m-%d %H:%M:%S").to_string();
    (date_version_label, exact_time_label)
}

fn build_history_state(
    repo: &Repository,
    project_root: &Path,
    domain: EcadVcsDomain,
    git_dir: &Path,
    restored_primary: Option<(String, String)>,
) -> Result<EcadGitHistoryState, String> {
    let chain = load_chronological_commits(repo);
    if chain.is_empty() {
        return Ok(empty_state(project_root, domain, git_dir));
    }
    let tip_oid = *chain.last().unwrap();
    let cursor_oid = read_ref_oid(repo, CURSOR_REF)
        .filter(|oid| chain.contains(oid))
        .unwrap_or(tip_oid);

    let total = chain.len();
    let mut current_idx = total.saturating_sub(1);
    let mut entries = Vec::with_capacity(total);

    for (idx, oid) in chain.iter().copied().enumerate() {
        let ver_num = idx + 1;
        if oid == cursor_oid {
            current_idx = idx;
        }
        let commit = repo
            .find_commit(oid)
            .map_err(|e| format!("Failed reading commit {oid}: {e}"))?;
        let epoch_secs = commit.time().seconds();
        let (date_version_label, exact_time_label) = format_commit_timestamps(epoch_secs, ver_num);
        let hash_str = oid.to_string();
        let short_hash = hash_str.chars().take(7).collect::<String>();
        let summary = commit.summary().unwrap_or("Saved version").trim().to_string();

        let mut files = Vec::new();
        if let Ok(tree) = commit.tree() {
            for te in tree.iter() {
                if let Some(name) = te.name() {
                    let size_bytes = te
                        .to_object(repo)
                        .ok()
                        .and_then(|o| o.into_blob().ok())
                        .map(|b| b.content().len())
                        .unwrap_or(0);
                    files.push(EcadGitTrackedFileInfo {
                        name: name.to_string(),
                        size_bytes,
                    });
                }
            }
        }

        entries.push(EcadGitVersionEntry {
            version_number: ver_num,
            short_tag: format!("v{}", ver_num),
            date_version_label,
            commit_hash: hash_str,
            short_hash,
            summary,
            timestamp_ms: epoch_secs * 1000,
            exact_time_label,
            files,
            is_current: oid == cursor_oid,
        });
    }

    let current_entry = &entries[current_idx];
    let current_version = current_entry.version_number;
    let current_tag = current_entry.short_tag.clone();
    let current_date_label = current_entry.date_version_label.clone();
    let current_commit_hash = Some(current_entry.commit_hash.clone());
    let can_undo = current_idx > 0;
    let can_redo = current_idx + 1 < total;
    let undo_target_tag = if can_undo {
        Some(format!("v{}", current_idx))
    } else {
        None
    };
    let redo_target_tag = if can_redo {
        Some(format!("v{}", current_idx + 2))
    } else {
        None
    };

    // Reverse so newest version (vN) is at the top of the Git side panel list
    entries.reverse();

    let (restored_primary_file, restored_primary_text) = match restored_primary {
        Some((f, t)) => (Some(f), Some(t)),
        None => (None, None),
    };

    Ok(EcadGitHistoryState {
        domain: domain.as_str().to_string(),
        project_root: super::project::clean_path_str(project_root),
        git_dir: super::project::clean_path_str(git_dir),
        total_versions: total,
        current_version,
        current_tag,
        current_date_label,
        current_commit_hash,
        can_undo,
        can_redo,
        undo_target_tag,
        redo_target_tag,
        versions: entries,
        restored_primary_file,
        restored_primary_text,
    })
}

/// Records a new deduplicated Git commit for `domain` if the tracked files on disk differ
/// from the current cursor/tip tree. If all tracked files for `domain` were deleted, removes the `.git` folder.
pub fn record_domain_snapshot(
    project_root: &Path,
    domain: EcadVcsDomain,
    summary: &str,
) -> Result<EcadGitHistoryState, String> {
    let git_dir = resolve_domain_git_dir(project_root, domain);
    let tracked = collect_domain_tracked_files(project_root, domain);
    if tracked.is_empty() {
        if git_dir.exists() {
            let _ = fs::remove_dir_all(&git_dir);
        }
        return Ok(empty_state(project_root, domain, &git_dir));
    }

    let repo = open_or_init_bare_repo(&git_dir)?;
    let mut tb = repo
        .treebuilder(None)
        .map_err(|e| format!("Failed creating git2 treebuilder: {e}"))?;

    for file_path in &tracked {
        let Some(fname) = file_path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        let bytes = fs::read(file_path)
            .map_err(|e| format!("Failed reading {} for VCS commit: {e}", file_path.display()))?;
        let blob_oid = repo
            .blob(&bytes)
            .map_err(|e| format!("Failed writing git blob for {fname}: {e}"))?;
        tb.insert(fname, blob_oid, 0o100644)
            .map_err(|e| format!("Failed inserting {fname} into git tree: {e}"))?;
    }

    let tree_oid = tb
        .write()
        .map_err(|e| format!("Failed writing git tree: {e}"))?;
    let tree = repo
        .find_tree(tree_oid)
        .map_err(|e| format!("Failed looking up written tree: {e}"))?;

    let tip_oid = read_ref_oid(&repo, MAIN_REF);
    let cursor_oid = read_ref_oid(&repo, CURSOR_REF).or(tip_oid);

    // Deduplication check: if current cursor commit OR tip commit already has identical tree OID, skip commit!
    if let Some(c_oid) = cursor_oid {
        if let Ok(c_commit) = repo.find_commit(c_oid) {
            if c_commit.tree_id() == tree_oid {
                return build_history_state(&repo, project_root, domain, &git_dir, None);
            }
        }
    }
    if let Some(t_oid) = tip_oid {
        if let Ok(t_commit) = repo.find_commit(t_oid) {
            if t_commit.tree_id() == tree_oid {
                let _ = set_ref_oid(&repo, CURSOR_REF, t_oid, "sync cursor to matching tip");
                return build_history_state(&repo, project_root, domain, &git_dir, None);
            }
        }
    }

    let sig = Signature::now("ARC ECAD VCS", "ecad-vcs@arc.local")
        .map_err(|e| format!("Failed creating git signature: {e}"))?;
    let clean_msg = if summary.trim().is_empty() {
        domain.default_initial_summary()
    } else {
        summary.trim()
    };

    let new_commit_oid = if let Some(parent_oid) = tip_oid {
        let parent_commit = repo
            .find_commit(parent_oid)
            .map_err(|e| format!("Failed reading parent commit: {e}"))?;
        repo.commit(Some(MAIN_REF), &sig, &sig, clean_msg, &tree, &[&parent_commit])
            .map_err(|e| format!("Failed creating git commit: {e}"))?
    } else {
        repo.commit(Some(MAIN_REF), &sig, &sig, clean_msg, &tree, &[])
            .map_err(|e| format!("Failed creating initial git commit: {e}"))?
    };

    set_ref_oid(&repo, CURSOR_REF, new_commit_oid, "advance cursor to new commit")?;
    build_history_state(&repo, project_root, domain, &git_dir, None)
}

/// Queries the current Git history for `domain`.
/// If `record_if_dirty` is true, automatically commits any unsaved disk changes (or creates `v1` if new).
pub fn get_domain_history(
    project_root: &Path,
    domain: EcadVcsDomain,
    record_if_dirty: bool,
    summary_hint: Option<&str>,
) -> Result<EcadGitHistoryState, String> {
    let git_dir = resolve_domain_git_dir(project_root, domain);
    let tracked = collect_domain_tracked_files(project_root, domain);
    if tracked.is_empty() {
        if git_dir.exists() {
            let _ = fs::remove_dir_all(&git_dir);
        }
        return Ok(empty_state(project_root, domain, &git_dir));
    }
    if record_if_dirty || !git_dir.exists() {
        let msg = summary_hint.unwrap_or_else(|| domain.default_initial_summary());
        return record_domain_snapshot(project_root, domain, msg);
    }
    let repo = open_or_init_bare_repo(&git_dir)?;
    if read_ref_oid(&repo, MAIN_REF).is_none() {
        let msg = summary_hint.unwrap_or_else(|| domain.default_initial_summary());
        return record_domain_snapshot(project_root, domain, msg);
    }
    build_history_state(&repo, project_root, domain, &git_dir, None)
}

fn restore_commit_tree_to_disk(
    repo: &Repository,
    project_root: &Path,
    domain: EcadVcsDomain,
    target_oid: Oid,
) -> Result<Option<(String, String)>, String> {
    let commit = repo
        .find_commit(target_oid)
        .map_err(|e| format!("Commit {target_oid} not found: {e}"))?;
    let tree = commit
        .tree()
        .map_err(|e| format!("Tree for commit {target_oid} not found: {e}"))?;

    let primary_ext = match domain {
        EcadVcsDomain::Schematic => "kicad_sch",
        EcadVcsDomain::Pcb => "kicad_pcb",
    };
    let mut primary_restored: Option<(String, String)> = None;

    for entry in tree.iter() {
        if entry.kind() != Some(ObjectType::Blob) {
            continue;
        }
        let Some(fname) = entry.name() else {
            continue;
        };
        let obj = entry
            .to_object(repo)
            .map_err(|e| format!("Failed reading blob object {fname}: {e}"))?;
        let blob = obj
            .into_blob()
            .map_err(|_| format!("Entry {fname} is not a blob"))?;
        let dst = project_root.join(fname);
        fs::write(&dst, blob.content())
            .map_err(|e| format!("Failed restoring {} to disk: {e}", dst.display()))?;

        if dst.extension().and_then(|s| s.to_str()) == Some(primary_ext) {
            if let Ok(text) = std::str::from_utf8(blob.content()) {
                primary_restored = Some((
                    super::project::clean_path_str(&dst),
                    text.to_string(),
                ));
            }
        }
    }

    set_ref_oid(repo, CURSOR_REF, target_oid, "checkout version")?;
    Ok(primary_restored)
}

/// Steps one version backward (`vN -> v(N-1)`) in the domain's Git history and restores its files to disk.
pub fn undo_domain(project_root: &Path, domain: EcadVcsDomain) -> Result<EcadGitHistoryState, String> {
    let git_dir = resolve_domain_git_dir(project_root, domain);
    // Ensure any unrecorded disk state is captured before stepping back so current work is never lost
    let _ = record_domain_snapshot(project_root, domain, "Auto-saved before Undo");
    let repo = open_or_init_bare_repo(&git_dir)?;
    let chain = load_chronological_commits(&repo);
    if chain.len() <= 1 {
        return build_history_state(&repo, project_root, domain, &git_dir, None);
    }
    let tip_oid = *chain.last().unwrap();
    let cursor_oid = read_ref_oid(&repo, CURSOR_REF)
        .filter(|oid| chain.contains(oid))
        .unwrap_or(tip_oid);
    let cur_idx = chain.iter().position(|&o| o == cursor_oid).unwrap_or(chain.len() - 1);
    if cur_idx == 0 {
        return build_history_state(&repo, project_root, domain, &git_dir, None);
    }
    let prev_oid = chain[cur_idx - 1];
    let restored = restore_commit_tree_to_disk(&repo, project_root, domain, prev_oid)?;
    build_history_state(&repo, project_root, domain, &git_dir, restored)
}

/// Steps one version forward (`vK -> v(K+1)`) in the domain's Git history and restores its files to disk.
pub fn redo_domain(project_root: &Path, domain: EcadVcsDomain) -> Result<EcadGitHistoryState, String> {
    let git_dir = resolve_domain_git_dir(project_root, domain);
    let repo = open_or_init_bare_repo(&git_dir)?;
    let chain = load_chronological_commits(&repo);
    if chain.is_empty() {
        return Ok(empty_state(project_root, domain, &git_dir));
    }
    let tip_oid = *chain.last().unwrap();
    let cursor_oid = read_ref_oid(&repo, CURSOR_REF)
        .filter(|oid| chain.contains(oid))
        .unwrap_or(tip_oid);
    let cur_idx = chain.iter().position(|&o| o == cursor_oid).unwrap_or(chain.len() - 1);
    if cur_idx + 1 >= chain.len() {
        return build_history_state(&repo, project_root, domain, &git_dir, None);
    }
    let next_oid = chain[cur_idx + 1];
    let restored = restore_commit_tree_to_disk(&repo, project_root, domain, next_oid)?;
    build_history_state(&repo, project_root, domain, &git_dir, restored)
}

/// Jumps directly to any specific saved version (by full/short commit hash or `"v<N>"`) and restores its files.
pub fn checkout_domain_version(
    project_root: &Path,
    domain: EcadVcsDomain,
    target_hash_or_tag: &str,
) -> Result<EcadGitHistoryState, String> {
    let git_dir = resolve_domain_git_dir(project_root, domain);
    let _ = record_domain_snapshot(project_root, domain, "Auto-saved before version switch");
    let repo = open_or_init_bare_repo(&git_dir)?;
    let chain = load_chronological_commits(&repo);
    if chain.is_empty() {
        return Err("No versions recorded yet".to_string());
    }
    let key = target_hash_or_tag.trim();
    let target_oid = if let Some(num_str) = key.strip_prefix('v').or_else(|| key.strip_prefix('V')) {
        if let Ok(ver_num) = num_str.parse::<usize>() {
            chain.get(ver_num.saturating_sub(1)).copied()
        } else {
            None
        }
    } else {
        None
    }
    .or_else(|| {
        chain
            .iter()
            .copied()
            .find(|oid| oid.to_string().starts_with(key))
    })
    .ok_or_else(|| format!("Version '{}' not found in {} history", key, domain.as_str()))?;

    let restored = restore_commit_tree_to_disk(&repo, project_root, domain, target_oid)?;
    build_history_state(&repo, project_root, domain, &git_dir, restored)
}

/// Exports a clean standalone copy of a specific version's tracked files into `target_dir`.
pub fn export_domain_version_copy(
    project_root: &Path,
    domain: EcadVcsDomain,
    target_hash_or_tag: &str,
    target_dir: &Path,
) -> Result<EcadGitExportResult, String> {
    let git_dir = resolve_domain_git_dir(project_root, domain);
    let repo = open_or_init_bare_repo(&git_dir)?;
    let chain = load_chronological_commits(&repo);
    if chain.is_empty() {
        return Err("No versions available to export".to_string());
    }
    let key = target_hash_or_tag.trim();
    let (idx, target_oid) = chain
        .iter()
        .copied()
        .enumerate()
        .find(|(i, oid)| {
            let vtag = format!("v{}", i + 1);
            vtag.eq_ignore_ascii_case(key) || oid.to_string().starts_with(key)
        })
        .ok_or_else(|| format!("Version '{}' not found", key))?;

    let ver_num = idx + 1;
    let commit = repo
        .find_commit(target_oid)
        .map_err(|e| format!("Failed reading commit: {e}"))?;
    let (date_version_label, _) = format_commit_timestamps(commit.time().seconds(), ver_num);
    let tree = commit
        .tree()
        .map_err(|e| format!("Failed reading commit tree: {e}"))?;

    let proj_name = project_root
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("circuit");
    let subfolder = target_dir.join(format!("{}_{}_v{}", proj_name, domain.as_str(), ver_num));
    fs::create_dir_all(&subfolder)
        .map_err(|e| format!("Failed creating export directory {}: {e}", subfolder.display()))?;

    let mut exported_files = Vec::new();
    for entry in tree.iter() {
        if entry.kind() != Some(ObjectType::Blob) {
            continue;
        }
        let Some(fname) = entry.name() else {
            continue;
        };
        let obj = entry
            .to_object(&repo)
            .map_err(|e| format!("Failed reading blob {fname}: {e}"))?;
        let blob = obj
            .into_blob()
            .map_err(|_| format!("Entry {fname} is not a blob"))?;
        let dst = subfolder.join(fname);
        fs::write(&dst, blob.content())
            .map_err(|e| format!("Failed writing {}: {e}", dst.display()))?;
        exported_files.push(super::project::clean_path_str(&dst));
    }

    Ok(EcadGitExportResult {
        version_number: ver_num,
        date_version_label,
        target_dir: super::project::clean_path_str(&subfolder),
        exported_files,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn git2_vcs_deduplicates_commits_supports_infinite_undo_redo_and_auto_cleans_on_delete() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        let pcb_path = root.join("demo.kicad_pcb");
        let json_path = root.join("pcb.json");

        // 1. Create initial PCB + pcb.json -> v1
        fs::write(&pcb_path, "(kicad_pcb (version 20240108) (at 10 10))").unwrap();
        fs::write(&json_path, r#"{"version":1,"x":10}"#).unwrap();

        let s1 = record_domain_snapshot(root, EcadVcsDomain::Pcb, "Initial PCB created").unwrap();
        assert_eq!(s1.total_versions, 1);
        assert_eq!(s1.current_version, 1);
        assert_eq!(s1.current_tag, "v1");
        assert!(s1.current_date_label.ends_with(".1 · v1"));
        assert!(!s1.can_undo);
        assert!(!s1.can_redo);

        // 2. Saving identical content must NOT create a duplicate version
        let s1_dup = record_domain_snapshot(root, EcadVcsDomain::Pcb, "Duplicate save").unwrap();
        assert_eq!(s1_dup.total_versions, 1);
        assert_eq!(s1_dup.current_version, 1);

        // 3. Edit PCB -> v2
        fs::write(&pcb_path, "(kicad_pcb (version 20240108) (at 25 30))").unwrap();
        fs::write(&json_path, r#"{"version":1,"x":25}"#).unwrap();
        let s2 = record_domain_snapshot(root, EcadVcsDomain::Pcb, "Moved U3 to (25, 30)").unwrap();
        assert_eq!(s2.total_versions, 2);
        assert_eq!(s2.current_version, 2);
        assert_eq!(s2.current_tag, "v2");
        assert!(s2.current_date_label.ends_with(".2 · v2"));
        assert!(s2.can_undo);
        assert!(!s2.can_redo);

        // 4. Undo -> restores v1 on disk
        let u1 = undo_domain(root, EcadVcsDomain::Pcb).unwrap();
        assert_eq!(u1.current_version, 1);
        assert_eq!(u1.current_tag, "v1");
        assert!(!u1.can_undo);
        assert!(u1.can_redo);
        assert!(fs::read_to_string(&pcb_path).unwrap().contains("(at 10 10)"));
        assert!(fs::read_to_string(&json_path).unwrap().contains(r#""x":10"#));

        // 5. Redo -> restores v2 on disk
        let r2 = redo_domain(root, EcadVcsDomain::Pcb).unwrap();
        assert_eq!(r2.current_version, 2);
        assert_eq!(r2.current_tag, "v2");
        assert!(r2.can_undo);
        assert!(!r2.can_redo);
        assert!(fs::read_to_string(&pcb_path).unwrap().contains("(at 25 30)"));

        // 6. Export copy of v1 to an external directory
        let exp_dir = root.join("exports");
        let exp = export_domain_version_copy(root, EcadVcsDomain::Pcb, "v1", &exp_dir).unwrap();
        assert_eq!(exp.version_number, 1);
        assert_eq!(exp.exported_files.len(), 2);

        // 7. Delete demo.kicad_pcb and pcb.json -> pcb.git must be deleted automatically!
        fs::remove_file(&pcb_path).unwrap();
        fs::remove_file(&json_path).unwrap();
        let after_del = get_domain_history(root, EcadVcsDomain::Pcb, false, None).unwrap();
        assert_eq!(after_del.total_versions, 0);
        assert!(!resolve_domain_git_dir(root, EcadVcsDomain::Pcb).exists());
    }
}

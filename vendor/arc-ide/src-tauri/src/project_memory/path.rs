//! Scoped path & directory utilities for `<project_root>/.adk/memory/`.

use std::fs;
use std::path::{Component, Path, PathBuf};

pub fn memory_root(project_root: &str, create: bool) -> Result<PathBuf, String> {
    let trimmed = project_root.trim();
    if trimmed.is_empty() {
        return Err("project_root is required".to_string());
    }
    let root = PathBuf::from(trimmed).join(".adk").join("memory");
    if create && !root.exists() {
        fs::create_dir_all(&root)
            .map_err(|e| format!("Failed to create project memory root: {}", e))?;
    }
    Ok(root)
}

pub fn normalize_rel_path(raw: &str) -> Result<PathBuf, String> {
    let trimmed = raw.trim().replace('\\', "/");
    if trimmed.is_empty() || trimmed == "." {
        return Ok(PathBuf::new());
    }
    let candidate = Path::new(&trimmed);
    if candidate.is_absolute() {
        return Err(format!("path '{}' must be relative to memory root", raw));
    }
    let mut normalized = PathBuf::new();
    for comp in candidate.components() {
        match comp {
            Component::CurDir => {}
            Component::Normal(seg) => {
                let s = seg.to_string_lossy();
                if s.starts_with('.') {
                    return Err(format!("path '{}' cannot access hidden segments", raw));
                }
                normalized.push(seg);
            }
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => {
                return Err(format!("path '{}' escapes project memory root", raw));
            }
        }
    }
    Ok(normalized)
}

pub fn resolve_scoped_path(root: &Path, rel: Option<&str>) -> Result<PathBuf, String> {
    let rel_buf = match rel {
        Some(r) if !r.trim().is_empty() => normalize_rel_path(r)?,
        _ => PathBuf::new(),
    };
    let mut cur = root.to_path_buf();
    for comp in rel_buf.components() {
        cur.push(comp);
        if let Ok(meta) = fs::symlink_metadata(&cur) {
            if meta.file_type().is_symlink() {
                return Err(format!(
                    "path '{}' cannot traverse symlinks",
                    display_relative_path(root, &cur)
                ));
            }
        }
    }
    Ok(cur)
}

pub fn display_relative_path(root: &Path, path: &Path) -> String {
    let rel = path.strip_prefix(root).unwrap_or(path);
    rel.components()
        .filter_map(|c| match c {
            Component::Normal(seg) => Some(seg.to_string_lossy().into_owned()),
            _ => None,
        })
        .collect::<Vec<_>>()
        .join("/")
}

pub fn is_hidden_name(path: &Path) -> bool {
    path.file_name()
        .and_then(|n| n.to_str())
        .map(|s| s.starts_with('.'))
        .unwrap_or(false)
}

pub fn modified_ms(meta: &fs::Metadata) -> u64 {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

pub fn read_sorted_dir_entries(dir: &Path) -> Result<Vec<(PathBuf, fs::Metadata)>, String> {
    let mut out = Vec::new();
    let rd = fs::read_dir(dir).map_err(|e| format!("Failed to read dir: {}", e))?;
    for entry in rd {
        let Ok(entry) = entry else { continue };
        let path = entry.path();
        if is_hidden_name(&path) {
            continue;
        }
        let Ok(meta) = fs::symlink_metadata(&path) else {
            continue;
        };
        if meta.file_type().is_symlink() {
            continue;
        }
        out.push((path, meta));
    }
    out.sort_by(|a, b| a.0.file_name().cmp(&b.0.file_name()));
    Ok(out)
}

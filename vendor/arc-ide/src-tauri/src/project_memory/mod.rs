//! Native Rust Project Memory Store (Codex ext/memories local backend parity)
//!
//! Scoped strictly to `<project_root>/.adk/memory/` (hidden from IDE file tree & git
//! via `filtering.rs` dot-directory rules).

pub mod path;
pub mod search;

use serde::{Deserialize, Serialize};
use std::fs::{self, OpenOptions};
use std::io::Write;
use tauri::command;

use path::{display_relative_path, memory_root, modified_ms, read_sorted_dir_entries, resolve_scoped_path};
pub use search::{MemorySearchMatch, SearchMatchMode, SearchMemoriesResponse};

const DEFAULT_LIST_MAX_RESULTS: usize = 50;
const MAX_LIST_RESULTS: usize = 200;
const DEFAULT_READ_MAX_CHARS: usize = 32_000;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MemoryEntryType {
    File,
    Directory,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MemoryEntry {
    pub path: String,
    pub entry_type: MemoryEntryType,
    pub size_bytes: u64,
    pub modified_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ListMemoriesResponse {
    pub path: Option<String>,
    pub entries: Vec<MemoryEntry>,
    pub next_cursor: Option<String>,
    pub truncated: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ReadMemoryResponse {
    pub path: String,
    pub start_line_number: usize,
    pub total_lines: usize,
    pub content: String,
    pub truncated: bool,
}

fn truncate_utf8_chars(input: &str, max_chars: usize) -> (String, bool) {
    if input.chars().count() <= max_chars {
        return (input.to_string(), false);
    }
    let truncated: String = input.chars().take(max_chars).collect();
    (truncated, true)
}

#[command]
pub async fn project_memory_list(
    project_root: String,
    path: Option<String>,
    cursor: Option<String>,
    max_results: Option<usize>,
) -> Result<ListMemoriesResponse, String> {
    let root = memory_root(&project_root, false)?;
    if !root.exists() {
        return Ok(ListMemoriesResponse {
            path, entries: Vec::new(), next_cursor: None, truncated: false,
        });
    }

    let limit = max_results.unwrap_or(DEFAULT_LIST_MAX_RESULTS).clamp(1, MAX_LIST_RESULTS);
    let start_index = match cursor.as_deref() {
        Some(c) if !c.trim().is_empty() => c.trim().parse::<usize>().map_err(|_| format!("Invalid cursor '{}'", c))?,
        _ => 0,
    };

    let target = resolve_scoped_path(&root, path.as_deref())?;
    let Ok(meta) = fs::symlink_metadata(&target) else {
        return Ok(ListMemoriesResponse {
            path, entries: Vec::new(), next_cursor: None, truncated: false,
        });
    };
    if meta.file_type().is_symlink() {
        return Err("Symlink access is not permitted".to_string());
    }

    let mut entries = if meta.is_file() {
        vec![MemoryEntry {
            path: display_relative_path(&root, &target),
            entry_type: MemoryEntryType::File,
            size_bytes: meta.len(),
            modified_ms: modified_ms(&meta),
        }]
    } else if meta.is_dir() {
        let mut list = Vec::new();
        for (p, m) in read_sorted_dir_entries(&target)? {
            let entry_type = if m.is_dir() {
                MemoryEntryType::Directory
            } else if m.is_file() {
                MemoryEntryType::File
            } else {
                continue;
            };
            list.push(MemoryEntry {
                path: display_relative_path(&root, &p),
                entry_type,
                size_bytes: m.len(),
                modified_ms: modified_ms(&m),
            });
        }
        list
    } else {
        Vec::new()
    };

    if start_index > entries.len() {
        return Ok(ListMemoriesResponse {
            path, entries: Vec::new(), next_cursor: None, truncated: false,
        });
    }

    let end_index = start_index.saturating_add(limit).min(entries.len());
    let next_cursor = (end_index < entries.len()).then(|| end_index.to_string());
    let truncated = next_cursor.is_some();

    Ok(ListMemoriesResponse {
        path,
        entries: entries.drain(start_index..end_index).collect(),
        next_cursor,
        truncated,
    })
}

#[command]
pub async fn project_memory_read(
    project_root: String,
    path: String,
    line_offset: Option<usize>,
    max_lines: Option<usize>,
    max_chars: Option<usize>,
) -> Result<ReadMemoryResponse, String> {
    let offset = line_offset.unwrap_or(1);
    if offset == 0 {
        return Err("line_offset must be >= 1".to_string());
    }
    if max_lines == Some(0) {
        return Err("max_lines must be >= 1".to_string());
    }

    let root = memory_root(&project_root, false)?;
    let target = resolve_scoped_path(&root, Some(path.as_str()))?;
    let meta = fs::symlink_metadata(&target)
        .map_err(|_| format!("Memory file '{}' was not found", path))?;
    if meta.file_type().is_symlink() || !meta.is_file() {
        return Err(format!("Path '{}' is not a regular file", path));
    }

    let raw = fs::read_to_string(&target)
        .map_err(|e| format!("Failed to read '{}': {}", path, e))?;
    let all_lines: Vec<&str> = raw.lines().collect();
    let total_lines = all_lines.len();
    if total_lines == 0 {
        return Ok(ReadMemoryResponse {
            path: display_relative_path(&root, &target),
            start_line_number: offset,
            total_lines: 0,
            content: String::new(),
            truncated: false,
        });
    }
    if offset > total_lines {
        return Err(format!("line_offset {} exceeds file length ({} lines)", offset, total_lines));
    }

    let start_idx = offset - 1;
    let end_idx = match max_lines {
        Some(n) => start_idx.saturating_add(n).min(total_lines),
        None => total_lines,
    };
    let slice_text = all_lines[start_idx..end_idx].join("\n");
    let char_cap = max_chars.unwrap_or(DEFAULT_READ_MAX_CHARS).clamp(256, 120_000);
    let (content, char_truncated) = truncate_utf8_chars(&slice_text, char_cap);
    let truncated = end_idx < total_lines || char_truncated;

    Ok(ReadMemoryResponse {
        path: display_relative_path(&root, &target),
        start_line_number: offset,
        total_lines,
        content,
        truncated,
    })
}

#[command]
pub async fn project_memory_search(
    project_root: String,
    queries: Vec<String>,
    match_mode: Option<SearchMatchMode>,
    path: Option<String>,
    cursor: Option<String>,
    context_lines: Option<usize>,
    case_sensitive: Option<bool>,
    normalized: Option<bool>,
    max_results: Option<usize>,
) -> Result<SearchMemoriesResponse, String> {
    search::execute_search(
        &project_root,
        queries,
        match_mode,
        path,
        cursor,
        context_lines,
        case_sensitive,
        normalized,
        max_results,
    )
}

#[command]
pub async fn project_memory_write_file(
    project_root: String,
    rel_path: String,
    content: String,
    create_only: Option<bool>,
) -> Result<String, String> {
    let root = memory_root(&project_root, true)?;
    let target = resolve_scoped_path(&root, Some(rel_path.as_str()))?;
    if target == root {
        return Err("rel_path must point to a file".to_string());
    }
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("Failed to create parent dirs: {}", e))?;
    }

    if create_only.unwrap_or(false) {
        let mut f = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&target)
            .map_err(|e| format!("Failed to create '{}': {}", rel_path, e))?;
        f.write_all(content.as_bytes())
            .map_err(|e| format!("Failed to write '{}': {}", rel_path, e))?;
        return Ok(display_relative_path(&root, &target));
    }

    let tmp_name = format!(
        ".tmp_{}_{}",
        target.file_name().and_then(|n| n.to_str()).unwrap_or("memory"),
        std::process::id()
    );
    let tmp_path = target.parent().unwrap_or(&root).join(tmp_name);
    fs::write(&tmp_path, content.as_bytes())
        .map_err(|e| format!("Failed to write temp memory file: {}", e))?;
    fs::rename(&tmp_path, &target)
        .or_else(|_| {
            let _ = fs::remove_file(&target);
            fs::rename(&tmp_path, &target)
        })
        .map_err(|e| {
            let _ = fs::remove_file(&tmp_path);
            format!("Failed to finalize '{}': {}", rel_path, e)
        })?;

    Ok(display_relative_path(&root, &target))
}

#[command]
pub async fn project_memory_delete_file(
    project_root: String,
    rel_path: String,
) -> Result<bool, String> {
    let root = memory_root(&project_root, false)?;
    let target = resolve_scoped_path(&root, Some(rel_path.as_str()))?;
    if target == root || !target.exists() {
        return Ok(false);
    }
    let meta = fs::symlink_metadata(&target)
        .map_err(|e| format!("Failed to inspect '{}': {}", rel_path, e))?;
    if meta.file_type().is_symlink() || !meta.is_file() {
        return Err(format!("Path '{}' is not a regular file", rel_path));
    }
    fs::remove_file(&target)
        .map_err(|e| format!("Failed to delete '{}': {}", rel_path, e))?;
    Ok(true)
}

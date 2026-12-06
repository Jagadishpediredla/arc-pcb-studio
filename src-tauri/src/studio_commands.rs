use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::io::Write;
use std::path::{Path, PathBuf};

/// Minimal file_tools shim required by live-linked `arc-ide` `artifact_commands.rs`.
pub mod file_tools {
    use super::*;

    pub fn write_file_sync_atomic_bytes(path: &Path, content: &[u8]) -> Result<(), String> {
        if let Some(parent) = path.parent() {
            if !parent.exists() {
                std::fs::create_dir_all(parent)
                    .map_err(|e| format!("Failed to create parent directories: {}", e))?;
            }
        }
        let parent = path.parent().unwrap_or_else(|| Path::new("."));
        let file_name = path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("tmp");
        let tmp_path = parent.join(format!(".{}.{}.tmp", file_name, uuid::Uuid::new_v4()));
        {
            let mut file = std::fs::File::create(&tmp_path)
                .map_err(|e| format!("Failed creating temp file {}: {}", tmp_path.display(), e))?;
            file.write_all(content)
                .map_err(|e| format!("Failed writing temp file {}: {}", tmp_path.display(), e))?;
            let _ = file.sync_all();
        }
        if let Err(rename_err) = std::fs::rename(&tmp_path, path) {
            let _ = std::fs::remove_file(&tmp_path);
            std::fs::write(path, content)
                .map_err(|e| format!("Atomic rename failed ({}) and fallback write failed: {}", rename_err, e))?;
        }
        Ok(())
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProxyResponse {
    pub content_type: String,
    pub content: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub final_url: Option<String>,
}

fn validate_http_url(raw_url: &str) -> Result<reqwest::Url, String> {
    let parsed = reqwest::Url::parse(raw_url).map_err(|e| format!("Invalid URL: {}", e))?;
    if parsed.scheme() != "http" && parsed.scheme() != "https" {
        return Err("Only HTTP/HTTPS URLs are supported.".to_string());
    }
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err("Embedded URL credentials are not allowed.".to_string());
    }
    let host = parsed
        .host_str()
        .ok_or_else(|| "Missing hostname in URL.".to_string())?
        .trim_end_matches('.')
        .to_lowercase();
    if host == "localhost" || host == "127.0.0.1" || host == "::1" || host.ends_with(".local") {
        return Err("Loopback proxy targets are blocked.".to_string());
    }
    Ok(parsed)
}

#[tauri::command]
pub async fn read_file_legacy(path: String) -> Result<String, String> {
    std::fs::read_to_string(&path).map_err(|e| format!("Failed to read {}: {}", path, e))
}

#[tauri::command]
pub async fn write_file_legacy(path: String, content: String) -> Result<(), String> {
    file_tools::write_file_sync_atomic_bytes(Path::new(&path), content.as_bytes())
}

#[tauri::command]
pub async fn write_file_atomic(path: String, content: String) -> Result<(), String> {
    file_tools::write_file_sync_atomic_bytes(Path::new(&path), content.as_bytes())
}

#[tauri::command]
pub fn create_dir(path: String) -> Result<(), String> {
    std::fs::create_dir_all(&path).map_err(|e| format!("Failed creating dir {}: {}", path, e))
}

#[tauri::command]
pub fn delete_directory(path: String) -> Result<(), String> {
    let p = Path::new(&path);
    if !p.exists() {
        return Ok(());
    }
    std::fs::remove_dir_all(p).map_err(|e| format!("Failed deleting dir {}: {}", path, e))
}

#[tauri::command]
pub fn read_binary_file(path: String) -> Result<Vec<u8>, String> {
    std::fs::read(&path).map_err(|e| format!("Failed to read {}: {}", path, e))
}

#[tauri::command]
pub fn write_binary_file(path: String, data: Option<Vec<u8>>, contents: Option<Vec<u8>>) -> Result<(), String> {
    let bytes = data.or(contents).ok_or_else(|| "Missing binary data payload".to_string())?;
    file_tools::write_file_sync_atomic_bytes(Path::new(&path), &bytes)
}

#[tauri::command]
pub fn read_directory(path: String) -> Result<Vec<serde_json::Value>, String> {
    let entries = std::fs::read_dir(&path)
        .map_err(|e| format!("Failed reading directory {}: {}", path, e))?;
    let mut out = Vec::new();
    for entry in entries.flatten() {
        let p = entry.path();
        let meta = entry.metadata().ok();
        out.push(serde_json::json!({
            "name": entry.file_name().to_string_lossy().to_string(),
            "path": p.to_string_lossy().to_string(),
            "isDir": p.is_dir(),
            "is_dir": p.is_dir(),
            "size": meta.map(|m| m.len()).unwrap_or(0),
        }));
    }
    Ok(out)
}

#[tauri::command]
pub fn list_files(path: String) -> Result<Vec<String>, String> {
    let entries = std::fs::read_dir(&path)
        .map_err(|e| format!("Failed listing files in {}: {}", path, e))?;
    let mut out = Vec::new();
    for entry in entries.flatten() {
        out.push(entry.path().to_string_lossy().to_string());
    }
    Ok(out)
}

#[tauri::command]
pub fn list_files_recursive(path: String) -> Result<Vec<String>, String> {
    let mut out = Vec::new();
    for entry in walkdir::WalkDir::new(&path).max_depth(8).into_iter().flatten() {
        if entry.file_type().is_file() {
            out.push(entry.path().to_string_lossy().to_string());
        }
    }
    Ok(out)
}

#[tauri::command]
pub fn join_paths(parts: Vec<String>) -> String {
    let mut buf = PathBuf::new();
    for part in parts {
        buf.push(part);
    }
    buf.to_string_lossy().to_string()
}

#[tauri::command]
pub fn read_file_smart(
    path: String,
    start_line: Option<usize>,
    end_line: Option<usize>,
    _outline: Option<bool>,
) -> Result<serde_json::Value, String> {
    let raw = std::fs::read_to_string(&path).map_err(|e| format!("Failed to read {}: {}", path, e))?;
    let lines: Vec<&str> = raw.lines().collect();
    let total_lines = lines.len();
    let s = start_line.unwrap_or(1).saturating_sub(1).min(total_lines);
    let e = end_line.unwrap_or(total_lines).min(total_lines);
    let slice = if s <= e { lines[s..e].join("\n") } else { String::new() };
    Ok(serde_json::json!({
        "content": slice,
        "total_lines": total_lines,
        "start_line": s + 1,
        "end_line": e,
        "truncated": e < total_lines,
    }))
}

#[tauri::command]
pub fn get_file_read_metadata(path: String) -> Result<serde_json::Value, String> {
    let meta = std::fs::metadata(&path).map_err(|e| format!("Stat failed for {}: {}", path, e))?;
    Ok(serde_json::json!({
        "exists": true,
        "size": meta.len(),
        "is_file": meta.is_file(),
        "is_dir": meta.is_dir(),
    }))
}

#[tauri::command]
pub fn open_file_external(path: String) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("cmd")
            .args(["/C", "start", "", &path])
            .spawn()
            .map_err(|e| e.to_string())?;
        return Ok(());
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open").arg(&path).spawn().map_err(|e| e.to_string())?;
        return Ok(());
    }
    #[cfg(target_os = "linux")]
    {
        std::process::Command::new("xdg-open").arg(&path).spawn().map_err(|e| e.to_string())?;
        return Ok(());
    }
}

#[tauri::command]
pub fn ping() -> &'static str {
    "pong"
}

#[tauri::command]
pub fn get_system_info() -> serde_json::Value {
    serde_json::json!({
        "os": std::env::consts::OS,
        "arch": std::env::consts::ARCH,
        "family": std::env::consts::FAMILY,
        "app": "ARC Circuit",
    })
}

#[tauri::command]
pub fn exit_app(app_handle: tauri::AppHandle) {
    app_handle.exit(0);
}

#[tauri::command]
pub async fn set_taskbar_progress(
    _app: tauri::AppHandle,
    _status: String,
    _progress: Option<u64>,
    _attention: Option<bool>,
) -> Result<(), String> {
    Ok(())
}

#[tauri::command]
pub async fn update_desktop_status(
    _app: tauri::AppHandle,
    _project_name: Option<String>,
    _active_file: Option<String>,
    _board_name: Option<String>,
    _port: Option<String>,
    _status_text: Option<String>,
) -> Result<(), String> {
    Ok(())
}

#[tauri::command]
pub async fn consume_pending_open_path() -> Result<Option<String>, String> {
    Ok(None)
}

#[tauri::command]
pub async fn proxy_fetch(
    url: String,
    headers: Option<HashMap<String, String>>,
) -> Result<ProxyResponse, String> {
    let parsed = validate_http_url(&url)?;
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(20))
        .user_agent("ARC-Circuit/1.0")
        .build()
        .map_err(|e| e.to_string())?;
    let mut req = client.get(parsed);
    if let Some(hdrs) = headers {
        for (k, v) in hdrs {
            req = req.header(k, v);
        }
    }
    let resp = req.send().await.map_err(|e| format!("Proxy fetch failed: {}", e))?;
    let final_url = Some(resp.url().to_string());
    let content_type = resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("text/plain")
        .to_string();
    let content = resp.text().await.map_err(|e| e.to_string())?;
    Ok(ProxyResponse { content_type, content, final_url })
}

#[tauri::command]
pub async fn proxy_fetch_binary(
    url: String,
    headers: Option<HashMap<String, String>>,
) -> Result<Vec<u8>, String> {
    let parsed = validate_http_url(&url)?;
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(25))
        .user_agent("ARC-Circuit/1.0")
        .build()
        .map_err(|e| e.to_string())?;
    let mut req = client.get(parsed);
    if let Some(hdrs) = headers {
        for (k, v) in hdrs {
            req = req.header(k, v);
        }
    }
    let resp = req.send().await.map_err(|e| format!("Proxy binary fetch failed: {}", e))?;
    let bytes = resp.bytes().await.map_err(|e| e.to_string())?;
    Ok(bytes.to_vec())
}

#[tauri::command]
pub async fn proxy_fetch_post(
    url: String,
    body: String,
    headers: Option<HashMap<String, String>>,
) -> Result<ProxyResponse, String> {
    let parsed = validate_http_url(&url)?;
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(20))
        .user_agent("ARC-Circuit/1.0")
        .build()
        .map_err(|e| e.to_string())?;
    let mut req = client.post(parsed).body(body);
    if let Some(hdrs) = headers {
        for (k, v) in hdrs {
            req = req.header(k, v);
        }
    }
    let resp = req.send().await.map_err(|e| format!("Proxy POST failed: {}", e))?;
    let final_url = Some(resp.url().to_string());
    let content_type = resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("application/json")
        .to_string();
    let content = resp.text().await.map_err(|e| e.to_string())?;
    Ok(ProxyResponse { content_type, content, final_url })
}

#[tauri::command]
pub async fn copy_file_to_downloads(
    source_path: String,
    file_name: String,
) -> Result<String, String> {
    let src = std::path::PathBuf::from(source_path.trim());
    if !src.exists() || !src.is_file() {
        return Err(format!("Source file does not exist: {}", source_path));
    }
    let safe_name = std::path::Path::new(file_name.trim())
        .file_name()
        .and_then(|n| n.to_str())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty() && s != "." && s != "..")
        .ok_or_else(|| "Invalid download file name".to_string())?;
    let downloads_dir = dirs::download_dir()
        .or_else(|| dirs::home_dir().map(|h| h.join("Downloads")))
        .ok_or_else(|| "Could not resolve Downloads directory".to_string())?;
    std::fs::create_dir_all(&downloads_dir)
        .map_err(|e| format!("Failed to prepare Downloads directory: {}", e))?;
    let dest = downloads_dir.join(&safe_name);
    tokio::task::spawn_blocking(move || {
        std::fs::copy(&src, &dest)
            .map_err(|e| format!("Failed to copy export file: {}", e))?;
        Ok::<String, String>(dest.to_string_lossy().to_string())
    })
    .await
    .map_err(|e| format!("Copy task join error: {}", e))?
}

#[derive(Debug, Serialize, Clone)]
pub struct SearchMatch {
    pub file: String,
    pub line: usize,
    pub text: String,
}

#[derive(Debug, Serialize)]
pub struct SearchCount {
    pub file: String,
    pub count: usize,
}

#[derive(Debug, Serialize)]
pub struct GrepSearchResult {
    pub mode: String,
    pub query: String,
    pub searched_path: String,
    pub num_files: usize,
    pub num_matches: usize,
    pub files: Vec<String>,
    pub matches: Vec<SearchMatch>,
    pub counts: Vec<SearchCount>,
    pub truncated: bool,
    pub applied_limit: Option<usize>,
    pub applied_offset: usize,
    pub case_insensitive: bool,
    pub file_type: Option<String>,
    pub interpreted_as_literal: bool,
    pub message: String,
}

const SEARCH_DEFAULT_LIMIT: usize = 60;
const SEARCH_MAX_LIMIT: usize = 250;
const SEARCH_MAX_FILE_BYTES: u64 = 2 * 1024 * 1024;
const SEARCH_MAX_LINE_CHARS: usize = 240;

fn is_searchable_studio_file(path: &Path) -> bool {
    let ext = path
        .extension()
        .and_then(|v| v.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    matches!(
        ext.as_str(),
        "json"
            | "kicad_sch"
            | "kicad_pcb"
            | "kicad_pro"
            | "kicad_sym"
            | "kicad_mod"
            | "kicad_dru"
            | "txt"
            | "md"
            | "csv"
            | "ts"
            | "tsx"
            | "js"
            | "jsx"
            | "rs"
            | "py"
            | "c"
            | "cpp"
            | "h"
            | "hpp"
            | "ino"
            | "yaml"
            | "yml"
            | "toml"
            | "xml"
            | "html"
            | "css"
            | "sh"
            | "bat"
            | "sql"
    )
}

fn matches_studio_file_type(path: &Path, file_type: Option<&str>) -> bool {
    let Some(raw) = file_type else {
        return is_searchable_studio_file(path);
    };
    let norm = raw.trim().to_ascii_lowercase();
    if norm.is_empty() {
        return is_searchable_studio_file(path);
    }
    let norm = norm.strip_prefix('.').unwrap_or(&norm);
    let ext = path
        .extension()
        .and_then(|v| v.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    match norm {
        "js" | "javascript" => matches!(ext.as_str(), "js" | "jsx" | "mjs" | "cjs"),
        "ts" | "typescript" => matches!(ext.as_str(), "ts" | "tsx" | "mts" | "cts"),
        "py" | "python" => ext == "py",
        "rust" | "rs" => ext == "rs",
        "json" => ext == "json",
        "md" | "markdown" => ext == "md",
        "yaml" | "yml" => matches!(ext.as_str(), "yaml" | "yml"),
        other => ext == other,
    }
}

fn should_skip_studio_search_dir(entry: &walkdir::DirEntry) -> bool {
    if !entry.file_type().is_dir() {
        return false;
    }
    let name = entry.file_name().to_string_lossy();
    matches!(
        name.to_ascii_lowercase().as_str(),
        ".git"
            | ".svn"
            | ".hg"
            | "node_modules"
            | "target"
            | "dist"
            | "build"
            | "out"
            | ".cache"
            | ".arc-ecad"
    )
}

fn truncate_studio_search_line(line: &str, max_chars: usize) -> String {
    if line.chars().count() <= max_chars {
        return line.to_string();
    }
    let truncated: String = line.chars().take(max_chars).collect();
    format!("{}...", truncated)
}

#[tauri::command]
pub async fn grep_search_structured(
    path: String,
    query: String,
    case_insensitive: Option<bool>,
    file_type: Option<String>,
    output_mode: Option<String>,
    head_limit: Option<usize>,
    offset: Option<usize>,
) -> Result<GrepSearchResult, String> {
    let trimmed_query = query.trim();
    if trimmed_query.is_empty() {
        return Err("Search failed: query cannot be empty.".to_string());
    }
    let path_buf = PathBuf::from(&path);
    if !path_buf.exists() {
        return Err(format!("Search failed: path '{}' does not exist.", path));
    }

    let ignore_case = case_insensitive.unwrap_or(false);
    let mode = match output_mode
        .as_deref()
        .unwrap_or("content")
        .trim()
        .to_ascii_lowercase()
        .as_str()
    {
        "files_with_matches" | "files" => "files_with_matches".to_string(),
        "count" | "counts" => "count".to_string(),
        _ => "content".to_string(),
    };
    let limit = head_limit
        .unwrap_or(SEARCH_DEFAULT_LIMIT)
        .clamp(1, SEARCH_MAX_LIMIT);
    let applied_offset = offset.unwrap_or(0);
    let requested_file_type = file_type
        .as_ref()
        .map(|v| v.trim().to_ascii_lowercase())
        .filter(|v| !v.is_empty());

    let (regex, interpreted_as_literal) = {
        let pattern = trimmed_query.to_string();
        tokio::task::spawn_blocking(move || {
            let mut builder = regex::RegexBuilder::new(&pattern);
            builder.case_insensitive(ignore_case);
            match builder.build() {
                Ok(re) => Ok((re, false)),
                Err(_) => {
                    let mut fallback = regex::RegexBuilder::new(&regex::escape(&pattern));
                    fallback.case_insensitive(ignore_case);
                    fallback
                        .build()
                        .map(|re| (re, true))
                        .map_err(|err| format!("Search pattern could not be compiled: {}", err))
                }
            }
        })
        .await
        .map_err(|err| format!("Search engine build failed: {}", err))??
    };

    let files = if path_buf.is_file() {
        let metadata = std::fs::metadata(&path_buf)
            .map_err(|err| format!("Search failed: could not inspect '{}': {}", path, err))?;
        if metadata.len() > SEARCH_MAX_FILE_BYTES
            || (requested_file_type.is_some()
                && !matches_studio_file_type(&path_buf, requested_file_type.as_deref()))
        {
            Vec::new()
        } else {
            vec![path_buf.clone()]
        }
    } else {
        let root = path_buf.clone();
        let file_type_filter = requested_file_type.clone();
        tokio::task::spawn_blocking(move || {
            walkdir::WalkDir::new(&root)
                .into_iter()
                .filter_entry(|entry| !should_skip_studio_search_dir(entry))
                .filter_map(|entry| entry.ok())
                .filter(|entry| entry.file_type().is_file())
                .filter(|entry| {
                    entry
                        .metadata()
                        .map(|m| m.len() <= SEARCH_MAX_FILE_BYTES)
                        .unwrap_or(false)
                })
                .filter(|entry| matches_studio_file_type(entry.path(), file_type_filter.as_deref()))
                .map(|entry| entry.path().to_path_buf())
                .collect::<Vec<_>>()
        })
        .await
        .map_err(|err| format!("File discovery failed: {}", err))?
    };

    if files.is_empty() {
        return Ok(GrepSearchResult {
            mode,
            query: trimmed_query.to_string(),
            searched_path: path,
            num_files: 0,
            num_matches: 0,
            files: Vec::new(),
            matches: Vec::new(),
            counts: Vec::new(),
            truncated: false,
            applied_limit: None,
            applied_offset,
            case_insensitive: ignore_case,
            file_type: requested_file_type,
            interpreted_as_literal,
            message: "No searchable files found in the requested path.".to_string(),
        });
    }

    use futures::{stream, StreamExt};
    use std::sync::Arc;

    let regex = Arc::new(regex);
    let per_file: Vec<(String, Vec<SearchMatch>, usize)> = stream::iter(files)
        .map(|file_path| {
            let regex = regex.clone();
            async move {
                let file_str = file_path.to_string_lossy().to_string();
                let content = match tokio::fs::read_to_string(&file_path).await {
                    Ok(c) => c,
                    Err(_) => return (file_str, Vec::new(), 0usize),
                };
                tokio::task::spawn_blocking(move || {
                    let mut matches = Vec::new();
                    let mut count = 0usize;
                    for (index, line) in content.lines().enumerate() {
                        if regex.is_match(line) {
                            count += 1;
                            matches.push(SearchMatch {
                                file: file_str.clone(),
                                line: index + 1,
                                text: truncate_studio_search_line(line.trim(), SEARCH_MAX_LINE_CHARS),
                            });
                        }
                    }
                    (file_str, matches, count)
                })
                .await
                .unwrap_or_else(|_| (String::new(), Vec::new(), 0usize))
            }
        })
        .buffer_unordered(20)
        .collect()
        .await;

    let mut all_matches = Vec::new();
    let mut counts = Vec::new();
    let mut matched_files = Vec::new();
    for (file, matches, count) in per_file {
        if count == 0 || file.is_empty() {
            continue;
        }
        matched_files.push(file.clone());
        counts.push(SearchCount { file, count });
        all_matches.extend(matches);
    }
    matched_files.sort();
    counts.sort_by(|a, b| a.file.cmp(&b.file));
    all_matches.sort_by(|a, b| a.file.cmp(&b.file).then(a.line.cmp(&b.line)));

    let total_files = matched_files.len();
    let total_matches = all_matches.len();
    let (files, matches, counts, truncated, applied_limit, message) = match mode.as_str() {
        "files_with_matches" => {
            let total = matched_files.len();
            let files: Vec<String> = matched_files.into_iter().skip(applied_offset).take(limit).collect();
            let truncated = total > applied_offset + files.len();
            let applied_limit = if truncated { Some(limit) } else { None };
            let message = if total == 0 {
                format!("No matches found for '{}'", trimmed_query)
            } else {
                format!("Found {} matching file(s) for '{}'", total, trimmed_query)
            };
            (files, Vec::new(), Vec::new(), truncated, applied_limit, message)
        }
        "count" => {
            let total = counts.len();
            let counts: Vec<SearchCount> = counts.into_iter().skip(applied_offset).take(limit).collect();
            let truncated = total > applied_offset + counts.len();
            let applied_limit = if truncated { Some(limit) } else { None };
            let message = if total == 0 {
                format!("No matches found for '{}'", trimmed_query)
            } else {
                format!(
                    "Found {} matching file(s) with {} total match(es) for '{}'",
                    total_files, total_matches, trimmed_query
                )
            };
            (Vec::new(), Vec::new(), counts, truncated, applied_limit, message)
        }
        _ => {
            let total = all_matches.len();
            let matches: Vec<SearchMatch> = all_matches.into_iter().skip(applied_offset).take(limit).collect();
            let truncated = total > applied_offset + matches.len();
            let applied_limit = if truncated { Some(limit) } else { None };
            let message = if total == 0 {
                format!("No matches found for '{}'", trimmed_query)
            } else {
                format!(
                    "Found {} match(es) across {} file(s) for '{}'",
                    total_matches, total_files, trimmed_query
                )
            };
            (Vec::new(), matches, Vec::new(), truncated, applied_limit, message)
        }
    };

    Ok(GrepSearchResult {
        mode,
        query: trimmed_query.to_string(),
        searched_path: path,
        num_files: total_files,
        num_matches: total_matches,
        files,
        matches,
        counts,
        truncated,
        applied_limit,
        applied_offset,
        case_insensitive: ignore_case,
        file_type: requested_file_type,
        interpreted_as_literal,
        message,
    })
}

#[tauri::command]
pub async fn grep_search_v2(
    path: String,
    query: String,
    case_insensitive: Option<bool>,
) -> Result<Vec<SearchMatch>, String> {
    let result = grep_search_structured(
        path,
        query,
        case_insensitive,
        None,
        Some("content".to_string()),
        Some(SEARCH_DEFAULT_LIMIT),
        Some(0),
    )
    .await?;
    Ok(result.matches)
}
#[derive(Debug, serde::Serialize, serde::Deserialize, Clone)]
pub struct ParallelFileEntry {
    pub path: String,
    pub name: String,
    pub is_dir: bool,
    pub size: Option<u64>,
    pub extension: Option<String>,
}

fn should_traverse_parallel(entry: &walkdir::DirEntry) -> bool {
    if entry.depth() == 0 {
        return true;
    }
    if entry.file_type().is_dir() {
        let name_lower = entry.file_name().to_string_lossy().to_ascii_lowercase();
        if (name_lower.starts_with('.') && name_lower != ".")
            || matches!(
                name_lower.as_str(),
                "node_modules" | "target" | "dist" | "build" | ".git" | "__pycache__" | ".venv" | "venv"
            )
        {
            return false;
        }
    }
    true
}

#[tauri::command]
pub async fn list_files_parallel(
    path: String,
    max_depth: Option<usize>,
) -> Result<Vec<ParallelFileEntry>, String> {
    let target = PathBuf::from(&path);
    let depth = max_depth.unwrap_or(1);
    tokio::task::spawn_blocking(move || {
        if !target.exists() {
            return Err(format!("Path does not exist: {}", target.display()));
        }
        if target.is_file() {
            return Err(format!("Path is a file, not a directory: {}", target.display()));
        }
        let entries: Vec<ParallelFileEntry> = walkdir::WalkDir::new(&target)
            .max_depth(depth)
            .into_iter()
            .filter_entry(should_traverse_parallel)
            .filter_map(|e| e.ok())
            .skip(1)
            .map(|entry| {
                let is_dir = entry.file_type().is_dir();
                let size = if is_dir {
                    None
                } else {
                    entry.metadata().ok().map(|m| m.len())
                };
                ParallelFileEntry {
                    path: entry.path().to_string_lossy().to_string(),
                    name: entry.file_name().to_string_lossy().to_string(),
                    is_dir,
                    size,
                    extension: if is_dir {
                        None
                    } else {
                        entry.path().extension().map(|e| e.to_string_lossy().to_string())
                    },
                }
            })
            .collect();
        Ok(entries)
    })
    .await
    .map_err(|e| format!("Task join error: {}", e))?
}

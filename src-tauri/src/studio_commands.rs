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

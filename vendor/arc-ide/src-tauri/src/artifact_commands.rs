use chrono::Utc;
use serde::{Deserialize, Serialize};
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
/**
 * Artifact Commands
 *
 * Canonical storage (Global):
 * - Session artifacts: ~/.arc/sessions/<session-id>/chat_artifacts/
 *
 * Note: Project binding is handled via project_id in the central SQLite database,
 * but physical files are kept globally to prevent data loss upon project deletion.
 */
use tauri::command;
use uuid::Uuid;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ArtifactMetadata {
    #[serde(rename = "artifactType")]
    pub artifact_type: String,
    pub summary: String,
    #[serde(rename = "updatedAt")]
    pub updated_at: String,
    pub version: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Artifact {
    pub name: String,
    pub content: String,
    pub metadata: ArtifactMetadata,
    pub path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ArtifactListItem {
    pub name: String,
    pub artifact_type: String,
    pub summary: String,
    pub updated_at: String,
    pub version: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SessionInfo {
    pub id: String,
    #[serde(rename = "projectRoot")]
    pub project_root: Option<String>,
    #[serde(rename = "projectName")]
    pub project_name: Option<String>,
    #[serde(rename = "createdAt")]
    pub created_at: String,
    #[serde(default)]
    pub name: Option<String>,
    #[serde(rename = "messageCount", default)]
    pub message_count: Option<u32>,
    #[serde(rename = "lastMessageAt", default)]
    pub last_message_at: Option<i64>,
    #[serde(rename = "isCustomName", default)]
    pub is_custom_name: Option<u32>,
}

fn get_global_artifact_root_dir() -> Result<PathBuf, String> {
    let home = dirs::home_dir().ok_or_else(|| "Could not find home directory".to_string())?;
    let sessions_dir = home
        .join(".arc")
        .join("sessions");

    if !sessions_dir.exists() {
        fs::create_dir_all(&sessions_dir)
            .map_err(|e| format!("Failed to create global sessions directory: {}", e))?;
    }

    Ok(sessions_dir)
}

fn get_global_session_dir(session_id: &str, create: bool) -> Result<PathBuf, String> {
    let session_dir = get_global_artifact_root_dir()?.join(session_id);
    if create && !session_dir.exists() {
        fs::create_dir_all(&session_dir)
            .map_err(|e| format!("Failed to create global session directory: {}", e))?;
    }
    Ok(session_dir)
}

fn normalize_project_root(project_root: &str) -> Result<PathBuf, String> {
    let trimmed = project_root.trim();
    if trimmed.is_empty() {
        return Err("Project root is required".to_string());
    }
    Ok(PathBuf::from(trimmed))
}

fn get_project_sessions_root(project_root: &str, create: bool) -> Result<PathBuf, String> {
    let root = normalize_project_root(project_root)?
        .join(".adk")
        .join("sessions");

    if create && !root.exists() {
        fs::create_dir_all(&root)
            .map_err(|e| format!("Failed to create project sessions root: {}", e))?;
    }

    Ok(root)
}

fn get_project_session_root(
    project_root: &str,
    session_id: &str,
    create: bool,
) -> Result<PathBuf, String> {
    let root = get_project_sessions_root(project_root, create)?.join(session_id);
    if create && !root.exists() {
        fs::create_dir_all(&root)
            .map_err(|e| format!("Failed to create project session root: {}", e))?;
    }
    Ok(root)
}

fn get_project_artifact_dir(
    project_root: &str,
    session_id: &str,
    create: bool,
) -> Result<PathBuf, String> {
    let dir = get_project_session_root(project_root, session_id, create)?.join("chat_artifacts");
    if create && !dir.exists() {
        fs::create_dir_all(&dir)
            .map_err(|e| format!("Failed to create project artifact directory: {}", e))?;
    }
    Ok(dir)
}

fn clear_legacy_current_session(session_id: &str) {
    if let Ok(artifacts_dir) = get_global_artifact_root_dir() {
        let current_session_file = artifacts_dir.join(".current_session");
        if current_session_file.exists() {
            if let Ok(current) = fs::read_to_string(&current_session_file) {
                if current.trim() == session_id {
                    let _ = fs::remove_file(&current_session_file);
                }
            }
        }
    }
}

pub(crate) fn resolve_session_dir(
    project_root: Option<&str>,
    session_id: &str,
    create: bool,
) -> Result<PathBuf, String> {
    // 1. If project_root is provided and session already exists there, return it
    if let Some(root) = project_root.filter(|r| !r.trim().is_empty()) {
        if let Ok(existing_project_dir) = get_project_session_root(root, session_id, false) {
            if existing_project_dir.exists() {
                return Ok(existing_project_dir);
            }
        }
    }

    // 2. Check if it exists in any project under ~/.arc/projects/ (strictly keyed by unique session_id)
    if let Some(home) = dirs::home_dir() {
        let projects_dir = home.join(".arc").join("projects");
        if projects_dir.exists() {
            if let Ok(entries) = fs::read_dir(projects_dir) {
                for entry in entries.flatten() {
                    let project_path = entry.path();
                    if project_path.is_dir() {
                        let candidate = project_path.join(".adk").join("sessions").join(session_id);
                        if candidate.exists() {
                            return Ok(candidate);
                        }
                    }
                }
            }
        }
    }

    // 3. Check if it exists in global storage (~/.arc/sessions/<session_id>)
    if let Ok(global_dir) = get_global_session_dir(session_id, false) {
        if global_dir.exists() {
            return Ok(global_dir);
        }
    }

    // 4. Session does not exist yet: create in project_root if provided, else in global storage
    if let Some(root) = project_root.filter(|r| !r.trim().is_empty()) {
        return get_project_session_root(root, session_id, create);
    }
    get_global_session_dir(session_id, create)
}

pub(crate) fn get_session_artifact_dir(
    project_root: Option<&str>,
    session_id: &str,
    create: bool,
) -> Result<PathBuf, String> {
    let session_dir = resolve_session_dir(project_root, session_id, create)?;
    let dir = session_dir.join("chat_artifacts");
    if create && !dir.exists() {
        fs::create_dir_all(&dir)
            .map_err(|e| format!("Failed to create artifact directory: {}", e))?;
    }
    Ok(dir)
}

fn read_metadata(artifact_dir: &PathBuf, name: &str) -> Result<ArtifactMetadata, String> {
    let metadata_path = artifact_dir.join(format!("{}.metadata.json", name));

    if !metadata_path.exists() {
        return Ok(ArtifactMetadata {
            artifact_type: "ARTIFACT_TYPE_OTHER".to_string(),
            summary: "".to_string(),
            updated_at: Utc::now().to_rfc3339(),
            version: 1,
        });
    }

    let content = fs::read_to_string(&metadata_path)
        .map_err(|e| format!("Failed to read metadata: {}", e))?;

    serde_json::from_str(&content).map_err(|e| format!("Failed to parse metadata: {}", e))
}

fn atomic_write_str(path: &Path, content: &str) -> Result<(), String> {
    crate::file_tools::write_file_sync_atomic_bytes(path, content.as_bytes())
}

fn write_metadata(
    artifact_dir: &PathBuf,
    name: &str,
    metadata: &ArtifactMetadata,
) -> Result<(), String> {
    let metadata_path = artifact_dir.join(format!("{}.metadata.json", name));
    let content = serde_json::to_string_pretty(metadata)
        .map_err(|e| format!("Failed to serialize metadata: {}", e))?;
    atomic_write_str(&metadata_path, &content)
}

#[command]
pub async fn artifact_create_session(session_id: Option<String>, project_root: Option<String>) -> Result<String, String> {
    let session_id = session_id.unwrap_or_else(|| Uuid::new_v4().to_string());
    let root_to_save = project_root.clone();
    
    tauri::async_runtime::spawn_blocking(move || {
        let (session_dir, project_name) = if let Some(root) = root_to_save.as_deref().filter(|r| !r.trim().is_empty()) {
            let s_dir = get_project_session_root(root, &session_id, true)?;
            let p_name = Path::new(root).file_name().map(|n| n.to_string_lossy().to_string());
            (s_dir, p_name)
        } else {
            let s_dir = get_global_session_dir(&session_id, true)?;
            (s_dir, None)
        };

        let artifact_dir = session_dir.join("chat_artifacts");
        let scratch_dir = session_dir.join("scratch");
        let uploads_dir = session_dir.join("user_uploaded");
        let logs_dir = session_dir.join("logs");
        let images_dir = session_dir.join("images");

        if !artifact_dir.exists() {
            fs::create_dir_all(&artifact_dir).map_err(|e| e.to_string())?;
        }
        if !scratch_dir.exists() {
            fs::create_dir_all(&scratch_dir).map_err(|e| e.to_string())?;
        }
        if !uploads_dir.exists() {
            fs::create_dir_all(&uploads_dir).map_err(|e| e.to_string())?;
        }
        if !logs_dir.exists() {
            fs::create_dir_all(&logs_dir).map_err(|e| e.to_string())?;
        }
        if !images_dir.exists() {
            fs::create_dir_all(&images_dir).map_err(|e| e.to_string())?;
        }

        let info = SessionInfo {
            id: session_id.clone(),
            project_root: root_to_save.clone(),
            project_name,
            created_at: Utc::now().to_rfc3339(),
            name: None,
            message_count: Some(0),
            last_message_at: Some(Utc::now().timestamp_millis()),
            is_custom_name: None,
        };

        let info_path = session_dir.join("session_info.json");
        let info_json = serde_json::to_string_pretty(&info).map_err(|e| e.to_string())?;
        atomic_write_str(&info_path, &info_json)?;

        println!(
            "[Artifacts] Created session: {} at {:?}",
            session_id, session_dir
        );
        Ok(session_id)
    })
    .await
    .map_err(|e| e.to_string())?
}

fn read_session_info_from_dir(dir: &Path, session_id: &str, fallback_root: Option<&str>) -> SessionInfo {
    let mut session_info: Option<SessionInfo> = None;
    let info_path = dir.join("session_info.json");
    if info_path.exists() {
        if let Ok(content) = fs::read_to_string(&info_path) {
            if let Ok(info) = serde_json::from_str::<SessionInfo>(&content) {
                session_info = Some(info);
            }
        }
    }

    let mut name = None;
    let mut message_count = None;
    let mut last_message_at = None;

    let messages_path = dir.join("messages.json");
    if messages_path.exists() {
        if let Ok(content) = fs::read_to_string(&messages_path) {
            if let Ok(val) = serde_json::from_str::<serde_json::Value>(&content) {
                if let Some(msgs) = val.get("messages").and_then(|m| m.as_array()) {
                    message_count = Some(msgs.len() as u32);
                    let mut fallback_first_user = None;
                    for m in msgs {
                        let is_user = m.get("role").or_else(|| m.get("sender")).and_then(|s| s.as_str()) == Some("user");
                        if is_user {
                            if let Some(text) = m.get("text").and_then(|t| t.as_str()) {
                                let trimmed = text.lines().next().unwrap_or("").trim();
                                if !trimmed.is_empty() {
                                    let lower = trimmed.to_lowercase();
                                    let is_greeting = lower == "hi" || lower == "hello" || lower == "hey";
                                    let mut n = trimmed.chars().take(40).collect::<String>();
                                    if trimmed.chars().count() > 40 {
                                        n.push('…');
                                    }
                                    if !is_greeting && name.is_none() {
                                        name = Some(n);
                                        break;
                                    } else if fallback_first_user.is_none() {
                                        fallback_first_user = Some(n);
                                    }
                                }
                            }
                        }
                    }
                    if name.is_none() {
                        name = fallback_first_user;
                    }
                }
                if let Some(upd) = val.get("updatedAt").and_then(|u| u.as_str()) {
                    if let Ok(dt) = chrono::DateTime::parse_from_rfc3339(upd) {
                        last_message_at = Some(dt.timestamp_millis());
                    }
                }
            }
        }
    }

    let project_name = fallback_root.and_then(|r| {
        Path::new(r).file_name().map(|n| n.to_string_lossy().to_string())
    });
    let created_at = fs::metadata(dir)
        .and_then(|m| m.created().or_else(|_| m.modified()))
        .map(|t| chrono::DateTime::<Utc>::from(t).to_rfc3339())
        .unwrap_or_else(|_| Utc::now().to_rfc3339());

    let is_generic = |n: Option<&str>| {
        match n {
            None => true,
            Some(s) => {
                let lower = s.trim().to_lowercase();
                lower.is_empty() || lower == "new chat" || lower == "conversation" || lower == "untitled" || lower == "hi" || lower == "hello" || lower == "hey"
            }
        }
    };

    if let Some(mut existing) = session_info {
        let has_custom = existing.is_custom_name == Some(1);
        if !has_custom && is_generic(existing.name.as_deref()) {
            if name.is_some() {
                existing.name = name;
            }
        }
        if existing.message_count.is_none() || existing.message_count == Some(0) || message_count.unwrap_or(0) > existing.message_count.unwrap_or(0) {
            existing.message_count = message_count;
        }
        if existing.last_message_at.is_none() || last_message_at.is_some() {
            existing.last_message_at = last_message_at;
        }
        existing
    } else {
        SessionInfo {
            id: session_id.to_string(),
            project_root: fallback_root.map(|s| s.to_string()),
            project_name,
            created_at,
            name,
            message_count,
            last_message_at,
            is_custom_name: None,
        }
    }
}

#[command]
pub async fn artifact_list_sessions(project_root: Option<String>) -> Result<Vec<SessionInfo>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut sessions = Vec::new();
        let mut session_ids = std::collections::HashSet::new();

        // 1. Scan explicit project root if provided
        if let Some(root) = project_root.as_deref().filter(|r| !r.trim().is_empty()) {
            if let Ok(sessions_root) = get_project_sessions_root(root, false) {
                if sessions_root.exists() {
                    if let Ok(entries) = fs::read_dir(&sessions_root) {
                        for entry in entries.flatten() {
                            let path = entry.path();
                            if path.is_dir() {
                                if let Some(name) = path.file_name() {
                                    let id = name.to_string_lossy().to_string();
                                    if !id.starts_with('.') && !session_ids.contains(&id) {
                                        let info = read_session_info_from_dir(&path, &id, Some(root));
                                        session_ids.insert(id);
                                        sessions.push(info);
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }

        // 2. Scan all known projects in ~/.arc/projects/
        if let Some(home) = dirs::home_dir() {
            let projects_dir = home.join(".arc").join("projects");
            if projects_dir.exists() {
                if let Ok(entries) = fs::read_dir(projects_dir) {
                    for entry in entries.flatten() {
                        let proj_path = entry.path();
                        if proj_path.is_dir() {
                            let proj_root_str = proj_path.to_string_lossy().to_string();
                            let s_root = proj_path.join(".adk").join("sessions");
                            if s_root.exists() {
                                if let Ok(s_entries) = fs::read_dir(&s_root) {
                                    for s_entry in s_entries.flatten() {
                                        let p = s_entry.path();
                                        if p.is_dir() {
                                            if let Some(name) = p.file_name() {
                                                let id = name.to_string_lossy().to_string();
                                                if !id.starts_with('.') && !session_ids.contains(&id) {
                                                    let info = read_session_info_from_dir(&p, &id, Some(&proj_root_str));
                                                    session_ids.insert(id);
                                                    sessions.push(info);
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }

        // 3. Scan global sessions directory (~/.arc/sessions/)
        if let Ok(artifacts_dir) = get_global_artifact_root_dir() {
            if artifacts_dir.exists() {
                if let Ok(entries) = fs::read_dir(&artifacts_dir) {
                    for entry in entries.flatten() {
                        let path = entry.path();
                        if path.is_dir() {
                            if let Some(name) = path.file_name() {
                                let id = name.to_string_lossy().to_string();
                                if !id.starts_with('.') && !session_ids.contains(&id) {
                                    let info = read_session_info_from_dir(&path, &id, None);
                                    session_ids.insert(id);
                                    sessions.push(info);
                                }
                            }
                        }
                    }
                }
            }
        }

        sessions.sort_by(|a, b| b.created_at.cmp(&a.created_at));
        Ok(sessions)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[command]
pub async fn artifact_list(
    project_root: Option<String>,
    session_id: String,
) -> Result<Vec<ArtifactListItem>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let artifact_dir = get_session_artifact_dir(project_root.as_deref(), &session_id, true)?;
        let mut artifacts = Vec::new();

        for entry in fs::read_dir(&artifact_dir)
            .map_err(|e| format!("Failed to read session directory: {}", e))?
        {
            if let Ok(entry) = entry {
                let path = entry.path();
                if path.extension().map(|e| e == "md").unwrap_or(false) {
                    if let Some(file_name) = path.file_name() {
                        let name = file_name.to_string_lossy().to_string();
                        let metadata = read_metadata(&artifact_dir, &name)?;
                        artifacts.push(ArtifactListItem {
                            name,
                            artifact_type: metadata.artifact_type,
                            summary: metadata.summary,
                            updated_at: metadata.updated_at,
                            version: metadata.version,
                        });
                    }
                }
            }
        }

        Ok(artifacts)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[command]
pub async fn artifact_get(
    project_root: Option<String>,
    session_id: String,
    name: String,
) -> Result<Artifact, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let artifact_dir = get_session_artifact_dir(project_root.as_deref(), &session_id, true)?;
        let artifact_path = artifact_dir.join(&name);

        if !artifact_path.exists() {
            return Err(format!("Artifact not found: {}", name));
        }

        let content = fs::read_to_string(&artifact_path)
            .map_err(|e| format!("Failed to read artifact: {}", e))?;
        let metadata = read_metadata(&artifact_dir, &name)?;

        Ok(Artifact {
            name,
            content,
            metadata,
            path: artifact_path.to_string_lossy().to_string(),
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[command]
pub async fn artifact_save(
    project_root: Option<String>,
    session_id: String,
    name: String,
    content: String,
    artifact_type: String,
    summary: String,
) -> Result<u32, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let artifact_dir = get_session_artifact_dir(project_root.as_deref(), &session_id, true)?;
        let artifact_path = artifact_dir.join(&name);

        let existing_metadata = read_metadata(&artifact_dir, &name).ok();
        let current_version = existing_metadata.as_ref().map(|m| m.version).unwrap_or(0);

        if artifact_path.exists() && current_version > 0 {
            let resolved_path = artifact_dir.join(format!("{}.resolved.{}", name, current_version - 1));
            if let Ok(current_content) = fs::read_to_string(&artifact_path) {
                atomic_write_str(&resolved_path, &current_content)?;
            }
        }

        atomic_write_str(&artifact_path, &content)?;

        let resolved_latest = artifact_dir.join(format!("{}.resolved", name));
        atomic_write_str(&resolved_latest, &content)?;

        let new_version = current_version + 1;
        let metadata = ArtifactMetadata {
            artifact_type,
            summary,
            updated_at: Utc::now().to_rfc3339(),
            version: new_version,
        };
        write_metadata(&artifact_dir, &name, &metadata)?;
        println!("[Artifacts] Saved: {} (v{})", name, new_version);
        Ok(new_version)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[command]
pub async fn artifact_delete(
    project_root: Option<String>,
    session_id: String,
    name: String,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let artifact_dir = get_session_artifact_dir(project_root.as_deref(), &session_id, true)?;
        let artifact_path = artifact_dir.join(&name);
        let metadata_path = artifact_dir.join(format!("{}.metadata.json", name));
        let resolved_path = artifact_dir.join(format!("{}.resolved", name));

        if artifact_path.exists() {
            fs::remove_file(&artifact_path).map_err(|e| format!("Failed to delete artifact: {}", e))?;
        }
        if metadata_path.exists() {
            fs::remove_file(&metadata_path).map_err(|e| format!("Failed to delete metadata: {}", e))?;
        }
        if resolved_path.exists() {
            let _ = fs::remove_file(&resolved_path);
        }

        for entry in fs::read_dir(&artifact_dir)
            .map_err(|e| format!("Failed to read session directory: {}", e))?
        {
            if let Ok(entry) = entry {
                let file_name = entry.file_name().to_string_lossy().to_string();
                if file_name.starts_with(&format!("{}.resolved.", name)) {
                    let _ = fs::remove_file(entry.path());
                }
            }
        }

        println!("[Artifacts] Deleted: {} and all versions", name);
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[command]
pub async fn artifact_delete_session(
    project_root: Option<String>,
    session_id: String,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        // 1. Delete from project if present
        if let Some(root) = project_root.as_deref().filter(|r| !r.trim().is_empty()) {
            if let Ok(session_root) = get_project_session_root(root, &session_id, false) {
                if session_root.exists() {
                    let _ = fs::remove_dir_all(&session_root);
                }
            }
        } else if let Some(home) = dirs::home_dir() {
            let projects_dir = home.join(".arc").join("projects");
            if projects_dir.exists() {
                if let Ok(entries) = fs::read_dir(projects_dir) {
                    for entry in entries.flatten() {
                        let candidate = entry.path().join(".adk").join("sessions").join(&session_id);
                        if candidate.exists() {
                            let _ = fs::remove_dir_all(candidate);
                        }
                    }
                }
            }
        }

        // 2. Delete from global storage if present
        if let Ok(global_dir) = get_global_session_dir(&session_id, false) {
            if global_dir.exists() {
                let _ = fs::remove_dir_all(&global_dir);
            }
        }

        clear_legacy_current_session(&session_id);
        println!("[Artifacts] Deleted session artifacts: {}", session_id);
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[command]
pub async fn artifact_get_session_dir(
    project_root: Option<String>,
    session_id: String,
) -> Result<String, String> {
    Ok(
        resolve_session_dir(project_root.as_deref(), &session_id, true)?
            .to_string_lossy()
            .to_string(),
    )
}

#[command]
pub async fn session_set_name(
    session_id: String,
    name: String,
    is_custom: Option<bool>,
    project_root: Option<String>,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let session_dir = resolve_session_dir(project_root.as_deref(), &session_id, true)?;
        let info_path = session_dir.join("session_info.json");
        let mut info = if info_path.exists() {
            let content = fs::read_to_string(&info_path).unwrap_or_default();
            serde_json::from_str::<SessionInfo>(&content).unwrap_or_else(|_| SessionInfo {
                id: session_id.clone(),
                project_root: project_root.clone(),
                project_name: None,
                created_at: Utc::now().to_rfc3339(),
                name: Some(name.clone()),
                message_count: None,
                last_message_at: None,
                is_custom_name: Some(if is_custom.unwrap_or(true) { 1 } else { 0 }),
            })
        } else {
            SessionInfo {
                id: session_id.clone(),
                project_root: project_root.clone(),
                project_name: None,
                created_at: Utc::now().to_rfc3339(),
                name: Some(name.clone()),
                message_count: None,
                last_message_at: None,
                is_custom_name: Some(if is_custom.unwrap_or(true) { 1 } else { 0 }),
            }
        };

        info.name = Some(name);
        if is_custom.unwrap_or(true) {
            info.is_custom_name = Some(1);
        }
        let content = serde_json::to_string_pretty(&info).map_err(|e| e.to_string())?;
        atomic_write_str(&info_path, &content)?;
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[command]
pub async fn session_get_upload_dir(
    session_id: String,
    project_root: Option<String>,
) -> Result<String, String> {
    let session_dir = resolve_session_dir(project_root.as_deref(), &session_id, true)?;
    let upload_dir = session_dir.join("user_uploaded");
    if !upload_dir.exists() {
        fs::create_dir_all(&upload_dir).map_err(|e| e.to_string())?;
    }
    Ok(upload_dir.to_string_lossy().to_string().replace("\\", "/"))
}

#[command]
pub async fn session_get_logs_dir(
    session_id: String,
    project_root: Option<String>,
) -> Result<String, String> {
    let session_dir = resolve_session_dir(project_root.as_deref(), &session_id, true)?;
    let logs_dir = session_dir.join("logs");
    if !logs_dir.exists() {
        fs::create_dir_all(&logs_dir).map_err(|e| e.to_string())?;
    }
    Ok(logs_dir.to_string_lossy().to_string().replace("\\", "/"))
}

#[command]
pub async fn session_save_image(
    session_id: String,
    project_root: Option<String>,
    filename: String,
    data_base64: String,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        use base64::{engine::general_purpose, Engine as _};
        let session_dir = resolve_session_dir(project_root.as_deref(), &session_id, true)?;
        let images_dir = session_dir.join("images");
        if !images_dir.exists() {
            fs::create_dir_all(&images_dir).map_err(|e| e.to_string())?;
        }

        let raw_name = Path::new(&filename)
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("capture.png");
        let sanitized: String = raw_name
            .chars()
            .map(|c| if c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-') { c } else { '_' })
            .collect();
        let safe_name = if sanitized.trim_matches('.').is_empty() {
            format!("snip_{}.png", Utc::now().timestamp_millis())
        } else {
            sanitized
        };

        let payload = data_base64
            .split_once(",")
            .map(|(_, b64)| b64)
            .unwrap_or(data_base64.as_str())
            .trim();
        let bytes = general_purpose::STANDARD
            .decode(payload)
            .map_err(|e| format!("Invalid base64 image data: {}", e))?;

        let target_path = images_dir.join(&safe_name);
        let tmp_path = images_dir.join(format!(".{}.{}.tmp", safe_name, Uuid::new_v4()));
        fs::write(&tmp_path, &bytes).map_err(|e| format!("Failed writing image temp file: {}", e))?;
        fs::rename(&tmp_path, &target_path).or_else(|_| {
            let _ = fs::remove_file(&tmp_path);
            fs::write(&target_path, &bytes)
        }).map_err(|e| format!("Failed saving session image: {}", e))?;

        Ok(target_path.to_string_lossy().to_string().replace("\\", "/"))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[command]
pub async fn session_save_messages(
    project_root: Option<String>,
    session_id: String,
    content: String,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let session_dir = resolve_session_dir(project_root.as_deref(), &session_id, true)?;
        let messages_path = session_dir.join("messages.json");
        atomic_write_str(&messages_path, &content)?;
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[command]
pub async fn session_read_messages(
    project_root: Option<String>,
    session_id: String,
) -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let session_dir = resolve_session_dir(project_root.as_deref(), &session_id, false)?;
        let messages_path = session_dir.join("messages.json");
        if messages_path.exists() {
            let content = fs::read_to_string(&messages_path)
                .map_err(|e| format!("Failed to read messages.json: {}", e))?;
            Ok(Some(content))
        } else {
            Ok(None)
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

#[command]
pub async fn artifact_get_current_session() -> Result<Option<String>, String> {
    Ok(None)
}

#[command]
pub async fn artifact_set_current_session(_session_id: String) -> Result<(), String> {
    Ok(())
}

#[command]
pub async fn artifact_list_versions(
    project_root: Option<String>,
    session_id: String,
    name: String,
) -> Result<Vec<u32>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let artifact_dir = get_session_artifact_dir(project_root.as_deref(), &session_id, true)?;
        let mut versions: Vec<u32> = Vec::new();
        let prefix = format!("{}.resolved.", name);

        for entry in fs::read_dir(&artifact_dir)
            .map_err(|e| format!("Failed to read session directory: {}", e))?
        {
            if let Ok(entry) = entry {
                let file_name = entry.file_name().to_string_lossy().to_string();
                if let Some(version_part) = file_name.strip_prefix(&prefix) {
                    if let Ok(version) = version_part.parse::<u32>() {
                        versions.push(version);
                    }
                }
            }
        }

        versions.sort();
        Ok(versions)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[command]
pub async fn artifact_get_version(
    project_root: Option<String>,
    session_id: String,
    name: String,
    version: u32,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let artifact_dir = get_session_artifact_dir(project_root.as_deref(), &session_id, true)?;
        let version_path = artifact_dir.join(format!("{}.resolved.{}", name, version));

        if !version_path.exists() {
            return Err(format!("Version not found: {} v{}", name, version));
        }

        fs::read_to_string(&version_path).map_err(|e| format!("Failed to read version: {}", e))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[command]
pub async fn artifact_rollback(
    project_root: Option<String>,
    session_id: String,
    name: String,
    version: u32,
) -> Result<u32, String> {
    let content = artifact_get_version(
        project_root.clone(),
        session_id.clone(),
        name.clone(),
        version,
    )
    .await?;
    let metadata = read_metadata(
        &get_session_artifact_dir(project_root.as_deref(), &session_id, true)?,
        &name,
    )?;

    artifact_save(
        project_root,
        session_id,
        name,
        content,
        metadata.artifact_type,
        format!("Rolled back to version {}", version),
    )
    .await
}

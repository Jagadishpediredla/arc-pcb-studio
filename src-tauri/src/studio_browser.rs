//! Standalone Embedded Background Browser & CDP Target Discovery for ARC Circuit.
//!
//! Powers `deep_web_search` (Google AI Mode `udm=50` datasheet-grounded circuit JSON
//! & Google AI Overview fallback) and datasheet PDF header verification completely
//! inside ARC Circuit with zero dependency on `arc-ide`.

use futures::future::join_all;
use once_cell::sync::Lazy;
use serde::Serialize;
use std::collections::HashSet;
use std::path::PathBuf;
use tauri::{
    AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, Url, WebviewBuilder, WebviewUrl,
};
use tokio::sync::Mutex;

static BROWSER_OP_LOCK: Lazy<Mutex<()>> = Lazy::new(|| Mutex::new(()));

pub const DEFAULT_STUDIO_CDP_PORT: u16 = 9425;
pub const EMBEDDED_BROWSER_LABEL: &str = "arc-embedded-browser";

const CHROME_DESKTOP_UA: &str =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const LINK_INTERCEPT_SCRIPT: &str = r#"
(function() {
    window.addEventListener('click', function(e) {
        var a = e.target && e.target.closest ? e.target.closest('a') : null;
        if (a && (a.target === '_blank' || a.target === '_new')) {
            a.target = '_self';
        }
    }, true);
    var originalOpen = window.open;
    window.open = function(url) {
        if (url) {
            try { window.location.href = url; return window; } catch (e) {}
        }
        return originalOpen ? originalOpen.apply(window, arguments) : null;
    };
})();
"#;

/// Configures WebView2 remote debugging on ARC Circuit's isolated port (9425) before
/// WebView2 initializes so `deep_web_search` works out-of-the-box in shipped builds
/// without colliding with `arc-ide` (port 9422).
pub fn prepare_webview2_cdp_env() {
    #[cfg(target_os = "windows")]
    {
        let mut args = std::env::var("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS").unwrap_or_default();
        if !args.contains("--remote-debugging-port=") {
            if !args.is_empty() { args.push(' '); }
            args.push_str(&format!("--remote-debugging-port={}", DEFAULT_STUDIO_CDP_PORT));
        }
        if !args.contains("--remote-allow-origins=") {
            if !args.is_empty() { args.push(' '); }
            args.push_str("--remote-allow-origins=http://tauri.localhost,https://tauri.localhost,tauri://localhost,http://localhost:1425,http://127.0.0.1:1425");
        }
        if !args.contains("--enable-features=") {
            args.push_str(" --enable-features=SmoothScrolling --enable-viewport");
        }
        std::env::set_var("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS", args);
    }
}

/// Resolves the active CDP port from `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS` (if overridden)
/// or falls back to `DEFAULT_STUDIO_CDP_PORT` (9425).
fn resolve_active_cdp_port() -> u16 {
    if let Ok(args) = std::env::var("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS") {
        for token in args.split_whitespace() {
            if let Some(port_str) = token.strip_prefix("--remote-debugging-port=") {
                if let Ok(port) = port_str.trim().parse::<u16>() {
                    if port > 0 {
                        return port;
                    }
                }
            }
        }
    }
    DEFAULT_STUDIO_CDP_PORT
}

fn get_browser_profile_dir() -> PathBuf {
    let base = dirs::home_dir().unwrap_or_else(|| PathBuf::from("."));
    let profile_dir = base.join(".arc").join("circuit_browser_profile");
    let _ = std::fs::create_dir_all(&profile_dir);
    profile_dir
}

pub fn get_tab_label(tab_id: &str) -> String {
    let clean: String = tab_id
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '-'
            }
        })
        .collect();
    if clean.is_empty() {
        EMBEDDED_BROWSER_LABEL.to_string()
    } else {
        format!("arc-browser-{}", clean)
    }
}

fn is_allowed_browser_scheme(url: &Url) -> bool {
    matches!(url.scheme(), "http" | "https")
}

fn is_internal_app_url(url: &Url) -> bool {
    if url.scheme() == "tauri" || url.scheme() == "browser" {
        return true;
    }
    if let Some(host) = url.host_str() {
        let h = host.to_ascii_lowercase();
        if h == "tauri.localhost" || h.ends_with(".tauri.localhost") {
            return true;
        }
        if matches!(h.as_str(), "localhost" | "127.0.0.1" | "[::1]" | "::1")
            && matches!(url.port(), Some(1420) | Some(1425))
        {
            return true;
        }
    }
    false
}

fn default_home_url() -> Result<Url, String> {
    Url::parse("https://www.google.com").map_err(|e| e.to_string())
}

fn sanitize_target_url(raw: &str) -> Result<Url, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return default_home_url();
    }
    let lower = trimmed.to_ascii_lowercase();
    if lower.starts_with("browser:") || lower.starts_with("tauri:") || lower == "about:blank" {
        return default_home_url();
    }
    if lower.starts_with("javascript:")
        || lower.starts_with("data:")
        || lower.starts_with("file:")
        || lower.starts_with("vbscript:")
        || lower.starts_with("about:")
    {
        return Err(format!("Blocked unsafe URL scheme in embedded browser: {}", trimmed));
    }
    if !trimmed.starts_with("http://") && !trimmed.starts_with("https://") {
        if !trimmed.contains('.') || trimmed.contains(' ') {
            return Url::parse_with_params("https://www.google.com/search", &[("q", trimmed)])
                .map_err(|e| e.to_string());
        }
        let parsed = Url::parse(&format!("https://{}", trimmed)).map_err(|e| e.to_string())?;
        if is_internal_app_url(&parsed) {
            return default_home_url();
        }
        return Ok(parsed);
    }
    let parsed = Url::parse(trimmed).map_err(|e| format!("Invalid URL '{}': {}", trimmed, e))?;
    if !is_allowed_browser_scheme(&parsed) {
        return Err(format!("Blocked unsupported URL scheme '{}'", parsed.scheme()));
    }
    if is_internal_app_url(&parsed) {
        return default_home_url();
    }
    Ok(parsed)
}

#[tauri::command]
pub async fn embedded_browser_attach(
    app: AppHandle,
    tab_id: Option<String>,
    url: String,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
) -> Result<(), String> {
    let _guard = BROWSER_OP_LOCK.lock().await;
    let tid = tab_id.unwrap_or_else(|| "ai-worker".to_string());
    let label = get_tab_label(&tid);
    let parsed_url = sanitize_target_url(&url)?;
    let is_background = tid == "ai-worker";

    if let Some(webview) = app.get_webview(&label) {
        let should_renavigate = match webview.url() {
            Ok(cur) => cur.as_str() == "about:blank" || is_internal_app_url(&cur),
            Err(_) => true,
        };
        if should_renavigate {
            let _ = webview.navigate(parsed_url);
        }
        let _ = webview.set_position(LogicalPosition::new(x, y));
        let _ = webview.set_size(LogicalSize::new(width.max(1.0), height.max(1.0)));
        let _ = webview.show();
        if !is_background {
            let _ = webview.set_focus();
        }
        return Ok(());
    }

    let window = app
        .get_window("main")
        .ok_or_else(|| "Main window not found".to_string())?;
    let profile_dir = get_browser_profile_dir();

    let make_builder = |use_separate_profile: bool| {
        let app_handle = app.clone();
        let emitted_tab_id = tid.clone();
        let mut builder = WebviewBuilder::new(&label, WebviewUrl::External(parsed_url.clone()))
            .user_agent(CHROME_DESKTOP_UA)
            .initialization_script(LINK_INTERCEPT_SCRIPT)
            .on_navigation(move |nav_url| {
                if nav_url.as_str() == "about:blank" {
                    return true;
                }
                if !is_allowed_browser_scheme(&nav_url) || is_internal_app_url(&nav_url) {
                    return false;
                }
                let _ = app_handle.emit(
                    "embedded-browser-navigated",
                    serde_json::json!({
                        "tab_id": emitted_tab_id,
                        "url": nav_url.to_string()
                    }),
                );
                true
            });
        if use_separate_profile {
            builder = builder.data_directory(profile_dir.clone());
        }
        builder
    };

    // Background `ai-worker` shares the main WebView2 environment so it always binds the
    // exact same active CDP port without spawning a conflicting browser process.
    let child_webview = if is_background {
        window
            .add_child(
                make_builder(false),
                LogicalPosition::new(x, y),
                LogicalSize::new(width.max(1.0), height.max(1.0)),
            )
            .map_err(|err| format!("Failed to attach background research webview '{}': {}", label, err))?
    } else {
        match window.add_child(
            make_builder(true),
            LogicalPosition::new(x, y),
            LogicalSize::new(width.max(1.0), height.max(1.0)),
        ) {
            Ok(wv) => wv,
            Err(first_err) => window
                .add_child(
                    make_builder(false),
                    LogicalPosition::new(x, y),
                    LogicalSize::new(width.max(1.0), height.max(1.0)),
                )
                .map_err(|second_err| {
                    format!(
                        "Failed to attach child browser webview '{}': {} (fallback: {})",
                        label, first_err, second_err
                    )
                })?,
        }
    };

    let _ = child_webview.show();
    if !is_background {
        let _ = child_webview.set_focus();
    }
    Ok(())
}

#[tauri::command]
pub async fn embedded_browser_navigate(
    app: AppHandle,
    tab_id: Option<String>,
    url: String,
) -> Result<(), String> {
    let _guard = BROWSER_OP_LOCK.lock().await;
    let label = tab_id
        .as_deref()
        .map(get_tab_label)
        .unwrap_or_else(|| EMBEDDED_BROWSER_LABEL.to_string());
    let parsed_url = sanitize_target_url(&url)?;
    if let Some(webview) = app.get_webview(&label) {
        webview.navigate(parsed_url).map_err(|e| e.to_string())?;
        return Ok(());
    }
    Err(format!("Embedded browser webview '{}' not found", label))
}

#[tauri::command]
pub async fn embedded_browser_get_url(
    app: AppHandle,
    tab_id: Option<String>,
) -> Result<String, String> {
    let label = tab_id
        .as_deref()
        .map(get_tab_label)
        .unwrap_or_else(|| EMBEDDED_BROWSER_LABEL.to_string());
    if let Some(webview) = app.get_webview(&label) {
        let url = webview.url().map_err(|e| e.to_string())?;
        return Ok(url.to_string());
    }
    Err(format!("Embedded browser webview '{}' not found", label))
}

#[tauri::command]
pub async fn embedded_browser_eval(
    app: AppHandle,
    tab_id: Option<String>,
    script: String,
) -> Result<(), String> {
    let label = tab_id
        .as_deref()
        .map(get_tab_label)
        .unwrap_or_else(|| EMBEDDED_BROWSER_LABEL.to_string());
    if !label.starts_with("arc-browser-") && label != EMBEDDED_BROWSER_LABEL {
        return Err("Refusing eval against non-browser webview".to_string());
    }
    if let Some(webview) = app.get_webview(&label) {
        webview.eval(&script).map_err(|e| e.to_string())?;
        return Ok(());
    }
    Err(format!("Embedded browser webview '{}' not found", label))
}

#[tauri::command]
pub async fn embedded_browser_hide(app: AppHandle, tab_id: Option<String>) -> Result<(), String> {
    let _guard = BROWSER_OP_LOCK.lock().await;
    if let Some(tid) = tab_id {
        let label = get_tab_label(&tid);
        if let Some(webview) = app.get_webview(&label) {
            let _ = webview.hide();
            let _ = webview.set_position(LogicalPosition::new(-20000.0, -20000.0));
            let _ = webview.set_size(LogicalSize::new(1.0, 1.0));
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn embedded_browser_close(app: AppHandle, tab_id: Option<String>) -> Result<(), String> {
    let _guard = BROWSER_OP_LOCK.lock().await;
    if let Some(tid) = tab_id {
        let label = get_tab_label(&tid);
        if let Some(webview) = app.get_webview(&label) {
            let _ = webview.hide();
            let _ = webview.close();
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn embedded_browser_close_tab(app: AppHandle, tab_id: String) -> Result<(), String> {
    embedded_browser_close(app, Some(tab_id)).await
}

#[tauri::command]
pub async fn fetch_cdp_targets() -> Result<Vec<serde_json::Value>, String> {
    let port = resolve_active_cdp_port();
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_millis(1500))
        .build()
        .map_err(|e| e.to_string())?;

    let mut targets: Vec<serde_json::Value> = Vec::new();
    let mut seen_ids = HashSet::<String>::new();

    for endpoint in [
        format!("http://127.0.0.1:{}/json", port),
        format!("http://[::1]:{}/json", port),
    ] {
        if let Ok(resp) = client.get(&endpoint).send().await {
            if resp.status().is_success() {
                if let Ok(list) = resp.json::<Vec<serde_json::Value>>().await {
                    for item in list {
                        if let Some(key) = item.get("id").and_then(|v| v.as_str()) {
                            if !seen_ids.insert(key.to_string()) {
                                continue;
                            }
                        }
                        targets.push(item);
                    }
                }
            }
        }
    }

    Ok(targets)
}

#[derive(Serialize)]
pub struct PdfHeaderProbeResult {
    pub url: String,
    pub final_url: String,
    pub status: u16,
    pub content_type: String,
    pub content_disposition: String,
}

async fn probe_single_pdf(client: &reqwest::Client, url: String) -> PdfHeaderProbeResult {
    let parsed = match Url::parse(url.trim()) {
        Ok(u) if matches!(u.scheme(), "http" | "https") => u,
        _ => {
            return PdfHeaderProbeResult {
                url: url.clone(),
                final_url: url,
                status: 0,
                content_type: String::new(),
                content_disposition: String::new(),
            };
        }
    };
    let resp = match client.head(parsed.clone()).send().await {
        Ok(r) if r.status().as_u16() != 405 && r.status().as_u16() != 501 => Ok(r),
        _ => client
            .get(parsed)
            .header("Range", "bytes=0-511")
            .send()
            .await,
    };
    match resp {
        Ok(r) => {
            let status = r.status().as_u16();
            let final_url = r.url().to_string();
            let content_type = r
                .headers()
                .get(reqwest::header::CONTENT_TYPE)
                .and_then(|v| v.to_str().ok())
                .unwrap_or("")
                .to_string();
            let content_disposition = r
                .headers()
                .get(reqwest::header::CONTENT_DISPOSITION)
                .and_then(|v| v.to_str().ok())
                .unwrap_or("")
                .to_string();
            PdfHeaderProbeResult {
                url,
                final_url,
                status,
                content_type,
                content_disposition,
            }
        }
        Err(_) => PdfHeaderProbeResult {
            url: url.clone(),
            final_url: url,
            status: 0,
            content_type: String::new(),
            content_disposition: String::new(),
        },
    }
}

#[tauri::command]
pub async fn probe_pdf_headers(urls: Vec<String>) -> Result<Vec<PdfHeaderProbeResult>, String> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_millis(2500))
        .user_agent(CHROME_DESKTOP_UA)
        .build()
        .map_err(|e| e.to_string())?;
    let futs = urls
        .into_iter()
        .take(15)
        .map(|u| probe_single_pdf(&client, u));
    Ok(join_all(futs).await)
}

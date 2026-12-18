//! Native Windows WebView2 viewport screenshot capture for ARC Circuit.
//! Powers Pico's `ecad_snip_view` and `snip_ui` visual inspection of Schematic,
//! 2D PCB, and 3D WebGL PCB views without external screenshot binaries.

use serde::Deserialize;

#[derive(Deserialize)]
pub struct ViewportClip {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    scale: f64,
}

#[tauri::command]
pub async fn capture_ide_viewport(
    webview: tauri::Webview,
    clip: ViewportClip,
    format: String,
    quality: u8,
) -> Result<String, String> {
    if webview.label() != "main" {
        return Err("Viewport capture is limited to the ARC Circuit main renderer.".into());
    }
    if !matches!(format.as_str(), "png" | "jpeg" | "webp")
        || quality > 100
        || ![clip.x, clip.y, clip.width, clip.height, clip.scale]
            .iter()
            .all(|value| value.is_finite())
        || clip.x < 0.0
        || clip.y < 0.0
        || clip.width < 1.0
        || clip.height < 1.0
        || clip.x + clip.width > 16_384.0
        || clip.y + clip.height > 16_384.0
        || !(0.01..=1.0).contains(&clip.scale)
        || clip.width * clip.height * clip.scale * clip.scale > 8_000_000.0
    {
        return Err("Invalid viewport capture region or format.".into());
    }

    #[cfg(target_os = "windows")]
    {
        use serde_json::{json, Value};
        use std::time::Duration;
        use webview2_com::{CallDevToolsProtocolMethodCompletedHandler, CoTaskMemPWSTR};

        let mut params = json!({
            "format": format,
            "captureBeyondViewport": false,
            "clip": {
                "x": clip.x,
                "y": clip.y,
                "width": clip.width,
                "height": clip.height,
                "scale": clip.scale,
            }
        });
        if format != "png" {
            params["quality"] = json!(quality);
        }
        let params = params.to_string();
        let (send, receive) = tokio::sync::oneshot::channel::<Result<String, String>>();
        webview
            .with_webview(move |platform| unsafe {
                let Ok(core_wv) = platform.controller().CoreWebView2() else {
                    let _ = send.send(Err("WebView2 is unavailable.".into()));
                    return;
                };
                let handler = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(
                    move |result, payload| {
                        let data = result.map_err(|err| err.to_string()).and_then(|_| {
                            let payload: Value =
                                serde_json::from_str(&payload).map_err(|err| err.to_string())?;
                            payload
                                .get("data")
                                .and_then(Value::as_str)
                                .filter(|data| !data.is_empty())
                                .map(str::to_owned)
                                .ok_or_else(|| "WebView2 returned no screenshot.".into())
                        });
                        let _ = send.send(data);
                        Ok(())
                    },
                ));
                let method = CoTaskMemPWSTR::from("Page.captureScreenshot");
                let params_w = CoTaskMemPWSTR::from(params.as_str());
                let _ = core_wv.CallDevToolsProtocolMethod(
                    *method.as_ref().as_pcwstr(),
                    *params_w.as_ref().as_pcwstr(),
                    &handler,
                );
            })
            .map_err(|err| err.to_string())?;
        tokio::time::timeout(Duration::from_secs(4), receive)
            .await
            .map_err(|_| "Viewport capture timed out.".to_string())?
            .map_err(|_| "Viewport capture could not start.".to_string())?
    }

    #[cfg(not(target_os = "windows"))]
    Err("Native viewport capture is unavailable on this platform.".into())
}

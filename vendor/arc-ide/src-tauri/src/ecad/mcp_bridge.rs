//! Synchronizes `~/.arc/mcp.json` and prepares the native `arc-kicad-mcp` environment.

use super::install::{detect_kicad_installations, resolve_arc_kicad_mcp_bin};
use dirs::home_dir;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;

const PCBNEW_WORKER_PY: &str = include_str!("../../resources/ecad/pcbnew_worker.py");
const ECAD_PY_RESOURCES: &[(&str, &str)] = &[
    ("pcbnew_worker.py", PCBNEW_WORKER_PY),
    ("pcbnew_interop.py", include_str!("../../resources/ecad/pcbnew_interop.py")),
    ("pcbnew_layout_helpers.py", include_str!("../../resources/ecad/pcbnew_layout_helpers.py")),
    ("pcbnew_text_and_align.py", include_str!("../../resources/ecad/pcbnew_text_and_align.py")),
    ("kicad_pcb_ast.py", include_str!("../../resources/ecad/kicad_pcb_ast.py")),
];

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct KiCadMcpEnvSpec {
    pub command: String,
    pub args: Vec<String>,
    pub env: HashMap<String, String>,
    pub mcp_json_updated: bool,
}

/// Ensures `~/.arc/ecad/pcbnew_worker.py` matches the built-in resource and updates `"kicad"` in `~/.arc/mcp.json`.
pub fn prepare_kicad_mcp_env() -> Result<KiCadMcpEnvSpec, String> {
    let home = home_dir().ok_or("Could not locate user home directory")?;
    let ecad_dir = home.join(".arc").join("ecad");
    fs::create_dir_all(&ecad_dir).map_err(|e| e.to_string())?;

    for (filename, content) in ECAD_PY_RESOURCES {
        let dest_path = ecad_dir.join(filename);
        let needs_write = fs::read_to_string(&dest_path)
            .map(|cur| cur != *content)
            .unwrap_or(true);
        if needs_write {
            fs::write(&dest_path, content)
                .map_err(|e| format!("Failed writing {}: {}", filename, e))?;
        }
    }
    let worker_path = ecad_dir.join("pcbnew_worker.py");

    let mcp_bin = resolve_arc_kicad_mcp_bin()
        .ok_or("arc-kicad-mcp binary was not found beside application executable")?;

    let install = detect_kicad_installations().into_iter().next();
    let mut env = HashMap::new();
    env.insert(
        "ARC_PCBNEW_WORKER".to_string(),
        worker_path.to_string_lossy().to_string(),
    );
    env.insert(
        "PYTHONPATH".to_string(),
        ecad_dir.to_string_lossy().to_string(),
    );

    if let Some(ref k) = install {
        env.insert("KICAD_CLI_PATH".to_string(), k.kicad_cli_path.clone());
        if let Some(ref py) = k.python_path {
            env.insert("KICAD_PYTHON_PATH".to_string(), py.clone());
        }
        if let Some(ref sym) = k.symbols_dir {
            env.insert("KICAD_SYMBOLS_DIR".to_string(), sym.clone());
        }
        if let Some(ref fp) = k.footprints_dir {
            env.insert("KICAD_FOOTPRINTS_DIR".to_string(), fp.clone());
        }
    }

    let command = mcp_bin.to_string_lossy().to_string();
    let args: Vec<String> = Vec::new();
    let mcp_json_updated = upsert_arc_mcp_json(&home, &command, &args, &env)?;

    Ok(KiCadMcpEnvSpec {
        command,
        args,
        env,
        mcp_json_updated,
    })
}

fn upsert_arc_mcp_json(
    home: &PathBuf,
    command: &str,
    args: &[String],
    env: &HashMap<String, String>,
) -> Result<bool, String> {
    let arc_dir = home.join(".arc");
    fs::create_dir_all(&arc_dir).map_err(|e| e.to_string())?;
    let mcp_path = arc_dir.join("mcp.json");

    let mut root: Value = if mcp_path.is_file() {
        fs::read_to_string(&mcp_path)
            .ok()
            .and_then(|s| serde_json::from_str::<Value>(&s).ok())
            .unwrap_or_else(|| json!({ "mcpServers": {} }))
    } else {
        json!({ "mcpServers": {} })
    };

    if root.get("mcpServers").and_then(|v| v.as_object()).is_none() {
        root["mcpServers"] = json!({});
    }

    let kicad_entry = json!({
        "type": "stdio",
        "command": command,
        "args": args,
        "env": env,
        "enabled": true,
        "description": "ARC IDE native KiCad MCP server (kicad-cli + S-expr AST + bundled pcbnew)"
    });

    root["mcpServers"]["kicad"] = kicad_entry;

    let tmp_path = arc_dir.join("mcp.json.partial");
    let pretty = serde_json::to_string_pretty(&root).map_err(|e| e.to_string())?;
    fs::write(&tmp_path, pretty).map_err(|e| e.to_string())?;
    fs::rename(&tmp_path, &mcp_path).map_err(|e| e.to_string())?;
    Ok(true)
}

//! Cached per-model KiCad GLB harvester for sub-second PCB 3D assembly.
//!
//! Each unique `(3D model path, offset, scale, rotate)` is tessellated ONCE via
//! `kicad-cli pcb export glb --subst-models` (4x parallel on cold cache) into
//! `~/.arc/cache/ecad/model_glb_v1/<hash>.glb` and instanced across all matching footprints.

use super::render_glb_binary::{parse_single_model_glb_checked, GlbWriter, ParsedModelAsset};
use crate::pcb::sexpr::SExprNode;
use dirs::home_dir;
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use tokio::sync::Semaphore;

#[derive(Debug, Clone)]
pub struct FootprintModelSpec {
    pub resolved_path: String,
    pub offset: [f64; 3],
    pub scale: [f64; 3],
    pub rotate: [f64; 3],
    pub cache_key: String,
}

#[derive(Debug, Clone)]
pub struct FootprintInstance {
    pub ref_des: String,
    pub layer: String,
    pub x_mm: f64,
    pub y_mm: f64,
    pub rot_ccw_deg: f64,
    pub models: Vec<FootprintModelSpec>,
}

fn parse_xyz(node: Option<&SExprNode>, def: [f64; 3]) -> [f64; 3] {
    let Some(xyz) = node.and_then(|n| n.find_child("xyz")) else {
        return def;
    };
    let c = xyz.children();
    if c.len() >= 4 {
        [
            c[1].as_f64().unwrap_or(def[0]),
            c[2].as_f64().unwrap_or(def[1]),
            c[3].as_f64().unwrap_or(def[2]),
        ]
    } else {
        def
    }
}

pub fn resolve_model_path(raw: &str, models_dir: &Path, pcb_dir: Option<&Path>) -> String {
    let mut s = raw.trim().to_string();
    for var in ["${KICAD9_3DMODEL_DIR}", "${KICAD8_3DMODEL_DIR}", "${KICAD7_3DMODEL_DIR}", "${KISYS3DMOD}", "${KICAD_3DMODELS_DIR}"] {
        if let Some(rest) = s.strip_prefix(var) {
            let trimmed = rest.trim_start_matches(['/', '\\']);
            let cand = models_dir.join(trimmed);
            if cand.is_file() {
                return cand.to_string_lossy().to_string();
            }
            s = cand.to_string_lossy().to_string();
            break;
        }
    }
    if let Some(rest) = s.strip_prefix("${KIPRJMOD}") {
        if let Some(dir) = pcb_dir {
            let trimmed = rest.trim_start_matches(['/', '\\']);
            return dir.join(trimmed).to_string_lossy().to_string();
        }
    }
    if !Path::new(&s).is_file() && s.to_ascii_lowercase().ends_with(".wrl") {
        let step_cand = Path::new(&s).with_extension("step");
        if step_cand.is_file() {
            return step_cand.to_string_lossy().to_string();
        }
    }
    s
}

pub fn extract_footprint_instances(ast: &SExprNode, pcb_dir: Option<&Path>) -> Vec<FootprintInstance> {
    let models_dir = super::cdn_libs::resolve_3dmodels_dir_with_cdn();
    let mut out = Vec::new();
    for fp in ast.find_children("footprint").chain(ast.find_children("module")) {
        let mut ref_des = String::new();
        for p in fp.find_children("property") {
            let c = p.children();
            if c.len() >= 3 && c[1].as_str() == Some("Reference") {
                if let Some(v) = c[2].as_str() {
                    ref_des = v.trim().to_string();
                }
            }
        }
        if ref_des.is_empty() {
            for t in fp.find_children("fp_text") {
                let c = t.children();
                if c.len() >= 3 && c[1].as_str() == Some("reference") {
                    if let Some(v) = c[2].as_str() {
                        ref_des = v.trim().to_string();
                    }
                }
            }
        }
        let layer = fp
            .find_child("layer")
            .and_then(|l| l.children().get(1))
            .and_then(|v| v.as_str())
            .unwrap_or("F.Cu")
            .to_string();
        let (x_mm, y_mm, rot_ccw_deg) = fp
            .find_child("at")
            .map(|at| {
                let c = at.children();
                (
                    c.get(1).and_then(|v| v.as_f64()).unwrap_or(0.0),
                    c.get(2).and_then(|v| v.as_f64()).unwrap_or(0.0),
                    c.get(3).and_then(|v| v.as_f64()).unwrap_or(0.0),
                )
            })
            .unwrap_or((0.0, 0.0, 0.0));

        let mut models = Vec::new();
        for m in fp.find_children("model") {
            let hidden = m.children().iter().any(|c| {
                c.as_str() == Some("hide")
                    || (c.tag_name() == Some("hide") && c.children().get(1).and_then(|v| v.as_str()) != Some("no"))
            });
            if hidden {
                continue;
            }
            let Some(raw_path) = m.children().get(1).and_then(|v| v.as_str()).map(|s| s.trim().to_string()) else {
                continue;
            };
            if raw_path.is_empty() {
                continue;
            }
            let resolved_path = resolve_model_path(&raw_path, &models_dir, pcb_dir);
            let offset = parse_xyz(m.find_child("offset"), [0.0, 0.0, 0.0]);
            let scale = parse_xyz(m.find_child("scale"), [1.0, 1.0, 1.0]);
            let rotate = parse_xyz(m.find_child("rotate"), [0.0, 0.0, 0.0]);
            let key_input = format!(
                "{}|{:.4},{:.4},{:.4}|{:.4},{:.4},{:.4}|{:.4},{:.4},{:.4}",
                resolved_path, offset[0], offset[1], offset[2], scale[0], scale[1], scale[2], rotate[0], rotate[1], rotate[2]
            );
            let mut hasher = Sha256::new();
            hasher.update(key_input.as_bytes());
            let cache_key = hex::encode(hasher.finalize())[..16].to_string();
            models.push(FootprintModelSpec {
                resolved_path,
                offset,
                scale,
                rotate,
                cache_key,
            });
        }
        out.push(FootprintInstance {
            ref_des,
            layer,
            x_mm,
            y_mm,
            rot_ccw_deg,
            models,
        });
    }
    out
}

pub fn model_cache_dir() -> Result<PathBuf, String> {
    let home = home_dir().ok_or("Could not locate user home directory")?;
    let dir = home.join(".arc").join("cache").join("ecad").join("model_glb_v1");
    fs::create_dir_all(&dir).map_err(|e| format!("Failed creating model_glb_v1 dir: {e}"))?;
    Ok(dir)
}

pub async fn load_or_build_model_assets(
    cli_path: &str,
    instances: &[FootprintInstance],
) -> Result<HashMap<String, ParsedModelAsset>, String> {
    let cache_dir = model_cache_dir()?;
    let mut unique_specs: HashMap<String, FootprintModelSpec> = HashMap::new();
    for inst in instances {
        for m in &inst.models {
            unique_specs.entry(m.cache_key.clone()).or_insert_with(|| m.clone());
        }
    }

    let mut misses = Vec::new();
    let mut assets: HashMap<String, ParsedModelAsset> = HashMap::new();
    for (key, spec) in &unique_specs {
        let glb_path = cache_dir.join(format!("{key}.glb"));
        let valid_cached = if glb_path.is_file() && glb_path.metadata().map(|m| m.len() > 256).unwrap_or(false) {
            fs::read(&glb_path)
                .ok()
                .and_then(|b| parse_single_model_glb_checked(&b, Some(key)).ok())
                .filter(|p| !p.primitives.is_empty())
        } else {
            None
        };
        if let Some(parsed) = valid_cached {
            assets.insert(key.clone(), parsed);
        } else {
            if glb_path.is_file() {
                let _ = fs::remove_file(&glb_path);
            }
            misses.push(spec.clone());
        }
    }

    if !misses.is_empty() {
        let has_cli = !cli_path.trim().is_empty() && Path::new(cli_path).is_file();
        let sem = Arc::new(Semaphore::new(4));
        let mut handles = Vec::with_capacity(misses.len());
        let tmp_root = cache_dir.join("_tmp");
        let _ = fs::create_dir_all(&tmp_root);
        for spec in misses {
            let sem_c = Arc::clone(&sem);
            let cli = cli_path.to_string();
            let cdir = cache_dir.clone();
            let troot = tmp_root.clone();
            handles.push(tokio::spawn(async move {
                let _permit = sem_c.acquire().await.ok()?;
                let out_glb = cdir.join(format!("{}.glb", spec.cache_key));
                let mut parsed_opt: Option<ParsedModelAsset> = None;

                if has_cli {
                    // Isolate every parallel kicad-cli export in its own working directory so concurrent
                    // OpenCASCADE/KiCad temp artifacts can never cross-contaminate another model key.
                    let job_dir = troot.join(&spec.cache_key);
                    let _ = fs::create_dir_all(&job_dir);
                    let tmp_pcb = job_dir.join(format!("{}.kicad_pcb", spec.cache_key));
                    let tmp_glb = job_dir.join(format!("{}.partial.glb", spec.cache_key));
                    let escaped_path = spec.resolved_path.replace('\\', "/").replace('"', "\\\"");
                    let pcb_src = format!(
                        "(kicad_pcb (version 20240108) (generator \"arc\") (general (thickness 1.6))\n\
                         (layers (0 \"F.Cu\" signal) (31 \"B.Cu\" signal) (44 \"Edge.Cuts\" user))\n\
                         (footprint \"Arc:CacheModel\" (layer \"F.Cu\") (at 0 0 0)\n\
                           (property \"Reference\" \"M1\")\n\
                           (model \"{escaped_path}\" (offset (xyz {:.4} {:.4} {:.4})) (scale (xyz {:.4} {:.4} {:.4})) (rotate (xyz {:.4} {:.4} {:.4})))\n\
                         )\n\
                         (gr_rect (start -10 -10) (end 10 10) (layer \"Edge.Cuts\"))\n)",
                        spec.offset[0], spec.offset[1], spec.offset[2],
                        spec.scale[0], spec.scale[1], spec.scale[2],
                        spec.rotate[0], spec.rotate[1], spec.rotate[2],
                    );
                    if fs::write(&tmp_pcb, pcb_src).is_ok() {
                        let tmp_glb_str = tmp_glb.to_string_lossy().into_owned();
                        let tmp_pcb_str = tmp_pcb.to_string_lossy().into_owned();
                        let args = ["pcb", "export", "glb", "--subst-models", "--output", &tmp_glb_str, &tmp_pcb_str];
                        if let Ok(res) = super::cli::run_kicad_cli(&cli, &args, Some(&job_dir), 45).await {
                            if res.exit_code == 0 && tmp_glb.is_file() {
                                if let Some(parsed) = fs::read(&tmp_glb)
                                    .ok()
                                    .and_then(|b| parse_single_model_glb_checked(&b, Some(&spec.cache_key)).ok())
                                {
                                    let _ = fs::rename(&tmp_glb, &out_glb).or_else(|_| {
                                        fs::copy(&tmp_glb, &out_glb)?;
                                        let _ = fs::remove_file(&tmp_glb);
                                        Ok::<_, std::io::Error>(())
                                    });
                                    parsed_opt = Some(parsed);
                                }
                            }
                        }
                    }
                    let _ = fs::remove_file(&tmp_pcb);
                    let _ = fs::remove_file(&tmp_glb);
                    let _ = fs::remove_dir_all(&job_dir);
                }

                // Pure-Rust standalone path (when kicad-cli is absent or failed):
                // Load local/CDN `.wrl` (VRML 2.0) 3D model directly and persist into `model_glb_v1`.
                if parsed_opt.is_none() {
                    if let Some(wrl_path) = super::cdn_libs::ensure_wrl_sibling_from_cdn(&spec.resolved_path).await {
                        if let Ok(parsed) = super::render_wrl_parser::parse_wrl_to_model_asset(
                            &wrl_path,
                            spec.offset,
                            spec.scale,
                            spec.rotate,
                        ) {
                            let mut writer = GlbWriter::default();
                            writer.nodes.push(serde_json::json!({ "name": "root", "children": [] }));
                            let mi = writer.add_mesh_from_primitives(&spec.cache_key, &parsed.primitives);
                            let ni = writer.nodes.len();
                            writer.nodes.push(serde_json::json!({ "name": "M1", "mesh": mi }));
                            let _ = writer.write_glb_atomic(&out_glb, &[ni]);
                            parsed_opt = Some(parsed);
                        }
                    }
                }

                parsed_opt.map(|p| (spec.cache_key, p))
            }));
        }
        for h in handles {
            if let Ok(Some((key, parsed))) = h.await {
                if !parsed.primitives.is_empty() {
                    assets.insert(key, parsed);
                }
            }
        }
    }

    Ok(assets)
}

//! Deterministic SHA-256 cache for rendered SVG, GLB, Netlist, and ERC/DRC artifacts.

use dirs::home_dir;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fs;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CacheLookup {
    pub hit: bool,
    pub revision_hash: String,
    pub cache_dir: PathBuf,
    pub artifacts: Vec<String>,
}

/// Returns the canonical root cache directory (`~/.arc/cache/ecad/<project_slug>`).
pub fn project_cache_dir(project_root: &Path) -> Result<PathBuf, String> {
    let home = home_dir().ok_or("Could not locate user home directory")?;
    let mut hasher = Sha256::new();
    hasher.update(project_root.to_string_lossy().as_bytes());
    let digest = hex::encode(hasher.finalize());
    let folder_name = project_root
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("project")
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '_' })
        .collect::<String>();
    let slug = format!("{}_{}", folder_name, &digest[..10]);
    let dir = home.join(".arc").join("cache").join("ecad").join(slug);
    fs::create_dir_all(&dir).map_err(|e| format!("Failed creating ECAD cache dir: {}", e))?;
    Ok(dir)
}

/// Computes a deterministic revision hash over input files, KiCad version, export kind, and option tags.
pub fn compute_revision_hash(
    input_files: &[PathBuf],
    kicad_version: &str,
    export_kind: &str,
    options_key: &str,
) -> String {
    let mut hasher = Sha256::new();
    hasher.update(kicad_version.as_bytes());
    hasher.update(b"|");
    hasher.update(export_kind.as_bytes());
    hasher.update(b"|");
    hasher.update(options_key.as_bytes());
    hasher.update(b"|");

    let mut sorted = input_files.to_vec();
    sorted.sort();
    for path in sorted {
        hasher.update(path.to_string_lossy().as_bytes());
        hasher.update(b":");
        if let Ok(bytes) = fs::read(&path) {
            hasher.update(&bytes);
        }
        hasher.update(b";");
    }
    hex::encode(hasher.finalize())
}

/// Checks if a manifest file for `revision_hash` exists and every referenced artifact still exists on disk.
pub fn check_cached_artifacts(
    project_root: &Path,
    export_kind: &str,
    revision_hash: &str,
) -> Result<CacheLookup, String> {
    let base = project_cache_dir(project_root)?;
    let kind_dir = base.join(export_kind).join(&revision_hash[..16]);
    let manifest_path = kind_dir.join("manifest.json");

    if manifest_path.is_file() {
        if let Ok(raw) = fs::read_to_string(&manifest_path) {
            if let Ok(artifacts) = serde_json::from_str::<Vec<String>>(&raw) {
                if !artifacts.is_empty() && artifacts.iter().all(|p| Path::new(p).is_file()) {
                    return Ok(CacheLookup {
                        hit: true,
                        revision_hash: revision_hash.to_string(),
                        cache_dir: kind_dir,
                        artifacts,
                    });
                }
            }
        }
    }

    fs::create_dir_all(&kind_dir).map_err(|e| format!("Failed creating cache bucket: {}", e))?;
    Ok(CacheLookup {
        hit: false,
        revision_hash: revision_hash.to_string(),
        cache_dir: kind_dir,
        artifacts: Vec::new(),
    })
}

/// Atomically records the generated artifact paths inside `manifest.json`.
pub fn write_manifest(cache_dir: &Path, artifacts: &[String]) -> Result<(), String> {
    let manifest_path = cache_dir.join("manifest.json");
    let tmp_path = cache_dir.join("manifest.json.partial");
    let json = serde_json::to_string_pretty(artifacts)
        .map_err(|e| format!("Failed serializing cache manifest: {}", e))?;
    fs::write(&tmp_path, json).map_err(|e| format!("Failed writing cache manifest temp: {}", e))?;
    fs::rename(&tmp_path, &manifest_path)
        .map_err(|e| format!("Failed committing cache manifest: {}", e))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use tempfile::NamedTempFile;

    #[test]
    fn hash_changes_when_content_or_options_change() {
        let mut tmp = NamedTempFile::new().unwrap();
        writeln!(tmp, "(kicad_sch (version 20250114))").unwrap();
        let h1 = compute_revision_hash(&[tmp.path().to_path_buf()], "9.0.2", "sch_svg", "default");
        let h2 = compute_revision_hash(&[tmp.path().to_path_buf()], "9.0.2", "sch_svg", "no_sheet");
        assert_ne!(h1, h2);

        writeln!(tmp, "(text \"hello\")").unwrap();
        let h3 = compute_revision_hash(&[tmp.path().to_path_buf()], "9.0.2", "sch_svg", "default");
        assert_ne!(h1, h3);
    }
}

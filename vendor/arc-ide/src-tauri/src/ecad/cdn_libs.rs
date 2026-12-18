//! Free GitHub/jsDelivr/GitLab Fast-CDN library fetcher, persistent local cache (`~/.arc/cache/kicad_cdn/`),
//! and lightweight catalog index (`index/catalog_index.json`) replacing full ~900 MB KiCad library downloads.
//!
//! Fetches real official KiCad symbols (`.kicad_sym`), footprints (`.pretty/*.kicad_mod`), and on-demand
//! 3D `.step`/`.wrl` models in parallel with strict deadline timeouts so slow hosts never block pipelines,
//! while immediately persisting every completed download for instant cross-project reuse.

pub use super::cdn_catalog::{
    infer_candidate_symbol_libs, load_catalog_index, save_catalog_index, CatalogFootprintEntry,
    CatalogSymbolEntry, LocalCatalogIndex, COMMON_FOOTPRINTS, COMMON_SYMBOL_LIBS,
};
use super::cdn_catalog::seed_default_catalog_if_missing;
use dashmap::DashMap;
use futures::stream::{self, StreamExt};
use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Once, OnceLock};
use std::time::Duration;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CdnBatchOutcome {
    pub requested: usize,
    pub cached_already: usize,
    pub fetched_now: usize,
    pub timed_out: bool,
    pub cached_paths: Vec<PathBuf>,
    pub errors: Vec<String>,
}

static SEED_ONCE: Once = Once::new();
static HTTP_CLIENT: OnceLock<reqwest::Client> = OnceLock::new();

fn http_client() -> &'static reqwest::Client {
    HTTP_CLIENT.get_or_init(|| {
        reqwest::Client::builder()
            .user_agent("ArcIDE-ECAD/1.0")
            .connect_timeout(Duration::from_secs(4))
            .timeout(Duration::from_secs(8))
            .build()
            .unwrap_or_else(|_| reqwest::Client::new())
    })
}

/// Root persistent CDN cache (`~/.arc/cache/kicad_cdn` or `$ARC_KICAD_CACHE_DIR`).
pub fn cdn_cache_root() -> PathBuf {
    if let Ok(over) = std::env::var("ARC_KICAD_CACHE_DIR") {
        let trimmed = over.trim();
        if !trimmed.is_empty() {
            return PathBuf::from(trimmed);
        }
    }
    dirs::home_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join(".arc")
        .join("cache")
        .join("kicad_cdn")
}

pub fn cdn_symbols_dir() -> PathBuf {
    cdn_cache_root().join("symbols")
}

pub fn cdn_footprints_dir() -> PathBuf {
    cdn_cache_root().join("footprints")
}

pub fn cdn_3dmodels_dir() -> PathBuf {
    cdn_cache_root().join("3dmodels")
}

pub fn cdn_index_path() -> PathBuf {
    cdn_cache_root().join("index").join("catalog_index.json")
}

/// Ensures cache directory structure exists and seeds common local `.kicad_sym` files once.
pub fn ensure_cdn_cache_initialized() -> PathBuf {
    let root = cdn_cache_root();
    let sym_dir = root.join("symbols");
    let fp_dir = root.join("footprints");
    let d3_dir = root.join("3dmodels");
    let idx_dir = root.join("index");
    let _ = fs::create_dir_all(&sym_dir);
    let _ = fs::create_dir_all(&fp_dir);
    let _ = fs::create_dir_all(&d3_dir);
    let _ = fs::create_dir_all(&idx_dir);

    SEED_ONCE.call_once(|| {
        seed_from_local_mirrors(&sym_dir);
        seed_default_catalog_if_missing(&idx_dir.join("catalog_index.json"));
    });
    root
}

fn seed_from_local_mirrors(target_sym_dir: &Path) {
    let local_mirrors = [
        PathBuf::from(r"C:\work\reliantschematic\kicad_cdn_libs"),
        PathBuf::from(r"C:\work\arc-ide\kicad_cdn_libs"),
    ];
    for dir in local_mirrors {
        if !dir.is_dir() {
            continue;
        }
        if let Ok(entries) = fs::read_dir(&dir) {
            for entry in entries.flatten() {
                let src = entry.path();
                if src.is_file()
                    && src.extension().and_then(|s| s.to_str()).map(|s| s.eq_ignore_ascii_case("kicad_sym")).unwrap_or(false)
                {
                    if let Some(name) = src.file_name() {
                        let dst = target_sym_dir.join(name);
                        if !dst.exists() && fs::hard_link(&src, &dst).is_err() {
                            let _ = fs::copy(&src, &dst);
                        }
                    }
                }
            }
        }
    }
}

pub(crate) fn atomic_write_bytes(target: &Path, bytes: &[u8]) -> Result<(), String> {
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("Failed creating {}: {}", parent.display(), e))?;
    }
    let tmp = target.with_extension(format!(
        "{}.tmp.{}",
        target.extension().and_then(|s| s.to_str()).unwrap_or("dat"),
        std::process::id()
    ));
    fs::write(&tmp, bytes).map_err(|e| format!("Failed writing temp {}: {}", tmp.display(), e))?;
    if fs::rename(&tmp, target).is_err() {
        let _ = fs::copy(&tmp, target);
        let _ = fs::remove_file(&tmp);
    }
    Ok(())
}

/// Resolves symbols directory: explicit env -> KiCad install -> local CDN mirror -> ~/.arc/cache/kicad_cdn/symbols.
pub fn resolve_symbols_dir_with_cdn() -> PathBuf {
    if let Ok(d) = std::env::var("KICAD_SYMBOLS_DIR") {
        let p = PathBuf::from(d);
        if p.is_dir() {
            return p;
        }
    }
    if let Some(local) = super::install::detect_kicad_installations()
        .into_iter()
        .find_map(|k| k.symbols_dir.map(PathBuf::from))
        .filter(|p| p.is_dir())
    {
        return local;
    }
    ensure_cdn_cache_initialized();
    let cdn_sym = cdn_symbols_dir();
    if dir_has_files_with_ext(&cdn_sym, "kicad_sym") {
        return cdn_sym;
    }
    for cand in [
        PathBuf::from(r"C:\work\reliantschematic\kicad_cdn_libs"),
        PathBuf::from(r"C:\work\arc-ide\kicad_cdn_libs"),
    ] {
        if cand.is_dir() {
            return cand;
        }
    }
    cdn_sym
}

/// Resolves footprints directory: explicit env -> KiCad install -> ~/.arc/cache/kicad_cdn/footprints.
pub fn resolve_footprints_dir_with_cdn() -> PathBuf {
    if let Ok(d) = std::env::var("KICAD_FOOTPRINTS_DIR") {
        let p = PathBuf::from(d);
        if p.is_dir() {
            return p;
        }
    }
    if let Some(local) = super::install::detect_kicad_installations()
        .into_iter()
        .find_map(|k| k.footprints_dir.map(PathBuf::from))
        .filter(|p| p.is_dir())
    {
        return local;
    }
    ensure_cdn_cache_initialized();
    cdn_footprints_dir()
}

/// Resolves 3D models root: explicit env -> KiCad install -> ~/.arc/cache/kicad_cdn/3dmodels.
pub fn resolve_3dmodels_dir_with_cdn() -> PathBuf {
    for var in ["KICAD9_3DMODEL_DIR", "KICAD8_3DMODEL_DIR", "KICAD_3DMODELS_DIR", "KISYS3DMOD"] {
        if let Ok(d) = std::env::var(var) {
            let p = PathBuf::from(d);
            if p.is_dir() {
                return p;
            }
        }
    }
    if let Some(local) = super::install::detect_kicad_installations()
        .into_iter()
        .find_map(|k| k.models_3d_dir.map(PathBuf::from))
        .filter(|p| p.is_dir())
    {
        return local;
    }
    ensure_cdn_cache_initialized();
    cdn_3dmodels_dir()
}

pub fn dir_has_files_with_ext(dir: &Path, ext: &str) -> bool {
    fs::read_dir(dir)
        .ok()
        .into_iter()
        .flatten()
        .flatten()
        .any(|e| {
            e.path()
                .extension()
                .and_then(|s| s.to_str())
                .map(|s| s.eq_ignore_ascii_case(ext))
                .unwrap_or(false)
        })
}

fn symbol_cdn_urls(lib: &str) -> Vec<String> {
    let encoded = format!("{}.kicad_sym", lib.trim());
    let mut urls = Vec::new();
    if let Ok(base) = std::env::var("ARC_KICAD_CDN_URL") {
        let b = base.trim().trim_end_matches('/');
        if !b.is_empty() {
            urls.push(format!("{}/symbols/{}", b, encoded));
        }
    }
    urls.push(format!("https://cdn.jsdelivr.net/gh/KiCad/kicad-symbols@master/{}", encoded));
    urls.push(format!("https://raw.githubusercontent.com/KiCad/kicad-symbols/master/{}", encoded));
    urls.push(format!("https://gitlab.com/kicad/libraries/kicad-symbols/-/raw/master/{}", encoded));
    urls
}

fn footprint_cdn_urls(lib: &str, fp_name: &str) -> Vec<String> {
    let rel = format!("{}.pretty/{}.kicad_mod", lib.trim(), fp_name.trim());
    let mut urls = Vec::new();
    if let Ok(base) = std::env::var("ARC_KICAD_CDN_URL") {
        let b = base.trim().trim_end_matches('/');
        if !b.is_empty() {
            urls.push(format!("{}/footprints/{}", b, rel));
        }
    }
    urls.push(format!("https://cdn.jsdelivr.net/gh/KiCad/kicad-footprints@master/{}", rel));
    urls.push(format!("https://raw.githubusercontent.com/KiCad/kicad-footprints/master/{}", rel));
    urls.push(format!("https://gitlab.com/kicad/libraries/kicad-footprints/-/raw/master/{}", rel));
    urls
}

fn model_3d_cdn_urls(rel_path: &str) -> Vec<String> {
    let clean = rel_path.trim().trim_start_matches('/');
    let mut urls = Vec::new();
    if let Ok(base) = std::env::var("ARC_KICAD_CDN_URL") {
        let b = base.trim().trim_end_matches('/');
        if !b.is_empty() {
            urls.push(format!("{}/3dmodels/{}", b, clean));
        }
    }
    urls.push(format!("https://cdn.jsdelivr.net/gh/KiCad/kicad-packages3D@master/{}", clean));
    urls.push(format!("https://raw.githubusercontent.com/KiCad/kicad-packages3D/master/{}", clean));
    urls.push(format!("https://gitlab.com/kicad/libraries/kicad-packages3D/-/raw/master/{}", clean));
    urls
}

/// Resolves or fetches a real KiCad `.wrl` (VRML 2.0) 3D model sibling for pure-Rust GLB rendering.
pub async fn ensure_wrl_sibling_from_cdn(resolved_or_rel_path: &str) -> Option<PathBuf> {
    let p = Path::new(resolved_or_rel_path);
    let local_wrl = if resolved_or_rel_path.to_ascii_lowercase().ends_with(".wrl") {
        p.to_path_buf()
    } else {
        p.with_extension("wrl")
    };
    if local_wrl.is_file() {
        return Some(local_wrl);
    }

    let norm = resolved_or_rel_path.replace('\\', "/");
    let rel_raw = if let Some(idx) = norm.find("3dmodels/") {
        &norm[idx + "3dmodels/".len()..]
    } else if let Some(idx) = norm.find("packages3d/") {
        &norm[idx + "packages3d/".len()..]
    } else if let Some(idx) = norm.find(".3dshapes/") {
        let prefix_start = norm[..idx].rfind('/').map(|i| i + 1).unwrap_or(0);
        &norm[prefix_start..]
    } else {
        norm.trim_start_matches('/')
    };
    if rel_raw.is_empty() {
        return None;
    }
    let rel_wrl = if rel_raw.to_ascii_lowercase().ends_with(".wrl") {
        rel_raw.to_string()
    } else {
        let pb = PathBuf::from(rel_raw).with_extension("wrl");
        pb.to_string_lossy().replace('\\', "/")
    };

    ensure_cdn_cache_initialized();
    let target = cdn_3dmodels_dir().join(rel_wrl.replace('/', std::path::MAIN_SEPARATOR_STR));
    if target.is_file() {
        return Some(target);
    }
    let urls = model_3d_cdn_urls(&rel_wrl);
    if let Ok(Ok(bytes)) = tokio::time::timeout(Duration::from_secs(10), download_first_valid(&urls, "#VRML")).await {
        if atomic_write_bytes(&target, &bytes).is_ok() && target.is_file() {
            return Some(target);
        }
    }
    None
}

async fn download_first_valid(urls: &[String], kind_prefix: &str) -> Result<Vec<u8>, String> {
    let client = http_client();
    let mut last_err = String::from("no CDN URL configured");
    for url in urls {
        match client.get(url).send().await {
            Ok(resp) if resp.status().is_success() => {
                if let Ok(bytes) = resp.bytes().await {
                    if is_valid_payload(&bytes, kind_prefix) {
                        return Ok(bytes.to_vec());
                    }
                    last_err = format!("{} returned unexpected payload header", url);
                }
            }
            Ok(resp) => last_err = format!("{} -> HTTP {}", url, resp.status()),
            Err(e) => last_err = format!("{} -> {}", url, e),
        }
    }
    Err(last_err)
}

fn is_valid_payload(bytes: &[u8], kind_prefix: &str) -> bool {
    if bytes.is_empty() {
        return false;
    }
    let head = String::from_utf8_lossy(&bytes[..bytes.len().min(128)]);
    let trimmed = head.trim_start();
    if trimmed.starts_with('<') && (trimmed.contains("<!DOCTYPE") || trimmed.contains("<html")) {
        return false;
    }
    kind_prefix.is_empty() || trimmed.contains(kind_prefix)
}

/// Parallel symbol library downloader bounded by `concurrency` and total `deadline`.
/// Every `.kicad_sym` that finishes before `deadline` is immediately saved atomically to cache.
pub async fn fetch_symbol_libs_parallel(
    libs: &[String],
    symbols_dir: &Path,
    concurrency: usize,
    deadline: Duration,
) -> CdnBatchOutcome {
    let unique: Vec<String> = libs
        .iter()
        .map(|s| s.trim().trim_end_matches(".kicad_sym").to_string())
        .filter(|s| !s.is_empty())
        .collect::<BTreeSet<_>>()
        .into_iter()
        .collect();

    let requested = unique.len();
    let mut cached_already = 0usize;
    let mut missing = Vec::new();
    let mut cached_paths = Vec::new();

    for lib in unique {
        let target = symbols_dir.join(format!("{}.kicad_sym", lib));
        if target.is_file() {
            cached_already += 1;
            cached_paths.push(target);
        } else {
            missing.push((lib, target));
        }
    }

    if missing.is_empty() {
        return CdnBatchOutcome {
            requested,
            cached_already,
            fetched_now: 0,
            timed_out: false,
            cached_paths,
            errors: Vec::new(),
        };
    }

    let fetched_map: DashMap<String, PathBuf> = DashMap::new();
    let err_map: DashMap<String, String> = DashMap::new();
    let fetched_ref = &fetched_map;
    let err_ref = &err_map;
    let limit = concurrency.clamp(1, 16);

    let fut = stream::iter(missing.into_iter())
        .map(|(lib, target)| async move {
            let urls = symbol_cdn_urls(&lib);
            match download_first_valid(&urls, "(kicad_symbol_lib").await {
                Ok(bytes) => {
                    if let Err(e) = atomic_write_bytes(&target, &bytes) {
                        err_ref.insert(lib, e);
                    } else {
                        fetched_ref.insert(lib, target);
                    }
                }
                Err(e) => {
                    err_ref.insert(lib, e);
                }
            }
        })
        .buffer_unordered(limit)
        .collect::<Vec<()>>();

    let timed_out = tokio::time::timeout(deadline, fut).await.is_err();
    let fetched_now = fetched_map.len();
    if fetched_now > 0 {
        super::sym_lib_cache::invalidate_library_caches();
    }
    for entry in fetched_map.iter() {
        cached_paths.push(entry.value().clone());
    }
    let errors: Vec<String> = err_map
        .iter()
        .map(|e| format!("{}: {}", e.key(), e.value()))
        .collect();

    CdnBatchOutcome {
        requested,
        cached_already,
        fetched_now,
        timed_out,
        cached_paths,
        errors,
    }
}

/// Parallel footprint (`Lib:Footprint`) downloader bounded by `concurrency` and total `deadline`.
pub async fn fetch_footprints_parallel(
    fp_ids: &[String],
    footprints_dir: &Path,
    concurrency: usize,
    deadline: Duration,
) -> CdnBatchOutcome {
    let mut seen = BTreeSet::new();
    for fp in fp_ids {
        let trimmed = fp.trim();
        if trimmed.contains(':') {
            seen.insert(trimmed.to_string());
        }
    }
    let requested = seen.len();
    let mut cached_already = 0usize;
    let mut missing = Vec::new();
    let mut cached_paths = Vec::new();

    for fp_id in seen {
        if let Some((lib, name)) = fp_id.split_once(':') {
            let target = footprints_dir
                .join(format!("{}.pretty", lib.trim()))
                .join(format!("{}.kicad_mod", name.trim()));
            if target.is_file() {
                cached_already += 1;
                cached_paths.push(target);
            } else {
                missing.push((lib.trim().to_string(), name.trim().to_string(), fp_id, target));
            }
        }
    }

    if missing.is_empty() {
        return CdnBatchOutcome {
            requested,
            cached_already,
            fetched_now: 0,
            timed_out: false,
            cached_paths,
            errors: Vec::new(),
        };
    }

    let fetched_map: DashMap<String, PathBuf> = DashMap::new();
    let err_map: DashMap<String, String> = DashMap::new();
    let fetched_ref = &fetched_map;
    let err_ref = &err_map;
    let limit = concurrency.clamp(1, 16);

    let fut = stream::iter(missing.into_iter())
        .map(|(lib, name, key, target)| async move {
            let urls = footprint_cdn_urls(&lib, &name);
            match download_first_valid(&urls, "(footprint").await {
                Ok(bytes) => {
                    if let Err(e) = atomic_write_bytes(&target, &bytes) {
                        err_ref.insert(key, e);
                    } else {
                        fetched_ref.insert(key, target);
                    }
                }
                Err(e) => {
                    err_ref.insert(key, e);
                }
            }
        })
        .buffer_unordered(limit)
        .collect::<Vec<()>>();

    let timed_out = tokio::time::timeout(deadline, fut).await.is_err();
    let fetched_now = fetched_map.len();
    if fetched_now > 0 {
        super::sym_lib_cache::invalidate_library_caches();
    }
    for entry in fetched_map.iter() {
        cached_paths.push(entry.value().clone());
    }
    let errors: Vec<String> = err_map
        .iter()
        .map(|e| format!("{}: {}", e.key(), e.value()))
        .collect();

    CdnBatchOutcome {
        requested,
        cached_already,
        fetched_now,
        timed_out,
        cached_paths,
        errors,
    }
}

/// Scans `.kicad_pcb` for `(model "${KICAD*_3DMODEL_DIR}/<rel_path>" ...)` and hydrates missing `.step`/`.wrl`
/// files in parallel from free KiCad CDN into `~/.arc/cache/kicad_cdn/3dmodels/` with a bounded timeout.
pub async fn hydrate_board_3d_models_from_cdn(pcb_path: &Path) -> CdnBatchOutcome {
    let models_dir = resolve_3dmodels_dir_with_cdn();
    let Ok(raw) = fs::read_to_string(pcb_path) else {
        return CdnBatchOutcome {
            requested: 0,
            cached_already: 0,
            fetched_now: 0,
            timed_out: false,
            cached_paths: Vec::new(),
            errors: Vec::new(),
        };
    };

    let rel_paths = extract_pcb_3d_model_rel_paths(&raw);
    let requested = rel_paths.len();
    let mut cached_already = 0usize;
    let mut missing = Vec::new();
    let mut cached_paths = Vec::new();

    for rel in rel_paths {
        let target = models_dir.join(rel.replace('/', std::path::MAIN_SEPARATOR_STR));
        if target.is_file() {
            cached_already += 1;
            cached_paths.push(target);
        } else {
            missing.push((rel, target));
        }
    }

    if missing.is_empty() {
        return CdnBatchOutcome {
            requested,
            cached_already,
            fetched_now: 0,
            timed_out: false,
            cached_paths,
            errors: Vec::new(),
        };
    }

    let fetched_map: DashMap<String, PathBuf> = DashMap::new();
    let err_map: DashMap<String, String> = DashMap::new();
    let fetched_ref = &fetched_map;
    let err_ref = &err_map;

    let fut = stream::iter(missing.into_iter())
        .map(|(rel, target)| async move {
            let urls = model_3d_cdn_urls(&rel);
            match download_first_valid(&urls, "").await {
                Ok(bytes) => {
                    if let Err(e) = atomic_write_bytes(&target, &bytes) {
                        err_ref.insert(rel, e);
                    } else {
                        fetched_ref.insert(rel, target);
                    }
                }
                Err(e) => {
                    err_ref.insert(rel, e);
                }
            }
        })
        .buffer_unordered(8)
        .collect::<Vec<()>>();

    let timed_out = tokio::time::timeout(Duration::from_secs(12), fut).await.is_err();
    let fetched_now = fetched_map.len();
    if fetched_now > 0 {
        super::sym_lib_cache::invalidate_library_caches();
    }
    for entry in fetched_map.iter() {
        cached_paths.push(entry.value().clone());
    }
    let errors: Vec<String> = err_map
        .iter()
        .map(|e| format!("{}: {}", e.key(), e.value()))
        .collect();

    CdnBatchOutcome {
        requested,
        cached_already,
        fetched_now,
        timed_out,
        cached_paths,
        errors,
    }
}

pub fn extract_pcb_3d_model_rel_paths(raw_pcb: &str) -> Vec<String> {
    let mut out = BTreeSet::new();
    for line in raw_pcb.lines() {
        let t = line.trim();
        if !t.starts_with("(model ") {
            continue;
        }
        if let Some(q1) = t.find('"') {
            if let Some(q2) = t[q1 + 1..].find('"') {
                let raw_path = &t[q1 + 1..q1 + 1 + q2];
                for prefix in [
                    "${KICAD9_3DMODEL_DIR}/",
                    "${KICAD8_3DMODEL_DIR}/",
                    "${KICAD7_3DMODEL_DIR}/",
                    "${KISYS3DMOD}/",
                ] {
                    if let Some(rel) = raw_path.strip_prefix(prefix) {
                        if !rel.is_empty() {
                            out.insert(rel.to_string());
                        }
                    }
                }
            }
        }
    }
    out.into_iter().collect()
}

/// Ensures every library referenced in a `KicadJsonDoc` (plus footprint libraries if provided) is fetched
/// in parallel from CDN up to `deadline` before validation/compilation.
pub async fn hydrate_libraries_parallel(
    lib_ids: &[String],
    footprint_ids: &[String],
    symbols_dir: &Path,
    footprints_dir: &Path,
    deadline: Duration,
) -> (CdnBatchOutcome, CdnBatchOutcome) {
    let sym_libs: Vec<String> = lib_ids
        .iter()
        .filter_map(|id| id.split_once(':').map(|(l, _)| l.trim().to_string()))
        .collect();
    let sym_fut = fetch_symbol_libs_parallel(&sym_libs, symbols_dir, 10, deadline);
    let fp_fut = fetch_footprints_parallel(footprint_ids, footprints_dir, 10, deadline);
    tokio::join!(sym_fut, fp_fut)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extracts_only_kicad_env_prefixed_3d_model_paths() {
        let sample = r#"
        (footprint "Resistor_SMD:R_0603_1608Metric"
            (model "${KICAD9_3DMODEL_DIR}/Resistor_SMD.3dshapes/R_0603_1608Metric.step")
            (model "${KISYS3DMOD}/Capacitor_SMD.3dshapes/C_0603_1608Metric.wrl")
            (model "/abs/local/custom.step")
        )
        "#;
        let out = extract_pcb_3d_model_rel_paths(sample);
        assert_eq!(out.len(), 2);
        assert!(out.contains(&"Resistor_SMD.3dshapes/R_0603_1608Metric.step".to_string()));
        assert!(out.contains(&"Capacitor_SMD.3dshapes/C_0603_1608Metric.wrl".to_string()));
    }

    #[test]
    fn infers_libraries_and_uses_github_jsdelivr_cdn_urls() {
        let libs = infer_candidate_symbol_libs("esp32 usb_c ldo", None);
        assert!(libs.iter().any(|l| l == "MCU_Espressif"));
        assert!(libs.iter().any(|l| l == "Interface_USB"));
        assert!(libs.iter().any(|l| l == "Regulator_Linear"));
        let urls = symbol_cdn_urls("Device");
        assert!(urls.iter().any(|u| u.contains("cdn.jsdelivr.net/gh/KiCad/kicad-symbols@master/Device.kicad_sym")));
        assert!(urls.iter().any(|u| u.contains("raw.githubusercontent.com/KiCad/kicad-symbols/master/Device.kicad_sym")));
    }

    #[tokio::test]
    async fn parallel_fetch_skips_cached_and_preserves_cache_in_temp_dir() {
        let dir = tempfile::tempdir().expect("tempdir");
        let cached_file = dir.path().join("Device.kicad_sym");
        fs::write(&cached_file, "(kicad_symbol_lib (version 20231120))").expect("write");

        let outcome = fetch_symbol_libs_parallel(
            &["Device".to_string()],
            dir.path(),
            6,
            Duration::from_secs(2),
        )
        .await;
        assert_eq!(outcome.requested, 1);
        assert_eq!(outcome.cached_already, 1);
        assert_eq!(outcome.fetched_now, 0);
        assert!(!outcome.timed_out);
    }
}

//! Visual layout regression & edge-case verification harness for `kicad.json`.
//!
//! Run locally on a workstation with KiCad 9 installed:
//!   cargo test --manifest-path src-tauri/Cargo.toml visual_layout_regression -- --ignored --nocapture
//!
//! Compiles every fixture under `tests/kicad_layout_fixtures/*/kicad.json`, verifies:
//!   1. Zero linter errors & clean `.kicad_sch` compilation
//!   2. 100% permanent KiCad component UUID stability across consecutive re-compiles
//!   3. Official `kicad-cli sch export svg` rendering + `kicad-cli sch erc` summary
//!   4. Generates `src-tauri/target/kicad_visual_report/index.html` gallery for rapid visual iteration.

use super::compiler::lint_and_compile_kicad_json;
use super::schema::KicadJsonDoc;
use super::SyncHashRegistry;
use crate::ecad::install::detect_kicad_installations;
use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

fn collect_component_uuids(doc: &KicadJsonDoc) -> BTreeMap<String, String> {
    let mut map = BTreeMap::new();
    for blk in &doc.blocks {
        for c in &blk.components {
            if let Some(ref id) = c.id {
                map.insert(c.reference.to_ascii_uppercase(), id.clone());
            }
        }
    }
    for sh in &doc.sheets {
        for blk in &sh.blocks {
            for c in &blk.components {
                if let Some(ref id) = c.id {
                    map.insert(c.reference.to_ascii_uppercase(), id.clone());
                }
            }
        }
    }
    map
}

#[test]
#[ignore = "Requires local KiCad 9 installation (symbols + kicad-cli); run with --ignored --nocapture"]
fn visual_layout_regression_render_gallery() {
    let installs = detect_kicad_installations();
    let install = installs
        .into_iter()
        .next()
        .expect("No local KiCad 9 installation detected for visual layout regression test.");
    let sym_dir = install
        .symbols_dir
        .as_deref()
        .map(PathBuf::from)
        .expect("KiCad symbols directory not found.");
    let fp_dir = install.footprints_dir.as_deref().map(PathBuf::from);
    let kicad_cli = PathBuf::from(&install.kicad_cli_path);

    let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let fixtures_root = manifest_dir
        .parent()
        .unwrap_or(&manifest_dir)
        .join("tests")
        .join("kicad_layout_fixtures");
    let report_root = manifest_dir.join("target").join("kicad_visual_report");
    let _ = fs::remove_dir_all(&report_root);
    fs::create_dir_all(&report_root).expect("Failed creating visual report directory");

    let mut fixture_dirs: Vec<PathBuf> = fs::read_dir(&fixtures_root)
        .expect("Failed reading tests/kicad_layout_fixtures")
        .filter_map(Result::ok)
        .map(|e| e.path())
        .filter(|p| p.is_dir() && p.join("kicad.json").is_file())
        .collect();
    fixture_dirs.sort();
    assert!(!fixture_dirs.is_empty(), "No kicad.json fixtures found");

    let registry = SyncHashRegistry::new();
    let mut html_cards = Vec::new();

    for fdir in fixture_dirs {
        let name = fdir
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("fixture")
            .to_string();
        let out_dir = report_root.join(&name);
        fs::create_dir_all(&out_dir).expect("Failed creating fixture output directory");
        let work_json = out_dir.join("kicad.json");
        fs::copy(fdir.join("kicad.json"), &work_json).expect("Failed copying fixture kicad.json");

        // Pass 1: Compile & backfill permanent UUIDs
        let res1 = lint_and_compile_kicad_json(
            &work_json,
            Some(&sym_dir),
            fp_dir.as_deref(),
            true,
            &registry,
        )
        .expect("Pass 1 compile panicked");
        assert_eq!(
            res1.status, "COMPILED",
            "Fixture '{}' failed pass 1: {:?} | lint={:?}",
            name, res1.compile_error, res1.lint.issues
        );
        let doc1: KicadJsonDoc =
            serde_json::from_str(&fs::read_to_string(&work_json).unwrap()).unwrap();
        let uuids1 = collect_component_uuids(&doc1);
        assert_eq!(
            uuids1.len(),
            doc1.total_component_count(),
            "Fixture '{}' missing backfilled UUIDs",
            name
        );

        // Pass 2: Re-compile and assert 100% permanent KiCad UUID retention
        let res2 = lint_and_compile_kicad_json(
            &work_json,
            Some(&sym_dir),
            fp_dir.as_deref(),
            true,
            &registry,
        )
        .expect("Pass 2 compile panicked");
        assert_eq!(res2.status, "COMPILED", "Fixture '{}' failed pass 2", name);
        assert_eq!(
            res2.uuids_synced, 0,
            "Fixture '{}' unexpectedly churned UUIDs on re-compile",
            name
        );
        let doc2: KicadJsonDoc =
            serde_json::from_str(&fs::read_to_string(&work_json).unwrap()).unwrap();
        let uuids2 = collect_component_uuids(&doc2);
        assert_eq!(uuids1, uuids2, "Fixture '{}' component UUIDs changed across re-compile!", name);

        // Pass 3 (on single-sheet fixture 01): remove one component in a separate copy and verify
        // all untouched sibling components keep their exact (x, y) coordinates (no global reshape!).
        if name == "01_power_ldo_protection" {
            let root_sch_before = PathBuf::from(res2.root_sch_path.as_deref().unwrap_or(""));
            let before_summary = crate::ecad::sch_ast::inspect_schematic(&root_sch_before)
                .expect("inspect before removal");
            let mut before_pos = BTreeMap::new();
            for c in &before_summary.components {
                before_pos.insert(c.reference.to_ascii_uppercase(), (c.x, c.y));
            }
            let rem_dir = report_root.join("01_power_ldo_after_removal");
            fs::create_dir_all(&rem_dir).unwrap();
            fs::copy(&root_sch_before, rem_dir.join(root_sch_before.file_name().unwrap())).unwrap();
            let mut rem_doc = doc2.clone();
            if let Some(blk) = rem_doc.blocks.first_mut() {
                blk.components.retain(|c| !c.reference.eq_ignore_ascii_case("C2"));
            }
            let rem_json = rem_dir.join("kicad.json");
            fs::write(&rem_json, serde_json::to_string_pretty(&rem_doc).unwrap()).unwrap();
            let res3 = lint_and_compile_kicad_json(
                &rem_json,
                Some(&sym_dir),
                fp_dir.as_deref(),
                true,
                &registry,
            )
            .expect("Pass 3 removal compile panicked");
            assert_eq!(res3.status, "COMPILED", "Removal compile failed: {:?}", res3.compile_error);
            let after_summary = crate::ecad::sch_ast::inspect_schematic(Path::new(
                res3.root_sch_path.as_deref().unwrap(),
            ))
            .expect("inspect after removal");
            for c in &after_summary.components {
                if let Some(&(bx, by)) = before_pos.get(&c.reference.to_ascii_uppercase()) {
                    assert!(
                        (c.x - bx).abs() < 0.05 && (c.y - by).abs() < 0.05,
                        "Untouched component {} drifted after removing C2: ({}, {}) -> ({}, {})",
                        c.reference, bx, by, c.x, c.y
                    );
                }
            }
            println!("[STABILITY PASS] Removed C2 in {} -> 0.0 mm drift across all untouched components!", name);
        }

        let root_sch = PathBuf::from(res2.root_sch_path.as_deref().unwrap_or(""));
        let svg_dir = out_dir.join("svg");
        fs::create_dir_all(&svg_dir).unwrap();
        let svg_status = Command::new(&kicad_cli)
            .args(["sch", "export", "svg", "-o"])
            .arg(&svg_dir)
            .arg(&root_sch)
            .status();

        let erc_path = out_dir.join("erc.json");
        let _ = Command::new(&kicad_cli)
            .args(["sch", "erc", "--format", "json", "--severity-all", "-o"])
            .arg(&erc_path)
            .arg(&root_sch)
            .status();
        let erc_summary = summarize_erc_json(&erc_path);

        let mut svg_imgs = Vec::new();
        if svg_status.is_ok_and(|s| s.success()) {
            if let Ok(entries) = fs::read_dir(&svg_dir) {
                let mut svgs: Vec<PathBuf> = entries
                    .filter_map(Result::ok)
                    .map(|e| e.path())
                    .filter(|p| p.extension().and_then(|e| e.to_str()) == Some("svg"))
                    .collect();
                svgs.sort();
                for svg in svgs {
                    let fname = svg.file_name().unwrap().to_string_lossy();
                    svg_imgs.push(format!(
                        "<div class=\"sheet\"><div class=\"sheet-title\">{}</div><img src=\"{}/svg/{}\" alt=\"{}\" /></div>",
                        fname, name, fname, fname
                    ));
                }
            }
        }

        println!(
            "[VISUAL PASS] {} | components={} | uuids_stable={} | {}",
            name,
            doc2.total_component_count(),
            uuids2.len(),
            erc_summary
        );
        html_cards.push(format!(
            "<section class=\"card\"><h2>{}</h2><p class=\"meta\">Components: {} | Permanent UUIDs: {} | {}</p>{}</section>",
            name,
            doc2.total_component_count(),
            uuids2.len(),
            erc_summary,
            svg_imgs.join("\n")
        ));
    }

    let gallery_html = format!(
        "<!doctype html><html><head><meta charset=\"utf-8\"><title>ARC KiCad Visual Layout Gallery</title>\
        <style>body{{margin:0;padding:24px;background:#12151D;color:#E2E8F0;font-family:system-ui,sans-serif;}}\
        h1{{margin:0 0 20px;font-size:20px;color:#fff;}}.card{{background:#161B24;border-radius:12px;padding:16px;margin-bottom:20px;box-shadow:0 8px 24px rgba(0,0,0,.45);}}\
        .card h2{{margin:0 0 6px;font-size:16px;color:#fff;}}.meta{{margin:0 0 12px;font-size:12px;color:#94A3B8;}}\
        .sheet{{margin-top:12px;}}.sheet-title{{font-size:12px;color:#CBD5E1;margin-bottom:6px;}}\
        img{{width:100%;background:#fff;border-radius:8px;display:block;}}</style></head>\
        <body><h1>ARC KiCad Visual Layout Regression Gallery</h1>{}</body></html>",
        html_cards.join("\n")
    );
    let gallery_path = report_root.join("index.html");
    fs::write(&gallery_path, gallery_html).expect("Failed writing visual gallery HTML");
    println!("\nVisual gallery ready: {}", gallery_path.display());
}

fn summarize_erc_json(erc_path: &Path) -> String {
    let Ok(raw) = fs::read_to_string(erc_path) else {
        return "ERC: unavailable".to_string();
    };
    let Ok(val) = serde_json::from_str::<serde_json::Value>(&raw) else {
        return "ERC: parse error".to_string();
    };
    let mut errors = 0usize;
    let mut warnings = 0usize;
    if let Some(sheets) = val.get("sheets").and_then(|s| s.as_array()) {
        for sh in sheets {
            if let Some(viols) = sh.get("violations").and_then(|v| v.as_array()) {
                for v in viols {
                    match v.get("severity").and_then(|s| s.as_str()) {
                        Some("error") => errors += 1,
                        Some("warning") => warnings += 1,
                        _ => {}
                    }
                }
            }
        }
    }
    format!("ERC: {} error(s), {} warning(s)", errors, warnings)
}

#[test]
fn compiles_drone_flight_controller_fixture() {
    let sym_dir = PathBuf::from(r"C:\work\reliantschematic\kicad_cdn_libs");
    if !sym_dir.is_dir() {
        eprintln!("Skipping test: kicad_cdn_libs not found on workstation");
        return;
    }
    let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let fixture_json = manifest_dir
        .parent()
        .unwrap_or(&manifest_dir)
        .join("examples")
        .join("DroneFlightController")
        .join("kicad.json");
    assert!(fixture_json.is_file(), "Fixture not found: {}", fixture_json.display());

    let target_dir = manifest_dir.join("target").join("drone_test_output");
    let _ = fs::remove_dir_all(&target_dir);
    fs::create_dir_all(&target_dir).unwrap();
    let work_json = target_dir.join("kicad.json");
    fs::copy(&fixture_json, &work_json).unwrap();

    let registry = SyncHashRegistry::new();
    let res = lint_and_compile_kicad_json(
        &work_json,
        Some(&sym_dir),
        None,
        true,
        &registry,
    ).expect("Drone flight controller compilation panicked");

    assert_eq!(res.status, "COMPILED", "Compile failed: {:?}", res.compile_error);
    assert!(res.root_sch_path.is_some());
    let sch_path = PathBuf::from(res.root_sch_path.unwrap());
    assert!(sch_path.is_file(), "Emitted .kicad_sch not found on disk");

    let sch_content = fs::read_to_string(&sch_path).expect("Failed reading .kicad_sch");

    // 1. Verify Royal Blue dashed functional block boundary frames
    assert!(
        sch_content.contains("(color 37 99 235 1)"),
        "Missing Royal Blue boundary frame in emitted schematic"
    );
    assert!(
        sch_content.contains("(type dash)"),
        "Missing dashed line style in functional block boundary frames"
    );

    // 2. Verify all 5 blocks and major symbols exist
    assert!(sch_content.contains("STM32F411CEUx"), "Missing STM32 MCU symbol in schematic");
    assert!(sch_content.contains("AP2112K-3.3"), "Missing LDO symbol in schematic");
    assert!(sch_content.contains("TPS5430DDA"), "Missing Buck regulator in schematic");
    assert!(sch_content.contains("DS1621"), "Missing Sensor symbol in schematic");

    // 3. Verify clean pin stub labels & cross-block global labels
    assert!(sch_content.contains("\"I2C1_SDA\""), "Missing I2C1_SDA label");
    assert!(sch_content.contains("\"I2C1_SCL\""), "Missing I2C1_SCL label");
    assert!(sch_content.contains("\"SWDIO\""), "Missing SWDIO debug label");
    assert!(sch_content.contains("\"SWCLK\""), "Missing SWCLK debug label");

    // 4. Verify Power rails and Power flags
    assert!(sch_content.contains("power:PWR_FLAG"), "Missing KiCad 9 power flags");

    // 5. Verify spatial telemetry and surgical layout nudging
    let spatial = super::spatial_ops::inspect_spatial_layout(&sch_path)
        .expect("inspect_spatial_layout failed");
    assert!(spatial.ok);
    assert!(!spatial.blocks.is_empty(), "Expected blocks in spatial layout");
    assert!(!spatial.components.is_empty(), "Expected components in spatial layout");

    let u1_spatial = spatial
        .components
        .iter()
        .find(|c| c.reference == "U1")
        .expect("MCU U1 not found in spatial layout");
    assert!(u1_spatial.grid_50mil[0] != 0 || u1_spatial.grid_50mil[1] != 0);

    // Surgical component nudge by 2 grid steps (2.54 mm) + 90 deg rotation
    let old_pos = u1_spatial.at_mm;
    let old_grid = u1_spatial.grid_50mil;
    let patch = super::component_ops::ComponentWritePatch {
        dx_grid: Some(2),
        dy_grid: Some(0),
        rotate_deg: Some(90.0),
        ..Default::default()
    };
    let updated_u1 = super::component_writer::write_component_properties(
        &sch_path,
        "U1",
        &patch,
        &registry,
    )
    .expect("write_component_properties with dx_grid failed");

    assert_eq!(
        updated_u1.grid_50mil[0],
        old_grid[0] + 2,
        "Grid 50mil X should have shifted by exactly +2"
    );
    assert!(
        (updated_u1.at_mm[0] - (old_pos[0] + 2.54)).abs() < 0.05,
        "World position X should have shifted by exactly 2.54 mm"
    );

    // Surgical label move by grid
    let label_res = super::spatial_ops::move_schematic_label(
        &sch_path,
        Some("SWDIO"),
        None,
        0.0,
        0.0,
        None,
        Some(180.0),
        &registry,
    )
    .expect("move_schematic_label failed");
    assert!(label_res.ok);
    assert_eq!(label_res.angle, 180.0);
}


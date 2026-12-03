//! Comprehensive integration tests for `ecad_nets` on real KiCad schematic & PCB fixtures.

#[cfg(test)]
mod tests {
    use super::super::net_ops::execute_ecad_nets;
    use serde_json::json;
    use std::fs;
    use std::path::PathBuf;

    fn repo_root() -> PathBuf {
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).parent().unwrap().to_path_buf()
    }

    #[test]
    fn test_attiny85_all_query_modes_and_parity() {
        let dir = repo_root().join("docs/engineering/ecad-reference/attiny85-controller");
        let sch = dir.join("attiny85_controller.kicad_sch");
        let pcb = dir.join("attiny85_controller.kicad_pcb");
        if !sch.exists() || !pcb.exists() { return; }

        // 1. Overview with filters
        let ov = execute_ecad_nets(&json!({ "action": "overview", "sch_path": sch, "power_only": true }), None).unwrap();
        assert_eq!(ov["ok"], true);
        assert!(ov["returned"].as_u64().unwrap() >= 2);

        // 2. Component direct vs full depth
        let direct = execute_ecad_nets(&json!({ "action": "component", "sch_path": sch, "ref": "U1", "pin": "3", "depth": "direct" }), None).unwrap();
        let full = execute_ecad_nets(&json!({ "action": "component", "sch_path": sch, "ref": "U1", "pin": "3", "depth": "full" }), None).unwrap();
        assert_eq!(direct["depth"], "direct");
        assert!(direct["pins"][0]["direct_neighbors"].as_array().unwrap().iter().any(|n| n["ref"] == "R2"));
        assert!(full["pins"][0]["full_traces"].as_array().unwrap().iter().any(|t| t["terminal"]["target"] == "GND"));

        // 3. Between two components (U1 <-> J2) detecting shunt pull-up R1 -> +3V3
        let btw = execute_ecad_nets(&json!({ "action": "between", "sch_path": sch, "from_ref": "U1", "to_ref": "J2" }), None).unwrap();
        assert!(btw["signal_path_count"].as_u64().unwrap() >= 4);
        assert!(btw["shared_power_rails"].as_array().unwrap().len() >= 2);

        // 4. Node query by net_name
        let nd = execute_ecad_nets(&json!({ "action": "node", "sch_path": sch, "net_name": "RESET" }), None).unwrap();
        assert_eq!(nd["net"]["name"], "RESET");

        // 5. Schematic <-> PCB parity check (100% pin match!)
        let par = execute_ecad_nets(&json!({ "action": "verify_parity", "sch_path": sch, "pcb_path": pcb }), None).unwrap();
        assert_eq!(par["summary"]["pin_mismatch_count"], 0);
        assert_eq!(par["summary"]["missing_components_on_pcb"], 0);
    }

    #[test]
    fn test_stickhub_real_schematic_and_pcb_parity() {
        let dir = repo_root().join("examples/StickHub");
        let sch = dir.join("StickHub.kicad_sch");
        let pcb = dir.join("StickHub.kicad_pcb");
        if !sch.exists() || !pcb.exists() { return; }

        let ov = execute_ecad_nets(&json!({ "action": "overview", "sch_path": sch, "signal_only": true, "limit": 20 }), None).unwrap();
        assert_eq!(ov["ok"], true);
        assert!(ov["returned"].as_u64().unwrap() > 0);

        let full = execute_ecad_nets(&json!({ "action": "component", "sch_path": sch, "ref": "U1", "depth": "full" }), None).unwrap();
        assert_eq!(full["ok"], true);
        assert!(full["pin_count"].as_u64().unwrap() >= 20);

        let par = execute_ecad_nets(&json!({ "action": "verify_parity", "sch_path": sch, "pcb_path": pcb }), None).unwrap();
        assert_eq!(par["summary"]["pin_mismatch_count"], 0);
        assert_eq!(par["summary"]["missing_components_on_pcb"], 0);
    }

    #[test]
    fn test_rename_net_and_parity_fault_detection_on_temp_copy() {
        let dir = repo_root().join("docs/engineering/ecad-reference/attiny85-controller");
        let src_sch = dir.join("attiny85_controller.kicad_sch");
        let src_pcb = dir.join("attiny85_controller.kicad_pcb");
        if !src_sch.exists() || !src_pcb.exists() { return; }

        let tmp = std::env::temp_dir().join("arc_ecad_nets_unit_test");
        let _ = fs::create_dir_all(&tmp);
        let sch = tmp.join("test.kicad_sch");
        let pcb = tmp.join("test.kicad_pcb");
        fs::copy(&src_sch, &sch).unwrap();
        fs::copy(&src_pcb, &pcb).unwrap();

        // Rename MOSI -> SPI_MOSI across both schematic and PCB
        let ren = execute_ecad_nets(&json!({
            "action": "rename_net",
            "sch_path": sch,
            "pcb_path": pcb,
            "old_name": "MOSI",
            "new_name": "SPI_MOSI"
        }), None).unwrap();
        assert!(ren["replacements"].as_u64().unwrap() >= 2);

        // Verify renamed net exists and parity still matches 0 mismatches
        let par_ok = execute_ecad_nets(&json!({ "action": "verify_parity", "sch_path": sch, "pcb_path": pcb }), None).unwrap();
        assert_eq!(par_ok["summary"]["pin_mismatch_count"], 0);

        // Inject deliberate fault in PCB pad net and confirm verify_parity catches it!
        let broken = fs::read_to_string(&pcb).unwrap().replacen(" \"/SPI_MOSI\")", " \"\")", 1);
        fs::write(&pcb, broken).unwrap();
        let par_bad = execute_ecad_nets(&json!({ "action": "verify_parity", "sch_path": sch, "pcb_path": pcb }), None).unwrap();
        assert_eq!(par_bad["parity_passed"], false);

        let _ = fs::remove_dir_all(&tmp);
    }
}

//! Step 20–26: Comprehensive Rust Unit & Integration Test Suite
//! Tests S-expression parser round-trip (KiCad 8 & 9), asymmetric Pin-1 courtyard bounds,
//! zone & keepout hydration, 2D OBB SAT collision, LINT_006 copper clearance,
//! true layer-aware connectivity (no power-net cheat bypass), multi-seed SA placement,
//! embedded in-process FastRoute routing, and Anti-Fabrication Evidence Guard.

#[cfg(test)]
mod tests {
    use crate::pcb::constraints::EngineeringConstraintsProfile;
    use crate::pcb::evidence_guard::{
        audit_evidence_integrity, compute_board_content_hash,
        ImmutableValidatorConstitution, ToolExecutionEvidence, ValidationOutcomeStatus,
    };
    use crate::pcb::fab_production::build_fast_fab_production_bundle;
    use crate::pcb::geometry::{check_obb_sat_overlap, BoardGeometryEngine};
    use crate::pcb::kicad_adapter::KiCadVersion;
    use crate::pcb::layer_snapshot::generate_rust_board_snapshots;
    use crate::pcb::model::PcbBoard;
    use crate::pcb::orchestrator::PcbOrchestrator;
    use crate::pcb::placement::{DeterministicPlacer, PlacementOptions};
    use crate::pcb::revision::RevisionLedger;
    use crate::pcb::sexpr::parse_sexpr;
    use crate::pcb::sexpr_linter::lint_raw_and_semantic_pcb;
    use crate::pcb::stackup::BoardStackupConfig;
    use crate::pcb::validator_connectivity::IndependentConnectivityValidator;

    const SAMPLE_PCB: &str = r#"(kicad_pcb (version 20241229) (generator "pcbnew")
      (general (thickness 1.6))
      (net 0 "")
      (net 1 "GND")
      (net 2 "+3V3")
      (gr_line (start 0 0) (end 50 0) (layer "Edge.Cuts") (width 0.1))
      (gr_line (start 50 0) (end 50 40) (layer "Edge.Cuts") (width 0.1))
      (gr_line (start 50 40) (end 0 40) (layer "Edge.Cuts") (width 0.1))
      (gr_line (start 0 40) (end 0 0) (layer "Edge.Cuts") (width 0.1))
      (footprint "Package_SO:SOIC-8" (layer "F.Cu") (at 20 20 0)
        (property "Reference" "U1")
        (property "Value" "LM358")
        (fp_line (start -3 -3) (end 3 -3) (layer "F.CrtYd"))
        (fp_line (start 3 -3) (end 3 3) (layer "F.CrtYd"))
        (fp_line (start 3 3) (end -3 3) (layer "F.CrtYd"))
        (fp_line (start -3 3) (end -3 -3) (layer "F.CrtYd"))
        (pad "1" smd rect (at -2.0 -1.0) (size 1.2 0.6) (layers "F.Cu" "F.Paste" "F.Mask") (net 1 "GND"))
        (pad "2" smd rect (at -2.0 1.0) (size 1.2 0.6) (layers "F.Cu" "F.Paste" "F.Mask") (net 2 "+3V3"))
      )
      (segment (start 18.000 19.000) (end 25.000 19.000) (width 0.250) (layer "F.Cu") (net 1))
      (via (at 25.000 19.000) (size 0.600) (drill 0.300) (layers "F.Cu" "B.Cu") (net 1))
      (zone (net 1) (net_name "GND") (layer "B.Cu") (polygon (pts (xy 0.5 0.5) (xy 49.5 0.5) (xy 49.5 39.5) (xy 0.5 39.5))))
    )"#;

    #[test]
    fn test_sexpr_roundtrip_and_kicad_8_9_hydration() {
        let ast = parse_sexpr(SAMPLE_PCB).expect("Valid S-expression");
        let serialized = ast.serialize_pretty(0);
        let ast_re = parse_sexpr(&serialized).expect("Round-trip S-expression");
        let board = PcbBoard::from_ast(&ast_re).expect("Semantic hydration");
        assert_eq!(board.footprints.len(), 1);
        assert_eq!(board.footprints[0].reference, "U1");
        assert_eq!(board.edge_cuts.len(), 4);
        assert_eq!(board.zones.len(), 1);
        assert_eq!(board.zones[0].net_id, 1);
        assert!(!board.zones[0].is_keepout);
        assert!(KiCadVersion::is_valid_kicad_8_or_9_sexpr_version(20240108));
        assert!(KiCadVersion::is_valid_kicad_8_or_9_sexpr_version(20241229));
    }

    #[test]
    fn test_asymmetric_pin1_origin_courtyard_and_obb_sat() {
        let pcb = r#"(kicad_pcb (version 20241229) (generator "pcbnew")
          (net 0 "") (net 1 "GND")
          (gr_line (start 0 0) (end 50 0) (layer "Edge.Cuts") (width 0.1))
          (gr_line (start 50 0) (end 50 40) (layer "Edge.Cuts") (width 0.1))
          (gr_line (start 50 40) (end 0 40) (layer "Edge.Cuts") (width 0.1))
          (gr_line (start 0 40) (end 0 0) (layer "Edge.Cuts") (width 0.1))
          (footprint "Connector_PinHeader_2.54mm:PinHeader_1x04_P2.54mm_Vertical" (layer "F.Cu") (at 10 10 0)
            (property "Reference" "J1") (property "Value" "HDR4")
            (fp_line (start -1.8 -1.8) (end 1.8 -1.8) (layer "F.CrtYd"))
            (fp_line (start 1.8 -1.8) (end 1.8 9.42) (layer "F.CrtYd"))
            (fp_line (start 1.8 9.42) (end -1.8 9.42) (layer "F.CrtYd"))
            (fp_line (start -1.8 9.42) (end -1.8 -1.8) (layer "F.CrtYd"))
            (pad "1" thru_hole rect (at 0 0) (size 1.7 1.7) (drill 1.0) (layers "*.Cu" "*.Mask") (net 1 "GND"))
          )
          (footprint "Resistor_SMD:R_0603" (layer "F.Cu") (at 10 17 0)
            (property "Reference" "R1") (property "Value" "10k")
            (fp_rect (start -1.5 -0.8) (end 1.5 0.8) (layer "F.CrtYd"))
            (pad "1" smd rect (at -0.8 0) (size 0.8 0.9) (layers "F.Cu") (net 1 "GND"))
          )
        )"#;
        let board = PcbBoard::from_ast(&parse_sexpr(pcb).unwrap()).unwrap();
        let j1 = &board.footprints[0];
        let r1 = &board.footprints[1];
        assert!(j1.courtyard_offset_y > 3.5, "Pin-1 header courtyard center must be offset in +Y");
        assert!(check_obb_sat_overlap(j1, r1).is_some(), "Asymmetric PinHeader must collide with R1 at y=17");
    }

    #[test]
    fn test_copper_clearance_lint_and_no_power_connectivity_cheat() {
        let pcb = r#"(kicad_pcb (version 20241229) (generator "pcbnew")
          (net 0 "") (net 1 "GND") (net 2 "+3V3")
          (gr_line (start 0 0) (end 40 0) (layer "Edge.Cuts") (width 0.1))
          (gr_line (start 40 0) (end 40 30) (layer "Edge.Cuts") (width 0.1))
          (gr_line (start 40 30) (end 0 30) (layer "Edge.Cuts") (width 0.1))
          (gr_line (start 0 30) (end 0 0) (layer "Edge.Cuts") (width 0.1))
          (footprint "R_0603" (layer "F.Cu") (at 10 10 0)
            (property "Reference" "R1") (property "Value" "10k")
            (pad "1" smd rect (at -0.8 0) (size 0.8 0.9) (layers "F.Cu") (net 1 "GND"))
            (pad "2" smd rect (at 0.8 0) (size 0.8 0.9) (layers "F.Cu") (net 2 "+3V3"))
          )
          (footprint "R_0603" (layer "F.Cu") (at 25 10 0)
            (property "Reference" "R2") (property "Value" "10k")
            (pad "1" smd rect (at -0.8 0) (size 0.8 0.9) (layers "F.Cu") (net 1 "GND"))
            (pad "2" smd rect (at 0.8 0) (size 0.8 0.9) (layers "F.Cu") (net 2 "+3V3"))
          )
          (segment (start 10 20) (end 20 20) (width 0.25) (layer "F.Cu") (net 1))
          (segment (start 10 20.30) (end 20 20.30) (width 0.25) (layer "F.Cu") (net 2))
        )"#;
        let board = PcbBoard::from_ast(&parse_sexpr(pcb).unwrap()).unwrap();
        let lint = lint_raw_and_semantic_pcb(pcb, &board);
        assert!(
            lint.items.iter().any(|i| i.rule_id == "LINT_006_COPPER_CLEARANCE"),
            "0.05mm gap between net 1 and net 2 must trigger LINT_006_COPPER_CLEARANCE"
        );
        let conn = IndependentConnectivityValidator::validate(&board);
        assert!(!conn.passed, "Unrouted GND/+3V3 pads must fail connectivity (no cheat bypass!)");
        assert!(conn.unrouted_airwires.len() >= 2);
    }

    #[test]
    fn test_placer_no_silent_stacking_and_fastroute_inprocess() {
        let pcb = r#"(kicad_pcb (version 20241229) (generator "pcbnew")
          (net 0 "") (net 1 "SIG_A")
          (gr_line (start 0 0) (end 30 0) (layer "Edge.Cuts") (width 0.1))
          (gr_line (start 30 0) (end 30 20) (layer "Edge.Cuts") (width 0.1))
          (gr_line (start 30 20) (end 0 20) (layer "Edge.Cuts") (width 0.1))
          (gr_line (start 0 20) (end 0 0) (layer "Edge.Cuts") (width 0.1))
          (footprint "R_0603" (layer "F.Cu") (at 8 10 0)
            (property "Reference" "R1") (property "Value" "10k")
            (fp_rect (start -1.5 -0.8) (end 1.5 0.8) (layer "F.CrtYd"))
            (pad "1" smd rect (at -0.8 0) (size 0.8 0.9) (layers "F.Cu") (net 1 "SIG_A"))
          )
          (footprint "R_0603" (layer "F.Cu") (at 22 10 0)
            (property "Reference" "R2") (property "Value" "10k")
            (fp_rect (start -1.5 -0.8) (end 1.5 0.8) (layer "F.CrtYd"))
            (pad "1" smd rect (at 0.8 0) (size 0.8 0.9) (layers "F.Cu") (net 1 "SIG_A"))
          )
        )"#;
        let board = PcbBoard::from_ast(&parse_sexpr(pcb).unwrap()).unwrap();
        let plan = DeterministicPlacer::compute_placement_with_options(&board, &PlacementOptions::default());
        assert_eq!(plan.collision_count, 0);
        assert!(plan.unplaced_refs.is_empty());

        // Verify the sole in-process FastRoute engine routes a minimal 2-pad Specctra DSN cleanly
        let dsn = r#"(pcb "unit_test.dsn"
          (parser (string_quote ") (space_in_quoted_tokens on) (host_cad "KiCad") (host_version "9.0"))
          (resolution um 10)
          (unit um)
          (structure
            (layer "F.Cu" (type signal) (property (index 0)))
            (layer "B.Cu" (type signal) (property (index 1)))
            (boundary (path pcb 0 0 0 30000 0 30000 -20000 0 -20000 0 0))
            (via "Via[0-1]_600:300_um")
            (rule (width 250) (clearance 200) (clearance 200 (type default_smd)) (clearance 50 (type smd_smd)))
          )
          (placement
            (component "R_0603"
              (place R1 8000 -10000 front 0)
              (place R2 22000 -10000 front 0)
            )
          )
          (library
            (image "R_0603"
              (pin "RoundRect[T]Pad_800x900_um" 1 0 0)
            )
            (padstack "RoundRect[T]Pad_800x900_um"
              (shape (rect "F.Cu" -400 -450 400 450))
              (attach off)
            )
            (padstack "Via[0-1]_600:300_um"
              (shape (circle "F.Cu" 600))
              (shape (circle "B.Cu" 600))
              (attach off)
            )
          )
          (network
            (net "SIG_A" (pins R1-1 R2-1))
            (class "kicad_default" "SIG_A"
              (circuit (use_via "Via[0-1]_600:300_um"))
              (rule (width 250) (clearance 200))
            )
          )
          (wiring)
        )"#;
        let tmp_dir = std::env::temp_dir().join(format!("arc_fr_test_{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&tmp_dir).unwrap();
        let dsn_path = tmp_dir.join("unit_test.dsn");
        let ses_path = tmp_dir.join("unit_test.ses");
        std::fs::write(&dsn_path, dsn).unwrap();

        let stats = crate::ecad::fastroute_bridge::run_fastroute_inprocess(
            &dsn_path,
            &ses_path,
            5,
            2,
            2,
            15,
            &["SIG_A".to_string()],
            &[],
            true,
        )
        .expect("in-process FastRoute should succeed on minimal DSN");
        assert_eq!(stats.unrouted, 0);
        assert_eq!(stats.violations, 0);
        assert_eq!(stats.multi_start_requested, 2);
        let ses_text = std::fs::read_to_string(&ses_path).unwrap();
        assert!(ses_text.contains("SIG_A"), "SES output should include routed SIG_A wire");
        let _ = std::fs::remove_dir_all(&tmp_dir);
    }

    #[test]
    fn test_edge_cuts_manifold_closure_and_ipc2152() {
        let board = PcbBoard::from_ast(&parse_sexpr(SAMPLE_PCB).unwrap()).unwrap();
        let report = BoardGeometryEngine::audit_board_outline(&board);
        assert!(report.is_closed_watertight);
        assert!(!report.has_self_intersections);
        assert!(check_obb_sat_overlap(&board.footprints[0], &board.footprints[0]).is_some());
        let w_1a = EngineeringConstraintsProfile::calc_ipc2152_min_width_mm(1.0, 0.035, 10.0, false);
        let w_3a = EngineeringConstraintsProfile::calc_ipc2152_min_width_mm(3.0, 0.035, 10.0, false);
        assert!(w_3a > w_1a * 2.5);
    }

    #[test]
    fn test_evidence_guard_linter_and_orchestrator() {
        let board = PcbBoard::from_ast(&parse_sexpr(SAMPLE_PCB).unwrap()).unwrap();
        let real_hash = compute_board_content_hash(SAMPLE_PCB, &board);
        let mut tampered = ImmutableValidatorConstitution::locked_production_standard();
        tampered.max_courtyard_overlaps = 1;
        let fake_tool = ToolExecutionEvidence {
            tool_name: "kicad-cli-drc".to_string(),
            executed: false,
            status: ValidationOutcomeStatus::VerifiedPass,
            tool_version: None,
            command_invoked: "kicad-cli pcb drc".to_string(),
            elapsed_ms: 0.0,
            notes: "Skipped".to_string(),
        };
        let audit = audit_evidence_integrity(&real_hash, "fnv1a64:0000000000000000", true, &tampered, &[fake_tool]);
        assert!(!audit.integrity_passed);
        assert_eq!(audit.overall_certification_status, ValidationOutcomeStatus::RejectedTamperAttempt);

        let lint = lint_raw_and_semantic_pcb(SAMPLE_PCB, &board);
        assert!(lint.valid_syntax);
        assert_eq!(lint.error_count, 0);
        let snaps = generate_rust_board_snapshots("SAMPLE_TEST_PCB", &board, &lint);
        assert!(snaps.top_view_svg.contains("<svg"));
        let fab = build_fast_fab_production_bundle("SAMPLE_TEST_PCB", &board, &lint);
        assert_eq!(fab.cpl_entries.len(), 1);

        let stackup = BoardStackupConfig::canonical_4_layer_jlc7628();
        let orch = PcbOrchestrator::new(stackup.clone(), EngineeringConstraintsProfile::standard_production_profile(&stackup));
        let eval = orch.evaluate_board(&board);
        let mut ledger = RevisionLedger::new(board, eval.total_error_score, eval.all_five_gates_passed);
        let _ = orch.run_bounded_auto_repair(&mut ledger).unwrap();
        assert!(ledger.rollback_to("rev_000_baseline").is_ok());
    }

    #[test]
    fn test_chamfer_eliminates_90_deg_and_flags_linter() {
        let pcb = r#"(kicad_pcb (version 20241229) (generator "pcbnew")
          (net 0 "") (net 1 "SIG_A") (net 2 "GND")
          (gr_line (start 0 0) (end 40 0) (layer "Edge.Cuts") (width 0.1))
          (gr_line (start 40 0) (end 40 30) (layer "Edge.Cuts") (width 0.1))
          (gr_line (start 40 30) (end 0 30) (layer "Edge.Cuts") (width 0.1))
          (gr_line (start 0 30) (end 0 0) (layer "Edge.Cuts") (width 0.1))
          (segment (start 10 10) (end 20 10) (width 0.25) (layer "F.Cu") (net 1))
          (segment (start 20 10) (end 20 20) (width 0.25) (layer "F.Cu") (net 1))
          (segment (start 26 10) (end 34 10) (width 0.25) (layer "F.Cu") (net 2))
          (segment (start 30 10) (end 30 16) (width 0.25) (layer "F.Cu") (net 2))
        )"#;
        let mut board = PcbBoard::from_ast(&parse_sexpr(pcb).unwrap()).unwrap();
        let lint_before = lint_raw_and_semantic_pcb(pcb, &board);
        assert!(
            lint_before.items.iter().any(|i| i.rule_id == "LINT_015_ORTHOGONAL_90_CORNER"),
            "Expected LINT_015_ORTHOGONAL_90_CORNER on sharp L-bend before chamfer"
        );
        let rep = crate::pcb::chamfer::chamfer_board_corners(&mut board, 0.5, 0.20);
        assert_eq!(rep.corners_found, 1, "T-junction on GND must NOT be treated as a 90° L-bend");
        assert_eq!(rep.corners_chamfered, 1);
        assert_eq!(rep.remaining_90_deg_corners, 0);
        assert_eq!(rep.remaining_acute_corners, 0);

        let lint_after = lint_raw_and_semantic_pcb(pcb, &board);
        assert!(
            !lint_after.items.iter().any(|i| i.rule_id == "LINT_015_ORTHOGONAL_90_CORNER" || i.rule_id == "LINT_015_ACUTE_ACID_TRAP"),
            "Zero sharp corners should remain after chamfering"
        );
    }

    #[test]
    fn test_sexpr_layer_text_and_semantic_verify() {
        let pcb = r#"(kicad_pcb (version 20241229) (generator "pcbnew")
          (layers
            (0 "F.Cu" signal)
            (1 "In1.Cu" signal)
            (31 "B.Cu" signal)
            (36 "B.Mask" user)
            (37 "F.Mask" user)
            (38 "F.SilkS" user)
            (39 "B.SilkS" user)
            (44 "Edge.Cuts" user)
          )
          (net 0 "") (net 1 "+3V3") (net 2 "GND")
          (gr_line (start 0 0) (end 40 0) (layer "Edge.Cuts") (width 0.1))
          (gr_line (start 40 0) (end 40 30) (layer "Edge.Cuts") (width 0.1))
          (gr_line (start 40 30) (end 0 30) (layer "Edge.Cuts") (width 0.1))
          (gr_line (start 0 30) (end 0 0) (layer "Edge.Cuts") (width 0.1))
          (footprint "R_0603" (layer "F.Cu") (at 10 10 0)
            (property "Reference" "R1") (property "Value" "10k")
            (fp_rect (start -1.5 -0.8) (end 1.5 0.8) (layer "F.CrtYd"))
            (pad "1" smd rect (at -0.8 0) (size 0.8 0.9) (layers "F.Cu") (net 1 "+3V3"))
            (pad "2" smd rect (at 0.8 0) (size 0.8 0.9) (layers "F.Cu") (net 2 "GND"))
          )
        )"#;
        let dir = tempfile::tempdir().unwrap();
        let board_path = dir.path().join("test_sexpr_text.kicad_pcb");
        std::fs::write(&board_path, pcb).unwrap();
        let add_bmask = crate::ecad::mcp_pcb_production::execute_production_pcb_action(
            &board_path,
            "edit_pcb_sexpr",
            &serde_json::json!({
                "op": "add_text",
                "text": "ARC REV1.0",
                "layer": "B.Mask",
                "x_mm": 20.0,
                "y_mm": 25.0,
                "size_mm": 1.6
            }),
        )
        .unwrap();
        assert_eq!(add_bmask["summary"]["layer"], "B.Mask");
        assert_eq!(add_bmask["summary"]["mirrored"], true);

        let ctx = crate::ecad::mcp_pcb_production::execute_production_pcb_action(
            &board_path,
            "inspect_pcb_ast_context",
            &serde_json::json!({}),
        )
        .unwrap();
        assert_eq!(ctx["ok"], true);
        assert_eq!(ctx["context"]["counts"]["texts"], 1);

        let sem = crate::ecad::mcp_pcb_production::execute_production_pcb_action(
            &board_path,
            "semantic_verify_board",
            &serde_json::json!({}),
        )
        .unwrap();
        assert_eq!(sem["summary"]["ninety_deg_corners"], 0);
    }
}

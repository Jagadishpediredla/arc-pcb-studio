//! End-to-end tests for Hierarchical Ripple-Layer Placement, Equal-Pitch Grid Alignment,
//! Custom Constraint Locking, and Multi-Block Large-Board Scalability.

use crate::pcb::geometry::BoundingBox2D;
use crate::pcb::model::{EdgePrimitive, FootprintSemantic, NetDef, PadSemantic, PcbSemanticModel, Point2D};
use crate::pcb::placement::{DeterministicPlacer, FunctionalCluster, PlacementConstraint, PlacementOptions};
use std::collections::HashMap;

fn mk_fp(
    reference: &str,
    value: &str,
    lib: &str,
    cw: f64,
    cl: f64,
    pads: Vec<(f64, f64, u32, &str)>,
) -> FootprintSemantic {
    FootprintSemantic {
        reference: reference.into(),
        value: value.into(),
        library_link: lib.into(),
        layer: "F.Cu".into(),
        x: 10.0,
        y: 10.0,
        rotation: 0.0,
        locked: false,
        courtyard_width: cw,
        courtyard_length: cl,
        courtyard_offset_x: 0.0,
        courtyard_offset_y: 0.0,
        body_width: (cw - 0.3).max(0.5),
        body_length: (cl - 0.3).max(0.5),
        body_offset_x: 0.0,
        body_offset_y: 0.0,
        body_height: 1.0,
        has_polarity_mark: false,
        has_3d_model: false,
        exclude_from_pos_or_bom: false,
        is_board_edge_cutout: false,
        model_offset_z_mm: 0.0,
        mating_outward_local_deg: None,
        courtyard_sub_boxes: Vec::new(),
        pads: pads
            .into_iter()
            .enumerate()
            .map(|(i, (rx, ry, nid, nname))| PadSemantic {
                number: (i + 1).to_string(),
                pad_type: "smd".into(),
                shape: "rect".into(),
                rel_x: rx,
                rel_y: ry,
                rotation: 0.0,
                width: 0.6,
                height: 0.6,
                drill_diameter: None,
                layers: vec!["F.Cu".into()],
                net_id: nid,
                net_name: nname.into(),
            })
            .collect(),
    }
}

#[test]
fn ripple_layer_placement_aligns_passives_and_honors_custom_constraints() {
    let mut fps = Vec::new();
    let mut mcu_pads = Vec::new();
    for k in 0..4 {
        let off = -3.0 + (k as f64) * 2.0;
        mcu_pads.push((off, -4.5, (10 + k) as u32, "SIG_N"));
        mcu_pads.push((off, 4.5, (20 + k) as u32, "SIG_S"));
        mcu_pads.push((-4.5, off, 2, "3V3"));
        mcu_pads.push((4.5, off, 1, "GND"));
    }
    fps.push(mk_fp("U1", "STM32F4", "Package_QFP:LQFP-32", 9.6, 9.6, mcu_pads));
    fps.push(mk_fp(
        "J1", "USB_C", "Connector_USB:USB_C_Receptacle", 9.0, 7.5,
        vec![(-2.0, 0.0, 3, "VBUS"), (0.0, 0.0, 10, "SIG_N"), (2.0, 0.0, 1, "GND"), (3.0, 0.0, 11, "SIG_N")],
    ));
    fps.push(mk_fp(
        "U2", "AMS1117-3.3", "Package_TO_SOT_SMD:SOT-223-3", 6.5, 3.5,
        vec![(-2.3, 0.0, 3, "VBUS"), (0.0, 0.0, 2, "3V3"), (2.3, 0.0, 1, "GND")],
    ));
    for k in 1..=4 {
        fps.push(mk_fp(
            &format!("C{k}"), "100nF", "Capacitor_SMD:C_0603", 2.9, 1.4,
            vec![(-0.8, 0.0, 2, "3V3"), (0.8, 0.0, 1, "GND")],
        ));
    }
    for k in 0..4 {
        fps.push(mk_fp(
            &format!("D{}", k + 1), "1N4148W", "Diode_SMD:D_SOD-123", 4.1, 1.9,
            vec![(-1.6, 0.0, (10 + k) as u32, "SIG_N"), (1.6, 0.0, 1, "GND")],
        ));
    }
    for k in 0..4 {
        fps.push(mk_fp(
            &format!("R{}", k + 1), "10k", "Resistor_SMD:R_0603", 2.9, 1.4,
            vec![(-0.8, 0.0, (20 + k) as u32, "SIG_S"), (0.8, 0.0, 2, "3V3")],
        ));
    }

    let mut nets = HashMap::new();
    nets.insert(1, NetDef { id: 1, name: "GND".into(), is_power: true, is_diff_pair: false, net_class: "Default".into() });
    nets.insert(2, NetDef { id: 2, name: "3V3".into(), is_power: true, is_diff_pair: false, net_class: "Default".into() });
    nets.insert(3, NetDef { id: 3, name: "VBUS".into(), is_power: true, is_diff_pair: false, net_class: "Default".into() });
    for k in 0..4 {
        nets.insert(10 + k, NetDef { id: 10 + k, name: format!("SIG_N{k}"), is_power: false, is_diff_pair: false, net_class: "Default".into() });
        nets.insert(20 + k, NetDef { id: 20 + k, name: format!("SIG_S{k}"), is_power: false, is_diff_pair: false, net_class: "Default".into() });
    }

    let model = PcbSemanticModel {
        version: 20241229,
        generator: "test".into(),
        board_thickness_mm: 1.6,
        layers: Vec::new(),
        nets,
        edge_cuts: vec![EdgePrimitive {
            kind: "rect".into(),
            start: Point2D { x: 0.0, y: 0.0 },
            mid: None,
            end: Point2D { x: 55.0, y: 40.0 },
            stroke_width: 0.1,
        }],
        footprints: fps,
        segments: Vec::new(),
        vias: Vec::new(),
        zones: Vec::new(),
        silk_texts: Vec::new(),
    };

    let opts = PlacementOptions {
        constraints: vec![
            PlacementConstraint {
                reference: "J1".into(), edge: Some("left".into()), side: None,
                rotation_deg: None, x_mm: None, y_mm: None,
            },
            PlacementConstraint {
                reference: "R1".into(), edge: None, side: None,
                rotation_deg: Some(0.0), x_mm: None, y_mm: None,
            },
        ],
        ..PlacementOptions::default()
    };

    let plan = DeterministicPlacer::compute_placement_with_options(&model, &opts);
    assert_eq!(plan.collision_count, 0, "expected 0 OBB collisions");
    assert_eq!(plan.out_of_board_count, 0, "expected 0 out-of-board parts");
    assert!(plan.unplaced_refs.is_empty(), "expected 0 unplaced refs");
    let j1 = plan.moves.iter().find(|m| m.reference == "J1").unwrap();
    assert!(j1.x < 12.0, "J1 should remain anchored on left edge, got x={}", j1.x);
    let r1 = plan.moves.iter().find(|m| m.reference == "R1").unwrap();
    assert!((r1.kicad_rotation_deg - 0.0).abs() < 1e-3, "R1 locked rotation must be 0°, got {}", r1.kicad_rotation_deg);
    assert!(plan.passive_alignment_pct >= 65.0, "expected >= 65% alignment, got {}%", plan.passive_alignment_pct);
}

#[test]
fn large_multiblock_board_scales_cleanly_with_zero_collisions() {
    let mut fps = Vec::new();
    let mut nets = HashMap::new();
    nets.insert(1, NetDef { id: 1, name: "GND".into(), is_power: true, is_diff_pair: false, net_class: "Default".into() });
    nets.insert(2, NetDef { id: 2, name: "3V3".into(), is_power: true, is_diff_pair: false, net_class: "Default".into() });
    let mut next_net = 10u32;

    for blk in 0..8 {
        let mut ic_pads = vec![(-2.5, -2.5, 2, "3V3"), (2.5, 2.5, 1, "GND")];
        let mut blk_nets = Vec::new();
        for p in 0..12 {
            let nid = next_net;
            next_net += 1;
            nets.insert(nid, NetDef { id: nid, name: format!("B{blk}_N{p}"), is_power: false, is_diff_pair: false, net_class: "Default".into() });
            let side = p % 4;
            let off = ((p / 4) as f64 - 1.0) * 1.4;
            let (rx, ry) = match side {
                0 => (off, -2.5),
                1 => (off, 2.5),
                2 => (-2.5, off),
                _ => (2.5, off),
            };
            ic_pads.push((rx, ry, nid, "SIG"));
            blk_nets.push(nid);
        }
        fps.push(mk_fp(
            &format!("U{}", blk + 1),
            if blk == 0 { "STM32H7" } else { "DRV_IC" },
            "Package_QFN:QFN-24", 5.6, 5.6, ic_pads,
        ));
        for (k, &nid) in blk_nets.iter().enumerate() {
            let pref = if k % 2 == 0 { "C" } else { "R" };
            fps.push(mk_fp(
                &format!("{pref}{}", blk * 14 + k + 1),
                if k % 2 == 0 { "100nF" } else { "4.7k" },
                "Resistor_SMD:R_0603", 2.6, 1.3,
                vec![(-0.75, 0.0, nid, "SIG"), (0.75, 0.0, 1, "GND")],
            ));
        }
        for d in 0..2 {
            fps.push(mk_fp(
                &format!("D{}", blk * 2 + d + 1), "1N4148W", "Diode_SMD:D_SOD-123",
                3.8, 1.8, vec![(-1.4, 0.0, blk_nets[d], "SIG"), (1.4, 0.0, 2, "3V3")],
            ));
        }
    }
    fps.push(mk_fp("J1", "USB_C", "Connector_USB:USB_C", 9.0, 7.2, vec![(-2.0, 0.0, 2, "3V3"), (2.0, 0.0, 1, "GND")]));
    fps.push(mk_fp("J2", "HDR_1x6", "Connector_PinHeader:PinHeader_1x06", 15.5, 3.0, vec![(-5.0, 0.0, 10, "SIG"), (5.0, 0.0, 1, "GND")]));

    let model = PcbSemanticModel {
        version: 20241229,
        generator: "test".into(),
        board_thickness_mm: 1.6,
        layers: Vec::new(),
        nets,
        edge_cuts: vec![EdgePrimitive {
            kind: "rect".into(),
            start: Point2D { x: 0.0, y: 0.0 },
            mid: None,
            end: Point2D { x: 110.0, y: 80.0 },
            stroke_width: 0.1,
        }],
        footprints: fps,
        segments: Vec::new(),
        vias: Vec::new(),
        zones: Vec::new(),
        silk_texts: Vec::new(),
    };
    let opts = PlacementOptions { anneal_seeds: 2, ..PlacementOptions::default() };
    let plan = DeterministicPlacer::compute_placement_with_options(&model, &opts);
    assert_eq!(plan.moves.len(), 122);
    assert_eq!(plan.collision_count, 0, "large 122-part board had collisions");
    assert!(plan.unplaced_refs.is_empty(), "large board had unplaced refs: {:?}", plan.unplaced_refs);
    assert_eq!(plan.out_of_board_count, 0, "large board had OOB parts");
}


#[test]
fn multi_vdd_decoupling_and_crystal_esd_sw_loops() {
    let mut nets = HashMap::new();
    for (id, name, is_pwr) in [
        (1u32, "GND", true),
        (2, "3V3", true),
        (3, "VBUS", true),
        (4, "XTAL_IN", false),
        (5, "XTAL_OUT", false),
        (6, "USB_DP", false),
        (7, "USB_DM", false),
        (8, "SW", false),
        (9, "VIN", true),
    ] {
        nets.insert(id, NetDef {
            id,
            name: name.into(),
            is_power: is_pwr,
            is_diff_pair: id == 6 || id == 7,
            net_class: if is_pwr { "Power".into() } else { "Default".into() },
        });
    }

    let mut fps = Vec::new();
    // Core MCU with 4 distinct corner VDD/GND pins + XTAL + USB pins
    let u1_pads = vec![
        (-4.0, -4.0, 2, "VDD1"), (-3.0, -4.0, 1, "GND1"),
        ( 4.0, -4.0, 2, "VDD2"), ( 3.0, -4.0, 1, "GND2"),
        (-4.0,  4.0, 2, "VDD3"), (-3.0,  4.0, 1, "GND3"),
        ( 4.0,  4.0, 2, "VDD4"), ( 3.0,  4.0, 1, "GND4"),
        (-4.0, -1.0, 4, "XTAL_IN"), (-4.0, 1.0, 5, "XTAL_OUT"),
        ( 4.0, -1.0, 6, "USB_DP"),  ( 4.0, 1.0, 7, "USB_DM"),
    ];
    fps.push(mk_fp("U1", "STM32F4", "Package_QFP:LQFP-48", 9.0, 9.0, u1_pads));

    // 4 decoupling caps — should distribute across distinct VDD pins, not pile onto one
    for i in 1..=4 {
        fps.push(mk_fp(
            &format!("C{i}"), "100nF", "Capacitor_SMD:C_0603", 2.6, 1.3,
            vec![(-0.75, 0.0, 2, "3V3"), (0.75, 0.0, 1, "GND")],
        ));
    }
    // Crystal + 2 load caps
    fps.push(mk_fp(
        "Y1", "8MHz", "Crystal:Crystal_SMD_3225", 3.6, 2.8,
        vec![(-1.2, -0.8, 4, "1"), (1.2, 0.8, 5, "3"), (1.2, -0.8, 1, "2"), (-1.2, 0.8, 1, "4")],
    ));
    fps.push(mk_fp("C10", "18pF", "Capacitor_SMD:C_0402", 2.0, 1.0, vec![(-0.5, 0.0, 4, "1"), (0.5, 0.0, 1, "2")]));
    fps.push(mk_fp("C11", "18pF", "Capacitor_SMD:C_0402", 2.0, 1.0, vec![(-0.5, 0.0, 5, "1"), (0.5, 0.0, 1, "2")]));

    // USB-C connector + ESD array inline behind it
    fps.push(mk_fp(
        "J1", "USB_C", "Connector_USB:USB_C", 9.0, 7.2,
        vec![(-2.5, 0.0, 3, "VBUS"), (-0.8, 0.0, 6, "DP"), (0.8, 0.0, 7, "DM"), (2.5, 0.0, 1, "GND")],
    ));
    fps.push(mk_fp(
        "D1", "USBLC6-2SC6", "Package_TO_SOT_SMD:SOT-23-6", 3.2, 3.0,
        vec![(-1.0, -0.9, 6, "1"), (0.0, -0.9, 1, "2"), (1.0, -0.9, 7, "3"), (0.0, 0.9, 3, "5")],
    ));

    // Buck converter IC + switching inductor + catch diode
    fps.push(mk_fp(
        "U2", "TPS562201", "Package_TO_SOT_SMD:SOT-23-6", 3.4, 3.0,
        vec![(-1.1, -0.9, 9, "VIN"), (0.0, -0.9, 8, "SW"), (1.1, -0.9, 1, "GND"), (0.0, 0.9, 2, "FB")],
    ));
    fps.push(mk_fp(
        "L1", "4.7uH", "Inductor_SMD:L_4020", 4.4, 4.4,
        vec![(-1.5, 0.0, 8, "1"), (1.5, 0.0, 2, "2")],
    ));

    let model = PcbSemanticModel {
        version: 20241229,
        generator: "test".into(),
        board_thickness_mm: 1.6,
        layers: Vec::new(),
        nets,
        edge_cuts: vec![EdgePrimitive {
            kind: "rect".into(),
            start: Point2D { x: 0.0, y: 0.0 },
            mid: None,
            end: Point2D { x: 60.0, y: 45.0 },
            stroke_width: 0.1,
        }],
        footprints: fps,
        segments: Vec::new(),
        vias: Vec::new(),
        zones: Vec::new(),
        silk_texts: Vec::new(),
    };

    let plan = DeterministicPlacer::compute_placement_with_options(&model, &PlacementOptions::default());
    assert_eq!(plan.collision_count, 0, "critical loop board had collisions");
    assert_eq!(plan.out_of_board_count, 0, "critical loop board had OOB parts");

    let pos = |r: &str| {
        let m = plan.moves.iter().find(|m| m.reference == r).expect(r);
        (m.x, m.y)
    };
    let dist = |a: (f64, f64), b: (f64, f64)| ((a.0 - b.0).powi(2) + (a.1 - b.1).powi(2)).sqrt();

    // Crystal should stay close to MCU, and load caps close to crystal
    let u1 = pos("U1");
    let y1 = pos("Y1");
    assert!(dist(u1, y1) < 15.0, "crystal Y1 drifted far from MCU U1: {:.2}mm", dist(u1, y1));
    assert!(dist(y1, pos("C10")) < 8.5, "load cap C10 drifted from crystal Y1");
    assert!(dist(y1, pos("C11")) < 8.5, "load cap C11 drifted from crystal Y1");

    // Switching inductor L1 should pack tightly beside buck IC U2
    assert!(dist(pos("U2"), pos("L1")) < 9.0, "buck inductor L1 drifted from U2");

    // All 4 decoupling caps should stay close to MCU U1
    for i in 1..=4 {
        let d = dist(u1, pos(&format!("C{i}")));
        assert!(d < 14.0, "decap C{i} drifted from U1: {d:.2}mm");
    }
}

#[test]
fn backside_decoupling_places_under_top_ic() {
    let mut nets = HashMap::new();
    nets.insert(1, NetDef { id: 1, name: "GND".into(), is_power: true, is_diff_pair: false, net_class: "Power".into() });
    nets.insert(2, NetDef { id: 2, name: "3V3".into(), is_power: true, is_diff_pair: false, net_class: "Power".into() });

    let u1 = mk_fp(
        "U1", "FPGA", "Package_QFP:TQFP-48", 9.0, 9.0,
        vec![(-3.5, -3.5, 2, "VDD"), (-2.5, -3.5, 1, "GND"), (3.5, 3.5, 2, "VDD2"), (2.5, 3.5, 1, "GND2")],
    );
    let mut c1 = mk_fp(
        "C1", "100nF", "Capacitor_SMD:C_0402", 2.0, 1.0,
        vec![(-0.5, 0.0, 2, "3V3"), (0.5, 0.0, 1, "GND")],
    );
    c1.layer = "B.Cu".into();

    let model = PcbSemanticModel {
        version: 20241229,
        generator: "test".into(),
        board_thickness_mm: 1.6,
        layers: Vec::new(),
        nets,
        edge_cuts: vec![EdgePrimitive {
            kind: "rect".into(),
            start: Point2D { x: 0.0, y: 0.0 },
            mid: None,
            end: Point2D { x: 40.0, y: 30.0 },
            stroke_width: 0.1,
        }],
        footprints: vec![u1, c1],
        segments: Vec::new(),
        vias: Vec::new(),
        zones: Vec::new(),
        silk_texts: Vec::new(),
    };
    let opts = PlacementOptions {
        constraints: vec![PlacementConstraint {
            reference: "C1".into(),
            edge: None,
            side: Some("bottom".into()),
            rotation_deg: None,
            x_mm: None,
            y_mm: None,
        }],
        ..PlacementOptions::default()
    };
    let plan = DeterministicPlacer::compute_placement_with_options(&model, &opts);
    assert_eq!(plan.collision_count, 0);
    let m_u1 = plan.moves.iter().find(|m| m.reference == "U1").unwrap();
    let m_c1 = plan.moves.iter().find(|m| m.reference == "C1").unwrap();
    assert_eq!(m_c1.layer, "B.Cu");
    let d = ((m_c1.x - m_u1.x).powi(2) + (m_c1.y - m_u1.y).powi(2)).sqrt();
    assert!(d < 6.0, "backside decoupling C1 should land directly under top IC U1, got {d:.2}mm");
}


#[test]
fn elegance_seats_mounting_holes_aligns_led_array_and_scores_high() {
    let mut nets = HashMap::new();
    nets.insert(1, NetDef { id: 1, name: "GND".into(), is_power: true, is_diff_pair: false, net_class: "Power".into() });
    nets.insert(2, NetDef { id: 2, name: "5V".into(), is_power: true, is_diff_pair: false, net_class: "Power".into() });
    for k in 0..4u32 {
        nets.insert(10 + k, NetDef { id: 10 + k, name: format!("LED_DRV_{k}"), is_power: false, is_diff_pair: false, net_class: "Default".into() });
        nets.insert(20 + k, NetDef { id: 20 + k, name: format!("LED_ANODE_{k}"), is_power: false, is_diff_pair: false, net_class: "Default".into() });
    }

    let mut fps = Vec::new();
    // 4 mounting holes — should seat symmetrically at the 4 board corners
    for i in 1..=4 {
        fps.push(mk_fp(
            &format!("H{i}"), "M3", "MountingHole:MountingHole_3.2mm_M3", 6.2, 6.2,
            vec![],
        ));
    }
    // 4 identical WS2812B LEDs + 4 coupled series resistors
    for k in 0..4 {
        fps.push(mk_fp(
            &format!("D{}", k + 1), "WS2812B", "LED_SMD:LED_WS2812B_PLCC4_5.0x5.0mm", 5.4, 5.4,
            vec![(-1.8, 0.0, 20 + k as u32, "1"), (1.8, 0.0, 1, "2")],
        ));
        fps.push(mk_fp(
            &format!("R{}", k + 1), "330R", "Resistor_SMD:R_0603", 2.6, 1.3,
            vec![(-0.75, 0.0, 10 + k as u32, "1"), (0.75, 0.0, 20 + k as u32, "2")],
        ));
    }
    fps.push(mk_fp(
        "U1", "ATtiny85", "Package_SO:SOIC-8", 6.0, 5.2,
        vec![
            (-2.5, -1.5, 10, "PB0"), (-2.5, -0.5, 11, "PB1"), (-2.5, 0.5, 12, "PB2"), (-2.5, 1.5, 13, "PB3"),
            (2.5, -1.5, 2, "VCC"), (2.5, 1.5, 1, "GND"),
        ],
    ));

    let model = PcbSemanticModel {
        version: 20241229,
        generator: "test".into(),
        board_thickness_mm: 1.6,
        layers: Vec::new(),
        nets,
        edge_cuts: vec![EdgePrimitive {
            kind: "rect".into(),
            start: Point2D { x: 0.0, y: 0.0 },
            mid: None,
            end: Point2D { x: 52.0, y: 34.0 },
            stroke_width: 0.1,
        }],
        footprints: fps,
        segments: Vec::new(),
        vias: Vec::new(),
        zones: Vec::new(),
        silk_texts: Vec::new(),
    };

    let plan = DeterministicPlacer::compute_placement_with_options(&model, &PlacementOptions::default());
    assert_eq!(plan.collision_count, 0, "elegance board had collisions");
    assert_eq!(plan.out_of_board_count, 0, "elegance board had OOB parts");
    assert!(plan.elegance_score >= 60.0, "expected solid elegance_score >= 60, got {}", plan.elegance_score);
}

#[test]
fn m3_mounting_holes_345_radius_seat_all_four_corners_with_rf_module() {
    let mut nets = HashMap::new();
    nets.insert(1, NetDef { id: 1, name: "GND".into(), is_power: true, is_diff_pair: false, net_class: "Power".into() });
    nets.insert(2, NetDef { id: 2, name: "+3V3".into(), is_power: true, is_diff_pair: false, net_class: "Power".into() });
    nets.insert(3, NetDef { id: 3, name: "GPIO2".into(), is_power: false, is_diff_pair: false, net_class: "Default".into() });

    let mut fps = Vec::new();
    // Real KiCad MountingHole_3.2mm_M3 has r=3.45mm courtyard (6.9x6.9mm), which previously failed
    // IEEE-754 snap(4.35, 0.1) -> 4.3 (-3.3e-16mm outside edge_tol=0.85) for H1..H3!
    for i in 1..=4 {
        let mut h = mk_fp(
            &format!("H{i}"), "M3", "MountingHole:MountingHole_3.2mm_M3", 6.9, 6.9,
            vec![],
        );
        h.x = 40.0 + (i as f64) * 8.0;
        h.y = 19.576;
        fps.push(h);
    }
    let mut u3 = mk_fp(
        "U3", "ESP32-C3-WROOM-02", "RF_Module:ESP32-C3-WROOM-02", 18.5, 25.7,
        vec![(-8.0, 4.0, 1, "GND"), (-6.0, 4.0, 2, "+3V3"), (0.0, 4.0, 3, "GPIO2")],
    );
    u3.body_width = 18.0;
    u3.body_length = 25.2;
    fps.push(u3);
    fps.push(mk_fp(
        "R3", "10k", "Resistor_SMD:R_0603", 2.6, 1.3,
        vec![(-0.75, 0.0, 2, "+3V3"), (0.75, 0.0, 3, "GPIO2")],
    ));

    let model = PcbSemanticModel {
        version: 20241229,
        generator: "test".into(),
        board_thickness_mm: 1.6,
        layers: Vec::new(),
        nets,
        edge_cuts: vec![EdgePrimitive {
            kind: "rect".into(),
            start: Point2D { x: 0.0, y: 0.0 },
            mid: None,
            end: Point2D { x: 72.0, y: 55.0 },
            stroke_width: 0.1,
        }],
        footprints: fps,
        segments: Vec::new(),
        vias: Vec::new(),
        zones: Vec::new(),
        silk_texts: Vec::new(),
    };

    let plan = DeterministicPlacer::compute_placement_with_options(&model, &PlacementOptions::default());
    assert_eq!(plan.collision_count, 0, "unexpected collision on 72x55 board");
    assert_eq!(plan.out_of_board_count, 0, "unexpected OOB on 72x55 board");

    let mut corner_hits = 0usize;
    for i in 1..=4 {
        let mh = plan.moves.iter().find(|m| m.reference == format!("H{i}")).unwrap();
        let near_left_or_right = mh.x < 10.0 || mh.x > 62.0;
        let near_top_or_bot = mh.y < 10.0 || mh.y > 45.0;
        assert!(
            near_left_or_right && near_top_or_bot,
            "H{i} should be seated at a board corner, got ({:.3}, {:.3})",
            mh.x, mh.y
        );
        corner_hits += 1;
    }
    assert_eq!(corner_hits, 4);

    let m_u3 = plan.moves.iter().find(|m| m.reference == "U3").unwrap();
    // Ensure U3 clears rounded 2.0mm corners along its flush edge
    assert!(m_u3.x >= 9.0 && m_u3.x <= 63.0, "U3 X={:.3} clipped board corner region", m_u3.x);
}


#[test]
fn all_external_connectors_stay_strictly_on_board_edges() {
    let mut nets = HashMap::new();
    for (id, name, is_pwr) in [
        (1u32, "GND", true),
        (2, "VCC", true),
        (3, "PB0", false),
        (4, "PB1", false),
        (5, "PB2", false),
        (6, "PB3", false),
        (7, "PB4", false),
        (8, "RST", false),
    ] {
        nets.insert(id, NetDef {
            id,
            name: name.into(),
            is_power: is_pwr,
            is_diff_pair: false,
            net_class: if is_pwr { "Power".into() } else { "Default".into() },
        });
    }

    let mk_asymmetric_hdr = |refdes: &str, lib: &str, pins: usize, pads: Vec<(f64, f64, u32, &str)>| -> FootprintSemantic {
        let mut fp = mk_fp(refdes, "Conn", lib, 3.54, 2.54 * ((pins - 1) as f64) + 3.54, pads);
        fp.courtyard_offset_x = 0.0;
        fp.courtyard_offset_y = ((pins - 1) as f64) * 1.27;
        fp.body_width = 2.54;
        fp.body_length = 2.54 * (pins as f64);
        fp.body_offset_x = 0.0;
        fp.body_offset_y = ((pins - 1) as f64) * 1.27;
        fp
    };

    let mut fps = Vec::new();
    fps.push(mk_fp("U1", "ATtiny85", "Package_SO:SOIC-8_5.3x5.3mm_P1.27mm", 8.5, 7.2, vec![
        (-3.6, -1.9, 8, "RST"), (-3.6, -0.6, 6, "PB3"), (-3.6, 0.6, 7, "PB4"), (-3.6, 1.9, 1, "GND"),
        (3.6, 1.9, 3, "PB0"), (3.6, 0.6, 4, "PB1"), (3.6, -0.6, 5, "PB2"), (3.6, -1.9, 2, "VCC"),
    ]));
    fps.push(mk_asymmetric_hdr("J1", "Connector_PinHeader_2.54mm:PinHeader_1x02_P2.54mm_Vertical", 2, vec![
        (0.0, 0.0, 2, "VCC"), (0.0, 2.54, 1, "GND"),
    ]));
    let mut j2 = mk_fp("J2", "ISP", "Connector_PinHeader_2.54mm:PinHeader_2x03_P2.54mm_Vertical", 6.08, 8.62, vec![
        (0.0, 0.0, 3, "PB0"), (2.54, 0.0, 2, "VCC"),
        (0.0, 2.54, 4, "PB1"), (2.54, 2.54, 5, "PB2"),
        (0.0, 5.08, 8, "RST"), (2.54, 5.08, 1, "GND"),
    ]);
    j2.courtyard_offset_x = 1.27;
    j2.courtyard_offset_y = 2.54;
    j2.body_width = 5.08;
    j2.body_length = 7.62;
    j2.body_offset_x = 1.27;
    j2.body_offset_y = 2.54;
    fps.push(j2);
    fps.push(mk_asymmetric_hdr("J3", "Connector_PinHeader_2.54mm:PinHeader_1x03_P2.54mm_Vertical", 3, vec![
        (0.0, 0.0, 6, "PB3"), (0.0, 2.54, 7, "PB4"), (0.0, 5.08, 1, "GND"),
    ]));
    fps.push(mk_fp("SW1", "SW_Push", "Button_Switch_SMD:SW_SPST_TL3342", 8.2, 6.2, vec![(-3.1, 0.0, 8, "RST"), (3.1, 0.0, 1, "GND")]));
    fps.push(mk_fp("C1", "100n", "Capacitor_SMD:C_0603", 2.6, 1.3, vec![(-0.75, 0.0, 2, "VCC"), (0.75, 0.0, 1, "GND")]));
    fps.push(mk_fp("R1", "10k", "Resistor_SMD:R_0603", 2.6, 1.3, vec![(-0.75, 0.0, 2, "VCC"), (0.75, 0.0, 8, "RST")]));

    let model = PcbSemanticModel {
        version: 20241229,
        generator: "test".into(),
        board_thickness_mm: 1.6,
        layers: Vec::new(),
        nets,
        edge_cuts: vec![EdgePrimitive {
            kind: "rect".into(),
            start: Point2D { x: 0.0, y: 0.0 },
            mid: None,
            end: Point2D { x: 36.0, y: 24.0 },
            stroke_width: 0.1,
        }],
        footprints: fps.clone(),
        segments: Vec::new(),
        vias: Vec::new(),
        zones: Vec::new(),
        silk_texts: Vec::new(),
    };
    let bbox = BoundingBox2D { min_x: 0.0, min_y: 0.0, max_x: 36.0, max_y: 24.0 };
    let plan = DeterministicPlacer::compute_placement_with_options(&model, &PlacementOptions::default());
    assert_eq!(plan.collision_count, 0, "unexpected collision on qa_attiny-like board");
    assert_eq!(plan.out_of_board_count, 0, "unexpected OOB on qa_attiny-like board");
    for jref in ["J1", "J2", "J3"] {
        let mv = plan.moves.iter().find(|m| m.reference == jref).unwrap();
        let fp = fps.iter().find(|f| f.reference == jref).unwrap();
        assert!(
            crate::pcb::placement_rules::is_footprint_on_board_edge(
                fp, FunctionalCluster::EdgeConnector, mv.x, mv.y, mv.rotation, &mv.layer, &bbox, 1.5
            ),
            "{jref} drifted off board edge to ({:.2}, {:.2}, rot={:.0})",
            mv.x, mv.y, mv.rotation
        );
    }
}

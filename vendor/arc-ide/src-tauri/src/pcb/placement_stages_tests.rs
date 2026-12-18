//! End-to-end tests for the 7-Stage Professional PCB Placement Pipeline, KiCad RefDes
//! Taxonomy, Studio Multi-Tier Horizontal Rails, Branch-and-Bound LNS, and Above-Body Silkscreen.

use std::collections::HashMap;

use crate::pcb::model::{EdgePrimitive, FootprintSemantic, LayerDef, NetDef, PadSemantic, PcbSemanticModel, Point2D};
use crate::pcb::placement::{DeterministicPlacer, PlacementOptions};
use crate::pcb::placement_rules::classify_footprint;
use crate::pcb::placement_stages::{classify_kicad_part_stage, PlacementFreedom, PlacementStageId};
use crate::pcb::silkscreen_engine::auto_place_production_silkscreen;

fn fp_with(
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
        x: 25.0,
        y: 18.0,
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
                width: 0.5,
                height: 0.5,
                drill_diameter: None,
                layers: vec!["F.Cu".into()],
                net_id: nid,
                net_name: nname.into(),
            })
            .collect(),
    }
}

#[test]
fn classifies_standard_kicad_components_into_seven_professional_stages() {
    let h1 = fp_with("H1", "MountingHole", "MountingHole:MountingHole_3.2mm_M3", 5.5, 5.5, vec![]);
    let j1 = fp_with("J1", "USB_C_Receptacle", "Connector_USB:USB_C_Receptacle_HRO_TYPE-C", 9.5, 8.0, vec![(-1.0, 2.0, 2, "VBUS"), (1.0, 2.0, 1, "GND")]);
    let f1 = fp_with("F1", "500mA", "Fuse:Fuse_0805", 2.8, 1.6, vec![(-0.8, 0.0, 2, "VBUS"), (0.8, 0.0, 3, "VBUS_F")]);
    let d1 = fp_with("D1", "SS34", "Diode_SMD:D_SMA", 5.2, 2.9, vec![(-2.0, 0.0, 3, "VBUS_F"), (2.0, 0.0, 4, "+5V")]);
    let u3 = fp_with("U3", "ESP32-WROOM-32", "RF_Module:ESP32-WROOM-32", 18.0, 25.5, vec![(-8.0, 0.0, 5, "+3V3"), (8.0, 0.0, 1, "GND")]);
    let y1 = fp_with("Y1", "40MHz", "Crystal:Crystal_SMD_3225", 3.6, 2.9, vec![(-1.0, 0.0, 10, "XTAL_P"), (1.0, 0.0, 11, "XTAL_N")]);
    let c1 = fp_with("C1", "100nF", "Capacitor_SMD:C_0603_1608Metric", 2.4, 1.4, vec![(-0.8, 0.0, 5, "+3V3"), (0.8, 0.0, 1, "GND")]);
    let u4 = fp_with("U4", "BME280", "Package_LGA:Bosch_LGA-8_2.5x2.5mm", 3.0, 3.0, vec![(-1.0, 0.0, 12, "SDA"), (1.0, 0.0, 13, "SCL")]);
    let sw1 = fp_with("SW1", "SW_Push", "Button_Switch_SMD:SW_SPST_TL3342", 6.5, 5.5, vec![(-2.5, 0.0, 14, "BTN1"), (2.5, 0.0, 1, "GND")]);
    let d2 = fp_with("D2", "LED_Green", "LED_SMD:LED_0603_1608Metric", 2.4, 1.4, vec![(-0.8, 0.0, 15, "LED1"), (0.8, 0.0, 1, "GND")]);
    let tp1 = fp_with("TP1", "TestPoint", "TestPoint:TestPoint_Pad_1.0mm", 1.4, 1.4, vec![(0.0, 0.0, 5, "+3V3")]);

    assert_eq!(classify_kicad_part_stage(&h1, classify_footprint(&h1)).stage, PlacementStageId::Stage1MechanicalOutline);
    assert_eq!(classify_kicad_part_stage(&j1, classify_footprint(&j1)).stage, PlacementStageId::Stage2ConnectorsInterfaces);
    assert_eq!(classify_kicad_part_stage(&f1, classify_footprint(&f1)).stage, PlacementStageId::Stage3PowerCircuitry);
    assert_eq!(classify_kicad_part_stage(&d1, classify_footprint(&d1)).stage, PlacementStageId::Stage3PowerCircuitry);
    assert_eq!(classify_kicad_part_stage(&u3, classify_footprint(&u3)).stage, PlacementStageId::Stage4CriticalCoreIcs);
    assert_eq!(classify_kicad_part_stage(&y1, classify_footprint(&y1)).stage, PlacementStageId::Stage5CriticalSupporting);
    assert_eq!(classify_kicad_part_stage(&c1, classify_footprint(&c1)).stage, PlacementStageId::Stage5CriticalSupporting);
    assert_eq!(classify_kicad_part_stage(&u4, classify_footprint(&u4)).stage, PlacementStageId::Stage6FunctionalBlocks);
    assert_eq!(classify_kicad_part_stage(&sw1, classify_footprint(&sw1)).stage, PlacementStageId::Stage6FunctionalBlocks);
    assert_eq!(classify_kicad_part_stage(&d2, classify_footprint(&d2)).stage, PlacementStageId::Stage7RemainingPassivesCleanup);
    let tp_tax = classify_kicad_part_stage(&tp1, classify_footprint(&tp1));
    assert_eq!(tp_tax.stage, PlacementStageId::Stage7RemainingPassivesCleanup);
    assert_eq!(tp_tax.freedom, PlacementFreedom::Highest);
}

#[test]
fn staged_studio_pipeline_produces_legal_seven_stage_traced_iot_board() {
    let mut nets = HashMap::new();
    for (id, name, pwr) in [
        (1, "GND", true), (2, "VBUS", true), (3, "+3V3", true),
        (4, "CC1", false), (5, "CC2", false), (6, "SDA", false), (7, "SCL", false),
        (8, "LED1", false), (9, "LED2", false), (10, "BTN1", false), (11, "BTN2", false),
        (12, "TX", false), (13, "RX", false),
    ] {
        nets.insert(id, NetDef { id, name: name.into(), is_power: pwr, is_diff_pair: false, net_class: "Default".into() });
    }
    let footprints = vec![
        fp_with("H1", "MH", "MountingHole:MountingHole_3.2mm", 4.5, 4.5, vec![]),
        fp_with("H2", "MH", "MountingHole:MountingHole_3.2mm", 4.5, 4.5, vec![]),
        fp_with("H3", "MH", "MountingHole:MountingHole_3.2mm", 4.5, 4.5, vec![]),
        fp_with("H4", "MH", "MountingHole:MountingHole_3.2mm", 4.5, 4.5, vec![]),
        fp_with("U3", "ESP32-WROOM-32", "RF_Module:ESP32-WROOM-32", 18.0, 20.0, vec![
            (-8.5, 4.0, 12, "TX"), (-8.5, 6.0, 13, "RX"), (-4.0, 9.5, 6, "SDA"), (0.0, 9.5, 7, "SCL"),
            (4.0, 9.5, 8, "LED1"), (6.0, 9.5, 9, "LED2"), (-2.0, 9.5, 10, "BTN1"), (2.0, 9.5, 11, "BTN2"),
            (8.5, 4.0, 3, "+3V3"), (8.5, 6.0, 1, "GND"),
        ]),
        fp_with("J1", "USB_C", "Connector_USB:USB_C_Receptacle", 9.0, 7.5, vec![
            (-2.0, 3.0, 2, "VBUS"), (-0.5, 3.0, 4, "CC1"), (0.5, 3.0, 5, "CC2"), (2.0, 3.0, 1, "GND"),
        ]),
        fp_with("J2", "Conn_01x04", "Connector_PinHeader_2.54mm:PinHeader_1x04_P2.54mm", 3.2, 11.0, vec![
            (0.0, -3.5, 3, "+3V3"), (0.0, -1.0, 12, "TX"), (0.0, 1.5, 13, "RX"), (0.0, 4.0, 1, "GND"),
        ]),
        fp_with("U2", "USBLC6", "Package_TO_SOT_SMD:SOT-23-6", 3.4, 3.0, vec![(-1.0, 0.0, 2, "VBUS"), (0.0, 0.0, 4, "CC1"), (1.0, 0.0, 1, "GND")]),
        fp_with("D1", "SS34", "Diode_SMD:D_SMA", 5.0, 2.8, vec![(-2.0, 0.0, 2, "VBUS"), (2.0, 0.0, 3, "+3V3")]),
        fp_with("U1", "AP2112K-3.3", "Package_TO_SOT_SMD:SOT-23-5", 3.4, 3.0, vec![(-1.0, 0.0, 2, "VBUS"), (0.0, 0.0, 1, "GND"), (1.0, 0.0, 3, "+3V3")]),
        fp_with("U4", "BME280", "Package_LGA:LGA-8", 3.0, 3.0, vec![(-1.0, 0.0, 6, "SDA"), (1.0, 0.0, 7, "SCL"), (0.0, 1.0, 3, "+3V3")]),
        fp_with("R1", "5.1k", "Resistor_SMD:R_0603_1608Metric", 2.4, 1.3, vec![(-0.8, 0.0, 4, "CC1"), (0.8, 0.0, 1, "GND")]),
        fp_with("R2", "5.1k", "Resistor_SMD:R_0603_1608Metric", 2.4, 1.3, vec![(-0.8, 0.0, 5, "CC2"), (0.8, 0.0, 1, "GND")]),
        fp_with("R4", "4.7k", "Resistor_SMD:R_0603_1608Metric", 2.4, 1.3, vec![(-0.8, 0.0, 6, "SDA"), (0.8, 0.0, 3, "+3V3")]),
        fp_with("R7", "4.7k", "Resistor_SMD:R_0603_1608Metric", 2.4, 1.3, vec![(-0.8, 0.0, 7, "SCL"), (0.8, 0.0, 3, "+3V3")]),
        fp_with("R5", "1k", "Resistor_SMD:R_0603_1608Metric", 2.4, 1.3, vec![(-0.8, 0.0, 8, "LED1"), (0.8, 0.0, 1, "GND")]),
        fp_with("R8", "1k", "Resistor_SMD:R_0603_1608Metric", 2.4, 1.3, vec![(-0.8, 0.0, 9, "LED2"), (0.8, 0.0, 1, "GND")]),
        fp_with("C1", "100nF", "Capacitor_SMD:C_0603_1608Metric", 2.4, 1.3, vec![(-0.8, 0.0, 3, "+3V3"), (0.8, 0.0, 1, "GND")]),
        fp_with("C2", "100nF", "Capacitor_SMD:C_0603_1608Metric", 2.4, 1.3, vec![(-0.8, 0.0, 3, "+3V3"), (0.8, 0.0, 1, "GND")]),
        fp_with("C3", "100nF", "Capacitor_SMD:C_0603_1608Metric", 2.4, 1.3, vec![(-0.8, 0.0, 3, "+3V3"), (0.8, 0.0, 1, "GND")]),
        fp_with("C4", "100nF", "Capacitor_SMD:C_0603_1608Metric", 2.4, 1.3, vec![(-0.8, 0.0, 3, "+3V3"), (0.8, 0.0, 1, "GND")]),
        fp_with("D2", "LED", "LED_SMD:LED_0603_1608Metric", 2.4, 1.3, vec![(-0.8, 0.0, 8, "LED1"), (0.8, 0.0, 1, "GND")]),
        fp_with("D3", "LED", "LED_SMD:LED_0603_1608Metric", 2.4, 1.3, vec![(-0.8, 0.0, 9, "LED2"), (0.8, 0.0, 1, "GND")]),
        fp_with("SW1", "SW_Push", "Button_Switch_SMD:SW_SPST_B3U", 5.5, 5.0, vec![(-2.0, 0.0, 10, "BTN1"), (2.0, 0.0, 1, "GND")]),
        fp_with("SW2", "SW_Push", "Button_Switch_SMD:SW_SPST_B3U", 5.5, 5.0, vec![(-2.0, 0.0, 11, "BTN2"), (2.0, 0.0, 1, "GND")]),
    ];

    let mut model = PcbSemanticModel {
        version: 20241229,
        generator: "test".into(),
        board_thickness_mm: 1.6,
        layers: vec![
            LayerDef { ordinal: 0, canonical_name: "F.Cu".into(), layer_type: "signal".into() },
            LayerDef { ordinal: 31, canonical_name: "B.Cu".into(), layer_type: "signal".into() },
        ],
        nets,
        edge_cuts: vec![
            EdgePrimitive { kind: "line".into(), start: Point2D { x: 0.0, y: 0.0 }, mid: None, end: Point2D { x: 64.0, y: 0.0 }, stroke_width: 0.1 },
            EdgePrimitive { kind: "line".into(), start: Point2D { x: 64.0, y: 0.0 }, mid: None, end: Point2D { x: 64.0, y: 48.0 }, stroke_width: 0.1 },
            EdgePrimitive { kind: "line".into(), start: Point2D { x: 64.0, y: 48.0 }, mid: None, end: Point2D { x: 0.0, y: 48.0 }, stroke_width: 0.1 },
            EdgePrimitive { kind: "line".into(), start: Point2D { x: 0.0, y: 48.0 }, mid: None, end: Point2D { x: 0.0, y: 0.0 }, stroke_width: 0.1 },
        ],
        footprints,
        segments: vec![],
        vias: vec![],
        zones: vec![],
        silk_texts: vec![],
    };

    let summary = DeterministicPlacer::compute_placement_with_options(&model, &PlacementOptions::default());
    assert_eq!(summary.collision_count, 0);
    assert_eq!(summary.out_of_board_count, 0);
    assert!(summary.unplaced_refs.is_empty());
    assert_eq!(summary.stage_traces.len(), 7);
    assert_eq!(summary.stage_traces[0].stage_index, 1);
    assert_eq!(summary.stage_traces[6].stage_index, 7);

    // Apply moves back to model & verify production above-body silkscreen runs cleanly.
    for mv in &summary.moves {
        if let Some(fp) = model.footprints.iter_mut().find(|f| f.reference == mv.reference) {
            fp.x = mv.x;
            fp.y = mv.y;
            fp.rotation = mv.rotation;
            fp.layer = mv.layer.clone();
        }
    }
    let silk = auto_place_production_silkscreen(&model);
    assert_eq!(silk.labels.len(), model.footprints.len());
    assert!(silk.zero_pad_overlap);
    assert!(silk.zero_silk_overlap);
}

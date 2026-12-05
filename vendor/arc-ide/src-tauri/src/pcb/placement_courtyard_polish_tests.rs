use std::collections::HashMap;

use crate::pcb::geometry::BoundingBox2D;
use crate::pcb::model::{EdgePrimitive, FootprintSemantic, NetDef, PadSemantic, PcbSemanticModel, Point2D};
use crate::pcb::placement_courtyard_polish::{polish_courtyards_generalized, snap_courtyard_edges_and_pairs};
use crate::pcb::placement_legalizer::PlacedState;
use crate::pcb::placement_profile::PlacementDensityMode;
use crate::pcb::placement_rules::FunctionalCluster;

fn mk_part(refdes: &str, x: f64, y: f64, w: f64, h: f64, pins: usize, base_net: u32) -> FootprintSemantic {
    FootprintSemantic {
        reference: refdes.into(), value: "PART".into(), library_link: "Gen:Pkg".into(),
        layer: "F.Cu".into(), x, y, rotation: 0.0, locked: false,
        courtyard_width: w, courtyard_length: h, courtyard_offset_x: 0.0, courtyard_offset_y: 0.0,
        body_width: w - 0.5, body_length: h - 0.5, body_offset_x: 0.0, body_offset_y: 0.0,
        body_height: 1.0, has_polarity_mark: false, has_3d_model: false,
        exclude_from_pos_or_bom: false, is_board_edge_cutout: false,
        model_offset_z_mm: 0.0, mating_outward_local_deg: None,
        courtyard_sub_boxes: Vec::new(),
        pads: (0..pins).map(|k| PadSemantic {
            number: format!("{}", k + 1), pad_type: "smd".into(), shape: "rect".into(),
            rel_x: if k % 2 == 0 { -w * 0.35 } else { w * 0.35 }, rel_y: (k as f64) * 0.25,
            rotation: 0.0, width: 0.6, height: 0.5, drill_diameter: None,
            layers: vec!["F.Cu".into()], net_id: base_net + k as u32, net_name: format!("N{}", base_net + k as u32),
        }).collect(),
    }
}

fn mk_state(fp_idx: usize, fp: &FootprintSemantic, cluster: FunctionalCluster) -> PlacedState {
    PlacedState {
        fp_idx, cluster, x: fp.x, y: fp.y, rot: 0.0, layer: "F.Cu".into(),
        locked: false, rot_locked: false, edge_locked: false, side_locked: false,
        has_tht: false, reason: "init".into(),
    }
}

#[test]
fn identical_multipin_courtyards_align_without_prefix_hardcoding() {
    let fps = vec![
        mk_part("X1", 14.0, 20.0, 3.4, 3.2, 5, 2),
        mk_part("VR2", 19.6, 21.1, 3.4, 3.2, 5, 10),
        mk_part("MOD3", 24.4, 19.6, 3.4, 3.2, 5, 20),
        mk_part("Z4", 30.2, 20.5, 3.4, 3.2, 5, 30),
    ];
    let mut states: Vec<PlacedState> = fps.iter().enumerate()
        .map(|(i, f)| mk_state(i, f, FunctionalCluster::PowerRegulation)).collect();
    let model = PcbSemanticModel {
        version: 20241229, generator: "test".into(), board_thickness_mm: 1.6, layers: Vec::new(),
        nets: HashMap::from([(1, NetDef { id: 1, name: "GND".into(), is_power: true, is_diff_pair: false, net_class: "Default".into() })]),
        edge_cuts: vec![EdgePrimitive { kind: "rect".into(), start: Point2D { x: 0.0, y: 0.0 }, mid: None, end: Point2D { x: 50.0, y: 40.0 }, stroke_width: 0.1 }],
        footprints: fps, segments: Vec::new(), vias: Vec::new(), zones: Vec::new(), silk_texts: Vec::new(),
    };
    let bbox = BoundingBox2D { min_x: 0.0, min_y: 0.0, max_x: 50.0, max_y: 40.0 };
    let rep = polish_courtyards_generalized(&model, &mut states, &bbox, 1.5, 0.25, 0.45, &[], PlacementDensityMode::Balanced);
    assert_eq!(rep.runs_aligned, 1);
    assert!(states.windows(2).all(|w| (w[0].y - w[1].y).abs() < 1e-6));
    let p: Vec<f64> = states.windows(2).map(|w| (w[1].x - w[0].x).abs()).collect();
    assert!(p.windows(2).all(|w| (w[0] - w[1]).abs() < 1e-6), "pitches differ: {p:?}");
}

#[test]
fn scattered_2x2_cluster_forms_clean_2d_courtyard_matrix() {
    let fps = vec![
        mk_part("A1", 18.0, 15.0, 3.0, 2.0, 3, 2),
        mk_part("B2", 24.1, 15.8, 3.0, 2.0, 3, 10),
        mk_part("C3", 18.7, 20.6, 3.0, 2.0, 3, 20),
        mk_part("D4", 23.6, 21.3, 3.0, 2.0, 3, 30),
    ];
    let mut states: Vec<PlacedState> = fps.iter().enumerate()
        .map(|(i, f)| mk_state(i, f, FunctionalCluster::AnalogSensorRf)).collect();
    let model = PcbSemanticModel {
        version: 20241229, generator: "test".into(), board_thickness_mm: 1.6, layers: Vec::new(),
        nets: HashMap::new(), edge_cuts: Vec::new(), footprints: fps,
        segments: Vec::new(), vias: Vec::new(), zones: Vec::new(), silk_texts: Vec::new(),
    };
    let bbox = BoundingBox2D { min_x: 0.0, min_y: 0.0, max_x: 50.0, max_y: 40.0 };
    let rep = polish_courtyards_generalized(&model, &mut states, &bbox, 1.5, 0.25, 0.45, &[], PlacementDensityMode::Balanced);
    assert!(rep.runs_aligned >= 1 || rep.matrices_aligned >= 1);
    let mut xs: Vec<f64> = states.iter().map(|s| (s.x * 4.0).round() / 4.0).collect();
    let mut ys: Vec<f64> = states.iter().map(|s| (s.y * 4.0).round() / 4.0).collect();
    xs.sort_by(|a, b| a.total_cmp(b)); xs.dedup_by(|a, b| (*a - *b).abs() < 1e-3);
    ys.sort_by(|a, b| a.total_cmp(b)); ys.dedup_by(|a, b| (*a - *b).abs() < 1e-3);
    assert!(xs.len() <= 2 && ys.len() <= 2, "expected 2x2 grid, got xs={xs:?} ys={ys:?}");
}

#[test]
fn mixed_size_courtyards_snap_flush_edges_cleanly() {
    let fps = vec![
        mk_part("IC_BIG", 20.0, 20.0, 6.0, 5.0, 8, 2),
        mk_part("AUX_SM", 20.4, 26.5, 3.0, 2.0, 4, 20),
    ];
    let mut states: Vec<PlacedState> = fps.iter().enumerate()
        .map(|(i, f)| mk_state(i, f, FunctionalCluster::CoreDigitalMcu)).collect();
    let model = PcbSemanticModel {
        version: 20241229, generator: "test".into(), board_thickness_mm: 1.6, layers: Vec::new(),
        nets: HashMap::new(), edge_cuts: Vec::new(), footprints: fps,
        segments: Vec::new(), vias: Vec::new(), zones: Vec::new(), silk_texts: Vec::new(),
    };
    let bbox = BoundingBox2D { min_x: 0.0, min_y: 0.0, max_x: 50.0, max_y: 40.0 };
    let _ = snap_courtyard_edges_and_pairs(&model, &mut states, &bbox, 1.5, 0.25, 0.45, &[], 0.9);
    assert!((states[0].x - states[1].x).abs() < 0.06 || ((states[0].x - 3.0) - (states[1].x - 1.5)).abs() < 0.06);
}

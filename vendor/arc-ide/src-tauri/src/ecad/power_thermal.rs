use std::path::Path;

use kisi_pi::board::{apply_project, load_pcb};
use kisi_pi::geom::BBox;
use kisi_pi::losses::{self, CompLoss};
use kisi_pi::pi::{rails_from_fields, solve_rail, PiParams, PiResult, RailSetup};
use kisi_pi::thermal::{self, ThermalParams};
use kisi_pi::tree::{self, TreeResult};

use super::power_thermal_grids::{
    build_flow_segments, downsample_pi_grids, downsample_thermal_grid, ensure_outline_for_thermal,
};
use std::collections::HashSet;
use super::power_thermal_signals::analyze_board_signals;
use super::power_thermal_infer::{
    apply_overrides_to_setups, build_inferred_setups, footprint_center, r2, r3,
};
pub use super::power_thermal_types::*;

pub fn run_power_thermal_simulation(req: &PowerThermalRequest) -> Result<PowerThermalSimResult, String> {
    let pcb_path = Path::new(&req.pcb_path);
    let pcb_text = std::fs::read_to_string(pcb_path)
        .map_err(|e| format!("Failed to read {}: {e}", pcb_path.display()))?;
    let mut board = load_pcb(&pcb_text).map_err(|e| format!("KiCad PCB parse error: {e:?}"))?;

    let pro_path = pcb_path.with_extension("kicad_pro");
    if pro_path.exists() {
        if let Ok(pro_text) = std::fs::read_to_string(&pro_path) {
            let _ = apply_project(&mut board, &pro_text);
        }
    }
    ensure_outline_for_thermal(&mut board);

    let mut warnings = Vec::new();
    let mut tree_res: Option<TreeResult> = None;
    let mut inferred_comps: Vec<CompLoss> = Vec::new();
    let mut source_mode = "inferred".to_string();

    let mut setups: Vec<RailSetup> = match tree::tree_from_fields(&board) {
        Some((spec, tw)) => {
            warnings.extend(tw);
            match tree::solve_tree(&spec, Some(&board)) {
                Ok(t) => {
                    warnings.extend(t.warnings.iter().cloned());
                    let mut st = t.setups.clone();
                    let (gs, gw) = losses::ground_setups(&board, &t);
                    warnings.extend(gw);
                    st.extend(gs);
                    tree_res = Some(t);
                    source_mode = "fields".into();
                    st
                }
                Err(e) => {
                    warnings.push(e);
                    Vec::new()
                }
            }
        }
        None => {
            let (s, fw) = rails_from_fields(&board);
            warnings.extend(fw);
            if !s.is_empty() {
                source_mode = "fields".into();
            }
            s
        }
    };

    if setups.is_empty() {
        let (inf_setups, inf_comps, iw) = build_inferred_setups(&board, &req.rail_overrides);
        setups = inf_setups;
        inferred_comps = inf_comps;
        warnings.extend(iw);
        if !req.rail_overrides.is_empty() {
            source_mode = "override".into();
        }
    } else if apply_overrides_to_setups(&mut setups, &req.rail_overrides) {
        source_mode = "override".into();
    }

    let pi_params = PiParams::default();
    let mut solved: Vec<(RailSetup, PiResult)> = Vec::new();
    for setup in &setups {
        match solve_rail(&board, setup, &pi_params) {
            Ok(res) => {
                warnings.extend(res.warnings.iter().cloned());
                solved.push((setup.clone(), res));
            }
            Err(err) => warnings.push(format!("{} skipped: {}", setup.net, err)),
        }
    }

    let pi_refs: Vec<&PiResult> = solved.iter().map(|(_, r)| r).collect();
    let mut loss_sum = losses::loss_summary(&board, tree_res.as_ref(), &pi_refs);
    if loss_sum.components.is_empty() && !inferred_comps.is_empty() {
        loss_sum.components = inferred_comps;
    }

    let th_params = ThermalParams {
        ambient_c: req.ambient_c,
        airflow_m_s: req.airflow_m_s.unwrap_or(0.0).max(0.0),
        vertical: req.vertical.unwrap_or(false),
        ..ThermalParams::default()
    };

    let mut th = thermal::solve(&board, &pi_refs, &loss_sum.components, &th_params)?;
    th.rails = solved
        .iter()
        .map(|(s, r)| thermal::rail_at_temperature(&board, s, r, &th, &pi_params))
        .collect();
    warnings.extend(th.warnings.iter().cloned());

    let su = board.stackup();
    let lname = |l: u16| {
        su.copper
            .get(l as usize)
            .map(|c| c.name.clone())
            .unwrap_or_else(|| format!("Layer{l}"))
    };

    let mut rails_out = Vec::with_capacity(solved.len());
    for (idx, (setup, pi_res)) in solved.iter().enumerate() {
        let th_rail = th.rails.get(idx);
        let mut via_losses = losses::rail_vias(pi_res);
        via_losses.retain(|v| v.current >= 1e-5);
        via_losses.sort_by(|a, b| b.current.total_cmp(&a.current));
        via_losses.truncate(10);

        let top_vias = via_losses
            .into_iter()
            .map(|v| SimViaHotspot {
                at: [r3(v.at[0]), r3(v.at[1])],
                from_layer: lname(v.from),
                to_layer: lname(v.to),
                drill_mm: r3(v.drill),
                current_a: r3(v.current),
                j_a_mm2: r2(v.j_a_mm2),
                capacity_a: r2(v.capacity_a),
                over_capacity: !v.hole && v.load > 1.0,
            })
            .collect();

        let loads = pi_res
            .loads
            .iter()
            .map(|l| {
                let drop_mv = l.v_mean.map(|vm| {
                    if pi_res.ground {
                        vm.abs() * 1000.0
                    } else {
                        (pi_res.voltage.abs() - vm.abs()).max(0.0) * 1000.0
                    }
                });
                SimLoadPoint {
                    refdes: l.refdes.clone(),
                    current_a: r3(l.current),
                    v_mean: l.v_mean.map(r3),
                    drop_mv: drop_mv.map(r2),
                    at: footprint_center(&board, &l.refdes),
                    connected: l.connected,
                }
            })
            .collect();

        rails_out.push(SimRailSummary {
            net: pi_res.net.clone(),
            voltage: r2(pi_res.voltage),
            ground: pi_res.ground,
            total_load_a: r3(pi_res.total_load.abs()),
            source_refs: setup.sources.iter().map(|s| s.refdes.clone()).collect(),
            max_drop_mv: r2(pi_res.max_drop_mv.unwrap_or(0.0)),
            max_drop_mv_hot: th_rail.and_then(|r| r.drop_mv_hot).map(r2),
            v_min: pi_res.v_min.map(r3),
            max_j_amm2: r2(pi_res.max_j),
            max_j_at: pi_res.max_j_at.map(|p| [r3(p[0]), r3(p[1])]),
            power_loss_w: (pi_res.power_loss_w * 1e4).round() / 1e4,
            copper_t_max_c: th_rail.and_then(|r| r.t_max_c).map(r2),
            top_vias,
            loads,
            layer_fields: downsample_pi_grids(&board, pi_res),
            flow_segments: build_flow_segments(&board, pi_res),
        });
    }

    let grid = downsample_thermal_grid(&th);
    let t_min_c = grid.as_ref().map(|g| g.t_min_c).unwrap_or_else(|| r2(th.ambient_c));
    let bb = board.bbox.unwrap_or(BBox { min: [0.0, 0.0], max: [50.0, 50.0] });
    let mut power_rail_nets: HashSet<String> = rails_out
        .iter()
        .map(|r| r.net.trim().to_uppercase())
        .collect();
    for name in &board.nets {
        if kisi_pi::pi::is_ground_name(name) {
            power_rail_nets.insert(name.trim().to_uppercase());
        }
    }
    let (signals, diff_pairs, crosstalk_pairs) = analyze_board_signals(&board, &power_rail_nets);

    Ok(PowerThermalSimResult {
        board_bounds: SimBounds {
            min_x: r3(bb.min[0]),
            max_x: r3(bb.max[0]),
            min_y: r3(bb.min[1]),
            max_y: r3(bb.max[1]),
        },
        stackup_layers: su.copper.iter().map(|c| c.name.clone()).collect(),
        source_mode,
        ambient_c: r2(th.ambient_c),
        airflow_m_s: r2(th.cooling.airflow_m_s),
        rails: rails_out,
        thermal: SimThermalSummary {
            ambient_c: r2(th.ambient_c),
            t_min_c,
            t_max_c: r2(th.t_max_c),
            t_max_at: th.t_max_at.map(|p| [r2(p[0]), r2(p[1])]),
            t_max_layer: lname(th.t_max_layer),
            parts_w: r3(th.parts_w),
            copper_w: (th.copper_w * 1e4).round() / 1e4,
            hot_spots: th
                .hot_spots
                .iter()
                .take(8)
                .map(|h| SimHotSpot {
                    t_c: r2(h.t_c),
                    layer: lname(h.layer),
                    at: [r2(h.at[0]), r2(h.at[1])],
                    near: h.near.clone(),
                })
                .collect(),
            parts: th
                .parts
                .iter()
                .take(20)
                .map(|p| SimPartThermal {
                    refdes: p.refdes.clone(),
                    value: p.part.clone(),
                    side: p.side.clone(),
                    at: p.at.map(|pt| [r2(pt[0]), r2(pt[1])]),
                    heat_w: r3(p.w),
                    t_board_c: r2(p.t_board_c),
                    tj_c: r2(p.tj_c),
                    tj_max_c: r2(p.tj_max_c),
                    margin_k: r2(p.margin_k),
                    status: p.status.clone(),
                })
                .collect(),
            grid,
        },
        signals,
        diff_pairs,
        crosstalk_pairs,
        warnings,
    })
}

#[tauri::command]
pub async fn ecad_simulate_pcb_power_thermal(
    request: PowerThermalRequest,
) -> Result<PowerThermalSimResult, String> {
    tokio::task::spawn_blocking(move || run_power_thermal_simulation(&request))
        .await
        .map_err(|e| format!("Power/thermal simulation task failed: {e}"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn simulates_real_pcb_power_ir_drop_and_thermal() {
        let pcb = r#"(kicad_pcb (version 20240108) (generator "pcbnew")
  (general (thickness 1.6))
  (layers
    (0 "F.Cu" signal)
    (31 "B.Cu" signal)
    (44 "Edge.Cuts" user)
  )
  (net 0 "")
  (net 1 "+3V3")
  (net 2 "GND")
  (gr_rect (start 0 0) (end 40 30) (stroke (width 0.1)) (layer "Edge.Cuts"))
  (footprint "Resistor_SMD:R_0603" (layer "F.Cu") (at 5 15)
    (property "Reference" "J1" (at 0 0))
    (property "Value" "USB_PWR" (at 0 0))
    (pad "1" smd rect (at 0 0) (size 1.6 1.6) (layers "F.Cu") (net 1 "+3V3"))
    (pad "2" smd rect (at 2 0) (size 1.6 1.6) (layers "F.Cu") (net 2 "GND"))
  )
  (footprint "Package_DFN_QFN:QFN-16" (layer "F.Cu") (at 30 15)
    (property "Reference" "U1" (at 0 0))
    (property "Value" "ESP32" (at 0 0))
    (pad "1" smd rect (at 0 0) (size 1.6 1.6) (layers "F.Cu") (net 1 "+3V3"))
    (pad "2" smd rect (at 2 0) (size 1.6 1.6) (layers "F.Cu") (net 2 "GND"))
  )
  (segment (start 5 15) (end 30 15) (width 0.3) (layer "F.Cu") (net 1))
  (segment (start 7 15) (end 32 15) (width 0.8) (layer "F.Cu") (net 2))
)"#;
        let tmp = std::env::temp_dir().join("arc_kisi_power_thermal_test.kicad_pcb");
        std::fs::write(&tmp, pcb).expect("write test pcb");
        let res = run_power_thermal_simulation(&PowerThermalRequest {
            pcb_path: tmp.to_string_lossy().into_owned(),
            ambient_c: Some(25.0),
            airflow_m_s: Some(0.0),
            vertical: Some(false),
            rail_overrides: vec![RailOverrideInput {
                net: "+3V3".into(),
                total_load_a: Some(0.8),
                source_ref: Some("J1".into()),
            }],
        })
        .expect("simulation succeeds");
        let _ = std::fs::remove_file(&tmp);

        let v33 = res.rails.iter().find(|r| r.net == "+3V3").expect("+3V3 solved");
        assert!(v33.max_drop_mv > 1.0, "expected real copper IR drop > 1 mV, got {}", v33.max_drop_mv);
        assert!(v33.max_j_amm2 > 0.1, "expected non-zero current density");
        assert!(!v33.flow_segments.is_empty(), "expected flow segments on +3V3 trace");
        assert!(res.thermal.t_max_c > 25.0, "expected board heating above 25C");
        assert!(res.thermal.grid.is_some(), "expected thermal grid");
    }
}


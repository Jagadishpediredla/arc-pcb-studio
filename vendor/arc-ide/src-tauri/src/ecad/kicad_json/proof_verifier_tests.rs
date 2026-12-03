#[cfg(test)]
mod tests {
    use super::super::proof_verifier::*;
    use super::super::schema::*;
    use std::collections::BTreeMap;


    #[test]
    fn test_value_parsers_and_proof_verifier() {
        assert!((parse_ohms("4k7").unwrap() - 4700.0).abs() < 1e-6);
        assert!((parse_ohms("10k").unwrap() - 10000.0).abs() < 1e-6);
        assert!((parse_ohms("2M2").unwrap() - 2_200_000.0).abs() < 1e-6);
        assert!((parse_farads_uf("100nF").unwrap() - 0.1).abs() < 1e-6);
        assert!((parse_farads_uf("4u7").unwrap() - 4.7).abs() < 1e-6);

        let mut doc = KicadJsonDoc::starter("ProofBoard", None);
        doc.blocks.push(KicadJsonBlock {
            id: "sense".to_string(),
            title: "VSense Divider & MCU".to_string(),
            row: Some(0),
            weight: None,
            bounds: None,
            power_flags: vec!["3V3".to_string(), "GND".to_string()],
            hierarchical_nets: vec![],
            notes: vec![],
            components: vec![
                KicadJsonComponent {
                    reference: "R1".to_string(),
                    id: None,
                    lib: "Device:R".to_string(),
                    val: Some("10k".to_string()),
                    fp: None,
                    role: None,
                    angle: None,
                    mirror: None,
                    at_mm: None,
                    grid_col: None,
                    grid_row: None,
                    dx_grid: None,
                    dy_grid: None,
                    dx_mm: None,
                    dy_mm: None,
                    unit: None,
                    dnp: None,
                    pins: BTreeMap::from([("1".into(), "VBUS_5V".into()), ("2".into(), "VBUS_ADC".into())]),
                    fields: BTreeMap::new(),
                },
                KicadJsonComponent {
                    reference: "R2".to_string(),
                    id: None,
                    lib: "Device:R".to_string(),
                    val: Some("10k".to_string()),
                    fp: None,
                    role: None,
                    angle: None,
                    mirror: None,
                    at_mm: None,
                    grid_col: None,
                    grid_row: None,
                    dx_grid: None,
                    dy_grid: None,
                    dx_mm: None,
                    dy_mm: None,
                    unit: None,
                    dnp: None,
                    pins: BTreeMap::from([("1".into(), "VBUS_ADC".into()), ("2".into(), "GND".into())]),
                    fields: BTreeMap::new(),
                },
                KicadJsonComponent {
                    reference: "U1".to_string(),
                    id: None,
                    lib: "MCU_ST:STM32".to_string(),
                    val: Some("STM32G0".to_string()),
                    fp: None,
                    role: None,
                    angle: None,
                    mirror: None,
                    at_mm: None,
                    grid_col: None,
                    grid_row: None,
                    dx_grid: None,
                    dy_grid: None,
                    dx_mm: None,
                    dy_mm: None,
                    unit: None,
                    dnp: None,
                    pins: BTreeMap::from([("1".into(), "3V3".into()), ("2".into(), "GND".into()), ("3".into(), "VBUS_ADC".into())]),
                    fields: BTreeMap::new(),
                },
                KicadJsonComponent {
                    reference: "C1".to_string(),
                    id: None,
                    lib: "Device:C".to_string(),
                    val: Some("100nF".to_string()),
                    fp: None,
                    role: None,
                    angle: None,
                    mirror: None,
                    at_mm: None,
                    grid_col: None,
                    grid_row: None,
                    dx_grid: None,
                    dy_grid: None,
                    dx_mm: None,
                    dy_mm: None,
                    unit: None,
                    dnp: None,
                    pins: BTreeMap::from([("1".into(), "3V3".into()), ("2".into(), "GND".into())]),
                    fields: BTreeMap::new(),
                },
            ],
        });

        doc.proof_tests = Some(KicadJsonProofTests {
            expected_nets: vec![ProofExpectedNet { pin: "U1.3".into(), net: "VBUS_ADC".into(), block: None }],
            isolated_net_pairs: vec![["VBUS_5V".into(), "GND".into()]],
            voltage_dividers: vec![ProofVoltageDivider {
                r_top: "R1".into(),
                r_bottom: "R2".into(),
                v_in: 5.0,
                expected_v_out: 2.5,
                tolerance_pct: 2.0,
                out_net: Some("VBUS_ADC".into()),
            }],
            required_decoupling: vec![ProofDecouplingRule {
                ic_ref: "U1".into(),
                rail_net: "3V3".into(),
                ground_net: Some("GND".into()),
                min_caps: Some(1),
                min_total_uf: Some(0.1),
            }],
            connectivity_paths: vec![ProofConnectivityPath {
                from: "R1".into(),
                to: "U1".into(),
                via_nets: vec!["VBUS_ADC".into()],
            }],
        });

        let ok_rep = evaluate_proof_tests(&doc).unwrap();
        assert!(ok_rep.passed, "Expected proof tests to pass: {:?}", ok_rep.failures);
        assert_eq!(ok_rep.total_checks, 5);

        // Now break R2 value and assert voltage divider proof fails
        doc.blocks[0].components[1].val = Some("1k".into());
        let bad_rep = evaluate_proof_tests(&doc).unwrap();
        assert!(!bad_rep.passed);
        assert_eq!(bad_rep.failures[0].code, "PROOF_DIVIDER_RATIO_ERROR");
    }
}

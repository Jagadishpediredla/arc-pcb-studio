//! Requirement-Driven Supporting Component Research & Schematic Gap Audit Engine.
//! Runs on top of Stage 1/2 schematic synthesis to research all required decoupling caps,
//! switch debouncers, reset/boot networks, pull-ups, crystal load caps, protection,
//! and level shifters, updating existing schematics cleanly.

use super::companion_families::{
    build_architecture_specs, build_subsystem_specs, CalcParams, SupportingComponentSpec,
};
use super::sch_ast::{get_schematic_ast, ParsedSchematicAst};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::path::Path;

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResearchRequirementsInput {
    #[serde(default, alias = "architectures")]
    pub architectures: Vec<String>,
    #[serde(default, alias = "subsystems")]
    pub subsystems: Vec<String>,
    #[serde(default, alias = "interfaces")]
    pub interfaces: Vec<String>,
    #[serde(default, alias = "requirements")]
    pub requirements: Option<String>,
    #[serde(default, alias = "sch_path")]
    pub sch_path: Option<String>,
    #[serde(default, alias = "vcc_v")]
    pub vcc_v: Option<f64>,
    #[serde(default, alias = "vin_v")]
    pub vin_v: Option<f64>,
    #[serde(default, alias = "vout_v")]
    pub vout_v: Option<f64>,
    #[serde(default, alias = "vref_v")]
    pub vref_v: Option<f64>,
    #[serde(default, alias = "vin_max_v")]
    pub vin_max_v: Option<f64>,
    #[serde(default, alias = "i_load_a")]
    pub i_load_a: Option<f64>,
    #[serde(default, alias = "i2c_speed_khz")]
    pub i2c_speed_khz: Option<f64>,
    #[serde(default, alias = "bus_capacitance_pf")]
    pub bus_capacitance_pf: Option<f64>,
    #[serde(default, alias = "crystal_cl_pf")]
    pub crystal_cl_pf: Option<f64>,
    #[serde(default, alias = "debounce_ms")]
    pub debounce_ms: Option<f64>,
    #[serde(default, alias = "led_vf_v")]
    pub led_vf_v: Option<f64>,
    #[serde(default, alias = "led_if_ma")]
    pub led_if_ma: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SchematicGapItem {
    pub severity: String,
    pub category: String,
    pub reason: String,
    pub recommended_part: SupportingComponentSpec,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ParameterUpdateRecommendation {
    pub reference: String,
    pub current_value: String,
    pub recommended_value: String,
    pub recommended_footprint: String,
    pub rationale: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ComponentResearchReport {
    pub resolved_architectures: Vec<String>,
    pub resolved_subsystems: Vec<String>,
    pub vcc_v: f64,
    pub total_supporting_parts: usize,
    pub recommendations: Vec<SupportingComponentSpec>,
    pub missing_from_schematic: Vec<SchematicGapItem>,
    pub parameter_updates: Vec<ParameterUpdateRecommendation>,
    pub warnings: Vec<String>,
    pub summary: String,
}

fn push_unique(target: &mut Vec<String>, item: &str) {
    let trimmed = item.trim();
    if trimmed.is_empty() {
        return;
    }
    if !target.iter().any(|existing| existing.eq_ignore_ascii_case(trimmed)) {
        target.push(trimmed.to_string());
    }
}

fn infer_from_text(text: &str, archs: &mut Vec<String>, subs: &mut Vec<String>) {
    let low = text.to_ascii_lowercase();
    for (kw, arch) in [
        ("stm32", "stm32"),
        ("esp32", "esp32"),
        ("esp8266", "esp8266"),
        ("esp-07", "esp8266"),
        ("rp2040", "rp2040"),
        ("rp2350", "rp2350"),
        ("pico", "rp2040"),
        ("atmega", "avr"),
        ("arduino", "avr"),
        ("avr", "avr"),
        ("nrf52", "nrf52"),
    ] {
        if low.contains(kw) {
            push_unique(archs, arch);
        }
    }
    for (kw, sub) in [
        ("decoupl", "decoupling"),
        ("bypass", "decoupling"),
        ("switch", "switch"),
        ("button", "switch"),
        ("debounce", "debounce"),
        ("reset", "reset"),
        ("crystal", "crystal"),
        ("xtal", "crystal"),
        ("oscillator", "crystal"),
        ("i2c", "i2c"),
        ("spi", "spi"),
        ("uart", "uart"),
        ("rs232", "uart"),
        ("1-wire", "onewire"),
        ("1wire", "onewire"),
        ("ds18b20", "onewire"),
        ("usb-c", "usb_c"),
        ("usbc", "usb_c"),
        ("usb", "usb_c"),
        ("can", "can"),
        ("rs485", "rs485"),
        ("rs-485", "rs485"),
        ("modbus", "rs485"),
        ("ldo", "ldo"),
        ("ams1117", "ldo"),
        ("lm1117", "ldo"),
        ("buck", "buck"),
        ("led", "led"),
        ("mosfet", "mosfet"),
        ("relay", "relay"),
        ("motor", "motor"),
        ("adc", "adc"),
        ("divider", "adc"),
        ("sensor", "adc"),
    ] {
        if low.contains(kw) {
            push_unique(subs, sub);
        }
    }
}

fn infer_from_ast(ast: &ParsedSchematicAst, archs: &mut Vec<String>, subs: &mut Vec<String>, warnings: &mut Vec<String>) {
    let mut has_mains = false;
    let mut has_logic_gnd = false;
    for comp in &ast.components {
        let joined = format!("{} {} {}", comp.reference, comp.value, comp.lib_id);
        infer_from_text(&joined, archs, subs);
        if comp.reference.starts_with("SW") {
            push_unique(subs, "switch");
        }
        if comp.reference.starts_with('Y') {
            push_unique(subs, "crystal");
        }
        if comp.reference.starts_with('K') || comp.value.to_ascii_lowercase().contains("relay") {
            push_unique(subs, "relay");
        }
        if comp.reference.starts_with('Q') {
            push_unique(subs, "mosfet");
        }
        if comp.reference.starts_with("LED") || comp.reference.starts_with("DS") {
            push_unique(subs, "led");
        }
        for pin in &comp.pins {
            let pname = pin.pin_name.to_ascii_uppercase();
            if pname == "SDA" || pname == "SCL" {
                push_unique(subs, "i2c");
            } else if pname == "MOSI" || pname == "MISO" || pname == "SCK" {
                push_unique(subs, "spi");
            } else if pname.contains("TXD") || pname.contains("RXD") || pname == "TX" || pname == "RX" {
                push_unique(subs, "uart");
            } else if pname == "CC1" || pname == "CC2" {
                push_unique(subs, "usb_c");
            } else if pname == "CANH" || pname == "CANL" {
                push_unique(subs, "can");
            } else if pname == "GND" || pname == "VSS" {
                has_logic_gnd = true;
            }
        }
    }
    for lbl in &ast.labels {
        let up = lbl.text.to_ascii_uppercase();
        if up.contains("VAC") || up.contains("MAINS") || up.contains("230V") || up.contains("120V") {
            has_mains = true;
        }
        infer_from_text(&lbl.text, archs, subs);
    }
    if has_mains && has_logic_gnd {
        warnings.push(
            "AC Mains (VAC/MAINS) and Logic GND both present: ensure optocoupler/relay galvanic isolation and >=6mm creepage with zero shared return pins.".to_string(),
        );
    }
}

fn audit_schematic_gaps(
    ast: &ParsedSchematicAst,
    recs: &[SupportingComponentSpec],
) -> (Vec<SchematicGapItem>, Vec<ParameterUpdateRecommendation>) {
    let mut missing = Vec::new();
    let mut updates = Vec::new();

    let cap_count = ast.components.iter().filter(|c| c.reference.starts_with('C')).count();
    let res_count = ast.components.iter().filter(|c| c.reference.starts_with('R')).count();
    let diode_count = ast.components.iter().filter(|c| c.reference.starts_with('D') && !c.reference.starts_with("DS")).count();
    let has_100nf = ast.components.iter().any(|c| {
        c.reference.starts_with('C')
            && (c.value.to_ascii_lowercase().contains("100n") || c.value.to_ascii_lowercase().contains("0.1u"))
    });
    let has_bulk_cap = ast.components.iter().any(|c| {
        c.reference.starts_with('C')
            && (c.value.to_ascii_lowercase().contains("10u")
                || c.value.to_ascii_lowercase().contains("22u")
                || c.value.to_ascii_lowercase().contains("47u"))
    });

    for rec in recs {
        if rec.id.contains("hf") && !has_100nf {
            missing.push(SchematicGapItem {
                severity: "ERROR".into(),
                category: rec.category.clone(),
                reason: "No 100nF (0.1uF) HF decoupling capacitor found in schematic.".into(),
                recommended_part: rec.clone(),
            });
        } else if rec.id.contains("bulk") && !has_bulk_cap {
            missing.push(SchematicGapItem {
                severity: "WARNING".into(),
                category: rec.category.clone(),
                reason: "No >=10uF bulk energy-storage capacitor found on rail.".into(),
                recommended_part: rec.clone(),
            });
        } else if rec.id == "usb_c_cc" && res_count < 2 {
            missing.push(SchematicGapItem {
                severity: "ERROR".into(),
                category: rec.category.clone(),
                reason: "USB-C port requires dual independent 5.1k CC1/CC2 pull-down resistors.".into(),
                recommended_part: rec.clone(),
            });
        } else if rec.id == "inductive_flyback" && diode_count == 0 {
            missing.push(SchematicGapItem {
                severity: "ERROR".into(),
                category: rec.category.clone(),
                reason: "Inductive relay/solenoid/motor stage lacks a flyback protection diode.".into(),
                recommended_part: rec.clone(),
            });
        } else if rec.id == "sw_debounce_cap" && cap_count == 0 {
            missing.push(SchematicGapItem {
                severity: "WARNING".into(),
                category: rec.category.clone(),
                reason: "Switch/Reset circuit has no hardware RC debounce capacitor.".into(),
                recommended_part: rec.clone(),
            });
        }
    }

    for comp in &ast.components {
        if !comp.reference.starts_with('#') && comp.footprint.trim().is_empty() {
            updates.push(ParameterUpdateRecommendation {
                reference: comp.reference.clone(),
                current_value: format!("{} (missing footprint)", comp.value),
                recommended_value: comp.value.clone(),
                recommended_footprint: if comp.reference.starts_with('R') {
                    "Resistor_SMD:R_0603_1608Metric".into()
                } else if comp.reference.starts_with('C') {
                    "Capacitor_SMD:C_0603_1608Metric".into()
                } else {
                    "Verify via ecad_search_footprints".into()
                },
                rationale: "SCH_LINT_002 requires every physical component to have an assigned footprint.".into(),
            });
        }
    }

    (missing, updates)
}

pub fn research_supporting_components(
    input: &ResearchRequirementsInput,
) -> Result<ComponentResearchReport, String> {
    let mut archs = Vec::new();
    let mut subs = Vec::new();
    let mut warnings = Vec::new();

    for a in &input.architectures {
        push_unique(&mut archs, a);
    }
    for s in &input.subsystems {
        push_unique(&mut subs, s);
    }
    for i in &input.interfaces {
        push_unique(&mut subs, i);
    }
    if let Some(req) = &input.requirements {
        infer_from_text(req, &mut archs, &mut subs);
    }

    let parsed_ast = if let Some(sp) = &input.sch_path {
        let trimmed = sp.trim();
        if !trimmed.is_empty() {
            let ast = get_schematic_ast(Path::new(trimmed))?;
            infer_from_ast(&ast, &mut archs, &mut subs, &mut warnings);
            Some(ast)
        } else {
            None
        }
    } else {
        None
    };

    if archs.is_empty() {
        archs.push("generic_mcu".to_string());
    }
    if subs.is_empty() {
        subs.push("decoupling".to_string());
    } else {
        push_unique(&mut subs, "decoupling");
    }

    let vcc_v = input.vcc_v.unwrap_or(3.3).clamp(1.1, 24.0);
    let params = CalcParams {
        vcc_v,
        vin_v: input.vin_v.unwrap_or((vcc_v * 1.5).max(5.0)),
        vout_v: input.vout_v.unwrap_or(vcc_v),
        vref_v: input.vref_v.unwrap_or(0.8),
        vin_max_v: input.vin_max_v.unwrap_or(vcc_v),
        i_load_a: input.i_load_a.unwrap_or(0.5),
        i2c_speed_khz: input.i2c_speed_khz.unwrap_or(400.0),
        bus_capacitance_pf: input.bus_capacitance_pf.unwrap_or(100.0),
        crystal_cl_pf: input.crystal_cl_pf.unwrap_or(18.0),
        c_stray_pf: 4.0,
        debounce_ms: input.debounce_ms.unwrap_or(5.0),
        led_vf_v: input.led_vf_v.unwrap_or(2.0),
        led_if_ma: input.led_if_ma.unwrap_or(5.0),
    };

    let mut recs: Vec<SupportingComponentSpec> = Vec::new();
    let mut seen_ids = HashSet::new();

    for arch in &archs {
        for item in build_architecture_specs(arch, &params) {
            if seen_ids.insert(item.id.clone()) {
                recs.push(item);
            }
        }
    }
    for sub in &subs {
        for item in build_subsystem_specs(sub, &params) {
            if seen_ids.insert(item.id.clone()) {
                recs.push(item);
            }
        }
    }

    let (missing, updates) = if let Some(ref ast) = parsed_ast {
        audit_schematic_gaps(ast, &recs)
    } else {
        (Vec::new(), Vec::new())
    };

    let total_supporting_parts: usize = recs.iter().map(|r| r.quantity).sum();
    let summary = format!(
        "Researched {} supporting component groups ({} total parts) for architectures [{}] and subsystems [{}] at {:.1}V.",
        recs.len(),
        total_supporting_parts,
        archs.join(", "),
        subs.join(", "),
        vcc_v
    );

    Ok(ComponentResearchReport {
        resolved_architectures: archs,
        resolved_subsystems: subs,
        vcc_v,
        total_supporting_parts,
        recommendations: recs,
        missing_from_schematic: missing,
        parameter_updates: updates,
        warnings,
        summary,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_research_stm32_i2c_switch_crystal() {
        let rep = research_supporting_components(&ResearchRequirementsInput {
            architectures: vec!["stm32".into()],
            subsystems: vec!["switch".into(), "i2c".into(), "crystal".into(), "led".into()],
            vcc_v: Some(3.3),
            i2c_speed_khz: Some(400.0),
            crystal_cl_pf: Some(18.0),
            debounce_ms: Some(10.0),
            ..Default::default()
        })
        .expect("research succeeds");

        assert!(rep.recommendations.iter().any(|r| r.id == "stm32_vdd_hf" && r.value == "100nF"));
        assert!(rep.recommendations.iter().any(|r| r.id == "sw_debounce_cap" && r.value == "1uF"));
        assert!(rep.recommendations.iter().any(|r| r.id == "xtal_load_caps" && r.value == "27pF"));
        assert!(rep.recommendations.iter().any(|r| r.id == "i2c_pullups"));
        assert!(rep.recommendations.iter().any(|r| r.id == "led_series_r"));
    }

    #[test]
    fn test_research_mixed_uart_detects_5v_3v3_divider() {
        let rep = research_supporting_components(&ResearchRequirementsInput {
            architectures: vec!["avr".into(), "esp32".into()],
            interfaces: vec!["uart".into()],
            vcc_v: Some(3.3),
            vin_max_v: Some(5.0),
            ..Default::default()
        })
        .expect("research succeeds");

        assert!(rep.recommendations.iter().any(|r| r.id == "uart_5v_3v3_divider"));
        assert!(rep.recommendations.iter().any(|r| r.id == "esp_en_delay_cap"));
    }
}

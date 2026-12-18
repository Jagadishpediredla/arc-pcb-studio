//! Generalized Architecture & Subsystem Companion Passive Synthesis Rules.
//! Computes E12/E24 resistors, decoupling capacitor banks, RC switch debouncers,
//! reset/boot networks, crystal load caps, I2C/SPI/UART/CAN/RS-485/USB-C/1-Wire
//! termination, LDO/Buck passives, LED current limiters, and protection stages.

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SupportingComponentSpec {
    pub id: String,
    pub category: String,
    pub role: String,
    pub architecture_or_subsystem: String,
    pub ref_prefix: String,
    pub value: String,
    pub voltage_or_power_rating: String,
    pub quantity: usize,
    pub lib_id: String,
    pub footprint: String,
    pub formula_rationale: String,
    pub placement_rule: String,
    pub wiring_rule: String,
    pub target_block: String,
}

#[derive(Debug, Clone)]
pub struct CalcParams {
    pub vcc_v: f64,
    pub vin_v: f64,
    pub vout_v: f64,
    pub vref_v: f64,
    pub vin_max_v: f64,
    pub i_load_a: f64,
    pub i2c_speed_khz: f64,
    pub bus_capacitance_pf: f64,
    pub crystal_cl_pf: f64,
    pub c_stray_pf: f64,
    pub debounce_ms: f64,
    pub led_vf_v: f64,
    pub led_if_ma: f64,
}

const E12_BASES: [f64; 12] = [1.0, 1.2, 1.5, 1.8, 2.2, 2.7, 3.3, 3.9, 4.7, 5.6, 6.8, 8.2];
const CAP_RATINGS_V: [f64; 9] = [6.3, 10.0, 16.0, 25.0, 35.0, 50.0, 100.0, 250.0, 400.0];

pub fn round_to_e12(value: f64) -> f64 {
    if !value.is_finite() || value <= 0.0 {
        return 1.0;
    }
    let exp = value.log10().floor();
    let decade = 10f64.powf(exp);
    let mantissa = value / decade;
    let mut best = E12_BASES[0];
    let mut best_diff = (mantissa - best).abs();
    for &b in &E12_BASES[1..] {
        let diff = (mantissa - b).abs();
        if diff < best_diff {
            best = b;
            best_diff = diff;
        }
    }
    let scaled = best * decade;
    if mantissa > 9.1 { 10.0 * decade } else { (scaled * 1000.0).round() / 1000.0 }
}

pub fn round_e12_ceil(value: f64) -> f64 {
    if !value.is_finite() || value <= 0.0 {
        return 10.0;
    }
    let exp = value.log10().floor();
    let decade = 10f64.powf(exp);
    let mantissa = value / decade;
    for &b in &E12_BASES {
        if b + 1e-6 >= mantissa {
            return (b * decade * 1000.0).round() / 1000.0;
        }
    }
    10.0 * decade
}

pub fn derate_voltage_v(rail_v: f64) -> f64 {
    let target = (rail_v.abs() * 2.0).max(6.3);
    for &rating in &CAP_RATINGS_V {
        if rating >= target {
            return rating;
        }
    }
    400.0
}

pub fn format_resistance(ohms: f64) -> String {
    if ohms >= 1_000_000.0 {
        format!("{:.2}M", ohms / 1_000_000.0).trim_end_matches('0').trim_end_matches('.').to_string() + "Ohm"
    } else if ohms >= 1_000.0 {
        let k = (ohms / 1000.0 * 10.0).round() / 10.0;
        if (k - k.round()).abs() < 1e-4 { format!("{}k", k.round() as i64) } else { format!("{}k", k) }
    } else {
        format!("{}R", ohms.round() as i64)
    }
}

pub fn format_cap_nf(nf: f64) -> String {
    if nf >= 1000.0 {
        let uf = nf / 1000.0;
        if (uf - uf.round()).abs() < 1e-4 { format!("{}uF", uf.round() as i64) } else { format!("{:.1}uF", uf) }
    } else if nf >= 1.0 {
        format!("{}nF", nf.round() as i64)
    } else {
        format!("{}pF", (nf * 1000.0).round() as i64)
    }
}

#[allow(clippy::too_many_arguments)]
fn spec(
    id: &str, category: &str, role: &str, src: &str, ref_prefix: &str,
    value: String, rating: String, quantity: usize, lib_id: &str, footprint: &str,
    formula: String, placement: &str, wiring: &str, target_block: &str,
) -> SupportingComponentSpec {
    SupportingComponentSpec {
        id: id.into(), category: category.into(), role: role.into(),
        architecture_or_subsystem: src.into(), ref_prefix: ref_prefix.into(),
        value, voltage_or_power_rating: rating, quantity, lib_id: lib_id.into(),
        footprint: footprint.into(), formula_rationale: formula,
        placement_rule: placement.into(), wiring_rule: wiring.into(), target_block: target_block.into(),
    }
}

pub fn build_architecture_specs(arch: &str, p: &CalcParams) -> Vec<SupportingComponentSpec> {
    let vr = format!("{}V X7R", derate_voltage_v(p.vcc_v));
    let key = arch.trim().to_ascii_lowercase();
    let mut out = Vec::new();
    if key.contains("stm32") {
        out.push(spec("stm32_vdd_hf", "decoupling", "Per-VDD HF decoupling capacitor", "STM32", "C",
            "100nF".into(), vr.clone(), 4, "Device:C", "Capacitor_SMD:C_0603_1608Metric",
            "One 100nF X7R MLCC per VDD/VDDIO pin to keep return current loops <= 2mm".into(),
            "<= 2mm from each STM32 VDD/VSS pair", "VDD pin <-> 100nF <-> GND", "MCU_CORE"));
        out.push(spec("stm32_vdd_bulk", "decoupling", "MCU bulk reservoir capacitor", "STM32", "C",
            "4.7uF".into(), vr.clone(), 1, "Device:C", "Capacitor_SMD:C_0805_2012Metric",
            "Mid-band charge reservoir paired with local 100nF network".into(),
            "At MCU power entry rail bus", "VDD <-> 4.7uF <-> GND", "MCU_CORE"));
        out.push(spec("stm32_vdda_filter", "filter_bias", "VDDA analog supply ferrite + dual bypass", "STM32", "FB",
            "600R@100MHz".into(), "500mA".into(), 1, "Device:FerriteBead", "Inductor_SMD:L_0603_1608Metric",
            "Isolates ADC/PLL analog rail VDDA from digital switching noise".into(),
            "Adjacent to VDDA/VSSA pins", "VDD -> FB -> VDDA; VDDA <-> 1uF + 100nF <-> VSSA", "MCU_CORE"));
        out.push(spec("stm32_nrst_rc", "reset_boot", "NRST pull-up & hardware noise filter capacitor", "STM32", "C",
            "100nF".into(), vr.clone(), 1, "Device:C", "Capacitor_SMD:C_0603_1608Metric",
            "External 100nF stabilizes internal NRST ~40k pull-up during POR/ESD".into(),
            "Directly beside STM32 NRST pin", "NRST <-> 100nF <-> GND (add 10k pull-up if SWD reset used)", "MCU_CORE"));
        out.push(spec("stm32_boot0_pd", "reset_boot", "BOOT0 deterministic boot pull-down resistor", "STM32", "R",
            "10k".into(), "0.1W".into(), 1, "Device:R", "Resistor_SMD:R_0603_1608Metric",
            "Holds BOOT0 LOW so STM32 boots reliably from main Flash memory".into(),
            "Next to BOOT0 pin", "BOOT0 <-> 10k <-> GND", "MCU_CORE"));
    } else if key.contains("esp32") || key.contains("esp8266") {
        let tau_c_nf = round_to_e12((10.0 / 10.0) * 1000.0);
        out.push(spec("esp_rf_hf", "decoupling", "RF/Digital 3V3 HF ceramic bypass", "ESP32/ESP8266", "C",
            "100nF".into(), vr.clone(), 2, "Device:C", "Capacitor_SMD:C_0603_1608Metric",
            "Supplies high-di/dt TX RF PA pulses without brownout reset".into(),
            "<= 2mm of module 3V3 pin", "+3V3 <-> 100nF <-> GND", "MCU_CORE"));
        out.push(spec("esp_rf_bulk", "decoupling", "ESP RF TX burst bulk capacitor", "ESP32/ESP8266", "C",
            "10uF".into(), vr.clone(), 1, "Device:C", "Capacitor_SMD:C_0805_2012Metric",
            "Handles 400mA Wi-Fi calibration TX current transients".into(),
            "Within 5mm of 3V3 power pin", "+3V3 <-> 10uF <-> GND", "MCU_CORE"));
        out.push(spec("esp_en_pullup", "reset_boot", "EN / CHIP_PU RC reset pull-up resistor", "ESP32/ESP8266", "R",
            "10k".into(), "0.1W".into(), 1, "Device:R", "Resistor_SMD:R_0603_1608Metric",
            "Pulls EN high after 3V3 stabilizes (tau = 10k * 1uF = 10ms POR delay)".into(),
            "Adjacent to EN/RST pin", "EN <-> 10k <-> +3V3", "MCU_CORE"));
        out.push(spec("esp_en_delay_cap", "reset_boot", "EN / CHIP_PU POR timing capacitor", "ESP32/ESP8266", "C",
            format_cap_nf(tau_c_nf.max(1000.0)), vr.clone(), 1, "Device:C", "Capacitor_SMD:C_0603_1608Metric",
            "Delays EN rising edge past 3V3 ramp to guarantee clean flash boot".into(),
            "Adjacent to EN pin", "EN <-> 1uF <-> GND", "MCU_CORE"));
        out.push(spec("esp_strap_io0", "reset_boot", "GPIO0 / IO0 & GPIO2 boot strapping pull-ups", "ESP32/ESP8266", "R",
            "10k".into(), "0.1W".into(), 2, "Device:R", "Resistor_SMD:R_0603_1608Metric",
            "Prevents accidental UART bootloader entry from floating GPIO0/GPIO2".into(),
            "Adjacent to GPIO0 / GPIO2 pins", "GPIO0 <-> 10k <-> +3V3; GPIO2 <-> 10k <-> +3V3", "MCU_CORE"));
    } else if key.contains("rp2040") || key.contains("rp2350") {
        out.push(spec("rp_iovdd_hf", "decoupling", "Per-IOVDD/DVDD 100nF bypass array", "RP2040/RP2350", "C",
            "100nF".into(), vr.clone(), 7, "Device:C", "Capacitor_SMD:C_0402_1005Metric",
            "Official hardware guide requires one 100nF per IOVDD/DVDD/ADC_AVDD pin".into(),
            "Directly at each power pin", "Power pin <-> 100nF <-> GND", "MCU_CORE"));
        out.push(spec("rp_vreg_bulk", "decoupling", "VREG_IN / VREG_VOUT 1uF X5R stability caps", "RP2040/RP2350", "C",
            "1uF".into(), vr.clone(), 2, "Device:C", "Capacitor_SMD:C_0603_1608Metric",
            "Required by on-chip 1.1V LDO regulator loop stability".into(),
            "Beside VREG_VIN and VREG_VOUT pins", "VREG <-> 1uF <-> GND", "MCU_CORE"));
        out.push(spec("rp_usb_series", "termination_protection", "USB D+/D- 27 Ohm series termination", "RP2040/RP2350", "R",
            "27R".into(), "0.1W 1%".into(), 2, "Device:R", "Resistor_SMD:R_0603_1608Metric",
            "Matches 45 Ohm single-ended USB FS impedance on RP2040 PHYs".into(),
            "Adjacent to USB_DP / USB_DM pins", "USB_DP <-> 27R <-> D+; USB_DM <-> 27R <-> D-", "MCU_CORE"));
        out.push(spec("rp_qspi_cs", "pullup_pulldown", "QSPI_SS / Flash CS 10k pull-up + BOOTSEL", "RP2040/RP2350", "R",
            "10k".into(), "0.1W".into(), 1, "Device:R", "Resistor_SMD:R_0603_1608Metric",
            "Deselects external SPI flash cleanly during reset".into(),
            "Beside QSPI_SS pin", "QSPI_SS <-> 10k <-> +3V3", "MCU_CORE"));
    } else if key.contains("nrf52") {
        out.push(spec("nrf_vdd_hf", "decoupling", "nRF52 VDD/DEC1/DEC4 RF decoupling array", "nRF52", "C",
            "100nF".into(), vr.clone(), 4, "Device:C", "Capacitor_SMD:C_0402_1005Metric",
            "Low-ESL 100nF bypass on VDD/DEC1 and 1uF on DEC4 required by Nordic reference design".into(),
            "Directly at VDD, DEC1, DEC4, DEC6 pins", "VDD/DEC* <-> 100nF/1uF <-> GND", "MCU_CORE"));
        out.push(spec("nrf_dcdc_choke", "power_stage", "nRF52 DCC DCDC 10uH + 15nH inductor stage", "nRF52", "L",
            "10uH".into(), "150mA".into(), 1, "Device:L", "Inductor_SMD:L_0603_1608Metric",
            "Enables internal buck DCDC converter reducing BLE TX/RX current by ~45%".into(),
            "<= 2mm from DCC and DEC4 pins", "DCC -> 10uH -> DEC4 (1uF to GND)", "MCU_CORE"));
    } else if key.contains("avr") || key.contains("atmega") || key.contains("arduino") {
        out.push(spec("avr_vcc_hf", "decoupling", "VCC/AVCC 100nF decoupling + AREF bypass", "AVR/ATmega", "C",
            "100nF".into(), vr.clone(), 3, "Device:C", "Capacitor_SMD:C_0603_1608Metric",
            "Local HF bypass across VCC, AVCC, and AREF analog reference pin".into(),
            "<= 2mm of VCC, AVCC, AREF pins", "VCC/AVCC/AREF <-> 100nF <-> GND", "MCU_CORE"));
        out.push(spec("avr_reset_pu", "reset_boot", "~RESET 10k pull-up + 1N4148 ESD clamp", "AVR/ATmega", "R",
            "10k".into(), "0.1W".into(), 1, "Device:R", "Resistor_SMD:R_0603_1608Metric",
            "Holds ~RESET at VCC while allowing ISP programmer / pushbutton override".into(),
            "Beside ~RESET pin", "~RESET <-> 10k <-> +5V; Diode cathode to +5V", "MCU_CORE"));
        out.push(spec("avr_avcc_choke", "filter_bias", "AVCC 10uH LC noise filter inductor", "AVR/ATmega", "L",
            "10uH".into(), "100mA".into(), 1, "Device:L", "Inductor_SMD:L_0603_1608Metric",
            "Microchip AN2519 recommends 10uH choke + 100nF on AVCC for clean ADC".into(),
            "In series before AVCC pin", "VCC -> 10uH -> AVCC", "MCU_CORE"));
    } else {
        out.push(spec("mcu_vdd_hf", "decoupling", "Per-VDD 100nF HF ceramic decoupling", "Generic MCU", "C",
            "100nF".into(), vr.clone(), 2, "Device:C", "Capacitor_SMD:C_0603_1608Metric",
            "Low-inductance return path for CMOS clock edges at every VDD pin".into(),
            "<= 2mm of each VDD/VSS pin", "VDD <-> 100nF <-> GND", "MCU_CORE"));
        out.push(spec("mcu_vdd_bulk", "decoupling", "MCU 10uF bulk energy storage cap", "Generic MCU", "C",
            "10uF".into(), vr.clone(), 1, "Device:C", "Capacitor_SMD:C_0805_2012Metric",
            "Buffers regulator transient droop across IC domain".into(),
            "At MCU power entry", "VDD <-> 10uF <-> GND", "MCU_CORE"));
        out.push(spec("mcu_nrst_rc", "reset_boot", "MCU Reset 10k pull-up + 100nF POR filter", "Generic MCU", "R",
            "10k".into(), "0.1W".into(), 1, "Device:R", "Resistor_SMD:R_0603_1608Metric",
            "Deterministic reset state with RC glitch rejection".into(),
            "Beside RESET pin", "NRST <-> 10k <-> VCC; NRST <-> 100nF <-> GND", "MCU_CORE"));
    }
    out
}

pub fn build_subsystem_specs(sub: &str, p: &CalcParams) -> Vec<SupportingComponentSpec> {
    let key = sub.trim().to_ascii_lowercase();
    let vr = format!("{}V X7R", derate_voltage_v(p.vcc_v));
    let mut out = Vec::new();
    if key.contains("decoupl") || key.contains("power") {
        out.push(spec("pdn_tier1_hf", "decoupling", "Tier-1 HF ceramic decoupling cap", "PDN", "C",
            "100nF".into(), vr.clone(), 2, "Device:C", "Capacitor_SMD:C_0603_1608Metric",
            "Shunts high-frequency switching harmonics close to IC supply pin".into(),
            "<= 2mm of IC VCC/VDD pin", "VCC <-> 100nF <-> GND", "POWER_REGULATOR"));
        out.push(spec("pdn_tier3_bulk", "decoupling", "Tier-3 bulk hold-up capacitor", "PDN", "C",
            "10uF".into(), vr.clone(), 1, "Device:C", "Capacitor_SMD:C_0805_2012Metric",
            "Buffers regulator loop transient droop across functional block".into(),
            "At block power rail entry", "VCC <-> 10uF <-> GND", "POWER_REGULATOR"));
    } else if key.contains("switch") || key.contains("debounce") || key.contains("button") || key.contains("reset") {
        let r_charge_ohms = 10_000.0;
        let c_nf = round_to_e12((p.debounce_ms.max(1.0) * 1e-3 / r_charge_ohms) * 1e9).clamp(100.0, 2200.0);
        out.push(spec("sw_pullup", "debounce", "Switch pull-up resistor", "Switch/Debounce", "R",
            "10k".into(), "0.1W".into(), 1, "Device:R", "Resistor_SMD:R_0603_1608Metric",
            format!("Defines idle HIGH state at {}V and charges debounce capacitor", p.vcc_v),
            "Within 5mm of tactile switch SW*", "VCC <-> 10k <-> SW_NODE <-> SW.1", "MCU_CORE"));
        out.push(spec("sw_series_iso", "debounce", "Switch RC current-limit / damping resistor", "Switch/Debounce", "R",
            "1k".into(), "0.1W".into(), 1, "Device:R", "Resistor_SMD:R_0603_1608Metric",
            "Limits switch contact discharge peak current into debounce capacitor".into(),
            "Between SW_NODE and debounce cap / MCU pin", "SW_NODE <-> 1k <-> MCU_PIN_NODE", "MCU_CORE"));
        out.push(spec("sw_debounce_cap", "debounce", "Hardware RC debounce capacitor", "Switch/Debounce", "C",
            format_cap_nf(c_nf), vr.clone(), 1, "Device:C", "Capacitor_SMD:C_0603_1608Metric",
            format!("C = tau / R = {:.1}ms / 10k = {} (suppresses contact bounce)", p.debounce_ms.max(1.0), format_cap_nf(c_nf)),
            "Next to MCU GPIO / NRST pin", "MCU_PIN_NODE <-> C_debounce <-> GND", "MCU_CORE"));
    } else if key.contains("crystal") || key.contains("osc") || key.contains("xtal") {
        let cl_pf = round_to_e12((2.0 * (p.crystal_cl_pf - p.c_stray_pf)).max(10.0));
        out.push(spec("xtal_load_caps", "timing_crystal", "Crystal load capacitor pair (CL1, CL2)", "Crystal Oscillator", "C",
            format!("{}pF", cl_pf.round() as i64), "50V C0G/NP0".into(), 2, "Device:C", "Capacitor_SMD:C_0603_1608Metric",
            format!("CL_ext = 2 * ({:.1}pF - {:.1}pF stray) = {:.0}pF (C0G/NP0 required)", p.crystal_cl_pf, p.c_stray_pf, cl_pf),
            "Directly adjacent to Y* XIN/XOUT pins", "XIN <-> CL1 <-> GND; XOUT <-> CL2 <-> GND", "MCU_CORE"));
        out.push(spec("xtal_damping", "timing_crystal", "Optional crystal drive-level limiting resistor", "Crystal Oscillator", "R",
            "220R".into(), "0.1W".into(), 1, "Device:R", "Resistor_SMD:R_0603_1608Metric",
            "Prevents crystal overdrive on fast CMOS oscillator outputs (0R-220R tunable)".into(),
            "In series with XOUT pin", "MCU_XOUT <-> 220R <-> Y.3", "MCU_CORE"));
    } else if key.contains("i2c") {
        let tr_ns = if p.i2c_speed_khz >= 900.0 { 120.0 } else if p.i2c_speed_khz >= 350.0 { 300.0 } else { 1000.0 };
        let r_max = (tr_ns * 1e-9) / (0.8473 * (p.bus_capacitance_pf.max(20.0) * 1e-12));
        let r_min = (p.vcc_v - 0.4).max(0.5) / 0.003;
        let target_r = round_to_e12((r_min * 1.5).max(r_max * 0.55).clamp(1000.0, 10000.0));
        out.push(spec("i2c_pullups", "pullup_pulldown", "I2C open-drain SDA & SCL pull-up resistors", "I2C Bus", "R",
            format_resistance(target_r), "0.1W".into(), 2, "Device:R", "Resistor_SMD:R_0603_1608Metric",
            format!("Sized for {:.0}kHz @ {:.0}pF & {}V (Rmin={:.0}R, Rmax={:.0}R)", p.i2c_speed_khz, p.bus_capacitance_pf, p.vcc_v, r_min, r_max),
            "Placed once per I2C bus segment near master/pull-up rail", "SDA <-> R_pu <-> VCC; SCL <-> R_pu <-> VCC", "COMMS_INTERFACE"));
    } else if key.contains("spi") {
        out.push(spec("spi_cs_pu", "pullup_pulldown", "SPI CS/NSS idle pull-up resistor", "SPI Bus", "R",
            "10k".into(), "0.1W".into(), 1, "Device:R", "Resistor_SMD:R_0603_1608Metric",
            "Keeps slave deselected while MCU GPIOs are Hi-Z during boot/reset".into(),
            "Near SPI peripheral CS pin", "SPI_CS <-> 10k <-> VCC", "COMMS_INTERFACE"));
        out.push(spec("spi_series_term", "termination_protection", "SPI SCK/MOSI source damping resistors", "SPI Bus", "R",
            "33R".into(), "0.1W".into(), 2, "Device:R", "Resistor_SMD:R_0603_1608Metric",
            "Suppresses ringing/overshoot on high-speed clock & MOSI edges".into(),
            "Adjacent to MCU SPI driver pins", "MCU_SCK -> 33R -> SCK; MCU_MOSI -> 33R -> MOSI", "COMMS_INTERFACE"));
    } else if key.contains("onewire") || key.contains("1wire") || key.contains("ds18b20") {
        out.push(spec("onewire_pullup", "pullup_pulldown", "1-Wire DQ strong pull-up resistor", "1-Wire Sensor", "R",
            "4.7k".into(), "0.1W".into(), 1, "Device:R", "Resistor_SMD:R_0603_1608Metric",
            "Required by DS18B20 / 1-Wire open-drain DQ bus specification".into(),
            "At MCU or sensor bus junction", "DQ <-> 4.7k <-> VCC", "SENSOR_INPUT"));
    } else if key.contains("uart") {
        out.push(spec("uart_series", "termination_protection", "UART TX/RX series protection resistors", "UART", "R",
            "220R".into(), "0.1W".into(), 2, "Device:R", "Resistor_SMD:R_0603_1608Metric",
            "Limits contention currents if TX-to-TX miswired or powered sequentially".into(),
            "In series on TX and RX lines", "MCU_TX <-> 220R <-> TX; MCU_RX <-> 220R <-> RX", "COMMS_INTERFACE"));
        if p.vin_max_v >= 4.5 && p.vcc_v <= 3.6 {
            out.push(spec("uart_5v_3v3_divider", "level_shift", "5V -> 3.3V UART RX resistor divider", "UART Level Shift", "R",
                "1k + 2k".into(), "0.1W 1%".into(), 2, "Device:R", "Resistor_SMD:R_0603_1608Metric",
                "V_out = 5V * (2k / (1k + 2k)) = 3.33V safe for 3.3V RX input".into(),
                "Between 5V TX source and 3.3V RX pin", "TX_5V -> 1k -> RX_3V3; RX_3V3 -> 2k -> GND", "COMMS_INTERFACE"));
        }
    } else if key.contains("usb") {
        out.push(spec("usb_c_cc", "termination_protection", "USB-C CC1 & CC2 dual 5.1k pull-downs", "USB-C", "R",
            "5.1k".into(), "0.1W 1%".into(), 2, "Device:R", "Resistor_SMD:R_0603_1608Metric",
            "Two independent 5.1k resistors identify device sink to USB-C PD hosts".into(),
            "Adjacent to USB-C CC1 and CC2 pins (never share one resistor!)", "CC1 <-> 5.1k <-> GND; CC2 <-> 5.1k <-> GND", "POWER_ENTRY"));
        out.push(spec("usb_esd", "termination_protection", "USB VBUS/D+/D- TVS ESD protection array", "USB-C", "D",
            "USBLC6-2SC6".into(), "5V".into(), 1, "Power_Protection:USBLC6-2SC6", "Package_TO_SOT_SMD:SOT-23-6",
            "Low-capacitance (<3pF) ESD clamp protecting USB transceiver from IEC 61000-4-2".into(),
            "Directly behind USB receptacle", "Inline on D+, D-, VBUS to GND", "POWER_ENTRY"));
        out.push(spec("usb_polyfuse", "termination_protection", "VBUS resettable PTC polyfuse", "USB-C", "F",
            format!("{}mA", ((p.i_load_a.max(0.5) * 1.5) * 1000.0).round() as i64), "6V-16V".into(), 1, "Device:Polyfuse", "Fuse:Fuse_1206_3216Metric",
            format!("Sized 1.5x load ({:.2}A) to protect USB host against downstream shorts", p.i_load_a.max(0.5)),
            "Immediately at VBUS connector pin", "VBUS_CONN -> F1 -> +5V", "POWER_ENTRY"));
    } else if key.contains("can") {
        out.push(spec("can_term", "termination_protection", "CAN 120 Ohm differential termination", "CAN Bus", "R",
            "120R".into(), "0.25W 1%".into(), 1, "Device:R", "Resistor_SMD:R_0805_2012Metric",
            "Matches 120 Ohm twisted-pair characteristic impedance to prevent reflections".into(),
            "At CAN bus end node across CANH and CANL", "CANH <-> 120R <-> CANL", "COMMS_INTERFACE"));
        out.push(spec("can_tvs", "termination_protection", "CAN bus bidirectional ESD TVS diode", "CAN Bus", "D",
            "PESD1CAN".into(), "24V".into(), 1, "Device:D_TVS_Dual_AAC", "Package_TO_SOT_SMD:SOT-23",
            "Protects transceiver against +/-24V bus faults & automotive transients".into(),
            "Adjacent to CAN connector", "CANH/CANL <-> TVS <-> GND", "COMMS_INTERFACE"));
    } else if key.contains("rs485") || key.contains("modbus") {
        out.push(spec("rs485_term", "termination_protection", "RS-485 120 Ohm termination + 680 Ohm fail-safe bias", "RS-485", "R",
            "120R + 2x 680R".into(), "0.25W".into(), 3, "Device:R", "Resistor_SMD:R_0805_2012Metric",
            "120R line termination + 680R A-to-VCC & B-to-GND maintains >200mV idle fail-safe".into(),
            "Between RS-485 transceiver and connector", "A<->120R<->B; A<->680R<->VCC; B<->680R<->GND", "COMMS_INTERFACE"));
        out.push(spec("rs485_tvs", "termination_protection", "RS-485 asymmetric TVS surge suppressor", "RS-485", "D",
            "SM712".into(), "12V/-7V".into(), 1, "Device:D_TVS", "Package_TO_SOT_SMD:SOT-23",
            "Matches -7V..+12V common-mode range of industrial RS-485 transceivers".into(),
            "At RS-485 field connector", "A/B <-> SM712 <-> GND", "COMMS_INTERFACE"));
    } else if key.contains("led") {
        let r_led = round_e12_ceil(((p.vcc_v - p.led_vf_v).max(0.5)) / (p.led_if_ma.max(1.0) / 1000.0));
        out.push(spec("led_series_r", "filter_bias", "Indicator LED current-limiting resistor", "Indicator LED", "R",
            format_resistance(r_led), "0.1W".into(), 1, "Device:R", "Resistor_SMD:R_0603_1608Metric",
            format!("R = ({:.1}V - {:.1}V) / {:.1}mA = {}", p.vcc_v, p.led_vf_v, p.led_if_ma, format_resistance(r_led)),
            "In series with LED anode or cathode", "VCC/GPIO -> R_LED -> LED -> GND", "ACTUATOR_OUTPUT"));
    } else if key.contains("mosfet") || key.contains("relay") || key.contains("solenoid") || key.contains("motor") {
        out.push(spec("fet_gate_series", "power_stage", "Gate series damping + gate-source pull-down resistors", "MOSFET/Relay Driver", "R",
            "100R + 10k".into(), "0.1W".into(), 2, "Device:R", "Resistor_SMD:R_0603_1608Metric",
            "100R suppresses gate ringing; 10k keeps MOSFET OFF while MCU resets".into(),
            "Directly at MOSFET Gate pin", "MCU_GPIO -> 100R -> GATE; GATE <-> 10k <-> GND", "ACTUATOR_OUTPUT"));
        out.push(spec("inductive_flyback", "termination_protection", "Freewheeling flyback diode across coil/load", "MOSFET/Relay Driver", "D",
            "1N4148 / SS14".into(), format!("{}V", derate_voltage_v(p.vin_v.max(12.0))), 1, "Device:D_Schottky", "Diode_SMD:D_SMA",
            "Clamps inductive L*dI/dt turn-off spike across relay coil or solenoid".into(),
            "Directly across relay coil / inductive load pins", "Cathode -> +V_COIL; Anode -> Drain/Collector", "ACTUATOR_OUTPUT"));
    } else if key.contains("ldo") {
        let cap_v = format!("{}V X7R", derate_voltage_v(p.vin_v.max(p.vcc_v)));
        out.push(spec("ldo_in_out_caps", "power_stage", "LDO input/output 10uF + 100nF ceramic capacitors", "LDO Regulator", "C",
            "10uF + 100nF".into(), cap_v, 4, "Device:C", "Capacitor_SMD:C_0805_2012Metric",
            "Maintains LDO phase margin and transient line/load regulation stability".into(),
            "<= 3mm of VIN and VOUT pins", "VIN <-> 10uF||100nF <-> GND; VOUT <-> 10uF||100nF <-> GND", "POWER_REGULATOR"));
        out.push(spec("ldo_en_pu", "power_stage", "LDO Enable pull-up resistor", "LDO Regulator", "R",
            "100k".into(), "0.1W".into(), 1, "Device:R", "Resistor_SMD:R_0603_1608Metric",
            "Ensures EN pin never floats if not driven by MCU sequencer".into(),
            "Beside LDO EN pin", "EN <-> 100k <-> VIN", "POWER_REGULATOR"));
    } else if key.contains("buck") || key.contains("dcdc") {
        let cap_v = format!("{}V X7R", derate_voltage_v(p.vin_v.max(p.vcc_v)));
        let r_bot = 10_000.0;
        let r_top = round_to_e12((r_bot * ((p.vout_v / p.vref_v.max(0.4)) - 1.0)).max(1000.0));
        let i_sat = (p.i_load_a.max(0.25) * 2.6).max(1.0);
        out.push(spec("buck_inductor", "power_stage", "Shielded power inductor with >=260% Isat margin", "Buck Converter", "L",
            "4.7uH-10uH".into(), format!("Isat >= {:.2}A", i_sat), 1, "Device:L", "Inductor_SMD:L_Bourns-SRN4018",
            format!("200% transient rule: Isat >= 2.6 * {:.2}A = {:.2}A", p.i_load_a.max(0.25), i_sat),
            "Directly between SW node and VOUT bulk cap", "SW -> L -> VOUT", "POWER_REGULATOR"));
        out.push(spec("buck_caps", "power_stage", "Buck input/output 22uF + 100nF X7R MLCC bank", "Buck Converter", "C",
            "22uF + 100nF".into(), cap_v.clone(), 4, "Device:C", "Capacitor_SMD:C_0805_2012Metric",
            "Minimizes input ripple current stress and output voltage ripple".into(),
            "Tight high-di/dt hot loop <= 3mm of VIN/GND", "VIN <-> 22uF||100nF <-> GND; VOUT <-> 22uF||100nF <-> GND", "POWER_REGULATOR"));
        out.push(spec("buck_boot", "power_stage", "High-side bootstrap capacitor (BOOT-SW)", "Buck Converter", "C",
            "100nF".into(), cap_v, 1, "Device:C", "Capacitor_SMD:C_0603_1608Metric",
            "Supplies internal high-side MOSFET gate driver float voltage".into(),
            "Directly across BOOT/BST and SW pins", "BOOT <-> 100nF <-> SW", "POWER_REGULATOR"));
        out.push(spec("buck_fb_div", "power_stage", "Buck feedback divider resistors (R_top / R_bot)", "Buck Converter", "R",
            format!("{} / 10k", format_resistance(r_top)), "0.1W 1%".into(), 2, "Device:R", "Resistor_SMD:R_0603_1608Metric",
            format!("Vout = {:.2}V * (1 + {} / 10k) for target {:.2}V rail", p.vref_v, format_resistance(r_top), p.vout_v),
            "Close to FB pin away from switching SW node", "VOUT -> R_top -> FB -> 10k -> GND", "POWER_REGULATOR"));
    } else if key.contains("adc") || key.contains("divider") || key.contains("sensor") {
        let r_bot = 10_000.0;
        let ratio = ((p.vin_max_v / p.vcc_v.max(1.2)) - 1.0).max(0.0);
        let r_top = if ratio > 0.05 { round_to_e12(r_bot * ratio) } else { 1000.0 };
        out.push(spec("adc_aaf_rc", "filter_bias", "ADC scaling / series RC anti-aliasing filter", "Analog / ADC", "R",
            format!("{} + 100nF", format_resistance(r_top)), "0.1W 1%".into(), 2, "Device:R", "Resistor_SMD:R_0603_1608Metric",
            format!("Attenuates up to {:.1}V into {:.1}V ADC + 100nF sampling charge bucket", p.vin_max_v, p.vcc_v),
            "Directly next to MCU ADC input pin", "VIN -> R_top -> ADC_PIN; ADC_PIN <-> R_bot||100nF <-> GND", "ANALOG_AFE"));
    }
    out
}

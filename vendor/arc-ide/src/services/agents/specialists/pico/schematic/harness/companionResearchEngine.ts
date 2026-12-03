/**
 * companionResearchEngine.ts — Generalized Supporting Component Research & Gap Audit Engine.
 * Mirrors native Rust `ecad::companion_research` mathematically for headless Node/Vitest
 * and pre-flight TypeScript orchestration without mocks. Strictly < 500 lines.
 */
import { extractSchematicGeometryAndNets, ParsedSchematicModel } from './sexpEngine';

export interface SupportingComponentSpec {
    id: string;
    category: string;
    role: string;
    architectureOrSubsystem: string;
    refPrefix: string;
    value: string;
    voltageOrPowerRating: string;
    quantity: number;
    libId: string;
    footprint: string;
    formulaRationale: string;
    placementRule: string;
    wiringRule: string;
    targetBlock: string;
}

export interface ResearchRequirementsInput {
    architectures?: string[];
    subsystems?: string[];
    interfaces?: string[];
    requirements?: string;
    schPath?: string;
    sch_path?: string;
    vccV?: number;
    vcc_v?: number;
    vinV?: number;
    vin_v?: number;
    voutV?: number;
    vout_v?: number;
    vrefV?: number;
    vref_v?: number;
    vinMaxV?: number;
    vin_max_v?: number;
    iLoadA?: number;
    i_load_a?: number;
    i2cSpeedKhz?: number;
    i2c_speed_khz?: number;
    busCapacitancePf?: number;
    bus_capacitance_pf?: number;
    crystalClPf?: number;
    crystal_cl_pf?: number;
    debounceMs?: number;
    debounce_ms?: number;
    ledVfV?: number;
    led_vf_v?: number;
    ledIfMa?: number;
    led_if_ma?: number;
}

export interface SchematicGapItem {
    severity: 'ERROR' | 'WARNING';
    category: string;
    reason: string;
    recommendedPart: SupportingComponentSpec;
}

export interface ParameterUpdateRecommendation {
    reference: string;
    currentValue: string;
    recommendedValue: string;
    recommendedFootprint: string;
    rationale: string;
}

export interface ComponentResearchReport {
    resolvedArchitectures: string[];
    resolvedSubsystems: string[];
    vccV: number;
    totalSupportingParts: number;
    recommendations: SupportingComponentSpec[];
    missingFromSchematic: SchematicGapItem[];
    parameterUpdates: ParameterUpdateRecommendation[];
    warnings: string[];
    summary: string;
}

const E12 = [1.0, 1.2, 1.5, 1.8, 2.2, 2.7, 3.3, 3.9, 4.7, 5.6, 6.8, 8.2];
const CAP_RATINGS_V = [6.3, 10, 16, 25, 35, 50, 100, 250, 400];

export function roundToE12(val: number): number {
    if (!Number.isFinite(val) || val <= 0) return 1;
    const exp = Math.floor(Math.log10(val));
    const decade = Math.pow(10, exp);
    const m = val / decade;
    let best = E12[0];
    let diff = Math.abs(m - best);
    for (let i = 1; i < E12.length; i++) {
        const d = Math.abs(m - E12[i]);
        if (d < diff) { best = E12[i]; diff = d; }
    }
    return m > 9.1 ? 10 * decade : Math.round(best * decade * 1000) / 1000;
}

export function roundE12Ceil(val: number): number {
    if (!Number.isFinite(val) || val <= 0) return 10;
    const exp = Math.floor(Math.log10(val));
    const decade = Math.pow(10, exp);
    const m = val / decade;
    for (const b of E12) {
        if (b + 1e-6 >= m) return Math.round(b * decade * 1000) / 1000;
    }
    return 10 * decade;
}

export function derateVoltageV(railV: number): number {
    const target = Math.max(Math.abs(railV) * 2.0, 6.3);
    for (const r of CAP_RATINGS_V) {
        if (r >= target) return r;
    }
    return 400;
}

export function formatResistance(ohms: number): string {
    if (ohms >= 1_000_000) return `${(ohms / 1_000_000).toFixed(1).replace(/\.0$/, '')}MOhm`;
    if (ohms >= 1000) {
        const k = Math.round((ohms / 1000) * 10) / 10;
        return `${String(k).replace(/\.0$/, '')}k`;
    }
    return `${Math.round(ohms)}R`;
}

export function formatCapNf(nf: number): string {
    if (nf >= 1000) {
        const uf = nf / 1000;
        return Math.abs(uf - Math.round(uf)) < 1e-4 ? `${Math.round(uf)}uF` : `${uf.toFixed(1)}uF`;
    }
    if (nf >= 1) return `${Math.round(nf)}nF`;
    return `${Math.round(nf * 1000)}pF`;
}

function pushUnique(arr: string[], item: string): void {
    const t = item.trim();
    if (!t) return;
    if (!arr.some((e) => e.toLowerCase() === t.toLowerCase())) arr.push(t);
}

function inferFromText(text: string, archs: string[], subs: string[]): void {
    const low = text.toLowerCase();
    const archMap: Array<[string, string]> = [
        ['stm32', 'stm32'], ['esp32', 'esp32'], ['esp8266', 'esp8266'], ['esp-07', 'esp8266'],
        ['rp2040', 'rp2040'], ['rp2350', 'rp2350'], ['pico', 'rp2040'],
        ['atmega', 'avr'], ['arduino', 'avr'], ['avr', 'avr'], ['nrf52', 'nrf52'],
    ];
    for (const [kw, arch] of archMap) if (low.includes(kw)) pushUnique(archs, arch);

    const subMap: Array<[string, string]> = [
        ['decoupl', 'decoupling'], ['bypass', 'decoupling'], ['switch', 'switch'], ['button', 'switch'],
        ['debounce', 'debounce'], ['reset', 'reset'], ['crystal', 'crystal'], ['xtal', 'crystal'],
        ['oscillator', 'crystal'], ['i2c', 'i2c'], ['spi', 'spi'], ['uart', 'uart'],
        ['1-wire', 'onewire'], ['1wire', 'onewire'], ['ds18b20', 'onewire'],
        ['usb-c', 'usb_c'], ['usbc', 'usb_c'], ['usb', 'usb_c'],
        ['can', 'can'], ['rs485', 'rs485'], ['rs-485', 'rs485'], ['modbus', 'rs485'],
        ['ldo', 'ldo'], ['ams1117', 'ldo'], ['lm1117', 'ldo'], ['buck', 'buck'],
        ['led', 'led'], ['mosfet', 'mosfet'], ['relay', 'relay'], ['motor', 'motor'],
        ['adc', 'adc'], ['divider', 'adc'], ['sensor', 'adc'],
    ];
    for (const [kw, sub] of subMap) if (low.includes(kw)) pushUnique(subs, sub);
}

function buildArchitectureSpecs(arch: string, vccV: number): SupportingComponentSpec[] {
    const vr = `${derateVoltageV(vccV)}V X7R`;
    const k = arch.toLowerCase();
    if (k.includes('stm32')) {
        return [
            { id: 'stm32_vdd_hf', category: 'decoupling', role: 'Per-VDD HF decoupling capacitor', architectureOrSubsystem: 'STM32', refPrefix: 'C', value: '100nF', voltageOrPowerRating: vr, quantity: 4, libId: 'Device:C', footprint: 'Capacitor_SMD:C_0603_1608Metric', formulaRationale: 'One 100nF X7R MLCC per VDD/VDDIO pin <= 2mm', placementRule: '<= 2mm from each VDD/VSS pair', wiringRule: 'VDD <-> 100nF <-> GND', targetBlock: 'MCU_CORE' },
            { id: 'stm32_vdd_bulk', category: 'decoupling', role: 'MCU bulk reservoir capacitor', architectureOrSubsystem: 'STM32', refPrefix: 'C', value: '4.7uF', voltageOrPowerRating: vr, quantity: 1, libId: 'Device:C', footprint: 'Capacitor_SMD:C_0805_2012Metric', formulaRationale: 'Mid-band reservoir paired with local 100nF MLCCs', placementRule: 'At MCU power entry bus', wiringRule: 'VDD <-> 4.7uF <-> GND', targetBlock: 'MCU_CORE' },
            { id: 'stm32_vdda_filter', category: 'filter_bias', role: 'VDDA analog supply ferrite + dual bypass', architectureOrSubsystem: 'STM32', refPrefix: 'FB', value: '600R@100MHz', voltageOrPowerRating: '500mA', quantity: 1, libId: 'Device:FerriteBead', footprint: 'Inductor_SMD:L_0603_1608Metric', formulaRationale: 'Isolates ADC/PLL analog supply from digital noise', placementRule: 'Adjacent to VDDA/VSSA pins', wiringRule: 'VDD -> FB -> VDDA; VDDA <-> 1uF+100nF <-> VSSA', targetBlock: 'MCU_CORE' },
            { id: 'stm32_nrst_rc', category: 'reset_boot', role: 'NRST noise filter capacitor', architectureOrSubsystem: 'STM32', refPrefix: 'C', value: '100nF', voltageOrPowerRating: vr, quantity: 1, libId: 'Device:C', footprint: 'Capacitor_SMD:C_0603_1608Metric', formulaRationale: 'Stabilizes internal NRST pull-up during POR/ESD', placementRule: 'Beside NRST pin', wiringRule: 'NRST <-> 100nF <-> GND', targetBlock: 'MCU_CORE' },
            { id: 'stm32_boot0_pd', category: 'reset_boot', role: 'BOOT0 deterministic boot pull-down', architectureOrSubsystem: 'STM32', refPrefix: 'R', value: '10k', voltageOrPowerRating: '0.1W', quantity: 1, libId: 'Device:R', footprint: 'Resistor_SMD:R_0603_1608Metric', formulaRationale: 'Ensures reliable boot from main Flash', placementRule: 'Next to BOOT0 pin', wiringRule: 'BOOT0 <-> 10k <-> GND', targetBlock: 'MCU_CORE' },
        ];
    }
    if (k.includes('esp32') || k.includes('esp8266')) {
        return [
            { id: 'esp_rf_hf', category: 'decoupling', role: 'RF/Digital 3V3 HF ceramic bypass', architectureOrSubsystem: 'ESP32/ESP8266', refPrefix: 'C', value: '100nF', voltageOrPowerRating: vr, quantity: 2, libId: 'Device:C', footprint: 'Capacitor_SMD:C_0603_1608Metric', formulaRationale: 'Handles high-di/dt TX RF PA switching', placementRule: '<= 2mm of 3V3 pin', wiringRule: '+3V3 <-> 100nF <-> GND', targetBlock: 'MCU_CORE' },
            { id: 'esp_rf_bulk', category: 'decoupling', role: 'ESP RF TX burst bulk capacitor', architectureOrSubsystem: 'ESP32/ESP8266', refPrefix: 'C', value: '10uF', voltageOrPowerRating: vr, quantity: 1, libId: 'Device:C', footprint: 'Capacitor_SMD:C_0805_2012Metric', formulaRationale: 'Supports 400mA Wi-Fi calibration TX bursts', placementRule: 'Within 5mm of 3V3 pin', wiringRule: '+3V3 <-> 10uF <-> GND', targetBlock: 'MCU_CORE' },
            { id: 'esp_en_pullup', category: 'reset_boot', role: 'EN / CHIP_PU RC reset pull-up resistor', architectureOrSubsystem: 'ESP32/ESP8266', refPrefix: 'R', value: '10k', voltageOrPowerRating: '0.1W', quantity: 1, libId: 'Device:R', footprint: 'Resistor_SMD:R_0603_1608Metric', formulaRationale: 'RC POR delay with 1uF (tau = 10ms)', placementRule: 'Adjacent to EN pin', wiringRule: 'EN <-> 10k <-> +3V3', targetBlock: 'MCU_CORE' },
            { id: 'esp_en_delay_cap', category: 'reset_boot', role: 'EN / CHIP_PU POR timing capacitor', architectureOrSubsystem: 'ESP32/ESP8266', refPrefix: 'C', value: '1uF', voltageOrPowerRating: vr, quantity: 1, libId: 'Device:C', footprint: 'Capacitor_SMD:C_0603_1608Metric', formulaRationale: 'Delays EN rising edge past 3V3 ramp', placementRule: 'Adjacent to EN pin', wiringRule: 'EN <-> 1uF <-> GND', targetBlock: 'MCU_CORE' },
            { id: 'esp_strap_io0', category: 'reset_boot', role: 'GPIO0 / GPIO2 boot strapping pull-ups', architectureOrSubsystem: 'ESP32/ESP8266', refPrefix: 'R', value: '10k', voltageOrPowerRating: '0.1W', quantity: 2, libId: 'Device:R', footprint: 'Resistor_SMD:R_0603_1608Metric', formulaRationale: 'Prevents unintended bootloader mode entry', placementRule: 'Adjacent to GPIO0 / GPIO2', wiringRule: 'GPIO0/2 <-> 10k <-> +3V3', targetBlock: 'MCU_CORE' },
        ];
    }
    if (k.includes('rp2040') || k.includes('rp2350')) {
        return [
            { id: 'rp_iovdd_hf', category: 'decoupling', role: 'Per-IOVDD/DVDD 100nF bypass array', architectureOrSubsystem: 'RP2040/RP2350', refPrefix: 'C', value: '100nF', voltageOrPowerRating: vr, quantity: 7, libId: 'Device:C', footprint: 'Capacitor_SMD:C_0402_1005Metric', formulaRationale: 'One 100nF per IOVDD/DVDD/ADC_AVDD pin', placementRule: 'Directly at each power pin', wiringRule: 'Power pin <-> 100nF <-> GND', targetBlock: 'MCU_CORE' },
            { id: 'rp_vreg_bulk', category: 'decoupling', role: 'VREG_IN / VREG_VOUT 1uF X5R stability caps', architectureOrSubsystem: 'RP2040/RP2350', refPrefix: 'C', value: '1uF', voltageOrPowerRating: vr, quantity: 2, libId: 'Device:C', footprint: 'Capacitor_SMD:C_0603_1608Metric', formulaRationale: 'Required for internal 1.1V LDO stability', placementRule: 'Beside VREG pins', wiringRule: 'VREG <-> 1uF <-> GND', targetBlock: 'MCU_CORE' },
            { id: 'rp_usb_series', category: 'termination_protection', role: 'USB D+/D- 27R series termination', architectureOrSubsystem: 'RP2040/RP2350', refPrefix: 'R', value: '27R', voltageOrPowerRating: '0.1W 1%', quantity: 2, libId: 'Device:R', footprint: 'Resistor_SMD:R_0603_1608Metric', formulaRationale: 'Matches 45 Ohm single-ended USB FS line impedance', placementRule: 'Adjacent to USB_DP / USB_DM', wiringRule: 'USB_DP/DM <-> 27R <-> D+/D-', targetBlock: 'MCU_CORE' },
            { id: 'rp_qspi_cs', category: 'pullup_pulldown', role: 'QSPI_SS 10k pull-up', architectureOrSubsystem: 'RP2040/RP2350', refPrefix: 'R', value: '10k', voltageOrPowerRating: '0.1W', quantity: 1, libId: 'Device:R', footprint: 'Resistor_SMD:R_0603_1608Metric', formulaRationale: 'Deselects external flash during reset', placementRule: 'Beside QSPI_SS', wiringRule: 'QSPI_SS <-> 10k <-> +3V3', targetBlock: 'MCU_CORE' },
        ];
    }
    if (k.includes('nrf52')) {
        return [
            { id: 'nrf_vdd_hf', category: 'decoupling', role: 'nRF52 VDD/DEC1/DEC4 RF decoupling array', architectureOrSubsystem: 'nRF52', refPrefix: 'C', value: '100nF', voltageOrPowerRating: vr, quantity: 4, libId: 'Device:C', footprint: 'Capacitor_SMD:C_0402_1005Metric', formulaRationale: 'Low-ESL 100nF bypass on VDD/DEC1 and 1uF on DEC4 per Nordic reference design', placementRule: 'Directly at VDD, DEC1, DEC4 pins', wiringRule: 'VDD/DEC* <-> 100nF/1uF <-> GND', targetBlock: 'MCU_CORE' },
            { id: 'nrf_dcdc_choke', category: 'power_stage', role: 'nRF52 DCC DCDC 10uH inductor stage', architectureOrSubsystem: 'nRF52', refPrefix: 'L', value: '10uH', voltageOrPowerRating: '150mA', quantity: 1, libId: 'Device:L', footprint: 'Inductor_SMD:L_0603_1608Metric', formulaRationale: 'Enables internal buck DCDC converter reducing BLE current ~45%', placementRule: '<= 2mm from DCC and DEC4 pins', wiringRule: 'DCC -> 10uH -> DEC4', targetBlock: 'MCU_CORE' },
        ];
    }
    if (k.includes('avr') || k.includes('atmega') || k.includes('arduino')) {
        return [
            { id: 'avr_vcc_hf', category: 'decoupling', role: 'VCC/AVCC/AREF 100nF decoupling', architectureOrSubsystem: 'AVR/ATmega', refPrefix: 'C', value: '100nF', voltageOrPowerRating: vr, quantity: 3, libId: 'Device:C', footprint: 'Capacitor_SMD:C_0603_1608Metric', formulaRationale: 'Bypass VCC, AVCC, and AREF analog reference', placementRule: '<= 2mm of VCC/AVCC/AREF', wiringRule: 'Pin <-> 100nF <-> GND', targetBlock: 'MCU_CORE' },
            { id: 'avr_reset_pu', category: 'reset_boot', role: '~RESET 10k pull-up + 1N4148 clamp', architectureOrSubsystem: 'AVR/ATmega', refPrefix: 'R', value: '10k', voltageOrPowerRating: '0.1W', quantity: 1, libId: 'Device:R', footprint: 'Resistor_SMD:R_0603_1608Metric', formulaRationale: 'Holds ~RESET HIGH while allowing ISP override', placementRule: 'Beside ~RESET pin', wiringRule: '~RESET <-> 10k <-> VCC', targetBlock: 'MCU_CORE' },
            { id: 'avr_avcc_choke', category: 'filter_bias', role: 'AVCC 10uH LC noise filter inductor', architectureOrSubsystem: 'AVR/ATmega', refPrefix: 'L', value: '10uH', voltageOrPowerRating: '100mA', quantity: 1, libId: 'Device:L', footprint: 'Inductor_SMD:L_0603_1608Metric', formulaRationale: 'Microchip AN2519 LC filter for low-noise ADC', placementRule: 'Series before AVCC pin', wiringRule: 'VCC -> 10uH -> AVCC', targetBlock: 'MCU_CORE' },
        ];
    }
    return [
        { id: 'gen_mcu_hf', category: 'decoupling', role: 'MCU per-rail 100nF decoupling', architectureOrSubsystem: 'Generic MCU', refPrefix: 'C', value: '100nF', voltageOrPowerRating: vr, quantity: 2, libId: 'Device:C', footprint: 'Capacitor_SMD:C_0603_1608Metric', formulaRationale: 'Tier-1 HF bypass at IC power pins', placementRule: '<= 2mm of IC power pins', wiringRule: 'VCC <-> 100nF <-> GND', targetBlock: 'MCU_CORE' },
        { id: 'gen_mcu_rst', category: 'reset_boot', role: 'MCU Reset pull-up + filter network', architectureOrSubsystem: 'Generic MCU', refPrefix: 'R', value: '10k', voltageOrPowerRating: '0.1W', quantity: 1, libId: 'Device:R', footprint: 'Resistor_SMD:R_0603_1608Metric', formulaRationale: 'Stabilizes active-low RESET input', placementRule: 'Beside RESET pin', wiringRule: 'NRST <-> 10k <-> VCC', targetBlock: 'MCU_CORE' },
    ];
}

function buildSubsystemSpecs(
    sub: string,
    opts: { vccV: number; vinV: number; voutV: number; vrefV: number; vinMaxV: number; iLoadA: number; i2cSpeedKhz: number; busCapPf: number; crystalClPf: number; debounceMs: number; ledVfV: number; ledIfMa: number }
): SupportingComponentSpec[] {
    const k = sub.toLowerCase();
    const vr = `${derateVoltageV(opts.vccV)}V X7R`;
    if (k.includes('decoupl') || k.includes('power')) {
        return [
            { id: 'pdn_tier1_hf', category: 'decoupling', role: 'Tier-1 HF ceramic decoupling cap', architectureOrSubsystem: 'PDN', refPrefix: 'C', value: '100nF', voltageOrPowerRating: vr, quantity: 2, libId: 'Device:C', footprint: 'Capacitor_SMD:C_0603_1608Metric', formulaRationale: 'Shunts HF switching currents locally', placementRule: '<= 2mm of IC VCC pin', wiringRule: 'VCC <-> 100nF <-> GND', targetBlock: 'POWER_REGULATOR' },
            { id: 'pdn_tier3_bulk', category: 'decoupling', role: 'Tier-3 bulk hold-up capacitor', architectureOrSubsystem: 'PDN', refPrefix: 'C', value: '10uF', voltageOrPowerRating: vr, quantity: 1, libId: 'Device:C', footprint: 'Capacitor_SMD:C_0805_2012Metric', formulaRationale: 'Buffers transient load steps', placementRule: 'At block power rail entry', wiringRule: 'VCC <-> 10uF <-> GND', targetBlock: 'POWER_REGULATOR' },
        ];
    }
    if (k.includes('switch') || k.includes('debounce') || k.includes('button') || k.includes('reset')) {
        const cNf = Math.min(2200, Math.max(100, roundToE12((Math.max(1, opts.debounceMs) * 1e-3 / 10_000) * 1e9)));
        return [
            { id: 'sw_pullup', category: 'debounce', role: 'Switch pull-up resistor', architectureOrSubsystem: 'Switch/Debounce', refPrefix: 'R', value: '10k', voltageOrPowerRating: '0.1W', quantity: 1, libId: 'Device:R', footprint: 'Resistor_SMD:R_0603_1608Metric', formulaRationale: `Sets idle HIGH state at ${opts.vccV}V`, placementRule: 'Within 5mm of SW*', wiringRule: 'VCC <-> 10k <-> SW_NODE', targetBlock: 'MCU_CORE' },
            { id: 'sw_series_iso', category: 'debounce', role: 'Switch RC series isolation resistor', architectureOrSubsystem: 'Switch/Debounce', refPrefix: 'R', value: '1k', voltageOrPowerRating: '0.1W', quantity: 1, libId: 'Device:R', footprint: 'Resistor_SMD:R_0603_1608Metric', formulaRationale: 'Limits contact discharge current into debounce cap', placementRule: 'Between SW_NODE and debounce cap', wiringRule: 'SW_NODE <-> 1k <-> MCU_PIN_NODE', targetBlock: 'MCU_CORE' },
            { id: 'sw_debounce_cap', category: 'debounce', role: 'Hardware RC debounce capacitor', architectureOrSubsystem: 'Switch/Debounce', refPrefix: 'C', value: formatCapNf(cNf), voltageOrPowerRating: vr, quantity: 1, libId: 'Device:C', footprint: 'Capacitor_SMD:C_0603_1608Metric', formulaRationale: `C = tau / R = ${opts.debounceMs}ms / 10k = ${formatCapNf(cNf)}`, placementRule: 'Next to MCU GPIO/NRST pin', wiringRule: 'MCU_PIN_NODE <-> C_debounce <-> GND', targetBlock: 'MCU_CORE' },
        ];
    }
    if (k.includes('crystal') || k.includes('osc') || k.includes('xtal')) {
        const cl = roundToE12(Math.max(10, 2 * (opts.crystalClPf - 4)));
        return [
            { id: 'xtal_load_caps', category: 'timing_crystal', role: 'Crystal load capacitor pair (CL1, CL2)', architectureOrSubsystem: 'Crystal Oscillator', refPrefix: 'C', value: `${Math.round(cl)}pF`, voltageOrPowerRating: '50V C0G/NP0', quantity: 2, libId: 'Device:C', footprint: 'Capacitor_SMD:C_0603_1608Metric', formulaRationale: `CL_ext = 2*(${opts.crystalClPf}pF - 4pF stray) = ${Math.round(cl)}pF`, placementRule: 'Adjacent to Y* XIN/XOUT', wiringRule: 'XIN/XOUT <-> CL1/CL2 <-> GND', targetBlock: 'MCU_CORE' },
            { id: 'xtal_damping', category: 'timing_crystal', role: 'Crystal series damping resistor', architectureOrSubsystem: 'Crystal Oscillator', refPrefix: 'R', value: '220R', voltageOrPowerRating: '0.1W', quantity: 1, libId: 'Device:R', footprint: 'Resistor_SMD:R_0603_1608Metric', formulaRationale: 'Prevents crystal drive overdrive', placementRule: 'In series with XOUT', wiringRule: 'MCU_XOUT -> 220R -> Y.3', targetBlock: 'MCU_CORE' },
        ];
    }
    if (k.includes('i2c')) {
        const trNs = opts.i2cSpeedKhz >= 900 ? 120 : opts.i2cSpeedKhz >= 350 ? 300 : 1000;
        const rMax = (trNs * 1e-9) / (0.8473 * Math.max(20, opts.busCapPf) * 1e-12);
        const rMin = Math.max(0.5, opts.vccV - 0.4) / 0.003;
        const rPu = roundToE12(Math.min(10000, Math.max(1000, Math.max(rMin * 1.5, rMax * 0.55))));
        return [{ id: 'i2c_pullups', category: 'pullup_pulldown', role: 'I2C open-drain SDA & SCL pull-ups', architectureOrSubsystem: 'I2C Bus', refPrefix: 'R', value: formatResistance(rPu), voltageOrPowerRating: '0.1W', quantity: 2, libId: 'Device:R', footprint: 'Resistor_SMD:R_0603_1608Metric', formulaRationale: `Sized for ${opts.i2cSpeedKhz}kHz @ ${opts.busCapPf}pF & ${opts.vccV}V`, placementRule: 'Once per bus segment', wiringRule: 'SDA & SCL <-> R_pu <-> VCC', targetBlock: 'COMMS_INTERFACE' }];
    }
    if (k.includes('spi')) {
        return [
            { id: 'spi_cs_pu', category: 'pullup_pulldown', role: 'SPI CS idle pull-up', architectureOrSubsystem: 'SPI Bus', refPrefix: 'R', value: '10k', voltageOrPowerRating: '0.1W', quantity: 1, libId: 'Device:R', footprint: 'Resistor_SMD:R_0603_1608Metric', formulaRationale: 'Keeps SPI peripheral deselected at reset', placementRule: 'Near slave CS', wiringRule: 'CS <-> 10k <-> VCC', targetBlock: 'COMMS_INTERFACE' },
            { id: 'spi_series_term', category: 'termination_protection', role: 'SPI SCK/MOSI 33R series damping', architectureOrSubsystem: 'SPI Bus', refPrefix: 'R', value: '33R', voltageOrPowerRating: '0.1W', quantity: 2, libId: 'Device:R', footprint: 'Resistor_SMD:R_0603_1608Metric', formulaRationale: 'Suppresses fast-edge ringing', placementRule: 'Near MCU SCK/MOSI pins', wiringRule: 'MCU -> 33R -> Bus', targetBlock: 'COMMS_INTERFACE' },
        ];
    }
    if (k.includes('onewire') || k.includes('1wire') || k.includes('ds18b20')) {
        return [{ id: 'onewire_pullup', category: 'pullup_pulldown', role: '1-Wire DQ 4.7k pull-up', architectureOrSubsystem: '1-Wire Sensor', refPrefix: 'R', value: '4.7k', voltageOrPowerRating: '0.1W', quantity: 1, libId: 'Device:R', footprint: 'Resistor_SMD:R_0603_1608Metric', formulaRationale: 'Mandatory 1-Wire open-drain DQ pull-up', placementRule: 'At DQ bus node', wiringRule: 'DQ <-> 4.7k <-> VCC', targetBlock: 'SENSOR_INPUT' }];
    }
    if (k.includes('uart')) {
        const res: SupportingComponentSpec[] = [{ id: 'uart_series', category: 'termination_protection', role: 'UART TX/RX series protection', architectureOrSubsystem: 'UART', refPrefix: 'R', value: '220R', voltageOrPowerRating: '0.1W', quantity: 2, libId: 'Device:R', footprint: 'Resistor_SMD:R_0603_1608Metric', formulaRationale: 'Limits contention current', placementRule: 'Inline on TX/RX', wiringRule: 'TX/RX <-> 220R <-> Peer', targetBlock: 'COMMS_INTERFACE' }];
        if (opts.vinMaxV >= 4.5 && opts.vccV <= 3.6) {
            res.push({ id: 'uart_5v_3v3_divider', category: 'level_shift', role: '5V -> 3.3V UART RX divider', architectureOrSubsystem: 'UART Level Shift', refPrefix: 'R', value: '1k + 2k', voltageOrPowerRating: '0.1W 1%', quantity: 2, libId: 'Device:R', footprint: 'Resistor_SMD:R_0603_1608Metric', formulaRationale: '5V * 2k/(1k+2k) = 3.33V safe RX swing', placementRule: 'Between 5V TX & 3.3V RX', wiringRule: 'TX_5V -> 1k -> RX_3V3; RX_3V3 -> 2k -> GND', targetBlock: 'COMMS_INTERFACE' });
        }
        return res;
    }
    if (k.includes('usb')) {
        return [
            { id: 'usb_c_cc', category: 'termination_protection', role: 'USB-C dual independent 5.1k CC1/CC2 pull-downs', architectureOrSubsystem: 'USB-C', refPrefix: 'R', value: '5.1k', voltageOrPowerRating: '0.1W 1%', quantity: 2, libId: 'Device:R', footprint: 'Resistor_SMD:R_0603_1608Metric', formulaRationale: 'Dual independent 5.1k sink negotiation resistors', placementRule: 'Adjacent to CC1 and CC2', wiringRule: 'CC1/CC2 <-> 5.1k <-> GND', targetBlock: 'POWER_ENTRY' },
            { id: 'usb_esd', category: 'termination_protection', role: 'USB VBUS/D+/D- ESD TVS array', architectureOrSubsystem: 'USB-C', refPrefix: 'D', value: 'USBLC6-2SC6', voltageOrPowerRating: '5V', quantity: 1, libId: 'Power_Protection:USBLC6-2SC6', footprint: 'Package_TO_SOT_SMD:SOT-23-6', formulaRationale: 'IEC 61000-4-2 low-capacitance USB ESD clamp', placementRule: 'Behind USB connector', wiringRule: 'Inline D+/D-/VBUS to GND', targetBlock: 'POWER_ENTRY' },
            { id: 'usb_polyfuse', category: 'termination_protection', role: 'VBUS resettable PTC polyfuse', architectureOrSubsystem: 'USB-C', refPrefix: 'F', value: `${Math.round(Math.max(0.5, opts.iLoadA) * 1.5 * 1000)}mA`, voltageOrPowerRating: '6V-16V', quantity: 1, libId: 'Device:Polyfuse', footprint: 'Fuse:Fuse_1206_3216Metric', formulaRationale: '1.5x load current trip rating protects upstream USB host', placementRule: 'Immediately at VBUS pin', wiringRule: 'VBUS_CONN -> F1 -> +5V', targetBlock: 'POWER_ENTRY' },
        ];
    }
    if (k.includes('can')) {
        return [{ id: 'can_term', category: 'termination_protection', role: 'CAN 120R differential termination', architectureOrSubsystem: 'CAN Bus', refPrefix: 'R', value: '120R', voltageOrPowerRating: '0.25W 1%', quantity: 1, libId: 'Device:R', footprint: 'Resistor_SMD:R_0805_2012Metric', formulaRationale: 'Matches 120 Ohm twisted-pair impedance', placementRule: 'Across CANH & CANL at bus end', wiringRule: 'CANH <-> 120R <-> CANL', targetBlock: 'COMMS_INTERFACE' }];
    }
    if (k.includes('rs485') || k.includes('modbus')) {
        return [{ id: 'rs485_term', category: 'termination_protection', role: 'RS-485 120R term + 680R fail-safe bias', architectureOrSubsystem: 'RS-485', refPrefix: 'R', value: '120R + 2x 680R', voltageOrPowerRating: '0.25W', quantity: 3, libId: 'Device:R', footprint: 'Resistor_SMD:R_0805_2012Metric', formulaRationale: '120R line match + >200mV idle bias', placementRule: 'At RS-485 connector', wiringRule: 'A<->120R<->B; A<->680R<->VCC; B<->680R<->GND', targetBlock: 'COMMS_INTERFACE' }];
    }
    if (k.includes('led')) {
        const rLed = roundE12Ceil(Math.max(0.5, opts.vccV - opts.ledVfV) / (Math.max(1, opts.ledIfMa) / 1000));
        return [{ id: 'led_series_r', category: 'filter_bias', role: 'Indicator LED current-limiting resistor', architectureOrSubsystem: 'Indicator LED', refPrefix: 'R', value: formatResistance(rLed), voltageOrPowerRating: '0.1W', quantity: 1, libId: 'Device:R', footprint: 'Resistor_SMD:R_0603_1608Metric', formulaRationale: `R = (${opts.vccV}V - ${opts.ledVfV}V) / ${opts.ledIfMa}mA = ${formatResistance(rLed)}`, placementRule: 'In series with LED', wiringRule: 'Drive -> R_LED -> LED -> GND', targetBlock: 'ACTUATOR_OUTPUT' }];
    }
    if (k.includes('mosfet') || k.includes('relay') || k.includes('motor')) {
        return [
            { id: 'fet_gate_series', category: 'power_stage', role: 'MOSFET gate series (100R) + pull-down (10k)', architectureOrSubsystem: 'Driver Stage', refPrefix: 'R', value: '100R + 10k', voltageOrPowerRating: '0.1W', quantity: 2, libId: 'Device:R', footprint: 'Resistor_SMD:R_0603_1608Metric', formulaRationale: 'Suppresses gate ringing & prevents floating turn-on', placementRule: 'At Gate pin', wiringRule: 'GPIO -> 100R -> GATE; GATE <-> 10k <-> GND', targetBlock: 'ACTUATOR_OUTPUT' },
            { id: 'inductive_flyback', category: 'termination_protection', role: 'Inductive flyback diode across coil/load', architectureOrSubsystem: 'Driver Stage', refPrefix: 'D', value: '1N4148 / SS14', voltageOrPowerRating: `${derateVoltageV(Math.max(12, opts.vinV))}V`, quantity: 1, libId: 'Device:D_Schottky', footprint: 'Diode_SMD:D_SMA', formulaRationale: 'Clamps L*dI/dt inductive kickback', placementRule: 'Across coil pins', wiringRule: 'K -> +V_COIL; A -> Drain/Collector', targetBlock: 'ACTUATOR_OUTPUT' },
        ];
    }
    if (k.includes('ldo')) {
        return [{ id: 'ldo_in_out_caps', category: 'power_stage', role: 'LDO input/output 10uF + 100nF capacitors', architectureOrSubsystem: 'LDO', refPrefix: 'C', value: '10uF + 100nF', voltageOrPowerRating: `${derateVoltageV(Math.max(opts.vinV, opts.vccV))}V X7R`, quantity: 4, libId: 'Device:C', footprint: 'Capacitor_SMD:C_0805_2012Metric', formulaRationale: 'Ensures LDO phase margin & transient response', placementRule: '<= 3mm of VIN/VOUT', wiringRule: 'VIN & VOUT <-> 10uF||100nF <-> GND', targetBlock: 'POWER_REGULATOR' }];
    }
    if (k.includes('buck') || k.includes('dcdc')) {
        const capV = `${derateVoltageV(Math.max(opts.vinV, opts.vccV))}V X7R`;
        const rTop = roundToE12(Math.max(1000, 10_000 * ((opts.voutV / Math.max(0.4, opts.vrefV)) - 1)));
        return [
            { id: 'buck_inductor', category: 'power_stage', role: 'Shielded power inductor (>=260% Isat margin)', architectureOrSubsystem: 'Buck', refPrefix: 'L', value: '4.7uH-10uH', voltageOrPowerRating: `Isat >= ${(Math.max(0.25, opts.iLoadA) * 2.6).toFixed(2)}A`, quantity: 1, libId: 'Device:L', footprint: 'Inductor_SMD:L_Bourns_SRN4018', formulaRationale: `200% transient rule: Isat >= 2.6 * ${Math.max(0.25, opts.iLoadA).toFixed(2)}A`, placementRule: 'Between SW and VOUT cap', wiringRule: 'SW -> L -> VOUT', targetBlock: 'POWER_REGULATOR' },
            { id: 'buck_caps', category: 'power_stage', role: 'Buck input/output 22uF + 100nF MLCC bank', architectureOrSubsystem: 'Buck', refPrefix: 'C', value: '22uF + 100nF', voltageOrPowerRating: capV, quantity: 4, libId: 'Device:C', footprint: 'Capacitor_SMD:C_0805_2012Metric', formulaRationale: 'Low-ESR hot-loop ripple suppression', placementRule: '<= 3mm of VIN/SW/VOUT', wiringRule: 'VIN/VOUT <-> 22uF||100nF <-> GND', targetBlock: 'POWER_REGULATOR' },
            { id: 'buck_boot', category: 'power_stage', role: 'High-side bootstrap 100nF cap (BOOT-SW)', architectureOrSubsystem: 'Buck', refPrefix: 'C', value: '100nF', voltageOrPowerRating: capV, quantity: 1, libId: 'Device:C', footprint: 'Capacitor_SMD:C_0603_1608Metric', formulaRationale: 'Drives high-side gate above SW node', placementRule: 'Across BOOT and SW', wiringRule: 'BOOT <-> 100nF <-> SW', targetBlock: 'POWER_REGULATOR' },
            { id: 'buck_fb_div', category: 'power_stage', role: 'Buck feedback resistor divider', architectureOrSubsystem: 'Buck', refPrefix: 'R', value: `${formatResistance(rTop)} / 10k`, voltageOrPowerRating: '0.1W 1%', quantity: 2, libId: 'Device:R', footprint: 'Resistor_SMD:R_0603_1608Metric', formulaRationale: `Vout = ${opts.vrefV}V * (1 + ${formatResistance(rTop)}/10k)`, placementRule: 'Near FB pin away from SW', wiringRule: 'VOUT -> R_top -> FB -> 10k -> GND', targetBlock: 'POWER_REGULATOR' },
        ];
    }
    if (k.includes('adc') || k.includes('divider') || k.includes('sensor')) {
        const ratio = Math.max(0, opts.vinMaxV / Math.max(1.2, opts.vccV) - 1);
        const rTop = ratio > 0.05 ? roundToE12(10_000 * ratio) : 1000;
        return [{ id: 'adc_aaf_rc', category: 'filter_bias', role: 'ADC scaling + RC anti-aliasing filter', architectureOrSubsystem: 'Analog / ADC', refPrefix: 'R', value: `${formatResistance(rTop)} + 100nF`, voltageOrPowerRating: '0.1W 1%', quantity: 2, libId: 'Device:R', footprint: 'Resistor_SMD:R_0603_1608Metric', formulaRationale: `Scales ${opts.vinMaxV}V -> ${opts.vccV}V + 100nF SAR charge bucket`, placementRule: 'Next to ADC pin', wiringRule: 'VIN -> R_top -> ADC_PIN <-> R_bot||100nF <-> GND', targetBlock: 'ANALOG_AFE' }];
    }
    return [];
}

export function researchSupportingComponents(
    input: ResearchRequirementsInput,
    existingAstOrSexp?: ParsedSchematicModel | string
): ComponentResearchReport {
    const archs: string[] = [];
    const subs: string[] = [];
    const warnings: string[] = [];

    for (const a of input.architectures || []) pushUnique(archs, a);
    for (const s of input.subsystems || []) pushUnique(subs, s);
    for (const i of input.interfaces || []) pushUnique(subs, i);
    if (input.requirements) inferFromText(input.requirements, archs, subs);

    let model: ParsedSchematicModel | undefined;
    if (existingAstOrSexp) {
        model = typeof existingAstOrSexp === 'string'
            ? extractSchematicGeometryAndNets(existingAstOrSexp)
            : existingAstOrSexp;
        let hasMains = false;
        let hasGnd = false;
        for (const sym of model.symbols) {
            if (sym.isPowerSymbol) continue;
            inferFromText(`${sym.ref} ${sym.value} ${sym.libId}`, archs, subs);
            if (/^SW\d+/i.test(sym.ref)) pushUnique(subs, 'switch');
            if (/^Y\d+/i.test(sym.ref)) pushUnique(subs, 'crystal');
            if (/^K\d+/i.test(sym.ref) || /relay/i.test(sym.value)) pushUnique(subs, 'relay');
            if (/^Q\d+/i.test(sym.ref)) pushUnique(subs, 'mosfet');
            if (/^(LED|DS)\d+/i.test(sym.ref)) pushUnique(subs, 'led');
            for (const p of sym.pins) {
                const pn = p.pinName.toUpperCase();
                if (pn === 'SDA' || pn === 'SCL') pushUnique(subs, 'i2c');
                if (pn === 'MOSI' || pn === 'MISO' || pn === 'SCK') pushUnique(subs, 'spi');
                if (pn.includes('TXD') || pn.includes('RXD') || pn === 'TX' || pn === 'RX') pushUnique(subs, 'uart');
                if (pn === 'CC1' || pn === 'CC2') pushUnique(subs, 'usb_c');
                if (pn === 'GND' || pn === 'VSS') hasGnd = true;
            }
        }
        for (const lbl of model.labels) {
            if (/VAC|MAINS|230V|120V/i.test(lbl.text)) hasMains = true;
            inferFromText(lbl.text, archs, subs);
        }
        if (hasMains && hasGnd) {
            warnings.push('AC Mains (VAC/MAINS) and Logic GND both present: enforce galvanic isolation barrier and separate return nodes.');
        }
    }

    if (archs.length === 0) archs.push('generic_mcu');
    pushUnique(subs, 'decoupling');

    const vccV = Math.min(24, Math.max(1.1, input.vccV ?? input.vcc_v ?? 3.3));
    const opts = {
        vccV,
        vinV: input.vinV ?? input.vin_v ?? Math.max(5.0, vccV * 1.5),
        voutV: input.voutV ?? input.vout_v ?? vccV,
        vrefV: input.vrefV ?? input.vref_v ?? 0.8,
        vinMaxV: input.vinMaxV ?? input.vin_max_v ?? vccV,
        iLoadA: input.iLoadA ?? input.i_load_a ?? 0.5,
        i2cSpeedKhz: input.i2cSpeedKhz ?? input.i2c_speed_khz ?? 400,
        busCapPf: input.busCapacitancePf ?? input.bus_capacitance_pf ?? 100,
        crystalClPf: input.crystalClPf ?? input.crystal_cl_pf ?? 18,
        debounceMs: input.debounceMs ?? input.debounce_ms ?? 5,
        ledVfV: input.ledVfV ?? input.led_vf_v ?? 2.0,
        ledIfMa: input.ledIfMa ?? input.led_if_ma ?? 5,
    };

    const recommendations: SupportingComponentSpec[] = [];
    const seen = new Set<string>();
    for (const a of archs) {
        for (const item of buildArchitectureSpecs(a, vccV)) {
            if (!seen.has(item.id)) { seen.add(item.id); recommendations.push(item); }
        }
    }
    for (const s of subs) {
        for (const item of buildSubsystemSpecs(s, opts)) {
            if (!seen.has(item.id)) { seen.add(item.id); recommendations.push(item); }
        }
    }

    const missingFromSchematic: SchematicGapItem[] = [];
    const parameterUpdates: ParameterUpdateRecommendation[] = [];
    if (model) {
        const physical = model.symbols.filter((s) => !s.isPowerSymbol);
        const capCount = physical.filter((s) => s.ref.startsWith('C')).length;
        const resCount = physical.filter((s) => s.ref.startsWith('R')).length;
        const diodeCount = physical.filter((s) => s.ref.startsWith('D') && !s.ref.startsWith('DS')).length;
        const has100nf = physical.some((s) => s.ref.startsWith('C') && /100n|0\.1u/i.test(s.value));
        const hasBulk = physical.some((s) => s.ref.startsWith('C') && /10u|22u|47u/i.test(s.value));

        for (const rec of recommendations) {
            if (rec.id.includes('hf') && !has100nf) {
                missingFromSchematic.push({ severity: 'ERROR', category: rec.category, reason: 'No 100nF (0.1uF) HF decoupling capacitor found.', recommendedPart: rec });
            } else if (rec.id.includes('bulk') && !hasBulk) {
                missingFromSchematic.push({ severity: 'WARNING', category: rec.category, reason: 'No >=10uF bulk energy-storage capacitor found.', recommendedPart: rec });
            } else if (rec.id === 'usb_c_cc' && resCount < 2) {
                missingFromSchematic.push({ severity: 'ERROR', category: rec.category, reason: 'USB-C port requires dual 5.1k CC1/CC2 pull-downs.', recommendedPart: rec });
            } else if (rec.id === 'inductive_flyback' && diodeCount === 0) {
                missingFromSchematic.push({ severity: 'ERROR', category: rec.category, reason: 'Inductive relay/solenoid stage lacks flyback diode.', recommendedPart: rec });
            } else if (rec.id === 'sw_debounce_cap' && capCount === 0) {
                missingFromSchematic.push({ severity: 'WARNING', category: rec.category, reason: 'Switch/Reset circuit lacks RC debounce capacitor.', recommendedPart: rec });
            }
        }
        for (const comp of physical) {
            if (!comp.footprint.trim()) {
                parameterUpdates.push({
                    reference: comp.ref,
                    currentValue: `${comp.value} (missing footprint)`,
                    recommendedValue: comp.value,
                    recommendedFootprint: comp.ref.startsWith('R') ? 'Resistor_SMD:R_0603_1608Metric' : comp.ref.startsWith('C') ? 'Capacitor_SMD:C_0603_1608Metric' : 'Verify via ecad_search_footprints',
                    rationale: 'SCH_LINT_002 requires an assigned KiCad .pretty footprint.',
                });
            }
        }
    }

    const totalSupportingParts = recommendations.reduce((acc, r) => acc + r.quantity, 0);
    return {
        resolvedArchitectures: archs,
        resolvedSubsystems: subs,
        vccV,
        totalSupportingParts,
        recommendations,
        missingFromSchematic,
        parameterUpdates,
        warnings,
        summary: `Researched ${recommendations.length} supporting component groups (${totalSupportingParts} parts) for [${archs.join(', ')}] + [${subs.join(', ')}] at ${vccV}V.`,
    };
}

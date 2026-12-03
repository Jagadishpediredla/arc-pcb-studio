/**
 * schematicRegressionSuite.ts — 13-Case Adversarial & Golden Regression Suite
 * for the Pico Schematic Design Harness (REG-F0 .. REG-F12).
 * Strictly < 500 lines. Zero mocks.
 */

import { extractSchematicGeometryAndNets } from './sexpEngine';
import { lintKicadSchematicSExpr } from './kicadSchSExprLinter';
import { autoRepairSchematicSExpr } from './autoRepairAndRsi';
import {
    computeSchematicBlockLayout,
    isProgrammableIoOrCommsPin,
    resolveEngineeringContextProfile,
} from './blockSizingAndPowerEngine';
import { researchSupportingComponents } from './companionResearchEngine';

export interface SchematicRegressionCaseResult {
    id: string;
    title: string;
    passed: boolean;
    details: string;
}

export interface SchematicRegressionSuiteSummary {
    overallPassed: boolean;
    totalCases: number;
    passedCases: number;
    cases: SchematicRegressionCaseResult[];
}

function buildReferenceSchematicSexp(opts?: {
    offGridR1?: boolean;
    disconnectSw1ToMcuBridge?: boolean;
    omitPwrFlag?: boolean;
    addOutputContention?: boolean;
    leavePa1Floating?: boolean;
    omitPowerHeader?: boolean;
}): string {
    const r1X = opts?.offGridR1 ? 80.5 : 80.01;
    const bridgeWire = opts?.disconnectSw1ToMcuBridge
        ? ''
        : `(wire (pts (xy 80.01 50.8) (xy 86.36 50.8)))`;
    const pwrFlagSym = opts?.omitPwrFlag
        ? ''
        : `
  (symbol (lib_id "power:PWR_FLAG") (at 76.2 40.64 0) (unit 1)
    (property "Reference" "#FLG01" (at 76.2 40.64 0))
    (property "Value" "PWR_FLAG" (at 76.2 40.64 0))
    (property "Footprint" "" (at 76.2 40.64 0))
  )
  (symbol (lib_id "power:PWR_FLAG") (at 76.2 60.96 0) (unit 1)
    (property "Reference" "#FLG02" (at 76.2 60.96 0))
    (property "Value" "PWR_FLAG" (at 76.2 60.96 0))
    (property "Footprint" "" (at 76.2 60.96 0))
  )
  (wire (pts (xy 76.2 40.64) (xy 80.01 40.64)))
  (wire (pts (xy 76.2 60.96) (xy 80.01 60.96)))`;

    const pwrHeader = opts?.omitPowerHeader
        ? ''
        : `
  (symbol (lib_id "Connector:Conn_01x02") (at 63.5 50.8 0) (unit 1)
    (property "Reference" "J10" (at 60.96 45.72 0))
    (property "Value" "PWR_IN_3V3" (at 60.96 48.26 0))
    (property "Footprint" "Connector_PinHeader_2.54mm:PinHeader_1x02_P2.54mm_Vertical" (at 63.5 50.8 0))
  )
  (wire (pts (xy 66.04 49.53) (xy 76.2 49.53)))
  (wire (pts (xy 76.2 49.53) (xy 76.2 40.64)))
  (wire (pts (xy 66.04 52.07) (xy 76.2 52.07)))
  (wire (pts (xy 76.2 52.07) (xy 76.2 60.96)))`;

    const pa1NoConnect = opts?.leavePa1Floating ? '' : `(no_connect (at 104.14 50.8))`;
    const contentionDriver = opts?.addOutputContention
        ? `
  (symbol (lib_id "MCU:TestMCU") (at 127.0 50.8 0) (unit 1)
    (property "Reference" "U2" (at 127.0 45.72 0))
    (property "Value" "TestMCU_Contend" (at 127.0 48.26 0))
    (property "Footprint" "Package_QFP:LQFP-32_7x7mm_P0.8mm" (at 127.0 50.8 0))
  )
  (wire (pts (xy 104.14 53.34) (xy 134.62 53.34)))
  (no_connect (at 119.38 50.8))
  (no_connect (at 134.62 50.8))
  (wire (pts (xy 127.0 43.18) (xy 80.01 40.64)))
  (wire (pts (xy 127.0 58.42) (xy 80.01 60.96)))`
        : '';

    return `(kicad_sch (version 20231120) (generator "arc_schematic_harness")
  (paper "A4")
  (lib_symbols
    (symbol "Device:R"
      (symbol "R_1_1"
        (pin passive line (at 0 3.81 270) (length 1.27) (name "~") (number "1"))
        (pin passive line (at 0 -3.81 90) (length 1.27) (name "~") (number "2"))
      )
    )
    (symbol "Device:C"
      (symbol "C_1_1"
        (pin passive line (at 0 3.81 270) (length 1.27) (name "~") (number "1"))
        (pin passive line (at 0 -3.81 90) (length 1.27) (name "~") (number "2"))
      )
    )
    (symbol "Connector:Conn_01x02"
      (symbol "Conn_01x02_1_1"
        (pin passive line (at 2.54 1.27 180) (length 2.54) (name "Pin_1") (number "1"))
        (pin passive line (at 2.54 -1.27 180) (length 2.54) (name "Pin_2") (number "2"))
      )
    )
    (symbol "Switch:SW_Push"
      (symbol "SW_Push_1_1"
        (pin passive line (at 0 3.81 270) (length 1.27) (name "1") (number "1"))
        (pin passive line (at 0 -3.81 90) (length 1.27) (name "2") (number "2"))
      )
    )
    (symbol "MCU:TestMCU"
      (symbol "TestMCU_1_1"
        (rectangle (start -5.08 5.08) (end 5.08 -5.08))
        (pin input line (at -7.62 0 0) (length 2.54) (name "NRST") (number "7"))
        (pin bidirectional line (at 7.62 0 180) (length 2.54) (name "PA1") (number "10"))
        (pin output line (at 7.62 -2.54 180) (length 2.54) (name "TX_OUT") (number "11"))
        (pin power_in line (at 0 7.62 270) (length 2.54) (name "VDD") (number "1"))
        (pin power_in line (at 0 -7.62 90) (length 2.54) (name "GND") (number "4"))
      )
    )
    (symbol "power:+3V3" (power)
      (symbol "+3V3_1_1"
        (pin power_in line (at 0 0 90) (length 0) (name "+3V3") (number "1"))
      )
    )
    (symbol "power:GND" (power)
      (symbol "GND_1_1"
        (pin power_in line (at 0 0 270) (length 0) (name "GND") (number "1"))
      )
    )
    (symbol "power:PWR_FLAG" (power)
      (symbol "PWR_FLAG_1_1"
        (pin power_out line (at 0 0 90) (length 0) (name "pwr") (number "1"))
      )
    )
  )
  (symbol (lib_id "Device:R") (at ${r1X} 44.45 0) (unit 1)
    (property "Reference" "R5" (at 82.55 44.45 0))
    (property "Value" "10k" (at 82.55 45.72 0))
    (property "Footprint" "Resistor_SMD:R_0603_1608Metric" (at 80.01 44.45 0))
  )
  (symbol (lib_id "Switch:SW_Push") (at 80.01 54.61 0) (unit 1)
    (property "Reference" "SW1" (at 77.47 54.61 0))
    (property "Value" "RESET" (at 77.47 55.88 0))
    (property "Footprint" "Button_Switch_SMD:SW_SPST_TL3342" (at 80.01 54.61 0))
  )
  (symbol (lib_id "Device:C") (at 86.36 54.61 0) (unit 1)
    (property "Reference" "C11" (at 88.9 54.61 0))
    (property "Value" "100nF" (at 88.9 55.88 0))
    (property "Footprint" "Capacitor_SMD:C_0603_1608Metric" (at 86.36 54.61 0))
  )
  (symbol (lib_id "MCU:TestMCU") (at 96.52 50.8 0) (unit 1)
    (property "Reference" "U1" (at 96.52 45.72 0))
    (property "Value" "STM32G431" (at 96.52 48.26 0))
    (property "Footprint" "Package_QFP:LQFP-32_7x7mm_P0.8mm" (at 96.52 50.8 0))
  )
  (symbol (lib_id "power:+3V3") (at 80.01 40.64 0) (unit 1)
    (property "Reference" "#PWR01" (at 80.01 40.64 0))
    (property "Value" "+3V3" (at 80.01 40.64 0))
    (property "Footprint" "" (at 80.01 40.64 0))
  )
  (symbol (lib_id "power:GND") (at 80.01 60.96 0) (unit 1)
    (property "Reference" "#PWR02" (at 80.01 60.96 0))
    (property "Value" "GND" (at 80.01 60.96 0))
    (property "Footprint" "" (at 80.01 60.96 0))
  )
  (wire (pts (xy 80.01 48.26) (xy 80.01 50.8)))
  ${bridgeWire}
  (wire (pts (xy 86.36 50.8) (xy 88.9 50.8)))
  (wire (pts (xy 80.01 58.42) (xy 80.01 60.96)))
  (wire (pts (xy 86.36 58.42) (xy 86.36 60.96)))
  (wire (pts (xy 80.01 60.96) (xy 86.36 60.96)))
  (wire (pts (xy 86.36 60.96) (xy 96.52 60.96)))
  (wire (pts (xy 96.52 58.42) (xy 96.52 60.96)))
  (wire (pts (xy 80.01 40.64) (xy 96.52 40.64)))
  (wire (pts (xy 96.52 43.18) (xy 96.52 40.64)))
  (junction (at 80.01 50.8) (diameter 0) (color 0 0 0 0))
  (junction (at 86.36 50.8) (diameter 0) (color 0 0 0 0))
  (junction (at 80.01 60.96) (diameter 0) (color 0 0 0 0))
  (junction (at 86.36 60.96) (diameter 0) (color 0 0 0 0))
  (junction (at 80.01 40.64) (diameter 0) (color 0 0 0 0))
  ${pa1NoConnect}
  (no_connect (at 104.14 53.34))
  ${pwrHeader}
  ${pwrFlagSym}
  ${contentionDriver}
)`;
}

export function runSchematicHarnessRegressionSuite(): SchematicRegressionSuiteSummary {
    const cases: SchematicRegressionCaseResult[] = [];

    // REG-F0: Golden Clean Schematic Passes with 0 Errors
    const goldenReport = lintKicadSchematicSExpr(buildReferenceSchematicSexp());
    cases.push({
        id: 'REG-F0-GOLDEN-CLEAN-SCHEMATIC',
        title: 'Clean reference schematic passes all 18 rules & subcircuit vector checks',
        passed: goldenReport.passed && goldenReport.errorCount === 0 && goldenReport.subcircuitVectorAudit.passed,
        details: goldenReport.compactDigest,
    });

    // REG-F1: Off-Grid Symbol Origin Caught & Repaired
    const offGridSexp = buildReferenceSchematicSexp({ offGridR1: true });
    const offGridLint = lintKicadSchematicSExpr(offGridSexp);
    const repairedOffGrid = autoRepairSchematicSExpr(offGridSexp);
    cases.push({
        id: 'REG-F1-OFF-GRID-SNAP-AND-REPAIR',
        title: 'Detects off-grid symbol (SCH_LINT_003) and repairs to 1.27mm grid with 0 errors',
        passed: offGridLint.violations.some((v) => v.ruleId === 'SCH_LINT_003') && repairedOffGrid.accepted && repairedOffGrid.afterReport.errorCount === 0,
        details: `Before errs=${offGridLint.errorCount}, After errs=${repairedOffGrid.afterReport.errorCount}`,
    });

    // REG-F2: Missing PWR_FLAG Caught
    const noPwrFlagLint = lintKicadSchematicSExpr(buildReferenceSchematicSexp({ omitPwrFlag: true }));
    cases.push({
        id: 'REG-F2-UNDRAWN-POWER-NET-PWR-FLAG',
        title: 'Detects power_in rail missing PWR_FLAG or power_out driver (SCH_LINT_009)',
        passed: noPwrFlagLint.violations.some((v) => v.ruleId === 'SCH_LINT_009'),
        details: `Violations=${noPwrFlagLint.violations.map((v) => v.ruleId).join(',')}`,
    });

    // REG-F3: Pin Contention Caught
    const contentionLint = lintKicadSchematicSExpr(buildReferenceSchematicSexp({ addOutputContention: true }));
    cases.push({
        id: 'REG-F3-PIN-DRIVE-CONTENTION',
        title: 'Detects output-to-output pin drive contention on shared net (ERC-PIN-CONTENTION)',
        passed: contentionLint.violations.some((v) => v.ruleId === 'ERC-PIN-CONTENTION'),
        details: `Violations=${contentionLint.violations.map((v) => v.ruleId).join(',')}`,
    });

    // REG-F4: Floating Pin Caught & Auto-Repaired
    const floatingSexp = buildReferenceSchematicSexp({ leavePa1Floating: true });
    const floatingLint = lintKicadSchematicSExpr(floatingSexp);
    const floatingRepair = autoRepairSchematicSExpr(floatingSexp, { unconnectedPolicy: 'no_connect' });
    cases.push({
        id: 'REG-F4-FLOATING-PIN-AND-AUTO-NC',
        title: 'Detects floating MCU pin (SCH_LINT_007) and auto-attaches no_connect',
        passed: floatingLint.violations.some((v) => v.ruleId === 'SCH_LINT_007') && floatingRepair.accepted && floatingRepair.afterReport.errorCount === 0,
        details: `Before errs=${floatingLint.errorCount}, After errs=${floatingRepair.afterReport.errorCount}`,
    });

    // REG-F6: Disconnected Reset Vector Caught
    const brokenResetLint = lintKicadSchematicSExpr(buildReferenceSchematicSexp({ disconnectSw1ToMcuBridge: true }));
    cases.push({
        id: 'REG-F6-DISCONNECTED-RESET-VECTOR',
        title: 'Catches SW1+R5 reset subcircuit disconnected from U1.NRST (ERC-SUBCIRCUIT-VECTOR-INCOMPLETE)',
        passed:
            brokenResetLint.violations.some((v) => v.ruleId === 'ERC-SUBCIRCUIT-VECTOR-INCOMPLETE' && v.ref === 'SW1') &&
            brokenResetLint.violations.some((v) => v.ruleId === 'ERC-SUBCIRCUIT-VECTOR-INCOMPLETE' && v.ref === 'U1'),
        details: brokenResetLint.compactDigest,
    });

    // REG-F7: Persona/Lifecycle Context Profile & Block Sizing
    const prodCtx = resolveEngineeringContextProfile();
    const evtCtx = resolveEngineeringContextProfile({ persona: 'prototyping_engineer', lifecycle: 'first_prototype_evt', powerSourceEntry: 'internal_battery' });
    const layout = computeSchematicBlockLayout({
        persona: 'hobbyist_student',
        lifecycle: 'first_prototype_evt',
        powerSourceEntry: 'internal_battery',
        blocks: [
            { id: 'PWR', title: '1. Battery Power Entry', role: 'power_entry', passiveCount: 5 },
            { id: 'MCU', title: '2. STM32G4 Core', role: 'mcu_core', icBodyWidthMm: 25.4, icBodyHeightMm: 30.48, leftPinCount: 12, rightPinCount: 12, passiveCount: 8 },
            { id: 'DRV', title: '3. H-Bridge', role: 'actuator_output', passiveCount: 6 },
        ],
    });
    const gap01 = Number((layout.sizedBlocks[1].minX - layout.sizedBlocks[0].maxX).toFixed(2));
    const gap12 = Number((layout.sizedBlocks[2].minX - layout.sizedBlocks[1].maxX).toFixed(2));
    cases.push({
        id: 'REG-F7-PERSONA-TP-AND-BLOCK-SIZING',
        title: 'Validates default no_connect vs EVT gpio_uart_tp, battery entry, and >=20.32mm corridors',
        passed: prodCtx.unconnectedPolicy === 'no_connect' && evtCtx.unconnectedPolicy === 'gpio_uart_tp' && layout.powerEntrySpec.primaryRefPrefix === 'BT' && gap01 >= 20.32 && gap12 >= 20.32 && isProgrammableIoOrCommsPin('PA9'),
        details: `corridors=[${gap01}mm, ${gap12}mm]`,
    });

    // REG-F8: Real-World Bug — Dead Short +5V <-> GND at LCD J1 + lib_symbols Footprint Fallback
    const deadShortSexp = `(kicad_sch (version 20231120)
  (lib_symbols
    (symbol "Connector:LCD_16x2" (property "Footprint" "Connector_PinHeader_2.54mm:PinHeader_1x16_P2.54mm_Vertical")
      (symbol "LCD_1_1" (pin passive line (at 2.54 1.27 180) (length 2.54) (name "Pin_1") (number "1")) (pin passive line (at 2.54 -1.27 180) (length 2.54) (name "Pin_2") (number "2"))))
    (symbol "power:+5V" (power) (symbol "+5V_1_1" (pin power_in line (at 0 0 90) (length 0) (name "+5V") (number "1"))))
    (symbol "power:GND" (power) (symbol "GND_1_1" (pin power_in line (at 0 0 270) (length 0) (name "GND") (number "1"))))
  )
  (symbol (lib_id "Connector:LCD_16x2") (at 66.04 40.64 0) (property "Reference" "J1") (property "Value" "LCD_16x2") (property "Footprint" ""))
  (symbol (lib_id "power:+5V") (at 68.58 39.37 0) (property "Reference" "#PWR004") (property "Value" "+5V") (property "Footprint" ""))
  (symbol (lib_id "power:GND") (at 68.58 41.91 0) (property "Reference" "#PWR001") (property "Value" "GND") (property "Footprint" ""))
  (wire (pts (xy 68.58 39.37) (xy 68.58 41.91)))
)`;
    const parsedDeadShort = extractSchematicGeometryAndNets(deadShortSexp);
    const deadShortReport = lintKicadSchematicSExpr(deadShortSexp);
    const j1ResolvedFp = parsedDeadShort.symbols.find((s) => s.ref === 'J1')?.footprint || '';
    const caughtPowerShort = deadShortReport.violations.some((v) => v.ruleId === 'ERC-POWER-SHORT');
    cases.push({
        id: 'REG-F8-DEAD-SHORT-5V-GND-AND-LIB-FP-FALLBACK',
        title: 'Detects +5V <-> GND dead short at J1 and falls back to lib_symbols default Footprint',
        passed: caughtPowerShort && j1ResolvedFp === 'Connector_PinHeader_2.54mm:PinHeader_1x16_P2.54mm_Vertical',
        details: `caughtShort=${caughtPowerShort}, j1Footprint=${j1ResolvedFp}`,
    });

    // REG-F9: Real-World Bug — Unpowered +3V3 Rail (PWR_FLAG only) & VAC Mains / Logic GND Mixing at J2
    const mainsUnpoweredSexp = `(kicad_sch (version 20231120)
  (lib_symbols
    (symbol "MCU:ESP07" (property "Footprint" "RF_Module:ESP-07")
      (symbol "ESP_1_1" (pin power_in line (at 0 2.54 270) (length 2.54) (name "VCC") (number "8")) (pin power_in line (at 0 -2.54 90) (length 2.54) (name "GND") (number "9"))))
    (symbol "Connector:Conn_01x02"
      (symbol "C2_1_1" (pin passive line (at 0 1.27 180) (length 2.54) (name "1") (number "1")) (pin passive line (at 0 -1.27 180) (length 2.54) (name "2") (number "2"))))
    (symbol "power:+3V3" (power) (symbol "+3V3_1_1" (pin power_in line (at 0 0 90) (length 0) (name "+3V3") (number "1"))))
    (symbol "power:GND" (power) (symbol "GND_1_1" (pin power_in line (at 0 0 270) (length 0) (name "GND") (number "1"))))
    (symbol "power:PWR_FLAG" (power) (symbol "PF_1_1" (pin power_out line (at 0 0 90) (length 0) (name "pwr") (number "1"))))
  )
  (symbol (lib_id "MCU:ESP07") (at 88.9 50.8 0) (property "Reference" "U1") (property "Value" "ESP-07") (property "Footprint" ""))
  (symbol (lib_id "power:+3V3") (at 88.9 48.26 0) (property "Reference" "#PWR01") (property "Value" "+3V3") (property "Footprint" ""))
  (symbol (lib_id "power:PWR_FLAG") (at 88.9 48.26 0) (property "Reference" "#FLG01") (property "Value" "PWR_FLAG" ) (property "Footprint" ""))
  (symbol (lib_id "power:GND") (at 88.9 53.34 0) (property "Reference" "#PWR02") (property "Value" "GND") (property "Footprint" ""))
  (symbol (lib_id "Connector:Conn_01x02") (at 114.3 50.8 0) (property "Reference" "J2") (property "Value" "Compressor") (property "Footprint" "TerminalBlock:TB_1x02"))
  (symbol (lib_id "power:GND") (at 114.3 49.53 0) (property "Reference" "#PWR03") (property "Value" "GND") (property "Footprint" ""))
  (label "VAC" (at 114.3 52.07 0))
)`;
    const mainsReport = lintKicadSchematicSExpr(mainsUnpoweredSexp);
    const caughtUnpowered = mainsReport.violations.some((v) => v.ruleId === 'ERC-UNPOWERED-RAIL');
    const caughtMainsMix = mainsReport.violations.some((v) => v.ruleId === 'ERC-MAINS-GND-MIXING');
    cases.push({
        id: 'REG-F9-UNPOWERED-RAIL-AND-MAINS-GND-MIXING',
        title: 'Detects unpowered +3V3/VAC rail & J2 mixing AC mains (VAC) with logic GND',
        passed: caughtUnpowered && caughtMainsMix,
        details: `caughtUnpowered=${caughtUnpowered}, caughtMainsMix=${caughtMainsMix}`,
    });

    // REG-F10: Real-World Bug — Direct 5V <-> 3.3V UART + Missing Pull-up Warning
    const levelMismatchSexp = `(kicad_sch (version 20231120)
  (lib_symbols
    (symbol "MCU:ATmega328" (property "Footprint" "Package_DIP:DIP-28_W7.62mm")
      (symbol "M_1_1" (pin power_in line (at 0 2.54 270) (length 2.54) (name "VCC") (number "1")) (pin bidirectional line (at 5.08 0 180) (length 2.54) (name "TXD") (number "2")) (pin input line (at -5.08 0 0) (length 2.54) (name "~RESET") (number "3"))))
    (symbol "MCU:ESP07" (property "Footprint" "RF_Module:ESP-07")
      (symbol "E_1_1" (pin power_in line (at 0 2.54 270) (length 2.54) (name "VCC") (number "8")) (pin input line (at -5.08 0 0) (length 2.54) (name "RXD") (number "4"))))
    (symbol "power:+5V" (power) (symbol "+5V_1_1" (pin power_in line (at 0 0 90) (length 0) (name "+5V") (number "1"))))
    (symbol "power:+3V3" (power) (symbol "+3V3_1_1" (pin power_in line (at 0 0 90) (length 0) (name "+3V3") (number "1"))))
  )
  (symbol (lib_id "MCU:ATmega328") (at 76.2 50.8 0) (property "Reference" "U2") (property "Value" "ATmega328P") (property "Footprint" ""))
  (symbol (lib_id "MCU:ESP07") (at 101.6 50.8 0) (property "Reference" "U1") (property "Value" "ESP-07") (property "Footprint" ""))
  (symbol (lib_id "power:+5V") (at 76.2 48.26 0) (property "Reference" "#PWR1") (property "Value" "+5V") (property "Footprint" ""))
  (symbol (lib_id "power:+3V3") (at 101.6 48.26 0) (property "Reference" "#PWR2") (property "Value" "+3V3") (property "Footprint" ""))
  (wire (pts (xy 81.28 50.8) (xy 96.52 50.8)))
  (label "~RESET" (at 71.12 50.8 0))
)`;
    const lvlReport = lintKicadSchematicSExpr(levelMismatchSexp);
    const lvlMsgs = lvlReport.violations.filter((v) => v.ruleId === 'SCH_LINT_018').map((v) => v.message).join(' || ');
    cases.push({
        id: 'REG-F10-LEVEL-SHIFT-AND-MISSING-PULLUP',
        title: 'Flags direct 5V ATmega328P <-> 3.3V ESP-07 UART connection and missing ~RESET pull-up',
        passed: lvlMsgs.includes('5V IC directly to 3.3V IC') && lvlMsgs.includes('no pull-up resistor'),
        details: lvlMsgs.slice(0, 140),
    });

    // REG-F11: Generalized Supporting Component Research (STM32 + Switch/Crystal/I2C/Mixed-UART/Buck)
    const researchRep = researchSupportingComponents({
        architectures: ['stm32', 'nrf52'],
        subsystems: ['switch', 'crystal', 'i2c', 'uart', 'buck', 'led'],
        vccV: 3.3,
        vinV: 12,
        voutV: 3.3,
        vinMaxV: 5.0,
        iLoadA: 2.0,
        i2cSpeedKhz: 400,
        crystalClPf: 18,
        debounceMs: 10,
    });
    const recIds = new Set(researchRep.recommendations.map((r) => r.id));
    const swCap = researchRep.recommendations.find((r) => r.id === 'sw_debounce_cap')?.value;
    const xtalCap = researchRep.recommendations.find((r) => r.id === 'xtal_load_caps')?.value;
    cases.push({
        id: 'REG-F11-SUPPORTING-COMPONENT-RESEARCH',
        title: 'Synthesizes decoupling, debounce, crystal, I2C, mixed-UART divider & buck inductor passives',
        passed:
            recIds.has('stm32_vdd_hf') &&
            recIds.has('nrf_dcdc_choke') &&
            recIds.has('uart_5v_3v3_divider') &&
            recIds.has('buck_inductor') &&
            swCap === '1uF' &&
            xtalCap === '27pF',
        details: `groups=${researchRep.recommendations.length}, total=${researchRep.totalSupportingParts}, swCap=${swCap}, xtalCap=${xtalCap}`,
    });

    // REG-F12: Supporting Component Gap & Parameter Audit on Bare Relay/USB-C Schematic
    const bareSexp = `(kicad_sch (version 20231120)
  (lib_symbols
    (symbol "Connector:USB_C" (symbol "U_1_1" (pin passive line (at 0 0 0) (length 2.54) (name "CC1") (number "1"))))
    (symbol "Switch:Relay" (symbol "R_1_1" (pin passive line (at 0 0 0) (length 2.54) (name "COIL") (number "1"))))
  )
  (symbol (lib_id "Connector:USB_C") (at 50.8 50.8 0) (property "Reference" "J1") (property "Value" "USB_C_Receptacle") (property "Footprint" ""))
  (symbol (lib_id "Switch:Relay") (at 76.2 50.8 0) (property "Reference" "K1") (property "Value" "Relay_SPDT") (property "Footprint" "Relay:Relay_1P"))
)`;
    const gapRep = researchSupportingComponents({ vccV: 3.3 }, bareSexp);
    const gapTexts = gapRep.missingFromSchematic.map((g) => g.recommendedPart.id);
    cases.push({
        id: 'REG-F12-SUPPORTING-GAP-AUDIT',
        title: 'Audits bare schematic for missing 100nF/10uF decoupling, dual 5.1k CC, flyback diode & footprints',
        passed:
            gapTexts.includes('usb_c_cc') &&
            gapTexts.includes('inductive_flyback') &&
            gapTexts.includes('pdn_tier1_hf') &&
            gapRep.parameterUpdates.some((u) => u.reference === 'J1'),
        details: `gaps=${gapTexts.join(',')}, fpUpdates=${gapRep.parameterUpdates.length}`,
    });

    const passedCases = cases.filter((c) => c.passed).length;
    return { overallPassed: passedCases === cases.length, totalCases: cases.length, passedCases, cases };
}

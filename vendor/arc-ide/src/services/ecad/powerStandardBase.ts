/**
 * powerStandardBase.ts — Modular, Zero-Overlap 200%-Load & Steep-Transient (dI/dt)
 * Power Regulation Reference Blueprint Generator & Geometric Verifier.
 *
 * Synthesizes a 6-block schematic + PCB reference architecture engineered for 200% peak load:
 *   1. [1. INPUT PROTECTION & EMI FILTER]      4. [4. ENABLE, SOFT-START & PGOOD]
 *   2. [2. 200% SYNCHRONOUS BUCK CORE]         5. [5. KELVIN REMOTE SENSE & FEEDBACK]
 *   3. [3. 3-TIER OUTPUT DECOUPLING BANK]      6. [6. TRANSIENT LOAD & TELEMETRY PORT]
 */

import { generateKicadDruRules, resolveDfmProfile } from './ecadDfmProfiles';
import {
    auditPowerRailComponents,
    calcIpcTraceWidthMm,
    calculatePowerEnvelopeSizing,
    selectWireGaugeAwg,
    type PowerEnvelopeSizing,
} from './powerTransientSpec';

export interface PowerStandardBaseSpec {
    vInV: number;
    vOutV: number;
    iRatedA: number;
    loadStepMaxA?: number;
    loadStepDtUs?: number;
    responseWindowUs?: number;
    maxDroopPct?: number;
    dfmProfile?: string;
}

export interface ModularBlockBox {
    id: string;
    title: string;
    boundsMm: [number, number, number, number];
    headingPosMm: [number, number];
    purpose: string;
}

export interface BlueprintComponentPlacement {
    ref: string;
    libId: string;
    value: string;
    footprint: string;
    blockId: string;
    schPosMm: [number, number];
    schAngleDeg: 0 | 90 | 180 | 270;
    pcbPosMm: [number, number];
    pcbSide: 'F.Cu' | 'B.Cu';
    maxDistanceToPinMm?: number;
    role: string;
}

export interface BlueprintOrthogonalWire {
    fromRef: string;
    fromPin: string;
    toRef: string;
    toPin: string;
    netName: string;
    netClass: 'POWER_HIGH_CURRENT' | 'SW_NODE' | 'KELVIN_SENSE' | 'SIGNAL';
    traceWidthMm: number;
    maxLengthMm?: number;
    waypointsMm: Array<[number, number]>;
}

export interface BlueprintCopperZone {
    netName: string;
    layer: 'F.Cu' | 'B.Cu' | 'In1.Cu' | 'In2.Cu';
    boundsMm: [number, number, number, number];
    clearanceMm: number;
    minThicknessMm: number;
    stitchingViasCount: number;
    purpose: string;
}

export interface PowerStandardBaseBlueprint {
    title: string;
    transientLoadRequirement: {
        nominalCurrentA: number;
        peak200CurrentA: number;
        stepDeltaA: number;
        stepSlewRateAUs: number;
        loopResponseWindowUs: number;
        maxAllowedDroopPct: number;
        maxAllowedDroopMv: number;
        mandatoryRule: string;
    };
    sizing: PowerEnvelopeSizing;
    wireGaugeSpec: {
        inputHarnessAwg: number;
        outputHarnessAwg: number;
        sensePairAwg: number;
        groundReturnAwg: number;
    };
    blocks: ModularBlockBox[];
    components: BlueprintComponentPlacement[];
    decouplingPlacementOrder: Array<{
        tier: 1 | 2 | 3;
        refs: string[];
        maxDistanceMm: number;
        placementRule: string;
    }>;
    orthogonalNets: BlueprintOrthogonalWire[];
    copperPlanes: BlueprintCopperZone[];
    druRules: string;
}

export function snap127(v: number): number {
    return Math.round(Math.round(v / 1.27) * 1.27 * 100) / 100;
}

const round2 = (v: number): number => Math.round(v * 100) / 100;

function mkBlock(
    id: string,
    title: string,
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    purpose: string
): ModularBlockBox {
    return {
        id,
        title,
        boundsMm: [snap127(x0), snap127(y0), snap127(x1), snap127(y1)],
        headingPosMm: [snap127(x0 + 2.54), snap127(y0 - 3.81)],
        purpose,
    };
}

function mkComp(
    ref: string,
    libId: string,
    value: string,
    footprint: string,
    blockId: string,
    sx: number,
    sy: number,
    px: number,
    py: number,
    role: string,
    maxDistanceToPinMm?: number,
    schAngleDeg: 0 | 90 | 180 | 270 = 0
): BlueprintComponentPlacement {
    return {
        ref,
        libId,
        value,
        footprint,
        blockId,
        schPosMm: [snap127(sx), snap127(sy)],
        schAngleDeg,
        pcbPosMm: [px, py],
        pcbSide: 'F.Cu',
        maxDistanceToPinMm,
        role,
    };
}

export function generatePowerStandardBaseBlueprint(
    spec: PowerStandardBaseSpec
): PowerStandardBaseBlueprint {
    const vInV = Math.max(3.3, Number(spec.vInV) || 12.0);
    const vOutV = Math.max(0.8, Number(spec.vOutV) || 5.0);
    const iRatedA = Math.max(0.5, Number(spec.iRatedA) || 3.0);
    const stepDtUs = Math.max(0.5, Number(spec.loadStepDtUs ?? 2.0));
    const responseWindowUs = Math.max(5.0, Number(spec.responseWindowUs ?? 15.0));
    const maxDroopPct = Math.max(1.0, Number(spec.maxDroopPct ?? 3.0));

    const sizing = calculatePowerEnvelopeSizing({
        iRatedA,
        vRailV: vOutV,
        loadStepMaxA: spec.loadStepMaxA,
        loadStepDtUs: stepDtUs,
        responseWindowUs,
        maxDroopPct,
    });

    const stepDeltaA = round2(sizing.iPeak200A - 0.1 * iRatedA);
    const slewRate = sizing.diDtAUs ?? round2(stepDeltaA / stepDtUs);
    const maxDroopMv = round2(vOutV * (maxDroopPct / 100) * 1000);
    const vinCapV = Math.ceil((vInV * 2.0) / 5) * 5;
    const voutCapV = Math.ceil((vOutV * 2.0) / 5) * 5;
    const inPeakA = round2((sizing.iPeak200A * vOutV) / (vInV * 0.88));
    const inWidthMm = calcIpcTraceWidthMm(inPeakA, sizing.recommendedCopperOz, 20, false);
    const outWidthMm = sizing.recommendedCopperOz === 2 ? sizing.traceWidth2OzRecMm : sizing.traceWidth1OzRecMm;
    const swWidthMm = round2(Math.max(1.2, outWidthMm * 0.75));
    const dfm = resolveDfmProfile(spec.dfmProfile);

    // 3x2 grid of 1.27mm-aligned blocks separated by 25.40 mm (>= 20.32 mm) corridors
    const blocks: ModularBlockBox[] = [
        mkBlock('BLK_INPUT_EMI', '[1. INPUT PROTECTION & EMI FILTER]', 25.4, 38.1, 88.9, 101.6,
            `Input terminal, fuse, TVS surge clamp, and input HF/bulk decoupling for ${vInV}V rail.`),
        mkBlock('BLK_BUCK_CORE', '[2. 200% SYNCHRONOUS BUCK CORE]', 114.3, 38.1, 177.8, 101.6,
            `Synchronous buck controller U1 and shielded inductor L1 (${sizing.inductorIsatMinA}A I_sat).`),
        mkBlock('BLK_DECOUPLING_3TIER', '[3. 3-TIER OUTPUT DECOUPLING BANK]', 203.2, 38.1, 266.7, 101.6,
            `Tier-1 100nF HF (<=2mm), Tier-2 2x22uF ceramic (<=5mm), Tier-3 ${sizing.recommendedBulkHoldUpUf}uF bulk.`),
        mkBlock('BLK_ENABLE_SOFTSTART', '[4. ENABLE, SOFT-START & PGOOD]', 25.4, 127.0, 88.9, 190.5,
            'Precision UVLO divider, soft-start dV/dt ramp capacitor, and PGOOD open-drain network.'),
        mkBlock('BLK_KELVIN_FEEDBACK', '[5. KELVIN REMOTE SENSE & FEEDBACK]', 114.3, 127.0, 177.8, 190.5,
            'Differential Kelvin sense divider tapped directly at the Tier-3 output load capacitor bank.'),
        mkBlock('BLK_OUTPUT_LOAD_PORT', '[6. TRANSIENT LOAD & TELEMETRY PORT]', 203.2, 127.0, 266.7, 190.5,
            `High-current ${sizing.iPeak200A}A output terminal J2 (AWG ${sizing.recommendedWireGaugeAwg}) & Kelvin testpoints.`),
    ];

    const components: BlueprintComponentPlacement[] = [
        mkComp('J1', 'Connector:Conn_01x02_Screw_Terminal', `VIN_${vInV}V_AWG${selectWireGaugeAwg(inPeakA)}`, 'TerminalBlock:TerminalBlock_bornier-2_P5.08mm', 'BLK_INPUT_EMI', 38.1, 55.88, 14.0, 28.0, 'Input power terminal'),
        mkComp('F1', 'Device:Polyfuse', `${round2(inPeakA * 1.25)}A_${vinCapV}V`, 'Fuse:Fuse_1812_4532Metric', 'BLK_INPUT_EMI', 53.34, 55.88, 24.0, 22.0, 'Input overcurrent protection'),
        mkComp('D1', 'Device:D_TVS', `TVS_${vinCapV}V`, 'Diode_SMD:D_SMB', 'BLK_INPUT_EMI', 53.34, 76.2, 24.0, 34.0, 'Input surge TVS clamp', undefined, 90),
        mkComp('C1', 'Device:C_Polarized', `100uF_${vinCapV}V`, 'Capacitor_SMD:CP_Elec_8x10.2', 'BLK_INPUT_EMI', 71.12, 55.88, 34.0, 26.0, 'Input bulk reservoir capacitor', 10.0),
        mkComp('C2', 'Device:C', `100nF_${vinCapV}V`, 'Capacitor_SMD:C_0603_1608Metric', 'BLK_INPUT_EMI', 71.12, 76.2, 41.5, 27.5, 'Tier-1 input HF hot-loop bypass capacitor', 2.0),
        mkComp('U1', 'Regulator_Switching:TPS54824', `BUCK_${sizing.iPeak200A}A_PEAK`, 'Package_DFN_QFN:VQFN-14-1EP_3.5x3.5mm_P0.5mm_EP2.05x2.05mm', 'BLK_BUCK_CORE', 134.62, 63.5, 46.0, 28.0, '200%-rated synchronous buck regulator IC'),
        mkComp('C3', 'Device:C', `100nF_${vinCapV}V`, 'Capacitor_SMD:C_0603_1608Metric', 'BLK_BUCK_CORE', 154.94, 50.8, 50.5, 25.0, 'High-side MOSFET bootstrap capacitor (BST-SW)', 2.0),
        mkComp('L1', 'Device:L', `2.2uH_${sizing.inductorIsatMinA}A`, 'Inductor_SMD:L_10.4x10.4_H4.8', 'BLK_BUCK_CORE', 162.56, 68.58, 58.0, 28.0, 'Shielded molded power inductor (>= 2.6x I_rated I_sat)', 4.0),
        mkComp('C4', 'Device:C', `100nF_${voutCapV}V`, 'Capacitor_SMD:C_0603_1608Metric', 'BLK_DECOUPLING_3TIER', 218.44, 55.88, 67.0, 25.0, 'Tier-1 HF output bypass (<= 2 mm)', 2.0),
        mkComp('C5', 'Device:C', `22uF_${voutCapV}V`, 'Capacitor_SMD:C_1210_3225Metric', 'BLK_DECOUPLING_3TIER', 236.22, 55.88, 71.0, 26.0, 'Tier-2 mid-frequency X7R ceramic capacitor A', 5.0),
        mkComp('C6', 'Device:C', `22uF_${voutCapV}V`, 'Capacitor_SMD:C_1210_3225Metric', 'BLK_DECOUPLING_3TIER', 236.22, 78.74, 71.0, 31.0, 'Tier-2 mid-frequency X7R ceramic capacitor B', 5.0),
        mkComp('C7', 'Device:C_Polarized', `${sizing.recommendedBulkHoldUpUf}uF_${voutCapV}V`, 'Capacitor_SMD:CP_Elec_10x10.5', 'BLK_DECOUPLING_3TIER', 254.0, 66.04, 80.0, 28.0, 'Tier-3 low-ESR polymer bulk hold-up capacitor', 15.0),
        mkComp('R1', 'Device:R', '100k_1%', 'Resistor_SMD:R_0603_1608Metric', 'BLK_ENABLE_SOFTSTART', 40.64, 147.32, 39.0, 38.0, 'EN UVLO upper resistor'),
        mkComp('R2', 'Device:R', '22.1k_1%', 'Resistor_SMD:R_0603_1608Metric', 'BLK_ENABLE_SOFTSTART', 40.64, 167.64, 39.0, 42.0, 'EN UVLO lower resistor'),
        mkComp('C8', 'Device:C', `15nF_${vinCapV}V`, 'Capacitor_SMD:C_0603_1608Metric', 'BLK_ENABLE_SOFTSTART', 63.5, 157.48, 43.5, 40.0, 'Soft-start monotonic ramp capacitor'),
        mkComp('R3', 'Device:R', '49.9k_0.1%', 'Resistor_SMD:R_0603_1608Metric', 'BLK_KELVIN_FEEDBACK', 132.08, 147.32, 48.5, 38.0, 'Precision Kelvin sense top feedback resistor'),
        mkComp('R4', 'Device:R', '10.0k_0.1%', 'Resistor_SMD:R_0603_1608Metric', 'BLK_KELVIN_FEEDBACK', 132.08, 167.64, 48.5, 42.0, 'Precision Kelvin sense bottom feedback resistor'),
        mkComp('C9', 'Device:C', `47pF_${voutCapV}V`, 'Capacitor_SMD:C_0603_1608Metric', 'BLK_KELVIN_FEEDBACK', 154.94, 147.32, 52.5, 38.0, 'Phase-lead feedforward capacitor across R3'),
        mkComp('J2', 'Connector:Conn_01x02_Screw_Terminal', `VOUT_${vOutV}V_${sizing.iPeak200A}A_AWG${sizing.recommendedWireGaugeAwg}`, 'TerminalBlock:TerminalBlock_bornier-2_P5.08mm', 'BLK_OUTPUT_LOAD_PORT', 223.52, 154.94, 90.0, 28.0, 'High-current 200%-rated output load terminal'),
        mkComp('TP1', 'Connector:TestPoint', 'VOUT_KELVIN_SENSE+', 'TestPoint:TestPoint_Pad_D1.5mm', 'BLK_OUTPUT_LOAD_PORT', 246.38, 147.32, 85.0, 22.0, 'Positive Kelvin transient probe pad'),
        mkComp('TP2', 'Connector:TestPoint', 'GND_KELVIN_SENSE-', 'TestPoint:TestPoint_Pad_D1.5mm', 'BLK_OUTPUT_LOAD_PORT', 246.38, 167.64, 85.0, 34.0, 'Negative Kelvin ground reference probe pad'),
    ];

    const orthogonalNets: BlueprintOrthogonalWire[] = [
        {
            fromRef: 'J1', fromPin: '1', toRef: 'F1', toPin: '1', netName: 'VIN_RAW',
            netClass: 'POWER_HIGH_CURRENT', traceWidthMm: inWidthMm, maxLengthMm: 12.0,
            waypointsMm: [[snap127(40.64), snap127(55.88)], [snap127(50.8), snap127(55.88)]],
        },
        {
            fromRef: 'F1', fromPin: '2', toRef: 'U1', toPin: 'VIN', netName: 'VIN_FILT',
            netClass: 'POWER_HIGH_CURRENT', traceWidthMm: inWidthMm, maxLengthMm: 18.0,
            waypointsMm: [[snap127(55.88), snap127(55.88)], [snap127(101.6), snap127(55.88)], [snap127(101.6), snap127(60.96)], [snap127(132.08), snap127(60.96)]],
        },
        {
            fromRef: 'U1', fromPin: 'SW', toRef: 'L1', toPin: '1', netName: 'SW_NODE',
            netClass: 'SW_NODE', traceWidthMm: swWidthMm, maxLengthMm: 6.0,
            waypointsMm: [[snap127(139.7), snap127(68.58)], [snap127(160.02), snap127(68.58)]],
        },
        {
            fromRef: 'L1', fromPin: '2', toRef: 'C7', toPin: '1', netName: 'VOUT_RAIL',
            netClass: 'POWER_HIGH_CURRENT', traceWidthMm: outWidthMm, maxLengthMm: 22.0,
            waypointsMm: [[snap127(165.1), snap127(68.58)], [snap127(190.5), snap127(68.58)], [snap127(190.5), snap127(66.04)], [snap127(251.46), snap127(66.04)]],
        },
        {
            fromRef: 'C7', fromPin: '1', toRef: 'R3', toPin: '1', netName: 'VOUT_KELVIN_SENSE',
            netClass: 'KELVIN_SENSE', traceWidthMm: 0.25, maxLengthMm: 35.0,
            waypointsMm: [[snap127(254.0), snap127(114.3)], [snap127(132.08), snap127(114.3)], [snap127(132.08), snap127(144.78)]],
        },
    ];

    const copperPlanes: BlueprintCopperZone[] = [
        {
            netName: 'GND', layer: 'B.Cu', boundsMm: [10.0, 14.0, 96.0, 48.0],
            clearanceMm: dfm.minClearanceMm, minThicknessMm: 0.25,
            stitchingViasCount: sizing.minPowerViasPerTransition * 2,
            purpose: 'Unbroken solid ground reference plane (86mm x 34mm) directly under hot switching & return loops.',
        },
        {
            netName: 'VIN_FILT', layer: 'F.Cu', boundsMm: [12.0, 18.0, 48.0, 32.0],
            clearanceMm: Math.max(0.25, dfm.minClearanceMm), minThicknessMm: 0.4,
            stitchingViasCount: sizing.minPowerViasPerTransition,
            purpose: 'Low-inductance input copper polygon feeding U1 VIN pins and C1/C2 input bypass bank.',
        },
        {
            netName: 'VOUT_RAIL', layer: 'F.Cu', boundsMm: [58.0, 20.0, 94.0, 36.0],
            clearanceMm: Math.max(0.25, dfm.minClearanceMm), minThicknessMm: 0.5,
            stitchingViasCount: sizing.minPowerViasPerTransition,
            purpose: `High-current output copper pour sized for ${sizing.iPeak200A}A (200% load) from L1 pad 2 through C4/C5/C6/C7 to J2.`,
        },
    ];

    return {
        title: `${vInV}V-to-${vOutV}V @ ${iRatedA}A Nominal / ${sizing.iPeak200A}A (200% Peak Transient) Modular Reference Base`,
        transientLoadRequirement: {
            nominalCurrentA: sizing.iRatedA,
            peak200CurrentA: sizing.iPeak200A,
            stepDeltaA,
            stepSlewRateAUs: slewRate,
            loopResponseWindowUs: responseWindowUs,
            maxAllowedDroopPct: maxDroopPct,
            maxAllowedDroopMv: maxDroopMv,
            mandatoryRule: `Must sustain a 10%-to-200% load step (${round2(0.1 * iRatedA)}A -> ${sizing.iPeak200A}A, dI/dt = ${slewRate} A/us) with <= ${maxDroopMv} mV (${maxDroopPct}%) peak-to-peak rail deviation over a ${responseWindowUs} us loop response window.`,
        },
        sizing,
        wireGaugeSpec: {
            inputHarnessAwg: selectWireGaugeAwg(inPeakA),
            outputHarnessAwg: sizing.recommendedWireGaugeAwg,
            sensePairAwg: 24,
            groundReturnAwg: sizing.recommendedWireGaugeAwg,
        },
        blocks,
        components,
        decouplingPlacementOrder: [
            {
                tier: 1, refs: ['C2', 'C3', 'C4'], maxDistanceMm: 2.0,
                placementRule: 'Place 100nF X7R 0603 capacitors within <= 2.0 mm of U1 VIN, BST, and output rail with direct via-at-pad to B.Cu GND plane.',
            },
            {
                tier: 2, refs: ['C5', 'C6'], maxDistanceMm: 5.0,
                placementRule: 'Place dual parallel 22uF X7R 1210 ceramic capacitors within <= 5.0 mm of L1 output pad to supply high-dI/dt edge current.',
            },
            {
                tier: 3, refs: ['C1', 'C7'], maxDistanceMm: 15.0,
                placementRule: `Place >= ${sizing.recommendedBulkHoldUpUf}uF low-ESR polymer bulk hold-up capacitor within <= 15.0 mm of load connector J2; tap Kelvin feedback R3/C9 directly at C7 positive pad.`,
            },
        ],
        orthogonalNets,
        copperPlanes,
        druRules: generateKicadDruRules(dfm.name),
    };
}

export function verifyBlueprintZeroOverlap(blueprint: PowerStandardBaseBlueprint): {
    valid: boolean;
    gridAligned: boolean;
    minBlockCorridorMm: number;
    minComponentSpacingMm: number;
    powerAuditPassed: boolean;
    violations: string[];
} {
    const violations: string[] = [];
    let gridAligned = true;
    const isOnGrid = (v: number) => Math.abs(v - snap127(v)) <= 0.02;

    for (const blk of blueprint.blocks) {
        for (const c of blk.boundsMm) {
            if (!isOnGrid(c)) {
                gridAligned = false;
                violations.push(`Block ${blk.id} coordinate ${c}mm is off 1.27mm grid`);
            }
        }
    }

    let minBlockCorridorMm = Number.POSITIVE_INFINITY;
    for (let i = 0; i < blueprint.blocks.length; i++) {
        const [ax0, ay0, ax1, ay1] = blueprint.blocks[i].boundsMm;
        for (let j = i + 1; j < blueprint.blocks.length; j++) {
            const [bx0, by0, bx1, by1] = blueprint.blocks[j].boundsMm;
            const gapX = Math.max(0, Math.max(ax0 - bx1, bx0 - ax1));
            const gapY = Math.max(0, Math.max(ay0 - by1, by0 - ay1));
            const corridor = Math.max(gapX, gapY);
            if (corridor < minBlockCorridorMm) minBlockCorridorMm = corridor;
            if (corridor < 20.32 - 0.05) {
                violations.push(`Blocks ${blueprint.blocks[i].id} and ${blueprint.blocks[j].id} corridor ${round2(corridor)}mm < 20.32mm`);
            }
        }
    }

    let minComponentSpacingMm = Number.POSITIVE_INFINITY;
    for (let i = 0; i < blueprint.components.length; i++) {
        const a = blueprint.components[i];
        if (!isOnGrid(a.schPosMm[0]) || !isOnGrid(a.schPosMm[1])) {
            gridAligned = false;
            violations.push(`Component ${a.ref} schematic pos [${a.schPosMm.join(', ')}] off 1.27mm grid`);
        }
        const blk = blueprint.blocks.find((b) => b.id === a.blockId);
        if (!blk) {
            violations.push(`Component ${a.ref} references unknown block ${a.blockId}`);
        } else {
            const [bx0, by0, bx1, by1] = blk.boundsMm;
            if (a.schPosMm[0] < bx0 || a.schPosMm[0] > bx1 || a.schPosMm[1] < by0 || a.schPosMm[1] > by1) {
                violations.push(`Component ${a.ref} lies outside its assigned block ${a.blockId}`);
            }
        }
        for (let j = i + 1; j < blueprint.components.length; j++) {
            const b = blueprint.components[j];
            const dist = Math.hypot(a.schPosMm[0] - b.schPosMm[0], a.schPosMm[1] - b.schPosMm[1]);
            if (dist < minComponentSpacingMm) minComponentSpacingMm = dist;
            if (dist < 10.16 - 0.05) {
                violations.push(`Components ${a.ref} and ${b.ref} spacing ${round2(dist)}mm < 10.16mm minimum`);
            }
        }
    }

    for (const net of blueprint.orthogonalNets) {
        for (let i = 0; i < net.waypointsMm.length; i++) {
            const [wx, wy] = net.waypointsMm[i];
            if (!isOnGrid(wx) || !isOnGrid(wy)) {
                gridAligned = false;
                violations.push(`Net ${net.netName} waypoint [${wx}, ${wy}] off 1.27mm grid`);
            }
            if (i > 0) {
                const [px, py] = net.waypointsMm[i - 1];
                if (Math.abs(wx - px) >= 0.02 && Math.abs(wy - py) >= 0.02) {
                    violations.push(`Net ${net.netName} segment [${px},${py}]->[${wx},${wy}] is non-orthogonal`);
                }
            }
        }
    }

    const audit = auditPowerRailComponents(
        blueprint.components.map((c) => ({
            reference: c.ref, value: c.value, lib_id: c.libId, footprint: c.footprint,
        })),
        blueprint.sizing.vRailV,
        blueprint.sizing.iRatedA
    );
    if (!audit.passed) violations.push(...audit.blockers);

    return {
        valid: violations.length === 0,
        gridAligned,
        minBlockCorridorMm: round2(minBlockCorridorMm),
        minComponentSpacingMm: round2(minComponentSpacingMm),
        powerAuditPassed: audit.passed,
        violations,
    };
}

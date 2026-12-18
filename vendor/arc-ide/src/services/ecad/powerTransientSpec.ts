/**
 * powerTransientSpec.ts — Deterministic Engineering Calculator & Auditor
 * for 200% Load Regulation & Steep Transient Step (dI/dt) Power Architecture.
 *
 * Formulas follow IPC-2152 (trace ampacity), capacitor charge-droop conservation,
 * inductor saturation derating (>= 2.6x nominal = 1.3x @ 200% peak), and MLCC/bulk
 * voltage derating (>= 2.0x V_rail).
 */

export interface PowerEnvelopeInput {
    /** Continuous rated output/rail current in Amperes. */
    iRatedA: number;
    /** Nominal rail voltage in Volts (e.g. 3.3, 5, 12, 24). */
    vRailV: number;
    /** Optional peak transient load current in A (defaults to 2.0 * iRatedA). */
    loadStepMaxA?: number;
    /** Optional load-step rise time in microseconds (for dI/dt stress estimation). */
    loadStepDtUs?: number;
    /** Optional closed-loop regulator response window in microseconds (default 15 us). */
    responseWindowUs?: number;
    /** Maximum allowable rail droop percentage during transient step (default 3%). */
    maxDroopPct?: number;
    /** PCB outer copper weight in oz/ft^2 (default 1 oz, or 2 oz for high power). */
    copperOz?: 1 | 2;
    /** Allowable copper temperature rise in deg C (default 20 C). */
    ambientTempRiseC?: number;
}

export interface PowerEnvelopeSizing {
    iRatedA: number;
    iPeak200A: number;
    vRailV: number;
    diDtAUs: number | null;
    inductorIsatMinA: number;
    capacitorMinVoltageV: number;
    minBulkHoldUpUf: number;
    recommendedBulkHoldUpUf: number;
    minDecouplingArray: string[];
    traceWidth1OzMinMm: number;
    traceWidth1OzRecMm: number;
    traceWidth2OzMinMm: number;
    traceWidth2OzRecMm: number;
    recommendedCopperOz: 1 | 2;
    recommendedWireGaugeAwg: number;
    minPowerViasPerTransition: number;
    kelvinSenseRequired: boolean;
}

export interface ComponentAuditInput {
    reference: string;
    value?: string;
    lib_id?: string;
    footprint?: string;
}

export interface PowerRailAuditResult {
    passed: boolean;
    warnings: string[];
    blockers: string[];
    summary: string;
}

const AWG_AMPACITY_TABLE: ReadonlyArray<{ awg: number; maxContinuousA: number }> = [
    { awg: 24, maxContinuousA: 2.0 },
    { awg: 22, maxContinuousA: 3.5 },
    { awg: 20, maxContinuousA: 5.5 },
    { awg: 18, maxContinuousA: 9.0 },
    { awg: 16, maxContinuousA: 13.0 },
    { awg: 14, maxContinuousA: 20.0 },
    { awg: 12, maxContinuousA: 30.0 },
    { awg: 10, maxContinuousA: 45.0 },
    { awg: 8, maxContinuousA: 65.0 },
];

function round2(n: number): number {
    return Math.round(n * 100) / 100;
}

/**
 * Computes minimum external copper trace width in mm per IPC-2221 / IPC-2152
 * external trace equation: I = k * (dT^0.44) * (A_mils2^0.725), k = 0.048.
 */
export function calcIpcTraceWidthMm(
    currentA: number,
    copperOz: 1 | 2 = 1,
    tempRiseC = 20,
    internalLayer = false
): number {
    if (!Number.isFinite(currentA) || currentA <= 0) return 0.25;
    const k = internalLayer ? 0.024 : 0.048;
    const dt = Math.max(5, tempRiseC);
    const areaSqMils = Math.pow(currentA / (k * Math.pow(dt, 0.44)), 1 / 0.725);
    const thicknessMils = copperOz === 2 ? 2.74 : 1.37;
    const widthMils = areaSqMils / thicknessMils;
    const widthMm = widthMils * 0.0254;
    return round2(Math.max(0.25, widthMm));
}

/**
 * Selects off-board harness wire gauge (AWG) rated cleanly for the 200% peak load envelope.
 */
export function selectWireGaugeAwg(peakCurrentA: number): number {
    const safeA = Math.max(0.1, peakCurrentA);
    for (const row of AWG_AMPACITY_TABLE) {
        if (safeA <= row.maxContinuousA) {
            return row.awg;
        }
    }
    return 6;
}

/**
 * Calculates minimum parallel 0.3 mm / 0.6 mm stitching & power transition vias.
 */
export function calcRequiredVias(peakCurrentA: number, perViaAmpacityA = 1.5): number {
    if (!Number.isFinite(peakCurrentA) || peakCurrentA <= 0) return 2;
    return Math.max(2, Math.ceil(peakCurrentA / Math.max(0.5, perViaAmpacityA)));
}

/**
 * Calculates minimum bulk hold-up capacitance in uF so transient load step
 * droop does not exceed `maxDroopPct` during the regulator loop response window.
 */
export function calcTransientHoldUpUf(input: {
    deltaCurrentA: number;
    vRailV: number;
    responseWindowUs?: number;
    maxDroopPct?: number;
}): { minUf: number; recommendedUf: number } {
    const deltaI = Math.max(0.05, input.deltaCurrentA);
    const vRail = Math.max(0.5, input.vRailV);
    const dtSec = Math.max(2, input.responseWindowUs ?? 15) * 1e-6;
    const maxDroopV = vRail * (Math.max(0.5, input.maxDroopPct ?? 3.0) / 100);
    const minUf = (deltaI * dtSec * 1e6) / maxDroopV;
    // 1.5x margin for ceramic DC-bias loss & electrolytic ESR droop
    return {
        minUf: round2(minUf),
        recommendedUf: round2(minUf * 1.5),
    };
}

/**
 * Computes complete engineering targets for a 200% load-regulation rail.
 */
export function calculatePowerEnvelopeSizing(input: PowerEnvelopeInput): PowerEnvelopeSizing {
    const iRatedA = Math.max(0.05, Number(input.iRatedA) || 0.5);
    const vRailV = Math.max(0.8, Number(input.vRailV) || 3.3);
    const iPeak200A = round2(Math.max(2.0 * iRatedA, Number(input.loadStepMaxA || 0)));
    const diDtAUs =
        input.loadStepDtUs && input.loadStepDtUs > 0
            ? round2((iPeak200A - 0.1 * iRatedA) / input.loadStepDtUs)
            : null;

    const deltaStepA = Math.max(0.1, iPeak200A - 0.1 * iRatedA);
    const cap = calcTransientHoldUpUf({
        deltaCurrentA: deltaStepA,
        vRailV,
        responseWindowUs: input.responseWindowUs ?? 15,
        maxDroopPct: input.maxDroopPct ?? 3.0,
    });

    const dtC = input.ambientTempRiseC ?? 20;
    const w1 = calcIpcTraceWidthMm(iPeak200A, 1, dtC, false);
    const w2 = calcIpcTraceWidthMm(iPeak200A, 2, dtC, false);

    return {
        iRatedA: round2(iRatedA),
        iPeak200A,
        vRailV: round2(vRailV),
        diDtAUs,
        inductorIsatMinA: round2(iPeak200A * 1.3),
        capacitorMinVoltageV: round2(vRailV * 2.0),
        minBulkHoldUpUf: cap.minUf,
        recommendedBulkHoldUpUf: cap.recommendedUf,
        minDecouplingArray: [
            `Tier 1 (HF <= 2mm): 100nF X7R >= ${round2(vRailV * 2)}V per power pin`,
            `Tier 2 (Mid <= 5mm): 2x 10uF–22uF X5R/X7R >= ${round2(vRailV * 2)}V`,
            `Tier 3 (Bulk <= 15mm): >= ${cap.recommendedUf}uF Low-ESR Polymer/Electrolytic >= ${round2(vRailV * 2)}V`,
        ],
        traceWidth1OzMinMm: w1,
        traceWidth1OzRecMm: round2(w1 * 1.25),
        traceWidth2OzMinMm: w2,
        traceWidth2OzRecMm: round2(w2 * 1.25),
        recommendedCopperOz: iPeak200A > 8 || w1 > 4.5 ? 2 : (input.copperOz ?? 1),
        recommendedWireGaugeAwg: selectWireGaugeAwg(iPeak200A),
        minPowerViasPerTransition: calcRequiredVias(iPeak200A),
        kelvinSenseRequired: iPeak200A >= 3.0 || vRailV <= 3.3,
    };
}

/**
 * Audits placed schematic/PCB power components against capacitor derating,
 * inductor saturation headroom, active IC decoupling, and GND reference sanity.
 */
export function auditPowerRailComponents(
    components: ComponentAuditInput[],
    vRailV: number,
    iRatedA?: number
): PowerRailAuditResult {
    const warnings: string[] = [];
    const blockers: string[] = [];

    const activeIcs = components.filter((c) => /^U\d+/i.test(c.reference));
    const caps = components.filter((c) => /^C\d+/i.test(c.reference));
    const inductors = components.filter((c) => /^L\d+/i.test(c.reference));
    const powerSymbols = components.filter(
        (c) => c.reference.startsWith('#PWR') || (c.lib_id || '').startsWith('power:')
    );

    if (activeIcs.length > 0 && caps.length === 0) {
        blockers.push(
            `${activeIcs.length} IC(s) placed with 0 decoupling capacitors (3-tier cap hierarchy required).`
        );
    } else if (activeIcs.length > 0 && caps.length < activeIcs.length) {
        warnings.push(
            `Only ${caps.length} capacitor(s) for ${activeIcs.length} IC(s); verify 100nF HF decoupling per VDD pin.`
        );
    }

    if (powerSymbols.length > 0) {
        const hasPwrFlag = powerSymbols.some((p) => (p.lib_id || '').includes('PWR_FLAG'));
        if (!hasPwrFlag) {
            warnings.push('No power:PWR_FLAG detected on power rail; KiCad ERC may flag power_pin_not_driven.');
        }
    }

    const minCapV = vRailV * 2.0;
    for (const c of caps) {
        const val = String(c.value || '');
        const vMatch = val.match(/(\d+(?:\.\d+)?)\s*V\b/i);
        if (vMatch) {
            const ratedV = Number(vMatch[1]);
            if (ratedV < vRailV) {
                blockers.push(`${c.reference} ("${val}") rated below ${vRailV}V rail!`);
            } else if (ratedV < minCapV) {
                warnings.push(
                    `${c.reference} ("${val}") below 2.0x voltage derating target (>= ${round2(minCapV)}V recommended).`
                );
            }
        }
    }

    if (iRatedA && iRatedA > 0) {
        const minIsat = round2(iRatedA * 2.6);
        for (const l of inductors) {
            const val = String(l.value || '');
            const aMatch = val.match(/(\d+(?:\.\d+)?)\s*A\b/i);
            if (aMatch) {
                const ratedA = Number(aMatch[1]);
                if (ratedA < minIsat) {
                    blockers.push(
                        `${l.reference} ("${val}") current rating < ${minIsat}A required for 200% transient saturation headroom.`
                    );
                }
            }
        }
    }

    const passed = blockers.length === 0;
    const summary = passed
        ? warnings.length === 0
            ? 'Power rail component audit PASS.'
            : `Power rail audit PASS with ${warnings.length} warning(s).`
        : `Power rail audit FAILED: ${blockers.length} blocker(s), ${warnings.length} warning(s).`;

    return { passed, warnings, blockers, summary };
}

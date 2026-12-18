/**
 * ecadWorkflowGate.ts — Hard Stage-Gate Enforcement & Exact Violation Focus Resolver
 *
 * Guarantees broken/overlapping/floating schematics never silently sync into PCBs,
 * and failed DRC/unconnected PCBs cannot emit fabrication Gerbers/Drill/BOM/POS.
 */

export interface StructuralHealthInput {
    unannotated_refs?: string[];
    floating_pins_count?: number;
    floating_pins?: string[];
    dangling_wires_count?: number;
    dangling_wires?: Array<[number, number]>;
    single_pin_labels_count?: number;
    single_pin_labels?: string[];
    overlapping_components?: string[];
}

export interface GateBlocker {
    code:
        | 'ERC_ERRORS'
        | 'FLOATING_PINS'
        | 'DANGLING_WIRES'
        | 'SINGLE_PIN_LABELS'
        | 'COMPONENT_OVERLAP'
        | 'UNANNOTATED_REFS'
        | 'DRC_ERRORS'
        | 'PCB_UNCONNECTED_NETS'
        | 'MISSING_ERC'
        | 'MISSING_DRC';
    message: string;
    samples?: string[];
}

export interface WorkflowGateDecision {
    allowed: boolean;
    blockers: GateBlocker[];
    warnings: string[];
    hint: string;
}

export const MANUFACTURING_EXPORT_TARGETS = new Set([
    'gerbers',
    'drill',
    'bom_csv',
    'pos_csv',
    'step',
    'netlist',
]);

/**
 * Evaluates whether a schematic is electrically and structurally sound enough to
 * sync to PCB (`sync_from_schematic`).
 */
export function evaluateSchematicToPcbGate(input: {
    ercReport?: any;
    structuralHealth?: StructuralHealthInput | null;
}): WorkflowGateDecision {
    const blockers: GateBlocker[] = [];
    const warnings: string[] = [];

    const erc = input.ercReport;
    if (!erc) {
        blockers.push({ code: 'MISSING_ERC', message: 'Run native ERC on the current schematic before PCB synchronization.' });
    }
    if (erc) {
        const errCount = Number(erc.error_count ?? erc.errors ?? 0);
        const passed = erc.passed !== undefined ? Boolean(erc.passed) : errCount === 0;
        if (errCount > 0 || !passed) {
            blockers.push({
                code: 'ERC_ERRORS',
                message: `${errCount} KiCad ERC error(s) remain unresolved.`,
            });
        }
        const warnCount = Number(erc.warning_count ?? erc.warnings ?? 0);
        if (warnCount > 0) {
            warnings.push(`${warnCount} ERC warning(s) present — review before fabrication.`);
        }
    }

    const parseOverlapDistanceMm = (entry: string): number | null => {
        const m = /@\[\s*([+-]?\d+(?:\.\d+)?)\s*,\s*([+-]?\d+(?:\.\d+)?)\s*\]\s*vs\s*\[\s*([+-]?\d+(?:\.\d+)?)\s*,\s*([+-]?\d+(?:\.\d+)?)\s*\]/.exec(String(entry || ''));
        if (!m) return null;
        return Math.hypot(Number(m[1]) - Number(m[3]), Number(m[2]) - Number(m[4]));
    };

    const h = input.structuralHealth;
    if (h) {
        const ercClean = Boolean(erc) && Number(erc.error_count ?? erc.errors ?? 0) === 0 && (erc.passed !== undefined ? Boolean(erc.passed) : true);
        const floatingPrecheck = Number(h.floating_pins_count ?? 0);
        const danglingPrecheck = Number(h.dangling_wires_count ?? 0);
        const overlaps = Array.isArray(h.overlapping_components) ? h.overlapping_components : [];
        if (overlaps.length > 0) {
            const hasTightOrUnverifiedOverlap = !ercClean || floatingPrecheck > 0 || danglingPrecheck > 0 || overlaps.some((ov) => {
                const dist = parseOverlapDistanceMm(ov);
                return dist === null || dist < 8.0;
            });
            if (hasTightOrUnverifiedOverlap) {
                blockers.push({
                    code: 'COMPONENT_OVERLAP',
                    message: `${overlaps.length} overlapping schematic component pair(s).`,
                    samples: overlaps.slice(0, 6),
                });
            } else {
                warnings.push(`${overlaps.length} schematic symbol bbox overlap(s) (${overlaps.slice(0, 3).join(', ')}) with clean ERC — allowed for PCB sync.`);
            }
        }

        const floatingCount = Number(h.floating_pins_count ?? 0);
        if (floatingCount > 0) {
            blockers.push({
                code: 'FLOATING_PINS',
                message: `${floatingCount} floating unconnected pin(s) detected.`,
                samples: Array.isArray(h.floating_pins) ? h.floating_pins.slice(0, 6) : undefined,
            });
        }

        const danglingCount = Number(h.dangling_wires_count ?? 0);
        if (danglingCount > 0) {
            blockers.push({
                code: 'DANGLING_WIRES',
                message: `${danglingCount} dangling wire endpoint(s) with no pin/label/junction.`,
                samples: Array.isArray(h.dangling_wires)
                    ? h.dangling_wires.slice(0, 6).map(([x, y]) => `[${x}, ${y}]`)
                    : undefined,
            });
        }

        const singleLabels = Number(h.single_pin_labels_count ?? 0);
        if (singleLabels > 0) {
            blockers.push({
                code: 'SINGLE_PIN_LABELS',
                message: `${singleLabels} single-pin local label(s) go nowhere.`,
                samples: Array.isArray(h.single_pin_labels) ? h.single_pin_labels.slice(0, 6) : undefined,
            });
        }

        const unannotated = Array.isArray(h.unannotated_refs) ? h.unannotated_refs : [];
        if (unannotated.length > 0) {
            blockers.push({
                code: 'UNANNOTATED_REFS',
                message: `${unannotated.length} unannotated reference designator(s) containing "?".`,
                samples: unannotated.slice(0, 6),
            });
        }
    }

    const allowed = blockers.length === 0;
    const hint = allowed
        ? 'Schematic-to-PCB gate PASS. Safe to execute sync_from_schematic.'
        : `PCB sync BLOCKED: fix ${blockers.map((b) => b.message).join(' ')} Re-run ecad_run_erc until clean.`;

    return { allowed, blockers, warnings, hint };
}

/**
 * Evaluates whether an export target is allowed given the latest DRC report.
 * Visual inspection exports (`sch_svg`, `sch_pdf`, `pcb_svg`, `pcb_glb`) always pass
 * so the user/agent can inspect broken boards visually, while fabrication deliverables
 * (`gerbers`, `drill`, `bom_csv`, `pos_csv`, `step`, `netlist`) are blocked on DRC errors.
 */
export function isManufacturingExportTarget(target: string): boolean {
    return MANUFACTURING_EXPORT_TARGETS.has(String(target || '').toLowerCase().trim());
}

export function evaluatePcbExportGate(input: {
    target: string;
    drcReport?: any;
}): WorkflowGateDecision {
    const cleanTarget = String(input.target || '').toLowerCase().trim();
    const blockers: GateBlocker[] = [];
    const warnings: string[] = [];

    if (!MANUFACTURING_EXPORT_TARGETS.has(cleanTarget)) {
        return {
            allowed: true,
            blockers: [],
            warnings: [],
            hint: `Visual preview export "${cleanTarget}" permitted regardless of DRC state.`,
        };
    }

    const drc = input.drcReport;
    if (!drc) {
        blockers.push({ code: 'MISSING_DRC', message: 'Run native DRC and schematic parity on the current PCB before manufacturing export.' });
    }
    if (drc) {
        const errCount = Number(drc.error_count ?? drc.errors ?? 0);
        const unconnectedCount = Array.isArray(drc.unconnected_items)
            ? drc.unconnected_items.length
            : Number(drc.unconnected_count ?? 0);
        const passed = drc.passed !== undefined ? Boolean(drc.passed) : errCount === 0 && unconnectedCount === 0;

        if (errCount > 0 || !passed) {
            blockers.push({
                code: 'DRC_ERRORS',
                message: `Manufacturing export "${cleanTarget}" blocked by ${errCount} DRC error(s).`,
            });
        }
        if (unconnectedCount > 0) {
            blockers.push({
                code: 'PCB_UNCONNECTED_NETS',
                message: `${unconnectedCount} unconnected PCB ratsnest item(s) remain.`,
            });
        }
        const warnCount = Number(drc.warning_count ?? drc.warnings ?? 0);
        if (warnCount > 0) {
            warnings.push(`${warnCount} DRC warning(s) recorded.`);
        }
    }

    const allowed = blockers.length === 0;
    const hint = allowed
        ? `Export gate PASS for "${cleanTarget}".`
        : `Fabrication export "${cleanTarget}" BLOCKED: resolve DRC errors via ecad_visualize(focus_violation="drc") + ecad_edit_pcb, then re-run ecad_run_drc.`;

    return { allowed, blockers, warnings, hint };
}

export interface ViolationFocusTarget {
    kind: 'erc' | 'drc';
    index: number;
    totalViolations: number;
    severity: string;
    ruleType: string;
    description: string;
    posX: number | null;
    posY: number | null;
    ref: string | null;
}

const REF_DES_REGEX = /\b([A-Z]{1,4}\d{1,4})\b/;

function extractRefFromText(text: string): string | null {
    const match = text.match(REF_DES_REGEX);
    if (!match) return null;
    const candidate = match[1];
    // Skip standard metric/unit tokens like 0402, M3, H2, V5 unless likely refdes
    if (/^(V|A|HZ|KHZ|MHZ|MM|MIL|PF|NF|UF|UH|MH|OHM)\d+$/i.test(candidate)) return null;
    return candidate.toUpperCase();
}

/**
 * Extracts exact `(posX, posY)` coordinates and/or component `ref` from normalized
 * or raw ERC/DRC validation reports so `ecad_visualize` can automatically zoom to errors.
 */
export function resolveViolationFocusTarget(
    report: any,
    index = 0
): ViolationFocusTarget | null {
    if (!report || typeof report !== 'object') return null;

    const kind: 'erc' | 'drc' = String(report.kind || '').toLowerCase() === 'drc' ? 'drc' : 'erc';
    const flattened: Omit<ViolationFocusTarget, 'index' | 'totalViolations'>[] = [];

    if (Array.isArray(report.violations)) {
        for (const v of report.violations) {
            if (v?.excluded) continue;
            const sev = String(v?.severity || 'error');
            const ruleType = String(v?.rule_type || kind);
            const items = Array.isArray(v?.items) && v.items.length > 0 ? v.items : [null];
            for (const item of items) {
                const desc = String(item?.description || v?.description || ruleType);
                const posX = typeof item?.pos_x === 'number' ? item.pos_x : null;
                const posY = typeof item?.pos_y === 'number' ? item.pos_y : null;
                flattened.push({
                    kind,
                    severity: sev,
                    ruleType,
                    description: desc,
                    posX,
                    posY,
                    ref: extractRefFromText(desc),
                });
            }
        }
    }

    if (flattened.length === 0 && Array.isArray(report.error_details)) {
        for (const e of report.error_details) {
            const ruleType = String(e?.rule || kind);
            const items = Array.isArray(e?.items) && e.items.length > 0 ? e.items : [e?.desc || ruleType];
            for (const item of items) {
                const desc = String(item || e?.desc || ruleType);
                flattened.push({
                    kind,
                    severity: 'error',
                    ruleType,
                    description: desc,
                    posX: null,
                    posY: null,
                    ref: extractRefFromText(desc),
                });
            }
        }
    }

    if (flattened.length === 0 && Array.isArray(report.unconnected_items)) {
        for (const u of report.unconnected_items) {
            const desc = String(u?.description || 'Unconnected pad');
            const pt = Array.isArray(u?.items) ? u.items[0] : null;
            flattened.push({
                kind: 'drc',
                severity: 'error',
                ruleType: 'unconnected_items',
                description: desc,
                posX: typeof pt?.pos_x === 'number' ? pt.pos_x : null,
                posY: typeof pt?.pos_y === 'number' ? pt.pos_y : null,
                ref: extractRefFromText(desc),
            });
        }
    }

    if (flattened.length === 0) return null;

    // Prioritize errors before warnings so index 0 lands on an actionable blocker.
    flattened.sort((a, b) => {
        if (a.severity === 'error' && b.severity !== 'error') return -1;
        if (a.severity !== 'error' && b.severity === 'error') return 1;
        return 0;
    });

    const clamped = Math.max(0, Math.min(Math.floor(index), flattened.length - 1));
    return {
        ...flattened[clamped],
        index: clamped,
        totalViolations: flattened.length,
    };
}

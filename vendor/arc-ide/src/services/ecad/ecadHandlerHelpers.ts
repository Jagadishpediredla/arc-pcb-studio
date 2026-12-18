/**
 * ecadHandlerHelpers.ts — Modular Gate, DFM, Power-Sizing & Violation Focus
 * integration helpers consumed by `handlers/ecadTools.ts`.
 */

import {
    auditPowerRailComponents,
    calculatePowerEnvelopeSizing,
    type PowerEnvelopeInput,
} from './powerTransientSpec';
import { generatePowerStandardBaseBlueprint } from './powerStandardBase';
import {
    auditDrcReportCompliance,
    generateKicadDruRules,
    resolveDfmProfile,
} from './ecadDfmProfiles';
import {
    evaluatePcbExportGate,
    evaluateSchematicToPcbGate,
    resolveViolationFocusTarget,
    type ViolationFocusTarget,
} from './ecadWorkflowGate';

export function attachPowerEnvelopeToSummary(rawSummary: string, args: any): string {
    if (!rawSummary || rawSummary.startsWith('Error') || !args?.power_envelope) {
        return rawSummary;
    }
    try {
        const pe = args.power_envelope;
        const input: PowerEnvelopeInput = {
            iRatedA: Number(pe.i_rated_a ?? pe.iRatedA ?? 1.0),
            vRailV: Number(pe.v_rail_v ?? pe.vRailV ?? 3.3),
            loadStepMaxA: typeof pe.load_step_max_a === 'number' ? pe.load_step_max_a : undefined,
            loadStepDtUs: typeof pe.load_step_dt_us === 'number' ? pe.load_step_dt_us : undefined,
            responseWindowUs: typeof pe.response_window_us === 'number' ? pe.response_window_us : undefined,
            maxDroopPct: typeof pe.max_droop_pct === 'number' ? pe.max_droop_pct : undefined,
            copperOz: pe.copper_oz === 2 ? 2 : 1,
        };
        const sumObj = JSON.parse(rawSummary);
        sumObj.power_sizing = calculatePowerEnvelopeSizing(input);
        if (pe.include_standard_base || pe.v_in_v || pe.vInV) {
            sumObj.power_standard_base = generatePowerStandardBaseBlueprint({
                vInV: Number(pe.v_in_v ?? pe.vInV ?? 12.0),
                vOutV: input.vRailV,
                iRatedA: input.iRatedA,
                loadStepMaxA: input.loadStepMaxA,
                loadStepDtUs: input.loadStepDtUs,
                responseWindowUs: input.responseWindowUs,
                maxDroopPct: input.maxDroopPct,
                dfmProfile: pe.dfm_profile,
            });
        }
        const comps = Array.isArray(sumObj.components) ? sumObj.components : [];
        if (comps.length > 0) {
            sumObj.power_audit = auditPowerRailComponents(comps, input.vRailV, input.iRatedA);
        }
        return JSON.stringify(sumObj);
    } catch {
        return rawSummary;
    }
}

export function enrichDrcOutputWithDfm(rawDrc: string, dfmProfile?: string): string {
    if (!rawDrc || rawDrc.startsWith('Error')) return rawDrc;
    try {
        const drcObj = JSON.parse(rawDrc);
        const compliance = auditDrcReportCompliance(drcObj, dfmProfile);
        const focusTarget = resolveViolationFocusTarget(drcObj, 0);
        const errs = Number(drcObj.error_count ?? drcObj.errors ?? 0);

        drcObj.dfm_compliance = compliance;
        if (focusTarget) drcObj.focus_target = focusTarget;
        if (errs > 0 || compliance.unconnectedCount > 0) {
            const unresolvedPositions: Array<{
                rule: string;
                severity: string;
                desc: string;
                pos_mm: [number, number] | null;
                items: string[];
            }> = [];
            if (Array.isArray(drcObj.violations)) {
                for (const v of drcObj.violations) {
                    if (v?.excluded || unresolvedPositions.length >= 15) continue;
                    const vItems = Array.isArray(v?.items) ? v.items : [];
                    const firstWithPos = vItems.find((it: any) => typeof it?.pos_x === 'number' && typeof it?.pos_y === 'number');
                    unresolvedPositions.push({
                        rule: String(v?.rule_type || 'drc'),
                        severity: String(v?.severity || 'error'),
                        desc: String(v?.description || firstWithPos?.description || 'DRC violation'),
                        pos_mm: firstWithPos ? [Number(firstWithPos.pos_x), Number(firstWithPos.pos_y)] : null,
                        items: vItems.slice(0, 4).map((it: any) => String(it?.description || '')).filter(Boolean),
                    });
                }
            }
            if (Array.isArray(drcObj.unconnected_items)) {
                for (const u of drcObj.unconnected_items) {
                    if (unresolvedPositions.length >= 15) break;
                    const uItems = Array.isArray(u?.items) ? u.items : [];
                    const firstWithPos = uItems.find((it: any) => typeof it?.pos_x === 'number' && typeof it?.pos_y === 'number');
                    unresolvedPositions.push({
                        rule: 'unconnected_items',
                        severity: 'error',
                        desc: String(u?.description || 'Unconnected ratsnest items'),
                        pos_mm: firstWithPos ? [Number(firstWithPos.pos_x), Number(firstWithPos.pos_y)] : null,
                        items: uItems.slice(0, 4).map((it: any) => String(it?.description || '')).filter(Boolean),
                    });
                }
            }
            if (unresolvedPositions.length > 0) {
                drcObj.unresolved_positions = unresolvedPositions;
            }
        }
        drcObj.harness_hint =
            errs === 0 && compliance.compliant
                ? `DRC & DFM (${compliance.profile}) PASS (0 errors). Ready to export Gerbers, Drill, BOM, POS, and 3D STEP/GLB via ecad_export.`
                : `DRC/DFM (${compliance.profile}) BLOCKED: ${errs} error(s), ${compliance.unconnectedCount} unconnected item(s). Inspect via ecad_visualize(focus_violation="drc", violation_index=0) and fix via ecad_edit_pcb.`;
        return JSON.stringify(drcObj);
    } catch {
        return rawDrc;
    }
}

export function mergeDfmDesignRuleParams(
    action: string,
    rawParams: Record<string, any>
): { params: Record<string, any>; generatedDru?: string } {
    if (action !== 'set_design_rules' || !rawParams?.dfm_profile) {
        return { params: rawParams };
    }
    const profile = resolveDfmProfile(String(rawParams.dfm_profile));
    const dru = generateKicadDruRules(profile.name);
    return {
        params: {
            min_track_width_mm: profile.minTrackMm,
            track_width_mm: profile.minTrackMm,
            clearance_mm: profile.minClearanceMm,
            min_via_diameter_mm: profile.minViaDiameterMm,
            via_diameter_mm: profile.minViaDiameterMm,
            min_via_drill_mm: profile.minViaDrillMm,
            via_drill_mm: profile.minViaDrillMm,
            edge_inset_mm: profile.minEdgeClearanceMm,
            dru_content: dru,
            ...rawParams,
        },
        generatedDru: dru,
    };
}

export function checkPreSyncSchematicGate(input: {
    schPath?: string;
    cachedErc?: any;
    summaryRaw?: string;
}): string | null {
    let structuralHealth: any = null;
    if (input.summaryRaw && !input.summaryRaw.startsWith('Error')) {
        try {
            structuralHealth = JSON.parse(input.summaryRaw)?.health || null;
        } catch {}
    }

    let relevantErc: any = null;
    if (input.cachedErc) {
        const ercTarget = String(input.cachedErc.target_path || '').replace(/\\/g, '/').toLowerCase();
        const reqTarget = String(input.schPath || '').replace(/\\/g, '/').toLowerCase();
        const ercTail = ercTarget.split('/').slice(-2).join('/');
        const reqTail = reqTarget.split('/').slice(-2).join('/');
        if (
            !reqTarget ||
            !ercTarget ||
            ercTarget.endsWith(reqTarget) ||
            reqTarget.endsWith(ercTarget) ||
            (ercTail && ercTail === reqTail)
        ) {
            relevantErc = input.cachedErc;
        }
    }

    const decision = evaluateSchematicToPcbGate({
        ercReport: relevantErc,
        structuralHealth,
    });
    if (decision.allowed) return null;

    return JSON.stringify({
        success: false,
        blocked: true,
        error_code: 'BLOCKED_BY_SCHEMATIC_GATE',
        blockers: decision.blockers,
        warnings: decision.warnings,
        harness_hint: decision.hint,
    });
}

export function drcMatchesPcbPath(cachedDrc: any, pcbPath?: string): boolean {
    if (!cachedDrc) return false;
    const drcTarget = String(cachedDrc.target_path || '').replace(/\\/g, '/').toLowerCase();
    const reqTarget = String(pcbPath || '').replace(/\\/g, '/').toLowerCase();
    const drcTail = drcTarget.split('/').slice(-2).join('/');
    const reqTail = reqTarget.split('/').slice(-2).join('/');
    return (
        !reqTarget ||
        !drcTarget ||
        drcTarget.endsWith(reqTarget) ||
        reqTarget.endsWith(drcTarget) ||
        Boolean(drcTail && drcTail === reqTail)
    );
}

export function checkPreExportDrcGate(input: {
    target: string;
    pcbPath?: string;
    cachedDrc?: any;
}): string | null {
    const relevantDrc: any = drcMatchesPcbPath(input.cachedDrc, input.pcbPath) ? input.cachedDrc : null;

    const decision = evaluatePcbExportGate({
        target: input.target,
        drcReport: relevantDrc,
    });
    if (decision.allowed) return null;

    return JSON.stringify({
        success: false,
        blocked: true,
        error_code: 'BLOCKED_BY_DRC_GATE',
        blockers: decision.blockers,
        focus_target: resolveViolationFocusTarget(relevantDrc, 0),
        harness_hint: decision.hint,
    });
}

export function resolveVisualizeViolationContext(
    args: any,
    store?: { ercReport?: any; drcReport?: any }
): {
    focusTarget: ViolationFocusTarget | null;
    inferredTab?: 'schematic' | 'pcb_2d';
    inferredRef?: string;
    targetPosition?: [number, number, number];
} {
    const mode = args?.focus_violation ? String(args.focus_violation).toLowerCase().trim() : '';
    if (mode !== 'erc' && mode !== 'drc') {
        if (Array.isArray(args?.focus_coords) && args.focus_coords.length >= 2) {
            return {
                focusTarget: null,
                targetPosition: [Number(args.focus_coords[0]), Number(args.focus_coords[1]), 0],
            };
        }
        return { focusTarget: null };
    }

    const report =
        args?.report || (mode === 'drc' ? store?.drcReport : store?.ercReport) || null;
    const focus = resolveViolationFocusTarget(report, Number(args?.violation_index ?? 0));
    if (!focus) {
        return {
            focusTarget: null,
            inferredTab: mode === 'drc' ? 'pcb_2d' : 'schematic',
        };
    }

    return {
        focusTarget: focus,
        inferredTab: focus.kind === 'drc' ? 'pcb_2d' : 'schematic',
        inferredRef: focus.ref || undefined,
        targetPosition:
            focus.posX !== null && focus.posY !== null ? [focus.posX, focus.posY, 0] : undefined,
    };
}

export async function runPicoPostTurnAudits(
    touchedSchematics: string[],
    touchedPcbs: string[],
    handler: (toolName: string, args: any) => Promise<string>,
    flushRefresh: () => Promise<void>
): Promise<{ schematicSection: string | null; pcbSection: string | null }> {
    if (touchedSchematics.length === 0 && touchedPcbs.length === 0) {
        return { schematicSection: null, pcbSection: null };
    }
    await flushRefresh();

    const schLines: string[] = [];
    for (const file of touchedSchematics) {
        const rawErc = await handler('ecad_run_erc', { sch_path: file, level: 'summary' });
        if (!rawErc || rawErc.startsWith('Error') || rawErc.startsWith('MCP tool')) continue;
        const erc = JSON.parse(rawErc);
        const h = erc.structural_health;
        const errs = Number(erc.error_count || 0);
        const warns = Number(erc.warning_count || 0);
        const floating = Number(h?.floating_pins_count || 0);
        const dangling = Number(h?.dangling_wires_count || 0);
        const singleNet = Number(h?.single_pin_labels_count || 0);
        const unann = Array.isArray(h?.unannotated_refs) ? h.unannotated_refs.length : 0;
        const overlaps = Array.isArray(h?.overlapping_components) ? h.overlapping_components.length : 0;
        const fileName = file.split(/[\\/]/).pop() || file;

        if (errs === 0 && floating === 0 && dangling === 0 && singleNet === 0 && unann === 0 && overlaps === 0) {
            schLines.push(`- ${fileName}: PASS (0 ERC errors, ${warns} warnings, 0 overlaps, 0 floating pins, 0 dangling wires)`);
        } else {
            const issues: string[] = [];
            if (errs > 0) issues.push(`${errs} ERC errors`);
            if (overlaps > 0) issues.push(`${overlaps} component overlaps (${h.overlapping_components.slice(0, 4).join(', ')})`);
            if (floating > 0) issues.push(`${floating} floating pins (${(h.floating_pins || []).slice(0, 5).join(', ')})`);
            if (dangling > 0) issues.push(`${dangling} dangling wires`);
            if (singleNet > 0) issues.push(`${singleNet} single-pin labels (${(h.single_pin_labels || []).slice(0, 5).join(', ')})`);
            if (unann > 0) issues.push(`${unann} unannotated refs (${h.unannotated_refs.slice(0, 5).join(', ')})`);
            schLines.push(`- ${fileName}: ATTENTION — ${issues.join('; ')}`);
        }
    }

    const pcbLines: string[] = [];
    for (const pcb of touchedPcbs) {
        const rawDrc = await handler('ecad_run_drc', {
            pcb_path: pcb,
            schematic_parity: true,
            level: 'summary',
        });
        if (!rawDrc || rawDrc.startsWith('Error') || rawDrc.startsWith('MCP tool')) continue;
        const drc = JSON.parse(rawDrc);
        const errs = Number(drc.error_count || 0);
        const warns = Number(drc.warning_count || 0);
        const unconnected = Number(drc.dfm_compliance?.unconnectedCount || 0);
        const fileName = pcb.split(/[\\/]/).pop() || pcb;

        if (errs === 0 && unconnected === 0) {
            pcbLines.push(`- ${fileName}: PASS (0 DRC errors, 0 unconnected items, ${warns} warnings)`);
        } else {
            const topFocus = drc.focus_target
                ? ` [focus: ${drc.focus_target.ruleType} @ ${drc.focus_target.ref || `[${drc.focus_target.posX}, ${drc.focus_target.posY}]`}]`
                : '';
            pcbLines.push(`- ${fileName}: ATTENTION — ${errs} DRC errors, ${unconnected} unconnected items${topFocus}`);
        }
    }

    return {
        schematicSection: schLines.length > 0 ? `[System Schematic Audit]\n${schLines.join('\n')}` : null,
        pcbSection: pcbLines.length > 0 ? `[System PCB Audit]\n${pcbLines.join('\n')}` : null,
    };
}

/**
 * ecadBatchHelpers.ts — Batched execution helpers for `ecad_edit_pcb` (`action: "batch"`)
 * and `ecad_export` (`targets: [...]`).
 * Keeps `handlers/ecadTools.ts` modular and preserves all pre-sync/pre-export gates & DFM rules.
 */

import { isExplicitToolErrorText } from '../agents/core/ExecutionPolicyGuard';
import {
    checkPreExportDrcGate,
    checkPreSyncSchematicGate,
    drcMatchesPcbPath,
    mergeDfmDesignRuleParams,
} from './ecadHandlerHelpers';
import { isManufacturingExportTarget } from './ecadWorkflowGate';
import { recordPcbAction } from '../agents/specialists/pico/pcb/pcbStageGatekeeper';

type McpCaller = (toolName: string, args: Record<string, any>) => Promise<string>;
type RefreshScheduler = (filePath?: string, delayMs?: number) => Promise<void> | void;

async function readCachedEcadReports() {
    if (typeof window === 'undefined') return { ercReport: null, drcReport: null };
    try {
        const { useEcadStore } = await import('../../stores/ecadStore');
        const st = useEcadStore.getState();
        return { ercReport: st.ercReport, drcReport: st.drcReport };
    } catch {
        return { ercReport: null, drcReport: null };
    }
}

export async function runSinglePcbEditAction(
    pcbPath: string,
    action: string,
    rawParams: Record<string, any>,
    callKicadMcp: McpCaller,
    topLevelSchPath?: string
): Promise<{ ok: boolean; action: string; raw: string; parsed?: any }> {
    if (action === 'sync_from_schematic' && !rawParams.bypass_gate) {
        const { ercReport } = await readCachedEcadReports();
        const schPath = rawParams.sch_path || topLevelSchPath;
        const summaryRaw = schPath
            ? await callKicadMcp('kicad_get_schematic_summary', { file: schPath, level: 'summary' }).catch(() => '')
            : '';
        const blocked = checkPreSyncSchematicGate({ schPath, cachedErc: ercReport, summaryRaw });
        if (blocked) {
            return { ok: false, action, raw: blocked };
        }
    }

    const merged = mergeDfmDesignRuleParams(action, rawParams);
    const out = await callKicadMcp('kicad_pcb_edit', {
        pcb_path: pcbPath,
        action,
        params: merged.params,
    });
    recordPcbAction(pcbPath, action, out);

    if (isExplicitToolErrorText(out)) {
        return { ok: false, action, raw: out };
    }
    try {
        const parsed = JSON.parse(out);
        const enriched = merged.generatedDru ? { ...parsed, generated_dru_rules: merged.generatedDru } : parsed;
        const stepOk = enriched?.ok !== false && !enriched?.error;
        return { ok: stepOk, action, raw: JSON.stringify(enriched), parsed: enriched };
    } catch {
        return { ok: true, action, raw: out };
    }
}

export async function runBatchedPcbEdit(
    args: Record<string, any>,
    callKicadMcp: McpCaller,
    scheduleWorkspaceRefresh: RefreshScheduler
): Promise<string> {
    const pcbPath = args?.pcb_path;
    const steps: Array<{ action: string; params?: Record<string, any> }> = Array.isArray(args?.steps)
        ? args.steps
        : Array.isArray(args?.params?.steps)
          ? args.params.steps
          : [];
    if (!pcbPath) return 'Error: ecad_edit_pcb batch requires pcb_path.';
    if (steps.length < 1 || steps.length > 20) {
        return 'Error: ecad_edit_pcb action="batch" requires steps[] with 1..20 items.';
    }

    const stopOnError = args?.stop_on_error !== false;
    const results: Array<{ index: number; action: string; ok: boolean; result: any }> = [];
    let failed = 0;

    for (let i = 0; i < steps.length; i++) {
        const step = steps[i];
        const act = String(step?.action || '').trim();
        if (!act || act === 'batch') {
            failed += 1;
            results.push({ index: i, action: act || '(empty)', ok: false, result: 'Invalid nested or empty action.' });
            if (stopOnError) break;
            continue;
        }
        const { action: _stepAct, params: _nestedStepParams, ...flatStepParams } = (step || {}) as Record<string, any>;
        const stepParams = { ...flatStepParams, ...(_nestedStepParams || {}) };
        const res = await runSinglePcbEditAction(pcbPath, act, stepParams, callKicadMcp, args?.sch_path);
        results.push({
            index: i,
            action: act,
            ok: res.ok,
            result: res.parsed ?? res.raw,
        });
        if (!res.ok) {
            failed += 1;
            if (stopOnError) break;
        }
    }

    void scheduleWorkspaceRefresh(pcbPath, 350);
    return JSON.stringify({
        ok: failed === 0,
        action: 'batch',
        pcb_path: pcbPath,
        executed: results.length,
        total_requested: steps.length,
        failed,
        stopped_early: results.length < steps.length,
        steps: results,
    });
}

export async function runBatchedExport(
    args: Record<string, any>,
    callKicadMcp: McpCaller,
    ensureDrcReport?: (pcbPath?: string) => Promise<any>
): Promise<string> {
    const targets: string[] = Array.isArray(args?.targets)
        ? args.targets.map((t: any) => String(t || '').trim()).filter(Boolean)
        : [];
    if (targets.length < 1 || targets.length > 10) {
        return 'Error: ecad_export targets[] must contain 1..10 artifact targets.';
    }

    let { drcReport } = await readCachedEcadReports();
    const hasManufacturingTarget = targets.some((t) => isManufacturingExportTarget(t));
    if (!args?.bypass_gate && hasManufacturingTarget && !drcMatchesPcbPath(drcReport, args?.pcb_path) && ensureDrcReport) {
        drcReport = (await ensureDrcReport(args?.pcb_path)) ?? drcReport;
    }
    const exportsOut: Array<{ target: string; ok: boolean; result: any }> = [];
    let failed = 0;

    for (const target of targets) {
        if (!args?.bypass_gate) {
            const blocked = checkPreExportDrcGate({
                target,
                pcbPath: args?.pcb_path,
                cachedDrc: drcReport,
            });
            if (blocked) {
                failed += 1;
                exportsOut.push({ target, ok: false, result: blocked });
                continue;
            }
        }
        const inferredSch = args?.sch_path || args?.target_path || (
            typeof args?.pcb_path === 'string' && /\.kicad_pcb$/i.test(args.pcb_path)
                ? args.pcb_path.replace(/\.kicad_pcb$/i, '.kicad_sch')
                : undefined
        );
        const raw = await callKicadMcp('kicad_export_artifacts', {
            target,
            project_root: args?.project_root,
            sch_path: inferredSch,
            pcb_path: args?.pcb_path,
            output_dir: args?.output_dir,
            layers: args?.layers,
        });
        if (isExplicitToolErrorText(raw)) {
            failed += 1;
            exportsOut.push({ target, ok: false, result: raw });
            continue;
        }
        let parsed: any = raw;
        try {
            parsed = JSON.parse(raw);
        } catch {}
        exportsOut.push({ target, ok: parsed?.ok !== false, result: parsed });
        if (parsed?.ok === false) failed += 1;
    }

    return JSON.stringify({
        ok: failed === 0,
        exported_count: exportsOut.length - failed,
        failed,
        exports: exportsOut,
    });
}

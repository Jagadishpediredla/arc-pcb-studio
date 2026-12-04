/**
 * schematicToolExecutor.ts — Runtime Execution Handler for Level-3 Schematic Harness Tools:
 * - ecad_size_schematic_blocks
 * - ecad_verify_subcircuit_vectors
 * - ecad_lint_and_repair_schematic
 * Works inside Tauri WebView (via `read_file`/`write_file` invoke) and Node CLI/tests.
 * Strictly < 500 lines. Zero mocks.
 */

import { computeSchematicBlockLayout } from './blockSizingAndPowerEngine';
import { lintKicadSchematicSExpr, verifySubcircuitVectors } from './kicadSchSExprLinter';
import { autoRepairSchematicSExpr } from './autoRepairAndRsi';
import { researchSupportingComponents } from './companionResearchEngine';
import { calculatePowerEnvelopeSizing } from '../../../../../ecad/powerTransientSpec';

export const SCHEMATIC_HARNESS_TOOL_NAMES = new Set([
    'ecad_research_supporting_components',
    'ecad_size_schematic_blocks',
    'ecad_verify_subcircuit_vectors',
    'ecad_lint_and_repair_schematic',
]);

export function isSchematicHarnessTool(toolName: string): boolean {
    return SCHEMATIC_HARNESS_TOOL_NAMES.has(toolName);
}

function hasTauriRuntime(): boolean {
    return (
        typeof window !== 'undefined' &&
        Boolean((window as any).__TAURI_INTERNALS__?.invoke || (window as any).__TAURI__?.invoke)
    );
}

async function readTextAny(filePath: string): Promise<string> {
    if (hasTauriRuntime()) {
        const { invoke } = await import('@tauri-apps/api/core');
        return await invoke<string>('read_file', { path: filePath });
    }
    const fs = await import('fs');
    return fs.readFileSync(filePath, 'utf-8');
}

async function writeTextAny(filePath: string, content: string): Promise<void> {
    if (hasTauriRuntime()) {
        const { invoke } = await import('@tauri-apps/api/core');
        await invoke('write_file', { path: filePath, content });
        return;
    }
    const fs = await import('fs');
    fs.writeFileSync(filePath, content, 'utf-8');
}

function maybeComputePowerSizing(args: Record<string, any>) {
    const iRated = args?.i_rated_a ?? args?.iRatedA ?? args?.power_envelope?.i_rated_a;
    const vRail = args?.v_rail_v ?? args?.vRailV ?? args?.vcc_v ?? args?.power_envelope?.v_rail_v;
    if (typeof iRated === 'number' && iRated > 0 && typeof vRail === 'number' && vRail > 0) {
        return calculatePowerEnvelopeSizing({
            iRatedA: iRated,
            vRailV: vRail,
            loadStepMaxA: typeof args?.load_step_max_a === 'number' ? args.load_step_max_a : undefined,
            loadStepDtUs: typeof args?.load_step_dt_us === 'number' ? args.load_step_dt_us : undefined,
            responseWindowUs: typeof args?.response_window_us === 'number' ? args.response_window_us : undefined,
            maxDroopPct: typeof args?.max_droop_pct === 'number' ? args.max_droop_pct : undefined,
            copperOz: args?.copper_oz === 2 ? 2 : 1,
        });
    }
    return undefined;
}

export async function executeSchematicHarnessTool(
    toolName: string,
    args: Record<string, any>,
    resolvePathFn?: (p?: string) => string | undefined
): Promise<string> {
    if (toolName === 'ecad_research_supporting_components') {
        const rawSch = args?.sch_path || args?.file || args?.path;
        const schPath = rawSch ? (resolvePathFn ? resolvePathFn(rawSch) : rawSch) : undefined;
        const power_sizing = maybeComputePowerSizing(args || {});
        if (hasTauriRuntime()) {
            const { invoke } = await import('@tauri-apps/api/core');
            const rep = await invoke('ecad_research_supporting_components', {
                input: { ...(args || {}), sch_path: schPath },
            });
            return JSON.stringify(
                { ok: true, ...(rep as object), ...(power_sizing ? { power_sizing } : {}) },
                null,
                2
            );
        }
        const sexp = schPath ? await readTextAny(schPath) : undefined;
        const rep = researchSupportingComponents({ ...(args || {}), sch_path: schPath }, sexp);
        return JSON.stringify({ ok: true, ...rep, ...(power_sizing ? { power_sizing } : {}) }, null, 2);
    }

    if (toolName === 'ecad_size_schematic_blocks') {
        const rawBlocks = Array.isArray(args?.blocks) ? args.blocks : [];
        const blocks = rawBlocks.map((b: any) => ({
            id: String(b.id || 'BLK'),
            title: String(b.title || b.id || 'Functional Block'),
            role: b.role || 'mcu_core',
            icBodyWidthMm: b.ic_body_width_mm ?? b.icBodyWidthMm,
            icBodyHeightMm: b.ic_body_height_mm ?? b.icBodyHeightMm,
            leftPinCount: b.left_pin_count ?? b.leftPinCount,
            rightPinCount: b.right_pin_count ?? b.rightPinCount,
            topPinCount: b.top_pin_count ?? b.topPinCount,
            bottomPinCount: b.bottom_pin_count ?? b.bottomPinCount,
            passiveCount: b.passive_count ?? b.passiveCount,
            testPointCount: b.test_point_count ?? b.testPointCount,
        }));
        const res = computeSchematicBlockLayout({
            persona: args?.persona,
            lifecycle: args?.lifecycle,
            unconnectedPolicy: args?.unconnected_policy ?? args?.unconnectedPolicy,
            powerSourceEntry: args?.power_source_entry ?? args?.powerSourceEntry,
            paper: args?.paper === 'A4' ? 'A4' : 'A3',
            blocks,
        });
        return JSON.stringify({ ok: true, ...res }, null, 2);
    }

    const rawSch = args?.sch_path || args?.file || args?.path;
    let schPath = rawSch ? (resolvePathFn ? resolvePathFn(rawSch) : rawSch) : undefined;
    if ((!schPath || /kicad\.json$/i.test(schPath)) && typeof window !== 'undefined') {
        try {
            const { useEcadStore } = await import('../../../../../../stores/ecadStore');
            const rootSch = useEcadStore.getState().project?.root_sch_path;
            if (rootSch) schPath = rootSch;
        } catch {}
    }
    if (!schPath) {
        return `Error: ${toolName} requires 'sch_path' (path to .kicad_sch file).`;
    }

    const sexpText = await readTextAny(schPath);

    if (toolName === 'ecad_verify_subcircuit_vectors') {
        const audit = verifySubcircuitVectors(sexpText);
        return JSON.stringify({ ok: audit.passed, sch_path: schPath, ...audit }, null, 2);
    }

    if (toolName === 'ecad_lint_and_repair_schematic') {
        const policy = args?.unconnected_policy ?? args?.unconnectedPolicy ?? 'no_connect';
        const hasHierarchicalSheets = /\(sheet\s+/i.test(sexpText);
        let hierarchy_parity: any = null;
        if (hasHierarchicalSheets && hasTauriRuntime()) {
            try {
                const { invoke } = await import('@tauri-apps/api/core');
                hierarchy_parity = await invoke('ecad_audit_hierarchical_sheets', { file: schPath });
            } catch {}
        }

        if (args?.auto_repair) {
            const repaired = autoRepairSchematicSExpr(sexpText, { unconnectedPolicy: policy });
            if (repaired.accepted) {
                await writeTextAny(schPath, repaired.repairedSexpText);
            }
            let labels_optimized: any = null;
            if (hasTauriRuntime()) {
                try {
                    const { invoke } = await import('@tauri-apps/api/core');
                    labels_optimized = await invoke('ecad_optimize_schematic_labels', { file: schPath });
                } catch {}
            }
            const hierOk = hierarchy_parity ? Boolean(hierarchy_parity.ok) : true;
            return JSON.stringify(
                {
                    ok: repaired.afterReport.passed && hierOk,
                    sch_path: schPath,
                    auto_repair_accepted: repaired.accepted,
                    applied_fixes: repaired.appliedFixes,
                    compact_digest: repaired.compactDigest,
                    before_errors: repaired.beforeReport.errorCount,
                    after_errors: repaired.afterReport.errorCount,
                    after_warnings: repaired.afterReport.warningCount,
                    violations: repaired.afterReport.violations,
                    subcircuit_vectors: repaired.afterReport.subcircuitVectorAudit,
                    ...(labels_optimized ? { labels_optimized } : {}),
                    ...(hierarchy_parity ? { hierarchy_parity } : {}),
                },
                null,
                2
            );
        }
        const report = lintKicadSchematicSExpr(sexpText, { unconnectedPolicy: policy });
        const hierOk = hierarchy_parity ? Boolean(hierarchy_parity.ok) : true;
        return JSON.stringify(
            {
                ok: report.passed && hierOk,
                sch_path: schPath,
                ...report,
                ...(hierarchy_parity ? { hierarchy_parity } : {}),
            },
            null,
            2
        );
    }

    return `Error: Unknown schematic harness tool '${toolName}'.`;
}

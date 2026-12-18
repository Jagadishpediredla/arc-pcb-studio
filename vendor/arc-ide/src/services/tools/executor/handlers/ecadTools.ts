import { invoke } from '@tauri-apps/api/core';
import { mcpClientManager } from '../../../mcp/mcpClientManager';
import { isExplicitToolErrorText } from '../../../agents/core/ExecutionPolicyGuard';
import { mergeUnifiedPcbWithPath, mergeUnifiedSchematicWithPath } from '../../../ecad/unifiedValidation';
import {
    attachPowerEnvelopeToSummary,
    checkPreExportDrcGate,
    drcMatchesPcbPath,
    checkPreSyncSchematicGate,
    enrichDrcOutputWithDfm,
    mergeDfmDesignRuleParams,
    resolveVisualizeViolationContext,
} from '../../../ecad/ecadHandlerHelpers';
import {
    executeSchematicHarnessTool,
    isSchematicHarnessTool,
} from '../../../agents/specialists/pico/schematic/harness/schematicToolExecutor';
import {
    checkSchematicPlacementGuard,
    getSchematicWorkflowState,
    recordHierarchicalSheetsPlanned,
    recordHierarchyAudited,
    recordLabelsOptimized,
    recordSchematicBlockBuilt,
    recordSchematicErcResult,
    recordSchematicSheetCreated,
    recordSchematicSheetPlanned,
    recordSymbolVerified,
} from '../../../agents/specialists/pico/schematic/schematicStageGatekeeper';
import { recordPcbAction, recordPcbDrcResult, recordPcbNetParity } from '../../../agents/specialists/pico/pcb/pcbStageGatekeeper';
import {
    cachedEcadDependencyCheck,
    cachedEcadInspectSchematic,
    cachedEcadNetsRead,
    cachedKicadMcpRead,
    invalidateEcadProjectReadCache,
} from '../../../ecad/ecadToolCache';

const ECAD_TOOL_SET = new Set([
    'ecad_check_dependencies',
    'ecad_workspace_state',
    'ecad_open_project',
    'ecad_search_symbols',
    'ecad_get_symbol_info',
    'ecad_lookup_library',
    'ecad_verify_schematic_parts',
    'ecad_search_footprints',
    'ecad_get_summary',
    'ecad_run_erc',
    'ecad_run_drc',
    'ecad_create_schematic',
    'ecad_place_component',
    'ecad_edit_component',
    'ecad_connect_wire',
    'ecad_edit_pcb',
    'ecad_export',
    'ecad_mcp_call',
    'ecad_visualize',
    'snip_ui',
    'pico_switch_mode',
    'pico_load_skill',
    'ecad_calculate_power_envelope',
    'ecad_get_schematic_ast',
    'ecad_research_supporting_components',
    'ecad_size_schematic_blocks',
    'ecad_verify_subcircuit_vectors',
    'ecad_lint_and_repair_schematic',
    'ecad_audit_hierarchical_sheets',
    'ecad_snip_view',
    'ecad_nets',
    'ecad_optimize_schematic_labels',
    'ecad_edit_schematic_sexpr',
    'ecad_build_schematic_block',
    'ecad_apply_schematic_plan',
    'ecad_plan_hierarchical_sheets',
    'ecad_plan_schematic_sheet',
    'ecad_list_schematic_blocks',
    'ecad_manage_component',
    'ecad_manage_layout',
]);

export function canHandleEcadTool(toolName: string): boolean {
    return ECAD_TOOL_SET.has(toolName);
}

async function readSchematicBlockInventory(file: string) {
    const result = await invoke<{
        paper: string;
        available_blocks: Array<{ title: string; kind: string; bounds_mm: [number, number, number, number] }>;
    }>('ecad_inspect_snip_target', { file, block: null, componentRef: null, surroundingsMm: null });
    const tracked = getSchematicWorkflowState(file)?.allocatedBlocks ?? [];
    const blocks = result.available_blocks.map(block => {
        const known = tracked.find(entry => entry.title === block.title);
        return { id: known?.id ?? block.title, title: block.title, kind: block.kind, bbox: block.bounds_mm, built: known?.built };
    });
    return { file, paper: result.paper, unit: 'mm', count: blocks.length, blocks };
}

function hasTauri(): boolean {
    return (
        typeof window !== 'undefined' &&
        Boolean((window as any).__TAURI_INTERNALS__?.invoke || (window as any).__TAURI__?.invoke)
    );
}

function getActiveProjectPath(): string {
    if (typeof window !== 'undefined') {
        const ls = typeof localStorage !== 'undefined' ? localStorage : null;
        const p = (window as any).__arcEcadProjectRoot__ || (window as any).__arcActiveProjectPath__ ||
                  ls?.getItem('projectPath') ||
                  ls?.getItem('arc-active-project') ||
                  ls?.getItem('arc-project-path');
        if (p) return String(p).trim();
    }
    return '';
}

function resolveEcadPath(p?: string): string | undefined {
    if (!p || typeof p !== 'string') return p;
    // Normalize path separators to forward slash
    const norm = p.replace(/\\/g, '/');
    // If it is already an absolute path (e.g. C:/... or /...), clean duplicate project slugs if present
    if (/^([a-zA-Z]:\/|\/)/.test(norm)) {
        // Fix duplicated project folder: e.g. /esp_blink/esp_blink/ -> /esp_blink/
        return norm.replace(/(\/([^\/]+))\/\2\//g, '$1/');
    }
    const root = getActiveProjectPath();
    if (root) {
        const cleanRoot = root.replace(/\\/g, '/').replace(/\/+$/, '');
        let cleanRel = norm.replace(/^\/+/, '');
        const projectName = cleanRoot.split('/').pop();
        if (projectName && cleanRel.startsWith(projectName + '/')) {
            cleanRel = cleanRel.slice(projectName.length + 1);
        }
        if (cleanRel.startsWith('others/circuit/')) {
            cleanRel = cleanRel.slice('others/circuit/'.length);
        }
        return `${cleanRoot}/${cleanRel}`;
    }
    return norm;
}

async function getActiveEcadProjectPaths(): Promise<{ sch?: string; pcb?: string }> {
    if (typeof window === 'undefined') return {};
    try {
        const { useEcadStore } = await import('../../../../stores/ecadStore');
        const proj = useEcadStore.getState().project;
        return {
            sch: proj?.root_sch_path || undefined,
            pcb: proj?.pcb_path || undefined,
        };
    } catch {
        return {};
    }
}

async function callKicadMcp(toolName: string, args: Record<string, any>): Promise<string> {
    const cleanArgs: Record<string, any> = {};
    for (const [k, v] of Object.entries(args || {})) {
        if (v !== undefined) {
            if (['file', 'pcb_path', 'sch_path', 'file_path', 'project_root'].includes(k)) {
                cleanArgs[k] = resolveEcadPath(v);
            } else {
                cleanArgs[k] = v;
            }
        }
    }
    const invokeMcp = async (): Promise<string> => {
        if (typeof window !== 'undefined' && (window as any).__TAURI_INTERNALS__) {
            if (toolName === 'kicad_pcb_edit') {
                try {
                    const out = await invoke<any>('arc_pcb_edit_and_verify', {
                        pcbPath: cleanArgs.pcb_path || '',
                        action: String(cleanArgs.action || ''),
                        params: cleanArgs.params || {},
                    });
                    return typeof out === 'string' ? out : JSON.stringify(out);
                } catch (err: any) {
                    return `Error (${toolName}): ${typeof err === 'string' ? err : err?.message || JSON.stringify(err)}`;
                }
            }
            if (toolName === 'kicad_pcb_get_board_info') {
                try {
                    const out = await invoke<any>('arc_pcb_get_board_info', {
                        pcbPath: cleanArgs.pcb_path || '',
                    });
                    return typeof out === 'string' ? out : JSON.stringify(out);
                } catch (err: any) {
                    return `Error (${toolName}): ${typeof err === 'string' ? err : err?.message || JSON.stringify(err)}`;
                }
            }
            if (toolName === 'kicad_export_artifacts') {
                try {
                    const out = await invoke<any>('ecad_export_artifacts', {
                        args: cleanArgs,
                    });
                    return typeof out === 'string' ? out : JSON.stringify(out);
                } catch (err: any) {
                    return `Error (${toolName}): ${typeof err === 'string' ? err : err?.message || JSON.stringify(err)}`;
                }
            }
        }
        const res = await mcpClientManager.callTool('kicad', toolName, cleanArgs);
        if (res.isError) {
            return `Error (${toolName}): ${typeof res.content === 'string' ? res.content : JSON.stringify(res.content)}`;
        }
        return typeof res.content === 'string' ? res.content : JSON.stringify(res.content);
    };
    if (
        toolName === 'kicad_search_symbols' ||
        toolName === 'kicad_search_footprints' ||
        toolName === 'kicad_get_symbol_info' ||
        toolName === 'kicad_get_schematic_summary' ||
        toolName === 'kicad_list_nets'
    ) {
        return cachedKicadMcpRead(toolName, cleanArgs, invokeMcp);
    }
    const out = await invokeMcp();
    if (/^kicad_(?:create|plan|build|optimize|add|edit|connect|manage|pcb_edit)/.test(toolName)) {
        invalidateEcadProjectReadCache();
    }
    return out;
}

async function inspectNativeSchematic(file: string, level = 'summary', ref?: string, refs?: string[]) {
    const schPath = resolveEcadPath(file);
    const summary = await cachedEcadInspectSchematic(schPath, () =>
        invoke<{ components: Array<{ reference: string; pins: unknown[] }> }>(
            'ecad_inspect_schematic', { schPath },
        ),
    );
    const refSet = Array.isArray(refs) && refs.length > 0
        ? new Set(refs.map(r => String(r).trim().toLowerCase()).filter(Boolean))
        : ref
          ? new Set([ref.trim().toLowerCase()])
          : null;
    const components = refSet
        ? summary.components.filter(component => refSet.has(component.reference.toLowerCase()))
        : summary.components;
    return {
        ...summary,
        components: level === 'summary' && !refSet ? components.map(component => ({ ...component, pins: [] })) : components,
    };
}

function toRelName(root: string, full?: string | null): string | null {
    if (!full) return null;
    const normRoot = root.replace(/[\\/]+$/, '');
    if (full.startsWith(normRoot)) {
        return full.slice(normRoot.length).replace(/^[\\/]+/, '') || full;
    }
    return full.split(/[\\/]/).pop() || full;
}

function normalizeValidationForStore(raw: string, fallbackTarget: string) {
    const p = JSON.parse(raw);
    if (typeof p.error_count === 'number') return p;
    const violations: any[] = [];
    for (const e of p.error_details || []) {
        violations.push({
            severity: 'error',
            rule_type: e.rule || p.kind,
            description: e.desc || '',
            excluded: false,
            items: (e.items || []).map((s: string) => ({ description: s, pos_x: null, pos_y: null, uuid: null })),
        });
    }
    for (const w of p.warning_groups || []) {
        violations.push({
            severity: 'warning',
            rule_type: w.rule || p.kind,
            description: `${w.desc || ''} (x${w.count || 1})`,
            excluded: false,
            items: (w.samples || []).map((s: string) => ({ description: s, pos_x: null, pos_y: null, uuid: null })),
        });
    }
    return {
        kind: p.kind || 'erc',
        target_path: p.target || fallbackTarget,
        passed: Boolean(p.passed),
        error_count: Number(p.errors ?? 0),
        warning_count: Number(p.warnings ?? 0),
        exclusion_count: Number(p.exclusions ?? 0),
        violations,
        raw_report_path: '',
    };
}

/**
 * Coalesced non-blocking workspace refresh for bursts of AI schematic/PCB edits.
 * Prevents launching `kicad-cli` synchronously inside every mutating tool call.
 */
async function scheduleWorkspaceRefresh(filePath?: string, delayMs = 450) {
    invalidateEcadProjectReadCache();
    if (typeof window === 'undefined') return;
    try {
        const { useEcadStore } = await import('../../../../stores/ecadStore');
        const store = useEcadStore.getState();
        if (filePath && !store.project) {
            void store.openProject(filePath);
        } else if (store.project) {
            store.scheduleRefresh(delayMs);
        }
    } catch {
        // Ignore in headless environment
    }
}

export async function flushWorkspaceRefresh() {
    if (typeof window === 'undefined') return;
    try {
        const { useEcadStore } = await import('../../../../stores/ecadStore');
        const store = useEcadStore.getState();
        if (store.project) {
            await store.flushRefresh();
        }
    } catch {
        // Ignore in headless environment
    }
}

const MUTATING_ECAD_TOOLS = new Set([
    "ecad_create_schematic",
    "ecad_plan_schematic_sheet",
    "ecad_plan_hierarchical_sheets",
    "ecad_apply_schematic_plan",
    "ecad_build_schematic_block",
    "ecad_edit_schematic_sexpr",
    "ecad_optimize_schematic_labels",
    "ecad_place_component",
    "ecad_edit_component",
    "ecad_connect_wire",
    "ecad_edit_pcb",
    "ecad_manage_component",
    "ecad_manage_layout",
]);

function inferEcadChoreographyIntent(toolName: string, args: any) {
    const pcbActions = String(args?.action || "").toLowerCase();
    const isPcbTool =
        toolName === "ecad_edit_pcb" ||
        toolName === "ecad_manage_layout" ||
        (toolName === "ecad_manage_component" && Boolean(args?.pcb_path || pcbActions.includes("footprint")));
    if (isPcbTool) {
        const layerSweep = ["set_copper_layers", "pour_empty_space_gnd_flood", "fill_zones", "add_zone", "autoroute", "route_diff_pair", "chamfer_traces", "gloss_routes", "add_teardrops"].includes(pcbActions)
            ? ["F.Cu", "B.Cu"]
            : [];
        const refs = typeof args?.ref === "string"
            ? [args.ref]
            : typeof args?.params?.ref === "string"
              ? [args.params.ref]
              : [];
        return {
            scope: "pcb" as const,
            action: pcbActions || toolName,
            label: pcbActions ? `PCB · ${pcbActions.replace(/_/g, " ")}` : "Updating PCB layout",
            affectedRefs: refs,
            layerSweep,
        };
    }
    const refs = Array.isArray(args?.components)
        ? args.components.map((c: any) => String(c?.ref || "")).filter(Boolean)
        : typeof args?.ref === "string"
          ? [args.ref]
          : [];
    return {
        scope: "sch" as const,
        action: toolName,
        label: toolName === "ecad_connect_wire" ? "Connecting schematic nets" : "Arranging schematic blocks",
        affectedRefs: refs,
    };
}

export async function handleEcadTool(toolName: string, args: any): Promise<string> {
    let choreoMod: typeof import("../../../../stores/ecad/ecadChoreographyStore") | null = null;
    const isTracked = typeof window !== "undefined" && (MUTATING_ECAD_TOOLS.has(toolName) || toolName.startsWith("ecad_"));
    if (isTracked) {
        try {
            choreoMod = await import("../../../../stores/ecad/ecadChoreographyStore");
            choreoMod.useEcadChoreographyStore.getState().beginEcadToolRun();
            if (MUTATING_ECAD_TOOLS.has(toolName)) {
                await choreoMod.useEcadChoreographyStore.getState().capturePreMutationSnapshot({
                    pcbPath: resolveEcadPath(args?.pcb_path),
                    schPath: resolveEcadPath(args?.file || args?.sch_path),
                });
            }
        } catch {
            choreoMod = null;
        }
    }

    let result: string;
    try {
        result = await executeEcadToolInner(toolName, args);
    } finally {
        try {
            choreoMod?.useEcadChoreographyStore.getState().endEcadToolRun();
        } catch {}
    }

    if (choreoMod && MUTATING_ECAD_TOOLS.has(toolName) && result && !result.startsWith("Error")) {
        try {
            choreoMod.useEcadChoreographyStore.getState().recordMutationIntent(inferEcadChoreographyIntent(toolName, args));
        } catch {}
    }
    try {
        if (toolName !== 'pico_switch_mode' && toolName !== 'pico_load_skill') {
            const { syncPicoLifecycleFromTool } = await import(
                '../../../agents/specialists/pico/picoLifecycleTracker'
            );
            const { recordToolOutcomeToDesignMemory } = await import(
                '../../../agents/specialists/pico/picoDesignMemory'
            );
            const { getActiveProjectKey } = await import(
                '../../../agents/specialists/pico/picoLifecycleState'
            );
            syncPicoLifecycleFromTool(toolName, args || {}, result);
            recordToolOutcomeToDesignMemory(getActiveProjectKey(), toolName, args || {}, result);
        }
    } catch {
        // Never block tool output on lifecycle or memory tracking
    }
    return result;
}

async function executeEcadToolInner(toolName: string, args: any): Promise<string> {
    if (toolName === 'snip_ui') {
        const { runSnipUi } = await import('../mcp/uiNavCapture');
        return await runSnipUi(args || {});
    }

    if (toolName === 'pico_switch_mode') {
        const { handlePicoSwitchMode } = await import('../../../agents/specialists/pico/picoStageHandler');
        return handlePicoSwitchMode(args || {});
    }

    if (toolName === 'pico_load_skill') {
        const { handlePicoLoadSkill } = await import('../../../agents/specialists/pico/picoStageHandler');
        return handlePicoLoadSkill(args || {});
    }

    try {
        const { checkOperatingModePolicy } = await import('../../../agents/specialists/pico/picoDesignMemory');
        const { getActiveProjectKey } = await import('../../../agents/specialists/pico/picoLifecycleState');
        const denied = checkOperatingModePolicy(getActiveProjectKey(), toolName, args || {});
        if (denied) return denied;
    } catch {
        // Allow execution if policy module unavailable in minimal stub
    }

    if (toolName === 'ecad_calculate_power_envelope') {
        return attachPowerEnvelopeToSummary(
            JSON.stringify({ ok: true, mode: 'power_envelope_sizing' }),
            { power_envelope: args || {} }
        );
    }

    if (isSchematicHarnessTool(toolName)) {
        return await executeSchematicHarnessTool(toolName, args || {}, resolveEcadPath);
    }

    if (!hasTauri()) {
        return `Error: ${toolName} requires ARC IDE desktop runtime.`;
    }

    switch (toolName) {
        case 'ecad_check_dependencies': {
            const report: any = await cachedEcadDependencyCheck(
                () => invoke('ecad_check_dependencies'),
                Boolean(args?.force_refresh)
            );
            if (args?.level === 'full') return JSON.stringify(report);
            return JSON.stringify({
                ready: Boolean(report?.all_required_verified),
                kicad_version: report?.kicad?.version || null,
                cli: report?.kicad?.kicad_cli_path || null,
                python: report?.kicad?.python_path || null,
                symbols_dir: report?.kicad?.symbols_dir || null,
                footprints_dir: report?.kicad?.footprints_dir || null,
                mcp: report?.mcp_binary_path || null,
                missing_or_error: (report?.dependencies || [])
                    .filter((d: any) => d.status !== 'verified')
                    .map((d: any) => ({ id: d.id, status: d.status, details: d.details })),
            });
        }

        case 'ecad_workspace_state': {
            const { getLiveEcadWorkspaceState, switchEcadUiTab } = await import('../../../ecad/ecadProjectManager');
            const action = String(args?.action || 'get').trim().toLowerCase();
            if (action === 'switch_tab') {
                const tabRaw = String(args?.tab || '').trim().toLowerCase();
                const mappedTab =
                    tabRaw === 'pcb' || tabRaw === 'pcb_2d' ? 'pcb_2d'
                    : tabRaw === '3d' || tabRaw === 'pcb_3d' ? 'pcb_3d'
                    : 'schematic';
                const switched = await switchEcadUiTab(mappedTab, typeof args?.sheet_index === 'number' ? args.sheet_index : undefined);
                if (!switched.ok) return `Error: ${switched.error || 'Failed to switch Circuit tab'}`;
                return JSON.stringify(await getLiveEcadWorkspaceState(args?.directory));
            }
            return JSON.stringify(await getLiveEcadWorkspaceState(args?.directory));
        }

        case 'ecad_open_project': {
            invalidateEcadProjectReadCache();
            const rawInput = String(args?.path || args?.project_path || args?.file || '').trim();
            if (!rawInput) return 'Error: path is required.';
            const preferredTab =
                args?.preferred_tab === 'pcb_2d' || args?.preferred_tab === 'pcb_3d' || args?.preferred_tab === 'schematic'
                    ? args.preferred_tab
                    : undefined;
            const sheetIdx = typeof args?.sheet_index === 'number' ? args.sheet_index : undefined;

            if (typeof window !== 'undefined') {
                const { useEcadStore } = await import('../../../../stores/ecadStore');
                const { getDefaultCircuitProjectsRoot, openKicadProjectInUi } = await import('../../../ecad/ecadProjectManager');
                let targetPath = rawInput;
                const isAbs = /^([a-zA-Z]:[\\/]|\/)/.test(rawInput);
                if (!isAbs) {
                    const stemLower = rawInput.replace(/\.(kicad_pro|kicad_sch|kicad_pcb)$/i, '').toLowerCase();
                    const recents = useEcadStore.getState().recentFiles || [];
                    const recentMatch = recents.find((r) => {
                        const rStem = r.name.replace(/\.(kicad_pro|kicad_sch|kicad_pcb)$/i, '').toLowerCase();
                        return r.path.toLowerCase() === rawInput.toLowerCase() || rStem === stemLower;
                    });
                    if (recentMatch && (await invoke<boolean>('file_exists', { path: recentMatch.path }).catch(() => false))) {
                        targetPath = recentMatch.path;
                    } else {
                        const defaultDir = await getDefaultCircuitProjectsRoot();
                        const circuitCandidate = defaultDir ? `${defaultDir}/${rawInput}` : '';
                        if (circuitCandidate && (await invoke<boolean>('file_exists', { path: circuitCandidate }).catch(() => false))) {
                            targetPath = circuitCandidate;
                        } else {
                            targetPath = resolveEcadPath(rawInput) || rawInput;
                        }
                    }
                } else {
                    targetPath = resolveEcadPath(rawInput) || rawInput;
                }
                const opened = await openKicadProjectInUi(targetPath, { preferredTab, preferredSheetIndex: sheetIdx });
                if (!opened.ok || !opened.info) {
                    return `Error: ${opened.error || 'Failed opening project'}`;
                }
                const info = opened.info;
                if (args?.level === 'full') return JSON.stringify({ ...info, active_tab: opened.active_tab });
                const root = info.project_root || '';
                return JSON.stringify({
                    name: info.name,
                    project_root: root,
                    active_tab: opened.active_tab,
                    pro: toRelName(root, info.pro_path),
                    root_sch: toRelName(root, info.root_sch_path),
                    sheets: (info.sheets || []).map((s: string) => toRelName(root, s)),
                    pcb: toRelName(root, info.pcb_path),
                    layers_default: (info.pcb_layers || [])
                        .filter((l: any) => l.visible_default)
                        .map((l: any) => l.canonical_name),
                    layer_count: (info.pcb_layers || []).length,
                });
            }
            const info: any = await invoke('ecad_open_project', { path: resolveEcadPath(rawInput) || rawInput });
            if (args?.level === 'full') return JSON.stringify(info);
            const root = info.project_root || '';
            return JSON.stringify({
                name: info.name,
                project_root: root,
                pro: toRelName(root, info.pro_path),
                root_sch: toRelName(root, info.root_sch_path),
                sheets: (info.sheets || []).map((s: string) => toRelName(root, s)),
                pcb: toRelName(root, info.pcb_path),
                layers_default: (info.pcb_layers || []).filter((l: any) => l.visible_default).map((l: any) => l.canonical_name),
                layer_count: (info.pcb_layers || []).length,
            });
        }

        case 'ecad_search_symbols':
            return await callKicadMcp('kicad_search_symbols', {
                query: args?.query || '',
                category: args?.category,
                max_results: args?.max_results,
                level: args?.level,
            });

        case 'ecad_get_symbol_info':
        {
            const raw = await callKicadMcp('kicad_get_symbol_info', {
                lib_id: args?.lib_id || args?.symbol_id,
                level: args?.level,
            });
            if (isExplicitToolErrorText(raw)) return raw;
            const { raw_lib_symbols_entries, ...detail } = JSON.parse(raw);
            if (!detail.lib_id || !Array.isArray(detail.pins)) return 'Error: KiCad did not return valid symbol details.';
            recordSymbolVerified();
            return args?.level === 'full' ? raw : JSON.stringify(detail);
        }

        case 'ecad_lookup_library': {
            const { handleLookupLibrary } = await import('../../../ecad/schematicCompileHelper');
            return await handleLookupLibrary(args || {}, callKicadMcp);
        }

        case 'ecad_verify_schematic_parts': {
            const { handleVerifySchematicParts } = await import('../../../ecad/schematicCompileHelper');
            return await handleVerifySchematicParts(args || {}, callKicadMcp);
        }

        case 'ecad_search_footprints':
            return await callKicadMcp('kicad_search_footprints', {
                query: args?.query || '',
                max_results: args?.max_results,
                level: args?.level,
            });

        case 'ecad_get_schematic_ast': {
            const active = await getActiveEcadProjectPaths();
            const file = resolveEcadPath(args?.sch_path || args?.file) || active.sch;
            if (!file) return 'Error: sch_path or file is required (no active schematic open).';
            if (args?.include_nets === false) {
                return await callKicadMcp('kicad_get_schematic_summary', {
                    file,
                    level: 'full',
                    ref: args?.ref,
                });
            }
            const [summaryRaw, netsRaw] = await Promise.all([
                callKicadMcp('kicad_get_schematic_summary', {
                    file,
                    level: 'full',
                    ref: args?.ref,
                }),
                callKicadMcp('kicad_list_nets', { file }).catch(() => ''),
            ]);
            try {
                return JSON.stringify({
                    ok: true,
                    sch_path: file,
                    ast_summary: JSON.parse(summaryRaw),
                    nets: netsRaw ? JSON.parse(netsRaw) : null,
                });
            } catch {
                return summaryRaw;
            }
        }

        case 'ecad_get_summary': {
            let pcbPath = args?.pcb_path ?? (typeof args?.file === 'string' && /\.kicad_pcb$/i.test(args.file) ? args.file : undefined);
            if (!pcbPath && !args?.file && !args?.sch_path && typeof window !== 'undefined') {
                try {
                    const { useEcadStore } = await import('../../../../stores/ecadStore');
                    const st = useEcadStore.getState();
                    if ((st.activeTab === 'pcb_2d' || st.activeTab === 'pcb_3d') && st.project?.pcb_path) {
                        pcbPath = st.project.pcb_path;
                    }
                } catch {}
            }
            if (pcbPath) {
                const rawPcb = await callKicadMcp('kicad_pcb_get_board_info', { pcb_path: pcbPath });
                if (args?.level !== 'full' && rawPcb && !rawPcb.startsWith('Error')) {
                    try {
                        const parsed = JSON.parse(rawPcb);
                        const d = parsed?.data || parsed;
                        const fps = Array.isArray(d?.footprints) ? d.footprints : [];
                        const targetRefs = Array.isArray(args?.refs) && args.refs.length > 0
                            ? new Set(args.refs.map((r: any) => String(r || '').trim().toUpperCase()).filter(Boolean))
                            : args?.ref
                              ? new Set([String(args.ref).trim().toUpperCase()])
                              : null;
                        const compactFps = fps
                            .filter((f: any) => !targetRefs || targetRefs.has(String(f.reference || '').toUpperCase()))
                            .map((f: any) => ({
                                ref: f.reference,
                                val: f.value,
                                fp: f.footprint,
                                layer: f.layer,
                                xy: [f.x_mm, f.y_mm, f.rotation_deg],
                            }));
                        return attachPowerEnvelopeToSummary(
                            JSON.stringify({
                                pcb: (d?.pcb_path || pcbPath).split(/[\\/]/).pop(),
                                width_mm: d?.width_mm,
                                height_mm: d?.height_mm,
                                copper_layers: d?.copper_layers,
                                net_count: d?.net_count,
                                track_count: d?.track_count,
                                footprint_count: d?.footprint_count ?? fps.length,
                                footprints: targetRefs || compactFps.length <= 24 ? compactFps : compactFps.slice(0, 24),
                                footprints_truncated: !targetRefs && compactFps.length > 24 ? compactFps.length - 24 : 0,
                            }),
                            args
                        );
                    } catch {}
                }
                return rawPcb;
            }
            let schFile = args?.file || args?.sch_path;
            if (!schFile && !args?.power_envelope) {
                const active = await getActiveEcadProjectPaths();
                schFile = active.sch;
            }
            if (!schFile) {
                if (args?.power_envelope) {
                    return attachPowerEnvelopeToSummary(JSON.stringify({ mode: 'power_envelope_sizing' }), args);
                }
                return 'Error: file or pcb_path is required (no active schematic open).';
            }
            if (args?.include_nets) {
                const [summary, nets] = await Promise.all([
                    inspectNativeSchematic(schFile, args?.level, args?.ref, args?.refs),
                    callKicadMcp('kicad_list_nets', {
                        file: schFile,
                        level: args?.level || 'summary',
                    }),
                ]);
                return attachPowerEnvelopeToSummary(
                    JSON.stringify({ ...summary, netlist: JSON.parse(nets) }),
                    args
                );
            }
            const summary = await inspectNativeSchematic(schFile, args?.level, args?.ref, args?.refs);
            return attachPowerEnvelopeToSummary(JSON.stringify(summary), args);
        }

        case 'ecad_run_erc': {
            const active = await getActiveEcadProjectPaths();
            const schPath = resolveEcadPath(args?.sch_path || args?.file) || active.sch;
            if (!schPath) return 'Error: sch_path is required (no active schematic open).';
            let autoRepairReport: any = null;
            if (args?.auto_repair === true || args?.lint_and_repair === true) {
                try {
                    const repRaw = await executeSchematicHarnessTool(
                        'ecad_lint_and_repair_schematic',
                        { sch_path: schPath, auto_repair: true, unconnected_policy: args?.unconnected_policy },
                        resolveEcadPath
                    );
                    autoRepairReport = JSON.parse(repRaw);
                } catch {}
            }
            const [report, summary] = await Promise.all([
                invoke('ecad_run_erc', {
                    schPath,
                    projectRoot: resolveEcadPath(args?.project_root) || schPath.replace(/[\\/][^\\/]*$/, ''),
                }),
                inspectNativeSchematic(schPath).catch(() => null),
            ]);
            const out = JSON.stringify(report);
            const baseErc = normalizeValidationForStore(out, schPath);
            const unifiedErc = await mergeUnifiedSchematicWithPath(schPath, baseErc);
            const finalErc = unifiedErc?.report ?? baseErc;
            try {
                const { useEcadStore } = await import('../../../../stores/ecadStore');
                useEcadStore.setState({ ercReport: finalErc });
            } catch {}
            void flushWorkspaceRefresh();
            if (summary) {
                try {
                    const ercObj = { ...finalErc } as typeof finalErc & { structural_health?: unknown; harness_hint?: string };
                    const sumObj = summary as typeof summary & { health?: any };
                    if (sumObj?.health) {
                        ercObj.structural_health = sumObj.health;
                        const h = sumObj.health;
                        const issues: string[] = [];
                        if (Number(ercObj.error_count || 0) > 0) {
                            issues.push(`${ercObj.error_count} ERC error(s)`);
                        }
                        if (Array.isArray(h.overlapping_components) && h.overlapping_components.length > 0) {
                            issues.push(`component overlaps: ${h.overlapping_components.join(', ')}`);
                        }
                        if (Number(h.floating_pins_count || 0) > 0) {
                            issues.push(`${h.floating_pins_count} floating pin(s)`);
                        }
                        if (Number(h.dangling_wires_count || 0) > 0) {
                            issues.push(`${h.dangling_wires_count} dangling wire(s)`);
                        }
                        if (Number(h.single_pin_labels_count || 0) > 0) {
                            issues.push(`${h.single_pin_labels_count} single-pin net label(s)`);
                        }
                        if (Array.isArray(h.power_rail_shorts) && h.power_rail_shorts.length > 0) {
                            issues.push(...h.power_rail_shorts);
                        }
                        if (Array.isArray(h.safety_and_rail_errors) && h.safety_and_rail_errors.length > 0) {
                            issues.push(...h.safety_and_rail_errors);
                        }
                        ercObj.harness_hint =
                            issues.length === 0
                                ? 'ERC and structural checks passed.'
                                : `Resolve ${issues.join('; ')} before schematic sign-off.`;
                    }
                    recordSchematicErcResult(schPath, Boolean(finalErc.passed && finalErc.error_count === 0));
                    return JSON.stringify(autoRepairReport ? { ...ercObj, lint_and_repair: autoRepairReport } : ercObj);
                } catch {}
            }
            return JSON.stringify(autoRepairReport ? { ...finalErc, lint_and_repair: autoRepairReport } : finalErc);
        }

        case 'ecad_run_drc': {
            const active = await getActiveEcadProjectPaths();
            const rawPcb = args?.pcb_path || args?.file || active.pcb;
            const pcbPath = resolveEcadPath(rawPcb) || rawPcb;
            if (!pcbPath) return 'Error: pcb_path is required (no active PCB open).';
            const projRoot = resolveEcadPath(args?.project_root) || pcbPath.replace(/[\\/][^\\/]*$/, '');
            const parity = args?.schematic_parity ?? true;
            let out: string;
            try {
                const nativeDrc = await invoke('ecad_run_drc', {
                    pcbPath,
                    projectRoot: projRoot,
                    schematicParity: parity,
                });
                out = JSON.stringify(nativeDrc);
            } catch {
                out = await callKicadMcp('kicad_run_drc', {
                    pcb_path: pcbPath,
                    project_root: args?.project_root,
                    schematic_parity: parity,
                    level: args?.level || 'standard',
                });
            }
            const baseDrc = normalizeValidationForStore(out, pcbPath);
            const unifiedDrc = await mergeUnifiedPcbWithPath(pcbPath, baseDrc, args?.dfm_profile);
            const finalDrc = unifiedDrc?.report ?? baseDrc;
            try {
                const { useEcadStore } = await import('../../../../stores/ecadStore');
                useEcadStore.setState({ drcReport: finalDrc });
            } catch {}
            const unroutedCnt = typeof (finalDrc as any)?.unroutedNetsCount === 'number' ? (finalDrc as any).unroutedNetsCount : typeof (finalDrc as any)?.unconnected_count === 'number' ? (finalDrc as any).unconnected_count : undefined;
            recordPcbDrcResult(pcbPath, Boolean(finalDrc?.passed), Number(finalDrc?.error_count ?? 0), unroutedCnt);
            let autoNetParity: any = null;
            try {
                const { useEcadStore } = await import('../../../../stores/ecadStore');
                const activeProj = useEcadStore.getState().project;
                const normPath = (p?: string | null) => String(p || '').replace(/\\/g, '/').toLowerCase();
                const siblingSchFromPcb = pcbPath && /\.kicad_pcb$/i.test(pcbPath)
                    ? pcbPath.replace(/\.kicad_pcb$/i, '.kicad_sch')
                    : undefined;
                const matchesActivePcb = activeProj?.pcb_path && normPath(activeProj.pcb_path) === normPath(pcbPath);
                const rootSch = (matchesActivePcb ? activeProj?.root_sch_path : siblingSchFromPcb)
                    || siblingSchFromPcb
                    || activeProj?.root_sch_path;
                if (rootSch && pcbPath) {
                    const resolvedSch = resolveEcadPath(rootSch) || rootSch;
                    const resolvedPcb = resolveEcadPath(pcbPath) || pcbPath;
                    autoNetParity = await invoke('ecad_nets_query_or_edit', {
                        params: { action: 'verify_parity', sch_path: resolvedSch, pcb_path: resolvedPcb },
                    }).catch(async () => {
                        const rawPar = await callKicadMcp('kicad_nets', {
                            action: 'verify_parity', sch_path: resolvedSch, pcb_path: resolvedPcb,
                        });
                        return JSON.parse(rawPar);
                    });
                    if (autoNetParity && typeof autoNetParity.parity_passed === 'boolean') {
                        recordPcbNetParity(
                            pcbPath,
                            Boolean(autoNetParity.parity_passed),
                            Number(autoNetParity?.summary?.pin_mismatch_count ?? 0),
                            Number(autoNetParity?.summary?.unrouted_pcb_net_count ?? 0)
                        );
                    }
                }
            } catch {}
            void flushWorkspaceRefresh();
            const drcPayload = unifiedDrc ? finalDrc : (() => { try { return JSON.parse(out); } catch { return null; } })();
            const enrichedBase = drcPayload && autoNetParity
                ? JSON.stringify({ ...drcPayload, net_parity_auto_check: autoNetParity })
                : (unifiedDrc ? JSON.stringify(finalDrc) : out);
            return enrichDrcOutputWithDfm(enrichedBase, args?.dfm_profile);
        }

        case 'ecad_create_schematic': {
            const { createBlankKicadProject, sanitizeKicadProjectName } = await import('../../../ecad/ecadProjectManager');
            const rawTarget = args?.file_path || args?.file;
            const rawName = args?.project_name || args?.name;
            const isExplicitAbsTarget = Boolean(rawTarget && (/^[a-zA-Z]:[\/]/.test(String(rawTarget).trim()) || String(rawTarget).trim().startsWith('/')));
            const inferredName = rawName || (rawTarget ? sanitizeKicadProjectName(String(rawTarget).split(/[\/]/).pop() || '') : undefined);
            const resolvedFile = (!rawName && isExplicitAbsTarget) ? String(rawTarget).trim().replace(/\\/g, '/') : undefined;
            const result = await createBlankKicadProject({
                name: inferredName,
                directory: args?.directory,
                filePath: resolvedFile,
                paper: args?.paper === 'A4' ? 'A4' : 'A3',
                overwrite: args?.overwrite ?? true,
                createProject: args?.create_project ?? true,
                createPcb: args?.create_pcb !== false,
                boardWidthMm: args?.board_width_mm,
                boardHeightMm: args?.board_height_mm,
                openInEditor: true,
                preferredTab: 'schematic',
            });
            if (!result.ok) {
                return `Error: ${result.error || 'Failed creating KiCad project'}`;
            }
            recordSchematicSheetCreated(result.root_sch_path);
            if (!result.loaded_in_ui) {
                void scheduleWorkspaceRefresh(result.root_sch_path, 250);
            }
            return JSON.stringify({
                ok: true,
                name: result.name,
                project_root: result.project_root,
                project: result.pro_path,
                schematic: result.root_sch_path,
                pcb: result.pcb_path,
                kicad_json: result.kicad_json_path,
                active_tab: result.active_tab,
                loaded_in_ui: result.loaded_in_ui,
            });
        }
        case 'ecad_list_schematic_blocks': {
            const file = resolveEcadPath(args?.file || args?.sch_path);
            if (!file) return 'Error: file is required for ecad_list_schematic_blocks.';
            return JSON.stringify(await readSchematicBlockInventory(file));
        }
        case 'ecad_plan_schematic_sheet': {
            const file = resolveEcadPath(args?.file || args?.sch_path);
            if (!file) return 'Error: file is required for ecad_plan_schematic_sheet.';
            if (!Array.isArray(args?.blocks) || !args.blocks.length) {
                return 'Error: ecad_plan_schematic_sheet requires blocks: [{id, title, row?, weight?}].';
            }
            const blocks = args.blocks.map((block: any) => ({
                title: typeof (block?.title ?? block?.name) === 'string' ? (block.title ?? block.name).trim() : '',
                id: typeof block?.id === 'string' ? block.id.trim() : '',
                row: block?.row,
                weight: block?.weight ?? block?.width_weight,
            }));
            for (const [index, block] of blocks.entries()) {
                if (!block.title) return `Error: blocks[${index}].title must be a non-empty heading.`;
                if (!block.id) block.id = `block_${index + 1}`;
                if (block.row != null && ![1, 2, 3].includes(block.row)) {
                    return `Error: blocks[${index}].row must be 1, 2, or 3.`;
                }
                if (block.weight != null && (!Number.isFinite(block.weight) || block.weight <= 0)) {
                    return `Error: blocks[${index}].weight must be a finite positive number.`;
                }
            }
            if (new Set(blocks.map((block: { id: string }) => block.id)).size !== blocks.length) {
                return 'Error: block IDs must be unique.';
            }
            let res: any;
            try {
                res = await invoke('ecad_plan_schematic_sheet', {
                    file,
                    paper: args?.paper || 'A3',
                    title: args?.title || null,
                    blocks,
                });
            } catch (err) {
                const reason = String(err);
                if (!/command.*(?:not found|not registered|unknown)/i.test(reason)) {
                    return `Error: could not plan schematic sheet: ${reason}`;
                }
                const raw = await callKicadMcp('kicad_plan_schematic_sheet', {
                    file,
                    paper: args?.paper || 'A3',
                    title: args?.title,
                    blocks,
                });
                if (isExplicitToolErrorText(raw)) return raw;
                res = JSON.parse(raw);
            }
            if (!Array.isArray(res?.blocks) || res.blocks.length !== blocks.length) {
                return 'Error: schematic planner did not return all requested blocks. Inspect the sheet before retrying.';
            }
            recordSchematicSheetPlanned(file, res.blocks);
            void scheduleWorkspaceRefresh(file, 250);
            const inventory = res.blocks.map((b: any) => ({
                id: b.id, title: b.title, bbox: [b.x1, b.y1, b.x2, b.y2], row: b.row,
            }));
            return JSON.stringify({
                ...res,
                count: inventory.length,
                units: 'mm',
                layout_saved: true,
                blocks: args?.level === 'compact' ? inventory : res.blocks,
            });
        }
        case 'ecad_plan_hierarchical_sheets': {
            const file = resolveEcadPath(args?.file || args?.sch_path);
            if (!file) return 'Error: file is required for ecad_plan_hierarchical_sheets.';
            const sheets = Array.isArray(args?.sheets) ? args.sheets : [];
            let res: any;
            try {
                res = await invoke('ecad_plan_hierarchical_sheets', {
                    file,
                    paper: args?.paper || 'A3',
                    title: args?.title || null,
                    sheets,
                });
            } catch {
                const raw = await callKicadMcp('kicad_plan_hierarchical_sheets', {
                    file,
                    paper: args?.paper || 'A3',
                    title: args?.title,
                    sheets,
                });
                res = JSON.parse(raw);
            }
            recordHierarchicalSheetsPlanned(file, res?.sheets || sheets);
            void scheduleWorkspaceRefresh(file, 250);
            return JSON.stringify(res);
        }
        case 'ecad_apply_schematic_plan': {
            const { handleApplySchematicPlan } = await import('../../../ecad/schematicCompileHelper');
            return await handleApplySchematicPlan(args || {}, {
                resolveEcadPath,
                readSchematicBlockInventory,
                scheduleWorkspaceRefresh,
            });
        }
        case 'ecad_build_schematic_block': {
            const file = resolveEcadPath(args?.file || args?.sch_path);
            if (!file) return 'Error: file is required for ecad_build_schematic_block.';
            if (args?.rebuild === true || args?.replace === true) {
                return 'Error: The block builder adds new references only. Use component or net edit tools to modify a built block.';
            }
            const requested = String(args?.block_id ?? args?.title ?? '').trim().toLowerCase();
            const inventory = requested && !args?.bounds ? await readSchematicBlockInventory(file) : null;
            const frames = inventory?.blocks.filter(block => block.kind === 'section_block') ?? [];
            const matching = frames.filter(block => block.id.toLowerCase() === requested || block.title.toLowerCase() === requested);
            if (matching.length > 1) return 'Error: block ID or heading is ambiguous. Use a unique heading.';
            const knownBlock = matching[0];
            if (frames.length && !knownBlock) {
                return 'Error: block ID or heading does not match a saved frame. Use ecad_list_schematic_blocks and retry with a listed ID.';
            }
            const spec = {
                block_id: args?.block_id ?? null,
                title: knownBlock?.title ?? args?.title ?? null,
                bounds: args?.bounds ?? knownBlock?.bbox ?? null,
                components: Array.isArray(args?.components) ? args.components : [],
                unconnected_policy: args?.unconnected_policy ?? null,
                power_flag_nets: Array.isArray(args?.power_flag_nets) ? args.power_flag_nets : [],
                hierarchical_nets: Array.isArray(args?.hierarchical_nets) ? args.hierarchical_nets : [],
                notes: Array.isArray(args?.notes) ? args.notes : [],
            };
            let res: any;
            try {
                res = await invoke('ecad_build_schematic_block', { file, spec });
            } catch (err) {
                const reason = String(err);
                if (!/command.*(?:not found|not registered|unknown)/i.test(reason)) {
                    return `Error: could not build schematic block: ${reason}`;
                }
                const raw = await callKicadMcp('kicad_build_schematic_block', { file, ...spec });
                if (isExplicitToolErrorText(raw)) return raw;
                res = JSON.parse(raw);
            }
            if (res?.ok !== true || !Array.isArray(res.placed_refs) || !res.placed_refs.length) {
                return JSON.stringify({ ok: false, error: 'Block builder did not confirm placed references.', result: res });
            }
            if (inventory) recordSchematicSheetPlanned(file, frames);
            recordSchematicBlockBuilt(file, knownBlock?.id || args?.block_id || args?.title || res?.block_title,
                Array.isArray(res?.label_collision_refs) && res.label_collision_refs.length === 0);
            void scheduleWorkspaceRefresh(file, 300);
            return JSON.stringify(res);
        }
        case 'ecad_edit_schematic_sexpr': {
            const file = resolveEcadPath(args?.file);
            if (!file) return 'Error: file is required for ecad_edit_schematic_sexpr.';
            const mode = args.mode ?? 'preview';
            try {
                if (mode === 'inspect') {
                    return JSON.stringify(await invoke('ecad_edit_schematic_sexpr', {
                        file, mode, reference: args.ref,
                    }));
                }
                if (mode === 'revert') {
                    const reverted = await invoke('ecad_edit_schematic_sexpr', {
                        file, mode, undoToken: args.undo_token,
                    });
                    void scheduleWorkspaceRefresh(file, 250);
                    return JSON.stringify(reverted);
                }
                const preview = await invoke<{
                    revision: string; proposed_revision: string; source: string; draft: string;
                }>('ecad_edit_schematic_sexpr', { file, mode: 'preview', edits: args.edits });
                const { lintKicadSchematicSExpr } = await import('../../../agents/specialists/pico/schematic/harness/kicadSchSExprLinter');
                const baseline = lintKicadSchematicSExpr(preview.source);
                const candidate = lintKicadSchematicSExpr(preview.draft);
                const prior = new Map<string, number>();
                const key = (v: { ruleId: string; ref?: string; severity: string }) =>
                    JSON.stringify([v.ruleId, v.ref, v.severity]);
                for (const v of baseline.violations) prior.set(key(v), (prior.get(key(v)) ?? 0) + 1);
                const added = candidate.violations.filter(v => {
                    const count = prior.get(key(v)) ?? 0;
                    if (count === 0) return true;
                    prior.set(key(v), count - 1);
                    return false;
                });
                const blocking = added.filter(v => v.severity === 'ERROR' || v.ruleId === 'SCH_LINT_020');
                if (blocking.length || mode === 'preview') {
                    return JSON.stringify({
                        ok: blocking.length === 0,
                        mode: 'preview',
                        revision: preview.revision,
                        proposed_revision: preview.proposed_revision,
                        new_errors: blocking.length,
                        diagnostics: added.slice(0, 8),
                    });
                }
                if (mode !== 'apply') return 'Error: expected preview, apply, or revert.';
                const applied = await invoke('ecad_edit_schematic_sexpr', {
                    file, mode, edits: args.edits, expectedRevision: args.expected_revision,
                    proposedRevision: args.proposed_revision, allowNetChanges: args.allow_net_changes === true,
                });
                void scheduleWorkspaceRefresh(file, 250);
                return JSON.stringify(applied);
            } catch (error) {
                return `Error: ${String(error)}`;
            }
        }
        case 'ecad_optimize_schematic_labels': {
            const file = resolveEcadPath(args?.file || args?.sch_path);
            if (!file) return 'Error: file is required for ecad_optimize_schematic_labels.';
            let res: any;
            try {
                res = await invoke('ecad_optimize_schematic_labels', { file });
            } catch {
                const raw = await callKicadMcp('kicad_optimize_schematic_labels', { file });
                res = JSON.parse(raw);
            }
            recordLabelsOptimized(file, res?.residual_collisions === 0);
            void scheduleWorkspaceRefresh(file, 250);
            return JSON.stringify(res);
        }
        case 'ecad_audit_hierarchical_sheets': {
            const file = resolveEcadPath(args?.file || args?.sch_path);
            if (!file) return 'Error: file is required for ecad_audit_hierarchical_sheets.';
            let res: any;
            try {
                res = await invoke('ecad_audit_hierarchical_sheets', { file });
            } catch {
                const raw = await callKicadMcp('kicad_audit_hierarchical_sheets', { file });
                res = JSON.parse(raw);
            }
            recordHierarchyAudited(file, Boolean(res?.ok));
            return JSON.stringify(res);
        }

        case 'ecad_place_component': {
            const resolvedPlaceFile = resolveEcadPath(args?.file);
            const guard = checkSchematicPlacementGuard(resolvedPlaceFile || args?.file);
            const out = await callKicadMcp('kicad_add_component', {
                file: args?.file,
                lib_id: args?.lib_id,
                ref: args?.ref,
                value: args?.value,
                x: args?.x,
                y: args?.y,
                angle: args?.angle ?? 0,
                footprint: args?.footprint,
            });
            void scheduleWorkspaceRefresh(args?.file, 500);
            if (guard.shouldNudge && guard.guidance) {
                try {
                    const parsed = JSON.parse(out);
                    return JSON.stringify({ ...parsed, workflow_guidance: guard.guidance });
                } catch {
                    return `${out}\n${guard.guidance}`;
                }
            }
            return out;
        }

        case 'ecad_edit_component': {
            const out = await callKicadMcp('kicad_edit_component', {
                file: args?.file,
                ref: args?.ref,
                action: args?.action,
                x: args?.x,
                y: args?.y,
                angle: args?.angle,
                value: args?.value,
                footprint: args?.footprint,
                new_ref: args?.new_ref,
            });
            void scheduleWorkspaceRefresh(args?.file, 500);
            return out;
        }

        case 'ecad_connect_wire': {
            const items = Array.isArray(args?.connections) ? args.connections : [args];
            const results = [];
            for (const item of items) {
                const mode = item?.mode || 'pin_to_pin';
                const file = item?.file || args?.file;
                let singleOut: string;
                if (mode === 'pin_to_pin') {
                    singleOut = await callKicadMcp('kicad_connect_pins', {
                        file,
                        from_ref: item?.from_ref,
                        from_pin: item?.from_pin,
                        to_ref: item?.to_ref,
                        to_pin: item?.to_pin,
                        net_name: item?.net_name,
                    });
                } else if (mode === 'pin_to_net') {
                    singleOut = await callKicadMcp('kicad_connect_pin_to_net', {
                        file,
                        ref: item?.ref,
                        pin: item?.pin,
                        net_name: item?.net_name,
                        label_type: item?.label_type || 'local',
                    });
                } else {
                    singleOut = await callKicadMcp('kicad_manage_annotations_and_nc', {
                        file,
                        action: mode,
                        refs: item?.refs,
                        ref: item?.ref,
                        pin: item?.pin,
                        text: item?.text || item?.net_name,
                        label_type: item?.label_type || 'local',
                        x: item?.x,
                        y: item?.y,
                        x2: item?.x2,
                        y2: item?.y2,
                        angle: item?.angle,
                        size: item?.size,
                    });
                }
                results.push(singleOut);
            }
            void scheduleWorkspaceRefresh(args?.file || items[0]?.file, 500);
            return results.length === 1 ? results[0] : JSON.stringify({ count: results.length, success: true });
        }

        case 'ecad_edit_pcb': {
            if (args?.action === 'auto_layout') {
                if (typeof window === 'undefined') {
                    return 'Error: auto_layout requires Arc IDE Circuit UI runtime.';
                }
                const rawParams = args?.params || {};
                const { useEcadStore } = await import('../../../../stores/ecadStore');
                const { openKicadProjectInUi } = await import('../../../ecad/ecadProjectManager');
                const explicitSchPath = resolveEcadPath(rawParams.sch_path || args?.sch_path);
                const targetPath = explicitSchPath || resolveEcadPath(args?.pcb_path || rawParams.pcb_path);
                let store = useEcadStore.getState();
                if (targetPath && (!store.project || (
                    store.project.pcb_path?.replace(/\\/g, '/').toLowerCase() !== targetPath.replace(/\\/g, '/').toLowerCase()
                    && store.project.root_sch_path?.replace(/\\/g, '/').toLowerCase() !== targetPath.replace(/\\/g, '/').toLowerCase()
                ))) {
                    await openKicadProjectInUi(targetPath, { preferredTab: 'pcb_2d', silent: Boolean(args?.silent) });
                    store = useEcadStore.getState();
                }
                if (!store.project?.root_sch_path) {
                    return 'Error: No KiCad project open for auto_layout.';
                }
                const sideReq = rawParams.side_mode ?? args?.side_mode;
                if (sideReq === 'top_only' || sideReq === 'double_sided') {
                    store.setPcbPlacementSideMode(sideReq);
                }
                const densityReq = rawParams.density_mode ?? args?.density_mode;
                if (densityReq === 'compact' || densityReq === 'balanced' || densityReq === 'relaxed') {
                    store.setPcbPlacementDensityMode(densityReq);
                }
                const layersReq = String(rawParams.copper_layers_mode ?? rawParams.copper_layers ?? args?.copper_layers_mode ?? '').trim();
                if (layersReq === 'auto' || layersReq === '2' || layersReq === '4' || layersReq === '6') {
                    store.setPcbCopperLayersMode(layersReq);
                }
                const ok = await useEcadStore.getState().autoLayoutAndRoutePcb({
                    resyncSchematic: rawParams.resync_schematic ?? true,
                    incremental: Boolean(rawParams.incremental),
                });
                const next = useEcadStore.getState();
                const pcbOut = next.project?.pcb_path || targetPath || args?.pcb_path || null;
                if (pcbOut) {
                    recordPcbAction(pcbOut, 'auto_layout', JSON.stringify({ ok }));
                }
                if (!ok && next.lastError) {
                    return JSON.stringify({
                        ok: false,
                        action: 'auto_layout',
                        pcb_path: pcbOut,
                        error: next.lastError,
                        config: {
                            side_mode: next.pcbPlacementSideMode,
                            density_mode: next.pcbPlacementDensityMode,
                            copper_layers_mode: next.pcbCopperLayersMode,
                        },
                    });
                }
                const drc = next.drcReport;
                const drcErrs = Number(drc?.error_count ?? 0);
                const pcbJsonPath = pcbOut ? pcbOut.replace(/\.kicad_pcb$/i, '.pcb.json') : null;
                const unresolved = Array.isArray(drc?.violations)
                    ? drc.violations.filter((v: any) => !v?.excluded && v?.severity !== 'warning').slice(0, 12).map((v: any) => ({
                        rule: v?.rule_type,
                        desc: v?.description,
                        pos_mm: Array.isArray(v?.items) && typeof v.items[0]?.pos_x === 'number'
                            ? [v.items[0].pos_x, v.items[0].pos_y]
                            : null,
                    }))
                    : [];
                return JSON.stringify({
                    ok,
                    action: 'auto_layout',
                    pcb_path: pcbOut,
                    pcb_json_path: pcbJsonPath,
                    duration_sec: next.lastAutoLayoutDurationSec,
                    config: {
                        side_mode: next.pcbPlacementSideMode,
                        density_mode: next.pcbPlacementDensityMode,
                        copper_layers_mode: next.pcbCopperLayersMode,
                    },
                    board: next.lastAutoLayoutTimings ? {
                        width_mm: next.lastAutoLayoutTimings.boardWidthMm,
                        height_mm: next.lastAutoLayoutTimings.boardHeightMm,
                        copper_layers: next.lastAutoLayoutTimings.copperLayers,
                        parts: next.lastAutoLayoutTimings.partsCount,
                        nets: next.lastAutoLayoutTimings.netsCount,
                        total_ms: next.lastAutoLayoutTimings.totalMs,
                        placement_ms: next.lastAutoLayoutTimings.placementMs,
                        routing_ms: next.lastAutoLayoutTimings.routingMs,
                    } : null,
                    drc: drc ? {
                        passed: Boolean(drc.passed),
                        error_count: drcErrs,
                        warning_count: Number(drc.warning_count ?? 0),
                        unresolved_positions: unresolved,
                    } : null,
                    net_parity: next.netParityReport ? {
                        passed: Boolean(next.netParityReport.parity_passed),
                        summary: next.netParityReport.summary,
                    } : null,
                });
            }
            const READONLY_ACTIONS = new Set([
                'lint_board', 'evaluate_stage_gate', 'check_courtyards', 'get_stackup',
                'summarize_net_copper', 'summarize_vias', 'inspect_pcb_ast_context',
                'inspect_layer_items', 'semantic_verify_board', 'render_layer_snapshots',
                'get_ratsnest', 'query_traces', 'check_clearance', 'audit_evidence',
                'get_pcb_engines', 'decompile_pcb_json', 'lamina_check', 'lamina_review',
            ]);
            if (args?.action === 'batch' || (Array.isArray(args?.steps) && args.steps.length > 0)) {
                const { runBatchedPcbEdit } = await import('../../../ecad/ecadBatchHelpers');
                const batchOut = await runBatchedPcbEdit(args || {}, callKicadMcp, scheduleWorkspaceRefresh);
                if (!args?.silent && batchOut && !batchOut.startsWith('Error') && typeof window !== 'undefined') {
                    try {
                        const mod = await import('../../../../stores/ecad/ecadChoreographyStore');
                        const { useEcadStore } = await import('../../../../stores/ecadStore'); const curTab = useEcadStore.getState().activeTab; void mod.useEcadChoreographyStore.getState().selectTabForAgent(curTab === 'pcb_3d' ? 'pcb_3d' : 'pcb_2d');
                    } catch {}
                }
                return batchOut;
            }
            const { pcb_path: _pp, action: _act, params: _np, silent: _sl, steps: _st, stop_on_error: _soe, ...flatPcbArgs } = (args || {}) as Record<string, any>;
            const rawParams = { ...flatPcbArgs, ...(args?.params || {}) };
            if (args?.action === 'sync_from_schematic' && !rawParams.bypass_gate) {
                let cachedErc: any = null;
                if (typeof window !== 'undefined') {
                    try {
                        const { useEcadStore } = await import('../../../../stores/ecadStore');
                        cachedErc = useEcadStore.getState().ercReport;
                    } catch {}
                }
                const schPath = rawParams.sch_path || args?.sch_path;
                const summaryRaw = schPath
                    ? await callKicadMcp('kicad_get_schematic_summary', { file: schPath, level: 'summary' }).catch(() => '')
                    : '';
                const blocked = checkPreSyncSchematicGate({ schPath, cachedErc, summaryRaw });
                if (blocked) return blocked;
            }
            const enrichedParams = args?.action === 'sync_from_schematic'
                ? { use_kicad_json: true, replace_changed_footprints: true, ...rawParams }
                : rawParams;
            const merged = mergeDfmDesignRuleParams(args?.action, enrichedParams);
            const out = await callKicadMcp('kicad_pcb_edit', {
                pcb_path: args?.pcb_path,
                action: args?.action,
                params: merged.params,
            });
            const actStr = String(args?.action || '');
            recordPcbAction(args?.pcb_path, actStr, out);
            if (!READONLY_ACTIONS.has(actStr)) {
                void scheduleWorkspaceRefresh(args?.pcb_path, 150);
                if (!args?.silent && out && !out.startsWith('Error') && typeof window !== 'undefined') {
                    try {
                        const mod = await import('../../../../stores/ecad/ecadChoreographyStore');
                        const { useEcadStore } = await import('../../../../stores/ecadStore'); const curTab = useEcadStore.getState().activeTab; void mod.useEcadChoreographyStore.getState().selectTabForAgent(curTab === 'pcb_3d' ? 'pcb_3d' : 'pcb_2d');
                    } catch {}
                }
            }
            if (merged.generatedDru && out && !out.startsWith('Error')) {
                try {
                    return JSON.stringify({ ...JSON.parse(out), generated_dru_rules: merged.generatedDru });
                } catch {}
            }
            return out;
        }

        case 'ecad_export': {
            await flushWorkspaceRefresh();
            const ensureExportDrc = async (reqPcbPath?: string): Promise<any> => {
                const active = await getActiveEcadProjectPaths();
                const rawPcb = reqPcbPath || active.pcb;
                const pcbPath = resolveEcadPath(rawPcb) || rawPcb;
                if (!pcbPath) return null;
                const projRoot = resolveEcadPath(args?.project_root) || pcbPath.replace(/[\\/][^\\/]*$/, '');
                let out: string;
                try {
                    const nativeDrc = await invoke('ecad_run_drc', {
                        pcbPath,
                        projectRoot: projRoot,
                        schematicParity: true,
                    });
                    out = JSON.stringify(nativeDrc);
                } catch {
                    out = await callKicadMcp('kicad_run_drc', {
                        pcb_path: pcbPath,
                        project_root: args?.project_root,
                        schematic_parity: true,
                        level: 'standard',
                    });
                }
                const baseDrc = normalizeValidationForStore(out, pcbPath);
                const unifiedDrc = await mergeUnifiedPcbWithPath(pcbPath, baseDrc, args?.dfm_profile);
                const finalDrc = unifiedDrc?.report ?? baseDrc;
                try {
                    const { useEcadStore } = await import('../../../../stores/ecadStore');
                    useEcadStore.setState({ drcReport: finalDrc });
                } catch {}
                const unroutedCnt = typeof (finalDrc as any)?.unroutedNetsCount === 'number'
                    ? (finalDrc as any).unroutedNetsCount
                    : typeof (finalDrc as any)?.unconnected_count === 'number'
                        ? (finalDrc as any).unconnected_count
                        : undefined;
                recordPcbDrcResult(pcbPath, Boolean(finalDrc?.passed), Number(finalDrc?.error_count ?? 0), unroutedCnt);
                return finalDrc;
            };
            if (Array.isArray(args?.targets) && args.targets.length > 0) {
                const { runBatchedExport } = await import('../../../ecad/ecadBatchHelpers');
                return await runBatchedExport(args || {}, callKicadMcp, ensureExportDrc);
            }
            const exportTarget = String(args?.target || args?.format || '');
            if (!args?.bypass_gate) {
                const { isManufacturingExportTarget } = await import('../../../ecad/ecadWorkflowGate');
                let cachedDrc: any = null;
                if (typeof window !== 'undefined') {
                    try {
                        const { useEcadStore } = await import('../../../../stores/ecadStore');
                        cachedDrc = useEcadStore.getState().drcReport;
                    } catch {}
                }
                if (isManufacturingExportTarget(exportTarget) && !drcMatchesPcbPath(cachedDrc, args?.pcb_path)) {
                    cachedDrc = (await ensureExportDrc(args?.pcb_path)) ?? cachedDrc;
                }
                const blocked = checkPreExportDrcGate({
                    target: exportTarget,
                    pcbPath: args?.pcb_path,
                    cachedDrc,
                });
                if (blocked) return blocked;
            }
            const resolvedSchPath = args?.sch_path || args?.target_path || (
                typeof args?.pcb_path === 'string' && /\.kicad_pcb$/i.test(args.pcb_path)
                    ? args.pcb_path.replace(/\.kicad_pcb$/i, '.kicad_sch')
                    : undefined
            );
            return await callKicadMcp('kicad_export_artifacts', {
                target: args?.target || args?.format,
                project_root: args?.project_root,
                sch_path: resolvedSchPath,
                pcb_path: args?.pcb_path,
                output_dir: args?.output_dir,
                layers: args?.layers,
            });
        }

        case 'ecad_mcp_call':
            return await callKicadMcp(args?.tool_name, args?.arguments || {});

        case 'ecad_visualize': {
            if (typeof window === 'undefined') {
                const vCtx = resolveVisualizeViolationContext(args);
                return JSON.stringify({
                    success: true,
                    tab: args?.tab || vCtx.inferredTab || 'active',
                    ref: args?.ref || vCtx.inferredRef || null,
                    part: args?.part_number || args?.part || null,
                    net: args?.net || null,
                    focused_violation: vCtx.focusTarget || undefined,
                    target_position: vCtx.targetPosition || args?.target_position || undefined,
                    note: 'Headless environment acknowledged visualization command.'
                });
            }

            const { useEcadStore } = await import('../../../../stores/ecadStore');
            const {
                applyEcadCameraCommand,
                prepareEcadForCapture,
                resolveEcadPartMatches,
            } = await import('../../../../components/ecad/ecadCameraBridge');

            let store = useEcadStore.getState();
            const vCtx = resolveVisualizeViolationContext(args, {
                ercReport: store.ercReport,
                drcReport: store.drcReport,
            });

            // 1. Ensure ECAD/Circuit workspace is focused unless silent
            if (!args?.silent) {
                window.dispatchEvent(
                    new CustomEvent('app-ui-navigate', { detail: { view: 'circuit', mode: 'circuit' } })
                );
            }

            // 2. Determine requested tab
            const rawTab = args?.tab ? String(args.tab).toLowerCase().trim() : null;
            const hasLayerRequest = Boolean(
                args?.layer ||
                    args?.isolate_layer ||
                    (Array.isArray(args?.layers) && args.layers.length > 0) ||
                    args?.layer_mode ||
                    typeof args?.stack_3d === 'boolean'
            );
            const requestedTab: 'schematic' | 'pcb_2d' | 'pcb_3d' | undefined =
                rawTab === 'schematic' || rawTab === 'sch'
                    ? 'schematic'
                    : rawTab === 'pcb_2d' || rawTab === '2d' || rawTab === 'pcb'
                      ? 'pcb_2d'
                      : rawTab === 'pcb_3d' || rawTab === '3d' || rawTab === '3d_view'
                        ? 'pcb_3d'
                        : hasLayerRequest
                          ? 'pcb_2d'
                          : vCtx.inferredTab;

            // 3. Resolve net if user specified two connected parts: from_ref and to_ref
            let targetNet: string | null = args?.net ? String(args.net).trim() : null;
            if (!targetNet && args?.from_ref && args?.to_ref && store.netlist) {
                const r1 = String(args.from_ref).trim().toUpperCase();
                const r2 = String(args.to_ref).trim().toUpperCase();
                for (const n of store.netlist.nets || []) {
                    const refsInNet = new Set((n.nodes || []).map((nd) => nd.ref_des.toUpperCase()));
                    if (refsInNet.has(r1) && refsInNet.has(r2)) {
                        targetNet = n.name;
                        break;
                    }
                }
            }

            // 4. Merge explicit camera object + top-level camera fields
            const filePath = (args?.file || args?.project_path || '').trim();
            const explicitCam = (args?.camera && typeof args.camera === 'object') ? args.camera : undefined;
            const effectiveTargetPos = args?.target_position || vCtx.targetPosition;
            const effectiveZoom = typeof args?.zoom === 'number' ? args.zoom : vCtx.targetPosition ? 2.8 : undefined;
            const effectiveRef = args?.ref ?? vCtx.inferredRef;
            const hasCameraArgs = Boolean(
                explicitCam ||
                    effectiveTargetPos ||
                    typeof effectiveZoom === 'number' ||
                    args?.preset ||
                    typeof args?.azimuth_deg === 'number' ||
                    typeof args?.elevation_deg === 'number' ||
                    typeof args?.delta_azimuth_deg === 'number' ||
                    typeof args?.delta_elevation_deg === 'number' ||
                    args?.axis ||
                    args?.camera_position ||
                    args?.target_position ||
                    typeof args?.zoom === 'number' ||
                    typeof args?.distance === 'number' ||
                    typeof args?.surroundings === 'number' ||
                    args?.fit ||
                    typeof args?.flip === 'boolean' ||
                    typeof args?.rotate_deg === 'number' ||
                    typeof args?.spotlight === 'boolean' ||
                    typeof args?.dim_others === 'boolean'
            );

            if (requestedTab && !args?.silent) {
                store.setActiveTab(requestedTab);
            }

            const cameraCmd =
                hasCameraArgs || effectiveRef || args?.part || args?.part_number
                    ? {
                          preset: args?.preset,
                          azimuth_deg: args?.azimuth_deg,
                          elevation_deg: args?.elevation_deg,
                          delta_azimuth_deg: args?.delta_azimuth_deg,
                          delta_elevation_deg: args?.delta_elevation_deg,
                          axis: args?.axis,
                          camera_position: args?.camera_position,
                          target_position: effectiveTargetPos,
                          up: args?.up,
                          zoom: effectiveZoom,
                          distance: args?.distance,
                          surroundings: args?.surroundings,
                          fit: args?.fit,
                          flip: args?.flip,
                          rotate_deg: args?.rotate_deg,
                          spotlight: args?.spotlight,
                          dim_others: args?.dim_others,
                          animate: args?.animate ?? !args?.silent,
                          ...(explicitCam || {}),
                      }
                    : undefined;

            const prep = await prepareEcadForCapture({
                file: filePath || undefined,
                project_path: args?.project_path,
                tab: requestedTab,
                ref: effectiveRef,
                part: args?.part,
                part_number: args?.part_number,
                net: targetNet || undefined,
                xray: args?.xray,
                transparent: args?.transparent,
                show_parts: args?.show_parts,
                spotlight: args?.spotlight,
                dim_others: args?.dim_others,
                side: args?.side,
                layers: args?.layers,
                layer: args?.layer,
                isolate_layer: args?.isolate_layer,
                layer_mode: args?.layer_mode,
                shift_index: args?.shift_index,
                stack_3d: args?.stack_3d,
                surroundings: args?.surroundings,
                sheet_index: args?.sheet_index,
                camera: cameraCmd,
            });

            store = useEcadStore.getState();
            const finalTab = prep.tab;
            if (!args?.silent && store.activeTab !== finalTab) {
                store.setActiveTab(finalTab);
            }

            const targetRef = prep.resolvedRef;
            if (targetRef) {
                store.setInspectorTab('components');
            } else if (targetNet) {
                store.setInspectorTab('nets');
            }

            let camTelemetry = prep.telemetry;
            if (!camTelemetry) {
                const camRes = await applyEcadCameraCommand(finalTab, {
                    ref: targetRef,
                    surroundings: args?.surroundings,
                    animate: args?.animate ?? !args?.silent,
                });
                camTelemetry = camRes.telemetry;
            }

            const matches =
                prep.matches.length > 0
                    ? prep.matches
                    : resolveEcadPartMatches(
                          { ref: targetRef, part: args?.part_number || args?.part, side: args?.side },
                          store.project,
                          store.netlist
                      );

            const primaryMatch = matches[0];
            const compMeta = primaryMatch
                ? {
                      ref: primaryMatch.ref,
                      value: primaryMatch.value || null,
                      side: primaryMatch.side,
                      footprint: primaryMatch.footprint || null,
                      xy_mm: primaryMatch.xy_mm,
                      schematic_sheet: primaryMatch.sheet_name,
                  }
                : targetRef
                  ? { ref: targetRef }
                  : null;

            let netMeta: any = null;
            if (targetNet && store.netlist) {
                const n = (store.netlist.nets || []).find((item) => item.name === targetNet);
                if (n) {
                    netMeta = {
                        name: n.name,
                        node_count: n.nodes?.length || 0,
                        connected_pins: (n.nodes || []).slice(0, 10).map((nd) => `${nd.ref_des}.${nd.pin}`),
                    };
                }
            }

            const availableLayers = (store.project?.pcb_layers || []).map((l) => l.canonical_name);
            const visibleLayers =
                prep.matchedLayers && prep.matchedLayers.length > 0
                    ? prep.matchedLayers
                    : availableLayers.filter((name) => store.layerVisibility?.[name] !== false);

            // 5. Optional immediate visual capture (single shot or multi-angle) directly in ecad_visualize
            let captureExtra: Record<string, any> = {};
            const wantsCapture = Boolean(args?.capture) || (Array.isArray(args?.angles) && args.angles.length > 0);
            if (wantsCapture) {
                const { runSnipUi } = await import('../mcp/uiNavCapture');
                const snipRaw = await runSnipUi({
                    target: 'circuit',
                    file: filePath || undefined,
                    project_path: args?.project_path,
                    ecad_tab: finalTab,
                    part_ref: targetRef || undefined,
                    part: args?.part,
                    part_number: args?.part_number,
                    net: targetNet || undefined,
                    xray: args?.xray,
                    transparent: args?.transparent,
                    show_parts: args?.show_parts,
                    spotlight: args?.spotlight,
                    dim_others: args?.dim_others,
                    side: args?.side,
                    layers: args?.layers,
                    layer: args?.layer,
                    isolate_layer: args?.isolate_layer,
                    layer_mode: args?.layer_mode,
                    shift_index: args?.shift_index,
                    stack_3d: args?.stack_3d,
                    surroundings: args?.surroundings,
                    sheet_index: args?.sheet_index,
                    camera: cameraCmd,
                    angles: args?.angles,
                    quadrant: args?.quadrant,
                    rect: args?.rect,
                    max_width: args?.max_width,
                    format: args?.format,
                });
                try {
                    const snipParsed = JSON.parse(snipRaw);
                    if (snipParsed.__arc_tool_image__) captureExtra.__arc_tool_image__ = snipParsed.__arc_tool_image__;
                    if (snipParsed.__arc_tool_images__) captureExtra.__arc_tool_images__ = snipParsed.__arc_tool_images__;
                    if (snipParsed.captures) captureExtra.captures = snipParsed.captures;
                    if (snipParsed.size) captureExtra.capture_size = snipParsed.size;
                    if (snipParsed.background_capture !== undefined) captureExtra.background_capture = snipParsed.background_capture;
                    if (!snipParsed.ok && snipParsed.error) captureExtra.capture_error = snipParsed.error;
                } catch {}
            }

            return JSON.stringify({
                ...captureExtra,
                success: true,
                active_tab: finalTab,
                focused_component: compMeta,
                focused_violation: vCtx.focusTarget || undefined,
                matched_parts:
                    matches.length > 1 || (!targetRef && matches.length > 0)
                        ? matches.slice(0, 16).map((m) => ({
                              ref: m.ref,
                              value: m.value,
                              side: m.side,
                              footprint: m.footprint,
                          }))
                        : undefined,
                focused_net: netMeta,
                visual_modes:
                    finalTab === 'pcb_3d'
                        ? {
                              transparent: store.pcb3dXray,
                              spotlight: store.pcb3dDimOthers,
                              show_parts: store.pcb3dShowParts,
                          }
                        : finalTab === 'pcb_2d'
                          ? {
                                layer_mode: store.pcb2dLayerMode,
                                side_mode: store.pcb2dSideMode,
                                stack_3d: store.pcb2dStack3d,
                            }
                          : undefined,
                available_layers: availableLayers.length > 0 ? availableLayers : undefined,
                visible_layers: finalTab === 'pcb_2d' && visibleLayers.length > 0 ? visibleLayers : undefined,
                unknown_layers: prep.unknownLayers,
                camera: camTelemetry,
                message: `Navigated to ${finalTab}${targetRef ? `, focused ${targetRef}` : ''}${targetNet ? `, highlighted net ${targetNet}` : ''}${visibleLayers.length && hasLayerRequest ? `, layers=[${visibleLayers.join(', ')}]` : ''}.`,
            });
        }

        case 'ecad_nets': {
            let activeSch: string | undefined;
            let activePcb: string | undefined;
            try {
                const { useEcadStore } = await import('../../../../stores/ecadStore');
                const proj = useEcadStore.getState().project;
                activeSch = proj?.root_sch_path || undefined;
                activePcb = proj?.pcb_path || undefined;
            } catch {}
            const rawParams: Record<string, any> = { ...(args || {}) };
            const rawAct = String(rawParams.action || 'overview').trim().toLowerCase();
            if (rawAct === 'summary' || rawAct === 'list') {
                rawParams.action = 'overview';
            } else if (rawAct === 'unconnected') {
                rawParams.action = 'overview';
                rawParams.single_pin_only = true;
            } else if (rawAct === 'inspect') {
                rawParams.action = (rawParams.ref || rawParams.refs) ? 'component' : (rawParams.net_name || rawParams.point_mm) ? 'node' : 'overview';
            }
            const schResolved = resolveEcadPath(rawParams.sch_path || (rawParams.file?.endsWith('.kicad_sch') ? rawParams.file : undefined)) || activeSch;
            const pcbResolved = resolveEcadPath(rawParams.pcb_path || (rawParams.file?.endsWith('.kicad_pcb') ? rawParams.file : undefined)) || activePcb;
            if (schResolved) rawParams.sch_path = schResolved;
            if (pcbResolved && (rawParams.action === 'verify_parity' || rawParams.action === 'rename_net' || rawParams.action === 'batch' || rawParams.domain === 'pcb' || rawParams.pcb_path || (!schResolved && pcbResolved))) {
                rawParams.pcb_path = pcbResolved;
            }
            const isNetsWrite = ['connect', 'rename_net', 'disconnect', 'attach_power', 'batch'].includes(String(rawParams.action || ''));
            const executeNetsCall = async () => {
                try {
                    return await invoke('ecad_nets_query_or_edit', { params: rawParams });
                } catch (err) {
                    const reason = String(err);
                    if (!/command.*(?:not found|not registered|unknown)/i.test(reason)) {
                        return { __rawError: JSON.stringify({ ok: false, error: reason, action: rawParams.action }) };
                    }
                    const raw = await callKicadMcp('kicad_nets', rawParams);
                    try { return JSON.parse(raw); } catch { return { __rawString: raw }; }
                }
            };
            const res: any = isNetsWrite
                ? await executeNetsCall()
                : await cachedEcadNetsRead(rawParams, executeNetsCall);
            if (res?.__rawError) return res.__rawError;
            if (res?.__rawString !== undefined) return res.__rawString;
            if (isNetsWrite) {
                invalidateEcadProjectReadCache();
            }
            if (res?.action === 'verify_parity' && pcbResolved) {
                recordPcbNetParity(
                    pcbResolved,
                    Boolean(res.parity_passed),
                    Number(res?.summary?.pin_mismatch_count ?? 0),
                    Number(res?.summary?.unrouted_pcb_net_count ?? 0)
                );
            }
            if (['connect', 'rename_net', 'disconnect', 'attach_power', 'batch'].includes(String(res?.action || rawParams.action || ''))) {
                void scheduleWorkspaceRefresh(schResolved || pcbResolved, 250);
            }
            return JSON.stringify(res);
        }

        case 'ecad_manage_component':
        case 'ecad_manage_layout': {
            const { executeKicadJsonEcadTool } = await import('../kicadJsonEditHook');
            return await executeKicadJsonEcadTool(toolName, args || {}, resolveEcadPath, scheduleWorkspaceRefresh);
        }

        case 'ecad_snip_view': {
            const { runEcadSnipView } = await import('../../../ecad/ecadVisualSnip');
            return await runEcadSnipView(args || {}, resolveEcadPath);
        }
        case 'snip_ui': {
            const { runSnipUi } = await import('../mcp/uiNavCapture');
            return await runSnipUi(args || {});
        }

        default:
            return `Error: Unknown ECAD tool '${toolName}'`;
    }
}


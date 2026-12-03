/**
 * picoDesignMemory.ts — Persistent ECAD Design Memory, Lifeline & Default-Deny Mode Guard.
 *
 * Survives 200k context compactions, mode switches, and restarts by persisting compact
 * project-scoped invariants, ERC/DRC/Proof watermarks, failure lessons, active toolset groups,
 * and operating-mode permissions ('write' | 'readonly' | 'manufacturing').
 */

export type EcadOperatingMode = 'write' | 'readonly' | 'manufacturing';
export type EcadToolsetGroup = 'copper_census' | 'backannotate' | 'autoroute_selective' | 'proof_verify' | 'diff_pair_tune' | 'trace_edit' | 'layer_constraints';

export interface DesignFailureLesson {
    stage: string;
    code: string;
    summary: string;
    at: number;
}

export interface PersistedDesignMemory {
    projectKey: string;
    operatingMode: EcadOperatingMode;
    enabledToolsets: EcadToolsetGroup[];
    dfmProfile?: string;
    powerRails: string[];
    connectorEdges: string[];
    lockedRefs: string[];
    ercPassedAt?: number;
    drcPassedAt?: number;
    proofPassedAt?: number;
    proofTotalChecks?: number;
    lastBlockSnipTargets: Array<{ block_id: string; title: string; bounds_mm: [number, number, number, number] }>;
    boardSections?: Array<{ section_id: string; label: string; anchor_ref?: string; footprint_count: number; bounds_mm: [number, number, number, number] }>;
    failureLessons: DesignFailureLesson[];
    updatedAt: number;
}

const STORAGE_KEY_PREFIX = 'arc:ecad_design_memory:v1:';
const memoryCache = new Map<string, PersistedDesignMemory>();

function normKey(key?: string | null): string {
    return (key || '__default__').trim().replace(/\\/g, '/').toLowerCase() || '__default__';
}

function emptyMemory(projectKey: string): PersistedDesignMemory {
    return {
        projectKey,
        operatingMode: 'write',
        enabledToolsets: [],
        powerRails: [],
        connectorEdges: [],
        lockedRefs: [],
        lastBlockSnipTargets: [],
        failureLessons: [],
        updatedAt: Date.now(),
    };
}

export function getDesignMemory(projectKey?: string | null): PersistedDesignMemory {
    const key = normKey(projectKey);
    const cached = memoryCache.get(key);
    if (cached) return cached;
    if (typeof localStorage !== 'undefined') {
        try {
            const raw = localStorage.getItem(STORAGE_KEY_PREFIX + key);
            if (raw) {
                const parsed = JSON.parse(raw) as PersistedDesignMemory;
                if (parsed && typeof parsed === 'object') {
                    memoryCache.set(key, parsed);
                    return parsed;
                }
            }
        } catch {
            // Ignore malformed storage entries
        }
    }
    const fresh = emptyMemory(key);
    memoryCache.set(key, fresh);
    return fresh;
}

function saveDesignMemory(mem: PersistedDesignMemory): PersistedDesignMemory {
    mem.updatedAt = Date.now();
    memoryCache.set(mem.projectKey, mem);
    if (typeof localStorage !== 'undefined') {
        try {
            localStorage.setItem(STORAGE_KEY_PREFIX + mem.projectKey, JSON.stringify(mem));
        } catch {
            // Ignore storage quota errors
        }
    }
    return mem;
}

export function resetDesignMemoryForTests(projectKey?: string | null): void {
    if (projectKey) {
        const k = normKey(projectKey);
        memoryCache.delete(k);
        if (typeof localStorage !== 'undefined') {
            try { localStorage.removeItem(STORAGE_KEY_PREFIX + k); } catch {}
        }
    } else {
        memoryCache.clear();
    }
}

export function setOperatingMode(projectKey: string | null | undefined, mode: EcadOperatingMode): PersistedDesignMemory {
    const mem = getDesignMemory(projectKey);
    mem.operatingMode = mode;
    return saveDesignMemory(mem);
}

export function setToolsetGroups(
    projectKey: string | null | undefined,
    enable?: string[],
    disable?: string[]
): PersistedDesignMemory {
    const valid = new Set<EcadToolsetGroup>(['copper_census', 'backannotate', 'autoroute_selective', 'proof_verify', 'diff_pair_tune', 'trace_edit', 'layer_constraints']);
    const mem = getDesignMemory(projectKey);
    const cur = new Set<EcadToolsetGroup>(mem.enabledToolsets);
    for (const g of enable || []) {
        const clean = g.trim() as EcadToolsetGroup;
        if (valid.has(clean)) cur.add(clean);
    }
    for (const g of disable || []) {
        cur.delete(g.trim() as EcadToolsetGroup);
    }
    mem.enabledToolsets = Array.from(cur);
    return saveDesignMemory(mem);
}

const READONLY_PCB_ACTIONS = new Set([
    'lint_board',
    'evaluate_stage_gate',
    'check_courtyards',
    'get_stackup',
    'summarize_net_copper',
    'summarize_vias',
    'summarize_board_sections',
    'inspect_spatial_map',
    'inspect_pcb_ast_context',
    'inspect_layer_items',
    'semantic_verify_board',
    'render_layer_snapshots',
    'get_ratsnest',
    'query_traces',
    'check_clearance',
    'audit_evidence',
    'get_pcb_engines',
    'decompile_pcb_json',
    'lamina_check',
    'lamina_review',
]);

const READONLY_TOOLS = new Set([
    'ecad_check_dependencies',
    'ecad_open_project',
    'ecad_search_symbols',
    'ecad_get_symbol_info',
    'ecad_search_footprints',
    'ecad_lookup_library',
    'ecad_verify_schematic_parts',
    'ecad_get_summary',
    'ecad_calculate_power_envelope',
    'ecad_get_schematic_ast',
    'ecad_research_supporting_components',
    'ecad_size_schematic_blocks',
    'ecad_verify_subcircuit_vectors',
    'ecad_audit_hierarchical_sheets',
    'ecad_snip_view',
    'ecad_visualize',
    'snip_ui',
    'ecad_list_schematic_blocks',
    'pico_switch_mode',
    'pico_load_skill',
]);

const MANUFACTURING_EXTRA_TOOLS = new Set(['ecad_run_erc', 'ecad_run_drc', 'ecad_export']);

/** Default-deny permission gate verifying tool/action compatibility with active operating_mode. */
export function checkOperatingModePolicy(
    projectKey: string | null | undefined,
    toolName: string,
    args: Record<string, any> = {}
): string | null {
    const mode = getDesignMemory(projectKey).operatingMode;
    if (mode === 'write') return null;

    if (toolName === 'ecad_run_erc' || toolName === 'ecad_run_drc') {
        if (args?.auto_repair && mode === 'readonly') {
            return `Error [operating_mode=readonly]: ${toolName}({ auto_repair: true }) blocked in readonly audit mode. Run without auto_repair or call pico_switch_mode({ target_mode: "orchestrator", operating_mode: "write" }).`;
        }
        return null;
    }

    if (READONLY_TOOLS.has(toolName)) return null;

    if (mode === 'manufacturing' && MANUFACTURING_EXTRA_TOOLS.has(toolName)) return null;

    if (toolName === 'ecad_edit_pcb') {
        const act = String(args?.action || '').trim();
        if (READONLY_PCB_ACTIONS.has(act)) return null;
        if (mode === 'manufacturing' && act === 'export_fastfab_bundle') return null;
        return `Error [operating_mode=${mode}]: ecad_edit_pcb({ action: "${act}" }) mutates board geometry/copper and is denied. Unlock via pico_switch_mode({ target_mode: "pcb", operating_mode: "write" }).`;
    }

    if (toolName === 'ecad_manage_layout') {
        const act = String(args?.action || '').trim();
        if (act === 'inspect_layout' || act === 'list_structure') return null;
    }

    if (toolName === 'ecad_manage_component') {
        const act = String(args?.action || '').trim();
        if (act === 'fetch' || act === 'batch_fetch') return null;
    }

    if (toolName === 'ecad_nets' && String(args?.action || '') === 'list') return null;

    return `Error [operating_mode=${mode}]: Mutating tool '${toolName}' is denied in ${mode} mode. Switch explicitly via pico_switch_mode({ target_mode: "orchestrator", operating_mode: "write" }).`;
}

export function describeToolsetGroups(groups: EcadToolsetGroup[]): Record<string, string> {
    const docs: Record<EcadToolsetGroup, string> = {
        copper_census: 'ecad_edit_pcb({ action: "summarize_net_copper" | "summarize_vias" | "get_stackup" }) -> compact low-token copper/via/stackup inspection.',
        backannotate: 'ecad_edit_pcb({ action: "backannotate_footprints", params: { dry_run?: boolean } }) -> sync PCB footprint edits back into .kicad_sch + kicad.json.',
        autoroute_selective: 'ecad_edit_pcb({ action: "autoroute", params: { route_nets?: string[], exclude_nets?: string[] } }) -> route only chosen net domain with pre/post via integrity audit.',
        proof_verify: 'kicad.json "proof_tests": { expected_nets, isolated_net_pairs, voltage_dividers, required_decoupling, connectivity_paths } -> returns proof_report + block_snip_targets[].',
        diff_pair_tune: 'ecad_edit_pcb({ action: "route_diff_pair", params: { pos_net, neg_net, layer?, width_mm?, gap_mm?, max_skew_mm? } }) -> coupled pair router + serpentine skew tuning.',
        trace_edit: 'ecad_edit_pcb({ action: "query_traces" | "delete_traces" | "check_clearance" | "get_ratsnest" }) -> surgical trace inspection, rip-up, MST airwires, item clearance.',
        layer_constraints: 'ecad_edit_pcb({ action: "set_layer_constraints", params: { layer, min_track_width_mm?, min_clearance_mm?, min_via_diameter_mm? } }) -> validated per-layer .kicad_dru rules.',
    };
    const out: Record<string, string> = {};
    for (const g of groups) {
        if (docs[g]) out[g] = docs[g];
    }
    return out;
}

export function recordToolOutcomeToDesignMemory(
    projectKey: string | null | undefined,
    toolName: string,
    args: Record<string, any> = {},
    rawResult?: string
): void {
    const mem = getDesignMemory(projectKey);
    const trimmed = String(rawResult || '').trim();
    let parsed: Record<string, any> | null = null;
    if (trimmed.startsWith('{')) {
        try { parsed = JSON.parse(trimmed); } catch {}
    }

    if (toolName === 'ecad_edit_pcb' && args?.params?.dfm_profile) {
        mem.dfmProfile = String(args.params.dfm_profile);
    }

    if (toolName === 'ecad_run_erc' && parsed) {
        if (parsed.passed && (parsed.error_count ?? 0) === 0) {
            mem.ercPassedAt = Date.now();
        } else if ((parsed.error_count ?? 0) > 0) {
            pushFailureLesson(mem, 'schematic', 'ERC_FAIL', `${parsed.error_count} ERC error(s)`);
        }
    }

    if (toolName === 'ecad_run_drc' && parsed) {
        if (parsed.passed && (parsed.error_count ?? 0) === 0) {
            mem.drcPassedAt = Date.now();
        } else if ((parsed.error_count ?? 0) > 0) {
            pushFailureLesson(mem, 'pcb', 'DRC_FAIL', `${parsed.error_count} DRC error(s)`);
        }
    }

    if (parsed?.proof_report) {
        if (parsed.proof_report.passed) {
            mem.proofPassedAt = Date.now();
            mem.proofTotalChecks = parsed.proof_report.total_checks;
        } else {
            pushFailureLesson(mem, 'schematic', 'PROOF_FAIL', `${parsed.proof_report.failed_checks} proof assertion(s) failed`);
        }
    }

    if (Array.isArray(parsed?.block_snip_targets) && parsed.block_snip_targets.length > 0) {
        mem.lastBlockSnipTargets = parsed.block_snip_targets.slice(0, 12);
    }

    const rawSections = parsed?.sections || parsed?.data?.sections;
    if (Array.isArray(rawSections) && rawSections.length > 0) {
        mem.boardSections = rawSections.slice(0, 14).map((s: any) => ({
            section_id: String(s.section_id || ''),
            label: String(s.label || s.section_id || ''),
            anchor_ref: s.anchor_ref ? String(s.anchor_ref) : undefined,
            footprint_count: Number(s.footprint_count || 0),
            bounds_mm: Array.isArray(s.bounds_mm) && s.bounds_mm.length === 4 ? s.bounds_mm : [0, 0, 0, 0],
        }));
    }

    if (toolName === 'ecad_edit_pcb' && parsed?.ok === false && typeof parsed?.backprop_hint === 'string') {
        pushFailureLesson(mem, 'pcb', String(args?.action || 'pcb_edit').toUpperCase(), parsed.backprop_hint.slice(0, 140));
    }

    saveDesignMemory(mem);
}

function pushFailureLesson(mem: PersistedDesignMemory, stage: string, code: string, summary: string): void {
    const clean = summary.trim();
    if (!clean) return;
    if (mem.failureLessons[0]?.code === code && mem.failureLessons[0]?.summary === clean) return;
    mem.failureLessons.unshift({ stage, code, summary: clean, at: Date.now() });
    if (mem.failureLessons.length > 6) mem.failureLessons.length = 6;
}

export function formatCompactDesignMemoryBlock(projectKey?: string | null): string {
    const mem = getDesignMemory(projectKey);
    const toolsets = mem.enabledToolsets.length > 0 ? mem.enabledToolsets.join(', ') : 'default_core';
    const snipSummary = mem.lastBlockSnipTargets.length > 0
        ? mem.lastBlockSnipTargets.map((b) => `${b.title}:[${b.bounds_mm.map((v) => v.toFixed(1)).join(',')}]`).join(' | ')
        : 'none';
    const lessons = mem.failureLessons.length > 0
        ? mem.failureLessons.slice(0, 3).map((l) => `[${l.code}] ${l.summary}`).join(' ; ')
        : 'none';
    const pcbSecs = mem.boardSections && mem.boardSections.length > 0
        ? mem.boardSections.map((s) => `${s.section_id}(${s.footprint_count}p@[${s.bounds_mm.map((v) => v.toFixed(0)).join(',')}])`).join(' | ')
        : 'unset';
    return (
        `<ecad_design_memory>\n` +
        `  operating_mode: ${mem.operatingMode} | enabled_toolsets: [${toolsets}] | dfm_profile: ${mem.dfmProfile || 'unset'}\n` +
        `  gates_hash_timestamps: erc=${mem.ercPassedAt ? 'PASS' : 'pending'}, drc=${mem.drcPassedAt ? 'PASS' : 'pending'}, proof=${mem.proofPassedAt ? `PASS(${mem.proofTotalChecks || 0})` : 'none'}\n` +
        `  pcb_sections: ${pcbSecs}\n` +
        `  block_snip_targets: ${snipSummary}\n` +
        `  failure_lessons: ${lessons}\n` +
        `</ecad_design_memory>`
    );
}

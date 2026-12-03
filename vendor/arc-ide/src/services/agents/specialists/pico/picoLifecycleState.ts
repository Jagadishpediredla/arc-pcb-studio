/**
 * picoLifecycleState.ts — System-Authoritative + Agent-Coordinated Lifecycle State for PICO.
 *
 * Maintains crystal-clear mode (`orchestrator` | `schematic` | `pcb`) and stage (`1..5`)
 * state, project-scoped persistence, and compact `<pico_lifecycle>` System Context formatting.
 */

import { useEcadStore } from '../../../../stores/ecadStore';
import {
    PicoStageManager,
    PicoSubsystemMode,
    sharedPicoStageManager,
} from './picoStageManager';
import { getSchematicStage, listSchematicStages, SchematicStageId } from './schematic/schematicStages';
import { getPcbStage, listPcbStages, PcbStageId } from './pcb/pcbStages';
import { getSchematicWorkflowState } from './schematic/schematicStageGatekeeper';
import { getPcbBoardProgress } from './pcb/pcbStageGatekeeper';

export type PicoLifecycleStatus = 'idle' | 'in_progress' | 'blocked' | 'ready_to_advance' | 'complete';
export type PicoLifecycleSource = 'system' | 'agent' | 'user';

export interface PicoStageStepView {
    id: string;
    order: number;
    shortLabel: string;
    state: 'done' | 'active' | 'pending';
}

export interface PicoLifecycleState {
    mode: PicoSubsystemMode;
    stageId: string | null;
    stageOrder: number | null;
    stageShortLabel: string;
    status: PicoLifecycleStatus;
    source: PicoLifecycleSource;
    projectKey: string | null;
    nextStageId: string | null;
    progressSummary: string;
    reason: string | null;
    steps: PicoStageStepView[];
    updatedAt: number;
}

export const SCHEMATIC_SHORT_LABELS: Record<SchematicStageId, string> = {
    stage_1_ground_parts: 'Ground Parts & Sizing',
    stage_2_compile_schematic: 'Compile Schematic',
    stage_3_verify_erc: 'Lint, ERC & Visual',
};

export const PCB_SHORT_LABELS: Record<PcbStageId, string> = {
    stage_1_board_sync_dfm: 'Board & Netlist Sync',
    stage_2_floorplan_placement: 'Floorplan & Placement',
    stage_3_power_return_planes: 'Power & GND Planes',
    stage_4_signal_routing: 'Signal Routing',
    stage_5_verification_drc_export: '3D, DRC & Export',
};

const STORAGE_PREFIX = 'arc:pico_lifecycle:v1:';

export function normProjectKey(p?: string | null): string | null {
    const clean = (p || '').trim().replace(/\\/g, '/').toLowerCase();
    return clean || null;
}

export function getActiveProjectKey(): string | null {
    try {
        const proj = useEcadStore.getState().project;
        return normProjectKey(proj?.project_root || proj?.root_sch_path || proj?.pcb_path);
    } catch {
        return null;
    }
}

export function safeParseJson(raw?: string): Record<string, any> | null {
    if (!raw || typeof raw !== 'string') return null;
    const trimmed = raw.trim();
    if (!trimmed.startsWith('{')) return null;
    try {
        return JSON.parse(trimmed);
    } catch {
        return null;
    }
}

export function persistLifecycle(manager: PicoStageManager, projectKey: string | null): void {
    if (!projectKey || typeof sessionStorage === 'undefined') return;
    try {
        const meta = manager.getLifecycleMeta();
        sessionStorage.setItem(
            STORAGE_PREFIX + projectKey,
            JSON.stringify({
                mode: manager.getMode(),
                schStage: manager.getActiveSchematicStage(),
                pcbStage: manager.getActivePcbStage(),
                source: meta.source,
                reason: meta.reason,
                updatedAt: meta.updatedAt,
            })
        );
    } catch {
        // Ignore storage quota errors
    }
}

export function restoreLifecycleIfProjectChanged(
    manager: PicoStageManager,
    projectKey: string | null
): void {
    if (!projectKey) return;
    const meta = manager.getLifecycleMeta();
    if (meta.projectKey === projectKey) return;
    if (typeof sessionStorage !== 'undefined') {
        try {
            const raw = sessionStorage.getItem(STORAGE_PREFIX + projectKey);
            if (raw) {
                const saved = JSON.parse(raw);
                manager.applyLifecycleUpdate({
                    mode: saved.mode,
                    schematicStage: saved.schStage,
                    pcbStage: saved.pcbStage,
                    source: saved.source || 'system',
                    reason: saved.reason ?? 'restored project lifecycle',
                    projectKey,
                });
                return;
            }
        } catch {
            // Fall through to fresh project bind
        }
    }
    manager.applyLifecycleUpdate({
        projectKey,
        source: meta.source,
        reason: meta.reason,
    });
}

function buildSchematicSteps(activeStage: SchematicStageId, schPath?: string | null): PicoStageStepView[] {
    const wf = getSchematicWorkflowState(schPath);
    const activeOrder = getSchematicStage(activeStage)?.order ?? 1;
    const allBuilt = Boolean(wf && wf.allocatedBlocks.length > 0 && wf.allocatedBlocks.every((b) => b.built));
    return listSchematicStages().map((s) => {
        const order = s.order ?? 1;
        let done = false;
        if (s.id === 'stage_1_ground_parts') done = Boolean(wf && (wf.symbolsVerifiedCount > 0 || wf.sheetPlanned)) || activeOrder > 1;
        else if (s.id === 'stage_2_compile_schematic') done = allBuilt || activeOrder > 2;
        else if (s.id === 'stage_3_verify_erc') done = Boolean(wf?.ercPassed);
        return {
            id: s.id,
            order,
            shortLabel: SCHEMATIC_SHORT_LABELS[s.id],
            state: done && s.id !== activeStage ? 'done' : s.id === activeStage ? (done ? 'done' : 'active') : 'pending',
        };
    });
}

function buildPcbSteps(activeStage: PcbStageId, pcbPath?: string | null): PicoStageStepView[] {
    const rec = getPcbBoardProgress(pcbPath);
    const activeOrder = getPcbStage(activeStage)?.order ?? 1;
    return listPcbStages().map((s) => {
        const order = s.order;
        let done = false;
        if (s.id === 'stage_1_board_sync_dfm') done = Boolean(rec?.boardSynced) || activeOrder > 1;
        else if (s.id === 'stage_2_floorplan_placement') done = Boolean(rec?.autoPlaced && rec.outOfBoardCount === 0 && rec.courtyardClean) || activeOrder > 2;
        else if (s.id === 'stage_3_power_return_planes') done = Boolean(rec?.planesFilled) || activeOrder > 3;
        else if (s.id === 'stage_4_signal_routing') done = Boolean(rec?.routedAttempted && rec.unroutedCount === 0) || activeOrder > 4;
        else if (s.id === 'stage_5_verification_drc_export') done = Boolean(rec?.drcPassed && (rec.unroutedCount === 0 || rec.unroutedCount === null));
        return {
            id: s.id,
            order,
            shortLabel: PCB_SHORT_LABELS[s.id],
            state: done && s.id !== activeStage ? 'done' : s.id === activeStage ? (done ? 'done' : 'active') : 'pending',
        };
    });
}

/**
 * Computes the complete, always-fresh PICO lifecycle state snapshot.
 */
export function getPicoLifecycleState(manager: PicoStageManager = sharedPicoStageManager): PicoLifecycleState {
    let ecad: ReturnType<typeof useEcadStore.getState> | null = null;
    try {
        ecad = useEcadStore.getState();
    } catch {
        ecad = null;
    }
    const proj = ecad?.project ?? null;
    const projectKey = normProjectKey(proj?.project_root || proj?.root_sch_path || proj?.pcb_path) ?? manager.getLifecycleMeta().projectKey;
    const mode = manager.getMode();
    const meta = manager.getLifecycleMeta();
    const schematicPath = normProjectKey(proj?.root_sch_path);
    const hasCircuit = Boolean(ecad?.netlist?.components?.length || proj?.sch_symbols?.some(symbol => !symbol.reference.startsWith('#')));
    const erc = hasCircuit && schematicPath && normProjectKey(ecad?.ercReport?.target_path) === schematicPath
        ? ecad?.ercReport ?? null : null;
    const drc = ecad?.drcReport ?? null;
    const ercTag = !erc ? 'NOT_RUN' : erc.passed && erc.error_count === 0 ? 'PASS' : `FAIL(${erc.error_count})`;
    const drcTag = !drc ? 'NOT_RUN' : drc.passed && drc.error_count === 0 ? 'PASS' : `FAIL(${drc.error_count})`;

    if (mode === 'schematic') {
        const stageId = manager.getActiveSchematicStage();
        const def = getSchematicStage(stageId) ?? listSchematicStages()[0];
        const schPath = proj?.root_sch_path || manager.getLifecycleMeta().projectKey;
        const wf = getSchematicWorkflowState(schPath);
        const built = wf ? wf.allocatedBlocks.filter((b) => b.built).length : 0;
        const total = wf ? wf.allocatedBlocks.length : 0;
        const ercPassed = Boolean(hasCircuit && (wf?.ercPassed || (erc && erc.passed && erc.error_count === 0)));
        const ercFailed = Boolean(erc && (!erc.passed || erc.error_count > 0));

        let status: PicoLifecycleStatus = 'in_progress';
        if (stageId === 'stage_3_verify_erc' && ercPassed) {
            status = 'complete';
        } else if (stageId === 'stage_3_verify_erc' && ercFailed) {
            status = 'blocked';
        } else if (meta.blockedReason) {
            status = 'blocked';
        } else if (
            (stageId === 'stage_1_ground_parts' && Boolean(wf && (wf.symbolsVerifiedCount > 0 || wf.sheetPlanned))) ||
            (stageId === 'stage_2_compile_schematic' && total > 0 && built === total)
        ) {
            status = 'ready_to_advance';
        }

        const nextStageId =
            def.nextStage === 'pcb_stage_1' ? 'pcb:stage_1_board_sync_dfm' : def.nextStage ?? null;
        const parts: string[] = [];
        if (total > 0) parts.push(`blocks=${built}/${total}`);
        if (wf?.symbolsVerifiedCount) parts.push(`verified=${wf.symbolsVerifiedCount}`);
        parts.push(`erc=${ercTag}`);

        return {
            mode,
            stageId: def.id,
            stageOrder: def.order ?? 1,
            stageShortLabel: SCHEMATIC_SHORT_LABELS[def.id],
            status,
            source: meta.source,
            projectKey,
            nextStageId,
            progressSummary: parts.join(', '),
            reason: meta.blockedReason || meta.reason,
            steps: buildSchematicSteps(def.id, proj?.root_sch_path),
            updatedAt: meta.updatedAt,
        };
    }

    if (mode === 'pcb') {
        const stageId = manager.getActivePcbStage();
        const def = getPcbStage(stageId) ?? listPcbStages()[0];
        const pcbPath = proj?.pcb_path || manager.getLifecycleMeta().projectKey;
        const rec = getPcbBoardProgress(pcbPath);
        const drcPassed = Boolean(rec?.drcPassed || (drc && drc.passed && drc.error_count === 0));
        const drcFailed = Boolean(drc && (!drc.passed || drc.error_count > 0));

        let status: PicoLifecycleStatus = 'in_progress';
        if (stageId === 'stage_5_verification_drc_export' && drcPassed && (rec?.unroutedCount ?? 0) === 0) {
            status = 'complete';
        } else if (
            meta.blockedReason ||
            (stageId === 'stage_2_floorplan_placement' && rec && (rec.outOfBoardCount > 0 || rec.collisionCount > 0)) ||
            (stageId === 'stage_4_signal_routing' && rec && (rec.unroutedCount ?? 0) > 0) ||
            (stageId === 'stage_5_verification_drc_export' && drcFailed)
        ) {
            status = 'blocked';
        }

        const parts: string[] = [];
        if (rec) {
            if (rec.boardSynced) parts.push(`oob=${rec.outOfBoardCount}`);
            if (rec.unroutedCount !== null) parts.push(`unrouted=${rec.unroutedCount}`);
        }
        parts.push(`drc=${drcTag}`);

        return {
            mode,
            stageId: def.id,
            stageOrder: def.order,
            stageShortLabel: PCB_SHORT_LABELS[def.id],
            status,
            source: meta.source,
            projectKey,
            nextStageId: def.nextStage === 'complete' ? null : def.nextStage,
            progressSummary: parts.join(', '),
            reason: meta.blockedReason || rec?.backpropHint || meta.reason,
            steps: buildPcbSteps(def.id, pcbPath),
            updatedAt: meta.updatedAt,
        };
    }

    const wsTag = !proj ? 'empty' : proj.pcb_path ? 'sch+pcb' : 'sch_only';
    return {
        mode: 'orchestrator',
        stageId: null,
        stageOrder: null,
        stageShortLabel: 'Orchestrator',
        status: !proj ? 'idle' : ercTag === 'PASS' && (!proj.pcb_path || drcTag === 'PASS') ? 'complete' : 'in_progress',
        source: meta.source,
        projectKey,
        nextStageId: !proj || ercTag !== 'PASS' ? 'schematic:stage_1_ground_parts' : 'pcb:stage_1_board_sync_dfm',
        progressSummary: `workspace=${wsTag}, erc=${ercTag}, drc=${drcTag}`,
        reason: meta.reason,
        steps: [],
        updatedAt: meta.updatedAt,
    };
}

/**
 * Explicit mode/stage setter used by `pico_switch_mode` (agent) or UI selector (user).
 */
export function setPicoLifecycleManually(
    mode: PicoSubsystemMode,
    stageId?: string | null,
    source: PicoLifecycleSource = 'user',
    reason?: string | null,
    manager: PicoStageManager = sharedPicoStageManager
): PicoLifecycleState {
    const projectKey = getActiveProjectKey();
    const patch: Parameters<PicoStageManager['applyLifecycleUpdate']>[0] = {
        mode,
        source,
        reason: reason ?? `switched to ${mode}${stageId ? `:${stageId}` : ''}`,
        projectKey,
        blockedReason: null,
    };
    if (mode === 'schematic' && stageId) {
        const resolved = getSchematicStage(stageId);
        if (resolved) patch.schematicStage = resolved.id;
    } else if (mode === 'pcb' && stageId) {
        const resolved = getPcbStage(stageId as PcbStageId);
        if (resolved) patch.pcbStage = resolved.id;
    }
    manager.applyLifecycleUpdate(patch);
    persistLifecycle(manager, projectKey);
    return getPicoLifecycleState(manager);
}

/**
 * Compact `<pico_lifecycle>` block fed into `System Context:` on EVERY PICO turn.
 */
export function buildCompactPicoLifecycleBlock(manager: PicoStageManager = sharedPicoStageManager): string {
    const st = getPicoLifecycleState(manager);
    const totalStages = st.steps.length || (st.mode === 'schematic' ? 3 : 5);
    const stageStr = st.stageId
        ? `${st.stageOrder}/${totalStages} (${st.stageId} — ${st.stageShortLabel})`
        : 'none (Orchestrator)';
    const nextStr = st.nextStageId ?? 'complete';
    return [
        '<pico_lifecycle>',
        `mode: ${st.mode} | stage: ${stageStr}`,
        `status: ${st.status} | tracked_by: ${st.source} | progress: ${st.progressSummary}`,
        `next: ${nextStr} | change: pico_switch_mode({ target_mode, stage })`,
        '</pico_lifecycle>',
    ].join('\n');
}

/**
 * Single-line append-only delta emitted mid-turn when a tool advances mode/stage.
 */
export function formatPicoLifecycleTransitionNote(
    prev: PicoLifecycleState,
    next: PicoLifecycleState
): string | null {
    if (
        prev.mode === next.mode &&
        prev.stageId === next.stageId &&
        prev.status === next.status &&
        prev.progressSummary === next.progressSummary
    ) {
        return null;
    }
    const totalStages = next.steps.length || (next.mode === 'schematic' ? 3 : 5);
    const stagePart = next.stageId ? `${next.stageOrder}/${totalStages} (${next.stageId})` : 'none';
    const reasonPart = next.reason ? ` | note=${next.reason}` : '';
    return `[PICO_LIFECYCLE] mode=${next.mode} | stage=${stagePart} | status=${next.status} | progress=${next.progressSummary} | next=${next.nextStageId ?? 'complete'}${reasonPart}`;
}

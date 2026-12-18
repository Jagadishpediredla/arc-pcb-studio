import type { EcadActiveTab, EcadProjectInfo, EcadStoreState } from './ecadTypes';

const ALL_ECAD_TABS: EcadActiveTab[] = ['schematic', 'pcb_3d', 'pcb_2d'];

export function isEcadTabRenderReady(
    tab: EcadActiveTab,
    state: Pick<EcadStoreState, 'schematicSvgs' | 'pcb2dResult' | 'pcb3dGlbPath'>
): boolean {
    if (tab === 'schematic') return state.schematicSvgs.length > 0;
    if (tab === 'pcb_2d') return Boolean(state.pcb2dResult);
    return Boolean(state.pcb3dGlbPath);
}

export function isEcadTabSupportedByProject(
    tab: EcadActiveTab,
    project: Pick<EcadProjectInfo, 'root_sch_path' | 'pcb_path'> | null | undefined
): boolean {
    if (!project) return false;
    if (tab === 'schematic') return Boolean(project.root_sch_path);
    return Boolean(project.pcb_path);
}

/**
 * Returns the remaining ECAD sub-tabs in priority order after the active tab.
 * Active tab is always omitted; unsupported or already-rendered tabs are skipped.
 */
export function getRemainingEcadTabsToWarm(
    project: EcadProjectInfo | null | undefined,
    activeTab: EcadActiveTab,
    state: Pick<EcadStoreState, 'schematicSvgs' | 'pcb2dResult' | 'pcb3dGlbPath' | 'netlist'>
): EcadActiveTab[] {
    if (!project) return [];
    const schHasComps =
        (project.sch_symbols || []).some((sym) => sym.reference && !sym.reference.startsWith('#')) ||
        (state.netlist?.components || []).some((c) => c.reference && !c.reference.startsWith('#'));
    const pcbUnsynced = Boolean(project.root_sch_path && schHasComps && (project.pcb_footprints?.length || 0) === 0);
    // Order main 3D tab before 2D PCB tab to match workspace tab hierarchy
    const ordered = ALL_ECAD_TABS.filter((tab) => tab !== activeTab);
    return ordered.filter((tab) => {
        if (pcbUnsynced && (tab === 'pcb_2d' || tab === 'pcb_3d')) return false;
        return isEcadTabSupportedByProject(tab, project) && !isEcadTabRenderReady(tab, state);
    });
}

export interface EcadPrewarmContext {
    projectRoot: string;
    activeTab: EcadActiveTab;
    isStillValid: () => boolean;
    getState: () => EcadStoreState;
    delayMs?: number;
}

const activeTimers = new Map<string, ReturnType<typeof setTimeout>>();

export function cancelEcadBackgroundPrewarm(projectRoot?: string): void {
    if (projectRoot) {
        const t = activeTimers.get(projectRoot);
        if (t) {
            clearTimeout(t);
            activeTimers.delete(projectRoot);
        }
        return;
    }
    for (const timer of activeTimers.values()) {
        clearTimeout(timer);
    }
    activeTimers.clear();
}

import { isTauriRuntime } from '../../services/ipc/tauriClient';

const prewarmInFlight = new Map<string, Promise<void>>();

export function runEcadTabPrewarm(
    getState: () => EcadStoreState,
    tab: EcadActiveTab
): Promise<void> {
    const state = getState();
    const proj = state.project;
    if (!proj || !isTauriRuntime() || isEcadTabRenderReady(tab, state)) {
        return Promise.resolve();
    }
    const key = `${proj.project_root}::${tab}`;
    const existing = prewarmInFlight.get(key);
    if (existing) return existing;

    const run = (async () => {
        if (tab === 'schematic' && proj.root_sch_path) {
            await getState().renderSchematic(false, { background: true });
        } else if (tab === 'pcb_2d' && proj.pcb_path) {
            await getState().renderPcb2d(false, { background: true });
        } else if (tab === 'pcb_3d' && proj.pcb_path) {
            await getState().renderPcb3d(false, { background: true });
        }
    })().finally(() => {
        prewarmInFlight.delete(key);
    });

    prewarmInFlight.set(key, run);
    return run;
}

/**
 * Schedules a non-blocking sequential background pre-render for the remaining
 * 2 ECAD viewport sub-tabs after the active tab completes initial render.
 */
export function scheduleEcadBackgroundPrewarm(ctx: EcadPrewarmContext): void {
    cancelEcadBackgroundPrewarm(ctx.projectRoot);

    const delay = ctx.delayMs ?? 160;
    const timer = setTimeout(() => {
        activeTimers.delete(ctx.projectRoot);
        void (async () => {
            if (!ctx.isStillValid()) return;
            const initialState = ctx.getState();
            const remaining = getRemainingEcadTabsToWarm(
                initialState.project,
                ctx.activeTab,
                initialState
            );
            for (const tab of remaining) {
                if (!ctx.isStillValid()) return;
                const st = ctx.getState();
                if (isEcadTabRenderReady(tab, st)) continue;
                try {
                    await st.prewarmTab(tab);
                } catch {
                    // Background warmup failure stays silent so active tab is undisturbed
                }
            }
        })();
    }, delay);

    activeTimers.set(ctx.projectRoot, timer);
}

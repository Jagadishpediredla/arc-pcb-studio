import { create } from 'zustand';
import { isTauriRuntime, tauriInvoke } from '../../services/ipc/tauriClient';
import type { EcadProjectInfo } from './ecadTypes';
import { toFootprintPoseSnapshots } from './pcbSexpDiff';
import {
    buildPcbChoreographyTimelines,
    type ChoreographySpeed,
    type LayerShiftTimeline,
    type PcbPlacementTimeline,
    type PcbRoutingTimeline,
    type PendingMutationIntent,
    type PreMutationSnapshot,
    type SchematicBlockRef,
    type SchematicRevealTimeline,
} from './ecadChoreographyBuilders';

export * from './ecadChoreographyBuilders';

export interface ReplayableChoreographyPayload {
    schematic: Omit<SchematicRevealTimeline, 'id' | 'startedAtMs' | 'active' | 'userCameraCancelled'> | null;
    placement: Omit<PcbPlacementTimeline, 'id' | 'startedAtMs' | 'active' | 'userCameraCancelled'> | null;
    routing: Omit<PcbRoutingTimeline, 'id' | 'startedAtMs' | 'active' | 'userCameraCancelled'> | null;
}

interface EcadChoreographyStoreState {
    enabled: boolean;
    speedMultiplier: ChoreographySpeed;
    autoFollowCamera: boolean;
    manualTabOverride: boolean;
    activeSessionId: string | null;
    avoidedSessionIds: Record<string, boolean>;
    sessionHasEcadActivity: Record<string, boolean>;
    activeToolRunCount: number;
    schematicReveal: SchematicRevealTimeline | null;
    pcbPlacement: PcbPlacementTimeline | null;
    pcbRouting: PcbRoutingTimeline | null;
    layerShift: LayerShiftTimeline | null;
    lastReplayPayload: ReplayableChoreographyPayload | null;

    setEnabled: (enabled: boolean) => void;
    setSpeedMultiplier: (speed: ChoreographySpeed) => void;
    setAutoFollowCamera: (follow: boolean) => void;
    setManualTabOverride: (override: boolean) => void;
    selectTabForAgent: (tab: 'schematic' | 'pcb_2d' | 'pcb_3d') => Promise<void>;
    setActiveSessionId: (sessionId?: string | null) => void;
    beginEcadToolRun: () => void;
    endEcadToolRun: () => void;
    toggleAvoidSession: (sessionId?: string | null) => void;
    isSessionAvoided: (sessionId?: string | null) => boolean;
    capturePreMutationSnapshot: (opts?: { pcbPath?: string | null; schPath?: string | null; force?: boolean }) => Promise<void>;
    recordMutationIntent: (intent: {
        scope: 'sch' | 'pcb' | 'both';
        action: string;
        label?: string;
        affectedRefs?: string[];
        layerSweep?: string[];
    }) => void;
    commitRefreshChoreography: (params: {
        project: EcadProjectInfo | null;
        pcbText?: string | null;
        schText?: string | null;
        blocks?: SchematicBlockRef[];
    }) => void;
    triggerLayerShiftSweep: (layers: string[], label?: string) => void;
    completeTimeline: (kind: 'schematic' | 'placement' | 'routing' | 'layerShift', id?: number) => void;
    cancelCameraFollow: (kind?: 'schematic' | 'pcb') => void;
    skipAll: () => void;
    snapForSnip: () => void;
    reanchorStartTimes: (kind?: 'schematic' | 'pcb') => void;
    replayLast: () => void;
    hasPendingIntent: () => boolean;
    getActiveDynamic3dRefs: () => ReadonlySet<string>;
}

const ENABLED_STORAGE_KEY = 'arc-ecad-choreography-enabled';
const SPEED_STORAGE_KEY = 'arc-ecad-choreography-speed';
const EMPTY_REF_SET: ReadonlySet<string> = new Set();
const DEFAULT_SESSION_KEY = '__default_session__';

function sessionKey(sessionId?: string | null): string {
    return sessionId && sessionId.trim() ? sessionId.trim() : DEFAULT_SESSION_KEY;
}

function readInitialEnabled(): boolean {
    if (typeof window === 'undefined') return true;
    try {
        const saved = localStorage.getItem(ENABLED_STORAGE_KEY);
        if (saved === 'off' || saved === 'false') return false;
        if (saved === 'on' || saved === 'true') return true;
        if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return false;
    } catch {}
    return true;
}

function readInitialSpeed(): ChoreographySpeed {
    if (typeof window === 'undefined') return 1;
    try {
        const val = Number(localStorage.getItem(SPEED_STORAGE_KEY));
        if (val === 0.75 || val === 1 || val === 1.5 || val === 2) return val;
    } catch {}
    return 1;
}

let seqId = 1;
let preSnapshot: PreMutationSnapshot | null = null;
let pendingIntent: PendingMutationIntent | null = null;

function nowMs(): number {
    return typeof performance !== 'undefined' ? performance.now() : Date.now();
}

export const useEcadChoreographyStore = create<EcadChoreographyStoreState>((set, get) => ({
    enabled: readInitialEnabled(),
    speedMultiplier: readInitialSpeed(),
    autoFollowCamera: true,
    manualTabOverride: false,
    activeSessionId: null,
    avoidedSessionIds: {},
    sessionHasEcadActivity: {},
    activeToolRunCount: 0,
    schematicReveal: null,
    pcbPlacement: null,
    pcbRouting: null,
    layerShift: null,
    lastReplayPayload: null,

    setEnabled: (enabled) => {
        try {
            localStorage.setItem(ENABLED_STORAGE_KEY, enabled ? 'on' : 'off');
        } catch {}
        set(enabled ? { enabled: true } : { enabled: false, schematicReveal: null, pcbPlacement: null, pcbRouting: null, layerShift: null });
    },

    setSpeedMultiplier: (speedMultiplier) => {
        try {
            localStorage.setItem(SPEED_STORAGE_KEY, String(speedMultiplier));
        } catch {}
        set({ speedMultiplier });
    },

    setAutoFollowCamera: (autoFollowCamera) => set({ autoFollowCamera }),

    setManualTabOverride: (manualTabOverride) => set({ manualTabOverride }),

    selectTabForAgent: async (tab) => {
        const st = get();
        if (!st.enabled || st.avoidedSessionIds[sessionKey(st.activeSessionId)] || st.manualTabOverride) {
            return;
        }
        try {
            const { useEcadStore } = await import('../ecadStore');
            const ecad = useEcadStore.getState();
            if (ecad.activeTab !== tab) {
                ecad.setActiveTab(tab);
            }
        } catch {}
    },

    setActiveSessionId: (sessionId) => set({ activeSessionId: sessionId ?? null }),

    beginEcadToolRun: () => {
        set((s) => {
            const key = sessionKey(s.activeSessionId);
            return {
                activeToolRunCount: s.activeToolRunCount + 1,
                sessionHasEcadActivity: { ...s.sessionHasEcadActivity, [key]: true },
            };
        });
    },

    endEcadToolRun: () => {
        set((s) => ({ activeToolRunCount: Math.max(0, s.activeToolRunCount - 1) }));
    },

    toggleAvoidSession: (sessionId) => {
        set((s) => {
            const key = sessionKey(sessionId ?? s.activeSessionId);
            const nextAvoid = !s.avoidedSessionIds[key];
            return {
                avoidedSessionIds: { ...s.avoidedSessionIds, [key]: nextAvoid },
                ...(nextAvoid
                    ? { schematicReveal: null, pcbPlacement: null, pcbRouting: null, layerShift: null }
                    : { manualTabOverride: false }),
            };
        });
    },

    isSessionAvoided: (sessionId) => {
        const s = get();
        if (!s.enabled) return true;
        return Boolean(s.avoidedSessionIds[sessionKey(sessionId ?? s.activeSessionId)]);
    },

    capturePreMutationSnapshot: async (opts) => {
        const s = get();
        if (!s.enabled || s.avoidedSessionIds[sessionKey(s.activeSessionId)]) return;
        const { useEcadStore } = await import('../ecadStore');
        const st = useEcadStore.getState();
        const proj = st.project;
        const pcbPath = opts?.pcbPath ?? proj?.pcb_path ?? null;
        const schPath = opts?.schPath ?? proj?.root_sch_path ?? null;

        if (
            !opts?.force &&
            preSnapshot &&
            preSnapshot.pcbPath === pcbPath &&
            preSnapshot.schPath === schPath &&
            nowMs() - preSnapshot.capturedAtMs < 350
        ) return;

        let pcbText: string | null = null;
        let schText: string | null = null;
        if (isTauriRuntime()) {
            const reads: Promise<void>[] = [];
            if (pcbPath) reads.push(tauriInvoke<string>('read_file', { path: pcbPath }).then((t) => { pcbText = t; }).catch(() => {}));
            if (schPath) reads.push(tauriInvoke<string>('read_file', { path: schPath }).then((t) => { schText = t; }).catch(() => {}));
            await Promise.all(reads);
        }

        preSnapshot = {
            capturedAtMs: nowMs(),
            pcbPath,
            schPath,
            pcbFootprints: toFootprintPoseSnapshots(proj?.pcb_footprints),
            pcbText,
            schSymbols: [...(proj?.sch_symbols || [])],
            schText,
        };
    },

    recordMutationIntent: (intent) => {
        const s = get();
        const key = sessionKey(s.activeSessionId);
        if (!s.sessionHasEcadActivity[key]) {
            set({ sessionHasEcadActivity: { ...s.sessionHasEcadActivity, [key]: true } });
        }
        if (!s.enabled || s.avoidedSessionIds[key]) return;
        const existing = pendingIntent;
        const now = nowMs();
        if (existing && now - existing.createdAtMs < 6000) {
            pendingIntent = {
                scope: existing.scope === intent.scope ? existing.scope : 'both',
                action: intent.action || existing.action,
                label: intent.label || existing.label,
                affectedRefs: Array.from(new Set([...existing.affectedRefs, ...(intent.affectedRefs || [])])),
                layerSweep: Array.from(new Set([...existing.layerSweep, ...(intent.layerSweep || [])])),
                createdAtMs: now,
            };
        } else {
            pendingIntent = {
                scope: intent.scope,
                action: intent.action,
                label: intent.label || intent.action,
                affectedRefs: [...(intent.affectedRefs || [])],
                layerSweep: [...(intent.layerSweep || [])],
                createdAtMs: now,
            };
        }
    },

    commitRefreshChoreography: ({ project, pcbText, schText, blocks = [] }) => {
        const st = get();
        const avoided = !st.enabled || Boolean(st.avoidedSessionIds[sessionKey(st.activeSessionId)]);
        if (avoided || !project) {
            preSnapshot = null;
            pendingIntent = null;
            return;
        }
        const intent = pendingIntent;
        const snap = preSnapshot;
        pendingIntent = null;
        preSnapshot = null;
        if (!intent && !snap) return;

        const speed = Math.max(0.5, st.speedMultiplier || 1);
        const start = nowMs();
        const prevPayload: ReplayableChoreographyPayload = {
            schematic: st.lastReplayPayload?.schematic || null,
            placement: st.lastReplayPayload?.placement || null,
            routing: st.lastReplayPayload?.routing || null,
        };

        prevPayload.schematic = null;

        const { placement, routing } = buildPcbChoreographyTimelines({
            nextId: () => ++seqId,
            startMs: start,
            speed,
            project,
            snap,
            intent,
            pcbText,
        });
        if (placement) {
            prevPayload.placement = {
                label: placement.label,
                durationMs: placement.durationMs,
                moved: placement.moved,
                added: placement.added,
                dynamicRefs: placement.dynamicRefs,
                focusBoundsMm: placement.focusBoundsMm,
            };
        }
        if (routing) {
            prevPayload.routing = {
                label: routing.label,
                durationMs: routing.durationMs,
                chains: routing.chains,
                vias: routing.vias,
                layerSweep: routing.layerSweep,
                focusBoundsMm: routing.focusBoundsMm,
            };
        }

        if (placement || routing) {
            set({
                schematicReveal: null,
                ...(placement ? { pcbPlacement: placement } : {}),
                ...(routing ? { pcbRouting: routing } : {}),
                lastReplayPayload: prevPayload,
            });
        }
    },

    triggerLayerShiftSweep: (layers, label = 'Shifting copper layers') => {
        const st = get();
        if (!st.enabled || st.avoidedSessionIds[sessionKey(st.activeSessionId)] || layers.length === 0) return;
        const speed = Math.max(0.5, st.speedMultiplier || 1);
        set({
            layerShift: {
                id: ++seqId,
                label,
                layers,
                startedAtMs: nowMs(),
                durationMs: Math.round((450 + layers.length * 260) / speed),
                active: true,
            },
        });
    },

    completeTimeline: (kind, id) => {
        set((s) => {
            if (kind === 'schematic' && s.schematicReveal && (!id || s.schematicReveal.id === id)) return { schematicReveal: null };
            if (kind === 'placement' && s.pcbPlacement && (!id || s.pcbPlacement.id === id)) return { pcbPlacement: null };
            if (kind === 'routing' && s.pcbRouting && (!id || s.pcbRouting.id === id)) return { pcbRouting: null };
            if (kind === 'layerShift' && s.layerShift && (!id || s.layerShift.id === id)) return { layerShift: null };
            return s;
        });
    },

    cancelCameraFollow: (kind) => {
        set((s) => ({
            ...(kind !== 'pcb' && s.schematicReveal ? { schematicReveal: { ...s.schematicReveal, userCameraCancelled: true } } : {}),
            ...(kind !== 'schematic' && s.pcbPlacement ? { pcbPlacement: { ...s.pcbPlacement, userCameraCancelled: true } } : {}),
            ...(kind !== 'schematic' && s.pcbRouting ? { pcbRouting: { ...s.pcbRouting, userCameraCancelled: true } } : {}),
        }));
    },

    skipAll: () => set({ schematicReveal: null, pcbPlacement: null, pcbRouting: null, layerShift: null }),
    snapForSnip: () => set({ schematicReveal: null, pcbPlacement: null, pcbRouting: null, layerShift: null }),

    reanchorStartTimes: (kind) => {
        const t = nowMs();
        set((s) => ({
            ...(kind !== 'schematic' && s.pcbPlacement?.active
                ? { pcbPlacement: { ...s.pcbPlacement, startedAtMs: t } }
                : {}),
            ...(kind !== 'schematic' && s.pcbRouting?.active
                ? {
                      pcbRouting: {
                          ...s.pcbRouting,
                          startedAtMs: s.pcbPlacement?.active
                              ? t + Math.round(s.pcbPlacement.durationMs * 0.42)
                              : t,
                      },
                  }
                : {}),
        }));
    },

    replayLast: () => {
        const st = get();
        if (!st.enabled || st.avoidedSessionIds[sessionKey(st.activeSessionId)] || !st.lastReplayPayload) return;
        const start = nowMs();
        const speed = Math.max(0.5, st.speedMultiplier || 1);
        const p = st.lastReplayPayload;
        set({
            schematicReveal: null,
            pcbPlacement: p.placement ? { ...p.placement, id: ++seqId, startedAtMs: start, durationMs: Math.round(p.placement.durationMs / speed), userCameraCancelled: false, active: true } : null,
            pcbRouting: p.routing ? { ...p.routing, id: ++seqId, startedAtMs: start + (p.placement ? Math.round((p.placement.durationMs * 0.35) / speed) : 0), durationMs: Math.round(p.routing.durationMs / speed), userCameraCancelled: false, active: true } : null,
        });
    },

    hasPendingIntent: () => Boolean(pendingIntent || preSnapshot),

    getActiveDynamic3dRefs: () => {
        const s = get();
        if (!s.enabled || s.avoidedSessionIds[sessionKey(s.activeSessionId)]) return EMPTY_REF_SET;
        const p = s.pcbPlacement;
        return p && p.active ? p.dynamicRefs : EMPTY_REF_SET;
    },
}));

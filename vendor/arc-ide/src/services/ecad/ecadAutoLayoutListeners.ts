import { listen } from '@tauri-apps/api/event';
import { getActiveAutoLayoutUiProfiler } from './autoLayoutProfiler';
import type {
    EcadAutoLayoutProgress,
    EcadAutoLayoutTimings,
    EcadLiveBuildSnapshot,
} from '../../stores/ecad/ecadTypes';

export interface AutoLayoutLiveCallbacks {
    setProgress: (progress: EcadAutoLayoutProgress | null) => void;
    updateSnapshot: (updater: (prev: EcadLiveBuildSnapshot | null) => EcadLiveBuildSnapshot | null) => void;
    setTimings: (timings: EcadAutoLayoutTimings | null, durationSec: number | null) => void;
}

export async function runWithAutoLayoutLiveListeners<T>(
    options: {
        trackStages: boolean;
        initialLabel?: string;
        callbacks: AutoLayoutLiveCallbacks;
    },
    work: (startedAtMs: number) => Promise<T>
): Promise<{
    result: T;
    startedAtMs: number;
    backendTimings: EcadAutoLayoutTimings | null;
    finalizeTimings: (stage8Detail?: string | null) => void;
}> {
    const startedAtMs = Date.now();
    const { trackStages, callbacks } = options;
    let backendTimings: EcadAutoLayoutTimings | null = null;
    let highestStage = 1;
    let currentStageStartedAtMs = startedAtMs;
    const frontendStageLog: Array<{ stage: number; label: string; enteredAtMs: number; elapsedFromStartMs: number }> = [
        {
            stage: 1,
            label: options.initialLabel || 'Syncing Schematic & Footprints',
            enteredAtMs: startedAtMs,
            elapsedFromStartMs: 0,
        },
    ];

    if (trackStages) {
        callbacks.setProgress({
            stage: 1,
            totalStages: 8,
            label: options.initialLabel || 'Syncing Schematic & Footprints',
            startedAtMs,
            stageStartedAtMs: startedAtMs,
            backendElapsedMs: 0,
        });
        callbacks.updateSnapshot(() => null);
        callbacks.setTimings(null, null);
    }

    let unlistenProgress: (() => void) | null = null;
    let unlistenScene: (() => void) | null = null;
    let unlistenTimings: (() => void) | null = null;
    let pendingSceneSnap: any = null;
    let sceneRafId: number | null = null;
    let sceneTimerId: ReturnType<typeof setTimeout> | null = null;
    let lastSceneFlushAtMs = 0;
    const SCENE_FLUSH_MIN_INTERVAL_MS = 220;
    const cancelPendingSceneRaf = () => {
        if (sceneRafId !== null && typeof cancelAnimationFrame === 'function') {
            cancelAnimationFrame(sceneRafId);
        }
        if (sceneTimerId !== null) {
            clearTimeout(sceneTimerId);
        }
        sceneRafId = null;
        sceneTimerId = null;
        pendingSceneSnap = null;
    };

    try {
        if (trackStages) {
            unlistenProgress = await listen<{
                stage: number;
                total_stages: number;
                label: string;
                elapsed_ms?: number;
            }>(
                'ecad-auto-layout-progress',
                (ev) => {
                    const p = ev.payload;
                    if (p && typeof p.stage === 'number') {
                        const now = Date.now();
                        const monotonicStage = Math.max(highestStage, Math.min(p.total_stages || 8, p.stage));
                        getActiveAutoLayoutUiProfiler()?.setStage(monotonicStage, p.label || 'Running Pipeline');
                        if (monotonicStage > highestStage) {
                            const prevStageDurationMs = now - currentStageStartedAtMs;
                            console.info(
                                `[AutoLayout] Stage ${highestStage} -> Stage ${monotonicStage} (${p.label}) | prev stage: ${prevStageDurationMs}ms | total: ${now - startedAtMs}ms`
                            );
                            highestStage = monotonicStage;
                            currentStageStartedAtMs = now;
                            frontendStageLog.push({
                                stage: monotonicStage,
                                label: p.label || 'Running Pipeline',
                                enteredAtMs: now,
                                elapsedFromStartMs: now - startedAtMs,
                            });
                        }
                        callbacks.setProgress({
                            stage: monotonicStage,
                            totalStages: p.total_stages || 8,
                            label: p.label || 'Running Pipeline',
                            startedAtMs,
                            stageStartedAtMs: currentStageStartedAtMs,
                            backendElapsedMs: typeof p.elapsed_ms === 'number' ? p.elapsed_ms : now - startedAtMs,
                        });
                    }
                }
            ).catch(() => null);

            unlistenScene = await listen<any>('ecad-auto-layout-scene', (ev) => {
                const rawSnap = ev.payload;
                if (!rawSnap) return;
                const snap =
                    typeof rawSnap.stage === 'number'
                        ? { ...rawSnap, stage: Math.max(highestStage, rawSnap.stage) }
                        : rawSnap;
                pendingSceneSnap = pendingSceneSnap
                    ? {
                        ...snap,
                        board: snap.board ?? pendingSceneSnap.board ?? null,
                        footprints: snap.footprints ?? pendingSceneSnap.footprints ?? null,
                        traces: snap.traces ?? pendingSceneSnap.traces ?? null,
                        vias: snap.vias ?? pendingSceneSnap.vias ?? null,
                    }
                    : snap;
                if (sceneRafId === null && sceneTimerId === null) {
                    const flush = () => {
                        sceneRafId = null;
                        sceneTimerId = null;
                        lastSceneFlushAtMs = Date.now();
                        const next = pendingSceneSnap;
                        pendingSceneSnap = null;
                        if (!next) return;
                        callbacks.updateSnapshot((prev) => ({
                            ...next,
                            board: next.board ?? prev?.board ?? null,
                            footprints: next.footprints ?? prev?.footprints ?? null,
                            traces: next.traces ?? prev?.traces ?? null,
                            vias: next.vias ?? prev?.vias ?? null,
                        }));
                    };
                    const elapsed = Date.now() - lastSceneFlushAtMs;
                    const scheduleRaf = () => {
                        sceneTimerId = null;
                        if (typeof requestAnimationFrame === 'function') {
                            sceneRafId = requestAnimationFrame(flush);
                        } else {
                            flush();
                        }
                    };
                    if (elapsed >= SCENE_FLUSH_MIN_INTERVAL_MS) {
                        scheduleRaf();
                    } else {
                        sceneTimerId = setTimeout(scheduleRaf, SCENE_FLUSH_MIN_INTERVAL_MS - elapsed);
                    }
                }
            }).catch(() => null);

            unlistenTimings = await listen<{
                placement_ms: number;
                routing_ms: number;
                total_ms: number;
                stages?: Array<{ stage: number; label: string; duration_ms: number; detail?: string | null }>;
                eco_retries?: number;
                board_width_mm?: number;
                board_height_mm?: number;
                parts_count?: number;
                nets_count?: number;
                copper_layers?: number;
                layer_warning?: {
                    current_layers: number;
                    recommended_layers: number;
                    reason: string;
                    unrouted_count: number;
                    violations_count: number;
                    expanded_for_current_layers: boolean;
                } | null;
            }>(
                'ecad-auto-layout-timings',
                (ev) => {
                    const t = ev.payload;
                    if (t) {
                        backendTimings = {
                            placementMs: Number(t.placement_ms || 0),
                            routingMs: Number(t.routing_ms || 0),
                            totalMs: Number(t.total_ms || 0),
                            stages: Array.isArray(t.stages)
                                ? t.stages.map((s) => ({
                                    stage: Number(s.stage || 0),
                                    label: String(s.label || ''),
                                    durationMs: Number(s.duration_ms || 0),
                                    detail: s.detail ?? null,
                                }))
                                : [],
                            ecoRetries: Number(t.eco_retries || 0),
                            boardWidthMm: Number(t.board_width_mm || 0),
                            boardHeightMm: Number(t.board_height_mm || 0),
                            partsCount: Number(t.parts_count || 0),
                            netsCount: Number(t.nets_count || 0),
                            copperLayers: Number(t.copper_layers || 0) || undefined,
                            layerWarning: t.layer_warning ?? null,
                        };
                    }
                }
            ).catch(() => null);
        }

        const result = await work(startedAtMs);

        const finalizeTimings = (stage8Detail?: string | null) => {
            if (!trackStages) return;
            cancelPendingSceneRaf();
            const totalElapsedMs = Math.max(100, Date.now() - startedAtMs);
            const durationSec = Math.max(0.1, Number((totalElapsedMs / 1000).toFixed(1)));
            callbacks.setProgress(null);
            callbacks.updateSnapshot(() => null);
            if (backendTimings) {
                const backendStages = backendTimings.stages || [];
                const backendStagesSumMs = backendStages.reduce((acc, st) => acc + (st.durationMs || 0), 0);
                const backendOverheadMs = Math.max(0, (backendTimings.totalMs || 0) - backendStagesSumMs);
                const renderMs = Math.max(0, totalElapsedMs - (backendTimings.totalMs || 0));
                const stage8DetailFull = [
                    stage8Detail || null,
                    backendOverheadMs >= 50 ? `ipc_gap ${(backendOverheadMs / 1000).toFixed(2)}s` : null,
                ].filter(Boolean).join(' · ') || null;
                const stage8Ms = Math.max(0, totalElapsedMs - backendStagesSumMs);
                const stages = [
                    ...backendStages,
                    {
                        stage: 8,
                        label: '3D/2D Render & Verify',
                        durationMs: renderMs + backendOverheadMs,
                        detail: stage8DetailFull,
                    },
                ];
                const stagesSumMs = stages.reduce((acc, st) => acc + (st.durationMs || 0), 0);
                const finalReport: EcadAutoLayoutTimings = {
                    ...backendTimings,
                    stages,
                    totalMs: stagesSumMs || stage8Ms || totalElapsedMs,
                };
                callbacks.setTimings(finalReport, durationSec);
                try {
                    (window as any).__lastAutoLayoutTimingsReport = {
                        ...finalReport,
                        durationSec,
                        frontendStageTransitions: frontendStageLog,
                        completedAtIso: new Date().toISOString(),
                    };
                    const stageSumSec = (stagesSumMs / 1000).toFixed(2);
                    const wallSec = (totalElapsedMs / 1000).toFixed(2);
                    const sumDiffMs = totalElapsedMs - stagesSumMs;
                    console.info(
                        `[AutoLayout][Timing] Wall=${wallSec}s | Sum(1..8)=${stageSumSec}s (diff=${sumDiffMs}ms) | Placement=${(finalReport.placementMs / 1000).toFixed(2)}s | Routing=${(finalReport.routingMs / 1000).toFixed(2)}s | ECO=${finalReport.ecoRetries ?? 0} | Board=${finalReport.boardWidthMm?.toFixed?.(1) ?? 0}x${finalReport.boardHeightMm?.toFixed?.(1) ?? 0}mm (${finalReport.partsCount ?? 0}P/${finalReport.netsCount ?? 0}N)`
                    );
                    console.table(
                        stages.map((s) => ({
                            stage: `${s.stage}/8`,
                            label: s.label,
                            seconds: `${(s.durationMs / 1000).toFixed(2)}s`,
                            detail: s.detail || '-',
                        }))
                    );
                } catch {
                    // ignore console logging errors
                }
            } else {
                callbacks.setTimings(
                    { placementMs: 0, routingMs: 0, totalMs: totalElapsedMs, stages: [] },
                    durationSec
                );
            }
        };

        return { result, startedAtMs, backendTimings, finalizeTimings };
    } finally {
        cancelPendingSceneRaf();
        unlistenProgress?.();
        unlistenScene?.();
        unlistenTimings?.();
    }
}

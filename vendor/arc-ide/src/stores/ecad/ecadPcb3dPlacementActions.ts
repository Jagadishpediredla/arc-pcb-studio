import { isTauriRuntime, tauriInvoke } from '../../services/ipc/tauriClient';
import { fetchEcadGitHistory } from '../../services/ecad/ecadGitVcsService';
import {
    applyFootprintPosesToKicadPcbText,
    type Pcb3dFootprintMove,
} from '../../components/ecad/pcb3dPlacementEngine';
import type {
    EcadAutoLayoutTimings,
    EcadPipelineStageTiming,
    EcadStoreState as EcadState,
    PcbPlacementDensityMode,
    PcbPlacementSideMode,
} from './ecadTypes';
type EcadSet = (
    partial: Partial<EcadState> | ((state: EcadState) => Partial<EcadState>)
) => void;
type EcadGet = () => EcadState;
let lastInteractive3dPcbWriteMs = 0;
let pendingDiskSyncTimer: ReturnType<typeof setTimeout> | null = null;
let pendingBoardGlbSyncTimer: ReturnType<typeof setTimeout> | null = null;
let pendingAutoIncrementalRouteTimer: ReturnType<typeof setTimeout> | null = null;
let pendingPostMoveDrcTimer: ReturnType<typeof setTimeout> | null = null;
let lastAutoHealSignature = '';
let isInteractive3dDragActive = false;
let pendingMovesMap = new Map<string, Pcb3dFootprintMove>();
const dirtyMovedRefs = new Set<string>();
let preMovePcbSnapshotText: string | null = null;
let lastMoveCommitPerfMs = 0;
let lastTransformDurationMs = 0;
let lastTransformedRefs: string[] = [];

interface MoveRouteStallSample {
    startOffsetMs: number;
    durationMs: number;
    phase: string;
    source: 'timer' | 'raf';
}

function createMoveRouteProfiler() {
    const startPerf = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const stalls: MoveRouteStallSample[] = [];
    let currentPhase = 'init';
    let lastTimer = startPerf;
    let lastRaf = startPerf;
    let stopped = false;
    const timerId = setInterval(() => {
        if (stopped) return;
        const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
        const blocked = Math.round(now - lastTimer - 50);
        lastTimer = now;
        if (blocked >= 100) {
            stalls.push({
                startOffsetMs: Math.max(0, Math.round(now - startPerf - blocked)),
                durationMs: blocked,
                phase: currentPhase,
                source: 'timer',
            });
        }
    }, 50);
    let rafId: number | null = null;
    if (typeof requestAnimationFrame === 'function') {
        const tick = () => {
            if (stopped) return;
            const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
            const gap = now - lastRaf;
            lastRaf = now;
            if (gap >= 120) {
                const offset = Math.max(0, Math.round(now - gap - startPerf));
                const prev = stalls[stalls.length - 1];
                if (!prev || Math.abs(prev.startOffsetMs - offset) > 80) {
                    stalls.push({
                        startOffsetMs: offset,
                        durationMs: Math.round(gap),
                        phase: currentPhase,
                        source: 'raf',
                    });
                }
            }
            rafId = requestAnimationFrame(tick);
        };
        rafId = requestAnimationFrame(tick);
    }
    return {
        setPhase(phase: string) {
            currentPhase = phase;
        },
        now() {
            return typeof performance !== 'undefined' ? performance.now() : Date.now();
        },
        stop() {
            stopped = true;
            clearInterval(timerId);
            if (rafId !== null && typeof cancelAnimationFrame === 'function') {
                cancelAnimationFrame(rafId);
            }
            const maxUiStallMs = stalls.reduce((m, s) => Math.max(m, s.durationMs), 0);
            return {
                stalls,
                uiStallCount: stalls.length,
                maxUiStallMs,
                totalElapsedMs: Math.max(1, Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - startPerf)),
            };
        },
    };
}

async function invokeNativePcbEdit(
    pcbPath: string,
    action: string,
    params: Record<string, any> = {}
): Promise<Record<string, any>> {
    return tauriInvoke<Record<string, any>>('arc_pcb_edit_and_verify', {
        pcbPath,
        action,
        params,
    });
}
export function setInteractivePcbDragActive(active: boolean): void {
    isInteractive3dDragActive = active;
    if (active && pendingAutoIncrementalRouteTimer) {
        clearTimeout(pendingAutoIncrementalRouteTimer);
        pendingAutoIncrementalRouteTimer = null;
    }
    if (active && pendingPostMoveDrcTimer) {
        clearTimeout(pendingPostMoveDrcTimer);
        pendingPostMoveDrcTimer = null;
    }
    if (active && pendingBoardGlbSyncTimer) {
        clearTimeout(pendingBoardGlbSyncTimer);
        pendingBoardGlbSyncTimer = null;
    }
}
export function shouldSuppressInteractive3dPcbWatcherRefresh(force?: boolean): boolean {
    if (force) return false;
    return Date.now() - lastInteractive3dPcbWriteMs < 4000;
}
export function cancelPendingInteractivePcbTimers(): void {
    if (pendingDiskSyncTimer) {
        clearTimeout(pendingDiskSyncTimer);
        pendingDiskSyncTimer = null;
    }
    if (pendingBoardGlbSyncTimer) {
        clearTimeout(pendingBoardGlbSyncTimer);
        pendingBoardGlbSyncTimer = null;
    }
    if (pendingAutoIncrementalRouteTimer) {
        clearTimeout(pendingAutoIncrementalRouteTimer);
        pendingAutoIncrementalRouteTimer = null;
    }
    if (pendingPostMoveDrcTimer) {
        clearTimeout(pendingPostMoveDrcTimer);
        pendingPostMoveDrcTimer = null;
    }
    pendingMovesMap.clear();
    dirtyMovedRefs.clear();
}
interface RustFootprintTransformResult {
    updated_refs: string[];
    flipped_refs: string[];
    moved_keepout_zones: number;
    moved_vias: number;
    stripped_filled_zones: number;
    footprints: import('./ecadTypes').PcbFootprintMeta[];
}
interface RustAutoArrange3dResult {
    moved_count: number;
    collision_count: number;
    out_of_board_count: number;
    moved_keepout_zones: number;
    moved_vias: number;
    stripped_filled_zones: number;
    moves: Pcb3dFootprintMove[];
    footprints: import('./ecadTypes').PcbFootprintMeta[];
    summary: string;
}
function dispatchLiveCopperUpdated(pcbPath: string, pcbText: string): void {
    if (typeof window !== 'undefined' && pcbText) {
        window.dispatchEvent(
            new CustomEvent('ecad-pcb-copper-updated', {
                detail: { pcbPath, pcbText },
            })
        );
    }
}
async function runIndependentCopperDrc(
    pcbPath: string,
    get: EcadGet,
    set: EcadSet,
    options?: { autoHeal?: boolean }
): Promise<import('./ecadTypes').PcbCopperIntegrityReport | null> {
    if (!pcbPath || !isTauriRuntime()) return null;
    set({ isCheckingCopperDrc: true });
    try {
        const report = await tauriInvoke<import('./ecadTypes').PcbCopperIntegrityReport>(
            'ecad_verify_pcb_copper_drc',
            { pcbPath }
        );
        const cur = get();
        if (cur.project?.pcb_path !== pcbPath) return report;
        set({ pcbCopperDrcReport: report });

        const hasCopperFault =
            report.short_count > 0 ||
            report.clearance_error_count > 0 ||
            report.unrouted_count > 0;
        if (
            hasCopperFault &&
            options?.autoHeal &&
            !cur.isRoutingDeferredPcb &&
            !isInteractive3dDragActive &&
            cur.project?.root_sch_path &&
            report.offending_nets.length > 0 &&
            report.pad_short_count === 0
        ) {
            const healSig = `${pcbPath}:${report.offending_nets.join(',')}`;
            if (lastAutoHealSignature !== healSig) {
                lastAutoHealSignature = healSig;
                set({
                    isRoutingDeferredPcb: true,
                    moveRouteStartedAtMs: Date.now(),
                    moveRouteLabel: `Healing ${report.offending_nets.length} net(s)...`,
                });
                try {
                    lastInteractive3dPcbWriteMs = Date.now();
                    await invokeNativePcbEdit(pcbPath, 'autoroute', {
                        sch_path: cur.project.root_sch_path,
                        engine: 'fastroute',
                        incremental: true,
                        route_nets: report.offending_nets,
                        apply: true,
                        best_effort_apply: true,
                        optimize: report.short_count > 0 || report.clearance_error_count > 0,
                        max_passes: 10,
                        timeout_secs: 8,
                        multi_start: 1,
                        skip_post_chamfer: true,
                        skip_post_sync: true,
                    });
                    const updatedRaw = (await tauriInvoke<string>('read_file', { path: pcbPath }).catch(() => '')) || '';
                    if (updatedRaw) {
                        preMovePcbSnapshotText = updatedRaw;
                        dispatchLiveCopperUpdated(pcbPath, updatedRaw);
                    }
                    await tauriInvoke('ecad_decompile_pcb_json', { pcbPath }).catch(() => {});
                    const recheck = await tauriInvoke<import('./ecadTypes').PcbCopperIntegrityReport>(
                        'ecad_verify_pcb_copper_drc',
                        { pcbPath }
                    );
                    set({ pcbCopperDrcReport: recheck });
                    const afterHeal = get();
                    if (afterHeal.project?.pcb_path === pcbPath) {
                        const first = afterHeal.activeTab === 'pcb_3d' ? afterHeal.renderPcb3d : afterHeal.renderPcb2d;
                        const second = afterHeal.activeTab === 'pcb_3d' ? afterHeal.renderPcb2d : afterHeal.renderPcb3d;
                        void first(true, { background: true });
                        void second(true, { background: true });
                    }
                    return recheck;
                } finally {
                    lastInteractive3dPcbWriteMs = 0;
                    set({
                        isRoutingDeferredPcb: false,
                        moveRouteStartedAtMs: null,
                        moveRouteLabel: null,
                    });
                }
            }
        }
        return report;
    } catch (err) {
        console.warn('[ecadPcb3dPlacementActions] Pure-Rust copper DRC verification failed:', err);
        return null;
    } finally {
        set({ isCheckingCopperDrc: false });
    }
}

function schedulePostMoveCopperDrc(pcbPath: string, get: EcadGet, set: EcadSet, delayMs = 1500): void {
    if (!pcbPath || !isTauriRuntime()) return;
    if (pendingPostMoveDrcTimer) {
        clearTimeout(pendingPostMoveDrcTimer);
        pendingPostMoveDrcTimer = null;
    }
    pendingPostMoveDrcTimer = setTimeout(() => {
        pendingPostMoveDrcTimer = null;
        if (isInteractive3dDragActive) return;
        const cur = get();
        if (cur.project?.pcb_path !== pcbPath || cur.isRoutingDeferredPcb || Boolean(cur.autoLayoutProgress)) return;
        void runIndependentCopperDrc(pcbPath, get, set, { autoHeal: true });
    }, delayMs);
}

function scheduleAutoIncrementalRoute(pcbPath: string, refs: readonly string[], get: EcadGet, set: EcadSet, delayMs = 180): void {
    if (!pcbPath || !isTauriRuntime()) return;
    for (const r of refs) {
        const key = r.trim().toUpperCase();
        if (key) dirtyMovedRefs.add(key);
    }
    if (dirtyMovedRefs.size === 0) return;
    if (pendingAutoIncrementalRouteTimer) {
        clearTimeout(pendingAutoIncrementalRouteTimer);
        pendingAutoIncrementalRouteTimer = null;
    }
    pendingAutoIncrementalRouteTimer = setTimeout(() => {
        pendingAutoIncrementalRouteTimer = null;
        if (isInteractive3dDragActive) return;
        const cur = get();
        const proj = cur.project;
        if (!proj || proj.pcb_path !== pcbPath || Boolean(cur.autoLayoutProgress)) return;
        if (cur.isRoutingDeferredPcb) {
            scheduleAutoIncrementalRoute(pcbPath, [], get, set, 350);
            return;
        }
        const schPath = proj.root_sch_path;
        if (!schPath) return;
        const movedSnapshot = Array.from(dirtyMovedRefs);
        if (movedSnapshot.length === 0) return;
        for (const r of movedSnapshot) dirtyMovedRefs.delete(r);
        const refSummary =
            movedSnapshot.length <= 2
                ? movedSnapshot.join(', ')
                : `${movedSnapshot.slice(0, 2).join(', ')} +${movedSnapshot.length - 2}`;
        const startedAtMs = Date.now();
        const debounceMs = lastMoveCommitPerfMs > 0
            ? Math.max(0, Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - lastMoveCommitPerfMs))
            : delayMs;
        const transformMs = lastTransformedRefs.some((r) => movedSnapshot.includes(r)) ? lastTransformDurationMs : 0;

        set({
            isRoutingDeferredPcb: true,
            moveRouteStartedAtMs: startedAtMs,
            moveRouteLabel: `Routing ${refSummary}...`,
        });

        void (async () => {
            const prof = createMoveRouteProfiler();
            try {
                prof.setPhase('autoroute');
                const tRoute0 = prof.now();
                lastInteractive3dPcbWriteMs = Date.now();
                const routeRes = await invokeNativePcbEdit(pcbPath, 'autoroute', {
                    sch_path: schPath,
                    engine: 'fastroute',
                    incremental: true,
                    moved_refs: movedSnapshot,
                    apply: true,
                    best_effort_apply: true,
                    optimize: false,
                    max_passes: 10,
                    timeout_secs: 10,
                    multi_start: 1,
                    skip_post_chamfer: true,
                    skip_post_sync: true,
                });
                const routeWallMs = Math.max(0, Math.round(prof.now() - tRoute0));
                const rustTimings = (routeRes?.stage_timings_ms || {}) as Record<string, number>;
                const dirtyNets = Array.isArray(routeRes?.routed_dirty_nets)
                    ? (routeRes.routed_dirty_nets as string[])
                    : Array.isArray(routeRes?.dirty_nets)
                      ? (routeRes.dirty_nets as string[])
                      : [];
                const frozenCount = Number(routeRes?.frozen_nets_count ?? 0);

                lastInteractive3dPcbWriteMs = Date.now();
                set({ moveRouteLabel: `Placing silkscreen...` });
                prof.setPhase('silkscreen');
                const tSilk0 = prof.now();
                // Pure-Rust top-centered 0-deg RefDes placement (<20ms) so moved & neighbor silkscreen stay clean
                await invokeNativePcbEdit(pcbPath, 'place_silkscreen_refs', {}).catch(() => {});
                const silkscreenMs = Math.max(0, Math.round(prof.now() - tSilk0));

                lastInteractive3dPcbWriteMs = Date.now();
                prof.setPhase('read_copper_ui');
                const tRead0 = prof.now();
                const updatedRaw = (await tauriInvoke<string>('read_file', { path: pcbPath }).catch(() => '')) || '';
                if (updatedRaw) {
                    preMovePcbSnapshotText = updatedRaw;
                    dispatchLiveCopperUpdated(pcbPath, updatedRaw);
                }
                const readCopperMs = Math.max(0, Math.round(prof.now() - tRead0));

                prof.setPhase('decompile_json');
                const tDecompile0 = prof.now();
                void tauriInvoke('ecad_decompile_pcb_json', { pcbPath }).catch(() => {});
                const decompileJsonMs = Math.max(0, Math.round(prof.now() - tDecompile0));

                lastAutoHealSignature = '';
                prof.setPhase('copper_drc');
                const tDrc0 = prof.now();
                const embeddedAudit = (routeRes?.rust_copper_audit ?? null) as import('./ecadTypes').PcbCopperIntegrityReport | null;
                const drc1 = embeddedAudit
                    ? (() => {
                          set({ pcbCopperDrcReport: embeddedAudit });
                          return embeddedAudit;
                      })()
                    : await runIndependentCopperDrc(pcbPath, get, set, { autoHeal: false });
                const drcVerifyMs = Math.max(0, Math.round(prof.now() - tDrc0));

                const dirtyNetSet = new Set(dirtyNets.map((n) => n.trim().replace(/^\//, '').toUpperCase()).filter(Boolean));
                const dirtyClearanceViolation = Boolean(
                    drc1?.violations?.some((v) => {
                        if (v.kind === 'unrouted') return false;
                        const na = (v.net_a || '').trim().replace(/^\//, '').toUpperCase();
                        const nb = (v.net_b || '').trim().replace(/^\//, '').toUpperCase();
                        return dirtyNetSet.has(na) || dirtyNetSet.has(nb);
                    })
                );

                let nudgeHealMs = 0;
                // Bounded 1-shot physical pad-overlap auto-heal: only trigger if moved part caused a pad/copper short
                // or a clearance violation on the dirty nets (never re-run on unrelated frozen net warnings).
                if (drc1 && (drc1.pad_short_count > 0 || drc1.short_count > 0 || dirtyClearanceViolation)) {
                    prof.setPhase('overlap_nudge_heal');
                    const tNudge0 = prof.now();
                    const nudgeRes = await tauriInvoke<{
                        nudged_refs: string[];
                        footprints: import('./ecadTypes').PcbFootprintMeta[];
                    }>('ecad_nudge_overlapping_footprints', {
                        pcbPath,
                        movedRefs: movedSnapshot,
                    }).catch(() => null);
                    if (nudgeRes && nudgeRes.nudged_refs.length > 0) {
                        set({ moveRouteLabel: `Resolving overlap (${nudgeRes.nudged_refs.join(', ')})...` });
                        const curAfterNudge = get();
                        if (curAfterNudge.project?.pcb_path === pcbPath && nudgeRes.footprints?.length > 0) {
                            set({
                                project: {
                                    ...curAfterNudge.project,
                                    pcb_footprints: nudgeRes.footprints,
                                },
                            });
                        }
                        lastInteractive3dPcbWriteMs = Date.now();
                        await invokeNativePcbEdit(pcbPath, 'autoroute', {
                            sch_path: schPath,
                            engine: 'fastroute',
                            incremental: true,
                            moved_refs: Array.from(new Set([...movedSnapshot, ...nudgeRes.nudged_refs])),
                            apply: true,
                            best_effort_apply: true,
                            optimize: false,
                            max_passes: 8,
                            timeout_secs: 6,
                            multi_start: 1,
                            skip_post_chamfer: true,
                            skip_post_sync: true,
                        }).catch(() => {});
                        await invokeNativePcbEdit(pcbPath, 'place_silkscreen_refs', {}).catch(() => {});
                        const healedRaw = (await tauriInvoke<string>('read_file', { path: pcbPath }).catch(() => '')) || '';
                        if (healedRaw) {
                            preMovePcbSnapshotText = healedRaw;
                            dispatchLiveCopperUpdated(pcbPath, healedRaw);
                        }
                        await tauriInvoke('ecad_decompile_pcb_json', { pcbPath }).catch(() => {});
                        await runIndependentCopperDrc(pcbPath, get, set, { autoHeal: false });
                    }
                    nudgeHealMs = Math.max(0, Math.round(prof.now() - tNudge0));
                }

                let renderActiveMs = 0;
                const afterCur = get();
                if (afterCur.project?.pcb_path === pcbPath) {
                    set({
                        pcbPlacementDirty: dirtyMovedRefs.size > 0,
                        isRoutingDeferredPcb: false,
                        moveRouteStartedAtMs: null,
                        moveRouteLabel: null,
                    });
                    prof.setPhase(afterCur.activeTab === 'pcb_3d' ? 'render_3d' : 'render_2d');
                    const tRender0 = prof.now();
                    if (afterCur.activeTab === 'pcb_3d') {
                        void afterCur.renderPcb3d(true, { background: true });
                        if (afterCur.splitView) void afterCur.renderPcb2d(true, { background: true });
                    } else {
                        await afterCur.renderPcb2d(true, { background: true });
                        if (afterCur.splitView) void afterCur.renderPcb3d(true, { background: true });
                    }
                    renderActiveMs = Math.max(0, Math.round(prof.now() - tRender0));
                    if (afterCur.project.project_root) {
                        const commitSummary = `Move ${refSummary} & route (${dirtyNets.length} net${dirtyNets.length === 1 ? '' : 's'})`;
                        void tauriInvoke('ecad_git_commit', {
                            projectRoot: afterCur.project.project_root,
                            domain: 'pcb',
                            summary: commitSummary,
                        })
                            .then(() => fetchEcadGitHistory(afterCur.project!.project_root, 'pcb', false))
                            .catch(() => fetchEcadGitHistory(afterCur.project!.project_root, 'pcb', false));
                    }
                }

                const stallSummary = prof.stop();
                const snapshotAndBlastMs =
                    Number(rustTimings.snapshot_ms || 0) +
                    Number(rustTimings.parse_board_ms || 0) +
                    Number(rustTimings.blast_plan_ms || 0) +
                    Number(rustTimings.prune_ms || 0);
                const exportDsnMs = Number(rustTimings.export_dsn_ms || 0);
                const dsnPatchMs = Number(rustTimings.dsn_patch_ms || 0);
                const fastrouteMs = Number(rustTimings.fastroute_ms || 0);
                const importSesMs = Number(rustTimings.import_ses_ms || 0);
                const auditAndHealMs = Number(rustTimings.rust_audit_ms || 0) + Number(rustTimings.heal_ms || 0);
                const applySyncMs = Number(rustTimings.apply_sync_ms || 0);
                const ipcWrapperOverheadMs = Math.max(
                    0,
                    routeWallMs -
                        (snapshotAndBlastMs +
                            exportDsnMs +
                            dsnPatchMs +
                            fastrouteMs +
                            importSesMs +
                            Number(rustTimings.postproc_ms || 0) +
                            Number(rustTimings.kicad_drc_ms || 0) +
                            auditAndHealMs +
                            applySyncMs)
                );

                const stages: EcadPipelineStageTiming[] = [];
                let stepIdx = 1;
                const pushStage = (label: string, durationMs: number, detail?: string | null) => {
                    if (durationMs <= 0 && !detail) return;
                    stages.push({ stage: stepIdx++, label, durationMs, detail: detail ?? null });
                };
                pushStage('Transform Footprint (Rust)', transformMs, movedSnapshot.join(', '));
                pushStage('Settle Debounce Wait', debounceMs);
                pushStage(
                    'Snapshot & Blast Plan',
                    snapshotAndBlastMs,
                    `dirty=${dirtyNets.length} frozen=${frozenCount}`
                );
                pushStage('Export DSN (Python pcbnew)', exportDsnMs);
                pushStage('Patch DSN (Rust)', dsnPatchMs);
                pushStage('FastRoute Autoroute (Rust)', fastrouteMs, routeRes?.noop ? 'noop' : undefined);
                pushStage('Import SES (Python pcbnew)', importSesMs);
                pushStage(
                    'Copper Audit & Auto-Heal',
                    auditAndHealMs,
                    routeRes?.heal_passes_used ? `${routeRes.heal_passes_used} heal` : undefined
                );
                pushStage('Apply Board & Sync', applySyncMs + ipcWrapperOverheadMs);
                pushStage('Silkscreen Refs (Rust)', silkscreenMs);
                pushStage('Read & Live Copper UI', readCopperMs);
                pushStage('Decompile pcb.json', decompileJsonMs);
                pushStage('Copper DRC Verify', drcVerifyMs);
                if (nudgeHealMs > 0) pushStage('Overlap Nudge & Re-route', nudgeHealMs);
                pushStage(
                    afterCur.activeTab === 'pcb_3d' ? 'Render 3D GLB' : 'Render 2D SVG',
                    renderActiveMs
                );

                const endToEndMs = transformMs + stallSummary.totalElapsedMs;
                const moveTimings: EcadAutoLayoutTimings = {
                    reportTitle: '3D Move & Route Report',
                    placementMs: transformMs,
                    routingMs: routeWallMs,
                    totalMs: endToEndMs,
                    stages,
                    movedRefs: movedSnapshot,
                    dirtyNets,
                    frozenNetsCount: frozenCount,
                    partsCount: afterCur.project?.pcb_footprints?.length ?? undefined,
                    netsCount: afterCur.netlist?.nets?.length ?? undefined,
                    uiStallCount: stallSummary.uiStallCount,
                    maxUiStallMs: stallSummary.maxUiStallMs,
                };
                set({ lastMoveRouteTimings: moveTimings });

                const diskReport = {
                    recordedAtIso: new Date().toISOString(),
                    pcbPath,
                    movedRefs: movedSnapshot,
                    dirtyNets,
                    frozenNetsCount: frozenCount,
                    prunedSegments: Number(routeRes?.pruned_segments ?? 0),
                    prunedVias: Number(routeRes?.pruned_vias ?? 0),
                    noop: Boolean(routeRes?.noop),
                    healPassesUsed: Number(routeRes?.heal_passes_used ?? 0),
                    unroutedNetsCount: Number(routeRes?.unrouted_nets_count ?? 0),
                    endToEndTotalMs: endToEndMs,
                    transformMs,
                    debounceMs,
                    routeWallMs,
                    rustStageTimingsMs: rustTimings,
                    silkscreenMs,
                    readCopperMs,
                    decompileJsonMs,
                    drcVerifyMs,
                    nudgeHealMs,
                    renderActiveMs,
                    uiStallCount: stallSummary.uiStallCount,
                    maxUiStallMs: stallSummary.maxUiStallMs,
                    stalls: stallSummary.stalls,
                    stages,
                };
                try {
                    (window as any).__lastMoveRouteProfile = diskReport;
                    console.info(
                        `[3DMove][Profile] ${movedSnapshot.join(',')} total=${endToEndMs}ms | route=${routeWallMs}ms (dsn=${exportDsnMs}ms fr=${fastrouteMs}ms ses=${importSesMs}ms) | render=${renderActiveMs}ms | stalls=${stallSummary.uiStallCount}`
                    );
                } catch {}
                if (afterCur.project?.project_root) {
                    void tauriInvoke('ecad_write_move_route_profile', {
                        projectRoot: afterCur.project.project_root,
                        report: diskReport,
                    }).catch(() => {});
                }
            } catch (err) {
                prof.stop();
                console.warn('[ecadPcb3dPlacementActions] Incremental FastRoute after 3D move failed:', err);
            } finally {
                lastInteractive3dPcbWriteMs = 0;
                set({
                    isRoutingDeferredPcb: false,
                    moveRouteStartedAtMs: null,
                    moveRouteLabel: null,
                });
                if (dirtyMovedRefs.size > 0 && !isInteractive3dDragActive) {
                    scheduleAutoIncrementalRoute(pcbPath, [], get, set, 150);
                }
            }
        })();
    }, delayMs);
}

async function flushPendingMovesToKicadPcb(
    pcbPath: string,
    get?: EcadGet,
    set?: EcadSet,
    options?: { skipLocalJsWireHack?: boolean }
): Promise<{ flipped: boolean; locallyRoutedCount: number }> {
    if (pendingMovesMap.size === 0 || !isTauriRuntime()) {
        return { flipped: false, locallyRoutedCount: 0 };
    }
    const moves = Array.from(pendingMovesMap.values());
    pendingMovesMap.clear();
    const tTransform0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
    try {
        lastInteractive3dPcbWriteMs = Date.now();
        const rawBeforePcb =
            preMovePcbSnapshotText ||
            (await tauriInvoke<string>('read_file', { path: pcbPath }).catch(() => ''));
        if (!preMovePcbSnapshotText && rawBeforePcb) {
            preMovePcbSnapshotText = rawBeforePcb;
        }
        const skipPreRouteSync = Boolean(options?.skipLocalJsWireHack);
        let flipped = false;
        let transformedPcbText = '';
        try {
            const res = await tauriInvoke<RustFootprintTransformResult>('ecad_transform_pcb_footprints', {
                pcbPath,
                moves: moves.map((m) => ({
                    reference: m.reference, x: m.x, y: m.y, rotation: m.rotation, side: m.side ?? null,
                })),
                keepAttachedVias: false,
                skipPostSync: skipPreRouteSync,
            });
            lastInteractive3dPcbWriteMs = Date.now();
            flipped = Boolean(res?.flipped_refs && res.flipped_refs.length > 0);
            if (res?.footprints && res.footprints.length > 0 && get && set) {
                const cur = get();
                if (cur.project?.pcb_path === pcbPath) {
                    set({
                        project: {
                            ...cur.project,
                            pcb_footprints: res.footprints,
                        },
                    });
                }
            }
            if (get && !skipPreRouteSync) {
                const pRoot = get().project?.project_root;
                if (pRoot) void fetchEcadGitHistory(pRoot, 'pcb', false);
            }
            transformedPcbText =
                (await tauriInvoke<string>('read_file', { path: pcbPath }).catch(() => '')) || '';
        } catch {
            if (!rawBeforePcb) return { flipped: false, locallyRoutedCount: 0 };
            transformedPcbText = applyFootprintPosesToKicadPcbText(rawBeforePcb, moves);
        }
        if (!transformedPcbText) {
            return { flipped, locallyRoutedCount: 0 };
        }
        if (transformedPcbText !== rawBeforePcb && !skipPreRouteSync) {
            void tauriInvoke('ecad_decompile_pcb_json', { pcbPath }).catch(() => {});
        }
        lastTransformDurationMs = Math.max(0, Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - tTransform0));
        lastTransformedRefs = moves.map((m) => m.reference.trim().toUpperCase()).filter(Boolean);
        lastMoveCommitPerfMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
        preMovePcbSnapshotText = transformedPcbText;
        dispatchLiveCopperUpdated(pcbPath, transformedPcbText);
        return { flipped, locallyRoutedCount: 0 };
    } catch (err) {
        console.warn('[ecadPcb3dPlacementActions] Fast .kicad_pcb pose & local trace sync failed:', err);
        return { flipped: false, locallyRoutedCount: 0 };
    }
}
export function createEcadPcb3dPlacementActions(set: EcadSet, get: EcadGet) {
    return {
        pcbPlacementDirty: false,
        isRoutingDeferredPcb: false,
        moveRouteStartedAtMs: null,
        moveRouteLabel: null,
        lastMoveRouteTimings: null,
        pcbCopperDrcReport: null,
        isCheckingCopperDrc: false,
        verifyPcb3dCopperDrc: async (options?: { autoHeal?: boolean }) => {
            const pcbPath = get().project?.pcb_path;
            if (!pcbPath) return null;
            return runIndependentCopperDrc(pcbPath, get, set, options);
        },
        fixPcb3dCopperShorts: async (): Promise<boolean> => {
            const state = get();
            const proj = state.project;
            if (!proj?.pcb_path || !proj.root_sch_path || !isTauriRuntime() || state.isRoutingDeferredPcb) {
                return false;
            }
            const pcbPath = proj.pcb_path;
            const latest = await runIndependentCopperDrc(pcbPath, get, set, { autoHeal: false });
            if (
                !latest ||
                (latest.short_count === 0 &&
                    latest.clearance_error_count === 0 &&
                    latest.unrouted_count === 0)
            ) {
                return true;
            }
            set({
                isRoutingDeferredPcb: true,
                moveRouteStartedAtMs: Date.now(),
                moveRouteLabel: `Fixing ${latest.offending_nets.length || 1} net(s)...`,
            });
            try {
                lastInteractive3dPcbWriteMs = Date.now();
                await invokeNativePcbEdit(pcbPath, 'autoroute', {
                    sch_path: proj.root_sch_path,
                    engine: 'fastroute',
                    incremental: latest.offending_nets.length > 0,
                    ...(latest.offending_nets.length > 0 ? { route_nets: latest.offending_nets } : {}),
                    apply: true,
                    best_effort_apply: true,
                    optimize: latest.short_count > 0 || latest.clearance_error_count > 0,
                    max_passes: 12,
                    timeout_secs: 10,
                    multi_start: 1,
                    skip_post_chamfer: true,
                    skip_post_sync: true,
                });
                await invokeNativePcbEdit(pcbPath, 'place_silkscreen_refs', {}).catch(() => {});
                const updatedRaw = (await tauriInvoke<string>('read_file', { path: pcbPath }).catch(() => '')) || '';
                if (updatedRaw) {
                    preMovePcbSnapshotText = updatedRaw;
                    dispatchLiveCopperUpdated(pcbPath, updatedRaw);
                }
                await tauriInvoke('ecad_decompile_pcb_json', { pcbPath }).catch(() => {});
                const after = await runIndependentCopperDrc(pcbPath, get, set, { autoHeal: false });
                const cur = get();
                if (cur.project?.pcb_path === pcbPath) {
                    const first = cur.activeTab === 'pcb_3d' ? cur.renderPcb3d : cur.renderPcb2d;
                    const second = cur.activeTab === 'pcb_3d' ? cur.renderPcb2d : cur.renderPcb3d;
                    void first(true, { background: true });
                    void second(true, { background: true });
                }
                return Boolean(after?.passed);
            } finally {
                lastInteractive3dPcbWriteMs = 0;
                set({
                    isRoutingDeferredPcb: false,
                    moveRouteStartedAtMs: null,
                    moveRouteLabel: null,
                });
            }
        },
        setPcbPlacementDirty: (dirty: boolean) => set({ pcbPlacementDirty: dirty }),
        commitPcb3dFootprintMoves: async (
            moves: readonly Pcb3dFootprintMove[],
            options?: { immediateDiskFlush?: boolean; skipGlbRebake?: boolean; autoIncrementalRoute?: boolean }
        ): Promise<void> => {
            if (!moves || moves.length === 0) return;
            const state = get();
            const proj = state.project;
            if (!proj) return;
            const moveMap = new Map<string, Pcb3dFootprintMove>();
            for (const m of moves) {
                const key = m.reference.trim().toUpperCase();
                if (key) dirtyMovedRefs.add(key);
                moveMap.set(key, m);
                pendingMovesMap.set(key, m);
            }
            const nextFootprints = (proj.pcb_footprints || []).map((fp) => {
                const hit = moveMap.get(fp.reference.trim().toUpperCase());
                if (!hit) return fp;
                const prevSide = fp.side === 'bottom' ? 'bottom' : 'top';
                const nextSide = hit.side ?? prevSide;
                const prevRot = fp.rotation || 0;
                const nextRot = hit.rotation;
                const invRad = (prevRot * Math.PI) / 180;
                const invCos = Math.cos(invRad);
                const invSin = Math.sin(invRad);
                const fwdRad = (-nextRot * Math.PI) / 180;
                const fwdCos = Math.cos(fwdRad);
                const fwdSin = Math.sin(fwdRad);
                const flipped = nextSide !== prevSide;
                const nextPads = fp.pads?.map((pad) => {
                    const rx = pad.x - fp.x;
                    const ry = pad.y - fp.y;
                    const lx = rx * invCos - ry * invSin;
                    let ly = rx * invSin + ry * invCos;
                    if (flipped) ly = -ly;
                    return {
                        ...pad,
                        x: hit.x + lx * fwdCos - ly * fwdSin,
                        y: hit.y + lx * fwdSin + ly * fwdCos,
                        angle: flipped ? nextRot + prevRot - (pad.angle || 0) : (pad.angle || 0) + (nextRot - prevRot),
                    };
                });
                return {
                    ...fp,
                    x: hit.x,
                    y: hit.y,
                    rotation: nextRot,
                    side: nextSide,
                    layer: nextSide === 'bottom' ? 'B.Cu' : 'F.Cu',
                    ...(flipped
                        ? {
                              body_offset_y: -(fp.body_offset_y ?? 0),
                              courtyard_offset_y: -(fp.courtyard_offset_y ?? 0),
                          }
                        : {}),
                    pads: nextPads,
                };
            });
            set({
                project: { ...proj, pcb_footprints: nextFootprints },
                pcbPlacementDirty: false,
            });
            const pcbPath = proj.pcb_path;
            if (!pcbPath || !isTauriRuntime()) return;
            if (pendingDiskSyncTimer) {
                clearTimeout(pendingDiskSyncTimer);
                pendingDiskSyncTimer = null;
            }
            const scheduleBackgroundBoardSync = (delayMs = 120) => {
                if (pendingBoardGlbSyncTimer) clearTimeout(pendingBoardGlbSyncTimer);
                pendingBoardGlbSyncTimer = setTimeout(() => {
                    pendingBoardGlbSyncTimer = null;
                    if (isInteractive3dDragActive) return;
                    const cur = get();
                    if (cur.project?.pcb_path !== pcbPath || cur.isRoutingDeferredPcb) return;
                    dirtyMovedRefs.clear();
                    set({ pcbPlacementDirty: false });
                    if (cur.activeTab === 'pcb_3d') {
                        void cur.renderPcb3d(true, { background: true });
                        void cur.renderPcb2d(true, { background: true });
                    } else {
                        void cur.renderPcb2d(true, { background: true });
                        void cur.renderPcb3d(true, { background: true });
                    }
                }, delayMs);
            };
            const shouldAutoRoute =
                options?.autoIncrementalRoute !== false && Boolean(proj.root_sch_path);
            if (options?.immediateDiskFlush !== false) {
                const { flipped } = await flushPendingMovesToKicadPcb(pcbPath, get, set, {
                    skipLocalJsWireHack: shouldAutoRoute,
                });
                if (shouldAutoRoute) {
                    set({ pcbPlacementDirty: true });
                    // Wait ~1.15s to let the user move 2-3 components consecutively before firing ONE fast FastRoute batch
                    scheduleAutoIncrementalRoute(pcbPath, Array.from(dirtyMovedRefs), get, set, 180);
                } else {
                    scheduleBackgroundBoardSync(flipped ? 60 : 120);
                    schedulePostMoveCopperDrc(pcbPath, get, set, 1500);
                }
            } else {
                pendingDiskSyncTimer = setTimeout(() => {
                    pendingDiskSyncTimer = null;
                    void flushPendingMovesToKicadPcb(pcbPath, get, set, {
                        skipLocalJsWireHack: shouldAutoRoute,
                    }).then(() => {
                        if (shouldAutoRoute) {
                            set({ pcbPlacementDirty: true });
                            scheduleAutoIncrementalRoute(pcbPath, Array.from(dirtyMovedRefs), get, set, 180);
                        } else {
                            scheduleBackgroundBoardSync(140);
                            schedulePostMoveCopperDrc(pcbPath, get, set, 1500);
                        }
                    });
                }, 80);
            }
        },
        autoArrangePcb3d: async (options?: {
            scopeRefs?: string[];
            lockedRefs?: string[];
            sideMode?: PcbPlacementSideMode;
            densityMode?: PcbPlacementDensityMode;
        }): Promise<readonly Pcb3dFootprintMove[] | null> => {
            const state = get();
            const proj = state.project;
            if (!proj?.pcb_path || !isTauriRuntime()) return null;
            const pcbPath = proj.pcb_path;
            if (pendingAutoIncrementalRouteTimer) {
                clearTimeout(pendingAutoIncrementalRouteTimer);
                pendingAutoIncrementalRouteTimer = null;
            }
            if (pendingBoardGlbSyncTimer) {
                clearTimeout(pendingBoardGlbSyncTimer);
                pendingBoardGlbSyncTimer = null;
            }
            if (pendingDiskSyncTimer) {
                clearTimeout(pendingDiskSyncTimer);
                pendingDiskSyncTimer = null;
            }
            await flushPendingMovesToKicadPcb(pcbPath, get, set);
            try {
                lastInteractive3dPcbWriteMs = Date.now();
                const sideMode = options?.sideMode ?? state.pcbPlacementSideMode ?? 'top_only';
                const densityMode = options?.densityMode ?? state.pcbPlacementDensityMode ?? 'balanced';
                const res = await tauriInvoke<RustAutoArrange3dResult>('ecad_auto_arrange_pcb_3d', {
                    pcbPath,
                    lockedRefs: options?.lockedRefs ?? null,
                    scopeRefs: options?.scopeRefs && options.scopeRefs.length > 0 ? options.scopeRefs : null,
                    sideMode,
                    densityMode,
                });
                lastInteractive3dPcbWriteMs = Date.now();
                if (res?.footprints && res.footprints.length > 0) {
                    const cur = get();
                    if (cur.project?.pcb_path === pcbPath) {
                        set({
                            project: {
                                ...cur.project,
                                pcb_footprints: res.footprints,
                            },
                            pcbPlacementDirty: true,
                        });
                    }
                }
                const arrangedRefs: string[] = [];
                for (const m of res?.moves ?? []) {
                    const ref = String(m.reference ?? '').trim().toUpperCase();
                    if (ref) {
                        dirtyMovedRefs.add(ref);
                        arrangedRefs.push(ref);
                    }
                }
                if (arrangedRefs.length > 0) {
                    const rawAfterArrange =
                        (await tauriInvoke<string>('read_file', { path: pcbPath }).catch(() => '')) || '';
                    if (rawAfterArrange) {
                        preMovePcbSnapshotText = rawAfterArrange;
                        dispatchLiveCopperUpdated(pcbPath, rawAfterArrange);
                    }
                    scheduleAutoIncrementalRoute(pcbPath, arrangedRefs, get, set, 120);
                }
                if (proj.project_root) {
                    void fetchEcadGitHistory(proj.project_root, 'pcb', false);
                }
                return res?.moves ?? [];
            } catch (err) {
                console.warn('[ecadPcb3dPlacementActions] Rust 3D auto-arrange failed:', err);
                return null;
            }
        },
        runDeferredPcbRouting: async (options?: { stayIn3d?: boolean }): Promise<boolean> => {
            const state = get();
            const proj = state.project;
            if (!proj?.pcb_path || !isTauriRuntime()) {
                set({ pcbPlacementDirty: false, isRoutingDeferredPcb: false });
                return false;
            }
            if (state.isRoutingDeferredPcb) return false;
            const pcbPath = proj.pcb_path;
            const schPath = proj.root_sch_path;
            if (pendingAutoIncrementalRouteTimer) {
                clearTimeout(pendingAutoIncrementalRouteTimer);
                pendingAutoIncrementalRouteTimer = null;
            }
            if (pendingBoardGlbSyncTimer) {
                clearTimeout(pendingBoardGlbSyncTimer);
                pendingBoardGlbSyncTimer = null;
            }
            if (pendingDiskSyncTimer) {
                clearTimeout(pendingDiskSyncTimer);
                pendingDiskSyncTimer = null;
            }
            await flushPendingMovesToKicadPcb(pcbPath, get, set);
            set({
                isRoutingDeferredPcb: true,
                moveRouteStartedAtMs: Date.now(),
                moveRouteLabel: 'Routing board...',
                pcbPlacementDirty: false,
                isRendering: true,
                lastError: null,
            });
            try {
                const movedRefs = Array.from(dirtyMovedRefs);
                dirtyMovedRefs.clear();
                const rawPcb = (await tauriInvoke<string>('read_file', { path: pcbPath }).catch(() => '')) || '';
                const hasExistingCopperSegments = /\(segment\s+\(start\s+/.test(rawPcb);
                if (schPath) {
                    const callPcbEdit = async (action: string, params: Record<string, any> = {}) => {
                        lastInteractive3dPcbWriteMs = Date.now();
                        await invokeNativePcbEdit(pcbPath, action, params);
                    };
                    const useIncremental = hasExistingCopperSegments && movedRefs.length > 0;
                    await callPcbEdit('autoroute', {
                        sch_path: schPath,
                        engine: 'fastroute',
                        incremental: useIncremental,
                        ...(useIncremental ? { moved_refs: movedRefs } : {}),
                        apply: true,
                        best_effort_apply: true,
                        optimize: !useIncremental,
                        max_passes: useIncremental ? 10 : 20,
                        multi_start: useIncremental ? 1 : 4,
                        skip_post_chamfer: useIncremental,
                        skip_post_sync: true,
                    });
                    await callPcbEdit('place_silkscreen_refs', {}).catch(() => {});
                    const updatedRaw = (await tauriInvoke<string>('read_file', { path: pcbPath }).catch(() => '')) || '';
                    if (updatedRaw) {
                        preMovePcbSnapshotText = updatedRaw;
                        dispatchLiveCopperUpdated(pcbPath, updatedRaw);
                    }
                    await tauriInvoke('ecad_decompile_pcb_json', { pcbPath }).catch(() => {});
                }
                lastInteractive3dPcbWriteMs = 0;
                await get().refreshActiveProject(true, [pcbPath]);
                if (options?.stayIn3d || get().activeTab === 'pcb_3d') {
                    await get().renderPcb3d(true, { background: true });
                    void get().renderPcb2d(true, { background: true });
                } else {
                    await get().renderPcb2d(true, { background: true });
                    void get().renderPcb3d(true, { background: true });
                }
                if (proj.project_root) {
                    void fetchEcadGitHistory(proj.project_root, 'pcb', false);
                }
                set({
                    isRoutingDeferredPcb: false,
                    moveRouteStartedAtMs: null,
                    moveRouteLabel: null,
                    isRendering: false,
                });
                return true;
            } catch (err: any) {
                lastInteractive3dPcbWriteMs = 0;
                set({
                    isRoutingDeferredPcb: false,
                    moveRouteStartedAtMs: null,
                    moveRouteLabel: null,
                    isRendering: false,
                    lastError: err?.message || String(err),
                });
                return false;
            }
        },
    };
}

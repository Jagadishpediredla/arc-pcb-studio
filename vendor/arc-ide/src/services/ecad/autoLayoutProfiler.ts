/**
 * Internal End-to-End Auto Layout Profiler & UI Main-Thread Freeze/Stall Watchdog.
 *
 * Captures exact click-to-completion timings across all 8 stages, Stage 8 sub-steps
 * (open project, 3D GLB render, 2D SVG render, audit, queue waits), AND detects
 * UI freezes / "Not Responding" stalls via dual timer-drift + rAF frame-gap monitors.
 *
 * Persisted silently to `<project_root>/.arc_auto_layout_ui_profile.json` and
 * `window.__lastAutoLayoutUiProfile` for iterative performance debugging (zero UI clutter).
 */

import { isTauriRuntime, tauriInvoke } from '../ipc/tauriClient';

export interface UiStallEvent {
    startOffsetMs: number;
    durationMs: number;
    stage: number;
    phase: string;
    source: 'timer' | 'raf';
}

export interface UiProfileSpan {
    stage: number;
    name: string;
    startMs: number;
    endMs: number;
    durationMs: number;
    detail?: string | null;
}

export interface AutoLayoutUiProfileReport {
    projectRoot: string;
    startedAtIso: string;
    completedAtIso: string;
    totalClickToDoneMs: number;
    backendTotalMs: number | null;
    ipcOverheadMs: number | null;
    stage8TotalMs: number | null;
    auditMs: number | null;
    maxUiStallMs: number;
    totalUiStalledMs: number;
    uiStallCount: number;
    uiFreezeCountOver500ms: number;
    stalls: UiStallEvent[];
    spans: UiProfileSpan[];
    stages: Array<{ stage: number; label: string; durationMs: number; detail?: string | null }>;
}

const STALL_THRESHOLD_MS = 120;
const TIMER_TICK_MS = 50;

class AutoLayoutUiProfilerSession {
    readonly projectRoot: string;
    readonly startedAtEpochMs: number;
    readonly startedAtPerf: number;
    currentStage = 1;
    currentPhase = 'init';
    readonly spans: UiProfileSpan[] = [];
    readonly stalls: UiStallEvent[] = [];
    private timerId: ReturnType<typeof setInterval> | null = null;
    private rafId: number | null = null;
    private lastTimerPerf: number;
    private lastRafPerf: number;
    private stopped = false;

    constructor(projectRoot: string) {
        this.projectRoot = projectRoot;
        this.startedAtEpochMs = Date.now();
        this.startedAtPerf = typeof performance !== 'undefined' ? performance.now() : Date.now();
        this.lastTimerPerf = this.startedAtPerf;
        this.lastRafPerf = this.startedAtPerf;
        this.startWatchdogs();
    }

    private nowPerf(): number {
        return typeof performance !== 'undefined' ? performance.now() : Date.now();
    }

    private startWatchdogs() {
        this.timerId = setInterval(() => {
            if (this.stopped) return;
            const now = this.nowPerf();
            const gap = now - this.lastTimerPerf;
            this.lastTimerPerf = now;
            const blockedMs = Math.round(gap - TIMER_TICK_MS);
            if (blockedMs >= STALL_THRESHOLD_MS) {
                this.stalls.push({
                    startOffsetMs: Math.max(0, Math.round(now - gap - this.startedAtPerf)),
                    durationMs: blockedMs,
                    stage: this.currentStage,
                    phase: this.currentPhase,
                    source: 'timer',
                });
            }
        }, TIMER_TICK_MS);

        if (typeof requestAnimationFrame === 'function') {
            const onFrame = () => {
                if (this.stopped) return;
                const now = this.nowPerf();
                const gap = now - this.lastRafPerf;
                this.lastRafPerf = now;
                if (gap >= STALL_THRESHOLD_MS) {
                    const last = this.stalls[this.stalls.length - 1];
                    const offset = Math.max(0, Math.round(now - gap - this.startedAtPerf));
                    // Avoid double-counting the exact same freeze from both timer & rAF
                    if (!last || Math.abs(last.startOffsetMs - offset) > 80) {
                        this.stalls.push({
                            startOffsetMs: offset,
                            durationMs: Math.round(gap),
                            stage: this.currentStage,
                            phase: this.currentPhase,
                            source: 'raf',
                        });
                    }
                }
                this.rafId = requestAnimationFrame(onFrame);
            };
            this.rafId = requestAnimationFrame(onFrame);
        }
    }

    setStage(stage: number, phase: string) {
        this.currentStage = stage;
        this.currentPhase = phase;
    }

    startSpan(stage: number, name: string): (detail?: string | null) => number {
        const t0 = this.nowPerf();
        this.currentStage = stage;
        this.currentPhase = name;
        return (detail?: string | null) => {
            const t1 = this.nowPerf();
            const durationMs = Math.max(0, Math.round(t1 - t0));
            this.spans.push({
                stage,
                name,
                startMs: Math.max(0, Math.round(t0 - this.startedAtPerf)),
                endMs: Math.max(0, Math.round(t1 - this.startedAtPerf)),
                durationMs,
                detail: detail ?? null,
            });
            return durationMs;
        };
    }

    stopAndBuildReport(args: {
        backendTotalMs: number | null;
        ipcWallMs: number | null;
        stage8TotalMs: number | null;
        auditMs: number | null;
        stages: Array<{ stage: number; label: string; durationMs: number; detail?: string | null }>;
    }): AutoLayoutUiProfileReport {
        this.stopped = true;
        if (this.timerId !== null) {
            clearInterval(this.timerId);
            this.timerId = null;
        }
        if (this.rafId !== null && typeof cancelAnimationFrame === 'function') {
            cancelAnimationFrame(this.rafId);
            this.rafId = null;
        }
        const totalClickToDoneMs = Math.max(1, Math.round(this.nowPerf() - this.startedAtPerf));
        const maxUiStallMs = this.stalls.reduce((m, s) => Math.max(m, s.durationMs), 0);
        const totalUiStalledMs = this.stalls.reduce((sum, s) => sum + s.durationMs, 0);
        const uiFreezeCountOver500ms = this.stalls.filter((s) => s.durationMs >= 500).length;
        const ipcOverheadMs =
            args.ipcWallMs !== null && args.backendTotalMs !== null
                ? Math.max(0, Math.round(args.ipcWallMs - args.backendTotalMs))
                : null;

        return {
            projectRoot: this.projectRoot,
            startedAtIso: new Date(this.startedAtEpochMs).toISOString(),
            completedAtIso: new Date().toISOString(),
            totalClickToDoneMs,
            backendTotalMs: args.backendTotalMs,
            ipcOverheadMs,
            stage8TotalMs: args.stage8TotalMs,
            auditMs: args.auditMs,
            maxUiStallMs,
            totalUiStalledMs,
            uiStallCount: this.stalls.length,
            uiFreezeCountOver500ms,
            stalls: [...this.stalls].sort((a, b) => b.durationMs - a.durationMs).slice(0, 200),
            spans: this.spans,
            stages: args.stages,
        };
    }
}

let activeSession: AutoLayoutUiProfilerSession | null = null;

export function beginAutoLayoutUiProfile(projectRoot: string): AutoLayoutUiProfilerSession {
    if (activeSession) {
        activeSession.stopAndBuildReport({
            backendTotalMs: null,
            ipcWallMs: null,
            stage8TotalMs: null,
            auditMs: null,
            stages: [],
        });
    }
    activeSession = new AutoLayoutUiProfilerSession(projectRoot);
    return activeSession;
}

export function getActiveAutoLayoutUiProfiler(): AutoLayoutUiProfilerSession | null {
    return activeSession;
}

export async function finishAndPersistAutoLayoutUiProfile(args: {
    backendTotalMs: number | null;
    ipcWallMs: number | null;
    stage8TotalMs: number | null;
    auditMs: number | null;
    stages: Array<{ stage: number; label: string; durationMs: number; detail?: string | null }>;
}): Promise<AutoLayoutUiProfileReport | null> {
    const sess = activeSession;
    activeSession = null;
    if (!sess) return null;
    const report = sess.stopAndBuildReport(args);
    try {
        (window as any).__lastAutoLayoutUiProfile = report;
        console.info(
            `[AutoLayout][Profile] Click->Done=${(report.totalClickToDoneMs / 1000).toFixed(2)}s | Backend=${report.backendTotalMs ?? '?'}ms | Stage8=${report.stage8TotalMs ?? '?'}ms | Audit=${report.auditMs ?? '?'}ms | UI Stalls=${report.uiStallCount} (max=${report.maxUiStallMs}ms, freezes>=500ms=${report.uiFreezeCountOver500ms})`
        );
    } catch {}
    if (isTauriRuntime() && report.projectRoot) {
        await tauriInvoke('ecad_write_auto_layout_ui_profile', {
            projectRoot: report.projectRoot,
            report,
        }).catch(() => {});
    }
    return report;
}

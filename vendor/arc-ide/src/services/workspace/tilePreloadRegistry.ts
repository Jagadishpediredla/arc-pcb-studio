import type { TileId } from '../../types/core';
import { emitArcEvent } from '../events/arcEvents';
import { isTauriRuntime, tauriInvoke } from '../ipc/tauriClient';

export type TilePreloadTier =
    | 'eager'
    | 'simple-fast'
    | 'heavy-staged'
    | 'heavy-webgl'
    | 'heavy-pty'
    | 'heavy-suite'
    | 'heavy-storefront';

export interface TilePreloadSpec {
    id: TileId;
    tier: TilePreloadTier;
    /** True when pre-mounting offscreen (display:none) is lightweight and has zero PTY/WebGL side effects. */
    safeToPreMount: boolean;
    /** Async dynamic chunk loader(s) for the tile and its immediate lazy children. */
    loadChunks: () => Promise<unknown>;
}

export interface TilePreloadContext {
    projectPath?: string;
    boardFqbn?: string;
    ecadCandidatePath?: string | null;
    /** Currently active/restored tiles at boot; skipped from redundant background work. */
    activeTiles?: ReadonlySet<TileId>;
}

/** Reserves the launch window (0-1800ms) exclusively for restoring last opened chat and active tile. */
export const BOOT_CRITICAL_PATH_DELAY_MS = 1800;
/** Stagger between Phase 1 chunk prefetch and Phase 2 lightweight data warmups. */
export const DATA_WARMUP_STAGGER_MS = 350;
/** Delay after Phase 1 before heavy chunks & background circuit pre-open run (past 3000ms chat preload). */
export const HEAVY_WARMUP_AFTER_PHASE1_MS = 1600;

export interface IdleTileBurstOptions {
    bootSettleDelayMs?: number;
    dataWarmupStaggerMs?: number;
    heavyWarmupDelayMs?: number;
}

const noopChunk = () => Promise.resolve();

export const TILE_PRELOAD_SPECS: Record<TileId, TilePreloadSpec> = {
    'code': {
        id: 'code',
        tier: 'eager',
        safeToPreMount: false,
        loadChunks: noopChunk,
    },
    'tools': {
        id: 'tools',
        tier: 'simple-fast',
        safeToPreMount: true,
        loadChunks: () => import('../../components/Editor/ArduinoToolsTile'),
    },
    'hardware': {
        id: 'hardware',
        tier: 'simple-fast',
        safeToPreMount: true,
        loadChunks: () =>
            Promise.all([
                import('../../components/Tools/HardwareManager'),
                import('../../components/Tools/LibraryManager'),
                import('../../components/Tools/BoardPackageManager'),
                import('../../components/Tools/BoardInfo'),
            ]),
    },
    'tasks': {
        id: 'tasks',
        tier: 'simple-fast',
        safeToPreMount: true,
        loadChunks: () => import('../../components/Editor/TasksView'),
    },
    'search': {
        id: 'search',
        tier: 'simple-fast',
        safeToPreMount: true,
        loadChunks: () => import('../../components/Search/SearchArea'),
    },
    'source-control': {
        id: 'source-control',
        tier: 'simple-fast',
        safeToPreMount: true,
        loadChunks: () =>
            Promise.all([
                import('../../components/SourceControl/SourceControlArea'),
                import('../../components/Tools/CompilationHistory'),
            ]),
    },
    'command-center': {
        id: 'command-center',
        tier: 'simple-fast',
        safeToPreMount: true,
        loadChunks: () => import('../../components/Editor/CommandCenterView'),
    },
    'knowledge': {
        id: 'knowledge',
        tier: 'simple-fast',
        safeToPreMount: true,
        loadChunks: () => import('../../components/KnowledgeBase/DatasheetVault'),
    },
    'debugger': {
        id: 'debugger',
        tier: 'simple-fast',
        safeToPreMount: true,
        loadChunks: () => import('../../components/Editor/DebuggerPanel'),
    },
    'control': {
        id: 'control',
        tier: 'simple-fast',
        safeToPreMount: true,
        loadChunks: () => import('../../components/Editor/ControlPanel'),
    },
    'circuit': {
        id: 'circuit',
        tier: 'heavy-staged',
        safeToPreMount: false,
        loadChunks: () =>
            Promise.all([
                import('../../components/ecad/EcadWorkspace'),
                import('../../components/ecad/SchematicViewer'),
                import('../../components/ecad/Pcb2DViewer'),
                import('../../components/ecad/Pcb3DViewer'),
            ]),
    },
    'mcad': {
        id: 'mcad',
        tier: 'heavy-webgl',
        safeToPreMount: false,
        loadChunks: () =>
            Promise.all([
                import('../../components/mcad/McadWorkspace'),
                import('../../components/mcad/Mcad3DViewer'),
            ]),
    },
    'terminal': {
        id: 'terminal',
        tier: 'heavy-pty',
        safeToPreMount: false,
        loadChunks: () => import('../../components/Terminal/GlobalTerminal'),
    },
    'office': {
        id: 'office',
        tier: 'heavy-suite',
        safeToPreMount: false,
        loadChunks: () => import('../../../arc_office_suite'),
    },
    'extensions': {
        id: 'extensions',
        tier: 'heavy-storefront',
        safeToPreMount: false,
        loadChunks: () => import('../../components/ArcWorld/ArcWorld'),
    },
};

export const SIMPLE_FAST_TILE_PRIORITY: TileId[] = [
    'tools',
    'hardware',
    'tasks',
    'source-control',
    'search',
    'knowledge',
    'command-center',
    'debugger',
    'control',
];

export const HEAVY_TILE_PRELOAD_PRIORITY: TileId[] = [
    'circuit',
    'terminal',
    'mcad',
    'office',
    'extensions',
];

const IDLE_HEAVY_TILES: TileId[] = ['circuit', 'terminal', 'mcad'];
const chunkPromises = new Map<TileId, Promise<void>>();
const warmedDataKeys = new Set<string>();

export function isSimpleFastTile(tileId: TileId): boolean {
    return Boolean(TILE_PRELOAD_SPECS[tileId]?.safeToPreMount);
}

/**
 * Computes deterministic pre-mount order for safe, lightweight tiles present inside a pane
 * (excludes heavy WebGL/PTY panels and already-mounted tiles).
 */
export function getSimpleFastPreMountOrder(
    tiles: readonly TileId[],
    alreadyMounted: ReadonlySet<TileId>
): TileId[] {
    const allowed = new Set(tiles);
    const ordered: TileId[] = [];
    for (const id of SIMPLE_FAST_TILE_PRIORITY) {
        if (allowed.has(id) && !alreadyMounted.has(id) && isSimpleFastTile(id)) {
            ordered.push(id);
        }
    }
    return ordered;
}

export function preloadTileChunks(tileId: TileId): Promise<void> {
    const existing = chunkPromises.get(tileId);
    if (existing) return existing;
    const spec = TILE_PRELOAD_SPECS[tileId];
    if (!spec) return Promise.resolve();
    const p = Promise.resolve()
        .then(() => spec.loadChunks())
        .then(() => undefined)
        .catch(() => {
            if (chunkPromises.get(tileId) === p) chunkPromises.delete(tileId);
        });
    chunkPromises.set(tileId, p);
    return p;
}

let rustWarmupLastKey = '';
let rustWarmupInFlight: Promise<void> | null = null;

export async function triggerRustWorkspaceWarmup(context?: TilePreloadContext): Promise<void> {
    if (!isTauriRuntime()) return;
    const key = `${context?.projectPath || ''}::${context?.ecadCandidatePath || ''}`;
    if (rustWarmupInFlight && rustWarmupLastKey === key) return rustWarmupInFlight;
    if (rustWarmupLastKey === key && warmedDataKeys.has(`rust::${key}`)) return;

    rustWarmupLastKey = key;
    const run = tauriInvoke('warmup_workspace_panels', {
        projectRoot: context?.projectPath || null,
        ecadCandidatePath: context?.ecadCandidatePath || null,
    })
        .then(() => {
            warmedDataKeys.add(`rust::${key}`);
        })
        .catch(() => undefined)
        .finally(() => {
            if (rustWarmupInFlight === run) rustWarmupInFlight = null;
        });

    rustWarmupInFlight = run;
    return run;
}

export async function warmupTileData(tileId: TileId, context?: TilePreloadContext): Promise<void> {
    const scope = `${tileId}::${context?.projectPath || ''}::${context?.boardFqbn || ''}`;
    if (warmedDataKeys.has(scope)) return;
    warmedDataKeys.add(scope);

    try {
        if (tileId === 'tools') {
            if (context?.boardFqbn) {
                const { warmBoardConfig } = await import('../../components/Tools/useBoardConfig');
                await warmBoardConfig(context.boardFqbn);
            }
            return;
        }

        if (tileId === 'hardware') {
            if (isTauriRuntime()) {
                await tauriInvoke('warm_hardware_catalog').catch(() => undefined);
            }
            return;
        }

        if (tileId === 'tasks') {
            const { artifactManager } = await import('../ArtifactManager');
            await artifactManager.getTask().catch(() => undefined);
            return;
        }

        if (tileId === 'knowledge') {
            if (!isTauriRuntime()) return;
            const { datasheetHunter } = await import('../DatasheetHunterService');
            await datasheetHunter.loadDatasheets().catch(() => undefined);
            return;
        }

        if (tileId === 'circuit') {
            const { resolveStartupEcadCandidate, useEcadStore } = await import('../../stores/ecadStore');
            const store = useEcadStore.getState();
            if (!store.dependencyReport && !store.isCheckingDeps && isTauriRuntime()) {
                void store.checkDependencies();
            }
            if (!store.project && context?.projectPath && isTauriRuntime()) {
                const { useFileZustandStore } = await import('../../store/FileStore');
                const fState = useFileZustandStore.getState();
                const resolution = resolveStartupEcadCandidate({
                    workspaceProjectPath: context.projectPath,
                    workspaceFiles: fState.files,
                    isFilesReady: fState.isFilesReady,
                });
                if (resolution.candidatePath && !resolution.waitForFiles) {
                    await store.openProject(resolution.candidatePath, {
                        preferredTab: resolution.savedSession?.activeTab,
                        preferredSheetIndex: resolution.savedSession?.activeSheetIndex,
                        silent: true,
                    });
                }
            }
        }
    } catch {
        warmedDataKeys.delete(scope);
    }
}

/**
 * Instant hover/focus burst: loads chunks, warms data, and pre-mounts safe lightweight
 * tiles before pointer click finishes (~80-150ms ahead of user click).
 */
export function preloadTileOnIntent(tileId: TileId, context?: TilePreloadContext): void {
    void preloadTileChunks(tileId);
    void warmupTileData(tileId, context);
    if (isSimpleFastTile(tileId) && typeof window !== 'undefined') {
        emitArcEvent('arc-ui-bridge-mount-tile', { tileId });
    }
}

export function resetTilePreloadTestState(): void {
    chunkPromises.clear();
    warmedDataKeys.clear();
    rustWarmupLastKey = '';
    rustWarmupInFlight = null;
}

/**
 * Runs tiered idle warmup across all 15 tiles AFTER the critical startup window settles:
 *   Window 0 (0..1800ms): 100% reserved for restoring last opened chat & active tile (0 background burst work)
 *   Phase 1 (~1800ms + idle): prefetch simple-fast chunks (skipping active tiles) + trigger Rust parallel warmup
 *   Phase 2 (~2150ms): warm lightweight tile data caches (hardware, tools, tasks, vcs, knowledge)
 *   Phase 3 (~3400ms): queue local editor chunks. Office and the storefront load on intent.
 */
export function startIdleTilePreloadBurst(
    context?: TilePreloadContext,
    options?: IdleTileBurstOptions
): () => void {
    if (typeof window === 'undefined') return () => {};

    const bootSettleDelayMs = options?.bootSettleDelayMs ?? BOOT_CRITICAL_PATH_DELAY_MS;
    const dataWarmupStaggerMs = options?.dataWarmupStaggerMs ?? DATA_WARMUP_STAGGER_MS;
    const heavyWarmupDelayMs = options?.heavyWarmupDelayMs ?? HEAVY_WARMUP_AFTER_PHASE1_MS;

    let cancelled = false;
    let phase1IdleHandle: number | ReturnType<typeof setTimeout> | null = null;
    const timers: Array<ReturnType<typeof setTimeout>> = [];
    const rIC = (window as any).requestIdleCallback as
        | ((cb: () => void, opts?: { timeout?: number }) => number)
        | undefined;
    const cIC = (window as any).cancelIdleCallback as ((id: number) => void) | undefined;

    const runBurst = () => {
        if (cancelled) return;
        const active = context?.activeTiles;

        for (const id of SIMPLE_FAST_TILE_PRIORITY) {
            if (!active?.has(id)) {
                void preloadTileChunks(id);
            }
        }
        void triggerRustWorkspaceWarmup(context);

        const t2 = setTimeout(() => {
            if (cancelled) return;
            void Promise.allSettled([
                warmupTileData('tools', context),
                warmupTileData('hardware', context),
                warmupTileData('tasks', context),
                warmupTileData('knowledge', context),
            ]);
        }, dataWarmupStaggerMs);
        timers.push(t2);

        const t3 = setTimeout(() => {
            if (cancelled) return;
            for (const id of IDLE_HEAVY_TILES) {
                if (!active?.has(id)) {
                    void preloadTileChunks(id);
                }
            }
        }, heavyWarmupDelayMs);
        timers.push(t3);
    };

    const bootTimer = setTimeout(() => {
        if (cancelled) return;
        if (typeof rIC === 'function') {
            phase1IdleHandle = rIC(runBurst, { timeout: 1000 });
        } else {
            const fallbackTimer = setTimeout(runBurst, 50);
            phase1IdleHandle = fallbackTimer;
            timers.push(fallbackTimer);
        }
    }, bootSettleDelayMs);
    timers.push(bootTimer);

    return () => {
        cancelled = true;
        if (phase1IdleHandle !== null) {
            if (typeof rIC === 'function' && typeof cIC === 'function') {
                cIC(phase1IdleHandle as number);
            } else {
                clearTimeout(phase1IdleHandle as ReturnType<typeof setTimeout>);
            }
        }
        for (const t of timers) {
            clearTimeout(t);
        }
    };
}

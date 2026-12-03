import { create } from 'zustand';

export type DownloadJobStatus = 'running' | 'completed' | 'error';

export interface DownloadProgressUpdate {
    percent?: number | null;
    stage?: string;
    downloadedBytes?: number;
    totalBytes?: number | null;
}

export interface DownloadJob {
    id: string;
    title: string;
    subtitle?: string;
    icon: string;
    status: DownloadJobStatus;
    percent: number | null;
    stage: string;
    downloadedBytes?: number;
    totalBytes?: number | null;
    error?: string | null;
    startedAt: number;
    updatedAt: number;
    finishedAt?: number;
    hideFromGlobalHeader?: boolean;
}

export interface StartDownloadConfig {
    id: string;
    title: string;
    subtitle?: string;
    icon: string;
    initialStage?: string;
    hideFromGlobalHeader?: boolean;
}

export interface DownloadRunnerContext {
    updateProgress: (patch: DownloadProgressUpdate) => void;
}

interface DownloadManagerState {
    jobs: Record<string, DownloadJob>;
    jobOrder: string[];
    isModalOpen: boolean;
    isMinimized: boolean;

    startDownload: <T>(
        config: StartDownloadConfig,
        runner: (ctx: DownloadRunnerContext) => Promise<T>,
        onRetry?: () => void
    ) => Promise<T>;
    minimizeModal: () => void;
    restoreModal: () => void;
    closeModal: () => void;
    dismissJob: (id: string) => void;
    retryJob: (id: string) => void;
    failStaleRunningJobs: (maxSilentMs?: number) => void;
}

// Non-serializable runtime maps kept outside reactive Zustand state
const retryHandlers = new Map<string, () => void>();
const inflightPromises = new Map<string, Promise<any>>();
const watchdogTimers = new Map<string, ReturnType<typeof setTimeout>>();

// Hard upper-bound silence guard (12 minutes without any progress update or settlement)
const DEFAULT_STALE_TIMEOUT_MS = 12 * 60 * 1000;

function clearWatchdog(id: string): void {
    const t = watchdogTimers.get(id);
    if (t) {
        clearTimeout(t);
        watchdogTimers.delete(id);
    }
}

export const useDownloadManagerStore = create<DownloadManagerState>((set, get) => {
    const scheduleWatchdog = (id: string, timeoutMs = DEFAULT_STALE_TIMEOUT_MS) => {
        clearWatchdog(id);
        const timer = setTimeout(() => {
            const job = get().jobs[id];
            if (!job || job.status !== 'running') return;
            inflightPromises.delete(id);
            set((state) => {
                const current = state.jobs[id];
                if (!current || current.status !== 'running') return state;
                return {
                    jobs: {
                        ...state.jobs,
                        [id]: {
                            ...current,
                            status: 'error',
                            error: 'Download timed out with no response from installer.',
                            stage: 'Timed out',
                            updatedAt: Date.now(),
                            finishedAt: Date.now(),
                        },
                    },
                    // Auto-open popup on error so it never gets stuck silently in the header
                    isModalOpen: true,
                    isMinimized: false,
                };
            });
        }, timeoutMs);
        watchdogTimers.set(id, timer);
    };

    return {
        jobs: {},
        jobOrder: [],
        isModalOpen: false,
        isMinimized: false,

        startDownload: async <T,>(
            config: StartDownloadConfig,
            runner: (ctx: DownloadRunnerContext) => Promise<T>,
            onRetry?: () => void
        ): Promise<T> => {
            const { id } = config;
            const existingPromise = inflightPromises.get(id);
            const existingJob = get().jobs[id];
            if (existingPromise && existingJob?.status === 'running') {
                // Already running — surface the progress popup instead of duplicating
                set({ isModalOpen: true, isMinimized: false });
                return existingPromise as Promise<T>;
            }

            if (onRetry) {
                retryHandlers.set(id, onRetry);
            } else {
                retryHandlers.delete(id);
            }

            const now = Date.now();
            const newJob: DownloadJob = {
                id,
                title: config.title,
                subtitle: config.subtitle,
                icon: config.icon,
                status: 'running',
                percent: null,
                stage: config.initialStage || 'Starting download...',
                downloadedBytes: undefined,
                totalBytes: null,
                error: null,
                startedAt: now,
                updatedAt: now,
                finishedAt: undefined,
                hideFromGlobalHeader: Boolean(config.hideFromGlobalHeader),
            };

            set((state) => ({
                jobs: { ...state.jobs, [id]: newJob },
                jobOrder: state.jobOrder.includes(id)
                    ? [id, ...state.jobOrder.filter((x) => x !== id)]
                    : [id, ...state.jobOrder],
                isModalOpen: true,
                isMinimized: false,
            }));

            scheduleWatchdog(id);

            const updateProgress = (patch: DownloadProgressUpdate) => {
                scheduleWatchdog(id);
                set((state) => {
                    const current = state.jobs[id];
                    if (!current || current.status !== 'running') return state;
                    const clampedPct =
                        typeof patch.percent === 'number'
                            ? Math.max(0, Math.min(100, Math.round(patch.percent)))
                            : patch.percent === null
                              ? null
                              : current.percent;
                    return {
                        jobs: {
                            ...state.jobs,
                            [id]: {
                                ...current,
                                percent: clampedPct,
                                stage: patch.stage ?? current.stage,
                                downloadedBytes:
                                    patch.downloadedBytes !== undefined
                                        ? patch.downloadedBytes
                                        : current.downloadedBytes,
                                totalBytes:
                                    patch.totalBytes !== undefined ? patch.totalBytes : current.totalBytes,
                                updatedAt: Date.now(),
                            },
                        },
                    };
                });
            };

            const execution = (async (): Promise<T> => {
                try {
                    const result = await runner({ updateProgress });
                    clearWatchdog(id);
                    const doneAt = Date.now();
                    set((state) => {
                        const current = state.jobs[id];
                        if (!current) return state;
                        return {
                            jobs: {
                                ...state.jobs,
                                [id]: {
                                    ...current,
                                    status: 'completed',
                                    percent: 100,
                                    stage: 'Installed and verified',
                                    error: null,
                                    updatedAt: doneAt,
                                    finishedAt: doneAt,
                                },
                            },
                        };
                    });
                    return result;
                } catch (err: any) {
                    clearWatchdog(id);
                    const failAt = Date.now();
                    const message = err?.message ? String(err.message) : String(err || 'Download failed');
                    set((state) => {
                        const current = state.jobs[id];
                        if (!current) return state;
                        return {
                            jobs: {
                                ...state.jobs,
                                [id]: {
                                    ...current,
                                    status: 'error',
                                    error: message,
                                    stage: 'Installation failed',
                                    updatedAt: failAt,
                                    finishedAt: failAt,
                                },
                            },
                            // Surface modal on error so failed jobs never remain stuck on the header
                            isModalOpen: true,
                            isMinimized: false,
                        };
                    });
                    throw err;
                } finally {
                    clearWatchdog(id);
                    inflightPromises.delete(id);
                }
            })();

            inflightPromises.set(id, execution);
            return execution;
        },

        minimizeModal: () => {
            const hasJobs = get().jobOrder.length > 0;
            if (!hasJobs) {
                set({ isModalOpen: false, isMinimized: false });
                return;
            }
            set({ isModalOpen: false, isMinimized: true });
        },

        restoreModal: () => {
            if (get().jobOrder.length === 0) {
                set({ isModalOpen: false, isMinimized: false });
                return;
            }
            set({ isModalOpen: true, isMinimized: false });
        },

        closeModal: () => {
            const state = get();
            const anyRunning = state.jobOrder.some((id) => state.jobs[id]?.status === 'running');
            // Never allow full close while a download is actively running — minimize instead
            if (anyRunning) {
                set({ isModalOpen: false, isMinimized: true });
                return;
            }
            // All jobs are completed or errored — clear everything cleanly so header never holds stale state
            for (const id of state.jobOrder) {
                clearWatchdog(id);
                retryHandlers.delete(id);
                inflightPromises.delete(id);
            }
            set({
                jobs: {},
                jobOrder: [],
                isModalOpen: false,
                isMinimized: false,
            });
        },

        dismissJob: (id: string) => {
            const state = get();
            const target = state.jobs[id];
            if (!target || target.status === 'running') return;
            clearWatchdog(id);
            retryHandlers.delete(id);
            inflightPromises.delete(id);
            const nextJobs = { ...state.jobs };
            delete nextJobs[id];
            const nextOrder = state.jobOrder.filter((x) => x !== id);
            set({
                jobs: nextJobs,
                jobOrder: nextOrder,
                isModalOpen: nextOrder.length === 0 ? false : state.isModalOpen,
                isMinimized: nextOrder.length === 0 ? false : state.isMinimized,
            });
        },

        retryJob: (id: string) => {
            const handler = retryHandlers.get(id);
            if (handler) {
                handler();
            }
        },

        failStaleRunningJobs: (maxSilentMs = DEFAULT_STALE_TIMEOUT_MS) => {
            const now = Date.now();
            set((state) => {
                let changed = false;
                const nextJobs = { ...state.jobs };
                for (const id of state.jobOrder) {
                    const job = nextJobs[id];
                    if (
                        job &&
                        job.status === 'running' &&
                        (!inflightPromises.has(id) || now - job.updatedAt > maxSilentMs)
                    ) {
                        clearWatchdog(id);
                        inflightPromises.delete(id);
                        nextJobs[id] = {
                            ...job,
                            status: 'error',
                            error: 'Download interrupted before completion.',
                            stage: 'Interrupted',
                            updatedAt: now,
                            finishedAt: now,
                        };
                        changed = true;
                    }
                }
                if (!changed) return state;
                return {
                    jobs: nextJobs,
                    isModalOpen: true,
                    isMinimized: false,
                };
            });
        },
    };
});

export function formatBytesCompact(bytes?: number | null): string {
    if (!bytes || bytes <= 0) return '';
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
    if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
    return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

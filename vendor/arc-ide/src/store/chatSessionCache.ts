import { ChatMessage } from '../types';
import { ChatSession } from '../database/LocalDB';
import { StreamBuffer } from '../hooks/useTokenBuffer';
import { readStorageJson, writeStorageJson } from '../services/storage/workspaceStorage';
import {
    loadChatBootSnapshot,
    loadUnreadCompletedSessions,
    persistProjectActiveSessionKeys,
    collectProjectSessionsForRemoval,
    purgeSessionStorageKeys,
    resolveBootActiveSessionId,
    saveChatBootSnapshot,
    saveUnreadCompletedSessions,
} from './chatCache/chatBootPersistence';
import {
    loadSingleSessionFromStorageOrDisk,
    preloadRecentUnwarmedSessions,
    runBulkSQLiteHydration,
} from './chatCache/chatDiskLoader';

export { normalizeSessionMessages } from './chatCache/chatMessageNormalizer';
export const INITIAL_BOTTOM_WINDOW = 20;

export interface SessionUsageEntry {
    normal_input: number;
    cached_input: number;
    output_tokens: number;
    total_tokens: number;
    timestamp?: number;
}

class ChatSessionCache {
    private messageMap = new Map<string, ChatMessage[]>();
    private scrollMap = new Map<string, number>();
    private visibleCountMap = new Map<string, number>();
    private inflightMap = new Map<string, Promise<ChatMessage[]>>();
    private sqliteHydrated = false;
    private sqliteHydrationPromise: Promise<void> | null = null;

    private lastGlobalSessionId = '';
    private activeSessionByProject = new Map<string, string>();
    private recentBootSessions: string[] = [];
    private bootPartialSessions = new Set<string>();
    private bootPersistTimer: ReturnType<typeof setTimeout> | null = null;
    private static readonly MAX_RAM_SESSIONS = 200;

    private runningSessions = new Set<string>();
    private unreadCompletedSessions = new Set<string>();
    private abortControllers = new Map<string, AbortController>();
    private streamingMsgIds = new Map<string, string>();
    private streamBuffers = new Map<string, StreamBuffer>();
    private statusListeners = new Set<() => void>();
    private sessionUsageMap = new Map<string, SessionUsageEntry>();
    private resetEpochMap = new Map<string, number>();

    constructor() {
        if (typeof window !== 'undefined') {
            this.unreadCompletedSessions = loadUnreadCompletedSessions();
            this.lastGlobalSessionId = loadChatBootSnapshot(
                this.activeSessionByProject,
                this.messageMap,
                this.bootPartialSessions,
                this.recentBootSessions
            );
            window.addEventListener('beforeunload', () => this.flushBootSnapshotSync());
            void this.hydrateAllFromSQLite();
        }
    }

    public setSessionUsage(
        sessionId: string,
        usage: { normal_input: number; cached_input: number; output_tokens: number; total_tokens?: number }
    ) {
        if (!sessionId) return;
        const entry: SessionUsageEntry = {
            normal_input: usage.normal_input || 0,
            cached_input: usage.cached_input || 0,
            output_tokens: usage.output_tokens || 0,
            total_tokens:
                usage.total_tokens ||
                (usage.normal_input || 0) + (usage.cached_input || 0) + (usage.output_tokens || 0),
            timestamp: Date.now(),
        };
        this.sessionUsageMap.set(sessionId, entry);
        if (typeof window !== 'undefined') {
            writeStorageJson(`arc:session_usage:${sessionId}`, entry);
        }
    }

    public getSessionUsage(sessionId: string): SessionUsageEntry | null {
        if (!sessionId) return null;
        if (this.sessionUsageMap.has(sessionId)) {
            return this.sessionUsageMap.get(sessionId)!;
        }
        if (typeof window !== 'undefined') {
            const parsed = readStorageJson<SessionUsageEntry | null>(`arc:session_usage:${sessionId}`, null);
            if (parsed) {
                this.sessionUsageMap.set(sessionId, parsed);
                return parsed;
            }
        }
        return null;
    }

    private scheduleBootSnapshotPersist(): void {
        if (typeof window === 'undefined') return;
        if (this.bootPersistTimer) clearTimeout(this.bootPersistTimer);
        this.bootPersistTimer = setTimeout(() => {
            this.bootPersistTimer = null;
            this.flushBootSnapshotSync();
        }, 250);
    }

    public flushBootSnapshotSync(): void {
        if (this.bootPersistTimer) {
            clearTimeout(this.bootPersistTimer);
            this.bootPersistTimer = null;
        }
        saveChatBootSnapshot(
            this.lastGlobalSessionId,
            this.activeSessionByProject,
            this.messageMap,
            this.recentBootSessions
        );
    }

    setActiveSessionForProject(projectId: string, sessionId: string): void {
        if (!sessionId) return;
        if (!projectId || !projectId.includes('::__')) {
            this.lastGlobalSessionId = sessionId;
        }
        if (projectId) {
            this.activeSessionByProject.set(projectId, sessionId);
            const norm = projectId.replace(/\\/g, '/').toLowerCase();
            const base = norm.split('/').filter(Boolean).pop() || norm;
            this.activeSessionByProject.set(norm, sessionId);
            this.activeSessionByProject.set(base, sessionId);
            persistProjectActiveSessionKeys(projectId, sessionId);
        }
        this.recentBootSessions = [
            sessionId,
            ...this.recentBootSessions.filter((id) => id !== sessionId),
        ].slice(0, 8);
        this.flushBootSnapshotSync();
    }

    getBootActiveSessionId(projectId?: string): string {
        return resolveBootActiveSessionId(projectId, this.activeSessionByProject, this.lastGlobalSessionId);
    }

    getBootMessages(projectId?: string): ChatMessage[] {
        const sid = this.getBootActiveSessionId(projectId);
        return sid ? this.messageMap.get(sid) || [] : [];
    }

    private notifyStatusListeners(): void {
        this.statusListeners.forEach((cb) => {
            try {
                cb();
            } catch {
                // Ignore listener error
            }
        });
    }

    subscribeStatus(cb: () => void): () => void {
        this.statusListeners.add(cb);
        return () => {
            this.statusListeners.delete(cb);
        };
    }

    isBootPartial(sessionId: string): boolean {
        return Boolean(sessionId && this.bootPartialSessions.has(sessionId));
    }

    get(sessionId: string): ChatMessage[] | undefined {
        return sessionId ? this.messageMap.get(sessionId) : undefined;
    }

    has(sessionId: string): boolean {
        return Boolean(sessionId && this.messageMap.has(sessionId));
    }

    getResetEpoch(sessionId: string): number {
        return sessionId ? (this.resetEpochMap.get(sessionId) || 0) : 0;
    }

    isSessionResetSince(sessionId: string, epoch?: number): boolean {
        if (!sessionId || epoch === undefined) return false;
        return this.getResetEpoch(sessionId) !== epoch;
    }

    /**
     * Synchronously resets a canonical single session in-place (aborts any active run,
     * bumps monotonic reset epoch so in-flight writers cannot resurrect pre-clear messages,
     * clears RAM cache to [], and flushes boot snapshot immediately).
     */
    resetSessionInPlace(sessionId: string): number {
        if (!sessionId) return 0;
        const nextEpoch = (this.resetEpochMap.get(sessionId) || 0) + 1;
        this.resetEpochMap.set(sessionId, nextEpoch);
        this.inflightMap.delete(sessionId);
        this.runningSessions.delete(sessionId);
        this.bootPartialSessions.delete(sessionId);
        const ctrl = this.abortControllers.get(sessionId);
        if (ctrl) {
            try { ctrl.abort(); } catch {}
            this.abortControllers.delete(sessionId);
        }
        this.streamingMsgIds.delete(sessionId);
        const buf = this.streamBuffers.get(sessionId);
        if (buf) {
            buf.reset();
            this.streamBuffers.delete(sessionId);
        }
        if (this.unreadCompletedSessions.delete(sessionId)) {
            saveUnreadCompletedSessions(this.unreadCompletedSessions);
        }
        this.messageMap.set(sessionId, []);
        this.flushBootSnapshotSync();
        this.notifyStatusListeners();
        return nextEpoch;
    }

    private enforceRamLruLimit(): void {
        if (this.messageMap.size <= ChatSessionCache.MAX_RAM_SESSIONS) return;
        const protectedIds = new Set<string>([
            this.lastGlobalSessionId,
            ...Array.from(this.activeSessionByProject.values()),
            ...Array.from(this.runningSessions),
            ...this.recentBootSessions,
        ]);
        for (const key of this.messageMap.keys()) {
            if (this.messageMap.size <= ChatSessionCache.MAX_RAM_SESSIONS) break;
            if (!protectedIds.has(key)) {
                this.messageMap.delete(key);
            }
        }
    }

    set(sessionId: string, messages: ChatMessage[]): void {
        if (!sessionId) return;
        this.bootPartialSessions.delete(sessionId);
        this.messageMap.delete(sessionId);
        this.messageMap.set(sessionId, messages);
        this.enforceRamLruLimit();
        this.recentBootSessions = [
            sessionId,
            ...this.recentBootSessions.filter((id) => id !== sessionId),
        ].slice(0, 8);
        this.scheduleBootSnapshotPersist();
    }

    updateMessages(
        sessionId: string,
        updater: ChatMessage[] | ((prev: ChatMessage[]) => ChatMessage[]),
        options?: { live?: boolean },
    ): ChatMessage[] {
        if (!sessionId) return [];
        this.bootPartialSessions.delete(sessionId);
        const prev = this.messageMap.get(sessionId) || [];
        const next = typeof updater === 'function' ? updater(prev) : updater;
        this.messageMap.set(sessionId, next);
        if (!options?.live && next !== prev) this.scheduleBootSnapshotPersist();
        return next;
    }

    delete(sessionId: string): void {
        if (!sessionId) return;
        this.messageMap.delete(sessionId);
        this.scrollMap.delete(sessionId);
        this.visibleCountMap.delete(sessionId);
        this.inflightMap.delete(sessionId);
        this.runningSessions.delete(sessionId);
        this.bootPartialSessions.delete(sessionId);
        this.recentBootSessions = this.recentBootSessions.filter((id) => id !== sessionId);
        if (this.lastGlobalSessionId === sessionId) {
            this.lastGlobalSessionId = '';
        }
        for (const [pid, sid] of this.activeSessionByProject.entries()) {
            if (sid === sessionId) {
                this.activeSessionByProject.delete(pid);
            }
        }
        purgeSessionStorageKeys(sessionId);
        if (typeof window !== 'undefined' && (window as any).__arcActiveSessionId__ === sessionId) {
            (window as any).__arcActiveSessionId__ = '';
        }
        this.flushBootSnapshotSync();
        if (this.unreadCompletedSessions.delete(sessionId)) {
            saveUnreadCompletedSessions(this.unreadCompletedSessions);
        }
        const ctrl = this.abortControllers.get(sessionId);
        if (ctrl) {
            ctrl.abort();
            this.abortControllers.delete(sessionId);
        }
        this.streamingMsgIds.delete(sessionId);
        const buf = this.streamBuffers.get(sessionId);
        if (buf) {
            buf.reset();
            this.streamBuffers.delete(sessionId);
        }
        this.notifyStatusListeners();
    }

    deleteProjectSessions(projectId: string, sessionIds: string[] = []): void {
        const toDelete = collectProjectSessionsForRemoval(projectId, sessionIds, this.activeSessionByProject);
        for (const sid of toDelete) {
            this.delete(sid);
        }
        this.flushBootSnapshotSync();
    }

    getScrollTop(sessionId: string): number | undefined {
        return sessionId ? this.scrollMap.get(sessionId) : undefined;
    }

    setScrollTop(sessionId: string, scrollTop: number): void {
        if (sessionId) this.scrollMap.set(sessionId, scrollTop);
    }

    getVisibleCount(sessionId: string, defaultWindow: number = INITIAL_BOTTOM_WINDOW): number {
        return sessionId ? (this.visibleCountMap.get(sessionId) ?? defaultWindow) : defaultWindow;
    }

    setVisibleCount(sessionId: string, count: number): void {
        if (sessionId) this.visibleCountMap.set(sessionId, count);
    }

    setSessionRunning(sessionId: string, isRunning: boolean): void {
        if (!sessionId) return;
        let changed = false;
        if (isRunning) {
            if (!this.runningSessions.has(sessionId)) {
                this.runningSessions.add(sessionId);
                changed = true;
            }
            if (this.unreadCompletedSessions.delete(sessionId)) {
                saveUnreadCompletedSessions(this.unreadCompletedSessions);
                changed = true;
            }
        } else if (this.runningSessions.delete(sessionId)) {
            changed = true;
        }
        if (changed) {
            this.notifyStatusListeners();
            if (typeof window !== 'undefined') {
                window.dispatchEvent(
                    new CustomEvent('arc-agent-session-status', { detail: { sessionId, isRunning } })
                );
            }
        }
    }

    isSessionRunning(sessionId: string): boolean {
        return Boolean(sessionId && this.runningSessions.has(sessionId));
    }

    getRunningSessions(): Set<string> {
        return new Set(this.runningSessions);
    }

    markSessionCompleted(sessionId: string, activeViewedSessionId?: string): void {
        if (!sessionId) return;
        this.runningSessions.delete(sessionId);
        const currentViewed =
            activeViewedSessionId ??
            (typeof window !== 'undefined' ? (window as any).__arcActiveSessionId__ : '');
        if (currentViewed !== sessionId) {
            this.unreadCompletedSessions.add(sessionId);
            saveUnreadCompletedSessions(this.unreadCompletedSessions);
        }
        this.notifyStatusListeners();
        if (typeof window !== 'undefined') {
            window.dispatchEvent(
                new CustomEvent('arc-agent-session-status', {
                    detail: {
                        sessionId,
                        isRunning: false,
                        hasUnreadCompletion: currentViewed !== sessionId,
                    },
                })
            );
        }
    }

    markSessionSeen(sessionId: string): void {
        if (!sessionId) return;
        if (this.unreadCompletedSessions.delete(sessionId)) {
            saveUnreadCompletedSessions(this.unreadCompletedSessions);
            this.notifyStatusListeners();
            if (typeof window !== 'undefined') {
                window.dispatchEvent(
                    new CustomEvent('arc-agent-session-status', {
                        detail: {
                            sessionId,
                            isRunning: this.runningSessions.has(sessionId),
                            hasUnreadCompletion: false,
                        },
                    })
                );
            }
        }
    }

    hasUnreadCompletion(sessionId: string): boolean {
        return Boolean(sessionId && this.unreadCompletedSessions.has(sessionId));
    }

    getUnreadCompletedSessions(): Set<string> {
        return new Set(this.unreadCompletedSessions);
    }

    getOrCreateStreamBuffer(sessionId: string): StreamBuffer {
        let buf = this.streamBuffers.get(sessionId);
        if (!buf) {
            buf = new StreamBuffer();
            this.streamBuffers.set(sessionId, buf);
        }
        return buf;
    }

    getStreamBuffer(sessionId: string): StreamBuffer | undefined {
        return sessionId ? this.streamBuffers.get(sessionId) : undefined;
    }

    setAbortController(sessionId: string, controller: AbortController | null): void {
        if (!sessionId) return;
        if (controller) this.abortControllers.set(sessionId, controller);
        else this.abortControllers.delete(sessionId);
    }

    getAbortController(sessionId: string): AbortController | undefined {
        return sessionId ? this.abortControllers.get(sessionId) : undefined;
    }

    setStreamingMsgId(sessionId: string, msgId: string | null): void {
        if (!sessionId) return;
        if (msgId) this.streamingMsgIds.set(sessionId, msgId);
        else this.streamingMsgIds.delete(sessionId);
    }

    getStreamingMsgId(sessionId: string): string | undefined {
        return sessionId ? this.streamingMsgIds.get(sessionId) : undefined;
    }

    async hydrateAllFromSQLite(): Promise<void> {
        if (this.sqliteHydrated) return;
        if (this.sqliteHydrationPromise) return this.sqliteHydrationPromise;

        this.sqliteHydrationPromise = (async () => {
            try {
                await runBulkSQLiteHydration({
                    maxRamSessions: ChatSessionCache.MAX_RAM_SESSIONS,
                    runningSessions: this.runningSessions,
                    bootPartialSessions: this.bootPartialSessions,
                    messageMap: this.messageMap,
                    activeSessionByProject: this.activeSessionByProject,
                    onLastGlobalSession: (sid) => {
                        this.lastGlobalSessionId = sid;
                    },
                    enforceRamLruLimit: () => this.enforceRamLruLimit(),
                    flushBootSnapshotSync: () => this.flushBootSnapshotSync(),
                    getResetEpoch: (sid) => this.getResetEpoch(sid),
                });
                this.sqliteHydrated = true;
            } finally {
                this.sqliteHydrationPromise = null;
            }
        })();

        return this.sqliteHydrationPromise;
    }

    async preloadSessions(
        sessions: ChatSession[],
        projects: { name: string; path: string }[] = []
    ): Promise<void> {
        await this.hydrateAllFromSQLite();
        await preloadRecentUnwarmedSessions(
            sessions,
            projects,
            (sid) => this.messageMap.has(sid) && !this.bootPartialSessions.has(sid),
            (sid) => this.messageMap.set(sid, []),
            (sid, key, path) => this.loadSessionMessages(sid, key, path)
        );
    }

    async loadSessionMessages(
        sessionId: string,
        snapshotKey: string,
        projectPath?: string
    ): Promise<ChatMessage[]> {
        if (!sessionId) return [];
        const existingInflight = this.inflightMap.get(sessionId);
        if (existingInflight) return existingInflight;

        const startEpoch = this.getResetEpoch(sessionId);
        const task = (async (): Promise<ChatMessage[]> => {
            try {
                return await loadSingleSessionFromStorageOrDisk({
                    sessionId,
                    snapshotKey,
                    projectPath,
                    messageMap: this.messageMap,
                    bootPartialSessions: this.bootPartialSessions,
                    enforceRamLruLimit: () => this.enforceRamLruLimit(),
                    isStaleReset: () => this.isSessionResetSince(sessionId, startEpoch),
                });
            } finally {
                this.inflightMap.delete(sessionId);
            }
        })();

        this.inflightMap.set(sessionId, task);
        return task;
    }
}

export const chatSessionCache = new ChatSessionCache();

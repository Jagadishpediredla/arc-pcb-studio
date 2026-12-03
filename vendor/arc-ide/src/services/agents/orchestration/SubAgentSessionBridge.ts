/**
 * SubAgentSessionBridge — Single Persistent Session ("Single Slate") Engine
 *
 * Enforces ONE shared, persistent conversation history per specialist (`OFFICE`, `PICO`,
 * `SHOPPEE`, `KNOWLEDGE`) used identically by:
 *   1. Direct human user interactions in the UI tab
 *   2. Main Agent task delegations (`manage_subagents` / `call_specialist_agent`)
 *
 * Features:
 * - Deterministic canonical session IDs (`spec_<agent>_primary`)
 * - Legacy session migration / consolidation (adopts messages once into canonical ID)
 * - Per-specialist async serialization queue so concurrent delegations never interleave
 * - Full multimodal image attachment preservation (`images` paths -> ChatAttachment[] -> ModelMessage[])
 * - Live UI & SQLite persistence synchronization (lazy-loaded so core agent runtime remains 100% portable)
 */

import type { ChatAttachment, ChatMessage, MessagePart, AgentStep } from '../../../types';
import type { AgentProgressEvent, MessageContentPart, ModelMessage } from '../types';
import { ensureSequentialHistory, getNextMessageSequence } from '../../../utils/chatHistoryUtils';
import { extractToolStepDescription } from './toolDescriptionSchema';
import {
    buildSubAgentImageAttachments,
    clearPersistedSubAgentSession,
    convertChatMessagesToModelMessages,
    ensurePersistedCanonicalSession,
    persistSubAgentSnapshot,
} from './subAgentSessionPersistence';

import {
    CANONICAL_AGENTS,
    type CanonicalSpecialistId,
    normalizeCanonicalSpecialist,
} from '../canonicalAgentNames';

export type { CanonicalSpecialistId };

export interface CanonicalSessionMeta {
    specialist: CanonicalSpecialistId;
    sessionId: string;
    projectId: string;
    name: string;
}

export const CANONICAL_SUBAGENT_SESSIONS: Record<CanonicalSpecialistId, CanonicalSessionMeta> = {
    OFFICE: {
        specialist: 'OFFICE',
        sessionId: CANONICAL_AGENTS.OFFICE.sessionId,
        projectId: CANONICAL_AGENTS.OFFICE.projectId,
        name: CANONICAL_AGENTS.OFFICE.displayName,
    },
    PICO: {
        specialist: 'PICO',
        sessionId: CANONICAL_AGENTS.PICO.sessionId,
        projectId: CANONICAL_AGENTS.PICO.projectId,
        name: CANONICAL_AGENTS.PICO.displayName,
    },
    SHOPPEE: {
        specialist: 'SHOPPEE',
        sessionId: CANONICAL_AGENTS.SHOPPEE.sessionId,
        projectId: CANONICAL_AGENTS.SHOPPEE.projectId,
        name: CANONICAL_AGENTS.SHOPPEE.displayName,
    },
};

export function normalizeSpecialistKey(specialist?: string): CanonicalSpecialistId | null {
    return normalizeCanonicalSpecialist(specialist);
}

export function getCanonicalSessionMeta(specialist?: string): CanonicalSessionMeta | null {
    const key = normalizeSpecialistKey(specialist);
    return key ? CANONICAL_SUBAGENT_SESSIONS[key] : null;
}

function createId(prefix: string): string {
    const rand = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID().slice(0, 8)
        : Math.random().toString(36).slice(2, 10);
    return `${prefix}_${Date.now()}_${rand}`;
}

function dispatchUiEvent(name: string, detail: Record<string, any>): void {
    if (typeof window !== 'undefined') {
        try {
            window.dispatchEvent(new CustomEvent(name, { detail }));
        } catch {}
    }
}

type CacheInstance = typeof import('../../../store/chatSessionCache')['chatSessionCache'];
type DBInstance = typeof import('../../../database/LocalDB')['localDB'];

class SubAgentSessionBridge {
    private specialistLocks = new Map<string, Promise<void>>();
    private ensuredSpecialists = new Set<string>();
    private ensureInflight = new Map<string, Promise<CanonicalSessionMeta>>();
    private runtimeSessions = new Map<string, ChatMessage[]>();
    private turnEpochByMsgId = new Map<string, number>();
    private cachedSessionStore: CacheInstance | null = null;
    private cachedLocalDB: DBInstance | null = null;
    private storeLoadPromise: Promise<{ cache: CacheInstance | null; db: DBInstance | null }> | null = null;

    private async getStores(): Promise<{ cache: CacheInstance | null; db: DBInstance | null }> {
        if (!this.storeLoadPromise) {
            this.storeLoadPromise = (async () => {
                const hasWindow = typeof window !== 'undefined';
                const hasTauriRuntime =
                    typeof globalThis !== 'undefined' &&
                    Boolean((globalThis as any).__TAURI_INTERNALS__ || (globalThis as any).__TAURI__);
                if (!hasWindow && !hasTauriRuntime) {
                    // Headless Node / Vitest environment: use runtimeSessions Map cleanly without triggering Tauri SQLite init
                    this.cachedSessionStore = null;
                    this.cachedLocalDB = null;
                    return { cache: null, db: null };
                }
                try {
                    const cacheMod = await import('../../../store/chatSessionCache');
                    this.cachedSessionStore = cacheMod.chatSessionCache;
                    if (hasTauriRuntime) {
                        const dbMod = await import('../../../database/LocalDB');
                        this.cachedLocalDB = dbMod.localDB;
                    } else {
                        this.cachedLocalDB = null;
                    }
                } catch {
                    // Fallback if Tauri SQL / browser storage is unavailable
                    this.cachedSessionStore = null;
                    this.cachedLocalDB = null;
                }
                return { cache: this.cachedSessionStore, db: this.cachedLocalDB };
            })();
        }
        return this.storeLoadPromise;
    }

    /**
     * Serializes turns per specialist so human tab chats and Main Agent delegations
     * never race or corrupt the single conversation history.
     */
    async enqueueTurn<T>(specialist: string, fn: () => Promise<T>): Promise<T> {
        const key = (specialist || 'UNKNOWN').trim().toUpperCase();
        const prev = this.specialistLocks.get(key) || Promise.resolve();
        let releaseLock!: () => void;
        const gate = new Promise<void>((res) => {
            releaseLock = res;
        });
        const nextTail = prev.then(() => gate, () => gate);
        this.specialistLocks.set(key, nextTail);

        await prev;
        try {
            return await fn();
        } finally {
            releaseLock();
            if (this.specialistLocks.get(key) === nextTail) {
                this.specialistLocks.delete(key);
            }
        }
    }

    /**
     * Ensures the specialist's single canonical session exists in SQLite/cache and
     * consolidates any legacy `spec_<lower>_*` session messages into it once.
     */
    async ensureSingleSession(specialist: string): Promise<CanonicalSessionMeta> {
        const meta = getCanonicalSessionMeta(specialist);
        if (!meta) {
            throw new Error(`Invalid specialist '${specialist}' for SubAgentSessionBridge`);
        }

        if (this.ensuredSpecialists.has(meta.specialist)) {
            return meta;
        }

        const inflight = this.ensureInflight.get(meta.specialist);
        if (inflight) {
            return inflight;
        }

        const promise = (async () => {
            const { cache, db } = await this.getStores();
            if (cache && db) {
                await ensurePersistedCanonicalSession(cache, db, meta, this.runtimeSessions);
            } else if (!this.runtimeSessions.has(meta.sessionId)) {
                this.runtimeSessions.set(meta.sessionId, []);
            }
            this.ensuredSpecialists.add(meta.specialist);
            return meta;
        })().finally(() => {
            this.ensureInflight.delete(meta.specialist);
        });

        this.ensureInflight.set(meta.specialist, promise);
        return promise;
    }

    /**
     * Loads the current single conversation history for a specialist in UI ChatMessage[] format.
     */
    async getSessionMessages(specialist: string): Promise<{ meta: CanonicalSessionMeta; messages: ChatMessage[] }> {
        const meta = await this.ensureSingleSession(specialist);
        const { cache } = await this.getStores();
        if (cache) {
            let msgs = cache.get(meta.sessionId);
            if (msgs === undefined) {
                msgs = await cache.loadSessionMessages(
                    meta.sessionId,
                    `${meta.projectId}::${meta.sessionId}`,
                    undefined
                ).catch(() => []);
            }
            const resolved = msgs || [];
            this.runtimeSessions.set(meta.sessionId, resolved);
            return { meta, messages: [...resolved] };
        }
        return { meta, messages: [...(this.runtimeSessions.get(meta.sessionId) || [])] };
    }

    /**
     * Replaces or seeds the single canonical session's messages cleanly (used by UI / tests).
     */
    async setSessionMessages(specialist: string, messages: ChatMessage[]): Promise<CanonicalSessionMeta> {
        const meta = await this.ensureSingleSession(specialist);
        const sequential = ensureSequentialHistory(messages);
        this.runtimeSessions.set(meta.sessionId, sequential);
        const { cache } = await this.getStores();
        if (cache) {
            cache.set(meta.sessionId, sequential);
        }
        return meta;
    }

    async toModelMessages(chatMessages: ChatMessage[]): Promise<ModelMessage[]> {
        return convertChatMessagesToModelMessages(chatMessages);
    }

    buildImageAttachments(images?: string[], messageText?: string): ChatAttachment[] {
        return buildSubAgentImageAttachments(images, messageText);
    }

    /**
     * Appends the Main Agent's task prompt (as a real user-side message) and a live
     * streaming assistant message into the specialist's single session before execution.
     */
    async beginDelegationTurn(params: {
        specialist: string;
        jobId: string;
        intent: string;
        rawMessage: string;
        guidedMessage: string;
        images?: string[];
    }): Promise<{
        meta: CanonicalSessionMeta;
        priorModelHistory: ModelMessage[];
        streamingMsgId: string;
        attachments: ChatAttachment[];
    }> {
        const { meta, messages: priorMessages } = await this.getSessionMessages(params.specialist);
        const priorModelHistory = await this.toModelMessages(priorMessages);
        const attachments = this.buildImageAttachments(params.images, params.rawMessage);

        const userMsg: ChatMessage = {
            id: createId('user'),
            role: 'user',
            text: params.guidedMessage,
            timestamp: Date.now(),
            sequence: getNextMessageSequence(priorMessages),
            attachments: attachments.length > 0 ? attachments : undefined,
        };

        const streamingMsgId = createId('model');
        const streamingMsg: ChatMessage = {
            id: streamingMsgId,
            role: 'model',
            text: '',
            timestamp: Date.now(),
            sequence: userMsg.sequence! + 1,
            steps: [],
            isStreaming: true,
            parts: [],
        };

        const nextMessages = ensureSequentialHistory([...priorMessages, userMsg, streamingMsg]);
        this.runtimeSessions.set(meta.sessionId, nextMessages);

        const { cache } = await this.getStores();
        const turnEpoch = cache ? cache.getResetEpoch(meta.sessionId) : 0;
        this.turnEpochByMsgId.set(streamingMsgId, turnEpoch);
        if (cache) {
            cache.set(meta.sessionId, nextMessages);
            cache.setStreamingMsgId(meta.sessionId, streamingMsgId);
            cache.setSessionRunning(meta.sessionId, true);
        }

        await this.persistSnapshot(meta, priorMessages.concat(userMsg), false);

        dispatchUiEvent('arc-subagent-session-updated', {
            specialist: meta.specialist,
            sessionId: meta.sessionId,
            projectId: meta.projectId,
            jobId: params.jobId,
            messages: nextMessages,
            isRunning: true,
        });

        return { meta, priorModelHistory, streamingMsgId, attachments };
    }

    /**
     * Mirrors live tool calls & tokens into the specialist's single chat session cache
     * so switching to that specialist tab displays live activity in real time.
     */
    recordProgressEvent(
        meta: CanonicalSessionMeta,
        streamingMsgId: string,
        event: AgentProgressEvent
    ): void {
        if (!streamingMsgId) return;
        const turnEpoch = this.turnEpochByMsgId.get(streamingMsgId);
        if (this.cachedSessionStore?.isSessionResetSince(meta.sessionId, turnEpoch)) {
            return;
        }
        if (event.type !== 'tool_call' && event.type !== 'tool_result' && event.type !== 'token') {
            return;
        }

        const applyUpdate = (prev: ChatMessage[]): ChatMessage[] => {
            const idx = prev.findIndex((m) => m.id === streamingMsgId);
            if (idx === -1) return prev;
            const target = { ...prev[idx] };
            const steps: AgentStep[] = [...(target.steps || [])];
            const parts: MessagePart[] = [...(target.parts || [])];

            if (event.type === 'token' && event.message) {
                target.text = (target.text || '') + event.message;
            } else if (event.type === 'tool_call' && event.toolName) {
                const callId = event.metadata?.callId;
                const existingIdx = callId
                    ? steps.findIndex((s: any) => s.callId === callId)
                    : -1;
                const desc = extractToolStepDescription(event.toolName, event.toolArgs);
                if (existingIdx !== -1) {
                    steps[existingIdx] = {
                        ...steps[existingIdx],
                        details: { ...(steps[existingIdx].details || {}), args: event.toolArgs || {} },
                        title: desc,
                    } as any;
                } else {
                    const stepId = callId || `${event.toolName}_${steps.length + 1}_${event.timestamp}`;
                    const step: AgentStep = {
                        id: stepId,
                        callId,
                        tool: event.toolName,
                        status: 'running',
                        details: { args: event.toolArgs || {} },
                        timestamp: event.timestamp,
                        startedAt: event.timestamp,
                        type: 'tool',
                        title: desc,
                    } as any;
                    steps.push(step);
                let targetToolGroup: any = null;
                for (let p = parts.length - 1; p >= 0; p--) {
                    if (parts[p].type === 'tool_group') {
                        targetToolGroup = parts[p];
                        break;
                    }
                }
                    if (targetToolGroup) {
                        targetToolGroup.steps = [...(targetToolGroup.steps || []), step];
                    } else {
                        parts.push({
                            type: 'tool_group',
                            steps: [step],
                            order: parts.length,
                        } as any);
                    }
                }
            } else if (event.type === 'tool_result' && event.toolName) {
                const callId = event.metadata?.callId;
                let stepIdx = callId ? steps.findIndex((s: any) => s.callId === callId) : -1;
                if (stepIdx === -1) {
                    for (let s = steps.length - 1; s >= 0; s--) {
                        if (steps[s].tool === event.toolName && steps[s].status === 'running') {
                            stepIdx = s;
                            break;
                        }
                    }
                }
                if (stepIdx === -1) {
                    stepIdx = steps.map((s) => s.tool).lastIndexOf(event.toolName);
                }
                if (stepIdx !== -1) {
                    const finalStatus = event.metadata?.success === false ? ('error' as const) : ('complete' as const);
                    const prevDetails = (steps[stepIdx] as any).details || {};
                    const durationMs = typeof event.metadata?.durationMs === 'number'
                        ? event.metadata.durationMs
                        : (typeof (steps[stepIdx] as any).startedAt === 'number' ? Math.max(0, Date.now() - (steps[stepIdx] as any).startedAt) : undefined);
                    const nextDetails = {
                        ...prevDetails,
                        ...(event.toolResult !== undefined ? { result: event.toolResult } : {}),
                        ...(durationMs !== undefined ? { durationMs } : {}),
                    };
                    steps[stepIdx] = { ...steps[stepIdx], status: finalStatus, details: nextDetails } as any;
                    for (let p = parts.length - 1; p >= 0; p--) {
                        if (parts[p].type === 'tool_group') {
                            const gSteps = [...((parts[p] as any).steps || [])];
                            let gsIdx = callId ? gSteps.findIndex((s: any) => s.callId === callId) : -1;
                            if (gsIdx === -1) {
                                for (let s = gSteps.length - 1; s >= 0; s--) {
                                    if (gSteps[s].tool === event.toolName && gSteps[s].status === 'running') {
                                        gsIdx = s;
                                        break;
                                    }
                                }
                            }
                            if (gsIdx === -1) {
                                gsIdx = gSteps.map((s) => s.tool).lastIndexOf(event.toolName);
                            }
                            if (gsIdx !== -1) {
                                gSteps[gsIdx] = {
                                    ...gSteps[gsIdx],
                                    status: finalStatus,
                                    details: {
                                        ...((gSteps[gsIdx] as any).details || {}),
                                        ...(event.toolResult !== undefined ? { result: event.toolResult } : {}),
                                        ...(durationMs !== undefined ? { durationMs } : {}),
                                    }
                                } as any;
                                parts[p] = { ...parts[p], steps: gSteps } as any;
                            }
                            break;
                        }
                    }
                }
            }

            target.steps = steps;
            target.parts = parts;
            const copy = [...prev];
            copy[idx] = target;
            return copy;
        };

        const updated = this.cachedSessionStore
            ? this.cachedSessionStore.updateMessages(meta.sessionId, applyUpdate)
            : applyUpdate(this.runtimeSessions.get(meta.sessionId) || []);
        this.runtimeSessions.set(meta.sessionId, updated);

        dispatchUiEvent('arc-subagent-session-updated', {
            specialist: meta.specialist,
            sessionId: meta.sessionId,
            projectId: meta.projectId,
            messages: updated,
            isRunning: true,
        });
    }

    /**
     * Finalizes the sub-agent turn, persists the complete history to SQLite + disk,
     * and clears running status on the canonical single session.
     */
    async finishDelegationTurn(
        meta: CanonicalSessionMeta,
        streamingMsgId: string,
        outcome: { finalText: string; isError?: boolean; error?: string }
    ): Promise<ChatMessage[]> {
        const applyFinish = (prev: ChatMessage[]): ChatMessage[] => {
            const next = prev.map((m) => {
                if (m.id !== streamingMsgId) return m;
                const finalBody = outcome.isError
                    ? `⚠️ ${outcome.error || outcome.finalText || 'Sub-agent execution failed'}`
                    : (outcome.finalText || m.text || '');
                return {
                    ...m,
                    text: finalBody,
                    isStreaming: false,
                    isError: outcome.isError ? true : undefined,
                    steps: (m.steps || []).map((s) => (s.status === 'running' ? { ...s, status: 'complete' as const } : s)),
                };
            });
            return ensureSequentialHistory(next);
        };

        const { cache } = await this.getStores();
        const turnEpoch = this.turnEpochByMsgId.get(streamingMsgId);
        this.turnEpochByMsgId.delete(streamingMsgId);
        if (cache?.isSessionResetSince(meta.sessionId, turnEpoch)) {
            return [];
        }
        const finalized = cache
            ? cache.updateMessages(meta.sessionId, applyFinish)
            : applyFinish(this.runtimeSessions.get(meta.sessionId) || []);
        this.runtimeSessions.set(meta.sessionId, finalized);

        if (cache) {
            cache.setStreamingMsgId(meta.sessionId, null);
            cache.markSessionCompleted(meta.sessionId);
        }

        await this.persistSnapshot(meta, finalized, true);

        dispatchUiEvent('arc-subagent-session-updated', {
            specialist: meta.specialist,
            sessionId: meta.sessionId,
            projectId: meta.projectId,
            messages: finalized,
            isRunning: false,
        });

        return finalized;
    }

    async resetSingleSessionInPlace(specialist: string): Promise<CanonicalSessionMeta> {
        const meta = getCanonicalSessionMeta(specialist);
        if (!meta) {
            throw new Error(`Invalid specialist '${specialist}' for SubAgentSessionBridge`);
        }
        // 1. Synchronously clear RAM, abort any active run, bump reset epoch, flush boot cache,
        //    and notify UI BEFORE any async DB/disk await so no timer or beforeunload can resurrect old msgs.
        this.runtimeSessions.set(meta.sessionId, []);
        const { cache, db } = await this.getStores();
        if (cache) {
            cache.resetSessionInPlace(meta.sessionId);
        }
        dispatchUiEvent('arc-subagent-session-updated', {
            specialist: meta.specialist,
            sessionId: meta.sessionId,
            projectId: meta.projectId,
            messages: [],
            isRunning: false,
            reset: true,
        });
        // 2. Wipe SQLite snapshots/ops/sessions + disk files and recreate clean 0-message canonical row.
        await clearPersistedSubAgentSession(db, meta);
        this.ensuredSpecialists.add(meta.specialist);
        this.runtimeSessions.set(meta.sessionId, []);
        if (cache) {
            cache.set(meta.sessionId, []);
            cache.setActiveSessionForProject(meta.projectId, meta.sessionId);
            cache.flushBootSnapshotSync();
        }
        dispatchUiEvent('arc-subagent-session-updated', {
            specialist: meta.specialist,
            sessionId: meta.sessionId,
            projectId: meta.projectId,
            messages: [],
            isRunning: false,
            reset: true,
        });
        return meta;
    }

    private async persistSnapshot(
        meta: CanonicalSessionMeta,
        messages: ChatMessage[],
        isFinal: boolean
    ): Promise<void> {
        const { db } = await this.getStores();
        await persistSubAgentSnapshot(db, meta, messages, isFinal);
    }
}

export const subAgentSessionBridge = new SubAgentSessionBridge();

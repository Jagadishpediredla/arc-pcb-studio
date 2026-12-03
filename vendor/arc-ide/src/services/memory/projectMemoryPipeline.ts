/**
 * Codex-Grade Background 2-Phase Project Memory Pipeline
 *
 * Phase 1: Per-chat extraction (`rollout_summaries/<file>.md` + `state.json`).
 * Phase 2: Serialized per-project consolidation (`raw_memories.md` + `memory_summary.md` <= 9.8 KB).
 */

import { invoke } from '@tauri-apps/api/core';
import { localDB } from '../../database/LocalDB';
import { resolveActiveBYOKProvider } from '../agents/core/resolveActiveProvider';
import type { IBYOKProviderClient } from '../agents/types';
import {
    buildDeterministicMemorySummary,
    buildDeterministicStageOne,
    fastHash,
    parseStageOneJson,
    RawChatMessageLike,
    renderRolloutTranscript,
    utf8Truncate,
} from './memoryDistillHelpers';
import {
    buildConsolidationInputPrompt,
    buildStageOneInputPrompt,
    CONSOLIDATION_SYSTEM_PROMPT,
    MEMORY_SUMMARY_MAX_UTF8_BYTES,
    STAGE_ONE_SYSTEM_PROMPT,
} from './memoryPrompts';
import { projectMemoryStore, StageOneRecord } from './projectMemoryStore';
import { redactSecrets, sanitizeSlug } from './secretRedactor';

export type { RawChatMessageLike } from './memoryDistillHelpers';

const MAX_SESSIONS_PER_STARTUP_PASS = 6;
const MAX_CONCURRENT_PHASE1 = 2;
const PHASE1_MIN_MESSAGES = 2;
const PHASE2_MAX_SELECTED_SESSIONS = 32;
const STARTUP_COOLDOWN_MS = 20_000;
const SESSION_DISTILL_COOLDOWN_MS = 12_000;

const phase2Locks = new Map<string, Promise<void>>();
const startupLastRunAt = new Map<string, number>();
const sessionLastDistillAt = new Map<string, number>();
const inFlightSessions = new Set<string>();

function isTauriRuntime(): boolean {
    if (typeof window === 'undefined') return false;
    return Boolean((window as any).__TAURI_INTERNALS__ || (window as any).__TAURI__);
}

async function resolveBackgroundClient(
    preferredClient?: IBYOKProviderClient,
    sessionId?: string
): Promise<{ client: IBYOKProviderClient; model: string } | null> {
    if (preferredClient) {
        return { client: preferredClient, model: '' };
    }
    try {
        const resolved = await resolveActiveBYOKProvider(sessionId || 'memory-bg');
        if (resolved?.provider) {
            return { client: resolved.provider, model: resolved.model || '' };
        }
    } catch {
        // Offline or unconfigured provider — caller uses deterministic fallback
    }
    return null;
}

async function readSessionMessagesFromDiskOrDB(projectRoot: string, sessionId: string): Promise<RawChatMessageLike[]> {
    if (isTauriRuntime() && projectRoot) {
        try {
            const raw = await invoke<string | null>('session_read_messages', { projectRoot, sessionId });
            if (raw) {
                const parsed = JSON.parse(raw);
                if (Array.isArray(parsed)) return parsed;
            }
        } catch {
            // Fall through to localDB
        }
    }
    try {
        const msgs = await localDB.loadChatSnapshot(sessionId);
        if (Array.isArray(msgs)) return msgs as unknown as RawChatMessageLike[];
    } catch {
        // Ignore
    }
    return [];
}

export class ProjectMemoryPipeline {
    async extractSessionMemory(params: {
        projectRoot: string;
        projectId?: string;
        sessionId: string;
        messages: RawChatMessageLike[];
        client?: IBYOKProviderClient;
        model?: string;
        force?: boolean;
        triggerPhase2?: boolean;
    }): Promise<StageOneRecord | null> {
        const { projectRoot, sessionId, messages } = params;
        if (!projectRoot?.trim() || !sessionId?.trim()) return null;

        const substantive = messages.filter(
            m => !m.isCompactionCheckpoint && (m.role === 'user' || m.role === 'model' || m.role === 'assistant')
        );
        if (substantive.length < PHASE1_MIN_MESSAGES) return null;

        const lockKey = `${projectRoot}::${sessionId}`;
        if (inFlightSessions.has(lockKey)) return null;

        const now = Date.now();
        if (!params.force && now - (sessionLastDistillAt.get(lockKey) || 0) < SESSION_DISTILL_COOLDOWN_MS) {
            return null;
        }

        const rendered = renderRolloutTranscript(substantive);
        if (rendered.length < 40) return null;
        const contentHash = fastHash(rendered);

        const state = await projectMemoryStore.readState(projectRoot);
        const existing = state.sessions[sessionId];
        if (!params.force && existing && existing.contentHash === contentHash) {
            return existing;
        }

        inFlightSessions.add(lockKey);
        sessionLastDistillAt.set(lockKey, now);

        try {
            const projectName = params.projectId || projectRoot.split(/[\\/]/).pop() || 'project';
            let extracted: { rollout_slug: string; raw_memory: string; rollout_summary: string } | null = null;

            const provider = await resolveBackgroundClient(params.client, sessionId);
            if (provider) {
                try {
                    const userPrompt = buildStageOneInputPrompt({
                        sessionId,
                        projectName,
                        projectRoot,
                        updatedAtIso: new Date(now).toISOString(),
                        renderedConversation: rendered,
                    });
                    const response = await provider.client.chatCompletion({
                        model: params.model || provider.model || 'gemini-2.5-flash',
                        messages: [
                            { role: 'system', content: STAGE_ONE_SYSTEM_PROMPT },
                            { role: 'user', content: userPrompt },
                        ],
                        maxTokens: 2048,
                        temperature: 0.1,
                    });
                    const text = typeof response?.message?.content === 'string' ? response.message.content : '';
                    extracted = parseStageOneJson(text);
                } catch (err) {
                    console.warn(`[ProjectMemory] Phase 1 LLM fallback for ${sessionId}:`, err);
                }
            }

            if (!extracted || (!extracted.rollout_summary && !extracted.raw_memory)) {
                extracted = buildDeterministicStageOne(sessionId, substantive);
            }
            if (!extracted.rollout_summary && !extracted.raw_memory) return null;

            const slug = sanitizeSlug(extracted.rollout_slug, sanitizeSlug(sessionId, 'chat'));
            const shortId = sanitizeSlug(sessionId).slice(-12) || 'session';
            const filename = `${shortId}-${slug}.md`;

            if (existing?.rolloutFilename && existing.rolloutFilename !== filename) {
                await projectMemoryStore.deleteFile(projectRoot, `rollout_summaries/${existing.rolloutFilename}`).catch(() => {});
            }

            const safeSummary = redactSecrets(extracted.rollout_summary);
            const safeRaw = redactSecrets(extracted.raw_memory);
            const fileContent = [
                `<!-- session_id: ${sessionId} | updated_at: ${new Date(now).toISOString()} -->`,
                safeSummary,
            ].join('\n\n') + '\n';

            await projectMemoryStore.writeFile(projectRoot, `rollout_summaries/${filename}`, fileContent, false);

            const record: StageOneRecord = {
                sessionId,
                rolloutFilename: filename,
                rolloutSlug: slug,
                rawMemory: safeRaw,
                summaryPreview: safeSummary.slice(0, 600),
                contentHash,
                sourceMessageCount: substantive.length,
                sourceUpdatedAt: now,
                generatedAt: now,
                usageCount: existing?.usageCount || 0,
                lastUsageAt: existing?.lastUsageAt,
            };

            const latestState = await projectMemoryStore.readState(projectRoot);
            latestState.sessions[sessionId] = record;
            await projectMemoryStore.writeState(projectRoot, latestState);

            if (params.triggerPhase2 !== false) {
                void this.runPhase2Consolidation({
                    projectRoot,
                    projectId: params.projectId,
                    client: params.client,
                    model: params.model,
                });
            }

            return record;
        } finally {
            inFlightSessions.delete(lockKey);
        }
    }

    async runPhase2Consolidation(params: {
        projectRoot: string;
        projectId?: string;
        client?: IBYOKProviderClient;
        model?: string;
        force?: boolean;
    }): Promise<string> {
        const { projectRoot } = params;
        if (!projectRoot?.trim()) return '';

        const lockKey = projectRoot.trim().replace(/\\/g, '/').toLowerCase();
        const prev = phase2Locks.get(lockKey) || Promise.resolve();
        let resultSummary = '';

        const next = prev.then(async () => {
            try {
                resultSummary = await this.executePhase2Locked(params);
            } catch (err) {
                console.warn('[ProjectMemory] Phase 2 consolidation failed:', err);
            }
        });

        phase2Locks.set(lockKey, next.catch(() => {}));
        await next;
        return resultSummary;
    }

    private async executePhase2Locked(params: {
        projectRoot: string;
        projectId?: string;
        client?: IBYOKProviderClient;
        model?: string;
        force?: boolean;
    }): Promise<string> {
        const { projectRoot } = params;
        const state = await projectMemoryStore.readState(projectRoot);
        const allRecords = Object.values(state.sessions);

        const selected = [...allRecords]
            .sort((a, b) => (b.usageCount - a.usageCount) || ((b.lastUsageAt || b.sourceUpdatedAt) - (a.lastUsageAt || a.sourceUpdatedAt)))
            .slice(0, PHASE2_MAX_SELECTED_SESSIONS);

        const notesList = await projectMemoryStore.list(projectRoot, { path: 'extensions/ad_hoc/notes', maxResults: 50 });
        const adHocNotes: Array<{ filename: string; content: string }> = [];
        for (const entry of notesList.entries) {
            if (entry.entry_type !== 'file') continue;
            const readRes = await projectMemoryStore.read(projectRoot, entry.path, { maxChars: 4000 });
            if (readRes?.content) {
                adHocNotes.push({ filename: entry.path.split('/').pop() || entry.path, content: readRes.content });
            }
        }

        const fingerprint = fastHash(JSON.stringify({
            sessions: selected.map(s => [s.sessionId, s.contentHash, s.rolloutFilename]).sort(),
            notes: adHocNotes.map(n => [n.filename, fastHash(n.content)]).sort(),
            archives: state.archives.map(a => a.path).slice(-20),
        }));

        if (!params.force && fingerprint === state.lastPhase2Fingerprint) {
            return await projectMemoryStore.readMemorySummary(projectRoot);
        }

        const stableOrdered = [...selected].sort((a, b) => a.sessionId.localeCompare(b.sessionId));
        const rawMemoriesMd = stableOrdered.length === 0
            ? '# Raw Memories\n\n(No project rollout memories recorded yet.)\n'
            : [
                '# Raw Project Memories',
                '',
                ...stableOrdered.map(r => [
                    `## Session ${r.sessionId} (\`rollout_summaries/${r.rolloutFilename}\`)`,
                    `Updated: ${new Date(r.sourceUpdatedAt).toISOString()}`,
                    '',
                    r.rawMemory || r.summaryPreview,
                ].join('\n')),
            ].join('\n\n') + '\n';

        await projectMemoryStore.writeFile(projectRoot, 'raw_memories.md', redactSecrets(rawMemoriesMd), false);

        const projectName = params.projectId || projectRoot.split(/[\\/]/).pop() || 'project';
        const existingSummary = await projectMemoryStore.readMemorySummary(projectRoot);
        let consolidated = '';

        const provider = await resolveBackgroundClient(params.client, 'memory-phase2');
        if (provider && (selected.length > 0 || adHocNotes.length > 0 || state.archives.length > 0)) {
            try {
                const inputPrompt = buildConsolidationInputPrompt({
                    projectName,
                    existingSummary,
                    rolloutEntries: selected.map(s => ({
                        filename: s.rolloutFilename,
                        sessionId: s.sessionId,
                        updatedAt: new Date(s.sourceUpdatedAt).toISOString(),
                        rawMemory: s.rawMemory,
                        summaryPreview: s.summaryPreview,
                    })),
                    adHocNotes,
                    archiveFiles: state.archives.slice(-15).map(a => ({
                        path: a.path,
                        sessionId: a.sessionId,
                        summary: a.summary,
                    })),
                });
                const res = await provider.client.chatCompletion({
                    model: params.model || provider.model || 'gemini-2.5-flash',
                    messages: [
                        { role: 'system', content: CONSOLIDATION_SYSTEM_PROMPT },
                        { role: 'user', content: inputPrompt },
                    ],
                    maxTokens: 3000,
                    temperature: 0.15,
                });
                const candidate = typeof res?.message?.content === 'string' ? res.message.content.trim() : '';
                if (candidate.length >= 30) {
                    consolidated = utf8Truncate(candidate, MEMORY_SUMMARY_MAX_UTF8_BYTES);
                }
            } catch (err) {
                console.warn('[ProjectMemory] Phase 2 LLM consolidation fallback:', err);
            }
        }

        if (!consolidated) {
            consolidated = buildDeterministicMemorySummary({
                projectName,
                records: selected,
                adHocNotes,
                archives: state.archives,
            });
        }

        await projectMemoryStore.writeMemorySummary(projectRoot, consolidated);

        const refreshedState = await projectMemoryStore.readState(projectRoot);
        refreshedState.lastPhase2At = Date.now();
        refreshedState.lastPhase2Fingerprint = fingerprint;
        await projectMemoryStore.writeState(projectRoot, refreshedState);

        return consolidated;
    }

    scheduleStartupMemorySync(params: {
        projectRoot: string;
        projectId: string;
        activeSessionId?: string;
    }): void {
        const { projectRoot, projectId, activeSessionId } = params;
        if (!projectRoot?.trim()) return;

        const key = projectRoot.trim().replace(/\\/g, '/').toLowerCase();
        const now = Date.now();
        if (now - (startupLastRunAt.get(key) || 0) < STARTUP_COOLDOWN_MS) return;
        startupLastRunAt.set(key, now);

        void (async () => {
            try {
                const candidateIds = new Set<string>();
                if (isTauriRuntime()) {
                    try {
                        const diskSessions = await invoke<Array<{ id: string }>>('artifact_list_sessions', { projectRoot });
                        if (Array.isArray(diskSessions)) diskSessions.forEach(s => { if (s?.id) candidateIds.add(s.id); });
                    } catch { /* fall through */ }
                }
                try {
                    const dbSessions = await localDB.listSessions(projectId);
                    if (Array.isArray(dbSessions)) dbSessions.forEach((s: any) => { if (s?.id) candidateIds.add(s.id); });
                } catch { /* ignore */ }

                const ordered = Array.from(candidateIds)
                    .filter(id => id && id !== activeSessionId && !id.startsWith('spec_'))
                    .slice(0, MAX_SESSIONS_PER_STARTUP_PASS);

                let extractedAny = false;
                for (let i = 0; i < ordered.length; i += MAX_CONCURRENT_PHASE1) {
                    const batch = ordered.slice(i, i + MAX_CONCURRENT_PHASE1);
                    const results = await Promise.all(
                        batch.map(async sid => {
                            const msgs = await readSessionMessagesFromDiskOrDB(projectRoot, sid);
                            if (msgs.length < PHASE1_MIN_MESSAGES) return null;
                            return await this.extractSessionMemory({
                                projectRoot,
                                projectId,
                                sessionId: sid,
                                messages: msgs,
                                triggerPhase2: false,
                            });
                        })
                    );
                    if (results.some(Boolean)) extractedAny = true;
                }

                if (extractedAny) {
                    await this.runPhase2Consolidation({ projectRoot, projectId });
                }
            } catch (err) {
                console.warn('[ProjectMemory] Startup background sync failed:', err);
            }
        })();
    }

    scheduleTurnMemoryDistill(params: {
        projectRoot: string;
        projectId?: string;
        sessionId: string;
        messages: RawChatMessageLike[];
    }): void {
        if (!params.projectRoot?.trim() || !params.sessionId?.trim()) return;
        if (params.messages.length < PHASE1_MIN_MESSAGES) return;
        void this.extractSessionMemory({
            projectRoot: params.projectRoot,
            projectId: params.projectId,
            sessionId: params.sessionId,
            messages: params.messages,
            triggerPhase2: true,
        }).catch(err => {
            console.warn('[ProjectMemory] Background turn distill failed:', err);
        });
    }
}

export const projectMemoryPipeline = new ProjectMemoryPipeline();

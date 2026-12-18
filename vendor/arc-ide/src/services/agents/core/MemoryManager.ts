/**
 * MemoryManager — Single Unified Codex-Grade Compaction & Memory Engine
 *
 * Replaces duplicate compressors with one authoritative pipeline shared across:
 *   1. Pre-turn & Mid-turn Auto-Compaction (`AgentRuntimeLoop`)
 *   2. Reactive Context-Overflow Recovery (`AgentRuntimeLoop`)
 *   3. Manual "Compact Now" (`useChatAgentSettings`)
 *   4. Uncompressed Archiving (`<project>/.adk/memory/archives/<sessionId>/`)
 *   5. Pre-compaction Background Phase-1 Memory Flush (`projectMemoryPipeline`)
 *   6. Deterministic Cache-Safe Tool Pruning & Large Tool Result Spilling
 */

import type { ChatMessage } from '../../../types';
import { projectMemoryPipeline, projectMemoryStore } from '../../memory';
import { runChatHistoryCompaction, type ChatCompactionOptions, type ChatCompactionResult } from './chatCompaction';
import { getSessionManager } from '../SessionState';
import { runMaybePersistLargeResult, runPruneToolResults } from './toolResultPruner';
import type {
    CompactionResult,
    ExtractedEntities,
    IBYOKProviderClient,
    IPlatformStorage,
    ModelMessage,
} from '../types';
import {
    CODEX_SUMMARIZATION_PROMPT,
    COMPACT_RECENT_TOKEN_BUDGET,
    createDeterministicSummary,
    DEFAULT_SOFT_TOKEN_COMPACT_THRESHOLD,
    DEFAULT_TOKEN_COMPACT_THRESHOLD,
    DEFAULT_TOKEN_PRUNE_THRESHOLD,
    estimateConversationTokens,
    estimateMessageTokens,
    estimateStringTokens,
    extractEmbeddedEntities,
    getMessageText,
    INTRO_MESSAGES_PRESERVE,
    isCompactionCheckpointMessage,
    KEEP_RECENT_PER_TOOL_NORMAL,
    MAX_COMPRESS_FAILURES,
    MIN_COMPRESSION_INTERVAL_MS,
    RECENT_MESSAGES_PRESERVE,
    resolveModelCompactThreshold,
    stripVerboseContent,
    SUMMARY_PREFIX,
} from './compactionHelpers';

export * from './compactionHelpers';

export interface MemoryManagerConfig {
    tokenPruneThreshold?: number;
    tokenCompactThreshold?: number;
    softTokenCompactThreshold?: number;
    recentTokenBudget?: number;
    keepRecentPerTool?: number;
    sessionNamespace?: string;
    model?: string;
    projectRoot?: string;
    projectId?: string;
    storage?: IPlatformStorage;
}

export interface CompactExecutionOptions {
    model?: string;
    projectRoot?: string;
    projectId?: string;
    force?: boolean;
}

export type { ChatCompactionResult, ChatCompactionOptions } from './chatCompaction';
export interface DeltaSyncPayload {
    sessionNamespace: string;
    turnIndex: number;
    addedMessages: ModelMessage[];
    newDeltas: ModelMessage[];
    lastCommittedIndex: number;
    timestamp: number;
}

export class MemoryManager {
    private tokenPruneThreshold: number;
    private tokenCompactThreshold: number;
    private softTokenCompactThreshold: number;
    private recentTokenBudget: number;
    private keepRecentPerTool: number;
    private sessionNamespace: string;
    private activeModel?: string;
    private projectRoot?: string;
    private projectId?: string;
    private storage?: IPlatformStorage;

    private lastCompressionTime = 0;
    private lastModelTurnAt = Date.now();
    private lastObservedPromptTokens = 0;
    private isCompressing = false;
    private consecutiveFailures = 0;
    private circuitOpen = false;
    private committedMessageCount = 0;

    constructor(config: MemoryManagerConfig = {}) {
        this.activeModel = config.model;
        this.projectRoot = config.projectRoot;
        this.projectId = config.projectId;
        this.tokenPruneThreshold = config.tokenPruneThreshold ?? DEFAULT_TOKEN_PRUNE_THRESHOLD;
        const baseHard = config.tokenCompactThreshold ?? DEFAULT_TOKEN_COMPACT_THRESHOLD;
        this.tokenCompactThreshold = resolveModelCompactThreshold(config.model, baseHard);
        const baseSoft = config.softTokenCompactThreshold ?? DEFAULT_SOFT_TOKEN_COMPACT_THRESHOLD;
        this.softTokenCompactThreshold = Math.min(baseSoft, Math.floor(this.tokenCompactThreshold * 0.92));
        this.recentTokenBudget = config.recentTokenBudget ?? COMPACT_RECENT_TOKEN_BUDGET;
        this.keepRecentPerTool = config.keepRecentPerTool ?? KEEP_RECENT_PER_TOOL_NORMAL;
        this.sessionNamespace = config.sessionNamespace ?? 'default';
        this.storage = config.storage;
    }

    observePromptTokens(promptTokens: number): void {
        if (Number.isFinite(promptTokens) && promptTokens > 0) {
            this.lastObservedPromptTokens = promptTokens;
        }
    }

    resetObservedPromptTokens(): void {
        this.lastObservedPromptTokens = 0;
    }

    recordModelTurn(): void {
        this.lastModelTurnAt = Date.now();
    }

    setCompactThreshold(limit: number): void {
        this.tokenCompactThreshold = limit;
        this.softTokenCompactThreshold = Math.floor(limit * 0.925);
    }

    setRecentTokenBudget(budget: number): void {
        this.recentTokenBudget = budget;
    }

    // ========================================================================
    // 1. Delta Synchronization (Append-Only Turn Deltas)
    // ========================================================================

    computeDeltaSync(fullHistory: ModelMessage[], turnIndex: number): DeltaSyncPayload {
        const added = fullHistory.slice(this.committedMessageCount);
        return {
            sessionNamespace: this.sessionNamespace,
            turnIndex,
            addedMessages: added,
            newDeltas: added,
            lastCommittedIndex: this.committedMessageCount,
            timestamp: Date.now(),
        };
    }

    commitDeltaIndex(newIndex: number): void {
        this.committedMessageCount = newIndex;
    }

    getDeltaUpdate(fullHistory: ModelMessage[], turnIndex = 0): DeltaSyncPayload {
        return this.computeDeltaSync(fullHistory, turnIndex);
    }

    private inMemorySessions = new Map<string, string>();

    async persistSession(sessionId: string, history: ModelMessage[]): Promise<void> {
        const key = `arc_session:${this.sessionNamespace}:${sessionId}`;
        const serialized = JSON.stringify(history || []);
        this.inMemorySessions.set(key, serialized);
        if (this.storage) {
            await this.storage.setItem(key, serialized);
        }
    }

    async hydrateSession(sessionId: string): Promise<ModelMessage[]> {
        const key = `arc_session:${this.sessionNamespace}:${sessionId}`;
        let raw: string | null = null;
        if (this.storage) {
            raw = await this.storage.getItem(key);
        }
        if (!raw && this.inMemorySessions.has(key)) {
            raw = this.inMemorySessions.get(key) || null;
        }
        if (!raw) return [];
        try {
            const parsed = JSON.parse(raw);
            return Array.isArray(parsed) ? parsed : [];
        } catch {
            return [];
        }
    }

    // ========================================================================
    // 2. Cache-Safe Deterministic Tool Result Pruning
    // ========================================================================

    pruneToolResults(
        messages: ModelMessage[],
        isNewUserTurn = false
    ): { messages: ModelMessage[]; prunedCount: number; savedTokens: number } {
        return runPruneToolResults(messages, {
            isNewUserTurn,
            lastObservedPromptTokens: this.lastObservedPromptTokens,
            tokenPruneThreshold: this.tokenPruneThreshold,
            lastModelTurnAt: this.lastModelTurnAt,
            keepRecentPerTool: this.keepRecentPerTool,
        });
    }

    // ========================================================================
    // 3. Unified Codex Compaction (ModelMessage[] & ChatMessage[])
    // ========================================================================

    preCompress(messages: ModelMessage[]): {
        intro: ModelMessage[];
        older: ModelMessage[];
        recent: ModelMessage[];
        entities: ExtractedEntities;
    } {
        if (messages.length <= 4) {
            return {
                intro: [],
                older: [],
                recent: messages,
                entities: { boards: [], sensors: [], pins: [], libraries: [], errors: [], decisions: [], files: [] },
            };
        }

        const introCount = Math.min(INTRO_MESSAGES_PRESERVE, messages.length);
        const intro = messages.slice(0, introCount);

        let recentTokens = 0;
        let recentStart = messages.length;
        const minOlderIndex = Math.min(messages.length - 2, introCount + 2);

        for (let i = messages.length - 1; i >= minOlderIndex; i--) {
            const msgTokens = estimateMessageTokens(messages[i]);
            if (recentTokens + msgTokens > this.recentTokenBudget && recentStart < messages.length - RECENT_MESSAGES_PRESERVE) {
                break;
            }
            recentTokens += msgTokens;
            recentStart = i;
        }

        // Tool-pairing boundary invariant: never orphan tool results from their assistant tool_calls
        while (recentStart > introCount && messages[recentStart].role === 'tool') {
            recentStart--;
        }
        if (
            recentStart > introCount &&
            messages[recentStart - 1].role === 'assistant' &&
            Array.isArray(messages[recentStart - 1].tool_calls) &&
            messages[recentStart - 1].tool_calls!.length > 0
        ) {
            recentStart--;
            while (recentStart > introCount && messages[recentStart].role === 'tool') {
                recentStart--;
            }
        }

        const older = messages.slice(introCount, recentStart);
        const recent = messages.slice(recentStart);
        const entities = extractEmbeddedEntities(older);

        return { intro, older, recent, entities };
    }

    shouldCompact(messages: ModelMessage[], soft = false): boolean {
        if (this.isCompressing) return false;

        const tokens = Math.max(estimateConversationTokens(messages), this.lastObservedPromptTokens);
        const threshold = soft ? this.softTokenCompactThreshold : this.tokenCompactThreshold;
        if (tokens < threshold) return false;

        const now = Date.now();
        if (now - this.lastCompressionTime < MIN_COMPRESSION_INTERVAL_MS && tokens < this.tokenCompactThreshold * 1.1) {
            return false;
        }
        return true;
    }

    private async summarizeOlderSpan(
        older: ModelMessage[],
        entities: ExtractedEntities,
        client?: IBYOKProviderClient,
        signal?: AbortSignal,
        modelOverride?: string
    ): Promise<string> {
        if (this.circuitOpen || !client) {
            return createDeterministicSummary(older, entities);
        }

        const olderLines = older
            .map(m => `${m.role.toUpperCase()}: ${stripVerboseContent(m.content)}`)
            .join('\n\n');

        const entitySummary = [
            'Detected entities in history:',
            entities.boards.length ? `- Boards: ${entities.boards.join(', ')}` : '',
            entities.sensors.length ? `- Sensors: ${entities.sensors.join(', ')}` : '',
            entities.pins.length ? `- Pins: ${entities.pins.join(', ')}` : '',
            entities.libraries.length ? `- Libraries: ${entities.libraries.join(', ')}` : '',
            entities.files.length ? `- Files: ${entities.files.join(', ')}` : '',
        ].filter(Boolean).join('\n');

        const userPrompt = `${CODEX_SUMMARIZATION_PROMPT}\n\n${entitySummary}\n\nCONVERSATION HISTORY TO COMPACT:\n${olderLines}`;
        const model = modelOverride || this.activeModel || 'gemini-2.5-flash';

        try {
            const response = await client.chatCompletion({
                model,
                messages: [{ role: 'user', content: userPrompt }],
                maxTokens: 6144,
                temperature: 0.2,
                signal,
            });
            const text = getMessageText(response?.message?.content).trim();
            if (text) {
                this.consecutiveFailures = 0;
                this.circuitOpen = false;
                return text;
            }
            throw new Error('Empty compaction response from LLM');
        } catch {
            this.consecutiveFailures++;
            if (this.consecutiveFailures >= MAX_COMPRESS_FAILURES) {
                this.circuitOpen = true;
            }
            return createDeterministicSummary(older, entities);
        }
    }

    private async archiveAndDistillSpan(params: {
        projectRoot?: string;
        projectId?: string;
        older: ModelMessage[];
        summaryContent: string;
        estimatedTokens: number;
        client?: IBYOKProviderClient;
        model?: string;
    }): Promise<string | undefined> {
        const root = params.projectRoot || this.projectRoot;
        if (!root?.trim() || params.older.length === 0) return undefined;

        const headline = params.summaryContent
            .replace(/<\/?compressed_context>/gi, '')
            .split(/\r?\n/)
            .map(l => l.trim())
            .find(l => l.length > 8 && !l.startsWith('#')) || 'Archived conversation span';

        let archivePath: string | undefined;
        try {
            const rec = await projectMemoryStore.saveCompactionArchive({
                projectRoot: root,
                sessionId: this.sessionNamespace,
                messages: params.older.map(m => ({
                    role: m.role,
                    content: getMessageText(m.content),
                    toolCalls: m.tool_calls?.map(tc => tc.function?.name).filter(Boolean),
                })),
                estimatedTokens: params.estimatedTokens,
                summaryHeadline: headline,
            });
            archivePath = rec?.path;
        } catch (err) {
            console.warn('[MemoryManager] Failed to archive uncompressed span:', err);
        }

        // Pre-compaction non-blocking Phase 1 memory flush so decisions enter project memory
        projectMemoryPipeline.scheduleTurnMemoryDistill({
            projectRoot: root,
            projectId: params.projectId || this.projectId,
            sessionId: this.sessionNamespace,
            messages: params.older.map(m => ({
                role: m.role,
                content: getMessageText(m.content),
            })),
        });

        return archivePath;
    }

    async compactHistory(
        messages: ModelMessage[],
        client?: IBYOKProviderClient,
        signal?: AbortSignal,
        options?: CompactExecutionOptions
    ): Promise<CompactionResult> {
        const originalTokens = Math.max(estimateConversationTokens(messages), this.lastObservedPromptTokens);
        const { intro, older, recent, entities } = this.preCompress(messages);
        if (older.length === 0) {
            return {
                success: true,
                compressedHistory: messages,
                originalTokens,
                compressedTokens: originalTokens,
                compressionRatio: 1.0,
                didCompress: false,
            };
        }

        this.isCompressing = true;
        try {
            const summaryContent = await this.summarizeOlderSpan(older, entities, client, signal, options?.model);
            const olderTokens = estimateConversationTokens(older);
            const archivePath = await this.archiveAndDistillSpan({
                projectRoot: options?.projectRoot,
                projectId: options?.projectId,
                older,
                summaryContent,
                estimatedTokens: olderTokens,
                client,
                model: options?.model,
            });

            const archivePointer = archivePath
                ? `\n\n[Archived uncompressed history (${older.length} earlier messages): \`${archivePath}\` — retrieve exact details on demand with \`memory_search\` or \`memory_read\`]`
                : '';

            const formattedSummary = `${SUMMARY_PREFIX}\n\n${summaryContent}${archivePointer}`;

            // Codex standard: emit summary handoff as `user` role (never mid-array `system`)
            const checkpointMsg: ModelMessage = {
                role: 'user',
                content: formattedSummary,
            };

            const filteredRecent = recent.filter(m => {
                const text = getMessageText(m.content).trim();
                return !(
                    text.startsWith('/compress') ||
                    text.startsWith('/compact') ||
                    text.startsWith('/summarize') ||
                    text.includes('context compression mode')
                );
            });
            const finalRecent = filteredRecent.length > 0 ? filteredRecent : recent;

            const compressedHistory: ModelMessage[] = [...intro, checkpointMsg, ...finalRecent];
            const compressedTokens = estimateConversationTokens(compressedHistory);
            this.lastCompressionTime = Date.now();
            this.lastObservedPromptTokens = compressedTokens;

            return {
                success: true,
                compressedHistory,
                originalTokens,
                compressedTokens,
                compressionRatio: originalTokens > 0 ? compressedTokens / originalTokens : 1.0,
                didCompress: true,
                archivePath,
                archivedMessageCount: older.length,
                checkpointText: formattedSummary,
            };
        } finally {
            this.isCompressing = false;
        }
    }

    /**
     * Canonical UI/Session compaction entrypoint for `ChatMessage[]` (manual Compact Now & pre-turn).
     * Archives the uncompressed older ChatMessages inside `<project>/.adk/memory/archives/`
     * and replaces them in the active session with a single compact Checkpoint message + untouched recent messages.
     */
    async compactChatHistory(
        chatHistory: ChatMessage[],
        options?: ChatCompactionOptions
    ): Promise<ChatCompactionResult> {
        return runChatHistoryCompaction(
            chatHistory,
            {
                recentTokenBudget: this.recentTokenBudget,
                lastObservedPromptTokens: this.lastObservedPromptTokens,
                shouldCompact: (msgs) => this.shouldCompact(msgs),
                summarizeOlderSpan: (older, entities, client, signal, model) =>
                    this.summarizeOlderSpan(older, entities, client, signal, model),
                archiveAndDistillSpan: (params) => this.archiveAndDistillSpan(params),
                onCompacted: (compressedTokens) => {
                    this.lastCompressionTime = Date.now();
                    this.lastObservedPromptTokens = compressedTokens;
                },
                setCompressing: (val) => {
                    this.isCompressing = val;
                },
            },
            options
        );
    }

    // ========================================================================
    // 4. Large Tool Result Spill / Persistence
    // ========================================================================

    async maybePersistLargeResult(toolName: string, rawResult: any): Promise<any> {
        return runMaybePersistLargeResult({
            toolName,
            rawResult,
            sessionNamespace: this.sessionNamespace,
            storage: this.storage,
        });
    }

    // ========================================================================
    // 5. ADK 4-Tier State Integration
    // ========================================================================

    setState(prefixedKey: string, value: any): void {
        getSessionManager().set(prefixedKey, value);
    }

    getState(prefixedKey: string): any {
        return getSessionManager().get(prefixedKey);
    }

    recordAgentObservation(agentId: string, observation: string, sources?: string[]): void {
        getSessionManager().addAgentObservation(agentId, observation, sources);
    }

    clearTurnTemp(): void {
        getSessionManager().clearTemp();
    }
}

/**
 * Chat History Compaction Adapter (UI & Manual Compact Now)
 *
 * Bridges `ChatMessage[]` (UI session history) with the unified `MemoryManager`
 * compaction engine: slices older turns, archives uncompressed transcript inside
 * `<project>/.adk/memory/archives/`, and emits a single `user`-role checkpoint
 * followed by untouched recent messages.
 */

import type { ChatMessage } from '../../../types';
import type { IBYOKProviderClient, ModelMessage } from '../types';
import {
    RECENT_MESSAGES_PRESERVE,
    SUMMARY_PREFIX,
    buildCompactionCheckpointChatMessage,
    chatMessageToModelMessage,
    estimateConversationTokens,
    estimateMessageTokens,
    estimateStringTokens,
    extractEmbeddedEntities,
} from './compactionHelpers';

export interface ChatCompactionResult {
    success: boolean;
    compressedHistory: ChatMessage[];
    originalTokens: number;
    compressedTokens: number;
    tokensSaved: number;
    didCompress: boolean;
    archivePath?: string;
    archivedMessageCount: number;
}

export interface ChatCompactionOptions {
    client?: IBYOKProviderClient;
    model?: string;
    projectRoot?: string;
    projectId?: string;
    force?: boolean;
    signal?: AbortSignal;
}

export interface ChatCompactionHooks {
    recentTokenBudget: number;
    lastObservedPromptTokens: number;
    shouldCompact: (msgs: ModelMessage[]) => boolean;
    summarizeOlderSpan: (
        older: ModelMessage[],
        entities: ReturnType<typeof extractEmbeddedEntities>,
        client?: IBYOKProviderClient,
        signal?: AbortSignal,
        model?: string
    ) => Promise<string>;
    archiveAndDistillSpan: (params: {
        projectRoot?: string;
        projectId?: string;
        older: ModelMessage[];
        summaryContent: string;
        estimatedTokens: number;
        client?: IBYOKProviderClient;
        model?: string;
    }) => Promise<string | undefined>;
    onCompacted: (compressedTokens: number) => void;
    setCompressing: (val: boolean) => void;
}

export async function runChatHistoryCompaction(
    chatHistory: ChatMessage[],
    hooks: ChatCompactionHooks,
    options?: ChatCompactionOptions
): Promise<ChatCompactionResult> {
    const modelMsgs = chatHistory.map(chatMessageToModelMessage);
    const originalTokens = Math.max(estimateConversationTokens(modelMsgs), hooks.lastObservedPromptTokens);

    const noop = (): ChatCompactionResult => ({
        success: true,
        compressedHistory: chatHistory,
        originalTokens,
        compressedTokens: originalTokens,
        tokensSaved: 0,
        didCompress: false,
        archivedMessageCount: 0,
    });

    if (!options?.force && !hooks.shouldCompact(modelMsgs)) return noop();
    if (chatHistory.length <= RECENT_MESSAGES_PRESERVE + 2) return noop();

    let recentTokens = 0;
    let splitIndex = chatHistory.length;
    const minSplit = 2;
    for (let i = chatHistory.length - 1; i >= minSplit; i--) {
        const t = estimateMessageTokens(modelMsgs[i]);
        if (recentTokens + t > hooks.recentTokenBudget && chatHistory.length - splitIndex >= RECENT_MESSAGES_PRESERVE) {
            break;
        }
        recentTokens += t;
        splitIndex = i;
    }
    if (splitIndex <= 1) return noop();

    const olderChat = chatHistory.slice(0, splitIndex);
    const recentChat = chatHistory.slice(splitIndex);
    const olderModel = modelMsgs.slice(0, splitIndex);
    const entities = extractEmbeddedEntities(olderModel);

    hooks.setCompressing(true);
    try {
        const summaryContent = await hooks.summarizeOlderSpan(
            olderModel,
            entities,
            options?.client,
            options?.signal,
            options?.model
        );
        const archivePath = await hooks.archiveAndDistillSpan({
            projectRoot: options?.projectRoot,
            projectId: options?.projectId,
            older: olderModel,
            summaryContent,
            estimatedTokens: estimateConversationTokens(olderModel),
            client: options?.client,
            model: options?.model,
        });

        const archivePointer = archivePath
            ? `\n\n[Archived uncompressed history (${olderChat.length} earlier messages): \`${archivePath}\` — retrieve exact details on demand with \`memory_search\` or \`memory_read\`]`
            : '';
        const checkpointText = `${SUMMARY_PREFIX}\n\n${summaryContent}${archivePointer}`;
        const compressedTokens = estimateStringTokens(checkpointText) + recentTokens;

        const checkpointChatMsg = buildCompactionCheckpointChatMessage({
            checkpointText,
            archivePath,
            archivedMessageCount: olderChat.length,
            originalTokens,
            compressedTokens,
        });

        const compressedHistory = [checkpointChatMsg, ...recentChat];
        hooks.onCompacted(compressedTokens);

        return {
            success: true,
            compressedHistory,
            originalTokens,
            compressedTokens,
            tokensSaved: Math.max(0, originalTokens - compressedTokens),
            didCompress: true,
            archivePath,
            archivedMessageCount: olderChat.length,
        };
    } finally {
        hooks.setCompressing(false);
    }
}

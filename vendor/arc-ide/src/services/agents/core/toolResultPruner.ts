/**
 * Deterministic Cache-Safe Tool Result Pruner & Large Output Spill Helper
 *
 * Extracted from MemoryManager so each module remains concise (< 500 lines).
 * Preserves KV prompt cache prefixes mid-turn and only prunes stale tool outputs
 * at fresh user turn boundaries above the prune threshold.
 */

import type { IPlatformStorage, ModelMessage } from '../types';
import {
    COMPACTABLE_TOOLS,
    KEEP_RECENT_PER_TOOL_AFTER_GAP,
    LOCAL_PERSIST_THRESHOLD,
    MAX_TOOL_RESULT_PREVIEW_CHARS,
    SESSION_GAP_THRESHOLD_MS,
    estimateConversationTokens,
    estimateStringTokens,
    getMessageText,
} from './compactionHelpers';

export interface PruneToolResultsOptions {
    isNewUserTurn: boolean;
    lastObservedPromptTokens: number;
    tokenPruneThreshold: number;
    lastModelTurnAt: number;
    keepRecentPerTool: number;
}

export function runPruneToolResults(
    messages: ModelMessage[],
    opts: PruneToolResultsOptions
): { messages: ModelMessage[]; prunedCount: number; savedTokens: number } {
    if (!opts.isNewUserTurn) return { messages, prunedCount: 0, savedTokens: 0 };

    const estimatedTokens = Math.max(estimateConversationTokens(messages), opts.lastObservedPromptTokens);
    if (estimatedTokens < opts.tokenPruneThreshold) {
        return { messages, prunedCount: 0, savedTokens: 0 };
    }

    const isColdGap = Date.now() - opts.lastModelTurnAt > SESSION_GAP_THRESHOLD_MS;
    const keepN = isColdGap ? KEEP_RECENT_PER_TOOL_AFTER_GAP : opts.keepRecentPerTool;

    const toolIndicesByName = new Map<string, number[]>();
    for (let i = 0; i < messages.length; i++) {
        const m = messages[i];
        if (m.role === 'tool' && m.name && COMPACTABLE_TOOLS.has(m.name)) {
            const list = toolIndicesByName.get(m.name) || [];
            list.push(i);
            toolIndicesByName.set(m.name, list);
        }
    }

    const indicesToPrune = new Set<number>();
    for (const indices of toolIndicesByName.values()) {
        if (indices.length > keepN) {
            for (const idx of indices.slice(0, indices.length - keepN)) {
                indicesToPrune.add(idx);
            }
        }
    }

    if (indicesToPrune.size === 0) return { messages, prunedCount: 0, savedTokens: 0 };

    let savedTokens = 0;
    const clonedMessages = messages.map((m, idx) => {
        if (!indicesToPrune.has(idx)) return m;
        const originalContent = getMessageText(m.content);
        const clearedMarker = `[Result cleared: ${originalContent.length} chars from tool '${m.name}' to preserve KV cache prefix]`;
        savedTokens += Math.max(0, estimateStringTokens(originalContent) - estimateStringTokens(clearedMarker));
        return { ...m, content: clearedMarker };
    });

    return { messages: clonedMessages, prunedCount: indicesToPrune.size, savedTokens };
}

export async function runMaybePersistLargeResult(params: {
    toolName: string;
    rawResult: any;
    sessionNamespace: string;
    storage?: IPlatformStorage;
}): Promise<any> {
    const { toolName, rawResult, sessionNamespace, storage } = params;
    if (rawResult === null || rawResult === undefined) return rawResult;

    let serialized = '';
    try {
        serialized = typeof rawResult === 'string' ? rawResult : JSON.stringify(rawResult);
    } catch {
        return rawResult;
    }

    if (serialized.length <= LOCAL_PERSIST_THRESHOLD) return rawResult;
    if (
        toolName === 'read_file' ||
        toolName === 'read_terminal_output' ||
        toolName === 'memory_read' ||
        toolName === 'deep_web_search' ||
        toolName === 'web_research' ||
        toolName.startsWith('ecad_') ||
        toolName.startsWith('kicad_')
    ) {
        return rawResult;
    }

    const spillKey = `tool_spill:${sessionNamespace}:${toolName}:${Date.now()}`;
    if (storage) {
        try {
            await storage.setItem(spillKey, serialized);
        } catch (err) {
            console.warn('[MemoryManager] Failed to persist large tool result:', err);
        }
    }

    const preview = serialized.slice(0, MAX_TOOL_RESULT_PREVIEW_CHARS);
    return {
        persisted: true,
        sessionKey: spillKey,
        originalLengthChars: serialized.length,
        toolName,
        message: `[Output too large (${serialized.length} chars) — saved to session storage: ${spillKey}]\n\nPreview (first ~${MAX_TOOL_RESULT_PREVIEW_CHARS} chars):\n${preview}\n...`,
    };
}

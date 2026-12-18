import { ChatMessage, AgentStep } from '../types';

/**
 * getStableMessageSequence - Ensures every message has a predictable order
 * index.
 */
export const getStableMessageSequence = (message: any, idx: number): number => {
    if (typeof message.sequence === 'number') return message.sequence;
    if (typeof message.order_index === 'number') return message.order_index;
    return idx;
};

/**
 * getStableMessageTime - Extracts a valid timestamp from various formats.
 */
export const getStableMessageTime = (message: any): number => {
    const ts = message.timestamp || message.createdAt || message.created_at;
    if (!ts) return Date.now();
    if (typeof ts === 'number') return ts;
    return new Date(ts).getTime();
};

/**
 * ensureSequentialHistory - Re-assigns sequences based on array order
 * to prevent UI jumping during re-renders or hydration.
 * Also guarantees every message has a unique non-empty id.
 */
export const ensureSequentialHistory = (messages: ChatMessage[]): ChatMessage[] => {
    if (!Array.isArray(messages) || messages.length === 0) return [];
    let mutated = false;
    const next = messages.map((message, idx) => {
        const expectedSeq = getStableMessageSequence(message, idx);
        const hasValidId = Boolean(message.id && message.id.trim());
        if (hasValidId && message.sequence === expectedSeq) {
            return message;
        }
        mutated = true;
        return {
            ...message,
            id: hasValidId ? message.id : `msg-${idx}-${message.timestamp ?? Date.now()}`,
            sequence: expectedSeq,
        };
    });
    return mutated ? next : messages;
};

/**
 * getNextMessageSequence - Finds the next available sequence number.
 */
export const getNextMessageSequence = (messages: ChatMessage[]): number => {
    if (!Array.isArray(messages) || messages.length === 0) return 0;
    return messages.reduce((max, message, idx) => {
        const sequence = getStableMessageSequence(message, idx);
        return Math.max(max, sequence);
    }, -1) + 1;
};

/**
 * mapStreamingToInterrupted - Converts an active stream into a persistent snapshot.
 * Ensures the 'parts' array is preserved as the source of truth.
 */
export const mapStreamingToInterrupted = (messages: ChatMessage[]): ChatMessage[] => {
    return messages.map(m => {
        if (!m.isStreaming) return m;
        
        // Finalize parts-based content for storage
        const textFromParts = (m.parts || [])
            .filter(p => p.type === 'text')
            .map(p => p.content)
            .join('');

        return {
            ...m,
            isStreaming: false,
            isInterrupted: true,
            text: textFromParts || m.text || '',
        };
    });
};

/**
 * hasVisibleContent - Validates if a message has enough content to be worth saving.
 */
export const hasVisibleContent = (msg: ChatMessage): boolean => {
    return (msg.text?.trim().length ?? 0) > 0 || 
           (msg.reasoning?.trim().length ?? 0) > 0 || 
           ((msg as any).steps?.length ?? 0) > 0 || 
           (msg.parts?.length ?? 0) > 0;
};

/**
 * mergeChatHistories - Merges two history arrays (e.g. Local and Cloud).
 * Deduplicates by ID and sorts by sequence to ensure the most complete
 * timeline is preserved.
 */
export const mergeChatHistories = (local: ChatMessage[], cloud: ChatMessage[]): ChatMessage[] => {
    if (!Array.isArray(local)) return cloud || [];
    if (!Array.isArray(cloud)) return local || [];

    const mergedMap = new Map<string, ChatMessage>();

    // 1. Add all cloud messages first (as the baseline)
    cloud.forEach(m => {
        if (m.id) mergedMap.set(m.id, m);
    });

    // 2. Add local messages, potentially overwriting cloud matches
    // (Local is usually the source of truth for the active session)
    local.forEach(m => {
        if (!m.id) return;
        
        const existing = mergedMap.get(m.id);
        if (!existing) {
            mergedMap.set(m.id, m);
        } else {
            // MERGE: If local has parts but cloud doesn't, or local is newer
            const localHasMore = (m.parts?.length ?? 0) > (existing.parts?.length ?? 0) || 
                                (m.text?.length ?? 0) > (existing.text?.length ?? 0);
            
            if (localHasMore) {
                mergedMap.set(m.id, { ...existing, ...m });
            }
        }
    });

    const mergedArray = Array.from(mergedMap.values());

    // Monotonicity Guard: Merging must NEVER shrink or truncate the local authoritative history
    if (Array.isArray(local) && mergedArray.length < local.length) {
        console.warn(`[mergeChatHistories] Guard: Merged count (${mergedArray.length}) smaller than local (${local.length}). Retaining local history.`);
        return local;
    }

    // 3. Sort by sequence, then by timestamp
    return ensureSequentialHistory(mergedArray.sort((a, b) => {
        const seqA = a.sequence ?? 0;
        const seqB = b.sequence ?? 0;
        if (seqA !== seqB) return seqA - seqB;
        return (a.timestamp ?? 0) - (b.timestamp ?? 0);
    }));
};

// Re-export cloud adapters for backward compatibility
export {
    createMessageId,
    toEpochMs,
    normalizeCloudRoleForDesktop,
    normalizeCloudMessageForDesktop,
    normalizeCloudMessagesForDesktop,
    serializeQueuedInstruction,
    serializeDesktopMessageForCloud,
    serializeDesktopMessagesForCloud
} from '../components/Chat/utils/cloudMessageAdapters';

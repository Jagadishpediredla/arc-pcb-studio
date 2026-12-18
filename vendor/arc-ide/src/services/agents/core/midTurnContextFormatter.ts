/**
 * Hidden System Context formatters for mid-turn user comments and queued follow-up messages.
 *
 * Uses the canonical `System Context:\n...\n\nUser Message:\n...` wrapper so the UI never
 * renders these directives while every agent running on AgentRuntimeLoop / adkLocalStreamer
 * receives consistent instructions with minimal token redundancy.
 */

export interface QueuedSendOptions {
    fromQueue?: boolean;
    remainingQueueCount?: number;
}

export interface MidTurnFormatOptions {
    includeFullProtocol: boolean;
    commentIndex?: number;
}

const FULL_PROTOCOL_SIGNATURE = '<mid_turn_comment>\nThis is an intermediate message sent by the user';

function extractMessageText(content: unknown): string {
    if (typeof content === 'string') return content;
    if (Array.isArray(content)) {
        return content
            .map((part) => (part && typeof part === 'object' && typeof (part as any).text === 'string' ? (part as any).text : ''))
            .join('\n');
    }
    return '';
}

/**
 * Returns true if the full mid-turn comment protocol is already present in the active
 * conversation context window (meaning subsequent mid-turn comments only need the 1-line tag).
 */
export function hasMidTurnProtocolInHistory(messages: ReadonlyArray<{ content?: unknown }>): boolean {
    for (let i = messages.length - 1; i >= 0; i--) {
        const text = extractMessageText(messages[i]?.content);
        if (text.includes(FULL_PROTOCOL_SIGNATURE)) {
            return true;
        }
    }
    return false;
}

/**
 * Formats an intermediate user comment injected while an agent is actively running.
 * - First occurrence in active context: full protocol (2-3 sentence acknowledgement + stop/priority rule).
 * - Subsequent occurrences: compact one-line tag noting it was tagged mid-turn to avoid redundancy.
 */
export function formatMidTurnUserMessage(
    guidanceText: string,
    options: MidTurnFormatOptions
): string {
    const trimmed = String(guidanceText || '').trim();
    if (!trimmed) return '';

    if (options.includeFullProtocol) {
        return [
            'System Context:',
            '<mid_turn_comment>',
            'This is an intermediate message sent by the user while you are actively working.',
            '- First, acknowledge the user\'s message directly in 2-3 concise sentences so they know you received it and what you are doing about it.',
            '- Act based on priority: if the user is asking you to stop, cancel, or pause, stop immediately and confirm; otherwise incorporate their request and continue.',
            '</mid_turn_comment>',
            '',
            'User Message:',
            trimmed,
        ].join('\n');
    }

    const indexTag = options.commentIndex && options.commentIndex > 1
        ? `Mid-turn user comment #${options.commentIndex}`
        : 'Mid-turn user comment';

    return [
        'System Context:',
        `<mid_turn_comment>${indexTag} tagged in the middle of your active run — acknowledge in 2-3 sentences and continue or stop based on priority.</mid_turn_comment>`,
        '',
        'User Message:',
        trimmed,
    ].join('\n');
}

/**
 * Compact one-line hidden context block for messages auto-drained from the user queue
 * after a turn completes, avoiding redundant multi-line instructions across large queues.
 */
export function formatQueuedFollowUpContext(remainingQueueCount?: number): string {
    if (remainingQueueCount && remainingQueueCount > 0) {
        return `<queued_message>This message was queued by the user (${remainingQueueCount} more queued after this).</queued_message>`;
    }
    return '<queued_message>This message was queued by the user.</queued_message>';
}

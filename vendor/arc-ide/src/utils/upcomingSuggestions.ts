import { AgentStep, ChatMessage } from '../types';

export interface UpcomingSuggestionItem {
    /** Concise 1-2 line plain-text label displayed on the compact suggestion card */
    text: string;
    /** Full prompt dispatched when the user clicks the suggestion */
    prompt: string;
    /** Legacy optional title preserved for backwards compatibility with earlier saved sessions */
    title?: string;
    /** Legacy optional benefit preserved for backwards compatibility with earlier saved sessions */
    benefit?: string;
}

export const UPCOMING_SUGGESTIONS_STORAGE_KEY = 'arc-enable_intent_suggestions';

export function readUpcomingSuggestionsSetting(): boolean {
    if (typeof localStorage === 'undefined') return true;
    try {
        return localStorage.getItem(UPCOMING_SUGGESTIONS_STORAGE_KEY) !== 'false';
    } catch {
        return true;
    }
}

/**
 * Strips any <upcoming>...</upcoming> blocks (and accidental wrapping code fences,
 * plus incomplete trailing <upcoming... chunks during streaming) so raw directive XML
 * never leaks into chat markdown.
 */
export function stripUpcomingTags(text: string, isStreaming: boolean = false): string {
    if (!text) return '';
    let cleaned = text.replace(
        /```(?:json|xml|html)?\s*\r?\n\s*(<\s*upcoming(?:\s+[^>]*)?>[\s\S]*?<\/\s*upcoming\s*>)\s*\r?\n\s*```/gi,
        '$1'
    );
    cleaned = cleaned.replace(/<\s*upcoming(?:\s+[^>]*)?>[\s\S]*?<\/\s*upcoming\s*>/gi, '');

    if (isStreaming) {
        cleaned = cleaned.replace(
            /(?:```(?:json|xml|html)?\s*\r?\n\s*)?<\s*u(?:p(?:c(?:o(?:m(?:i(?:n(?:g(?:\s+[^>]*)?>?)?)?)?)?)?)?)?[\s\S]*$/i,
            (match) => {
                if (/^\s*(?:```[^\n]*\n\s*)?<\s*(?:up|upc|upco|upcom|upcomi|upcomin|upcoming)(?:\s|>|$)/i.test(match)) {
                    return '';
                }
                return match;
            }
        );
    } else {
        cleaned = cleaned.replace(/<\s*upcoming(?:\s+[^>]*)?>[\s\S]*$/i, '');
    }

    return cleaned.trim();
}

export function hasPendingOrRunningTools(message: ChatMessage): boolean {
    const inspectSteps = (steps?: AgentStep[]) =>
        Array.isArray(steps) && steps.some((s) => s.status === 'running' || s.status === 'pending');

    if (inspectSteps(message.steps)) return true;
    if (Array.isArray(message.parts)) {
        for (const part of message.parts) {
            if (part.type === 'tool_group' && inspectSteps(part.steps)) {
                return true;
            }
        }
    }
    return false;
}

export function pickLastEffectiveModelMessage(history: ChatMessage[]): ChatMessage | null {
    if (!Array.isArray(history) || history.length === 0) return null;
    for (let i = history.length - 1; i >= 0; i--) {
        const msg = history[i];
        const hasParts = Array.isArray(msg.parts) && msg.parts.length > 0;
        const hasText = Boolean(msg.text && msg.text.trim().length > 0);
        if (msg.role === 'model' && !hasText && !hasParts && !msg.isStreaming && !msg.isError) {
            continue;
        }
        return msg.role === 'model' ? msg : null;
    }
    return null;
}

function collectCandidateText(message: ChatMessage): string {
    const chunks: string[] = [];
    if (Array.isArray(message.parts)) {
        for (const part of message.parts) {
            if (part.type === 'text' && part.content) {
                chunks.push(part.content);
            }
        }
    }
    if (message.text) {
        chunks.push(message.text);
    }
    return chunks.join('\n');
}

function normalizeCompactText(rawText: string): string {
    const cleaned = (rawText || '').replace(/\s+/g, ' ').trim();
    if (!cleaned) return '';
    if (cleaned.length <= 120) return cleaned;
    return cleaned.slice(0, 117).trimEnd() + '...';
}

function coerceSuggestionObject(entry: any): UpcomingSuggestionItem | null {
    if (!entry) return null;
    if (typeof entry === 'string') {
        const text = normalizeCompactText(entry);
        if (!text) return null;
        return {
            text,
            prompt: entry.trim(),
        };
    }
    if (typeof entry !== 'object') return null;

    const rawText = String(entry.text || entry.summary || entry.suggestion || '').trim();
    const rawTitle = String(entry.title || entry.label || entry.action || entry.name || entry.step || '').trim();
    const rawBenefit = String(entry.benefit || entry.reason || entry.why || entry.gain || entry.description || '').trim();
    const rawPrompt = String(entry.prompt || entry.message || entry.query || entry.command || rawText || rawTitle).trim();

    const text = normalizeCompactText(rawText || rawTitle || rawPrompt);
    if (!text || !rawPrompt) return null;

    return {
        text,
        prompt: rawPrompt,
        ...(rawTitle ? { title: rawTitle } : {}),
        ...(rawBenefit ? { benefit: rawBenefit } : {}),
    };
}

export function parseUpcomingBlock(rawInner: string): UpcomingSuggestionItem[] {
    const cleaned = (rawInner || '')
        .trim()
        .replace(/^```(?:json|text|xml)?\s*/i, '')
        .replace(/\s*```$/i, '')
        .trim();
    if (!cleaned) return [];

    try {
        const parsed = JSON.parse(cleaned);
        const list = Array.isArray(parsed)
            ? parsed
            : parsed?.suggestions || parsed?.items || parsed?.upcoming || [];
        if (Array.isArray(list)) {
            const items = list
                .map(coerceSuggestionObject)
                .filter((x): x is UpcomingSuggestionItem => Boolean(x))
                .slice(0, 3);
            if (items.length > 0) return items;
        }
    } catch {
        // Fallback: line-delimited or pipe-delimited items
    }

    const lines = cleaned
        .split(/\r?\n/)
        .map((l) => l.replace(/^[-*\d.)\s]+/, '').trim())
        .filter(Boolean);

    const fallbackItems: UpcomingSuggestionItem[] = [];
    for (const line of lines) {
        if (fallbackItems.length >= 3) break;
        const parts = line.split('|').map((s) => s.trim()).filter(Boolean);
        if (parts.length >= 2) {
            const text = normalizeCompactText(parts[0]);
            fallbackItems.push({
                text,
                prompt: parts[2] || parts[1] || parts[0],
                title: text,
                ...(parts[2] ? { benefit: parts[1] } : {}),
            });
        } else {
            const text = normalizeCompactText(line);
            fallbackItems.push({
                text,
                prompt: line,
            });
        }
    }
    return fallbackItems;
}

export function extractUpcomingSuggestions(message: ChatMessage | null | undefined): UpcomingSuggestionItem[] {
    if (!message || message.role !== 'model') return [];
    if (message.isStreaming || message.isError || message.isInterrupted) return [];
    if (hasPendingOrRunningTools(message)) return [];

    const combined = collectCandidateText(message);
    if (!combined) return [];

    const matches = [...combined.matchAll(/<\s*upcoming(?:\s+[^>]*)?>([\s\S]*?)<\/\s*upcoming\s*>/gi)];
    if (matches.length === 0) return [];

    const lastInner = matches[matches.length - 1]?.[1] || '';
    return parseUpcomingBlock(lastInner);
}

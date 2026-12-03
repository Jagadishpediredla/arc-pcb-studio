/**
 * ansiParser.ts — High-Performance ANSI Escape Sequence Parser
 * Optimized with fast-path bypass and LRU caching (High-Performance Runtime Blueprint)
 */

const expandTabs = (s: string): string => s.replace(/\t/g, '    ');
const ANSI_REGEX = /[\u001b\u009b][[()#;?]*(?:[0-9]{1,4}(?:;[0-9]{0,4})*)?[0-9A-ORZcf-nqry=><]/g;

export interface AnsiParsedResult {
    text: string;
    color: string;
}

const ANSI_CACHE = new Map<string, AnsiParsedResult>();
const MAX_ANSI_CACHE = 1000;

export const parseAnsi = (text: string): AnsiParsedResult => {
    if (!text) return { text: '', color: 'text-text-secondary' };

    // 1. Fast cache lookup (sub-microsecond)
    const cached = ANSI_CACHE.get(text);
    if (cached) return cached;

    // 2. Fast-path: If string has neither escape sequence nor tabs, skip regex replacement entirely
    const hasEscape = text.includes('\u001b') || text.includes('\u009b');
    const cleanText = hasEscape 
        ? expandTabs(text.replace(ANSI_REGEX, '')) 
        : (text.includes('\t') ? expandTabs(text) : text);

    let color = 'text-text-secondary';
    const lower = text.toLowerCase();
    if (lower.includes('error:') || lower.includes('failed:') || (hasEscape && text.includes('\u001b[31m'))) {
        color = 'text-rose-400 font-semibold';
    } else if (lower.includes('warning:') || (hasEscape && text.includes('\u001b[33m'))) {
        color = 'text-amber-400';
    } else if (lower.includes('success') || lower.includes('connected') || (hasEscape && text.includes('\u001b[32m'))) {
        color = 'text-emerald-400';
    } else if (lower.includes('info') || (hasEscape && text.includes('\u001b[34m'))) {
        color = 'text-cyan-400';
    }

    const result: AnsiParsedResult = { text: cleanText, color };

    // 3. Keep cache bounded
    if (ANSI_CACHE.size >= MAX_ANSI_CACHE) {
        ANSI_CACHE.clear();
    }
    ANSI_CACHE.set(text, result);

    return result;
};

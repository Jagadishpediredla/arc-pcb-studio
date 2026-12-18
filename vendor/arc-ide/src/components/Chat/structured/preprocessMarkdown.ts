import { unwrapMarkdownCodeWrappedDirectives } from '../../../utils/generativeUiTokenizer';

export const NUMBERED_LIST_MIDLINE_REGEX = /([^#\n\r\s])\s+(\d+\.\s+[A-Z])/g;
export const LIST_ITEM_LINE_REGEX = /^\s*(?:\d+[\.\)]|[*+-])\s+/;
export const UCP_PRODUCT_INLINE_REGEX = /\[\[UCP_PRODUCT:([\s\S]*?)\]\]/g;
export const MAX_PREPROCESSED_MD_CACHE = 96;
export const preprocessedMdCache = new Map<string, string>();

export function preprocessMarkdown(content: string): string {
    if (!content) return '';
    const cached = preprocessedMdCache.get(content);
    if (cached !== undefined) return cached;

    // SANITIZE_STREAMING_BASE64: prevent raw data:image/...;base64 streams from flashing in chat UI
    let safeContent = content
        .replace(/!\[([^\]]*)\]\(\s*data:image\/[a-zA-Z0-9.+-]+;base64,[A-Za-z0-9+/=\r\n\s]{32,}\)/g, '')
        .replace(/!\[([^\]]*)\]\(\s*data:image\/[^\)\r\n]*$/g, '')
        .replace(/data:image\/[a-zA-Z0-9.+-]+;base64,[A-Za-z0-9+/=]{64,}/g, '');
    let processed = unwrapMarkdownCodeWrappedDirectives(safeContent)
        .replace(NUMBERED_LIST_MIDLINE_REGEX, '$1\n$2');

    const lines = processed.split('\n');
    const processedLines: string[] = [];
    let inCodeBlock = false;

    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const trimmed = line.trim();

        if (trimmed.startsWith('```')) {
            inCodeBlock = !inCodeBlock;
            processedLines.push(line);
            continue;
        }

        if (inCodeBlock) {
            processedLines.push(line);
            continue;
        }

        const isListItem = LIST_ITEM_LINE_REGEX.test(line);

        if (isListItem && i > 0) {
            const prevLine = processedLines[processedLines.length - 1];
            const prevTrimmed = prevLine.trim();

            if (prevTrimmed !== '') {
                const prevIsListItem = LIST_ITEM_LINE_REGEX.test(prevLine);
                if (!prevIsListItem) {
                    processedLines.push('');
                }
            }
        }

        processedLines.push(line);
    }

    processed = processedLines.join('\n');
    processed = processed.replace(UCP_PRODUCT_INLINE_REGEX, '[PRODUCT:$1](product:$1)');

    if (preprocessedMdCache.size >= MAX_PREPROCESSED_MD_CACHE) {
        const oldestKey = preprocessedMdCache.keys().next().value;
        if (oldestKey !== undefined) preprocessedMdCache.delete(oldestKey);
    }
    preprocessedMdCache.set(content, processed);

    return processed;
}

/**
 * tokenization.ts - Deterministic segment parser for Smart Tokens
 * 
 * Logic to detect code, youtube links, general links, and long text,
 * and wrap them in universal markers for UI abstraction.
 */

export type BlockType = 'code' | 'youtube' | 'link' | 'text' | 'normal' | 'selection' | 'serial' | 'terminal' | 'terminal-output' | 'file' | 'folder' | 'problems' | 'image' | 'table' | 'layout' | 'ui-element' | 'circuit-component' | 'circuit-connection' | 'mcad-part' | 'chat' | 'html' | 'mermaid' | 'viz' | 'chart' | 'katex' | 'ui-error';

export interface ContentBlock {
    type: BlockType;
    content: string;
    label?: string; // Descriptive name (e.g., 'main.cpp')
    metadata?: Record<string, any>;
}

const YT_REGEX = /youtube\.com\/watch\?v=|youtu\.be\/|youtube\.com\/shorts\//;
const LINK_REGEX = /(https?:\/\/[^\s]+)/g;

/**
 * Heuristic language detection for code fragments
 */
function detectLanguage(content: string): string {
    if (/#include\s*<[Aa]rduino\.h>|void\s+setup\(\)|void\s+loop\(\)/.test(content)) return 'arduino';
    if (/#include|#define|int\s+main\(|char\*\*|printf\(/.test(content)) return 'c_cpp';
    if (/function|const\s+|let\s+|=>|console\.log/.test(content)) return 'javascript';
    if (/import\s+.*;|class\s+\w+\s+{/.test(content)) return 'typescript';
    return 'code';
}

/**
 * Detects the type of a content segment
 */
export function detectType(content: string): BlockType {
    const trimmed = content.trim();
    
    // 1. YouTube Detection
    if (YT_REGEX.test(trimmed)) return 'youtube';

    // 2. Link Detection (Generic)
    if (/^https?:\/\/[^\s]+$/.test(trimmed)) {
        if (/\.pdf($|\?)/i.test(trimmed)) return 'link';
        return 'link';
    }

    // 3. Explicitly Fenced Code Blocks
    if (trimmed.startsWith('```') && trimmed.endsWith('```')) return 'code';

    // All plain text, prompts, voice input, and normal code remain editable text - never auto-chipped
    return 'normal';
}

/**
 * Wraps special content segments with universal markers
 */
export function wrapWithMarkers(text: string, label?: string): string {
    if (!text) return '';

    // If already has markers, don't double wrap
    if (text.includes('<<BLOCK:')) return text;

    const trimmed = text.trim();
    const type = detectType(trimmed);
    
    if (type !== 'normal') {
        let blockTypeStr: string = type;
        if (type === 'code') {
            const lang = detectLanguage(trimmed);
            blockTypeStr = `code:${lang}`;
        }
        
        const labelPart = label ? `:${label}` : '';
        return `<<BLOCK:${blockTypeStr}${labelPart}>>\n${trimmed}\n<<END>>`;
    }

    return text;
}

/**
 * Parses text containing markers into an array of strings and ContentBlocks
 */
export function parseMarkers(text: string): (string | ContentBlock)[] {
    const result: (string | ContentBlock)[] = [];
    if (!text) return result;

    // Pattern: <<BLOCK:type[:label][:path][:lineStart][:lineEnd][:language]>>
    const blockRegex = /<<BLOCK:([^>]+)>>\n?([\s\S]*?)\n?<<END>>/g;
    let lastIndex = 0;
    let match;

    while ((match = blockRegex.exec(text)) !== null) {
        if (match.index > lastIndex) {
            result.push(text.substring(lastIndex, match.index));
        }

        const typeLine = match[1];
        const content = match[2];
        const parts = typeLine.split(':');
        const typeBase = parts[0];
        
        const metadata: Record<string, any> = {};
        let type: BlockType = 'text';

        // Positional extraction from header: type:label:path:lineStart:lineEnd:language
        // Note: Specific types like 'code' or 'selection' historicaly have different orders,
        // but we are moving towards a unified metadata mapping.
        const safeDecode = (s?: string) => {
            if (!s) return '';
            try { return decodeURIComponent(s); } catch { return s; }
        };

        if (typeBase === 'code') {
            type = 'code';
            metadata.language = parts[1] || 'text';
            metadata.label = safeDecode(parts[2]);
            // New extended format: code:lang:label:path:lineStart:lineEnd
            if (parts.length > 3) metadata.path = safeDecode(parts[3]);
            if (parts.length > 4) metadata.lineStart = parts[4];
            if (parts.length > 5) metadata.lineEnd = parts[5];
        } else if (typeBase === 'selection') {
            type = 'selection';
            metadata.label = safeDecode(parts[1]);
            metadata.language = parts[2] || 'text';
            if (parts.length > 3) metadata.path = safeDecode(parts[3]);
            if (parts.length > 4) metadata.lineStart = parts[4];
            if (parts.length > 5) metadata.lineEnd = parts[5];
        } else {
            // Generic types: type:label:path:lineStart:lineEnd
            type = (['youtube', 'link', 'text', 'normal', 'serial', 'terminal', 'terminal-output', 'problems', 'file', 'folder', 'image', 'table', 'layout', 'ui-element', 'circuit-component', 'circuit-connection', 'chat', 'html', 'mermaid', 'viz', 'chart', 'katex', 'ui-error'].includes(typeBase) ? typeBase as BlockType : 'text');
            metadata.label = safeDecode(parts[1]);
            if (parts.length > 2) metadata.path = safeDecode(parts[2]);
            if (parts.length > 3) metadata.lineStart = parts[3];
            if (parts.length > 4) metadata.lineEnd = parts[4];
            if (parts.length > 5) metadata.language = parts[5];
        }

        // Common metrics
        if (type === 'code' || type === 'text' || type === 'table') {
            metadata.lines = content.split('\n').length;
            metadata.chars = content.length;
        }

        result.push({
            type,
            content,
            label: metadata.label || undefined,
            metadata
        });

        lastIndex = match.index + match[0].length;
    }

    // Push remaining text
    if (lastIndex < text.length) {
        result.push(text.substring(lastIndex));
    }

    return result;
}

/**
 * Strips markers to get raw text for AI or storage (if needed in raw form)
 */
export function stripMarkers(text: string): string {
    return text.replace(/<<BLOCK:[\w:]+>>\n?|<<END>>/g, '').trim();
}

/**
 * Normalizes input segments: expands any string containing <<BLOCK:...>> markers
 * into interactive ContentBlocks, cleans leading newlines after blocks, and
 * guarantees that the segments array ends with a string so the textarea is always available.
 */
export function normalizeChatSegments(segments: (string | ContentBlock)[]): (string | ContentBlock)[] {
    if (!segments || segments.length === 0) return [''];

    const expanded: (string | ContentBlock)[] = [];
    for (const seg of segments) {
        if (typeof seg === 'string') {
            if (seg.includes('<<BLOCK:')) {
                const parsed = parseMarkers(seg);
                expanded.push(...parsed);
            } else {
                expanded.push(seg);
            }
        } else if (seg) {
            expanded.push(seg);
        }
    }

    const cleaned: (string | ContentBlock)[] = [];
    for (let i = 0; i < expanded.length; i++) {
        const item = expanded[i];
        if (typeof item === 'string') {
            const text = (i > 0 && typeof expanded[i - 1] !== 'string')
                ? item.replace(/^[\r\n]+/, '')
                : item;
            if (text !== '' || i === expanded.length - 1) {
                cleaned.push(text);
            }
        } else {
            cleaned.push(item);
        }
    }

    if (cleaned.length === 0 || typeof cleaned[cleaned.length - 1] !== 'string') {
        cleaned.push('');
    }

    return cleaned;
}


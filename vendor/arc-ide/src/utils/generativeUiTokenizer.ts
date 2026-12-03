/**
 * generativeUiTokenizer.ts — Unified XML & Generative UI Directive Tokenizer
 *
 * Provides shared, high-reliability parsing of Generative UI directives (<arc-ui>, <chart>, <viz>, <mermaid>)
 * across both Chat responses (StructuredResponse) and Markdown documents (MarkdownPreview).
 */

/**
 * Master regex matching isolated Generative UI directives and specialized Markdown extensions.
 * Case-insensitive (gi) and supports opening tags with arbitrary attributes (e.g. <arc-ui title="...">).
 */
export const GENERATIVE_UI_TAG_REGEX = /(<\s*arc[\s\-_]?ui(?:\s+[^>]*)?>[\s\S]*?<\/\s*arc[\s\-_]?ui\s*>|<\s*(?:ui|arc)[\-_]?nav(?:\s+[^>]*)?>[\s\S]*?<\/\s*(?:ui|arc)[\-_]?nav\s*>|<\s*ui(?:\s+[^>]*)?>[\s\S]*?<\/\s*ui\s*>|<\s*html[-_]render(?:\s+[^>]*)?>[\s\S]*?<\/\s*html[-_]render\s*>|<\s*mermaid(?:\s+[^>]*)?>[\s\S]*?<\/\s*mermaid\s*>|<\s*viz(?:\s+[^>]*)?>[\s\S]*?<\/\s*viz\s*>|<\s*chart(?:\s+[^>]*)?>[\s\S]*?<\/\s*chart\s*>|<\s*chart-file(?:\s+[^>]*)?>[\s\S]*?<\/\s*chart-file\s*>|<\s*agui(?:\s+[^>]*)?>[\s\S]*?<\/\s*agui\s*>|<\s*basket(?:\s+[^>]*)?>[\s\S]*?<\/\s*basket\s*>|<\s*suggest(?:\s+[^>]*)?>[\s\S]*?<\/\s*suggest\s*>|<\s*upcoming(?:\s+[^>]*)?>[\s\S]*?<\/\s*upcoming\s*>|<\s*added(?:\s+[^>]*)?>[\s\S]*?<\/\s*added\s*>|<\s*removed(?:\s+[^>]*)?>[\s\S]*?<\/\s*removed\s*>|\[\[TECHNICAL_IMAGE:[\s\S]*?\]\]|\[\[ITEM:[\s\S]*?\]\]|\[\[BASKET:[\s\S]*?\]\]|\[(?:\*\*)?PROPOSAL:[\s\S]*?(?:\*\*)?\]|```[mM]ermaid[\s\S]*?```|```(?:arc-)?chart[\s\S]*?```|```(?:viz|waveform|circuit|timing|pid|simulation|system)[\s\S]*?```|```(?:arc[-_]?ui|ui|html-render|html-preview|interactive-html)[\s\S]*?```|\$\$[\s\S]*?\$\$)/gi;

/**
 * Strips outer wrapper tags and code fences from an interactive UI snippet,
 * safely handling tags with attributes and varying whitespace.
 */
export function cleanUiSnippet(raw: string): string {
    let content = (raw || '').trim();
    // Strip opening tags with optional attributes: <arc-ui>, <arc-ui title="...">, <arc ui ...>, <ui>, <html_render>
    content = content.replace(/^<\s*(?:html[-_]render|arc[\s\-_]?ui|ui)(?:\s+[^>]*)?>?\s*/i, '');
    // Strip closing tags
    content = content.replace(/\s*<\/\s*(?:html[-_]render|arc[\s\-_]?ui|ui)\s*>\s*$/i, '');
    // Strip code fences: ```arc-ui, ```ui, ```html-render, etc.
    content = content.replace(/^```(?:html-render|html-preview|interactive-html|arc[\s\-_]?ui|ui)?[^\n]*\r?\n?/i, '');
    content = content.replace(/\s*```$/i, '');
    return content.trim();
}

/**
 * Extracts a human-readable title or component name from a Generative UI snippet.
 * Checks tag attributes (title, name), in-flight attributes, and inner headings.
 */
export function extractUiTitle(raw: string): string {
    if (!raw) return 'Live Interface';

    // 1. Tag attributes: title="..." or name="..."
    const attrMatch = raw.match(/(?:title|name)=["']([^"']+)["']/i);
    if (attrMatch && attrMatch[1]?.trim()) {
        return attrMatch[1].trim();
    }

    // 2. In-flight tag attribute before closing quote: title="Motor Tuning
    const inFlightAttr = raw.match(/(?:title|name)=["']([^"'\r\n>]+)(?:["'>]|$)/i);
    if (inFlightAttr && inFlightAttr[1]?.trim()) {
        return inFlightAttr[1].trim();
    }

    // 3. Inner headings inside HTML snippet: <h1>...</h4> or <title> or bold text
    const headingMatch = raw.match(/<h[1-4][^>]*>([\s\S]*?)<\/h[1-4]>/i)
        || raw.match(/<title[^>]*>([\s\S]*?)<\/title>/i)
        || raw.match(/class=["'][^"']*(?:font-bold|font-semibold)[^"']*["'][^>]*>([\s\S]*?)<\/(?:div|span|h[1-4]|p)>/i);
    if (headingMatch && headingMatch[1]?.trim()) {
        const clean = headingMatch[1].replace(/<[^>]*>/g, '').trim();
        if (clean && clean.length > 0 && clean.length <= 48) {
            return clean;
        }
    }

    return 'Live Interface';
}

/**
 * Unwraps XML directives that were accidentally wrapped inside markdown code fences by an LLM
 * (e.g. ```html \n <arc-ui>...</arc-ui> \n ```) so they render as interactive components.
 */
export function unwrapMarkdownCodeWrappedDirectives(content: string): string {
    if (!content) return '';
    let res = content.replace(
        /```(?:html|xml)?\s*\r?\n\s*(<(?:arc[\s\-_]?ui|(?:ui|arc)[\-_]?nav|ui|html[-_]render|mermaid|viz|chart|chart-file)(?:\s+[^>]*)?>[\s\S]*?<\/(?:arc[\s\-_]?ui|(?:ui|arc)[\-_]?nav|ui|html[-_]render|mermaid|viz|chart|chart-file)\s*>)\s*\r?\n\s*```/gi,
        '$1'
    );
    // Unwraps in-flight unclosed directive inside fence
    res = res.replace(
        /```(?:html|xml)?\s*\r?\n\s*(<(?:arc[\s\-_]?ui|(?:ui|arc)[\-_]?nav|ui|html[-_]render|mermaid|viz|chart|chart-file|basket|suggest|upcoming)[\s\S]*)$/i,
        '$1'
    );
    return res;
}

/**
 * Determines the specific generative directive type from a matched block string.
 */
export function getDirectiveType(part: string): 'arc-ui' | 'ui-nav' | 'html-render' | 'mermaid' | 'viz' | 'chart' | 'chart-file' | 'agui' | 'basket' | 'suggest' | 'upcoming' | 'added' | 'removed' | 'image' | 'proposal' | 'item' | 'katex' | 'markdown' {
    const trimmed = (part || '').trim();
    if (!trimmed) return 'markdown';

    // KaTeX display math
    if (/^\$\$[\s\S]*\$\$$/.test(trimmed)) return 'katex';

    // Fenced code blocks
    if (/^```(?:arc[\s\-_]?ui|ui|html-render|html-preview|interactive-html)/i.test(trimmed)) return 'arc-ui';
    if (/^```[mM]ermaid/i.test(trimmed)) return 'mermaid';
    if (/^```(?:arc-)?chart/i.test(trimmed)) return 'chart';
    if (/^```(?:viz|waveform|circuit|timing|pid|simulation|system)/i.test(trimmed)) return 'viz';

    // Direct XML tags
    if (/^<\s*(?:ui|arc)[\-_]?nav(?:\s+[^>]*)?>/i.test(trimmed)) return 'ui-nav';
    if (/^<\s*arc[\s\-_]?ui(?:\s+[^>]*)?>/i.test(trimmed) || /^<\s*ui(?:\s+[^>]*)?>/i.test(trimmed)) return 'arc-ui';
    if (/^<\s*html[-_]render(?:\s+[^>]*)?>/i.test(trimmed)) return 'html-render';
    if (/^<\s*mermaid(?:\s+[^>]*)?>/i.test(trimmed)) return 'mermaid';
    if (/^<\s*viz(?:\s+[^>]*)?>/i.test(trimmed)) return 'viz';
    if (/^<\s*chart(?:\s+[^>]*)?>/i.test(trimmed)) return 'chart';
    if (/^<\s*chart-file(?:\s+[^>]*)?>/i.test(trimmed)) return 'chart-file';
    if (/^<\s*agui(?:\s+[^>]*)?>/i.test(trimmed)) return 'agui';
    if (/^<\s*basket(?:\s+[^>]*)?>/i.test(trimmed)) return 'basket';
    if (/^<\s*suggest(?:\s+[^>]*)?>/i.test(trimmed)) return 'suggest';
    if (/^<\s*upcoming(?:\s+[^>]*)?>/i.test(trimmed)) return 'upcoming';
    if (/^<\s*added(?:\s+[^>]*)?>/i.test(trimmed)) return 'added';
    if (/^<\s*removed(?:\s+[^>]*)?>/i.test(trimmed)) return 'removed';

    // Macro tokens
    if (trimmed.startsWith('[[TECHNICAL_IMAGE:')) return 'image';
    if (trimmed.startsWith('[[ITEM:')) return 'item';
    if (trimmed.startsWith('[[BASKET:')) return 'basket';
    if (/^\[(?:\*\*)?PROPOSAL:/.test(trimmed)) return 'proposal';

    return 'markdown';
}

export interface GenerativeUiToken {
    type: 'arc-ui' | 'ui-nav' | 'html-render' | 'mermaid' | 'viz' | 'chart' | 'chart-file' | 'agui' | 'basket' | 'suggest' | 'upcoming' | 'added' | 'removed' | 'image' | 'proposal' | 'item' | 'katex' | 'markdown';
    raw: string;
    isComplete: boolean;
    title?: string;
    icon?: string;
}

export function extractDirectiveMetadata(dirType: GenerativeUiToken['type'], raw: string): { title: string; icon: string } {
    switch (dirType) {
        case 'arc-ui':
            return { title: extractUiTitle(raw), icon: 'widgets' };
        case 'ui-nav':
            return { title: extractUiTitle(raw) || 'UI Navigation Action', icon: 'near_me' };
        case 'html-render':
            return { title: extractUiTitle(raw) || 'HTML5 Widget', icon: 'html' };
        case 'mermaid': {
            const lower = (raw || '').toLowerCase();
            let title = 'Architecture Diagram';
            if (lower.includes('sequencediagram')) title = 'Sequence Diagram';
            else if (lower.includes('classdiagram')) title = 'Class Diagram';
            else if (lower.includes('statediagram')) title = 'State Diagram';
            else if (lower.includes('erdiagram')) title = 'Entity Relationship Diagram';
            else if (lower.includes('flowchart') || lower.includes('graph')) title = 'System Architecture Flow';
            return { title, icon: 'schema' };
        }
        case 'viz': {
            const lower = (raw || '').toLowerCase();
            let title = 'Telemetry Visualizer';
            if (lower.includes('waveform')) title = 'Waveform Analysis';
            else if (lower.includes('circuit')) title = 'Circuit Simulation';
            else if (lower.includes('timing')) title = 'Timing Diagram';
            else if (lower.includes('pid')) title = 'PID Controller Tuning';
            else if (lower.includes('simulation') || lower.includes('system')) title = 'System Simulation';
            return { title, icon: 'monitoring' };
        }
        case 'chart':
        case 'chart-file': {
            const titleMatch = (raw || '').match(/"title"\s*:\s*"([^"]+)"/i);
            const title = titleMatch ? titleMatch[1].trim() : 'Quantitative Analytics';
            return { title, icon: 'bar_chart' };
        }
        case 'agui':
            return { title: 'Workspace Dashboard', icon: 'dashboard' };
        case 'katex':
            return { title: 'Mathematical Formula', icon: 'calculate' };
        case 'basket':
            return { title: 'Hardware Basket', icon: 'shopping_bag' };
        case 'suggest':
            return { title: 'Component Suggestion', icon: 'recommend' };
        case 'upcoming':
            return { title: 'Next Steps', icon: 'bolt' };
        case 'item':
            return { title: 'Hardware Component', icon: 'inventory_2' };
        case 'proposal':
            return { title: 'Action Plan', icon: 'assignment' };
        case 'image':
            return { title: 'Technical Diagram', icon: 'image' };
        case 'added':
            return { title: 'Diff Addition', icon: 'add_circle' };
        case 'removed':
            return { title: 'Diff Deletion', icon: 'remove_circle' };
        default:
            return { title: 'Component Block', icon: 'widgets' };
    }
}

export function getInflightDirectiveType(snippet: string): GenerativeUiToken['type'] {
    const trimmed = (snippet || '').trim();
    if (/^<\s*mermaid|^```[mM]ermaid/i.test(trimmed)) return 'mermaid';
    if (/^<\s*viz|^```(?:viz|waveform|circuit|timing|pid|simulation|system)/i.test(trimmed)) return 'viz';
    if (/^<\s*chart-file/i.test(trimmed)) return 'chart-file';
    if (/^<\s*chart|^```(?:arc-)?chart/i.test(trimmed)) return 'chart';
    if (/^<\s*agui/i.test(trimmed)) return 'agui';
    if (/^<\s*basket|^\[\[BASKET:/i.test(trimmed)) return 'basket';
    if (/^<\s*suggest/i.test(trimmed)) return 'suggest';
    if (/^<\s*upcoming/i.test(trimmed)) return 'upcoming';
    if (/^<\s*added/i.test(trimmed)) return 'added';
    if (/^<\s*removed/i.test(trimmed)) return 'removed';
    if (/^\[\[TECHNICAL_IMAGE:/i.test(trimmed)) return 'image';
    if (/^\[\[ITEM:/i.test(trimmed)) return 'item';
    if (/^\[(?:\*\*)?PROPOSAL:/i.test(trimmed)) return 'proposal';
    if (/^\$\$/i.test(trimmed)) return 'katex';
    if (/^<\s*(?:ui|arc)[\-_]?nav/i.test(trimmed)) return 'ui-nav';
    if (/^<\s*html[-_]render/i.test(trimmed)) return 'html-render';
    return 'arc-ui';
}

function autoCloseDirective(dirType: GenerativeUiToken['type'], raw: string): string {
    switch (dirType) {
        case 'arc-ui': return raw + '\n</arc-ui>';
        case 'ui-nav': return raw + '\n</ui-nav>';
        case 'html-render': return raw + '\n</html-render>';
        case 'mermaid': return raw.startsWith('```') ? raw + '\n```' : raw + '\n</mermaid>';
        case 'viz': return raw.startsWith('```') ? raw + '\n```' : raw + '\n</viz>';
        case 'chart': return raw.startsWith('```') ? raw + '\n```' : raw + '\n</chart>';
        case 'chart-file': return raw + '\n</chart-file>';
        case 'agui': return raw + '\n</agui>';
        case 'basket': return raw.startsWith('[[') ? raw + ']]' : raw + '\n</basket>';
        case 'suggest': return raw + '\n</suggest>';
        case 'upcoming': return raw + '\n</upcoming>';
        case 'added': return raw + '\n</added>';
        case 'removed': return raw + '\n</removed>';
        case 'image': return raw + ']]';
        case 'item': return raw + ']]';
        case 'proposal': return raw + ']';
        case 'katex': return raw + '\n$$';
        default: return raw;
    }
}

const ALL_INFLIGHT_DIRECTIVES_REGEX = /(?:<\s*(?:arc[\s\-_]?ui|(?:ui|arc)[\-_]?nav|ui|html[-_]render|mermaid|viz|chart-file|chart|agui|basket|suggest|upcoming|added|removed)(?:\s+[^>]*)?>?|```(?:arc[\s\-_]?ui|ui|html-render|html-preview|interactive-html|[mM]ermaid|(?:arc-)?chart|viz|waveform|circuit|timing|pid|simulation|system)[^\n]*\r?\n?|\[\[(?:TECHNICAL_IMAGE|ITEM|BASKET):|\[(?:\*\*)?PROPOSAL:|\$\$)/i;

/**
 * Finds the end index of a markdown inline code span or non-directive fenced code block
 * if `index` lies inside one; otherwise returns -1.
 */
function findEnclosingMarkdownCodeEnd(text: string, index: number): number {
    // 1. Check if inside standard fenced code blocks that are NOT generative UI directives
    const codeBlockRegex = /```([a-zA-Z0-9_-]*)\r?\n[\s\S]*?\r?\n```/g;
    let match: RegExpExecArray | null;
    while ((match = codeBlockRegex.exec(text)) !== null) {
        const lang = (match[1] || '').toLowerCase();
        const isDirectiveFence = /^(?:arc[-_]?ui|ui|html-render|html-preview|interactive-html|[mM]ermaid|(?:arc-)?chart|viz|waveform|circuit|timing|pid|simulation|system)$/.test(lang);
        const end = match.index + match[0].length;
        if (!isDirectiveFence && index >= match.index && index < end) {
            return end;
        }
    }

    // 2. Check if inside an inline code span: `...`
    const inlineCodeRegex = /`[^`\n]+`/g;
    while ((match = inlineCodeRegex.exec(text)) !== null) {
        const end = match.index + match[0].length;
        if (index >= match.index && index < end) {
            return end;
        }
    }

    return -1;
}

/**
 * Checks whether inner directive content matches expected syntax
 * (e.g. JSON for viz/chart, keywords for mermaid, markup for arc-ui)
 * to prevent plain-text tag mentions (like "the <viz> tag") from crashing the renderer.
 */
export function isValidDirectiveContent(dirType: string, innerContent: string, isStreaming: boolean = false): boolean {
    const trimmed = (innerContent || '').trim();
    if (!trimmed) {
        return isStreaming;
    }
    const unFenced = trimmed.replace(/^```(?:json|text|xml|html)?\s*/i, '').trim();

    switch (dirType) {
        case 'viz':
        case 'chart':
        case 'basket':
        case 'suggest':
            return unFenced.startsWith('{') || unFenced.startsWith('[');
        case 'upcoming':
            return true;
        case 'chart-file':
            return true;
        case 'mermaid':
            if (isStreaming && /^(?:%%|fl|flo|flow|gr|gra|seq|sta|cla|er|jo|ga|pi|gi|qu|xy|pa|ar|c4|ti|mi)/i.test(unFenced)) {
                return true;
            }
            return /^(?:%%[\s\S]*?\n\s*)*(?:flowchart|graph|sequencediagram|statediagram(?:-v2)?|classdiagram|erdiagram|journey|gantt|pie|gitgraph|quadrantchart|xychart(?:-beta)?|packet-beta|architecture-beta|c4context|timeline|mindmap)/i.test(unFenced);
        case 'ui-nav':
            return isStreaming ? unFenced.startsWith('{') || !unFenced : unFenced.startsWith('{');
        case 'arc-ui':
        case 'html-render':
            if (isStreaming) {
                return (
                    /^<(?:!doctype|!--|[a-z]|\/|$)/i.test(unFenced) ||
                    /^```/i.test(trimmed) ||
                    unFenced === '<'
                );
            }
            return /^<(?:!doctype|!--|[a-z])/i.test(unFenced);
        default:
            return true;
    }
}

/**
 * Extracts inner payload string from a matched directive.
 */
function extractDirectivePayload(dirType: string, raw: string): string {
    let clean = (raw || '').trim();
    clean = clean.replace(/^<\s*(?:arc[\s\-_]?ui|(?:ui|arc)[\-_]?nav|ui|html[-_]render|mermaid|viz|chart-file|chart|agui|basket|suggest|upcoming|added|removed)(?:\s+[^>]*)?>?\s*/i, '');
    clean = clean.replace(/\s*<\/\s*(?:arc[\s\-_]?ui|(?:ui|arc)[\-_]?nav|ui|html[-_]render|mermaid|viz|chart-file|chart|agui|basket|suggest|upcoming|added|removed)\s*>?\s*$/i, '');
    clean = clean.replace(/^```[a-zA-Z0-9_-]*\r?\n?/i, '').replace(/\r?\n?```$/i, '');
    clean = clean.replace(/^\[\[[A-Z_]+:\s*/i, '').replace(/\s*\]\]$/i, '');
    return clean.trim();
}

function advancePastFalseTagStart(rawMatch: string, matchIndex: number): number {
    const openEnd = rawMatch.indexOf('>');
    if (openEnd !== -1 && openEnd < rawMatch.length - 1) {
        return matchIndex + openEnd + 1;
    }
    return matchIndex + 1;
}

export function tokenizeGenerativeStream(content: string, isStreaming: boolean = false): GenerativeUiToken[] {
    if (!content) return [];
    const text = unwrapMarkdownCodeWrappedDirectives(content);
    if (!text) return [];

    const tokens: GenerativeUiToken[] = [];
    const closedRegex = new RegExp(GENERATIVE_UI_TAG_REGEX.source, 'gi');
    const matches: Array<{ index: number; raw: string; dirType: GenerativeUiToken['type'] }> = [];

    let cursor = 0;
    while (cursor < text.length) {
        closedRegex.lastIndex = cursor;
        const m = closedRegex.exec(text);
        if (!m) break;

        const matchIndex = m.index ?? 0;
        const codeEnd = findEnclosingMarkdownCodeEnd(text, matchIndex);
        if (codeEnd !== -1) {
            cursor = Math.max(codeEnd, matchIndex + 1);
            continue;
        }

        const rawMatch = m[0];
        const dirType = getDirectiveType(rawMatch);
        if (dirType !== 'markdown') {
            const payload = extractDirectivePayload(dirType, rawMatch);
            if (!isValidDirectiveContent(dirType, payload, false)) {
                cursor = advancePastFalseTagStart(rawMatch, matchIndex);
                continue;
            }
        }

        matches.push({ index: matchIndex, raw: rawMatch, dirType });
        cursor = matchIndex + rawMatch.length;
    }

    let lastIndex = 0;

    for (const match of matches) {
        const matchIndex = match.index;
        if (matchIndex > lastIndex) {
            const leading = text.slice(lastIndex, matchIndex);
            if (leading.trim()) {
                tokens.push({ type: 'markdown', raw: leading, isComplete: true });
            }
        }

        const rawMatch = match.raw;
        const dirType = match.dirType;
        const meta = extractDirectiveMetadata(dirType, rawMatch);

        tokens.push({
            type: dirType,
            raw: rawMatch,
            isComplete: true,
            title: meta.title,
            icon: meta.icon,
        });

        lastIndex = matchIndex + rawMatch.length;
    }

    // Process remaining trailing content after last closed match
    if (lastIndex < text.length) {
        const tail = text.slice(lastIndex);
        const inflightRegex = new RegExp(ALL_INFLIGHT_DIRECTIVES_REGEX.source, 'gi');
        let tailCursor = 0;
        let resolvedInFlight: { index: number; raw: string; dirType: GenerativeUiToken['type'] } | null = null;

        while (tailCursor < tail.length) {
            inflightRegex.lastIndex = tailCursor;
            const inFlightMatch = inflightRegex.exec(tail);
            if (!inFlightMatch || inFlightMatch.index === undefined) break;

            const absIdx = lastIndex + inFlightMatch.index;
            const codeEnd = findEnclosingMarkdownCodeEnd(text, absIdx);
            if (codeEnd !== -1) {
                tailCursor = Math.max(codeEnd - lastIndex, inFlightMatch.index + 1);
                continue;
            }

            const inFlightRaw = tail.slice(inFlightMatch.index);
            const dirType = getInflightDirectiveType(inFlightRaw);
            const inFlightPayload = extractDirectivePayload(dirType, inFlightRaw);

            if (!isValidDirectiveContent(dirType, inFlightPayload, isStreaming)) {
                tailCursor = inFlightMatch.index + Math.max(1, inFlightMatch[0].length);
                continue;
            }

            resolvedInFlight = {
                index: inFlightMatch.index,
                raw: inFlightRaw,
                dirType,
            };
            break;
        }

        if (resolvedInFlight) {
            const beforeInFlight = tail.slice(0, resolvedInFlight.index);
            if (beforeInFlight.trim()) {
                tokens.push({ type: 'markdown', raw: beforeInFlight, isComplete: true });
            }

            const meta = extractDirectiveMetadata(resolvedInFlight.dirType, resolvedInFlight.raw);

            if (isStreaming) {
                tokens.push({
                    type: resolvedInFlight.dirType,
                    raw: resolvedInFlight.raw,
                    isComplete: false,
                    title: meta.title,
                    icon: meta.icon,
                });
            } else {
                const closedSnippet = autoCloseDirective(resolvedInFlight.dirType, resolvedInFlight.raw);
                tokens.push({
                    type: resolvedInFlight.dirType,
                    raw: closedSnippet,
                    isComplete: true,
                    title: meta.title,
                    icon: meta.icon,
                });
            }
        } else {
            if (tail.trim()) {
                tokens.push({ type: 'markdown', raw: tail, isComplete: true });
            }
        }
    }

    return tokens;
}

/**
 * Splits raw markdown into isolated parts using the master generative UI regex.
 */
export function splitGenerativeUiStream(content: string): string[] {
    if (!content) return [];
    const tokens = tokenizeGenerativeStream(content, false);
    return tokens.map(t => t.raw);
}

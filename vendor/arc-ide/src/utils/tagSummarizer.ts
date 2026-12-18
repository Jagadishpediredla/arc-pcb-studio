/**
 * tagSummarizer.ts
 * Universal Tagging Suppressor (150-token budget / ~600 characters total).
 *
 * Replaces the center data with:
 * `........ replaced X lines ........` (or `........ replaced X characters ........` for minified single-line code)
 * while preserving clean metadata, top structural anchors (~4-5 lines),
 * and bottom closing anchors (~3-4 lines).
 */

export const MAX_TAG_TOKEN_LINES = 12;
export const MAX_TAG_TOKEN_CHARS = 600;
const MAX_LINE_CHARS = 90;

function clampLine(line: string, maxLen: number = MAX_LINE_CHARS): string {
    const trimmed = line.trim();
    if (trimmed.length <= maxLen) return trimmed;
    return trimmed.slice(0, maxLen - 1) + '…';
}

function extractRawSnippet(text: string): string {
    let clean = (text || '').trim();
    // Aggressively strip stacked / malformed comment lines (e.g. k!--, <!-- ... ->, <!-- ... -->)
    clean = clean.replace(/^[k<]?!?-{1,2}[^\n]*--?>\s*/gim, '');
    clean = clean.replace(/<!--[\s\S]*?--?>\s*/g, '');
    clean = clean.replace(/\/\*[\s\S]*?\*\/\s*/g, '');
    clean = clean.replace(/^(\/\/[^\n]*\n*)+/g, '');
    clean = clean.replace(/^(%%[^\n]*\n*)+/g, '');
    // Strip legacy verbose prompt prefixes and references
    clean = clean.replace(/^Referencing (?:Generative )?UI (?:Block )?[^\n]*\n*/gim, '');
    clean = clean.replace(/^Referencing [^\n]*\n*/gim, '');
    clean = clean.replace(/Existing specification snippet:[^\n]*\n*/gi, '');
    clean = clean.replace(/\[Excerpt:[^\n]*\]\n*/gi, '');
    // Strip markdown code fences (anywhere in snippet)
    clean = clean.replace(/```[a-z0-9_-]*\r?\n?/gi, '').replace(/\r?\n?```/g, '');
    // Strip any remaining folded / replaced indicator comments
    clean = clean.replace(/^[k<]?!?-{1,2}[^\n]*\n?/gim, '');
    return clean.trim();
}

/**
 * Summarizes HTML or Generative UI specification to ~150 tokens.
 */
export function summarizeHtmlForTag(
    html: string,
    title: string = 'HTML Document',
    locationInfo?: string
): string {
    if (!html) return '';
    const raw = extractRawSnippet(html);
    const lines = raw.split('\n').map(l => l.trim()).filter(Boolean);

    // If within 150 token budget (< 10 lines and < 500 chars), return clamped
    if (lines.length <= 8 && raw.length <= 500) {
        return lines.map(l => clampLine(l)).join('\n');
    }

    const locHeader = locationInfo ? ` • ${locationInfo}` : '';
    const sizeKb = (raw.length / 1024).toFixed(1);

    if (lines.length <= 2 && raw.length > 300) {
        const top = clampLine(raw, 90);
        const bottom = '…' + raw.slice(-80).trim();
        const replacedChars = Math.max(0, raw.length - 170);
        return [
            `<!-- ${title} • ${lines.length} lines (${sizeKb} KB)${locHeader} -->`,
            top,
            `<!-- ........ replaced ${replacedChars} characters ........ -->`,
            bottom
        ].join('\n');
    }

    const topLines = lines.slice(0, 4).map(l => clampLine(l)).join('\n');
    const bottomLines = lines.length > 4 ? lines.slice(-3).map(l => clampLine(l)).join('\n') : '';
    const foldedCount = Math.max(0, lines.length - 7);

    return [
        `<!-- ${title} • ${lines.length} lines (${sizeKb} KB)${locHeader} -->`,
        topLines,
        `<!-- ........ replaced ${foldedCount} lines ........ -->`,
        bottomLines
    ].filter(Boolean).join('\n');
}

/**
 * Summarizes Mermaid diagrams to ~150 tokens using %% comments.
 */
export function summarizeMermaidForTag(
    mermaidCode: string,
    title: string = 'Diagram'
): string {
    if (!mermaidCode) return '';
    const raw = extractRawSnippet(mermaidCode);
    const lines = raw.split('\n').map(l => l.trim()).filter(Boolean);

    if (lines.length <= 8 && raw.length <= 500) {
        return lines.map(l => clampLine(l)).join('\n');
    }

    const topLines = lines.slice(0, 4).map(l => clampLine(l)).join('\n');
    const bottomLines = lines.length > 4 ? lines.slice(-3).map(l => clampLine(l)).join('\n') : '';
    const foldedCount = Math.max(0, lines.length - 7);

    return [
        `%% Mermaid: "${title}" • ${lines.length} lines`,
        topLines,
        `%% ........ replaced ${foldedCount} lines ........`,
        bottomLines
    ].filter(Boolean).join('\n');
}

/**
 * Summarizes Markdown or text tables to ~150 tokens.
 */
export function summarizeTableForTag(
    markdownTable: string,
    title: string = 'Table Data'
): string {
    if (!markdownTable) return '';
    const raw = extractRawSnippet(markdownTable);
    const lines = raw.split('\n').map(l => l.trim()).filter(Boolean);

    if (lines.length <= 8 && raw.length <= 500) {
        return lines.map(l => clampLine(l)).join('\n');
    }

    const header = lines.slice(0, 2).map(l => clampLine(l));
    const topRows = lines.slice(2, 5).map(l => clampLine(l));
    const bottomRows = lines.slice(-2).map(l => clampLine(l));
    const dataRowCount = Math.max(0, lines.length - 2);
    const foldedCount = Math.max(0, dataRowCount - (topRows.length + bottomRows.length));

    return [
        `<!-- Table: "${title}" • ${dataRowCount} rows -->`,
        ...header,
        ...topRows,
        `| ........ replaced ${foldedCount} lines ........ |`,
        ...bottomRows
    ].join('\n');
}

/**
 * Summarizes arbitrary code snippets or files (C++, JS, Python, Rust, etc.) to ~150 tokens.
 */
export function summarizeCodeForTag(
    code: string,
    lang: string = 'code',
    title: string = 'Snippet'
): string {
    if (!code) return '';
    const raw = extractRawSnippet(code);
    const lines = raw.split('\n').map(l => l.trim()).filter(Boolean);

    if (lines.length <= 8 && raw.length <= 500) {
        return lines.map(l => clampLine(l)).join('\n');
    }

    const isHashComment = /^(python|py|sh|bash|ps1|powershell|yaml|yml|r|ruby)$/i.test(lang);
    const prefix = isHashComment ? '#' : '//';

    if (lines.length <= 2 && raw.length > 300) {
        const top = clampLine(raw, 90);
        const bottom = '…' + raw.slice(-80).trim();
        const replacedChars = Math.max(0, raw.length - 170);
        const sizeKb = (raw.length / 1024).toFixed(1);
        return [
            `${prefix} ${title} • ${lines.length} lines (${sizeKb} KB)`,
            top,
            `${prefix} ........ replaced ${replacedChars} characters ........`,
            bottom
        ].join('\n');
    }

    const topLines = lines.slice(0, 4).map(l => clampLine(l)).join('\n');
    const bottomLines = lines.length > 4 ? lines.slice(-3).map(l => clampLine(l)).join('\n') : '';
    const foldedCount = Math.max(0, lines.length - 7);
    const sizeKb = (raw.length / 1024).toFixed(1);

    return [
        `${prefix} ${title} • ${lines.length} lines (${sizeKb} KB)`,
        topLines,
        `${prefix} ........ replaced ${foldedCount} lines ........`,
        bottomLines
    ].filter(Boolean).join('\n');
}

/**
 * Universal content summarizer for any tagged block before insertion into segments or modal.
 */
export function summarizeContentForTag(
    content: string,
    type: string = 'text',
    label?: string,
    metadata?: Record<string, any>
): string {
    if (!content) return '';
    const clean = content.trim();

    // Never summarize images / base64 or audio/video URLs
    if (type === 'image' || type === 'video' || type === 'youtube' || clean.startsWith('data:image/')) {
        return content;
    }

    // 1. Mermaid Diagrams
    const isMermaid = type === 'mermaid' || 
        (label && /MERMAID|DIAGRAM/i.test(label)) || 
        /^(graph|flowchart|sequenceDiagram|stateDiagram|classDiagram|erDiagram|journey|gantt|pie|mindmap|timeline)\b/i.test(clean);
    if (isMermaid) {
        return summarizeMermaidForTag(clean, label || 'Architecture Diagram');
    }

    // 2. HTML & Generative UI
    const isHtml = type === 'html' || 
        type === 'ui-element' || 
        (type as string) === 'arc-ui' || 
        metadata?.assetType === 'arc-ui' || 
        metadata?.assetType === 'html-render' || 
        clean.startsWith('<!DOCTYPE') || 
        clean.startsWith('<html') || 
        (clean.includes('<body') && clean.includes('</body>')) ||
        (label && /\.(html|htm)$/i.test(label)) ||
        (metadata?.path && /\.(html|htm)$/i.test(metadata.path));

    if (isHtml) {
        const title = metadata?.title || label || 'HTML Document';
        const loc = metadata?.path || metadata?.source || (metadata?.turnIndex !== undefined ? `Turn #${metadata.turnIndex + 1}` : undefined);
        return summarizeHtmlForTag(clean, title, loc);
    }

    // 3. Tables
    const isTable = type === 'table' || (label && label.toUpperCase().includes('TABLE')) || (clean.startsWith('|') && clean.includes('|\n|'));
    if (isTable) {
        return summarizeTableForTag(clean, label || 'Table Data');
    }

    // 4. Telemetry / Viz
    const isViz = type === 'viz' || (label && /VIZ|TELEMETRY|WAVEFORM/i.test(label));
    if (isViz) {
        return summarizeCodeForTag(clean, 'viz', label || 'Telemetry');
    }

    // 5. Charts
    const isChart = type === 'chart' || (label && /CHART/i.test(label));
    if (isChart) {
        return summarizeCodeForTag(clean, 'chart', label || 'Metric Chart');
    }

    // 6. KaTeX / Math Formulas
    const isKatex = type === 'katex' || (label && /FORMULA|KATEX|MATH/i.test(label));
    if (isKatex) {
        return summarizeCodeForTag(clean, 'latex', label || 'Formula');
    }

    // 7. Code Snippets & Source Files
    const isCode = type === 'code' || type === 'selection' || type === 'file' || (label && label.toUpperCase().includes('SNIPPET'));
    if (isCode) {
        const lang = metadata?.language || (label?.includes('.') ? label.split('.').pop() || 'text' : 'code');
        return summarizeCodeForTag(clean, lang, label || 'Code Snippet');
    }

    // 8. Generic Long Text
    const raw = extractRawSnippet(clean);
    const lines = raw.split('\n').map(l => l.trim()).filter(Boolean);
    if (lines.length > 8) {
        const top = lines.slice(0, 4).map(l => clampLine(l)).join('\n');
        const bottom = lines.length > 4 ? lines.slice(-3).map(l => clampLine(l)).join('\n') : '';
        const folded = Math.max(0, lines.length - 7);
        return [
            `[Excerpt: ${label || 'Text'} • ${lines.length} lines]`,
            top,
            folded > 0 ? `........ replaced ${folded} lines ........` : '',
            bottom
        ].filter(Boolean).join('\n');
    }

    return lines.map(l => clampLine(l)).join('\n');
}

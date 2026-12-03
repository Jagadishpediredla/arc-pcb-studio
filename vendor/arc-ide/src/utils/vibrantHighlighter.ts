/**
 * vibrantHighlighter.ts
 * High-speed, theme-adaptive syntax highlighter for code snippets in Chat and Markdown.
 * Adapts smoothly to both Dark Themes and Light Themes with WCAG-compliant contrast.
 */

export interface StyledSpan {
    text: string;
    color: string | null;
    bold: boolean;
    italic: boolean;
}

export type HighlightedLine = StyledSpan[];

const DARK_BOOST_MAP: Record<string, string> = {
    '#8fa1b3': '#38BDF8',
    '#5c7b9c': '#38BDF8',
    '#668799': '#38BDF8',
    '#6c71c4': '#818CF8',
    '#b48ead': '#F472B6',
    '#d33682': '#F472B6',
    '#c678dd': '#E879F9',
    '#a3be8c': '#4ADE80',
    '#859900': '#4ADE80',
    '#98c379': '#4ADE80',
    '#d08770': '#FB923C',
    '#cb4b16': '#FB923C',
    '#d19a66': '#FB923C',
    '#ebcb8b': '#FACC15',
    '#b58900': '#FACC15',
    '#e5c07b': '#FACC15',
    '#96b5b4': '#22D3EE',
    '#2aa198': '#22D3EE',
    '#65737e': '#94A3B8',
    '#586e75': '#94A3B8',
    '#c0c5ce': '#F8FAFC',
    '#abb2bf': '#F8FAFC',
};

const LIGHT_BOOST_MAP: Record<string, string> = {
    // Functions / cyan-blue
    '#38bdf8': '#0369A1',
    '#8fa1b3': '#0369A1',
    '#5c7b9c': '#0369A1',
    '#668799': '#0369A1',
    '#6c71c4': '#4F46E5',
    '#818cf8': '#4F46E5',
    // Keywords / magenta-purple
    '#f472b6': '#BE185D',
    '#b48ead': '#BE185D',
    '#d33682': '#BE185D',
    '#c678dd': '#9333EA',
    '#e879f9': '#9333EA',
    // Strings / emerald-green
    '#4ade80': '#15803D',
    '#a3be8c': '#15803D',
    '#859900': '#15803D',
    '#98c379': '#15803D',
    // Numbers / orange
    '#fb923c': '#C2410C',
    '#d08770': '#C2410C',
    '#cb4b16': '#C2410C',
    '#d19a66': '#C2410C',
    // Types / gold-amber
    '#facc15': '#B45309',
    '#ebcb8b': '#B45309',
    '#b58900': '#B45309',
    '#e5c07b': '#B45309',
    // Operators / teal-cyan
    '#22d3ee': '#0E7490',
    '#96b5b4': '#0E7490',
    '#2aa198': '#0E7490',
    // Comments / neutral slate
    '#94a3b8': '#64748B',
    '#65737e': '#64748B',
    '#586e75': '#64748B',
    // Default identifiers / white-on-dark -> dark slate on light
    '#f8fafc': '#0F172A',
    '#ffffff': '#0F172A',
    '#e2e8f0': '#0F172A',
    '#c0c5ce': '#0F172A',
    '#abb2bf': '#0F172A',
    '#d4d4d4': '#0F172A',
};

function darkenIfTooLightForLightBg(hex: string): string {
    const m = /^#([0-9a-f]{6})$/i.exec(hex.trim());
    if (!m) return hex;
    const r = parseInt(m[1].slice(0, 2), 16);
    const g = parseInt(m[1].slice(2, 4), 16);
    const b = parseInt(m[1].slice(4, 6), 16);
    const lum = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
    if (lum <= 0.56) return hex;
    const scale = 0.48 / lum;
    const dr = Math.max(15, Math.round(r * scale));
    const dg = Math.max(23, Math.round(g * scale));
    const db = Math.max(42, Math.round(b * scale));
    return `#${dr.toString(16).padStart(2, '0')}${dg.toString(16).padStart(2, '0')}${db.toString(16).padStart(2, '0')}`;
}

export function boostVibrantColor(color: string | null | undefined, text: string, isLight: boolean = false): string {
    if (color) {
        const lower = color.toLowerCase();
        if (isLight) {
            if (LIGHT_BOOST_MAP[lower]) return LIGHT_BOOST_MAP[lower];
            return darkenIfTooLightForLightBg(lower);
        }
        if (DARK_BOOST_MAP[lower]) {
            return DARK_BOOST_MAP[lower];
        }
        return color;
    }

    const trimmed = text.trim();
    if (/^(function|class|const|let|var|return|if|else|for|while|import|export|from|switch|case|break|continue|new|this|try|catch|async|await|fn|pub|def|void|int|float|double|char|bool)$/.test(trimmed)) {
        return isLight ? '#BE185D' : '#F472B6';
    }
    if (/^\d+(\.\d+)?$/.test(trimmed) || /^(true|false|null|undefined|None)$/.test(trimmed)) {
        return isLight ? '#C2410C' : '#FB923C';
    }
    return isLight ? '#0F172A' : '#F8FAFC';
}

const KEYWORDS = new Set([
    'async', 'await', 'break', 'case', 'catch', 'class', 'const', 'continue', 'debugger',
    'default', 'delete', 'do', 'else', 'enum', 'export', 'extends', 'false', 'finally',
    'for', 'from', 'function', 'get', 'if', 'implements', 'import', 'in', 'instanceof',
    'interface', 'let', 'new', 'null', 'of', 'package', 'private', 'protected', 'public',
    'return', 'set', 'static', 'super', 'switch', 'this', 'throw', 'true', 'try', 'typeof',
    'var', 'void', 'while', 'with', 'yield',
    'fn', 'pub', 'mut', 'struct', 'impl', 'trait', 'mod', 'use', 'crate', 'where', 'match',
    'def', 'self', 'elif', 'lambda', 'None', 'True', 'False', 'pass', 'raise', 'except', 'with', 'as',
    'int', 'float', 'double', 'char', 'bool', 'boolean', 'auto', 'uint8_t', 'uint16_t',
    'uint32_t', 'uint64_t', 'int8_t', 'int16_t', 'int32_t', 'int64_t', 'size_t', 'unsigned',
    'signed', 'setup', 'loop', 'pinMode', 'digitalWrite', 'digitalRead', 'analogRead',
    'analogWrite', 'Serial', 'HIGH', 'LOW', 'INPUT', 'OUTPUT', 'INPUT_PULLUP',
    '#include', '#define', '#ifdef', '#ifndef', '#endif', '#pragma'
]);

export function tokenizeLine(line: string, isLight: boolean = false): StyledSpan[] {
    if (!line) {
        return [{ text: '', color: null, bold: false, italic: false }];
    }

    const defaultText = isLight ? '#0F172A' : '#F8FAFC';
    const spans: StyledSpan[] = [];
    const tokenRegex = /(\/\/[^\n]*|#[^\n]*|\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\b[a-zA-Z_$][a-zA-Z0-9_$]*(?=\s*\()|\b[A-Z][a-zA-Z0-9_$]*\b|\b[a-zA-Z_$][a-zA-Z0-9_$]*\b|\b\d+(?:\.\d+)?(?:[eE][+-]?\d+)?\b|0x[0-9a-fA-F]+|[+\-*/%=!<>|&^~?:;]+|[(){}\[\],.]|\s+|[^\s\w])/g;

    let match: RegExpExecArray | null;
    let lastIndex = 0;

    while ((match = tokenRegex.exec(line)) !== null) {
        const token = match[0];
        let color = defaultText;
        let bold = false;
        let italic = false;

        if (token.startsWith('//') || token.startsWith('/*') || (token.startsWith('#') && !token.startsWith('#include') && !token.startsWith('#define'))) {
            color = isLight ? '#64748B' : '#94A3B8';
            italic = true;
        } else if (token.startsWith('"') || token.startsWith("'") || token.startsWith('`')) {
            color = isLight ? '#15803D' : '#4ADE80';
        } else if (KEYWORDS.has(token)) {
            color = isLight ? '#BE185D' : '#F472B6';
            bold = true;
        } else if (/^\d/.test(token) || token === 'true' || token === 'false' || token === 'null' || token === 'undefined' || token === 'None') {
            color = isLight ? '#C2410C' : '#FB923C';
        } else if (line[tokenRegex.lastIndex] === '(' || /\b[a-zA-Z_$][a-zA-Z0-9_$]*(?=\s*\()/.test(token)) {
            color = isLight ? '#0369A1' : '#38BDF8';
            bold = true;
        } else if (/^[A-Z][a-zA-Z0-9_$]*$/.test(token)) {
            color = isLight ? '#B45309' : '#FACC15';
        } else if (/^[+\-*/%=!<>|&^~?:;]+$/.test(token)) {
            color = isLight ? '#0E7490' : '#22D3EE';
        }

        spans.push({ text: token, color, bold, italic });
        lastIndex = tokenRegex.lastIndex;
    }

    if (lastIndex < line.length) {
        spans.push({ text: line.slice(lastIndex), color: defaultText, bold: false, italic: false });
    }

    return spans.length > 0 ? spans : [{ text: line, color: defaultText, bold: false, italic: false }];
}

export function vibrantTokenize(code: string, isLight: boolean = false): HighlightedLine[] {
    if (!code) return [];
    return code.split('\n').map((l) => tokenizeLine(l, isLight));
}

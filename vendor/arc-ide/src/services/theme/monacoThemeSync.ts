import type { AppTheme } from '../../types/core';
import { mixColors, parseColor, toHex, toRgba } from './colorMath';

export interface MonacoTokenRule {
    token: string;
    foreground?: string;
    background?: string;
    fontStyle?: string;
}

const storedMonacoRules = new Map<string, MonacoTokenRule[]>();
const storedMonacoColors = new Map<string, Record<string, string>>();

export function registerCustomMonacoPayload(
    monacoThemeId: string,
    rules: MonacoTokenRule[],
    colors?: Record<string, string>
): void {
    if (rules.length > 0) {
        storedMonacoRules.set(monacoThemeId, rules);
    }
    if (colors) {
        storedMonacoColors.set(monacoThemeId, colors);
    }
}

function sanitizeHex6(color: string | undefined, fallback: string): string {
    const parsed = parseColor(color, fallback);
    return toHex(parsed, false);
}

function buildDefaultSyntaxRules(isLight: boolean, primaryHex: string, secondaryHex: string): MonacoTokenRule[] {
    const p = sanitizeHex6(primaryHex, '#38BDF8').replace('#', '');
    const s = sanitizeHex6(secondaryHex, '#A78BFA').replace('#', '');
    if (isLight) {
        return [
            { token: 'keyword', foreground: 'AF00DB', fontStyle: 'bold' },
            { token: 'keyword.control', foreground: 'AF00DB', fontStyle: 'bold' },
            { token: 'type', foreground: '267F99' },
            { token: 'type.identifier', foreground: '267F99' },
            { token: 'class', foreground: '267F99', fontStyle: 'bold' },
            { token: 'function', foreground: '795E26' },
            { token: 'method', foreground: '795E26' },
            { token: 'constant', foreground: p },
            { token: 'string', foreground: 'A31515' },
            { token: 'number', foreground: '098658' },
            { token: 'comment', foreground: '008000', fontStyle: 'italic' },
            { token: 'identifier', foreground: '001080' },
            { token: 'variable', foreground: '001080' },
            { token: 'operator', foreground: '334155' },
            { token: 'delimiter.bracket', foreground: s },
        ];
    }
    return [
        { token: 'keyword.control', foreground: s, fontStyle: 'bold' },
        { token: 'keyword.directive', foreground: s },
        { token: 'keyword', foreground: p },
        { token: 'type', foreground: '4EC9B0' },
        { token: 'type.identifier', foreground: '4EC9B0' },
        { token: 'class', foreground: '4EC9B0', fontStyle: 'bold' },
        { token: 'function', foreground: 'DCDCAA' },
        { token: 'function.arduino', foreground: 'DCDCAA', fontStyle: 'bold' },
        { token: 'method', foreground: 'DCDCAA' },
        { token: 'constant', foreground: p },
        { token: 'string', foreground: 'CE9178' },
        { token: 'number', foreground: 'B5CEA8' },
        { token: 'comment', foreground: '6A9955', fontStyle: 'italic' },
        { token: 'identifier', foreground: '9CDCFE' },
        { token: 'variable', foreground: '9CDCFE' },
        { token: 'operator', foreground: 'D4D4D4' },
        { token: 'delimiter.bracket', foreground: 'FFD700' },
    ];
}

/**
 * Defines & activates a Monaco Editor theme synchronized cleanly with the
 * active derived design-system tokens (background, selection, cursor, widgets, syntax).
 */
export function syncMonacoWithTheme(
    monaco: any,
    theme: AppTheme,
    derivedTokens: Record<string, string>
): string {
    const monacoId = `arc-${theme.id}`.replace(/[^a-zA-Z0-9-_]/g, '-');
    if (!monaco?.editor?.defineTheme) {
        return monacoId;
    }

    const isLight = theme.type === 'light';
    const bgApp = derivedTokens['--bg-app'] || (isLight ? '#FFFFFF' : '#08090C');
    const bgPanel = derivedTokens['--bg-panel'] || bgApp;
    const bgElevated = derivedTokens['--bg-elevated'] || bgPanel;
    const textMain = derivedTokens['--text-main'] || (isLight ? '#0F172A' : '#F8FAFC');
    const textMuted = derivedTokens['--text-muted'] || (isLight ? '#64748B' : '#64748B');
    const primary = derivedTokens['--primary'] || '#38BDF8';
    const secondary = derivedTokens['--secondary'] || primary;

    const lineHighlight = toHex(mixColors(parseColor(bgApp), parseColor(bgPanel), 0.75));
    const selBg = toRgba(parseColor(primary), isLight ? 0.22 : 0.3);
    const selHighlight = toRgba(parseColor(primary), isLight ? 0.14 : 0.18);

    const customColors = storedMonacoColors.get(theme.monacoTheme) || storedMonacoColors.get(theme.id) || {};
    const customRules = storedMonacoRules.get(theme.monacoTheme) || storedMonacoRules.get(theme.id);
    const rules =
        customRules && customRules.length > 0
            ? customRules
            : buildDefaultSyntaxRules(isLight, primary, secondary);

    try {
        monaco.editor.defineTheme(monacoId, {
            base: isLight ? 'vs' : 'vs-dark',
            inherit: true,
            rules,
            colors: {
                ...customColors,
                'editor.background': sanitizeHex6(bgApp, '#08090C'),
                'editor.foreground': sanitizeHex6(textMain, isLight ? '#0F172A' : '#F8FAFC'),
                'editor.lineHighlightBackground': sanitizeHex6(lineHighlight, bgApp),
                'editorCursor.foreground': sanitizeHex6(primary, '#38BDF8'),
                'editorLineNumber.foreground': sanitizeHex6(textMuted, '#64748B'),
                'editorLineNumber.activeForeground': sanitizeHex6(textMain, '#E2E8F0'),
                'editor.selectionBackground': selBg,
                'editor.selectionHighlightBackground': selHighlight,
                'editorWidget.background': sanitizeHex6(bgElevated, bgPanel),
                'editorWidget.border': toRgba(parseColor(primary), 0.28),
            },
        });
        monaco.editor.setTheme(monacoId);
    } catch {
        // Fallback safely if Monaco hasn't finished bootstrapping
    }

    return monacoId;
}

import type { AppTheme } from '../types/core';
import { getRelativeLuminance, parseColor, toRgbTriplet } from './theme/colorMath';
import { type MonacoTokenRule, registerCustomMonacoPayload } from './theme/monacoThemeSync';

export interface VSCodeThemeJSON {
    name?: string;
    type?: 'dark' | 'light' | 'hc' | 'hcLight';
    colors?: Record<string, string>;
    tokenColors?: Array<{
        scope?: string | string[];
        settings?: {
            foreground?: string;
            background?: string;
            fontStyle?: string;
        };
    }>;
}

export const CUSTOM_VSCODE_THEMES_STORAGE_KEY = 'arc_custom_vscode_themes';

const registeredListeners = new Set<(theme: AppTheme) => void>();

export function onCustomThemeRegistered(listener: (theme: AppTheme) => void): () => void {
    registeredListeners.add(listener);
    return () => registeredListeners.delete(listener);
}

/**
 * Strips JSONC line/block comments and trailing commas commonly present in VS Code theme files.
 */
function parseJsonc(raw: string): VSCodeThemeJSON {
    let inString = false;
    let escaped = false;
    let inLineComment = false;
    let inBlockComment = false;
    let stripped = '';

    for (let i = 0; i < raw.length; i++) {
        const ch = raw[i];
        const next = raw[i + 1];

        if (inLineComment) {
            if (ch === '\n' || ch === '\r') {
                inLineComment = false;
                stripped += ch;
            }
            continue;
        }
        if (inBlockComment) {
            if (ch === '*' && next === '/') {
                inBlockComment = false;
                i++;
            }
            continue;
        }
        if (inString) {
            stripped += ch;
            if (escaped) {
                escaped = false;
            } else if (ch === '\\') {
                escaped = true;
            } else if (ch === '"') {
                inString = false;
            }
            continue;
        }

        if (ch === '"') {
            inString = true;
            stripped += ch;
            continue;
        }
        if (ch === '/' && next === '/') {
            inLineComment = true;
            i++;
            continue;
        }
        if (ch === '/' && next === '*') {
            inBlockComment = true;
            i++;
            continue;
        }
        stripped += ch;
    }

    const noTrailingCommas = stripped.replace(/,\s*([}\]])/g, '$1');
    return JSON.parse(noTrailingCommas);
}

function extractMonacoRules(tokenColors?: VSCodeThemeJSON['tokenColors']): MonacoTokenRule[] {
    if (!Array.isArray(tokenColors)) return [];
    const rules: MonacoTokenRule[] = [];
    for (const entry of tokenColors) {
        if (!entry?.settings) continue;
        const fg = entry.settings.foreground?.replace('#', '').trim();
        const bg = entry.settings.background?.replace('#', '').trim();
        const fontStyle = entry.settings.fontStyle?.trim();
        if (!fg && !bg && !fontStyle) continue;

        const scopes = Array.isArray(entry.scope)
            ? entry.scope
            : typeof entry.scope === 'string'
              ? entry.scope.split(',')
              : [];

        for (const rawScope of scopes) {
            const token = rawScope.trim();
            if (!token) continue;
            const rule: MonacoTokenRule = { token };
            if (fg) rule.foreground = fg;
            if (bg) rule.background = bg;
            if (fontStyle) rule.fontStyle = fontStyle;
            rules.push(rule);
        }
    }
    return rules;
}

export function parseVSCodeThemeJSON(jsonInput: string | object, customName?: string): AppTheme {
    let data: VSCodeThemeJSON;
    if (typeof jsonInput === 'string') {
        try {
            data = parseJsonc(jsonInput);
        } catch {
            throw new Error('Invalid VS Code Theme JSON format.');
        }
    } else {
        data = jsonInput as VSCodeThemeJSON;
    }

    const colors = data.colors || {};
    const seedBg = colors['editor.background'] || colors['sideBar.background'] || colors['panel.background'];
    const isLight =
        data.type === 'light' ||
        data.type === 'hcLight' ||
        (!data.type && seedBg ? getRelativeLuminance(parseColor(seedBg)) > 0.45 : false);
    const themeType: 'dark' | 'light' = isLight ? 'light' : 'dark';

    const bgApp = colors['editor.background'] || colors['sideBar.background'] || (isLight ? '#FFFFFF' : '#1E1E1E');
    const bgPanel = colors['panel.background'] || colors['sideBar.background'] || (isLight ? '#F3F4F6' : '#252526');
    const bgSidebar = colors['sideBar.background'] || colors['activityBar.background'] || bgPanel;
    const bgActivity = colors['activityBar.background'] || bgSidebar;
    const bgInput = colors['input.background'] || (isLight ? '#FFFFFF' : '#3C3C3C');
    const bgCard =
        colors['editorWidget.background'] ||
        colors['dropdown.background'] ||
        colors['menu.background'] ||
        colors['list.hoverBackground'] ||
        bgPanel;

    const border = colors['panel.border'] || colors['sideBar.border'] || colors['contrastBorder'];
    const borderDim = colors['editorGroup.border'] || colors['tab.border'];

    const textMain = colors['editor.foreground'] || colors['foreground'] || (isLight ? '#0F172A' : '#E2E8F0');
    const textSecondary = colors['descriptionForeground'] || colors['sideBarTitle.foreground'];
    const textMuted = colors['disabledForeground'] || colors['editorLineNumber.foreground'];
    const textTertiary = colors['breadcrumb.foreground'];

    const primaryHex =
        colors['activityBarBadge.background'] ||
        colors['button.background'] ||
        colors['focusBorder'] ||
        colors['textLink.foreground'] ||
        colors['statusBar.background'] ||
        (isLight ? '#0284C7' : '#38BDF8');

    const secondaryHex =
        colors['textLink.activeForeground'] ||
        colors['progressBar.background'] ||
        colors['badge.background'];

    const rawName = customName || data.name || 'Imported VS Code Theme';
    const id = `custom-vscode-${rawName.toLowerCase().replace(/[^a-z0-9]/g, '-')}`;
    const monacoId = `arc-${id}`;

    const monacoRules = extractMonacoRules(data.tokenColors);
    registerCustomMonacoPayload(monacoId, monacoRules, colors);

    const themeColors: Record<string, string> = {
        '--bg-app': bgApp,
        '--bg-panel': bgPanel,
        '--bg-sidebar': bgSidebar,
        '--bg-activity': bgActivity,
        '--bg-input': bgInput,
        '--bg-card': bgCard,
        '--text-main': textMain,
        '--primary': primaryHex,
        '--primary-rgb': toRgbTriplet(parseColor(primaryHex)),
    };

    if (border) themeColors['--border'] = border;
    if (borderDim) themeColors['--border-dim'] = borderDim;
    if (textSecondary) themeColors['--text-secondary'] = textSecondary;
    if (textMuted) themeColors['--text-muted'] = textMuted;
    if (textTertiary) themeColors['--text-tertiary'] = textTertiary;
    if (secondaryHex) themeColors['--secondary'] = secondaryHex;

    return {
        id,
        name: rawName,
        type: themeType,
        colors: themeColors,
        monacoTheme: monacoId,
    };
}

export function readStoredCustomVSCodeThemes(): Record<string, AppTheme> {
    if (typeof localStorage === 'undefined') return {};
    try {
        const stored = localStorage.getItem(CUSTOM_VSCODE_THEMES_STORAGE_KEY);
        return stored ? (JSON.parse(stored) as Record<string, AppTheme>) : {};
    } catch (e) {
        console.error('Failed to load saved custom themes:', e);
        return {};
    }
}

export function registerCustomVSCodeTheme(theme: AppTheme): void {
    if (typeof localStorage !== 'undefined') {
        try {
            const customThemes = readStoredCustomVSCodeThemes();
            customThemes[theme.id] = theme;
            localStorage.setItem(CUSTOM_VSCODE_THEMES_STORAGE_KEY, JSON.stringify(customThemes));
        } catch (e) {
            console.error('Failed to persist custom theme in localStorage:', e);
        }
    }
    for (const listener of registeredListeners) {
        listener(theme);
    }
}

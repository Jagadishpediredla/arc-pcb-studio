import type { AppTheme } from '../types/core';
import { deriveThemeTokens, type ThemeOverrides } from './theme/themeDeriver';
import { ROYAL_THEMES, registerRoyalMonacoThemes } from './theme/royalThemes';
import {
    onCustomThemeRegistered,
    readStoredCustomVSCodeThemes,
} from './vsCodeThemeImporter';
import { arcConfigManager } from './config/arcConfigManager';

export const THEME_STORAGE_KEYS = {
    THEME_ID: 'arc-theme-id',
    CUSTOM_PRIMARY: 'arc-theme-custom-primary',
    CUSTOM_SECONDARY: 'arc-theme-custom-secondary',
    BOOT_SNAPSHOT: 'arc-theme-snapshot-v1',
} as const;

export const DEFAULT_THEME_ID = 'codex-dark';

export const THEMES: Record<string, AppTheme> = {
    ...ROYAL_THEMES,
    'codex-dark': {
        id: 'codex-dark',
        name: 'Arc Studio Dark',
        type: 'dark',
        colors: {
            '--bg-app': '#08090C',
            '--bg-panel': '#0E1015',
            '--bg-sidebar': '#0A0B0E',
            '--bg-activity': '#08090C',
            '--bg-input': '#12141A',
            '--bg-card': '#121621',
            '--text-main': '#F4F4F5',
            '--text-secondary': '#A1A1AA',
            '--text-muted': '#71717A',
            '--text-tertiary': '#52525B',
            '--primary': '#38BDF8',
            '--secondary': '#818CF8',
        },
        monacoTheme: 'codex-dark',
    },
    'modern-dark': {
        id: 'modern-dark',
        name: 'Modern Real Dark (Obsidian)',
        type: 'dark',
        colors: {
            '--bg-app': '#08090C',
            '--bg-panel': '#0E1015',
            '--bg-sidebar': '#0A0B0E',
            '--bg-activity': '#08090C',
            '--bg-input': '#12141A',
            '--bg-card': '#11151F',
            '--text-main': '#F8FAFC',
            '--text-secondary': '#94A3B8',
            '--text-muted': '#64748B',
            '--text-tertiary': '#475569',
            '--primary': '#38BDF8',
            '--secondary': '#22D3EE',
        },
        monacoTheme: 'modern-real-dark',
    },
    'arc-daylight': {
        id: 'arc-daylight',
        name: 'Arc Studio Daylight',
        type: 'light',
        colors: {
            '--bg-app': '#E9EDF2',
            '--bg-panel': '#F2F4F7',
            '--bg-sidebar': '#E7ECF2',
            '--bg-activity': '#DFE5ED',
            '--bg-input': '#F6F7F9',
            '--bg-card': '#F8F9FB',
            '--text-main': '#0F172A',
            '--text-secondary': '#475569',
            '--text-muted': '#64748B',
            '--text-tertiary': '#94A3B8',
            '--primary': '#0284C7',
            '--secondary': '#4F46E5',
        },
        monacoTheme: 'arc-arc-daylight',
    },
    'vs-light': {
        id: 'vs-light',
        name: 'VS Code Light+',
        type: 'light',
        colors: {
            '--bg-app': '#F8F9FB',
            '--bg-panel': '#F1F3F6',
            '--bg-sidebar': '#F1F3F6',
            '--bg-activity': '#E5E7EB',
            '--bg-input': '#F6F8FB',
            '--bg-card': '#F8F9FB',
            '--text-main': '#1E293B',
            '--text-secondary': '#475569',
            '--text-muted': '#64748B',
            '--text-tertiary': '#94A3B8',
            '--primary': '#007ACC',
            '--secondary': '#2563EB',
        },
        monacoTheme: 'vs',
    },
    'github-light': {
        id: 'github-light',
        name: 'GitHub Light Default',
        type: 'light',
        colors: {
            '--bg-app': '#F6F8FA',
            '--bg-panel': '#F1F3F6',
            '--bg-sidebar': '#F0F3F6',
            '--bg-activity': '#EAECEF',
            '--bg-input': '#F6F8FB',
            '--bg-card': '#F8F9FB',
            '--text-main': '#1F2328',
            '--text-secondary': '#59636E',
            '--text-muted': '#6E7781',
            '--text-tertiary': '#8C959F',
            '--primary': '#0969DA',
            '--secondary': '#8250DF',
        },
        monacoTheme: 'arc-github-light',
    },
    'pure-black': {
        id: 'pure-black',
        name: 'Pure Black OLED',
        type: 'dark',
        colors: {
            '--bg-app': '#000000',
            '--bg-panel': '#0A0A0C',
            '--bg-sidebar': '#050507',
            '--bg-activity': '#0D0D10',
            '--bg-input': '#141417',
            '--bg-card': '#16161B',
            '--text-main': '#F4F4F5',
            '--text-secondary': '#A1A1AA',
            '--text-muted': '#71717A',
            '--text-tertiary': '#52525B',
            '--primary': '#10B981',
            '--secondary': '#22D3EE',
        },
        monacoTheme: 'hc-black',
    },
    'vs-dark': {
        id: 'vs-dark',
        name: 'VS Code Dark+',
        type: 'dark',
        colors: {
            '--bg-app': '#1E1E1E',
            '--bg-panel': '#252526',
            '--bg-sidebar': '#222223',
            '--bg-activity': '#2D2D30',
            '--bg-input': '#313134',
            '--bg-card': '#2B2B2E',
            '--text-main': '#E4E4E7',
            '--text-secondary': '#A1A1AA',
            '--text-muted': '#858585',
            '--text-tertiary': '#6E6E6E',
            '--primary': '#007ACC',
            '--secondary': '#38BDF8',
        },
        monacoTheme: 'vs-dark',
    },
    'one-dark-pro': {
        id: 'one-dark-pro',
        name: 'One Dark Pro',
        type: 'dark',
        colors: {
            '--bg-app': '#21252B',
            '--bg-panel': '#282C34',
            '--bg-sidebar': '#21252B',
            '--bg-activity': '#1E2227',
            '--bg-input': '#1B1D23',
            '--bg-card': '#2C313C',
            '--text-main': '#DCE0E8',
            '--text-secondary': '#9DA5B4',
            '--text-muted': '#6B7280',
            '--text-tertiary': '#4B5263',
            '--primary': '#61AFEF',
            '--secondary': '#C678DD',
        },
        monacoTheme: 'vs-dark',
    },
    'tokyo-night': {
        id: 'tokyo-night',
        name: 'Tokyo Night',
        type: 'dark',
        colors: {
            '--bg-app': '#16161E',
            '--bg-panel': '#1A1B26',
            '--bg-sidebar': '#16161E',
            '--bg-activity': '#13141C',
            '--bg-input': '#14151E',
            '--bg-card': '#202231',
            '--text-main': '#C0CAF5',
            '--text-secondary': '#8E98C2',
            '--text-muted': '#565F89',
            '--text-tertiary': '#414868',
            '--primary': '#7AA2F7',
            '--secondary': '#BB9AF7',
        },
        monacoTheme: 'vs-dark',
    },
    'dracula': {
        id: 'dracula',
        name: 'Dracula Official',
        type: 'dark',
        colors: {
            '--bg-app': '#21222C',
            '--bg-panel': '#282A36',
            '--bg-sidebar': '#21222C',
            '--bg-activity': '#191A21',
            '--bg-input': '#1E202B',
            '--bg-card': '#313444',
            '--text-main': '#F8F8F2',
            '--text-secondary': '#9EA8D1',
            '--text-muted': '#6272A4',
            '--text-tertiary': '#44475A',
            '--primary': '#BD93F9',
            '--secondary': '#FF79C6',
        },
        monacoTheme: 'vs-dark',
    },
    'github-dark': {
        id: 'github-dark',
        name: 'GitHub Dark Default',
        type: 'dark',
        colors: {
            '--bg-app': '#0D1117',
            '--bg-panel': '#161B22',
            '--bg-sidebar': '#090D13',
            '--bg-activity': '#161B22',
            '--bg-input': '#0D1117',
            '--bg-card': '#1C222B',
            '--text-main': '#E6EDF3',
            '--text-secondary': '#8B949E',
            '--text-muted': '#6E7681',
            '--text-tertiary': '#484F58',
            '--primary': '#2F81F7',
            '--secondary': '#A371F7',
        },
        monacoTheme: 'vs-dark',
    },
    'monokai': {
        id: 'monokai',
        name: 'Monokai Vivid',
        type: 'dark',
        colors: {
            '--bg-app': '#1E1F1C',
            '--bg-panel': '#272822',
            '--bg-sidebar': '#22231E',
            '--bg-activity': '#171814',
            '--bg-input': '#2E3028',
            '--bg-card': '#2F3128',
            '--text-main': '#F8F8F2',
            '--text-secondary': '#CFCFC2',
            '--text-muted': '#8E8A76',
            '--text-tertiary': '#5E5E50',
            '--primary': '#F92672',
            '--secondary': '#A6E22E',
        },
        monacoTheme: 'vs-dark',
    },
    'nord': {
        id: 'nord',
        name: 'Nord Theme',
        type: 'dark',
        colors: {
            '--bg-app': '#242933',
            '--bg-panel': '#2E3440',
            '--bg-sidebar': '#272C36',
            '--bg-activity': '#21252E',
            '--bg-input': '#3B4252',
            '--bg-card': '#363E4D',
            '--text-main': '#ECEFF4',
            '--text-secondary': '#D8DEE9',
            '--text-muted': '#8894A8',
            '--text-tertiary': '#4C566A',
            '--primary': '#88C0D0',
            '--secondary': '#81A1C1',
        },
        monacoTheme: 'vs-dark',
    },
    'super-dark': {
        id: 'super-dark',
        name: 'Super Dark (Arc Void)',
        type: 'dark',
        colors: {
            '--bg-app': '#0D0B14',
            '--bg-panel': '#12101A',
            '--bg-sidebar': '#0D0B14',
            '--bg-activity': '#171326',
            '--bg-input': '#161322',
            '--bg-card': '#181424',
            '--text-main': '#E5E7EB',
            '--text-secondary': '#94A3B8',
            '--text-muted': '#9CA3AF',
            '--text-tertiary': '#64748B',
            '--primary': '#A855F7',
            '--secondary': '#38BDF8',
        },
        monacoTheme: 'super-ai-dark',
    },
};

function syncStoredCustomThemes(): void {
    const custom = readStoredCustomVSCodeThemes();
    for (const theme of Object.values(custom)) {
        if (theme?.id) THEMES[theme.id] = theme;
    }
}

registerRoyalMonacoThemes();
syncStoredCustomThemes();
onCustomThemeRegistered((theme) => {
    THEMES[theme.id] = theme;
});

export function getSavedThemeId(): string {
    if (typeof localStorage === 'undefined') return DEFAULT_THEME_ID;
    const saved = localStorage.getItem(THEME_STORAGE_KEYS.THEME_ID);
    return saved && THEMES[saved] ? saved : DEFAULT_THEME_ID;
}

export function getThemeOverrides(): ThemeOverrides {
    if (typeof localStorage === 'undefined') return {};
    return {
        primary: localStorage.getItem(THEME_STORAGE_KEYS.CUSTOM_PRIMARY) || undefined,
        secondary: localStorage.getItem(THEME_STORAGE_KEYS.CUSTOM_SECONDARY) || undefined,
    };
}

export function setThemeOverrides(overrides: ThemeOverrides): void {
    if (typeof localStorage !== 'undefined') {
        if (overrides.primary) {
            localStorage.setItem(THEME_STORAGE_KEYS.CUSTOM_PRIMARY, overrides.primary);
        } else {
            localStorage.removeItem(THEME_STORAGE_KEYS.CUSTOM_PRIMARY);
        }
        if (overrides.secondary) {
            localStorage.setItem(THEME_STORAGE_KEYS.CUSTOM_SECONDARY, overrides.secondary);
        } else {
            localStorage.removeItem(THEME_STORAGE_KEYS.CUSTOM_SECONDARY);
        }
    }
    arcConfigManager.update({
        appearance: {
            ...arcConfigManager.getSection('appearance'),
            custom_primary_accent: overrides.primary || '',
            custom_secondary_accent: overrides.secondary || '',
        },
    });
    applyTheme(getSavedThemeId(), overrides);
}

export function clearThemeOverrides(): void {
    setThemeOverrides({});
}

export function getResolvedTheme(
    themeId?: string,
    overrides?: ThemeOverrides
): { theme: AppTheme; tokens: Record<string, string> } {
    syncStoredCustomThemes();
    const id = themeId || getSavedThemeId();
    const theme = THEMES[id] || THEMES[DEFAULT_THEME_ID] || THEMES['modern-dark'];
    const activeOverrides = overrides ?? getThemeOverrides();
    const tokens = deriveThemeTokens(theme, activeOverrides);
    return { theme, tokens };
}

export const applyTheme = (themeId?: string, customOverrides?: ThemeOverrides): AppTheme => {
    const { theme, tokens } = getResolvedTheme(themeId, customOverrides);

    if (typeof localStorage !== 'undefined') {
        try {
            localStorage.setItem(THEME_STORAGE_KEYS.THEME_ID, theme.id);
            localStorage.setItem(
                THEME_STORAGE_KEYS.BOOT_SNAPSHOT,
                JSON.stringify({
                    type: theme.type,
                    bgApp: tokens['--bg-app'],
                    bgPanel: tokens['--bg-panel'],
                    textMain: tokens['--text-main'],
                    primary: tokens['--primary'],
                    primaryRgb: tokens['--primary-rgb'],
                })
            );
        } catch {
            // Non-fatal storage quota error
        }
    }

    if (typeof document !== 'undefined') {
        const root = document.documentElement;
        root.classList.remove('dark', 'light');
        root.classList.add(theme.type);
        root.style.colorScheme = theme.type;
        root.style.backgroundColor = tokens['--bg-app'];

        for (const [key, value] of Object.entries(tokens)) {
            root.style.setProperty(key, value);
        }

        if (typeof window !== 'undefined') {
            window.dispatchEvent(
                new CustomEvent('arc-theme-changed', {
                    detail: { theme, tokens },
                })
            );
        }
    }

    return {
        ...theme,
        colors: tokens,
    };
};

import type { AppTheme, ThemeTextureKind } from '../../types/core';
import { type MonacoTokenRule, registerCustomMonacoPayload } from './monacoThemeSync';

export interface TexturePatternSpec {
    backgroundImage: string;
    backgroundSize: string;
    ambientOpacity: number;
    swatchOpacity: number;
}

/**
 * Lightweight, zero-asset SVG architectural textures inspired by archival printmaking
 * motifs (mezzotint grain, diamond dots, diagonal hatching, organic flow lines).
 */
export const ROYAL_TEXTURE_PATTERNS: Record<ThemeTextureKind, TexturePatternSpec> = {
    mezzotint: {
        backgroundImage:
            `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='160' height='160' viewBox='0 0 160 160'%3E%3Cfilter id='m'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='1.15' numOctaves='3' stitchTiles='stitch'/%3E%3CfeColorMatrix type='saturate' values='0'/%3E%3C/filter%3E%3Crect width='100%25' height='100%25' filter='url(%23m)' opacity='0.9'/%3E%3C/svg%3E")`,
        backgroundSize: '160px 160px',
        ambientOpacity: 0.055,
        swatchOpacity: 0.28,
    },
    'diamond-dots': {
        backgroundImage:
            `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' viewBox='0 0 12 12'%3E%3Cpolygon points='6,3.2 8.8,6 6,8.8 3.2,6' fill='rgba(255,244,228,0.55)'/%3E%3C/svg%3E")`,
        backgroundSize: '12px 12px',
        ambientOpacity: 0.045,
        swatchOpacity: 0.34,
    },
    hatching: {
        backgroundImage:
            `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='10' height='10' viewBox='0 0 10 10'%3E%3Cpath d='M-2,10 L10,-2 M0,12 L12,0' stroke='rgba(244,232,255,0.55)' stroke-width='0.85'/%3E%3C/svg%3E")`,
        backgroundSize: '10px 10px',
        ambientOpacity: 0.045,
        swatchOpacity: 0.32,
    },
    'flow-lines': {
        backgroundImage:
            `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='48' height='12' viewBox='0 0 48 12'%3E%3Cpath d='M0,6 C12,2.5 24,9.5 36,6 C42,4.3 45,5.1 48,6' fill='none' stroke='rgba(240,232,222,0.52)' stroke-width='0.85'/%3E%3C/svg%3E")`,
        backgroundSize: '48px 12px',
        ambientOpacity: 0.05,
        swatchOpacity: 0.36,
    },
};

export const ROYAL_THEMES: Record<string, AppTheme> = {
    'royal-tottori-dunes': {
        id: 'royal-tottori-dunes',
        name: 'Tottori Dunes',
        type: 'dark',
        collection: 'royal',
        atmosphere: {
            stops: ['#0A284A', '#26466B', '#476D89', '#D2A371', '#A8733F'],
            texture: 'mezzotint',
            panelGlow: 0.085,
        },
        colors: {
            '--bg-app': '#071528',
            '--bg-panel': '#0D223E',
            '--bg-sidebar': '#0A1B33',
            '--bg-activity': '#08162A',
            '--bg-input': '#112A4B',
            '--bg-card': '#132E52',
            '--text-main': '#F5EFE6',
            '--text-secondary': '#C6B9A6',
            '--text-muted': '#8EA0B5',
            '--text-tertiary': '#60758F',
            '--primary': '#D2A371',
            '--secondary': '#6B9BC3',
            '--tertiary': '#E6C39A',
        },
        monacoTheme: 'royal-tottori-dunes',
    },
    'royal-autumn-ridge': {
        id: 'royal-autumn-ridge',
        name: 'Autumn Ridge',
        type: 'dark',
        collection: 'royal',
        atmosphere: {
            stops: ['#24130B', '#5D2E1C', '#9A4D21', '#D28D51', '#E4C68C'],
            texture: 'diamond-dots',
            panelGlow: 0.09,
        },
        colors: {
            '--bg-app': '#140B07',
            '--bg-panel': '#24130B',
            '--bg-sidebar': '#1B0F0A',
            '--bg-activity': '#170C08',
            '--bg-input': '#2D1910',
            '--bg-card': '#321C12',
            '--text-main': '#F7EFE4',
            '--text-secondary': '#D4BFA8',
            '--text-muted': '#9E846E',
            '--text-tertiary': '#735C4A',
            '--primary': '#E4C68C',
            '--secondary': '#D28D51',
            '--tertiary': '#C4713E',
        },
        monacoTheme: 'royal-autumn-ridge',
    },
    'royal-indigo-hour': {
        id: 'royal-indigo-hour',
        name: 'Indigo Hour',
        type: 'dark',
        collection: 'royal',
        atmosphere: {
            stops: ['#23204F', '#483E8E', '#9280B7', '#D8A29E', '#F4C99E'],
            texture: 'hatching',
            panelGlow: 0.09,
        },
        colors: {
            '--bg-app': '#12102B',
            '--bg-panel': '#1F1C47',
            '--bg-sidebar': '#181538',
            '--bg-activity': '#141230',
            '--bg-input': '#262254',
            '--bg-card': '#2A265C',
            '--text-main': '#F5F1FA',
            '--text-secondary': '#C6BEDB',
            '--text-muted': '#9188B0',
            '--text-tertiary': '#68608A',
            '--primary': '#F4C99E',
            '--secondary': '#D8A29E',
            '--tertiary': '#A794D4',
        },
        monacoTheme: 'royal-indigo-hour',
    },
    'royal-cedar-smoke': {
        id: 'royal-cedar-smoke',
        name: 'Cedar Smoke',
        type: 'dark',
        collection: 'royal',
        atmosphere: {
            stops: ['#1E1A17', '#3A312A', '#685D54', '#A89D8B', '#CFC5BA'],
            texture: 'flow-lines',
            panelGlow: 0.08,
        },
        colors: {
            '--bg-app': '#120F0D',
            '--bg-panel': '#1E1A17',
            '--bg-sidebar': '#181411',
            '--bg-activity': '#14110F',
            '--bg-input': '#26211D',
            '--bg-card': '#2B2520',
            '--text-main': '#F3EFEA',
            '--text-secondary': '#CFC5BA',
            '--text-muted': '#9E9386',
            '--text-tertiary': '#6E645B',
            '--primary': '#D8C7B2',
            '--secondary': '#A89D8B',
            '--tertiary': '#C9A77D',
        },
        monacoTheme: 'royal-cedar-smoke',
    },
};

const ROYAL_MONACO_RULES: Record<string, MonacoTokenRule[]> = {
    'royal-tottori-dunes': [
        { token: 'keyword.control', foreground: 'D2A371', fontStyle: 'bold' },
        { token: 'keyword.directive', foreground: 'E6C39A' },
        { token: 'keyword', foreground: 'D2A371', fontStyle: 'bold' },
        { token: 'type', foreground: '7EB6D9' },
        { token: 'type.identifier', foreground: '7EB6D9' },
        { token: 'class', foreground: '9ACAE8', fontStyle: 'bold' },
        { token: 'function', foreground: 'EED3A7' },
        { token: 'function.arduino', foreground: 'EED3A7', fontStyle: 'bold' },
        { token: 'method', foreground: 'EED3A7' },
        { token: 'constant', foreground: 'E6C39A' },
        { token: 'string', foreground: '9BC8B5' },
        { token: 'number', foreground: 'D9A87E' },
        { token: 'comment', foreground: '6D85A0', fontStyle: 'italic' },
        { token: 'identifier', foreground: 'EAE4D9' },
        { token: 'variable', foreground: 'EAE4D9' },
        { token: 'operator', foreground: 'B5C3D4' },
        { token: 'delimiter.bracket', foreground: 'D2A371' },
    ],
    'royal-autumn-ridge': [
        { token: 'keyword.control', foreground: 'E4C68C', fontStyle: 'bold' },
        { token: 'keyword.directive', foreground: 'D28D51' },
        { token: 'keyword', foreground: 'E4C68C', fontStyle: 'bold' },
        { token: 'type', foreground: 'E0A370' },
        { token: 'type.identifier', foreground: 'E0A370' },
        { token: 'class', foreground: 'F0C694', fontStyle: 'bold' },
        { token: 'function', foreground: 'F5DCAB' },
        { token: 'function.arduino', foreground: 'F5DCAB', fontStyle: 'bold' },
        { token: 'method', foreground: 'F5DCAB' },
        { token: 'constant', foreground: 'D28D51' },
        { token: 'string', foreground: 'B9C99B' },
        { token: 'number', foreground: 'E5A06C' },
        { token: 'comment', foreground: '8C705B', fontStyle: 'italic' },
        { token: 'identifier', foreground: 'F3E9DC' },
        { token: 'variable', foreground: 'F3E9DC' },
        { token: 'operator', foreground: 'C9B29B' },
        { token: 'delimiter.bracket', foreground: 'E4C68C' },
    ],
    'royal-indigo-hour': [
        { token: 'keyword.control', foreground: 'F4C99E', fontStyle: 'bold' },
        { token: 'keyword.directive', foreground: 'D8A29E' },
        { token: 'keyword', foreground: 'F4C99E', fontStyle: 'bold' },
        { token: 'type', foreground: 'B6A6E6' },
        { token: 'type.identifier', foreground: 'B6A6E6' },
        { token: 'class', foreground: 'CEC2F5', fontStyle: 'bold' },
        { token: 'function', foreground: 'F6D8B8' },
        { token: 'function.arduino', foreground: 'F6D8B8', fontStyle: 'bold' },
        { token: 'method', foreground: 'F6D8B8' },
        { token: 'constant', foreground: 'E8A9A4' },
        { token: 'string', foreground: '9FD3C0' },
        { token: 'number', foreground: 'E6B49E' },
        { token: 'comment', foreground: '7E75A3', fontStyle: 'italic' },
        { token: 'identifier', foreground: 'EEEAF8' },
        { token: 'variable', foreground: 'EEEAF8' },
        { token: 'operator', foreground: 'BEB6D6' },
        { token: 'delimiter.bracket', foreground: 'F4C99E' },
    ],
    'royal-cedar-smoke': [
        { token: 'keyword.control', foreground: 'E0CEB6', fontStyle: 'bold' },
        { token: 'keyword.directive', foreground: 'C9A77D' },
        { token: 'keyword', foreground: 'E0CEB6', fontStyle: 'bold' },
        { token: 'type', foreground: 'B6C2B5' },
        { token: 'type.identifier', foreground: 'B6C2B5' },
        { token: 'class', foreground: 'D2DCD1', fontStyle: 'bold' },
        { token: 'function', foreground: 'EDE0CE' },
        { token: 'function.arduino', foreground: 'EDE0CE', fontStyle: 'bold' },
        { token: 'method', foreground: 'EDE0CE' },
        { token: 'constant', foreground: 'C9A77D' },
        { token: 'string', foreground: 'B4C4A8' },
        { token: 'number', foreground: 'D4B590' },
        { token: 'comment', foreground: '83786D', fontStyle: 'italic' },
        { token: 'identifier', foreground: 'ECE6DE' },
        { token: 'variable', foreground: 'ECE6DE' },
        { token: 'operator', foreground: 'BDB2A5' },
        { token: 'delimiter.bracket', foreground: 'D8C7B2' },
    ],
};

let royalMonacoRegistered = false;

export function registerRoyalMonacoThemes(): void {
    if (royalMonacoRegistered) return;
    royalMonacoRegistered = true;
    for (const [id, rules] of Object.entries(ROYAL_MONACO_RULES)) {
        registerCustomMonacoPayload(id, rules);
    }
}

export function isRoyalTheme(theme: AppTheme | undefined): boolean {
    return theme?.collection === 'royal';
}

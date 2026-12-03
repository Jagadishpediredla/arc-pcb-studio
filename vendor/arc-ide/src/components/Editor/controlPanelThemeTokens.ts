export const HOST_TOKENS = {
  // 4-tier opaque surface hierarchy (depth 0 -> 3)
  '--arc-surface-0': '--bg-app',
  '--arc-surface-1': '--bg-panel',
  '--arc-surface-2': '--bg-card',
  '--arc-surface-2-hover': '--bg-card-hover',
  '--arc-surface-3': '--bg-elevated',
  '--arc-surface-3-hover': '--bg-elevated-hover',
  '--arc-input': '--bg-input',
  '--arc-hover': '--bg-hover',
  '--arc-active': '--bg-active',

  // Canonical surface aliases (backwards-compatible)
  '--arc-bg': '--bg-app',
  '--arc-panel': '--bg-panel',
  '--arc-card': '--bg-card',
  '--arc-card-hover': '--bg-card-hover',
  '--arc-control': '--bg-elevated',
  '--arc-control-hover': '--bg-elevated-hover',

  // Brand accent triad: Primary / Secondary / Tertiary
  '--arc-primary': '--primary',
  '--arc-primary-hover': '--primary-hover',
  '--arc-primary-active': '--primary-active',
  '--arc-primary-soft': '--primary-soft',
  '--arc-primary-subtle': '--primary-subtle',
  '--arc-primary-rgb': '--primary-rgb',
  '--arc-on-primary': '--on-primary',

  '--arc-secondary': '--secondary',
  '--arc-secondary-hover': '--secondary-hover',
  '--arc-secondary-soft': '--secondary-soft',
  '--arc-secondary-rgb': '--secondary-rgb',
  '--arc-on-secondary': '--on-secondary',

  '--arc-tertiary': '--tertiary',
  '--arc-tertiary-hover': '--tertiary-hover',
  '--arc-tertiary-soft': '--tertiary-soft',
  '--arc-tertiary-rgb': '--tertiary-rgb',
  '--arc-on-tertiary': '--on-tertiary',

  // Legacy accent aliases (backwards-compatible)
  '--arc-accent': '--primary',
  '--arc-accent-hover': '--primary-hover',
  '--arc-accent-soft': '--primary-soft',
  '--arc-on-accent': '--on-primary',
  '--arc-gradient-accent': '--gradient-accent',

  // 3-tier WCAG contrast-checked text hierarchy
  '--arc-text-1': '--text-main',
  '--arc-text-2': '--text-secondary',
  '--arc-text-3': '--text-muted',
  '--arc-text': '--text-main',
  '--arc-text-secondary': '--text-secondary',
  '--arc-text-muted': '--text-muted',
  '--arc-link': '--text-accent',

  // Functional hardware status tokens (light & dark adaptive)
  '--arc-success': '--accent-emerald',
  '--arc-success-soft': '--status-success-bg',
  '--arc-warning': '--accent-amber',
  '--arc-warning-soft': '--status-warning-bg',
  '--arc-danger': '--accent-rose',
  '--arc-danger-soft': '--status-error-bg',
  '--arc-info': '--accent-cyan',

  // Elevation, subtle dividers & scrollbars
  '--arc-card-gradient': '--gradient-card',
  '--arc-card-shadow': '--shadow-card',
  '--arc-card-shadow-hover': '--shadow-card-hover',
  '--arc-panel-shadow': '--shadow-panel',
  '--arc-glow-shadow': '--shadow-glow',
  '--arc-border': '--border',
  '--arc-border-dim': '--border-dim',
  '--arc-border-accent': '--border-accent',
  '--arc-scrollbar': '--scrollbar-thumb',
  '--arc-scrollbar-hover': '--scrollbar-thumb-hover',
} as const;

export type ArcPanelTokenName = keyof typeof HOST_TOKENS;

// Symbolic color names parsed from HTML/CSS/JS placeholders (e.g. {{arc.primary}}, {{surface_2}})
const SYMBOLIC_TOKEN_MAP: Record<string, ArcPanelTokenName> = {
  // Surfaces
  'surface-0': '--arc-surface-0', 'surface0': '--arc-surface-0',
  'bg': '--arc-surface-0', 'background': '--arc-surface-0', 'canvas': '--arc-surface-0',
  'surface-1': '--arc-surface-1', 'surface1': '--arc-surface-1', 'panel': '--arc-surface-1',
  'surface-2': '--arc-surface-2', 'surface2': '--arc-surface-2', 'card': '--arc-surface-2',
  'surface-2-hover': '--arc-surface-2-hover', 'card-hover': '--arc-surface-2-hover',
  'surface-3': '--arc-surface-3', 'surface3': '--arc-surface-3',
  'control': '--arc-surface-3', 'elevated': '--arc-surface-3',
  'surface-3-hover': '--arc-surface-3-hover', 'control-hover': '--arc-surface-3-hover',
  'input': '--arc-input', 'hover': '--arc-hover', 'active': '--arc-active',

  // Brand accents: Primary / Secondary / Tertiary (plus numeric aliases)
  'primary': '--arc-primary', 'primary-1': '--arc-primary', 'primary1': '--arc-primary',
  'accent': '--arc-primary', 'accent-1': '--arc-primary',
  'primary-hover': '--arc-primary-hover', 'primary-active': '--arc-primary-active',
  'primary-soft': '--arc-primary-soft', 'primary-subtle': '--arc-primary-subtle',
  'on-primary': '--arc-on-primary', 'on-accent': '--arc-on-primary',

  'secondary': '--arc-secondary', 'primary-2': '--arc-secondary', 'primary2': '--arc-secondary',
  'accent-2': '--arc-secondary',
  'secondary-hover': '--arc-secondary-hover', 'secondary-soft': '--arc-secondary-soft',
  'on-secondary': '--arc-on-secondary',

  'tertiary': '--arc-tertiary', 'third': '--arc-tertiary',
  'primary-3': '--arc-tertiary', 'primary3': '--arc-tertiary', 'accent-3': '--arc-tertiary',
  'tertiary-hover': '--arc-tertiary-hover', 'tertiary-soft': '--arc-tertiary-soft',
  'on-tertiary': '--arc-on-tertiary', 'gradient-accent': '--arc-gradient-accent',

  // Text hierarchy
  'text': '--arc-text-1', 'text-1': '--arc-text-1', 'text1': '--arc-text-1',
  'text-main': '--arc-text-1', 'text-primary': '--arc-text-1',
  'text-2': '--arc-text-2', 'text2': '--arc-text-2', 'text-secondary': '--arc-text-2',
  'text-3': '--arc-text-3', 'text3': '--arc-text-3', 'text-muted': '--arc-text-3',
  'link': '--arc-link',

  // Functional hardware status
  'success': '--arc-success', 'success-soft': '--arc-success-soft',
  'warning': '--arc-warning', 'warning-soft': '--arc-warning-soft',
  'danger': '--arc-danger', 'error': '--arc-danger',
  'danger-soft': '--arc-danger-soft', 'error-soft': '--arc-danger-soft',
  'info': '--arc-info',

  // Elevation & borders
  'shadow-card': '--arc-card-shadow', 'card-shadow': '--arc-card-shadow',
  'shadow-card-hover': '--arc-card-shadow-hover',
  'shadow-panel': '--arc-panel-shadow', 'shadow-glow': '--arc-glow-shadow',
  'card-gradient': '--arc-card-gradient',
  'border': '--arc-border', 'border-dim': '--arc-border-dim',
  'border-accent': '--arc-border-accent', 'scrollbar': '--arc-scrollbar',
};

export interface ControlPanelThemeSnapshot {
  mode: 'dark' | 'light';
  themeId: string;
  tokens: Record<string, string>;
  colors: {
    surface0: string;
    surface1: string;
    surface2: string;
    surface3: string;
    bg: string;
    panel: string;
    card: string;
    control: string;
    input: string;
    primary: string;
    primaryHover: string;
    primarySoft: string;
    onPrimary: string;
    secondary: string;
    secondaryHover: string;
    secondarySoft: string;
    onSecondary: string;
    tertiary: string;
    tertiaryHover: string;
    tertiarySoft: string;
    onTertiary: string;
    text1: string;
    text2: string;
    text3: string;
    link: string;
    success: string;
    successSoft: string;
    warning: string;
    warningSoft: string;
    danger: string;
    dangerSoft: string;
    info: string;
    border: string;
    shadowCard: string;
  };
}

export function normalizeSymbolicKey(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/^arc[._-]/, '')
    .replace(/[._\s]+/g, '-');
}

export function lookupSymbolicPanelToken(rawName: string): ArcPanelTokenName | null {
  return SYMBOLIC_TOKEN_MAP[normalizeSymbolicKey(rawName)] || null;
}

/**
 * Parses symbolic theme color names inside control panel HTML/CSS/JS so agents
 * never need to hardcode hex colors.
 * - Outside <script>: {{arc.primary}}, {{primary}}, {{surface_2}}, arc-token(secondary)
 *   compile directly to live CSS `var(--arc-*)` references (instant live theme switching).
 * - Inside <script>: quoted '{{arc.primary}}' / "{{tertiary}}" compile to live
 *   `window.ARC.theme.get('primary')` lookups for Canvas / Chart.js / Three.js.
 */
export function resolveControlPanelThemeTokens(markup: string): string {
  if (!markup || (!markup.includes('{{') && !markup.includes('arc-token('))) {
    return markup;
  }

  const replaceCssAndHtml = (segment: string): string => {
    let out = segment.replace(/\{\{\s*([a-zA-Z0-9._-]+)\s*\}\}/g, (match, raw) => {
      const cssVar = lookupSymbolicPanelToken(raw);
      return cssVar ? `var(${cssVar})` : match;
    });
    out = out.replace(/arc-token\(\s*['"]?([a-zA-Z0-9._-]+)['"]?\s*\)/g, (match, raw) => {
      const cssVar = lookupSymbolicPanelToken(raw);
      return cssVar ? `var(${cssVar})` : match;
    });
    return out;
  };

  const replaceScript = (scriptBody: string): string =>
    scriptBody.replace(/(['"])\{\{\s*([a-zA-Z0-9._-]+)\s*\}\}\1/g, (match, _quote, raw) => {
      const cssVar = lookupSymbolicPanelToken(raw);
      if (!cssVar) return match;
      const normalized = normalizeSymbolicKey(raw);
      return `(window.ARC&&window.ARC.theme?window.ARC.theme.get('${normalized}'):'')`;
    });

  const parts = markup.split(/(<script\b[^>]*>[\s\S]*?<\/script>)/gi);
  return parts
    .map(part => {
      const scriptMatch = /^(<script\b[^>]*>)([\s\S]*?)(<\/script>)$/i.exec(part);
      if (scriptMatch) {
        return `${scriptMatch[1]}${replaceScript(scriptMatch[2])}${scriptMatch[3]}`;
      }
      return replaceCssAndHtml(part);
    })
    .join('');
}

import { getResolvedTheme, getSavedThemeId } from '../../services/themeManager';
import {
  HOST_TOKENS,
  type ArcPanelTokenName,
  type ControlPanelThemeSnapshot,
  lookupSymbolicPanelToken,
  normalizeSymbolicKey,
  resolveControlPanelThemeTokens,
} from './controlPanelThemeTokens';

export {
  HOST_TOKENS,
  lookupSymbolicPanelToken,
  normalizeSymbolicKey,
  resolveControlPanelThemeTokens,
};
export type { ArcPanelTokenName, ControlPanelThemeSnapshot };

export function readActiveControlPanelThemeSnapshot(hostDoc?: Document | null): ControlPanelThemeSnapshot {
  const doc = hostDoc ?? (typeof document !== 'undefined' ? document : null);
  const resolved = getResolvedTheme();
  const hostStyle = doc?.documentElement && typeof getComputedStyle === 'function'
    ? getComputedStyle(doc.documentElement)
    : null;
  const isLight = doc?.documentElement
    ? doc.documentElement.classList.contains('light')
    : resolved.theme.type === 'light';

  const tokens: Record<string, string> = {};
  for (const [panelToken, hostToken] of Object.entries(HOST_TOKENS)) {
    const computed = hostStyle?.getPropertyValue(hostToken).trim() || '';
    tokens[panelToken] = computed || resolved.tokens[hostToken] || '';
  }

  return {
    mode: isLight ? 'light' : 'dark',
    themeId: getSavedThemeId(),
    tokens,
    colors: {
      surface0: tokens['--arc-surface-0'],
      surface1: tokens['--arc-surface-1'],
      surface2: tokens['--arc-surface-2'],
      surface3: tokens['--arc-surface-3'],
      bg: tokens['--arc-bg'],
      panel: tokens['--arc-panel'],
      card: tokens['--arc-card'],
      control: tokens['--arc-control'],
      input: tokens['--arc-input'],
      primary: tokens['--arc-primary'],
      primaryHover: tokens['--arc-primary-hover'],
      primarySoft: tokens['--arc-primary-soft'],
      onPrimary: tokens['--arc-on-primary'],
      secondary: tokens['--arc-secondary'],
      secondaryHover: tokens['--arc-secondary-hover'],
      secondarySoft: tokens['--arc-secondary-soft'],
      onSecondary: tokens['--arc-on-secondary'],
      tertiary: tokens['--arc-tertiary'],
      tertiaryHover: tokens['--arc-tertiary-hover'],
      tertiarySoft: tokens['--arc-tertiary-soft'],
      onTertiary: tokens['--arc-on-tertiary'],
      text1: tokens['--arc-text-1'],
      text2: tokens['--arc-text-2'],
      text3: tokens['--arc-text-3'],
      link: tokens['--arc-link'],
      success: tokens['--arc-success'],
      successSoft: tokens['--arc-success-soft'],
      warning: tokens['--arc-warning'],
      warningSoft: tokens['--arc-warning-soft'],
      danger: tokens['--arc-danger'],
      dangerSoft: tokens['--arc-danger-soft'],
      info: tokens['--arc-info'],
      border: tokens['--arc-border'],
      shadowCard: tokens['--arc-card-shadow'],
    },
  };
}

/**
 * Generates an inline <style id="arc-theme-bootstrap"> injected into control panel
 * srcdoc <head> so first paint already matches the active IDE theme (zero flash)
 * and provides low-specificity native Arc surface/typography defaults.
 */
export function buildControlPanelThemeBootstrap(hostDoc?: Document | null): string {
  const snap = readActiveControlPanelThemeSnapshot(hostDoc);
  const varsCss = Object.entries(snap.tokens)
    .filter(([, val]) => Boolean(val))
    .map(([key, val]) => `  ${key}: ${val};`)
    .join('\n');

  return `<style id="arc-theme-bootstrap">
:root {
  color-scheme: ${snap.mode};
  --arc-radius-card: 12px;
  --arc-radius-control: 8px;
  --arc-font-sans: 'Inter', -apple-system, BlinkMacSystemFont, 'SF Pro Display', 'Segoe UI', system-ui, sans-serif;
  --arc-font-mono: 'JetBrains Mono', 'Fira Code', ui-monospace, SFMono-Regular, Menlo, monospace;
${varsCss}
}
:where(body) {
  background-color: var(--arc-surface-0);
  color: var(--arc-text-1);
  font-family: var(--arc-font-sans);
  -webkit-font-smoothing: antialiased;
}
:where(.arc-card) {
  background: var(--arc-surface-2);
  border: none;
  border-radius: var(--arc-radius-card);
  box-shadow: var(--arc-card-shadow);
}
:where(.arc-btn) {
  background: var(--arc-surface-3);
  color: var(--arc-text-1);
  border: none;
  border-radius: var(--arc-radius-control);
  font-family: inherit;
  font-weight: 600;
  cursor: pointer;
  transition: background-color 0.15s ease, transform 0.12s ease;
}
:where(.arc-btn:hover) { background: var(--arc-surface-3-hover); }
:where(.arc-btn-primary) {
  background: var(--arc-primary);
  color: var(--arc-on-primary);
}
:where(.arc-btn-primary:hover) { background: var(--arc-primary-hover); }
:where(.arc-btn-secondary) {
  background: var(--arc-secondary);
  color: var(--arc-on-secondary);
}
:where(.arc-btn-secondary:hover) { background: var(--arc-secondary-hover); }
:where(.arc-input) {
  background: var(--arc-input);
  color: var(--arc-text-1);
  border: 1px solid var(--arc-border);
  border-radius: var(--arc-radius-control);
  font-family: inherit;
}
</style>`;
}

// Neutral & legacy default palettes used by older panels authored before theme tokens.
const LEGACY_SURFACES = new Map<string, ArcPanelTokenName>([
  ['0b0d10', '--arc-bg'], ['0c0a12', '--arc-bg'], ['090b0e', '--arc-bg'], ['08090c', '--arc-bg'],
  ['12151d', '--arc-panel'], ['13161d', '--arc-panel'], ['14171f', '--arc-panel'],
  ['16121f', '--arc-card'], ['161b24', '--arc-card'], ['171b24', '--arc-card'], ['181d26', '--arc-card'],
  ['1e2430', '--arc-control'], ['1f2530', '--arc-control'], ['222834', '--arc-control'],
  ['252e3e', '--arc-control-hover'], ['262e3d', '--arc-control-hover'], ['2d3748', '--arc-control-hover'],
]);

const LEGACY_ACCENTS = new Map<string, ArcPanelTokenName>([
  ['2563eb', '--arc-primary'], ['3b82f6', '--arc-primary'], ['8b5cf6', '--arc-primary'],
  ['7c3aed', '--arc-primary'], ['1d4ed8', '--arc-primary-hover'],
]);

const LEGACY_TEXT = new Map<string, ArcPanelTokenName>([
  ['ffffff', '--arc-text'], ['f8fafc', '--arc-text'], ['f1f5f9', '--arc-text'],
  ['e2e8f0', '--arc-text'], ['cbd5e1', '--arc-text-secondary'],
  ['94a3b8', '--arc-text-secondary'], ['64748b', '--arc-text-muted'],
  ['38bdf8', '--arc-link'], ['22d3ee', '--arc-link'],
]);

const visitedDocuments = new WeakSet<Document>();

function colorKey(value: string): string {
  const hex = /^#([\da-f]{3}|[\da-f]{6})$/i.exec(value.trim())?.[1];
  if (hex) return (hex.length === 3 ? [...hex].map(digit => digit.repeat(2)).join('') : hex).toLowerCase();
  const rgb = /^rgb\(\s*(\d+),\s*(\d+),\s*(\d+)\s*\)$/i.exec(value);
  return rgb ? rgb.slice(1).map(channel => Number(channel).toString(16).padStart(2, '0')).join('') : '';
}

function adaptLegacyDeclarations(style: CSSStyleDeclaration) {
  const background = style.getPropertyValue('background-color').trim();
  const bgKey = colorKey(background);
  const surface = LEGACY_SURFACES.get(bgKey) || LEGACY_ACCENTS.get(bgKey);
  const isAccentSurface = LEGACY_ACCENTS.has(bgKey);
  const isNeutralSurface = !background || background === 'transparent' || LEGACY_SURFACES.has(bgKey);

  for (const property of Array.from(style)) {
    if (!property.startsWith('--') && property !== 'color' && property !== 'background-color') continue;
    const original = style.getPropertyValue(property).trim();
    const key = colorKey(original);
    const token = property === 'background-color'
      ? surface
      : property === 'color'
        ? (isAccentSurface ? '--arc-on-primary' : (isNeutralSurface ? LEGACY_TEXT.get(key) : undefined))
        : (LEGACY_SURFACES.get(key) || LEGACY_ACCENTS.get(key) || LEGACY_TEXT.get(key));
    if (token) {
      style.setProperty(property, `var(--arc-legacy-${token.slice(6)}, ${original})`, style.getPropertyPriority(property));
    }
  }

  // CSSOM enumerates the shorthand instead of its longhands when a rule uses "background".
  if (surface && !style.getPropertyValue('background-color').includes('var(')) {
    style.setProperty('background-color', `var(--arc-legacy-${surface.slice(6)}, ${background})`, style.getPropertyPriority('background-color'));
  }

  const shadow = style.getPropertyValue('box-shadow');
  if (surface && shadow.includes('rgba(0, 0, 0,')) {
    style.setProperty('box-shadow', `var(--arc-legacy-card-shadow, ${shadow})`, style.getPropertyPriority('box-shadow'));
  }
}

function adaptLegacyRules(rules: CSSRuleList) {
  for (const rule of Array.from(rules)) {
    if ('style' in rule) adaptLegacyDeclarations((rule as CSSStyleRule).style);
    if ('cssRules' in rule) adaptLegacyRules((rule as CSSGroupingRule).cssRules);
  }
}

export function syncControlPanelTheme(frame: HTMLIFrameElement | null) {
  if (!frame) return;
  const doc = frame.contentDocument;
  if (!doc?.documentElement || doc.URL !== 'about:srcdoc') return;

  const host = frame.ownerDocument;
  const snap = readActiveControlPanelThemeSnapshot(host);
  const root = doc.documentElement;

  if (!visitedDocuments.has(doc)) {
    visitedDocuments.add(doc);
    const legacyBackground = doc.body ? doc.defaultView?.getComputedStyle(doc.body).backgroundColor || '' : '';
    if (!root.hasAttribute('data-arc-theme-aware') && LEGACY_SURFACES.has(colorKey(legacyBackground))) {
      for (const sheet of Array.from(doc.styleSheets)) {
        try {
          if ((sheet.ownerNode as HTMLElement | null)?.id === 'arc-theme-bootstrap') continue;
          adaptLegacyRules(sheet.cssRules);
        } catch {
          // Cross-origin stylesheets are not readable from the host.
        }
      }
      for (const element of doc.querySelectorAll<HTMLElement>('[style]')) {
        adaptLegacyDeclarations(element.style);
      }
    }
  }

  root.dataset.arcTheme = snap.mode;
  root.dataset.arcThemeId = snap.themeId;
  root.classList.remove('dark', 'light');
  root.classList.add(snap.mode);
  root.style.colorScheme = snap.mode;

  for (const [panelToken, value] of Object.entries(snap.tokens)) {
    if (!value) continue;
    const legacyToken = `--arc-legacy-${panelToken.slice(6)}`;
    root.style.setProperty(panelToken, value);
    // Apply legacy tokens across ALL themes (every dark theme AND every light theme)
    root.style.setProperty(legacyToken, value);
  }

  // Notify in-panel JS (Canvas, Chart.js, Three.js) so imperative visualizations recolor live
  try {
    frame.contentWindow?.postMessage({ type: 'arc-theme-update', theme: snap }, '*');
  } catch {
    // Non-fatal if iframe window is unavailable
  }
}

/**
 * uiNavInspector.ts — Token-Efficient Live UI Tree & Universal Workspace Discovery
 *
 * Searches across EVERY surface in ARC IDE:
 *   - Header action bar (`Verify`, `Upload`, `Board Selector`, `Settings`, quick buttons)
 *   - Sidebar & Explorer (`SessionExplorer`, project files, hardware devices)
 *   - Navigation Dock (`NavigationDock` / floating status actions)
 *   - Active & background Split Panes (`data-tile-id` live + `display:none` + unmounted catalog tiles)
 *   - Open Modals / Settings tabs & Same-Origin Control Panel iframes
 *
 * Preserves concise `@eN` ref formatting and emits `location` + `ACT={...}` payloads
 * when queried or requested via `include_actions` so chat `<arc-ui>` / `<ui-nav>` buttons
 * can directly open the Command Panel, load files, locate, and highlight any button.
 */

import { TileId } from '../../../../types/core';
import { searchCatalogEntries, resolveCatalogEntry, UI_NAV_CATALOG, UiNavEntry } from './uiNavCatalog';
import {
  clearUiRefs,
  collectInteractiveControls,
  formatControlsCompact,
  getIndexedRefEntry,
  IndexedElementEntry,
  queryDeepSelector,
  resolveElementByRefOrSelector,
} from './uiNavDomScanner';
import {
  findTileDomElement,
  formatCompactWorkspaceState,
  getLiveWorkspacePanes,
  requestSilentTileMount,
  safeCssEscape,
} from './uiNavRuntimeBridge';

export {
  clearUiRefs,
  collectInteractiveControls,
  formatControlsCompact,
  getIndexedRefEntry,
  queryDeepSelector,
  resolveElementByRefOrSelector,
};
export type { IndexedElementEntry };

export function findActiveModalRoot(): HTMLElement | null {
  if (typeof document === 'undefined') return null;

  const explicit = document.querySelector<HTMLElement>('[role="dialog"], [aria-modal="true"]');
  if (explicit && (explicit.offsetParent !== null || window.getComputedStyle(explicit).display !== 'none')) {
    return explicit;
  }

  const candidateOverlays = Array.from(
    document.querySelectorAll<HTMLElement>(
      '.fixed.inset-0, [class*="fixed"][class*="inset-0"][class*="z-"]'
    )
  );
  for (let i = candidateOverlays.length - 1; i >= 0; i--) {
    const el = candidateOverlays[i]!;
    const style = window.getComputedStyle(el);
    if (style.display !== 'none' && style.visibility !== 'hidden' && style.opacity !== '0') {
      const innerCard = el.querySelector<HTMLElement>('[class*="rounded"], [class*="shadow"], button, input');
      if (innerCard) {
        return el.querySelector<HTMLElement>('[class*="rounded"][class*="shadow"]') || el;
      }
    }
  }
  return null;
}

export async function resolveScopeRoot(scope?: string): Promise<{
  root: HTMLElement | null;
  label: string;
  tileId?: string;
  paneId?: string;
  locationPrefix?: string;
}> {
  if (typeof document === 'undefined') {
    return { root: null, label: 'headless' };
  }

  const clean = (scope || '').trim();
  const lower = clean.toLowerCase();

  if (!clean || lower === 'active' || lower === 'modal') {
    const modal = findActiveModalRoot();
    if (modal) return { root: modal, label: 'modal', locationPrefix: 'Modal' };
    if (lower === 'modal') return { root: null, label: 'modal' };

    const panes = getLiveWorkspacePanes();
    if (panes.length > 0) {
      const first = panes[0]!;
      const tileEl = findTileDomElement(first.activeTile, first.paneId);
      if (tileEl) {
        return { root: tileEl, label: `tile:${first.activeTile}`, tileId: first.activeTile, paneId: first.paneId };
      }
    }
    return { root: document.body, label: 'workspace' };
  }

  if (lower.startsWith('tile:')) {
    const tid = clean.slice(5).trim() as TileId;
    const el = findTileDomElement(tid) || (await requestSilentTileMount(tid));
    return { root: el, label: `tile:${tid}`, tileId: tid };
  }

  if (lower.startsWith('pane:')) {
    const pid = clean.slice(5).trim();
    const el = document.querySelector<HTMLElement>(`[data-pane-id="${safeCssEscape(pid)}"]`);
    return { root: el, label: `pane:${pid}`, paneId: pid };
  }

  if (lower === 'header') {
    const el = document.querySelector<HTMLElement>('header');
    return { root: el, label: 'header', locationPrefix: 'Header' };
  }

  if (lower === 'dock' || lower === 'navigation') {
    const el = document.querySelector<HTMLElement>('nav[aria-label*="dock" i], [data-navigation-dock], nav');
    return { root: el, label: 'dock', locationPrefix: 'NavigationDock' };
  }

  if (lower === 'sidebar') {
    const el = document.querySelector<HTMLElement>('aside.panel-activity, aside');
    return { root: el, label: 'sidebar', locationPrefix: 'Sidebar' };
  }

  if (lower === 'workspace' || lower === 'all') {
    return { root: document.body, label: 'workspace' };
  }

  const cat = resolveCatalogEntry(lower);
  if (cat?.tileId) {
    const el = findTileDomElement(cat.tileId) || (await requestSilentTileMount(cat.tileId as TileId));
    if (el) return { root: el, label: `tile:${cat.tileId}`, tileId: cat.tileId };
  }

  const bySelector = queryDeepSelector(clean, document);
  return { root: bySelector, label: clean };
}

export interface SearchUiArgs {
  query?: string;
  category?: string;
  scope?: string;
  include_dom?: boolean;
  include_background?: boolean;
  include_bounds?: boolean;
  include_locations?: boolean;
  include_actions?: boolean;
  include_scrollables?: boolean;
  limit?: number;
}

function buildCatalogEntryAction(entry: UiNavEntry): Record<string, unknown> {
  return {
    target: entry.id,
    ...(entry.tileId ? { tileId: entry.tileId } : {}),
    ...(entry.terminalTab ? { tab: entry.terminalTab } : {}),
    ...(entry.subComponentId?.startsWith('ecad_') ? { sub_component: entry.subComponentId } : {}),
    ...(entry.settingsCategory ? { settingsCategory: entry.settingsCategory } : {}),
    ...(entry.modalId ? { modalId: entry.modalId } : {}),
    label: entry.label,
    location: entry.path,
  };
}

export async function runSearchUi(args: SearchUiArgs = {}): Promise<string> {
  const query = String(args.query || '').trim();
  const category = String(args.category || 'all').trim();
  const limit = Math.max(1, Math.min(60, Number(args.limit) || 15));
  const includeDom = args.include_dom !== false;
  const includeLocations = args.include_locations ?? query.length > 0;
  const includeActions = args.include_actions ?? query.length > 0;

  const lines: string[] = [];
  const vpInfo =
    typeof window !== 'undefined' && window.innerWidth && window.innerHeight
      ? ` screen=${window.innerWidth}x${window.innerHeight}`
      : '';
  lines.push(`STATE: ${formatCompactWorkspaceState()}${vpInfo}`);

  const w = typeof window !== 'undefined' ? (window as any) : null;
  const availableCtrls: string[] = Array.isArray(w?.__arcAvailableControlPanels__) ? w.__arcAvailableControlPanels__ : [];
  if (availableCtrls.length > 0) {
    lines.push(
      `CTRL_PANELS: [${availableCtrls.join(', ')}] active=${w.__arcSelectedControlPanel__ || 'none'}`
    );
  }

  // 1. Live DOM Interactive Elements Discovery
  if (includeDom && typeof document !== 'undefined') {
    const scopeTargets: Array<{ scope: string; root: HTMLElement | null; tileId?: string; paneId?: string; locationPrefix?: string }> = [];

    if (args.scope && args.scope.toLowerCase() !== 'all') {
      const resolved = await resolveScopeRoot(args.scope);
      if (!resolved.root) return `Error: UI scope "${args.scope}" is unavailable.`;
      scopeTargets.push({
        scope: resolved.label,
        root: resolved.root,
        tileId: resolved.tileId,
        paneId: resolved.paneId,
        locationPrefix: resolved.locationPrefix,
      });
    } else if (args.include_background || args.scope?.toLowerCase() === 'all' || query.length > 0) {
      // Search active modal first if present
      const modal = findActiveModalRoot();
      if (modal) scopeTargets.push({ scope: 'modal', root: modal, locationPrefix: 'Modal' });

      // Include Header, Sidebar, NavigationDock chrome
      const header = document.querySelector<HTMLElement>('header');
      if (header) scopeTargets.push({ scope: 'header', root: header, locationPrefix: 'Header' });

      const sidebar = document.querySelector<HTMLElement>('aside.panel-activity, aside');
      if (sidebar) scopeTargets.push({ scope: 'sidebar', root: sidebar, locationPrefix: 'Sidebar' });

      const panes = getLiveWorkspacePanes();
      const scannedTileIds = new Set<string>();
      for (const p of panes) {
        for (const t of p.tiles) {
          if (t !== p.activeTile && args.include_background === false) continue;
          scannedTileIds.add(t);
          const el = findTileDomElement(t, p.paneId) || (await requestSilentTileMount(t, p.paneId, 120));
          if (el) scopeTargets.push({ scope: `${p.paneId}:${t}`, root: el, tileId: t, paneId: p.paneId });
        }
      }

      // When querying and background discovery isn't disabled, also probe unmounted catalog tiles matching query
      if (query && args.include_background !== false) {
        const catTiles = searchCatalogEntries(query, 'workspace_panes').slice(0, 3);
        for (const { entry } of catTiles) {
          const tid = entry.tileId as TileId | undefined;
          if (!tid || scannedTileIds.has(tid)) continue;
          scannedTileIds.add(tid);
          const el = findTileDomElement(tid) || (await requestSilentTileMount(tid, undefined, 100));
          if (el) scopeTargets.push({ scope: `tile:${tid}`, root: el, tileId: tid });
        }
      }

      if (scopeTargets.length === 0) {
        scopeTargets.push({ scope: 'workspace', root: document.body });
      }
    } else {
      const resolved = await resolveScopeRoot('active');
      scopeTargets.push({
        scope: resolved.label,
        root: resolved.root,
        tileId: resolved.tileId,
        paneId: resolved.paneId,
        locationPrefix: resolved.locationPrefix,
      });
    }

    const allControls: IndexedElementEntry[] = [];
    for (const target of scopeTargets) {
      if (!target.root) continue;
      const found = collectInteractiveControls(target.root, {
        tileId: target.tileId,
        paneId: target.paneId,
        locationPrefix: target.locationPrefix,
        query,
        limit: Math.max(4, limit - allControls.length),
      });
      allControls.push(...found);
      if (allControls.length >= limit) break;
    }

    if (allControls.length > 0 || category === 'live_dom' || args.scope) {
      const scopeLabel = args.scope || (args.include_background || query ? 'all-surfaces' : 'active');
      lines.push(`LIVE_UI (${scopeLabel}):`);
      lines.push(
        formatControlsCompact(allControls, {
          includeBounds: Boolean(args.include_bounds),
          includeLocations: Boolean(includeLocations),
          includeActions: Boolean(includeActions),
        })
      );
    }

    if (args.include_scrollables) {
      const scrollLines: string[] = [];
      for (const target of scopeTargets) {
        if (!target.root) continue;
        const candidates = [target.root, ...Array.from(target.root.querySelectorAll<HTMLElement>('*'))];
        for (const el of candidates) {
          if (scrollLines.length >= 10) break;
          if (el.scrollHeight > el.clientHeight + 4 || el.scrollWidth > el.clientWidth + 4) {
            const idTag = el.id ? `#${el.id}` : el.getAttribute('data-tile-id') ? `[data-tile-id="${el.getAttribute('data-tile-id')}"]` : el.tagName.toLowerCase();
            scrollLines.push(`- ${idTag} y=${Math.round(el.scrollTop)}/${Math.max(0, Math.round(el.scrollHeight - el.clientHeight))} x=${Math.round(el.scrollLeft)}/${Math.max(0, Math.round(el.scrollWidth - el.clientWidth))}`);
          }
        }
      }
      if (scrollLines.length > 0) {
        lines.push(`SCROLLABLES:\n${scrollLines.join('\n')}`);
      }
    }
  }

  // 2. Catalog Matches (skip generic catalog dump when inspecting a specific live scope without a query)
  const shouldIncludeCatalog =
    category !== 'live_dom' && (!args.scope || query.length > 0 || category !== 'all');
  if (shouldIncludeCatalog) {
    const matched = searchCatalogEntries(query, category).slice(0, limit);
    if (matched.length > 0) {
      lines.push(`TARGETS (${matched.length}/${UI_NAV_CATALOG.length}):`);
      for (const { entry } of matched) {
        const actSuffix = includeActions ? ` ACT=${JSON.stringify(buildCatalogEntryAction(entry))}` : '';
        lines.push(`- ${entry.id} (${entry.kind}) "${entry.label}" @ ${entry.path}${actSuffix}`);
      }
    }
  }

  return lines.join('\n');
}

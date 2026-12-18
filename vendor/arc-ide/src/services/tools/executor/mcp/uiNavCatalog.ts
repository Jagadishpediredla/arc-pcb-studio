/**
 * uiNavCatalog.ts — Canonical Catalog of Arc IDE Surfaces, Tiles, Modals, Settings & Commands
 *
 * Provides static surface metadata + fast fuzzy intent matching so `search_ui` and `ui_action`
 * work consistently across both live DOM inspection and headless/unmounted workspace surfaces.
 */

import { UI_NAV_CATALOG_DATA } from './uiNavCatalogData';

export type UiCategory =
  | 'workspace_panes'
  | 'subcomponents'
  | 'modals'
  | 'settings'
  | 'chat_controls';

export interface UiNavEntry {
  id: string;
  label: string;
  category: UiCategory;
  kind: 'tile' | 'subcomponent' | 'modal' | 'settings_tab' | 'view' | 'command' | 'control';
  tileId?: string;
  viewId?: string;
  subComponentId?: string;
  modalId?: string;
  settingsCategory?: string;
  terminalTab?: 'serial' | 'plotter' | 'automations' | 'output' | 'terminal' | 'problems';
  aliases: string[];
  description: string;
  path: string;
  selectorHint?: string;
}

export const UI_NAV_CATALOG: UiNavEntry[] = UI_NAV_CATALOG_DATA;

export function resolveCatalogEntry(queryOrId: string): UiNavEntry | null {
  const clean = String(queryOrId || '').trim().toLowerCase();
  if (!clean) return null;

  const exactId = UI_NAV_CATALOG.find((e) => e.id.toLowerCase() === clean);
  if (exactId) return exactId;

  const exactAlias = UI_NAV_CATALOG.find((e) =>
    e.aliases.some((a) => a.toLowerCase() === clean)
  );
  if (exactAlias) return exactAlias;

  const fuzzy = UI_NAV_CATALOG.find(
    (e) =>
      e.label.toLowerCase().includes(clean) ||
      e.aliases.some((a) => a.toLowerCase().includes(clean) || clean.includes(a.toLowerCase()))
  );
  return fuzzy || null;
}

export function searchCatalogEntries(
  query: string,
  category?: string
): Array<{ entry: UiNavEntry; score: number }> {
  const cleanQ = String(query || '').trim().toLowerCase();
  const terms = cleanQ.split(/\s+/).filter(Boolean);
  const cat = String(category || 'all').trim().toLowerCase();

  const pool =
    cat && cat !== 'all'
      ? UI_NAV_CATALOG.filter((e) => e.category.toLowerCase() === cat)
      : UI_NAV_CATALOG;

  if (terms.length === 0) {
    return pool.map((entry, i) => ({ entry, score: 100 - i }));
  }

  const scored: Array<{ entry: UiNavEntry; score: number }> = [];
  for (const entry of pool) {
    let score = 0;
    const idLow = entry.id.toLowerCase();
    const labelLow = entry.label.toLowerCase();
    const descLow = entry.description.toLowerCase();
    const aliasText = entry.aliases.join(' ').toLowerCase();

    if (idLow === cleanQ || entry.aliases.some((a) => a.toLowerCase() === cleanQ)) {
      score += 100;
    }
    for (const t of terms) {
      if (idLow.includes(t)) score += 30;
      if (labelLow.includes(t)) score += 25;
      if (aliasText.includes(t)) score += 20;
      if (descLow.includes(t)) score += 8;
    }
    if (score > 0) scored.push({ entry, score });
  }

  scored.sort((a, b) => b.score - a.score || a.entry.id.localeCompare(b.entry.id));
  return scored;
}

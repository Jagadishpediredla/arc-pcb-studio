/**
 * uiNavRuntimeBridge.ts — Live Workspace Layout & Silent Background Tile Bridge
 *
 * Connects the React TiledWorkspace / PaneContainer tree to `arc-ui-navigation` MCP tools
 * so AI tools can:
 *   1. Inspect all live panes (including newly split/created panes and tiles) in real time
 *   2. Mount unmounted/background tiles invisibly in the DOM without disturbing the user's visible tab
 *   3. Dispatch deterministic tile/pane/split operations directly into the tiling state
 */

import type { AgentLayoutNode, AgentPaneNode, TileId } from '../../../../types/core';

export function safeCssEscape(val: string): string {
  if (typeof globalThis !== 'undefined' && typeof (globalThis as any).CSS?.escape === 'function') {
    return (globalThis as any).CSS.escape(val);
  }
  return String(val).replace(/([^a-zA-Z0-9_-])/g, '\\$1');
}

export interface LivePaneSummary {
  paneId: string;
  tiles: TileId[];
  activeTile: TileId;
}

export interface ArcUiBridgeApi {
  getLayout: () => AgentLayoutNode | null;
  getPanes: () => LivePaneSummary[];
  setActiveTile: (paneId: string, tileId: TileId) => void;
  addTileToPane: (paneId: string, tileId: TileId) => void;
  addTileToFirstPane: (tileId: TileId) => void;
  removeTileFromPane: (paneId: string, tileId: TileId) => void;
  splitPane?: (paneId: string, newTileId: TileId, direction: 'horizontal' | 'vertical') => void;
  setTerminalTab?: (tab: string) => void;
  ensureTileMountedSilently: (tileId: TileId, paneId?: string) => Promise<HTMLElement | null>;
}

const OFF_SCREEN_EVENT = 'arc-ui-bridge-mount-tile';
const OFF_SCREEN_HOST_ID = 'arc-ui-nav-offscreen-host';

export function flattenLayoutPanes(node: AgentLayoutNode | null | undefined): LivePaneSummary[] {
  if (!node) return [];
  if (node.type === 'pane') {
    return [
      {
        paneId: node.id,
        tiles: [...(node.tiles || [])],
        activeTile: node.activeTile,
      },
    ];
  }
  return [...flattenLayoutPanes(node.first), ...flattenLayoutPanes(node.second)];
}

export function getArcUiBridge(): ArcUiBridgeApi | null {
  if (typeof window === 'undefined') return null;
  return (window as any).__arcUiBridge__ || null;
}

export function registerArcUiBridge(api: ArcUiBridgeApi | null): void {
  if (typeof window === 'undefined') return;
  if (!api) {
    delete (window as any).__arcUiBridge__;
    return;
  }
  (window as any).__arcUiBridge__ = api;
}

/**
 * Reads all live panes directly from the registered bridge, or falls back to scanning
 * mounted `[data-pane-id]` elements in the DOM (so it even works if only PaneContainers exist).
 */
export function getLiveWorkspacePanes(): LivePaneSummary[] {
  const bridge = getArcUiBridge();
  if (bridge) {
    const panes = bridge.getPanes();
    if (Array.isArray(panes) && panes.length > 0) return panes;
  }

  if (typeof document === 'undefined') return [];
  const paneEls = Array.from(document.querySelectorAll<HTMLElement>('[data-pane-id]'));
  const summaries: LivePaneSummary[] = [];
  for (const el of paneEls) {
    const paneId = el.getAttribute('data-pane-id') || 'root';
    const tileEls = Array.from(el.querySelectorAll<HTMLElement>('[data-tile-id]'));
    const tiles = tileEls
      .map((t) => t.getAttribute('data-tile-id') as TileId)
      .filter(Boolean);
    const visibleTileEl = tileEls.find((t) => {
      const disp = t.style.display;
      return disp !== 'none';
    });
    const activeTile =
      (visibleTileEl?.getAttribute('data-tile-id') as TileId) ||
      tiles[0] ||
      'code';
    summaries.push({ paneId, tiles, activeTile });
  }
  return summaries;
}

/**
 * Finds the DOM element for a specific tile (inside a given pane if provided),
 * or any open `[data-tile-id]` anywhere in the DOM (including background display:none ones).
 */
export function findTileDomElement(tileId: string, paneId?: string): HTMLElement | null {
  if (typeof document === 'undefined' || !tileId) return null;
  if (paneId) {
    const pane = document.querySelector<HTMLElement>(`[data-pane-id="${safeCssEscape(paneId)}"]`);
    return pane?.querySelector<HTMLElement>(`[data-tile-id="${safeCssEscape(tileId)}"]`) || null;
  }
  const direct = document.querySelector<HTMLElement>(`[data-tile-id="${safeCssEscape(tileId)}"]`);
  if (direct) return direct;

  const offscreenHost = document.getElementById(OFF_SCREEN_HOST_ID);
  if (offscreenHost) {
    const inOffscreen = offscreenHost.querySelector<HTMLElement>(`[data-tile-id="${safeCssEscape(tileId)}"]`);
    if (inOffscreen) return inOffscreen;
  }
  return null;
}

/**
 * Silently requests that a pane or the workspace offscreen host mounts `tileId` in the DOM
 * WITHOUT changing the user's visible `activeTile`, Command Panel open state, or focus.
 */
export async function requestSilentTileMount(
  tileId: TileId,
  paneId?: string,
  timeoutMs = 350
): Promise<HTMLElement | null> {
  if (typeof window === 'undefined' || typeof document === 'undefined') return null;

  const isSuspensePending = (el: HTMLElement | null) =>
    Boolean(el && /^Loading\s+[A-Za-z0-9\s]+\.\.\.$/i.test((el.textContent || "").trim()));

  const existing = findTileDomElement(tileId, paneId);
  if (existing && !isSuspensePending(existing)) return existing;

  const bridge = getArcUiBridge();
  if (bridge?.ensureTileMountedSilently) {
    const res = await bridge.ensureTileMountedSilently(tileId, paneId);
    if (res && !isSuspensePending(res)) return res;
  }

  // Ask mounted PaneContainers (which already list the tile but haven't clicked it yet)
  // to add it to `mountedTiles` silently while keeping `display: none`.
  window.dispatchEvent(
    new CustomEvent(OFF_SCREEN_EVENT, {
      detail: { tileId, paneId, offscreen: true },
    })
  );

  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const found = findTileDomElement(tileId, paneId);
    if (found) {
      const txt = (found.textContent || "").trim();
      const isSuspenseLoading = /^Loading\s+[A-Za-z0-9\s]+\.\.\.$/i.test(txt);
      if (!isSuspenseLoading) return found;
    }
    await new Promise((r) => setTimeout(r, 25));
  }
  return findTileDomElement(tileId, paneId);
}

export function getOffscreenMountEventName(): string {
  return OFF_SCREEN_EVENT;
}

export function getOffscreenHostElementId(): string {
  return OFF_SCREEN_HOST_ID;
}

/**
 * Builds a compact 1-line summary of workspace layout for token-efficient AI inspection.
 */
export function formatCompactWorkspaceState(): string {
  if (typeof window === 'undefined') return '[headless]';
  const w = window as any;
  const mode = w.__arcMode__ || 'agent';
  const cpOpen = Boolean(w.__arcCommandPanelOpen__ ?? true);
  const panes = getLiveWorkspacePanes();
  const paneDesc =
    panes.length > 0
      ? panes
          .map(
            (p) =>
              `${p.paneId}{${p.tiles
                .map((t) => (t === p.activeTile ? `${t}*` : t))
                .join(',')}}`
          )
          .join(' | ')
      : `active=${w.__arcActiveTile__ || 'code'}`;

  const activeFile = w.__arcActiveFile__ ? String(w.__arcActiveFile__).split(/[\\/]/).pop() : '';
  const selectedCtrl = w.__arcSelectedControlPanel__ || '';
  const parts = [`mode=${mode}`, `cp=${cpOpen ? 'open' : 'closed'}`, `panes=[${paneDesc}]`];
  if (activeFile) parts.push(`file=${activeFile}`);
  if (selectedCtrl) parts.push(`ctrl=${selectedCtrl}`);
  return parts.join(' ');
}

export type { AgentPaneNode };

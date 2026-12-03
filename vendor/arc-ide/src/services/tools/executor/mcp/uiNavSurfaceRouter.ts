/**
 * uiNavSurfaceRouter.ts — Surface Navigation Dispatcher & Low-Level DOM Input Primitives
 *
 * Routes high-level navigation steps (open_file + line, close_tile, split_pane,
 * settings tabs, modals, workspace tiles, ECAD/Terminal sub-tabs) and provides
 * React-compatible DOM input/click primitives.
 */

import { TileId } from '../../../../types/core';
import { resolveCatalogEntry } from './uiNavCatalog';
import { collectInteractiveControls } from './uiNavInspector';
import {
  getArcUiBridge,
  requestSilentTileMount,
} from './uiNavRuntimeBridge';
import type { PointerButton, PointerModifiers } from './uiNavPointer';

export interface UiActionStep {
  action?: string;
  target?: string;
  ref?: string;
  selector?: string;
  label?: string;
  location?: string;
  sub_component?: string;
  value?: any;
  panel?: string;
  tab?: string;
  pane_id?: string;
  open_file?: string;
  line?: number;
  highlight?: boolean;
  direction?: 'horizontal' | 'vertical' | 'up' | 'down' | 'left' | 'right' | 'top' | 'bottom' | string;
  wait_ms?: number;
  timeout_ms?: number;
  silent?: boolean;
  x?: number;
  y?: number;
  to_x?: number;
  to_y?: number;
  dx?: number;
  dy?: number;
  normalized?: boolean;
  to_ref?: string;
  to_selector?: string;
  button?: PointerButton;
  modifiers?: PointerModifiers;
  amount?: number;
  zoom?: number;
  steps_count?: number;
}

export function setNativeInputValue(el: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  const proto =
    el instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
  const descriptor = Object.getOwnPropertyDescriptor(proto, 'value');
  if (descriptor?.set) {
    descriptor.set.call(el, value);
  } else {
    el.value = value;
  }
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
}

export function dispatchClickSequence(el: HTMLElement): void {
  try {
    el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true }));
  } catch {}
  el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
  el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true }));
  el.click();
}

export function findElementByLabelInDoc(
  labelOrText: string,
  root: HTMLElement | Document = document
): HTMLElement | null {
  if (typeof document === 'undefined' || !labelOrText) return null;
  const clean = labelOrText.trim().toLowerCase();
  const controls = collectInteractiveControls(
    root instanceof Document ? root.body : root,
    { query: clean, limit: 20 }
  );
  if (controls.length === 0) return null;
  const exact = controls.find((c) => c.label.toLowerCase() === clean);
  const picked = exact || controls[0]!;
  return picked.elRef.deref() || null;
}

const KNOWN_TILES = new Set([
  'code', 'terminal', 'tasks', 'command-center', 'hardware', 'source-control',
  'circuit', 'control', 'knowledge', 'office', 'extensions', 'search', 'debugger', 'tools', 'mcad',
]);

export function navigateToTargetSurface(step: UiActionStep): { ok: boolean; msg: string; scope?: string } {
  const targetRaw = String(step.target || '').trim();
  const cleanTarget = targetRaw.toLowerCase();
  const silent = Boolean(step.silent);
  const bridge = getArcUiBridge();
  const entry = resolveCatalogEntry(targetRaw);
  const paneId = step.pane_id;
  const sub = step.sub_component?.toLowerCase();
  const notes: string[] = [];
  let resolvedScope: string | undefined;

  if (step.open_file && typeof window !== 'undefined') {
    const fileDetail = {
      path: step.open_file,
      line: typeof step.line === 'number' ? step.line : (Number(step.value) || undefined),
    };
    window.dispatchEvent(new CustomEvent('app-action-open_file', { detail: fileDetail }));
    notes.push(`opened file=${step.open_file}${fileDetail.line ? `:${fileDetail.line}` : ''}`);
    resolvedScope = 'tile:code';
    if (!targetRaw && !sub && !step.panel && !step.tab) {
      return { ok: true, msg: notes.join(' '), scope: resolvedScope };
    }
  }

  if (step.action === 'close_tile' && (entry?.tileId || cleanTarget)) {
    const tid = (entry?.tileId || cleanTarget) as TileId;
    const pane = bridge?.getPanes().find(p => (!paneId || p.paneId === paneId) && p.tiles.includes(tid));
    if (!bridge || !pane) return { ok: false, msg: `Tile ${tid} is not open in the requested pane.` };
    bridge.removeTileFromPane(pane.paneId, tid);
    return { ok: true, msg: `closed tile=${tid} pane=${pane.paneId}` };
  }

  if (step.action === 'split_pane' && bridge?.splitPane) {
    const tid = (entry?.tileId || cleanTarget || 'terminal') as TileId;
    const panes = bridge.getPanes();
    const hostPane = paneId || panes[0]?.paneId || 'root';
    bridge.splitPane(hostPane, tid, step.direction === 'horizontal' ? 'horizontal' : 'vertical');
    return { ok: true, msg: `split pane=${hostPane} tile=${tid}` };
  }

  if (entry?.kind === 'settings_tab' || cleanTarget === 'settings' || cleanTarget.startsWith('settings-')) {
    const cat =
      entry?.settingsCategory ||
      (cleanTarget.startsWith('settings-') ? cleanTarget.slice(9) : step.tab || 'profile');
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('app-open-settings'));
      setTimeout(() => {
        window.dispatchEvent(new CustomEvent('app-settings-navigate', { detail: { category: cat } }));
      }, 40);
    }
    return { ok: true, msg: [...notes, `opened settings(${cat})`].join(' '), scope: 'modal' };
  }

  if (entry?.kind === 'modal') {
    if (typeof window !== 'undefined') {
      switch (entry.modalId) {
        case 'board_manager':
          window.dispatchEvent(new CustomEvent('app-open-board-selector'));
          break;
        case 'command_palette':
          window.dispatchEvent(new CustomEvent('app-open-cmd-palette'));
          break;
        case 'new_project':
          window.dispatchEvent(new CustomEvent('app-new-project'));
          break;
        case 'import_project':
          window.dispatchEvent(new CustomEvent('app-import-project'));
          break;
        case 'shortcuts':
          window.dispatchEvent(new CustomEvent('app-open-shortcuts'));
          break;
        case 'memory_vault':
          window.dispatchEvent(
            new CustomEvent('app-ui-navigate', {
              detail: { view: 'knowledge', modal: 'memory_vault', tab: step.tab || sub || 'memories' },
            })
          );
          break;
      }
    }
    return { ok: true, msg: [...notes, `opened modal(${entry.modalId})`].join(' '), scope: 'modal' };
  }

  const tileId = (entry?.tileId || (KNOWN_TILES.has(cleanTarget) ? cleanTarget : undefined)) as TileId | undefined;
  if (tileId) {
    if (silent) {
      void requestSilentTileMount(tileId, paneId);
    } else if (typeof window !== 'undefined') {
      if (paneId && bridge) {
        bridge.addTileToPane(paneId, tileId);
        bridge.setActiveTile(paneId, tileId);
      } else {
        window.dispatchEvent(new CustomEvent('arc-open-tile', { detail: { tileId } }));
      }
      window.dispatchEvent(new CustomEvent('arc-auto-open-command-panel'));
    }

    if (typeof window !== 'undefined') {
      const terminalTab = entry?.terminalTab || (tileId === 'terminal' ? (step.tab as any) : undefined);
      if (terminalTab) {
        bridge?.setTerminalTab?.(terminalTab);
        if (!silent) {
          window.dispatchEvent(new CustomEvent('arc-open-terminal', { detail: { tab: terminalTab } }));
        }
      }
      if (tileId === 'control' && step.panel) {
        window.dispatchEvent(
          new CustomEvent('arc-select-control-panel', { detail: { panel: step.panel } })
        );
      }
      if (tileId === 'circuit' && (sub || step.tab)) {
        const ecadTab = (sub || step.tab || '').replace(/^ecad_/, '');
        if (['schematic', 'pcb_2d', 'pcb_3d'].includes(ecadTab)) {
          window.dispatchEvent(new CustomEvent('arc-ecad-switch-tab', { detail: { tab: ecadTab } }));
        }
      }
    }

    notes.push(`${silent ? 'mounted-silent' : 'navigated'} tile=${tileId}`);
    return { ok: true, msg: notes.join(' '), scope: `tile:${tileId}` };
  }

  if (entry?.kind === 'control' && typeof window !== 'undefined') {
    if (entry.id === 'command_panel_toggle') {
      window.dispatchEvent(new CustomEvent('arc-toggle-command-panel'));
      return { ok: true, msg: 'toggled command panel' };
    }
    if (entry.id === 'chat_toggle') {
      window.dispatchEvent(new CustomEvent('arc-toggle-chat'));
      return { ok: true, msg: 'toggled chat panel' };
    }
  }

  if (entry?.viewId && typeof window !== 'undefined' && !silent) {
    window.dispatchEvent(new CustomEvent('app-ui-navigate', { detail: { view: entry.viewId } }));
    return { ok: true, msg: [...notes, `navigated view=${entry.viewId}`].join(' ') };
  }

  if (notes.length > 0) {
    return { ok: true, msg: notes.join(' '), scope: resolvedScope };
  }
  return { ok: false, msg: `unresolved navigation target "${targetRaw}"` };
}

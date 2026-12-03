/**
 * uiNavDomScanner.ts — Deep Live DOM Control Scanner, Ref Cache & Location Breadcrumbs
 *
 * Scans live DOM containers, Header/Sidebar/Dock chrome, modals, background tiles,
 * and same-origin iframes. Computes human-readable UI location breadcrumbs and
 * ready-to-execute `arcAction` parameter payloads for every discovered control.
 */

import { UI_NAV_CATALOG } from './uiNavCatalog';
import { safeCssEscape } from './uiNavRuntimeBridge';

export interface ControlArcAction {
  target?: string;
  tileId?: string;
  pane_id?: string;
  tab?: string;
  panel?: string;
  open_file?: string;
  selector: string;
  label: string;
  location: string;
  ref: string;
  action: 'click' | 'fill' | 'select' | 'toggle' | 'focus';
}

export interface IndexedElementEntry {
  ref: string;
  elRef: WeakRef<HTMLElement>;
  role: string;
  label: string;
  selector: string;
  location: string;
  arcAction: ControlArcAction;
  tileId?: string;
  paneId?: string;
  stateTag?: string;
  valuePreview?: string;
  bounds?: [number, number, number, number];
}

const MAX_REF_CACHE = 450;
let refCounter = 0;
const refMap = new Map<string, IndexedElementEntry>();

export function clearUiRefs(): void {
  refMap.clear();
  refCounter = 0;
}

export function getIndexedRefEntry(ref: string): IndexedElementEntry | null {
  const key = ref.startsWith('@') ? ref : `@${ref}`;
  return refMap.get(key) || null;
}

function assignRef(
  el: HTMLElement,
  meta: Omit<IndexedElementEntry, 'ref' | 'elRef' | 'arcAction'>,
  partialAction: Omit<ControlArcAction, 'ref'>
): string {
  for (const [existingRef, entry] of refMap.entries()) {
    if (entry.elRef.deref() === el && el.isConnected) {
      entry.label = meta.label;
      entry.location = meta.location;
      entry.stateTag = meta.stateTag;
      entry.valuePreview = meta.valuePreview;
      entry.arcAction = { ...partialAction, ref: existingRef };
      return existingRef;
    }
  }

  refCounter += 1;
  if (refMap.size >= MAX_REF_CACHE) {
    const oldestKey = refMap.keys().next().value;
    if (oldestKey) refMap.delete(oldestKey);
  }
  const ref = `@e${refCounter}`;
  refMap.set(ref, {
    ref,
    elRef: new WeakRef(el),
    ...meta,
    arcAction: { ...partialAction, ref },
  });
  return ref;
}

export function queryDeepSelector(
  selector: string,
  root: Document | HTMLElement = document
): HTMLElement | null {
  if (!selector || typeof document === 'undefined') return null;

  if (selector.includes('>>>')) {
    const [frameSel, ...rest] = selector.split('>>>').map((s) => s.trim());
    const frame = root.querySelector(frameSel) as HTMLIFrameElement | null;
    try {
      if (frame?.contentDocument) {
        return queryDeepSelector(rest.join(' >>> '), frame.contentDocument);
      }
    } catch {
      return null;
    }
    return null;
  }

  try {
    const direct = root.querySelector<HTMLElement>(selector);
    if (direct) return direct;
  } catch {
    return null;
  }

  const frames = Array.from(root.querySelectorAll('iframe'));
  for (const frame of frames) {
    try {
      if (frame.contentDocument) {
        const hit = frame.contentDocument.querySelector<HTMLElement>(selector);
        if (hit) return hit;
      }
    } catch {}
  }
  return null;
}

export function resolveElementByRefOrSelector(
  refOrSelector: string,
  root?: Document | HTMLElement
): HTMLElement | null {
  if (typeof document === 'undefined' || !refOrSelector) return null;
  const trimmed = refOrSelector.trim();

  if (/^@?e\d+$/i.test(trimmed)) {
    const live = getIndexedRefEntry(trimmed.toLowerCase())?.elRef.deref();
    return live?.isConnected && (!root || root.contains(live)) ? live : null;
  }

  return queryDeepSelector(trimmed, root || document);
}

export function buildFallbackSelector(el: HTMLElement): string {
  if (el.id) return `#${safeCssEscape(el.id)}`;
  const testId = el.getAttribute('data-testid') || el.getAttribute('data-nav-id');
  if (testId) return `[data-testid="${safeCssEscape(testId)}"], [data-nav-id="${safeCssEscape(testId)}"]`;
  const aria = el.getAttribute('aria-label');
  if (aria) return `${el.tagName.toLowerCase()}[aria-label="${safeCssEscape(aria)}"]`;
  const tooltip = el.getAttribute('data-tooltip') || el.getAttribute('data-tooltip-below') || el.getAttribute('data-tooltip-right');
  if (tooltip) return `${el.tagName.toLowerCase()}[data-tooltip="${safeCssEscape(tooltip)}"]`;
  const title = el.getAttribute('title');
  if (title) return `${el.tagName.toLowerCase()}[title="${safeCssEscape(title)}"]`;
  const name = el.getAttribute('name');
  if (name) return `${el.tagName.toLowerCase()}[name="${safeCssEscape(name)}"]`;
  return el.tagName.toLowerCase();
}

export function getElementLabel(el: HTMLElement): string {
  const aria = el.getAttribute('aria-label');
  if (aria?.trim()) return aria.trim().slice(0, 56);
  const tooltip =
    el.getAttribute('data-tooltip') ||
    el.getAttribute('data-tooltip-below') ||
    el.getAttribute('data-tooltip-right') ||
    el.getAttribute('title');
  if (tooltip?.trim()) return tooltip.trim().slice(0, 56);

  const placeholder = el.getAttribute('placeholder');
  if (placeholder?.trim()) return placeholder.trim().slice(0, 56);

  const name = el.getAttribute('name');
  if (name?.trim() && (el.tagName === 'INPUT' || el.tagName === 'SELECT' || el.tagName === 'TEXTAREA')) {
    return name.trim().slice(0, 56);
  }

  if (el.id && el.ownerDocument) {
    const lbl = el.ownerDocument.querySelector(`label[for="${safeCssEscape(el.id)}"]`);
    if (lbl?.textContent?.trim()) return lbl.textContent.trim().slice(0, 56);
  }

  const clone = el.cloneNode(true) as HTMLElement;
  clone.querySelectorAll('.material-symbols-outlined').forEach((n) => n.remove());
  const cleanText = (clone.textContent || el.textContent || '').replace(/\s+/g, ' ').trim();
  return cleanText.slice(0, 56);
}

export function getCompactRole(el: HTMLElement): string {
  const role = el.getAttribute('role')?.toLowerCase();
  if (role) return role;
  const tag = el.tagName.toLowerCase();
  if (tag === 'button') return 'btn';
  if (tag === 'a') return 'link';
  if (tag === 'select') return 'select';
  if (tag === 'textarea') return 'textarea';
  if (tag === 'input') {
    const type = (el as HTMLInputElement).type || 'text';
    if (type === 'range') return 'slider';
    if (type === 'checkbox') return 'checkbox';
    if (type === 'radio') return 'radio';
    return `input:${type}`;
  }
  if (el.isContentEditable) return 'editor';
  return tag;
}

function isHiddenInsideScope(el: HTMLElement, scopeRoot: HTMLElement): boolean {
  let cur: HTMLElement | null = el;
  while (cur && cur !== scopeRoot && cur !== scopeRoot.parentElement) {
    const isTileOrOffscreenHost =
      cur.hasAttribute('data-tile-id') ||
      cur.hasAttribute('data-ecad-tab') ||
      cur.id === 'arc-ui-nav-offscreen-host';
    if (!isTileOrOffscreenHost) {
      if (cur.hasAttribute('hidden') || cur.getAttribute('aria-hidden') === 'true') {
        return true;
      }
      if (cur.classList?.contains('hidden')) return true;
      if (cur.style?.display === 'none' || cur.style?.visibility === 'hidden') return true;
    }
    cur = cur.parentElement;
  }
  return false;
}

export function computeElementLocation(
  el: HTMLElement,
  opts: { tileId?: string; paneId?: string; locationPrefix?: string; frameLabel?: string } = {}
): { location: string; ecadTab?: string; panelName?: string; openFile?: string } {
  const parts: string[] = [];
  const navLoc = el.closest?.('[data-nav-location]')?.getAttribute('data-nav-location');
  if (navLoc) {
    parts.push(navLoc);
  } else {
    const modalEl = el.closest?.('[role="dialog"], [aria-modal="true"]');
    if (modalEl) {
      const heading = modalEl.querySelector('h1, h2, h3, [data-modal-title]')?.textContent?.trim();
      parts.push(heading ? `Modal(${heading.slice(0, 32)})` : 'Modal');
    } else if (opts.tileId) {
      const cat = UI_NAV_CATALOG.find((c) => c.tileId === opts.tileId && c.kind === 'tile');
      parts.push(cat?.path || `CommandPanel > ${opts.tileId}`);
    } else if (opts.locationPrefix) {
      parts.push(opts.locationPrefix);
    } else if (el.closest?.('header')) {
      parts.push('Header');
    } else if (el.closest?.('aside')) {
      parts.push(el.closest('.panel-activity') ? 'Sidebar > Activity' : 'Sidebar');
    } else if (el.closest?.('nav')) {
      parts.push('NavigationDock');
    } else {
      parts.push('Workspace');
    }
  }

  const ecadTab = el.closest?.('[data-ecad-tab]')?.getAttribute('data-ecad-tab') || undefined;
  if (ecadTab) {
    const tabNames: Record<string, string> = { schematic: 'Schematic', pcb_2d: 'PCB 2D', pcb_3d: 'PCB 3D' };
    parts.push(tabNames[ecadTab] || ecadTab);
  }

  const sectionAttr = el.closest?.('[data-section]')?.getAttribute('data-section');
  if (sectionAttr) parts.push(sectionAttr);

  const w = typeof window !== 'undefined' ? (window as any) : null;
  const panelName = opts.tileId === 'control' && w?.__arcSelectedControlPanel__ ? String(w.__arcSelectedControlPanel__) : undefined;
  if (panelName) parts.push(panelName);
  if (opts.frameLabel) parts.push(`iframe:${opts.frameLabel}`);

  const openFile = opts.tileId === 'code' && w?.__arcActiveFile__ ? String(w.__arcActiveFile__) : undefined;
  return {
    location: parts.filter(Boolean).join(' > '),
    ecadTab,
    panelName,
    openFile,
  };
}

function inferActionVerb(role: string): ControlArcAction['action'] {
  if (role === 'select') return 'select';
  if (role === 'checkbox' || role === 'radio' || role === 'switch') return 'toggle';
  if (role.startsWith('input') || role === 'textarea' || role === 'slider' || role === 'editor') return 'fill';
  return 'click';
}

const INTERACTIVE_SELECTOR = [
  'button',
  'a[href]',
  'input',
  'textarea',
  'select',
  '[role="button"]',
  '[role="tab"]',
  '[role="switch"]',
  '[role="checkbox"]',
  '[role="radio"]',
  '[role="slider"]',
  '[role="menuitem"]',
  '[role="option"]',
  '[contenteditable="true"]',
  '[data-nav-id]',
  '[tabindex]:not([tabindex="-1"])',
].join(',');

export function collectInteractiveControls(
  scopeRoot: HTMLElement,
  opts: { tileId?: string; paneId?: string; locationPrefix?: string; query?: string; limit?: number } = {}
): IndexedElementEntry[] {
  const limit = Math.max(1, Math.min(80, opts.limit ?? 25));
  const cleanQuery = (opts.query || '').trim().toLowerCase();
  const results: IndexedElementEntry[] = [];
  const seen = new Set<HTMLElement>();

  const scanRoot = (root: HTMLElement | Document, framePrefix = '', frameLabel = '') => {
    const nodes = Array.from(root.querySelectorAll<HTMLElement>(INTERACTIVE_SELECTOR));
    for (const el of nodes) {
      if (results.length >= limit) break;
      if (seen.has(el) || isHiddenInsideScope(el, scopeRoot)) continue;
      seen.add(el);

      const label = getElementLabel(el);
      const role = getCompactRole(el);
      const baseSel = buildFallbackSelector(el);
      const selector = framePrefix ? `${framePrefix} >>> ${baseSel}` : baseSel;

      let valuePreview: string | undefined;
      let stateTag: string | undefined;

      if (el.tagName === 'INPUT') {
        const inp = el as HTMLInputElement;
        if (inp.type === 'checkbox' || inp.type === 'radio') {
          stateTag = inp.checked ? 'checked' : undefined;
        } else if (inp.value) {
          valuePreview = inp.value.slice(0, 32);
        }
      } else if (el.tagName === 'TEXTAREA') {
        const ta = el as HTMLTextAreaElement;
        if (ta.value) valuePreview = ta.value.slice(0, 32);
      } else if (el.tagName === 'SELECT') {
        const sel = el as HTMLSelectElement;
        valuePreview = sel.options[sel.selectedIndex]?.text || sel.value;
      }

      if (el.getAttribute('aria-selected') === 'true' || el.getAttribute('aria-checked') === 'true') {
        stateTag = 'active';
      }
      if ((el as HTMLButtonElement).disabled || el.getAttribute('aria-disabled') === 'true') {
        stateTag = 'disabled';
      }

      const closestTile = el.closest?.('[data-tile-id]')?.getAttribute('data-tile-id') || opts.tileId;
      const closestPane = el.closest?.('[data-pane-id]')?.getAttribute('data-pane-id') || opts.paneId;
      const locInfo = computeElementLocation(el, {
        tileId: closestTile,
        paneId: closestPane,
        locationPrefix: opts.locationPrefix,
        frameLabel: frameLabel || undefined,
      });

      if (cleanQuery) {
        const hay = `${label} ${role} ${valuePreview || ''} ${closestTile || ''} ${locInfo.location} ${el.id || ''}`.toLowerCase();
        if (!cleanQuery.split(/\s+/).every((t) => hay.includes(t))) continue;
      }

      if (!label && !valuePreview && !el.id && !el.getAttribute('aria-label')) {
        continue;
      }

      let bounds: [number, number, number, number] | undefined;
      try {
        const r = el.getBoundingClientRect();
        if (r.width > 0 || r.height > 0) {
          bounds = [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)];
        }
      } catch {}

      const partialAction: Omit<ControlArcAction, 'ref'> = {
        target: closestTile || undefined,
        tileId: closestTile || undefined,
        pane_id: closestPane || undefined,
        tab: locInfo.ecadTab,
        panel: locInfo.panelName,
        open_file: locInfo.openFile,
        selector,
        label: label || role,
        location: locInfo.location,
        action: inferActionVerb(role),
      };

      const ref = assignRef(
        el,
        {
          role,
          label: label || role,
          selector,
          location: locInfo.location,
          tileId: closestTile || undefined,
          paneId: closestPane || undefined,
          stateTag,
          valuePreview,
          bounds,
        },
        partialAction
      );

      results.push(getIndexedRefEntry(ref)!);
    }

    if (results.length < limit) {
      const frames = Array.from(root.querySelectorAll('iframe'));
      frames.forEach((frame, idx) => {
        try {
          if (frame.contentDocument?.body) {
            const subSel = frame.id ? `#${safeCssEscape(frame.id)}` : `iframe:nth-of-type(${idx + 1})`;
            const fLabel = frame.getAttribute('title') || frame.getAttribute('aria-label') || frame.id || '';
            scanRoot(frame.contentDocument.body, framePrefix ? `${framePrefix} >>> ${subSel}` : subSel, fLabel);
          }
        } catch {}
      });
    }
  };

  scanRoot(scopeRoot);
  return results;
}

export function formatControlsCompact(
  controls: IndexedElementEntry[],
  opts: { includeBounds?: boolean; includeLocations?: boolean; includeActions?: boolean } = {}
): string {
  if (controls.length === 0) return '(none)';
  return controls
    .map((c) => {
      const star = c.stateTag === 'active' || c.stateTag === 'checked' ? '*' : '';
      const dis = c.stateTag === 'disabled' ? ' [disabled]' : '';
      const val = c.valuePreview !== undefined ? ` val="${c.valuePreview}"` : '';
      const tileTag = c.tileId ? ` (${c.tileId})` : '';
      const locTag = opts.includeLocations && c.location ? ` @loc="${c.location}"` : '';
      const box = opts.includeBounds && c.bounds ? ` @${c.bounds[0]},${c.bounds[1]},${c.bounds[2]}x${c.bounds[3]}` : '';
      const actTag = opts.includeActions ? ` ACT=${JSON.stringify(c.arcAction)}` : '';
      return `${c.ref} [${c.role}${star}] "${c.label}"${val}${dis}${tileTag}${locTag}${box}${actTag}`;
    })
    .join('\n');
}

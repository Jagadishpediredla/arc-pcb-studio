/**
 * uiNavCapture.ts — Silent Headless AI Snip & Region Screenshot Engine
 *
 * Captures any workspace tile (active, background `display: none`, or unmounted),
 * split pane, modal, sidebar, CSS selector, or `@eN` element ref without:
 *   - showing any marquee / crop overlay to the user
 *   - switching visible tabs or opening popups/Command Panel
 *   - stealing focus or dispatching mention-to-ai chat events
 *
 * Returns `__arc_tool_image__` so BYOK / Cloud adapters strip base64 from text history
 * and deliver the actual image pixels natively via multimodal image parts.
 */

import { TileId } from '../../../../types/core';
import { invoke } from '@tauri-apps/api/core';
import {
  applyEcadCameraCommand,
  EcadCameraCommand,
  EcadCameraTelemetry,
  prepareEcadForCapture,
} from '../../../../components/ecad/ecadCameraBridge';
import {
  collectInteractiveControls,
  formatControlsCompact,
  findActiveModalRoot,
  resolveElementByRefOrSelector,
} from './uiNavInspector';
import {
  findTileDomElement,
  getLiveWorkspacePanes,
  requestSilentTileMount,
  safeCssEscape,
} from './uiNavRuntimeBridge';

function resolveActiveCaptureSessionId(fallback = 'spec_pico_primary'): string {
  if (typeof window === 'undefined') return fallback;
  const globalId = (window as any).__arcActiveSessionId__;
  if (typeof globalId === 'string' && globalId.trim()) return globalId.trim();
  try {
    const stored = localStorage.getItem('arc_active_session_id') || localStorage.getItem('arc-active-session-id');
    if (stored && stored.trim()) return stored.trim();
  } catch {}
  return fallback;
}

export async function persistSessionCaptureImage(
  dataUrl: string,
  nameHint: string,
  defaultSessionId = 'spec_pico_primary',
): Promise<string | null> {
  if (!dataUrl || typeof dataUrl !== 'string' || !dataUrl.startsWith('data:image/')) return null;
  if (typeof window === 'undefined' || !('__TAURI_INTERNALS__' in window)) return null;
  try {
    const mimeMatch = dataUrl.match(/^data:image\/([a-zA-Z0-9.+-]+);base64,/);
    const rawExt = (mimeMatch?.[1] || 'png').toLowerCase();
    const ext = rawExt === 'jpeg' ? 'jpg' : rawExt.replace(/[^a-z0-9]/g, '') || 'png';
    const cleanHint = (nameHint || 'capture')
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 48) || 'capture';
    const stamp = Date.now().toString(36);
    const filename = `snip_${cleanHint}_${stamp}.${ext}`;
    const sessionId = resolveActiveCaptureSessionId(defaultSessionId);
    const saved = await invoke<string>('session_save_image', {
      sessionId,
      projectRoot: null,
      filename,
      dataBase64: dataUrl,
    });
    return saved ? saved.replace(/\\/g, '/') : null;
  } catch (err) {
    console.warn('[uiNavCapture] Failed persisting capture image to session folder:', err);
    return null;
  }
}

export type SnipQuadrant =
  | 'full'
  | 'top-left'
  | 'top-right'
  | 'bottom-left'
  | 'bottom-right'
  | 'top-half'
  | 'bottom-half'
  | 'left-half'
  | 'right-half'
  | 'center';

export interface SnipRect {
  x: number;
  y: number;
  width: number;
  height: number;
  normalized?: boolean;
}

export interface SnipUiArgs {
  target?: string;
  pane_id?: string;
  ref?: string;
  selector?: string;
  file?: string;
  project_path?: string;
  ecad_tab?: 'schematic' | 'pcb_2d' | 'pcb_3d';
  part_ref?: string;
  block?: string;
  part?: string;
  part_number?: string;
  net?: string;
  camera?: EcadCameraCommand;
  angles?: EcadCameraCommand[];
  xray?: boolean;
  transparent?: boolean;
  show_parts?: boolean;
  spotlight?: boolean;
  dim_others?: boolean;
  side?: 'top' | 'bottom' | 'all';
  layers?: string[];
  layer?: string;
  isolate_layer?: string;
  layer_mode?: 'all' | 'shift' | 'separate';
  shift_index?: number;
  stack_3d?: boolean;
  surroundings?: number;
  sheet_index?: number;
  compare_mode?: '3d_pcb' | 'pcb_layers' | 'off';
  left_layer?: string;
  right_layer?: string;
  position_mm?: [number, number];
  offset_mm?: number;
  pan_mm?: [number, number];
  quadrant?: SnipQuadrant;
  rect?: SnipRect;
  padding?: number;
  format?: 'jpeg' | 'png' | 'webp';
  quality?: number;
  max_width?: number;
  background_color?: string;
  include_tree?: boolean;
}

interface SavedInlineStyle {
  display: string;
  position: string;
  left: string;
  top: string;
  width: string;
  height: string;
  opacity: string;
  pointerEvents: string;
  zIndex: string;
  visibility: string;
}

function getFallbackContainerSize(): { width: number; height: number } {
  if (typeof document !== 'undefined') {
    const panes = Array.from(document.querySelectorAll<HTMLElement>('[data-pane-id]'));
    for (const p of panes) {
      const r = p.getBoundingClientRect();
      if (r.width >= 100 && r.height >= 100) {
        return { width: Math.round(r.width), height: Math.round(r.height) };
      }
    }
  }
  return { width: 960, height: 680 };
}

function saveAndStageOffscreenIfHidden(el: HTMLElement): { restore: () => void; staged: boolean } {
  const rect = el.getBoundingClientRect();
  const hasHiddenClass = el.classList?.contains('hidden');
  const isHidden = hasHiddenClass || el.style.display === 'none' || rect.width <= 0 || rect.height <= 0;
  if (!isHidden) {
    return { staged: false, restore: () => {} };
  }

  const size = getFallbackContainerSize();
  const saved: SavedInlineStyle = {
    display: el.style.display,
    position: el.style.position,
    left: el.style.left,
    top: el.style.top,
    width: el.style.width,
    height: el.style.height,
    opacity: el.style.opacity,
    pointerEvents: el.style.pointerEvents,
    zIndex: el.style.zIndex,
    visibility: el.style.visibility,
  };

  if (hasHiddenClass) el.classList.remove('hidden');
  el.style.display = 'flex';
  el.style.position = 'fixed';
  el.style.left = '-100000px';
  el.style.top = '0px';
  el.style.width = `${size.width}px`;
  el.style.height = `${size.height}px`;
  el.style.opacity = '1';
  el.style.visibility = 'visible';
  el.style.pointerEvents = 'none';
  el.style.zIndex = '-9999';

  return {
    staged: true,
    restore: () => {
      if (hasHiddenClass) el.classList.add('hidden');
      el.style.display = saved.display;
      el.style.position = saved.position;
      el.style.left = saved.left;
      el.style.top = saved.top;
      el.style.width = saved.width;
      el.style.height = saved.height;
      el.style.opacity = saved.opacity;
      el.style.pointerEvents = saved.pointerEvents;
      el.style.zIndex = saved.zIndex;
      el.style.visibility = saved.visibility;
    },
  };
}

export function computeCropBox(
  fullWidth: number,
  fullHeight: number,
  quadrant?: SnipQuadrant,
  rect?: SnipRect
): { sx: number; sy: number; sw: number; sh: number; regionLabel: string } {
  const fw = Math.max(1, fullWidth);
  const fh = Math.max(1, fullHeight);

  if (rect) {
    const isNorm = rect.normalized ??
      (rect.x >= 0 && rect.x <= 1 && rect.y >= 0 && rect.y <= 1 && rect.width <= 1 && rect.height <= 1);
    const rx = isNorm ? rect.x * fw : rect.x;
    const ry = isNorm ? rect.y * fh : rect.y;
    const rw = isNorm ? rect.width * fw : rect.width;
    const rh = isNorm ? rect.height * fh : rect.height;
    const sx = Math.max(0, Math.round(rx));
    const sy = Math.max(0, Math.round(ry));
    const sw = Math.min(fw, Math.round(rx + rw)) - sx;
    const sh = Math.min(fh, Math.round(ry + rh)) - sy;
    if (sw <= 0 || sh <= 0) throw new Error('Capture rectangle does not intersect the target.');
    return { sx, sy, sw, sh, regionLabel: `rect(${sx},${sy},${sw}x${sh})` };
  }

  switch (quadrant) {
    case 'top-left':
      return { sx: 0, sy: 0, sw: Math.ceil(fw / 2), sh: Math.ceil(fh / 2), regionLabel: 'top-left' };
    case 'top-right':
      return { sx: Math.floor(fw / 2), sy: 0, sw: Math.ceil(fw / 2), sh: Math.ceil(fh / 2), regionLabel: 'top-right' };
    case 'bottom-left':
      return { sx: 0, sy: Math.floor(fh / 2), sw: Math.ceil(fw / 2), sh: Math.ceil(fh / 2), regionLabel: 'bottom-left' };
    case 'bottom-right':
      return { sx: Math.floor(fw / 2), sy: Math.floor(fh / 2), sw: Math.ceil(fw / 2), sh: Math.ceil(fh / 2), regionLabel: 'bottom-right' };
    case 'top-half':
      return { sx: 0, sy: 0, sw: fw, sh: Math.ceil(fh / 2), regionLabel: 'top-half' };
    case 'bottom-half':
      return { sx: 0, sy: Math.floor(fh / 2), sw: fw, sh: Math.ceil(fh / 2), regionLabel: 'bottom-half' };
    case 'left-half':
      return { sx: 0, sy: 0, sw: Math.ceil(fw / 2), sh: fh, regionLabel: 'left-half' };
    case 'right-half':
      return { sx: Math.floor(fw / 2), sy: 0, sw: Math.ceil(fw / 2), sh: fh, regionLabel: 'right-half' };
    case 'center':
      return {
        sx: Math.round(fw * 0.2),
        sy: Math.round(fh * 0.2),
        sw: Math.max(1, Math.round(fw * 0.6)),
        sh: Math.max(1, Math.round(fh * 0.6)),
        regionLabel: 'center',
      };
    default:
      return { sx: 0, sy: 0, sw: fw, sh: fh, regionLabel: 'full' };
  }
}

async function captureVisibleViewport(
  element: HTMLElement,
  fullViewport: boolean,
  args: SnipUiArgs,
  format: 'png' | 'jpeg' | 'webp',
  quality: number,
  maxWidth: number,
) {
  if (!/Windows/i.test(navigator.userAgent)) return null;
  const viewW = document.documentElement.clientWidth || window.innerWidth;
  const viewH = document.documentElement.clientHeight || window.innerHeight;
  const bounds = element.getBoundingClientRect();
  if (!fullViewport && (!element.checkVisibility?.({ visibilityProperty: true, opacityProperty: true }) ||
      bounds.width < 1 || bounds.height < 1 || bounds.left < 0 || bounds.top < 0 ||
      bounds.right > viewW || bounds.bottom > viewH)) return null;
  const { sx, sy, sw, sh, regionLabel } = computeCropBox(
    fullViewport ? viewW : Math.floor(bounds.width),
    fullViewport ? viewH : Math.floor(bounds.height),
    args.quadrant,
    args.rect,
  );
  // CDP multiplies the clip by the WebView device scale before returning pixel data.
  const scale = Math.min(1, maxWidth / sw, 1920 / sh) / Math.max(1, window.devicePixelRatio || 1);
  const data = await invoke<string>('capture_ide_viewport', {
    clip: { x: sx + window.scrollX + (fullViewport ? 0 : bounds.left),
      y: sy + window.scrollY + (fullViewport ? 0 : bounds.top), width: sw, height: sh, scale },
    format,
    quality: Math.round(quality * 100),
  });
  const mimeType = `image/${format}`;
  const dataUrl = `data:${mimeType};base64,${data}`;
  const image = new Image();
  image.src = dataUrl;
  await image.decode();
  return { image: { mimeType, dataUrl, width: image.naturalWidth, height: image.naturalHeight }, regionLabel };
}

function finalizeCroppedCanvas(
  sourceCanvas: HTMLCanvasElement,
  sx: number,
  sy: number,
  sw: number,
  sh: number,
  opts: { format: 'jpeg' | 'png' | 'webp'; quality: number; maxWidth: number; bg: string }
): { dataUrl: string; width: number; height: number; mimeType: string } | null {
  const scale = Math.min(1, opts.maxWidth / sw, 1920 / sh);
  const outW = Math.max(1, Math.round(sw * scale));
  const outH = Math.max(1, Math.round(sh * scale));

  const out = document.createElement('canvas');
  out.width = outW;
  out.height = outH;
  const ctx = out.getContext('2d');
  if (!ctx) return null;

  ctx.fillStyle = opts.bg;
  ctx.fillRect(0, 0, outW, outH);
  try {
    ctx.drawImage(sourceCanvas, sx, sy, sw, sh, 0, 0, outW, outH);
    const mimeType = `image/${opts.format}`;
    const dataUrl = out.toDataURL(mimeType, opts.quality);
    return { dataUrl, width: outW, height: outH, mimeType };
  } catch {
    return null;
  }
}

async function rasterizeElementFull(
  el: HTMLElement,
  opts: { ecadTab?: string; ecadRequested: boolean; bg: string }
): Promise<HTMLCanvasElement | null> {
  if (opts.ecadRequested) {
    window.dispatchEvent(new CustomEvent('ecad-prepare-capture', { detail: { force: true, tab: opts.ecadTab } }));
  }

  // Direct canvas fast-path (e.g. target IS a canvas or wraps one primary ECAD/Chart canvas)
  if (typeof HTMLCanvasElement !== 'undefined' && el instanceof HTMLCanvasElement) {
    return el;
  }

  const canvases = Array.from(el.querySelectorAll('canvas')).filter((c) => {
    if (c.width <= 0 || c.height <= 0 || c.closest('.hidden')) return false;
    if (opts.ecadTab) {
      const tabWrap = c.closest('[data-ecad-tab]');
      if (tabWrap && tabWrap.getAttribute('data-ecad-tab') !== opts.ecadTab) return false;
    }
    return true;
  });

  // Direct crisp side-by-side compositor for ECAD Compare Mode (3D Top View vs PCB Layer or PCB Layer vs Layer)
  if (opts.ecadRequested) {
    const scopeEl =
      (opts.ecadTab ? el.querySelector<HTMLElement>(`[data-ecad-tab="${safeCssEscape(opts.ecadTab)}"]`) : null) || el;
    const compareRoot = scopeEl.querySelector<HTMLElement>('[data-ecad-compare-root]');
    if (compareRoot) {
      const leftPane = compareRoot.querySelector<HTMLElement>('[data-ecad-compare-pane="left"]');
      const rightPane = compareRoot.querySelector<HTMLElement>('[data-ecad-compare-pane="right"]');
      const leftCanvas = leftPane?.querySelector<HTMLCanvasElement>('canvas:not([data-compare-crosshair])') || null;
      const rightCanvas = rightPane?.querySelector<HTMLCanvasElement>('canvas:not([data-compare-crosshair])') || null;
      if (leftCanvas && rightCanvas && leftCanvas.width > 0 && leftCanvas.height > 0 && rightCanvas.width > 0 && rightCanvas.height > 0) {
        const paneW = Math.max(leftCanvas.width, rightCanvas.width);
        const paneH = Math.max(leftCanvas.height, rightCanvas.height);
        const divider = 4;
        const headerH = Math.max(28, Math.round(paneH * 0.048));
        const comp = document.createElement('canvas');
        comp.width = paneW * 2 + divider;
        comp.height = paneH + headerH;
        const cctx = comp.getContext('2d');
        if (cctx) {
          cctx.fillStyle = '#0E1117';
          cctx.fillRect(0, 0, comp.width, comp.height);
          cctx.fillStyle = '#181D26';
          cctx.fillRect(0, 0, paneW, headerH);
          cctx.fillRect(paneW + divider, 0, paneW, headerH);
          cctx.fillStyle = '#2A3342';
          cctx.fillRect(paneW, 0, divider, comp.height);
          const leftLabel = leftPane?.getAttribute('data-ecad-compare-label') || 'Left';
          const rightLabel = rightPane?.getAttribute('data-ecad-compare-label') || 'Right';
          const fontPx = Math.max(13, Math.round(headerH * 0.52));
          cctx.font = `600 ${fontPx}px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace`;
          cctx.textBaseline = 'middle';
          cctx.fillStyle = '#38BDF8';
          cctx.fillText(`LEFT: ${leftLabel}`, 12, headerH * 0.5);
          cctx.fillStyle = '#F8FAFC';
          cctx.fillText(`RIGHT: ${rightLabel}`, paneW + divider + 12, headerH * 0.5);
          try {
            cctx.drawImage(leftCanvas, 0, 0, leftCanvas.width, leftCanvas.height, 0, headerH, paneW, paneH);
            cctx.drawImage(rightCanvas, 0, 0, rightCanvas.width, rightCanvas.height, paneW + divider, headerH, paneW, paneH);
            return comp;
          } catch {}
        }
      }
    }
  }

  // A CAD viewer exposes its own drawing surface. Restrict this shortcut to CAD captures.
  const primaryCanvases = canvases.filter((c) => !c.hasAttribute('data-compare-crosshair'));
  if (opts.ecadRequested && primaryCanvases.length === 1) return primaryCanvases[0]!;

  // DOM rasterization via html-to-image
  try {
    const htmlToImage = await import('html-to-image');
    const c = await htmlToImage.toCanvas(el, {
      backgroundColor: opts.bg,
      pixelRatio: 1,
      cacheBust: false,
      skipFonts: true,
      fontEmbedCSS: '',
      filter: (node: Node) => {
        // Prevent html-to-image from fetching or inlining external Google fonts stylesheets
        if (typeof HTMLLinkElement !== 'undefined' && node instanceof HTMLLinkElement) {
          const href = (node.href || '').toLowerCase();
          if (href.includes('fonts.googleapis') || href.includes('fonts.gstatic')) {
            return false;
          }
        }
        return true;
      },
    });
    if (c && c.width > 0 && c.height > 0) return c;
  } catch {}

  return null;
}

export async function runSnipUi(args: SnipUiArgs = {}): Promise<string> {
  try {
    if (args.block && !args.camera?.bounds_mm) {
      const { runEcadSnipView } = await import('../../../ecad/ecadVisualSnip');
      return await runEcadSnipView(
        {
          file: args.file,
          mode: 'block',
          view: args.ecad_tab || 'schematic',
          block: args.block,
          sheet_index: args.sheet_index,
          max_width: args.max_width,
          format: args.format,
        },
        (p) => p
      );
    }
    return await captureUi(args);
  } catch (error) {
    return JSON.stringify({ ok: false, error: error instanceof Error ? error.message : String(error) });
  }
}

async function captureUi(args: SnipUiArgs): Promise<string> {
  if (typeof document === 'undefined') {
    return JSON.stringify({ ok: false, error: 'snip_ui requires browser/webview DOM runtime' });
  }
  if (args.rect && (![args.rect.x, args.rect.y, args.rect.width, args.rect.height].every(Number.isFinite) ||
      args.rect.width <= 0 || args.rect.height <= 0)) {
    throw new Error('Capture rectangle needs finite coordinates and positive dimensions.');
  }

  const isEcadRequested = Boolean(
    args.ecad_tab ||
      args.file ||
      args.project_path ||
      args.part_ref ||
      args.part ||
      args.part_number ||
      args.camera ||
      args.layer ||
      args.isolate_layer ||
      (Array.isArray(args.layers) && args.layers.length > 0) ||
      args.layer_mode ||
      typeof args.stack_3d === 'boolean' ||
      typeof args.spotlight === 'boolean' ||
      typeof args.transparent === 'boolean' ||
      typeof args.show_parts === 'boolean' ||
      Boolean(args.compare_mode) ||
      Boolean(args.position_mm) ||
      Boolean(args.pan_mm) ||
      (Array.isArray(args.angles) && args.angles.length > 0) ||
      String(args.target || '').toLowerCase() === 'circuit'
  );

  // If caller passed a file/part/camera/angle without explicit target, default to 'circuit'
  const rawTarget = String(args.target || (isEcadRequested && !args.ref && !args.selector ? 'circuit' : 'active_pane')).trim();
  const targetLower = rawTarget.toLowerCase();
  const format = args.format || 'jpeg';
  const quality = typeof args.quality === 'number' ? Math.max(0.1, Math.min(1, args.quality)) : 0.85;
  const maxWidth = Math.max(200, Math.min(1920, Number(args.max_width) || 1200));
  const bg = args.background_color || '#12151D';

  // Differentiate DOM @eN ref vs ECAD part ref
  const isDomRef = Boolean(args.ref && /^@?e\d+$/i.test(args.ref.trim()));
  const ecadPartRef = args.part_ref || (!isDomRef && args.ref && isEcadRequested ? args.ref : undefined);

  let containerEl: HTMLElement | null = null;
  let elementEl: HTMLElement | null = null;
  let resolvedTargetLabel = rawTarget;

  // 1. Resolve target container / element silently
  if (isDomRef || args.selector) {
    if (targetLower && !['active_pane', 'command_panel', 'workspace', 'screen', 'modal', 'sidebar'].includes(targetLower)) {
      await requestSilentTileMount(targetLower as TileId, args.pane_id, 200);
    }
    elementEl = resolveElementByRefOrSelector((isDomRef ? args.ref : undefined) || args.selector!);
    if (!elementEl) {
      return JSON.stringify({
        ok: false,
        error: `Element "${args.ref || args.selector}" not found`,
      });
    }
    const hostTile = elementEl.closest<HTMLElement>('[data-tile-id]');
    containerEl = hostTile || elementEl;
    resolvedTargetLabel = args.ref || args.selector!;
  } else if (targetLower === 'modal') {
    containerEl = findActiveModalRoot();
    resolvedTargetLabel = 'modal';
  } else if (targetLower === 'sidebar') {
    containerEl = document.querySelector<HTMLElement>('aside.panel-activity, aside');
    resolvedTargetLabel = 'sidebar';
  } else if (targetLower === 'workspace' || targetLower === 'screen') {
    containerEl = document.getElementById('root') || document.body;
    resolvedTargetLabel = targetLower;
  } else if (targetLower === 'active_pane' || targetLower === 'command_panel' || targetLower === 'active') {
    const activeModal = findActiveModalRoot();
    if (activeModal && !args.pane_id) {
      containerEl = activeModal;
      resolvedTargetLabel = 'modal';
    } else if (args.pane_id) {
      containerEl = document.querySelector<HTMLElement>(`[data-pane-id="${safeCssEscape(args.pane_id)}"]`);
    } else {
      const panes = getLiveWorkspacePanes();
      if (panes.length > 0) {
        const first = panes[0]!;
        containerEl =
          findTileDomElement(first.activeTile, first.paneId) ||
          document.querySelector<HTMLElement>(`[data-pane-id="${safeCssEscape(first.paneId)}"]`);
        resolvedTargetLabel = first.activeTile;
      } else {
        containerEl = document.querySelector<HTMLElement>('[data-pane-id]') || document.body;
      }
    }
  } else {
    const tid = targetLower as TileId;
    containerEl = findTileDomElement(tid, args.pane_id) || (await requestSilentTileMount(tid, args.pane_id, 750));
    resolvedTargetLabel = tid;
  }

  if (!containerEl) {
    return JSON.stringify({
      ok: false,
      error: `Capture target "${rawTarget}" is not open or available`,
    });
  }

  // 2. Stage hidden/background tile invisibly offscreen BEFORE ECAD camera/model prep so canvases have valid dimensions
  const staging = saveAndStageOffscreenIfHidden(containerEl);

  let effectiveEcadTab = args.ecad_tab;
  let ecadPrep: Awaited<ReturnType<typeof prepareEcadForCapture>> | null = null;
  let tabStaging: { restore: () => void; staged: boolean } = { staged: false, restore: () => {} };

  try {
    const shouldPrepareEcad = Boolean(
      args.file ||
        args.project_path ||
        ecadPartRef ||
        args.part ||
        args.part_number ||
        args.net ||
        args.camera ||
        args.compare_mode ||
        args.left_layer ||
        args.right_layer ||
        args.position_mm ||
        typeof args.offset_mm === 'number' ||
        args.pan_mm ||
        (Array.isArray(args.angles) && args.angles.length > 0) ||
        typeof args.xray === 'boolean' ||
        typeof args.transparent === 'boolean' ||
        typeof args.show_parts === 'boolean' ||
        typeof args.spotlight === 'boolean' ||
        typeof args.dim_others === 'boolean' ||
        args.side ||
        args.layer ||
        args.isolate_layer ||
        (Array.isArray(args.layers) && args.layers.length > 0) ||
        args.layer_mode ||
        typeof args.shift_index === 'number' ||
        typeof args.stack_3d === 'boolean' ||
        typeof args.surroundings === 'number' ||
        typeof args.sheet_index === 'number'
    );

    const preStageTab =
      args.ecad_tab ||
      (args.compare_mode === '3d_pcb' ? 'pcb_3d' : args.compare_mode === 'pcb_layers' ? 'pcb_2d' : undefined);
    if (preStageTab) {
      const preTabWrap = containerEl.querySelector<HTMLElement>(`[data-ecad-tab="${safeCssEscape(preStageTab)}"]`);
      if (preTabWrap) {
        tabStaging = saveAndStageOffscreenIfHidden(preTabWrap);
      }
    }

    if (shouldPrepareEcad) {
      ecadPrep = await prepareEcadForCapture({
        file: args.file,
        project_path: args.project_path,
        tab: args.ecad_tab,
        ref: ecadPartRef,
        part: args.part,
        part_number: args.part_number,
        net: args.net,
        xray: args.xray,
        transparent: args.transparent,
        show_parts: args.show_parts,
        spotlight: args.spotlight,
        dim_others: args.dim_others,
        side: args.side,
        layers: args.layers,
        layer: args.layer,
        isolate_layer: args.isolate_layer,
        layer_mode: args.layer_mode,
        shift_index: args.shift_index,
        stack_3d: args.stack_3d,
        surroundings: args.surroundings,
        sheet_index: args.sheet_index,
        compare_mode: args.compare_mode,
        left_layer: args.left_layer,
        right_layer: args.right_layer,
        position_mm: args.position_mm,
        offset_mm: args.offset_mm,
        pan_mm: args.pan_mm,
        camera: args.camera,
      });
      effectiveEcadTab = ecadPrep.tab;
    }

    if (effectiveEcadTab && effectiveEcadTab !== preStageTab) {
      tabStaging.restore();
      const tabWrap = containerEl.querySelector<HTMLElement>(`[data-ecad-tab="${safeCssEscape(effectiveEcadTab)}"]`);
      if (tabWrap) {
        tabStaging = saveAndStageOffscreenIfHidden(tabWrap);
      }
    }

    if (staging.staged || tabStaging.staged) {
      await new Promise((r) => setTimeout(r, 35));
    }

    let captureTarget = elementEl || containerEl;
    const fullViewport = !elementEl && (targetLower === 'workspace' || targetLower === 'screen');
    if (!isEcadRequested && !args.include_tree && !staging.staged) {
      const native = await captureVisibleViewport(captureTarget, fullViewport, args, format, quality, maxWidth)
        .catch(error => {
          if (fullViewport && !/unknown command|not found|not available/i.test(String(error))) throw error;
          return null;
        });
      if (native) {
        const { image, regionLabel } = native;
        return JSON.stringify({
          ok: true, target: resolvedTargetLabel, region: regionLabel, capture_backend: 'webview',
          size: `${image.width}x${image.height}`, background_capture: false,
          __arc_tool_image__: { ...image, target: resolvedTargetLabel, region: regionLabel },
        });
      }
    }
    let captureRect = args.rect;
    // Capture a contained header region directly to avoid cloning the whole workspace.
    if (!elementEl && captureRect && !captureRect.normalized && !args.quadrant &&
        (targetLower === 'workspace' || targetLower === 'screen') &&
        (captureRect.width > 1 || captureRect.height > 1)) {
      const outer = containerEl.getBoundingClientRect();
      const header = containerEl.querySelector<HTMLElement>('header');
      const bounds = header?.getBoundingClientRect();
      const { x, y, width, height } = captureRect;
      if (header && bounds && outer.left + x >= bounds.left && outer.top + y >= bounds.top &&
          outer.left + x + width <= bounds.right && outer.top + y + height <= bounds.bottom) {
        captureTarget = header;
        captureRect = { x: outer.left + x - bounds.left, y: outer.top + y - bounds.top, width, height };
      }
    }

    const captureSingleFrame = async (angleLabel?: string, telemetry?: EcadCameraTelemetry) => {
      const sourceCanvas = await rasterizeElementFull(captureTarget, {
        ecadTab: effectiveEcadTab,
        ecadRequested: isEcadRequested && !elementEl,
        bg,
      });
      if (!sourceCanvas) return null;

      const { sx, sy, sw, sh, regionLabel } = computeCropBox(
        sourceCanvas.width,
        sourceCanvas.height,
        args.quadrant,
        captureRect
      );
      const finalized = finalizeCroppedCanvas(sourceCanvas, sx, sy, sw, sh, {
        format,
        quality,
        maxWidth,
        bg,
      });
      if (!finalized) return null;

      return {
        image: {
          mimeType: finalized.mimeType,
          dataUrl: finalized.dataUrl,
          width: finalized.width,
          height: finalized.height,
          target: resolvedTargetLabel,
          region: angleLabel || regionLabel,
        },
        size: `${finalized.width}x${finalized.height}`,
        region: regionLabel,
        camera: telemetry,
      };
    };

    // 3. Multi-angle 3D/ECAD capture mode
    const anglesList = Array.isArray(args.angles) && args.angles.length > 0 ? args.angles.slice(0, 6) : null;
    if (anglesList && effectiveEcadTab) {
      const capturedFrames: Array<NonNullable<Awaited<ReturnType<typeof captureSingleFrame>>>> = [];
      for (let i = 0; i < anglesList.length; i++) {
        const angleCmd = anglesList[i]!;
        const camRes = await applyEcadCameraCommand(effectiveEcadTab, {
          ref: ecadPartRef || ecadPrep?.resolvedRef || undefined,
          net: args.net || undefined,
          animate: !(staging.staged || tabStaging.staged),
          ...angleCmd,
        });
        const label = angleCmd.preset
          ? String(angleCmd.preset)
          : angleCmd.axis
            ? `axis(${Array.isArray(angleCmd.axis) ? angleCmd.axis.join(',') : angleCmd.axis})`
            : `az=${camRes.telemetry?.azimuth_deg ?? angleCmd.azimuth_deg ?? '?'},el=${camRes.telemetry?.elevation_deg ?? angleCmd.elevation_deg ?? '?'}`;
        const frame = await captureSingleFrame(label, camRes.telemetry);
        if (frame) capturedFrames.push(frame);
      }

      if (capturedFrames.length === 0) {
        return JSON.stringify({
          ok: false,
          error: `Multi-angle capture failed for "${resolvedTargetLabel}"`,
        });
      }

      const savedPaths = await Promise.all(
        capturedFrames.map((f, idx) =>
          persistSessionCaptureImage(
            f.image.dataUrl,
            `${effectiveEcadTab}_${f.image.region || idx}`,
            effectiveEcadTab ? 'spec_pico_primary' : 'default',
          ),
        ),
      );
      const payload: Record<string, any> = {
        __arc_tool_images__: capturedFrames.map((f) => f.image),
        ok: true,
        target: resolvedTargetLabel,
        ecad_tab: effectiveEcadTab,
        focused_ref: ecadPrep?.resolvedRef || undefined,
        angle_count: capturedFrames.length,
        captures: capturedFrames.map((f, idx) => ({
          index: idx,
          angle: f.image.region,
          size: f.size,
          camera: f.camera,
          ...(savedPaths[idx] ? { image_path: savedPaths[idx] } : {}),
        })),
        background_capture: staging.staged || tabStaging.staged,
      };
      return JSON.stringify(payload);
    }

    // 4. Single-frame capture
    const single = await captureSingleFrame(undefined, ecadPrep?.telemetry);
    if (!single) {
      return JSON.stringify({
        ok: false,
        error: `Failed to rasterize "${resolvedTargetLabel}"`,
      });
    }

    const savedImagePath = await persistSessionCaptureImage(
      single.image.dataUrl,
      `${effectiveEcadTab || resolvedTargetLabel}_${ecadPrep?.resolvedRef || single.region || 'view'}`,
      effectiveEcadTab ? 'spec_pico_primary' : 'default',
    );
    const payload: Record<string, any> = {
      __arc_tool_image__: single.image,
      ok: true,
      target: resolvedTargetLabel,
      region: single.region,
      size: single.size,
      ...(savedImagePath ? { image_path: savedImagePath } : {}),
      background_capture: staging.staged || tabStaging.staged,
      capture_backend: 'rasterized',
    };
    if (effectiveEcadTab) payload.ecad_tab = effectiveEcadTab;
    if (ecadPrep?.resolvedRef) payload.focused_ref = ecadPrep.resolvedRef;
    if (ecadPrep?.matchedLayers && ecadPrep.matchedLayers.length > 0) {
      payload.visible_layers = ecadPrep.matchedLayers;
    }
    if (ecadPrep?.unknownLayers && ecadPrep.unknownLayers.length > 0) {
      payload.unknown_layers = ecadPrep.unknownLayers;
    }
    if (args.layer_mode) payload.layer_mode = args.layer_mode;
    if (ecadPrep?.matches && ecadPrep.matches.length > 1) {
      payload.matched_parts = ecadPrep.matches.slice(0, 8).map((m) => `${m.ref}(${m.value},${m.side})`);
    }
    if (single.camera) payload.camera = single.camera;

    if (args.include_tree) {
      const controls = collectInteractiveControls(containerEl, {
        tileId: containerEl.getAttribute('data-tile-id') || undefined,
        limit: 15,
      });
      if (controls.length > 0) {
        payload.ui_controls = formatControlsCompact(controls);
      }
    }

    return JSON.stringify(payload);
  } finally {
    tabStaging.restore();
    staging.restore();
  }
}

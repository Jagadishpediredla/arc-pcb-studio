/**
 * uiNavPointer.ts — Full Screen-Wide Pointer, Mouse, Scroll & Zoom Automation
 *
 * Implements browser-grade mouse & trackpad interactions on elements OR screen coordinates:
 *   - `click`, `dblclick`, `right_click` / `context_menu`, `middle_click`
 *   - `hover` / `mouse_move`, `mouse_down`, `mouse_up`
 *   - `drag` / `drag_and_drop` (interpolated trajectory for sliders, 3D orbit, 2D pan, splitters)
 *   - `scroll` (nearest scrollable ancestor / viewport / canvas wheel fallback + offsets)
 *   - `wheel` (raw WheelEvent with deltaX, deltaY, modifier keys at pointer coordinate)
 *   - `zoom` (ECAD camera bridge when inside circuit viewer + ctrlKey pinch-zoom WheelEvent)
 */

import { applyEcadCameraCommand, getRegisteredEcadTabForElement } from '../../../../components/ecad/ecadCameraBridge';

export type PointerButton = 'left' | 'middle' | 'right';

export interface PointerModifiers {
  ctrl?: boolean;
  shift?: boolean;
  alt?: boolean;
  meta?: boolean;
}

export interface PointerStepArgs {
  action?: string;
  target?: string;
  ref?: string;
  selector?: string;
  value?: any;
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
  direction?: string;
  amount?: number;
  zoom?: number;
  steps_count?: number;
}

export const POINTER_ACTIONS = new Set([
  'click',
  'dblclick',
  'right_click',
  'context_menu',
  'middle_click',
  'hover',
  'mouse_move',
  'move_mouse',
  'mouse_down',
  'mousedown',
  'mouse_up',
  'mouseup',
  'drag',
  'drag_and_drop',
  'scroll',
  'wheel',
  'zoom',
]);

function buttonCode(btn?: PointerButton): { button: number; buttons: number } {
  if (btn === 'right') return { button: 2, buttons: 2 };
  if (btn === 'middle') return { button: 1, buttons: 4 };
  return { button: 0, buttons: 1 };
}

function getViewportSize(): { width: number; height: number } {
  if (typeof window === 'undefined') return { width: 1280, height: 800 };
  return {
    width: Math.max(1, window.innerWidth || document.documentElement?.clientWidth || 1280),
    height: Math.max(1, window.innerHeight || document.documentElement?.clientHeight || 800),
  };
}

export function resolveScreenPoint(
  rawX?: number,
  rawY?: number,
  normalized?: boolean,
  el?: HTMLElement | null
): { cx: number; cy: number } {
  const vp = getViewportSize();
  const hasX = typeof rawX === 'number' && Number.isFinite(rawX);
  const hasY = typeof rawY === 'number' && Number.isFinite(rawY);

  if (hasX || hasY) {
    const xVal = hasX ? rawX! : 0.5;
    const yVal = hasY ? rawY! : 0.5;
    const useNorm =
      normalized === true ||
      (normalized !== false &&
        xVal >= 0 &&
        xVal <= 1 &&
        yVal >= 0 &&
        yVal <= 1 &&
        ((hasX && !Number.isInteger(xVal)) || (hasY && !Number.isInteger(yVal))));

    if (el) {
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) {
        return {
          cx: Math.round(r.left + (useNorm ? xVal * r.width : xVal)),
          cy: Math.round(r.top + (useNorm ? yVal * r.height : yVal)),
        };
      }
    }
    return {
      cx: Math.round(useNorm ? xVal * vp.width : xVal),
      cy: Math.round(useNorm ? yVal * vp.height : yVal),
    };
  }

  if (el) {
    const r = el.getBoundingClientRect();
    if (r.width > 0 || r.height > 0) {
      return {
        cx: Math.round(r.left + r.width * 0.5),
        cy: Math.round(r.top + r.height * 0.5),
      };
    }
  }

  return { cx: Math.round(vp.width * 0.5), cy: Math.round(vp.height * 0.5) };
}

function makeMouseInit(
  cx: number,
  cy: number,
  btn: { button: number; buttons: number },
  mods?: PointerModifiers,
  detail = 1
): MouseEventInit {
  return {
    bubbles: true,
    cancelable: true,
    clientX: cx,
    clientY: cy,
    screenX: cx,
    screenY: cy,
    button: btn.button,
    buttons: btn.buttons,
    detail,
    ctrlKey: Boolean(mods?.ctrl),
    shiftKey: Boolean(mods?.shift),
    altKey: Boolean(mods?.alt),
    metaKey: Boolean(mods?.meta),
  };
}

function dispatchPointerAndMouse(
  target: EventTarget,
  pointerType: string,
  mouseType: string,
  init: MouseEventInit
): void {
  if (typeof PointerEvent !== 'undefined') {
    try {
      target.dispatchEvent(
        new PointerEvent(pointerType, {
          ...init,
          pointerId: 1,
          pointerType: 'mouse',
          isPrimary: true,
        })
      );
    } catch {}
  }
  target.dispatchEvent(new MouseEvent(mouseType, init));
}

function hitElementOrFallback(cx: number, cy: number, explicitEl?: HTMLElement | null): HTMLElement {
  if (explicitEl) return explicitEl;
  if (typeof document !== 'undefined' && typeof document.elementFromPoint === 'function') {
    const hit = document.elementFromPoint(cx, cy) as HTMLElement | null;
    if (hit) return hit;
  }
  return document.body;
}

function findNearestScrollable(el: HTMLElement | null): HTMLElement | null {
  let cur: HTMLElement | null = el;
  while (cur && cur !== document.documentElement) {
    const style = typeof window !== 'undefined' ? window.getComputedStyle(cur) : null;
    const oy = style?.overflowY || '';
    const ox = style?.overflowX || '';
    const canScrollY =
      cur.scrollHeight > cur.clientHeight + 1 &&
      (oy === 'auto' || oy === 'scroll' || oy === 'overlay' || cur.style.overflowY === 'auto' || cur.style.overflowY === 'scroll');
    const canScrollX =
      cur.scrollWidth > cur.clientWidth + 1 &&
      (ox === 'auto' || ox === 'scroll' || ox === 'overlay' || cur.style.overflowX === 'auto' || cur.style.overflowX === 'scroll');
    if (canScrollY || canScrollX || cur.scrollHeight > cur.clientHeight + 1) {
      return cur;
    }
    cur = cur.parentElement;
  }
  return (document.scrollingElement as HTMLElement | null) || document.documentElement || document.body;
}

export async function executePointerAction(
  step: PointerStepArgs,
  resolvedEl: HTMLElement | null,
  resolveRefOrSel: (q: string) => HTMLElement | null
): Promise<{ ok: boolean; detail: string }> {
  if (typeof document === 'undefined') {
    return { ok: false, detail: 'DOM unavailable for pointer action' };
  }

  const action = String(step.action || 'click').trim().toLowerCase();
  const mods = step.modifiers;
  const point = resolveScreenPoint(step.x, step.y, step.normalized, resolvedEl);
  const targetEl = hitElementOrFallback(point.cx, point.cy, resolvedEl);
  const label = step.ref || step.selector || step.target || `(${point.cx},${point.cy})`;

  // 1. Click variants
  if (action === 'click') {
    const btnKind: PointerButton = step.button || 'left';
    const btn = buttonCode(btnKind);
    const downInit = makeMouseInit(point.cx, point.cy, btn, mods, 1);
    const upInit = makeMouseInit(point.cx, point.cy, { button: btn.button, buttons: 0 }, mods, 1);
    dispatchPointerAndMouse(targetEl, 'pointerdown', 'mousedown', downInit);
    dispatchPointerAndMouse(targetEl, 'pointerup', 'mouseup', upInit);
    if (btnKind === 'right') {
      targetEl.dispatchEvent(new MouseEvent('contextmenu', upInit));
    } else if (btnKind === 'middle') {
      targetEl.dispatchEvent(new MouseEvent('auxclick', upInit));
    } else if (typeof targetEl.click === 'function' && resolvedEl) {
      targetEl.click();
    } else {
      targetEl.dispatchEvent(new MouseEvent('click', upInit));
    }
    return { ok: true, detail: `clicked(${btnKind}) ${label} @${point.cx},${point.cy}` };
  }

  if (action === 'right_click' || action === 'context_menu') {
    const btn = buttonCode('right');
    dispatchPointerAndMouse(targetEl, 'pointerdown', 'mousedown', makeMouseInit(point.cx, point.cy, btn, mods, 1));
    const upInit = makeMouseInit(point.cx, point.cy, { button: 2, buttons: 0 }, mods, 1);
    dispatchPointerAndMouse(targetEl, 'pointerup', 'mouseup', upInit);
    targetEl.dispatchEvent(new MouseEvent('contextmenu', upInit));
    return { ok: true, detail: `right_clicked ${label} @${point.cx},${point.cy}` };
  }

  if (action === 'middle_click') {
    const btn = buttonCode('middle');
    dispatchPointerAndMouse(targetEl, 'pointerdown', 'mousedown', makeMouseInit(point.cx, point.cy, btn, mods, 1));
    const upInit = makeMouseInit(point.cx, point.cy, { button: 1, buttons: 0 }, mods, 1);
    dispatchPointerAndMouse(targetEl, 'pointerup', 'mouseup', upInit);
    targetEl.dispatchEvent(new MouseEvent('auxclick', upInit));
    return { ok: true, detail: `middle_clicked ${label} @${point.cx},${point.cy}` };
  }

  if (action === 'dblclick') {
    const init = makeMouseInit(point.cx, point.cy, { button: 0, buttons: 0 }, mods, 2);
    targetEl.dispatchEvent(new MouseEvent('dblclick', init));
    return { ok: true, detail: `dblclicked ${label} @${point.cx},${point.cy}` };
  }

  // 2. Hover / Move / Down / Up
  if (action === 'hover' || action === 'mouse_move' || action === 'move_mouse') {
    const init = makeMouseInit(point.cx, point.cy, { button: 0, buttons: 0 }, mods, 0);
    dispatchPointerAndMouse(targetEl, 'pointermove', 'mousemove', init);
    targetEl.dispatchEvent(new MouseEvent('mouseenter', { ...init, bubbles: false }));
    targetEl.dispatchEvent(new MouseEvent('mouseover', init));
    return { ok: true, detail: `hovered ${label} @${point.cx},${point.cy}` };
  }

  if (action === 'mouse_down' || action === 'mousedown') {
    const btn = buttonCode(step.button || 'left');
    dispatchPointerAndMouse(targetEl, 'pointerdown', 'mousedown', makeMouseInit(point.cx, point.cy, btn, mods, 1));
    return { ok: true, detail: `mousedown(${step.button || 'left'}) @${point.cx},${point.cy}` };
  }

  if (action === 'mouse_up' || action === 'mouseup') {
    const btn = buttonCode(step.button || 'left');
    dispatchPointerAndMouse(targetEl, 'pointerup', 'mouseup', makeMouseInit(point.cx, point.cy, { button: btn.button, buttons: 0 }, mods, 1));
    return { ok: true, detail: `mouseup(${step.button || 'left'}) @${point.cx},${point.cy}` };
  }

  // 3. Drag / Orbit / Pan
  if (action === 'drag' || action === 'drag_and_drop') {
    let endX = point.cx + (typeof step.dx === 'number' ? step.dx : 0);
    let endY = point.cy + (typeof step.dy === 'number' ? step.dy : 0);

    if (step.to_ref || step.to_selector) {
      const dstEl = resolveRefOrSel(step.to_ref || step.to_selector!);
      if (!dstEl) {
        return { ok: false, detail: `drag destination not found (${step.to_ref || step.to_selector})` };
      }
      const dstPt = resolveScreenPoint(step.to_x, step.to_y, step.normalized, dstEl);
      endX = dstPt.cx;
      endY = dstPt.cy;
    } else if (typeof step.to_x === 'number' || typeof step.to_y === 'number') {
      const dstPt = resolveScreenPoint(step.to_x, step.to_y, step.normalized, null);
      endX = dstPt.cx;
      endY = dstPt.cy;
    }

    const btn = buttonCode(step.button || 'left');
    const dragSteps = Math.max(2, Math.min(24, Number(step.steps_count) || 8));

    dispatchPointerAndMouse(targetEl, 'pointerdown', 'mousedown', makeMouseInit(point.cx, point.cy, btn, mods, 1));
    for (let s = 1; s <= dragSteps; s++) {
      const t = s / dragSteps;
      const mx = Math.round(point.cx + (endX - point.cx) * t);
      const my = Math.round(point.cy + (endY - point.cy) * t);
      const moveTarget = typeof document.elementFromPoint === 'function'
        ? (document.elementFromPoint(mx, my) || targetEl)
        : targetEl;
      const moveInit = makeMouseInit(mx, my, btn, mods, 0);
      dispatchPointerAndMouse(moveTarget, 'pointermove', 'mousemove', moveInit);
      if (moveTarget !== targetEl) {
        dispatchPointerAndMouse(targetEl, 'pointermove', 'mousemove', moveInit);
      }
    }
    const endInit = makeMouseInit(endX, endY, { button: btn.button, buttons: 0 }, mods, 1);
    dispatchPointerAndMouse(targetEl, 'pointerup', 'mouseup', endInit);
    return { ok: true, detail: `dragged (${point.cx},${point.cy})->(${endX},${endY})` };
  }

  // 4. Scroll
  if (action === 'scroll') {
    const dir = String(step.direction || (typeof step.value === 'string' ? step.value : '') || '').toLowerCase();
    const amount = Math.max(20, Math.min(5000, Number(step.amount) || (typeof step.value === 'number' ? Math.abs(step.value) : 320)));

    let dx = typeof step.dx === 'number' ? step.dx : 0;
    let dy = typeof step.dy === 'number' ? step.dy : 0;
    if (!dx && !dy) {
      if (dir === 'up') dy = -amount;
      else if (dir === 'down') dy = amount;
      else if (dir === 'left') dx = -amount;
      else if (dir === 'right') dx = amount;
      else if (typeof step.value === 'number') dy = step.value;
      else if (dir !== 'top' && dir !== 'bottom') dy = amount;
    }

    const scroller = findNearestScrollable(targetEl);
    if (scroller) {
      if (dir === 'top') scroller.scrollTop = 0;
      else if (dir === 'bottom') scroller.scrollTop = scroller.scrollHeight;
      else {
        scroller.scrollLeft += dx;
        scroller.scrollTop += dy;
      }
      scroller.dispatchEvent(new Event('scroll', { bubbles: true }));
    }

    // Also emit WheelEvent if target is a canvas or non-overflow surface (or dx/dy given)
    if (targetEl.tagName === 'CANVAS' || (dx !== 0 || dy !== 0)) {
      try {
        targetEl.dispatchEvent(
          new WheelEvent('wheel', {
            deltaX: dx,
            deltaY: dy,
            deltaMode: 0,
            clientX: point.cx,
            clientY: point.cy,
            bubbles: true,
            cancelable: true,
          })
        );
      } catch {}
    }

    const posTop = scroller ? Math.round(scroller.scrollTop) : 0;
    const posLeft = scroller ? Math.round(scroller.scrollLeft) : 0;
    const maxTop = scroller ? Math.max(0, Math.round(scroller.scrollHeight - scroller.clientHeight)) : 0;
    return { ok: true, detail: `scrolled pos=(${posLeft},${posTop}) maxY=${maxTop}` };
  }

  // 5. Raw Wheel
  if (action === 'wheel') {
    const dx = typeof step.dx === 'number' ? step.dx : 0;
    const dy =
      typeof step.dy === 'number'
        ? step.dy
        : typeof step.value === 'number'
          ? step.value
          : -120;
    try {
      targetEl.dispatchEvent(
        new WheelEvent('wheel', {
          deltaX: dx,
          deltaY: dy,
          deltaMode: 0,
          clientX: point.cx,
          clientY: point.cy,
          ctrlKey: Boolean(mods?.ctrl),
          shiftKey: Boolean(mods?.shift),
          altKey: Boolean(mods?.alt),
          metaKey: Boolean(mods?.meta),
          bubbles: true,
          cancelable: true,
        })
      );
    } catch {}
    return { ok: true, detail: `wheel dx=${dx} dy=${dy} @${point.cx},${point.cy}` };
  }

  // 6. Zoom (ECAD camera bridge OR ctrl+wheel trackpad pinch at cursor)
  if (action === 'zoom') {
    let factor = typeof step.zoom === 'number' && step.zoom > 0 ? step.zoom : 1.35;
    if (typeof step.value === 'number' && step.value > 0) {
      factor = step.value;
    } else if (typeof step.value === 'string') {
      const s = step.value.trim().toLowerCase();
      if (s === 'out') factor = 0.72;
      else if (s === 'in') factor = 1.4;
      else if (s === 'fit' || s === 'reset') factor = 0; // fit signal
      else if (Number(s) > 0) factor = Number(s);
    }

    // Check if targeting an ECAD viewer tab directly
    const ecadTab = getRegisteredEcadTabForElement(targetEl, step.target);
    if (ecadTab) {
      const camRes = await applyEcadCameraCommand(ecadTab, {
        ...(factor === 0 ? { fit: true } : { zoom: factor }),
        animate: false,
      });
      if (camRes.ok) {
        return { ok: true, detail: `zoomed ecad:${ecadTab} ${camRes.summary}` };
      }
    }

    // Dispatch trackpad pinch ctrlKey WheelEvent so canvases (Chart/Map/2D/3D/Browser) zoom smoothly at point
    const deltaY = factor === 0 ? 0 : -Math.round(Math.log(Math.max(0.1, factor)) * 120);
    try {
      targetEl.dispatchEvent(
        new WheelEvent('wheel', {
          deltaX: 0,
          deltaY,
          deltaMode: 0,
          clientX: point.cx,
          clientY: point.cy,
          ctrlKey: true,
          bubbles: true,
          cancelable: true,
        })
      );
    } catch {}
    return { ok: true, detail: `zoom factor=${factor} @${point.cx},${point.cy}` };
  }

  return { ok: false, detail: `unsupported pointer action "${action}"` };
}

/**
 * uiNavExecutor.ts — Chained UI Automation, Navigation, Locate & DOM Interaction Engine
 *
 * Supports:
 *   - Single-step OR batched multi-step `steps[]` script execution in 1 round-trip
 *   - Combined Command Panel opening + `open_file` + surface navigation + control `locate`/`highlight`
 *   - Browser-grade DOM interactions on `@eN` refs, CSS selectors, or accessible labels
 *   - React-compatible native input setters (`fill`, `type`, `select`, `toggle`, `check`)
 *   - `silent` mode to inspect/operate background/unmounted tiles without hijacking user view
 */

import { highlightUiElement } from './uiNavHighlight';
import {
  collectInteractiveControls,
  formatControlsCompact,
  findActiveModalRoot,
  resolveElementByRefOrSelector,
  resolveScopeRoot,
} from './uiNavInspector';
import {
  findTileDomElement,
  formatCompactWorkspaceState,
  requestSilentTileMount,
  safeCssEscape,
} from './uiNavRuntimeBridge';
import { POINTER_ACTIONS, executePointerAction } from './uiNavPointer';
import {
  UiActionStep,
  dispatchClickSequence,
  findElementByLabelInDoc,
  navigateToTargetSurface,
  setNativeInputValue,
} from './uiNavSurfaceRouter';

export type { UiActionStep };
export { findElementByLabelInDoc, navigateToTargetSurface };

export interface UiActionArgs extends UiActionStep {
  steps?: UiActionStep[];
  stop_on_error?: boolean;
  return_snapshot?: boolean;
  snapshot_limit?: number;
}

async function executeSingleStep(step: UiActionStep): Promise<{ ok: boolean; detail: string; scope?: string }> {
  const action = String(step.action || 'navigate').trim().toLowerCase();

  if (step.wait_ms && step.wait_ms > 0) {
    await new Promise((r) => setTimeout(r, Math.min(5000, step.wait_ms!)));
  }

  if (action === 'wait_for') {
    const deadline = Date.now() + Math.min(5000, Number(step.timeout_ms) || 1500);
    while (Date.now() < deadline) {
      if (step.selector || step.ref) {
        const hit = resolveElementByRefOrSelector(step.ref || step.selector!);
        if (hit) return { ok: true, detail: `found ${step.ref || step.selector}` };
      } else if (step.target && findTileDomElement(step.target, step.pane_id)) {
        return { ok: true, detail: `tile ready ${step.target}` };
      }
      await new Promise((r) => setTimeout(r, 40));
    }
    return { ok: false, detail: `wait_for timeout (${step.ref || step.selector || step.target})` };
  }

  if (action === 'close_modal' || action === 'dismiss_modal') {
    const modal = findActiveModalRoot();
    if (!modal) return { ok: true, detail: 'no open modal detected' };
    const closeBtn = modal.querySelector<HTMLElement>(
      'button[aria-label*="close" i], button[title*="close" i], button.btn-close, [data-action="close"]'
    );
    if (closeBtn) {
      dispatchClickSequence(closeBtn);
    } else if (typeof KeyboardEvent !== 'undefined') {
      const escEvent = { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true };
      (modal.ownerDocument.activeElement || modal).dispatchEvent(new KeyboardEvent('keydown', escEvent));
      (modal.ownerDocument.activeElement || modal).dispatchEvent(new KeyboardEvent('keyup', escEvent));
    }
    const deadline = performance.now() + 900;
    while (performance.now() < deadline) {
      if (findActiveModalRoot() !== modal) return { ok: true, detail: 'modal dismissed' };
      await new Promise(r => setTimeout(r, 40));
    }
    return { ok: false, detail: 'modal remained open after dismissal' };
  }

  const navActions = new Set([
    'navigate', 'open', 'open_tile', 'add_tile', 'close_tile', 'switch_pane', 'split_pane', 'locate', 'highlight',
  ]);

  let navResult: { ok: boolean; msg: string; scope?: string } | null = null;
  if (step.open_file || (navActions.has(action) && (step.target || step.tab || step.panel || step.sub_component))) {
    navResult = navigateToTargetSurface(step);
    if (navResult.ok && step.silent && navResult.scope?.startsWith('tile:')) {
      await requestSilentTileMount(navResult.scope.slice(5) as any, step.pane_id);
    } else if (navResult.ok && !step.silent) {
      await new Promise((r) => setTimeout(r, 180));
    }
    if (navResult.ok && !step.ref && !step.selector && !step.label && action !== 'locate' && action !== 'highlight') {
      return { ok: true, detail: navResult.msg, scope: navResult.scope };
    }
  }

  if (typeof document === 'undefined') {
    if (navResult?.ok) return { ok: true, detail: navResult.msg, scope: navResult.scope };
    return { ok: false, detail: navResult?.msg || 'DOM unavailable in non-browser environment' };
  }

  let scopeRoot: HTMLElement = document.body;
  if (step.pane_id) {
    const pEl = document.querySelector<HTMLElement>(`[data-pane-id="${safeCssEscape(step.pane_id)}"]`);
    if (!pEl) return { ok: false, detail: `pane not found (${step.pane_id})` };
    scopeRoot = pEl;
  } else if (navResult?.scope?.startsWith('tile:')) {
    const tEl = findTileDomElement(navResult.scope.slice(5));
    if (tEl) scopeRoot = tEl;
  }

  let el: HTMLElement | null = null;
  if (step.ref) {
    el = resolveElementByRefOrSelector(step.ref, step.pane_id ? scopeRoot : undefined);
  } else if (step.selector) {
    el = resolveElementByRefOrSelector(step.selector, scopeRoot);
  } else if (step.label) {
    el = findElementByLabelInDoc(step.label, scopeRoot);
  } else if (step.target) {
    el = findElementByLabelInDoc(step.target, scopeRoot) || findElementByLabelInDoc(step.target, document);
  }

  if (action === 'press_key' && !step.ref && !step.selector && !step.label && !step.pane_id) {
    el = el || (document.activeElement as HTMLElement) || document.body;
  }

  const hasCoords = typeof step.x === 'number' || typeof step.y === 'number';
  if (!el && navResult?.ok && (action === 'locate' || action === 'highlight')) {
    return { ok: true, detail: `${navResult.msg} (panel shown)`, scope: navResult.scope };
  }

  if (!el && (!POINTER_ACTIONS.has(action) || (!hasCoords && (step.ref || step.selector || step.label || (step.target && !['screen', 'workspace', 'active'].includes(step.target.toLowerCase())))))) {
    return { ok: false, detail: `element not found (${step.ref || step.selector || step.label || step.target})` };
  }

  if (el && (step.highlight || action === 'locate' || action === 'highlight')) {
    highlightUiElement(el, {
      location: step.location || navResult?.scope,
      label: step.label || step.target || step.ref,
    });
    if (action === 'locate' || action === 'highlight') {
      const prefix = navResult?.ok ? `${navResult.msg} + ` : '';
      return { ok: true, detail: `${prefix}highlighted ${step.label || step.ref || step.selector}`, scope: navResult?.scope };
    }
  }

  if (POINTER_ACTIONS.has(action)) {
    return await executePointerAction(step, el, (q) => resolveElementByRefOrSelector(q, scopeRoot));
  }

  const valStr = step.value !== undefined && step.value !== null ? String(step.value) : '';
  switch (action) {
    case 'focus': {
      el?.focus?.();
      return { ok: true, detail: `focused ${step.ref || step.selector || step.label || step.target}` };
    }
    case 'fill':
    case 'type':
    case 'set':
    case 'clear': {
      const nextVal = action === 'clear' ? '' : valStr;
      if (el instanceof HTMLInputElement && (el.type === 'checkbox' || el.type === 'radio')) {
        const want = nextVal === 'true' || nextVal === '1' || nextVal === 'on';
        if (el.checked !== want) dispatchClickSequence(el);
        return { ok: true, detail: `set "${nextVal.slice(0, 24)}"` };
      }
      if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
        setNativeInputValue(el, nextVal);
        return { ok: true, detail: `set "${nextVal.slice(0, 24)}"` };
      }
      if (el instanceof HTMLSelectElement) {
        const opt = Array.from(el.options).find(
          (o) => o.value === nextVal || o.text.toLowerCase() === nextVal.toLowerCase()
        );
        el.value = opt ? opt.value : nextVal;
        el.dispatchEvent(new Event('change', { bubbles: true }));
        return { ok: true, detail: `selected "${el.value}"` };
      }
      if (el?.isContentEditable) {
        el.textContent = nextVal;
        el.dispatchEvent(new Event('input', { bubbles: true }));
        return { ok: true, detail: `filled contenteditable` };
      }
      return { ok: false, detail: `element ${el?.tagName} is not fillable` };
    }
    case 'select': {
      if (el instanceof HTMLSelectElement) {
        const opt = Array.from(el.options).find(
          (o) => o.value === valStr || o.text.toLowerCase() === valStr.toLowerCase() || o.text.toLowerCase().includes(valStr.toLowerCase())
        );
        if (!opt) return { ok: false, detail: `option "${valStr}" not found` };
        el.value = opt.value;
        el.dispatchEvent(new Event('change', { bubbles: true }));
        return { ok: true, detail: `selected "${opt.text}"` };
      }
      if (el) dispatchClickSequence(el);
      return { ok: true, detail: `clicked select option` };
    }
    case 'toggle':
    case 'check':
    case 'uncheck': {
      if (el instanceof HTMLInputElement && (el.type === 'checkbox' || el.type === 'radio')) {
        const want = action === 'toggle' ? !el.checked : action === 'check';
        if (el.checked !== want) dispatchClickSequence(el);
        return { ok: true, detail: `checked=${el.checked}` };
      }
      if (el) dispatchClickSequence(el);
      return { ok: true, detail: `toggled aria-checked=${el?.getAttribute('aria-checked') ?? 'clicked'}` };
    }
    case 'press_key': {
      const targetEl = el || (document.activeElement as HTMLElement) || document.body;
      const key = valStr || 'Enter';
      targetEl.focus?.();
      const eventOpts = { key, code: key, bubbles: true, cancelable: true };
      const KEvent = typeof KeyboardEvent !== 'undefined' ? KeyboardEvent : (typeof window !== 'undefined' ? (window as any).KeyboardEvent : null);
      if (KEvent) {
        targetEl.dispatchEvent(new KEvent('keydown', eventOpts));
        targetEl.dispatchEvent(new KEvent('keyup', eventOpts));
        if (typeof window !== 'undefined') {
          window.dispatchEvent(new KEvent('keydown', eventOpts));
          window.dispatchEvent(new KEvent('keyup', eventOpts));
        }
      }
      return { ok: true, detail: `pressed ${key}` };
    }
    case 'read_value':
    case 'get_state': {
      const v =
        el instanceof HTMLInputElement
          ? (el.type === 'checkbox' ? String(el.checked) : el.value)
          : el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement
            ? el.value
            : (el?.textContent || '').trim().slice(0, 120);
      return { ok: true, detail: `value="${v}"` };
    }
    default:
      return { ok: false, detail: `unknown action "${action}"` };
  }
}

export async function runUiAction(args: UiActionArgs = {}): Promise<string> {
  const steps: UiActionStep[] =
    Array.isArray(args.steps) && args.steps.length > 0 ? args.steps : [args];
  if (steps.length > 20) return 'Error: ui_action accepts at most 20 steps per call.';

  const stopOnError = args.stop_on_error !== false;
  const results: string[] = [];
  let lastScope: string | undefined;
  let allOk = true;

  for (let i = 0; i < steps.length; i++) {
    const step: UiActionStep = {
      ...steps[i],
      silent: steps[i]?.silent ?? args.silent,
    };
    const res = await executeSingleStep(step);
    results.push(`${i + 1}:${res.ok ? 'OK' : 'ERR'} ${res.detail}`);
    if (res.scope) lastScope = res.scope;
    if (!res.ok) {
      allOk = false;
      if (stopOnError) break;
    }
  }

  const out: string[] = [
    `${allOk ? 'OK' : 'Error: UI action incomplete'} (${results.length} step${results.length === 1 ? '' : 's'}): ${results.join(' | ')}`,
    `STATE: ${formatCompactWorkspaceState()}`,
  ];

  if (args.return_snapshot && typeof document !== 'undefined') {
    const resolved = await resolveScopeRoot(lastScope || 'active');
    if (resolved.root) {
      const controls = collectInteractiveControls(resolved.root, {
        tileId: resolved.tileId,
        paneId: resolved.paneId,
        limit: Math.max(4, Math.min(25, Number(args.snapshot_limit) || 12)),
      });
      if (controls.length > 0) {
        out.push(`UI (${resolved.label}):`);
        out.push(formatControlsCompact(controls));
      }
    }
  }

  return out.join('\n');
}

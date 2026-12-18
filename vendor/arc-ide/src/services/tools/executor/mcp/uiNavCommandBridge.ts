/**
 * uiNavCommandBridge.ts — Unified Client Execution Bridge for `<arc-ui>` (`window.ARC.*`), `<ui-nav>`, & `action:` Links
 *
 * Accepts full parameter payloads (target, tileId, pane_id, tab, sub_component, panel,
 * open_file, line, selector, ref, label, location, action, value, execute, highlight):
 *   1. Automatically un-minimizes & opens the Command Panel (unless `silent: true`)
 *   2. Opens `open_file` (with optional `:line` jump) inside the Command Panel
 *   3. Switches to the requested tile / ECAD tab / control panel / settings category / modal
 *   4. Waits briefly for React mounts, locates the target control by ref/selector/label,
 *      highlights it with a spotlight ring + breadcrumb badge, and executes if requested
 */

import { getFullscreenChatMinimized, setFullscreenChatMinimized } from '../../../fullscreenChatPrefs';
import { highlightUiElement } from './uiNavHighlight';
import { resolveElementByRefOrSelector } from './uiNavDomScanner';
import { findElementByLabelInDoc, runUiAction } from './uiNavExecutor';

export interface ArcUiNavCommand {
  action?: string;
  target?: string;
  tileId?: string;
  pane_id?: string;
  paneId?: string;
  tab?: string;
  sub_component?: string;
  subComponent?: string;
  panel?: string;
  open_file?: string;
  openFile?: string;
  file?: string;
  path?: string;
  line?: number;
  selector?: string;
  ref?: string;
  label?: string;
  location?: string;
  modalId?: string;
  settingsCategory?: string;
  value?: any;
  highlight?: boolean;
  execute?: boolean;
  silent?: boolean;
  steps?: any[];
}

function splitFileAndLine(rawPath: string): { path: string; line?: number } {
  const m = rawPath.match(/^(.*?):(\d+)$/);
  if (m && m[1] && !/^[a-zA-Z]$/.test(m[1])) {
    return { path: m[1], line: Number(m[2]) };
  }
  return { path: rawPath };
}

export function normalizeArcUiNavCommand(input: ArcUiNavCommand | string): ArcUiNavCommand {
  if (typeof input !== 'string') {
    const rawFile = input.open_file || input.openFile || input.file || input.path;
    const parsedFile = rawFile ? splitFileAndLine(String(rawFile)) : null;
    const target =
      input.target ||
      input.tileId ||
      input.modalId ||
      (input.settingsCategory ? `settings-${input.settingsCategory}` : undefined);

    return {
      ...input,
      target,
      pane_id: input.pane_id || input.paneId,
      sub_component: input.sub_component || input.subComponent,
      open_file: parsedFile?.path,
      line: input.line ?? parsedFile?.line,
    };
  }

  const trimmed = input.trim();
  if (trimmed.startsWith('{')) {
    try {
      return normalizeArcUiNavCommand(JSON.parse(trimmed));
    } catch {}
  }

  if (trimmed === 'open_control_panel') {
    return { target: 'control', tileId: 'control', action: 'navigate' };
  }

  if (/\.[a-zA-Z0-9_]+(?::\d+)?$/.test(trimmed) || trimmed.includes('/') || trimmed.includes('\\')) {
    const { path, line } = splitFileAndLine(trimmed);
    return { open_file: path, line, action: 'open' };
  }

  if (trimmed.includes(':')) {
    const [left, right] = trimmed.split(':');
    return { target: left, tab: right, sub_component: right, action: 'navigate' };
  }

  return { target: trimmed, action: 'navigate' };
}

export function parseActionHref(href: string): ArcUiNavCommand | null {
  if (!href || !/^action:/i.test(href)) return null;
  const body = decodeURIComponent(href.replace(/^action:/i, '').trim());
  if (!body) return null;

  if (body.startsWith('{')) {
    return normalizeArcUiNavCommand(body);
  }

  const qIdx = body.indexOf('?');
  if (qIdx !== -1) {
    const cmdName = body.slice(0, qIdx).trim();
    const qs = new URLSearchParams(body.slice(qIdx + 1));
    const cmd: ArcUiNavCommand = {};
    qs.forEach((v, k) => {
      (cmd as any)[k] = v === 'true' ? true : v === 'false' ? false : v;
    });
    if (cmd.line !== undefined) cmd.line = Number(cmd.line);
    if (cmdName === 'open_file' && cmd.path && !cmd.open_file) {
      cmd.open_file = cmd.path;
    } else if (cmdName && cmdName !== 'open_file' && !cmd.target) {
      cmd.target = cmdName;
    }
    return normalizeArcUiNavCommand(cmd);
  }

  return normalizeArcUiNavCommand(body);
}

const STANDALONE_CHROME_TARGETS = new Set([
  'settings', 'chat_toggle', 'command_panel_toggle', 'board_manager',
  'command_palette', 'new_project', 'import_project', 'shortcuts',
]);

async function waitForControl(
  cmd: ArcUiNavCommand,
  maxWaitMs = 520
): Promise<HTMLElement | null> {
  if (typeof document === 'undefined') return null;
  const queryTerm = cmd.ref || cmd.selector || cmd.label;
  if (!queryTerm) return null;

  const deadline = Date.now() + maxWaitMs;
  while (Date.now() <= deadline) {
    let hit: HTMLElement | null = null;
    if (cmd.ref) {
      hit = resolveElementByRefOrSelector(cmd.ref);
    } else if (cmd.selector) {
      hit = resolveElementByRefOrSelector(cmd.selector, document);
    }
    if (!hit && cmd.label) {
      hit = findElementByLabelInDoc(cmd.label, document);
    }
    if (hit) return hit;
    if (Date.now() >= deadline) break;
    await new Promise((r) => setTimeout(r, 40));
  }
  return null;
}

export async function executeArcUiNavCommand(
  rawInput: ArcUiNavCommand | string
): Promise<{ ok: boolean; result: string; highlighted: boolean }> {
  const cmd = normalizeArcUiNavCommand(rawInput);
  if (typeof window === 'undefined') {
    return { ok: false, result: 'window unavailable', highlighted: false };
  }

  if (Array.isArray(cmd.steps) && cmd.steps.length > 0) {
    const res = await runUiAction({ steps: cmd.steps, silent: cmd.silent });
    return { ok: res.startsWith('OK'), result: res, highlighted: false };
  }

  // Ensure Command Panel is visible when opening files, tiles, or locating Command Panel buttons
  const targetLow = String(cmd.target || '').toLowerCase();
  const isStandalone = !cmd.open_file && (STANDALONE_CHROME_TARGETS.has(targetLow) || targetLow.startsWith('settings-'));

  if (!cmd.silent && !isStandalone) {
    try {
      if (getFullscreenChatMinimized()) {
        setFullscreenChatMinimized(false);
      }
    } catch {}
    window.dispatchEvent(
      new CustomEvent('arc-auto-open-command-panel', {
        detail: cmd.open_file ? { path: cmd.open_file, line: cmd.line } : undefined,
      })
    );
  }

  // Step 1: Open file & navigate surface first (without executing click before mount finishes)
  const navResult = await runUiAction({
    action: 'navigate',
    target: cmd.target,
    tileId: cmd.tileId,
    pane_id: cmd.pane_id,
    tab: cmd.tab,
    sub_component: cmd.sub_component,
    panel: cmd.panel,
    open_file: cmd.open_file,
    line: cmd.line,
    value: cmd.line,
    silent: cmd.silent,
  } as any);

  // Step 2: Locate button/control in DOM, highlight it, and optionally execute explicit interaction
  let highlighted = false;
  const hasControlQuery = Boolean(cmd.ref || cmd.selector || cmd.label);
  if (hasControlQuery) {
    const el = await waitForControl(cmd);
    if (el) {
      if (cmd.highlight !== false) {
        highlightUiElement(el, {
          location: cmd.location || cmd.target || cmd.tileId,
          label: cmd.label || cmd.selector || cmd.ref,
        });
        highlighted = true;
      }

      const explicitVerb = String(cmd.action || '').toLowerCase();
      const shouldExec =
        Boolean(cmd.execute) ||
        ['click', 'dblclick', 'toggle', 'check', 'uncheck', 'fill', 'set', 'select', 'press_key', 'focus'].includes(explicitVerb);

      if (shouldExec) {
        const execVerb =
          explicitVerb && !['navigate', 'open', 'locate', 'highlight'].includes(explicitVerb)
            ? explicitVerb
            : 'click';
        const execRes = await runUiAction({
          action: execVerb,
          ref: cmd.ref,
          selector: cmd.selector,
          label: cmd.label,
          value: cmd.value,
          pane_id: cmd.pane_id,
          silent: cmd.silent,
        });
        return { ok: execRes.startsWith('OK'), result: execRes, highlighted };
      }
    }
  }

  return { ok: navResult.startsWith('OK'), result: navResult, highlighted };
}

if (typeof window !== 'undefined') {
  (window as any).__arcExecUiNav__ = executeArcUiNavCommand;
}

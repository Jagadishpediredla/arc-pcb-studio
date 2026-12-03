import { invoke } from '@tauri-apps/api/core';

export const OPENCODE_BROWSE_EXTENSION_ID = 'mfnicocicmmlkpjnaffgihfjhdgjkdjg';
export const OPENCODE_BROWSE_WEBSTORE_URL = `https://chromewebstore.google.com/detail/${OPENCODE_BROWSE_EXTENSION_ID}`;
export const OPENCODE_BROWSE_RELAY_ENDPOINT = 'http://127.0.0.1:19988';

export const OPENCODE_BROWSE_TOOLS = new Set([
  'execute',
  'status',
  'session_new',
  'session_allowlist',
  'session_list',
  'session_use',
  'session_reset',
  'session_delete',
  'session_adopt',
  'network',
  'recording',
  'tabs_cleanup',
]);

export const MODERN_BROWSE_ACTIONS = new Set([
  'tabs',
  'navigate',
  'snapshot',
  'click',
  'fill',
  'type',
  'press',
  'select',
  'hover',
  'scroll',
  'eval',
  'wait_for',
  'screenshot',
]);

export interface BrowserActionStep {
  type:
    | 'goto'
    | 'wait'
    | 'waitForTimeout'
    | 'waitForSelector'
    | 'click'
    | 'fill'
    | 'type'
    | 'press'
    | 'select'
    | 'hover'
    | 'scroll'
    | 'snapshot'
    | 'extract';
  url?: string;
  selector?: string;
  ref?: string;
  value?: string | boolean;
  key?: string;
  ms?: number;
  timeoutMs?: number;
  dx?: number;
  dy?: number;
  script?: string;
}

export interface ExternalBrowseSetupStatus {
  installed: boolean;
  executable: string;
  version: string | null;
  relayRunning: boolean;
  relayEndpoint: string;
  extensionConnected: boolean;
  pairingState: string;
  browsers: Array<{ id?: string; name?: string; default?: boolean; connected?: boolean; version?: string; tabs?: number }>;
  tabsCount: number;
  extensionInstallUrl: string;
  pairingCode?: string | null;
  nextStep: string | null;
  rawError?: string;
}

const createdTabs = new Map<string, number>();
const embeddedAllowlists = new Map<string, string[]>();
const embeddedNetworkActive = new Set<string>();

let activeExternalTabId: string | number | null = null;
let externalAllowedOrigins: string[] = [];

export function resetBrowserToolSession(): void {
  createdTabs.clear();
  embeddedAllowlists.clear();
  embeddedNetworkActive.clear();
  activeExternalTabId = null;
  externalAllowedOrigins = [];
}

export function canHandleMcpBrowserTool(toolName: string): boolean {
  const isPrefixed = /^(?:mcp__(?:arc-browser|browse)__|(?:arc-browser|browse):|mcp:(?:arc-browser|browse):)/.test(
    toolName
  );
  const clean = stripBrowserPrefix(toolName);
  if (OPENCODE_BROWSE_TOOLS.has(clean)) return true;
  return isPrefixed && MODERN_BROWSE_ACTIONS.has(clean);
}

export function stripBrowserPrefix(toolName: string): string {
  return String(toolName || '').replace(
    /^(?:mcp__(?:arc-browser|browse)__|mcp:(?:arc-browser|browse):|(?:arc-browser|browse):)/,
    ''
  );
}

export function normalizeUrlForComparison(rawUrl: string): string {
  try {
    const u = new URL(rawUrl.trim());
    const proto = u.protocol === 'http:' ? 'https:' : u.protocol;
    const host = u.hostname.toLowerCase().replace(/^www\./, '');
    const port = u.port ? `:${u.port}` : '';
    const pathname = u.pathname === '/' ? '' : u.pathname.replace(/\/+$/, '');
    return `${proto}//${host}${port}${pathname}${u.search}`;
  } catch {
    return rawUrl.trim().replace(/\/+$/, '');
  }
}

export function urlsMatchLoosely(actualUrl?: string, expectedUrl?: string): boolean {
  if (!actualUrl || !expectedUrl) return false;
  if (actualUrl === expectedUrl) return true;
  return normalizeUrlForComparison(actualUrl) === normalizeUrlForComparison(expectedUrl);
}

export function matchesDomainAllowlist(urlStr: string, allowedOrigins: string[]): boolean {
  if (!allowedOrigins || allowedOrigins.length === 0) return true;
  let parsed: URL;
  try {
    parsed = new URL(urlStr);
  } catch {
    return false;
  }
  const hostname = parsed.hostname.toLowerCase();
  const origin = parsed.origin.toLowerCase();

  for (const rawRule of allowedOrigins) {
    const rule = String(rawRule || '').trim().toLowerCase();
    if (!rule) continue;
    if (rule === '*' || rule === '*/*') return true;
    if (rule.startsWith('http://') || rule.startsWith('https://')) {
      try {
        const ruleUrl = new URL(rule);
        if (origin === ruleUrl.origin.toLowerCase()) return true;
      } catch {}
    }
    const cleanHostRule = rule.replace(/^https?:\/\//, '').split('/')[0] || '';
    if (cleanHostRule.startsWith('*.')) {
      const suffix = cleanHostRule.slice(2);
      if (hostname === suffix || hostname.endsWith(`.${suffix}`)) return true;
    } else if (hostname === cleanHostRule) {
      return true;
    }
  }
  return false;
}

function isIdeRenderer(url: URL): boolean {
  return (
    url.protocol === 'tauri:' ||
    url.hostname === 'tauri.localhost' ||
    url.hostname.endsWith('.tauri.localhost') ||
    (['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) && url.port === '1420')
  );
}

function navigationUrl(rawUrl: string, tabId?: string): string {
  const input = String(rawUrl || '').trim();
  const url = new URL(/^https?:\/\//i.test(input) ? input : `https://${input}`);
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('Only http and https URLs are allowed.');
  }
  if (isIdeRenderer(url)) {
    throw new Error('Blocked navigation to Arc IDE internal URL.');
  }
  const finalUrl = url.toString();
  const activeAllowlist = (tabId && embeddedAllowlists.get(tabId)) || embeddedAllowlists.get('*') || [];
  if (activeAllowlist.length > 0 && !matchesDomainAllowlist(finalUrl, activeAllowlist)) {
    throw new Error(
      `Blocked by session_allowlist: '${url.hostname}' is not permitted by [${activeAllowlist.join(', ')}].`
    );
  }
  return finalUrl;
}

/**
 * React 16-19 safe native value setter + selector helper exported for both live CDP injection and JSDOM unit tests.
 */
export function buildNativeSetValueSnippet(): string {
  return `
    const setNativeFormValue = (el, rawVal) => {
      if (!el) return;
      const tag = (el.tagName || '').toLowerCase();
      if (tag === 'input' && (el.type === 'checkbox' || el.type === 'radio')) {
        const desired = typeof rawVal === 'boolean' ? rawVal : String(rawVal).toLowerCase() !== 'false';
        const desc = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'checked');
        if (desc && typeof desc.set === 'function') desc.set.call(el, desired);
        else el.checked = desired;
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
        return;
      }
      if (tag === 'select') {
        const strVal = String(rawVal ?? '');
        const opts = Array.from(el.options || []);
        const match = opts.find(o => o.value === strVal || (o.textContent || '').trim() === strVal);
        const resolved = match ? match.value : strVal;
        const desc = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value');
        if (desc && typeof desc.set === 'function') desc.set.call(el, resolved);
        else el.value = resolved;
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
        return;
      }
      if (el.isContentEditable) {
        if (typeof el.focus === 'function') el.focus();
        el.textContent = String(rawVal ?? '');
        el.dispatchEvent(new Event('input', { bubbles: true }));
        return;
      }
      const strVal = String(rawVal ?? '');
      if (typeof el.focus === 'function') el.focus();
      const proto = tag === 'textarea' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const desc = Object.getOwnPropertyDescriptor(proto, 'value');
      if (desc && typeof desc.set === 'function') desc.set.call(el, strVal);
      else el.value = strVal;
      try {
        el.dispatchEvent(new InputEvent('input', { bubbles: true, data: strVal, inputType: 'insertText' }));
      } catch {
        el.dispatchEvent(new Event('input', { bubbles: true }));
      }
      el.dispatchEvent(new Event('change', { bubbles: true }));
    };
  `;
}

/**
 * Shared DOM snapshot & deterministic selector script usable both standalone (`status` / `snapshot`)
 * and inside `executeEmbedded` (`await snapshot()`).
 */
export const SNAPSHOT_CORE_FN_SOURCE = `
function __arcBuildSnapshot(opts) {
  const options = opts && typeof opts === 'object' ? opts : {};
  const limit = Number.isFinite(Number(options.limit)) ? Math.max(1, Math.min(80, Number(options.limit))) : 35;
  const findPattern = options.find instanceof RegExp
    ? options.find
    : (typeof options.find === 'string' && options.find.trim() ? new RegExp(options.find.trim().replace(/[.*+?^$()|[\\]\\\\]/g, '\\\\$&'), 'i') : null);

  const isVisible = (el) => {
    if (!el || el.nodeType !== 1) return false;
    try {
      const style = window.getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') return false;
      const rect = el.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    } catch {
      return true;
    }
  };

  const escapeAttr = (val) => String(val).replace(/\\\\/g, '\\\\\\\\').replace(/"/g, '\\\\"');

  const computeSelector = (el) => {
    if (el.id && /^[A-Za-z_][\\w-]*$/.test(el.id) && document.querySelectorAll('#' + el.id).length === 1) {
      return '#' + el.id;
    }
    const testId = el.getAttribute('data-testid');
    if (testId) {
      const s = '[data-testid="' + escapeAttr(testId) + '"]';
      if (document.querySelectorAll(s).length === 1) return s;
    }
    const nameAttr = el.getAttribute('name');
    if (nameAttr) {
      const s = el.tagName.toLowerCase() + '[name="' + escapeAttr(nameAttr) + '"]';
      if (document.querySelectorAll(s).length === 1) return s;
    }
    const aria = el.getAttribute('aria-label');
    if (aria) {
      const s = el.tagName.toLowerCase() + '[aria-label="' + escapeAttr(aria) + '"]';
      if (document.querySelectorAll(s).length === 1) return s;
    }
    const tag = el.tagName.toLowerCase();
    const parts = [];
    let cur = el;
    for (let depth = 0; cur && cur.nodeType === 1 && depth < 3; depth++) {
      const t = cur.tagName.toLowerCase();
      if (cur.id && /^[A-Za-z_][\\w-]*$/.test(cur.id)) {
        parts.unshift('#' + cur.id);
        break;
      }
      const parent = cur.parentElement;
      if (!parent) {
        parts.unshift(t);
        break;
      }
      const siblings = Array.from(parent.children).filter(c => c.tagName === cur.tagName);
      const idx = siblings.indexOf(cur) + 1;
      parts.unshift(siblings.length > 1 ? (t + ':nth-of-type(' + idx + ')') : t);
      cur = parent;
    }
    return parts.join(' > ') || tag;
  };

  const rawControls = Array.from(document.querySelectorAll(
    'button, a[href], input:not([type="hidden"]), textarea, select, [role="button"], [role="link"], [role="tab"], [role="menuitem"], [role="checkbox"], [role="switch"], [contenteditable="true"]'
  ));

  const elements = [];
  const refSelectors = {};
  let refCounter = 1;
  for (const el of rawControls) {
    if (!isVisible(el)) continue;
    const tag = el.tagName.toLowerCase();
    const role = el.getAttribute('role') || undefined;
    const type = el.getAttribute('type') || undefined;
    const labelText = (
      el.innerText ||
      el.textContent ||
      el.getAttribute('aria-label') ||
      el.getAttribute('placeholder') ||
      el.getAttribute('title') ||
      el.getAttribute('name') ||
      ''
    ).replace(/\\s+/g, ' ').trim().slice(0, 60);

    if (findPattern) {
      const hay = [labelText, role, type, el.getAttribute('href'), el.getAttribute('name'), el.id].filter(Boolean).join(' ');
      if (!findPattern.test(hay)) continue;
    }

    const refId = 'e' + refCounter++;
    const sel = computeSelector(el);
    try { el.setAttribute('data-arc-ref', refId); } catch {}
    refSelectors[refId] = sel;

    const item = {
      ref: refId,
      selector: sel,
      tag,
    };
    if (role) item.role = role;
    if (type) item.type = type;
    if (labelText) item.text = labelText;
    if (tag === 'input' || tag === 'textarea' || tag === 'select') {
      const rawVal = type === 'password' ? (el.value ? '***' : '') : String(el.value ?? '').slice(0, 60);
      if (rawVal) item.value = rawVal;
      const ph = el.getAttribute('placeholder');
      if (ph) item.placeholder = ph.slice(0, 50);
    }
    if (tag === 'a') {
      const href = el.getAttribute('href');
      if (href) item.href = href.slice(0, 120);
    }
    if (el.checked === true) item.checked = true;
    if (el.disabled === true || el.getAttribute('aria-disabled') === 'true') item.disabled = true;

    elements.push(item);
    if (elements.length >= limit) break;
  }

  const headings = Array.from(document.querySelectorAll('h1, h2, h3'))
    .map(el => (el.innerText || el.textContent || '').replace(/\\s+/g, ' ').trim())
    .filter(Boolean)
    .slice(0, 8);

  const snippet = (document.body?.innerText || document.body?.textContent || '')
    .replace(/\\s+/g, ' ')
    .trim()
    .slice(0, 300);

  try { window.__arcRefSelectors = refSelectors; } catch {}
  return {
    title: document.title,
    url: location.href,
    readyState: document.readyState,
    headings,
    interactive_elements: elements,
    content_snippet: snippet,
  };
}
`;

export const STATUS_SCRIPT = `(() => {
  ${SNAPSHOT_CORE_FN_SOURCE}
  return __arcBuildSnapshot({ limit: 25 });
})()`;

function formatEmbeddedRuntimeScript(script: string): string {
  const trimmed = String(script || '').trim();
  const shouldAutoReturn =
    trimmed.length > 0 &&
    !/\breturn\b/.test(trimmed) &&
    !trimmed.includes('\n') &&
    !trimmed.includes(';') &&
    !/^(?:const|let|var|for|while|if|throw|try|function|class|import|export)\b/.test(trimmed);

  const body = shouldAutoReturn
    ? `return (${trimmed.replace(/^\s*await\s+/, 'await ')});`
    : trimmed;

  return `(async () => {
    ${buildNativeSetValueSnippet()}
    ${SNAPSHOT_CORE_FN_SOURCE}

    const resolveTarget = (target) => {
      if (!target) return null;
      if (typeof target === 'string') return document.querySelector(target);
      return target;
    };

    const mustElement = (selector) => {
      const el = resolveTarget(selector);
      if (!el) throw new Error('Element not found: ' + selector);
      return el;
    };

    const isElVisible = (el) => {
      if (!el) return false;
      try {
        const s = window.getComputedStyle(el);
        if (s.display === 'none' || s.visibility === 'hidden' || s.opacity === '0') return false;
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      } catch {
        return true;
      }
    };

    const sleep = (ms) => new Promise(resolve => setTimeout(resolve, Math.max(0, Number(ms) || 0)));

    const waitForSelectorImpl = async (selectorOrFn, opts = {}) => {
      const timeoutMs = Number(opts?.timeoutMs ?? opts?.timeout ?? 5000);
      const state = opts?.state || 'visible';
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        const el = typeof selectorOrFn === 'function' ? selectorOrFn() : document.querySelector(selectorOrFn);
        if (state === 'detached') {
          if (!el) return null;
        } else if (state === 'hidden') {
          if (!el || !isElVisible(el)) return null;
        } else if (state === 'attached') {
          if (el) return el;
        } else {
          if (el && isElVisible(el)) return el;
        }
        await sleep(50);
      }
      throw new Error('Timeout (' + timeoutMs + 'ms) waiting for selector: ' + String(selectorOrFn));
    };

    const makeLocator = (resolverFn, desc) => {
      const queryAll = () => {
        try { return Array.from(resolverFn() || []); } catch { return []; }
      };
      const firstEl = () => {
        const el = queryAll()[0];
        if (!el) throw new Error('Element not found: ' + desc);
        return el;
      };
      const ensureEnabled = (el) => {
        if (el.disabled === true || el.getAttribute?.('aria-disabled') === 'true') {
          throw new Error('Element is disabled: ' + desc);
        }
        el.scrollIntoView?.({ block: 'center', inline: 'center' });
        return el;
      };
      const self = {
        click: async () => { const el = ensureEnabled(firstEl()); el.click(); },
        dblclick: async () => { const el = ensureEnabled(firstEl()); el.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); },
        fill: async (val) => { const el = ensureEnabled(firstEl()); setNativeFormValue(el, val); },
        clear: async () => { const el = ensureEnabled(firstEl()); setNativeFormValue(el, ''); },
        type: async (val) => { const el = ensureEnabled(firstEl()); el.focus?.(); const cur = String(el.value || ''); setNativeFormValue(el, cur + String(val ?? '')); },
        press: async (key) => { const el = ensureEnabled(firstEl()); el.focus?.(); dispatchKeyEvents(el, key); },
        selectOption: async (val) => { const el = ensureEnabled(firstEl()); setNativeFormValue(el, val); },
        check: async () => { const el = ensureEnabled(firstEl()); if (!el.checked) setNativeFormValue(el, true); },
        uncheck: async () => { const el = ensureEnabled(firstEl()); if (el.checked) setNativeFormValue(el, false); },
        hover: async () => {
          const el = firstEl();
          el.scrollIntoView?.({ block: 'center', inline: 'center' });
          el.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
          el.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }));
          el.dispatchEvent(new MouseEvent('mousemove', { bubbles: true }));
        },
        textContent: async () => firstEl().textContent,
        innerText: async () => firstEl().innerText ?? firstEl().textContent,
        innerHTML: async () => firstEl().innerHTML,
        inputValue: async () => String(firstEl().value ?? ''),
        getAttribute: async (attr) => firstEl().getAttribute(attr),
        isVisible: async () => { const el = queryAll()[0]; return Boolean(el && isElVisible(el)); },
        isChecked: async () => Boolean(firstEl().checked),
        isDisabled: async () => Boolean(firstEl().disabled),
        count: async () => queryAll().length,
        waitFor: async (opts = {}) => waitForSelectorImpl(() => queryAll()[0] || null, opts),
        first: () => makeLocator(() => { const a = queryAll(); return a.length ? [a[0]] : []; }, desc + ' >> first'),
        last: () => makeLocator(() => { const a = queryAll(); return a.length ? [a[a.length - 1]] : []; }, desc + ' >> last'),
        nth: (i) => makeLocator(() => { const a = queryAll(); return a[i] ? [a[i]] : []; }, desc + ' >> nth=' + i),
      };
      return self;
    };

    const dispatchKeyEvents = (el, key) => {
      const target = el || document.activeElement || document.body;
      const evInit = { key: String(key), code: String(key), bubbles: true, cancelable: true };
      target.dispatchEvent(new KeyboardEvent('keydown', evInit));
      target.dispatchEvent(new KeyboardEvent('keypress', evInit));
      target.dispatchEvent(new KeyboardEvent('keyup', evInit));
      if (String(key) === 'Enter' && target.form) {
        if (typeof target.form.requestSubmit === 'function') target.form.requestSubmit();
        else target.form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      }
    };

    const matchName = (el, name) => {
      if (!name) return true;
      const text = (el.innerText || el.textContent || el.getAttribute('aria-label') || el.getAttribute('title') || el.value || '').trim();
      return name instanceof RegExp ? name.test(text) : text.toLowerCase().includes(String(name).toLowerCase());
    };

    const page = {
      url: () => location.href,
      title: () => document.title,
      content: () => document.documentElement?.outerHTML || '',
      evaluate: (fn, arg) => (typeof fn === 'function' ? fn(arg) : eval(String(fn))),
      $eval: (sel, fn, arg) => fn(mustElement(sel), arg),
      $$eval: (sel, fn, arg) => fn(Array.from(document.querySelectorAll(sel)), arg),
      waitForTimeout: (ms) => sleep(ms),
      wait: (ms) => sleep(ms),
      waitForSelector: (sel, opts) => waitForSelectorImpl(sel, opts),
      waitForLoadState: async () => {
        const deadline = Date.now() + 5000;
        while (document.readyState === 'loading' && Date.now() < deadline) await sleep(50);
      },
      waitForURL: async (matcher, opts = {}) => {
        const timeoutMs = Number(opts?.timeoutMs ?? 5000);
        const deadline = Date.now() + timeoutMs;
        while (Date.now() < deadline) {
          const cur = location.href;
          if (typeof matcher === 'function' && matcher(new URL(cur))) return cur;
          if (matcher instanceof RegExp && matcher.test(cur)) return cur;
          if (typeof matcher === 'string' && (cur.includes(matcher) || cur === matcher)) return cur;
          await sleep(80);
        }
        throw new Error('Timeout waiting for URL: ' + String(matcher));
      },
      click: async (sel) => { await makeLocator(() => document.querySelectorAll(sel), sel).click(); },
      fill: async (sel, value) => { setNativeFormValue(mustElement(sel), value); },
      type: async (sel, text) => { await makeLocator(() => document.querySelectorAll(sel), sel).type(text); },
      press: async (selOrKey, maybeKey) => {
        if (maybeKey !== undefined) dispatchKeyEvents(mustElement(selOrKey), maybeKey);
        else dispatchKeyEvents(document.activeElement || document.body, selOrKey);
      },
      selectOption: async (sel, val) => { setNativeFormValue(mustElement(sel), val); },
      check: async (sel) => { setNativeFormValue(mustElement(sel), true); },
      uncheck: async (sel) => { setNativeFormValue(mustElement(sel), false); },
      hover: async (sel) => { await makeLocator(() => document.querySelectorAll(sel), sel).hover(); },
      text: async (sel) => (mustElement(sel).innerText || mustElement(sel).textContent || '').trim(),
      textContent: async (sel) => mustElement(sel).textContent,
      innerText: async (sel) => mustElement(sel).innerText ?? mustElement(sel).textContent,
      exists: async (sel) => Boolean(document.querySelector(sel)),
      isVisible: async (sel) => isElVisible(document.querySelector(sel)),
      inputValue: async (sel) => String(mustElement(sel).value ?? ''),
      locator: (sel) => makeLocator(() => document.querySelectorAll(sel), sel),
      getByRole: (role, opts = {}) => makeLocator(() => {
        const roleMap = { button: 'button, [role="button"], input[type="submit"], input[type="button"]', link: 'a[href], [role="link"]', textbox: 'input:not([type]), input[type="text"], input[type="email"], input[type="search"], input[type="password"], textarea, [role="textbox"]', heading: 'h1, h2, h3, h4, h5, h6, [role="heading"]', checkbox: 'input[type="checkbox"], [role="checkbox"]', tab: '[role="tab"]' };
        const q = roleMap[String(role).toLowerCase()] || ('[role="' + role + '"]');
        return Array.from(document.querySelectorAll(q)).filter(el => matchName(el, opts?.name));
      }, 'role=' + role),
      getByText: (text, opts = {}) => makeLocator(() => {
        const needle = String(text);
        return Array.from(document.querySelectorAll('*')).filter(el => {
          if (el.children.length > 0 && !['BUTTON', 'A', 'SPAN', 'P', 'H1', 'H2', 'H3', 'LABEL'].includes(el.tagName)) return false;
          const t = (el.innerText || el.textContent || '').trim();
          return opts?.exact ? t === needle : t.toLowerCase().includes(needle.toLowerCase());
        });
      }, 'text=' + text),
      getByLabel: (label) => makeLocator(() => {
        const needle = String(label).toLowerCase();
        const labels = Array.from(document.querySelectorAll('label')).filter(l => (l.textContent || '').toLowerCase().includes(needle));
        const res = [];
        for (const l of labels) {
          if (l.htmlFor) { const t = document.getElementById(l.htmlFor); if (t) res.push(t); }
          const nested = l.querySelector('input, textarea, select');
          if (nested) res.push(nested);
        }
        for (const el of Array.from(document.querySelectorAll('[aria-label]'))) {
          if ((el.getAttribute('aria-label') || '').toLowerCase().includes(needle)) res.push(el);
        }
        return res;
      }, 'label=' + label),
      getByPlaceholder: (ph) => makeLocator(() => {
        const needle = String(ph).toLowerCase();
        return Array.from(document.querySelectorAll('[placeholder]')).filter(el => (el.getAttribute('placeholder') || '').toLowerCase().includes(needle));
      }, 'placeholder=' + ph),
      getByTestId: (id) => makeLocator(() => document.querySelectorAll('[data-testid="' + String(id) + '"]'), 'testid=' + id),
      keyboard: {
        press: async (key) => dispatchKeyEvents(document.activeElement || document.body, key),
        type: async (text) => {
          const el = document.activeElement;
          if (el && ('value' in el || el.isContentEditable)) setNativeFormValue(el, String(el.value || '') + String(text ?? ''));
        },
      },
      mouse: { wheel: (x, y) => window.scrollBy(Number(x) || 0, Number(y) || 0) },
      goBack: () => window.history.back(),
      goForward: () => window.history.forward(),
      reload: () => window.location.reload(),
      snapshot: async (opts) => __arcBuildSnapshot(opts),
      ref: (refId) => makeLocator(() => document.querySelectorAll('[data-arc-ref="' + String(refId).trim() + '"]'), 'ref=' + refId),
    };

    const snapshot = async (opts) => __arcBuildSnapshot(opts);
    const ref = (refId) => {
      const id = String(refId).trim();
      return makeLocator(() => {
        const direct = document.querySelectorAll('[data-arc-ref="' + id + '"]');
        if (direct.length > 0) return direct;
        const fallbackSel = window.__arcRefSelectors && window.__arcRefSelectors[id];
        if (fallbackSel) {
          const healed = document.querySelectorAll(fallbackSel);
          if (healed.length > 0) {
            try { healed[0].setAttribute('data-arc-ref', id); } catch {}
            return healed;
          }
        }
        return [];
      }, 'ref=' + id + ' (run snapshot() if DOM changed)');
    };

    const browse = {
      snapshot: async (opts) => snapshot(opts),
      click: async (a) => {
        if (a?.ref) return await ref(a.ref).click();
        return await page.click(a?.selector || a);
      },
      fill: async (a) => {
        if (a?.ref) return await ref(a.ref).fill(a.value);
        return await page.fill(a?.selector, a?.value);
      },
      type: async (a) => {
        if (a?.ref) return await ref(a.ref).type(a.text ?? a.value);
        return await page.type(a?.selector, a?.text ?? a?.value);
      },
      press: async (a) => {
        if (a?.ref) return await ref(a.ref).press(a.key);
        return await page.press(a?.selector ? a.selector : a?.key, a?.selector ? a?.key : undefined);
      },
      select: async (a) => {
        if (a?.ref) return await ref(a.ref).selectOption(a.value ?? a.label);
        return await page.selectOption(a?.selector, a?.value ?? a?.label);
      },
      hover: async (a) => {
        if (a?.ref) return await ref(a.ref).hover();
        return await page.hover(a?.selector);
      },
      scroll: async (a) => page.mouse.wheel(a?.deltaX ?? 0, a?.deltaY ?? 0),
      eval: async (a) => typeof a?.code === 'string' ? eval(a.code) : (typeof a === 'function' ? a() : null),
      wait_for: async (a) => {
        if (a?.selector) return await page.waitForSelector(a.selector, { timeoutMs: a.timeoutMs });
        if (a?.ref) return await ref(a.ref).waitFor({ timeoutMs: a.timeoutMs });
        if (a?.url) return await page.waitForURL(a.url, { timeoutMs: a.timeoutMs });
        return await sleep(a?.ms ?? 300);
      },
      network: async () => ({
        url: location.href,
        resources: performance.getEntriesByType('resource').slice(-40).map(item => ({
          url: item.name, type: item.initiatorType, duration_ms: Math.round(item.duration), status: item.responseStatus || undefined
        }))
      }),
    };

    ${body}
  })()`;
}

function parseTabsState() {
  const tabsRaw = localStorage.getItem('arc:browser_tabs_v2');
  const tabs: Array<{ id: string; url: string; title: string }> = tabsRaw ? JSON.parse(tabsRaw) : [];
  const activeTabId = localStorage.getItem('arc:browser_active_tab_id_v2') || tabs[0]?.id || 'tab-1';
  return { tabs, activeTabId };
}

function ensureBrowserWorkspaceActive() {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  const tile = document.querySelector<HTMLElement>('#tile-browser, [data-tile-id="browser"]');
  if (tile && !tile.classList.contains('active') && tile.getAttribute('aria-selected') !== 'true') {
    tile.click();
  }
  window.dispatchEvent(new CustomEvent('arc-open-browser-workspace'));
}

async function fetchAllCdpTargets(): Promise<any[]> {
  try {
    const nativeTargets = await invoke<any[]>('fetch_cdp_targets');
    if (Array.isArray(nativeTargets) && nativeTargets.length > 0) {
      return nativeTargets;
    }
  } catch {}
  for (const host of ['127.0.0.1', '[::1]']) {
    try {
      const res = await fetch(`http://${host}:9422/json`, { signal: AbortSignal.timeout(1500) });
      if (res.ok) {
        const list = await res.json();
        if (Array.isArray(list)) return list;
      }
    } catch {}
  }
  throw new Error('Arc Browser CDP endpoint is not reachable on port 9422.');
}

async function evaluateCdpWithRecovery(
  tabId: string,
  initialWsUrl: string,
  expression: string,
  timeoutMs = 10000
): Promise<any> {
  try {
    return await evaluateCdp(initialWsUrl, expression, timeoutMs);
  } catch (err: any) {
    const msg = String(err?.message || err || '');
    const isTransient =
      msg.includes('closed unexpectedly') ||
      msg.includes('Execution context was destroyed') ||
      msg.includes('Cannot find context with specified id');
    if (!isTransient) throw err;
    await new Promise(resolve => setTimeout(resolve, 250));
    const settled = await waitForBrowserTab(tabId);
    return await evaluateCdp(settled.webSocketDebuggerUrl, expression, timeoutMs);
  }
}

async function evaluateCdp(wsUrl: string, expression: string, timeoutMs = 8000): Promise<any> {
  return await new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    const timer = setTimeout(() => finish(new Error(`Browser script execution timed out after ${timeoutMs}ms.`)), timeoutMs);
    function finish(error: unknown, value?: any) {
      clearTimeout(timer);
      ws.onclose = null;
      try {
        ws.close();
      } catch {}
      if (error) reject(error);
      else resolve(value);
    }
    ws.onopen = () =>
      ws.send(
        JSON.stringify({
          id: 1,
          method: 'Runtime.evaluate',
          params: { expression, awaitPromise: true, returnByValue: true },
        })
      );
    ws.onmessage = event => {
      try {
        const message = JSON.parse(String(event.data));
        if (message.id !== 1) return;
        const ex = message.result?.exceptionDetails;
        const error =
          message.error?.message ||
          ex?.exception?.description ||
          ex?.exception?.value ||
          ex?.text;
        finish(error ? new Error(String(error)) : null, message.result?.result?.value);
      } catch (error) {
        finish(error);
      }
    };
    ws.onerror = () => finish(new Error('Failed to connect to Arc Browser CDP socket.'));
    ws.onclose = () => finish(new Error('Arc Browser CDP connection closed unexpectedly.'));
  });
}

function dispatchTabEvent<T>(event: string, detail: Record<string, any>): T | undefined {
  let result: T | undefined;
  window.dispatchEvent(
    new CustomEvent(event, {
      detail: {
        ...detail,
        complete: (value: T) => {
          result = value;
        },
      },
    })
  );
  return result;
}

export async function openBrowserView(): Promise<void> {
  if (dispatchTabEvent<boolean>('arc-browser-ready', {})) return;
  ensureBrowserWorkspaceActive();
  for (let attempt = 0; attempt < 40; attempt++) {
    await new Promise(resolve => setTimeout(resolve, 100));
    if (dispatchTabEvent<boolean>('arc-browser-ready', {})) return;
  }
  throw new Error('The Arc Browser view did not mount.');
}

async function getVisibleBrowserTarget(tabId: string) {
  const marker = `arc_${crypto.randomUUID()}`;
  const tabUrl = await invoke<string>('embedded_browser_get_url', { tabId });
  if (isIdeRenderer(new URL(tabUrl))) {
    throw new Error('The Arc IDE renderer is unavailable for browser automation.');
  }
  const allTargets = (await fetchAllCdpTargets()).filter(
    target =>
      target.type === 'page' &&
      /^wss?:\/\/(127\.0\.0\.1|localhost|\[::1\]):9422\//.test(target.webSocketDebuggerUrl)
  );
  let candidates = allTargets.filter(target => target.url === tabUrl);
  if (candidates.length === 0) {
    candidates = allTargets.filter(target => urlsMatchLoosely(target.url, tabUrl));
  }
  if (!candidates.length) {
    throw new Error(`The active Arc Browser tab (${tabId}) has no CDP endpoint on :9422.`);
  }
  await invoke('embedded_browser_eval', { tabId, script: `window[${JSON.stringify(marker)}] = true;` });
  const matches = await Promise.all(
    candidates.map(async target => {
      try {
        const match = await evaluateCdp(
          target.webSocketDebuggerUrl,
          `(() => { const key = ${JSON.stringify(marker)}; const found = window[key] === true; delete window[key]; return found; })()`,
          800
        );
        return match ? target : undefined;
      } catch {
        return undefined;
      }
    })
  );
  const matchesForTab = matches.filter(Boolean);
  if (matchesForTab.length !== 1) {
    throw new Error(`Could not uniquely identify the active Arc Browser tab (${tabId}).`);
  }
  return matchesForTab[0];
}

async function waitForBrowserTab(tabId: string, expectedUrl?: string, previousUrl?: string) {
  const start = Date.now();
  const deadline = start + 12000;
  let lastError: unknown;
  do {
    try {
      const target = await getVisibleBrowserTarget(tabId);
      const page = await evaluateCdp(
        target.webSocketDebuggerUrl,
        '({ url: location.href, title: document.title, readyState: document.readyState, hasContent: Boolean(document.body && (document.body.children.length > 0 || (document.body.innerText || "").trim().length > 0)) })',
        900
      );
      const tabUrl = parseTabsState().tabs.find(tab => tab.id === tabId)?.url;
      const elapsed = Date.now() - start;
      const isComplete = page.readyState === 'complete';
      const isInteractiveSettled = page.readyState === 'interactive' && page.hasContent && elapsed > 4500;
      const urlMatched =
        !expectedUrl ||
        urlsMatchLoosely(page.url, expectedUrl) ||
        (urlsMatchLoosely(page.url, tabUrl) && !urlsMatchLoosely(page.url, previousUrl));

      if ((isComplete || isInteractiveSettled) && urlMatched) {
        return { ...target, url: page.url, title: page.title };
      }
    } catch (error) {
      lastError = error;
    }
    await new Promise(resolve => setTimeout(resolve, 120));
  } while (Date.now() < deadline);
  throw new Error(
    lastError instanceof Error ? lastError.message : `The browser tab did not finish loading${expectedUrl ? `: ${expectedUrl}` : ''}.`
  );
}

function normalizeWaitForSpec(waitFor: any): { selector?: string; text?: string; url?: string; timeoutMs?: number } | null {
  if (!waitFor) return null;
  if (typeof waitFor === 'string') return { selector: waitFor };
  if (typeof waitFor === 'object') return waitFor;
  return null;
}

function buildWaitForSnippet(spec: { selector?: string; text?: string; url?: string; timeoutMs?: number }): string {
  const timeoutMs = Number(spec.timeoutMs ?? 5000);
  const parts: string[] = [];
  if (spec.url) parts.push(`await page.waitForURL(${JSON.stringify(spec.url)}, { timeoutMs: ${timeoutMs} });`);
  if (spec.selector) parts.push(`await page.waitForSelector(${JSON.stringify(spec.selector)}, { timeoutMs: ${timeoutMs} });`);
  if (spec.text) {
    parts.push(`await page.getByText(${JSON.stringify(spec.text)}).waitFor({ timeoutMs: ${timeoutMs} });`);
  }
  return parts.join('\n');
}

function buildActionStepSnippet(step: BrowserActionStep): string {
  const target = step.ref ? `ref(${JSON.stringify(step.ref)})` : step.selector ? `page.locator(${JSON.stringify(step.selector)})` : null;
  switch (step.type) {
    case 'wait':
    case 'waitForTimeout':
      return `await page.waitForTimeout(${Number(step.ms ?? 300)});`;
    case 'waitForSelector':
      if (step.ref) return `await ref(${JSON.stringify(step.ref)}).waitFor({ timeoutMs: ${Number(step.timeoutMs ?? 5000)} });`;
      return `await page.waitForSelector(${JSON.stringify(step.selector || '')}, { timeoutMs: ${Number(step.timeoutMs ?? 5000)} });`;
    case 'click':
      if (!target) throw new Error('Action "click" requires selector or ref.');
      return `await ${target}.click();`;
    case 'fill':
      if (!target) throw new Error('Action "fill" requires selector or ref.');
      return `await ${target}.fill(${JSON.stringify(step.value ?? '')});`;
    case 'type':
      if (!target) throw new Error('Action "type" requires selector or ref.');
      return `await ${target}.type(${JSON.stringify(String(step.value ?? ''))});`;
    case 'press':
      if (target) return `await ${target}.press(${JSON.stringify(step.key || 'Enter')});`;
      return `await page.keyboard.press(${JSON.stringify(step.key || 'Enter')});`;
    case 'select':
      if (!target) throw new Error('Action "select" requires selector or ref.');
      return `await ${target}.selectOption(${JSON.stringify(String(step.value ?? ''))});`;
    case 'hover':
      if (!target) throw new Error('Action "hover" requires selector or ref.');
      return `await ${target}.hover();`;
    case 'scroll':
      return `page.mouse.wheel(${Number(step.dx ?? 0)}, ${Number(step.dy ?? 400)});`;
    case 'snapshot':
      return `results.push({ type: 'snapshot', snapshot: await snapshot() });`;
    case 'extract':
      if (step.script) {
        return `results.push({ type: 'extract', data: await (async () => { ${step.script} })() });`;
      }
      if (target) {
        return `results.push({ type: 'extract', text: await ${target}.innerText() });`;
      }
      return `results.push({ type: 'extract', url: page.url(), title: page.title() });`;
    default:
      throw new Error(`Unsupported browser action type '${(step as any).type}'.`);
  }
}

async function navigateEmbeddedTab(tabId: string, destination: string): Promise<{ url: string; title: string; webSocketDebuggerUrl: string }> {
  const previousUrl = await invoke<string>('embedded_browser_get_url', { tabId }).catch(() => undefined);
  window.dispatchEvent(new CustomEvent('arc-browser-navigate', { detail: { url: destination, tabId } }));
  return await waitForBrowserTab(tabId, destination, previousUrl);
}

async function executeEmbeddedActions(
  tabId: string,
  actions: BrowserActionStep[],
  timeoutMs = 15000
): Promise<string> {
  const stepResults: any[] = [];
  let pendingSnippets: string[] = [];

  const flushSnippets = async () => {
    if (pendingSnippets.length === 0) return;
    const target = await waitForBrowserTab(tabId);
    const wrapped = `const results = [];\n${pendingSnippets.join('\n')}\nreturn results;`;
    const batchOut = await evaluateCdpWithRecovery(tabId, target.webSocketDebuggerUrl, formatEmbeddedRuntimeScript(wrapped), timeoutMs);
    if (Array.isArray(batchOut)) stepResults.push(...batchOut);
    pendingSnippets = [];
  };

  for (const step of actions) {
    if (step.type === 'goto') {
      await flushSnippets();
      const dest = navigationUrl(step.url || '', tabId);
      const navTarget = await navigateEmbeddedTab(tabId, dest);
      stepResults.push({ type: 'goto', url: navTarget.url, title: navTarget.title });
    } else {
      pendingSnippets.push(buildActionStepSnippet(step));
    }
  }
  await flushSnippets();

  const finalTarget = await waitForBrowserTab(tabId);
  return JSON.stringify(
    {
      target: 'embedded',
      tabId,
      steps_executed: actions.length,
      url: finalTarget.url,
      title: finalTarget.title,
      results: stepResults,
    },
    null,
    2
  );
}

async function executeEmbedded(args: any): Promise<string> {
  const requestedTab = args.tab || args.tabId || args.session_id;
  await openBrowserView();
  let { activeTabId, tabs } = parseTabsState();

  if (requestedTab && tabs.some(t => t.id === requestedTab) && requestedTab !== activeTabId) {
    dispatchTabEvent<boolean>('arc-browser-switch-tab', { tabId: requestedTab });
    activeTabId = requestedTab;
  }
  if (createdTabs.has(activeTabId)) createdTabs.set(activeTabId, Date.now());

  if (Array.isArray(args.actions) && args.actions.length > 0) {
    if (args.url) {
      const firstDest = navigationUrl(args.url, activeTabId);
      await navigateEmbeddedTab(activeTabId, firstDest);
    }
    return await executeEmbeddedActions(activeTabId, args.actions, Number(args.timeoutMs) || 15000);
  }

  let code = String(args.code || args.script || '').trim();
  const gotoMatch = /^\s*(?:await\s+)?(?:page\.goto|browse\.navigate)\s*\(\s*(['"`])([^'"`]+)\1(?:\s*,\s*\{[^}]*\})?\s*\)\s*;?/.exec(
    code
  );
  const requestedUrl = args.url || gotoMatch?.[2];
  let script = gotoMatch ? code.slice(gotoMatch[0].length).trim() : code;

  const waitSpec = normalizeWaitForSpec(args.wait_for);
  if (waitSpec) {
    const waitSnippet = buildWaitForSnippet(waitSpec);
    script = script ? `${waitSnippet}\n${script}` : `${waitSnippet}\nreturn { url: page.url(), title: page.title() };`;
  }

  if (!requestedUrl && !script) {
    throw new Error('execute requires `url`, `code`, or `actions`.');
  }

  const destination = requestedUrl ? navigationUrl(requestedUrl, activeTabId) : undefined;
  let target: { webSocketDebuggerUrl: string; url: string; title: string };
  if (destination) {
    target = await navigateEmbeddedTab(activeTabId, destination);
  } else {
    target = await waitForBrowserTab(activeTabId);
  }

  if (!script) {
    return JSON.stringify({ target: 'embedded', tabId: activeTabId, url: target.url, title: target.title });
  }

  const timeoutMs = Number(args.timeoutMs) || 10000;
  const result = await evaluateCdpWithRecovery(activeTabId, target.webSocketDebuggerUrl, formatEmbeddedRuntimeScript(script), timeoutMs);
  return typeof result === 'string' ? result : JSON.stringify(result ?? null);
}

async function handleEmbedded(tool: string, args: any): Promise<string> {
  if (tool === 'execute' || tool === 'eval') {
    return executeEmbedded(args);
  }

  if (tool === 'navigate') {
    if (!args.url) throw new Error('navigate requires a `url`.');
    return executeEmbedded({ ...args, url: args.url, code: 'return { url: page.url(), title: page.title() };' });
  }

  if (tool === 'snapshot') {
    return executeEmbedded({ ...args, code: `return await snapshot(${JSON.stringify({ find: args.find, limit: args.limit })});` });
  }

  if (tool === 'click' || tool === 'fill' || tool === 'type' || tool === 'press' || tool === 'select' || tool === 'hover' || tool === 'wait_for') {
    const stepMap: Record<string, BrowserActionStep['type']> = {
      click: 'click',
      fill: 'fill',
      type: 'type',
      press: 'press',
      select: 'select',
      hover: 'hover',
      wait_for: args.selector || args.ref ? 'waitForSelector' : 'wait',
    };
    return executeEmbedded({
      tab: args.tab || args.tabId,
      actions: [
        {
          type: stepMap[tool]!,
          selector: args.selector,
          ref: args.ref,
          value: args.value ?? args.text ?? args.checked,
          key: args.key,
          ms: args.ms,
          timeoutMs: args.timeoutMs,
        },
      ],
    });
  }

  if (tool === 'scroll') {
    return executeEmbedded({
      tab: args.tab || args.tabId,
      actions: [{ type: 'scroll', dx: args.deltaX ?? 0, dy: args.deltaY ?? 400 }],
    });
  }

  if (tool === 'session_new' || (tool === 'tabs' && args.action === 'new')) {
    const url = navigationUrl(args.url || 'https://www.google.com/');
    await openBrowserView();
    const tabId = dispatchTabEvent<string>('arc-browser-new-tab', { url });
    if (!tabId) throw new Error('The browser view did not create a tab.');
    createdTabs.set(tabId, Date.now());
    try {
      const target = await waitForBrowserTab(tabId, url, 'about:blank');
      return JSON.stringify({ target: 'embedded', tabId, url: target.url, title: target.title });
    } catch (error) {
      dispatchTabEvent<boolean>('arc-browser-close-tab', { tabId });
      createdTabs.delete(tabId);
      throw error;
    }
  }

  const { activeTabId, tabs } = parseTabsState();

  if (tool === 'session_list' || (tool === 'tabs' && (!args.action || args.action === 'list'))) {
    return JSON.stringify({
      target: 'embedded',
      active_tab_id: activeTabId,
      total_tabs: tabs.length,
      tabs: tabs.map(tab => ({ ...tab, is_active: tab.id === activeTabId })),
    });
  }

  if (tool === 'session_adopt') {
    await openBrowserView();
    const refreshed = parseTabsState();
    const currentTabs = refreshed.tabs.length ? refreshed.tabs : tabs;
    const currentActiveId = refreshed.activeTabId || activeTabId;
    const requestedId = args.tabId || args.session_id || args.targetId || args.id || args.tab;
    let chosenTab = requestedId
      ? currentTabs.find(t => t.id === String(requestedId))
      : args.url
      ? currentTabs.find(t => t.url.includes(String(args.url)))
      : currentTabs.find(t => t.id === currentActiveId) || currentTabs[0];

    if (!chosenTab) {
      throw new Error(`No matching embedded browser tab found for session_adopt (${requestedId || args.url || 'active'}).`);
    }
    if (chosenTab.id !== currentActiveId) {
      dispatchTabEvent<boolean>('arc-browser-switch-tab', { tabId: chosenTab.id });
    }
    if (createdTabs.has(chosenTab.id)) createdTabs.set(chosenTab.id, Date.now());
    const target = await waitForBrowserTab(chosenTab.id);
    return JSON.stringify({
      target: 'embedded',
      adopted: true,
      active_tab_id: chosenTab.id,
      url: target.url,
      title: target.title,
    });
  }

  if (tool === 'session_use' || tool === 'session_delete' || (tool === 'tabs' && args.action === 'close')) {
    const tabId = String(args.tabId || args.session_id || args.id || args.tab || '');
    if (!tabId || !tabs.some(tab => tab.id === tabId)) {
      throw new Error(`A valid browser tab ID is required (received '${tabId || 'none'}'). Use session_list to inspect open tabs.`);
    }
    await openBrowserView();
    const isDelete = tool === 'session_delete' || (tool === 'tabs' && args.action === 'close');
    const eventName = isDelete ? 'arc-browser-close-tab' : 'arc-browser-switch-tab';
    if (!dispatchTabEvent<boolean>(eventName, { tabId })) {
      throw new Error(`The browser view did not act on tab '${tabId}'.`);
    }
    if (isDelete) {
      createdTabs.delete(tabId);
      embeddedAllowlists.delete(tabId);
      embeddedNetworkActive.delete(tabId);
      return JSON.stringify({ target: 'embedded', closed_tab: tabId });
    }
    if (createdTabs.has(tabId)) createdTabs.set(tabId, Date.now());
    const target = await waitForBrowserTab(tabId);
    return JSON.stringify({ target: 'embedded', active_tab_id: tabId, url: target.url, title: target.title });
  }

  if (tool === 'session_reset') {
    if (args.closeTabs) {
      for (const tabId of Array.from(createdTabs.keys())) {
        dispatchTabEvent<boolean>('arc-browser-close-tab', { tabId });
      }
    }
    resetBrowserToolSession();
    return JSON.stringify({ target: 'embedded', status: 'reset' });
  }

  if (tool === 'tabs_cleanup') {
    const maxIdleMs = Math.max(0, Number(args.idleMinutes ?? 30) * 60 * 1000);
    const closedTabs: string[] = [];
    for (const [tabId, lastUse] of createdTabs) {
      if (tabId === activeTabId || Date.now() - lastUse < maxIdleMs) continue;
      if (dispatchTabEvent<boolean>('arc-browser-close-tab', { tabId })) closedTabs.push(tabId);
      if (closedTabs.includes(tabId) || !tabs.some(tab => tab.id === tabId)) createdTabs.delete(tabId);
    }
    return JSON.stringify({ target: 'embedded', closed_tabs: closedTabs });
  }

  if (tool === 'session_allowlist') {
    const scopeKey = String(args.tabId || args.session_id || args.id || '*');
    const incoming: string[] = Array.isArray(args.domains)
      ? args.domains
      : Array.isArray(args.allowedOrigins)
      ? args.allowedOrigins
      : args.domain
      ? [String(args.domain)]
      : [];
    if (incoming.length > 0) {
      embeddedAllowlists.set(scopeKey, incoming.map(d => String(d).trim()).filter(Boolean));
    }
    return JSON.stringify({
      target: 'embedded',
      scope: scopeKey,
      allowedOrigins: embeddedAllowlists.get(scopeKey) || [],
    });
  }

  if (tool === 'recording') {
    throw new Error('recording requires the external OpenCode Browse target (`target: "external"`).');
  }

  if (tool === 'status' || tool === 'network') {
    const requestedTabId = String(args.tabId || args.tab || activeTabId);
    const liveUrl = await invoke<string>('embedded_browser_get_url', { tabId: requestedTabId }).catch(() => null);
    if (!liveUrl) {
      return JSON.stringify({
        target: 'embedded',
        active_tab_id: requestedTabId,
        status: 'inactive',
        nextStep: 'Open the Arc Browser tile or call session_new / execute({ url: "..." }) to load a page.',
      });
    }
    const target = await getVisibleBrowserTarget(requestedTabId);
    if (tool === 'status') {
      const snapshot = await evaluateCdp(target.webSocketDebuggerUrl, STATUS_SCRIPT, 3000);
      return JSON.stringify({
        target: 'embedded',
        active_tab_id: requestedTabId,
        ...snapshot,
      });
    }
    const action = String(args.action || 'status').toLowerCase();
    if (action === 'start') embeddedNetworkActive.add(requestedTabId);
    if (action === 'stop' || action === 'cancel') embeddedNetworkActive.delete(requestedTabId);
    const net = await evaluateCdp(
      target.webSocketDebuggerUrl,
      `({
        url: location.href,
        capturing: ${embeddedNetworkActive.has(requestedTabId)},
        resources: performance.getEntriesByType('resource').slice(-40).map(item => ({
          url: item.name,
          type: item.initiatorType,
          duration_ms: Math.round(item.duration),
          status: item.responseStatus || undefined,
          transfer_size: item.transferSize || undefined
        }))
      })`,
      3000
    );
    return JSON.stringify({ target: 'embedded', active_tab_id: requestedTabId, action, ...net });
  }

  throw new Error(`Unknown embedded browser tool '${tool}'.`);
}

// ============================================================================
// External OpenCode Browse (`browse.exe v0.1.5`) Setup, Detection & MCP Adapter
// ============================================================================

async function resolveBrowseCommandPath(): Promise<string> {
  const isWin =
    typeof navigator !== 'undefined'
      ? /win/i.test(navigator.userAgent)
      : typeof process !== 'undefined' && process.platform === 'win32';
  if (!isWin) return 'browse';
  try {
    const home = await invoke<string>('get_home_dir');
    if (home) {
      return `${home.replace(/\/+$/, '').replace(/\\+$/, '')}\\.local\\bin\\browse.exe`;
    }
  } catch {}
  return 'browse.exe';
}

export async function inspectExternalBrowseSetup(): Promise<ExternalBrowseSetupStatus> {
  const executable = await resolveBrowseCommandPath();
  const emptyStatus: ExternalBrowseSetupStatus = {
    installed: false,
    executable,
    version: null,
    relayRunning: false,
    relayEndpoint: OPENCODE_BROWSE_RELAY_ENDPOINT,
    extensionConnected: false,
    pairingState: 'unknown',
    browsers: [],
    tabsCount: 0,
    extensionInstallUrl: OPENCODE_BROWSE_WEBSTORE_URL,
    nextStep: `Install OpenCode Browse extension (${OPENCODE_BROWSE_WEBSTORE_URL}) and run \`browse install\`.`,
  };

  try {
    const { terminalService } = await import('../../../terminalService');
    const quoted = executable.includes(' ') ? `"${executable}"` : executable;
    const res = await terminalService.runCommand(`${quoted} status --json`);
    const text = (res.stdout || res.output || '').trim();
    const jsonStart = text.indexOf('{');
    if (jsonStart !== -1) {
      const parsed = JSON.parse(text.slice(jsonStart));
      return {
        installed: Boolean(parsed?.setup?.installed ?? true),
        executable: parsed?.setup?.executable || executable,
        version: parsed?.relay?.version || parsed?.setup?.version || null,
        relayRunning: Boolean(parsed?.relay?.pid),
        relayEndpoint: parsed?.relay?.endpoint || OPENCODE_BROWSE_RELAY_ENDPOINT,
        extensionConnected: Boolean(parsed?.connected || parsed?.extension?.connected),
        pairingState: String(parsed?.pairingState || parsed?.extension?.pairingState || 'unknown'),
        browsers: Array.isArray(parsed?.extension?.browsers) ? parsed.extension.browsers : [],
        tabsCount: Array.isArray(parsed?.tabs) ? parsed.tabs.length : 0,
        extensionInstallUrl: OPENCODE_BROWSE_WEBSTORE_URL,
        nextStep: parsed?.nextStep || parsed?.extension?.nextStep || null,
      };
    }
    return {
      ...emptyStatus,
      rawError: (res.stderr || res.output || 'Unable to parse browse status --json output.').slice(0, 400),
    };
  } catch (err: any) {
    return {
      ...emptyStatus,
      rawError: err?.message || String(err),
    };
  }
}

export async function automateExternalBrowseSetup(options?: {
  action?: 'status' | 'install' | 'pair';
  waitSeconds?: number;
}): Promise<ExternalBrowseSetupStatus> {
  const action = options?.action || 'install';
  const executable = await resolveBrowseCommandPath();
  const quoted = executable.includes(' ') ? `"${executable}"` : executable;
  const { terminalService } = await import('../../../terminalService');

  if (action === 'install') {
    await terminalService.runCommand(`${quoted} install --no-open --no-wait`);
    return await inspectExternalBrowseSetup();
  }

  if (action === 'pair') {
    const waitSec = Math.max(1, Math.min(15, Number(options?.waitSeconds ?? 2)));
    const pairRes = await terminalService.runCommand(`${quoted} pair --wait-seconds ${waitSec}`);
    const combined = `${pairRes.stdout || ''}\n${pairRes.stderr || ''}`;
    const codeMatch = combined.match(/\b([A-Z0-9]{4,8}-[A-Z0-9]{4,8})\b/);
    const status = await inspectExternalBrowseSetup();
    return {
      ...status,
      pairingCode: codeMatch?.[1] || null,
    };
  }

  return await inspectExternalBrowseSetup();
}

function parseJsonSafe(raw: any): any {
  if (raw && typeof raw === 'object') return raw;
  if (typeof raw !== 'string') return raw;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed);
  } catch {
    return trimmed;
  }
}

function extractTabHandleFromExecuteOutput(rawText: string): string | number | null {
  const m = rawText.match(/^tab:\s*([^\r\n]+)/m);
  if (!m) return null;
  const val = m[1]!.trim();
  if (/^\d+$/.test(val)) return Number(val);
  return val;
}

function buildExternalExecuteCode(args: any): string {
  const parts: string[] = [];

  if (args.url) {
    const safeUrl = navigationUrl(args.url);
    if (externalAllowedOrigins.length > 0 && !matchesDomainAllowlist(safeUrl, externalAllowedOrigins)) {
      throw new Error(
        `Blocked by session_allowlist: '${new URL(safeUrl).hostname}' is not permitted by [${externalAllowedOrigins.join(', ')}].`
      );
    }
    parts.push(`await page.goto(${JSON.stringify(safeUrl)});`);
  }

  if (Array.isArray(args.actions) && args.actions.length > 0) {
    parts.push('const results = [];');
    for (const step of args.actions as BrowserActionStep[]) {
      if (step.type === 'goto') {
        const dest = navigationUrl(step.url || '');
        parts.push(`await page.goto(${JSON.stringify(dest)});`);
        parts.push(`results.push({ type: 'goto', url: page.url(), title: await page.title() });`);
      } else if (step.type === 'waitForSelector') {
        const sel = step.ref ? `ref(${JSON.stringify(step.ref)})` : `page.locator(${JSON.stringify(step.selector || '')})`;
        parts.push(`await ${sel}.waitFor({ timeout: ${Number(step.timeoutMs ?? 5000)} });`);
      } else if (step.type === 'wait' || step.type === 'waitForTimeout') {
        parts.push(`await page.waitForTimeout(${Number(step.ms ?? 300)});`);
      } else if (step.type === 'scroll') {
        parts.push(`await page.mouse.wheel(${Number(step.dx ?? 0)}, ${Number(step.dy ?? 400)});`);
      } else if (step.type === 'snapshot') {
        parts.push(`results.push({ type: 'snapshot', snapshot: await snapshot() });`);
      } else if (step.type === 'extract') {
        if (step.script) {
          parts.push(`results.push({ type: 'extract', data: await (async () => { ${step.script} })() });`);
        } else {
          parts.push(`results.push({ type: 'extract', url: page.url(), title: await page.title() });`);
        }
      } else {
        const loc = step.ref ? `ref(${JSON.stringify(step.ref)})` : `page.locator(${JSON.stringify(step.selector || '')})`;
        if (step.type === 'click') parts.push(`await ${loc}.click();`);
        else if (step.type === 'fill') parts.push(`await ${loc}.fill(${JSON.stringify(String(step.value ?? ''))});`);
        else if (step.type === 'type') parts.push(`await ${loc}.type(${JSON.stringify(String(step.value ?? ''))});`);
        else if (step.type === 'press') {
          if (step.selector || step.ref) parts.push(`await ${loc}.press(${JSON.stringify(step.key || 'Enter')});`);
          else parts.push(`await page.keyboard.press(${JSON.stringify(step.key || 'Enter')});`);
        } else if (step.type === 'select') parts.push(`await ${loc}.selectOption(${JSON.stringify(String(step.value ?? ''))});`);
        else if (step.type === 'hover') parts.push(`await ${loc}.hover();`);
      }
    }
    if (!args.code && !args.script) {
      parts.push('return { url: page.url(), title: await page.title(), results };');
    }
  }

  const waitSpec = normalizeWaitForSpec(args.wait_for);
  if (waitSpec) {
    if (waitSpec.url) parts.push(`await page.waitForURL(${JSON.stringify(waitSpec.url)});`);
    if (waitSpec.selector) parts.push(`await page.waitForSelector(${JSON.stringify(waitSpec.selector)});`);
    if (waitSpec.text) parts.push(`await page.getByText(${JSON.stringify(waitSpec.text)}).waitFor();`);
  }

  const rawCode = String(args.code || args.script || '').trim();
  if (rawCode) {
    parts.push(rawCode);
  } else if (parts.length > 0 && !parts[parts.length - 1]!.includes('return ')) {
    parts.push('return { url: page.url(), title: await page.title() };');
  }

  if (parts.length === 0) {
    throw new Error('execute requires `url`, `code`, or `actions`.');
  }

  return parts.join('\n');
}

const MAX_BROWSER_TOOL_OUTPUT_CHARS = 16000;
function capBrowserOutput(text: string): string {
  if (text.length <= MAX_BROWSER_TOOL_OUTPUT_CHARS) return text;
  const omitted = text.length - MAX_BROWSER_TOOL_OUTPUT_CHARS;
  return `${text.slice(0, MAX_BROWSER_TOOL_OUTPUT_CHARS)}\n... [truncated ${omitted} chars — scope your selector or snapshot limit]`;
}

async function callBrowseMcp(
  browseToolName: 'status' | 'tabs' | 'execute',
  browseArgs: Record<string, any>
): Promise<{ raw: string; parsed: any; isError: boolean }> {
  const { mcpClientManager } = await import('../../../mcp/mcpClientManager');
  const res = await mcpClientManager.callTool('arc-browser', browseToolName, browseArgs, {
    bypassInProcessRedirect: true,
    directBrowseRpc: true,
  });
  const raw = typeof res.content === 'string' ? res.content : JSON.stringify(res.content);
  return {
    raw,
    parsed: parseJsonSafe(raw),
    isError: Boolean(res.isError),
  };
}

async function resolveExternalTabHandle(args: any): Promise<string | number | undefined> {
  const explicit = args.tab ?? args.tabId ?? args.session_id ?? args.id ?? args.session;
  if (explicit !== undefined && explicit !== null && String(explicit).trim() !== '') {
    return typeof explicit === 'number' || /^\d+$/.test(String(explicit)) ? Number(explicit) : String(explicit);
  }
  if (activeExternalTabId !== null && activeExternalTabId !== undefined) {
    return activeExternalTabId;
  }
  const listed = await callBrowseMcp('tabs', { action: 'list' });
  const tabsArr = Array.isArray(listed.parsed?.tabs) ? listed.parsed.tabs : [];
  if (tabsArr.length > 0) {
    const candidate = tabsArr[0]?.id ?? tabsArr[0]?.tab;
    if (candidate !== undefined) {
      activeExternalTabId = candidate;
      return candidate;
    }
  }
  return undefined;
}

async function handleExternal(tool: string, args: any): Promise<string> {
  if (tool === 'status') {
    if (args.autoSetup) {
      const setup = await automateExternalBrowseSetup({ action: 'install' });
      return JSON.stringify({ target: 'external', ...setup }, null, 2);
    }
    const statusRes = await callBrowseMcp('status', {});
    if (statusRes.isError) {
      const setup = await inspectExternalBrowseSetup();
      return `Error: ${statusRes.raw} (Setup: ${setup.nextStep || setup.extensionInstallUrl})`;
    }
    const payload = statusRes.parsed && typeof statusRes.parsed === 'object' ? statusRes.parsed : { raw: statusRes.raw };
    if (args.setup || !payload.connected) {
      return JSON.stringify(
        {
          target: 'external',
          active_tab_id: activeExternalTabId,
          ...payload,
          extensionInstallUrl: OPENCODE_BROWSE_WEBSTORE_URL,
        },
        null,
        2
      );
    }
    return JSON.stringify({ target: 'external', active_tab_id: activeExternalTabId, ...payload }, null, 2);
  }

  if (tool === 'session_list' || (tool === 'tabs' && (!args.action || args.action === 'list'))) {
    const res = await callBrowseMcp('tabs', {
      action: 'list',
      ...(args.group ? { group: String(args.group) } : {}),
    });
    if (res.isError) return res.raw.startsWith('Error:') ? res.raw : `Error: ${res.raw}`;
    const tabsArr = Array.isArray(res.parsed?.tabs) ? res.parsed.tabs : [];
    return JSON.stringify(
      {
        target: 'external',
        active_tab_id: activeExternalTabId,
        total_tabs: tabsArr.length,
        tabs: tabsArr,
      },
      null,
      2
    );
  }

  if (tool === 'session_new' || (tool === 'tabs' && args.action === 'new')) {
    const url = navigationUrl(args.url || 'https://www.google.com/');
    const origins = Array.isArray(args.allowedOrigins)
      ? args.allowedOrigins
      : externalAllowedOrigins.length > 0
      ? externalAllowedOrigins
      : undefined;
    const newArgs: Record<string, any> = {
      action: 'new',
      url,
      ...(args.id ? { id: String(args.id) } : {}),
      ...(args.group ? { group: String(args.group) } : {}),
      ...(args.browser ? { browser: String(args.browser) } : {}),
      ...(origins ? { allowedOrigins: origins } : {}),
      ...(args.keepOpen !== undefined ? { keepOpen: Boolean(args.keepOpen) } : {}),
    };
    const res = await callBrowseMcp('tabs', newArgs);
    if (res.isError) return res.raw.startsWith('Error:') ? res.raw : `Error: ${res.raw}`;
    const tabHandle = res.parsed?.tab ?? res.parsed?.id;
    if (tabHandle !== undefined) activeExternalTabId = tabHandle;
    return JSON.stringify({ target: 'external', tabId: tabHandle, ...(res.parsed || {}) }, null, 2);
  }

  if (tool === 'session_use' || tool === 'session_adopt') {
    const requested = args.tab ?? args.tabId ?? args.session_id ?? args.targetId ?? args.id;
    const listed = await callBrowseMcp('tabs', { action: 'list' });
    if (listed.isError) return listed.raw.startsWith('Error:') ? listed.raw : `Error: ${listed.raw}`;
    const tabsArr = Array.isArray(listed.parsed?.tabs) ? listed.parsed.tabs : [];
    const match = requested !== undefined
      ? tabsArr.find((t: any) => String(t.tab ?? t.id) === String(requested) || String(t.id) === String(requested))
      : args.url
      ? tabsArr.find((t: any) => String(t.url || '').includes(String(args.url)))
      : tabsArr[0];
    if (!match && requested === undefined) {
      throw new Error('No open external browser tab available to adopt. Call session_new first.');
    }
    const tabHandle = match?.tab ?? match?.id ?? ( /^\d+$/.test(String(requested)) ? Number(requested) : String(requested) );
    activeExternalTabId = tabHandle;
    const check = await callBrowseMcp('execute', {
      tab: tabHandle,
      code: 'return { url: page.url(), title: await page.title() };',
    });
    if (check.isError) return check.raw.startsWith('Error:') ? check.raw : `Error: ${check.raw}`;
    return JSON.stringify(
      {
        target: 'external',
        active_tab_id: tabHandle,
        adopted: tool === 'session_adopt',
        output: check.parsed ?? check.raw,
      },
      null,
      2
    );
  }

  if (tool === 'session_delete' || (tool === 'tabs' && args.action === 'close')) {
    const tabHandle = args.tab ?? args.tabId ?? args.session_id ?? args.id ?? activeExternalTabId;
    if (tabHandle === undefined || tabHandle === null) {
      throw new Error('session_delete requires `tabId`, `session_id`, `id`, or an active tab.');
    }
    const normalized = /^\d+$/.test(String(tabHandle)) ? Number(tabHandle) : String(tabHandle);
    const res = await callBrowseMcp('tabs', { action: 'close', tab: normalized });
    if (res.isError) return res.raw.startsWith('Error:') ? res.raw : `Error: ${res.raw}`;
    if (String(activeExternalTabId) === String(normalized)) activeExternalTabId = null;
    return JSON.stringify({ target: 'external', closed_tab: normalized, ...(res.parsed || {}) }, null, 2);
  }

  if (tool === 'session_reset') {
    if (args.closeTabs) {
      const listed = await callBrowseMcp('tabs', { action: 'list' });
      const tabsArr = Array.isArray(listed.parsed?.tabs) ? listed.parsed.tabs : [];
      const ids = tabsArr.map((t: any) => t.tab ?? t.id).filter((v: any) => v !== undefined);
      if (ids.length > 0) {
        await callBrowseMcp('tabs', { action: 'close', tabs: ids });
      }
    }
    activeExternalTabId = null;
    externalAllowedOrigins = [];
    return JSON.stringify({ target: 'external', status: 'reset' });
  }

  if (tool === 'tabs_cleanup') {
    if (Array.isArray(args.tabs) && args.tabs.length > 0) {
      const res = await callBrowseMcp('tabs', { action: 'close', tabs: args.tabs });
      return res.isError ? `Error: ${res.raw}` : JSON.stringify({ target: 'external', closed_tabs: args.tabs, ...(res.parsed || {}) }, null, 2);
    }
    if (args.group) {
      const res = await callBrowseMcp('tabs', {
        action: 'close',
        group: String(args.group),
        ...(args.idleMinutes !== undefined ? { idleMinutes: Number(args.idleMinutes) } : {}),
      });
      return res.isError ? `Error: ${res.raw}` : JSON.stringify({ target: 'external', ...(res.parsed || {}) }, null, 2);
    }
    const listed = await callBrowseMcp('tabs', { action: 'list' });
    if (listed.isError) return listed.raw.startsWith('Error:') ? listed.raw : `Error: ${listed.raw}`;
    const tabsArr = Array.isArray(listed.parsed?.tabs) ? listed.parsed.tabs : [];
    const idleIds = tabsArr.map((t: any) => t.tab ?? t.id).filter((v: any) => v !== undefined);
    if (idleIds.length === 0) {
      return JSON.stringify({ target: 'external', closed_tabs: [], note: 'No agent-opened tabs to clean up.' });
    }
    const res = await callBrowseMcp('tabs', {
      action: 'close',
      tabs: idleIds,
      idleMinutes: Number(args.idleMinutes ?? 30),
    });
    return res.isError
      ? `Error: ${res.raw}`
      : JSON.stringify({ target: 'external', cleaned_candidates: idleIds, ...(res.parsed || {}) }, null, 2);
  }

  if (tool === 'session_allowlist') {
    const incoming: string[] = Array.isArray(args.allowedOrigins)
      ? args.allowedOrigins
      : Array.isArray(args.domains)
      ? args.domains
      : args.domain
      ? [String(args.domain)]
      : [];
    externalAllowedOrigins = incoming.map(d => String(d).trim()).filter(Boolean);
    return JSON.stringify({
      target: 'external',
      allowedOrigins: externalAllowedOrigins,
      note: 'Applied to subsequent external session_new / execute navigations.',
    });
  }

  if (tool === 'network') {
    const action = String(args.action || 'status').toLowerCase();
    const tabHandle = await resolveExternalTabHandle(args);
    if (tabHandle === undefined) {
      return JSON.stringify({ target: 'external', action, active_tab_id: null, capturing: false, note: 'No external tab open; call session_new first.' });
    }
    const netOpts: Record<string, any> = {
      action,
      ...(args.urlFilter ? { urlFilter: String(args.urlFilter) } : {}),
      ...(args.resourceTypes ? { resourceTypes: args.resourceTypes } : {}),
      ...(args.methods ? { methods: args.methods } : {}),
      ...(args.bodies !== undefined ? { bodies: Boolean(args.bodies) } : {}),
    };
    const res = await callBrowseMcp('execute', {
      tab: tabHandle,
      code: `return await browse.network(${JSON.stringify(netOpts)});`,
    });
    return res.isError ? `Error: ${res.raw}` : res.raw;
  }

  if (tool === 'recording') {
    const action = String(args.action || 'status').toLowerCase();
    const tabHandle = await resolveExternalTabHandle(args);
    if (tabHandle === undefined) {
      return JSON.stringify({ target: 'external', action, active_tab_id: null, recording: false, note: 'No external tab open; call session_new first.' });
    }
    const recOpts: Record<string, any> = {
      action,
      ...(args.path ? { path: String(args.path) } : {}),
      ...(args.frameRate ? { frameRate: Number(args.frameRate) } : {}),
      ...(args.quality ? { quality: Number(args.quality) } : {}),
      ...(args.maxDurationMs ? { maxDurationMs: Number(args.maxDurationMs) } : {}),
    };
    const res = await callBrowseMcp('execute', {
      tab: tabHandle,
      code: `return await browse.recording(${JSON.stringify(recOpts)});`,
    });
    return res.isError ? `Error: ${res.raw}` : res.raw;
  }

  if (tool === 'execute' || tool === 'eval' || tool === 'navigate' || tool === 'snapshot' || MODERN_BROWSE_ACTIONS.has(tool)) {
    let execCode = '';
    if (tool === 'execute' || tool === 'eval') {
      execCode = buildExternalExecuteCode(args);
    } else if (tool === 'navigate') {
      execCode = buildExternalExecuteCode({ url: args.url, code: 'return { url: page.url(), title: await page.title() };' });
    } else if (tool === 'snapshot') {
      execCode = `return await snapshot(${JSON.stringify({ find: args.find, interactive: args.interactive })});`;
    } else if (tool === 'screenshot') {
      execCode = `return await page.screenshot(${JSON.stringify({ fullPage: Boolean(args.fullPage) })});`;
    } else {
      execCode = `return await browse.${tool}(${JSON.stringify(
        Object.fromEntries(Object.entries(args || {}).filter(([k]) => !['target', 'tab', 'tabId', 'session_id'].includes(k)))
      )});`;
    }

    const explicitTab = args.tab ?? args.tabId ?? args.session_id ?? args.session;
    const effectiveTab = explicitTab !== undefined ? explicitTab : (!args.url ? activeExternalTabId : undefined);
    const rpcArgs: Record<string, any> = {
      code: execCode,
      ...(effectiveTab !== undefined && effectiveTab !== null
        ? { tab: /^\d+$/.test(String(effectiveTab)) ? Number(effectiveTab) : String(effectiveTab) }
        : {}),
      ...(args.timeoutMs !== undefined ? { timeoutMs: Number(args.timeoutMs) } : {}),
    };
    const res = await callBrowseMcp('execute', rpcArgs);
    if (!res.isError) {
      const parsedTab = extractTabHandleFromExecuteOutput(res.raw);
      if (parsedTab !== null) activeExternalTabId = parsedTab;
    }
    return res.isError ? (res.raw.startsWith('Error:') ? res.raw : `Error: ${res.raw}`) : capBrowserOutput(res.raw);
  }

  throw new Error(`Unknown external browser tool '${tool}'.`);
}

export async function handleMcpBrowserTool(toolName: string, args: any = {}): Promise<string> {
  const cleanToolName = stripBrowserPrefix(toolName);
  if (!OPENCODE_BROWSE_TOOLS.has(cleanToolName) && !MODERN_BROWSE_ACTIONS.has(cleanToolName)) {
    return `Error: Unknown browser tool '${cleanToolName}'.`;
  }
  const target = String(args?.target || 'embedded').toLowerCase();
  if (target === 'embedded') {
    try {
      return await handleEmbedded(cleanToolName, args || {});
    } catch (error) {
      return `Error: ${error instanceof Error ? error.message : String(error)}`;
    }
  }
  if (target === 'external') {
    try {
      return await handleExternal(cleanToolName, args || {});
    } catch (error) {
      return `Error: ${error instanceof Error ? error.message : String(error)}`;
    }
  }
  return 'Error: Browser target must be embedded or external.';
}

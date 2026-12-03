/**
 * arcBrowserAiMode.ts — Full-prompt Google AI Mode (`udm=50`) runner via the
 * off-screen Arc Browser CDP worker tab.
 *
 * Unlike standard `google.com/search?q=...` (which degrades past ~32 words),
 * Google AI Mode's prompt textarea accepts full multi-paragraph engineering
 * instructions + circuit requirements and returns complete datasheet-grounded
 * JSON blueprints without dropping data.
 */

import {
  cdpBrowserLock,
  evaluateCdp,
  getBackgroundBrowserPage,
  navigateCdp,
} from './cdpTransport';
import { unwrapSearchRedirectUrl } from './pdfLinkUtils';
import type { DeepSearchResult } from './arcBrowserSearch';

const AI_MODE_CACHE_TTL = 10 * 60 * 1000;
const MIN_AI_MODE_COOLDOWN_MS = 800;
const aiModeCache = new Map<string, { result: DeepSearchResult; timestamp: number }>();
let lastAiModeTs = 0;

function isGoogleChallengePage(url: string, title: string): boolean {
  const u = (url || '').toLowerCase();
  const t = (title || '').toLowerCase();
  return (
    u.includes('/sorry/') ||
    u.includes('consent.google.') ||
    t.includes('unusual traffic') ||
    t.includes('sorry...')
  );
}

/**
 * Extracts the complete AI Mode reply from the live DOM (excluding the echoed
 * user prompt in `[data-ignore-copy]` and sidebar widgets), plus completion
 * status and external citation links.
 */
const EXTRACT_AI_MODE_SCRIPT = `(() => {
  const turn =
    document.querySelector('[data-subtree="aimc"]') ||
    document.querySelector('[data-scope-id="turn"]');
  const main = document.querySelector('[role="main"], main, #center_col, #rcnt') || document.body;

  // Prefer the dedicated response body container inside the AI Mode turn (sibling of h3[data-ignore-copy])
  let replyRoot = null;
  if (turn) {
    const bodyEl = turn.querySelector('div.pWvJNd');
    if (bodyEl && (bodyEl.innerText || '').trim().length > 20) {
      replyRoot = bodyEl;
    } else {
      replyRoot = turn;
    }
  }

  // Extract clean visible text from live DOM while excluding echoed prompt ([data-ignore-copy]),
  // hidden collapsed code blocks (e.g. behind "Show Code"), and inline citation buttons.
  const extractCleanText = (root) => {
    if (!root) return '';
    const pieces = [];
    const skipSelector = '[data-ignore-copy], script, style, noscript, svg, button[aria-label*="related results"], [aria-hidden="true"]';
    const isHidden = (el) => {
      try {
        const cs = window.getComputedStyle(el);
        return cs.display === 'none' || cs.visibility === 'hidden' || cs.opacity === '0';
      } catch {
        return false;
      }
    };
    const walk = (node) => {
      if (!node) return;
      if (node.nodeType === Node.TEXT_NODE) {
        const val = node.nodeValue || '';
        if (val) pieces.push(val);
        return;
      }
      if (node.nodeType !== Node.ELEMENT_NODE) return;
      const el = node;
      if (el.matches && el.matches(skipSelector)) return;
      if (isHidden(el)) return;
      const tag = el.tagName;
      if (tag === 'PRE') {
        const preText = (el.innerText || '').trim();
        if (preText) pieces.push('\\n' + preText + '\\n');
        return;
      }
      if (tag === 'TABLE') {
        const rows = Array.from(el.querySelectorAll('tr')).map((tr) =>
          Array.from(tr.querySelectorAll('th, td'))
            .map((cell) => (cell.innerText || '').replace(/\\s+/g, ' ').trim())
            .join(' | ')
        );
        pieces.push('\\n' + rows.join('\\n') + '\\n');
        return;
      }
      const isBlock = /^(DIV|P|LI|H1|H2|H3|H4|H5|H6|TR|SECTION|ARTICLE|HEADER|FOOTER|BR|HR)$/.test(tag);
      if (isBlock) pieces.push('\\n');
      for (const child of el.childNodes) walk(child);
      if (isBlock) pieces.push('\\n');
    };
    walk(root);
    return pieces
      .join('')
      .replace(/[ \\t]+\\n/g, '\\n')
      .replace(/\\n{3,}/g, '\\n\\n')
      .trim();
  };

  let answerText = extractCleanText(replyRoot);

  // Detect completion signals across Google AI Mode UI variants
  const bodyTailText = (document.body.innerText || '').slice(-1800);
  const disclaimerRe = /AI can make mistakes,?\\s*so double-check responses/i;
  const readyRe = /AI Mode response is ready/i;
  const hasDisclaimer = disclaimerRe.test(answerText) || disclaimerRe.test(bodyTailText);
  const hasReadyMarker = readyRe.test(bodyTailText);
  const hasCopyTextBtn = Array.from(document.querySelectorAll('button[aria-label]')).some((b) => {
    const lbl = (b.getAttribute('aria-label') || '').trim();
    return /^copy text$/i.test(lbl) && b.getBoundingClientRect().width > 0;
  });

  if (answerText) {
    answerText = answerText
      .replace(/\\nAI can make mistakes,?\\s*so double-check responses[\\s\\S]*$/i, '')
      .replace(/\\n(?:If you want,? I can|Would you like me to|Let me know if you(?:'d| would) like):?[\\s\\S]*$/i, '')
      .replace(/^(?:Copy code(?: text to clipboard)?\\.?|Copy text|Use code with caution\\.?|Show Code|Skip to previous prompt|AI Mode response is ready|\\+\\d+)\\s*$/gim, '')
      .replace(/\\n{3,}/g, '\\n\\n')
      .trim();
  }

  // Detect active generation vs completion accurately
  const visibleStopBtn = Array.from(document.querySelectorAll('button')).some((b) => {
    const label = (b.getAttribute('aria-label') || b.innerText || '').trim();
    return /^stop(?:\\s+generating|\\s+response)?$/i.test(label) && b.getBoundingClientRect().width > 0;
  });
  const turnComplete = Boolean(
    hasReadyMarker ||
    hasCopyTextBtn ||
    (replyRoot && (
      replyRoot.getAttribute('data-complete') === 'true' ||
      turn?.getAttribute('data-complete') === 'true'
    ))
  );
  const hasSearchingText = /\\b(?:Searching|Thinking|Analyzing)\\.{2,3}/i.test((main.innerText || '').slice(-400));
  const isGenerating = Boolean(visibleStopBtn || (!hasDisclaimer && !turnComplete && hasSearchingText));

  // Collect external reference/datasheet links from page
  const references = [];
  const pdfLinks = [];
  const seen = new Set();
  for (const a of Array.from(document.querySelectorAll('a[href]'))) {
    const href = a.href || '';
    if (!href.startsWith('http') || href.includes('google.com') || href.includes('gstatic.com')) continue;
    if (seen.has(href)) continue;
    seen.add(href);
    const title = (a.innerText || a.getAttribute('aria-label') || '').replace(/\\s+/g, ' ').trim();
    if (title.length < 3) continue;
    if (/\\.pdf(?:$|[?#])/i.test(href)) {
      if (pdfLinks.length < 10) pdfLinks.push({ title: title.slice(0, 140), url: href });
    } else if (references.length < 15) {
      references.push({ title: title.slice(0, 140), url: href });
    }
  }

  return {
    url: window.location.href,
    title: document.title,
    has_reply: answerText.length > 40,
    answer_text: answerText.slice(0, 120000),
    answer_len: answerText.length,
    has_disclaimer: hasDisclaimer || hasReadyMarker,
    turn_complete: turnComplete,
    is_generating: isGenerating,
    references,
    pdf_links: pdfLinks,
  };
})()`;

function hasUnbalancedJsonBraces(text: string): boolean {
  const first = text.indexOf('{');
  if (first === -1) return false;
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let i = first; i < text.length; i++) {
    const ch = text[i];
    if (esc) { esc = false; continue; }
    if (ch === '\\') { if (inStr) esc = true; continue; }
    if (ch === '"') { inStr = !inStr; continue; }
    if (inStr) continue;
    if (ch === '{') depth++;
    else if (ch === '}') depth--;
  }
  return depth > 0 || inStr;
}

export async function deepSearchViaAiMode(
  fullPrompt: string,
  options: { bypassCache?: boolean } = {}
): Promise<DeepSearchResult> {
  const cleanPrompt = (fullPrompt || '').trim();
  if (!cleanPrompt) {
    throw new Error('A non-empty prompt is required for AI Mode deep search.');
  }

  const cacheKey = cleanPrompt.toLowerCase();
  if (!options.bypassCache) {
    const cached = aiModeCache.get(cacheKey);
    if (cached && Date.now() - cached.timestamp < AI_MODE_CACHE_TTL) {
      return cached.result;
    }
  }

  const release = await cdpBrowserLock.acquire();
  try {
    if (!options.bypassCache) {
      const cached = aiModeCache.get(cacheKey);
      if (cached && Date.now() - cached.timestamp < AI_MODE_CACHE_TTL) {
        return cached.result;
      }
    }

    const elapsedSinceLast = Date.now() - lastAiModeTs;
    if (elapsedSinceLast < MIN_AI_MODE_COOLDOWN_MS) {
      await new Promise((r) => setTimeout(r, MIN_AI_MODE_COOLDOWN_MS - elapsedSinceLast));
    }
    lastAiModeTs = Date.now();

    const bgPage = await getBackgroundBrowserPage();
    await navigateCdp(bgPage.wsUrl, 'https://www.google.com/search?udm=50');

    // Wait up to 8s for the AI Mode prompt textarea to render
    let inputReady = false;
    const waitStart = Date.now();
    while (Date.now() - waitStart < 8000) {
      const probe = await evaluateCdp(
        bgPage.wsUrl,
        `(() => {
          const url = location.href;
          const title = document.title;
          const ta = Array.from(document.querySelectorAll('textarea')).find(el => el.getBoundingClientRect().width > 50);
          return { url, title, ready: Boolean(ta) };
        })()`
      );
      if (isGoogleChallengePage(probe?.url || '', probe?.title || '')) {
        throw new Error('[ArcBrowserAiMode] Google triggered a consent/CAPTCHA check.');
      }
      if (probe?.ready) {
        inputReady = true;
        break;
      }
      await new Promise((r) => setTimeout(r, 350));
    }
    if (!inputReady) {
      throw new Error('[ArcBrowserAiMode] Google AI Mode textarea did not appear.');
    }

    // Inject full multi-paragraph prompt and submit
    const submitted = await evaluateCdp(
      bgPage.wsUrl,
      `(() => {
        const ta = Array.from(document.querySelectorAll('textarea')).find(el => el.getBoundingClientRect().width > 50);
        if (!ta) return { ok: false, reason: 'missing_textarea' };
        ta.focus();
        const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')?.set;
        const prompt = ${JSON.stringify(cleanPrompt)};
        if (setter) setter.call(ta, prompt);
        else ta.value = prompt;
        ta.dispatchEvent(new Event('input', { bubbles: true }));
        ta.dispatchEvent(new Event('change', { bubbles: true }));
        return { ok: true, injectedLen: ta.value.length };
      })()`
    );
    if (!submitted?.ok) {
      throw new Error(`[ArcBrowserAiMode] Failed injecting prompt: ${submitted?.reason || 'unknown'}`);
    }

    await new Promise((r) => setTimeout(r, 300));
    await evaluateCdp(
      bgPage.wsUrl,
      `(() => {
        const ta = Array.from(document.querySelectorAll('textarea')).find(el => el.getBoundingClientRect().width > 50);
        const sendBtn = Array.from(document.querySelectorAll('button')).find((b) => {
          const a = (b.getAttribute('aria-label') || b.innerText || '').toLowerCase().trim();
          return !b.disabled && b.getBoundingClientRect().width > 0 && (a === 'send' || a.includes('send') || a.includes('submit'));
        });
        if (sendBtn) { sendBtn.click(); return 'click'; }
        if (ta) {
          ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true }));
          return 'enter';
        }
        return 'none';
      })()`
    );

    // Poll until AI Mode has 100% finished streaming (never cutting off mid-JSON).
    // Complex multi-IC circuit prompts often run 25-45s of datasheet research + Python
    // calculation checks before the first JSON token renders.
    const startedAt = Date.now();
    const maxWaitMs = 120_000;
    const pollStepMs = 900;
    let prevLen = -1;
    let stableTicks = 0;
    let lastGrowthAt = startedAt;
    let data: any = null;

    await new Promise((r) => setTimeout(r, 2000));
    while (Date.now() - startedAt < maxWaitMs) {
      data = await evaluateCdp(bgPage.wsUrl, EXTRACT_AI_MODE_SCRIPT);
      if (isGoogleChallengePage(data?.url || '', data?.title || '')) {
        throw new Error('[ArcBrowserAiMode] Google triggered a consent/CAPTCHA check.');
      }
      const curLen = Number(data?.answer_len || 0);
      const curText = String(data?.answer_text || '');
      if (curLen > prevLen && prevLen >= 0) {
        lastGrowthAt = Date.now();
      }
      const unbalancedJson = hasUnbalancedJsonBraces(curText);
      const isDoneMarker = Boolean(data?.has_disclaimer || data?.turn_complete) && !data?.is_generating && !unbalancedJson;
      if (curLen > 80 && curLen === prevLen && !data?.is_generating && !unbalancedJson) {
        stableTicks += 1;
      } else {
        stableTicks = 0;
      }
      prevLen = curLen;

      // Exit cleanly once completion marker + balanced JSON + stable ticks confirm full delivery
      if (isDoneMarker && stableTicks >= 2) break;
      if (curLen > 400 && !unbalancedJson && !data?.is_generating && stableTicks >= 4) break;
      // Abort early only if zero reply appeared after 60s of silence
      if (curLen === 0 && Date.now() - startedAt > 60_000) break;
      // If nothing has grown for 18s after we already have substantial balanced text, finish
      if (curLen > 300 && !unbalancedJson && Date.now() - lastGrowthAt > 18_000) break;

      await new Promise((r) => setTimeout(r, pollStepMs));
    }

    const answerText = String(data?.answer_text || '').trim();
    if (!answerText || answerText.length < 40) {
      throw new Error('[ArcBrowserAiMode] Empty AI Mode response.');
    }

    const cleanLinks = (arr: any[] = []) =>
      arr
        .map((r) => ({ title: String(r?.title || '').trim(), url: unwrapSearchRedirectUrl(String(r?.url || '')) }))
        .filter((r) => r.url && !r.url.includes('google.com') && r.title.length > 2);

    const references = cleanLinks(data?.references);
    const pdfLinks = cleanLinks(data?.pdf_links);

    const result: DeepSearchResult = {
      provider: 'arc-browser-background',
      page_title: data?.title || 'Google AI Mode',
      url: data?.url || 'https://www.google.com/search?udm=50',
      has_ai: true,
      ai_overview: answerText,
      references,
      top_results: [],
      pdf_links: pdfLinks,
      videos: [],
      images: [],
      formatted_output: answerText,
    };

    aiModeCache.set(cacheKey, { result, timestamp: Date.now() });
    return result;
  } finally {
    release();
  }
}

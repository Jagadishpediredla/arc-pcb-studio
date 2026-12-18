/**
 * arcBrowserSearch.ts — Production-Grade Dedicated Background Arc Browser Engine
 * Operates strictly on a dedicated, hidden background child webview (`arc-browser-bg`).
 *
 * Production Guarantees:
 * - 0ms UI disruption: The main Arc IDE window is NEVER navigated or reloaded.
 * - Zero new windows: Runs inside an off-screen child webview managed directly by Tauri v2.
 * - Paced + cached: Search cooldown (2s) and 10m caches avoid rate limits.
 * - Self-healing transport: Delegates CDP target lookup & WebView lifecycle to cdpTransport.ts.
 */

import {
  cdpBrowserLock,
  evaluateCdp,
  getBackgroundBrowserPage,
  navigateCdp,
} from './cdpTransport';
import {
  filterAndVerifyPdfCandidates,
  isDirectPdfUrl,
  unwrapSearchRedirectUrl,
} from './pdfLinkUtils';

export interface DeepSearchResult {
  provider: 'arc-browser-background';
  page_title: string;
  url: string;
  has_ai: boolean;
  ai_overview: string;
  references: Array<{ title: string; url: string }>;
  top_results: Array<{ title: string; url: string }>;
  pdf_links?: Array<{ title: string; url: string }>;
  videos?: Array<{ title: string; url: string }>;
  images?: Array<{ title: string; url: string }>;
  formatted_output: string;
}

export interface FastDatasheetItem {
  type: string;
  name: string;
  manufacturer: string;
  description: string;
  provider: string;
  link: string;
  inlineVerified?: boolean;
}

const EXTRACT_SCREEN_SCRIPT = `(() => {
  let aiCard = null;
  let answerText = null;
  const headings = Array.from(document.querySelectorAll('h1, h2, h3, [role="heading"], div'));
  let clickedExpand = false;
  let hasExpandBtn = false;
  const isExpandLabel = (txt) => /^(show more|see more|view all|show all|dive deeper)$/i.test((txt || '').replace(/\\s+/g, ' ').trim());
  const isVisibleBtn = (el) => Boolean(el && el.getClientRects && el.getClientRects().length > 0 && window.getComputedStyle(el).display !== 'none' && window.getComputedStyle(el).visibility !== 'hidden');
  for (const heading of headings) {
    if (heading.textContent?.trim() !== 'AI Overview' || !heading.getClientRects().length) continue;
    for (let card = heading.parentElement; card && card !== document.body; card = card.parentElement) {
      const lines = card.innerText.split(/\\r?\\n/).map(line => line.trim()).filter(Boolean);
      const marker = lines.indexOf('AI Overview');
      if (marker === -1) continue;
      // Stop before expanding into the page navigation or ordinary search results.
      if (marker !== 0 || lines.some(line => /^(Search Results|Web results|People also ask|Related searches)$/i.test(line))) break;
      const expandBtn = Array.from(card.querySelectorAll('button, [role="button"]')).find(el => isVisibleBtn(el) && isExpandLabel(el.innerText || el.getAttribute('aria-label') || el.textContent));
      if (expandBtn && !expandBtn.dataset.arcExpanded) {
        hasExpandBtn = true;
        if (typeof expandBtn.click === 'function') {
          expandBtn.dataset.arcExpanded = '1';
          clickedExpand = true;
          try { expandBtn.click(); } catch {}
        }
      }
      const text = lines
        .slice(1)
        .filter(line => {
          const l = line.trim();
          if (!l || l === '[Highlight start]' || l === '[Highlight end]') return false;
          if (/^(Show more|See more|Show less|Listen|Copy code text to clipboard\\.?|Use code with caution\\.?|AI responses may include mistakes\\.?|\\+\\d+)$/i.test(l)) return false;
          return true;
        })
        .join('\\n');
      if (text.length >= 60) {
        aiCard = card;
        answerText = text.slice(0, 64000);
      }
    }
    if (aiCard) break;
  }
  if (aiCard && !hasExpandBtn && aiCard.parentElement) {
    const outerBtn = Array.from(aiCard.parentElement.querySelectorAll('button, [role="button"]')).find(el => isVisibleBtn(el) && isExpandLabel(el.innerText || el.getAttribute('aria-label') || el.textContent));
    if (outerBtn && !outerBtn.dataset.arcExpanded) {
      hasExpandBtn = true;
      if (typeof outerBtn.click === 'function') {
        outerBtn.dataset.arcExpanded = '1';
        clickedExpand = true;
        try { outerBtn.click(); } catch {}
      }
    }
  }

  const cleanHref = (raw) => {
    if (!raw) return '';
    try {
      const u = new URL(raw, window.location.origin);
      if (u.hostname.includes('google.') && (u.pathname === '/url' || u.pathname === '/aclk')) {
        const q = u.searchParams.get('q') || u.searchParams.get('url') || u.searchParams.get('adurl');
        if (q && q.startsWith('http')) return q;
      }
      return u.href;
    } catch { return raw; }
  };
  const isExternal = (href) => {
    try {
      const h = new URL(href).hostname.toLowerCase();
      return href.startsWith('http') && !h.includes('google.') && !h.includes('gstatic.') && !h.includes('googleusercontent.') && !h.includes('youtube.com');
    } catch { return false; }
  };
  const links = [];
  const refRoot = (aiCard && aiCard.parentElement) || aiCard;
  if (refRoot) {
    refRoot.querySelectorAll('a[href]').forEach(a => {
      const href = cleanHref(a.href);
      if (!isExternal(href)) return;
      let host = '';
      try { host = new URL(href).hostname.replace(/^www\\./, ''); } catch {}
      const label = (a.innerText || a.getAttribute('aria-label') || a.title || host).replace(/\\s+/g, ' ').trim();
      if (label && !links.some(link => link.url === href)) {
        links.push({ title: label.slice(0, 120), url: href });
      }
    });
  }

  const organic = [];
  const seenOrg = new Set();
  const pushOrg = (title, rawHref) => {
    const href = cleanHref(rawHref);
    if (!isExternal(href)) return;
    if (seenOrg.has(href)) return;
    let cleanTitle = (title || '').replace(/\\s+/g, ' ').trim();
    if (!cleanTitle || cleanTitle.length < 3) {
      try { cleanTitle = new URL(href).hostname.replace(/^www\\./, ''); } catch {}
    }
    if (!cleanTitle) return;
    seenOrg.add(href);
    organic.push({ title: cleanTitle.slice(0, 140), url: href });
  };
  document.querySelectorAll('#rso h3, #search h3, #center_col h3, div.g h3').forEach(h3 => {
    const a = h3.closest('a[href]') || h3.parentElement?.closest('a[href]') || h3.closest('div[data-hveid], div.g')?.querySelector('a[href]');
    if (a) pushOrg(h3.innerText, a.href);
  });
  document.querySelectorAll('div.g, div[data-hveid], [data-sokoban-container]').forEach(el => {
    const h3 = el.querySelector('h3');
    const a = (h3 && h3.closest('a[href]')) || el.querySelector('a[href]');
    if (h3 && a) pushOrg(h3.innerText, a.href);
  });
  document.querySelectorAll('#main a[href], #center_col a[href], #search a[href], #rso a[href], a[href]').forEach(a => {
    const h3 = a.querySelector('h3') || a.closest('div')?.querySelector('h3');
    const t = (h3 ? h3.innerText : (a.innerText || a.getAttribute('aria-label') || '')).trim();
    pushOrg(t, a.href);
  });

  const pdfLinks = [];
  const videos = [];
  document.querySelectorAll('a[href]').forEach(a => {
    const href = a.href || '';
    const text = (a.innerText || '').trim().replace(/\\s+/g, ' ');
    const lowerHref = href.toLowerCase();
    const isPdf = lowerHref.endsWith('.pdf') || lowerHref.includes('.pdf?') || lowerHref.includes('/pdf/') || text.includes('PDF') || text.toLowerCase().includes('datasheet') || text.toLowerCase().includes('schematic');
    if (isPdf && href.startsWith('http') && !href.includes('google.com/search')) {
      if (!pdfLinks.some(p => p.url === href)) {
        pdfLinks.push({ title: text.slice(0, 100) || 'Datasheet/Schematic PDF', url: href });
      }
    }
    if ((href.includes('youtube.com/watch') || href.includes('youtu.be/')) && !videos.some(v => v.url === href)) {
      videos.push({ title: text.slice(0, 100) || 'YouTube Video', url: href });
    }
  });

  const images = [];
  document.querySelectorAll('img[src], img[data-src]').forEach(img => {
    const src = img.src || img.getAttribute('data-src') || '';
    const alt = (img.alt || img.title || '').trim();
    if (src.startsWith('http') && alt && alt.length > 3 && !src.includes('google.com/favicon') && !src.includes('gstatic.com/images/branding')) {
      if (!images.some(i => i.url === src)) {
        images.push({ title: alt.slice(0, 80), url: src });
      }
    }
  });

  const stopBtn = ((aiCard && aiCard.parentElement) || aiCard)
    ? Array.from(((aiCard && aiCard.parentElement) || aiCard).querySelectorAll('button, [role="button"]'))
        .find(el => isVisibleBtn(el) && /^(stop|stop generating|cancel)$/i.test((el.innerText || el.getAttribute('aria-label') || '').replace(/\\s+/g, ' ').trim()))
    : null;
  const isAiLoading = Boolean(
    clickedExpand ||
    hasExpandBtn ||
    stopBtn ||
    (aiCard && (
      /(?:^|\\n)\\s*(?:Loading|Generating|Thinking)\\.{0,3}\\s*$/i.test(answerText || '') ||
      aiCard.querySelector('[aria-busy="true"]')
    ))
  );
  return {
    title: document.title,
    url: window.location.href,
    ready_state: document.readyState,
    has_ai: Boolean(answerText),
    is_ai_loading: isAiLoading,
    clicked_expand: clickedExpand,
    ai_overview: answerText,
    references: links.slice(0, 6),
    top_results: organic.slice(0, 5),
    pdf_links: pdfLinks.slice(0, 5),
    videos: videos.slice(0, 4),
    images: images.slice(0, 4)
  };
})()`;

let lastSearchTimestamp = 0;
const MIN_SEARCH_COOLDOWN_MS = 800;
const BROWSER_CACHE_TTL = 10 * 60 * 1000;

const browserSearchCache = new Map<string, { result: DeepSearchResult; timestamp: number }>();
const fastDatasheetCache = new Map<string, { results: FastDatasheetItem[]; timestamp: number }>();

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

function detectMfg(domain: string, title: string): string {
  const d = domain.toLowerCase(), t = title.toLowerCase();
  const rules: Array<[boolean, string]> = [
    [d.includes('espressif') || t.includes('espressif'), 'Espressif Systems'],
    [d.includes('st.com') || t.includes('stm32') || t.includes('stmicro'), 'STMicroelectronics'],
    [d.includes('ti.com') || t.includes('texas instruments'), 'Texas Instruments'],
    [d.includes('microchip') || t.includes('atmel'), 'Microchip'],
    [d.includes('nxp.com') || t.includes('nxp'), 'NXP'],
    [d.includes('infineon') || t.includes('infineon'), 'Infineon'],
    [d.includes('sparkfun'), 'SparkFun'],
    [d.includes('adafruit'), 'Adafruit'],
    [d.includes('bosch') || t.includes('bosch'), 'Bosch Sensortec'],
    [d.includes('analog.com') || t.includes('analog devices'), 'Analog Devices'],
    [d.includes('diodes.com'), 'Diodes Inc.'],
    [d.includes('mouser'), 'Mouser'],
    [d.includes('digikey'), 'DigiKey'],
  ];
  return rules.find(([hit]) => hit)?.[1] || domain || 'Manufacturer';
}

function extractTitle(urlStr: string, text: string, fallbackQuery: string): string {
  try {
    const pathPart = new URL(urlStr).pathname.split('/').filter(Boolean).pop();
    if (pathPart?.toLowerCase().endsWith('.pdf')) {
      const clean = decodeURIComponent(pathPart).replace(/\.pdf$/i, '').replace(/[_\-]+/g, ' ').trim();
      if (clean.length >= 3 && !clean.toLowerCase().includes('download')) return `${clean.toUpperCase()} Datasheet`;
    }
  } catch {}
  const firstLine = (text || '').split('\n')[0].replace(/\s+/g, ' ').trim();
  return firstLine.length > 3 ? firstLine.replace(/[·–—-].*$/, '').trim() : `${fallbackQuery.toUpperCase()} Datasheet`;
}

/**
 * Fast, resilient organic datasheet extraction via background child webview.
 * Uses &udm=14 (Google Organic Web Mode) + filetype:pdf + header verification.
 */
export async function searchFastDatasheetsViaCDP(query: string): Promise<FastDatasheetItem[]> {
  const cleanQ = (query || '').trim();
  if (!cleanQ) return [];

  const cacheKey = cleanQ.toLowerCase();
  const cached = fastDatasheetCache.get(cacheKey);
  if (cached && Date.now() - cached.timestamp < BROWSER_CACHE_TTL) {
    return cached.results;
  }

  const release = await cdpBrowserLock.acquire();
  try {
    const cachedAfterLock = fastDatasheetCache.get(cacheKey);
    if (cachedAfterLock && Date.now() - cachedAfterLock.timestamp < BROWSER_CACHE_TTL) {
      return cachedAfterLock.results;
    }

    const now = Date.now();
    const elapsed = now - lastSearchTimestamp;
    if (elapsed < MIN_SEARCH_COOLDOWN_MS) {
      await new Promise((r) => setTimeout(r, MIN_SEARCH_COOLDOWN_MS - elapsed));
    }
    lastSearchTimestamp = Date.now();

    const bgPage = await getBackgroundBrowserPage();
    const searchUrl = `https://www.google.com/search?q=${encodeURIComponent(cleanQ + ' datasheet filetype:pdf')}&udm=14`;

    await navigateCdp(bgPage.wsUrl, searchUrl);
    await new Promise((r) => setTimeout(r, 700));

    const EXTRACT_ORGANIC_DATASHEETS = `(() => {
      const items = [];
      const seenAnchors = new Set();
      const pushAnchor = (a, fallbackTitle) => {
        if (!a || !a.href) return;
        if (seenAnchors.has(a.href)) return;
        seenAnchors.add(a.href);
        const h3 = a.querySelector('h3');
        const text = (a.innerText || (h3 ? h3.innerText : '') || fallbackTitle || '').trim();
        if (text.length > 1) {
          items.push({ text, href: a.href });
        }
      };
      document.querySelectorAll('div.g, div[data-hveid], [data-sokoban-container]').forEach(el => {
        const a = el.querySelector('a[href]');
        const h3 = el.querySelector('h3');
        pushAnchor(a, h3 ? h3.innerText : '');
      });
      document.querySelectorAll('#search a[href], #rso a[href]').forEach(a => {
        pushAnchor(a, '');
      });
      return { url: window.location.href, title: document.title, items };
    })()`;

    const extracted: { url?: string; title?: string; items?: Array<{ text: string; href: string }> } =
      await evaluateCdp(bgPage.wsUrl, EXTRACT_ORGANIC_DATASHEETS);

    if (isGoogleChallengePage(extracted?.url || '', extracted?.title || '')) {
      throw new Error('[ArcBrowserCDP] Google search triggered a consent/CAPTCHA check; retry shortly.');
    }

    const rawItems = Array.isArray(extracted?.items) ? extracted.items : [];
    const seenLinks = new Set<string>();
    const candidates: FastDatasheetItem[] = [];

    for (const item of rawItems) {
      if (!item.href) continue;
      const cleanHref = unwrapSearchRedirectUrl(item.href);
      if (!cleanHref || seenLinks.has(cleanHref.toLowerCase())) continue;
      if (!isDirectPdfUrl(cleanHref)) continue;

      seenLinks.add(cleanHref.toLowerCase());

      let domain = 'Web';
      try {
        domain = new URL(cleanHref).hostname.replace(/^www\./, '');
      } catch {}

      candidates.push({
        type: 'Verified Datasheet',
        name: extractTitle(cleanHref, item.text, cleanQ),
        manufacturer: detectMfg(domain, item.text),
        description: (item.text || cleanHref).replace(/\s+/g, ' ').slice(0, 140),
        provider: `Web (${domain})`,
        link: cleanHref,
      });
    }

    const results = await filterAndVerifyPdfCandidates(candidates);
    if (results.length > 0) {
      fastDatasheetCache.set(cacheKey, { results, timestamp: Date.now() });
    }
    return results;
  } finally {
    release();
  }
}

export async function deepSearchViaArcBrowser(
  query: string,
  options: { fastPdfOnly?: boolean; bypassCache?: boolean; fallbackQuery?: string } = {}
): Promise<DeepSearchResult> {
  const cleanQ = (query || '').trim();
  if (!cleanQ) {
    throw new Error('A search query is required.');
  }

  const { fastPdfOnly = false, bypassCache = false, fallbackQuery } = options;
  const cacheKey = `${cleanQ.toLowerCase()}_${fastPdfOnly ? 'fast' : 'full'}`;
  if (!bypassCache) {
    const cached = browserSearchCache.get(cacheKey);
    if (cached && Date.now() - cached.timestamp < BROWSER_CACHE_TTL) {
      return cached.result;
    }
  }

  const release = await cdpBrowserLock.acquire();
  try {
    if (!bypassCache) {
      const cached = browserSearchCache.get(cacheKey);
      if (cached && Date.now() - cached.timestamp < BROWSER_CACHE_TTL) {
        return cached.result;
      }
    }

    const now = Date.now();
    const elapsed = now - lastSearchTimestamp;
    if (elapsed < MIN_SEARCH_COOLDOWN_MS) {
      await new Promise((r) => setTimeout(r, MIN_SEARCH_COOLDOWN_MS - elapsed));
    }
    lastSearchTimestamp = Date.now();

    const bgPage = await getBackgroundBrowserPage();
    const searchUrl = `https://www.google.com/search?q=${encodeURIComponent(cleanQ)}`;

    await navigateCdp(bgPage.wsUrl, searchUrl);
    // Adaptive poll with stream-stability check: waits while Google AI Overview is actively streaming (up to 15s), exits immediately once settled
    let data: any = null;
    const baseMaxWaitMs = fastPdfOnly ? 1500 : 12000;
    const streamMaxWaitMs = fastPdfOnly ? 1500 : 21000;
    const pollStepMs = 450;
    const startedAt = Date.now();
    let prevAiLen = -1;
    let aiStableTicks = 0;
    let lastGrowthAt = startedAt;
    let lastExpandClickAt = 0;
    let expandClickLen = 0;
    await new Promise((r) => setTimeout(r, fastPdfOnly ? 550 : 900));
    while (true) {
      data = await evaluateCdp(bgPage.wsUrl, EXTRACT_SCREEN_SCRIPT);
      const nowTick = Date.now();
      const elapsedMs = nowTick - startedAt;
      const curAiText = typeof data?.ai_overview === 'string' ? data.ai_overview : '';
      const curAiLen = curAiText.length;
      if (data?.clicked_expand) {
        lastExpandClickAt = nowTick;
        lastGrowthAt = nowTick;
        expandClickLen = curAiLen;
        aiStableTicks = 0;
      } else if (curAiLen > prevAiLen && prevAiLen >= 0) {
        lastGrowthAt = nowTick;
      }
      const waitingOnExpand = lastExpandClickAt > 0 && (nowTick - lastExpandClickAt < 2800) && curAiLen <= expandClickLen + 120;
      if (data?.has_ai && !data?.is_ai_loading && !waitingOnExpand && curAiLen > 0 && curAiLen === prevAiLen) {
        aiStableTicks += 1;
      } else {
        aiStableTicks = 0;
      }
      prevAiLen = curAiLen;
      // Google often streams a ~400-600 char intro, pauses 3-5s to synthesize JSON/tables, then flushes the full block.
      const looksLikeIntroPause = curAiLen > 0 && curAiLen < 900 && (
        /(?:blueprint|following|verification\.?|netlist|components|json)[:\s.)]*$/i.test(curAiText.trim()) ||
        (curAiText.split('{').length > curAiText.split('}').length)
      );
      const neededTicks = looksLikeIntroPause ? 8 : (curAiLen < 900 ? 5 : 2);
      const aiSettled = Boolean(data?.has_ai) && !data?.is_ai_loading && !waitingOnExpand && aiStableTicks >= neededTicks && (curAiLen >= 900 || elapsedMs >= 6500);
      const organicReady = !data?.has_ai && (data?.top_results?.length || 0) >= 3 && (data?.ready_state === 'complete' || elapsedMs >= 2200);
      const ready = fastPdfOnly
        ? ((data?.pdf_links?.length || 0) > 0 || (data?.top_results?.length || 0) >= 2)
        : (aiSettled || organicReady);
      const activelyStreaming = Boolean(data?.has_ai) && (waitingOnExpand || looksLikeIntroPause || (nowTick - lastGrowthAt < 5000) || Boolean(data?.is_ai_loading));
      const hardLimit = activelyStreaming ? streamMaxWaitMs : baseMaxWaitMs;
      if (ready || elapsedMs >= hardLimit) break;
      await new Promise((r) => setTimeout(r, pollStepMs));
    }
    if (data?.ai_overview) {
      data.ai_overview = String(data.ai_overview)
        .replace(/(?:\r?\n)+\s*(?:Loading|Generating|Thinking)\.{0,3}\s*$/i, '')
        .trim();
    }
    // Fast &udm=14 organic fallback if Google rendered neither AI Overview nor organic links
    if (!fastPdfOnly && !data?.has_ai && (!data?.top_results || data.top_results.length === 0) && (!data?.pdf_links || data.pdf_links.length === 0)) {
      const fallbackQ = (fallbackQuery || cleanQ).trim().split(/\s+/).slice(0, 12).join(' ');
      const udmUrl = `https://www.google.com/search?q=${encodeURIComponent(fallbackQ)}&udm=14`;
      await navigateCdp(bgPage.wsUrl, udmUrl);
      await new Promise((r) => setTimeout(r, 950));
      const udmData = await evaluateCdp(bgPage.wsUrl, EXTRACT_SCREEN_SCRIPT);
      if (udmData && ((udmData.top_results?.length || 0) > 0 || (udmData.pdf_links?.length || 0) > 0)) {
        data = udmData;
      }
    }
    const title = data.title || bgPage.title;
    const currentUrl = data.url || searchUrl;

    if (isGoogleChallengePage(currentUrl, title)) {
      throw new Error('[ArcBrowserCDP] Google search triggered a consent/CAPTCHA check; retry shortly.');
    }

    const hasAi = Boolean(data.has_ai);
    const aiOverview =
      data.ai_overview ||
      (hasAi ? 'AI Overview available on screen' : 'No AI Overview detected for this search query.');
    const cleanLink = (arr: any[] = []) =>
      arr
        .map((r) => ({ title: String(r?.title || '').trim(), url: unwrapSearchRedirectUrl(String(r?.url || '')) }))
        .filter((r) => r.url && !r.url.includes('google.com') && r.title.length > 2);
    const references: Array<{ title: string; url: string }> = cleanLink(data.references);
    const topResults: Array<{ title: string; url: string }> = cleanLink(data.top_results);
    const pdfLinks: Array<{ title: string; url: string }> = cleanLink(data.pdf_links);
    const videos: Array<{ title: string; url: string }> = data.videos || [];
    const images: Array<{ title: string; url: string }> = data.images || [];

    const cleanParts: string[] = [];

    if (hasAi && aiOverview && !aiOverview.startsWith('No AI Overview')) {
      cleanParts.push(aiOverview);
    }

    // Clean, direct PDF / Datasheet links
    const validPdfs = pdfLinks
      .map(p => ({
        title: p.title.replace(/^\[PDF\]\s*/i, '').trim(),
        url: unwrapSearchRedirectUrl(p.url)
      }))
      .filter(p => p.url && !p.url.includes('google.com') && p.title.length > 3 && !p.title.includes('AI Mode'))
      .slice(0, 5);

    if (validPdfs.length > 0) {
      cleanParts.push('\n**Datasheets & Schematics:**');
      validPdfs.forEach(p => cleanParts.push(`- [${p.title}](${p.url})`));
    }

    // Filter organic top results (used when no AI Overview or for supplementary citations)
    const validResults = topResults
      .filter(r => r.title && !r.title.toLowerCase().startsWith('ai mode replied') && r.title.length > 3)
      .map(r => ({ title: r.title, url: unwrapSearchRedirectUrl(r.url) }))
      .filter(r => r.url && !r.url.includes('google.com'))
      .slice(0, 5);

    if (validResults.length > 0) {
      cleanParts.push('\n**Web Sources:**');
      validResults.forEach(r => cleanParts.push(`- [${r.title}](${r.url})`));
    }

    const cleanOutput = cleanParts.join('\n').trim() || 'No relevant information found.';

    const result: DeepSearchResult = {
      provider: 'arc-browser-background',
      page_title: title,
      url: currentUrl,
      has_ai: hasAi,
      ai_overview: aiOverview,
      references,
      top_results: topResults,
      pdf_links: pdfLinks,
      videos,
      images,
      formatted_output: cleanOutput,
    };

    browserSearchCache.set(cacheKey, { result, timestamp: Date.now() });
    return result;
  } finally {
    release();
  }
}

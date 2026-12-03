/**
 * DatasheetProviders.ts
 * 
 * Exact port of the working reference app (C:\Users\jagadeesh\Downloads\partworks-scraper).
 * Uses Tauri proxy commands for HTTP — same logic as the original Node.js/axios app.
 * Priority: DuckDuckGo → SparkFun → Analog Devices → Datasheet Archive
 */

import { invoke } from '@tauri-apps/api/core';
import { fetchWithTimeout } from '../utils/fetchWithTimeout';
import { isDirectPdfUrl, unwrapSearchRedirectUrl } from './web/pdfLinkUtils';

export interface ComponentResult {
    type: string;
    name: string;
    manufacturer: string;
    description: string;
    provider: string;
    link: string;
    inlineVerified?: boolean;
}

async function safeProxyFetch(url: string, headers?: any): Promise<{ content: string }> {
    const hasTauri = typeof window !== 'undefined' && Boolean((window as any).__TAURI_INTERNALS__?.invoke || (window as any).__TAURI__?.invoke);
    if (hasTauri) {
        try {
            return await invoke<{ content_type: string; content: string }>('proxy_fetch', { url, headers: headers || {} });
        } catch {}
    }
    try {
        const res = await fetchWithTimeout(url, { headers: headers || {}, timeoutMs: 12000 });
        const content = await res.text();
        return { content };
    } catch {
        return { content: '' };
    }
}

async function safeProxyFetchPost(url: string, body: string, headers?: any): Promise<{ content: string }> {
    const hasTauri = typeof window !== 'undefined' && Boolean((window as any).__TAURI_INTERNALS__?.invoke || (window as any).__TAURI__?.invoke);
    if (hasTauri) {
        try {
            return await invoke<{ content_type: string; content: string }>('proxy_fetch_post', { url, body, headers: headers || {} });
        } catch {}
    }
    try {
        const res = await fetchWithTimeout(url, {
            method: 'POST',
            headers: headers || { 'Content-Type': 'application/x-www-form-urlencoded' },
            body,
            timeoutMs: 12000,
        });
        const content = await res.text();
        return { content };
    } catch {
        return { content: '' };
    }
}

// ─── DDG Lite HTML Parser ────────────────────────────────────────────────────
function parseDDGHtml(html: string): string[] {
    const urls: string[] = [];
    const re1 = /<a[^>]+class="(?:result-link|result__a|result__snippet)"[^>]+href="([^"]+)"/gi;
    let m: RegExpExecArray | null;
    while ((m = re1.exec(html)) !== null) {
        let href = m[1];
        if (href.includes('uddg=')) {
            try { href = decodeURIComponent(href.split('uddg=')[1].split('&')[0]); } catch {}
        }
        if (href.startsWith('http')) urls.push(href);
    }
    if (urls.length === 0) {
        const re2 = /href="(https?[^"]*\.pdf[^"]*)"/gi;
        while ((m = re2.exec(html)) !== null) {
            let href = m[1];
            if (href.includes('uddg=')) {
                try { href = decodeURIComponent(href.split('uddg=')[1].split('&')[0]); } catch {}
            }
            if (href.startsWith('http')) urls.push(href);
        }
    }
    return [...new Set(urls)];
}


export function detectManufacturerFromDomain(domain: string): string {
    const d = domain.toLowerCase();
    if (d.includes('ti.com')) return 'Texas Instruments';
    if (d.includes('analog.com') || d.includes('adi.')) return 'Analog Devices';
    if (d.includes('espressif.com')) return 'Espressif';
    if (d.includes('st.com')) return 'STMicroelectronics';
    if (d.includes('microchip.com')) return 'Microchip';
    if (d.includes('nxp.com')) return 'NXP';
    if (d.includes('infineon.com')) return 'Infineon';
    if (d.includes('renesas.com')) return 'Renesas';
    if (d.includes('sparkfun.com')) return 'SparkFun';
    if (d.includes('adafruit.com')) return 'Adafruit';
    if (d.includes('diodes.com')) return 'Diodes Inc.';
    if (d.includes('onsemi.com')) return 'onsemi';
    if (d.includes('mouser.com')) return 'Mouser';
    if (d.includes('digikey.com')) return 'DigiKey';
    return domain;
}

export function extractCleanTitleFromUrl(urlStr: string, queryFallback: string): string {
    try {
        const u = new URL(urlStr);
        const pathPart = u.pathname.split('/').filter(Boolean).pop();
        if (pathPart && pathPart.toLowerCase().endsWith('.pdf')) {
            const clean = decodeURIComponent(pathPart)
                .replace(/\.pdf$/i, '')
                .replace(/[\_\-]+/g, ' ')
                .trim();
            if (clean.length >= 3 && !clean.toLowerCase().includes('download') && !clean.toLowerCase().includes('datasheet')) {
                return clean.toUpperCase() + ' Datasheet';
            }
            if (clean.length >= 3) {
                return clean.toUpperCase();
            }
        }
    } catch {}
    return queryFallback.toUpperCase() + ' Datasheet';
}

// ─── Providers ───────────────────────────────────────────────────────────────

export async function searchDuckDuckGo(query: string): Promise<ComponentResult[]> {
    const results: ComponentResult[] = [];
    try {
        const q = query + ' datasheet filetype:pdf';
        const res = await safeProxyFetchPost('https://html.duckduckgo.com/html/?q=' + encodeURIComponent(q), 'q=' + encodeURIComponent(q), {
            'Content-Type': 'application/x-www-form-urlencoded',
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'
        });
        const html = res.content;
        const urls = parseDDGHtml(html);
        for (const rawHref of urls) {
            const href = unwrapSearchRedirectUrl(rawHref);
            if (isDirectPdfUrl(href)) {
                let domain = 'Web Datasheet';
                try { domain = new URL(href).hostname.replace('www.', ''); } catch {}
                results.push({
                    type: 'Web Search Fallback',
                    name: extractCleanTitleFromUrl(href, query),
                    manufacturer: detectManufacturerFromDomain(domain),
                    description: 'Datasheet found via DuckDuckGo (' + domain + ')',
                    provider: 'DuckDuckGo (' + domain + ')',
                    link: href
                });
            }
        }
    } catch {}
    return results.slice(0, 25);
}

export async function searchBingPDFs(query: string): Promise<ComponentResult[]> {
    const results: ComponentResult[] = [];
    try {
        const q = query + ' datasheet filetype:pdf';
        const res = await safeProxyFetch('https://www.bing.com/search?q=' + encodeURIComponent(q) + '&form=QBLH&ensearch=1', {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
            'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        });
        const html = res.content;
        const seen = new Set<string>();
        const re = /href="([^"]+)"/gi;
        let m: RegExpExecArray | null;
        while ((m = re.exec(html)) !== null) {
            const href = unwrapSearchRedirectUrl(m[1]);
            if (isDirectPdfUrl(href) && !seen.has(href.toLowerCase())) {
                seen.add(href.toLowerCase());
                let domain = 'Web';
                try { domain = new URL(href).hostname.replace('www.', ''); } catch {}
                results.push({
                    type: 'Web Search PDF',
                    name: extractCleanTitleFromUrl(href, query),
                    manufacturer: detectManufacturerFromDomain(domain),
                    description: 'Datasheet found via Bing (' + domain + ')',
                    provider: 'Bing (' + domain + ')',
                    link: href
                });
            }
        }
        if (results.length === 0 && html.includes('si_ST')) {
            console.log('[Bing] Challenge detected. Failing over...');
        }
    } catch {}
    return results.slice(0, 25);
}

export async function searchGlobalWebDatasheets(query: string): Promise<ComponentResult[]> {
    const results: ComponentResult[] = [];
    const seen = new Set<string>();

    const isPackagedTauriOrigin =
        typeof window !== 'undefined' &&
        (window.location.protocol === 'tauri:' || window.location.hostname === 'tauri.localhost');

    if (!isPackagedTauriOrigin) {
        try {
            // Dev fast path: Query Vite dev server same-origin harness endpoint
            const res = await fetch(`/__harness/datasheet_search?q=${encodeURIComponent(query)}`);
            const ct = (res.headers.get('content-type') || '').toLowerCase();
            if (res.ok && ct.includes('application/json')) {
                const data = await res.json();
                if (data.status === 'success' && Array.isArray(data.results)) {
                    for (const item of data.results) {
                        const cleanLink = unwrapSearchRedirectUrl(item.link || '');
                        if (!isDirectPdfUrl(cleanLink) || seen.has(cleanLink.toLowerCase())) continue;
                        seen.add(cleanLink.toLowerCase());
                        results.push({
                            type: item.type || 'Verified Datasheet',
                            name: item.name || query.toUpperCase() + ' Datasheet',
                            manufacturer: item.manufacturer || 'Manufacturer',
                            description: item.description || 'Verified Technical Documentation',
                            provider: item.provider || 'Global Web',
                            link: cleanLink,
                            inlineVerified: Boolean(item.inlineVerified),
                        });
                    }
                    if (results.length > 0) return results.slice(0, 30);
                }
            }
        } catch (e) {
            console.warn('[DatasheetProviders] Harness search fallback:', e);
        }
    }

    // Direct fallback if outside dev server or harness
    try {
        const { searchFastDatasheetsViaCDP } = await import('./web/arcBrowserSearch');
        const items = await searchFastDatasheetsViaCDP(query);
        for (const item of items) {
            const cleanLink = unwrapSearchRedirectUrl(item.link || '');
            if (!isDirectPdfUrl(cleanLink) || seen.has(cleanLink.toLowerCase())) continue;
            seen.add(cleanLink.toLowerCase());
            results.push({
                type: item.type,
                name: item.name,
                manufacturer: item.manufacturer,
                description: item.description,
                provider: item.provider,
                link: cleanLink,
                inlineVerified: Boolean(item.inlineVerified),
            });
        }
    } catch (err) {
        console.warn('[DatasheetProviders] Direct CDP fallback note:', err);
    }

    return results.slice(0, 30);
}

export async function searchGoogle(query: string): Promise<ComponentResult[]> {
    return searchGlobalWebDatasheets(query);
}

export async function searchSparkFun(query: string): Promise<ComponentResult[]> {
    const results: ComponentResult[] = [];
    try {
        const q = query + ' datasheet pdf site:cdn.sparkfun.com';
        const res = await safeProxyFetchPost('https://lite.duckduckgo.com/lite/', 'q=' + encodeURIComponent(q), {
            'Content-Type': 'application/x-www-form-urlencoded',
            'User-Agent': 'Mozilla/5.0'
        });
        const urls = parseDDGHtml(res.content);
        for (const rawHref of urls) {
            const href = unwrapSearchRedirectUrl(rawHref);
            if (isDirectPdfUrl(href)) {
                results.push({
                    type: 'Module Datasheet',
                    name: query.toUpperCase() + ' SparkFun',
                    manufacturer: 'SparkFun',
                    description: 'Documentation from SparkFun',
                    provider: 'SparkFun',
                    link: href
                });
            }
        }
    } catch {}
    return results.slice(0, 25);
}

export async function searchAnalogDevices(query: string): Promise<ComponentResult[]> {
    const part = query.toUpperCase().trim();
    if (!part || part.length < 3 || !/^(AD|LTC|TMC|MAX|LT|LTST|HMC|LT3|ADXL)/.test(part)) return [];
    return [{
        type: 'Verified Datasheet',
        name: part,
        manufacturer: 'Analog Devices',
        description: 'Direct manufacturer documentation.',
        provider: 'Analog Devices',
        link: `https://www.analog.com/media/en/technical-documentation/data-sheets/${part}.pdf`
    }];
}

export async function searchDatasheetArchive(query: string): Promise<ComponentResult[]> {
    const results: ComponentResult[] = [];
    try {
        const res = await safeProxyFetch(
            `https://www.datasheetarchive.com/${encodeURIComponent(query)}-datasheet.html`,
            { 'User-Agent': 'Mozilla/5.0' }
        );
        const html = res.content;
        const tableRe = /<table[^>]*>([\s\S]*?)<\/table>/gi;
        let tableM: RegExpExecArray | null;
        while ((tableM = tableRe.exec(html)) !== null) {
            const tableHtml = tableM[1];
            const thRe = /<th[^>]*>([^<]*)<\/th>/gi;
            const headers: string[] = [];
            let thM: RegExpExecArray | null;
            while ((thM = thRe.exec(tableHtml)) !== null) headers.push(thM[1].trim().toLowerCase());
            const partIdx = headers.findIndex(h => h.includes('part'));
            const pdfIdx  = headers.findIndex(h => h === 'pdf' || h.includes('download'));
            if (partIdx === -1 || pdfIdx === -1) continue;

            const trRe = /<tr[^>]*>([\s\S]*?)<\/tr>/gi;
            let trM: RegExpExecArray | null;
            while ((trM = trRe.exec(tableHtml)) !== null) {
                const cells: string[] = [];
                const tdRe = /<td[^>]*>([\s\S]*?)<\/td>/gi;
                let tdM: RegExpExecArray | null;
                while ((tdM = tdRe.exec(trM[1])) !== null) cells.push(tdM[1]);
                if (cells.length <= pdfIdx) continue;
                const pdfLinkM = /href="([^"]+)"/i.exec(cells[pdfIdx]);
                if (!pdfLinkM) continue;
                let link = pdfLinkM[1];
                link = link.startsWith('//') ? 'https:' + link : link.startsWith('http') ? link : 'https://www.datasheetarchive.com' + (link.startsWith('/') ? '' : '/') + link;
                link = unwrapSearchRedirectUrl(link);
                if (!isDirectPdfUrl(link)) continue;
                results.push({
                    type: 'Datasheet',
                    name: cells[partIdx].replace(/<[^>]+>/g, '').trim(),
                    manufacturer: 'Various',
                    description: 'Industrial documentation.',
                    provider: 'Datasheet Archive',
                    link
                });
            }
        }
    } catch {}
    return results.slice(0, 50);
}

export async function resolveLink(url: string): Promise<string> {
    if (!url) return '';
    const unwrapped = unwrapSearchRedirectUrl(url);
    try {
        if (unwrapped.includes('datasheetarchive.com') || unwrapped.includes('trackingservlet')) {
            const res = await safeProxyFetch(unwrapped, { 'Referer': 'https://www.datasheetarchive.com/' });
            const html = res.content;
            const iframeM = /iframe[^>]+src="([^"]*\/viewer\?file=[^"]+)"/i.exec(html);
            if (iframeM) {
                const u = new URL('https://www.datasheetarchive.com' + iframeM[1]);
                const file = u.searchParams.get('file');
                if (file) return unwrapSearchRedirectUrl(decodeURIComponent(file));
            }
        }
    } catch {}
    return unwrapped;
}

export interface SearchResponse {
    results: ComponentResult[];
    stats: Record<string, number>;
}

export async function searchAllProviders(query: string): Promise<SearchResponse> {
    console.log('[Providers] Intelligence Fetch:', query);
    const results = await Promise.allSettled([
        searchGoogle(query),
        searchDuckDuckGo(query),
        searchBingPDFs(query),
        searchSparkFun(query),
        searchAnalogDevices(query),
        searchDatasheetArchive(query),
    ]);

    const ordered: ComponentResult[] = [];
    results.forEach(r => { if (r.status === 'fulfilled') ordered.push(...r.value); });

    const seen = new Set<string>();
    const unique: ComponentResult[] = [];
    for (const item of ordered) {
        const cleanLink = unwrapSearchRedirectUrl(item.link);
        if (!isDirectPdfUrl(cleanLink)) continue;
        let key = cleanLink.toLowerCase();
        try { const u = new URL(cleanLink); key = (u.origin + u.pathname).toLowerCase(); } catch {}
        if (!seen.has(key)) {
            seen.add(key);
            unique.push({ ...item, link: cleanLink });
        }
    }

    return {
        results: unique.slice(0, 20),
        stats: { 'Results': unique.length }
    };
}

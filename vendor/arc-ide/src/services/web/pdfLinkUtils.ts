/**
 * pdfLinkUtils.ts — Strict direct-PDF validation, redirect unwrapping,
 * and header probing so "View" opens inline PDFs in the external browser
 * instead of HTML webpages or forced attachment downloads.
 */

import { publicWebUrl } from './localWeb';

const BLOCKED_SEARCH_HOSTS = [
    'google.',
    'bing.com',
    'microsoft.com',
    'msn.com',
    'duckduckgo.com',
    'yahoo.com',
    'yandex.',
];

const BLOCKED_HTML_AGGREGATOR_HOSTS = [
    'alldatasheet.',
    'datasheetarchive.',
    'datasheetcatalog.',
    'datasheets.com',
    'datasheetspdf.',
    'datasheet4u.',
    'octopart.',
    'findchips.',
    'youtube.com',
    'youtu.be',
    'wikipedia.org',
    'reddit.com',
];

const NON_PDF_EXTENSIONS = [
    '.html',
    '.htm',
    '.php',
    '.asp',
    '.aspx',
    '.jsp',
    '.cfm',
    '.shtml',
    '.txt',
    '.md',
];

export type PdfProbeStatus = 'inline-pdf' | 'attachment' | 'not-pdf' | 'unknown';

export interface PdfProbeResult {
    status: PdfProbeStatus;
    finalUrl: string;
}

function decodeBase64UrlUtf8(input: string): string {
    const padded =
        input.replace(/-/g, '+').replace(/_/g, '/') +
        '==='.slice(0, (4 - (input.length % 4)) % 4);
    if (typeof atob === 'function') {
        const binary = atob(padded);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) {
            bytes[i] = binary.charCodeAt(i);
        }
        return new TextDecoder().decode(bytes);
    }
    if (typeof Buffer !== 'undefined') {
        return Buffer.from(padded, 'base64').toString('utf8');
    }
    return '';
}

/**
 * Unwraps Google (/url?q=...), Bing (/ck/a?u=a1...), and DuckDuckGo (uddg=...)
 * redirect URLs down to the real target URL.
 */
export function unwrapSearchRedirectUrl(rawUrl: string): string {
    let current = (rawUrl || '').trim();
    if (!current) return '';
    if (current.startsWith('//')) current = 'https:' + current;

    for (let depth = 0; depth < 3; depth++) {
        let next = current;

        if (next.includes('bing.com/ck/a') || next.startsWith('/ck/a')) {
            try {
                const full = next.startsWith('http') ? next : 'https://www.bing.com' + next;
                const parsed = new URL(full);
                const u = parsed.searchParams.get('u');
                if (u && u.length > 2) {
                    const decoded = decodeBase64UrlUtf8(u.slice(2));
                    if (decoded.startsWith('http')) next = decoded;
                }
            } catch {}
        } else if (next.includes('uddg=')) {
            try {
                const full = next.startsWith('http')
                    ? next
                    : 'https://duckduckgo.com' + (next.startsWith('/') ? '' : '/') + next;
                const parsed = new URL(full);
                const uddg = parsed.searchParams.get('uddg');
                if (uddg && uddg.startsWith('http')) next = uddg;
            } catch {
                try {
                    const fallback = decodeURIComponent(next.split('uddg=')[1].split('&')[0]);
                    if (fallback.startsWith('http')) next = fallback;
                } catch {}
            }
        } else if (next.includes('/url?') || next.includes('google.com/url')) {
            try {
                const full = next.startsWith('http') ? next : 'https://www.google.com' + next;
                const parsed = new URL(full);
                const target = parsed.searchParams.get('q') || parsed.searchParams.get('url');
                if (target && target.startsWith('http')) next = target;
            } catch {}
        }

        if (next === current) break;
        current = next;
    }

    return current;
}

/**
 * Returns true strictly for direct .pdf file URLs and rejects search engines,
 * HTML datasheet aggregators, and webpage endpoints.
 */
export function isDirectPdfUrl(rawUrl: string): boolean {
    const clean = unwrapSearchRedirectUrl(rawUrl);
    if (!clean) return false;

    let parsed: URL;
    try {
        parsed = new URL(publicWebUrl(clean));
    } catch {
        return false;
    }

    const host = parsed.hostname.toLowerCase();
    const fullLower = clean.toLowerCase();

    if (BLOCKED_SEARCH_HOSTS.some((blocked) => host.includes(blocked))) return false;
    if (BLOCKED_HTML_AGGREGATOR_HOSTS.some((blocked) => host.includes(blocked))) return false;
    if (fullLower.includes('mouser.com/productdetail') || fullLower.includes('digikey.com/en/products')) {
        return false;
    }
    if (host === 'github.com' && !parsed.pathname.toLowerCase().includes('/raw/')) {
        return false;
    }

    const pathnameLower = parsed.pathname.toLowerCase();
    if (NON_PDF_EXTENSIONS.some((ext) => pathnameLower.endsWith(ext))) return false;

    return pathnameLower.endsWith('.pdf');
}

function classifyHeaders(
    finalUrl: string,
    contentType: string,
    contentDisposition: string
): PdfProbeResult {
    const ct = contentType.toLowerCase();
    const cd = contentDisposition.toLowerCase();

    if (cd.includes('attachment')) {
        return { status: 'attachment', finalUrl };
    }
    if (ct.includes('text/html') || ct.includes('application/xhtml') || ct.includes('text/plain')) {
        return { status: 'not-pdf', finalUrl };
    }
    if (ct.includes('application/octet-stream')) {
        return { status: 'attachment', finalUrl };
    }
    if (ct.includes('application/pdf')) {
        return isDirectPdfUrl(finalUrl)
            ? { status: 'inline-pdf', finalUrl }
            : { status: 'not-pdf', finalUrl };
    }
    return { status: 'unknown', finalUrl };
}

/**
 * Browser-only, credential-free probe. Desktop probes use the native redirect guard.
 */
export async function probeDirectPdfHeaders(url: string, timeoutMs = 2200): Promise<PdfProbeResult> {
    const cleanUrl = unwrapSearchRedirectUrl(url);
    if (!isDirectPdfUrl(cleanUrl) || typeof window === 'undefined' || typeof fetch !== 'function') {
        return { status: 'unknown', finalUrl: cleanUrl };
    }

    const headers = {
        'Accept': 'application/pdf,*/*',
    };

    const runRequest = async (method: 'HEAD' | 'GET'): Promise<Response> => {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        try {
            return await fetch(cleanUrl, {
                method,
                redirect: 'error',
                credentials: 'omit',
                mode: 'cors',
                signal: controller.signal,
                headers: method === 'GET' ? { ...headers, Range: 'bytes=0-511' } : headers,
            });
        } finally {
            clearTimeout(timer);
        }
    };

    try {
        let res = await runRequest('HEAD');
        if (res.status === 405 || res.status === 501) {
            res = await runRequest('GET');
        }
        const finalUrl = unwrapSearchRedirectUrl(res.url || cleanUrl);
        const ct = res.headers.get('content-type') || '';
        const cd = res.headers.get('content-disposition') || '';

        if (!res.ok && (res.status === 403 || res.status === 429)) {
            return { status: 'unknown', finalUrl };
        }
        if (res.status >= 400) {
            return { status: 'not-pdf', finalUrl };
        }
        if (res.body) void res.body.cancel().catch(() => {});
        return classifyHeaders(finalUrl, ct, cd);
    } catch {
        return { status: 'unknown', finalUrl: cleanUrl };
    }
}

function hasTauriRuntime(): boolean {
    return (
        typeof window !== 'undefined' &&
        Boolean((window as any).__TAURI_INTERNALS__?.invoke || (window as any).__TAURI__?.invoke)
    );
}

interface NativePdfHeaderProbe {
    url: string;
    final_url: string;
    status: number;
    content_type: string;
    content_disposition: string;
}

async function invokeNativeTauri<T>(cmd: string, args: Record<string, any>): Promise<T> {
    try {
        const mod = await import('@tauri-apps/api/core');
        if (mod && typeof mod.invoke === 'function') {
            return await mod.invoke<T>(cmd, args);
        }
    } catch {}
    const direct =
        (window as any).__TAURI_INTERNALS__?.invoke ||
        (window as any).__TAURI__?.invoke;
    if (typeof direct === 'function') {
        return await direct(cmd, args);
    }
    throw new Error('Tauri invoke unavailable');
}

async function probePdfHeadersViaTauri(urls: string[]): Promise<Map<string, PdfProbeResult> | null> {
    if (!hasTauriRuntime() || urls.length === 0) return null;
    try {
        const rows = await invokeNativeTauri<NativePdfHeaderProbe[]>('probe_pdf_headers', { urls });
        if (!Array.isArray(rows)) return null;

        const map = new Map<string, PdfProbeResult>();
        for (const row of rows) {
            const finalUrl = unwrapSearchRedirectUrl(row.final_url || row.url);
            if (row.status === 0) {
                map.set(row.url, { status: 'unknown', finalUrl });
                continue;
            }
            if (row.status === 403 || row.status === 429) {
                map.set(row.url, { status: 'unknown', finalUrl });
                continue;
            }
            if (row.status >= 400) {
                map.set(row.url, { status: 'not-pdf', finalUrl });
                continue;
            }
            map.set(
                row.url,
                classifyHeaders(
                    finalUrl,
                    row.content_type || '',
                    row.content_disposition || ''
                )
            );
        }
        return map;
    } catch {
        return null;
    }
}

/**
 * Filters candidate results to strict direct PDFs and verifies headers in parallel
 * (via the browser or guarded Tauri probe) so inline PDFs sort first
 * and HTML pages or forced attachments are dropped in both dev and consumer builds.
 */
export async function filterAndVerifyPdfCandidates<
    T extends { link: string; inlineVerified?: boolean }
>(items: T[], maxProbe = 15): Promise<T[]> {
    const deduped: T[] = [];
    const seen = new Set<string>();

    for (const item of items) {
        const cleanLink = unwrapSearchRedirectUrl(item.link);
        if (!isDirectPdfUrl(cleanLink)) continue;
        const key = cleanLink.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        deduped.push({ ...item, link: cleanLink });
    }

    const toProbe = deduped.slice(0, maxProbe);
    const remainder = deduped.slice(maxProbe);

    let probed: Array<{ item: T; probe: PdfProbeResult }> | null = null;
    if (hasTauriRuntime()) {
        const nativeMap = await probePdfHeadersViaTauri(toProbe.map((i) => i.link));
        if (nativeMap) {
            probed = toProbe.map((item) => ({
                item,
                probe: nativeMap.get(item.link) || { status: 'unknown', finalUrl: item.link },
            }));
        }
    } else if (typeof window !== 'undefined') {
        probed = await Promise.all(toProbe.map(async (item) => ({
            item, probe: await probeDirectPdfHeaders(item.link),
        })));
    }

    if (!probed) {
        return deduped;
    }

    const verified: T[] = [];
    const unverified: T[] = [];

    for (const { item, probe } of probed) {
        if (probe.status === 'not-pdf' || probe.status === 'attachment') {
            continue;
        }
        const finalLink = isDirectPdfUrl(probe.finalUrl) ? probe.finalUrl : item.link;
        if (probe.status === 'inline-pdf') {
            verified.push({ ...item, link: finalLink, inlineVerified: true });
        } else {
            unverified.push({ ...item, link: finalLink, inlineVerified: false });
        }
    }

    return [...verified, ...unverified, ...remainder];
}

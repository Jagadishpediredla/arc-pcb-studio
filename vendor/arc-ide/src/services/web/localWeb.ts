import { invoke } from '@tauri-apps/api/core';
import { Readability } from '@mozilla/readability';
import { validateSafeHttpUrl } from '../agents/core/ExecutionPolicyGuard';
import type { WebResponse, WebSearchResult } from './webClient';

export function publicWebUrl(raw: string): string {
  const checked = validateSafeHttpUrl(raw);
  if (!checked.valid) throw new Error(checked.reason);
  const url = new URL(raw);
  const host = url.hostname.toLowerCase();
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password
    || (url.port && !['80', '443'].includes(url.port))
    || host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')
    || !host.includes('.') || /^(127\.|10\.|192\.168\.|169\.254\.|0\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host)) {
    throw new Error('Only public HTTP(S) URLs without credentials are supported.');
  }
  url.hash = '';
  return url.href;
}

function textFromElement(root: Element): string {
  root.querySelectorAll('script,style,noscript,svg,nav,footer,header,aside,form,[hidden],[aria-hidden="true"]').forEach(el => el.remove());
  root.querySelectorAll('br').forEach(el => el.replaceWith('\n'));
  root.querySelectorAll('p,div,section,li,h1,h2,h3,h4,pre,tr').forEach(el => el.append('\n'));
  return (root.textContent || '').split('\n').map(line => line.trimEnd()).filter(line => line.trim()).join('\n').trim();
}

export function extractLocalHTML(html: string, url = 'https://example.com/', maxLength = 20000): WebResponse {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  doc.querySelectorAll('base').forEach(el => el.remove());
  const base = doc.createElement('base'); base.href = url; doc.head.prepend(base);
  const article = new Readability(doc.cloneNode(true) as Document, { maxElemsToParse: 50000 }).parse();
  const title = article?.title || doc.title || '';
  const root = article?.content
    ? new DOMParser().parseFromString(article.content, 'text/html').body
    : doc.querySelector('main,article,[role="main"]') || doc.body;
  const chars = Array.from(textFromElement(root));
  return { provider: 'local-readability', url, title, content: chars.slice(0, maxLength).join(''),
    content_type: 'text/plain', cached: false, truncated: chars.length > maxLength };
}

export function parseLocalDuckResults(html: string, maxResults: number): WebSearchResult[] {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  if (doc.querySelector('#challenge-form,#anomaly-modal,.anomaly-modal,form[action*="anomaly"]')) {
    throw new Error('DuckDuckGo blocked automated search with a challenge.');
  }
  const results: WebSearchResult[] = []; const seen = new Set<string>();
  for (const row of Array.from(doc.querySelectorAll('.result'))) {
    if (row.classList.contains('result--ad')) continue;
    const link = row.querySelector('a.result__a'); const href = link?.getAttribute('href');
    if (!href) continue;
    try {
      const redirect = new URL(href, 'https://duckduckgo.com');
      const target = ['duckduckgo.com', 'html.duckduckgo.com'].includes(redirect.hostname)
        ? redirect.searchParams.get('uddg') : redirect.href;
      if (!target) continue;
      const url = publicWebUrl(target); if (seen.has(url)) continue;
      const title = link?.textContent?.replace(/\s+/g, ' ').trim() || '';
      if (!title) continue;
      seen.add(url);
      results.push({ title, url, snippet: (row.querySelector('.result__snippet')?.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 3000) });
      if (results.length >= maxResults) break;
    } catch { /* Skip malformed links, keeping valid results. */ }
  }
  if (!results.length && !doc.querySelector('.no-results,.no-results__message,.result--no-result')) {
    throw new Error('DuckDuckGo returned an unrecognized page or blocked the request.');
  }
  return results;
}

async function proxyPage(url: string): Promise<{ content: string; content_type: string; final_url?: string }> {
  // Rust checks DNS and redirects, limits response bodies and enforces timeouts.
  const response = await invoke<{ content: string; content_type: string; final_url?: string }>('proxy_fetch', { url: publicWebUrl(url) });
  // The existing Rust browser proxy returns non-HTML bodies as base64.
  // Decode supported textual MIME types before extracting or returning them.
  if (!response.content_type.toLowerCase().includes('text/html')
    && /^(text\/(plain|markdown)|application\/(json|xhtml\+xml))(;|$)/i.test(response.content_type)) {
    response.content = new TextDecoder().decode(Uint8Array.from(atob(response.content), char => char.charCodeAt(0)));
  }
  if (response.content.length > 3 * 1024 * 1024) throw new Error('Page exceeded the 3 MB extraction limit.');
  return response;
}

export async function localSearch(query: string, maxResults: number): Promise<WebResponse> {
  const page = await proxyPage(`https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`);
  return { provider: 'local-duckduckgo', query, results: parseLocalDuckResults(page.content, maxResults), cached: false };
}

export async function localFetch(url: string, maxLength: number): Promise<WebResponse> {
  const safeUrl = publicWebUrl(url);
  try {
    const scraped = await invoke<{
      url: string;
      title: string;
      page_type: string;
      content_type: string;
      extraction_quality: number;
      markdown: string;
      truncated: boolean;
    }>('scrape_url_markdown', { url: safeUrl, maxLength });
    if (scraped?.markdown?.trim()) {
      return {
        provider: scraped.content_type?.includes('pdf') ? 'firecrawl-pdf-inspector' : 'firecrawl-html-extractor',
        url: scraped.url || safeUrl,
        title: scraped.title || '',
        content: scraped.markdown,
        content_type: 'text/markdown',
        truncated: scraped.truncated,
        cached: false,
      };
    }
  } catch { /* Fall back to proxyPage + Readability */ }

  const page = await proxyPage(safeUrl);
  const contentType = page.content_type.split(';')[0].trim();
  if (['text/html', 'application/xhtml+xml'].includes(contentType)) {
    const result = extractLocalHTML(page.content, page.final_url || safeUrl, maxLength);
    if (!result.content) throw new Error('Page contains no readable content; it may require JavaScript or a login.');
    return result;
  }
  if (!['text/plain', 'text/markdown', 'application/json'].includes(contentType)) {
    throw new Error(`Unsupported page type ${contentType}; use a download tool for binary documents.`);
  }
  const chars = Array.from(page.content);
  return { provider: 'local-direct', url: page.final_url || url, content: chars.slice(0, maxLength).join(''),
    content_type: contentType, truncated: chars.length > maxLength, cached: false };
}

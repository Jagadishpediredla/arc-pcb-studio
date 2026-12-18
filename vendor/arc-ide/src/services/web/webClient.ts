import { serverConfig } from '../serverConfig';
import { localFetch, localSearch, publicWebUrl } from './localWeb';

export interface WebSearchResult { title: string; url: string; snippet: string; score?: number }
export interface WebResponse {
  provider: string; query?: string; results?: WebSearchResult[];
  url?: string; title?: string; content?: string; content_type?: string;
  truncated?: boolean; cached: boolean; warnings?: string[];
}

class CloudWebError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

async function cloudRequest(action: 'search' | 'fetch', body: object): Promise<WebResponse> {
  // Prefer cloud even with local inference. Local Go remains available for development.
  const base = (serverConfig.getCloudUrl() || serverConfig.getActiveBaseUrl()).replace(/\/+$/, '');
  if (!base) throw new CloudWebError('Arc Cloud URL is not configured.', 0);
  const target = new URL(base);
  if (target.protocol !== 'https:' && !(target.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(target.hostname))) {
    throw new CloudWebError('Arc Cloud requires HTTPS.', 400);
  }
  const { AdkEndpointManager } = await import('../adk/client/adkEndpointManager');
  const headers = await new AdkEndpointManager().withAuthHeaders({ 'Content-Type': 'application/json' });
  const response = await fetch(`${base}/v1/web/${action}`, {
    method: 'POST', headers, body: JSON.stringify(body), signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) {
    let message = `Arc Cloud web request failed (HTTP ${response.status}).`;
    try { const error = await response.json(); message = error.message || error.error || message; } catch { /* Keep HTTP diagnostic. */ }
    throw new CloudWebError(message, response.status);
  }
  const data: WebResponse = await response.json();
  if (!data || typeof data.provider !== 'string' || (action === 'search' ? !Array.isArray(data.results) : typeof data.content !== 'string')) {
    throw new CloudWebError('Arc Cloud returned an invalid web response.', 502);
  }
  return data;
}

async function withFallback(action: 'search' | 'fetch', body: object, fallback: () => Promise<WebResponse>): Promise<WebResponse> {
  try { return await cloudRequest(action, body); }
  catch (error) {
    // Never bypass authentication, quota or input failures with local retrieval.
    if (error instanceof CloudWebError && error.status >= 400 && error.status < 500 && error.status !== 404) throw error;
    try {
      const result = await fallback();
      return { ...result, warnings: [...(result.warnings || []), 'Arc Cloud unavailable; used local retrieval.'] };
    } catch (localError) {
      const statusCode = error instanceof CloudWebError && error.status ? error.status : 0;
      const cloudMsg = error instanceof Error ? error.message : 'unavailable';
      const localMsg = localError instanceof Error ? localError.message : 'unavailable';
      const prefix = statusCode ? `[HTTP ${statusCode}] ` : '';
      throw new Error(`${prefix}Cloud: ${cloudMsg} | Local: ${localMsg}`);
    }
  }
}

export async function searchWeb(query: string, maxResults = 5): Promise<WebResponse> {
  query = query.trim();
  if (!query || new TextEncoder().encode(query).length > 2000) throw new Error('Search query must contain 1–2000 bytes.');
  if (!Number.isInteger(maxResults) || maxResults < 1 || maxResults > 10) throw new Error('maxResults must be between 1 and 10.');
  return withFallback('search', { query, max_results: maxResults }, () => localSearch(query, maxResults));
}

export async function fetchWeb(url: string, maxLength = 20000): Promise<WebResponse> {
  url = publicWebUrl(url);
  if (!Number.isInteger(maxLength) || maxLength < 100 || maxLength > 50000) throw new Error('maxLength must be between 100 and 50000.');
  return withFallback('fetch', { url, max_length: maxLength }, () => localFetch(url, maxLength));
}

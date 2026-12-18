// Web Content Chunking Service
// Uses native Rust Firecrawl engine (scrape_url_markdown) in Tauri with browser-native DOMParser fallback.

import { fetchWithTimeout } from '../utils/lifecycleDisposable';

export interface WebChunk {
    position: number;
    header: string;
    content: string;
    type: 'header' | 'content' | 'code';
    relevance?: number;
}

export interface ChunkOptions {
    maxChunkSize?: number;
    query?: string;
}

async function tryTauriInvoke<T>(command: string, args: Record<string, unknown>): Promise<T | null> {
    try {
        const mod = await import('@tauri-apps/api/core');
        if (typeof mod?.invoke === 'function') {
            const invokeFn = mod.invoke as <R>(cmd: string, payload?: Record<string, unknown>) => Promise<R>;
            return await invokeFn<T>(command, args);
        }
    } catch {
        // Not running in Tauri runtime or command unavailable
    }
    return null;
}

function parseMarkdownToChunks(markdown: string, defaultTitle: string): WebChunk[] {
    const chunks: WebChunk[] = [];
    let currentHeader = defaultTitle || 'Document';
    let position = 0;

    const lines = markdown.replace(/\r\n/g, '\n').split('\n');
    let inCodeBlock = false;
    let buffer: string[] = [];

    const flushBuffer = (type: 'content' | 'code') => {
        const text = buffer.join('\n').trim();
        buffer = [];
        if (text) {
            chunks.push({
                position: position++,
                header: currentHeader,
                content: text,
                type,
            });
        }
    };

    for (const line of lines) {
        const trimmed = line.trim();
        if (trimmed.startsWith('```')) {
            if (!inCodeBlock) {
                flushBuffer('content');
                inCodeBlock = true;
            } else {
                flushBuffer('code');
                inCodeBlock = false;
            }
            continue;
        }

        if (inCodeBlock) {
            buffer.push(line);
            continue;
        }

        const headingMatch = /^#{1,4}\s+(.+)$/.exec(trimmed);
        if (headingMatch) {
            flushBuffer('content');
            currentHeader = headingMatch[1].trim();
            chunks.push({
                position: position++,
                header: currentHeader,
                content: currentHeader,
                type: 'header',
            });
            continue;
        }

        if (trimmed === '' && buffer.length > 0) {
            const lastLine = buffer[buffer.length - 1]?.trim() || '';
            // Keep contiguous Markdown table rows in the same block
            if (!lastLine.startsWith('|')) {
                flushBuffer('content');
                continue;
            }
        }
        buffer.push(line);
    }

    flushBuffer(inCodeBlock ? 'code' : 'content');
    return chunks;
}

/**
 * Chunk a web page or PDF URL into semantic sections.
 * Prefers Firecrawl Rust extraction (html-extractor + pdf-inspector) when running inside Tauri.
 */
export async function chunkWebPage(url: string, options?: ChunkOptions): Promise<WebChunk[]> {
    const maxChunkSize = options?.maxChunkSize || 1000;

    try {
        let chunks: WebChunk[] = [];

        const nativeRes = await tryTauriInvoke<{
            title: string;
            markdown: string;
        }>('scrape_url_markdown', { url, maxLength: 120000 });

        if (nativeRes?.markdown?.trim()) {
            const pageTitle = nativeRes.title && nativeRes.title !== 'Untitled Page'
                ? nativeRes.title
                : url;
            chunks = parseMarkdownToChunks(nativeRes.markdown, pageTitle);
        }

        if (chunks.length === 0) {
            const response = await fetchWithTimeout(url, {}, 20000);
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            const html = await response.text();

            const parser = new DOMParser();
            const doc = parser.parseFromString(html, 'text/html');

            let currentHeader = doc.title || 'Unknown';
            let position = 0;

            const elements = doc.querySelectorAll('h1, h2, h3, p, pre, code');
            elements.forEach((el) => {
                const tag = el.tagName.toLowerCase();
                const text = el.textContent?.trim() || '';
                if (!text) return;

                if (['h1', 'h2', 'h3'].includes(tag)) {
                    currentHeader = text;
                    chunks.push({
                        position: position++,
                        header: text,
                        content: text,
                        type: 'header',
                    });
                } else if (['pre', 'code'].includes(tag)) {
                    chunks.push({
                        position: position++,
                        header: currentHeader,
                        content: text,
                        type: 'code',
                    });
                } else {
                    chunks.push({
                        position: position++,
                        header: currentHeader,
                        content: text,
                        type: 'content',
                    });
                }
            });
        }

        if (options?.query) {
            const queryWords = options.query
                .toLowerCase()
                .split(/\s+/)
                .filter(Boolean);
            chunks.forEach((chunk) => {
                chunk.relevance = calculateRelevance(chunk.content, queryWords);
            });
            chunks.sort((a, b) => (b.relevance || 0) - (a.relevance || 0));
        }

        return combineSmallChunks(chunks, maxChunkSize);
    } catch (error) {
        console.error('[WebChunker] Error:', error);
        return [];
    }
}

function escapeRegExp(literal: string): string {
    return literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function calculateRelevance(text: string, queryWords: string[]): number {
    const textLower = text.toLowerCase();
    let score = 0;

    queryWords.forEach((word) => {
        if (!word) return;
        const count = (textLower.match(new RegExp(escapeRegExp(word), 'g')) || []).length;
        score += count;
    });

    return score;
}

function combineSmallChunks(chunks: WebChunk[], maxSize: number): WebChunk[] {
    const combined: WebChunk[] = [];
    let buffer = '';
    let bufferHeader = '';
    let bufferType: WebChunk['type'] = 'content';

    chunks.forEach((chunk) => {
        if (chunk.type === 'header') {
            if (buffer) {
                combined.push({
                    position: combined.length,
                    header: bufferHeader,
                    content: buffer.trim(),
                    type: bufferType,
                });
                buffer = '';
            }
            bufferHeader = chunk.content;
            combined.push(chunk);
        } else {
            buffer += chunk.content + '\n\n';
            bufferType = chunk.type;

            if (buffer.length > maxSize) {
                combined.push({
                    position: combined.length,
                    header: bufferHeader,
                    content: buffer.trim(),
                    type: bufferType,
                    relevance: chunk.relevance,
                });
                buffer = '';
            }
        }
    });

    if (buffer) {
        combined.push({
            position: combined.length,
            header: bufferHeader,
            content: buffer.trim(),
            type: bufferType,
        });
    }

    return combined;
}

export async function searchAndChunk(query: string, maxResults: number = 3): Promise<{
    source: string;
    url: string;
    snippet: string;
    chunks: WebChunk[];
}[]> {
    try {
        const searchUrl = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`;
        let html = '';

        const proxied = await tryTauriInvoke<{ content: string }>('proxy_fetch', { url: searchUrl });
        if (proxied?.content) {
            html = proxied.content;
        } else {
            const res = await fetchWithTimeout(searchUrl, {
                headers: {
                    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
                }
            }, 20000);
            if (!res.ok) return [];
            html = await res.text();
        }

        const results: { source: string; url: string; snippet: string; chunks: WebChunk[] }[] = [];
        const blocks = html.split(/class="result results_links/);

        for (let i = 1; i < blocks.length && results.length < maxResults; i++) {
            const block = blocks[i];
            const titleMatch = /class="result__a"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i.exec(block);
            const snippetMatch = /class="result__snippet"[^>]*>([\s\S]*?)<\/a>/i.exec(block);

            if (titleMatch) {
                const rawHref = titleMatch[1];
                let url = rawHref;
                const uddgMatch = /uddg=([^&]+)/.exec(rawHref);
                if (uddgMatch) {
                    url = decodeURIComponent(uddgMatch[1]);
                } else if (rawHref.startsWith('//')) {
                    url = 'https:' + rawHref;
                }
                const title = titleMatch[2].replace(/<[^>]+>/g, '').trim();
                const snippet = (snippetMatch ? snippetMatch[1] : '').replace(/<[^>]+>/g, '').trim();

                results.push({
                    source: title,
                    url,
                    snippet,
                    chunks: [
                        {
                            position: 0,
                            header: title,
                            content: snippet,
                            type: 'content'
                        }
                    ]
                });
            }
        }
        return results;
    } catch (e) {
        console.warn('[searchAndChunk] search error:', e);
        return [];
    }
}

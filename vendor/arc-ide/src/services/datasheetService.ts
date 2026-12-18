import { invoke } from '@tauri-apps/api/core';
import { datasheetHunter } from './DatasheetHunterService';
import { 
    searchAllProviders, 
    resolveLink as tsResolveLink, 
    ComponentResult as ProviderResult,
    searchGlobalWebDatasheets,
    searchDuckDuckGo,
    searchBingPDFs,
    searchGoogle,
    searchSparkFun,
    searchAnalogDevices,
    searchDatasheetArchive
} from './DatasheetProviders';
import { isDirectPdfUrl, unwrapSearchRedirectUrl } from './web/pdfLinkUtils';

export interface ComponentResult {
  id: string;
  title: string;
  price: string;
  image?: string;
  link: string;
  source: string;
  description?: string;
  isLocal?: boolean;
  localPath?: string;
  inlineVerified?: boolean;
}

export interface ImageResult {
    url: string;
    thumbnail: string;
    title: string;
    source: string;
}

export interface SearchResponse {
    results: ComponentResult[];
    stats: Record<string, number>;
}

// Session cache for individual results (cleared on every search or as needed)
const sessionCache = new Map<string, ComponentResult>();

// Search result cache with TTL (10 minutes)
interface CacheEntry {
    results: ComponentResult[];
    timestamp: number;
}
const searchCache = new Map<string, CacheEntry>();
const CACHE_TTL = 10 * 60 * 1000; // 10 minutes

/**
 * Helper to wrap a promise with a timeout
 */
async function withTimeout<T>(promise: Promise<T>, timeoutMs: number, fallback: T): Promise<T> {
    let timeoutId: any;
    const timeoutPromise = new Promise<T>((resolve) => {
        timeoutId = setTimeout(() => resolve(fallback), timeoutMs);
    });
    return Promise.race([promise, timeoutPromise]).then((result) => {
        clearTimeout(timeoutId);
        return result;
    });
}

export const datasheetService = {
    /**
     * Search using TypeScript providers (exact port of reference app).
     * Priority: DuckDuckGo → SparkFun → Analog Devices → Datasheet Archive
     */
    /**
     * Search using TypeScript providers with progressive updates.
     * Fires onResults callback as each provider returns data.
     */
    searchStreaming: async (query: string, onResults: (results: ComponentResult[]) => void, bypassCache = false): Promise<void> => {
        try {
            const normalizedQuery = query.trim().toLowerCase();
            console.log(`[DatasheetService] STREAMING Search: ${normalizedQuery}${bypassCache ? ' (BYPASS CACHE)' : ''}`);
            
            // Check cache - only hit if we have a healthy multi-result cache
            const cached = searchCache.get(normalizedQuery);
            if (!bypassCache && cached && cached.results.length > 1 && (Date.now() - cached.timestamp < CACHE_TTL)) {
                console.log(`[DatasheetService] Cache HIT for: ${normalizedQuery} (${cached.results.length} results)`);
                // Restore session cache for these items so download/view works
                cached.results.forEach(r => sessionCache.set(r.id, r));
                onResults(cached.results);
                return;
            }

            sessionCache.clear();
            const localManifest = await datasheetHunter.loadDatasheets();
            
            const providers = [
                { name: 'Global Web', search: searchGlobalWebDatasheets },
                { name: 'Datasheet Archive', search: searchDatasheetArchive },
                { name: 'DuckDuckGo', search: searchDuckDuckGo },
                { name: 'Bing', search: searchBingPDFs },
                { name: 'SparkFun', search: searchSparkFun },
                { name: 'Analog Devices', search: searchAnalogDevices },
            ];

            let allResults: ComponentResult[] = [];
            const seenLinks = new Set<string>();

            // Trigger all in parallel with individual timeouts
            await Promise.all(providers.map(async (p) => {
                try {
                    // Use a 15-second timeout per provider to ensure "fast-first" behavior
                    const rawResults = await withTimeout(p.search(query), 15000, []);
                    
                    const mapped = await Promise.all(rawResults.map(async (r, i) => {
                        const id = `ds_${p.name}_${i}_${Date.now()}`;
                        const cleanLink = unwrapSearchRedirectUrl(r.link);
                        const localEntry = localManifest.find(d => d.name === r.name);
                        const isLocal = !!localEntry;
                        const extension = cleanLink.split('.').pop()?.split('?')[0] || 'pdf';
                        const localPath = isLocal ? await datasheetHunter.getFilePath(localEntry.id, localEntry.extension || 'pdf') : undefined;
                        
                        return {
                            id,
                            title: r.name,
                            price: 'Datasheet',
                            link: cleanLink,
                            source: r.provider,
                            description: r.description ? `${r.manufacturer} | ${r.description}` : r.manufacturer,
                            isLocal,
                            localPath,
                            inlineVerified: Boolean(r.inlineVerified),
                        };
                    }));

                    // Deduplicate and enforce literal direct-PDF URL invariant
                    for (const item of mapped) {
                        if (!item.isLocal && !isDirectPdfUrl(item.link)) continue;
                        let key = item.link.toLowerCase();
                        try { const u = new URL(item.link); key = (u.origin + u.pathname).toLowerCase(); } catch {}
                        if (!seenLinks.has(key)) {
                            seenLinks.add(key);
                            allResults.push(item);
                            sessionCache.set(item.id, item);
                        }
                    }

                    // Sort results: local first, verified inline PDFs next, direct PDFs & Web/Global priority
                    allResults.sort((a, b) => {
                        if (a.isLocal && !b.isLocal) return -1;
                        if (!a.isLocal && b.isLocal) return 1;

                        if (a.inlineVerified && !b.inlineVerified) return -1;
                        if (!a.inlineVerified && b.inlineVerified) return 1;

                        const aIsPdf = isDirectPdfUrl(a.link);
                        const bIsPdf = isDirectPdfUrl(b.link);
                        if (aIsPdf && !bIsPdf) return -1;
                        if (!aIsPdf && bIsPdf) return 1;

                        const aIsWeb = a.source.toLowerCase().includes('web') || a.source.toLowerCase().includes('google');
                        const bIsWeb = b.source.toLowerCase().includes('web') || b.source.toLowerCase().includes('google');
                        if (aIsWeb && !bIsWeb) return -1;
                        if (!aIsWeb && bIsWeb) return 1;
                        
                        return 0;
                    });

                    // Progressive update to UI
                    onResults([...allResults]);
                } catch (err) {
                    console.error(`[DatasheetService] Provider ${p.name} failed:`, err);
                }
            }));

            // Only cache after ALL providers have settled, and only when results exist
            if (allResults.length > 0) {
                searchCache.set(normalizedQuery, {
                    results: [...allResults],
                    timestamp: Date.now()
                });
            }

        } catch (error) {
            console.error('[DatasheetService] Streaming search failed:', error);
            throw error;
        }
    },

    search: async (query: string, bypassCache = false): Promise<SearchResponse> => {
        try {
            const normalizedQuery = query.trim().toLowerCase();
            console.log(`[DatasheetService] LIVE Searching: ${normalizedQuery}${bypassCache ? ' (BYPASS CACHE)' : ''}`);
            
            // Check cache
            if (!bypassCache) {
                const cached = searchCache.get(normalizedQuery);
                if (cached && (Date.now() - cached.timestamp < CACHE_TTL)) {
                    console.log(`[DatasheetService] search Cache HIT for: ${normalizedQuery}`);
                    // Restore session cache
                    cached.results.forEach(r => sessionCache.set(r.id, r));
                    return { results: cached.results, stats: { cache: cached.results.length } };
                }
            }

            // Clear cache immediately to fulfill "No Cache" requirement
            sessionCache.clear();

            // 1. Gather all matching local datasheets already in the project vault
            const localManifest = await datasheetHunter.loadDatasheets();
            const localMatches: ComponentResult[] = [];
            for (const d of localManifest) {
                if (d.name.toLowerCase().includes(normalizedQuery) || d.id.toLowerCase().includes(normalizedQuery)) {
                    const localPath = await datasheetHunter.getFilePath(d.id, d.extension || 'pdf');
                    const localItem: ComponentResult = {
                        id: d.id,
                        title: d.name,
                        price: 'Datasheet',
                        link: localPath,
                        source: 'Local Vault',
                        description: `${d.manufacturer || 'Vault'} | Local Verified Copy`,
                        isLocal: true,
                        localPath,
                    };
                    sessionCache.set(d.id, localItem);
                    localMatches.push(localItem);
                }
            }

            // 2. Query TypeScript providers (reference app mechanism)
            const { results: rawResults, stats } = await searchAllProviders(query);
            
            // Map to ComponentResult shape
            const webResults: ComponentResult[] = (await Promise.all(rawResults.map(async (r, i) => {
                const id = `ds_${i + 1}`;
                const cleanLink = unwrapSearchRedirectUrl(r.link);
                const localEntry = localManifest.find(d => d.name === r.name);
                const isLocal = !!localEntry;
                if (!isLocal && !isDirectPdfUrl(cleanLink)) return null;
                const extension = cleanLink.split('.').pop()?.split('?')[0] || 'pdf';
                const localPath = isLocal ? await datasheetHunter.getFilePath(localEntry.id, localEntry.extension || 'pdf') : undefined;
                
                const item: ComponentResult = {
                    id,
                    title: r.name,
                    price: 'Datasheet',
                    link: cleanLink,
                    source: r.provider,
                    description: r.description ? `${r.manufacturer} | ${r.description}` : r.manufacturer,
                    isLocal,
                    localPath,
                    inlineVerified: Boolean(r.inlineVerified),
                };
                
                // Store in session cache for download/view resolution
                sessionCache.set(id, item);
                return item;
            }))).filter((x): x is ComponentResult => x !== null);

            const results = [...localMatches, ...webResults];

            // Sort results: local first, verified inline PDFs next, Web/Global priority
            results.sort((a, b) => {
                if (a.isLocal && !b.isLocal) return -1;
                if (!a.isLocal && b.isLocal) return 1;

                if (a.inlineVerified && !b.inlineVerified) return -1;
                if (!a.inlineVerified && b.inlineVerified) return 1;
                
                const aIsWeb = a.source.toLowerCase().includes('web') || a.source.toLowerCase().includes('google');
                const bIsWeb = b.source.toLowerCase().includes('web') || b.source.toLowerCase().includes('google');
                if (aIsWeb && !bIsWeb) return -1;
                if (!aIsWeb && bIsWeb) return 1;
                
                return 0;
            });

            // Store in cache
            searchCache.set(normalizedQuery, {
                results: [...results],
                timestamp: Date.now()
            });

            return { results, stats };
        } catch (error) {
            console.error('[DatasheetService] Search failed:', error);
            throw error;
        }
    },

    /**
     * Search for images (schematics, pinouts) using Rust backend
     */
    searchImages: async (query: string): Promise<ImageResult[]> => {
        try {
            console.log(`[DatasheetService] Image search: ${query}`);
            return await invoke<ImageResult[]>('search_datasheet_images', { query });
        } catch (error) {
            console.error('[DatasheetService] Image search failed:', error);
            return [];
        }
    },

    download: async (id: string, fallbacks: string[] = [], itemFallback?: ComponentResult) => {
        let item = sessionCache.get(id) || sessionCache.get(`ds_${id}`) || itemFallback;
        if (item && item.isLocal && (item.localPath || item.link)) {
            return { success: true, path: item.localPath || item.link, id: item.id };
        }
        if (!item) {
            const localManifest = await datasheetHunter.loadDatasheets();
            const localEntry = localManifest.find(d => d.id === id || d.name === id);
            if (localEntry) {
                const finalPath = await datasheetHunter.getFilePath(localEntry.id, localEntry.extension || 'pdf');
                return { success: true, path: finalPath, id: localEntry.id };
            }
            throw new Error(`Datasheet ID ${id} not found.`);
        }
        if (itemFallback) {
            sessionCache.set(id, itemFallback);
        }

        const urlsToTry = [item.link, ...fallbacks];
        let lastErr: any = null;

        for (const url of urlsToTry) {
            try {
                // resolve actual PDF link if needed
                const directUrl = await tsResolveLink(url);
                
                if (!directUrl.startsWith('http')) {
                    console.warn(`[DatasheetService] Skipping invalid resolved URL: ${directUrl}`);
                    continue;
                }

                const extension = directUrl.split('.').pop()?.split('?')[0] || 'pdf';
                console.log(`[DatasheetService] Attempting download: ${directUrl}`);

                let rawBytes: number[] | null = null;
                const headers = {
                    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36',
                    'Accept': 'application/pdf,application/octet-stream,*/*',
                    'Referer': directUrl
                };
                
                // Try each URL twice with browser headers
                for (let i = 0; i < 2; i++) {
                    try {
                        rawBytes = await invoke<number[]>('proxy_fetch_binary', { url: directUrl, headers });
                        break;
                    } catch (e) {
                        console.warn(`[DatasheetService] Attempt ${i+1} failed for ${directUrl}, retrying...`, e);
                        await new Promise(r => setTimeout(r, 500));
                    }
                }
                
                if (!rawBytes || rawBytes.length === 0) {
                    lastErr = new Error(`Failed to download from ${directUrl}`);
                    continue;
                }

                // Magic bytes verification for PDFs (prevent saving anti-bot HTML access denied pages as PDFs)
                if (extension.toLowerCase() === 'pdf') {
                    if (rawBytes.length < 4 || rawBytes[0] !== 0x25 || rawBytes[1] !== 0x50 || rawBytes[2] !== 0x44 || rawBytes[3] !== 0x46) {
                        console.warn(`[DatasheetService] URL returned non-PDF content (likely anti-bot HTML page): ${directUrl}. Trying next mirror...`);
                        lastErr = new Error(`Website blocked automated download (Cloudflare/Access Denied) for ${directUrl}`);
                        continue;
                    }
                }

                const uint8 = new Uint8Array(rawBytes);
                // Clean real datasheet name without search engine or provider pollution
                let cleanTitle = item.title
                    .replace(/\.pdf$/i, '')
                    .replace(/[^a-zA-Z0-9_-]/g, '_')
                    .replace(/_+/g, '_')
                    .replace(/^_|_$/g, '')
                    .substring(0, 60);
                if (!cleanTitle.toLowerCase().includes('datasheet')) {
                    cleanTitle = `${cleanTitle}_Datasheet`;
                }
                const datasheetId = cleanTitle;

                await datasheetHunter.saveFile(datasheetId, uint8, extension);
                await datasheetHunter.addDatasheet({
                    id: datasheetId,
                    name: item.title,
                    manufacturer: item.source,
                    category: 'Electronic Component',
                    description: item.description || '',
                    savedAt: Date.now(),
                    extension
                });

                const finalPath = await datasheetHunter.getFilePath(datasheetId, extension);
                const exists = await invoke<boolean>('file_exists', { path: finalPath });
                
                if (!exists) {
                    lastErr = new Error(`File verification failed at ${finalPath}`);
                    continue;
                }

                window.dispatchEvent(new CustomEvent('arc-vault-item-added', { 
                    detail: { type: 'pdf', title: item.title, id: datasheetId, path: finalPath } 
                }));
                window.dispatchEvent(new CustomEvent('arc:datasheet-downloaded', { 
                    detail: { id: datasheetId, name: item.title, path: finalPath } 
                }));
                window.dispatchEvent(new CustomEvent('arc-datasheets-updated'));

                return { 
                    success: true, 
                    path: finalPath, 
                    id: datasheetId, 
                    name: item.title, 
                    sizeBytes: uint8.length, 
                    extension 
                };

            } catch (error: any) {
                lastErr = error;
                console.error(`[DatasheetService] Failed to process URL ${url}:`, error);
            }
        }

        return { success: false, error: lastErr?.message || 'All download attempts failed.' };
    },

    /**
     * Resolve a tracking/viewer link to a direct PDF URL.
     * Uses TypeScript resolver (mirrors reference app resolveLinkModular).
     */
    resolveLink: async (id: string, itemFallback?: ComponentResult): Promise<string> => {
        const item = sessionCache.get(id) || sessionCache.get(`ds_${id}`) || itemFallback;
        if (!item) return "";
        if (itemFallback) {
            sessionCache.set(id, itemFallback);
        }
        try {
            const url = unwrapSearchRedirectUrl(await tsResolveLink(item.link));
            if (!url.startsWith('http')) {
                throw new Error(`Invalid resolved URL: ${url}`);
            }
            return url;
        } catch (error) {
            console.error('[DatasheetService] Resolution failed:', error);
            const fallback = unwrapSearchRedirectUrl(item.link);
            return fallback.startsWith('http') ? fallback : '';
        }
    },

    downloadImage: async (imageUrl: string, title: string, query: string) => {
        try {
            const rawBytes = await invoke<number[]>('proxy_fetch_binary', { url: imageUrl });
            const uint8 = new Uint8Array(rawBytes);
            if (uint8.length < 50) {
                throw new Error('Downloaded binary is empty or truncated (< 50 bytes)');
            }

            // Smarter extension detection
            let extension = imageUrl.split('.').pop()?.split(/[?#]/)[0]?.toLowerCase() || '';
            const supported = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'ico'];
            
            const isPdf = (uint8[0] === 0x25 && uint8[1] === 0x50 && uint8[2] === 0x44 && uint8[3] === 0x46) || extension === 'pdf';

            if (isPdf) {
                extension = 'pdf';
            } else if (!supported.includes(extension) || extension.length > 5) {
                // Fallback: Check magic numbers if extension is missing or invalid
                if (uint8[0] === 0x89 && uint8[1] === 0x50) extension = 'png';
                else if (uint8[0] === 0xFF && uint8[1] === 0xD8) extension = 'jpg';
                else if (uint8[0] === 0x47 && uint8[1] === 0x49) extension = 'gif';
                else if (uint8[0] === 0x52 && uint8[1] === 0x49 && uint8[8] === 0x57) extension = 'webp';
                else extension = 'png'; // Final fallback
            }
            
            const cleanName = isPdf ? `${query.toUpperCase()} Datasheet` : datasheetService.cleanTechnicalTitle(title, query);
            const sanitizedName = cleanName.replace(/[^a-z0-9]/gi, '_').replace(/_+/g, '_').substring(0, 50);
            const imageId = isPdf ? `ds_${sanitizedName}_${Date.now().toString().slice(-6)}` : `img_${sanitizedName}_${Date.now().toString().slice(-6)}`;
            
            await datasheetHunter.saveFile(imageId, uint8, extension);
            
            await datasheetHunter.addDatasheet({
                id: imageId,
                name: cleanName,
                manufacturer: 'Web Search',
                category: isPdf ? 'Datasheet' : 'Component Image',
                description: `Source: ${imageUrl}`,
                savedAt: Date.now(),
                extension
            });

            // VERIFICATION STEP
            const path = await datasheetHunter.getFilePath(imageId, extension);
            const exists = await invoke<boolean>('file_exists', { path });
            if (!exists) {
                throw new Error(`Visual verification failed. File not found at ${path}`);
            }

            // Global notification for UI animations
            window.dispatchEvent(new CustomEvent('arc-vault-item-added', { 
                detail: { type: 'image', title: cleanName, id: imageId, path } 
            }));
            window.dispatchEvent(new CustomEvent('arc:datasheet-downloaded', { 
                detail: { id: imageId, name: cleanName, path } 
            }));
            window.dispatchEvent(new CustomEvent('arc-datasheets-updated'));

            return { 
                success: true, 
                path, 
                id: imageId, 
                name: cleanName, 
                sizeBytes: uint8.length, 
                extension 
            };
        } catch (error: any) {
            console.error('[DatasheetService] Image download failed:', error);
            return { success: false, error: error.message || 'Unknown image download error' };
        }
    },

    formatCompact: (results: any[]): string => {
        if (results.length === 0) return "No datasheets found.";
        let out = "[ID] | [NAME] | [STATUS] | [SOURCE] | [DESC]\n";
        out += "------------------------------------------------------------------\n";
        results.forEach((r) => {
            const s = r.isLocal ? "LOCAL" : "CLOUD";
            out += `${r.id} | ${r.title} | ${s} | ${r.source} | ${r.description?.substring(0, 40)}...\n`;
        });
        return out;
    },

    cleanTechnicalTitle: (title: string, query: string): string => {
        const t = title.toLowerCase();
        const q = query.toUpperCase();
        
        if (t.includes('pinout')) return `${q} Pinout`;
        if (t.includes('schematic')) return `${q} Schematic`;
        if (t.includes('circuit') || t.includes('diagram')) return `${q} Circuit Diagram`;
        if (t.includes('datasheet')) return `${q} Datasheet`;
        if (t.includes('footprint') || t.includes('layout')) return `${q} PCB Layout`;
        if (t.includes('internal')) return `${q} Block Diagram`;
        
        return `${q} Technical Image`;
    }
};

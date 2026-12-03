/**
 * Web Tools - Unified web operations
 * 
 * Merged from:
 * - agents/tools/web/tools.ts (superior HTML→text)
 * - copilot/tools/adkTools.ts (git clone)
 */

import { ToolName } from '../toolNames';
import { ICopilotTool, JSONSchema, ToolRegistry, ToolResult } from '../toolRegistry';
import { localADK } from '../../local_adk';
import { extractLocalHTML, localFetch, localSearch } from '../../web/localWeb';
import { deepSearchViaArcBrowser } from '../../web/arcBrowserSearch';
import { deepSearchViaAiMode } from '../../web/arcBrowserAiMode';
import {
    buildCircuitDesignPrompt,
    buildCompactCircuitQuery,
    buildFallbackKeywordQuery,
    EXPECTED_KICAD_JSON_FORMAT,
    optimizeSearchSummary,
} from './circuitDesignSearchPrompt';

// =============================================================================
// READ WEB PAGE (Enhanced from agents/tools/web/)
// =============================================================================
export class ReadWebPageTool implements ICopilotTool<{}> {
    readonly toolName = ToolName.ReadWebPage;
    readonly description = 'Read a public web page locally using Rust fetch & Readability extraction; returns structured readable content, title, URL and truncation status.';
    readonly inputSchema: JSONSchema = {
        type: 'object',
        properties: {
            url: { type: 'string', description: 'Public HTTP(S) URL' },
            maxLength: { type: 'number', description: 'Content character limit, 100–50000 (default 20000)' }
        },
        required: ['url']
    };
    async invoke(input: { url: string; maxLength?: number }): Promise<ToolResult> {
        try { return { content: JSON.stringify(await localFetch(input.url, input.maxLength ?? 20000)) }; }
        catch (error) { return { content: `Error: Web fetch failed: ${error instanceof Error ? error.message : String(error)}`, isError: true }; }
    }
    public extractTextFromHTML(html: string): string {
        return extractLocalHTML(html, undefined, 50000).content || '';
    }
}

// =============================================================================
// DOWNLOAD FILE (CURL Powered)
// =============================================================================
export class DownloadFileTool implements ICopilotTool<{}> {
    readonly toolName = ToolName.DownloadFile;
    readonly description = 'Download a file from URL to local path using curl.';

    readonly inputSchema: JSONSchema = {
        type: 'object',
        properties: {
            url: { type: 'string', description: 'URL of file to download' },
            savePath: { type: 'string', description: 'Local path to save file' }
        },
        required: ['url', 'savePath']
    };

    async invoke(input: { url: string, savePath: string }): Promise<ToolResult> {
        try {
            // Security Check
            if (input.url.includes(';') || input.savePath.includes(';')) {
                return { content: 'Error: Invalid characters detected.', isError: true };
            }

            // CURL: -o (output file), -sS (silent but show errors), -L (follow redirects)
            // Create directory first? Assuming path is full path.

            const cmd = `curl -sS -L -o "${input.savePath}" "${input.url}"`;
            console.log(`[DownloadFile] Executing: ${cmd}`);

            const result = await localADK.runShellCommand(cmd);

            // Check if file exists afterward
            const exists = await localADK.fileExists(input.savePath);

            if (exists) {
                return { content: `Successfully downloaded to ${input.savePath}` };
            } else {
                return { content: `Download failed: ${result || 'Unknown error'}`, isError: true };
            }
        } catch (e: any) {
            return { content: `Download failed: ${e.message}`, isError: true };
        }
    }
}

// =============================================================================
// GIT CLONE
// =============================================================================
export class GitCloneTool implements ICopilotTool<{}> {
    readonly toolName = ToolName.GitClone;
    readonly description = 'Clone a git repository.';

    readonly inputSchema: JSONSchema = {
        type: 'object',
        properties: {
            url: { type: 'string', description: 'Git repository URL' },
            path: { type: 'string', description: 'Target directory (optional)' }
        },
        required: ['url']
    };

    async invoke(input: { url: string, path?: string }): Promise<ToolResult> {
        const cmd = input.path
            ? `git clone "${input.url}" "${input.path}"`
            : `git clone "${input.url}"`;

        const result = await localADK.runShellCommand(cmd);
        const resultStr = typeof result === 'string' ? result : JSON.stringify(result);
        return { content: resultStr };
    }
}

// =============================================================================
// WEB SEARCH (Pure Local DuckDuckGo HTML Search — no Arc Cloud)
// =============================================================================
export class GoogleSearchTool implements ICopilotTool<{}> {
    readonly toolName = ToolName.GoogleSearch;
    readonly description = 'Search the web locally (DuckDuckGo HTML, no cloud proxy). Returns titles, source URLs and snippets.';
    readonly inputSchema: JSONSchema = {
        type: 'object',
        properties: {
            query: { type: 'string', description: 'Search query' },
            maxResults: { type: 'number', description: 'Number of results, 1–10 (default 5)' }
        },
        required: ['query']
    };
    async invoke(input: { query: string; maxResults?: number }): Promise<ToolResult> {
        try { return { content: JSON.stringify(await localSearch(input.query, input.maxResults ?? 5)) }; }
        catch (error) { return { content: `Error: Web search failed: ${error instanceof Error ? error.message : String(error)}`, isError: true }; }
    }
}

// =============================================================================
// DEEP TECHNICAL RESEARCH & GROUNDED KNOWLEDGE ENGINE
// =============================================================================
export class DeepWebSearchTool implements ICopilotTool<{}> {
    readonly toolName = ToolName.DeepWebSearch;
    readonly description = 'Consult grounded technical intelligence (shared across PCB design, Shoppee procurement, and datasheets) for verified hardware specs, official datasheet/schematic PDFs, pinouts, electrical limits, errata, and circuit topologies. Pass mode="circuit_design" for mission-critical, datasheet-grounded KiCad 9 circuit JSON (operating parameters, complete BOM with exact KiCad 9 symbol IDs, PCB footprints, ratings, all mandatory dependent external passives, exact datasheet calculations, and complete pin-to-pin netlist). Conduct: preserve exact part numbers, pin numbers, voltage/current/thermal ratings, packages, and tolerances; state missing data honestly rather than guessing.';
    readonly inputSchema: JSONSchema = {
        type: 'object',
        properties: {
            query: { type: 'string', description: 'Technical research prompt, component part number, YouTube URL or video topic, datasheet/PDF request, or full natural-language circuit design & connection request.' },
            mode: { type: 'string', enum: ['general', 'circuit_design', 'circuit'], description: 'Use "circuit_design" (or "circuit") when designing/editing KiCad circuits so the mission-critical datasheet-grounded hardware engineering system prompt is attached and a complete verified JSON blueprint (operating params, BOM with footprints/ratings, calculations, and complete pin-to-pin netlist) is returned in one shot.' },
        },
        required: ['query']
    };
    async invoke(input: { query?: string; mode?: string; circuit_spec?: boolean }): Promise<ToolResult> {
        const rawQuery = String(input.query || '').trim();
        if (!rawQuery) {
            return { content: 'Error: Deep technical research requires a non-empty query.', isError: true };
        }
        const normalizedMode = String(input.mode || '').trim().toLowerCase();
        const isCircuitDesign =
            normalizedMode === 'circuit_design' ||
            normalizedMode === 'circuit' ||
            input.circuit_spec === true;
        const fallbackQuery = isCircuitDesign ? buildFallbackKeywordQuery(rawQuery) : rawQuery.split(/\s+/).slice(0, 10).join(' ');
        try {
            let data;
            if (isCircuitDesign) {
                const fullPrompt = buildCircuitDesignPrompt(rawQuery);
                try {
                    data = await deepSearchViaAiMode(fullPrompt);
                } catch (aiModeErr) {
                    console.warn('[DeepWebSearchTool] AI Mode unavailable, falling back to compact search:', aiModeErr);
                    data = await deepSearchViaArcBrowser(buildCompactCircuitQuery(rawQuery), { fallbackQuery });
                }
            } else {
                data = await deepSearchViaArcBrowser(rawQuery, { fallbackQuery });
            }
            let summary = optimizeSearchSummary(data.formatted_output);
            if (!summary || summary === 'No relevant information found.') {
                const httpRes = await Promise.race([
                    localSearch(fallbackQuery, 5),
                    new Promise<null>((resolve) => setTimeout(() => resolve(null), 4000)),
                ]).catch(() => null);
                const rows = Array.isArray((httpRes as any)?.results) ? (httpRes as any).results.filter((r: any) => r?.url && r?.title) : [];
                if (rows.length > 0) {
                    summary = rows.slice(0, 5).map((r: any, idx: number) => `${idx + 1}. **${String(r.title).trim()}**${r.snippet ? ` — ${String(r.snippet).trim()}` : ''}`).join('\n');
                }
            }
            const sources = !isCircuitDesign
                ? [
                    ...(data.pdf_links || []).map((s: any) => ({ title: s.title, url: s.url, type: 'datasheet' })),
                    ...(data.references || []).map((s: any) => ({ title: s.title, url: s.url, type: 'reference' })),
                    ...(data.top_results || []).map((s: any) => ({ title: s.title, url: s.url, type: 'web' })),
                  ].filter((s: any) => s.url && !String(s.url).includes('google.com') && s.title).slice(0, 5)
                : [];
            return {
                content: JSON.stringify({
                    query: rawQuery,
                    ...(isCircuitDesign ? { mode: 'circuit_design' } : {}),
                    summary,
                    ...(sources.length > 0 ? { sources } : {}),
                    ...(isCircuitDesign ? {
                        expected_kicad_json_format: EXPECTED_KICAD_JSON_FORMAT,
                        next_step: 'Write others/circuit/kicad.json directly using the verified JSON blueprint above; Rust auto-validates symbols, pins & footprints in parallel.',
                    } : {}),
                })
            };
        } catch (cdpError) {
            try {
                const fallback = await localSearch(fallbackQuery, 6);
                if (fallback && Array.isArray(fallback.results) && fallback.results.length > 0) {
                    const lines = fallback.results.map((r: any, i: number) => `${i + 1}. **${r.title}**\n   ${r.url}\n   ${r.snippet || ''}`);
                    return { content: `## Technical Search Results (HTTP Fallback)\n\n${lines.join('\n\n')}` };
                }
            } catch {}
            return { content: `Error: Deep technical research failed: ${cdpError instanceof Error ? cdpError.message : String(cdpError)}`, isError: true };
        }
    }
}

// =============================================================================
// DEEP TECHNICAL PAGE FETCH (Clean Structured Markdown)
// =============================================================================
export class DeepWebFetchTool implements ICopilotTool<{}> {
    readonly toolName = ToolName.DeepWebFetch;
    readonly description = 'Extracts readable Markdown from public datasheets, technical documentation, hardware wikis, and articles (shared across PCB design, Shoppee, and datasheets). Conduct: verify the returned title/body is real technical content (not a 404/error page) before citing, and preserve exact numerical specs, pinouts, and ratings.';
    readonly inputSchema: JSONSchema = {
        type: 'object',
        properties: {
            url: { type: 'string', description: 'Public HTTP(S) URL' },
            maxLength: { type: 'number', description: 'Max character limit (default 25000)' }
        },
        required: ['url']
    };
    async invoke(input: { url: string; maxLength?: number }): Promise<ToolResult> {
        try {
            const data = await localFetch(input.url, input.maxLength ?? 25000);
            return { content: JSON.stringify({
                provider: data.provider,
                url: data.url || input.url,
                title: data.title || '',
                markdown: data.content || '',
                truncated: data.truncated ?? false,
            }, null, 2) };
        } catch (error) {
            const rawErr = error instanceof Error ? error.message : String(error);
            const httpMatch = rawErr.match(/page returned HTTP\s*(\d{3})/i) || rawErr.match(/HTTP\s*(\d{3})/i);
            const httpStatus = httpMatch ? Number(httpMatch[1]) : undefined;
            const errorCode = /could not resolve|enotfound/i.test(rawErr)
                ? 'DNS_UNREACHABLE'
                : /timeout|aborted/i.test(rawErr)
                  ? 'TIMEOUT'
                  : httpStatus
                    ? `HTTP_${httpStatus}`
                    : 'FETCH_FAILED';
            const cleanErr = errorCode === 'DNS_UNREACHABLE'
                ? `DNS/host unreachable for URL '${input.url}'`
                : rawErr;
            return {
                content: JSON.stringify({
                    status: 'error',
                    url: input.url,
                    error_code: errorCode,
                    ...(httpStatus ? { http_status: httpStatus } : {}),
                    error: cleanErr,
                }),
                isError: true
            };
        }
    }
}

// =============================================================================
// REGISTER ALL (ReadWebPage, GoogleSearch, DeepWebSearch, DeepWebFetch)
// =============================================================================
ToolRegistry.registerTool(new ReadWebPageTool());
ToolRegistry.registerTool(new GoogleSearchTool());
ToolRegistry.registerTool(new DeepWebSearchTool());
ToolRegistry.registerTool(new DeepWebFetchTool());

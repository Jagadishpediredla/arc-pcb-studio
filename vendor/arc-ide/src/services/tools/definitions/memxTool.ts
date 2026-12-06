import { ToolName } from '../toolNames';
import { ICopilotTool, JSONSchema, ToolRegistry, ToolResult } from '../toolRegistry';
import { invoke } from '@tauri-apps/api/core';
import { localADK } from '../../local_adk';
import { serverConfig } from '../../serverConfig';

export interface MemxToolInput {
    action: 'query' | 'ingest' | 'info';
    capsule_path?: string;
    query?: string;
    source?: string;
    limit?: number;
    min_score?: number;
    explanation?: string;
}

/**
 * Normalizes and sanitizes raw PDF/document chunk text for token efficiency and readability:
 * - De-hyphenates broken words across linebreaks
 * - Strips repetitive datasheet header/footer noise
 * - Collapses intra-sentence linebreaks into single spaces while preserving paragraph breaks
 */
function sanitizeChunkText(text: string): string {
    if (!text) return '';
    let cleaned = text;

    // 1. Remove non-printable / replacement characters
    cleaned = cleaned.replace(/[\uFFFD\u0000-\u0008\u000B-\u000C\u000E-\u001F]/g, '');

    // 2. Remove repetitive datasheet header / footer blocks
    cleaned = cleaned.replace(/(?:Bosch\s+Sensortec\s*\|\s*BME\d+\s*Data\s*sheet|Document\s*number\s*:\s*BST-[\w-]+|Revision_[\d._]+|Modifications\s+reserved\s*\|\s*Data\s+subject\s+to\s+change\s+without\s+notice)/gi, '');
    cleaned = cleaned.replace(/\b(?:Preliminary\s+Data\s+Sheet|Confidential\s+and\s+Proprietary|All\s+Rights\s+Reserved)\b/gi, '');

    // 3. De-hyphenate broken words across linebreaks (e.g. "conne \nction" -> "connection", "bi \n- \ndirectional" -> "bi-directional")
    cleaned = cleaned.replace(/(\b[a-zA-Z]{2,})\s*\n\s*([a-zA-Z]{2,}\b)/g, (match, p1, p2) => {
        const combined = p1 + p2;
        if (/^(connection|instruction|operation|direction|structure|capability|modifications|configuration)$/i.test(combined)) {
            return combined;
        }
        return p1 + ' ' + p2;
    });
    cleaned = cleaned.replace(/(\b[a-zA-Z0-9]+)\s*\n\s*-\s*\n\s*([a-zA-Z0-9]+\b)/g, '$1-$2');

    // 4. Collapse isolated newlines between regular words into single spaces, but preserve real paragraph breaks
    cleaned = cleaned.replace(/([^\n])\n([^\n])/g, '$1 $2');
    cleaned = cleaned.replace(/[ \t]+/g, ' ');
    cleaned = cleaned.replace(/\s+([.,;:])/g, '$1');
    cleaned = cleaned.replace(/\n\s*\n\s*\n+/g, '\n\n');

    return cleaned.trim();
}

let cachedHome = '';
async function getHome(): Promise<string> {
    if (cachedHome) return cachedHome;
    try {
        const h = await invoke<string>('get_home_dir');
        if (h) {
            cachedHome = h.replace(/\\/g, '/').replace(/\/+$/, '');
            return cachedHome;
        }
    } catch {}
    return '';
}

/**
 * Self-healing capsule path resolver:
 * Checks exact path, ~/.arc/memex/datasheets/, ~/.arc/memex/, and appends .memx if omitted.
 */
async function resolveCapsulePath(rawPath: string): Promise<string> {
    const trimmed = (rawPath || '').trim();
    if (!trimmed) return trimmed;

    const normalized = trimmed.replace(/\\/g, '/');
    try {
        if (await localADK.fileExists(normalized)) return normalized;
    } catch {}

    const withExt = normalized.endsWith('.memx') ? normalized : `${normalized}.memx`;
    try {
        if (await localADK.fileExists(withExt)) return withExt;
    } catch {}

    const baseName = withExt.split('/').pop() || withExt;
    const home = await getHome();
    if (home) {
        const candidates = [
            `${home}/.arc/memex/datasheets/${baseName}`,
            `${home}/.arc/memex/${baseName}`,
            `${home}/.arc/memex/capsules/${baseName}`,
            `${home}/.arc/memex/yt/${baseName}`
        ];
        for (const cand of candidates) {
            try {
                if (await localADK.fileExists(cand)) return cand;
            } catch {}
        }
    }

    return withExt;
}

/**
 * Self-healing source document resolver for ingestion:
 * Checks project path, ~/.arc/datasheets/pdfs/, ~/.arc/datasheets/
 */
async function resolveSourcePath(rawSource: string): Promise<string> {
    const trimmed = (rawSource || '').trim();
    if (!trimmed || trimmed.startsWith('http://') || trimmed.startsWith('https://')) return trimmed;

    const normalized = trimmed.replace(/\\/g, '/');
    try {
        if (await localADK.fileExists(normalized)) return normalized;
    } catch {}

    const baseName = normalized.split('/').pop() || normalized;
    const home = await getHome();
    if (home) {
        const candidates = [
            `${home}/.arc/datasheets/pdfs/${baseName}`,
            `${home}/.arc/datasheets/${baseName}`,
            `${home}/.arc/memex/${baseName}`
        ];
        for (const cand of candidates) {
            try {
                if (await localADK.fileExists(cand)) return cand;
            } catch {}
        }
    }

    return normalized;
}


/**
 * Deduplicate JSON keys in a .memx capsule file (repairs legacy duplicate flattened fields like `source_path`).
 */
export async function sanitizeMemxCapsuleJsonFile(capsulePath: string): Promise<boolean> {
    if (!capsulePath || !capsulePath.endsWith(".memx")) return false;
    try {
        const raw = await invoke<string>("read_file", { path: capsulePath });
        if (!raw || !raw.includes("source_path")) return false;
        const parsed = JSON.parse(raw);
        const deduped = JSON.stringify(parsed, null, 2);
        if (deduped !== raw) {
            await invoke("write_file", { path: capsulePath, content: deduped });
            return true;
        }
    } catch {}
    return false;
}

export class MemxTool implements ICopilotTool<MemxToolInput> {
    readonly toolName = ToolName.MemxTool;

    readonly description = 'Query, ingest, or inspect .memx vector knowledge capsules for datasheets, docs, and videos.';

    readonly inputSchema: JSONSchema = {
        type: 'object',
        properties: {
            title: {
                type: 'string',
                description: '2-5 word action label.'
            },
            action: {
                type: 'string',
                enum: ['query', 'ingest', 'info'],
                description: 'Capsule action.'
            },
            capsule_path: {
                type: 'string',
                description: '[query, info] .memx filename or path (resolved in ~/.arc/memex/).'
            },
            query: {
                type: 'string',
                description: '[query] Technical terms (e.g. hex addresses, pin names, timing limits, Table numbers).'
            },
            source: {
                type: 'string',
                description: '[ingest] File path (.pdf/.docx/.md/.txt) or YouTube URL.'
            },
            limit: {
                type: 'number',
                description: 'Max chunks to return (default 5, max 20).'
            },
            min_score: {
                type: 'number',
                description: 'Min cosine score threshold (default 0.20).'
            }
        },
        required: ['title', 'action']
    };

    async invoke(input: MemxToolInput): Promise<ToolResult> {
        const { action } = input;

        // 1. QUERY ACTION
        if (action === 'query') {
            if (!input.capsule_path) {
                return {
                    content: "Error: 'capsule_path' is required for action 'query'. Specify the path or filename of the target .memx file.",
                    isError: true,
                };
            }
            if (!input.query) {
                return {
                    content: "Error: 'query' string is required for action 'query'. Use accurate technical terms (e.g. 'BME280 I2C address 0x76 SDO') to get the best matching chunks.",
                    isError: true,
                };
            }

            const resolvedCapsulePath = await resolveCapsulePath(input.capsule_path);

            try {
                let res: any;
                try {
                    res = await invoke<any>('memx_query_capsule', {
                        source: resolvedCapsulePath,
                        queryText: input.query,
                        queryVector: null,
                        topK: input.limit || 5,
                        minScore: input.min_score || 0.20,
                    });
                } catch (firstErr: any) {
                    if (/duplicate field/i.test(String(firstErr)) && await sanitizeMemxCapsuleJsonFile(resolvedCapsulePath)) {
                        res = await invoke<any>('memx_query_capsule', {
                            source: resolvedCapsulePath,
                            queryText: input.query,
                            queryVector: null,
                            topK: input.limit || 5,
                            minScore: input.min_score || 0.20,
                        });
                    } else {
                        throw firstErr;
                    }
                }

                if (!res.results || res.results.length === 0) {
                    return {
                        content: `No relevant chunks found in "${res.title || resolvedCapsulePath}" matching "${input.query}" (threshold: ${input.min_score || 0.20}).`,
                    };
                }

                const chunkBlocks = res.results.map((r: any, idx: number) => {
                    const pageInfo = r.page_number ? ` | Page ${r.page_number}` : '';
                    const sectionInfo = r.section_title && r.section_title !== 'root' ? ` | Section: ${r.section_title}` : '';
                    const scoreInfo = typeof r.score === 'number' ? ` (Similarity: ${(r.score * 100).toFixed(1)}%)` : '';
                    const cleanText = sanitizeChunkText(r.text);
                    return `#### Chunk ${idx + 1}${scoreInfo}${sectionInfo}${pageInfo}\n${cleanText}`;
                }).join('\n\n');

                return {
                    content: `### MEMX Knowledge Retrieval: ${res.title} (${res.top_k} chunks matched)\n\n${chunkBlocks}`,
                };
            } catch (err: any) {
                return {
                    content: `Failed to query MEMX capsule "${resolvedCapsulePath}": ${err?.toString() || err}`,
                    isError: true,
                };
            }
        }

        // 2. INGEST ACTION
        if (action === 'ingest') {
            if (!input.source) {
                return {
                    content: "Error: 'source' (file path or YouTube URL) is required for action 'ingest'.",
                    isError: true,
                };
            }

            const resolvedSource = await resolveSourcePath(input.source);

            try {
                const res = await invoke<any>('memx_ingest_source', {
                    source: resolvedSource,
                    outputPath: undefined,
                });
                if (res?.capsule_path) {
                    await sanitizeMemxCapsuleJsonFile(res.capsule_path);
                }

                return {
                    content: `Successfully ingested source into MEMX Capsule:
- Title: ${res.title}
- Detected Format: ${res.detected_type}
- Total Chunks: ${res.total_chunks}
- Capsule Path: ${res.capsule_path}
${res.markdown_path ? `- Markdown Sidecar: ${res.markdown_path}\n` : ''}
💡 **Query this capsule with exact technical keywords**:
memx_tool(action="query", capsule_path="${res.capsule_path}", query="<pin, register, or parameter>")`,
                };
            } catch (err: any) {
                return {
                    content: `Failed to ingest source "${resolvedSource}": ${err?.toString() || err}`,
                    isError: true,
                };
            }
        }

        // 3. INFO ACTION
        if (action === 'info') {
            if (!input.capsule_path) {
                return {
                    content: "Error: 'capsule_path' is required for action 'info'.",
                    isError: true,
                };
            }

            const resolvedCapsulePath = await resolveCapsulePath(input.capsule_path);

            try {
                const payload = await invoke<any>('memx_load_capsule', {
                    source: resolvedCapsulePath,
                });

                const sections = payload.sections?.map((s: any) => `- ${s.section_title}${s.page_number ? ` (p.${s.page_number})` : ''}`).join('\n') || 'None';

                return {
                    content: `### MEMX Capsule Details:
- Title: ${payload.document?.title}
- Source Type: ${payload.document?.source_type}
- Chunk Count: ${payload.document?.chunk_count}
- Embedding Model: ${payload.document?.embedding_model} (${payload.document?.embedding_dim} dims)
- Distance Metric: ${payload.document?.distance_metric}
- Sections:
${sections}`,
                };
            } catch (err: any) {
                return {
                    content: `Failed to read MEMX capsule info "${resolvedCapsulePath}": ${err?.toString() || err}`,
                    isError: true,
                };
            }
        }

        return {
            content: `Unknown action "${action}". Allowed actions: 'query', 'ingest', 'info'.`,
            isError: true,
        };
    }
}

// Register singleton tool instance
ToolRegistry.registerTool(new MemxTool());

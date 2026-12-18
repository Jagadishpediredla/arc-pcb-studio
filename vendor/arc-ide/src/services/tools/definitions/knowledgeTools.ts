import { ToolName } from '../toolNames';
import { ICopilotTool, JSONSchema, ToolRegistry, ToolResult } from '../toolRegistry';
import { invoke } from '@tauri-apps/api/core';
import { memexHunter } from '../../MemexHunterService';
import { memxFactory } from '../../MemxFactoryService';

/**
 * RagSearchTool - Unified Semantic Retrieval
 * 
 * Orchestrates cross-source retrieval from:
 * 1. Code Intel (Rust/Jina)
 * 2. Semantic Memories (Rust/Jina)
 * 3. Memex Capsules (Python/Nomic)
 */
export class RagSearchTool implements ICopilotTool<{ 
    query: string; 
    sources?: ('code' | 'memory' | 'memex')[];
    top_k?: number;
    memex_path?: string;
    explanation?: string;
}> {
    readonly toolName = ToolName.RagSearch;

    readonly description = `Search the project's knowledge base across multiple sources.
Sources:
- 'code': Search the project's source code index (powered by Jina embeddings).
- 'memory': Search persistent semantic memories/facts (powered by Jina embeddings).
- 'memex': Search external knowledge capsules like YouTube transcripts and PDFs (powered by Nomic embeddings).

Use this for high-fidelity RAG (Retrieval Augmented Generation) to answer technical questions with citations.`;

    readonly inputSchema: JSONSchema = {
        type: 'object',
        properties: {
            title: {
                type: 'string',
                description: "Brief 2-5 word description of what the agent is doing with this tool call, e.g. 'Searching technical memory', 'Querying RAG knowledge'."
            },
            query: { 
                type: 'string', 
                description: 'The semantic search query (e.g., "how does the heater control loop work?")' 
            },
            sources: {
                type: 'array',
                items: { 
                    type: 'string', 
                    enum: ['code', 'memory', 'memex'],
                    description: 'A single knowledge source type'
                }, 
                description: 'Sources to search. Defaults to all if omitted.'
            },
            top_k: {
                type: 'number',
                description: 'Number of chunks per source to retrieve (default: 3).'
            },
            memex_path: {
                type: 'string',
                description: 'Optional path to a specific .memx file to query directly.'
            },
            explanation: {
                type: 'string',
                description: 'Why are you performing this search?'
            }
        },
        required: ['title', 'query']
    };

    async invoke(input: { 
        query: string; 
        sources?: ('code' | 'memory' | 'memex')[]; 
        top_k?: number;
        memex_path?: string;
    }): Promise<ToolResult> {
        const query = input.query;
        const sources = input.sources || ['code', 'memory', 'memex'];
        const top_k = input.top_k || 3;
        
        const results: string[] = [];
        let combinedCount = 0;

        // 1. Search Code (Rust / Jina)
        if (sources.includes('code')) {
            try {
                const codeRes = await invoke<any>('query_context', { 
                    request: { query, top_k } 
                });
                if (codeRes?.files?.length > 0) {
                    results.push(`### Source: Code Index (Jina)`);
                    codeRes.files.forEach((r: any, i: number) => {
                        results.push(`${i+1}. [${r.path}] (Score: ${r.score.toFixed(2)})\n${r.snippet}\n`);
                        combinedCount++;
                    });
                }
            } catch (err) {
                console.error('[RagSearch] Code search failed:', err);
            }
        }

        // 2. Search Memories (Rust / Jina)
        if (sources.includes('memory')) {
            try {
                const memRes = await invoke<any>('search_memories', { 
                    request: { query, top_k } 
                });
                if (memRes?.files?.length > 0) {
                    results.push(`### Source: Semantic Memories (Jina)`);
                    memRes.files.forEach((r: any, i: number) => {
                        results.push(`${i+1}. [${r.path}] (Score: ${r.score.toFixed(2)})\n${r.snippet}\n`);
                        combinedCount++;
                    });
                }
            } catch (err) {
                console.error('[RagSearch] Memory search failed:', err);
            }
        }

        // 3. Search Memex (Python / Nomic)
        if (sources.includes('memex')) {
            try {
                if (input.memex_path) {
                    // Direct query for a specific file
                    const res = await memxFactory.queryMemx(input.memex_path, query, top_k);
                    results.push(`### Source: Memex Capsule (${input.memex_path})`);
                    results.push(res.context);
                    combinedCount += res.results?.length || 0;
                } else {
                    // Discover and query top relevant capsules
                    const allMemex = await memexHunter.getCachedMemories();
                    if (allMemex.length > 0) {
                        // For efficiency, we only query files that might match the query keywords or the top 3 files
                        const queryLower = query.toLowerCase();
                        const likelyRelevant = allMemex.filter(m => 
                            queryLower.split(' ').some(word => word.length > 3 && m.name.toLowerCase().includes(word))
                        ).slice(0, 3);
                        
                        const candidates = likelyRelevant.length > 0 ? likelyRelevant : allMemex.slice(0, 2);
                        
                        results.push(`### Source: Memex Vault (Nomic)`);
                        for (const m of candidates) {
                            try {
                                const res = await memxFactory.queryMemx(m.path, query, 2);
                                if (res.results?.length > 0) {
                                    results.push(`#### Capsule: ${m.name} (${m.path})\n${res.context}\n`);
                                    combinedCount += res.results.length;
                                }
                            } catch (e) {
                                // Skip failing capsules
                            }
                        }
                    }
                }
            } catch (err) {
                console.error('[RagSearch] Memex search failed:', err);
            }
        }

        if (combinedCount === 0) {
            return { content: "No relevant information found in the knowledge base for this query." };
        }

        return {
            content: results.join('\n\n')
        };
    }
}

/**
 * RememberFactTool - Industrial Memory Persistence
 */
export class RememberFactTool implements ICopilotTool<{ title: string; content: string; tags?: string[] }> {
    readonly toolName = ToolName.RememberFact;

    readonly description = 'Store a persistent semantic fact, pinout decision, or rule in project memory.';

    readonly inputSchema: JSONSchema = {
        type: 'object',
        properties: {
            title: { type: 'string', description: 'Short memory title.' },
            content: { type: 'string', description: 'Memory details to persist.' },
            tags: {
                type: 'array',
                items: { type: 'string', description: 'Tag' },
                description: 'Optional category tags.'
            }
        },
        required: ['title', 'content']
    };

    async invoke(input: { title: string; content: string; tags?: string[] }): Promise<ToolResult> {
        try {
            const { executeTool } = await import('../../tool_executor');
            const res = await executeTool('remember_fact', input);
            const isErr = typeof res === 'string' && (res.startsWith('Error') || res.startsWith('Failed'));
            return { content: res, isError: isErr };
        } catch (err: any) {
            return { content: `Failed to store memory: ${err.message || String(err)}`, isError: true };
        }
    }
}

/**
 * SearchMemoriesTool - Retrieval from the Semantic Index
 */
export class SearchMemoriesTool implements ICopilotTool<{ query: string; top_k?: number }> {
    readonly toolName = ToolName.SearchMemories;

    readonly description = `Search exclusively through the project's persistent semantic memories.`;

    readonly inputSchema: JSONSchema = {
        type: 'object',
        properties: {
            title: { type: 'string', description: "Brief 2-5 word description of what the agent is doing with this tool call, e.g. 'Searching memories'." },
            query: { type: 'string', description: 'The semantic query.' },
            top_k: { type: 'number', description: 'Number of results (default: 5).' }
        },
        required: ['title', 'query']
    };

    async invoke(input: { query: string; top_k?: number }): Promise<ToolResult> {
        try {
            const { executeTool } = await import('../../tool_executor');
            const res = await executeTool('search_memories', input);
            const isErr = typeof res === 'string' && (res.startsWith('Error') || res.startsWith('Memory search failed'));
            return { content: res, isError: isErr };
        } catch (err: any) {
            return { content: `Memory search failed: ${err.message || String(err)}`, isError: true };
        }
    }
}

/**
 * MemoryListTool - List project memory files (rollout summaries, ad-hoc notes, compaction archives)
 */
export class MemoryListTool implements ICopilotTool<{ path?: string; cursor?: string; max_results?: number }> {
    readonly toolName = ToolName.MemoryList;
    readonly description = 'List files and directories inside project memory (.adk/memory/), including rollout_summaries/, archives/, and extensions/ad_hoc/notes/.';
    readonly inputSchema: JSONSchema = {
        type: 'object',
        properties: {
            title: { type: 'string', description: '2-5 word action label.' },
            path: { type: 'string', description: 'Optional relative path inside project memory (e.g. "rollout_summaries", "archives").' },
            cursor: { type: 'string', description: 'Optional pagination cursor.' },
            max_results: { type: 'number', description: 'Maximum entries to return (default 50).' },
        },
        required: ['title']
    };
    async invoke(input: { path?: string; cursor?: string; max_results?: number }): Promise<ToolResult> {
        try {
            const { executeTool } = await import('../../tool_executor');
            const res = await executeTool('memory_list', input);
            const isErr = typeof res === 'string' && res.startsWith('Error');
            return { content: res, isError: isErr };
        } catch (err: any) {
            return { content: `memory_list failed: ${err.message || String(err)}`, isError: true };
        }
    }
}

/**
 * MemorySearchTool - Multi-query keyword & window search across cross-chat memories & compaction archives
 */
export class MemorySearchTool implements ICopilotTool<{
    queries?: string[];
    query?: string;
    match_mode?: string;
    line_count?: number;
    path?: string;
    cursor?: string;
    context_lines?: number;
    case_sensitive?: boolean;
    normalized?: boolean;
    max_results?: number;
}> {
    readonly toolName = ToolName.MemorySearch;
    readonly description = 'Search across project cross-chat memory rollout summaries, ad-hoc notes, and uncompressed compaction archives.';
    readonly inputSchema: JSONSchema = {
        type: 'object',
        properties: {
            title: { type: 'string', description: '2-5 word action label.' },
            queries: { type: 'array', items: { type: 'string', description: 'Keyword or phrase' }, description: 'Keywords or phrases to match.' },
            query: { type: 'string', description: 'Single keyword/phrase shorthand.' },
            match_mode: { type: 'string', description: '"any" | "all_on_same_line" | "all_within_lines".' },
            line_count: { type: 'number', description: 'Window size for all_within_lines (default 5).' },
            path: { type: 'string', description: 'Optional relative file or directory scope (e.g. "archives" or "rollout_summaries").' },
            cursor: { type: 'string', description: 'Optional pagination cursor.' },
            context_lines: { type: 'number', description: 'Context lines around matches (default 2).' },
            case_sensitive: { type: 'boolean', description: 'Case-sensitive match (default false).' },
            normalized: { type: 'boolean', description: 'Ignore punctuation/whitespace differences (default false).' },
            max_results: { type: 'number', description: 'Maximum matches to return (default 20).' },
        },
        required: ['title']
    };
    async invoke(input: any): Promise<ToolResult> {
        try {
            const { executeTool } = await import('../../tool_executor');
            const res = await executeTool('memory_search', input);
            const isErr = typeof res === 'string' && res.startsWith('Error');
            return { content: res, isError: isErr };
        } catch (err: any) {
            return { content: `memory_search failed: ${err.message || String(err)}`, isError: true };
        }
    }
}

/**
 * MemoryReadTool - Progressive-disclosure 1-indexed line slice reader for project memory & archives
 */
export class MemoryReadTool implements ICopilotTool<{ path: string; line_offset?: number; max_lines?: number }> {
    readonly toolName = ToolName.MemoryRead;
    readonly description = 'Read a 1-indexed line range from a project memory file, rollout summary, ad-hoc note, or archived compacted chat chunk.';
    readonly inputSchema: JSONSchema = {
        type: 'object',
        properties: {
            title: { type: 'string', description: '2-5 word action label.' },
            path: { type: 'string', description: 'Relative path inside project memory (e.g. "archives/<sessionId>/chunk_001.md").' },
            line_offset: { type: 'number', description: '1-indexed starting line (default 1).' },
            max_lines: { type: 'number', description: 'Maximum lines to read (default 120).' },
        },
        required: ['title', 'path']
    };
    async invoke(input: { path: string; line_offset?: number; max_lines?: number }): Promise<ToolResult> {
        try {
            const { executeTool } = await import('../../tool_executor');
            const res = await executeTool('memory_read', input);
            const isErr = typeof res === 'string' && res.startsWith('Error');
            return { content: res, isError: isErr };
        } catch (err: any) {
            return { content: `memory_read failed: ${err.message || String(err)}`, isError: true };
        }
    }
}

// Auto-register
ToolRegistry.registerTool(new RagSearchTool());
ToolRegistry.registerTool(new RememberFactTool());
ToolRegistry.registerTool(new SearchMemoriesTool());
ToolRegistry.registerTool(new MemoryListTool());
ToolRegistry.registerTool(new MemorySearchTool());
ToolRegistry.registerTool(new MemoryReadTool());

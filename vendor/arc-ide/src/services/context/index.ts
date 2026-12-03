/**
 * Context Engine — Unified AI Context Assembly
 * 
 * This is the SINGLE entry point for building the context that gets
 * injected into the LLM prompt before sending to the cloud ADK Engine.
 * 
 * It combines:
 * 1. Knowledge Items (KI) — Persistent project memory (~200 tokens)
 * 2. AST Symbol Context — Tree-Sitter indexed symbols (~200 tokens)
 * 3. Graph Hints — Cross-file relationship context (~50 tokens)
 * 4. Scratchpad — In-session agent observations (existing)
 * 
 * Total Budget: ≤ 500 tokens of local context injected per AI turn
 * (Cloud RAG adds ~500 more = ~1000 total, down from ~2000+ unstructured)
 * 
 * Architecture:
 * - All data is LOCAL to Arc IDE
 * - The assembled context string is sent alongside the user message to the cloud
 * - The cloud ADK Engine never manages any of this data
 */

// ─── Exports ─────────────────────────────────────────────────

export { AgentScratchpad } from './scratchpad';
export { KnowledgeItemStore, kiStore } from './knowledgeItems';
export type { KnowledgeItem } from './knowledgeItems';
export { ASTBridge, astBridge } from './astBridge';
export type { SymbolLocation } from './astBridge';
export { CodeGraph, codeGraph } from './codeGraph';
export type { CodeEdge, GraphBuildStats } from './codeGraph';
export { LSPBridge, lspBridge } from './lspBridge';
export type { Diagnostic, VerificationResult } from './lspBridge';

import { invoke } from '@tauri-apps/api/core';
import { AgentScratchpad } from './scratchpad';
import { kiStore } from './knowledgeItems';
import { astBridge } from './astBridge';
import { codeGraph } from './codeGraph';
import { artifactManager } from '../ArtifactManager';

// ─── Global Scratchpad (Existing) ────────────────────────────

export const globalScratchpad = new AgentScratchpad("global_a2a");

// ─── Observation Helpers (Existing, preserved) ───────────────

export function addGlobalObservation(
    agentId: string,
    observation: string,
    metadata?: Record<string, any>
) {
    const timestamped = `[${new Date().toISOString()}] [${agentId}] ${observation}`;
    globalScratchpad.addObservation(timestamped);

    try {
        const key = `scratchpad_${agentId}_${Date.now()}`;
        localStorage.setItem(key, JSON.stringify({
            agent: agentId,
            observation,
            metadata,
            timestamp: Date.now()
        }));
    } catch (error) {
        console.warn('[Global Scratchpad] Failed to persist:', error);
    }
}

export function getRelevantContext(query: string, limit: number = 5): string {
    const relevant = globalScratchpad.getRelevant(query, limit);
    return relevant.length > 0 ? relevant.join('\n') : '';
}

export function clearOldObservations(maxAge: number = 24 * 60 * 60 * 1000) {
    try {
        const now = Date.now();
        for (let i = 0; i < localStorage.length; i++) {
            const key = localStorage.key(i);
            if (key?.startsWith('scratchpad_')) {
                const item = JSON.parse(localStorage.getItem(key) || '{}');
                if (now - item.timestamp > maxAge) {
                    localStorage.removeItem(key);
                }
            }
        }
    } catch (error) {
        console.warn('[Global Scratchpad] Cleanup failed:', error);
    }
}

// ─── 🎯 UNIFIED CONTEXT ASSEMBLY ─────────────────────────────

/**
 * Assembles the complete local context for a single AI turn.
 * This is the function that should be called before every LLM request.
 * 
 * @param projectId - The current project identifier
 * @param workspace - The local filesystem path to the project workspace
 * @param userQuery - The user's current question/request
 * @param activeFile - Optional: the file currently open in the editor
 * @returns A formatted string to inject into the system prompt (≤500 tokens)
 */
export async function assembleProjectContext(
    projectId: string,
    workspace: string,
    userQuery: string,
    activeFile?: string,
): Promise<{ contextBlock: string; stats: ContextStats }> {
    const stats: ContextStats = {
        ki_count: 0,
        ast_symbols: 0,
        graph_edges: 0,
        scratchpad_entries: 0,
        total_chars: 0,
        estimated_tokens: 0,
    };

    // ─── Guard: No Project Open ──────────────────────────────────
    // If there is no workspace path or projectId, the AI must be told explicitly.
    // We MUST NOT silently continue as if a project exists — that would cause the
    // AI to use stale context or confuse sessions from different projects.
    if (!workspace || !projectId) {
        const noProjectBlock = [
            '## No Project Open',
            'There is no project currently open in the workspace.',
            'You cannot access any project files, directories, or project-specific context.',
            'If the user asks about code or files, politely inform them to open a project first.',
        ].join('\n');
        stats.total_chars = noProjectBlock.length;
        stats.estimated_tokens = Math.ceil(noProjectBlock.length / 4);
        return { contextBlock: noProjectBlock, stats };
    }

    const sections: string[] = [];
    const normalizedWorkspace = workspace.replace(/\\/g, '/').replace(/\/$/, '');

    // 0. Session Environment (Project Root + Artifact Root)
    try {
        const sessionId = artifactManager.getSessionId();
        if (sessionId) {
            const manifest = await artifactManager.getAgentContext();
            sections.push(`## Session Environment
- **Artifact Manifest**:
${manifest}

### AI Agent Rules for Environment:
1. **Planning Files**: You MUST read/write \`task.md\`, \`implementation_plan.md\`, and \`walkthrough.md\` using the **Session Artifact Root** path provided in your system context. These files do NOT exist in the Project Root.
2. **Project Files**: Read source code and documentation from the **Project Root**.`);
        }
    } catch (e) {
        console.warn('[Context] Session env retrieval failed:', e);
    }

    // 1. Knowledge Items (persistent memory)
    try {
        const kiSummary = await kiStore.getKISummary(projectId);
        if (kiSummary) {
            sections.push(kiSummary);
            stats.ki_count = await kiStore.getCount(projectId);
        }
    } catch (e) {
        console.warn('[Context] KI retrieval failed:', e);
    }

    // 2. AST Symbol Context (Tree-Sitter indexed symbols)
    try {
        const astContext = await astBridge.getSymbolContext(workspace, userQuery);
        if (astContext) {
            sections.push(astContext);
            stats.ast_symbols = await astBridge.getSymbolCount(workspace);
        }
    } catch (e) {
        console.warn('[Context] AST retrieval failed:', e);
    }

    // 3. Graph Hints (cross-file relationships)
    // Extract the most likely symbol name from the query for graph lookup
    try {
        const graphReady = await codeGraph.ensureProjectGraph(projectId, workspace);
        if (graphReady) {
            const queryWords = userQuery.split(/\s+/).filter(w => w.length > 2 && /^[a-zA-Z_]/.test(w));
            for (const word of queryWords.slice(0, 2)) {
                const graphHint = await codeGraph.getGraphContext(projectId, workspace, word);
                if (graphHint) {
                    sections.push(graphHint);
                    break; // Only one graph hint per turn
                }
            }
            stats.graph_edges = await codeGraph.getEdgeCount(projectId, workspace);
        }
    } catch (e) {
        console.warn('[Context] Graph retrieval failed:', e);
    }

    // 4. Active File Outline (if editor has a file open)
    if (activeFile) {
        try {
            // Check if this is an Arc Word / Office Document
            const isOfficeDoc = activeFile.toLowerCase().includes('/docs/office/') && activeFile.toLowerCase().endsWith('.md');
            
            if (isOfficeDoc) {
                // Specialized Outline Extractor for Arc Office Markdown Pages
                const fileContent = await invoke<number[]>('read_file_binary', { path: activeFile })
                    .then(bytes => new TextDecoder().decode(new Uint8Array(bytes)))
                    .catch(() => '');
                
                if (fileContent) {
                    const headings = Array.from(fileContent.matchAll(/^#{1,6}\s+(.*)/gm))
                        .map(m => m[0].trim())
                        .join('\n');
                    
                    const outlineBlock = `## Active Arc Word Page Outline: ${activeFile.split(/[/\\]/).pop()}\n` +
                        `(The user is currently viewing this page in the Office Suite. Rely on this structure.)\n` +
                        `${headings ? headings : 'No headings found in this document.'}`;
                    
                    sections.push(outlineBlock);
                    stats.ast_symbols += headings.split('\n').length; // Track for stats
                }
            } else {
                // Existing AST Symbol Context for Code Files
                const outline = await astBridge.getFileOutline(workspace, activeFile);
                if (outline) {
                    sections.push(outline);
                }
            }
        } catch (e) {
            console.warn('[Context] File outline failed:', e);
        }
    }

    // 5. Scratchpad (in-session observations from agents)
    const scratchpadContext = getRelevantContext(userQuery, 3);
    if (scratchpadContext) {
        sections.push(`## Session Notes\n${scratchpadContext}`);
        stats.scratchpad_entries = globalScratchpad.getStats().entryCount;
    }

    // 6. Hardware Ecosystem Reminder (Auto-Injection)
    try {
        const turnCountKey = `arc_turn_count_${projectId}`;
        const currentTurn = parseInt(localStorage.getItem(turnCountKey) || '0') + 1;
        localStorage.setItem(turnCountKey, currentTurn.toString());

        if (currentTurn >= 10) {
            const bom = await artifactManager.getBOM();
            const conn = await artifactManager.getConnections();
            
            const isBomEmpty = !bom || !bom.content.trim() || bom.content.length < 50;
            const isConnEmpty = !conn || !conn.content.trim() || conn.content.length < 20;

            if (isBomEmpty || isConnEmpty) {
                sections.push(`## Hardware Ecosystem Reminder\n` +
                    `You have been working for ${currentTurn} turns, but your hardware documentation is still incomplete.\n` +
                    `If you have identified any hardware components (names/part IDs) or pin mappings, you MUST update 'bom_manager.md' (Markdown tables) and 'connections_manager.json' (Source-to-Destination Netlist JSON) now.`);
            }
        }
    } catch (e) {
        console.warn('[Context] Hardware reminder failed:', e);
    }

    // Assemble final context block
    const contextBlock = sections.join('\n\n');
    stats.total_chars = contextBlock.length;
    stats.estimated_tokens = Math.ceil(contextBlock.length / 4);

    console.log(
        `[Context] Assembled: ${stats.estimated_tokens} tokens ` +
        `(KI: ${stats.ki_count}, AST: ${stats.ast_symbols} syms, ` +
        `Graph: ${stats.graph_edges} edges, Scratchpad: ${stats.scratchpad_entries})`
    );

    return { contextBlock, stats };
}

// ─── Stats Type ──────────────────────────────────────────────

export interface ContextStats {
    ki_count: number;
    ast_symbols: number;
    graph_edges: number;
    scratchpad_entries: number;
    total_chars: number;
    estimated_tokens: number;
}

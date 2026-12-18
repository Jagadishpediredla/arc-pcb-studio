/**
 * AST Bridge — Phase 2: The "Eyes"
 * 
 * TypeScript bridge to the existing Rust Tree-Sitter indexer (`ast_indexer.rs`).
 * Provides formatted, token-budgeted symbol context for LLM injection.
 * 
 * Architecture:
 * - Calls the existing Tauri command `code_intel_search_symbols` (Rust)
 * - Formats results into compact, LLM-friendly outlines
 * - Runs LOCALLY in Arc IDE, results are injected into prompt before cloud send
 * 
 * Token Budget: AST context injection ≤ 200 tokens (~800 chars)
 */

import { invoke } from '@tauri-apps/api/core';

// ─── Types ───────────────────────────────────────────────────

export interface SymbolLocation {
    name: string;
    kind: string;   // function | class | struct | enum | define | variable
    file: string;
    line: number;
    snippet: string; // The source line where the symbol is defined
}

// ─── Constants ───────────────────────────────────────────────

const MAX_AST_TOKENS = 200;
const CHARS_PER_TOKEN = 4;
const MAX_AST_CHARS = MAX_AST_TOKENS * CHARS_PER_TOKEN;

// ─── ASTBridge ───────────────────────────────────────────────

export class ASTBridge {

    /**
     * Get all symbols in a workspace using the existing Rust Tree-Sitter indexer.
     * Calls the already-registered Tauri command `code_intel_search_symbols`.
     */
    async getProjectSymbols(workspace: string, query: string = ''): Promise<SymbolLocation[]> {
        try {
            const symbols = await invoke<SymbolLocation[]>('code_intel_search_symbols', {
                workspace,
                query,
            });
            return symbols || [];
        } catch (e) {
            console.warn('[ASTBridge] Failed to get symbols:', e);
            return [];
        }
    }

    /**
     * Get a compact file outline for a single file.
     * Groups symbols by kind and formats as a header block.
     * 
     * Example output:
     * ```
     * ## src/main.ino
     * Functions: setup() [L10], loop() [L25], readSensor() [L42]
     * Defines: LED_PIN [L3], BAUD_RATE [L4]
     * ```
     */
    async getFileOutline(workspace: string, filePath: string): Promise<string> {
        const allSymbols = await this.getProjectSymbols(workspace);
        // Normalize paths for comparison (handle Windows backslashes)
        const normalizedTarget = filePath.replace(/\\/g, '/').toLowerCase();
        const fileSymbols = allSymbols.filter(s => 
            s.file.replace(/\\/g, '/').toLowerCase().endsWith(normalizedTarget) ||
            s.file.replace(/\\/g, '/').toLowerCase() === normalizedTarget
        );

        if (fileSymbols.length === 0) return '';

        // Group by kind
        const groups: Record<string, SymbolLocation[]> = {};
        for (const sym of fileSymbols) {
            const kind = sym.kind.charAt(0).toUpperCase() + sym.kind.slice(1) + 's';
            if (!groups[kind]) groups[kind] = [];
            groups[kind].push(sym);
        }

        let outline = `## ${filePath}\n`;
        for (const [kind, syms] of Object.entries(groups)) {
            const items = syms.map(s => `${s.name}() [L${s.line}]`).join(', ');
            outline += `${kind}: ${items}\n`;
        }

        return outline;
    }

    /**
     * 🎯 CORE METHOD: Get LLM-friendly symbol context for a user query.
     * 
     * Searches the AST index for symbols matching the query,
     * then formats the top results with file paths and line numbers.
     * 
     * Token Budget: ≤ 200 tokens
     * 
     * Example output:
     * ```
     * ## Relevant Symbols (AST)
     * - setup() [function] → src/main.ino:10 | `void setup() { Serial.begin(9600); }`
     * - readSensor() [function] → src/sensor.cpp:42 | `int readSensor() { return analogRead(A0); }`
     * ```
     */
    async getSymbolContext(workspace: string, query: string): Promise<string> {
        if (!query || !workspace) return '';

        const symbols = await this.getProjectSymbols(workspace, query);
        if (symbols.length === 0) return '';

        // Take top 5 most relevant symbols
        const topSymbols = symbols.slice(0, 5);

        let context = '## Relevant Symbols (AST)\n';
        let currentChars = context.length;

        for (const sym of topSymbols) {
            // Extract just the filename from the full path
            const shortFile = sym.file.replace(/\\/g, '/').split('/').slice(-2).join('/');
            const snippetShort = sym.snippet.trim().substring(0, 60);
            const line = `- ${sym.name} [${sym.kind}] → ${shortFile}:${sym.line} | \`${snippetShort}\`\n`;

            if (currentChars + line.length > MAX_AST_CHARS) break;
            context += line;
            currentChars += line.length;
        }

        return context;
    }

    /**
     * Get symbol count for a workspace (for harness audit / health checks)
     */
    async getSymbolCount(workspace: string): Promise<number> {
        const symbols = await this.getProjectSymbols(workspace);
        return symbols.length;
    }
}

// ─── Singleton Export ────────────────────────────────────────

export const astBridge = new ASTBridge();

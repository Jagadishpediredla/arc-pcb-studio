/**
 * ToolSuggest — Just-In-Time (JIT) Tool Intent Detection & Auto-Borrowing Layer
 * 
 * Strict portability constraint:
 * Pure TypeScript using standard Web APIs.
 * Zero Node/Electron native dependencies — directly runnable in arc-ide and arc-mobile.
 * 
 * Ported from OpenAI Codex:
 * Reference: codex-rs/core/src/tools/handlers/tool_suggest.rs
 * 
 * Provides:
 * 1. Proactive user query intent classification across specialized domains (Shoppee, Pico, Debug, Office, Knowledge).
 * 2. Automatic candidate tool discovery before turn 1 begins.
 * 3. Injects relevant specialist tools dynamically into the LLM context, eliminating 1-2 wasted
 *    round-trip turns spent calling `manage_subagents(action='search_tools')`, optimizing latency and cloud API costs.
 */

import { ToolDefinition } from '../types';
import { ToolBorrowingService } from '../orchestration/ToolBorrowingService';

export interface ToolSuggestionResult {
    specialistDomain: string;
    suggestedToolNames: string[];
    confidence: number;
    matchedKeywords: string[];
}

export class ToolSuggest {
    private static DOMAIN_TRIGGERS: Array<{
        domain: 'SHOPPEE' | 'PICO' | 'HARDWARE_DEBUG' | 'OFFICE' | 'KNOWLEDGE';
        keywords: RegExp;
        tools: string[];
    }> = [
        {
            domain: 'SHOPPEE',
            keywords: /\b(buy|purchase|cart|order|orders|price|cost|procure|bom|resistor|capacitor|bms|battery|lithium|motor|sensor|oled|display|component|electronics store)\b/i,
            tools: ['search_products', 'get_product_details', 'compare_products', 'shoppee_component_intel', 'track_order']
        },
        {
            domain: 'PICO',
            keywords: /\b(pico|rp2040|rp2350|raspberry pi pico|kicad|schematic|pcb|footprint|erc|drc|gerber|netlist|gpio|pinout)\b/i,
            tools: ['ecad_get_summary', 'ecad_search_symbols', 'ecad_run_erc', 'ecad_run_drc']
        },
        {
            domain: 'HARDWARE_DEBUG',
            keywords: /\b(logic analyzer|oscilloscope|probe|serial port|baudrate|baud|logic probe|signal trace|hardware debug|crash log|kernel panic|stack trace|pin voltage|multimeter)\b/i,
            tools: ['debug_probe', 'debug_profile', 'manage_serial', 'arduino_cli']
        },
        {
            domain: 'OFFICE',
            keywords: /\b(document|docx|pdf|spreadsheet|xlsx|excel|sheet|workbook|slides|pptx|presentation|markdown report|table cell|format range)\b/i,
            tools: ['get_document_context', 'read_blocks', 'get_workbook_context', 'read_range', 'get_deck_context']
        },
        {
            domain: 'KNOWLEDGE',
            keywords: /\b(datasheet|timing diagram|register map|reference manual|pin description|electrical characteristics|arcnet|documentation search)\b/i,
            tools: ['datasheet_hunter', 'deep_web_search', 'deep_web_fetch', 'memx_tool']
        }
    ];

    /**
     * Analyzes user prompt tokens and detects relevant tool suggestions.
     */
    static analyzePrompt(userPrompt: string): ToolSuggestionResult[] {
        if (!userPrompt || userPrompt.trim().length === 0) return [];

        const results: ToolSuggestionResult[] = [];
        const text = userPrompt.toLowerCase();

        for (const trigger of this.DOMAIN_TRIGGERS) {
            const matches = text.match(trigger.keywords);
            if (matches && matches.length > 0) {
                const uniqueMatches = Array.from(new Set(matches.map(m => m.toLowerCase())));
                const confidence = Math.min(0.5 + uniqueMatches.length * 0.15, 1.0);

                results.push({
                    specialistDomain: trigger.domain,
                    suggestedToolNames: trigger.tools,
                    confidence,
                    matchedKeywords: uniqueMatches
                });
            }
        }

        return results;
    }

    /**
     * Proactively injects candidate specialist tools into the current toolset
     * without duplicating existing registered tools.
     */
    static enrichToolsWithSuggestions(
        currentTools: ToolDefinition[],
        userPrompt: string,
        borrowingService?: ToolBorrowingService
    ): {
        enrichedTools: ToolDefinition[];
        injectedToolNames: string[];
    } {
        const suggestions = this.analyzePrompt(userPrompt);
        if (suggestions.length === 0) {
            return { enrichedTools: currentTools, injectedToolNames: [] };
        }

        const existingNames = new Set(currentTools.map(t => t.name));
        const injectedToolNames: string[] = [];
        const additionalTools: ToolDefinition[] = [];

        const service = borrowingService || new ToolBorrowingService();

        for (const suggestion of suggestions) {
            for (const toolName of suggestion.suggestedToolNames) {
                if (!existingNames.has(toolName)) {
                    const toolDef = service.getToolDefinition(toolName);
                    if (toolDef) {
                        additionalTools.push(toolDef);
                        existingNames.add(toolName);
                        injectedToolNames.push(toolName);
                    }
                }
            }
        }

        return {
            enrichedTools: [...currentTools, ...additionalTools],
            injectedToolNames
        };
    }
}

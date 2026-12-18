/**
 * AdaptiveSteeringManager — On-Demand Dynamic In-Loop Steering & Role Guidance Engine
 * 
 * Strict Portability Constraint:
 * Pure TypeScript using standard Web APIs.
 * Zero Node/Electron native dependencies — ready for immediate use in arc-ide and arc-mobile.
 * 
 * Key Architectural Principles (Prefix Cache Optimization & Anti-Bloat):
 * 1. Zero Cache Invalidation:
 *    NEVER mutates message[0] (system prompt) or past conversation turns. The system prompt
 *    and static tool declarations stay 100% frozen at the prefix (tokens 0..N).
 *    All dynamic steering is injected as an in-loop guidance turn appended at the tail of messages.
 *    In Google Vertex AI and modern LLMs, appending to the tail preserves 100% prefix cache hits.
 * 
 * 2. Strict De-Duplication:
 *    Maintains a per-session registry of applied rule IDs. Once an on-demand rule, role handoff,
 *    or suggestion is injected, it is NEVER repeated in the same session, preventing token bloat.
 * 
 * 3. Micro-Instructions (Small & Smart System Management):
 *    Rules are strictly 1-3 lines of high-impact technical guidance.
 * 
 * 4. Autonomous Scenario Detection:
 *    - Large line/file reads (>200 lines / >8KB) -> Steer to grep_search / range slicing
 *    - Repetitive tool calling (3+ single calls) -> Steer to run_script batching via arc.* bridge
 *    - Hardware crash / panic / compilation error -> Steer to register isolation & pin conflict checks
 *    - Agent-to-Agent communication -> On-demand role protocol handoff for SHOPPEE, PICO, etc.
 */

import { ModelToolCall, ToolExecutionOutcome, ToolDefinition } from '../types';

export interface AdaptiveRule {
    readonly id: string;
    readonly category: 'large_read' | 'repetitive_batch' | 'hardware_debug' | 'agent_handoff' | 'tool_guidance';
    readonly title: string;
    readonly guidance: string;
}

export interface EvaluateToolTurnContext {
    readonly toolCalls: ModelToolCall[];
    readonly toolOutcomes: ToolExecutionOutcome[];
    readonly sessionNamespace: string;
    readonly recentToolNames?: string[];
}

export class AdaptiveSteeringManager {
    // Session -> Set of injected rule IDs (ensures 0 duplicate injections per session)
    private sessionInjectedRules: Map<string, Set<string>> = new Map();

    // Session -> Consecutive tool tracking for repetitive pattern detection
    private consecutiveToolTracker: Map<string, { toolName: string; count: number }> = new Map();

    // Session -> Pending mid-flight user steering messages queued for immediate loop injection
    private injectedGuidanceQueue: Map<string, string[]> = new Map();

    // Pre-compiled Micro-Rule Catalog (No bulky prompt bloat)
    public static readonly RULES = {
        LARGE_FILE_READ: {
            id: 'RULE_LARGE_FILE_READ',
            category: 'large_read',
            title: 'Targeted Search over Full File Dumps',
            guidance: '[SYSTEM STEERING]: Large file read detected (>200 lines). Do not dump entire files into context. Use \'grep_search\' to pinpoint symbols, \'find_by_name\' for file discovery, or specify targeted \'start_line\' and \'end_line\' ranges to conserve context and optimize response latency.'
        },
        REPETITIVE_TOOL_BATCH: {
            id: 'RULE_REPETITIVE_TOOL_BATCH',
            category: 'repetitive_batch',
            title: 'Programmatic Tool Batching via run_script',
            guidance: '[SYSTEM STEERING]: Repetitive single-tool calls detected. Batch these operations via the in-process \'run_script\' sandbox (Python or JavaScript) using the \'arc.*\' API bridge (e.g., arc.read_file, arc.search_products) to finish the entire workflow in 1 turn at 0ms latency.'
        },
        HARDWARE_DEBUG_RECOVERY: {
            id: 'RULE_HARDWARE_DEBUG_RECOVERY',
            category: 'hardware_debug',
            title: 'Hardware Fault & Compilation Isolation Protocol',
            guidance: '[SYSTEM STEERING]: Hardware fault / compilation error detected. Avoid trial-and-error edits. 1) Isolate the exact failing line or fault register. 2) Check reserved hardware pins (e.g., ESP32 GPIO 6-11 SPI flash conflict). 3) Verify baud rates and power rails before modifying firmware.'
        },
        AGENT_HANDOFF_SHOPPEE: {
            id: 'RULE_AGENT_HANDOFF_SHOPPEE',
            category: 'agent_handoff',
            title: 'Shoppee Sourcing Protocol',
            guidance: '[ROLE PROTOCOL - SHOPPEE]: Arc Electronics procurement protocol: Source exclusively from the Arc Electronics catalog. Return verified component handles, exact INR pricing (₹), and in-stock status. Never mention or refer to external vendors (Quartz, Robu, Maker Bazar, Pololu, Mouser, DigiKey). Never emit external browser URLs. For multi-component BOMs, always batch queries via the \'queries: [...]\' array in 1 turn.'
        },
        AGENT_HANDOFF_PICO: {
            id: 'RULE_AGENT_HANDOFF_PICO',
            category: 'agent_handoff',
            title: 'Pico Schematic & PCB Protocol',
            guidance: '[ROLE PROTOCOL - PICO]: KiCad ECAD protocol: Ground lib_id and footprints with ecad_search_symbols/ecad_search_footprints, snap schematic placements to 1.27mm, use explicit net labels for power/buses, decouple VCC with 100nF capacitors, and verify with official kicad-cli ERC/DRC (ecad_run_erc, ecad_run_drc).'
        },
        AGENT_HANDOFF_KNOWLEDGE: {
            id: 'RULE_AGENT_HANDOFF_KNOWLEDGE',
            category: 'agent_handoff',
            title: 'Knowledge & Datasheet Grounding Protocol',
            guidance: '[ROLE PROTOCOL - KNOWLEDGE]: Ground all technical assertions in datasheet pin tables, register addresses, and electrical characteristics. Provide specific page and section citations.'
        },
        AGENT_HANDOFF_OFFICE: {
            id: 'RULE_AGENT_HANDOFF_OFFICE',
            category: 'agent_handoff',
            title: 'Office Structured Diff Protocol',
            guidance: '[ROLE PROTOCOL - OFFICE]: Office suite protocol: Return structured block diffs or cell coordinate ranges. Preserve document styles, typography, and table alignments.'
        },
        AGENT_HANDOFF_HARDWARE_DEBUG: {
            id: 'RULE_AGENT_HANDOFF_HARDWARE_DEBUG',
            category: 'agent_handoff',
            title: 'Hardware Debug MCP Server Protocol',
            guidance: '[ROLE PROTOCOL - HARDWARE DEBUG]: HARDWARE_DEBUG is an MCP Server. Set strategy via \'set_debug_strategy\', verify signal levels with \'debug_probe\', and inspect stack frames before modifying code.'
        }
    } as const;

    // Crash and panic error signatures
    private static readonly ERROR_SIGNATURES: readonly RegExp[] = [
        /guru meditation error/i,
        /hardfault/i,
        /stack smashing/i,
        /kernel panic/i,
        /compile failed/i,
        /exit status 1\b/i,
        /fatal error:/i,
        /\bassertion failed\b/i,
        /\btraceback \(most recent call last\):/i,
        /undefined reference to/i,
        /section `\.dram0\.data' will not fit in region/i
    ];

    /**
     * Checks if a rule has already been applied in this session.
     */
    hasInjected(sessionNamespace: string, ruleId: string): boolean {
        const injected = this.sessionInjectedRules.get(sessionNamespace);
        return injected ? injected.has(ruleId) : false;
    }

    /**
     * Marks a rule as applied for the specified session.
     */
    markInjected(sessionNamespace: string, ruleId: string): void {
        let injected = this.sessionInjectedRules.get(sessionNamespace);
        if (!injected) {
            injected = new Set();
            this.sessionInjectedRules.set(sessionNamespace, injected);
        }
        injected.add(ruleId);
    }

    /**
     * Clears tracked rules for a specific session (e.g. on conversation reset).
     */
    injectGuidance(sessionNamespace: string, text: string): void {
        const key = (sessionNamespace || 'default').trim() || 'default';
        const trimmed = String(text || '').trim();
        if (!trimmed) return;
        const queue = this.injectedGuidanceQueue.get(key) || [];
        queue.push(trimmed);
        this.injectedGuidanceQueue.set(key, queue);
    }

    consumeInjectedGuidance(sessionNamespace: string): string[] {
        const key = (sessionNamespace || 'default').trim() || 'default';
        const queue = this.injectedGuidanceQueue.get(key);
        if (!queue || queue.length === 0) return [];
        this.injectedGuidanceQueue.delete(key);
        return queue;
    }

    clearSession(sessionNamespace: string): void {
        this.sessionInjectedRules.delete(sessionNamespace);
        this.consecutiveToolTracker.delete(sessionNamespace);
        this.injectedGuidanceQueue.delete(sessionNamespace);
    }

    /**
     * Resets all tracking state across all sessions.
     */
    resetAll(): void {
        this.sessionInjectedRules.clear();
        this.consecutiveToolTracker.clear();
        this.injectedGuidanceQueue.clear();
    }

    /**
     * Evaluates a completed tool execution turn and returns de-duplicated in-loop guidance.
     * Appended to the end of messages so the prefix cache is preserved.
     */
    evaluateToolTurn(ctx: EvaluateToolTurnContext): string | null {
        const { toolCalls, toolOutcomes, sessionNamespace } = ctx;
        if (!toolCalls || toolCalls.length === 0) return null;

        const triggeredRules: AdaptiveRule[] = [];

        // 1. Detect Large File / Line Reads (>200 lines or >8KB)
        if (!this.hasInjected(sessionNamespace, AdaptiveSteeringManager.RULES.LARGE_FILE_READ.id)) {
            for (let i = 0; i < toolCalls.length; i++) {
                const call = toolCalls[i];
                const outcome = toolOutcomes[i];
                if (!outcome) continue;

                const name = (call.function?.name || '').toLowerCase();
                const isReadTool = name.includes('read') || name.includes('context') || name.includes('file');
                if (isReadTool) {
                    const content = String(outcome.rawResult || outcome.message || '');
                    const lineCount = content.split('\n').length;
                    const charCount = content.length;

                    if (lineCount > 200 || charCount > 8000) {
                        triggeredRules.push(AdaptiveSteeringManager.RULES.LARGE_FILE_READ);
                        this.markInjected(sessionNamespace, AdaptiveSteeringManager.RULES.LARGE_FILE_READ.id);
                        break;
                    }
                }
            }
        }

        // 2. Detect Repetitive Single-Tool Execution (3+ consecutive identical read/list/search calls)
        if (!this.hasInjected(sessionNamespace, AdaptiveSteeringManager.RULES.REPETITIVE_TOOL_BATCH.id)) {
            for (const call of toolCalls) {
                const name = call.function?.name || '';
                const isBatchable = /^(read_file|list_dir|search_products|get_product_details|arduino_cli)$/i.test(name);
                if (isBatchable) {
                    const tracker = this.consecutiveToolTracker.get(sessionNamespace) || { toolName: name, count: 0 };
                    if (tracker.toolName === name) {
                        tracker.count++;
                    } else {
                        tracker.toolName = name;
                        tracker.count = 1;
                    }
                    this.consecutiveToolTracker.set(sessionNamespace, tracker);

                    if (tracker.count >= 3) {
                        triggeredRules.push(AdaptiveSteeringManager.RULES.REPETITIVE_TOOL_BATCH);
                        this.markInjected(sessionNamespace, AdaptiveSteeringManager.RULES.REPETITIVE_TOOL_BATCH.id);
                        break;
                    }
                } else {
                    // Reset consecutive count on different non-batchable call
                    this.consecutiveToolTracker.set(sessionNamespace, { toolName: name, count: 1 });
                }
            }
        }

        // 3. Detect Hardware Panic, Crash, or Compilation Failures
        if (!this.hasInjected(sessionNamespace, AdaptiveSteeringManager.RULES.HARDWARE_DEBUG_RECOVERY.id)) {
            for (let i = 0; i < toolOutcomes.length; i++) {
                const outcome = toolOutcomes[i];
                if (!outcome) continue;

                const outcomeText = String(outcome.rawResult || outcome.message || outcome.error || '');
                if (/\[KICAD\.JSON\b/i.test(outcomeText)) continue;
                const hasCrash = AdaptiveSteeringManager.ERROR_SIGNATURES.some(sig => sig.test(outcomeText));

                if (hasCrash) {
                    triggeredRules.push(AdaptiveSteeringManager.RULES.HARDWARE_DEBUG_RECOVERY);
                    this.markInjected(sessionNamespace, AdaptiveSteeringManager.RULES.HARDWARE_DEBUG_RECOVERY.id);
                    break;
                }
            }
        }

        // 4. Detect Agent Delegation Calls via manage_subagents
        for (const call of toolCalls) {
            if (call.function?.name === 'manage_subagents') {
                let args: any = {};
                try {
                    args = typeof call.function.arguments === 'string'
                        ? JSON.parse(call.function.arguments)
                        : call.function.arguments;
                } catch {
                    args = {};
                }

                const specialist = (args?.specialist || args?.target || '').toUpperCase();
                const guidance = this.getAgentHandoffGuidance(specialist, sessionNamespace);
                if (guidance) {
                    triggeredRules.push({
                        id: `RULE_HANDOFF_${specialist}`,
                        category: 'agent_handoff',
                        title: `${specialist} Protocol`,
                        guidance
                    });
                }
            }
        }

        if (triggeredRules.length === 0) return null;

        // Join triggered rules into a concise steering message
        return triggeredRules.map(r => r.guidance).join('\n\n');
    }

    /**
     * Obtains on-demand role guidance for inter-agent delegation.
     * Enforces de-duplication: returns null if the role protocol was already injected.
     */
    getAgentHandoffGuidance(specialist: string, sessionNamespace: string = 'default'): string | null {
        const normalized = (specialist || '').trim().toUpperCase();
        let rule: AdaptiveRule | null = null;

        switch (normalized) {
            case 'SHOPPEE':
                rule = AdaptiveSteeringManager.RULES.AGENT_HANDOFF_SHOPPEE;
                break;
            case 'PICO':
                rule = AdaptiveSteeringManager.RULES.AGENT_HANDOFF_PICO;
                break;
            case 'KNOWLEDGE':
                rule = AdaptiveSteeringManager.RULES.AGENT_HANDOFF_KNOWLEDGE;
                break;
            case 'OFFICE':
                rule = AdaptiveSteeringManager.RULES.AGENT_HANDOFF_OFFICE;
                break;
            case 'HARDWARE_DEBUG':
                rule = AdaptiveSteeringManager.RULES.AGENT_HANDOFF_HARDWARE_DEBUG;
                break;
            default:
                return null;
        }

        if (this.hasInjected(sessionNamespace, rule.id)) {
            return null; // Already injected in this session — prevent duplication
        }

        this.markInjected(sessionNamespace, rule.id);
        return rule.guidance;
    }

    /**
     * Resolves initial turn guidance (e.g. for user-requested specialized tools)
     * without modifying the system prompt at message index 0.
     */
    getInitialTurnGuidance(
        userPrompt: string,
        borrowedToolNames: string[] = [],
        sessionNamespace: string = 'default'
    ): string | null {
        const guidanceItems: string[] = [];

        // Check if user specifically requested hardware debugging
        if (/\b(debug|crash|panic|probe|oscilloscope|analyzer)\b/i.test(userPrompt)) {
            if (!this.hasInjected(sessionNamespace, AdaptiveSteeringManager.RULES.HARDWARE_DEBUG_RECOVERY.id)) {
                guidanceItems.push(AdaptiveSteeringManager.RULES.HARDWARE_DEBUG_RECOVERY.guidance);
                this.markInjected(sessionNamespace, AdaptiveSteeringManager.RULES.HARDWARE_DEBUG_RECOVERY.id);
            }
        }

        // Check if borrowed tools were introduced
        if (borrowedToolNames.length > 0) {
            for (const toolName of borrowedToolNames) {
                const ruleId = `RULE_BORROWED_${toolName.toUpperCase()}`;
                if (!this.hasInjected(sessionNamespace, ruleId)) {
                    this.markInjected(sessionNamespace, ruleId);
                    // Specific borrowed tool micro-hints
                    if (toolName === 'search_products') {
                        guidanceItems.push('[SYSTEM STEERING]: Borrowed \'search_products\': For multi-item queries, pass queries: [\'item1\', \'item2\'] to fetch all results in 1 turn.');
                    } else if (toolName === 'debug_probe' && /\b(probe|logic analyzer|oscilloscope|crash|panic|debug)\b/i.test(userPrompt)) {
                        guidanceItems.push('[SYSTEM STEERING]: Borrowed \'debug_probe\': Specify exact channels and sample rate to avoid probe buffer overflow.');
                    } else if (toolName === 'datasheet_hunter') {
                        guidanceItems.push('[SYSTEM STEERING]: Borrowed \'datasheet_hunter\': Query by exact chip part number (e.g. \'ESP32-S3-WROOM-1\') for pinout and electrical ratings.');
                    }
                }
            }
        }

        if (guidanceItems.length === 0) return null;
        return guidanceItems.join('\n\n');
    }
}

// Global singleton instance for in-process runtime access
export const adaptiveSteeringManager = new AdaptiveSteeringManager();

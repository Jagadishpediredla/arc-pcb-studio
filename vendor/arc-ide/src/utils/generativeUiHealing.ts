/**
 * generativeUiHealing.ts — Error Detection, Deduplication & Self-Healing Dispatch Pipeline
 *
 * Provides lifecycle-aware routing, signature-based deduplication, and safe fallback handling
 * for Generative UI blocks (<arc-ui>, <chart>, <viz>, <mermaid>).
 *
 * Rules:
 * 1. If Agent is active/streaming (isLoading === true):
 *    Dispatch error diagnostics into active steering / comment queue (onAddToQueue)
 *    so the agent autonomously corrects the error on its next turn without interrupting user.
 * 2. If Agent has already finished response (isLoading === false / idle):
 *    Populate diagnostic prompt into chat input box for user review WITHOUT auto-sending,
 *    strictly eliminating race conditions and infinite auto-heal loops.
 * 3. Loop Prevention:
 *    Maintain signature cache with max 1 automatic attempt per failure signature.
 */

export interface AutoHealRenderDetail {
    error: string;
    rawSnippet: string;
    type: string;
    blockId?: string;
    manual?: boolean;
    signature?: string;
}

export interface RoutingOptions {
    isLoading: boolean;
    onAddToQueue?: (text: string) => void | Promise<void>;
    onPrefillInput?: (text: string) => void;
    maxAttempts?: number;
}

export interface RoutingResult {
    routedTo: 'queue' | 'chat-input' | 'skipped';
    prompt: string;
    signature: string;
    attempt: number;
}

/**
 * Fast deterministic 32-bit string hashing
 */
export function simpleHash(str: string): string {
    let hash = 0;
    for (let i = 0; i < str.length; i++) {
        const char = str.charCodeAt(i);
        hash = ((hash << 5) - hash) + char;
        hash |= 0; // Convert to 32bit integer
    }
    return Math.abs(hash).toString(36);
}

/**
 * Generate a deterministic signature for a given UI block failure.
 * Combines normalized block type, error message summary, and snippet hash.
 */
export function generateErrorSignature(type: string, rawSnippet: string, error: string): string {
    const cleanType = (type || 'unknown').toLowerCase().trim();
    const cleanErr = (error || '').trim().slice(0, 120);
    const trimmedSnippet = (rawSnippet || '').trim();
    const snippetSample = trimmedSnippet.length > 250
        ? trimmedSnippet.slice(0, 150) + '...' + trimmedSnippet.slice(-50)
        : trimmedSnippet;

    return `${cleanType}::${cleanErr}::${simpleHash(snippetSample)}`;
}

/**
 * In-memory Registry tracking auto-heal attempts per error signature
 * to enforce hard limits and prevent runaway infinite loops.
 */
export class GenerativeUiHealingRegistry {
    private attempts = new Map<string, number>();
    private maxAttempts = 1;

    constructor(defaultMaxAttempts: number = 1) {
        this.maxAttempts = defaultMaxAttempts;
    }

    public canAutoHeal(signature: string, max: number = this.maxAttempts): boolean {
        const count = this.attempts.get(signature) || 0;
        return count < max;
    }

    public recordAttempt(signature: string): number {
        const count = (this.attempts.get(signature) || 0) + 1;
        this.attempts.set(signature, count);
        return count;
    }

    public getAttemptCount(signature: string): number {
        return this.attempts.get(signature) || 0;
    }

    public resetSignature(signature: string): void {
        this.attempts.delete(signature);
    }

    public clearAll(): void {
        this.attempts.clear();
    }
}

/** Global singleton instance */
export const healingRegistry = new GenerativeUiHealingRegistry(1);

/**
 * Build steering prompt for actively streaming/working agent.
 * Instructs agent to diagnose and output the corrected block without repeating conversational boilerplate.
 */
export function formatSteeringAutoHealPrompt(detail: { error: string; rawSnippet: string; type: string }): string {
    const preview = detail.rawSnippet ? detail.rawSnippet.trim().slice(0, 450) : '';
    return `[UI Render Auto-Heal - Steering Instruction]
The ${detail.type || 'generative UI'} block generated in the current response failed to render.
Error: ${detail.error}
${preview ? `Failed specification snippet:\n\`\`\`\n${preview}\n\`\`\`\n` : ''}Please self-heal immediately: diagnose the syntax or schema error, and output ONLY the corrected specification block so it renders cleanly.`;
}

/**
 * Build diagnostic prompt for prefilling chat input area when agent is idle.
 * Formatted for user review before sending.
 */
export function formatDiagnosticInputPrompt(detail: { error: string; rawSnippet: string; type: string }): string {
    const preview = detail.rawSnippet ? detail.rawSnippet.trim().slice(0, 450) : '';
    return `[UI Render Fix Required]
The ${detail.type || 'generative UI'} block in the previous message failed to render.
Error: ${detail.error}
${preview ? `Failed specification snippet:\n\`\`\`\n${preview}\n\`\`\`\n` : ''}Please diagnose the error and provide the corrected specification block.`;
}

/**
 * Pure conditional routing function based on agent lifecycle.
 * Handles deduplication, prompt building, and dispatching.
 */
export function routeAutoHealEvent(
    detail: AutoHealRenderDetail,
    options: RoutingOptions
): RoutingResult {
    const { isLoading, onAddToQueue, onPrefillInput, maxAttempts = 1 } = options;
    const signature = detail.signature || generateErrorSignature(detail.type, detail.rawSnippet, detail.error);

    // If automatic (not user-clicked), check max attempts limit
    if (!detail.manual && !healingRegistry.canAutoHeal(signature, maxAttempts)) {
        return {
            routedTo: 'skipped',
            prompt: '',
            signature,
            attempt: healingRegistry.getAttemptCount(signature),
        };
    }

    const currentAttempt = detail.manual
        ? healingRegistry.getAttemptCount(signature)
        : healingRegistry.recordAttempt(signature);

    if (isLoading) {
        // Active agent: dispatch into steering / comment queue
        const prompt = formatSteeringAutoHealPrompt(detail);
        if (onAddToQueue) {
            onAddToQueue(prompt);
        }
        return {
            routedTo: 'queue',
            prompt,
            signature,
            attempt: currentAttempt,
        };
    } else {
        // Idle agent: populate chat input area for user review (DO NOT auto-send)
        const prompt = formatDiagnosticInputPrompt(detail);
        if (onPrefillInput) {
            onPrefillInput(prompt);
        }
        return {
            routedTo: 'chat-input',
            prompt,
            signature,
            attempt: currentAttempt,
        };
    }
}

/**
 * Global CustomEvent dispatcher for arc-auto-heal-render
 */
export function dispatchAutoHealRender(detail: AutoHealRenderDetail): void {
    if (typeof window === 'undefined') return;
    const lower = String(detail.error || '').toLowerCase();
    if (
        lower.includes('resizeobserver') ||
        lower.includes('undelivered') ||
        lower.includes('loop limit exceeded') ||
        lower.includes('plugins') ||
        lower.includes('__tauri_internals__') ||
        lower.includes('mcp-bridge')
    ) {
        return;
    }
    const signature = detail.signature || generateErrorSignature(detail.type, detail.rawSnippet, detail.error);
    window.dispatchEvent(new CustomEvent('arc-auto-heal-render', {
        detail: {
            ...detail,
            signature,
        }
    }));
}

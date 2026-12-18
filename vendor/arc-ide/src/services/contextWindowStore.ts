import { estimateTokens } from './tokenUsageStore'; // Using the standard 4-chars = 1 token estimator

/**
 * Context Window Store
 * 
 * NOTE: This is strictly for visualizing the short-term memory capacity of the LLM.
 * This is NOT for billing or quota tracking (that is handled by tokenUsageStore.ts).
 */

export interface ContextWindowData {
    // Current usage breakdown
    systemTokens: number;
    toolTokens: number;
    historyTokens: number;
    memoryTokens: number; // For RAG/Artifacts injected
    
    // Limits
    maxTokens: number;     // e.g. 200,000
    
    // Computed total
    totalTokens: number;   // Automatically calculated
}

// Initial estimation based on the current Go backend (ArcAgent) sizing.
// We approximate the base system prompt and tool definitions to ~5,000 tokens total.
const INITIAL_SYSTEM_ESTIMATE = 1500;
const INITIAL_TOOLS_ESTIMATE = 3500;
const DEFAULT_MAX_TOKENS = 200000; // 200k limit as requested (Flash handles up to 1M+)

// We start with baseline approximations, but the UI will update these dynamically.
let currentContextData: ContextWindowData = {
    systemTokens: INITIAL_SYSTEM_ESTIMATE,
    toolTokens: INITIAL_TOOLS_ESTIMATE,
    historyTokens: 0,
    memoryTokens: 0,
    maxTokens: DEFAULT_MAX_TOKENS,
    get totalTokens() {
        return this.systemTokens + this.toolTokens + this.historyTokens + this.memoryTokens;
    }
};

// Track whether we have received at least one real data point from the backend.
let hasRealData = false;
let hasPreciseTools = false;

const listeners = new Set<(data: ContextWindowData) => void>();

function notifyListeners() {
    listeners.forEach(cb => cb({ ...currentContextData }));
}

/**
 * Replace the history token weight based on the exact characters of the current MimirChat array.
 * We pass the raw concatenated string of the chat to dynamically size it.
 */
export function updateHistoryContext(chatHistoryString: string) {
    const estimated = estimateTokens(chatHistoryString);
    if (currentContextData.historyTokens !== estimated) {
        currentContextData.historyTokens = estimated;
        hasRealData = true;
        notifyListeners();
    }
}

/**
 * Replace the memory token weight based on injected task.md or implementation_plan.md blocks
 */
export function updateMemoryContext(memoryString: string) {
    const estimated = estimateTokens(memoryString);
    if (currentContextData.memoryTokens !== estimated) {
        currentContextData.memoryTokens = estimated;
        notifyListeners();
    }
}

/**
 * Dynamically estimate tool definition tokens based on the current available tools in the mode.
 */
export function updateToolContext(toolDefinitionsString: string) {
    if (hasPreciseTools) {
        return;
    }
    const estimated = estimateTokens(toolDefinitionsString);
    if (currentContextData.toolTokens !== estimated) {
        currentContextData.toolTokens = estimated;
        hasRealData = true;
        notifyListeners();
    }
}

export function resetPreciseTools() {
    hasPreciseTools = false;
}

export function setToolContextTokens(tokens: number, isPrecise = true) {
    if (currentContextData.toolTokens !== tokens || hasPreciseTools !== isPrecise) {
        currentContextData.toolTokens = tokens;
        hasPreciseTools = isPrecise;
        hasRealData = true;
        notifyListeners();
    }
}

/**
 * Set the estimated system core prompt size.
 */
export function setSystemContextTokens(tokens: number) {
    if (currentContextData.systemTokens !== tokens) {
        currentContextData.systemTokens = tokens;
        hasRealData = true;
        notifyListeners();
    }
}

/**
 * When the ADK responds, it provides exact UsageMetadata. 
 * We can optionally reconcile the total sizes here to keep the bar hyper-accurate.
 */
export function reconcileWithAPI(metadata?: any) {
    if (!metadata) return;
    
    let updated = false;
    if (typeof metadata.cw_sys_tokens === 'number') {
        currentContextData.systemTokens = metadata.cw_sys_tokens;
        updated = true;
    }
    if (typeof metadata.cw_tool_tokens === 'number') {
        currentContextData.toolTokens = metadata.cw_tool_tokens;
        updated = true;
    }
    if (typeof metadata.cw_history_tokens === 'number') {
        currentContextData.historyTokens = metadata.cw_history_tokens;
        updated = true;
    }
    if (typeof metadata.cw_memory_tokens === 'number') {
        currentContextData.memoryTokens = metadata.cw_memory_tokens;
        updated = true;
    }

    // Direct extraction from OpenRouter / Gemini / Unified Engine usage metadata
    const promptTokens = metadata.prompt_tokens ?? metadata.promptTokenCount ?? (((metadata.normal_input ?? 0) + (metadata.cached_input ?? 0)) > 0 ? ((metadata.normal_input ?? 0) + (metadata.cached_input ?? 0)) : undefined);
    if (typeof promptTokens === 'number' && promptTokens > 0) {
        const baseFixed = currentContextData.systemTokens + currentContextData.toolTokens;
        currentContextData.historyTokens = Math.max(0, promptTokens - baseFixed);
        updated = true;
    }

    const maxLimit = metadata.max_tokens ?? metadata.maxTokens;
    if (typeof maxLimit === 'number' && maxLimit > 0) {
        currentContextData.maxTokens = maxLimit;
        updated = true;
    }
    
    if (updated) {
        hasRealData = true;
        notifyListeners();
    }
}

/**
 * Subscribe to real-time context window changes (for UI React components)
 */
export function subscribeToContextWindow(callback: (data: ContextWindowData) => void): () => void {
    listeners.add(callback);
    callback({ ...currentContextData });
    return () => listeners.delete(callback);
}

export function getCurrentContextData(): ContextWindowData {
    return { ...currentContextData };
}

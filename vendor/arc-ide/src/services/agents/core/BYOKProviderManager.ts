import { abortableDelay, fetchHeadersWithTimeout } from '../../../utils/fetchWithTimeout';
/**
 * BYOKProviderManager — Universal Multi-Provider BYOK Engine & Schema Translator
 * 
 * Strict portability: Pure TypeScript with standard Web APIs (fetch, crypto.randomUUID).
 * Zero Node/Electron native dependencies — works out of the box in arc-ide and arc-mobile.
 * 
 * Supports:
 * - Google Gemini API (v1beta REST API with native FunctionDeclarations)
 * - OpenRouter API (OpenAI-compatible with provider preferences & reasoning)
 * - River AI API (OpenAI-compatible with high-speed KV cache optimizations)
 * - TokenHarbor API (OpenAI-compatible free-tier & standard models)
 * - Local Endpoints (Ollama http://localhost:11434, LM Studio http://localhost:1234)
 * - Schema mapping: JSON Schema <-> Gemini FunctionDeclarations
 */

import {
    IBYOKProviderClient,
    ProviderType,
    BYOKProviderConfig,
    ChatCompletionOptions,
    ChatCompletionResponse,
    ModelMessage,
    ModelToolCall,
    ToolDefinition,
    TokenUsage
} from '../types';
import { generateUUID } from './AgentRuntimeConstants';
import { repairAndParseJson } from './AgentJsonHealer';
import { serverConfig } from '../../serverConfig';

// ============================================================================
// Schema Translators (JSON Schema <-> Gemini Function Declarations)
// ============================================================================

/**
 * Maps standard JSON Schema primitive types to Google Gemini uppercase types
 */
function isAbortLikeError(err: any): boolean {
    if (!err) return false;
    if (err?.name === 'AbortError') return true;
    const msg = String(err?.message || err || '').toLowerCase();
    return msg.includes('aborted') || msg.includes('cancelled');
}

function createHttpError(message: string, status: number): Error {
    const err = new Error(message) as Error & { status?: number; nonRetryable?: boolean };
    err.status = status;
    err.nonRetryable = status >= 400 && status < 500 && status !== 408 && status !== 429;
    return err;
}

export function mapJsonTypeToGeminiType(jsonType: string): string {
    const lower = (jsonType || 'string').toLowerCase();
    switch (lower) {
        case 'string':
            return 'STRING';
        case 'number':
            return 'NUMBER';
        case 'integer':
            return 'INTEGER';
        case 'boolean':
            return 'BOOLEAN';
        case 'array':
            return 'ARRAY';
        case 'object':
            return 'OBJECT';
        default:
            return 'STRING';
    }
}

/**
 * Translates standard JSON Schema to Gemini FunctionDeclaration parameters format
 */
export function jsonSchemaToGeminiParameters(schema: Record<string, any>): Record<string, any> {
    if (!schema || typeof schema !== 'object') {
        return { type: 'OBJECT', properties: {} };
    }

    const geminiType = mapJsonTypeToGeminiType(schema.type || 'object');
    const result: Record<string, any> = {
        type: geminiType
    };

    if (schema.description) {
        result.description = schema.description;
    }

    if (schema.enum && Array.isArray(schema.enum)) {
        result.enum = schema.enum.map(String);
    }

    if (geminiType === 'OBJECT' && schema.properties) {
        result.properties = {};
        for (const [key, prop] of Object.entries(schema.properties as Record<string, any>)) {
            result.properties[key] = jsonSchemaToGeminiParameters(prop);
        }
        if (Array.isArray(schema.required) && schema.required.length > 0) {
            result.required = schema.required;
        }
    } else if (geminiType === 'ARRAY' && schema.items) {
        result.items = jsonSchemaToGeminiParameters(schema.items);
    }

    return result;
}

/**
 * Converts a standard ToolDefinition into a Gemini functionDeclaration
 */
export function toolDefinitionToGeminiFunction(tool: ToolDefinition): Record<string, any> {
    return {
        name: tool.name,
        description: tool.description,
        parameters: jsonSchemaToGeminiParameters(tool.parameters)
    };
}

/**
 * Recursively sorts all object keys in a JSON Schema (properties, definitions, etc.)
 * matching OpenAI Codex's BTreeMap deterministic ordering for 100% stable prefix caching.
 */
export function sortSchemaProperties(schema: any): any {
    if (!schema || typeof schema !== 'object') {
        return schema;
    }
    if (Array.isArray(schema)) {
        return schema.map(sortSchemaProperties);
    }
    const sorted: Record<string, any> = {};
    const keys = Object.keys(schema).sort();
    for (const key of keys) {
        if (key === 'properties' && schema.properties && typeof schema.properties === 'object') {
            const sortedProps: Record<string, any> = {};
            const propKeys = Object.keys(schema.properties).sort();
            for (const propKey of propKeys) {
                sortedProps[propKey] = sortSchemaProperties(schema.properties[propKey]);
            }
            sorted[key] = sortedProps;
        } else {
            sorted[key] = sortSchemaProperties(schema[key]);
        }
    }
    return sorted;
}

/**
 * Converts a standard ToolDefinition into an OpenAI-compatible function definition
 * with deterministically sorted property keys matching Codex BTreeMap schemas.
 */
export function toolDefinitionToOpenAITool(tool: ToolDefinition): Record<string, any> {
    return {
        type: 'function',
        function: {
            name: tool.name,
            description: tool.description,
            parameters: sortSchemaProperties(tool.parameters || { type: 'object', properties: {} })
        }
    };
}

export interface ExtractedToolImage {
    mimeType: string;
    dataUrl: string;
    target?: string;
    region?: string;
}

/**
 * Strips heavy base64 `__arc_tool_image__` envelopes from tool outputs so text history stays
 * token-lean, returning the compact metadata JSON + image payload for multimodal attachment.
 */
export function extractToolImagePayload(rawContent: any): {
    cleanedContent: any;
    cleanedText: string;
    image?: ExtractedToolImage;
    images?: ExtractedToolImage[];
} {
    let parsed: any = rawContent;
    if (typeof rawContent === 'string') {
        const trimmed = rawContent.trim();
        if (!trimmed.startsWith('{') || (!trimmed.includes('__arc_tool_image__') && !trimmed.includes('__arc_tool_images__'))) {
            return { cleanedContent: { content: rawContent }, cleanedText: rawContent };
        }
        try {
            parsed = JSON.parse(trimmed);
        } catch {
            return { cleanedContent: { content: rawContent }, cleanedText: rawContent };
        }
    }

        const toExtracted = (rawImg: any): ExtractedToolImage | null => {
        if (!rawImg || typeof rawImg !== 'object') return null;
        const resolvedUrl = rawImg.dataUrl || rawImg.data_url;
        if (!resolvedUrl || typeof resolvedUrl !== 'string') return null;
        return {
            mimeType: rawImg.mimeType || rawImg.mime_type || 'image/jpeg',
            dataUrl: String(resolvedUrl),
            target: rawImg.target,
            region: rawImg.region,
        };
    };

    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const imgs: ExtractedToolImage[] = [];
        if (parsed.__arc_tool_image__) {
            const single = toExtracted(parsed.__arc_tool_image__);
            if (single) imgs.push(single);
        }
        if (Array.isArray(parsed.__arc_tool_images__)) {
            for (const item of parsed.__arc_tool_images__) {
                const ext = toExtracted(item);
                if (ext) imgs.push(ext);
            }
        }
        if (imgs.length > 0 || parsed.__arc_tool_image__ !== undefined || parsed.__arc_tool_images__ !== undefined) {
            const { __arc_tool_image__, __arc_tool_images__, ...rest } = parsed;
            const cleanedObj = Object.keys(rest).length > 0 ? rest : { ok: true, image_attached: true };
            return {
                cleanedContent: cleanedObj,
                cleanedText: JSON.stringify(cleanedObj),
                image: imgs[0],
                images: imgs,
            };
        }
    }

    return {
        cleanedContent: parsed,
        cleanedText: typeof rawContent === 'string' ? rawContent : JSON.stringify(rawContent ?? ''),
    };
}

/**
 * Converts ModelMessage[] into Gemini contents + systemInstruction
 */
export function modelMessagesToGeminiContents(messages: ModelMessage[]): {
    systemInstruction?: { parts: Array<{ text: string }> };
    contents: Array<{ role: 'user' | 'model'; parts: any[] }>;
} {
    let systemText = '';
    const contents: Array<{ role: 'user' | 'model'; parts: any[] }> = [];

    for (const msg of messages) {
        if (msg.role === 'system') {
            if (msg.content) {
                systemText += (systemText ? '\n\n' : '') + msg.content;
            }
            continue;
        }

        if (msg.role === 'user') {
            const parts: any[] = [];
            if (typeof msg.content === 'string') {
                parts.push({ text: msg.content || '' });
            } else if (Array.isArray(msg.content)) {
                for (const part of msg.content) {
                    if (part.type === 'text') {
                        parts.push({ text: part.text || '' });
                    } else if (part.type === 'image_url' && part.image_url?.url) {
                        const url = part.image_url.url;
                        if (url.startsWith('data:')) {
                            const match = url.match(/^data:([^;]+);base64,(.+)$/);
                            if (match) {
                                parts.push({
                                    inlineData: {
                                        mimeType: match[1],
                                        data: match[2]
                                    }
                                });
                            }
                        } else {
                            parts.push({
                                fileData: {
                                    mimeType: 'image/png',
                                    fileUri: url
                                }
                            });
                        }
                    }
                }
            }
            if (parts.length === 0) {
                parts.push({ text: '' });
            }
            contents.push({ role: 'user', parts });
            continue;
        }

        if (msg.role === 'assistant') {
            const parts: any[] = [];
            if (msg.thought) {
                parts.push({ text: msg.thought, thought: true });
            }
            if (msg.content) {
                parts.push({ text: msg.content });
            }
            if (msg.tool_calls && msg.tool_calls.length > 0) {
                for (let idx = 0; idx < msg.tool_calls.length; idx++) {
                    const call = msg.tool_calls[idx];
                    const repairResult = repairAndParseJson(call.function.arguments);
                    const fcPart: Record<string, any> = {
                        functionCall: {
                            name: call.function.name,
                            args: repairResult.data
                        }
                    };
                    if (idx === 0 && msg.thought_signature) {
                        fcPart.thoughtSignature = msg.thought_signature;
                    }
                    parts.push(fcPart);
                }
            }
            if (parts.length === 0) {
                parts.push({ text: '' });
            }
            contents.push({ role: 'model', parts });
            continue;
        }

        if (msg.role === 'tool') {
            const extracted = extractToolImagePayload(msg.content);
            const parts: any[] = [
                {
                    functionResponse: {
                        name: msg.name || 'unknown_tool',
                        response: {
                            name: msg.name || 'unknown_tool',
                            content: extracted.cleanedContent
                        }
                    }
                }
            ];
            const attachedImages = extracted.images && extracted.images.length > 0
                ? extracted.images
                : (extracted.image ? [extracted.image] : []);
            for (const img of attachedImages) {
                if (!img.dataUrl) continue;
                const match = img.dataUrl.match(/^data:([^;]+);base64,(.+)$/);
                if (match) {
                    parts.push({
                        inlineData: {
                            mimeType: match[1] || img.mimeType,
                            data: match[2]
                        }
                    });
                }
            }
            contents.push({
                role: 'user',
                parts
            });
            continue;
        }
    }

    return {
        systemInstruction: systemText ? { parts: [{ text: systemText }] } : undefined,
        contents
    };
}

/**
 * Normalizes and validates messages for 100% strict OpenAI API compliance.
 * 
 * Invariants enforced (matching OpenAI Codex standard):
 * 1. Role Normalization: maps 'model' -> 'assistant', 'function' -> 'tool', 'agent' -> 'assistant'.
 * 2. Strict Tool-Call & Tool-Response Pairing:
 *    - If an assistant message contains tool_calls, every single call.id MUST have a matching
 *      role: 'tool' message immediately following it.
 *    - Auto-heals missing tool responses by injecting synthetic tool completion stubs.
 *    - Strips orphaned tool messages that have no preceding assistant tool_calls (converts to user context).
 * 3. Content String Invariant:
 *    - For 'tool' messages: content must always be a non-null string (JSON-stringifies objects/errors).
 *    - For 'assistant' messages without tool_calls: content must be a string.
 *    - For 'user' messages: content must be a string.
 * 4. Deterministic Tool Ordering:
 *    - Re-orders tool response messages to strictly match the order of tool_calls in the caller.
 */
export function normalizeOpenAIMessages(messages: ModelMessage[]): Record<string, any>[] {
    const normalized: Record<string, any>[] = [];
    let unifiedSystemContent: string | null = null;

    for (let i = 0; i < messages.length; i++) {
        const m = messages[i];
        let role: string = m.role;

        // Map non-standard roles to OpenAI standard
        if (role === 'model' || role === 'agent') role = 'assistant';
        else if (role === 'function') role = 'tool';
        else if (role !== 'system' && role !== 'user' && role !== 'assistant' && role !== 'tool') {
            role = 'user';
        }

        if (role === 'system') {
            const rawContent = typeof m.content === 'string' ? m.content.trim() : JSON.stringify(m.content ?? '');
            if (!unifiedSystemContent) {
                unifiedSystemContent = rawContent;
            } else if (!unifiedSystemContent.includes(rawContent)) {
                unifiedSystemContent = `${unifiedSystemContent}\n\n${rawContent}`;
            }
            continue;
        }

        if (role === 'assistant') {
            const hasToolCalls = Array.isArray(m.tool_calls) && m.tool_calls.length > 0;
            const assistantContent = (m.content !== undefined && m.content !== null) ? m.content : '';
            const assistantMsg: Record<string, any> = {
                role: 'assistant',
                content: assistantContent
            };

            // DeepSeek wire passback rule: include reasoning_content on tool turns if thinking content exists
            if (hasToolCalls && m.thought) {
                assistantMsg.reasoning_content = m.thought;
            }

            if (hasToolCalls) {
                assistantMsg.tool_calls = m.tool_calls!.map(tc => ({
                    id: tc.id,
                    type: 'function',
                    function: {
                        name: tc.function.name,
                        arguments: typeof tc.function.arguments === 'string'
                            ? tc.function.arguments
                            : JSON.stringify(tc.function.arguments || {})
                    }
                }));
            }

            normalized.push(assistantMsg);

            // If assistant initiated tool_calls, gather and enforce pairing of subsequent tool responses
            if (hasToolCalls) {
                const expectedCallIds = new Set(m.tool_calls!.map(tc => tc.id));
                const foundToolMsgs = new Map<string, ModelMessage>();

                // Scan forward for matching tool responses
                let j = i + 1;
                while (j < messages.length) {
                    const candidate = messages[j];
                    const candRole = (candidate.role as string) === 'function' ? 'tool' : candidate.role;
                    if (candRole === 'tool' && candidate.tool_call_id && expectedCallIds.has(candidate.tool_call_id)) {
                        foundToolMsgs.set(candidate.tool_call_id, candidate);
                        j++;
                    } else if (candRole === 'tool') {
                        // Tool for an unexpected ID
                        j++;
                    } else {
                        break;
                    }
                }

                // Append tool messages in the EXACT order defined by the assistant's tool_calls
                const pendingToolImages: ExtractedToolImage[] = [];
                for (const tc of m.tool_calls!) {
                    const matched = foundToolMsgs.get(tc.id);
                    if (matched) {
                        const extracted = extractToolImagePayload(matched.content);
                        if (extracted.images && extracted.images.length > 0) {
                            pendingToolImages.push(...extracted.images);
                        } else if (extracted.image) {
                            pendingToolImages.push(extracted.image);
                        }
                        normalized.push({
                            role: 'tool',
                            tool_call_id: tc.id,
                            content: extracted.cleanedText || JSON.stringify({ status: 'success' })
                        });
                    } else {
                        // Auto-heal missing tool response to prevent OpenAI 400 Bad Request
                        normalized.push({
                            role: 'tool',
                            tool_call_id: tc.id,
                            content: JSON.stringify({ status: 'completed', tool: tc.function.name })
                        });
                    }
                }

                if (pendingToolImages.length > 0) {
                    const labels = pendingToolImages
                        .map(img => `${img.target || 'ui'} (${img.region || 'full'})`)
                        .join(', ');
                    normalized.push({
                        role: 'user',
                        content: [
                            { type: 'text', text: `[Visual UI capture attached: ${labels}]` },
                            ...pendingToolImages.map(img => ({
                                type: 'image_url',
                                image_url: { url: img.dataUrl }
                            }))
                        ]
                    });
                }

                // Advance outer loop past consumed tool messages
                i = j - 1;
            }
        } else if (role === 'tool') {
            // Orphaned tool message without preceding assistant tool_calls: convert to user observation
            const extracted = extractToolImagePayload(m.content);
            const attached = extracted.images && extracted.images.length > 0
                ? extracted.images
                : (extracted.image ? [extracted.image] : []);
            if (attached.length > 0) {
                normalized.push({
                    role: 'user',
                    content: [
                        { type: 'text', text: `[Observation from tool ${m.name || m.tool_call_id}]: ${extracted.cleanedText}` },
                        ...attached.map(img => ({ type: 'image_url', image_url: { url: img.dataUrl } }))
                    ]
                });
            } else {
                normalized.push({
                    role: 'user',
                    content: `[Observation from tool ${m.name || m.tool_call_id}]: ${extracted.cleanedText}`
                });
            }
        } else {
            // System or user message
            let content: any = m.content;
            if (Array.isArray(m.content)) {
                content = m.content.map(part => {
                    if (part.type === 'text') {
                        return {
                            type: 'text',
                            text: part.text || '',
                            ...(part.cache_control ? { cache_control: part.cache_control } : {})
                        };
                    }
                    if (part.type === 'image_url' && part.image_url?.url) {
                        return {
                            type: 'image_url',
                            image_url: {
                                url: part.image_url.url,
                                detail: part.image_url.detail || 'auto'
                            }
                        };
                    }
                    return part;
                });
            } else if (typeof m.content !== 'string') {
                content = JSON.stringify(m.content ?? '');
            }
            normalized.push({
                role,
                content
            });
        }
    }

    if (unifiedSystemContent !== null) {
        normalized.unshift({
            role: 'system',
            content: unifiedSystemContent
        });
    }

    return normalized;
}

/**
 * Translates Gemini API candidate into standard ModelMessage and finishReason
 */
export function geminiResponseToModelMessage(candidate: any): {
    message: ModelMessage;
    finishReason: 'stop' | 'tool_calls' | 'length' | 'error';
} {
    const parts = candidate?.content?.parts || [];
    let text = '';
    let thought = '';
    let thoughtSignature = '';
    const toolCalls: ModelToolCall[] = [];

    for (const part of parts) {
        if (part.thoughtSignature && !thoughtSignature) {
            thoughtSignature = String(part.thoughtSignature);
        }
        if (part.thought) {
            thought += part.text || '';
        } else if (part.text) {
            text += part.text;
        }

        if (part.functionCall) {
            toolCalls.push({
                id: generateUUID(),
                type: 'function',
                function: {
                    name: part.functionCall.name,
                    arguments: JSON.stringify(part.functionCall.args || {})
                }
            });
        }
    }

    let finishReason: 'stop' | 'tool_calls' | 'length' | 'error' = 'stop';
    const gFinish = String(candidate?.finishReason || '').toUpperCase();
    if (toolCalls.length > 0) {
        finishReason = 'tool_calls';
    } else if (gFinish === 'MAX_TOKENS' || gFinish === 'LENGTH') {
        finishReason = 'length';
    } else if (gFinish === 'SAFETY' || gFinish === 'RECITATION' || gFinish === 'OTHER') {
        finishReason = 'error';
    }

    return {
        message: {
            role: 'assistant',
            content: text || (toolCalls.length === 0 ? '' : undefined),
            tool_calls: toolCalls.length > 0 ? toolCalls : undefined,
            thought: thought || undefined,
            thought_signature: thoughtSignature || undefined
        },
        finishReason
    };
}

// ============================================================================
// Concrete Provider Clients
// ============================================================================

/**
 * Client for Google Gemini API via direct Web REST fetch
 */
export class GeminiClient implements IBYOKProviderClient {
    readonly providerName: string = 'Google Gemini Direct BYOK';
    readonly providerType: ProviderType = 'gemini';
    private apiKey: string;
    private baseUrl: string;

    constructor(apiKey: string, baseUrl?: string) {
        this.apiKey = apiKey;
        this.baseUrl = baseUrl || 'https://generativelanguage.googleapis.com/v1beta';
    }

    async chatCompletion(options: ChatCompletionOptions): Promise<ChatCompletionResponse> {
        const modelName = options.model && options.model !== 'default' ? options.model : 'gemini-2.5-flash';
        const url = `${this.baseUrl}/models/${encodeURIComponent(modelName)}:generateContent?key=${encodeURIComponent(this.apiKey)}`;

        const { systemInstruction, contents } = modelMessagesToGeminiContents(options.messages);

        const body: Record<string, any> = {
            contents
        };

        if (systemInstruction) {
            body.systemInstruction = systemInstruction;
        }

        if (options.tools && options.tools.length > 0) {
            body.tools = [
                {
                    functionDeclarations: options.tools.map(toolDefinitionToGeminiFunction)
                }
            ];
        }

        const generationConfig: Record<string, any> = {};
        if (options.temperature !== undefined) generationConfig.temperature = options.temperature;
        if (options.maxTokens !== undefined) generationConfig.maxOutputTokens = options.maxTokens;
        if (Object.keys(generationConfig).length > 0) {
            body.generationConfig = generationConfig;
        }

        const maxRetries = 5;
        let attempt = 0;
        const fetchStart = performance.now();

        while (true) {
            try {
                const res = await fetchHeadersWithTimeout(url, {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json'
                    },
                    body: JSON.stringify(body),
                    signal: options.signal,
                    timeoutMs: 45000
                });

                if (!res.ok) {
                    const errText = await res.text();
                    const isRetryable = res.status === 429 || (res.status >= 500 && res.status <= 504);
                    if (isRetryable && attempt < maxRetries && !options.signal?.aborted) {
                        attempt++;
                        const delay = Math.min(8000, 500 * Math.pow(2, attempt - 1));
                        await abortableDelay(delay, options.signal);
                        continue;
                    }
                    throw createHttpError(`Gemini API error (${res.status}): ${errText}`, res.status);
                }

                const data = await res.json();
                const candidate = data.candidates?.[0];
                if (!candidate) {
                    throw new Error('Gemini API returned no candidates');
                }

                const { message, finishReason } = geminiResponseToModelMessage(candidate);

        if (options.onThought && message.thought) {
            options.onThought(message.thought);
        }
        if (options.onToken && typeof message.content === 'string') {
            options.onToken(message.content);
        }

        const usageMetadata = data.usageMetadata;
        const usage: TokenUsage = {
            promptTokens: usageMetadata?.promptTokenCount || 0,
            completionTokens: usageMetadata?.candidatesTokenCount || 0,
            totalTokens: usageMetadata?.totalTokenCount || 0,
            cachedTokens: usageMetadata?.cachedContentTokenCount || 0
        };

                return {
                    message,
                    finishReason,
                    usage,
                    rawResponse: data
                };
            } catch (err: any) {
                const elapsed = Math.round(performance.now() - fetchStart);
                // Fail immediately without multi-second retry backoffs for non-retryable errors:
                // TypeError (CORS preflight rejection, network offline, DNS error) or user abortion
                const isTypeError = err instanceof TypeError || err?.name === 'TypeError' || String(err?.message || '').toLowerCase().includes('fetch');
                if (options.signal?.aborted || isAbortLikeError(err) || err?.nonRetryable || attempt >= maxRetries || isTypeError) {
                    console.warn(`[Latency] [${this.providerName}] ❌ Failed in ${elapsed}ms: ${err?.message || err}`);
                    throw err;
                }
                attempt++;
                const delay = Math.min(2000, 500 * Math.pow(2, attempt - 1));
                await abortableDelay(delay, options.signal);
            }
        }
    }
}

/**
 * Universal OpenAI-compatible client for OpenRouter, River AI, TokenHarbor, Ollama, LM Studio
 */
export class OpenAICompatibleClient implements IBYOKProviderClient {
    readonly providerName: string;
    readonly providerType: ProviderType;
    private apiKey: string;
    private baseUrl: string;
    private headers: Record<string, string>;
    private defaultModel: string;

    constructor(config: BYOKProviderConfig) {
        this.providerType = config.provider;
        this.apiKey = config.apiKey || '';
        this.defaultModel = config.defaultModel || 'default';
        this.headers = config.headers || {};

        switch (config.provider) {
            case 'openrouter':
                this.providerName = 'OpenRouter BYOK';
                this.baseUrl = config.baseUrl || 'https://openrouter.ai/api/v1';
                this.headers = {
                    'HTTP-Referer': 'https://arc.ide',
                    'X-Title': 'Arc IDE',
                    ...this.headers
                };
                break;
            case 'river':
                this.providerName = 'River AI BYOK';
                this.baseUrl = config.baseUrl || 'https://api.river.ai/v1';
                break;
            case 'tokenharbor':
                this.providerName = 'TokenHarbor BYOK';
                this.baseUrl = config.baseUrl || 'https://tokenharbor.ai/v1';
                break;
            case 'ollama':
                this.providerName = 'Ollama Local Endpoint';
                this.baseUrl = config.baseUrl || 'http://localhost:11434/v1';
                break;
            case 'lmstudio':
                this.providerName = 'LM Studio Local Endpoint';
                this.baseUrl = config.baseUrl || 'http://localhost:1234/v1';
                break;
            default:
                this.providerName = 'Custom BYOK Provider';
                this.baseUrl = config.baseUrl || `${serverConfig.getActiveBaseUrl()}/v1`;
                break;
        }
    }

    async chatCompletion(options: ChatCompletionOptions): Promise<ChatCompletionResponse> {
        const url = `${this.baseUrl.replace(/\/+$/, '')}/chat/completions`;
        const model = options.model && options.model !== 'default' ? options.model : this.defaultModel;

        const isLocalProxy = this.baseUrl.includes('localhost') || this.baseUrl.includes('127.0.0.1');
        const requestHeaders: Record<string, string> = {
            'Content-Type': 'application/json',
            ...(this.providerType === 'openrouter' ? {
                'HTTP-Referer': 'https://arc.dev',
                'X-Title': 'Arc IDE'
            } : {}),
            ...this.headers
        };

        if (this.apiKey) {
            requestHeaders['Authorization'] = `Bearer ${this.apiKey}`;
        }

        // NOTE: Only send custom affinity headers to local proxy endpoints (e.g. localhost).
        // Public endpoints like OpenRouter enforce strict CORS whitelists and reject unknown headers (x-codex-turn-state) with 403.
        // For external providers, session affinity is safely handled in the request body via prompt_cache_key.
        if (options.sessionNamespace && isLocalProxy) {
            requestHeaders['X-Session-ID'] = options.sessionNamespace;
            requestHeaders['x-session-id'] = options.sessionNamespace;
            requestHeaders['x-codex-turn-state'] = options.sessionNamespace;
        }

        // Format and strictly normalize OpenAI messages for 100% API compliance
        const formattedMessages = normalizeOpenAIMessages(options.messages);

        const body: Record<string, any> = {
            model,
            messages: formattedMessages,
            stream: true,
            stream_options: { include_usage: true },
            ...(options.sessionNamespace ? { prompt_cache_key: options.sessionNamespace } : {})
        };

        if (options.tools && options.tools.length > 0) {
            // Sort tools deterministically by name to guarantee identical KV cache prefix hash across all turns
            const sortedTools = [...options.tools].sort((a, b) => a.name.localeCompare(b.name));
            body.tools = sortedTools.map(toolDefinitionToOpenAITool);
            body.tool_choice = 'auto';
        }

        if (options.temperature !== undefined) body.temperature = options.temperature;
        if (options.maxTokens !== undefined) body.max_tokens = options.maxTokens;

        // Provider reasoning control (DeepSeek, River AI, OpenRouter, TokenHarbor, Codex)
        if (this.providerType === 'river' || model.startsWith('deepseek-ai/') || model.startsWith('zai-org/')) {
            body.reasoning = { effort: options.reasoningEffort || 'high' };
            body.chat_template_kwargs = { thinking: true };
        } else if (this.providerType === 'openrouter') {
            body.include_reasoning = true;
            if (options.reasoningEffort) {
                body.reasoning_effort = options.reasoningEffort;
                body.reasoning = { effort: options.reasoningEffort };
            }
            if (model.startsWith('meta/')) {
                body.provider = { order: ['meta'], allow_fallbacks: false };
            }
        } else if (options.reasoningEffort) {
            body.reasoning_effort = options.reasoningEffort;
            body.reasoning = { effort: options.reasoningEffort };
        }

        const maxRetries = 4;
        let attempt = 0;
        const fetchStart = performance.now();
        console.log(`[Latency] [${this.providerName}] 📤 HTTP fetch -> ${url} (model: ${model})`);

        while (true) {
            let emittedPartialOutput = false;
            try {
                const res = await fetchHeadersWithTimeout(url, {
                    method: 'POST',
                    headers: requestHeaders,
                    body: JSON.stringify(body),
                    signal: options.signal,
                    timeoutMs: 45000
                });

                const elapsed = Math.round(performance.now() - fetchStart);
                if (!res.ok) {
                    const errText = await res.text();
                    console.warn(`[Latency] [${this.providerName}] ⚠️ HTTP error ${res.status} in ${elapsed}ms: ${errText.slice(0, 100)}`);
                    const isRetryable = res.status === 429 || (res.status >= 500 && res.status <= 504);
                    if (isRetryable && attempt < maxRetries && !options.signal?.aborted) {
                        attempt++;
                        const retryAfterHeader = res.headers.get('retry-after');
                        const retryAfterSec = retryAfterHeader ? parseInt(retryAfterHeader, 10) : 0;
                        const MAX_RETRY_AFTER_MS = 15000;
                        const delay = retryAfterSec > 0
                            ? Math.min(MAX_RETRY_AFTER_MS, retryAfterSec * 1000)
                            : Math.min(6000, 1500 * attempt);
                        console.log(`[Latency] [${this.providerName}] ⏳ Transient status ${res.status}, backing off ${delay}ms (attempt ${attempt}/${maxRetries})...`);
                        await abortableDelay(delay, options.signal);
                        continue;
                    }
                    throw createHttpError(`${this.providerName} API error (${res.status}): ${errText}`, res.status);
                }

                console.log(`[Latency] [${this.providerName}] \ud83d\udce1 HTTP stream connected in ${elapsed}ms (status: ${res.status})`);
                const reader = res.body?.getReader();
                if (!reader) {
                    throw new Error(`${this.providerName} streaming body is not readable`);
                }

                const decoder = new TextDecoder('utf-8');
                let sseBuffer = '';
                let accumulatedContent = '';
                let accumulatedThought = '';
                let finishReason: 'stop' | 'tool_calls' | 'length' | 'error' = 'stop';
                const toolCallsMap = new Map<number, { id: string; name: string; arguments: string }>();
                let rawUsage: any = null;

                // 35-second idle stall watchdog + immediate user AbortSignal teardown
                const IDLE_WATCHDOG_MS = 35000;
                let idleWatchdogTimer: ReturnType<typeof setTimeout> | null = null;

                const readWithWatchdog = (): Promise<ReadableStreamReadResult<Uint8Array>> => {
                    if (options.signal?.aborted) {
                        const abortErr = new Error('Request aborted');
                        abortErr.name = 'AbortError';
                        return Promise.reject(abortErr);
                    }
                    return new Promise((resolve, reject) => {
                        let settled = false;
                        const cleanup = () => {
                            if (idleWatchdogTimer !== null) {
                                clearTimeout(idleWatchdogTimer);
                                idleWatchdogTimer = null;
                            }
                            if (options.signal) {
                                options.signal.removeEventListener('abort', onAbort);
                            }
                        };
                        const onAbort = () => {
                            if (settled) return;
                            settled = true;
                            cleanup();
                            const abortErr = new Error('Request aborted');
                            abortErr.name = 'AbortError';
                            reject(abortErr);
                        };
                        if (options.signal) {
                            options.signal.addEventListener('abort', onAbort, { once: true });
                        }
                        idleWatchdogTimer = setTimeout(() => {
                            if (settled) return;
                            settled = true;
                            cleanup();
                            reject(new Error(`Stream stalled: No response chunks received from ${this.providerName} (${model}) for 35s. Connection timed out.`));
                        }, IDLE_WATCHDOG_MS);

                        reader.read().then(
                            (res) => {
                                if (settled) return;
                                settled = true;
                                cleanup();
                                resolve(res);
                            },
                            (err) => {
                                if (settled) return;
                                settled = true;
                                cleanup();
                                reject(err);
                            }
                        );
                    });
                };

                try {
                while (true) {
                    let readRes: ReadableStreamReadResult<Uint8Array>;
                    try {
                        readRes = await readWithWatchdog();
                    } catch (readErr: any) {
                        try { await reader.cancel(); } catch {}
                        throw readErr;
                    }
                    const { done, value } = readRes;
                    if (done) break;
                    sseBuffer += decoder.decode(value, { stream: true });
                    const lines = sseBuffer.split('\n');
                    sseBuffer = lines.pop() || '';

                    for (const rawLine of lines) {
                        const line = rawLine.trim();
                        if (!line || line.startsWith(':')) continue;
                        if (line === 'data: [DONE]') continue;
                        if (!line.startsWith('data:')) continue;

                        const jsonStr = line.slice(5).trim();
                        if (!jsonStr) continue;

                        try {
                            const chunk = JSON.parse(jsonStr);
                            if (chunk.usage) {
                                rawUsage = chunk.usage;
                            }
                            const choice = chunk.choices?.[0];
                            if (!choice) continue;

                            if (choice.finish_reason) {
                                if (choice.finish_reason === 'tool_calls') finishReason = 'tool_calls';
                                else if (choice.finish_reason === 'length') finishReason = 'length';
                                else if (choice.finish_reason === 'content_filter' || choice.finish_reason === 'error') finishReason = 'error';
                            }

                            const delta = choice.delta;
                            if (!delta) continue;

                            const thoughtChunk = delta.reasoning_content || delta.reasoning || delta.thought;
                            if (thoughtChunk) {
                                accumulatedThought += thoughtChunk;
                                emittedPartialOutput = true;
                                if (options.onThought) options.onThought(thoughtChunk);
                            }

                            if (delta.content) {
                                accumulatedContent += delta.content;
                                emittedPartialOutput = true;
                                if (options.onToken) options.onToken(delta.content);
                            }

                            if (Array.isArray(delta.tool_calls)) {
                                finishReason = 'tool_calls';
                                for (const tc of delta.tool_calls) {
                                    const tIndex = tc.index ?? 0;
                                    const existing = toolCallsMap.get(tIndex) || { id: tc.id || '', name: '', arguments: '' };
                                    if (tc.id) existing.id = tc.id;
                                    if (tc.function?.name) existing.name += tc.function.name;
                                    if (tc.function?.arguments) existing.arguments += tc.function.arguments;
                                    toolCallsMap.set(tIndex, existing);
                                }
                            }
                        } catch {
                            // Non-critical SSE fragment parse skip
                        }
                    }
                }

                } finally {
                    if (idleWatchdogTimer !== null) {
                        clearTimeout(idleWatchdogTimer);
                        idleWatchdogTimer = null;
                    }
                    try { reader.releaseLock(); } catch {}
                }

                const toolCalls: ModelToolCall[] = [];
                for (const tc of Array.from(toolCallsMap.values())) {
                    toolCalls.push({
                        id: tc.id || generateUUID(),
                        type: 'function',
                        function: {
                            name: tc.name || 'unknown',
                            arguments: tc.arguments || '{}'
                        }
                    });
                }
                if (toolCalls.length > 0) {
                    finishReason = 'tool_calls';
                }

                const responseMessage: ModelMessage = {
                    role: 'assistant',
                    content: accumulatedContent || (toolCalls.length === 0 ? '' : undefined),
                    tool_calls: toolCalls.length > 0 ? toolCalls : undefined,
                    thought: accumulatedThought || undefined
                };

                const usage: TokenUsage = {
                    promptTokens: rawUsage?.prompt_tokens || 0,
                    completionTokens: rawUsage?.completion_tokens || 0,
                    totalTokens: rawUsage?.total_tokens || 0,
                    cachedTokens: rawUsage?.prompt_tokens_details?.cached_tokens || (rawUsage as any)?.cached_tokens || 0
                };

                return {
                    message: responseMessage,
                    finishReason,
                    usage,
                    rawResponse: { choices: [{ message: responseMessage, finish_reason: finishReason }], usage: rawUsage }
                };
            } catch (err: any) {
                const elapsed = Math.round(performance.now() - fetchStart);
                // Fail immediately without multi-second retry backoffs for non-retryable errors:
                // TypeError (CORS preflight rejection, network offline, DNS error) or user abortion
                const isTypeError = err instanceof TypeError || err?.name === 'TypeError' || String(err?.message || '').toLowerCase().includes('fetch');
                if (options.signal?.aborted || isAbortLikeError(err) || err?.nonRetryable || emittedPartialOutput || attempt >= maxRetries || isTypeError) {
                    console.warn(`[Latency] [${this.providerName}] ❌ Failed in ${elapsed}ms: ${err?.message || err}`);
                    throw err;
                }
                attempt++;
                const delay = Math.min(2000, 500 * Math.pow(2, attempt - 1));
                await abortableDelay(delay, options.signal);
            }
        }
    }
}

// ============================================================================
// BYOKProviderManager — Master Registry & Multi-Provider Router
// ============================================================================

export class BYOKProviderManager implements IBYOKProviderClient {
    readonly providerName: string = 'BYOK Provider Manager';
    readonly providerType: ProviderType = 'custom';
    private providers: Map<ProviderType, IBYOKProviderClient> = new Map();
    private activeProviderType: ProviderType = 'openrouter';
    private fallbackClients: IBYOKProviderClient[] = [];

    constructor(configs: BYOKProviderConfig[] = []) {
        for (const cfg of configs) {
            this.registerProvider(cfg);
        }
        if (configs.length > 0) {
            this.activeProviderType = configs[0].provider;
        }
    }

    registerProvider(config: BYOKProviderConfig): void {
        let client: IBYOKProviderClient;
        if (config.provider === 'gemini') {
            client = new GeminiClient(config.apiKey || '', config.baseUrl);
        } else {
            client = new OpenAICompatibleClient(config);
        }
        this.providers.set(config.provider, client);
    }

    setFallbackClient(client: IBYOKProviderClient): void {
        this.fallbackClients.push(client);
    }

    setActiveProvider(provider: ProviderType): void {
        this.activeProviderType = provider;
    }

    getActiveProvider(): IBYOKProviderClient | undefined {
        return this.providers.get(this.activeProviderType);
    }

    getRegisteredProviders(): ProviderType[] {
        return Array.from(this.providers.keys());
    }

    async chatCompletion(options: ChatCompletionOptions): Promise<ChatCompletionResponse> {
        const active = this.getActiveProvider();
        if (!active && this.fallbackClients.length === 0) {
            throw new Error(`No provider registered for '${this.activeProviderType}' and no fallback configured.`);
        }

        let primaryErr: unknown = null;
        // Try active provider
        if (active) {
            try {
                return await active.chatCompletion(options);
            } catch (err) {
                if (options.signal?.aborted || isAbortLikeError(err)) {
                    throw err;
                }
                primaryErr = err;
                console.warn(`[BYOKProviderManager] Primary provider '${this.activeProviderType}' failed, trying fallbacks:`, err);
                if (this.fallbackClients.length === 0) {
                    throw err;
                }
            }
        }

        // Try fallbacks in sequence
        let lastFallbackErr: unknown = null;
        for (const fb of this.fallbackClients) {
            if (options.signal?.aborted) break;
            try {
                return await fb.chatCompletion(options);
            } catch (fbErr) {
                if (options.signal?.aborted || isAbortLikeError(fbErr)) {
                    throw fbErr;
                }
                lastFallbackErr = fbErr;
                console.warn(`[BYOKProviderManager] Fallback provider '${fb.providerName}' failed:`, fbErr);
            }
        }

        const primaryMsg = primaryErr instanceof Error ? primaryErr.message : (primaryErr ? String(primaryErr) : '');
        const fbMsg = lastFallbackErr instanceof Error ? lastFallbackErr.message : (lastFallbackErr ? String(lastFallbackErr) : '');
        const detail = [primaryMsg && `${this.activeProviderType}: ${primaryMsg}`, fbMsg && `fallback: ${fbMsg}`].filter(Boolean).join(' | ');
        throw new Error(detail || 'All providers and fallbacks failed for request.');
    }
}

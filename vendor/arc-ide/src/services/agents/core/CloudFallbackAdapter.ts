/**
 * CloudFallbackAdapter — Graceful Fallback Proxy to ArcCloud Engine
 * 
 * Strict portability: Pure TypeScript with standard Web APIs (fetch, crypto.randomUUID).
 * Zero Node/Electron native dependencies — ready for immediate use in arc-ide and arc-mobile.
 * 
 * Proxies model inference through ArcCloud's cloud infrastructure when:
 * 1. User has no BYOK keys configured
 * 2. BYOK providers fail or hit rate limits
 * 3. Client prefers cloud token routing / quota management
 */

import {
    IBYOKProviderClient,
    ProviderType,
    ChatCompletionOptions,
    ChatCompletionResponse,
    ModelMessage,
    ModelToolCall,
    TokenUsage
} from '../types';
import { generateUUID } from './AgentRuntimeConstants';
import { toolDefinitionToOpenAITool, extractToolImagePayload, ExtractedToolImage } from './BYOKProviderManager';
import { serverConfig } from '../../serverConfig';

export interface CloudFallbackConfig {
    cloudUrl?: string;
    authToken?: string;
    firebaseIdToken?: string;
    userEmail?: string;
    conversationId?: string;
    defaultModel?: string;
    timeoutMs?: number;
}

import { streamArcServerSSEResponse } from './cloudFallbackSse';

const sessionTokenByConversation = new Map<string, string>();

export class CloudFallbackAdapter implements IBYOKProviderClient {
    readonly providerName: string = 'ArcCloud Fallback Proxy';
    readonly providerType: ProviderType = 'arccloud_fallback';
    private cloudUrl: string;
    private authToken?: string;
    private firebaseIdToken?: string;
    private userEmail?: string;
    private conversationId?: string;
    private sessionToken?: string;
    private defaultModel: string;
    private timeoutMs: number;

    constructor(config: CloudFallbackConfig = {}) {
        this.cloudUrl = config.cloudUrl || serverConfig.getCloudUrl();
        this.authToken = config.authToken;
        this.firebaseIdToken = config.firebaseIdToken;
        this.userEmail = config.userEmail;
        this.conversationId = config.conversationId;
        if (this.conversationId && sessionTokenByConversation.has(this.conversationId)) {
            this.sessionToken = sessionTokenByConversation.get(this.conversationId);
        }
        this.defaultModel = config.defaultModel || 'gemini-2.5-flash';
        this.timeoutMs = config.timeoutMs || 60000;
    }

    setAuthToken(token: string): void {
        this.authToken = token;
    }

    setFirebaseIdToken(token: string): void {
        this.firebaseIdToken = token;
    }

    setUserEmail(email: string): void {
        this.userEmail = email;
    }

    setConversationId(id: string): void {
        if (this.conversationId !== id) {
            this.conversationId = id;
            this.sessionToken = undefined;
        }
    }

    getSessionToken(): string | undefined {
        return this.sessionToken;
    }

    setSessionToken(token?: string): void {
        this.sessionToken = token;
    }

    async chatCompletion(options: ChatCompletionOptions): Promise<ChatCompletionResponse> {
        const isDirectInference = !this.cloudUrl.includes('/v1/chat');
        const targetUrl = isDirectInference 
            ? `${this.cloudUrl.replace(/\/+$/, '')}/v1/inference`
            : this.cloudUrl;
        const model = options.model && options.model !== 'default' ? options.model : this.defaultModel;

        let targetModel = model;
        let targetProvider = '';
        if (targetModel.includes('::')) {
            const [p, ...rest] = targetModel.split('::');
            targetProvider = p;
            targetModel = rest.join('::');
        }

        const headers: Record<string, string> = {
            'Content-Type': 'application/json',
            'X-Client-Platform': typeof window !== 'undefined' ? 'arc-client' : 'arc-mobile',
            'X-Model': targetModel,
            ...(targetProvider ? { 'X-Provider': targetProvider } : {})
        };

        const effectiveSessionNamespace = options.sessionNamespace || this.conversationId || 'arc-ide-session';
        if (!this.sessionToken && sessionTokenByConversation.has(effectiveSessionNamespace)) {
            this.sessionToken = sessionTokenByConversation.get(effectiveSessionNamespace);
        }
        headers['X-Session-ID'] = effectiveSessionNamespace;
        headers['x-session-id'] = effectiveSessionNamespace;
        headers['x-codex-turn-state'] = effectiveSessionNamespace;

        if (this.userEmail) {
            headers['X-User-Email'] = this.userEmail;
        }
        if (this.sessionToken) {
            headers['X-Session-Token'] = this.sessionToken;
        }

        if (this.firebaseIdToken) {
            headers['Authorization'] = `Bearer ${this.firebaseIdToken}`;
            headers['X-Firebase-IdToken'] = this.firebaseIdToken;
        } else if (this.authToken) {
            headers['Authorization'] = `Bearer ${this.authToken}`;
        }

        // Extract system instruction and deterministically place system prompt at messages[0] for 100% KV cache prefix stability
        let systemInstruction = '';
        const nonSystemMessages: any[] = [];
        let pendingToolImages: ExtractedToolImage[] = [];

        const flushPendingToolImages = () => {
            if (pendingToolImages.length === 0) return;
            const labels = pendingToolImages
                .map(img => `${img.target || 'ui'} (${img.region || 'full'})`)
                .join(', ');
            nonSystemMessages.push({
                role: 'user',
                content: [
                    { type: 'text', text: `[Visual UI capture attached: ${labels}]` },
                    ...pendingToolImages.map(img => ({
                        type: 'image_url',
                        image_url: { url: img.dataUrl }
                    }))
                ]
            });
            pendingToolImages = [];
        };

        for (const m of options.messages) {
            const hasMultimodalArray = Array.isArray(m.content) && m.content.some((p: any) => p?.type === 'image_url');
            const textContent = typeof m.content === 'string'
                ? m.content
                : (Array.isArray(m.content) ? m.content.map(p => ('text' in p ? p.text : '')).join('') : null);

            if (m.role === 'system') {
                if (textContent) {
                    systemInstruction = systemInstruction ? `${systemInstruction}\n\n${textContent}` : textContent;
                }
                continue;
            }

            if (m.role === 'tool' || (m.role as string) === 'function') {
                const extracted = extractToolImagePayload(m.content ?? textContent);
                if (extracted.images && extracted.images.length > 0) {
                    pendingToolImages.push(...extracted.images);
                } else if (extracted.image) {
                    pendingToolImages.push(extracted.image);
                }
                nonSystemMessages.push({
                    role: m.role,
                    content: extracted.cleanedText,
                    name: m.name,
                    tool_call_id: m.tool_call_id
                });
                continue;
            }

            flushPendingToolImages();

            const hasToolCalls = Array.isArray(m.tool_calls) && m.tool_calls.length > 0;
            nonSystemMessages.push({
                role: m.role,
                content: hasMultimodalArray ? m.content : textContent,
                name: m.name,
                tool_call_id: m.tool_call_id,
                thought: m.thought,
                thought_signature: m.thought_signature,
                ...(hasToolCalls && m.thought ? { reasoning_content: m.thought } : {}),
                tool_calls: hasToolCalls ? m.tool_calls!.map(tc => ({
                    id: tc.id,
                    type: 'function',
                    function: {
                        name: tc.function.name,
                        arguments: typeof tc.function.arguments === 'string'
                            ? tc.function.arguments
                            : JSON.stringify(tc.function.arguments || {})
                    },
                    name: tc.function.name,
                    arguments: typeof tc.function.arguments === 'string'
                        ? tc.function.arguments
                        : JSON.stringify(tc.function.arguments || {})
                })) : undefined
            });
        }
        flushPendingToolImages();

        const messages: any[] = isDirectInference ? nonSystemMessages : (systemInstruction ? [{ role: 'system', content: systemInstruction }, ...nonSystemMessages] : nonSystemMessages);

        const sortedTools = options.tools && options.tools.length > 0
            ? [...options.tools].sort((a, b) => a.name.localeCompare(b.name))
            : undefined;

        const body: Record<string, any> = isDirectInference ? {
            user_email: this.userEmail || '',
            conversation_id: effectiveSessionNamespace,
            prompt_cache_key: effectiveSessionNamespace,
            session_token: this.sessionToken,
            model,
            system_instruction: systemInstruction || undefined,
            messages,
            tools: sortedTools ? sortedTools.map(t => ({
                name: t.name,
                description: t.description,
                parameters: t.parameters
            })) : undefined,
            temperature: options.temperature,
            max_tokens: options.maxTokens
        } : {
            model,
            messages,
            stream: false,
            prompt_cache_key: effectiveSessionNamespace,
            session_token: this.sessionToken,
            tools: sortedTools ? sortedTools.map(toolDefinitionToOpenAITool) : undefined,
            tool_choice: sortedTools ? 'auto' : undefined,
            temperature: options.temperature,
            max_tokens: options.maxTokens
        };

        if (model.toLowerCase().includes('mimo')) {
            body.internal_provider = 'xiaomi/fp8';
            body.routing_preferences = {
                order: ['xiaomi/fp8'],
                only: ['xiaomi/fp8'],
                allow_fallbacks: false
            };
        }

        // Connection/header timeout only: once SSE stream headers arrive, streamArcServerSSEResponse's
        // idle chunk watchdog handles stalls without aborting active long-running generations.
        const controller = new AbortController();
        let connectTimedOut = false;
        const connectTimeoutId: ReturnType<typeof setTimeout> | null = setTimeout(() => {
            connectTimedOut = true;
            controller.abort();
        }, this.timeoutMs);

        const onUserAbort = () => controller.abort();
        if (options.signal) {
            if (options.signal.aborted) {
                controller.abort();
            } else {
                options.signal.addEventListener('abort', onUserAbort, { once: true });
            }
        }

        try {
            let res: Response;
            try {
                res = await fetch(targetUrl, {
                    method: 'POST',
                    headers,
                    body: JSON.stringify(body),
                    signal: controller.signal
                });
            } catch (fetchErr: any) {
                if (connectTimedOut && !options.signal?.aborted) {
                    throw new Error(`Arc Server connection timed out after ${Math.round(this.timeoutMs / 1000)}s.`);
                }
                throw fetchErr;
            } finally {
                if (connectTimeoutId !== null) clearTimeout(connectTimeoutId);
            }

            if (!res.ok) {
                const errText = await res.text();
                const isArrayContentSchemaErr =
                    res.status === 400 &&
                    /cannot unmarshal array/i.test(errText) &&
                    /content/i.test(errText) &&
                    Array.isArray(body.messages) &&
                    body.messages.some((m: any) => Array.isArray(m?.content));

                if (isArrayContentSchemaErr) {
                    console.warn('[CloudFallbackAdapter] ArcCloud endpoint expects string message content; flattening multimodal parts and retrying.');
                    const flattenedMessages = body.messages.map((m: any) => {
                        if (!Array.isArray(m?.content)) return m;
                        const textParts: string[] = [];
                        let imageCount = 0;
                        for (const p of m.content) {
                            if (p && typeof p.text === 'string' && p.text.trim()) {
                                textParts.push(p.text);
                            } else if (p && p.type === 'image_url') {
                                imageCount++;
                            }
                        }
                        if (imageCount > 0) {
                            textParts.push(`[${imageCount} image capture(s) succeeded on disk, but pixels were NOT transmitted to this text-only model endpoint — do NOT claim visual inspection of the screenshot]`);
                        }
                        return { ...m, content: textParts.join('\n') || '[Visual attachment omitted]' };
                    });
                    const retryBody = { ...body, messages: flattenedMessages };
                    const retryRes = await fetch(targetUrl, {
                        method: 'POST',
                        headers,
                        body: JSON.stringify(retryBody),
                        signal: options.signal
                    });
                    if (!retryRes.ok) {
                        const retryErrText = await retryRes.text();
                        throw new Error(`ArcCloud Fallback error (${retryRes.status}): ${retryErrText}`);
                    }
                    res = retryRes;
                } else {
                    throw new Error(`ArcCloud Fallback error (${res.status}): ${errText}`);
                }
            }

            const contentType = res.headers.get('content-type') || '';
            const isSse = contentType.includes('text/event-stream');
            const data = isSse
                ? await streamArcServerSSEResponse(res, options)
                : await res.json();
            const returnedSessionToken = data.session_token || res.headers.get('X-Session-Token');
            if (returnedSessionToken) {
                this.sessionToken = returnedSessionToken;
                sessionTokenByConversation.set(effectiveSessionNamespace, returnedSessionToken);
            }
            // Handle both /v1/inference and /v1/chat formats
            const rawContent = data.content !== undefined ? data.content : data.choices?.[0]?.message?.content;
            const rawToolCalls = data.tool_calls || data.choices?.[0]?.message?.tool_calls || [];

            const toolCalls: ModelToolCall[] = [];
            if (Array.isArray(rawToolCalls)) {
                for (const tc of rawToolCalls) {
                    toolCalls.push({
                        id: tc.id || generateUUID(),
                        type: 'function',
                        function: {
                            name: tc.name || tc.function?.name || 'unknown',
                            arguments: typeof (tc.arguments || tc.function?.arguments) === 'string'
                                ? (tc.arguments || tc.function?.arguments)
                                : JSON.stringify(tc.arguments || tc.function?.arguments || {})
                        }
                    });
                }
            }

            const finishReasonRaw = data.finish_reason || data.choices?.[0]?.finish_reason;
            let finishReason: 'stop' | 'tool_calls' | 'length' | 'error' = 'stop';
            if (toolCalls.length > 0 || finishReasonRaw === 'tool_calls') {
                finishReason = 'tool_calls';
            } else if (finishReasonRaw === 'length') {
                finishReason = 'length';
            } else if (finishReasonRaw === 'content_filter' || finishReasonRaw === 'error') {
                finishReason = 'error';
            }

            const rawThought =
                data.thought ||
                data.reasoning_content ||
                data.reasoning ||
                data.choices?.[0]?.message?.reasoning_content ||
                data.choices?.[0]?.message?.reasoning ||
                undefined;

            const responseMessage: ModelMessage = {
                role: 'assistant',
                content: rawContent || (toolCalls.length === 0 ? '' : undefined),
                tool_calls: toolCalls.length > 0 ? toolCalls : undefined,
                thought: typeof rawThought === 'string' && rawThought ? rawThought : undefined,
                thought_signature: data.thought_signature || undefined
            };

            // Non-SSE single-pass fallback only; SSE responses already stream live tokens & thoughts chunk-by-chunk
            if (!isSse) {
                if (options.onThought && responseMessage.thought) {
                    options.onThought(responseMessage.thought);
                }
                if (options.onToken && typeof responseMessage.content === 'string') {
                    options.onToken(responseMessage.content);
                }
            }

            const rawUsage = data.usage || {};
            const normalInput = rawUsage?.normal_input ?? rawUsage?.normal_input_tokens ?? data.normal_input ?? 0;
            const cachedInput = rawUsage?.cached_input ?? rawUsage?.cached_input_tokens ?? data.cached_input ?? 0;
            const outputTokens = rawUsage?.output_tokens ?? rawUsage?.completion_tokens ?? data.output_tokens ?? data.completion_tokens ?? 0;
            const promptTokens = rawUsage?.prompt_tokens ?? (normalInput + cachedInput);
            const totalTokens = rawUsage?.total_tokens ?? rawUsage?.total_accumulated_tokens ?? data.total_tokens ?? (promptTokens + outputTokens);

            const usage: TokenUsage = {
                promptTokens: promptTokens || (normalInput + cachedInput),
                completionTokens: outputTokens,
                totalTokens: totalTokens || (promptTokens + outputTokens),
                cachedTokens: cachedInput
            };

            return {
                message: responseMessage,
                finishReason,
                usage,
                rawResponse: data
            };
        } finally {
            if (connectTimeoutId !== null) clearTimeout(connectTimeoutId);
            options.signal?.removeEventListener('abort', onUserAbort);
        }
    }
}

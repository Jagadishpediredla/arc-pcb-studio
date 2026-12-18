import { repairAndParseJson } from '../../agents/core/AgentJsonHealer';
import { normalizeAndCoerceToolArgs } from '../../agents/core/ToolHarnessGuard';
import { isExplicitToolErrorText } from '../../agents/core/ExecutionPolicyGuard';
import { AdkEndpointManager } from './adkEndpointManager';
import {
    AdkToolCallEvent,
    AdkToolResultEvent,
    TenantIdentityRequest,
    MAX_TOOL_RESULT_CHARS,
    MAX_TOOL_ERROR_CHARS,
    getHILWhitelist,
    saveHILWhitelist,
    getAgentAutonomyMode,
    getRestrictedTools,
    checkToolRequiresApproval,
} from './adkTypes';

export class AdkToolHandler {
    private static readonly HIL_APPROVAL_TIMEOUT_MS = 300_000;
    private endpointManager: AdkEndpointManager;
    private pendingHILResolvers = new Map<string, (choice: 'approve' | 'reject' | 'always_approve') => void>();
    private pendingHILTimeouts = new Map<string, ReturnType<typeof setTimeout>>();
    private activeToolInvocations = new Set<string>();
    private localToolDurationsMs = new Map<string, number>();
    private onInspectModelsHash?: (hash: string | null) => void;

    constructor(endpointManager: AdkEndpointManager, onInspectModelsHash?: (hash: string | null) => void) {
        this.endpointManager = endpointManager;
        this.onInspectModelsHash = onInspectModelsHash;
    }

    public isPendingHIL(invocationId: string): boolean {
        return this.pendingHILResolvers.has(invocationId);
    }

    public resolveHILCall(invocationId: string, choice: 'approve' | 'reject' | 'always_approve'): boolean {
        const resolver = this.pendingHILResolvers.get(invocationId);
        const timer = this.pendingHILTimeouts.get(invocationId);
        if (timer) {
            clearTimeout(timer);
            this.pendingHILTimeouts.delete(invocationId);
        }
        if (resolver) {
            this.pendingHILResolvers.delete(invocationId);
            resolver(choice);
            if (typeof window !== 'undefined') {
                window.dispatchEvent(new CustomEvent('arc-hil-state-change', { detail: { invocationId, choice } }));
            }
            return true;
        }
        return false;
    }

    public cancelHILCall(invocationId: string): boolean {
        return this.resolveHILCall(invocationId, 'reject');
    }

    public matchesInvocationEvent(payload: any, sessionId?: string, invocationId?: string): boolean {
        if (!payload) return false;
        const eventSessionId = String(payload?.session_id || payload?.SessionID || '').trim();
        const eventInvocationId = String(payload?.invocation_id || payload?.InvocationID || '').trim();

        if (sessionId && eventSessionId && eventSessionId !== sessionId) return false;
        if (invocationId && eventInvocationId && eventInvocationId !== invocationId) return false;
        return Boolean((!sessionId || !eventSessionId || eventSessionId === sessionId) && (!invocationId || !eventInvocationId || eventInvocationId === invocationId));
    }

    public extractEventText(payload: any): string {
        return String(payload?.content?.parts?.[0]?.text || payload?.message || '').trim();
    }

    public extractGlobalToolCall(payload: any): AdkToolCallEvent | null {
        const fn = payload?.content?.parts?.[0]?.function_call;
        if (!fn?.name) return null;
        return {
            name: String(fn.name),
            args: fn.args || {},
            invocationId: payload?.invocation_id || payload?.InvocationID,
        };
    }

    public normalizeToolCallRequest(payload: any): AdkToolCallEvent | null {
        const name = String(payload?.tool_name || payload?.name || payload?.function?.name || '').trim();
        if (!name) return null;

        let rawArgs = payload?.args;
        const hasArgsKeys = rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs) && Object.keys(rawArgs).length > 0;
        if (!hasArgsKeys) {
            const rawArgStr = typeof payload?.function?.arguments === 'string'
                ? payload.function.arguments
                : typeof payload?.arguments === 'string'
                    ? payload.arguments
                    : typeof rawArgs === 'string'
                        ? rawArgs
                        : '';
            if (rawArgStr.trim().length > 0) {
                const repaired = repairAndParseJson(rawArgStr);
                if (repaired.success && repaired.data && typeof repaired.data === 'object') {
                    rawArgs = repaired.data;
                }
            }
        }

        const coercedArgs = normalizeAndCoerceToolArgs(
            name,
            rawArgs && typeof rawArgs === 'object' ? rawArgs : {}
        );

        return {
            name,
            args: coercedArgs,
            invocationId: payload?.invocation_id || payload?.invocationId || payload?.InvocationID,
        };
    }

    public normalizeToolResultPayload(payload: any): AdkToolResultEvent | null {
        if (!payload || typeof payload !== 'object') return null;

        let result = payload.result;
        if (result && typeof result === 'object' && !Array.isArray(result)) {
            if (typeof result.result === 'string') {
                result = result.result;
            } else if (typeof result.message === 'string' && Object.keys(result).length <= 3) {
                result = result.message;
            }
        }

        const invId = payload.invocation_id || payload.invocationId || payload.InvocationID;
        const measuredLocalMs = invId ? this.localToolDurationsMs.get(invId) : undefined;
        if (invId && measuredLocalMs !== undefined) {
            this.localToolDurationsMs.delete(invId);
        }
        const rawDur = typeof payload.duration_ms === 'number' ? payload.duration_ms : (typeof payload.durationMs === 'number' ? payload.durationMs : undefined);

        return {
            name: String(payload.name || 'tool'),
            result,
            status: payload.status,
            invocationId: invId,
            ...(measuredLocalMs !== undefined ? { durationMs: measuredLocalMs } : (rawDur !== undefined ? { durationMs: rawDur } : {})),
        } as AdkToolResultEvent;
    }

    public capToolTextForTransport(text: string, maxChars: number, kind: 'result' | 'error'): string {
        const normalized = String(text || '');
        if (normalized.length <= maxChars) return normalized;

        const headChars = Math.floor(maxChars * 0.4);
        const tailChars = Math.floor(maxChars * 0.55);
        const omittedChars = Math.max(0, normalized.length - headChars - tailChars);
        const head = normalized.slice(0, headChars).trimEnd();
        const tail = normalized.slice(normalized.length - tailChars).trimStart();
        return `${head}\n\n... [ARC ${kind.toUpperCase()} MIDDLE OMITTED: ${omittedChars} chars omitted of ${normalized.length} total chars — Head + Tail preserved] ...\n\n${tail}`;
    }

    public shouldCapToolResult(toolName?: string): boolean {
        const name = String(toolName || '').trim().toLowerCase();
        return [
            'arduino_cli',
            'manage_arduino_board',
            'manage_arduino_library',
            'manage_serial',
            'run_terminal_command',
            'read_terminal_output',
            'send_terminal_input',
            'execute_command',
            'execute_async_command',
            'get_command_status',
            'terminate_command',
        ].includes(name);
    }

    public capToolResultForTransport(toolName: string | undefined, result: string, args?: any): string {
        if (args && (args.bypass_truncation === true || args.no_truncate === true || args.bypass_truncation === 'true' || args.no_truncate === 'true')) {
            return String(result || '');
        }
        if (!this.shouldCapToolResult(toolName)) return String(result || '');
        return this.capToolTextForTransport(result, MAX_TOOL_RESULT_CHARS, 'result');
    }

    public capToolErrorForTransport(error: string): string {
        return this.capToolTextForTransport(error, MAX_TOOL_ERROR_CHARS, 'error');
    }

    public extractGlobalToolResult(payload: any): AdkToolResultEvent | null {
        const fn = payload?.content?.parts?.[0]?.function_response;
        if (!fn?.name) return null;
        const response = fn.response || {};
        const invId = payload?.invocation_id || payload?.InvocationID;
        const measuredLocalMs = invId ? this.localToolDurationsMs.get(invId) : undefined;
        if (invId && measuredLocalMs !== undefined) {
            this.localToolDurationsMs.delete(invId);
        }
        const rawDur = typeof response.duration_ms === 'number' ? response.duration_ms : (typeof payload?.duration_ms === 'number' ? payload.duration_ms : undefined);
        return {
            name: String(fn.name),
            result: response.result ?? response,
            status: response.success === false ? 'error' : 'success',
            invocationId: invId,
            ...(measuredLocalMs !== undefined ? { durationMs: measuredLocalMs } : (rawDur !== undefined ? { durationMs: rawDur } : {})),
        } as AdkToolResultEvent;
    }

    public normalizeToolExecutionResult(toolName: string, rawResult: string, caughtError?: string): { success: boolean; retryable: boolean; error_code?: string; message: string; next_action_hint?: string; data?: Record<string, any> } {
        const message = String((caughtError || rawResult || '').trim());
        const isFailure = !!caughtError || this.looksLikeToolError(message);
        if (!isFailure) {
            return {
                success: true,
                retryable: false,
                message: 'tool completed successfully',
            };
        }

        const errorCode = this.inferToolErrorCode(message);
        return {
            success: false,
            retryable: errorCode === 'timeout' || errorCode === 'temporary_unavailable',
            error_code: errorCode,
            message,
            next_action_hint: this.inferToolNextActionHint(toolName, errorCode),
        };
    }

    public looksLikeToolError(text: string): boolean {
        const trimmed = String(text || '').trim();
        if (!trimmed) return false;
        if (isExplicitToolErrorText(trimmed)) return true;
        const lower = trimmed.toLowerCase();
        // Catch short direct single-line system errors (e.g. "Tool X not found in executor or catalog.")
        // without triggering false positives on source code or long command logs.
        return lower.length < 320 && (
            lower.includes('not found in executor') ||
            lower.includes('tool_not_implemented_client') ||
            (lower.includes('requires ') && lower.includes('error'))
        );
    }

    public inferToolErrorCode(message: string): string {
        const normalized = String(message || '').toLowerCase();
        if (normalized.includes('not found')) return 'file_not_found';
        if (normalized.includes('requires ')) return 'invalid_arguments';
        if (normalized.includes('invalid json')) return 'invalid_json';
        if (normalized.includes('permission')) return 'permission_denied';
        if (normalized.includes('timeout')) return 'timeout';
        if (normalized.includes('not implemented')) return 'tool_not_implemented_client';
        return 'tool_execution_failed';
    }

    public inferToolNextActionHint(toolName: string, errorCode: string): string {
        if (toolName === 'get_file_outline') {
            return 'Use read_file or explore_codebase instead, or verify the file path and extension.';
        }
        if (errorCode === 'invalid_arguments') {
            return 'Check the tool schema and resend the call with valid arguments.';
        }
        if (errorCode === 'file_not_found') {
            return 'Verify the target path first with list_dir or explore_codebase before retrying.';
        }
        if (errorCode === 'timeout') {
            return 'Retry once only if the command is expected to be transient.';
        }
        return 'Choose a different tool or answer directly with the available context.';
    }

    public extractToken(payload: string): string {
        try {
            const data = JSON.parse(payload);
            return data?.text ?? data?.token ?? data?.response ?? '';
        } catch {
            return payload || '';
        }
    }

    public async handleToolCallRequest(payload: any) {
        let workingPayload = payload;
        if (typeof workingPayload === 'string') {
            try {
                workingPayload = JSON.parse(workingPayload);
            } catch (e) {
                console.error('[ToolServer] Failed to parse stringified payload:', e);
            }
        }

        if (workingPayload?.type === 'tool_call_request' && workingPayload?.content?.parts?.[0]?.text) {
            try {
                const unwrapped = JSON.parse(workingPayload.content.parts[0].text);
                workingPayload = {
                    ...unwrapped,
                    user_id: workingPayload.user_id || unwrapped.user_id,
                    session_id: workingPayload.session_id || unwrapped.session_id,
                    device_id: workingPayload.device_id || unwrapped.device_id
                };
            } catch (e) {
                console.error('[ToolServer] Failed to unwrap tool_call_request envelope:', e);
            }
        }

        const invocationId = workingPayload?.invocation_id || workingPayload?.invocationId || workingPayload?.InvocationID;

        if (workingPayload && workingPayload.tool_nme && !workingPayload.tool_name && !workingPayload.name) {
            console.log(`[ToolServer] Repairing hallucinated key 'tool_nme' -> 'tool_name' for ${invocationId}`);
            workingPayload.tool_name = workingPayload.tool_nme;
        }

        const toolName = workingPayload?.tool_name || workingPayload?.name;

        if (!workingPayload || !invocationId || !toolName) {
            console.warn('[ToolServer] Received invalid tool_call_request payload. Validation failed:', {
                hasPayload: !!workingPayload,
                invocationId,
                toolName,
                keys: Object.keys(workingPayload || {}),
                raw: workingPayload
            });
            return;
        }

        const normalizedCall = this.normalizeToolCallRequest(workingPayload);
        const args = normalizedCall?.args ?? workingPayload.args;
        const { user_id, session_id, device_id } = workingPayload;
        const invocation_id = invocationId;
        const tool_name = normalizedCall?.name || toolName;

        if (this.activeToolInvocations.has(invocation_id)) {
            console.log(`[ToolServer] Ignoring duplicate request for ${invocation_id}`);
            return;
        }

        this.activeToolInvocations.add(invocation_id);

        const identityReq: TenantIdentityRequest = {
            userId: user_id,
            sessionId: session_id,
            deviceId: device_id,
            projectId: (payload as any).project_id || 'root',
            clientType: 'desktop',
        };

        try {
            const autonomy = getAgentAutonomyMode();
            const restrictedTools = getRestrictedTools();
            const whitelist = getHILWhitelist();
            const requiresApproval = checkToolRequiresApproval(tool_name, workingPayload, autonomy, restrictedTools, whitelist);

            if (requiresApproval) {
                console.log(`[ToolServer] HIL Gated tool call detected: ${tool_name}. Suspending for user approval...`);

                const choice = await new Promise<'approve' | 'reject' | 'always_approve'>((resolve) => {
                    const timer = setTimeout(() => {
                        this.pendingHILResolvers.delete(invocation_id);
                        this.pendingHILTimeouts.delete(invocation_id);
                        console.warn(`[ToolServer] HIL approval timed out after ${AdkToolHandler.HIL_APPROVAL_TIMEOUT_MS / 1000}s for ${tool_name} (${invocation_id})`);
                        resolve('reject');
                    }, AdkToolHandler.HIL_APPROVAL_TIMEOUT_MS);

                    this.pendingHILTimeouts.set(invocation_id, timer);
                    this.pendingHILResolvers.set(invocation_id, resolve);

                    if (typeof window !== 'undefined') {
                        window.dispatchEvent(new CustomEvent('arc-hil-awaiting-approval', {
                            detail: {
                                invocationId: invocation_id,
                                toolName: tool_name,
                                args: args,
                                payload: workingPayload
                            }
                        }));
                        window.dispatchEvent(new CustomEvent('arc-hil-state-change', {
                            detail: { invocationId: invocation_id }
                        }));
                    }
                });

                const existingTimer = this.pendingHILTimeouts.get(invocation_id);
                if (existingTimer) {
                    clearTimeout(existingTimer);
                    this.pendingHILTimeouts.delete(invocation_id);
                }
                this.pendingHILResolvers.delete(invocation_id);

                if (choice === 'reject') {
                    console.log(`[ToolServer] Gated tool call ${tool_name} was rejected by user.`);
                    throw new Error(`Tool ${tool_name} was rejected by the user.`);
                } else if (choice === 'always_approve') {
                    console.log(`[ToolServer] Gated tool call ${tool_name} whitelisted for this session.`);
                    const currentWhitelist = getHILWhitelist();
                    if (!currentWhitelist.includes(tool_name)) {
                        saveHILWhitelist([...currentWhitelist, tool_name]);
                    }
                }

                window.dispatchEvent(new CustomEvent('arc-hil-state-change', {
                    detail: { invocationId: invocation_id }
                }));
            }

            const { executeTool } = await import('../../tool_executor');
            const tExecStart = performance.now();
            const result = await executeTool(tool_name, args);
            const execMs = Math.max(1, Math.round(performance.now() - tExecStart));
            if (this.localToolDurationsMs.size > 256) this.localToolDurationsMs.clear();
            this.localToolDurationsMs.set(invocation_id, execMs);
            const safeResult = this.capToolResultForTransport(tool_name, result, args);

            const ok = await this.submitToolResult(identityReq, invocation_id, safeResult, undefined, tool_name);
            if (!ok) {
                console.error(`[ToolServer] Failed to submit successful result for ${invocation_id}`);
            } else {
                console.log(`[ToolServer] Result submitted for ${invocation_id}`);
            }
        } catch (err: any) {
            console.error(`[ToolServer] Tool execution failed (${tool_name}):`, err);
            await this.submitToolResult(identityReq, invocation_id, '', this.capToolErrorForTransport(err.message || 'IDE tool execution failed'), tool_name);
        } finally {
            this.activeToolInvocations.delete(invocation_id);
        }
    }

    public async submitToolResult(request: TenantIdentityRequest, invocationId: string, result: string, error?: string, toolName?: string): Promise<boolean> {
        console.log(`[Arc-Bridge] [${request.sessionId || 'sess'}] [${invocationId}] 🛠️ Tool Result -> ${toolName || 'tool'} (hasError=${!!error})`);
        const identity = this.endpointManager.resolveIdentity(request);
        const headers = await this.endpointManager.withAuthHeaders({
            ...this.endpointManager.buildHeaders(identity),
            'Connection': 'keep-alive',
            'Content-Type': 'application/json',
        });
        const res = await fetch(`${this.endpointManager.baseUrl}/v1/chat/tools/result`, {
            method: 'POST',
            headers,
            body: JSON.stringify({
                invocation_id: invocationId,
                result: this.capToolResultForTransport(toolName, result || ''),
                error: error ? this.capToolErrorForTransport(error) : error,
                user_id: identity.userId,
                session_id: request.sessionId,
                device_id: identity.deviceId,
            }),
        });
        if (this.onInspectModelsHash) {
            this.onInspectModelsHash(res.headers.get('x-models-hash'));
        }
        return res.ok;
    }
}

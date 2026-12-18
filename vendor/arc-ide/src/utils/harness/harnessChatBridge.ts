import { isExplicitToolErrorText } from '../../services/agents/core/ExecutionPolicyGuard';
import type { HarnessChatInputOptions, HarnessChatResult } from './harnessTypes';

/**
 * Executes a live chat turn: inputs user string, clicks send, waits for completion,
 * and extracts the exact conversation slice from storage.
 */
export async function executeHarnessChatTurn(options: HarnessChatInputOptions): Promise<HarnessChatResult> {
    const startTime = Date.now();
    const requestedTimeout = Number(options.timeoutSec);
    const timeoutMs = Math.min(900, Math.max(15, Number.isFinite(requestedTimeout) ? requestedTimeout : 600)) * 1000;
    const { newChat, target } = options;
    const rawUserInput = (options as any).userInput ?? (options as any).message ?? (options as any).prompt ?? '';
    const userInput = typeof rawUserInput === 'string' ? rawUserInput : String(rawUserInput ?? '');
    if (!userInput.trim()) {
        return {
            status: 'error', session_id: '', project_path: '', user_input: '',
            total_tool_calls: 0, tool_calls: [], model_response: '', duration_ms: Date.now() - startTime,
            error: 'Missing required non-empty userInput (or message/prompt) for harness chat turn.',
        };
    }

    if (typeof localStorage !== 'undefined') {
        localStorage.setItem('arc-onboarding-completed', 'true');
        localStorage.setItem('arc-agent-autonomy', 'autonomous');
        if (!localStorage.getItem('userId')) localStorage.setItem('userId', 'jagadeesh_arc_dev');
        if (!localStorage.getItem('userEmail')) localStorage.setItem('userEmail', 'jpediredla56@gmail.com');
    }

    const isStopButtonVisible = () => Array.from(document.querySelectorAll('button span.material-symbols-outlined'))
        .some(icon => icon.textContent?.trim() === 'stop_circle');
    const busyResult = (): HarnessChatResult => ({
        status: 'error', session_id: '', project_path: '', user_input: userInput,
        total_tool_calls: 0, tool_calls: [], model_response: '', duration_ms: Date.now() - startTime,
        error: 'A turn is already running. Wait for that turn before submitting another.',
    });
    if (isStopButtonVisible()) return busyResult();

    const normalizedTarget = String(target || '').trim().toLowerCase();
    const targetMap: Record<string, { tileId: string; view: string; mode: string; expectedSessionId?: string }> = {
        shoppee: { tileId: 'extensions', view: 'extensions', mode: 'extensions', expectedSessionId: 'spec_shoppee_primary' },
        pico: { tileId: 'circuit', view: 'circuit', mode: 'circuit', expectedSessionId: 'spec_pico_arc_circuit_primary' },
        office: { tileId: 'office', view: 'office', mode: 'office', expectedSessionId: 'spec_office_primary' },
        main: { tileId: 'code', view: 'files', mode: 'agent' },
    };
    if (normalizedTarget && targetMap[normalizedTarget]) {
        const tm = targetMap[normalizedTarget];
        window.dispatchEvent(new CustomEvent('arc-open-tile', { detail: { tileId: tm.tileId } }));
        window.dispatchEvent(new CustomEvent('app-ui-navigate', { detail: { view: tm.view, mode: tm.mode } }));
        window.dispatchEvent(new CustomEvent('arc-open-chat'));
        const waitDeadline = Date.now() + 2000;
        while (Date.now() < waitDeadline) {
            const activeId = String((window as any).__arcActiveSessionId__ || '');
            if (tm.expectedSessionId ? activeId === tm.expectedSessionId : !activeId.startsWith('spec_')) break;
            await new Promise(r => setTimeout(r, 150));
        }
        if (tm.expectedSessionId && typeof window !== 'undefined') {
            (window as any).__arcActiveSessionId__ = tm.expectedSessionId;
        }
        await new Promise(r => setTimeout(r, 300));
    }

    if (newChat) {
        if (!normalizedTarget || normalizedTarget === 'main') {
            window.dispatchEvent(new CustomEvent('arc-new-chat', { detail: { preserveCommandPanel: true } }));
            await new Promise(r => setTimeout(r, 600));
        } else if (typeof (window as any).__arcHarness__?.clearChat === 'function') {
            await (window as any).__arcHarness__.clearChat(normalizedTarget);
            await new Promise(r => setTimeout(r, 500));
        }
    }

    const hasChatElements = () => Boolean(document.querySelector('#chat-send-button') || document.querySelector('#chat-input-box'));
    if (!hasChatElements()) {
        window.dispatchEvent(new CustomEvent('arc-open-chat'));
        await new Promise(r => setTimeout(r, 300));
    }

    const projectPath = (typeof window !== 'undefined'
        ? (window as any).__arcActiveProjectPath__ || localStorage.getItem('arc-project-path') || localStorage.getItem('projectPath') || ''
        : '').replace(/\\/g, '/').replace(/\/$/, '');
    const expectedSessionId = (normalizedTarget && targetMap[normalizedTarget]?.expectedSessionId) || '';
    const sessionId = expectedSessionId
        || (typeof window !== 'undefined' ? (window as any).__arcActiveSessionId__ : '')
        || (typeof localStorage !== 'undefined' ? (localStorage.getItem('arc-active-session-id') || localStorage.getItem('activeSessionId') || '') : '');

    let hasStarted = false;
    let turnCompleted = false;
    const handleStatus = (e: any) => {
        if (e?.detail) {
            if (e.detail.isRunning === true) {
                hasStarted = true;
            } else if (e.detail.isRunning === false) {
                hasStarted = true;
                turnCompleted = true;
            }
        }
    };
    window.addEventListener('arc-agent-session-status', handleStatus);

    if (isStopButtonVisible()) {
        window.removeEventListener('arc-agent-session-status', handleStatus);
        return busyResult();
    }

    window.dispatchEvent(new CustomEvent('chat-prefill-input', {
        detail: {
            text: userInput,
            replace: true,
            autoSend: true
        }
    }));

    let completedNormally = false;
    try {
        await new Promise(r => setTimeout(r, 600));
        while (Date.now() - startTime < timeoutMs) {
            if (turnCompleted) {
                completedNormally = true;
                break;
            }
            const currentSendBtn = document.querySelector<HTMLButtonElement>('#chat-send-button');
            const hasStopBtn = isStopButtonVisible();
            if (hasStopBtn) hasStarted = true;
            if (hasStarted && currentSendBtn && !hasStopBtn) {
                await new Promise(r => setTimeout(r, 500));
                if (!isStopButtonVisible()) {
                    completedNormally = true;
                    break;
                }
            }
            await new Promise(r => setTimeout(r, 500));
        }
    } finally {
        window.removeEventListener('arc-agent-session-status', handleStatus);
    }

    if (!completedNormally) {
        return {
            status: 'timeout',
            session_id: sessionId,
            project_path: projectPath,
            user_input: userInput,
            total_tool_calls: 0,
            tool_calls: [],
            model_response: '',
            duration_ms: Date.now() - startTime,
            error: `Agent turn did not complete within ${timeoutMs / 1000}s timeout.`
        };
    }

    for (let attempt = 0; attempt < 8; attempt++) {
        const liveSessionId = expectedSessionId
            || (typeof window !== 'undefined' ? (window as any).__arcActiveSessionId__ : '')
            || sessionId;
        const receipt = await readHarnessChatTurn({ userInput, sessionId: liveSessionId, projectPath, startTime, exact: true });
        if ((receipt as any).status !== 'not_found' && (receipt.turn_slice?.total_messages || 0) > 1) return receipt;
        await new Promise(resolve => setTimeout(resolve, 300));
    }
    return {
        ...busyResult(),
        session_id: (window as any).__arcActiveSessionId__ || sessionId,
        project_path: projectPath,
        error: 'Turn finished, but its exact saved response was unavailable.',
    };
}

export async function readHarnessChatTurn({
    userInput,
    sessionId = '',
    projectPath = '',
    startTime = Date.now(),
    exact = false,
}: { userInput: string; sessionId?: string; projectPath?: string; startTime?: number; exact?: boolean }): Promise<HarnessChatResult> {
    const targetSessionId = sessionId
        || (typeof window !== 'undefined' ? (window as any).__arcActiveSessionId__ : '')
        || (typeof localStorage !== 'undefined' ? (localStorage.getItem('arc-active-session-id') || localStorage.getItem('activeSessionId') || '') : '');
    const finalProjectPath = projectPath || (typeof window !== 'undefined' ? (window as any).__arcActiveProjectPath__ || localStorage.getItem('arc-project-path') || '' : '');
    const sessionFile = `~/.arc/sessions/${targetSessionId}/messages.json`;

    let messages: any[] = [];
    try {
        const { localDB } = await import('../../database/LocalDB');
        const specialist = /^spec_([a-z]+)_/.exec(targetSessionId)?.[1];
        const snapshotKey = specialist ? `global::__${specialist}__::${targetSessionId}`
            : `${finalProjectPath}::${targetSessionId}`;
        const snap = await localDB.getChatSnapshot(snapshotKey, targetSessionId);
        if (snap && snap.snapshot_json) {
            const parsedSnap = JSON.parse(snap.snapshot_json);
            if (Array.isArray(parsedSnap)) {
                messages = parsedSnap;
            } else if (Array.isArray(parsedSnap?.messages)) {
                messages = parsedSnap.messages;
            }
        }
    } catch {}

    if (messages.length === 0 && targetSessionId) {
        try {
            const { invoke } = await import('@tauri-apps/api/core');
            const loaded = await invoke<any>('artifact_load_session', {
                sessionId: targetSessionId,
                projectRoot: targetSessionId.startsWith('spec_') ? null : (finalProjectPath || null),
            }).catch(() => null);
            if (Array.isArray(loaded?.messages)) {
                messages = loaded.messages;
            } else if (!targetSessionId.startsWith('spec_') && finalProjectPath) {
                const fileContent = await invoke<string>('read_file', { path: sessionFile });
                const parsed = JSON.parse(fileContent);
                messages = Array.isArray(parsed?.messages) ? parsed.messages : [];
            }
        } catch {}
    }

    let userIndex = -1;
    for (let i = messages.length - 1; i >= 0; i--) {
        const m = messages[i];
        if (m.role === 'user' && (m.text?.trim() === userInput.trim()
            || (m.parts && m.parts.some((p: any) => p.text?.trim() === userInput.trim())))) {
            userIndex = i;
            break;
        }
    }
    if (userIndex === -1) {
        if (exact) return { status: 'not_found', session_id: targetSessionId, user_input: userInput } as any;
        for (let i = messages.length - 1; i >= 0; i--) {
            if (messages[i].role === 'user') {
                userIndex = i;
                break;
            }
        }
    }

    const nextUserIndex = messages.findIndex((message, index) => index > userIndex && message.role === 'user');
    const turnSlice = userIndex >= 0 ? messages.slice(userIndex, nextUserIndex < 0 ? undefined : nextUserIndex) : messages;
    const toolCalls: Array<{ name: string; args: any; output?: string; isError?: boolean; duration_ms?: number }> = [];
    let modelResponse = '';
    let hasLLMError = false;
    let hasToolError = false;
    let errorSummary = '';
    let promptTokens = 0;
    let completionTokens = 0;
    let cachedTokens = 0;
    let totalTokens = 0;

    for (const msg of turnSlice) {
        if (msg.role === 'model') {
            if (msg.text) modelResponse += (modelResponse ? '\n' : '') + msg.text;
            const u = msg.usageMetadata || msg.usage;
            if (u && typeof u === 'object') {
                promptTokens += Number(u.promptTokens ?? u.promptTokenCount ?? u.prompt_tokens ?? 0) || 0;
                completionTokens += Number(u.completionTokens ?? u.candidatesTokenCount ?? u.completion_tokens ?? 0) || 0;
                cachedTokens += Number(u.cachedTokens ?? u.cachedTokenCount ?? u.cached_tokens ?? u.cached_input ?? 0) || 0;
                totalTokens += Number(u.totalTokens ?? u.totalTokenCount ?? u.total_tokens ?? 0) || 0;
            }
            if (msg.isError || msg.errorMessage) {
                hasLLMError = true;
                errorSummary = msg.errorMessage || msg.text || 'Model returned error status';
            }
            if (msg.isError || (msg.text && /^(?:error:|api error|failed to fetch|unhandled error|\bopenrouter byok api error\b)/i.test(msg.text.trim()))) {
                if (/thought signature mismatch/i.test(msg.text)) {
                    hasLLMError = true;
                    errorSummary = 'Thought signature mismatch in multi-turn tool calling';
                } else if (/(?:http\s*error\s*429|status\s*429|\brate[\s_-]*limit\b|\btoo many requests\b)/i.test(msg.text)) {
                    hasLLMError = true;
                    errorSummary = 'LLM API rate limit exceeded (HTTP 429)';
                } else if (/(?:401\s*unauthorized|\bunauthorized\b|\binvalid api key\b)/i.test(msg.text)) {
                    hasLLMError = true;
                    errorSummary = 'LLM API Authentication error (HTTP 401)';
                }
            }
            if (Array.isArray(msg.toolCalls)) {
                for (const tc of msg.toolCalls) {
                    const output = tc.output ?? tc.result;
                    const isErr = Boolean(tc.isError || isExplicitToolErrorText(
                        typeof output === 'string' ? output : JSON.stringify(output) ?? '',
                    ));
                    if (isErr) {
                        hasToolError = true;
                        if (!errorSummary) errorSummary = `Tool ${tc.name || 'unknown'} reported execution error`;
                    }
                    toolCalls.push({
                        name: tc.name || tc.function?.name || 'unknown',
                        args: tc.args || tc.function?.arguments || {},
                        output,
                        isError: isErr,
                        duration_ms: tc.duration_ms ?? tc.durationMs
                    });
                }
            }
            const parts = Array.isArray(msg.parts) ? msg.parts : [];
            const events = parts.some((p: any) => p.type === 'tool_group')
                ? parts : [...parts, { type: 'tool_group', steps: msg.steps }];
            if (!msg.toolCalls?.length) {
                for (const p of events) {
                    if (p.type === 'tool_group' && Array.isArray(p.steps)) {
                        for (const s of p.steps) {
                            if (!s.tool) continue;
                            const result = s.details?.result;
                            const output = typeof result === 'string' ? result : JSON.stringify(result) ?? '';
                            const isErr = s.status === 'error' || s.status === 'failed' || isExplicitToolErrorText(output);
                            if (isErr) { hasToolError = true; if (!errorSummary) errorSummary = `Tool ${s.tool || 'unknown'} reported error`; }
                            toolCalls.push({
                                name: s.tool || 'unknown',
                                args: s.details?.args || {},
                                output,
                                isError: isErr,
                                duration_ms: s.details?.durationMs
                            });
                        }
                    }
                    if (p.functionCall) {
                        toolCalls.push({
                            name: p.functionCall.name,
                            args: p.functionCall.args,
                        });
                    }
                }
            }
        }
        if (msg.role === 'tool' || msg.type === 'tool_result') {
            const lastCall = toolCalls[toolCalls.length - 1];
            if (lastCall) {
                const outStr = msg.content || msg.text || (typeof msg.data === 'object' ? JSON.stringify(msg.data) : String(msg.data || ''));
                lastCall.output = outStr;
                if (msg.isError || isExplicitToolErrorText(outStr)) {
                    lastCall.isError = true;
                    hasToolError = true;
                    if (!errorSummary) errorSummary = `Tool ${lastCall.name} returned error: ${outStr.slice(0, 150)}`;
                }
            }
        }
    }

    let errorType: 'NONE' | 'LLM_API_ERROR' | 'TOOL_EXECUTION_ERROR' | 'TIMEOUT_ERROR' = 'NONE';
    if (hasLLMError) errorType = 'LLM_API_ERROR';
    else if (hasToolError) errorType = 'TOOL_EXECUTION_ERROR';

    return {
        status: (hasLLMError || hasToolError) ? 'error' : 'completed',
        session_id: targetSessionId,
        project_path: projectPath,
        storage_file: sessionFile,
        user_input: userInput,
        turn_slice: {
            start_index: userIndex,
            end_index: userIndex >= 0 ? userIndex + turnSlice.length - 1 : messages.length - 1,
            total_messages: turnSlice.length
        },
        total_tool_calls: toolCalls.length,
        tool_calls: toolCalls,
        model_response: modelResponse,
        duration_ms: Date.now() - startTime,
        error: errorSummary || undefined,
        error_type: errorType,
        is_llm_error: hasLLMError,
        is_tool_error: hasToolError,
        usage: {
            prompt_tokens: promptTokens,
            completion_tokens: completionTokens,
            cached_tokens: cachedTokens,
            total_tokens: totalTokens || (promptTokens + completionTokens),
        }
    };
}

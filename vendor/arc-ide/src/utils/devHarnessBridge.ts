/**
 * DevHarnessBridge — Live Automation & Test Evaluation Bridge for ArcIDE
 */
import { isExplicitToolErrorText } from '../services/agents/core/ExecutionPolicyGuard';
import { ARC_AGENT_CORE_TOOLS, EXTRA_CORE_TOOL_SCHEMAS, getActiveToolsInfo } from './harness/harnessToolSchemas';
import { executeHarnessChatTurn, readHarnessChatTurn } from './harness/harnessChatBridge';

export type {
    HarnessToolInfo,
    HarnessToolsResult,
    HarnessChatInputOptions,
    HarnessChatResult,
} from './harness/harnessTypes';
export {
    ARC_AGENT_CORE_TOOLS,
    EXTRA_CORE_TOOL_SCHEMAS,
    getActiveToolsInfo,
    executeHarnessChatTurn,
    readHarnessChatTurn,
};

function isOverlayWindow(): boolean {
    if (typeof window === 'undefined') return false;
    try {
        const params = new URLSearchParams(window.location.search || '');
        const winKind = (params.get('window') || '').trim();
        return Boolean(winKind && winKind !== 'main');
    } catch {
        return false;
    }
}

function decodeJwtExpiry(token: unknown): { expired: boolean; expires_at: string | null } {
    if (typeof token !== 'string' || !token.includes('.')) {
        return { expired: false, expires_at: null };
    }
    try {
        const parts = token.split('.');
        const payloadB64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
        const decoded = JSON.parse(atob(payloadB64));
        if (typeof decoded?.exp === 'number') {
            const expMs = decoded.exp * 1000;
            return { expired: Date.now() >= expMs, expires_at: new Date(expMs).toISOString() };
        }
    } catch {}
    return { expired: false, expires_at: null };
}

const capturedErrors: string[] = [];
if (typeof window !== 'undefined' && !isOverlayWindow()) {
    const origError = console.error;
    console.error = (...args: any[]) => {
        try {
            capturedErrors.push(args.map(a => typeof a === 'object' ? JSON.stringify(a) : String(a)).join(' '));
            if (capturedErrors.length > 50) capturedErrors.shift();
        } catch {}
        origError.apply(console, args);
    };
    window.addEventListener('unhandledrejection', (event) => {
        try {
            capturedErrors.push(`Unhandled Rejection: ${event.reason?.message || String(event.reason)}`);
            if (capturedErrors.length > 50) capturedErrors.shift();
        } catch {}
    });
}

export function initDevHarness(): void {
    if (typeof window === 'undefined' || isOverlayWindow()) return;

    (window as any).__arcHarness__ = {
        getTools: getActiveToolsInfo,
        sendChat: executeHarnessChatTurn,
        clearChat: async (target?: string) => {
            const normalized = String(target || '').trim().toLowerCase();
            if (normalized === 'pico' || normalized === 'office' || normalized === 'shoppee') {
                const [{ subAgentSessionBridge }, { resetEcadRasterCache }, { adkClient }] = await Promise.all([
                    import('../services/agents/orchestration/SubAgentSessionBridge'),
                    import('../components/Chat/pipeline/deltaContextBuilder'),
                    import('../services/adk/adkClient'),
                ]);
                const { clearLastSavedSessionDiskMarker } = await import('../components/Chat/hooks/useChatSessionPersistence');
                const meta = await subAgentSessionBridge.resetSingleSessionInPlace(normalized);
                const sessionId = meta.sessionId;
                clearLastSavedSessionDiskMarker(meta.sessionId);
                resetEcadRasterCache(meta.sessionId);
                await adkClient.clearChatHistory({ projectId: meta.projectId, clientType: 'desktop' }, meta.sessionId).catch(() => {});
                if (normalized === 'pico') {
                    try {
                        const btns = Array.from(document.querySelectorAll<HTMLButtonElement>('button[data-tooltip-below="Clear Chat"]'));
                        for (const b of btns) b.click();
                    } catch {}
                    try {
                        const { useEcadStore } = await import('../stores/ecadStore');
                        useEcadStore.getState().closeProject?.();
                    } catch {}
                    (window as any).__arcEcadProjectRoot__ = '';
                    (window as any).__arcActiveProjectPath__ = '';
                }
                return { cleared: true, target: normalized, sessionId };
            }
            if (normalized === 'main') {
                window.dispatchEvent(new CustomEvent('arc-new-chat'));
                return { cleared: true, target: 'main' };
            }
            const btns = Array.from(document.querySelectorAll<HTMLButtonElement>('button[data-tooltip-below="Clear Chat"]'));
            for (const b of btns) b.click();
            window.dispatchEvent(new CustomEvent('arc-new-chat'));
            return { cleared: true, target: 'all', clickedButtons: btns.length };
        },
        executeTool: async (toolName: string, args: any) => {
            const { executeTool } = await import('../services/tool_executor');
            return await executeTool(toolName, args);
        },
        version: '1.1.0'
    };

    if (import.meta.hot) {
        import.meta.hot.on('harness:send_ui_chat', (data: { text?: string }) => {
            const text = String(data?.text || '').trim();
            if (!text) return;
            if (!document.querySelector('#chat-input-box')) {
                window.dispatchEvent(new CustomEvent('arc-open-chat'));
            }
            window.dispatchEvent(new CustomEvent('chat-prefill-input', {
                detail: { text, replace: true, autoSend: true }
            }));
        });

        import.meta.hot.on('harness:request', async (data: { id: string; endpoint: string; body: any }) => {
            try {
                if (data.endpoint === 'tools') {
                    const result = getActiveToolsInfo(Boolean(data.body?.allTools));
                    import.meta.hot.send('harness:response', { id: data.id, payload: result });
                } else if (data.endpoint === 'execute_tool') {
                    const native = Boolean((window as any).__TAURI_INTERNALS__?.invoke);
                    if (data.body?.requireNative && (!native || !document.getElementById('root')?.childElementCount ||
                        document.querySelector('vite-error-overlay'))) {
                        import.meta.hot.send('harness:response', {
                            id: data.id, payload: { status: 'error', error: 'Arc IDE renderer is unavailable.' }
                        });
                        return;
                    }
                    const { executeTool } = await import('../services/tool_executor');
                    const started = performance.now();
                    const result = await executeTool(data.body?.toolName, data.body?.args || {});
                    import.meta.hot.send('harness:response', {
                        id: data.id, payload: {
                            status: isExplicitToolErrorText(result) ? 'error' : 'success',
                            result, native, duration_ms: Math.round(performance.now() - started)
                        }
                    });
                } else if (data.endpoint === 'chat') {
                    const result = await executeHarnessChatTurn(data.body || {});
                    import.meta.hot.send('harness:response', { id: data.id, payload: result });
                } else if (data.endpoint === 'clear_chat') {
                    const result = await (window as any).__arcHarness__.clearChat(data.body?.target);
                    import.meta.hot.send('harness:response', { id: data.id, payload: result });
                } else if (data.endpoint === 'select_model') {
                    const { useModelStore } = await import('../store/ModelStore');
                    const targetModel = data.body?.modelId || 'minimax/minimax-m3.1-flash:free';
                    useModelStore.getState().setSelectedModel(targetModel);
                    import.meta.hot.send('harness:response', { id: data.id, payload: { success: true, selectedModel: targetModel } });
                } else if (data.endpoint === 'read_ui_turn') {
                    const userInput = typeof data.body?.userInput === 'string' ? data.body.userInput.trim() : '';
                    const payload = userInput ? await readHarnessChatTurn({ userInput, exact: true })
                        : { status: 'error', error: 'userInput is required to read a turn.' };
                    import.meta.hot.send('harness:response', { id: data.id, payload });
                } else if (data.endpoint === 'diagnose') {
                    const sendBtn = document.querySelector<HTMLButtonElement>('#chat-send-button');
                    const inputBox = document.querySelector<HTMLTextAreaElement | HTMLInputElement>('#chat-input-box');
                    const [{ adkClient }, { useModelStore }, { auth }, { useEcadStore }, { backgroundTaskManager }] = await Promise.all([
                        import('../services/adk/adkClient'),
                        import('../store/ModelStore'),
                        import('../services/firebase/authInstance'),
                        import('../stores/ecadStore'),
                        import('../services/backgroundTaskManager'),
                    ]);
                    const modelState = useModelStore.getState();
                    const ecadState = useEcadStore.getState();
                    const tasks = backgroundTaskManager.listTasks('all');
                    const runningTasks = tasks.filter(t => t.status === 'running').length;
                    const diag = {
                        windowKind: 'main',
                        hasSendButton: Boolean(sendBtn),
                        isSendDisabled: sendBtn?.disabled ?? null,
                        hasInputBox: Boolean(inputBox),
                        activeSessionId: (window as any).__arcActiveSessionId__ || localStorage.getItem('arc-active-session-id') || localStorage.getItem('activeSessionId'),
                        projectPath: (window as any).__arcActiveProjectPath__ || localStorage.getItem('arc-project-path') || localStorage.getItem('projectPath'),
                        ecadWorkspace: {
                            has_project: Boolean(ecadState.project),
                            project_name: ecadState.project?.name || null,
                            project_root: ecadState.project?.project_root || null,
                            pcb_path: ecadState.project?.pcb_path || null,
                            active_tab: ecadState.activeTab,
                        },
                        backgroundTasks: { total: tasks.length, running: runningTasks },
                        selectedModel: modelState.selectedModel,
                        availableModelsCount: modelState.availableModels.length,
                        availableModels: modelState.availableModels.map(m => ({ id: m.id, name: m.name, provider: m.provider })),
                        adkEngineMode: adkClient.engineMode,
                        adkBaseUrl: adkClient.baseUrl,
                        firebaseUser: Boolean(auth?.currentUser),
                        firebaseEmail: auth?.currentUser?.email || null,
                        hasIdToken: Boolean(
                            await Promise.race([
                                adkClient['getFirebaseIdToken']?.().catch(() => '') || Promise.resolve(''),
                                new Promise<string>((r) => setTimeout(() => r(localStorage.getItem('arc-firebase-id-token') || ''), 1200)),
                            ]) || localStorage.getItem('arc-firebase-id-token')
                        ),
                        recentErrors: capturedErrors.slice(-10),
                        softErrors: (((window as any).__arcSoftErrors__) || []).slice(-20),
                        recentMessages: Array.from(document.querySelectorAll('.chat-node, [data-message-id]')).slice(-5).map(el => el.textContent?.slice(0, 100)),
                        localStorageDump: {
                            'arc-active-session-id': localStorage.getItem('arc-active-session-id'),
                            'activeSessionId': localStorage.getItem('activeSessionId'),
                            'arc-adk-engine-mode': localStorage.getItem('arc-adk-engine-mode'),
                            'adkEngineMode': localStorage.getItem('adkEngineMode'),
                            'arc-adk-api-url': localStorage.getItem('arc-adk-api-url'),
                            'adkApiUrl': localStorage.getItem('adkApiUrl'),
                            'arc-adk-local-url': localStorage.getItem('arc-adk-local-url'),
                            'adkLocalUrl': localStorage.getItem('adkLocalUrl'),
                            'arc-adk-cloud-url': localStorage.getItem('arc-adk-cloud-url'),
                            'adkCloudUrl': localStorage.getItem('adkCloudUrl')
                        }
                    };
                    import.meta.hot.send('harness:response', { id: data.id, payload: diag });
                } else if (data.endpoint === 'ensure_auth') {
                    const { invoke } = await import('@tauri-apps/api/core');
                    const homeDir = await invoke<string>('get_home_dir');
                    const sep = homeDir.includes('\\') ? '\\' : '/';
                    const sessionPath = `${homeDir}${sep}.arc${sep}auth_session.json`;
                    const raw = await invoke<string>('read_file_legacy', { path: sessionPath });
                    if (raw && raw.trim()) {
                        const parsed = JSON.parse(raw.trim());
                        const tokenInfo = decodeJwtExpiry(parsed.firebaseToken);
                        localStorage.setItem('arc-auth-user-json', raw.trim());
                        localStorage.setItem('aura-auth-user-json', raw.trim());
                        localStorage.setItem('arc-user-id', parsed.uid);
                        localStorage.setItem('arc-user-email', parsed.email || '');
                        localStorage.setItem('userId', parsed.uid);
                        localStorage.setItem('userEmail', parsed.email || '');
                        if (parsed.firebaseToken && !tokenInfo.expired) {
                            localStorage.setItem('arc-firebase-id-token', parsed.firebaseToken);
                        } else if (tokenInfo.expired) {
                            localStorage.removeItem('arc-firebase-id-token');
                        }
                        localStorage.setItem('arc-agent-autonomy', 'autonomous');
                        window.dispatchEvent(new Event('storage'));
                        import.meta.hot.send('harness:response', {
                            id: data.id,
                            payload: {
                                success: !tokenInfo.expired,
                                expired: tokenInfo.expired,
                                expires_at: tokenInfo.expires_at,
                                restored: parsed,
                            }
                        });
                    } else {
                        import.meta.hot.send('harness:response', { id: data.id, payload: { success: false, reason: 'No auth_session.json' } });
                    }
                } else {
                    import.meta.hot.send('harness:response', {
                        id: data.id,
                        payload: { error: `Unknown endpoint: ${data.endpoint}` }
                    });
                }
            } catch (err: any) {
                import.meta.hot.send('harness:response', {
                    id: data.id,
                    payload: { error: err?.message || String(err) }
                });
            }
        });
    }

    console.log('[DevHarnessBridge] Initialized window.__arcHarness__ and HMR listener');
}

export async function harnessExecuteTool(toolName: string, args: Record<string, any> = {}): Promise<string> {
    const { executeTool } = await import('../services/tool_executor');
    return await executeTool(toolName, args);
}

if (typeof window !== 'undefined') initDevHarness();

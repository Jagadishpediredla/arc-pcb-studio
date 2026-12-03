import { syncModelsFromCloud } from '../../modelStore';
import { getCompatStorage } from '../../../utils/arcStorage';
import { AdkEndpointManager, parseHttpRetryAfterMs } from './adkEndpointManager';
import { CompanionStreamSocket } from './companionStreamSocket';
import {
    AdkConnectionState,
    AdkConnectionListener,
    AdkGlobalEventListener,
    TenantIdentity,
} from './adkTypes';

export class AdkSocketManager {
    public endpointManager: AdkEndpointManager;
    private connectionState: AdkConnectionState = 'idle';
    private connectionListeners: Set<AdkConnectionListener> = new Set();
    private eventListeners = new Map<string, Set<AdkGlobalEventListener>>();
    private reconnectTimeout: any = null;
    private wsReconnectTimeout: any = null;
    private isGlobalConnecting = false;
    private globalReconnectAttempts = 0;
    private wsReconnectAttempts = 0;
    private rapidCleanCloseCount = 0;
    private disposed = false;
    private ws: WebSocket | null = null;
    private globalEventsAbortController: AbortController | null = null;
    private companionStream: CompanionStreamSocket;
    private readonly handleOffline = () => this.updateConnectionState('offline');
    private readonly handleOnline = () => {
        if (this.connectionState === 'offline') {
            this.updateConnectionState('idle');
        }
    };

    constructor(endpointManager: AdkEndpointManager) {
        this.endpointManager = endpointManager;
        this.companionStream = new CompanionStreamSocket(endpointManager, (type, payload) => this.emitEvent(type, payload));

        if (typeof window !== 'undefined') {
            window.addEventListener('offline', this.handleOffline);
            window.addEventListener('online', this.handleOnline);
        }
    }

    public dispose(): void {
        this.disposed = true;
        if (typeof window !== 'undefined') {
            window.removeEventListener('offline', this.handleOffline);
            window.removeEventListener('online', this.handleOnline);
        }
        if (this.ws) {
            try {
                this.ws.onclose = null;
                this.ws.close();
            } catch {}
            this.ws = null;
        }
        if (this.wsReconnectTimeout) {
            clearTimeout(this.wsReconnectTimeout);
            this.wsReconnectTimeout = null;
        }
        if (this.reconnectTimeout) {
            clearTimeout(this.reconnectTimeout);
            this.reconnectTimeout = null;
        }
        if (this.globalEventsAbortController) {
            this.globalEventsAbortController.abort();
            this.globalEventsAbortController = null;
        }
        this.connectionListeners.clear();
        this.eventListeners.clear();
    }

    public addConnectionListener(listener: AdkConnectionListener): () => void {
        this.connectionListeners.add(listener);
        listener(this.connectionState);
        return () => this.connectionListeners.delete(listener);
    }

    /** Alias for addConnectionListener — preferred for React hook usage */
    public onConnectionStateChange(listener: AdkConnectionListener): () => void {
        return this.addConnectionListener(listener);
    }

    /** Current connection state (read-only) */
    public get currentConnectionState(): AdkConnectionState {
        return this.connectionState;
    }

    public onEvent(eventType: string, listener: AdkGlobalEventListener): () => void {
        if (!eventType) return () => { };
        const set = this.eventListeners.get(eventType) || new Set<AdkGlobalEventListener>();
        set.add(listener);
        this.eventListeners.set(eventType, set);
        return () => {
            const current = this.eventListeners.get(eventType);
            if (current) {
                current.delete(listener);
                if (current.size === 0) this.eventListeners.delete(eventType);
            }
        };
    }

    public emitEvent(eventType: string, payload: any) {
        if (!eventType) return;
        const listeners = this.eventListeners.get(eventType);
        if (!listeners || listeners.size === 0) return;
        listeners.forEach((listener) => {
            try {
                listener(payload);
            } catch (err) {
                console.error(`[AdkClient] Event listener error (${eventType})`, err);
            }
        });
    }

    public updateConnectionState(state: AdkConnectionState) {
        if (this.connectionState !== state) {
            this.connectionState = state;
            this.connectionListeners.forEach(l => l(state));
        }
    }

    private buildWebSocketUrl(): string {
        const base = this.endpointManager.baseUrl;
        if (base.startsWith('https://')) {
            return base.replace(/^https:\/\//, 'wss://') + '/v1/ws';
        }
        return base.replace(/^http:\/\//, 'ws://') + '/v1/ws';
    }

    private companionActive = false;

    public isCompanionActive(): boolean {
        return (
            this.companionStream.isActive() ||
            (this.companionActive && !!this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING))
        );
    }

    public getActiveCompanionStreamId(): string | null {
        return this.companionStream.getActiveStreamId();
    }

    public sendRawFrame(type: string, payload: any = {}): boolean {
        if (this.ws && this.ws.readyState === WebSocket.OPEN) {
            try {
                this.ws.send(JSON.stringify({ type, payload }));
                return true;
            } catch (err) {
                console.warn('[AdkClient] Failed to send WS frame:', err);
            }
        }
        return false;
    }

    public sendCompanionFrame(type: string, payload: any = {}): boolean {
        if (this.companionStream.isActive()) {
            return this.companionStream.sendFrame(type, payload);
        }
        if (!this.isCompanionActive()) return false;
        return this.sendRawFrame(type, payload);
    }

    public sendSystemEvent(event: string, payload: any = {}): boolean {
        return this.sendRawFrame('system', { event, ...payload });
    }

    public connectCompanionStream(streamId: string, overrideIdentity?: TenantIdentity): Promise<boolean> {
        return this.companionStream.connect(streamId, overrideIdentity);
    }

    public closeCompanionStream(streamId?: string, reason: string = 'stream_complete'): void {
        this.companionStream.close(streamId, reason);
    }

    public notifyDesktopCompanionStream(streamId: string, projectId: string, sessionId: string): Promise<boolean> {
        return this.companionStream.notifyDesktopStream(streamId, projectId, sessionId);
    }

    public async connectGlobalSocket(identity: TenantIdentity) {
        if (typeof WebSocket === 'undefined') return;
        // Zero permanent Cloud Run sockets when idle: Cloud Run uses ephemeral per-stream sockets via connectCompanionStream()
        if (this.endpointManager.isCloudBackend()) {
            return;
        }
        if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) {
            return;
        }

        const token = await this.endpointManager.getFirebaseIdToken();
        const query = new URLSearchParams();
        if (token) query.set('auth_token', token);
        if (identity.userId) query.set('user_id', identity.userId);
        query.set('client_type', 'desktop');
        if (this.endpointManager.deviceId) query.set('device_id', this.endpointManager.deviceId);
        const wsUrl = `${this.buildWebSocketUrl()}?${query.toString()}`;
        try {
            this.ws = new WebSocket(wsUrl);
        } catch {
            return;
        }

        this.ws.onopen = () => {
            this.wsReconnectAttempts = 0;
            try {
                this.ws?.send(JSON.stringify({ type: 'system', payload: { event: 'connected' } }));

                // Push initial desktop state to server on connection
                const activeProj = getCompatStorage('projectId');
                const activeSess = getCompatStorage('activeSessionId');
                const activeLoc = getCompatStorage('location');
                if (activeProj && activeSess) {
                    const label = activeLoc ? activeLoc.split('/').filter(Boolean).pop() || activeProj : activeProj;
                    this.ws?.send(JSON.stringify({
                        type: 'system',
                        payload: {
                            event: 'desktop_active_state',
                            project_id: activeProj,
                            session_id: activeSess,
                            project_name: label
                        }
                    }));
                }
            } catch {
                // ignore
            }
        };

        this.ws.onmessage = (event) => {
            try {
                const payload = JSON.parse(String(event.data || '{}'));
                const eventType = String(payload?.type || '').trim();
                if (!eventType) return;

                // Handle system query for active state
                if (eventType === 'system') {
                    const sysEvent = payload?.payload?.event || payload?.event;
                    if (sysEvent === 'query_desktop_active_state') {
                        const activeProj = getCompatStorage('projectId');
                        const activeSess = getCompatStorage('activeSessionId');
                        const activeLoc = getCompatStorage('location');
                        if (activeProj && activeSess) {
                            const label = activeLoc ? activeLoc.split('/').filter(Boolean).pop() || activeProj : activeProj;
                            this.sendSystemEvent('desktop_active_state', {
                                is_online: true,
                                project_id: activeProj,
                                session_id: activeSess,
                                project_name: label
                            });
                        }
                    } else if (sysEvent === 'companion_connected' || (sysEvent === 'mobile_status' && payload?.payload?.connected === true)) {
                        this.companionActive = true;
                    } else if (sysEvent === 'companion_disconnected' || sysEvent === 'companion_close' || (sysEvent === 'mobile_status' && payload?.payload?.connected === false)) {
                        this.companionActive = false;
                    }
                }

                this.emitEvent(eventType, payload);
            } catch {
                // ignore non-json messages
            }
        };

        this.ws.onclose = () => {
            this.ws = null;
            this.companionActive = false;
            if (this.wsReconnectTimeout) {
                clearTimeout(this.wsReconnectTimeout);
                this.wsReconnectTimeout = null;
            }
            if (this.disposed) return;
            const resolved = this.endpointManager.resolveIdentity({});
            if (resolved.userId && resolved.userId !== 'anonymous') {
                this.wsReconnectAttempts = Math.min(this.wsReconnectAttempts + 1, 6);
                const delay = Math.min(30000, Math.round(2000 * Math.pow(1.8, this.wsReconnectAttempts - 1))) + Math.floor(Math.random() * 500);
                this.wsReconnectTimeout = setTimeout(() => {
                    this.wsReconnectTimeout = null;
                    if (!this.disposed) {
                        void this.connectGlobalSocket(this.endpointManager.resolveIdentity({}));
                    }
                }, delay);
            }
        };

        this.ws.onerror = () => {
            // onclose handles cleanup
        };
    }

    public disconnectGlobalEvents() {
        if (this.globalEventsAbortController) {
            try { this.globalEventsAbortController.abort(); } catch { }
            this.globalEventsAbortController = null;
        }
        this.isGlobalConnecting = false;
        this.companionActive = false;
        this.companionStream.close(undefined, 'desktop_closed');
        if (this.ws) {
            try {
                if (this.ws.readyState === WebSocket.OPEN) {
                    this.ws.send(JSON.stringify({ type: 'system', payload: { event: 'desktop_disconnected', reason: 'desktop_closed' } }));
                }
                this.ws.onclose = null;
                this.ws.close();
            } catch { }
            this.ws = null;
        }
        if (this.reconnectTimeout) {
            clearTimeout(this.reconnectTimeout);
            this.reconnectTimeout = null;
        }
        if (this.wsReconnectTimeout) {
            clearTimeout(this.wsReconnectTimeout);
            this.wsReconnectTimeout = null;
        }
        this.updateConnectionState('idle');
        console.log('[AdkClient] Disconnected global events (Cloud Run dormant: 0 active requests).');
    }

    public async connectGlobalEvents(force: boolean = false) {
        // Cloud Run Serverless Policy: Zero permanent SSE/WS connections held open when idle
        if (this.endpointManager.isCloudBackend()) {
            this.updateConnectionState('idle');
            this.isGlobalConnecting = false;
            return;
        }

        // Only skip if already connected or currently connecting without force
        if (!force && (this.connectionState === 'connected' || this.isGlobalConnecting)) return;

        if (force) {
            if (this.globalEventsAbortController) {
                try { this.globalEventsAbortController.abort(); } catch { }
                this.globalEventsAbortController = null;
            }
            this.isGlobalConnecting = false;
            if (this.ws) {
                try {
                    this.ws.onclose = null;
                    this.ws.close();
                } catch { }
                this.ws = null;
            }
            if (this.reconnectTimeout) {
                clearTimeout(this.reconnectTimeout);
                this.reconnectTimeout = null;
            }
            if (this.wsReconnectTimeout) {
                clearTimeout(this.wsReconnectTimeout);
                this.wsReconnectTimeout = null;
            }
            // Keep existing error state while reconnecting so UI does not oscillate 'engine-down' <-> 'connected'.
            if (this.connectionState !== 'error') {
                this.updateConnectionState('connecting');
            }
        }

        if (this.isGlobalConnecting) return;
        this.isGlobalConnecting = true;

        const connect = async () => {
            if (typeof navigator !== 'undefined' && navigator.onLine === false) {
                this.updateConnectionState('offline');
                this.isGlobalConnecting = false;
                return;
            }

            if (this.connectionState !== 'connected') {
                this.updateConnectionState('connecting');
            }
            try {
                await this.endpointManager.autoDiscoverActiveEndpoint();

                if (this.globalEventsAbortController) {
                    try { this.globalEventsAbortController.abort(); } catch { }
                }
                this.globalEventsAbortController = new AbortController();

                const identity = this.endpointManager.resolveIdentity({});
                const sseUrl = `${this.endpointManager.baseUrl}/v1/events/global`;
                const sseBaseHeaders = {
                    ...this.endpointManager.buildHeaders(identity),
                    Accept: 'text/event-stream',
                };
                let res = await fetch(sseUrl, {
                    signal: this.globalEventsAbortController.signal,
                    headers: await this.endpointManager.withAuthHeaders(sseBaseHeaders)
                });

                // Retry once on HTTP 401 with forced Firebase ID token refresh
                if (res.status === 401) {
                    const refreshedHeaders = await this.endpointManager.withAuthHeaders(sseBaseHeaders, true);
                    if (refreshedHeaders['authorization'] || refreshedHeaders['Authorization']) {
                        res = await fetch(sseUrl, {
                            signal: this.globalEventsAbortController.signal,
                            headers: refreshedHeaders
                        });
                    }
                }

                if (!res.ok || !res.body) {
                    let errText = '';
                    try { errText = await res.text(); } catch { }
                    const sseErr: any = new Error(`Global SSE HTTP ${res.status}: ${errText}`);
                    sseErr.status = res.status;
                    sseErr.retryAfterMs = parseHttpRetryAfterMs(res.headers, 30000);
                    throw sseErr;
                }

                const connectedAt = Date.now();
                this.updateConnectionState('connected');
                this.globalReconnectAttempts = 0;
                void syncModelsFromCloud(this.endpointManager.baseUrl);
                void this.connectGlobalSocket(identity);

                const reader = res.body.getReader();
                const decoder = new TextDecoder('utf-8');
                let buffer = '';

                let readResult = await reader.read();
                while (!readResult.done) {
                    buffer += decoder.decode(readResult.value, { stream: true }).replace(/\r\n/g, '\n');

                    let blockEnd = buffer.indexOf('\n\n');
                    while (blockEnd >= 0) {
                        const block = buffer.slice(0, blockEnd);
                        buffer = buffer.slice(blockEnd + 2);

                        const { eventType, data } = this.endpointManager.parseSSEBlock(block);
                        if (eventType === 'connected') {
                            this.updateConnectionState('connected');
                        }
                        if (eventType) {
                            const parsed = this.endpointManager.safeJson<any>(data);
                            if (eventType === 'rag:status') {
                                this.emitEvent('rag:status', parsed ?? data);
                            } else {
                                this.emitEvent(eventType, parsed ?? data);
                            }
                        }

                        blockEnd = buffer.indexOf('\n\n');
                    }

                    readResult = await reader.read();
                }

                console.log('[AdkClient] Global SSE stream closed cleanly by proxy/server. Reconnecting silently in the background.');
                this.isGlobalConnecting = false;
                if (this.disposed) return;

                // Guard against thundering-herd rapid-close storms (<5s lifetime applies exponential backoff + jitter)
                const lifetimeMs = Date.now() - connectedAt;
                let cleanReconnectMs: number;
                if (lifetimeMs < 5000) {
                    this.rapidCleanCloseCount = Math.min(this.rapidCleanCloseCount + 1, 6);
                    cleanReconnectMs = Math.min(15000, Math.round(500 * Math.pow(2, this.rapidCleanCloseCount - 1))) + Math.floor(Math.random() * 250);
                } else {
                    this.rapidCleanCloseCount = 0;
                    cleanReconnectMs = 250 + Math.floor(Math.random() * 200);
                }

                if (this.reconnectTimeout) clearTimeout(this.reconnectTimeout);
                this.reconnectTimeout = setTimeout(() => {
                    if (!this.disposed && (typeof navigator === 'undefined' || navigator.onLine !== false)) {
                        this.connectGlobalEvents(true);
                    }
                }, cleanReconnectMs);
                return;
            } catch (err: any) {
                if (err?.name === 'AbortError' || String(err).includes('aborted') || String(err).includes('AbortError')) {
                    console.log('[AdkClient] Global SSE connection was aborted intentionally.');
                    return;
                }
                this.updateConnectionState('error');
                this.isGlobalConnecting = false;
                if (this.disposed) return;

                const isLocal = this.endpointManager.engineMode === 'local';
                this.globalReconnectAttempts = Math.min(this.globalReconnectAttempts + 1, isLocal ? 5 : 6);
                const computedDelay = isLocal
                    ? Math.min(30000, 2000 * Math.pow(1.8, this.globalReconnectAttempts))
                    : Math.min(30000, Math.pow(1.8, this.globalReconnectAttempts) * 1000) + (Math.random() * 500);
                const delay = err?.retryAfterMs > 0 ? Math.max(err.retryAfterMs, 500) : computedDelay;

                if (this.reconnectTimeout) clearTimeout(this.reconnectTimeout);
                this.reconnectTimeout = setTimeout(() => {
                    if (!this.disposed && (typeof navigator === 'undefined' || navigator.onLine !== false)) {
                        this.connectGlobalEvents(true);
                    }
                }, delay);
            }
        };

        void connect();
    }

    public async reconnect(onEngineChanged?: () => Promise<void>) {
        console.log('[AdkClient] Reconnecting due to engine configuration change...');
        if (this.ws) {
            try {
                this.ws.onclose = null;
                this.ws.close();
            } catch (e) {
                console.error('[AdkClient] Error closing WebSocket during reconnect:', e);
            }
            this.ws = null;
        }
        if (this.wsReconnectTimeout) {
            clearTimeout(this.wsReconnectTimeout);
            this.wsReconnectTimeout = null;
        }
        if (this.reconnectTimeout) {
            clearTimeout(this.reconnectTimeout);
            this.reconnectTimeout = null;
        }
        this.isGlobalConnecting = false;
        this.updateConnectionState('idle');

        if (typeof window !== 'undefined') {
            const currentMode = this.endpointManager.engineMode;
            window.dispatchEvent(new CustomEvent('arc-engine-mode-changed', {
                detail: { mode: currentMode, baseUrl: this.endpointManager.baseUrl }
            }));
        }

        if (onEngineChanged) {
            void onEngineChanged().catch(() => { });
        }

        await this.connectGlobalEvents(true);
    }
}

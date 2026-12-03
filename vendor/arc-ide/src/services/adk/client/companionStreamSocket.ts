import { AdkEndpointManager } from './adkEndpointManager';
import { TenantIdentity } from './adkTypes';

export interface CompanionStreamSocketOptions {
    connectTimeoutMs?: number;
    notifyTimeoutMs?: number;
    maxPendingFrames?: number;
}

export class CompanionStreamSocket {
    private static readonly DEFAULT_CONNECT_TIMEOUT_MS = 5000;
    private static readonly DEFAULT_NOTIFY_TIMEOUT_MS = 5000;
    private static readonly DEFAULT_MAX_PENDING_FRAMES = 128;

    private ws: WebSocket | null = null;
    private companionActive = false;
    private activeStreamId: string | null = null;
    private pendingFrames: string[] = [];
    private closeTimer: ReturnType<typeof setTimeout> | null = null;
    private connectTimer: ReturnType<typeof setTimeout> | null = null;
    private readonly connectTimeoutMs: number;
    private readonly notifyTimeoutMs: number;
    private readonly maxPendingFrames: number;

    constructor(
        private endpointManager: AdkEndpointManager,
        private emitEvent: (eventType: string, payload: any) => void,
        options: CompanionStreamSocketOptions = {},
    ) {
        this.connectTimeoutMs = Math.max(50, options.connectTimeoutMs ?? CompanionStreamSocket.DEFAULT_CONNECT_TIMEOUT_MS);
        this.notifyTimeoutMs = Math.max(50, options.notifyTimeoutMs ?? CompanionStreamSocket.DEFAULT_NOTIFY_TIMEOUT_MS);
        this.maxPendingFrames = Math.max(1, options.maxPendingFrames ?? CompanionStreamSocket.DEFAULT_MAX_PENDING_FRAMES);
    }

    private clearConnectTimer(): void {
        if (this.connectTimer) {
            clearTimeout(this.connectTimer);
            this.connectTimer = null;
        }
    }

    private buildWebSocketUrl(): string {
        const base = this.endpointManager.baseUrl;
        if (base.startsWith('https://')) {
            return base.replace(/^https:\/\//, 'wss://') + '/v1/ws';
        }
        return base.replace(/^http:\/\//, 'ws://') + '/v1/ws';
    }

    public isActive(): boolean {
        return (
            this.companionActive &&
            !!this.ws &&
            (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)
        );
    }

    public getActiveStreamId(): string | null {
        return this.activeStreamId;
    }

    public sendFrame(type: string, payload: any = {}): boolean {
        if (!this.isActive() || !this.ws) return false;
        const serialized = JSON.stringify({ type, payload });
        if (this.ws.readyState === WebSocket.OPEN) {
            try {
                this.ws.send(serialized);
                return true;
            } catch (err) {
                console.warn('[AdkClient] Failed to send companion stream frame:', err);
            }
        } else if (this.ws.readyState === WebSocket.CONNECTING) {
            if (this.pendingFrames.length >= this.maxPendingFrames) {
                this.pendingFrames.shift();
            }
            this.pendingFrames.push(serialized);
            return true;
        }
        return false;
    }

    public async connect(streamId: string, overrideIdentity?: TenantIdentity): Promise<boolean> {
        if (typeof WebSocket === 'undefined') return false;
        const cleanStreamId = String(streamId || '').trim();
        if (!cleanStreamId) return false;

        if (this.closeTimer) {
            clearTimeout(this.closeTimer);
            this.closeTimer = null;
        }

        if (
            this.ws &&
            this.activeStreamId === cleanStreamId &&
            (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)
        ) {
            this.companionActive = true;
            return true;
        }

        this.clearConnectTimer();
        if (this.ws) {
            try {
                this.ws.onclose = null;
                this.ws.close(1000, 'switch_stream');
            } catch { }
            this.ws = null;
        }

        const identity = this.endpointManager.resolveIdentity(overrideIdentity || {});
        const resolvedUserId = String(identity.userId || '').trim();
        if (!resolvedUserId || resolvedUserId === 'anonymous') {
            return false;
        }

        const token = await this.endpointManager.getFirebaseIdToken();
        const query = new URLSearchParams();
        if (token) query.set('auth_token', token);
        query.set('user_id', resolvedUserId);
        query.set('client_type', 'desktop');
        query.set('stream_id', cleanStreamId);
        if (this.endpointManager.deviceId) query.set('device_id', this.endpointManager.deviceId);

        this.activeStreamId = cleanStreamId;
        this.companionActive = true;
        this.pendingFrames = [];

        return new Promise<boolean>((resolve) => {
            let settled = false;
            const settle = (ok: boolean) => {
                if (settled) return;
                settled = true;
                this.clearConnectTimer();
                resolve(ok);
            };

            const wsUrl = `${this.buildWebSocketUrl()}?${query.toString()}`;
            let ws: WebSocket;
            try {
                ws = new WebSocket(wsUrl);
            } catch {
                this.companionActive = false;
                this.activeStreamId = null;
                settle(false);
                return;
            }
            this.ws = ws;

            this.connectTimer = setTimeout(() => {
                this.connectTimer = null;
                if (settled) return;
                if (this.ws === ws) {
                    this.ws = null;
                    this.companionActive = false;
                    this.activeStreamId = null;
                    this.pendingFrames = [];
                }
                try {
                    ws.onopen = null;
                    ws.onclose = null;
                    ws.onerror = null;
                    ws.close(1000, 'connect_timeout');
                } catch { }
                settle(false);
            }, this.connectTimeoutMs);

            ws.onopen = () => {
                if (this.ws !== ws) {
                    settle(false);
                    return;
                }
                this.companionActive = true;
                try {
                    ws.send(JSON.stringify({
                        type: 'system',
                        payload: { event: 'desktop_stream_ready', stream_id: cleanStreamId }
                    }));
                    while (this.pendingFrames.length > 0) {
                        const raw = this.pendingFrames.shift()!;
                        ws.send(raw);
                    }
                } catch { }
                settle(true);
            };

            ws.onmessage = (event) => {
                try {
                    const payload = JSON.parse(String(event.data || '{}'));
                    const eventType = String(payload?.type || '').trim();
                    if (!eventType) return;
                    if (eventType === 'system') {
                        const sysEvent = payload?.payload?.event || payload?.event;
                        if (sysEvent === 'companion_close' || sysEvent === 'companion_disconnected') {
                            this.close(cleanStreamId, 'mobile_closed');
                        }
                    }
                    this.emitEvent(eventType, payload);
                } catch { }
            };

            ws.onclose = () => {
                if (this.ws === ws) {
                    this.ws = null;
                    this.companionActive = false;
                    this.activeStreamId = null;
                    this.pendingFrames = [];
                }
                settle(false);
            };

            ws.onerror = () => {
                settle(false);
            };
        });
    }

    public close(streamId?: string, reason: string = 'stream_complete'): void {
        if (streamId && this.activeStreamId && streamId !== this.activeStreamId) return;
        const targetStream = streamId || this.activeStreamId || '';
        const ws = this.ws;

        this.clearConnectTimer();
        if (this.closeTimer) {
            clearTimeout(this.closeTimer);
            this.closeTimer = null;
        }

        if (ws && ws.readyState === WebSocket.OPEN) {
            try {
                while (this.pendingFrames.length > 0) {
                    ws.send(this.pendingFrames.shift()!);
                }
                ws.send(JSON.stringify({
                    type: 'system',
                    payload: { event: 'stream_complete', stream_id: targetStream, reason }
                }));
            } catch { }
            this.companionActive = false;
            this.activeStreamId = null;
            this.closeTimer = setTimeout(() => {
                this.closeTimer = null;
                try {
                    ws.onclose = null;
                    ws.close(1000, reason);
                } catch { }
                if (this.ws === ws) this.ws = null;
                this.pendingFrames = [];
            }, 60);
            return;
        }

        if (ws) {
            try {
                ws.onclose = null;
                ws.close(1000, reason);
            } catch { }
        }
        this.ws = null;
        this.companionActive = false;
        this.activeStreamId = null;
        this.pendingFrames = [];
    }

    public async notifyDesktopStream(streamId: string, projectId: string, sessionId: string): Promise<boolean> {
        const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
        const timer = controller ? setTimeout(() => controller.abort(), this.notifyTimeoutMs) : null;
        try {
            const identity = this.endpointManager.resolveIdentity({});
            const token = await this.endpointManager.getFirebaseIdToken();
            const headers: Record<string, string> = { 'Content-Type': 'application/json' };
            if (token) headers['Authorization'] = `Bearer ${token}`;
            const res = await fetch(`${this.endpointManager.baseUrl}/v1/companion/desktop_notify`, {
                method: 'POST',
                headers,
                signal: controller?.signal,
                body: JSON.stringify({
                    action: 'stream_started',
                    stream_id: streamId,
                    project_id: projectId,
                    session_id: sessionId,
                    user_id: identity.userId,
                }),
            });
            return res.ok;
        } catch {
            return false;
        } finally {
            if (timer) clearTimeout(timer);
        }
    }
}

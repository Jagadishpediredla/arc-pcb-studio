import { auth } from '../../firebase/authInstance';
import { getCompatStorage, setCompatStorage, removeCompatStorage } from '../../../utils/arcStorage';
import { serverConfig } from '../../serverConfig';
import { telemetryClient } from '../../telemetry/telemetryClient';
import {
    TenantIdentity,
    TenantIdentityRequest,
    DEFAULT_CLOUD_URL,
    CLOUD_CANDIDATE_URLS,
} from './adkTypes';

export function isJwtExpired(token: string, bufferSeconds = 60): boolean {
    if (!token || typeof token !== 'string') return true;
    try {
        const parts = token.split('.');
        if (parts.length < 2) return true;
        let base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
        while (base64.length % 4 !== 0) {
            base64 += '=';
        }
        const json = atob(base64);
        const parsed = JSON.parse(json);
        if (typeof parsed.exp === 'number') {
            return parsed.exp * 1000 <= Date.now() + bufferSeconds * 1000;
        }
        return false;
    } catch {
        return true;
    }
}

export function parseHttpRetryAfterMs(headers: Headers | null | undefined, maxCapMs = 15000): number {
    if (!headers) return 0;
    const msHeader = headers.get('X-Retry-After-Ms') || headers.get('x-retry-after-ms');
    if (msHeader) {
        const ms = Number(msHeader.trim());
        if (Number.isFinite(ms) && ms > 0) return Math.min(Math.round(ms), maxCapMs);
    }
    const retryAfter = headers.get('Retry-After') || headers.get('retry-after');
    if (retryAfter) {
        const trimmed = retryAfter.trim();
        const seconds = Number(trimmed);
        if (Number.isFinite(seconds) && seconds > 0) {
            return Math.min(Math.round(seconds * 1000), maxCapMs);
        }
        const dateMs = Date.parse(trimmed);
        if (Number.isFinite(dateMs)) {
            const delta = dateMs - Date.now();
            if (delta > 0) return Math.min(Math.round(delta), maxCapMs);
        }
    }
    return 0;
}

export class AdkEndpointManager {
    public defaultPort: number = 8080;
    public activeDiscoveredCloudUrl: string | null = null;
    public isDiscoveringEndpoint: boolean = false;
    private discoveryPromise: Promise<string> | null = null;

    constructor(port: number = 8080) {
        this.defaultPort = port;

        // Auto-synchronize engine mode from .env secret configuration if updated
        if (typeof localStorage !== 'undefined') {
            const envMode = ((import.meta.env?.VITE_ADK_ENGINE_MODE as string) || '').toLowerCase().trim();
            if (envMode === 'local' || envMode === 'cloud') {
                const lastEnv = localStorage.getItem('arc-last-env-engine-mode');
                if (lastEnv !== envMode) {
                    setCompatStorage('adkEngineMode', envMode);
                    localStorage.setItem('arc-last-env-engine-mode', envMode);
                }
            }

            // Auto-sanitize legacy or malformed Cloud Run endpoints on instantiation
            const keys = ['adkCloudUrl', 'arc-adk-cloud-url', 'aura-adk-cloud-url', 'adkApiUrl', 'arc-adk-api-url'];
            for (const k of keys) {
                const val = localStorage.getItem(k);
                if (!val) continue;
                const trimmed = val.trim();
                const isLegacy = trimmed.includes('366027813981') || trimmed.includes('gamerz-ai-engine');
                const isMalformed = !/^https?:\/\/[^/\s]+/i.test(trimmed);
                if (isLegacy || isMalformed) {
                    localStorage.setItem(k, DEFAULT_CLOUD_URL);
                }
            }
        }
    }

    public get deviceId(): string {
        let id = getCompatStorage('deviceId');
        if (!id && typeof localStorage !== 'undefined') {
            id = `dev_${Math.random().toString(36).substring(2, 15)}_${Date.now().toString(36)}`;
            setCompatStorage('deviceId', id);
        }
        return id || 'unknown';
    }

    public static get defaultEngineMode(): 'local' | 'cloud' {
        const envMode = ((import.meta.env?.VITE_ADK_ENGINE_MODE as string) || '').toLowerCase().trim();
        if (envMode === 'cloud' || envMode === 'local') {
            return envMode as 'local' | 'cloud';
        }
        return 'local';
    }

    public get engineMode(): 'local' | 'cloud' {
        const stored = getCompatStorage('adkEngineMode');
        if (stored === 'local' || stored === 'cloud') {
            return stored as 'local' | 'cloud';
        }
        return AdkEndpointManager.defaultEngineMode;
    }

    /**
     * Probes candidate Cloud Run endpoints in parallel and automatically selects the responsive instance.
     * Guarantees automatic reconnection even when Cloud Run is redeployed or URL changes.
     */
    public async autoDiscoverActiveEndpoint(): Promise<string> {
        const mode = this.engineMode;
        if (mode === 'local') {
            return this.baseUrl;
        }

        if (this.activeDiscoveredCloudUrl) {
            return this.activeDiscoveredCloudUrl;
        }

        if (this.discoveryPromise) {
            return this.discoveryPromise;
        }

        this.isDiscoveringEndpoint = true;
        this.discoveryPromise = (async () => {
            const controllers: AbortController[] = [];
            try {
                const customUrl = getCompatStorage('adkCloudUrl');
                const candidateList = [
                    ...(customUrl && /^https?:\/\//i.test(customUrl.trim()) && !customUrl.includes('366027813981') && !customUrl.includes('gamerz-ai-engine') ? [customUrl.trim()] : []),
                    ...CLOUD_CANDIDATE_URLS
                ];
                const uniqueCandidates = Array.from(new Set(candidateList.map(u => u.replace(/\/+$/, ''))));
                if (uniqueCandidates.length === 0) {
                    return DEFAULT_CLOUD_URL;
                }

                // True first-healthy-wins parallel race: resolves immediately on first healthy /health and aborts remaining probes.
                const working = await new Promise<string | null>((resolve) => {
                    let settled = false;
                    let remaining = uniqueCandidates.length;

                    const finish = (winner: string | null) => {
                        if (settled) return;
                        settled = true;
                        for (const ctrl of controllers) {
                            try { ctrl.abort(); } catch { }
                        }
                        resolve(winner);
                    };

                    for (const candidate of uniqueCandidates) {
                        const controller = new AbortController();
                        controllers.push(controller);
                        const timeoutId = setTimeout(() => controller.abort(), 15000);

                        fetch(`${candidate}/health`, { signal: controller.signal })
                            .then(async (res) => {
                                clearTimeout(timeoutId);
                                if (res.ok) {
                                    const data = await res.json().catch(() => null);
                                    if (data && (data.status === 'healthy' || data.services)) {
                                        finish(candidate);
                                        return;
                                    }
                                }
                            })
                            .catch(() => {
                                clearTimeout(timeoutId);
                            })
                            .finally(() => {
                                remaining--;
                                if (!settled && remaining <= 0) {
                                    finish(null);
                                }
                            });
                    }
                });

                if (working) {
                    console.log(`[AdkClient] Auto-discovered responsive Cloud Run endpoint: ${working}`);
                    this.activeDiscoveredCloudUrl = working;
                    setCompatStorage('adkCloudUrl', working);
                    return working;
                }
            } catch (e) {
                console.warn('[AdkClient] Cloud endpoint discovery error:', e);
            } finally {
                this.isDiscoveringEndpoint = false;
                this.discoveryPromise = null;
            }

            // Do not permanently cache DEFAULT_CLOUD_URL when all probes failed so subsequent calls can re-discover.
            return DEFAULT_CLOUD_URL;
        })();

        return this.discoveryPromise;
    }

    public get baseUrl(): string {
        return serverConfig.getActiveBaseUrl();
    }

    public isCloudBackend(): boolean {
        return serverConfig.isCloudBackend();
    }

    public async getFirebaseIdToken(forceRefresh: boolean = false): Promise<string> {
        try {
            const user = auth.currentUser;
            if (user) {
                if (forceRefresh) {
                    const freshToken = await user.getIdToken(true);
                    if (freshToken) setCompatStorage('firebaseIdToken', freshToken);
                    return freshToken;
                }
                const token = await user.getIdToken();
                if (!isJwtExpired(token)) {
                    setCompatStorage('firebaseIdToken', token);
                    return token;
                }
                const freshToken = await user.getIdToken(true);
                setCompatStorage('firebaseIdToken', freshToken);
                return freshToken;
            }
            if (forceRefresh) {
                removeCompatStorage('firebaseIdToken');
                return '';
            }
            const stored = getCompatStorage('firebaseIdToken') || '';
            if (stored && isJwtExpired(stored)) {
                removeCompatStorage('firebaseIdToken');
                return '';
            }
            return stored;
        } catch {
            const stored = getCompatStorage('firebaseIdToken') || '';
            if (stored && isJwtExpired(stored)) {
                removeCompatStorage('firebaseIdToken');
                return '';
            }
            return stored;
        }
    }

    public async withAuthHeaders(headersInit?: HeadersInit, forceRefresh: boolean = false): Promise<Record<string, string>> {
        const headers = new Headers(headersInit || {});
        const token = await this.getFirebaseIdToken(forceRefresh);
        if (token) {
            headers.set('Authorization', `Bearer ${token}`);
        } else if (forceRefresh) {
            headers.delete('Authorization');
        }
        if (!headers.has('X-Arc-Telemetry')) {
            const tele = telemetryClient.consumeHeaderContext();
            if (tele) headers.set('X-Arc-Telemetry', tele);
        }
        return Object.fromEntries(headers.entries());
    }

    public resolveIdentity(request: TenantIdentityRequest): TenantIdentity {
        const userId = request.userId
            || (typeof localStorage !== 'undefined' ? getCompatStorage('userId') : '')
            || 'anonymous';
        const userEmail = request.userEmail
            || (typeof localStorage !== 'undefined' ? getCompatStorage('userEmail') : undefined);
        const projectId = request.projectId
            || (typeof localStorage !== 'undefined' ? getCompatStorage('projectId') : '')
            || 'root';
        const sessionId = request.sessionId;
        const location = request.location
            || (typeof localStorage !== 'undefined' ? getCompatStorage('location') : undefined);
        let deviceId = request.deviceId;
        if (!deviceId && typeof localStorage !== 'undefined') {
            deviceId = getCompatStorage('deviceId') || undefined;
            if (!deviceId) {
                deviceId = `dev_${Math.random().toString(36).substring(2, 15)}_${Date.now().toString(36)}`;
                setCompatStorage('deviceId', deviceId);
            }
        }
        return {
            userId,
            userEmail,
            projectId,
            sessionId,
            location,
            deviceId: deviceId || 'unknown',
            clientType: request.clientType || 'desktop',
        };
    }

    public buildHeaders(identity: TenantIdentity): Record<string, string> {
        const headers: Record<string, string> = {
            'Content-Type': 'application/json',
            'x-user-id': identity.userId,
            'x-project-id': identity.projectId,
            'x-device-id': identity.deviceId,
            'x-client-type': identity.clientType || 'desktop',
        };
        if (identity.sessionId) {
            headers['x-session-id'] = identity.sessionId;
        }
        if (identity.userEmail) {
            headers['x-user-email'] = identity.userEmail;
        }
        if (identity.location) {
            headers['x-location'] = identity.location;
        }
        return headers;
    }

    public buildChatHeaders(identity: TenantIdentity, extra: Record<string, string> = {}): Record<string, string> {
        const headers: Record<string, string> = {
            ...this.buildHeaders(identity),
            ...extra,
        };

        if (typeof localStorage !== 'undefined') {
            const oidcIss = getCompatStorage('arc_oidc_iss');
            const oidcSub = getCompatStorage('arc_oidc_sub');
            if (oidcIss && oidcSub) {
                headers['x-arc-auth-provider'] = 'workforce_identity_federation';
                headers['x-arc-oidc-iss'] = oidcIss;
                headers['x-arc-oidc-sub'] = oidcSub;
            }
        }

        return headers;
    }

    public parseHeaderInt(value: string | null, fallback: number = 0): number {
        if (!value) return fallback;
        const parsed = parseInt(value, 10);
        return Number.isFinite(parsed) ? parsed : fallback;
    }

    public readApiUrlFromEnv(): string {
        try {
            const env = import.meta.env;
            if (typeof env?.VITE_ADK_API_URL === 'string') {
                return env.VITE_ADK_API_URL.trim();
            }
        } catch {
            // Meta env unavailable
        }

        if (typeof process !== 'undefined' && process?.env) {
            const url = process.env.VITE_ADK_API_URL || process.env.REACT_APP_ADK_API_URL;
            if (typeof url === 'string') return url.trim();
        }

        return '';
    }

    public parseSSEBlock(block: string): { eventType: string; data: string; eventId?: string } {
        let eventType = 'message';
        let eventId: string | undefined = undefined;
        const dataLines: string[] = [];

        for (const line of block.split(/\r?\n/)) {
            if (!line || line.startsWith(':')) continue;
            if (line.startsWith('id:')) {
                eventId = line.substring(3).trim();
            } else if (line.startsWith('event:')) {
                eventType = line.substring(6).trim();
            } else if (line.startsWith('data:')) {
                dataLines.push(line.substring(5).trimStart());
            }
        }

        return { eventType, data: dataLines.join('\n'), eventId };
    }

    public safeJson<T>(text: string): T | null {
        try {
            return JSON.parse(text) as T;
        } catch {
            return null;
        }
    }

    public async safeReadText(res: Response): Promise<string> {
        try {
            return (await res.text()).slice(0, 400);
        } catch {
            return res.statusText || 'unknown error';
        }
    }

    public async fetchWithTimeout(url: string, options: RequestInit = {}, timeout = 12000, maxRetries = 1): Promise<Response> {
        let lastError: any = null;
        let lastResponse: Response | null = null;
        let attempt = 0;
        let refreshedAuth = false;
        const externalSignal = options.signal;

        while (attempt <= maxRetries) {
            if (externalSignal?.aborted) {
                throw new DOMException('Aborted', 'AbortError');
            }
            const controller = new AbortController();
            const onExternalAbort = () => controller.abort();
            externalSignal?.addEventListener('abort', onExternalAbort, { once: true });
            const id = setTimeout(() => controller.abort(), timeout);
            let retryDelayMs = 400 * (attempt + 1);

            try {
                const headers = await this.withAuthHeaders(options.headers as HeadersInit | undefined, refreshedAuth);
                const response = await fetch(url, { ...options, headers, signal: controller.signal });
                clearTimeout(id);
                externalSignal?.removeEventListener('abort', onExternalAbort);

                // Retry once on HTTP 401 with a forced Firebase ID token refresh
                if (response.status === 401 && !refreshedAuth) {
                    refreshedAuth = true;
                    const freshHeaders = await this.withAuthHeaders(options.headers as HeadersInit | undefined, true);
                    if (freshHeaders['authorization'] || freshHeaders['Authorization']) {
                        continue;
                    }
                    return response;
                }

                // Honor Retry-After / X-Retry-After-Ms on 429 & 503 overload responses
                if (response.status === 429 || response.status === 503) {
                    lastResponse = response;
                    const hintedMs = parseHttpRetryAfterMs(response.headers, 10000);
                    if (hintedMs > 0) {
                        retryDelayMs = hintedMs;
                    }
                    lastError = new Error(`HTTP ${response.status}: ${response.statusText}`);
                } else if (response.ok || (response.status >= 400 && response.status < 500)) {
                    return response;
                } else {
                    lastResponse = response;
                    lastError = new Error(`HTTP ${response.status}: ${response.statusText}`);
                }
            } catch (err: any) {
                clearTimeout(id);
                externalSignal?.removeEventListener('abort', onExternalAbort);
                lastError = err;
                if (externalSignal?.aborted) throw err;
                if (attempt >= maxRetries) break;
            }

            attempt++;
            if (attempt <= maxRetries) {
                const jitter = Math.floor(Math.random() * 100);
                await new Promise<void>((resolve, reject) => {
                    if (externalSignal?.aborted) {
                        reject(new DOMException('Aborted', 'AbortError'));
                        return;
                    }
                    const onAbort = () => {
                        clearTimeout(sleepId);
                        reject(new DOMException('Aborted', 'AbortError'));
                    };
                    const sleepId = setTimeout(() => {
                        externalSignal?.removeEventListener('abort', onAbort);
                        resolve();
                    }, retryDelayMs + jitter);
                    externalSignal?.addEventListener('abort', onAbort, { once: true });
                });
            }
        }

        if (lastResponse) {
            return lastResponse;
        }
        throw lastError || new Error(`Request failed after ${maxRetries + 1} attempts: ${url}`);
    }
}

import { localDB } from '../../../database/LocalDB';
import { AdkEndpointManager } from './adkEndpointManager';
import {
    TenantIdentityRequest,
    AdkChatSnapshot,
    AdkChatSyncResult,
    AdkChatSaveOptions,
    AdkVoiceHistorySnapshot,
    AdkChatSessionSummary,
    AdkSessionModeState,
} from './adkTypes';
import {
    getMessageId,
    mustUseSnapshotSync,
    applyChatOps,
    buildChatSaveOps,
    reconcileMessagesById,
} from './adkMessageReconciliation';

export class AdkHistorySync {
    private endpointManager: AdkEndpointManager;

    constructor(endpointManager: AdkEndpointManager) {
        this.endpointManager = endpointManager;
    }

    public async readChatSnapshot(_userId: string, projectId: string): Promise<AdkChatSnapshot | null> {
        try {
            const row = await localDB.getChatSnapshot(projectId);
            if (!row) return null;
            const parsedMessages = JSON.parse(row.snapshot_json || '[]');
            return {
                etag: String(row.etag || ''),
                version: Number(row.version || 0),
                to_seq: Number(row.to_seq || 0),
                session_id: String(row.session_id || ''),
                updated_at: String(row.updated_at || ''),
                messages: Array.isArray(parsedMessages) ? parsedMessages : [],
            };
        } catch {
            return null;
        }
    }

    public async writeChatSnapshot(_userId: string, projectId: string, snapshot: AdkChatSnapshot): Promise<void> {
        try {
            await localDB.saveChatSnapshot(projectId, {
                etag: snapshot.etag,
                version: snapshot.version,
                to_seq: snapshot.to_seq,
                session_id: snapshot.session_id,
                updated_at: snapshot.updated_at,
                messages: snapshot.messages
            });
        } catch (err) {
            console.warn('[AdkClient] Failed to write chat snapshot cache', err);
        }
    }

    public async clearLocalChatSnapshot(_userId: string, projectId: string): Promise<void> {
        try {
            await localDB.clearChatSnapshot(projectId);
        } catch (err) {
            console.warn('[AdkClient] Failed to clear chat snapshot cache', err);
        }
    }

    public async loadChatHistory(request: TenantIdentityRequest = {}, sessionId?: string): Promise<AdkChatSyncResult> {
        const identity = this.endpointManager.resolveIdentity(request);
        const specificSessionId = sessionId || '';
        const cacheId = specificSessionId ? (identity.projectId ? `${identity.projectId}::${specificSessionId}` : specificSessionId) : identity.projectId;
        const local = await this.readChatSnapshot(identity.userId, cacheId);
        const headers = this.endpointManager.buildChatHeaders(identity, local?.etag ? { 'If-None-Match': local.etag } : {});

        try {
            let url = `${this.endpointManager.baseUrl}/v1/chat/history?project_id=${encodeURIComponent(identity.projectId)}&format=snapshot`;
            if (specificSessionId) {
                url += `&session_id=${encodeURIComponent(specificSessionId)}`;
            }

            const res = await this.endpointManager.fetchWithTimeout(
                url,
                { method: 'GET', headers },
                9000,
                1
            );

            if (res.status === 304 || !res.ok) {
                return {
                    messages: local?.messages || [],
                    session_id: local?.session_id || '',
                    fromCache: true,
                };
            }

            const payload = await res.json();
            const mergedMessages = reconcileMessagesById(local?.messages || [], Array.isArray(payload?.messages) ? payload.messages : []);
            const snapshot: AdkChatSnapshot = {
                etag: res.headers.get('ETag') || '',
                version: this.endpointManager.parseHeaderInt(res.headers.get('X-Chat-Version'), Number(payload?.version || 0)),
                to_seq: this.endpointManager.parseHeaderInt(res.headers.get('X-Chat-Seq'), Number(payload?.to_seq || 0)),
                session_id: String(payload?.session_id || local?.session_id || ''),
                updated_at: String(payload?.updated_at || ''),
                messages: mergedMessages,
            };
            await this.writeChatSnapshot(identity.userId, cacheId, snapshot);
            return { messages: snapshot.messages, session_id: snapshot.session_id, fromCache: false };
        } catch {
            return {
                messages: local?.messages || [],
                session_id: local?.session_id || '',
                fromCache: true,
            };
        }
    }

    public async fetchChatChanges(request: TenantIdentityRequest = {}, sinceSeq: number, limit: number = 200, sessionId?: string): Promise<any | null> {
        const identity = this.endpointManager.resolveIdentity(request);
        const headers = this.endpointManager.buildChatHeaders(identity);
        let url = `${this.endpointManager.baseUrl}/v1/chat/changes?project_id=${encodeURIComponent(identity.projectId)}&since_seq=${Math.max(0, sinceSeq)}&limit=${Math.max(1, Math.min(limit, 1000))}`;
        if (sessionId) {
            url += `&session_id=${encodeURIComponent(sessionId)}`;
        }
        try {
            const res = await this.endpointManager.fetchWithTimeout(url, { method: 'GET', headers }, 9000, 1);
            if (!res.ok) return null;
            return await res.json();
        } catch {
            return null;
        }
    }

    public async syncChatChanges(request: TenantIdentityRequest = {}, sessionId?: string): Promise<AdkChatSyncResult> {
        const identity = this.endpointManager.resolveIdentity(request);
        const specificSessionId = sessionId || '';
        const cacheId = specificSessionId ? (identity.projectId ? `${identity.projectId}::${specificSessionId}` : specificSessionId) : identity.projectId;
        const local = await this.readChatSnapshot(identity.userId, cacheId);
        const localMessages = Array.isArray(local?.messages) ? local!.messages : [];
        const sinceSeq = local?.to_seq || 0;
        const delta = await this.fetchChatChanges(identity, sinceSeq, 500, specificSessionId || undefined);

        if (!delta || !Array.isArray(delta.ops) || delta.ops.length === 0) {
            return {
                messages: localMessages,
                session_id: local?.session_id || '',
                fromCache: true,
            };
        }

        const nextMessages = reconcileMessagesById(localMessages, applyChatOps(localMessages, delta.ops));
        const snapshot: AdkChatSnapshot = {
            etag: String(delta.etag || local?.etag || ''),
            version: Number(delta.version || local?.version || 0),
            to_seq: Number(delta.to_seq || sinceSeq),
            session_id: String(delta.session_id || specificSessionId || local?.session_id || ''),
            updated_at: String(delta.updated_at || ''),
            messages: nextMessages,
        };
        await this.writeChatSnapshot(identity.userId, cacheId, snapshot);

        return {
            messages: nextMessages,
            session_id: snapshot.session_id,
            fromCache: false,
        };
    }

    public async saveChatHistory(
        request: TenantIdentityRequest = {},
        messages: any[],
        sessionId?: string,
        options: AdkChatSaveOptions = {}
    ): Promise<boolean> {
        const identity = this.endpointManager.resolveIdentity(request);
        const specificSessionId = sessionId || '';
        const cacheId = specificSessionId || identity.projectId;

        const targetMessages = Array.isArray(messages) ? messages : [];
        let local = await this.readChatSnapshot(identity.userId, cacheId);
        let baseSeq = local?.to_seq || 0;
        let baseETag = local?.etag || '""';
        let baseMessages = Array.isArray(local?.messages) ? local!.messages : [];

        const requestedStrategy = options.strategy === 'snapshot' ? 'snapshot' : 'delta';
        const resolvedStrategy = requestedStrategy === 'snapshot' || mustUseSnapshotSync(baseMessages, targetMessages)
            ? 'snapshot'
            : 'delta';

        let ops = buildChatSaveOps(baseMessages, targetMessages, identity.deviceId, resolvedStrategy);
        let body: any = {
            project_id: identity.projectId,
            session_id: specificSessionId || local?.session_id || '',
            expected_seq: baseSeq,
            ops,
        };

        try {
            let url = `${this.endpointManager.baseUrl}/v1/chat/save`;
            if (specificSessionId) {
                url += `?session_id=${encodeURIComponent(specificSessionId)}`;
            }

            let headers = this.endpointManager.buildChatHeaders(identity, {
                'If-Match': baseETag,
                'Content-Type': 'application/json',
            });

            if (!Array.isArray(body.ops) || body.ops.length === 0) {
                return true;
            }

            let res = await this.endpointManager.fetchWithTimeout(
                url,
                { method: 'POST', headers, body: JSON.stringify(body) },
                12000,
                1
            );

            if (res.status === 412) {
                await this.syncChatChanges(identity, specificSessionId || undefined);
                local = await this.readChatSnapshot(identity.userId, cacheId);
                baseSeq = local?.to_seq || 0;
                baseETag = local?.etag || '""';
                baseMessages = Array.isArray(local?.messages) ? local!.messages : [];

                ops = buildChatSaveOps(baseMessages, targetMessages, identity.deviceId, 'snapshot');
                body = {
                    project_id: identity.projectId,
                    session_id: specificSessionId || local?.session_id || '',
                    expected_seq: baseSeq,
                    ops,
                };
                if (!Array.isArray(body.ops) || body.ops.length === 0) {
                    return true;
                }

                headers = this.endpointManager.buildChatHeaders(identity, {
                    'If-Match': baseETag,
                    'Content-Type': 'application/json',
                });
                res = await this.endpointManager.fetchWithTimeout(
                    url,
                    { method: 'POST', headers, body: JSON.stringify(body) },
                    12000,
                    1
                );
            }

            if (!res.ok) return false;

            const payload = await res.json();
            const snapshot: AdkChatSnapshot = {
                etag: res.headers.get('ETag') || String(payload?.etag || baseETag || ''),
                version: this.endpointManager.parseHeaderInt(res.headers.get('X-Chat-Version'), Number(payload?.version || local?.version || 0)),
                to_seq: this.endpointManager.parseHeaderInt(res.headers.get('X-Chat-Seq'), Number(payload?.to_seq || baseSeq)),
                session_id: String(payload?.session_id || specificSessionId || local?.session_id || ''),
                updated_at: String(payload?.updated_at || new Date().toISOString()),
                messages: targetMessages,
            };
            await this.writeChatSnapshot(identity.userId, cacheId, snapshot);
            return true;
        } catch {
            return false;
        }
    }

    public async loadVoiceHistory(request: TenantIdentityRequest = {}, sessionId?: string): Promise<AdkVoiceHistorySnapshot> {
        const identity = this.endpointManager.resolveIdentity(request);
        const specificSessionId = sessionId || '';
        let url = `${this.endpointManager.baseUrl}/v1/voice/history?project_id=${encodeURIComponent(identity.projectId)}`;
        if (specificSessionId) {
            url += `&session_id=${encodeURIComponent(specificSessionId)}`;
        }
        const headers = this.endpointManager.buildChatHeaders(identity);
        const res = await this.endpointManager.fetchWithTimeout(url, { method: 'GET', headers }, 9000, 1);
        if (!res.ok) {
            throw new Error(`Voice history load failed (${res.status})`);
        }
        return await res.json();
    }

    public async saveVoiceHistory(request: TenantIdentityRequest = {}, snapshot: AdkVoiceHistorySnapshot, sessionId?: string): Promise<boolean> {
        const identity = this.endpointManager.resolveIdentity(request);
        const specificSessionId = sessionId || snapshot.session_id || '';
        let url = `${this.endpointManager.baseUrl}/v1/voice/history?project_id=${encodeURIComponent(identity.projectId)}`;
        if (specificSessionId) {
            url += `&session_id=${encodeURIComponent(specificSessionId)}`;
        }
        const headers = this.endpointManager.buildChatHeaders(identity, { 'Content-Type': 'application/json' });
        const res = await this.endpointManager.fetchWithTimeout(
            url,
            { method: 'POST', headers, body: JSON.stringify(snapshot) },
            12000,
            1
        );
        return res.ok;
    }

    public async clearVoiceHistory(request: TenantIdentityRequest = {}, sessionId?: string): Promise<boolean> {
        const identity = this.endpointManager.resolveIdentity(request);
        const specificSessionId = sessionId || '';
        let url = `${this.endpointManager.baseUrl}/v1/voice/history?project_id=${encodeURIComponent(identity.projectId)}`;
        if (specificSessionId) {
            url += `&session_id=${encodeURIComponent(specificSessionId)}`;
        }
        const headers = this.endpointManager.buildChatHeaders(identity);
        const res = await this.endpointManager.fetchWithTimeout(url, { method: 'DELETE', headers }, 9000, 1);
        return res.ok;
    }

    public async listVoiceSessions(request: TenantIdentityRequest = {}): Promise<string[]> {
        const identity = this.endpointManager.resolveIdentity(request);
        const url = `${this.endpointManager.baseUrl}/v1/voice/sessions?project_id=${encodeURIComponent(identity.projectId)}`;
        const headers = this.endpointManager.buildChatHeaders(identity);
        const res = await this.endpointManager.fetchWithTimeout(url, { method: 'GET', headers }, 9000, 1);
        if (!res.ok) return [];
        const payload = await res.json();
        return Array.isArray(payload?.sessions) ? payload.sessions : [];
    }

    public async listChatSessions(request: TenantIdentityRequest = {}): Promise<AdkChatSessionSummary[]> {
        const identity = this.endpointManager.resolveIdentity(request);
        const url = `${this.endpointManager.baseUrl}/v1/chat/sessions?project_id=${encodeURIComponent(identity.projectId)}`;
        const headers = this.endpointManager.buildChatHeaders(identity);
        const res = await this.endpointManager.fetchWithTimeout(url, { method: 'GET', headers }, 9000, 1);
        if (!res.ok) return [];
        const payload = await res.json();
        return Array.isArray(payload?.sessions) ? payload.sessions : [];
    }

    public async createChatSession(request: TenantIdentityRequest = {}, sessionId: string, name: string): Promise<boolean> {
        const identity = this.endpointManager.resolveIdentity(request);
        const headers = this.endpointManager.buildChatHeaders(identity, { 'Content-Type': 'application/json' });
        const res = await this.endpointManager.fetchWithTimeout(`${this.endpointManager.baseUrl}/v1/chat/sessions`, {
            method: 'POST',
            headers,
            body: JSON.stringify({
                session_id: sessionId,
                project_id: identity.projectId,
                name: name || sessionId,
            }),
        }, 9000, 1);
        return res.ok;
    }

    public async setSessionMode(request: TenantIdentityRequest = {}, sessionId: string, mode: string): Promise<AdkSessionModeState | null> {
        const identity = this.endpointManager.resolveIdentity(request);
        const headers = this.endpointManager.buildChatHeaders(identity, { 'Content-Type': 'application/json' });
        const res = await this.endpointManager.fetchWithTimeout(`${this.endpointManager.baseUrl}/v1/sessions/mode/set`, {
            method: 'POST',
            headers,
            body: JSON.stringify({
                session_id: sessionId,
                project_id: identity.projectId,
                mode,
            }),
        }, 9000, 1);
        if (!res.ok) return null;
        return await res.json();
    }

    public async deleteChatSession(request: TenantIdentityRequest = {}, sessionId: string): Promise<boolean> {
        const identity = this.endpointManager.resolveIdentity(request);
        const headers = this.endpointManager.buildChatHeaders(identity);
        const url = `${this.endpointManager.baseUrl}/v1/chat/sessions?project_id=${encodeURIComponent(identity.projectId)}&session_id=${encodeURIComponent(sessionId)}`;
        const res = await this.endpointManager.fetchWithTimeout(url, { method: 'DELETE', headers }, 9000, 1);
        return res.ok;
    }

    public async deleteSingleMessage(request: TenantIdentityRequest = {}, messageId: string, sessionId?: string): Promise<boolean> {
        const identity = this.endpointManager.resolveIdentity(request);
        const specificSessionId = sessionId || '';
        const cacheId = specificSessionId || identity.projectId;
        try {
            const headers = this.endpointManager.buildChatHeaders(identity);
            let url = `${this.endpointManager.baseUrl}/v1/chat/messages?project_id=${encodeURIComponent(identity.projectId)}&message_id=${encodeURIComponent(messageId)}`;
            if (specificSessionId) {
                url += `&session_id=${encodeURIComponent(specificSessionId)}`;
            }
            const res = await this.endpointManager.fetchWithTimeout(
                url,
                { method: 'DELETE', headers },
                9000,
                1
            );
            if (!res.ok) return false;

            const local = await this.readChatSnapshot(identity.userId, cacheId);
            const nextMessages = (local?.messages || []).filter((m: any) => getMessageId(m) !== messageId);
            await this.writeChatSnapshot(identity.userId, cacheId, {
                etag: res.headers.get('ETag') || local?.etag || '',
                version: this.endpointManager.parseHeaderInt(res.headers.get('X-Chat-Version'), (local?.version || 0) + 1),
                to_seq: this.endpointManager.parseHeaderInt(res.headers.get('X-Chat-Seq'), local?.to_seq || 0),
                session_id: String(specificSessionId || local?.session_id || ''),
                updated_at: new Date().toISOString(),
                messages: nextMessages,
            });
            return true;
        } catch {
            return false;
        }
    }

    public async clearChatHistory(request: TenantIdentityRequest = {}, sessionId?: string): Promise<boolean> {
        const identity = this.endpointManager.resolveIdentity(request);
        const specificSessionId = sessionId || '';
        const compositeCacheId = specificSessionId
            ? (identity.projectId ? `${identity.projectId}::${specificSessionId}` : specificSessionId)
            : identity.projectId;
        await this.clearLocalChatSnapshot(identity.userId, compositeCacheId);
        if (specificSessionId && specificSessionId !== compositeCacheId) {
            await this.clearLocalChatSnapshot(identity.userId, specificSessionId);
        }
        try {
            const headers = this.endpointManager.buildChatHeaders(identity);
            let url = `${this.endpointManager.baseUrl}/v1/chat/history?project_id=${encodeURIComponent(identity.projectId)}`;
            if (specificSessionId) {
                url += `&session_id=${encodeURIComponent(specificSessionId)}`;
            }
            const res = await this.endpointManager.fetchWithTimeout(
                url,
                { method: 'DELETE', headers },
                9000,
                1
            );
            return res.ok;
        } catch {
            return false;
        }
    }

    public async deleteProject(request: TenantIdentityRequest = {}, projectId?: string): Promise<boolean> {
        const identity = this.endpointManager.resolveIdentity({ ...request, projectId: projectId || request.projectId });
        const res = await this.endpointManager.fetchWithTimeout(
            `${this.endpointManager.baseUrl}/v1/projects/delete`,
            {
                method: 'POST',
                headers: this.endpointManager.buildChatHeaders(identity, { 'Content-Type': 'application/json' }),
                body: JSON.stringify({
                    user_id: identity.userId,
                    project_id: identity.projectId,
                    location: identity.location,
                }),
            },
            12000,
            1
        );
        return res.ok;
    }

    public async injectMessage(sessionId: string, message: string): Promise<boolean> {
        const identity = this.endpointManager.resolveIdentity({});
        try {
            const res = await fetch(`${this.endpointManager.baseUrl}/v1/chat/inject`, {
                method: 'POST',
                headers: await this.endpointManager.withAuthHeaders(this.endpointManager.buildHeaders(identity)),
                body: JSON.stringify({
                    session_id: sessionId,
                    message,
                }),
            });
            return res.ok;
        } catch {
            return false;
        }
    }
}

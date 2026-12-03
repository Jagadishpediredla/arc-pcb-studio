import { ChatAttachment, ChatMessage } from '../../../types';
import { MessageContentPart, ModelMessage } from '../types';
import { extractImagePathsFromText, getMimeTypeFromPath, resolveImageAsBase64 } from '../../../utils/imageResolver';
import { ensureSequentialHistory } from '../../../utils/chatHistoryUtils';
import { readStorageString } from '../../../services/storage/workspaceStorage';

export interface BridgeCanonicalMeta {
    specialist: string;
    sessionId: string;
    projectId: string;
    name: string;
}

export type BridgeDBInstance = typeof import('../../../database/LocalDB')['localDB'];

function createAttachmentId(): string {
    const rand = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID().slice(0, 8)
        : Math.random().toString(36).slice(2, 10);
    return `attach_${Date.now()}_${rand}`;
}

export interface ConvertHistoryOptions {
    /** Max trailing user turns with images that keep full base64 payloads (older turns use lightweight filename placeholders). Default: 1. */
    maxRecentImageTurns?: number;
    /** Max character length for older (>2 turns back) historical messages before tail-truncation. Default: 8000. */
    maxOlderTurnChars?: number;
}

function stripRedundantRoleProtocol(text: string): string {
    return text.replace(/^\[ROLE PROTOCOL - [^\]]+\]:[^\n]*\n*/gm, '').trim();
}

function extractModelMessageText(content: ModelMessage['content']): string {
    if (typeof content === 'string') return content;
    if (Array.isArray(content)) {
        return content
            .filter((p): p is { type: 'text'; text: string } => Boolean(p && p.type === 'text' && typeof (p as any).text === 'string'))
            .map((p) => p.text)
            .join('\n');
    }
    return String(content || '');
}

function normalizeForOverlap(msg: ModelMessage): string {
    const body = stripRedundantRoleProtocol(extractModelMessageText(msg.content))
        .replace(/^\[CALLER: MAIN ARC AGENT\]\s*(?:\n\[COMMUNICATION INTENT: [^\]]+\])?\s*/i, '')
        .trim();
    return `${msg.role}:${body}`;
}

/**
 * Merges persisted bridge history with optional caller-supplied history while
 * removing suffix/prefix overlaps so turns are never duplicated.
 */
export function mergePriorAndCallerHistory(
    priorModelHistory: ModelMessage[],
    callerHistory?: ModelMessage[]
): ModelMessage[] {
    if (!callerHistory || callerHistory.length === 0) {
        return priorModelHistory;
    }
    if (!priorModelHistory || priorModelHistory.length === 0) {
        return callerHistory;
    }

    const priorKeys = priorModelHistory.map(normalizeForOverlap);
    const callerKeys = callerHistory.map(normalizeForOverlap);

    // Longest suffix of priorKeys matching a prefix of callerKeys
    const maxOverlap = Math.min(priorKeys.length, callerKeys.length);
    let overlapLen = 0;
    for (let k = maxOverlap; k >= 1; k--) {
        let matches = true;
        for (let i = 0; i < k; i++) {
            if (priorKeys[priorKeys.length - k + i] !== callerKeys[i]) {
                matches = false;
                break;
            }
        }
        if (matches) {
            overlapLen = k;
            break;
        }
    }

    if (overlapLen === callerKeys.length) {
        return priorModelHistory;
    }

    return [...priorModelHistory, ...callerHistory.slice(overlapLen)];
}

export async function convertChatMessagesToModelMessages(
    chatMessages: ChatMessage[],
    options: ConvertHistoryOptions = {}
): Promise<ModelMessage[]> {
    const maxRecentImageTurns = options.maxRecentImageTurns ?? 1;
    const maxOlderTurnChars = options.maxOlderTurnChars ?? 8000;
    const nonStreaming = chatMessages.filter((h) => !h.isStreaming);

    // Find indices of user messages that carry images so we only inline base64 payloads on the newest N
    const imageUserIndices: number[] = [];
    for (let i = 0; i < nonStreaming.length; i++) {
        const h = nonStreaming[i];
        const role = (h.role === 'model' || (h.role as string) === 'assistant') ? 'assistant' : 'user';
        if (role !== 'user') continue;
        const hasAtt = Array.isArray(h.attachments) && h.attachments.some(
            (a) => a && (a.type === 'image' || a.mimeType?.startsWith('image/') || (typeof a.content === 'string' && a.content.startsWith('data:image/')))
        );
        if (hasAtt || extractImagePathsFromText(h.text || '').length > 0) {
            imageUserIndices.push(i);
        }
    }
    const inlineImageThresholdIdx = maxRecentImageTurns <= 0
        ? Infinity
        : (imageUserIndices.length > maxRecentImageTurns
            ? imageUserIndices[imageUserIndices.length - maxRecentImageTurns]
            : 0);

    const modelHistory: ModelMessage[] = [];
    for (let i = 0; i < nonStreaming.length; i++) {
        const h = nonStreaming[i];
        const role: 'user' | 'assistant' = (h.role === 'model' || (h.role as string) === 'assistant') ? 'assistant' : 'user';
        let textContent = role === 'user' ? stripRedundantRoleProtocol(h.text || '') : (h.text || '');
        const isOlderTurn = i < nonStreaming.length - 4;
        if (isOlderTurn && textContent.length > maxOlderTurnChars) {
            const omitted = textContent.length - maxOlderTurnChars;
            textContent = `${textContent.slice(0, maxOlderTurnChars)}\n... [truncated ${omitted} chars from earlier turn]`;
        }

        if (role === 'user') {
            const explicitAttachments = Array.isArray(h.attachments)
                ? h.attachments.filter((a) => a && (a.type === 'image' || a.mimeType?.startsWith('image/') || (typeof a.content === 'string' && a.content.startsWith('data:image/'))))
                : [];
            const inlinePaths = extractImagePathsFromText(textContent);

            if (explicitAttachments.length > 0 || inlinePaths.length > 0) {
                if (i >= inlineImageThresholdIdx) {
                    const imageUrls: string[] = [];
                    for (const att of explicitAttachments) {
                        const url = await resolveImageAsBase64(att).catch(() => null);
                        if (url) imageUrls.push(url);
                    }
                    for (const imgPath of inlinePaths) {
                        const url = await resolveImageAsBase64(imgPath).catch(() => null);
                        if (url && !imageUrls.includes(url)) {
                            imageUrls.push(url);
                        }
                    }
                    if (imageUrls.length > 0) {
                        const parts: MessageContentPart[] = [];
                        if (textContent) {
                            parts.push({ type: 'text', text: textContent });
                        }
                        for (const url of imageUrls) {
                            parts.push({ type: 'image_url', image_url: { url, detail: 'auto' } });
                        }
                        modelHistory.push({ role: 'user', content: parts });
                        continue;
                    }
                } else {
                    const refNames = [
                        ...explicitAttachments.map((a) => a.name || a.path || 'image'),
                        ...inlinePaths.map((p) => p.split(/[\\/]/).pop() || 'image'),
                    ];
                    const marker = `[Previously attached image(s): ${Array.from(new Set(refNames)).join(', ')}]`;
                    textContent = textContent ? `${textContent}\n${marker}` : marker;
                }
            }
        }
        if (textContent || role === 'assistant') {
            modelHistory.push({
                role,
                content: textContent,
            });
        }
    }
    return modelHistory;
}

export function buildSubAgentImageAttachments(
    images?: string[],
    messageText?: string
): ChatAttachment[] {
    const combinedPaths = Array.from(new Set([
        ...(Array.isArray(images) ? images : []).map((s) => (typeof s === 'string' ? s.trim() : '')).filter(Boolean),
        ...extractImagePathsFromText(messageText || ''),
    ]));
    return combinedPaths.map((imgInput) => {
        const isDataUri = imgInput.startsWith('data:image/');
        const name = isDataUri
            ? 'attached_image.png'
            : (imgInput.split(/[\\/]/).pop() || 'image.png');
        const mimeType = isDataUri
            ? (imgInput.match(/^data:([^;]+);base64,/)?.[1] || 'image/png')
            : getMimeTypeFromPath(imgInput);
        return {
            id: createAttachmentId(),
            type: 'image',
            name,
            path: isDataUri ? undefined : imgInput,
            content: imgInput,
            mimeType,
        };
    });
}

export async function clearPersistedSubAgentSession(
    db: BridgeDBInstance | null,
    meta: BridgeCanonicalMeta
): Promise<void> {
    if (!db) return;
    try {
        // 1. Permanently delete all snapshots from SQLite WAL
        await db.saveChatSnapshot(`${meta.projectId}::${meta.sessionId}`, {
            session_id: meta.sessionId,
            updated_at: new Date().toISOString(),
            messages: [],
            forceTruncate: true,
        }).catch(() => {});

        // 2. Clear all local session tables (chat_snapshot, chat_ops, chat_outbox, chat_sync_state)
        await db.clearSessionData(meta.projectId, meta.sessionId).catch(() => {});

        // 3. Purge any stale legacy sessions for this specialist from SQLite
        const allForProj = await db.listSessions(meta.projectId).catch(() => []);
        for (const s of allForProj) {
            if (s.id !== meta.sessionId) {
                await db.clearSessionData(meta.projectId, s.id).catch(() => {});
                await db.deleteSession(s.id).catch(() => {});
            }
        }

        // 4. Reset canonical session record with 0 messages
        await db.createSession({
            id: meta.sessionId,
            project_id: meta.projectId,
            name: meta.name,
        }).catch(async () => {
            await db.updateSession(meta.sessionId, {
                name: meta.name,
                message_count: 0,
                last_message_at: Date.now(),
                tombstone: 0,
            }).catch(() => {});
        });
        await db.updateSession(meta.sessionId, {
            name: meta.name,
            message_count: 0,
            last_message_at: Date.now(),
            tombstone: 0,
        }).catch(() => {});

        // 5. Hard delete session files from disk (clean up any legacy project copy AND global ~/.arc/sessions)
        let tauriInvoke: ((cmd: string, args?: Record<string, any>) => Promise<any>) | null =
            typeof (globalThis as any)?.__TAURI_INTERNALS__?.invoke === 'function'
                ? (cmd, args) => (globalThis as any).__TAURI_INTERNALS__.invoke(cmd, args)
                : null;
        if (!tauriInvoke && typeof window !== 'undefined') {
            try {
                const core = await import('@tauri-apps/api/core');
                if (typeof core.invoke === 'function') tauriInvoke = core.invoke;
            } catch {}
        }
        if (tauriInvoke) {
            const activeProj = typeof window !== 'undefined'
                ? (window as any).__arcActiveProjectPath__ || readStorageString('projectPath') || null
                : null;

            if (activeProj) {
                await tauriInvoke('artifact_delete_session', {
                    projectRoot: activeProj,
                    sessionId: meta.sessionId,
                }).catch(() => {});
            }
            await tauriInvoke('artifact_delete_session', {
                projectRoot: null,
                sessionId: meta.sessionId,
            }).catch(() => {});

            // Purge any stale legacy spec_<agent>_* folders from disk as well
            for (const s of allForProj) {
                if (s.id && s.id !== meta.sessionId) {
                    await tauriInvoke('artifact_delete_session', {
                        projectRoot: null,
                        sessionId: s.id,
                    }).catch(() => {});
                }
            }

            // Write clean empty canonical marker ONLY in global ~/.arc/sessions/<sessionId>/messages.json
            const nowIso = new Date().toISOString();
            const emptyContent = JSON.stringify({
                sessionId: meta.sessionId,
                projectId: meta.projectId,
                updatedAt: nowIso,
                clearedAt: Date.now(),
                messages: [],
            }, null, 2);

            await tauriInvoke('session_save_messages', {
                projectRoot: null,
                sessionId: meta.sessionId,
                content: emptyContent,
            }).catch(() => {});
        }
    } catch (e) {
        console.warn('[SubAgentSession] Clear persisted session failed:', e);
    }
}

export async function persistSubAgentSnapshot(
    db: BridgeDBInstance | null,
    meta: BridgeCanonicalMeta,
    messages: ChatMessage[],
    isFinal: boolean
): Promise<void> {
    const durable = ensureSequentialHistory(
        messages.map((m) => (m.isStreaming ? { ...m, isStreaming: false } : m))
    );
    if (durable.length === 0 || !db) return;
    try {
        await db.saveChatSnapshot(`${meta.projectId}::${meta.sessionId}`, {
            session_id: meta.sessionId,
            updated_at: new Date().toISOString(),
            messages: durable,
        }).catch(() => {});
        if (isFinal) {
            await db.updateSession(meta.sessionId, {
                message_count: durable.length,
                last_message_at: Date.now(),
            }).catch(() => {});
            const tauriInvoke = (globalThis as any)?.__TAURI_INTERNALS__?.invoke;
            if (typeof tauriInvoke === 'function') {
                await tauriInvoke('session_save_messages', {
                    projectRoot: null,
                    sessionId: meta.sessionId,
                    content: JSON.stringify({
                        sessionId: meta.sessionId,
                        projectId: meta.projectId,
                        updatedAt: new Date().toISOString(),
                        messages: durable,
                    }, null, 2),
                }).catch(() => {});
            }
        }
    } catch {
        // Headless test environment without Tauri IPC / SQLite
    }
}

export type BridgeCacheInstance = typeof import('../../../store/chatSessionCache')['chatSessionCache'];

export async function ensurePersistedCanonicalSession(
    cache: BridgeCacheInstance,
    db: BridgeDBInstance,
    meta: BridgeCanonicalMeta,
    runtimeSessions: Map<string, any[]>
): Promise<void> {
    try {
        const existing = await db.getSession(meta.sessionId).catch(() => null);
        const allForProj = await db.listSessions(meta.projectId).catch(() => []);
        if (!existing || existing.tombstone === 1) {
            await db.createSession({
                id: meta.sessionId,
                project_id: meta.projectId,
                name: meta.name,
            }).catch(() => {});
        } else if (existing.is_custom_name !== 1 && existing.name !== meta.name) {
            await db.updateSession(meta.sessionId, { name: meta.name }).catch(() => {});
        }
        // Clean up any stale legacy sessions from SQLite so they can NEVER resurrect
        for (const legacy of allForProj) {
            if (legacy.id === meta.sessionId) continue;
            await db.clearSessionData(meta.projectId, legacy.id).catch(() => {});
            await db.deleteSession(legacy.id).catch(() => {});
        }

        // Only adopt legacy messages if canonical session was NEVER created before
        if (!existing) {
            for (const legacy of allForProj) {
                if (legacy.id === meta.sessionId) continue;
                const legacyMsgs = await cache.loadSessionMessages(
                    legacy.id,
                    `${meta.projectId}::${legacy.id}`,
                    undefined
                ).catch(() => []);
                if (legacyMsgs.length > 0) {
                    runtimeSessions.set(meta.sessionId, legacyMsgs);
                    cache.set(meta.sessionId, legacyMsgs);
                    await db.saveChatSnapshot(`${meta.projectId}::${meta.sessionId}`, {
                        session_id: meta.sessionId,
                        updated_at: new Date().toISOString(),
                        messages: legacyMsgs,
                    }).catch(() => {});
                    await db.updateSession(meta.sessionId, {
                        name: meta.name,
                        message_count: legacyMsgs.length,
                        last_message_at: Date.now(),
                    }).catch(() => {});
                    break;
                }
            }
        }
        await db.setActiveSession(meta.projectId, meta.sessionId).catch(() => {});
        cache.setActiveSessionForProject(meta.projectId, meta.sessionId);
    } catch {
        // Non-Tauri test runtime
    }
}

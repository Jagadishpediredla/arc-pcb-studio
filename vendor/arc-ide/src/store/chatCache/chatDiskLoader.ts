import { ChatMessage } from '../../types';
import { ChatSession, localDB } from '../../database/LocalDB';
import { isTauriRuntime, tauriInvoke } from '../../services/ipc/tauriClient';
import { readStorageString } from '../../services/storage/workspaceStorage';
import { normalizeSessionMessages } from './chatMessageNormalizer';

export interface HydrateAllSQLiteCallbacks {
    maxRamSessions: number;
    runningSessions: Set<string>;
    bootPartialSessions: Set<string>;
    messageMap: Map<string, ChatMessage[]>;
    activeSessionByProject: Map<string, string>;
    onLastGlobalSession: (sid: string) => void;
    enforceRamLruLimit: () => void;
    flushBootSnapshotSync: () => void;
    getResetEpoch?: (sid: string) => number;
}

function isSpecialistSessionOrKey(sessionId: string, snapshotKey?: string): boolean {
    const sid = (sessionId || '').toLowerCase();
    if (sid.startsWith('spec_')) return true;
    if (snapshotKey && snapshotKey.includes('::__')) return true;
    return false;
}

export async function runBulkSQLiteHydration(cb: HydrateAllSQLiteCallbacks): Promise<void> {
    try {
        try {
            const allSessions = await localDB.listAllSessions();
            for (const s of allSessions) {
                if (s.is_active === 1 && s.id && s.project_id && s.tombstone === 0) {
                    const raw = s.project_id;
                    const norm = raw.replace(/\\/g, '/').toLowerCase();
                    const base = norm.split('/').filter(Boolean).pop() || norm;
                    cb.activeSessionByProject.set(raw, s.id);
                    cb.activeSessionByProject.set(norm, s.id);
                    cb.activeSessionByProject.set(base, s.id);
                    if (!raw.includes('::__')) {
                        cb.onLastGlobalSession(s.id);
                    }
                }
            }
        } catch (e) {
            console.warn('[ChatSessionCache] SQLite active session sync notice:', e);
        }

        const initialEpochs = new Map<string, number>();
        const snapshots = await localDB.getAllChatSnapshots();
        const recentSnapshots = snapshots.slice(0, cb.maxRamSessions);
        for (const row of recentSnapshots) {
            const sid =
                row.session_id ||
                (row.project_id && row.project_id.includes('::')
                    ? row.project_id.split('::').pop() || ''
                    : '');
            if (!sid || !row.snapshot_json) continue;
            if (cb.getResetEpoch) {
                if (!initialEpochs.has(sid)) initialEpochs.set(sid, cb.getResetEpoch(sid));
                if (cb.getResetEpoch(sid) > 0) continue;
            }
            if (cb.runningSessions.has(sid)) continue;
            if (
                cb.messageMap.has(sid) &&
                !cb.bootPartialSessions.has(sid) &&
                (cb.messageMap.get(sid)?.length || 0) > 0
            ) {
                continue;
            }
            try {
                const parsed = JSON.parse(row.snapshot_json);
                const rawMsgs = Array.isArray(parsed)
                    ? parsed
                    : parsed && Array.isArray((parsed as any).messages)
                    ? (parsed as any).messages
                    : [];
                if (rawMsgs.length > 0) {
                    const msgs = normalizeSessionMessages(rawMsgs);
                    const existing = cb.messageMap.get(sid);
                    if (!existing || msgs.length >= existing.length || cb.bootPartialSessions.has(sid)) {
                        cb.messageMap.set(sid, msgs);
                    }
                    cb.bootPartialSessions.delete(sid);
                }
            } catch {
                // Ignore malformed JSON row
            }
        }
        cb.enforceRamLruLimit();
        cb.flushBootSnapshotSync();
    } catch (err) {
        console.warn('[ChatSessionCache] SQLite bulk hydration warning:', err);
    }
}

export async function loadSingleSessionFromStorageOrDisk(params: {
    sessionId: string;
    snapshotKey: string;
    projectPath?: string;
    messageMap: Map<string, ChatMessage[]>;
    bootPartialSessions: Set<string>;
    enforceRamLruLimit: () => void;
    isStaleReset?: () => boolean;
}): Promise<ChatMessage[]> {
    const { sessionId, snapshotKey, projectPath, messageMap, bootPartialSessions, enforceRamLruLimit, isStaleReset } = params;
    const isSpecialist = isSpecialistSessionOrKey(sessionId, snapshotKey);
    const cached = messageMap.get(sessionId);

    try {
        const localSnapshot = await localDB.getChatSnapshot(snapshotKey, sessionId);
        if (isStaleReset?.()) return [];
        if (localSnapshot?.snapshot_json) {
            const parsed = JSON.parse(localSnapshot.snapshot_json);
            if (Array.isArray(parsed) && parsed.length > 0) {
                const msgs = normalizeSessionMessages(parsed);
                if (!cached || msgs.length >= cached.length) {
                    bootPartialSessions.delete(sessionId);
                    messageMap.set(sessionId, msgs);
                    enforceRamLruLimit();
                    return msgs;
                }
            }
        }

        if (cached && cached.length > 0 && !bootPartialSessions.has(sessionId)) {
            return cached;
        }
        bootPartialSessions.delete(sessionId);

        if (isTauriRuntime()) {
            try {
                // Specialist sessions (spec_pico_primary, spec_shoppee_primary, spec_office_primary)
                // are strictly global-only (~/.arc/sessions/<id>/messages.json) — never read from project folders.
                const resolvedPath = isSpecialist
                    ? ''
                    : (projectPath ||
                        (typeof window !== 'undefined'
                            ? (window as any).__arcActiveProjectPath__ || readStorageString('projectPath')
                            : ''));
                const fileContent = await tauriInvoke<string | null>('session_read_messages', {
                    projectRoot: resolvedPath || null,
                    sessionId,
                });
                if (isStaleReset?.()) return [];
                if (fileContent) {
                    const parsedFile = JSON.parse(fileContent);
                    const msgsRaw = parsedFile.messages || parsedFile;
                    if (Array.isArray(msgsRaw) && msgsRaw.length > 0) {
                        const msgs = normalizeSessionMessages(msgsRaw);
                        messageMap.set(sessionId, msgs);
                        void localDB.saveChatSnapshot(snapshotKey, {
                            session_id: sessionId,
                            updated_at: parsedFile.updatedAt || new Date().toISOString(),
                            messages: msgs,
                        });
                        return msgs;
                    }
                }
            } catch {
                // Normal for fresh sessions without saved file
            }
        }

        if (!messageMap.has(sessionId)) {
            messageMap.set(sessionId, []);
        }
        return messageMap.get(sessionId) || [];
    } catch (err) {
        console.warn('[ChatSessionCache] Failed to load session messages:', err);
        return messageMap.get(sessionId) || [];
    }
}

export async function preloadRecentUnwarmedSessions(
    sessions: ChatSession[],
    projects: { name: string; path: string }[],
    isCached: (sid: string) => boolean,
    setEmpty: (sid: string) => void,
    loadOne: (sessionId: string, snapshotKey: string, projectPath: string) => Promise<ChatMessage[]>
): Promise<void> {
    const projectPathByName = new Map<string, string>();
    for (const p of projects) {
        if (p.name && p.path) {
            projectPathByName.set(p.name.toLowerCase(), p.path);
        }
    }

    const uncachedRecent = sessions.filter((s) => s?.id && !isCached(s.id)).slice(0, 24);
    const batchSize = 4;
    for (let i = 0; i < uncachedRecent.length; i += batchSize) {
        const batch = uncachedRecent.slice(i, i + batchSize);
        await Promise.all(
            batch.map((session) => {
                const basePid = (session.project_id || '').split('::__')[0].trim().toLowerCase();
                const matchedPath = projectPathByName.get(basePid) || '';
                if ((session.message_count || 0) === 0 && !matchedPath) {
                    setEmpty(session.id);
                    return Promise.resolve([]);
                }
                return loadOne(session.id, `${session.project_id || 'root'}::${session.id}`, matchedPath);
            })
        );
    }
}

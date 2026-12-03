import { ChatMessage } from '../../types';
import {
    findStorageKeys,
    readStorageJson,
    readStorageString,
    removeStorageKeys,
    writeStorageJson,
    writeStorageString,
} from '../../services/storage/workspaceStorage';
import { normalizeSessionMessages } from './chatMessageNormalizer';

export const UNREAD_COMPLETED_STORAGE_KEY = 'arc:unread_completed_sessions';
export const ACTIVE_CHAT_BOOT_CACHE_KEY = 'arc:active_chat_boot_cache_v1';
export const MAX_BOOT_MSG_CHARS = 32768;

const CANONICAL_SPECIALIST_SIDS = [
    'spec_shoppee_primary',
    'spec_pico_arc_circuit_primary',
    'spec_office_primary',
    'spec_knowledge_primary',
];

export interface PersistedChatBootCache {
    lastGlobalSessionId: string;
    activeSessionByProject: Record<string, string>;
    recentSessionMessages: Record<string, ChatMessage[]>;
}

export function loadUnreadCompletedSessions(): Set<string> {
    const parsed = readStorageJson<unknown>(UNREAD_COMPLETED_STORAGE_KEY, []);
    const set = new Set<string>();
    if (Array.isArray(parsed)) {
        for (const id of parsed) {
            if (typeof id === 'string' && id) {
                set.add(id);
            }
        }
    }
    return set;
}

export function saveUnreadCompletedSessions(sessions: Set<string>): void {
    writeStorageJson(UNREAD_COMPLETED_STORAGE_KEY, Array.from(sessions));
}

export function loadChatBootSnapshot(
    activeSessionByProject: Map<string, string>,
    messageMap: Map<string, ChatMessage[]>,
    bootPartialSessions: Set<string>,
    recentBootSessions: string[]
): string {
    const parsed = readStorageJson<PersistedChatBootCache | null>(ACTIVE_CHAT_BOOT_CACHE_KEY, null);
    if (!parsed || typeof parsed !== 'object') {
        const fallbackSid = readStorageString('activeSessionId');
        if (fallbackSid && typeof window !== 'undefined') {
            (window as any).__arcActiveSessionId__ = fallbackSid;
        }
        return fallbackSid;
    }

    let lastGlobalSessionId = '';
    if (typeof parsed.lastGlobalSessionId === 'string' && parsed.lastGlobalSessionId) {
        lastGlobalSessionId = parsed.lastGlobalSessionId;
        if (typeof window !== 'undefined' && !(window as any).__arcActiveSessionId__) {
            (window as any).__arcActiveSessionId__ = parsed.lastGlobalSessionId;
        }
    }

    if (parsed.activeSessionByProject && typeof parsed.activeSessionByProject === 'object') {
        for (const [pid, sid] of Object.entries(parsed.activeSessionByProject)) {
            if (pid && typeof sid === 'string' && sid) {
                activeSessionByProject.set(pid, sid);
            }
        }
    }

    if (parsed.recentSessionMessages && typeof parsed.recentSessionMessages === 'object') {
        for (const [sid, msgs] of Object.entries(parsed.recentSessionMessages)) {
            if (sid && Array.isArray(msgs) && msgs.length > 0) {
                messageMap.set(sid, normalizeSessionMessages(msgs));
                bootPartialSessions.add(sid);
                recentBootSessions.push(sid);
            }
        }
    }

    return lastGlobalSessionId;
}

export function saveChatBootSnapshot(
    lastGlobalSessionId: string,
    activeSessionByProject: Map<string, string>,
    messageMap: Map<string, ChatMessage[]>,
    recentBootSessions: string[]
): void {
    const activeObj: Record<string, string> = {};
    for (const [pid, sid] of activeSessionByProject.entries()) {
        if (pid && sid) activeObj[pid] = sid;
    }

    const recentIds = Array.from(
        new Set(
            [
                lastGlobalSessionId,
                ...Array.from(activeSessionByProject.values()),
                ...CANONICAL_SPECIALIST_SIDS,
                ...recentBootSessions,
            ].filter(Boolean)
        )
    ).slice(0, 10);

    const recentSessionMessages: Record<string, ChatMessage[]> = {};
    for (const sid of recentIds) {
        const msgs = messageMap.get(sid);
        if (msgs && msgs.length > 0) {
            recentSessionMessages[sid] = msgs.slice(-30).map((m) => ({
                ...m,
                text:
                    typeof m.text === 'string' && m.text.length > MAX_BOOT_MSG_CHARS
                        ? m.text.slice(0, MAX_BOOT_MSG_CHARS)
                        : m.text,
                isStreaming: false,
            }));
        }
    }

    const payload: PersistedChatBootCache = {
        lastGlobalSessionId,
        activeSessionByProject: activeObj,
        recentSessionMessages,
    };

    writeStorageJson(ACTIVE_CHAT_BOOT_CACHE_KEY, payload);
}

export function persistProjectActiveSessionKeys(projectId: string, sessionId: string): void {
    const norm = projectId.replace(/\\/g, '/').toLowerCase();
    const base = norm.split('/').filter(Boolean).pop() || norm;
    writeStorageString(`arc_active_sid_${norm}`, sessionId);
    writeStorageString(`arc_active_sid_${base}`, sessionId);
    if (!projectId.includes('::__')) {
        writeStorageString('arc_active_sid_global', sessionId);
    }
}

export function readStoredActiveSessionForProject(norm: string, base: string): string {
    return (
        readStorageString(`arc_active_chat_id_${norm}`) ||
        readStorageString(`arc_active_chat_id_${base}`) ||
        readStorageString(`arc_active_sid_${norm}`) ||
        readStorageString(`arc_active_sid_${base}`)
    );
}

export function readStoredGlobalSessionId(): string {
    return readStorageString('arc_active_chat_id_global') || readStorageString('arc_active_sid_global');
}

export function purgeSessionStorageKeys(sessionId: string): void {
    const keys = findStorageKeys(
        (k, val) =>
            (k.startsWith('arc_active_sid_') || k.startsWith('arc_active_chat_id_')) &&
            val === sessionId
    );
    if (keys.length > 0) {
        removeStorageKeys(...keys);
    }
}

export function purgeProjectActiveSessionKeys(cleanPid: string, basePid: string): string[] {
    const keysToRemove = [
        `arc_active_sid_${cleanPid}`,
        `arc_active_sid_${basePid}`,
        `arc_active_chat_id_${cleanPid}`,
        `arc_active_chat_id_${basePid}`,
    ];
    const discoveredIds: string[] = [];
    for (const k of keysToRemove) {
        const val = readStorageString(k);
        if (val) discoveredIds.push(val);
    }
    removeStorageKeys(...keysToRemove);
    return discoveredIds;
}

export function resolveBootActiveSessionId(
    projectId: string | undefined,
    activeSessionByProject: Map<string, string>,
    lastGlobalSessionId: string
): string {
    if (projectId) {
        const norm = projectId.replace(/\\/g, '/').toLowerCase();
        const base = norm.split('/').filter(Boolean).pop() || norm;
        const fastSid = readStoredActiveSessionForProject(norm, base);
        if (fastSid) return fastSid;

        const direct =
            activeSessionByProject.get(projectId) ||
            activeSessionByProject.get(norm) ||
            activeSessionByProject.get(base);
        if (direct) return direct;

        for (const [pid, sid] of activeSessionByProject.entries()) {
            const pNorm = pid.replace(/\\/g, '/').toLowerCase();
            const pBase = pNorm.split('/').filter(Boolean).pop() || pNorm;
            if (pBase === base || pNorm === norm) return sid;
        }
        if (projectId === 'root' || projectId === 'default') {
            const globalSid = readStoredGlobalSessionId();
            if (globalSid) return globalSid;
            for (const [pid, sid] of activeSessionByProject.entries()) {
                if (!pid.includes('::__') && sid) return sid;
            }
            if (lastGlobalSessionId) return lastGlobalSessionId;
        }
        return '';
    }

    const globalSid = readStoredGlobalSessionId();
    if (globalSid) return globalSid;
    return (
        lastGlobalSessionId ||
        (typeof window !== 'undefined' ? (window as any).__arcActiveSessionId__ || '' : '')
    );
}

export function collectProjectSessionsForRemoval(
    projectId: string,
    sessionIds: string[],
    activeSessionByProject: Map<string, string>
): Set<string> {
    const cleanPid = (projectId || '').trim().replace(/\\/g, '/').toLowerCase();
    const basePid = cleanPid.split('/').filter(Boolean).pop() || cleanPid;
    const toDelete = new Set<string>(sessionIds.filter(Boolean));

    if (cleanPid) {
        for (const [pid, sid] of activeSessionByProject.entries()) {
            const lowerKey = pid.replace(/\\/g, '/').toLowerCase();
            const lowerBase = lowerKey.split('/').filter(Boolean).pop() || lowerKey;
            if (
                lowerKey === cleanPid ||
                lowerBase === basePid ||
                lowerKey.startsWith(`${cleanPid}::__`) ||
                lowerKey.startsWith(`${basePid}::__`)
            ) {
                activeSessionByProject.delete(pid);
                if (sid) toDelete.add(sid);
            }
        }
        for (const sid of purgeProjectActiveSessionKeys(cleanPid, basePid)) {
            toDelete.add(sid);
        }
    }
    return toDelete;
}

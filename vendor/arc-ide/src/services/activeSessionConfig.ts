import { localDB } from '../database/LocalDB';

export function isSpecialistProject(projectId?: string): boolean {
    if (!projectId) return false;
    const lower = projectId.toLowerCase();
    return lower.includes('::__') || lower.startsWith('spec_') || lower === 'shoppee' || lower === 'pico' || lower === 'office';
}

export function isSpecialistSessionId(sessionId?: string): boolean {
    if (!sessionId) return false;
    const lower = sessionId.toLowerCase();
    return lower.startsWith('spec_') || lower.includes('shoppee') || lower.includes('pico') || lower.includes('office');
}

const SPECIALIST_PREFIX_TAGS = ['shoppee', 'pico', 'office'] as const;

/**
 * Returns the deterministic single canonical session ID for primary sub-agents
 * (`OFFICE`, `PICO`, `SHOPPEE`) so human tab chats and Main Agent
 * delegations always share one persistent conversation slate.
 */
export function getCanonicalSpecialistSessionId(projectId?: string): string | null {
    if (!projectId) return null;
    const lower = projectId.trim().toLowerCase();
    for (const tag of ['shoppee', 'pico', 'office'] as const) {
        if (lower === tag || lower === `global::__${tag}__` || lower.includes(`::__${tag}__`) || lower.startsWith(`spec_${tag}_`)) {
            return `spec_${tag}_primary`;
        }
    }
    return null;
}

export function buildAgentSessionId(specialistAgentId?: string, _isDataCore = false): string {
    const rawId = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;

    if (specialistAgentId) {
        return `spec_${specialistAgentId.toLowerCase()}_${rawId}`;
    }
    return rawId;
}

export function doesSessionBelongToAgent(sessionId?: string, specialistAgentId?: string, _isDataCore = false): boolean {
    if (!sessionId) return true;
    const lower = sessionId.toLowerCase();

    if (specialistAgentId) {
        const tag = specialistAgentId.toLowerCase();
        return lower.startsWith(`spec_${tag}_`) || (lower.includes(tag) && !SPECIALIST_PREFIX_TAGS.some(other => other !== tag && lower.startsWith(`spec_${other}_`)));
    }
    return !isSpecialistSessionId(sessionId);
}

function cleanProjectName(projectId?: string): string {
    if (!projectId) return 'default';
    const norm = projectId.replace(/\\/g, '/').toLowerCase();
    return norm.split('/').filter(Boolean).pop() || norm;
}

async function isSessionTombstoned(sessionId: string): Promise<boolean> {
    if (!sessionId) return false;
    try {
        const meta = await localDB.getSession(sessionId);
        return Boolean(meta && meta.tombstone === 1);
    } catch {
        return false;
    }
}

async function resolveEffectiveProjectPath(clean: string, projectPath?: string): Promise<string | null> {
    let effectivePath = projectPath || (typeof localStorage !== 'undefined' ? (localStorage.getItem('arc-project-path') || localStorage.getItem('projectPath')) : null);
    if (!effectivePath && clean && clean !== 'root' && clean !== 'default' && !clean.startsWith('spec_')) {
        try {
            const { invoke } = await import('@tauri-apps/api/core');
            const managedRoot = await invoke<string>('get_managed_projects_root').catch(() => null);
            if (managedRoot) {
                effectivePath = `${managedRoot.replace(/\\/g, '/').replace(/\/+$/, '')}/${clean}`;
            }
        } catch {}
    }
    return effectivePath || null;
}

/**
 * Clears a stale or deleted active session ID from localStorage, window globals,
 * and the project's .adk/config.json so deleted chats never resurrect on reload.
 */
export async function clearActiveSessionId(
    projectId?: string,
    deletedSessionId?: string,
    projectPath?: string
): Promise<void> {
    const clean = cleanProjectName(projectId);
    const isSpecialist = isSpecialistProject(projectId) || isSpecialistSessionId(deletedSessionId);
    const matchesTarget = (val: string | null) => Boolean(val && (!deletedSessionId || val === deletedSessionId));

    if (typeof localStorage !== 'undefined') {
        try {
            const keys = [
                `arc_active_chat_id_${clean}`,
                `arc_active_sid_${clean}`,
                ...(isSpecialist ? [] : ['arc_active_chat_id_global', 'arc_active_sid_global', 'arc_active_session_id', 'activeSessionId']),
            ];
            for (const key of keys) {
                if (matchesTarget(localStorage.getItem(key))) {
                    localStorage.removeItem(key);
                }
            }
            if (deletedSessionId) {
                for (let i = localStorage.length - 1; i >= 0; i--) {
                    const k = localStorage.key(i);
                    if (k && (k.startsWith('arc_active_chat_id_') || k.startsWith('arc_active_sid_')) && localStorage.getItem(k) === deletedSessionId) {
                        localStorage.removeItem(k);
                    }
                }
            }
        } catch {}
    }

    if (typeof window !== 'undefined' && !isSpecialist) {
        const currentGlobal = (window as any).__arcActiveSessionId__;
        if (matchesTarget(typeof currentGlobal === 'string' ? currentGlobal : null)) {
            (window as any).__arcActiveSessionId__ = '';
        }
    }

    if (!isSpecialist) {
        const effectivePath = await resolveEffectiveProjectPath(clean, projectPath);
        if (effectivePath) {
            try {
                const { invoke } = await import('@tauri-apps/api/core');
                const normalized = effectivePath.replace(/\\/g, '/').replace(/\/+$/, '');
                const configPath = `${normalized}/.adk/config.json`;
                const existing = await invoke<string>('read_file', { path: configPath }).catch(() => '');
                if (existing) {
                    const parsed = JSON.parse(existing);
                    if (typeof parsed?.activeChatSessionId === 'string' && matchesTarget(parsed.activeChatSessionId.trim())) {
                        delete parsed.activeChatSessionId;
                        await invoke('write_file', {
                            path: configPath,
                            content: JSON.stringify(parsed, null, 2),
                        });
                    }
                }
            } catch {}
        }
    }
}

/**
 * Synchronous O(1) lookup of the active session ID from memory/localStorage.
 * Strictly separates specialist agent namespaces from main project sessions.
 */
export function getActiveSessionIdSync(projectId?: string): string | null {
    const canonicalSpecialistSid = getCanonicalSpecialistSessionId(projectId);
    if (canonicalSpecialistSid) {
        return canonicalSpecialistSid;
    }
    if (typeof localStorage === 'undefined') return null;
    const isSpecialist = isSpecialistProject(projectId);
    const clean = cleanProjectName(projectId);

    // 1. Check exact key for this project/specialist
    if (clean && clean !== 'default') {
        const projectSpecific = localStorage.getItem(`arc_active_chat_id_${clean}`) || localStorage.getItem(`arc_active_sid_${clean}`);
        if (projectSpecific) {
            if (isSpecialist) {
                if (isSpecialistSessionId(projectSpecific)) return projectSpecific;
            } else {
                if (!isSpecialistSessionId(projectSpecific)) return projectSpecific;
            }
        }
    }

    // 2. Specialists MUST NEVER fall back to global main chat!
    if (isSpecialist) {
        return null;
    }

    // 3. If a specific project name was requested and had no project-specific key in localStorage,
    // return null so resolveActiveSessionId checks .adk/config.json and SQLite for THIS project
    // instead of contaminating it with the previous project's global session ID!
    if (clean && clean !== 'default' && clean !== 'root') {
        return null;
    }

    // 4. For unscoped / root boot lookup, use global fallback if not a specialist ID
    const globalId = (
        localStorage.getItem('arc_active_chat_id_global') ||
        localStorage.getItem('arc_active_sid_global') ||
        (typeof window !== 'undefined' ? (window as any).__arcActiveSessionId__ : null) ||
        null
    );

    if (globalId && !isSpecialistSessionId(globalId)) {
        return globalId;
    }

    return null;
}

/**
 * Resolves the active session ID directly from project config on disk (.adk/config.json)
 * or fast key-value storage. Zero scanning, zero sorting, zero heuristic guessing.
 */
export async function resolveActiveSessionId(
    projectId: string,
    projectPath?: string
): Promise<string | null> {
    const isSpecialist = isSpecialistProject(projectId);
    const clean = cleanProjectName(projectId);

    // 1. Direct O(1) fast-path from memory / localStorage (guard against tombstoned sessions)
    const fastId = getActiveSessionIdSync(projectId);
    if (fastId) {
        if (await isSessionTombstoned(fastId)) {
            await clearActiveSessionId(projectId, fastId, projectPath);
        } else {
            return fastId;
        }
    }

    const canonicalSpecialistSid = getCanonicalSpecialistSessionId(projectId);
    if (canonicalSpecialistSid) {
        return canonicalSpecialistSid;
    }

    if (isSpecialist) {
        // Specialists check SQLite directly, NEVER project config or global fallbacks
        try {
            const active = await localDB.getActiveSession(projectId);
            if (active?.id && isSpecialistSessionId(active.id)) {
                return active.id;
            }
        } catch {}
        return null;
    }

    // 2. Authoritative check on disk from project config (.adk/config.json)
    const effectivePath = await resolveEffectiveProjectPath(clean, projectPath);
    if (effectivePath) {
        try {
            const { invoke } = await import('@tauri-apps/api/core');
            const normalized = effectivePath.replace(/\\/g, '/').replace(/\/+$/, '');
            const configPath = `${normalized}/.adk/config.json`;
            const fileContent = await invoke<string>('read_file', { path: configPath });
            if (fileContent) {
                const parsed = JSON.parse(fileContent);
                if (typeof parsed?.activeChatSessionId === 'string' && parsed.activeChatSessionId.trim()) {
                    const diskSid = parsed.activeChatSessionId.trim();
                    if (!isSpecialistSessionId(diskSid)) {
                        if (await isSessionTombstoned(diskSid)) {
                            await clearActiveSessionId(projectId, diskSid, effectivePath);
                        } else {
                            // Keep memory in sync with authoritative disk config
                            if (typeof localStorage !== 'undefined') {
                                try {
                                    localStorage.setItem(`arc_active_chat_id_${clean}`, diskSid);
                                    localStorage.setItem('arc_active_chat_id_global', diskSid);
                                } catch {}
                            }
                            return diskSid;
                        }
                    }
                }
            }
        } catch {
            // Project config read fallback
        }
    }

    // 3. Fallback: check SQLite database record directly
    try {
        const active = await localDB.getActiveSession(projectId);
        if (active?.id && !isSpecialistSessionId(active.id)) {
            return active.id;
        }
    } catch {}

    return null;
}

/**
 * Persists the active session ID immediately to project config on disk (.adk/config.json),
 * fast key-value storage, and SQLite.
 * Strictly isolates specialist sessions from global chat persistence.
 */
export async function saveActiveSessionId(
    projectId: string,
    sessionId: string,
    projectPath?: string
): Promise<void> {
    if (!sessionId) return;
    const clean = cleanProjectName(projectId);
    const isSpecialist = isSpecialistProject(projectId) || isSpecialistSessionId(sessionId);

    // 1. Synchronous 0ms storage (immediate, zero timer)
    if (typeof localStorage !== 'undefined') {
        try {
            localStorage.setItem(`arc_active_chat_id_${clean}`, sessionId);
            localStorage.setItem(`arc_active_sid_${clean}`, sessionId);

            // ONLY write to global keys if this is a real workspace/project session, NEVER for a specialist!
            if (!isSpecialist) {
                localStorage.setItem('arc_active_chat_id_global', sessionId);
                localStorage.setItem('arc_active_sid_global', sessionId);
                (window as any).__arcActiveSessionId__ = sessionId;
            }
        } catch {}
    }

    // 2. Persist directly into project config (.adk/config.json) on disk (only for non-specialists)
    if (!isSpecialist) {
        let effectivePath = projectPath || (typeof localStorage !== 'undefined' ? (localStorage.getItem('arc-project-path') || localStorage.getItem('projectPath')) : null);
        if (!effectivePath && clean && clean !== 'root' && clean !== 'default' && !clean.startsWith('spec_')) {
            try {
                const { invoke } = await import('@tauri-apps/api/core');
                const managedRoot = await invoke<string>('get_managed_projects_root').catch(() => null);
                if (managedRoot) {
                    effectivePath = `${managedRoot.replace(/\\/g, '/').replace(/\/+$/, '')}/${clean}`;
                }
            } catch {}
        }
        if (effectivePath) {
            try {
                const { invoke } = await import('@tauri-apps/api/core');
                const normalized = effectivePath.replace(/\\/g, '/').replace(/\/+$/, '');
                const configPath = `${normalized}/.adk/config.json`;
                let currentConfig: Record<string, any> = {};
                try {
                    const existing = await invoke<string>('read_file', { path: configPath });
                    if (existing) currentConfig = JSON.parse(existing);
                } catch {}

                currentConfig.activeChatSessionId = sessionId;
                await invoke('write_file', {
                    path: configPath,
                    content: JSON.stringify(currentConfig, null, 2),
                });
            } catch (err) {
                console.warn('[ActiveSessionConfig] Failed to persist activeChatSessionId to .adk/config.json:', err);
            }
        }
    }

    // 3. Keep SQLite in sync asynchronously
    try {
        await localDB.setActiveSession(projectId, sessionId);
    } catch (e) {
        console.warn('[ActiveSessionConfig] SQLite active flag update notice:', e);
    }
}

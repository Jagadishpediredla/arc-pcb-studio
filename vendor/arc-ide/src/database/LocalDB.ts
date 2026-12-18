import Database from '@tauri-apps/plugin-sql';
import { reconcileSessionsFromDisk } from './sessionReconciler';
import { initializeLocalDbSchema } from './localDbSchema';
import { getChatSnapshotFromDb, saveChatSnapshotToDb } from './localDbSnapshots';
import {
    clearProjectDataFromDb,
    exportProjectDataFromDb,
    getProjectVariants,
    importProjectDataIntoDb,
    runLocalDbMaintenance,
} from './localDbMaintenance';

export type ChatSnapshot = {
    project_id: string;
    etag: string;
    version: number;
    to_seq: number;
    session_id?: string;
    updated_at?: string;
    snapshot_json: string;
};

export type ChatSession = {
    id: string;
    project_id: string;
    name: string;
    created_at: number;
    last_message_at: number;
    /** Optional: DB column for tracking the last modification timestamp (numeric ms). */
    updated_at?: number;
    message_count: number;
    is_active: number;  // 1 = currently selected
    sync_status?: 'synced' | 'pending_create' | 'pending_delete' | 'pending_update' | 'error';
    tombstone?: number;
    remote_version?: number;
    remote_updated_at?: string;
    status?: 'idle' | 'working' | 'completed' | 'awaiting_review';
    is_custom_name?: number;
};

class AsyncMutex {
    private queue: Promise<any> = Promise.resolve();

    async runExclusive<T>(task: () => Promise<T>): Promise<T> {
        let resolveQueue!: () => void;
        const nextPromise = new Promise<void>(res => { resolveQueue = res; });
        const myTurn = this.queue;
        this.queue = this.queue.then(() => nextPromise).catch(() => nextPromise);
        await myTurn;
        try {
            return await task();
        } finally {
            resolveQueue();
        }
    }
}

class LocalDatabase {
    private dbName = 'sqlite:arc-local.db';
    private initialized = false;
    private dbInstance: Database | null = null;
    private initPromise: Promise<Database> | null = null;
    private maintenanceScheduled = false;
    private maintenanceTimeout: ReturnType<typeof setTimeout> | null = null;
    private maintenanceInterval: ReturnType<typeof setInterval> | null = null;
    private mutex = new AsyncMutex();

    private async ensureDb(): Promise<Database> {
        if (this.initialized && this.dbInstance) {
            return this.dbInstance;
        }
        if (this.initPromise) {
            return this.initPromise;
        }

        this.initPromise = (async () => {
            try {
                if (!this.dbInstance) {
                    this.dbInstance = await Database.load(this.dbName);
                }
                const db = this.dbInstance;

                if (!this.initialized) {
                    await initializeLocalDbSchema(db);
                    this.initialized = true;
                    console.log('[LocalDB] Tauri SQLite initialized with WAL mode');

                    if (typeof window !== 'undefined' && !this.maintenanceScheduled) {
                        this.maintenanceScheduled = true;
                        this.maintenanceTimeout = setTimeout(() => {
                            this.maintenanceTimeout = null;
                            void this.runDatabaseMaintenance();
                        }, 12000);
                        this.maintenanceInterval = setInterval(() => {
                            void this.runDatabaseMaintenance();
                        }, 30 * 60 * 1000);
                    }
                }
                return db;
            } catch (e) {
                if (typeof window !== 'undefined') {
                    console.error('[LocalDB] Failed to initialize DB tables:', e);
                }
                this.initialized = false;
                this.initPromise = null;
                throw e;
            }
        })();

        return this.initPromise;
    }

    public dispose(): void {
        if (this.maintenanceTimeout !== null) {
            clearTimeout(this.maintenanceTimeout);
            this.maintenanceTimeout = null;
        }
        if (this.maintenanceInterval !== null) {
            clearInterval(this.maintenanceInterval);
            this.maintenanceInterval = null;
        }
        this.maintenanceScheduled = false;
    }

    async queueMutation(operation: string, target: 'CLOUD' | 'LOCAL_ESP' | 'BOTH', payload: any) {
        return this.mutex.runExclusive(async () => {
            const db = await this.ensureDb();
            const id = crypto.randomUUID();
            const now = Date.now();
            await db.execute(
                `INSERT INTO mutations (id, operation, target, payload, created_at) VALUES ($1, $2, $3, $4, $5)`,
                [id, operation, target, JSON.stringify(payload), now]
            );
            return id;
        });
    }

    async getPendingMutations() {
        return this.mutex.runExclusive(async () => {
            const db = await this.ensureDb();
            return await db.select<any[]>(`SELECT * FROM mutations WHERE status = 'PENDING' ORDER BY created_at ASC`);
        });
    }

    async markMutationSync(id: string) {
        return this.mutex.runExclusive(async () => {
            const db = await this.ensureDb();
            await db.execute(`UPDATE mutations SET status = 'SYNCED' WHERE id = $1`, [id || '']);
        });
    }

    async getChatSnapshot(projectId: string, sessionId?: string): Promise<ChatSnapshot | null> {
        return this.mutex.runExclusive(async () => {
            const db = await this.ensureDb();
            return getChatSnapshotFromDb(db, projectId, sessionId);
        });
    }

    async getAllChatSnapshots(): Promise<ChatSnapshot[]> {
        return this.mutex.runExclusive(async () => {
            const db = await this.ensureDb();
            return await db.select<ChatSnapshot[]>(
                `SELECT cs.* FROM chat_snapshot cs
                 LEFT JOIN chat_sessions s ON cs.session_id = s.id
                 WHERE (s.id IS NULL OR s.tombstone = 0)
                 ORDER BY cs.updated_at DESC
                 LIMIT 250`
            );
        });
    }

    async hasSkillInSession(projectId: string, sessionId: string, skillSignature: string = '<<SKILL:Voice Companion>>'): Promise<boolean> {
        return this.mutex.runExclusive(async () => {
            try {
                const db = await this.ensureDb();
                const safeProjectId = projectId || '';
                const safeSessionId = sessionId || '';
                const snapshotKey = `${safeProjectId}::${safeSessionId}`;
                // Evaluate substring match inside SQLite so multi-MB snapshot_json never crosses Tauri IPC
                const rows = await db.select<{ matched: number }[]>(
                    `SELECT 1 AS matched FROM chat_snapshot
                     WHERE (session_id = $1 OR project_id = $2 OR project_id = $3)
                       AND (
                         INSTR(snapshot_json, $4) > 0
                         OR INSTR(snapshot_json, '/skill:voice') > 0
                         OR INSTR(snapshot_json, 'voice_response') > 0
                       )
                     LIMIT 1`,
                    [safeSessionId, snapshotKey, safeSessionId, skillSignature]
                );
                if (rows && rows.length > 0) {
                    return true;
                }
            } catch (err) {
                console.warn('[LocalDB] hasSkillInSession failed:', err);
            }
            return false;
        });
    }

    async saveChatSnapshot(projectId: string, data: { etag?: string; version?: number; to_seq?: number; session_id?: string; updated_at?: string; messages: any[]; forceTruncate?: boolean }) {
        return this.mutex.runExclusive(async () => {
            const db = await this.ensureDb();
            await saveChatSnapshotToDb(db, projectId, data);
        });
    }

    async clearChatSnapshot(projectId: string) {
        return this.mutex.runExclusive(async () => {
            const db = await this.ensureDb();
            const safeProjectId = projectId || '';

            await db.execute(`DELETE FROM chat_snapshot WHERE project_id = $1`, [safeProjectId]);
            await db.execute(`DELETE FROM chat_ops WHERE project_id = $1`, [safeProjectId]);
            await db.execute(`DELETE FROM chat_outbox WHERE project_id = $1`, [safeProjectId]);
            await db.execute(`DELETE FROM chat_sync_state WHERE project_id = $1`, [safeProjectId]);
        });
    }

    async saveChatSyncState(projectId: string, state: { last_ws_event_id?: string; last_sync_at?: string; dirty_flag?: number }) {
        return this.mutex.runExclusive(async () => {
            const db = await this.ensureDb();
            await db.execute(
                `INSERT INTO chat_sync_state(project_id, last_ws_event_id, last_sync_at, dirty_flag)
                 VALUES ($1, $2, $3, $4)
                 ON CONFLICT(project_id) DO UPDATE SET
                    last_ws_event_id=excluded.last_ws_event_id,
                    last_sync_at=excluded.last_sync_at,
                    dirty_flag=excluded.dirty_flag`,
                [projectId || '', state.last_ws_event_id || '', state.last_sync_at || '', state.dirty_flag || 0]
            );
        });
    }

    async listSessions(projectId: string): Promise<ChatSession[]> {
        return this.mutex.runExclusive(async () => {
            const db = await this.ensureDb();
            const [raw, base, pSlash, pBackslash] = getProjectVariants(projectId);
            return db.select<ChatSession[]>(
                `SELECT * FROM chat_sessions 
                 WHERE (project_id = $1 OR project_id = $2 OR project_id LIKE $3 OR project_id LIKE $4) 
                   AND tombstone = 0 
                   AND (message_count > 0 OR id LIKE 'spec_%')
                 ORDER BY last_message_at DESC`,
                [raw, base, pSlash, pBackslash]
            );
        });
    }

    async getSession(sessionId: string): Promise<ChatSession | null> {
        return this.mutex.runExclusive(async () => {
            const db = await this.ensureDb();
            const rows = await db.select<ChatSession[]>(
                `SELECT * FROM chat_sessions WHERE id = $1 LIMIT 1`,
                [sessionId || '']
            );
            return rows && rows.length > 0 ? rows[0] : null;
        });
    }

    async createSession(session: { id: string; project_id: string; name?: string }): Promise<void> {
        return this.mutex.runExclusive(async () => {
            const db = await this.ensureDb();
            const now = Date.now();
            await db.execute(
                `INSERT INTO chat_sessions (id, project_id, name, created_at, last_message_at, message_count, is_active, sync_status, tombstone, remote_version, remote_updated_at)
                 VALUES ($1, $2, $3, $4, $5, 0, 0, $6, 0, 0, '')
                 ON CONFLICT(id) DO UPDATE SET
                    project_id = excluded.project_id,
                    name = excluded.name,
                    tombstone = 0,
                    sync_status = 'synced'`,
                [session.id, session.project_id, session.name || 'New Chat', now, now, 'synced']
            );
            if (typeof window !== 'undefined') {
                window.dispatchEvent(new CustomEvent('arc-session-created', { detail: { sessionId: session.id } }));
                window.dispatchEvent(new CustomEvent('arc-sessions-updated', { detail: { sessionId: session.id } }));
            }
        });
    }

    async updateSession(sessionId: string, updates: Partial<Pick<ChatSession, 'name' | 'last_message_at' | 'message_count' | 'sync_status' | 'tombstone' | 'remote_version' | 'remote_updated_at' | 'is_custom_name'>>): Promise<void> {
        return this.mutex.runExclusive(async () => {
            const db = await this.ensureDb();
            const sets: string[] = [];
            const vals: any[] = [];
            let idx = 1;

            if (updates.name !== undefined) { sets.push(`name = $${idx}`); vals.push(updates.name); idx++; }
            if (updates.last_message_at !== undefined) { sets.push(`last_message_at = $${idx}`); vals.push(updates.last_message_at); idx++; }
            if (updates.message_count !== undefined) { sets.push(`message_count = $${idx}`); vals.push(updates.message_count); idx++; }
            if (updates.sync_status !== undefined) { sets.push(`sync_status = $${idx}`); vals.push(updates.sync_status); idx++; }
            if (updates.tombstone !== undefined) { sets.push(`tombstone = $${idx}`); vals.push(updates.tombstone); idx++; }
            if (updates.remote_version !== undefined) { sets.push(`remote_version = $${idx}`); vals.push(updates.remote_version); idx++; }
            if (updates.remote_updated_at !== undefined) { sets.push(`remote_updated_at = $${idx}`); vals.push(updates.remote_updated_at); idx++; }
            if (updates.is_custom_name !== undefined) { sets.push(`is_custom_name = $${idx}`); vals.push(updates.is_custom_name); idx++; }

            if (sets.length === 0) return;
            vals.push(sessionId);
            await db.execute(`UPDATE chat_sessions SET ${sets.join(', ')} WHERE id = $${idx}`, vals);
            if (typeof window !== 'undefined') {
                window.dispatchEvent(new CustomEvent('arc-session-updated', { detail: { sessionId, updates } }));
                window.dispatchEvent(new CustomEvent('arc-sessions-updated', { detail: { sessionId } }));
            }
        });
    }

    async clearSessionData(projectId: string, sessionId: string): Promise<void> {
        return this.mutex.runExclusive(async () => {
            const db = await this.ensureDb();
            const baseProjectId = projectId || '';
            const safeSessionId = sessionId || '';
            const snapshotKey = `${baseProjectId}::${safeSessionId}`;
            const suffixPattern = `%::${safeSessionId}`;

            await db.execute(`DELETE FROM chat_sessions WHERE id = $1`, [safeSessionId]);
            await db.execute(
                `DELETE FROM chat_snapshot WHERE session_id = $1 OR project_id = $2 OR project_id = $1 OR project_id LIKE $3`,
                [safeSessionId, snapshotKey, suffixPattern]
            );
            await db.execute(`DELETE FROM chat_ops WHERE project_id = $1 OR project_id = $2 OR project_id LIKE $3`, [snapshotKey, safeSessionId, suffixPattern]);
            await db.execute(`DELETE FROM chat_outbox WHERE project_id = $1 OR project_id = $2 OR project_id LIKE $3`, [snapshotKey, safeSessionId, suffixPattern]);
            await db.execute(`DELETE FROM chat_sync_state WHERE project_id = $1 OR project_id = $2 OR project_id LIKE $3`, [snapshotKey, safeSessionId, suffixPattern]);
        });
    }

    async updateSessionStatus(sessionId: string, status: 'idle' | 'working' | 'completed' | 'awaiting_review') {
        return this.mutex.runExclusive(async () => {
            const db = await this.ensureDb();
            await db.execute(`UPDATE chat_sessions SET status = $1 WHERE id = $2`, [status, sessionId]);
        });
    }

    async listAllSessions(): Promise<ChatSession[]> {
        return this.mutex.runExclusive(async () => {
            const db = await this.ensureDb();
            await reconcileSessionsFromDisk(db);
            return await db.select<ChatSession[]>(
                `SELECT * FROM chat_sessions 
                 WHERE tombstone = 0 
                 ORDER BY created_at DESC, id DESC`
            );
        });
    }

    async deleteSession(sessionId: string): Promise<void> {
        return this.mutex.runExclusive(async () => {
            const db = await this.ensureDb();
            const safeId = sessionId || '';
            const suffixPattern = `%::${safeId}`;
            await db.execute(`DELETE FROM chat_sessions WHERE id = $1`, [safeId]);
            await db.execute(`DELETE FROM chat_snapshot WHERE session_id = $1 OR project_id = $1 OR project_id LIKE $2`, [safeId, suffixPattern]);
            await db.execute(`DELETE FROM chat_ops WHERE project_id = $1 OR project_id LIKE $2`, [safeId, suffixPattern]);
            await db.execute(`DELETE FROM chat_outbox WHERE project_id = $1 OR project_id LIKE $2`, [safeId, suffixPattern]);
            await db.execute(`DELETE FROM chat_sync_state WHERE project_id = $1 OR project_id LIKE $2`, [safeId, suffixPattern]);
        });
    }

    async markSessionDeleted(sessionId: string): Promise<void> {
        return this.mutex.runExclusive(async () => {
            const db = await this.ensureDb();
            const safeId = sessionId || '';
            const suffixPattern = `%::${safeId}`;
            await db.execute(
                `UPDATE chat_sessions SET tombstone = 1, sync_status = 'pending_delete', is_active = 0, message_count = 0 WHERE id = $1`,
                [safeId]
            );
            await db.execute(`DELETE FROM chat_snapshot WHERE session_id = $1 OR project_id = $1 OR project_id LIKE $2`, [safeId, suffixPattern]);
            await db.execute(`DELETE FROM chat_ops WHERE project_id = $1 OR project_id LIKE $2`, [safeId, suffixPattern]);
            await db.execute(`DELETE FROM chat_outbox WHERE project_id = $1 OR project_id LIKE $2`, [safeId, suffixPattern]);
            await db.execute(`DELETE FROM chat_sync_state WHERE project_id = $1 OR project_id LIKE $2`, [safeId, suffixPattern]);
        });
    }

    async upsertCloudSession(session: ChatSession): Promise<void> {
        return this.mutex.runExclusive(async () => {
            const db = await this.ensureDb();
            await db.execute(
                `INSERT INTO chat_sessions (id, project_id, name, created_at, last_message_at, message_count, is_active, sync_status, tombstone, remote_version, remote_updated_at)
                 VALUES ($1, $2, $3, $4, $5, $6, 0, 'synced', 0, $7, $8)
                 ON CONFLICT(id) DO UPDATE SET
                    project_id=excluded.project_id,
                    name=CASE WHEN chat_sessions.is_custom_name = 1 THEN chat_sessions.name ELSE excluded.name END,
                    created_at=excluded.created_at,
                    last_message_at=MAX(COALESCE(chat_sessions.last_message_at, 0), excluded.last_message_at),
                    message_count=MAX(COALESCE(chat_sessions.message_count, 0), excluded.message_count),
                    sync_status=CASE WHEN chat_sessions.sync_status = 'pending_delete' THEN chat_sessions.sync_status ELSE 'synced' END,
                    tombstone=CASE WHEN chat_sessions.sync_status = 'pending_delete' THEN chat_sessions.tombstone ELSE 0 END,
                    remote_version=excluded.remote_version,
                    remote_updated_at=excluded.remote_updated_at`,
                [
                    session.id,
                    session.project_id,
                    session.name || 'New Chat',
                    session.created_at || Date.now(),
                    session.last_message_at || Date.now(),
                    session.message_count || 0,
                    session.remote_version || 0,
                    session.remote_updated_at || '',
                ]
            );
        });
    }

    async clearProjectData(projectId: string): Promise<void> {
        return this.mutex.runExclusive(async () => {
            const db = await this.ensureDb();
            await clearProjectDataFromDb(db, projectId);
        });
    }

    async runDatabaseMaintenance(): Promise<void> {
        return this.mutex.runExclusive(async () => {
            try {
                const db = await this.ensureDb();
                await runLocalDbMaintenance(db);
            } catch (err) {
                console.warn('[LocalDB] Background maintenance warning:', err);
            }
        });
    }

    async getActiveSession(projectId: string): Promise<ChatSession | null> {
        return this.mutex.runExclusive(async () => {
            const db = await this.ensureDb();
            const [raw, base, pSlash, pBackslash] = getProjectVariants(projectId);
            const rows = await db.select<ChatSession[]>(
                `SELECT * FROM chat_sessions 
                 WHERE (project_id = $1 OR project_id = $2 OR project_id LIKE $3 OR project_id LIKE $4) AND tombstone = 0 
                 ORDER BY is_active DESC, last_message_at DESC LIMIT 1`,
                [raw, base, pSlash, pBackslash]
            );
            return rows && rows.length > 0 ? rows[0] : null;
        });
    }

    async setActiveSession(projectId: string, sessionId: string): Promise<void> {
        return this.mutex.runExclusive(async () => {
            const db = await this.ensureDb();
            const [raw, base, pSlash, pBackslash] = getProjectVariants(projectId);
            await db.execute(
                `UPDATE chat_sessions SET is_active = 0 
                 WHERE (project_id = $1 OR project_id = $2 OR project_id LIKE $3 OR project_id LIKE $4)`,
                [raw, base, pSlash, pBackslash]
            );
            await db.execute(`UPDATE chat_sessions SET is_active = 1 WHERE id = $1`, [sessionId || '']);

            if (typeof localStorage !== 'undefined' && sessionId) {
                try {
                    localStorage.setItem(`arc_active_sid_${raw.toLowerCase()}`, sessionId);
                    localStorage.setItem(`arc_active_sid_${base.toLowerCase()}`, sessionId);
                    if (!raw.includes('::__')) {
                        localStorage.setItem('arc_active_sid_global', sessionId);
                    }
                } catch {}
            }
        });
    }

    async exportProjectData(projectId: string) {
        return this.mutex.runExclusive(async () => {
            const db = await this.ensureDb();
            return exportProjectDataFromDb(db, projectId);
        });
    }

    async importProjectData(
        newProjectId: string,
        data: {
            sessions?: ChatSession[];
            snapshots?: Record<string, any[]>;
            knowledgeItems?: any[];
        }
    ): Promise<void> {
        return this.mutex.runExclusive(async () => {
            const db = await this.ensureDb();
            await importProjectDataIntoDb(db, newProjectId, data);
        });
    }
}

export const localDB = new LocalDatabase();

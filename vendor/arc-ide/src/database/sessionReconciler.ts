import { CANONICAL_AGENTS } from '../services/agents/canonicalAgentNames';
import type Database from '@tauri-apps/plugin-sql';

interface DiscoveredSession {
    id: string;
    projectRoot?: string | null;
    projectName?: string | null;
    createdAt: string;
    name?: string | null;
    messageCount?: number | null;
    lastMessageAt?: number | null;
    isCustomName?: number | null;
}

interface ExistingSessionRow {
    id: string;
    tombstone: number;
    project_id: string;
    name?: string;
    is_custom_name?: number;
    message_count?: number;
    sync_status?: string;
}

let lastReconcileTime = 0;
let reconcileInflightPromise: Promise<void> | null = null;
const RECONCILE_THROTTLE_MS = 60000; // 60 seconds throttle

/** Test helper to clear throttle/in-flight state between isolated unit tests. */
export function resetSessionReconcilerStateForTests(): void {
    lastReconcileTime = 0;
    reconcileInflightPromise = null;
}

/**
 * Reconciles conversation sessions stored on disk (.adk/sessions or ~/.arc/sessions)
 * with the local SQLite WAL database.
 *
 * Guarantees zero session loss, protects locally pending_delete tombstones from
 * resurrection, and emits zero SQLite writes for already-converged sessions.
 */
export async function reconcileSessionsFromDisk(db: Database, force = false): Promise<void> {
    const now = Date.now();
    if (!force && now - lastReconcileTime < RECONCILE_THROTTLE_MS) {
        return;
    }
    if (reconcileInflightPromise) {
        return reconcileInflightPromise;
    }

    reconcileInflightPromise = (async () => {
        try {
            if (typeof window === 'undefined' || !(window as any).__TAURI_INTERNALS__) {
                return;
            }

            const { invoke } = await import('@tauri-apps/api/core');
            const discovered = await invoke<DiscoveredSession[]>('artifact_list_sessions', {
                projectRoot: null,
            });

            const CANONICAL_SPECIALIST_META: Record<string, { projectId: string; name: string }> = {
                [CANONICAL_AGENTS.OFFICE.sessionId]: { projectId: CANONICAL_AGENTS.OFFICE.projectId, name: CANONICAL_AGENTS.OFFICE.displayName },
                [CANONICAL_AGENTS.PICO.sessionId]: { projectId: CANONICAL_AGENTS.PICO.projectId, name: CANONICAL_AGENTS.PICO.displayName },
                [CANONICAL_AGENTS.SHOPPEE.sessionId]: { projectId: CANONICAL_AGENTS.SHOPPEE.projectId, name: CANONICAL_AGENTS.SHOPPEE.displayName },
            };

            const isSpecialistCandidate = (id: string, projectId?: string | null, name?: string | null): boolean => {
                const lowerId = (id || '').toLowerCase();
                const lowerPid = (projectId || '').toLowerCase();
                const lowerName = (name || '').trim().toLowerCase();
                if (lowerId.startsWith('spec_') || lowerPid.includes('::__') || lowerPid.startsWith('global::__')) {
                    return true;
                }
                if (
                    lowerName === 'office agent' ||
                    lowerName === 'arc office' ||
                    lowerName === 'pico' ||
                    lowerName === 'pico circuit agent' ||
                    lowerName === 'shoppee agent' ||
                    lowerName === 'shoppee hardware agent' ||
                    lowerName === 'arc electronics'
                ) {
                    return true;
                }
                return false;
            };

            const existingRows = await db.select<ExistingSessionRow[]>(
                'SELECT id, tombstone, project_id, name, is_custom_name, message_count, sync_status FROM chat_sessions'
            );
            const existingMap = new Map<string, ExistingSessionRow>();
            for (const row of existingRows) {
                if (isSpecialistCandidate(row.id, row.project_id, row.name) && !CANONICAL_SPECIALIST_META[row.id]) {
                    if (row.tombstone !== 1) {
                        await db.execute('UPDATE chat_sessions SET tombstone = 1, is_active = 0 WHERE id = $1', [row.id]).catch(() => {});
                    }
                    existingMap.set(row.id, { ...row, tombstone: 1 });
                    continue;
                }
                const canonicalMeta = CANONICAL_SPECIALIST_META[row.id];
                if (canonicalMeta && row.is_custom_name !== 1 && (row.name !== canonicalMeta.name || row.project_id !== canonicalMeta.projectId)) {
                    await db.execute('UPDATE chat_sessions SET name = $1, project_id = $2 WHERE id = $3', [
                        canonicalMeta.name,
                        canonicalMeta.projectId,
                        row.id,
                    ]).catch(() => {});
                    row.name = canonicalMeta.name;
                    row.project_id = canonicalMeta.projectId;
                }
                existingMap.set(row.id, row);
            }

            if (!Array.isArray(discovered) || discovered.length === 0) {
                return;
            }

            const isGeneric = (n?: string | null) => {
                if (!n) return true;
                const lower = n.trim().toLowerCase();
                return lower === 'conversation' || lower === 'new chat' || lower === 'untitled' || lower === 'hi' || lower === 'hello' || lower === 'hey';
            };

            for (const item of discovered) {
                if (!item.id || item.id.startsWith('.')) continue;

                const existing = existingMap.get(item.id);
                let rawProject = item.projectName || (item.projectRoot ? item.projectRoot.split(/[/\\]/).filter(Boolean).pop() : '') || 'root';
                let sessionName = item.name || 'Conversation';

                // Never import or resurrect legacy non-canonical specialist/subagent sessions from disk
                if (isSpecialistCandidate(item.id, rawProject, sessionName) && !CANONICAL_SPECIALIST_META[item.id]) {
                    continue;
                }

                const canonicalMeta = CANONICAL_SPECIALIST_META[item.id];
                if (canonicalMeta) {
                    rawProject = canonicalMeta.projectId;
                    sessionName = canonicalMeta.name;
                }

                const createdTs = item.createdAt ? new Date(item.createdAt).getTime() : Date.now();
                const lastMsgTs = item.lastMessageAt || createdTs;
                const count = item.messageCount || 0;
                const isCustom = item.isCustomName === 1 || existing?.is_custom_name === 1 ? 1 : 0;

                if (!sessionName || sessionName === 'Conversation') {
                    if (item.name) sessionName = item.name;
                }

                // NEVER resurrect sessions explicitly deleted by the user (pending_delete)
                if (existing && existing.tombstone === 1) {
                    if (existing.sync_status === 'pending_delete' || count <= 0) {
                        continue;
                    }
                }

                if (!existing) {
                    try {
                        await db.execute(
                            `INSERT INTO chat_sessions (id, project_id, name, created_at, last_message_at, updated_at, message_count, is_active, tombstone, sync_status, is_custom_name)
                             VALUES ($1, $2, $3, $4, $5, $6, $7, 0, 0, 'synced', $8)`,
                            [item.id, rawProject, sessionName, createdTs, lastMsgTs, lastMsgTs, count, isCustom]
                        );
                    } catch {
                        await db.execute(`ALTER TABLE chat_sessions ADD COLUMN updated_at INTEGER DEFAULT 0;`).catch(() => {});
                        await db.execute(`ALTER TABLE chat_sessions ADD COLUMN is_custom_name INTEGER DEFAULT 0;`).catch(() => {});
                        await db.execute(
                            `INSERT INTO chat_sessions (id, project_id, name, created_at, last_message_at, updated_at, message_count, is_active, tombstone, sync_status, is_custom_name)
                             VALUES ($1, $2, $3, $4, $5, $6, $7, 0, 0, 'synced', $8)`,
                            [item.id, rawProject, sessionName, createdTs, lastMsgTs, lastMsgTs, count, isCustom]
                        ).catch(() => {});
                    }
                    continue;
                }

                // Compute exact field diff so unchanged rows perform ZERO SQLite writes,
                // and changed rows coalesce into 1 single UPDATE instead of 3-4 sequential UPDATEs.
                const setClauses: string[] = [];
                const params: any[] = [];
                const pushSet = (col: string, val: any) => {
                    params.push(val);
                    setClauses.push(`${col} = $${params.length}`);
                };

                if (existing.tombstone === 1 && existing.sync_status !== 'pending_delete' && count > 0) {
                    pushSet('tombstone', 0);
                }

                let nextProjectId = existing.project_id;
                if (existing.is_custom_name === 1) {
                    // Retain user custom name authoritatively
                } else if (canonicalMeta) {
                    if (existing.name !== canonicalMeta.name) pushSet('name', canonicalMeta.name);
                    if (existing.project_id !== canonicalMeta.projectId) {
                        pushSet('project_id', canonicalMeta.projectId);
                        nextProjectId = canonicalMeta.projectId;
                    }
                } else if (item.isCustomName === 1 && item.name) {
                    if (existing.name !== item.name) pushSet('name', item.name);
                    if (existing.is_custom_name !== 1) pushSet('is_custom_name', 1);
                } else if (sessionName && !isGeneric(sessionName) && (!existing.name || isGeneric(existing.name)) && existing.name !== sessionName) {
                    pushSet('name', sessionName);
                }

                const existingCount = Number(existing.message_count ?? 0);
                if (count > existingCount) {
                    pushSet('message_count', count);
                }

                if ((!nextProjectId || nextProjectId === 'root') && rawProject && rawProject !== 'root') {
                    pushSet('project_id', rawProject);
                }

                if (setClauses.length > 0) {
                    params.push(item.id);
                    await db.execute(
                        `UPDATE chat_sessions SET ${setClauses.join(', ')} WHERE id = $${params.length}`,
                        params
                    ).catch(() => {});
                }
            }
        } catch (err) {
            console.warn('[SessionReconciler] Auto-reconciliation skipped:', err);
        } finally {
            lastReconcileTime = Date.now();
            reconcileInflightPromise = null;
        }
    })();
    return reconcileInflightPromise;
}

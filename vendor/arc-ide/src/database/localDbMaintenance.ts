import type Database from '@tauri-apps/plugin-sql';
import type { ChatSession } from './LocalDB';

export function getProjectVariants(projectId: string): [string, string, string, string] {
  const raw = (projectId || '').trim();
  const base = raw.replace(/\\/g, '/').split('/').filter(Boolean).pop() || raw;
  return [raw, base, `%/${base}`, `%\\${base}`];
}

export async function clearProjectDataFromDb(db: Database, projectId: string): Promise<void> {
  const [raw, base, pSlash, pBackslash] = getProjectVariants(projectId);
  if (!raw) return;
  const rawPrefix = `${raw}::%`;
  const basePrefix = `${base}::%`;

  await db.execute(
    `DELETE FROM chat_snapshot WHERE session_id IN (
      SELECT id FROM chat_sessions WHERE project_id = $1 OR project_id = $2 OR project_id LIKE $3 OR project_id LIKE $4 OR project_id LIKE $5 OR project_id LIKE $6
    )`,
    [raw, base, pSlash, pBackslash, rawPrefix, basePrefix]
  );
  await db.execute(
    `DELETE FROM chat_sessions WHERE project_id = $1 OR project_id = $2 OR project_id LIKE $3 OR project_id LIKE $4 OR project_id LIKE $5 OR project_id LIKE $6`,
    [raw, base, pSlash, pBackslash, rawPrefix, basePrefix]
  );
  await db.execute(
    `DELETE FROM chat_snapshot WHERE project_id = $1 OR project_id = $2 OR project_id LIKE $3 OR project_id LIKE $4 OR project_id LIKE $5 OR project_id LIKE $6`,
    [raw, base, pSlash, pBackslash, rawPrefix, basePrefix]
  );
  await db.execute(
    `DELETE FROM chat_ops WHERE project_id = $1 OR project_id = $2 OR project_id LIKE $3 OR project_id LIKE $4 OR project_id LIKE $5 OR project_id LIKE $6`,
    [raw, base, pSlash, pBackslash, rawPrefix, basePrefix]
  );
  await db.execute(
    `DELETE FROM chat_outbox WHERE project_id = $1 OR project_id = $2 OR project_id LIKE $3 OR project_id LIKE $4 OR project_id LIKE $5 OR project_id LIKE $6`,
    [raw, base, pSlash, pBackslash, rawPrefix, basePrefix]
  );
  await db.execute(
    `DELETE FROM chat_sync_state WHERE project_id = $1 OR project_id = $2 OR project_id LIKE $3 OR project_id LIKE $4 OR project_id LIKE $5 OR project_id LIKE $6`,
    [raw, base, pSlash, pBackslash, rawPrefix, basePrefix]
  );
  await db.execute(`DELETE FROM knowledge_items WHERE project_id = $1 OR project_id = $2`, [raw, base]);
  await db.execute(`DELETE FROM code_edges WHERE project_id = $1 OR project_id = $2`, [raw, base]);
}

export async function runLocalDbMaintenance(db: Database): Promise<void> {
  const sevenDaysAgo = Date.now() - 7 * 24 * 60 * 60 * 1000;

  await db.execute(
    `DELETE FROM chat_snapshot WHERE session_id IN (SELECT id FROM chat_sessions WHERE tombstone = 1)`
  );
  await db.execute(
    `DELETE FROM chat_snapshot WHERE session_id != '' AND session_id NOT IN (SELECT id FROM chat_sessions WHERE tombstone = 0)`
  );
  await db.execute(
    `DELETE FROM chat_sessions WHERE tombstone = 1 AND (sync_status = 'synced' OR last_message_at < $1)`,
    [sevenDaysAgo]
  );
  await db.execute(
    `DELETE FROM chat_sessions WHERE tombstone = 1 AND id NOT IN (
      SELECT id FROM chat_sessions WHERE tombstone = 1 ORDER BY last_message_at DESC LIMIT 100
    )`
  );
  await db.execute(
    `DELETE FROM mutations WHERE status = 'SYNCED' OR created_at < $1`,
    [sevenDaysAgo]
  );
  await db.execute(
    `DELETE FROM mutations WHERE id NOT IN (
      SELECT id FROM mutations ORDER BY created_at DESC LIMIT 500
    )`
  );
  await db.execute(
    `DELETE FROM device_telemetry WHERE id NOT IN (
      SELECT id FROM device_telemetry ORDER BY timestamp DESC LIMIT 1000
    )`
  );
  await db.execute(
    `DELETE FROM chat_ops WHERE op_id NOT IN (
      SELECT op_id FROM chat_ops ORDER BY seq DESC LIMIT 2000
    )`
  );
  await db.execute(
    `DELETE FROM chat_outbox WHERE op_id NOT IN (
      SELECT op_id FROM chat_outbox ORDER BY rowid DESC LIMIT 500
    )`
  );
  await db.execute(`PRAGMA wal_checkpoint(PASSIVE);`).catch(() => {});
  await db.execute(`PRAGMA optimize;`).catch(() => {});
}

export async function exportProjectDataFromDb(
  db: Database,
  projectId: string
): Promise<{
  sessions: ChatSession[];
  snapshots: Record<string, any[]>;
  knowledgeItems: any[];
}> {
  const safeProjectId = projectId || '';

  const sessions = await db.select<ChatSession[]>(
    `SELECT * FROM chat_sessions WHERE project_id = $1 AND tombstone = 0 ORDER BY created_at ASC`,
    [safeProjectId]
  );

  // Fetch all project/session snapshots + root snapshot in 1 single batched query instead of N+1 IPC round-trips
  const snapshots: Record<string, any[]> = {};
  const sessionIds = sessions.map((s) => s.id).filter(Boolean);
  const allParams: any[] = [safeProjectId, `${safeProjectId}::%`];
  let extraWhere = '';
  if (sessionIds.length > 0) {
    const placeholders = sessionIds.map((_, idx) => `${idx + 3}`).join(', ');
    allParams.push(...sessionIds);
    extraWhere = ` OR session_id IN (${placeholders}) OR project_id IN (${placeholders})`;
  }

  const snapshotRows = await db.select<{ project_id: string; session_id: string; snapshot_json: string }[]>(
    `SELECT project_id, session_id, snapshot_json FROM chat_snapshot
     WHERE project_id = $1 OR project_id LIKE $2${extraWhere}
     ORDER BY length(snapshot_json) DESC, updated_at DESC`,
    allParams
  );

  for (const row of snapshotRows || []) {
    if (!row.snapshot_json) continue;
    if (row.project_id === safeProjectId && !snapshots['root']) {
      try {
        snapshots['root'] = JSON.parse(row.snapshot_json);
      } catch {}
    }
    const matchedSession = sessions.find(
      (s) => row.session_id === s.id || row.project_id === `${safeProjectId}::${s.id}` || row.project_id === s.id
    );
    if (matchedSession && !snapshots[matchedSession.id]) {
      try {
        snapshots[matchedSession.id] = JSON.parse(row.snapshot_json);
      } catch {
        snapshots[matchedSession.id] = [];
      }
    }
  }

  let knowledgeItems: any[] = [];
  try {
    knowledgeItems = await db.select<any[]>(
      `SELECT * FROM knowledge_items WHERE project_id = $1`,
      [safeProjectId]
    );
  } catch {}

  return { sessions, snapshots, knowledgeItems };
}

export async function importProjectDataIntoDb(
  db: Database,
  newProjectId: string,
  data: {
    sessions?: ChatSession[];
    snapshots?: Record<string, any[]>;
    knowledgeItems?: any[];
  }
): Promise<void> {
  const safeProjectId = newProjectId || '';

  if (Array.isArray(data.sessions)) {
    for (const s of data.sessions) {
      const now = Date.now();
      await db.execute(
        `INSERT INTO chat_sessions (id, project_id, name, created_at, last_message_at, message_count, is_active, sync_status, tombstone, remote_version, remote_updated_at, status)
         VALUES ($1, $2, $3, $4, $5, $6, $7, 'synced', 0, 0, '', $8)
         ON CONFLICT(id) DO UPDATE SET
           project_id=excluded.project_id,
           name=excluded.name,
           last_message_at=excluded.last_message_at,
           message_count=excluded.message_count,
           status=excluded.status`,
        [
          s.id || crypto.randomUUID(),
          safeProjectId,
          s.name || 'Restored Chat',
          s.created_at || now,
          s.last_message_at || now,
          s.message_count || 0,
          s.is_active ? 1 : 0,
          s.status || 'idle',
        ]
      );
    }
  }

  if (data.snapshots && typeof data.snapshots === 'object') {
    for (const [sessionId, messages] of Object.entries(data.snapshots)) {
      const snapshotJson = JSON.stringify(messages || []);
      const snapshotKey = `${safeProjectId}::${sessionId}`;

      await db.execute(
        `INSERT INTO chat_snapshot(project_id, etag, version, to_seq, session_id, updated_at, snapshot_json)
         VALUES ($1, '', 1, $2, $3, $4, $5)
         ON CONFLICT(project_id) DO UPDATE SET
           session_id=excluded.session_id,
           snapshot_json=excluded.snapshot_json`,
        [
          snapshotKey,
          Array.isArray(messages) ? messages.length : 0,
          sessionId,
          new Date().toISOString(),
          snapshotJson,
        ]
      );
    }
  }

  if (Array.isArray(data.knowledgeItems)) {
    for (const item of data.knowledgeItems) {
      const now = Date.now();
      await db.execute(
        `INSERT INTO knowledge_items (id, project_id, title, content, tags, source, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         ON CONFLICT(id) DO UPDATE SET
           project_id=excluded.project_id,
           title=excluded.title,
           content=excluded.content,
           tags=excluded.tags,
           updated_at=excluded.updated_at`,
        [
          item.id || crypto.randomUUID(),
          safeProjectId,
          item.title || 'Restored Note',
          item.content || '',
          typeof item.tags === 'string' ? item.tags : JSON.stringify(item.tags || []),
          item.source || 'bundle',
          item.created_at || now,
          item.updated_at || now,
        ]
      );
    }
  }

  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('arc-sessions-imported', { detail: { projectId: safeProjectId } }));
  }
}

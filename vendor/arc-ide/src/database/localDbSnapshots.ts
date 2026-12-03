import type Database from '@tauri-apps/plugin-sql';
import type { ChatSnapshot } from './LocalDB';

export async function getChatSnapshotFromDb(
  db: Database,
  projectId: string,
  sessionId?: string
): Promise<ChatSnapshot | null> {
  const safeKey = projectId || '';
  const extractedSessionId = sessionId || (safeKey.includes('::') ? safeKey.split('::').pop() || '' : '');
  if (extractedSessionId) {
    const rows = await db.select<ChatSnapshot[]>(
      `SELECT * FROM chat_snapshot WHERE project_id = $1 OR session_id = $2 OR project_id LIKE $3 ORDER BY length(snapshot_json) DESC, updated_at DESC LIMIT 1`,
      [safeKey, extractedSessionId, `%::${extractedSessionId}`]
    );
    if (rows && rows.length > 0) {
      return rows[0];
    }
  } else {
    const rows = await db.select<ChatSnapshot[]>(
      `SELECT * FROM chat_snapshot WHERE project_id = $1 ORDER BY length(snapshot_json) DESC, updated_at DESC LIMIT 1`,
      [safeKey]
    );
    if (rows && rows.length > 0) {
      return rows[0];
    }
  }
  return null;
}

/**
 * Queries existing snapshot cardinality inside SQLite without transferring
 * multi-megabyte snapshot_json blobs over Tauri IPC or JSON.parsing on the UI thread.
 */
async function getExistingSnapshotMeta(
  db: Database,
  projectId: string,
  sessionId: string
): Promise<{ msgCount: number; byteLen: number } | null> {
  try {
    const metaRows = await db.select<{ msg_count: number; byte_len: number }[]>(
      `SELECT
         CASE WHEN json_valid(snapshot_json) THEN COALESCE(json_array_length(snapshot_json), 0) ELSE 0 END AS msg_count,
         length(snapshot_json) AS byte_len
       FROM chat_snapshot
       WHERE project_id = $1 OR (session_id = $2 AND session_id != '')
       ORDER BY length(snapshot_json) DESC
       LIMIT 1`,
      [projectId, sessionId]
    );
    if (metaRows && metaRows.length > 0) {
      return {
        msgCount: Number(metaRows[0].msg_count ?? 0),
        byteLen: Number(metaRows[0].byte_len ?? 0),
      };
    }
    return null;
  } catch {
    // Fallback if SQLite build lacks JSON1
    const rows = await db.select<{ snapshot_json: string }[]>(
      `SELECT snapshot_json FROM chat_snapshot WHERE project_id = $1 OR (session_id = $2 AND session_id != '') ORDER BY length(snapshot_json) DESC LIMIT 1`,
      [projectId, sessionId]
    ).catch(() => []);
    if (!rows || rows.length === 0 || !rows[0].snapshot_json) return null;
    try {
      const parsed = JSON.parse(rows[0].snapshot_json);
      return {
        msgCount: Array.isArray(parsed) ? parsed.length : 0,
        byteLen: rows[0].snapshot_json.length,
      };
    } catch {
      return { msgCount: 0, byteLen: rows[0].snapshot_json.length };
    }
  }
}

export async function saveChatSnapshotToDb(
  db: Database,
  projectId: string,
  data: {
    etag?: string;
    version?: number;
    to_seq?: number;
    session_id?: string;
    updated_at?: string;
    messages: any[];
    forceTruncate?: boolean;
  }
): Promise<void> {
  const safeProjectId = projectId || '';
  const safeSessionId = data.session_id || '';
  const incomingMsgs = Array.isArray(data.messages) ? data.messages : [];

  if (incomingMsgs.length === 0) {
    if (data.forceTruncate) {
      await db.execute(
        `DELETE FROM chat_snapshot WHERE project_id = $1 OR session_id = $2 OR project_id LIKE $3`,
        [safeProjectId, safeSessionId, `%::${safeSessionId}`]
      ).catch(() => {});
      return;
    }
    const existing = await getExistingSnapshotMeta(db, safeProjectId, safeSessionId);
    if (existing && (existing.msgCount > 0 || existing.byteLen > 2)) {
      return;
    }
  } else if (!data.forceTruncate) {
    const existing = await getExistingSnapshotMeta(db, safeProjectId, safeSessionId);
    if (existing && existing.msgCount > incomingMsgs.length) {
      console.warn(
        `[LocalDB] Blocked snapshot truncation: existing (${existing.msgCount} msgs) > incoming (${incomingMsgs.length} msgs). Preserving fuller local snapshot.`
      );
      return;
    }
  }

  const snapshotJson = JSON.stringify(incomingMsgs);

  await db.execute(
    `INSERT INTO chat_snapshot(project_id, etag, version, to_seq, session_id, updated_at, snapshot_json)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT(project_id) DO UPDATE SET
        etag=excluded.etag,
        version=excluded.version,
        to_seq=excluded.to_seq,
        session_id=excluded.session_id,
        updated_at=excluded.updated_at,
        snapshot_json=excluded.snapshot_json`,
    [
      safeProjectId,
      data.etag || '',
      data.version || 0,
      data.to_seq || 0,
      safeSessionId,
      data.updated_at || '',
      snapshotJson,
    ]
  );
}

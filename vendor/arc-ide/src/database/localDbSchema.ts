import type Database from '@tauri-apps/plugin-sql';

export const LOCAL_DB_SCHEMA_VERSION = 2;

export async function initializeLocalDbSchema(db: Database): Promise<void> {
  // Always apply fast per-connection SQLite runtime PRAGMAs (WAL + memory-mapped I/O)
  await db.execute(`PRAGMA busy_timeout = 5000;`);
  await db.execute(`PRAGMA journal_mode = WAL;`);
  await db.execute(`PRAGMA synchronous = NORMAL;`);
  await db.execute(`PRAGMA temp_store = MEMORY;`);
  await db.execute(`PRAGMA mmap_size = 67108864;`);
  await db.execute(`PRAGMA cache_size = -16000;`);
  await db.execute(`PRAGMA foreign_keys = ON;`);

  // Fast-path: skip all 25+ DDL & ALTER TABLE IPC calls on warm boot when schema is current
  try {
    const verRows = await db.select<{ user_version: number }[]>(`PRAGMA user_version;`);
    const currentVersion = Number(verRows?.[0]?.user_version ?? 0);
    if (currentVersion >= LOCAL_DB_SCHEMA_VERSION) {
      return;
    }
  } catch {
    // Fall through to full idempotent DDL if PRAGMA user_version read is unsupported
  }

  await db.execute(`
    CREATE TABLE IF NOT EXISTS mutations (
      id TEXT PRIMARY KEY,
      operation TEXT NOT NULL,
      target TEXT NOT NULL,
      payload TEXT NOT NULL,
      status TEXT DEFAULT 'PENDING',
      created_at INTEGER NOT NULL
    );
  `);

  await db.execute(`
    CREATE TABLE IF NOT EXISTS chat_snapshot (
      project_id TEXT PRIMARY KEY,
      etag TEXT DEFAULT '',
      version INTEGER DEFAULT 0,
      to_seq INTEGER DEFAULT 0,
      session_id TEXT DEFAULT '',
      updated_at TEXT DEFAULT '',
      snapshot_json TEXT NOT NULL
    );
  `);

  await db.execute(`
    CREATE TABLE IF NOT EXISTS chat_ops (
      project_id TEXT NOT NULL,
      seq INTEGER NOT NULL,
      op_id TEXT PRIMARY KEY,
      msg_id TEXT DEFAULT '',
      op_type TEXT NOT NULL,
      payload_json TEXT DEFAULT '{}',
      client_ts TEXT DEFAULT '',
      server_ts TEXT DEFAULT '',
      actor_device_id TEXT DEFAULT ''
    );
  `);

  await db.execute(`
    CREATE TABLE IF NOT EXISTS chat_outbox (
      op_id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      request_id TEXT DEFAULT '',
      base_etag TEXT DEFAULT '',
      payload_json TEXT NOT NULL,
      attempts INTEGER DEFAULT 0,
      next_retry_at INTEGER DEFAULT 0,
      status TEXT DEFAULT 'PENDING',
      last_error TEXT DEFAULT '',
      created_at INTEGER DEFAULT 0
    );
  `);

  await db.execute(`
    CREATE TABLE IF NOT EXISTS chat_sync_state (
      project_id TEXT PRIMARY KEY,
      last_ws_event_id TEXT DEFAULT '',
      last_sync_at TEXT DEFAULT '',
      dirty_flag INTEGER DEFAULT 0
    );
  `);

  await db.execute(`
    CREATE TABLE IF NOT EXISTS device_telemetry (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      device_mac TEXT NOT NULL,
      ram_free INTEGER,
      rssi INTEGER,
      uptime INTEGER,
      timestamp INTEGER NOT NULL
    );
  `);

  await db.execute(`CREATE INDEX IF NOT EXISTS idx_chat_ops_project_seq ON chat_ops(project_id, seq);`);
  await db.execute(`CREATE INDEX IF NOT EXISTS idx_chat_outbox_project_status ON chat_outbox(project_id, status);`);
  await db.execute(`CREATE INDEX IF NOT EXISTS idx_chat_snapshot_session ON chat_snapshot(session_id);`);
  await db.execute(`ALTER TABLE chat_outbox ADD COLUMN created_at INTEGER DEFAULT 0;`).catch(() => {});

  await db.execute(`
    CREATE TABLE IF NOT EXISTS chat_sessions (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      name TEXT DEFAULT 'New Chat',
      created_at INTEGER NOT NULL,
      last_message_at INTEGER DEFAULT 0,
      message_count INTEGER DEFAULT 0,
      is_active INTEGER DEFAULT 0,
      sync_status TEXT DEFAULT 'synced',
      tombstone INTEGER DEFAULT 0,
      remote_version INTEGER DEFAULT 0,
      remote_updated_at TEXT DEFAULT '',
      status TEXT DEFAULT 'idle',
      is_custom_name INTEGER DEFAULT 0,
      updated_at INTEGER DEFAULT 0
    );
  `);
  await db.execute(`CREATE INDEX IF NOT EXISTS idx_sessions_project ON chat_sessions(project_id, last_message_at DESC);`);
  await db.execute(`ALTER TABLE chat_sessions ADD COLUMN sync_status TEXT DEFAULT 'synced';`).catch(() => {});
  await db.execute(`ALTER TABLE chat_sessions ADD COLUMN tombstone INTEGER DEFAULT 0;`).catch(() => {});
  await db.execute(`ALTER TABLE chat_sessions ADD COLUMN remote_version INTEGER DEFAULT 0;`).catch(() => {});
  await db.execute(`ALTER TABLE chat_sessions ADD COLUMN remote_updated_at TEXT DEFAULT '';`).catch(() => {});
  await db.execute(`ALTER TABLE chat_sessions ADD COLUMN status TEXT DEFAULT 'idle';`).catch(() => {});
  await db.execute(`ALTER TABLE chat_sessions ADD COLUMN is_custom_name INTEGER DEFAULT 0;`).catch(() => {});
  await db.execute(`ALTER TABLE chat_sessions ADD COLUMN updated_at INTEGER DEFAULT 0;`).catch(() => {});

  await db.execute(`
    CREATE TABLE IF NOT EXISTS knowledge_items (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      title TEXT NOT NULL,
      content TEXT NOT NULL,
      tags TEXT DEFAULT '[]',
      source TEXT DEFAULT 'auto',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
  `);
  await db.execute(`CREATE INDEX IF NOT EXISTS idx_ki_project ON knowledge_items(project_id);`);

  await db.execute(`
    CREATE TABLE IF NOT EXISTS code_edges (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id TEXT NOT NULL,
      source_file TEXT NOT NULL,
      source_symbol TEXT NOT NULL,
      target_file TEXT NOT NULL,
      target_symbol TEXT NOT NULL,
      edge_type TEXT DEFAULT 'calls',
      updated_at INTEGER NOT NULL
    );
  `);
  await db.execute(`CREATE INDEX IF NOT EXISTS idx_edges_project ON code_edges(project_id);`);
  await db.execute(`CREATE INDEX IF NOT EXISTS idx_edges_target ON code_edges(target_symbol);`);

  await db.execute(`PRAGMA user_version = ${LOCAL_DB_SCHEMA_VERSION};`).catch(() => {});
}

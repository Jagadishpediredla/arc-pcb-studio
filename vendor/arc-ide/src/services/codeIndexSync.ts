import { invoke } from '@tauri-apps/api/core';

export interface CodeIndexStats {
  total_files: number;
  total_chunks: number;
  total_embedded_chunks: number;
  project_memories: number;
  global_memories: number;
}

function checkIsTauri(): boolean {
  return typeof window !== 'undefined' && Boolean((window as any).__TAURI_INTERNALS__ || (window as any).__TAURI__);
}

let lastFullIndexAt = 0;
const FULL_INDEX_DEBOUNCE_MS = 20_000;
let lastReconcileAt = 0;
const RECONCILE_DEBOUNCE_MS = 10_000;

function normalizePath(path: string): string {
  return path.replace(/\\/g, '/');
}

function resolveProjectPath(projectPath: string | undefined, path: string): string {
  if (!path) return '';
  const normalized = normalizePath(path);
  if (/^[a-zA-Z]:\//.test(normalized) || normalized.startsWith('/')) {
    return normalized;
  }
  if (!projectPath) return normalized;
  const base = normalizePath(projectPath).replace(/\/+$/, '');
  return `${base}/${normalized.replace(/^\/+/, '')}`;
}

function normalizeError(error: unknown): string {
  if (typeof error === 'string') return error;
  if (error && typeof error === 'object' && 'message' in error) {
    return String((error as any).message || error);
  }
  return String(error);
}

export function isIndexerBusyError(error: unknown): boolean {
  return normalizeError(error).toLowerCase().includes('already in progress');
}

export async function getCodeIndexStats(): Promise<CodeIndexStats | null> {
  if (!checkIsTauri()) return null;
  try {
    return await invoke<CodeIndexStats>('get_stats');
  } catch {
    return null;
  }
}

export function shouldBootstrapCodeIndex(stats: CodeIndexStats | null): boolean {
  if (!stats) return true;
  return stats.total_files === 0 || stats.total_chunks === 0;
}

export function needsEmbeddingReconcile(stats: CodeIndexStats | null): boolean {
  if (!stats) return false;
  return stats.total_chunks > 0 && stats.total_embedded_chunks < stats.total_chunks;
}

export async function runFullCodeIndex(reason: string, force = false): Promise<boolean> {
  if (!checkIsTauri()) return false;
  const now = Date.now();
  if (!force && now - lastFullIndexAt < FULL_INDEX_DEBOUNCE_MS) {
    return false;
  }
  lastFullIndexAt = now;
  try {
    await invoke('index_repo');
    console.log(`[CodeIndex] Full index triggered: ${reason}`);
    return true;
  } catch (error) {
    if (isIndexerBusyError(error)) return false;
    console.warn(`[CodeIndex] Full index failed (${reason}):`, error);
    return false;
  }
}

export async function reconcileEmbeddedChunks(reason: string, force = false): Promise<boolean> {
  if (!checkIsTauri()) return false;
  const now = Date.now();
  if (!force && now - lastReconcileAt < RECONCILE_DEBOUNCE_MS) {
    return false;
  }
  lastReconcileAt = now;
  try {
    await invoke('reconcile_embeddings');
    console.log(`[CodeIndex] Embedding reconcile triggered: ${reason}`);
    return true;
  } catch (error) {
    if (isIndexerBusyError(error)) return false;
    console.warn(`[CodeIndex] Embedding reconcile failed (${reason}):`, error);
    return false;
  }
}

// File extensions supported by the Rust code indexer.
// Any file NOT in this list will be silently skipped to avoid console error spam.
const INDEXABLE_EXTENSIONS = new Set([
  'cpp', 'c', 'h', 'hpp',
  'ino',
  'rs',
  'ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs',
  'py',
  'go',
  'java', 'kt',
  'cs',
  'swift',
  'md',
]);

function isIndexableFile(path: string): boolean {
  const ext = path.split('.').pop()?.toLowerCase() ?? '';
  return INDEXABLE_EXTENSIONS.has(ext);
}

export async function syncIndexedFile(path: string, reason: string): Promise<boolean> {
  if (!checkIsTauri() || !path) return false;
  // Silently skip file types the Rust indexer does not support.
  // This prevents console.warn spam and avoids triggering a fallback full-index
  // every time a .md, .txt, or other non-code file is auto-saved.
  if (!isIndexableFile(path)) {
    return false;
  }
  try {
    await invoke('sync_file', { path });
    console.log(`[CodeIndex] File sync triggered: ${reason} -> ${path}`);
    return true;
  } catch (error) {
    if (isIndexerBusyError(error)) return false;
    console.warn(`[CodeIndex] File sync failed (${reason}) for ${path}:`, error);
    return runFullCodeIndex(`${reason}:fallback`, true);
  }
}

export async function syncIndexedFiles(
  paths: string[],
  reason: string,
  projectPath?: string,
): Promise<void> {
  if (!checkIsTauri() || paths.length === 0) return;

  const uniquePaths = Array.from(
    new Set(
      paths
        .map((path) => resolveProjectPath(projectPath, path))
        .filter(Boolean),
    ),
  );

  if (uniquePaths.length === 0) return;

  for (const path of uniquePaths) {
    await syncIndexedFile(path, reason);
  }
}

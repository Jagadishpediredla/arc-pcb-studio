import { invoke } from '@tauri-apps/api/core';
import { PortSession } from './serialTypes';

const isTauri = typeof window !== 'undefined' && !!(window as any).__TAURI__;

export async function flushSessionFileLogger(session?: PortSession): Promise<void> {
  if (!session || !session.fileLogger) return;

  if (session.fileLogger.flushTimer) {
    clearTimeout(session.fileLogger.flushTimer);
    session.fileLogger.flushTimer = null;
  }

  const chunk = session.fileLogger.pendingChunk;
  if (chunk.length === 0) return;

  session.fileLogger.pendingChunk = [];
  const payload = chunk.join('\n') + '\n';
  try {
    if (isTauri) {
      await invoke('append_file', { path: session.fileLogger.filePath, content: payload });
    } else if (typeof process !== 'undefined' && process.versions?.node) {
      const fs = (process as any).getBuiltinModule
        ? (process as any).getBuiltinModule('fs')
        : (globalThis as any).require?.('fs');
      fs.appendFileSync(session.fileLogger.filePath, payload, 'utf8');
    }
  } catch (e) {
    console.error(`[SerialFileLogger] Failed to append log chunk to ${session.fileLogger.filePath}:`, e);
  }
}

export function queueFileLogLines(session: PortSession, lines: string[]): void {
  if (!session.fileLogger || lines.length === 0) return;
  session.fileLogger.pendingChunk.push(...lines);
  session.fileLogger.totalLines += lines.length;
  if (!session.fileLogger.flushTimer) {
    session.fileLogger.flushTimer = setTimeout(() => {
      void flushSessionFileLogger(session);
    }, 250);
  }
}

export async function stopSessionFileLogger(
  session?: PortSession
): Promise<{ filePath: string; totalLines: number } | null> {
  if (!session || !session.fileLogger) return null;

  await flushSessionFileLogger(session);
  const result = {
    filePath: session.fileLogger.filePath,
    totalLines: session.fileLogger.totalLines
  };
  session.fileLogger = undefined;
  return result;
}

import { PortSession, normalizePortPath, portsMatch } from './serialTypes';

export class SerialSessionStore {
  public sessions: Map<string, PortSession> =
    (globalThis as any).__arcSerialSessions__ =
      (globalThis as any).__arcSerialSessions__ || new Map();

  public nodeProcesses: Map<string, any> =
    (globalThis as any).__arcSerialNodeProcesses__ =
      (globalThis as any).__arcSerialNodeProcesses__ || new Map();

  public getSession(port?: string | null): PortSession | undefined {
    if (!port) return undefined;
    const norm = normalizePortPath(port);
    let session = this.sessions.get(norm) || this.sessions.get(port);
    if (!session) {
      for (const [key, sess] of this.sessions.entries()) {
        if (portsMatch(key, norm)) {
          return sess;
        }
      }
    }
    return session;
  }

  public setSession(port: string, session: PortSession): void {
    const norm = normalizePortPath(port);
    if (typeof session.totalLinesReceived !== 'number') {
      session.totalLinesReceived = session.lineBuffer.length;
    }
    session.port = norm;
    // Remove any legacy non-canonical alias pointing to the same physical port
    for (const key of Array.from(this.sessions.keys())) {
      if (key !== norm && portsMatch(key, norm)) {
        this.sessions.delete(key);
      }
    }
    this.sessions.set(norm, session);
  }

  public deleteSession(port: string): void {
    const norm = normalizePortPath(port);
    for (const key of Array.from(this.sessions.keys())) {
      if (key === port || key === norm || portsMatch(key, norm)) {
        this.sessions.delete(key);
      }
    }
  }

  public isPortOpen(port: string): boolean {
    const norm = normalizePortPath(port);
    for (const [key, sess] of this.sessions.entries()) {
      if (portsMatch(key, norm) && sess.isOpen) {
        return true;
      }
    }
    return false;
  }

  /**
   * Appends a line into the shared ring buffer while advancing the monotonic cursor.
   */
  public appendLine(session: PortSession, line: string, maxBuffer: number): number {
    session.lineBuffer.push(line);
    session.totalLinesReceived = (session.totalLinesReceived ?? (session.lineBuffer.length - 1)) + 1;
    if (session.lineBuffer.length > maxBuffer) {
      session.lineBuffer.splice(0, session.lineBuffer.length - maxBuffer);
    }
    return session.totalLinesReceived;
  }

  public getBufferedLines(port?: string | null): string[] {
    const session = this.getSession(port);
    return session ? [...session.lineBuffer] : [];
  }

  /**
   * Returns the monotonic cursor for non-destructive shared reads.
   * Safe even after `lineBuffer` wraps at MAX_BUFFER.
   */
  public getReadCursor(port?: string | null): number {
    const session = this.getSession(port);
    if (!session) return 0;
    return session.totalLinesReceived ?? session.lineBuffer.length;
  }

  public getLineCount(port?: string | null): number {
    return this.getReadCursor(port);
  }

  /**
   * Non-destructive cursor read: returns all lines arrived after `cursor` without
   * clearing or disturbing any other consumer (Monitor, Control Panel, Agents, Scripts).
   */
  public readSince(cursor: number, port?: string | null): { lines: string[]; nextCursor: number } {
    const session = this.getSession(port);
    if (!session) return { lines: [], nextCursor: cursor };
    const total = session.totalLinesReceived ?? session.lineBuffer.length;
    const bufferStartCursor = total - session.lineBuffer.length;
    if (cursor >= total) {
      return { lines: [], nextCursor: total };
    }
    const startOffset = Math.max(0, cursor - bufferStartCursor);
    return {
      lines: session.lineBuffer.slice(startOffset),
      nextCursor: total
    };
  }

  public getLinesAfter(index: number, port?: string | null): string[] {
    return this.readSince(index, port).lines;
  }

  public getLastDataAge(port?: string | null): number {
    const session = this.getSession(port);
    if (!session || !session.lastDataTimestamp) return -1;
    return Date.now() - session.lastDataTimestamp;
  }

  public clearBuffer(port?: string | null): void {
    if (!port) return;
    const norm = normalizePortPath(port);
    const session = this.getSession(norm);
    if (session) {
      session.lineBuffer = [];
      session.partialLine = '';
      session.skipFirstPartial = !norm.startsWith('ble://');
    }
  }
}

export const serialSessionStore = new SerialSessionStore();

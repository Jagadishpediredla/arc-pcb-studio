/**
 * Standardized Shared Serial Transport Pipeline (TX Serialization, Command Deduplication, RX Sequence Gate).
 *
 * Ensures every serial consumer (Serial Monitor, Control Panel, Agents, USBP, Scripting)
 * shares one physical port without blocking, without duplicate prints, and without
 * duplicate or interleaved command transmissions.
 */

export type SerialWriteSource =
  | 'monitor'
  | 'control-panel'
  | 'agent'
  | 'script'
  | 'usbp'
  | 'system';

export type SerialLineEnding = 'auto' | 'none' | 'lf' | 'cr' | 'crlf';

export interface SerialWriteOptions {
  source?: SerialWriteSource;
  /**
   * Controls line-ending normalization:
   * - 'auto' (default): appends '\n' ONLY if payload does not already end in '\r' or '\n'
   * - 'none': transmits payload verbatim (used when caller already applied exact user line ending)
   * - 'lf' / 'cr' / 'crlf': strips trailing CR/LF and appends the exact requested terminator
   */
  lineEnding?: SerialLineEnding;
  /**
   * Suppresses identical (port, source, payload) writes within this window (ms)
   * to prevent accidental double-sends from UI bounce, double event relays, or retries.
   * Defaults to 80ms. Pass 0 to explicitly allow back-to-back identical frames.
   */
  dedupeWindowMs?: number;
}

export function formatSerialPayload(
  data: string,
  lineEnding: SerialLineEnding = 'auto'
): string {
  if (lineEnding === 'none') {
    return data;
  }
  if (lineEnding === 'auto') {
    if (data.endsWith('\n') || data.endsWith('\r')) {
      return data;
    }
    return data.length > 0 ? `${data}\n` : '\n';
  }
  const stripped = data.replace(/[\r\n]+$/, '');
  const suffix = lineEnding === 'crlf' ? '\r\n' : lineEnding === 'cr' ? '\r' : '\n';
  return `${stripped}${suffix}`;
}

interface RecentWriteEntry {
  key: string;
  ts: number;
}

/**
 * Per-port serialized TX queue with short-window identical-command deduplication.
 * Prevents interleaved IPC writes and suppresses accidental duplicate sends.
 */
export class SerialWriteQueue {
  private readonly queues = new Map<string, Promise<boolean>>();
  private readonly recentWrites = new Map<string, RecentWriteEntry>();

  public enqueue(
    normPort: string,
    payload: string,
    source: SerialWriteSource,
    dedupeWindowMs: number,
    writer: () => Promise<boolean>
  ): Promise<boolean> {
    const now = Date.now();
    const dedupeKey = `${source}::${payload}`;

    if (dedupeWindowMs > 0) {
      const prev = this.recentWrites.get(normPort);
      if (prev && prev.key === dedupeKey && now - prev.ts < dedupeWindowMs) {
        return Promise.resolve(true);
      }
    }
    this.recentWrites.set(normPort, { key: dedupeKey, ts: now });

    const prevChain = this.queues.get(normPort) ?? Promise.resolve(true);
    const next = prevChain
      .catch(() => true)
      .then(async () => {
        try {
          return await writer();
        } catch {
          return false;
        }
      });

    this.queues.set(normPort, next);
    void next.finally(() => {
      if (this.queues.get(normPort) === next) {
        this.queues.delete(normPort);
      }
    });
    return next;
  }

  public resetPort(normPort: string): void {
    this.recentWrites.delete(normPort);
  }
}

/**
 * Per-port monotonic sequence gate for backend `serial-data` events.
 * Guarantees strictly once-only RX delivery even across HMR reloads or overlapping listeners.
 */
export class SerialRxDeduplicator {
  private readonly lastSeqByPort = new Map<string, number>();

  public shouldAccept(normPort: string, seq?: number): boolean {
    if (typeof seq !== 'number' || !Number.isFinite(seq) || seq <= 0) {
      return true;
    }
    const prev = this.lastSeqByPort.get(normPort) ?? 0;
    if (seq <= prev) {
      return false;
    }
    this.lastSeqByPort.set(normPort, seq);
    return true;
  }

  public resetPort(normPort: string): void {
    this.lastSeqByPort.delete(normPort);
  }
}

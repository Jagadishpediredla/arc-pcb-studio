import { HardwareRuntimeSnapshot, HardwareRuntimeValue, PendingUSBPCommand, USBPMetadata } from '../../types';
import { normalizePortPath, portsMatch } from '../serial/serialTypes';

type CommandSource = PendingUSBPCommand['source'];

const STREAMING_STALE_MS = 2500;
const COMMAND_TIMEOUT_MS = 2500;

class HardwareStateService {
  private port: string | null = null;
  private baud: number | null = null;
  private connected = false;
  private lastTelemetryAt: number | null = null;
  private values = new Map<string, HardwareRuntimeValue>();
  private pending = new Map<string, PendingUSBPCommand>();
  private cleanupTimer: ReturnType<typeof setTimeout> | null = null;
  private staleTimer: ReturnType<typeof setTimeout> | null = null;
  private emitScheduled = false;

  constructor() {
    if (typeof window !== 'undefined') {
      if (typeof (globalThis as any).__arcHardwareStateUnlisten__ === 'function') {
        try { (globalThis as any).__arcHardwareStateUnlisten__(); } catch {}
      }
      const onMonitorState = (event: Event) => {
        const detail = (event as CustomEvent).detail || {};
        this.setMonitorState(detail.port ?? null, !!detail.isOpen, detail.baud ?? null);
      };
      window.addEventListener('serial-monitor-state' as any, onMonitorState);
      (globalThis as any).__arcHardwareStateUnlisten__ = () => {
        window.removeEventListener('serial-monitor-state' as any, onMonitorState);
      };
    }
  }

  public setMonitorState(port: string | null, isOpen: boolean, baud: number | null = null) {
    const normPort = port ? normalizePortPath(port) : null;

    // Ignore close events for unrelated secondary ports when primary port is still open
    if (!isOpen && this.connected && this.port && normPort && !portsMatch(this.port, normPort)) {
      for (const [id, cmd] of this.pending.entries()) {
        if (cmd.status === 'pending' && portsMatch(cmd.port, normPort)) {
          this.pending.set(id, { ...cmd, status: 'failed', updatedAt: Date.now() });
        }
      }
      this.scheduleEmit();
      return;
    }

    const portChanged = Boolean(normPort && this.port && !portsMatch(this.port, normPort));
    this.port = normPort;
    this.connected = isOpen;
    this.baud = isOpen ? (typeof baud === 'number' ? baud : this.baud) : null;

    if (portChanged) {
      this.lastTelemetryAt = null;
      this.values.clear();
      this.pending.clear();
      this.clearStaleTimer();
    }

    if (!isOpen) {
      this.lastTelemetryAt = null;
      this.clearStaleTimer();
      const now = Date.now();
      for (const [id, cmd] of this.pending.entries()) {
        if (cmd.status === 'pending' && (!normPort || portsMatch(cmd.port, normPort))) {
          this.pending.set(id, { ...cmd, status: 'failed', updatedAt: now });
        }
      }
    }

    this.emitNow();
  }

  public registerCommand(port: string, key: string, value: any, source: CommandSource): PendingUSBPCommand {
    const normPort = normalizePortPath(port);
    const now = Date.now();

    // Supersede any older in-flight pending command for the exact same (port, key)
    // so rapid slider drags never trigger false timeouts on superseded intermediate values.
    for (const [id, existing] of this.pending.entries()) {
      if (existing.status === 'pending' && existing.key === key && portsMatch(existing.port, normPort)) {
        this.pending.delete(id);
      }
    }

    const command: PendingUSBPCommand = {
      id: `cmd_${now}_${Math.random().toString(36).slice(2, 8)}`,
      port: normPort,
      key,
      value,
      source,
      status: 'pending',
      createdAt: now,
      updatedAt: now,
    };
    this.pending.set(command.id, command);
    this.scheduleCleanup();
    this.scheduleEmit();
    return command;
  }

  public failCommand(id: string) {
    const existing = this.pending.get(id);
    if (!existing) return;
    this.pending.set(id, { ...existing, status: 'failed', updatedAt: Date.now() });
    this.scheduleCleanup();
    this.scheduleEmit();
  }

  public recordTelemetry(
    key: string,
    value: any,
    timestamp: number,
    port?: string,
    meta?: USBPMetadata
  ) {
    const normPort = port ? normalizePortPath(port) : this.port || undefined;
    this.lastTelemetryAt = timestamp;
    if (normPort && !this.port) {
      this.port = normPort;
      this.connected = true;
    }

    const prev = this.values.get(key);
    this.values.set(key, {
      key,
      value,
      port: normPort,
      meta: meta ?? prev?.meta,
      lastUpdated: timestamp,
      source: 'telemetry',
    });

    for (const [id, cmd] of this.pending.entries()) {
      if (cmd.status !== 'pending') continue;
      if (cmd.key !== key) continue;
      if (normPort && cmd.port && !portsMatch(cmd.port, normPort)) continue;
      if (!this.valuesEqual(cmd.value, value)) continue;
      this.pending.set(id, {
        ...cmd,
        status: 'confirmed',
        updatedAt: timestamp,
        matchedAt: timestamp,
      });
    }

    this.scheduleStaleCheck();
    this.scheduleCleanup();
    this.scheduleEmit();
  }

  public getSnapshot(): HardwareRuntimeSnapshot {
    const values: Record<string, HardwareRuntimeValue> = {};
    for (const [key, value] of this.values.entries()) {
      values[key] = value;
    }

    const now = Date.now();
    const streaming = this.connected && !!this.lastTelemetryAt && (now - this.lastTelemetryAt) < STREAMING_STALE_MS;

    return {
      port: this.port,
      baud: this.baud,
      connected: this.connected,
      streaming,
      lastTelemetryAt: this.lastTelemetryAt,
      values,
      pendingCommands: Array.from(this.pending.values()).sort((a, b) => b.createdAt - a.createdAt),
    };
  }

  private clearStaleTimer() {
    if (this.staleTimer) {
      clearTimeout(this.staleTimer);
      this.staleTimer = null;
    }
  }

  private scheduleStaleCheck() {
    this.clearStaleTimer();
    this.staleTimer = setTimeout(() => {
      this.staleTimer = null;
      this.emitNow();
    }, STREAMING_STALE_MS + 100);
  }

  private expirePending() {
    this.cleanupTimer = null;
    const now = Date.now();
    let changed = false;
    for (const [id, cmd] of this.pending.entries()) {
      if (cmd.status === 'pending' && now - cmd.createdAt > COMMAND_TIMEOUT_MS) {
        this.pending.set(id, { ...cmd, status: 'timeout', updatedAt: now });
        changed = true;
      }
      if (cmd.status !== 'pending' && now - cmd.updatedAt > 10000) {
        this.pending.delete(id);
        changed = true;
      }
    }
    if (this.pending.size > 0) {
      this.scheduleCleanup();
    }
    if (changed) this.scheduleEmit();
  }

  private scheduleCleanup() {
    if (this.cleanupTimer || this.pending.size === 0) return;
    this.cleanupTimer = setTimeout(() => this.expirePending(), 1000);
  }

  private valuesEqual(a: any, b: any): boolean {
    if (typeof a === 'number' && typeof b === 'number') {
      return Math.abs(a - b) < 0.0001;
    }
    if ((typeof a === 'number' && typeof b === 'string') || (typeof a === 'string' && typeof b === 'number')) {
      const na = Number(a);
      const nb = Number(b);
      if (!Number.isNaN(na) && !Number.isNaN(nb)) {
        return Math.abs(na - nb) < 0.0001;
      }
    }
    return this.normalizeValue(a) === this.normalizeValue(b);
  }

  private normalizeValue(value: any): string {
    if (value === null || value === undefined) return '';
    if (typeof value === 'number' || typeof value === 'boolean') return String(value);
    if (typeof value === 'string') return value.trim();

    try {
      return JSON.stringify(value);
    } catch {
      return String(value);
    }
  }

  private scheduleEmit() {
    if (typeof window === 'undefined' || this.emitScheduled) return;
    this.emitScheduled = true;
    const flush = () => {
      this.emitScheduled = false;
      this.emitNow();
    };
    if (typeof requestAnimationFrame !== 'undefined' && (typeof document === 'undefined' || !document.hidden)) {
      requestAnimationFrame(flush);
    } else {
      setTimeout(flush, 32);
    }
  }

  private emitNow() {
    if (typeof window === 'undefined') return;
    window.dispatchEvent(new CustomEvent('hardware-state-updated', {
      detail: this.getSnapshot(),
    }));
  }
}

export const hardwareState: HardwareStateService =
  (globalThis as any).__arcHardwareStateInstance__ =
    (globalThis as any).__arcHardwareStateInstance__ || new HardwareStateService();

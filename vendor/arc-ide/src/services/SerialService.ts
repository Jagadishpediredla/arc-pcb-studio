/**
 * SerialService.ts — Unified Multi-Device Serial Communication Hub
 *
 * Single Source of Truth for all hardware serial communication in Arc IDE:
 *  - Concurrent multi-device connections (open multiple COM ports simultaneously).
 *  - Zero port-locking collisions across Serial Monitor, Serial Plotter, Control Panel, and AI Agent tools.
 *  - Persistent device custom nicknames (identifies devices even if switched to different USB ports).
 *  - 1-click Force Release / Unlock for ports held by external processes.
 *
 * Events published to window:
 *  - 'serial:monitor-state' : { port, isOpen, baud, timestamp } — connection state changed
 *  - 'serial:lines-batch'   : { lines: {port, line, timestamp}[] } — batched text lines (60fps)
 *  - 'serial:data'          : { port, key, value, timestamp }      — parsed USBP telemetry
 */

import { invoke } from '@tauri-apps/api/core';
import { listen, UnlistenFn } from '@tauri-apps/api/event';
import { usbpBridge } from './adk/usbp_bridge';
import { deviceAliasStore } from './deviceAliasStore';
import { arcEventBus } from './arcEventBus';
import { soundService } from './soundService';
import { notificationService } from './notificationService';
import { redactSecrets } from '../utils/security';
import { arcBleClient } from './ble/arc-ble-client';

import {
  PortSession,
  SerialDataPayload,
  DetectedPortDetails,
  normalizePortPath,
  portsMatch
} from './serial/serialTypes';
import { serialSessionStore } from './serial/serialSessionStore';
import {
  SerialWriteQueue,
  SerialRxDeduplicator,
  SerialWriteOptions,
  formatSerialPayload
} from './serial/serialTransport';
import { IDisposable, toDisposable } from '../utils/lifecycleDisposable';
import { serialPortDiscovery } from './serial/serialPortDiscovery';
import {
  queueFileLogLines,
  stopSessionFileLogger
} from './serial/serialFileLogger';
import {
  forceReleasePort,
  pulseReset as pulseResetHelper,
  pulseBootloader as pulseBootloaderHelper
} from './serial/serialHardwareControl';

// Re-export core types & functions for 100% backward compatibility
export { normalizePortPath, portsMatch };
export type { DetectedPortDetails, PortSession };

const isTauri = typeof window !== 'undefined' && !!(window as any).__TAURI__;

let nodeCp: any = null;
if (typeof process !== 'undefined' && process.versions?.node) {
  try {
    if (typeof (process as any).getBuiltinModule === 'function') {
      nodeCp = (process as any).getBuiltinModule('child_process');
    } else {
      const req = (globalThis as any).require;
      nodeCp = req('child_process');
    }
  } catch {}
}

class SerialServiceClass {
  private primaryPort: string | null = null;
  private primaryBaud: number = 115200;
  private readonly writeQueue = new SerialWriteQueue();
  private readonly rxDeduplicator = new SerialRxDeduplicator();
  private readonly inFlightConnects = new Map<string, Promise<{ success: boolean; error?: string }>>();
  private readonly MAX_BUFFER = 2000;

  public customParser: ((line: string, emit: Function, log: Function) => void) | null = null;

  private pendingLines: { port: string; line: string; timestamp: number }[] = [];
  private batchTimer: any = null;

  private unlisten: UnlistenFn | null = null;
  private unlistenBoard: UnlistenFn | null = null;
  private unlistenDisconnected: UnlistenFn | null = null;
  private unlistenLag: UnlistenFn | null = null;
  private static _initialized = false;
  private static _initializing = false;

  async init(): Promise<void> {
    if (!isTauri) return;
    if (SerialServiceClass._initialized || SerialServiceClass._initializing) return;
    SerialServiceClass._initializing = true;

    if ((globalThis as any).__arcSerialDataUnlisten__) {
      try { (globalThis as any).__arcSerialDataUnlisten__(); } catch {}
      (globalThis as any).__arcSerialDataUnlisten__ = null;
    }
    if ((globalThis as any).__arcBoardEventUnlisten__) {
      try { (globalThis as any).__arcBoardEventUnlisten__(); } catch {}
      (globalThis as any).__arcBoardEventUnlisten__ = null;
    }
    if ((globalThis as any).__arcSerialDisconnectedUnlisten__) {
      try { (globalThis as any).__arcSerialDisconnectedUnlisten__(); } catch {}
      (globalThis as any).__arcSerialDisconnectedUnlisten__ = null;
    }
    if ((globalThis as any).__arcSerialLagUnlisten__) {
      try { (globalThis as any).__arcSerialLagUnlisten__(); } catch {}
      (globalThis as any).__arcSerialLagUnlisten__ = null;
    }
    if ((globalThis as any).__arcBleSerialCallbackUnsub__) {
      try { (globalThis as any).__arcBleSerialCallbackUnsub__(); } catch {}
      (globalThis as any).__arcBleSerialCallbackUnsub__ = null;
    }
    if ((globalThis as any).__arcBleStatusUnsub__) {
      try { (globalThis as any).__arcBleStatusUnsub__(); } catch {}
      (globalThis as any).__arcBleStatusUnsub__ = null;
    }

    try {
      if (this.unlisten) {
        try { this.unlisten(); } catch {}
        this.unlisten = null;
      }
      if (this.unlistenBoard) {
        try { this.unlistenBoard(); } catch {}
        this.unlistenBoard = null;
      }

      this.unlisten = await listen<SerialDataPayload>('serial-data', event => {
        this.onRawData(event.payload);
      });
      (globalThis as any).__arcSerialDataUnlisten__ = this.unlisten;

      this.unlistenDisconnected = await listen<{ port: string; reason?: string }>('serial-disconnected', event => {
        const rawPort = event.payload?.port;
        if (!rawPort) return;
        const normPort = normalizePortPath(rawPort);
        const wasOpen = serialSessionStore.isPortOpen(normPort);
        this.writeQueue.resetPort(normPort);
        this.rxDeduplicator.resetPort(normPort);
        serialSessionStore.deleteSession(normPort);
        usbpBridge.clearPort(normPort);
        if (this.primaryPort && portsMatch(this.primaryPort, normPort)) {
          this.primaryPort = serialSessionStore.sessions.keys().next().value || null;
        }
        if (wasOpen) {
          this.emitState(normPort, false);
          if (typeof window !== 'undefined') {
            window.dispatchEvent(new CustomEvent('serial-error', {
              detail: {
                port: normPort,
                error: event.payload?.reason || `Serial device disconnected on ${normPort}`
              }
            }));
          }
        }
      });
      (globalThis as any).__arcSerialDisconnectedUnlisten__ = this.unlistenDisconnected;

      this.unlistenLag = await listen<{ port: string; dropped: number }>('serial-lag-dropped', event => {
        const { port: rawPort, dropped } = event.payload || {};
        if (!rawPort || !dropped) return;
        if (typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent('serial-error', {
            detail: {
              port: normalizePortPath(rawPort),
              error: `Serial RX buffer overflow on ${normalizePortPath(rawPort)}: ${dropped} chunk(s) dropped due to high baud rate.`
            }
          }));
        }
      });
      (globalThis as any).__arcSerialLagUnlisten__ = this.unlistenLag;

      this.unlistenBoard = await listen<any>('board-event', event => {
        const { eventType, port, matching_boards } = event.payload;
        if (eventType === 'add') {
          const details: DetectedPortDetails = {
            path: port.address || port.label,
            label: port.label,
            board: matching_boards?.[0]?.name,
            manufacturer: port.manufacturer,
            serialNumber: port.serial_number,
            vendorId: port.vendor_id,
            productId: port.product_id
          };
          details.nickname = deviceAliasStore.getNickname({
            port: details.path,
            serialNumber: details.serialNumber,
            vendorId: details.vendorId,
            productId: details.productId,
            boardName: details.board
          });
          serialPortDiscovery.setDetectedPort(details.path, details);
          if (!arcBleClient.isSamePhysicalDeviceAsBle(details)) {
            soundService.play('device_connected');
          }
        } else if (eventType === 'remove') {
          const portPath = normalizePortPath(port.address || port.label);
          const wasBleLinked = Boolean(arcBleClient.isSamePhysicalDeviceAsBle(portPath));
          const wasOpen = serialSessionStore.isPortOpen(portPath);
          serialPortDiscovery.deleteDetectedPort(portPath);
          this.writeQueue.resetPort(portPath);
          this.rxDeduplicator.resetPort(portPath);
          serialSessionStore.deleteSession(portPath);
          usbpBridge.clearPort(portPath);
          if (this.primaryPort && portsMatch(this.primaryPort, portPath)) {
            this.primaryPort = serialSessionStore.sessions.keys().next().value || null;
          }
          if (wasOpen) {
            this.emitState(portPath, false);
          }
          if (!wasBleLinked) {
            soundService.play('device_disconnected');
          }
        }
      });

      (globalThis as any).__arcBoardEventUnlisten__ = this.unlistenBoard;

      (globalThis as any).__arcBleSerialCallbackUnsub__ = arcBleClient.onSerialData(chunk => {
        const activeBlePort =
          Array.from(serialSessionStore.sessions.keys()).find(p => p.startsWith('ble://')) ||
          (arcBleClient.getConnectedDevice() ? `ble://${arcBleClient.getConnectedDevice()!.name}` : null);
        if (activeBlePort) {
          this.onRawData({ port: activeBlePort, data: chunk });
        }
      });

      (globalThis as any).__arcBleStatusUnsub__ = arcBleClient.onConnectionStatus(status => {
        if (status === 'connected') {
          const dev = arcBleClient.getConnectedDevice();
          if (dev) {
            const blePath = `ble://${dev.name}`;
            const details: DetectedPortDetails = {
              path: blePath,
              label: `${dev.name} (Wireless BLE)`,
              board: dev.board || 'Wireless Core (ESP32)',
              manufacturer: 'ARC Wireless Bluetooth Bridge',
              nickname: dev.name
            };
            serialPortDiscovery.setDetectedPort(blePath, details);
            if (!arcBleClient.getIsRebooting()) {
              soundService.play('device_connected');
              notificationService.notify({
                title: 'Wireless Core Connected',
                body: `${dev.name} connected over Bluetooth`,
                type: 'info'
              });
            }
            const existingBleKey = Array.from(serialSessionStore.sessions.keys()).find(k => k.startsWith('ble://'));
            if (existingBleKey) {
              const sess = serialSessionStore.sessions.get(existingBleKey)!;
              sess.isOpen = true;
              serialSessionStore.setSession(blePath, sess);
              this.emitState(blePath, true, 115200);
            }
          }
        } else if (status === 'disconnected') {
          if (arcBleClient.getIsRebooting()) {
            return;
          }
          soundService.play('device_disconnected');
          const bleKeys = Array.from(serialSessionStore.sessions.keys()).filter(k => k.startsWith('ble://'));
          bleKeys.forEach(bleKey => {
            serialSessionStore.deleteSession(bleKey);
            if (this.primaryPort === bleKey) {
              this.primaryPort = serialSessionStore.sessions.keys().next().value || null;
            }
            this.emitState(bleKey, false);
          });
        }
      });

      await this.refreshPorts();

      SerialServiceClass._initialized = true;
      SerialServiceClass._initializing = false;
      console.log('[SerialService] ✅ Multi-device Serial Hub initialized');
    } catch (e) {
      console.error('[SerialService] Failed to register listeners:', e);
      SerialServiceClass._initializing = false;
    }
  }

  destroy(): void {
    if (this.unlisten) {
      try { this.unlisten(); } catch {}
      this.unlisten = null;
    }
    if (this.unlistenBoard) {
      try { this.unlistenBoard(); } catch {}
      this.unlistenBoard = null;
    }
    if ((globalThis as any).__arcSerialDataUnlisten__) {
      try { (globalThis as any).__arcSerialDataUnlisten__(); } catch {}
      (globalThis as any).__arcSerialDataUnlisten__ = null;
    }
    if ((globalThis as any).__arcBoardEventUnlisten__) {
      try { (globalThis as any).__arcBoardEventUnlisten__(); } catch {}
      (globalThis as any).__arcBoardEventUnlisten__ = null;
    }
    if (this.unlistenDisconnected) {
      try { this.unlistenDisconnected(); } catch {}
      this.unlistenDisconnected = null;
    }
    if ((globalThis as any).__arcSerialDisconnectedUnlisten__) {
      try { (globalThis as any).__arcSerialDisconnectedUnlisten__(); } catch {}
      (globalThis as any).__arcSerialDisconnectedUnlisten__ = null;
    }
    if (this.unlistenLag) {
      try { this.unlistenLag(); } catch {}
      this.unlistenLag = null;
    }
    if ((globalThis as any).__arcSerialLagUnlisten__) {
      try { (globalThis as any).__arcSerialLagUnlisten__(); } catch {}
      (globalThis as any).__arcSerialLagUnlisten__ = null;
    }
    SerialServiceClass._initialized = false;
    SerialServiceClass._initializing = false;
  }

  async refreshPorts(): Promise<DetectedPortDetails[]> {
    return serialPortDiscovery.refreshPorts();
  }

  private flushBatch(): void {
    if (this.pendingLines.length === 0) {
      this.batchTimer = null;
      return;
    }

    const lines = [...this.pendingLines];
    this.pendingLines = [];
    this.batchTimer = null;

    arcEventBus.emit('serial:lines-batch', { lines });
  }

  private onRawData(payload: SerialDataPayload): void {
    const { port, data, seq } = payload;
    if (!data) return;

    const normPort = normalizePortPath(port);
    if (!this.rxDeduplicator.shouldAccept(normPort, seq)) {
      return;
    }

    const session = serialSessionStore.getSession(normPort) || serialSessionStore.getSession(port);
    if (!session || !session.isOpen) {
      return;
    }

    session.lastDataTimestamp = Date.now();

    let incomingData = data;
    if (session.skipFirstPartial) {
      session.skipFirstPartial = false;
      const firstNl = incomingData.indexOf('\n');
      if (firstNl !== -1) {
        incomingData = incomingData.slice(firstNl + 1);
      } else {
        return;
      }
    }

    const combined = session.partialLine + incomingData;
    const lines = combined.split('\n');
    session.partialLine = lines.pop() || '';

    lines.forEach(rawLine => {
      const line = redactSecrets(rawLine.replace(/\r/g, ''));
      if (line.trim().length === 0) return;

      serialSessionStore.appendLine(session, line, this.MAX_BUFFER);

      this.pendingLines.push({ port: normPort, line, timestamp: Date.now() });
      if (this.pendingLines.length > this.MAX_BUFFER) {
        this.pendingLines = this.pendingLines.slice(-this.MAX_BUFFER);
      }

      if (!this.batchTimer) {
        if (typeof document !== 'undefined' && document.hidden) {
          this.batchTimer = setTimeout(() => this.flushBatch(), 100) as any;
        } else if (typeof requestAnimationFrame !== 'undefined') {
          this.batchTimer = requestAnimationFrame(() => this.flushBatch());
        } else {
          this.batchTimer = setTimeout(() => this.flushBatch(), 16) as any;
        }
      }

      if (this.customParser) {
        try {
          this.customParser(
            line,
            (key: string, value: any) => {
              arcEventBus.emit('serial:data', { port, key, value, timestamp: Date.now() });
            },
            (msg: string) => console.log(`[Parser:${port}]`, msg)
          );
        } catch (e) {
          console.error('[SerialService] Parser error:', e);
        }
      }

      if (line.trim().startsWith('>')) {
        try {
          usbpBridge.processLine(line.trim(), normPort);
        } catch {}
      }
    });

    if (session.fileLogger && lines.length > 0) {
      queueFileLogLines(session, lines);
    }
  }

  async connect(
    port: string,
    baud: number,
    consumerId: string = 'default',
    options?: { skipFirstPartial?: boolean }
  ): Promise<{ success: boolean; error?: string }> {
    const normPort = normalizePortPath(port);

    // Coalesce concurrent connect calls for the same physical port so multiple
    // subsystems (Monitor, Control Panel, Agents, Scripts) never race or block.
    const existingFlight = this.inFlightConnects.get(normPort);
    if (existingFlight) {
      const res = await existingFlight;
      if (res.success) {
        const sess = serialSessionStore.getSession(normPort);
        if (sess && sess.isOpen) {
          sess.consumers.add(consumerId);
        }
      }
      return res;
    }

    const flight = this.connectInternal(port, normPort, baud, consumerId, options?.skipFirstPartial ?? true);
    this.inFlightConnects.set(normPort, flight);
    try {
      return await flight;
    } finally {
      if (this.inFlightConnects.get(normPort) === flight) {
        this.inFlightConnects.delete(normPort);
      }
    }
  }

  private async connectInternal(
    port: string,
    normPort: string,
    baud: number,
    consumerId: string,
    skipFirstPartial: boolean = true
  ): Promise<{ success: boolean; error?: string }> {

    if (normPort.startsWith('ble://')) {
      const targetBleName = normPort.replace(/^ble:\/\//i, '').trim();
      let session = serialSessionStore.getSession(normPort) || serialSessionStore.getSession(port);

      if (session && session.isOpen && arcBleClient.getIsConnected()) {
        session.consumers.add(consumerId);
        this.primaryPort = port;
        this.primaryBaud = 115200;
        await arcBleClient.startSerialStream().catch(() => {});
        this.emitState(port, true, 115200);
        return { success: true };
      }

      if (!arcBleClient.getIsConnected()) {
        const autoOk = await arcBleClient.autoConnect(targetBleName || undefined);
        if (!autoOk && !arcBleClient.getIsConnected()) {
          return {
            success: false,
            error: `Wireless Bluetooth controller (${targetBleName || 'ARC-ESP32'}) is not powered on or in range.`
          };
        }
      }

      await arcBleClient.startSerialStream();

      const resolvedDev = arcBleClient.getConnectedDevice();
      const canonicalPort = resolvedDev?.name ? `ble://${resolvedDev.name}` : port;

      session = {
        port: canonicalPort,
        baud: 115200,
        isOpen: true,
        consumers: new Set([consumerId]),
        lineBuffer: [],
        totalLinesReceived: 0,
        partialLine: '',
        skipFirstPartial: false,
        lastDataTimestamp: Date.now()
      };
      serialSessionStore.setSession(port, session);
      serialSessionStore.setSession(canonicalPort, session);
      this.primaryPort = canonicalPort;
      this.primaryBaud = 115200;

      this.emitState(port, true, 115200);
      if (canonicalPort !== port) {
        this.emitState(canonicalPort, true, 115200);
      }
      return { success: true };
    }

    let session = serialSessionStore.getSession(normPort) || serialSessionStore.getSession(port);

    if (session && session.isOpen) {
      if (session.baud === baud) {
        session.consumers.add(consumerId);
        this.primaryPort = normPort;
        this.primaryBaud = baud;
        this.emitState(normPort, true, baud);
        return { success: true };
      }
      await this.disconnectPort(normPort, consumerId, true);
    }

    this.clearBuffer(normPort);

    if (!isTauri) {
      if (nodeCp) {
        try {
          const cli = process.platform === 'win32' ? 'arduino-cli.exe' : 'arduino-cli';
          const proc = nodeCp.spawn(cli, ['monitor', '-p', normPort, '-c', `baudrate=${baud}`], {
            stdio: ['pipe', 'pipe', 'pipe']
          });
          serialSessionStore.nodeProcesses.set(normPort, proc);

          session = {
            port: normPort,
            baud,
            isOpen: true,
            consumers: new Set([consumerId]),
            lineBuffer: [],
            totalLinesReceived: 0,
            partialLine: '',
            skipFirstPartial: true,
            lastDataTimestamp: Date.now()
          };
          serialSessionStore.setSession(normPort, session);
          serialSessionStore.setSession(port, session);
          this.primaryPort = normPort;
          this.primaryBaud = baud;

          proc.stdout.on('data', (chunk: any) => {
            this.onRawData({ port: normPort, data: chunk.toString() });
          });

          proc.on('close', () => {
            serialSessionStore.nodeProcesses.delete(normPort);
            serialSessionStore.deleteSession(normPort);
            serialSessionStore.deleteSession(port);
            this.emitState(normPort, false);
          });

          this.emitState(normPort, true, baud);
          return { success: true };
        } catch (e: any) {
          return { success: false, error: e?.message || String(e) };
        }
      }
      return { success: false, error: 'Not running in Tauri' };
    }

    try {
      await invoke('open_serial_port', { port: normPort, baudRate: baud });

      session = {
        port: normPort,
        baud,
        isOpen: true,
        consumers: new Set([consumerId]),
        lineBuffer: [],
        totalLinesReceived: 0,
        partialLine: '',
        skipFirstPartial,
        lastDataTimestamp: 0
      };
      serialSessionStore.setSession(normPort, session);
      this.primaryPort = normPort;
      this.primaryBaud = baud;

      this.emitState(normPort, true, baud);
      return { success: true };
    } catch (e: any) {
      const raw = typeof e === 'string' ? e : e?.message || e?.toString() || 'Unknown error';
      let error: string;
      if (/permission|access|busy|in use/i.test(raw)) {
        error = `Port ${port} is currently busy or locked by an external app. Use 'Force Release Port' to unlock.`;
      } else if (/not found|no such|could not open|failed to open/i.test(raw)) {
        error = `No device found at ${port}. Please verify the USB cable connection.`;
      } else if (/timeout|timed out/i.test(raw)) {
        error = `Device at ${port} timed out. Verify baud rate and power supply.`;
      } else {
        error = `Failed to open ${port}: ${raw}`;
      }
      this.emitState(port, false);
      return { success: false, error };
    }
  }

  async disconnect(consumerId: string = 'default', targetPort?: string): Promise<boolean> {
    const port = targetPort || this.primaryPort;
    if (!port) return true;
    return this.disconnectPort(port, consumerId, false);
  }

  async disconnectPort(port: string, consumerId: string = 'default', force: boolean = false): Promise<boolean> {
    const session = serialSessionStore.getSession(port);
    if (!session) return true;

    session.consumers.delete(consumerId);

    if (session.consumers.size > 0 && !force) {
      return true;
    }

    if (port.startsWith('ble://')) {
      await arcBleClient.stopSerialStream();
      serialSessionStore.deleteSession(port);
      if (this.primaryPort === port) {
        this.primaryPort = serialSessionStore.sessions.keys().next().value || null;
      }
      this.emitState(port, false);
      return true;
    }

    const normClose = normalizePortPath(port);
    const nodeProc = serialSessionStore.nodeProcesses.get(normClose) || serialSessionStore.nodeProcesses.get(port);
    if (nodeProc) {
      try { nodeProc.kill(); } catch {}
      serialSessionStore.nodeProcesses.delete(normClose);
      serialSessionStore.nodeProcesses.delete(port);
    }

    if (isTauri) {
      try {
        await invoke('close_serial_port', { port: normClose });
      } catch (e) {
        console.error(`[SerialService] Error closing port ${normClose}:`, e);
      }
    }

    this.writeQueue.resetPort(normClose);
    this.rxDeduplicator.resetPort(normClose);
    serialSessionStore.deleteSession(normClose);
    usbpBridge.clearPort(normClose);
    if (this.primaryPort && portsMatch(this.primaryPort, normClose)) {
      this.primaryPort = serialSessionStore.sessions.keys().next().value || null;
    }

    this.emitState(normClose, false);
    return true;
  }

  async forceReleasePort(port: string): Promise<boolean> {
    const normPort = normalizePortPath(port);
    const ok = await forceReleasePort(normPort, p => {
      const proc = serialSessionStore.nodeProcesses.get(p) || serialSessionStore.nodeProcesses.get(port);
      if (proc) {
        try { proc.kill(); } catch {}
        serialSessionStore.nodeProcesses.delete(p);
        serialSessionStore.nodeProcesses.delete(port);
      }
    });

    this.writeQueue.resetPort(normPort);
    this.rxDeduplicator.resetPort(normPort);
    serialSessionStore.deleteSession(normPort);
    usbpBridge.clearPort(normPort);
    if (this.primaryPort && portsMatch(this.primaryPort, normPort)) {
      this.primaryPort = serialSessionStore.sessions.keys().next().value || null;
    }
    this.emitState(normPort, false);
    return ok;
  }

  async pulseReset(targetPort?: string): Promise<boolean> {
    const port = targetPort || this.primaryPort;
    if (!port) return false;
    const normPort = normalizePortPath(port);
    const session = serialSessionStore.getSession(normPort);
    const wasActive = this.isActive(normPort);
    const currentBaud = session?.baud || this.primaryBaud || 115200;
    const savedConsumers = session ? Array.from(session.consumers) : ['default'];

    if (wasActive) {
      serialSessionStore.deleteSession(normPort);
      this.rxDeduplicator.resetPort(normPort);
    }

    return pulseResetHelper(normPort, wasActive, currentBaud, async (p, b) => {
      const res = await this.connect(p, b, savedConsumers[0] || 'default', { skipFirstPartial: false });
      if (res.success) {
        const reconnected = serialSessionStore.getSession(p);
        if (reconnected) {
          savedConsumers.forEach(c => reconnected.consumers.add(c));
        }
      }
      return res;
    });
  }

  async pulseBootloader(targetPort?: string): Promise<boolean> {
    const port = targetPort || this.primaryPort;
    if (!port) return false;
    return pulseBootloaderHelper(port);
  }

  /**
   * Standard shared write API for all consumers (Monitor, Control Panel, Agents, USBP, Scripts).
   * - Serializes concurrent writes per physical port so bytes never interleave
   * - Normalizes line endings cleanly (zero double newlines; respects explicit 'none'/'cr'/'crlf')
   * - Suppresses accidental duplicate command sends within `dedupeWindowMs` (default 80ms)
   */
  async send(
    data: string,
    targetPort?: string,
    options: SerialWriteOptions = {}
  ): Promise<boolean> {
    const port = targetPort || this.primaryPort;
    if (!port) return false;
    const normPort = normalizePortPath(port);
    const source = options.source ?? 'system';
    const lineEnding = options.lineEnding ?? 'auto';
    const dedupeWindowMs = options.dedupeWindowMs ?? 80;
    const payload = formatSerialPayload(data, lineEnding);

    return this.writeQueue.enqueue(normPort, payload, source, dedupeWindowMs, async () => {
      if (normPort.startsWith('ble://')) {
        try {
          await arcBleClient.sendSerial(payload);
          return true;
        } catch (e) {
          console.error(`[SerialService] BLE Write error on ${port}:`, e);
          return false;
        }
      }

      if (!isTauri) {
        const nodeProc =
          serialSessionStore.nodeProcesses.get(normPort) ||
          serialSessionStore.nodeProcesses.get(port);
        if (nodeProc && nodeProc.stdin && !nodeProc.stdin.destroyed) {
          try {
            nodeProc.stdin.write(payload);
            return true;
          } catch {
            return false;
          }
        }
        return false;
      }

      try {
        await invoke('write_serial_data', { port: normPort, data: payload });
        return true;
      } catch (e) {
        console.error(`[SerialService] Write error on ${port}:`, e);
        return false;
      }
    });
  }

  /** Standard alias for `send()` used by scripting and unified serial APIs. */
  async write(
    data: string,
    targetPort?: string,
    options?: SerialWriteOptions
  ): Promise<boolean> {
    return this.send(data, targetPort, options);
  }

  /**
   * Acquires a shared ref-counted lease on `port`. Disposing the returned handle
   * releases ONLY this consumer — the port stays open for all other consumers.
   */
  async acquire(
    port: string,
    baud: number,
    consumerId: string
  ): Promise<{ success: boolean; error?: string; lease?: IDisposable }> {
    const res = await this.connect(port, baud, consumerId);
    if (!res.success) return res;
    const normPort = normalizePortPath(port);
    return {
      success: true,
      lease: toDisposable(() => {
        void this.disconnectPort(normPort, consumerId, false);
      })
    };
  }

  /**
   * Non-destructive live line subscription for Monitor, Control Panel, Agents, or Scripts.
   */
  subscribeLines(
    targetPort: string | null | undefined,
    listener: (line: string, port: string, timestamp: number) => void
  ): IDisposable {
    if (typeof window === 'undefined') return toDisposable(() => {});
    const handler = (event: Event) => {
      const detail = (event as CustomEvent).detail as {
        lines?: Array<{ port: string; line: string; timestamp: number }>;
      };
      if (!detail?.lines?.length) return;
      for (const item of detail.lines) {
        if (!targetPort || portsMatch(item.port, targetPort)) {
          listener(item.line, item.port, item.timestamp);
        }
      }
    };
    window.addEventListener('serial-lines-batch' as any, handler);
    return toDisposable(() => window.removeEventListener('serial-lines-batch' as any, handler));
  }

  setDeviceNickname(port: string, nickname: string): void {
    const details = serialPortDiscovery.getDetectedPort(port) || { path: port, label: port };
    deviceAliasStore.setNickname(
      {
        port,
        serialNumber: details.serialNumber,
        vendorId: details.vendorId,
        productId: details.productId,
        boardName: details.board
      },
      nickname
    );

    details.nickname = nickname.trim() || undefined;
    serialPortDiscovery.setDetectedPort(port, details);
  }

  getDisplayName(port: string): string {
    return serialPortDiscovery.getDisplayName(port);
  }

  get port(): string | null { return this.primaryPort; }
  get baud(): number { return this.primaryBaud; }
  get connected(): boolean { return serialSessionStore.sessions.size > 0; }

  isPortOpen(port: string): boolean {
    return serialSessionStore.isPortOpen(port);
  }

  isActive(port?: string | null): boolean {
    if (!port) return this.connected;
    return this.isPortOpen(port);
  }

  get activePortCount(): number {
    return serialSessionStore.sessions.size;
  }

  getBufferedLines(targetPort?: string): string[] {
    return serialSessionStore.getBufferedLines(targetPort || this.primaryPort);
  }

  async disconnectForce(targetPort?: string): Promise<boolean> {
    const port = targetPort || this.primaryPort;
    if (!port) return true;
    return this.disconnectPort(port, 'force', true);
  }

  getLastDataAge(targetPort?: string): number {
    return serialSessionStore.getLastDataAge(targetPort || this.primaryPort);
  }

  getReadCursor(targetPort?: string): number {
    return serialSessionStore.getReadCursor(targetPort || this.primaryPort);
  }

  readSince(cursor: number, targetPort?: string): { lines: string[]; nextCursor: number } {
    return serialSessionStore.readSince(cursor, targetPort || this.primaryPort);
  }

  getLineCount(targetPort?: string): number {
    return serialSessionStore.getLineCount(targetPort || this.primaryPort);
  }

  getLinesAfter(index: number, targetPort?: string): string[] {
    return serialSessionStore.getLinesAfter(index, targetPort || this.primaryPort);
  }

  getSessionBaud(targetPort?: string | null): number | null {
    const session = serialSessionStore.getSession(targetPort || this.primaryPort);
    return session?.baud ?? null;
  }

  getCachedPorts(): DetectedPortDetails[] {
    return serialPortDiscovery.getCachedPorts();
  }

  clearBuffer(targetPort?: string): void {
    const resolved = targetPort || this.primaryPort;
    serialSessionStore.clearBuffer(resolved);
    if (resolved) {
      this.pendingLines = this.pendingLines.filter(item => !portsMatch(item.port, resolved));
    } else {
      this.pendingLines = [];
    }
    if (this.pendingLines.length === 0 && this.batchTimer) {
      if (typeof cancelAnimationFrame !== 'undefined') cancelAnimationFrame(this.batchTimer);
      clearTimeout(this.batchTimer);
      this.batchTimer = null;
    }
  }

  getSerialMetadata() {
    const ports: any[] = [];
    serialPortDiscovery.getDetectedPortsMap().forEach((info, address) => {
      const isConnected = this.isPortOpen(address);
      const session = serialSessionStore.getSession(address);
      ports.push({
        port: address,
        label: info.nickname ? `${info.nickname} (${address})` : info.label,
        board: info.board || 'Unknown Device',
        nickname: info.nickname,
        connected: isConnected,
        baudRate: isConnected ? session?.baud : null
      });
    });

    serialSessionStore.sessions.forEach((session, address) => {
      if (!serialPortDiscovery.getDetectedPort(address)) {
        ports.push({
          port: address,
          label: address,
          board: 'Connected Device',
          connected: true,
          baudRate: session.baud
        });
      }
    });

    return ports;
  }

  async startFileLogging(port: string, filePath: string): Promise<boolean> {
    let session = serialSessionStore.getSession(port);
    if (!session) {
      const conn = await this.connect(port, this.primaryBaud, 'file-logger');
      if (!conn.success) return false;
      session = serialSessionStore.getSession(port);
    }
    if (!session) return false;

    session.fileLogger = {
      filePath,
      pendingChunk: [],
      totalLines: 0,
      flushTimer: null
    };
    return true;
  }

  async stopFileLogging(port: string): Promise<{ filePath: string; totalLines: number } | null> {
    const session = serialSessionStore.getSession(port);
    return stopSessionFileLogger(session);
  }

  isFileLoggingActive(port: string): boolean {
    const session = serialSessionStore.getSession(port);
    return !!(session && session.fileLogger);
  }

  private emitState(port: string, isOpen: boolean, baud?: number): void {
    arcEventBus.emit('serial:monitor-state', {
      port,
      isOpen,
      baud: baud ?? this.primaryBaud,
      timestamp: Date.now()
    });
  }
}

export const serialService: SerialServiceClass =
  (globalThis as any).__arcSerialServiceInstance__ =
    (globalThis as any).__arcSerialServiceInstance__ || new SerialServiceClass();

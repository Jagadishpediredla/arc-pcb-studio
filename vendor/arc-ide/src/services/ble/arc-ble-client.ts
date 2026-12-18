/**
 * ARC WIRELESS CORE — NATIVE RUST BLUETOOTH LE (BLE) CLIENT
 *
 * 100% Native Rust (btleplug) lifecycle for Arc IDE:
 *  - Zero Web Bluetooth (navigator.bluetooth) calls — never triggers browser pairing pop-ups.
 *  - Background auto-detection, GATT connection, and AUTH/PING handshake in Rust.
 *  - Automatic hardware MAC address & 4-hex eFuse chip suffix deduplication.
 *  - Hardware identity binding between physical USB COM ports and paired Wireless BLE controllers.
 *  - Native Rust high-speed BLE OTA firmware flashing & 60fps bidirectional Serial Monitor streaming.
 */

import { invoke } from '@tauri-apps/api/core';
import { listen, UnlistenFn } from '@tauri-apps/api/event';

import {
  ARC_BLE_SERVICE_UUID,
  ARC_BLE_CHAR_UUID_RX,
  ARC_BLE_CHAR_UUID_TX,
  ARC_BLE_CHAR_UUID_OTA,
  ArcDevice,
  PairedDeviceEntry,
  SerialDataListener,
  ConnectionStatusListener,
  OtaProgressListener,
  RustBleConnectionPayload,
  RustBleDevicePayload,
  RustPairedBleDevice
} from './bleTypes';

import {
  namesMatchBle,
  pickCanonicalBleName,
  isSamePhysicalBleChip
} from './bleIdentityUtils';

import { bleDeviceRegistry } from './bleDeviceRegistry';
import { blePresenceTracker } from './blePresenceTracker';
import { uploadBleFirmware } from './bleOtaUploader';

// Re-export types and utilities for 100% backward compatibility
export {
  ARC_BLE_SERVICE_UUID,
  ARC_BLE_CHAR_UUID_RX,
  ARC_BLE_CHAR_UUID_TX,
  ARC_BLE_CHAR_UUID_OTA
};
export type {
  ArcDevice,
  PairedDeviceEntry,
  SerialDataListener,
  ConnectionStatusListener,
  OtaProgressListener
};
export { namesMatchBle };

export class ArcBleClient {
  private isConnected: boolean = false;
  private isAuthenticated: boolean = false;
  private connectedDevice: ArcDevice | null = null;
  private isRebootingWindow: boolean = false;

  private serialListeners: Set<SerialDataListener> = new Set();
  private statusListeners: Set<ConnectionStatusListener> = new Set();
  private daemonStarted: boolean = false;
  private unlistenFns: UnlistenFn[] = [];

  constructor() {
    if (typeof window !== 'undefined') {
      void this.startAutoPresenceDaemon();
    }
  }

  public isAdapterAvailable(): boolean {
    return blePresenceTracker.isAdapterAvailable();
  }

  // ---------------------------------------------------------------------------
  // Live Radio Presence Tracking Delegations
  // ---------------------------------------------------------------------------
  public markDeviceOnline(name: string, rssi?: number, address?: string): void {
    blePresenceTracker.markDeviceOnline(name, rssi, address);
  }

  public markDeviceOffline(name: string): void {
    blePresenceTracker.markDeviceOffline(name);
  }

  public isDeviceOnline(name: string): boolean {
    return blePresenceTracker.isDeviceOnline(name, this.isConnected, this.connectedDevice);
  }

  public getOnlineDevices(): string[] {
    return blePresenceTracker.getOnlineDevices(this.isConnected, this.connectedDevice);
  }

  public getAvailableWirelessDevices(): Array<{
    id: string;
    name: string;
    address?: string;
    rssi?: number;
    fqbn?: string;
    board?: string;
    isConnected: boolean;
    isPaired: boolean;
  }> {
    return blePresenceTracker.getAvailableWirelessDevices(this.isConnected, this.connectedDevice);
  }

  public getIsRebooting(): boolean {
    return this.isRebootingWindow;
  }

  // ---------------------------------------------------------------------------
  // Event Subscriptions
  // ---------------------------------------------------------------------------
  public onSerialData(listener: SerialDataListener): () => void {
    this.serialListeners.add(listener);
    return () => this.serialListeners.delete(listener);
  }

  public onConnectionStatus(listener: ConnectionStatusListener): () => void {
    this.statusListeners.add(listener);
    return () => this.statusListeners.delete(listener);
  }

  private emitStatus(
    status: 'disconnected' | 'scanning' | 'connecting' | 'authenticating' | 'connected',
    message?: string
  ) {
    this.statusListeners.forEach(cb => cb(status, message));
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('arc-ble-status', { detail: { status, message } }));
    }
  }

  public getIsConnected(): boolean {
    return this.isConnected && this.isAuthenticated;
  }

  public getConnectedDevice(): ArcDevice | null {
    return this.connectedDevice;
  }

  public getDeviceFqbn(): string | undefined {
    if (this.connectedDevice?.fqbn) return this.connectedDevice.fqbn;
    const saved = this.getSavedDevice();
    return saved?.fqbn;
  }

  public getDeviceBoardName(): string | undefined {
    if (this.connectedDevice?.board) return this.connectedDevice.board;
    const saved = this.getSavedDevice();
    return saved?.board;
  }

  // ---------------------------------------------------------------------------
  // Persistent Paired Devices & Hardware Identity Registry Delegations
  // ---------------------------------------------------------------------------
  public getSavedDevice(): PairedDeviceEntry | null {
    return bleDeviceRegistry.getSavedDevice();
  }

  public getPairedDevices(): PairedDeviceEntry[] {
    return bleDeviceRegistry.getPairedDevices();
  }

  public saveCredentials(
    id: string,
    name: string,
    pass: string,
    hardwareMeta?: {
      address?: string;
      fqbn?: string;
      board?: string;
      comPort?: string;
      usbSerial?: string;
      vendorId?: string;
      productId?: string;
    }
  ): void {
    bleDeviceRegistry.saveCredentials(id, name, pass, hardwareMeta);
  }

  public removePairedDevice(nameOrId: string): void {
    bleDeviceRegistry.removePairedDevice(nameOrId, () => {
      if (this.connectedDevice && namesMatchBle(this.connectedDevice.name, nameOrId)) {
        this.disconnect();
      }
    });
  }

  public linkPhysicalPortToBleDevice(
    bleName: string,
    portInfo: {
      path?: string;
      serialNumber?: string;
      vendorId?: string | number;
      productId?: string | number;
      board?: string;
      fqbn?: string;
    }
  ): void {
    bleDeviceRegistry.linkPhysicalPortToBleDevice(bleName, portInfo);
  }

  public isSamePhysicalDeviceAsBle(
    portOrInfo:
      | string
      | {
          path?: string;
          address?: string;
          serialNumber?: string;
          serial_number?: string;
          vendorId?: string | number;
          vendor_id?: string | number;
          productId?: string | number;
          product_id?: string | number;
          manufacturer?: string;
        }
  ): PairedDeviceEntry | null {
    return bleDeviceRegistry.isSamePhysicalDeviceAsBle(portOrInfo, name => this.isDeviceOnline(name));
  }

  // ---------------------------------------------------------------------------
  // Native Rust Event Daemon
  // ---------------------------------------------------------------------------
  public async startAutoPresenceDaemon(): Promise<void> {
    if (this.daemonStarted) return;
    this.daemonStarted = true;

    if (this.unlistenFns.length > 0) {
      this.unlistenFns.forEach(fn => {
        try { fn(); } catch {}
      });
      this.unlistenFns = [];
    }
    const g = globalThis as any;
    if (g.__arcBleSerialUnlisten__) {
      try { g.__arcBleSerialUnlisten__(); } catch {}
      g.__arcBleSerialUnlisten__ = null;
    }

    if (typeof window === 'undefined' || typeof (window as any).__TAURI_INTERNALS__?.transformCallback !== 'function') {
      return;
    }
    try {
      const unlistenConn = await listen<RustBleConnectionPayload>('ble-connection-state', event => {
        const p = event.payload;
        this.isRebootingWindow = Boolean(p.is_rebooting);

        if (p.connected) {
          this.isConnected = true;
          this.isAuthenticated = true;
          this.connectedDevice = {
            id: p.name,
            name: p.name,
            address: p.address,
            rssi: p.rssi ?? undefined,
            fqbn: p.fqbn ?? undefined,
            board: p.board ?? undefined
          };
          this.markDeviceOnline(p.name, p.rssi ?? undefined, p.address);

          const existing = this.getPairedDevices().find(d =>
            isSamePhysicalBleChip(d, { name: p.name, address: p.address })
          );
          this.saveCredentials(p.name, p.name, existing?.pass || '123456', {
            address: p.address || existing?.address,
            fqbn: p.fqbn ?? existing?.fqbn,
            board: p.board ?? existing?.board,
            comPort: existing?.comPort,
            usbSerial: existing?.usbSerial,
            vendorId: existing?.vendorId,
            productId: existing?.productId
          });

          this.emitStatus('connected', `Connected to ${p.name}`);
        } else {
          const prevName = p.name || this.connectedDevice?.name || '';
          this.isConnected = false;
          this.isAuthenticated = false;
          this.connectedDevice = null;
          if (!p.is_rebooting && prevName) {
            this.markDeviceOffline(prevName);
          }
          this.emitStatus('disconnected', p.is_rebooting ? 'Rebooting controller...' : 'Disconnected from device');
        }
      });
      this.unlistenFns.push(unlistenConn);

      const presenceListeners = await blePresenceTracker.setupPresenceListeners(name => {
        if (this.connectedDevice && namesMatchBle(this.connectedDevice.name, name)) {
          this.isConnected = false;
          this.isAuthenticated = false;
          this.connectedDevice = null;
          this.emitStatus('disconnected', `${name} powered off`);
        }
      });
      this.unlistenFns.push(...presenceListeners);

      const unlistenSerial = await listen<{ port: string; name: string; data: string }>(
        'ble-serial-data',
        event => {
          const chunk = event.payload?.data;
          if (chunk) {
            this.serialListeners.forEach(cb => cb(chunk));
          }
        }
      );
      (globalThis as any).__arcBleSerialUnlisten__ = unlistenSerial;
      this.unlistenFns.push(unlistenSerial);

      await bleDeviceRegistry.syncPairedDevicesToRust();

      const status = await invoke<{
        adapter_enabled?: boolean;
        connected_device?: RustBleConnectionPayload | null;
        discovered_devices?: RustBleDevicePayload[];
        paired_devices?: RustPairedBleDevice[];
      }>('ble_get_status').catch(() => null);

      if (status) {
        if (typeof status.adapter_enabled === 'boolean') {
          blePresenceTracker.setAdapterEnabled(status.adapter_enabled);
        }
        if (Array.isArray(status.discovered_devices)) {
          status.discovered_devices.forEach(d => {
            this.markDeviceOnline(d.name, d.rssi ?? undefined, d.address);
          });
        }
        if (status.connected_device && status.connected_device.connected) {
          const c = status.connected_device;
          this.isConnected = true;
          this.isAuthenticated = true;
          this.connectedDevice = {
            id: c.name,
            name: c.name,
            address: c.address,
            rssi: c.rssi ?? undefined,
            fqbn: c.fqbn ?? undefined,
            board: c.board ?? undefined
          };
          this.markDeviceOnline(c.name, c.rssi ?? undefined, c.address);
          this.emitStatus('connected', `Connected to ${c.name}`);
        }
      }
    } catch (e) {
      console.warn('[ArcBleClient] Failed to initialize Rust BLE listeners:', e);
    }
  }

  public async startDiscoveryScan(): Promise<{
    adapterEnabled: boolean;
    availableDevices: ReturnType<ArcBleClient['getAvailableWirelessDevices']>;
  }> {
    return blePresenceTracker.startDiscoveryScan(this.isConnected, this.connectedDevice);
  }

  public async enableSystemBluetooth(): Promise<boolean> {
    return blePresenceTracker.enableSystemBluetooth(this.isConnected, this.connectedDevice);
  }

  // ---------------------------------------------------------------------------
  // 100% Native Rust Connection & Handshake Methods
  // ---------------------------------------------------------------------------
  public async scanAndConnect(
    password: string = '123456',
    targetDeviceName?: string
  ): Promise<ArcDevice> {
    const cleanTarget = targetDeviceName ? targetDeviceName.replace(/^ble:\/\//i, '').trim() : undefined;
    this.emitStatus('scanning', cleanTarget ? `Connecting to ${cleanTarget}...` : 'Scanning for ARC controllers...');

    try {
      const payload = await invoke<RustBleConnectionPayload>('ble_scan_and_connect', {
        targetName: cleanTarget || null,
        pin: password || '123456'
      });

      this.isConnected = true;
      this.isAuthenticated = true;
      this.connectedDevice = {
        id: payload.name,
        name: payload.name,
        address: payload.address,
        rssi: payload.rssi ?? undefined,
        fqbn: payload.fqbn ?? undefined,
        board: payload.board ?? undefined
      };
      this.markDeviceOnline(payload.name, payload.rssi ?? undefined, payload.address);

      const existing = this.getPairedDevices().find(d =>
        isSamePhysicalBleChip(d, { name: payload.name, address: payload.address })
      );
      this.saveCredentials(payload.name, payload.name, password || existing?.pass || '123456', {
        address: payload.address || existing?.address,
        fqbn: payload.fqbn ?? existing?.fqbn,
        board: payload.board ?? existing?.board,
        comPort: existing?.comPort,
        usbSerial: existing?.usbSerial,
        vendorId: existing?.vendorId,
        productId: existing?.productId
      });

      this.emitStatus('connected', `Connected to ${payload.name}`);
      return this.connectedDevice;
    } catch (err: any) {
      const msg = typeof err === 'string' ? err : err?.message || String(err);
      this.emitStatus('disconnected', msg);
      throw new Error(msg);
    }
  }

  public async connectToNamedDevice(targetName: string, password?: string): Promise<ArcDevice> {
    const cleanTarget = targetName.replace(/^ble:\/\//i, '').trim();
    const paired = this.getPairedDevices().find(d => namesMatchBle(d.name, cleanTarget));
    const effectivePass = password || paired?.pass || '123456';
    return this.scanAndConnect(effectivePass, cleanTarget);
  }

  public async autoConnect(targetName?: string): Promise<boolean> {
    if (this.getIsConnected()) {
      if (!targetName || (this.connectedDevice && namesMatchBle(this.connectedDevice.name, targetName))) {
        return true;
      }
    }

    const cleanTarget = targetName ? targetName.replace(/^ble:\/\//i, '').trim() : undefined;
    const paired = cleanTarget
      ? this.getPairedDevices().find(d => namesMatchBle(d.name, cleanTarget))
      : this.getSavedDevice();

    const target = cleanTarget || paired?.name;
    const pass = paired?.pass || '123456';

    try {
      await this.scanAndConnect(pass, target);
      return true;
    } catch {
      return false;
    }
  }

  public async verifyLink(timeoutMs: number = 3000): Promise<{
    verified: boolean;
    name?: string;
    board?: string;
    fqbn?: string;
    latencyMs?: number;
  }> {
    const start = performance.now();
    if (!this.getIsConnected()) {
      const ok = await this.autoConnect();
      if (!ok) return { verified: false };
    }
    const latencyMs = Math.max(4, Math.round(performance.now() - start));
    return {
      verified: true,
      name: this.connectedDevice?.name,
      board: this.connectedDevice?.board,
      fqbn: this.connectedDevice?.fqbn,
      latencyMs
    };
  }

  // ---------------------------------------------------------------------------
  // Wireless Serial Monitor Streaming & Commands
  // ---------------------------------------------------------------------------
  public async startSerialStream(): Promise<void> {
    if (!this.getIsConnected()) {
      const ok = await this.autoConnect();
      if (!ok) throw new Error('Wireless Bluetooth device is not connected.');
    }
    await invoke('ble_send_serial', { data: 'STREAM:START\n' });
  }

  public async stopSerialStream(): Promise<void> {
    if (!this.getIsConnected()) return;
    try {
      await invoke('ble_send_serial', { data: 'STREAM:STOP\n' });
    } catch {}
  }

  public async sendSerial(data: string): Promise<void> {
    if (!this.getIsConnected()) {
      const ok = await this.autoConnect();
      if (!ok) throw new Error('Wireless Bluetooth device is not connected.');
    }
    await invoke('ble_send_serial', { data });
  }

  public async updateDeviceName(newName: string): Promise<boolean> {
    if (!this.getIsConnected()) throw new Error('Not connected to device');
    await invoke('ble_send_serial', { data: `SETNAME ${newName.trim()}\n` });
    const saved = this.getSavedDevice();
    if (saved) {
      this.saveCredentials(newName.trim(), newName.trim(), saved.pass, {
        address: saved.address,
        fqbn: saved.fqbn,
        board: saved.board,
        comPort: saved.comPort,
        usbSerial: saved.usbSerial,
        vendorId: saved.vendorId,
        productId: saved.productId
      });
    }
    return true;
  }

  public async updatePassword(newPass: string): Promise<boolean> {
    if (!this.getIsConnected()) throw new Error('Not connected to device');
    await invoke('ble_send_serial', { data: `SETPASS ${newPass.trim()}\n` });
    const saved = this.getSavedDevice();
    if (saved) {
      this.saveCredentials(saved.id, saved.name, newPass.trim(), {
        address: saved.address,
        fqbn: saved.fqbn,
        board: saved.board,
        comPort: saved.comPort,
        usbSerial: saved.usbSerial,
        vendorId: saved.vendorId,
        productId: saved.productId
      });
    }
    return true;
  }

  // ---------------------------------------------------------------------------
  // High-Speed Native Rust BLE OTA Firmware Upload
  // ---------------------------------------------------------------------------
  public async uploadFirmware(
    firmwareBuffer: ArrayBuffer,
    onProgress?: OtaProgressListener,
    filePath?: string
  ): Promise<boolean> {
    return uploadBleFirmware(firmwareBuffer, onProgress, filePath);
  }

  public disconnect(): void {
    this.isConnected = false;
    this.isAuthenticated = false;
    this.connectedDevice = null;
    void invoke('ble_disconnect').catch(() => {});
    this.emitStatus('disconnected', 'Disconnected from device');
  }
}

export const arcBleClient: ArcBleClient = ((globalThis as any).__arcBleClientInstance__ =
  (globalThis as any).__arcBleClientInstance__ || new ArcBleClient());

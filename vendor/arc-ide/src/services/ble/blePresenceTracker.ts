import { invoke } from '@tauri-apps/api/core';
import { listen, UnlistenFn } from '@tauri-apps/api/event';
import {
  RustBleDevicePayload,
  RustBleConnectionPayload,
  RustPairedBleDevice,
  ArcDevice
} from './bleTypes';
import {
  namesMatchBle,
  pickCanonicalBleName,
  isSamePhysicalBleChip
} from './bleIdentityUtils';
import { bleDeviceRegistry } from './bleDeviceRegistry';

export class BlePresenceTracker {
  private adapterEnabled: boolean = true;
  private onlineDevices: Map<string, { name: string; rssi?: number; lastSeen: number; address?: string }> = new Map();
  private unlistenFns: UnlistenFn[] = [];

  public isAdapterAvailable(): boolean {
    return this.adapterEnabled;
  }

  public setAdapterEnabled(enabled: boolean): void {
    this.adapterEnabled = enabled;
  }

  public markDeviceOnline(name: string, rssi?: number, address?: string): void {
    if (!name) return;
    const cleanName = name.trim();
    this.adapterEnabled = true;

    for (const [k, val] of Array.from(this.onlineDevices.entries())) {
      if (
        namesMatchBle(val.name, cleanName) ||
        (address && val.address && address.toUpperCase() === val.address.toUpperCase())
      ) {
        const canonical = pickCanonicalBleName(val.name, cleanName);
        this.onlineDevices.delete(k);
        this.onlineDevices.set(canonical.toLowerCase(), {
          name: canonical,
          rssi: rssi ?? val.rssi,
          address: address || val.address,
          lastSeen: Date.now()
        });
        if (typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent('arc-ble-presence-updated'));
        }
        return;
      }
    }

    this.onlineDevices.set(cleanName.toLowerCase(), {
      name: cleanName,
      rssi,
      address,
      lastSeen: Date.now()
    });

    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('arc-ble-presence-updated'));
    }
  }

  public markDeviceOffline(name: string): void {
    if (!name) return;
    const target = name.toLowerCase();
    for (const [key, val] of Array.from(this.onlineDevices.entries())) {
      if (key === target || namesMatchBle(val.name, name)) {
        this.onlineDevices.delete(key);
      }
    }
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('arc-ble-presence-updated'));
    }
  }

  public isDeviceOnline(name: string, isConnected: boolean, connectedDevice: ArcDevice | null): boolean {
    if (!name) return false;
    const lower = name.toLowerCase();
    if (isConnected && connectedDevice && namesMatchBle(connectedDevice.name, name)) {
      return true;
    }
    if (this.onlineDevices.has(lower)) return true;
    for (const val of this.onlineDevices.values()) {
      if (namesMatchBle(val.name, name)) return true;
    }
    return false;
  }

  public getOnlineDevices(isConnected: boolean, connectedDevice: ArcDevice | null): string[] {
    const map = new Map<string, string>();
    for (const val of this.onlineDevices.values()) {
      map.set(val.name.toLowerCase(), val.name);
    }
    if (isConnected && connectedDevice?.name) {
      for (const [k, existingName] of Array.from(map.entries())) {
        if (namesMatchBle(existingName, connectedDevice.name)) {
          map.delete(k);
        }
      }
      map.set(connectedDevice.name.toLowerCase(), connectedDevice.name);
    }
    return Array.from(map.values());
  }

  public getAvailableWirelessDevices(
    isConnected: boolean,
    connectedDevice: ArcDevice | null
  ): Array<{
    id: string;
    name: string;
    address?: string;
    rssi?: number;
    fqbn?: string;
    board?: string;
    isConnected: boolean;
    isPaired: boolean;
  }> {
    const paired = bleDeviceRegistry.getPairedDevices();
    const result: Array<{
      id: string;
      name: string;
      address?: string;
      rssi?: number;
      fqbn?: string;
      board?: string;
      isConnected: boolean;
      isPaired: boolean;
    }> = [];

    const addOrMerge = (entry: {
      name: string;
      address?: string;
      rssi?: number;
      fqbn?: string;
      board?: string;
      isConnected: boolean;
      isPaired: boolean;
    }) => {
      const existing = result.find(
        r =>
          namesMatchBle(r.name, entry.name) ||
          (r.address && entry.address && r.address.toUpperCase() === entry.address.toUpperCase())
      );
      if (existing) {
        const bestName = pickCanonicalBleName(existing.name, entry.name);
        existing.name = bestName;
        existing.id = bestName;
        existing.isConnected = existing.isConnected || entry.isConnected;
        existing.isPaired = existing.isPaired || entry.isPaired;
        if (entry.address) existing.address = entry.address;
        if (entry.rssi != null) existing.rssi = entry.rssi;
        if (entry.fqbn) existing.fqbn = entry.fqbn;
        if (entry.board) existing.board = entry.board;
      } else {
        result.push({
          id: entry.name,
          ...entry
        });
      }
    };

    if (isConnected && connectedDevice) {
      const matchedPaired = paired.find(p => isSamePhysicalBleChip(p, connectedDevice));
      addOrMerge({
        name: connectedDevice.name,
        address: connectedDevice.address || matchedPaired?.address,
        rssi: connectedDevice.rssi,
        fqbn: connectedDevice.fqbn || matchedPaired?.fqbn,
        board: connectedDevice.board || matchedPaired?.board,
        isConnected: true,
        isPaired: true
      });
    }

    for (const online of this.onlineDevices.values()) {
      const matchedPaired = paired.find(
        p =>
          namesMatchBle(p.name, online.name) ||
          (p.address && online.address && p.address.toUpperCase() === online.address.toUpperCase())
      );
      const isCurrentlyConn = Boolean(
        isConnected &&
          connectedDevice &&
          namesMatchBle(connectedDevice.name, online.name)
      );
      addOrMerge({
        name: matchedPaired ? pickCanonicalBleName(matchedPaired.name, online.name) : online.name,
        address: online.address || matchedPaired?.address,
        rssi: online.rssi,
        fqbn: matchedPaired?.fqbn,
        board: matchedPaired?.board,
        isConnected: isCurrentlyConn,
        isPaired: Boolean(matchedPaired)
      });
    }

    return result;
  }

  public async startDiscoveryScan(
    isConnected: boolean,
    connectedDevice: ArcDevice | null
  ): Promise<{
    adapterEnabled: boolean;
    availableDevices: ReturnType<BlePresenceTracker['getAvailableWirelessDevices']>;
  }> {
    try {
      const status = await invoke<{
        adapter_enabled?: boolean;
        connected_device?: RustBleConnectionPayload | null;
        discovered_devices?: RustBleDevicePayload[];
        paired_devices?: RustPairedBleDevice[];
      }>('ble_start_discovery_scan');

      if (typeof status?.adapter_enabled === 'boolean') {
        this.adapterEnabled = status.adapter_enabled;
      } else {
        this.adapterEnabled = true;
      }

      if (Array.isArray(status?.discovered_devices)) {
        status.discovered_devices.forEach(d => {
          this.markDeviceOnline(d.name, d.rssi ?? undefined, d.address);
        });
      }
    } catch {
      this.adapterEnabled = false;
    }

    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('arc-ble-presence-updated'));
    }

    return {
      adapterEnabled: this.adapterEnabled,
      availableDevices: this.getAvailableWirelessDevices(isConnected, connectedDevice)
    };
  }

  public async enableSystemBluetooth(
    isConnected: boolean,
    connectedDevice: ArcDevice | null
  ): Promise<boolean> {
    try {
      const enabled = await invoke<boolean>('ble_enable_system_bluetooth');
      this.adapterEnabled = Boolean(enabled);
      if (this.adapterEnabled) {
        await this.startDiscoveryScan(isConnected, connectedDevice);
      }
      return this.adapterEnabled;
    } catch {
      return false;
    }
  }

  public async setupPresenceListeners(onDeviceLost: (name: string) => void): Promise<UnlistenFn[]> {
    const unlistenPresent = await listen<RustBleDevicePayload>('ble-device-present', event => {
      const { name, address, rssi } = event.payload;
      this.markDeviceOnline(name, rssi ?? undefined, address);
    });

    const unlistenLost = await listen<RustBleDevicePayload>('ble-device-lost', event => {
      const { name } = event.payload;
      this.markDeviceOffline(name);
      onDeviceLost(name);
    });

    return [unlistenPresent, unlistenLost];
  }
}

export const blePresenceTracker = new BlePresenceTracker();

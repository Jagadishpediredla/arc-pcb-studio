import { invoke } from '@tauri-apps/api/core';
import { safeLocalStorageSet } from '../../utils/lifecycleDisposable';
import {
  PairedDeviceEntry,
  RustPairedBleDevice,
  STORAGE_KEY_DEVICE,
  STORAGE_KEY_PAIRED_LIST
} from './bleTypes';
import {
  isSamePhysicalBleChip,
  pickCanonicalBleName,
  deduplicatePairedEntries,
  namesMatchBle,
  extractMacSuffix
} from './bleIdentityUtils';

export class BleDeviceRegistry {
  public getSavedDevice(): PairedDeviceEntry | null {
    const list = this.getPairedDevices();
    if (list.length > 0) return list[0];
    return null;
  }

  public getPairedDevices(): PairedDeviceEntry[] {
    try {
      let rawList: PairedDeviceEntry[] = [];
      const raw = localStorage.getItem(STORAGE_KEY_PAIRED_LIST);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) rawList = parsed;
      }
      const singleRaw = localStorage.getItem(STORAGE_KEY_DEVICE);
      if (singleRaw) {
        const single = JSON.parse(singleRaw);
        if (single && single.name) {
          rawList.unshift({
            id: single.id || single.name,
            name: single.name,
            pass: single.pass || '123456',
            address: single.address,
            lastSeen: single.lastSeen || Date.now(),
            fqbn: single.fqbn,
            board: single.board,
            comPort: single.comPort,
            usbSerial: single.usbSerial,
            vendorId: single.vendorId,
            productId: single.productId
          });
        }
      }
      const deduped = deduplicatePairedEntries(rawList);
      if (deduped.length !== rawList.length) {
        safeLocalStorageSet(STORAGE_KEY_PAIRED_LIST, JSON.stringify(deduped));
        if (deduped.length > 0) {
          safeLocalStorageSet(STORAGE_KEY_DEVICE, JSON.stringify(deduped[0]));
        }
      }
      return deduped;
    } catch {}
    return [];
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
    if (!name) return;
    try {
      const list = this.getPairedDevices();
      const candidate: PairedDeviceEntry = {
        id: id || name,
        name: name.trim(),
        pass: pass || '123456',
        address: hardwareMeta?.address,
        lastSeen: Date.now(),
        fqbn: hardwareMeta?.fqbn,
        board: hardwareMeta?.board,
        comPort: hardwareMeta?.comPort,
        usbSerial: hardwareMeta?.usbSerial,
        vendorId: hardwareMeta?.vendorId != null ? String(hardwareMeta.vendorId) : undefined,
        productId: hardwareMeta?.productId != null ? String(hardwareMeta.productId) : undefined
      };

      const existingIdx = list.findIndex(d => isSamePhysicalBleChip(d, candidate));
      const existing = existingIdx >= 0 ? list[existingIdx] : undefined;

      const canonicalName = existing ? pickCanonicalBleName(existing.name, candidate.name) : candidate.name;
      const merged: PairedDeviceEntry = {
        id: canonicalName,
        name: canonicalName,
        pass: pass || existing?.pass || '123456',
        address: candidate.address || existing?.address,
        lastSeen: Date.now(),
        fqbn: candidate.fqbn || existing?.fqbn,
        board: candidate.board || existing?.board,
        comPort: candidate.comPort || existing?.comPort,
        usbSerial: candidate.usbSerial || existing?.usbSerial,
        vendorId: candidate.vendorId || existing?.vendorId,
        productId: candidate.productId || existing?.productId
      };

      const filtered = list.filter((_, idx) => idx !== existingIdx);
      filtered.unshift(merged);
      const deduped = deduplicatePairedEntries(filtered).slice(0, 10);

      safeLocalStorageSet(STORAGE_KEY_DEVICE, JSON.stringify(deduped[0] || merged));
      safeLocalStorageSet(STORAGE_KEY_PAIRED_LIST, JSON.stringify(deduped));

      void this.syncPairedDevicesToRust(deduped);
    } catch {}
  }

  public removePairedDevice(nameOrId: string, onDisconnectCurrent?: () => void): void {
    try {
      const target = nameOrId.toLowerCase();
      const list = this.getPairedDevices().filter(
        d =>
          d.name.toLowerCase() !== target &&
          d.id.toLowerCase() !== target &&
          !namesMatchBle(d.name, nameOrId)
      );
      safeLocalStorageSet(STORAGE_KEY_PAIRED_LIST, JSON.stringify(list));

      if (list.length > 0) {
        safeLocalStorageSet(STORAGE_KEY_DEVICE, JSON.stringify(list[0]));
      } else {
        localStorage.removeItem(STORAGE_KEY_DEVICE);
      }

      if (onDisconnectCurrent) {
        onDisconnectCurrent();
      }

      void invoke('ble_remove_paired_device', { name: nameOrId }).catch(() => {});
    } catch {}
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
    const cleanName = bleName.replace(/^ble:\/\//i, '').trim();
    if (!cleanName) return;
    const existing = this.getPairedDevices().find(d => namesMatchBle(d.name, cleanName));
    const canonicalName = existing ? pickCanonicalBleName(existing.name, cleanName) : cleanName;
    this.saveCredentials(canonicalName, canonicalName, existing?.pass || '123456', {
      address: existing?.address,
      comPort: portInfo.path ? portInfo.path.toUpperCase() : existing?.comPort,
      usbSerial: portInfo.serialNumber || existing?.usbSerial,
      vendorId: portInfo.vendorId != null ? String(portInfo.vendorId) : existing?.vendorId,
      productId: portInfo.productId != null ? String(portInfo.productId) : existing?.productId,
      board: portInfo.board || existing?.board,
      fqbn: portInfo.fqbn || existing?.fqbn
    });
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
        },
    isDeviceOnlineFn?: (name: string) => boolean
  ): PairedDeviceEntry | null {
    const pairedList = this.getPairedDevices();
    if (pairedList.length === 0) return null;

    const path = (
      typeof portOrInfo === 'string'
        ? portOrInfo
        : portOrInfo.path || portOrInfo.address || ''
    )
      .trim()
      .toUpperCase();

    if (!path || path.startsWith('BLE://')) return null;

    const usbSerial = (
      typeof portOrInfo === 'object' && portOrInfo
        ? portOrInfo.serialNumber || portOrInfo.serial_number || ''
        : ''
    )
      .trim()
      .toUpperCase();

    const vendorId = (
      typeof portOrInfo === 'object' && portOrInfo
        ? String(portOrInfo.vendorId ?? portOrInfo.vendor_id ?? '')
        : ''
    )
      .trim()
      .toLowerCase();

    for (const entry of pairedList) {
      if (usbSerial && entry.usbSerial && usbSerial === entry.usbSerial.trim().toUpperCase()) {
        return entry;
      }

      const suffix = extractMacSuffix(entry.name);
      if (suffix && usbSerial.length >= 4) {
        if (usbSerial.endsWith(suffix) || usbSerial.includes(suffix)) {
          return entry;
        }
      }

      if (entry.comPort && entry.comPort.trim().toUpperCase() === path) {
        if (vendorId && entry.vendorId && vendorId !== '0') {
          if (vendorId === entry.vendorId.trim().toLowerCase()) {
            return entry;
          }
        } else {
          return entry;
        }
      }
    }

    const mfr = (
      typeof portOrInfo === 'object' && portOrInfo ? portOrInfo.manufacturer || '' : ''
    ).toLowerCase();
    const isEspUsbChip =
      vendorId.includes('10c4') ||
      vendorId.includes('1a86') ||
      vendorId.includes('303a') ||
      vendorId === '4292' ||
      vendorId === '6790' ||
      vendorId === '12346' ||
      mfr.includes('silicon labs') ||
      mfr.includes('wch') ||
      mfr.includes('espressif') ||
      mfr.includes('ch340') ||
      mfr.includes('cp210');

    if (isEspUsbChip && isDeviceOnlineFn) {
      const onlinePaired = pairedList.find(d => isDeviceOnlineFn(d.name));
      if (onlinePaired && (!onlinePaired.comPort || onlinePaired.comPort.toUpperCase() === path)) {
        return onlinePaired;
      }
    }

    return null;
  }

  public async syncPairedDevicesToRust(list?: PairedDeviceEntry[]): Promise<void> {
    const entries = deduplicatePairedEntries(list || this.getPairedDevices());
    const payload: RustPairedBleDevice[] = entries.map(d => ({
      id: d.id || d.name,
      name: d.name,
      pass: d.pass || '123456',
      address: d.address || null,
      last_seen: d.lastSeen || Date.now(),
      fqbn: d.fqbn || null,
      board: d.board || null,
      com_port: d.comPort || null,
      usb_serial: d.usbSerial || null,
      vendor_id: d.vendorId || null,
      product_id: d.productId || null
    }));
    try {
      await invoke('ble_sync_paired_devices', { devices: payload });
    } catch {}
  }
}

export const bleDeviceRegistry = new BleDeviceRegistry();

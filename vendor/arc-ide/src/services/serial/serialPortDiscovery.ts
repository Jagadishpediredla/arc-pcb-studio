import { invoke } from '@tauri-apps/api/core';
import { deviceAliasStore } from '../deviceAliasStore';
import { arcBleClient } from '../ble/arc-ble-client';
import { DetectedPortDetails, normalizePortPath } from './serialTypes';
import {
  getGenericSerialPortLabel,
  lookupVerifiedBoardForPort,
  normalizeUsbHexId,
} from './verifiedBoardRegistry';

const isTauri = typeof window !== 'undefined' && !!(window as any).__TAURI__;

export class SerialPortDiscovery {
  private detectedPorts: Map<string, DetectedPortDetails> = new Map();

  public getDetectedPortsMap(): Map<string, DetectedPortDetails> {
    return this.detectedPorts;
  }

  public getDetectedPort(path: string): DetectedPortDetails | undefined {
    const norm = normalizePortPath(path);
    return this.detectedPorts.get(norm) || this.detectedPorts.get(path);
  }

  public setDetectedPort(path: string, details: DetectedPortDetails): void {
    const norm = normalizePortPath(path);
    this.detectedPorts.set(norm, { ...details, path: norm });
  }

  public deleteDetectedPort(path: string): boolean {
    const norm = normalizePortPath(path);
    const removedNorm = this.detectedPorts.delete(norm);
    const removedRaw = norm !== path ? this.detectedPorts.delete(path) : false;
    return removedNorm || removedRaw;
  }

  public getCachedPorts(): DetectedPortDetails[] {
    return Array.from(this.detectedPorts.values());
  }

  public clear(): void {
    this.detectedPorts.clear();
  }

  public async refreshPorts(): Promise<DetectedPortDetails[]> {
    if (!isTauri) return [];
    try {
      const rawPorts = await invoke<any[]>('list_serial_ports');
      if (Array.isArray(rawPorts)) {
        this.detectedPorts.clear();
        rawPorts.forEach(p => {
          const m = (p.manufacturer || '').toLowerCase();
          if (
            m.includes('bluetooth') ||
            m.includes('standard serial') ||
            m.includes('bthenum') ||
            m === 'microsoft'
          ) {
            return;
          }
          const isUsb = p.isUsb !== undefined ? Boolean(p.isUsb) : Boolean(p.is_usb);
          const vendorId = normalizeUsbHexId(p.vendorId ?? p.vendor_id);
          const productId = normalizeUsbHexId(p.productId ?? p.product_id);
          const serialNumber = p.serialNumber ?? p.serial_number;
          if (!isUsb && !vendorId && !productId) {
            return;
          }
          const normPath = normalizePortPath(p.path);
          const verified = lookupVerifiedBoardForPort({
            path: normPath,
            vendorId,
            productId,
            serialNumber,
            manufacturer: p.manufacturer,
          });
          const labelName =
            verified?.boardName ||
            getGenericSerialPortLabel({
              path: normPath,
              vendorId,
              productId,
              serialNumber,
              manufacturer: p.manufacturer,
            });
          const details: DetectedPortDetails = {
            path: normPath,
            label: normPath,
            manufacturer: labelName,
            serialNumber,
            vendorId,
            productId,
            board: verified?.boardName || labelName,
          };
          details.nickname = deviceAliasStore.getNickname({
            port: details.path,
            serialNumber: details.serialNumber,
            vendorId: details.vendorId,
            productId: details.productId,
            boardName: details.board
          });
          this.detectedPorts.set(normPath, details);
        });
      }

      const bleDev = arcBleClient.getConnectedDevice() || arcBleClient.getSavedDevice();
      if (bleDev) {
        const blePath = `ble://${bleDev.name}`;
        this.detectedPorts.set(blePath, {
          path: blePath,
          label: `${bleDev.name} (Wireless BLE)`,
          board: 'Wireless Core (ESP32)',
          manufacturer: 'ARC Wireless Bluetooth Bridge',
          nickname: bleDev.name
        });
      }
    } catch (e) {
      console.error('[SerialPortDiscovery] Failed to list serial ports:', e);
    }
    return Array.from(this.detectedPorts.values());
  }

  public getDisplayName(port: string): string {
    const details = this.getDetectedPort(port);
    if (details && details.nickname) {
      return `${details.nickname} (${port})`;
    }
    if (details && details.board && details.board !== 'Unknown Device') {
      return `${details.board} (${port})`;
    }
    return port;
  }
}

export const serialPortDiscovery = new SerialPortDiscovery();

import { invoke } from '@tauri-apps/api/core';
import { arcBleClient } from '../ble/arc-ble-client';

const isTauri = typeof window !== 'undefined' && !!(window as any).__TAURI__;

export async function forceReleasePort(
  port: string,
  onReleaseNodeProc?: (port: string) => void
): Promise<boolean> {
  if (port.startsWith('ble://')) {
    await arcBleClient.stopSerialStream();
    return true;
  }

  if (onReleaseNodeProc) {
    onReleaseNodeProc(port);
  }

  if (!isTauri) {
    return true;
  }

  try {
    await invoke('force_release_serial_port', { port });
    console.log(`[SerialHardwareControl] 🔓 Force released port ${port}`);
    return true;
  } catch (e) {
    console.error(`[SerialHardwareControl] Failed to force release ${port}:`, e);
    return false;
  }
}

export async function pulseReset(
  port: string,
  wasActive: boolean,
  currentBaud: number,
  onReconnect: (port: string, baud: number) => Promise<any>
): Promise<boolean> {
  if (port.startsWith('ble://')) {
    try {
      await arcBleClient.sendSerial('#ARC:RESET\n');
      return true;
    } catch {
      return false;
    }
  }

  if (!isTauri) return false;

  try {
    await invoke('pulse_serial_reset', { port });
    if (wasActive) {
      await new Promise(r => setTimeout(r, 150));
      await onReconnect(port, currentBaud);
    }
    return true;
  } catch (e) {
    console.error(`[SerialHardwareControl] Pulse reset error on ${port}:`, e);
    if (wasActive) {
      try {
        await new Promise(r => setTimeout(r, 150));
        await onReconnect(port, currentBaud);
      } catch (_) {}
    }
    return false;
  }
}

export async function pulseBootloader(port: string): Promise<boolean> {
  if (!isTauri) return false;

  try {
    try {
      await invoke('pulse_serial_bootloader', { port });
      return true;
    } catch {
      // 1200-baud touch trick (standard USB-CDC bootloader jump for RP2040, SAMD, Leonardo, ESP32)
      try {
        await invoke('open_serial_port', { port, baudRate: 1200 });
        await new Promise(r => setTimeout(r, 200));
        await invoke('close_serial_port', { port });
      } catch { /* ignore */ }
      return true;
    }
  } catch (e) {
    console.error(`[SerialHardwareControl] Bootloader pulse error on ${port}:`, e);
    return false;
  }
}

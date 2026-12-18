import { invoke } from '@tauri-apps/api/core';
import { listen, UnlistenFn } from '@tauri-apps/api/event';
import { OtaProgressListener } from './bleTypes';

export async function uploadBleFirmware(
  firmwareBuffer: ArrayBuffer,
  onProgress?: OtaProgressListener,
  filePath?: string
): Promise<boolean> {
  let unlistenProgress: UnlistenFn | null = null;
  const totalBytes = firmwareBuffer?.byteLength || 0;
  try {
    if (onProgress) {
      unlistenProgress = await listen<{ progress: number; message: string }>(
        'ble-ota-progress',
        event => {
          const pct = event.payload.progress;
          const sentBytes = Math.round((pct / 100) * totalBytes);
          onProgress(pct, totalBytes > 0 ? sentBytes : event.payload.message, totalBytes);
        }
      );
    }

    const bytesArray = filePath ? null : Array.from(new Uint8Array(firmwareBuffer));
    await invoke<string>('ble_upload_ota', {
      filePath: filePath || null,
      firmwareBytes: bytesArray
    });
    return true;
  } finally {
    if (unlistenProgress) {
      try {
        unlistenProgress();
      } catch {}
    }
  }
}

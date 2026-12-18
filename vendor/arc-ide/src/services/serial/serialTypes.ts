export type SerialDataPayload = { port: string; data: string; seq?: number };

export interface PortSession {
  port: string;
  baud: number;
  isOpen: boolean;
  consumers: Set<string>;
  lineBuffer: string[];
  totalLinesReceived: number;
  partialLine: string;
  skipFirstPartial?: boolean;
  lastDataTimestamp: number;
  fileLogger?: {
    filePath: string;
    pendingChunk: string[];
    totalLines: number;
    flushTimer: any;
  };
}

export function normalizePortPath(port?: string | null): string {
  if (!port) return '';
  const trimmed = port.trim();
  if (
    trimmed.startsWith('ble://') ||
    trimmed.toUpperCase().startsWith('BLE - ') ||
    trimmed.startsWith('ARC-')
  ) {
    const bare = trimmed.replace(/^ble:\/\//i, '').replace(/^ble\s*-\s*/i, '').trim();
    return 'ble://' + bare;
  }
  return trimmed.toUpperCase().startsWith('COM') ? trimmed.toUpperCase() : trimmed;
}

export function portsMatch(p1?: string | null, p2?: string | null): boolean {
  if (!p1 || !p2) return false;
  return normalizePortPath(p1).toLowerCase() === normalizePortPath(p2).toLowerCase();
}

export interface DetectedPortDetails {
  path: string;
  label: string;
  board?: string;
  manufacturer?: string;
  serialNumber?: string;
  vendorId?: number;
  productId?: number;
  nickname?: string;
}

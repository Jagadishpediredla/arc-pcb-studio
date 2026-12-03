import React from 'react';

export const BAUD_OPTIONS: Array<number | 'Auto'> = [
  'Auto',
  300, 1200, 2400, 4800, 9600, 19200, 38400, 57600, 74880,
  115200, 230400, 250000, 460800, 500000, 921600, 1000000, 2000000
];

export const POPULAR_BAUD_RATES = new Set([9600, 115200]);

export const LINE_ENDINGS = [
  { label: 'Both (CRLF)', value: '\r\n', short: 'CRLF (\\r\\n)' },
  { label: 'Newline (LF)', value: '\n', short: 'LF (\\n)' },
  { label: 'Carriage Return (CR)', value: '\r', short: 'CR (\\r)' },
  { label: 'No line ending', value: '', short: 'None' },
];

export interface DetectedPortItem {
  path: string;
  manufacturer?: string;
  vendorId?: string;
  productId?: string;
  serialNumber?: string;
  isUsb?: boolean;
  fqbn?: string;
}

export interface SerialMonitorViewProps {
  connectedPort: string | null;
  isMonitoring: boolean;
  baudRate: number | string;
  detectedPorts?: DetectedPortItem[];
  onConnect?: (port: string) => void;
  onBaudChange?: (baud: number | string) => void;
  onToggleMonitor: () => void;
  onContextMenu?: (e: React.MouseEvent) => void;
  onMouseUp?: () => void;
}

export interface CrashInfo {
  type: string;
  summary: string;
  backtrace: string;
  timestamp: number;
}

export interface SerialSessionCache {
  logs: string[];
  serialInput: string;
  isSerialPaused: boolean;
  lineEnding: string;
  timestampMode: 'time' | 'delta' | 'iso' | 'none';
  commandHistory: string[];
}

export const globalIdeSerialSession: SerialSessionCache = {
  logs: ['[SYSTEM] Serial Monitor Ready.'],
  serialInput: '',
  isSerialPaused: false,
  lineEnding: '\r\n',
  timestampMode: 'time',
  commandHistory: [],
};

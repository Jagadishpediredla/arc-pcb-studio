export const ARC_BLE_SERVICE_UUID = '6e400001-b5a3-f393-e0a9-e50e24dcca9e';
export const ARC_BLE_CHAR_UUID_RX = '6e400002-b5a3-f393-e0a9-e50e24dcca9e';
export const ARC_BLE_CHAR_UUID_TX = '6e400003-b5a3-f393-e0a9-e50e24dcca9e';
export const ARC_BLE_CHAR_UUID_OTA = '6e400004-b5a3-f393-e0a9-e50e24dcca9e';

export const STORAGE_KEY_DEVICE = 'arc_ble_paired_device';
export const STORAGE_KEY_PAIRED_LIST = 'arc_ble_paired_devices';

export interface ArcDevice {
  id: string;
  name: string;
  rssi?: number;
  fqbn?: string;
  board?: string;
  address?: string;
}

export interface PairedDeviceEntry {
  id: string;
  name: string;
  pass: string;
  address?: string;
  lastSeen: number;
  fqbn?: string;
  board?: string;
  comPort?: string;
  usbSerial?: string;
  vendorId?: string;
  productId?: string;
}

export type SerialDataListener = (data: string) => void;
export type ConnectionStatusListener = (
  status: 'disconnected' | 'scanning' | 'connecting' | 'authenticating' | 'connected',
  message?: string
) => void;
export type OtaProgressListener = (
  progressPercent: number,
  statusOrSent?: any,
  totalBytes?: number
) => void;

export interface RustBleConnectionPayload {
  connected: boolean;
  name: string;
  address: string;
  rssi?: number | null;
  fqbn?: string | null;
  board?: string | null;
  is_rebooting?: boolean;
}

export interface RustBleDevicePayload {
  name: string;
  address: string;
  rssi?: number | null;
}

export interface RustPairedBleDevice {
  id: string;
  name: string;
  pass: string;
  address?: string | null;
  last_seen: number;
  fqbn?: string | null;
  board?: string | null;
  com_port?: string | null;
  usb_serial?: string | null;
  vendor_id?: string | null;
  product_id?: string | null;
}

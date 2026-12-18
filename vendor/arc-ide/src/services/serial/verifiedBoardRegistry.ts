/**
 * Verified Board Hardware Registry
 *
 * Prevents generic USB-UART adapters (Prolific PL2303, Silicon Labs CP210x,
 * WCH CH340, FTDI FT232, etc.) from being falsely identified as an ESP32
 * or other microcontroller board.
 *
 * A COM port is only identified as a specific board when:
 * 1. A real compile + upload (`upload_sketch`) to that port has succeeded,
 *    storing a verified record bound to the COM port + USB VID/PID + virtual
 *    address (`serialNumber` / USB instance ID), OR
 * 2. The USB descriptor uses a dedicated direct-USB microcontroller Vendor ID
 *    (e.g., Espressif 0x303a native USB CDC/JTAG, Arduino 0x2341, RP2040 0x2e8a,
 *    STM32 0x0483).
 */

const BOARD_MEMORY_STORAGE_KEY = 'arc_board_memory';

/**
 * Known decimal-to-hex mappings for common USB Vendor/Product IDs in case
 * a numeric u16 was stringified in base-10 before normalization.
 */
const KNOWN_DECIMAL_TO_HEX: Record<string, string> = {
    '1659': '067b',  // Prolific VID
    '8963': '2303',  // Prolific PL2303 PID
    '4292': '10c4',  // Silicon Labs VID
    '60000': 'ea60', // CP210x PID
    '6790': '1a86',  // WCH VID
    '29987': '7523', // CH340 PID
    '21971': '55d3', // CH343 PID
    '1027': '0403',  // FTDI VID
    '24577': '6001', // FT232R PID
    '12346': '303a', // Espressif Native USB VID
    '4097': '1001',  // Espressif USB JTAG/Serial PID
    '9025': '2341',  // Arduino SA VID
    '10755': '2a03', // Arduino VID
    '11914': '2e8a', // Raspberry Pi VID
    '1155': '0483',  // STMicroelectronics VID
    '14152': '3748', // ST-Link PID
    '5824': '16c0',  // PJRC Teensy VID
    '9114': '239a',  // Adafruit VID
    '6991': '1b4f',  // SparkFun VID
};

export interface PortHardwareIdentityInput {
    path?: string | null;
    vendorId?: string | number | null;
    productId?: string | number | null;
    serialNumber?: string | null;
    manufacturer?: string | null;
}

export interface VerifiedBoardRecord {
    boardName: string;
    fqbn: string;
    port: string;
    vid: string;
    pid: string;
    serialNumber: string;
    hwKey: string;
    verified: boolean;
    verifiedAt: number;
    lastSeen: number;
}

export interface VerifiedBoardLookupResult {
    boardName: string;
    fqbn: string;
    verified: boolean;
    source: 'verified-upload' | 'direct-usb';
}

export function normalizeComPort(rawPort?: string | null): string {
    if (!rawPort || typeof rawPort !== 'string') return '';
    const trimmed = rawPort.trim();
    if (/^com\d+$/i.test(trimmed)) {
        return trimmed.toUpperCase();
    }
    return trimmed;
}

export function normalizeUsbHexId(val?: string | number | null): string {
    if (val === null || val === undefined) return '';
    if (typeof val === 'number') {
        if (!Number.isFinite(val) || val <= 0) return '';
        return val.toString(16).padStart(4, '0').toLowerCase();
    }
    const raw = String(val).trim().toLowerCase();
    if (!raw || raw === '0' || raw === '0000') return '';
    if (raw.startsWith('0x')) {
        const stripped = raw.slice(2);
        return stripped ? stripped.padStart(4, '0') : '';
    }
    if (KNOWN_DECIMAL_TO_HEX[raw]) {
        return KNOWN_DECIMAL_TO_HEX[raw];
    }
    if (/^[0-9a-f]{1,4}$/.test(raw)) {
        return raw.padStart(4, '0');
    }
    const parsedDec = Number.parseInt(raw, 10);
    if (Number.isFinite(parsedDec) && parsedDec > 0 && String(parsedDec) === raw) {
        return parsedDec.toString(16).padStart(4, '0').toLowerCase();
    }
    return raw;
}

export function normalizeUsbSerialNumber(sn?: string | null): string {
    if (!sn || typeof sn !== 'string') return '';
    return sn.trim().toUpperCase();
}

/**
 * Generic USB-to-UART bridge Vendor IDs.
 * These chips appear on standalone UART cables, RS-485 dongles, GPS modules,
 * external serial peripherals, AND some dev boards — so VID/PID alone NEVER
 * proves an ESP32 or Arduino board is connected.
 */
const GENERIC_UART_BRIDGE_VIDS = new Set<string>([
    '067b', // Prolific Technology (PL2303)
    '10c4', // Silicon Labs (CP210x)
    '1a86', // QinHeng / WCH (CH340 / CH341 / CH9102)
    '0403', // FTDI (FT232 / FT2232)
]);

export function isGenericUartBridgeChip(vidHex?: string | null): boolean {
    if (!vidHex) return false;
    return GENERIC_UART_BRIDGE_VIDS.has(normalizeUsbHexId(vidHex));
}

/**
 * Direct native-USB microcontroller Vendor IDs where the MCU itself implements
 * the USB endpoint (not an external UART converter chip).
 */
export function detectDirectUsbMcuBoard(
    input: PortHardwareIdentityInput,
): VerifiedBoardLookupResult | null {
    const vid = normalizeUsbHexId(input.vendorId);
    const pid = normalizeUsbHexId(input.productId);
    if (!vid || isGenericUartBridgeChip(vid)) {
        return null;
    }

    if (vid === '303a') {
        return {
            boardName: 'ESP32-S3 Dev Module',
            fqbn: 'esp32:esp32:esp32s3',
            verified: true,
            source: 'direct-usb',
        };
    }
    if (vid === '2341' || vid === '2a03') {
        return {
            boardName: 'Arduino Uno',
            fqbn: 'arduino:avr:uno',
            verified: true,
            source: 'direct-usb',
        };
    }
    if (vid === '2e8a') {
        return {
            boardName: 'Raspberry Pi Pico',
            fqbn: 'rp2040:rp2040:rpipico',
            verified: true,
            source: 'direct-usb',
        };
    }
    if (vid === '0483' && pid === '3748') {
        return {
            boardName: 'STM32F103C8 (BluePill)',
            fqbn: 'STMicroelectronics:stm32:GenF1',
            verified: true,
            source: 'direct-usb',
        };
    }
    return null;
}

export function buildHardwarePortKeys(input: PortHardwareIdentityInput): {
    port: string;
    vid: string;
    pid: string;
    serialNumber: string;
    hwKey: string;
    portHwKey: string;
} {
    const port = normalizeComPort(input.path);
    const vid = normalizeUsbHexId(input.vendorId);
    const pid = normalizeUsbHexId(input.productId);
    const serialNumber = normalizeUsbSerialNumber(input.serialNumber);

    const hwKey = vid && pid
        ? `hw:${vid}:${pid}${serialNumber ? ':' + serialNumber : ''}`
        : port;
    const portHwKey = port && vid && pid
        ? `port:${port}|${vid}:${pid}${serialNumber ? ':' + serialNumber : ''}`
        : port;

    return { port, vid, pid, serialNumber, hwKey, portHwKey };
}

/**
 * Records a verified board binding AFTER a successful compile & upload on a COM port.
 * Stores the COM port, virtual address (`serialNumber`), USB `vid:pid`, and confirmed board.
 */
export function recordVerifiedBoardUpload(
    input: PortHardwareIdentityInput,
    boardName: string,
    fqbn: string,
): void {
    if (typeof localStorage === 'undefined') return;
    const cleanName = (boardName || '').trim();
    const cleanFqbn = (fqbn || '').trim();
    if (!cleanName || !cleanFqbn) return;

    const { port, vid, pid, serialNumber, hwKey, portHwKey } = buildHardwarePortKeys(input);
    if (!port) return;

    try {
        const reg: Record<string, any> = JSON.parse(
            localStorage.getItem(BOARD_MEMORY_STORAGE_KEY) || '{}',
        );
        const now = Date.now();
        const record: VerifiedBoardRecord = {
            boardName: cleanName,
            fqbn: cleanFqbn,
            port,
            vid,
            pid,
            serialNumber,
            hwKey,
            verified: true,
            verifiedAt: now,
            lastSeen: now,
        };

        if (hwKey) reg[hwKey] = record;
        if (portHwKey) reg[portHwKey] = record;
        reg[port] = record;

        localStorage.setItem(BOARD_MEMORY_STORAGE_KEY, JSON.stringify(reg));
    } catch {
        // Ignore storage write errors
    }
}

/**
 * Checks whether a connected serial port matches a verified uploaded board
 * (matching hardware signature / virtual address + COM port) or a direct-USB MCU.
 * Returns null for generic unverified UART ports.
 */
export function lookupVerifiedBoardForPort(
    input: PortHardwareIdentityInput,
): VerifiedBoardLookupResult | null {
    if (!input) return null;
    const { port, vid, pid, serialNumber, hwKey, portHwKey } = buildHardwarePortKeys(input);

    if (typeof localStorage !== 'undefined') {
        try {
            const reg: Record<string, any> = JSON.parse(
                localStorage.getItem(BOARD_MEMORY_STORAGE_KEY) || '{}',
            );

            const candidates = [
                portHwKey ? reg[portHwKey] : null,
                hwKey && serialNumber ? reg[hwKey] : null,
                port ? reg[port] : null,
                hwKey ? reg[hwKey] : null,
            ].filter(Boolean);

            for (const entry of candidates) {
                if (!entry || typeof entry !== 'object') continue;
                // Must be explicitly verified by a real upload
                if (entry.verified !== true) continue;
                if (!entry.boardName || typeof entry.boardName !== 'string') continue;

                const entryVid = normalizeUsbHexId(entry.vid);
                const entryPid = normalizeUsbHexId(entry.pid);
                const entrySn = normalizeUsbSerialNumber(entry.serialNumber);
                const entryPort = normalizeComPort(entry.port);

                // If the current port reports USB VID/PID, the verified record MUST match VID & PID
                if (vid && pid) {
                    if (!entryVid || !entryPid || entryVid !== vid || entryPid !== pid) {
                        continue;
                    }
                }
                // If both have a USB serial number / virtual address, they MUST match
                if (serialNumber && entrySn && serialNumber !== entrySn) {
                    continue;
                }
                // If neither has a serial number, the COM port must match
                if ((!serialNumber || !entrySn) && port && entryPort && port !== entryPort) {
                    continue;
                }

                return {
                    boardName: entry.boardName.trim(),
                    fqbn: typeof entry.fqbn === 'string' ? entry.fqbn.trim() : '',
                    verified: true,
                    source: 'verified-upload',
                };
            }
        } catch {
            // Ignore malformed localStorage
        }
    }

    return detectDirectUsbMcuBoard(input);
}

/**
 * Formats a clean, truthful label for an unverified generic UART / serial port.
 * Never returns "ESP32 Dev Module" for an unverified serial port.
 */
export function getGenericSerialPortLabel(input: PortHardwareIdentityInput): string {
    const vid = normalizeUsbHexId(input.vendorId);
    const rawMfr = typeof input.manufacturer === 'string'
        ? input.manufacturer.replace(/\s*\([Cc][Oo][Mm]\d+\)\s*$/, '').trim()
        : '';

    const isPoisonedMfr =
        !rawMfr ||
        /^unknown(\s+device)?$/i.test(rawMfr) ||
        /^serial\s+device$/i.test(rawMfr) ||
        /^esp32\s*(\/\s*serial\s+device|dev\s+module)$/i.test(rawMfr);

    if (!isPoisonedMfr) {
        return rawMfr;
    }

    if (vid === '067b') return 'Prolific USB-to-Serial';
    if (vid === '10c4') return 'CP210x USB-UART Adapter';
    if (vid === '1a86') return 'CH340 USB-UART Adapter';
    if (vid === '0403') return 'FTDI USB-UART Adapter';

    return 'USB Serial Port';
}

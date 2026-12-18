/**
 * boardConfigSync.ts — Bidirectional Sync between Arduino Tools UI, localStorage, and Agent/CLI Tools
 *
 * Ensures that:
 * 1. Changing board options via `manage_arduino_board(action="set_config")` or passing explicit FQBN
 *    options via `manage_arduino_sketch` / `arduino_cli` persists to `arc-ide-board-config-<baseFqbn>`
 *    and dispatches `arc-board-config-changed` so the Arduino Tools tab updates immediately.
 * 2. Compiling or uploading with a base FQBN (e.g. `esp32:esp32:esp32s3`) automatically inherits
 *    persisted Arduino Tools options (e.g. `CDCOnBoot=cdc`, `UploadMode=cdc`).
 */

export const BOARD_CONFIG_CHANGED_EVENT = 'arc-board-config-changed';

export interface PersistedBoardConfig {
    selectedOptions: Record<string, string>;
    selectedProgrammer: string | null;
}

export interface BoardConfigChangedDetail {
    baseFqbn: string;
    selectedOptions: Record<string, string>;
    selectedProgrammer: string | null;
    fullFqbn: string;
    source?: string;
}

export function extractBaseFqbn(fqbn?: string): string {
    if (!fqbn) return '';
    const parts = fqbn.trim().split(':');
    return parts.length >= 3 ? parts.slice(0, 3).join(':') : fqbn.trim();
}

export function parseFqbnOptions(fqbn?: string): Record<string, string> {
    if (!fqbn) return {};
    const parts = fqbn.trim().split(':');
    if (parts.length < 4) return {};
    const optStr = parts.slice(3).join(':');
    const parsed: Record<string, string> = {};
    for (const pair of optStr.split(',')) {
        const eqIdx = pair.indexOf('=');
        if (eqIdx <= 0) continue;
        const key = pair.slice(0, eqIdx).trim();
        const val = pair.slice(eqIdx + 1).trim();
        if (key && val) {
            parsed[key] = val;
        }
    }
    return parsed;
}

export function formatFqbnWithOptions(baseFqbn: string, options: Record<string, string>): string {
    const base = extractBaseFqbn(baseFqbn);
    if (!base) return '';
    const entries = Object.entries(options).filter(([k, v]) => k && v);
    if (entries.length === 0) return base;
    return `${base}:${entries.map(([k, v]) => `${k}=${v}`).join(',')}`;
}

export function getBoardConfigStorageKey(fqbn: string): string {
    return `arc-ide-board-config-${extractBaseFqbn(fqbn).replace(/:/g, '_')}`;
}

export function readPersistedBoardConfig(fqbn?: string): PersistedBoardConfig | null {
    const base = extractBaseFqbn(fqbn);
    if (!base || typeof localStorage === 'undefined') return null;
    try {
        const raw = localStorage.getItem(getBoardConfigStorageKey(base));
        if (!raw) return null;
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') {
            return {
                selectedOptions: parsed.selectedOptions && typeof parsed.selectedOptions === 'object'
                    ? parsed.selectedOptions
                    : {},
                selectedProgrammer: typeof parsed.selectedProgrammer === 'string'
                    ? parsed.selectedProgrammer
                    : null,
            };
        }
    } catch {}
    return null;
}

export function writePersistedBoardConfig(
    fqbn: string,
    selectedOptions: Record<string, string>,
    selectedProgrammer?: string | null,
    source: string = 'tool'
): BoardConfigChangedDetail {
    const baseFqbn = extractBaseFqbn(fqbn);
    const existing = readPersistedBoardConfig(baseFqbn);
    const nextProgrammer = selectedProgrammer !== undefined
        ? selectedProgrammer
        : (existing?.selectedProgrammer ?? null);
    const cleanOptions: Record<string, string> = {};
    for (const [k, v] of Object.entries(selectedOptions || {})) {
        if (k && typeof v === 'string' && v.trim()) {
            cleanOptions[k.trim()] = v.trim();
        }
    }
    const payload: PersistedBoardConfig = {
        selectedOptions: cleanOptions,
        selectedProgrammer: nextProgrammer,
    };

    if (baseFqbn && typeof localStorage !== 'undefined') {
        try {
            localStorage.setItem(getBoardConfigStorageKey(baseFqbn), JSON.stringify(payload));
        } catch {}
    }

    const fullFqbn = formatFqbnWithOptions(baseFqbn, cleanOptions);
    const detail: BoardConfigChangedDetail = {
        baseFqbn,
        selectedOptions: cleanOptions,
        selectedProgrammer: nextProgrammer,
        fullFqbn,
        source,
    };

    if (baseFqbn && typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
        try {
            window.dispatchEvent(new CustomEvent<BoardConfigChangedDetail>(BOARD_CONFIG_CHANGED_EVENT, { detail }));
        } catch {}
    }

    return detail;
}

/**
 * If an explicit FQBN includes `:key=val` options, merges them into persisted board config
 * and notifies the Arduino Tools tab so CLI/agent overrides stay cross-connected with the UI.
 */
export function syncExplicitFqbnOptionsToBoardConfig(fqbn?: string, source: string = 'cli'): boolean {
    const baseFqbn = extractBaseFqbn(fqbn);
    const explicit = parseFqbnOptions(fqbn);
    const explicitKeys = Object.keys(explicit);
    if (!baseFqbn || explicitKeys.length === 0) return false;

    const existing = readPersistedBoardConfig(baseFqbn);
    const merged: Record<string, string> = {
        ...(existing?.selectedOptions || {}),
        ...explicit,
    };

    const changed = explicitKeys.some((k) => existing?.selectedOptions?.[k] !== explicit[k]);
    if (changed || !existing) {
        writePersistedBoardConfig(baseFqbn, merged, existing?.selectedProgrammer ?? null, source);
        return true;
    }
    return false;
}

/**
 * Resolves the effective full FQBN by merging persisted Arduino Tools options with any
 * explicit `:key=val` options on the passed FQBN (explicit options take precedence and sync back).
 */
export function mergePersistedBoardOptions(fqbn?: string, syncBack: boolean = true, source: string = 'cli'): string {
    const trimmed = String(fqbn || '').trim();
    if (!trimmed) return '';
    const baseFqbn = extractBaseFqbn(trimmed);
    const explicit = parseFqbnOptions(trimmed);
    const existing = readPersistedBoardConfig(baseFqbn);

    if (Object.keys(explicit).length > 0 && syncBack) {
        syncExplicitFqbnOptionsToBoardConfig(trimmed, source);
    }

    const merged: Record<string, string> = {
        ...(existing?.selectedOptions || {}),
        ...explicit,
    };

    if (Object.keys(merged).length === 0) {
        return trimmed;
    }
    return formatFqbnWithOptions(baseFqbn, merged);
}

/**
 * Returns actionable diagnostics for native-USB boards (ESP32-S3/C3/C6/S2/H2) when Serial
 * output or USB upload mode depends on Arduino Tools options.
 */
export function getNativeUsbDiagnosticHint(fqbn?: string, options?: Record<string, string>): string | null {
    const base = extractBaseFqbn(fqbn).toLowerCase();
    if (!base) return null;
    const isNativeUsbEsp32 = /esp32(s3|s2|c3|c6|h2|p4)\b/.test(base);
    if (!isNativeUsbEsp32) return null;

    const effectiveOpts = {
        ...(readPersistedBoardConfig(fqbn)?.selectedOptions || {}),
        ...parseFqbnOptions(fqbn),
        ...(options || {}),
    };

    const cdc = effectiveOpts.CDCOnBoot || 'default';
    const usbMode = effectiveOpts.USBMode || 'hwcdc';
    const uploadMode = effectiveOpts.UploadMode || 'default';

    if (cdc !== 'cdc') {
        return `[Native USB Hint] Board '${extractBaseFqbn(fqbn)}' currently has CDCOnBoot=${cdc} (USBMode=${usbMode}, UploadMode=${uploadMode}). On ESP32-S3/C3/C6/S2 native USB ports, Serial.print() will NOT appear over USB unless CDCOnBoot=cdc is enabled. Fix via: manage_arduino_board(action="set_config", fqbn="${extractBaseFqbn(fqbn)}", options={"CDCOnBoot":"cdc"}) and re-upload.`;
    }
    return null;
}

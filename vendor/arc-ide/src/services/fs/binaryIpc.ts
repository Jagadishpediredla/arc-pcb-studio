import { invoke } from "@tauri-apps/api/core";

export interface BatchFileReadResult {
    path: string;
    ok: boolean;
    content: string | null;
    size: number;
    mtime_ms: number;
    error: string | null;
}

export interface FileStatEntry {
    path: string;
    exists: boolean;
    is_dir: boolean;
    size: number;
    mtime_ms: number;
}

let rawBinaryReadSupported: boolean | null = null;
let rawBinaryWriteSupported: boolean | null = null;

function isUnknownCommandError(err: unknown): boolean {
    const msg = String((err as any)?.message || err || "").toLowerCase();
    return msg.includes("not found") || msg.includes("unknown command") || msg.includes("is not a registered");
}

function toUint8Array(raw: ArrayBuffer | Uint8Array | number[]): Uint8Array {
    if (raw instanceof Uint8Array) return raw;
    if (raw instanceof ArrayBuffer) return new Uint8Array(raw);
    if (ArrayBuffer.isView(raw)) {
        const view = raw as ArrayBufferView;
        return new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
    }
    return new Uint8Array(raw);
}

/**
 * Zero-copy raw binary file read using Tauri v2 `tauri::ipc::Response` (`read_file_binary_raw`).
 * Avoids 4-5x JSON byte-array serialization bloat & V8 parse stalls; falls back cleanly to
 * legacy `read_file_binary` if connected to an older backend binary.
 */
export async function readFileBinaryFast(filePath: string): Promise<Uint8Array> {
    if (rawBinaryReadSupported !== false) {
        try {
            const buf = await invoke<ArrayBuffer | Uint8Array | number[]>("read_file_binary_raw", { path: filePath });
            rawBinaryReadSupported = true;
            return toUint8Array(buf);
        } catch (err) {
            if (isUnknownCommandError(err)) {
                rawBinaryReadSupported = false;
            } else {
                throw err;
            }
        }
    }
    const legacy = await invoke<number[] | ArrayBuffer | Uint8Array>("read_file_binary", { path: filePath });
    return toUint8Array(legacy);
}

/**
 * Zero-copy raw binary atomic file write using Tauri v2 `tauri::ipc::Request` (`write_file_binary_raw`).
 * Streams raw `Uint8Array` directly without `Array.from()` or JSON encoding; falls back cleanly to
 * legacy `write_file_binary` if running against an older backend binary.
 */
export async function writeFileBinaryFast(filePath: string, data: Uint8Array | ArrayBuffer): Promise<void> {
    const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
    if (rawBinaryWriteSupported !== false) {
        try {
            await invoke("write_file_binary_raw", bytes, {
                headers: { "x-arc-file-path": encodeURIComponent(filePath) },
            });
            rawBinaryWriteSupported = true;
            return;
        } catch (err) {
            if (isUnknownCommandError(err)) {
                rawBinaryWriteSupported = false;
            } else {
                throw err;
            }
        }
    }
    await invoke("write_file_binary", { path: filePath, data: Array.from(bytes) });
}

/**
 * Read up to 64 text files in parallel inside Rust in a single IPC round-trip.
 */
export async function readFilesBatchFast(paths: string[]): Promise<BatchFileReadResult[]> {
    if (paths.length === 0) return [];
    return await invoke<BatchFileReadResult[]>("read_files_batch", { paths });
}

/**
 * Stat up to 256 paths (exists, is_dir, size, mtime_ms) in a single IPC round-trip.
 */
export async function statFilesBatchFast(paths: string[]): Promise<FileStatEntry[]> {
    if (paths.length === 0) return [];
    return await invoke<FileStatEntry[]>("stat_files_batch", { paths });
}

export function __resetBinaryIpcFeatureFlagsForTests(): void {
    rawBinaryReadSupported = null;
    rawBinaryWriteSupported = null;
}

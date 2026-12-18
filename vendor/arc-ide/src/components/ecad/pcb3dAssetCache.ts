import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { isTauriRuntime } from "../../services/ipc/tauriClient";

const DEFAULT_MAX_GLB_CACHE_BYTES = 96 * 1024 * 1024; // 96 MB bounded LRU
const DEFAULT_MAX_PARKED_STAGES = 2; // Max 2 live parked WebGLRenderer stages

interface GlbCacheEntry {
    key: string;
    buffer: ArrayBuffer;
    byteLength: number;
    lastUsedSeq: number;
}

export interface Pcb3dCameraSnapshot {
    position: [number, number, number];
    target: [number, number, number];
    zoom?: number;
}

export interface ParkedPcb3dStage {
    key: string;
    lastUsedSeq: number;
    renderer: any;
    scene: any;
    camera: any;
    controls: any;
    lightingRig: any;
    batchedRoot: any;
    grid: any;
    substrateBox: any;
    componentBoxes: Map<string, any>;
    componentHighlightGeometries: Map<string, any>;
    componentSides: Map<string, "top" | "bottom">;
    boardToWorld?: any;
    dynamicPartGroups?: Map<string, any>;
    loadedGlbKey: string | null;
    disposeStage: () => void;
}

class Pcb3dBinaryCache {
    private entries = new Map<string, GlbCacheEntry>();
    private inFlight = new Map<string, Promise<ArrayBuffer>>();
    private totalBytes = 0;
    private seq = 0;

    constructor(private readonly maxBytes: number = DEFAULT_MAX_GLB_CACHE_BYTES) {}

    public makeKey(glbPath: string, revision?: string | null): string {
        return `${glbPath}::${revision || "0"}`;
    }

    public get(glbPath: string, revision?: string | null): ArrayBuffer | null {
        const key = this.makeKey(glbPath, revision);
        const hit = this.entries.get(key);
        if (!hit) return null;
        hit.lastUsedSeq = ++this.seq;
        return hit.buffer;
    }

    public put(glbPath: string, revision: string | null | undefined, buffer: ArrayBuffer): void {
        const key = this.makeKey(glbPath, revision);
        const byteLength = buffer.byteLength;
        if (byteLength === 0 || byteLength > this.maxBytes) return;

        // Evict older revisions of the exact same file path immediately so edits do not waste RAM.
        const pathPrefix = `${glbPath}::`;
        for (const [existingKey, existing] of this.entries.entries()) {
            if (existingKey === key || existingKey.startsWith(pathPrefix)) {
                this.totalBytes = Math.max(0, this.totalBytes - existing.byteLength);
                this.entries.delete(existingKey);
            }
        }

        while (this.totalBytes + byteLength > this.maxBytes && this.entries.size > 0) {
            let oldestKey: string | null = null;
            let oldestSeq = Infinity;
            for (const [k, entry] of this.entries.entries()) {
                if (entry.lastUsedSeq < oldestSeq) {
                    oldestSeq = entry.lastUsedSeq;
                    oldestKey = k;
                }
            }
            if (!oldestKey) break;
            const removed = this.entries.get(oldestKey);
            if (removed) {
                this.totalBytes = Math.max(0, this.totalBytes - removed.byteLength);
                this.entries.delete(oldestKey);
            }
        }

        this.entries.set(key, {
            key,
            buffer,
            byteLength,
            lastUsedSeq: ++this.seq,
        });
        this.totalBytes += byteLength;
    }

    public async load(
        glbPath: string,
        revision?: string | null,
        fetcher?: (path: string, rev?: string | null) => Promise<ArrayBuffer>,
    ): Promise<ArrayBuffer> {
        const cached = this.get(glbPath, revision);
        if (cached) return cached;

        const key = this.makeKey(glbPath, revision);
        const existingPromise = this.inFlight.get(key);
        if (existingPromise) return existingPromise;

        const runFetch = fetcher || defaultFetchPcb3dGlb;
        const promise = runFetch(glbPath, revision)
            .then((buf) => {
                this.put(glbPath, revision, buf);
                return buf;
            })
            .finally(() => {
                if (this.inFlight.get(key) === promise) {
                    this.inFlight.delete(key);
                }
            });

        this.inFlight.set(key, promise);
        return promise;
    }

    public getStats(): { count: number; totalBytes: number } {
        return { count: this.entries.size, totalBytes: this.totalBytes };
    }

    public clear(): void {
        this.entries.clear();
        this.inFlight.clear();
        this.totalBytes = 0;
    }
}

async function defaultFetchPcb3dGlb(glbPath: string, revision?: string | null): Promise<ArrayBuffer> {
    if (isTauriRuntime()) {
        try {
            const buf = await invoke<ArrayBuffer>("ecad_read_binary_file", { path: glbPath });
            if (buf && buf.byteLength > 0) return buf;
        } catch {
            // Fall through to asset protocol fetch
        }
    }
    const url = `${convertFileSrc(glbPath)}?r=${encodeURIComponent(revision || "0")}`;
    const res = await fetch(url);
    if (!res.ok) {
        throw new Error(`Failed loading 3D GLB (${res.status})`);
    }
    return await res.arrayBuffer();
}

export const pcb3dGlbCache = new Pcb3dBinaryCache(DEFAULT_MAX_GLB_CACHE_BYTES);

export function createPcb3dBinaryCacheForTests(maxBytes: number): Pcb3dBinaryCache {
    return new Pcb3dBinaryCache(maxBytes);
}

export function loadPcb3dGlbBinary(glbPath: string, revision?: string | null): Promise<ArrayBuffer> {
    return pcb3dGlbCache.load(glbPath, revision);
}

export function prefetchPcb3dGlb(glbPath: string | null | undefined, revision?: string | null): void {
    if (!glbPath) return;
    void pcb3dGlbCache.load(glbPath, revision).catch(() => {});
}

// Persistent camera snapshots keyed by GLB path (bounded to 16 boards)
const cameraSnapshots = new Map<string, Pcb3dCameraSnapshot>();

export function savePcb3dCameraState(key: string, snapshot: Pcb3dCameraSnapshot): void {
    if (!key) return;
    if (cameraSnapshots.has(key)) cameraSnapshots.delete(key);
    cameraSnapshots.set(key, snapshot);
    while (cameraSnapshots.size > 16) {
        const first = cameraSnapshots.keys().next().value;
        if (first) cameraSnapshots.delete(first);
        else break;
    }
}

export function getPcb3dCameraState(key: string): Pcb3dCameraSnapshot | null {
    if (!key) return null;
    return cameraSnapshots.get(key) || null;
}

// Persistent detached WebGLRenderer stage pool so switching screens/tabs NEVER destroys
// compiled GLSL shaders, PMREM studio lighting, or batched 3D PCB meshes.
const parkedStages = new Map<string, ParkedPcb3dStage>();
let parkedStageSeq = 0;

export function acquireParkedPcb3dStage(stageKey: string): ParkedPcb3dStage | null {
    const hit = parkedStages.get(stageKey);
    if (!hit) return null;
    parkedStages.delete(stageKey);
    return hit;
}

export function parkPcb3dStage(stage: Omit<ParkedPcb3dStage, "lastUsedSeq">, maxStages = DEFAULT_MAX_PARKED_STAGES): void {
    const existing = parkedStages.get(stage.key);
    if (existing && existing !== stage) {
        try {
            existing.disposeStage();
        } catch {}
        parkedStages.delete(stage.key);
    }
    parkedStages.set(stage.key, { ...stage, lastUsedSeq: ++parkedStageSeq });

    while (parkedStages.size > Math.max(1, maxStages)) {
        let oldestKey: string | null = null;
        let oldestSeq = Infinity;
        for (const [k, s] of parkedStages.entries()) {
            if (s.lastUsedSeq < oldestSeq) {
                oldestSeq = s.lastUsedSeq;
                oldestKey = k;
            }
        }
        if (!oldestKey) break;
        const evicted = parkedStages.get(oldestKey);
        parkedStages.delete(oldestKey);
        if (evicted) {
            try {
                evicted.disposeStage();
            } catch {}
        }
    }
}

export function invalidateParkedPcb3dStage(stageKey: string): void {
    const existing = parkedStages.get(stageKey);
    if (!existing) return;
    parkedStages.delete(stageKey);
    try {
        existing.disposeStage();
    } catch {}
}

export function clearAllParkedPcb3dStages(): void {
    for (const stage of parkedStages.values()) {
        try {
            stage.disposeStage();
        } catch {}
    }
    parkedStages.clear();
}

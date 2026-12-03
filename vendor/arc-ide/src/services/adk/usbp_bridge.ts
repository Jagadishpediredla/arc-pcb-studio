import { USBPMessage, USBPMetadata } from '../../types';
import { hardwareState } from './hardware_state';
import { normalizePortPath } from '../serial/serialTypes';

const STRICT_NUMBER_RE = /^-?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i;

/**
 * Universal Serial Bridge Protocol (USBP) Service
 *
 * Parses and routes bi-directional serial data:
 * - Telemetry (MCU -> IDE): >key:value[unit,min,max]\n
 * - Commands  (IDE -> MCU): #key:value\n
 */
export class USBPBridge {
    private static instance: USBPBridge;
    private frequencyTracker: Map<string, { lastSeen: number; count: number; freq: number }> = new Map();
    private registry: Map<string, any> = new Map();
    private portRegistries: Map<string, Map<string, any>> = new Map();
    private metadataRegistry: Map<string, USBPMetadata> = new Map();
    private serialServicePromise: Promise<typeof import('../SerialService')> | null = null;

    private constructor() {
        console.log('[USBP] Bridge Service Initialized');
        this.initDispatcher();
    }

    private initDispatcher() {
        if (typeof window === 'undefined') return;
        if (typeof (globalThis as any).__arcUsbpCmdUnlisten__ === 'function') {
            try { (globalThis as any).__arcUsbpCmdUnlisten__(); } catch {}
        }
        const handler = async (e: CustomEvent) => {
            const { key, value, port } = e.detail || {};
            let targetPort = port;
            if (!targetPort) {
                try {
                    const mod = await this.getSerialModule();
                    targetPort = mod.serialService.port;
                } catch {}
            }
            if (targetPort && key !== undefined && value !== undefined) {
                await this.sendCommand(targetPort, key, value, 'ui');
            }
        };
        window.addEventListener('usbp-cmd-request' as any, handler);
        (globalThis as any).__arcUsbpCmdUnlisten__ = () => {
            window.removeEventListener('usbp-cmd-request' as any, handler);
        };
    }

    private getSerialModule() {
        if (!this.serialServicePromise) {
            this.serialServicePromise = import('../SerialService');
        }
        return this.serialServicePromise;
    }

    public static getInstance(): USBPBridge {
        const existing = (globalThis as any).__arcUsbpBridgeInstance__ as USBPBridge | undefined;
        if (existing) {
            USBPBridge.instance = existing;
            return existing;
        }
        if (!USBPBridge.instance) {
            USBPBridge.instance = new USBPBridge();
        }
        (globalThis as any).__arcUsbpBridgeInstance__ = USBPBridge.instance;
        return USBPBridge.instance;
    }

    private parseMetadata(rawMeta: string): USBPMetadata {
        const parts = rawMeta.split(',').map(s => s.trim());
        const meta: USBPMetadata = { raw: rawMeta };
        if (parts[0]) meta.unit = parts[0];
        if (parts[1] !== undefined && STRICT_NUMBER_RE.test(parts[1])) meta.min = Number(parts[1]);
        if (parts[2] !== undefined && STRICT_NUMBER_RE.test(parts[2])) meta.max = Number(parts[2]);
        return meta;
    }

    /**
     * Parse a single line of serial data according to USBP spec.
     */
    public processLine(line: string, port?: string): USBPMessage | null {
        const trimmed = line.trim();
        if (!trimmed) return null;

        const firstChar = trimmed[0];
        if (firstChar !== '>' && firstChar !== '#') return null;

        const separatorIndex = trimmed.indexOf(':');
        if (separatorIndex <= 1) return null;

        const type = firstChar === '>' ? 'TELEMETRY' : 'COMMAND';
        const key = trimmed.substring(1, separatorIndex).trim();
        if (!key) return null;

        let rawValue = trimmed.substring(separatorIndex + 1).trim();
        let meta: USBPMetadata | undefined;

        // Parse and retain metadata [unit,min,max] (e.g. >temp:24.5[C,0,100])
        // Only treat trailing [...] as metadata when rawValue is not itself a JSON array/object
        if (!rawValue.startsWith('[') && !rawValue.startsWith('{')) {
            const metaMatch = rawValue.match(/\[([^\]]+)\]$/);
            if (metaMatch) {
                meta = this.parseMetadata(metaMatch[1]);
                rawValue = rawValue.slice(0, metaMatch.index).trim();
            }
        }

        const value = this.inferType(rawValue);
        const normPort = port ? normalizePortPath(port) : undefined;
        const timestamp = Date.now();

        const message: USBPMessage = {
            type: type as any,
            key,
            value,
            port: normPort,
            meta,
            timestamp
        };

        const scopeKey = normPort ? `${normPort}::${key}` : key;
        this.trackFrequency(scopeKey);
        if (normPort) this.trackFrequency(key);

        this.registry.set(key, value);
        if (meta) {
            this.metadataRegistry.set(scopeKey, meta);
            this.metadataRegistry.set(key, meta);
        }
        if (normPort) {
            let portMap = this.portRegistries.get(normPort);
            if (!portMap) {
                portMap = new Map();
                this.portRegistries.set(normPort, portMap);
            }
            portMap.set(key, value);
        }

        if (type === 'TELEMETRY') {
            hardwareState.recordTelemetry(key, value, timestamp, normPort, meta);
        }

        if (typeof window !== 'undefined') {
            window.dispatchEvent(new CustomEvent('usbp-message', { detail: message }));
            window.dispatchEvent(new CustomEvent(`usbp-telemetry:${key}`, { detail: message }));
        }

        return message;
    }

    /**
     * Convert raw USBP value string to native JS type without corrupting prose strings.
     */
    private inferType(val: string): any {
        const trimmed = val.trim();
        if (!trimmed) return '';
        const lower = trimmed.toLowerCase();

        if (lower === 'true') return true;
        if (lower === 'false') return false;

        if (STRICT_NUMBER_RE.test(trimmed)) {
            const num = Number(trimmed);
            if (Number.isFinite(num)) return num;
        }

        if (
            (trimmed.startsWith('{') && trimmed.endsWith('}')) ||
            (trimmed.startsWith('[') && trimmed.endsWith(']'))
        ) {
            try { return JSON.parse(trimmed); } catch { /* fallback to string */ }
        }

        // Only parse as CSV array when every token is a primitive numeric/boolean scalar
        // (avoids splitting prose like "OK, ready" or "Sensor init, ok" into arrays)
        if (trimmed.includes(',') && !trimmed.includes('{') && !trimmed.includes('"')) {
            const parts = trimmed.split(',').map(v => v.trim());
            const allScalar = parts.length > 1 && parts.every(p => {
                const pl = p.toLowerCase();
                return pl === 'true' || pl === 'false' || STRICT_NUMBER_RE.test(p);
            });
            if (allScalar) {
                return parts.map(v => this.inferType(v));
            }
        }

        return trimmed.replace(/^"|"$/g, '');
    }

    private trackFrequency(key: string): void {
        const now = Date.now();
        const stats = this.frequencyTracker.get(key) || { lastSeen: now, count: 0, freq: 0 };

        const delta = now - stats.lastSeen;
        if (delta > 0) {
            const instantFreq = 1000 / delta;
            stats.freq = stats.count === 0 ? instantFreq : (stats.freq * 0.7) + (instantFreq * 0.3);
        }

        stats.lastSeen = now;
        stats.count++;
        this.frequencyTracker.set(key, stats);
    }

    public getFrequency(key: string, port?: string): number {
        if (port) {
            const scoped = this.frequencyTracker.get(`${normalizePortPath(port)}::${key}`);
            if (scoped) return scoped.freq;
        }
        return this.frequencyTracker.get(key)?.freq || 0;
    }

    public getValue(key: string, port?: string): any {
        if (port) {
            const portMap = this.portRegistries.get(normalizePortPath(port));
            if (portMap && portMap.has(key)) return portMap.get(key);
        }
        return this.registry.get(key);
    }

    public getMetadata(key: string, port?: string): USBPMetadata | undefined {
        if (port) {
            const scoped = this.metadataRegistry.get(`${normalizePortPath(port)}::${key}`);
            if (scoped) return scoped;
        }
        return this.metadataRegistry.get(key);
    }

    public getRegistry(port?: string): Record<string, any> {
        if (port) {
            const portMap = this.portRegistries.get(normalizePortPath(port));
            return portMap ? Object.fromEntries(portMap) : {};
        }
        return Object.fromEntries(this.registry);
    }

    public clearPort(port: string): void {
        const norm = normalizePortPath(port);
        this.portRegistries.delete(norm);
        const prefix = `${norm}::`;
        for (const k of Array.from(this.frequencyTracker.keys())) {
            if (k.startsWith(prefix)) this.frequencyTracker.delete(k);
        }
        for (const k of Array.from(this.metadataRegistry.keys())) {
            if (k.startsWith(prefix)) this.metadataRegistry.delete(k);
        }
    }

    /**
     * Request current telemetry snapshot from USBP-compatible firmware (#ARC:SYNC).
     */
    public async requestSync(port: string): Promise<boolean> {
        return this.writePort(port, '#ARC:SYNC', 'system', 0);
    }

    /**
     * Send a command to the hardware in USBP format (#key:val\n)
     */
    public async sendCommand(
        port: string,
        key: string,
        value: any,
        source: 'ui' | 'ai' | 'terminal' | 'system' = 'system'
    ): Promise<boolean> {
        try {
            const formattedValue = typeof value === 'object' ? JSON.stringify(value) : String(value);
            const packet = `#${key}:${formattedValue}`;
            const pending = hardwareState.registerCommand(port, key, value, source);
            const ok = await this.writePort(port, packet, source);
            if (!ok) {
                hardwareState.failCommand(pending.id);
            }
            return ok;
        } catch (e) {
            console.error('[USBP] Failed to send command:', e);
            return false;
        }
    }

    public async sendRaw(
        port: string,
        data: string,
        source: 'ui' | 'ai' | 'terminal' | 'system' = 'system'
    ): Promise<boolean> {
        const chunks = String(data)
            .split(/\r?\n/)
            .map((line) => line.trim())
            .filter(Boolean);

        if (chunks.length === 0) return false;

        let allOk = true;
        for (const chunk of chunks) {
            const match = chunk.match(/^#([^:]+):(.+)$/);
            if (match) {
                const [, key, rawValue] = match;
                const ok = await this.sendCommand(port, key.trim(), rawValue, source);
                allOk = allOk && ok;
                continue;
            }

            const ok = await this.writePort(port, chunk, source);
            allOk = allOk && ok;
        }

        return allOk;
    }

    private async writePort(
        port: string,
        data: string,
        source: 'ui' | 'ai' | 'terminal' | 'system' = 'system',
        dedupeWindowMs: number = 80
    ): Promise<boolean> {
        try {
            const { serialService } = await this.getSerialModule();
            const mappedSource =
                source === 'ui' ? 'control-panel'
                : source === 'ai' ? 'agent'
                : source === 'terminal' ? 'monitor'
                : 'usbp';
            return await serialService.send(data, port, {
                source: mappedSource,
                lineEnding: 'auto',
                dedupeWindowMs
            });
        } catch (e) {
            console.error(`[USBP] Failed to write serial data (${port}):`, e);
            return false;
        }
    }
}

export const usbpBridge = USBPBridge.getInstance();

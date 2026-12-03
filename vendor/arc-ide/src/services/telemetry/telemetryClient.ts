import { invoke } from '@tauri-apps/api/core';
import { serverConfig } from '../serverConfig';
import { getCompatStorage } from '../../utils/arcStorage';

export interface TelemetryHardwareProfile {
    os: string;
    os_version: string;
    arch: string;
    cpu_brand: string;
    cpu_cores: number;
    has_gpu: boolean;
    has_dedicated_gpu: boolean;
    gpu_vendor: string;
    gpu_name?: string | null;
    serial_ports_count: number;
    serial_chips: string[];
    ble_adapter_present: boolean;
}

export interface ClientTelemetryEvent {
    event_id?: string;
    dedupe_key?: string;
    ts: string;
    source: 'arc-ide';
    event: string;
    session_id: string;
    user_id?: string;
    data?: Record<string, unknown>;
}

const FLUSH_INTERVAL_MS = 60_000;
const MAX_BUFFER_EVENTS = 20;
const ERROR_QUEUE_KEY = 'arc_telemetry_error_queue_v1';
const MAX_PERSISTED_ERRORS = 100;

function sanitizeErrorText(raw: string, maxLen = 280): string {
    return (raw || '')
        .replace(/[A-Za-z]:\\[^\s"'`]+/g, '<path>')
        .replace(/\/(?:Users|home)\/[^\s"'`]+/g, '<path>')
        .replace(/(sk-|rv_|thk_|cfat_|ghp_)[A-Za-z0-9_-]{8,}/g, '<secret>')
        .trim()
        .slice(0, maxLen);
}

class TelemetryClient {
    private sessionId = `ide_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
    private mode = 'agent';
    private sttEngine = 'local';
    private ttsEngine = 'local';
    private hwProfile: TelemetryHardwareProfile | null = null;
    private hwPendingForHeader = false;
    private buffer: ClientTelemetryEvent[] = [];
    private dedupeKeys = new Set<string>();
    private initialized = false;
    private flushTimer: ReturnType<typeof setInterval> | null = null;

    public isEnabled(): boolean {
        try {
            return localStorage.getItem('arc_telemetry_enabled') !== 'false';
        } catch {
            return true;
        }
    }

    public setMode(mode: string): void {
        if (mode) this.mode = mode;
    }

    public setVoiceEngines(stt?: string, tts?: string): void {
        if (stt) this.sttEngine = stt;
        if (tts) this.ttsEngine = tts;
    }

    public async init(): Promise<void> {
        if (this.initialized || !this.isEnabled()) return;
        this.initialized = true;

        try {
            this.sttEngine = localStorage.getItem('arc_stt_engine') || 'local';
            this.ttsEngine = localStorage.getItem('arc_tts_engine') || 'local';
        } catch {}

        try {
            const profile = await invoke<TelemetryHardwareProfile>('get_telemetry_hardware_profile');
            this.hwProfile = profile;
            this.hwPendingForHeader = true;
            this.track('session_start', { ...profile }, 'session_start');
        } catch {
            this.track('session_start', { os: typeof navigator !== 'undefined' ? navigator.platform : 'unknown' }, 'session_start');
        }

        if (typeof window !== 'undefined') {
            this.drainPersistedErrorsToBuffer();
            window.addEventListener('error', (ev) => {
                this.trackError('system_error', ev.message || 'Unhandled window error', {
                    line: ev.lineno,
                    col: ev.colno,
                });
            });
            window.addEventListener('unhandledrejection', (ev) => {
                const reason = ev.reason instanceof Error ? ev.reason.message : String(ev.reason || 'Unhandled rejection');
                this.trackError('system_error', reason, { kind: 'unhandledrejection' });
            });
            this.flushTimer = setInterval(() => {
                void this.flush();
            }, FLUSH_INTERVAL_MS);
            window.addEventListener('pagehide', () => {
                void this.flush(true);
            });
        }
    }

    private drainPersistedErrorsToBuffer(): void {
        try {
            if (typeof localStorage === 'undefined') return;
            const raw = localStorage.getItem(ERROR_QUEUE_KEY);
            if (!raw) return;
            const parsed = JSON.parse(raw);
            if (Array.isArray(parsed)) {
                for (const item of parsed) {
                    if (item && typeof item.event === 'string') {
                        this.buffer.push(item as ClientTelemetryEvent);
                    }
                }
            }
        } catch {
            // Ignore malformed local error queue
        }
    }

    public trackError(
        category: 'ui_error' | 'tool_error' | 'system_error',
        message: string,
        meta?: Record<string, unknown>
    ): void {
        if (!this.isEnabled() || !message) return;
        const cleanMsg = sanitizeErrorText(message, 280);
        if (!cleanMsg) return;
        const dedupeKey = `${category}:${cleanMsg.slice(0, 120)}`;
        if (this.dedupeKeys.has(dedupeKey)) return;
        this.dedupeKeys.add(dedupeKey);

        const userId = typeof localStorage !== 'undefined' ? getCompatStorage('userId') || undefined : undefined;
        const ev: ClientTelemetryEvent = {
            dedupe_key: dedupeKey,
            ts: new Date().toISOString(),
            source: 'arc-ide',
            event: category,
            session_id: this.sessionId,
            user_id: userId,
            data: {
                message: cleanMsg,
                mode: this.mode,
                ...(meta || {}),
            },
        };
        this.buffer.push(ev);
        try {
            if (typeof localStorage !== 'undefined') {
                const existingRaw = localStorage.getItem(ERROR_QUEUE_KEY);
                const existing: ClientTelemetryEvent[] = existingRaw ? JSON.parse(existingRaw) : [];
                const next = Array.isArray(existing) ? [...existing, ev].slice(-MAX_PERSISTED_ERRORS) : [ev];
                localStorage.setItem(ERROR_QUEUE_KEY, JSON.stringify(next));
            }
        } catch {
            // Ignore localStorage quota errors
        }
        if (this.buffer.length >= MAX_BUFFER_EVENTS) {
            void this.flush();
        }
    }

    /**
     * Compact `X-Arc-Telemetry` header attached to existing Go requests.
     * Embeds `hw` ONLY once per session so zero hardware bytes are duplicated.
     */
    public consumeHeaderContext(overrideMode?: string): string | null {
        if (!this.isEnabled()) return null;
        const payload: Record<string, unknown> = {
            sid: this.sessionId,
            src: 'arc-ide',
            mode: overrideMode || this.mode,
            stt: this.sttEngine,
            tts: this.ttsEngine,
        };
        if (this.hwPendingForHeader && this.hwProfile) {
            payload.hw = this.hwProfile;
            this.hwPendingForHeader = false;
        }
        return JSON.stringify(payload);
    }

    public track(event: string, data?: Record<string, unknown>, dedupeKey?: string): void {
        if (!this.isEnabled() || !event) return;
        if (dedupeKey) {
            const fullKey = `${event}:${dedupeKey}`;
            if (this.dedupeKeys.has(fullKey)) return;
            this.dedupeKeys.add(fullKey);
        }
        const userId = typeof localStorage !== 'undefined' ? getCompatStorage('userId') || undefined : undefined;
        // Strip any accidental path-like or secret fields; only send safe operational telemetry
        this.buffer.push({
            dedupe_key: dedupeKey,
            ts: new Date().toISOString(),
            source: 'arc-ide',
            event,
            session_id: this.sessionId,
            user_id: userId,
            data,
        });
        if (this.buffer.length >= MAX_BUFFER_EVENTS) {
            void this.flush();
        }
    }

    public async flush(keepalive = false): Promise<void> {
        if (!this.isEnabled() || this.buffer.length === 0) return;
        const baseUrl = serverConfig.getActiveBaseUrl();
        if (!baseUrl) return;

        const batch = this.buffer.splice(0, this.buffer.length);
        try {
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), 3000);
            const res = await fetch(`${baseUrl}/v1/telemetry/ingest`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ events: batch }),
                signal: controller.signal,
                keepalive,
            }).finally(() => clearTimeout(timer));
            if (res.ok && typeof localStorage !== 'undefined') {
                localStorage.removeItem(ERROR_QUEUE_KEY);
            }
        } catch {
            // Fail-silent: telemetry must never impact IDE stability
        }
    }
}

export const telemetryClient = new TelemetryClient();

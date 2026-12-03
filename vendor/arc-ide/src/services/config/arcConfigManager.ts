import { invoke } from '@tauri-apps/api/core';
import { parse as parseToml } from 'smol-toml';
import { ArcConfig, DEFAULT_ARC_CONFIG, cloneArcConfig } from './arcConfigTypes';
import { serializeArcConfigToToml } from './arcConfigTomlTemplate';
import {
    normalizeAutonomyMode,
    normalizeSttVariant,
    normalizeVoiceEngine,
    readLegacyLocalStorage,
    syncConfigToLocalStorage,
    syncKeyToLocalStorage,
} from './arcConfigStorageBridge';

type ConfigSubscriber = (config: ArcConfig) => void;

export interface ConfigSetOptions {
    /**
     * Optional debounce in milliseconds (e.g. for slider drags).
     * Defaults to 0 so toggles/selectors persist to ~/.arc/config.toml immediately.
     */
    debounceMs?: number;
}

class ArcConfigManager {
    private cachedConfig: ArcConfig = cloneArcConfig(DEFAULT_ARC_CONFIG);
    private configPath: string | null = null;
    private subscribers: Set<ConfigSubscriber> = new Set();
    private isInitialized = false;
    private initializePromise: Promise<ArcConfig> | null = null;
    private writeDebounceTimer: ReturnType<typeof setTimeout> | null = null;
    private writeChain: Promise<void> = Promise.resolve();
    private pendingUserOverrides: Map<string, any> = new Map();
    private lastWrittenTimestamp = 0;
    private lastFileVersion: string | null = null;
    private pollingFile = false;
    private visibilityHandler: (() => void) | null = null;
    private focusHandler: (() => void) | null = null;
    private unloadHandler: (() => void) | null = null;

    private isTauriRuntime(): boolean {
        return typeof window !== 'undefined' && Boolean((window as any).__TAURI_INTERNALS__);
    }

    /**
     * Resolves the canonical file path for ~/.arc/config.toml
     */
    public async resolveConfigPath(): Promise<string> {
        if (this.configPath) return this.configPath;

        let home =
            (typeof process !== 'undefined' && (process.env?.USERPROFILE || process.env?.HOME)) ||
            'C:/Users/jagadeesh';
        try {
            if (this.isTauriRuntime()) {
                const nativeHome = await invoke<string>('get_home_dir');
                if (nativeHome) home = nativeHome;
            }
        } catch {}

        this.configPath = `${home}/.arc/config.toml`.replace(/\\/g, '/');
        return this.configPath;
    }

    /**
     * Initializes configuration by reading ~/.arc/config.toml or creating it from legacy settings.
     * Preserves any user edits triggered before initialization finishes.
     */
    public async initialize(): Promise<ArcConfig> {
        if (this.isInitialized) return this.cachedConfig;
        if (!this.initializePromise) {
            this.initializePromise = this.loadInitialConfig().finally(() => {
                this.initializePromise = null;
            });
        }
        return this.initializePromise;
    }

    private async loadInitialConfig(): Promise<ArcConfig> {
        const path = await this.resolveConfigPath();
        let hadDiskFile = false;

        if (this.isTauriRuntime()) {
            this.lastFileVersion = await this.getFileVersion(path).catch(() => null);
            try {
                const raw = await invoke<string>('read_file', { path });
                if (raw && raw.trim().length > 0) {
                    const parsed = parseToml(raw) as any;
                    this.cachedConfig = this.deepMergeConfig(DEFAULT_ARC_CONFIG, parsed);
                    hadDiskFile = true;
                }
            } catch {
                // File does not exist yet; fall through to legacy bootstrap
            }
        }

        if (!hadDiskFile) {
            const legacy = readLegacyLocalStorage();
            this.cachedConfig = this.deepMergeConfig(DEFAULT_ARC_CONFIG, legacy);
        }

        // Re-apply any edits the user made while initialization was in flight
        let hasPendingOverrides = false;
        if (this.pendingUserOverrides.size > 0) {
            hasPendingOverrides = true;
            for (const [compoundKey, val] of this.pendingUserOverrides.entries()) {
                const [section, key] = compoundKey.split('.') as [keyof ArcConfig, string];
                const group = this.cachedConfig[section];
                if (group && typeof group === 'object') {
                    this.cachedConfig = {
                        ...this.cachedConfig,
                        [section]: { ...(group as any), [key]: val },
                    };
                }
            }
            this.pendingUserOverrides.clear();
        }

        syncConfigToLocalStorage(this.cachedConfig);
        this.isInitialized = true;
        this.notifyUpdated();

        if (this.isTauriRuntime() && (!hadDiskFile || hasPendingOverrides)) {
            await this.enqueueDiskWrite();
        }

        this.startFileWatcher(path);
        return this.cachedConfig;
    }

    public getConfig(): ArcConfig {
        return this.cachedConfig;
    }

    public getSection<K extends keyof ArcConfig>(section: K): ArcConfig[K] {
        return this.cachedConfig[section];
    }

    public hasInitialized(): boolean {
        return this.isInitialized;
    }

    /**
     * Update a single property:
     *  1. Updates in-memory cache + localStorage synchronously (0ms UI latency)
     *  2. Persists immediately to ~/.arc/config.toml (unless debounceMs > 0 is explicitly requested)
     */
    public set<K extends keyof ArcConfig, P extends keyof ArcConfig[K]>(
        section: K,
        key: P,
        value: ArcConfig[K][P],
        options?: ConfigSetOptions
    ): void {
        const currentSection = this.cachedConfig[section];
        if (!currentSection || typeof currentSection !== 'object') return;

        const nextSection = { ...(currentSection as any), [key]: value };
        this.cachedConfig = {
            ...this.cachedConfig,
            [section]: nextSection,
        };

        if (!this.isInitialized) {
            this.pendingUserOverrides.set(`${String(section)}.${String(key)}`, value);
        }

        syncKeyToLocalStorage(String(section), String(key), value);
        this.notifyUpdated();
        this.scheduleSave(options?.debounceMs ?? 0);
    }

    /**
     * Update an entire section or partial config
     */
    public update(partial: Partial<ArcConfig>, options?: ConfigSetOptions): void {
        this.cachedConfig = this.deepMergeConfig(this.cachedConfig, partial);

        if (!this.isInitialized) {
            for (const [section, group] of Object.entries(partial)) {
                if (group && typeof group === 'object' && !Array.isArray(group)) {
                    for (const [k, v] of Object.entries(group)) {
                        this.pendingUserOverrides.set(`${section}.${k}`, v);
                    }
                }
            }
        }

        syncConfigToLocalStorage(this.cachedConfig);
        this.notifyUpdated();
        this.scheduleSave(options?.debounceMs ?? 0);
    }

    /**
     * Awaits completion of any scheduled or in-flight ~/.arc/config.toml write.
     */
    public async flush(): Promise<void> {
        if (this.writeDebounceTimer) {
            clearTimeout(this.writeDebounceTimer);
            this.writeDebounceTimer = null;
            await this.enqueueDiskWrite();
            return;
        }
        await this.writeChain;
    }

    public subscribe(fn: ConfigSubscriber): () => void {
        this.subscribers.add(fn);
        return () => this.subscribers.delete(fn);
    }

    private enqueueDiskWrite(): Promise<void> {
        if (!this.isTauriRuntime()) return Promise.resolve();
        const snapshot = cloneArcConfig(this.cachedConfig);
        const toml = serializeArcConfigToToml(snapshot);

        this.writeChain = this.writeChain
            .catch(() => {})
            .then(async () => {
                const path = await this.resolveConfigPath();
                try {
                    this.lastWrittenTimestamp = Date.now();
                    await invoke('write_file', { path, content: toml });
                    this.lastWrittenTimestamp = Date.now();
                    this.lastFileVersion = await this.getFileVersion(path).catch(() => null);
                } catch (err) {
                    console.error('[ArcConfigManager] Failed to write config.toml:', err);
                }
            });

        return this.writeChain;
    }

    private scheduleSave(debounceMs: number): void {
        if (!this.isTauriRuntime()) return;
        if (this.writeDebounceTimer) {
            clearTimeout(this.writeDebounceTimer);
            this.writeDebounceTimer = null;
        }
        if (debounceMs <= 0) {
            void this.enqueueDiskWrite();
            return;
        }
        this.writeDebounceTimer = setTimeout(() => {
            this.writeDebounceTimer = null;
            void this.enqueueDiskWrite();
        }, debounceMs);
    }

    private notifyUpdated(): void {
        this.subscribers.forEach((fn) => {
            try {
                fn(this.cachedConfig);
            } catch (e) {
                console.error('[ArcConfigManager] Subscriber error:', e);
            }
        });
        if (typeof window !== 'undefined') {
            window.dispatchEvent(new CustomEvent('arc-config-updated', { detail: this.cachedConfig }));
        }
    }

    private async getFileVersion(path: string): Promise<string | null> {
        const metadata = await invoke<{ exists: boolean; modified_ms?: number; size_bytes?: number }>(
            'get_file_read_metadata',
            { path }
        );
        return metadata?.exists && typeof metadata.modified_ms === 'number'
            ? `${metadata.modified_ms}:${metadata.size_bytes ?? 0}`
            : null;
    }

    private async pollConfigFileOnce(path: string): Promise<void> {
        if (!this.isTauriRuntime()) return;
        if (this.pollingFile || Date.now() - this.lastWrittenTimestamp < 2000) return;
        if (typeof document !== 'undefined' && document.hidden) return;
        this.pollingFile = true;
        try {
            const version = await this.getFileVersion(path);
            if (!version || version === this.lastFileVersion) return;
            const raw = await invoke<string>('read_file', { path });
            if (!raw || raw.trim().length === 0) return;

            const parsed = parseToml(raw) as any;
            const newMerged = this.deepMergeConfig(DEFAULT_ARC_CONFIG, parsed);
            this.lastFileVersion = version;

            if (JSON.stringify(this.cachedConfig) !== JSON.stringify(newMerged)) {
                this.cachedConfig = newMerged;
                syncConfigToLocalStorage(this.cachedConfig);
                this.notifyUpdated();
            }
        } catch {} finally {
            this.pollingFile = false;
        }
    }

    private startFileWatcher(path: string): void {
        if (typeof window === 'undefined' || !this.isTauriRuntime()) return;

        if (!this.focusHandler) {
            this.focusHandler = () => {
                void this.pollConfigFileOnce(path);
            };
            window.addEventListener('focus', this.focusHandler);
        }

        if (typeof document !== 'undefined' && !this.visibilityHandler) {
            this.visibilityHandler = () => {
                if (!document.hidden) {
                    void this.pollConfigFileOnce(path);
                } else if (this.writeDebounceTimer) {
                    void this.flush();
                }
            };
            document.addEventListener('visibilitychange', this.visibilityHandler);
        }

        if (!this.unloadHandler) {
            this.unloadHandler = () => {
                if (this.writeDebounceTimer) {
                    void this.flush();
                }
            };
            window.addEventListener('beforeunload', this.unloadHandler);
        }
    }

    public dispose(): void {
        if (this.writeDebounceTimer) {
            clearTimeout(this.writeDebounceTimer);
            this.writeDebounceTimer = null;
        }
        if (this.focusHandler && typeof window !== 'undefined') {
            window.removeEventListener('focus', this.focusHandler);
            this.focusHandler = null;
        }
        if (this.visibilityHandler && typeof document !== 'undefined') {
            document.removeEventListener('visibilitychange', this.visibilityHandler);
            this.visibilityHandler = null;
        }
        if (this.unloadHandler && typeof window !== 'undefined') {
            window.removeEventListener('beforeunload', this.unloadHandler);
            this.unloadHandler = null;
        }
    }

    /**
     * Test-only helper to reset singleton state cleanly between simulated app restarts.
     */
    public __resetForTests(): void {
        this.dispose();
        this.cachedConfig = cloneArcConfig(DEFAULT_ARC_CONFIG);
        this.configPath = null;
        this.isInitialized = false;
        this.initializePromise = null;
        this.pendingUserOverrides.clear();
        this.writeChain = Promise.resolve();
        this.lastWrittenTimestamp = 0;
        this.lastFileVersion = null;
        this.pollingFile = false;
    }

    private deepMergeConfig(base: ArcConfig, overrides: any): ArcConfig {
        const result = cloneArcConfig(base);
        if (!overrides || typeof overrides !== 'object') return result;

        for (const key of Object.keys(result) as Array<keyof ArcConfig>) {
            const overrideVal = overrides[key];
            if (overrideVal === undefined) continue;
            const baseVal = result[key];
            if (typeof baseVal === 'object' && !Array.isArray(baseVal) && baseVal !== null) {
                (result as any)[key] = { ...baseVal, ...overrideVal };
            } else {
                (result as any)[key] = overrideVal;
            }
        }

        // Normalize legacy values cleanly without losing user intent
        if (result.agent) {
            result.agent.autonomy_mode = normalizeAutonomyMode(result.agent.autonomy_mode);
            if ((result.agent.voice_stt_provider as any) === 'deepgram') {
                result.agent.voice_stt_provider = 'cloud';
            }
        }
        if (result.voice) {
            result.voice.stt_variant = normalizeSttVariant(result.voice.stt_variant);
            if (!overrides?.voice?.stt_engine && overrides?.voice?.engine_mode) {
                result.voice.stt_engine = normalizeVoiceEngine(overrides.voice.engine_mode);
            } else {
                result.voice.stt_engine = normalizeVoiceEngine(result.voice.stt_engine);
            }
            if (!overrides?.voice?.tts_engine && overrides?.voice?.engine_mode) {
                result.voice.tts_engine = normalizeVoiceEngine(overrides.voice.engine_mode);
            } else {
                result.voice.tts_engine = normalizeVoiceEngine(result.voice.tts_engine);
            }
        }
        if (result.appearance) {
            result.appearance.bg_style = result.appearance.bg_style === 'solid' ? 'solid' : 'gradient';
        }
        return result;
    }
}

export const arcConfigManager = new ArcConfigManager();

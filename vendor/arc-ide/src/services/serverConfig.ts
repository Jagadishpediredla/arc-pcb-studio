/**
 * serverConfig.ts
 * Sovereign Single Source of Truth for Arc IDE and Cloud Engine Server Endpoints.
 * Eliminates all hardcoded domains, IPs, and port numbers across the entire application.
 */

import { getCompatStorage, setCompatStorage } from '../utils/arcStorage';

export type EngineMode = 'local' | 'cloud';

export interface ServerConfigState {
  mode: EngineMode;
  localUrl: string;
  cloudUrl: string;
  activeUrl: string;
}

// Default port fallback if not specified in environment
const DEFAULT_PORT = 8080;

/**
 * Resolves default local server URL from environment or system port.
 */
function resolveDefaultLocalUrl(): string {
  if (typeof import.meta !== 'undefined' && (import.meta as any).env) {
    const envUrl = (import.meta as any).env.VITE_ADK_LOCAL_URL || (import.meta as any).env.VITE_ADK_API_URL;
    if (envUrl && typeof envUrl === 'string' && envUrl.trim()) {
      return envUrl.trim().replace(/\/+$/, '');
    }
    const envPort = (import.meta as any).env.VITE_ADK_SERVER_PORT;
    if (envPort) {
      return `http://127.0.0.1:${envPort}`;
    }
  }
  return `http://127.0.0.1:${DEFAULT_PORT}`;
}

/**
 * Resolves default cloud server URL from environment or fallback candidate.
 */
function resolveDefaultCloudUrl(): string {
  if (typeof import.meta !== 'undefined' && (import.meta as any).env) {
    const envUrl = (import.meta as any).env.VITE_ADK_CLOUD_URL || (import.meta as any).env.VITE_ADK_API_URL;
    if (envUrl && typeof envUrl === 'string' && envUrl.trim()) {
      return envUrl.trim().replace(/\/+$/, '');
    }
  }
  return '';
}

class ServerConfigManager {
  private listeners: Set<(state: ServerConfigState) => void> = new Set();
  private cachedLocalUrl: string | null = null;
  private cachedCloudUrl: string | null = null;
  private cachedMode: EngineMode | null = null;

  constructor() {
    if (typeof window !== 'undefined') {
      window.addEventListener('storage', (e) => {
        if (e.key === 'arc-adk-engine-mode' || e.key === 'arc-adk-local-url' || e.key === 'arc-adk-cloud-url') {
          this.invalidateCache();
          this.notify();
        }
      });
    }
  }

  private invalidateCache(): void {
    this.cachedLocalUrl = null;
    this.cachedCloudUrl = null;
    this.cachedMode = null;
  }

  public getEngineMode(): EngineMode {
    if (this.cachedMode) return this.cachedMode;

    const stored = getCompatStorage('adkEngineMode');
    if (stored === 'local' || stored === 'cloud') {
      this.cachedMode = stored;
      return stored;
    }

    if (typeof import.meta !== 'undefined' && (import.meta as any).env) {
      const envMode = ((import.meta as any).env.VITE_ADK_ENGINE_MODE || '').toLowerCase().trim();
      if (envMode === 'local' || envMode === 'cloud') {
        this.cachedMode = envMode;
        return envMode;
      }
    }

    this.cachedMode = 'local';
    return 'local';
  }

  public setEngineMode(mode: EngineMode): void {
    this.cachedMode = mode;
    setCompatStorage('adkEngineMode', mode);
    this.notify();
  }

  public getLocalUrl(): string {
    if (this.cachedLocalUrl) return this.cachedLocalUrl;

    const stored = getCompatStorage('adkLocalUrl');
    if (stored && stored.trim()) {
      const cleaned = stored.trim().replace(/\/+$/, '');
      this.cachedLocalUrl = cleaned;
      return cleaned;
    }

    const defaultUrl = resolveDefaultLocalUrl();
    this.cachedLocalUrl = defaultUrl;
    return defaultUrl;
  }

  public setLocalUrl(url: string): void {
    const cleaned = (url || '').trim().replace(/\/+$/, '');
    this.cachedLocalUrl = cleaned || null;
    if (cleaned) {
      setCompatStorage('adkLocalUrl', cleaned);
    }
    this.notify();
  }

  public getCloudUrl(): string {
    if (this.cachedCloudUrl) return this.cachedCloudUrl;

    const stored = getCompatStorage('adkCloudUrl');
    if (stored && stored.trim() && !stored.includes('366027813981') && !stored.includes('gamerz-ai-engine')) {
      const cleaned = stored.trim().replace(/\/+$/, '');
      this.cachedCloudUrl = cleaned;
      return cleaned;
    }

    const defaultUrl = resolveDefaultCloudUrl();
    this.cachedCloudUrl = defaultUrl;
    return defaultUrl;
  }

  public setCloudUrl(url: string): void {
    const cleaned = (url || '').trim().replace(/\/+$/, '');
    this.cachedCloudUrl = cleaned || null;
    if (cleaned) {
      setCompatStorage('adkCloudUrl', cleaned);
    }
    this.notify();
  }

  /**
   * The authoritative high-level location for all HTTP, REST, SSE, and WebSocket requests.
   */
  public getActiveBaseUrl(): string {
    // 1. If explicit environment override is present, prioritize it
    if (typeof import.meta !== 'undefined' && (import.meta as any).env) {
      const envOverride = (import.meta as any).env.VITE_ADK_API_URL;
      if (envOverride && typeof envOverride === 'string' && envOverride.trim()) {
        const customLocal = getCompatStorage('adkLocalUrl');
        const customCloud = getCompatStorage('adkCloudUrl');
        // If user explicitly configured local or cloud in settings, let engine mode choose
        if (!customLocal && !customCloud) {
          return envOverride.trim().replace(/\/+$/, '');
        }
      }
    }

    // 2. Resolve based on current engine mode
    const mode = this.getEngineMode();
    if (mode === 'cloud') {
      return this.getCloudUrl();
    }
    return this.getLocalUrl();
  }

  public isCloudBackend(): boolean {
    const active = this.getActiveBaseUrl().toLowerCase();
    return !active.includes('localhost') && !active.includes('127.0.0.1') && !active.includes('0.0.0.0');
  }

  public getMemxFactoryUrl(): string {
    if (typeof import.meta !== 'undefined' && (import.meta as any).env) {
      const envUrl = (import.meta as any).env.VITE_MEMX_FACTORY_URL;
      if (envUrl && typeof envUrl === 'string' && envUrl.trim()) {
        return envUrl.trim().replace(/\/+$/, '');
      }
    }
    if (typeof localStorage !== 'undefined') {
      const stored = localStorage.getItem('arc-memx-factory-url');
      if (stored && stored.trim()) return stored.trim().replace(/\/+$/, '');
    }
    return this.getLocalUrl().replace(/:\d+$/, ':8000');
  }

  public getState(): ServerConfigState {
    return {
      mode: this.getEngineMode(),
      localUrl: this.getLocalUrl(),
      cloudUrl: this.getCloudUrl(),
      activeUrl: this.getActiveBaseUrl()
    };
  }

  public subscribe(listener: (state: ServerConfigState) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private notify(): void {
    const state = this.getState();
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('arc-server-config-changed', { detail: state }));
    }
    this.listeners.forEach((listener) => {
      try {
        listener(state);
      } catch (err) {
        console.error('[ServerConfig] Listener error:', err);
      }
    });
  }
}

export const serverConfig = new ServerConfigManager();
export default serverConfig;

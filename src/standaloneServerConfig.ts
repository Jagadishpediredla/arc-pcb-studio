/**
 * standaloneServerConfig.ts — Live Cloud Run Endpoint Configuration for ARC PCB Studio
 * Routes ALL inference & cloud services exclusively to the live Cloud Run `adk-engine`
 * (zero dependency on any local Go server).
 */

export type EngineMode = 'cloud' | 'local';

export interface ServerConfigState {
  mode: EngineMode;
  localUrl: string;
  cloudUrl: string;
  activeUrl: string;
}

export const LIVE_CLOUD_RUN_URL = 'https://adk-engine-7151200331.us-central1.run.app';

function resolveDefaultCloudUrl(): string {
  if (typeof import.meta !== 'undefined' && (import.meta as any).env) {
    const envUrl =
      (import.meta as any).env.VITE_ADK_CLOUD_URL ||
      (import.meta as any).env.VITE_ADK_API_URL;
    if (envUrl && typeof envUrl === 'string' && envUrl.trim()) {
      return envUrl.trim().replace(/\/+$/, '');
    }
  }
  return LIVE_CLOUD_RUN_URL;
}

class StandaloneServerConfigManager {
  private listeners: Set<(state: ServerConfigState) => void> = new Set();
  private customCloudUrl: string | null = null;

  public getEngineMode(): EngineMode {
    return 'cloud';
  }

  public setEngineMode(_mode: EngineMode): void {
    this.notify();
  }

  public isCloudBackend(): boolean {
    return true;
  }

  public isLocalBackend(): boolean {
    return false;
  }

  public getLocalUrl(): string {
    return this.getCloudUrl();
  }

  public setLocalUrl(_url: string): void {
    this.notify();
  }

  public getCloudUrl(): string {
    return this.customCloudUrl || resolveDefaultCloudUrl();
  }

  public setCloudUrl(url: string): void {
    const clean = (url || '').trim().replace(/\/+$/, '');
    this.customCloudUrl = clean || null;
    this.notify();
  }

  public getActiveBaseUrl(): string {
    return this.getCloudUrl();
  }

  public getState(): ServerConfigState {
    const cloudUrl = this.getCloudUrl();
    return {
      mode: 'cloud',
      localUrl: cloudUrl,
      cloudUrl,
      activeUrl: cloudUrl,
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
    this.listeners.forEach((cb) => cb(state));
  }
}

export const serverConfig = new StandaloneServerConfigManager();
export default serverConfig;

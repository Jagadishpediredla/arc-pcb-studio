/**
 * serverConfig.ts — Standalone Cloud-First Configuration for ARC PCB Studio
 * Always routes Pico Agent & inference to ARC Cloud Run (no local server required).
 */

export type EngineMode = 'cloud' | 'local';

export interface ServerConfigState {
  mode: EngineMode;
  localUrl: string;
  cloudUrl: string;
  activeUrl: string;
}

const DEFAULT_CLOUD_RUN_URL = 'https://arc-cloud-engine-374358870768.asia-south1.run.app';

function resolveDefaultCloudUrl(): string {
  if (typeof import.meta !== 'undefined' && (import.meta as any).env) {
    const envUrl = (import.meta as any).env.VITE_ADK_CLOUD_URL || (import.meta as any).env.VITE_ADK_API_URL;
    if (envUrl && typeof envUrl === 'string' && envUrl.trim()) {
      return envUrl.trim().replace(/\/+$/, '');
    }
  }
  return DEFAULT_CLOUD_RUN_URL;
}

class ServerConfigManager {
  private listeners: Set<(state: ServerConfigState) => void> = new Set();

  public getEngineMode(): EngineMode {
    return 'cloud';
  }

  public setEngineMode(_mode: EngineMode): void {
    this.notify();
  }

  public getLocalUrl(): string {
    return this.getCloudUrl();
  }

  public setLocalUrl(_url: string): void {
    this.notify();
  }

  public getCloudUrl(): string {
    return resolveDefaultCloudUrl();
  }

  public setCloudUrl(_url: string): void {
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

export const serverConfig = new ServerConfigManager();

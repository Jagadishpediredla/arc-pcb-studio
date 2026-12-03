/**
 * Metadata Service - Manage per-file configuration state.
 *
 * Canonical storage:
 *   ~/.arc/metadata/file_metrics.json
 */

import { invoke } from '@tauri-apps/api/core';

export interface CompilationStats {
    flashUsed: number;
    flashMax: number;
    ramUsed: number;
    ramMax: number;
    timestamp: number;
    isEstimated?: boolean;
}

export interface FileMetadata {
    board?: string;
    port?: string;
    lastModified?: number;
    customFlags?: string[];
    headers?: string[];
    lastCompilationStats?: CompilationStats;
}

export interface MetadataStore {
    files: Record<string, FileMetadata>;
    version: number;
}

const METADATA_RELATIVE_PATH = ['metadata', 'file_metrics.json'];

class MetadataServiceClass {
    private cache: MetadataStore | null = null;
    private initPromise: Promise<void> | null = null;
    private metadataPathPromise: Promise<string> | null = null;

    async initialize() {
        if (this.initPromise) return this.initPromise;
        this.initPromise = this.load();
        return this.initPromise;
    }

    private async load(): Promise<void> {
        try {
            const path = await this.getMetadataPath();
            const exists = await invoke<boolean>('file_exists', { path });

            if (exists) {
                const content = await invoke<string>('read_file', { path });
                this.cache = JSON.parse(content);
            } else {
                this.cache = { files: {}, version: 1 };
            }
        } catch (e) {
            console.error('[MetadataService] Load invalid, resetting:', e);
            this.cache = { files: {}, version: 1 };
        }
    }

    private async save(): Promise<void> {
        if (!this.cache) return;
        try {
            const path = await this.getMetadataPath();
            await invoke('write_file', { path, content: JSON.stringify(this.cache, null, 2) });
        } catch (e) {
            console.error('[MetadataService] Save failed:', e);
        }
    }

    private async getMetadataPath(): Promise<string> {
        if (!this.metadataPathPromise) {
            this.metadataPathPromise = this.resolveMetadataPath();
        }
        return this.metadataPathPromise;
    }

    private async resolveMetadataPath(): Promise<string> {
        const sketchbookPath = await invoke<string>('get_sketchbook_path');
        const normalized = sketchbookPath.replace(/\\/g, '/');
        const arcRoot = normalized.endsWith('/projects') ? normalized.slice(0, -'/projects'.length) : normalized;
        return invoke<string>('join_paths', { segments: [arcRoot, ...METADATA_RELATIVE_PATH] });
    }

    async getForFile(filePath: string): Promise<FileMetadata | undefined> {
        if (!this.cache) await this.initialize();
        return this.cache?.files[filePath];
    }

    async setForFile(filePath: string, data: Partial<FileMetadata>): Promise<void> {
        if (!this.cache) await this.initialize();
        if (!this.cache) return;

        const current = this.cache.files[filePath] || {};
        this.cache.files[filePath] = { ...current, ...data, lastModified: Date.now() };
        await this.save();
    }

    async clearForFile(filePath: string): Promise<void> {
        if (!this.cache) await this.initialize();
        if (this.cache?.files[filePath]) {
            delete this.cache.files[filePath];
            await this.save();
        }
    }
}

export const MetadataService = new MetadataServiceClass();

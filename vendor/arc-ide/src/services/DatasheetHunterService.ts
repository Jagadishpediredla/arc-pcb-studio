/**
 * Datasheet Hunter Service - Manage component datasheets
 * 
 * Storage: ~/.arc/datasheets/ (global, cross-project)
 * - manifest.json - Saved datasheet metadata
 * - pdfs/ - Downloaded PDF files (future)
 */

import { invoke } from '@tauri-apps/api/core';

export interface DatasheetItem {
    id: string;
    name: string;
    manufacturer: string;
    category: string;
    description: string;
    savedAt: number;
    thumbnail?: string;
    extension?: string;
}

export interface DatasheetManifest {
    version: number;
    datasheets: DatasheetItem[];
    lastUpdated: number;
}

const DATASHEET_DIR_PARTS = ['datasheets'];
const PDF_DIR = 'pdfs';
const MANIFEST_FILE = 'manifest.json';

class DatasheetHunterServiceClass {
    private cache: DatasheetManifest | null = null;
    private globalArcPath: string | null = null;

    getCachedDatasheets(): DatasheetItem[] {
        return this.cache ? [...this.cache.datasheets] : [];
    }

    /**
     * Get the global .arc folder path: ~/.arc/
     */
    async getGlobalArcPath(): Promise<string> {
        if (this.globalArcPath) return this.globalArcPath;

        const home = await invoke<string>('get_home_dir');
        this.globalArcPath = `${home}/.arc`;
        
        // Ensure directory exists
        const exists = await invoke<boolean>('file_exists', { path: this.globalArcPath });
        if (!exists) {
            await invoke('create_directory', { path: this.globalArcPath });
        }

        return this.globalArcPath;
    }

    /**
     * Get the datasheets directory: ~/.arc/datasheets/
     */
    async getDatasheetDir(): Promise<string> {
        const arcPath = await this.getGlobalArcPath();
        const datasheetPath = DATASHEET_DIR_PARTS.reduce(
            (acc, part) => `${acc}/${part}`,
            arcPath
        );

        // Ensure directory exists
        const exists = await invoke<boolean>('file_exists', { path: datasheetPath });
        if (!exists) {
            await invoke('create_directory', { path: datasheetPath });
        }

        return datasheetPath;
    }

    /**
     * Get the pdfs directory: ~/.arc/datasheets/pdfs/
     */
    async getPdfDir(): Promise<string> {
        const dsDir = await this.getDatasheetDir();
        const pdfDir = `${dsDir}/${PDF_DIR}`;

        const exists = await invoke<boolean>('file_exists', { path: pdfDir });
        if (!exists) {
            await invoke('create_directory', { path: pdfDir });
        }

        return pdfDir;
    }

    /**
     * Get manifest file path: ~/.arc/datasheets/manifest.json
     */
    async getManifestPath(): Promise<string> {
        const dir = await this.getDatasheetDir();
        return `${dir}/${MANIFEST_FILE}`;
    }

    /**
     * Get local file path for an ID and extension
     */
    async getFilePath(id: string, extension: string = 'pdf'): Promise<string> {
        const dir = await this.getPdfDir();
        const path = `${dir}/${id}.${extension}`;
        // Normalize for Windows (critical for reveal_in_explorer and path detection)
        return path.replace(/\//g, '\\');
    }

    /**
     * @deprecated Use getFilePath
     */
    /**
     * Check if a file exists locally for an ID and extension
     */
    async fileExists(id: string, extension: string = 'pdf'): Promise<boolean> {
        try {
            const path = await this.getFilePath(id, extension);
            return await invoke<boolean>('file_exists', { path });
        } catch {
            return false;
        }
    }

    async getPdfPath(id: string): Promise<string> {
        return this.getFilePath(id, 'pdf');
    }

    /**
     * Save binary data to the vault with correct extension
     */
    async saveFile(id: string, data: Uint8Array, extension: string = 'pdf'): Promise<boolean> {
        try {
            const path = await this.getFilePath(id, extension);
            // Tauri binary write
            await invoke('write_file_binary', { path, data: Array.from(data) });
            return true;
        } catch (error) {
            console.error('[DatasheetHunter] Failed to save file:', error);
            return false;
        }
    }

    /**
     * @deprecated Use saveFile
     */
    async savePdf(id: string, data: Uint8Array): Promise<boolean> {
        return this.saveFile(id, data, 'pdf');
    }

    /**
     * Load saved datasheets from manifest and sync with filesystem.
     * Returns from in-memory cache when available to avoid redundant IPC disk reads.
     * Pass forceRefresh=true to bypass the cache (e.g., after app resume or vault mutation).
     */
    async loadDatasheets(forceRefresh = false): Promise<DatasheetItem[]> {
        // ── Cache-first: avoid redundant read_file IPC calls ──────────────────
        // this.cache is populated on every successful load and every saveDatasheets().
        if (!forceRefresh && this.cache !== null) {
            return this.cache.datasheets;
        }

        try {
            // 1. Get all files physically present in the pdfs/ directory
            const pdfDir = await this.getPdfDir();
            const filesOnDisk = await invoke<string[]>('list_files', { path: pdfDir });

            // 2. Load manifest.json
            const manifestPath = await this.getManifestPath();
            const exists = await invoke<boolean>('file_exists', { path: manifestPath });
            let manifestItems: DatasheetItem[] = [];
            let manifestVersion = 1;

            if (exists) {
                const content = await invoke<string>('read_file', { path: manifestPath });
                try {
                    const manifest: DatasheetManifest = JSON.parse(content);
                    manifestItems = manifest.datasheets || [];
                    manifestVersion = manifest.version || 1;
                } catch (e) {
                    console.warn('[DatasheetHunter] Failed to parse manifest.json, starting fresh', e);
                }
            }

            // 3. Correlate files on disk with manifest metadata
            const manifestMap = new Map<string, DatasheetItem>();
            manifestItems.forEach(item => {
                const expectedFilename = `${item.id}.${item.extension || (item.id.startsWith('img_') ? 'png' : 'pdf')}`.toLowerCase();
                manifestMap.set(expectedFilename, item);
            });

            const currentDatasheets: DatasheetItem[] = [];
            let manifestChanged = false;

            for (const filename of filesOnDisk) {
                const lowerFilename = filename.toLowerCase();
                const existingItem = manifestMap.get(lowerFilename);

                if (existingItem) {
                    currentDatasheets.push(existingItem);
                } else {
                    // File is on disk but not in manifest -> Dynamically register/import it!
                    const lastDot = filename.lastIndexOf('.');
                    const id = lastDot > 0 ? filename.substring(0, lastDot) : filename;
                    const ext = lastDot > 0 ? filename.substring(lastDot + 1) : '';

                    const importedItem: DatasheetItem = {
                        id: id,
                        name: id.replace(/[-_]/g, ' '),
                        manufacturer: 'Local Import',
                        category: ['png', 'jpg', 'jpeg'].includes(ext.toLowerCase()) ? 'Image' : 'Document',
                        description: 'File detected in Data Vault folder.',
                        savedAt: Date.now(),
                        extension: ext
                    };
                    currentDatasheets.push(importedItem);
                    manifestChanged = true;
                }
            }

            // Also check if any manifest entries don't exist on disk anymore
            const filesOnDiskSet = new Set(filesOnDisk.map(f => f.toLowerCase()));
            for (const item of manifestItems) {
                const expectedFilename = `${item.id}.${item.extension || (item.id.startsWith('img_') ? 'png' : 'pdf')}`.toLowerCase();
                if (!filesOnDiskSet.has(expectedFilename)) {
                    manifestChanged = true;
                    console.log(`[DatasheetHunter] File not on disk, pruning from manifest: ${item.name}`);
                }
            }

            // 4. Save manifest back to disk if anything changed
            if (manifestChanged) {
                await this.saveDatasheets(currentDatasheets);
            } else {
                // Otherwise, just populate the cache
                this.cache = {
                    version: manifestVersion,
                    datasheets: currentDatasheets,
                    lastUpdated: Date.now(),
                };
            }

            return currentDatasheets;
        } catch (error) {
            console.warn('[DatasheetHunter] Failed to load/sync datasheets:', error);
            return [];
        }
    }


    /**
     * Save datasheet list to manifest
     */
    async saveDatasheets(datasheets: DatasheetItem[]): Promise<boolean> {
        try {
            const manifestPath = await this.getManifestPath();
            const manifest: DatasheetManifest = {
                version: 1,
                datasheets,
                lastUpdated: Date.now(),
            };

            await invoke('write_file', {
                path: manifestPath,
                content: JSON.stringify(manifest, null, 2),
            });

            this.cache = manifest;

            // Global Sync: Notify all UI components that the vault has changed
            if (typeof window !== 'undefined') {
                window.dispatchEvent(new CustomEvent('arc-datasheets-updated', { 
                    detail: { datasheets, timestamp: manifest.lastUpdated } 
                }));
            }
            return true;
        } catch (error) {
            console.error('[DatasheetHunter] Failed to save datasheets:', error);
            return false;
        }
    }

    /**
     * Add a datasheet to saved list
     */
    async addDatasheet(datasheet: DatasheetItem): Promise<boolean> {
        const current = await this.loadDatasheets();
        
        // Check if already saved
        if (current.some(d => d.id === datasheet.id)) {
            return true; // Already there, no error
        }

        current.unshift(datasheet); // Add to top
        return await this.saveDatasheets(current);
    }

    /**
     * Remove a datasheet from saved list
     */
    async removeDatasheet(datasheetId: string): Promise<boolean> {
        const current = await this.loadDatasheets();
        const item = current.find(d => d.id === datasheetId);
        const filtered = current.filter(d => d.id !== datasheetId);
        
        // Also try to delete the file
        try {
            if (item) {
                const filePath = await this.getFilePath(datasheetId, item.extension || 'pdf');
                await invoke('delete_file', { path: filePath });
            }
        } catch {}

        return await this.saveDatasheets(filtered);
    }

    /**
     * Check if a datasheet is saved
     */
    async isDatasheetSaved(datasheetId: string): Promise<boolean> {
        const current = await this.loadDatasheets();
        return current.some(d => d.id === datasheetId);
    }
}

export const datasheetHunter = new DatasheetHunterServiceClass();

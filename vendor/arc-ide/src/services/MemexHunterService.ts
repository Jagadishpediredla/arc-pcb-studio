/**
 * Memex Hunter Service - Discover and manage knowledge capsules
 * 
 * Storage: ~/.arc/memex/
 * Subfolders: yt/, datasheets/, capsules/
 */

import { invoke } from '@tauri-apps/api/core';
import { localADK } from './local_adk';

export interface MemexItem {
    id: string;
    name: string;
    path: string;
    type: 'youtube' | 'pdf' | 'markdown' | 'other';
    savedAt: number;
    subfolder: string;
}

class MemexHunterServiceClass {
    private cache: MemexItem[] = [];
    private memexDir: string | null = null;
    private refreshInterval: ReturnType<typeof setInterval> | null = null;
    private readonly handleWindowFocus = () => {
        void this.discoverMemories();
    };
    private readonly handleNativeFileChange = (e: Event) => {
        const paths = (e as CustomEvent)?.detail?.paths as string[] | undefined;
        if (paths?.some(p => p.toLowerCase().includes('.memx') || p.toLowerCase().includes('memex'))) {
            void this.discoverMemories();
        }
    };

    constructor() {
        if (typeof window !== 'undefined') {
            window.addEventListener('focus', this.handleWindowFocus);
            window.addEventListener('native-file-change', this.handleNativeFileChange);
            // Adaptive background vault refresh (5 min fallback)
            this.refreshInterval = setInterval(() => {
                if (typeof document !== 'undefined' && document.hidden) return;
                void this.discoverMemories();
            }, 300000);
        }
    }

    public dispose(): void {
        if (typeof window !== 'undefined') {
            window.removeEventListener('focus', this.handleWindowFocus);
            window.removeEventListener('native-file-change', this.handleNativeFileChange);
        }
        if (this.refreshInterval !== null) {
            clearInterval(this.refreshInterval);
            this.refreshInterval = null;
        }
    }

    async getMemexDir(): Promise<string> {
        if (this.memexDir) return this.memexDir;
        let home = (typeof process !== 'undefined' && (process.env?.USERPROFILE || process.env?.HOME)) || '.';
        try {
            if (typeof window !== 'undefined' && Boolean((window as any).__TAURI_INTERNALS__)) {
                home = await invoke<string>('get_home_dir');
            }
        } catch {}
        this.memexDir = `${home}/.arc/memex`.replace(/\\/g, '/');

        // Ensure directory exists
        try {
            if (!(await localADK.fileExists(this.memexDir))) {
                const arcPath = `${home}/.arc`.replace(/\\/g, '/');
                if (!(await localADK.fileExists(arcPath))) {
                    await localADK.createFile(arcPath, 'folder');
                }
                await localADK.createFile(this.memexDir, 'folder');
            }
        } catch {}

        return this.memexDir;
    }

    /**
     * Discover all .memx files recursively in the vault
     */
    async discoverMemories(): Promise<MemexItem[]> {
        if (typeof window === 'undefined' || !(window as any).__TAURI_INTERNALS__) {
            return [];
        }
        try {
            const root = await this.getMemexDir();
            const items: MemexItem[] = [];
            
            // Subfolders to scan
            const subfolders = ['yt', 'datasheets', 'capsules'];
            
            for (const sub of subfolders) {
                const subPath = `${root}/${sub}`;
                if (!(await localADK.fileExists(subPath))) continue;

                // List files in subfolder
                const files = await invoke<any[]>('list_directory', { path: subPath });
                
                for (const file of files) {
                    if (file.name.endsWith('.memx')) {
                        const fullPath = `${subPath}/${file.name}`;
                        
                        // Determine type based on subfolder
                        let type: MemexItem['type'] = 'other';
                        if (sub === 'yt') type = 'youtube';
                        else if (sub === 'datasheets') type = 'pdf';
                        
                        items.push({
                            id: file.name,
                            name: file.name.replace('.memx', ''),
                            path: fullPath,
                            type,
                            savedAt: file.modifiedAt || Date.now(),
                            subfolder: sub
                        });
                    }
                }
            }

            // Simple deep comparison to avoid redundant state updates
            const prevIds = this.cache.map(i => `${i.path}:${i.savedAt}`).join('|');
            const nextIds = items.map(i => `${i.path}:${i.savedAt}`).join('|');
            
            if (prevIds !== nextIds) {
                this.cache = items;
                this.notifyUpdate();
            }
            
            return items;
        } catch (error) {
            console.error('[MemexHunter] Discovery failed:', error);
            return [];
        }
    }

    private notifyUpdate() {
        if (typeof window !== 'undefined') {
            window.dispatchEvent(new CustomEvent('arc-memex-updated', { 
                detail: { memories: this.cache, timestamp: Date.now() } 
            }));
        }
    }

    getCachedMemories(): MemexItem[] {
        return this.cache;
    }

    async removeMemory(memory: MemexItem): Promise<boolean> {
        try {
            await invoke('delete_file', { path: memory.path });
            await this.discoverMemories();
            return true;
        } catch (error) {
            console.error('[MemexHunter] Failed to remove memory:', error);
            return false;
        }
    }
}

export const memexHunter = new MemexHunterServiceClass();

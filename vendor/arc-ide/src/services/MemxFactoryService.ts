import { invoke } from '@tauri-apps/api/core';
import { localADK } from './local_adk';
import { healthService } from './healthService';
import { serverConfig } from './serverConfig';
import { fetchWithTimeout } from '../utils/lifecycleDisposable';

/**
 * MemxFactoryService - Industrial Knowledge Ingestion
 * 
 * Orchestrates the stateless generation of .memx capsules from the Python Specialist
 * and persists them to the local Artha memex vault (~/.arc/memex/capsules).
 */

export interface MemxFactoryRequest {
    url?: string;
    content?: string;
    type?: 'youtube' | 'pdf' | 'markdown' | 'auto';
    metadata?: Record<string, any>;
    embedding_profile?: string;
}

export class MemxFactoryService {
    private get apiBase(): string {
        return `${serverConfig.getMemxFactoryUrl()}/api/v1/factory/memx`;
    }

    /**
     * Call the stateless factory to generate a capsule and save it locally.
     */
    async generateAndSave(req: MemxFactoryRequest, subfolder: string = 'capsules', onProgress?: (status: string) => void): Promise<string> {
        console.log('[MemxFactory] Requesting capsule generation...', req.url || 'Source content');
        
        // 0. Connectivity Check via Unified Health Service
        await healthService.assertRagReady();

        if (onProgress) onProgress('Waiting for factory connection...');

        try {
            const response = await fetchWithTimeout(this.apiBase, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify({
                    ...req,
                    type: req.type || 'auto'
                })
            }, 90000);

            if (!response.ok) {
                const errorDetail = await response.text();
                throw new Error(`Python Factory Error (${response.status}): ${errorDetail}`);
            }

            if (onProgress) onProgress('Factory processing complete. Downloading capsule...');

            const blob = await response.blob();
            if (onProgress) onProgress(`Received ${Math.round(blob.size / 1024)} KB capsule. Securing to vault...`);
            const buffer = await blob.arrayBuffer();

            // 1. Resolve local industrial paths
            const homeDir = await invoke<string>('get_home_dir');
            const capsulesDir = `${homeDir}/.arc/memex/${subfolder}`.replace(/\\/g, '/');

            // 2. Ensure vault structure exists (recursive)
            if (!(await localADK.fileExists(capsulesDir))) {
                // Ensure parent .arc/memex exists
                const memexRoot = `${homeDir}/.arc/memex`.replace(/\\/g, '/');
                if (!(await localADK.fileExists(memexRoot))) {
                    await localADK.createFile(memexRoot, 'folder');
                }
                await localADK.createFile(capsulesDir, 'folder');
            }

            // 3. Determine filename from server response or metadata
            const disposition = response.headers.get('Content-Disposition');
            let filename = "knowledge_capsule.memx";
            
            if (disposition && disposition.includes('filename=')) {
                filename = disposition.split('filename=')[1].trim().replace(/"/g, '');
            } else if (req.metadata?.title) {
                // Sanitize title for filename
                const sanitized = req.metadata.title.replace(/[^a-z0-9]/gi, '_').toLowerCase();
                filename = `${sanitized}.memx`;
            }

            if ((subfolder === 'yt' || req.type === 'youtube') && !filename.startsWith('yt_')) {
                filename = `yt_${filename}`;
            }

            const savePath = `${capsulesDir}/${filename}`;

            // 4. Atomic Write to local vault
            const success = await localADK.writeBinaryFile(savePath, buffer);
            if (!success) {
                throw new Error(`Failed to write capsule to local storage: ${savePath}`);
            }

            // Extract companion markdown sidecar for immediate UI rendering
            try {
                const text = new TextDecoder().decode(buffer);
                const parsed = JSON.parse(text);
                if (parsed?.document?.markdown) {
                    const mdPath = savePath.replace(/\.memx$/i, '.md');
                    await localADK.saveFile(mdPath, parsed.document.markdown);
                }
            } catch {
                // Ignore if binary or non-JSON
            }

            console.log('[MemxFactory] Industrial Capsule Secured:', savePath);
            
            // Dispatch event for UI updates (Data Core view)
            window.dispatchEvent(new CustomEvent('memex-vault-updated', { 
                detail: { path: savePath, filename } 
            }));

            return savePath;
        } catch (error) {
            console.error('[MemxFactory] Critical failure in ingestion pipeline:', error);
            throw error;
        }
    }

    /**
     * Convenience method for YouTube ingestion
     */
    async ingestYouTube(url: string, title?: string, onProgress?: (status: string) => void): Promise<string> {
        return this.generateAndSave({
            url,
            type: 'youtube',
            embedding_profile: 'local', // Use Nomic for text-heavy content
            metadata: {
                title,
                source_url: url,
                ingested_at: new Date().toISOString()
            }
        }, 'yt', onProgress);
    }

    /**
     * Convenience method for Datasheet ingestion
     */
    async ingestDatasheet(url: string, title: string, onProgress?: (status: string) => void): Promise<string> {
        return this.generateAndSave({
            url,
            type: 'pdf',
            metadata: {
                title,
                source_url: url,
                ingested_at: new Date().toISOString()
            }
        }, 'datasheets', onProgress);
    }

    /**
     * Query a .memx capsule for specific context or summary
     */
    async queryMemx(memxPath: string, query: string = "Give me the summary", top_k: number = 5): Promise<{ title: string, context: string, results: any[] }> {
        const queryUrl = `${serverConfig.getMemxFactoryUrl()}/api/v1/memx/query`;
        console.log(`[MemxFactory] Querying capsule: ${memxPath} | Query: ${query}`);
        
        try {
            const response = await fetchWithTimeout(queryUrl, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify({
                    memx_path: memxPath,
                    query: query,
                    top_k: top_k,
                    embedding_profile: 'local' // Ensure Nomic is used, not Jina/Code
                })
            }, 25000);

            if (!response.ok) {
                const errorDetail = await response.text();
                throw new Error(`Memx Query Error (${response.status}): ${errorDetail}`);
            }

            return await response.json();
        } catch (error) {
            console.error('[MemxFactory] Query failed:', error);
            throw error;
        }
    }
}

export const memxFactory = new MemxFactoryService();
export default memxFactory;

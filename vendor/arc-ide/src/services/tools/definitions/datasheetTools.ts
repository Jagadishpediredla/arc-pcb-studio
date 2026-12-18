import { ToolRegistry, ToolResult, ICopilotTool, JSONSchema } from '../toolRegistry';
import { ToolName } from '../toolNames';
import { datasheetService } from '../../datasheetService';
import { memxFactory } from '../../MemxFactoryService';
import { invoke } from '@tauri-apps/api/core';
import { serverConfig } from '../../serverConfig';
import { sanitizeMemxCapsuleJsonFile } from './memxTool';

class DatasheetHunterTool implements ICopilotTool {
    readonly toolName = ToolName.DatasheetHunter;
    readonly description = 'Search and download component datasheets (PDF) or pinouts (images), with optional MEMX ingestion.';
    readonly inputSchema: JSONSchema = {
        type: 'object',
        properties: {
            title: { type: 'string', description: '2-5 word action label.' },
            query: { type: 'string', description: 'Component or part number search query (e.g. "ESP32-S3", "BME280").' },
            id: { type: 'string', description: 'Result ID or URL to download.' },
            convert_to_memx: { type: 'boolean', description: 'Convert downloaded PDF into a searchable .memx capsule.' },
            resource_type: { type: 'string', enum: ['all', 'pdf', 'image'], description: 'Filter: all, pdf, or image (pinouts/schematics).' }
        },
        required: ['title']
    };

    async invoke(input: any): Promise<ToolResult> {
        try {
            const searchQuery = input.q || input.query || input.component_name;
            if (searchQuery) {
                const resType = input.resource_type || 'all';
                const searchPdfs = resType === 'all' || resType === 'pdf';
                const searchImages = resType === 'all' || resType === 'image';

                const [dsRes, imgRes] = await Promise.all([
                    searchPdfs ? datasheetService.search(searchQuery) : Promise.resolve({ results: [], stats: {} }),
                    searchImages && (searchQuery.toLowerCase().match(/pinout|schematic|diagram|image|circuit|view|internal/) || resType === 'image')
                        ? datasheetService.searchImages(searchQuery)
                        : Promise.resolve([])
                ]);

                // Limit to top 8 distinct results for high token efficiency
                const results = dsRes.results.slice(0, 8);
                const images = (imgRes || []).slice(0, 4);

                if (results.length === 0 && images.length === 0) {
                    return { content: `No datasheets found for "${searchQuery}". Try searching with base part number.` };
                }

                let output = `### Technical Intel: "${searchQuery}"\n\n`;
                
                if (results.length > 0) {
                    output += `| Document Name | ID | Source |\n| :--- | :--- | :--- |\n`;
                    results.forEach(r => {
                        const status = r.isLocal ? ' (Local Vault)' : '';
                        output += `| **${r.title}**${status} | \`${r.id}\` | ${r.source} |\n`;
                    });
                    output += '\n';
                }

                if (images.length > 0) {
                    output += `| Visual Resource | Image URL (ID) |\n| :--- | :--- |\n`;
                    images.forEach((img) => {
                        output += `| ${img.title} | \`${img.url}\` |\n`;
                    });
                    output += '\n';
                }

                output += `**Download Options:**\n`;
                output += `- \`datasheet_hunter(id: "ID")\` &rarr; Download PDF to DataVault\n`;
                output += `- \`datasheet_hunter(id: "ID", convert_to_memx: true)\` &rarr; Download & convert to MEMX vector capsule\n`;
                if (images.length > 0) {
                    output += `- \`datasheet_hunter(id: "IMAGE_URL")\` &rarr; Vault technical image\n`;
                }
                
                return { content: output.trim() };
            }

            if (input.id !== undefined) {
                const shouldConvertToMemx = Boolean(
                    input.convert_to_memx || 
                    input.create_memx || 
                    input.ingest_memory || 
                    input.mode === 'memory'
                );
                const isUrl = input.id.startsWith('http');

                let result;
                if (isUrl) {
                    result = await datasheetService.downloadImage(input.id, "Technical Image", "Component");
                } else {
                    let fallbacks: string[] = [];
                    let itemFallback: any = undefined;
                    try {
                        const searchRes = await datasheetService.search(input.id);
                        if (searchRes.results.length > 0) {
                            const target = searchRes.results.find(r => r.id === input.id) || searchRes.results[0];
                            input.id = target.id;
                            itemFallback = target;
                            fallbacks = searchRes.results.map(r => r.link).filter(l => l !== target.link);
                        }
                    } catch {}
                    result = await datasheetService.download(input.id, fallbacks, itemFallback);
                }

                if (!result.success) {
                    return { content: `Download failed: ${result.error}`, isError: true };
                }

                const isImage = result.path.match(/\.(png|jpg|jpeg|gif|webp|svg)$/i);
                const formattedSize = result.sizeBytes 
                    ? (result.sizeBytes > 1024 * 1024 
                        ? `${(result.sizeBytes / (1024 * 1024)).toFixed(2)} MB` 
                        : `${Math.round(result.sizeBytes / 1024)} KB`)
                    : 'Stored in Vault';

                // If MEMX conversion requested on PDF download
                if (shouldConvertToMemx && !isImage) {
                    let memxRes: any = null;
                    let memxError = '';

                    try {
                        memxRes = await invoke<any>('memx_ingest_source', {
                            source: result.path,
                            outputPath: undefined,
                        });
                        if (memxRes?.capsule_path) {
                            await sanitizeMemxCapsuleJsonFile(memxRes.capsule_path);
                        }
                        
                        // Vectorize chunks if local endpoint available
                        try {
                            await invoke('vectorize_document_chunks', {
                                docId: memxRes.capsule_path,
                                endpoint: `${serverConfig.getActiveBaseUrl()}/v1/embeddings`,
                                model: 'perplexity/pplx-embed-v1-0.6b',
                            });
                        } catch {}
                    } catch (nativeErr: any) {
                        try {
                            const directUrl = await datasheetService.resolveLink(input.id);
                            const capsulePath = await memxFactory.ingestDatasheet(directUrl, result.name || result.id, () => {});
                            memxRes = { capsule_path: capsulePath, total_chunks: 'Multi-chunk' };
                        } catch (pyErr: any) {
                            memxError = nativeErr?.message || pyErr?.message || String(nativeErr);
                        }
                    }

                    if (memxRes && memxRes.capsule_path) {
                        // Dispatch global vault events
                        if (typeof window !== 'undefined') {
                            window.dispatchEvent(new CustomEvent('arc-vault-item-added', {
                                detail: { type: 'memory', title: result.name || result.id, path: memxRes.capsule_path }
                            }));
                            window.dispatchEvent(new CustomEvent('memex-vault-updated', {
                                detail: { path: memxRes.capsule_path }
                            }));
                        }

                        let msg = `### Datasheet Secured & Converted to MEMX Capsule\n\n`;
                        msg += `- **Document**: ${result.name || result.id}\n`;
                        msg += `- **PDF Location**: \`${result.path}\` (${formattedSize})\n`;
                        msg += `- **MEMX Capsule**: \`${memxRes.capsule_path}\`\n`;
                        if (memxRes.total_chunks) {
                            msg += `- **Vector Index**: ${memxRes.total_chunks} chunks ready for semantic RAG\n`;
                        }
                        msg += `- **DataVault Status**: Saved in DataVault & Agent Memory Vault\n\n`;
                        msg += `💡 **Query this datasheet using memx_tool**:\n`;
                        msg += `\`memx_tool(action: "query", capsule_path: "${memxRes.capsule_path}", query: "<your technical question>")\``;
                        return { content: msg };
                    } else {
                        // Fallback message if PDF saved but memx conversion failed
                        let msg = `### Datasheet Downloaded to DataVault\n\n`;
                        msg += `- **Document**: ${result.name || result.id} (${formattedSize})\n`;
                        msg += `- **Vault Location**: \`${result.path}\`\n`;
                        msg += `- **DataVault Status**: Saved to DataVault (accessible via Agent Vault > DataVault tab)\n`;
                        msg += `- **MEMX Notice**: PDF is saved in vault. Local MEMX parsing notice: ${memxError || 'text extraction skipped'}.\n\n`;
                        msg += `💡 Query with: \`memx_tool(action: "ingest", source: "${result.path.replace(/\\/g, '/')}")\``;
                        return { content: msg };
                    }
                }

                // Standard clean download response
                let msg = `### Datasheet Downloaded to DataVault\n\n`;
                msg += `- **Document**: ${result.name || result.id} (${formattedSize})\n`;
                msg += `- **Vault Location**: \`${result.path}\`\n`;
                msg += `- **DataVault Status**: Saved to DataVault (accessible via Agent Vault > DataVault tab)\n\n`;

                if (isImage) {
                    msg += `**Preview**: \`[[TECHNICAL_IMAGE:${result.path}]]\`.`;
                } else {
                    msg += `💡 **Next Step**: Query via MEMX anytime by running:\n`;
                    msg += `\`memx_tool(action: "ingest", source: "${result.path.replace(/\\/g, '/')}")\`, or download with \`convert_to_memx: true\` for automatic ingestion.`;
                }
                return { content: msg };
            }

            throw new Error("Provide 'q' to search or 'id' to download.");
        } catch (error: any) {
            return {
                content: `Datasheet Error: ${error.message}`,
                isError: true
            };
        }
    }
}

// Register tool
ToolRegistry.registerTool(new DatasheetHunterTool());

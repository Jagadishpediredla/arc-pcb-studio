/**
 * Editor Tools - Arc IDE Viewport & Asset Loader
 */

import { ToolName } from '../toolNames';
import { ICopilotTool, JSONSchema, ToolRegistry, ToolResult } from '../toolRegistry';
import { useFileZustandStore } from '../../../store/FileStore';

export class LoadToEditorTool implements ICopilotTool<{
    path?: string;
    page?: number;
    line?: number;
    url?: string;
    query?: string;
    title?: string;
}> {
    readonly toolName = ToolName.LoadToEditor;
    readonly description = 'Open a file, PDF page, diagram, or URL in an IDE tab.';

    readonly inputSchema: JSONSchema = {
        type: 'object',
        properties: {
            title: { type: 'string', description: '2-5 word action label.' },
            path: { type: 'string', description: 'File or PDF path.' },
            page: { type: 'number', description: '1-based PDF page.' },
            line: { type: 'number', description: '1-based code line.' },
            url: { type: 'string', description: 'URL for Arc Browser.' },
            query: { type: 'string', description: 'Search query for Arc Browser.' }
        },
        required: ['title']
    };

    async invoke(input: any): Promise<ToolResult> {
        try {
            const { path, line, page, url } = input || {};
            const store = useFileZustandStore.getState();

            if (url) {
                store.handleOpenVirtualBrowser(url);
                return { content: `Opened browser tab for: ${url}` };
            }

            if (page && path) {
                window.dispatchEvent(new CustomEvent('arc-pdf-goto-page', { detail: { page, path } }));
                return { content: `Navigated PDF '${path}' to page ${page}.` };
            }

            if (path) {
                store.setActiveFile(path);
                if (line && typeof line === 'number') {
                    window.dispatchEvent(new CustomEvent('app-code-navigation', { detail: { file: path, line } }));
                }
                return { content: `Successfully loaded '${path}' into editor buffer${line ? ` at line ${line}` : ''}.` };
            }

            return { content: `Editor loaded with target: ${JSON.stringify(input)}` };
        } catch (e: any) {
            return { content: `Error loading to editor: ${e.message || String(e)}`, isError: true };
        }
    }
}

// Auto-register in ToolRegistry
ToolRegistry.registerTool(new LoadToEditorTool());

import { useState, useCallback, useMemo } from 'react';
import { arcToast } from '../../../utils/toast';
import { toolDirectoryService, MCPServerConfig } from '../../../services/tools/toolDirectoryService';

export function useVaultMcp(searchQuery: string) {
    const [mcpServers, setMcpServers] = useState<Record<string, MCPServerConfig>>({});
    const [registeredTools, setRegisteredTools] = useState<any[]>([]);
    const [isLoadingMCP, setIsLoadingMCP] = useState(false);
    const [isAddingMCP, setIsAddingMCP] = useState(false);
    const [expandedMCPServer, setExpandedMCPServer] = useState<string | null>(null);
    const [mcpForm, setMcpForm] = useState({
        name: '',
        command: '',
        args: '',
        env: '',
        description: ''
    });

    const loadMCP = useCallback(async () => {
        setIsLoadingMCP(true);
        try {
            await toolDirectoryService.ensureInitialized();
            const [cfg, tools] = await Promise.all([
                toolDirectoryService.loadMCPConfig(),
                toolDirectoryService.refreshIndex()
            ]);
            setMcpServers(cfg.mcpServers || {});
            setRegisteredTools(tools || []);
        } catch (err) {
            console.error('[MemoryVault] Failed to load MCP config:', err);
        } finally {
            setIsLoadingMCP(false);
        }
    }, []);

    const filteredMCPServers = useMemo(() => {
        const q = searchQuery.trim().toLowerCase();
        const entries = Object.entries(mcpServers);
        if (!q) return entries;
        return entries.filter(([name, cfg]) => 
            name.toLowerCase().includes(q) ||
            (cfg.command || '').toLowerCase().includes(q) ||
            (cfg.description || '').toLowerCase().includes(q)
        );
    }, [mcpServers, searchQuery]);

    const handleAddMCPServer = async () => {
        const name = mcpForm.name.trim().toLowerCase().replace(/[^a-z0-9_-]/g, '');
        if (!name) {
            arcToast.error('Server name is required');
            return;
        }
        if (!mcpForm.command.trim()) {
            arcToast.error('Executable command is required');
            return;
        }

        let parsedEnv: Record<string, string> | undefined;
        if (mcpForm.env.trim()) {
            try {
                if (mcpForm.env.trim().startsWith('{')) {
                    parsedEnv = JSON.parse(mcpForm.env.trim());
                } else {
                    parsedEnv = {};
                    mcpForm.env.split('\n').forEach(line => {
                        const [k, ...v] = line.split('=');
                        if (k && v.length > 0) parsedEnv![k.trim()] = v.join('=').trim();
                    });
                }
            } catch {
                arcToast.error('Invalid environment variables format (use KEY=VALUE)');
                return;
            }
        }

        const args = mcpForm.args.trim() ? mcpForm.args.trim().split(/\s+/) : [];

        try {
            await toolDirectoryService.addMCPServer(name, {
                command: mcpForm.command.trim(),
                args: args.length > 0 ? args : undefined,
                env: parsedEnv,
                description: mcpForm.description.trim() || undefined
            });

            arcToast.success(`Added MCP Server "${name}"`);
            setIsAddingMCP(false);
            setMcpForm({ name: '', command: '', args: '', env: '', description: '' });
            await loadMCP();
        } catch (err: any) {
            console.error('[MemoryVault] Add MCP server failed:', err);
            arcToast.error(err?.toString() || 'Failed to add MCP server');
        }
    };

    const handleRemoveMCPServer = async (name: string) => {
        try {
            await toolDirectoryService.removeMCPServer(name);
            arcToast.success(`Removed MCP Server "${name}"`);
            await loadMCP();
        } catch (err: any) {
            console.error('[MemoryVault] Remove MCP server failed:', err);
            arcToast.error('Failed to remove MCP server');
        }
    };

    return {
        mcpServers,
        registeredTools,
        isLoadingMCP,
        isAddingMCP,
        setIsAddingMCP,
        expandedMCPServer,
        setExpandedMCPServer,
        mcpForm,
        setMcpForm,
        loadMCP,
        filteredMCPServers,
        handleAddMCPServer,
        handleRemoveMCPServer,
    };
}

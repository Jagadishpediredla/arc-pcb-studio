import React from 'react';
import { MCPServerConfig } from '../../../services/tools/toolDirectoryService';

export interface VaultMcpTabProps {
    filteredMCPServers: [string, MCPServerConfig][];
    registeredTools: Array<{ name: string; description?: string; namespace?: string }>;
    isLoadingMCP: boolean;
    expandedMCPServer: string | null;
    setExpandedMCPServer: (name: string | null) => void;
    isAddingMCP: boolean;
    setIsAddingMCP: (val: boolean) => void;
    mcpForm: { name: string; command: string; args: string; env: string; description: string };
    setMcpForm: React.Dispatch<React.SetStateAction<{ name: string; command: string; args: string; env: string; description: string }>>;
    handleRemoveMCPServer: (name: string) => void;
    handleAddMCPServer: () => void;
}

export const VaultMcpTab: React.FC<VaultMcpTabProps> = React.memo(({
    filteredMCPServers,
    registeredTools,
    isLoadingMCP,
    expandedMCPServer,
    setExpandedMCPServer,
    isAddingMCP,
    setIsAddingMCP,
    mcpForm,
    setMcpForm,
    handleRemoveMCPServer,
    handleAddMCPServer,
}) => {
    const [serverToDelete, setServerToDelete] = React.useState<string | null>(null);

    return (
        <div className="flex-1 flex overflow-hidden gap-4">
            <div className="flex-1 flex flex-col overflow-hidden space-y-3">
                <div className="flex items-center justify-between shrink-0">
                    <div className="flex items-center gap-2">
                        <span className="text-xs font-semibold text-text-primary tracking-tight">
                            MCP Servers
                        </span>
                        <span className="px-2 py-0.5 rounded-full bg-card text-purple-300 font-sans text-[10px] font-bold">
                            {filteredMCPServers.length}
                        </span>
                    </div>
                    <button
                        onClick={() => {
                            setIsAddingMCP(true);
                            setMcpForm({ name: '', command: '', args: '', env: '', description: '' });
                        }}
                        className="px-3.5 py-1.5 rounded-lg bg-purple-600 hover:bg-purple-500 text-xs font-semibold text-white transition-colors flex items-center gap-1.5 border-0 cursor-pointer shadow-md"
                    >
                        <span className="material-symbols-outlined text-[16px]">add</span>
                        <span>Add MCP Server</span>
                    </button>
                </div>

                <div className="flex-1 overflow-y-auto custom-scrollbar space-y-3 pr-1">
                    {isLoadingMCP ? (
                        <div className="flex items-center justify-center py-16 text-text-secondary text-xs font-sans">
                            <span className="material-symbols-outlined text-[20px] animate-spin mr-2">refresh</span>
                            Loading MCP configuration...
                        </div>
                    ) : filteredMCPServers.length === 0 ? (
                        <div className="flex flex-col items-center justify-center py-16 text-text-secondary">
                            <span className="material-symbols-outlined text-[32px] text-slate-600 mb-2">hub</span>
                            <span className="text-xs font-medium text-text-secondary font-sans">No MCP servers registered</span>
                        </div>
                    ) : (
                        filteredMCPServers.map(([name, cfg]) => {
                            const serverTools = registeredTools.filter(t => {
                                if (t.namespace === `mcp:${name}`) return true;
                                if (name === 'arc-debug' && (t.namespace === 'mcp:hardware_debug' || t.namespace === 'mcp:arc-debug')) return true;
                                if (name === 'arc-ui-navigation' && (t.namespace === 'mcp:ui_navigation' || t.namespace === 'mcp:arc-ui-navigation')) return true;
                                if (name === 'kicad' && t.namespace === 'sub_agent:pico') return true;
                                return false;
                            });
                            const isExpanded = expandedMCPServer === name;
                            return (
                                <div
                                    key={name}
                                    className="p-3.5 rounded-xl bg-card border-0 flex flex-col shadow-[0_4px_16px_rgba(0,0,0,0.35)] space-y-2.5"
                                >
                                    {/* Top Row: Clean Icon + Name on left, Number + Expand + Delete on right */}
                                    <div className="flex items-center justify-between gap-3">
                                        <div className="flex items-center gap-2.5 min-w-0">
                                            <span className="material-symbols-outlined text-[20px] text-purple-400 shrink-0">
                                                dns
                                            </span>
                                            <span className="text-xs font-bold text-text-primary tracking-tight truncate">
                                                {name}
                                            </span>
                                        </div>

                                        <div className="flex items-center gap-1.5 shrink-0">
                                            <span className="px-2 py-0.5 rounded-md bg-elevated text-purple-300 font-sans text-xs font-semibold">
                                                {serverTools.length}
                                            </span>
                                            {serverTools.length > 0 && (
                                                <button
                                                    type="button"
                                                    onClick={() => setExpandedMCPServer(isExpanded ? null : name)}
                                                    className="w-7 h-7 flex items-center justify-center rounded-md bg-elevated hover:bg-elevated-hover text-text-primary hover:text-text-primary transition-colors border-0 cursor-pointer"
                                                    title={isExpanded ? 'Collapse Tools' : 'Expand Tools'}
                                                    aria-label={isExpanded ? 'Collapse Tools' : 'Expand Tools'}
                                                >
                                                    <span className="material-symbols-outlined text-[16px]">
                                                        {isExpanded ? 'expand_less' : 'expand_more'}
                                                    </span>
                                                </button>
                                            )}
                                            <button
                                                type="button"
                                                onClick={() => setServerToDelete(name)}
                                                title="Delete Server"
                                                aria-label="Delete Server"
                                                className="w-7 h-7 flex items-center justify-center rounded-md bg-elevated hover:bg-rose-500/20 text-text-secondary hover:text-rose-400 transition-colors border-0 cursor-pointer"
                                            >
                                                <span className="material-symbols-outlined text-[15px]">delete</span>
                                            </button>
                                        </div>
                                    </div>

                                    {/* Bottom Area: Description moved here, location line removed */}
                                    <p className="text-xs text-text-secondary leading-relaxed font-sans m-0 select-text">
                                        {name === 'kicad'
                                            ? 'Native KiCad RPC Engine powering Pico ECAD Sub-Agent (arc-kicad-mcp.exe)'
                                            : (cfg.description || 'Configured via ~/.arc/mcp.json')}
                                    </p>

                                    {/* Tools expansion */}
                                    {isExpanded && serverTools.length > 0 && (
                                        <div className="pt-2 border-t border-border-dim space-y-2">
                                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                                                {serverTools.map((t, idx) => (
                                                    <div key={idx} className="p-2.5 bg-elevated rounded-lg text-xs">
                                                        <span className="font-sans text-purple-300 font-semibold">{t.name}</span>
                                                        <p className="text-text-secondary text-[11px] m-0 mt-0.5 line-clamp-1 font-sans">{t.description}</p>
                                                    </div>
                                                ))}
                                            </div>
                                        </div>
                                    )}
                                </div>
                            );
                        })
                    )}
                </div>
            </div>

            {/* Confirmation Dialog for MCP Server Deletion */}
            {serverToDelete && (
                <div className="fixed inset-0 z-[1000000] flex items-center justify-center p-4">
                    <div
                        className="absolute inset-0 bg-black/75 backdrop-blur-sm animate-in fade-in duration-150"
                        onClick={() => setServerToDelete(null)}
                    />
                    <div
                        className="relative w-full max-w-sm bg-card rounded-2xl shadow-[0_24px_64px_rgba(0,0,0,0.85)] p-5 border-0 flex flex-col gap-4 select-none z-10 animate-in fade-in zoom-in-95 duration-150"
                    >
                        <div className="flex items-start gap-3.5">
                            <div className="w-10 h-10 rounded-xl bg-rose-500/15 flex items-center justify-center text-rose-400 shrink-0">
                                <span className="material-symbols-outlined text-[20px]">delete</span>
                            </div>
                            <div className="flex flex-col min-w-0">
                                <span className="text-sm font-semibold text-text-primary tracking-tight">
                                    Delete MCP Server?
                                </span>
                                <p className="text-xs text-text-secondary mt-1 leading-relaxed font-sans">
                                    Are you sure you want to remove <strong className="text-text-primary">{serverToDelete}</strong>? Its tools will no longer be available.
                                </p>
                            </div>
                        </div>

                        <div className="flex items-center justify-end gap-2 pt-2 border-t border-border-dim">
                            <button
                                type="button"
                                onClick={() => setServerToDelete(null)}
                                className="px-3.5 py-1.5 rounded-lg text-xs font-medium text-text-secondary hover:text-text-primary bg-elevated hover:bg-elevated-hover transition-colors border-0 cursor-pointer"
                            >
                                Cancel
                            </button>
                            <button
                                type="button"
                                onClick={() => {
                                    handleRemoveMCPServer(serverToDelete);
                                    setServerToDelete(null);
                                }}
                                className="px-4 py-1.5 rounded-lg text-xs font-semibold text-white bg-rose-600 hover:bg-rose-500 transition-colors border-0 cursor-pointer shadow-md flex items-center gap-1.5"
                            >
                                Delete Server
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {/* Right Add MCP Form Drawer */}
            {isAddingMCP && (
                <div className="w-96 bg-card rounded-xl p-4 flex flex-col shadow-xl border-0 animate-in fade-in slide-in-from-right-4 duration-200 shrink-0">
                    <div className="flex items-center justify-between pb-3 border-b border-border-dim shrink-0">
                        <span className="text-xs font-semibold text-text-primary">
                            Add MCP Server
                        </span>
                        <button
                            onClick={() => setIsAddingMCP(false)}
                            className="w-6 h-6 flex items-center justify-center rounded text-text-secondary hover:text-text-primary border-0 cursor-pointer"
                        >
                            <span className="material-symbols-outlined text-[16px]">close</span>
                        </button>
                    </div>

                    <div className="flex-1 overflow-y-auto custom-scrollbar py-3 space-y-3">
                        <div>
                            <label className="text-xs font-medium text-text-secondary block mb-1">
                                Server Name
                            </label>
                            <input
                                type="text"
                                value={mcpForm.name}
                                onChange={(e) => setMcpForm(p => ({ ...p, name: e.target.value.toLowerCase().replace(/[^a-z0-9_-]/g, '') }))}
                                placeholder="e.g. sqlite or filesystem"
                                className="w-full bg-panel px-2.5 py-1.5 rounded-lg border-0 text-xs text-text-primary outline-none font-sans"
                            />
                        </div>

                        <div>
                            <label className="text-xs font-medium text-text-secondary block mb-1">
                                Executable Command
                            </label>
                            <input
                                type="text"
                                value={mcpForm.command}
                                onChange={(e) => setMcpForm(p => ({ ...p, command: e.target.value }))}
                                placeholder="npx or python or node"
                                className="w-full bg-panel px-2.5 py-1.5 rounded-lg border-0 text-xs text-text-primary outline-none font-sans"
                            />
                        </div>

                        <div>
                            <label className="text-xs font-medium text-text-secondary block mb-1">
                                Arguments (space-separated)
                            </label>
                            <input
                                type="text"
                                value={mcpForm.args}
                                onChange={(e) => setMcpForm(p => ({ ...p, args: e.target.value }))}
                                placeholder="-y @modelcontextprotocol/server-sqlite /path/to/db.sqlite"
                                className="w-full bg-panel px-2.5 py-1.5 rounded-lg border-0 text-xs text-text-primary outline-none font-sans"
                            />
                        </div>

                        <div>
                            <label className="text-xs font-medium text-text-secondary block mb-1">
                                Environment Variables (KEY=VALUE per line)
                            </label>
                            <textarea
                                value={mcpForm.env}
                                onChange={(e) => setMcpForm(p => ({ ...p, env: e.target.value }))}
                                placeholder="API_KEY=xyz\nDB_PATH=c:/data.db"
                                className="w-full h-20 bg-panel p-2.5 rounded-lg border-0 text-xs text-text-primary outline-none font-sans resize-none custom-scrollbar"
                            />
                        </div>

                        <div>
                            <label className="text-xs font-medium text-text-secondary block mb-1">
                                Description
                            </label>
                            <input
                                type="text"
                                value={mcpForm.description}
                                onChange={(e) => setMcpForm(p => ({ ...p, description: e.target.value }))}
                                placeholder="SQLite database reader and analytics"
                                className="w-full bg-panel px-2.5 py-1.5 rounded-lg border-0 text-xs text-text-primary outline-none font-sans"
                            />
                        </div>
                    </div>

                    <div className="pt-3 border-t border-border-dim flex items-center justify-end gap-2 shrink-0">
                        <button
                            type="button"
                            onClick={() => setIsAddingMCP(false)}
                            className="px-3 py-1.5 rounded-lg text-xs text-text-secondary hover:text-text-primary cursor-pointer border-0 bg-transparent"
                        >
                            Cancel
                        </button>
                        <button
                            type="button"
                            onClick={handleAddMCPServer}
                            className="px-4 py-1.5 rounded-lg bg-purple-600 hover:bg-purple-500 text-xs font-semibold text-white cursor-pointer border-0 shadow-md transition-colors"
                        >
                            Add Server
                        </button>
                    </div>
                </div>
            )}
        </div>
    );
});

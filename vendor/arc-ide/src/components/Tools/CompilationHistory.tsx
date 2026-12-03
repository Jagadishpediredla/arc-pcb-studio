
import React, { useEffect, useState } from 'react';
import { BuildArtifact } from '../../types';
import { localADK } from '../../services/local_adk';
import { invoke } from '@tauri-apps/api/core';

interface CompilationHistoryProps {
    onRestore?: (sketch: string, board: string) => void;
    onUpload?: (id: string) => void;
    connectedPort?: string | null;
}

export const CompilationHistory: React.FC<CompilationHistoryProps> = ({
    onUpload,
    connectedPort
}) => {
    const [artifacts, setArtifacts] = useState<BuildArtifact[]>([]);
    const [flashingId, setFlashingId] = useState<string | null>(null);
    const [loading, setLoading] = useState(true);

    useEffect(() => {
        loadArtifacts();
    }, []);

    const loadArtifacts = async () => {
        setLoading(true);
        try {
            const data = await localADK.listBuildArtifacts();
            setArtifacts(data.sort((a, b) => b.timestamp - a.timestamp));
        } catch (e) {
            console.error('Failed to load artifacts:', e);
        }
        setLoading(false);
    };

    const handleFlash = async (artifact: BuildArtifact) => {
        if (!connectedPort) return;
        setFlashingId(artifact.id);
        try {
            await invoke('upload_binary', {
                binPath: artifact.bin_path,
                port: connectedPort,
                boardFqbn: artifact.board_fqbn
            });
            onUpload?.(artifact.id);
        } catch (e) {
            alert(`Flash error: ${e}`);
        }
        setFlashingId(null);
    };

    const handleOpenFolder = async (binPath: string) => {
        try {
            const folderPath = binPath.substring(0, binPath.lastIndexOf('\\') || binPath.lastIndexOf('/'));
            // Use invoke with shell command - works reliably
            await invoke('execute_shell_command', { command: `explorer "${folderPath}"` });
        } catch (e) {
            console.error('Failed to open folder:', e);
        }
    };

    const formatDate = (timestamp: number) => {
        const date = new Date(timestamp * 1000);
        return date.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
    };

    const formatTime = (timestamp: number) => {
        const date = new Date(timestamp * 1000);
        return date.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
    };

    const formatSize = (bytes: number) => {
        if (bytes < 1024) return `${bytes}B`;
        if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)}KB`;
        return `${(bytes / (1024 * 1024)).toFixed(2)}MB`;
    };

    return (
        <div className="flex flex-col h-full bg-app">
            <div className="p-3 border-b border-border-dim flex justify-between items-center bg-panel">
                <div className="flex items-center gap-2">
                    <span className="material-symbols-outlined text-text-secondary text-lg">history</span>
                    <span className="text-sm font-medium text-text-primary">Build History</span>
                </div>
                <button
                    onClick={loadArtifacts}
                    className="p-1.5 hover:bg-white/10 rounded text-text-tertiary hover:text-white transition-colors"
                    data-tooltip="Refresh"
                >
                    <span className="material-symbols-outlined text-sm">refresh</span>
                </button>
            </div>

            <div className="flex-1 overflow-auto p-3">
                {loading ? (
                    <div className="flex items-center justify-center h-32">
                        <span className="material-symbols-outlined animate-spin text-text-tertiary">progress_activity</span>
                    </div>
                ) : artifacts.length === 0 ? (
                    <div className="text-center text-text-tertiary py-8">
                        <span className="material-symbols-outlined text-3xl opacity-30 block mb-2">build_circle</span>
                        <p className="text-xs">No build artifacts yet</p>
                    </div>
                ) : (
                    <div className="grid grid-cols-3 gap-2">
                        {artifacts.map((artifact) => (
                            <div
                                key={artifact.id}
                                className="bg-activity border border-border-dim rounded-lg p-2.5 hover:border-primary/40 transition-all"
                            >
                                {/* Header */}
                                <div className="flex items-center justify-between mb-1.5">
                                    <span className={`material-symbols-outlined text-xs ${artifact.success ? 'text-green-400' : 'text-red-400'}`}>
                                        {artifact.success ? 'check_circle' : 'error'}
                                    </span>
                                    <span className={`text-[8px] px-1 py-0.5 rounded font-bold uppercase ${artifact.success ? 'bg-green-500/20 text-green-400' : 'bg-red-500/20 text-red-400'}`}>
                                        {artifact.success ? 'OK' : 'FAIL'}
                                    </span>
                                </div>

                                {/* Sketch name */}
                                <div className="text-xs font-medium text-text-primary truncate mb-1 cursor-help" data-tooltip={artifact.sketch_name}>
                                    {artifact.sketch_name}
                                </div>

                                {/* Info */}
                                <div className="text-[9px] text-text-tertiary space-y-0.5 mb-2">
                                    <div className="truncate">{artifact.board_name}</div>
                                    <div className="flex justify-between">
                                        <span>{formatDate(artifact.timestamp)}</span>
                                        <span>{formatTime(artifact.timestamp)}</span>
                                    </div>
                                    {artifact.size_bytes > 0 && (
                                        <div className="font-sans text-text-secondary">{formatSize(artifact.size_bytes)}</div>
                                    )}
                                </div>

                                {/* Actions */}
                                <div className="flex gap-1">
                                    <button
                                        onClick={() => handleOpenFolder(artifact.bin_path)}
                                        className="flex-1 flex items-center justify-center py-1 bg-white/5 hover:bg-white/10 rounded text-[9px] text-text-secondary transition-colors"
                                        data-tooltip="Open folder"
                                    >
                                        <span className="material-symbols-outlined text-xs">folder_open</span>
                                    </button>
                                    {artifact.success && artifact.size_bytes > 0 && (
                                        <button
                                            onClick={() => handleFlash(artifact)}
                                            disabled={!connectedPort || flashingId === artifact.id}
                                            className="flex-1 flex items-center justify-center py-1 bg-primary/10 hover:bg-primary/20 rounded text-[9px] text-primary disabled:opacity-50 transition-colors"
                                            data-tooltip={connectedPort ? 'Flash' : 'No port'}
                                        >
                                            {flashingId === artifact.id ? (
                                                <span className="material-symbols-outlined text-xs animate-spin">sync</span>
                                            ) : (
                                                <span className="material-symbols-outlined text-xs">flash_on</span>
                                            )}
                                        </button>
                                    )}
                                </div>
                            </div>
                        ))}
                    </div>
                )}
            </div>
        </div>
    );
};


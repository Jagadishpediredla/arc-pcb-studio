/**
 * VizBlock.tsx — Top-Level Technical Visualization Block
 *
 * Parses, validates, and deterministically renders interactive technical visualizations
 * (Waveforms, Protocols, Circuits, PID Control, System Architecture, Simulations).
 *
 * Integrated seamlessly into both Chat responses and Markdown documentation without heavy card frames.
 * Preserves interactive options: Tag to Chat, Download, Copy Spec, and Fullscreen Inspector.
 */

import React, { useMemo, useState, useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { VizSpec } from './types';
import { WaveformEngine } from './WaveformEngine';
import { CircuitEngine } from './CircuitEngine';
import { PinoutEngine } from './PinoutEngine';
import { ControlEngine } from './ControlEngine';
import { SimulationEngine } from './SimulationEngine';
import { SystemDiagramEngine } from './SystemDiagramEngine';
import { copyToClipboard } from '../../../utils/clipboard';
import { GenerativeUiFallback } from '../GenerativeUiFallback';
import { GenerativeErrorBoundary } from '../GenerativeErrorBoundary';
import { dispatchAutoHealRender } from '../../../utils/generativeUiHealing';
import { resolveVizType } from './vizTypeResolver';

interface VizBlockProps {
    raw: string;
    className?: string;
    isStreaming?: boolean;
    onTag?: () => void;
}

export const VizBlock: React.FC<VizBlockProps> = ({ raw, className = '', isStreaming = false, onTag }) => {
    const [copied, setCopied] = useState<boolean>(false);
    const [isFullscreen, setIsFullscreen] = useState<boolean>(false);
    const blockRef = useRef<HTMLDivElement>(null);

    useEffect(() => {
        if (!isFullscreen) return;
        const onKeyDown = (e: KeyboardEvent) => {
            if (e.key === 'Escape') setIsFullscreen(false);
        };
        window.addEventListener('keydown', onKeyDown);
        return () => window.removeEventListener('keydown', onKeyDown);
    }, [isFullscreen]);

    // Parse and Validate the Spec Safely
    const { spec, error } = useMemo<{ spec: VizSpec | null; error: string | null }>(() => {
        try {
            let clean = raw.trim();
            // Strip outer <viz>...</viz> or ```viz...``` if passed directly
            clean = clean.replace(/^<\s*viz(?:\s+[^>]*)?>\s*/i, '').replace(/\s*<\/\s*viz\s*>\s*$/i, '');
            clean = clean.replace(/^```(?:viz|waveform|circuit|schematic|cir|wiring|timing|system|pid|pinout|simulation|json)?\s*/i, '').replace(/\s*```$/, '');

            const parsed = JSON.parse(clean);
            if (!parsed || typeof parsed !== 'object') {
                return { spec: null, error: 'Specification must be a JSON object.' };
            }
            return { spec: parsed as VizSpec, error: null };
        } catch (err: any) {
            // During streaming, JSON might be incomplete
            if (isStreaming) {
                return { spec: null, error: 'Generating technical visualization...' };
            }
            return { spec: null, error: `Invalid visualization specification: ${err.message}` };
        }
    }, [raw, isStreaming]);

    const handleCopy = () => {
        copyToClipboard(raw);
        setCopied(true);
        setTimeout(() => setCopied(false), 2000);
    };

    const handleTag = () => {
        if (onTag) {
            onTag();
        } else {
            window.dispatchEvent(new CustomEvent('mention-to-ai', {
                detail: {
                    type: 'viz',
                    content: raw,
                    label: spec?.title || 'Technical Visualization',
                    metadata: { source: 'chat', type: 'viz', specType: spec?.type }
                }
            }));
        }
    };

    const handleDownload = async () => {
        const resolved = resolveVizType(spec as Record<string, any>);
        const typeStr = (resolved !== 'unknown' ? resolved : (spec?.type || 'viz')).toLowerCase();
        const cleanTitle = (spec?.title || typeStr).replace(/[^a-z0-9_-]/gi, '_').toLowerCase();

        // Attempt High-Resolution PNG Image Download first
        if (blockRef.current) {
            try {
                const { toPng } = await import('html-to-image');
                const renderTarget = (blockRef.current.querySelector('svg') || blockRef.current) as HTMLElement;
                const dataURL = await toPng(renderTarget, {
                    backgroundColor: (typeof window !== "undefined" ? window.getComputedStyle(document.documentElement).getPropertyValue("--bg-card").trim() : "") || '#12151D',
                    pixelRatio: 2.5
                });
                const base64Data = dataURL.replace(/^data:image\/png;base64,/, '');
                const binaryString = window.atob(base64Data);
                const bytes = new Uint8Array(binaryString.length);
                for (let i = 0; i < binaryString.length; i++) {
                    bytes[i] = binaryString.charCodeAt(i);
                }

                const { invoke } = await import('@tauri-apps/api/core');
                const homeDir = await invoke<string>('get_home_dir');
                const sep = (homeDir.includes('\\') || homeDir.includes(':')) ? '\\' : '/';
                const downloadsDir = `${homeDir}${sep}Downloads`;
                const fileName = `visualization-${cleanTitle}-${Date.now()}.png`;
                const fullPath = `${downloadsDir}${sep}${fileName}`;

                await invoke('write_file_binary', { path: fullPath, data: Array.from(bytes) });
                const { arcToast } = await import('../../../utils/toast');
                arcToast.success('Visualization Downloaded', `Saved to: ${fullPath}`);
                return;
            } catch (imageErr) {
                console.warn('[VizBlock] PNG capture failed, falling back to JSON:', imageErr);
            }
        }

        // Fallback: Save JSON Spec
        const fileName = `viz-${typeStr}-${Date.now()}.json`;
        const jsonContent = JSON.stringify(spec, null, 2);
        try {
            const { invoke } = await import('@tauri-apps/api/core');
            const homeDir = await invoke<string>('get_home_dir');
            const sep = (homeDir.includes('\\') || homeDir.includes(':')) ? '\\' : '/';
            const downloadsDir = `${homeDir}${sep}Downloads`;
            const fullPath = `${downloadsDir}${sep}${fileName}`;
            await invoke('write_file', { path: fullPath, content: jsonContent });
            const { arcToast } = await import('../../../utils/toast');
            arcToast.success('Visualization Saved', `Saved to: ${fullPath}`);
        } catch {
            const blob = new Blob([jsonContent], { type: 'application/json' });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = fileName;
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            URL.revokeObjectURL(url);
        }
    };

    // Auto-heal notification: if parsing or spec fails post-stream, alert the session
    const hasDispatchedRef = useRef<boolean>(false);
    useEffect(() => {
        if (error && !isStreaming && !hasDispatchedRef.current) {
            hasDispatchedRef.current = true;
            dispatchAutoHealRender({
                error,
                rawSnippet: raw,
                type: 'Technical Visualization (<viz>)'
            });
        }
    }, [error, isStreaming, raw]);

    if (error || !spec) {
        if (isStreaming) {
            return (
                <div className={`my-2.5 p-3 rounded-xl bg-card border-none text-xs font-sans shadow-md ${className}`}>
                    <div className="flex items-center justify-between text-zinc-400 mb-1.5">
                        <span className="flex items-center gap-1.5 font-bold text-sky-400">
                            <span className="material-symbols-outlined text-sm">precision_manufacturing</span>
                            Technical Visualization
                        </span>
                        <span className="flex items-center gap-1 text-[10px] text-sky-300 animate-pulse">
                            <span className="w-1.5 h-1.5 rounded-full bg-sky-400" />
                            Streaming...
                        </span>
                    </div>
                    <div className="text-zinc-500 text-[11px] leading-relaxed">
                        Generating visualization...
                    </div>
                </div>
            );
        }

        return (
            <GenerativeUiFallback
                type="Technical Visualization (<viz>)"
                title="Technical Visualization Error"
                icon="precision_manufacturing"
                error={error || 'Invalid visualization specification'}
                rawSnippet={raw}
                className={className}
                onTag={onTag || handleTag}
            />
        );
    }

    const vizType = resolveVizType(spec as Record<string, any>);
    if (vizType === 'unknown') {
        return (
            <GenerativeUiFallback
                type="Technical Visualization (<viz>)"
                title="Unsupported Visualization Specification"
                icon="precision_manufacturing"
                error="Unrecognized visualization schema: missing supported type or payload fields."
                rawSnippet={raw}
                className={className}
                onTag={onTag || handleTag}
            />
        );
    }

    const typeIcons: Record<string, string> = {
        circuit: 'schema',
        waveform: 'waves',
        pinout: 'memory',
        pid: 'tune',
        simulation: 'science',
        system: 'account_tree',
    };
    const icon = typeIcons[vizType] || 'precision_manufacturing';
    const displayTitle = spec.title || `${vizType.charAt(0).toUpperCase() + vizType.slice(1)} Visualization`;

    // Select Engine by Resolved Type
    const renderEngine = (inFullscreen: boolean = false) => {
        switch (vizType) {
            case 'waveform':
                return <WaveformEngine spec={spec as any} isFullscreen={inFullscreen} />;
            case 'circuit':
                return <CircuitEngine spec={spec as any} isFullscreen={inFullscreen} onTag={onTag || handleTag} />;
            case 'pinout':
                return <PinoutEngine spec={spec as any} />;
            case 'pid':
                return <ControlEngine spec={spec as any} />;
            case 'simulation':
                return <SimulationEngine spec={spec as any} />;
            case 'system':
                return <SystemDiagramEngine spec={spec as any} />;
        }
    };

    return (
        <GenerativeErrorBoundary
            type="Technical Visualization (<viz>)"
            title="Visualization Runtime Error"
            icon="precision_manufacturing"
            rawSnippet={raw}
            className={className}
            onTag={onTag || handleTag}
        >
            <div ref={blockRef} className={`my-3 group/viz flex flex-col w-full bg-transparent border-0 shadow-none ${className}`}>
                {/* Top Toolbar — Sits on chat background above the card */}
                <div className="flex items-center justify-between py-2 shrink-0 select-none px-1 bg-transparent">
                    <div className="flex items-center gap-2 min-w-0">
                        <span className="material-symbols-outlined text-[15px] text-text-secondary">
                            {icon}
                        </span>
                        <span className="text-[12px] font-semibold text-text-primary truncate tracking-tight">
                            {displayTitle}
                        </span>
                    </div>

                    {/* Action Bar — Transparent borderless buttons, strictly Tag and Full Screen on normal hover */}
                    <div className="flex items-center gap-1 opacity-0 group-hover/viz:opacity-100 transition-opacity">
                        <button
                            type="button"
                            onClick={handleTag}
                            className="p-1.5 rounded-lg text-text-secondary hover:text-text-primary hover:bg-elevated-hover transition-colors border-0 bg-transparent cursor-pointer"
                            aria-label="Tag in Chat"
                            title="Tag in Chat"
                        >
                            <span className="material-symbols-outlined text-[15px]">add_comment</span>
                        </button>
                        <button
                            type="button"
                            onClick={() => setIsFullscreen(true)}
                            className="p-1.5 rounded-lg text-text-secondary hover:text-text-primary hover:bg-elevated-hover transition-colors border-0 bg-transparent cursor-pointer"
                            aria-label="Full Screen"
                            title="Full Screen"
                        >
                            <span className="material-symbols-outlined text-[15px]">open_in_full</span>
                        </button>
                    </div>
                </div>

                {/* The Visualization Body Card */}
                <div className="w-full rounded-xl overflow-hidden bg-card shadow-[0_8px_24px_rgba(0,0,0,0.55)] border-0">
                    {renderEngine()}
                </div>

                {/* Fullscreen Modal View */}
                {isFullscreen && createPortal(
                    <div
                        className="fixed inset-0 z-[99999] flex flex-col bg-black/80 p-2 animate-in fade-in duration-150"
                        onClick={(e) => {
                            if (e.target === e.currentTarget) setIsFullscreen(false);
                        }}
                    >
                        <div className="flex-1 flex flex-col bg-app rounded-xl overflow-hidden shadow-panel-floating border-0 min-h-0">
                            {/* Slim Fullscreen Modal Header */}
                            <div className="flex items-center justify-between h-9 px-3 py-1 border-none bg-card select-none shrink-0" data-testid="viz-fs-header">
                                <div className="flex items-center gap-1.5 min-w-0">
                                    <span className="material-symbols-outlined text-[14px] text-text-secondary shrink-0">{icon}</span>
                                    <h2 className="text-[11px] font-medium text-text-secondary truncate">{displayTitle}</h2>
                                </div>
                                <div className="flex items-center gap-0.5 shrink-0">
                                    <button
                                        type="button"
                                        onClick={handleCopy}
                                        className="p-1 rounded-md text-text-secondary hover:text-text-primary hover:bg-elevated-hover transition-colors border-0 bg-transparent cursor-pointer"
                                        aria-label="Copy Specification JSON"
                                        title="Copy JSON"
                                    >
                                        <span className="material-symbols-outlined text-[14px]">{copied ? 'done' : 'content_copy'}</span>
                                    </button>
                                    <button
                                        type="button"
                                        onClick={handleDownload}
                                        className="p-1 rounded-md text-text-secondary hover:text-text-primary hover:bg-elevated-hover transition-colors border-0 bg-transparent cursor-pointer"
                                        aria-label="Download Spec"
                                        title="Download Spec"
                                    >
                                        <span className="material-symbols-outlined text-[14px]">download</span>
                                    </button>
                                    <button
                                        type="button"
                                        onClick={handleTag}
                                        className="p-1 rounded-md text-text-secondary hover:text-text-primary hover:bg-elevated-hover transition-colors border-0 bg-transparent cursor-pointer"
                                        aria-label="Tag in Chat"
                                        title="Tag in Chat"
                                    >
                                        <span className="material-symbols-outlined text-[14px]">add_comment</span>
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => setIsFullscreen(false)}
                                        className="p-1 rounded-md text-text-secondary hover:text-text-primary hover:bg-elevated-hover transition-colors border-0 bg-transparent cursor-pointer"
                                        aria-label="Exit Fullscreen"
                                        title="Exit Fullscreen (Esc)"
                                    >
                                        <span className="material-symbols-outlined text-[14px]">close_fullscreen</span>
                                    </button>
                                </div>
                            </div>

                            {/* True Full-Viewport Canvas (no CSS scale photo transform) */}
                            {vizType === 'circuit' ? (
                                <div className="flex-1 w-full h-full min-h-0 relative overflow-hidden bg-app">
                                    {renderEngine(true)}
                                </div>
                            ) : vizType === 'waveform' ? (
                                <div className="flex-1 w-full h-full min-h-0 flex flex-col overflow-hidden bg-app p-3 md:p-5">
                                    {renderEngine(true)}
                                </div>
                            ) : (
                                <div className="flex-1 w-full h-full min-h-0 overflow-auto custom-scrollbar bg-app p-4 md:p-6 flex flex-col">
                                    <div className="w-full max-w-[1440px] mx-auto my-auto">
                                        {renderEngine(true)}
                                    </div>
                                </div>
                            )}
                        </div>
                    </div>,
                    document.body
                )}
            </div>
        </GenerativeErrorBoundary>
    );
};

export default VizBlock;

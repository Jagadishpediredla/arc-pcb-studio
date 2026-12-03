import React, { useState } from 'react';
import type { CLILibrary } from '../../types';
import { Icon } from '../Icon';

export interface LibraryCardItem extends CLILibrary {
    availableVersion?: string;
}

interface LibraryCardProps {
    lib: LibraryCardItem;
    isInstalled: boolean;
    installedVersion?: string;
    availableVersion?: string;
    searchQuery?: string;
    isBusy: boolean;
    progressMessage?: string | null;
    onInstall: (name: string) => void;
    onUpgrade: (name: string) => void;
    onUninstall: (name: string) => void;
    onViewDetails?: (lib: LibraryCardItem) => void;
}

function cleanAuthor(raw?: string): string {
    if (!raw) return 'Arduino Community';
    return raw.replace(/<[^>]*>/g, '').trim() || 'Arduino Community';
}

function getCategoryIcon(category: string): string {
    const cat = category.toLowerCase();
    if (cat.includes('communication') || cat.includes('wifi') || cat.includes('bluetooth')) return 'wifi';
    if (cat.includes('display') || cat.includes('lcd') || cat.includes('oled')) return 'monitor';
    if (cat.includes('sensor')) return 'sensors';
    if (cat.includes('motor') || cat.includes('servo') || cat.includes('actuator') || cat.includes('device')) return 'memory';
    if (cat.includes('signal')) return 'graphic_eq';
    if (cat.includes('data') || cat.includes('storage')) return 'storage';
    if (cat.includes('timing') || cat.includes('rtc')) return 'schedule';
    return 'extension';
}

export const LibraryCard: React.FC<LibraryCardProps> = React.memo(({
    lib,
    isInstalled,
    installedVersion,
    availableVersion,
    searchQuery = '',
    isBusy,
    progressMessage,
    onInstall,
    onUpgrade,
    onUninstall,
    onViewDetails,
}) => {
    const [confirmRemove, setConfirmRemove] = useState(false);

    const effectiveInstalledVer = installedVersion || lib.installedVersion || (isInstalled ? lib.version : undefined);
    const effectiveLatestVer = availableVersion || lib.availableVersion || lib.version;
    const hasUpdate = Boolean(
        isInstalled &&
        effectiveInstalledVer &&
        effectiveLatestVer &&
        effectiveLatestVer !== 'latest' &&
        effectiveInstalledVer !== 'latest' &&
        effectiveInstalledVer !== effectiveLatestVer
    );
    const displayVersion = isInstalled ? effectiveInstalledVer : effectiveLatestVer;
    const category = lib.category || (isInstalled ? 'Installed' : 'Library');

    const highlightText = (value: string) => {
        const q = searchQuery.trim();
        if (!q || !value) return value;
        const escaped = q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const regex = new RegExp(`(${escaped})`, 'gi');
        const parts = value.split(regex);
        return parts.map((part, i) =>
            i % 2 === 1 ? (
                <span key={i} className="text-primary">
                    {part}
                </span>
            ) : (
                part
            )
        );
    };

    const handleTagToAi = () => {
        window.dispatchEvent(new CustomEvent('arc-open-chat'));
        requestAnimationFrame(() => {
            window.dispatchEvent(
                new CustomEvent('mention-to-ai', {
                    detail: {
                        type: 'circuit-component',
                        label: `@${lib.name}`,
                        content: `Library: ${lib.name} (${displayVersion ? `v${displayVersion}` : 'latest'})\n[Tools: manage_arduino_library, arduino_cli]`,
                        source: 'hardware-manager',
                        icon: 'extension',
                        color: '#38BDF8',
                        metadata: {
                            source: 'hardware-manager',
                            library: lib.name,
                            version: displayVersion,
                            tools: ['manage_arduino_library', 'arduino_cli'],
                        },
                    },
                })
            );
            window.dispatchEvent(new CustomEvent('arc-focus-chat-input'));
        });
    };

    return (
        <div
            onClick={() => onViewDetails?.(lib)}
            className={`group relative flex flex-col justify-between rounded-xl p-3.5 transition-all duration-200 bg-card border-0 hover:bg-elevated hover:-translate-y-[1px] cursor-pointer select-none w-full ${
                isInstalled ? 'shadow-lg shadow-black/40 ring-1 ring-primary/25' : 'shadow-md shadow-black/30'
            }`}
        >
            <div>
                {/* Header: Icon + Name/Version + Hover @ Tag + Primary Action */}
                <div className="flex items-start gap-2.5 mb-2">
                    <div
                        className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 ${
                            isInstalled ? 'bg-primary/15 text-primary' : 'bg-white/5 text-text-tertiary'
                        }`}
                    >
                        <Icon name={getCategoryIcon(category)} size="small" />
                    </div>

                    <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-1 min-w-0">
                            <h3 className="font-semibold text-text-primary text-xs truncate" title={lib.name}>
                                {highlightText(lib.name)}
                            </h3>
                            {displayVersion && displayVersion !== 'latest' && (
                                <span className="text-[9px] bg-white/10 text-text-tertiary px-1 py-0.5 rounded font-mono shrink-0 tabular-nums">
                                    v{displayVersion}
                                </span>
                            )}
                        </div>
                    </div>

                    {/* Quick @ Tag to AI (visible on card hover) */}
                    <button
                        type="button"
                        onClick={(e) => {
                            e.stopPropagation();
                            handleTagToAi();
                        }}
                        title="Tag to AI chat"
                        aria-label="Tag to AI"
                        className="opacity-0 group-hover:opacity-100 transition-opacity w-5 h-5 rounded flex items-center justify-center text-text-tertiary hover:text-sky-400 hover:bg-white/10 shrink-0 cursor-pointer border-0"
                    >
                        <span className="material-symbols-outlined text-[13px]">alternate_email</span>
                    </button>

                    <div className="shrink-0 flex items-center gap-1" onClick={(e) => e.stopPropagation()}>
                        {isBusy ? (
                            <div className="flex items-center gap-1 text-[10px] font-medium text-text-secondary px-1.5 py-0.5 rounded bg-white/5">
                                <span className="material-symbols-outlined text-[12px] animate-spin text-primary">
                                    progress_activity
                                </span>
                            </div>
                        ) : hasUpdate ? (
                            <button
                                type="button"
                                onClick={(e) => {
                                    e.stopPropagation();
                                    onUpgrade(lib.name);
                                }}
                                className="text-[10px] font-semibold text-white px-2 py-0.5 rounded-md bg-[#D97706] hover:bg-[#B45309] transition-colors shadow-sm cursor-pointer border-0"
                            >
                                Update
                            </button>
                        ) : isInstalled ? (
                            !confirmRemove ? (
                                <button
                                    type="button"
                                    onClick={(e) => {
                                        e.stopPropagation();
                                        setConfirmRemove(true);
                                    }}
                                    className="text-[10px] font-medium text-text-tertiary hover:text-red-400 px-1.5 py-0.5 rounded-md hover:bg-red-500/10 transition-colors cursor-pointer border-0 flex items-center gap-1"
                                >
                                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 shrink-0"></span>
                                    Installed
                                </button>
                            ) : (
                                <div className="flex items-center gap-1" onClick={(e) => e.stopPropagation()}>
                                    <button
                                        type="button"
                                        onClick={(e) => {
                                            e.stopPropagation();
                                            setConfirmRemove(false);
                                            onUninstall(lib.name);
                                        }}
                                        className="text-[10px] font-semibold text-white px-1.5 py-0.5 rounded-md bg-red-600 hover:bg-red-500 cursor-pointer border-0"
                                    >
                                        Remove
                                    </button>
                                    <button
                                        type="button"
                                        onClick={(e) => {
                                            e.stopPropagation();
                                            setConfirmRemove(false);
                                        }}
                                        className="text-[10px] text-text-secondary hover:text-text-primary px-1 py-0.5 rounded-md bg-white/5 hover:bg-white/10 cursor-pointer border-0"
                                    >
                                        Cancel
                                    </button>
                                </div>
                            )
                        ) : (
                            <button
                                type="button"
                                onClick={(e) => {
                                    e.stopPropagation();
                                    onInstall(lib.name);
                                }}
                                className="text-[10px] font-semibold text-white px-2 py-0.5 rounded-md bg-[#2563EB] hover:bg-[#1D4ED8] transition-colors shadow-sm cursor-pointer border-0"
                            >
                                Install
                            </button>
                        )}
                    </div>
                </div>

                {/* Minimal 2-line Description */}
                {lib.sentence && (
                    <p className="text-[10.5px] text-text-secondary/75 line-clamp-2 m-0 leading-snug">
                        {highlightText(lib.sentence)}
                    </p>
                )}

                {isBusy && progressMessage && (
                    <div className="mt-2 px-2 py-0.5 rounded bg-white/[0.04] text-[9.5px] font-mono text-primary truncate">
                        {progressMessage}
                    </div>
                )}
            </div>
        </div>
    );
});

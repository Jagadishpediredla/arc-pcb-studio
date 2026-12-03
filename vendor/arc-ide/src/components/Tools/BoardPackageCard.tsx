import React, { useState } from 'react';

export interface BoardPackageItem {
    id: string;
    name: string;
    author: string;
    installedVersion?: string | null;
    latestVersion: string;
    boards: Array<{ name: string; fqbn: string }>;
    deprecated?: boolean;
    website?: string | null;
    indexUrl?: string | null;
    isThirdParty?: boolean;
    urlConfigured?: boolean;
    category?: string | null;
}

interface BoardPackageCardProps {
    pkg: BoardPackageItem;
    searchQuery?: string;
    isBusy: boolean;
    progressMessage?: string | null;
    onInstall: (pkg: BoardPackageItem) => void;
    onUpgrade: (pkg: BoardPackageItem) => void;
    onUninstall: (pkg: BoardPackageItem) => void;
    onViewBoards?: (pkg: BoardPackageItem) => void;
}

export const BoardPackageCard: React.FC<BoardPackageCardProps> = React.memo(({
    pkg,
    searchQuery = '',
    isBusy,
    progressMessage,
    onInstall,
    onUpgrade,
    onUninstall,
    onViewBoards,
}) => {
    const [confirmRemove, setConfirmRemove] = useState(false);

    const installed = Boolean(pkg.installedVersion);
    const hasUpdate = Boolean(
        installed &&
        pkg.latestVersion &&
        pkg.latestVersion !== 'latest' &&
        pkg.installedVersion !== pkg.latestVersion
    );
    const boardCount = Array.isArray(pkg.boards) ? pkg.boards.length : 0;
    const displayName = pkg.name || (pkg.id ? pkg.id.split(':').pop() || pkg.id : 'Board Package');

    const highlightText = (text: string) => {
        const q = searchQuery.trim();
        if (!q || !text) return text;
        const escaped = q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const regex = new RegExp(`(${escaped})`, 'gi');
        const parts = text.split(regex);
        return parts.map((part, i) =>
            i % 2 === 1 ? (
                <mark key={i} className="bg-primary/25 text-primary rounded px-0.5">
                    {part}
                </mark>
            ) : (
                part
            )
        );
    };

    const handleTagToAi = () => {
        window.dispatchEvent(new CustomEvent('arc-open-chat'));
        requestAnimationFrame(() => {
            const ver = pkg.installedVersion || pkg.latestVersion || 'latest';
            window.dispatchEvent(
                new CustomEvent('mention-to-ai', {
                    detail: {
                        type: 'circuit-component',
                        label: `@${displayName}`,
                        content: `Board Package: ${displayName} (${pkg.id}) (v${ver})\n[Tools: manage_arduino_board, arduino_cli]`,
                        source: 'hardware-manager',
                        icon: 'developer_board',
                        color: '#38BDF8',
                        metadata: {
                            source: 'hardware-manager',
                            packageId: pkg.id,
                            packageName: displayName,
                            version: ver,
                            tools: ['manage_arduino_board', 'arduino_cli'],
                        },
                    },
                })
            );
            window.dispatchEvent(new CustomEvent('arc-focus-chat-input'));
        });
    };

    return (
        <div
            onClick={() => onViewBoards?.(pkg)}
            className={`group relative flex flex-col justify-between rounded-xl p-3.5 transition-all duration-200 cursor-pointer bg-card border-0 hover:bg-elevated hover:-translate-y-[1px] w-full ${
                installed ? 'shadow-lg shadow-black/40 ring-1 ring-primary/20' : 'shadow-md shadow-black/30'
            }`}
        >
            {/* Top Row: Icon + Title + Hover @ Tag + Action */}
            <div className="flex items-center gap-2.5">
                <div
                    className={`w-9 h-9 rounded-lg flex items-center justify-center shrink-0 ${
                        installed ? 'bg-primary/15 text-primary' : 'bg-white/5 text-text-tertiary'
                    }`}
                >
                    <span className="material-symbols-outlined text-[20px]">developer_board</span>
                </div>

                <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2 min-w-0">
                        <h3 className="font-semibold text-text-primary text-[13px] truncate" title={displayName}>
                            {highlightText(displayName)}
                        </h3>
                        {installed && pkg.installedVersion && (
                            <span className="text-[9px] bg-white/10 text-text-tertiary px-1.5 py-0.5 rounded font-sans shrink-0 tabular-nums">
                                v{pkg.installedVersion}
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
                    className="opacity-0 group-hover:opacity-100 transition-opacity w-6 h-6 rounded-md flex items-center justify-center text-text-tertiary hover:text-sky-400 hover:bg-white/10 shrink-0 cursor-pointer border-0"
                >
                    <span className="material-symbols-outlined text-[14px]">alternate_email</span>
                </button>

                <div
                    className="shrink-0 flex items-center gap-1.5 ml-1"
                    onClick={(e) => e.stopPropagation()}
                >
                    {isBusy ? (
                        <div className="flex items-center gap-1.5 text-[10px] font-medium text-text-secondary px-2.5 py-1 rounded-lg bg-white/5">
                            <span className="material-symbols-outlined text-[13px] animate-spin text-primary">
                                progress_activity
                            </span>
                            <span>Working</span>
                        </div>
                    ) : hasUpdate ? (
                        <button
                            type="button"
                            onClick={() => onUpgrade(pkg)}
                            className="text-[10px] font-semibold text-white px-2.5 py-1 rounded-lg bg-[#D97706] hover:bg-[#B45309] transition-colors shadow-sm cursor-pointer border-0"
                        >
                            Update
                        </button>
                    ) : installed ? (
                        !confirmRemove ? (
                            <button
                                type="button"
                                onClick={() => setConfirmRemove(true)}
                                className="text-[10px] font-medium text-red-400 hover:text-white px-2.5 py-1 rounded-lg bg-red-500/10 hover:bg-red-500 transition-colors cursor-pointer border-0"
                            >
                                Uninstall
                            </button>
                        ) : (
                            <div className="flex items-center gap-1">
                                <button
                                    type="button"
                                    onClick={() => {
                                        setConfirmRemove(false);
                                        onUninstall(pkg);
                                    }}
                                    className="text-[10px] font-semibold text-white px-2 py-1 rounded-lg bg-red-600 hover:bg-red-500 cursor-pointer border-0"
                                >
                                    Confirm
                                </button>
                                <button
                                    type="button"
                                    onClick={() => setConfirmRemove(false)}
                                    className="text-[10px] text-text-secondary hover:text-text-primary px-1.5 py-1 rounded-lg bg-white/5 hover:bg-white/10 cursor-pointer border-0"
                                >
                                    Cancel
                                </button>
                            </div>
                        )
                    ) : (
                        <button
                            type="button"
                            onClick={() => onInstall(pkg)}
                            className="text-[10px] font-semibold text-white px-3 py-1 rounded-lg bg-[#2563EB] hover:bg-[#1D4ED8] transition-colors shadow-sm cursor-pointer border-0"
                        >
                            Install
                        </button>
                    )}
                </div>
            </div>

            {/* Middle Row: Minimal Author & Board Count */}
            <div className="flex items-center justify-between gap-3 text-[11px] text-text-tertiary my-2.5 px-0.5">
                <span className="flex items-center gap-1.5 truncate min-w-0">
                    <span className="material-symbols-outlined text-[13px] shrink-0">person</span>
                    <span className="truncate">{pkg.author || 'Arduino'}</span>
                </span>
                <span className="flex items-center gap-1.5 shrink-0 whitespace-nowrap font-medium text-text-secondary tabular-nums">
                    <span className="material-symbols-outlined text-[13px]">grid_view</span>
                    <span>
                        {boardCount} {boardCount === 1 ? 'board' : 'boards'}
                    </span>
                </span>
            </div>

            {/* Live Progress Line (only when actively installing/updating) */}
            {isBusy && progressMessage && (
                <div className="mb-2 px-2.5 py-1 rounded-md bg-white/[0.04] text-[10px] font-mono text-primary truncate">
                    {progressMessage}
                </div>
            )}

            {/* Bottom Row: Details & Active Status */}
            <div className="flex items-center justify-between pt-2 border-t border-white/[0.04]">
                <button
                    type="button"
                    onClick={(e) => {
                        e.stopPropagation();
                        onViewBoards?.(pkg);
                    }}
                    className="text-[11px] text-text-tertiary hover:text-primary transition-colors flex items-center gap-1 bg-transparent border-0 p-0 cursor-pointer"
                >
                    Details
                    <span className="material-symbols-outlined text-[12px]">arrow_forward</span>
                </button>

                {hasUpdate ? (
                    <span className="text-[10px] text-amber-400/90 font-medium tabular-nums">
                        v{pkg.latestVersion} available
                    </span>
                ) : installed ? (
                    <span className="flex items-center gap-1 text-[11px] text-emerald-400 font-medium">
                        <span className="material-symbols-outlined text-xs">check_circle</span>
                        Active
                    </span>
                ) : pkg.latestVersion && pkg.latestVersion !== 'latest' ? (
                    <span className="text-[10px] text-text-tertiary tabular-nums">v{pkg.latestVersion}</span>
                ) : null}
            </div>
        </div>
    );
});

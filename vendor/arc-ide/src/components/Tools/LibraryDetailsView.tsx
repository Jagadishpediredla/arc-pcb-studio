import React, { useState, useEffect } from 'react';
import { toast } from 'sonner';
import { localADK } from '../../services/local_adk';
import { LibraryCardItem } from './LibraryCard';

interface LibraryDetailsViewProps {
    lib: LibraryCardItem;
    isInstalled: boolean;
    installedVersion?: string;
    availableVersion?: string;
    isBusy: boolean;
    progressMessage?: string | null;
    onBack: () => void;
    onInstall: (name: string, version?: string) => void;
    onUpgrade: (name: string) => void;
    onUninstall: (name: string) => void;
}

interface ReleaseInfo {
    version: string;
    author?: string;
    maintainer?: string;
    sentence?: string;
    paragraph?: string;
    website?: string;
    category?: string;
    architectures?: string[];
    license?: string;
    resources?: {
        size?: number;
        url?: string;
    };
    dependencies?: Array<{ name: string; version?: string }>;
}

function cleanAuthor(raw?: string): string {
    if (!raw) return 'Arduino Community';
    return raw.replace(/<[^>]*>/g, '').trim() || 'Arduino Community';
}

function getCategoryIcon(category: string): string {
    const cat = (category || '').toLowerCase();
    if (cat.includes('communication') || cat.includes('wifi') || cat.includes('bluetooth')) return 'wifi';
    if (cat.includes('display') || cat.includes('lcd') || cat.includes('oled')) return 'monitor';
    if (cat.includes('sensor')) return 'sensors';
    if (cat.includes('motor') || cat.includes('servo') || cat.includes('actuator') || cat.includes('device')) return 'memory';
    if (cat.includes('signal')) return 'graphic_eq';
    if (cat.includes('data') || cat.includes('storage')) return 'storage';
    if (cat.includes('timing') || cat.includes('rtc')) return 'schedule';
    return 'extension';
}

function formatBytes(bytes?: number): string {
    if (!bytes || bytes <= 0) return '';
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export const LibraryDetailsView: React.FC<LibraryDetailsViewProps> = ({
    lib,
    isInstalled,
    installedVersion,
    availableVersion,
    isBusy,
    progressMessage,
    onBack,
    onInstall,
    onUpgrade,
    onUninstall,
}) => {
    const [confirmRemove, setConfirmRemove] = useState(false);
    const [loadingDetails, setLoadingDetails] = useState(false);
    const [detailedData, setDetailedData] = useState<any | null>(null);
    const [copiedHeader, setCopiedHeader] = useState(false);
    const [activeVersionTab, setActiveVersionTab] = useState<'all' | 'recent'>('recent');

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
    const category = lib.category || detailedData?.category || 'Library';

    useEffect(() => {
        let cancelled = false;
        setLoadingDetails(true);
        void localADK.getLibraryDetails(lib.name)
            .then((res) => {
                if (!cancelled) setDetailedData(res);
            })
            .catch(() => {})
            .finally(() => {
                if (!cancelled) setLoadingDetails(false);
            });
        return () => {
            cancelled = true;
        };
    }, [lib.name]);

    const latestRelease: ReleaseInfo | null = detailedData?.latest || (detailedData?.releases ? detailedData.releases[effectiveLatestVer || ''] : null) || null;
    const allVersions: string[] = Array.isArray(detailedData?.available_versions)
        ? [...detailedData.available_versions].reverse()
        : detailedData?.releases
        ? Object.keys(detailedData.releases).reverse()
        : effectiveLatestVer ? [effectiveLatestVer] : [];

    const displayedVersions = activeVersionTab === 'recent' ? allVersions.slice(0, 10) : allVersions;

    const fullParagraph = latestRelease?.paragraph || lib.paragraph || lib.sentence || '';
    const websiteUrl = latestRelease?.website || lib.website || '';
    const license = latestRelease?.license || (detailedData as any)?.license || '';
    const architectures = latestRelease?.architectures || lib.architectures || ['*'];
    const primaryInclude = `${lib.name.replace(/\s+/g, '_')}.h`;

    const handleCopyHeader = () => {
        void navigator.clipboard.writeText(`#include <${primaryInclude}>`);
        setCopiedHeader(true);
        toast.success(`Copied #include <${primaryInclude}>`);
        setTimeout(() => setCopiedHeader(false), 2000);
    };

    const handleTagToAi = () => {
        window.dispatchEvent(new CustomEvent('arc-open-chat'));
        requestAnimationFrame(() => {
            const ver = effectiveInstalledVer || effectiveLatestVer || 'latest';
            window.dispatchEvent(
                new CustomEvent('mention-to-ai', {
                    detail: {
                        type: 'circuit-component',
                        label: `@${lib.name}`,
                        content: `Library: ${lib.name} (v${ver})\n[Tools: manage_arduino_library, arduino_cli]`,
                        source: 'hardware-manager',
                        icon: 'extension',
                        color: '#38BDF8',
                        metadata: {
                            source: 'hardware-manager',
                            library: lib.name,
                            version: ver,
                            tools: ['manage_arduino_library', 'arduino_cli'],
                        },
                    },
                })
            );
            window.dispatchEvent(new CustomEvent('arc-focus-chat-input'));
        });
    };

    const handleOpenWebsite = (url: string) => {
        if (!url) return;
        try {
            void import('@tauri-apps/plugin-opener')
                .then((m) => m.open(url))
                .catch(() => window.open(url, '_blank', 'noopener,noreferrer'));
        } catch {
            window.open(url, '_blank', 'noopener,noreferrer');
        }
    };

    return (
        <div className="h-full flex flex-col bg-app text-text-primary overflow-hidden select-none">
            {/* Top Navigation & Actions Bar */}
            <div className="shrink-0 flex items-center justify-between gap-3 p-4 border-b border-white/[0.04] bg-[#161B24]/40">
                <div className="flex items-center gap-3 min-w-0">
                    <button
                        type="button"
                        onClick={onBack}
                        aria-label="Back to libraries"
                        className="w-8 h-8 rounded-lg flex items-center justify-center bg-white/5 hover:bg-white/10 text-text-secondary hover:text-text-primary transition-colors cursor-pointer border-0 shrink-0"
                    >
                        <span className="material-symbols-outlined text-[18px]">arrow_back</span>
                    </button>

                    <div className="w-10 h-10 rounded-xl bg-primary/15 text-primary flex items-center justify-center shrink-0">
                        <span className="material-symbols-outlined text-[22px]">{getCategoryIcon(category)}</span>
                    </div>

                    <div className="min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                            <h2 className="font-semibold text-base text-text-primary truncate">{lib.name}</h2>
                            {effectiveInstalledVer && (
                                <span className="text-[10px] bg-emerald-500/20 text-emerald-400 px-2 py-0.5 rounded-full font-medium">
                                    Installed v{effectiveInstalledVer}
                                </span>
                            )}
                            {hasUpdate && (
                                <span className="text-[10px] bg-amber-500/20 text-amber-400 px-2 py-0.5 rounded-full font-medium">
                                    v{effectiveLatestVer} available
                                </span>
                            )}
                        </div>
                        <div className="text-xs text-text-tertiary truncate mt-0.5 flex items-center gap-2">
                            <span>{cleanAuthor(lib.author || latestRelease?.author)}</span>
                            {category && <span>• {category}</span>}
                        </div>
                    </div>
                </div>

                {/* Main Action Buttons */}
                <div className="flex items-center gap-2 shrink-0">
                    <button
                        type="button"
                        onClick={handleTagToAi}
                        className="h-8 px-2.5 rounded-lg bg-sky-500/10 hover:bg-sky-500/20 text-sky-400 text-xs font-medium transition-colors cursor-pointer border-0 flex items-center gap-1.5"
                        title="Tag to AI chat"
                    >
                        <span className="material-symbols-outlined text-[15px]">alternate_email</span>
                        <span>Ask AI</span>
                    </button>

                    {isBusy ? (
                        <div className="flex items-center gap-2 px-3 py-1.5 rounded-lg bg-white/5 text-xs text-text-secondary">
                            <span className="material-symbols-outlined text-[16px] animate-spin text-primary">
                                progress_activity
                            </span>
                            <span>{progressMessage || 'Working...'}</span>
                        </div>
                    ) : hasUpdate ? (
                        <>
                            <button
                                type="button"
                                onClick={() => onUpgrade(lib.name)}
                                className="h-8 px-3.5 rounded-lg bg-[#D97706] hover:bg-[#B45309] text-white text-xs font-semibold transition-colors cursor-pointer border-0 shadow-sm flex items-center gap-1.5"
                            >
                                <span className="material-symbols-outlined text-[16px]">upgrade</span>
                                Update to v{effectiveLatestVer}
                            </button>
                            <button
                                type="button"
                                onClick={() => onUninstall(lib.name)}
                                className="h-8 px-3 rounded-lg bg-red-500/10 hover:bg-red-500/20 text-red-400 text-xs font-medium transition-colors cursor-pointer border-0"
                            >
                                Uninstall
                            </button>
                        </>
                    ) : isInstalled ? (
                        !confirmRemove ? (
                            <button
                                type="button"
                                onClick={() => setConfirmRemove(true)}
                                className="h-8 px-3 rounded-lg bg-red-500/10 hover:bg-red-500/20 text-red-400 text-xs font-medium transition-colors cursor-pointer border-0 flex items-center gap-1.5"
                            >
                                <span className="material-symbols-outlined text-[16px]">delete</span>
                                Uninstall
                            </button>
                        ) : (
                            <div className="flex items-center gap-1.5 bg-red-950/40 p-1 rounded-lg">
                                <button
                                    type="button"
                                    onClick={() => {
                                        setConfirmRemove(false);
                                        onUninstall(lib.name);
                                    }}
                                    className="h-7 px-3 rounded-md bg-red-600 hover:bg-red-500 text-white text-xs font-semibold cursor-pointer border-0"
                                >
                                    Confirm
                                </button>
                                <button
                                    type="button"
                                    onClick={() => setConfirmRemove(false)}
                                    className="h-7 px-2 rounded-md bg-white/5 hover:bg-white/10 text-text-secondary text-xs cursor-pointer border-0"
                                >
                                    Cancel
                                </button>
                            </div>
                        )
                    ) : (
                        <button
                            type="button"
                            onClick={() => onInstall(lib.name)}
                            className="h-8 px-4 rounded-lg bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-xs font-semibold transition-colors cursor-pointer border-0 shadow-sm flex items-center gap-1.5"
                        >
                            <span className="material-symbols-outlined text-[16px]">download</span>
                            Install Latest {effectiveLatestVer ? `(v${effectiveLatestVer})` : ''}
                        </button>
                    )}
                </div>
            </div>

            {/* Scrollable Details Body */}
            <div className="flex-1 overflow-y-auto p-5 custom-scrollbar space-y-5">
                {/* 1. Overview Card */}
                <div className="p-4 rounded-xl bg-card border-0 shadow-md shadow-black/30">
                    <h3 className="text-xs font-semibold text-text-tertiary uppercase tracking-wider mb-2">Description</h3>
                    <p className="text-sm text-text-primary leading-relaxed font-normal mb-3">
                        {lib.sentence}
                    </p>
                    {fullParagraph && fullParagraph !== lib.sentence && (
                        <p className="text-xs text-text-secondary/90 leading-relaxed font-normal">
                            {fullParagraph}
                        </p>
                    )}
                </div>

                {/* 2. Key Metadata & Quick Actions */}
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3.5">
                    {/* Header Include Card */}
                    <div className="p-3.5 rounded-xl bg-card border-0 shadow-md shadow-black/30 flex flex-col justify-between gap-2">
                        <div>
                            <span className="text-[11px] font-medium text-text-tertiary block mb-1">Header Include</span>
                            <code className="text-xs font-mono text-primary bg-black/30 px-2 py-1 rounded block truncate">
                                #include &lt;{primaryInclude}&gt;
                            </code>
                        </div>
                        <button
                            type="button"
                            onClick={handleCopyHeader}
                            className="self-start text-[11px] text-text-secondary hover:text-text-primary flex items-center gap-1 bg-white/5 hover:bg-white/10 px-2 py-1 rounded-md transition-colors cursor-pointer border-0 mt-1"
                        >
                            <span className="material-symbols-outlined text-[13px]">
                                {copiedHeader ? 'check' : 'content_copy'}
                            </span>
                            {copiedHeader ? 'Copied' : 'Copy Include'}
                        </button>
                    </div>

                    {/* Author & Maintainer Card */}
                    <div className="p-3.5 rounded-xl bg-card border-0 shadow-md shadow-black/30">
                        <span className="text-[11px] font-medium text-text-tertiary block mb-1">Author & Maintainer</span>
                        <div className="text-xs text-text-primary font-medium truncate">
                            {cleanAuthor(lib.author || latestRelease?.author)}
                        </div>
                        {latestRelease?.maintainer && latestRelease.maintainer !== lib.author && (
                            <div className="text-[11px] text-text-tertiary truncate mt-0.5">
                                Maintainer: {cleanAuthor(latestRelease.maintainer)}
                            </div>
                        )}
                        {license && (
                            <div className="text-[10px] text-text-tertiary mt-2 flex items-center gap-1">
                                <span className="material-symbols-outlined text-[12px]">verified</span>
                                License: {license}
                            </div>
                        )}
                    </div>

                    {/* Website / Repository Card */}
                    <div className="p-3.5 rounded-xl bg-card border-0 shadow-md shadow-black/30 flex flex-col justify-between">
                        <div>
                            <span className="text-[11px] font-medium text-text-tertiary block mb-1">Official Links</span>
                            <div className="text-xs text-text-primary font-medium truncate">
                                {websiteUrl ? websiteUrl.replace(/^https?:\/\//i, '') : 'Arduino Library Registry'}
                            </div>
                        </div>
                        {websiteUrl && (
                            <button
                                type="button"
                                onClick={() => handleOpenWebsite(websiteUrl)}
                                className="self-start text-[11px] text-primary hover:underline flex items-center gap-1 bg-transparent border-0 p-0 cursor-pointer mt-2"
                            >
                                Open Website
                                <span className="material-symbols-outlined text-[13px]">open_in_new</span>
                            </button>
                        )}
                    </div>
                </div>

                {/* 3. Architectures Supported */}
                <div className="p-4 rounded-xl bg-card border-0 shadow-md shadow-black/30">
                    <h3 className="text-xs font-semibold text-text-tertiary uppercase tracking-wider mb-2.5">
                        Supported Architectures
                    </h3>
                    <div className="flex flex-wrap gap-1.5">
                        {architectures.map((arch, idx) => (
                            <span
                                key={`${arch}-${idx}`}
                                className="text-xs font-mono px-2.5 py-1 rounded-lg bg-[#1E2430] text-slate-200"
                            >
                                {arch === '*' ? 'All Architectures (*)' : arch}
                            </span>
                        ))}
                    </div>
                </div>

                {/* 4. Version History & Release Matrix */}
                <div className="p-4 rounded-xl bg-card border-0 shadow-md shadow-black/30">
                    <div className="flex items-center justify-between mb-3">
                        <div className="flex items-center gap-2">
                            <h3 className="text-xs font-semibold text-text-tertiary uppercase tracking-wider">
                                Releases & Versions ({allVersions.length})
                            </h3>
                            {loadingDetails && (
                                <span className="material-symbols-outlined text-[14px] animate-spin text-primary">
                                    progress_activity
                                </span>
                            )}
                        </div>

                        {allVersions.length > 10 && (
                            <div className="flex items-center p-0.5 rounded-lg bg-white/5">
                                <button
                                    type="button"
                                    onClick={() => setActiveVersionTab('recent')}
                                    className={`px-2 py-0.5 rounded text-[11px] font-medium border-0 cursor-pointer ${
                                        activeVersionTab === 'recent' ? 'bg-primary/20 text-primary' : 'text-text-tertiary'
                                    }`}
                                >
                                    Recent (10)
                                </button>
                                <button
                                    type="button"
                                    onClick={() => setActiveVersionTab('all')}
                                    className={`px-2 py-0.5 rounded text-[11px] font-medium border-0 cursor-pointer ${
                                        activeVersionTab === 'all' ? 'bg-primary/20 text-primary' : 'text-text-tertiary'
                                    }`}
                                >
                                    All ({allVersions.length})
                                </button>
                            </div>
                        )}
                    </div>

                    {displayedVersions.length > 0 ? (
                        <div className="divide-y divide-white/[0.04]">
                            {displayedVersions.map((ver) => {
                                const isCurrent = effectiveInstalledVer === ver;
                                const rel = detailedData?.releases?.[ver];
                                return (
                                    <div
                                        key={ver}
                                        className="py-2.5 flex items-center justify-between gap-3 text-xs"
                                    >
                                        <div className="flex items-center gap-2 min-w-0">
                                            <span className="font-semibold text-text-primary tabular-nums">
                                                v{ver}
                                            </span>
                                            {isCurrent && (
                                                <span className="text-[10px] text-emerald-400 bg-emerald-500/15 px-2 py-0.5 rounded-full font-medium flex items-center gap-1">
                                                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-400"></span>
                                                    Current
                                                </span>
                                            )}
                                            {ver === effectiveLatestVer && !isCurrent && (
                                                <span className="text-[10px] text-primary bg-primary/15 px-2 py-0.5 rounded-full font-medium">
                                                    Latest
                                                </span>
                                            )}
                                            {rel?.resources?.size && (
                                                <span className="text-[10px] text-text-tertiary tabular-nums hidden sm:inline">
                                                    {formatBytes(rel.resources.size)}
                                                </span>
                                            )}
                                        </div>

                                        <div>
                                            {isCurrent ? (
                                                <span className="text-[11px] text-text-tertiary">Active</span>
                                            ) : (
                                                <button
                                                    type="button"
                                                    onClick={() => onInstall(lib.name, ver)}
                                                    disabled={isBusy}
                                                    className="text-[11px] font-medium text-text-secondary hover:text-text-primary bg-white/5 hover:bg-white/10 px-2.5 py-1 rounded-lg transition-colors cursor-pointer border-0 disabled:opacity-50"
                                                >
                                                    {isInstalled ? `Switch to v${ver}` : `Install v${ver}`}
                                                </button>
                                            )}
                                        </div>
                                    </div>
                                );
                            })}
                        </div>
                    ) : (
                        <div className="text-xs text-text-tertiary py-3">No version history available</div>
                    )}
                </div>
            </div>
        </div>
    );
};

import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { listen } from '@tauri-apps/api/event';
import { toast } from 'sonner';
import { localADK } from '../../services/local_adk';
import { InlineTooltip } from '../Common/InlineTooltip';
import { LibraryCard, LibraryCardItem } from './LibraryCard';
import { LibraryDetailsView } from './LibraryDetailsView';

interface LibraryManagerProps {
    searchQuery?: string;
    onSearchChange?: (query: string) => void;
    initialData?: any[];
    initialInstalledLibraries?: any[];
}

type LibraryTab = 'all' | 'installed' | 'updatable';
const PAGE_SIZE = 40;

export const LibraryManager: React.FC<LibraryManagerProps> = ({
    searchQuery = '',
    onSearchChange,
    initialData = [],
    initialInstalledLibraries = [],
}) => {
    const [activeTab, setActiveTab] = useState<LibraryTab>('all');
    const [localSearch, setLocalSearch] = useState(searchQuery);
    const [libraries, setLibraries] = useState<LibraryCardItem[]>(() =>
        Array.isArray(initialData) && initialData.length > 0 ? initialData : localADK.getStoredPreviewLibraries()
    );
    const [installedLibs, setInstalledLibs] = useState<LibraryCardItem[]>(() =>
        Array.isArray(initialInstalledLibraries) && initialInstalledLibraries.length > 0
            ? initialInstalledLibraries
            : localADK.getStoredInstalledLibraries()
    );

    const [loading, setLoading] = useState(false);
    const [loadingMore, setLoadingMore] = useState(false);
    const [hasMore, setHasMore] = useState(true);
    const [offset, setOffset] = useState(0);
    const [syncingIndex, setSyncingIndex] = useState(false);
    const [busyLibName, setBusyLibName] = useState<string | null>(null);
    const [progressMsg, setProgressMsg] = useState<string | null>(null);
    const [showGitBar, setShowGitBar] = useState(false);
    const [gitUrl, setGitUrl] = useState('');
    const [selectedLib, setSelectedLib] = useState<LibraryCardItem | null>(null);

    useEffect(() => {
        setLocalSearch(searchQuery);
    }, [searchQuery]);

    const loadInstalled = useCallback(async () => {
        try {
            const list = await localADK.getInstalledLibrariesDetailed();
            if (Array.isArray(list)) {
                setInstalledLibs(list);
            }
        } catch {}
    }, []);

    const searchIndex = useCallback(async (query: string, nextOffset: number, append: boolean) => {
        if (append) setLoadingMore(true);
        else setLoading(true);
        try {
            const res = await localADK.searchLibraries(query, { limit: PAGE_SIZE, offset: nextOffset });
            const items = Array.isArray(res) ? res : [];
            setHasMore(items.length >= PAGE_SIZE);
            setOffset(nextOffset + items.length);
            setLibraries((prev) => (append ? [...prev, ...items] : items));
        } finally {
            setLoading(false);
            setLoadingMore(false);
        }
    }, []);

    useEffect(() => {
        void loadInstalled();
    }, [loadInstalled]);

    useEffect(() => {
        const timer = setTimeout(() => {
            void searchIndex(localSearch, 0, false);
        }, 200);
        return () => clearTimeout(timer);
    }, [localSearch, searchIndex]);

    useEffect(() => {
        let disposed = false;
        let unlisten: (() => void) | null = null;
        void listen<string>('download-progress', (ev) => {
            if (!disposed && typeof ev.payload === 'string' && ev.payload.trim()) {
                setProgressMsg(ev.payload.trim());
            }
        }).then((fn) => {
            if (disposed) fn();
            else unlisten = fn;
        });
        return () => {
            disposed = true;
            if (unlisten) unlisten();
        };
    }, []);

    const installedMap = useMemo(() => {
        const map = new Map<string, LibraryCardItem>();
        installedLibs.forEach((l) => {
            if (l?.name) map.set(l.name.toLowerCase(), l);
        });
        return map;
    }, [installedLibs]);

    const updatableLibs = useMemo(() => {
        return installedLibs.filter((l) => {
            const inst = l.installedVersion || l.version;
            const avail = l.availableVersion;
            return Boolean(inst && avail && avail !== 'latest' && inst !== 'latest' && inst !== avail);
        });
    }, [installedLibs]);

    const visibleItems = useMemo(() => {
        const q = localSearch.trim().toLowerCase();
        if (activeTab === 'installed') {
            return installedLibs.filter(
                (l) =>
                    !q ||
                    l.name.toLowerCase().includes(q) ||
                    (l.sentence || '').toLowerCase().includes(q) ||
                    (l.author || '').toLowerCase().includes(q)
            );
        }
        if (activeTab === 'updatable') {
            return updatableLibs.filter((l) => !q || l.name.toLowerCase().includes(q));
        }
        return libraries;
    }, [activeTab, libraries, installedLibs, updatableLibs, localSearch]);

    const handleInstall = useCallback(async (name: string) => {
        setBusyLibName(name);
        setProgressMsg(`Installing ${name}...`);
        try {
            const res = await localADK.installLibrary(name);
            if (res.toLowerCase().startsWith('error:')) {
                toast.error(res);
            } else {
                toast.success(`Installed ${name}`);
                await loadInstalled();
            }
        } finally {
            setBusyLibName(null);
            setProgressMsg(null);
        }
    }, [loadInstalled]);

    const handleUpgrade = useCallback(async (name?: string) => {
        setBusyLibName(name || '__all__');
        setProgressMsg(name ? `Updating ${name}...` : 'Updating all libraries...');
        try {
            const res = await localADK.upgradeLibraries(name);
            if (res.toLowerCase().startsWith('error:')) {
                toast.error(res);
            } else {
                toast.success(name ? `Updated ${name}` : 'All libraries updated');
                await loadInstalled();
            }
        } finally {
            setBusyLibName(null);
            setProgressMsg(null);
        }
    }, [loadInstalled]);

    const handleUninstall = useCallback(async (name: string) => {
        setBusyLibName(name);
        try {
            const res = await localADK.uninstallLibrary(name);
            if (res.toLowerCase().startsWith('error:')) {
                toast.error(res);
            } else {
                toast.success(`Removed ${name}`);
                await loadInstalled();
            }
        } finally {
            setBusyLibName(null);
        }
    }, [loadInstalled]);

    const handleSyncIndex = async () => {
        setSyncingIndex(true);
        try {
            const res = await localADK.updateLibraryIndex();
            if (res.toLowerCase().startsWith('error:')) {
                toast.error(res);
            } else {
                toast.success('Library index synced');
                await Promise.all([loadInstalled(), searchIndex(localSearch, 0, false)]);
            }
        } finally {
            setSyncingIndex(false);
        }
    };

    const handleInstallZip = async () => {
        try {
            const { open } = await import('@tauri-apps/plugin-dialog');
            const selected = await open({
                title: 'Select Arduino Library ZIP',
                filters: [{ name: 'ZIP files', extensions: ['zip'] }],
                multiple: false,
            });
            if (!selected || typeof selected !== 'string') return;
            setBusyLibName('__zip__');
            const res = await localADK.installLibraryZip(selected);
            if (res.success) {
                toast.success('Library installed from ZIP');
                await loadInstalled();
            } else {
                toast.error(res.stderr?.split(/\r?\n/)[0] || 'ZIP install failed');
            }
        } catch (err: any) {
            toast.error(`ZIP install error: ${err?.message || err}`);
        } finally {
            setBusyLibName(null);
        }
    };

    const handleInstallGit = async () => {
        const trimmed = gitUrl.trim();
        if (!trimmed) return;
        setBusyLibName('__git__');
        try {
            const res = await localADK.installLibraryGit(trimmed);
            if (res.success) {
                toast.success('Library installed from Git');
                setGitUrl('');
                setShowGitBar(false);
                await loadInstalled();
            } else {
                toast.error(res.stderr?.split(/\r?\n/)[0] || 'Git install failed');
            }
        } catch (err: any) {
            toast.error(`Git install error: ${err?.message || err}`);
        } finally {
            setBusyLibName(null);
        }
    };

    const selectedInst = selectedLib ? installedMap.get(selectedLib.name.toLowerCase()) : undefined;
    const selectedIsInst = selectedLib ? Boolean(selectedInst || selectedLib.installed) : false;
    const selectedIsBusy = selectedLib
        ? busyLibName === selectedLib.name || busyLibName === '__all__'
        : false;

    return (
        <div className="h-full flex flex-col bg-app text-text-primary overflow-hidden relative">
            {selectedLib && (
                <div className="h-full flex flex-col">
                    <LibraryDetailsView
                        lib={selectedLib}
                        isInstalled={selectedIsInst}
                        installedVersion={
                            selectedInst?.installedVersion || selectedInst?.version || selectedLib.installedVersion
                        }
                        availableVersion={selectedInst?.availableVersion || selectedLib.availableVersion}
                        isBusy={selectedIsBusy}
                        progressMessage={selectedIsBusy ? progressMsg : null}
                        onBack={() => setSelectedLib(null)}
                        onInstall={handleInstall}
                        onUpgrade={handleUpgrade}
                        onUninstall={handleUninstall}
                    />
                </div>
            )}

            <div className={selectedLib ? 'hidden' : 'h-full flex flex-col overflow-hidden'}>
            {/* Classic Clean Toolbar Header */}
            <div className="shrink-0 p-4 pb-2 space-y-2.5">
                <div className="flex items-center gap-3 flex-wrap">
                    {/* Segmented Filter Tabs */}
                    <div className="flex items-center p-1 rounded-lg bg-white/5 shrink-0">
                        {(
                            [
                                ['all', 'All'],
                                ['installed', `Installed (${installedLibs.length})`],
                                ['updatable', `Updatable (${updatableLibs.length})`],
                            ] as Array<[LibraryTab, string]>
                        ).map(([tab, label]) => (
                            <button
                                key={tab}
                                type="button"
                                onClick={() => setActiveTab(tab)}
                                className={`px-3.5 h-7 flex items-center rounded-md text-xs font-medium transition-all cursor-pointer border-0 whitespace-nowrap tabular-nums ${
                                    activeTab === tab
                                        ? 'bg-primary/20 text-primary'
                                        : 'bg-transparent text-text-secondary hover:text-text-primary'
                                }`}
                            >
                                {label}
                            </button>
                        ))}
                    </div>

                    {/* Search Bar */}
                    <div className="relative flex-1 min-w-[200px] h-9">
                        <span className="material-symbols-outlined absolute left-3 top-1/2 -translate-y-1/2 text-text-tertiary text-sm pointer-events-none">
                            search
                        </span>
                        <input
                            type="text"
                            value={localSearch}
                            onChange={(e) => {
                                setLocalSearch(e.target.value);
                                onSearchChange?.(e.target.value);
                            }}
                            onKeyDown={(e) => {
                                if (e.key === 'Enter') {
                                    if (e.nativeEvent?.isComposing || (e as any).keyCode === 229) return;
                                    e.preventDefault();
                                    void searchIndex(localSearch, 0, false);
                                }
                            }}
                            placeholder="Search libraries..."
                            className="w-full h-full bg-white/5 rounded-lg pl-9 pr-8 text-xs text-text-primary focus:bg-white/10 outline-none transition-all placeholder:text-text-tertiary/70 border-0"
                        />
                        {localSearch && (
                            <button
                                type="button"
                                aria-label="Clear search"
                                onClick={() => {
                                    setLocalSearch('');
                                    onSearchChange?.('');
                                }}
                                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-text-tertiary hover:text-text-primary transition-colors bg-transparent border-0 p-0 cursor-pointer flex items-center"
                            >
                                <span className="material-symbols-outlined text-xs">close</span>
                            </button>
                        )}
                    </div>

                    {/* Compact Utility Actions */}
                    <div className="flex items-center gap-1.5 shrink-0">
                        <InlineTooltip label="Install library from .ZIP file" side="bottom">
                            <button
                                type="button"
                                aria-label="Install library from ZIP"
                                onClick={handleInstallZip}
                                disabled={busyLibName !== null}
                                className="h-9 px-2.5 rounded-lg bg-white/5 hover:bg-white/10 text-xs text-text-secondary hover:text-text-primary transition-colors flex items-center gap-1.5 cursor-pointer border-0 disabled:opacity-50"
                            >
                                <span className="material-symbols-outlined text-[15px]">folder_zip</span>
                                <span className="hidden xl:inline">ZIP</span>
                            </button>
                        </InlineTooltip>

                        <InlineTooltip label="Install library from Git URL" side="bottom">
                            <button
                                type="button"
                                aria-label="Install library from Git URL"
                                onClick={() => setShowGitBar((v) => !v)}
                                className={`h-9 px-2.5 rounded-lg text-xs transition-colors flex items-center gap-1.5 cursor-pointer border-0 ${
                                    showGitBar
                                        ? 'bg-primary/20 text-primary'
                                        : 'bg-white/5 hover:bg-white/10 text-text-secondary hover:text-text-primary'
                                }`}
                            >
                                <span className="material-symbols-outlined text-[15px]">code</span>
                                <span className="hidden xl:inline">Git</span>
                            </button>
                        </InlineTooltip>

                        <InlineTooltip label="Sync library index" side="bottom">
                            <button
                                type="button"
                                aria-label="Sync library index"
                                onClick={handleSyncIndex}
                                disabled={syncingIndex}
                                className="h-9 w-9 rounded-lg bg-white/5 hover:bg-white/10 text-text-secondary hover:text-text-primary transition-colors flex items-center justify-center cursor-pointer border-0 disabled:opacity-50"
                            >
                                <span
                                    className={`material-symbols-outlined text-[16px] ${
                                        syncingIndex ? 'animate-spin text-primary' : ''
                                    }`}
                                >
                                    sync
                                </span>
                            </button>
                        </InlineTooltip>

                        {updatableLibs.length > 0 && (
                            <button
                                type="button"
                                onClick={() => void handleUpgrade()}
                                disabled={busyLibName !== null}
                                className="h-9 px-3 rounded-lg bg-[#D97706] hover:bg-[#B45309] text-white text-xs font-medium transition-colors cursor-pointer border-0 disabled:opacity-50 whitespace-nowrap"
                            >
                                Update All ({updatableLibs.length})
                            </button>
                        )}
                    </div>
                </div>

                {/* Collapsible Git URL Install Bar */}
                {showGitBar && (
                    <div className="flex items-center gap-2 pt-0.5">
                        <input
                            type="text"
                            value={gitUrl}
                            onChange={(e) => setGitUrl(e.target.value)}
                            onKeyDown={(e) => {
                                if (e.key === 'Enter') {
                                    if (e.nativeEvent?.isComposing || (e as any).keyCode === 229) return;
                                    void handleInstallGit();
                                }
                            }}
                            placeholder="https://github.com/user/ArduinoLibrary.git"
                            className="flex-1 h-8 px-3 rounded-lg bg-white/5 focus:bg-white/10 text-xs text-text-primary placeholder:text-text-tertiary/70 outline-none border-0"
                        />
                        <button
                            type="button"
                            onClick={handleInstallGit}
                            disabled={busyLibName !== null || !gitUrl.trim()}
                            className="h-8 px-3.5 rounded-lg bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-xs font-medium cursor-pointer border-0 disabled:opacity-50"
                        >
                            {busyLibName === '__git__' ? 'Installing...' : 'Install'}
                        </button>
                    </div>
                )}

                {/* Minimal Status Line */}
                <div className="flex items-center justify-between text-[11px] text-text-tertiary px-1">
                    <span className="flex items-center gap-1.5 tabular-nums">
                        <span className="material-symbols-outlined text-[14px]">inventory_2</span>
                        {activeTab === 'all'
                            ? localSearch.trim()
                                ? `${visibleItems.length} results`
                                : `${visibleItems.length} loaded (search 22,000+ libraries)`
                            : `${visibleItems.length} ${activeTab}`}
                    </span>
                </div>
            </div>

            {/* Clean Multi-Column Card Grid */}
            <div className="flex-1 overflow-y-auto px-4 pb-4 pt-1 custom-scrollbar">
                {loading && visibleItems.length === 0 ? (
                    <div className="flex flex-col items-center justify-center h-full gap-3 text-text-tertiary">
                        <span className="material-symbols-outlined animate-spin text-3xl text-primary">sync</span>
                        <span className="text-xs">Loading libraries...</span>
                    </div>
                ) : visibleItems.length === 0 ? (
                    <div className="flex flex-col items-center justify-center h-full gap-3 text-text-tertiary text-center px-6">
                        <span className="material-symbols-outlined text-4xl opacity-50">search_off</span>
                        <span className="text-xs">No libraries match your filter</span>
                    </div>
                ) : (
                    <>
                        <div
                            className="grid gap-3.5"
                            style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))' }}
                        >
                            {visibleItems.map((lib) => {
                                const inst = installedMap.get(lib.name.toLowerCase());
                                const isInst = Boolean(inst || lib.installed);
                                const isBusy = busyLibName === lib.name || busyLibName === '__all__';
                                return (
                                    <LibraryCard
                                        key={`${lib.name}-${lib.version || ''}`}
                                        lib={lib}
                                        isInstalled={isInst}
                                        installedVersion={inst?.installedVersion || inst?.version || lib.installedVersion}
                                        availableVersion={inst?.availableVersion || lib.availableVersion}
                                        searchQuery={localSearch}
                                        isBusy={isBusy}
                                        progressMessage={isBusy ? progressMsg : null}
                                        onInstall={handleInstall}
                                        onUpgrade={handleUpgrade}
                                        onUninstall={handleUninstall}
                                        onViewDetails={(selected) => setSelectedLib(selected)}
                                    />
                                );
                            })}
                        </div>

                        {activeTab === 'all' && hasMore && (
                            <div className="flex justify-center pt-4 pb-2">
                                <button
                                    type="button"
                                    onClick={() => void searchIndex(localSearch, offset, true)}
                                    disabled={loadingMore}
                                    className="px-4 py-1.5 rounded-lg bg-white/5 hover:bg-white/10 text-xs text-text-secondary hover:text-text-primary transition-colors cursor-pointer border-0 disabled:opacity-50"
                                >
                                    {loadingMore ? 'Loading more...' : 'Load more libraries'}
                                </button>
                            </div>
                        )}
                    </>
                )}
            </div>
            </div>
        </div>
    );
};

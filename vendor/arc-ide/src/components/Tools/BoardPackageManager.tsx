import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { listen } from '@tauri-apps/api/event';
import { toast } from 'sonner';
import { localADK, ThirdPartyBoardCore } from '../../services/local_adk';
import { InlineTooltip } from '../Common/InlineTooltip';
import { ArcSelectDropdown } from '../Common/ArcSelectDropdown';
import { BoardPackageCard, BoardPackageItem } from './BoardPackageCard';
import { BoardSourcesModal } from './BoardSourcesModal';

interface BoardPackageManagerProps {
    searchQuery?: string;
    onSearchChange?: (query: string) => void;
    initialData?: any[];
}

type BoardTab = 'all' | 'installed' | 'updatable';

const CATEGORIES = [
    'All',
    'Wi-Fi & Bluetooth',
    'ARM Cortex-M',
    'AVR & Classic',
    'RISC-V',
    'LoRa & LPWAN',
    'Official Arduino',
];

function isDeprecatedPackage(p: BoardPackageItem): boolean {
    return Boolean(p.deprecated || /^\[deprecated/i.test((p.name || '').trim()));
}

export const BoardPackageManager: React.FC<BoardPackageManagerProps> = ({
    searchQuery = '',
    onSearchChange,
    initialData = [],
}) => {
    const [activeTab, setActiveTab] = useState<BoardTab>('all');
    const [selectedCategory, setSelectedCategory] = useState<string>('All');
    const [showDeprecated, setShowDeprecated] = useState(false);
    const [localSearch, setLocalSearch] = useState(searchQuery);
    const [detailCoreId, setDetailCoreId] = useState<string | null>(null);
    const [boardSubSearch, setBoardSubSearch] = useState('');
    const [confirmDetailRemove, setConfirmDetailRemove] = useState(false);

    const [packages, setPackages] = useState<BoardPackageItem[]>(() =>
        Array.isArray(initialData) && initialData.length > 0 ? initialData : []
    );
    const [installedIds, setInstalledIds] = useState<Map<string, string>>(new Map());
    const [urls, setUrls] = useState<string[]>([]);
    const [catalog, setCatalog] = useState<ThirdPartyBoardCore[]>([]);
    const [loading, setLoading] = useState(false);
    const [syncingIndex, setSyncingIndex] = useState(false);
    const [busyPackageId, setBusyPackageId] = useState<string | null>(null);
    const [progressMap, setProgressMap] = useState<Record<string, string>>({});
    const [showSourcesModal, setShowSourcesModal] = useState(false);
    const didMountRef = useRef(false);

    useEffect(() => {
        setLocalSearch(searchQuery);
    }, [searchQuery]);

    const loadAllData = useCallback(async (query: string) => {
        setLoading(true);
        try {
            const [installedList, searchList, activeUrls, curatedCatalog] = await Promise.all([
                localADK.getInstalledPlatforms().catch(() => []),
                localADK.searchBoardPackages(query, { limit: 100 }).catch(() => []),
                localADK.getBoardManagerUrls().catch(() => []),
                localADK.getThirdPartyBoardCatalog().catch(() => []),
            ]);

            const instMap = new Map<string, string>();
            (installedList || []).forEach((p: any) => {
                if (p?.id && p?.installedVersion) {
                    instMap.set(p.id.toLowerCase(), p.installedVersion);
                }
            });
            setInstalledIds(instMap);
            setUrls(activeUrls || []);
            setCatalog(curatedCatalog || []);

            const mergedMap = new Map<string, BoardPackageItem>();
            (searchList || []).forEach((p: any) => {
                if (!p?.id) return;
                const key = p.id.toLowerCase();
                mergedMap.set(key, {
                    ...p,
                    installedVersion: instMap.get(key) || p.installedVersion || null,
                });
            });
            (installedList || []).forEach((p: any) => {
                if (!p?.id) return;
                const key = p.id.toLowerCase();
                if (!mergedMap.has(key)) {
                    mergedMap.set(key, p);
                }
            });

            setPackages(Array.from(mergedMap.values()));
        } finally {
            setLoading(false);
        }
    }, []);

    // Single initial load + debounced search reload
    useEffect(() => {
        if (!didMountRef.current) {
            didMountRef.current = true;
            void loadAllData(localSearch);
            return;
        }
        const timer = setTimeout(() => {
            void loadAllData(localSearch);
        }, 200);
        return () => clearTimeout(timer);
    }, [localSearch, loadAllData]);

    // Subscribe to native Rust streaming board install progress events
    useEffect(() => {
        let disposed = false;
        let unlisten: (() => void) | null = null;
        void listen<{ packageId: string; stage: string; message: string }>('board-install-progress', (ev) => {
            if (disposed) return;
            const payload = ev.payload;
            if (!payload?.packageId) return;
            setProgressMap((prev) => ({
                ...prev,
                [payload.packageId.toLowerCase()]: payload.message,
            }));
        }).then((fn) => {
            if (disposed) fn();
            else unlisten = fn;
        });
        return () => {
            disposed = true;
            if (unlisten) unlisten();
        };
    }, []);

    const handleInstall = useCallback(async (pkg: BoardPackageItem) => {
        setBusyPackageId(pkg.id);
        setProgressMap((prev) => ({
            ...prev,
            [pkg.id.toLowerCase()]: pkg.isThirdParty && !pkg.urlConfigured
                ? `Registering ${pkg.author} URL & syncing index...`
                : `Installing ${pkg.name}...`,
        }));
        try {
            const res = await localADK.installBoardPackage(pkg.id, undefined, pkg.indexUrl || undefined);
            if (res.toLowerCase().startsWith('error:')) {
                toast.error(res);
            } else {
                toast.success(`Installed ${pkg.name}`);
                await loadAllData(localSearch);
            }
        } catch (err: any) {
            toast.error(`Install failed: ${err?.message || err}`);
        } finally {
            setBusyPackageId(null);
        }
    }, [loadAllData, localSearch]);

    const handleUpgrade = useCallback(async (pkg?: BoardPackageItem) => {
        const id = pkg?.id || 'all';
        setBusyPackageId(id);
        try {
            const res = await localADK.upgradeBoardPackages(pkg?.id);
            if (res.toLowerCase().startsWith('error:')) {
                toast.error(res);
            } else {
                toast.success(pkg ? `Updated ${pkg.name}` : 'All board cores updated');
                await loadAllData(localSearch);
            }
        } catch (err: any) {
            toast.error(`Update failed: ${err?.message || err}`);
        } finally {
            setBusyPackageId(null);
        }
    }, [loadAllData, localSearch]);

    const handleUninstall = useCallback(async (pkg: BoardPackageItem) => {
        setBusyPackageId(pkg.id);
        try {
            const res = await localADK.uninstallBoardPackage(pkg.id);
            if (res.toLowerCase().startsWith('error:')) {
                toast.error(res);
            } else {
                toast.success(`Removed ${pkg.name}`);
                await loadAllData(localSearch);
            }
        } catch (err: any) {
            toast.error(`Remove failed: ${err?.message || err}`);
        } finally {
            setBusyPackageId(null);
        }
    }, [loadAllData, localSearch]);

    const handleSyncIndex = async () => {
        setSyncingIndex(true);
        try {
            const res = await localADK.updateBoardIndex();
            if (res.toLowerCase().startsWith('error:')) {
                toast.error(res);
            } else {
                toast.success('Board package indices synced');
                await loadAllData(localSearch);
            }
        } finally {
            setSyncingIndex(false);
        }
    };

    const counts = useMemo(() => {
        let installed = 0;
        let updatable = 0;
        let deprecated = 0;
        packages.forEach((p) => {
            const isInst = Boolean(p.installedVersion || installedIds.has(p.id.toLowerCase()));
            if (isDeprecatedPackage(p) && !isInst) deprecated++;
            if (isInst) {
                installed++;
                if (p.latestVersion && p.latestVersion !== 'latest' && p.installedVersion !== p.latestVersion) {
                    updatable++;
                }
            }
        });
        return { all: packages.length - deprecated, installed, updatable, deprecated };
    }, [packages, installedIds]);

    const filteredPackages = useMemo(() => {
        const q = localSearch.trim().toLowerCase();
        return packages
            .filter((p) => {
                const isInst = Boolean(p.installedVersion || installedIds.has(p.id.toLowerCase()));
                const hasUpd = Boolean(
                    isInst && p.latestVersion && p.latestVersion !== 'latest' && p.installedVersion !== p.latestVersion
                );
                if (!showDeprecated && !q && !isInst && isDeprecatedPackage(p)) return false;
                if (activeTab === 'installed' && !isInst) return false;
                if (activeTab === 'updatable' && !hasUpd) return false;
                if (selectedCategory !== 'All' && p.category !== selectedCategory) return false;
                if (!q) return true;
                return (
                    p.name.toLowerCase().includes(q) ||
                    p.id.toLowerCase().includes(q) ||
                    (p.author || '').toLowerCase().includes(q) ||
                    (p.category || '').toLowerCase().includes(q) ||
                    (p.boards || []).some(
                        (b) => b.name.toLowerCase().includes(q) || b.fqbn.toLowerCase().includes(q)
                    )
                );
            })
            .sort((a, b) => {
                const aInst = Boolean(a.installedVersion || installedIds.has(a.id.toLowerCase())) ? 1 : 0;
                const bInst = Boolean(b.installedVersion || installedIds.has(b.id.toLowerCase())) ? 1 : 0;
                if (aInst !== bInst) return bInst - aInst;
                const aDep = isDeprecatedPackage(a) ? 1 : 0;
                const bDep = isDeprecatedPackage(b) ? 1 : 0;
                if (aDep !== bDep) return aDep - bDep;
                return a.name.localeCompare(b.name);
            });
    }, [packages, installedIds, activeTab, selectedCategory, localSearch, showDeprecated]);

    const selectedCore = useMemo(() => {
        if (!detailCoreId) return null;
        return packages.find((p) => p.id.toLowerCase() === detailCoreId.toLowerCase()) || null;
    }, [packages, detailCoreId]);

    useEffect(() => {
        setBoardSubSearch('');
        setConfirmDetailRemove(false);
    }, [detailCoreId]);

    const visibleDetailBoards = useMemo(() => {
        const list = selectedCore && Array.isArray(selectedCore.boards) ? selectedCore.boards : [];
        const q = boardSubSearch.trim().toLowerCase();
        if (!q) return list;
        return list.filter(
            (b) => b.name.toLowerCase().includes(q) || (b.fqbn || '').toLowerCase().includes(q)
        );
    }, [selectedCore, boardSubSearch]);

    const handleOpenDetails = useCallback((pkg: BoardPackageItem) => {
        setDetailCoreId(pkg.id);
    }, []);

    // Full-area Board Package Details drill-down (classic clean card grid view)
    if (selectedCore) {
        const isInstalled = Boolean(selectedCore.installedVersion);
        const hasUpdate = Boolean(
            isInstalled &&
            selectedCore.latestVersion &&
            selectedCore.latestVersion !== 'latest' &&
            selectedCore.installedVersion !== selectedCore.latestVersion
        );
        const isBusy = busyPackageId === selectedCore.id || busyPackageId === 'all';
        const progress = progressMap[selectedCore.id.toLowerCase()];

        return (
            <div className="h-full flex flex-col bg-app text-text-primary overflow-hidden">
                <div className="shrink-0 flex items-center gap-3 p-4 border-b border-white/[0.04]">
                    <button
                        type="button"
                        onClick={() => setDetailCoreId(null)}
                        className="w-8 h-8 rounded-lg flex items-center justify-center bg-white/5 hover:bg-white/10 text-text-secondary hover:text-text-primary transition-all cursor-pointer border-0"
                    >
                        <span className="material-symbols-outlined text-lg">arrow_back</span>
                    </button>
                    <div className="w-10 h-10 rounded-lg flex items-center justify-center bg-primary/15 text-primary shrink-0">
                        <span className="material-symbols-outlined">developer_board</span>
                    </div>
                    <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-2 min-w-0">
                            <h3 className="font-semibold text-text-primary text-sm truncate">{selectedCore.name}</h3>
                            {selectedCore.installedVersion && (
                                <span className="text-[10px] bg-white/10 text-text-secondary px-1.5 py-0.5 rounded tabular-nums shrink-0">
                                    v{selectedCore.installedVersion}
                                </span>
                            )}
                        </div>
                        <p className="text-xs text-text-tertiary truncate mt-0.5">
                            {selectedCore.boards?.length || 0} boards • {selectedCore.author || 'Arduino'} •{' '}
                            <span className="font-mono text-[11px]">{selectedCore.id}</span>
                        </p>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                        <button
                            type="button"
                            onClick={() => {
                                window.dispatchEvent(new CustomEvent('arc-open-chat'));
                                requestAnimationFrame(() => {
                                    const ver = selectedCore.installedVersion || selectedCore.latestVersion || 'latest';
                                    window.dispatchEvent(
                                        new CustomEvent('mention-to-ai', {
                                            detail: {
                                                type: 'circuit-component',
                                                label: `@${selectedCore.name}`,
                                                content: `Board Package: ${selectedCore.name} (${selectedCore.id}) (v${ver})\n[Tools: manage_arduino_board, arduino_cli]`,
                                                source: 'hardware-manager',
                                                icon: 'developer_board',
                                                color: '#38BDF8',
                                                metadata: {
                                                    source: 'hardware-manager',
                                                    packageId: selectedCore.id,
                                                    packageName: selectedCore.name,
                                                    version: ver,
                                                    tools: ['manage_arduino_board', 'arduino_cli'],
                                                },
                                            },
                                        })
                                    );
                                    window.dispatchEvent(new CustomEvent('arc-focus-chat-input'));
                                });
                            }}
                            className="px-2.5 py-1.5 rounded-lg bg-sky-500/10 hover:bg-sky-500/20 text-sky-400 text-xs font-medium transition-colors cursor-pointer border-0 flex items-center gap-1.5"
                            title="Tag to AI chat"
                        >
                            <span className="material-symbols-outlined text-[15px]">alternate_email</span>
                            <span>Ask AI</span>
                        </button>

                        {isBusy ? (
                            <div className="px-3 py-1.5 rounded-lg bg-white/5 text-xs text-text-secondary flex items-center gap-1.5">
                                <span className="material-symbols-outlined text-[14px] animate-spin text-primary">
                                    progress_activity
                                </span>
                                <span>Working...</span>
                            </div>
                        ) : (
                            <>
                                {hasUpdate && (
                                    <button
                                        type="button"
                                        onClick={() => void handleUpgrade(selectedCore)}
                                        className="px-3 py-1.5 rounded-lg bg-[#D97706] hover:bg-[#B45309] text-white text-xs font-medium cursor-pointer border-0"
                                    >
                                        Update to v{selectedCore.latestVersion}
                                    </button>
                                )}
                                {isInstalled ? (
                                    !confirmDetailRemove ? (
                                        <button
                                            type="button"
                                            onClick={() => setConfirmDetailRemove(true)}
                                            className="px-3 py-1.5 rounded-lg bg-red-500/10 hover:bg-red-500 text-red-400 hover:text-white text-xs font-medium transition-colors cursor-pointer border-0"
                                        >
                                            Uninstall
                                        </button>
                                    ) : (
                                        <div className="flex items-center gap-1.5">
                                            <button
                                                type="button"
                                                onClick={() => {
                                                    setConfirmDetailRemove(false);
                                                    void handleUninstall(selectedCore);
                                                }}
                                                className="px-3 py-1.5 rounded-lg bg-red-600 hover:bg-red-500 text-white text-xs font-medium cursor-pointer border-0"
                                            >
                                                Confirm
                                            </button>
                                            <button
                                                type="button"
                                                onClick={() => setConfirmDetailRemove(false)}
                                                className="px-2.5 py-1.5 rounded-lg bg-white/5 hover:bg-white/10 text-text-secondary text-xs cursor-pointer border-0"
                                            >
                                                Cancel
                                            </button>
                                        </div>
                                    )
                                ) : (
                                    <button
                                        type="button"
                                        onClick={() => void handleInstall(selectedCore)}
                                        className="px-3.5 py-1.5 rounded-lg bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-xs font-medium cursor-pointer border-0"
                                    >
                                        Install Package
                                    </button>
                                )}
                            </>
                        )}
                    </div>
                </div>

                {isBusy && progress && (
                    <div className="mx-4 mt-3 px-3 py-2 rounded-lg bg-white/[0.04] text-xs font-mono text-primary truncate">
                        {progress}
                    </div>
                )}

                {(selectedCore.boards?.length || 0) > 6 && (
                    <div className="px-4 pt-3">
                        <div className="relative max-w-sm">
                            <span className="material-symbols-outlined absolute left-3 top-1/2 -translate-y-1/2 text-text-tertiary text-sm">
                                search
                            </span>
                            <input
                                type="text"
                                value={boardSubSearch}
                                onChange={(e) => setBoardSubSearch(e.target.value)}
                                placeholder="Filter included boards..."
                                className="w-full h-8 bg-white/5 rounded-lg pl-9 pr-3 text-xs text-text-primary focus:bg-white/10 outline-none placeholder:text-text-tertiary/70 border-0"
                            />
                        </div>
                    </div>
                )}

                <div className="flex-1 overflow-y-auto p-4 custom-scrollbar">
                    {visibleDetailBoards.length > 0 ? (
                        <div
                            className="grid gap-3.5"
                            style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(240px, 1fr))' }}
                        >
                            {visibleDetailBoards.map((board, idx) => (
                                <div
                                    key={`${board.fqbn || board.name}-${idx}`}
                                    className="flex items-center gap-3 p-3.5 rounded-xl bg-card border-0 hover:bg-elevated hover:-translate-y-[1px] transition-all shadow-md shadow-black/30"
                                >
                                    <div className="w-9 h-9 rounded-lg flex items-center justify-center bg-primary/15 text-primary shrink-0">
                                        <span className="material-symbols-outlined text-[18px]">memory</span>
                                    </div>
                                    <div className="flex-1 min-w-0">
                                        <h4 className="text-[13px] font-semibold text-text-primary truncate" title={board.name}>
                                            {board.name}
                                        </h4>
                                        {board.fqbn && (
                                            <p className="text-[10px] text-text-tertiary font-mono truncate mt-0.5" title={board.fqbn}>
                                                {board.fqbn}
                                            </p>
                                        )}
                                    </div>
                                </div>
                            ))}
                        </div>
                    ) : (
                        <div className="flex flex-col items-center justify-center h-full gap-3 text-text-tertiary">
                            <span className="material-symbols-outlined text-4xl opacity-50">developer_board</span>
                            <span className="text-xs">No boards match this filter</span>
                        </div>
                    )}
                </div>
            </div>
        );
    }

    return (
        <div className="h-full flex flex-col bg-app text-text-primary overflow-hidden">
            {/* Classic Clean Toolbar Header */}
            <div className="shrink-0 p-4 pb-2 space-y-2.5">
                <div className="flex items-center gap-3 flex-wrap">
                    {/* Segmented Filter Tabs */}
                    <div className="flex items-center p-1 rounded-lg bg-white/5 shrink-0">
                        {(
                            [
                                ['all', `All (${counts.all})`],
                                ['installed', `Installed (${counts.installed})`],
                                ['updatable', `Updatable (${counts.updatable})`],
                            ] as Array<[BoardTab, string]>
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
                                    void loadAllData(localSearch);
                                }
                            }}
                            placeholder="Search boards..."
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
                        <ArcSelectDropdown
                            aria-label="Filter by family"
                            value={selectedCategory}
                            onChange={setSelectedCategory}
                            options={CATEGORIES.map((cat) => ({
                                value: cat,
                                label: cat === 'All' ? 'All families' : cat,
                            }))}
                            buttonClassName="min-w-[130px]"
                        />

                        <InlineTooltip
                            label={urls.length > 0 ? `Board Manager URLs (${urls.length})` : 'Board Manager URLs'}
                            side="bottom"
                        >
                            <button
                                type="button"
                                aria-label="Board Manager URLs"
                                onClick={() => setShowSourcesModal(true)}
                                className="h-9 px-2.5 rounded-lg bg-white/5 hover:bg-white/10 text-xs text-text-secondary hover:text-text-primary transition-colors flex items-center gap-1.5 cursor-pointer border-0"
                            >
                                <span className="material-symbols-outlined text-[15px]">link</span>
                                <span className="hidden xl:inline">Sources</span>
                            </button>
                        </InlineTooltip>

                        <InlineTooltip label="Sync board package index" side="bottom">
                            <button
                                type="button"
                                aria-label="Sync board package index"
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

                        {counts.updatable > 0 && (
                            <button
                                type="button"
                                onClick={() => void handleUpgrade()}
                                disabled={busyPackageId !== null}
                                className="h-9 px-3 rounded-lg bg-[#D97706] hover:bg-[#B45309] text-white text-xs font-medium transition-colors cursor-pointer border-0 disabled:opacity-50 whitespace-nowrap"
                            >
                                Update All ({counts.updatable})
                            </button>
                        )}
                    </div>
                </div>

                {/* Minimal Status Line */}
                <div className="flex items-center justify-between text-[11px] text-text-tertiary px-1">
                    <span className="flex items-center gap-1.5 tabular-nums">
                        <span className="material-symbols-outlined text-[14px]">developer_board</span>
                        {filteredPackages.length} {filteredPackages.length === 1 ? 'package' : 'packages'}
                    </span>
                    {counts.deprecated > 0 && !localSearch.trim() && (
                        <button
                            type="button"
                            onClick={() => setShowDeprecated((v) => !v)}
                            className="text-[11px] text-text-tertiary hover:text-text-secondary bg-transparent border-0 p-0 cursor-pointer"
                        >
                            {showDeprecated ? 'Hide deprecated' : `Show ${counts.deprecated} deprecated`}
                        </button>
                    )}
                </div>
            </div>

            {/* Clean Multi-Column Card Grid */}
            <div className="flex-1 overflow-y-auto px-4 pb-4 pt-1 custom-scrollbar">
                {loading && packages.length === 0 ? (
                    <div className="flex flex-col items-center justify-center h-full gap-3 text-text-tertiary">
                        <span className="material-symbols-outlined animate-spin text-3xl text-primary">sync</span>
                        <span className="text-xs">Loading board packages...</span>
                    </div>
                ) : filteredPackages.length === 0 ? (
                    <div className="flex flex-col items-center justify-center h-full gap-3 text-text-tertiary text-center px-6">
                        <span className="material-symbols-outlined text-4xl opacity-50">search_off</span>
                        <span className="text-xs">No board packages match your filter</span>
                    </div>
                ) : (
                    <div
                        className="grid gap-3.5"
                        style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))' }}
                    >
                        {filteredPackages.map((pkg) => (
                            <BoardPackageCard
                                key={pkg.id}
                                pkg={pkg}
                                searchQuery={localSearch}
                                isBusy={busyPackageId === pkg.id || busyPackageId === 'all'}
                                progressMessage={progressMap[pkg.id.toLowerCase()] || null}
                                onInstall={handleInstall}
                                onUpgrade={handleUpgrade}
                                onUninstall={handleUninstall}
                                onViewBoards={handleOpenDetails}
                            />
                        ))}
                    </div>
                )}
            </div>

            <BoardSourcesModal
                isOpen={showSourcesModal}
                urls={urls}
                catalog={catalog}
                onClose={() => setShowSourcesModal(false)}
                onUrlsChanged={() => loadAllData(localSearch)}
            />
        </div>
    );
};

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence } from 'framer-motion';
import { useShallow } from 'zustand/react/shallow';
import { invoke } from '@tauri-apps/api/core';
import { useEcadStore } from '../../stores/ecadStore';
import { useFileZustandStore } from '../../store/FileStore';
import { arcToast } from '../../utils/toast';
import { InlineTooltip } from '../Common/InlineTooltip';
import { ZeroBouncePopover } from '../Common/SotaMotion';
import type { CartItem } from '../electronics/web/storefrontTypes';
import { buildGroupedBomRows, parsePcbSideMapFromFiles, type BomRow, type BomSideFilter } from './bomDataModel';
import {
    addMatchedItemsToArcCart,
    getCartQtyForProduct,
    matchAllBomRowsInArcCatalog,
    matchBomRowToArcCatalog,
    planDuplicateSafeCartAdds,
    readLocalArcCart,
    sendBomToArcBomManager,
    type ArcBomMatch,
} from './bomArcMatcher';
import {
    exportBomAsCsv,
    exportBomAsExcel,
    exportBomAsHtml,
    exportBomAsJlcpcbCsv,
    type BomExportFormat,
} from './bomExportService';
import { BomPartCard } from './BomPartCard';

export const BomInspector: React.FC = () => {
    const { netlist, project, selectedRef, selectRef, selectNet } = useEcadStore(
        useShallow((state) => ({
            netlist: state.netlist,
            project: state.project,
            selectedRef: state.selectedRef,
            selectRef: state.selectRef,
            selectNet: state.selectNet,
        }))
    );

    const [search, setSearch] = useState('');
    const [sideFilter, setSideFilter] = useState<BomSideFilter>('all');
    const [exportMenuOpen, setExportMenuOpen] = useState(false);
    const [isExportingBom, setIsExportingBom] = useState(false);
    const [isSendingToBomMgr, setIsSendingToBomMgr] = useState(false);
    const [arcMatches, setArcMatches] = useState<Record<string, ArcBomMatch>>({});
    const [checkProgress, setCheckProgress] = useState<{ done: number; total: number } | null>(null);
    const [localCart, setLocalCart] = useState<CartItem[]>(() => readLocalArcCart());
    const exportMenuRef = useRef<HTMLDivElement>(null);

    const projectKey = project?.project_root || project?.name || '';

    useEffect(() => {
        setArcMatches({});
        setCheckProgress(null);
    }, [projectKey]);

    useEffect(() => {
        const refreshCart = () => setLocalCart(readLocalArcCart());
        window.addEventListener('arc-cart-updated', refreshCart);
        window.addEventListener('storage', refreshCart);
        return () => {
            window.removeEventListener('arc-cart-updated', refreshCart);
            window.removeEventListener('storage', refreshCart);
        };
    }, []);

    useEffect(() => {
        if (!exportMenuOpen) return;
        const onDown = (e: MouseEvent) => {
            if (exportMenuRef.current && !exportMenuRef.current.contains(e.target as Node)) {
                setExportMenuOpen(false);
            }
        };
        window.addEventListener('mousedown', onDown);
        return () => window.removeEventListener('mousedown', onDown);
    }, [exportMenuOpen]);

    const [fileSideMap, setFileSideMap] = useState<ReadonlyMap<string, 'top' | 'bottom'>>(() => new Map());

    useEffect(() => {
        let cancelled = false;
        const root = (project?.project_root || '').replace(/\\/g, '/').replace(/\/+$/, '');
        const pcbPath = (project?.pcb_path || '').replace(/\\/g, '/');
        if (!root && !pcbPath) {
            setFileSideMap(new Map());
            return;
        }

        const readCandidateText = async (candidatePath: string): Promise<string> => {
            if (!candidatePath) return '';
            const storeFiles = useFileZustandStore.getState().files || {};
            const normTarget = candidatePath.replace(/\\/g, '/').toLowerCase();
            for (const [k, entry] of Object.entries(storeFiles)) {
                if (k.replace(/\\/g, '/').toLowerCase() === normTarget && entry?.content) {
                    return entry.content;
                }
            }
            try {
                return (await invoke<string>('read_file', { path: candidatePath })) || '';
            } catch {
                return '';
            }
        };

        const loadSides = async (liveKicadText?: string) => {
            const pcbJsonPath = root ? `${root}/pcb.json` : pcbPath ? `${pcbPath.replace(/\/[^/]+$/, '')}/pcb.json` : '';
            const [pcbJsonText, kicadPcbText] = await Promise.all([
                readCandidateText(pcbJsonPath),
                liveKicadText !== undefined ? Promise.resolve(liveKicadText) : readCandidateText(pcbPath),
            ]);
            if (cancelled) return;
            setFileSideMap(parsePcbSideMapFromFiles(pcbJsonText, kicadPcbText));
        };

        void loadSides();

        const onLiveCopper = (e: Event) => {
            const detail = (e as CustomEvent<{ pcbPath?: string; pcbText?: string }>).detail;
            if (detail?.pcbText) {
                void loadSides(detail.pcbText);
            } else {
                void loadSides();
            }
        };
        window.addEventListener('ecad-live-copper-updated', onLiveCopper);
        return () => {
            cancelled = true;
            window.removeEventListener('ecad-live-copper-updated', onLiveCopper);
        };
    }, [project?.project_root, project?.pcb_path, project?.pcb_footprints]);

    const unfilteredRows = useMemo(
        () => buildGroupedBomRows(netlist, project, 'all', fileSideMap),
        [netlist, project, fileSideMap]
    );

    const hasBottomParts = useMemo(
        () => unfilteredRows.some((r) => r.bottomCount > 0),
        [unfilteredRows]
    );

    useEffect(() => {
        if (!hasBottomParts && sideFilter !== 'all') {
            setSideFilter('all');
        }
    }, [hasBottomParts, sideFilter]);

    const effectiveSideFilter: BomSideFilter = hasBottomParts ? sideFilter : 'all';

    const allRows = useMemo(
        () => (effectiveSideFilter === 'all' ? unfilteredRows : buildGroupedBomRows(netlist, project, effectiveSideFilter, fileSideMap)),
        [unfilteredRows, netlist, project, effectiveSideFilter, fileSideMap]
    );

    const { rows, totalParts, uniqueGroups } = useMemo(() => {
        const q = search.trim().toLowerCase();
        const filtered = !q
            ? allRows
            : allRows.filter(
                  (r) =>
                      r.displayName.toLowerCase().includes(q) ||
                      r.value.toLowerCase().includes(q) ||
                      r.shortFootprint.toLowerCase().includes(q) ||
                      r.shortLibId.toLowerCase().includes(q) ||
                      r.refs.some((ref) => ref.toLowerCase().includes(q))
              );
        return {
            rows: filtered,
            totalParts: filtered.reduce((acc, r) => acc + r.qty, 0),
            uniqueGroups: filtered.length,
        };
    }, [allRows, search]);

    const availableEntries = useMemo(() => {
        const out: Array<{ row: BomRow; product: NonNullable<ArcBomMatch['product']> }> = [];
        for (const r of allRows) {
            const m = arcMatches[r.key];
            if (m?.status === 'available' && m.product) {
                out.push({ row: r, product: m.product });
            }
        }
        return out;
    }, [allRows, arcMatches]);

    const bulkCartPlan = useMemo(
        () => planDuplicateSafeCartAdds(availableEntries, localCart),
        [availableEntries, localCart]
    );
    const pendingBulkCount = useMemo(
        () => bulkCartPlan.filter((p) => !p.alreadySatisfied).length,
        [bulkCartPlan]
    );

    const handleExportBom = useCallback(
        async (format: BomExportFormat) => {
            if (rows.length === 0 || isExportingBom) return;
            setExportMenuOpen(false);
            setIsExportingBom(true);
            try {
                let res: { fileName: string; rowCount: number; totalParts: number };
                if (format === 'xlsx') {
                    res = await exportBomAsExcel(project, netlist, arcMatches, allRows);
                } else if (format === 'csv') {
                    res = await exportBomAsCsv(project, netlist, arcMatches, allRows);
                } else if (format === 'jlcpcb_csv') {
                    res = await exportBomAsJlcpcbCsv(project, netlist, allRows);
                } else {
                    res = await exportBomAsHtml(project, netlist, arcMatches, allRows);
                }
                arcToast.success(`Exported ${res.fileName} (${res.rowCount} lines · ${res.totalParts} pcs)`);
            } catch (err: any) {
                arcToast.error(`BOM export failed: ${err?.message || String(err)}`);
            } finally {
                setIsExportingBom(false);
            }
        },
        [rows.length, isExportingBom, project, netlist, arcMatches, allRows]
    );

    const handleSendToArcBomManager = useCallback(async () => {
        if (allRows.length === 0 || isSendingToBomMgr) return;
        setExportMenuOpen(false);
        setIsSendingToBomMgr(true);
        try {
            const res = await sendBomToArcBomManager(project, allRows, arcMatches);
            if (res?.status === 'error') {
                throw new Error(res.message || 'Failed to load BOM in ARC Electronics');
            }
            arcToast.success(`Sent ${allRows.length} BOM lines to ARC Electronics BOM Manager`);
        } catch (err: any) {
            arcToast.error(`ARC BOM upload failed: ${err?.message || String(err)}`);
        } finally {
            setIsSendingToBomMgr(false);
        }
    }, [allRows, isSendingToBomMgr, project, arcMatches]);

    const handleCheckSingleRow = useCallback(
        async (row: BomRow, e?: React.MouseEvent) => {
            e?.stopPropagation();
            setArcMatches((prev) => ({
                ...prev,
                [row.key]: { status: 'checking', confidence: 0 },
            }));
            const match = await matchBomRowToArcCatalog(row, projectKey);
            setArcMatches((prev) => ({ ...prev, [row.key]: match }));
            setLocalCart(readLocalArcCart());
        },
        [projectKey]
    );

    const handleCheckAllArc = useCallback(async () => {
        if (allRows.length === 0 || checkProgress) return;
        setCheckProgress({ done: 0, total: allRows.length });
        const initial: Record<string, ArcBomMatch> = {};
        for (const r of allRows) {
            initial[r.key] = { status: 'checking', confidence: 0 };
        }
        setArcMatches((prev) => ({ ...prev, ...initial }));

        try {
            const results = await matchAllBomRowsInArcCatalog(
                allRows,
                projectKey,
                (rowKey, match, done, total) => {
                    setArcMatches((prev) => ({ ...prev, [rowKey]: match }));
                    setCheckProgress({ done, total });
                }
            );
            setLocalCart(readLocalArcCart());
            const avail = Object.values(results).filter((m) => m.status === 'available').length;
            arcToast.success(`ARC Electronics: ${avail}/${allRows.length} BOM parts in stock`);
        } catch (err: any) {
            arcToast.error(`ARC stock check failed: ${err?.message || String(err)}`);
        } finally {
            setCheckProgress(null);
        }
    }, [allRows, checkProgress, projectKey]);

    const handleAddSingleToCart = useCallback(
        async (row: BomRow, match: ArcBomMatch, e: React.MouseEvent) => {
            e.stopPropagation();
            if (!match.product) return;
            const outcome = await addMatchedItemsToArcCart([{ row, product: match.product }]);
            setLocalCart(outcome.cart);
            if (outcome.addedUnitCount === 0) {
                arcToast.info(`${row.displayName} is already in your ARC cart`);
            } else {
                arcToast.success(`Added ${outcome.addedUnitCount}× ${match.product.title} to ARC cart`);
            }
        },
        []
    );

    const handleAddAllToCart = useCallback(async () => {
        if (availableEntries.length === 0) return;
        const outcome = await addMatchedItemsToArcCart(availableEntries);
        setLocalCart(outcome.cart);
        if (outcome.addedUnitCount === 0) {
            arcToast.info('All available BOM components are already in your ARC cart');
        } else {
            const skipNote =
                outcome.skippedAlreadyInCart > 0
                    ? ` (${outcome.skippedAlreadyInCart} already in cart skipped)`
                    : '';
            arcToast.success(
                `Added ${outcome.addedLineCount} parts (${outcome.addedUnitCount} pcs) to ARC cart${skipNote}`
            );
        }
    }, [availableEntries]);

    const handleCycleGroup = useCallback(
        (row: BomRow) => {
            if (row.refs.length === 0) return;
            selectNet(null);
            const curIdx = selectedRef
                ? row.refs.findIndex((r) => r.toUpperCase() === selectedRef.toUpperCase())
                : -1;
            const nextRef = row.refs[(curIdx + 1) % row.refs.length];
            selectRef(nextRef);
        },
        [selectedRef, selectNet, selectRef]
    );

    const handleSelectSingleRef = useCallback(
        (ref: string | null) => {
            selectNet(null);
            selectRef(ref);
        },
        [selectNet, selectRef]
    );

    return (
        <div className="flex flex-col h-full gap-2.5 select-none">
            <div className="flex items-center gap-1.5">
                <input
                    type="text"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Filter part, symbol, footprint, ref"
                    className="flex-1 min-w-0 h-8 px-3 rounded-lg bg-panel text-[12px] text-text-primary placeholder-[#64748B] outline-none border-0"
                />
                <div ref={exportMenuRef} className="relative shrink-0">
                    <InlineTooltip label="Export BOM" side="bottom" align="right">
                        <button
                            type="button"
                            onClick={() => setExportMenuOpen((v) => !v)}
                            disabled={rows.length === 0 || isExportingBom}
                            aria-label="Export BOM"
                            aria-expanded={exportMenuOpen}
                            className={`h-8 px-2.5 gap-1 rounded-lg text-[11.5px] font-medium flex items-center justify-center cursor-pointer disabled:opacity-40 border-0 transition-colors ${
                                exportMenuOpen
                                    ? 'bg-[#262E3D] text-white'
                                    : 'bg-elevated hover:bg-[#262E3D] text-[#CBD5E1] hover:text-white'
                            }`}
                        >
                            <span
                                className={`material-symbols-outlined text-[15px] ${
                                    isExportingBom ? 'animate-spin' : ''
                                }`}
                            >
                                {isExportingBom ? 'progress_activity' : 'download'}
                            </span>
                            <span>Export</span>
                        </button>
                    </InlineTooltip>

                    <AnimatePresence>
                        {exportMenuOpen && (
                            <ZeroBouncePopover
                                direction="down"
                                className="absolute right-0 top-9 z-50 w-56 rounded-xl bg-card p-1.5 flex flex-col gap-0.5 border-0 select-none"
                                style={{ boxShadow: '0 14px 36px rgba(0, 0, 0, 0.55)' }}
                            >
                                <button
                                    type="button"
                                    onClick={() => void handleExportBom('xlsx')}
                                    className="h-8 px-2.5 rounded-lg text-left text-[12px] text-text-primary hover:bg-elevated flex items-center justify-between cursor-pointer border-0 transition-colors"
                                >
                                    <div className="flex items-center gap-2">
                                        <span className="material-symbols-outlined text-[15px] text-emerald-400">
                                            table_view
                                        </span>
                                        <span className="font-medium">Excel BOM</span>
                                    </div>
                                    <span className="font-mono text-[10px] text-text-secondary">XLSX</span>
                                </button>
                                <button
                                    type="button"
                                    onClick={() => void handleExportBom('csv')}
                                    className="h-8 px-2.5 rounded-lg text-left text-[12px] text-text-primary hover:bg-elevated flex items-center justify-between cursor-pointer border-0 transition-colors"
                                >
                                    <div className="flex items-center gap-2">
                                        <span className="material-symbols-outlined text-[15px] text-sky-400">
                                            csv
                                        </span>
                                        <span className="font-medium">Standard CSV</span>
                                    </div>
                                    <span className="font-mono text-[10px] text-text-secondary">CSV</span>
                                </button>
                                <button
                                    type="button"
                                    onClick={() => void handleExportBom('jlcpcb_csv')}
                                    className="h-8 px-2.5 rounded-lg text-left text-[12px] text-text-primary hover:bg-elevated flex items-center justify-between cursor-pointer border-0 transition-colors"
                                >
                                    <div className="flex items-center gap-2">
                                        <span className="material-symbols-outlined text-[15px] text-amber-400">
                                            precision_manufacturing
                                        </span>
                                        <span className="font-medium">JLCPCB / SMT</span>
                                    </div>
                                    <span className="font-mono text-[10px] text-text-secondary">PCBA</span>
                                </button>
                                <button
                                    type="button"
                                    onClick={() => void handleExportBom('html')}
                                    className="h-8 px-2.5 rounded-lg text-left text-[12px] text-text-primary hover:bg-elevated flex items-center justify-between cursor-pointer border-0 transition-colors"
                                >
                                    <div className="flex items-center gap-2">
                                        <span className="material-symbols-outlined text-[15px] text-slate-300">
                                            html
                                        </span>
                                        <span className="font-medium">Interactive HTML</span>
                                    </div>
                                    <span className="font-mono text-[10px] text-text-secondary">HTML</span>
                                </button>

                                <div className="h-[1px] bg-white/[0.06] my-1 mx-1" />

                                <button
                                    type="button"
                                    onClick={() => void handleSendToArcBomManager()}
                                    disabled={isSendingToBomMgr}
                                    className="h-8 px-2.5 rounded-lg text-left text-[12px] text-text-primary hover:bg-elevated flex items-center justify-between cursor-pointer border-0 disabled:opacity-40 transition-colors"
                                >
                                    <div className="flex items-center gap-2">
                                        <span className="material-symbols-outlined text-[15px] text-blue-400">
                                            storefront
                                        </span>
                                        <span className="font-medium">ARC BOM Manager</span>
                                    </div>
                                    <span className="font-mono text-[10px] text-text-secondary">OPEN</span>
                                </button>
                            </ZeroBouncePopover>
                        )}
                    </AnimatePresence>
                </div>
            </div>

            {hasBottomParts && (
                <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1 bg-panel rounded-lg p-0.5 flex-1">
                        {(['all', 'top', 'bottom'] as const).map((side) => (
                            <button
                                key={side}
                                type="button"
                                onClick={() => setSideFilter(side)}
                                className={`flex-1 h-6 rounded-md text-[11px] font-medium capitalize cursor-pointer border-0 transition-colors ${
                                    effectiveSideFilter === side
                                        ? 'bg-[#2563EB] text-white'
                                        : 'text-text-secondary hover:text-text-primary'
                                }`}
                            >
                                {side}
                            </button>
                        ))}
                    </div>
                    <span className="text-[11px] font-mono text-text-secondary shrink-0">
                        {uniqueGroups}L · {totalParts}P
                    </span>
                </div>
            )}

            <div className="flex items-center gap-1.5">
                <button
                    type="button"
                    onClick={() => void handleCheckAllArc()}
                    disabled={allRows.length === 0 || Boolean(checkProgress)}
                    className="flex-1 h-7 px-2.5 rounded-lg bg-elevated hover:bg-[#262E3D] text-[#E2E8F0] hover:text-white text-[11px] font-medium flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-40 border-0 transition-colors"
                >
                    <span
                        className={`material-symbols-outlined text-[14px] ${
                            checkProgress ? 'animate-spin text-sky-400' : 'text-sky-400'
                        }`}
                    >
                        {checkProgress ? 'progress_activity' : 'inventory'}
                    </span>
                    <span className="truncate">
                        {checkProgress
                            ? `Checking ${checkProgress.done}/${checkProgress.total}`
                            : 'Check ARC Stock'}
                    </span>
                </button>
                {!hasBottomParts && (
                    <span className="text-[11px] font-mono text-text-secondary shrink-0 px-1">
                        {uniqueGroups}L · {totalParts}P
                    </span>
                )}

                {availableEntries.length > 0 && (
                    <button
                        type="button"
                        onClick={() => void handleAddAllToCart()}
                        disabled={pendingBulkCount === 0}
                        className={`h-7 px-2.5 rounded-lg text-[11px] font-medium flex items-center justify-center gap-1 cursor-pointer border-0 shrink-0 transition-colors ${
                            pendingBulkCount > 0
                                ? 'bg-[#2563EB] hover:bg-[#1D4ED8] text-white'
                                : 'bg-panel text-emerald-400 opacity-85 cursor-default'
                        }`}
                    >
                        <span className="material-symbols-outlined text-[14px]">
                            {pendingBulkCount > 0 ? 'add_shopping_cart' : 'check_circle'}
                        </span>
                        <span>
                            {pendingBulkCount > 0 ? `Add All (${pendingBulkCount})` : 'All in Cart'}
                        </span>
                    </button>
                )}
            </div>

            <div className="flex-1 min-h-0 overflow-y-auto space-y-1.5 pr-0.5">
                {rows.map((row) => {
                    const match = arcMatches[row.key];
                    return (
                        <BomPartCard
                            key={row.key}
                            row={row}
                            selectedRef={selectedRef}
                            match={match}
                            inCartQty={getCartQtyForProduct(match?.product, localCart)}
                            onCycleGroup={handleCycleGroup}
                            onSelectRef={handleSelectSingleRef}
                            onCheckArc={handleCheckSingleRow}
                            onAddCart={handleAddSingleToCart}
                        />
                    );
                })}
                {rows.length === 0 && (
                    <div className="py-8 text-center text-[12px] text-text-secondary">No BOM parts</div>
                )}
            </div>
        </div>
    );
};

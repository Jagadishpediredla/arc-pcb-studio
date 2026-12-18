import React from 'react';
import type { BomRow } from './bomDataModel';
import type { ArcBomMatch } from './bomArcMatcher';

interface BomPartCardProps {
    row: BomRow;
    selectedRef: string | null;
    match?: ArcBomMatch;
    inCartQty: number;
    onCycleGroup: (row: BomRow) => void;
    onSelectRef: (ref: string | null) => void;
    onCheckArc: (row: BomRow, e: React.MouseEvent) => void;
    onAddCart: (row: BomRow, match: ArcBomMatch, e: React.MouseEvent) => void;
}

export const BomPartCard: React.FC<BomPartCardProps> = ({
    row,
    selectedRef,
    match,
    inCartQty,
    onCycleGroup,
    onSelectRef,
    onCheckArc,
    onAddCart,
}) => {
    const hasActive = Boolean(
        selectedRef && row.refs.some((r) => r.toUpperCase() === selectedRef.toUpperCase())
    );
    const missingQty = Math.max(0, row.qty - inCartQty);

    return (
        <div
            onClick={() => onCycleGroup(row)}
            className={`rounded-xl p-2.5 cursor-pointer transition-colors border-0 ${
                hasActive ? 'bg-[#222834]' : 'bg-panel hover:bg-elevated'
            }`}
        >
            <div className="flex items-center justify-between gap-2">
                <span
                    className="text-[12px] font-semibold text-white truncate"
                    title={`${row.displayName}${row.libId ? ` (${row.libId})` : ''}`}
                >
                    {row.displayName}
                </span>
                <span
                    className={`px-1.5 py-0.5 rounded-md text-[11px] font-mono font-semibold shrink-0 ${
                        hasActive ? 'bg-[#2563EB] text-white' : 'bg-elevated text-[#CBD5E1]'
                    }`}
                >
                    ×{row.qty}
                </span>
            </div>

            <div className="flex items-center justify-between gap-2 mt-0.5 text-[10.5px] font-mono text-text-secondary">
                <span className="truncate" title={row.footprint || row.libId}>
                    {row.shortLibId !== '—' ? `${row.shortLibId} · ` : ''}
                    {row.shortFootprint}
                </span>
                <span className="shrink-0">
                    {row.topCount > 0 && row.bottomCount > 0
                        ? `F:${row.topCount} B:${row.bottomCount}`
                        : row.bottomCount > 0
                        ? 'B.Cu'
                        : 'F.Cu'}
                </span>
            </div>

            <div className="flex flex-wrap gap-1 mt-1.5">
                {row.refs.map((ref) => {
                    const active = selectedRef?.toUpperCase() === ref.toUpperCase();
                    return (
                        <button
                            key={ref}
                            type="button"
                            onClick={(e) => {
                                e.stopPropagation();
                                onSelectRef(active ? null : ref);
                            }}
                            className={`px-1.5 py-0.5 rounded text-[10px] font-mono cursor-pointer border-0 transition-colors ${
                                active
                                    ? 'bg-[#2563EB] text-white font-semibold'
                                    : 'bg-card text-[#CBD5E1] hover:bg-[#262E3D] hover:text-white'
                            }`}
                        >
                            {ref}
                        </button>
                    );
                })}
            </div>

            <div className="mt-2 pt-1.5 border-t border-white/[0.06] flex items-center justify-between gap-2">
                {!match || match.status === 'idle' ? (
                    <button
                        type="button"
                        onClick={(e) => onCheckArc(row, e)}
                        className="text-[10.5px] text-text-secondary hover:text-white flex items-center gap-1 cursor-pointer bg-transparent border-0 p-0"
                    >
                        <span className="material-symbols-outlined text-[13px]">search</span>
                        <span>Check ARC</span>
                    </button>
                ) : match.status === 'checking' ? (
                    <span className="text-[10.5px] text-text-secondary flex items-center gap-1">
                        <span className="material-symbols-outlined text-[13px] animate-spin">
                            progress_activity
                        </span>
                        <span>Checking...</span>
                    </span>
                ) : match.status === 'available' && match.product ? (
                    <>
                        <div className="min-w-0 flex items-center gap-1.5">
                            <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 shrink-0" />
                            <span
                                className="text-[10.5px] text-[#E2E8F0] truncate"
                                title={match.product.title}
                            >
                                {match.product.title}
                            </span>
                            <span className="text-[10.5px] font-mono text-emerald-400 shrink-0">
                                {match.product.price}
                            </span>
                        </div>
                        <button
                            type="button"
                            onClick={(e) => onAddCart(row, match, e)}
                            disabled={missingQty === 0}
                            className={`h-6 px-2 rounded-md text-[10px] font-medium flex items-center gap-1 shrink-0 border-0 transition-colors ${
                                missingQty === 0
                                    ? 'bg-card text-emerald-400 cursor-default'
                                    : 'bg-[#2563EB] hover:bg-[#1D4ED8] text-white cursor-pointer'
                            }`}
                        >
                            <span className="material-symbols-outlined text-[12px]">
                                {missingQty === 0 ? 'check' : 'add_shopping_cart'}
                            </span>
                            <span>
                                {missingQty === 0
                                    ? `In Cart ×${inCartQty}`
                                    : inCartQty > 0
                                    ? `+${missingQty} (×${inCartQty})`
                                    : 'Add Cart'}
                            </span>
                        </button>
                    </>
                ) : match.status === 'out_of_stock' ? (
                    <span className="text-[10.5px] text-amber-400 flex items-center gap-1.5 truncate">
                        <span className="w-1.5 h-1.5 rounded-full bg-amber-400 shrink-0" />
                        <span className="truncate">
                            Out of stock{match.product ? ` · ${match.product.title}` : ''}
                        </span>
                    </span>
                ) : (
                    <span className="text-[10.5px] text-[#64748B]">Not in ARC</span>
                )}
            </div>
        </div>
    );
};

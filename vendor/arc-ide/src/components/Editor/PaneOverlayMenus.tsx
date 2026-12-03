import React from 'react';
import { createPortal } from 'react-dom';
import { TileId } from '../../types/core';
import { Z_INDEX } from '../../services/ui/overlayRegistry';
import { CircuitTileIcon } from '../Common/CircuitTileIcon';

export interface TileLabelMeta {
    label: string;
    icon: string;
}

interface PaneOverlayMenusProps {
    paneId: string;
    tileLabels: Record<TileId, TileLabelMeta>;
    availableTilesToAdd: TileId[];
    showAddMenu: boolean;
    setShowAddMenu: React.Dispatch<React.SetStateAction<boolean>>;
    showSplitMenu: boolean;
    setShowSplitMenu: React.Dispatch<React.SetStateAction<boolean>>;
    contextMenu: { x: number; y: number; tileId: TileId } | null;
    setContextMenu: React.Dispatch<React.SetStateAction<{ x: number; y: number; tileId: TileId } | null>>;
    activeTile: TileId;
    hasMultiplePanes?: boolean;
    canClose?: boolean;
    splitDirection?: 'horizontal' | 'vertical';
    onAddTile?: (paneId: string, tileId: TileId) => void;
    onCloseTile: (paneId: string, tileId: TileId) => void;
    onToggleSplitDirection?: () => void;
    onCloseSplit?: () => void;
    onContextMenuAction?: (action: 'move' | 'split-left' | 'split-down' | 'split' | 'close-split', tileId: TileId) => void;
}

export const PaneOverlayMenus: React.FC<PaneOverlayMenusProps> = ({
    paneId,
    tileLabels,
    availableTilesToAdd,
    showAddMenu,
    setShowAddMenu,
    showSplitMenu,
    setShowSplitMenu,
    contextMenu,
    setContextMenu,
    activeTile,
    hasMultiplePanes,
    canClose,
    splitDirection,
    onAddTile,
    onCloseTile,
    onToggleSplitDirection,
    onCloseSplit,
    onContextMenuAction,
}) => {
    return (
        <>
            {showAddMenu && (
                <div
                    className="absolute right-2 top-8 w-44 border-0 rounded-2xl overflow-hidden py-1.5 flex flex-col gap-0.5 animate-in fade-in zoom-in-95 duration-100 font-sans bg-elevated shadow-popup"
                    style={{
                        zIndex: Z_INDEX.POPOVER_MENU,
                        background: 'var(--gradient-card)',
                    }}
                    onClick={(e) => e.stopPropagation()}
                >
                    <div className="px-3 py-1 text-[9px] font-bold text-text-tertiary uppercase tracking-wider border-b border-border-dim">
                        Add View to Pane
                    </div>
                    <div className="max-h-56 overflow-y-auto custom-scrollbar p-1 space-y-0.5">
                        {availableTilesToAdd.map((tile) => (
                            <button
                                key={tile}
                                onClick={() => {
                                    onAddTile?.(paneId, tile);
                                    setShowAddMenu(false);
                                }}
                                className="w-full flex items-center gap-2 px-2 py-1.5 rounded-lg text-xs text-text-secondary hover:text-text-primary hover:bg-primary-soft transition-colors text-left group"
                            >
                                {tile === 'circuit' ? (
                                    <CircuitTileIcon className="w-3.5 h-3.5 text-primary group-hover:scale-110 transition-transform" />
                                ) : (
                                    <span className="material-symbols-outlined text-[14px] text-primary group-hover:scale-110 transition-transform">
                                        {tileLabels[tile].icon}
                                    </span>
                                )}
                                <span>{tileLabels[tile].label}</span>
                            </button>
                        ))}
                    </div>
                </div>
            )}

            {showSplitMenu && (
                <div
                    className="absolute right-2 top-8 w-48 border-0 rounded-xl overflow-hidden py-1 flex flex-col gap-0.5 animate-in fade-in zoom-in-95 duration-100 font-sans shadow-[0_20px_50px_rgba(0,0,0,0.95)]"
                    style={{
                        zIndex: Z_INDEX.POPOVER_MENU,
                        backgroundColor: '#181D26',
                    }}
                    onClick={(e) => e.stopPropagation()}
                >
                    {!hasMultiplePanes ? (
                        <>
                            <button
                                onClick={() => {
                                    onContextMenuAction?.('split-left', activeTile);
                                    setShowSplitMenu(false);
                                }}
                                className="w-full flex items-center gap-2.5 px-3 py-2 text-xs text-[#CBD5E1] hover:text-white hover:bg-[#222834] transition-colors text-left border-0 bg-transparent cursor-pointer"
                            >
                                <span className="material-symbols-outlined text-[15px] text-[#38BDF8]">vertical_split</span>
                                <span className="font-medium">Split Side by Side</span>
                            </button>
                            <button
                                onClick={() => {
                                    onContextMenuAction?.('split-down', activeTile);
                                    setShowSplitMenu(false);
                                }}
                                className="w-full flex items-center gap-2.5 px-3 py-2 text-xs text-[#CBD5E1] hover:text-white hover:bg-[#222834] transition-colors text-left border-0 bg-transparent cursor-pointer"
                            >
                                <span className="material-symbols-outlined text-[15px] text-[#38BDF8]">horizontal_split</span>
                                <span className="font-medium">Split Top & Bottom</span>
                            </button>
                        </>
                    ) : (
                        <>
                            <button
                                onClick={() => {
                                    onToggleSplitDirection?.();
                                    setShowSplitMenu(false);
                                }}
                                className="w-full flex items-center gap-2.5 px-3 py-2 text-xs text-[#CBD5E1] hover:text-white hover:bg-[#222834] transition-colors text-left border-0 bg-transparent cursor-pointer"
                            >
                                <span className="material-symbols-outlined text-[15px] text-[#38BDF8]">
                                    {splitDirection === 'horizontal' ? 'view_stream' : 'view_column'}
                                </span>
                                <span className="font-medium">
                                    Rotate to {splitDirection === 'horizontal' ? 'Top & Bottom' : 'Side by Side'}
                                </span>
                            </button>
                            <button
                                onClick={() => {
                                    onCloseSplit?.();
                                    setShowSplitMenu(false);
                                }}
                                className="w-full flex items-center gap-2.5 px-3 py-2 text-xs text-[#CBD5E1] hover:text-[#EF4444] hover:bg-[#222834] transition-colors text-left border-0 bg-transparent cursor-pointer"
                            >
                                <span className="material-symbols-outlined text-[15px] text-[#EF4444]">call_merge</span>
                                <span className="font-medium">Merge Panes</span>
                            </button>
                        </>
                    )}
                </div>
            )}

            {contextMenu && createPortal(
                <div
                    className="fixed w-52 bg-elevated border-0 rounded-xl shadow-popup overflow-hidden py-1 flex flex-col gap-0.5 animate-in fade-in zoom-in-95 duration-100 font-sans"
                    style={{
                        zIndex: Z_INDEX.POPOVER_MENU,
                        left: Math.min(contextMenu.x, window.innerWidth - 220),
                        top: Math.min(contextMenu.y, window.innerHeight - 170),
                    }}
                    onClick={(e) => e.stopPropagation()}
                >
                    <div className="px-3 py-1.5 text-[9px] font-bold text-text-muted uppercase tracking-wider border-b border-border-dim mb-1">
                        {tileLabels[contextMenu.tileId]?.label || 'Tab'} Options
                    </div>
                    {!hasMultiplePanes ? (
                        <>
                            <button
                                onClick={() => { onContextMenuAction?.('split-left', contextMenu.tileId); setContextMenu(null); }}
                                className="w-full flex items-center gap-2.5 px-3 py-2 text-xs text-text-secondary hover:text-text-primary hover:bg-bg-hover transition-colors text-left"
                            >
                                <span className="material-symbols-outlined text-[15px] text-primary-bright">vertical_split</span>
                                <div className="flex flex-col">
                                    <span className="font-medium text-text-primary">Split Left</span>
                                    <span className="text-[10px] text-text-tertiary">Side by side</span>
                                </div>
                            </button>
                            <button
                                onClick={() => { onContextMenuAction?.('split-down', contextMenu.tileId); setContextMenu(null); }}
                                className="w-full flex items-center gap-2.5 px-3 py-2 text-xs text-text-secondary hover:text-text-primary hover:bg-bg-hover transition-colors text-left"
                            >
                                <span className="material-symbols-outlined text-[15px] text-primary-bright">horizontal_split</span>
                                <div className="flex flex-col">
                                    <span className="font-medium text-text-primary">Split Down</span>
                                    <span className="text-[10px] text-text-tertiary">Top and bottom</span>
                                </div>
                            </button>
                        </>
                    ) : (
                        <button
                            onClick={() => { onContextMenuAction?.('move', contextMenu.tileId); setContextMenu(null); }}
                            className="w-full flex items-center gap-2.5 px-3 py-2 text-xs text-text-secondary hover:text-text-primary hover:bg-bg-hover transition-colors text-left"
                        >
                            <span className="material-symbols-outlined text-[15px] text-primary">move_item</span>
                            <span className="font-medium text-text-primary">Move to Other Pane</span>
                        </button>
                    )}
                    {canClose && contextMenu.tileId !== 'code' && (
                        <>
                            <div className="h-px bg-border-dim my-0.5 mx-2"></div>
                            <button
                                onClick={() => { onCloseTile(paneId, contextMenu.tileId); setContextMenu(null); }}
                                className="w-full flex items-center gap-2 px-3 py-1.5 text-xs text-accent-rose hover:bg-status-error-bg transition-colors text-left"
                            >
                                <span className="material-symbols-outlined text-[14px]">close</span>
                                <span>Close Tab</span>
                            </button>
                        </>
                    )}
                </div>,
                document.body
            )}
        </>
    );
};

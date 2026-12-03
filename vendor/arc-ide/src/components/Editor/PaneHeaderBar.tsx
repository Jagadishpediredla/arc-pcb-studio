import React, { useEffect, useRef } from 'react';
import { motion } from 'framer-motion';
import { TileId } from '../../types/core';
import { emitArcEvent } from '../../services/events/arcEvents';
import { NO_BOUNCE_TRANSITION } from '../Common/SotaMotion';
import { CircuitTileIcon } from '../Common/CircuitTileIcon';
import { setFullscreenChatMinimized } from '../../services/fullscreenChatPrefs';
import { TILE_LABELS } from './paneTileMeta';
import { isSimpleFastTile, preloadTileOnIntent } from '../../services/workspace/tilePreloadRegistry';

interface PaneHeaderBarProps {
    paneId: string;
    orderedTiles: TileId[];
    activeTile: TileId;
    canClose: boolean;
    isFullscreen: boolean;
    isSnipMode: boolean;
    isFullscreenChatMinimized: boolean;
    isDockDrawerOpen: boolean;
    hasWorkspaceDock?: boolean;
    hasMultiplePanes?: boolean;
    showSplitMenu?: boolean;
    splitDirection?: 'horizontal' | 'vertical';
    onToggleSplitMenu?: () => void;
    onSetActiveTile: (paneId: string, tileId: TileId) => void;
    onCloseTile: (paneId: string, tileId: TileId) => void;
    onDragStartPane?: (e: React.DragEvent) => void;
    onDragStartTab?: (e: React.DragEvent, tileId: TileId) => void;
    onOpenContextMenu: (menu: { x: number; y: number; tileId: TileId }) => void;
    onToggleSnipMode: () => void;
    onSetFullscreenChatMinimized: (next: boolean) => void;
    onToggleFullscreen: () => void;
}

export const PaneHeaderBar: React.FC<PaneHeaderBarProps> = ({
    paneId,
    orderedTiles,
    activeTile,
    canClose,
    hasWorkspaceDock = true,
    hasMultiplePanes,
    showSplitMenu,
    splitDirection,
    onToggleSplitMenu,
    isFullscreen,
    isSnipMode,
    isFullscreenChatMinimized,
    isDockDrawerOpen,
    onSetActiveTile,
    onCloseTile,
    onDragStartPane,
    onDragStartTab,
    onOpenContextMenu,
    onToggleSnipMode,
    onSetFullscreenChatMinimized,
    onToggleFullscreen,
}) => {
    const hoverTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
    const cancelHoverPreload = () => {
        if (hoverTimer.current === null) return;
        clearTimeout(hoverTimer.current);
        hoverTimer.current = null;
    };
    useEffect(() => cancelHoverPreload, []);

    return (
        <div
            className="flex items-center justify-between bg-bg-hover h-8 pl-2 pr-2 shrink-0 cursor-pointer group/header overflow-x-auto [scrollbar-width:none] border-0"
            draggable={true}
            onDragStart={(e) => {
                if ((e.target as HTMLElement).tagName.toLowerCase() === 'button') {
                    e.preventDefault();
                    return;
                }
                onDragStartPane?.(e);
            }}
        >
            <div className="flex items-center overflow-x-auto [scrollbar-width:none]">
                {orderedTiles.map((tile) => {
                    const isActive = tile === activeTile;
                    const info = TILE_LABELS[tile];
                    if (!info) return null;
                    const hasClose = isActive && canClose && tile !== 'code';

                    return (
                        <div
                            key={tile}
                            className={`relative group/tab flex items-center h-6 rounded-[8px] mx-0.5 cursor-pointer transition-colors duration-150 ease-out border-0 overflow-hidden ${
                                isActive
                                    ? (hasClose
                                        ? 'text-text-primary min-w-max pl-2 pr-0'
                                        : 'text-text-primary min-w-max px-2')
                                    : 'text-icon-muted hover:text-text-primary hover:bg-bg-hover w-8 justify-center px-0'
                            }`}
                            onClick={() => onSetActiveTile(paneId, tile)}
                            onPointerEnter={(event) => {
                                cancelHoverPreload();
                                if (isActive || event.pointerType !== 'mouse') return;
                                if (isSimpleFastTile(tile)) {
                                    preloadTileOnIntent(tile);
                                } else {
                                    hoverTimer.current = setTimeout(() => {
                                        hoverTimer.current = null;
                                        preloadTileOnIntent(tile);
                                    }, 180);
                                }
                            }}
                            onPointerLeave={cancelHoverPreload}
                            onFocus={() => {
                                if (!isActive) preloadTileOnIntent(tile);
                            }}
                            onContextMenu={(e) => {
                                e.preventDefault();
                                e.stopPropagation();
                                onOpenContextMenu({ x: e.clientX, y: e.clientY, tileId: tile });
                            }}
                            draggable={true}
                            onDragStart={(e) => {
                                e.stopPropagation();
                                onDragStartTab?.(e, tile);
                            }}
                            data-tooltip={info.label}
                            data-tooltip-below={isFullscreen ? info.label : undefined}
                        >
                            {isActive && (
                                <motion.span
                                    layoutId={`pane-tab-${paneId}`}
                                    transition={NO_BOUNCE_TRANSITION}
                                    className="pointer-events-none absolute inset-0 rounded-[8px] bg-elevated shadow-card"
                                />
                            )}
                            {tile === 'circuit' ? (
                                <CircuitTileIcon className={`relative z-10 w-3.5 h-3.5 shrink-0 ${isActive ? 'text-primary' : ''}`} />
                            ) : (
                                <span className={`relative z-10 material-symbols-outlined text-[14px] shrink-0 ${isActive ? 'text-primary' : ''}`}>
                                    {info.icon}
                                </span>
                            )}

                            <span className={`relative z-10 text-[10px] font-bold uppercase tracking-wider whitespace-nowrap transition-all duration-150 overflow-hidden ${
                                isActive ? 'max-w-[120px] opacity-100 ml-1.5' : 'max-w-0 opacity-0 ml-0'
                            }`}>
                                {info.label}
                            </span>

                            {hasClose && (
                                <button
                                    className="relative z-10 self-stretch flex items-center justify-center px-1.5 ml-1.5 transition-all duration-150 hover:bg-red-500/20 text-text-tertiary hover:text-red-400 rounded-r-[7px] shrink-0"
                                    onClick={(e) => {
                                        e.stopPropagation();
                                        onCloseTile(paneId, tile);
                                    }}
                                    data-tooltip="Close Tab"
                                >
                                    <span className="material-symbols-outlined text-[12px]">close</span>
                                </button>
                            )}
                        </div>
                    );
                })}
            </div>

            <div className={`flex items-center ${isFullscreen ? 'gap-3.5 sm:gap-4' : 'gap-3 sm:gap-3.5'} shrink-0 relative pr-1`} onClick={(e) => e.stopPropagation()}>
                {hasWorkspaceDock && (
                    <>
                        <button
                            type="button"
                            onClick={(e) => {
                                e.stopPropagation();
                                onToggleSnipMode();
                            }}
                            data-tooltip={isSnipMode ? 'Cancel Snip' : 'Snip Region'}
                            data-tooltip-below={isFullscreen ? (isSnipMode ? 'Cancel Snip' : 'Snip Region') : undefined}
                            className={`w-6 h-6 flex items-center justify-center rounded-md transition-colors border-0 cursor-pointer ${
                                isSnipMode
                                    ? 'bg-secondary-accent text-on-secondary shadow-card'
                                    : 'bg-transparent text-icon-secondary hover:text-text-primary hover:bg-elevated'
                            }`}
                        >
                            <span className="material-symbols-outlined text-[14px]">
                                {isSnipMode ? 'close' : 'crop'}
                            </span>
                        </button>

                        {isFullscreen && (
                            <button
                                type="button"
                                onClick={(e) => {
                                    e.stopPropagation();
                                    const next = !isFullscreenChatMinimized;
                                    onSetFullscreenChatMinimized(next);
                                    setFullscreenChatMinimized(next);
                                }}
                                data-tooltip={isFullscreenChatMinimized ? 'Restore Chat' : 'Minimize Chat'}
                                data-tooltip-below={isFullscreenChatMinimized ? 'Restore Chat' : 'Minimize Chat'}
                                className={`w-6 h-6 flex items-center justify-center rounded-md transition-colors border-0 cursor-pointer ${
                                    isFullscreenChatMinimized
                                        ? 'bg-accent-emerald text-on-primary shadow-card'
                                        : 'bg-transparent text-icon-secondary hover:text-text-primary hover:bg-elevated'
                                }`}
                            >
                                <span className="material-symbols-outlined text-[14px]">
                                    {isFullscreenChatMinimized ? 'chat' : 'chat_bubble'}
                                </span>
                            </button>
                        )}

                        <button
                            type="button"
                            onClick={(e) => {
                                e.stopPropagation();
                                onToggleFullscreen();
                            }}
                            data-tooltip={isFullscreen ? 'Exit Fullscreen' : 'Fullscreen'}
                            data-tooltip-below={isFullscreen ? 'Exit Fullscreen' : undefined}
                            className={`w-6 h-6 flex items-center justify-center rounded-md transition-colors border-0 cursor-pointer ${
                                isFullscreen
                                    ? 'bg-primary text-on-primary shadow-card'
                                    : 'bg-transparent text-icon-secondary hover:text-text-primary hover:bg-elevated'
                            }`}
                        >
                            <span className="material-symbols-outlined text-[14px]">
                                {isFullscreen ? 'close_fullscreen' : 'open_in_full'}
                            </span>
                        </button>
                    </>
                )}

                {hasMultiplePanes && !hasWorkspaceDock ? (
                    <button
                        type="button"
                        onClick={(e) => {
                            e.stopPropagation();
                            onToggleSplitMenu?.();
                        }}
                        data-tooltip={showSplitMenu ? 'Close Split Options' : 'Split Options (Rotate, Merge)'}
                        data-tooltip-below={isFullscreen ? 'Split Options (Rotate, Merge)' : undefined}
                        className={`w-6 h-6 flex items-center justify-center rounded-md transition-colors border-0 cursor-pointer ${
                            showSplitMenu
                                ? 'bg-primary text-on-primary shadow-card'
                                : 'bg-transparent text-icon-secondary hover:text-text-primary hover:bg-elevated'
                        }`}
                    >
                        <span className="material-symbols-outlined text-[14px]">
                            {splitDirection === 'horizontal' ? 'vertical_split' : 'horizontal_split'}
                        </span>
                    </button>
                ) : (
                    <button
                        data-dock-drawer-trigger="true"
                        type="button"
                        onClick={(e) => {
                            e.stopPropagation();
                            const rect = e.currentTarget.getBoundingClientRect();
                            emitArcEvent('arc-toggle-dock-drawer', {
                                anchorRect: {
                                    top: rect.top,
                                    bottom: rect.bottom,
                                    left: rect.left,
                                    right: rect.right,
                                },
                                isFullscreen,
                            });
                        }}
                        data-tooltip={isDockDrawerOpen ? 'Close Workspace Panes' : 'Workspace Navigation & Panes'}
                        data-tooltip-below={isFullscreen ? (isDockDrawerOpen ? 'Close Workspace Panes' : 'Workspace Navigation & Panes') : undefined}
                        className={`w-6 h-6 flex items-center justify-center rounded-md transition-colors border-0 cursor-pointer ${
                            isDockDrawerOpen
                                ? 'bg-elevated text-text-primary shadow-card'
                                : 'bg-transparent text-icon-secondary hover:text-text-primary hover:bg-elevated'
                        }`}
                    >
                        <span className="material-symbols-outlined text-[14px]">
                            {isDockDrawerOpen ? 'close' : 'grid_view'}
                        </span>
                    </button>
                )}
            </div>
        </div>
    );
};

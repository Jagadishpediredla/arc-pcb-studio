import React from 'react';
import { TileId } from '../../types/core';
import { onArcEvent } from '../../services/events/arcEvents';
import { OVERLAY_PRIORITY, Z_INDEX, useDismissibleOverlay } from '../../services/ui/overlayRegistry';
import {
    ActiveCropMarquee,
    SnippetCropOverlay,
} from '../Common/SnippetCropOverlay';
import { usePaneSnippet } from './usePaneSnippet';
import { PaneHeaderBar } from './PaneHeaderBar';
import { PaneOverlayMenus } from './PaneOverlayMenus';
import { TILE_LABELS, ALL_TILE_IDS, PaneTileSlot } from './paneTileMeta';
import { setPaneFullscreenState, resetAllFullscreenPaneStates } from '../../services/fullscreenPaneTracker';
import {
    getFullscreenChatMinimized,
    subscribeFullscreenChatPrefs,
} from '../../services/fullscreenChatPrefs';
import { useSafeTilePreMount } from '../../hooks/useTileBurstPreload';

interface PaneContainerProps {
    paneId: string;
    tiles: TileId[];
    activeTile: TileId;
    onSetActiveTile: (paneId: string, tileId: TileId) => void;
    onCloseTile: (paneId: string, tileId: TileId) => void;
    onAddTile?: (paneId: string, tileId: TileId) => void;
    renderTileContent: (tileId: TileId) => React.ReactNode;
    onDragStartPane?: (e: React.DragEvent) => void;
    onDragStartTab?: (e: React.DragEvent, tileId: TileId) => void;
    onDragOver?: (e: React.DragEvent) => void;
    onDrop?: (e: React.DragEvent) => void;
    isDragging?: boolean;
    hasMultiplePanes?: boolean;
    canClose?: boolean;
    splitDirection?: 'horizontal' | 'vertical';
    hasWorkspaceDock?: boolean;
    isFullscreen?: boolean;
    onToggleFullscreen?: () => void;
    onToggleSplitDirection?: () => void;
    onSetSplitDirection?: (direction: 'horizontal' | 'vertical') => void;
    onCloseSplit?: () => void;
    onContextMenuAction?: (action: 'move' | 'split-left' | 'split-down' | 'split' | 'close-split', tileId: TileId) => void;
}

export const FULLSCREEN_PANE_STORAGE_KEY = 'arc-command-panel-fullscreen';
export const FULLSCREEN_PANE_ID_STORAGE_KEY = 'arc-command-panel-fullscreen-pane';

export function getSavedFullscreenPaneState(paneId?: string): boolean {
    if (typeof localStorage !== 'undefined') {
        if (localStorage.getItem(FULLSCREEN_PANE_STORAGE_KEY) !== 'true') return false;
        if (!paneId) return true;
        const savedPaneId = localStorage.getItem(FULLSCREEN_PANE_ID_STORAGE_KEY);
        return !savedPaneId || savedPaneId === paneId;
    }
    return false;
}

export const PaneContainer: React.FC<PaneContainerProps> = React.memo(({
    paneId,
    tiles,
    activeTile,
    onSetActiveTile,
    onCloseTile,
    onAddTile,
    renderTileContent,
    onDragStartPane,
    onDragStartTab,
    onDragOver,
    onDrop,
    isDragging,
    hasMultiplePanes,
    canClose = true,
    splitDirection,
    hasWorkspaceDock = true,
    isFullscreen: propIsFullscreen,
    onToggleFullscreen,
    onToggleSplitDirection,
    onSetSplitDirection: _onSetSplitDirection,
    onCloseSplit,
    onContextMenuAction
}) => {
    const [contextMenu, setContextMenu] = React.useState<{ x: number; y: number; tileId: TileId } | null>(null);
    const [showAddMenu, setShowAddMenu] = React.useState(false);
    const [showSplitMenu, setShowSplitMenu] = React.useState(false);
    const [localIsFullscreen, setLocalIsFullscreen] = React.useState<boolean>(() => getSavedFullscreenPaneState(paneId));
    const isControlled = propIsFullscreen !== undefined && typeof onToggleFullscreen === 'function';
    const isFullscreen = isControlled ? propIsFullscreen : localIsFullscreen;
    const snipOverlayCleanupRef = React.useRef<(() => void) | null>(null);
    const snipOverlayCallbackRef = React.useCallback((node: HTMLDivElement | null) => {
        snipOverlayCleanupRef.current?.();
        snipOverlayCleanupRef.current = null;
        if (!node) return;
        const blockEvent = (e: Event) => {
            if (e.cancelable) e.preventDefault();
            e.stopPropagation();
        };
        node.addEventListener('wheel', blockEvent, { passive: false });
        node.addEventListener('touchstart', blockEvent, { passive: false });
        node.addEventListener('touchmove', blockEvent, { passive: false });
        snipOverlayCleanupRef.current = () => {
            node.removeEventListener('wheel', blockEvent);
            node.removeEventListener('touchstart', blockEvent);
            node.removeEventListener('touchmove', blockEvent);
        };
    }, []);

    const toggleFullscreen = React.useCallback(() => {
        if (isControlled) {
            onToggleFullscreen?.();
        } else {
            setLocalIsFullscreen(prev => {
                const next = !prev;
                try {
                    localStorage.setItem(FULLSCREEN_PANE_STORAGE_KEY, String(next));
                    if (next) {
                        localStorage.setItem(FULLSCREEN_PANE_ID_STORAGE_KEY, paneId);
                    } else {
                        localStorage.removeItem(FULLSCREEN_PANE_ID_STORAGE_KEY);
                    }
                } catch {}
                if (!next) {
                    resetAllFullscreenPaneStates();
                }
                return next;
            });
        }
    }, [isControlled, onToggleFullscreen, paneId]);

    const exitFullscreen = React.useCallback(() => {
        setLocalIsFullscreen(false);
        try {
            localStorage.setItem(FULLSCREEN_PANE_STORAGE_KEY, 'false');
            localStorage.removeItem(FULLSCREEN_PANE_ID_STORAGE_KEY);
        } catch {}
        resetAllFullscreenPaneStates();
        window.dispatchEvent(new CustomEvent('arc-exit-fullscreen'));
    }, []);

    const handleHeaderToggleFullscreen = React.useCallback(() => {
        if (isFullscreen) {
            exitFullscreen();
        } else {
            toggleFullscreen();
        }
    }, [isFullscreen, exitFullscreen, toggleFullscreen]);

    const hasOpenMenu = Boolean(contextMenu) || showAddMenu || showSplitMenu;
    useDismissibleOverlay(
        `pane-menus-${paneId}`,
        hasOpenMenu,
        () => {
            setContextMenu(null);
            setShowAddMenu(false);
            setShowSplitMenu(false);
        },
        OVERLAY_PRIORITY.POPOVER_MENU
    );
    useDismissibleOverlay(
        `pane-fullscreen-${paneId}`,
        isFullscreen && !isControlled,
        exitFullscreen,
        OVERLAY_PRIORITY.FULLSCREEN_PANE
    );

    React.useEffect(() => {
        return onArcEvent('arc-toggle-pane-fullscreen', (detail) => {
            if (!detail || detail.paneId === paneId) {
                toggleFullscreen();
            }
        });
    }, [paneId, toggleFullscreen]);

    const [isFullscreenChatMinimized, setIsFullscreenChatMinimized] = React.useState<boolean>(() => getFullscreenChatMinimized());
    React.useEffect(() => {
        return subscribeFullscreenChatPrefs(() => {
            setIsFullscreenChatMinimized(getFullscreenChatMinimized());
        });
    }, []);

    const contentAreaRef = React.useRef<HTMLDivElement>(null);

    React.useLayoutEffect(() => {
        setPaneFullscreenState(paneId, isFullscreen, activeTile);
    }, [paneId, isFullscreen, activeTile]);

    React.useEffect(() => {
        return () => {
            setPaneFullscreenState(paneId, false, activeTile);
        };
    }, [paneId]);

    React.useEffect(() => {
        return onArcEvent('arc-exit-fullscreen', () => {
            setLocalIsFullscreen(false);
            try {
                localStorage.setItem(FULLSCREEN_PANE_STORAGE_KEY, 'false');
                localStorage.removeItem(FULLSCREEN_PANE_ID_STORAGE_KEY);
            } catch {}
            resetAllFullscreenPaneStates();
        });
    }, []);

    const activeTileInfo = TILE_LABELS[activeTile] || { label: 'Pane', icon: 'crop_free' };
    const {
        isSnipMode,
        setIsSnipMode,
        activeCrop,
        persistedCrop,
        setPersistedCrop,
        handleMouseDown,
        handleCancelSnip,
        handleTagSnippet,
        handleCopySnippet,
    } = usePaneSnippet(contentAreaRef, activeTileInfo.label, paneId);

    const [mountedTiles, setMountedTiles] = React.useState<Set<TileId>>(() => new Set(activeTile ? [activeTile] : []));
    const [isDockDrawerOpen, setIsDockDrawerOpen] = React.useState(false);

    React.useEffect(() => {
        return onArcEvent('arc-dock-drawer-state', (detail) => {
            setIsDockDrawerOpen(Boolean(detail?.isOpen));
        });
    }, []);

    React.useEffect(() => {
        if (activeTile) {
            setMountedTiles(prev => {
                if (prev.has(activeTile)) return prev;
                const next = new Set(prev);
                next.add(activeTile);
                return next;
            });
        }
    }, [activeTile]);

    React.useEffect(() => {
        return onArcEvent('arc-ui-bridge-mount-tile', (detail) => {
            const targetTile = detail?.tileId as TileId | undefined;
            const targetPane = detail?.paneId;
            if (!targetTile || !tiles.includes(targetTile)) return;
            if (targetPane && targetPane !== paneId) return;
            setMountedTiles(prev => {
                if (prev.has(targetTile)) return prev;
                const next = new Set(prev);
                next.add(targetTile);
                return next;
            });
        });
    }, [tiles, paneId]);

    const markTileMounted = React.useCallback((tileId: TileId) => {
        setMountedTiles(prev => {
            if (prev.has(tileId)) return prev;
            const next = new Set(prev);
            next.add(tileId);
            return next;
        });
    }, []);

    useSafeTilePreMount(tiles, mountedTiles, markTileMounted);

    React.useEffect(() => {
        const handleClickOutside = () => {
            setContextMenu(null);
            setShowAddMenu(false);
            setShowSplitMenu(false);
        };
        document.addEventListener('click', handleClickOutside);
        return () => document.removeEventListener('click', handleClickOutside);
    }, []);

    const availableTilesToAdd = ALL_TILE_IDS.filter(t => !tiles.includes(t));
    const orderedTiles = React.useMemo<TileId[]>(() => {
        if (!tiles.includes('code')) return tiles;
        return ['code', ...tiles.filter(t => t !== 'code')];
    }, [tiles]);

    const paneNode = (
        <div
            className={
                (isFullscreen && !isControlled)
                    ? "fixed inset-2.5 z-[99990] flex flex-col bg-app rounded-2xl overflow-hidden shadow-panel-floating border-0"
                    : "w-full h-full flex flex-col bg-panel bg-[image:var(--gradient-panel)] shadow-panel rounded-xl overflow-hidden relative border-0 transition-colors duration-150"
            }
            style={(isFullscreen && !isControlled) ? { zIndex: Z_INDEX.FULLSCREEN_PANE } : undefined}
            onDragOver={onDragOver}
            onDrop={onDrop}
            data-pane-id={paneId}
            data-pane-fullscreen={isFullscreen && !isControlled ? 'true' : undefined}
            data-active-tile={activeTile}
        >
            <PaneHeaderBar
                paneId={paneId}
                orderedTiles={orderedTiles}
                activeTile={activeTile}
                canClose={canClose}
                hasWorkspaceDock={hasWorkspaceDock}
                hasMultiplePanes={hasMultiplePanes}
                showSplitMenu={showSplitMenu}
                splitDirection={splitDirection}
                onToggleSplitMenu={() => setShowSplitMenu(prev => !prev)}
                isFullscreen={isFullscreen}
                isSnipMode={isSnipMode}
                isFullscreenChatMinimized={isFullscreenChatMinimized}
                isDockDrawerOpen={isDockDrawerOpen}
                onSetActiveTile={onSetActiveTile}
                onCloseTile={onCloseTile}
                onDragStartPane={onDragStartPane}
                onDragStartTab={onDragStartTab}
                onOpenContextMenu={setContextMenu}
                onToggleSnipMode={() => setIsSnipMode(prev => !prev)}
                onSetFullscreenChatMinimized={setIsFullscreenChatMinimized}
                onToggleFullscreen={handleHeaderToggleFullscreen}
            />

            <div
                ref={contentAreaRef}
                onMouseDown={handleMouseDown}
                className={`flex-1 relative bg-transparent overflow-hidden ${isDragging ? 'pointer-events-none select-none' : ''}`}
            >
                {isSnipMode && !persistedCrop && (
                    <div
                        ref={snipOverlayCallbackRef}
                        onMouseDown={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            handleMouseDown(e);
                        }}
                        style={{ touchAction: 'none' }}
                        className="absolute inset-0 z-40 cursor-crosshair select-none bg-black/10 pointer-events-auto"
                    >
                        {!activeCrop && (
                            <div className="pointer-events-none absolute top-3 left-1/2 -translate-x-1/2 h-7 px-3 rounded-xl bg-card text-text-primary text-[11px] font-medium flex items-center gap-1.5 shadow-popup">
                                <span className="material-symbols-outlined text-[14px] text-secondary-accent">crop_free</span>
                                <span>Drag to snip {activeTileInfo.label}</span>
                            </div>
                        )}
                    </div>
                )}
                {tiles.map(tile => {
                    const isMounted = mountedTiles.has(tile) || tile === activeTile;
                    if (!isMounted) return null;
                    return (
                        <PaneTileSlot
                            key={tile}
                            tile={tile}
                            isActive={tile === activeTile}
                            isSnipMode={isSnipMode}
                            renderTileContent={renderTileContent}
                        />
                    );
                })}
                {tiles.length === 0 && (
                    <div className="absolute inset-0 flex items-center justify-center text-text-tertiary text-xs italic">
                        Empty Pane
                    </div>
                )}
            </div>

            {isDragging && (
                <div
                    className="absolute inset-0 z-40 bg-transparent pointer-events-auto"
                    onDragOver={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
                        onDragOver?.(e);
                    }}
                    onDrop={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        onDrop?.(e);
                    }}
                />
            )}

            <PaneOverlayMenus
                paneId={paneId}
                tileLabels={TILE_LABELS}
                availableTilesToAdd={availableTilesToAdd}
                showAddMenu={showAddMenu}
                setShowAddMenu={setShowAddMenu}
                showSplitMenu={showSplitMenu}
                setShowSplitMenu={setShowSplitMenu}
                contextMenu={contextMenu}
                setContextMenu={setContextMenu}
                activeTile={activeTile}
                hasMultiplePanes={hasMultiplePanes}
                canClose={canClose}
                splitDirection={splitDirection}
                onAddTile={onAddTile}
                onCloseTile={onCloseTile}
                onToggleSplitDirection={onToggleSplitDirection}
                onCloseSplit={onCloseSplit}
                onContextMenuAction={onContextMenuAction}
            />

            {activeCrop && <ActiveCropMarquee activeCrop={activeCrop} />}
            {persistedCrop && (
                <SnippetCropOverlay
                    crop={persistedCrop}
                    onUpdateCrop={setPersistedCrop}
                    onTagSnippet={handleTagSnippet}
                    onCopySnippet={handleCopySnippet}
                    onClose={handleCancelSnip}
                />
            )}
        </div>
    );

    return (
        <>
            {isFullscreen && !isControlled ? (
                <div
                    data-pane-fullscreen-backdrop="true"
                    className="fixed inset-0 bg-black/60 backdrop-blur-md"
                    style={{ zIndex: Z_INDEX.FULLSCREEN_BACKDROP }}
                    onClick={() => exitFullscreen()}
                />
            ) : null}
            {paneNode}
        </>
    );
});

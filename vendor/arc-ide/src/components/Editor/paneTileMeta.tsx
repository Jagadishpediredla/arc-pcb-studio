import React from 'react';
import { TileId } from '../../types/core';
import type { TileLabelMeta } from './PaneOverlayMenus';

export const TILE_LABELS: Record<TileId, TileLabelMeta> = {
    'command-center': { label: 'Command', icon: 'device_hub' },
    'code': { label: 'Source', icon: 'code' },
    'control': { label: 'Control', icon: 'tune' },
    'terminal': { label: 'Terminal', icon: 'terminal' },
    'tasks': { label: 'Tasks', icon: 'assignment' },
    'hardware': { label: 'Hardware', icon: 'memory' },
    'source-control': { label: 'Source Control', icon: 'account_tree' },
    'circuit': { label: 'Circuit', icon: 'developer_board' },
    'mcad': { label: 'Product 3D', icon: 'view_in_ar' },
    'knowledge': { label: 'Knowledge', icon: 'auto_stories' },
    'office': { label: 'Office', icon: 'description' },
    'extensions': { label: 'Arc Electronics', icon: 'shopping_bag' },
    'search': { label: 'Search', icon: 'search' },
    'debugger': { label: 'Debugger', icon: 'bug_report' },
    'tools': { label: 'Arduino Tools', icon: 'tab_search' }
};

export const ALL_TILE_IDS: TileId[] = [
    'code', 'terminal', 'tasks', 'command-center', 'hardware',
    'source-control', 'circuit', 'mcad', 'control', 'knowledge', 'office', 'extensions', 'search', 'debugger', 'tools'
];

export interface PaneTileSlotProps {
    tile: TileId;
    isActive: boolean;
    isSnipMode: boolean;
    renderTileContent: (tile: TileId) => React.ReactNode;
}

/**
 * Tiles hosting WebGL/Three.js 3D viewports stay mounted at real layout dimensions via
 * visibility:hidden instead of display:none so switching screens never triggers 0x0
 * ResizeObserver collapse or destroys GPU swapchains (<16ms instant resume).
 */
export const WEBGL_KEEP_ALIVE_TILES: ReadonlySet<TileId> = new Set<TileId>(['mcad', 'circuit']);

export function getPaneTileSlotStyle(tile: TileId, isActive: boolean): React.CSSProperties {
    if (isActive) {
        return {
            display: 'flex',
            visibility: 'visible',
            opacity: 1,
            zIndex: 1,
            contentVisibility: 'visible',
        };
    }
    if (WEBGL_KEEP_ALIVE_TILES.has(tile)) {
        return {
            display: 'flex',
            visibility: 'hidden',
            opacity: 0,
            pointerEvents: 'none',
            zIndex: -1,
        };
    }
    return {
        display: 'none',
        contentVisibility: 'hidden',
    };
}

export const PaneTileSlot = React.memo<PaneTileSlotProps>(
    ({ tile, isActive, isSnipMode, renderTileContent }) => {
        return (
            <div
                data-tile-id={tile}
                aria-hidden={!isActive || undefined}
                className={`absolute inset-0 flex flex-col min-h-0 w-full h-full overflow-hidden ${
                    isSnipMode ? 'pointer-events-none select-none' : ''
                }`}
                style={getPaneTileSlotStyle(tile, isActive)}
            >
                {renderTileContent(tile)}
            </div>
        );
    },
    (prev, next) => {
        // Inactive background tiles that stay inactive skip re-render to save CPU
        if (!prev.isActive && !next.isActive && prev.tile === next.tile && prev.isSnipMode === next.isSnipMode) {
            return true;
        }
        // Active visible tiles must ALWAYS re-render so file tab clicks, explorer toggles,
        // and workspace state changes immediately propagate down into the view.
        return false;
    }
);
PaneTileSlot.displayName = 'PaneTileSlot';

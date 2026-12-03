import { UIState } from '../../../types';
import { serialService } from '../../../services/SerialService';
import { useEcadStore } from '../../../stores/ecadStore';
import { getLiveWorkspacePanes } from '../../../services/tools/executor/mcp/uiNavRuntimeBridge';

export interface VisibleUiContext {
    activeTile: string;
    tileLabel: string;
    tileDetails: string;
}

const TILE_DISPLAY_NAMES: Record<string, string> = {
    'code': 'Source Code',
    'browser': 'Arc Browser',
    'terminal': 'Terminal',
    'circuit': 'Circuit (Pico)',
    'mcad': 'Product 3D',
    'extensions': 'Arc Electronics',
    'hardware': 'Hardware Manager',
    'command-center': 'Command Center',
    'control': 'Control Panel',
    'tasks': 'Tasks',
    'source-control': 'Source Control',
    'office': 'Office Suite',
    'knowledge': 'Knowledge Base',
    'search': 'Search',
    'debugger': 'Debugger',
    'tools': 'Arduino Tools'
};

function getLanguageFromFile(filePath: string): string {
    const ext = filePath.split('.').pop()?.toLowerCase();
    switch (ext) {
        case 'ino': return 'Arduino C++';
        case 'cpp': case 'cc': case 'cxx': return 'C++';
        case 'c': return 'C';
        case 'h': case 'hpp': return 'C/C++ Header';
        case 'ts': case 'tsx': return 'TypeScript';
        case 'js': case 'jsx': return 'JavaScript';
        case 'py': return 'Python';
        case 'rs': return 'Rust';
        case 'json': return 'JSON';
        case 'md': return 'Markdown';
        default: return ext ? ext.toUpperCase() : 'Plain Text';
    }
}

function buildTileDetails(tileId: string, uiState?: UIState, activeFile?: string): string {
    const w = typeof window !== 'undefined' ? (window as any) : {};

    switch (tileId) {
        case 'terminal': {
            const rawTab = w.__arcTerminalTab__ || 'output';
            const tabName = rawTab === 'serial'
                ? 'Serial Monitor'
                : rawTab === 'plotter'
                ? 'Serial Plotter'
                : rawTab === 'output'
                ? 'Compiler Output'
                : rawTab === 'problems'
                ? 'Problems & Diagnostics'
                : rawTab === 'terminal'
                ? 'Interactive Shell'
                : rawTab;

            const isConn = serialService.connected;
            const port = uiState?.connectedPort || 'Disconnected';
            const baud = uiState?.baudRate || 115200;

            if (rawTab === 'serial' || rawTab === 'plotter') {
                return `Subtab: ${tabName}, Port: ${port} (${baud} baud), Status: ${isConn ? 'Connected' : 'Disconnected'}`;
            }
            if (rawTab === 'output') {
                return `Subtab: Compiler Output, Status: Ready`;
            }
            if (rawTab === 'problems') {
                return `Subtab: Problems & Diagnostics`;
            }
            return `Subtab: ${tabName}, Port: ${port}`;
        }

        case 'circuit': {
            const ecad = useEcadStore.getState();
            const projName = ecad.project?.name || 'KiCad Project';
            const tab = ecad.activeTab;

            if (tab === 'schematic') {
                const sheets = ecad.project?.sheets || [];
                const sheetIdx = Math.min(Math.max(ecad.activeSheetIndex, 0), Math.max(sheets.length - 1, 0));
                const sheetPath = sheets[sheetIdx] || ecad.project?.root_sch_path || 'Sheet 1';
                const sheetName = sheetPath.split(/[\\/]/).pop() || sheetPath;
                const sel = ecad.selectedRef ? `, Selected: ${ecad.selectedRef}` : '';
                return `View: Schematic Editor (${sheetName}), Project: ${projName}${sel}`;
            }

            if (tab === 'pcb_2d') {
                const side = ecad.pcb2dSideMode || 'top';
                const sel = ecad.selectedRef ? `, Selected: ${ecad.selectedRef}` : '';
                const net = ecad.selectedNet ? `, Net: ${ecad.selectedNet}` : '';
                return `View: 2D PCB Layout (${side} side), Project: ${projName}${sel}${net}`;
            }

            // pcb_3d
            const cam = ecad.viewportMeta?.pcb3dPreset || 'iso';
            const xray = ecad.pcb3dXray ? 'On' : 'Off';
            const sel = ecad.selectedRef ? `, Selected: ${ecad.selectedRef}` : '';
            const drc = ecad.drcReport ? `, DRC: ${ecad.drcReport.passed ? 'PASS' : 'FAIL'}` : '';
            return `View: 3D PCB, Camera: ${cam}, X-Ray: ${xray}${sel}${drc}`;
        }

        case 'mcad': {
            const mcad = w.__arcMcadState__;
            const modelName = mcad?.modelName || 'No model loaded';
            const preset = mcad?.preset || 'iso';
            const mode = mcad?.xray ? 'X-Ray' : 'Solid';
            const explode = mcad?.explodedPercent ? `, Explode: ${mcad.explodedPercent}%` : '';
            const sel = mcad?.selectedPartName ? `, Part: ${mcad.selectedPartName}` : '';
            const clip = mcad?.clippingAxis && mcad.clippingAxis !== 'none' ? `, Section: ${mcad.clippingAxis.toUpperCase()}` : '';
            return `Model: ${modelName}, Camera: ${preset}, Mode: ${mode}${explode}${clip}${sel}`;
        }

        case 'code': {
            const file = activeFile || w.__arcActiveFile__ || '';
            if (!file) return 'No active file open';
            if (file.startsWith('browser://') || file.startsWith('browser:')) {
                let browserInfo = 'Arc Browser';
                try {
                    const tabsJson = localStorage.getItem('arc:browser_tabs_v2');
                    const activeTabId = localStorage.getItem('arc:browser_active_tab_id_v2') || 'tab-1';
                    if (tabsJson) {
                        const tabs = JSON.parse(tabsJson);
                        const active = tabs.find((t: any) => t.id === activeTabId) || tabs[0];
                        if (active && active.url) {
                            browserInfo = `Arc Browser: "${active.title || 'Web'}" (${active.url})`;
                        }
                    }
                } catch {}
                return browserInfo;
            }
            if (file === '__block_diagram__') {
                return 'Block Diagram View';
            }
            if (file === '__datasheet_search__') {
                return 'Datasheet Finder';
            }
            const fileName = file.split(/[\\/]/).pop() || file;
            const lang = getLanguageFromFile(file);
            return `File: ${fileName}, Language: ${lang}`;
        }

        case 'browser': {
            let browserInfo = 'Arc Browser';
            try {
                const tabsJson = localStorage.getItem('arc:browser_tabs_v2');
                const activeTabId = localStorage.getItem('arc:browser_active_tab_id_v2') || 'tab-1';
                if (tabsJson) {
                    const tabs = JSON.parse(tabsJson);
                    const active = tabs.find((t: any) => t.id === activeTabId) || tabs[0];
                    if (active && active.url) {
                        browserInfo = `Tab: "${active.title || 'Web'}", URL: ${active.url}`;
                    }
                }
            } catch {}
            return browserInfo;
        }

        case 'extensions': {
            const el = w.__arcElectronicsState__;
            const mode = el?.viewMode || 'home';
            if (mode === 'product' && el?.product) {
                return `Storefront: Product Detail, Item: "${el.product}"`;
            }
            if (el?.category) {
                return `Storefront: Category "${el.category}"`;
            }
            if (el?.query) {
                return `Storefront: Search "${el.query}"`;
            }
            return `Storefront: Marketplace Home`;
        }

        case 'hardware': {
            const board = uiState?.selectedBoard || 'Select Board';
            const fqbn = uiState?.selectedBoardFQBN ? ` (${uiState.selectedBoardFQBN})` : '';
            const port = uiState?.connectedPort ? `, Port: ${uiState.connectedPort}` : '';
            return `Board: ${board}${fqbn}${port}`;
        }

        case 'control': {
            const panel = w.__arcSelectedControlPanel__ || 'Dashboard';
            const port = uiState?.connectedPort ? `, Port: ${uiState.connectedPort}` : '';
            return `Panel: ${panel}${port}`;
        }

        case 'tasks': {
            return `Workspace Tasks & Processes`;
        }

        case 'source-control': {
            return `Git Source Control & Version History`;
        }

        case 'tools': {
            const board = uiState?.selectedBoard || 'Select Board';
            const port = uiState?.connectedPort ? `, Port: ${uiState.connectedPort}` : '';
            return `Arduino Tools, Board: ${board}${port}`;
        }

        case 'office': {
            const doc = uiState?.officeState?.docSlug || 'Document';
            const type = uiState?.officeState?.type || 'Editor';
            return `${type}: ${doc}`;
        }

        case 'debugger': {
            return `Hardware Probe & Crash Dump Debugger`;
        }

        case 'knowledge': {
            return `Documentation & Knowledge Base`;
        }

        case 'search': {
            return `Workspace Search`;
        }

        default: {
            return `Active Tile: ${tileId}`;
        }
    }
}

/**
 * Inspects the current UI layout and active tiles to build a comprehensive summary
 * of what the user is currently viewing in the Command Panel.
 */
export function getVisibleCommandPanelContext(
    uiState?: UIState,
    activeFile?: string
): VisibleUiContext {
    const w = typeof window !== 'undefined' ? (window as any) : {};
    const panes = getLiveWorkspacePanes();

    // Check if multiple panes are open in split view
    if (Array.isArray(panes) && panes.length > 1) {
        const paneTiles = panes.map(p => p.activeTile || 'code');
        const tileNames = paneTiles.map(t => TILE_DISPLAY_NAMES[t] || t);
        const compositeTitle = `Split View: ${tileNames.join(' | ')}`;

        const paneDetails = panes.map((p, idx) => {
            const tid = p.activeTile || 'code';
            const tlabel = TILE_DISPLAY_NAMES[tid] || tid;
            const details = buildTileDetails(tid, uiState, activeFile);
            return `Pane ${idx + 1} (${tlabel}): [${details}]`;
        });

        return {
            activeTile: compositeTitle,
            tileLabel: compositeTitle,
            tileDetails: paneDetails.join('; ')
        };
    }

    // Single active tile
    let activeTileId = w.__arcActiveTile__;
    if (!activeTileId && Array.isArray(panes) && panes.length === 1) {
        activeTileId = panes[0].activeTile;
    }
    if (!activeTileId) {
        activeTileId = 'code';
    }

    const tileLabel = TILE_DISPLAY_NAMES[activeTileId] || activeTileId;
    const tileDetails = buildTileDetails(activeTileId, uiState, activeFile);

    return {
        activeTile: tileLabel,
        tileLabel,
        tileDetails
    };
}

/**
 * Checks whether Arc Browser is currently the visible/active view in the workspace
 * (either as an active tile, or as an active browser tab within the Source Code pane).
 */
export function isArcBrowserActive(activeFile?: string): boolean {
    const w = typeof window !== 'undefined' ? (window as any) : {};
    if (w.__arcActiveTile__ === 'browser') return true;
    const file = activeFile || w.__arcActiveFile__ || '';
    return file.startsWith('browser://') || file.startsWith('browser:') || file === '__browser__';
}

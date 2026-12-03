import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { useLogs, logStore } from '../../store/LogStore';
import { serialService, portsMatch, normalizePortPath } from '../../services/SerialService';
import { terminalService } from '../../services/terminalService';
import { arcBleClient } from '../../services/ble/arc-ble-client';
import { copyToClipboard } from '../../utils/clipboard';
import { arcToast } from '../../utils/toast';

// Modular Sub-views
import { SerialMonitorView } from './SerialMonitorView';
import { CompilerOutputView } from './CompilerOutputView';
import { SystemTerminalView } from './SystemTerminalView';
import { ProblemsView } from './ProblemsView';

export type Tab = 'serial' | 'output' | 'terminal' | 'problems' | 'plotter' | 'automations';

export interface GlobalTerminalProps {
    isOpen: boolean;
    onClose: () => void;
    height: number;
    onHeightChange: (h: number) => void;
    rightOffset?: number;
    leftOffset?: number;
    activeTab?: Tab;
    onTabChange?: (tab: Tab) => void;
    isEmbedded?: boolean;
    // Connection Props
    connectedPort: string | null;
    onConnect: (port: string) => void;
    onDisconnect: () => void;
    baudRate: number | string;
    onBaudChange: (baud: number | string) => void;
    detectedPorts?: Array<{
        path: string;
        manufacturer?: string;
        vendorId?: string;
        productId?: string;
        serialNumber?: string;
        isUsb?: boolean;
        fqbn?: string;
    }>;
    isCompiling?: boolean;
    onCancelCompile?: () => void;
    compileStats?: { flash: { used: number; max: number }; ram: { used: number; max: number }; duration: number; success: boolean; isEstimated?: boolean } | null;
    exportPath?: string;
}

const resolveMonitorBaud = (
    baudRate: number | string,
    portPath?: string | null,
    ports?: Array<{ path: string; manufacturer?: string }>
): number => {
    if (typeof baudRate === 'number') return baudRate;
    const normalized = String(baudRate || '').trim().toLowerCase();
    if (normalized === 'auto' || normalized === '') {
        if (portPath) {
            try {
                const stored = localStorage.getItem('arc_baud_history');
                if (stored) {
                    const parsed = JSON.parse(stored);
                    if (parsed[portPath] && Number(parsed[portPath]) > 0) {
                        return Number(parsed[portPath]);
                    }
                }
            } catch { }
        }
        try {
            const activeCode = (window as any).__arc_active_code__ || '';
            const match = activeCode.match(/Serial\s*\.\s*begin\s*\(\s*(\d+)\s*\)/i);
            if (match && parseInt(match[1], 10) > 0) {
                return parseInt(match[1], 10);
            }
        } catch { }
        const portObj = ports?.find(p => p.path === portPath);
        const m = (portObj?.manufacturer || '').toLowerCase();
        if (m.includes('uno') || m.includes('nano') || m.includes('mega') || m.includes('atmega') || m.includes('avr') || m.includes('diecimila')) {
            return 9600;
        }
        return 115200;
    }
    return parseInt(String(baudRate), 10) || 115200;
};

const GlobalTerminalComponent: React.FC<GlobalTerminalProps> = ({
    isOpen,
    onClose,
    height,
    onHeightChange,
    activeTab: controlledActiveTab,
    onTabChange,
    isEmbedded = false,
    connectedPort,
    onConnect,
    onDisconnect,
    baudRate,
    onBaudChange,
    detectedPorts = [],
    isCompiling = false,
    onCancelCompile,
    compileStats = null,
    exportPath = '',
}) => {
    const [internalActiveTab, setInternalActiveTab] = useState<Tab>('serial');
    const rawTab = controlledActiveTab !== undefined ? controlledActiveTab : internalActiveTab;
    const activeTab: Tab = (rawTab === 'plotter' || rawTab === 'automations') ? 'serial' : rawTab;
    const setActiveTab = onTabChange || setInternalActiveTab;

    useEffect(() => {
        if (typeof window !== 'undefined') {
            (window as any).__arcTerminalTab__ = rawTab;
        }
    }, [rawTab]);

    const terminalLogs = useLogs('terminal');
    const [problemsClearedAt, setProblemsClearedAt] = useState<number>(0);

    // Resizing & Minimize State
    const [isResizing, setIsResizing] = useState(false);
    const isResizingRef = useRef(false);
    const terminalContainerRef = useRef<HTMLDivElement>(null);
    const isCollapsed = height <= 48;

    // Track the last adjusted expanded height (persisted in localStorage)
    const [lastExpandedHeight, setLastExpandedHeight] = useState<number>(() => {
        if (typeof localStorage !== 'undefined') {
            const saved = localStorage.getItem('arc-terminal-height');
            const parsed = saved ? parseInt(saved, 10) : 350;
            return parsed > 50 ? parsed : 350;
        }
        return 350;
    });

    // Whenever user adjusts/resizes to an expanded height (> 48), remember it
    useEffect(() => {
        if (height > 48) {
            setLastExpandedHeight(height);
            try {
                localStorage.setItem('arc-terminal-height', height.toString());
            } catch {}
        }
    }, [height]);

    // Context Menu State
    const [contextMenu, setContextMenu] = useState<{ x: number; y: number; tab: Tab; selectionText?: string; adjustedX?: number; adjustedY?: number } | null>(null);
    const terminalMenuRef = useRef<HTMLDivElement>(null);

    // Monitor Connection State
    const [isMonitoring, setIsMonitoring] = useState(() => serialService.isActive(connectedPort));
    const [connectionError, setConnectionError] = useState<string | null>(null);

    // Compilation Timer State
    const [compileStartTime, setCompileStartTime] = useState<number | null>(null);
    const [elapsedTime, setElapsedTime] = useState(0);

    // Start/stop timer when compilation state changes
    useEffect(() => {
        if (isCompiling) {
            setCompileStartTime(Date.now());
            setElapsedTime(0);
        } else {
            setCompileStartTime(null);
        }
    }, [isCompiling]);

    // Adaptive timer tick for compilation
    useEffect(() => {
        if (!compileStartTime) return;
        let stopped = false;
        let timer: ReturnType<typeof setTimeout> | null = null;

        const tick = () => {
            if (stopped) return;
            setElapsedTime(Math.floor((Date.now() - compileStartTime) / 1000));
            const elapsedMs = Date.now() - compileStartTime;
            const delayMs = 1000 - (elapsedMs % 1000);
            timer = setTimeout(tick, delayMs);
        };

        tick();
        return () => {
            stopped = true;
            if (timer) clearTimeout(timer);
        };
    }, [compileStartTime]);

    const resizeCleanupRef = useRef<(() => void) | null>(null);
    useEffect(() => {
        return () => {
            resizeCleanupRef.current?.();
            resizeCleanupRef.current = null;
        };
    }, []);

    // Resizing Handlers
    const handleMouseDown = useCallback((e: React.MouseEvent) => {
        e.preventDefault();
        resizeCleanupRef.current?.();
        isResizingRef.current = true;
        setIsResizing(true);
        const startY = e.clientY;
        const startH = height;

        const onMouseMove = (moveEvent: MouseEvent) => {
            if (!isResizingRef.current) return;
            const deltaY = startY - moveEvent.clientY;
            const newHeight = Math.max(40, Math.min(window.innerHeight * 0.85, startH + deltaY));
            onHeightChange(newHeight);
        };

        const cleanupListeners = () => {
            isResizingRef.current = false;
            window.removeEventListener('mousemove', onMouseMove);
            window.removeEventListener('mouseup', onMouseUp);
            resizeCleanupRef.current = null;
        };

        const onMouseUp = () => {
            cleanupListeners();
            setIsResizing(false);
        };

        resizeCleanupRef.current = cleanupListeners;
        window.addEventListener('mousemove', onMouseMove);
        window.addEventListener('mouseup', onMouseUp);
    }, [height, onHeightChange]);

    const toggleExpandCollapse = useCallback(() => {
        if (isCollapsed) {
            // Expand to the remembered last used height
            const targetHeight = lastExpandedHeight > 50 ? lastExpandedHeight : 350;
            onHeightChange(targetHeight);
        } else {
            // Remember current height before collapsing
            if (height > 48) {
                setLastExpandedHeight(height);
                try {
                    localStorage.setItem('arc-terminal-height', height.toString());
                } catch {}
            }
            // Collapse completely to bottom: only header tabs visible (40px)
            onHeightChange(40);
        }
    }, [isCollapsed, height, lastExpandedHeight, onHeightChange]);

    // Monitor State Sync
    useEffect(() => {
        setIsMonitoring(serialService.isActive(connectedPort));

        // Auto-connect Serial Monitor when BLE controller is connected and tab is serial
        if (
            activeTab === 'serial' &&
            connectedPort &&
            (connectedPort.startsWith('ble://') || connectedPort.toUpperCase().startsWith('BLE - ')) &&
            arcBleClient.getIsConnected() &&
            !serialService.isActive(connectedPort)
        ) {
            const numericBaud = resolveMonitorBaud(baudRate, connectedPort, detectedPorts);
            void serialService.connect(connectedPort, numericBaud, 'global-terminal').then(res => {
                if (res.success) {
                    setIsMonitoring(true);
                }
            });
        }

        const handleMonitorState = (event: Event) => {
            const detail = (event as CustomEvent).detail as { port?: string; isOpen?: boolean };
            if (!detail?.port || !portsMatch(detail.port, connectedPort)) return;
            setIsMonitoring(!!detail.isOpen);
            if (!detail.isOpen) setConnectionError(null);
        };

        window.addEventListener('serial-monitor-state' as any, handleMonitorState);
        return () => window.removeEventListener('serial-monitor-state' as any, handleMonitorState);
    }, [connectedPort]);

    const handleToggleMonitor = async () => {
        const isSelectedPortAvailable = Boolean(connectedPort && (connectedPort.startsWith('ble://') || detectedPorts.some(p => p.path === connectedPort || p.path.toLowerCase() === connectedPort.toLowerCase())));
        let portToConnect = isSelectedPortAvailable ? connectedPort : null;
        if (!portToConnect && detectedPorts.length > 0) {
            const physical = detectedPorts.find(p => {
                if (p.isUsb) return true;
                if (p.productId && p.productId !== '0' && p.productId !== '0000') return true;
                if (p.vendorId && p.vendorId !== '0' && p.vendorId !== '0000') return true;
                const m = (p.manufacturer || '').toLowerCase();
                return m && !m.includes('bluetooth') && !m.includes('standard serial') && m !== 'microsoft' && m !== 'unknown';
            });
            portToConnect = physical ? physical.path : detectedPorts[0].path;
            if (onConnect) onConnect(portToConnect);
        }

        if (!portToConnect) {
            setConnectionError('Select a port first');
            return;
        }

        try {
            if (isMonitoring) {
                await serialService.disconnect('global-terminal', portToConnect);
                setIsMonitoring(false);
                setConnectionError(null);
                if (onDisconnect) onDisconnect();
            } else {
                const numericBaud = resolveMonitorBaud(baudRate, portToConnect, detectedPorts);
                serialService.clearBuffer(portToConnect);
                const result = await serialService.connect(portToConnect, numericBaud, 'global-terminal');
                if (result.success) {
                    setIsMonitoring(true);
                    setConnectionError(null);
                    if (onConnect) onConnect(portToConnect);
                    try {
                        const stored = localStorage.getItem('arc_baud_history');
                        const history = stored ? JSON.parse(stored) : {};
                        history[portToConnect] = numericBaud;
                        localStorage.setItem('arc_baud_history', JSON.stringify(history));
                    } catch { }
                } else {
                    const errMsg = result.error || 'Failed to open port. Busy or unavailable.';
                    setConnectionError(errMsg);
                    arcToast.error(errMsg);
                    window.dispatchEvent(new CustomEvent('serial-error', { detail: { port: portToConnect, error: errMsg } }));
                    if (portToConnect.startsWith('ble://')) {
                        window.dispatchEvent(new CustomEvent('arc-open-ble-radar'));
                    }
                }
            }
        } catch (e: any) {
            const errMsg = e.message || 'Connection error';
            setConnectionError(errMsg);
            arcToast.error(errMsg);
            window.dispatchEvent(new CustomEvent('serial-error', { detail: { port: portToConnect, error: errMsg } }));
        }
    };

    // Error navigation to Monaco Editor
    const navigateToError = useCallback((msg: string) => {
        const errorMatch = msg.match(/^(.+?):(\d+):(\d+):/);
        if (errorMatch) {
            const file = errorMatch[1].trim();
            const line = parseInt(errorMatch[2], 10);
            const col = parseInt(errorMatch[3], 10);
            window.dispatchEvent(new CustomEvent('app-code-navigation', {
                detail: { file, line, col }
            }));
        }
    }, []);

    // Context Menu Handlers
    const handleContextMenu = useCallback((e: React.MouseEvent, tab: Tab) => {
        e.preventDefault();
        e.stopPropagation();

        const sel = window.getSelection();
        const selectionText = sel?.toString().trim();

        setContextMenu({
            x: e.clientX,
            y: e.clientY,
            tab,
            selectionText: selectionText || undefined
        });
    }, []);

    const handleMouseUp = useCallback((tab: Tab) => {
        setTimeout(() => {
            const sel = window.getSelection();
            const selectionText = sel?.toString().trim();
            if (selectionText && selectionText.length > 0) {
                const range = sel && sel.rangeCount > 0 ? sel.getRangeAt(0) : null;
                const rect = range?.getBoundingClientRect();
                const targetX = rect ? Math.min(Math.max(10, rect.right), window.innerWidth - 180) : window.innerWidth / 2;
                const targetY = rect ? Math.max(10, rect.top - 42) : 100;
                setContextMenu({
                    x: targetX,
                    y: targetY,
                    tab,
                    selectionText
                });
            }
        }, 30);
    }, []);

    // Close selection context menu on click outside after brief delay
    useEffect(() => {
        if (!contextMenu) return;
        const handleOutsideClick = (e: MouseEvent) => {
            if (terminalMenuRef.current && !terminalMenuRef.current.contains(e.target as Node)) {
                setContextMenu(null);
            }
        };
        const timer = setTimeout(() => {
            document.addEventListener('mousedown', handleOutsideClick);
        }, 100);
        return () => {
            clearTimeout(timer);
            document.removeEventListener('mousedown', handleOutsideClick);
        };
    }, [contextMenu]);

    // Listen for custom terminal selection event from xterm PTY
    useEffect(() => {
        const handleTerminalSelection = (e: any) => {
            const { text, rect, tab } = e.detail || {};
            if (text && String(text).trim().length > 0) {
                const targetX = Math.min(Math.max(10, (rect?.right || window.innerWidth / 2)), window.innerWidth - 180);
                const targetY = Math.max(10, ((rect?.top || 100) - 42));
                setContextMenu({
                    x: targetX,
                    y: targetY,
                    tab: tab || 'terminal',
                    selectionText: String(text).trim()
                });
            }
        };
        window.addEventListener('terminal-selection-change', handleTerminalSelection);
        return () => window.removeEventListener('terminal-selection-change', handleTerminalSelection);
    }, []);

    const handleClearCurrentTab = useCallback(() => {
        if (activeTab === 'serial') {
            window.dispatchEvent(new CustomEvent('arc-clear-serial-monitor'));
            serialService.clearBuffer(connectedPort || undefined);
            logStore.clearType('serial');
            arcToast.success('Serial monitor cleared');
        } else if (activeTab === 'terminal') {
            terminalService.clearBuffer('user-terminal');
            window.dispatchEvent(new CustomEvent('arc-clear-terminal'));
            arcToast.success('Terminal cleared');
        } else if (activeTab === 'output') {
            logStore.clearType('terminal');
            setProblemsClearedAt(0);
            arcToast.success('Output logs cleared');
        } else if (activeTab === 'problems') {
            logStore.clearType('error');
            setProblemsClearedAt(Date.now());
            window.dispatchEvent(new CustomEvent('arc-clear-problems'));
            arcToast.success('Problems cleared');
        } else {
            logStore.clear();
            arcToast.success('Cleared');
        }
    }, [activeTab, connectedPort]);

    const embeddedStyles: React.CSSProperties = isEmbedded ? {
        height: '100%',
        width: '100%',
        flex: '1 1 auto',
        display: 'flex',
    } : {
        height: isOpen ? `${height}px` : '0px',
        width: '100%',
        display: isOpen ? 'flex' : 'none',
        flexShrink: 0,
        maxHeight: '85vh'
    };

    // Trigger terminal refit on tab switch or open
    useEffect(() => {
        if (isOpen && !isCollapsed && activeTab === 'terminal') {
            const timer = setTimeout(() => {
                window.dispatchEvent(new Event('arc-terminal-resize'));
                window.dispatchEvent(new Event('resize'));
            }, 60);
            return () => clearTimeout(timer);
        }
    }, [isOpen, isCollapsed, activeTab]);

    const problemCount = useMemo(() => {
        let count = 0;
        for (let i = 0; i < terminalLogs.length; i++) {
            const entry = terminalLogs[i];
            if (!entry || entry.timestamp <= problemsClearedAt) continue;
            const lower = entry.message.toLowerCase();
            if (lower.includes('error') || lower.includes('warning')) {
                count++;
            }
        }
        return count;
    }, [terminalLogs, problemsClearedAt]);

    if (!isOpen && !isEmbedded) return null;

    return (
        <div
            ref={terminalContainerRef}
            className={`relative flex min-h-0 flex-col w-full border-t border-border-dim bg-panel z-30 text-text-primary ${!isResizing ? 'transition-[height] duration-200 ease-in-out' : ''}`}
            style={embeddedStyles}
        >
            {/* Resize Handle */}
            {isOpen && (
                <div
                    onMouseDown={handleMouseDown}
                    onDoubleClick={toggleExpandCollapse}
                    className="absolute top-0 left-0 right-0 h-1.5 cursor-row-resize hover:bg-primary/60 transition-colors z-50 active:bg-primary select-none"
                />
            )}

            {/* Header Tabs Bar */}
            <div className="flex items-center justify-between px-3 bg-panel backdrop-blur-2xl border-b border-white/[0.08] h-10 shrink-0 select-none">
                <div className="flex items-center gap-1.5 overflow-x-auto custom-scrollbar-hide flex-1 mr-2 h-full py-1">
                    {(['serial', 'output', 'terminal', 'problems'] as Tab[]).map((tab) => {
                        const isActive = activeTab === tab;
                        const iconName = tab === 'serial' ? 'usb' : tab === 'output' ? 'memory' : tab === 'terminal' ? 'terminal' : 'error';
                        const labelMap: Record<Tab, string> = {
                            serial: 'Serial Monitor',
                            output: 'Output Logs',
                            terminal: 'Terminal',
                            problems: 'Problems',
                            plotter: 'Serial Plotter',
                            automations: 'Automations',
                        };

                        return (
                            <button
                                key={tab}
                                onClick={() => setActiveTab(tab)}
                                className={`px-2.5 py-1 rounded-md flex items-center gap-1.5 text-[12px] font-medium transition-colors duration-150 relative shrink-0 outline-none ${
                                    isActive
                                        ? 'text-text-primary font-semibold'
                                        : 'text-text-tertiary hover:text-text-secondary'
                                }`}
                            >
                                <span className={`material-symbols-outlined text-[15px] transition-colors ${isActive ? 'text-primary' : 'opacity-50'}`}>
                                    {iconName}
                                </span>
                                <span className="tracking-tight">{labelMap[tab]}</span>
                                {tab === 'problems' && problemCount > 0 && (
                                    <span className="px-1.5 py-0.2 rounded-full text-[9px] font-extrabold bg-rose-500/20 text-rose-400 border border-rose-500/30 animate-pulse">
                                        {problemCount}
                                    </span>
                                )}
                            </button>
                        );
                    })}
                </div>

                <div className="flex items-center gap-1.5 shrink-0 pl-2">
                    {connectionError && (
                        <span className="text-[10px] text-rose-400 mr-2 flex items-center gap-1 bg-rose-500/10 px-2.5 py-0.5 rounded-full border border-rose-500/20">
                            <span className="material-symbols-outlined text-xs">warning</span>
                            {connectionError}
                        </span>
                    )}

                    {/* Quick Clear Current Logs Button */}
                    <button
                        onClick={handleClearCurrentTab}
                        className="w-7 h-7 flex items-center justify-center hover:bg-bg-active rounded-lg transition-all text-text-secondary hover:text-text-primary border-0 cursor-pointer"
                        data-tooltip="Clear Output"
                    >
                        <span className="material-symbols-outlined text-[16px]">delete_sweep</span>
                    </button>

                    {!isEmbedded && (
                        <>
                            <button
                                onClick={toggleExpandCollapse}
                                className="w-7 h-7 flex items-center justify-center hover:bg-bg-active rounded-lg transition-all text-text-secondary hover:text-text-primary"
                                data-tooltip={isCollapsed ? "Expand Terminal" : "Collapse Terminal"}
                            >
                                <span className={`material-symbols-outlined text-[18px] ${isCollapsed ? 'text-primary' : ''}`}>
                                    {isCollapsed ? 'keyboard_arrow_up' : 'keyboard_arrow_down'}
                                </span>
                            </button>
                            <button
                                onClick={onClose}
                                className="w-7 h-7 flex items-center justify-center hover:bg-rose-500/20 rounded-lg transition-all text-text-secondary hover:text-rose-400"
                                data-tooltip="Close Terminal"
                            >
                                <span className="material-symbols-outlined text-[18px]">close</span>
                            </button>
                        </>
                    )}
                </div>
            </div>

            {/* Content Area — Keep-Alive Sub-views toggled by CSS display */}
            {isOpen && (
                <div 
                    className="flex-1 w-full min-w-0 overflow-hidden bg-app relative flex flex-col"
                    style={{ display: isCollapsed ? 'none' : 'flex' }}
                >
                    {/* 1. Serial Monitor View */}
                    <div className="w-full h-full flex flex-col flex-1 min-w-0 min-h-0" style={{ display: activeTab === 'serial' ? 'flex' : 'none' }}>
                        <SerialMonitorView
                            connectedPort={connectedPort}
                            isMonitoring={isMonitoring}
                            baudRate={baudRate}
                            detectedPorts={detectedPorts}
                            onConnect={onConnect}
                            onBaudChange={onBaudChange}
                            onToggleMonitor={handleToggleMonitor}
                            onContextMenu={(e) => handleContextMenu(e, 'serial')}
                            onMouseUp={() => handleMouseUp('serial')}
                        />
                    </div>

                    {/* 2. Compiler Output View */}
                    <div className="w-full h-full flex flex-col flex-1 min-w-0 min-h-0" style={{ display: activeTab === 'output' ? 'flex' : 'none' }}>
                        <CompilerOutputView
                            isCompiling={isCompiling}
                            compileStats={compileStats}
                            elapsedTime={elapsedTime}
                            onCancelCompile={onCancelCompile}
                            exportPath={exportPath}
                            onNavigateToError={navigateToError}
                            onContextMenu={(e) => handleContextMenu(e, 'output')}
                            onMouseUp={() => handleMouseUp('output')}
                        />
                    </div>

                    {/* 5. System Terminal (Interactive PTY Shell) */}
                    <div className="w-full h-full flex flex-col flex-1 min-w-0 min-h-0" style={{ display: activeTab === 'terminal' ? 'flex' : 'none' }}>
                        <SystemTerminalView
                            height={height}
                            onContextMenu={(e) => handleContextMenu(e, 'terminal')}
                            onMouseUp={() => handleMouseUp('terminal')}
                        />
                    </div>

                    {/* 6. Workspace Problems View */}
                    <div className="w-full h-full flex flex-col flex-1 min-w-0 min-h-0" style={{ display: activeTab === 'problems' ? 'flex' : 'none' }}>
                        <ProblemsView
                            clearedAfter={problemsClearedAt}
                            onNavigateToError={navigateToError}
                            onContextMenu={(e) => handleContextMenu(e, 'problems')}
                            onMouseUp={() => handleMouseUp('problems')}
                        />
                    </div>
                </div>
            )}

            {/* Terminal Context Menu / Selection Popup */}
            {contextMenu && (
                <div
                    ref={terminalMenuRef}
                    className={`fixed z-[100] p-1.5 rounded-xl border-0 shadow-[0_20px_50px_rgba(0,0,0,0.85)] overflow-hidden bg-panel animate-in fade-in zoom-in-95 duration-100 ${contextMenu.selectionText ? 'w-auto' : 'w-56'}`}
                    onMouseUp={(e) => e.stopPropagation()}
                    onMouseDown={(e) => e.stopPropagation()}
                    style={{
                        top: `${contextMenu.adjustedY ?? contextMenu.y}px`,
                        left: `${contextMenu.adjustedX ?? contextMenu.x}px`,
                    }}
                >
                    {contextMenu.selectionText ? (
                        <div className="flex items-center gap-1">
                            <button
                                onClick={() => {
                                    window.dispatchEvent(new CustomEvent('mention-to-ai', {
                                        detail: {
                                            type: 'selection',
                                            content: contextMenu.selectionText,
                                            label: 'Terminal Selection',
                                            source: 'terminal',
                                            metadata: { tab: contextMenu.tab }
                                        }
                                    }));
                                    setContextMenu(null);
                                }}
                                className="flex items-center gap-1.5 px-3 py-1.5 text-[11px] font-semibold text-on-primary bg-primary hover:bg-primary-bright transition-all rounded-lg shadow-md cursor-pointer border-0"
                            >
                                <span className="material-symbols-outlined text-[15px]">auto_awesome</span>
                                <span>Ask Arc</span>
                            </button>
                            <div className="w-px h-4 bg-bg-active mx-0.5" />
                            <button
                                onClick={async () => {
                                    if (contextMenu.selectionText) await copyToClipboard(contextMenu.selectionText);
                                    setContextMenu(null);
                                }}
                                className="p-1.5 text-text-secondary hover:text-text-primary transition-colors rounded-lg bg-bg-hover hover:bg-bg-active cursor-pointer border-0 flex items-center justify-center"
                                data-tooltip="Copy Selection"
                                aria-label="Copy Selection"
                            >
                                <span className="material-symbols-outlined text-[15px]">content_copy</span>
                            </button>
                        </div>
                    ) : (
                        <>
                            <div className="px-3 py-2 border-b border-white/5 mb-1 flex items-center gap-2">
                                <span className="material-symbols-outlined text-sm text-primary">
                                    {contextMenu.tab === 'serial' ? 'usb' : contextMenu.tab === 'output' ? 'memory' : contextMenu.tab === 'terminal' ? 'terminal' : 'error'}
                                </span>
                                <span className="text-xs text-text-primary font-medium capitalize">
                                    {contextMenu.tab} Menu
                                </span>
                            </div>
                            <button
                                onClick={async () => {
                                    const text = terminalLogs.map(l => l.message).join('\n');
                                    await copyToClipboard(text);
                                    setContextMenu(null);
                                }}
                                className="w-full flex items-center gap-2 px-3 py-1.5 text-xs text-text-secondary hover:text-text-primary hover:bg-bg-active rounded-md transition-colors text-left border-0 cursor-pointer"
                            >
                                <span className="material-symbols-outlined text-sm">content_copy</span>
                                Copy All
                            </button>
                            <button
                                onClick={() => {
                                    const text = terminalLogs.map(l => l.message).join('\n');
                                    window.dispatchEvent(new CustomEvent('mention-to-ai', {
                                        detail: {
                                            type: 'terminal-output',
                                            content: text,
                                            label: 'Build Output',
                                            source: 'terminal'
                                        }
                                    }));
                                    setContextMenu(null);
                                }}
                                className="w-full flex items-center gap-2 px-3 py-1.5 text-xs text-text-secondary hover:text-text-primary hover:bg-bg-active rounded-md transition-colors text-left font-medium border-0 cursor-pointer"
                            >
                                <span className="material-symbols-outlined text-sm text-primary">alternate_email</span>
                                Send to Arc
                            </button>
                        </>
                    )}
                </div>
            )}
        </div>
    );
};

export const GlobalTerminal = React.memo(GlobalTerminalComponent);
export default GlobalTerminal;

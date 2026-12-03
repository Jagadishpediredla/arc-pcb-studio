/**
 * XTerminal Component - Real interactive PTY terminal
 * Connected to persistent backend session via TerminalService
 */

import React, { useEffect, useRef } from 'react';
import { Terminal, type ITheme } from 'xterm';
import { FitAddon } from 'xterm-addon-fit';
import { WebLinksAddon } from 'xterm-addon-web-links';
import 'xterm/css/xterm.css';
import { terminalService } from '../../services/terminalService';

function getTerminalTheme(): ITheme {
    const rootStyle = getComputedStyle(document.documentElement);
    const token = (key: string) => rootStyle.getPropertyValue(key).trim();
    const background = token('--bg-panel');
    const foreground = token('--text-main');
    const colors = {
        red: token('--accent-rose'),
        green: token('--accent-emerald'),
        yellow: token('--accent-amber'),
        blue: token('--accent-blue'),
        magenta: token('--accent-violet'),
        cyan: token('--accent-cyan'),
    };
    return {
        background, foreground,
        cursor: token('--text-accent'),
        cursorAccent: background,
        selectionBackground: token('--bg-active'),
        black: token('--text-secondary'),
        white: foreground,
        brightBlack: token('--text-muted'),
        brightWhite: foreground,
        ...colors,
        brightRed: colors.red,
        brightGreen: colors.green,
        brightYellow: colors.yellow,
        brightBlue: colors.blue,
        brightMagenta: colors.magenta,
        brightCyan: colors.cyan,
    };
}

interface XTerminalProps {
    height?: number;
    className?: string;
    terminalId?: string; // Optional custom ID, defaults to 'user-terminal'
}

export const XTerminal: React.FC<XTerminalProps> = ({
    height = 300,
    className = '',
    terminalId = 'user-terminal'
}) => {
    const terminalRef = useRef<HTMLDivElement>(null);
    const xtermRef = useRef<Terminal | null>(null);
    const fitAddonRef = useRef<FitAddon | null>(null);

    useEffect(() => {
        if (!terminalRef.current) return;

        // Initialize xterm.js with crisp, true monospaced font stack for fixed grid alignment
        const term = new Terminal({
            theme: getTerminalTheme(),
            fontFamily: 'Consolas, "Cascadia Code", "Fira Code", Menlo, Monaco, "Courier New", monospace',
            fontSize: 12,
            lineHeight: 1.25,
            letterSpacing: 0,
            cursorBlink: true,
            cursorStyle: 'block',
            allowProposedApi: true,
        });

        const fitAddon = new FitAddon();
        const webLinksAddon = new WebLinksAddon();
        term.loadAddon(fitAddon);
        term.loadAddon(webLinksAddon);

        let disposed = false;

        term.open(terminalRef.current);
        const syncTheme = () => { term.options.theme = getTerminalTheme(); };
        window.addEventListener('arc-theme-changed', syncTheme);
        if (terminalRef.current.clientWidth > 0 && terminalRef.current.clientHeight > 0) {
            try {
                fitAddon.fit();
            } catch (_) {}
        }

        if (typeof document !== 'undefined' && (document as any).fonts?.ready) {
            (document as any).fonts.ready.then(() => {
                if (disposed || !terminalRef.current) return;
                if (terminalRef.current.clientWidth > 0 && terminalRef.current.clientHeight > 0) {
                    try {
                        fitAddon.fit();
                    } catch (_) {}
                }
            });
        }

        // 1. Send all input to backend PTY
        term.onData((data) => {
            terminalService.write(terminalId, data);
        });
        let selectionTimeout: ReturnType<typeof setTimeout> | null = null;
        let fitRafId: number | null = null;

        // 2. Initialize Backend Session
        const initSession = async () => {
            await terminalService.createTerminal(terminalId, term.cols, term.rows);
            if (disposed) return undefined;

            // Restore previous buffer so we don't blank out on remounts (tab switching fix)
            const existingBuffer = terminalService.getBuffer(terminalId);
            if (existingBuffer) {
                term.write(existingBuffer);
            }

            // 3. Listen for output from backend
            let cleanup = terminalService.onData(terminalId, (data) => {
                if (!disposed) term.write(data);
            });

            // 4. Handle Selections for "Ask Arc" popup
            let isMouseDown = false;

            // Track mouse state to avoid showing popup during drag
            const termElement = terminalRef.current;
            if (termElement) {
                const handleMouseDown = () => { isMouseDown = true; };
                termElement.addEventListener('mousedown', handleMouseDown);
                
                // Use window mouseup to ensure we catch it even if mouse leaves terminal
                const handleGlobalMouseUp = () => {
                    if (isMouseDown) {
                        isMouseDown = false;
                        const selection = term.getSelection();
                        if (selection && selection.trim().length > 0) {
                            dispatchSelection(selection.trim());
                        }
                    }
                };
                window.addEventListener('mouseup', handleGlobalMouseUp);
                
                // Ensure cleanup
                const originalCleanup = cleanup;
                cleanup = () => {
                    termElement.removeEventListener('mousedown', handleMouseDown);
                    window.removeEventListener('mouseup', handleGlobalMouseUp);
                    if (originalCleanup) originalCleanup();
                };
            }

            const dispatchSelection = (text: string) => {
                const el = terminalRef.current;
                if (el) {
                    const rect = el.getBoundingClientRect();
                    window.dispatchEvent(new CustomEvent('terminal-selection-change', {
                        detail: {
                            text: text,
                            rect: rect,
                            tab: 'terminal'
                        }
                    }));
                }
            };

            term.onSelectionChange(() => {
                if (selectionTimeout) clearTimeout(selectionTimeout);
                selectionTimeout = setTimeout(() => {
                    if (disposed) return;
                    if (isMouseDown) return; // Wait for mouseup if dragging
                    
                    const selection = term.getSelection();
                    if (selection && selection.trim().length > 0) {
                        dispatchSelection(selection.trim());
                    }
                }, 250); // Debounce for keyboard selection
            });

            // Resize listener
            term.onResize((size) => {
                terminalService.resize(terminalId, size.cols, size.rows);
            });

            return cleanup;
        };

        let cleanupFn: (() => void) | undefined;
        initSession().then(cleanup => {
            if (disposed) {
                if (cleanup) cleanup();
                return;
            }
            cleanupFn = cleanup;
        }).catch(() => {});

        // Store refs
        xtermRef.current = term;
        fitAddonRef.current = fitAddon;

        // Handle container & window resize (rAF-throttled to avoid PTY resize IPC storms)
        const handleFit = () => {
            if (disposed || fitRafId !== null) return;
            fitRafId = requestAnimationFrame(() => {
                fitRafId = null;
                if (disposed || !terminalRef.current || !fitAddonRef.current) return;
                if (terminalRef.current.clientWidth > 0 && terminalRef.current.clientHeight > 0) {
                    try {
                        fitAddonRef.current.fit();
                    } catch (e) {
                        // ignore
                    }
                }
            });
        };

        const resizeObserver = new ResizeObserver(() => {
            handleFit();
        });
        if (terminalRef.current) {
            resizeObserver.observe(terminalRef.current);
        }

        window.addEventListener('resize', handleFit);
        window.addEventListener('arc-terminal-resize', handleFit);

        const handleClearTerminal = () => {
            try {
                term.clear();
            } catch (e) { }
        };
        window.addEventListener('arc-clear-terminal', handleClearTerminal);

        return () => {
            disposed = true;
            if (fitRafId !== null) {
                cancelAnimationFrame(fitRafId);
                fitRafId = null;
            }
            if (selectionTimeout) {
                clearTimeout(selectionTimeout);
                selectionTimeout = null;
            }
            resizeObserver.disconnect();
            window.removeEventListener('resize', handleFit);
            window.removeEventListener('arc-theme-changed', syncTheme);
            window.removeEventListener('arc-terminal-resize', handleFit);
            window.removeEventListener('arc-clear-terminal', handleClearTerminal);
            if (cleanupFn) cleanupFn();
            term.dispose();
        };
    }, [terminalId]);

    // Refit on height change
    useEffect(() => {
        if (fitAddonRef.current && terminalRef.current && terminalRef.current.clientWidth > 0) {
            const timer = setTimeout(() => {
                try {
                    fitAddonRef.current?.fit();
                } catch (e) { }
            }, 50);
            return () => clearTimeout(timer);
        }
    }, [height]);

    return (
        <div
            ref={terminalRef}
            className={`w-full h-full min-w-0 bg-panel p-1.5 ${className}`}
            style={{ width: '100%', height: '100%' }}
        />
    );
};

export default XTerminal;

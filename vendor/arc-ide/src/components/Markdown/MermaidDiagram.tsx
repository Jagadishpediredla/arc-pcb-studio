import React, { useEffect, useId, useMemo, useRef, useState, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { GenerativeUiFallback } from './GenerativeUiFallback';
import { dispatchAutoHealRender } from '../../utils/generativeUiHealing';
import { sanitizeSvg } from '../../utils/htmlSanitizer';

interface MermaidDiagramProps {
    chart: string;
    className?: string;
    onTag?: () => void;
    headless?: boolean;
}

// Global SVG Cache: prevents re-render flicker during virtualization / scrolling and persists across session reloads
const svgCache = new Map<string, string>();

try {
    const raw = sessionStorage.getItem('arc_mermaid_svg_cache_v5');
    if (raw) {
        const parsed = JSON.parse(raw);
        Object.entries(parsed).forEach(([k, v]) => {
            if (typeof v === 'string') svgCache.set(k, v);
        });
    }
} catch (_) {}

function persistSvgCache() {
    try {
        const rec: Record<string, string> = {};
        let count = 0;
        for (const [k, v] of svgCache.entries()) {
            if (count++ > 80) break;
            rec[k] = v;
        }
        sessionStorage.setItem('arc_mermaid_svg_cache_v5', JSON.stringify(rec));
    } catch (_) {}
}

let mermaidInitPromise: Promise<void> | null = null;

const ensureMermaidInitialized = (mermaid: any): Promise<void> => {
    if (!mermaidInitPromise) {
        mermaidInitPromise = Promise.resolve().then(() => {
            mermaid.initialize({
                startOnLoad: false,
                theme: 'base',
                darkMode: true,
                securityLevel: 'strict',
                fontFamily: 'Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
                fontSize: 13,
                themeVariables: {
                    darkMode: true,
                    background: 'transparent',
                    fontSize: '12.5px',
                    fontFamily: 'Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
                    primaryColor: '#1A2234',
                    primaryBorderColor: '#38BDF8',
                    primaryTextColor: '#FFFFFF',
                    secondaryColor: '#1E293B',
                    secondaryBorderColor: '#38BDF8',
                    secondaryTextColor: '#FFFFFF',
                    tertiaryColor: '#161B24',
                    tertiaryBorderColor: '#38BDF8',
                    tertiaryTextColor: '#FFFFFF',
                    mainBkg: '#1A2234',
                    nodeBkg: '#1A2234',
                    nodeBorder: '#38BDF8',
                    clusterBkg: '#0F131A',
                    clusterBorder: 'rgba(255,255,255,0.16)',
                    titleColor: '#FFFFFF',
                    edgeLabelBackground: '#12151D',
                    lineColor: '#38BDF8',
                    defaultLinkColor: '#38BDF8',
                    arrowheadColor: '#38BDF8',
                    actorBkg: '#1A2234',
                    actorBorder: '#38BDF8',
                    actorTextColor: '#FFFFFF',
                    actorLineColor: '#38BDF8',
                    actorFontSize: '12.5px',
                    signalColor: '#38BDF8',
                    signalTextColor: '#FFFFFF',
                    labelBoxBkgColor: '#161B24',
                    labelBoxBorderColor: 'rgba(255,255,255,0.2)',
                    labelColor: '#FFFFFF',
                    noteFontSize: '11.5px',
                    messageFontSize: '11.5px',
                    errorBkgColor: '#27272a',
                    errorTextColor: '#fca5a5',
                },
                flowchart: { 
                    useMaxWidth: true, 
                    htmlLabels: true, 
                    curve: 'basis', 
                    padding: 10, 
                    nodeSpacing: 28, 
                    rankSpacing: 28 
                },
                sequence: {
                    useMaxWidth: true, 
                    actorMargin: 28, 
                    boxMargin: 8,
                    messageMargin: 20, 
                    mirrorActors: false, 
                    showSequenceNumbers: false
                },
                gantt: { useMaxWidth: false },
            });
        });
    }
    return mermaidInitPromise;
};

export const MermaidDiagram: React.FC<MermaidDiagramProps> = ({ chart, className = '', onTag, headless = false }) => {
    const reactId = useId();
    const elementId = useMemo(() => `mermaid_${reactId.replace(/[:]/g, '_')}`, [reactId]);
    
    const chartTitle = useMemo(() => {
        const titleMatch = chart.match(/title\s+([^\n\r]+)/i);
        if (titleMatch) return titleMatch[1].trim();
        const firstComment = chart.match(/%%([^\n\r]+)/);
        if (firstComment) return firstComment[1].trim();
        return 'Architecture Diagram';
    }, [chart]);
    
    const [svg, setSvg] = useState(() => svgCache.get(chart) || '');
    const [error, setError] = useState<string | null>(null);
    const [zoom, setZoom] = useState(0.95);
    const [isFullscreen, setIsFullscreen] = useState(false);
    const [isPanning, setIsPanning] = useState(false);
    const [panOffset, setPanOffset] = useState({ x: 0, y: 0 });
    const panStart = useRef<{ x: number; y: number; ox: number; oy: number } | null>(null);
    const containerRef = useRef<HTMLDivElement>(null);

    useEffect(() => {
        let cancelled = false;
        
        if (svgCache.has(chart)) {
            const cachedSvg = svgCache.get(chart);
            if (cachedSvg && cachedSvg !== svg) {
                setSvg(cachedSvg);
                setError(null);
            }
            return;
        }

        const preprocessChart = (code: string) => {
            const processed = code.trim().replace(/^mermaid\s+/i, '');

            const classDefs = [
                'classDef v_primary fill:#1E3A8A,stroke:#60A5FA,color:#fff,rx:6,ry:6',
                'classDef v_secondary fill:#0C4A6E,stroke:#38BDF8,color:#fff,rx:6,ry:6',
                'classDef v_tertiary fill:#065F46,stroke:#34D399,color:#fff,rx:6,ry:6',
                'classDef v_accent fill:#78350F,stroke:#FBBF24,color:#fff,rx:6,ry:6',
                'classDef v_rose fill:#881337,stroke:#FB7185,color:#fff,rx:6,ry:6',
                'classDef v_indigo fill:#312E81,stroke:#818CF8,color:#fff,rx:6,ry:6',
            ];

            const withoutComments = processed.replace(/^(?:\s*%%[^\n]*\r?\n)+/g, '').trim();
            if (!withoutComments.match(/^(graph|flowchart)\s+(TD|TB|LR|BT|RL)\b/i)) return processed;

            const excludedKeywords = new Set([
                'graph', 'flowchart', 'subgraph', 'end', 'direction',
                'style', 'class', 'classdef', 'linkstyle', 'click',
                'participant', 'actor', 'note',
            ]);
            const nodeIds = new Set<string>();
            const idRegex = /^[\s]*([a-zA-Z0-9_-]+)(?=\s*(?:\[|\(|\{|\||--|\.-|==>))/gm;
            let match;
            while ((match = idRegex.exec(processed)) !== null) {
                const id = match[1];
                if (id && !excludedKeywords.has(id.toLowerCase())) {
                    nodeIds.add(id);
                }
            }

            const nodeAssignments: string[] = [];
            Array.from(nodeIds).forEach((id, index) => {
                const classType = `v_${['primary', 'secondary', 'tertiary', 'accent', 'rose', 'indigo'][index % 6]}`;
                nodeAssignments.push(`class ${id} ${classType};`);
            });

            if (nodeAssignments.length === 0) return processed;
            return `${processed}\n\n${classDefs.join('\n')}\n${nodeAssignments.join('\n')}`;
        };

        const renderDiagram = async () => {
            try {
                const mermaidModule = await import('mermaid');
                const mermaid = mermaidModule.default;
                await ensureMermaidInitialized(mermaid);

                const unique = `${elementId}_${Date.now()}`;
                const finalChart = preprocessChart(chart);

                try {
                    await mermaid.parse(finalChart);
                } catch (parseErr) {
                    if (!cancelled) {
                        setError('Invalid Mermaid syntax - skipped rendering to protect layout.');
                        setSvg('');
                    }
                    return;
                }

                const { svg: rendered } = await mermaid.render(unique, finalChart);
                if (!cancelled) {
                    // Clean and strip restrictive max-width inline styles and prevent raw black SVG defaults
                    let styledSvg = rendered
                        .replace(/style="([^"]*)"/i, (_match, inner) => {
                            const cleaned = inner.replace(/max-width:\s*[^;]+;?/gi, '').trim();
                            return `style="max-width: 100%; height: auto; font-family: inherit; background: transparent; ${cleaned}"`;
                        })
                        .replace(/class="node "/g, 'class="node" ')
                        .replace(/fill="(?:#000000|#000|black)"/gi, 'fill="var(--bg-elevated)"')
                        .replace(/#1A2234/gi, 'var(--bg-elevated)')
                        .replace(/#1E293B/gi, 'var(--bg-elevated-hover)')
                        .replace(/#161B24/gi, 'var(--bg-card)')
                        .replace(/#12151D/gi, 'var(--bg-card)')
                        .replace(/#0F131A/gi, 'var(--bg-panel)')
                        .replace(/#38BDF8/gi, 'var(--primary-bright)')
                        .replace(/stroke:\s*none/gi, 'stroke: var(--primary-bright)');

                    if (!styledSvg.includes('max-width: 100%')) {
                        styledSvg = styledSvg.replace(/<svg\s+/i, '<svg style="max-width: 100%; height: auto; font-family: inherit; background: transparent;" ');
                    }

                    svgCache.set(chart, styledSvg);
                    persistSvgCache();
                    setSvg(styledSvg);
                    setError(null);
                }
            } catch (err) {
                if (!cancelled) {
                    const message = err instanceof Error ? err.message : 'Failed to render Mermaid diagram';
                    setError(message);
                    setSvg('');
                }
            }
        };

        renderDiagram();
        return () => { cancelled = true; };
    }, [chart, elementId]);

    const hasDispatchedRef = useRef<boolean>(false);
    useEffect(() => {
        if (error && !hasDispatchedRef.current) {
            hasDispatchedRef.current = true;
            dispatchAutoHealRender({
                error,
                rawSnippet: chart,
                type: 'Mermaid Diagram (<mermaid>)'
            });
        }
    }, [error, chart]);

    const handleMouseDown = (e: React.MouseEvent) => {
        if (headless || e.button !== 0) return;
        setIsPanning(true);
        panStart.current = { x: e.clientX, y: e.clientY, ox: panOffset.x, oy: panOffset.y };
    };
    const handleMouseMove = (e: React.MouseEvent) => {
        if (!isPanning || !panStart.current) return;
        setPanOffset({
            x: panStart.current.ox + (e.clientX - panStart.current.x),
            y: panStart.current.oy + (e.clientY - panStart.current.y),
        });
    };
    const handleMouseUp = () => {
        setIsPanning(false);
        panStart.current = null;
    };

    useEffect(() => {
        if (headless) return;
        const el = containerRef.current;
        if (!el) return;
        const onNativeWheel = (e: WheelEvent) => {
            if (!e.ctrlKey) return;
            if (e.cancelable) e.preventDefault();
            const delta = -e.deltaY * 0.01;
            setZoom(z => Math.min(5, Math.max(0.35, parseFloat((z + delta).toFixed(3)))));
        };
        el.addEventListener('wheel', onNativeWheel, { passive: false });
        return () => el.removeEventListener('wheel', onNativeWheel);
    }, [headless, isFullscreen]);

    // Auto-fit & Auto-Scale: In chat keeps diagrams sleek and low without taking massive space; In fullscreen scales to fit
    const fitToCanvas = useCallback(() => {
        if (!containerRef.current) return;
        const svgEl = containerRef.current.querySelector('svg');
        if (!svgEl) return;

        try {
            const bbox = svgEl.getBBox();
            const padding = isFullscreen ? 40 : 20;
            const cw = containerRef.current.clientWidth - padding;
            const ch = containerRef.current.clientHeight - padding;

            if (bbox.width > 0 && bbox.height > 0) {
                const scaleX = cw / bbox.width;
                const scaleY = ch / bbox.height;
                const targetScale = Math.min(scaleX, scaleY);
                // In chat: scale down if diagram exceeds container, but cap at 1.0 so small diagrams don't blow up huge
                const maxAllowedZoom = isFullscreen ? 1.5 : 1.0;
                const finalZoom = Math.min(maxAllowedZoom, Math.max(0.35, parseFloat(targetScale.toFixed(2))));
                setZoom(finalZoom);
                setPanOffset({ x: 0, y: 0 });
            }
        } catch (e) {
            setZoom(1.0);
            setPanOffset({ x: 0, y: 0 });
        }
    }, [isFullscreen]);

    const resetView = () => { 
        setZoom(1.0); 
        setPanOffset({ x: 0, y: 0 }); 
    };

    useEffect(() => {
        setZoom(1.0);
        setPanOffset({ x: 0, y: 0 });
    }, [chart, isFullscreen]);

    useEffect(() => {
        if (!isFullscreen) return;
        const handleKeyDown = (e: KeyboardEvent) => {
            if (e.key === 'Escape') {
                e.preventDefault();
                setIsFullscreen(false);
                resetView();
            }
        };
        window.addEventListener('keydown', handleKeyDown);
        return () => window.removeEventListener('keydown', handleKeyDown);
    }, [isFullscreen]);

    const handleDownload = useCallback(async () => {
        if (!containerRef.current) return;
        const diagramEl = containerRef.current.querySelector('.mermaid-diagram') as HTMLElement;
        if (!diagramEl) return;

        try {
            const { toPng } = await import('html-to-image');
            const rect = diagramEl.getBoundingClientRect();
            const baseWidth = diagramEl.clientWidth || rect.width || 1000;
            const baseHeight = diagramEl.clientHeight || rect.height || 700;

            const padding = 32;
            const canvasWidth = baseWidth + (padding * 2);
            const canvasHeight = baseHeight + (padding * 2);

            const dataURL = await toPng(diagramEl, {
                backgroundColor: (typeof window !== "undefined" ? window.getComputedStyle(document.documentElement).getPropertyValue("--bg-card").trim() : "") || '#12151D',
                pixelRatio: 2.5,
                width: canvasWidth,
                height: canvasHeight,
                style: {
                    transform: 'none',
                    margin: '0',
                    padding: `${padding}px`,
                    width: `${baseWidth}px`,
                    height: `${baseHeight}px`,
                }
            });
            const base64Data = dataURL.replace(/^data:image\/png;base64,/, '');
            const binaryString = window.atob(base64Data);
            const len = binaryString.length;
            const bytes = new Uint8Array(len);
            for (let i = 0; i < len; i++) {
                bytes[i] = binaryString.charCodeAt(i);
            }

            const { invoke } = await import('@tauri-apps/api/core');
            const homeDir = await invoke<string>('get_home_dir');
            const isWindows = homeDir.includes('\\') || homeDir.includes(':');
            const sep = isWindows ? '\\' : '/';
            const downloadsDir = `${homeDir}${sep}Downloads`;
            const fileName = `diagram-${elementId}.png`;
            const fullPath = `${downloadsDir}${sep}${fileName}`;

            await invoke('write_file_binary', { path: fullPath, data: Array.from(bytes) });

            const { arcToast } = await import('../../utils/toast');
            arcToast.success('Diagram Downloaded', `Saved to: ${fullPath}`);
        } catch (err: any) {
            console.error('[MermaidDiagram] Download failed:', err);
            const { arcToast } = await import('../../utils/toast');
            arcToast.error('Download Failed', err?.message || String(err));
        }
    }, [elementId]);

    const handleTag = useCallback(() => {
        if (onTag) {
            onTag();
            return;
        }
        window.dispatchEvent(new CustomEvent('mention-to-ai', {
            detail: {
                type: 'mermaid',
                content: chart,
                label: chartTitle || 'Architecture Diagram',
                metadata: { source: 'chat', type: 'mermaid' }
            }
        }));
    }, [onTag, chart, chartTitle]);

    if (error) {
        return (
            <GenerativeUiFallback
                type="Mermaid Diagram (<mermaid>)"
                title="Mermaid Syntax Error"
                icon="account_tree"
                error={error}
                rawSnippet={chart}
                className={className}
                onTag={onTag}
            />
        );
    }

    if (!svg) {
        return (
            <div className={`my-3 rounded-2xl bg-card p-6 border-none shadow-card ${className}`}>
                <div className="flex items-center gap-3 text-xs font-semibold text-zinc-400">
                    <span className="inline-flex h-4 w-4 animate-spin rounded-full border-2 border-sky-400 border-t-transparent" />
                    Rendering Diagram...
                </div>
            </div>
        );
    }

    const Controls = (isFS: boolean) => {
        if (!isFS) {
            // Normal hover: strictly ONLY Tag and Full Screen allowed
            return (
                <div className="flex items-center gap-1">
                    <button
                        type="button"
                        onClick={(e) => { e.stopPropagation(); handleTag(); }}
                        className="p-1.5 rounded-lg text-text-secondary hover:text-text-primary hover:bg-elevated-hover transition-colors border-0 bg-transparent cursor-pointer active:scale-95"
                        title="Tag in Chat"
                        aria-label="Tag in Chat"
                    >
                        <span className="material-symbols-outlined text-[15px]">add_comment</span>
                    </button>
                    <button
                        type="button"
                        onClick={() => setIsFullscreen(true)}
                        className="p-1.5 rounded-lg text-text-secondary hover:text-text-primary hover:bg-elevated-hover transition-colors border-0 bg-transparent cursor-pointer active:scale-95"
                        title="Full Screen"
                        aria-label="Full Screen"
                    >
                        <span className="material-symbols-outlined text-[15px]">open_in_full</span>
                    </button>
                </div>
            );
        }

        // Fullscreen Inspector: Compact slim toolbar controls
        return (
            <div className="flex items-center gap-0.5">
                <div className="flex items-center rounded-md mr-0.5 bg-transparent">
                    <button
                        type="button"
                        onClick={() => setZoom(z => Math.max(0.35, parseFloat((z - 0.2).toFixed(2))))}
                        className="p-1 rounded-md text-text-secondary hover:text-text-primary hover:bg-elevated-hover transition-colors border-0 bg-transparent cursor-pointer active:scale-95"
                        title="Zoom Out"
                    >
                        <span className="material-symbols-outlined text-[14px]">remove</span>
                    </button>
                    <button
                        type="button"
                        onClick={resetView}
                        className="px-1 h-5 text-[10px] font-medium text-text-secondary hover:text-text-primary font-mono transition-colors border-0 bg-transparent cursor-pointer"
                        title="Reset Zoom (95%)"
                    >
                        {Math.round(zoom * 100)}%
                    </button>
                    <button
                        type="button"
                        onClick={() => setZoom(z => Math.min(5, parseFloat((z + 0.2).toFixed(2))))}
                        className="p-1 rounded-md text-text-secondary hover:text-text-primary hover:bg-elevated-hover transition-colors border-0 bg-transparent cursor-pointer active:scale-95"
                        title="Zoom In"
                    >
                        <span className="material-symbols-outlined text-[14px]">add</span>
                    </button>
                </div>

                <button
                    type="button"
                    onClick={fitToCanvas}
                    className="p-1 rounded-md text-text-secondary hover:text-text-primary hover:bg-elevated-hover transition-colors border-0 bg-transparent cursor-pointer active:scale-95"
                    title="Fit to Screen"
                >
                    <span className="material-symbols-outlined text-[14px]">fit_screen</span>
                </button>

                <button
                    type="button"
                    onClick={handleDownload}
                    className="p-1 rounded-md text-text-secondary hover:text-text-primary hover:bg-elevated-hover transition-colors border-0 bg-transparent cursor-pointer active:scale-95"
                    title="Download PNG"
                >
                    <span className="material-symbols-outlined text-[14px]">download</span>
                </button>

                <button
                    type="button"
                    onClick={(e) => { e.stopPropagation(); handleTag(); }}
                    className="p-1 rounded-md text-text-secondary hover:text-text-primary hover:bg-elevated-hover transition-colors border-0 bg-transparent cursor-pointer active:scale-95"
                    title="Tag in Chat"
                >
                    <span className="material-symbols-outlined text-[14px]">add_comment</span>
                </button>

                <button
                    type="button"
                    onClick={() => { setIsFullscreen(false); resetView(); }}
                    className="p-1 rounded-md text-text-secondary hover:text-text-primary hover:bg-elevated-hover transition-colors border-0 bg-transparent cursor-pointer active:scale-95"
                    title="Exit Fullscreen"
                >
                    <span className="material-symbols-outlined text-[14px]">close_fullscreen</span>
                </button>
            </div>
        );
    };

    const DiagramContent = (
        <div
            className={`overflow-hidden h-full w-full flex items-center justify-center ${
                isFullscreen ? 'p-2 md:p-3' : 'p-2 sm:p-3'
            }`}
            ref={containerRef}
            style={{
                cursor: isPanning ? 'grabbing' : 'grab',
                userSelect: 'none',
                minHeight: isFullscreen ? '100%' : '140px',
                maxHeight: isFullscreen ? 'none' : '260px',
            }}
            onMouseDown={handleMouseDown}
            onMouseMove={handleMouseMove}
            onMouseUp={handleMouseUp}
            onMouseLeave={handleMouseUp}
        >
            <style>
                {`
                    .mermaid-diagram {
                        width: 100% !important;
                        max-width: 100% !important;
                        display: flex !important;
                        justify-content: center !important;
                        align-items: center !important;
                    }
                    .mermaid-diagram svg {
                        max-width: ${isFullscreen ? '92vw' : '100%'} !important;
                        max-height: ${isFullscreen ? '88vh' : '230px'} !important;
                        width: ${isFullscreen ? '100%' : 'auto'} !important;
                        height: auto !important;
                        display: block !important;
                    }
                    .mermaid-diagram .label div,
                    .mermaid-diagram .label span,
                    .mermaid-diagram foreignObject div {
                        white-space: normal !important;
                        word-break: break-word !important;
                        overflow-wrap: break-word !important;
                        font-size: 12.5px !important;
                        font-weight: 600 !important;
                        color: #FFFFFF !important;
                        line-height: 1.35 !important;
                        text-align: center !important;
                    }
                    .mermaid-diagram text {
                        font-size: 12px !important;
                        font-weight: 600 !important;
                        fill: #FFFFFF !important;
                    }
                    .mermaid-diagram .node rect,
                    .mermaid-diagram .node circle,
                    .mermaid-diagram .node ellipse,
                    .mermaid-diagram .node polygon,
                    .mermaid-diagram .node path {
                        fill: #1A2234;
                        stroke: #38BDF8;
                        stroke-width: 1.5px !important;
                    }
                    .mermaid-diagram .node.v_primary > rect,
                    .mermaid-diagram .node.v_primary > polygon,
                    .mermaid-diagram .node.v_primary > circle {
                        fill: #1E3A8A !important;
                        stroke: #60A5FA !important;
                    }
                    .mermaid-diagram .node.v_secondary > rect,
                    .mermaid-diagram .node.v_secondary > polygon,
                    .mermaid-diagram .node.v_secondary > circle {
                        fill: #0C4A6E !important;
                        stroke: #38BDF8 !important;
                    }
                    .mermaid-diagram .node.v_tertiary > rect,
                    .mermaid-diagram .node.v_tertiary > polygon,
                    .mermaid-diagram .node.v_tertiary > circle {
                        fill: #065F46 !important;
                        stroke: #34D399 !important;
                    }
                    .mermaid-diagram .node.v_accent > rect,
                    .mermaid-diagram .node.v_accent > polygon,
                    .mermaid-diagram .node.v_accent > circle {
                        fill: #78350F !important;
                        stroke: #FBBF24 !important;
                    }
                    .mermaid-diagram .node.v_rose > rect,
                    .mermaid-diagram .node.v_rose > polygon,
                    .mermaid-diagram .node.v_rose > circle {
                        fill: #881337 !important;
                        stroke: #FB7185 !important;
                    }
                    .mermaid-diagram .node.v_indigo > rect,
                    .mermaid-diagram .node.v_indigo > polygon,
                    .mermaid-diagram .node.v_indigo > circle {
                        fill: #312E81 !important;
                        stroke: #818CF8 !important;
                    }
                    .mermaid-diagram .edgePath path,
                    .mermaid-diagram .flowchart-link,
                    .mermaid-diagram path.path,
                    .mermaid-diagram .transition,
                    .mermaid-diagram .relation {
                        fill: none !important;
                        stroke: #38BDF8 !important;
                        stroke-width: 1.75px !important;
                    }
                    .mermaid-diagram .arrowheadPath,
                    .mermaid-diagram marker path,
                    .mermaid-diagram .marker {
                        fill: #38BDF8 !important;
                        stroke: #38BDF8 !important;
                    }
                    .mermaid-diagram .edgeLabel rect,
                    .mermaid-diagram .labelBkg {
                        fill: #12151D !important;
                        background-color: #12151D !important;
                    }
                    .mermaid-diagram .edgeLabel span,
                    .mermaid-diagram .edgeLabel p {
                        color: #E2E8F0 !important;
                    }
                    .mermaid-diagram .cluster rect {
                        fill: #0F131A !important;
                        stroke: rgba(255, 255, 255, 0.16) !important;
                        stroke-width: 1.25px !important;
                    }
                `}
            </style>
            <div
                style={{
                    transform: `translate(${panOffset.x}px, ${panOffset.y}px) scale(${zoom})`,
                    transformOrigin: 'center center',
                    transition: (headless || isPanning) ? 'none' : 'transform 0.2s cubic-bezier(0.2, 0, 0, 1)',
                    width: '100%',
                    maxWidth: '100%',
                    display: 'flex',
                    justifyContent: 'center',
                    alignItems: 'center',
                }}
            >
                <div
                    className="mermaid-diagram"
                    dangerouslySetInnerHTML={{ __html: sanitizeSvg(svg) }}
                />
            </div>
        </div>
    );

    if (headless) {
        return (
            <div className={`mermaid-headless-container w-full ${className}`}>
                <div
                    ref={containerRef}
                    className="mermaid-diagram w-full"
                    dangerouslySetInnerHTML={{ __html: sanitizeSvg(svg) }}
                />
            </div>
        );
    }

    const inlineCard = (
        <div className={`group/mermaid my-3.5 flex flex-col w-full bg-transparent border-0 shadow-none transition-all duration-300 ${className}`}>
            {/* Top Toolbar — Sits on chat background above the mermaid card */}
            <div className="flex items-center justify-between py-2 shrink-0 select-none px-1 bg-transparent">
                <div className="flex items-center gap-2 min-w-0">
                    <span className="material-symbols-outlined text-[15px] text-text-secondary">
                        account_tree
                    </span>
                    <span className="text-[12px] font-semibold text-text-primary truncate tracking-tight">
                        {chartTitle}
                    </span>
                </div>
                <div className="opacity-0 group-hover/mermaid:opacity-100 transition-opacity duration-200">
                    {Controls(false)}
                </div>
            </div>

            {/* Diagram Card Body — Compact and sleek in chat (140px-260px), stays visible even while fullscreen portal is open */}
            <div className="relative overflow-hidden w-full min-h-[140px] max-h-[260px] rounded-xl bg-card shadow-card border-0">
                {DiagramContent}
            </div>
        </div>
    );

    if (isFullscreen && typeof document !== 'undefined') {
        return (
            <>
                {inlineCard}
                {createPortal(
                    <div
                        className="fixed inset-0 z-[99990] flex flex-col bg-black/80 p-2 animate-in fade-in duration-150"
                        onClick={(e) => {
                            if (e.target === e.currentTarget) setIsFullscreen(false);
                        }}
                    >
                        <div className="flex-1 flex flex-col bg-app rounded-xl overflow-hidden shadow-panel-floating border-0 min-h-0">
                            <div className="flex items-center justify-between h-8 px-3 py-1 border-none bg-card select-none shrink-0" data-testid="mermaid-fs-header">
                                <div className="flex items-center gap-1.5 min-w-0">
                                    <span className="material-symbols-outlined text-[13px] text-text-secondary">account_tree</span>
                                    <span className="text-[11px] font-normal text-text-secondary truncate">{chartTitle}</span>
                                </div>
                                <div className="flex items-center shrink-0">
                                    {Controls(true)}
                                </div>
                            </div>
                            <div className="flex-1 relative overflow-hidden w-full min-h-0 bg-app">
                                {DiagramContent}
                            </div>
                        </div>
                    </div>,
                    document.body
                )}
            </>
        );
    }

    return inlineCard;
};

export default MermaidDiagram;

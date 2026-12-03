import React, { useCallback, useEffect, useRef, useState } from 'react';
import { SvgViewBox } from './svgCanvasUtils';
import { Stack3DLayerEntry } from './Pcb2dLayerStack3D';
import { ResolvedPcbComponentBox, drawHighlightedComponentGeometry } from './pcb2dHighlightRenderer';
import { InlineTooltip } from '../Common/InlineTooltip';

interface Pcb2dSeparatedStripProps {
    layers: Stack3DLayerEntry[];
    viewBox: SvgViewBox | null;
    flipped?: boolean;
    isFlipped?: boolean;
    rotationDeg?: number;
    activeLayerIndex?: number;
    selectedComp: ResolvedPcbComponentBox | null;
    onSoloLayer: (layerName: string, index?: number) => void;
    onSelectLayer?: (layerName: string, index?: number) => void;
    onCompareLayers?: (leftLayerName?: string, rightLayerName?: string) => void;
    onFlip?: () => void;
    onRotate?: () => void;
}

function getLayerFriendlyRole(name: string): string {
    if (name === 'F.Cu') return 'Top Copper';
    if (name === 'B.Cu') return 'Bottom Copper';
    if (/^In\d+\.Cu$/i.test(name)) return name.replace(/\.Cu$/i, '').toUpperCase();
    if (name === 'F.SilkS' || name === 'F.Silkscreen') return 'Top Silkscreen';
    if (name === 'B.SilkS' || name === 'B.Silkscreen') return 'Bottom Silkscreen';
    if (name === 'F.Mask') return 'Top Solder Mask';
    if (name === 'B.Mask') return 'Bottom Solder Mask';
    if (name === 'F.Paste') return 'Top Solder Paste';
    if (name === 'B.Paste') return 'Bottom Solder Paste';
    if (name === 'Edge.Cuts') return 'Board Outline';
    if (name.includes('Courtyard') || name.includes('CrtYd')) return 'Courtyard';
    if (name.includes('Fab')) return 'Fabrication';
    return 'Signal Layer';
}

const LayerCardCanvas: React.FC<{
    layer: Stack3DLayerEntry;
    viewBox: SvgViewBox | null;
    flipped: boolean;
    rotationDeg: number;
    selectedComp: ResolvedPcbComponentBox | null;
}> = ({ layer, viewBox, flipped, rotationDeg, selectedComp }) => {
    const canvasRef = useRef<HTMLCanvasElement | null>(null);

    const drawCard = useCallback(() => {
        const canvas = canvasRef.current;
        if (!canvas || !viewBox) return;

        const ctx = canvas.getContext('2d', { alpha: false });
        if (!ctx) return;

        const dpr = Math.min(typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1, 2);
        const cw = canvas.clientWidth;
        const ch = canvas.clientHeight;
        if (cw <= 0 || ch <= 0) return;

        canvas.width = Math.round(cw * dpr);
        canvas.height = Math.round(ch * dpr);

        ctx.save();
        ctx.scale(dpr, dpr);

        ctx.fillStyle = '#090B0E';
        ctx.fillRect(0, 0, cw, ch);

        const pad = 16;
        const availW = cw - pad * 2;
        const availH = ch - pad * 2;
        const scale = Math.min(availW / viewBox.width, availH / viewBox.height);

        const drawW = viewBox.width * scale;
        const drawH = viewBox.height * scale;
        const cx = cw * 0.5;
        const cy = ch * 0.5;

        ctx.save();
        ctx.translate(cx, cy);

        if (rotationDeg !== 0) {
            ctx.rotate((rotationDeg * Math.PI) / 180);
        }
        if (flipped) {
            ctx.scale(-1, 1);
        }

        if (layer.asset.baseCanvas.width <= 0 || layer.asset.baseCanvas.height <= 0 || drawW <= 0 || drawH <= 0) {
            ctx.restore();
            return;
        }
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(layer.asset.baseCanvas, -drawW * 0.5, -drawH * 0.5, drawW, drawH);

        // Highlight selected component pads & outlines on the relevant side/layer cards
        if (selectedComp) {
            const isBottomLayer = layer.name.startsWith('B.') || layer.name.includes('.Bottom');
            const isTopLayer = layer.name.startsWith('F.') || layer.name.includes('.Top');
            const compMatchesSide =
                (selectedComp.side === 'bottom' && isBottomLayer) ||
                (selectedComp.side === 'top' && isTopLayer) ||
                (!isBottomLayer && !isTopLayer);

            if (compMatchesSide) {
                ctx.save();
                ctx.scale(scale, scale);
                ctx.translate(
                    -(viewBox.minX + viewBox.width * 0.5),
                    -(viewBox.minY + viewBox.height * 0.5)
                );
                drawHighlightedComponentGeometry(
                    ctx,
                    selectedComp,
                    scale,
                    {
                        mainColor: selectedComp.side === 'bottom' ? '#FBBF24' : '#22D3EE',
                        padFill: selectedComp.side === 'bottom' ? 'rgba(251, 191, 36, 0.18)' : 'rgba(34, 211, 238, 0.18)',
                        glowColor: selectedComp.side === 'bottom' ? 'rgba(251, 191, 36, 0.72)' : 'rgba(34, 211, 238, 0.72)',
                    }
                );
                ctx.restore();
            }
        }

        ctx.restore();
        ctx.restore();
    }, [layer, viewBox, flipped, rotationDeg, selectedComp]);

    useEffect(() => {
        drawCard();
        const canvas = canvasRef.current;
        if (!canvas) return;
        const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => drawCard()) : null;
        ro?.observe(canvas);
        window.addEventListener('ecad-prepare-capture', drawCard);
        return () => {
            ro?.disconnect();
            window.removeEventListener('ecad-prepare-capture', drawCard);
        };
    }, [drawCard]);

    return <canvas ref={canvasRef} className="w-full h-full block rounded-xl pointer-events-none" />;
};

export const Pcb2dSeparatedStrip: React.FC<Pcb2dSeparatedStripProps> = ({
    layers,
    viewBox,
    flipped,
    isFlipped,
    rotationDeg,
    activeLayerIndex,
    selectedComp,
    onSoloLayer,
    onSelectLayer,
    onCompareLayers,
    onFlip,
    onRotate,
}) => {
    const containerRef = useRef<HTMLDivElement | null>(null);
    const [canScrollLeft, setCanScrollLeft] = useState(false);
    const [canScrollRight, setCanScrollRight] = useState(false);

    const isDraggingRef = useRef(false);
    const startXRef = useRef(0);
    const startYRef = useRef(0);
    const startScrollLeftRef = useRef(0);
    const hasDraggedRef = useRef(false);

    const effectiveFlipped = Boolean(flipped ?? isFlipped);
    const effectiveRotation = rotationDeg ?? 0;

    const updateScrollMetrics = useCallback(() => {
        const el = containerRef.current;
        if (!el) return;
        setCanScrollLeft(el.scrollLeft > 8);
        setCanScrollRight(el.scrollLeft + el.clientWidth < el.scrollWidth - 8);
    }, []);

    // Smooth scroll by a card width
    const scrollByStep = useCallback((direction: 'left' | 'right') => {
        const el = containerRef.current;
        if (!el) return;
        const distance = Math.max(320, el.clientWidth * 0.65);
        el.scrollBy({
            left: direction === 'left' ? -distance : distance,
            behavior: 'smooth',
        });
    }, []);

    // Native wheel interception with horizontal translation
    useEffect(() => {
        const el = containerRef.current;
        if (!el) return;

        updateScrollMetrics();
        const onScroll = () => updateScrollMetrics();
        el.addEventListener('scroll', onScroll, { passive: true });

        const ro = new ResizeObserver(() => updateScrollMetrics());
        ro.observe(el);

        const onWheel = (e: WheelEvent) => {
            e.preventDefault();
            e.stopPropagation();
            const delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
            el.scrollLeft += delta * 1.35;
            updateScrollMetrics();
        };

        el.addEventListener('wheel', onWheel, { passive: false });

        return () => {
            el.removeEventListener('scroll', onScroll);
            el.removeEventListener('wheel', onWheel);
            ro.disconnect();
        };
    }, [updateScrollMetrics, layers.length]);

    // Keyboard arrow navigation
    useEffect(() => {
        const onKeyDown = (e: KeyboardEvent) => {
            if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
            if (e.key === 'ArrowLeft') {
                e.preventDefault();
                scrollByStep('left');
            } else if (e.key === 'ArrowRight') {
                e.preventDefault();
                scrollByStep('right');
            }
        };
        window.addEventListener('keydown', onKeyDown);
        return () => window.removeEventListener('keydown', onKeyDown);
    }, [scrollByStep]);

    // Drag-to-scroll mouse handlers
    const handleMouseDown = (e: React.MouseEvent) => {
        const el = containerRef.current;
        if (!el || e.button !== 0) return;
        if ((e.target as HTMLElement).closest('button')) return;

        isDraggingRef.current = true;
        hasDraggedRef.current = false;
        startXRef.current = e.clientX;
        startYRef.current = e.clientY;
        startScrollLeftRef.current = el.scrollLeft;
    };

    const handleMouseMove = (e: React.MouseEvent) => {
        const el = containerRef.current;
        if (!isDraggingRef.current || !el) return;
        const dx = e.clientX - startXRef.current;
        const dy = e.clientY - startYRef.current;
        if (!hasDraggedRef.current && Math.hypot(dx, dy) > 10) {
            hasDraggedRef.current = true;
            el.style.cursor = 'grabbing';
        }
        if (hasDraggedRef.current) {
            el.scrollLeft = startScrollLeftRef.current - dx;
            updateScrollMetrics();
        }
    };

    const handleMouseUp = (e: React.MouseEvent) => {
        const dx = e.clientX - startXRef.current;
        const dy = e.clientY - startYRef.current;
        if (Math.hypot(dx, dy) <= 10) {
            hasDraggedRef.current = false;
        }
        isDraggingRef.current = false;
        if (containerRef.current) {
            containerRef.current.style.cursor = '';
        }
    };

    if (layers.length === 0) {
        return (
            <div className="w-full h-full flex items-center justify-center text-[13px] text-text-secondary">
                No layers to display
            </div>
        );
    }

    const boardAspect = viewBox && viewBox.height > 0 ? viewBox.width / viewBox.height : 1.2;

    return (
        <div
            className="relative w-full h-full overflow-hidden bg-[#0E1117] select-none flex flex-col"
            onMouseUp={handleMouseUp}
            onMouseLeave={handleMouseUp}
        >
            {/* Clear Top Mode Bar: Cards | Compare Side-by-Side */}
            {onCompareLayers && layers.length >= 2 && (
                <div className="px-4 pt-3 flex items-center justify-between gap-2 shrink-0 z-20">
                    <div
                        className="h-8 p-1 rounded-xl bg-[#161B24] flex items-center gap-1"
                        style={{ boxShadow: '0 4px 16px rgba(0, 0, 0, 0.4)' }}
                    >
                        <button
                            type="button"
                            className="h-6 px-2.5 rounded-lg bg-[#2563EB] text-white text-[11px] font-medium flex items-center gap-1.5 cursor-default border-0"
                        >
                            <span className="material-symbols-outlined text-[14px]">view_column</span>
                            <span>Cards</span>
                        </button>
                        <button
                            type="button"
                            onClick={() => onCompareLayers()}
                            className="h-6 px-2.5 rounded-lg bg-transparent hover:bg-[#222834] text-[#CBD5E1] hover:text-white text-[11px] font-medium flex items-center gap-1.5 cursor-pointer border-0 transition-colors"
                        >
                            <span className="material-symbols-outlined text-[14px]">compare</span>
                            <span>Compare</span>
                        </button>
                    </div>
                </div>
            )}
            {/* Left Scroll Floating Button */}
            {canScrollLeft && (
                <button
                    type="button"
                    onClick={() => scrollByStep('left')}
                    aria-label="Scroll left"
                    className="absolute left-3 top-1/2 -translate-y-1/2 z-20 w-9 h-9 rounded-full bg-card hover:bg-elevated text-text-primary flex items-center justify-center cursor-pointer transition-transform hover:scale-105"
                    style={{ boxShadow: '0 8px 24px rgba(0, 0, 0, 0.65)' }}
                >
                    <span className="material-symbols-outlined text-[18px]">chevron_left</span>
                </button>
            )}

            {/* Right Scroll Floating Button */}
            {canScrollRight && (
                <button
                    type="button"
                    onClick={() => scrollByStep('right')}
                    aria-label="Scroll right"
                    className="absolute right-3 top-1/2 -translate-y-1/2 z-20 w-9 h-9 rounded-full bg-card hover:bg-elevated text-text-primary flex items-center justify-center cursor-pointer transition-transform hover:scale-105"
                    style={{ boxShadow: '0 8px 24px rgba(0, 0, 0, 0.65)' }}
                >
                    <span className="material-symbols-outlined text-[18px]">chevron_right</span>
                </button>
            )}

            <div
                ref={containerRef}
                onMouseDown={handleMouseDown}
                onMouseMove={handleMouseMove}
                className="w-full flex-1 min-h-0 overflow-x-auto overflow-y-hidden flex items-center gap-5 px-8 pt-3 pb-16 scrollbar-thin cursor-grab"
                style={{ touchAction: 'pan-x', overscrollBehaviorX: 'contain' }}
            >
                {layers.map((layer, idx) => {
                    const isActive = idx === activeLayerIndex;
                    const role = getLayerFriendlyRole(layer.name);
                    const isCopper = layer.name.endsWith('.Cu');

                    return (
                        <div
                            key={layer.name}
                            onClick={() => {
                                if (hasDraggedRef.current) return;
                                onSoloLayer(layer.name, idx);
                            }}
                            onDoubleClick={() => {
                                onSoloLayer(layer.name, idx);
                            }}
                            className={`h-[88%] max-h-[700px] min-h-[380px] rounded-2xl p-4 flex flex-col shrink-0 cursor-pointer transition-all ${
                                isActive ? 'bg-card' : 'bg-card hover:bg-elevated'
                            }`}
                            style={{
                                width: `clamp(280px, calc((88vh - 120px) * ${boardAspect}), 560px)`,
                                boxShadow: isActive
                                    ? '0 12px 32px rgba(0, 0, 0, 0.65)'
                                    : '0 8px 24px rgba(0, 0, 0, 0.45)',
                            }}
                        >
                            {/* Card Header */}
                            <div className="flex items-center justify-between gap-2 mb-3 shrink-0">
                                <div className="flex items-center gap-2 min-w-0">
                                    <span
                                        className="w-2.5 h-2.5 rounded-full shrink-0"
                                        style={{ backgroundColor: layer.color }}
                                    />
                                    <span className="font-mono font-semibold text-white text-[13px] truncate">
                                        {layer.name}
                                    </span>
                                    <span
                                        className={`text-[10px] uppercase font-mono px-2 py-0.5 rounded-md shrink-0 ${
                                            isCopper
                                                ? 'bg-elevated text-[#38BDF8]'
                                                : 'bg-elevated text-text-secondary'
                                        }`}
                                    >
                                        {role}
                                    </span>
                                </div>

                                <div className="flex items-center gap-1 shrink-0">
                                    {onCompareLayers && layers.length >= 2 && (
                                        <InlineTooltip label="Compare Side-by-Side" side="top">
                                            <button
                                                type="button"
                                                onClick={(e) => {
                                                    e.stopPropagation();
                                                    onCompareLayers(layer.name);
                                                }}
                                                className="w-7 h-7 rounded-lg bg-elevated hover:bg-[#2563EB] text-[#CBD5E1] hover:text-white flex items-center justify-center transition-colors cursor-pointer border-0"
                                            >
                                                <span className="material-symbols-outlined text-[15px]">
                                                    compare
                                                </span>
                                            </button>
                                        </InlineTooltip>
                                    )}
                                    <InlineTooltip label="Open in 2D" side="top">
                                        <button
                                            type="button"
                                            onClick={(e) => {
                                                e.stopPropagation();
                                                onSoloLayer(layer.name, idx);
                                            }}
                                            className="w-7 h-7 rounded-lg bg-elevated hover:bg-[#2563EB] text-[#CBD5E1] hover:text-white flex items-center justify-center transition-colors cursor-pointer border-0"
                                        >
                                            <span className="material-symbols-outlined text-[15px]">
                                                center_focus_strong
                                            </span>
                                        </button>
                                    </InlineTooltip>
                                </div>
                            </div>

                            {/* Card Canvas Area */}
                            <div className="flex-1 w-full bg-app rounded-xl overflow-hidden p-2 flex items-center justify-center relative">
                                <LayerCardCanvas
                                    layer={layer}
                                    viewBox={viewBox}
                                    flipped={effectiveFlipped}
                                    rotationDeg={effectiveRotation}
                                    selectedComp={selectedComp}
                                />
                            </div>

                            {/* Card Footer */}
                            <div className="flex items-center justify-between gap-2 mt-3 pt-2 text-[11px] shrink-0">
                                <span className="font-mono text-text-secondary">
                                    Layer {idx + 1} of {layers.length}
                                </span>
                                <button
                                    type="button"
                                    onClick={(e) => {
                                        e.stopPropagation();
                                        onSoloLayer(layer.name, idx);
                                    }}
                                    className={`h-6 px-2.5 rounded-md text-[11px] font-medium transition-colors cursor-pointer ${
                                        isActive
                                            ? 'bg-[#2563EB] text-white'
                                            : 'bg-elevated hover:bg-[#252C3A] text-[#CBD5E1]'
                                    }`}
                                >
                                    Open
                                </button>
                            </div>
                        </div>
                    );
                })}
            </div>
        </div>
    );
};

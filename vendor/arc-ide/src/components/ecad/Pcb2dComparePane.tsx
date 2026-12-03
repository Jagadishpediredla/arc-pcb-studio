import React, { useCallback, useEffect, useRef, useState } from 'react';
import { SvgViewBox } from './svgCanvasUtils';
import { Stack3DLayerEntry } from './Pcb2dLayerStack3D';
import {
    ResolvedPcbComponentBox,
    drawHighlightedComponentGeometry,
} from './pcb2dHighlightRenderer';
import { InlineTooltip } from '../Common/InlineTooltip';

export interface CompareViewport {
    cx: number;
    cy: number;
    scale: number;
    initialized: boolean;
}

export function getCompareLayerRole(name: string): string {
    if (name === 'F.Cu') return 'Top Copper';
    if (name === 'B.Cu') return 'Bottom Copper';
    if (/^In\d+\.Cu$/i.test(name)) return name.replace(/\.Cu$/i, '').toUpperCase();
    if (name === 'F.SilkS' || name === 'F.Silkscreen') return 'Top Silk';
    if (name === 'B.SilkS' || name === 'B.Silkscreen') return 'Bot Silk';
    if (name === 'F.Mask') return 'Top Mask';
    if (name === 'B.Mask') return 'Bot Mask';
    if (name === 'F.Paste') return 'Top Paste';
    if (name === 'B.Paste') return 'Bot Paste';
    if (name === 'Edge.Cuts') return 'Outline';
    if (name.includes('CrtYd') || name.includes('Courtyard')) return 'Courtyard';
    if (name.includes('Fab')) return 'Fab';
    return 'Layer';
}

function screenToBoard(
    sx: number,
    sy: number,
    cw: number,
    ch: number,
    vp: CompareViewport,
    flipped: boolean,
    rotationDeg: number
): { x: number; y: number } {
    let dx = (sx - cw * 0.5) / Math.max(vp.scale, 1e-6);
    let dy = (sy - ch * 0.5) / Math.max(vp.scale, 1e-6);
    if (rotationDeg !== 0) {
        const rad = (-rotationDeg * Math.PI) / 180;
        const c = Math.cos(rad);
        const s = Math.sin(rad);
        const rx = dx * c - dy * s;
        const ry = dx * s + dy * c;
        dx = rx;
        dy = ry;
    }
    if (flipped) dx = -dx;
    return { x: vp.cx + dx, y: vp.cy + dy };
}

function boardToScreen(
    bx: number,
    by: number,
    cw: number,
    ch: number,
    vp: CompareViewport,
    flipped: boolean,
    rotationDeg: number
): { x: number; y: number } {
    let dx = bx - vp.cx;
    let dy = by - vp.cy;
    if (flipped) dx = -dx;
    if (rotationDeg !== 0) {
        const rad = (rotationDeg * Math.PI) / 180;
        const c = Math.cos(rad);
        const s = Math.sin(rad);
        const rx = dx * c - dy * s;
        const ry = dx * s + dy * c;
        dx = rx;
        dy = ry;
    }
    return {
        x: cw * 0.5 + dx * vp.scale,
        y: ch * 0.5 + dy * vp.scale,
    };
}

export interface ComparePaneProps {
    paneId: 'left' | 'right';
    label: string;
    layer: Stack3DLayerEntry | null;
    outlineLayer: Stack3DLayerEntry | null;
    showOutline: boolean;
    layers: Stack3DLayerEntry[];
    viewBox: SvgViewBox | null;
    flipped: boolean;
    rotationDeg: number;
    selectedComp: ResolvedPcbComponentBox | null;
    viewportRef: React.MutableRefObject<CompareViewport>;
    crosshairBoardRef: React.MutableRefObject<{ x: number; y: number; source: 'left' | 'right' } | null>;
    drawToken: number;
    onSelectLayer: (name: string) => void;
    onOpenSolo?: (name: string) => void;
    onPanZoomChange: (paneId: 'left' | 'right') => void;
    onFitAll: () => void;
    onCrosshairMove: (pt: { x: number; y: number; source: 'left' | 'right' } | null) => void;
}

export const Pcb2dComparePane: React.FC<ComparePaneProps> = ({
    paneId,
    label,
    layer,
    outlineLayer,
    showOutline,
    layers,
    viewBox,
    flipped,
    rotationDeg,
    selectedComp,
    viewportRef,
    crosshairBoardRef,
    drawToken,
    onSelectLayer,
    onOpenSolo,
    onPanZoomChange,
    onFitAll,
    onCrosshairMove,
}) => {
    const canvasRef = useRef<HTMLCanvasElement | null>(null);
    const [menuOpen, setMenuOpen] = useState(false);
    const [dragging, setDragging] = useState(false);
    const dragRef = useRef<{ startX: number; startY: number; startCx: number; startCy: number } | null>(null);

    const ensureFitted = useCallback(
        (cw: number, ch: number) => {
            if (!viewBox || cw <= 0 || ch <= 0) return;
            const vp = viewportRef.current;
            if (!vp.initialized) {
                const pad = 28;
                const availW = Math.max(40, cw - pad * 2);
                const availH = Math.max(40, ch - pad * 2);
                const rotated = rotationDeg === 90 || rotationDeg === 270;
                const bw = rotated ? viewBox.height : viewBox.width;
                const bh = rotated ? viewBox.width : viewBox.height;
                vp.cx = viewBox.minX + viewBox.width * 0.5;
                vp.cy = viewBox.minY + viewBox.height * 0.5;
                vp.scale = Math.min(availW / Math.max(bw, 1e-4), availH / Math.max(bh, 1e-4));
                vp.initialized = true;
            }
        },
        [viewBox, rotationDeg, viewportRef]
    );

    const paint = useCallback(() => {
        const canvas = canvasRef.current;
        if (!canvas || !viewBox) return;
        const ctx = canvas.getContext('2d', { alpha: false });
        if (!ctx) return;

        const dpr = Math.min(typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1, 2);
        const cw = canvas.clientWidth;
        const ch = canvas.clientHeight;
        if (cw <= 0 || ch <= 0) return;

        if (canvas.width !== Math.round(cw * dpr) || canvas.height !== Math.round(ch * dpr)) {
            canvas.width = Math.round(cw * dpr);
            canvas.height = Math.round(ch * dpr);
        }

        ensureFitted(cw, ch);
        const vp = viewportRef.current;

        ctx.save();
        ctx.scale(dpr, dpr);
        ctx.fillStyle = '#090B0E';
        ctx.fillRect(0, 0, cw, ch);

        const drawWorld = (fn: () => void) => {
            ctx.save();
            ctx.translate(cw * 0.5, ch * 0.5);
            if (rotationDeg !== 0) ctx.rotate((rotationDeg * Math.PI) / 180);
            if (flipped) ctx.scale(-1, 1);
            ctx.scale(vp.scale, vp.scale);
            ctx.translate(-vp.cx, -vp.cy);
            fn();
            ctx.restore();
        };

        if (
            showOutline &&
            outlineLayer &&
            layer &&
            outlineLayer.name !== layer.name &&
            outlineLayer.asset.baseCanvas.width > 0
        ) {
            drawWorld(() => {
                ctx.globalAlpha = 0.28;
                ctx.imageSmoothingEnabled = true;
                ctx.imageSmoothingQuality = 'high';
                ctx.drawImage(
                    outlineLayer.asset.baseCanvas,
                    viewBox.minX,
                    viewBox.minY,
                    viewBox.width,
                    viewBox.height
                );
                ctx.globalAlpha = 1;
            });
        }

        if (layer && layer.asset.baseCanvas.width > 0 && layer.asset.baseCanvas.height > 0) {
            drawWorld(() => {
                ctx.imageSmoothingEnabled = true;
                ctx.imageSmoothingQuality = 'high';
                ctx.drawImage(
                    layer.asset.baseCanvas,
                    viewBox.minX,
                    viewBox.minY,
                    viewBox.width,
                    viewBox.height
                );
                if (selectedComp) {
                    drawHighlightedComponentGeometry(ctx, selectedComp, vp.scale, {
                        mainColor: selectedComp.side === 'bottom' ? '#FBBF24' : '#22D3EE',
                        padFill:
                            selectedComp.side === 'bottom'
                                ? 'rgba(251, 191, 36, 0.18)'
                                : 'rgba(34, 211, 238, 0.18)',
                        glowColor:
                            selectedComp.side === 'bottom'
                                ? 'rgba(251, 191, 36, 0.72)'
                                : 'rgba(34, 211, 238, 0.72)',
                    });
                }
            });
        }

        const chPt = crosshairBoardRef.current;
        if (chPt) {
            const sp = boardToScreen(chPt.x, chPt.y, cw, ch, vp, flipped, rotationDeg);
            if (sp.x >= -20 && sp.x <= cw + 20 && sp.y >= -20 && sp.y <= ch + 20) {
                const isMirrored = chPt.source !== paneId;
                ctx.save();
                ctx.strokeStyle = isMirrored ? 'rgba(56, 189, 248, 0.55)' : 'rgba(148, 163, 184, 0.30)';
                ctx.lineWidth = 1;
                ctx.setLineDash(isMirrored ? [4, 4] : []);
                ctx.beginPath();
                ctx.moveTo(sp.x, 0);
                ctx.lineTo(sp.x, ch);
                ctx.moveTo(0, sp.y);
                ctx.lineTo(cw, sp.y);
                ctx.stroke();
                if (isMirrored) {
                    ctx.setLineDash([]);
                    ctx.beginPath();
                    ctx.arc(sp.x, sp.y, 5, 0, Math.PI * 2);
                    ctx.strokeStyle = '#38BDF8';
                    ctx.lineWidth = 1.4;
                    ctx.stroke();
                }
                ctx.restore();
            }
        }

        ctx.restore();
    }, [
        viewBox,
        ensureFitted,
        viewportRef,
        rotationDeg,
        flipped,
        showOutline,
        outlineLayer,
        layer,
        selectedComp,
        crosshairBoardRef,
        paneId,
    ]);

    useEffect(() => {
        paint();
    }, [paint, drawToken]);

    useEffect(() => {
        const canvas = canvasRef.current;
        if (!canvas) return;
        const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => paint()) : null;
        ro?.observe(canvas);
        return () => ro?.disconnect();
    }, [paint]);

    useEffect(() => {
        const canvas = canvasRef.current;
        if (!canvas) return;
        const handleWheel = (e: WheelEvent) => {
            e.preventDefault();
            const rect = canvas.getBoundingClientRect();
            const sx = e.clientX - rect.left;
            const sy = e.clientY - rect.top;
            const vp = viewportRef.current;
            if (!vp.initialized) return;

            const before = screenToBoard(sx, sy, rect.width, rect.height, vp, flipped, rotationDeg);
            const zoomFactor = Math.exp(-e.deltaY * 0.0018);
            vp.scale = Math.max(0.35, Math.min(180, vp.scale * zoomFactor));
            const after = screenToBoard(sx, sy, rect.width, rect.height, vp, flipped, rotationDeg);
            vp.cx += before.x - after.x;
            vp.cy += before.y - after.y;
            onPanZoomChange(paneId);
        };
        canvas.addEventListener('wheel', handleWheel, { passive: false });
        return () => canvas.removeEventListener('wheel', handleWheel);
    }, [viewportRef, flipped, rotationDeg, onPanZoomChange, paneId]);

    const handleMouseDown = (e: React.MouseEvent<HTMLCanvasElement>) => {
        if (e.button !== 0 && e.button !== 1) return;
        setMenuOpen(false);
        setDragging(true);
        dragRef.current = {
            startX: e.clientX,
            startY: e.clientY,
            startCx: viewportRef.current.cx,
            startCy: viewportRef.current.cy,
        };
    };

    const handleMouseMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
        const canvas = canvasRef.current;
        if (!canvas) return;
        const rect = canvas.getBoundingClientRect();
        const sx = e.clientX - rect.left;
        const sy = e.clientY - rect.top;
        const vp = viewportRef.current;

        if (dragRef.current && vp.initialized) {
            let dx = (e.clientX - dragRef.current.startX) / Math.max(vp.scale, 1e-6);
            let dy = (e.clientY - dragRef.current.startY) / Math.max(vp.scale, 1e-6);
            if (rotationDeg !== 0) {
                const rad = (-rotationDeg * Math.PI) / 180;
                const c = Math.cos(rad);
                const s = Math.sin(rad);
                const rx = dx * c - dy * s;
                const ry = dx * s + dy * c;
                dx = rx;
                dy = ry;
            }
            if (flipped) dx = -dx;
            vp.cx = dragRef.current.startCx - dx;
            vp.cy = dragRef.current.startCy - dy;
            onPanZoomChange(paneId);
            return;
        }

        if (vp.initialized) {
            const pt = screenToBoard(sx, sy, rect.width, rect.height, vp, flipped, rotationDeg);
            onCrosshairMove({ x: pt.x, y: pt.y, source: paneId });
        }
    };

    const handleMouseUp = () => {
        dragRef.current = null;
        setDragging(false);
    };

    return (
        <div
            className="relative flex-1 min-w-0 h-full rounded-xl bg-[#161B24] flex flex-col overflow-hidden"
            style={{ boxShadow: '0 8px 24px rgba(0, 0, 0, 0.45)' }}
        >
            <div className="h-10 px-3 bg-[#181D26] flex items-center justify-between gap-2 shrink-0 relative z-20">
                <div className="flex items-center gap-2 min-w-0 relative">
                    <span className="text-[10px] font-mono uppercase tracking-wider text-[#64748B] shrink-0">
                        {label}
                    </span>
                    <button
                        type="button"
                        onClick={() => setMenuOpen((o) => !o)}
                        className="h-7 px-2.5 rounded-lg bg-[#222834] hover:bg-[#262E3D] text-white text-[12px] font-mono font-semibold flex items-center gap-2 cursor-pointer border-0 transition-colors"
                    >
                        <span
                            className="w-2.5 h-2.5 rounded-full shrink-0"
                            style={{ backgroundColor: layer?.color || '#64748B' }}
                        />
                        <span className="truncate">{layer?.name || 'Select'}</span>
                        <span className="text-[10px] text-[#94A3B8] font-sans font-normal hidden sm:inline">
                            {layer ? getCompareLayerRole(layer.name) : ''}
                        </span>
                        <span className="material-symbols-outlined text-[15px] text-[#94A3B8]">
                            {menuOpen ? 'expand_less' : 'expand_more'}
                        </span>
                    </button>

                    {menuOpen && (
                        <div
                            className="absolute left-0 top-9 w-52 max-h-72 overflow-y-auto rounded-xl bg-[#12161F] p-1.5 flex flex-col gap-0.5 z-40"
                            style={{ boxShadow: '0 14px 36px rgba(0, 0, 0, 0.72)' }}
                        >
                            {layers.map((entry) => {
                                const active = entry.name === layer?.name;
                                return (
                                    <button
                                        key={entry.name}
                                        type="button"
                                        onClick={() => {
                                            onSelectLayer(entry.name);
                                            setMenuOpen(false);
                                        }}
                                        className={`w-full px-2.5 py-1.5 rounded-lg flex items-center justify-between text-[11px] cursor-pointer border-0 transition-colors ${
                                            active
                                                ? 'bg-[#2563EB] text-white font-semibold'
                                                : 'bg-transparent hover:bg-[#222834] text-[#CBD5E1]'
                                        }`}
                                    >
                                        <span className="flex items-center gap-2 min-w-0">
                                            <span
                                                className="w-2 h-2 rounded-full shrink-0"
                                                style={{ backgroundColor: entry.color }}
                                            />
                                            <span className="font-mono truncate">{entry.name}</span>
                                        </span>
                                        <span
                                            className={`text-[10px] shrink-0 ${
                                                active ? 'text-white/80' : 'text-[#64748B]'
                                            }`}
                                        >
                                            {getCompareLayerRole(entry.name)}
                                        </span>
                                    </button>
                                );
                            })}
                        </div>
                    )}
                </div>

                {layer && onOpenSolo && (
                    <InlineTooltip label="Solo Layer" side="bottom">
                        <button
                            type="button"
                            onClick={() => onOpenSolo(layer.name)}
                            className="w-7 h-7 rounded-lg bg-[#222834] hover:bg-[#2563EB] text-[#CBD5E1] hover:text-white flex items-center justify-center cursor-pointer border-0 transition-colors shrink-0"
                        >
                            <span className="material-symbols-outlined text-[15px]">
                                open_in_full
                            </span>
                        </button>
                    </InlineTooltip>
                )}
            </div>

            <div className="relative flex-1 min-h-0 bg-[#090B0E]">
                <canvas
                    ref={canvasRef}
                    onMouseDown={handleMouseDown}
                    onMouseMove={handleMouseMove}
                    onMouseUp={handleMouseUp}
                    onMouseLeave={() => {
                        handleMouseUp();
                        onCrosshairMove(null);
                    }}
                    onDoubleClick={onFitAll}
                    className={`block w-full h-full ${dragging ? 'cursor-grabbing' : 'cursor-grab'}`}
                />
            </div>
        </div>
    );
};

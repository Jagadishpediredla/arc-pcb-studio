import React, { useCallback, useEffect, useRef, useState } from 'react';
import { SvgViewBox } from './svgCanvasUtils';
import { Stack3DLayerEntry } from './Pcb2dLayerStack3D';
import {
    ResolvedPcbComponentBox,
    drawHighlightedComponentGeometry,
} from './pcb2dHighlightRenderer';
import {
    classifyWheelInput,
    computeWheelZoomFactor,
    createWheelClassifierState,
} from './useCanvasViewport';
import {
    CompareViewport,
    drawSlicedOrFullAsset,
    getCompareLayerRole,
    screenToBoard,
} from './pcb2dCompareCanvas';

export { getCompareLayerRole };
export type { CompareViewport };

export interface ComparePaneProps {
    label: string;
    layer: Stack3DLayerEntry | null;
    outlineLayer: Stack3DLayerEntry | null;
    layers: Stack3DLayerEntry[];
    viewBox: SvgViewBox | null;
    flipped: boolean;
    rotationDeg: number;
    selectedComp: ResolvedPcbComponentBox | null;
    onSelectLayer: (name: string) => void;
}

export const Pcb2dComparePane: React.FC<ComparePaneProps> = ({
    label,
    layer,
    outlineLayer,
    layers,
    viewBox,
    flipped,
    rotationDeg,
    selectedComp,
    onSelectLayer,
}) => {
    const canvasRef = useRef<HTMLCanvasElement | null>(null);
    const rootRef = useRef<HTMLDivElement | null>(null);
    const [menuOpen, setMenuOpen] = useState(false);

    const vpRef = useRef<CompareViewport>({
        cx: 0,
        cy: 0,
        scale: 1,
        fittedScale: 1,
        initialized: false,
    });
    const dragRef = useRef<{ startX: number; startY: number; startCx: number; startCy: number } | null>(null);
    const rafRef = useRef<number>(0);
    const settleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const isMovingRef = useRef<boolean>(false);

    const latestRef = useRef({ layer, outlineLayer, viewBox, flipped, rotationDeg, selectedComp });
    latestRef.current = { layer, outlineLayer, viewBox, flipped, rotationDeg, selectedComp };

    useEffect(() => {
        if (!menuOpen) return;
        const onDocDown = (e: MouseEvent) => {
            if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
                setMenuOpen(false);
            }
        };
        window.addEventListener('mousedown', onDocDown);
        return () => window.removeEventListener('mousedown', onDocDown);
    }, [menuOpen]);

    const paintNow = useCallback(() => {
        const canvas = canvasRef.current;
        const {
            layer: curLayer,
            outlineLayer: curOutline,
            viewBox: curVb,
            flipped: curFlipped,
            rotationDeg: curRot,
            selectedComp: curSel,
        } = latestRef.current;
        if (!canvas || !curVb) return;
        const ctx = canvas.getContext('2d', { alpha: false });
        if (!ctx) return;

        const dpr = Math.min(typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1, 2);
        const cw = canvas.clientWidth;
        const ch = canvas.clientHeight;
        if (cw <= 0 || ch <= 0) return;

        const targetW = Math.round(cw * dpr);
        const targetH = Math.round(ch * dpr);
        if (canvas.width !== targetW || canvas.height !== targetH) {
            canvas.width = targetW;
            canvas.height = targetH;
        }

        const vp = vpRef.current;
        if (!vp.initialized) {
            const pad = 28;
            const availW = Math.max(40, cw - pad * 2);
            const availH = Math.max(40, ch - pad * 2);
            const rotated = curRot === 90 || curRot === 270;
            const bw = rotated ? curVb.height : curVb.width;
            const bh = rotated ? curVb.width : curVb.height;
            const fitted = Math.min(availW / Math.max(bw, 1e-4), availH / Math.max(bh, 1e-4));
            vp.cx = curVb.minX + curVb.width * 0.5;
            vp.cy = curVb.minY + curVb.height * 0.5;
            vp.fittedScale = fitted;
            vp.scale = fitted;
            vp.initialized = true;
        }

        ctx.save();
        ctx.scale(dpr, dpr);
        ctx.fillStyle = '#090B0E';
        ctx.fillRect(0, 0, cw, ch);

        const moving = isMovingRef.current;

        if (curOutline && curLayer && curOutline.name !== curLayer.name) {
            ctx.save();
            ctx.globalAlpha = 0.24;
            drawSlicedOrFullAsset(ctx, curOutline.asset, curVb, vp, cw, ch, dpr, curFlipped, curRot, moving);
            ctx.restore();
        }

        if (curLayer) {
            drawSlicedOrFullAsset(ctx, curLayer.asset, curVb, vp, cw, ch, dpr, curFlipped, curRot, moving);
        }

        if (curSel) {
            ctx.save();
            ctx.translate(cw * 0.5, ch * 0.5);
            if (curRot !== 0) ctx.rotate((curRot * Math.PI) / 180);
            if (curFlipped) ctx.scale(-1, 1);
            ctx.scale(vp.scale, vp.scale);
            ctx.translate(-vp.cx, -vp.cy);
            drawHighlightedComponentGeometry(ctx, curSel, vp.scale, {
                mainColor: curSel.side === 'bottom' ? '#FBBF24' : '#22D3EE',
                padFill:
                    curSel.side === 'bottom'
                        ? 'rgba(251, 191, 36, 0.18)'
                        : 'rgba(34, 211, 238, 0.18)',
                glowColor:
                    curSel.side === 'bottom'
                        ? 'rgba(251, 191, 36, 0.72)'
                        : 'rgba(34, 211, 238, 0.72)',
            });
            ctx.restore();
        }

        ctx.restore();
    }, []);

    const schedulePaint = useCallback(
        (moving: boolean) => {
            if (moving) {
                isMovingRef.current = true;
                if (settleTimerRef.current) {
                    clearTimeout(settleTimerRef.current);
                    settleTimerRef.current = null;
                }
                settleTimerRef.current = setTimeout(() => {
                    settleTimerRef.current = null;
                    isMovingRef.current = false;
                    if (!rafRef.current) {
                        rafRef.current = requestAnimationFrame(() => {
                            rafRef.current = 0;
                            paintNow();
                        });
                    }
                }, 90);
            } else {
                isMovingRef.current = false;
            }

            if (rafRef.current) return;
            rafRef.current = requestAnimationFrame(() => {
                rafRef.current = 0;
                paintNow();
            });
        },
        [paintNow]
    );

    useEffect(() => {
        vpRef.current.initialized = false;
        schedulePaint(false);
    }, [viewBox, rotationDeg, schedulePaint]);

    useEffect(() => {
        schedulePaint(false);
    }, [layer, outlineLayer, flipped, selectedComp, schedulePaint]);

    useEffect(() => {
        const canvas = canvasRef.current;
        if (!canvas) return;
        const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => schedulePaint(false)) : null;
        ro?.observe(canvas);
        return () => {
            ro?.disconnect();
            if (rafRef.current) {
                cancelAnimationFrame(rafRef.current);
                rafRef.current = 0;
            }
            if (settleTimerRef.current) {
                clearTimeout(settleTimerRef.current);
                settleTimerRef.current = null;
            }
        };
    }, [schedulePaint]);

    useEffect(() => {
        const canvas = canvasRef.current;
        if (!canvas) return;
        const classifierState = createWheelClassifierState();

        const handleWheel = (e: WheelEvent) => {
            e.preventDefault();
            e.stopPropagation();
            const vp = vpRef.current;
            if (!vp.initialized) return;

            const rect = canvas.getBoundingClientRect();
            const sx = e.clientX - rect.left;
            const sy = e.clientY - rect.top;
            const nowMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
            const mode = classifyWheelInput(e, classifierState, nowMs);
            const { flipped: curFlipped, rotationDeg: curRot } = latestRef.current;

            const absX = Math.abs(e.deltaX);
            const absY = Math.abs(e.deltaY);
            const isHorizontalSwipe = !e.ctrlKey && !e.metaKey && absX > absY * 2.2 && absX > 2;

            const isPureHorizontal = Math.abs(e.deltaY) < 0.01 && absX > 0.5 && !e.ctrlKey && !e.metaKey;
            if (!e.ctrlKey && !e.metaKey && (e.shiftKey || isHorizontalSwipe || isPureHorizontal)) {
                const rawDx = isPureHorizontal
                    ? -e.deltaX
                    : e.shiftKey && e.deltaX === 0
                      ? -e.deltaY
                      : -e.deltaX;
                const rawDy = isPureHorizontal || (e.shiftKey && e.deltaX === 0) ? 0 : -e.deltaY;
                let dx = rawDx / Math.max(vp.scale, 1e-6);
                let dy = rawDy / Math.max(vp.scale, 1e-6);
                if (curRot !== 0) {
                    const rad = (-curRot * Math.PI) / 180;
                    const c = Math.cos(rad), sn = Math.sin(rad);
                    const rx = dx * c - dy * sn;
                    dy = dx * sn + dy * c;
                    dx = rx;
                }
                if (curFlipped) dx = -dx;
                vp.cx -= dx;
                vp.cy -= dy;
                schedulePaint(true);
                return;
            }

            const before = screenToBoard(sx, sy, rect.width, rect.height, vp, curFlipped, curRot);
            const factor = computeWheelZoomFactor(e, mode);
            const minScale = Math.max(1e-4, vp.fittedScale * 0.25);
            const maxScale = Math.max(minScale * 4, vp.fittedScale * 36);
            vp.scale = Math.max(minScale, Math.min(maxScale, vp.scale * factor));
            const after = screenToBoard(sx, sy, rect.width, rect.height, vp, curFlipped, curRot);
            vp.cx += before.x - after.x;
            vp.cy += before.y - after.y;
            schedulePaint(true);
        };

        canvas.addEventListener('wheel', handleWheel, { passive: false });
        return () => canvas.removeEventListener('wheel', handleWheel);
    }, [schedulePaint]);

    const handleMouseDown = (e: React.MouseEvent<HTMLCanvasElement>) => {
        if (e.button !== 0 && e.button !== 1) return;
        setMenuOpen(false);
        dragRef.current = {
            startX: e.clientX,
            startY: e.clientY,
            startCx: vpRef.current.cx,
            startCy: vpRef.current.cy,
        };
        if (canvasRef.current) canvasRef.current.style.cursor = 'grabbing';
    };

    const handleMouseMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
        const drag = dragRef.current;
        const vp = vpRef.current;
        if (!drag || !vp.initialized) return;

        let dx = (e.clientX - drag.startX) / Math.max(vp.scale, 1e-6);
        let dy = (e.clientY - drag.startY) / Math.max(vp.scale, 1e-6);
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
        vp.cx = drag.startCx - dx;
        vp.cy = drag.startCy - dy;
        schedulePaint(true);
    };

    const stopDragging = () => {
        if (dragRef.current) {
            dragRef.current = null;
            if (canvasRef.current) canvasRef.current.style.cursor = 'grab';
            schedulePaint(false);
        }
    };

    return (
        <div
            ref={rootRef}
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
                            data-canvas-wheel-ignore="true"
                            className="absolute left-0 top-9 w-56 max-h-72 overflow-y-auto custom-scrollbar rounded-xl bg-[#12161F] p-1.5 flex flex-col gap-0.5 z-40"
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
            </div>

            <div className="relative flex-1 min-h-0 bg-[#090B0E]">
                <canvas
                    ref={canvasRef}
                    onMouseDown={handleMouseDown}
                    onMouseMove={handleMouseMove}
                    onMouseUp={stopDragging}
                    onMouseLeave={stopDragging}
                    onDoubleClick={() => {
                        vpRef.current.initialized = false;
                        schedulePaint(false);
                    }}
                    className="block w-full h-full cursor-grab"
                />
            </div>
        </div>
    );
};

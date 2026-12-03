import React, { useCallback, useEffect, useRef, useState } from 'react';
import { InlineTooltip } from '../Common/InlineTooltip';
import { decodeSvgToCanvas, type SvgCanvasAsset } from './svgCanvasUtils';
import { blockBoundsToSvgViewBox, type DetectedSchematicBlock } from './useSchematicBlocks';

interface SchematicBlockCardsStripProps {
    asset: SvgCanvasAsset;
    paperMm: [number, number];
    blocks: DetectedSchematicBlock[];
    activeBlockIndex: number | null;
    onFocusBlock: (blockIdx: number) => void;
}

// Per-asset crisp card cache so toggling Blocks View <-> Full Sheet is instant
const ASSET_CRISP_CARD_CACHE = new WeakMap<SvgCanvasAsset, Map<string, HTMLCanvasElement>>();

function getCachedCardCrisp(asset: SvgCanvasAsset, key: string): HTMLCanvasElement | null {
    return ASSET_CRISP_CARD_CACHE.get(asset)?.get(key) ?? null;
}

function setCachedCardCrisp(asset: SvgCanvasAsset, key: string, canvas: HTMLCanvasElement): void {
    let map = ASSET_CRISP_CARD_CACHE.get(asset);
    if (!map) {
        map = new Map();
        ASSET_CRISP_CARD_CACHE.set(asset, map);
    }
    if (map.size >= 48) {
        const firstKey = map.keys().next().value;
        if (firstKey !== undefined) map.delete(firstKey);
    }
    map.set(key, canvas);
}

// Serial background crisp-upgrade queue so clicking Blocks View never fires N SVG decodes at once
let crispQueueTail: Promise<void> = Promise.resolve();
function enqueueCrispDecode(task: () => Promise<void>): void {
    crispQueueTail = crispQueueTail.then(task, task);
}

const BlockCardCanvas: React.FC<{
    asset: SvgCanvasAsset;
    paperMm: [number, number];
    block: DetectedSchematicBlock;
    scrollRootRef: React.RefObject<HTMLDivElement | null>;
}> = ({ asset, paperMm, block, scrollRootRef }) => {
    const canvasRef = useRef<HTMLCanvasElement | null>(null);
    const cacheKey = `${block.id}:${block.boundsMm.join(',')}`;
    const crispRef = useRef<HTMLCanvasElement | null>(getCachedCardCrisp(asset, cacheKey));
    const [isVisible, setIsVisible] = useState(false);

    const draw = useCallback(() => {
        const canvas = canvasRef.current;
        if (!canvas) return;
        const ctx = canvas.getContext('2d', { alpha: false });
        if (!ctx) return;

        const dpr = Math.min(typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1, 2);
        const cw = canvas.clientWidth;
        const ch = canvas.clientHeight;
        if (cw <= 0 || ch <= 0) return;

        const targetPxW = Math.round(cw * dpr);
        const targetPxH = Math.round(ch * dpr);
        if (canvas.width !== targetPxW || canvas.height !== targetPxH) {
            canvas.width = targetPxW;
            canvas.height = targetPxH;
        }

        ctx.save();
        ctx.scale(dpr, dpr);
        ctx.fillStyle = '#090B0E';
        ctx.fillRect(0, 0, cw, ch);

        const vb = asset.viewBox;
        const blkVb = blockBoundsToSvgViewBox(block.boundsMm, paperMm, vb, 3.0);
        const pad = 12;
        const availW = Math.max(1, cw - pad * 2);
        const availH = Math.max(1, ch - pad * 2);
        const scale = Math.min(availW / blkVb.width, availH / blkVb.height);
        const drawW = blkVb.width * scale;
        const drawH = blkVb.height * scale;
        const dx = (cw - drawW) * 0.5;
        const dy = (ch - drawH) * 0.5;

        ctx.fillStyle = '#F5F4EF';
        ctx.beginPath();
        ctx.roundRect(dx, dy, drawW, drawH, 6);
        ctx.fill();

        ctx.save();
        ctx.beginPath();
        ctx.roundRect(dx, dy, drawW, drawH, 6);
        ctx.clip();
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'medium';

        const cachedCrisp = crispRef.current || getCachedCardCrisp(asset, cacheKey);
        if (cachedCrisp) {
            crispRef.current = cachedCrisp;
            ctx.drawImage(cachedCrisp, dx, dy, drawW, drawH);
        } else {
            const sx = ((blkVb.minX - vb.minX) / vb.width) * asset.baseWidth;
            const sy = ((blkVb.minY - vb.minY) / vb.height) * asset.baseHeight;
            const sw = (blkVb.width / vb.width) * asset.baseWidth;
            const sh = (blkVb.height / vb.height) * asset.baseHeight;
            const src = (asset.baseBitmap && asset.baseBitmap.width > 0) ? asset.baseBitmap : asset.baseCanvas;
            ctx.drawImage(src, sx, sy, sw, sh, dx, dy, drawW, drawH);
        }

        ctx.restore();
        ctx.restore();
    }, [asset, paperMm, block, cacheKey]);

    // Immediate frame draw using pre-rasterized baseCanvas/baseBitmap
    useEffect(() => {
        crispRef.current = getCachedCardCrisp(asset, cacheKey);
        draw();
    }, [asset, cacheKey, draw]);

    // Track horizontal visibility so off-screen cards never decode SVG eagerly
    useEffect(() => {
        const el = canvasRef.current;
        if (!el) return;
        if (typeof IntersectionObserver === 'undefined') {
            setIsVisible(true);
            return;
        }
        const io = new IntersectionObserver(
            (entries) => {
                if (entries.some((e) => e.isIntersecting)) {
                    setIsVisible(true);
                }
            },
            { root: scrollRootRef.current, rootMargin: '120px', threshold: 0.01 }
        );
        io.observe(el);
        return () => io.disconnect();
    }, [scrollRootRef]);

    // Queue crisp SVG upgrade lazily 1 card at a time, only if baseCanvas resolution is insufficient
    useEffect(() => {
        if (!isVisible || crispRef.current || getCachedCardCrisp(asset, cacheKey)) return;
        const canvas = canvasRef.current;
        if (!canvas) return;

        const vb = asset.viewBox;
        const blkVb = blockBoundsToSvgViewBox(block.boundsMm, paperMm, vb, 3.0);
        const baseCropPxW = (blkVb.width / Math.max(1e-6, vb.width)) * asset.baseWidth;
        const dpr = Math.min(typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1, 2);
        const cw = Math.max(300, canvas.clientWidth || 360);
        const neededW = Math.min(768, Math.round(cw * dpr));
        if (baseCropPxW >= neededW * 0.9) return;

        let cancelled = false;
        const timer = window.setTimeout(() => {
            if (cancelled || getCachedCardCrisp(asset, cacheKey)) return;
            enqueueCrispDecode(async () => {
                if (cancelled || getCachedCardCrisp(asset, cacheKey)) return;
                const aspect = blkVb.width / Math.max(1, blkVb.height);
                const targetW = aspect >= 1 ? neededW : Math.max(220, Math.round(neededW * aspect));
                const targetH = aspect >= 1 ? Math.max(220, Math.round(neededW / aspect)) : neededW;
                try {
                    const crisp = await decodeSvgToCanvas(asset.svgText, vb, targetW, targetH, {
                        x: blkVb.minX,
                        y: blkVb.minY,
                        w: blkVb.width,
                        h: blkVb.height,
                    });
                    setCachedCardCrisp(asset, cacheKey, crisp);
                    if (!cancelled) {
                        crispRef.current = crisp;
                        draw();
                    }
                } catch {
                    // Base canvas crop remains cleanly rendered
                }
            });
        }, 90);

        return () => {
            cancelled = true;
            window.clearTimeout(timer);
        };
    }, [isVisible, asset, paperMm, block, cacheKey, draw]);

    useEffect(() => {
        const canvas = canvasRef.current;
        if (!canvas) return;
        const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => draw()) : null;
        ro?.observe(canvas);
        return () => ro?.disconnect();
    }, [draw]);

    return <canvas ref={canvasRef} className="w-full h-full block rounded-xl pointer-events-none" />;
};

export const SchematicBlockCardsStrip: React.FC<SchematicBlockCardsStripProps> = ({
    asset,
    paperMm,
    blocks,
    activeBlockIndex,
    onFocusBlock,
}) => {
    const containerRef = useRef<HTMLDivElement | null>(null);
    const [canScrollLeft, setCanScrollLeft] = useState(false);
    const [canScrollRight, setCanScrollRight] = useState(false);
    const isDraggingRef = useRef(false);
    const startXRef = useRef(0);
    const startScrollLeftRef = useRef(0);
    const hasDraggedRef = useRef(false);

    const updateScrollMetrics = useCallback(() => {
        const el = containerRef.current;
        if (!el) return;
        setCanScrollLeft(el.scrollLeft > 8);
        setCanScrollRight(el.scrollLeft + el.clientWidth < el.scrollWidth - 8);
    }, []);

    const scrollByStep = useCallback((direction: 'left' | 'right') => {
        const el = containerRef.current;
        if (!el) return;
        const distance = Math.max(320, el.clientWidth * 0.65);
        el.scrollBy({ left: direction === 'left' ? -distance : distance, behavior: 'smooth' });
    }, []);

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
    }, [updateScrollMetrics, blocks.length]);

    const handleMouseDown = (e: React.MouseEvent) => {
        const el = containerRef.current;
        if (!el || e.button !== 0 || (e.target as HTMLElement).closest('button')) return;
        isDraggingRef.current = true;
        hasDraggedRef.current = false;
        startXRef.current = e.clientX;
        startScrollLeftRef.current = el.scrollLeft;
    };

    const handleMouseMove = (e: React.MouseEvent) => {
        const el = containerRef.current;
        if (!isDraggingRef.current || !el) return;
        const dx = e.clientX - startXRef.current;
        if (!hasDraggedRef.current && Math.abs(dx) > 10) {
            hasDraggedRef.current = true;
            el.style.cursor = 'grabbing';
        }
        if (hasDraggedRef.current) {
            el.scrollLeft = startScrollLeftRef.current - dx;
            updateScrollMetrics();
        }
    };

    const handleMouseUp = () => {
        isDraggingRef.current = false;
        if (containerRef.current) containerRef.current.style.cursor = '';
    };

    if (blocks.length === 0) {
        return (
            <div className="w-full h-full flex items-center justify-center text-[13px] text-text-secondary bg-[#12151D]">
                No blocks detected on this sheet
            </div>
        );
    }

    return (
        <div
            className="relative w-full h-full overflow-hidden bg-[#12151D] select-none flex flex-col"
            onMouseUp={handleMouseUp}
            onMouseLeave={handleMouseUp}
        >
            {canScrollLeft && (
                <button
                    type="button"
                    onClick={() => scrollByStep('left')}
                    aria-label="Scroll left"
                    className="absolute left-3 top-1/2 -translate-y-1/2 z-20 w-9 h-9 rounded-full bg-card hover:bg-elevated text-text-primary flex items-center justify-center cursor-pointer transition-transform hover:scale-105 border-0"
                    style={{ boxShadow: '0 8px 24px rgba(0, 0, 0, 0.65)' }}
                >
                    <span className="material-symbols-outlined text-[18px]">chevron_left</span>
                </button>
            )}
            {canScrollRight && (
                <button
                    type="button"
                    onClick={() => scrollByStep('right')}
                    aria-label="Scroll right"
                    className="absolute right-3 top-1/2 -translate-y-1/2 z-20 w-9 h-9 rounded-full bg-card hover:bg-elevated text-text-primary flex items-center justify-center cursor-pointer transition-transform hover:scale-105 border-0"
                    style={{ boxShadow: '0 8px 24px rgba(0, 0, 0, 0.65)' }}
                >
                    <span className="material-symbols-outlined text-[18px]">chevron_right</span>
                </button>
            )}

            <div
                ref={containerRef}
                onMouseDown={handleMouseDown}
                onMouseMove={handleMouseMove}
                className="w-full h-full overflow-x-auto overflow-y-hidden flex items-center gap-5 px-8 py-8 scrollbar-thin cursor-grab"
                style={{ touchAction: 'pan-x', overscrollBehaviorX: 'contain' }}
            >
                {blocks.map((blk) => {
                    const isActive = blk.index === activeBlockIndex;
                    const bw = Math.max(10, Math.abs(blk.boundsMm[2] - blk.boundsMm[0]));
                    const bh = Math.max(10, Math.abs(blk.boundsMm[3] - blk.boundsMm[1]));
                    const aspect = Math.max(0.75, Math.min(1.8, bw / bh));

                    return (
                        <div
                            key={blk.id}
                            onClick={() => {
                                if (!hasDraggedRef.current) onFocusBlock(blk.index);
                            }}
                            className={`h-[84%] max-h-[660px] min-h-[340px] rounded-xl p-4 flex flex-col shrink-0 cursor-pointer transition-colors duration-150 border-0 ${
                                isActive ? 'bg-[#222834]' : 'bg-card hover:bg-elevated'
                            }`}
                            style={{
                                width: `clamp(300px, calc((84vh - 120px) * ${aspect}), 580px)`,
                                boxShadow: isActive
                                    ? '0 12px 32px rgba(0, 0, 0, 0.65)'
                                    : '0 8px 24px rgba(0, 0, 0, 0.45)',
                            }}
                        >
                            <div className="flex items-center justify-between gap-2 mb-3 shrink-0">
                                <div className="flex flex-1 items-start gap-2 min-w-0">
                                    <span
                                        className="mt-1 w-2.5 h-2.5 rounded-full shrink-0"
                                        style={{ backgroundColor: blk.color }}
                                    />
                                    <span className="min-w-0 whitespace-normal [overflow-wrap:anywhere] font-semibold text-white text-[13px]">
                                        {blk.title}
                                    </span>
                                </div>
                                <InlineTooltip label="Focus Block" side="top">
                                    <button
                                        type="button"
                                        onClick={(e) => {
                                            e.stopPropagation();
                                            onFocusBlock(blk.index);
                                        }}
                                        className="w-7 h-7 shrink-0 rounded-lg bg-elevated hover:bg-[#2563EB] text-[#CBD5E1] hover:text-white flex items-center justify-center transition-colors cursor-pointer border-0"
                                    >
                                        <span className="material-symbols-outlined text-[15px]">
                                            center_focus_strong
                                        </span>
                                    </button>
                                </InlineTooltip>
                            </div>

                            <div className="flex-1 w-full bg-[#090B0E] rounded-xl overflow-hidden p-1.5 flex items-center justify-center relative">
                                <BlockCardCanvas asset={asset} paperMm={paperMm} block={blk} scrollRootRef={containerRef} />
                            </div>

                            <div className="flex items-center justify-between gap-2 mt-3 pt-1 text-[11px] shrink-0">
                                <span className="font-mono text-text-secondary">
                                    Block {blk.index + 1} of {blocks.length}
                                </span>
                                <button
                                    type="button"
                                    onClick={(e) => {
                                        e.stopPropagation();
                                        onFocusBlock(blk.index);
                                    }}
                                    className={`h-6 px-2.5 rounded-md text-[11px] font-medium transition-colors cursor-pointer border-0 ${
                                        isActive
                                            ? 'bg-[#2563EB] text-white'
                                            : 'bg-elevated hover:bg-[#252C3A] text-[#CBD5E1]'
                                    }`}
                                >
                                    Focus
                                </button>
                            </div>
                        </div>
                    );
                })}
            </div>
        </div>
    );
};

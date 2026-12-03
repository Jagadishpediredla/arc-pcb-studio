import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { SvgViewBox } from './svgCanvasUtils';
import { Stack3DLayerEntry } from './Pcb2dLayerStack3D';
import { ResolvedPcbComponentBox } from './pcb2dHighlightRenderer';
import { InlineTooltip } from '../Common/InlineTooltip';
import { CompareViewport, Pcb2dComparePane } from './Pcb2dComparePane';

export interface Pcb2dLayerCompareViewProps {
    layers: Stack3DLayerEntry[];
    viewBox: SvgViewBox | null;
    flipped?: boolean;
    rotationDeg?: number;
    selectedComp: ResolvedPcbComponentBox | null;
    initialLeftLayer?: string | null;
    initialRightLayer?: string | null;
    onBackToCards?: () => void;
    onSoloLayer?: (layerName: string, index?: number) => void;
}

export function pickSmartCounterpartLayer(
    primaryName: string,
    layers: Stack3DLayerEntry[]
): string {
    const names = layers.map((l) => l.name);
    const has = (n: string) => names.includes(n);
    const pairs: Record<string, string[]> = {
        'F.Cu': ['B.Cu', 'In1.Cu', 'F.SilkS', 'F.Silkscreen', 'Edge.Cuts'],
        'B.Cu': ['F.Cu', 'In2.Cu', 'B.SilkS', 'B.Silkscreen', 'Edge.Cuts'],
        'In1.Cu': ['In2.Cu', 'F.Cu', 'B.Cu'],
        'In2.Cu': ['In1.Cu', 'B.Cu', 'F.Cu'],
        'F.SilkS': ['B.SilkS', 'F.Cu', 'F.Mask'],
        'F.Silkscreen': ['B.Silkscreen', 'F.Cu', 'F.Mask'],
        'B.SilkS': ['F.SilkS', 'B.Cu', 'B.Mask'],
        'B.Silkscreen': ['F.Silkscreen', 'B.Cu', 'B.Mask'],
        'F.Mask': ['B.Mask', 'F.Cu', 'F.Paste'],
        'B.Mask': ['F.Mask', 'B.Cu', 'B.Paste'],
        'F.Paste': ['B.Paste', 'F.Mask', 'F.Cu'],
        'B.Paste': ['F.Paste', 'B.Mask', 'B.Cu'],
        'F.CrtYd': ['B.CrtYd', 'F.Cu', 'F.SilkS'],
        'B.CrtYd': ['F.CrtYd', 'B.Cu', 'B.SilkS'],
        'F.Fab': ['B.Fab', 'F.CrtYd', 'F.Cu'],
        'B.Fab': ['F.Fab', 'B.CrtYd', 'B.Cu'],
        'Edge.Cuts': ['F.Cu', 'B.Cu'],
    };
    const candidates = pairs[primaryName] || ['B.Cu', 'F.Cu'];
    for (const c of candidates) {
        if (c !== primaryName && has(c)) return c;
    }
    const other = names.find((n) => n !== primaryName);
    return other || primaryName;
}

function defaultComparePair(
    layers: Stack3DLayerEntry[],
    initLeft?: string | null,
    initRight?: string | null
): [string, string] {
    if (layers.length === 0) return ['', ''];
    const names = layers.map((l) => l.name);
    const left =
        initLeft && names.includes(initLeft)
            ? initLeft
            : names.includes('F.Cu')
              ? 'F.Cu'
              : names[0];
    const right =
        initRight && names.includes(initRight) && initRight !== left
            ? initRight
            : pickSmartCounterpartLayer(left, layers);
    return [left, right];
}

export const Pcb2dLayerCompareView: React.FC<Pcb2dLayerCompareViewProps> = ({
    layers,
    viewBox,
    flipped = false,
    rotationDeg = 0,
    selectedComp,
    initialLeftLayer,
    initialRightLayer,
    onBackToCards,
    onSoloLayer,
}) => {
    const [pair, setPair] = useState<[string, string]>(() =>
        defaultComparePair(layers, initialLeftLayer, initialRightLayer)
    );
    const [syncZoom, setSyncZoom] = useState(true);
    const [showOutline, setShowOutline] = useState(true);
    const [drawToken, setDrawToken] = useState(0);

    const leftVpRef = useRef<CompareViewport>({ cx: 0, cy: 0, scale: 1, initialized: false });
    const rightVpRef = useRef<CompareViewport>({ cx: 0, cy: 0, scale: 1, initialized: false });
    const crosshairBoardRef = useRef<{ x: number; y: number; source: 'left' | 'right' } | null>(null);

    useEffect(() => {
        if (layers.length === 0) return;
        const names = layers.map((l) => l.name);
        setPair((prev) => {
            if (initialLeftLayer && names.includes(initialLeftLayer)) {
                const nextRight =
                    initialRightLayer && names.includes(initialRightLayer) && initialRightLayer !== initialLeftLayer
                        ? initialRightLayer
                        : pickSmartCounterpartLayer(initialLeftLayer, layers);
                return [initialLeftLayer, nextRight];
            }
            const validLeft = names.includes(prev[0]) ? prev[0] : defaultComparePair(layers)[0];
            const validRight = names.includes(prev[1]) ? prev[1] : pickSmartCounterpartLayer(validLeft, layers);
            return [validLeft, validRight];
        });
    }, [layers, initialLeftLayer, initialRightLayer]);

    useEffect(() => {
        leftVpRef.current.initialized = false;
        rightVpRef.current.initialized = false;
        setDrawToken((t) => t + 1);
    }, [viewBox, rotationDeg]);

    const leftLayer = useMemo(
        () => layers.find((l) => l.name === pair[0]) || layers[0] || null,
        [layers, pair]
    );
    const rightLayer = useMemo(
        () => layers.find((l) => l.name === pair[1]) || layers[1] || layers[0] || null,
        [layers, pair]
    );
    const outlineLayer = useMemo(
        () => layers.find((l) => l.name === 'Edge.Cuts') || null,
        [layers]
    );

    const handlePanZoomChange = useCallback(
        (source: 'left' | 'right') => {
            if (syncZoom) {
                const src = source === 'left' ? leftVpRef.current : rightVpRef.current;
                const dst = source === 'left' ? rightVpRef.current : leftVpRef.current;
                dst.cx = src.cx;
                dst.cy = src.cy;
                dst.scale = src.scale;
                dst.initialized = true;
            }
            setDrawToken((t) => t + 1);
        },
        [syncZoom]
    );

    const handleFitAll = useCallback(() => {
        leftVpRef.current.initialized = false;
        rightVpRef.current.initialized = false;
        setDrawToken((t) => t + 1);
    }, []);

    const handleCrosshairMove = useCallback(
        (pt: { x: number; y: number; source: 'left' | 'right' } | null) => {
            crosshairBoardRef.current = pt;
            setDrawToken((t) => t + 1);
        },
        []
    );

    const handleToggleSync = () => {
        setSyncZoom((prev) => {
            const next = !prev;
            if (next && leftVpRef.current.initialized) {
                rightVpRef.current.cx = leftVpRef.current.cx;
                rightVpRef.current.cy = leftVpRef.current.cy;
                rightVpRef.current.scale = leftVpRef.current.scale;
                rightVpRef.current.initialized = true;
                setDrawToken((t) => t + 1);
            }
            return next;
        });
    };

    if (layers.length === 0) {
        return (
            <div className="w-full h-full flex items-center justify-center text-[13px] text-[#94A3B8]">
                No layers to compare
            </div>
        );
    }

    return (
        <div className="w-full h-full bg-[#0E1117] flex flex-col px-4 pt-3 pb-16 gap-3 select-none overflow-hidden">
            <div className="flex items-center justify-between gap-2 shrink-0">
                <div
                    className="h-8 p-1 rounded-xl bg-[#161B24] flex items-center gap-1"
                    style={{ boxShadow: '0 4px 16px rgba(0, 0, 0, 0.4)' }}
                >
                    {onBackToCards && (
                        <button
                            type="button"
                            onClick={onBackToCards}
                            className="h-6 px-2.5 rounded-lg bg-transparent hover:bg-[#222834] text-[#94A3B8] hover:text-white text-[11px] font-medium flex items-center gap-1.5 cursor-pointer border-0 transition-colors"
                        >
                            <span className="material-symbols-outlined text-[14px]">view_column</span>
                            <span>Cards</span>
                        </button>
                    )}
                    <button
                        type="button"
                        className="h-6 px-2.5 rounded-lg bg-[#2563EB] text-white text-[11px] font-medium flex items-center gap-1.5 cursor-default border-0"
                    >
                        <span className="material-symbols-outlined text-[14px]">compare</span>
                        <span>Compare</span>
                    </button>
                </div>

                <div
                    className="h-8 px-1.5 rounded-xl bg-[#161B24] flex items-center gap-1"
                    style={{ boxShadow: '0 4px 16px rgba(0, 0, 0, 0.4)' }}
                >
                    <InlineTooltip label="Swap Layers" side="bottom">
                        <button
                            type="button"
                            onClick={() => setPair(([l, r]) => [r, l])}
                            className="h-6 px-2 rounded-lg bg-[#222834] hover:bg-[#262E3D] text-[#CBD5E1] hover:text-white text-[11px] font-medium flex items-center gap-1 cursor-pointer border-0 transition-colors"
                        >
                            <span className="material-symbols-outlined text-[14px]">swap_horiz</span>
                            <span>Swap</span>
                        </button>
                    </InlineTooltip>

                    <InlineTooltip label={syncZoom ? 'Pan & Zoom Linked' : 'Independent Pan & Zoom'} side="bottom">
                        <button
                            type="button"
                            onClick={handleToggleSync}
                            className={`h-6 px-2 rounded-lg text-[11px] font-medium flex items-center gap-1 cursor-pointer border-0 transition-colors ${
                                syncZoom
                                    ? 'bg-[#2563EB] text-white'
                                    : 'bg-[#222834] hover:bg-[#262E3D] text-[#94A3B8] hover:text-white'
                            }`}
                        >
                            <span className="material-symbols-outlined text-[14px]">
                                {syncZoom ? 'link' : 'link_off'}
                            </span>
                            <span>Sync</span>
                        </button>
                    </InlineTooltip>

                    {outlineLayer && (
                        <InlineTooltip label="Board Outline Guide" side="bottom">
                            <button
                                type="button"
                                onClick={() => setShowOutline((v) => !v)}
                                className={`h-6 px-2 rounded-lg text-[11px] font-medium flex items-center gap-1 cursor-pointer border-0 transition-colors ${
                                    showOutline
                                        ? 'bg-[#262E3D] text-white'
                                        : 'bg-[#222834] hover:bg-[#262E3D] text-[#94A3B8] hover:text-white'
                                }`}
                            >
                                <span className="material-symbols-outlined text-[14px]">crop_free</span>
                                <span>Outline</span>
                            </button>
                        </InlineTooltip>
                    )}

                    <InlineTooltip label="Fit View" side="bottom">
                        <button
                            type="button"
                            onClick={handleFitAll}
                            className="w-6 h-6 rounded-lg bg-[#222834] hover:bg-[#262E3D] text-[#CBD5E1] hover:text-white flex items-center justify-center cursor-pointer border-0 transition-colors"
                        >
                            <span className="material-symbols-outlined text-[14px]">fit_screen</span>
                        </button>
                    </InlineTooltip>
                </div>
            </div>

            <div className="flex-1 min-h-0 flex items-stretch gap-3">
                <Pcb2dComparePane
                    paneId="left"
                    label="Left"
                    layer={leftLayer}
                    outlineLayer={outlineLayer}
                    showOutline={showOutline}
                    layers={layers}
                    viewBox={viewBox}
                    flipped={flipped}
                    rotationDeg={rotationDeg}
                    selectedComp={selectedComp}
                    viewportRef={leftVpRef}
                    crosshairBoardRef={crosshairBoardRef}
                    drawToken={drawToken}
                    onSelectLayer={(name) => setPair(([, r]) => [name, r])}
                    onOpenSolo={
                        onSoloLayer
                            ? (name) => {
                                  const idx = layers.findIndex((l) => l.name === name);
                                  onSoloLayer(name, idx >= 0 ? idx : 0);
                              }
                            : undefined
                    }
                    onPanZoomChange={handlePanZoomChange}
                    onFitAll={handleFitAll}
                    onCrosshairMove={handleCrosshairMove}
                />
                <Pcb2dComparePane
                    paneId="right"
                    label="Right"
                    layer={rightLayer}
                    outlineLayer={outlineLayer}
                    showOutline={showOutline}
                    layers={layers}
                    viewBox={viewBox}
                    flipped={flipped}
                    rotationDeg={rotationDeg}
                    selectedComp={selectedComp}
                    viewportRef={rightVpRef}
                    crosshairBoardRef={crosshairBoardRef}
                    drawToken={drawToken}
                    onSelectLayer={(name) => setPair(([l]) => [l, name])}
                    onOpenSolo={
                        onSoloLayer
                            ? (name) => {
                                  const idx = layers.findIndex((l) => l.name === name);
                                  onSoloLayer(name, idx >= 0 ? idx : 0);
                              }
                            : undefined
                    }
                    onPanZoomChange={handlePanZoomChange}
                    onFitAll={handleFitAll}
                    onCrosshairMove={handleCrosshairMove}
                />
            </div>
        </div>
    );
};

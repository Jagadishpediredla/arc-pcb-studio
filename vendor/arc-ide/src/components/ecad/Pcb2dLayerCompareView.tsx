import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { SvgViewBox } from './svgCanvasUtils';
import { Stack3DLayerEntry } from './Pcb2dLayerStack3D';
import { ResolvedPcbComponentBox } from './pcb2dHighlightRenderer';
import {
    CompareCrosshairPoint,
    ComparePaneSyncHooks,
    CompareViewport,
    Pcb2dComparePane,
} from './Pcb2dComparePane';

export interface Pcb2dLayerCompareViewProps {
    layers: Stack3DLayerEntry[];
    viewBox: SvgViewBox | null;
    flipped?: boolean;
    rotationDeg?: number;
    selectedComp: ResolvedPcbComponentBox | null;
    initialLeftLayer?: string | null;
    initialRightLayer?: string | null;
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
}) => {
    const [pair, setPair] = useState<[string, string]>(() =>
        defaultComparePair(layers, initialLeftLayer, initialRightLayer)
    );

    const sharedVpRef = useRef<CompareViewport>({
        cx: 0,
        cy: 0,
        scale: 1,
        fittedScale: 1,
        initialized: false,
    });
    const crosshairBoardRef = useRef<CompareCrosshairPoint | null>(null);
    const paneHooksRef = useRef<{ left?: ComparePaneSyncHooks; right?: ComparePaneSyncHooks }>({});

    const registerSyncHooks = useCallback(
        (paneId: 'left' | 'right', hooks: ComparePaneSyncHooks | null) => {
            if (hooks) {
                paneHooksRef.current[paneId] = hooks;
            } else {
                delete paneHooksRef.current[paneId];
            }
        },
        []
    );

    const handleSyncViewportPaint = useCallback((moving: boolean) => {
        paneHooksRef.current.left?.schedulePaint(moving);
        paneHooksRef.current.right?.schedulePaint(moving);
    }, []);

    const handleSyncCrosshairPaint = useCallback(() => {
        paneHooksRef.current.left?.scheduleCrosshair();
        paneHooksRef.current.right?.scheduleCrosshair();
    }, []);

    useEffect(() => {
        if (layers.length === 0) return;
        const names = layers.map((l) => l.name);
        setPair((prev) => {
            if (initialLeftLayer && names.includes(initialLeftLayer)) {
                const nextRight =
                    initialRightLayer &&
                    names.includes(initialRightLayer) &&
                    initialRightLayer !== initialLeftLayer
                        ? initialRightLayer
                        : pickSmartCounterpartLayer(initialLeftLayer, layers);
                return [initialLeftLayer, nextRight];
            }
            const validLeft = names.includes(prev[0]) ? prev[0] : defaultComparePair(layers)[0];
            const validRight = names.includes(prev[1])
                ? prev[1]
                : pickSmartCounterpartLayer(validLeft, layers);
            return [validLeft, validRight];
        });
    }, [layers, initialLeftLayer, initialRightLayer]);

    useEffect(() => {
        sharedVpRef.current.initialized = false;
        handleSyncViewportPaint(false);
    }, [viewBox, rotationDeg, handleSyncViewportPaint]);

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

    if (layers.length === 0) {
        return (
            <div className="w-full h-full flex items-center justify-center text-[13px] text-[#94A3B8]">
                No layers to compare
            </div>
        );
    }

    return (
        <div className="w-full h-full bg-[#0E1117] flex flex-col px-4 pt-14 pb-16 select-none overflow-hidden">
            <div className="flex-1 min-h-0 flex items-stretch gap-3">
                <Pcb2dComparePane
                    paneId="left"
                    label="Left"
                    layer={leftLayer}
                    outlineLayer={outlineLayer}
                    layers={layers}
                    viewBox={viewBox}
                    flipped={flipped}
                    rotationDeg={rotationDeg}
                    selectedComp={selectedComp}
                    sharedVpRef={sharedVpRef}
                    crosshairBoardRef={crosshairBoardRef}
                    registerSyncHooks={registerSyncHooks}
                    onSyncViewportPaint={handleSyncViewportPaint}
                    onSyncCrosshairPaint={handleSyncCrosshairPaint}
                    onSelectLayer={(name) => setPair(([, r]) => [name, r])}
                />
                <Pcb2dComparePane
                    paneId="right"
                    label="Right"
                    layer={rightLayer}
                    outlineLayer={outlineLayer}
                    layers={layers}
                    viewBox={viewBox}
                    flipped={flipped}
                    rotationDeg={rotationDeg}
                    selectedComp={selectedComp}
                    sharedVpRef={sharedVpRef}
                    crosshairBoardRef={crosshairBoardRef}
                    registerSyncHooks={registerSyncHooks}
                    onSyncViewportPaint={handleSyncViewportPaint}
                    onSyncCrosshairPaint={handleSyncCrosshairPaint}
                    onSelectLayer={(name) => setPair(([l]) => [l, name])}
                />
            </div>
        </div>
    );
};

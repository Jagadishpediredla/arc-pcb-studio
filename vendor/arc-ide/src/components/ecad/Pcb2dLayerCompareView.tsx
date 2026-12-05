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

export interface Pcb2dLayerCompareController {
    setLayers: (left?: string, right?: string) => [string, string];
    focusSvgBox: (cx: number, cy: number, frameW: number, frameH: number, zoomMult?: number) => void;
    panSvg: (dxSvg: number, dySvg: number) => void;
    fit: () => void;
    flushPaint: () => void;
    getState: () => { leftLayer: string; rightLayer: string; vp: CompareViewport };
}

export interface Pcb2dLayerCompareViewProps {
    layers: Stack3DLayerEntry[];
    viewBox: SvgViewBox | null;
    flipped?: boolean;
    rotationDeg?: number;
    selectedComp: ResolvedPcbComponentBox | null;
    initialLeftLayer?: string | null;
    initialRightLayer?: string | null;
    controlRef?: React.MutableRefObject<Pcb2dLayerCompareController | null>;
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
    controlRef,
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

    const compareRootRef = useRef<HTMLDivElement | null>(null);
    const layersRef = useRef(layers);
    layersRef.current = layers;
    const pairRef = useRef(pair);
    pairRef.current = pair;
    const viewBoxRef = useRef(viewBox);
    viewBoxRef.current = viewBox;

    useEffect(() => {
        if (!controlRef) return;
        const resolveName = (req: string | undefined, all: Stack3DLayerEntry[]): string | null => {
            if (!req) return null;
            const low = req.trim().toLowerCase();
            const aliases: Record<string, string> = {
                'f.silks': 'f.silkscreen', 'f.silkscreen': 'f.silks',
                'b.silks': 'b.silkscreen', 'b.silkscreen': 'b.silks',
                'f.crtyd': 'f.courtyard', 'f.courtyard': 'f.crtyd',
                'b.crtyd': 'b.courtyard', 'b.courtyard': 'b.crtyd',
            };
            const hit = all.find((l) => l.name.toLowerCase() === low || l.name.toLowerCase() === aliases[low]);
            return hit ? hit.name : null;
        };
        controlRef.current = {
            setLayers: (leftReq, rightReq) => {
                const all = layersRef.current;
                const cur = pairRef.current;
                const nextL = resolveName(leftReq, all) || cur[0] || defaultComparePair(all)[0];
                const nextR = resolveName(rightReq, all) || (rightReq ? cur[1] : pickSmartCounterpartLayer(nextL, all));
                const nextPair: [string, string] = [nextL, nextR || cur[1]];
                pairRef.current = nextPair;
                setPair(nextPair);
                return nextPair;
            },
            focusSvgBox: (cx, cy, frameW, frameH, zoomMult = 1) => {
                const vb = viewBoxRef.current;
                if (!vb) return;
                const paneEl = compareRootRef.current?.querySelector<HTMLElement>('[data-ecad-compare-pane="left"] canvas:not([data-compare-crosshair])');
                const pw = Math.max(paneEl?.clientWidth || 520, 120);
                const ph = Math.max(paneEl?.clientHeight || 480, 120);
                const fitScale = Math.min(pw / Math.max(vb.width, 1), ph / Math.max(vb.height, 1)) * 0.9;
                const targetW = Math.max(frameW, vb.width * 0.03);
                const targetH = Math.max(frameH, vb.height * 0.03);
                const zm = Math.max(0.25, Math.min(8, Number(zoomMult) || 1));
                const desired = Math.min(pw / targetW, ph / targetH) * zm;
                const scale = Math.max(fitScale * 0.5, Math.min(fitScale * 30, desired));
                sharedVpRef.current = { cx, cy, scale, fittedScale: fitScale, initialized: true };
                paneHooksRef.current.left?.paintNow?.();
                paneHooksRef.current.right?.paintNow?.();
            },
            panSvg: (dxSvg, dySvg) => {
                if (!sharedVpRef.current.initialized) return;
                sharedVpRef.current.cx += dxSvg;
                sharedVpRef.current.cy += dySvg;
                paneHooksRef.current.left?.paintNow?.();
                paneHooksRef.current.right?.paintNow?.();
            },
            fit: () => {
                sharedVpRef.current.initialized = false;
                paneHooksRef.current.left?.paintNow?.();
                paneHooksRef.current.right?.paintNow?.();
            },
            flushPaint: () => {
                paneHooksRef.current.left?.paintNow?.();
                paneHooksRef.current.right?.paintNow?.();
            },
            getState: () => ({
                leftLayer: pairRef.current[0],
                rightLayer: pairRef.current[1],
                vp: { ...sharedVpRef.current },
            }),
        };
        return () => {
            controlRef.current = null;
        };
    }, [controlRef]);

    if (layers.length === 0) {
        return (
            <div className="w-full h-full flex items-center justify-center text-[13px] text-[#94A3B8]">
                No layers to compare
            </div>
        );
    }

    return (
        <div
            ref={compareRootRef}
            data-ecad-compare-root="pcb_layers"
            className="w-full h-full bg-[#0E1117] flex flex-col px-4 pt-14 pb-16 select-none overflow-hidden"
        >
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

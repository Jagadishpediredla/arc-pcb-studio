// @refresh reset
import { useShallow } from 'zustand/react/shallow';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
    Pcb2dLayerMode,
    Pcb2dRotationDeg,
    Pcb2dSideMode,
    PcbFootprintMeta,
    useEcadStore,
} from '../../stores/ecadStore';
import { LayerPanel } from './LayerPanel';
import { EcadLoadingOverlay } from './EcadLoadingOverlay';
import { PcbEmptyStateCard } from './PcbEmptyStateCard';
import { Pcb2dLayerStack3D, Pcb2dLayerStack3DHandle, Stack3DLayerEntry } from './Pcb2dLayerStack3D';
const Pcb3DViewer = React.lazy(() => import('./Pcb3DViewer').then((m) => ({ default: m.Pcb3DViewer })));
import { PcbBareBoard3DViewer } from './PcbBareBoard3DViewer';
import { buildBarePcbCompositeCanvas } from './pcbBareBoardRenderer';
import { Pcb2dSeparatedStrip } from './Pcb2dSeparatedStrip';
import { Pcb2dLayerCompareController, Pcb2dLayerCompareView } from './Pcb2dLayerCompareView';
import { GlidingDock, GlidingDockButton } from '../Common/GlidingDock';
import { InlineTooltip } from '../Common/InlineTooltip';
import { NO_BOUNCE_TRANSITION, ZeroBouncePopover } from '../Common/SotaMotion';
import { CircuitSchematicIcon } from '../Common/CircuitSchematicIcon';
import { WorkspaceBottomDock } from '../Common/WorkspaceBottomDock';
import { TaperedVolumeSlider } from '../ui/TaperedVolumeSlider';
import {
    decodeSvgToCanvas,
    extractSchematicRefLabels,
    createSvgAssetLruCache,
    disposeSvgCanvasAsset,
    loadSvgCanvasAsset,
    SvgAssetLruCache,
    readSvgTexts,
    RefLabelBox,
    SvgCanvasAsset,
    SvgViewBox,
} from './svgCanvasUtils';
import {
    computeBoardToSvgTransform,
    drawHighlightedComponentGeometry,
    extractSvgEdgeCutsBounds,
    findBestPcbComponentAtPoint,
    normalizeNamedLayerMap,
    resolveComponentPadLayers,
    resolvePcbComponentBox,
    ResolvedPcbComponentBox,
} from './pcb2dHighlightRenderer';
import { mentionCircuitComponentToArc } from './ecadMentionHelper';
import { formatNetDisplayName } from './ecadNetUtils';
import {
    buildPadNetLookup,
    drawMeasureRulerOverlay,
    drawPadPinAndNetLabels,
    drawSelectedNetRatsnest,
    findNearestPcbSnapPoint,
    svgToBoardMm,
    type SnapPointResult,
    type SvgPoint,
} from './pcb2dMeasureOverlay';
import { EcadCameraCommand, EcadCameraTelemetry, registerEcadViewerController } from './ecadCameraBridge';
import { useEcadChoreographyStore, type PcbPlacementTimeline, type PcbRoutingTimeline } from '../../stores/ecad/ecadChoreographyStore';
import { drawPcb2dPlacementMotion, drawPcb2dRoutingReveal } from './pcb2dChoreography';
import type { BoardToSvgTransform } from './pcb2dHighlightRenderer';
import { CanvasViewportState, useCanvasViewport } from './useCanvasViewport';
import type { Cad3dNavMode } from '../../utils/cad3dNavigation';

interface Pcb2DViewerProps {
    fitSignal: number;
    isActive?: boolean;
}

interface CrispCropLayer {
    canvas: HTMLCanvasElement;
    x: number;
    y: number;
    w: number;
    h: number;
}

const LAYER_DRAW_PRIORITY = [
    'Edge.Cuts',
    'B.Fab',
    'B.CrtYd',
    'B.Courtyard',
    'B.Adhes',
    'B.Paste',
    'B.Mask',
    'B.SilkS',
    'B.Silkscreen',
    'B.Cu',
    'In6.Cu',
    'In5.Cu',
    'In4.Cu',
    'In3.Cu',
    'In2.Cu',
    'In1.Cu',
    'F.Cu',
    'F.Mask',
    'F.Paste',
    'F.Adhes',
    'F.SilkS',
    'F.Silkscreen',
    'F.CrtYd',
    'F.Courtyard',
    'F.Fab',
];

const STACK_LAYER_COLORS: Record<string, string> = {
    'F.Cu': '#EF4444',
    'In1.Cu': '#F59E0B',
    'In2.Cu': '#A855F7',
    'In3.Cu': '#06B6D4',
    'In4.Cu': '#EC4899',
    'In5.Cu': '#F97316',
    'In6.Cu': '#EAB308',
    'B.Cu': '#3B82F6',
    'F.SilkS': '#22D3EE',
    'F.Silkscreen': '#22D3EE',
    'B.SilkS': '#A855F7',
    'B.Silkscreen': '#A855F7',
    'F.Mask': '#8B5CF6',
    'B.Mask': '#14B8A6',
    'F.Paste': '#F472B6',
    'B.Paste': '#FB7185',
    'F.CrtYd': '#38BDF8',
    'B.CrtYd': '#818CF8',
    'Edge.Cuts': '#FBBF24',
    'F.Fab': '#94A3B8',
    'B.Fab': '#64748B',
};

function sortLayersForComposite(names: string[], sideMode: Pcb2dSideMode): string[] {
    return [...names].sort((a, b) => {
        const ia = LAYER_DRAW_PRIORITY.indexOf(a);
        const ib = LAYER_DRAW_PRIORITY.indexOf(b);
        if (sideMode === 'bottom') {
            const aIsBot = a.startsWith('B.');
            const bIsBot = b.startsWith('B.');
            if (aIsBot !== bIsBot) return aIsBot ? 1 : -1;
        }
        return (ia === -1 ? 50 : ia) - (ib === -1 ? 50 : ib);
    });
}

/**
 * Transforms an SVG point `(svgX, svgY)` around `(boardCenterX, boardCenterY)`
 * applying horizontal flip (`isFlipped`) and 90-degree step rotation (`rotationDeg`).
 */
function transformBoardPoint(
    svgX: number,
    svgY: number,
    boardCenterX: number,
    boardCenterY: number,
    flipFactor: boolean | number,
    rotationDeg: Pcb2dRotationDeg
): { x: number; y: number } {
    const flipScale = typeof flipFactor === 'number' ? flipFactor : flipFactor ? -1 : 1;
    const fx = boardCenterX + (svgX - boardCenterX) * flipScale;
    const dx = fx - boardCenterX;
    const dy = svgY - boardCenterY;
    if (rotationDeg === 90) {
        return { x: boardCenterX - dy, y: boardCenterY + dx };
    }
    if (rotationDeg === 180) {
        return { x: boardCenterX - dx, y: boardCenterY - dy };
    }
    if (rotationDeg === 270) {
        return { x: boardCenterX + dy, y: boardCenterY - dx };
    }
    return { x: fx, y: svgY };
}

/**
 * Inverse transform from rotated/flipped SVG world coordinates back to raw SVG coordinates.
 */
function inverseTransformBoardPoint(
    worldX: number,
    worldY: number,
    boardCenterX: number,
    boardCenterY: number,
    isFlipped: boolean,
    rotationDeg: Pcb2dRotationDeg
): { x: number; y: number } {
    const dx = worldX - boardCenterX;
    const dy = worldY - boardCenterY;
    let rx = dx;
    let ry = dy;
    if (rotationDeg === 90) {
        rx = dy;
        ry = -dx;
    } else if (rotationDeg === 180) {
        rx = -dx;
        ry = -dy;
    } else if (rotationDeg === 270) {
        rx = -dy;
        ry = dx;
    }
    const fx = boardCenterX + rx;
    const fy = boardCenterY + ry;
    return {
        x: isFlipped ? 2 * boardCenterX - fx : fx,
        y: fy,
    };
}

const GLOBAL_PCB2D_ASSET_CACHE = createSvgAssetLruCache(48);

export const Pcb2DViewer: React.FC<Pcb2DViewerProps> = ({ fitSignal, isActive = true }) => {
    const {
        pcb2dResult,
        layerVisibility,
        pcb2dSideMode,
        pcb2dLayerMode,
        pcb2dShiftIndex,
        pcb2dFlipped,
        pcb2dRotationDeg,
        setPcb2dFlipped,
        setPcb2dRotationDeg,
        pcb2dStack3d,
        pcb2dBareBoardView,
        setPcb2dSideMode,
        setPcb2dLayerMode,
        setPcb2dShiftIndex,
        stepPcb2dShiftLayer,
        rotatePcb2d90,
        setPcb2dStack3d,
        setPcb2dBareBoardView,
        updateViewportMeta,
        isLayerPanelOpen,
        setLayerPanelOpen,
        project,
        netlist,
        selectedRef,
        selectedNet,
        selectRef,
        selectNet,
        setActiveTab,
        isRendering,
        autoLayoutProgress,
        isDetectingProject,
        lastError,
        isSnipLocked,
        displayUnit,
    } = useEcadStore(
        useShallow((state) => ({
        pcb2dResult: state.pcb2dResult,
        layerVisibility: state.layerVisibility,
        pcb2dSideMode: state.pcb2dSideMode,
        pcb2dLayerMode: state.pcb2dLayerMode,
        pcb2dShiftIndex: state.pcb2dShiftIndex,
        pcb2dFlipped: state.pcb2dFlipped,
        pcb2dRotationDeg: state.pcb2dRotationDeg,
        setPcb2dFlipped: state.setPcb2dFlipped,
        setPcb2dRotationDeg: state.setPcb2dRotationDeg,
        pcb2dStack3d: state.pcb2dStack3d,
        pcb2dBareBoardView: state.pcb2dBareBoardView,
        setPcb2dSideMode: state.setPcb2dSideMode,
        setPcb2dLayerMode: state.setPcb2dLayerMode,
        setPcb2dShiftIndex: state.setPcb2dShiftIndex,
        stepPcb2dShiftLayer: state.stepPcb2dShiftLayer,
        rotatePcb2d90: state.rotatePcb2d90,
        setPcb2dStack3d: state.setPcb2dStack3d,
        setPcb2dBareBoardView: state.setPcb2dBareBoardView,
        updateViewportMeta: state.updateViewportMeta,
        isLayerPanelOpen: state.isLayerPanelOpen,
        setLayerPanelOpen: state.setLayerPanelOpen,
        project: state.project,
        netlist: state.netlist,
        selectedRef: state.selectedRef,
        selectedNet: state.selectedNet,
        selectRef: state.selectRef,
        selectNet: state.selectNet,
        setActiveTab: state.setActiveTab,
        isRendering: state.isRendering,
        autoLayoutProgress: state.autoLayoutProgress,
        isDetectingProject: state.isDetectingProject,
        lastError: state.lastError,
        isSnipLocked: state.isSnipLocked,
        displayUnit: state.displayUnit,
        }))
    );

    const [hasVisibleContent, setHasVisibleContent] = useState(false);
    const [isLoadingLayers, setIsLoadingLayers] = useState(false);
    const [loadError, setLoadError] = useState<string | null>(null);
    const [dimOthers, setDimOthers] = useState<boolean>(true);
    const [measureMode, setMeasureMode] = useState<boolean>(false);
    const [showPadLabels, setShowPadLabels] = useState<boolean>(true);
    const [showRatsnest] = useState<boolean>(true);
    const measureModeRef = useRef<boolean>(false);
    measureModeRef.current = measureMode;
    const showPadLabelsRef = useRef<boolean>(true);
    showPadLabelsRef.current = showPadLabels;
    const showRatsnestRef = useRef<boolean>(true);
    showRatsnestRef.current = showRatsnest;
    const displayUnitRef = useRef(displayUnit);
    displayUnitRef.current = displayUnit;
    const netlistRef = useRef(netlist);
    netlistRef.current = netlist;
    const padNetLookup = useMemo(() => buildPadNetLookup(netlist), [netlist]);
    const padNetLookupRef = useRef<Map<string, string>>(padNetLookup);
    padNetLookupRef.current = padNetLookup;
    const measureStartRef = useRef<SvgPoint | null>(null);
    const measureEndRef = useRef<SvgPoint | null>(null);
    const measureLockedRef = useRef<boolean>(false);
    const hoverSnapRef = useRef<SnapPointResult | null>(null);
    const lastCursorMetaAtRef = useRef<number>(0);
    const [stackSpread, setStackSpread] = useState<number>(34);
    const [stack3dPreset, setStack3dPreset] = useState<'iso' | 'top' | 'bottom'>('iso');
    const [stack3dNavMode, setStack3dNavMode] = useState<Cad3dNavMode>('rotate');
    const [assetsReadyToken, setAssetsReadyToken] = useState(0);
    const [stackLayerEntries, setStackLayerEntries] = useState<Stack3DLayerEntry[]>([]);
    const [boardViewBoxState, setBoardViewBoxState] = useState<SvgViewBox | null>(null);
    const [hoveredComp, setHoveredComp] = useState<{
        reference: string;
        value?: string;
        side: 'top' | 'bottom';
        x: number;
        y: number;
    } | null>(null);

    const [isLayerMenuOpen, setIsLayerMenuOpen] = useState(false);
    const [compareViewOpen, setCompareViewOpen] = useState(false);
    const compareViewOpenRef = useRef(false);
    compareViewOpenRef.current = compareViewOpen;
    const compareControlRef = useRef<Pcb2dLayerCompareController | null>(null);
    const [compareInitialPair, setCompareInitialPair] = useState<{ left?: string; right?: string }>({});
    const layerMenuRef = useRef<HTMLDivElement | null>(null);

    useEffect(() => {
        if (pcb2dLayerMode !== 'separate' || pcb2dStack3d || pcb2dBareBoardView) {
            setCompareViewOpen(false);
        }
    }, [pcb2dLayerMode, pcb2dStack3d, pcb2dBareBoardView]);

    useEffect(() => {
        if (!isLayerMenuOpen) return;
        const handleOutside = (e: MouseEvent) => {
            if (layerMenuRef.current && !layerMenuRef.current.contains(e.target as Node)) {
                setIsLayerMenuOpen(false);
            }
        };
        const handleEsc = (e: KeyboardEvent) => {
            if (e.key === 'Escape') setIsLayerMenuOpen(false);
        };
        document.addEventListener('mousedown', handleOutside);
        document.addEventListener('keydown', handleEsc);
        return () => {
            document.removeEventListener('mousedown', handleOutside);
            document.removeEventListener('keydown', handleEsc);
        };
    }, [isLayerMenuOpen]);

    const stack3dViewerRef = useRef<Pcb2dLayerStack3DHandle>(null);
    const layerAssetsRef = useRef<Map<string, SvgCanvasAsset>>(new Map());
    const fetchedAssetsCacheRef = useRef<SvgAssetLruCache>(GLOBAL_PCB2D_ASSET_CACHE);
    const layerVisibilityRef = useRef<Record<string, boolean>>(layerVisibility);
    layerVisibilityRef.current = layerVisibility;
    const sideModeRef = useRef<Pcb2dSideMode>(pcb2dSideMode);
    sideModeRef.current = pcb2dSideMode;
    const layerModeRef = useRef<Pcb2dLayerMode>(pcb2dLayerMode);
    layerModeRef.current = pcb2dLayerMode;
    const shiftIndexRef = useRef<number>(pcb2dShiftIndex);
    shiftIndexRef.current = pcb2dShiftIndex;
    const flippedRef = useRef<boolean>(pcb2dFlipped);
    flippedRef.current = pcb2dFlipped;
    const flipScaleRef = useRef<number>(pcb2dFlipped ? -1 : 1);
    const flipTargetRef = useRef<number>(pcb2dFlipped ? -1 : 1);
    const flipAnimRafRef = useRef<number>(0);
    const rotationDegRef = useRef<Pcb2dRotationDeg>(pcb2dRotationDeg);
    rotationDegRef.current = pcb2dRotationDeg;
    const stack3dRef = useRef<boolean>(pcb2dStack3d);
    stack3dRef.current = pcb2dStack3d;
    const bareBoardViewRef = useRef<boolean>(pcb2dBareBoardView);
    bareBoardViewRef.current = pcb2dBareBoardView;
    const stackSpreadRef = useRef<number>(stackSpread);
    stackSpreadRef.current = stackSpread;
    const dimOthersRef = useRef<boolean>(dimOthers);
    dimOthersRef.current = dimOthers;

    const compositeCanvasRef = useRef<HTMLCanvasElement | null>(null);
    const boardViewBoxRef = useRef<SvgViewBox | null>(null);
    const boardToSvgRef = useRef<BoardToSvgTransform | null>(null);
    const boardOutlineSvgBoxRef = useRef<{ minX: number; minY: number; width: number; height: number } | null>(null);
    const pcbPlacement = useEcadChoreographyStore((s) => s.pcbPlacement);
    const pcbRouting = useEcadChoreographyStore((s) => s.pcbRouting);
    const pcbPlacementRef = useRef<PcbPlacementTimeline | null>(pcbPlacement);
    pcbPlacementRef.current = pcbPlacement;
    const pcbRoutingRef = useRef<PcbRoutingTimeline | null>(pcbRouting);
    pcbRoutingRef.current = pcbRouting;
    const crispRef = useRef<CrispCropLayer | null>(null);
    const crispGenRef = useRef<number>(0);
    const visibleLayerEntriesRef = useRef<Array<[string, SvgCanvasAsset]>>([]);
    const refLabelsRef = useRef<Map<string, Array<RefLabelBox & { side: 'top' | 'bottom' }>>>(new Map());
    const resolvedCompBoxesRef = useRef<Map<string, ResolvedPcbComponentBox>>(new Map());
    const selectedRefRef = useRef<string | null>(selectedRef);
    const selectedNetRef = useRef<string | null>(selectedNet);
    selectedNetRef.current = selectedNet;
    const netNodesMapRef = useRef<Map<string, Array<{ ref: string; pin: string }>>>(new Map());
    const pointerDownPosRef = useRef<{ x: number; y: number } | null>(null);
    const prevIsActiveRef = useRef<boolean>(isActive);
    const isSnipLockedRef = useRef<boolean>(isSnipLocked);
    isSnipLockedRef.current = isSnipLocked;

    const selectedLayersCount = useMemo(() => {
        const layers = project?.pcb_layers || [];
        return layers.filter((l) => Boolean(layerVisibility[l.canonical_name])).length;
    }, [project?.pcb_layers, layerVisibility]);

    // Keep fast lookup of net -> connected component references
    useEffect(() => {
        const map = new Map<string, Array<{ ref: string; pin: string }>>();
        for (const n of netlist?.nets || []) {
            if (!n.name) continue;
            map.set(
                n.name,
                (n.nodes || []).map((nd) => ({ ref: nd.ref_des.toUpperCase(), pin: nd.pin }))
            );
        }
        netNodesMapRef.current = map;
    }, [netlist]);

    const selectedCompInfo = useMemo(() => {
        if (!selectedRef) return null;
        const upper = selectedRef.toUpperCase();
        return resolvedCompBoxesRef.current.get(upper) || null;
    }, [selectedRef, assetsReadyToken]);

    const selectedNetCompBoxes = useMemo(() => {
        if (!selectedNet) return [];
        const nodes = netNodesMapRef.current.get(selectedNet) || [];
        const out: ResolvedPcbComponentBox[] = [];
        const seen = new Set<string>();
        for (const n of nodes) {
            if (seen.has(n.ref)) continue;
            seen.add(n.ref);
            const box = resolvedCompBoxesRef.current.get(n.ref);
            if (box) out.push(box);
        }
        return out;
    }, [selectedNet, netlist, assetsReadyToken]);

    const allCompBoxes = useMemo(() => {
        return Array.from(resolvedCompBoxesRef.current.values());
    }, [assetsReadyToken]);

    const handleDraw = useCallback(
        (ctx: CanvasRenderingContext2D, w: number, h: number, vp: CanvasViewportState) => {
            ctx.fillStyle = '#0E1117';
            ctx.fillRect(0, 0, w, h);

            const composite = compositeCanvasRef.current;
            const vb = boardViewBoxRef.current;
            if (!composite || !vb) return;

            const isFlipped = flippedRef.current;
            const rawFlipScale = flipScaleRef.current;
            const safeFlipScale = Math.abs(rawFlipScale) < 0.03 ? (rawFlipScale < 0 ? -0.03 : 0.03) : rawFlipScale;
            const rotDeg = rotationDegRef.current;
            const isStack3d = stack3dRef.current;
            const spreadPx = stackSpreadRef.current;
            const boardCenterX = vb.minX + vb.width * 0.5;
            const boardCenterY = vb.minY + vb.height * 0.5;
            const centerScreenX = w / 2 + (boardCenterX - vp.cx) * vp.scale;
            const centerScreenY = h / 2 + (boardCenterY - vp.cy) * vp.scale;

            const toScreenPt = (svgX: number, svgY: number, zOffsetPx = 0) => {
                const pt = transformBoardPoint(svgX, svgY, boardCenterX, boardCenterY, rawFlipScale, rotDeg);
                let sx = w / 2 + (pt.x - vp.cx) * vp.scale;
                let sy = h / 2 + (pt.y - vp.cy) * vp.scale;
                if (isStack3d) {
                    // Apply isometric 3D stack projection around screen center
                    const relX = sx - centerScreenX;
                    const relY = sy - centerScreenY;
                    const isoX = relX * 0.88 - relY * 0.34;
                    const isoY = (relX * 0.22 + relY * 0.58) - zOffsetPx;
                    sx = centerScreenX + isoX;
                    sy = centerScreenY + isoY;
                }
                return { x: sx, y: sy };
            };

            const dx = w / 2 + (vb.minX - vp.cx) * vp.scale;
            const dy = h / 2 + (vb.minY - vp.cy) * vp.scale;
            const dw = vb.width * vp.scale;
            const dh = vb.height * vp.scale;

            const applyBoardTransform = (zOffsetPx = 0) => {
                ctx.translate(centerScreenX, centerScreenY - zOffsetPx);
                if (isStack3d) {
                    // Isometric 3D tilt transform [0.88, 0.22, -0.34, 0.58, 0, 0]
                    ctx.transform(0.88, 0.22, -0.34, 0.58, 0, 0);
                }
                if (rotDeg !== 0) {
                    ctx.rotate((rotDeg * Math.PI) / 180);
                }
                if (isFlipped || Math.abs(safeFlipScale - 1) > 1e-4) {
                    ctx.scale(safeFlipScale, 1);
                }
                ctx.translate(-centerScreenX, -centerScreenY);
            };

            const drawBoardStack = () => {
                const pairs = visibleLayerEntriesRef.current;
                if (isStack3d && pairs.length > 0) {
                    const count = pairs.length;
                    const midIdx = (count - 1) * 0.5;
                    let copperOrder = 0;

                    for (let i = 0; i < count; i++) {
                        const [layerName, asset] = pairs[i]!;
                        const zOffsetPx = (i - midIdx) * spreadPx;
                        const layerColor = STACK_LAYER_COLORS[layerName] || '#3B82F6';
                        if (layerName.endsWith('.Cu')) copperOrder++;

                        ctx.save();
                        applyBoardTransform(zOffsetPx);

                        // Translucent PCB layer plane card so each stacked layer & via alignment is clear
                        ctx.fillStyle = 'rgba(15, 23, 42, 0.46)';
                        ctx.strokeStyle = layerColor;
                        ctx.lineWidth = 1.5;
                        ctx.beginPath();
                        ctx.roundRect(dx, dy, dw, dh, 6);
                        ctx.fill();
                        ctx.stroke();

                        ctx.globalCompositeOperation = 'lighter';
                        ctx.imageSmoothingEnabled = true;
                        ctx.imageSmoothingQuality = 'high';
                        if (asset.baseCanvas.width > 0 && asset.baseCanvas.height > 0 && dw > 0 && dh > 0) {
                            ctx.drawImage(asset.baseCanvas, dx, dy, dw, dh);
                        }
                        ctx.restore();

                        // Draw Layer Stack Callout Tag at left edge of each plane
                        const leftEdgePt = toScreenPt(vb.minX, boardCenterY, zOffsetPx);
                        const tagText = layerName.endsWith('.Cu')
                            ? `L${copperOrder} · ${layerName}`
                            : layerName;
                        ctx.save();
                        ctx.font = '600 10px ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace';
                        const tw = ctx.measureText(tagText).width + 12;
                        const th = 18;
                        const tx = Math.max(8, leftEdgePt.x - tw - 10);
                        const ty = Math.max(56, leftEdgePt.y - th * 0.5);
                        ctx.fillStyle = 'rgba(15, 23, 42, 0.92)';
                        ctx.strokeStyle = layerColor;
                        ctx.lineWidth = 1.1;
                        ctx.beginPath();
                        ctx.roundRect(tx, ty, tw, th, 4);
                        ctx.fill();
                        ctx.stroke();
                        ctx.fillStyle = '#F8FAFC';
                        ctx.textBaseline = 'middle';
                        ctx.fillText(tagText, tx + 6, ty + th * 0.5);
                        ctx.restore();
                    }
                    return;
                }

                ctx.save();
                applyBoardTransform(0);
                // Render board boundary plane strictly around the true Edge.Cuts outline (not oversized SVG viewBox)
                const ob = boardOutlineSvgBoxRef.current;
                const bx = ob ? w / 2 + (ob.minX - vp.cx) * vp.scale : dx;
                const by = ob ? h / 2 + (ob.minY - vp.cy) * vp.scale : dy;
                const bw = ob ? ob.width * vp.scale : dw;
                const bh = ob ? ob.height * vp.scale : dh;
                ctx.fillStyle = 'rgba(22, 27, 36, 0.38)';
                ctx.fillRect(bx, by, bw, bh);
                ctx.strokeStyle = 'rgba(251, 191, 36, 0.5)';
                ctx.lineWidth = 1.25;
                ctx.strokeRect(bx, by, bw, bh);
                ctx.imageSmoothingEnabled = true;
                ctx.imageSmoothingQuality = 'high';
                if (composite.width > 0 && composite.height > 0 && dw > 0 && dh > 0) {
                    ctx.drawImage(composite, dx, dy, dw, dh);
                }

                const crisp = crispRef.current;
                if (crisp && crisp.canvas.width > 0 && crisp.canvas.height > 0) {
                    const cx = w / 2 + (crisp.x - vp.cx) * vp.scale;
                    const cy = h / 2 + (crisp.y - vp.cy) * vp.scale;
                    const cw = crisp.w * vp.scale;
                    const ch = crisp.h * vp.scale;
                    if (cw > 0 && ch > 0) {
                        ctx.drawImage(crisp.canvas, cx, cy, cw, ch);
                    }
                }
                const trChoreo = boardToSvgRef.current;
                if (trChoreo && !isSnipLockedRef.current) {
                    const nowChoreo = typeof performance !== 'undefined' ? performance.now() : Date.now();
                    if (pcbPlacementRef.current?.active) {
                        drawPcb2dPlacementMotion({
                            ctx,
                            vpScale: vp.scale,
                            tr: trChoreo,
                            timeline: pcbPlacementRef.current,
                            nowMs: nowChoreo,
                        });
                    }
                    if (pcbRoutingRef.current?.active) {
                        drawPcb2dRoutingReveal({
                            ctx,
                            vpScale: vp.scale,
                            tr: trChoreo,
                            timeline: pcbRoutingRef.current,
                            nowMs: nowChoreo,
                        });
                    }
                }
                ctx.restore();
            };

            drawBoardStack();

            // Render crisp RefDes overlays inside component courtyards whenever F.CrtYd or B.CrtYd is visible
            const showTopCrtYd = Boolean(layerVisibilityRef.current['F.CrtYd']);
            const showBotCrtYd = Boolean(layerVisibilityRef.current['B.CrtYd']);
            if ((showTopCrtYd || showBotCrtYd) && !isStack3d && resolvedCompBoxesRef.current.size > 0) {
                const rotSwapCrt = rotDeg === 90 || rotDeg === 270;
                const flipScaleAbs = Math.max(0.1, Math.abs(safeFlipScale));
                ctx.save();
                ctx.textAlign = 'center';
                ctx.textBaseline = 'middle';
                for (const compBox of resolvedCompBoxesRef.current.values()) {
                    const isBottom = compBox.side === 'bottom';
                    if (isBottom ? !showBotCrtYd : !showTopCrtYd) continue;
                    const effW = (rotSwapCrt ? compBox.height : compBox.width) * flipScaleAbs * vp.scale;
                    const effH = (rotSwapCrt ? compBox.width : compBox.height) * vp.scale;
                    if (effW < 10 && effH < 10) continue;
                    const pt = toScreenPt(compBox.cx, compBox.cy, 0);
                    if (pt.x < -60 || pt.x > w + 60 || pt.y < -40 || pt.y > h + 40) continue;
                    const label = compBox.reference;
                    const maxDim = Math.max(effW, effH);
                    const minDim = Math.min(effW, effH);
                    const fitByWidth = (maxDim * 0.86) / Math.max(label.length * 0.62, 1.4);
                    const fitByHeight = Math.max(8, minDim * 0.56);
                    const fontPx = Math.max(8, Math.min(13, Math.floor(Math.min(fitByWidth, fitByHeight))));
                    ctx.font = `700 ${fontPx}px ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace`;
                    ctx.lineWidth = 3;
                    ctx.lineJoin = 'round';
                    ctx.strokeStyle = 'rgba(9, 13, 22, 0.92)';
                    ctx.strokeText(label, pt.x, pt.y);
                    ctx.fillStyle = isBottom ? '#FDE68A' : '#F8FAFC';
                    ctx.fillText(label, pt.x, pt.y);
                }
                ctx.restore();
            }

            // Highlight selected Net across all connected components & draw inter-layer / ratsnest links
            const activeNetName = selectedNetRef.current;
            if (activeNetName) {
                const netNodes = netNodesMapRef.current.get(activeNetName) || [];
                const uniqueRefs = Array.from(new Set(netNodes.map((n) => n.ref)));
                const matchedBoxes: ResolvedPcbComponentBox[] = [];
                for (const r of uniqueRefs) {
                    const b = resolvedCompBoxesRef.current.get(r);
                    if (b) matchedBoxes.push(b);
                }

                if (matchedBoxes.length > 0) {
                    if (dimOthersRef.current && !selectedRefRef.current && !isStack3d) {
                        ctx.save();
                        ctx.fillStyle = 'rgba(8, 11, 17, 0.62)';
                        ctx.fillRect(0, 0, w, h);
                        ctx.restore();
                    }

                    const topZ = isStack3d
                        ? ((visibleLayerEntriesRef.current.length - 1) * 0.5) * spreadPx
                        : 0;
                    const botZ = -topZ;

                    // Draw glowing net connectivity lines between connected footprints
                    if (matchedBoxes.length >= 2) {
                        ctx.save();
                        ctx.strokeStyle = 'rgba(16, 185, 129, 0.78)';
                        ctx.lineWidth = 2;
                        ctx.setLineDash([5, 4]);
                        ctx.beginPath();
                        for (let i = 0; i < matchedBoxes.length - 1; i++) {
                            const a = matchedBoxes[i]!;
                            const b = matchedBoxes[i + 1]!;
                            const pa = toScreenPt(a.cx, a.cy, a.side === 'bottom' ? botZ : topZ);
                            const pb = toScreenPt(b.cx, b.cy, b.side === 'bottom' ? botZ : topZ);
                            ctx.moveTo(pa.x, pa.y);
                            ctx.lineTo(pb.x, pb.y);
                        }
                        ctx.stroke();
                        ctx.restore();
                    }

                    for (const compBox of matchedBoxes) {
                        const zOff = isStack3d ? (compBox.side === 'bottom' ? botZ : topZ) : 0;

                        // In 3D stack mode, draw vertical via/pad pillar through the layer stack
                        if (isStack3d && Math.abs(topZ - botZ) > 4) {
                            const pTop = toScreenPt(compBox.cx, compBox.cy, topZ);
                            const pBot = toScreenPt(compBox.cx, compBox.cy, botZ);
                            ctx.save();
                            ctx.strokeStyle = 'rgba(16, 185, 129, 0.75)';
                            ctx.lineWidth = 2.2;
                            ctx.beginPath();
                            ctx.moveTo(pBot.x, pBot.y);
                            ctx.lineTo(pTop.x, pTop.y);
                            ctx.stroke();
                            ctx.restore();
                        }

                        ctx.save();
                        applyBoardTransform(zOff);
                        ctx.translate(w / 2 - vp.cx * vp.scale, h / 2 - vp.cy * vp.scale);
                        ctx.scale(vp.scale, vp.scale);
                        drawHighlightedComponentGeometry(ctx, compBox, vp.scale, {
                            mainColor: '#10B981',
                            padFill: 'rgba(16, 185, 129, 0.34)',
                            padStroke: '#6EE7B7',
                            glowColor: 'rgba(16, 185, 129, 0.65)',
                            lineScaleBoost: 0.9,
                        });
                        ctx.restore();
                    }
                }
            }

            const sel = isSnipLocked ? null : selectedRefRef.current;
            if (sel) {
                const upper = sel.toUpperCase();
                const compBox = resolvedCompBoxesRef.current.get(upper);
                if (compBox) {
                    const topZ = isStack3d
                        ? ((visibleLayerEntriesRef.current.length - 1) * 0.5) * spreadPx
                        : 0;
                    const botZ = -topZ;
                    const zOff = isStack3d ? (compBox.side === 'bottom' ? botZ : topZ) : 0;
                    const centerPt = toScreenPt(compBox.cx, compBox.cy, zOff);
                    const sx = centerPt.x;
                    const sy = centerPt.y;
                    const rotSwap = rotDeg === 90 || rotDeg === 270;
                    const effW = (rotSwap ? compBox.height : compBox.width) * Math.max(0.1, Math.abs(safeFlipScale));
                    const effH = rotSwap ? compBox.width : compBox.height;
                    const boxW = Math.max(20, effW * vp.scale);
                    const boxH = Math.max(18, effH * vp.scale);
                    const rx = sx - boxW * 0.5;
                    const ry = sy - boxH * 0.5;
                    const spotPad = 5;
                    const cornerRadius = Math.min(8, Math.max(3, Math.min(boxW, boxH) * 0.12));

                    // 1. Tight spotlight dimming over the rest of the board so only the selected component pops cleanly
                    if (dimOthersRef.current && !isStack3d) {
                        ctx.save();
                        ctx.fillStyle = 'rgba(8, 11, 17, 0.62)';
                        ctx.fillRect(0, 0, w, h);
                        ctx.restore();

                        ctx.save();
                        ctx.beginPath();
                        ctx.roundRect(rx - spotPad, ry - spotPad, boxW + spotPad * 2, boxH + spotPad * 2, cornerRadius + 2);
                        ctx.clip();
                        drawBoardStack();
                        ctx.restore();
                    }

                    // In 3D stack mode, draw vertical through-stack via column at the component
                    if (isStack3d && Math.abs(topZ - botZ) > 4) {
                        const pTop = toScreenPt(compBox.cx, compBox.cy, topZ);
                        const pBot = toScreenPt(compBox.cx, compBox.cy, botZ);
                        ctx.save();
                        ctx.strokeStyle = compBox.side === 'bottom' ? '#FBBF24' : '#22D3EE';
                        ctx.lineWidth = 2.5;
                        ctx.setLineDash([4, 3]);
                        ctx.beginPath();
                        ctx.moveTo(pBot.x, pBot.y);
                        ctx.lineTo(pTop.x, pTop.y);
                        ctx.stroke();
                        ctx.restore();
                    }

                    // 2. Highlight exact soldering pads + true footprint symbol boundary/circle/outlines
                    const isBottom = compBox.side === 'bottom';
                    const mainColor = isBottom ? '#FBBF24' : '#22D3EE';
                    ctx.save();
                    applyBoardTransform(zOff);
                    ctx.translate(w / 2 - vp.cx * vp.scale, h / 2 - vp.cy * vp.scale);
                    ctx.scale(vp.scale, vp.scale);
                    drawHighlightedComponentGeometry(ctx, compBox, vp.scale);
                    ctx.restore();

                    // 3. Callout pill above the component
                    const labelText = compBox.value
                        ? `${compBox.reference} · ${compBox.value} (${isBottom ? 'Bottom' : 'Top'})`
                        : `${compBox.reference} (${isBottom ? 'Bottom' : 'Top'})`;
                    ctx.save();
                    ctx.font = '600 11px ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace';
                    const textMetrics = ctx.measureText(labelText);
                    const pillW = textMetrics.width + 16;
                    const pillH = 22;
                    const pillX = Math.max(8, Math.min(w - pillW - 8, sx - pillW * 0.5));
                    const pillY = ry - pillH - 8 > 48 ? ry - pillH - 8 : ry + boxH + 8;

                    ctx.fillStyle = 'rgba(15, 23, 42, 0.92)';
                    ctx.strokeStyle = mainColor;
                    ctx.lineWidth = 1.25;
                    ctx.beginPath();
                    ctx.roundRect(pillX, pillY, pillW, pillH, 6);
                    ctx.fill();
                    ctx.stroke();

                    ctx.fillStyle = '#F8FAFC';
                    ctx.textBaseline = 'middle';
                    ctx.fillText(labelText, pillX + 8, pillY + pillH * 0.5);
                    ctx.restore();
                }
            }

            if (!isStack3d && !bareBoardViewRef.current) {
                const boardCx = vb.minX + vb.width * 0.5;
                const boardCy = vb.minY + vb.height * 0.5;
                const boxes =
                    showPadLabelsRef.current || (showRatsnestRef.current && selectedNetRef.current)
                        ? Array.from(resolvedCompBoxesRef.current.values())
                        : [];
                if (showPadLabelsRef.current && boxes.length > 0) {
                    drawPadPinAndNetLabels(
                        ctx,
                        boxes,
                        padNetLookupRef.current,
                        boardCx,
                        boardCy,
                        flippedRef.current,
                        rotationDegRef.current,
                        vp,
                        w,
                        h
                    );
                }
                if (showRatsnestRef.current && selectedNetRef.current && boxes.length > 0) {
                    drawSelectedNetRatsnest(
                        ctx,
                        selectedNetRef.current,
                        netlistRef.current,
                        boxes,
                        boardCx,
                        boardCy,
                        flippedRef.current,
                        rotationDegRef.current,
                        vp,
                        w,
                        h
                    );
                }
                if (measureModeRef.current || (measureStartRef.current && measureEndRef.current)) {
                    drawMeasureRulerOverlay(
                        ctx,
                        measureStartRef.current,
                        measureEndRef.current,
                        measureModeRef.current ? hoverSnapRef.current : null,
                        boardToSvgRef.current,
                        displayUnitRef.current,
                        boardCx,
                        boardCy,
                        flippedRef.current,
                        rotationDegRef.current,
                        vp,
                        w,
                        h
                    );
                }
            }
        },
        []
    );

    const viewport = useCanvasViewport({
        isActive,
        isLocked: isSnipLocked || pcb2dStack3d || pcb2dLayerMode === 'separate' || isLayerMenuOpen,
        minZoomRatio: 0.2,
        maxZoomRatio: 36,
        defaultFitRatio: 0.78,
        onDraw: handleDraw,
        onSettled: (w, h, vp, dpr) => {
            const zoomPct = Math.max(1, Math.round((vp.scale / Math.max(vp.fittedScale, 1e-6)) * 100));
            updateViewportMeta({
                pcb2dZoomPct: zoomPct,
                pcb2dCenterX: Math.round(vp.cx * 100) / 100,
                pcb2dCenterY: Math.round(vp.cy * 100) / 100,
            });

            if (stack3dRef.current || bareBoardViewRef.current) {
                if (bareBoardViewRef.current && crispRef.current) {
                    crispRef.current = null;
                    viewport.scheduleDraw(false);
                }
                return;
            }

            const vb = boardViewBoxRef.current;
            const composite = compositeCanvasRef.current;
            const visible = visibleLayerEntriesRef.current;
            if (!vb || !composite || visible.length === 0) return;

            const neededPxPerUnit = vp.scale * dpr;
            const basePxPerUnit = composite.width / vb.width;

            if (neededPxPerUnit <= basePxPerUnit * 1.25) {
                if (crispRef.current) {
                    crispRef.current = null;
                    viewport.scheduleDraw(false);
                }
                return;
            }

            const rotSwap = rotationDegRef.current === 90 || rotationDegRef.current === 270;
            const halfW = (rotSwap ? h : w) / (2 * vp.scale);
            const halfH = (rotSwap ? w : h) / (2 * vp.scale);
            const marginX = halfW * 0.15;
            const marginY = halfH * 0.15;
            const boardCenterX = vb.minX + vb.width * 0.5;
            const boardCenterY = vb.minY + vb.height * 0.5;
            const rawCenter = inverseTransformBoardPoint(
                vp.cx,
                vp.cy,
                boardCenterX,
                boardCenterY,
                flippedRef.current,
                rotationDegRef.current
            );
            const minX = Math.max(vb.minX, rawCenter.x - halfW - marginX);
            const minY = Math.max(vb.minY, rawCenter.y - halfH - marginY);
            const maxX = Math.min(vb.minX + vb.width, rawCenter.x + halfW + marginX);
            const maxY = Math.min(vb.minY + vb.height, rawCenter.y + halfH + marginY);
            const cropW = maxX - minX;
            const cropH = maxY - minY;
            if (cropW <= 0 || cropH <= 0) return;

            const targetW = Math.min(4096, Math.max(64, Math.round(cropW * vp.scale * dpr)));
            const targetH = Math.min(4096, Math.max(64, Math.round(cropH * vp.scale * dpr)));
            const gen = ++crispGenRef.current;

            Promise.allSettled(
                visible.map(([, asset]) =>
                    decodeSvgToCanvas(asset.svgText, asset.viewBox, targetW, targetH, {
                        x: minX,
                        y: minY,
                        w: cropW,
                        h: cropH,
                    })
                )
            )
                .then((results) => {
                    if (gen !== crispGenRef.current) return;
                    const canvases: HTMLCanvasElement[] = [];
                    for (const r of results) {
                        if (r.status === 'fulfilled') canvases.push(r.value);
                    }
                    if (canvases.length === 0) return;
                    const merged = document.createElement('canvas');
                    merged.width = targetW;
                    merged.height = targetH;
                    const mctx = merged.getContext('2d', { alpha: true });
                    if (mctx && targetW > 0 && targetH > 0) {
                        mctx.clearRect(0, 0, targetW, targetH);
                        mctx.globalCompositeOperation = 'lighter';
                        for (const layerCanvas of canvases) {
                            if (layerCanvas && layerCanvas.width > 0 && layerCanvas.height > 0) {
                                mctx.drawImage(layerCanvas, 0, 0, targetW, targetH);
                            }
                        }
                    }
                    crispRef.current = { canvas: merged, x: minX, y: minY, w: cropW, h: cropH };
                    viewport.scheduleDraw(false);
                })
                .catch(() => {});
        },
    });

    const {
        containerRef,
        canvasRef,
        zoomLabelRef,
        vpRef,
        dragging,
        fitToContent,
        animateTo,
        zoomBy,
        scheduleDraw,
        flushDraw,
        handlers,
    } = viewport;

    const isAutoLayoutRunning = Boolean(autoLayoutProgress);
    const popupStyle = useMemo<React.CSSProperties>(() => ({
        position: 'absolute',
        top: isAutoLayoutRunning ? '54px' : '12px',
        right: '12px',
        zIndex: 20,
    }), [isAutoLayoutRunning]);

    useEffect(() => {
        const onPrepareCapture = (ev: Event) => {
            const detail = (ev as CustomEvent)?.detail;
            const captureForThisTab =
                detail?.tab === 'pcb_2d' || (!detail?.tab && isActive);
            if (!isActive && !captureForThisTab) return;
            const vb = boardViewBoxRef.current;
            const c = containerRef.current;
            if (vb && c && c.clientWidth > 0 && c.clientHeight > 0 && vpRef.current.fittedScale === 1) {
                fitToContent(vb, false);
            }
            flushDraw();
        };
        window.addEventListener('ecad-prepare-capture', onPrepareCapture);
        return () => window.removeEventListener('ecad-prepare-capture', onPrepareCapture);
    }, [isActive, flushDraw, containerRef, vpRef, fitToContent]);

    useEffect(() => {
        const getTelemetry = (): EcadCameraTelemetry => {
            const vp = vpRef.current;
            return {
                tab: 'pcb_2d',
                cx: Math.round(vp.cx * 100) / 100,
                cy: Math.round(vp.cy * 100) / 100,
                zoom_pct: Math.round((vp.scale / Math.max(vp.fittedScale, 1e-6)) * 100),
                flipped: flippedRef.current,
                rotation_deg: rotationDegRef.current,
                focused_ref: selectedRefRef.current,
            };
        };

        registerEcadViewerController('pcb_2d', {
            isReady: (requiredLayers?: string[]) => {
                if (!boardViewBoxRef.current || (!compositeCanvasRef.current && !stack3dViewerRef.current)) {
                    return false;
                }
                if (requiredLayers && requiredLayers.length > 0) {
                    return requiredLayers.every((l) => layerAssetsRef.current.has(l));
                }
                return true;
            },
            getTelemetry,
            flushRender: () => {
                if (compareViewOpenRef.current && compareControlRef.current) {
                    compareControlRef.current.flushPaint();
                } else {
                    flushDraw();
                }
            },
            applyCamera: async (cmd: EcadCameraCommand) => {
                const vb = boardViewBoxRef.current;
                const c = containerRef.current;
                if (!vb) return getTelemetry();

                if (cmd.compare_mode === 'off' && compareViewOpenRef.current) {
                    setCompareViewOpen(false);
                    setPcb2dLayerMode('all');
                    await new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));
                }

                if (cmd.compare_mode === 'pcb_layers') {
                    const leftReq = cmd.left_layer || undefined;
                    const rightReq = cmd.right_layer || undefined;
                    setPcb2dStack3d(false);
                    setPcb2dBareBoardView(false);
                    setPcb2dLayerMode('separate');
                    setCompareInitialPair({ left: leftReq || 'F.Cu', right: rightReq || 'B.Cu' });
                    setCompareViewOpen(true);

                    const deadline = performance.now() + 3000;
                    while (performance.now() < deadline && !compareControlRef.current) {
                        await new Promise((r) => setTimeout(r, 30));
                    }
                    const cmp = compareControlRef.current;
                    if (cmp) {
                        const [activeL, activeR] = cmp.setLayers(leftReq, rightReq);
                        await new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));
                        const b2s = boardToSvgRef.current;
                        const mmToSvg = b2s ? Math.max(Math.abs(b2s.scale), 1e-4) : 1;
                        const surr = Math.max(0.45, Math.min(4, Number(cmd.surroundings) || 1));
                        const zoomMult = Math.max(0.25, Math.min(8, Number(cmd.zoom) || 1));
                        const refKeyCmp = cmd.ref?.trim().toUpperCase();
                        let framedPosMm: [number, number] | null = null;

                        if (refKeyCmp) {
                            const compBox = resolvedCompBoxesRef.current.get(refKeyCmp);
                            if (compBox) {
                                const compWmm = compBox.width / mmToSvg;
                                const compHmm = compBox.height / mmToSvg;
                                const padMm = (typeof cmd.offset_mm === 'number' && cmd.offset_mm > 0 ? cmd.offset_mm : Math.max(3.5, 0.55 * Math.max(compWmm, compHmm))) * surr;
                                cmp.focusSvgBox(compBox.cx, compBox.cy, compBox.width + 2 * padMm * mmToSvg, compBox.height + 2 * padMm * mmToSvg, zoomMult);
                            }
                        } else if (Array.isArray(cmd.position_mm) && cmd.position_mm.length === 2 && b2s) {
                            const [xm, ym] = cmd.position_mm;
                            framedPosMm = [xm, ym];
                            const radiusMm = (typeof cmd.offset_mm === 'number' && cmd.offset_mm > 0 ? cmd.offset_mm : 6) * surr;
                            cmp.focusSvgBox(xm * b2s.scale + b2s.offsetX, ym * b2s.scale + b2s.offsetY, 2 * radiusMm * mmToSvg, 2 * radiusMm * mmToSvg, zoomMult);
                        } else if (cmd.fit) {
                            cmp.fit();
                        }

                        if (Array.isArray(cmd.pan_mm) && cmd.pan_mm.length === 2 && b2s) {
                            cmp.panSvg(cmd.pan_mm[0] * b2s.scale, cmd.pan_mm[1] * b2s.scale);
                        }
                        cmp.flushPaint();
                        await new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));
                        cmp.flushPaint();
                        const st = cmp.getState();
                        return {
                            ...getTelemetry(),
                            compare_mode: 'pcb_layers',
                            left_pane: st.leftLayer || activeL,
                            right_pane: st.rightLayer || activeR,
                            focused_ref: refKeyCmp || selectedRefRef.current,
                            position_mm: framedPosMm,
                            zoom_pct: Math.round((st.vp.scale / Math.max(st.vp.fittedScale, 1e-6)) * 100),
                        };
                    }
                }

                if (typeof cmd.flip === 'boolean') {
                    flippedRef.current = cmd.flip;
                    flipScaleRef.current = cmd.flip ? -1 : 1;
                    flipTargetRef.current = cmd.flip ? -1 : 1;
                    setPcb2dFlipped(cmd.flip);
                }
                if (typeof cmd.rotate_deg === 'number') {
                    const normalizedRot = (((Math.round(cmd.rotate_deg / 90) * 90) % 360) + 360) % 360 as Pcb2dRotationDeg;
                    rotationDegRef.current = normalizedRot;
                    setPcb2dRotationDeg(normalizedRot);
                }
                const spotlightVal = typeof cmd.spotlight === 'boolean' ? cmd.spotlight : cmd.dim_others;
                if (typeof spotlightVal === 'boolean') {
                    dimOthersRef.current = spotlightVal;
                    setDimOthers(spotlightVal);
                }

                if (cmd.fit) {
                    fitToContent(vb, cmd.animate !== false);
                    if (cmd.animate === false) flushDraw();
                    return getTelemetry();
                }
                if (Array.isArray(cmd.bounds_mm) && cmd.bounds_mm.length === 4) {
                    const [bx1, by1, bx2, by2] = cmd.bounds_mm;
                    const cw = Math.max(c?.clientWidth || 896, 64);
                    const ch = Math.max(c?.clientHeight || 640, 64);
                    const boxW = Math.max(Math.abs(bx2 - bx1), vb.width * 0.06);
                    const boxH = Math.max(Math.abs(by2 - by1), vb.height * 0.06);
                    const pad = 1.12;
                    const targetScale = Math.max(
                        vpRef.current.fittedScale * 0.9,
                        Math.min(cw / (boxW * pad), ch / (boxH * pad))
                    );
                    const boardCenterX = vb.minX + vb.width * 0.5;
                    const boardCenterY = vb.minY + vb.height * 0.5;
                    const worldPt = transformBoardPoint(
                        (bx1 + bx2) * 0.5,
                        (by1 + by2) * 0.5,
                        boardCenterX,
                        boardCenterY,
                        flippedRef.current,
                        rotationDegRef.current
                    );
                    const dur = cmd.animate === false ? 0 : 240;
                    animateTo(worldPt.x, worldPt.y, targetScale, dur);
                    if (dur > 0) await new Promise((r) => setTimeout(r, dur + 24));
                    flushDraw();
                    return getTelemetry();
                }

                const refKey = cmd.ref?.trim().toUpperCase();
                if (refKey) {
                    const compBox = resolvedCompBoxesRef.current.get(refKey);
                    if (compBox) {
                        const boardCenterX = vb.minX + vb.width * 0.5;
                        const boardCenterY = vb.minY + vb.height * 0.5;
                        const worldPt = transformBoardPoint(
                            compBox.cx,
                            compBox.cy,
                            boardCenterX,
                            boardCenterY,
                            flippedRef.current,
                            rotationDegRef.current
                        );
                        const cw = Math.max(c?.clientWidth || 800, 64);
                        const ch = Math.max(c?.clientHeight || 600, 64);
                        const zoomMult = Math.max(0.25, Math.min(8, Number(cmd.zoom) || 1));
                        const surr = Math.max(0.45, Math.min(4, Number(cmd.surroundings) || 1));
                        const boxW = Math.max(compBox.width, vb.width * 0.05);
                        const boxH = Math.max(compBox.height, vb.height * 0.05);
                        const padMult = 3.6 * surr;
                        const tightScale = Math.min(cw / (boxW * padMult), ch / (boxH * padMult)) * zoomMult;
                        const targetScale = Math.max(vpRef.current.fittedScale * 1.5, tightScale);
                        const dur = cmd.animate === false ? 0 : 240;
                        animateTo(worldPt.x, worldPt.y, targetScale, dur);
                        if (dur > 0) await new Promise((r) => setTimeout(r, dur + 24));
                        flushDraw();
                        return getTelemetry();
                    }
                }

                if (!refKey && Array.isArray(cmd.position_mm) && cmd.position_mm.length === 2) {
                    const b2s = boardToSvgRef.current;
                    if (b2s) {
                        const sx = cmd.position_mm[0] * b2s.scale + b2s.offsetX;
                        const sy = cmd.position_mm[1] * b2s.scale + b2s.offsetY;
                        const mmToSvg = Math.max(Math.abs(b2s.scale), 1e-4);
                        const radiusMm = Math.max(2, Number(cmd.offset_mm) || 6) * Math.max(0.45, Math.min(4, Number(cmd.surroundings) || 1));
                        const span = Math.max(2 * radiusMm * mmToSvg, vb.width * 0.05);
                        const cw = Math.max(c?.clientWidth || 800, 64);
                        const ch = Math.max(c?.clientHeight || 600, 64);
                        const zoomMult = Math.max(0.25, Math.min(8, Number(cmd.zoom) || 1));
                        const targetScale = Math.max(vpRef.current.fittedScale * 1.2, Math.min(cw / span, ch / span) * zoomMult);
                        const boardCenterX = vb.minX + vb.width * 0.5;
                        const boardCenterY = vb.minY + vb.height * 0.5;
                        const worldPt = transformBoardPoint(sx, sy, boardCenterX, boardCenterY, flippedRef.current, rotationDegRef.current);
                        const dur = cmd.animate === false ? 0 : 220;
                        animateTo(worldPt.x, worldPt.y, targetScale, dur);
                        if (dur > 0) await new Promise((r) => setTimeout(r, dur + 24));
                        flushDraw();
                        return { ...getTelemetry(), position_mm: cmd.position_mm };
                    }
                }

                if (Array.isArray(cmd.pan_mm) && cmd.pan_mm.length === 2) {
                    const b2s = boardToSvgRef.current;
                    if (b2s) {
                        const dxSvg = cmd.pan_mm[0] * b2s.scale;
                        const dySvg = cmd.pan_mm[1] * b2s.scale;
                        animateTo(vpRef.current.cx + dxSvg, vpRef.current.cy + dySvg, vpRef.current.scale, cmd.animate === false ? 0 : 180);
                        flushDraw();
                    }
                }

                if (typeof cmd.zoom === 'number' && cmd.zoom > 0) {
                    zoomBy(cmd.zoom);
                    if (cmd.animate === false) flushDraw();
                }

                return getTelemetry();
            },
        });
        return () => registerEcadViewerController('pcb_2d', null);
    }, [animateTo, containerRef, fitToContent, flushDraw, setPcb2dFlipped, setPcb2dRotationDeg, vpRef, zoomBy]);

    const rebuildResolvedComponentMap = useCallback(() => {
        const vb = boardViewBoxRef.current;
        const resolved = new Map<string, ResolvedPcbComponentBox>();
        const fps: PcbFootprintMeta[] = project?.pcb_footprints || [];
        const netComps = netlist?.components || [];
        const netValueMap = new Map<string, string>();
        for (const nc of netComps) {
            netValueMap.set(nc.reference.toUpperCase(), nc.value);
        }

        if (fps.length === 0 && vb) {
            const svgEdge = extractSvgEdgeCutsBounds(layerAssetsRef.current.get('Edge.Cuts')?.svgText, vb);
            boardOutlineSvgBoxRef.current =
                svgEdge && svgEdge.maxX > svgEdge.minX && svgEdge.maxY > svgEdge.minY
                    ? {
                          minX: svgEdge.minX,
                          minY: svgEdge.minY,
                          width: svgEdge.maxX - svgEdge.minX,
                          height: svgEdge.maxY - svgEdge.minY,
                      }
                    : null;
        }
        if (fps.length > 0 && vb) {
            const sampleSvg =
                visibleLayerEntriesRef.current[0]?.[1]?.svgText ||
                layerAssetsRef.current.values().next().value?.svgText;
            const edgeCutsSvg = layerAssetsRef.current.get('Edge.Cuts')?.svgText;
            const tr = computeBoardToSvgTransform(
                fps,
                vb,
                project?.pcb_board_bounds,
                sampleSvg,
                refLabelsRef.current,
                edgeCutsSvg
            );

            boardToSvgRef.current = tr;
            const svgEdge = extractSvgEdgeCutsBounds(edgeCutsSvg, vb);
            if (svgEdge && svgEdge.maxX > svgEdge.minX && svgEdge.maxY > svgEdge.minY) {
                boardOutlineSvgBoxRef.current = {
                    minX: svgEdge.minX,
                    minY: svgEdge.minY,
                    width: svgEdge.maxX - svgEdge.minX,
                    height: svgEdge.maxY - svgEdge.minY,
                };
            } else if (project?.pcb_board_bounds && project.pcb_board_bounds.max_x > project.pcb_board_bounds.min_x && project.pcb_board_bounds.max_y > project.pcb_board_bounds.min_y) {
                const bb = project.pcb_board_bounds;
                boardOutlineSvgBoxRef.current = {
                    minX: bb.min_x * tr.scale + tr.offsetX,
                    minY: bb.min_y * tr.scale + tr.offsetY,
                    width: (bb.max_x - bb.min_x) * tr.scale,
                    height: (bb.max_y - bb.min_y) * tr.scale,
                };
            } else {
                boardOutlineSvgBoxRef.current = null;
            }
            for (const fp of fps) {
                const key = fp.reference.toUpperCase();
                resolved.set(key, resolvePcbComponentBox(fp, netValueMap.get(key) || '', vb, tr));
            }
        }

        for (const [key, labels] of refLabelsRef.current.entries()) {
            if (resolved.has(key) || labels.length === 0) continue;
            const first = labels[0]!;
            const approxW = Math.max(first.fontSize * Math.max(key.length, 2) * 1.6, (vb?.width || 100) * 0.03);
            const approxH = Math.max(first.fontSize * 2.4, (vb?.height || 100) * 0.03);
            resolved.set(key, {
                reference: key,
                value: netValueMap.get(key) || '',
                side: first.side,
                cx: first.x,
                cy: first.y,
                width: approxW,
                height: approxH,
                pads: [],
                outlines: [],
            });
        }

        resolvedCompBoxesRef.current = resolved;
        setAssetsReadyToken((v) => v + 1);
    }, [project, netlist]);

    const rebuildComposite = useCallback(
        (fitIfFirst = false) => {
            const assets = layerAssetsRef.current;
            const vis = layerVisibilityRef.current;
            const enabledNames = sortLayersForComposite(
                Array.from(assets.keys()).filter((name) => vis[name] !== false),
                sideModeRef.current
            );
            const enabledPairs: Array<[string, SvgCanvasAsset]> = [];
            for (const name of enabledNames) {
                const a = assets.get(name);
                if (a && a.baseCanvas && a.baseCanvas.width > 0 && a.baseCanvas.height > 0 && a.baseWidth > 0 && a.baseHeight > 0) {
                    enabledPairs.push([name, a]);
                }
            }

            setStackLayerEntries(
                enabledPairs.map(([name, asset]) => ({
                    name,
                    asset,
                    color: STACK_LAYER_COLORS[name] ?? '#64748B',
                }))
            );

            if (bareBoardViewRef.current) {
                const bareResult = buildBarePcbCompositeCanvas(
                    assets,
                    sideModeRef.current,
                    flippedRef.current
                );
                if (bareResult) {
                    visibleLayerEntriesRef.current = bareResult.pairs;
                    crispRef.current = null;
                    crispGenRef.current++;
                    const prevVb = boardViewBoxRef.current;
                    boardViewBoxRef.current = bareResult.viewBox;
                    setBoardViewBoxState(bareResult.viewBox);
                    compositeCanvasRef.current = bareResult.canvas;
                    setHasVisibleContent(true);
                    rebuildResolvedComponentMap();
                    const bareSizeChanged =
                        !prevVb ||
                        Math.abs(prevVb.width - bareResult.viewBox.width) > 0.5 ||
                        Math.abs(prevVb.height - bareResult.viewBox.height) > 0.5 ||
                        Math.abs(prevVb.minX - bareResult.viewBox.minX) > 0.5 ||
                        Math.abs(prevVb.minY - bareResult.viewBox.minY) > 0.5;
                    if (fitIfFirst && bareSizeChanged) {
                        fitToContent(bareResult.viewBox, false);
                    } else {
                        scheduleDraw(true);
                    }
                    return;
                }
            }

            let pairs = enabledPairs;
            if (layerModeRef.current === 'shift' && enabledPairs.length > 0) {
                const safeIdx =
                    ((shiftIndexRef.current % enabledPairs.length) + enabledPairs.length) %
                    enabledPairs.length;
                pairs = [enabledPairs[safeIdx]!];
            }

            visibleLayerEntriesRef.current = pairs;
            crispRef.current = null;
            crispGenRef.current++;

            if (pairs.length === 0) {
                compositeCanvasRef.current = null;
                setBoardViewBoxState(null);
                setHasVisibleContent(false);
                scheduleDraw(false);
                return;
            }

            const first = pairs[0][1];
            const prevVb = boardViewBoxRef.current;
            boardViewBoxRef.current = first.viewBox;
            setBoardViewBoxState(first.viewBox);

            const off = document.createElement('canvas');
            off.width = Math.max(1, first.baseWidth);
            off.height = Math.max(1, first.baseHeight);
            const octx = off.getContext('2d', { alpha: true });
            if (octx) {
                octx.clearRect(0, 0, off.width, off.height);
                octx.globalCompositeOperation = 'lighter';
                octx.imageSmoothingEnabled = true;
                octx.imageSmoothingQuality = 'high';
                for (const [, asset] of pairs) {
                    if (asset.baseCanvas && asset.baseCanvas.width > 0 && asset.baseCanvas.height > 0) {
                        octx.drawImage(asset.baseCanvas, 0, 0, off.width, off.height);
                    }
                }
            }
            compositeCanvasRef.current = off;
            setHasVisibleContent(true);
            rebuildResolvedComponentMap();

            const boardSizeChanged =
                !prevVb ||
                Math.abs(prevVb.width - first.viewBox.width) > 0.5 ||
                Math.abs(prevVb.height - first.viewBox.height) > 0.5 ||
                Math.abs(prevVb.minX - first.viewBox.minX) > 0.5 ||
                Math.abs(prevVb.minY - first.viewBox.minY) > 0.5;
            if (fitIfFirst && boardSizeChanged) {
                fitToContent(first.viewBox, false);
            } else {
                scheduleDraw(true);
            }
        },
        [fitToContent, rebuildResolvedComponentMap, scheduleDraw]
    );

    // Drive smooth parallel 2D PCB placement & trace routing choreography loop
    useEffect(() => {
        const hasPlacement = Boolean(pcbPlacement && pcbPlacement.active);
        const hasRouting = Boolean(pcbRouting && pcbRouting.active);
        if ((!hasPlacement && !hasRouting) || !isActive || isSnipLocked) return;

        const vb = boardViewBoxRef.current;
        const userCancelled = Boolean(pcbPlacement?.userCameraCancelled || pcbRouting?.userCameraCancelled);
        if (vb && !userCancelled && !pcb2dStack3d && useEcadChoreographyStore.getState().autoFollowCamera) {
            fitToContent(vb, true);
        }

        const cancelCam = () => useEcadChoreographyStore.getState().cancelCameraFollow('pcb');
        const cont = containerRef.current;
        cont?.addEventListener('wheel', cancelCam, { passive: true });
        let raf = 0;
        const step = () => {
            if (isSnipLocked) return;
            const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
            const pl = pcbPlacementRef.current;
            const rt = pcbRoutingRef.current;
            let keepGoing = false;
            if (pl && pl.active) {
                if (now >= pl.startedAtMs + pl.durationMs) {
                    useEcadChoreographyStore.getState().completeTimeline('placement', pl.id);
                } else {
                    keepGoing = true;
                }
            }
            if (rt && rt.active) {
                if (now >= rt.startedAtMs + rt.durationMs) {
                    useEcadChoreographyStore.getState().completeTimeline('routing', rt.id);
                } else {
                    keepGoing = true;
                }
            }
            scheduleDraw(true);
            if (keepGoing) {
                raf = requestAnimationFrame(step);
            }
        };
        raf = requestAnimationFrame(step);
        return () => {
            if (raf) cancelAnimationFrame(raf);
            cont?.removeEventListener('wheel', cancelCam);
        };
    }, [pcbPlacement?.id, pcbPlacement?.active, pcbRouting?.id, pcbRouting?.active, isActive, isSnipLocked, pcb2dStack3d, containerRef, fitToContent, scheduleDraw]);

    // Smooth horizontal board flip animation (+1 top <-> -1 bottom)
    useEffect(() => {
        const target = pcb2dFlipped ? -1 : 1;
        if (flipTargetRef.current === target) return;
        flipTargetRef.current = target;
        if (flipAnimRafRef.current) {
            cancelAnimationFrame(flipAnimRafRef.current);
            flipAnimRafRef.current = 0;
        }
        const start = flipScaleRef.current;
        const startTime = typeof performance !== 'undefined' ? performance.now() : Date.now();
        const duration = 260;

        const step = () => {
            const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
            const rawT = Math.min(1, Math.max(0, (now - startTime) / duration));
            const ease = rawT < 0.5 ? 4 * rawT * rawT * rawT : 1 - Math.pow(-2 * rawT + 2, 3) / 2;
            flipScaleRef.current = start + (target - start) * ease;
            scheduleDraw(false);
            if (rawT < 1) {
                flipAnimRafRef.current = requestAnimationFrame(step);
            } else {
                flipScaleRef.current = target;
                flipAnimRafRef.current = 0;
                scheduleDraw(false);
            }
        };
        flipAnimRafRef.current = requestAnimationFrame(step);
        return () => {
            if (flipAnimRafRef.current) {
                cancelAnimationFrame(flipAnimRafRef.current);
                flipAnimRafRef.current = 0;
            }
        };
    }, [pcb2dFlipped, scheduleDraw]);

    // When shifting layout to PCB view without a selected component, use fit zoom so the full board is clearly visible
    useEffect(() => {
        const wasActive = prevIsActiveRef.current;
        prevIsActiveRef.current = isActive;
        if (!wasActive && isActive && boardViewBoxRef.current && !pcb2dStack3d && !selectedRefRef.current) {
            requestAnimationFrame(() => {
                if (boardViewBoxRef.current && !selectedRefRef.current) {
                    fitToContent(boardViewBoxRef.current, false);
                }
            });
        }
    }, [isActive, fitToContent, pcb2dStack3d]);

    // Smoothly focus, flip between Top & Bottom, and select the component's copper pad layer when a component is selected
    useEffect(() => {
        selectedRefRef.current = selectedRef;
        if (!selectedRef) {
            scheduleDraw(false);
            return;
        }

        const upper = selectedRef.toUpperCase();
        const compBox = resolvedCompBoxesRef.current.get(upper);
        const vb = boardViewBoxRef.current;
        if (!compBox || !vb) {
            scheduleDraw(false);
            return;
        }

        const targetSideMode: Pcb2dSideMode = compBox.side === 'bottom' ? 'bottom' : 'top';
        const targetFlipped = targetSideMode === 'bottom';
        if (sideModeRef.current !== targetSideMode || flippedRef.current !== targetFlipped) {
            sideModeRef.current = targetSideMode;
            flippedRef.current = targetFlipped;
            setPcb2dSideMode(targetSideMode);
        }

        // Ensure Shift / Separate active layer index points to the copper layer containing this component's pads & traces
        const availableLayerNames = Array.from(layerAssetsRef.current.keys());
        const padLayers = resolveComponentPadLayers(compBox.side, availableLayerNames);
        const curVis = useEcadStore.getState().layerVisibility;
        const enabledOrdered = sortLayersForComposite(
            availableLayerNames.filter((name) => curVis[name] !== false),
            targetSideMode
        );
        const copperIdx = enabledOrdered.findIndex(
            (name) => name.toLowerCase() === padLayers.primaryCopperLayer.toLowerCase()
        );
        if (copperIdx >= 0 && shiftIndexRef.current !== copperIdx) {
            shiftIndexRef.current = copperIdx;
            setPcb2dShiftIndex(copperIdx);
        }

        // If viewer is currently inactive (e.g. user selected in 3D), prepare state so switching to PCB focuses cleanly
        if (!isActive) {
            scheduleDraw(false);
            return;
        }

        const boardCenterX = vb.minX + vb.width * 0.5;
        const boardCenterY = vb.minY + vb.height * 0.5;
        const worldPt = transformBoardPoint(
            compBox.cx,
            compBox.cy,
            boardCenterX,
            boardCenterY,
            targetFlipped,
            rotationDegRef.current
        );

        const fitted = vpRef.current.fittedScale;
        // Glide smoothly to the component and its soldering pads at a clear, comfortable zoom level
        const targetScale = Math.min(fitted * 3.0, Math.max(vpRef.current.scale, fitted * 2.1));
        animateTo(worldPt.x, worldPt.y, targetScale, 360);
    }, [selectedRef, assetsReadyToken, pcb2dStack3d, animateTo, scheduleDraw, setPcb2dSideMode, setPcb2dShiftIndex, vpRef, isActive, fitToContent]);

    useEffect(() => {
        const knownLayers = (project?.pcb_layers || []).map((l) => l.canonical_name);
        const named = normalizeNamedLayerMap(
            pcb2dResult?.named_layers,
            pcb2dResult?.artifact_paths,
            knownLayers
        );
        const entries = Object.entries(named);
        const expectedProjectScope = project?.pcb_path
            ? `${project.project_root || ''}::${project.pcb_path}`
            : (project?.project_root || null);
        GLOBAL_PCB2D_ASSET_CACHE.syncProjectRoot(expectedProjectScope);

        if (entries.length === 0) {
            layerAssetsRef.current.clear();
            refLabelsRef.current.clear();
            resolvedCompBoxesRef.current.clear();
            visibleLayerEntriesRef.current = [];
            boardToSvgRef.current = null;
            boardOutlineSvgBoxRef.current = null;
            crispRef.current = null;
            crispGenRef.current++;
            boardViewBoxRef.current = null;
            compositeCanvasRef.current = null;
            setStackLayerEntries([]);
            setBoardViewBoxState(null);
            setHasVisibleContent(false);
            setIsLoadingLayers(false);
            setLoadError(null);
            scheduleDraw(false);
            return;
        }
        let cancelled = false;
        setLoadError(null);
        const hadBoardBefore = Boolean(boardViewBoxRef.current);
        const vis = layerVisibilityRef.current;

        const priorityFirstBatch = new Set([
            'Edge.Cuts',
            'F.Cu',
            'B.Cu',
            'F.SilkS',
            'F.Silkscreen',
            'B.SilkS',
            'B.Silkscreen',
            'F.Mask',
            'B.Mask',
        ]);
        const visibleEntries = entries.filter(
            ([layerName]) => vis[layerName] !== false || priorityFirstBatch.has(layerName)
        );
        const hiddenEntries = entries.filter(
            ([layerName]) => vis[layerName] === false && !priorityFirstBatch.has(layerName)
        );
        const orderedBatches = [
            visibleEntries.length > 0 ? visibleEntries : entries,
            visibleEntries.length > 0 ? hiddenEntries : [],
        ];

        // Content-addressed key via Rust revision_hash (never volatile Date.now() lastRevision)
        const revKey = pcb2dResult?.revision_hash || '0';
        const hasUncached = orderedBatches[0].some(
            ([, filePath]) => !GLOBAL_PCB2D_ASSET_CACHE.has(`${filePath}::${revKey}`)
        );
        // Double-buffered zero-blink swap: keep current board visible while decoding updated layers
        if (hasUncached && !hadBoardBefore) {
            setIsLoadingLayers(true);
        }

        const nextMap = new Map<string, SvgCanvasAsset>();
        const nextRefs = new Map<string, Array<RefLabelBox & { side: 'top' | 'bottom' }>>();

        const mergeRefMap = (layerName: string, svgText: string) => {
            const side: 'top' | 'bottom' = layerName.startsWith('B.') ? 'bottom' : 'top';
            const parsed = extractSchematicRefLabels(svgText);
            for (const [ref, boxes] of parsed) {
                const tagged = boxes.map((b) => ({ ...b, side }));
                const prev = nextRefs.get(ref);
                if (prev) prev.push(...tagged);
                else nextRefs.set(ref, tagged);
            }
        };

        const loadBatch = async (batch: Array<[string, string]>): Promise<number> => {
            if (batch.length === 0) return 0;
            const uncached: Array<[string, string]> = [];
            for (const pair of batch) {
                const cacheKey = `${pair[1]}::${revKey}`;
                const cached = fetchedAssetsCacheRef.current.get(cacheKey);
                if (cached) {
                    nextMap.set(pair[0], cached);
                    if (/Fab|Silk/i.test(pair[0])) mergeRefMap(pair[0], cached.svgText);
                } else {
                    uncached.push(pair);
                }
            }

            if (uncached.length === 0) return batch.length;

            const texts = await readSvgTexts(uncached.map(([, filePath]) => filePath));
            if (cancelled) return 0;

            const results = await Promise.allSettled(
                uncached.map(async ([layerName, filePath], idx) => {
                    const txt = texts[idx];
                    if (!txt) return null;
                    const asset = await loadSvgCanvasAsset(txt, 2560);
                    if (cancelled || GLOBAL_PCB2D_ASSET_CACHE.projectRoot !== expectedProjectScope) {
                        disposeSvgCanvasAsset(asset);
                        return null;
                    }
                    fetchedAssetsCacheRef.current.set(`${filePath}::${revKey}`, asset);
                    return [layerName, asset, txt] as const;
                })
            );

            let count = 0;
            for (const r of results) {
                if (r.status === 'fulfilled' && r.value) {
                    const [layerName, asset, txt] = r.value;
                    nextMap.set(layerName, asset);
                    if (/Fab|Silk/i.test(layerName)) mergeRefMap(layerName, txt);
                    count++;
                }
            }
            return count;
        };

        void (async () => {
            try {
                await loadBatch(orderedBatches[0]);
                if (cancelled) return;
                // Bounded LRU auto-evicts and disposes GPU ImageBitmaps cleanly
                layerAssetsRef.current = new Map(nextMap);
                refLabelsRef.current = new Map(nextRefs);

                if (nextMap.size === 0 && orderedBatches[0].length > 0) {
                    setIsLoadingLayers(false);
                    setLoadError('Failed to decode PCB layers');
                    setHasVisibleContent(false);
                    return;
                }
                rebuildComposite(!hadBoardBefore);
                setIsLoadingLayers(false);

                if (orderedBatches[1].length > 0) {
                    await loadBatch(orderedBatches[1]);
                    if (cancelled) return;
                    layerAssetsRef.current = new Map(nextMap);
                    refLabelsRef.current = new Map(nextRefs);
                    rebuildResolvedComponentMap();
                    const curVis = layerVisibilityRef.current;
                    if (orderedBatches[1].some(([name]) => curVis[name] !== false)) {
                        rebuildComposite(false);
                    }
                }
            } catch (e: any) {
                if (!cancelled) {
                    setIsLoadingLayers(false);
                    setLoadError(e?.message || 'Failed loading PCB layers');
                    setHasVisibleContent(false);
                }
            }
        })();

        return () => {
            cancelled = true;
        };
    }, [pcb2dResult, rebuildComposite, rebuildResolvedComponentMap, scheduleDraw]);

    useEffect(() => {
        if (layerAssetsRef.current.size > 0) {
            rebuildComposite(false);
        }
    }, [layerVisibility, pcb2dSideMode, pcb2dLayerMode, pcb2dShiftIndex, pcb2dBareBoardView, pcb2dFlipped, rebuildComposite]);

    useEffect(() => {
        if (!pcb2dStack3d) {
            scheduleDraw(false);
        }
    }, [pcb2dFlipped, pcb2dRotationDeg, pcb2dStack3d, stackSpread, dimOthers, selectedNet, measureMode, showPadLabels, showRatsnest, displayUnit, scheduleDraw]);

    useEffect(() => {
        if (pcb2dStack3d) {
            if (!selectedRefRef.current) {
                stack3dViewerRef.current?.resetCamera();
            }
            return;
        }
        if (boardViewBoxRef.current) {
            crispRef.current = null;
            fitToContent(boardViewBoxRef.current, true);
        }
    }, [fitSignal, fitToContent, pcb2dStack3d]);

    const safeShiftIdx =
        stackLayerEntries.length > 0
            ? ((pcb2dShiftIndex % stackLayerEntries.length) + stackLayerEntries.length) %
              stackLayerEntries.length
            : 0;
    const activeShiftEntry = stackLayerEntries[safeShiftIdx] ?? null;

    const handleStepLayer = useCallback((direction: 1 | -1) => {
        const total = stackLayerEntries.length;
        if (total <= 0) return;

        if (bareBoardViewRef.current) {
            bareBoardViewRef.current = false;
            setPcb2dBareBoardView(false);
        }

        if (pcb2dLayerMode === 'all') {
            if (direction === 1) {
                // All Layers -> First layer (0)
                shiftIndexRef.current = 0;
                layerModeRef.current = 'shift';
                setPcb2dLayerMode('shift', 0);
                setPcb2dShiftIndex(0);
            } else {
                // All Layers -> Last layer (total - 1)
                const lastIdx = total - 1;
                shiftIndexRef.current = lastIdx;
                layerModeRef.current = 'shift';
                setPcb2dLayerMode('shift', lastIdx);
                setPcb2dShiftIndex(lastIdx);
            }
        } else if (pcb2dLayerMode === 'shift') {
            const currentIdx = safeShiftIdx;
            if (direction === 1) {
                if (currentIdx >= total - 1) {
                    // Completed all single layers -> Go back to All Layers!
                    layerModeRef.current = 'all';
                    setPcb2dLayerMode('all');
                } else {
                    const nextIdx = currentIdx + 1;
                    shiftIndexRef.current = nextIdx;
                    setPcb2dLayerMode('shift', nextIdx);
                    setPcb2dShiftIndex(nextIdx);
                }
            } else {
                if (currentIdx <= 0) {
                    // Back past first layer -> Go back to All Layers!
                    layerModeRef.current = 'all';
                    setPcb2dLayerMode('all');
                } else {
                    const prevIdx = currentIdx - 1;
                    shiftIndexRef.current = prevIdx;
                    setPcb2dLayerMode('shift', prevIdx);
                    setPcb2dShiftIndex(prevIdx);
                }
            }
        } else {
            layerModeRef.current = 'all';
            setPcb2dLayerMode('all');
        }

        if (!pcb2dStack3d) {
            rebuildComposite(false);
        }
    }, [stackLayerEntries.length, pcb2dLayerMode, safeShiftIdx, pcb2dStack3d, setPcb2dLayerMode, setPcb2dShiftIndex, rebuildComposite]);

    useEffect(() => {
        if (!isActive) {
            return;
        }
        const onKeyDown = (e: KeyboardEvent) => {
            const target = e.target as HTMLElement | null;
            if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) {
                return;
            }
            if (e.key === 'ArrowLeft' && stackLayerEntries.length > 1) {
                e.preventDefault();
                handleStepLayer(-1);
            } else if (e.key === 'ArrowRight' && stackLayerEntries.length > 1) {
                e.preventDefault();
                handleStepLayer(1);
            } else if ((e.key === 'm' || e.key === 'M') && !e.metaKey && !e.ctrlKey && !e.altKey) {
                e.preventDefault();
                setMeasureMode((prev) => {
                    const next = !prev;
                    if (!next) {
                        measureStartRef.current = null;
                        measureEndRef.current = null;
                        measureLockedRef.current = false;
                        hoverSnapRef.current = null;
                    }
                    return next;
                });
            } else if (e.key === 'Escape' && (measureModeRef.current || measureStartRef.current)) {
                measureStartRef.current = null;
                measureEndRef.current = null;
                measureLockedRef.current = false;
                hoverSnapRef.current = null;
                setMeasureMode(false);
                scheduleDraw(false);
            }
        };
        window.addEventListener('keydown', onKeyDown);
        return () => window.removeEventListener('keydown', onKeyDown);
    }, [isActive, stackLayerEntries.length, handleStepLayer, scheduleDraw]);

    useEffect(() => {
        const handleCapture = (e: Event) => {
            const canvas = canvasRef.current;
            if (!canvas) return;
            const dataUrl = canvas.toDataURL('image/png');
            (e as CustomEvent)?.detail?.resolve?.(dataUrl);
        };
        window.addEventListener('arc-ecad-capture-pcb2d-view', handleCapture);
        return () => window.removeEventListener('arc-ecad-capture-pcb2d-view', handleCapture);
    }, []);

    const handleCanvasClick = useCallback(
        (e: React.MouseEvent<HTMLDivElement>) => {
            const down = pointerDownPosRef.current;
            pointerDownPosRef.current = null;
            if (!down || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 5) return;

            const container = containerRef.current;
            const vb = boardViewBoxRef.current;
            if (!container || !vb) return;

            const rect = container.getBoundingClientRect();
            const px = e.clientX - rect.left;
            const py = e.clientY - rect.top;
            const vp = vpRef.current;
            const worldX = vp.cx + (px - rect.width * 0.5) / vp.scale;
            const worldY = vp.cy + (py - rect.height * 0.5) / vp.scale;
            const boardCenterX = vb.minX + vb.width * 0.5;
            const boardCenterY = vb.minY + vb.height * 0.5;

            const rawSvg = inverseTransformBoardPoint(
                worldX,
                worldY,
                boardCenterX,
                boardCenterY,
                flippedRef.current,
                rotationDegRef.current
            );

            if (measureModeRef.current) {
                const snapRadius = 14 / Math.max(vp.scale, 1e-6);
                const snapPt = findNearestPcbSnapPoint(rawSvg, allCompBoxes, snapRadius);
                if (!measureStartRef.current || measureLockedRef.current) {
                    measureStartRef.current = { x: snapPt.x, y: snapPt.y };
                    measureEndRef.current = { x: snapPt.x, y: snapPt.y };
                    measureLockedRef.current = false;
                } else {
                    measureEndRef.current = { x: snapPt.x, y: snapPt.y };
                    measureLockedRef.current = true;
                }
                scheduleDraw(false);
                return;
            }

            const preferredSide = sideModeRef.current === 'bottom' || flippedRef.current ? 'bottom' : 'top';
            const bestHit = findBestPcbComponentAtPoint(rawSvg, allCompBoxes, preferredSide);

            if (bestHit) {
                selectRef(selectedRef === bestHit.reference ? null : bestHit.reference);
            }
        },
        [allCompBoxes, containerRef, scheduleDraw, selectRef, selectedRef, vpRef]
    );

    return (
        <div className={`flex flex-1 min-w-0 h-full overflow-hidden bg-panel touch-none ${measureMode ? 'cursor-crosshair' : ''}`}>
            {isLayerPanelOpen && <LayerPanel />}
            <div
                ref={containerRef}
                onMouseDown={(e) => {
                    useEcadChoreographyStore.getState().cancelCameraFollow('pcb');
                    if (pcb2dStack3d || pcb2dLayerMode === 'separate') return;
                    pointerDownPosRef.current = { x: e.clientX, y: e.clientY };
                    handlers.onMouseDown(e);
                }}
                onMouseMove={(e) => {
                    if (pcb2dStack3d || pcb2dLayerMode === 'separate') return;
                    handlers.onMouseMove(e);
                    if (dragging) {
                        if (hoveredComp) setHoveredComp(null);
                        return;
                    }
                    const container = containerRef.current;
                    const vb = boardViewBoxRef.current;
                    if (!container || !vb) {
                        if (hoveredComp) setHoveredComp(null);
                        return;
                    }
                    const rect = container.getBoundingClientRect();
                    const px = e.clientX - rect.left;
                    const py = e.clientY - rect.top;
                    const vp = vpRef.current;
                    const worldX = vp.cx + (px - rect.width * 0.5) / vp.scale;
                    const worldY = vp.cy + (py - rect.height * 0.5) / vp.scale;
                    const boardCenterX = vb.minX + vb.width * 0.5;
                    const boardCenterY = vb.minY + vb.height * 0.5;

                    const rawSvg = inverseTransformBoardPoint(
                        worldX,
                        worldY,
                        boardCenterX,
                        boardCenterY,
                        flippedRef.current,
                        rotationDegRef.current
                    );

                    if (measureModeRef.current) {
                        const snapRadius = 14 / Math.max(vp.scale, 1e-6);
                        const snapPt = findNearestPcbSnapPoint(rawSvg, allCompBoxes, snapRadius);
                        hoverSnapRef.current = snapPt;
                        if (measureStartRef.current && !measureLockedRef.current) {
                            measureEndRef.current = { x: snapPt.x, y: snapPt.y };
                        }
                        scheduleDraw(false);
                    }
                    const nowMs = performance.now();
                    if (nowMs - lastCursorMetaAtRef.current > 45) {
                        lastCursorMetaAtRef.current = nowMs;
                        const mmPt = svgToBoardMm(
                            measureModeRef.current && hoverSnapRef.current ? hoverSnapRef.current : rawSvg,
                            boardToSvgRef.current
                        );
                        if (mmPt) {
                            updateViewportMeta({
                                cursorXMm: mmPt.x,
                                cursorYMm: mmPt.y,
                                cursorSnapLabel: measureModeRef.current ? hoverSnapRef.current?.label ?? null : null,
                            });
                        }
                    }

                    const preferredSide = sideModeRef.current === 'bottom' || flippedRef.current ? 'bottom' : 'top';
                    const hit = findBestPcbComponentAtPoint(rawSvg, allCompBoxes, preferredSide);
                    if (hit) {
                        setHoveredComp({
                            reference: hit.reference,
                            value: hit.value,
                            side: hit.side,
                            x: e.clientX - rect.left + 14,
                            y: e.clientY - rect.top - 28,
                        });
                    } else if (hoveredComp) {
                        setHoveredComp(null);
                    }
                }}
                onMouseUp={(e) => {
                    if (pcb2dStack3d || pcb2dLayerMode === 'separate') return;
                    handlers.onMouseUp();
                    handleCanvasClick(e);
                }}
                onMouseLeave={() => {
                    if (pcb2dStack3d || pcb2dLayerMode === 'separate') return;
                    handlers.onMouseLeave();
                    if (hoveredComp) setHoveredComp(null);
                }}
                onDoubleClick={(e) => {
                    if (pcb2dStack3d || pcb2dLayerMode === 'separate' || e.target !== canvasRef.current) return;
                    if (boardViewBoxRef.current) fitToContent(boardViewBoxRef.current, true);
                }}
                className={`relative flex-1 min-w-0 h-full overflow-hidden bg-[#0E1117] select-none ${
                    pcb2dStack3d || pcb2dLayerMode === 'separate' ? 'cursor-default' : dragging ? 'cursor-grabbing' : 'cursor-grab'
                }`}
            >
                <canvas
                    ref={canvasRef}
                    className={pcb2dStack3d || pcb2dLayerMode === 'separate' ? 'hidden' : 'block w-full h-full'}
                />
                {!pcb2dStack3d && pcb2dLayerMode === 'separate' && compareViewOpen && (
                    <Pcb2dLayerCompareView
                        controlRef={compareControlRef}
                        layers={stackLayerEntries}
                        viewBox={boardViewBoxState}
                        flipped={pcb2dFlipped}
                        rotationDeg={pcb2dRotationDeg}
                        selectedComp={selectedCompInfo}
                        initialLeftLayer={compareInitialPair.left}
                        initialRightLayer={compareInitialPair.right}
                        onBackToCards={() => setCompareViewOpen(false)}
                        onSoloLayer={(name, idx) => {
                            const byName = stackLayerEntries.findIndex((l) => l.name === name);
                            const finalIdx = byName >= 0 ? byName : (typeof idx === 'number' ? idx : 0);
                            setCompareViewOpen(false);
                            shiftIndexRef.current = finalIdx;
                            layerModeRef.current = 'shift';
                            setPcb2dLayerMode('shift', finalIdx);
                            setPcb2dShiftIndex(finalIdx);
                            rebuildComposite(false);
                        }}
                    />
                )}
                {!pcb2dStack3d && pcb2dLayerMode === 'separate' && !compareViewOpen && (
                    <Pcb2dSeparatedStrip
                        layers={stackLayerEntries}
                        viewBox={boardViewBoxState}
                        flipped={pcb2dFlipped}
                        rotationDeg={pcb2dRotationDeg}
                        activeLayerIndex={pcb2dShiftIndex}
                        selectedComp={selectedCompInfo}
                        onCompareLayers={(left, right) => {
                            setCompareInitialPair({ left, right });
                            setCompareViewOpen(true);
                        }}
                        onSoloLayer={(name, idx) => {
                            const byName = stackLayerEntries.findIndex((l) => l.name === name);
                            const finalIdx = byName >= 0 ? byName : (typeof idx === 'number' ? idx : 0);
                            shiftIndexRef.current = finalIdx;
                            layerModeRef.current = 'shift';
                            setPcb2dLayerMode('shift', finalIdx);
                            setPcb2dShiftIndex(finalIdx);
                            rebuildComposite(false);
                        }}
                        onSelectLayer={(name, idx) => {
                            const byName = stackLayerEntries.findIndex((l) => l.name === name);
                            const finalIdx = byName >= 0 ? byName : (typeof idx === 'number' ? idx : 0);
                            shiftIndexRef.current = finalIdx;
                            layerModeRef.current = 'shift';
                            setPcb2dLayerMode('shift', finalIdx);
                            setPcb2dShiftIndex(finalIdx);
                            rebuildComposite(false);
                        }}
                    />
                )}
                {pcb2dStack3d && pcb2dBareBoardView && (
                    <React.Suspense fallback={<div className="flex-1 bg-[#12151D]" />}>
                        <Pcb3DViewer
                            ref={stack3dViewerRef}
                            fitSignal={fitSignal}
                            isActive={isActive && pcb2dStack3d && pcb2dBareBoardView}
                            forceBareBoard={true}
                            hideDocks={true}
                        />
                    </React.Suspense>
                )}
                {pcb2dStack3d && !pcb2dBareBoardView && (
                    <Pcb2dLayerStack3D
                        ref={stack3dViewerRef}
                        layers={stackLayerEntries}
                        viewBox={boardViewBoxState}
                        layerMode={pcb2dLayerMode}
                        activeLayerName={pcb2dLayerMode === 'shift' ? activeShiftEntry?.name || null : null}
                        spreadPx={stackSpread}
                        isActive={isActive && pcb2dStack3d && !pcb2dBareBoardView}
                        isLocked={isSnipLocked}
                        navMode={stack3dNavMode}
                        componentBoxes={allCompBoxes}
                        selectedComp={selectedCompInfo}
                        selectedNetBoxes={selectedNetCompBoxes}
                        onComponentClick={(refDes) => {
                            selectRef(selectedRef === refDes ? null : refDes);
                        }}
                        onComponentHover={(info) => {
                            if (!info) {
                                setHoveredComp(null);
                                return;
                            }
                            const container = containerRef.current;
                            const rect = container?.getBoundingClientRect();
                            const rx = rect ? info.x - rect.left + 14 : info.x;
                            const ry = rect ? info.y - rect.top - 28 : info.y;
                            setHoveredComp({
                                ...info,
                                x: rx,
                                y: ry,
                            });
                        }}
                        onLayerClick={(name, idx) => {
                            const byName = stackLayerEntries.findIndex((l) => l.name === name);
                            const finalIdx = byName >= 0 ? byName : (typeof idx === 'number' ? idx : 0);
                            shiftIndexRef.current = finalIdx;
                            layerModeRef.current = 'shift';
                            setPcb2dLayerMode('shift', finalIdx);
                            setPcb2dShiftIndex(finalIdx);
                            rebuildComposite(false);
                        }}
                    />
                )}

                {/* Floating Component Hover Tag */}
                {hoveredComp && (
                    <div
                        className="pointer-events-none absolute z-30 h-7 rounded-lg bg-card px-2.5 flex items-center gap-1.5 text-[11px] text-text-primary"
                        style={{
                            left: `${hoveredComp.x}px`,
                            top: `${hoveredComp.y}px`,
                            boxShadow: '0 8px 20px rgba(0, 0, 0, 0.5)',
                        }}
                    >
                        <span
                            className={`material-symbols-outlined text-[12px] shrink-0 ${
                                hoveredComp.side === 'bottom' ? 'text-[#FBBF24]' : 'text-[#38BDF8]'
                            }`}
                        >
                            {hoveredComp.side === 'bottom' ? 'arrow_downward' : 'arrow_upward'}
                        </span>
                        <span className="font-mono font-semibold text-white">{hoveredComp.reference}</span>
                        {hoveredComp.value && (
                            <span className="text-text-secondary max-w-[110px] truncate">{hoveredComp.value}</span>
                        )}
                    </div>
                )}

                {!isLayerPanelOpen &&
                    hasVisibleContent &&
                    !isAutoLayoutRunning &&
                    !pcbRouting?.active &&
                    !pcbPlacement?.active &&
                    (project?.pcb_layers?.length ?? 0) > 0 && (
                    <div
                        onMouseDown={(e) => e.stopPropagation()}
                        className="absolute top-3 left-3 z-20 flex items-center gap-2"
                    >
                        <InlineTooltip label="Show Layers" side="bottom" align="left">
                            <button
                                type="button"
                                onClick={() => setLayerPanelOpen(true)}
                                className="h-9 px-3 rounded-xl bg-card hover:bg-elevated text-text-primary text-[12px] font-medium flex items-center gap-1.5 cursor-pointer"
                                style={{ boxShadow: '0 6px 18px rgba(0, 0, 0, 0.45)' }}
                            >
                                <span className="material-symbols-outlined text-[16px] text-[#3B82F6]">
                                    layers
                                </span>
                                <span>Layers</span>
                                {selectedLayersCount > 0 && (
                                    <span className="text-[11px] text-text-secondary font-mono">{selectedLayersCount}</span>
                                )}
                            </button>
                        </InlineTooltip>
                    </div>
                )}

                <div
                    onMouseDown={(e) => e.stopPropagation()}
                    className="flex items-center gap-2 pointer-events-auto transition-all duration-150"
                    style={popupStyle}
                >
                    {(selectedRef || selectedNet) && (
                        <div
                            className="h-9 rounded-xl bg-card px-2 flex items-center gap-1.5 text-[11px] text-text-primary border-0"
                            style={{ boxShadow: '0 8px 24px rgba(0, 0, 0, 0.55)' }}
                        >
                            <InlineTooltip label={dimOthers ? "Spotlight On" : "Spotlight"} side="bottom" className="inline-flex items-center">
                                <button
                                    type="button"
                                    onClick={() => setDimOthers((v) => !v)}
                                    aria-label="Spotlight"
                                    className={`w-6 h-6 rounded-md flex items-center justify-center cursor-pointer transition-colors border-0 ${
                                        dimOthers
                                            ? 'bg-[#2563EB] text-white shadow-sm'
                                            : 'bg-[#1E2533] hover:bg-[#2A3446] text-[#CBD5E1] hover:text-white'
                                    }`}
                                >
                                    <span className="material-symbols-outlined text-[14px]">flare</span>
                                </button>
                            </InlineTooltip>

                            {selectedCompInfo && (
                                <>
                                    <span className="w-2 h-2 rounded-full bg-[#0EA5E9] shrink-0" />
                                    <span className="font-mono font-semibold text-white">
                                        {selectedCompInfo.reference}
                                    </span>
                                    {selectedCompInfo.value && (
                                        <span className="text-text-secondary max-w-[110px] truncate">
                                            {selectedCompInfo.value}
                                        </span>
                                    )}
                                </>
                            )}

                            {selectedNet && (
                                <span className="font-mono text-[#34D399] font-semibold">
                                    {formatNetDisplayName(
                                        (netlist?.nets || []).find((n) => n.name === selectedNet) || selectedNet
                                    )}
                                </span>
                            )}

                            <InlineTooltip label="Clear selection" side="bottom" className="inline-flex items-center">
                                <button
                                    type="button"
                                    onClick={() => {
                                        selectRef(null);
                                        selectNet(null);
                                        if (pcb2dLayerMode === 'shift') {
                                             setPcb2dLayerMode('all');
                                        }
                                    }}
                                    aria-label="Clear selection"
                                    className="w-5 h-5 rounded-md bg-[#1E2533] hover:bg-[#EF4444] text-[#CBD5E1] hover:text-white flex items-center justify-center cursor-pointer transition-colors border-0 ml-1"
                                >
                                    <span className="material-symbols-outlined text-[13px]">close</span>
                                </button>
                            </InlineTooltip>
                        </div>
                    )}

                    {project?.root_sch_path && (selectedRef || selectedNet) && (
                        <InlineTooltip label="View on Schematic" side="bottom" className="inline-flex items-center">
                            <button
                                type="button"
                                aria-label={`View ${selectedRef || selectedNet} on Schematic`}
                                onClick={(e) => {
                                    e.stopPropagation();
                                    useEcadChoreographyStore.getState().setManualTabOverride(true);
                                    setActiveTab('schematic');
                                }}
                                className="w-9 h-9 rounded-xl bg-elevated hover:bg-[#252C3A] text-[#E2E8F0] hover:text-white flex items-center justify-center cursor-pointer transition-colors shrink-0 border-0"
                                style={{ boxShadow: '0 6px 18px rgba(0, 0, 0, 0.45)' }}
                            >
                                <CircuitSchematicIcon className="w-4 h-4 text-[#38BDF8]" />
                            </button>
                        </InlineTooltip>
                    )}

                    {project?.pcb_path && (selectedRef || selectedNet) && (
                        <InlineTooltip label="View in 3D" side="bottom" className="inline-flex items-center">
                            <button
                                type="button"
                                aria-label={`View ${selectedRef || selectedNet} in 3D`}
                                onClick={(e) => {
                                    e.stopPropagation();
                                    useEcadChoreographyStore.getState().setManualTabOverride(true);
                                    setActiveTab('pcb_3d');
                                }}
                                className="w-9 h-9 rounded-xl bg-elevated hover:bg-[#252C3A] text-[#E2E8F0] hover:text-white flex items-center justify-center cursor-pointer transition-colors shrink-0 border-0"
                                style={{ boxShadow: '0 6px 18px rgba(0, 0, 0, 0.45)' }}
                            >
                                <span className="material-symbols-outlined text-[16px] text-[#A855F7]">
                                    view_in_ar
                                </span>
                            </button>
                        </InlineTooltip>
                    )}

                    {selectedCompInfo && (
                        <InlineTooltip label="Mention in Arc" side="bottom" className="inline-flex items-center">
                            <button
                                type="button"
                                aria-label={`Mention ${selectedCompInfo.reference} to Arc`}
                                onClick={(e) => {
                                    e.stopPropagation();
                                    const st = useEcadStore.getState();
                                    mentionCircuitComponentToArc({
                                        reference: selectedCompInfo.reference,
                                        value: selectedCompInfo.value,
                                        project: st.project,
                                        netlist: st.netlist,
                                        activeTab: st.activeTab,
                                        activeSheetIndex: st.activeSheetIndex,
                                        pcb2dStack3d: st.pcb2dStack3d,
                                    });
                                }}
                                className="w-9 h-9 rounded-xl bg-[#7C3AED] hover:bg-[#6D28D9] text-white flex items-center justify-center cursor-pointer transition-colors shrink-0 border-0"
                                style={{ boxShadow: '0 6px 18px rgba(124, 58, 237, 0.45)' }}
                            >
                                <span className="material-symbols-outlined text-[16px]">alternate_email</span>
                            </button>
                        </InlineTooltip>
                    )}

                    {/* 2D vs 3D Layers View Selector */}
                    {((project?.pcb_layers?.length ?? 0) > 0 || Boolean(project?.pcb_path) || Boolean(pcb2dResult)) && (
                        <div
                            className="h-9 rounded-xl bg-card p-1 flex items-center gap-1 text-[11px] text-text-secondary"
                            style={{ boxShadow: '0 6px 18px rgba(0, 0, 0, 0.45)' }}
                        >
                            <button
                                type="button"
                                onClick={() => setPcb2dStack3d(false)}
                                className={`relative h-7 px-2.5 rounded-lg flex items-center gap-1 font-medium transition-colors cursor-pointer border-0 ${
                                    !pcb2dStack3d
                                        ? 'text-white'
                                        : 'hover:text-white hover:bg-white/5'
                                }`}
                            >
                                {!pcb2dStack3d && (
                                    <motion.span
                                        layoutId="pcb2d-view-dim-pill"
                                        transition={NO_BOUNCE_TRANSITION}
                                        className="absolute inset-0 rounded-lg bg-[#2563EB] shadow-sm"
                                    />
                                )}
                                <span className="relative z-10 material-symbols-outlined text-[15px]">grid_view</span>
                                <span className="relative z-10">2D</span>
                            </button>
                            <button
                                type="button"
                                onClick={() => {
                                    setPcb2dStack3d(true);
                                    if (pcb2dLayerMode === 'separate') {
                                        setPcb2dLayerMode('all');
                                    }
                                }}
                                className={`relative h-7 px-2.5 rounded-lg flex items-center gap-1 font-medium transition-colors cursor-pointer border-0 ${
                                    pcb2dStack3d
                                        ? 'text-white'
                                        : 'hover:text-white hover:bg-white/5'
                                }`}
                            >
                                {pcb2dStack3d && (
                                    <motion.span
                                        layoutId="pcb2d-view-dim-pill"
                                        transition={NO_BOUNCE_TRANSITION}
                                        className="absolute inset-0 rounded-lg bg-[#10B981] shadow-sm"
                                    />
                                )}
                                <span className="relative z-10 material-symbols-outlined text-[15px]">stacks</span>
                                <span className="relative z-10">3D</span>
                            </button>
                        </div>
                    )}
                </div>

                {/* Bottom-Center Main Control Dock */}
                <WorkspaceBottomDock
                    onMouseDown={(e) => e.stopPropagation()}
                    onDoubleClick={(e) => e.stopPropagation()}
                >
                    <div ref={layerMenuRef} className="relative shrink-0">
                        <GlidingDock
                            dockId="pcb2d-bottom-dock"
                            compact
                            tooltipSide="top"
                            className="h-9 bg-card px-1.5 gap-1.5 text-[11px] text-text-primary shadow-[0_8px_24px_rgba(0,0,0,0.5)]"
                        >
                            {/* Layer Dropdown Selector Button (fixed width so < > stepper buttons never shift) */}
                            <GlidingDockButton
                                itemId="layer-select"
                                tooltip="Select PCB Layer"
                                active={isLayerMenuOpen || pcb2dLayerMode === 'separate'}
                                activeTone={pcb2dLayerMode === 'separate' && !isLayerMenuOpen ? 'violet' : 'blue'}
                                onClick={() => setIsLayerMenuOpen(prev => !prev)}
                                className={`h-7 w-[220px] shrink-0 px-2.5 font-medium ${
                                    !isLayerMenuOpen && pcb2dLayerMode !== 'separate' ? 'bg-elevated' : ''
                                }`}
                            >
                                <span className="w-full flex items-center justify-between gap-1.5 min-w-0">
                                    <span className="flex items-center gap-1.5 min-w-0 flex-1">
                                        {pcb2dLayerMode === 'all' ? (
                                            <>
                                                <span className="material-symbols-outlined text-[15px] text-[#38BDF8] shrink-0">layers</span>
                                                <span className="truncate">All Layers</span>
                                            </>
                                        ) : pcb2dLayerMode === 'shift' && activeShiftEntry ? (
                                            <>
                                                <span
                                                    className="w-2.5 h-2.5 rounded-full shrink-0"
                                                    style={{ backgroundColor: activeShiftEntry.color }}
                                                />
                                                <span className="font-mono font-semibold truncate">{activeShiftEntry.name}</span>
                                                <span className="text-[10px] text-text-secondary font-mono tabular-nums shrink-0">({safeShiftIdx + 1}/{stackLayerEntries.length})</span>
                                            </>
                                        ) : compareViewOpen ? (
                                            <>
                                                <span className="material-symbols-outlined text-[15px] text-[#38BDF8] shrink-0">compare</span>
                                                <span className="truncate">Compare</span>
                                            </>
                                        ) : (
                                            <>
                                                <span className="material-symbols-outlined text-[15px] text-[#A855F7] shrink-0">view_column</span>
                                                <span className="truncate">Cards View</span>
                                            </>
                                        )}
                                    </span>
                                    <span className={`material-symbols-outlined text-[14px] shrink-0 transition-transform duration-150 ${isLayerMenuOpen ? 'rotate-180' : ''}`}>
                                        expand_less
                                    </span>
                                </span>
                            </GlidingDockButton>

                            {/* Previous / Next Stepper Buttons */}
                            <GlidingDockButton
                                itemId="prev-layer"
                                tooltip="Previous Layer"
                                onClick={() => handleStepLayer(-1)}
                                className="w-6 h-6 shrink-0 rounded-md bg-elevated"
                            >
                                <span className="material-symbols-outlined text-[14px]">chevron_left</span>
                            </GlidingDockButton>
                            <GlidingDockButton
                                itemId="next-layer"
                                tooltip="Next Layer"
                                onClick={() => handleStepLayer(1)}
                                className="w-6 h-6 shrink-0 rounded-md bg-elevated"
                            >
                                <span className="material-symbols-outlined text-[14px]">chevron_right</span>
                            </GlidingDockButton>

                            <div className="h-4 w-px bg-white/[0.08] mx-0.5" />

                            {/* 2D Specific Controls: Cards View & Compare Two Layers on LEFT */}
                            {!pcb2dStack3d && (
                                <>
                                    <GlidingDockButton
                                        itemId="cards-view"
                                        tooltip={pcb2dLayerMode === 'separate' && !compareViewOpen ? 'Exit Cards View' : 'Cards View'}
                                        active={pcb2dLayerMode === 'separate' && !compareViewOpen && !pcb2dBareBoardView}
                                        activeTone="violet"
                                        aria-label="Cards View"
                                        onClick={() => {
                                            if (pcb2dBareBoardView) {
                                                setPcb2dBareBoardView(false);
                                            }
                                            if (pcb2dLayerMode === 'separate' && !compareViewOpen) {
                                                setPcb2dLayerMode('all');
                                                rebuildComposite(false);
                                            } else {
                                                setCompareViewOpen(false);
                                                setPcb2dLayerMode('separate');
                                            }
                                        }}
                                        className={`w-7 h-7 ${!(pcb2dLayerMode === 'separate' && !compareViewOpen && !pcb2dBareBoardView) ? 'bg-elevated' : ''}`}
                                    >
                                        <span className="material-symbols-outlined text-[15px]">view_column</span>
                                    </GlidingDockButton>

                                    <GlidingDockButton
                                        itemId="compare-layers"
                                        tooltip={pcb2dLayerMode === 'separate' && compareViewOpen ? 'Exit Layer Compare' : 'Compare Two Layers'}
                                        active={pcb2dLayerMode === 'separate' && compareViewOpen && !pcb2dBareBoardView}
                                        activeTone="blue"
                                        aria-label="Compare Two Layers"
                                        onClick={() => {
                                            if (pcb2dBareBoardView) {
                                                setPcb2dBareBoardView(false);
                                            }
                                            if (pcb2dLayerMode === 'separate' && compareViewOpen) {
                                                setCompareViewOpen(false);
                                                setPcb2dLayerMode('all');
                                                rebuildComposite(false);
                                            } else {
                                                const activeName = pcb2dLayerMode === 'shift' ? activeShiftEntry?.name : undefined;
                                                setCompareInitialPair({ left: activeName, right: undefined });
                                                setCompareViewOpen(true);
                                                setPcb2dLayerMode('separate');
                                            }
                                        }}
                                        className={`w-7 h-7 ${!(pcb2dLayerMode === 'separate' && compareViewOpen && !pcb2dBareBoardView) ? 'bg-elevated' : ''}`}
                                    >
                                        <span className="material-symbols-outlined text-[15px]">compare</span>
                                    </GlidingDockButton>

                                    <div className="h-4 w-px bg-white/[0.08] mx-0.5" />

                                    <GlidingDockButton
                                        itemId="flip-pcb"
                                        tooltip={pcb2dFlipped || pcb2dSideMode === 'bottom' ? 'Flip to Top' : 'Flip to Bottom'}
                                        active={pcb2dFlipped || pcb2dSideMode === 'bottom'}
                                        activeTone="amber"
                                        aria-label={pcb2dFlipped || pcb2dSideMode === 'bottom' ? 'Flip to Top' : 'Flip to Bottom'}
                                        onClick={() =>
                                            setPcb2dSideMode(
                                                pcb2dFlipped || pcb2dSideMode === 'bottom' ? 'top' : 'bottom'
                                            )
                                        }
                                        className={`w-6 h-6 rounded-md ${!(pcb2dFlipped || pcb2dSideMode === 'bottom') ? 'bg-elevated' : ''}`}
                                    >
                                        <span className="material-symbols-outlined text-[14px]">flip</span>
                                    </GlidingDockButton>

                                    <GlidingDockButton
                                        itemId="rotate-pcb"
                                        tooltip={`Rotate 90°${pcb2dRotationDeg ? ` (${pcb2dRotationDeg}°)` : ''}`}
                                        active={pcb2dRotationDeg !== 0}
                                        activeTone="blue"
                                        aria-label="Rotate PCB 90 degrees"
                                        onClick={() => rotatePcb2d90()}
                                        className={`w-6 h-6 rounded-md ${pcb2dRotationDeg === 0 ? 'bg-elevated' : ''}`}
                                    >
                                        <span className="material-symbols-outlined text-[14px]">rotate_right</span>
                                    </GlidingDockButton>

                                    <div className="h-4 w-px bg-white/[0.08] mx-0.5" />

                                    <GlidingDockButton
                                        itemId="pad-labels"
                                        tooltip={showPadLabels ? 'Hide Pad Pin/Net Labels' : 'Show Pad Pin/Net Labels'}
                                        active={showPadLabels}
                                        activeTone="emerald"
                                        aria-label="Toggle Pad Pin and Net Labels"
                                        onClick={() => setShowPadLabels((v) => !v)}
                                        className={`w-6 h-6 rounded-md ${!showPadLabels ? 'bg-elevated' : ''}`}
                                    >
                                        <span className="material-symbols-outlined text-[14px]">pin</span>
                                    </GlidingDockButton>
                                </>
                            )}

                            {/* 3D Specific Controls (Camera Presets) */}
                            {pcb2dStack3d && (
                                <>
                                    {([
                                        { id: 'iso', label: 'Iso' },
                                        { id: 'top', label: 'Top' },
                                        { id: 'bottom', label: 'Bot' },
                                    ] as const).map((preset) => {
                                        const isActive = stack3dPreset === preset.id;
                                        return (
                                            <button
                                                key={preset.id}
                                                type="button"
                                                onClick={() => {
                                                    setStack3dPreset(preset.id);
                                                    stack3dViewerRef.current?.setCameraPreset(preset.id);
                                                }}
                                                className={`relative z-10 h-6 px-2.5 rounded-md transition-colors cursor-pointer border-0 text-[11px] ${
                                                    isActive
                                                        ? 'text-white font-medium'
                                                        : 'bg-elevated hover:bg-[#252C3A] text-[#CBD5E1]'
                                                }`}
                                            >
                                                {isActive && (
                                                    <motion.span
                                                        layoutId="pcb2d-stack-preset-pill"
                                                        transition={NO_BOUNCE_TRANSITION}
                                                        className="absolute inset-0 rounded-md bg-[#2563EB] shadow-sm"
                                                    />
                                                )}
                                                <span className="relative z-10">{preset.label}</span>
                                            </button>
                                        );
                                    })}
                                </>
                            )}

                            <div className="h-4 w-px bg-white/[0.08] mx-0.5" />

                            {/* Bare PCB View Toggle Button on RIGHT side */}
                            <GlidingDockButton
                                itemId="bare-pcb"
                                tooltip={
                                    pcb2dStack3d
                                        ? pcb2dBareBoardView
                                            ? 'Exit Bare 3D PCB View'
                                            : 'Bare 3D PCB View'
                                        : pcb2dBareBoardView
                                        ? 'Exit Bare 2D PCB View'
                                        : 'Bare PCB View'
                                }
                                active={pcb2dBareBoardView}
                                activeTone="emerald"
                                aria-label="PCB View"
                                onClick={() => {
                                    const nextBare = !pcb2dBareBoardView;
                                    if (nextBare) {
                                        setCompareViewOpen(false);
                                        if (pcb2dLayerMode !== 'all') {
                                            layerModeRef.current = 'all';
                                            setPcb2dLayerMode('all');
                                        }
                                        setPcb2dBareBoardView(true);
                                    } else {
                                        setPcb2dBareBoardView(false);
                                    }
                                    rebuildComposite(false);
                                }}
                                className={`w-7 h-7 ${!pcb2dBareBoardView ? 'bg-elevated' : ''}`}
                            >
                                <span className="material-symbols-outlined text-[15px]">developer_board</span>
                            </GlidingDockButton>
                        </GlidingDock>

                        {/* Upward Dropdown Menu */}
                        <AnimatePresence>
                            {isLayerMenuOpen && (
                                <ZeroBouncePopover
                                    direction="up"
                                    className="absolute bottom-11 left-0 z-50 w-64 rounded-xl bg-card p-1.5 shadow-[0_12px_36px_rgba(0,0,0,0.65)] border-0 flex flex-col gap-0.5 select-none"
                                >
                                    {/* Option 1: All Layers */}
                                    <button
                                        type="button"
                                        onClick={() => {
                                            layerModeRef.current = 'all';
                                            setPcb2dLayerMode('all');
                                            if (!pcb2dStack3d) rebuildComposite(false);
                                            setIsLayerMenuOpen(false);
                                        }}
                                        className={`w-full px-2.5 py-1.5 rounded-lg flex items-center justify-between text-[11px] font-medium transition-colors cursor-pointer border-0 ${
                                            pcb2dLayerMode === 'all'
                                                ? 'bg-[#2563EB] text-white'
                                                : 'bg-transparent text-text-primary hover:bg-elevated'
                                        }`}
                                    >
                                        <div className="flex items-center gap-2">
                                            <span className="material-symbols-outlined text-[15px] text-[#38BDF8]">layers</span>
                                            <span>{pcb2dStack3d ? 'All Layers (3D Stack)' : 'All Layers (Composite)'}</span>
                                        </div>
                                        {pcb2dLayerMode === 'all' && (
                                            <span className="material-symbols-outlined text-[14px]">check</span>
                                        )}
                                    </button>

                                    <div className="h-px bg-white/[0.06] my-1" />

                                    <div className="px-2 py-0.5 text-[9px] font-bold uppercase tracking-wider text-text-secondary">
                                        Single Layers ({stackLayerEntries.length})
                                    </div>

                                    {/* Individual Layers List */}
                                    <div className="max-h-64 overflow-y-auto custom-scrollbar flex flex-col gap-0.5 pr-0.5">
                                        {stackLayerEntries.map((entry, idx) => {
                                            const isSelected = pcb2dLayerMode === 'shift' && safeShiftIdx === idx;
                                            const isCopper = entry.name.endsWith('.Cu');
                                            return (
                                                <button
                                                    key={entry.name}
                                                    type="button"
                                                    onClick={() => {
                                                        shiftIndexRef.current = idx;
                                                        layerModeRef.current = 'shift';
                                                        setPcb2dLayerMode('shift', idx);
                                                        setPcb2dShiftIndex(idx);
                                                        if (!pcb2dStack3d) rebuildComposite(false);
                                                        setIsLayerMenuOpen(false);
                                                    }}
                                                    className={`w-full px-2.5 py-1.5 rounded-lg flex items-center justify-between text-[11px] font-medium transition-colors cursor-pointer border-0 ${
                                                        isSelected
                                                            ? 'bg-[#2563EB] text-white'
                                                            : 'bg-transparent text-text-primary hover:bg-elevated'
                                                    }`}
                                                >
                                                    <div className="flex items-center gap-2 min-w-0">
                                                        <span
                                                            className="w-2.5 h-2.5 rounded-full shrink-0"
                                                            style={{ backgroundColor: entry.color }}
                                                        />
                                                        <span className="font-mono truncate">{entry.name}</span>
                                                        {isCopper && (
                                                            <span className="text-[9px] uppercase font-mono px-1.5 py-0.2 rounded bg-white/10 text-[#38BDF8] shrink-0">
                                                                Copper
                                                            </span>
                                                        )}
                                                    </div>
                                                    {isSelected && (
                                                        <span className="material-symbols-outlined text-[14px] shrink-0">check</span>
                                                    )}
                                                </button>
                                            );
                                        })}
                                    </div>
                                </ZeroBouncePopover>
                            )}
                        </AnimatePresence>
                    </div>
                </WorkspaceBottomDock>

                {/* Bottom-Right: 3D Spread Slider */}
                {pcb2dStack3d && !pcb2dBareBoardView && pcb2dLayerMode === 'all' && (
                    <div
                        onMouseDown={(e) => e.stopPropagation()}
                        onDoubleClick={(e) => e.stopPropagation()}
                        className="absolute right-3 z-[100025] h-9 rounded-xl bg-card px-3 flex items-center gap-2.5 text-[11px] text-text-primary shrink-0 transition-[bottom] duration-200 ease-out"
                        style={{
                            bottom: 'var(--arc-floating-chat-bottom-offset, 12px)',
                            boxShadow: '0 8px 24px rgba(0, 0, 0, 0.5)',
                        }}
                    >
                        <span className="text-text-secondary font-medium">Spread</span>
                        <TaperedVolumeSlider
                            compact
                            accent="emerald"
                            showTicks={false}
                            min={14}
                            max={68}
                            step={1}
                            value={stackSpread}
                            onChange={setStackSpread}
                            ariaLabel="3D Stack Spread"
                            className="w-24"
                        />
                    </div>
                )}

                {!loadError && hasVisibleContent && !isLoadingLayers && !isRendering && !isDetectingProject && lastError && (
                    <div
                        className="absolute top-14 left-1/2 -translate-x-1/2 z-30 max-w-lg rounded-[10px] bg-card px-3 py-1.5 flex items-center gap-2 text-[11px] text-[#F87171] border-0"
                        style={{ boxShadow: '0 8px 24px rgba(0, 0, 0, 0.5)' }}
                    >
                        <span className="material-symbols-outlined text-[14px] shrink-0">error</span>
                        <span className="truncate">{lastError}</span>
                        <button
                            type="button"
                            onClick={() => useEcadStore.setState({ lastError: null })}
                            className="text-text-secondary hover:text-white shrink-0 leading-none"
                            title="Dismiss"
                        >
                            <span className="material-symbols-outlined text-[14px]">close</span>
                        </button>
                    </div>
                )}

                {loadError || (!hasVisibleContent && !isLoadingLayers && !isRendering && !isDetectingProject && lastError) ? (
                    <div className="absolute inset-0 flex items-center justify-center text-[13px] text-[#F87171] pointer-events-none px-6 text-center">
                        {loadError || lastError}
                    </div>
                ) : (isLoadingLayers ||
                      isRendering ||
                      isDetectingProject ||
                      (!pcb2dResult && Boolean(project?.pcb_path)) ||
                      (layerAssetsRef.current.size === 0 &&
                          Object.keys(pcb2dResult?.named_layers || {}).length > 0)) &&
                  !hasVisibleContent ? (
                    <EcadLoadingOverlay label="PCB Layout" kind="pcb" />
                ) : !hasVisibleContent && !project?.pcb_path ? (
                    <PcbEmptyStateCard kind="pcb_2d" />
                ) : isRendering && hasVisibleContent && !isAutoLayoutRunning ? (
                    <div
                        className="pointer-events-none absolute bottom-14 left-1/2 -translate-x-1/2 z-30 h-8 rounded-lg bg-card px-3 flex items-center gap-2 text-[11px] font-medium text-white border-0"
                        style={{ boxShadow: '0 8px 20px rgba(0, 0, 0, 0.5)' }}
                    >
                        <span className="material-symbols-outlined text-[14px] text-[#38BDF8] animate-spin">progress_activity</span>
                        <span>Syncing & Routing</span>
                    </div>
                ) : !hasVisibleContent ? (
                    <div className="absolute inset-0 flex items-center justify-center text-[13px] text-text-secondary pointer-events-none">
                        No visible PCB layers
                    </div>
                ) : null}
            </div>
        </div>
    );
};

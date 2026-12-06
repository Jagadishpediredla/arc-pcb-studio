// @refresh reset
import { useShallow } from 'zustand/react/shallow';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useEcadStore } from '../../stores/ecadStore';

import { netNamesMatch } from './ecadSchTypes';
import { formatNetDisplayName, resolveNetOccurrencesOnSheet } from './ecadNetUtils';
import { EcadLoadingOverlay } from './EcadLoadingOverlay';
import {
    drawSchematicCanvasFrame,
    resolveSchematicCursorHit,
    scheduleSchematicCrispCrop,
    type CrispCropLayer,
    type HoveredSchematicItem,
} from './schematicCanvasRenderer';
import { SchematicViewerHud } from './SchematicViewerHud';
import { SchematicCadToolbar } from './SchematicCadToolbar';
import { SchematicBlockCardsStrip } from './SchematicBlockCardsStrip';
import { KICAD_SCHEMATIC_GRID_MM, type SchGridStyle } from './schCadTypes';
import { renderSchematicCadOverlays } from './schGalPainter';
import { useSchematicCadController } from './useSchematicCadController';
import type { SvgViewBox } from './svgCanvasUtils';
import { CanvasViewportState, useCanvasViewport } from './useCanvasViewport';
import { useSchematicNavigation } from './useSchematicNavigation';
import { useSchematicSheetLoader } from './useSchematicSheetLoader';
import {
    buildSheetDisplayItems,
    resolveActiveSchPath,
    resolveSelectedComponentValue,
    useSchematicBlockFocus,
    useSchematicBlocks,
    type SchematicViewMode,
} from './useSchematicBlocks';

interface SchematicViewerProps {
    fitSignal: number;
    isActive?: boolean;
}

export const SchematicViewer: React.FC<SchematicViewerProps> = ({ fitSignal, isActive = true }) => {
    const {
        project,
        netlist,
        schematicSvgs,
        activeSheetIndex,
        setActiveSheetIndex,
        selectedRef,
        selectedNet,
        selectRef,
        selectNet,
        setActiveTab,
        updateViewportMeta,
        lastRevision,
        isRendering,
        isDetectingProject,
        lastError,
        isSnipLocked,
        renderSchematic,
        isInspectorOpen,
        inspectorTab,
        setInspectorTab,
        setInspectorOpen,
    } = useEcadStore(
        useShallow((state) => ({
            project: state.project,
            netlist: state.netlist,
            schematicSvgs: state.schematicSvgs,
            activeSheetIndex: state.activeSheetIndex,
            setActiveSheetIndex: state.setActiveSheetIndex,
            selectedRef: state.selectedRef,
            selectedNet: state.selectedNet,
            selectRef: state.selectRef,
            selectNet: state.selectNet,
            setActiveTab: state.setActiveTab,
            updateViewportMeta: state.updateViewportMeta,
            lastRevision: state.lastRevision,
            isRendering: state.isRendering,
            isDetectingProject: state.isDetectingProject,
            lastError: state.lastError,
            isSnipLocked: state.isSnipLocked,
            renderSchematic: state.renderSchematic,
            isInspectorOpen: state.isInspectorOpen,
            inspectorTab: state.inspectorTab,
            setInspectorTab: state.setInspectorTab,
            setInspectorOpen: state.setInspectorOpen,
        }))
    );


    const schRenderRequestedKeyRef = useRef<string>('');
    const crispRef = useRef<CrispCropLayer | null>(null);
    const crispGenRef = useRef<number>(0);
    const selectedRefRef = useRef<string | null>(selectedRef);
    const selectedNetRef = useRef<string | null>(selectedNet);
    const netlistRef = useRef(netlist);
    const pointerDownPosRef = useRef<{ x: number; y: number } | null>(null);

    const [hoveredItem, setHoveredItemState] = useState<HoveredSchematicItem | null>(null);
    const [viewMode, setViewMode] = useState<SchematicViewMode>('sheet');
    const [isDockMenuOpen, setIsDockMenuOpen] = useState(false);
    const activeBlockViewBoxRef = useRef<SvgViewBox | null>(null);
    const hoveredItemRef = useRef<HoveredSchematicItem | null>(null);
    const hoveredKeyRef = useRef<string>('');
    const setHoveredItem = (item: HoveredSchematicItem | null, key = '') => {
        if (key === hoveredKeyRef.current) return false;
        hoveredKeyRef.current = key;
        hoveredItemRef.current = item;
        setHoveredItemState(item);
        return true;
    };

    selectedRefRef.current = selectedRef;
    selectedNetRef.current = selectedNet;
    netlistRef.current = netlist;

    const totalSheets = schematicSvgs.length;
    const safeSheetIdx = totalSheets > 0 ? Math.min(activeSheetIndex, totalSheets - 1) : 0;
    const activeSvgPath = schematicSvgs[safeSheetIdx] || null;
    const activeSheetPath = resolveActiveSchPath(project, activeSvgPath, safeSheetIdx);
    const { paperMm, blocks } = useSchematicBlocks(activeSheetPath, lastRevision);
    const [showGrid, setShowGrid] = useState(() => localStorage.getItem('arc-schematic-grid') !== 'off');
    const [gridStepMm, setGridStepMm] = useState<number>(() => {
        const parsed = Number(localStorage.getItem('arc-schematic-grid-step'));
        return Number.isFinite(parsed) && parsed >= 0.1 && parsed <= 10 ? parsed : KICAD_SCHEMATIC_GRID_MM;
    });
    const [gridStyle, setGridStyle] = useState<SchGridStyle>(() =>
        localStorage.getItem('arc-schematic-grid-style') === 'lines' ? 'lines' : 'dots'
    );
    const showGridRef = useRef(showGrid);
    const gridStepMmRef = useRef(gridStepMm);
    const gridStyleRef = useRef(gridStyle);
    showGridRef.current = showGrid;
    gridStepMmRef.current = gridStepMm;
    gridStyleRef.current = gridStyle;

    const sheetItems = useMemo(
        () => buildSheetDisplayItems(schematicSvgs, project?.sheets),
        [schematicSvgs, project?.sheets]
    );

    const loaderRefs = useRef<ReturnType<typeof useSchematicSheetLoader> | null>(null);
    const cadRefs = useRef<ReturnType<typeof useSchematicCadController> | null>(null);

    const selectedCompValue = useMemo(() => {
        const base = resolveSelectedComponentValue(selectedRef, project, netlist);
        if (base || !selectedRef) return base;
        const sheetSym = loaderRefs.current?.currentSheetSymbolsRef.current.get(selectedRef.toUpperCase())?.[0];
        return sheetSym?.value || '';
    }, [selectedRef, project, netlist]);
    const [spotlight, setSpotlight] = useState(false);
    const spotlightRef = useRef(false);
    spotlightRef.current = spotlight;
    const [selectedAnchorPos, setSelectedAnchorPos] = useState<{ x: number; y: number } | null>(null);
    const [activeNetIndex, setActiveNetIndex] = useState<number>(0);
    const activeNetPointRef = useRef<{ x: number; y: number } | null>(null);
    const suppressAutoFocusRef = useRef<{ ref: string | null; net: string | null }>({ ref: null, net: null });
    const lastClickedWorldPosRef = useRef<{ x: number; y: number } | null>(null);

    const handleDraw = useCallback((ctx: CanvasRenderingContext2D, w: number, h: number, vp: CanvasViewportState, dpr: number, moving: boolean) => {
        ctx.fillStyle = '#12151D';
        ctx.fillRect(0, 0, w, h);

        const lr = loaderRefs.current;
        const asset = lr?.assetRef.current;
        if (!asset || !lr) return;

        drawSchematicCanvasFrame({
            ctx,
            w,
            h,
            vp,
            dpr,
            moving,
            asset,
            clipViewBox: activeBlockViewBoxRef.current,
            crisp: crispRef.current,
            selectedRef: selectedRefRef.current,
            selectedNet: selectedNetRef.current,
            activeNetPoint: activeNetPointRef.current,
            hoveredItem: hoveredItemRef.current,
            netlist: netlistRef.current,
            primitivesMap: lr.currentSheetPrimitivesRef.current,
            symbolsMap: lr.currentSheetSymbolsRef.current,
            clusters: lr.currentSheetWiresRef.current.clusters,
            netPinsMap: lr.currentSheetNetPinsRef.current,
            labels: lr.currentSheetGraphRef.current?.labels,
            spotlight: spotlightRef.current,
            showGrid: showGridRef.current,
            gridStepMm: gridStepMmRef.current,
            gridStyle: gridStyleRef.current,
            isDirtyFromSvg: lr.isDirtyFromSvgRef.current,
            liveGraph: lr.currentSheetGraphRef.current,
            choreographyTimeline: null,
        });

        const c = cadRefs.current;
        if (c) {
            renderSchematicCadOverlays(
                ctx, w, h, vp,
                c.activeToolRef.current,
                c.snapTargetRef.current,
                c.selectedWireRef.current,
                c.selectedLabelRef.current,
                c.selectedPropRef.current,
                c.draftRef.current,
                lr.currentSheetGraphRef.current,
                gridStepMmRef.current
            );
        }
    }, []);

    const viewport = useCanvasViewport({
        isActive,
        isLocked: isSnipLocked || viewMode === 'cards' || isDockMenuOpen,
        minZoomRatio: 0.25,
        maxZoomRatio: 36,
        defaultFitRatio: 0.90, // 10% zoom out by default opening zoom
        onDraw: handleDraw,
        onSettled: (w, h, vp, dpr) => {
            const zoomPct = Math.max(1, Math.round((vp.scale / Math.max(vp.fittedScale, 1e-6)) * 100));
            updateViewportMeta({
                schematicZoomPct: zoomPct,
                schematicCenterX: Math.round(vp.cx * 100) / 100,
                schematicCenterY: Math.round(vp.cy * 100) / 100,
            });
            scheduleSchematicCrispCrop({
                w, h, vp, dpr,
                asset: loaderRefs.current?.assetRef.current,
                clipViewBox: activeBlockViewBoxRef.current,
                crispRef,
                crispGenRef,
                getCurrentAsset: () => loaderRefs.current?.assetRef.current,
                scheduleDraw: (imm) => viewport.scheduleDraw(imm),
            });
        },
    });

    const { containerRef, canvasRef, zoomLabelRef, vpRef, dragging, fitToContent, animateTo, zoomBy, scheduleDraw, flushDraw, handlers } = viewport;

    const loader = useSchematicSheetLoader({
        project,
        netlist,
        schematicSvgs,
        activeSvgPath,
        safeSheetIdx,
        lastRevision,
        fitToContent,
        scheduleDraw,
    });
    loaderRefs.current = loader;

    const handleToggleGitPanel = useCallback(() => {
        if (isInspectorOpen && inspectorTab === 'git') {
            setInspectorOpen(false);
        } else {
            setInspectorTab('git');
            setInspectorOpen(true);
        }
    }, [inspectorTab, isInspectorOpen, setInspectorOpen, setInspectorTab]);

    const cad = useSchematicCadController({
        isActive: isActive && viewMode !== 'cards',
        projectRoot: project?.project_root,
        activeSheetPath,
        selectedRef,
        selectedNet,
        selectRef,
        selectNet,
        containerRef,
        vpRef,
        graphRef: loader.currentSheetGraphRef,
        currentSchTextRef: loader.currentSchTextRef,
        gridStepMmRef,
        applyImmediateSchText: loader.applyImmediateSchText,
        renderSchematic,
        scheduleDraw,
    });
    cadRefs.current = cad;

    const clearCrisp = useCallback(() => {
        crispRef.current = null;
    }, []);



    useEffect(() => {
        crispRef.current = null;
        setHoveredItem(null, '');
    }, [activeSvgPath, lastRevision]);

    const {
        activeBlockIndex,
        applyBlockFocus,
        resetBlockFocus,
        revealWorldPoint,
        handleStepTarget,
    } = useSchematicBlockFocus({
        activeSheetPath,
        sheetReadyToken: loader.sheetReadyToken,
        paperMm,
        blocks,
        totalSheets,
        safeSheetIdx,
        viewMode,
        setViewMode,
        activeBlockViewBoxRef,
        assetRef: loader.assetRef,
        setActiveSheetIndex,
        fitToContent,
        onClearCrisp: clearCrisp,
    });

    useEffect(() => {
        if (!project?.root_sch_path || schematicSvgs.length > 0 || isRendering || lastError) return;
        const reqKey = `${project.project_root}::${lastRevision}`;
        if (schRenderRequestedKeyRef.current === reqKey) return;
        schRenderRequestedKeyRef.current = reqKey;
        void renderSchematic();
    }, [project, schematicSvgs.length, isRendering, lastError, lastRevision, renderSchematic]);

    useSchematicNavigation({
        isActive,
        fitSignal,
        project,
        netlist,
        schematicSvgs,
        safeSheetIdx,
        totalSheets,
        selectedRef,
        selectedNet,
        selectedRefRef,
        containerRef,
        vpRef,
        loader,
        setActiveSheetIndex,
        fitToContent,
        animateTo,
        zoomBy,
        scheduleDraw,
        flushDraw,
        onClearCrisp: clearCrisp,
        activeBlockViewBoxRef,
        onResetBlockFocus: resetBlockFocus,
        onRevealWorldPoint: revealWorldPoint,
        suppressAutoFocusRef,
    });

    useEffect(() => {
        const handleCapture = (e: Event) => {
            const canvas = canvasRef.current;
            if (!canvas) return;
            const dataUrl = canvas.toDataURL('image/png');
            (e as CustomEvent)?.detail?.resolve?.(dataUrl);
        };
        window.addEventListener('arc-ecad-capture-schematic-view', handleCapture);
        return () => window.removeEventListener('arc-ecad-capture-schematic-view', handleCapture);
    }, [canvasRef]);

    const handleMouseMove = useCallback(
        (e: React.MouseEvent<HTMLDivElement>) => {
            if (handlers.onMouseMove(e)) {
                const down = pointerDownPosRef.current;
                if (down && Math.hypot(e.clientX - down.x, e.clientY - down.y) > 5) {
                    pointerDownPosRef.current = null;
                }
                if (hoveredItemRef.current) { setHoveredItem(null); scheduleDraw(false); }
                return;
            }
            const cadActive = viewMode !== 'cards' && !isSnipLocked;
            if (!cadActive) return;
            const cadConsumed = cad.onCadMouseMove(e);
            if (cadConsumed || cad.activeToolRef.current !== 'select') {
                if (hoveredItemRef.current) { setHoveredItem(null); scheduleDraw(false); }
                return;
            }
            const res = resolveSchematicCursorHit({
                clientX: e.clientX, clientY: e.clientY, container: containerRef.current,
                hasAsset: Boolean(loader.assetRef.current), vp: vpRef.current,
                clipViewBox: activeBlockViewBoxRef.current,
                clusters: loader.currentSheetWiresRef.current.clusters,
                primitivesMap: loader.currentSheetPrimitivesRef.current,
                symbolsMap: loader.currentSheetSymbolsRef.current,
                labels: loader.currentSheetGraphRef.current?.labels,
            });
            if (!res || !res.hit) {
                if (setHoveredItem(null, '')) scheduleDraw(false);
                return;
            }
            if (res.hit.type === 'label') {
                const rawName = res.hit.label.name;
                const nextKey = `label:${rawName}:${res.hit.label.x}:${res.hit.label.y}`;
                if (nextKey === hoveredKeyRef.current) return;
                const netObj = (netlistRef.current?.nets || []).find((n) => netNamesMatch(n.name, rawName));
                if (setHoveredItem({ type: 'label', title: formatNetDisplayName(netObj || rawName), x: res.px, y: res.py, label: res.hit.label }, nextKey)) {
                    scheduleDraw(false);
                }
                return;
            }
            if (res.hit.type === 'wire') {
                const rawName = res.hit.cluster.netName || `Net-${res.hit.cluster.id}`;
                const nextKey = `wire:${res.hit.cluster.id}:${rawName}`;
                if (nextKey === hoveredKeyRef.current) return;
                const netObj = (netlistRef.current?.nets || []).find((n) => netNamesMatch(n.name, rawName));
                if (setHoveredItem({ type: 'wire', title: formatNetDisplayName(netObj || rawName), x: res.px, y: res.py, cluster: res.hit.cluster }, nextKey)) {
                    scheduleDraw(false);
                }
                return;
            }
            if (res.hit.type === 'component') {
                const nextKey = `comp:${res.hit.sym.reference}`;
                if (nextKey === hoveredKeyRef.current) return;
                const isPower = Boolean(res.hit.sym.isPower || res.hit.sym.reference.startsWith('#'));
                const title = isPower && res.hit.sym.value
                    ? `${res.hit.sym.value} · ${res.hit.sym.reference}`
                    : res.hit.sym.value
                      ? `${res.hit.sym.reference} · ${res.hit.sym.value}`
                      : res.hit.sym.reference;
                if (setHoveredItem({ type: 'component', title, x: res.px, y: res.py, sym: res.hit.sym }, nextKey)) {
                    scheduleDraw(false);
                }
                return;
            }
        },
        [cad, containerRef, handlers, isSnipLocked, loader, scheduleDraw, viewMode, vpRef]
    );

    const handleCanvasClick = useCallback(
        (e: React.MouseEvent<HTMLDivElement>) => {
            const down = pointerDownPosRef.current;
            pointerDownPosRef.current = null;
            if (!down || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 5) return;
            const res = resolveSchematicCursorHit({
                clientX: e.clientX, clientY: e.clientY, container: containerRef.current,
                hasAsset: Boolean(loader.assetRef.current), vp: vpRef.current,
                clipViewBox: activeBlockViewBoxRef.current,
                clusters: loader.currentSheetWiresRef.current.clusters,
                primitivesMap: loader.currentSheetPrimitivesRef.current,
                symbolsMap: loader.currentSheetSymbolsRef.current,
                labels: loader.currentSheetGraphRef.current?.labels,
            });
            if (!res) return;
            if (res.hit?.type === 'label') {
                const rawTarget = res.hit.label.name;
                const canonicalNet = (netlistRef.current?.nets || []).find((n) => netNamesMatch(n.name, rawTarget))?.name || rawTarget;
                if (netNamesMatch(selectedNet, canonicalNet)) {
                    lastClickedWorldPosRef.current = null;
                    selectNet(null);
                    setSelectedAnchorPos(null);
                } else {
                    suppressAutoFocusRef.current = { ref: null, net: canonicalNet };
                    lastClickedWorldPosRef.current = { x: res.hit.label.x, y: res.hit.label.y };
                    selectRef(null);
                    selectNet(canonicalNet);
                    setSelectedAnchorPos({ x: res.px, y: res.py });
                }
                return;
            }
            if (res.hit?.type === 'wire') {
                const rawTarget = res.hit.cluster.netName || `Net-${res.hit.cluster.id}`;
                const canonicalNet = (netlistRef.current?.nets || []).find((n) => netNamesMatch(n.name, rawTarget))?.name || rawTarget;
                if (netNamesMatch(selectedNet, canonicalNet)) {
                    lastClickedWorldPosRef.current = null;
                    selectNet(null);
                    setSelectedAnchorPos(null);
                } else {
                    suppressAutoFocusRef.current = { ref: null, net: canonicalNet };
                    lastClickedWorldPosRef.current = { x: res.wx, y: res.wy };
                    selectRef(null);
                    selectNet(canonicalNet);
                    setSelectedAnchorPos({ x: res.px, y: res.py });
                }
                return;
            }
            if (res.hit?.type === 'component') {
                if (selectedRef?.toUpperCase() === res.hit.sym.reference.toUpperCase()) {
                    selectRef(null);
                    setSelectedAnchorPos(null);
                } else {
                    suppressAutoFocusRef.current = { ref: res.hit.sym.reference.toUpperCase(), net: null };
                    lastClickedWorldPosRef.current = null;
                    selectNet(null);
                    selectRef(res.hit.sym.reference);
                    setSelectedAnchorPos({ x: res.px, y: res.py });
                }
                return;
            }
            if (selectedRef || selectedNet) {
                lastClickedWorldPosRef.current = null;
                selectRef(null);
                selectNet(null);
                setSelectedAnchorPos(null);
            }
        },
        [cad, containerRef, loader, selectNet, selectRef, selectedNet, selectedRef, vpRef]
    );

    const toggleSpotlight = useCallback(() => {
        setSpotlight((prev) => {
            const next = !prev;
            spotlightRef.current = next;
            scheduleDraw(false);
            return next;
        });
    }, [scheduleDraw]);

    const netOccurrences = useMemo(() => {
        if (!selectedNet) return [];
        const labels = loader.currentSheetGraphRef.current?.labels;
        const clusters = loader.currentSheetWiresRef?.current?.clusters;
        const pins = loader.currentSheetNetPinsRef?.current;
        return resolveNetOccurrencesOnSheet(selectedNet, labels, clusters, pins);
    }, [selectedNet, loader.sheetReadyToken]);

    useEffect(() => {
        const curOcc = netOccurrences[activeNetIndex] || (netOccurrences.length > 0 ? netOccurrences[0] : null);
        activeNetPointRef.current = curOcc ? { x: curOcc.x, y: curOcc.y } : null;
        scheduleDraw(false);
    }, [netOccurrences, activeNetIndex, scheduleDraw]);

    useEffect(() => {
        if (!selectedNet) {
            setActiveNetIndex(0);
            lastClickedWorldPosRef.current = null;
            return;
        }
        if (netOccurrences.length > 0) {
            const clickWorld = lastClickedWorldPosRef.current;
            lastClickedWorldPosRef.current = null;
            if (clickWorld) {
                let closestIdx = 0;
                let closestDist = Infinity;
                netOccurrences.forEach((occ, idx) => {
                    const d = Math.hypot(occ.x - clickWorld.x, occ.y - clickWorld.y);
                    if (d < closestDist) {
                        closestDist = d;
                        closestIdx = idx;
                    }
                });
                setActiveNetIndex(closestIdx);
            } else {
                setActiveNetIndex(0);
            }
        }
    }, [selectedNet, netOccurrences]);

    const handleStepNetOccurrence = useCallback(
        (direction: -1 | 1) => {
            if (!selectedNet || netOccurrences.length <= 1) return;
            const total = netOccurrences.length;
            const nextIndex = (activeNetIndex + direction + total) % total;
            setActiveNetIndex(nextIndex);
            const target = netOccurrences[nextIndex];
            if (target && containerRef.current) {
                revealWorldPoint(target.x, target.y);
                const fitted = Math.max(vpRef.current.fittedScale, 1e-4);
                const curScale = vpRef.current.scale;
                const targetScale =
                    curScale < fitted * 2.4
                        ? fitted * 3.2
                        : curScale > fitted * 6.5
                          ? fitted * 5.0
                          : curScale;
                animateTo(target.x, target.y, targetScale, 280);
                const w = containerRef.current.clientWidth || 800;
                const h = containerRef.current.clientHeight || 600;
                setSelectedAnchorPos({ x: w / 2, y: h / 2 });
                scheduleDraw(false);
            }
        },
        [selectedNet, netOccurrences, activeNetIndex, revealWorldPoint, animateTo, scheduleDraw, vpRef, containerRef]
    );

    const updateAnchorPos = useCallback(() => {
        if (!containerRef.current) {
            setSelectedAnchorPos(null);
            return;
        }
        if (selectedRef) {
            const syms = loaderRefs.current?.currentSheetSymbolsRef.current.get(selectedRef.toUpperCase());
            const sym = syms?.[0];
            if (sym) {
                const vp = vpRef.current;
                const w = containerRef.current.clientWidth || 800;
                const h = containerRef.current.clientHeight || 600;
                const sx = w / 2 + (sym.cx - vp.cx) * vp.scale;
                const sy = h / 2 + (sym.cy - vp.cy) * vp.scale;
                setSelectedAnchorPos({ x: sx, y: sy });
            }
            return;
        }
        if (selectedNet && netOccurrences.length > 0) {
            const occ = netOccurrences[activeNetIndex] || netOccurrences[0];
            if (occ) {
                const vp = vpRef.current;
                const w = containerRef.current.clientWidth || 800;
                const h = containerRef.current.clientHeight || 600;
                const sx = w / 2 + (occ.x - vp.cx) * vp.scale;
                const sy = h / 2 + (occ.y - vp.cy) * vp.scale;
                setSelectedAnchorPos({ x: sx, y: sy });
            }
            return;
        }
        setSelectedAnchorPos(null);
    }, [selectedRef, selectedNet, netOccurrences, activeNetIndex]);

    useEffect(() => {
        updateAnchorPos();
    }, [selectedRef, selectedNet, activeNetIndex, updateAnchorPos]);

    useEffect(() => {
        if (!dragging) {
            updateAnchorPos();
        }
    }, [dragging, updateAnchorPos]);

    const isPendingSchematic =
        loader.isLoadingSheet || isRendering || isDetectingProject || Boolean(activeSvgPath) ||
        (Boolean(project?.root_sch_path) && schematicSvgs.length === 0 && !lastError);
    const effectiveSchError = loader.loadError || (!loader.hasAsset && !isPendingSchematic ? lastError : null);

    const cursorClass = cad.activeTool !== 'select'
        ? 'cursor-crosshair'
        : dragging ? 'cursor-grabbing' : hoveredItem ? 'cursor-pointer' : 'cursor-grab';

    return (
        <div
            ref={containerRef}
            onMouseDown={(e) => {
                pointerDownPosRef.current = e.button === 0 ? { x: e.clientX, y: e.clientY } : null;
                const consumed = viewMode !== 'cards' && !isSnipLocked && cad.onCadMouseDown(e);
                if (!consumed) handlers.onMouseDown(e);
            }}
            onMouseMove={handleMouseMove}
            onMouseUp={(e) => {
                handlers.onMouseMove(e);
                const cadActed = viewMode !== 'cards' && !isSnipLocked && cad.onCadMouseUp();
                handlers.onMouseUp();
                if (e.button === 0 && !cadActed && cad.activeToolRef.current === 'select') handleCanvasClick(e);
                else pointerDownPosRef.current = null;
            }}
            onMouseLeave={() => {
                handlers.onMouseLeave();
                updateViewportMeta({ cursorXMm: null, cursorYMm: null, cursorSnapLabel: null });
                if (hoveredItemRef.current) { setHoveredItem(null); scheduleDraw(false); }
            }}
            onContextMenu={(e) => {
                if (viewMode !== 'cards' && !isSnipLocked && cad.cancelActiveToolOrRoute()) {
                    e.preventDefault();
                }
            }}
            onDoubleClick={(e) => {
                if (e.target === canvasRef.current && loader.assetRef.current) {
                    fitToContent(activeBlockViewBoxRef.current || loader.assetRef.current.viewBox, true);
                }
            }}
            className={`relative flex-1 min-w-0 h-full overflow-hidden bg-panel select-none touch-none ${cursorClass}`}
        >
            <canvas ref={canvasRef} className={viewMode === 'cards' ? 'hidden' : 'block w-full h-full touch-none [will-change:transform]'} />
            {viewMode === 'cards' && loader.hasAsset && loader.assetRef.current && (
                <SchematicBlockCardsStrip
                    asset={loader.assetRef.current}
                    paperMm={paperMm}
                    blocks={blocks}
                    activeBlockIndex={activeBlockIndex}
                    onFocusBlock={(idx) => applyBlockFocus('block', idx, false)}
                />
            )}
            {viewMode !== 'cards' && loader.hasAsset && !isSnipLocked && (
                <SchematicCadToolbar
                    activeTool={cad.activeTool}
                    showGrid={showGrid}
                    onToggleGrid={() => {
                        const next = !showGrid;
                        setShowGrid(next);
                        showGridRef.current = next;
                        setGridStyle('dots');
                        gridStyleRef.current = 'dots';
                        setGridStepMm(KICAD_SCHEMATIC_GRID_MM);
                        gridStepMmRef.current = KICAD_SCHEMATIC_GRID_MM;
                        localStorage.setItem('arc-schematic-grid', next ? 'on' : 'off');
                        localStorage.setItem('arc-schematic-grid-style', 'dots');
                        localStorage.setItem('arc-schematic-grid-step', String(KICAD_SCHEMATIC_GRID_MM));
                        scheduleDraw(true);
                    }}
                    selectedRef={selectedRef}
                    canDeleteSelection={Boolean(selectedRef || cad.selectedWire || cad.selectedLabel)}
                    canRotateSelection={Boolean(selectedRef || cad.selectedLabel)}
                    undoCount={cad.undoCount}
                    redoCount={cad.redoCount}
                    canUndo={cad.canUndo}
                    canRedo={cad.canRedo}
                    currentVersionTag={cad.gitHistoryState?.current_tag ?? null}
                    currentVersionDateLabel={cad.gitHistoryState?.current_date_label ?? null}
                    undoTargetTag={cad.gitHistoryState?.undo_target_tag ?? null}
                    redoTargetTag={cad.gitHistoryState?.redo_target_tag ?? null}
                    isGitPanelOpen={Boolean(isInspectorOpen && inspectorTab === 'git')}
                    onToggleGitPanel={project?.project_root ? handleToggleGitPanel : undefined}
                    statusToast={cad.statusToast}
                    labelDialog={cad.labelDialog}
                    onSelectTool={cad.setActiveTool}
                    onUndo={cad.handleUndo}
                    onRedo={cad.handleRedo}
                    onRotateSelected={cad.handleRotateSelected}
                    onMirrorSelected={cad.handleMirrorSelected}
                    onDeleteSelected={cad.handleDeleteSelected}
                    onCancelLabel={() => cad.setLabelDialog(null)}
                    onConfirmLabel={cad.confirmLabelDialog}
                />
            )}
            {effectiveSchError ? (
                <div className="absolute inset-0 flex items-center justify-center text-[13px] text-[#F87171] pointer-events-none px-6 text-center">{effectiveSchError}</div>
            ) : isPendingSchematic && !loader.hasAsset ? (
                <EcadLoadingOverlay label="Schematic" kind="schematic" />
            ) : !loader.hasAsset ? (
                <div className="absolute inset-0 flex items-center justify-center text-[13px] text-text-secondary pointer-events-none">No schematic sheet</div>
            ) : null}

            <SchematicViewerHud
                containerWidth={containerRef.current?.clientWidth || 800}
                containerHeight={containerRef.current?.clientHeight || 600}
                selectedAnchorPos={selectedAnchorPos}
                spotlight={spotlight}
                onToggleSpotlight={toggleSpotlight}
                dragging={dragging}
                hasAsset={loader.hasAsset}
                hoveredItem={hoveredItem}
                selectedRef={selectedRef}
                selectedNet={selectedNet}
                selectedNetOccurrencesCount={netOccurrences.length}
                activeNetOccurrenceIndex={activeNetIndex}
                onStepNetOccurrence={handleStepNetOccurrence}
                selectedCompValue={selectedCompValue}
                project={project}
                netlist={netlist}
                zoomLabelRef={zoomLabelRef}
                sheetItems={sheetItems}
                safeSheetIdx={safeSheetIdx}
                totalSheets={totalSheets}
                blocks={blocks}
                viewMode={viewMode}
                activeBlockIndex={activeBlockIndex}
                onSelectRef={selectRef}
                onSelectNet={selectNet}
                onSetActiveTab={setActiveTab}
                onSetActiveSheetIndex={setActiveSheetIndex}
                onSelectFullSheet={() => applyBlockFocus('sheet', null, false)}
                onSelectBlock={(idx) => applyBlockFocus('block', idx, false)}
                onToggleCardsView={() =>
                    applyBlockFocus(
                        viewMode === 'sheet' ? 'cards' : 'sheet',
                        viewMode === 'sheet' ? activeBlockIndex : null,
                        false
                    )
                }
                onShowAllBlocks={() => applyBlockFocus('cards', activeBlockIndex, false)}
                onStepTarget={handleStepTarget}
                onZoomBy={zoomBy}
                onFit={() => {
                    if (loader.assetRef.current) fitToContent(activeBlockViewBoxRef.current || loader.assetRef.current.viewBox, true);
                }}
                onMenuOpenChange={setIsDockMenuOpen}
            />
        </div>
    );
};

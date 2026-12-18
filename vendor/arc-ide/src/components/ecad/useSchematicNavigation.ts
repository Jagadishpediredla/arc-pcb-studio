import { useEffect, useRef } from 'react';
import type { EcadNetlistData, EcadProjectInfo } from '../../stores/ecad/ecadTypes';
import { EcadCameraCommand, EcadCameraTelemetry, registerEcadViewerController } from './ecadCameraBridge';
import { computeSchematicNetFocusTarget } from './ecadNetUtils';
import { netNamesMatch } from './ecadSchTypes';
import { getClustersForNet } from './schematicCanvasRenderer';
import type { SvgViewBox } from './svgCanvasUtils';
import type { CanvasViewportState } from './useCanvasViewport';
import type { useSchematicSheetLoader } from './useSchematicSheetLoader';

interface UseSchematicNavigationArgs {
    isActive: boolean;
    fitSignal: number;
    project: EcadProjectInfo | null;
    netlist: EcadNetlistData | null;
    schematicSvgs: string[];
    safeSheetIdx: number;
    totalSheets: number;
    selectedRef: string | null;
    selectedNet: string | null;
    selectedRefRef: React.MutableRefObject<string | null>;
    containerRef: React.RefObject<HTMLDivElement | null>;
    vpRef: React.MutableRefObject<CanvasViewportState>;
    loader: ReturnType<typeof useSchematicSheetLoader>;
    setActiveSheetIndex: (idx: number) => void;
    fitToContent: (vb: SvgViewBox, animate?: boolean) => void;
    animateTo: (cx: number, cy: number, scale: number, durationMs?: number) => void;
    zoomBy: (factor: number) => void;
    scheduleDraw: (immediate?: boolean) => void;
    flushDraw: () => void;
    onClearCrisp: () => void;
    activeBlockViewBoxRef?: React.MutableRefObject<SvgViewBox | null>;
    onResetBlockFocus?: () => void;
    onRevealWorldPoint?: (wx: number, wy: number) => void;
    suppressAutoFocusRef?: React.MutableRefObject<{ ref: string | null; net: string | null }>;
}

export function useSchematicNavigation({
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
    onClearCrisp,
    activeBlockViewBoxRef,
    onResetBlockFocus,
    onRevealWorldPoint,
    suppressAutoFocusRef,
}: UseSchematicNavigationArgs) {
    const prevIsActiveRef = useRef<boolean>(isActive);
    const loaderRef = useRef(loader);
    loaderRef.current = loader;
    const onRevealWorldPointRef = useRef(onRevealWorldPoint);
    onRevealWorldPointRef.current = onRevealWorldPoint;
    const onResetBlockFocusRef = useRef(onResetBlockFocus);
    onResetBlockFocusRef.current = onResetBlockFocus;
    const lastAutoFocusedRef = useRef<string | null>(null);
    const lastAutoFocusedNetRef = useRef<string | null>(null);

    useEffect(() => {
        const onPrepareCapture = (ev: Event) => {
            const detail = (ev as CustomEvent)?.detail;
            if (!isActive && detail?.tab !== 'schematic') return;
            const asset = loaderRef.current.assetRef.current;
            const c = containerRef.current;
            if (asset && c && c.clientWidth > 0 && c.clientHeight > 0 && vpRef.current.fittedScale === 1) {
                fitToContent(asset.viewBox, false);
            }
            flushDraw();
        };
        window.addEventListener('ecad-prepare-capture', onPrepareCapture);
        return () => window.removeEventListener('ecad-prepare-capture', onPrepareCapture);
    }, [isActive, flushDraw, containerRef, vpRef, fitToContent]);

    useEffect(() => {
        const getTelemetry = (): EcadCameraTelemetry => ({
            tab: 'schematic',
            cx: Math.round(vpRef.current.cx * 100) / 100,
            cy: Math.round(vpRef.current.cy * 100) / 100,
            zoom_pct: Math.round((vpRef.current.scale / Math.max(vpRef.current.fittedScale, 1e-6)) * 100),
            focused_ref: selectedRefRef.current,
        });
        registerEcadViewerController('schematic', {
            isReady: () => Boolean(loaderRef.current.assetRef.current),
            getTelemetry,
            flushRender: flushDraw,
            applyCamera: (cmd: EcadCameraCommand) => {
                const lr = loaderRef.current;
                const asset = lr.assetRef.current;
                const c = containerRef.current;
                if (!asset) return getTelemetry();
                if (cmd.fit) {
                    onResetBlockFocusRef.current?.();
                    fitToContent(asset.viewBox, cmd.animate !== false);
                    if (cmd.animate === false) flushDraw();
                    return getTelemetry();
                }
                if (Array.isArray(cmd.bounds_mm) && cmd.bounds_mm.length === 4) {
                    onResetBlockFocusRef.current?.();
                    const [bx1, by1, bx2, by2] = cmd.bounds_mm;
                    const scaleX =
                        Array.isArray(cmd.paper_mm) && cmd.paper_mm[0] > 0
                            ? asset.viewBox.width / cmd.paper_mm[0]
                            : 1;
                    const scaleY =
                        Array.isArray(cmd.paper_mm) && cmd.paper_mm[1] > 0
                            ? asset.viewBox.height / cmd.paper_mm[1]
                            : 1;
                    const x1 = asset.viewBox.minX + Math.min(bx1, bx2) * scaleX;
                    const y1 = asset.viewBox.minY + Math.min(by1, by2) * scaleY;
                    const x2 = asset.viewBox.minX + Math.max(bx1, bx2) * scaleX;
                    const y2 = asset.viewBox.minY + Math.max(by1, by2) * scaleY;
                    const cw = Math.max(c?.clientWidth || 896, 64);
                    const ch = Math.max(c?.clientHeight || 640, 64);
                    const boxW = Math.max(x2 - x1, asset.viewBox.width * 0.08);
                    const boxH = Math.max(y2 - y1, asset.viewBox.height * 0.08);
                    const pad = 1.08;
                    const targetScale = Math.max(
                        vpRef.current.fittedScale * 0.9,
                        Math.min(vpRef.current.fittedScale * 14, Math.min(cw / (boxW * pad), ch / (boxH * pad)))
                    );
                    animateTo((x1 + x2) * 0.5, (y1 + y2) * 0.5, targetScale, cmd.animate === false ? 0 : 280);
                    if (cmd.animate === false) flushDraw();
                    return getTelemetry();
                }
                const refKey = cmd.ref?.trim().toUpperCase();
                if (refKey) {
                    const hits = lr.currentSheetSymbolsRef.current.get(refKey);
                    if (hits && hits.length > 0) {
                        onResetBlockFocusRef.current?.();
                        const target = hits[0]!;
                        const cw = Math.max(c?.clientWidth || 800, 64);
                        const ch = Math.max(c?.clientHeight || 600, 64);
                        const zoomMult = Math.max(0.25, Math.min(8, Number(cmd.zoom) || 1));
                        const surr = Math.max(0.45, Math.min(4, Number(cmd.surroundings) || 1));
                        const boxW = Math.max(target.width, asset.viewBox.width * 0.08);
                        const boxH = Math.max(target.height, asset.viewBox.height * 0.08);
                        const tightScale = Math.min(cw / (boxW * 4.0 * surr), ch / (boxH * 4.0 * surr)) * zoomMult;
                        const targetScale = Math.max(vpRef.current.fittedScale * 1.4, Math.min(vpRef.current.fittedScale * 10, tightScale));
                        animateTo(target.cx, target.cy, targetScale, cmd.animate === false ? 0 : 320);
                        if (cmd.animate === false) flushDraw();
                        return getTelemetry();
                    }
                    const otherSheet = (project?.sch_symbols || []).find((s) => s.reference.toUpperCase() === refKey && s.sheet_index !== safeSheetIdx);
                    if (otherSheet && otherSheet.sheet_index < schematicSvgs.length) setActiveSheetIndex(otherSheet.sheet_index);
                }
                const netKey = cmd.net?.trim();
                if (netKey && !refKey) {
                    const matchedClusters = getClustersForNet(lr.currentSheetWiresRef.current.clusters, netKey);
                    const sheetLabels = lr.currentSheetGraphRef.current?.labels || [];
                    const focus = computeSchematicNetFocusTarget(
                        netKey,
                        sheetLabels,
                        matchedClusters,
                        lr.currentSheetNetPinsRef.current,
                        asset.viewBox
                    );
                    if (focus) {
                        onRevealWorldPointRef.current?.(focus.cx, focus.cy);
                        const cw = Math.max(c?.clientWidth || 800, 64);
                        const ch = Math.max(c?.clientHeight || 600, 64);
                        const fitted = vpRef.current.fittedScale;
                        const zoomMult = Math.max(0.25, Math.min(8, Number(cmd.zoom) || 1));
                        const baseScale = focus.isPointFocus
                            ? fitted * 3.2
                            : Math.min(cw / (Math.max(focus.spanX, 12) * 2.6), ch / (Math.max(focus.spanY, 12) * 2.6));
                        const targetScale = Math.max(fitted * 1.6, Math.min(fitted * 6.0, baseScale * zoomMult));
                        animateTo(focus.cx, focus.cy, targetScale, cmd.animate === false ? 0 : 320);
                        if (cmd.animate === false) flushDraw();
                        return getTelemetry();
                    }
                }
                if (typeof cmd.zoom === 'number' && cmd.zoom > 0) {
                    zoomBy(cmd.zoom);
                    if (cmd.animate === false) flushDraw();
                }
                return getTelemetry();
            },
        });
        return () => registerEcadViewerController('schematic', null);
    }, [animateTo, containerRef, fitToContent, flushDraw, project, safeSheetIdx, schematicSvgs.length, selectedRefRef, setActiveSheetIndex, vpRef, zoomBy]);

    useEffect(() => {
        const wasActive = prevIsActiveRef.current;
        prevIsActiveRef.current = isActive;
        const hasPendingExternalFocus =
            (Boolean(selectedRef) && lastAutoFocusedRef.current !== selectedRef?.toUpperCase()) ||
            (Boolean(selectedNet) && lastAutoFocusedNetRef.current !== selectedNet);
        if (!wasActive && isActive && loaderRef.current.assetRef.current && !hasPendingExternalFocus) {
            requestAnimationFrame(() => {
                const asset = loaderRef.current.assetRef.current;
                if (asset) {
                    fitToContent(activeBlockViewBoxRef?.current || asset.viewBox, false);
                }
            });
        }
    }, [activeBlockViewBoxRef, isActive, fitToContent, selectedRef, selectedNet]);

    useEffect(() => {
        selectedRefRef.current = selectedRef;
        if (!selectedRef) {
            lastAutoFocusedRef.current = null;
            scheduleDraw(false);
            return;
        }
        const upper = selectedRef.toUpperCase();
        // Direct clicks on the schematic canvas highlight in place without jarring camera jumps
        if (suppressAutoFocusRef?.current.ref === upper) {
            suppressAutoFocusRef.current.ref = null;
            lastAutoFocusedRef.current = upper;
            scheduleDraw(false);
            return;
        }
        if (lastAutoFocusedRef.current === upper) {
            scheduleDraw(false);
            return;
        }
        const lr = loaderRef.current;
        const asset = lr.assetRef.current;
        const localHits = lr.currentSheetSymbolsRef.current.get(upper);
        if (localHits && localHits.length > 0 && asset) {
            if (!isActive) {
                scheduleDraw(false);
                return;
            }
            lastAutoFocusedRef.current = upper;
            const target = localHits[0]!;
            onRevealWorldPointRef.current?.(target.cx, target.cy);
            const c = containerRef.current;
            const cw = Math.max(c?.clientWidth || 800, 64);
            const ch = Math.max(c?.clientHeight || 600, 64);
            const fitted = vpRef.current.fittedScale;
            const boxW = Math.max(target.width, asset.viewBox.width * 0.06);
            const boxH = Math.max(target.height, asset.viewBox.height * 0.06);
            const fitScale = Math.min(cw / (boxW * 3.0), ch / (boxH * 3.0));
            const targetScale = Math.max(fitted * 1.5, Math.min(fitted * 5.5, fitScale));
            animateTo(target.cx, target.cy, targetScale, 320);
            return;
        }
        const otherSheetSym = (project?.sch_symbols || []).find((s) => s.reference.toUpperCase() === upper && s.sheet_index !== safeSheetIdx);
        if (otherSheetSym && otherSheetSym.sheet_index < schematicSvgs.length) {
            setActiveSheetIndex(otherSheetSym.sheet_index);
            return;
        }
        for (const [sheetIdx, labelMap] of lr.allSheetsRefLabelsRef.current.entries()) {
            if (sheetIdx !== safeSheetIdx && labelMap.has(upper)) {
                setActiveSheetIndex(sheetIdx);
                return;
            }
        }
        scheduleDraw(false);
    }, [selectedRef, loader.sheetReadyToken, safeSheetIdx, project, schematicSvgs.length, setActiveSheetIndex, animateTo, scheduleDraw, vpRef, isActive, selectedRefRef, containerRef, suppressAutoFocusRef]);

    useEffect(() => {
        const lr = loaderRef.current;
        if (!selectedNet) {
            lastAutoFocusedNetRef.current = null;
            scheduleDraw(false);
            return;
        }
        // Direct clicks on net labels or wires highlight the net in place without teleporting the camera
        if (netNamesMatch(suppressAutoFocusRef?.current.net, selectedNet)) {
            suppressAutoFocusRef!.current.net = null;
            lastAutoFocusedNetRef.current = selectedNet;
            scheduleDraw(false);
            return;
        }
        if (lastAutoFocusedNetRef.current === selectedNet) {
            scheduleDraw(false);
            return;
        }
        const asset = lr.assetRef.current;
        if (lr.hasAsset && asset) {
            const onCurrentSheet = getClustersForNet(lr.currentSheetWiresRef.current.clusters, selectedNet);
            const sheetLabels = lr.currentSheetGraphRef.current?.labels || [];
            const focus = computeSchematicNetFocusTarget(
                selectedNet,
                sheetLabels,
                onCurrentSheet,
                lr.currentSheetNetPinsRef.current,
                asset.viewBox
            );

            if (focus) {
                if (!isActive) {
                    scheduleDraw(false);
                    return;
                }
                lastAutoFocusedNetRef.current = selectedNet;
                onRevealWorldPointRef.current?.(focus.cx, focus.cy);

                const c = containerRef.current;
                const cw = Math.max(c?.clientWidth || 800, 64);
                const ch = Math.max(c?.clientHeight || 600, 64);
                const fitted = vpRef.current.fittedScale;

                let targetScale: number;
                if (focus.isPointFocus) {
                    const curScale = vpRef.current.scale;
                    targetScale =
                        curScale >= fitted * 2.4 && curScale <= fitted * 5.5
                            ? curScale
                            : Math.max(fitted * 2.6, Math.min(fitted * 4.5, fitted * 3.2));
                } else {
                    const boxScale = Math.min(
                        cw / (Math.max(focus.spanX, 12) * 2.6),
                        ch / (Math.max(focus.spanY, 12) * 2.6)
                    );
                    targetScale = Math.max(fitted * 1.8, Math.min(fitted * 5.0, boxScale));
                }

                animateTo(focus.cx, focus.cy, targetScale, 320);
                return;
            } else if (totalSheets > 1) {
                const netObj = (netlist?.nets || []).find((n) => netNamesMatch(n.name, selectedNet));
                for (const nd of netObj?.nodes || []) {
                    const sym = (project?.sch_symbols || []).find(
                        (s) => s.reference.toUpperCase() === nd.ref_des.toUpperCase() && s.sheet_index !== safeSheetIdx
                    );
                    if (sym && sym.sheet_index < totalSheets) {
                        setActiveSheetIndex(sym.sheet_index);
                        return;
                    }
                }
            }
        }
        scheduleDraw(false);
    }, [
        activeBlockViewBoxRef,
        animateTo,
        containerRef,
        isActive,
        loader.hasAsset,
        loader.sheetReadyToken,
        netlist,
        project,
        safeSheetIdx,
        scheduleDraw,
        selectedNet,
        setActiveSheetIndex,
        suppressAutoFocusRef,
        totalSheets,
        vpRef,
    ]);

    useEffect(() => {
        const asset = loader.assetRef.current;
        if (asset && fitSignal > 0) {
            onClearCrisp();
            fitToContent(activeBlockViewBoxRef?.current || asset.viewBox, true);
        }
    }, [activeBlockViewBoxRef, fitSignal, fitToContent, loader.assetRef, onClearCrisp]);
}

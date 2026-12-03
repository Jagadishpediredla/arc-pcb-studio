import { useEcadStore } from '../../stores/ecadStore';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import type { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type { EcadNetlistData, EcadProjectInfo, PcbPlacementDensityMode, PcbPlacementSideMode } from '../../stores/ecad/ecadTypes';
import { applyCad3dNavMode, type Cad3dNavMode } from '../../utils/cad3dNavigation';
import type { DynamicPartGroupEntry, PcbBoardToWorldTransform } from './pcb3dChoreography';
import { resolvePlacementAntiCollision } from './pcb3dAntiCollision';
import {
    computeFigmaAlignmentMoves,
    computeMagneticEdgeFlushSnap,
    computeSmartAlignmentGuides,
    detectFootprintCollisions,
    normalizeDeg,
    type Pcb3dAlignmentMode,
    type Pcb3dFootprintMove,
    type Pcb3dGridStepMm,
    type Pcb3dLockSide,
    type Pcb3dSmartGuide,
    roundMm,
    snapToGridMm,
    worldToBoardMm,
} from './pcb3dPlacementEngine';
import {
    applyLiveFootprintPosesTo3dScene,
    clearLiveDragFootprintProxies,
    computeBoardBoundsMmFromSubstrate,
    disposeThreeGroupChildren,
    type InitialAndCurrentPose,
    rebuildPlacementGuidesAndAirwires,
    rebuildPlacementSurfaceGrid,
    syncLiveDragFootprintProxies,
} from './pcb3dPlacementOverlays';
import {
    computeEqualGapSpacingGuides,
    computePadLevelRatsnest,
    type EqualGapGuide,
} from './pcb3dRatsnestMath';
import {
    computePostGlbReloadReconciliationMoves,
    type BakedGlbPoseSnapshot,
} from './pcb3dMarqueeSelection';
import { usePcb3dPlacementHistory } from './usePcb3dPlacementHistory';

export interface UsePcb3dPlacementControllerParams {
    isActive: boolean;
    isSnipLocked: boolean;
    project: EcadProjectInfo | null;
    netlist: EcadNetlistData | null;
    selectedRef: string | null;
    selectRef: (ref: string | null) => void;
    pcbPlacementDirty: boolean;
    isRoutingDeferredPcb: boolean;
    commitPcb3dFootprintMoves: (
        moves: readonly Pcb3dFootprintMove[],
        options?: { immediateDiskFlush?: boolean; skipGlbRebake?: boolean; autoIncrementalRoute?: boolean }
    ) => Promise<void>;
    autoArrangePcb3d: (options?: {
        scopeRefs?: string[];
        lockedRefs?: string[];
        sideMode?: PcbPlacementSideMode;
        densityMode?: PcbPlacementDensityMode;
    }) => Promise<readonly Pcb3dFootprintMove[] | null>;
    runDeferredPcbRouting: (options?: { stayIn3d?: boolean }) => Promise<boolean>;
    navMode: Cad3dNavMode;
    modelReadyToken: number;
    sceneRef: React.MutableRefObject<THREE.Scene | null>;
    cameraRef: React.MutableRefObject<THREE.PerspectiveCamera | null>;
    controlsRef: React.MutableRefObject<OrbitControls | null>;
    substrateBoxRef: React.MutableRefObject<THREE.Box3 | null>;
    boundsRef: React.MutableRefObject<{ center: THREE.Vector3; radius: number; substrateMidY: number } | null>;
    boardToWorldRef: React.MutableRefObject<PcbBoardToWorldTransform | null>;
    dynamicPartGroupsRef: React.MutableRefObject<Map<string, DynamicPartGroupEntry>>;
    componentBoxesRef: React.MutableRefObject<Map<string, THREE.Box3>>;
    componentHighlightGeosRef: React.MutableRefObject<Map<string, THREE.BufferGeometry>>;
    componentSidesRef: React.MutableRefObject<Map<string, 'top' | 'bottom'>>;
    animateCameraTo: (targetEnd: THREE.Vector3, posEnd: THREE.Vector3, durationMs?: number) => void;
    setActivePreset: (preset: 'iso' | 'top' | 'bottom' | null) => void;
    skipNextCameraFocusRef: React.MutableRefObject<boolean>;
    requestRenderRef: React.MutableRefObject<((interactive?: boolean) => void) | null>;
    onPosesMutated?: () => void;
    gitCanUndo?: boolean;
    gitCanRedo?: boolean;
    onGitUndo?: () => void;
    onGitRedo?: () => void;
    copperIndexRef?: React.MutableRefObject<import("./pcb3dNetCopperTrace").Pcb3dNetCopperIndex | null>;
}

export function usePcb3dPlacementController(params: UsePcb3dPlacementControllerParams) {
    const {
        isActive,
        isSnipLocked,
        project,
        netlist,
        selectedRef,
        selectRef,
        pcbPlacementDirty,
        commitPcb3dFootprintMoves,
        autoArrangePcb3d,
        navMode,
        modelReadyToken,
        sceneRef,
        cameraRef,
        controlsRef,
        substrateBoxRef,
        boundsRef,
        boardToWorldRef,
        dynamicPartGroupsRef,
        componentBoxesRef,
        componentHighlightGeosRef,
        componentSidesRef,
        animateCameraTo,
        setActivePreset,
        skipNextCameraFocusRef,
        requestRenderRef,
        onPosesMutated,
        gitCanUndo,
        gitCanRedo,
        onGitUndo,
        onGitRedo,
        copperIndexRef,
    } = params;

    const [lockSide, setLockSideState] = useState<Pcb3dLockSide>('free');
    const [gridStepMm, setGridStepMm] = useState<Pcb3dGridStepMm>(0.1);
    const [showGrid, setShowGrid] = useState<boolean>(true);
    const toggleShowGrid = useCallback(() => setShowGrid((prev) => !prev), []);
    const [multiSelectedRefs, setMultiSelectedRefs] = useState<string[]>([]);
    const [activeGuides, setActiveGuides] = useState<Pcb3dSmartGuide[]>([]);
    const [equalGapGuides, setEqualGapGuides] = useState<EqualGapGuide[]>([]);
    const [poseVersion, setPoseVersion] = useState(0);
    const [isAutoArranging, setIsAutoArranging] = useState(false);

    const lockSideRef = useRef<Pcb3dLockSide>('free');
    lockSideRef.current = lockSide;
    const gridStepMmRef = useRef<Pcb3dGridStepMm>(0.1);
    // Grid snapping is strictly enforced in the background even when visual grid lines are hidden.
    gridStepMmRef.current = gridStepMm;

    const poseMapRef = useRef<Map<string, InitialAndCurrentPose>>(new Map());
    const gridGroupRef = useRef<THREE.Group | null>(null);
    const overlayGroupRef = useRef<THREE.Group | null>(null);

    const effectiveSelectedRefs = useMemo(() => {
        const list: string[] = [];
        const seen = new Set<string>();
        if (selectedRef) {
            const up = selectedRef.trim().toUpperCase();
            seen.add(up);
            list.push(up);
        }
        for (const r of multiSelectedRefs) {
            const up = r.trim().toUpperCase();
            if (!seen.has(up)) {
                seen.add(up);
                list.push(up);
            }
        }
        return list;
    }, [selectedRef, multiSelectedRefs]);

    const effectiveSelectedRefsRef = useRef<string[]>([]);
    effectiveSelectedRefsRef.current = effectiveSelectedRefs;

    // Seed initial footprint poses whenever a new 3D GLB model finishes batching
    useEffect(() => {
        const map = new Map<string, InitialAndCurrentPose>();
        for (const fp of project?.pcb_footprints || []) {
            const key = fp.reference.trim().toUpperCase();
            const side: 'top' | 'bottom' = fp.side === 'bottom' ? 'bottom' : 'top';
            map.set(key, {
                initX: fp.x,
                initY: fp.y,
                initRot: fp.rotation || 0,
                initSide: side,
                curX: fp.x,
                curY: fp.y,
                curRot: fp.rotation || 0,
                curSide: side,
            });
        }
        poseMapRef.current = map;
    }, [modelReadyToken, project?.pcb_path]);

    // Ensure Three.js overlay groups exist in scene
    useEffect(() => {
        const scene = sceneRef.current;
        if (!scene) return;
        const gGroup = new THREE.Group();
        gGroup.name = '__arcPcb3dPlacementGrid__';
        const oGroup = new THREE.Group();
        oGroup.name = '__arcPcb3dPlacementOverlays__';
        scene.add(gGroup);
        scene.add(oGroup);
        gridGroupRef.current = gGroup;
        overlayGroupRef.current = oGroup;
        return () => {
            disposeThreeGroupChildren(gGroup);
            disposeThreeGroupChildren(oGroup);
            scene.remove(gGroup);
            scene.remove(oGroup);
            gridGroupRef.current = null;
            overlayGroupRef.current = null;
        };
    }, [modelReadyToken, sceneRef]);

    const boardBoundsMm = useMemo(
        () =>
            computeBoardBoundsMmFromSubstrate(
                substrateBoxRef.current,
                boardToWorldRef.current,
                project?.pcb_footprints || []
            ),
        [modelReadyToken, project?.pcb_footprints, substrateBoxRef, boardToWorldRef]
    );

    const activeSideForChecks: 'top' | 'bottom' = lockSide === 'bottom' ? 'bottom' : 'top';
    const collidingRefs = useMemo(
        () => detectFootprintCollisions(project?.pcb_footprints || [], activeSideForChecks, boardBoundsMm),
        [project?.pcb_footprints, activeSideForChecks, boardBoundsMm, poseVersion]
    );

    // Live pad-to-pad MST ratsnest wirelength (mm) for selected component(s)
    const liveAirwireLengthMm = useMemo(() => {
        if (effectiveSelectedRefs.length === 0 || !netlist?.nets || !project?.pcb_footprints?.length) {
            return null;
        }
        if (lockSide === 'free' && !pcbPlacementDirty) return null;
        const summary = computePadLevelRatsnest({
            footprints: project.pcb_footprints,
            netlist,
            activeRefs: effectiveSelectedRefs,
        });
        return summary.edges.length > 0 ? summary.totalLengthMm : null;
    }, [effectiveSelectedRefs, lockSide, netlist, pcbPlacementDirty, project?.pcb_footprints, poseVersion]);

    // Rebuild 3D surface grid
    useEffect(() => {
        const gGroup = gridGroupRef.current;
        if (!gGroup) return;
        rebuildPlacementSurfaceGrid({
            targetGroup: gGroup,
            lockSide,
            gridStepMm,
            boardBoundsMm,
            boardToWorld: boardToWorldRef.current,
        });
        requestRenderRef.current?.(false);
    }, [lockSide, showGrid, gridStepMm, boardBoundsMm, modelReadyToken, boardToWorldRef, requestRenderRef]);

    // Rebuild 3D alignment guides, equal-gap bars, multi-select/collision highlights & pad-level MST airwires
    useEffect(() => {
        const oGroup = overlayGroupRef.current;
        if (!oGroup) return;
        const ecadSt = useEcadStore.getState();
        if (ecadSt.autoLayoutProgress || ecadSt.liveBuildSnapshot) {
            disposeThreeGroupChildren(oGroup);
            requestRenderRef.current?.(false);
            return;
        }
        rebuildPlacementGuidesAndAirwires({
            targetGroup: oGroup,
            lockSide,
            guides: activeGuides,
            equalGapGuides,
            activeRefs: effectiveSelectedRefs,
            collidingRefs,
            boardToWorld: boardToWorldRef.current,
            componentBoxes: componentBoxesRef.current,
            componentHighlightGeometries: componentHighlightGeosRef.current,
            netlist,
            footprints: project?.pcb_footprints,
            placementDirty: pcbPlacementDirty,
            poseMap: poseMapRef.current,
            copperIndex: copperIndexRef?.current ?? null,
        });
        requestRenderRef.current?.(false);
    }, [
        lockSide,
        activeGuides,
        equalGapGuides,
        effectiveSelectedRefs,
        collidingRefs,
        netlist,
        project?.pcb_footprints,
        pcbPlacementDirty,
        modelReadyToken,
        poseVersion,
        boardToWorldRef,
        componentBoxesRef,
        componentHighlightGeosRef,
        requestRenderRef,
    ]);

    const handleChangeLockSide = useCallback(
        (nextSide: Pcb3dLockSide) => {
            setLockSideState(nextSide);
            lockSideRef.current = nextSide;
            setActiveGuides([]);
            setEqualGapGuides([]);

            const ctrl = controlsRef.current;
            const cam = cameraRef.current;
            const b = boundsRef.current;
            const sub = substrateBoxRef.current;
            if (!ctrl || !cam || !b) return;

            if (nextSide === 'free') {
                applyCad3dNavMode(ctrl, 'rotate');
                ctrl.enableRotate = true;
                requestRenderRef.current?.(false);
                return;
            }

            ctrl.enableRotate = false;
            ctrl.mouseButtons.LEFT = THREE.MOUSE.PAN;
            ctrl.mouseButtons.RIGHT = THREE.MOUSE.PAN;
            ctrl.touches.ONE = THREE.TOUCH.PAN;

            const spanX = sub && !sub.isEmpty() ? Math.max(sub.max.x - sub.min.x, b.radius) : b.radius * 1.6;
            const spanZ = sub && !sub.isEmpty() ? Math.max(sub.max.z - sub.min.z, b.radius) : b.radius * 1.2;
            const vFovRad = (cam.fov * Math.PI) / 180;
            const tanHalfV = Math.max(Math.tan(vFovRad * 0.5), 0.15);
            const tanHalfH = tanHalfV * Math.max(cam.aspect || 1.33, 0.5);
            const fitDist = Math.max((spanZ * 0.5) / tanHalfV, (spanX * 0.5) / tanHalfH, 0.025) * 1.18;

            const targetPos = new THREE.Vector3(
                b.center.x,
                nextSide === 'top' ? b.center.y + fitDist : b.center.y - fitDist,
                b.center.z + fitDist * 0.0004
            );
            setActivePreset(nextSide);
            animateCameraTo(b.center, targetPos, 340);
        },
        [animateCameraTo, boundsRef, cameraRef, controlsRef, navMode, requestRenderRef, setActivePreset, substrateBoxRef]
    );

    const applyMovesVisualOnly = useCallback(
        (moves: readonly Pcb3dFootprintMove[]) => {
            if (moves.length === 0) return;
            applyLiveFootprintPosesTo3dScene({
                moves,
                boardToWorld: boardToWorldRef.current,
                dynamicPartGroups: dynamicPartGroupsRef.current,
                componentBoxes: componentBoxesRef.current,
                componentHighlightGeometries: componentHighlightGeosRef.current,
                poseMap: poseMapRef.current,
                footprints: project?.pcb_footprints,
                componentSides: componentSidesRef.current,
            });
            setPoseVersion((v) => v + 1);
            requestRenderRef.current?.(true);
        },
        [
            boardToWorldRef,
            componentBoxesRef,
            componentHighlightGeosRef,
            componentSidesRef,
            dynamicPartGroupsRef,
            project?.pcb_footprints,
            requestRenderRef,
        ]
    );

    const applyMovesLiveAndCommit = useCallback(
        (moves: readonly Pcb3dFootprintMove[], immediateDiskFlush = true) => {
            if (moves.length === 0) return;
            applyLiveFootprintPosesTo3dScene({
                moves,
                boardToWorld: boardToWorldRef.current,
                dynamicPartGroups: dynamicPartGroupsRef.current,
                componentBoxes: componentBoxesRef.current,
                componentHighlightGeometries: componentHighlightGeosRef.current,
                poseMap: poseMapRef.current,
                footprints: project?.pcb_footprints,
                componentSides: componentSidesRef.current,
            });
            syncLiveDragFootprintProxies({
                activeRefs: moves.map((m) => m.reference),
                dynamicPartGroups: dynamicPartGroupsRef.current,
                boardToWorld: boardToWorldRef.current,
                poseMap: poseMapRef.current,
                footprints: project?.pcb_footprints,
            });
            setPoseVersion((v) => v + 1);
            onPosesMutated?.();
            requestRenderRef.current?.(true);
            void commitPcb3dFootprintMoves(moves, {
                immediateDiskFlush,
                autoIncrementalRoute: immediateDiskFlush,
                skipGlbRebake: immediateDiskFlush,
            });
        },
        [
            boardToWorldRef,
            commitPcb3dFootprintMoves,
            componentBoxesRef,
            componentHighlightGeosRef,
            componentSidesRef,
            dynamicPartGroupsRef,
            onPosesMutated,
            project?.pcb_footprints,
            requestRenderRef,
        ]
    );

    const clearGuides = useCallback(() => {
        setActiveGuides([]);
        setEqualGapGuides([]);
    }, []);

    const { undoStackRef, redoStackRef, canUndo, canRedo, recordPlacementHistory, handleUndo, handleRedo } =
        usePcb3dPlacementHistory({
            pcbPath: project?.pcb_path,
            applyMoves: applyMovesLiveAndCommit,
            onClearGuides: clearGuides,
        });

    const resolveAntiCollision = useCallback(
        (proposedMoves: readonly Pcb3dFootprintMove[]) =>
            resolvePlacementAntiCollision({
                proposedMoves,
                allFootprints: project?.pcb_footprints || [],
                side: lockSideRef.current === 'bottom' ? 'bottom' : 'top',
                boardBoundsMm,
                gridStepMm: gridStepMmRef.current,
            }),
        [boardBoundsMm, project?.pcb_footprints]
    );

    const captureBeforeMoves = useCallback(
        (moves: readonly Pcb3dFootprintMove[]) => {
            const fpMap = new Map(
                (project?.pcb_footprints || []).map((f) => [f.reference.trim().toUpperCase(), f])
            );
            return moves
                .map((m) => fpMap.get(m.reference.trim().toUpperCase()))
                .filter((f): f is NonNullable<typeof f> => Boolean(f))
                .map((f) => ({
                    reference: f.reference.trim().toUpperCase(),
                    x: f.x,
                    y: f.y,
                    rotation: f.rotation || 0,
                    side: (f.side === 'bottom' ? 'bottom' : 'top') as 'top' | 'bottom',
                }));
        },
        [project?.pcb_footprints]
    );

    const handleRotateSelected = useCallback(
        (deltaDeg: number) => {
            const refs = effectiveSelectedRefsRef.current;
            if (refs.length === 0) return;
            const fpMap = new Map((project?.pcb_footprints || []).map((f) => [f.reference.trim().toUpperCase(), f]));
            const proposed: Pcb3dFootprintMove[] = [];
            for (const r of refs) {
                const fp = fpMap.get(r);
                if (!fp) continue;
                proposed.push({
                    reference: r,
                    x: fp.x,
                    y: fp.y,
                    rotation: normalizeDeg((fp.rotation || 0) + deltaDeg),
                    side: fp.side === 'bottom' ? 'bottom' : 'top',
                });
            }
            const resolved = resolveAntiCollision(proposed).moves;
            recordPlacementHistory(captureBeforeMoves(resolved), resolved);
            applyMovesLiveAndCommit(resolved, true);
        },
        [applyMovesLiveAndCommit, captureBeforeMoves, project?.pcb_footprints, recordPlacementHistory, resolveAntiCollision]
    );

    const handleNudgeSelectedByGrid = useCallback(
        (gridUnitsX: number, gridUnitsY: number) => {
            const refs = effectiveSelectedRefsRef.current;
            if (refs.length === 0) return;
            const step = gridStepMmRef.current;
            const xSign = lockSideRef.current === 'bottom' ? -1 : 1;
            const dxMm = gridUnitsX * step * xSign;
            const dyMm = gridUnitsY * step;
            const fpMap = new Map((project?.pcb_footprints || []).map((f) => [f.reference.trim().toUpperCase(), f]));
            const proposed: Pcb3dFootprintMove[] = [];
            for (const r of refs) {
                const fp = fpMap.get(r);
                if (!fp) continue;
                proposed.push({
                    reference: r,
                    x: snapToGridMm(fp.x + dxMm, step),
                    y: snapToGridMm(fp.y + dyMm, step),
                    rotation: fp.rotation || 0,
                    side: fp.side === 'bottom' ? 'bottom' : 'top',
                });
            }
            const resolved = resolveAntiCollision(proposed).moves;
            recordPlacementHistory(captureBeforeMoves(resolved), resolved, { coalesceKeyNudge: true });
            applyMovesLiveAndCommit(resolved, true);
        },
        [applyMovesLiveAndCommit, captureBeforeMoves, project?.pcb_footprints, recordPlacementHistory, resolveAntiCollision]
    );

    const handleChangeGridStepMm = useCallback(
        (nextStep: Pcb3dGridStepMm) => {
            setGridStepMm(nextStep);
            gridStepMmRef.current = nextStep;
            const fps = project?.pcb_footprints || [];
            if (fps.length === 0) return;
            const snapped = fps.map((fp) => ({
                reference: fp.reference,
                x: snapToGridMm(fp.x, nextStep),
                y: snapToGridMm(fp.y, nextStep),
                rotation: fp.rotation,
                side: (fp.side === 'bottom' ? 'bottom' : 'top') as 'top' | 'bottom',
            }));
            const changed = snapped.some((m, i) => Math.abs(m.x - fps[i].x) > 1e-4 || Math.abs(m.y - fps[i].y) > 1e-4);
            if (!changed) return;
            const resolved = resolveAntiCollision(snapped).moves;
            recordPlacementHistory(captureBeforeMoves(resolved), resolved);
            applyMovesLiveAndCommit(resolved, true);
        },
        [applyMovesLiveAndCommit, captureBeforeMoves, project?.pcb_footprints, recordPlacementHistory, resolveAntiCollision]
    );

    const handleAlignSelected = useCallback(
        (mode: Pcb3dAlignmentMode) => {
            const refs = effectiveSelectedRefsRef.current;
            if (refs.length < 2) return;
            const fps = project?.pcb_footprints || [];
            const rawMoves = computeFigmaAlignmentMoves(refs, fps, mode, gridStepMmRef.current);
            const resolved = resolveAntiCollision(rawMoves).moves;
            recordPlacementHistory(captureBeforeMoves(resolved), resolved);
            applyMovesLiveAndCommit(resolved, true);
        },
        [applyMovesLiveAndCommit, captureBeforeMoves, project?.pcb_footprints, recordPlacementHistory, resolveAntiCollision]
    );

    const handleToggleMultiSelectRef = useCallback(
        (refDes: string, additive: boolean) => {
            const up = refDes.trim().toUpperCase();
            skipNextCameraFocusRef.current = true;
            if (!additive) {
                setMultiSelectedRefs([]);
                selectRef(selectedRef?.toUpperCase() === up ? null : up);
                return;
            }
            setMultiSelectedRefs((prev) => {
                const base = new Set(prev.map((r) => r.trim().toUpperCase()));
                if (selectedRef) base.add(selectedRef.trim().toUpperCase());
                if (base.has(up)) base.delete(up);
                else base.add(up);
                const arr = Array.from(base);
                selectRef(arr[0] || null);
                return arr;
            });
        },
        [selectRef, selectedRef, skipNextCameraFocusRef]
    );

    const handleMarqueeSelectRefs = useCallback(
        (refs: readonly string[], additive: boolean) => {
            skipNextCameraFocusRef.current = true;
            const nextSet = new Set<string>(
                additive ? effectiveSelectedRefsRef.current : []
            );
            for (const r of refs) nextSet.add(r.trim().toUpperCase());
            const arr = Array.from(nextSet);
            setMultiSelectedRefs(arr);
            selectRef(arr[0] || null);
        },
        [selectRef, skipNextCameraFocusRef]
    );

    const hasEdgeFlushSelection = useMemo(() => {
        if (effectiveSelectedRefs.length === 0) return false;
        const fps = project?.pcb_footprints || [];
        return effectiveSelectedRefs.some((r) =>
            Boolean(fps.find((x) => x.reference.trim().toUpperCase() === r)?.is_edge_flush)
        );
    }, [effectiveSelectedRefs, project?.pcb_footprints]);

    const handleFlipSelected = useCallback(() => {
        const refs = effectiveSelectedRefsRef.current;
        if (refs.length === 0) return;
        const fpMap = new Map((project?.pcb_footprints || []).map((f) => [f.reference.trim().toUpperCase(), f]));
        const before: Pcb3dFootprintMove[] = [];
        const moves: Pcb3dFootprintMove[] = [];
        for (const r of refs) {
            const fp = fpMap.get(r);
            if (!fp) continue;
            const curSide: 'top' | 'bottom' = fp.side === 'bottom' ? 'bottom' : 'top';
            const nextSide: 'top' | 'bottom' = curSide === 'top' ? 'bottom' : 'top';
            before.push({ reference: r, x: fp.x, y: fp.y, rotation: fp.rotation || 0, side: curSide });
            moves.push({ reference: r, x: fp.x, y: fp.y, rotation: fp.rotation || 0, side: nextSide });
        }
        recordPlacementHistory(before, moves);
        applyMovesLiveAndCommit(moves, true);
    }, [applyMovesLiveAndCommit, project?.pcb_footprints, recordPlacementHistory]);

    const handleSnapSelectedFlushToEdge = useCallback(() => {
        const refs = effectiveSelectedRefsRef.current;
        if (refs.length === 0 || !boardBoundsMm) return;
        const fpMap = new Map((project?.pcb_footprints || []).map((f) => [f.reference.trim().toUpperCase(), f]));
        const before: Pcb3dFootprintMove[] = [];
        const moves: Pcb3dFootprintMove[] = [];
        for (const r of refs) {
            const fp = fpMap.get(r);
            if (!fp) continue;
            const snapRes = computeMagneticEdgeFlushSnap(
                { ...fp, is_edge_flush: true },
                fp.x,
                fp.y,
                fp.rotation || 0,
                boardBoundsMm,
                1e6
            );
            if (!snapRes.snapped) continue;
            const curSide: 'top' | 'bottom' = fp.side === 'bottom' ? 'bottom' : 'top';
            before.push({ reference: r, x: fp.x, y: fp.y, rotation: fp.rotation || 0, side: curSide });
            moves.push({ reference: r, x: snapRes.x, y: snapRes.y, rotation: snapRes.rotation, side: curSide });
        }
        if (moves.length === 0) return;
        recordPlacementHistory(before, moves);
        applyMovesLiveAndCommit(moves, true);
    }, [applyMovesLiveAndCommit, boardBoundsMm, project?.pcb_footprints, recordPlacementHistory]);

    const handleAutoArrange3d = useCallback(async () => {
        if (isAutoArranging) return;
        const fps = project?.pcb_footprints || [];
        if (fps.length === 0) return;
        setIsAutoArranging(true);
        try {
            const before = captureBeforeMoves(
                fps.map((f) => ({
                    reference: f.reference.trim().toUpperCase(),
                    x: f.x,
                    y: f.y,
                    rotation: f.rotation || 0,
                }))
            );
            const scopeRefs = effectiveSelectedRefsRef.current.length >= 2 ? effectiveSelectedRefsRef.current : undefined;
            const after = await autoArrangePcb3d({ scopeRefs });
            if (after && after.length > 0) {
                const afterSet = new Set(after.map((m) => m.reference.trim().toUpperCase()));
                recordPlacementHistory(before.filter((b) => afterSet.has(b.reference)), after);
                applyLiveFootprintPosesTo3dScene({
                    moves: after,
                    boardToWorld: boardToWorldRef.current,
                    dynamicPartGroups: dynamicPartGroupsRef.current,
                    componentBoxes: componentBoxesRef.current,
                    componentHighlightGeometries: componentHighlightGeosRef.current,
                    poseMap: poseMapRef.current,
                    footprints: project?.pcb_footprints,
                    componentSides: componentSidesRef.current,
                });
                syncLiveDragFootprintProxies({
                    activeRefs: after.map((m) => m.reference),
                    dynamicPartGroups: dynamicPartGroupsRef.current,
                    boardToWorld: boardToWorldRef.current,
                    poseMap: poseMapRef.current,
                    footprints: project?.pcb_footprints,
                });
                setPoseVersion((v) => v + 1);
                onPosesMutated?.();
                requestRenderRef.current?.(true);
            }
        } finally {
            setIsAutoArranging(false);
        }
    }, [
        autoArrangePcb3d,
        boardToWorldRef,
        captureBeforeMoves,
        componentBoxesRef,
        componentHighlightGeosRef,
        componentSidesRef,
        dynamicPartGroupsRef,
        isAutoArranging,
        onPosesMutated,
        project?.pcb_footprints,
        recordPlacementHistory,
        requestRenderRef,
    ]);

    const reconcileSceneAfterGlbReload = useCallback(
        (bakedSnapshot: ReadonlyMap<string, BakedGlbPoseSnapshot>) => {
            const fps = project?.pcb_footprints || [];
            if (bakedSnapshot.size === 0 || fps.length === 0) return;
            // Seed poseMap from baked GLB poses first, then replay any live store edits made during bake
            const map = new Map<string, InitialAndCurrentPose>();
            for (const [refKey, baked] of bakedSnapshot.entries()) {
                map.set(refKey, {
                    initX: baked.x,
                    initY: baked.y,
                    initRot: baked.rotation,
                    initSide: baked.side,
                    curX: baked.x,
                    curY: baked.y,
                    curRot: baked.rotation,
                    curSide: baked.side,
                });
            }
            poseMapRef.current = map;
            const deltaMoves = computePostGlbReloadReconciliationMoves({
                bakedSnapshot,
                liveFootprints: fps,
            });
            if (deltaMoves.length > 0) {
                applyLiveFootprintPosesTo3dScene({
                    moves: deltaMoves,
                    boardToWorld: boardToWorldRef.current,
                    dynamicPartGroups: dynamicPartGroupsRef.current,
                    componentBoxes: componentBoxesRef.current,
                    componentHighlightGeometries: componentHighlightGeosRef.current,
                    poseMap: poseMapRef.current,
                    footprints: fps,
                    componentSides: componentSidesRef.current,
                });
            }
            clearLiveDragFootprintProxies(dynamicPartGroupsRef.current, {
                onlyIfAtInitPose: poseMapRef.current,
            });
            setPoseVersion((v) => v + 1);
            requestRenderRef.current?.(false);
        },
        [
            boardToWorldRef,
            componentBoxesRef,
            componentHighlightGeosRef,
            componentSidesRef,
            dynamicPartGroupsRef,
            project?.pcb_footprints,
            requestRenderRef,
        ]
    );

    const handleClearMultiSelection = useCallback(() => {
        setMultiSelectedRefs([]);
        setActiveGuides([]);
        setEqualGapGuides([]);
    }, []);

    useEffect(() => {
        if (!isActive || isSnipLocked) return;
        const onKeyDown = (e: KeyboardEvent) => {
            const t = e.target as HTMLElement | null;
            if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
            if ((e.ctrlKey || e.metaKey) && !e.altKey) {
                const k = e.key.toLowerCase();
                if (k === 'z' && !e.shiftKey) {
                    if (onGitUndo && gitCanUndo) {
                        e.preventDefault();
                        e.stopImmediatePropagation();
                        onGitUndo();
                        return;
                    }
                    if (undoStackRef.current.length > 0) {
                        e.preventDefault();
                        e.stopImmediatePropagation();
                        handleUndo();
                        return;
                    }
                }
                if (k === 'y' || (k === 'z' && e.shiftKey)) {
                    if (onGitRedo && gitCanRedo) {
                        e.preventDefault();
                        e.stopImmediatePropagation();
                        onGitRedo();
                        return;
                    }
                    if (redoStackRef.current.length > 0) {
                        e.preventDefault();
                        e.stopImmediatePropagation();
                        handleRedo();
                        return;
                    }
                }
                return;
            }
            if (e.altKey || effectiveSelectedRefsRef.current.length === 0) return;

            const mult = e.shiftKey ? 5 : 1;
            if (e.key === 'ArrowLeft') { e.preventDefault(); handleNudgeSelectedByGrid(-mult, 0); }
            else if (e.key === 'ArrowRight') { e.preventDefault(); handleNudgeSelectedByGrid(mult, 0); }
            else if (e.key === 'ArrowUp') { e.preventDefault(); handleNudgeSelectedByGrid(0, -mult); }
            else if (e.key === 'ArrowDown') { e.preventDefault(); handleNudgeSelectedByGrid(0, mult); }
            else if (e.key === 'r' || e.key === 'R') { e.preventDefault(); e.stopImmediatePropagation(); handleRotateSelected(e.shiftKey ? -90 : 90); }
            else if (e.key === 'f' || e.key === 'F') { e.preventDefault(); e.stopImmediatePropagation(); handleFlipSelected(); }
            else if (e.key === 'e' || e.key === 'E') { e.preventDefault(); e.stopImmediatePropagation(); handleSnapSelectedFlushToEdge(); }
            else if (e.key === 'Escape' && multiSelectedRefs.length > 0) { setMultiSelectedRefs([]); }
        };
        window.addEventListener('keydown', onKeyDown, true);
        return () => window.removeEventListener('keydown', onKeyDown, true);
    }, [
        isActive,
        isSnipLocked,
        handleNudgeSelectedByGrid,
        handleRotateSelected,
        handleFlipSelected,
        handleSnapSelectedFlushToEdge,
        handleUndo,
        handleRedo,
        gitCanUndo,
        gitCanRedo,
        onGitUndo,
        onGitRedo,
        multiSelectedRefs.length,
        undoStackRef,
        redoStackRef,
    ]);

    const primaryCoordLabel = useMemo(() => {
        if (effectiveSelectedRefs.length === 0) return null;
        if (effectiveSelectedRefs.length > 1) return `${effectiveSelectedRefs.length} parts`;
        const primary = effectiveSelectedRefs[0]!;
        const fp = (project?.pcb_footprints || []).find((f) => f.reference.trim().toUpperCase() === primary);
        if (!fp) return primary;
        return `${primary} (${roundMm(fp.x).toFixed(2)}, ${roundMm(fp.y).toFixed(2)} mm • ${Math.round(fp.rotation || 0)}°)`;
    }, [effectiveSelectedRefs, project?.pcb_footprints, poseVersion]);

    const projectClientToBoardMm = useCallback(
        (clientX: number, clientY: number, domEl: HTMLElement): { xMm: number; yMm: number } | null => {
            const cam = cameraRef.current;
            const btw = boardToWorldRef.current;
            if (!cam || !btw) return null;
            const rect = domEl.getBoundingClientRect();
            if (rect.width <= 0 || rect.height <= 0) return null;
            const ndcX = ((clientX - rect.left) / rect.width) * 2 - 1;
            const ndcY = -((clientY - rect.top) / rect.height) * 2 + 1;
            const raycaster = new THREE.Raycaster();
            raycaster.setFromCamera(new THREE.Vector2(ndcX, ndcY), cam);
            const planeY = lockSideRef.current === 'bottom' ? btw.bottomY : btw.topY;
            const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -planeY);
            const hitPt = new THREE.Vector3();
            if (!raycaster.ray.intersectPlane(plane, hitPt)) return null;
            return worldToBoardMm(hitPt.x, hitPt.z, btw);
        },
        [boardToWorldRef, cameraRef]
    );

    return {
        lockSide,
        lockSideRef,
        gridStepMm,
        gridStepMmRef,
        showGrid,
        toggleShowGrid,
        effectiveSelectedRefs,
        effectiveSelectedRefsRef,
        primaryCoordLabel,
        liveAirwireLengthMm,
        poseMapRef,
        poseVersion,
        collidingRefs,
        activeGuides,
        setActiveGuides,
        equalGapGuides,
        setEqualGapGuides,
        handleChangeLockSide,
        handleChangeGridStepMm,
        setGridStepMm,
        canUndo,
        canRedo,
        handleUndo,
        handleRedo,
        recordPlacementHistory,
        resolveAntiCollision,
        boardBoundsMm,
        hasEdgeFlushSelection,
        isAutoArranging,
        handleRotateSelected,
        handleFlipSelected,
        handleSnapSelectedFlushToEdge,
        handleAutoArrange3d,
        handleAlignSelected,
        handleToggleMultiSelectRef,
        handleMarqueeSelectRefs,
        handleClearMultiSelection,
        applyMovesVisualOnly,
        applyMovesLiveAndCommit,
        reconcileSceneAfterGlbReload,
        projectClientToBoardMm,
        computeSmartAlignmentGuides,
        computeMagneticEdgeFlushSnap,
        computeEqualGapSpacingGuides,
    };
}

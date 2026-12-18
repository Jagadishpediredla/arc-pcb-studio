import * as THREE from 'three';
import type { EcadNetlistData, PcbFootprintMeta } from '../../stores/ecad/ecadTypes';
import { normalizeNetName } from './ecadSchTypes';
import type { DynamicPartGroupEntry, PcbBoardToWorldTransform } from './pcb3dChoreography';
import { appendDisplacedOriginMasksAndLiveTraces, isPoseAtBakedInit } from './pcb3dLiveTraceOverlay';
import type { Pcb3dNetCopperIndex } from './pcb3dNetCopperTrace';
import {
    boardMmToWorld, getFootprintWorldBox, type Pcb3dFootprintMove, type Pcb3dGridStepMm,
    type Pcb3dLockSide, type Pcb3dSmartGuide, type PcbBoardBoundsMm, worldToBoardMm,
} from './pcb3dPlacementEngine';
import { computePadLevelRatsnest, type EqualGapGuide } from './pcb3dRatsnestMath';
export interface InitialAndCurrentPose { initX: number; initY: number; initRot: number; initSide?: "top" | "bottom"; curX: number; curY: number; curRot: number; curSide?: "top" | "bottom"; }
export function clearLiveDragFootprintProxies(
    dynamicPartGroups: Map<string, DynamicPartGroupEntry>,
    options?: {
        refs?: ReadonlySet<string> | readonly string[];
        onlyIfAtInitPose?: Map<string, InitialAndCurrentPose>;
    }
): void {
    const refFilter = options?.refs
        ? new Set(Array.from(options.refs, (r) => r.trim().toUpperCase()))
        : null;
    for (const [refKey, dyn] of dynamicPartGroups.entries()) {
        if (refFilter && !refFilter.has(refKey)) continue;
        if (options?.onlyIfAtInitPose && !isPoseAtBakedInit(options.onlyIfAtInitPose.get(refKey))) {
            continue;
        }
        const toRemove = dyn.group.children.filter((c) => c.userData?.isLiveDragProxy);
        for (const child of toRemove) {
            dyn.group.remove(child);
            if (child instanceof THREE.Group) {
                disposeThreeGroupChildren(child);
            }
        }
    }
}
export function syncLiveDragFootprintProxies(params: { activeRefs: readonly string[]; dynamicPartGroups: Map<string, DynamicPartGroupEntry>; boardToWorld: PcbBoardToWorldTransform | null; poseMap: Map<string, InitialAndCurrentPose>; footprints?: readonly PcbFootprintMeta[]; }): void {
    const { activeRefs, dynamicPartGroups, boardToWorld, poseMap, footprints } = params;
    if (!boardToWorld || !footprints?.length || activeRefs.length === 0) return;
    const fpMap = new Map<string, PcbFootprintMeta>();
    for (const fp of footprints) fpMap.set(fp.reference.trim().toUpperCase(), fp);
    const refSet = new Set(activeRefs.map((r) => r.trim().toUpperCase()));
    clearLiveDragFootprintProxies(dynamicPartGroups, { refs: refSet });
    const scaleX = Math.abs(boardToWorld.scaleX);
    const scaleZ = Math.abs(boardToWorld.scaleZ);
    const mmToWorld = Math.max(0.0001, (scaleX + scaleZ) * 0.5);
    for (const refKey of refSet) {
        const dyn = dynamicPartGroups.get(refKey);
        const fp = fpMap.get(refKey);
        if (!dyn || !fp) continue;
        const pose = poseMap.get(refKey);
        const fpSide: 'top' | 'bottom' = fp.side === 'bottom' ? 'bottom' : 'top';
        const initX = pose ? pose.initX : fp.x;
        const initY = pose ? pose.initY : fp.y;
        const initRot = pose ? pose.initRot : fp.rotation || 0;
        const initSide: 'top' | 'bottom' = pose?.initSide ?? fpSide;
        const displaySide: 'top' | 'bottom' = pose?.curSide ?? fpSide;
        const initCenter = resolveBodyCenterMm(fp, initX, initY, initRot, initSide);
        const fpRot = fp.rotation || 0;
        const flipRelativeToInit = fpSide !== initSide;
        const radFp = (-fpRot * Math.PI) / 180;
        const cosFp = Math.cos(radFp);
        const sinFp = Math.sin(radFp);
        const radInit = (-initRot * Math.PI) / 180;
        const cosInit = Math.cos(radInit);
        const sinInit = Math.sin(radInit);
        const proxy = new THREE.Group();
        proxy.userData.isLiveDragProxy = true;
        const initSideSign = initSide === 'bottom' ? -1 : 1;
        const padLocalY = boardToWorld.substrateMidY + initSideSign * 0.00086 - dyn.center.y;
        const oppPadLocalY = boardToWorld.substrateMidY - initSideSign * 0.00086 - dyn.center.y;
        if (fp.pads && fp.pads.length > 0) {
            const padMat = new THREE.MeshBasicMaterial({
                color: displaySide === 'bottom' ? 0x38bdf8 : 0x94a3b8,
                transparent: true, opacity: 0.96, depthWrite: false, side: THREE.DoubleSide,
            });
            for (const pad of fp.pads) {
                const pw = Math.max(0.12, pad.w || 0.35) * mmToWorld;
                const ph = Math.max(0.12, pad.h || 0.35) * mmToWorld;
                const isCircleOrTht = pad.shape === 'circle' || pad.kind === 'thru_hole';
                const geo = isCircleOrTht ? new THREE.CircleGeometry(Math.max(pw, ph) * 0.5, 14) : new THREE.PlaneGeometry(pw, ph);
                geo.rotateX(-Math.PI / 2);
                const dx = pad.x - fp.x;
                const dy = pad.y - fp.y;
                const lx = dx * cosFp + dy * sinFp;
                const ly = (-dx * sinFp + dy * cosFp) * (flipRelativeToInit ? -1 : 1);
                const padInitX = initX + lx * cosInit - ly * sinInit;
                const padInitY = initY + lx * sinInit + ly * cosInit;
                const localX = (padInitX - initCenter.cx) * boardToWorld.scaleX;
                const localZ = (padInitY - initCenter.cy) * boardToWorld.scaleZ;
                const localAngleDeg = flipRelativeToInit ? initRot - ((pad.angle || 0) - fpRot) : (pad.angle || 0) - fpRot + initRot;
                const localRotY = (localAngleDeg * Math.PI) / 180;
                const mesh = new THREE.Mesh(geo, padMat);
                mesh.position.set(localX, padLocalY, localZ);
                mesh.rotation.y = localRotY;
                mesh.renderOrder = 45;
                proxy.add(mesh);
                if (pad.kind === 'thru_hole') {
                    const oppGeo = geo.clone();
                    const oppMesh = new THREE.Mesh(oppGeo, padMat);
                    oppMesh.position.set(localX, oppPadLocalY, localZ);
                    oppMesh.rotation.y = localRotY;
                    oppMesh.renderOrder = 45;
                    proxy.add(oppMesh);
                }
            }
        }
        const bwMm = Math.max(0.6, fp.body_width || fp.courtyard_width || fp.width || 1.2);
        const bhMm = Math.max(0.6, fp.body_height || fp.courtyard_height || fp.height || 1.2);
        const hwW = bwMm * 0.5 * scaleX;
        const hhW = bhMm * 0.5 * scaleZ;
        const outlinePts = [
            new THREE.Vector3(-hwW, padLocalY, -hhW),
            new THREE.Vector3(hwW, padLocalY, -hhW),
            new THREE.Vector3(hwW, padLocalY, hhW),
            new THREE.Vector3(-hwW, padLocalY, hhW),
        ];
        const outlineGeo = new THREE.BufferGeometry().setFromPoints(outlinePts);
        const outlineMat = new THREE.LineBasicMaterial({
            color: displaySide === 'bottom' ? 0x38bdf8 : 0xe2e8f0,
            transparent: true,
            opacity: 0.9,
            depthWrite: false,
        });
        const outlineLoop = new THREE.LineLoop(outlineGeo, outlineMat);
        outlineLoop.rotation.y = (initRot * Math.PI) / 180;
        outlineLoop.renderOrder = 46;
        proxy.add(outlineLoop);
        dyn.group.add(proxy);
    }
}
export function disposeThreeGroupChildren(group: THREE.Group | null): void {
    if (!group) return;
    while (group.children.length > 0) {
        const child = group.children[0]!;
        group.remove(child);
        if ((child as any).geometry && child.userData?.ownsGeometry !== false) {
            try {
                (child as any).geometry.dispose();
            } catch {}
        }
        const mat = (child as any).material;
        if (Array.isArray(mat)) {
            mat.forEach((m) => {
                try {
                    m.map?.dispose?.();
                    m.dispose();
                } catch {}
            });
        } else if (mat) {
            try {
                mat.map?.dispose?.();
                m.dispose();
            } catch {}
        }
    }
}
export function computeBoardBoundsMmFromSubstrate(
    substrateBox: THREE.Box3 | null,
    boardToWorld: PcbBoardToWorldTransform | null,
    footprints: readonly PcbFootprintMeta[]
): PcbBoardBoundsMm | null {
    if (substrateBox && !substrateBox.isEmpty() && boardToWorld) {
        const c1 = worldToBoardMm(substrateBox.min.x, substrateBox.min.z, boardToWorld);
        const c2 = worldToBoardMm(substrateBox.max.x, substrateBox.max.z, boardToWorld);
        return {
            minX: Math.min(c1.xMm, c2.xMm),
            maxX: Math.max(c1.xMm, c2.xMm),
            minY: Math.min(c1.yMm, c2.yMm),
            maxY: Math.max(c1.yMm, c2.yMm),
        };
    }
    if (footprints.length === 0) return null;
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const fp of footprints) {
        minX = Math.min(minX, fp.x - fp.width);
        maxX = Math.max(maxX, fp.x + fp.width);
        minY = Math.min(minY, fp.y - fp.height);
        maxY = Math.max(maxY, fp.y + fp.height);
    }
    return { minX: minX - 2, maxX: maxX + 2, minY: minY - 2, maxY: maxY + 2 };
}
function resolveBodyCenterMm(
    fp: PcbFootprintMeta | undefined,
    x: number,
    y: number,
    rotDeg: number,
    targetSide: 'top' | 'bottom'
): { cx: number; cy: number } {
    if (!fp) return { cx: x, cy: y };
    const fpSide: 'top' | 'bottom' = fp.side === 'bottom' ? 'bottom' : 'top';
    if (fpSide === targetSide) {
        const box = getFootprintWorldBox(fp, x, y, rotDeg, 'body');
        return { cx: box.cx, cy: box.cy };
    }
    const mirroredFp: PcbFootprintMeta = {
        ...fp,
        body_offset_y: -(fp.body_offset_y ?? 0),
        courtyard_offset_y: -(fp.courtyard_offset_y ?? 0),
    };
    const box = getFootprintWorldBox(mirroredFp, x, y, rotDeg, 'body');
    return { cx: box.cx, cy: box.cy };
}
export function applyLiveFootprintPosesTo3dScene(params: { moves: readonly Pcb3dFootprintMove[]; boardToWorld: PcbBoardToWorldTransform | null; dynamicPartGroups: Map<string, DynamicPartGroupEntry>; componentBoxes: Map<string, THREE.Box3>; componentHighlightGeometries: Map<string, THREE.BufferGeometry>; poseMap: Map<string, InitialAndCurrentPose>; footprints?: readonly PcbFootprintMeta[]; componentSides?: Map<string, "top" | "bottom">; }): void {
    const { moves, boardToWorld, dynamicPartGroups, componentBoxes, componentHighlightGeometries, poseMap, footprints, componentSides } = params;
    if (!boardToWorld || moves.length === 0) return;
    const fpMap = new Map<string, PcbFootprintMeta>();
    if (footprints) {
        for (const fp of footprints) fpMap.set(fp.reference.trim().toUpperCase(), fp);
    }
    for (const move of moves) {
        const refKey = move.reference.trim().toUpperCase();
        const dyn = dynamicPartGroups.get(refKey);
        const fp = fpMap.get(refKey);
        let pose = poseMap.get(refKey);
        const defaultSide: 'top' | 'bottom' =
            dyn?.side ?? (fp?.side === 'bottom' ? 'bottom' : 'top');
        if (!pose) {
            if (dyn) {
                const initMm = worldToBoardMm(dyn.center.x, dyn.center.z, boardToWorld);
                pose = { initX: fp ? fp.x : initMm.xMm, initY: fp ? fp.y : initMm.yMm, initRot: fp ? fp.rotation || 0 : move.rotation, initSide: defaultSide, curX: fp ? fp.x : initMm.xMm, curY: fp ? fp.y : initMm.yMm, curRot: fp ? fp.rotation || 0 : move.rotation, curSide: defaultSide };
                poseMap.set(refKey, pose);
            } else {
                continue;
            }
        }
        const initSide = pose.initSide ?? defaultSide;
        const prevSide = pose.curSide ?? initSide;
        const nextSide = move.side ?? prevSide;
        const wasFlipped = prevSide !== initSide;
        const isFlipped = nextSide !== initSide;
        const initCenterMm = resolveBodyCenterMm(fp, pose.initX, pose.initY, pose.initRot, initSide);
        const prevCenterMm = resolveBodyCenterMm(fp, pose.curX, pose.curY, pose.curRot, prevSide);
        const nextCenterMm = resolveBodyCenterMm(fp, move.x, move.y, move.rotation, nextSide);
        const prevDxWorld = (prevCenterMm.cx - initCenterMm.cx) * boardToWorld.scaleX;
        const prevDzWorld = (prevCenterMm.cy - initCenterMm.cy) * boardToWorld.scaleZ;
        const nextDxWorld = (nextCenterMm.cx - initCenterMm.cx) * boardToWorld.scaleX;
        const nextDzWorld = (nextCenterMm.cy - initCenterMm.cy) * boardToWorld.scaleZ;
        const stepDx = nextDxWorld - prevDxWorld;
        const stepDz = nextDzWorld - prevDzWorld;
        const totalDeltaDeg = ((((move.rotation - pose.initRot) % 360) + 540) % 360) - 180;
        const stepDeltaDeg = ((((move.rotation - pose.curRot) % 360) + 540) % 360) - 180;
        const totalRotRad = (totalDeltaDeg * Math.PI) / 180;
        const stepRotRad = (stepDeltaDeg * Math.PI) / 180;
        const flippedStep = isFlipped !== wasFlipped;
        if (dyn) {
            const targetX = dyn.center.x + nextDxWorld;
            const targetZ = dyn.center.z + nextDzWorld;
            const targetY = isFlipped
                ? 2 * boardToWorld.substrateMidY - dyn.center.y
                : dyn.center.y;
            dyn.group.position.set(targetX, targetY, targetZ);
            dyn.group.rotation.order = 'YXZ';
            dyn.group.rotation.set(isFlipped ? Math.PI : 0, totalRotRad, 0);
            dyn.group.updateMatrix();
            dyn.group.updateMatrixWorld(true);
            dyn.side = nextSide;
        }
        if (componentSides) {
            componentSides.set(refKey, nextSide);
        }
        const compGeo = componentHighlightGeometries.get(refKey);
        const box = componentBoxes.get(refKey);
        const baseCenter = dyn
            ? dyn.center
            : box
              ? box.getCenter(new THREE.Vector3())
              : new THREE.Vector3();
        const prevCenterX = baseCenter.x + prevDxWorld;
        const prevCenterY = wasFlipped ? 2 * boardToWorld.substrateMidY - baseCenter.y : baseCenter.y;
        const prevCenterZ = baseCenter.z + prevDzWorld;
        const nextCenterX = baseCenter.x + nextDxWorld;
        const nextCenterY = isFlipped ? 2 * boardToWorld.substrateMidY - baseCenter.y : baseCenter.y;
        const nextCenterZ = baseCenter.z + nextDzWorld;
        if (compGeo) {
            if (flippedStep) {
                const prevRotRad = (pose.curRot * Math.PI) / 180;
                const nextRotRad = (move.rotation * Math.PI) / 180;
                compGeo.translate(-prevCenterX, -prevCenterY, -prevCenterZ);
                if (Math.abs(prevRotRad) > 1e-6) compGeo.rotateY(-prevRotRad);
                compGeo.rotateX(Math.PI);
                if (Math.abs(nextRotRad) > 1e-6) compGeo.rotateY(nextRotRad);
                compGeo.translate(nextCenterX, nextCenterY, nextCenterZ);
            } else if (Math.abs(stepRotRad) > 1e-6) {
                compGeo.translate(-prevCenterX, -prevCenterY, -prevCenterZ);
                compGeo.rotateY(stepRotRad);
                compGeo.translate(nextCenterX, nextCenterY, nextCenterZ);
            } else if (Math.abs(stepDx) > 1e-8 || Math.abs(stepDz) > 1e-8) {
                compGeo.translate(stepDx, nextCenterY - prevCenterY, stepDz);
            }
            compGeo.computeBoundingBox();
            compGeo.computeBoundingSphere();
            if (compGeo.boundingBox) {
                componentBoxes.set(refKey, compGeo.boundingBox.clone());
            }
        } else if (box && (Math.abs(stepDx) > 1e-8 || Math.abs(stepDz) > 1e-8 || flippedStep)) {
            box.translate(new THREE.Vector3(stepDx, nextCenterY - prevCenterY, stepDz));
        }
        pose.curX = move.x;
        pose.curY = move.y;
        pose.curRot = move.rotation;
        pose.curSide = nextSide;
    }
}
export function rebuildPlacementSurfaceGrid(params: { targetGroup: THREE.Group; lockSide: Pcb3dLockSide; gridStepMm: Pcb3dGridStepMm; boardBoundsMm: PcbBoardBoundsMm | null; boardToWorld: PcbBoardToWorldTransform | null; }): void {
    const { targetGroup, lockSide, gridStepMm, boardBoundsMm, boardToWorld } = params;
    disposeThreeGroupChildren(targetGroup);
    if (lockSide === 'free' || !boardBoundsMm || !boardToWorld) return;
    const spanX = Math.max(1, boardBoundsMm.maxX - boardBoundsMm.minX);
    const spanY = Math.max(1, boardBoundsMm.maxY - boardBoundsMm.minY);
    let visualStep = gridStepMm;
    while (spanX / visualStep > 900 || spanY / visualStep > 900) {
        visualStep *= 2;
    }
    const majorEvery = 5;
    const startXIdx = Math.floor(boardBoundsMm.minX / visualStep);
    const endXIdx = Math.ceil(boardBoundsMm.maxX / visualStep);
    const startYIdx = Math.floor(boardBoundsMm.minY / visualStep);
    const endYIdx = Math.ceil(boardBoundsMm.maxY / visualStep);
    const minorPts: number[] = [];
    const majorPts: number[] = [];
    const absScale = Math.max(Math.abs(boardToWorld.scaleX), Math.abs(boardToWorld.scaleZ), 1e-4);
    const surfaceY =
        lockSide === 'bottom'
            ? boardToWorld.bottomY - absScale * 0.06
            : boardToWorld.topY + absScale * 0.06;
    const minWorld = boardMmToWorld(boardBoundsMm.minX, boardBoundsMm.minY, boardToWorld);
    const maxWorld = boardMmToWorld(boardBoundsMm.maxX, boardBoundsMm.maxY, boardToWorld);
    for (let ix = startXIdx; ix <= endXIdx; ix++) {
        const { worldX } = boardMmToWorld(ix * visualStep, 0, boardToWorld);
        const arr = ix % majorEvery === 0 ? majorPts : minorPts;
        arr.push(worldX, surfaceY, minWorld.worldZ, worldX, surfaceY, maxWorld.worldZ);
    }
    for (let iy = startYIdx; iy <= endYIdx; iy++) {
        const { worldZ } = boardMmToWorld(0, iy * visualStep, boardToWorld);
        const arr = iy % majorEvery === 0 ? majorPts : minorPts;
        arr.push(minWorld.worldX, surfaceY, worldZ, maxWorld.worldX, surfaceY, worldZ);
    }
    const addGridLayer = (pts: number[], color: number, opacity: number, order: number) => {
        if (pts.length === 0) return;
        const geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
        const mat = new THREE.LineBasicMaterial({ color, transparent: true, opacity, depthWrite: false });
        const lines = new THREE.LineSegments(geo, mat);
        lines.renderOrder = order;
        targetGroup.add(lines);
    };
    addGridLayer(minorPts, 0x94a3b8, 0.18, 6);
    addGridLayer(majorPts, 0x38bdf8, 0.32, 7);
}
function addLineSegments(
    targetGroup: THREE.Group,
    pts: number[],
    color: number,
    opacity: number,
    renderOrder: number
): void {
    if (pts.length === 0) return;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
    const mat = new THREE.LineBasicMaterial({ color, transparent: true, opacity, depthTest: false });
    const lines = new THREE.LineSegments(geo, mat);
    lines.renderOrder = renderOrder;
    targetGroup.add(lines);
}
export function rebuildPlacementGuidesAndAirwires(params: { targetGroup: THREE.Group; lockSide: Pcb3dLockSide; guides: readonly Pcb3dSmartGuide[]; equalGapGuides?: readonly EqualGapGuide[]; activeRefs: readonly string[]; collidingRefs: ReadonlySet<string>; boardToWorld: PcbBoardToWorldTransform | null; componentBoxes: Map<string, THREE.Box3>; componentHighlightGeometries: Map<string, THREE.BufferGeometry>; netlist: EcadNetlistData | null; footprints?: readonly PcbFootprintMeta[]; placementDirty: boolean; poseMap?: ReadonlyMap<string, InitialAndCurrentPose> | null; copperIndex?: Pcb3dNetCopperIndex | null; }): void {
    const { targetGroup, lockSide, guides, equalGapGuides = [], activeRefs, collidingRefs, boardToWorld, componentBoxes, componentHighlightGeometries, netlist, footprints, placementDirty, poseMap, copperIndex } = params;
    disposeThreeGroupChildren(targetGroup);
    if (!boardToWorld) return;
    // 0. Mask old baked pads/silkscreen/trace stubs at (initX, initY) & render live 45° routed copper traces
    const liveRoutedNetNames = appendDisplacedOriginMasksAndLiveTraces({
        targetGroup,
        boardToWorld,
        footprints,
        poseMap,
        copperIndex,
    });
    const absScale = Math.max(Math.abs(boardToWorld.scaleX), Math.abs(boardToWorld.scaleZ), 1e-4);
    const surfaceY =
        lockSide === 'bottom'
            ? boardToWorld.bottomY - absScale * 0.14
            : boardToWorld.topY + absScale * 0.14;
    if (guides.length > 0) {
        const cyanPts: number[] = [];
        const flushPts: number[] = [];
        for (const g of guides) {
            const dst = g.label?.toLowerCase().includes('flush') ? flushPts : cyanPts;
            const p1 =
                g.axis === 'x'
                    ? boardMmToWorld(g.coordMm, g.fromMm, boardToWorld)
                    : boardMmToWorld(g.fromMm, g.coordMm, boardToWorld);
            const p2 =
                g.axis === 'x'
                    ? boardMmToWorld(g.coordMm, g.toMm, boardToWorld)
                    : boardMmToWorld(g.toMm, g.coordMm, boardToWorld);
            dst.push(p1.worldX, surfaceY, p1.worldZ, p2.worldX, surfaceY, p2.worldZ);
        }
        addLineSegments(targetGroup, cyanPts, 0x38bdf8, 0.95, 22);
        addLineSegments(targetGroup, flushPts, 0xf59e0b, 0.98, 23);
    }
    if (equalGapGuides.length > 0) {
        const gapPts: number[] = [];
        const tick = 0.35;
        for (const eg of equalGapGuides) {
            const segs: Array<[number, number]> = [
                [eg.segAFromMm, eg.segAToMm],
                [eg.segBFromMm, eg.segBToMm],
            ];
            for (const [a, b] of segs) {
                if (eg.axis === 'x') {
                    const p1 = boardMmToWorld(a, eg.coordMm, boardToWorld);
                    const p2 = boardMmToWorld(b, eg.coordMm, boardToWorld);
                    const t1a = boardMmToWorld(a, eg.coordMm - tick, boardToWorld);
                    const t1b = boardMmToWorld(a, eg.coordMm + tick, boardToWorld);
                    const t2a = boardMmToWorld(b, eg.coordMm - tick, boardToWorld);
                    const t2b = boardMmToWorld(b, eg.coordMm + tick, boardToWorld);
                    gapPts.push(
                        p1.worldX, surfaceY, p1.worldZ, p2.worldX, surfaceY, p2.worldZ,
                        t1a.worldX, surfaceY, t1a.worldZ, t1b.worldX, surfaceY, t1b.worldZ,
                        t2a.worldX, surfaceY, t2a.worldZ, t2b.worldX, surfaceY, t2b.worldZ
                    );
                } else {
                    const p1 = boardMmToWorld(eg.coordMm, a, boardToWorld);
                    const p2 = boardMmToWorld(eg.coordMm, b, boardToWorld);
                    const t1a = boardMmToWorld(eg.coordMm - tick, a, boardToWorld);
                    const t1b = boardMmToWorld(eg.coordMm + tick, a, boardToWorld);
                    const t2a = boardMmToWorld(eg.coordMm - tick, b, boardToWorld);
                    const t2b = boardMmToWorld(eg.coordMm + tick, b, boardToWorld);
                    gapPts.push(
                        p1.worldX, surfaceY, p1.worldZ, p2.worldX, surfaceY, p2.worldZ,
                        t1a.worldX, surfaceY, t1a.worldZ, t1b.worldX, surfaceY, t1b.worldZ,
                        t2a.worldX, surfaceY, t2a.worldZ, t2b.worldX, surfaceY, t2b.worldZ
                    );
                }
            }
        }
        addLineSegments(targetGroup, gapPts, 0xf472b6, 0.95, 24);
    }
    const highlightSet = new Set<string>([
        ...activeRefs.map((r) => r.trim().toUpperCase()),
        ...Array.from(collidingRefs),
    ]);
    for (const refUpper of highlightSet) {
        const isColliding = collidingRefs.has(refUpper);
        if (!isColliding && activeRefs.length <= 1) continue;
        const box = componentBoxes.get(refUpper);
        if (!box || box.isEmpty()) continue;
        const compGeo = componentHighlightGeometries.get(refUpper);
        const mat = new THREE.MeshStandardMaterial({
            color: isColliding ? 0xef4444 : 0x38bdf8,
            emissive: isColliding ? 0xdc2626 : 0x0284c7,
            emissiveIntensity: isColliding ? 0.95 : 0.78,
            roughness: 0.25,
            metalness: 0.15,
            transparent: true,
            opacity: 0.88,
            polygonOffset: true,
            polygonOffsetFactor: -2.1,
            polygonOffsetUnits: -2.1,
            depthWrite: false,
        });
        let mesh: THREE.Mesh;
        if (compGeo) {
            mesh = new THREE.Mesh(compGeo, mat);
            mesh.userData = { ownsGeometry: false };
        } else {
            const size = box.getSize(new THREE.Vector3());
            const center = box.getCenter(new THREE.Vector3());
            const g = new THREE.BoxGeometry(size.x * 1.04, size.y * 1.04, size.z * 1.04);
            g.translate(center.x, center.y, center.z);
            mesh = new THREE.Mesh(g, mat);
            mesh.userData = { ownsGeometry: true };
        }
        mesh.renderOrder = isColliding ? 16 : 11;
        targetGroup.add(mesh);
    }
    if ((placementDirty || lockSide !== 'free') && activeRefs.length > 0 && netlist?.nets) {
        if (footprints && footprints.length > 0) {
            const summary = computePadLevelRatsnest({ footprints, netlist, activeRefs });
            const signalPts: number[] = [];
            const powerPts: number[] = [];
            const gndPts: number[] = [];
            for (const edge of summary.edges) {
                if (liveRoutedNetNames.has(normalizeNetName(edge.netName).toUpperCase())) {
                    continue;
                }
                const p1 = boardMmToWorld(edge.fromXMm, edge.fromYMm, boardToWorld);
                const p2 = boardMmToWorld(edge.toXMm, edge.toYMm, boardToWorld);
                const dst =
                    edge.tier === 'power' ? powerPts : edge.tier === 'gnd' ? gndPts : signalPts;
                dst.push(p1.worldX, surfaceY, p1.worldZ, p2.worldX, surfaceY, p2.worldZ);
            }
            addLineSegments(targetGroup, gndPts, 0x64748b, 0.42, 18);
            addLineSegments(targetGroup, powerPts, 0xf59e0b, 0.78, 19);
            addLineSegments(targetGroup, signalPts, 0x34d399, 0.86, 20);
        }
    }
}

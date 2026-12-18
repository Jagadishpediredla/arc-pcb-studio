import * as THREE from 'three';
import type { EcadLiveBuildSnapshot, PcbFootprintMeta } from '../../stores/ecad/ecadTypes';
import type { DynamicPartGroupEntry, PcbBoardToWorldTransform } from './pcb3dChoreography';
import { boardMmToWorld, type InitialAndCurrentPose } from './pcb3dPlacementEngine';
import { buildContinuousFlatTraceGeometry, type CopperTracePolyline } from './pcb3dTraceRibbonBuilder';
import { applyLiveFootprintPosesTo3dScene, type Pcb3dFootprintMove } from './pcb3dPlacementOverlays';
import type { Pcb3dLivePlacementAnimator } from './pcb3dLivePlacementAnimator';

export interface LiveAutoLayoutOverlayResult {
    liveBounds: { center: THREE.Vector3; radius: number; substrateMidY: number } | null;
    animating: boolean;
}

function clearGroupDeep(group: THREE.Group): void {
    while (group.children.length > 0) {
        const child = group.children[0];
        group.remove(child);
        child.traverse((obj) => {
            if (
                obj instanceof THREE.Mesh ||
                obj instanceof THREE.Line ||
                obj instanceof THREE.LineSegments ||
                obj instanceof THREE.InstancedMesh
            ) {
                obj.geometry?.dispose();
                if (Array.isArray(obj.material)) {
                    obj.material.forEach((m) => m.dispose());
                } else if (obj.material) {
                    obj.material.dispose();
                }
            }
        });
    }
}

function buildTraceBufferGeometry(
    traces: NonNullable<EcadLiveBuildSnapshot['traces']>,
    boardToWorld: PcbBoardToWorldTransform,
    surfaceY: number,
    layerMatcher: (layer: string) => boolean
): THREE.BufferGeometry | null {
    const polylines: CopperTracePolyline[] = [];
    for (const tr of traces) {
        if (!layerMatcher(tr.layer) || !tr.pts || tr.pts.length < 2) continue;
        const pointsMm: Array<{ x: number; y: number }> = [];
        for (const pt of tr.pts) {
            const x = pt?.[0];
            const y = pt?.[1];
            if (Number.isFinite(x) && Number.isFinite(y)) {
                pointsMm.push({ x, y });
            }
        }
        if (pointsMm.length >= 2) {
            polylines.push({
                layer: tr.layer,
                widthMm: Math.max(0.12, tr.width),
                closed: false,
                pointsMm,
            });
        }
    }
    return buildContinuousFlatTraceGeometry({
        polylines,
        boardToWorld,
        surfaceY,
        minWidthMm: 0.12,
    });
}

function resolveSnapshotBoardRect(
    snapshot: EcadLiveBuildSnapshot
): { minX: number; minY: number; maxX: number; maxY: number } | null {
    const b = snapshot.board;
    if (
        b &&
        Number.isFinite(b.min_x) &&
        Number.isFinite(b.min_y) &&
        Number.isFinite(b.max_x) &&
        Number.isFinite(b.max_y) &&
        b.max_x > b.min_x + 1 &&
        b.max_y > b.min_y + 1
    ) {
        return { minX: b.min_x, minY: b.min_y, maxX: b.max_x, maxY: b.max_y };
    }
    const legacyBb = (snapshot as any).board_bounds_mm as [number, number, number, number] | undefined;
    if (Array.isArray(legacyBb) && legacyBb.length === 4 && legacyBb.every(Number.isFinite)) {
        return { minX: legacyBb[0], minY: legacyBb[1], maxX: legacyBb[2], maxY: legacyBb[3] };
    }
    if (snapshot.footprints && snapshot.footprints.length > 0) {
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        for (const fp of snapshot.footprints) {
            const hw = Math.max(0.5, (fp.width || 2) * 0.5);
            const hh = Math.max(0.5, (fp.height || 2) * 0.5);
            minX = Math.min(minX, fp.x - hw);
            maxX = Math.max(maxX, fp.x + hw);
            minY = Math.min(minY, fp.y - hh);
            maxY = Math.max(maxY, fp.y + hh);
        }
        if (Number.isFinite(minX) && maxX > minX) {
            return { minX: minX - 3, minY: minY - 3, maxX: maxX + 3, maxY: maxY + 3 };
        }
    }
    return null;
}

/**
 * Applies live Auto Layout snapshots directly onto the real KiCad 3D scene:
 * - Renders a dynamically resized green FR4 board slab matching `snapshot.board` so parts and
 *   traces never hang outside an older baked GLB board outline during resizing/ECO passes.
 * - Moves real 3D KiCad GLB component groups to their live placement poses during Stage 3.
 * - Renders live FastRoute top/bottom/inner copper traces and vias cleanly during Stage 4-7.
 */
export function applyAutoLayoutSnapshotToReal3dScene(params: {
    snapshot: EcadLiveBuildSnapshot | null;
    targetGroup: THREE.Group;
    boardToWorld: PcbBoardToWorldTransform | null;
    dynamicPartGroups: Map<string, DynamicPartGroupEntry>;
    componentBoxes: Map<string, THREE.Box3>;
    componentHighlightGeometries: Map<string, THREE.BufferGeometry>;
    poseMap: Map<string, InitialAndCurrentPose>;
    footprints?: readonly PcbFootprintMeta[];
    componentSides?: Map<string, 'top' | 'bottom'>;
    hideRoutes?: boolean;
    hideParts?: boolean;
    scene?: THREE.Scene | null;
    placementAnimator?: Pcb3dLivePlacementAnimator | null;
    traceAnimator?: Pcb3dLiveTraceAnimator | null;
}): LiveAutoLayoutOverlayResult {
    const {
        snapshot,
        targetGroup,
        boardToWorld,
        dynamicPartGroups,
        componentBoxes,
        componentHighlightGeometries,
        poseMap,
        footprints,
        componentSides,
        hideRoutes = false,
        hideParts = false,
        scene = null,
        placementAnimator = null,
        traceAnimator = null,
    } = params;
    clearGroupDeep(targetGroup);
    if (!snapshot) {
        placementAnimator?.snapAllToFinal(true);
        traceAnimator?.reset();
        return { liveBounds: null, animating: false };
    }
    let animating = false;

    const boardRect = resolveSnapshotBoardRect(snapshot);
    let effTransform = boardToWorld;
    const hasBakedGlb = Boolean(boardToWorld);
    if (!effTransform) {
        const minX = boardRect ? boardRect.minX : 0;
        const minY = boardRect ? boardRect.minY : 0;
        const maxX = boardRect ? boardRect.maxX : 80;
        const maxY = boardRect ? boardRect.maxY : 80;
        const cx = (minX + maxX) * 0.5;
        const cy = (minY + maxY) * 0.5;
        effTransform = {
            scaleX: 0.001,
            scaleZ: 0.001,
            offsetX: -cx * 0.001,
            offsetZ: -cy * 0.001,
            topY: 0.0008,
            bottomY: -0.0008,
            substrateMidY: 0,
        };
    }

    const absScale = Math.max(Math.abs(effTransform.scaleX) || 0, Math.abs(effTransform.scaleZ) || 0, 1e-4);
    const baseTopY = Number.isFinite(effTransform.topY)
        ? effTransform.topY
        : Number.isFinite((effTransform as any).topSurfaceY)
          ? Number((effTransform as any).topSurfaceY)
          : 0.0008;
    const baseBotY = Number.isFinite(effTransform.bottomY)
        ? effTransform.bottomY
        : Number.isFinite((effTransform as any).bottomSurfaceY)
          ? Number((effTransform as any).bottomSurfaceY)
          : -0.0008;
    const midY = Number.isFinite(effTransform.substrateMidY)
        ? effTransform.substrateMidY
        : (baseTopY + baseBotY) * 0.5;
    const slabThickness = Math.max(Math.abs(baseTopY - baseBotY), 1.6 * absScale);

    let liveBounds: { center: THREE.Vector3; radius: number; substrateMidY: number } | null = null;

    const isPlacementPhase =
        hideRoutes ||
        snapshot.phase === 'outline' ||
        snapshot.phase === 'placement_init' ||
        snapshot.phase === 'placement_refine';
    if (isPlacementPhase) {
        traceAnimator?.reset();
    }

    // 0. Draw live-sized PCB slab: rich solid green during placement, translucent dark X-ray glass
    // during routing so bottom B.Cu (blue) and inner layers shine cleanly through the board!
    if (boardRect) {
        const pMin = boardMmToWorld(boardRect.minX, boardRect.minY, effTransform);
        const pMax = boardMmToWorld(boardRect.maxX, boardRect.maxY, effTransform);
        const bw = Math.max(0.005, Math.abs(pMax.worldX - pMin.worldX));
        const bh = Math.max(0.005, Math.abs(pMax.worldZ - pMin.worldZ));
        const cxW = (pMin.worldX + pMax.worldX) * 0.5;
        const czW = (pMin.worldZ + pMax.worldZ) * 0.5;

        const slabGeo = new THREE.BoxGeometry(bw, slabThickness, bh);
        const slabMat = isPlacementPhase
            ? new THREE.MeshStandardMaterial({
                  color: 0x1d4d38,
                  roughness: 0.58,
                  metalness: 0.08,
              })
            : new THREE.MeshStandardMaterial({
                  color: 0x0f2a20,
                  roughness: 0.65,
                  metalness: 0.05,
                  transparent: true,
                  opacity: 0.34,
                  depthWrite: false,
              });
        const slabMesh = new THREE.Mesh(slabGeo, slabMat);
        slabMesh.position.set(cxW, midY, czW);
        slabMesh.renderOrder = 1;
        targetGroup.add(slabMesh);

        const edgesGeo = new THREE.EdgesGeometry(slabGeo);
        const edgesMat = new THREE.LineBasicMaterial({
            color: 0x34d399,
            transparent: true,
            opacity: isPlacementPhase ? 0.55 : 0.68,
        });
        const edgesLine = new THREE.LineSegments(edgesGeo, edgesMat);
        edgesLine.position.set(cxW, midY, czW);
        edgesLine.renderOrder = 2;
        targetGroup.add(edgesLine);

        liveBounds = {
            center: new THREE.Vector3(cxW, midY, czW),
            radius: Math.max(Math.hypot(bw * 0.5, bh * 0.5, slabThickness), 0.025),
            substrateMidY: midY,
        };
    }

    // 1. Live-animate real 3D KiCad GLB component models (or crisp procedural boxes if no GLB yet)
    if (snapshot.footprints && snapshot.footprints.length > 0) {
        if (hasBakedGlb && dynamicPartGroups.size > 0) {
            const moves: Pcb3dFootprintMove[] = [];
            for (const fp of snapshot.footprints) {
                const refKey = fp.reference.trim().toUpperCase();
                if (!refKey) continue;
                if (!poseMap.has(refKey) && !dynamicPartGroups.has(refKey)) continue;
                const side: 'top' | 'bottom' = fp.layer === 'B.Cu' ? 'bottom' : 'top';
                moves.push({
                    reference: fp.reference,
                    x: Number.isFinite(fp.origin_x) ? fp.origin_x! : fp.x,
                    y: Number.isFinite(fp.origin_y) ? fp.origin_y! : fp.y,
                    rotation: fp.rotation_deg,
                    side,
                });
            }
            if (moves.length > 0) {
                if (isPlacementPhase && placementAnimator && scene) {
                    animating = placementAnimator.animateRealGlbMoves({
                        scene,
                        moves,
                        snapshotFootprints: snapshot.footprints,
                        boardToWorld: effTransform,
                        dynamicPartGroups,
                        componentBoxes,
                        componentHighlightGeometries,
                        poseMap,
                        footprints,
                        componentSides,
                        baseTopY,
                        baseBotY,
                        absScale,
                    });
                } else {
                    placementAnimator?.snapAllToFinal(true);
                    applyLiveFootprintPosesTo3dScene({
                        moves,
                        boardToWorld: effTransform,
                        dynamicPartGroups,
                        componentBoxes,
                        componentHighlightGeometries,
                        poseMap,
                        footprints,
                        componentSides,
                    });
                }
            }
        } else if (!hideParts) {
            if (isPlacementPhase && placementAnimator && scene) {
                animating = placementAnimator.animateProxyFootprints({
                    scene,
                    snapshotFootprints: snapshot.footprints,
                    boardToWorld: effTransform,
                    baseTopY,
                    baseBotY,
                    absScale,
                    hideParts,
                });
            } else {
                placementAnimator?.snapAllToFinal(true);
                for (const fp of snapshot.footprints) {
                    const w = Math.max(0.0012, (fp.width || 2.5) * absScale);
                    const l = Math.max(0.0012, (fp.height || (fp as any).length || 2.5) * absScale);
                    const isConn = /^J|^CN|^CON/i.test(fp.reference.trim());
                    const isIc = /^U/i.test(fp.reference.trim());
                    const h = Math.max(
                        0.0008,
                        (fp.body_height && fp.body_height > 0.2
                            ? fp.body_height
                            : isConn
                              ? 4.5
                              : isIc
                                ? 1.8
                                : 1.1) * absScale
                    );
                    const boxGeo = new THREE.BoxGeometry(w, h, l);
                    const boxMat = new THREE.MeshStandardMaterial({
                        color: isConn ? 0x22c55e : isIc ? 0x1e293b : 0x64748b,
                        roughness: 0.42,
                        metalness: 0.22,
                    });
                    const boxMesh = new THREE.Mesh(boxGeo, boxMat);
                    const p = boardMmToWorld(fp.x, fp.y, effTransform);
                    const isBottom = fp.layer === 'B.Cu';
                    boxMesh.position.set(
                        p.worldX,
                        isBottom ? baseBotY - h * 0.5 : baseTopY + h * 0.5,
                        p.worldZ
                    );
                    boxMesh.rotation.y = ((fp.rotation_deg || 0) * Math.PI) / 180;
                    boxMesh.renderOrder = 25;
                    targetGroup.add(boxMesh);
                }
            }
        } else if (!isPlacementPhase) {
            placementAnimator?.snapAllToFinal(true);
        }

        // During Stage 4 routing (when 3D bodies are hidden so traces are unobstructed), render crisp
        // flat footprint courtyard silhouettes on the live board surface so trace endpoints look grounded.
        if (hideParts && !isPlacementPhase) {
            const fpGeo = new THREE.PlaneGeometry(1, 1);
            fpGeo.rotateX(-Math.PI / 2);
            const fpMat = new THREE.MeshBasicMaterial({
                color: 0x132620,
                transparent: true,
                opacity: 0.42,
                side: THREE.DoubleSide,
                depthWrite: false,
            });
            const inst = new THREE.InstancedMesh(fpGeo, fpMat, snapshot.footprints.length);
            const mat4 = new THREE.Matrix4();
            const posV = new THREE.Vector3();
            const quat = new THREE.Quaternion();
            const scl = new THREE.Vector3();
            const yAxis = new THREE.Vector3(0, 1, 0);
            const padLift = Math.max(0.015 * absScale, 0.00002);
            for (let i = 0; i < snapshot.footprints.length; i++) {
                const fp = snapshot.footprints[i]!;
                const p = boardMmToWorld(fp.x, fp.y, effTransform);
                const isBottom = fp.layer === 'B.Cu';
                posV.set(p.worldX, isBottom ? baseBotY - padLift : baseTopY + padLift, p.worldZ);
                quat.setFromAxisAngle(yAxis, ((fp.rotation_deg || 0) * Math.PI) / 180);
                scl.set(
                    Math.max(0.6, fp.width || 1.5) * absScale,
                    1,
                    Math.max(0.6, fp.height || 1.5) * absScale
                );
                mat4.compose(posV, quat, scl);
                inst.setMatrixAt(i, mat4);
            }
            inst.instanceMatrix.needsUpdate = true;
            inst.renderOrder = 20;
            targetGroup.add(inst);
        }
    }

    // 2. Render live FastRoute copper traces & vias directly on the live board surface
    const lift = Math.max(0.045 * absScale, 0.00005);
    const topY = baseTopY + lift;
    const botY = baseBotY - lift;

    if (isPlacementPhase) {
        traceAnimator?.reset();
    }
    if (!isPlacementPhase && snapshot.traces && snapshot.traces.length > 0) {
        // Distinct per-layer copper palette matching 2D PCB viewer (never green for inner layers).
        // Inner layers step just above baseTopY (under F.Cu) so every signal layer is visible & unmistakable in Top View.
        const stepY = lift * 0.14;
        const knownLayers = new Set(['F.Cu', 'Top', 'B.Cu', 'Bottom', 'In1.Cu', 'In2.Cu', 'In3.Cu', 'In4.Cu', 'In5.Cu', 'In6.Cu']);
        const layers: LiveLayerStyle[] = [
            { key: 'b_cu', match: (l) => l === 'B.Cu' || l === 'Bottom', y: botY, colorHex: 0x3b82f6, opacity: 0.94, order: 41 },
            { key: 'in6', match: (l) => l === 'In6.Cu', y: baseTopY + stepY * 1, colorHex: 0xeab308, opacity: 0.90, order: 42 },
            { key: 'in5', match: (l) => l === 'In5.Cu', y: baseTopY + stepY * 2, colorHex: 0xf97316, opacity: 0.90, order: 42 },
            { key: 'in4', match: (l) => l === 'In4.Cu', y: baseTopY + stepY * 3, colorHex: 0xec4899, opacity: 0.92, order: 42 },
            { key: 'in3', match: (l) => l === 'In3.Cu', y: baseTopY + stepY * 4, colorHex: 0x06b6d4, opacity: 0.92, order: 42 },
            { key: 'in2', match: (l) => l === 'In2.Cu', y: baseTopY + stepY * 5, colorHex: 0xa855f7, opacity: 0.94, order: 43 },
            { key: 'in1', match: (l) => l === 'In1.Cu', y: baseTopY + stepY * 6, colorHex: 0xf59e0b, opacity: 0.94, order: 43 },
            { key: 'other', match: (l) => !knownLayers.has(l), y: baseTopY + stepY * 3.5, colorHex: 0x06b6d4, opacity: 0.88, order: 42 },
            { key: 'f_cu', match: (l) => l === 'F.Cu' || l === 'Top', y: topY + stepY * 2, colorHex: 0xef4444, opacity: 0.98, order: 44 },
        ];

        if (traceAnimator) {
            const traceAnim = traceAnimator.buildAnimatedLayerMeshes({
                traces: snapshot.traces,
                transform: effTransform,
                layers,
                targetGroup,
            });
            if (traceAnim) animating = true;
        } else {
            for (const layerSpec of layers) {
                const geo = buildTraceBufferGeometry(snapshot.traces, effTransform, layerSpec.y, layerSpec.match);
                if (!geo) continue;
                const mat = new THREE.MeshBasicMaterial({
                    color: layerSpec.colorHex,
                    transparent: true,
                    opacity: layerSpec.opacity,
                    side: THREE.DoubleSide,
                    depthTest: false,
                    depthWrite: false,
                });
                const mesh = new THREE.Mesh(geo, mat);
                mesh.renderOrder = layerSpec.order;
                targetGroup.add(mesh);
            }
        }
    }

    if (!isPlacementPhase && snapshot.vias && snapshot.vias.length > 0) {
        const boardH = slabThickness + lift * 2.4;
        const viaRadius = Math.max(0.28 * absScale, 0.00025);
        const viaGeo = new THREE.CylinderGeometry(viaRadius, viaRadius, boardH, 10);
        const viaMat = new THREE.MeshStandardMaterial({
            color: 0xe2e8f0,
            roughness: 0.25,
            metalness: 0.85,
        });
        const inst = new THREE.InstancedMesh(viaGeo, viaMat, snapshot.vias.length);
        const mat4 = new THREE.Matrix4();
        for (let i = 0; i < snapshot.vias.length; i++) {
            const p = boardMmToWorld(snapshot.vias[i][0], snapshot.vias[i][1], effTransform);
            mat4.makeTranslation(p.worldX, midY, p.worldZ);
            inst.setMatrixAt(i, mat4);
        }
        inst.instanceMatrix.needsUpdate = true;
        inst.renderOrder = 45;
        targetGroup.add(inst);
    }

    return { liveBounds, animating };
}

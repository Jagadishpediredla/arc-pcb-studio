import * as THREE from 'three';
import type { PcbFootprintMeta } from '../../stores/ecad/ecadTypes';
import type { PcbCopperSegment } from '../../stores/ecad/pcbSexpDiff';
import { normalizeNetName } from './ecadSchTypes';
import type { PcbBoardToWorldTransform } from './pcb3dChoreography';
import { computeLiveLocalTracePreview } from './pcb3dLocalTraceRouter';
import type { Pcb3dNetCopperIndex } from './pcb3dNetCopperTrace';
import {
    boardMmToWorld,
    getFootprintWorldBox,
    type InitialAndCurrentPose,
} from './pcb3dPlacementEngine';

export function isPoseAtBakedInit(pose: InitialAndCurrentPose | undefined): boolean {
    if (!pose) return true;
    const dRot = Math.abs((((pose.curRot - pose.initRot) % 360) + 540) % 360 - 180);
    return (
        Math.abs(pose.curX - pose.initX) <= 0.002 &&
        Math.abs(pose.curY - pose.initY) <= 0.002 &&
        dRot <= 0.05 &&
        (pose.curSide ?? pose.initSide) === pose.initSide
    );
}

/**
 * Builds a flat PCB silkscreen Reference Designator mesh lying directly on the board plane
 * beside the footprint pads (just like real KiCad F.SilkS / B.SilkS text) so the component
 * name moves and rotates rigidly with the component body & pads at 60 FPS.
 */
export function createFlatSilkscreenRefDesMesh(
    reference: string,
    side: 'top' | 'bottom',
    mmToWorld: number
): { mesh: THREE.Mesh; widthWorld: number; heightWorld: number } | null {
    if (typeof document === 'undefined' || !reference) return null;
    const canvas = document.createElement('canvas');
    canvas.width = 256;
    canvas.height = 96;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.font = '700 62px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    ctx.lineWidth = 6;
    ctx.strokeStyle = 'rgba(20, 38, 34, 0.72)';
    ctx.strokeText(reference, canvas.width / 2, canvas.height / 2 + 2);
    ctx.fillStyle = side === 'bottom' ? '#7DD3FC' : '#E2ECE9';
    ctx.fillText(reference, canvas.width / 2, canvas.height / 2 + 2);

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.needsUpdate = true;

    const charCount = Math.max(2, reference.length);
    const heightMm = 1.05;
    const widthMm = Math.max(1.6, charCount * 0.68);
    const widthWorld = widthMm * mmToWorld;
    const heightWorld = heightMm * mmToWorld;

    const geo = new THREE.PlaneGeometry(widthWorld, heightWorld);
    geo.rotateX(-Math.PI / 2);
    if (side === 'bottom') {
        geo.scale(-1, 1, 1);
    }

    const mat = new THREE.MeshBasicMaterial({
        map: tex,
        transparent: true,
        alphaTest: 0.05,
        depthWrite: false,
        side: THREE.DoubleSide,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.renderOrder = 48;
    mesh.userData = { ownsGeometry: true };
    return { mesh, widthWorld, heightWorld };
}

function addBoardSurfaceRibbonSegment(params: {
    targetGroup: THREE.Group;
    seg: PcbCopperSegment;
    boardToWorld: PcbBoardToWorldTransform;
    surfaceY: number;
    widthMm: number;
    material: THREE.Material;
    renderOrder: number;
}): void {
    const { targetGroup, seg, boardToWorld, surfaceY, widthMm, material, renderOrder } = params;
    const p1 = boardMmToWorld(seg.x1, seg.y1, boardToWorld);
    const p2 = boardMmToWorld(seg.x2, seg.y2, boardToWorld);
    const dx = p2.worldX - p1.worldX;
    const dz = p2.worldZ - p1.worldZ;
    const len = Math.hypot(dx, dz);
    const absScale = Math.max(Math.abs(boardToWorld.scaleX), Math.abs(boardToWorld.scaleZ), 1e-4);
    const wWorld = Math.max(0.12 * absScale, widthMm * absScale);

    if (len > 1e-6) {
        const planeGeo = new THREE.PlaneGeometry(len, wWorld);
        planeGeo.rotateX(-Math.PI / 2);
        const mesh = new THREE.Mesh(planeGeo, material.clone());
        mesh.position.set((p1.worldX + p2.worldX) * 0.5, surfaceY, (p1.worldZ + p2.worldZ) * 0.5);
        mesh.rotation.y = -Math.atan2(dz, dx);
        mesh.renderOrder = renderOrder;
        mesh.userData = { ownsGeometry: true };
        targetGroup.add(mesh);
    }

    const capRadius = wWorld * 0.5;
    for (const pt of [p1, p2]) {
        const capGeo = new THREE.CircleGeometry(capRadius, 12);
        capGeo.rotateX(-Math.PI / 2);
        const capMesh = new THREE.Mesh(capGeo, material.clone());
        capMesh.position.set(pt.worldX, surfaceY, pt.worldZ);
        capMesh.renderOrder = renderOrder;
        capMesh.userData = { ownsGeometry: true };
        targetGroup.add(capMesh);
    }
}

/**
 * Masks old baked SMD pads, old baked silkscreen RefDes text, and old peeled trace stubs
 * at `(pose.initX, pose.initY)` with soldermask patches, and renders the live millisecond
 * 45°-routed copper trace segments to the displaced component's current pad coordinates.
 */
export function appendDisplacedOriginMasksAndLiveTraces(params: {
    targetGroup: THREE.Group;
    boardToWorld: PcbBoardToWorldTransform;
    footprints?: readonly PcbFootprintMeta[];
    poseMap?: ReadonlyMap<string, InitialAndCurrentPose> | null;
    copperIndex?: Pcb3dNetCopperIndex | null;
}): Set<string> {
    const { targetGroup, boardToWorld, footprints, poseMap, copperIndex } = params;
    const routedNetNames = new Set<string>();
    if (!footprints || footprints.length === 0 || !poseMap || poseMap.size === 0) {
        return routedNetNames;
    }

    const absScale = Math.max(Math.abs(boardToWorld.scaleX), Math.abs(boardToWorld.scaleZ), 1e-4);
    const scaleX = Math.abs(boardToWorld.scaleX);
    const scaleZ = Math.abs(boardToWorld.scaleZ);

    const maskMat = new THREE.MeshBasicMaterial({
        color: 0x4f7d70,
        side: THREE.DoubleSide,
        polygonOffset: true,
        polygonOffsetFactor: -1.6,
        polygonOffsetUnits: -1.6,
    });

    let displacedCount = 0;
    for (const fp of footprints) {
        const refKey = fp.reference.trim().toUpperCase();
        const pose = poseMap.get(refKey);
        if (pose && !isPoseAtBakedInit(pose)) {
            displacedCount += 1;
            if (displacedCount > 16) {
                // Full-board batch displacement (Auto Layout / Undo / Redo before new GLB loads):
                // never run single-part interactive drag A* local routing across the whole board!
                maskMat.dispose();
                return routedNetNames;
            }
        }
    }
    let hasDisplaced = false;
    for (const fp of footprints) {
        const refKey = fp.reference.trim().toUpperCase();
        const pose = poseMap.get(refKey);
        if (!pose || isPoseAtBakedInit(pose)) continue;
        hasDisplaced = true;

        const initSide = pose.initSide ?? (fp.side === 'bottom' ? 'bottom' : 'top');
        const maskY =
            initSide === 'bottom'
                ? boardToWorld.bottomY - absScale * 0.045
                : boardToWorld.topY + absScale * 0.045;

        // Compute world box covering old baked pads + old baked silkscreen Reference Designator at initPose
        let minPadX = Infinity;
        let maxPadX = -Infinity;
        let minPadY = Infinity;
        let maxPadY = -Infinity;
        const fpRot = fp.rotation || 0;
        const radFp = (-fpRot * Math.PI) / 180;
        const cosFp = Math.cos(radFp);
        const sinFp = Math.sin(radFp);
        const radInit = (-pose.initRot * Math.PI) / 180;
        const cosInit = Math.cos(radInit);
        const sinInit = Math.sin(radInit);

        for (const pad of fp.pads || []) {
            const dx = pad.x - fp.x;
            const dy = pad.y - fp.y;
            const lx = dx * cosFp + dy * sinFp;
            const ly = -dx * sinFp + dy * cosFp;
            const px = pose.initX + lx * cosInit - ly * sinInit;
            const py = pose.initY + lx * sinInit + ly * cosInit;
            const hw = Math.max(0.3, (pad.w || 0.6) * 0.55);
            const hh = Math.max(0.3, (pad.h || 0.6) * 0.55);
            minPadX = Math.min(minPadX, px - hw);
            maxPadX = Math.max(maxPadX, px + hw);
            minPadY = Math.min(minPadY, py - hh);
            maxPadY = Math.max(maxPadY, py + hh);
        }

        const initBox = getFootprintWorldBox(fp, pose.initX, pose.initY, pose.initRot, 'body');
        const minX = (Number.isFinite(minPadX) ? minPadX : initBox.minX) - 0.14;
        const maxX = (Number.isFinite(maxPadX) ? maxPadX : initBox.maxX) + 0.14;
        const minY = (Number.isFinite(minPadY) ? minPadY : initBox.minY) - 0.14;
        const maxY = (Number.isFinite(maxPadY) ? maxPadY : initBox.maxY) + 0.14;

        const centerWorld = boardMmToWorld((minX + maxX) * 0.5, (minY + maxY) * 0.5, boardToWorld);
        const patchGeo = new THREE.PlaneGeometry(
            Math.max(0.8, maxX - minX) * scaleX,
            Math.max(0.8, maxY - minY) * scaleZ
        );
        patchGeo.rotateX(-Math.PI / 2);
        const patchMesh = new THREE.Mesh(patchGeo, maskMat.clone());
        patchMesh.position.set(centerWorld.worldX, maskY, centerWorld.worldZ);
        patchMesh.renderOrder = 5;
        patchMesh.userData = { ownsGeometry: true };
        targetGroup.add(patchMesh);
    }

    if (!hasDisplaced || !copperIndex) {
        maskMat.dispose();
        return routedNetNames;
    }

    const preview = computeLiveLocalTracePreview({
        copperIndex,
        footprints,
        poseMap,
    });

    for (const peeled of preview.peeledSegments) {
        const y =
            peeled.layer === 'B.Cu'
                ? boardToWorld.bottomY - absScale * 0.045
                : boardToWorld.topY + absScale * 0.045;
        addBoardSurfaceRibbonSegment({
            targetGroup,
            seg: peeled,
            boardToWorld,
            surfaceY: y,
            widthMm: (peeled.width || 0.2) + 0.16,
            material: maskMat,
            renderOrder: 5,
        });
    }

    const layerColors: Record<string, number> = {
        'F.Cu': 0xef4444,
        'B.Cu': 0x3b82f6,
        'In1.Cu': 0xf59e0b,
        'In2.Cu': 0xa855f7,
        'In3.Cu': 0x06b6d4,
        'In4.Cu': 0xec4899,
        'In5.Cu': 0xf97316,
        'In6.Cu': 0xeab308,
    };
    const layerMats = new Map<string, THREE.MeshBasicMaterial>();
    const getLayerMat = (layer: string) => {
        let mat = layerMats.get(layer);
        if (!mat) {
            mat = new THREE.MeshBasicMaterial({
                color: layerColors[layer] ?? 0x06b6d4,
                side: THREE.DoubleSide,
                depthWrite: false,
            });
            layerMats.set(layer, mat);
        }
        return mat;
    };

    for (const routed of preview.routedSegments) {
        if (routed.netName) {
            routedNetNames.add(normalizeNetName(routed.netName).toUpperCase());
        }
        const isBot = routed.layer === 'B.Cu';
        const isTop = routed.layer === 'F.Cu';
        const y = isBot
            ? boardToWorld.bottomY - absScale * 0.075
            : isTop
              ? boardToWorld.topY + absScale * 0.075
              : boardToWorld.topY + absScale * 0.055;
        addBoardSurfaceRibbonSegment({
            targetGroup,
            seg: routed,
            boardToWorld,
            surfaceY: y,
            widthMm: routed.width || 0.2,
            material: getLayerMat(routed.layer),
            renderOrder: isTop ? 16 : 15,
        });
    }

    maskMat.dispose();
    for (const m of layerMats.values()) m.dispose();
    return routedNetNames;
}

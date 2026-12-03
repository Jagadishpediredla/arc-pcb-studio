import * as THREE from 'three';
import type { PcbFootprintMeta } from '../../stores/ecad/ecadTypes';
import type { PcbBoardToWorldTransform } from './pcb3dChoreography';
import {
    boardMmToWorld,
    getFootprintWorldBox,
    type Pcb3dFootprintMove,
    type Pcb3dLockSide,
} from './pcb3dPlacementEngine';

export interface ScreenMarqueeRect {
    left: number;
    top: number;
    right: number;
    bottom: number;
}

/**
 * Figma-style 3D Marquee Selection: projects every footprint's physical body corners
 * (or 3D mesh box center) into viewport CSS pixel space and returns all references
 * intersecting the user's Shift+Drag rectangle on the active PCB side.
 */
export function selectFootprintsInScreenRect(params: {
    rect: ScreenMarqueeRect;
    viewportWidth: number;
    viewportHeight: number;
    camera: THREE.Camera;
    footprints: readonly PcbFootprintMeta[];
    boardToWorld: PcbBoardToWorldTransform | null;
    componentBoxes?: ReadonlyMap<string, THREE.Box3>;
    lockSide: Pcb3dLockSide;
}): string[] {
    const {
        rect,
        viewportWidth,
        viewportHeight,
        camera,
        footprints,
        boardToWorld,
        componentBoxes,
        lockSide,
    } = params;

    if (viewportWidth <= 0 || viewportHeight <= 0 || footprints.length === 0) return [];
    const minPxX = Math.min(rect.left, rect.right);
    const maxPxX = Math.max(rect.left, rect.right);
    const minPxY = Math.min(rect.top, rect.bottom);
    const maxPxY = Math.max(rect.top, rect.bottom);

    const selected: string[] = [];
    const tmp = new THREE.Vector3();

    for (const fp of footprints) {
        const side: 'top' | 'bottom' = fp.side === 'bottom' ? 'bottom' : 'top';
        if (lockSide === 'top' && side !== 'top') continue;
        if (lockSide === 'bottom' && side !== 'bottom') continue;

        const refUpper = fp.reference.trim().toUpperCase();
        let fpMinX = Infinity;
        let fpMaxX = -Infinity;
        let fpMinY = Infinity;
        let fpMaxY = -Infinity;
        let hasValidPoint = false;

        const box3 = componentBoxes?.get(refUpper);
        if (box3 && !box3.isEmpty()) {
            const xs = [box3.min.x, box3.max.x];
            const ys = [box3.min.y, box3.max.y];
            const zs = [box3.min.z, box3.max.z];
            for (const x of xs) {
                for (const y of ys) {
                    for (const z of zs) {
                        tmp.set(x, y, z).project(camera);
                        if (tmp.z < -1 || tmp.z > 1) continue;
                        const px = (tmp.x * 0.5 + 0.5) * viewportWidth;
                        const py = (-tmp.y * 0.5 + 0.5) * viewportHeight;
                        if (px < fpMinX) fpMinX = px;
                        if (px > fpMaxX) fpMaxX = px;
                        if (py < fpMinY) fpMinY = py;
                        if (py > fpMaxY) fpMaxY = py;
                        hasValidPoint = true;
                    }
                }
            }
        } else if (boardToWorld) {
            const wb = getFootprintWorldBox(fp, fp.x, fp.y, fp.rotation || 0, 'body');
            const surfY = side === 'bottom' ? boardToWorld.bottomY : boardToWorld.topY;
            const corners: Array<[number, number]> = [
                [wb.minX, wb.minY],
                [wb.maxX, wb.minY],
                [wb.maxX, wb.maxY],
                [wb.minX, wb.maxY],
            ];
            for (const [cx, cy] of corners) {
                const w = boardMmToWorld(cx, cy, boardToWorld);
                tmp.set(w.worldX, surfY, w.worldZ).project(camera);
                if (tmp.z < -1 || tmp.z > 1) continue;
                const px = (tmp.x * 0.5 + 0.5) * viewportWidth;
                const py = (-tmp.y * 0.5 + 0.5) * viewportHeight;
                if (px < fpMinX) fpMinX = px;
                if (px > fpMaxX) fpMaxX = px;
                if (py < fpMinY) fpMinY = py;
                if (py > fpMaxY) fpMaxY = py;
                hasValidPoint = true;
            }
        }

        if (!hasValidPoint) continue;
        // Standard CAD/Figma intersection test: footprint projected box overlaps marquee rect
        const intersects =
            fpMaxX >= minPxX && fpMinX <= maxPxX && fpMaxY >= minPxY && fpMinY <= maxPxY;
        if (intersects) {
            selected.push(refUpper);
        }
    }

    return selected;
}

export interface BakedGlbPoseSnapshot {
    x: number;
    y: number;
    rotation: number;
    side: 'top' | 'bottom';
}

/**
 * Prevents background GLB re-bakes from snapping recently moved/rotated/flipped components
 * backwards when the user continued editing while `kicad-cli pcb export glb` was in flight.
 * Returns the exact delta moves needed to re-apply live store poses onto the freshly loaded GLB.
 */
export function computePostGlbReloadReconciliationMoves(params: {
    bakedSnapshot: ReadonlyMap<string, BakedGlbPoseSnapshot>;
    liveFootprints: readonly PcbFootprintMeta[];
}): Pcb3dFootprintMove[] {
    const { bakedSnapshot, liveFootprints } = params;
    if (bakedSnapshot.size === 0 || liveFootprints.length === 0) return [];

    const deltaMoves: Pcb3dFootprintMove[] = [];
    for (const fp of liveFootprints) {
        const refUpper = fp.reference.trim().toUpperCase();
        const baked = bakedSnapshot.get(refUpper);
        if (!baked) continue;
        const liveSide: 'top' | 'bottom' = fp.side === 'bottom' ? 'bottom' : 'top';
        const liveRot = fp.rotation || 0;
        const dPos = Math.hypot(fp.x - baked.x, fp.y - baked.y);
        const dRot = Math.abs((((liveRot - baked.rotation) % 360) + 540) % 360 - 180);
        if (dPos > 0.005 || dRot > 0.05 || liveSide !== baked.side) {
            deltaMoves.push({
                reference: refUpper,
                x: fp.x,
                y: fp.y,
                rotation: liveRot,
                side: liveSide,
            });
        }
    }
    return deltaMoves;
}

export function captureBakedGlbPoseSnapshot(
    footprints: readonly PcbFootprintMeta[]
): Map<string, BakedGlbPoseSnapshot> {
    const snap = new Map<string, BakedGlbPoseSnapshot>();
    for (const fp of footprints) {
        snap.set(fp.reference.trim().toUpperCase(), {
            x: fp.x,
            y: fp.y,
            rotation: fp.rotation || 0,
            side: fp.side === 'bottom' ? 'bottom' : 'top',
        });
    }
    return snap;
}

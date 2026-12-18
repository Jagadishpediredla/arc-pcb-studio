import * as THREE from 'three';
import type { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type { CompareViewport } from './pcb2dCompareCanvas';
import type { BoardToSvgTransform, SvgBoundsBox } from './pcb2dHighlightRenderer';
import type { PcbBoardToWorldTransform } from './pcb3dChoreography';
import type { SvgViewBox } from './svgCanvasUtils';

export interface SvgWorldTransform {
    scaleX: number; // worldX = svgX * scaleX + offsetX
    scaleZ: number; // worldZ = svgY * scaleZ + offsetZ
    offsetX: number;
    offsetZ: number;
    refY: number; // PCB top surface Y in 3D world
}

export function computeSvgToWorldTransform(
    boardToWorld: PcbBoardToWorldTransform | null,
    boardToSvg: BoardToSvgTransform | null,
    substrateBox: THREE.Box3 | null,
    fallbackCenter: THREE.Vector3 | null,
    fallbackRadius: number,
    viewBox: SvgViewBox | null,
    svgEdgeBounds: SvgBoundsBox | null
): SvgWorldTransform | null {
    if (
        boardToWorld &&
        boardToSvg &&
        Math.abs(boardToWorld.scaleX) > 1e-7 &&
        Math.abs(boardToWorld.scaleZ) > 1e-7 &&
        Math.abs(boardToSvg.scale) > 1e-7
    ) {
        const scaleX = boardToWorld.scaleX / boardToSvg.scale;
        const scaleZ = boardToWorld.scaleZ / boardToSvg.scale;
        const offsetX = boardToWorld.offsetX - (boardToSvg.offsetX / boardToSvg.scale) * boardToWorld.scaleX;
        const offsetZ = boardToWorld.offsetZ - (boardToSvg.offsetY / boardToSvg.scale) * boardToWorld.scaleZ;
        const refY = Number.isFinite(boardToWorld.topY)
            ? boardToWorld.topY
            : Number.isFinite(boardToWorld.substrateMidY)
              ? boardToWorld.substrateMidY
              : substrateBox && !substrateBox.isEmpty()
                ? substrateBox.max.y
                : 0;
        return { scaleX, scaleZ, offsetX, offsetZ, refY };
    }

    if (!viewBox) return null;

    const sb = svgEdgeBounds || {
        minX: viewBox.minX,
        maxX: viewBox.minX + viewBox.width,
        minY: viewBox.minY,
        maxY: viewBox.minY + viewBox.height,
    };
    const svgW = Math.max(sb.maxX - sb.minX, 1e-6);
    const svgH = Math.max(sb.maxY - sb.minY, 1e-6);

    if (substrateBox && !substrateBox.isEmpty()) {
        const worldW = substrateBox.max.x - substrateBox.min.x;
        const worldH = substrateBox.max.z - substrateBox.min.z;
        if (worldW > 1e-6 && worldH > 1e-6) {
            const scaleX = worldW / svgW;
            const scaleZ = worldH / svgH;
            return {
                scaleX,
                scaleZ,
                offsetX: substrateBox.min.x - sb.minX * scaleX,
                offsetZ: substrateBox.min.z - sb.minY * scaleZ,
                refY: substrateBox.max.y,
            };
        }
    }

    if (fallbackCenter && fallbackRadius > 1e-6) {
        const diag = Math.hypot(svgW, svgH);
        const uniform = (fallbackRadius * 2) / Math.max(diag, 1e-6);
        const svgCx = (sb.minX + sb.maxX) * 0.5;
        const svgCy = (sb.minY + sb.maxY) * 0.5;
        return {
            scaleX: uniform,
            scaleZ: uniform,
            offsetX: fallbackCenter.x - svgCx * uniform,
            offsetZ: fallbackCenter.z - svgCy * uniform,
            refY: fallbackCenter.y,
        };
    }

    return null;
}

export function fitSharedViewportToBoard(
    vp: CompareViewport,
    viewBox: SvgViewBox,
    cw: number,
    ch: number
): void {
    const pad = 28;
    const availW = Math.max(40, cw - pad * 2);
    const availH = Math.max(40, ch - pad * 2);
    const fitted = Math.min(
        availW / Math.max(viewBox.width, 1e-4),
        availH / Math.max(viewBox.height, 1e-4)
    );
    vp.cx = viewBox.minX + viewBox.width * 0.5;
    vp.cy = viewBox.minY + viewBox.height * 0.5;
    vp.fittedScale = fitted;
    vp.scale = fitted;
    vp.initialized = true;
}

export function applySharedViewportTo3dTopCamera(
    vp: CompareViewport,
    tf: SvgWorldTransform,
    camera: THREE.PerspectiveCamera,
    controls: OrbitControls,
    viewportH: number
): boolean {
    if (!vp.initialized || viewportH <= 0) return false;
    const tanHalfFov = Math.tan(THREE.MathUtils.degToRad(camera.fov * 0.5));
    if (tanHalfFov <= 1e-6) return false;

    const tx = vp.cx * tf.scaleX + tf.offsetX;
    const tz = vp.cy * tf.scaleZ + tf.offsetZ;
    const visibleSvgH = viewportH / Math.max(vp.scale, 1e-6);
    const visibleWorldH = visibleSvgH * Math.abs(tf.scaleZ);
    const rawDist = (visibleWorldH * 0.5 * Math.max(camera.zoom, 1e-4)) / tanHalfFov;
    const minDist = Math.max(controls.minDistance || 0.00015, 0.00015);
    const maxDist = Math.max(controls.maxDistance || 25, minDist * 10);
    const dist = Math.min(Math.max(rawDist, minDist), maxDist);
    const signZ = Math.sign(tf.scaleZ) || 1;

    controls.target.set(tx, tf.refY, tz);
    camera.up.set(0, 1, 0);
    camera.position.set(tx, tf.refY + dist, tz + dist * 0.0005 * signZ);
    camera.lookAt(controls.target);
    camera.updateProjectionMatrix();
    controls.update();
    return true;
}

export function syncSharedViewportFrom3dTopCamera(
    vp: CompareViewport,
    tf: SvgWorldTransform,
    camera: THREE.PerspectiveCamera,
    controls: OrbitControls,
    viewportH: number
): boolean {
    if (viewportH <= 0 || Math.abs(tf.scaleX) <= 1e-9 || Math.abs(tf.scaleZ) <= 1e-9) {
        return false;
    }
    const tanHalfFov = Math.tan(THREE.MathUtils.degToRad(camera.fov * 0.5));
    if (tanHalfFov <= 1e-6) return false;

    const signZ = Math.sign(tf.scaleZ) || 1;
    const dist = Math.max(camera.position.y - tf.refY, Math.max(controls.minDistance || 0.00015, 0.00015));

    // Keep camera strictly orthogonal top-down with zero lateral drift
    controls.target.y = tf.refY;
    camera.position.x = controls.target.x;
    camera.position.z = controls.target.z + dist * 0.0005 * signZ;
    camera.up.set(0, 1, 0);
    camera.lookAt(controls.target);

    const visibleWorldH = (2 * dist * tanHalfFov) / Math.max(camera.zoom, 1e-4);
    const visibleSvgH = visibleWorldH / Math.abs(tf.scaleZ);
    if (visibleSvgH <= 1e-6) return false;

    const nextScale = viewportH / visibleSvgH;
    vp.cx = (controls.target.x - tf.offsetX) / tf.scaleX;
    vp.cy = (controls.target.z - tf.offsetZ) / tf.scaleZ;
    vp.scale = nextScale;
    if (!vp.initialized) {
        vp.fittedScale = nextScale;
        vp.initialized = true;
    }
    return true;
}

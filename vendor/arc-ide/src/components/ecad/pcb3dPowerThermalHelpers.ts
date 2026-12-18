import * as THREE from 'three';
import type { PcbFootprintMeta } from '../../stores/ecad/ecadTypes';
import type { PcbBoardToWorldTransform } from './pcb3dChoreography';
import { boardMmToWorld } from './pcb3dPlacementEngine';
import {
    sampleColormapRgb,
    type SimLayerFieldGrid,
} from './pcb3dPowerThermalTypes';

export interface OrientedSegment {
    x1: number;
    y1: number;
    x2: number;
    y2: number;
    layerName: string;
    widthMm: number;
    dStart: number;
    dEnd: number;
}

export function canPlaceBadge(
    pt: [number, number],
    placed: Array<[number, number]>,
    minGapMm = 7.5
): boolean {
    for (const prev of placed) {
        if (Math.hypot(pt[0] - prev[0], pt[1] - prev[1]) < minGapMm) {
            return false;
        }
    }
    placed.push(pt);
    return true;
}

export function findNearestFootprintRef(
    pt: [number, number] | null,
    candidates: readonly string[],
    footprints?: readonly PcbFootprintMeta[],
    excludeRef?: string
): string {
    if (!pt || !footprints || footprints.length === 0) return '';
    const excl = excludeRef ? excludeRef.trim().toUpperCase() : '';
    const candSet =
        candidates.length > 0
            ? new Set(candidates.map((c) => c.trim().toUpperCase()))
            : null;
    let bestRef = '';
    let bestDist = 14.0;
    for (const fp of footprints) {
        const refUp = fp.reference.trim().toUpperCase();
        if (!refUp || refUp === excl) continue;
        if (candSet && !candSet.has(refUp)) continue;
        const d = Math.hypot(fp.x - pt[0], fp.y - pt[1]);
        if (d < bestDist) {
            bestDist = d;
            bestRef = fp.reference.trim();
        }
    }
    return bestRef;
}

export function buildCornerQuadGeometry(
    x0Mm: number,
    y0Mm: number,
    x1Mm: number,
    y1Mm: number,
    worldY: number,
    b2w: PcbBoardToWorldTransform
): THREE.BufferGeometry {
    const p00 = boardMmToWorld(x0Mm, y0Mm, b2w);
    const p10 = boardMmToWorld(x1Mm, y0Mm, b2w);
    const p11 = boardMmToWorld(x1Mm, y1Mm, b2w);
    const p01 = boardMmToWorld(x0Mm, y1Mm, b2w);

    const positions = new Float32Array([
        p00.worldX, worldY, p00.worldZ,
        p10.worldX, worldY, p10.worldZ,
        p11.worldX, worldY, p11.worldZ,
        p01.worldX, worldY, p01.worldZ,
    ]);
    const uvs = new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]);
    const indices = [0, 1, 2, 0, 2, 3];

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    return geo;
}

export function resolveLayerWorldY(
    layerName: string,
    stackupLayers: readonly string[],
    b2w: PcbBoardToWorldTransform,
    surfaceLift: number
): number {
    const norm = layerName.trim();
    if (norm === 'F.Cu' || norm === stackupLayers[0]) {
        return b2w.topY + surfaceLift;
    }
    if (norm === 'B.Cu' || norm === stackupLayers[stackupLayers.length - 1]) {
        return b2w.bottomY - surfaceLift;
    }
    const idx = stackupLayers.indexOf(norm);
    const n = Math.max(stackupLayers.length - 1, 1);
    const frac = idx >= 0 ? idx / n : 0.5;
    return b2w.topY - frac * (b2w.topY - b2w.bottomY);
}

export function createHotspotBadgeSprite(
    label: string,
    accentHex: string,
    worldScale: number
): { sprite: THREE.Sprite; tex: THREE.CanvasTexture; mat: THREE.SpriteMaterial } | null {
    if (typeof document === 'undefined') return null;
    const canvas = document.createElement('canvas');
    canvas.width = 236;
    canvas.height = 52;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = '#12161F';
    ctx.beginPath();
    ctx.roundRect(6, 6, 224, 40, 10);
    ctx.fill();

    ctx.fillStyle = accentHex;
    ctx.beginPath();
    ctx.arc(24, 26, 4.5, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = '#F8FAFC';
    ctx.font = '600 18px system-ui, -apple-system, sans-serif';
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    ctx.fillText(label, 38, 27, 182);

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.needsUpdate = true;

    const mat = new THREE.SpriteMaterial({
        map: tex,
        transparent: true,
        depthTest: false,
    });
    const sprite = new THREE.Sprite(mat);
    sprite.scale.set(worldScale * 1.48, worldScale * 0.34, 1);
    sprite.renderOrder = 55;
    sprite.raycast = () => {};
    return { sprite, tex, mat };
}

export function createEndpointRingMesh(
    xMm: number,
    yMm: number,
    b2w: PcbBoardToWorldTransform,
    surfaceLift: number,
    absScale: number,
    colorHex: number
): { mesh: THREE.Mesh; geo: THREE.RingGeometry; mat: THREE.MeshBasicMaterial } {
    const w = boardMmToWorld(xMm, yMm, b2w);
    const innerR = Math.max(absScale * 0.36, 0.0004);
    const outerR = Math.max(absScale * 0.72, 0.00075);
    const geo = new THREE.RingGeometry(innerR, outerR, 28);
    geo.rotateX(-Math.PI / 2);
    const mat = new THREE.MeshBasicMaterial({
        color: colorHex,
        transparent: true,
        opacity: 0.96,
        depthTest: false,
        depthWrite: false,
        side: THREE.DoubleSide,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.set(w.worldX, b2w.topY + surfaceLift * 2.4, w.worldZ);
    mesh.renderOrder = 48;
    mesh.raycast = () => {};
    return { mesh, geo, mat };
}

export function computeContinuousSegmentOffsets(
    segments: ReadonlyArray<{ x1: number; y1: number; x2: number; y2: number }>
): Float32Array {
    const n = segments.length;
    const offsets = new Float32Array(n);
    if (n === 0) return offsets;

    const qKey = (x: number, y: number) => `${Math.round(x * 8)},${Math.round(y * 8)}`;
    const outAdj = new Map<string, number[]>();
    const inDeg = new Map<string, number>();

    for (let i = 0; i < n; i++) {
        const s = segments[i]!;
        const k1 = qKey(s.x1, s.y1);
        const k2 = qKey(s.x2, s.y2);
        const list = outAdj.get(k1);
        if (list) list.push(i);
        else outAdj.set(k1, [i]);
        inDeg.set(k2, (inDeg.get(k2) ?? 0) + 1);
    }

    const visited = new Uint8Array(n);
    const queue: Array<{ idx: number; dist: number }> = [];
    for (let i = 0; i < n; i++) {
        const s = segments[i]!;
        if ((inDeg.get(qKey(s.x1, s.y1)) ?? 0) === 0) {
            visited[i] = 1;
            queue.push({ idx: i, dist: 0 });
        }
    }

    const drain = () => {
        for (let head = 0; head < queue.length; head++) {
            const cur = queue[head]!;
            offsets[cur.idx] = cur.dist;
            const s = segments[cur.idx]!;
            const nextDist = cur.dist + Math.hypot(s.x2 - s.x1, s.y2 - s.y1);
            const nexts = outAdj.get(qKey(s.x2, s.y2));
            if (!nexts) continue;
            for (const ni of nexts) {
                if (!visited[ni]) {
                    visited[ni] = 1;
                    queue.push({ idx: ni, dist: nextDist });
                }
            }
        }
    };
    drain();
    for (let i = 0; i < n; i++) {
        if (!visited[i]) {
            visited[i] = 1;
            queue.push({ idx: i, dist: 0 });
            drain();
        }
    }
    return offsets;
}

export function orientAndAccumulateSegments(
    raw: ReadonlyArray<{ x1: number; y1: number; x2: number; y2: number; layerName: string; widthMm: number }>,
    startAnchor: [number, number] | null
): {
    segments: OrientedSegment[];
    startPt: [number, number] | null;
    endPt: [number, number] | null;
} {
    const n = raw.length;
    if (n === 0) return { segments: [], startPt: null, endPt: null };

    const qKey = (x: number, y: number) => `${Math.round(x * 6)},${Math.round(y * 6)}`;
    const adj = new Map<string, Array<{ idx: number; end: 1 | 2 }>>();
    const addAdj = (k: string, idx: number, end: 1 | 2) => {
        const list = adj.get(k);
        if (list) list.push({ idx, end });
        else adj.set(k, [{ idx, end }]);
    };
    for (let i = 0; i < n; i++) {
        const s = raw[i]!;
        addAdj(qKey(s.x1, s.y1), i, 1);
        addAdj(qKey(s.x2, s.y2), i, 2);
    }

    let seedIdx = 0;
    let seedEnd: 1 | 2 = 1;
    if (startAnchor) {
        let bestD = Infinity;
        for (let i = 0; i < n; i++) {
            const s = raw[i]!;
            const d1 = Math.hypot(s.x1 - startAnchor[0], s.y1 - startAnchor[1]);
            const d2 = Math.hypot(s.x2 - startAnchor[0], s.y2 - startAnchor[1]);
            if (d1 < bestD) {
                bestD = d1;
                seedIdx = i;
                seedEnd = 1;
            }
            if (d2 < bestD) {
                bestD = d2;
                seedIdx = i;
                seedEnd = 2;
            }
        }
    } else {
        for (let i = 0; i < n; i++) {
            const s = raw[i]!;
            if ((adj.get(qKey(s.x1, s.y1))?.length ?? 0) === 1) {
                seedIdx = i;
                seedEnd = 1;
                break;
            }
            if ((adj.get(qKey(s.x2, s.y2))?.length ?? 0) === 1) {
                seedIdx = i;
                seedEnd = 2;
                break;
            }
        }
    }

    const used = new Uint8Array(n);
    const out: OrientedSegment[] = [];
    const queue: Array<{ idx: number; flip: boolean; dist: number }> = [
        { idx: seedIdx, flip: seedEnd === 2, dist: 0 },
    ];
    used[seedIdx] = 1;

    const drain = () => {
        for (let head = 0; head < queue.length; head++) {
            const cur = queue[head]!;
            const s = raw[cur.idx]!;
            const x1 = cur.flip ? s.x2 : s.x1;
            const y1 = cur.flip ? s.y2 : s.y1;
            const x2 = cur.flip ? s.x1 : s.x2;
            const y2 = cur.flip ? s.y1 : s.y2;
            const len = Math.hypot(x2 - x1, y2 - y1);
            out.push({
                x1,
                y1,
                x2,
                y2,
                layerName: s.layerName,
                widthMm: s.widthMm,
                dStart: cur.dist,
                dEnd: cur.dist + len,
            });
            const neighbors = adj.get(qKey(x2, y2));
            if (!neighbors) continue;
            for (const nb of neighbors) {
                if (used[nb.idx]) continue;
                used[nb.idx] = 1;
                queue.push({ idx: nb.idx, flip: nb.end === 2, dist: cur.dist + len });
            }
        }
    };
    drain();
    for (let i = 0; i < n; i++) {
        if (!used[i]) {
            used[i] = 1;
            queue.push({ idx: i, flip: false, dist: 0 });
            drain();
        }
    }

    const startPt: [number, number] | null = out[0] ? [out[0].x1, out[0].y1] : null;
    let farthest: OrientedSegment | null = null;
    for (const s of out) {
        if (!farthest || s.dEnd > farthest.dEnd) farthest = s;
    }
    const endPt: [number, number] | null = farthest ? [farthest.x2, farthest.y2] : null;
    return { segments: out, startPt, endPt };
}

export function sampleLayerFieldNorm(
    layerFields: readonly SimLayerFieldGrid[],
    layerName: string,
    xMm: number,
    yMm: number,
    kind: 'drop' | 'j'
): number | null {
    const lf = layerFields.find((f) => f.layerName === layerName) || layerFields[0];
    if (!lf || lf.nx <= 0 || lf.ny <= 0 || lf.cellMm <= 0) return null;
    const buf = kind === 'drop' ? lf.dropNorm : lf.jNorm;
    const gx = Math.round((xMm - lf.x0) / lf.cellMm - 0.5);
    const gy = Math.round((yMm - lf.y0) / lf.cellMm - 0.5);
    let best = 0;
    for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
            const ix = gx + dx;
            const iy = gy + dy;
            if (ix < 0 || ix >= lf.nx || iy < 0 || iy >= lf.ny) continue;
            const v = buf[iy * lf.nx + ix] ?? 0;
            if (v > best) best = v;
        }
    }
    return best > 0 ? (best - 1) / 254 : null;
}

export function buildVectorColorRibbonsMesh(params: {
    segments: ReadonlyArray<{
        x1: number;
        y1: number;
        x2: number;
        y2: number;
        layerName: string;
        widthMm: number;
        tStart: number;
        tEnd: number;
        widthBoost?: number;
    }>;
    palette: 'ir_drop' | 'current_density';
    stackupLayers: readonly string[];
    b2w: PcbBoardToWorldTransform;
    surfaceLift: number;
}): { mesh: THREE.Mesh; material: THREE.MeshBasicMaterial } | null {
    const { segments, palette, stackupLayers, b2w, surfaceLift } = params;
    if (segments.length === 0) return null;
    const absScale = Math.max(Math.abs(b2w.scaleX), Math.abs(b2w.scaleZ), 1e-4);
    const vertCount = segments.length * 4;
    const positions = new Float32Array(vertCount * 3);
    const colors = new Float32Array(vertCount * 3);
    const indices: number[] = [];

    let vBase = 0;
    for (const seg of segments) {
        const w1 = boardMmToWorld(seg.x1, seg.y1, b2w);
        const w2 = boardMmToWorld(seg.x2, seg.y2, b2w);
        const dx = w2.worldX - w1.worldX;
        const dz = w2.worldZ - w1.worldZ;
        const worldLen = Math.hypot(dx, dz);
        if (worldLen < 1e-6) continue;
        const nx = -dz / worldLen;
        const nz = dx / worldLen;
        const boost = seg.widthBoost ?? 1.0;
        const halfW = Math.max(seg.widthMm, 0.24) * 0.72 * boost * absScale;
        const y = resolveLayerWorldY(seg.layerName, stackupLayers, b2w, surfaceLift * 1.35);

        const base = vBase * 3;
        positions[base] = w1.worldX + nx * halfW;
        positions[base + 1] = y;
        positions[base + 2] = w1.worldZ + nz * halfW;
        positions[base + 3] = w1.worldX - nx * halfW;
        positions[base + 4] = y;
        positions[base + 5] = w1.worldZ - nz * halfW;
        positions[base + 6] = w2.worldX - nx * halfW;
        positions[base + 7] = y;
        positions[base + 8] = w2.worldZ - nz * halfW;
        positions[base + 9] = w2.worldX + nx * halfW;
        positions[base + 10] = y;
        positions[base + 11] = w2.worldZ + nz * halfW;

        const [r1, g1, b1] = sampleColormapRgb(seg.tStart, palette);
        const [r2, g2, b2] = sampleColormapRgb(seg.tEnd, palette);
        for (const vi of [vBase, vBase + 1]) {
            colors[vi * 3] = r1 / 255;
            colors[vi * 3 + 1] = g1 / 255;
            colors[vi * 3 + 2] = b1 / 255;
        }
        for (const vi of [vBase + 2, vBase + 3]) {
            colors[vi * 3] = r2 / 255;
            colors[vi * 3 + 1] = g2 / 255;
            colors[vi * 3 + 2] = b2 / 255;
        }

        indices.push(vBase, vBase + 1, vBase + 2, vBase, vBase + 2, vBase + 3);
        vBase += 4;
    }

    if (indices.length === 0) return null;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions.subarray(0, vBase * 3), 3));
    geo.setAttribute('color', new THREE.BufferAttribute(colors.subarray(0, vBase * 3), 3));
    geo.setIndex(indices);

    const material = new THREE.MeshBasicMaterial({
        vertexColors: true,
        transparent: true,
        opacity: 0.96,
        depthTest: false,
        depthWrite: false,
        side: THREE.DoubleSide,
    });
    const mesh = new THREE.Mesh(geo, material);
    mesh.name = `pcb3d_vector_${palette}`;
    mesh.renderOrder = 37;
    mesh.raycast = () => {};
    return { mesh, material };
}

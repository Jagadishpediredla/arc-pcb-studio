import * as THREE from 'three';
import type { PcbBoardToWorldTransform } from './pcb3dChoreography';
import { boardMmToWorld } from './pcb3dPlacementEngine';

export interface CopperSegmentLike {
    x1: number;
    y1: number;
    x2: number;
    y2: number;
    width: number;
    layer: string;
}

export interface CopperTracePolyline {
    layer: string;
    widthMm: number;
    closed: boolean;
    pointsMm: Array<{ x: number; y: number }>;
}

interface Pt2 {
    x: number;
    z: number;
}

function ptSnapKey(x: number, y: number): string {
    return `${Math.round(x * 200)},${Math.round(y * 200)}`;
}

function simplifyCollinearPoints(
    pts: Array<{ x: number; y: number }>,
    closed: boolean
): Array<{ x: number; y: number }> {
    if (pts.length <= 2) return pts;
    const deduped: Array<{ x: number; y: number }> = [pts[0]!];
    for (let i = 1; i < pts.length; i++) {
        const prev = deduped[deduped.length - 1]!;
        const cur = pts[i]!;
        if (Math.hypot(cur.x - prev.x, cur.y - prev.y) > 1e-4) {
            deduped.push(cur);
        }
    }
    if (closed && deduped.length > 2) {
        const first = deduped[0]!;
        const last = deduped[deduped.length - 1]!;
        if (Math.hypot(last.x - first.x, last.y - first.y) <= 1e-4) {
            deduped.pop();
        }
    }
    if (deduped.length <= 2) return deduped;

    const out: Array<{ x: number; y: number }> = [];
    const n = deduped.length;
    for (let i = 0; i < n; i++) {
        if (!closed && (i === 0 || i === n - 1)) {
            out.push(deduped[i]!);
            continue;
        }
        const prev = deduped[(i - 1 + n) % n]!;
        const cur = deduped[i]!;
        const next = deduped[(i + 1) % n]!;
        const dx1 = cur.x - prev.x;
        const dy1 = cur.y - prev.y;
        const dx2 = next.x - cur.x;
        const dy2 = next.y - cur.y;
        const l1 = Math.hypot(dx1, dy1);
        const l2 = Math.hypot(dx2, dy2);
        if (l1 <= 1e-5 || l2 <= 1e-5) continue;
        const dot = (dx1 * dx2 + dy1 * dy2) / (l1 * l2);
        const cross = Math.abs(dx1 * dy2 - dy1 * dx2) / Math.max(l1 + l2, 1e-5);
        if (dot > 0.9997 && cross < 0.0015) {
            continue;
        }
        out.push(cur);
    }
    return out.length >= 2 ? out : deduped;
}

/**
 * Chains discrete KiCad copper segments sharing `(layer, width)` into maximal continuous
 * polyline paths (keeping T-junction trunks continuous along the straightest pair of branches).
 */
export function chainCopperSegmentsToPolylines(
    segments: readonly CopperSegmentLike[]
): CopperTracePolyline[] {
    const groups = new Map<string, { layer: string; widthMm: number; segs: CopperSegmentLike[] }>();
    for (const seg of segments) {
        if (!Number.isFinite(seg.x1) || !Number.isFinite(seg.y1) || !Number.isFinite(seg.x2) || !Number.isFinite(seg.y2)) {
            continue;
        }
        if (Math.hypot(seg.x2 - seg.x1, seg.y2 - seg.y1) <= 1e-4) continue;
        const w = Math.max(0.05, Number.isFinite(seg.width) ? seg.width : 0.2);
        const key = `${seg.layer}::${Math.round(w * 200)}`;
        let g = groups.get(key);
        if (!g) {
            g = { layer: seg.layer, widthMm: w, segs: [] };
            groups.set(key, g);
        }
        g.segs.push(seg);
    }

    const result: CopperTracePolyline[] = [];
    for (const g of groups.values()) {
        const segs = g.segs;
        const adj = new Map<string, number[]>();
        const segStartKeys: string[] = new Array(segs.length);
        const segEndKeys: string[] = new Array(segs.length);
        for (let i = 0; i < segs.length; i++) {
            const s = segs[i]!;
            const sk = ptSnapKey(s.x1, s.y1);
            const ek = ptSnapKey(s.x2, s.y2);
            segStartKeys[i] = sk;
            segEndKeys[i] = ek;
            let a1 = adj.get(sk);
            if (!a1) {
                a1 = [];
                adj.set(sk, a1);
            }
            a1.push(i);
            let a2 = adj.get(ek);
            if (!a2) {
                a2 = [];
                adj.set(ek, a2);
            }
            a2.push(i);
        }

        const used = new Uint8Array(segs.length);
        const walkChain = (startSegIdx: number, startFromStartKey: boolean) => {
            used[startSegIdx] = 1;
            const s0 = segs[startSegIdx]!;
            const pts: Array<{ x: number; y: number }> = startFromStartKey
                ? [{ x: s0.x1, y: s0.y1 }, { x: s0.x2, y: s0.y2 }]
                : [{ x: s0.x2, y: s0.y2 }, { x: s0.x1, y: s0.y1 }];
            const originKey = startFromStartKey ? segStartKeys[startSegIdx]! : segEndKeys[startSegIdx]!;
            let curKey = startFromStartKey ? segEndKeys[startSegIdx]! : segStartKeys[startSegIdx]!;
            let closed = false;

            let guard = 0;
            while (guard++ < segs.length + 2) {
                if (curKey === originKey && pts.length >= 4) {
                    closed = true;
                    break;
                }
                const incident = adj.get(curKey);
                if (!incident || incident.length === 0) break;
                const unused = incident.filter((idx) => !used[idx]);
                if (unused.length === 0) break;

                // At T-junctions/crossings (incident.length >= 3), only continue straight through
                // if there is a nearly-collinear continuation; otherwise break cleanly so branches
                // form coherent trunks without jagged detours.
                const pPrev = pts[pts.length - 2]!;
                const pCur = pts[pts.length - 1]!;
                const inDx = pCur.x - pPrev.x;
                const inDy = pCur.y - pPrev.y;
                const inLen = Math.hypot(inDx, inDy) || 1;
                const inUx = inDx / inLen;
                const inUy = inDy / inLen;

                let bestIdx = -1;
                let bestDot = -2;
                let bestNextIsEnd = true;
                for (const idx of unused) {
                    const cand = segs[idx]!;
                    const candAtStart = segStartKeys[idx] === curKey;
                    const nx = candAtStart ? cand.x2 : cand.x1;
                    const ny = candAtStart ? cand.y2 : cand.y1;
                    const outDx = nx - pCur.x;
                    const outDy = ny - pCur.y;
                    const outLen = Math.hypot(outDx, outDy) || 1;
                    const dot = (inUx * outDx + inUy * outDy) / outLen;
                    if (dot > bestDot) {
                        bestDot = dot;
                        bestIdx = idx;
                        bestNextIsEnd = candAtStart;
                    }
                }
                if (bestIdx === -1) break;
                if (incident.length >= 3 && bestDot < 0.5) break;

                used[bestIdx] = 1;
                const chosen = segs[bestIdx]!;
                const nextPt = bestNextIsEnd
                    ? { x: chosen.x2, y: chosen.y2 }
                    : { x: chosen.x1, y: chosen.y1 };
                pts.push(nextPt);
                curKey = bestNextIsEnd ? segEndKeys[bestIdx]! : segStartKeys[bestIdx]!;
            }

            const simplified = simplifyCollinearPoints(pts, closed);
            if (simplified.length >= 2) {
                result.push({
                    layer: g.layer,
                    widthMm: g.widthMm,
                    closed: closed && simplified.length >= 3,
                    pointsMm: simplified,
                });
            }
        };

        // Pass 1: start from endpoints & T-junctions (degree !== 2)
        for (const [vKey, incident] of adj) {
            if (incident.length === 2) continue;
            for (const segIdx of incident) {
                if (used[segIdx]) continue;
                walkChain(segIdx, segStartKeys[segIdx] === vKey);
            }
        }
        // Pass 2: remaining degree-2 closed loops
        for (let i = 0; i < segs.length; i++) {
            if (used[i]) continue;
            walkChain(i, true);
        }
    }
    return result;
}

function computeMiteredRibbonRails(
    pts: readonly Pt2[],
    hw: number,
    closed: boolean
): { left: Pt2[]; right: Pt2[] } {
    const left: Pt2[] = [];
    const right: Pt2[] = [];
    const n = pts.length;
    if (n < 2) return { left, right };

    const segDirs: Array<{ ux: number; uz: number; len: number }> = [];
    const segCount = closed ? n : n - 1;
    for (let i = 0; i < segCount; i++) {
        const a = pts[i]!;
        const b = pts[(i + 1) % n]!;
        const dx = b.x - a.x;
        const dz = b.z - a.z;
        const len = Math.hypot(dx, dz) || 1e-6;
        segDirs.push({ ux: dx / len, uz: dz / len, len });
    }

    const pushEndVertex = (p: Pt2, ux: number, uz: number) => {
        const nLx = uz;
        const nLz = -ux;
        left.push({ x: p.x + nLx * hw, z: p.z + nLz * hw });
        right.push({ x: p.x - nLx * hw, z: p.z - nLz * hw });
    };

    const pushCornerVertex = (
        p: Pt2,
        d0: { ux: number; uz: number; len: number },
        d1: { ux: number; uz: number; len: number }
    ) => {
        const n0x = d0.uz;
        const n0z = -d0.ux;
        const n1x = d1.uz;
        const n1z = -d1.ux;
        const dot = d0.ux * d1.ux + d0.uz * d1.uz;
        if (dot > 0.999) {
            left.push({ x: p.x + n0x * hw, z: p.z + n0z * hw });
            right.push({ x: p.x - n0x * hw, z: p.z - n0z * hw });
            return;
        }
        const mx = n0x + n1x;
        const mz = n0z + n1z;
        const mLen = Math.hypot(mx, mz);
        const adjMin = Math.min(d0.len, d1.len);
        const maxInnerMiter = Math.min(hw * 1.85, adjMin * 0.9 + hw * 0.45);
        const cross = d0.ux * d1.uz - d0.uz * d1.ux;

        if (mLen < 1e-4) {
            // 180-degree reversal: clean bevel cap
            left.push({ x: p.x + n0x * hw, z: p.z + n0z * hw });
            right.push({ x: p.x - n0x * hw, z: p.z - n0z * hw });
            left.push({ x: p.x + n1x * hw, z: p.z + n1z * hw });
            right.push({ x: p.x - n1x * hw, z: p.z - n1z * hw });
            return;
        }

        const bx = mx / mLen;
        const bz = mz / mLen;
        const denom = Math.max(bx * n0x + bz * n0z, 0.12);
        const miterLen = hw / denom;

        if (miterLen <= hw * 1.85) {
            const innerClamped = Math.min(miterLen, maxInnerMiter);
            const lLen = cross > 0 ? miterLen : innerClamped;
            const rLen = cross < 0 ? miterLen : innerClamped;
            left.push({ x: p.x + bx * lLen, z: p.z + bz * lLen });
            right.push({ x: p.x - bx * rLen, z: p.z - bz * rLen });
            return;
        }

        // Sharp acute corner: crisp bevel on outer side, clamped vertex on inner side
        const innerClamped = Math.min(miterLen, maxInnerMiter);
        if (cross >= 0) {
            // Turning right: left is outer, right is inner
            const innerPt = { x: p.x - bx * innerClamped, z: p.z - bz * innerClamped };
            left.push({ x: p.x + n0x * hw, z: p.z + n0z * hw });
            right.push(innerPt);
            left.push({ x: p.x + n1x * hw, z: p.z + n1z * hw });
            right.push(innerPt);
        } else {
            // Turning left: right is outer, left is inner
            const innerPt = { x: p.x + bx * innerClamped, z: p.z + bz * innerClamped };
            left.push(innerPt);
            right.push({ x: p.x - n0x * hw, z: p.z - n0z * hw });
            left.push(innerPt);
            right.push({ x: p.x - n1x * hw, z: p.z - n1z * hw });
        }
    };

    if (closed) {
        for (let i = 0; i < n; i++) {
            const d0 = segDirs[(i - 1 + n) % n]!;
            const d1 = segDirs[i]!;
            pushCornerVertex(pts[i]!, d0, d1);
        }
        if (left.length > 0) {
            left.push(left[0]!);
            right.push(right[0]!);
        }
    } else {
        pushEndVertex(pts[0]!, segDirs[0]!.ux, segDirs[0]!.uz);
        for (let i = 1; i < n - 1; i++) {
            pushCornerVertex(pts[i]!, segDirs[i - 1]!, segDirs[i]!);
        }
        const lastDir = segDirs[segDirs.length - 1]!;
        pushEndVertex(pts[n - 1]!, lastDir.ux, lastDir.uz);
    }

    return { left, right };
}

function pushCheckedTri(
    pos: number[],
    norm: number[],
    ax: number,
    ay: number,
    az: number,
    bx: number,
    by: number,
    bz: number,
    cx: number,
    cy: number,
    cz: number,
    nx: number,
    ny: number,
    nz: number
): void {
    const ux = bx - ax;
    const uy = by - ay;
    const uz = bz - az;
    const vx = cx - ax;
    const vy = cy - ay;
    const vz = cz - az;
    const crX = uy * vz - uz * vy;
    const crY = uz * vx - ux * vz;
    const crZ = ux * vy - uy * vx;
    const areaSq = crX * crX + crY * crY + crZ * crZ;
    if (areaSq < 1e-22) return;
    if (crX * nx + crY * ny + crZ * nz >= 0) {
        pos.push(ax, ay, az, bx, by, bz, cx, cy, cz);
    } else {
        pos.push(ax, ay, az, cx, cy, cz, bx, by, bz);
    }
    norm.push(nx, ny, nz, nx, ny, nz, nx, ny, nz);
}

function pushCheckedQuad(
    pos: number[],
    norm: number[],
    p0x: number,
    p0y: number,
    p0z: number,
    p1x: number,
    p1y: number,
    p1z: number,
    p2x: number,
    p2y: number,
    p2z: number,
    p3x: number,
    p3y: number,
    p3z: number,
    nx: number,
    ny: number,
    nz: number
): void {
    pushCheckedTri(pos, norm, p0x, p0y, p0z, p1x, p1y, p1z, p2x, p2y, p2z, nx, ny, nz);
    pushCheckedTri(pos, norm, p0x, p0y, p0z, p2x, p2y, p2z, p3x, p3y, p3z, nx, ny, nz);
}

/**
 * Builds ONE single continuous, non-overlapping 3D extruded prism `BufferGeometry`
 * across all mitered polyline chains for a layer. Zero rounded end-cap bulges, zero z-fighting.
 */
export function buildContinuousTraceRibbonPrismGeometry(params: {
    polylines: readonly CopperTracePolyline[];
    boardToWorld: PcbBoardToWorldTransform;
    yCenter: number;
    height: number;
    widthScaleFactor?: number;
    minWidthMm?: number;
}): THREE.BufferGeometry | null {
    const {
        polylines,
        boardToWorld,
        yCenter,
        height,
        widthScaleFactor = 1.0,
        minWidthMm = 0.12,
    } = params;
    const absScale = Math.max(Math.abs(boardToWorld.scaleX), Math.abs(boardToWorld.scaleZ), 1e-4);
    const yBot = yCenter - height * 0.5;
    const yTop = yCenter + height * 0.5;
    const pos: number[] = [];
    const norm: number[] = [];

    for (const poly of polylines) {
        if (poly.pointsMm.length < 2) continue;
        const ptsWorld: Pt2[] = poly.pointsMm.map((p) => {
            const w = boardMmToWorld(p.x, p.y, boardToWorld);
            return { x: w.worldX, z: w.worldZ };
        });
        const hw = Math.max(poly.widthMm * widthScaleFactor, minWidthMm) * 0.5 * absScale;
        const { left, right } = computeMiteredRibbonRails(ptsWorld, hw, poly.closed);
        if (left.length < 2) continue;

        for (let i = 0; i < left.length - 1; i++) {
            const l0 = left[i]!;
            const l1 = left[i + 1]!;
            const r0 = right[i]!;
            const r1 = right[i + 1]!;

            // Top & bottom faces
            pushCheckedQuad(
                pos,
                norm,
                l0.x, yTop, l0.z,
                r0.x, yTop, r0.z,
                r1.x, yTop, r1.z,
                l1.x, yTop, l1.z,
                0, 1, 0
            );
            pushCheckedQuad(
                pos,
                norm,
                l0.x, yBot, l0.z,
                l1.x, yBot, l1.z,
                r1.x, yBot, r1.z,
                r0.x, yBot, r0.z,
                0, -1, 0
            );

            // Left outer side wall
            const ldx = l1.x - l0.x;
            const ldz = l1.z - l0.z;
            const lLen = Math.hypot(ldx, ldz);
            if (lLen > 1e-8) {
                const lnx = ldz / lLen;
                const lnz = -ldx / lLen;
                pushCheckedQuad(
                    pos,
                    norm,
                    l0.x, yTop, l0.z,
                    l1.x, yTop, l1.z,
                    l1.x, yBot, l1.z,
                    l0.x, yBot, l0.z,
                    lnx, 0, lnz
                );
            }

            // Right outer side wall
            const rdx = r1.x - r0.x;
            const rdz = r1.z - r0.z;
            const rLen = Math.hypot(rdx, rdz);
            if (rLen > 1e-8) {
                const rnx = -rdz / rLen;
                const rnz = rdx / rLen;
                pushCheckedQuad(
                    pos,
                    norm,
                    r0.x, yTop, r0.z,
                    r0.x, yBot, r0.z,
                    r1.x, yBot, r1.z,
                    r1.x, yTop, r1.z,
                    rnx, 0, rnz
                );
            }
        }

        if (!poly.closed) {
            const sL = left[0]!;
            const sR = right[0]!;
            const sdx = sR.x - sL.x;
            const sdz = sR.z - sL.z;
            const sLen = Math.hypot(sdx, sdz);
            if (sLen > 1e-8) {
                const snx = -sdz / sLen;
                const snz = sdx / sLen;
                pushCheckedQuad(
                    pos,
                    norm,
                    sL.x, yTop, sL.z,
                    sL.x, yBot, sL.z,
                    sR.x, yBot, sR.z,
                    sR.x, yTop, sR.z,
                    snx, 0, snz
                );
            }

            const eL = left[left.length - 1]!;
            const eR = right[right.length - 1]!;
            const edx = eR.x - eL.x;
            const edz = eR.z - eL.z;
            const eLen = Math.hypot(edx, edz);
            if (eLen > 1e-8) {
                const enx = edz / eLen;
                const enz = -edx / eLen;
                pushCheckedQuad(
                    pos,
                    norm,
                    eL.x, yTop, eL.z,
                    eR.x, yTop, eR.z,
                    eR.x, yBot, eR.z,
                    eL.x, yBot, eL.z,
                    enx, 0, enz
                );
            }
        }
    }

    if (pos.length === 0) return null;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(norm, 3));
    geo.computeBoundingBox();
    geo.computeBoundingSphere();
    return geo;
}

/**
 * Builds ONE flat continuous mitered trace surface `BufferGeometry` at `surfaceY`.
 */
export function buildContinuousFlatTraceGeometry(params: {
    polylines: readonly CopperTracePolyline[];
    boardToWorld: PcbBoardToWorldTransform;
    surfaceY: number;
    minWidthMm?: number;
}): THREE.BufferGeometry | null {
    const { polylines, boardToWorld, surfaceY, minWidthMm = 0.12 } = params;
    const safeY = Number.isFinite(surfaceY) ? surfaceY : 0;
    const absScale = Math.max(Math.abs(boardToWorld.scaleX) || 0, Math.abs(boardToWorld.scaleZ) || 0, 1e-4);
    const pos: number[] = [];
    const norm: number[] = [];

    for (const poly of polylines) {
        if (poly.pointsMm.length < 2) continue;
        const ptsWorld: Pt2[] = poly.pointsMm.map((p) => {
            const w = boardMmToWorld(p.x, p.y, boardToWorld);
            return { x: w.worldX, z: w.worldZ };
        });
        const hw = Math.max(minWidthMm, poly.widthMm) * 0.5 * absScale;
        const { left, right } = computeMiteredRibbonRails(ptsWorld, hw, poly.closed);
        if (left.length < 2) continue;

        for (let i = 0; i < left.length - 1; i++) {
            const l0 = left[i]!;
            const l1 = left[i + 1]!;
            const r0 = right[i]!;
            const r1 = right[i + 1]!;
            pushCheckedQuad(
                pos,
                norm,
                l0.x, safeY, l0.z,
                r0.x, safeY, r0.z,
                r1.x, safeY, r1.z,
                l1.x, safeY, l1.z,
                0, 1, 0
            );
        }
    }

    if (pos.length === 0) return null;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(norm, 3));
    geo.computeBoundingBox();
    geo.computeBoundingSphere();
    return geo;
}

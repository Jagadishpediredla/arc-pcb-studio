import type { EcadNetlistData, PcbFootprintMeta } from '../../stores/ecad/ecadTypes';
import {
    getFootprintWorldBox,
    type Pcb3dFootprintMove,
    type Pcb3dSmartGuide,
} from './pcb3dPlacementEngine';

export type RatsnestTier = 'signal' | 'power' | 'gnd';

export interface RatsnestEdge {
    netName: string;
    tier: RatsnestTier;
    fromRef: string;
    fromPin: string;
    fromXMm: number;
    fromYMm: number;
    toRef: string;
    toPin: string;
    toXMm: number;
    toYMm: number;
    lengthMm: number;
}

export interface RatsnestSummary {
    edges: RatsnestEdge[];
    totalLengthMm: number;
    signalLengthMm: number;
    powerLengthMm: number;
}

export interface EqualGapGuide {
    axis: 'x' | 'y';
    coordMm: number;
    segAFromMm: number;
    segAToMm: number;
    segBFromMm: number;
    segBToMm: number;
    gapMm: number;
}

const GND_NET_RE = /^(gnd|agnd|dgnd|pgnd|vss|gndd|gnda|0v|earth|chassis|shield)$/i;
const POWER_NET_RE = /^(\+?\d+(\.\d+)?v.*|vcc|vdd|vbus|vbat|vin|vsys|vreg|vref|avdd|dvdd|3v3|5v|12v|24v|1v8|2v5|vcc_.*)$/i;

export function classifyNetTier(netName: string): RatsnestTier {
    const clean = (netName || '').trim().replace(/^\/+/, '');
    if (!clean) return 'signal';
    if (GND_NET_RE.test(clean) || /(^|_)gnd($|_)/i.test(clean)) return 'gnd';
    if (POWER_NET_RE.test(clean) || /^(\+|vcc|vdd|vbus|vbat)/i.test(clean)) return 'power';
    return 'signal';
}

/**
 * Computes exact live board-space (mm) pad position for `(fp, pinNum)` accounting for
 * any in-flight interactive move (`overridePose`) relative to the footprint's stored `(fp.x, fp.y, fp.rotation, fp.side)`.
 */
export function resolveLivePadBoardMm(
    fp: PcbFootprintMeta,
    pinNum: string,
    overridePose?: Pcb3dFootprintMove | null
): { x: number; y: number } {
    const targetX = overridePose ? overridePose.x : fp.x;
    const targetY = overridePose ? overridePose.y : fp.y;
    const targetRot = overridePose ? overridePose.rotation : (fp.rotation || 0);
    const baseSide = fp.side === 'bottom' ? 'bottom' : 'top';
    const targetSide = overridePose?.side ?? baseSide;

    const cleanPin = (pinNum || '').trim().toUpperCase();
    const pad = (fp.pads || []).find((p) => p.number.trim().toUpperCase() === cleanPin);
    if (!pad) {
        const box = getFootprintWorldBox(fp, targetX, targetY, targetRot, 'body');
        return { x: box.cx, y: box.cy };
    }

    // Pad coordinates in `PcbFootprintMeta` are board-absolute at `(fp.x, fp.y, fp.rotation, fp.side)`.
    // Recover footprint-local coordinates first, then re-apply live `(targetX, targetY, targetRot, targetSide)`.
    const baseRad = ((fp.rotation || 0) * Math.PI) / 180;
    const invCos = Math.cos(baseRad);
    const invSin = Math.sin(baseRad);
    const relX = pad.x - fp.x;
    const relY = pad.y - fp.y;
    const localX = relX * invCos - relY * invSin;
    let localY = relX * invSin + relY * invCos;

    if (targetSide !== baseSide) {
        // KiCad `fp.Flip(pos, False)` mirrors local Y across the horizontal flip axis
        localY = -localY;
    }

    const fwdRad = (-targetRot * Math.PI) / 180;
    const fwdCos = Math.cos(fwdRad);
    const fwdSin = Math.sin(fwdRad);
    return {
        x: targetX + localX * fwdCos - localY * fwdSin,
        y: targetY + localX * fwdSin + localY * fwdCos,
    };
}

interface PadNodePt {
    ref: string;
    pin: string;
    x: number;
    y: number;
    isActive: boolean;
}

/**
 * Computes true Pad-to-Pad Prim's Minimum Spanning Tree (MST) 3D ratsnest airwires
 * for nets touching any active/selected footprint, separated into signal / power / GND tiers
 * along with exact live total wirelength in millimeters.
 */
export function computePadLevelRatsnest(params: {
    footprints: readonly PcbFootprintMeta[];
    netlist: EcadNetlistData | null;
    activeRefs: readonly string[];
    overridePoses?: ReadonlyMap<string, Pcb3dFootprintMove>;
    maxPinsPerNet?: number;
}): RatsnestSummary {
    const { footprints, netlist, activeRefs, overridePoses, maxPinsPerNet = 48 } = params;
    const empty: RatsnestSummary = { edges: [], totalLengthMm: 0, signalLengthMm: 0, powerLengthMm: 0 };
    if (!netlist?.nets || activeRefs.length === 0 || footprints.length === 0) return empty;

    const activeSet = new Set(activeRefs.map((r) => r.trim().toUpperCase()));
    const fpMap = new Map<string, PcbFootprintMeta>();
    for (const fp of footprints) {
        fpMap.set(fp.reference.trim().toUpperCase(), fp);
    }

    const edges: RatsnestEdge[] = [];
    let totalLengthMm = 0;
    let signalLengthMm = 0;
    let powerLengthMm = 0;

    for (const net of netlist.nets) {
        if (!net.nodes || net.nodes.length < 2) continue;
        const tier = classifyNetTier(net.name);

        const nodes: PadNodePt[] = [];
        let touchesActive = false;
        for (const n of net.nodes) {
            const ref = n.ref_des.trim().toUpperCase();
            const fp = fpMap.get(ref);
            if (!fp) continue;
            const isActive = activeSet.has(ref);
            if (isActive) touchesActive = true;
            const pt = resolveLivePadBoardMm(fp, n.pin, overridePoses?.get(ref));
            nodes.push({ ref, pin: n.pin, x: pt.x, y: pt.y, isActive });
        }

        if (!touchesActive || nodes.length < 2) continue;

        // High-fanout GND/power nets (> maxPinsPerNet): connect each active pad to its nearest other-component pad
        if (tier === 'gnd' || nodes.length > maxPinsPerNet) {
            for (const a of nodes) {
                if (!a.isActive) continue;
                let best: PadNodePt | null = null;
                let bestD2 = Infinity;
                for (const b of nodes) {
                    if (b.ref === a.ref) continue;
                    const dx = a.x - b.x;
                    const dy = a.y - b.y;
                    const d2 = dx * dx + dy * dy;
                    if (d2 < bestD2) {
                        bestD2 = d2;
                        best = b;
                    }
                }
                if (best) {
                    const len = Math.sqrt(bestD2);
                    edges.push({
                        netName: net.name,
                        tier,
                        fromRef: a.ref,
                        fromPin: a.pin,
                        fromXMm: a.x,
                        fromYMm: a.y,
                        toRef: best.ref,
                        toPin: best.pin,
                        toXMm: best.x,
                        toYMm: best.y,
                        lengthMm: len,
                    });
                    if (tier !== 'gnd') {
                        totalLengthMm += len;
                        if (tier === 'power') powerLengthMm += len;
                        else signalLengthMm += len;
                    }
                }
            }
            continue;
        }

        // Prim's MST over all pads of this net, then keep MST edges incident to active components
        const nCount = nodes.length;
        const inTree = new Uint8Array(nCount);
        const minDist2 = new Float64Array(nCount).fill(Infinity);
        const parent = new Int32Array(nCount).fill(-1);
        minDist2[0] = 0;

        for (let iter = 0; iter < nCount; iter++) {
            let u = -1;
            let best = Infinity;
            for (let i = 0; i < nCount; i++) {
                if (!inTree[i] && minDist2[i]! < best) {
                    best = minDist2[i]!;
                    u = i;
                }
            }
            if (u === -1) break;
            inTree[u] = 1;

            const pu = parent[u]!;
            if (pu !== -1) {
                const a = nodes[pu]!;
                const b = nodes[u]!;
                if (a.ref !== b.ref && (a.isActive || b.isActive)) {
                    const len = Math.hypot(a.x - b.x, a.y - b.y);
                    edges.push({
                        netName: net.name,
                        tier,
                        fromRef: a.ref,
                        fromPin: a.pin,
                        fromXMm: a.x,
                        fromYMm: a.y,
                        toRef: b.ref,
                        toPin: b.pin,
                        toXMm: b.x,
                        toYMm: b.y,
                        lengthMm: len,
                    });
                    totalLengthMm += len;
                    if (tier === 'power') powerLengthMm += len;
                    else signalLengthMm += len;
                }
            }

            const nu = nodes[u]!;
            for (let v = 0; v < nCount; v++) {
                if (inTree[v]) continue;
                const nv = nodes[v]!;
                const dx = nu.x - nv.x;
                const dy = nu.y - nv.y;
                const d2 = dx * dx + dy * dy;
                if (d2 < minDist2[v]!) {
                    minDist2[v] = d2;
                    parent[v] = u;
                }
            }
        }
    }

    return {
        edges,
        totalLengthMm: Math.round(totalLengthMm * 10) / 10,
        signalLengthMm: Math.round(signalLengthMm * 10) / 10,
        powerLengthMm: Math.round(powerLengthMm * 10) / 10,
    };
}

/**
 * Figma-style Equal-Gap Spacing detector: when a dragged footprint sits between two
 * co-aligned neighbors (or beside a pair of evenly spaced neighbors) with matching body gaps,
 * returns visual spacing indicator bars and optional snap offset.
 */
export function computeEqualGapSpacingGuides(params: {
    movingFp: PcbFootprintMeta;
    proposedX: number;
    proposedY: number;
    proposedRot: number;
    otherFootprints: readonly PcbFootprintMeta[];
    toleranceMm?: number;
}): { guides: EqualGapGuide[]; snapDx: number; snapDy: number; smartGuides: Pcb3dSmartGuide[] } {
    const { movingFp, proposedX, proposedY, proposedRot, otherFootprints, toleranceMm = 0.22 } = params;
    const movingSide = movingFp.side === 'bottom' ? 'bottom' : 'top';
    const mBox = getFootprintWorldBox(movingFp, proposedX, proposedY, proposedRot, 'body');
    const guides: EqualGapGuide[] = [];
    const smartGuides: Pcb3dSmartGuide[] = [];
    let snapDx = 0;
    let snapDy = 0;

    // Horizontal (X-axis) equal gap: find closest left & right neighbors overlapping in Y
    let leftNeighbor: { maxX: number; cy: number } | null = null;
    let rightNeighbor: { minX: number; cy: number } | null = null;
    let topNeighbor: { maxY: number; cx: number } | null = null;
    let bottomNeighbor: { minY: number; cx: number } | null = null;

    for (const o of otherFootprints) {
        if ((o.side === 'bottom' ? 'bottom' : 'top') !== movingSide) continue;
        const ob = getFootprintWorldBox(o, o.x, o.y, o.rotation || 0, 'body');

        const yOverlap = Math.min(mBox.maxY, ob.maxY) - Math.max(mBox.minY, ob.minY);
        if (yOverlap > -Math.min(mBox.halfH, ob.halfH) * 0.5) {
            if (ob.maxX <= mBox.minX + 0.05) {
                if (!leftNeighbor || ob.maxX > leftNeighbor.maxX) {
                    leftNeighbor = { maxX: ob.maxX, cy: ob.cy };
                }
            } else if (ob.minX >= mBox.maxX - 0.05) {
                if (!rightNeighbor || ob.minX < rightNeighbor.minX) {
                    rightNeighbor = { minX: ob.minX, cy: ob.cy };
                }
            }
        }

        const xOverlap = Math.min(mBox.maxX, ob.maxX) - Math.max(mBox.minX, ob.minX);
        if (xOverlap > -Math.min(mBox.halfW, ob.halfW) * 0.5) {
            if (ob.maxY <= mBox.minY + 0.05) {
                if (!topNeighbor || ob.maxY > topNeighbor.maxY) {
                    topNeighbor = { maxY: ob.maxY, cx: ob.cx };
                }
            } else if (ob.minY >= mBox.maxY - 0.05) {
                if (!bottomNeighbor || ob.minY < bottomNeighbor.minY) {
                    bottomNeighbor = { minY: ob.minY, cx: ob.cx };
                }
            }
        }
    }

    if (leftNeighbor && rightNeighbor) {
        const gapL = mBox.minX - leftNeighbor.maxX;
        const gapR = rightNeighbor.minX - mBox.maxX;
        if (gapL >= 0.1 && gapR >= 0.1 && Math.abs(gapL - gapR) <= toleranceMm) {
            const avgGap = (gapL + gapR) * 0.5;
            snapDx = (gapR - gapL) * 0.5;
            const shiftedMinX = mBox.minX + snapDx;
            const shiftedMaxX = mBox.maxX + snapDx;
            guides.push({
                axis: 'x',
                coordMm: mBox.cy,
                segAFromMm: leftNeighbor.maxX,
                segAToMm: shiftedMinX,
                segBFromMm: shiftedMaxX,
                segBToMm: rightNeighbor.minX,
                gapMm: Math.round(avgGap * 100) / 100,
            });
            smartGuides.push({
                axis: 'y',
                coordMm: mBox.cy,
                fromMm: leftNeighbor.maxX,
                toMm: rightNeighbor.minX,
                label: `=${avgGap.toFixed(2)}mm`,
            });
        }
    }

    if (topNeighbor && bottomNeighbor) {
        const gapT = mBox.minY - topNeighbor.maxY;
        const gapB = bottomNeighbor.minY - mBox.maxY;
        if (gapT >= 0.1 && gapB >= 0.1 && Math.abs(gapT - gapB) <= toleranceMm) {
            const avgGap = (gapT + gapB) * 0.5;
            snapDy = (gapB - gapT) * 0.5;
            const shiftedMinY = mBox.minY + snapDy;
            const shiftedMaxY = mBox.maxY + snapDy;
            guides.push({
                axis: 'y',
                coordMm: mBox.cx,
                segAFromMm: topNeighbor.maxY,
                segAToMm: shiftedMinY,
                segBFromMm: shiftedMaxY,
                segBToMm: bottomNeighbor.minY,
                gapMm: Math.round(avgGap * 100) / 100,
            });
            smartGuides.push({
                axis: 'x',
                coordMm: mBox.cx,
                fromMm: topNeighbor.maxY,
                toMm: bottomNeighbor.minY,
                label: `=${avgGap.toFixed(2)}mm`,
            });
        }
    }

    return { guides, snapDx, snapDy, smartGuides };
}

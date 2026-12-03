import type { PcbFootprintMeta } from '../../stores/ecad/ecadTypes';
import type { PcbCopperSegment, PcbCopperVia } from '../../stores/ecad/pcbSexpDiff';
import { distanceToSegment, normalizeNetName } from './ecadSchTypes';
import type { Pcb3dNetCopperIndex } from './pcb3dNetCopperTrace';
import {
    type BoardBoundsRect,
    collectTeardropIndicesForPads,
    extractEdgeCutsBounds,
    type ObstacleCircle,
    type ObstacleSeg,
    routeLocalOctilinearTrace,
} from './pcb3dOctilinearPathfinder';
import type { InitialAndCurrentPose } from './pcb3dPlacementOverlays';
import { resolveLivePadBoardMm } from './pcb3dRatsnestMath';
import { findBalancedBlockRanges } from './pcb3dSexpPatcher';
export interface LocalTraceRoutePad { ref: string; pin: string; x: number; y: number; w: number; h: number; angle: number; shape: string; layer: string; isThruHole: boolean; netId: number; netName: string; }
interface IndexedSegment extends PcbCopperSegment { idx: number; startOffset?: number; endOffset?: number; }
function ptKey(x: number, y: number): string {
    return `${Math.round(x * 100)},${Math.round(y * 100)}`;
}
function fmt4(v: number): string {
    return (Math.round(v * 10000) / 10000).toFixed(4);
}
function extractFootprintPadsFromSexp(
    pcbText: string,
    netIdToName: Map<number, string>
): Map<string, LocalTraceRoutePad[]> {
    const out = new Map<string, LocalTraceRoutePad[]>();
    if (!pcbText) return out;
    const fpRanges = findBalancedBlockRanges(pcbText, '(footprint');
    for (const r of fpRanges) {
        const blk = pcbText.slice(r.start, r.end);
        const refM =
            /\(property\s+"Reference"\s+"([^"]+)"/.exec(blk) ||
            /\(fp_text\s+reference\s+"?([^"\s)]+)"?/.exec(blk);
        const ref = refM?.[1]?.trim().toUpperCase();
        if (!ref) continue;
        const topHeader = blk.slice(0, Math.min(blk.length, 480));
        const atM = /\(at\s+([-\d.]+)\s+([-\d.]+)(?:\s+([-\d.]+))?\)/.exec(topHeader);
        const fx = atM ? Number.parseFloat(atM[1]!) : 0;
        const fy = atM ? Number.parseFloat(atM[2]!) : 0;
        const frot = atM?.[3] ? Number.parseFloat(atM[3]!) : 0;
        const isBottom = /\(layer\s+"B\.Cu"\)/.test(topHeader);
        const fpLayer = isBottom ? 'B.Cu' : 'F.Cu';
        const rad = (-frot * Math.PI) / 180;
        const cos = Math.cos(rad);
        const sin = Math.sin(rad);
        const pads: LocalTraceRoutePad[] = [];
        const padRanges = findBalancedBlockRanges(blk, '(pad');
        for (const pr of padRanges) {
            const pblk = blk.slice(pr.start, pr.end);
            const headM = /^\(pad\s+"?([^"\s)]+)"?\s+([^\s)]+)(?:\s+([^\s)]+))?/.exec(pblk);
            if (!headM) continue;
            const pin = (headM[1] || '').trim().toUpperCase();
            const kind = (headM[2] || '').trim().toLowerCase();
            const shape = (headM[3] || 'roundrect').trim().toLowerCase();
            const pAtM = /\(at\s+([-\d.]+)\s+([-\d.]+)(?:\s+([-\d.]+))?\)/.exec(pblk);
            const szM = /\(size\s+([-\d.]+)\s+([-\d.]+)\)/.exec(pblk);
            const netM = /\(net\s+(\d+)(?:\s+"([^"]*)")?\)/.exec(pblk);
            const lx = pAtM ? Number.parseFloat(pAtM[1]!) : 0;
            const ly = pAtM ? Number.parseFloat(pAtM[2]!) : 0;
            const angle = pAtM?.[3] ? Number.parseFloat(pAtM[3]!) : -frot;
            const w = szM ? Number.parseFloat(szM[1]!) : 0.6;
            const h = szM ? Number.parseFloat(szM[2]!) : 0.6;
            const netId = netM ? Number.parseInt(netM[1]!, 10) : 0;
            const rawNet = netM?.[2] || netIdToName.get(netId) || '';
            const netName = normalizeNetName(rawNet);
            const isThruHole = kind === 'thru_hole' || /\(layers\s+"\*\.Cu"/.test(pblk);
            const layer = /\(layers\s+"B\.Cu"/.test(pblk) ? 'B.Cu' : fpLayer;
            const wx = fx + lx * cos - ly * sin;
            const wy = fy + lx * sin + ly * cos;
            pads.push({ ref, pin, x: wx, y: wy, w, h, angle, shape, layer, isThruHole, netId, netName });
        }
        out.set(ref, pads);
    }
    return out;
}
function computeLocalRoutingPlan(params: {
    segments: readonly IndexedSegment[];
    vias: readonly (PcbCopperVia & { idx?: number; startOffset?: number; endOffset?: number })[];
    beforePads: readonly LocalTraceRoutePad[];
    afterPads: readonly LocalTraceRoutePad[];
    movedRefs: ReadonlySet<string>;
    boardBounds?: BoardBoundsRect | null;
}): {
    peeledIndices: Set<number>;
    peeledViaIndices: Set<number>;
    peeledSegments: PcbCopperSegment[];
    peeledVias: PcbCopperVia[];
    routedSegments: PcbCopperSegment[];
} {
    const { segments, vias, beforePads, afterPads, movedRefs, boardBounds } = params;
    const allTdIndices = collectTeardropIndicesForPads(segments, vias, beforePads);
    const peeledIndices = new Set<number>();
    const peeledViaIndices = new Set<number>();
    const peeledSegments: PcbCopperSegment[] = [];
    const peeledVias: PcbCopperVia[] = [];
    const routedSegments: PcbCopperSegment[] = [];
    if (movedRefs.size === 0 || segments.length === 0) {
        return { peeledIndices, peeledViaIndices, peeledSegments, peeledVias, routedSegments };
    }
    const beforePadMap = new Map<string, LocalTraceRoutePad>();
    for (const p of beforePads) beforePadMap.set(`${p.ref}::${p.pin}`, p);
    const routeTasks: Array<{ anchor: { x: number; y: number }; target: { x: number; y: number }; layer: string; netId: number; netName: string; width: number }> = [];
    for (const pad of afterPads) {
        if (!movedRefs.has(pad.ref)) continue;
        if (pad.netId <= 0 || !pad.netName || pad.netName.toUpperCase().startsWith('UNCONNECTED-')) continue;
        const oldPad = beforePadMap.get(`${pad.ref}::${pad.pin}`) || pad;
        const searchLayer = oldPad.layer || pad.layer;
        const targetLayer = pad.layer;
        for (const s of segments) {
            if (!allTdIndices.has(s.idx) || peeledIndices.has(s.idx)) continue;
            if (s.net !== pad.netId || s.layer !== searchLayer) continue;
            const tol = Math.max(0.38, Math.max(oldPad.w, oldPad.h) * 0.62);
            if (Math.hypot(s.x1 - oldPad.x, s.y1 - oldPad.y) <= tol || Math.hypot(s.x2 - oldPad.x, s.y2 - oldPad.y) <= tol) {
                peeledIndices.add(s.idx);
                peeledSegments.push(s);
            }
        }
        // Include all copper layers for this net so inline fanout/bridge vias are peeled back to the true stationary origin
        const netSegs = segments.filter((s) => s.net === pad.netId && !peeledIndices.has(s.idx) && !allTdIndices.has(s.idx));
        if (netSegs.length === 0) continue;
        const adj = new Map<string, { x: number; y: number; edges: Array<{ seg: IndexedSegment; otherKey: string; ox: number; oy: number }> }>();
        const addEndpoint = (x: number, y: number) => {
            const k = ptKey(x, y);
            let node = adj.get(k);
            if (!node) {
                node = { x, y, edges: [] };
                adj.set(k, node);
            }
            return { k, node };
        };
        for (const s of netSegs) {
            const a = addEndpoint(s.x1, s.y1);
            const b = addEndpoint(s.x2, s.y2);
            a.node.edges.push({ seg: s, otherKey: b.k, ox: s.x2, oy: s.y2 });
            b.node.edges.push({ seg: s, otherKey: a.k, ox: s.x1, oy: s.y1 });
        }
        const netVias = vias.map((v, i) => ({ ...v, vIdx: v.idx ?? i })).filter((v) => v.net === pad.netId && !peeledViaIndices.has(v.vIdx));
        const stationaryNetPads = afterPads.filter(
            (p) => p.netId === pad.netId && !movedRefs.has(p.ref) && !(p.ref === pad.ref && p.pin === pad.pin)
        );
        const findViaAt = (x: number, y: number) => {
            for (const v of netVias) {
                if (!peeledViaIndices.has(v.vIdx) && Math.hypot(v.x - x, v.y - y) <= Math.max(0.32, v.size * 0.55)) return v;
            }
            return null;
        };
        const findStationaryPadAt = (x: number, y: number) => {
            for (const op of stationaryNetPads) {
                const tol = Math.max(0.32, Math.max(op.w, op.h) * 0.58);
                if (Math.hypot(op.x - x, op.y - y) <= tol) return op;
            }
            return null;
        };
        const padTouchTol = Math.max(0.38, Math.max(oldPad.w, oldPad.h) * 0.62);
        const padMoved = Math.hypot(pad.x - oldPad.x, pad.y - oldPad.y) > 0.004 || oldPad.layer !== pad.layer;
        const alreadyConnectedAtNew = !padMoved && Array.from(adj.values()).some((node) => Math.hypot(node.x - pad.x, node.y - pad.y) <= padTouchTol);
        if (alreadyConnectedAtNew) continue;
        const startKeys: string[] = [];
        if (padMoved) {
            for (const [k, node] of adj.entries()) {
                if (Math.hypot(node.x - oldPad.x, node.y - oldPad.y) <= padTouchTol) startKeys.push(k);
            }
        }
        if (startKeys.length === 0) {
            let bestLeafKey: string | null = null;
            let bestLeafDist = Infinity;
            for (const [k, node] of adj.entries()) {
                if (node.edges.length !== 1) continue;
                if (findViaAt(node.x, node.y) || findStationaryPadAt(node.x, node.y)) continue;
                const d = Math.min(Math.hypot(node.x - oldPad.x, node.y - oldPad.y), Math.hypot(node.x - pad.x, node.y - pad.y));
                if (d < bestLeafDist) {
                    bestLeafDist = d;
                    bestLeafKey = k;
                }
            }
            if (bestLeafKey) startKeys.push(bestLeafKey);
        }
        for (const sk of startKeys) {
            const rootNode = adj.get(sk);
            if (!rootNode) continue;
            // Peel EVERY incident wire branch touching oldPad (including daisy-chained 2-branch pads)
            while (true) {
                const rootRem = rootNode.edges.filter((e) => !peeledIndices.has(e.seg.idx));
                if (rootRem.length === 0) break;
                let currNode: typeof rootNode | undefined = rootNode;
                let traceWidth = 0.2;
                let anchorPt: { x: number; y: number } | null = null;
                let steps = 0;
                while (currNode && steps < 64) {
                    steps++;
                    const remEdges = currNode.edges.filter((e) => !peeledIndices.has(e.seg.idx));
                    if (remEdges.length === 0) break;
                    const edge = remEdges[0]!;
                    peeledIndices.add(edge.seg.idx);
                    peeledSegments.push(edge.seg);
                    traceWidth = edge.seg.width || traceWidth;
                    const nextNode = adj.get(edge.otherKey);
                    if (!nextNode) {
                        anchorPt = { x: edge.ox, y: edge.oy };
                        break;
                    }
                    const padHit = findStationaryPadAt(nextNode.x, nextNode.y);
                    if (padHit) {
                        anchorPt = { x: padHit.x, y: padHit.y };
                        break;
                    }
                    const nextRem = nextNode.edges.filter((e) => !peeledIndices.has(e.seg.idx));
                    const viaHit = findViaAt(nextNode.x, nextNode.y);
                    if (viaHit) {
                        // If this via is an inline degree-2 fanout/bridge via on a single wire, peel it too!
                        if (nextRem.length <= 1) {
                            peeledViaIndices.add(viaHit.vIdx);
                            peeledVias.push(viaHit);
                            if (nextRem.length === 0) {
                                anchorPt = { x: nextNode.x, y: nextNode.y };
                                break;
                            }
                            currNode = nextNode;
                            continue;
                        }
                        anchorPt = { x: viaHit.x, y: viaHit.y };
                        break;
                    }
                    if (nextRem.length !== 1) {
                        anchorPt = { x: nextNode.x, y: nextNode.y };
                        break;
                    }
                    currNode = nextNode;
                }
                if (anchorPt) {
                    let chosenAnchor = anchorPt;
                    let bestDist = Math.hypot(anchorPt.x - pad.x, anchorPt.y - pad.y);
                    for (const v of netVias) {
                        if (peeledViaIndices.has(v.vIdx)) continue;
                        const dVia = Math.hypot(v.x - pad.x, v.y - pad.y);
                        if (dVia + 0.35 < bestDist) {
                            bestDist = dVia;
                            chosenAnchor = { x: v.x, y: v.y };
                        }
                    }
                    for (const op of stationaryNetPads) {
                        if (!op.isThruHole && op.layer !== targetLayer) continue;
                        const dPad = Math.hypot(op.x - pad.x, op.y - pad.y);
                        if (dPad + 0.35 < bestDist) {
                            bestDist = dPad;
                            chosenAnchor = { x: op.x, y: op.y };
                        }
                    }
                    routeTasks.push({ anchor: chosenAnchor, target: { x: pad.x, y: pad.y }, layer: targetLayer, netId: pad.netId, netName: pad.netName, width: traceWidth });
                }
            }
        }
    }
    if (routeTasks.length === 0) {
        return { peeledIndices, peeledViaIndices, peeledSegments, peeledVias, routedSegments };
    }
    const circles: ObstacleCircle[] = [];
    for (const p of afterPads) {
        circles.push({ x: p.x, y: p.y, r: Math.max(p.w, p.h) * 0.5, w: p.w, h: p.h, angle: p.angle, shape: p.shape, layer: p.isThruHole ? '*' : p.layer, netId: p.netId, ref: p.ref, pin: p.pin });
    }
    for (let vi = 0; vi < vias.length; vi++) {
        const v = vias[vi]!;
        if (peeledViaIndices.has(v.idx ?? vi)) continue;
        circles.push({ x: v.x, y: v.y, r: v.size * 0.5, layer: '*', netId: v.net });
    }
    const obsSegs: ObstacleSeg[] = segments.map((s) => ({ x1: s.x1, y1: s.y1, x2: s.x2, y2: s.y2, r: (s.width || 0.2) * 0.5, layer: s.layer, netId: s.net, segIdx: s.idx }));
    for (const pad of afterPads) {
        if (!movedRefs.has(pad.ref)) continue;
        const padR = Math.max(pad.w, pad.h) * 0.5 + 0.12;
        for (const s of segments) {
            if (peeledIndices.has(s.idx) || s.net === pad.netId) continue;
            if (!pad.isThruHole && s.layer !== pad.layer) continue;
            const d = distanceToSegment(pad.x, pad.y, s.x1, s.y1, s.x2, s.y2);
            if (d < padR + (s.width || 0.2) * 0.5) {
                peeledIndices.add(s.idx);
                peeledSegments.push(s);
                routeTasks.push({ anchor: { x: s.x1, y: s.y1 }, target: { x: s.x2, y: s.y2 }, layer: s.layer, netId: s.net, netName: s.netName, width: s.width || 0.2 });
            }
        }
    }
    const seenTaskKeys = new Set<string>();
    for (const task of routeTasks) {
        const tKey = `${task.netId}:${task.layer}:${ptKey(task.target.x, task.target.y)}:${ptKey(task.anchor.x, task.anchor.y)}`;
        if (seenTaskKeys.has(tKey)) continue;
        seenTaskKeys.add(tKey);
        const pts = routeLocalOctilinearTrace({
            start: task.anchor, end: task.target, layer: task.layer, netId: task.netId,
            width: task.width, circles, segs: obsSegs, peeledSet: peeledIndices, boardBounds,
        });
        for (let i = 0; i < pts.length - 1; i++) {
            const p1 = pts[i]!;
            const p2 = pts[i + 1]!;
            if (Math.hypot(p2.x - p1.x, p2.y - p1.y) < 1e-3) continue;
            const newSeg: PcbCopperSegment = { net: task.netId, netName: task.netName, layer: task.layer, width: task.width, x1: p1.x, y1: p1.y, x2: p2.x, y2: p2.y };
            routedSegments.push(newSeg);
            obsSegs.push({ x1: newSeg.x1, y1: newSeg.y1, x2: newSeg.x2, y2: newSeg.y2, r: newSeg.width * 0.5, layer: newSeg.layer, netId: newSeg.net, segIdx: -1 - routedSegments.length });
        }
    }
    return { peeledIndices, peeledViaIndices, peeledSegments, peeledVias, routedSegments };
}
export function reRouteMovedFootprintsInKicadPcbText(params: { rawAfterPcb: string; rawBeforePcb?: string | null; movedRefs: readonly string[]; }): { pcbText: string; peeledCount: number; routedCount: number; peeledSegments: PcbCopperSegment[]; routedSegments: PcbCopperSegment[]; } {
    const { rawAfterPcb, rawBeforePcb, movedRefs } = params;
    const movedSet = new Set(movedRefs.map((r) => r.trim().toUpperCase()).filter(Boolean));
    if (!rawAfterPcb || movedSet.size === 0) {
        return { pcbText: rawAfterPcb, peeledCount: 0, routedCount: 0, peeledSegments: [], routedSegments: [] };
    }
    const netIdToName = new Map<number, string>();
    const netRe = /\(net\s+(\d+)\s+"([^"]*)"\)/g;
    let nm: RegExpExecArray | null;
    while ((nm = netRe.exec(rawAfterPcb)) !== null) {
        const id = Number.parseInt(nm[1]!, 10);
        if (id > 0) netIdToName.set(id, normalizeNetName(nm[2]!));
    }
    const afterPadMap = extractFootprintPadsFromSexp(rawAfterPcb, netIdToName);
    const beforePadMap = rawBeforePcb ? extractFootprintPadsFromSexp(rawBeforePcb, netIdToName) : afterPadMap;
    const afterPads: LocalTraceRoutePad[] = [];
    for (const list of afterPadMap.values()) afterPads.push(...list);
    const beforePads: LocalTraceRoutePad[] = [];
    for (const list of beforePadMap.values()) beforePads.push(...list);
    const segRanges = findBalancedBlockRanges(rawAfterPcb, '(segment');
    const segments: IndexedSegment[] = [];
    for (const r of segRanges) {
        const blk = rawAfterPcb.slice(r.start, r.end);
        const sM = /\(start\s+([-\d.]+)\s+([-\d.]+)\)/.exec(blk);
        const eM = /\(end\s+([-\d.]+)\s+([-\d.]+)\)/.exec(blk);
        if (!sM || !eM) continue;
        const wM = /\(width\s+([-\d.]+)\)/.exec(blk);
        const lM = /\(layer\s+"?([^"\s)]+)"?\)/.exec(blk);
        const nM = /\(net\s+(\d+)\)/.exec(blk);
        const net = nM ? Number.parseInt(nM[1]!, 10) : 0;
        segments.push({
            idx: segments.length, startOffset: r.start, endOffset: r.end,
            x1: Number.parseFloat(sM[1]!), y1: Number.parseFloat(sM[2]!),
            x2: Number.parseFloat(eM[1]!), y2: Number.parseFloat(eM[2]!),
            width: wM ? Number.parseFloat(wM[1]!) : 0.2, layer: lM ? lM[1]! : 'F.Cu',
            net, netName: netIdToName.get(net) || (net > 0 ? `Net-${net}` : ''),
        });
    }
    const viaRanges = findBalancedBlockRanges(rawAfterPcb, '(via');
    const vias: Array<PcbCopperVia & { idx: number; startOffset: number; endOffset: number }> = [];
    for (const r of viaRanges) {
        const blk = rawAfterPcb.slice(r.start, r.end);
        const atM = /\(at\s+([-\d.]+)\s+([-\d.]+)\)/.exec(blk);
        if (!atM) continue;
        const szM = /\(size\s+([-\d.]+)\)/.exec(blk);
        const drM = /\(drill\s+([-\d.]+)\)/.exec(blk);
        const nM = /\(net\s+(\d+)\)/.exec(blk);
        const net = nM ? Number.parseInt(nM[1]!, 10) : 0;
        vias.push({
            idx: vias.length, startOffset: r.start, endOffset: r.end,
            x: Number.parseFloat(atM[1]!), y: Number.parseFloat(atM[2]!),
            size: szM ? Number.parseFloat(szM[1]!) : 0.6, drill: drM ? Number.parseFloat(drM[1]!) : 0.3,
            layers: ['F.Cu', 'B.Cu'], net, netName: netIdToName.get(net) || (net > 0 ? `Net-${net}` : ''),
        });
    }
    const boardBounds = extractEdgeCutsBounds(rawAfterPcb);
    const plan = computeLocalRoutingPlan({ segments, vias, beforePads, afterPads, movedRefs: movedSet, boardBounds });
    if (plan.peeledIndices.size === 0 && plan.peeledViaIndices.size === 0 && plan.routedSegments.length === 0) {
        return { pcbText: rawAfterPcb, peeledCount: 0, routedCount: 0, peeledSegments: [], routedSegments: [] };
    }
    const toRemove: Array<{ startOffset: number; endOffset: number }> = [
        ...segments
            .filter((s) => plan.peeledIndices.has(s.idx) && s.startOffset !== undefined && s.endOffset !== undefined)
            .map((s) => ({ startOffset: s.startOffset!, endOffset: s.endOffset! })),
        ...vias
            .filter((v) => plan.peeledViaIndices.has(v.idx))
            .map((v) => ({ startOffset: v.startOffset, endOffset: v.endOffset })),
    ].sort((a, b) => a.startOffset - b.startOffset);
    let out = '';
    let cursor = 0;
    for (const rem of toRemove) {
        out += rawAfterPcb.slice(cursor, rem.startOffset);
        cursor = rem.endOffset;
        while (cursor < rawAfterPcb.length && (rawAfterPcb[cursor] === ' ' || rawAfterPcb[cursor] === '\t')) cursor++;
        if (rawAfterPcb[cursor] === '\r') cursor++;
        if (rawAfterPcb[cursor] === '\n') cursor++;
    }
    out += rawAfterPcb.slice(cursor);
    if (plan.routedSegments.length > 0) {
        const sexpLines = plan.routedSegments
            .map((s) => `\t(segment (start ${fmt4(s.x1)} ${fmt4(s.y1)}) (end ${fmt4(s.x2)} ${fmt4(s.y2)}) (width ${fmt4(s.width)}) (layer "${s.layer}") (net ${s.net}))`)
            .join('\n');
        const lastParen = out.lastIndexOf(')');
        if (lastParen !== -1) out = `${out.slice(0, lastParen)}${sexpLines}\n)\n`;
    }
    return {
        pcbText: out,
        peeledCount: plan.peeledSegments.length,
        routedCount: plan.routedSegments.length,
        peeledSegments: plan.peeledSegments,
        routedSegments: plan.routedSegments,
    };
}
export function computeLiveLocalTracePreview(params: { copperIndex: Pcb3dNetCopperIndex | null; footprints: readonly PcbFootprintMeta[]; poseMap: ReadonlyMap<string, InitialAndCurrentPose>; }): { peeledSegments: PcbCopperSegment[]; routedSegments: PcbCopperSegment[]; displacedRefs: string[]; } {
    const { copperIndex, footprints, poseMap } = params;
    if (!copperIndex || footprints.length === 0 || poseMap.size === 0) {
        return { peeledSegments: [], routedSegments: [], displacedRefs: [] };
    }
    const displacedSet = new Set<string>();
    for (const [ref, pose] of poseMap.entries()) {
        const dRot = Math.abs((((pose.curRot - pose.initRot) % 360) + 540) % 360 - 180);
        const atInit =
            Math.abs(pose.curX - pose.initX) <= 0.002 &&
            Math.abs(pose.curY - pose.initY) <= 0.002 &&
            dRot <= 0.05 &&
            (pose.curSide ?? pose.initSide) === pose.initSide;
        if (!atInit) displacedSet.add(ref.trim().toUpperCase());
    }
    if (displacedSet.size === 0) {
        return { peeledSegments: [], routedSegments: [], displacedRefs: [] };
    }
    const netNameToId = new Map<string, number>();
    for (const [id, name] of copperIndex.primitives.netNames.entries()) {
        netNameToId.set(normalizeNetName(name).toUpperCase(), id);
    }
    const padNetLookup = new Map<string, { netId: number; netName: string }>();
    for (const [normNet, padList] of copperIndex.netToPads.entries()) {
        const netId = netNameToId.get(normNet) || 0;
        for (const item of padList) {
            padNetLookup.set(`${item.ref}::${item.pin}`, { netId, netName: normNet });
        }
    }
    const beforePads: LocalTraceRoutePad[] = [];
    const afterPads: LocalTraceRoutePad[] = [];
    for (const fp of footprints) {
        const ref = fp.reference.trim().toUpperCase();
        const pose = poseMap.get(ref);
        const fpSide: 'top' | 'bottom' = fp.side === 'bottom' ? 'bottom' : 'top';
        const initSide = pose?.initSide ?? fpSide;
        const curSide = pose?.curSide ?? fpSide;
        const initPose = pose
            ? { reference: ref, x: pose.initX, y: pose.initY, rotation: pose.initRot, side: initSide }
            : { reference: ref, x: fp.x, y: fp.y, rotation: fp.rotation || 0, side: fpSide };
        const curPose = pose
            ? { reference: ref, x: pose.curX, y: pose.curY, rotation: pose.curRot, side: curSide }
            : initPose;
        for (const pad of fp.pads || []) {
            const pin = pad.number.trim().toUpperCase();
            const netInfo = padNetLookup.get(`${ref}::${pin}`);
            const netId = netInfo?.netId || 0;
            const netName = netInfo?.netName || '';
            const isThruHole = pad.kind === 'thru_hole';
            const oldPt = resolveLivePadBoardMm(fp, pin, initPose);
            const newPt = resolveLivePadBoardMm(fp, pin, curPose);
            beforePads.push({ ref, pin, x: oldPt.x, y: oldPt.y, w: pad.w || 0.6, h: pad.h || 0.6, angle: pad.angle || -(initPose.rotation || 0), shape: pad.shape || 'roundrect', layer: initSide === 'bottom' ? 'B.Cu' : 'F.Cu', isThruHole, netId, netName });
            afterPads.push({ ref, pin, x: newPt.x, y: newPt.y, w: pad.w || 0.6, h: pad.h || 0.6, angle: pad.angle || -(curPose.rotation || 0), shape: pad.shape || 'roundrect', layer: curSide === 'bottom' ? 'B.Cu' : 'F.Cu', isThruHole, netId, netName });
        }
    }
    const indexedSegs: IndexedSegment[] = copperIndex.primitives.segments.map((s, idx) => ({
        ...s,
        idx,
    }));
    const plan = computeLocalRoutingPlan({
        segments: indexedSegs,
        vias: copperIndex.primitives.vias,
        beforePads,
        afterPads,
        movedRefs: displacedSet,
    });
    return {
        peeledSegments: plan.peeledSegments,
        routedSegments: plan.routedSegments,
        displacedRefs: Array.from(displacedSet),
    };
}

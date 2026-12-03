import type { EcadNetSummary, EcadNetlistData } from '../../stores/ecad/ecadTypes';
import {
    distanceToSegment,
    netNamesMatch,
    normalizeNetName,
    type KicadSheetGraphResult,
    type SchematicSymbolPrimitives,
    type SchematicWireCluster,
    type SchPinPoint,
} from './ecadSchTypes';
import { extractKicadSheetAst } from './kicadSExpGeom';

export type { SchPinPoint, ResolvedSchSymbolMeta, KicadSheetGraphResult } from './ecadSchTypes';

interface NetBucket {
    wireIndices: number[];
    pins: SchPinPoint[];
    powerNames: Set<string>;
    labelNames: Set<string>;
    sheetPinNames: Set<string>;
}

function findMatchingExternalNet(
    candidateName: string | undefined,
    pinKeys: string[],
    externalNets: EcadNetSummary[]
): EcadNetSummary | undefined {
    if (externalNets.length === 0) return undefined;
    if (candidateName) {
        const byName = externalNets.find((n) => netNamesMatch(n.name, candidateName));
        if (byName) return byName;
    }
    if (pinKeys.length === 0) return undefined;
    const keySet = new Set(pinKeys);
    let bestNet: EcadNetSummary | undefined;
    let bestOverlap = 0;
    for (const n of externalNets) {
        let overlap = 0;
        for (const nd of n.nodes) {
            if (keySet.has(`${nd.ref_des.toUpperCase()}::${nd.pin}`)) overlap++;
        }
        if (overlap > bestOverlap) {
            bestOverlap = overlap;
            bestNet = n;
        }
    }
    if (bestNet && (bestOverlap >= 2 || (pinKeys.length === 1 && bestOverlap === 1))) {
        return bestNet;
    }
    return undefined;
}

function resolveBucketNetName(b: NetBucket, externalNets: EcadNetSummary[]): string | undefined {
    const pinKeys = b.pins.map((p) => `${p.ref.toUpperCase()}::${p.pin}`);
    if (b.powerNames.size > 0) {
        const raw = Array.from(b.powerNames).sort()[0];
        const ext = findMatchingExternalNet(raw, [], externalNets);
        return ext ? ext.name : raw;
    }
    if (b.labelNames.size > 0) {
        const raw = Array.from(b.labelNames).sort()[0];
        const ext = findMatchingExternalNet(raw, [], externalNets);
        return ext ? ext.name : raw;
    }
    if (b.sheetPinNames.size > 0) {
        const raw = Array.from(b.sheetPinNames).sort()[0];
        const ext = findMatchingExternalNet(raw, pinKeys, externalNets);
        return ext ? ext.name : raw;
    }
    const byPins = findMatchingExternalNet(undefined, pinKeys, externalNets);
    if (byPins) return byPins.name;
    if (b.pins.length >= 2) {
        const sorted = [...b.pins].sort((a, c) => a.ref.localeCompare(c.ref) || a.pin.localeCompare(c.pin));
        return `Net-(${sorted[0].ref}-Pad${sorted[0].pin})`;
    }
    return undefined;
}

/**
 * Official KiCad-style schematic connectivity solver over `.kicad_sch` S-expressions.
 * Computes exact component vectors + pin coordinates and solves wire/junction/label/power/pin
 * connectivity with a strict Union-Find connection graph (`tol = 0.08 mm`).
 */
export function parseKicadSchSheet(schText: string, externalNets: EcadNetSummary[] = []): KicadSheetGraphResult {
    const astData = extractKicadSheetAst(schText);
    const {
        rawWires, junctions, labels, noConnects, symbolPrimitives, placedSymbols,
        powerPrimitives, compSummaries, compPins, powerPins, graphicRects, graphicTexts,
    } = astData;

    const validPowerPins = powerPins.filter((pp) => {
        const nameU = (pp.name || '').trim().toUpperCase();
        const refU = (pp.ref || '').trim().toUpperCase();
        return Boolean(nameU) && nameU !== 'PWR_FLAG' && !refU.startsWith('#FLG');
    });

    const W = rawWires.length;
    const CP = compPins.length;
    const PP = validPowerPins.length;
    const LB = labels.length;
    const total = W + CP + PP + LB;

    const parent = Array.from({ length: total }, (_, idx) => idx);
    const find = (x: number): number => {
        while (parent[x] !== x) {
            parent[x] = parent[parent[x]];
            x = parent[x];
        }
        return x;
    };
    const union = (a: number, b: number) => {
        const ra = find(a);
        const rb = find(b);
        if (ra !== rb) parent[ra] = rb;
    };

    const TOL = 0.08;
    const baseCP = W;
    const basePP = baseCP + CP;
    const baseLB = basePP + PP;

    // 1. Wire-to-wire endpoint / T-junction intersections (non-junction orthogonal crossings stay isolated)
    for (let i = 0; i < W; i++) {
        const s1 = rawWires[i];
        for (let j = i + 1; j < W; j++) {
            const s2 = rawWires[j];
            if (
                distanceToSegment(s1.x1, s1.y1, s2.x1, s2.y1, s2.x2, s2.y2) <= TOL ||
                distanceToSegment(s1.x2, s1.y2, s2.x1, s2.y1, s2.x2, s2.y2) <= TOL ||
                distanceToSegment(s2.x1, s2.y1, s1.x1, s1.y1, s1.x2, s1.y2) <= TOL ||
                distanceToSegment(s2.x2, s2.y2, s1.x1, s1.y1, s1.x2, s1.y2) <= TOL
            ) {
                union(i, j);
            }
        }
    }

    // 2. Junction dots bind co-located wires, pins, power pins, and labels
    for (const junc of junctions) {
        let first = -1;
        const bindIdx = (idx: number) => {
            if (first === -1) first = idx;
            else union(first, idx);
        };
        for (let i = 0; i < W; i++) {
            const s = rawWires[i];
            if (distanceToSegment(junc.x, junc.y, s.x1, s.y1, s.x2, s.y2) <= TOL) bindIdx(i);
        }
        for (let k = 0; k < CP; k++) {
            if (Math.hypot(junc.x - compPins[k].x, junc.y - compPins[k].y) <= TOL) bindIdx(baseCP + k);
        }
        for (let k = 0; k < PP; k++) {
            if (Math.hypot(junc.x - validPowerPins[k].x, junc.y - validPowerPins[k].y) <= TOL) bindIdx(basePP + k);
        }
        for (let k = 0; k < LB; k++) {
            if (Math.hypot(junc.x - labels[k].x, junc.y - labels[k].y) <= TOL) bindIdx(baseLB + k);
        }
    }

    // 3. Component pins <-> wires & pin-to-pin abutments
    for (let k = 0; k < CP; k++) {
        const p = compPins[k];
        const idx = baseCP + k;
        for (let i = 0; i < W; i++) {
            const s = rawWires[i];
            if (distanceToSegment(p.x, p.y, s.x1, s.y1, s.x2, s.y2) <= TOL) union(idx, i);
        }
        for (let k2 = k + 1; k2 < CP; k2++) {
            const p2 = compPins[k2];
            if (Math.hypot(p.x - p2.x, p.y - p2.y) <= TOL) union(idx, baseCP + k2);
        }
    }

    // 4. Power rail symbols <-> wires, pins, co-located power symbols, and same-name global rails
    const pwrByName = new Map<string, number[]>();
    for (let k = 0; k < PP; k++) {
        const pp = validPowerPins[k];
        const idx = basePP + k;
        const pwrKey = normalizeNetName(pp.name);
        const arr = pwrByName.get(pwrKey) || [];
        arr.push(idx);
        pwrByName.set(pwrKey, arr);
        for (let i = 0; i < W; i++) {
            const s = rawWires[i];
            if (distanceToSegment(pp.x, pp.y, s.x1, s.y1, s.x2, s.y2) <= TOL) union(idx, i);
        }
        for (let k2 = 0; k2 < CP; k2++) {
            const cp = compPins[k2];
            if (Math.hypot(pp.x - cp.x, pp.y - cp.y) <= TOL) union(idx, baseCP + k2);
        }
        for (let k2 = k + 1; k2 < PP; k2++) {
            const pp2 = validPowerPins[k2];
            if (Math.hypot(pp.x - pp2.x, pp.y - pp2.y) <= TOL) union(idx, basePP + k2);
        }
    }
    for (const idxs of pwrByName.values()) {
        for (let k = 1; k < idxs.length; k++) union(idxs[0], idxs[k]);
    }

    // 5. Net labels <-> physical touch points; same-name sheet/global/hier labels merge (sheet_pin is positional only)
    const lblByName = new Map<string, number[]>();
    for (let k = 0; k < LB; k++) {
        const lb = labels[k];
        const idx = baseLB + k;
        if (lb.kind !== 'sheet_pin') {
            const lblKey = normalizeNetName(lb.name);
            const arr = lblByName.get(lblKey) || [];
            arr.push(idx);
            lblByName.set(lblKey, arr);
            if (lb.kind === 'global_label') {
                const matchingPwr = pwrByName.get(lblKey);
                if (matchingPwr && matchingPwr.length > 0) union(idx, matchingPwr[0]);
            }
        }
        for (let i = 0; i < W; i++) {
            const s = rawWires[i];
            if (distanceToSegment(lb.x, lb.y, s.x1, s.y1, s.x2, s.y2) <= TOL) union(idx, i);
        }
        for (let k2 = 0; k2 < CP; k2++) {
            const cp = compPins[k2];
            if (Math.hypot(lb.x - cp.x, lb.y - cp.y) <= TOL) union(idx, baseCP + k2);
        }
        for (let k2 = 0; k2 < PP; k2++) {
            const pp = validPowerPins[k2];
            if (Math.hypot(lb.x - pp.x, lb.y - pp.y) <= TOL) union(idx, basePP + k2);
        }
        for (let k2 = k + 1; k2 < LB; k2++) {
            const lb2 = labels[k2];
            if (Math.hypot(lb.x - lb2.x, lb.y - lb2.y) <= TOL) union(idx, baseLB + k2);
        }
    }
    for (const idxs of lblByName.values()) {
        for (let k = 1; k < idxs.length; k++) union(idxs[0], idxs[k]);
    }

    const buckets = new Map<number, NetBucket>();
    const ensureBucket = (root: number): NetBucket => {
        let b = buckets.get(root);
        if (!b) {
            b = { wireIndices: [], pins: [], powerNames: new Set(), labelNames: new Set(), sheetPinNames: new Set() };
            buckets.set(root, b);
        }
        return b;
    };

    for (let i = 0; i < W; i++) ensureBucket(find(i)).wireIndices.push(i);
    for (let k = 0; k < CP; k++) ensureBucket(find(baseCP + k)).pins.push(compPins[k]);
    for (let k = 0; k < PP; k++) ensureBucket(find(basePP + k)).powerNames.add(validPowerPins[k].name);
    for (let k = 0; k < LB; k++) {
        const b = ensureBucket(find(baseLB + k));
        if (labels[k].kind === 'sheet_pin') b.sheetPinNames.add(labels[k].name);
        else b.labelNames.add(labels[k].name);
    }

    const clusters: SchematicWireCluster[] = [];
    const netToPinPoints = new Map<string, SchPinPoint[]>();
    const netPinSeen = new Map<string, Set<string>>();
    const synthesizedByNorm = new Map<string, EcadNetSummary>();
    let clusterSeq = 1;
    let netCode = 1;

    for (const b of buckets.values()) {
        const netName = resolveBucketNetName(b, externalNets);
        const pinKeys = Array.from(new Set(b.pins.map((p) => `${p.ref.toUpperCase()}::${p.pin}`))).sort();
        if (b.wireIndices.length > 0) {
            const segs = b.wireIndices.map((idx) => ({ ...rawWires[idx], clusterId: clusterSeq }));
            let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
            for (const s of segs) {
                minX = Math.min(minX, s.x1, s.x2);
                minY = Math.min(minY, s.y1, s.y2);
                maxX = Math.max(maxX, s.x1, s.x2);
                maxY = Math.max(maxY, s.y1, s.y2);
            }
            clusters.push({ id: clusterSeq, segments: segs, minX, minY, maxX, maxY, netName, pinKeys });
            clusterSeq++;
        }
        if (netName && b.pins.length > 0) {
            const norm = normalizeNetName(netName);
            const existingPts = netToPinPoints.get(norm) || [];
            const seenSet = netPinSeen.get(norm) || new Set<string>();
            for (const p of b.pins) {
                const coordKey = `${p.ref.toUpperCase()}::${p.pin}::${Math.round(p.x * 100)}::${Math.round(p.y * 100)}`;
                if (!seenSet.has(coordKey)) {
                    seenSet.add(coordKey);
                    existingPts.push(p);
                }
            }
            netToPinPoints.set(norm, existingPts);
            netPinSeen.set(norm, seenSet);

            for (const p of b.pins) {
                const comp = compSummaries.get(p.ref.toUpperCase());
                const pinEntry = comp?.pins.find((cp) => cp.pin_num === p.pin);
                if (pinEntry) pinEntry.net_name = netName;
            }

            if (b.pins.length >= 2 || b.powerNames.size > 0 || b.labelNames.size > 0 || b.sheetPinNames.size > 0) {
                const existingNet = synthesizedByNorm.get(norm);
                const mappedNodes = b.pins.map((p) => ({
                    ref_des: p.ref,
                    pin: p.pin,
                    pin_function: p.pinName,
                }));
                if (existingNet) {
                    existingNet.nodes.push(...mappedNodes);
                } else {
                    synthesizedByNorm.set(norm, {
                        code: String(netCode++),
                        name: netName,
                        nodes: mappedNodes,
                    });
                }
            }
        }
    }

    const synthesizedNets = Array.from(synthesizedByNorm.values()).sort((a, b) =>
        normalizeNetName(a.name).localeCompare(normalizeNetName(b.name))
    );
    const fallbackNetlist: EcadNetlistData = {
        components: Array.from(compSummaries.values()).sort((a, b) => a.reference.localeCompare(b.reference)),
        nets: synthesizedNets,
    };

    return {
        symbolPrimitives,
        placedSymbols,
        powerPrimitives,
        segments: rawWires,
        clusters,
        netToPinPoints,
        fallbackNetlist,
        junctions,
        noConnects,
        labels,
        compPins,
        powerPins: validPowerPins,
        graphicRects,
        graphicTexts,
    };
}

/**
 * Reconciles resolved cluster netNames, netToPinPoints keys, and fallback netlist names once external
 * KiCad XML netlist arrives asynchronously (aligning e.g. `"U3D-"` <-> `"/U3D-"` and pin-matched unnamed nets).
 */
export function reconcileKicadGraphWithNetlist(
    graph: KicadSheetGraphResult,
    externalNets: EcadNetSummary[]
): void {
    if (externalNets.length === 0) return;
    const renamedNorms = new Map<string, string>();
    for (const cluster of graph.clusters) {
        const ext = findMatchingExternalNet(cluster.netName, cluster.pinKeys || [], externalNets);
        if (!ext) continue;
        if (cluster.netName && ext.name !== cluster.netName) {
            const oldNorm = normalizeNetName(cluster.netName);
            const newNorm = normalizeNetName(ext.name);
            if (oldNorm && newNorm && oldNorm !== newNorm) {
                renamedNorms.set(oldNorm, newNorm);
            }
            cluster.netName = ext.name;
        } else if (!cluster.netName) {
            cluster.netName = ext.name;
        }
    }
    for (const [oldNorm, newNorm] of renamedNorms.entries()) {
        const pts = graph.netToPinPoints.get(oldNorm);
        if (pts && pts.length > 0 && !graph.netToPinPoints.has(newNorm)) {
            graph.netToPinPoints.set(newNorm, pts);
        }
    }
    for (const net of graph.fallbackNetlist.nets) {
        const ext = externalNets.find((n) => netNamesMatch(n.name, net.name));
        if (ext) net.name = ext.name;
    }
}

/**
 * Strict SVG-only fallback mapper when raw `.kicad_sch` is unavailable.
 * Uses tight `0.85 mm` label proximity and exact primitive bounding/pin endpoints
 * so adjacent `2.54 mm` pins never cross-contaminate.
 */
export function mapWireClustersToNetsStrict(
    clusters: SchematicWireCluster[],
    primitives: Map<string, SchematicSymbolPrimitives[]>,
    labelsMap: Map<string, Array<{ ref: string; x: number; y: number }>>,
    nets: EcadNetSummary[]
): void {
    if (clusters.length === 0) return;
    const netByRefPair = new Map<string, string>();
    for (const net of nets) {
        const refs = Array.from(new Set(net.nodes.map((n) => n.ref_des.toUpperCase())));
        for (let i = 0; i < refs.length; i++) {
            for (let j = i + 1; j < refs.length; j++) {
                const k1 = `${refs[i]}::${refs[j]}`;
                const k2 = `${refs[j]}::${refs[i]}`;
                if (!netByRefPair.has(k1)) netByRefPair.set(k1, net.name);
                if (!netByRefPair.has(k2)) netByRefPair.set(k2, net.name);
            }
        }
    }

    const primList: SchematicSymbolPrimitives[] = [];
    for (const list of primitives.values()) {
        for (const p of list) primList.push(p);
    }

    for (const cluster of clusters) {
        let matched: string | undefined;
        for (const [labelKey, boxes] of labelsMap.entries()) {
            const candidateNet = nets.find((n) => netNamesMatch(n.name, labelKey));
            if (!candidateNet) continue;
            for (const lb of boxes) {
                if (cluster.segments.some((s) => distanceToSegment(lb.x, lb.y, s.x1, s.y1, s.x2, s.y2) <= 0.85)) {
                    matched = candidateNet.name;
                    break;
                }
            }
            if (matched) break;
        }
        if (matched) {
            cluster.netName = matched;
            continue;
        }

        const touching = new Set<string>();
        for (const s of cluster.segments) {
            for (const pt of [{ x: s.x1, y: s.y1 }, { x: s.x2, y: s.y2 }]) {
                for (const p of primList) {
                    if (pt.x >= p.minX - 0.6 && pt.x <= p.maxX + 0.6 && pt.y >= p.minY - 0.6 && pt.y <= p.maxY + 0.6) {
                        touching.add(p.reference.toUpperCase());
                    }
                }
            }
        }
        const arr = Array.from(touching);
        if (arr.length >= 2) {
            for (let i = 0; i < arr.length && !matched; i++) {
                for (let j = i + 1; j < arr.length && !matched; j++) {
                    matched = netByRefPair.get(`${arr[i]}::${arr[j]}`);
                }
            }
        }
        cluster.netName = matched;
    }
}

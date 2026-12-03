import type { PcbFootprintMeta } from './ecadTypes';

export interface PcbCopperSegment {
    net: number;
    netName: string;
    layer: string;
    width: number;
    x1: number;
    y1: number;
    x2: number;
    y2: number;
}

export interface PcbCopperVia {
    net: number;
    netName: string;
    x: number;
    y: number;
    size: number;
    drill: number;
    layers: string[];
}

export interface PcbCopperPrimitives {
    segments: PcbCopperSegment[];
    vias: PcbCopperVia[];
    netNames: Map<number, string>;
}

export interface TraceChainWave {
    id: string;
    netName: string;
    layer: string;
    waveIndex: number;
    startFrac: number;
    endFrac: number;
    totalLengthMm: number;
    segments: Array<PcbCopperSegment & { lenMm: number; cumStartFrac: number; cumEndFrac: number }>;
}

export interface FootprintPoseSnapshot {
    reference: string;
    value: string;
    side: 'top' | 'bottom' | string;
    layer: string;
    x: number;
    y: number;
    width: number;
    height: number;
    rotation: number;
}

export interface MovedFootprintDelta {
    reference: string;
    from: FootprintPoseSnapshot;
    to: FootprintPoseSnapshot;
    dxMm: number;
    dyMm: number;
    dRotDeg: number;
    flippedSide: boolean;
    sizeChanged: boolean;
}

function roundKey(v: number): string {
    return (Math.round(v * 200) / 200).toFixed(3);
}

export function segmentGeomKey(s: Pick<PcbCopperSegment, 'x1' | 'y1' | 'x2' | 'y2' | 'layer'>): string {
    const a = `${roundKey(s.x1)},${roundKey(s.y1)}`;
    const b = `${roundKey(s.x2)},${roundKey(s.y2)}`;
    return a <= b ? `${s.layer}|${a}|${b}` : `${s.layer}|${b}|${a}`;
}

export function viaGeomKey(v: Pick<PcbCopperVia, 'x' | 'y'>): string {
    return `${roundKey(v.x)},${roundKey(v.y)}`;
}

function extractBalancedBlocks(text: string, prefix: string): string[] {
    const out: string[] = [];
    let idx = 0;
    while (idx < text.length) {
        const hit = text.indexOf(prefix, idx);
        if (hit === -1) break;
        const prev = hit > 0 ? text[hit - 1] : '';
        if (prev && !/\s|\(/.test(prev)) {
            idx = hit + prefix.length;
            continue;
        }
        let depth = 0;
        let inStr = false;
        let esc = false;
        let end = hit;
        for (let i = hit; i < text.length; i++) {
            const ch = text[i];
            if (inStr) {
                if (esc) esc = false;
                else if (ch === '\\') esc = true;
                else if (ch === '"') inStr = false;
                continue;
            }
            if (ch === '"') {
                inStr = true;
                continue;
            }
            if (ch === '(') depth++;
            else if (ch === ')') {
                depth--;
                if (depth === 0) {
                    end = i + 1;
                    break;
                }
            }
        }
        if (end > hit) {
            out.push(text.slice(hit, end));
            idx = end;
        } else {
            idx = hit + prefix.length;
        }
    }
    return out;
}

function tessellateThreePointArc(
    x1: number,
    y1: number,
    mx: number,
    my: number,
    x2: number,
    y2: number,
    steps = 4
): Array<[number, number, number, number]> {
    const d = 2 * (x1 * (my - y2) + mx * (y2 - y1) + x2 * (y1 - my));
    if (Math.abs(d) < 1e-6) return [[x1, y1, x2, y2]];
    const ux =
        ((x1 * x1 + y1 * y1) * (my - y2) +
            (mx * mx + my * my) * (y2 - y1) +
            (x2 * x2 + y2 * y2) * (y1 - my)) /
        d;
    const uy =
        ((x1 * x1 + y1 * y1) * (x2 - mx) +
            (mx * mx + my * my) * (x1 - x2) +
            (x2 * x2 + y2 * y2) * (mx - x1)) /
        d;
    const r = Math.hypot(x1 - ux, y1 - uy);
    if (!Number.isFinite(r) || r <= 1e-5 || r > 5000) return [[x1, y1, x2, y2]];
    let a1 = Math.atan2(y1 - uy, x1 - ux);
    const am = Math.atan2(my - uy, mx - ux);
    let a2 = Math.atan2(y2 - uy, x2 - ux);
    const norm = (a: number) => {
        let v = a % (Math.PI * 2);
        if (v < 0) v += Math.PI * 2;
        return v;
    };
    const na1 = norm(a1);
    const nam = norm(am);
    const na2 = norm(a2);
    const ccwBetween = (na1 <= na2 && nam >= na1 && nam <= na2) || (na1 > na2 && (nam >= na1 || nam <= na2));
    let sweep = na2 - na1;
    if (ccwBetween && sweep < 0) sweep += Math.PI * 2;
    if (!ccwBetween && sweep > 0) sweep -= Math.PI * 2;
    const chords: Array<[number, number, number, number]> = [];
    let px = x1;
    let py = y1;
    for (let s = 1; s <= steps; s++) {
        const ang = a1 + (sweep * s) / steps;
        const nx = s === steps ? x2 : ux + Math.cos(ang) * r;
        const ny = s === steps ? y2 : uy + Math.sin(ang) * r;
        chords.push([px, py, nx, ny]);
        px = nx;
        py = ny;
    }
    return chords;
}

export function parsePcbCopperPrimitives(pcbText: string): PcbCopperPrimitives {
    const netNames = new Map<number, string>();
    const segments: PcbCopperSegment[] = [];
    const vias: PcbCopperVia[] = [];
    if (!pcbText || typeof pcbText !== 'string') return { segments, vias, netNames };

    const netRe = /\(net\s+(\d+)\s+"([^"]*)"\)/g;
    let nm: RegExpExecArray | null;
    while ((nm = netRe.exec(pcbText)) !== null) {
        const id = Number.parseInt(nm[1]!, 10);
        if (Number.isFinite(id)) netNames.set(id, nm[2] || '');
    }

    for (const blk of extractBalancedBlocks(pcbText, '(segment')) {
        const startM = /\(start\s+([-\d.]+)\s+([-\d.]+)\)/.exec(blk);
        const endM = /\(end\s+([-\d.]+)\s+([-\d.]+)\)/.exec(blk);
        if (!startM || !endM) continue;
        const widthM = /\(width\s+([-\d.]+)\)/.exec(blk);
        const layerM = /\(layer\s+"?([^"\s)]+)"?\)/.exec(blk);
        const netM = /\(net\s+(\d+)\)/.exec(blk);
        const net = netM ? Number.parseInt(netM[1]!, 10) : 0;
        segments.push({
            net,
            netName: netNames.get(net) || (net > 0 ? `Net-${net}` : ''),
            layer: layerM?.[1] || 'F.Cu',
            width: widthM ? Math.max(0.08, Number.parseFloat(widthM[1]!) || 0.25) : 0.25,
            x1: Number.parseFloat(startM[1]!),
            y1: Number.parseFloat(startM[2]!),
            x2: Number.parseFloat(endM[1]!),
            y2: Number.parseFloat(endM[2]!),
        });
    }

    for (const blk of extractBalancedBlocks(pcbText, '(arc')) {
        const startM = /\(start\s+([-\d.]+)\s+([-\d.]+)\)/.exec(blk);
        const midM = /\(mid\s+([-\d.]+)\s+([-\d.]+)\)/.exec(blk);
        const endM = /\(end\s+([-\d.]+)\s+([-\d.]+)\)/.exec(blk);
        if (!startM || !midM || !endM) continue;
        const widthM = /\(width\s+([-\d.]+)\)/.exec(blk);
        const layerM = /\(layer\s+"?([^"\s)]+)"?\)/.exec(blk);
        const netM = /\(net\s+(\d+)\)/.exec(blk);
        const net = netM ? Number.parseInt(netM[1]!, 10) : 0;
        const width = widthM ? Math.max(0.08, Number.parseFloat(widthM[1]!) || 0.25) : 0.25;
        const layer = layerM?.[1] || 'F.Cu';
        const netName = netNames.get(net) || (net > 0 ? `Net-${net}` : '');
        const chords = tessellateThreePointArc(
            Number.parseFloat(startM[1]!),
            Number.parseFloat(startM[2]!),
            Number.parseFloat(midM[1]!),
            Number.parseFloat(midM[2]!),
            Number.parseFloat(endM[1]!),
            Number.parseFloat(endM[2]!)
        );
        for (const [x1, y1, x2, y2] of chords) {
            segments.push({ net, netName, layer, width, x1, y1, x2, y2 });
        }
    }

    for (const blk of extractBalancedBlocks(pcbText, '(via')) {
        const atM = /\(at\s+([-\d.]+)\s+([-\d.]+)\)/.exec(blk);
        if (!atM) continue;
        const sizeM = /\(size\s+([-\d.]+)\)/.exec(blk);
        const drillM = /\(drill\s+([-\d.]+)\)/.exec(blk);
        const layersM = /\(layers\s+([^)]+)\)/.exec(blk);
        const netM = /\(net\s+(\d+)\)/.exec(blk);
        const net = netM ? Number.parseInt(netM[1]!, 10) : 0;
        const layers = layersM
            ? layersM[1]!.replace(/"/g, '').trim().split(/\s+/).filter(Boolean)
            : ['F.Cu', 'B.Cu'];
        vias.push({
            net,
            netName: netNames.get(net) || (net > 0 ? `Net-${net}` : ''),
            x: Number.parseFloat(atM[1]!),
            y: Number.parseFloat(atM[2]!),
            size: sizeM ? Math.max(0.2, Number.parseFloat(sizeM[1]!) || 0.6) : 0.6,
            drill: drillM ? Math.max(0.1, Number.parseFloat(drillM[1]!) || 0.3) : 0.3,
            layers,
        });
    }

    return { segments, vias, netNames };
}

export function diffPcbCopper(
    beforeInput: string | PcbCopperPrimitives | null | undefined,
    afterInput: string | PcbCopperPrimitives | null | undefined
): { addedSegments: PcbCopperSegment[]; addedVias: PcbCopperVia[]; afterParsed: PcbCopperPrimitives } {
    const afterParsed =
        typeof afterInput === 'string'
            ? parsePcbCopperPrimitives(afterInput)
            : !afterInput
              ? parsePcbCopperPrimitives('')
              : afterInput;
    if (!beforeInput) {
        return { addedSegments: afterParsed.segments, addedVias: afterParsed.vias, afterParsed };
    }
    const beforeParsed =
        typeof beforeInput === 'string' ? parsePcbCopperPrimitives(beforeInput) : beforeInput;
    const beforeSegKeys = new Set(beforeParsed.segments.map(segmentGeomKey));
    const beforeViaKeys = new Set(beforeParsed.vias.map(viaGeomKey));
    const addedSegments = afterParsed.segments.filter((s) => !beforeSegKeys.has(segmentGeomKey(s)));
    const addedVias = afterParsed.vias.filter((v) => !beforeViaKeys.has(viaGeomKey(v)));
    return { addedSegments, addedVias, afterParsed };
}

export function chainAddedSegmentsIntoWaves(
    segments: PcbCopperSegment[],
    maxConcurrentWaves = 4
): TraceChainWave[] {
    if (segments.length === 0) return [];
    const byGroup = new Map<string, PcbCopperSegment[]>();
    for (const s of segments) {
        const key = `${s.netName || `net_${s.net}`}|${s.layer}`;
        const list = byGroup.get(key);
        if (list) list.push(s);
        else byGroup.set(key, [s]);
    }

    const rawChains: Array<{ netName: string; layer: string; ordered: PcbCopperSegment[] }> = [];
    const eps = 0.04;
    const samePt = (ax: number, ay: number, bx: number, by: number) => Math.hypot(ax - bx, ay - by) <= eps;

    for (const [, segs] of byGroup) {
        const remaining = [...segs];
        while (remaining.length > 0) {
            const chain: PcbCopperSegment[] = [remaining.shift()!];
            let extended = true;
            while (extended && remaining.length > 0) {
                extended = false;
                const head = chain[0]!;
                const tail = chain[chain.length - 1]!;
                for (let i = 0; i < remaining.length; i++) {
                    const cand = remaining[i]!;
                    if (samePt(tail.x2, tail.y2, cand.x1, cand.y1)) {
                        chain.push(cand);
                        remaining.splice(i, 1);
                        extended = true;
                        break;
                    }
                    if (samePt(tail.x2, tail.y2, cand.x2, cand.y2)) {
                        chain.push({ ...cand, x1: cand.x2, y1: cand.y2, x2: cand.x1, y2: cand.y1 });
                        remaining.splice(i, 1);
                        extended = true;
                        break;
                    }
                    if (samePt(head.x1, head.y1, cand.x2, cand.y2)) {
                        chain.unshift(cand);
                        remaining.splice(i, 1);
                        extended = true;
                        break;
                    }
                    if (samePt(head.x1, head.y1, cand.x1, cand.y1)) {
                        chain.unshift({ ...cand, x1: cand.x2, y1: cand.y2, x2: cand.x1, y2: cand.y1 });
                        remaining.splice(i, 1);
                        extended = true;
                        break;
                    }
                }
            }
            rawChains.push({ netName: chain[0]!.netName, layer: chain[0]!.layer, ordered: chain });
        }
    }

    // Interleave across lanes so multiple nets/regions animate concurrently in overlapping waves
    const waveLanes = Math.max(1, Math.min(maxConcurrentWaves, rawChains.length));
    const total = rawChains.length;
    return rawChains.map((rc, idx) => {
        const lane = idx % waveLanes;
        const batch = Math.floor(idx / waveLanes);
        const totalBatches = Math.max(1, Math.ceil(total / waveLanes));
        const batchSpan = 1 / totalBatches;
        const laneJitter = (lane / waveLanes) * Math.min(0.18, batchSpan * 0.45);
        const startFrac = Math.min(0.82, batch * batchSpan * 0.72 + laneJitter);
        const endFrac = Math.min(1, Math.max(startFrac + 0.22, startFrac + Math.max(0.32, batchSpan * 1.15)));

        const lengths = rc.ordered.map((s) => Math.max(0.05, Math.hypot(s.x2 - s.x1, s.y2 - s.y1)));
        const totalLengthMm = lengths.reduce((a, b) => a + b, 0) || 1;
        let acc = 0;
        const timedSegs = rc.ordered.map((s, si) => {
            const lenMm = lengths[si]!;
            const cumStartFrac = acc / totalLengthMm;
            acc += lenMm;
            const cumEndFrac = acc / totalLengthMm;
            return { ...s, lenMm, cumStartFrac, cumEndFrac };
        });

        return {
            id: `${rc.netName || 'net'}-${rc.layer}-${idx}`,
            netName: rc.netName,
            layer: rc.layer,
            waveIndex: lane,
            startFrac,
            endFrac,
            totalLengthMm,
            segments: timedSegs,
        };
    });
}

export function normalizeRotationDelta(fromDeg: number, toDeg: number): number {
    let d = ((toDeg - fromDeg) % 360 + 540) % 360 - 180;
    if (d === -180) d = 180;
    return d;
}

export function toFootprintPoseSnapshots(fps?: PcbFootprintMeta[] | null): FootprintPoseSnapshot[] {
    return (fps || []).map((f) => ({
        reference: f.reference.trim().toUpperCase(),
        value: f.value || '',
        side: f.side === 'bottom' ? 'bottom' : 'top',
        layer: f.layer || (f.side === 'bottom' ? 'B.Cu' : 'F.Cu'),
        x: Number(f.x) || 0,
        y: Number(f.y) || 0,
        width: Math.max(0.4, Number(f.width) || 1.5),
        height: Math.max(0.4, Number(f.height) || 1.5),
        rotation: Number(f.rotation) || 0,
    }));
}

export function diffFootprintPoses(
    before: FootprintPoseSnapshot[],
    after: FootprintPoseSnapshot[]
): { moved: MovedFootprintDelta[]; added: FootprintPoseSnapshot[] } {
    const prevMap = new Map<string, FootprintPoseSnapshot>();
    for (const f of before) prevMap.set(f.reference, f);

    const moved: MovedFootprintDelta[] = [];
    const added: FootprintPoseSnapshot[] = [];

    for (const cur of after) {
        const prev = prevMap.get(cur.reference);
        if (!prev) {
            added.push(cur);
            continue;
        }
        const dxMm = cur.x - prev.x;
        const dyMm = cur.y - prev.y;
        const dRotDeg = normalizeRotationDelta(prev.rotation, cur.rotation);
        const flippedSide = prev.side !== cur.side;
        const sizeChanged = Math.abs(cur.width - prev.width) > 0.25 || Math.abs(cur.height - prev.height) > 0.25;
        if (Math.hypot(dxMm, dyMm) > 0.05 || Math.abs(dRotDeg) > 0.5 || flippedSide || sizeChanged) {
            moved.push({
                reference: cur.reference,
                from: prev,
                to: cur,
                dxMm,
                dyMm,
                dRotDeg,
                flippedSide,
                sizeChanged,
            });
        }
    }
    return { moved, added };
}

export function parseSchWireKeys(schText: string): Set<string> {
    const keys = new Set<string>();
    if (!schText) return keys;
    const wireRe = /\(wire\s*\(pts\s*\(xy\s+([-\d.]+)\s+([-\d.]+)\)\s*\(xy\s+([-\d.]+)\s+([-\d.]+)\)/g;
    let m: RegExpExecArray | null;
    while ((m = wireRe.exec(schText)) !== null) {
        const a = `${roundKey(Number.parseFloat(m[1]!))},${roundKey(Number.parseFloat(m[2]!))}`;
        const b = `${roundKey(Number.parseFloat(m[3]!))},${roundKey(Number.parseFloat(m[4]!))}`;
        keys.add(a <= b ? `${a}|${b}` : `${b}|${a}`);
    }
    return keys;
}

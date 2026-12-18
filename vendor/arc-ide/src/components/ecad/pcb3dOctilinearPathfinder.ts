import { findBalancedBlockRanges } from './pcb3dSexpPatcher';
import { distanceToSegment } from './ecadSchTypes';

export interface ObstacleCircle {
    x: number; y: number; r: number;
    w?: number; h?: number; angle?: number; shape?: string;
    layer: string; netId: number; ref?: string; pin?: string;
}

export interface ObstacleSeg {
    x1: number; y1: number; x2: number; y2: number; r: number;
    layer: string; netId: number; segIdx: number;
}

export interface BoardBoundsRect { minX: number; maxX: number; minY: number; maxY: number; }

function orient2d(ax: number, ay: number, bx: number, by: number, cx: number, cy: number): number {
    return (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
}

function segmentsIntersectProper(
    ax: number, ay: number, bx: number, by: number,
    cx: number, cy: number, dx: number, dy: number
): boolean {
    const o1 = orient2d(ax, ay, bx, by, cx, cy);
    const o2 = orient2d(ax, ay, bx, by, dx, dy);
    const o3 = orient2d(cx, cy, dx, dy, ax, ay);
    const o4 = orient2d(cx, cy, dx, dy, bx, by);
    return o1 * o2 < 0 && o3 * o4 < 0;
}

export function segmentsDistance(
    ax: number, ay: number, bx: number, by: number,
    cx: number, cy: number, dx: number, dy: number
): number {
    if (segmentsIntersectProper(ax, ay, bx, by, cx, cy, dx, dy)) return 0;
    return Math.min(
        distanceToSegment(ax, ay, cx, cy, dx, dy),
        distanceToSegment(bx, by, cx, cy, dx, dy),
        distanceToSegment(cx, cy, ax, ay, bx, by),
        distanceToSegment(dx, dy, ax, ay, bx, by)
    );
}

function pointToObstacleClearance(px: number, py: number, o: ObstacleCircle): number {
    if (o.w === undefined || o.h === undefined || o.shape === 'circle') {
        return Math.hypot(px - o.x, py - o.y) - o.r;
    }
    const rad = ((o.angle ?? 0) * Math.PI) / 180;
    const c = Math.cos(rad), s = Math.sin(rad);
    const dx = px - o.x, dy = py - o.y;
    const lx = dx * c - dy * s, ly = dx * s + dy * c;
    const hx = Math.max(0.05, o.w * 0.5), hy = Math.max(0.05, o.h * 0.5);
    if (o.shape === 'oval') {
        if (hx >= hy) {
            const sp = hx - hy;
            return Math.hypot(lx - Math.max(-sp, Math.min(sp, lx)), ly) - hy;
        }
        const sp = hy - hx;
        return Math.hypot(lx, ly - Math.max(-sp, Math.min(sp, ly))) - hx;
    }
    const ox = Math.max(0, Math.abs(lx) - hx), oy = Math.max(0, Math.abs(ly) - hy);
    return ox > 0 || oy > 0 ? Math.hypot(ox, oy) : Math.max(Math.abs(lx) - hx, Math.abs(ly) - hy);
}

function segToObstacleClearance(ax: number, ay: number, bx: number, by: number, o: ObstacleCircle): number {
    if (o.w === undefined || o.h === undefined || o.shape === 'circle') {
        return distanceToSegment(o.x, o.y, ax, ay, bx, by) - o.r;
    }
    const rad = ((o.angle ?? 0) * Math.PI) / 180;
    const c = Math.cos(rad), s = Math.sin(rad);
    const la = { x: (ax - o.x) * c - (ay - o.y) * s, y: (ax - o.x) * s + (ay - o.y) * c };
    const lb = { x: (bx - o.x) * c - (by - o.y) * s, y: (bx - o.x) * s + (by - o.y) * c };
    const hx = Math.max(0.05, o.w * 0.5), hy = Math.max(0.05, o.h * 0.5);
    if (o.shape === 'oval') {
        if (hx >= hy) {
            const sp = hx - hy;
            return segmentsDistance(la.x, la.y, lb.x, lb.y, -sp, 0, sp, 0) - hy;
        }
        const sp = hy - hx;
        return segmentsDistance(la.x, la.y, lb.x, lb.y, 0, -sp, 0, sp) - hx;
    }
    const minP = Math.min(pointToObstacleClearance(ax, ay, o), pointToObstacleClearance(bx, by, o));
    if (minP <= 0) return minP;
    return Math.min(
        segmentsDistance(la.x, la.y, lb.x, lb.y, -hx, -hy, hx, -hy),
        segmentsDistance(la.x, la.y, lb.x, lb.y, hx, -hy, hx, hy),
        segmentsDistance(la.x, la.y, lb.x, lb.y, hx, hy, -hx, hy),
        segmentsDistance(la.x, la.y, lb.x, lb.y, -hx, hy, -hx, -hy)
    );
}

function pathHitsObstacle(
    pts: ReadonlyArray<{ x: number; y: number }>,
    layer: string, netId: number, halfWidth: number,
    circles: readonly ObstacleCircle[], segs: readonly ObstacleSeg[], peeledSet: ReadonlySet<number>,
    startPt: { x: number; y: number }, endPt: { x: number; y: number },
    clearMargin = 0.11, boardBounds?: BoardBoundsRect | null
): { blocked: boolean; penalty: number } {
    let penalty = 0;
    const edgePad = 0.32;
    if (boardBounds) {
        for (const p of pts) {
            if (p.x < boardBounds.minX + edgePad || p.x > boardBounds.maxX - edgePad ||
                p.y < boardBounds.minY + edgePad || p.y > boardBounds.maxY - edgePad) {
                penalty += 250;
            }
        }
    }
    for (let i = 0; i < pts.length - 1; i++) {
        const a = pts[i]!, b = pts[i + 1]!;
        if (Math.hypot(b.x - a.x, b.y - a.y) < 1e-4) continue;
        for (const c of circles) {
            if (c.netId === netId || (c.layer !== '*' && c.layer !== layer)) continue;
            const minReq = halfWidth + clearMargin;
            if (pointToObstacleClearance(startPt.x, startPt.y, c) < minReq * 0.5 ||
                pointToObstacleClearance(endPt.x, endPt.y, c) < minReq * 0.5) continue;
            const d = segToObstacleClearance(a.x, a.y, b.x, b.y, c);
            if (d < minReq) penalty += (minReq - d) * 120 + 12;
        }
        for (const s of segs) {
            if (s.netId === netId || s.layer !== layer || peeledSet.has(s.segIdx)) continue;
            if (segmentsDistance(a.x, a.y, b.x, b.y, s.x1, s.y1, s.x2, s.y2) < s.r + halfWidth + clearMargin) {
                penalty += 30;
            }
        }
    }
    return { blocked: penalty > 0, penalty };
}

function buildOctilinearCandidates(start: { x: number; y: number }, end: { x: number; y: number }): Array<Array<{ x: number; y: number }>> {
    const dx = end.x - start.x, dy = end.y - start.y;
    const adx = Math.abs(dx), ady = Math.abs(dy);
    const sx = dx >= 0 ? 1 : -1, sy = dy >= 0 ? 1 : -1;
    const candidates: Array<Array<{ x: number; y: number }>> = [];
    if (adx < 1e-3 || ady < 1e-3 || Math.abs(adx - ady) < 1e-3) candidates.push([start, end]);
    if (adx >= ady) {
        candidates.push([start, { x: start.x + sx * ady, y: end.y }, end]);
        candidates.push([start, { x: end.x - sx * ady, y: start.y }, end]);
        const half = (adx - ady) * 0.5;
        if (half > 0.05) candidates.push([start, { x: start.x + sx * half, y: start.y }, { x: end.x - sx * half, y: end.y }, end]);
    } else {
        candidates.push([start, { x: end.x, y: start.y + sy * adx }, end]);
        candidates.push([start, { x: start.x, y: end.y - sy * adx }, end]);
        const half = (ady - adx) * 0.5;
        if (half > 0.05) candidates.push([start, { x: start.x, y: start.y + sy * half }, { x: end.x, y: end.y - sy * half }, end]);
    }
    return candidates;
}

function smoothOctilinearPath(
    raw: Array<{ x: number; y: number }>,
    layer: string, netId: number, halfWidth: number,
    circles: readonly ObstacleCircle[], segs: readonly ObstacleSeg[], peeledSet: ReadonlySet<number>,
    startPt: { x: number; y: number }, endPt: { x: number; y: number },
    clearMargin: number, boardBounds?: BoardBoundsRect | null
): Array<{ x: number; y: number }> {
    if (raw.length <= 2) return raw;
    const out: Array<{ x: number; y: number }> = [raw[0]!];
    let idx = 0;
    while (idx < raw.length - 1) {
        let bestNext = idx + 1;
        let bestBridge: Array<{ x: number; y: number }> | null = null;
        for (let j = raw.length - 1; j > idx + 1; j--) {
            const cands = buildOctilinearCandidates(raw[idx]!, raw[j]!);
            for (const c of cands) {
                if (!pathHitsObstacle(c, layer, netId, halfWidth, circles, segs, peeledSet, startPt, endPt, clearMargin, boardBounds).blocked) {
                    bestNext = j;
                    bestBridge = c;
                    break;
                }
            }
            if (bestBridge) break;
        }
        if (bestBridge) {
            for (let k = 1; k < bestBridge.length; k++) out.push(bestBridge[k]!);
        } else {
            out.push(raw[bestNext]!);
        }
        idx = bestNext;
    }
    const cleaned: Array<{ x: number; y: number }> = [out[0]!];
    for (let i = 1; i < out.length - 1; i++) {
        const prev = cleaned[cleaned.length - 1]!, curr = out[i]!, next = out[i + 1]!;
        if (Math.hypot(curr.x - prev.x, curr.y - prev.y) < 1e-3) continue;
        const dx1 = curr.x - prev.x, dy1 = curr.y - prev.y, dx2 = next.x - curr.x, dy2 = next.y - curr.y;
        if (Math.abs(dx1 * dy2 - dy1 * dx2) < 1e-3 && dx1 * dx2 + dy1 * dy2 >= 0) continue;
        cleaned.push(curr);
    }
    const last = out[out.length - 1]!;
    if (Math.hypot(last.x - cleaned[cleaned.length - 1]!.x, last.y - cleaned[cleaned.length - 1]!.y) >= 1e-3) cleaned.push(last);
    return cleaned;
}

function routeBoundedOctilinearAStar(
    start: { x: number; y: number }, end: { x: number; y: number },
    layer: string, netId: number, halfWidth: number,
    circles: readonly ObstacleCircle[], segs: readonly ObstacleSeg[], peeledSet: ReadonlySet<number>,
    opts: { marginScale: number; clearMargin: number; minStep: number; boardBounds?: BoardBoundsRect | null }
): Array<{ x: number; y: number }> | null {
    const span = Math.max(Math.abs(end.x - start.x), Math.abs(end.y - start.y));
    const margin = Math.min(14, Math.max(4.5, span * 0.45) * opts.marginScale);
    const step = Math.max(opts.minStep, Math.min(0.28, (span + margin * 2) / 84));
    const padCols = Math.ceil((Math.max(0, start.x - Math.min(start.x, end.x)) + margin) / step);
    const padRows = Math.ceil((Math.max(0, start.y - Math.min(start.y, end.y)) + margin) / step);
    const minX = start.x - padCols * step, minY = start.y - padRows * step;
    const maxX = Math.max(start.x, end.x) + margin, maxY = Math.max(start.y, end.y) + margin;
    const cols = Math.max(6, Math.min(112, Math.ceil((maxX - minX) / step) + 1));
    const rows = Math.max(6, Math.min(112, Math.ceil((maxY - minY) / step) + 1));
    const clampCol = (x: number) => Math.max(0, Math.min(cols - 1, Math.round((x - minX) / step)));
    const clampRow = (y: number) => Math.max(0, Math.min(rows - 1, Math.round((y - minY) / step)));
    const sCol = clampCol(start.x), sRow = clampRow(start.y);
    const eCol = clampCol(end.x), eRow = clampRow(end.y);

    const localCircles = circles.filter((c) =>
        c.netId !== netId && (c.layer === '*' || c.layer === layer) &&
        c.x + c.r + 0.6 >= minX && c.x - c.r - 0.6 <= maxX && c.y + c.r + 0.6 >= minY && c.y - c.r - 0.6 <= maxY
    );
    const localSegs = segs.filter((s) =>
        s.netId !== netId && s.layer === layer && !peeledSet.has(s.segIdx) &&
        Math.max(s.x1, s.x2) + 0.6 >= minX && Math.min(s.x1, s.x2) - 0.6 <= maxX &&
        Math.max(s.y1, s.y2) + 0.6 >= minY && Math.min(s.y1, s.y2) - 0.6 <= maxY
    );
    const total = cols * rows;
    const blocked = new Uint8Array(total);
    const clearMargin = opts.clearMargin, edgePad = 0.30;
    for (let r = 0; r < rows; r++) {
        const y = minY + r * step;
        for (let c = 0; c < cols; c++) {
            if ((c === sCol && r === sRow) || (c === eCol && r === eRow)) continue;
            const x = minX + c * step;
            if (opts.boardBounds && (x < opts.boardBounds.minX + edgePad || x > opts.boardBounds.maxX - edgePad ||
                y < opts.boardBounds.minY + edgePad || y > opts.boardBounds.maxY - edgePad)) {
                blocked[r * cols + c] = 1;
                continue;
            }
            if (Math.hypot(x - start.x, y - start.y) < step * 1.1 || Math.hypot(x - end.x, y - end.y) < step * 1.1) continue;
            let hit = false;
            for (const o of localCircles) {
                if (pointToObstacleClearance(x, y, o) < halfWidth + clearMargin) { hit = true; break; }
            }
            if (!hit) {
                for (const s of localSegs) {
                    if (distanceToSegment(x, y, s.x1, s.y1, s.x2, s.y2) < s.r + halfWidth + clearMargin) { hit = true; break; }
                }
            }
            if (hit) blocked[r * cols + c] = 1;
        }
    }

    const gScore = new Float32Array(total).fill(1e9);
    const parent = new Int32Array(total).fill(-1);
    const dirArr = new Int8Array(total).fill(-1);
    const closed = new Uint8Array(total);
    const sIdx = sRow * cols + sCol, eIdx = eRow * cols + eCol;
    gScore[sIdx] = 0;
    const dirs: ReadonlyArray<[number, number, number]> = [
        [1, 0, 1], [-1, 0, 1], [0, 1, 1], [0, -1, 1],
        [1, 1, Math.SQRT2], [1, -1, Math.SQRT2], [-1, 1, Math.SQRT2], [-1, -1, Math.SQRT2],
    ];
    const octile = (c: number, r: number) => {
        const dx = Math.abs(c - eCol), dy = Math.abs(r - eRow);
        return dx + dy + (Math.SQRT2 - 2) * Math.min(dx, dy);
    };
    const open: number[] = [sIdx];
    while (open.length > 0) {
        let bestPos = 0, bestIdx = open[0]!;
        let bestF = gScore[bestIdx]! + octile(bestIdx % cols, (bestIdx / cols) | 0);
        for (let i = 1; i < open.length; i++) {
            const idx = open[i]!;
            const f = gScore[idx]! + octile(idx % cols, (idx / cols) | 0);
            if (f < bestF) { bestF = f; bestIdx = idx; bestPos = i; }
        }
        open[bestPos] = open[open.length - 1]!;
        open.pop();
        if (bestIdx === eIdx) break;
        if (closed[bestIdx]) continue;
        closed[bestIdx] = 1;
        const c = bestIdx % cols, r = (bestIdx / cols) | 0, prevDir = dirArr[bestIdx]!;
        for (let d = 0; d < dirs.length; d++) {
            const [dc, dr, cost] = dirs[d]!;
            const nc = c + dc, nr = r + dr;
            if (nc < 0 || nc >= cols || nr < 0 || nr >= rows) continue;
            const nIdx = nr * cols + nc;
            if (closed[nIdx] || blocked[nIdx]) continue;
            if (dc !== 0 && dr !== 0 && blocked[r * cols + nc] && blocked[nr * cols + c]) continue;
            const tentative = gScore[bestIdx]! + cost + (prevDir !== -1 && prevDir !== d ? 0.65 : 0);
            if (tentative < gScore[nIdx]!) { gScore[nIdx] = tentative; parent[nIdx] = bestIdx; dirArr[nIdx] = d; open.push(nIdx); }
        }
    }
    if (parent[eIdx] === -1 && sIdx !== eIdx) return null;

    const rawPts: Array<{ x: number; y: number }> = [];
    let cur = eIdx;
    while (cur !== -1) {
        rawPts.push({ x: minX + (cur % cols) * step, y: minY + ((cur / cols) | 0) * step });
        if (cur === sIdx) break;
        cur = parent[cur]!;
    }
    rawPts.reverse();
    rawPts[0] = { x: start.x, y: start.y };
    if (rawPts.length >= 2) {
        const tailCands = buildOctilinearCandidates(rawPts[rawPts.length - 2]!, end);
        let tailPicked = tailCands[0]!, tailPen = Infinity;
        for (const tc of tailCands) {
            const chk = pathHitsObstacle(tc, layer, netId, halfWidth, circles, segs, peeledSet, start, end, clearMargin, opts.boardBounds);
            if (!chk.blocked) { tailPicked = tc; break; }
            if (chk.penalty < tailPen) { tailPen = chk.penalty; tailPicked = tc; }
        }
        rawPts.pop();
        for (let k = 1; k < tailPicked.length; k++) rawPts.push(tailPicked[k]!);
    } else {
        rawPts.push({ x: end.x, y: end.y });
    }
    return smoothOctilinearPath(rawPts, layer, netId, halfWidth, circles, segs, peeledSet, start, end, clearMargin, opts.boardBounds);
}

export function routeLocalOctilinearTrace(params: {
    start: { x: number; y: number }; end: { x: number; y: number };
    layer: string; netId: number; width: number;
    circles: readonly ObstacleCircle[]; segs: readonly ObstacleSeg[]; peeledSet: ReadonlySet<number>;
    boardBounds?: BoardBoundsRect | null;
}): Array<{ x: number; y: number }> {
    const { start, end, layer, netId, width, circles, segs, peeledSet, boardBounds } = params;
    if (Math.hypot(end.x - start.x, end.y - start.y) < 0.02) return [];
    const halfW = Math.max(0.08, width * 0.5);
    const candidates = buildOctilinearCandidates(start, end);
    let bestCand = candidates[0]!, bestPenalty = Infinity;
    for (const cand of candidates) {
        const check = pathHitsObstacle(cand, layer, netId, halfW, circles, segs, peeledSet, start, end, 0.11, boardBounds);
        if (!check.blocked) return cand;
        if (check.penalty < bestPenalty) { bestPenalty = check.penalty; bestCand = cand; }
    }
    const pass1 = routeBoundedOctilinearAStar(start, end, layer, netId, halfW, circles, segs, peeledSet, {
        marginScale: 1.0, clearMargin: 0.11, minStep: 0.125, boardBounds,
    });
    if (pass1 && pass1.length >= 2) return pass1;
    const pass2 = routeBoundedOctilinearAStar(start, end, layer, netId, halfW, circles, segs, peeledSet, {
        marginScale: 1.85, clearMargin: 0.08, minStep: 0.125, boardBounds,
    });
    if (pass2 && pass2.length >= 2) return pass2;
    return bestCand;
}

export function extractEdgeCutsBounds(pcbText: string): BoardBoundsRect | null {
    if (!pcbText) return null;
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const tag of ['(gr_rect', '(gr_line']) {
        for (const r of findBalancedBlockRanges(pcbText, tag)) {
            const blk = pcbText.slice(r.start, r.end);
            if (!/\(layer\s+"?Edge\.Cuts"?\)/.test(blk)) continue;
            const sM = /\(start\s+([-\d.]+)\s+([-\d.]+)\)/.exec(blk);
            const eM = /\(end\s+([-\d.]+)\s+([-\d.]+)\)/.exec(blk);
            if (!sM || !eM) continue;
            for (const [xs, ys] of [[sM[1]!, sM[2]!], [eM[1]!, eM[2]!]]) {
                const x = Number.parseFloat(xs), y = Number.parseFloat(ys);
                if (x < minX) minX = x; if (x > maxX) maxX = x;
                if (y < minY) minY = y; if (y > maxY) maxY = y;
            }
        }
    }
    return Number.isFinite(minX) && maxX > minX + 2 && maxY > minY + 2 ? { minX, maxX, minY, maxY } : null;
}

export function collectTeardropIndicesForPads(
    segments: ReadonlyArray<{ idx: number; net: number; layer: string; x1: number; y1: number; x2: number; y2: number }>, vias: ReadonlyArray<{ x: number; y: number; size: number; net: number }>, pads: ReadonlyArray<{ ref: string; pin: string; x: number; y: number; w: number; h: number; layer: string; isThruHole: boolean; netId: number }>
): Set<number> {
    const td = new Set<number>();
    const nearAnchor = (px: number, py: number, net: number, layer: string): string | null => {
        for (let i = 0; i < vias.length; i++) {
            const v = vias[i]!;
            if (v.net === net && Math.hypot(v.x - px, v.y - py) <= Math.max(0.28, v.size * 0.55)) return `v:${i}`;
        }
        for (const p of pads) {
            if (p.netId === net && (p.isThruHole || p.layer === layer) &&
                Math.hypot(p.x - px, p.y - py) <= Math.max(0.32, Math.max(p.w, p.h) * 0.62)) {
                return `p:${p.ref}:${p.pin}`;
            }
        }
        return null;
    };
    for (const s of segments) {
        if (s.net <= 0 || Math.hypot(s.x2 - s.x1, s.y2 - s.y1) > 2.4) continue;
        for (const [px, py, tx, ty] of [[s.x1, s.y1, s.x2, s.y2], [s.x2, s.y2, s.x1, s.y1]] as const) {
            const aid = nearAnchor(px, py, s.net, s.layer);
            if (!aid) continue;
            const hasStem = segments.some((st) =>
                st.idx !== s.idx && st.net === s.net && st.layer === s.layer &&
                distanceToSegment(tx, ty, st.x1, st.y1, st.x2, st.y2) <= 0.035 &&
                (nearAnchor(st.x1, st.y1, s.net, s.layer) === aid || nearAnchor(st.x2, st.y2, s.net, s.layer) === aid)
            );
            if (hasStem) { td.add(s.idx); break; }
        }
    }
    return td;
}

